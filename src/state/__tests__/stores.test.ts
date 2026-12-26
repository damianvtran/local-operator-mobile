// biome-ignore-all lint/performance/useTopLevelRegex: a regex literal inside an
// assertion is not a hot path — there is no per-frame work here to hoist out of.
// biome-ignore-all lint/style/noNonNullAssertion: an assertion after an explicit
// length/definedness check is the guard; a longhand local for it would obscure it.
/**
 * The four stores, as state machines.
 *
 * These tests are about the RULES, not the plumbing: that only `startRoute` may
 * create a route, that a repaint arrives and leaves no stale row behind, that the
 * first frame of a new connection wins even when its version looks older, that a
 * dropped stream keeps its data, and that an ended or degraded session is readable
 * from the receipts local-operator PR #1784 added.
 */

import { describe, expect, it } from "vitest";

import type { SessionProjection, SessionSummary } from "../../contracts";
import { parsePayload } from "../../contracts";
import { type ErrorSurface, relayErrorFromResponse } from "../../relay";
import { loadFixture } from "../../testing/fixtures";
import {
	createConfigStore,
	createConnectionStore,
	createListStore,
	createProjectionStore,
	hasDegradedListing,
	isSessionEnded,
	isSessionViewStale,
	isUsable,
	readEntry,
	searchLoadedSessions,
	sessionTitle,
} from "../index";

function listFrame(): {
	sessions: SessionSummary[];
	degraded: string[];
	capabilities: Record<string, unknown>;
} {
	const fixture = loadFixture<{ data: unknown }>("sse/sse-list-frame.json");
	return parsePayload("sessionListFrame", fixture.data);
}

/** A projection frame from a named capture, parsed through the real schema —
 *  the fixtures' README is explicit that a sample is fed to the parser under
 *  test rather than to a hand-written encoder. */
function projectionFrom(rel: string): SessionProjection {
	const fixture = loadFixture<{ data: unknown }>(rel);
	return parsePayload("sessionProjection", fixture.data);
}

function projection(): SessionProjection {
	return projectionFrom("sse/sse-projection-live-idle.json");
}

function failure(overrides: {
	surface?: ErrorSurface;
	displayableMessage?: string;
	retryAfterMs?: number | null;
}) {
	return {
		surface: "computer-offline" as const,
		displayableMessage: "Tunnel temporarily unavailable",
		...overrides,
	};
}

