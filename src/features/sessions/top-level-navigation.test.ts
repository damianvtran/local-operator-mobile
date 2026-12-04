import { describe, expect, it, vi } from "vitest";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("expo-router", () => ({
	router: { navigate },
	useNavigationContainerRef: () => ({
		isReady: () => false,
		getRootState: () => undefined,
		dispatch: () => undefined,
	}),
}));

import {
	appStackOf,
	HOME_ROUTE_NAME,
	pathForTarget,
	planTopLevelStack,
	type StackRouteLike,
	sessionTarget,
	topLevelOpenFor,
	topLevelResetFor,
} from "@/features/sessions/top-level-navigation";

const home: StackRouteLike = { key: "index-home-key", name: "index" };
const route = (
	name: string,
	params?: Record<string, unknown>,
): StackRouteLike => ({
	key: `${name}-key`,
	name,
	params,
});
const names = (routes: readonly StackRouteLike[]) => routes.map((r) => r.name);

describe("planTopLevelStack: the spec's stack table", () => {
	const cases: Array<{
		title: string;
		start: StackRouteLike[];
		target: { name: string; params?: Record<string, string> };
		expected: string[];
	}> = [
		{
			title: "[Home] → session A",
			start: [home],
			target: sessionTarget("A"),
			expected: ["index", "session/[id]"],
		},
		{
			title: "[Home, A] → Settings",
			start: [home, route("session/[id]", { id: "A" })],
			target: { name: "settings" },
			expected: ["index", "settings"],
		},
		{
			title: "[Home, Settings] → session B (Home → A → Settings → B)",
			start: [home, route("settings")],
			target: sessionTarget("B"),
			expected: ["index", "session/[id]"],
		},
		{
			title: "[Home, Settings] → Schedules",
			start: [home, route("settings")],
			target: { name: "schedules" },
			expected: ["index", "schedules"],
		},
		{
			title: "[Home, Settings, Theme] → Projects (nested page discarded)",
			start: [home, route("settings"), route("theme")],
			target: { name: "projects" },
			expected: ["index", "projects"],
		},
		{
			title: "[Home, B] → New chat",
			start: [home, route("session/[id]", { id: "B" })],
			target: { name: "index" },
			expected: ["index"],
		},
		{
			title: "[Home, A, Job] → session C (nested page discarded)",
			start: [
				home,
				route("session/[id]", { id: "A" }),
				route("session/[id]/agent/[jobId]", { id: "A" }),
			],
			target: sessionTarget("C"),
			expected: ["index", "session/[id]"],
		},
		{
			title: "[Home, Past] → a Past row",
			start: [home, route("past")],
			target: sessionTarget("S"),
			expected: ["index", "session/[id]"],
		},
		{
			title: "[Home, Notifications] → a notification's session",
			start: [home, route("notifications/index")],
			target: sessionTarget("S"),
			expected: ["index", "session/[id]"],
		},
		{
			title: "any deep link → a session",
			start: [home, route("settings"), route("theme")],
			target: sessionTarget("S"),
			expected: ["index", "session/[id]"],
		},
	];

	for (const testCase of cases) {
		it(testCase.title, () => {
			expect(names(planTopLevelStack(testCase.start, testCase.target))).toEqual(
				testCase.expected,
			);
		});
	}

	it("picking the screen already showing is a no-op, by reference", () => {
		const start = [home, route("settings")];
		expect(planTopLevelStack(start, { name: "settings" })).toBe(start);
		// The same session with owner metadata already on the route still reads
		// as the same screen; a reset would remount its input.
		const remoteStart = [
			home,
			route("session/[id]", { id: "A", remote: "1", owner: "peer" }),
		];
		expect(planTopLevelStack(remoteStart, sessionTarget("A"))).toBe(
			remoteStart,
		);
	});

	it("Home keeps its route key across a pick", () => {
		const next = planTopLevelStack(
			[home, route("settings")],
			sessionTarget("B"),
		);
		expect(next[0]).toBe(home);
		expect(next[0]?.key).toBe("index-home-key");
		expect(next[1]?.key).not.toBe(undefined);
	});

	it("inserts a fresh Home when the stack has no index route", () => {
		const next = planTopLevelStack([route("settings")], sessionTarget("B"));
		expect(names(next)).toEqual(["index", "session/[id]"]);
		expect(next[0]?.key).toBeDefined();
	});

	it("keeps the target's params so a remote session stays remote", () => {
		const next = planTopLevelStack([home], {
			name: "session/[id]",
			params: { id: "A", remote: "1", owner: "peer" },
		});
		expect(next[1]?.params).toEqual({
			id: "A",
			remote: "1",
			owner: "peer",
		});
	});
});

