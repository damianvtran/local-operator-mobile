import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { TranscriptEntry } from "@/contracts";
import { withInlineUi } from "@/features/session/live-inline-ui";
import { buildToolGroupHeader } from "@/features/session/tool-group-header-model";
import {
	barAccessibleName,
	barPhrases,
	type CondensePlan,
	condensePlan,
	groupAccessibleName,
	groupPhrases,
	groupPlan,
	HEADLINE_MAX_CHARS,
	type LatchedTurn,
	parseExpandHook,
	type QuietGroup,
	quietGroupOfSpan,
	quietGroupsOf,
	syncSegmentStartAnchors,
	type TranscriptItem,
	type TurnBarFacts,
	type TurnView,
	transcriptTurns,
	turnHeadline,
} from "@/features/session/turn-condensing";

/* ------------------------------------------------------------------ helpers */

/** One wire row, complete unless a case says otherwise — the fixtures' own
 *  shape (every row carries the full field set; the app never assumes a
 *  missing key). */
const row = (
	over: Partial<TranscriptEntry> & Pick<TranscriptEntry, "id" | "kind">,
): TranscriptEntry => ({
	text: "",
	tool_call_id: "",
	tool_name: "",
	tool_state: "done",
	summary: "",
	intent: "",
	diff_added: 0,
	diff_removed: 0,
	elapsed_s: 0,
	error: "",
	details: {},
	images: [],
	final: true,
	text_complete: true,
	...over,
});

const user = (id: string, text = "do the thing") =>
	row({ id, kind: "user", text });

const tool = (id: string, elapsedS = 1) =>
	row({
		id,
		kind: "tool",
		tool_name: "bash",
		tool_state: "done",
		elapsed_s: elapsedS,
	});

const answer = (id: string, text = "done: the retry envelope is refactored") =>
	row({ id, kind: "assistant", text });

/** The answer while it is still being written: same id, growing text, flags
 *  false until the settle flips them (the relay's own update class). */
const streaming = (id: string, text: string) =>
	row({ id, kind: "assistant", text, final: false, text_complete: false });

const notice = (id: string, text: string) =>
	row({ id, kind: "notice", text, details: { severity: "error" } });

/** One inbound peer receipt, with an optional named sender. */
const peer = (id: string, sender?: string) =>
	row({
		id,
		kind: "peer_message",
		text: "a peer note",
		details:
			sender === undefined ? {} : { sender: { conversation_name: sender } },
	});

/** The quiet-turn tool's own row, as the wire would carry it if the relay's
 *  fold did not hide the pair (`local-operator` S1 hides it on this route;
 *  the shared fixture still pins its exclusion from the action count). */
const quietTool = (id: string) =>
	row({ id, kind: "tool", tool_name: "no_reply" });

const failedTool = (id: string) =>
	row({ id, kind: "tool", tool_name: "read", tool_state: "failed" });

/** One wire row as the list's item. */
const itemOf = (entry: TranscriptEntry): TranscriptItem => ({
	kind: "entry",
	id: entry.id,
	entry,
});

const itemsOf = (entries: readonly TranscriptEntry[]): TranscriptItem[] =>
	entries.map(itemOf);

/** One group's facts, complete unless a case says otherwise. */
const groupOf = (over: Partial<QuietGroup>): QuietGroup => ({
	key: "qg:p1",
	count: 2,
	senders: [],
	actions: 0,
	failed: 0,
	open: true,
	rowIds: ["p1", "p2"],
	...over,
});

/**
 * The geometry a turn occupies, as the facts that decide it: the ids of the
 * items it contributes, in order; the ids it hides; and its bar's exact words
 * and numbers. This suite runs in Node, where nothing measures text — so the
 * invariant is pinned as the smallest fact that DECIDES a height, which is the
 * honest translation of "the geometry is stable" into a test that can fail.
 */
const geometryOf = (turn: TurnView): string =>
	[
		turn.itemIds.join(","),
		turn.hiddenIds.join(","),
		turn.bar === null
			? "no-bar"
			: `${turn.bar.steps}/${turn.bar.durationS}:${barPhrases(turn.bar).join("|")}`,
	].join(" /// ");

/** One pass over the frames, carrying the latch the way the list does. */
function drive(
	frames: readonly (readonly TranscriptEntry[])[],
): { plan: CondensePlan; frame: number }[] {
	let latch: ReadonlyMap<string, LatchedTurn> = new Map();
	return frames.map((entries, frame) => {
		const plan = condensePlan({ entries, expanded: new Set(), latch });
		latch = plan.latch;
		return { plan, frame };
	});
}

/* ------------------------------------------------------------------- turns */

describe("transcriptTurns", () => {
	it("opens a turn at every user row, with steers folded into the open turn", () => {
		const turns = transcriptTurns([
			user("u1"),
			streaming("a1", "working"),
			row({ id: "s1", kind: "steer", text: "also check the ledger" }),
			answer("a2"),
			user("u2"),
		]);
		expect(turns.map((turn) => [turn.key, turn.start, turn.end])).toEqual([
			["u1", 0, 3],
			["u2", 4, 4],
		]);
		expect(turns[0]?.opensWithUserRow).toBe(true);
	});

	it("keeps the rows the tail's head cut off as one segment", () => {
		const turns = transcriptTurns([
			answer("a0", "an answer from before the loaded window"),
			tool("t0"),
			user("u1"),
			answer("a1"),
		]);
		expect(turns.map((turn) => [turn.key, turn.opensWithUserRow])).toEqual([
			["a0", false],
			["u1", true],
		]);
	});

	it("returns nothing for an empty transcript", () => {
		expect(transcriptTurns([])).toEqual([]);
	});
});

/* ------------------------------------------------------------------ decision */

describe("the condense decision", () => {
	const planOf = (
		entries: TranscriptEntry[],
		expanded: ReadonlySet<string> = new Set(),
		latch: ReadonlyMap<string, LatchedTurn> = new Map(),
	) => condensePlan({ entries, expanded, latch });

	it("condenses immediately from tool #1 across both completed and active turns", () => {
		const plan = planOf([
			user("u1"),
			tool("t1", 2),
			tool("t2", 3),
			answer("a1"),
			user("u2"),
			tool("t3"),
		]);
		const [first, second] = plan.turns;
		expect(first?.condensed).toBe(true);
		expect(first?.bar).toEqual({
			steps: 2,
			durationS: 5,
			singleFamily: "commands",
		});
		expect(first?.hiddenIds).toEqual(["t1", "t2"]);
		expect(second?.condensed).toBe(true);
		// Closing answer stays visible; both completed and active tool stretches condense from tool #1.
		expect(plan.items.map((item) => item.id)).toEqual([
			"u1",
			"turn-bar-u1",
			"a1",
			"u2",
			"turn-bar-u2",
		]);
	});

	/* The bridge tool row is a tool row like `send`: it must roll into the
	 * turn's bar (counted, timed, hidden) and must not split the turn — its
	 * structured `details.bridge_row` and its outcome are render facts, never
	 * condensing facts. Pinned because the row grew its own render arm. */
	it("rolls bridge rows into the bar beside send, refusals counted as steps", () => {
		const bridge = (id: string, outcome: string | null, elapsedS: number) =>
			row({
				id,
				kind: "tool",
				tool_name: "bridge",
				tool_state: outcome === "refused" ? "failed" : "done",
				summary: "Posted to #release",
				elapsed_s: elapsedS,
				details: {
					args: { body: "**nightly** is green" },
					bridge_row: { op: "post", outcome, code: null },
				} as TranscriptEntry["details"],
			});
		const send = row({
			id: "s1",
			kind: "tool",
			tool_name: "send",
			elapsed_s: 2,
			details: { delivery: { state: "mailbox" } },
		});
		const plan = planOf([
			user("u1"),
			bridge("b1", null, 1),
			send,
			bridge("b2", "inbox_only", 3),
			bridge("b3", "refused", 4),
			answer("a1"),
			user("u2"),
			tool("t9"),
		]);
		const [first] = plan.turns;
		expect(first?.condensed).toBe(true);
		expect(first?.bar).toEqual({ steps: 4, durationS: 10, failed: 1 });
		expect(first?.hiddenIds).toEqual(["b1", "s1", "b2", "b3"]);
		expect(plan.items.map((item) => item.id)).toEqual([
			"u1",
			"turn-bar-u1",
			"a1",
			"u2",
			"turn-bar-u2",
		]);
	});

	it("condenses a finished last turn immediately into past tense without jitter", () => {
		const plan = planOf([user("u1"), tool("t1"), answer("a1")]);
		expect(plan.turns[0]?.condensed).toBe(true);
		const bar = plan.items.find((item) => item.kind === "bar");
		expect(bar).toMatchObject({ segmentActive: false, turnActive: false });
	});

	it("condenses tools while keeping unfinished, capped, or error-ending rows visible outside the bar", () => {
		const settle = (closing: TranscriptEntry) =>
			planOf([user("u1"), tool("t1"), closing, user("u2")]);
		for (const closing of [
			streaming("a1", "half"),
			row({ id: "a1", kind: "assistant", text: "cut", text_complete: false }),
			notice("n1", "Stopped with an error"),
		]) {
			const plan = settle(closing);
			expect(plan.turns[0]?.condensed).toBe(true);
			expect(
				plan.items
					.filter((item) => item.kind === "entry")
					.map((item) => item.id),
			).toContain(closing.id);
		}
	});

	it("does not condense when there is nothing to hide", () => {
		// A single exchange: the bar would have no rows behind it.
		const plan = planOf([user("u1"), answer("a1"), user("u2"), answer("a2")]);
		expect(plan.turns[0]?.condensed).toBe(false);
		expect(plan.items.map((item) => item.id)).toEqual(["u1", "a1", "u2", "a2"]);
	});

	it("condenses head-cut tool stretches under canonical fold keys while keeping prose visible", () => {
		const plan = planOf([
			answer("a0", "older answer"),
			tool("t0"),
			user("u1"),
			tool("t1"),
			answer("a1"),
			user("u2"),
		]);
		const [head, , last] = plan.turns;
		expect(head?.condensed).toBe(true);
		expect(last?.condensed).toBe(false);
		expect(plan.items.map((item) => item.id)).toEqual([
			"a0",
			"fold-bar-fold:t0",
			"u1",
			"turn-bar-u1",
			"a1",
			"u2",
		]);
	});

	it("lets the reader open a bar, and restoring it returns the identical geometry", () => {
		const entries = [
			user("u1"),
			tool("t1", 2),
			answer("a1"),
			user("u2"),
			tool("t2"),
		];
		const closed = planOf(entries);
		const opened = planOf(entries, new Set(["u1"]));
		expect(opened.items.map((item) => item.id)).toEqual([
			"u1",
			"turn-bar-u1",
			"t1",
			"a1",
			"u2",
			"turn-bar-u2",
		]);
		// A fresh pass with no expansion — the state the reader returns to by
		// pressing the bar shut — reproduces the same turn exactly.
		expect(geometryOf(closed.turns[0] as TurnView)).toBe(
			geometryOf(planOf(entries).turns[0] as TurnView),
		);
	});
});

/* -------------------------------------------------------------------- latch */