describe("the connection store is the only place a route starts or ends", () => {
	it("starts a Radient route in discovery and a custom route in minting", () => {
		const store = createConnectionStore();
		store.getState().startRoute({
			mode: "radient",
			hostname: `${"a".repeat(32)}-lop.radienthq.com`,
			tunnelId: "t1",
		});
		expect(store.getState().phase).toBe("discovering");

		store.getState().endRoute();
		store.getState().startRoute({
			mode: "custom",
			baseUrl: "https://relay.example",
			allowInsecure: false,
		});
		expect(store.getState().phase).toBe("minting");
	});

	it("exposes no action other than start/end that changes the route", () => {
		const store = createConnectionStore();
		const route = {
			mode: "custom",
			baseUrl: "https://relay.example",
			allowInsecure: false,
		} as const;
		store.getState().startRoute(route);
		const revision = store.getState().revision;

		/* Every other action, in turn: none of them may touch the route. */
		store.getState().setComputers([]);
		store.getState().selectComputer({
			tunnelId: "t1",
			name: "laptop",
			deviceId: "d1",
			hostname: "h",
			status: "ready",
			rawStatus: "active",
			supportsLocalOperator: true,
			billing: { eligible: null, message: null },
			updatedAt: 0,
		});
		store.getState().markLive({ accountLabel: "damian" });
		store.getState().markReminting();
		store.getState().markDegraded({ detail: "quiet" });
		store.getState().noteFailure(failure({ surface: "retry" }));

		expect(store.getState().route).toEqual(route);
		expect(store.getState().revision).toBe(revision);
	});

	it("ignores a computer pick with no route, so a stale picker cannot mint", () => {
		const store = createConnectionStore();
		store.getState().selectComputer({
			tunnelId: "t1",
			name: "laptop",
			deviceId: "d1",
			hostname: "h",
			status: "ready",
			rawStatus: "active",
			supportsLocalOperator: true,
			billing: { eligible: null, message: null },
			updatedAt: 0,
		});
		expect(store.getState().phase).toBe("signed-out");
		expect(store.getState().tunnelId).toBeNull();
	});

	it("keeps the account's computers when discovery finishes before a route starts", () => {
		/* Radient discovery lists an ACCOUNT's computers before any route exists —
		 *  the route is what picking one of them creates — so a store that drops
		 *  the list while `route` is null leaves the picker on "Set up a computer"
		 *  for an account with tunnels (PR #120 QA round 1, Q1). */
		const store = createConnectionStore();
		const discovered = {
			tunnelId: "t1",
			name: "laptop",
			deviceId: "d1",
			hostname: "h",
			status: "ready",
			rawStatus: "active",
			supportsLocalOperator: true,
			billing: { eligible: null, message: null },
			updatedAt: 0,
		} as const;
		store.getState().setComputers([discovered]);
		expect(store.getState().computers).toEqual([discovered]);
		/* Recording the list is not a route switch: still signed out, no route. */
		expect(store.getState().route).toBeNull();
		expect(store.getState().phase).toBe("signed-out");

		/* Sign-out still empties it: `endRoute` resets to the initial snapshot. */
		store.getState().endRoute();
		expect(store.getState().computers).toEqual([]);
	});

	it("keeps the account's computers through a Radient route start, not a custom one", () => {
		/* Picking a computer starts a Radient route; resetting the list there erased
		 *  the list the reader picked from (PR #121 review round 1, R1-M1). */
		const store = createConnectionStore();
		const discovered = {
			tunnelId: "t1",
			name: "laptop",
			deviceId: "d1",
			hostname: "h",
			status: "ready",
			rawStatus: "active",
			supportsLocalOperator: true,
			billing: { eligible: null, message: null },
			updatedAt: 0,
		} as const;
		store.getState().setComputers([discovered]);
		store.getState().noteDiscoveryFailure("unreachable");
		store.getState().startRoute({
			mode: "radient",
			hostname: "h",
			tunnelId: "t1",
		});
		expect(store.getState().computers).toEqual([discovered]);
		expect(store.getState().discoveryFailure).toBe("unreachable");
		/* A custom route is another identity: Radient's rows do not follow it. */
		store.getState().startRoute({
			mode: "custom",
			baseUrl: "https://relay.example",
			allowInsecure: false,
		});
		expect(store.getState().computers).toEqual([]);
		expect(store.getState().discoveryFailure).toBeNull();
	});

	it("hides a removed computer from a discovery that finishes before a route starts", () => {
		/* PR #121 dropped `setComputers`' route guard and PR #120 added the hidden
		 *  filter to the same action; the merge must keep both. A route-free
		 *  discovery (sign-in, cold-start restore) is exactly where a removed
		 *  computer would come back if the filter only ran with a route
		 *  (PR #120 review round 2, merge-conflict note). */
		const store = createConnectionStore();
		const visible = {
			tunnelId: "t1",
			name: "laptop",
			deviceId: "d1",
			hostname: "h1",
			status: "ready",
			rawStatus: "active",
			supportsLocalOperator: true,
			billing: { eligible: null, message: null },
			updatedAt: 0,
		} as const;
		const removed = {
			...visible,
			tunnelId: "t2",
			name: "old desktop",
			deviceId: "d2",
			hostname: "h2",
		} as const;
		store.getState().setHiddenTunnelIds(["t2"]);
		store.getState().setComputers([visible, removed]);
		expect(store.getState().route).toBeNull();
		expect(store.getState().computers).toEqual([visible]);
		expect(store.getState().hiddenTunnelIds).toEqual(["t2"]);
	});

	it("keeps the unfiltered discovery for the switcher, and an un-hide relists at once (M2a)", () => {
		/* The switcher's "not connected" section needs a removed computer the account
		 *  still lists; every other reader keeps the filtered `computers`. */
		const store = createConnectionStore();
		const visible = {
			tunnelId: "t1",
			name: "laptop",
			deviceId: "d1",
			hostname: "h1",
			status: "ready",
			rawStatus: "active",
			supportsLocalOperator: true,
			billing: { eligible: null, message: null },
			updatedAt: 0,
		} as const;
		const removed = { ...visible, tunnelId: "t2", hostname: "h2" } as const;
		store.getState().setHiddenTunnelIds(["t2"]);
		store.getState().setComputers([visible, removed]);
		expect(store.getState().computers).toEqual([visible]);
		expect(store.getState().discoveredComputers).toEqual([visible, removed]);
		store.getState().unhideComputer("t2");
		expect(store.getState().computers).toEqual([visible, removed]);
		/* `computerId` belongs to a route: ignored without one, reset by the next. */
		store.getState().noteComputer("saved-1");
		expect(store.getState().computerId).toBeNull();
		store
			.getState()
			.startRoute({ mode: "radient", hostname: "h1", tunnelId: "t1" });
		store.getState().noteComputer("saved-1");
		expect(store.getState().computerId).toBe("saved-1");
		store
			.getState()
			.startRoute({ mode: "radient", hostname: "h2", tunnelId: "t2" });
		expect(store.getState().computerId).toBeNull();
		expect(store.getState().discoveredComputers).toHaveLength(2);
		store.getState().endRoute();
		expect(store.getState().discoveredComputers).toEqual([]);
	});

	it("keeps the visible list and the hidden set through a Radient pick", () => {
		/* Picking starts a Radient route: #121 carries the list across it and #120
		 *  carries the removed set, so neither a removed computer reappearing nor
		 *  the picker emptying may follow from the pick. */
		const store = createConnectionStore();
		const visible = {
			tunnelId: "t1",
			name: "laptop",
			deviceId: "d1",
			hostname: "h1",
			status: "ready",
			rawStatus: "active",
			supportsLocalOperator: true,
			billing: { eligible: null, message: null },
			updatedAt: 0,
		} as const;
		const removed = { ...visible, tunnelId: "t2", hostname: "h2" } as const;
		store.getState().setHiddenTunnelIds(["t2"]);
		store.getState().setComputers([visible, removed]);
		store.getState().startRoute({
			mode: "radient",
			hostname: "h1",
			tunnelId: "t1",
		});
		expect(store.getState().computers).toEqual([visible]);
		expect(store.getState().hiddenTunnelIds).toEqual(["t2"]);
		/* And a refresh on the new route still filters with the carried set. */
		store.getState().setComputers([visible, removed]);
		expect(store.getState().computers).toEqual([visible]);
	});

	it("records a discovery failure without touching the route, and a list clears it", () => {
		/* A failed LISTING is account state (design round 1, D2): it must not flip a
		 *  live route to refused, and the next successful discovery clears it. */
		const store = createConnectionStore();
		store.getState().startRoute({
			mode: "custom",
			baseUrl: "https://relay.example",
			allowInsecure: false,
		});
		store.getState().markLive();
		store.getState().noteDiscoveryFailure("rejected");
		expect(store.getState().phase).toBe("live");
		expect(store.getState().surface).toBeNull();
		expect(store.getState().discoveryFailure).toBe("rejected");
		store.getState().setComputers([]);
		expect(store.getState().discoveryFailure).toBeNull();
	});

	it("sends a sign-in failure back to signed-out and keeps the route", () => {
		const store = createConnectionStore();
		store.getState().startRoute({
			mode: "radient",
			hostname: `${"b".repeat(32)}-lop.radienthq.com`,
			tunnelId: "t1",
		});
		store.getState().markLive({ accountLabel: "damian" });
		store.getState().noteFailure(
			failure({
				surface: "sign-in",
				displayableMessage: "tunnel session expired",
			}),
		);
		/* The user is re-authenticating the SAME computer, not choosing a new one. */
		expect(store.getState().phase).toBe("signed-out");
		expect(store.getState().route).not.toBeNull();
		expect(store.getState().accountLabel).toBeNull();
	});

	it("keeps the failed state's own sentence and backoff for the screen to show", () => {
		const store = createConnectionStore();
		store.getState().startRoute({
			mode: "custom",
			baseUrl: "https://relay.example",
			allowInsecure: false,
		});
		store.getState().noteFailure(
			failure({
				surface: "console",
				displayableMessage: "This tunnel was revoked.",
				retryAfterMs: 120_000,
			}),
		);
		expect(store.getState().phase).toBe("refused");
		expect(store.getState().detail).toBe("This tunnel was revoked.");
		expect(store.getState().retryAfterMs).toBe(120_000);
	});

	it("stores the taxonomy's sentence for a junk body, never the body itself", () => {
		/* Review round 5, m2: the store's copy comes from `displayableMessage`, and these
		 * are the two shapes that used to reach a screen — `""` from a body-less 502 and
		 * a proxy's HTML error page. The suite built its failures from literals before,
		 * so reverting the store left every case green. */
		const store = createConnectionStore();
		store.getState().startRoute({
			mode: "custom",
			baseUrl: "https://relay.example",
			allowInsecure: false,
		});
		/* A REAL failure, classified by the taxonomy — not a hand-built literal. */
		store.getState().noteFailure(
			relayErrorFromResponse({
				status: 502,
				header: () => null,
				text: "",
			}),
		);
		expect(store.getState().detail).toBe("bad gateway");

		store.getState().noteFailure(
			relayErrorFromResponse({
				status: 502,
				header: () => null,
				text: "<html><body>502 Bad Gateway</body></html>",
			}),
		);
		expect(store.getState().detail).toBe("bad gateway");
		expect(store.getState().detail).not.toContain("<");
	});

	it("stores no copy at all for a client bug", () => {
		/* Review round 5, m4: `diagnostic` means the APP built a bad request, and a
		 * screen's answer is a retry affordance. Storing its sentence is what put
		 * "cross-origin request refused" in front of a user for a bug they cannot act on.
		 * `surface` is how a screen learns this, so it is still recorded. */
		const store = createConnectionStore();
		const refused = relayErrorFromResponse({
			status: 403,
			header: () => null,
			text: "<html><body>wrong origin</body></html>",
		});
		expect(refused.surface).toBe("diagnostic");
		store.getState().noteFailure(refused);
		expect(store.getState().surface).toBe("diagnostic");
		expect(store.getState().detail).toBeNull();
	});

	it("never blanks the route on a degraded read", () => {
		const store = createConnectionStore();
		store.getState().startRoute({
			mode: "custom",
			baseUrl: "https://relay.example",
			allowInsecure: false,
		});
		store.getState().markLive();
		store
			.getState()
			.markDegraded({ detail: "the relay has stopped answering" });
		expect(store.getState().phase).toBe("degraded");
		expect(isUsable(store.getState())).toBe(true);
	});

	it("clears everything on endRoute but keeps counting revisions", () => {
		const store = createConnectionStore();
		store.getState().startRoute({
			mode: "custom",
			baseUrl: "https://relay.example",
			allowInsecure: false,
		});
		store.getState().markLive({ accountLabel: "damian" });
		const revision = store.getState().revision;
		store.getState().endRoute();
		const state = store.getState();
		expect(state.route).toBeNull();
		expect(state.phase).toBe("signed-out");
		expect(state.accountLabel).toBeNull();
		expect(state.computers).toEqual([]);
		expect(state.revision).toBe(revision + 1);
		expect(isUsable(state)).toBe(false);
	});
});

