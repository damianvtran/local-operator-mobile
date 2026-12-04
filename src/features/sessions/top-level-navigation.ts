/**
 * The stack model: every drawer pick is a REPLACE of the top-level screen, not
 * a push. The stack is always `[Home]` or `[Home, T]` (plus nested pages above
 * T), Home keeps its route key so its draft and scroll position survive, and
 * the swap happens under the closing panel with no slide.
 *
 * WHY A `RESET` AND NOT `router.replace`. `replace` only swaps the route on
 * top: from `[Home, Settings, Theme]` it would leave Theme's parent missing, or
 * produce `[Home, Settings, Projects]` — two top-level screens in one stack,
 * which is exactly the shape the model forbids. `dismissTo` + `push` animates
 * twice. One key-preserving RESET on the `(app)` stack is the single action that
 * says what the model means.
 *
 * WHY THE PAYLOAD SPREADS THE EXISTING STATE. React Navigation's BASE `RESET`
 * returns the payload as the new state only when it does not carry
 * `stale: false`; a bare `{ index, routes }` would drop `routeNames`, `key` and
 * `preloadedRoutes`, and a partial state is not a state. The stack router
 * rehydrates a missing route key, so a fresh destination may omit one; the
 * spread also keeps `routeNames` valid, which is what the router checks before
 * accepting the reset at all.
 */
import { router, useNavigationContainerRef } from "expo-router";
import { useCallback } from "react";

/** Home's route name inside the `(app)` group (`app/(app)/index.tsx`). */
export const HOME_ROUTE_NAME = "index";

/** The group route that owns the app stack (`app/(app)/_layout.tsx`). */
export const APP_GROUP_ROUTE_NAME = "(app)";

export type TopLevelTarget = {
	/** Expo Router's route name, e.g. `settings` or `session/[id]`. */
	name: string;
	/** Dynamic-segment values, carried to the route as its params. */
	params?: Record<string, string>;
	/**
	 * Nested pages opened above the target in the same reset, outermost first —
	 * a Team Bridge reply thread over its channel. A notification tap lands on
	 * the thread, and its back must reach the channel the model puts under it
	 * (`[Home, T, nested…]`), not whatever screen was showing before the tap.
	 */
	nested?: ReadonlyArray<Omit<TopLevelTarget, "nested">>;
};

export type StackRouteLike = {
	name: string;
	key?: string;
	params?: Record<string, unknown>;
};

/** The subset of the `(app)` stack state the reset reads and spreads. */
export type AppStackStateLike = {
	key?: string;
	index?: number;
	routeNames?: string[];
	type?: string;
	stale?: boolean;
	routes: StackRouteLike[];
};

type RootRouteLike = { key?: string; name: string; state?: AppStackStateLike };

/** The subset of the root navigation state that locates the `(app)` stack. */
export type RootStateLike = {
	key?: string;
	index?: number;
	routeNames?: string[];
	type?: string;
	stale?: boolean;
	routes: RootRouteLike[];
};

export type TopLevelResetAction =
	| {
			type: "RESET";
			target: string;
			payload: AppStackStateLike & { index: number; routes: StackRouteLike[] };
	  }
	| {
			type: "RESET";
			target: string;
			payload: RootStateLike & { index: number; routes: RootRouteLike[] };
	  };

/** A route for a session destination; `extra` carries owner metadata for a
 *  remote row exactly as `sessionLocation` puts it in the URL. */
export const sessionTarget = (
	sessionId: string,
	extra?: Record<string, string>,
): TopLevelTarget => ({
	name: "session/[id]",
	params: { id: sessionId, ...extra },
});

let keySeed = 0;
const routeKey = (name: string): string => {
	keySeed += 1;
	return `${name}-${keySeed}`;
};

const sameParams = (route: StackRouteLike, target: TopLevelTarget): boolean => {
	const wanted = Object.entries(target.params ?? {});
	return wanted.every(
		([key, value]) => String(route.params?.[key]) === String(value),
	);
};

const sameRoute = (route: StackRouteLike, target: TopLevelTarget): boolean =>
	route.name === target.name && sameParams(route, target);

