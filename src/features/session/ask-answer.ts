/**
 * The answer card's rules, pure (PR 2c of the ask revamp; design spec §4 and §5,
 * the operator's rulings of 2026-12-17). No React, no strings: the card draws
 * what these return and the catalogue words come from `ask-state-line.tsx`.
 *
 * THE LATE-ANSWER RULING. A timed-out ask can still be answered from the phone
 * and is then recorded `late` ("Answered late — the agent was told"). The
 * computer already takes it: `AskQueue.respond` accepts a `timed_out` ask
 * (`asks/render.py` `refusal_copy` returns "" for it) and the fold reads the row
 * `late` until `expires_at + 7 d` (`asks/store.py` `LATE_WINDOW_S`); the relay
 * route (`mobile/daemon.py` `ask_respond`) forwards the answer without looking at
 * the status. Nothing else is accepted: a withdrawn, answered, declined,
 * dismissed or expired ask refuses ("the agent withdrew this question",
 * "already answered by ...", "this ask expired 7 days ago"), so only
 * `timed_out` offers Send late and every other state keeps the typed draft for
 * Copy my answer.
 */

import type { AskQuestion } from "@/contracts";
import type { AskDraftRecord } from "@/features/session/ask-drafts";
import {
	type AskStateReading,
	askStateReading,
} from "@/features/session/ask-state";
import {
	type AskOther,
	composedAnswer,
	EMPTY_OTHER,
	questionIsAnswered,
} from "@/features/session/asks";
import type { NoParamKey } from "@/i18n";
import { isRelayError, type RelayError } from "@/relay";

/** The statuses whose card may still send something: a waiting ask, and a
 *  timed-out one (late). */
export const isLateAnswerable = (status: string): boolean =>
	status === "timed_out";

/** What a card is, by status and by whether the reader has a draft to keep.
 *
 *  - `answer`: waiting. Editable, Send.
 *  - `late`: timed out. Editable, Send late (the operator's ruling).
 *  - `kept`: the ask is over for answering (withdrawn, answered elsewhere, too
 *    old, ...) but the reader typed something: it stays visible, read-only, with
 *    "Your answer was not sent. It is kept below." and Copy my answer.
 *  - `expired`: too old and nothing typed - the questions, disabled.
 *  - `receipt`: settled, nothing typed - the questions and the recorded answers. */
export type CardMode = "answer" | "late" | "kept" | "expired" | "receipt";

export function cardMode(input: {
	status: string;
	hasDraft: boolean;
}): CardMode {
	if (input.status === "open") return "answer";
	if (isLateAnswerable(input.status)) return "late";
	/* A late answer WAS sent: whatever is still in the draft store went to the
	 *  agent, so it is the receipt, not "kept". */
	if (input.hasDraft && input.status !== "late") return "kept";
	return input.status === "expired" ? "expired" : "receipt";
}

/** Whether an answer sent from this phone can count as the reader's APPROVAL to
 *  delete or move files: true only when the pre-send proof forecast says a
 *  device signature from this paired phone would count on that computer
 *  (`askProofForecast(...).counts`). Without a proof (or when proof fails and
 *  delivery falls back to plain) the computer records `surface: "remote"`,
 *  which the delete guard refuses as consent. The agent receives the words
 *  either way — a proof decides the label, never delivery.
 *
 *  `canApprove` is tri-state because the local pairing read is async: `null`
 *  means still reading. `null` is NEVER approval (`canApprove === true`), nor is
 *  it a non-approval verdict — see `approvalNoticeShown`. */
export const phoneAnswerCanApprove = (input: {
	canApprove: boolean | null;
}): boolean => input.canApprove === true;

/** Whether the card says, before anything is picked, that the answer will not
 *  count as approval: wherever something can be sent (`answer`, `late`) and the
 *  forecast has AFFIRMED a proof would NOT count here (`canApprove === false`).
 *  While `canApprove === null` (pairing read or session snapshot still pending)
 *  the card says nothing yet, so an already-paired phone never flashes a false
 *  "won't count" warning on open.
 *
 *  NOT narrowed to questions that look like deletions: no wording rule catches
 *  them all, and the missed one is the harmful case (the reader approves, the
 *  phone says nothing, and the computer still refuses). An ask with only secret
 *  fields hands over a value, so there is nothing in it to approve. */
