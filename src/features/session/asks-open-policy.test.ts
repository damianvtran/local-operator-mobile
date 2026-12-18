import { describe, expect, it } from "vitest";

import type { PendingAsk } from "@/contracts";
import {
	drawnRows,
	reduceExpansion,
	shownExpansion,
} from "@/features/session/asks-open-policy";

/** What is left of the old open-policy suite: the sheet's expansion reducer and
 *  the rows it draws. The auto-open controller and its tests are gone (operator
 *  ruling 2026-12-17: the sheet never opens by itself). */

const SESSION = "6714def86197";
const OTHER = "9ed9e2f534cd";
const BEFORE = 1_789_999_940_000;

function ask(patch: Partial<PendingAsk> = {}): PendingAsk {
	return {
		ask_id: "a1",
		created_at: BEFORE,
		expires_at: BEFORE + 960_000,
		timeout_s: 900,
		urgent: false,
		status: "open",
		delivered: false,
		questions: [
			{
				id: "q1",
				question: "ship it?",
				options: [],
				multi: false,
				secret: false,
				persist: false,
			},
		],
		...patch,
	};
}

const ADDRESSED = {
	asks: [
		ask({ ask_id: "a1", status: "answered", delivered: true }),
		ask({ ask_id: "a2", status: "declined", delivered: true }),
		ask({ ask_id: "a3", status: "dismissed" }),
		ask({ ask_id: "a4", status: "expired" }),
		ask({ ask_id: "a5", status: "late", delivered: true }),
	],
};

describe("Q5/M2 - no stale expanded frame after a policy open", () => {
	it("starts a bar-opened sheet from the opening's own expansion after a policy open was closed", () => {
		// An opening that pre-expands one ask (a banner or push naming it).
		let choice = reduceExpansion(undefined, { type: "opening", initial: "a1" });
		expect(shownExpansion(choice, "a1")).toBe("a1");
		// The reader closes the sheet: the choice must not outlive it.
		choice = reduceExpansion(choice, { type: "closed" });
		expect(choice).toBeUndefined();
		// A bar press names no ask: the FIRST render of the new opening is
		// collapsed - no stale frame.
		expect(shownExpansion(choice, null)).toBeNull();
	});

	it("without the reset the stale pick would paint on that first frame (the defect, as a control)", () => {
		const choice = reduceExpansion(undefined, {
			type: "opening",
			initial: "a1",
		});
		expect(shownExpansion(choice, null)).toBe("a1");
	});

	it("keeps the reader's own pick and toggle semantics inside one opening", () => {
		let choice = reduceExpansion(undefined, { type: "opening", initial: null });
		choice = reduceExpansion(choice, { type: "toggle", ask: "a2" });
		expect(choice).toBe("a2");
		choice = reduceExpansion(choice, { type: "toggle", ask: "a2" });
		expect(choice).toBeNull();
		choice = reduceExpansion(choice, { type: "pick", ask: "a3" });
		expect(choice).toBe("a3");
	});
});

