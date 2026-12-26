import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * `Sheet`'s Reanimated styles, gesture callbacks and keyboard-controller
 * handlers all execute on reanimated's UI runtime, a separate JS context. A
 * worklet may only call another worklet: a plain helper causes
 * `[Worklets] Tried to synchronously call a Remote Function` and kills the app
 * on the first keyboard frame (nightly 42156335030, `composer-worklets.test.ts`).
 *
 * `react-native-keyboard-controller` does NOT workletize the handler objects it
 * is given (`useGenericKeyboardHandler` included), so each handler in
 * `sheetKeyboardMotionHandlers` must open with its own `"worklet"` directive.
 */

const read = (relative: string) =>
	readFileSync(new URL(relative, import.meta.url), "utf8");

const COMPONENT = read("./sheet.tsx");
const KEYBOARD = read("../sheet-keyboard.ts");
const RESIZE = read("../sheet-resize.ts");
const MOTION = read("../../features/session/keyboard-motion.ts");
const COMPOSER = read("../../features/session/components/composer.tsx");

/** Slice from an opening bracket to its match, skipping strings and comments. */
const skipString = (source: string, at: number): number => {
	const quote = source[at];
	for (let i = at + 1; i < source.length; i += 1) {
		if (source[i] === "\\") {
			i += 1;
			continue;
		}
		if (source[i] === quote) return i;
	}
	return -1;
};

const sliceBalanced = (source: string, open: number): string => {
	let depth = 0;
	for (let i = open; i < source.length; i += 1) {
		const char = source[i];
		if (char === "/" && source[i + 1] === "/") {
			const end = source.indexOf("\n", i);
			if (end < 0) return "";
			i = end;
			continue;
		}
		if (char === "/" && source[i + 1] === "*") {
			const end = source.indexOf("*/", i + 2);
			if (end < 0) return "";
			i = end + 1;
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			const end = skipString(source, i);
			if (end < 0) return "";
			i = end;
			continue;
		}
		if (char === "(" || char === "{" || char === "[") depth += 1;
		else if (char === ")" || char === "}" || char === "]") {
			depth -= 1;
			if (depth === 0) return source.slice(open, i + 1);
		}
	}
	return "";
};

const stripComments = (text: string) =>
	text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/** Arrow `export const <name> = … => { … }` declarations, or inline object
 *  handler arrows (`onMove: (e) => { … }`) from a factory body. */
type Helper = { name: string; body: string };

const exportedHelpers = (label: string, source: string): Helper[] => {
	const clean = stripComments(source);
	const starts = [...clean.matchAll(/export const ([A-Za-z_$][\w$]*) =/g)].map(
		(match) => ({ name: match[1] ?? "", at: match.index ?? 0 }),
	);
	return starts.map((entry, index) => {
		const next = starts[index + 1];
		const end = next ? next.at : clean.length;
		return {
			name: `${label}:${entry.name}`,
			shortName: entry.name,
			body: clean.slice(entry.at, end),
		} as Helper & { shortName: string };
	});
};

/** `onX: (args) => { … }` handlers of `sheetKeyboardMotionHandlers`, sliced by
 *  balanced braces so the NEXT handler is never included in this one's body. */
const WHITESPACE = /\s/;

const factoryHandlers = (() => {
	const clean = stripComments(KEYBOARD);
	const start = clean.indexOf("export const sheetKeyboardMotionHandlers =");
	const handlers: { name: string; body: string }[] = [];
	for (const match of clean
		.slice(start)
		.matchAll(/\b(on[A-Z]\w*)\s*:\s*(\([^)]*\)|\w+)\s*=>/g)) {
		const name = match[1] ?? "";
		const arrowAt = start + (match.index ?? 0) + match[0].lastIndexOf("=>");
		let braceAt = arrowAt + 2;
		while (WHITESPACE.test(clean[braceAt] ?? "")) braceAt += 1;
		if (clean[braceAt] !== "{") continue;
		const body = sliceBalanced(clean, braceAt);
		handlers.push({ name, body });
	}
	return handlers;
})();