export const approvalNoticeShown = (input: {
	mode: CardMode | null;
	questions: readonly Pick<AskQuestion, "secret">[];
	canApprove: boolean | null;
}): boolean =>
	(input.mode === "answer" || input.mode === "late") &&
	input.questions.some((question) => question.secret !== true) &&
	input.canApprove === false;

/** Catalogue keys for the ONE post-send non-counted outcome note, placed in the
 *  budgeted bottom `footer` (never `Sheet.pinned`).
 *
 *  `text` is always the whole localized post-send sentence (`accessibilityLabel`,
 *  the iOS explicit announcement, Android's polite live region and web's hidden
 *  live-region node all read it whole). `shown` is the complete post-send
 *  sentence drawn for sighted readers at `footerFit`'s `notice` bucket, never an
 *  ellipsis cut and NEVER an `approval_notice*` key: those are pre-send future
 *  tense caveats ("Won't count…") that omit that the answer already reached the
 *  agent, and `approval_notice_brief` omits even non-count (D2-1). `full` draws
 *  the whole `proof.*` sentence; tighter buckets (`short`/`brief`/`null`) draw
 *  `proof.not_counted_short`, measured with CoreText on all 12 locales' strings
 *  at 358 pt footer width to 1 line at 100 % and 2 lines (67.2 pt) at 200 % — so
 *  even with a 44 pt Pair button below it (`withPairAction`) the outcome footer
 *  stays inside `footerFit`'s budgeted pre-send height at every bucket, and
 *  pairing state changes never alter the budgeted text. */
export const proofOutcomeNoticeKeys = (input: {
	kind: "pair_remedy" | "not_counted";
	bucket: "full" | "short" | "brief" | null;
	withPairAction: boolean;
}): { text: NoParamKey; shown: NoParamKey } => ({
	text:
		input.kind === "pair_remedy"
			? "mobile.asks.proof.pair_remedy"
			: "mobile.asks.proof.not_counted",
	shown:
		input.bucket === "full"
			? input.kind === "pair_remedy"
				? "mobile.asks.proof.pair_remedy"
				: "mobile.asks.proof.not_counted"
			: "mobile.asks.proof.not_counted_short",
});

/** What the open `⋯` menu takes from the footer, per unit of text scale (216 pt
 *  measured at 200 %, its Decline and Dismiss… rows). */
const MENU_ROOM = 108;

/** What the pinned footer has room for: how many words the notice takes, and
 *  whether the line under Send that explains a grey button is drawn.
 *
 *  Room is the window above the keyboard in the reader's own text size, and the
 *  steps sit between states measured on the web render: 320x568 with the keyboard
 *  up at 100 % (315) holds the full words, 320x568 at 200 % (284) the short ones,
 *  and with the keyboard up as well (157) only the shortest, without the lower
 *  line, or the field being typed in keeps 4 pt.
 *
 *  THE MENU NEVER CHANGES `hint`. The footer is anchored at the bottom, so a line
 *  that goes when `⋯` opens drops Send and `⋯`, and a quick second tap lands on
 *  Decline. The menu costs the notice words instead, and at the tightest step the
 *  notice itself (`null`): with both, the title and its close button leave the top.
 *  Only while Send is grey, so no answer can be sent without the notice in view; a
 *  live Send has no line under it, and the notice takes that room. */
export function footerFit(input: {
	windowHeight: number;
	keyboardOverlap: number;
	textScale: number;
	menuOpen: boolean;
	canSend: boolean;
}): { notice: "full" | "short" | "brief" | null; hint: boolean } {
	const room = (input.windowHeight - input.keyboardOverlap) / input.textScale;
	const hint = room >= 230;
	const left = room - (input.menuOpen ? MENU_ROOM : 0);
	if (left >= 300) return { notice: "full", hint };
	if (left >= 230) return { notice: "short", hint };
	const yields = left < 200 && hint && !input.canSend;
	return { notice: yields ? null : "brief", hint };
}