describe("issue #247 — the sheet draws the rows the app already holds", () => {
	/** An aggregate row: the richer shape, carrying the conversation and cwd the
	 *  frame's rows do not. */
	const aggregateRow = (patch: Partial<PendingAsk> = {}): PendingAsk =>
		ask({ session_id: SESSION, cwd: "/work/repo", ...patch });

	it("draws a frame row the aggregate does not carry at all — the empty read of the report", () => {
		// The read SUCCEEDED and answered with nothing. The old contract drew that
		// empty list, so a sheet the reader opened by hand painted blank while the
		// conversation's own frame still held the question (issue #247).
		const drawn = drawnRows({
			frame: [ask({ ask_id: "a1" })],
			aggregate: [],
			aggregateRead: true,
			currentSessionId: SESSION,
		});
		expect(drawn).toHaveLength(1);
		expect(drawn[0]).toMatchObject({ ask_id: "a1", session_id: SESSION });
	});

	it("draws the union when the aggregate is short — 2 of the frame's 3", () => {
		const drawn = drawnRows({
			frame: ["a1", "a2", "a3"].map((id) => ask({ ask_id: id })),
			aggregate: [
				aggregateRow({ ask_id: "a1" }),
				aggregateRow({ ask_id: "a2" }),
			],
			aggregateRead: true,
			currentSessionId: SESSION,
		});
		expect(drawn.map((row) => row.ask_id)).toEqual(["a1", "a2", "a3"]);
	});

	it("keeps an aggregate-only row from another conversation — the aggregate is not filtered", () => {
		const drawn = drawnRows({
			frame: [ask({ ask_id: "a1" })],
			aggregate: [
				aggregateRow({
					ask_id: "other",
					session_id: OTHER,
					cwd: "/work/other",
				}),
			],
			aggregateRead: true,
			currentSessionId: SESSION,
		});
		expect(drawn.map((row) => [row.ask_id, row.session_id])).toEqual([
			["other", OTHER],
			["a1", SESSION],
		]);
	});

	it("lets the aggregate row WIN for an ask in both — the richer row, not the frame's", () => {
		const aggregate = [aggregateRow({ ask_id: "a1", urgent: true })];
		const drawn = drawnRows({
			// The frame's copy carries no session_id and says `urgent: false`: if it
			// won, the row would lose its conversation and its consequence line.
			frame: [ask({ ask_id: "a1", urgent: false })],
			aggregate,
			aggregateRead: true,
			currentSessionId: SESSION,
		});
		expect(drawn).toBe(aggregate);
		expect(drawn[0]?.urgent).toBe(true);
	});

	it("drops a frame row the frame itself has settled — answered, declined, expired", () => {
		const drawn = drawnRows({
			frame: ADDRESSED.asks,
			aggregate: [],
			aggregateRead: true,
			currentSessionId: SESSION,
		});
		expect(drawn).toHaveLength(0);
	});

	it("drops a LAPSED frame row once the aggregate has been read: lapsed is settled, per `isOutstanding`", () => {
		// The SAME predicate the bar counts and the policy opens on — a sheet may
		// not count a timed-out ask as waiting while the bar does not.
		const drawn = drawnRows({
			frame: [ask({ ask_id: "t", status: "timed_out" })],
			aggregate: [],
			aggregateRead: true,
			currentSessionId: SESSION,
		});
		expect(drawn).toHaveLength(0);
	});

	it("keeps the frame rows WHOLE before the first successful read — the lapsed ask's Dismiss lives there", () => {
		// A failed opening read never sets the rows and never sets `aggregateRead`:
		// the sheet stays up, so what it is up for stays whole (round 2, U9) — the
		// outstanding filter above is only for a frame standing beside a READ
		// aggregate.
		const frame = [
			ask({ ask_id: "a1" }),
			ask({ ask_id: "t", status: "timed_out" }),
		];
		const drawn = drawnRows({
			frame,
			aggregate: [],
			aggregateRead: false,
			currentSessionId: SESSION,
		});
		expect(drawn.map((row) => row.ask_id)).toEqual(["a1", "t"]);
	});

	it("never resurrects an ask this sheet settled, while the frame still lists it", () => {
		const frame = [ask({ ask_id: "a1" })];
		const settled = new Set(["a1"]);
		expect(
			drawnRows({
				frame,
				aggregate: [],
				aggregateRead: true,
				currentSessionId: SESSION,
				settled,
			}),
		).toHaveLength(0);
		// Control: the same row WITHOUT the settlement record is drawn — so the
		// assertion above is the record working, not the row dropping anyway.
		expect(
			drawnRows({
				frame,
				aggregate: [],
				aggregateRead: true,
				currentSessionId: SESSION,
			}),
		).toHaveLength(1);
	});

	it("does not filter the aggregate by `settled`: a fresh read already reflects the settle", () => {
		const aggregate = [aggregateRow({ ask_id: "a1", status: "answered" })];
		expect(
			drawnRows({
				frame: [],
				aggregate,
				aggregateRead: true,
				currentSessionId: SESSION,
				settled: new Set(["a1"]),
			}),
		).toBe(aggregate);
	});

	it("stamps a kept frame row with the conversation's id and leaves the aggregate's row as read", () => {
		const drawn = drawnRows({
			frame: [ask({ ask_id: "a1" })],
			aggregate: [aggregateRow({ ask_id: "other", session_id: OTHER })],
			aggregateRead: true,
			currentSessionId: SESSION,
		});
		expect(drawn.find((row) => row.ask_id === "a1")?.session_id).toBe(SESSION);
		expect(drawn.find((row) => row.ask_id === "other")?.session_id).toBe(OTHER);
	});
});
