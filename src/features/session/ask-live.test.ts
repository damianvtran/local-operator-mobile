import { describe, expect, it, vi } from "vitest";

import type { PendingAsk } from "@/contracts";
import {
	askBarAsks,
	judgePill,
	liveInboxBadge,
	PILL_HIDDEN,
	waitingTotal,
} from "@/features/session/ask-live";
import { createAskWatch } from "@/features/session/ask-watch";
import { waitingCount } from "@/features/session/asks";
import { sidebarAttention } from "@/features/sessions/session-projection";

/* Synthetic ids only. Rows are cast: the count reads `asks_open` and the
 * remote/local split, nothing else. */
const row = (id: string, asksOpen: number | undefined, extra = {}) =>
	({ session_id: id, asks_open: asksOpen, ...extra }) as never;
const ask = (id: string, sessionId: string, status = "open"): PendingAsk =>
	({
		ask_id: id,
		session_id: sessionId,
		status,
		created_at: 1,
		expires_at: 2,
		questions: [],
	}) as unknown as PendingAsk;

const T0 = 1_000_000;

describe("the one waiting count (spec §2)", () => {
	it("is the sum of the row chips, so chip, total and bell cannot drift", () => {
		const rows = [row("s-71c4", 2), row("s-52d1", 1), row("s-0000", 0)];
		const chips = rows.map((r) => sidebarAttention(r).asks);
		expect(chips).toEqual([2, 1, 0]);
		expect(waitingTotal(rows)).toBe(3);
	});

	it("is the same number on the AskBar, the chip, the bell and the inbox's tally", () => {
		const asks = [
			ask("a-3f07", "s-71c4"),
			ask("a-9a2c", "s-71c4"),
			ask("a-1bec", "s-71c4", "timed_out"),
			ask("a-44e0", "s-71c4", "answered"),
		];
		const barCount = waitingCount(asks);
		const rows = [row("s-71c4", barCount)];
		expect(barCount).toBe(2);
		expect(sidebarAttention(rows[0] as never).asks).toBe(barCount);
		expect(waitingTotal(rows)).toBe(barCount);
		// No unread updates: the bell says exactly the bar's number.
		expect(
			liveInboxBadge(
				{ unread_count: 0, waiting_unread_count: 0 } as never,
				waitingTotal(rows),
			),
		).toBe(barCount);
	});
});

describe("the bell's number", () => {
	it("moves with the rows, not with the relay's next scan tick", () => {
		const block = { unread_count: 1, waiting_unread_count: 0 } as never;
		expect(liveInboxBadge(block, 0)).toBe(1);
		expect(liveInboxBadge(block, 2)).toBe(3);
	});

	it("counts a waiting ask the reader has already seen", () => {
		const block = { unread_count: 0, waiting_unread_count: 0 } as never;
		expect(liveInboxBadge(block, 1)).toBe(1);
	});

	it("keeps unknown unknown, unless asks are known to wait", () => {
		expect(liveInboxBadge(null, 0)).toBeNull();
		expect(liveInboxBadge({} as never, 0)).toBeNull();
		expect(liveInboxBadge(null, 2)).toBe(2);
	});
});

describe("the connection pill reading", () => {
	const base = { now: T0, lastFrameAt: T0 - 1_000, lastReadAt: null };

	it("says nothing while connected and heard from", () => {
		expect(judgePill({ ...base, connection: "connected" })).toEqual(
			PILL_HIDDEN,
		);
	});

	it("says Not live with the age while the stream is down", () => {
		expect(
			judgePill({
				...base,
				lastFrameAt: T0 - 180_000,
				connection: "disconnected",
			}),
		).toEqual({
			kind: "not_live",
			updatedAt: T0 - 180_000,
		});
	});

	it("says Reconnecting while it comes back", () => {
		expect(judgePill({ ...base, connection: "reconnecting" }).kind).toBe(
			"reconnecting",
		);
	});

	it("a connected stream silent for 30 s is not live; a read that landed clears it", () => {
		const silent = {
			...base,
			lastFrameAt: T0 - 29_999,
			connection: "connected" as const,
		};
		expect(judgePill(silent).kind).toBe("none");
		expect(judgePill({ ...silent, lastFrameAt: T0 - 30_000 }).kind).toBe(
			"not_live",
		);
		// the refresh landed 2 s ago: the clock restarts and the pill clears.
		expect(
			judgePill({ ...silent, lastFrameAt: T0 - 30_000, lastReadAt: T0 - 2_000 })
				.kind,
		).toBe("none");
	});

	it("age is from the last frame OR the last read, whichever is later", () => {
		const reading = judgePill({
			now: T0,
			connection: "disconnected",
			lastFrameAt: T0 - 90_000,
			lastReadAt: T0 - 20_000,
		});
		expect(reading.updatedAt).toBe(T0 - 20_000);
	});
});

