import { describe, expect, it } from "vitest";

import type { AskQuestion, PendingAsk, SessionSummary } from "@/contracts";
import {
	advanceAfterSettle,
	answeredBySurface,
	answeredPairs,
	askActions,
	askBands,
	askBarLabel,
	askBarRows,
	askMoreRowLabel,
	askProgress,
	askResponseBody,
	askSheetTitle,
	askStateLine,
	asksPopulationSignature,
	asksReadFailureLine,
	askToneInk,
	blockingPending,
	composedAnswer,
	DISMISS_REASONS,
	dismissNeedsReason,
	dockAsk,
	durationLabel,
	EMPTY_OTHER,
	hasOtherDoor,
	headAsk,
	isAnswerable,
	isLapsed,
	isOutstanding,
	nextActionableAsk,
	orderedForDisplay,
	outstandingAsks,
	questionIsAnswered,
	questionProgress,
	questionsCountLabel,
	questionsWaitingLabel,
	READ_FAILED,
	REFRESH_FAILED_ROWS_DRAWN,
	RUNTIME_PREDATES_ASKS,
	readFailureNotice,
	refusalText,
	remainingMs,
	unansweredQuestions,
	waitingAsks,
	waitingCount,
} from "@/features/session/asks";
import { type RelayResponseFacts, relayErrorFromResponse } from "@/relay";

/**
 * The ask vocabulary, and the decisions that are easy to get subtly wrong:
 * which ask is the HEAD (the OLDEST open one, never the list's first row — the
 * wire leads with the newest, and a bar that jumped to each arrival would move
 * under a thumb), whether the legacy mirrored card is still a blocking gate
 * (design §4's client rule N3: once `asks` is present, `kind === "ask"` is
 * not), the unit split the manager of this round fixed (the bar counts
 * QUESTIONS, the badge counts ASKS), and the `Other` door: where it stands,
 * what its text does on a single- vs a multi-select question, and that an empty
 * door is not an answer.
 */