describe("the list store replaces wholesale and keeps stale-but-labelled", () => {
	it("replaces the list rather than merging it", () => {
		const store = createListStore();
		const frame = listFrame();
		store.getState().applyFrame(frame);
		const firstCount = store.getState().sessions.length;

		store.getState().applyFrame({ ...frame, sessions: [] });
		expect(store.getState().sessions).toEqual([]);
		expect(firstCount).toBeGreaterThan(0);
		expect(store.getState().frameCount).toBe(2);
	});

	it("keeps the capabilities a later frame did not carry", () => {
		const store = createListStore();
		const frame = listFrame();
		store
			.getState()
			.applyFrame({ ...frame, capabilities: { features: { auth: 1 } } });
		/* A frame without capabilities must not blink the mic capability off. */
		store.getState().applyFrame({ ...frame, capabilities: undefined });
		expect(store.getState().capabilities.features).toEqual({ auth: 1 });
	});

	it("a live frame without capabilities drops cache-seeded remote_sessions but keeps the rest (PR #271 R1-5)", () => {
		const store = createListStore();
		const generation = store.getState().connectionGeneration;
		const remote = { available: true, version: 1 };
		store.getState().applyFrame(
			{
				...listFrame(),
				capabilities: { features: { auth: 1 }, remote_sessions: remote },
			} as never,
			500,
			generation,
			"cache",
		);
		/* A later CACHE paint without the block keeps it (still the old picture). */
		store
			.getState()
			.applyFrame(
				{ ...listFrame(), capabilities: undefined },
				600,
				generation,
				"cache",
			);
		expect(store.getState().capabilities.remote_sessions).toEqual(remote);
		/* A LIVE relay that omits the block cannot forward remote conversations:
		 *  the stale flags must not admit the remote gate. */
		store
			.getState()
			.applyFrame(
				{ ...listFrame(), capabilities: undefined },
				1_000,
				generation,
			);
		expect(store.getState().capabilities.remote_sessions).toBeUndefined();
		expect(store.getState().capabilities.features).toEqual({ auth: 1 });
	});

	it("withdraws cached prewarm on a flagless live frame without touching other start flags", () => {
		const store = createListStore();
		const generation = store.getState().connectionGeneration;
		const frame = {
			...listFrame(),
			capabilities: { session_start: { prewarm: true, effort: true } },
		};
		store.getState().applyFrame(frame, 500, generation, "cache");
		store
			.getState()
			.applyFrame({ ...listFrame(), capabilities: undefined }, 600, generation);
		expect(store.getState().capabilities.session_start).toEqual({
			effort: true,
		});
		expect(frame.capabilities.session_start.prewarm).toBe(true);
	});

	it("a warm-cache paint is not a live frame: liveFrameAt waits for the computer's own (PR #264 M1 after #246)", () => {
		const store = createListStore();
		const generation = store.getState().connectionGeneration;
		store.getState().applyFrame(listFrame(), 500, generation, "cache");
		// The paint shows rows and sets lastFrameAt, but the daemon has not spoken.
		expect(store.getState().lastFrameAt).toBe(500);
		expect(store.getState().liveFrameAt).toBeNull();
		store.getState().applyFrame(listFrame(), 1_000, generation);
		expect(store.getState().liveFrameAt).toBe(1_000);
		// A later cache paint never moves it, and reset() nulls it for the next route.
		store.getState().applyFrame(listFrame(), 1_500, generation, "cache");
		expect(store.getState().liveFrameAt).toBe(1_000);
		store.getState().reset();
		expect(store.getState().liveFrameAt).toBeNull();
	});

	it("labels rather than clears when the stream drops", () => {
		const store = createListStore();
		store.getState().applyFrame(listFrame());
		store.getState().markStale();
		expect(store.getState().stale).toBe(true);
		expect(store.getState().sessions.length).toBeGreaterThan(0);
	});

	it("does not claim staleness for a list that has never been painted", () => {
		const store = createListStore();
		store.getState().markStale();
		expect(store.getState().stale).toBe(true);
		store.getState().applyFrame(listFrame());
		store.getState().markStale();
		expect(store.getState().stale).toBe(true);
		expect(hasDegradedListing(store.getState())).toBe(false);
	});

	it("reports a degraded listing instead of an empty one", () => {
		const store = createListStore();
		store
			.getState()
			.applyFrame({ sessions: [], degraded: ["sessions"], capabilities: {} });
		expect(hasDegradedListing(store.getState())).toBe(true);
		expect(store.getState().sessions).toEqual([]);
	});

	it("searches only what is loaded, without re-sorting", () => {
		const sessions = listFrame().sessions;
		const found = searchLoadedSessions(sessions, "MOCK");
		expect(found.length).toBe(sessions.length);
		expect(searchLoadedSessions(sessions, "no-such-row")).toEqual([]);
		expect(sessionTitle({ conversation_name: "   " })).toBe("untitled");
	});
});

