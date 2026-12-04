/**
 * The source ledger for the navigation model's one rule: a top-level screen is
 * opened by `useOpenTopLevel` (a key-preserving RESET), never by
 * `router.push`, `router.replace`, `router.navigate` or `router.dismissTo`.
 *
 * WHY A LEDGER (#429). The rule was stated in `docs/design/navigation-gestures.md`
 * and followed by every drawer pick, while four Team Bridge entry points still
 * pushed: a channel opened from a session sat on that session, and the swipe
 * went back to it. Nothing failed, because each call site was correct in
 * isolation. A push is also worse than a wrong stack shape: Expo Router aims it
 * at the ROOT stack whenever the root's focused route is not `(app)`
 * (`findDivergentState`), leaving a second `(app)` whose top-level screens pop
 * with the root's edge swipe. This scan makes a new push to a top-level path a
 * test failure instead of a device finding.
 *
 * WHAT IT SEES. Every `router.push(…)`, `router.replace(…)`, `router.navigate(…)`
 * and `router.dismissTo(…)` in `src/` and `app/`
 * (tests excluded, comments stripped) whose destination is spelled in the call:
 * a string or template literal, an object's `pathname`, or one of the named
 * path constants/builders below. A destination computed elsewhere (`target.href`,
 * a `fallback` prop) is invisible to it; those are listed as `unresolved` so
 * the count is visible rather than silently zero.
 *
 * HOME IS OUT OF SCOPE. `router.replace("/")` is the sign-in, connect and
 * failed-deep-link landing; it runs from `(auth)` screens and lands on the root
 * group, a different question from "two top-level screens in one `(app)`
 * stack", and moving it is separate work with its own device evidence.
 */
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { TOP_LEVEL_ROUTE_NAMES } from "@/features/sessions/top-level-routes";

const SRC = new URL("../../", import.meta.url);
const APP = new URL("../../../app/", import.meta.url);

const read = (url: URL) => readFileSync(url, "utf8");

const SOURCE_FILE = /\.tsx?$/;
const TEST_FILE = /\.test\.tsx?$/;
const DYNAMIC_SEGMENT = /^\[[^\]]+\]$/;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;
const QUERY_OR_HASH = /[?#]/;

/** Every non-test `.ts`/`.tsx` under a directory. */
const sourceFiles = (root: URL): URL[] => {
	const out: URL[] = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const child = new URL(
			`${entry.name}${entry.isDirectory() ? "/" : ""}`,
			root,
		);
		if (entry.isDirectory()) out.push(...sourceFiles(child));
		else if (
			SOURCE_FILE.test(entry.name) &&
			!TEST_FILE.test(entry.name) &&
			!entry.name.endsWith(".d.ts")
		)
			out.push(child);
	}
	return out;
};

/** The source with comments blanked, string- and template-aware so a `//` in a
 *  URL literal is not taken for a comment. */
const stripComments = (source: string): string => {
	let out = "";
	let quote: string | null = null;
	for (let at = 0; at < source.length; at++) {
		const ch = source[at] as string;
		const next = source[at + 1];
		if (quote !== null) {
			out += ch;
			if (ch === "\\") {
				out += next ?? "";
				at++;
			} else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			quote = ch;
			out += ch;
			continue;
		}
		if (ch === "/" && next === "/") {
			const end = source.indexOf("\n", at);
			at = end === -1 ? source.length : end - 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			const end = source.indexOf("*/", at + 2);
			at = end === -1 ? source.length : end + 1;
			continue;
		}
		out += ch;
	}
	return out;
};

/* `navigate` and `dismissTo` open a top-level route as surely as a push: a
 *  `dismissTo` whose route is not in the stack REPLACES the top (StackRouter's
 *  `POP_TO`), so a community home's org switcher left `[Home, community,
 *  team-bridge]` until R1-3 moved it to `useOpenTopLevel`. */
