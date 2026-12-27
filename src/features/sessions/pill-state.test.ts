/**
 * The drawer pill's precedence (local-operator-mobile PR #301 design round 1).
 *
 * D1: a legacy `authorization_refused` is softened for two minutes, long enough
 * for the list's stale mark to rise; when the loop then stops on the refusal,
 * the pill must say Offline, not a calm "Last updated 3 min ago." beside the
 * conversation's red refusal. D2: the in-list stale line must not repeat the
 * sentence the pill already carries.
 */
import { describe, expect, it } from "vitest";
import type { StreamHealth } from "@/features/auth/connection-provider";
import {
	drawerListPill,
	pillCarriesStaleNote,
	pillState,
	showInListStale,
} from "@/features/sessions/pill-state";

describe("pillState", () => {
	it("lets a STOPPED loop's offline outrank stale (D1)", () => {
		expect(pillState("offline", true, true)).toBe("offline");
	});

	it("keeps a retrying loop's transient offline behind stale (no red flash)", () => {
		expect(pillState("offline", true, false)).toBe("degraded");
		expect(pillState("offline", true)).toBe("degraded");
	});

	it("is unchanged where stale is not set", () => {
		expect(pillState("offline", false)).toBe("offline");
		expect(pillState("connecting", false)).toBe("reconnecting");
		expect(pillState("degraded", false)).toBe("degraded");
		expect(pillState("live", false, true)).toBe("connected");
		expect(pillState("connecting", true)).toBe("degraded");
	});
});

describe("the stale sentence has one home (D2)", () => {
	it("is carried by a stale degraded pill only", () => {
		expect(pillCarriesStaleNote("degraded", true)).toBe(true);
		expect(pillCarriesStaleNote("offline", true)).toBe(false);
		expect(pillCarriesStaleNote("degraded", false)).toBe(false);
	});

	it("drops the in-list line while the pill says it at normal text size", () => {
		expect(
			showInListStale({
				hasStaleMessage: true,
				pillCarriesStale: true,
				largeText: false,
			}),
		).toBe(false);
	});

	it("keeps the in-list line when the pill does not carry it", () => {
		// An Offline pill (D1), or no route and so no pill at all.
		expect(
			showInListStale({
				hasStaleMessage: true,
				pillCarriesStale: false,
				largeText: false,
			}),
		).toBe(true);
	});

	it("keeps the short age line at large text, where the pill truncates", () => {
		expect(
			showInListStale({
				hasStaleMessage: true,
				pillCarriesStale: true,
				largeText: true,
			}),
		).toBe(true);
		expect(
			showInListStale({
				hasStaleMessage: false,
				pillCarriesStale: false,
				largeText: true,
			}),
		).toBe(false);
	});
});