describe("topLevelResetFor", () => {
	const rootWith = (routes: StackRouteLike[], key = "stack-key") => ({
		routes: [
			{
				name: "(app)",
				state: {
					key,
					type: "stack",
					stale: false,
					routeNames: routes.map((r) => r.name),
					index: routes.length - 1,
					routes,
				},
			},
		],
	});

	it("targets the (app) stack and preserves its state fields", () => {
		const action = topLevelResetFor(rootWith([home, route("settings")]), {
			name: "projects",
		});
		expect(action).not.toBeNull();
		expect(action?.type).toBe("RESET");
		expect(action?.target).toBe("stack-key");
		expect(action?.payload.stale).toBe(false);
		expect(action?.payload.routeNames).toEqual(["index", "settings"]);
		expect(names(action?.payload.routes ?? [])).toEqual(["index", "projects"]);
		expect(action?.payload.index).toBe(1);
	});

	it("returns null for the screen already showing and for an unmounted stack", () => {
		const root = rootWith([home, route("settings")]);
		expect(topLevelResetFor(root, { name: "settings" })).toBeNull();
		expect(topLevelResetFor({ routes: [] }, { name: "settings" })).toBeNull();
		expect(topLevelResetFor(null, { name: "settings" })).toBeNull();
	});

	it("finds the (app) stack only when it carries a state key", () => {
		expect(appStackOf(rootWith([home]))?.key).toBe("stack-key");
		expect(
			appStackOf({ routes: [{ name: "(app)", state: { routes: [home] } }] }),
		).toBeNull();
	});
});

describe("pathForTarget", () => {
	it("builds URLs for the cold-start fallback", () => {
		expect(pathForTarget({ name: HOME_ROUTE_NAME })).toBe("/");
		expect(pathForTarget({ name: "notifications/index" })).toBe(
			"/notifications",
		);
		expect(pathForTarget({ name: "settings" })).toBe("/settings");
		expect(pathForTarget(sessionTarget("a b"))).toBe("/session/a%20b");
		expect(
			pathForTarget({
				name: "team-bridge/[tenantId]/[conversationId]",
				params: { tenantId: "t", conversationId: "c" },
			}),
		).toBe("/team-bridge/t/c");
	});
});

/* #429: a Team Bridge channel is a top-level screen like a session, so every
 *  way into one — a row, the profile card, the drawer, a notification tap —
 *  goes through the same plan. Before, those pushed, and a channel opened from
 *  a session sat ON the session: the edge swipe went back to it. */
describe("planTopLevelStack: Team Bridge channels (#429)", () => {
	const CHANNEL = "team-bridge/[tenantId]/[conversationId]";
	const THREAD = "team-bridge/[tenantId]/[conversationId]/thread/[rootId]";
	const channel = (conversationId: string) => ({
		name: CHANNEL,
		params: { tenantId: "t", conversationId },
	});

	it("[Home, session] → a channel is [Home, channel], not [Home, session, channel]", () => {
		const next = planTopLevelStack(
			[home, route("session/[id]", { id: "A" })],
			channel("humans"),
		);
		expect(names(next)).toEqual(["index", CHANNEL]);
		expect(next[0]).toBe(home);
	});

	it("#a → #b gets a fresh key, so #a unmounts and saves its draft", () => {
		const a = route(CHANNEL, { tenantId: "t", conversationId: "a" });
		const next = planTopLevelStack([home, a], channel("b"));
		expect(names(next)).toEqual(["index", CHANNEL]);
		expect(next[1]?.key).not.toBe(a.key);
		expect(next[1]?.params).toEqual({ tenantId: "t", conversationId: "b" });
	});

	it("the channel already showing is a no-op, by reference", () => {
		const start = [
			home,
			route(CHANNEL, { tenantId: "t", conversationId: "a" }),
		];
		expect(planTopLevelStack(start, channel("a"))).toBe(start);
	});

	it("the Team Bridge list replaces whatever top-level screen is showing", () => {
		expect(
			names(
				planTopLevelStack([home, route("session/[id]", { id: "A" })], {
					name: "team-bridge",
				}),
			),
		).toEqual(["index", "team-bridge"]);
	});

	it("a thread opens over its channel: [Home, channel, thread]", () => {
		const target = {
			...channel("a"),
			nested: [
				{
					name: THREAD,
					params: { tenantId: "t", conversationId: "a", rootId: "r" },
				},
			],
		};
		const next = planTopLevelStack(
			[home, route("session/[id]", { id: "A" })],
			target,
		);
		expect(names(next)).toEqual(["index", CHANNEL, THREAD]);
		expect(next[2]?.params).toEqual({
			tenantId: "t",
			conversationId: "a",
			rootId: "r",
		});
		// The same thread already showing over its channel: nothing to do.
		expect(planTopLevelStack(next, target)).toBe(next);
		// The channel alone is not the thread: the thread still opens.
		const bare = [home, route(CHANNEL, { tenantId: "t", conversationId: "a" })];
		expect(names(planTopLevelStack(bare, target))).toEqual([
			"index",
			CHANNEL,
			THREAD,
		]);
	});
});