/** Whether a draft says anything: a tick, typed text, or a skip. An open `Other`
 *  with no text is a door the reader opened, not an answer worth keeping.
 *
 *  `secretIds`: a secret's value lives in the sheet's memory but is NEVER part of
 *  what is "kept" (the draft store drops it), so it does not count here: a card
 *  that held only a secret must not say "Your answer ... is kept below" or offer
 *  to copy what is not there. */
export function draftHasContent(
	draft: Pick<AskDraftRecord, "answers" | "others" | "skipped"> | null,
	secretIds: ReadonlySet<string> = new Set(),
): boolean {
	if (draft === null) return false;
	if (draft.skipped.some((id) => !secretIds.has(id))) return true;
	if (
		Object.entries(draft.answers).some(
			([id, cell]) => !secretIds.has(id) && cell.length > 0,
		)
	) {
		return true;
	}
	return Object.entries(draft.others).some(
		([id, other]) => !secretIds.has(id) && other.text.trim() !== "",
	);
}

/** Whether a question's own title has scrolled up out of the body's view, which
 *  is when the pinned copy of it is worth showing (spec §4: the sticky title is
 *  for a question whose title is no longer on screen). `blockTop` is the
 *  question block's top in the body's content space. */
export function titleScrolledOff(input: {
	scrollY: number;
	blockTop: number;
}): boolean {
	return input.scrollY > input.blockTop + TITLE_LINE_ALLOWANCE;
}

/** The part of a question block the title itself occupies (its number and one
 *  line), in pt: scrolled past this, the title is gone from the top. */
const TITLE_LINE_ALLOWANCE = 40;

/* ------------------------------------------------------------ the Send bar */

export type SendLabel =
	| { key: "send_answer" }
	| { key: "send_answers" }
	| { key: "send_late" }
	/** "Answer N more to send": says WHY the button is grey. Only where there is
	 *  more than one question; one question's reason is the line under the bar. */
	| { key: "send_more"; count: number };

/** The Send button's words. A multi-question ask that is not complete names how
 *  many answers are missing (spec §4); a late send keeps "Send late" whenever it
 *  could go, so the word that says the ask is late never disappears. */
export function sendLabel(input: {
	mode: CardMode;
	total: number;
	unfilled: number;
}): SendLabel {
	if (input.total > 1 && input.unfilled > 0) {
		return { key: "send_more", count: input.unfilled };
	}
	if (input.mode === "late") return { key: "send_late" };
	return { key: input.total > 1 ? "send_answers" : "send_answer" };
}

/** Which of a multi-question ask's fields fold into a one-line chip. Only while
 *  the keyboard is up (the question being edited needs the room) and only for a
 *  question that is already answered or skipped and is not the one being edited;
 *  the chip reopens it. */
export function foldedQuestions(input: {
	keyboardUp: boolean;
	editing: string | null;
	questions: readonly { id: string; filled: boolean }[];
}): ReadonlySet<string> {
	if (!input.keyboardUp || input.questions.length < 2) return new Set();
	return new Set(
		input.questions
			.filter((question) => question.filled && question.id !== input.editing)
			.map((question) => question.id),
	);
}

const CHIP_MAX = 28;

/** The words that stand for a question's answer in its chip: the ticked labels
 *  and the typed text, cut to one short line; `null` for a skipped question (the
 *  chip then shows the catalogue's "skipped"). */
export function chipAnswer(input: {
	question: AskQuestion;
	cell: readonly string[];
	other: AskOther;
	skipped: boolean;
}): string | null {
	if (input.skipped) return null;
	/* A secret never leaves its field as text: the chip shows that it is done, not
	 *  what it holds (the same rule the draft store follows). */
	if (input.question.secret === true) return "••••";
	const joined = composedAnswer(input.question, input.cell, input.other)
		.map((value) => value.replace(/\s+/g, " ").trim())
		.filter((value) => value !== "")
		.join(", ");
	return joined.length > CHIP_MAX
		? `${joined.slice(0, CHIP_MAX - 1).trimEnd()}…`
		: joined;
}

