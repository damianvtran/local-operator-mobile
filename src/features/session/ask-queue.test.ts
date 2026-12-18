import { beforeEach, describe, expect, it } from "vitest";

import {
	afterAdvance,
	afterSent,
	autoCloseAllowed,
	currentAskId,
	newArrivals,
	stepperState,
	swipeStep,
} from "./ask-queue";
import {
	acknowledgeAskArrivals,
	askSheetPresence,
	bannerStillOwed,
	noteAskArrivals,
	registerOpenAskSheet,
	resetAskSheetPresence,
} from "./ask-sheet-presence";

const row = (ask_id: string, patch: Record<string, unknown> = {}): never =>
	({
		ask_id,
		created_at: 1_000,
		expires_at: 100_000,
		urgent: false,
		status: "open",
		...patch,
	}) as never;

/* a-44e0 expires before a-1bec, so it leads (spec §3's own example). */
const A = row("a-1bec", { expires_at: 200_000 });
const B = row("a-44e0", { expires_at: 100_000 });

describe("the ask in front", () => {
	it("is the head of the queue when nothing is picked", () => {
		expect(
			currentAskId({ view: "step", picked: null, rows: [A, B], loaded: true }),
		).toBe("a-44e0");
	});
	it("is the pick while that ask is drawn, and the head once it is gone", () => {
		expect(
			currentAskId({
				view: "step",
				picked: "a-1bec",
				rows: [A, B],
				loaded: true,
			}),
		).toBe("a-1bec");
		expect(
			currentAskId({
				view: "step",
				picked: "gone",
				rows: [A, B],
				loaded: true,
			}),
		).toBe("a-44e0");
	});
	it("keeps an unknown pick before the first read, instead of flashing the head", () => {
		expect(
			currentAskId({ view: "step", picked: "a-1bec", rows: [], loaded: false }),
		).toBe("a-1bec");
	});
	it("is nothing in a list unless a drawn ask was expanded", () => {
		expect(
			currentAskId({ view: "list", picked: null, rows: [A, B], loaded: true }),
		).toBeNull();
		expect(
			currentAskId({ view: "list", picked: "a-1bec", rows: [A], loaded: true }),
		).toBe("a-1bec");
	});
	it("is nothing when only timed-out asks are left", () => {
		expect(
			currentAskId({
				view: "step",
				picked: null,
				rows: [row("t", { status: "timed_out" })],
				loaded: true,
			}),
		).toBeNull();
	});
});

describe("the stepper", () => {
	it("numbers the waiting asks in queue order and names both neighbours", () => {
		expect(stepperState([A, B], "a-44e0")).toEqual({
			position: 1,
			total: 2,
			prev: null,
			next: "a-1bec",
		});
		expect(stepperState([A, B], "a-1bec")).toEqual({
			position: 2,
			total: 2,
			prev: "a-44e0",
			next: null,
		});
	});
	it("puts a timed-out or settled ask outside the walk: no position, no arrows", () => {
		const lapsed = row("t", { status: "timed_out" });
		expect(stepperState([A, B, lapsed], "t")).toEqual({
			position: null,
			total: 2,
			prev: null,
			next: null,
		});
	});
	it("does not count a timed-out ask in the total", () => {
		expect(
			stepperState([A, row("t", { status: "timed_out" })], "a-1bec").total,
		).toBe(1);
	});
	it("puts an urgent ask first whatever its deadline", () => {
		const urgent = row("u", { urgent: true, expires_at: 900_000 });
		expect(stepperState([A, B, urgent], "u").position).toBe(1);
	});
});