describe("pathForTarget for Team Bridge (#429)", () => {
	it("keeps non-segment params as the query, as the push path did", () => {
		expect(
			pathForTarget({
				name: "team-bridge/[tenantId]/[conversationId]",
				params: {
					tenantId: "t",
					conversationId: "c",
					messageId: "m 1",
					seq: "4",
				},
			}),
		).toBe("/team-bridge/t/c?messageId=m+1&seq=4");
	});

	it("a nested chain falls back to its deepest page's URL", () => {
		expect(
			pathForTarget({
				name: "team-bridge/[tenantId]/[conversationId]",
				params: { tenantId: "t", conversationId: "c" },
				nested: [
					{
						name: "team-bridge/[tenantId]/[conversationId]/thread/[rootId]",
						params: { tenantId: "t", conversationId: "c", rootId: "r" },
					},
				],
			}),
		).toBe("/team-bridge/t/c/thread/r");
	});
});

/* #429 hypothesis (B): expo-router's push/replace target the ROOT stack whenever
 *  the root's focused route is not `(app)` (`findDivergentState`), so
 *  `replace("/")` or a Team Bridge push from an `(auth)` screen leaves a second
 *  `(app)` on the root. A channel inside it then pops with the ROOT stack's edge
 *  swipe and reveals the first `(app)` — a session. The reset collapses the
 *  root to exactly one `(app)`, the one the reader is looking at. */
