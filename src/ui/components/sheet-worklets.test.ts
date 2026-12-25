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
 *  (`cancelAnimation`, `runOnJS`, `setKeyboardShown`, reanimated/RN imports) are
 *  not declared in those files and are not collected. */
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