describe("drawerListPill: explicit live fetching vs honest stale/offline", () => {
	const base = {
		routed: true,
		health: "live" as StreamHealth,
		stale: false,
		hasLiveFrame: true,
		stopped: false,
		refreshing: false,
		largeText: false,
		hasStaleMessage: false,
	};

	it.each(["idle", "connecting", "live"] as const)(
		"shows updating + spinner over a warm-cache paint before the first live frame (%s)",
		(health) => {
			expect(
				drawerListPill({ ...base, health, stale: false, hasLiveFrame: false }),
			).toEqual({
				state: "degraded",
				message: "updating",
				spinner: true,
				inListStale: false,
			});
		},
	);

	it.each(["idle", "connecting", "live"] as const)(
		"shows Updating… instead of 'Last updated …' once stale rises while still fetching (%s) — exact user repro",
		(health) => {
			const normal = drawerListPill({
				...base,
				health,
				stale: true,
				hasLiveFrame: false,
				hasStaleMessage: true,
			});
			expect(normal).toEqual({
				state: "degraded",
				message: "updating",
				spinner: true,
				inListStale: false,
			});
			// Large text keeps the short age line below the single-line pill.
			expect(
				drawerListPill({
					...base,
					health,
					stale: true,
					hasLiveFrame: false,
					hasStaleMessage: true,
					largeText: true,
				}),
			).toEqual({ ...normal, inListStale: true });
		},
	);

	it("shows updating while reconnecting with stale rows from a prior live frame", () => {
		expect(
			drawerListPill({
				...base,
				health: "connecting",
				stale: true,
				hasLiveFrame: true,
				hasStaleMessage: true,
			}),
		).toEqual({
			state: "degraded",
			message: "updating",
			spinner: true,
			inListStale: false,
		});
	});

	it("renders an updating pill for a manual refresh on a confirmed-live route", () => {
		expect(drawerListPill({ ...base, refreshing: true })).toEqual({
			state: "degraded",
			message: "updating",
			spinner: true,
			inListStale: false,
		});
	});

	it("keeps a manual refresh visible while stale and suppresses its age line at normal text", () => {
		const input = {
			...base,
			health: "live" as StreamHealth,
			stale: true,
			refreshing: true,
			hasStaleMessage: true,
		};
		expect(drawerListPill(input)).toMatchObject({
			state: "degraded",
			message: "updating",
			spinner: true,
			inListStale: false,
		});
		expect(drawerListPill({ ...input, largeText: true }).inListStale).toBe(
			true,
		);
	});

	it("lets an explicit manual refresh spin even while lastError is set", () => {
		expect(
			drawerListPill({
				...base,
				refreshing: true,
				stopped: true,
				health: "offline",
			}),
		).toMatchObject({ state: "degraded", message: "updating", spinner: true });
	});

	it.each(["degraded", "offline"] as const)(
		"does NOT spin forever when stale on a stalled/backing-off stream (%s)",
		(health) => {
			const input = {
				...base,
				health,
				stale: true,
				hasLiveFrame: true,
				hasStaleMessage: true,
			};
			expect(drawerListPill(input)).toEqual({
				state: "degraded",
				message: "stale",
				spinner: false,
				inListStale: false,
			});
			expect(drawerListPill({ ...input, largeText: true }).inListStale).toBe(
				true,
			);
		},
	);

	it("keeps a stopped refusal's red Offline pill outranking stale (D1) with the in-list age line", () => {
		const input = {
			...base,
			health: "offline" as StreamHealth,
			stopped: true,
			stale: true,
			hasLiveFrame: true,
			hasStaleMessage: true,
		};
		for (const largeText of [false, true]) {
			expect(drawerListPill({ ...input, largeText })).toEqual({
				state: "offline",
				message: "default",
				spinner: false,
				inListStale: true,
			});
		}
	});

	it("shows no pill when healthy live (or idle after a live frame) and not refreshing", () => {
		expect(drawerListPill(base)).toEqual({
			state: null,
			message: "default",
			spinner: false,
			inListStale: false,
		});
		expect(drawerListPill({ ...base, health: "idle" }).state).toBeNull();
	});

	it("spins the Reconnecting… pill when connecting over an un-stale live frame inside grace", () => {
		expect(drawerListPill({ ...base, health: "connecting" })).toEqual({
			state: "reconnecting",
			message: "default",
			spinner: true,
			inListStale: false,
		});
	});

	it("shows non-stale degraded (not answering) with a static dot", () => {
		expect(drawerListPill({ ...base, health: "degraded" })).toEqual({
			state: "degraded",
			message: "default",
			spinner: false,
			inListStale: false,
		});
	});

	it("renders no pill when unrouted and keeps inListStale exactly as before", () => {
		for (const largeText of [false, true]) {
			expect(
				drawerListPill({
					...base,
					routed: false,
					stale: true,
					refreshing: true,
					hasLiveFrame: false,
					hasStaleMessage: true,
					largeText,
				}),
			).toEqual({
				state: null,
				message: "default",
				spinner: false,
				inListStale: true,
			});
			expect(
				drawerListPill({
					...base,
					routed: false,
					largeText,
				}).inListStale,
			).toBe(false);
		}
	});
});