/**
 * The routes a drawer pick produces.
 *
 * - Home keeps the existing route object (and therefore its key and mounted
 *   state) whenever it is already in the stack; a stack with no `index` route
 *   gets a fresh one inserted.
 * - Picking the screen already on top is a no-op — the SAME array is returned,
 *   which the hook reads as "only close the drawer". With `nested` pages the
 *   whole chain must already be showing.
 * - Every other pick drops everything above Home and puts the destination (and
 *   its nested pages) there, each under a fresh key: a different channel must
 *   unmount the old one, whose unmount is what saves its draft
 *   (`team-bridge/thread-drafts.ts`).
 */
export const planTopLevelStack = (
	routes: readonly StackRouteLike[],
	target: TopLevelTarget,
): StackRouteLike[] => {
	const home = routes.find((route) => route.name === HOME_ROUTE_NAME);
	const base: StackRouteLike[] = home
		? [home]
		: [{ key: routeKey(HOME_ROUTE_NAME), name: HOME_ROUTE_NAME }];
	if (target.name === HOME_ROUTE_NAME) {
		// Already Home alone: nothing to reset, no key to churn.
		return routes.length === 1 && home ? (routes as StackRouteLike[]) : base;
	}
	const chain = [target, ...(target.nested ?? [])];
	const showing =
		routes.length === chain.length + 1 &&
		routes[0]?.name === HOME_ROUTE_NAME &&
		chain.every((page, at) => {
			const shown = routes[at + 1];
			return shown !== undefined && sameRoute(shown, page);
		});
	if (showing) return routes as StackRouteLike[];
	return [
		...base,
		...chain.map((page) => ({
			key: routeKey(page.name),
			name: page.name,
			params: page.params,
		})),
	];
};

const mountedApp = (
	route: RootRouteLike | undefined,
): route is RootRouteLike & { state: AppStackStateLike & { key: string } } =>
	route?.name === APP_GROUP_ROUTE_NAME &&
	typeof route.state?.key === "string" &&
	Array.isArray(route.state.routes);

/** The root's focused route: the last one when the state names no index. */
const focusedRootRoute = (rootState: RootStateLike) =>
	rootState.routes[rootState.index ?? rootState.routes.length - 1];

/**
 * The `(app)` stack inside a root state, or null when it is not mounted yet.
 * With more than one `(app)` on the root it is the one on screen (the focused
 * route, else the last mounted one): resetting a stack hidden under another
 * would change nothing the reader can see.
 */
export const appStackOf = (
	rootState: RootStateLike | null | undefined,
): { key: string; state: AppStackStateLike; route: RootRouteLike } | null => {
	if (!rootState) return null;
	const focused = focusedRootRoute(rootState);
	const app = mountedApp(focused)
		? focused
		: rootState.routes.filter(mountedApp).at(-1);
	if (!app?.state?.key) return null;
	return { key: app.state.key, state: app.state, route: app };
};

/**
 * Whether the root is the model's shape: one `(app)` and nothing else.
 *
 * WHY THE ROOT IS CHECKED AT ALL (#429). Expo Router aims a push or replace at
 * the deepest navigator where the current state and the destination agree
 * (`findDivergentState`), and it only descends while the root's FOCUSED route
 * is `(app)`. So `replace("/")` or a Team Bridge push from an `(auth)` screen
 * acts on the ROOT stack and leaves a second `(app)` there. A top-level screen
 * inside that second group is then popped by the root stack's edge swipe — its
 * own `gestureEnabled: false` cannot stop a gesture that belongs to the parent
 * — and the reader slides back into the first group's session.
 *
 * WHY NOTHING ELSE MAY SIT BESIDE IT (R1-1). Counting `(app)` entries is not
 * enough: a cold start lands on welcome by replacing `(app)` with `(auth)`, and
 * a Team Bridge open from there pushes a new `(app)` on the root. The result,
 * `[(auth), (app)]`, has one `(app)` on screen, yet the root's edge swipe pops
 * that `(app)` back to welcome under every channel.
 */
const rootIsCanonical = (
	rootState: RootStateLike,
	app: RootRouteLike,
): boolean => rootState.routes.length === 1 && rootState.routes[0] === app;

/**
 * The RESET action for a pick, or null when there is nothing to do (the target
 * is already showing on a canonical root) or nothing to read (no root, or a root
 * with neither a mounted `(app)` nor a key to reset).
 *
 * On a canonical root it resets the `(app)` stack alone. Otherwise it resets
 * the ROOT to that one `(app)` carrying the planned stack, dropping any second
 * `(app)` and any `(auth)` screen beside it: a top-level pick is where the
 * reader asked to be, and the model has nothing beside or above `[Home, T]`.
 *
 * A root with no `(app)` mounted at all (`[(auth)]`: welcome after a cold
 * start) is reset to a FRESH `(app)` rather than navigated: a root `NAVIGATE`
 * pushes the group beside `(auth)` and recreates the R1-1 shape. That `(app)`
 * state carries no key and no `stale: false`, so the stack navigator mounting
 * under the reset rehydrates it (keys, `routeNames`, `index`).
 */