/** Whether a question counts as done for the fold and the tally: skipped, or a
 *  usable cell (`questionIsAnswered` holds the rule once). */
export function questionDone(input: {
	question: AskQuestion;
	cell: readonly string[] | undefined;
	other: AskOther | undefined;
	skipped: boolean;
}): boolean {
	return (
		input.skipped ||
		questionIsAnswered(
			input.question,
			input.cell ?? [],
			input.other ?? EMPTY_OTHER,
		)
	);
}

/** The question the "Skip" in the ⋯ menu applies to: the one being edited if it
 *  can be skipped, else the first unfilled one that can. A question can be skipped
 *  where it cannot be sent empty - free text, or any question of a multi-question
 *  ask (the same rule the in-card link follows). `null` when there is none. */
export function skippableQuestion(input: {
	questions: readonly AskQuestion[];
	editing: string | null;
	filled: (question: AskQuestion) => boolean;
	skipped: (question: AskQuestion) => boolean;
}): AskQuestion | null {
	const can = (question: AskQuestion) =>
		input.questions.length > 1 || (question.options ?? []).length === 0;
	const open = input.questions.filter(
		(question) =>
			can(question) && !input.skipped(question) && !input.filled(question),
	);
	const editing = open.find(
		(question) => String(question.id) === input.editing,
	);
	return editing ?? open[0] ?? null;
}

/** The text "Copy my answer" puts on the clipboard: each question and what the
 *  reader typed for it, secrets excluded (a secret is never kept, so it is never
 *  here). Empty when nothing was typed. */
export function copyableAnswer(input: {
	questions: readonly AskQuestion[];
	draft: Pick<AskDraftRecord, "answers" | "others" | "skipped">;
}): string {
	const lines: string[] = [];
	for (const question of input.questions) {
		if (question.secret === true) continue;
		const id = String(question.id);
		const value = composedAnswer(
			question,
			input.draft.answers[id] ?? [],
			input.draft.others[id] ?? EMPTY_OTHER,
		).filter((entry) => entry.trim() !== "");
		if (value.length === 0) continue;
		lines.push(input.questions.length > 1 ? `${question.question}\n` : "");
		lines[lines.length - 1] += value.join("\n");
	}
	return lines.join("\n\n");
}

/* --------------------------------------------------------- refused answers */

/** A refusal said by what is true NOW, not by the computer's own sentence.
 *
 *  `offline`: nothing reached the computer (or whether it did is unknown), so the
 *  reading is the shared "Not sent - you're offline. Retry".
 *  `state`: the computer answered no, and the ask as it now stands says why in the
 *  shared vocabulary ("Answered on your desktop", "Withdrawn - ...") - which
 *  also names the surface, as the operator asked.
 *  `open`: it refused while the ask still reads waiting or late-answerable; the
 *  app cannot name a reason it was not told. */
export type Refusal =
	| { kind: "offline"; reading: AskStateReading }
	| { kind: "state"; reading: AskStateReading }
	| { kind: "open" };

/** Whether a failure is a definitive "no" from the computer. Everything else
 *  (no connection, a dropped request, an unknown delivery) is "not sent". */
const definitive = (failure: unknown): failure is RelayError =>
	isRelayError(failure) && failure.kind === "rejected";

export function refusalFor(input: {
	failure: unknown;
	/** The ask as the re-read after the refusal reports it; `null` when that read
	 *  failed or the ask is gone. */
	row: Parameters<typeof askStateReading>[0] | null;
	now: number;
}): Refusal {
	if (!definitive(input.failure)) {
		return {
			kind: "offline",
			reading: askStateReading(input.row ?? {}, {
				now: input.now,
				notSent: true,
			}),
		};
	}
	if (input.row === null) return { kind: "open" };
	const status = String(input.row.status || "open");
	if (status === "open" || isLateAnswerable(status)) return { kind: "open" };
	return {
		kind: "state",
		reading: askStateReading(input.row, { now: input.now }),
	};
}