describe("the latch: a condensed turn cannot be un-condensed by a frame", () => {
	it("keeps fresh and newly decoded chart-only handovers outside the same work bar", () => {
		const plain = [
			user("u1"),
			tool("t1", 2),
			answer("chart", ""),
			answer("a1"),
			user("u2"),
		];
		const decorated = withInlineUi(
			{
				version: 1,
				messages: {
					chart: {
						version: 1,
						text: "",
						widgets: [
							{
								offset: 0,
								payload: {
									type: "bar",
									title: "Reading",
									data: [["Mon", 7]],
								},
							},
						],
					},
				},
			},
			plain,
		);
		const expanded = new Set<string>();
		const first = condensePlan({ entries: plain, expanded, latch: new Map() });
		expect(first.turns[0]?.hiddenIds).toEqual(["t1"]);
		for (const latch of [new Map(), first.latch]) {
			const next = condensePlan({ entries: decorated, expanded, latch });
			expect(next.turns[0]?.hiddenIds).toEqual(["t1"]);
			expect(next.turns[0]?.bar).toEqual(first.turns[0]?.bar);
			expect(
				next.items.filter(({ kind }) => kind === "entry").map(({ id }) => id),
			).toEqual(["u1", "chart", "a1", "u2"]);
		}
	});

	it("survives a later frame that regresses the closing answer and mutates tool duration", () => {
		const settledFrames = [user("u1"), tool("t1", 2), answer("a1"), user("u2")];
		const first = condensePlan({
			entries: settledFrames,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(first.turns[0]?.condensed).toBe(true);

		// The transport-cap frame: the answer comes back as a prefix while the
		// hidden tool's duration shifts — the latch keeps the frozen bar intact.
		const regressed = settledFrames.map((entry) =>
			entry.id === "a1"
				? { ...entry, text: "done: the retry", text_complete: false }
				: entry.id === "t1"
					? { ...entry, elapsed_s: 900 }
					: entry,
		);
		const after = condensePlan({
			entries: regressed,
			expanded: new Set(),
			latch: first.latch,
		});
		expect(after.turns[0]?.condensed).toBe(true);
		expect(after.turns[0]?.bar).toEqual(first.turns[0]?.bar);
		// Without the latch, the frame would recompute the mutated 900s duration.
		const withoutLatch = condensePlan({
			entries: regressed,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(withoutLatch.turns[0]?.bar?.durationS).toBe(900);
	});

	it("stays condensed when the window has slid past the span AND the closing answer", () => {
		const settled = [
			user("u1"),
			tool("t1", 2),
			answer("a1"),
			user("u2"),
			tool("t2"),
		];
		const first = condensePlan({
			entries: settled,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(first.turns[0]?.condensed).toBe(true);

		const slid = [user("u1"), tool("t9", 4), user("u3")];
		const after = condensePlan({
			entries: slid,
			expanded: new Set(),
			latch: first.latch,
		});
		const turn = after.turns.find((view) => view.key === "u1");
		expect(turn?.condensed).toBe(true);
		expect(turn?.bar).toEqual({
			steps: 1,
			durationS: 2,
			singleFamily: "commands",
		});
		expect(after.bars[0]?.hiddenIds).toEqual(["t1"]);
		// Frozen `turn-bar-u1` stays first; later unrelated `t9` condenses under its own key.
		expect(after.items.map((item) => item.id)).toEqual([
			"u1",
			"turn-bar-u1",
			"fold-bar-fold:t9",
			"u3",
		]);
	});

	it("freezes the bar's words at the condense moment", () => {
		const frames = [
			[user("u1"), tool("t1", 2), tool("t2", 3), answer("a1"), user("u2")],
			[
				user("u1"),
				tool("t1", 900),
				tool("t2", 3),
				answer("a1"),
				user("u2"),
				tool("t3"),
			],
		];
		const [first, second] = drive(frames);
		const before = first?.plan.turns[0] as TurnView;
		const after = second?.plan.turns[0] as TurnView;
		expect(before.bar).toEqual({
			steps: 2,
			durationS: 5,
			singleFamily: "commands",
		});
		expect(after.bar).toEqual(before.bar);
		expect(barPhrases(after.bar as TurnBarFacts)).toEqual(
			barPhrases(before.bar as TurnBarFacts),
		);
	});
});

/* ------------------------------------------- the invariant this exists for */

/**
 * NO UN-CONDENSE JITTER.
 *
 * The requirement names it as the failure mode: once a turn is condensed it must
 * not expand, collapse, reflow or change height because new events arrived. The
 * sequence below is the update classes a live transcript actually produces —
 * rows appended into the last turn, the last turn's assistant row growing and
 * settling IN PLACE (same id), tool states flipping, and a new user row starting
 * the next turn — and after every frame the test checks, for every turn that has
 * ever condensed, that its geometry (the ids and order of the items it
 * contributes, the ids it hides, and the bar's exact copy) is identical to the
 * geometry it had when it first condensed.
 *
 * It also checks the decision's MONOTONICITY in both directions the requirement
 * names: a turn that was last when it settled does not condense at its own
 * completion (nothing pops the reader's anchor) — the only frame that condenses
 * it is the one where a NEWER turn starts; and no frame ever flips a condensed
 * turn back.
 */
describe("no un-condense jitter: a condensed turn's rendering is a constant of everything that comes later", () => {
	/* The frames. Turn 1 runs a tool and settles; turn 2 starts, streams,
	 * settles; turn 3 starts. The intermediate frames are the update classes a
	 * live transcript actually produces: rows appended into the last turn, the
	 * last turn's assistant row growing and settling IN PLACE (same id), a tool
	 * state flip — and, after turn 1 has condensed, a frame that regresses its
	 * closing answer (the transport-cap class) and moves its hidden clock. */
	const frames: TranscriptEntry[][] = [
		[user("u1", "Refactor the retry envelope")],
		[
			user("u1", "Refactor the retry envelope"),
			streaming("a1", "scanning shard 1"),
		],
		[
			user("u1", "Refactor the retry envelope"),
			row({ id: "t1", kind: "tool", tool_name: "bash", tool_state: "running" }),
			streaming("a1", "scanning shard 1\nshard 2 clean"),
		],
		[
			user("u1", "Refactor the retry envelope"),
			tool("t1", 2),
			streaming("a1", "scanning shard 1\nshard 2 clean"),
		],
		// Turn 1 settles; it is still the last turn — nothing may condense yet.
		[
			user("u1", "Refactor the retry envelope"),
			tool("t1", 2),
			answer("a1", "scanning shard 1\nshard 2 clean\n3 edits applied"),
		],
		// A new turn starts: THIS is the frame that may condense turn 1.
		[
			user("u1", "Refactor the retry envelope"),
			tool("t1", 2),
			answer("a1", "scanning shard 1\nshard 2 clean\n3 edits applied"),
			user("u2", "Now add the backoff"),
		],
		[
			user("u1", "Refactor the retry envelope"),
			tool("t1", 2),
			answer("a1", "scanning shard 1\nshard 2 clean\n3 edits applied"),
			user("u2", "Now add the backoff"),
			streaming("a2", "adding jitter"),
		],
		[
			user("u1", "Refactor the retry envelope"),
			tool("t1", 2),
			answer("a1", "scanning shard 1\nshard 2 clean\n3 edits applied"),
			user("u2", "Now add the backoff"),
			tool("t2", 4),
			answer("a2", "adding jitter\nbackoff written"),
		],
		// The adversarial frame: turn 1's closing answer regresses to a prefix
		// (the transport-cap class) while its hidden row's clock also moves.
		[
			user("u1", "Refactor the retry envelope"),
			tool("t1", 900),
			row({
				id: "a1",
				kind: "assistant",
				text: "scanning shard",
				text_complete: false,
			}),
			user("u2", "Now add the backoff"),
			tool("t2", 4),
			answer("a2", "adding jitter\nbackoff written"),
		],
		// Turn 3 starts: turn 2 may condense; everything earlier is unchanged.
		[
			user("u1", "Refactor the retry envelope"),
			tool("t1", 900),
			row({
				id: "a1",
				kind: "assistant",
				text: "scanning shard",
				text_complete: false,
			}),
			user("u2", "Now add the backoff"),
			tool("t2", 4),
			answer("a2", "adding jitter\nbackoff written"),
			user("u3", "And a test for it"),
		],
	];

	const passes = drive(frames);

	it("condenses immediately at tool #1 and keeps the same bar across active -> settled -> next turn", () => {
		const firstCondensedFrame = new Map<string, number>();
		passes.forEach(({ plan, frame }) => {
			for (const turn of plan.turns) {
				if (turn.condensed && !firstCondensedFrame.has(turn.key)) {
					firstCondensedFrame.set(turn.key, frame);
				}
			}
		});
		// Turn 1 condenses immediately at frame 2 (tool #1 arrival), turn 2 at frame 7.
		expect(firstCondensedFrame.get("u1")).toBe(2);
		expect(firstCondensedFrame.get("u2")).toBe(7);
	});

	it("never un-condenses a turn, and never changes its geometry after it latches", () => {
		// Record geometry the first time each turn LATCHES (settles), then assert
		// every subsequent frame carries the EXACT same geometry — including across
		// the adversarial regression frame.
		const latched = new Map<string, string>();
		const history = new Map<string, { frame: number; geometry: string }[]>();

		passes.forEach(({ plan, frame }) => {
			for (const turn of plan.turns) {
				const geometry = geometryOf(turn);
				if (!turn.condensed) {
					expect(
						latched.has(turn.key),
						`frame ${frame}: ${turn.key} un-condensed`,
					).toBe(false);
					continue;
				}
				if (!plan.latch.has(turn.key)) continue;
				if (!latched.has(turn.key)) {
					latched.set(turn.key, geometry);
					history.set(turn.key, []);
				}
				(history.get(turn.key) as { frame: number; geometry: string }[]).push({
					frame,
					geometry,
				});
			}
		});

		expect([...latched.keys()].sort()).toEqual(["u1", "u2"]);
		for (const [key, first] of latched) {
			for (const seen of history.get(key) as {
				frame: number;
				geometry: string;
			}[]) {
				expect(seen.geometry, `${key} changed at frame ${seen.frame}`).toBe(
					first,
				);
			}
		}
	});
});

/* --------------------------------------------------------------- copy, hook */

describe("the bar's copy", () => {
	it("uses past-tense worked duration, single-family prose, or step count", () => {
		expect(barPhrases({ steps: 38, durationS: 42 })).toEqual([
			"Worked for 42s",
		]);
		expect(barPhrases({ steps: 1, durationS: 0.4 })).toEqual([
			"Worked · 1 step",
		]);
		expect(barPhrases({ steps: 0, durationS: 124 })).toEqual([
			"Worked for 2m 4s",
		]);
	});

	it("names the turn headline and past-tense summary in the accessible name", () => {
		expect(
			barAccessibleName({ steps: 3, durationS: 65 }, "Refactor the retry"),
		).toBe("Refactor the retry: Worked for 1m 5s");
		expect(barAccessibleName({ steps: 0, durationS: 0 }, "")).toBe(
			"Turn condensed",
		);
	});

	it("takes the headline from the first non-empty line and caps it", () => {
		expect(turnHeadline("\n\n  first line \nsecond")).toBe("first line");
		expect(turnHeadline("")).toBe("");
		const long = "x".repeat(HEADLINE_MAX_CHARS + 10);
		expect(turnHeadline(long)).toHaveLength(HEADLINE_MAX_CHARS);
		expect(turnHeadline(long).endsWith("…")).toBe(true);
	});
});

describe("parseExpandHook", () => {
	it("reads a comma-separated key list, trimming and dropping empties", () => {
		expect([...parseExpandHook("u1, u2 ,,u3")]).toEqual(["u1", "u2", "u3"]);
		expect([...parseExpandHook(null)]).toEqual([]);
		expect([...parseExpandHook("")]).toEqual([]);
	});
});

/* ------------------------------------------- the relay's real frame shape ---- */

/**
 * THE CAP-SHAPED DRIVE — the wire the app actually receives is a WINDOW, and
 * the latch has to own the render.
 *
 * Every drive above feeds append-only, contiguous lists: no frame ever drops a
 * row. The relay's projection does — `mobile/projection.py::_cap_tail` serves
 * `[first_user_row, ...newest 79]` past `PROJECTION_TRANSCRIPT_LIMIT` (80), so a
 * long session's frames are not the transcript: the pinned turn's key survives
 * every frame while the rows its collapse stands for — and eventually the
 * closing answer itself — slide out of the window. That sequence is what this
 * drive reproduces, and it is the one that broke the module before the latch
 * froze the span: f8 condensed → f9 re-opened (the closing row had slid out, so
 * the frame's `hiddenIds` was empty) → f15 re-condensed around a different
 * 78-row chunk of the window, with the bar still reading the old numbers.
 *
 * Asserted, per frame, for the fixture's latched turns (`u00`, `u12`):
 *
 *   1. `condensed` stays true, the bar item stays in the list, and the bar's
 *      facts stay byte-equal — the bar cannot leave, and its words are frozen;
 *   2. the span the collapse stands for is frozen with the latch: the latch's
 *      `hiddenIds` and the view's are the same list on every later frame, even
 *      one that no longer carries those rows;
 *   3. the rows hidden on screen are exactly the union of the frozen spans of
 *      the latched turns this frame still carries (∩ the frame) — a bar never
 *      swallows rows that were not its own, and a row it stands for does not
 *      re-appear while it is present. (The one allowed reveal: when a MIDDLE
 *      turn's opener leaves the window, the wire has dropped the only row that
 *      could say whose rows those were — no bar is left to stand for them — and
 *      the head-cut rule is "leave visible".)
 *   4. the pinning rule holds under the same slide: no turn is ever FIRST
 *      condensed while it is the active (last) one, and no row goes
 *      visible → hidden except into a collapse that formed in that same step —
 *      a completing turn must not pop the view, and `a13`'s arrival at f15
 *      must leave every pre-existing row where it was.
 */

const CAP_LIMIT = 80;

/** Mirrors `ProjectionFold._cap_tail` (`local-operator/mobile/projection.py`):
 *  past the cap, the first user row is pinned at the head and the rest is the
 *  newest `LIMIT - 1` rows (dropping the oldest of the tail, never the newest). */
const capTail = (entries: readonly TranscriptEntry[]): TranscriptEntry[] => {
	if (entries.length <= CAP_LIMIT) return entries.slice();
	const tail = entries.slice(-CAP_LIMIT);
	const firstUser = entries.find((entry) => entry.kind === "user");
	if (firstUser !== undefined && !tail.includes(firstUser)) {
		return [firstUser, ...tail.slice(1)];
	}
	return tail;
};

describe("the cap-shaped drive: a latched turn's render is a function of the latch", () => {
	/* The fixture: 13 turns of 40 rows (user + 38 tools + answer = 520 rows), then
	 * the 14th turn's rows arriving in the batches a live stream produces. */
	const live: TranscriptEntry[] = [];
	for (let turn = 0; turn < 13; turn += 1) {
		const at = String(turn).padStart(2, "0");
		live.push(user(`u${at}`, `prompt ${turn}`));
		for (let i = 0; i < 38; i += 1) {
			live.push(tool(`t${at}-${String(i).padStart(2, "0")}`));
		}
		live.push(answer(`a${at}`, `done ${turn}`));
	}
	const frames: TranscriptEntry[][] = [];
	const snap = () => frames.push(capTail(live));
	snap(); // f0 — the session as seeded (already past the cap)
	live.push(user("u13", "prompt 13"));
	snap(); // f1 — a newer turn opens: turn u12 may condense
	for (let i = 0; i < 130; i += 1) {
		live.push(tool(`t13-${String(i).padStart(3, "0")}`));
		if (i % 10 === 9) snap(); // f2..f14 — the window slides under the newer turn
	}
	live.push(answer("a13", "done 13"));
	snap(); // f15 — the closing answer arrives into a window that has slid
	live.push(user("u14", "prompt 14"));
	snap(); // f16
	for (let i = 0; i < 10; i += 1) live.push(tool(`t14-${i}`));
	snap(); // f17

	let latch: ReadonlyMap<string, LatchedTurn> = new Map();
	const passes = frames.map((entries, frame) => {
		const plan = condensePlan({ entries, expanded: new Set(), latch });
		latch = plan.latch;
		return { plan, frame, frameIds: entries.map((entry) => entry.id) };
	});
	const firstCondensed = new Map<string, number>();
	for (const { plan, frame } of passes) {
		for (const turn of plan.turns) {
			if (turn.condensed && !firstCondensed.has(turn.key)) {
				firstCondensed.set(turn.key, frame);
			}
		}
	}
	const renderedIds = (plan: CondensePlan): Set<string> =>
		new Set(
			plan.items.filter((item) => item.kind === "entry").map((item) => item.id),
		);

	/** The ids between two rows OF A GIVEN FRAME — derived from the fixture, so
	 *  the expectations below never consult the module. */
	const spanBetween = (
		frame: number,
		openId: string,
		closeId: string,
	): string[] => {
		const entries = frames[frame] ?? [];
		const open = entries.findIndex((entry) => entry.id === openId);
		const close = entries.findIndex((entry) => entry.id === closeId);
		return entries.slice(open + 1, close).map((entry) => entry.id);
	};
	/** The fixture's latched turns and the span each froze with: `u00` condensed
	 *  on f0 around the rows between itself and `a11` (the frame's last completed
	 *  answer); `u12` on f1 around the rows between itself and `a12`. */
	const frozenSpans = new Map<string, string[]>([
		["u00", spanBetween(0, "u00", "a11")],
		["u12", spanBetween(1, "u12", "a12")],
	]);

	it("is the wire the relay sends: every frame caps at 80 with the opener pinned", () => {
		expect(frozenSpans.get("u00")).toHaveLength(38);
		expect(frozenSpans.get("u12")).toHaveLength(38);
		for (const [index, entries] of frames.entries()) {
			expect(entries, `f${index}`).toHaveLength(CAP_LIMIT);
			expect(entries[0]?.id, `f${index}: opener not pinned`).toBe("u00");
		}
		// The middle really is missing: the frame's second row is not the second
		// row of the transcript (`t00-00`) — it is whatever the tail window starts on.
		expect(frames[0]?.[1]?.id).not.toBe("t00-00");
	});

	it("keeps a condensed turn condensed, with its bar and words, across every later frame", () => {
		const firstU00 = passes.find(({ plan }) =>
			plan.turns.some((turn) => turn.key === "u00" && turn.condensed),
		);
		const firstU12 = passes.find(({ plan }) =>
			plan.turns.some((turn) => turn.key === "u12" && turn.condensed),
		);
		const factsU00 =
			firstU00?.plan.turns.find((turn) => turn.key === "u00")?.bar ?? null;
		const factsU12 =
			firstU12?.plan.turns.find((turn) => turn.key === "u12")?.bar ?? null;
		expect(factsU00).toEqual({
			steps: 38,
			durationS: 38,
			singleFamily: "commands",
		});
		expect(factsU12).toEqual({
			steps: 38,
			durationS: 38,
			singleFamily: "commands",
		});

		for (const { frame, plan } of passes) {
			const turn = plan.turns.find((view) => view.key === "u00");
			expect(
				turn,
				`f${frame}: u00 is pinned and must never leave the frame`,
			).toBeDefined();
			if (turn === undefined) continue;
			expect(turn.condensed, `f${frame}: u00 re-opened`).toBe(true);
			expect(turn.bar, `f${frame}: u00 lost its bar`).toEqual(factsU00);
			const bar = plan.items.find(
				(item) => item.kind === "bar" && item.turnKey === "u00",
			);
			expect(bar, `f${frame}: u00's bar item left the list`).toBeDefined();
			if (bar !== undefined && bar.kind === "bar") {
				expect(bar.facts, `f${frame}: u00's bar words moved`).toEqual(factsU00);
			}
		}
		for (const { frame, plan } of passes) {
			const turn = plan.turns.find((view) => view.key === "u12");
			if (turn === undefined) continue;
			expect(turn.condensed, `f${frame}: u12 re-opened`).toBe(true);
			expect(turn.bar, `f${frame}: u12 lost its bar`).toEqual(factsU12);
			const bar = plan.items.find(
				(item) => item.kind === "bar" && item.turnKey === "u12",
			);
			expect(bar, `f${frame}: u12's bar item left the list`).toBeDefined();
		}
	});

	it("freezes the span with the latch: u00 and u12 keep their exact frozen hiddenIds across every later frame", () => {
		for (const { plan, frame } of passes) {
			for (const [key, span] of frozenSpans) {
				const first = firstCondensed.get(key);
				if (first === undefined || frame < first) continue;
				expect(
					plan.latch.get(key)?.hiddenIds,
					`f${frame}: ${key}'s latch span`,
				).toEqual(span);
				const primaryBar = plan.bars.find((bar) => bar.key === key);
				if (primaryBar !== undefined) {
					expect(primaryBar.hiddenIds, `f${frame}: ${key}'s bar span`).toEqual(
						span,
					);
				}
			}
		}
	});

	it("hides only rows owned by a bar — never prose or user openers", () => {
		for (const { plan, frame, frameIds } of passes) {
			const rendered = renderedIds(plan);
			const barHidden = new Set(plan.bars.flatMap((b) => b.hiddenIds));
			for (const id of frameIds) {
				if (!rendered.has(id)) {
					expect(
						barHidden.has(id),
						`f${frame}: ${id} hidden outside any bar`,
					).toBe(true);
				}
			}
		}
	});

	it("never moves a visible row behind a bar except into a collapse forming that step", () => {
		for (let i = 1; i < passes.length; i += 1) {
			const before = passes[i - 1];
			const after = passes[i];
			if (before === undefined || after === undefined) continue;
			const renderedBefore = renderedIds(before.plan);
			const renderedAfter = renderedIds(after.plan);
			const newlyHidden = after.frameIds.filter(
				(id) => renderedBefore.has(id) && !renderedAfter.has(id),
			);
			const freshHere = new Set<string>();
			for (const [key, first] of firstCondensed) {
				if (first !== after.frame) continue;
				const turn = after.plan.turns.find((view) => view.key === key);
				for (const id of turn?.hiddenIds ?? []) freshHere.add(id);
			}
			const unexplained = newlyHidden.filter((id) => !freshHere.has(id));
			expect(
				unexplained,
				`f${before.frame}->f${after.frame}: rows hidden without a fresh collapse`,
			).toEqual([]);
		}
	});

	it("condenses active tail tools immediately into a live bar while rows slide, and freezes on settle", () => {
		// At f2 (`u13` active with 10 tools), `u13` has a live active bar (`segmentActive: true`).
		const f2Bar = passes[2]?.plan.items.find(
			(item) => item.kind === "bar" && item.turnKey === "u13",
		);
		expect(f2Bar).toMatchObject({
			kind: "bar",
			segmentActive: true,
			turnActive: true,
		});
		// At f15 (`a13` arrives after `u13` slid past the 80-row cap), the active tail
		// bar before `a13` settles cleanly (`segmentActive: false, turnActive: false`).
		const f15Bars =
			passes[15]?.plan.items.filter((item) => item.kind === "bar") ?? [];
		const tailBar = f15Bars[f15Bars.length - 1];
		expect(tailBar).toMatchObject({
			kind: "bar",
			segmentActive: false,
			turnActive: false,
		});
	});
});

/* --------------------------------------------------------------- the group */

describe("quietGroupsOf — the derivation", () => {
	it.each([
		{
			text: "background job 'reviewer's check' completed: No tests failed.",
			details: {},
		},
		{ text: "background job 'reviewer' failed: exit 1", details: {} },
		{
			text: "background job 'reviewer' failed: exit 1",
			details: { severity: "error" as const },
		},
	])(
		"keeps an incidental job result in the surrounding hub group: $text",
		({ text, details }) => {
			const hub = (id: string) =>
				row({
					id,
					kind: "subagent_message",
					details: { direction: "to_parent" },
				});
			const result = row({
				id: "result",
				kind: "notice",
				custom_type: "job_result",
				text,
				details,
			});
			const entries = [
				user("u"),
				hub("h1"),
				tool("t1"),
				result,
				tool("t2"),
				hub("h2"),
				tool("t3"),
				answer("a"),
			];
			for (const live of [true, false]) {
				const plan = condensePlan({
					entries: live ? entries.slice(0, -1) : entries,
					expanded: new Set(),
					latch: new Map(),
					live,
				});
				expect(quietGroupsOf(plan.items)).toEqual([
					expect.objectContaining({
						family: "mixed",
						count: 3,
						actions: 3,
						rowIds: ["h1", "t1", "result", "t2", "h2", "t3"],
					}),
				]);
			}
			const newInvocation = condensePlan({
				entries: entries.map((entry) =>
					entry === result ? { ...result, invocation_start: true } : entry,
				),
				expanded: new Set(),
				latch: new Map(),
				live: false,
			});
			expect(newInvocation.bars.map((bar) => bar.hiddenIds)).toEqual([
				["h1", "t1"],
				["result", "t2", "h2", "t3"],
			]);
			for (const boundary of [
				{ ...result, details: { severity: "warning" as const } },
				{
					...result,
					text: "background job 'Compile' completed: verification' failed: exit 3",
				},
				{
					...result,
					text: "background job 'Compile' failed: verification' completed: exit 0",
				},
				{ ...result, custom_type: "unrelated_notice" },
			]) {
				const plan = condensePlan({
					entries: entries.map((entry) =>
						entry.id === result.id ? boundary : entry,
					),
					expanded: new Set(),
					latch: new Map(),
					live: false,
				});
				expect(
					quietGroupsOf(plan.items).some((group) =>
						group.rowIds.includes(result.id),
					),
				).toBe(false);
				expect(plan.items).toContainEqual(
					expect.objectContaining({ id: result.id, kind: "entry" }),
				);
			}
		},
	);
	it("groups a capped result only when the relay owns its verdict", () => {
		const prefix = "background job 'Compile' completed: ";
		const text = `${`${prefix}${"verification ".repeat(33)}`.slice(0, 399)}…`;
		const legacy = row({
			id: "j1",
			kind: "notice",
			custom_type: "job_result",
			text,
		});
		const completed = row({
			id: "j2",
			kind: "notice",
			custom_type: "job_result",
			text: "background job 'lint' completed: no issues",
		});
		const plan = (first: TranscriptEntry) =>
			condensePlan({
				entries: [user("u"), first, completed],
				expanded: new Set(),
				latch: new Map(),
				live: false,
			});
		expect(quietGroupsOf(plan(legacy).items)).toEqual([]);
		expect(plan(legacy).items).toContainEqual(
			expect.objectContaining({ id: "j1", kind: "entry" }),
		);
		const held = {
			...legacy,
			details: {
				job_status: "completed",
				job_held: true,
				label: "Compile verification",
			},
		};
		expect(quietGroupsOf(plan(held).items)).toEqual([]);
		const media = {
			...legacy,
			details: {
				job_status: "failed",
				media_result: true,
				label: "Generate audio",
			},
		};
		expect(quietGroupsOf(plan(media).items)).toEqual([]);
		expect(plan(media).items).toContainEqual(
			expect.objectContaining({ id: "j1", kind: "entry" }),
		);
		for (const job_status of ["failed", "completed"]) {
			const trusted = {
				...legacy,
				details: { job_status, label: "Compile verification" },
			};
			expect(quietGroupsOf(plan(trusted).items)).toEqual([
				expect.objectContaining({
					family: "job",
					count: 2,
					actions: 0,
					rowIds: ["j1", "j2"],
				}),
			]);
		}
	});

	it("one proven hub bridges three real tools while an unknown launch remains a boundary", () => {
		const hub = row({
			id: "h",
			kind: "parent_message",
			text: "  full body\n\nsecond  ",
			details: { direction: "to_child", expects_reply: true, steer: true },
		});
		const entries = [tool("t1"), hub, tool("t2"), tool("t3")];
		const groups = quietGroupsOf(itemsOf(entries));
		expect(groups).toHaveLength(1);
		expect(groups[0]).toMatchObject({
			count: 1,
			actions: 3,
			hubCount: 1,
			replyRequested: 1,
			steered: 1,
			rowIds: ["t1", "h", "t2", "t3"],
		});
		expect(groupPhrases(groups[0]!)).toEqual([
			"Hub messages",
			"1",
			"3 actions",
			"1 reply requested",
			"1 steered",
		]);
		expect(quietGroupsOf(itemsOf(entries.slice(0, 3)))).toEqual([]);
		expect(quietGroupsOf(itemsOf([tool("a"), tool("b"), tool("c")]))).toEqual(
			[],
		);
		for (const kind of ["parent_message", "subagent_message"] as const) {
			const launch = row({
				id: "launch",
				kind,
				text: "any launch wording",
				details: {},
			});
			expect(
				quietGroupsOf(
					itemsOf([peer("p1"), peer("p2"), launch, peer("p3"), peer("p4")]),
				).map((group) => group.rowIds),
			).toEqual([
				["p1", "p2"],
				["p3", "p4"],
			]);
		}
	});

	it("folds consecutive receipts and counts only the work between them", () => {
		const items = itemsOf([
			peer("p1", "ingest-rail"),
			tool("t1", 3),
			quietTool("q1"),
			peer("p2", "hermes"),
			failedTool("t2"),
			quietTool("q2"),
		]);
		expect(quietGroupsOf(items)).toEqual([
			{
				key: "qg:p1",
				count: 2,
				senders: [
					{ label: "ingest-rail", count: 1 },
					{ label: "hermes", count: 1 },
				],
				actions: 2,
				failed: 1,
				open: true,
				rowIds: ["p1", "t1", "q1", "p2", "t2", "q2"],
			},
		]);
	});

	it("counts bridge rows as the work between receipts, like send", () => {
		const bridgeRow = row({
			id: "b1",
			kind: "tool",
			tool_name: "bridge",
			details: {
				bridge_row: { outcome: "inbox_only" },
			} as TranscriptEntry["details"],
		});
		const sendRow = row({ id: "s1", kind: "tool", tool_name: "send" });
		const [group] = quietGroupsOf(
			itemsOf([peer("p1", "a"), bridgeRow, sendRow, peer("p2", "b")]),
		);
		expect(group?.rowIds).toEqual(["p1", "b1", "s1", "p2"]);
		expect(group?.actions).toBe(2);
		expect(group?.failed).toBe(0);
	});

	it("one receipt is not a group", () => {
		expect(
			quietGroupsOf(itemsOf([peer("p1"), tool("t1"), quietTool("q1")])),
		).toEqual([]);
	});

	it("ends a run at a steer, a notice or a compaction statement", () => {
		const split = (middle: TranscriptEntry) =>
			quietGroupsOf(
				itemsOf([peer("p1"), peer("p2"), middle, peer("p3"), peer("p4")]),
			).map((group) => group.key);
		expect(
			split(row({ id: "s1", kind: "steer", text: "also the ledger" })),
		).toEqual(["qg:p1", "qg:p3"]);
		expect(split(notice("n1", "Interrupted"))).toEqual(["qg:p1", "qg:p3"]);
		expect(
			split(row({ id: "c1", kind: "compaction", text: "Context compacted" })),
		).toEqual(["qg:p1", "qg:p3"]);
		// Visible assistant text splits; a textless assistant row sits inside.
		expect(split(answer("a1", "on it"))).toEqual(["qg:p1", "qg:p3"]);
		const inside = quietGroupsOf(
			itemsOf([
				peer("p1"),
				row({ id: "a1", kind: "assistant", text: "" }),
				peer("p2"),
			]),
		);
		expect(inside).toHaveLength(1);
		expect(inside[0]?.rowIds).toEqual(["p1", "a1", "p2"]);
	});

	it("summarizes the top two senders, then one `N more` entry", () => {
		const groups = quietGroupsOf(
			itemsOf([
				peer("p1", "alpha"),
				peer("p2", "alpha"),
				peer("p3", "alpha"),
				peer("p4", "beta"),
				peer("p5", "beta"),
				peer("p6", "gamma"),
				peer("p7", "delta"),
			]),
		);
		expect(groups[0]?.senders).toEqual([
			{ label: "alpha", count: 3 },
			{ label: "beta", count: 2 },
			{ label: "2 more", count: 2 },
		]);
	});

	it("refuses a span that is not the whole group", () => {
		const items = itemsOf([
			peer("p1"),
			tool("t1"),
			quietTool("q1"),
			peer("p2"),
		]);
		expect(quietGroupOfSpan(items, { from: 0, to: 3 })).not.toBeNull();
		// A sub-span of a wider stretch, and a slice through one, both refuse:
		// a bar states a whole group, never a fragment of one.
		expect(quietGroupOfSpan(items, { from: 1, to: 2 })).toBeNull();
		expect(quietGroupOfSpan(items, { from: 0, to: 1 })).toBeNull();
	});

	it("keeps an unknown row kind as a boundary, never a hideable passenger", () => {
		// The wire's kind union is open; a row this build does not know must
		// not vanish inside a bar that cannot mention it.
		const groups = quietGroupsOf(
			itemsOf([
				peer("p1"),
				row({ id: "x1", kind: "future_kind", text: "?" }),
				peer("p2"),
			]),
		);
		expect(groups).toEqual([]);
	});
});

describe("groupPlan — the fold the list renders", () => {
	it("folds in the ACTIVE turn — the one turn condensing may never touch", () => {
		const entries = [user("u1"), peer("p1"), peer("p2"), tool("t1")];
		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(plan.turns[0]?.condensed).toBe(false);
		const grouped = groupPlan({
			items: plan.items,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"quiet-group-qg:p1",
		]);
		// The whole stretch is what the bar stands for: the receipts AND the
		// tool row they sit beside.
		expect(grouped.groups[0]).toMatchObject({
			key: "qg:p1",
			hiddenIds: ["p1", "p2", "t1"],
		});
	});

	it("leaves the rows behind a turn's bar to the turn, and folds what stays visible", () => {
		const entries = [
			user("u1"),
			tool("t1"),
			answer("a1"),
			user("u2"),
			peer("p1"),
			peer("p2"),
		];
		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(plan.turns[0]?.condensed).toBe(true);
		const grouped = groupPlan({
			items: plan.items,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(grouped.groups.map((group) => group.key)).toEqual(["qg:p1"]);
		expect(grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"turn-bar-u1",
			"a1",
			"u2",
			"quiet-group-qg:p1",
		]);
	});

	it("puts the member rows back when the reader opens the group", () => {
		const entries = [user("u1"), peer("p1"), peer("p2")];
		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
		});
		const grouped = groupPlan({
			items: plan.items,
			expanded: new Set(["qg:p1"]),
			latch: new Map(),
		});
		expect(grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"quiet-group-qg:p1",
			"p1",
			"p2",
		]);
	});

	it("keeps consecutive pure peer receipts in ONE quiet group directly without a second turn bar", () => {
		const entries = [
			user("u1"),
			peer("p1"),
			peer("p2"),
			answer("a1"),
			user("u2"),
			tool("t1"),
		];
		const plan = condensePlan({
			entries,
			expanded: new Set(["u1"]),
			latch: new Map(),
		});
		const grouped = groupPlan({
			items: plan.items,
			expanded: new Set(["u1"]),
			latch: new Map(),
		});
		expect(grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"quiet-group-qg:p1",
			"a1",
			"u2",
			"turn-bar-u2",
		]);
	});
});

/* The operator's own child row (`docs/SUBAGENT_COMPOSER.md` §3.2): the child
 * journals an admitted `child_input` as `parent_message {actor: "operator"}`,
 * the row the pending "You" echo withdraws in favour of. Agent review round 3,
 * M5: once condensing ran from tool #1 in LIVE turns (#416), that row met
 * `isHubReceipt` and folded into the active "Working…" bar — the reader saw
 * their message appear, then vanish. It is the same human's words as a
 * `user`/`steer` row on the parent and is pinned to the same visibility. */
describe("the operator's own child row stays visible, like a steer on the parent", () => {
	const operatorRow = (id: string) =>
		row({
			id,
			kind: "parent_message",
			text: "please also check the retries",
			details: {
				actor: "operator",
				direction: "to_child",
				steer: true,
				surface: "mobile",
			},
		});

	/** The parent's own hub row to the child, the one #416 rolls up on purpose. */
	const parentHubRow = (id: string) =>
		row({
			id,
			kind: "parent_message",
			text: "Focus on the envelope",
			details: {
				actor: "parent",
				direction: "to_child",
				steer: true,
				label: "manager",
			},
		});

	/** The ids the list renders plus everything any bar hides — the whole
	 *  `TranscriptList` path (`condensePlan` then `groupPlan`). */
	const rendered = (entries: readonly TranscriptEntry[]) => {
		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
		});
		const grouped = groupPlan({
			items: plan.items,
			expanded: new Set(),
			latch: new Map(),
		});
		return {
			ids: grouped.items.map((item) => item.id),
			hidden: [
				...plan.turns.flatMap((turn) => turn.hiddenIds),
				...grouped.groups.flatMap((group) => group.hiddenIds),
			],
		};
	};

	it("LIVE: between two tools, the row splits the bar and is never hidden", () => {
		const view = rendered([
			user("u0"),
			tool("t1"),
			operatorRow("op1"),
			tool("t2"),
			answer("a1"),
		]);
		expect(view.ids).toContain("op1");
		expect(view.hidden).not.toContain("op1");
		// Same shape as the parent's `steer` row in the same slot.
		expect(view.ids).toEqual([
			"u0",
			"turn-bar-u0",
			"op1",
			"fold-bar-fold:t2",
			"a1",
		]);
		expect(view.hidden).toEqual(["t1", "t2"]);
	});

	it("LIVE: the message that just landed while the child still works stays on screen", () => {
		const view = rendered([
			user("u0"),
			tool("t1"),
			tool("t2"),
			operatorRow("op1"),
		]);
		expect(view.ids).toEqual(["u0", "turn-bar-u0", "op1"]);
		expect(view.hidden).toEqual(["t1", "t2"]);
	});

	it("LIVE: after an interim answer, the row stays ahead of the next bar", () => {
		const view = rendered([
			user("u0"),
			answer("a0"),
			operatorRow("op1"),
			tool("t1"),
			answer("a1"),
		]);
		expect(view.ids).toEqual(["u0", "a0", "op1", "turn-bar-u0", "a1"]);
		expect(view.hidden).toEqual(["t1"]);
	});

	it("SETTLED: the closed turn keeps the row out of its bar too", () => {
		const view = rendered([
			user("u0"),
			tool("t1"),
			operatorRow("op1"),
			tool("t2"),
			answer("a1"),
			user("u2"),
		]);
		expect(view.ids).toEqual([
			"u0",
			"turn-bar-u0",
			"op1",
			"fold-bar-fold:t2",
			"a1",
			"u2",
		]);
		expect(view.hidden).toEqual(["t1", "t2"]);
	});

	it("the PARENT's hub row in the same slot still rolls up (#416), live and settled", () => {
		const live = rendered([
			user("u0"),
			tool("t1"),
			parentHubRow("h1"),
			tool("t2"),
			answer("a1"),
		]);
		expect(live.ids).toEqual(["u0", "turn-bar-u0", "a1"]);
		expect(live.hidden).toEqual(["t1", "h1", "t2"]);
		const settled = rendered([
			user("u0"),
			tool("t1"),
			parentHubRow("h1"),
			tool("t2"),
			answer("a1"),
			user("u2"),
		]);
		expect(settled.ids).toEqual(["u0", "turn-bar-u0", "a1", "u2"]);
		expect(settled.hidden).toEqual(["t1", "h1", "t2"]);
	});
});

describe("the group latch — facts freeze at the close", () => {
	it("derives twice identically, latch included", () => {
		const items = itemsOf([
			user("u1"),
			peer("p1"),
			peer("p2"),
			answer("a1"),
			user("u2"),
		]);
		const first = groupPlan({ items, expanded: new Set(), latch: new Map() });
		const second = groupPlan({
			items,
			expanded: new Set(),
			latch: first.latch,
		});
		expect(second.items).toEqual(first.items);
		expect(second.groups).toEqual(first.groups);
		expect([...second.latch]).toEqual([...first.latch]);
	});

	it("grows the open tail group in place — same bar, count up, expansion kept", () => {
		const frame = (count: number) =>
			itemsOf([
				user("u1"),
				...Array.from({ length: count }, (_, index) => peer(`p${index + 1}`)),
			]);
		const one = groupPlan({
			items: frame(1),
			expanded: new Set(),
			latch: new Map(),
		});
		expect(one.groups).toEqual([]);
		const two = groupPlan({
			items: frame(2),
			expanded: new Set(),
			latch: one.latch,
		});
		const barId = two.groups[0]?.itemIds[0];
		expect(barId).toBe("quiet-group-qg:p1");
		expect(two.groups[0]?.group.count).toBe(2);
		const three = groupPlan({
			items: frame(3),
			expanded: new Set(["qg:p1"]),
			latch: two.latch,
		});
		// The bar element and its key do not move, the count updates in place,
		// and the reader's expansion survives the append — the same frame the
		// members grow in.
		expect(three.groups[0]?.itemIds[0]).toBe(barId);
		expect(three.groups[0]?.group.count).toBe(3);
		expect(three.groups[0]?.itemIds).toEqual([barId, "p1", "p2", "p3"]);
		// A group that has never closed is never latched.
		expect(three.latch.size).toBe(0);
	});

	it("freezes a closed group's facts — a later frame cannot move them", () => {
		const closed = itemsOf([peer("p1"), tool("t1"), peer("p2"), answer("a1")]);
		const first = groupPlan({
			items: closed,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(first.groups[0]?.group.failed).toBe(0);
		// The transport-cap class: a row inside the group comes back changed.
		const regressed = closed.map((item) =>
			item.kind === "entry" && item.id === "t1" && item.entry.kind === "tool"
				? itemOf({ ...item.entry, tool_state: "failed" })
				: item,
		);
		const after = groupPlan({
			items: regressed,
			expanded: new Set(),
			latch: first.latch,
		});
		expect(after.groups[0]?.group.failed).toBe(0);
		// Without the latch the same frame WOULD count the failure — the proof
		// the freeze is load-bearing.
		const unlatch = groupPlan({
			items: regressed,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(unlatch.groups[0]?.group.failed).toBe(1);
	});

	it("refreshes a latched group's sender and intent facts from a corrected same-ID receipt (U1)", () => {
		const first = groupPlan({
			items: itemsOf([
				peer("p1", "worker name"),
				row({
					id: "h1",
					kind: "parent_message",
					text: "Focus",
					details: {
						direction: "to_child",
						label: "worker name",
						expects_reply: true,
					},
				}),
				tool("t1"),
				answer("a1"),
			]),
			expanded: new Set(),
			latch: new Map(),
		});
		expect(first.groups[0]?.group).toMatchObject({
			replyRequested: 1,
			senders: [{ label: "worker name", count: 2 }],
		});

		// The "Check again" refetch: the SAME id carries corrected facts, and
		// a tool inside regresses at the same time — the arithmetic must not move.
		const correctedHub = row({
			id: "h1",
			kind: "parent_message",
			text: "Focus",
			details: {
				direction: "to_child",
				label: "QA corrected",
				expects_reply: false,
				steer: true,
			},
		});
		const after = groupPlan({
			items: itemsOf([
				peer("p1", "worker name"),
				correctedHub,
				failedTool("t1"),
				answer("a1"),
			]),
			expanded: new Set(["qg:p1"]),
			latch: first.latch,
		});
		expect(after.groups[0]?.key).toBe("qg:p1");
		expect(after.groups[0]?.group.replyRequested).toBeUndefined();
		expect(after.groups[0]?.group.steered).toBe(1);
		expect(after.groups[0]?.group.senders).toEqual([
			{ label: "worker name", count: 1 },
			{ label: "QA corrected", count: 1 },
		]);
		// Membership, order and the open disclosure stay put; the frozen
		// arithmetic does too.
		expect(after.groups[0]?.hiddenIds).toEqual(["p1", "h1", "t1"]);
		expect(after.groups[0]?.itemIds).toEqual([
			"quiet-group-qg:p1",
			"p1",
			"h1",
			"t1",
		]);
		expect(after.groups[0]?.group.failed).toBe(0);
		// A nonzero action count is always stated (the relay's
		// `quietGroupClauseFacts`), never gated behind a threshold.
		expect(groupPhrases(after.groups[0]!.group)).toEqual([
			"Incoming messages",
			"2",
			"1 action",
			"1 steered",
		]);

		// The RETURNED latch is the next frame's authority: it carries the
		// refreshed descriptors, not the ones this pass was fed (review round
		// 4, U1 — the reviewer's "returned second.latch still stale" root).
		expect(after.latch.get("qg:p1")).toMatchObject({
			senders: [
				{ label: "worker name", count: 1 },
				{ label: "QA corrected", count: 1 },
			],
			steered: 1,
		});
		expect(after.latch.get("qg:p1")?.replyRequested).toBeUndefined();

		// A slid frame (one member missing) keeps the LATEST validated facts
		// wholesale, inherited from the RETURNED latch — not the first frame's
		// stale copy (using first.latch here resurrected the old sender, which
		// is exactly what QA Q-native-R4-1 reproduced).
		const slid = groupPlan({
			items: itemsOf([correctedHub, tool("t1"), answer("a1")]),
			expanded: new Set(),
			latch: after.latch,
		});
		expect(slid.groups[0]?.group.senders).toEqual([
			{ label: "worker name", count: 1 },
			{ label: "QA corrected", count: 1 },
		]);
		expect(slid.groups[0]?.group.replyRequested).toBeUndefined();
		expect(slid.groups[0]?.group.steered).toBe(1);
		expect(slid.groups[0]?.group.failed).toBe(0);
		expect(slid.latch.get("qg:p1")?.senders).toEqual([
			{ label: "worker name", count: 1 },
			{ label: "QA corrected", count: 1 },
		]);

		// A later FULL reload re-derives from live rows again and stays fresh.
		const reload = groupPlan({
			items: itemsOf([
				peer("p1", "worker name"),
				correctedHub,
				failedTool("t1"),
				answer("a1"),
			]),
			expanded: new Set(),
			latch: slid.latch,
		});
		expect(reload.groups[0]?.group.steered).toBe(1);
		expect(reload.groups[0]?.group.replyRequested).toBeUndefined();
		expect(reload.groups[0]?.group.failed).toBe(0);
	});

	it("keeps a closed group's identity when the window slides its head away", () => {
		const full = itemsOf([peer("p1"), peer("p2"), answer("a1")]);
		const first = groupPlan({
			items: full,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(first.groups[0]?.key).toBe("qg:p1");
		const slid = groupPlan({
			items: itemsOf([peer("p2"), answer("a1")]),
			expanded: new Set(),
			latch: first.latch,
		});
		// Same bar, frozen facts: the surviving member answers with the latch's
		// key, not a new group minted around a fragment.
		expect(slid.groups[0]?.key).toBe("qg:p1");
		expect(slid.groups[0]?.group.count).toBe(2);
		expect(slid.groups[0]?.hiddenIds).toEqual(["p1", "p2"]);
		expect(slid.items.map((item) => item.id)).toEqual([
			"quiet-group-qg:p1",
			"a1",
		]);
	});
});

describe("the group bar's copy", () => {
	it("states the fold and its count, and names the senders", () => {
		expect(groupPhrases(groupOf({ count: 12 }))).toEqual([
			"Peer messages",
			"12",
		]);
		const withSenders = groupOf({
			count: 12,
			senders: [
				{ label: "alpha", count: 3 },
				{ label: "2 more", count: 2 },
			],
		});
		expect(groupAccessibleName(withSenders)).toBe(
			"Peer messages: 12, from alpha, 2 more",
		);
		expect(groupAccessibleName(groupOf({ count: 2 }))).toBe("Peer messages: 2");
	});
});

/* ----------------------------------------------- the shared parity fixture */

/**
 * THE SHARED QUIET-GROUP PARITY FIXTURE, case by case
 * (`fixtures/quiet-groups.parity.json`, copied from local-operator-ui's S2
 * branch; the file's own header is the contract).
 *
 * WHAT IS COMPARED. Every case's rows are mapped onto this wire's entries and
 * driven through the same entry points the UI's suite drives: `quietGroupOfSpan`
 * for the span cases, `quietGroupsOf` for the rest. The expected value is the
 * fixture's own, mapped onto this client's spelling in exactly TWO ways, both
 * forced by the wire, never by convenience:
 *
 *   1. NO TIMES. The mobile wire carries no timestamps on this route, so the
 *      native group has no time fields and the comparison drops the fixture's
 *      `firstTs`/`lastTs`.
 *   2. THE NATIVE IDENTITY LADDER'S SPELLING. The fixture spells a named
 *      sender with the UI's quoting (`"alpha"`); this app's ladder — the
 *      same label the receipt row itself prints — spells it unquoted. The
 *      mapping strips the UI's quotes; "another session" (and `N more`) pass
 *      through untouched.
 *
 * WHAT IS NAMED, NOT SKIPPED. Cases whose EXPECTED group needs a delivery
 * kind the native quiet-group planner does not group (monitor prompts) are
 * pinned as a wire-boundary outcome instead of silently skipping the case.
 */
interface ParityRow {
	kind: string;
	id: string;
	ts?: number;
	text?: string;
	body?: string;
	sender?: { conversationName?: string };
	customType?: string;
	level?: string;
	toolName?: string;
	phase?: string;
	isError?: boolean;
	complete?: boolean;
	durationS?: number;
}

interface ParityGroup {
	key: string;
	family: string;
	count: number;
	firstTs: number | null;
	lastTs: number | null;
	senders: { label: string; count: number }[];
	actions: number;
	failed: number;
	open: boolean;
	rowIds: string[];
}

interface ParityCase {
	name: string;
	span?: [number, number];
	spanHeadLoaded?: boolean;
	open?: boolean;
	rows: ParityRow[];
	expected: ParityGroup[] | ParityGroup | null;
}

const PARITY = JSON.parse(
	readFileSync(
		new URL("../../../fixtures/quiet-groups.parity.json", import.meta.url),
		"utf8",
	),
) as { cases: ParityCase[] };

/** One fixture row, mapped onto this wire's entry shape — only the fields the
 *  group derivation reads. */
const parityEntry = (fixtureRow: ParityRow): TranscriptEntry => {
	switch (fixtureRow.kind) {
		case "user":
			return user(fixtureRow.id, fixtureRow.text ?? "hi");
		case "peer":
			return peer(fixtureRow.id, fixtureRow.sender?.conversationName);
		case "tool":
			return row({
				id: fixtureRow.id,
				kind: "tool",
				tool_name: fixtureRow.toolName ?? "bash",
				tool_state: fixtureRow.isError === true ? "failed" : "done",
				elapsed_s: fixtureRow.durationS ?? 0,
			});
		case "assistant":
			return answer(fixtureRow.id, fixtureRow.text ?? "text");
		case "notice":
			return notice(fixtureRow.id, fixtureRow.text ?? "notice");
		case "compaction":
			return row({
				id: fixtureRow.id,
				kind: "compaction",
				text: fixtureRow.text ?? "Context compacted",
			});
		case "wake":
			// A wake is a notice LINE on this wire, not a receipt kind — the
			// boundary cases below pin that difference.
			return row({
				id: fixtureRow.id,
				kind: "notice",
				text: fixtureRow.text ?? "wake",
				details: { notice_kind: "wake" },
			});
		case "custom":
			return row({
				id: fixtureRow.id,
				kind: "notice",
				custom_type: fixtureRow.customType,
				text: fixtureRow.text ?? "",
			});
		default:
			throw new Error(`unhandled parity row kind: ${fixtureRow.kind}`);
	}
};

/** The native ladder prints an identified sender unquoted; the fixture carries
 *  the UI's `"name"` quoting. */
const unquoted = (label: string): string =>
	label.startsWith('"') && label.endsWith('"') ? label.slice(1, -1) : label;

/** The fixture's expected, mapped onto this client's spelling (see the block
 *  comment): times dropped, the UI's sender quoting stripped. */
const parityExpected = (group: ParityGroup) => {
	// Pure monitor runs still belong in the boundary map.
	expect(["peer", "wake", "job", "mixed"], `${group.key}: family`).toContain(
		group.family,
	);
	return {
		key: group.key,
		count: group.count,
		// This client only stamps `family` off the peer default.
		...(group.family !== "peer" ? { family: group.family } : {}),
		senders: group.senders.map((sender) => ({
			label: unquoted(sender.label),
			count: sender.count,
		})),
		actions: group.actions,
		failed: group.failed,
		open: group.open,
		rowIds: group.rowIds,
	};
};

/** Case indexes whose expected fold needs a delivery kind this client does
 *  not group as a quiet receipt. */
const WIRE_BOUNDARY: ReadonlyMap<number, string> = new Map([
	[
		11,
		"monitor-only run: a monitor prompt is a `notice` here, not a receipt kind",
	],
]);

describe("the quiet-group derivation matches the shared parity fixture, case by case", () => {
	it("carries every case with rows and an expectation", () => {
		expect(PARITY.cases.length).toBe(13);
		for (const entry of PARITY.cases) {
			expect(entry.rows.length).toBeGreaterThan(0);
		}
	});

	for (const [index, entry] of PARITY.cases.entries()) {
		const boundary = WIRE_BOUNDARY.get(index);
		it(`case ${index + 1}: ${entry.name}`, () => {
			const items = entry.rows.map((fixtureRow) =>
				itemOf(parityEntry(fixtureRow)),
			);
			const actual =
				entry.span === undefined
					? quietGroupsOf(items)
					: quietGroupOfSpan(
							items,
							{ from: entry.span[0], to: entry.span[1] },
							{ open: entry.open },
						);
			if (boundary !== undefined) {
				// The fixture expects a fold here; this client cannot make it from
				// its own definition — pin the boundary rather than pretend.
				expect(entry.expected, boundary).not.toEqual([]);
				expect(actual, boundary).toEqual([]);
				return;
			}
			if (entry.expected === null) {
				expect(actual).toBeNull();
				return;
			}
			const expected = Array.isArray(entry.expected)
				? entry.expected.map(parityExpected)
				: parityExpected(entry.expected);
			expect(actual).toEqual(expected);
		});
	}
});

describe("typed incoming Bridge receipt grouping", () => {
	it("groups metadata-only receipts with actions, never generic notices or user/final boundaries", () => {
		const bridge = (id: string) =>
			row({
				id,
				kind: "notice",
				text: "Metadata card, not admitted body",
				custom_type: "team_bridge_message",
				details: {
					bridge_receipt: {
						v: 1,
						sender: { name: "Example member", kind: "human" },
						conversation: { kind: "dm" },
						attachment_count: 1,
					},
				},
			});
		const items: TranscriptItem[] = [
			bridge("bridge-1"),
			tool("history"),
			bridge("bridge-2"),
			tool("post"),
			tool("send"),
		].map((entry) => ({ kind: "entry", id: entry.id, entry }));
		const grouped = quietGroupsOf(items);
		expect(grouped).toHaveLength(1);
		expect(grouped[0]?.count).toBe(2);
		expect(grouped[0]?.actions).toBe(3);
		for (const boundary of [
			user("operator"),
			answer("final"),
			notice("generic", "team_bridge_message"),
		]) {
			const split: TranscriptItem[] = [
				bridge("before"),
				boundary,
				bridge("after"),
			].map((entry) => ({ kind: "entry", id: entry.id, entry }));
			expect(quietGroupsOf(split)).toHaveLength(0);
		}
	});
});

it("keeps admitted Bridge history screenshots outside incoming receipt groups", () => {
	const receipt = (id: string) =>
		row({
			id,
			kind: "notice",
			custom_type: "team_bridge_message",
			text: "Metadata only",
			details: { bridge_receipt: { v: 1, attachment_count: 1 } },
		});
	const material = row({
		id: "history-image",
		kind: "tool",
		tool_name: "bridge",
		images: [{ index: 0, mime_type: "image/png" }],
	});
	const items: TranscriptItem[] = [
		receipt("before-image"),
		material,
		receipt("after-image"),
	].map((entry) => ({ kind: "entry", id: entry.id, entry }));
	expect(quietGroupsOf(items)).toHaveLength(0);
});

it("accepts the actual live Bridge projection notice and drops only malformed optional display metadata", async () => {
	const { transcriptEntrySchema } = await import("@/contracts/schemas");
	const raw = {
		...row({ id: "projection-bridge", kind: "notice", text: "Metadata only" }),
		custom_type: "team_bridge_message",
		details: {
			notice_kind: "cross_session_boundary",
			custom_kind: "team_bridge_message",
			bridge_receipt: {
				v: 1,
				sender: { name: "Example member", kind: "human" },
				conversation: { kind: "dm" },
				attachment_count: 1,
			},
		},
	};
	const parsed = transcriptEntrySchema.safeParse(raw);
	expect(parsed.success).toBe(true);
	if (parsed.success)
		expect(parsed.data.details.bridge_receipt?.sender?.kind).toBe("human");
	const malformed = transcriptEntrySchema.safeParse({
		...raw,
		details: {
			...raw.details,
			bridge_receipt: { ...raw.details.bridge_receipt, body: "Never admitted" },
		},
	});
	expect(malformed.success).toBe(true);
	if (malformed.success)
		expect(malformed.data.details.bridge_receipt).toBeUndefined();
});

describe("wake invocation-boundary splitting and intent/timer isolation", () => {
	const wake = (id: string, over: Partial<TranscriptEntry> = {}) =>
		row({
			id,
			kind: "notice",
			custom_type: "wake_prompt",
			text: `wake ${id}`,
			details: { notice_kind: "wake" },
			...over,
		});

	const intentTool = (
		id: string,
		over: Partial<TranscriptEntry> = {},
	): TranscriptEntry =>
		row({
			id,
			kind: "tool",
			tool_call_id: `call-${id}`,
			tool_name: "bash",
			tool_state: "done",
			elapsed_s: 1,
			...over,
		});

	const runList = (
		entries: readonly TranscriptEntry[],
		options: {
			live: boolean;
			expanded?: ReadonlySet<string>;
			latch?: ReadonlyMap<string, LatchedTurn>;
			groupLatch?: ReadonlyMap<string, QuietGroup>;
		},
	) => {
		const expanded = options.expanded ?? new Set<string>();
		const plan = condensePlan({
			entries,
			expanded,
			latch: options.latch ?? new Map(),
			live: options.live,
		});
		const grouped = groupPlan({
			items: plan.items,
			expanded,
			latch: options.groupLatch ?? new Map(),
		});
		return { plan, grouped };
	};

	const barsOf = (items: readonly TranscriptItem[]) =>
		items.filter(
			(item): item is Extract<TranscriptItem, { kind: "bar" }> =>
				item.kind === "bar",
		);

	const expectBar = (
		bars: readonly Extract<TranscriptItem, { kind: "bar" }>[],
		index: number,
	): Extract<TranscriptItem, { kind: "bar" }> => {
		const bar = bars[index];
		expect(bar).toBeDefined();
		if (bar === undefined) {
			throw new Error(`Expected bar at index ${index}`);
		}
		return bar;
	};

	it("splits an active new wake from a prior settled wake and isolates intent, duration, and timer anchor", () => {
		const tWake1 = 1_000_000;
		const tWake2 = tWake1 + 4 * 60 * 60 * 1000; // 4 hours later

		// Frame 1: earlier wake running 4 hours ago anchors its own bar.
		const wake1Live = runList(
			[
				user("u1"),
				answer("a1", "Scheduled"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", {
					tool_state: "running",
					elapsed_s: 3,
					intent: "Old check",
				}),
			],
			{ live: true },
		);
		const anchorsAtWake1 = syncSegmentStartAnchors(
			new Map(),
			wake1Live.grouped.items,
			tWake1,
		);
		expect(barsOf(wake1Live.grouped.items)).toHaveLength(1);
		const wake1BarKey = expectBar(barsOf(wake1Live.grouped.items), 0).turnKey;
		expect(anchorsAtWake1.get(wake1BarKey)).toBe(tWake1 - 3_000);

		// Frame 2: 4 hours later, wake 1 is settled (20s) and wake 2 is running (2s).
		const entriesWake2 = [
			user("u1"),
			answer("a1", "Scheduled"),
			wake("w1", { invocation_start: true }),
			intentTool("t1", {
				tool_state: "done",
				elapsed_s: 20,
				intent: "Old check",
			}),
			wake("w2", { invocation_start: true }),
			intentTool("t2", {
				tool_state: "running",
				elapsed_s: 2,
				intent: "New check",
			}),
		];
		const wake2Live = runList(entriesWake2, {
			live: true,
			latch: wake1Live.plan.latch,
		});
		const bars = barsOf(wake2Live.grouped.items);
		expect(bars).toHaveLength(2);

		const priorBar = expectBar(bars, 0);
		const activeBar = expectBar(bars, 1);
		expect(priorBar.segmentActive).toBe(false);
		expect(priorBar.turnActive).toBe(false);
		expect(priorBar.facts.durationS).toBe(20);
		expect(priorBar.facts.intents).toEqual(["Old check"]);
		expect(
			buildToolGroupHeader({
				segmentActive: priorBar.segmentActive,
				turnActive: priorBar.turnActive,
				intents: priorBar.facts.intents,
				steps: priorBar.facts.steps,
				durationS: priorBar.facts.durationS,
			}),
		).toMatchObject({
			label: "Worked for 20s",
			kind: "settled-summary",
			showShimmer: false,
			allowLiveElapsed: false,
		});

		expect(activeBar.segmentActive).toBe(true);
		expect(activeBar.turnActive).toBe(true);
		expect(activeBar.facts.initialElapsedS).toBe(2);
		expect(activeBar.facts.intents).toEqual(["New check"]);
		expect(activeBar.turnKey).not.toBe(priorBar.turnKey);
		expect(activeBar.turnKey).toBe("fold:call:call-t2");
		expect(
			buildToolGroupHeader({
				segmentActive: activeBar.segmentActive,
				turnActive: activeBar.turnActive,
				intents: activeBar.facts.intents,
				activeTool: activeBar.facts.activeTool,
				steps: activeBar.facts.steps,
				durationS: activeBar.facts.durationS,
			}),
		).toMatchObject({
			label: "New check",
			kind: "active-intent",
			showShimmer: true,
			allowLiveElapsed: true,
		});

		// Even if the client never saw an intermediate `!live` frame between wakes
		// (e.g. backgrounded for 4 hours), the old wake's anchor drops and wake 2
		// starts at `now - 2s`, NEVER `now - 22s` or 4 hours ago.
		const anchorsAtWake2 = syncSegmentStartAnchors(
			anchorsAtWake1,
			wake2Live.grouped.items,
			tWake2,
		);
		expect(anchorsAtWake2.has(wake1BarKey)).toBe(false);
		expect(anchorsAtWake2.get(activeBar.turnKey)).toBe(tWake2 - 2_000);
	});

	it("keeps consecutive settled quiet wakes merged in ONE QuietGroupBar (preserves quiet-groups parity)", () => {
		const { grouped } = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", { elapsed_s: 20, intent: "First quiet check" }),
				wake("w2", { invocation_start: true }),
				intentTool("t2", { elapsed_s: 15, intent: "Second quiet check" }),
			],
			{ live: false },
		);
		expect(barsOf(grouped.items)).toEqual([]);
		expect(grouped.groups).toHaveLength(1);
		expect(grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			family: "wake",
			count: 2,
			actions: 2,
		});
		expect(grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"quiet-group-qg:w1",
		]);

		// Also with explicit settled `no_reply` rows on mixed-build wires.
		const withNoReply = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", { elapsed_s: 20 }),
				quietTool("q1"),
				wake("w2", { invocation_start: true }),
				intentTool("t2", { elapsed_s: 15 }),
				quietTool("q2"),
			],
			{ live: false },
		);
		expect(barsOf(withNoReply.grouped.items)).toEqual([]);
		expect(withNoReply.grouped.groups).toHaveLength(1);
		expect(withNoReply.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 2,
			actions: 2,
		});
	});

	it("keeps two settled quiet wakes in ONE QuietGroupBar while isolating an active third wake on its own non-primary key", () => {
		const tWake3 = 2_000_000;
		const tWake4 = tWake3 + 4 * 60 * 60 * 1000;

		const wake3 = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", { elapsed_s: 20, intent: "Wake 1" }),
				wake("w2", { invocation_start: true }),
				intentTool("t2", { elapsed_s: 15, intent: "Wake 2" }),
				wake("w3", { invocation_start: true }),
				intentTool("t3", {
					tool_state: "running",
					elapsed_s: 2,
					intent: "Wake 3",
				}),
			],
			{ live: true },
		);
		expect(wake3.grouped.groups).toHaveLength(1);
		expect(wake3.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 2,
			actions: 2,
			rowIds: ["w1", "t1", "w2", "t2"],
		});
		const bars3 = barsOf(wake3.grouped.items);
		expect(bars3).toHaveLength(1);
		// Must NOT steal `turn.key` ("u1") even though prefix emitted zero TurnBars.
		expect(bars3[0]?.turnKey).toBe("fold:call:call-t3");
		expect(bars3[0]?.segmentActive).toBe(true);
		expect(bars3[0]?.facts.initialElapsedS).toBe(2);
		expect(bars3[0]?.facts.intents).toEqual(["Wake 3"]);

		const anchors3 = syncSegmentStartAnchors(
			new Map(),
			wake3.grouped.items,
			tWake3,
		);
		expect(anchors3.get("fold:call:call-t3")).toBe(tWake3 - 2_000);

		// Wake 4 arriving 4 hours later without a `!live` frame gets its own key
		// and fresh anchor, never colliding with Wake 3 or `u1`.
		const wake4 = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", { elapsed_s: 20, intent: "Wake 1" }),
				wake("w2", { invocation_start: true }),
				intentTool("t2", { elapsed_s: 15, intent: "Wake 2" }),
				wake("w3", { invocation_start: true }),
				intentTool("t3", { elapsed_s: 10, intent: "Wake 3" }),
				wake("w4", { invocation_start: true }),
				intentTool("t4", {
					tool_state: "running",
					elapsed_s: 1,
					intent: "Wake 4",
				}),
			],
			{
				live: true,
				latch: wake3.plan.latch,
				groupLatch: wake3.grouped.latch,
			},
		);
		expect(wake3.grouped.groups[0]?.group.open).toBe(true);
		expect(wake3.grouped.latch.has("qg:w1")).toBe(false);
		expect(wake4.grouped.groups).toHaveLength(1);
		expect(wake4.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 3,
			actions: 3,
			open: true,
		});
		const bars4 = barsOf(wake4.grouped.items);
		expect(bars4).toHaveLength(1);
		expect(bars4[0]?.turnKey).toBe("fold:call:call-t4");
		const anchors4 = syncSegmentStartAnchors(
			anchors3,
			wake4.grouped.items,
			tWake4,
		);
		expect(anchors4.has("fold:call:call-t3")).toBe(false);
		expect(anchors4.get("fold:call:call-t4")).toBe(tWake4 - 1_000);
	});

	it("splits hidden wakes cleanly when no wake notice row is emitted", () => {
		const { grouped } = runList(
			[
				user("u1"),
				answer("a1", "Armed"),
				intentTool("t1", {
					tool_state: "done",
					elapsed_s: 20,
					intent: "Old hidden check",
				}),
				intentTool("t2", {
					invocation_start: true,
					tool_state: "running",
					elapsed_s: 3,
					intent: "New hidden check",
				}),
			],
			{ live: true },
		);
		const bars = barsOf(grouped.items);
		expect(bars).toHaveLength(2);
		expect(bars[0]).toMatchObject({
			segmentActive: false,
			turnActive: false,
			facts: expect.objectContaining({
				steps: 1,
				durationS: 20,
				intents: ["Old hidden check"],
			}),
		});
		expect(bars[1]).toMatchObject({
			turnKey: "fold:call:call-t2",
			segmentActive: true,
			turnActive: true,
			facts: expect.objectContaining({
				steps: 1,
				initialElapsedS: 3,
				intents: ["New hidden check"],
			}),
		});
	});

	it("separates an answering wake from prior quiet wake(s) directly above the visible answer", () => {
		const singlePrior = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", { elapsed_s: 20, intent: "Old check" }),
				wake("w2", { invocation_start: true }),
				intentTool("t2", { elapsed_s: 5, intent: "New check" }),
				answer("a2", "Deploy finished"),
			],
			{ live: false },
		);
		const bars = barsOf(singlePrior.grouped.items);
		expect(bars).toHaveLength(2);
		const priorSingleBar = expectBar(bars, 0);
		const answeringBar = expectBar(bars, 1);
		expect(barPhrases(priorSingleBar.facts)).toEqual(["Worked for 20s"]);
		expect(priorSingleBar.facts.intents).toEqual(["Old check"]);
		expect(barPhrases(answeringBar.facts)).toEqual(["Worked for 5s"]);
		expect(answeringBar.facts.intents).toEqual(["New check"]);
		expect(singlePrior.grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"fold-bar-fold:call:call-t1",
			"fold-bar-fold:call:call-t2",
			"a2",
		]);

		// With two prior quiet wakes, those stay ONE QuietGroupBar above the answering wake's bar.
		const twoPrior = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", { elapsed_s: 20, intent: "Old 1" }),
				wake("w2", { invocation_start: true }),
				intentTool("t2", { elapsed_s: 15, intent: "Old 2" }),
				wake("w3", { invocation_start: true }),
				intentTool("t3", { elapsed_s: 5, intent: "Answering check" }),
				answer("a2", "Deploy finished"),
			],
			{ live: false },
		);
		expect(twoPrior.grouped.groups).toHaveLength(1);
		expect(twoPrior.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 2,
			actions: 2,
		});
		const answerBars = barsOf(twoPrior.grouped.items);
		expect(answerBars).toHaveLength(1);
		const twoPriorAnswerBar = expectBar(answerBars, 0);
		expect(barPhrases(twoPriorAnswerBar.facts)).toEqual(["Worked for 5s"]);
		expect(twoPriorAnswerBar.facts.intents).toEqual(["Answering check"]);
		expect(twoPrior.grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"quiet-group-qg:w1",
			"fold-bar-fold:call:call-t3",
			"a2",
		]);
	});

	it("negative control: does NOT split a mid-turn busy=true wake that omits invocation_start", () => {
		const { grouped } = runList(
			[
				user("u1"),
				intentTool("t1", {
					tool_state: "done",
					elapsed_s: 10,
					intent: "Primary work",
				}),
				wake("w_busy"),
				intentTool("t2", {
					tool_state: "running",
					elapsed_s: 2,
					intent: "Continuing work",
				}),
			],
			{ live: true },
		);
		const bars = barsOf(grouped.items);
		expect(bars).toHaveLength(1);
		expect(bars[0]?.turnKey).toBe("u1");
		expect(bars[0]?.segmentActive).toBe(true);
		expect(bars[0]?.facts.steps).toBe(2);
		expect(bars[0]?.facts.initialElapsedS).toBe(12);
		expect(bars[0]?.facts.intents).toEqual(["Primary work", "Continuing work"]);
	});

	it("settles the prior wake and leaves the live indicator fresh when a new wake is thinking before tool #1", () => {
		const { plan, grouped } = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", {
					tool_state: "done",
					elapsed_s: 20,
					intent: "Old check",
				}),
				wake("w2", { invocation_start: true }),
			],
			{ live: true },
		);
		const bars = barsOf(grouped.items);
		expect(bars).toHaveLength(1);
		const settledBar = expectBar(bars, 0);
		expect(settledBar.segmentActive).toBe(false);
		expect(settledBar.turnActive).toBe(false);
		expect(barPhrases(settledBar.facts)).toEqual(["Worked for 20s"]);
		expect(grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"fold-bar-fold:call:call-t1",
			"w2",
		]);
		expect(plan.newestTurn).toEqual({ active: true, carried: false });
	});

	it("renders an earlier invocation's bar before prose in calm past tense when a newer wake runs in the same turn", () => {
		const { grouped } = runList(
			[
				user("u1"),
				intentTool("t0", {
					tool_state: "done",
					elapsed_s: 12,
					intent: "Setting up schedule",
				}),
				answer("a1", "Scheduled"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", {
					tool_state: "running",
					elapsed_s: 2,
					intent: "Checking status",
				}),
			],
			{ live: true },
		);
		const bars = barsOf(grouped.items);
		expect(bars).toHaveLength(2);
		const earlierBar = expectBar(bars, 0);
		const activeWakeBar = expectBar(bars, 1);
		expect(earlierBar.turnKey).toBe("u1");
		expect(earlierBar.segmentActive).toBe(false);
		expect(earlierBar.turnActive).toBe(false);
		expect(barPhrases(earlierBar.facts)).toEqual(["Worked for 12s"]);
		expect(activeWakeBar.turnKey).toBe("fold:call:call-t1");
		expect(activeWakeBar.segmentActive).toBe(true);
		expect(activeWakeBar.facts.initialElapsedS).toBe(2);
		expect(activeWakeBar.facts.intents).toEqual(["Checking status"]);
	});

	it("splits on a settled no_reply boundary when an active follow-up wake has no invocation_start", () => {
		const { grouped } = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1"),
				intentTool("t1", {
					tool_state: "done",
					elapsed_s: 20,
					intent: "Old check",
				}),
				quietTool("q1"),
				wake("w2"),
				intentTool("t2", {
					tool_state: "running",
					elapsed_s: 2,
					intent: "New check",
				}),
			],
			{ live: true },
		);
		const bars = barsOf(grouped.items);
		expect(bars).toHaveLength(2);
		expect(bars[0]?.segmentActive).toBe(false);
		expect(bars[0]?.turnActive).toBe(false);
		expect(bars[0]?.facts.durationS).toBe(20);
		expect(bars[1]?.turnKey).toBe("fold:call:call-t2");
		expect(bars[1]?.segmentActive).toBe(true);
		expect(bars[1]?.facts.initialElapsedS).toBe(2);
		expect(bars[1]?.facts.intents).toEqual(["New check"]);
	});

	it("preserves QuietGroupBar open state across stateful live/idle wake transitions without count oscillation or flat-row dumps (BLOCKER-1)", () => {
		const tBase = 3_000_000;
		const w1 = wake("w1", { invocation_start: true });
		const t1 = intentTool("t1", { elapsed_s: 20, intent: "Wake 1" });
		const w2 = wake("w2", { invocation_start: true });
		const t2 = intentTool("t2", { elapsed_s: 15, intent: "Wake 2" });
		const w3 = wake("w3", { invocation_start: true });
		const t3Running = intentTool("t3", {
			tool_state: "running",
			elapsed_s: 2,
			intent: "Wake 3",
		});
		const t3Done = intentTool("t3", {
			tool_state: "done",
			elapsed_s: 6,
			intent: "Wake 3",
		});
		const w4 = wake("w4", { invocation_start: true });
		const t4Running = intentTool("t4", {
			tool_state: "running",
			elapsed_s: 1,
			intent: "Wake 4",
		});
		const t4Done = intentTool("t4", {
			tool_state: "done",
			elapsed_s: 4,
			intent: "Wake 4",
		});

		// F0: 2 settled quiet wakes (idle).
		const f0 = runList([user("u1"), answer("a1", "Watching"), w1, t1, w2, t2], {
			live: false,
		});
		expect(f0.grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"quiet-group-qg:w1",
		]);
		expect(f0.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 2,
			actions: 2,
			open: true,
		});
		expect(f0.grouped.latch.size).toBe(0);

		// F1: wake 3 arrives and is thinking before tool #1 (`live: true`).
		// Must NOT be absorbed into `qg:w1` (no 2 -> 3 -> 2 oscillation) and must
		// NOT prematurely freeze `qg:w1` in `groupLatch`.
		const f1 = runList(
			[user("u1"), answer("a1", "Watching"), w1, t1, w2, t2, w3],
			{
				live: true,
				latch: f0.plan.latch,
				groupLatch: f0.grouped.latch,
			},
		);
		expect(f1.grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"quiet-group-qg:w1",
			"w3",
		]);
		expect(f1.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 2,
			actions: 2,
			open: true,
		});
		expect(f1.grouped.latch.size).toBe(0);
		expect(f1.plan.newestTurn).toEqual({ active: true, carried: false });

		// F2: wake 3 starts running tool #1 (including when the reader expands
		// the active bar): `qg:w1` stays count 2 and remains unlatched.
		const f2 = runList(
			[user("u1"), answer("a1", "Watching"), w1, t1, w2, t2, w3, t3Running],
			{
				live: true,
				expanded: new Set(["fold:call:call-t3"]),
				latch: f1.plan.latch,
				groupLatch: f1.grouped.latch,
			},
		);
		expect(f2.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 2,
			actions: 2,
			open: true,
		});
		expect(f2.grouped.latch.size).toBe(0);
		const f2Bar = expectBar(barsOf(f2.grouped.items), 0);
		expect(f2Bar.turnKey).toBe("fold:call:call-t3");
		expect(f2Bar.segmentActive).toBe(true);
		const anchorsF2 = syncSegmentStartAnchors(
			new Map(),
			f2.grouped.items,
			tBase,
		);
		expect(anchorsF2.get("fold:call:call-t3")).toBe(tBase - 2_000);

		// F3: wake 3 settles quietly (`live: false`). `qg:w1` expands cleanly to
		// count 3 with zero flat rows dumped onto the transcript.
		const f3 = runList(
			[user("u1"), answer("a1", "Watching"), w1, t1, w2, t2, w3, t3Done],
			{
				live: false,
				latch: f2.plan.latch,
				groupLatch: f2.grouped.latch,
			},
		);
		expect(f3.grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"quiet-group-qg:w1",
		]);
		expect(f3.grouped.groups).toHaveLength(1);
		expect(f3.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 3,
			actions: 3,
			open: true,
		});
		expect(
			syncSegmentStartAnchors(anchorsF2, f3.grouped.items, tBase + 5_000).size,
		).toBe(0);

		// F4: wake 4 arrives and runs (`live: true`); `qg:w1` holds at count 3.
		const f4 = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				w1,
				t1,
				w2,
				t2,
				w3,
				t3Done,
				w4,
				t4Running,
			],
			{
				live: true,
				latch: f3.plan.latch,
				groupLatch: f3.grouped.latch,
			},
		);
		expect(f4.grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"quiet-group-qg:w1",
			"fold-bar-fold:call:call-t4",
		]);
		expect(f4.grouped.groups).toHaveLength(1);
		expect(f4.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 3,
			actions: 3,
			open: true,
		});
		expect(f4.grouped.latch.size).toBe(0);

		// F5: wake 4 settles quietly (`live: false`); ONE `qg:w1` expands to 4.
		const f5 = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				w1,
				t1,
				w2,
				t2,
				w3,
				t3Done,
				w4,
				t4Done,
			],
			{
				live: false,
				latch: f4.plan.latch,
				groupLatch: f4.grouped.latch,
			},
		);
		expect(f5.grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"quiet-group-qg:w1",
		]);
		expect(f5.grouped.groups).toHaveLength(1);
		expect(f5.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 4,
			actions: 4,
			open: true,
		});

		// Contrast: when an answering wake closes with visible prose, `qg:w1`
		// DOES close and freeze in `groupLatch` (`open: false`).
		const answered = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				w1,
				t1,
				w2,
				t2,
				w3,
				t3Done,
				answer("a2", "Report ready"),
			],
			{
				live: false,
				latch: f2.plan.latch,
				groupLatch: f2.grouped.latch,
			},
		);
		expect(answered.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 2,
			actions: 2,
			open: false,
		});
		expect(answered.grouped.latch.has("qg:w1")).toBe(true);
	});

	it("never grants usesPrimarySlot (turn.key) to wake invocations across reasoning-only turns or capped tail slides (BLOCKER-2)", () => {
		const t0 = 1_000_000;
		const t4h = t0 + 4 * 60 * 60 * 1000;

		// Path A: opening turn had only live reasoning (anchored `u1`) then
		// prose answer `a1` with no tools; 4h later wake 1 runs without an
		// intermediate `!live` frame.
		const pathAFrame1 = runList(
			[
				user("u1"),
				row({
					id: "r0",
					kind: "reasoning",
					text: "Planning schedule",
					final: false,
					text_complete: false,
				}),
			],
			{ live: true },
		);
		const anchorsA1 = syncSegmentStartAnchors(
			new Map(),
			pathAFrame1.grouped.items,
			t0,
		);
		expect(anchorsA1.get("u1")).toBe(t0);

		const pathAFrame2 = runList(
			[
				user("u1"),
				row({
					id: "r0",
					kind: "reasoning",
					text: "Planning schedule",
					final: true,
					text_complete: true,
				}),
				answer("a1", "Scheduled"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", {
					tool_state: "running",
					elapsed_s: 2,
					intent: "First wake check",
				}),
			],
			{ live: true, latch: pathAFrame1.plan.latch },
		);
		const wakeBarA = expectBar(barsOf(pathAFrame2.grouped.items), 0);
		expect(wakeBarA.turnKey).toBe("fold:call:call-t1");
		expect(wakeBarA.turnKey).not.toBe("u1");
		const anchorsA2 = syncSegmentStartAnchors(
			anchorsA1,
			pathAFrame2.grouped.items,
			t4h,
		);
		expect(anchorsA2.has("u1")).toBe(false);
		expect(anchorsA2.get("fold:call:call-t1")).toBe(t4h - 2_000);

		// Path B: capped tail window pins `u1` and drops earlier wake `w1` while
		// backgrounded; 4h later wake 2 arrives as the first body stretch.
		const pathBFrame1 = runList(
			[
				user("u1"),
				answer("a1", "Scheduled"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", {
					tool_state: "running",
					elapsed_s: 2,
					intent: "Wake 1",
				}),
			],
			{ live: true },
		);
		expect(expectBar(barsOf(pathBFrame1.grouped.items), 0).turnKey).toBe(
			"fold:call:call-t1",
		);
		const anchorsB1 = syncSegmentStartAnchors(
			new Map([["u1", t0]]),
			pathBFrame1.grouped.items,
			t0,
		);
		expect(anchorsB1.get("fold:call:call-t1")).toBe(t0 - 2_000);

		const pathBFrame2 = runList(
			[
				user("u1"),
				wake("w2", { invocation_start: true }),
				intentTool("t2", {
					tool_state: "running",
					elapsed_s: 1,
					intent: "Wake 2",
				}),
			],
			{ live: true, latch: pathBFrame1.plan.latch },
		);
		const wakeBarB = expectBar(barsOf(pathBFrame2.grouped.items), 0);
		expect(wakeBarB.turnKey).toBe("fold:call:call-t2");
		expect(wakeBarB.turnKey).not.toBe("u1");
		const anchorsB2 = syncSegmentStartAnchors(
			new Map([...anchorsB1, ["u1", t0]]),
			pathBFrame2.grouped.items,
			t4h,
		);
		expect(anchorsB2.has("u1")).toBe(false);
		expect(anchorsB2.has("fold:call:call-t1")).toBe(false);
		expect(anchorsB2.get("fold:call:call-t2")).toBe(t4h - 1_000);
	});

	it("splits multiple non-quiet invocations (hidden wakes, monitor_prompt, job_result) at every boundary with live/reload parity (MAJOR-3)", () => {
		// 2 settled hidden wakes must NOT merge into `Worked for 35s`.
		const hidden2 = runList(
			[
				user("u1"),
				answer("a1", "Armed"),
				intentTool("h1", {
					invocation_start: true,
					elapsed_s: 20,
					intent: "Hidden 1",
				}),
				intentTool("h2", {
					invocation_start: true,
					elapsed_s: 15,
					intent: "Hidden 2",
				}),
			],
			{ live: false },
		);
		const hiddenBars = barsOf(hidden2.grouped.items);
		expect(hiddenBars).toHaveLength(2);
		expect(barPhrases(expectBar(hiddenBars, 0).facts)).toEqual([
			"Worked for 20s",
		]);
		expect(expectBar(hiddenBars, 0).facts.intents).toEqual(["Hidden 1"]);
		expect(barPhrases(expectBar(hiddenBars, 1).facts)).toEqual([
			"Worked for 15s",
		]);
		expect(expectBar(hiddenBars, 1).facts.intents).toEqual(["Hidden 2"]);

		// 2 settled `monitor_prompt` invocations stay separated.
		const monitor = (id: string) =>
			row({
				id,
				kind: "notice",
				custom_type: "monitor_prompt",
				text: `monitor ${id}`,
				invocation_start: true,
			});
		const monitors = runList(
			[
				user("u1"),
				answer("a1", "Armed"),
				monitor("m1"),
				intentTool("mt1", { elapsed_s: 20, intent: "Monitor 1" }),
				monitor("m2"),
				intentTool("mt2", { elapsed_s: 15, intent: "Monitor 2" }),
			],
			{ live: false },
		);
		const monitorBars = barsOf(monitors.grouped.items);
		expect(monitorBars).toHaveLength(2);
		expect(barPhrases(expectBar(monitorBars, 0).facts)).toEqual([
			"Worked for 20s",
		]);
		expect(barPhrases(expectBar(monitorBars, 1).facts)).toEqual([
			"Worked for 15s",
		]);

		// 2 settled `job_result` invocations stay separated.
		const jobResult = (id: string) =>
			row({
				id,
				kind: "notice",
				custom_type: "job_result",
				text: `job ${id}`,
				invocation_start: true,
			});
		const jobs = runList(
			[
				user("u1"),
				answer("a1", "Armed"),
				jobResult("j1"),
				intentTool("jt1", { elapsed_s: 20, intent: "Job 1" }),
				jobResult("j2"),
				intentTool("jt2", { elapsed_s: 15, intent: "Job 2" }),
			],
			{ live: false },
		);
		const jobBars = barsOf(jobs.grouped.items);
		expect(jobBars).toHaveLength(2);
		expect(barPhrases(expectBar(jobBars, 0).facts)).toEqual(["Worked for 20s"]);
		expect(barPhrases(expectBar(jobBars, 1).facts)).toEqual(["Worked for 15s"]);

		// 3 hidden wakes: live prefix keeps h1 and h2 separate while h3 runs,
		// and settling matches a fresh reload byte-for-byte.
		const hidden3Live = runList(
			[
				user("u1"),
				answer("a1", "Armed"),
				intentTool("h1", {
					invocation_start: true,
					elapsed_s: 20,
					intent: "Hidden 1",
				}),
				intentTool("h2", {
					invocation_start: true,
					elapsed_s: 15,
					intent: "Hidden 2",
				}),
				intentTool("h3", {
					invocation_start: true,
					tool_state: "running",
					elapsed_s: 2,
					intent: "Hidden 3",
				}),
			],
			{ live: true },
		);
		const live3Bars = barsOf(hidden3Live.grouped.items);
		expect(live3Bars).toHaveLength(3);
		expect(expectBar(live3Bars, 0)).toMatchObject({
			segmentActive: false,
			turnActive: false,
			facts: expect.objectContaining({ durationS: 20, intents: ["Hidden 1"] }),
		});
		expect(expectBar(live3Bars, 1)).toMatchObject({
			segmentActive: false,
			turnActive: false,
			facts: expect.objectContaining({ durationS: 15, intents: ["Hidden 2"] }),
		});
		expect(expectBar(live3Bars, 2)).toMatchObject({
			segmentActive: true,
			turnActive: true,
			facts: expect.objectContaining({
				initialElapsedS: 2,
				intents: ["Hidden 3"],
			}),
		});

		const settled3Entries = [
			user("u1"),
			answer("a1", "Armed"),
			intentTool("h1", {
				invocation_start: true,
				elapsed_s: 20,
				intent: "Hidden 1",
			}),
			intentTool("h2", {
				invocation_start: true,
				elapsed_s: 15,
				intent: "Hidden 2",
			}),
			intentTool("h3", {
				invocation_start: true,
				elapsed_s: 5,
				intent: "Hidden 3",
			}),
		];
		const settled3FromLive = runList(settled3Entries, {
			live: false,
			latch: hidden3Live.plan.latch,
			groupLatch: hidden3Live.grouped.latch,
		});
		const settled3Reload = runList(settled3Entries, { live: false });
		expect(settled3FromLive.grouped.items.map((item) => item.id)).toEqual(
			settled3Reload.grouped.items.map((item) => item.id),
		);
		expect(barsOf(settled3Reload.grouped.items).map((b) => b.facts)).toEqual(
			barsOf(settled3FromLive.grouped.items).map((b) => b.facts),
		);
		expect(barsOf(settled3Reload.grouped.items)).toHaveLength(3);

		// A settled hidden wake after 2 quiet wakes stays its own bar instead of
		// silently inflating the quiet group's action count.
		const quietThenHidden = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", { elapsed_s: 20, intent: "Wake 1" }),
				wake("w2", { invocation_start: true }),
				intentTool("t2", { elapsed_s: 15, intent: "Wake 2" }),
				intentTool("h3", {
					invocation_start: true,
					elapsed_s: 10,
					intent: "Hidden 3",
				}),
			],
			{ live: false },
		);
		expect(quietThenHidden.grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"quiet-group-qg:w1",
			"fold-bar-fold:call:call-h3",
		]);
		expect(quietThenHidden.grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 2,
			actions: 2,
		});
	});

	it("keeps a 0-tool answering wake visible above prose instead of absorbing it into the preceding QuietGroupBar (MINOR-4)", () => {
		const { grouped } = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", { elapsed_s: 20 }),
				wake("w2", { invocation_start: true }),
				intentTool("t2", { elapsed_s: 15 }),
				wake("w3", { invocation_start: true }),
				answer("a2", "Alert: disk full"),
			],
			{ live: false },
		);
		expect(grouped.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"quiet-group-qg:w1",
			"w3",
			"a2",
		]);
		expect(grouped.groups).toHaveLength(1);
		expect(grouped.groups[0]?.group).toMatchObject({
			key: "qg:w1",
			count: 2,
			actions: 2,
			open: false,
			rowIds: ["w1", "t1", "w2", "t2"],
		});
		expect(grouped.latch.has("qg:w1")).toBe(true);
	});

	it("settles pre-prose work in calm past tense during a post-no_reply wake on older/mixed relays (MINOR-5)", () => {
		const { grouped } = runList(
			[
				user("u1"),
				intentTool("t0", {
					tool_state: "done",
					elapsed_s: 12,
					intent: "Setting up schedule",
				}),
				answer("a1", "Scheduled"),
				wake("w1"),
				intentTool("t1", {
					tool_state: "done",
					elapsed_s: 20,
					intent: "Old check",
				}),
				quietTool("q1"),
				wake("w2"),
				intentTool("t2", {
					tool_state: "running",
					elapsed_s: 2,
					intent: "New check",
				}),
			],
			{ live: true },
		);
		const bars = barsOf(grouped.items);
		expect(bars).toHaveLength(3);
		expect(expectBar(bars, 0)).toMatchObject({
			turnKey: "u1",
			segmentActive: false,
			turnActive: false,
		});
		expect(barPhrases(expectBar(bars, 0).facts)).toEqual(["Worked for 12s"]);
		expect(expectBar(bars, 1)).toMatchObject({
			segmentActive: false,
			turnActive: false,
		});
		expect(barPhrases(expectBar(bars, 1).facts)).toEqual(["Worked for 20s"]);
		expect(expectBar(bars, 2)).toMatchObject({
			turnKey: "fold:call:call-t2",
			segmentActive: true,
			turnActive: true,
			facts: expect.objectContaining({
				initialElapsedS: 2,
				intents: ["New check"],
			}),
		});
	});

	it("does NOT treat a failed/errored no_reply tool call as a quiet close boundary (MINOR-6)", () => {
		const failedQuiet = row({
			id: "q_fail",
			kind: "tool",
			tool_name: "no_reply",
			tool_state: "failed",
			error: "policy denied",
		});

		// Must not split mid-invocation when `no_reply` fails and the same run retries.
		const sameRun = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1"),
				intentTool("t1", {
					tool_state: "done",
					elapsed_s: 10,
					intent: "Work 1",
				}),
				failedQuiet,
				intentTool("t2", {
					tool_state: "running",
					elapsed_s: 2,
					intent: "Retry",
				}),
			],
			{ live: true },
		);
		const sameBars = barsOf(sameRun.grouped.items);
		expect(sameBars).toHaveLength(1);
		expect(expectBar(sameBars, 0).facts).toMatchObject({
			steps: 2,
			initialElapsedS: 12,
			intents: ["Work 1", "Retry"],
		});

		// Must not treat a trailing failed `no_reply` as `tailClosesQuietly`, so
		// an answering wake still separates cleanly above its fallback reply.
		const fallbackAnswer = runList(
			[
				user("u1"),
				answer("a1", "Watching"),
				wake("w1", { invocation_start: true }),
				intentTool("t1", { elapsed_s: 20, intent: "Old check" }),
				wake("w2", { invocation_start: true }),
				intentTool("t2", { elapsed_s: 5, intent: "New check" }),
				failedQuiet,
				answer("a2", "Fallback reply"),
			],
			{ live: false },
		);
		const fallbackBars = barsOf(fallbackAnswer.grouped.items);
		expect(fallbackBars).toHaveLength(2);
		expect(barPhrases(expectBar(fallbackBars, 0).facts)).toEqual([
			"Worked for 20s",
		]);
		expect(barPhrases(expectBar(fallbackBars, 1).facts)).toEqual([
			"Worked for 5s",
		]);
	});
});