describe("the inbox counts follow the freshest answer, never an older one", () => {
	/* The bell and the rail read these; the inbox screen hands over its own
	 * answer's counts so all three agree the moment a read or dismiss lands,
	 * instead of a scan tick later (QA round 7 O2). */
	const block = (unread: number, highWater: number) => ({
		unread_count: unread,
		waiting_count: 1,
		waiting_unread_count: 1,
		high_water: highWater,
	});

	it("takes a page answer's counts when they are as new or newer", () => {
		const store = createListStore();
		store
			.getState()
			.applyFrame({ ...listFrame(), notifications: block(7, 40) });
		store
			.getState()
			.applyInboxCounts(block(6, 41), store.getState().connectionGeneration);
		expect(store.getState().notifications?.unread_count).toBe(6);
	});

	it("refuses a page answer older than the frame it holds", () => {
		const store = createListStore();
		store
			.getState()
			.applyFrame({ ...listFrame(), notifications: block(5, 50) });
		store
			.getState()
			.applyInboxCounts(block(7, 49), store.getState().connectionGeneration);
		expect(store.getState().notifications?.unread_count).toBe(5);
	});

	it("never turns a known count into unknown", () => {
		const store = createListStore();
		store
			.getState()
			.applyFrame({ ...listFrame(), notifications: block(5, 50) });
		store
			.getState()
			.applyInboxCounts({}, store.getState().connectionGeneration);
		expect(store.getState().notifications?.unread_count).toBe(5);
	});
});