function ask(patch: Partial<PendingAsk> = {}): PendingAsk {
	return {
		ask_id: "a1",
		created_at: 1_000,
		expires_at: 1_000_000,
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

/** A list row carrying only what the population signature reads — the rest is
 *  pinned so the object is a real `SessionSummary`. */
function summary(
	patch: Partial<SessionSummary> & { session_id: string },
): SessionSummary {
	return {
		section: "active",
		pinned: false,
		conversation_name: "",
		cwd: "",
		model_label: "",
		streaming: false,
		needs_attention: false,
		unseen: false,
		pending_kind: "",
		leaving: "",
		updating: "",
		subagents_running: null,
		subagents_queued: null,
		todos_open: 0,
		mtime: 0,
		completion_kind: "",
		...patch,
	};
}

describe("askStateLine", () => {
	it("states the open ask as queued, with a locally rendered countdown", () => {
		const line = askStateLine(ask({ expires_at: 1000 + 42 * 60 * 1000 }), 1000);
		expect(line.text).toBe("Queued — the agent is continuing; expires in 42 m");
		expect(line.tone).toBe("wait");
	});

	it("reports NO deadline when the ask carries none (round 5, m6)", () => {
		/* `expires_at: 0` is the producer's "nothing set". Rendering it through the
		 * countdown produced a 1970 sentence and "20752 d ago" in the reel; an
		 * undated open ask is simply queued. */
		expect(askStateLine(ask({ expires_at: 0 }), 1_792_926_900_000).text).toBe(
			"Queued — the agent is continuing",
		);
		expect(
			askStateLine(ask({ expires_at: undefined }), 1_792_926_900_000).text,
		).toBe("Queued — the agent is continuing");
		/* And a real deadline still counts down. */
		expect(
			askStateLine(
				ask({ expires_at: 1_792_926_900_000 + 42 * 60_000 }),
				1_792_926_900_000,
			).text,
		).toBe("Queued — the agent is continuing; expires in 42 m");
	});

	it("says delivering until the runtime has delivered the response rows", () => {
		expect(
			askStateLine(ask({ status: "answered", delivered: false }), 1).text,
		).toBe("Answered — delivering");
		expect(
			askStateLine(ask({ status: "answered", delivered: true }), 1).text,
		).toBe("Answered — the agent was told");
	});

	it("words a timed-out ask as the desktop and relay do: no late answer offered", () => {
		/* Byte-identical to the desktop's `ASK_STATUS_COPY.timed_out` and the
		   relay's `relay.asks.status.timed_out` (D10). */
		const line = askStateLine(ask({ status: "timed_out" }), 1);
		expect(line.text).toBe(
			"Timed out — the agent goes ahead without your answer",
		);
		/* Muted, never the warning ink of an open past-deadline ask (D1). */
		expect(line.tone).toBe("wait");
		expect(askToneInk(line.tone)).toBe("text-ink-muted");
	});

	it("names a dismissal as no reply at all, and an expiry as unfixable", () => {
		expect(askStateLine(ask({ status: "dismissed" }), 1)).toEqual({
			text: "Dismissed — no reply was sent",
			tone: "gone",
		});
		expect(askStateLine(ask({ status: "expired" }), 1)).toEqual({
			text: "Expired — this ask is too old to answer; ask the agent again",
			tone: "gone",
		});
	});

	it("names a withdrawal as the agent's own retraction, never a failure", () => {
		/* The agent retracted the question and nothing will be sent for it
		   (design §12; the web lane's settled register carries the identical
		   sentence, word for word). */
		expect(askStateLine(ask({ status: "withdrawn" }), 1)).toEqual({
			text: "Withdrawn — the agent no longer needs an answer",
			tone: "gone",
		});
	});

	it("keeps a late answer a receipt the reader should notice", () => {
		expect(askStateLine(ask({ status: "late" }), 1).text).toBe(
			"Answered late — the agent was told",
		);
	});

	it("does not claim a deadline that has passed locally is still counting", () => {
		const line = askStateLine(ask({ expires_at: 500 }), 1000);
		expect(line.text).toBe("Queued — the agent is continuing; deadline passed");
		expect(line.tone).toBe("attention");
	});

	it("passes an unknown status through as its own word rather than mapping it", () => {
		const line = askStateLine(ask({ status: "escalated_to_human" }), 1);
		expect(line.text).toBe("escalated to human");
		expect(line.tone).toBe("wait");
	});

	it("inks each tone from one table, so no surface picks its own colour", () => {
		expect(askToneInk("attention")).toBe("text-warning");
		expect(askToneInk("settled")).toBe("text-success");
		expect(askToneInk("gone")).toBe("text-ink-dim");
		expect(askToneInk("wait")).toBe("text-ink-muted");
	});
});

describe("durationLabel", () => {
	it("spaces its units, and never reads as more precise than it is", () => {
		expect(durationLabel(42 * 60 * 1000)).toBe("42 m");
		expect(durationLabel(89 * 60 * 1000)).toBe("89 m");
		expect(durationLabel(90 * 60 * 1000)).toBe("1 h");
		expect(durationLabel(47 * 3600 * 1000)).toBe("47 h");
		expect(durationLabel(48 * 3600 * 1000)).toBe("2 d");
	});

	it("floors a deadline inside the next second to a bound, never an empty string", () => {
		expect(durationLabel(500)).toBe("<1 m");
		expect(durationLabel(0)).toBe("");
	});
});

describe("remainingMs", () => {
	it("is negative once past and works in milliseconds on both sides", () => {
		expect(remainingMs(ask({ expires_at: 1_500 }), 1000)).toBe(500);
		expect(remainingMs(ask({ expires_at: 999 }), 1000)).toBe(-1);
	});
});

describe("orderedForDisplay", () => {
	it("lifts the ask the bar names — the head when one is open", () => {
		const older = ask({ ask_id: "old", created_at: 100 });
		const newer = ask({ ask_id: "new", created_at: 900 });
		expect(orderedForDisplay([newer, older]).map((row) => row.ask_id)).toEqual([
			"old",
			"new",
		]);
	});

	it("lifts the answerable TIMEOUT when nothing is open — the same row the bar names", () => {
		const open = ask({ ask_id: "open" });
		const settled = ask({ ask_id: "settled", status: "answered" });
		const timeout = ask({ ask_id: "timeout", status: "timed_out" });
		expect(
			orderedForDisplay([settled, timeout, open]).map((row) => row.ask_id),
		).toEqual(["open", "settled", "timeout"]);
	});

	it("leaves the wire's order alone when there is nothing outstanding", () => {
		const rows = [
			ask({ ask_id: "x", status: "answered" }),
			ask({ ask_id: "y", status: "declined" }),
		];
		expect(orderedForDisplay(rows).map((row) => row.ask_id)).toEqual([
			"x",
			"y",
		]);
	});
});

describe("askBands (the sheet's two bands, ask-panel parity N1)", () => {
	it("puts settled asks under Earlier, never among the asks that still show a card", () => {
		const open = ask({ ask_id: "o", status: "open" });
		const lapsed = ask({ ask_id: "t", status: "timed_out" });
		const answered = ask({ ask_id: "a", status: "answered" });
		const declined = ask({ ask_id: "d", status: "declined" });
		const bands = askBands([answered, lapsed, declined, open]);
		expect(bands.current.map((r) => r.ask_id)).toEqual(["o", "t"]);
		expect(bands.earlier.map((r) => r.ask_id)).toEqual(["a", "d"]);
	});

	it("keeps the ask the bar names first in its band", () => {
		const newer = ask({ ask_id: "n", status: "open", created_at: 20 });
		const older = ask({ ask_id: "old", status: "open", created_at: 10 });
		expect(askBands([newer, older]).current.map((r) => r.ask_id)).toEqual([
			"old",
			"n",
		]);
	});

	it("has no opinion of its own when the list is absent", () => {
		expect(askBands(undefined)).toEqual({ current: [], earlier: [] });
		expect(askBands(null)).toEqual({ current: [], earlier: [] });
	});

	it("draws an expired ask read-only in the current band, not as an answered one", () => {
		const bands = askBands([ask({ ask_id: "e", status: "expired" })]);
		expect(bands.current).toHaveLength(1);
		expect(bands.earlier).toHaveLength(0);
	});
});

describe("askProgress (why Send is grey)", () => {
	it("says nothing once every question has an answer", () => {
		expect(askProgress({ total: 2, unfilled: 0, hasOptions: true })).toBeNull();
	});

	it("tallies a multi-question ask, counting questions taken elsewhere as answered", () => {
		expect(askProgress({ total: 3, unfilled: 2, hasOptions: true })).toEqual({
			kind: "tally",
			answered: 1,
			total: 3,
		});
	});

	it("names what a single question takes, by whether it offers options", () => {
		expect(askProgress({ total: 1, unfilled: 1, hasOptions: true })).toEqual({
			kind: "pick_or_type",
		});
		expect(askProgress({ total: 1, unfilled: 1, hasOptions: false })).toEqual({
			kind: "type",
		});
	});

	it("never reports more answered than there are questions", () => {
		const p = askProgress({ total: 2, unfilled: 5, hasOptions: true });
		expect(p).toEqual({ kind: "tally", answered: 0, total: 2 });
	});
});

describe("nextActionableAsk (the walk after a settle, U1)", () => {
	it("advances a lapsed-only sheet to the next ask that still has Dismiss", () => {
		const rows = [
			ask({ ask_id: "t1", status: "timed_out" }),
			ask({ ask_id: "t2", status: "timed_out" }),
		];
		expect(nextActionableAsk(rows, "t1")?.ask_id).toBe("t2");
		expect(nextActionableAsk(rows, "t2")?.ask_id).toBe("t1");
	});

	it("steps from the first of two waiting asks to the second, whichever order they are listed in", () => {
		// The operator's inferred report (a-44e0 stayed unseen after a-1bec was
		// answered) is NOT what this walk does: with two waiting asks the one not
		// just settled is next. Synthetic ids a-1bec / a-44e0.
		const rows = [ask({ ask_id: "a-1bec" }), ask({ ask_id: "a-44e0" })];
		expect(nextActionableAsk(rows, "a-1bec")?.ask_id).toBe("a-44e0");
		expect(nextActionableAsk([...rows].reverse(), "a-1bec")?.ask_id).toBe(
			"a-44e0",
		);
		expect(nextActionableAsk(rows, "a-44e0")?.ask_id).toBe("a-1bec");
	});

	it("walks to the next OPEN ask before any lapsed one", () => {
		const rows = [
			ask({ ask_id: "t1", status: "timed_out" }),
			ask({ ask_id: "o1" }),
			ask({ ask_id: "o2" }),
		];
		expect(nextActionableAsk(rows, "o1")?.ask_id).toBe("o2");
		expect(nextActionableAsk(rows, "o2")?.ask_id).toBe("o1");
	});

	it("skips settled rows and collapses when nothing actionable is left", () => {
		const rows = [
			ask({ ask_id: "t1", status: "timed_out" }),
			ask({ ask_id: "a", status: "answered" }),
			ask({ ask_id: "d", status: "dismissed" }),
		];
		expect(nextActionableAsk(rows, "t1")).toBeNull();
		expect(nextActionableAsk([], "x")).toBeNull();
	});
});

describe("queue order: urgent, then nearest deadline, then oldest (operator ruling 2026-12-17)", () => {
	const ids = (rows: PendingAsk[]) => rows.map((row) => row.ask_id);

	it("puts an urgent ask first even when it is newer and expires later", () => {
		const calm = ask({ ask_id: "calm", created_at: 100, expires_at: 5_000 });
		const urgent = ask({
			ask_id: "urgent",
			created_at: 900,
			expires_at: 90_000,
			urgent: true,
		});
		expect(ids(waitingAsks([calm, urgent]))).toEqual(["urgent", "calm"]);
		expect(headAsk([calm, urgent])?.ask_id).toBe("urgent");
	});

	it("puts the nearest deadline before an older ask (a-44e0 before a-1bec)", () => {
		const later = ask({ ask_id: "late", created_at: 100, expires_at: 9_000 });
		const sooner = ask({ ask_id: "soon", created_at: 900, expires_at: 3_000 });
		expect(ids(orderedForDisplay([later, sooner]))).toEqual(["soon", "late"]);
	});

	it("sorts an undated ask (expires_at 0) after every dated one", () => {
		const undated = ask({ ask_id: "u", created_at: 1, expires_at: 0 });
		const dated = ask({ ask_id: "d", created_at: 900, expires_at: 3_000 });
		expect(ids(waitingAsks([undated, dated]))).toEqual(["d", "u"]);
	});

	it("keeps settled and timed-out rows after the waiting ones, in wire order", () => {
		const rows = [
			ask({ ask_id: "x", status: "answered" }),
			ask({ ask_id: "w2", expires_at: 9_000 }),
			ask({ ask_id: "w1", expires_at: 3_000 }),
			ask({ ask_id: "t", status: "timed_out" }),
		];
		expect(ids(orderedForDisplay(rows))).toEqual(["w1", "w2", "x", "t"]);
	});
});

describe("advanceAfterSettle", () => {
	it("steps to the following ask, wraps to the first waiting, and ends at caught up", () => {
		const rows = [
			ask({ ask_id: "a", expires_at: 1_000 }),
			ask({ ask_id: "b", expires_at: 2_000 }),
			ask({ ask_id: "c", expires_at: 3_000 }),
		];
		expect(advanceAfterSettle(rows, "a")).toEqual({
			kind: "next",
			askId: "b",
			remaining: 2,
		});
		// The last one wraps to the first still waiting; a settled `b` is skipped.
		const afterB = rows.map((row) =>
			row.ask_id === "b" ? { ...row, status: "answered" } : row,
		);
		expect(advanceAfterSettle(afterB, "c")).toEqual({
			kind: "next",
			askId: "a",
			remaining: 1,
		});
		const allSettled = rows.map((row) => ({ ...row, status: "answered" }));
		expect(advanceAfterSettle(allSettled, "a")).toEqual({ kind: "caught_up" });
	});
});

describe("headAsk / dockAsk", () => {
	it("is the OLDEST open ask when urgency and deadline tie, not the wire list's first row", () => {
		const newer = ask({ ask_id: "new", created_at: 900 });
		const older = ask({ ask_id: "old", created_at: 100 });
		expect(headAsk([newer, older])?.ask_id).toBe("old");
	});

	it("breaks a same-millisecond tie by ask_id — the web dock's rule", () => {
		/* Ported from `lib/asks.ts:225` at the pin: two asks can share a
		 *  millisecond, and a scan-order tie would let the bar name a different
		 *  ask than the web dock names for the same queue (agent review
		 *  round 1, m1). */
		const a = ask({ ask_id: "a", created_at: 500 });
		const b = ask({ ask_id: "b", created_at: 500 });
		expect(headAsk([a, b])?.ask_id).toBe("a");
		expect(headAsk([b, a])?.ask_id).toBe("a");
	});

	it("reads a row with a missing or empty status as OPEN, like every other predicate here", () => {
		/* `outstandingAsks`, `askBarRows` and `askStateReading` all default a
		   missing status to `open`; the old `headAsk` alone skipped such a row, so
		   the bar could count an ask it could not name. Pinned the way the rest
		   read it. */
		const bare = { ...ask({ ask_id: "bare" }), status: "" };
		const absent = {
			...ask({ ask_id: "absent", created_at: 2 }),
		} as Partial<PendingAsk>;
		delete absent.status;
		expect(headAsk([bare])?.ask_id).toBe("bare");
		expect(headAsk([absent as PendingAsk])?.ask_id).toBe("absent");
		expect(waitingCount([bare, absent as PendingAsk])).toBe(2);
	});

	it("ignores a timed-out ask for the HEAD but offers it as the dock fallback", () => {
		const timeout = ask({ ask_id: "t", status: "timed_out" });
		expect(headAsk([timeout])).toBeNull();
		expect(dockAsk([timeout])?.ask_id).toBe("t");
	});
});

describe("outstanding / answerable", () => {
	it("counts the asks still needing an answer, and only those", () => {
		const rows = [
			ask({ ask_id: "a", status: "open" }),
			ask({ ask_id: "b", status: "timed_out" }),
			ask({ ask_id: "c", status: "answered" }),
			ask({ ask_id: "d", status: "expired" }),
			ask({ ask_id: "e", status: "dismissed" }),
		];
		/* `open` only — the runtime's OUTSTANDING_STATUSES since #2388. The
		   timed-out row stays in the SHEET's set (its Dismiss) but is not
		   waiting, and paints no bar (build 753). */
		expect(outstandingAsks(rows).map((row) => row.ask_id)).toEqual(["a"]);
		expect(askBarRows(rows).map((row) => row.ask_id)).toEqual(["a", "b"]);
		expect(isOutstanding("timed_out")).toBe(false);
		expect(isLapsed("timed_out")).toBe(true);
	});

	it("keeps a withdrawn ask out of the outstanding set — and off the bar", () => {
		/* Design §12: a withdrawn ask "is not answerable from any surface (its
		   box hides everywhere — `withdrawn` is not outstanding)". Not the bar,
		   not its count, not the dock — and the sheet's answer controls gate on
		   the same predicate (`isAnswerable`), so they hide with it. */
		const rows = [ask({ ask_id: "w", status: "withdrawn" })];
		expect(outstandingAsks(rows)).toEqual([]);
		expect(waitingCount(rows)).toBe(0);
		expect(dockAsk(rows)).toBeNull();
	});

	it("treats only an open ask as answerable — timed out and answered are not", () => {
		expect(isAnswerable("open")).toBe(true);
		/* D10: the desktop's `canAnswer` and the relay card are `open`-only. */
		expect(isAnswerable("timed_out")).toBe(false);
		expect(isAnswerable("answered")).toBe(false);
		expect(isOutstanding("open")).toBe(true);
		expect(isOutstanding("late")).toBe(false);
		/* The retracted state in the same breath — this ONE predicate is what
		   hides its answer controls (§12). */
		expect(isAnswerable("withdrawn")).toBe(false);
		expect(isOutstanding("withdrawn")).toBe(false);
	});

	it("lets a timed-out ask be answered LATE and dismissed, never declined", () => {
		/* The operator's ruling (2026-12-17): the computer takes a late answer
		   (`AskQueue.respond` -> `late`), so the phone offers it. The sheet's footer
		   draws exactly these AND its `settle` refuses anything else, so this is the
		   request gate, not just the button's. Decline stays out: nobody waits to be
		   told. Waiting asks keep their own definition of "answerable". */
		expect(isAnswerable("timed_out")).toBe(false);
		expect(askActions("timed_out")).toEqual({
			respond: true,
			decline: false,
			dismiss: true,
		});
	});

	it("offers a waiting ask answer, decline AND a dismissal that must say why", () => {
		/* Ask-panel parity N4: the relay card's open-ask door, now the phone's. */
		expect(askActions("open")).toEqual({
			respond: true,
			decline: true,
			dismiss: true,
		});
		expect(dismissNeedsReason("open")).toBe(true);
		/* A lapsed ask keeps its one-tap dismissal — no reason to give. */
		expect(dismissNeedsReason("timed_out")).toBe(false);
		/* The two reasons the runtime accepts, in the order the sheet offers. */
		expect([...DISMISS_REASONS]).toEqual(["moot", "answered_in_chat"]);
	});

	it("leaves every settled status without a verb", () => {
		for (const settled of [
			"answered",
			"late",
			"declined",
			"dismissed",
			"withdrawn",
			"expired",
		]) {
			expect(askActions(settled)).toEqual({
				respond: false,
				decline: false,
				dismiss: false,
			});
		}
	});

	it("has no opinion of its own when the field is absent — absence is not empty", () => {
		expect(outstandingAsks(undefined)).toEqual([]);
		expect(outstandingAsks(null)).toEqual([]);
	});
});

describe("the waiting count (the unit is the ASK)", () => {
	it("counts WAITING asks, not their questions; a timed-out ask is not waiting", () => {
		const single = ask();
		const rows = [
			ask({
				ask_id: "a",
				questions: [
					...single.questions,
					...single.questions,
					...single.questions,
				],
			}),
			ask({ ask_id: "b", status: "timed_out" }),
			ask({ ask_id: "c", status: "answered" }),
		];
		/* A 3-question ask is ONE waiting ask: the bar, the row chip and the bell
		   badge say the number `asks_open` carries. */
		expect(waitingCount(rows)).toBe(1);
		expect(askBarLabel(rows)).toEqual({ text: "1 question waiting" });
		expect(askSheetTitle(rows)).toEqual({ key: "waiting", count: 1 });
	});

	it("has no sentence for a lapsed-only queue: timed out does not count, the title says all caught up (mobile #326)", () => {
		/* The reported state: timed-out asks over answered rows. The sheet title
		   used to read "8 timed out"; the operator ruled (2026-12-17) that a
		   timed-out ask is not waiting, so nothing is counted. The dock still names
		   the lapsed row so its Dismiss stays reachable. */
		const rows = [
			ask({ ask_id: "t", status: "timed_out" }),
			ask({ ask_id: "w", status: "withdrawn" }),
			ask({ ask_id: "x", status: "answered" }),
		];
		expect(askBarLabel(rows)).toBeNull();
		expect(waitingCount(rows)).toBe(0);
		expect(askSheetTitle(rows)).toEqual({ key: "caught_up" });
		expect(dockAsk(rows)?.ask_id).toBe("t");
	});

	it("has no bar at all when nothing is waiting or lapsed", () => {
		expect(askBarLabel([ask({ status: "answered" })])).toBeNull();
		expect(askBarLabel(undefined)).toBeNull();
	});

	it("keeps the More row's door open for a timed-out-only queue, with a non-count label", () => {
		/* Review of PR 1 (M1): the row was keyed on `askBarLabel`, so the count
		   reaching zero - the last waiting ask timing out - closed the only door to
		   its Dismiss. The door is any bar row; the label is the count only while
		   something waits. */
		const timedOut = [ask({ ask_id: "t", status: "timed_out" })];
		expect(askMoreRowLabel(timedOut, "Questions")).toBe("Questions");
		expect(askMoreRowLabel([ask()], "Questions")).toBe("1 question waiting");
		expect(
			askMoreRowLabel(
				[ask(), ask({ ask_id: "b", created_at: 2 })],
				"Questions",
			),
		).toBe("2 questions waiting");
		expect(
			askMoreRowLabel([ask({ status: "answered" })], "Questions"),
		).toBeNull();
		expect(askMoreRowLabel(undefined, "Questions")).toBeNull();
	});

	it("labels its unit, singular and plural, so it cannot be read as asks", () => {
		expect(questionsWaitingLabel(1)).toBe("1 question waiting");
		/* The bar's visible short form (build 753); the sentence stays its name. */
		expect(questionsCountLabel(1)).toBe("1 question");
		expect(questionsCountLabel(3)).toBe("3 questions");
		expect(questionsWaitingLabel(3)).toBe("3 questions waiting");
	});
});

describe("questionProgress", () => {
	it("counts answers already landed — the form's progress arithmetic", () => {
		const row = ask({
			questions: [
				{
					id: "q1",
					question: "one",
					options: [],
					multi: false,
					secret: false,
					persist: false,
				},
				{
					id: "q2",
					question: "two",
					options: [],
					multi: false,
					secret: false,
					persist: false,
				},
				{
					id: "q3",
					question: "three",
					options: [],
					multi: false,
					secret: false,
					persist: false,
				},
			],
			answers: { q1: ["yes"] },
		});
		expect(questionProgress(row)).toEqual({ index: 1, total: 3 });
	});
});

describe("unansweredQuestions", () => {
	it("drops settled answers AND the legacy path's drafts", () => {
		const row = ask({
			questions: [
				{
					id: "q1",
					question: "one",
					options: [],
					multi: false,
					secret: false,
					persist: false,
				},
				{
					id: "q2",
					question: "two",
					options: [],
					multi: false,
					secret: false,
					persist: false,
				},
			],
			answers: { q1: ["yes"] },
			draft_question_ids: ["q2"],
		});
		expect(unansweredQuestions(row)).toEqual([]);
	});
});

describe("the Other door (design §5.0)", () => {
	/** One option question carrying only what the door reads. */
	function question(patch: Partial<AskQuestion> = {}): AskQuestion {
		return {
			id: "q1",
			question: "which?",
			options: [
				{ label: "safe", description: "keeps the data" },
				{ label: "fast", description: "ships sooner" },
			],
			multi: false,
			secret: false,
			persist: false,
			...patch,
		};
	}

	it("stands on every non-secret option question, in both select modes", () => {
		expect(hasOtherDoor(question())).toBe(true);
		expect(hasOtherDoor(question({ multi: true }))).toBe(true);
	});

	it("is absent on a free-text-only question — its input is its only control", () => {
		expect(hasOtherDoor(question({ options: [] }))).toBe(false);
	});

	it("is absent on a secret question — the masked field is its free-form entry", () => {
		expect(hasOtherDoor(question({ secret: true, options: [] }))).toBe(false);
		/* Secret questions carry no options today; the gate is on `secret` so a
		 * future shape cannot smuggle the door in beside a credential. */
		expect(hasOtherDoor(question({ secret: true }))).toBe(false);
	});

	describe("the composed answer", () => {
		it("single-select: an open Other excludes the options — its text alone", () => {
			expect(
				composedAnswer(question(), ["safe"], {
					open: true,
					text: "  something else  ",
				}),
			).toEqual(["something else"]);
		});

		it("single-select: an empty open Other is not an answer", () => {
			expect(
				composedAnswer(question(), ["safe"], { open: true, text: "   " }),
			).toEqual([]);
		});

		it("single-select: a closed Other leaves the option's label", () => {
			expect(composedAnswer(question(), ["safe"], EMPTY_OTHER)).toEqual([
				"safe",
			]);
		});

		it("multi-select: Other is additive and last — the order the card draws", () => {
			expect(
				composedAnswer(question({ multi: true }), ["safe", "fast"], {
					open: true,
					text: "cheap",
				}),
			).toEqual(["safe", "fast", "cheap"]);
		});

		it("multi-select: an empty open Other contributes nothing; the ticks stay", () => {
			expect(
				composedAnswer(question({ multi: true }), ["safe"], {
					open: true,
					text: " ",
				}),
			).toEqual(["safe"]);
		});

		it("multi-select: a closed Other keeps its text out of the answer", () => {
			expect(
				composedAnswer(question({ multi: true }), ["safe"], {
					open: false,
					text: "cheap",
				}),
			).toEqual(["safe"]);
		});

		it("free-text-only: the cell is the answer, door or none", () => {
			expect(
				composedAnswer(question({ options: [] }), ["typed"], EMPTY_OTHER),
			).toEqual(["typed"]);
		});
	});

	describe("the Answer gate", () => {
		it("opens on a typed Other and stays shut on an empty one", () => {
			expect(
				questionIsAnswered(question(), [], { open: true, text: "x" }),
			).toBe(true);
			expect(
				questionIsAnswered(question(), [], { open: true, text: "  " }),
			).toBe(false);
		});

		it("keeps reading a plain option tick as answered", () => {
			expect(questionIsAnswered(question(), ["safe"], EMPTY_OTHER)).toBe(true);
		});

		it("holds a multi-select open while the door is open and empty — the desktop's rule", () => {
			/* R1-1/Q4: ticks beside an open, empty `Other` used to complete the
			 * question, so the submit sent them and silently dropped the door the
			 * reader had just opened. The desktop card refuses exactly this state
			 * (`askQuestionIsAnswered`, UI #892), and the app takes that rule —
			 * THIS cell is what fails if it is ever removed (the reviewer inserted
			 * the rule and the whole suite stayed green: R1-4). */
			const multi = question({ multi: true });
			expect(
				questionIsAnswered(multi, ["safe", "fast"], {
					open: true,
					text: "   ",
				}),
			).toBe(false);
			/* The other direction, so the rule cannot over-apply: one typed
			 * character completes the question, and an untick that keeps its text
			 * (a closed door) sends the ticks alone as before. */
			expect(
				questionIsAnswered(multi, ["safe", "fast"], {
					open: true,
					text: "cheap",
				}),
			).toBe(true);
			expect(
				questionIsAnswered(multi, ["safe", "fast"], {
					open: false,
					text: "cheap",
				}),
			).toBe(true);
		});
	});

	it("walks the card's own sequence: option → Other → type → option → Other", () => {
		/* The transitions the sheet performs, read through the ONE composition —
		 * including the two the desktop card's regressions named: an option press
		 * closes the door but KEEPS its text, and coming back restores it. */
		const q = question();
		/* 1. An option press: the label is the answer. */
		expect(composedAnswer(q, ["safe"], EMPTY_OTHER)).toEqual(["safe"]);
		/* 2. Pressing Other opens it; empty and open is NOT an answer. */
		expect(questionIsAnswered(q, ["safe"], { open: true, text: "" })).toBe(
			false,
		);
		/* 3. Typing: the text alone — the exclusion. */
		expect(
			composedAnswer(q, ["safe"], { open: true, text: "neither" }),
		).toEqual(["neither"]);
		/* 4. An option press closes the door, its text kept for a mis-click. */
		const closed = { open: false, text: "neither" };
		expect(composedAnswer(q, ["fast"], closed)).toEqual(["fast"]);
		/* 5. Coming back restores the typed text. */
		expect(composedAnswer(q, ["fast"], { ...closed, open: true })).toEqual([
			"neither",
		]);
	});

	describe("the whole-ask body (ask_respond)", () => {
		it("carries the typed Other text as a plain string — alone, or last on a multi", () => {
			const body = askResponseBody(
				[question({ id: "q1" }), question({ id: "q2", multi: true })],
				{
					answers: { q1: ["safe"], q2: ["fast"] },
					others: {
						q1: { open: true, text: "another plan" },
						q2: { open: true, text: "and cheap" },
					},
					skipped: [],
				},
			);
			expect(body).toEqual({
				q1: ["another plan"],
				q2: ["fast", "and cheap"],
			});
		});

		it("keeps every question id present, a skip as the empty list", () => {
			const body = askResponseBody(
				[question({ id: "q1" }), question({ id: "q2" })],
				{ answers: { q1: ["safe"] }, others: {}, skipped: ["q2"] },
			);
			expect(body).toEqual({ q1: ["safe"], q2: [] });
		});

		it("trims what travels", () => {
			const body = askResponseBody([question({ id: "q1" })], {
				answers: {},
				others: { q1: { open: true, text: "  spaced  " } },
				skipped: [],
			});
			expect(body.q1).toEqual(["spaced"]);
		});

		it("dedupes an `Other` text equal to a ticked label — once on the wire, first kept", () => {
			/* R1-3: `["fast","fast"]` used to travel and render twice. The
			 * desktop dedupes before the wire (`askAnswerMap`, UI #892) and this
			 * takes the same rule where the whole-ask body is built. */
			const body = askResponseBody([question({ id: "q2", multi: true })], {
				answers: { q2: ["safe", "fast"] },
				others: { q2: { open: true, text: "safe" } },
				skipped: [],
			});
			expect(body).toEqual({ q2: ["safe", "fast"] });
		});

		it("composes the ticks for an open-empty door — the gate is what refuses, not the composition", () => {
			/* R1-4's request-body twin of the gate cell: the composition still holds
			 * the ticks (the empty door contributes nothing), while
			 * `questionIsAnswered` — not this function — is what stops the submit
			 * carrying them silently past the door the reader opened. Pinned beside
			 * the gate cell so a future change cannot flip either half alone. */
			const multi = askResponseBody([question({ id: "q2", multi: true })], {
				answers: { q2: ["safe", "fast"] },
				others: { q2: { open: true, text: "   " } },
				skipped: [],
			});
			expect(multi).toEqual({ q2: ["safe", "fast"] });
			const single = askResponseBody([question({ id: "q1" })], {
				answers: {},
				others: { q1: { open: true, text: "" } },
				skipped: [],
			});
			expect(single).toEqual({ q1: [] });
		});
	});
});

describe("answeredPairs", () => {
	/** One option question carrying only what the frame reads. */
	function question(patch: Partial<AskQuestion> = {}): AskQuestion {
		return {
			id: "q1",
			question: "which?",
			options: [
				{ label: "safe", description: "keeps the data" },
				{ label: "fast", description: "ships sooner" },
			],
			multi: false,
			secret: false,
			persist: false,
			...patch,
		};
	}

	it("keeps each value as written — a list per question, no description attached", () => {
		/* The desktop's answer frame "keeps what was written" (UI #892) and draws
		 * each value on its own line; the old ` — description` suffix is gone (see
		 * the function's note). */
		expect(answeredPairs([question()], { q1: ["safe"] })).toEqual([
			{ question: "which?", values: [{ text: "safe", other: false }] },
		]);
	});

	it("tags a value the list did not offer — the desktop's muted `Other`", () => {
		expect(
			answeredPairs([question()], { q1: ["safe", "the canary cluster"] }),
		).toEqual([
			{
				question: "which?",
				values: [
					{ text: "safe", other: false },
					{ text: "the canary cluster", other: true },
				],
			},
		]);
	});

	it("never attaches an option's description to typed text that equals a label", () => {
		/* `safe` here may be a tick OR the reader's own words: the wire carries
		 * plain strings and cannot say which, so NO value may carry its option's
		 * description. The check U1 asked for is enforced by the absence of any
		 * attachment at all, pinned by exact equality rather than a substring
		 * read. */
		expect(answeredPairs([question()], { q1: ["safe"] })).toEqual([
			{ question: "which?", values: [{ text: "safe", other: false }] },
		]);
	});

	it("tags nothing on a secret question or a question with no list", () => {
		expect(
			answeredPairs([question({ secret: true })], { q1: ["DEPLOY_KEY"] }),
		).toEqual([
			{ question: "which?", values: [{ text: "DEPLOY_KEY", other: false }] },
		]);
		expect(
			answeredPairs([question({ options: [] })], { q1: ["anything"] }),
		).toEqual([
			{ question: "which?", values: [{ text: "anything", other: false }] },
		]);
	});

	it("keeps the frame's shape for a question with no answer — an empty list", () => {
		expect(answeredPairs([question()], {})).toEqual([
			{ question: "which?", values: [] },
		]);
	});
});

describe("blockingPending (N3)", () => {
	it("ignores a mirrored ask once the asks field is present", () => {
		expect(blockingPending({ kind: "ask" }, [ask()])).toBeNull();
	});

	it("keeps an approval, and keeps the mirror when the runtime cannot publish asks", () => {
		expect(blockingPending({ kind: "approval" }, [ask()])).toEqual({
			kind: "approval",
		});
		expect(blockingPending({ kind: "ask" }, undefined)).toEqual({
			kind: "ask",
		});
	});
});

describe("answeredBySurface", () => {
	it("names the surface that beat this one to the answer", () => {
		expect(
			answeredBySurface(ask({ answered_by: { surface: "terminal" } })),
		).toBe("terminal");
		expect(answeredBySurface(ask({}))).toBe("");
	});
});

describe("asksPopulationSignature", () => {
	it("moves on counts, not on row order — a re-rank is not new information", () => {
		const a = summary({ session_id: "s1", asks_open: 2 });
		const b = summary({ session_id: "s2", asks_open: 1 });
		expect(asksPopulationSignature([a, b])).toBe(
			asksPopulationSignature([b, a]),
		);
	});

	it("moves when a count changes", () => {
		expect(
			asksPopulationSignature([summary({ session_id: "s1", asks_open: 1 })]),
		).not.toBe(
			asksPopulationSignature([summary({ session_id: "s1", asks_open: 2 })]),
		);
	});

	it("reads absence as nothing — never as a zero", () => {
		/* The capability proxy (§4): a row that does not publish the field
		 *  contributes NOTHING, so an older relay's frame cannot look like a
		 *  settlement and fire a re-read. */
		expect(asksPopulationSignature([summary({ session_id: "s1" })])).toBe("");
		expect(
			asksPopulationSignature([summary({ session_id: "s1", asks_open: 0 })]),
		).toBe("");
		expect(asksPopulationSignature(undefined)).toBe("");
	});
});

/** A response as the classifier reads it — the same shape `errors.test.ts` uses. */
function facts(
	status: number,
	headers: Record<string, string> = {},
	defaultText = "",
): RelayResponseFacts & { text: string } {
	const lower = new Map(
		Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
	);
	return {
		status,
		header: (name: string) => lower.get(name.toLowerCase()) ?? null,
		text: defaultText,
	};
}

/**
 * The line the sheet shows when the aggregate read fails.
 *
 * A 404 is deliberately overloaded on the wire: the relay answers it for "this
 * route does not exist" (the route is additive, so the daemon is simply older),
 * and the edge in front of it answers it for "this hostname is not a tunnel".
 * Reading the status alone turns a dead tunnel into "update local-operator",
 * which is a false statement about where the problem is — so the two cases are
 * asserted together, and the un-reachable one must NOT wear the older-daemon
 * sentence.
 */
describe("the sheet's line for a failed aggregate read", () => {
	it("calls the relay's own 404 an older daemon — the one answer a reader can act on", () => {
		const older = relayErrorFromResponse(
			facts(
				404,
				{ "content-type": "application/json" },
				'{"error":"not found"}',
			),
		);
		expect(older.kind).toBe("rejected");
		expect(asksReadFailureLine(older)).toBe(RUNTIME_PREDATES_ASKS);
	});

	it("never reads a dead tunnel's 404 as an old daemon — the host was not reached", () => {
		const deadTunnel = relayErrorFromResponse(
			facts(404, { "content-type": "text/plain" }, "Unknown tunnel"),
		);
		expect(deadTunnel.kind).toBe("unknown-tunnel");
		expect(asksReadFailureLine(deadTunnel)).not.toBe(RUNTIME_PREDATES_ASKS);
		expect(asksReadFailureLine(deadTunnel)).toBe(READ_FAILED);
	});

	it("keeps the relay's own sentence for a refusal it did answer with", () => {
		const refused = relayErrorFromResponse(
			facts(
				503,
				{ "content-type": "application/json" },
				'{"detail":"Tunnel authorization unavailable","reason":"authorization_refused"}',
			),
		);
		expect(asksReadFailureLine(refused)).toBe(refused.displayableMessage);
		expect(refusalText(refused)).toBe(refused.displayableMessage);
	});

	it("reads a failure with no relay sentence, and a non-relay one, as unreachable", () => {
		expect(asksReadFailureLine(new TypeError("boom"))).toBe(READ_FAILED);
	});
});

describe("the failure line over drawn rows (round 3, U12)", () => {
	it("scopes the failure to the list and says answering still works while rows are drawn", () => {
		expect(readFailureNotice(READ_FAILED, 1)).toBe(REFRESH_FAILED_ROWS_DRAWN);
		expect(REFRESH_FAILED_ROWS_DRAWN).toContain("list");
		expect(REFRESH_FAILED_ROWS_DRAWN).toContain("still answer");
	});

	it("keeps the read's own sentence when nothing is drawn: there is no form to reassure about", () => {
		expect(readFailureNotice(RUNTIME_PREDATES_ASKS, 0)).toBe(
			RUNTIME_PREDATES_ASKS,
		);
	});

	it("says nothing when the read did not fail", () => {
		expect(readFailureNotice("", 3)).toBe("");
	});
});