const componentWorklets = (() => {
	const found: { hook: string; body: string }[] = [];
	const scan = (needles: string[]) => {
		for (const needle of needles) {
			let from = 0;
			for (;;) {
				const at = COMPONENT.indexOf(needle, from);
				if (at < 0) break;
				const openAt = at + needle.length - 1;
				const body = sliceBalanced(COMPONENT, openAt);
				if (body) found.push({ hook: needle, body: stripComments(body) });
				from = at + needle.length;
			}
		}
	};
	scan(["useAnimatedStyle(", "useDerivedValue(", "useAnimatedReaction("]);
	// Gesture.Pan worklets: dot-method calls (never the `onMove:` handler keys).
	scan([".onBegin(", ".onStart(", ".onUpdate(", ".onEnd(", ".onFinalize("]);
	return found;
})();

const HELPER_MODULES: Array<[string, string]> = [
	["sheet-keyboard", KEYBOARD],
	["sheet-resize", RESIZE],
	["keyboard-motion", MOTION],
];

/** Short name → body for every `export const` helper across the scanned files
 *  (names are distinct across these three modules). */
const byShortName = new Map<string, string>(
	HELPER_MODULES.flatMap(([label, source]) =>
		exportedHelpers(label, source).map((helper) => [
			helper.name.slice(label.length + 1),
			helper.body,
		]),
	),
);