describe("after a send", () => {
	it("says how many are done of how many, then names the next ask", () => {
		const sent = afterSent({ rows: [A, B], settledId: "a-44e0", done: 1 });
		expect(sent).toEqual({
			phase: "sent",
			askId: "a-44e0",
			done: 1,
			total: 2,
		});
		const settled = row("a-44e0", { status: "answered" });
		expect(
			afterAdvance({ rows: [A, settled], settledId: "a-44e0", done: 1 }),
		).toEqual({
			phase: "next",
			askId: "a-44e0",
			done: 1,
			total: 2,
			next: "a-1bec",
		});
	});
	it("says all caught up after the last one", () => {
		expect(afterSent({ rows: [A], settledId: "a-1bec", done: 1 })).toEqual({
			phase: "sent",
			askId: "a-1bec",
			done: 1,
			total: 1,
		});
		expect(
			afterAdvance({
				rows: [row("a-1bec", { status: "answered" })],
				settledId: "a-1bec",
				done: 1,
			}),
		).toEqual({ phase: "done", askId: "a-1bec", done: 1 });
	});
	it("walks past a question that arrived during the hold instead of closing", () => {
		const late = row("a-9a2c", { expires_at: 300_000 });
		expect(
			afterAdvance({
				rows: [row("a-1bec", { status: "answered" }), late],
				settledId: "a-1bec",
				done: 1,
			}),
		).toMatchObject({ phase: "next", next: "a-9a2c", total: 2 });
	});
	it("wraps to the first waiting ask when the settled one was last", () => {
		expect(
			afterAdvance({
				rows: [B, row("a-1bec", { status: "answered" })],
				settledId: "a-1bec",
				done: 1,
			}),
		).toMatchObject({ phase: "next", next: "a-44e0" });
	});
});

describe("closing itself", () => {
	it("only when neither a screen reader nor Reduce Motion is on", () => {
		expect(autoCloseAllowed({ screenReader: false, reduceMotion: false })).toBe(
			true,
		);
		expect(autoCloseAllowed({ screenReader: true, reduceMotion: false })).toBe(
			false,
		);
		expect(autoCloseAllowed({ screenReader: false, reduceMotion: true })).toBe(
			false,
		);
	});
});

describe("the swipe", () => {
	it("steps next on a left swipe and previous on a right one", () => {
		expect(swipeStep({ dx: -80, dy: 5, rtl: false })).toBe(1);
		expect(swipeStep({ dx: 80, dy: 5, rtl: false })).toBe(-1);
	});
	it("mirrors in a right-to-left layout", () => {
		expect(swipeStep({ dx: -80, dy: 5, rtl: true })).toBe(-1);
		expect(swipeStep({ dx: 80, dy: 5, rtl: true })).toBe(1);
	});
	it("ignores a short move and a mostly vertical one (scrolling)", () => {
		expect(swipeStep({ dx: -30, dy: 0, rtl: false })).toBe(0);
		expect(swipeStep({ dx: -80, dy: 60, rtl: false })).toBe(0);
	});
});

describe("questions that arrived under the open sheet", () => {
	it("counts an id the rows do not hold yet, and one that still waits", () => {
		expect(
			newArrivals({
				arrived: ["new", "seen", "gone"],
				acknowledged: new Set(["seen"]),
				rows: [row("seen"), row("gone", { status: "answered" })],
			}),
		).toEqual(["new"]);
	});
	it("keeps arrival order", () => {
		expect(
			newArrivals({
				arrived: ["b", "a"],
				acknowledged: new Set(),
				rows: [row("a"), row("b")],
			}),
		).toEqual(["b", "a"]);
	});
});

describe("the presence store", () => {
	beforeEach(resetAskSheetPresence);

	it("ignores arrivals while no sheet is open", () => {
		noteAskArrivals(["a-3f07"]);
		expect(askSheetPresence.getState().arrived).toEqual([]);
	});
	it("collects arrivals while open, without repeats, and keeps them after close", () => {
		const close = registerOpenAskSheet("s");
		noteAskArrivals(["a-3f07"]);
		noteAskArrivals(["a-3f07", "a-9a2c"]);
		close();
		expect(askSheetPresence.getState().openTokens).toEqual([]);
		expect(askSheetPresence.getState().arrived).toEqual(["a-3f07", "a-9a2c"]);
	});
	it("forgets the last sitting when the next one opens", () => {
		const close = registerOpenAskSheet("s");
		noteAskArrivals(["a-3f07"]);
		acknowledgeAskArrivals(["a-3f07"]);
		close();
		registerOpenAskSheet("s2");
		expect(askSheetPresence.getState().arrived).toEqual([]);
		expect(askSheetPresence.getState().acknowledged).toEqual([]);
	});
	it("owes a banner only for asks the sheet did not show", () => {
		expect(bannerStillOwed(["a-3f07"], ["a-3f07"])).toBe(false);
		expect(bannerStillOwed(["a-3f07", "a-9a2c"], ["a-3f07"])).toBe(true);
	});
});