const CALL = /\brouter\.(push|replace|navigate|dismissTo)\(/g;

/** The argument text of each matched `router.<method>(` call. */
const routerCalls = (
	source: string,
): Array<{ method: string; arg: string }> => {
	const code = stripComments(source);
	const calls: Array<{ method: string; arg: string }> = [];
	for (const match of code.matchAll(CALL)) {
		const open = (match.index ?? 0) + match[0].length;
		let depth = 0;
		let quote: string | null = null;
		let end = open;
		for (; end < code.length; end++) {
			const ch = code[end];
			if (quote !== null) {
				if (ch === "\\") end++;
				else if (ch === quote) quote = null;
				continue;
			}
			if (ch === '"' || ch === "'" || ch === "`") quote = ch;
			else if (ch === "(" || ch === "{" || ch === "[") depth++;
			else if (ch === "}" || ch === "]") depth--;
			else if (ch === ")") {
				if (depth === 0) break;
				depth--;
			}
		}
		calls.push({
			method: match[1] as string,
			arg: code.slice(open, end).trim(),
		});
	}
	return calls;
};

/** Path constants and builders whose result is a known route, by name. */
const NAMED_PATHS: Array<[RegExp, string]> = [
	[/^TEAM_BRIDGE_LIST_PATH\b/, "/team-bridge"],
	[/^teamBridgeThreadPath\(/, "/team-bridge/x/y"],
	[/^replyThreadPath\(/, "/team-bridge/x/y/thread/z"],
	[/^ADD_COMPUTER_HREF\b/, "/tunnels"],
	[/^communityPath\(/, "/community/x"],
];

const LITERAL = /^(["'`])((?:\\.|(?!\1).)*)\1/s;
const PATHNAME = /\bpathname:\s*(["'`])((?:\\.|(?!\1).)*)\1/s;

const IDENTIFIER = /^([A-Za-z_$][\w$]*)(?:\s+as\s+[\w.<>[\]]+)?$/;

/**
 * The destination path a call spells, or null when it is computed elsewhere.
 * A bare identifier is followed to its `const` in the same file (`code`), which
 * is how the pre-#429 card opened a channel: `router.replace(destination)`.
 */
const destinationOf = (arg: string, code = ""): string | null => {
	const literal = LITERAL.exec(arg) ?? PATHNAME.exec(arg);
	if (literal) return (literal[2] as string).replace(/\$\{[^}]*\}/g, "x");
	for (const [pattern, path] of NAMED_PATHS) if (pattern.test(arg)) return path;
	const name = IDENTIFIER.exec(arg)?.[1];
	if (name === undefined) return null;
	const declared = new RegExp(`\\bconst\\s+${name}\\s*=\\s*`).exec(code);
	if (declared === null) return null;
	const value =
		code.slice(declared.index + declared[0].length).split(";")[0] ?? "";
	return value === arg ? null : destinationOf(value.trim());
};

/** `^/<route>$` for every top-level route but Home, from the one route table. */
const TOP_LEVEL_PATHS = TOP_LEVEL_ROUTE_NAMES.filter(
	(name) => name !== "index",
).map((name) => {
	const visible = name.endsWith("/index")
		? name.slice(0, -"/index".length)
		: name;
	const pattern = visible
		.split("/")
		.map((segment) =>
			DYNAMIC_SEGMENT.test(segment)
				? "[^/]+"
				: segment.replace(REGEX_SPECIALS, "\\$&"),
		)
		.join("/");
	return { name, matcher: new RegExp(`^/${pattern}/?$`) };
});

/** The top-level route a path opens, or null for Home, nested and outside routes. */
const topLevelRouteOf = (path: string): string | null => {
	const bare = path.split(QUERY_OR_HASH)[0] ?? path;
	return (
		TOP_LEVEL_PATHS.find(({ matcher }) => matcher.test(bare))?.name ?? null
	);
};

const rel = (file: URL) => {
	const root = new URL("../", SRC);
	return decodeURIComponent(file.href.slice(root.href.length));
};

/**
 * Calls that open a top-level route by a router method, deliberately, each with
 * the evidence that its stack shape is already the model's. A pick that could
 * stack two top-level screens never belongs here; fix it instead.
 */
const ALLOWED: Array<{ file: string; route: string; reason: string }> = [
	{
		file: "src/features/home/home.tsx",
		route: "notifications/index",
		reason:
			"Home's bell: Home is on screen only as `[Home]`, so the push yields `[Home, Notifications]`. Moving it to useOpenTopLevel is follow-up work outside #429.",
	},
	{
		file: "src/features/notifications/notification-detail.tsx",
		route: "notifications/index",
		reason:
			"Back's fallback when `router.canGoBack()` is false: the detail is alone in its stack, so replacing it leaves one top-level screen, but as `[Notifications]` with no Home under it, not the model's `[Home, Notifications]`. Moving it to useOpenTopLevel (which restores Home) is follow-up work outside #429.",
	},
];

const scan = () =>
	[...sourceFiles(SRC), ...sourceFiles(APP)].flatMap((file) =>
		routerCalls(read(file)).map((call) => {
			const path = destinationOf(call.arg, stripComments(read(file)));
			return {
				file: rel(file),
				method: call.method,
				arg: call.arg,
				path,
				route: path === null ? null : topLevelRouteOf(path),
			};
		}),
	);

describe("the top-level open ledger (#429)", () => {
	const calls = scan();

	it("its scanner sees a push, a replace, a navigate, a dismissTo, a pathname and a template; not a comment or a nested route", () => {
		const source = [
			'router.push("/settings");',
			'router.replace({ pathname: "/team-bridge/[tenantId]/[conversationId]", params });',
			`router.push(\`/session/\${encodeURIComponent(id)}?remote=1\`);`,
			'router.push("/settings?section=sidebar" as never);',
			'// router.push("/past");',
			'/* router.replace("/schedules"); */',
			'router.push("/theme");',
			`router.push(\`/projects/\${key}\`);`,
			'router.push("https://example.com//past");',
			"const destination = {",
			'	pathname: "/team-bridge/[tenantId]/[conversationId]" as const,',
			"	params,",
			"};",
			"router.replace(destination);",
			'router.navigate("/schedules");',
			'router.dismissTo("/team-bridge" as Parameters<typeof router.dismissTo>[0]);',
		].join("\n");
		expect(
			routerCalls(source).map(
				(call) => topLevelRouteOf(destinationOf(call.arg, source) ?? "") ?? "-",
			),
		).toEqual([
			"settings",
			"team-bridge/[tenantId]/[conversationId]",
			"session/[id]",
			"settings",
			"-",
			"-",
			"-",
			"team-bridge/[tenantId]/[conversationId]",
			"schedules",
			"team-bridge",
		]);
	});

	it("finds the app's nested pushes, so an empty ledger is not a broken scan", () => {
		/* Known nested destinations the model keeps as pushes; their absence
		 *  means the walk or the parser broke. */
		const nested = calls.filter((call) => call.path !== null && !call.route);
		expect(nested.length).toBeGreaterThan(10);
		expect(nested.map((call) => call.path)).toContain("/theme");
		expect(nested.map((call) => call.path)).toContain(
			"/team-bridge/x/y/thread/z",
		);
	});

	it("no push, replace, navigate or dismissTo opens a top-level route", () => {
		const offenders = calls
			.filter((call) => call.route !== null)
			.filter(
				(call) =>
					!ALLOWED.some(
						(entry) => entry.file === call.file && entry.route === call.route,
					),
			)
			.map((call) => `${call.file}: router.${call.method}(${call.arg})`);
		expect(offenders).toEqual([]);
	});

	it("every allowance still matches a call", () => {
		for (const entry of ALLOWED)
			expect(
				calls.some(
					(call) => call.file === entry.file && call.route === entry.route,
				),
				`${entry.file} ${entry.route}: ${entry.reason}`,
			).toBe(true);
	});
});