describe("the projection store fences per connection and keeps the last snapshot", () => {
	it("accepts the first frame of a connection however its version compares", () => {
		const store = createProjectionStore();
		const first = projection();
		store.getState().applyFrame("s1", { ...first, version: 40 });
		store.getState().beginStream("s1");
		/* A reconnection: the daemon's epoch may restart, so the seed frame wins. */
		const decision = store
			.getState()
			.applyFrame("s1", { ...first, version: 3 });
		expect(decision).toBe("accepted-snapshot");
		expect(readEntry(store.getState(), "s1").version).toBe(3);
		expect(readEntry(store.getState(), "s1").awaitingSnapshot).toBe(false);
	});

	it("stamps newly accepted snapshots locally even when reconnect repeats a version", () => {
		const store = createProjectionStore();
		const epoch = () => readEntry(store.getState(), "s1").streamEpoch;
		const apply = (version: number) =>
			store.getState().applyFrame("s1", { ...projection(), version });
		store.getState().hydrate("s1", projection());
		expect(epoch()).toBeUndefined();
		store.getState().beginStream("s1");
		apply(10);
		const first = epoch();
		expect(first).toEqual(expect.any(Number));
		apply(11);
		apply(9);
		expect(epoch()).toBe(first);
		store.getState().endStream("s1");
		store.getState().beginStream("s1");
		expect(apply(11)).toBe("accepted-snapshot");
		expect(epoch()).not.toBe(first);
	});

	it("stamps the first accepted HTTP reopen frame without resetting the wire fence", () => {
		const store = createProjectionStore();
		const id = "reopen";
		const read = () => readEntry(store.getState(), id);
		const apply = (version: number, startsAttempt = false) =>
			store
				.getState()
				.applyFrame(id, { ...projection(), version }, startsAttempt);
		store.getState().beginStream(id);
		expect(apply(10, true)).toBe("accepted-snapshot");
		expect(apply(11)).toBe("accepted-newer");
		const initial = read().streamEpoch;
		// An automatic HTTP reopen does not call beginStream again. Its older
		// seed still drops, and cannot mark the painted text as a new baseline.
		expect(apply(9, true)).toBe("dropped-older");
		expect(read()).toMatchObject({
			version: 11,
			streamEpoch: initial,
			droppedFrames: 1,
		});
		expect(apply(12, true)).toBe("accepted-newer");
		const reopened = read().streamEpoch;
		expect(reopened).not.toBe(initial);
		expect(apply(13)).toBe("accepted-newer");
		expect(read()).toMatchObject({
			version: 13,
			streamEpoch: reopened,
			droppedFrames: 1,
		});
	});

	it("drops an older frame inside one connection and counts it", () => {
		const store = createProjectionStore();
		const frame = projection();
		store.getState().beginStream("s1");
		store.getState().applyFrame("s1", { ...frame, version: 10 });
		expect(store.getState().applyFrame("s1", { ...frame, version: 9 })).toBe(
			"dropped-older",
		);
		const entry = readEntry(store.getState(), "s1");
		expect(entry.projection?.version).toBe(10);
		expect(entry.droppedFrames).toBe(1);
	});

	it("keeps the transcript when the stream ends", () => {
		const store = createProjectionStore();
		store.getState().beginStream("s1");
		store.getState().applyFrame("s1", projection());
		store.getState().endStream("s1");
		const entry = readEntry(store.getState(), "s1");
		expect(entry.connected).toBe(false);
		expect(entry.projection).not.toBeNull();
		expect(isSessionViewStale({ entry })).toBe(true);
	});

	it("forgets one session without touching another", () => {
		const store = createProjectionStore();
		store.getState().beginStream("s1");
		store.getState().applyFrame("s1", projection());
		store.getState().beginStream("s2");
		store.getState().applyFrame("s2", projection());
		store.getState().drop("s1");
		expect(store.getState().entries.s1).toBeUndefined();
		expect(store.getState().entries.s2).toBeDefined();
	});

	it("clears the fences on reset, so a route switch cannot inherit a version", () => {
		const store = createProjectionStore();
		store.getState().beginStream("s1");
		store.getState().applyFrame("s1", { ...projection(), version: 99 });
		store.getState().reset();
		store.getState().beginStream("s1");
		/* A fresh route: the first frame is authoritative again, even a low one. */
		expect(
			store.getState().applyFrame("s1", { ...projection(), version: 1 }),
		).toBe("accepted-snapshot");
	});

	it("reads the receipts: degraded is stale, ended is terminal", () => {
		const store = createProjectionStore();
		store.getState().beginStream("s1");
		store.getState().applyFrame("s1", { ...projection(), degraded: true });
		const entry = readEntry(store.getState(), "s1");
		expect(entry.connected).toBe(true);
		expect(isSessionViewStale({ entry })).toBe(true);
		/* An ended session is not "reconnecting": it has its own affordance. */
		expect(isSessionEnded({ entry })).toBe(false);

		store.getState().applyFrame("s1", {
			...projection(),
			degraded: false,
			ended: true,
			version: 99_999,
		});
		const endedEntry = readEntry(store.getState(), "s1");
		expect(isSessionEnded({ entry: endedEntry })).toBe(true);
		/* Ended is terminal, not a reconnect: it must not also read as stale. */
		expect(isSessionViewStale({ entry: endedEntry })).toBe(false);

		/* The listing row's receipt is the other half of the same fact. */
		expect(isSessionEnded({ entry, listingRow: { ended: true } })).toBe(true);
	});

	it("reads a durable rebuild as stale, neither live nor ended", () => {
		/* The contract's two-source case (§6.5): after a runtime died, the rebuild is
		 * published with `pid: 0` and whatever `ended` the caller knew — `false` at the
		 * ref this capture came from — and the row for such a conversation says
		 * `ended: false` too, because nothing has registered with that daemon since
		 * boot. The honest render is therefore "not live", and `ended` stays false:
		 * the relay did not observe the death, so neither may the client. */
		const rebuild = projectionFrom(
			"sse/sse-projection-durable-after-death.json",
		);
		expect(rebuild.pid).toBe(0);
		expect(rebuild.ended).toBe(false);

		const store = createProjectionStore();
		store.getState().beginStream(rebuild.session_id);
		store.getState().applyFrame(rebuild.session_id, rebuild);
		const entry = readEntry(store.getState(), rebuild.session_id);
		/* The durable-only row of the same conversation, per the probe: counts the
		 * relay cannot vouch for, and neither receipt true. */
		const durableRow = {
			subagents_running: null,
			subagents_queued: null,
			leaving: "",
			updating: "",
			ended: false,
			degraded: false,
		};
		expect(isSessionViewStale({ entry, listingRow: durableRow })).toBe(true);
		expect(isSessionEnded({ entry, listingRow: durableRow })).toBe(false);

		/* The newer ref publishes the same rebuild with `ended: true`, because the
		 * caller that built the frame PROVED the end — the pair is the whole point
		 * of the capture pair, so both halves are asserted. */
		const proven = projectionFrom("sse/sse_projection_ended.json");
		expect(proven.pid).toBe(0);
		expect(proven.ended).toBe(true);
		const provenStore = createProjectionStore();
		provenStore.getState().beginStream(proven.session_id);
		provenStore.getState().applyFrame(proven.session_id, proven);
		expect(
			isSessionEnded({
				entry: readEntry(provenStore.getState(), proven.session_id),
			}),
		).toBe(true);
	});

	it("treats a durable-only row (no receipt) as a live session, never as ended", () => {
		const entry = readEntry({ entries: {} }, "never-seen");
		expect(isSessionEnded({ entry, listingRow: {} })).toBe(false);
		expect(
			isSessionViewStale({
				entry,
				listingRow: { subagents_running: null, leaving: "", updating: "" },
			}),
		).toBe(true);
	});
});