describe("topLevelResetFor: the root keeps exactly one (app) (#429)", () => {
	const CHANNEL = "team-bridge/[tenantId]/[conversationId]";
	const channel = {
		name: CHANNEL,
		params: { tenantId: "t", conversationId: "humans" },
	};
	const appRoute = (key: string, routes: StackRouteLike[]) => ({
		key,
		name: "(app)",
		state: {
			key: `${key}-stack`,
			type: "stack",
			stale: false as const,
			routeNames: ["index", "session/[id]", CHANNEL],
			index: routes.length - 1,
			routes,
		},
	});
	const rootOf = (
		routes: Array<{ key: string; name: string; state?: unknown }>,
		index = routes.length - 1,
	) => ({
		key: "root-stack",
		type: "stack",
		stale: false as const,
		routeNames: ["(app)", "(auth)", "+not-found"],
		index,
		routes,
	});
	type RootPayload = {
		index: number;
		routes: Array<{
			key: string;
			name: string;
			state?: { key?: string; index?: number; routes: StackRouteLike[] };
		}>;
	};
	const appEntries = (payload: RootPayload) =>
		payload.routes.filter((route) => route.name === "(app)");

	it("a clean root is left alone: the reset targets the (app) stack", () => {
		const root = rootOf([
			appRoute("app-1", [home, route("session/[id]", { id: "A" })]),
		]);
		const action = topLevelResetFor(root as never, channel);
		expect(action?.target).toBe("app-1-stack");
	});

	it("two (app) entries collapse to one, keeping the one on screen", () => {
		const visibleHome = { key: "home-2", name: "index" };
		const root = rootOf([
			appRoute("app-1", [home, route("session/[id]", { id: "A" })]),
			appRoute("app-2", [visibleHome]),
		]);
		const action = topLevelResetFor(root as never, channel);
		expect(action?.target).toBe("root-stack");
		const payload = action?.payload as unknown as RootPayload;
		expect(appEntries(payload)).toHaveLength(1);
		expect(payload.routes).toHaveLength(1);
		expect(payload.index).toBe(0);
		const [app] = payload.routes;
		expect(app?.key).toBe("app-2");
		expect(app?.state?.key).toBe("app-2-stack");
		expect(names(app?.state?.routes ?? [])).toEqual(["index", CHANNEL]);
		expect(app?.state?.routes[0]).toBe(visibleHome);
		expect(app?.state?.index).toBe(1);
	});

	it("an (auth) screen over (app) is dropped, so the pick is what shows", () => {
		const root = rootOf([
			appRoute("app-1", [home, route("session/[id]", { id: "A" })]),
			{ key: "auth", name: "(auth)" },
		]);
		const action = topLevelResetFor(root as never, { name: "team-bridge" });
		expect(action?.target).toBe("root-stack");
		const payload = action?.payload as unknown as RootPayload;
		expect(payload.routes.map((r) => r.key)).toEqual(["app-1"]);
		expect(names(payload.routes[0]?.state?.routes ?? [])).toEqual([
			"index",
			"team-bridge",
		]);
		expect(payload.routes[0]?.state?.routes[0]).toBe(home);
	});

	it("[(auth), (app)] is not canonical: the reset drops welcome under the (app) (R1-1)", () => {
		/* Cold start → welcome replaces (app) → Team Bridge's NAVIGATE pushes a
		 *  new (app) on the root: welcome would sit under every channel, and the
		 *  root's edge swipe would pop back to it. */
		const root = rootOf([
			{ key: "auth", name: "(auth)" },
			appRoute("app-1", [home, route("team-bridge")]),
		]);
		const action = topLevelResetFor(root as never, channel);
		expect(action?.target).toBe("root-stack");
		const payload = action?.payload as unknown as RootPayload;
		expect(payload.routes.map((r) => r.key)).toEqual(["app-1"]);
		expect(payload.index).toBe(0);
		expect(names(payload.routes[0]?.state?.routes ?? [])).toEqual([
			"index",
			CHANNEL,
		]);
		expect(payload.routes[0]?.state?.routes[0]).toBe(home);
	});

	it("[(auth)] alone resets the root to one fresh (app), never a root push (R1-1)", () => {
		const root = rootOf([{ key: "auth", name: "(auth)" }]);
		const action = topLevelResetFor(root as never, channel);
		expect(action?.target).toBe("root-stack");
		const payload = action?.payload as unknown as RootPayload & {
			routeNames: string[];
			stale: boolean;
		};
		expect(payload.routes).toHaveLength(1);
		expect(payload.index).toBe(0);
		expect(payload.routeNames).toEqual(["(app)", "(auth)", "+not-found"]);
		const [app] = payload.routes as Array<{
			name: string;
			state?: { key?: string; stale?: boolean; routes: StackRouteLike[] };
		}>;
		expect(app?.name).toBe("(app)");
		expect(names(app?.state?.routes ?? [])).toEqual(["index", CHANNEL]);
		expect(app?.state?.routes[1]?.params).toEqual(channel.params);
		/* No key and no `stale: false`: the (app) navigator mounting under the
		 *  reset rehydrates the partial state (routeNames, keys) itself. */
		expect(app?.state).not.toHaveProperty("stale");
		expect(app?.state).not.toHaveProperty("key");
	});

	it("the hook resets a ready root with no (app) instead of navigating (R1-1)", () => {
		const root = rootOf([{ key: "auth", name: "(auth)" }]);
		const open = topLevelOpenFor(root as never, { name: "team-bridge" });
		expect(open?.kind).toBe("reset");
		/* Only a container that is not ready (no state to read) takes the URL. */
		expect(topLevelOpenFor(undefined, { name: "team-bridge" })).toEqual({
			kind: "navigate",
			path: "/team-bridge",
		});
		/* A canonical root with the target already showing: nothing to do. */
		const shown = rootOf([appRoute("app-1", [home, route("team-bridge")])]);
		expect(topLevelOpenFor(shown as never, { name: "team-bridge" })).toBeNull();
	});

	it("collapses even when the target is already showing in the kept (app)", () => {
		const shown = route(CHANNEL, { tenantId: "t", conversationId: "humans" });
		const root = rootOf([
			appRoute("app-1", [home, route("session/[id]", { id: "A" })]),
			appRoute("app-2", [home, shown]),
		]);
		const action = topLevelResetFor(root as never, channel);
		const payload = action?.payload as unknown as RootPayload;
		expect(payload.routes.map((r) => r.key)).toEqual(["app-2"]);
		// Nothing to change inside: the channel keeps its key and mounted state.
		expect(payload.routes[0]?.state?.routes[1]).toBe(shown);
	});
});