const WORKLET_DIRECTIVE = /^\{\s*(["'])worklet\1\s*;?/;
const declaresWorklet = (body: string) => {
	const clean = stripComments(body);
	const arrow = clean.indexOf("=>");
	if (arrow >= 0) {
		const afterArrow = clean.slice(arrow + 2).trimStart();
		if (afterArrow.startsWith("{")) return WORKLET_DIRECTIVE.test(afterArrow);
		// `export const fn = (...) =>\n\t"worklet";` never happens — directives need a block.
		return false;
	}
	return WORKLET_DIRECTIVE.test(clean.trimStart());
};

const calledIn = (text: string, name: string) =>
	new RegExp(`\\b${name}\\s*\\(`).test(text);

/** Callees declared in our scanned modules that lack a worklet directive,
 *  walking transitively through worklet helpers. Injected functions
 *  (`cancelAnimation`, `runOnJS`, `setKeyboardShown`) are parameters, not local
 *  helpers, so they are not collected here — the
 *  "injected worklet-called deps" suite below checks THEIR call-site bindings
 *  instead (a plain closure around a worklet fails just as hard on device). */
const findUnmarkedReachable = (
	rootsText: string,
	resolve: (name: string) => string | undefined = (name) =>
		byShortName.get(name),
): string[] => {
	const candidateNames = [...byShortName.keys()];
	const seen = new Set<string>();
	const queue: string[] = [];
	for (const name of candidateNames) {
		if (calledIn(rootsText, name)) {
			seen.add(name);
			queue.push(name);
		}
	}
	const unmarked = new Set<string>();
	while (queue.length > 0) {
		const name = queue.shift() as string;
		const body = resolve(name);
		if (body === undefined) continue;
		if (!declaresWorklet(body)) unmarked.add(name);
		for (const next of candidateNames) {
			if (seen.has(next)) continue;
			if (calledIn(body, next)) {
				seen.add(next);
				queue.push(next);
			}
		}
	}
	return [...unmarked].sort();
};

const sheetKeyboardHandlersText = factoryHandlers.map((h) => h.body).join("\n");

describe("Sheet worklets run on the UI runtime", () => {
	it("finds the worklets and keyboard handlers, so an empty scan cannot pass", () => {
		const hooks = componentWorklets.map((w) => w.hook);
		expect(
			hooks.filter((h) => h === "useAnimatedStyle(").length,
		).toBeGreaterThanOrEqual(3);
		expect(hooks).toContain(".onUpdate(");
		expect(factoryHandlers.map((h) => h.name)).toEqual([
			"onStart",
			"onMove",
			"onInteractive",
			"onEnd",
		]);
		/* All four keyboard handlers have real bodies. */
		for (const handler of factoryHandlers) {
			expect(handler.body.length).toBeGreaterThan(20);
		}
	});

	it("registers sheetKeyboardMotionHandlers through useGenericKeyboardHandler, never useKeyboardHandler", () => {
		const compact = stripComments(COMPONENT).replace(/\s+/g, " ");
		expect(compact).toContain("useGenericKeyboardHandler(");
		expect(compact).toContain("sheetKeyboardMotionHandlers({");
		expect(compact).not.toContain("useKeyboardHandler(");
	});

	it("opens every keyboard handler with its own worklet directive", () => {
		const plain = factoryHandlers
			.filter((handler) => !declaresWorklet(handler.body))
			.map((handler) => handler.name);
		expect(plain).toEqual([]);
	});

	it("marks every helper reachable from sheet worklets and keyboard handlers a worklet", () => {
		const allRoots = [
			...componentWorklets.map((w) => w.body),
			sheetKeyboardHandlersText,
		].join("\n");
		expect(findUnmarkedReachable(allRoots)).toEqual([]);
	});

	it("reaches the sheet-keyboard, sheet-resize and motion helpers it relies on", () => {
		const allRoots = [
			...componentWorklets.map((w) => w.body),
			sheetKeyboardHandlersText,
		].join("\n");
		const seen: string[] = [];
		const visit = (text: string) => {
			for (const name of byShortName.keys()) {
				if (!seen.includes(name) && calledIn(text, name)) {
					seen.push(name);
					visit(byShortName.get(name) ?? "");
				}
			}
		};
		visit(allRoots);
		for (const expected of [
			"sheetKeyboardLift",
			"sheetKeyboardRoom",
			"sheetResizableBodyHeight",
			"rideOffset",
			"dragMode",
			"resistResizeDrag",
			"settleResize",
		]) {
			expect(
				seen,
				`expected ${expected} to be reached from a worklet`,
			).toContain(expected);
		}
	});

	it("self-check: the detector flags a non-worklet callee, even transitively", () => {
		const fake = new Map<string, string>([
			[
				"directPlain",
				"export const directPlain = (x: number) => { return x + 1; };",
			],
			[
				"transitivePlain",
				'export const transitivePlain = (x: number) => { "worklet"; return helperInner(x); };',
			],
			[
				"helperInner",
				"export const helperInner = (x: number) => { return x * 2; };",
			],
			[
				"markedOuter",
				'export const markedOuter = (x: number) => { "worklet"; return okInner(x); };',
			],
			[
				"okInner",
				'export const okInner = (x: number) => { "worklet"; return x; };',
			],
		]);
		const root = (name: string) => `() => { "worklet"; ${name}(2); }`;
		const resolve = (name: string) => fake.get(name);
		expect(
			findUnmarkedReachableFrom(root("directPlain"), fake, resolve),
		).toEqual(["directPlain"]);
		expect(
			findUnmarkedReachableFrom(root("transitivePlain"), fake, resolve),
		).toEqual(["helperInner"]);
		expect(
			findUnmarkedReachableFrom(root("markedOuter"), fake, resolve),
		).toEqual([]);
	});
});

/**
 * Injected worklet-called deps: the blind spot that shipped the `Sheet` focus
 * crash. `findUnmarkedReachable` above only resolves callees declared in the
 * scanned modules — it never looked at what the COMPONENT passed for an
 * injected function the worklet calls directly on the UI thread. Passing
 * `cancelAnimation: (shared) => cancelAnimation(shared)` hands the worklet a
 * plain JS closure (a Remote Function on the UI runtime) and throws
 * `[Worklets] Tried to synchronously call a Remote Function` on the first
 * keyboard `onStart`.
 */
const escapeRegExp = (text: string): string =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const DESTRUCTURED_DEPS_RE = /const\s*\{([\s\S]*?)\}\s*=\s*deps\s*;/;
const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/;
const IDENTIFIER_CHAR_RE = /[\w$.]/;
const KEY_VALUE_RE = /^([A-Za-z_$][\w$]*)\s*:\s*([\s\S]+)$/;
const TYPE_PREFIX_RE = /^type\b/;
const IMPORT_ALIAS_RE = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/;
const REANIMATED_IMPORT_RE =
	/import\s+([^;'"]+?)\s+from\s*["']react-native-reanimated["']/g;
const LOCAL_REDECLARE_RE =
	/\b(?:const|let|var|function|class)\s+cancelAnimation\b/;

const factorySlice = (source: string, factoryName: string): string => {
	const clean = stripComments(source);
	const marker = `export const ${factoryName} =`;
	const start = clean.indexOf(marker);
	if (start < 0) throw new Error(`${marker} not found`);
	const next = clean.indexOf("\nexport const ", start + marker.length);
	return next < 0 ? clean.slice(start) : clean.slice(start, next);
};

/** Local binding names from `const { a, b: c } = deps;` inside a factory. */
const destructuredDeps = (source: string, factoryName: string): string[] => {
	const slice = factorySlice(source, factoryName);
	const match = slice.match(DESTRUCTURED_DEPS_RE);
	if (!match) throw new Error(`${factoryName}: no destructured deps`);
	const names = (match[1] ?? "")
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean)
		.map((part) => {
			const local = part.includes(":")
				? ((part.split(":")[1] ?? "").split("=")[0]?.trim() ?? "")
				: (part.split("=")[0]?.trim() ?? "");
			if (!IDENTIFIER_RE.test(local)) {
				throw new Error(`${factoryName}: unexpected dep binding ${part}`);
			}
			return local;
		});
	return names;
};

/** Balanced `{ … }` bodies of `onX: (…) => { … }` inside one factory only. */
const factoryWorkletBodies = (
	source: string,
	factoryName: string,
): Array<{ name: string; body: string }> => {
	const slice = factorySlice(source, factoryName);
	const handlers: { name: string; body: string }[] = [];
	const handlerPattern = /\b(on[A-Z]\w*)\s*:\s*(\([^)]*\)|\w+)\s*=>/g;
	for (const match of slice.matchAll(handlerPattern)) {
		const name = match[1] ?? "";
		const arrowAt = (match.index ?? 0) + match[0].lastIndexOf("=>");
		let braceAt = arrowAt + 2;
		while (WHITESPACE.test(slice[braceAt] ?? "")) braceAt += 1;
		if (slice[braceAt] !== "{") continue;
		handlers.push({ name, body: sliceBalanced(slice, braceAt) });
	}
	return handlers;
};

/** Removes `runOnJS(fn)(args)` (and bare `runOnJS(fn)`) spans, including their
 *  string literals, so callbacks deferred to the JS thread are not mistaken for
 *  direct UI-runtime calls (nor `runOnJS(` itself counted as a direct dep call). */
const stripRunOnJSCalls = (body: string): string => {
	let out = "";
	let i = 0;
	while (i < body.length) {
		const char = body[i] ?? "";
		if (char === '"' || char === "'" || char === "`") {
			const end = skipString(body, i);
			if (end < 0) throw new Error("Unterminated string in handler body");
			out += " ";
			i = end + 1;
			continue;
		}
		const atBoundary = i === 0 || !IDENTIFIER_CHAR_RE.test(body[i - 1] ?? "");
		if (atBoundary && body.startsWith("runOnJS", i)) {
			let open = i + "runOnJS".length;
			while (WHITESPACE.test(body[open] ?? "")) open += 1;
			if (body[open] === "(") {
				const first = sliceBalanced(body, open);
				if (!first) throw new Error("Unbalanced runOnJS(...) call");
				let after = open + first.length;
				let next = after;
				while (WHITESPACE.test(body[next] ?? "")) next += 1;
				if (body[next] === "(") {
					const second = sliceBalanced(body, next);
					if (!second) throw new Error("Unbalanced runOnJS(...)(...) call");
					after = next + second.length;
				}
				out += " ";
				i = after;
				continue;
			}
		}
		out += char;
		i += 1;
	}
	return out;
};

const directDepCalls = (
	source: string,
	factoryName: string,
): { deps: string[]; called: string[]; handlerCount: number } => {
	const deps = destructuredDeps(source, factoryName);
	const handlers = factoryWorkletBodies(source, factoryName);
	const stripped = handlers
		.map((handler) => stripRunOnJSCalls(handler.body))
		.join("\n");
	const called = deps.filter((name) =>
		new RegExp(`(^|[^\\w$.])${escapeRegExp(name)}\\s*\\(`, "m").test(stripped),
	);
	return { deps, called, handlerCount: handlers.length };
};

/** Splits on commas at bracket depth 0, ignoring commas inside strings. */
const splitTopLevel = (text: string): string[] => {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < text.length; i += 1) {
		const char = text[i];
		if (char === '"' || char === "'" || char === "`") {
			const end = skipString(text, i);
			if (end < 0) throw new Error("Unterminated string");
			i = end;
			continue;
		}
		if (char === "(" || char === "{" || char === "[") depth += 1;
		else if (char === ")" || char === "}" || char === "]") depth -= 1;
		else if (char === "," && depth === 0) {
			parts.push(text.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(text.slice(start));
	return parts;
};

/** Top-level `key → value expression` map of `factoryName({ … })` in a component. */
const callObjectProperties = (
	componentSource: string,
	factoryName: string,
): Record<string, string> => {
	const clean = stripComments(componentSource);
	const pattern = new RegExp(`\\b${escapeRegExp(factoryName)}\\s*\\(`, "g");
	for (const match of clean.matchAll(pattern)) {
		const openParen = (match.index ?? 0) + match[0].lastIndexOf("(");
		let afterOpen = openParen + 1;
		while (WHITESPACE.test(clean[afterOpen] ?? "")) afterOpen += 1;
		if (clean[afterOpen] !== "{") continue;
		const args = sliceBalanced(clean, openParen);
		if (!args) throw new Error(`Unbalanced call to ${factoryName}`);
		const objectLiteral = args.slice(1, -1).trim();
		if (!objectLiteral.startsWith("{") || !objectLiteral.endsWith("}")) {
			throw new Error(`${factoryName} first argument is not an object literal`);
		}
		const props: Record<string, string> = {};
		for (const rawEntry of splitTopLevel(objectLiteral.slice(1, -1))) {
			const entry = rawEntry.trim();
			if (!entry) continue;
			const pair = entry.match(KEY_VALUE_RE);
			if (pair) {
				props[pair[1] ?? ""] = (pair[2] ?? "")
					.replace(WHITESPACE_RUN, " ")
					.trim();
				continue;
			}
			if (IDENTIFIER_RE.test(entry)) props[entry] = entry;
		}
		return props;
	}
	throw new Error(`${factoryName}({ … }) call not found`);
};

const WHITESPACE_RUN = /\s+/g;

/** Local names of VALUE imports from `react-native-reanimated` (never `import type`). */
const reanimatedValueImports = (componentSource: string): Set<string> => {
	const clean = stripComments(componentSource);
	const names = new Set<string>();
	for (const match of clean.matchAll(REANIMATED_IMPORT_RE)) {
		const clause = (match[1] ?? "").trim();
		if (TYPE_PREFIX_RE.test(clause)) continue;
		const braceAt = clause.indexOf("{");
		if (braceAt < 0) continue;
		const inner = sliceBalanced(clause, braceAt).slice(1, -1);
		for (const rawSpec of splitTopLevel(inner)) {
			const spec = rawSpec.trim();
			if (!spec || TYPE_PREFIX_RE.test(spec)) continue;
			const asMatch = spec.match(IMPORT_ALIAS_RE);
			const local = asMatch ? (asMatch[2] ?? "") : spec;
			if (IDENTIFIER_RE.test(local)) names.add(local);
		}
	}
	return names;
};

const BARE_IDENTIFIER = IDENTIFIER_RE;

describe("injected worklet-called deps are bound to direct worklet-safe references", () => {
	const cases = [
		{
			label: "sheetKeyboardMotionHandlers",
			moduleSource: KEYBOARD,
			factoryName: "sheetKeyboardMotionHandlers",
			componentLabel: "sheet.tsx",
			componentSource: COMPONENT,
		},
		{
			label: "keyboardMotionHandlers",
			moduleSource: MOTION,
			factoryName: "keyboardMotionHandlers",
			componentLabel: "composer.tsx",
			componentSource: COMPOSER,
		},
	];

	it("scans direct dep calls in both factories, skipping runOnJS callbacks", () => {
		for (const entry of cases) {
			const { deps, called, handlerCount } = directDepCalls(
				entry.moduleSource,
				entry.factoryName,
			);
			expect(handlerCount, entry.label).toBeGreaterThanOrEqual(4);
			expect(deps.length, entry.label).toBeGreaterThan(0);
			// Non-vacuity pin: the scanner MUST find the direct cancelAnimation call.
			expect(called, `${entry.label} direct calls`).toContain(
				"cancelAnimation",
			);
			// And must NOT flag JS callbacks only ever invoked through runOnJS.
			for (const jsOnly of ["setKeyboardShown", "holdLift", "settleLift"]) {
				if (deps.includes(jsOnly)) expect(called).not.toContain(jsOnly);
			}
		}
	});

	it("passes each worklet-called injected dep as a bare identifier (cancelAnimation imported from react-native-reanimated)", () => {
		for (const entry of cases) {
			const { called } = directDepCalls(entry.moduleSource, entry.factoryName);
			const props = callObjectProperties(
				entry.componentSource,
				entry.factoryName,
			);
			const reanimatedImports = reanimatedValueImports(entry.componentSource);
			const cleanComponent = stripComments(entry.componentSource);

			for (const name of called) {
				const valueExpr = props[name];
				expect(
					valueExpr,
					`${entry.componentLabel} passes ${name} to ${entry.factoryName}`,
				).toBeDefined();
				if (valueExpr === undefined) continue;
				expect(
					BARE_IDENTIFIER.test(valueExpr),
					`${entry.componentLabel} ${name} must be a bare identifier, never a wrapper closure / call / member expression; got: ${valueExpr}`,
				).toBe(true);
				if (name !== "cancelAnimation") continue;
				expect(
					reanimatedImports.has(valueExpr),
					`${entry.componentLabel} ${valueExpr} must be imported as a value from react-native-reanimated`,
				).toBe(true);
				for (const shadowed of new Set([name, valueExpr])) {
					expect(
						new RegExp(
							`\\b(?:const|let|var|function|class)\\s+${escapeRegExp(shadowed)}\\b`,
						).test(cleanComponent),
						`${entry.componentLabel} must not redeclare ${shadowed} locally`,
					).toBe(false);
				}
			}
		}
	});

	it("self-check: scanner strips runOnJS and rejects closures, calls, type imports and shadows", () => {
		const syntheticFactory = `
			export const demoHandlers = (deps: { cancelAnimation: (v: unknown) => void; runOnJS: (f: () => void) => () => void; setShown: (v: boolean) => void }) => {
				const { cancelAnimation, runOnJS, setShown } = deps;
				return {
					onStart: (e: { height: number }) => {
						"worklet";
						cancelAnimation(e);
						runOnJS(setShown)(true);
						runOnJS(() => setShown(false))();
					},
				};
			};
		`;
		const scan = directDepCalls(syntheticFactory, "demoHandlers");
		expect(scan.deps).toEqual(["cancelAnimation", "runOnJS", "setShown"]);
		expect(scan.called).toEqual(["cancelAnimation"]);

		const closureProps = callObjectProperties(
			`demoHandlers({ cancelAnimation: (v) => cancelAnimation(v), cancelAnimation2: cancelAnimation })`,
			"demoHandlers",
		);
		expect(BARE_IDENTIFIER.test(closureProps.cancelAnimation ?? "")).toBe(
			false,
		);
		expect(BARE_IDENTIFIER.test(closureProps.cancelAnimation2 ?? "")).toBe(
			true,
		);
		expect(
			BARE_IDENTIFIER.test(
				callObjectProperties(
					`demoHandlers({ cancelAnimation: api.cancelAnimation })`,
					"demoHandlers",
				).cancelAnimation ?? "",
			),
		).toBe(false);

		const valueImport = reanimatedValueImports(
			`import Animated, { cancelAnimation as cancelAnim, type SharedValue } from "react-native-reanimated";`,
		);
		expect([...valueImport]).toEqual(["cancelAnim"]);
		expect(
			reanimatedValueImports(
				`import type { cancelAnimation } from "react-native-reanimated";`,
			).size,
		).toBe(0);
		expect(
			LOCAL_REDECLARE_RE.test(
				stripComments(
					`/* const cancelAnimation = 1 */ const cancelAnimation = fn;`,
				),
			),
		).toBe(true);
	});
});

/** Self-check variant of `findUnmarkedReachable` over an explicit synthetic map
 *  (so synthetic helper names need not live in production modules). */
function findUnmarkedReachableFrom(
	rootText: string,
	map: Map<string, string>,
	resolve: (name: string) => string | undefined,
): string[] {
	const names = [...map.keys()];
	const seen = new Set<string>();
	const queue: string[] = [];
	for (const name of names) {
		if (calledIn(rootText, name)) {
			seen.add(name);
			queue.push(name);
		}
	}
	const bad = new Set<string>();
	while (queue.length > 0) {
		const name = queue.shift() as string;
		const body = resolve(name);
		if (body === undefined) continue;
		if (!declaresWorklet(body)) bad.add(name);
		for (const next of names) {
			if (!seen.has(next) && calledIn(body, next)) {
				seen.add(next);
				queue.push(next);
			}
		}
	}
	return [...bad].sort();
}