describe("stall refresh timing (spec §6): 30 s of no data, once per window", () => {
	const make = () => {
		let now = T0;
		const read = vi.fn(async () => [] as PendingAsk[]);
		const watch = createAskWatch({
			read,
			now: () => now,
			currentSessionId: () => null,
			sessionName: () => undefined,
			foreground: () => true,
			typing: () => false,
			hapticEnabled: () => false,
			haptic: () => undefined,
		});
		return {
			watch,
			read,
			advance: (ms: number) => {
				now += ms;
			},
			verdict: (lastFrameAt: number | null) =>
				watch.liveness({ lastFrameAt, connection: "connected" }),
		};
	};

	it("fires at 30 s and not at 29.999 s", () => {
		const h = make();
		expect(h.verdict(T0 - 29_999)).toBe("live");
		expect(h.verdict(T0 - 30_000)).toBe("refresh-now");
	});

	it("a frame inside the window resets the clock", () => {
		const h = make();
		h.advance(25_000);
		expect(h.verdict(T0 + 25_000)).toBe("live");
		h.advance(25_000);
		expect(h.verdict(T0 + 25_000)).toBe("live");
		h.advance(5_000);
		expect(h.verdict(T0 + 25_000)).toBe("refresh-now");
	});

	it("a refresh that finds nothing is not retried on every tick (no loop)", async () => {
		const h = make();
		await h.watch.refresh();
		expect(h.read).toHaveBeenCalledTimes(1);
		for (let tick = 1; tick <= 2; tick++) {
			h.advance(10_000);
			expect(h.verdict(T0 - 60_000)).toBe("live");
		}
		h.advance(10_000);
		expect(h.verdict(T0 - 60_000)).toBe("refresh-now");
	});
});

describe("the bar's source (spec §6: it stays during a reconnect)", () => {
	const frame = [ask("a-3f07", "s-71c4")];
	const watched = [ask("a-3f07", "s-71c4"), ask("a-9a2c", "s-52d1")];

	it("uses the live frame when there is one", () => {
		expect(
			askBarAsks({
				allowed: true,
				projectionPresent: true,
				frameAsks: frame,
				watched,
				sessionId: "s-71c4",
			}),
		).toBe(frame);
	});

	it("falls back to the watcher's last read, for THIS conversation only, when the frame is gone", () => {
		const shown = askBarAsks({
			allowed: true,
			projectionPresent: false,
			frameAsks: undefined,
			watched,
			sessionId: "s-71c4",
		});
		expect(shown?.map((a) => a.ask_id)).toEqual(["a-3f07"]);
	});

	it("draws nothing before any read, and nothing when the relay forwards no ask op", () => {
		expect(
			askBarAsks({
				allowed: true,
				projectionPresent: false,
				frameAsks: undefined,
				watched: null,
				sessionId: "s-71c4",
			}),
		).toBeUndefined();
		expect(
			askBarAsks({
				allowed: false,
				projectionPresent: false,
				frameAsks: undefined,
				watched,
				sessionId: "s-71c4",
			}),
		).toBeUndefined();
	});

	it("a present projection without asks stays the capability proxy (nothing)", () => {
		expect(
			askBarAsks({
				allowed: true,
				projectionPresent: true,
				frameAsks: undefined,
				watched,
				sessionId: "s-71c4",
			}),
		).toBeUndefined();
	});
});