export const topLevelResetFor = (
	rootState: RootStateLike | null | undefined,
	target: TopLevelTarget,
): TopLevelResetAction | null => {
	if (!rootState) return null;
	const app = appStackOf(rootState);
	if (!app) {
		if (typeof rootState.key !== "string") return null;
		return {
			type: "RESET",
			target: rootState.key,
			payload: {
				...rootState,
				index: 0,
				routes: [
					{
						name: APP_GROUP_ROUTE_NAME,
						state: { routes: planTopLevelStack([], target) },
					},
				],
			},
		};
	}
	const routes = planTopLevelStack(app.state.routes, target);
	const appState = {
		...app.state,
		index: Math.max(0, routes.length - 1),
		routes,
	};
	if (
		rootIsCanonical(rootState, app.route) ||
		typeof rootState.key !== "string"
	) {
		if (routes === app.state.routes) return null;
		return { type: "RESET", target: app.key, payload: appState };
	}
	return {
		type: "RESET",
		target: rootState.key,
		payload: {
			...rootState,
			index: 0,
			routes: [
				{
					...app.route,
					state: routes === app.state.routes ? app.state : appState,
				},
			],
		},
	};
};

/**
 * A target's URL, used only by the cold-start fallback below: the deepest
 * nested page's, since that is where the reader asked to land. Params that are
 * not path segments ride as the query, which is how the routes read them (a
 * notification's `messageId`/`seq` anchor, a remote session's owner) — a cold
 * tap must not lose the anchor the push path used to carry in its URL.
 */
export const pathForTarget = (target: TopLevelTarget): string => {
	const leaf = target.nested?.at(-1) ?? target;
	if (leaf.name === HOME_ROUTE_NAME) return "/";
	const visible = leaf.name.endsWith("/index")
		? leaf.name.slice(0, -"/index".length)
		: leaf.name;
	const segments = new Set<string>();
	const path = visible.replace(/\[([^\]]+)\]/g, (_segment, key: string) => {
		segments.add(key);
		return encodeURIComponent(leaf.params?.[key] ?? "");
	});
	const query = new URLSearchParams(
		Object.entries(leaf.params ?? {}).filter(([key]) => !segments.has(key)),
	).toString();
	return query ? `/${path}?${query}` : `/${path}`;
};

/**
 * What one top-level open does: a RESET, the URL fallback, or nothing.
 *
 * Only a root that cannot be reset takes the URL — the cold-start deep link,
 * before the container has a state to read. A ready root with no `(app)` is a
 * reset like any other (R1-1).
 */
export const topLevelOpenFor = (
	rootState: RootStateLike | null | undefined,
	target: TopLevelTarget,
):
	| { kind: "reset"; action: TopLevelResetAction }
	| { kind: "navigate"; path: string }
	| null => {
	const action = topLevelResetFor(rootState, target);
	if (action) return { kind: "reset", action };
	/* No action over a mounted `(app)` means the target is already showing. */
	return appStackOf(rootState)
		? null
		: { kind: "navigate", path: pathForTarget(target) };
};

/**
 * The one way a top-level destination is opened: reset the `(app)` stack to
 * `[Home, target]` (or `[Home]`), key-preserving, with the drawer already
 * closing over the swap.
 *
 * A ref that is not ready — the cold-start deep link, before the container has
 * mounted — falls back to `router.navigate` with the target's URL, because a
 * reset needs a state to read.
 */
export const useOpenTopLevel = (): ((target: TopLevelTarget) => void) => {
	const navigationRef = useNavigationContainerRef();
	return useCallback(
		(target: TopLevelTarget) => {
			const root = navigationRef.isReady()
				? (navigationRef.getRootState() as RootStateLike | undefined)
				: undefined;
			const open = topLevelOpenFor(root, target);
			if (open?.kind === "reset") navigationRef.dispatch(open.action as never);
			else if (open?.kind === "navigate") router.navigate(open.path as never);
		},
		[navigationRef],
	);
};