describe("the config store treats frames as truth and absence as a state", () => {
	it("applies a frame wholesale and adopts a changed tag", () => {
		const store = createConfigStore();
		store.getState().applyFrame({ changed_keys: [], language: "en" }, 1_000);
		expect(store.getState().language).toBe("en");
		expect(store.getState().frameCount).toBe(1);
		expect(store.getState().lastFrameAt).toBe(1_000);
		/* A change arrives as its own frame, and the value moves — including to a tag
		 * this build renders nothing from yet: the client's contract is the tag the
		 * relay resolved, not the set this build has copy for. */
		store
			.getState()
			.applyFrame({ changed_keys: ["language"], language: "fr" }, 2_000);
		expect(store.getState().language).toBe("fr");
		expect(store.getState().frameCount).toBe(2);
		expect(store.getState().lastFrameAt).toBe(2_000);
	});

	it("absence (an older relay's 404) is a state, never a frame", () => {
		const store = createConfigStore();
		expect(store.getState().supported).toBeNull();
		store.getState().markAbsent();
		expect(store.getState().supported).toBe(false);
		/* Nothing arrived and nothing is inferred: absence is not a language. */
		expect(store.getState().language).toBeNull();
		expect(store.getState().frameCount).toBe(0);
	});

	it("an open marks the route supported without inventing a language", () => {
		const store = createConfigStore();
		store.getState().markSupported();
		expect(store.getState().supported).toBe(true);
		expect(store.getState().language).toBeNull();
	});

	it("reset forgets everything: the next route may be another machine", () => {
		const store = createConfigStore();
		store.getState().markSupported();
		store.getState().applyFrame({ changed_keys: ["language"], language: "en" });
		store.getState().reset();
		expect(store.getState().supported).toBeNull();
		expect(store.getState().language).toBeNull();
		expect(store.getState().frameCount).toBe(0);
		expect(store.getState().lastFrameAt).toBeNull();
	});
});
