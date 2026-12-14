/**
 * Single-tier tool-group condensing: the transcript's depth control, as pure
 * arithmetic over the rows it is given.
 *
 * WHY THIS EXISTS. A long conversation is mostly tool work — reads, searches,
 * shell runs, hub/peer receipts, reasoning, mid-turn compactions — and on a
 * phone that work is the scroll. Condensing each contiguous tool stretch
 * immediately from tool #1 (both while active and once settled) replaces that
 * work with one quiet disclosure bar (no nested `FoldBar` inside `TurnBar`, no
 * `1, 2 -> 3` threshold jump), so the reader follows prose cleanly and taps
 * open any bar they want to inspect.
 *
 * THE INVARIANT — "no un-condense jitter" — IS WHAT THIS MODULE IS BUILT
 * AROUND, and it is stated here so a future change has to argue with it rather
 * than quietly break it:
 *
 *   1. IMMEDIATE SINGLE-TIER IDENTITY. Every contiguous tool stretch condenses
 *      immediately from tool #1 under a stable key (`turn.key` for the primary
 *      bar, `fold:<canonicalRowKey(firstTool)>` for subsequent/head-cut bars)
 *      so active → settled transitions update the bar in place without
 *      unmounting, jumping scroll, or re-collapsing.
 *   2. ONCE A SETTLED BAR LATCHES IT STAYS CONDENSED — and its displayed facts
 *      are a constant of the latch, not of the frame. The latch
 *      (`CondensePlan.latch`) records a settled, structurally closed bar the
 *      moment it closes, freezing `steps`/`durationS`/label facts and the span
 *      of rows the collapse stands for. Nothing but the reader's own expansion
 *      changes its rendering afterwards — not a later frame that regresses the
 *      turn's rows (the transport-cap caveat in `completion-visibility.ts`),
 *      and not the relay's capped tail window (`projection.py::_cap_tail`),
 *      where the span's rows — eventually the closing answer itself — leave the
 *      projection while the pinned turn stays: a row is hidden by this bar iff
 *      it is in the frozen span, so a window that has slid past the span
 *      entirely still shows the bar (its numbers state what the collapse stood
 *      for), and the frame can neither re-open it, re-attach it to other rows,
 *      nor change its height. Only wire row IDs (`hiddenIds` and
 *      `facts.images[].entryId`) refresh across live `tc-<call>` → durable
 *      `<msg>:<call>` handoffs via `canonicalRowKey`, keeping collapsed
 *      thumbnails and Find-in-Transcript targets valid.
 *   3. THE BAR'S WORDS ARE DECIDED ONCE. `steps`/`durationS`/intents freeze
 *      into the latch at the condense moment, so a frame that mutates an old
 *      row cannot change the bar's string — and therefore cannot change its
 *      height.
 *
 * THE BAR STANDS FOR WORK, NEVER FOR WHAT THE READER IS OWED. Two kinds of row
 * stay on screen beside the bar in EVERY turn, prose or tool
 * (`staysVisibleOutsideTurnBar`):
 *   - every assistant message that carries words or media (`isAssistantProse`),
 *     however long it is, whether or not more work followed it, and whether or
 *     not the row also declares `calls_tools`. A turn that answered and was
 *     then continued — a steer, a hub reply, a wake, the todo guardrail's "stop,
 *     then more work" — used to fold its FIRST answer into the bar, and a
 *     merged/extended latch swallowed replies the reader had already seen
 *     (operator report on TestFlight 1411: "final responses are being tucked
 *     into condensed messages"). The `calls_tools` half of that was the same
 *     loss one message later: the relay stamps it from
 *     `bool(message.tool_calls)`, a model message can answer AND carry calls,
 *     and the answer then folded in with the work it introduced (operator
 *     report, 2026-11-21: the answer and its table inside the collapsed
 *     `Took 5s · 4 actions` group, tool rows after them). This is a SUPERSET of
 *     the relay web client's partition (`partitionRun` V3/V5,
 *     `isFinalResponse`, `condense-segments.ts` in local-operator), not a
 *     match: web pins a final response only inside a RESPONSE cycle, while
 *     this rule has no cycle scoping and pins every assistant message that
 *     says anything. Showing more is the safe direction for both reports.
 *   - every `user` / `steer` row inside the span: the one row in a turn the
 *     READER wrote (`partitionRun` V3). A mid-turn steer used to vanish under
 *     the bar with the work it steered, together with the answers to it.
 * Tool rows and finished reasoning are still what the bar stands for, so a tool
 * turn still reads as one line of work followed by the words it produced.
 *
 * Completion is NOT invented here: a turn's settled past-tense transition and
 * latch only trigger once the turn closes (`closingAnswerIndex` sees an
 * `entryComplete` closing answer or settled `no_reply`, or a newer turn opens,
 * or live streaming ends), so an active turn stays in present tense (`segmentActive`
 * or `turnActive`) until it genuinely finishes.
 *
 * The unit is a TURN: the rows between `user` rows, with steers staying visible
 * inline. The mobile wire marks a mid-turn instruction (`kind: "steer"`), so
 * unlike the web client's partition — which can only see structural closure and
 * must read a user row that arrives mid-stream as a steer — a `user` row here
 * always opens a new turn. Head-cut tool rows before the first user row condense
 * as a partial (`N+ steps`) bar keyed by `fold:<canonicalRowKey(firstTool)>`.
 * not say WHICH turn it summarises, and "cannot honestly summarise" resolves to
 * "leave it visible" — the same direction `anchorBottomVisible` takes for
 * unknown geometry.
 *
 * DELIVERY RECEIPTS ARE THEIR OWN FOLD (the quiet group, design §5).
 * Consecutive `peer_message` rows — the receipts a quiet turn leaves behind —
 * fold into one bar in ANY turn, including the ACTIVE one, because that is
 * where they accumulate and the active turn is exactly the turn condensing may
 * never touch. The fold is a separate pass (`groupPlan`) over the planned
 * items, so it composes with the turn collapse rather than sharing its gates:
 * rows a turn collapse hides are not the group pass's business (the rows a
 * reader opens behind a turn's bar are simply more visible rows, and fold like
 * any other), and a turn collapse that later subsumes a group's rows stands for
 * them itself. A closed group's facts freeze (the latch) — except the
 * DESCRIPTIVE sender/intent metadata, which follows a corrected same-ID
 * receipt so the bar cannot contradict the row behind it (native U1); the open
 * tail group grows while its bar stays a single line; a group's key is
 * `qg:<first row id>`. The derivation — the same one every client is pinned to by
 * `fixtures/quiet-groups.parity.json` — is `quietGroupsOf` /
 * `quietGroupOfSpan`, and `groupPlan` is the fold the list renders.
 */

import type { TranscriptEntry } from "@/contracts";
import { entryComplete } from "@/features/session/completion-visibility";
import {
	buildFoldRun,
	detectSingleActionFamily,
	entryReceiptFamily,
	type FoldRun,
	isFoldableToolEntry,
	isFoldReceiptEntry,
	isMediaArtifactTool,
	isQuietTurnTool,
	isToolActionFailed,
	latchFoldedIds,
	MEDIA_ARTIFACT_TOOLS,
} from "@/features/session/fold-model";
import {
	type DisplayTranscriptEntry,
	LIVE_INLINE_UI,
} from "@/features/session/live-inline-ui";
import {
	bridgeReceiptLabel,
	bridgeSenderName,
	canonicalRowKey,
	displayToolName,
	hubLabel,
	hubSenderName,
	isBridgeReceipt,
	isCalmAskTool,
	isCalmJobResultNotice,
	isHubReceipt,
	isLiveBridgeEcho,
	isOperatorReceipt,
	jobResultLabel,
	peerLabel,
	peerSenderName,
	toolRowSummary,
} from "@/features/session/projection";
import {
	type ActiveToolFacts,
	buildToolGroupHeader,
	dedupeIntents,
	normalizeIntent,
	type SingleActionFamily,
	toolGroupAccessibleName,
} from "@/features/session/tool-group-header-model";
import { t } from "@/i18n";
import { foldBarId, quietGroupId, turnBarId } from "@/ui/a11y";

/* -------------------------------------------------------------------- turns */

/** One turn of the transcript: the rows from a `user` row to the row before the
 *  next `user` row, both indices inclusive into the entries list. */
export interface TranscriptTurn {
	/** The opening row's id — stable for the life of the transcript (rows only
	 *  append), and the key the reader's expansion and the latch are held by. */
	key: string;
	/** False for the leading segment when the wire's tail starts mid-turn. */
	opensWithUserRow: boolean;
	start: number;
	end: number;
}

const HARNESS_PREAMBLE_TYPES: ReadonlySet<string> = new Set([
	"system_prefix",
	"selected_model",
	"session_mcp_unavailable",
]);

const isHarnessPreambleNotice = (entry: TranscriptEntry): boolean => {
	if (entry.kind !== "notice") return false;
	const customType = entry.custom_type || entry.details.custom_kind || "";
	return HARNESS_PREAMBLE_TYPES.has(customType);
};

const hasExplicitCallsTools = (entry: TranscriptEntry): boolean =>
	(entry as TranscriptEntry & { calls_tools?: boolean }).calls_tools === true;

const isExplicitTerminalNotice = (entry: TranscriptEntry): boolean => {
	if (entry.kind !== "notice") return false;
	if ((entry as TranscriptEntry & { terminal?: boolean }).terminal === true) {
		return true;
	}
	return isUnhandledErrorNotice(entry);
};

const isQuietCloseEntry = (entry: TranscriptEntry): boolean =>
	entry.kind === "tool" &&
	entry.tool_name.trim().toLowerCase() === "no_reply" &&
	entry.tool_state === "done" &&
	!entry.error;

/**
 * Split the transcript into turns.
 *
 * A `user` row opens a turn EXCEPT when a durable mid-turn steer arrives after
 * an assistant row that explicitly declared `calls_tools === true` and before
 * any terminal notice or quiet close settled that run (matching Relay `walkTurns`).
 * Harness preamble notices (`system_prefix`, `selected_model`,
 * `session_mcp_unavailable`) before any work has run never trap the first user
 * prompt inside a head-cut segment.
 */
export function transcriptTurns(
	entries: readonly TranscriptEntry[],
	gapIndex = -1,
): TranscriptTurn[] {
	const turns: TranscriptTurn[] = [];
	let open: TranscriptTurn | null = null;
	let awaitingToolCall = false;

	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index];
		if (entry === undefined) continue;
		// A reconnect hole breaks continuity even when its cursor was hidden.
		// Don't carry an opener or a pending tool call across missing history.
		if (index === gapIndex) {
			open = null;
			awaitingToolCall = false;
		}
		if (entry.kind === "user") {
			if (open !== null && awaitingToolCall) {
				open.end = index;
				continue;
			}
			open = {
				key: entry.id,
				opensWithUserRow: true,
				start: index,
				end: index,
			};
			turns.push(open);
			awaitingToolCall = false;
			continue;
		}
		if (open === null) {
			open = {
				key: entry.id,
				opensWithUserRow: false,
				start: index,
				end: index,
			};
			turns.push(open);
		} else {
			open.end = index;
		}

		if (isHarnessPreambleNotice(entry)) continue;
		if (entry.kind === "assistant") {
			awaitingToolCall = hasExplicitCallsTools(entry);
		} else if (isExplicitTerminalNotice(entry) || isQuietCloseEntry(entry)) {
			awaitingToolCall = false;
		}
	}
	return turns;
}

/**
 * The row kinds that are STATEMENTS (or transient finished reasoning) rather
 * than work, for the closing-answer scan: a receipt or completed reasoning trace
 * after the answer does not un-close the turn, EXCEPT an unhandled error notice
 * (`severity === "error"` / `session_incident`), which keeps a failed turn open.
 */
const STATEMENT_KINDS: ReadonlySet<string> = new Set([
	"notice",
	"compaction",
	"parent_message",
	"subagent_message",
	"peer_message",
]);

function isUnhandledErrorNotice(entry: TranscriptEntry): boolean {
	if (entry.kind !== "notice") return false;
	const customType = entry.custom_type || entry.details.custom_kind || "";
	return (
		(entry.details.severity === "error" &&
			entryReceiptFamily(entry) !== "job_result") ||
		customType === "session_incident"
	);
}

/**
 * An assistant row that carries words, media or a validated widget: anything the model said, in a
 * turn that did tool work or not.
 *
 * `calls_tools` is deliberately NOT part of this test. The relay stamps it from
 * `bool(message.tool_calls)` on the message that carries the text, so a model
 * message that answers and calls tools in one step arrives with both; treating
 * those rows as narration folded the answer into the bar along with the work it
 * introduced. A tool-only message carries no text at all
 * (`isBlankAssistantEntry`), so the calls still fold: the bar stands for the
 * calls, never for the words.
 *
 * Not gated on `final` / `text_complete`: a prefix the relay cut is still the
 * reader's text, and a bar that swallowed it would read as a lost message.
 * The relay web client keeps the same rows on screen (`isFinalResponse`,
 * `condense-segments.ts` in local-operator).
 */
const isAssistantProse = (entry: DisplayTranscriptEntry): boolean =>
	entry.kind === "assistant" &&
	(entry.text.trim().length > 0 ||
		entry[LIVE_INLINE_UI] !== undefined ||
		entry.images.length > 0 ||
		(entry.files?.length ?? 0) > 0);

/** A validated widget row: it surfaces from a latched bar even when it was
 *  blank at the condense moment, calls or no calls (same rule as the prose). */
const isWidgetHandover = (entry: DisplayTranscriptEntry): boolean =>
	entry.kind === "assistant" && entry[LIVE_INLINE_UI] !== undefined;

/** Rows that stay on screen outside any collapsed tool group: visible media
 *  artifacts, reader-run `!cmd` (`user_run`), unhandled error notices, the
 *  reader's own messages (`user` / `steer` on the parent; the operator's
 *  `parent_message {actor: "operator"}` row on a child — the same human's
 *  words, which the pending "You" echo hands over to and which must therefore
 *  never vanish into "Working…"; agent review round 3, M5) and the agent's
 *  prose — in every turn, active or settled. Failed, error, interrupted, and refused tool calls,
 *  plus mid-turn context `compaction` rows, are DELIBERATELY NOT excluded here:
 *  they roll up cleanly inside their tool group and never split it (standalone
 *  post-answer `/compact` rows still stay visible because `STATEMENT_KINDS`
 *  keeps the closing answer settled and a compaction-only stretch has zero
 *  foldable tools; `quietGroupsOf` still breaks on `compaction`). */
export function staysVisibleOutsideTurnBar(entry: TranscriptEntry): boolean {
	if (isUnhandledErrorNotice(entry)) return true;
	if (entry.kind === "user" || entry.kind === "steer") return true;
	if (isOperatorReceipt(entry)) return true;
	if (isAssistantProse(entry)) return true;
	if (entry.kind === "tool") {
		if (entry.details.user_run === true) return true;
		if (isMediaArtifactTool(entry)) return true;
	}
	return false;
}

/** Whether `entry` may sit inside a condensed tool-group stretch.
 *  Visible boundaries (prose, media artifacts, `user`/`steer`, `user_run`,
 *  error/warning notices, settled `ask` records, unstamped parent/subagent
 *  launches, unknown future kinds) return `false` so chronology stays exact and
 *  nothing user-facing is ever hidden. Mid-turn `compaction` markers roll into
 *  an enclosing tool stretch rather than splitting consecutive tool calls. */
function isToolGroupMemberCandidate(entry: TranscriptEntry): boolean {
	if (staysVisibleOutsideTurnBar(entry)) return false;
	if (isFoldableToolEntry(entry)) return true;
	if (isQuietTurnTool(entry)) return true;
	if (isFoldReceiptEntry(entry)) return true;
	if (entry.kind === "reasoning") return true;
	if (entry.kind === "compaction") return true;
	if (isBlankAssistantEntry(entry)) return true;
	return false;
}

function isUnsettledToolState(state: TranscriptEntry["tool_state"]): boolean {
	return state === "composing" || state === "queued" || state === "running";
}

/**
 * The index of the turn's closing row, or `null` when the turn has none.
 *
 * Eligible closings:
 *  - a completed assistant message (`entryComplete`, handover content,
 *    and not declaring owed `calls_tools`);
 *  - a settled `no_reply` quiet-turn close (`isQuietCloseEntry`) when no
 *    unhandled error notice ended the turn.
 * Completed `reasoning` traces are skipped like statements; an active streaming
 * `reasoning` row (`final === false`) blocks condensing so a thinking turn stays open.
 */
function closingAnswerIndex(
	entries: readonly TranscriptEntry[],
	bodyStart: number,
	end: number,
): number | null {
	// Without an opening user row, the first visible row can itself be the
	// complete answer to an invocation whose only receipt was hidden.
	for (let index = end; index >= bodyStart; index -= 1) {
		const entry = entries[index];
		if (entry === undefined) continue;
		if (isUnhandledErrorNotice(entry)) return null;
		if (entry.kind === "reasoning") {
			if (!entry.final || entry.invocation_start === true) return null;
			continue;
		}
		if (STATEMENT_KINDS.has(entry.kind)) {
			// A new idle invocation receipt opens a fresh execution run; an
			// earlier closing answer before it must not mark this invocation closed.
			if (entry.invocation_start === true) return null;
			continue;
		}
		if (isQuietCloseEntry(entry)) return index + 1;
		// A row that also requests tools is mid-work prose, not the turn's closing
		// answer: the calls it declares still have to run and be answered. Pinning
		// it (`isAssistantProse`) must not close the turn.
		return isAssistantProse(entry) &&
			entryComplete(entry) &&
			!hasExplicitCallsTools(entry)
			? index
			: null;
	}
	return null;
}

/* --------------------------------------------------------------------- bars */

/** One read/tool image reference carried on a condensed tool-group bar so the
 *  collapsed bar renders a compact thumbnail preview strip and expanding reveals
 *  the full images under their `Read` calls. */
export interface ToolGroupImageRef {
	entryId: string;
	index: number;
	mimeType: string;
}

/**
 * What a condensed tool-group bar says (frozen into the latch once settled).
 * `steps` and `durationS` count the non-quiet foldable tool calls; `durationS`
 * is the tools' own summed seconds when known. `intents`, `activeTool`,
 * `singleFamily`, `partial`, `images`, and `initialElapsedS` feed
 * `buildToolGroupHeader`, the collapsed thumbnail strip, and the `>= 10s` live
 * elapsed timer without re-scanning rows in React.
 */
export interface TurnBarFacts {
	/** Foldable tool rows behind the bar; 0 renders receipt/fallback copy. */
	steps: number;
	/** Summed tool seconds behind the bar; under one second renders no duration
	 *  clause (the kit's "never a 0s claim" rule). */
	durationS: number;
	/** Internal count of failed tool actions (kept for model/diagnostics; NEVER
	 *  painted as a tally or badge on the collapsed bar per operator ruling). */
	failed?: number;
	/** Optional flag when the turn included a mid-turn `steer` or steered user row. */
	steered?: boolean;
	/** Chronologically deduplicated normalized model intents observed in this group. */
	intents?: readonly string[];
	/** Active executing/unsettled tool facts while `segmentActive === true`. */
	activeTool?: ActiveToolFacts | null;
	/** Present when every foldable tool in the group shares ONE action family. */
	singleFamily?: SingleActionFamily | null;
	/** True when earlier rows of a head-cut stretch may have been dropped by the window. */
	partial?: boolean;
	/** Display name for a single incoming peer/bridge receipt group. */
	receiptSender?: string | null;
	/** Fallback label for a 0-tool receipt group. */
	label?: string | null;
	/** Picture-only tool images rolled into this group for the collapsed thumbnail strip. */
	images?: readonly ToolGroupImageRef[];
	/** Seed elapsed seconds (settled sum + max running) for anchoring the live timer. */
	initialElapsedS?: number;
}

/**
 * What the latch remembers about a settled tool-group bar: the facts it froze
 * with and the exact row ids / canonical keys it stands for.
 */
export interface LatchedTurn {
	facts: TurnBarFacts;
	hiddenIds: readonly string[];
	/** `canonicalRowKey` of every span row, surviving `tc-<call>` → `<msg>:<call>` handoffs. */
	canonicalIds?: readonly string[];
	spanEndKey?: string;
}

/** One condensed tool-group bar, as `condensePlan` emitted it. Used by
 *  `groupContainment` and `revealTarget` so multi-segment turns map each bar
 *  independently to its own member rows. */
export interface BarView {
	key: string;
	barId: string;
	facts: TurnBarFacts;
	hiddenIds: readonly string[];
	canonicalIds: readonly string[];
	segmentActive: boolean;
	turnActive: boolean;
}

/** One row of the rendered transcript list. A bar's id is the a11y builder's
 *  (`turn-bar-<key>` for a user turn's primary bar, `fold-bar-<key>` for
 *  subsequent or head-cut tool groups), so the list's key, the measured-height
 *  key and the testID a flow selects are ONE string rather than three spellings. */
export type TranscriptItem =
	| {
			kind: "entry";
			id: string;
			entry: TranscriptEntry;
			/** True on an opening `user` row whose finished turn's primary bar is
			 *  collapsed, clamping its image strip until the bar opens. */
			condensed?: boolean;
			/** True when this `user` row opens a new exchange turn (for `16 pt` turn spacing). */
			opensTurn?: boolean;
			/** True on a member row emitted under an OPEN bar or `QuietGroupBar`.
			 *  The reader's tap already disclosed it, so no second pass may re-fold it. */
			inOpenGroup?: boolean;
			/** True on a flat entry emitted from a split invocation tail (e.g. an
			 *  active wake thinking before tool #1, or a 0-tool answering wake
			 *  before prose) so `groupPlan` never absorbs it into the preceding
			 *  `QuietGroupBar`. */
			breaksQuietGroup?: boolean;
			/** True when this entry belongs to a still-active invocation tail
			 *  (an active split wake waiting before tool #1, or a disclosed member
			 *  of an expanded active bar), keeping a preceding `QuietGroupBar`
			 *  open so a quiet close merges into the same group cleanly. */
			activeTailBoundary?: boolean;
	  }
	| {
			kind: "bar";
			id: string;
			/** Stable key for expansion & latch (`turn.key` for a turn's first tool
			 *  group, or `fold:<firstToolCanonicalKey>` for subsequent/head-cut groups). */
			turnKey: string;
			facts: TurnBarFacts;
			/** The reader has this bar open: its member rows render flat directly below. */
			expanded: boolean;
			/** The opening user row's first line, for the bar's accessible name. */
			headline: string;
			/** True when THIS bar is the live pulsing tail of an active turn. */
			segmentActive: boolean;
			/** True while the enclosing turn is still in flight (even if this earlier
			 *  bar already settled before mid-turn prose/media/steer). */
			turnActive: boolean;
	  }
	| {
			kind: "fold";
			id: string;
			foldKey: string;
			fold: FoldRun;
			expanded: boolean;
			/** True when this fold belongs to the currently active/live turn. */
			liveTurn: boolean;
	  }
	| {
			kind: "group";
			id: string;
			/** The group's `qg:<first row id>` — the key the latch and the reader's
			 *  expansion are held by (see `QuietGroup`). */
			groupKey: string;
			group: QuietGroup;
			/** The reader has this group open: the bar renders its own open state
			 *  and the member rows are back in the list. */
			expanded: boolean;
	  };

/** One turn, as the plan rendered it — the unit the jitter test compares. */
export interface TurnView {
	key: string;
	condensed: boolean;
	/** The turn's primary bar facts when condensed, else `null`. */
	bar: TurnBarFacts | null;
	/** The ids of every item this turn contributes, in order. */
	itemIds: string[];
	/** The row ids hidden by tool-group bars in this turn. */
	hiddenIds: readonly string[];
}

export interface CondenseInput {
	entries: readonly TranscriptEntry[];
	/** The invocation has opened, but none of its rows are visible yet. */
	pendingInvocationStart?: boolean;
	/** Cut between displayed entries, including during silent auto-fill. */
	gapIndex?: number;
	/** Bar keys the reader has opened — plus the capture hook's own keys (`parseExpandHook`). */
	expanded: ReadonlySet<string>;
	/** The latch from the previous pass; settled bars recorded here stay frozen. */
	latch: ReadonlyMap<string, LatchedTurn>;
	/** Whether a turn is currently running (`projection !== null && turnRunning(projection)`).
	 *  Defaults to `true` when omitted so callers without session state treat the
	 *  newest turn as active until its closing answer settles or a newer turn starts. */
	live?: boolean;
	/** Optional session ID so owner-certified `details.peer_cycle` stretches yield
	 *  cleanly to `groupPlan` (`QuietGroupBar`) instead of being absorbed as a tool bar. */
	sessionId?: string;
}

export interface CondensePlan {
	items: TranscriptItem[];
	/** The same history cut in item coordinates, for the quiet-group pass. */
	gapItemIndex: number;
	turns: TurnView[];
	/** Every condensed tool-group bar emitted in this pass, in order. */
	bars: BarView[];
	/** The latch, extended with every structurally closed settled bar in THIS pass. */
	latch: ReadonlyMap<string, LatchedTurn>;
	/**
	 * What the NEWEST turn paints for "this turn is live", so a host can add ONE
	 * indicator exactly when nothing else carries it (`TranscriptList`'s live tail
	 * bar) instead of guessing from row kinds and drifting from what the plan
	 * actually draws.
	 *
	 *  - `active`: the turn is in flight (newest, session live, no settled closing
	 *    answer or an unsettled tool).
	 *  - `carried`: an active turn that already paints a live carrier — a bar with
	 *    `segmentActive` (shimmer + clock), or answer text still streaming at the
	 *    tail. A running tool, the gap between tools, a reasoning-only phase (the
	 *    live thinking bar) and a streaming answer are carried; the first-token
	 *    wait, and prose that has finished but declares `calls_tools` (the gap
	 *    before the first call lands), are not.
	 */
	newestTurn: { active: boolean; carried: boolean };
}

/**
 * Single-tier tool-group condensing: condenses every maximal contiguous tool
 * stretch immediately from tool #1 — both while a turn is active AND once
 * settled — with zero two-tier `FoldBar`-inside-`TurnBar` nesting.
 *
 * Chronology & visibility invariants:
 *   - Assistant prose/media/widgets (`isAssistantProse`), `user`/`steer` rows,
 *     media-artifact generation tools, bang-mode `user_run` commands, error &
 *     warning notices, settled `ask` records, unstamped launches, and unknown
 *     future kinds ALWAYS stay visible outside tool groups.
 *   - Failed, error, interrupted, and refused tool calls, plus mid-turn context
 *     `compaction` rows, ALWAYS roll up inside their tool group and never split
 *     it (standalone post-answer `/compact` rows stay visible outside groups).
 *   - Consecutive `peer_message`/wake/hub/bridge quiet-group stretches (`>= 2`
 *     quiet triggers) and certified `peer_cycle` spans yield cleanly to `groupPlan`
 *     (`QuietGroupBar`).
 *   - Three-state tense semantics:
 *       1. `segmentActive === true` → live pulsing tail (active intent + shimmer + >=10s timer)
 *       2. `segmentActive === false && turnActive === true` → earlier settled group
 *          inside a still-running turn (dimmed, keeps present-tense latest intent)
 *       3. `turnActive === false` → finished turn (dimmed, strictly past tense)
 *   - Once a bar is settled AND structurally closed (newer turn exists, closing
 *     answer settled, or followed by a visible boundary), its facts and hidden
 *     span freeze into `latch` so transport-cap regressions and capped-tail
 *     sliding windows never un-condense or mutate it.
 */
export function condensePlan(input: CondenseInput): CondensePlan {
	const { entries, gapIndex = -1 } = input;
	const turns = transcriptTurns(entries, gapIndex);
	let gapItemIndex = -1;
	const latch = new Map(input.latch);
	const items: TranscriptItem[] = [];
	const views: TurnView[] = [];
	const allBars: BarView[] = [];

	const live = input.live ?? true;
	// A trailing hidden opener owns the first-token wait, even on an empty
	// display. No earlier bar or answer can carry this invocation's progress.
	const pendingTail =
		input.pendingInvocationStart || gapIndex === entries.length;
	const newestTurn = { active: pendingTail && live, carried: false };

	// Owner-certified single-receipt peer cycles yield to `groupPlan` (`QuietGroupBar`).
	const certifiedIds = new Set<string>();
	if (input.sessionId) {
		const rawItems: TranscriptItem[] = entries.map((entry) => ({
			kind: "entry",
			id: entry.id,
			entry,
		}));
		for (const cert of certifiedPeerCycleGroups(
			rawItems,
			input.sessionId,
			gapIndex,
		)) {
			for (const id of cert.rowIds) certifiedIds.add(id);
		}
	}

	turns.forEach((turn, turnIndex) => {
		if (turn.start === gapIndex) gapItemIndex = items.length;
		const isNewestTurn = !pendingTail && turnIndex === turns.length - 1;
		const bodyStart = turn.opensWithUserRow ? turn.start + 1 : turn.start;
		const closing = closingAnswerIndex(entries, bodyStart, turn.end);
		let hasUnsettledToolInTurn = false;
		for (let at = turn.start; at <= turn.end; at += 1) {
			const row = entries[at];
			if (
				row !== undefined &&
				isFoldableToolEntry(row) &&
				isUnsettledToolState(row.tool_state)
			) {
				hasUnsettledToolInTurn = true;
				break;
			}
		}
		// A turn is active iff it is the newest turn, the session is live, and the
		// turn has not finished with a settled closing answer (or still has an
		// unsettled tool call).
		const turnActive =
			isNewestTurn && live && (hasUnsettledToolInTurn || closing === null);

		const opening = turn.opensWithUserRow ? entries[turn.start] : undefined;
		const headline = opening !== undefined ? turnHeadline(opening.text) : "";

		// First and latest post-opening invocation boundaries inside this turn
		// (`-1` when none). A new invocation begins at any `invocation_start: true`
		// row, or at the first non-blank row after a settled `no_reply` quiet
		// close (`isQuietCloseEntry`) on older/mixed relays.
		//   - `firstInvocationStartAt`: any stretch at/after this index belongs to
		//     a wake/background invocation and NEVER claims `turn.key`, preventing
		//     hours-old timer-anchor reuse across reasoning-only or tail-capped
		//     turns.
		//   - `latestInvocationStartAt`: any stretch ending strictly before this
		//     index belongs to an earlier finished invocation (even across prose)
		//     and renders in calm past tense rather than dimmed present tense.
		let firstInvocationStartAt = -1;
		let latestInvocationStartAt = -1;
		let prevNonBlankInTurn: TranscriptEntry | undefined;
		for (let at = bodyStart; at <= turn.end; at += 1) {
			const row = entries[at];
			if (row === undefined) continue;
			const isBlank = isBlankAssistantEntry(row);
			const startsAfterQuietClose =
				!isBlank &&
				prevNonBlankInTurn !== undefined &&
				isQuietCloseEntry(prevNonBlankInTurn);
			if (row.invocation_start === true || startsAfterQuietClose) {
				if (firstInvocationStartAt === -1) firstInvocationStartAt = at;
				latestInvocationStartAt = at;
			}
			if (!isBlank) {
				prevNonBlankInTurn = row;
			}
		}

		const bodyItems: TranscriptItem[] = [];
		const turnBars: BarView[] = [];
		const primaryLatch = turn.opensWithUserRow
			? latch.get(turn.key)
			: undefined;
		const primaryHiddenSet =
			primaryLatch !== undefined
				? new Set<string>([
						...primaryLatch.hiddenIds,
						...(primaryLatch.canonicalIds ?? []),
					])
				: null;

		const filterSurfacedWidgets = (
			latched: LatchedTurn,
		): { hiddenIds: readonly string[]; canonicalIds: readonly string[] } => {
			const widgetIds = new Set<string>();
			for (let at = bodyStart; at <= turn.end; at += 1) {
				const row = entries[at];
				if (row !== undefined && isWidgetHandover(row)) {
					widgetIds.add(row.id);
					widgetIds.add(canonicalRowKey(row));
				}
			}
			const canonical = latched.canonicalIds ?? latched.hiddenIds;
			if (widgetIds.size === 0) {
				return { hiddenIds: latched.hiddenIds, canonicalIds: canonical };
			}
			const hiddenIds: string[] = [];
			const canonicalIds: string[] = [];
			for (let i = 0; i < latched.hiddenIds.length; i += 1) {
				const id = latched.hiddenIds[i];
				const canon = canonical[i] ?? id;
				if (
					id !== undefined &&
					!widgetIds.has(id) &&
					(canon === undefined || !widgetIds.has(canon))
				) {
					hiddenIds.push(id);
					if (canon !== undefined) canonicalIds.push(canon);
				}
			}
			return { hiddenIds, canonicalIds };
		};

		// Map canonical keys in the current turn to their current wire `entry.id`
		// so a latched bar refreshes ephemeral live `tc-<call>` IDs to durable
		// `<msg>:<call>` IDs in `barView.hiddenIds` and `facts.images[].entryId`
		// without changing frozen counts, duration, or slid-off entries.
		const currentIdByCanonical = new Map<string, string>();
		for (let at = bodyStart; at <= turn.end; at += 1) {
			const row = entries[at];
			if (row !== undefined) {
				currentIdByCanonical.set(canonicalRowKey(row), row.id);
			}
		}

		const emitLatchedBar = (
			barKey: string,
			barId: string,
			latched: LatchedTurn,
		): BarView => {
			const { hiddenIds: rawHiddenIds, canonicalIds } =
				filterSurfacedWidgets(latched);
			const idRemap = new Map<string, string>();
			const refreshedHiddenIds = rawHiddenIds.map((oldId, index) => {
				const canon = canonicalIds[index] ?? oldId;
				const freshId = currentIdByCanonical.get(canon) ?? oldId;
				if (freshId !== oldId) {
					idRemap.set(oldId, freshId);
				}
				return freshId;
			});

			let refreshedFacts = latched.facts;
			if (
				idRemap.size > 0 &&
				latched.facts.images !== undefined &&
				latched.facts.images.length > 0
			) {
				let changed = false;
				const nextImages = latched.facts.images.map((img) => {
					const mapped = idRemap.get(img.entryId);
					if (mapped !== undefined && mapped !== img.entryId) {
						changed = true;
						return { ...img, entryId: mapped };
					}
					return img;
				});
				if (changed) {
					refreshedFacts = { ...latched.facts, images: nextImages };
				}
			}

			// Upgrade stored latch wire IDs after live -> durable handoff so later
			// capped-window frames retain durable IDs once rows slide off the tail.
			if (idRemap.size > 0) {
				const nextLatchHidden = latched.hiddenIds.map(
					(oldId) => idRemap.get(oldId) ?? oldId,
				);
				latch.set(barKey, {
					...latched,
					facts: refreshedFacts,
					hiddenIds: nextLatchHidden,
				});
			}

			const open = input.expanded.has(barKey);
			bodyItems.push({
				kind: "bar",
				id: barId,
				turnKey: barKey,
				facts: refreshedFacts,
				expanded: open,
				headline,
				segmentActive: false,
				turnActive: false,
			});
			const barView: BarView = {
				key: barKey,
				barId,
				facts: refreshedFacts,
				hiddenIds: refreshedHiddenIds,
				canonicalIds,
				segmentActive: false,
				turnActive: false,
			};
			turnBars.push(barView);
			allBars.push(barView);
			return barView;
		};

		let primaryBarEmitted = false;
		if (primaryLatch !== undefined && primaryHiddenSet !== null) {
			// Check whether any member of the frozen primary span survives in this frame.
			// When the capped tail window has slid past the entire span while pinning
			// the opening user row (`u00`), emit the frozen bar immediately after `u00`.
			let anyPresent = false;
			for (let at = bodyStart; at <= turn.end; at += 1) {
				const row = entries[at];
				if (
					row !== undefined &&
					!isWidgetHandover(row) &&
					(primaryHiddenSet.has(row.id) ||
						primaryHiddenSet.has(canonicalRowKey(row)))
				) {
					anyPresent = true;
					break;
				}
			}
			if (!anyPresent) {
				emitLatchedBar(turn.key, turnBarId(turn.key), primaryLatch);
				primaryBarEmitted = true;
			}
		}

		type CandidateItem = { index: number; entry: TranscriptEntry };
		let pending: CandidateItem[] = [];

		/** Find maximal sub-spans in `slice` that `groupPlan` will genuinely turn
		 *  into a `QuietGroupBar`: contiguous `breaksPeerRun`-free stretches with
		 *  >= 2 quiet triggers, anchored at their FIRST quiet trigger so preceding
		 *  foldable tools keep their own tool-group bar and never retroactively
		 *  dissolve when peers arrive mid-turn. */
		const quietGroupSpansIn = (
			slice: readonly CandidateItem[],
		): Array<{ from: number; to: number }> => {
			const spans: Array<{ from: number; to: number }> = [];
			let i = 0;
			while (i < slice.length) {
				const item = slice[i];
				if (item === undefined || breaksPeerRun(item.entry)) {
					i += 1;
					continue;
				}
				const runStart = i;
				let triggers = 0;
				let firstTrigger = -1;
				while (i < slice.length) {
					const cur = slice[i];
					if (cur === undefined || breaksPeerRun(cur.entry)) break;
					// A non-quiet-trigger invocation boundary (e.g. a hidden wake
					// stamping `invocation_start: true` directly on a tool row) starts
					// its own standalone invocation rather than joining a quiet group.
					if (
						i > runStart &&
						cur.entry.invocation_start === true &&
						quietTriggerFamilyOf(cur.entry) === null
					) {
						break;
					}
					if (quietTriggerFamilyOf(cur.entry) !== null) {
						if (firstTrigger === -1) firstTrigger = i;
						triggers += 1;
					}
					i += 1;
				}
				if (triggers >= 2 && firstTrigger >= runStart) {
					spans.push({ from: firstTrigger, to: i - 1 });
				}
			}
			return spans;
		};

		/** Find every internal invocation boundary index inside `slice` (strictly
		 *  after the first non-blank row), in ascending order.
		 *
		 *  Core stamps `invocation_start: true` on the first row of each new idle
		 *  execution invocation (wake, hidden wake, monitor prompt, peer message,
		 *  job result) and omits it on mid-turn `busy=true` steers/courtesy wakes.
		 *  A settled `no_reply` row (`isQuietCloseEntry`, requiring `done` and no
		 *  error) also marks a quiet close so the next non-blank row opens a new
		 *  invocation. Leading blank assistant rows are skipped so a split never
		 *  leaves a blank-only prefix. */
		const invocationBoundariesIn = (
			slice: readonly CandidateItem[],
		): Array<{ index: number; fromQuietClose: boolean }> => {
			let firstNonBlank = 0;
			while (firstNonBlank < slice.length) {
				const item = slice[firstNonBlank];
				if (item === undefined || !isBlankAssistantEntry(item.entry)) break;
				firstNonBlank += 1;
			}
			const boundaries: Array<{ index: number; fromQuietClose: boolean }> = [];
			let lastNonBlank = slice[firstNonBlank]?.entry;
			for (let i = firstNonBlank + 1; i < slice.length; i += 1) {
				const cur = slice[i];
				if (cur === undefined) continue;
				const isBlank = isBlankAssistantEntry(cur.entry);
				const isInvocationStart = cur.entry.invocation_start === true;
				const prevClosedQuietly =
					!isBlank &&
					lastNonBlank !== undefined &&
					isQuietCloseEntry(lastNonBlank);
				if (isInvocationStart || prevClosedQuietly) {
					boundaries.push({ index: i, fromQuietClose: prevClosedQuietly });
				}
				if (!isBlank) {
					lastNonBlank = cur.entry;
				}
			}
			return boundaries;
		};

		const emitToolStretch = (
			batch: readonly CandidateItem[],
			options: {
				priorInvocation?: boolean;
				isSplitTail?: boolean;
				activeSplitTail?: boolean;
			} = {},
		) => {
			if (batch.length === 0) return;
			const explicitPriorInvocation = options.priorInvocation === true;
			const isSplitTail = options.isSplitTail === true;
			const activeSplitTail = options.activeSplitTail === true;

			// Trim leading and trailing zero-size blank assistant rows so streaming
			// anchors stay in place outside the bar while interleaved blank rows
			// (injected by live fold between tool batches) stay inside the group for
			// live/reload parity.
			let firstNonBlank = 0;
			while (firstNonBlank < batch.length) {
				const candidate = batch[firstNonBlank];
				if (
					candidate === undefined ||
					!isBlankAssistantEntry(candidate.entry)
				) {
					break;
				}
				firstNonBlank += 1;
			}
			let lastNonBlank = batch.length - 1;
			while (lastNonBlank >= firstNonBlank) {
				const candidate = batch[lastNonBlank];
				if (
					candidate === undefined ||
					!isBlankAssistantEntry(candidate.entry)
				) {
					break;
				}
				lastNonBlank -= 1;
			}

			for (let i = 0; i < firstNonBlank; i += 1) {
				const item = batch[i];
				if (item === undefined) continue;
				bodyItems.push({ kind: "entry", id: item.entry.id, entry: item.entry });
			}

			if (firstNonBlank <= lastNonBlank) {
				const trimmed = batch.slice(firstNonBlank, lastNonBlank + 1);
				const firstTrimmed = trimmed[0];
				const lastTrimmed = trimmed[trimmed.length - 1];
				const trimmedEntries = trimmed.map((item) => item.entry);
				const segStart = firstTrimmed?.index ?? 0;
				const segEnd = lastTrimmed?.index ?? segStart;
				// A prior invocation — either split ahead of a newer wake in the same
				// batch or preceding a later `invocation_start` across prose — is
				// already finished: render it in calm past tense (`Worked for …`),
				// never dimmed present-tense or shimmering.
				const priorInvocation =
					explicitPriorInvocation ||
					(latestInvocationStartAt !== -1 && segEnd < latestInvocationStartAt);
				const barTurnActive = priorInvocation ? false : turnActive;

				const foldableTools = trimmedEntries.filter(isFoldableToolEntry);
				const firstTool = foldableTools[0];
				const isStandaloneCalmAsk =
					trimmedEntries.length === 1 &&
					firstTool !== undefined &&
					isCalmAskTool(firstTool);

				let isTailOfTurn = !priorInvocation;
				if (isTailOfTurn) {
					for (let after = segEnd + 1; after <= turn.end; after += 1) {
						const next = entries[after];
						if (next !== undefined && !isBlankAssistantEntry(next)) {
							isTailOfTurn = false;
							break;
						}
					}
				}
				// THE LIVE THINKING PHASE IS THE TURN BAR, NOT A FLAT ROW. While the
				// newest turn is in flight and its tail is nothing but the model's
				// reasoning (no tool call yet), the one live indicator is the same bar
				// the tools get — shimmering `Thinking`, the `>= 10s` clock and the
				// chevron, opening onto the reasoning — so it settles into the grouped
				// bar when the first call lands instead of a static `◇ Thinking ▸` row
				// standing beside a second, separate loading indicator (operator: "the
				// UI where thinking has the shimmering and then updates to the grouped
				// style with right chevron"). Only at the live tail: a reasoning stretch
				// the turn has moved past has no present tense to show, so it stays the
				// flat disclosure. Same primary key as the bar it grows into.
				const liveThinkingRow =
					firstTool === undefined &&
					barTurnActive &&
					isTailOfTurn &&
					trimmedEntries.every(
						(row) => row.kind === "reasoning" || isBlankAssistantEntry(row),
					)
						? trimmedEntries.find((row) => row.kind === "reasoning")
						: undefined;
				const barAnchor = firstTool ?? liveThinkingRow;

				if (barAnchor === undefined || isStandaloneCalmAsk) {
					// Zero foldable tools (standalone reasoning, single receipt, or
					// standalone compaction) OR a lone standalone non-error `ask` tool
					// call: emit flat at depth 0 so `TranscriptRow` renders the calm
					// disclosure directly instead of wrapping it in a TurnBar (MAJOR-1).
					// When emitted from a split invocation tail (e.g. an active wake
					// thinking before tool #1, or a 0-tool answering wake before prose),
					// mark it `breaksQuietGroup` so `groupPlan` never absorbs it into
					// the preceding `QuietGroupBar` (and `activeTailBoundary` while live
					// so the preceding group stays unlatched until a settled boundary).
					for (const row of trimmedEntries) {
						bodyItems.push({
							kind: "entry",
							id: row.id,
							entry: row,
							...(isSplitTail ? { breaksQuietGroup: true } : {}),
							...(activeSplitTail ? { activeTailBoundary: true } : {}),
						});
					}
				} else {
					// A wake/post-opening invocation (at/after `firstInvocationStartAt`
					// or split behind a prior prefix) NEVER steals `turn.key` — even
					// when the opening user turn had only reasoning/prose or the tail
					// cap slid earlier wakes off — so `syncSegmentStartAnchors` always
					// starts a fresh clock on `fold:<canonicalRowKey>` rather than
					// inheriting an hours-old anchor from `turn.key`.
					const inPostOpeningInvocation =
						firstInvocationStartAt !== -1 && segStart >= firstInvocationStartAt;
					const usesPrimarySlot =
						!isSplitTail &&
						!inPostOpeningInvocation &&
						turn.opensWithUserRow &&
						!primaryBarEmitted &&
						!latch.has(turn.key);
					const barKey = usesPrimarySlot
						? turn.key
						: `fold:${canonicalRowKey(barAnchor)}`;
					const barId = usesPrimarySlot
						? turnBarId(turn.key)
						: foldBarId(barKey);
					const existingLatch = latch.get(barKey);

					if (existingLatch !== undefined) {
						if (usesPrimarySlot) primaryBarEmitted = true;
						emitLatchedBar(barKey, barId, existingLatch);
						if (input.expanded.has(barKey)) {
							for (const row of trimmedEntries) {
								bodyItems.push({
									kind: "entry",
									id: row.id,
									entry: row,
									inOpenGroup: true,
								});
							}
						}
					} else {
						if (usesPrimarySlot) primaryBarEmitted = true;
						// A witnessed opener (including one inherited from a hidden
						// notice) proves the first stretch wasn't cut by the page.
						const partial =
							!turn.opensWithUserRow &&
							segStart === 0 &&
							firstInvocationStartAt !== 0;
						const hasUnsettledHere = foldableTools.some((e) =>
							isUnsettledToolState(e.tool_state),
						);
						const segmentActive =
							barTurnActive && (hasUnsettledHere || isTailOfTurn);
						const barFacts = factsOverRows(trimmedEntries, {
							partial,
							includeLive: segmentActive,
						});
						const hiddenIds = trimmedEntries.map((row) => row.id);
						const canonicalIds = trimmedEntries.map(canonicalRowKey);
						const structurallyClosed =
							priorInvocation ||
							!isNewestTurn ||
							closing !== null ||
							!isTailOfTurn;

						// Freeze settled, structurally closed bars into the latch so
						// transport-cap regressions and sliding windows never un-condense
						// or rewrite them. An in-progress `!live` dip before any closing
						// answer or boundary stays unlatched so the next tool merges back
						// into the same bar seamlessly.
						if (
							!barTurnActive &&
							!segmentActive &&
							!hasUnsettledHere &&
							structurallyClosed &&
							!touchesGap(
								batch[0]?.index ?? segStart,
								batch.at(-1)?.index ?? segEnd,
								gapIndex,
							)
						) {
							latch.set(barKey, {
								facts: barFacts,
								hiddenIds,
								canonicalIds,
							});
						}

						const open = input.expanded.has(barKey);
						bodyItems.push({
							kind: "bar",
							id: barId,
							turnKey: barKey,
							facts: barFacts,
							expanded: open,
							headline,
							segmentActive,
							turnActive: barTurnActive,
						});
						const barView: BarView = {
							key: barKey,
							barId,
							facts: barFacts,
							hiddenIds,
							canonicalIds,
							segmentActive,
							turnActive: barTurnActive,
						};
						turnBars.push(barView);
						allBars.push(barView);

						if (open) {
							for (const row of trimmedEntries) {
								bodyItems.push({
									kind: "entry",
									id: row.id,
									entry: row,
									inOpenGroup: true,
									...(segmentActive ? { activeTailBoundary: true } : {}),
								});
							}
						}
					}
				}
			}

			for (
				let i = Math.max(firstNonBlank, lastNonBlank + 1);
				i < batch.length;
				i += 1
			) {
				const item = batch[i];
				if (item === undefined) continue;
				bodyItems.push({ kind: "entry", id: item.entry.id, entry: item.entry });
			}
		};

		/** Emit a non-quiet-group sub-slice as tool stretches, splitting at EVERY
		 *  internal `invocation_start` / `isQuietCloseEntry` boundary so multiple
		 *  hidden wakes, `monitor_prompt`s, `job_result`s, or mixed prefixes keep
		 *  distinct `TurnBar`s with identical live vs reload output. */
		const emitNonQuietSubSlice = (
			sub: readonly CandidateItem[],
			options: { priorInvocation?: boolean; isSplitTail?: boolean } = {},
		) => {
			if (sub.length === 0) return;
			const boundaries = invocationBoundariesIn(sub);
			if (boundaries.length === 0) {
				emitToolStretch(sub, options);
				return;
			}
			let start = 0;
			for (const boundary of boundaries) {
				emitToolStretch(sub.slice(start, boundary.index), {
					priorInvocation: true,
					isSplitTail: options.isSplitTail === true || start > 0,
				});
				start = boundary.index;
			}
			emitToolStretch(sub.slice(start), {
				priorInvocation: options.priorInvocation,
				isSplitTail: true,
			});
		};

		const emitQuietOrToolBatch = (
			slice: readonly CandidateItem[],
			options: { priorInvocation?: boolean; isSplitTail?: boolean } = {},
		) => {
			const quietSpans = quietGroupSpansIn(slice);
			if (quietSpans.length === 0) {
				emitNonQuietSubSlice(slice, options);
				return;
			}

			let cursor = 0;
			for (const span of quietSpans) {
				if (cursor < span.from) {
					emitNonQuietSubSlice(slice.slice(cursor, span.from), options);
				}
				// Contiguous `breaksPeerRun`-free quiet-receipt stretch (`>= 2` triggers)
				// belongs to `QuietGroupBar` (`groupPlan`).
				for (let i = span.from; i <= span.to; i += 1) {
					const item = slice[i];
					if (item !== undefined) {
						bodyItems.push({
							kind: "entry",
							id: item.entry.id,
							entry: item.entry,
						});
					}
				}
				cursor = span.to + 1;
			}
			if (cursor < slice.length) {
				emitNonQuietSubSlice(slice.slice(cursor), options);
			}
		};

		const isInvocationOutputBoundary = (entry: TranscriptEntry): boolean =>
			isAssistantProse(entry) ||
			isUnhandledErrorNotice(entry) ||
			isExplicitTerminalNotice(entry) ||
			entry.kind === "steer" ||
			isOperatorReceipt(entry) ||
			(entry.kind === "tool" && isMediaArtifactTool(entry));

		const flushPending = (followedByBoundary: boolean) => {
			if (pending.length === 0) return;
			const batch = pending;
			pending = [];

			// Separate a newer active or answering invocation from prior quiet
			// wakes so the current wake never inherits old intents, old elapsed
			// durations, or an hours-old segment timer anchor. Consecutive settled
			// quiet wakes with no active tail and no following output boundary stay
			// merged so `QuietGroupBar` parity is preserved.
			const boundaries = invocationBoundariesIn(batch);
			const latestBoundary = boundaries[boundaries.length - 1];
			if (latestBoundary !== undefined && latestBoundary.index > 0) {
				const splitIdx = latestBoundary.index;
				const fromQuietClose = latestBoundary.fromQuietClose;
				const prefix = batch.slice(0, splitIdx);
				const tail = batch.slice(splitIdx);
				const tailHasUnsettled = tail.some(
					(item) =>
						isFoldableToolEntry(item.entry) &&
						isUnsettledToolState(item.entry.tool_state),
				);
				const tailHasFoldableTools = tail.some((item) =>
					isFoldableToolEntry(item.entry),
				);
				const lastBatchIndex = batch[batch.length - 1]?.index ?? turn.end;
				let tailIsAtTurnEnd = true;
				for (let after = lastBatchIndex + 1; after <= turn.end; after += 1) {
					const next = entries[after];
					if (next !== undefined && !isBlankAssistantEntry(next)) {
						tailIsAtTurnEnd = false;
						break;
					}
				}
				const tailIsActiveTail =
					turnActive && (tailHasUnsettled || tailIsAtTurnEnd);
				let lastNonBlankInTail: TranscriptEntry | undefined;
				for (let i = tail.length - 1; i >= 0; i -= 1) {
					const candidate = tail[i];
					if (
						candidate !== undefined &&
						!isBlankAssistantEntry(candidate.entry)
					) {
						lastNonBlankInTail = candidate.entry;
						break;
					}
				}
				const tailClosesQuietly =
					lastNonBlankInTail !== undefined &&
					isQuietCloseEntry(lastNonBlankInTail);

				const shouldSplit =
					tailIsActiveTail ||
					(!tailClosesQuietly &&
						(followedByBoundary || (fromQuietClose && tailHasFoldableTools)));

				if (shouldSplit) {
					emitQuietOrToolBatch(prefix, { priorInvocation: true });
					emitToolStretch(tail, {
						isSplitTail: true,
						activeSplitTail: tailIsActiveTail,
					});
					return;
				}
			}

			emitQuietOrToolBatch(batch);
		};

		for (let at = bodyStart; at <= turn.end; at += 1) {
			const row = entries[at];
			if (row === undefined) continue;
			if (
				primaryLatch !== undefined &&
				primaryHiddenSet !== null &&
				!isWidgetHandover(row) &&
				(primaryHiddenSet.has(row.id) ||
					primaryHiddenSet.has(canonicalRowKey(row)))
			) {
				flushPending(false);
				if (!primaryBarEmitted) {
					emitLatchedBar(turn.key, turnBarId(turn.key), primaryLatch);
					primaryBarEmitted = true;
				}
				if (input.expanded.has(turn.key)) {
					bodyItems.push({
						kind: "entry",
						id: row.id,
						entry: row,
						inOpenGroup: true,
					});
				}
				continue;
			}
			if (certifiedIds.has(row.id) || !isToolGroupMemberCandidate(row)) {
				flushPending(
					!certifiedIds.has(row.id) && isInvocationOutputBoundary(row),
				);
				bodyItems.push({ kind: "entry", id: row.id, entry: row });
				continue;
			}
			pending.push({ index: at, entry: row });
		}
		flushPending(false);

		if (isNewestTurn) {
			newestTurn.active = turnActive;
			newestTurn.carried =
				turnActive &&
				(turnBars.some((bar) => bar.segmentActive) ||
					tailIsStreamingProse(entries, turn));
		}

		const primaryBar = turnBars.find((bar) => bar.key === turn.key);
		const openingCollapsed =
			opening !== undefined &&
			!turnActive &&
			primaryBar !== undefined &&
			!input.expanded.has(turn.key);

		const turnItemIds: string[] = [];
		if (opening !== undefined) {
			const openingItem: Extract<TranscriptItem, { kind: "entry" }> = {
				kind: "entry",
				id: opening.id,
				entry: opening,
				...(turnIndex > 0 ? { opensTurn: true } : {}),
				...(openingCollapsed ? { condensed: true } : {}),
			};
			items.push(openingItem);
			turnItemIds.push(opening.id);
		}
		for (const item of bodyItems) {
			items.push(item);
			turnItemIds.push(item.id);
		}

		const primaryOrFirstBar = primaryBar ?? turnBars[0] ?? null;
		views.push({
			key: turn.key,
			condensed: turnBars.length > 0,
			bar: primaryOrFirstBar?.facts ?? null,
			itemIds: turnItemIds,
			hiddenIds: turnBars.flatMap((bar) => bar.hiddenIds),
		});
	});

	return {
		items,
		gapItemIndex,
		turns: views,
		bars: allBars,
		latch,
		newestTurn,
	};
}

/**
 * Whether the turn's last painted row is answer text still arriving: assistant
 * prose that has not completed. That growing text is itself the turn's live
 * indicator, so no bar is added beside it. Prose that HAS completed is not: when
 * it declares `calls_tools` (or the answer just finished) nothing on screen moves
 * until the next row lands.
 */
function tailIsStreamingProse(
	entries: readonly TranscriptEntry[],
	turn: TranscriptTurn,
): boolean {
	for (let at = turn.end; at >= turn.start; at -= 1) {
		const row = entries[at];
		if (row === undefined || isBlankAssistantEntry(row)) continue;
		return isAssistantProse(row) && !entryComplete(row);
	}
	return false;
}

function pickActiveToolFacts(
	rows: readonly TranscriptEntry[],
): ActiveToolFacts | null {
	for (let i = rows.length - 1; i >= 0; i -= 1) {
		const row = rows[i];
		if (row && isFoldableToolEntry(row) && row.tool_state === "running") {
			return {
				toolName: row.tool_name,
				intent: normalizeIntent(row.intent),
				displayName: displayToolName(row.tool_name),
				summary: toolRowSummary(row),
			};
		}
	}
	for (let i = rows.length - 1; i >= 0; i -= 1) {
		const row = rows[i];
		if (
			row &&
			isFoldableToolEntry(row) &&
			isUnsettledToolState(row.tool_state)
		) {
			return {
				toolName: row.tool_name,
				intent: normalizeIntent(row.intent),
				displayName: displayToolName(row.tool_name),
				summary: toolRowSummary(row),
			};
		}
	}
	return null;
}

/**
 * Extract the single sender display name when a stretch contains zero foldable
 * tool actions and strictly one receipt row (`peer_message`, non-operator hub
 * receipt, `team_bridge_message`, or non-error `job_result`). Populates
 * `TurnBarFacts.receiptSender` so `buildToolGroupHeader` renders localized
 * `"Message from {name}"` instead of falling back to `"Turn condensed"`.
 */
export function singleReceiptSenderOf(
	rows: readonly TranscriptEntry[],
): string | null {
	let receipt: TranscriptEntry | null = null;
	for (const entry of rows) {
		if (isFoldableToolEntry(entry)) return null;
		if (isOperatorReceipt(entry)) return null;
		const isReceipt =
			isFoldReceiptEntry(entry) ||
			entry.kind === "peer_message" ||
			entry.kind === "subagent_message" ||
			isHubReceipt(entry) ||
			isBridgeReceipt(entry) ||
			isLiveBridgeEcho(entry);
		if (!isReceipt) continue;
		if (receipt !== null) return null;
		receipt = entry;
	}
	if (receipt === null) return null;
	if (isBridgeReceipt(receipt) || isLiveBridgeEcho(receipt)) {
		return bridgeSenderName(receipt);
	}
	if (receipt.kind === "peer_message") {
		return peerSenderName(receipt.details.sender);
	}
	if (isHubReceipt(receipt) || receipt.kind === "subagent_message") {
		return hubLabel(receipt);
	}
	if (
		receipt.kind === "notice" &&
		(receipt.custom_type || receipt.details.custom_kind) === "hub_message"
	) {
		return hubSenderName(receipt);
	}
	if (isCalmJobResultNotice(receipt)) {
		return jobResultLabel(receipt);
	}
	return null;
}

export function factsOverRows(
	rows: readonly TranscriptEntry[],
	options: { partial?: boolean; includeLive?: boolean } = {},
): TurnBarFacts {
	let steps = 0;
	let durationS = 0;
	let settledDurationS = 0;
	let runningMaxS = 0;
	let failed = 0;
	const rawIntents: (string | null | undefined)[] = [];
	const foldableTools: TranscriptEntry[] = [];
	const images: ToolGroupImageRef[] = [];

	for (const entry of rows) {
		if (!isFoldableToolEntry(entry)) continue;
		foldableTools.push(entry);
		steps += 1;
		const elapsed = Math.max(0, entry.elapsed_s);
		durationS += elapsed;
		if (isUnsettledToolState(entry.tool_state)) {
			runningMaxS = Math.max(runningMaxS, elapsed);
		} else {
			settledDurationS += elapsed;
		}
		if (isToolActionFailed(entry)) failed += 1;
		rawIntents.push(entry.intent);
		for (const img of entry.images) {
			images.push({
				entryId: entry.id,
				index: img.index,
				mimeType: img.mime_type,
			});
		}
	}

	const intents = dedupeIntents(rawIntents);
	const singleFamily = detectSingleActionFamily(foldableTools);
	const receiptSender =
		foldableTools.length === 0 ? singleReceiptSenderOf(rows) : null;
	const activeTool = options.includeLive
		? pickActiveToolFacts(foldableTools)
		: null;
	const initialElapsedS = settledDurationS + runningMaxS;

	return {
		steps,
		durationS,
		...(failed > 0 ? { failed } : {}),
		...(intents.length > 0 ? { intents } : {}),
		...(singleFamily !== null ? { singleFamily } : {}),
		...(receiptSender !== null ? { receiptSender } : {}),
		...(options.partial === true ? { partial: true } : {}),
		...(images.length > 0 ? { images } : {}),
		...(options.includeLive ? { activeTool, initialElapsedS } : {}),
	};
}

/**
 * Maintain monotonic start-instant anchors (`ms` epoch) for every active tool
 * group bar so the `>= 10s` live elapsed timer never resets when tools advance
 * within the same group, incorporates already-reported `elapsed_s` on rejoin,
 * and drops anchors cleanly once a group settles.
 */
export function syncSegmentStartAnchors(
	previous: ReadonlyMap<string, number>,
	items: readonly TranscriptItem[],
	nowMs: number,
): Map<string, number> {
	const next = new Map<string, number>();
	for (const item of items) {
		if (item.kind !== "bar" || !item.segmentActive) continue;
		const reportedS = Math.max(
			0,
			item.facts.initialElapsedS ?? item.facts.durationS,
		);
		const seedStartMs = nowMs - reportedS * 1000;
		const existing = previous.get(item.turnKey);
		next.set(
			item.turnKey,
			existing !== undefined ? Math.min(existing, seedStartMs) : seedStartMs,
		);
	}
	return next;
}

/* --------------------------------------------------------------------- copy */

/**
 * The settled bar's primary localized phrase via `buildToolGroupHeader`.
 * Strictly past tense (`Worked for <duration>`, single-family past prose, or
 * `Worked · N steps`), with optional `Steered · ` prefix.
 */
export function barPhrases(facts: TurnBarFacts): string[] {
	const header = buildToolGroupHeader({
		segmentActive: false,
		turnActive: false,
		intents: facts.intents,
		steps: facts.steps,
		durationS: facts.durationS,
		singleFamily: facts.singleFamily,
		partial: facts.partial,
		receiptSender: facts.receiptSender,
		label: facts.label,
		steered: facts.steered,
	});
	return [header.label];
}

/** How many characters of the opening message the bar's accessible name keeps:
 *  it is for a reader landing on the bar directly; the full bubble is read a
 *  moment earlier in the list, so a one-glance cap is the right size. */
export const HEADLINE_MAX_CHARS = 48;

/** The opening user row's first non-empty line, trimmed and capped. */
export function turnHeadline(text: string): string {
	const line =
		text.split("\n").find((candidate) => candidate.trim().length > 0) ?? "";
	const trimmed = line.trim();
	return trimmed.length > HEADLINE_MAX_CHARS
		? `${trimmed.slice(0, HEADLINE_MAX_CHARS - 1)}…`
		: trimmed;
}

/** The settled bar's accessible name, matching the collapsed-bar design
 *  (no failure tally on collapsed headers; open/closed rides `accessibilityState`). */
export function barAccessibleName(
	facts: TurnBarFacts,
	headline: string,
): string {
	const label = barPhrases(facts)[0] ?? "";
	return toolGroupAccessibleName({ label, headline });
}

/* ------------------------------------------------------------ quiet groups */

/** One sender's line in a group's summary. */
export interface QuietGroupSender {
	/** The label the receipt's own row paints (`peerLabel` in `projection.ts`):
	 *  the sender's conversation name, its session id, or "another session". */
	label: string;
	/** Receipts this sender contributed to the group. */
	count: number;
}

/**
 * ONE QUIET GROUP (design §5, rev 2): a client-derived fold over consecutive
 * `peer_message` receipts. No wire kind and no capability flag — it is a pure
 * function of the rows on hand, and the shared parity fixture
 * (`fixtures/quiet-groups.parity.json`) is what keeps the surfaces from
 * drifting apart in silence.
 *
 * WHAT IT IS. A maximal run of >= 2 receipts with nothing visible between
 * them: a `user` or `steer` row, a notice, a compaction statement, any other
 * delivery the reader can see is a boundary (`breaksPeerRun`). Tool rows and
 * textless (imageless) assistant rows sit inside. ONE receipt is not a group:
 * it keeps its ordinary row.
 *
 * WHY IT IS INDEPENDENT OF TURN CONDENSING. The receipts pile up in the
 * ACTIVE turn — the last user row is old while the traffic is new — and the
 * active turn is exactly the one turn condensing may never fold. So the group
 * is its own pass (`groupPlan`) over the planned items and folds wherever the
 * receipts are visible, including the active turn and the rows under an older
 * turn's bar.
 *
 * WHAT THE MOBILE WIRE DOES NOT BRING. No timestamps on this route, so the
 * shared shape's time span is not a fact this client can state and has no
 * field here. And no distinct receipt kinds for wake / monitor / job
 * deliveries — all three arrive as the one `notice` kind here — so the native
 * definition is the peer_message run (design §5's native bullet) and every
 * notice is a boundary rather than a trigger. The parity
 * suite pins every fixture case the wire can carry and NAMES the ones it
 * cannot.
 *
 * THE LATCH FREEZES A CLOSED GROUP (see `groupPlan`): a group closes the
 * moment any item follows it, and its membership, count and row list freeze
 * there, so no later frame — a tool inside flipping to failed, the relay's
 * capped window sliding rows away — can move its arithmetic or re-attach it
 * to other rows. ONE THING still follows the frame: the descriptive sender
 * and reply/steer intent metadata re-derives from the member rows on hand,
 * because a same-ID receipt CORRECTION ("Check again" rewriting a delivery's
 * facts) must move the bar's words with the row it stands for (native U1).
 * See `refreshedGroupFacts`; the arithmetic and a slid frame stay frozen.
 * The OPEN tail group is the one that may grow: its facts re-derive from the
 * rows on hand while its bar stays a single line. The key is `qg:<first row
 * id>`, and a slid window still answers with it while any member survives, so
 * a group is never remounted under a new identity.
 */
export type QuietGroupFamily = "peer" | "wake" | "job" | "mixed";

export interface QuietGroup {
	/** `qg:<first row id>` — stable for the life of the transcript. */
	key: string;
	/** Omitted on pure peer/hub groups to preserve the existing snapshot shape. */
	family?: QuietGroupFamily;
	/** Internal receipts; one needs at least three actual non-quiet calls. */
	count: number;
	/** The receipt senders, by count: the top 2, then one `<N> more` entry
	 *  whose count sums the rest (ties resolve by first appearance). */
	senders: readonly QuietGroupSender[];
	/** Non-quiet tool rows in the group. */
	actions: number;
	/** Of `actions`, the rows that FAILED (`tool_state === "failed"`; an
	 *  interrupted call is not a failure — the contract the turn bar counts by). */
	failed: number;
	/** It reaches the live tail or a gap in history, so the group may still
	 *  grow. Frozen `false` on a latched group. */
	open: boolean;
	/** Every row the group stands for, in order. */
	rowIds: readonly string[];
	/** Optional facts keep the older peer-only parity shape unchanged. */
	hubCount?: number;
	mixedActions?: boolean;
	replyRequested?: number;
	steered?: number;
}

/** The quiet-turn tool's name. The relay's fold already hides the quiet pair
 *  on this wire (local-operator S1), so a run should never carry one; the
 *  exclusion stays because the shared fixture pins it and because a
 *  mixed-build frame may still deliver the pair. */
const QUIET_TURN_TOOL_NAME = "no_reply";

const isQuietToolRow = (entry: TranscriptEntry): boolean =>
	entry.kind === "tool" && entry.tool_name === QUIET_TURN_TOOL_NAME;

const isWakeReceiptEntry = (entry: TranscriptEntry): boolean =>
	entry.kind === "notice" &&
	entry.details.severity !== "error" &&
	entry.details.severity !== "warning" &&
	(entry.details.notice_kind === "wake" ||
		entry.custom_type === "wake_prompt" ||
		entry.details.custom_kind === "wake_prompt");

const quietTriggerFamilyOf = (
	entry: TranscriptEntry,
): "peer" | "wake" | "job" | null => {
	if (
		entry.kind === "peer_message" ||
		isHubReceipt(entry) ||
		isBridgeReceipt(entry)
	) {
		return "peer";
	}
	if (isWakeReceiptEntry(entry)) return "wake";
	// An idle-start result opens a new invocation, not a continuation of the
	// earlier peer/job run. Its own turn bar can still fold it with its tools.
	if (
		entry.invocation_start !== true &&
		entryReceiptFamily(entry) === "job_result"
	)
		return "job";
	return null;
};

const breaksPeerRun = (entry: TranscriptEntry): boolean => {
	// Material stays on its source row; a receipt's attachment COUNT is not
	// an admitted image, and no envelope grants ownership of another row's media.
	if (
		entry.images.length > 0 ||
		(entry.videos?.length ?? 0) > 0 ||
		(entry.files?.length ?? 0) > 0
	)
		return true;
	if (
		quietTriggerFamilyOf(entry) !== null ||
		(entry.kind === "tool" &&
			!MEDIA_ARTIFACT_TOOLS.has(entry.tool_name.trim().toLowerCase()))
	) {
		return false;
	}
	if (entry.kind === "assistant") {
		return (
			entry.text.length > 0 ||
			entry.images.length > 0 ||
			(entry.files?.length ?? 0) > 0
		);
	}
	return true;
};

/** Items that break a run: a boundary row, a member row already disclosed under
 *  an opened bar (`inOpenGroup`), a flat row split out as an active/answering
 *  invocation tail (`breaksQuietGroup`), or any non-entry item — a bar owns
 *  the rows it stands for, and a quiet group never double-wraps an expanded
 *  tool group or absorbs an active/answering wake. */
const breaksRun = (item: TranscriptItem): boolean =>
	item.kind !== "entry" ||
	item.inOpenGroup === true ||
	item.breaksQuietGroup === true ||
	breaksPeerRun(item.entry);

/** Whether every item after `stretch.to` belongs exclusively to an in-flight
 *  active tail (a live pulsing bar, its expanded members, a split active wake
 *  waiting before tool #1, or zero-size blank streaming anchors). Keeping the
 *  preceding quiet group `open: true` (unlatched) while only an active tail
 *  follows ensures a quiet close expands the same `QuietGroupBar` cleanly
 *  instead of freezing it and stranding the closed wake as flat rows. */
function trailingItemsAreActiveTail(
	items: readonly TranscriptItem[],
	afterIndex: number,
): boolean {
	for (let i = afterIndex; i < items.length; i += 1) {
		const item = items[i];
		if (item === undefined) continue;
		if (item.kind === "bar") {
			if (!item.segmentActive) return false;
			continue;
		}
		if (item.kind === "entry") {
			if (
				item.activeTailBoundary === true ||
				isBlankAssistantEntry(item.entry)
			) {
				continue;
			}
			return false;
		}
		return false;
	}
	return true;
}

/** A maximal stretch of consecutive item indexes a run may span (from and
 *  `to` inclusive). */
export interface ItemSpan {
	from: number;
	to: number;
}

/** A hole splits a run now, but isn't proof that it ended. Don't freeze either
 * fragment before a successful backfill can restore the continuous group. */
const touchesGap = (from: number, to: number, gapIndex: number) =>
	from === gapIndex || to + 1 === gapIndex;

/** The stretches where `isRunItem` holds, in order. */
function stretchesOf(
	length: number,
	isRunItem: (at: number) => boolean,
	breakBefore = -1,
): ItemSpan[] {
	const stretches: ItemSpan[] = [];
	let from: number | null = null;
	for (let at = 0; at < length; at += 1) {
		const member = isRunItem(at);
		if (!member || at === breakBefore) {
			if (from !== null) stretches.push({ from, to: at - 1 });
			from = null;
		}
		if (member && from === null) from = at;
	}
	if (from !== null) stretches.push({ from, to: length - 1 });
	return stretches;
}

/** The sender summary: the top 2 by count, ties by first appearance, then one
 *  aggregate `<N> more` entry whose count sums the rest. */
function topSenders(counts: ReadonlyMap<string, number>): QuietGroupSender[] {
	const entries = [...counts.entries()].map(([label, count]) => ({
		label,
		count,
	}));
	const order = new Map(entries.map((entry, index) => [entry.label, index]));
	entries.sort(
		(a, b) =>
			b.count - a.count ||
			(order.get(a.label) ?? 0) - (order.get(b.label) ?? 0),
	);
	const top = entries.slice(0, 2);
	if (entries.length > 2) {
		let rest = 0;
		for (const entry of entries.slice(2)) rest += entry.count;
		top.push({ label: `${entries.length - 2} more`, count: rest });
	}
	return top;
}

/** The group one stretch IS, or null when it holds fewer than two receipts.
 *  `open` is the caller's fact: a closed group's `rowIds` are what the latch
 *  freezes, and an open one re-derives every pass. */
function groupFactsOf(
	items: readonly TranscriptItem[],
	stretch: ItemSpan,
	open: boolean,
): QuietGroup | null {
	const first = items[stretch.from];
	if (first === undefined || first.kind !== "entry") return null;
	const senders = new Map<string, number>();
	let count = 0;
	let actions = 0;
	let failed = 0;
	let hubCount = 0;
	let replyRequested = 0;
	let steered = 0;
	let sawPeer = false;
	let sawWake = false;
	let sawJob = false;
	const rowIds: string[] = [];
	for (let at = stretch.from; at <= stretch.to; at += 1) {
		const item = items[at];
		if (item === undefined || item.kind !== "entry") continue;
		const entry = item.entry;
		rowIds.push(entry.id);
		const trig = quietTriggerFamilyOf(entry);
		if (trig === "job") {
			count += 1;
			sawJob = true;
			continue;
		}
		if (trig === "wake") {
			count += 1;
			sawWake = true;
			continue;
		}
		if (trig === "peer") {
			count += 1;
			sawPeer = true;
			const hub = isHubReceipt(entry);
			if (hub) {
				hubCount += 1;
				if (entry.details.expects_reply === true) replyRequested += 1;
				// The operator's own rows are labelled, not counted as steers (M2).
				if (entry.details.steer === true && !isOperatorReceipt(entry))
					steered += 1;
			}
			const label = isBridgeReceipt(entry)
				? bridgeReceiptLabel(entry)
				: hub
					? hubLabel(entry)
					: peerLabel(entry.details.sender);
			senders.set(label, (senders.get(label) ?? 0) + 1);
			continue;
		}
		if (entry.kind === "tool" && !isQuietToolRow(entry)) {
			actions += 1;
			if (entry.tool_state === "failed") failed += 1;
		}
	}
	// One receipt can bridge three actual calls; receipt-only still needs two.
	// This is the existing scanner/latch, not a new coordinator or row order.
	if (count < 2 && !(count > 0 && actions >= 3)) return null;
	const family: QuietGroupFamily | undefined = sawJob
		? sawPeer || sawWake
			? "mixed"
			: "job"
		: sawWake
			? sawPeer
				? "mixed"
				: "wake"
			: undefined;
	return {
		key: `qg:${first.id}`,
		...(family !== undefined ? { family } : {}),
		count,
		// Sender summary is peer-only (`quiet-groups.parity.json` case 5: mixed carries `[]`).
		senders: family === undefined ? topSenders(senders) : [],
		actions,
		failed,
		open,
		rowIds,
		...(hubCount > 0 ? { hubCount } : {}),
		...(actions >= 3 && (hubCount > 0 || count < 2)
			? { mixedActions: true }
			: {}),
		...(replyRequested > 0 ? { replyRequested } : {}),
		...(steered > 0 ? { steered } : {}),
	};
}

/**
 * The DESCRIPTIVE half of a latched group, re-derived from the member rows on
 * hand (native U1).
 *
 * A same-ID receipt CORRECTION — the "Check again" refetch rewriting a
 * delivery's label or intent — updates the member row in place, and the bar
 * standing over it must state the corrected facts rather than contradict the
 * row it stands for. So sender labels and the reply/steer intent counts
 * re-derive from the CURRENT member entries; membership (key, rowIds, count),
 * the tool-side arithmetic (actions, failed, mixedActions) and `open` keep the
 * latch's freeze — which is what the transport-cap class needs: a tool flipping
 * failed inside a group the reader already saw still cannot move a closed
 * group's numbers.
 *
 * A frame that does not carry every member (the sliding window) keeps the
 * frozen facts WHOLESALE — a partial walk cannot state senders over rows it
 * cannot see — so the slid-window identity rule is unchanged.
 */
function refreshedGroupFacts(
	group: QuietGroup,
	items: readonly TranscriptItem[],
): QuietGroup {
	const byId = new Map<string, TranscriptEntry>();
	for (const item of items) {
		if (item.kind === "entry") byId.set(item.id, item.entry);
	}
	const members: TranscriptEntry[] = [];
	for (const id of group.rowIds) {
		const entry = byId.get(id);
		if (entry === undefined) return group;
		members.push(entry);
	}
	const senders = new Map<string, number>();
	let replyRequested = 0;
	let steered = 0;
	for (const entry of members) {
		if (entry.kind === "peer_message") {
			const label = peerLabel(entry.details.sender);
			senders.set(label, (senders.get(label) ?? 0) + 1);
			continue;
		}
		if (!isHubReceipt(entry)) continue;
		if (entry.details.expects_reply === true) replyRequested += 1;
		if (entry.details.steer === true && !isOperatorReceipt(entry)) steered += 1;
		const label = hubLabel(entry);
		senders.set(label, (senders.get(label) ?? 0) + 1);
	}
	// Rebuilt explicitly, NOT spread-and-override: a stale `replyRequested` or
	// `steered` key must be able to DISAPPEAR when the correction clears it,
	// and a spread would keep it.
	return {
		key: group.key,
		...(group.family !== undefined ? { family: group.family } : {}),
		count: group.count,
		senders: group.family === undefined ? topSenders(senders) : [],
		actions: group.actions,
		failed: group.failed,
		open: group.open,
		rowIds: group.rowIds,
		...(group.hubCount !== undefined ? { hubCount: group.hubCount } : {}),
		...(group.mixedActions ? { mixedActions: true } : {}),
		...(replyRequested > 0 ? { replyRequested } : {}),
		...(steered > 0 ? { steered } : {}),
	};
}

/**
 * The quiet group a single span IS, or null when the span is not one.
 *
 * THE SPAN MUST BE THE WHOLE GROUP (the shared definition): no boundary may
 * sit inside it, and both neighbours must be boundaries or the list's edges.
 * A span that merely OVERLAPS a group — a caller slicing inside one, e.g. a
 * window starting mid-run — refuses here rather than stating a count over
 * part of something; the bars then degrade to their ordinary rows, which is
 * the safe direction. `open` defaults to "the span reaches the list's end".
 */
export function quietGroupOfSpan(
	items: readonly TranscriptItem[],
	span: ItemSpan,
	options: { open?: boolean } = {},
): QuietGroup | null {
	if (span.from < 0 || span.to < span.from || span.to >= items.length) {
		return null;
	}
	for (let at = span.from; at <= span.to; at += 1) {
		const item = items[at];
		if (item === undefined || breaksRun(item)) return null;
	}
	if (span.from > 0) {
		const before = items[span.from - 1];
		if (before === undefined || !breaksRun(before)) return null;
	}
	if (span.to + 1 < items.length) {
		const after = items[span.to + 1];
		if (after === undefined || !breaksRun(after)) return null;
	}
	return groupFactsOf(
		items,
		span,
		options.open ?? span.to === items.length - 1,
	);
}

/**
 * Every quiet group in a list, in order: the stretches between boundaries,
 * each scored by `quietGroupOfSpan` (so a stretch with fewer than two receipts
 * yields none). This is the DEFINITION-level entry the shared parity fixture
 * drives; the list asks `groupPlan`, where the latch and the open fact live.
 */
export function quietGroupsOf(items: readonly TranscriptItem[]): QuietGroup[] {
	const groups: QuietGroup[] = [];
	for (const stretch of stretchesOf(items.length, (at) => {
		const item = items[at];
		return item !== undefined && !breaksRun(item);
	})) {
		const group = quietGroupOfSpan(items, stretch);
		if (group !== null) groups.push(group);
	}
	return groups;
}

/* ------------------------------------------------------- the group fold plan */

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Certified single-peer quiet cycles (`details.peer_cycle`, matching Relay
 * `contextualQuietGroupsOf` in `peer-cycles.ts`): when `sessionId` is supplied
 * and matches `stamp.session_id`, a 1-peer + `send`/`eval` cycle certified by
 * the daemon folds into a `QuietGroup`.
 */
export function certifiedPeerCycleGroups(
	items: readonly TranscriptItem[],
	sessionId?: string,
	gapIndex = -1,
): QuietGroup[] {
	if (!sessionId) return [];
	const claimed = new Set<string>();
	const certified: QuietGroup[] = [];
	const idOccurrences = new Map<string, number>();
	for (const item of items) {
		if (item.kind === "entry") {
			idOccurrences.set(item.id, (idOccurrences.get(item.id) ?? 0) + 1);
		}
	}

	for (let start = 0; start < items.length; start += 1) {
		const firstItem = items[start];
		if (firstItem === undefined || firstItem.kind !== "entry") continue;
		const first = firstItem.entry;
		const stamp: unknown = (
			first.details as Record<string, unknown> | undefined
		)?.peer_cycle;
		if (
			!isObjectRecord(stamp) ||
			stamp.version !== 1 ||
			stamp.session_id !== sessionId ||
			first.kind !== "peer_message" ||
			stamp.first_id !== first.id ||
			typeof stamp.quiet_call_id !== "string" ||
			!stamp.quiet_call_id ||
			!Array.isArray(stamp.member_ids) ||
			stamp.member_ids.length < 2 ||
			stamp.member_ids.length > 4096 ||
			!stamp.member_ids.every(
				(id: unknown): id is string => typeof id === "string" && id.length > 0,
			)
		) {
			continue;
		}
		const ids: string[] = stamp.member_ids;
		if (
			new Set(ids).size !== ids.length ||
			stamp.last_id !== ids[ids.length - 1] ||
			ids.some((id) => claimed.has(id)) ||
			start + ids.length > items.length ||
			(start < gapIndex && gapIndex < start + ids.length)
		) {
			continue;
		}
		const slice = items.slice(start, start + ids.length);
		if (
			slice.some((item, index) => {
				if (item.kind !== "entry") return true;
				const row = item.entry;
				return (
					row.id !== ids[index] ||
					row.text_complete === false ||
					row.images.length > 0 ||
					(row.videos?.length ?? 0) > 0 ||
					(row.files?.length ?? 0) > 0 ||
					Boolean(row.error) ||
					(row.details as Record<string, unknown>).held === true ||
					row.details.steer === true ||
					row.details.severity === "error" ||
					row.details.severity === "warning" ||
					(index > 0 &&
						(row.kind !== "tool" ||
							row.tool_state !== "done" ||
							(row.tool_name !== "send" && row.tool_name !== "eval")))
				);
			})
		) {
			continue;
		}
		const memberEntries = slice.map(
			(item) => (item as Extract<TranscriptItem, { kind: "entry" }>).entry,
		);
		const calls = memberEntries.slice(1).map((row) => row.tool_call_id);
		if (
			calls.some((id) => !id) ||
			new Set(calls).size !== calls.length ||
			ids.some((id) => (idOccurrences.get(id) ?? 0) !== 1)
		) {
			continue;
		}
		const label = peerLabel(first.details.sender);
		certified.push({
			key: `qg:${first.id}`,
			count: 1,
			senders: [{ label, count: 1 }],
			// Eval carriers are physical disclosure rows, not additional sends.
			actions: memberEntries.filter(
				(row) => row.kind === "tool" && row.tool_name === "send",
			).length,
			failed: 0,
			open: false,
			rowIds: ids,
		});
		for (const id of ids) claimed.add(id);
	}
	return certified;
}

export interface GroupInput {
	items: readonly TranscriptItem[];
	/** Quiet receipts may group on either side, never across missing history. */
	gapIndex?: number;
	/** Keys the reader has opened. The same set the turn bars read — the two
	 *  key spaces ("a user row id" and "qg:<first row id>") cannot collide. */
	expanded: ReadonlySet<string>;
	/** The group latch from the previous pass. */
	latch: ReadonlyMap<string, QuietGroup>;
	/** Optional session ID to enable owner-certified `details.peer_cycle` groups. */
	sessionId?: string;
}

/** One group, as THIS plan rendered it — the unit the jitter test compares.
 *  Mirrors `TurnView`: `hiddenIds` is the group's frozen-or-live row list,
 *  NOT "what this frame carries" — rows a slid window has dropped stay in it,
 *  and rows the group never covered never enter it. */
export interface GroupView {
	key: string;
	/** The frozen (closed) or live (open) facts. */
	group: QuietGroup;
	/** The ids of every item this group contributes, in order — the bar, and
	 *  the member rows as well when the reader has it open. */
	itemIds: string[];
	/** The rows the group stands for; identical to `group.rowIds`. */
	hiddenIds: readonly string[];
}

export interface GroupPlan {
	items: TranscriptItem[];
	groups: GroupView[];
	/** The latch, extended with every group that CLOSED in this pass. A group
	 *  recorded here keeps its MEMBERSHIP and arithmetic for every later
	 *  frame, short of the reader's expansion; its DESCRIPTIVE words (senders,
	 *  requested intent) re-derive on every pass whose frame carries every
	 *  member, and the refreshed value is what the next frame receives
	 *  (review round 4, U1). */
	latch: ReadonlyMap<string, QuietGroup>;
}

/**
 * Fold the planned items: each quiet group becomes one `group` item standing
 * for its rows, and every latched group keeps the facts it froze with.
 *
 * The passes, in order:
 *
 *  1. A latched group's rows are claimed. They render as their ONE bar (at
 *     the first surviving member) whatever the frame now shows: the freeze is
 *     what stops a tool inside flipping its failure count, a slid window
 *     minting a second bar for a fragment, or a re-attached span from moving
 *     the collapse the reader already saw.
 *  2. The remaining items are scanned for stretches — the claims and the
 *     boundary rows are the breaks. A stretch with >= 2 receipts is a group;
 *     when it does NOT reach the frame's end this is its close, the one
 *     moment its facts are decided, and they freeze into the returned latch.
 *     The open tail stretch re-derives on every pass and is never latched.
 *  3. The output walks the items in order: a collapsed group emits its bar;
 *     an open one emits the bar and then the member rows (the disclosure that
 *     opened them does not move — the turn bar's own rule).
 */
export function groupPlan(input: GroupInput): GroupPlan {
	const { items, gapIndex = -1 } = input;
	const latch = new Map(input.latch);

	/* (1) The claims: only for ids this frame carries. */
	const present = new Set<string>();
	for (const item of items) present.add(item.id);
	const claimed = new Map<string, string>();
	for (const [key, group] of latch) {
		for (const id of group.rowIds) {
			if (present.has(id)) claimed.set(id, key);
		}
	}
	/* The descriptive refresh (native U1): every latched group states its
	 * sender/intent facts from the member rows ON HAND, so a corrected same-ID
	 * receipt moves the bar's words with the row behind it. The refreshed
	 * value is written back into THIS pass's latch — the returned latch is the
	 * next frame's authority, so a slid frame that cannot re-derive the
	 * descriptors must inherit the corrected ones instead of resurrecting the
	 * stale copy it was fed (review round 4, U1). Membership, the arithmetic
	 * and a partial (slid) frame stay frozen — `refreshedGroupFacts` refuses
	 * an incomplete membership by returning the group unchanged, so the last
	 * COMPLETE frame's descriptors persist. `input.latch` itself is never
	 * mutated: `latch` is its copy. */
	for (const [key, group] of latch) {
		latch.set(key, refreshedGroupFacts(group, items));
	}

	/* (1b) Certified `peer_cycle` single-receipt spans when `sessionId` matches. */
	for (const cert of certifiedPeerCycleGroups(
		items,
		input.sessionId,
		gapIndex,
	)) {
		if (cert.rowIds.some((id) => claimed.has(id))) continue;
		if (!latch.has(cert.key)) latch.set(cert.key, cert);
		for (const id of cert.rowIds) {
			if (present.has(id)) claimed.set(id, cert.key);
		}
	}

	/* (2) Fresh stretches and their groups. */
	const fresh = new Map<number, QuietGroup>();
	for (const stretch of stretchesOf(
		items.length,
		(at) => {
			const item = items[at];
			return item !== undefined && !claimed.has(item.id) && !breaksRun(item);
		},
		gapIndex,
	)) {
		const open =
			touchesGap(stretch.from, stretch.to, gapIndex) ||
			trailingItemsAreActiveTail(items, stretch.to + 1);
		const group = groupFactsOf(items, stretch, open);
		if (group === null) continue;
		if (!group.open && !latch.has(group.key)) latch.set(group.key, group);
		const settled = group.open ? group : (latch.get(group.key) ?? group);
		for (let at = stretch.from; at <= stretch.to; at += 1) {
			fresh.set(at, settled);
		}
	}

	/* (3) The output walk. */
	const emitted: TranscriptItem[] = [];
	const groups: GroupView[] = [];
	const views = new Map<string, GroupView>();
	for (let at = 0; at < items.length; at += 1) {
		const item = items[at];
		if (item === undefined) continue;
		const claim = claimed.get(item.id);
		// Every latched key has a refreshed entry (write-back above), so a
		// claim always resolves through the latch itself.
		const group = claim !== undefined ? latch.get(claim) : fresh.get(at);
		if (group === undefined) {
			emitted.push(item);
			continue;
		}
		const open = input.expanded.has(group.key);
		let view = views.get(group.key);
		if (view === undefined) {
			const barId = quietGroupId(group.key);
			emitted.push({
				kind: "group",
				id: barId,
				groupKey: group.key,
				group,
				expanded: open,
			});
			view = {
				key: group.key,
				group,
				itemIds: [barId],
				hiddenIds: group.rowIds,
			};
			views.set(group.key, view);
			groups.push(view);
		}
		if (open) {
			emitted.push(
				item.kind === "entry" ? { ...item, inOpenGroup: true } : item,
			);
			view.itemIds.push(item.id);
		}
	}

	return { items: emitted, groups, latch };
}

/* ------------------------------------------------------------- the group copy */

/**
 * The group bar's visible sentence, as phrases the renderer joins with `·`:
 * `Peer messages · 12`.
 *
 * No time clause: the wire carries no timestamps, so the span the shared
 * shape states on surfaces that have them cannot be stated here. No action
 * clause for the older peer-only groups: their action/failure arithmetic stays
 * model facts. Newly mixed hub/action groups state actual calls separately,
 * and requested intent is historical metadata, never current operator attention.
 */
export function groupPhrases(group: QuietGroup): string[] {
	const what =
		group.family === "job"
			? t("mobile.session.job_receipt.group")
			: group.family === "wake"
				? "Wake messages"
				: group.family === "mixed"
					? t("relay.transcript.label.messages")
					: group.hubCount
						? group.hubCount === group.count
							? "Hub messages"
							: "Incoming messages"
						: "Peer messages";
	const phrases = [what, String(group.count)];
	// Nonzero actions are ALWAYS stated (matching Relay `quietGroupClauseFacts`:
	// `if (group.actions) facts.push(...)`, never gated behind >= 3).
	if (group.actions > 0) {
		phrases.push(
			t("relay.transcript.turn.actions", {
				count: group.actions,
				label: String(group.actions),
			}),
		);
	}
	if (group.replyRequested)
		phrases.push(`${group.replyRequested} reply requested`);
	if (group.steered) phrases.push(`${group.steered} steered`);
	return phrases;
}

/**
 * An assistant row with nothing to paint: no visible text and no media.
 *
 * WHY THIS EXISTS. The relay's live fold appends an assistant entry at every
 * `MessageStartEvent` (`local_operator/mobile/projection.py`, the
 * `MessageStartEvent` arm), and a tool-only model message never gets text — so
 * a live turn carries one blank assistant row per tool batch. (The history
 * fold drops them through `assistant_row_text`, which is why a reload looked
 * fine.) Rendered as prose, each blank row cost 24 pt of empty space between
 * two tool rows: the `block` tier above it (8 pt, trace → prose), its own
 * `py-1` (8 pt) around an empty `Markdown`, and the `block` tier on the next
 * trace row (8 pt, prose → trace). That is the uneven spacing the operator saw
 * inside an expanded turn on iOS build 836 — a gap wherever the model started
 * a new tool batch, none between calls of the same batch.
 *
 * The row still renders (a zero-size box carrying its testID and anchors), so
 * the streaming anchor, find and the offset table keep addressing it; text
 * arriving on a streaming row turns it back into ordinary prose.
 */
export function isBlankAssistantEntry(entry: DisplayTranscriptEntry): boolean {
	return (
		entry.kind === "assistant" &&
		entry[LIVE_INLINE_UI] === undefined &&
		entry.text.trim() === "" &&
		entry.images.length === 0 &&
		(entry.videos?.length ?? 0) === 0 &&
		(entry.files?.length ?? 0) === 0
	);
}

/* ----------------------------------------------------- Tier A fold run plan */

export interface FoldView {
	key: string;
	fold: FoldRun;
	itemIds: string[];
	hiddenIds: readonly string[];
	canonicalIds: readonly string[];
}

export interface FoldPlanInput {
	items: readonly TranscriptItem[];
	expanded: ReadonlySet<string>;
	/** Whether the newest turn is currently live. */
	live?: boolean;
	/** Canonical ids previously painted inside a `FoldBar` in the active turn. */
	latchedFoldIds?: ReadonlySet<string>;
}

export interface FoldPlan {
	items: TranscriptItem[];
	folds: FoldView[];
	latchedFoldIds: Set<string>;
}

/**
 * Tier A — Fold consecutive runs of `>= 3` foldable tool actions (or `>= 2`
 * trailing internal receipts) into `FoldBar` items (`fold-bar-fold:<key>`),
 * both in the active turn AND inside an expanded completed turn.
 *
 * Rows already claimed by a closed `TurnBar` or `QuietGroupBar` are no longer
 * in `items` as `"entry"`, and any non-foldable row (`user`, `assistant`,
 * `ImageGenCard`, error `notice`, `bar`, `group`) breaks a run so chronology
 * is preserved cleanly — except a BLANK assistant row, which paints nothing
 * and passes through an open run (live/reload parity; see the loop).
 */
export function foldPlan(input: FoldPlanInput): FoldPlan {
	const { items, expanded } = input;
	const live = input.live ?? false;

	// Locate the start of the newest turn so `liveTurn` applies only to the active turn.
	let lastTurnStartAt = 0;
	for (let i = items.length - 1; i >= 0; i -= 1) {
		const candidate = items[i];
		if (
			candidate?.kind === "entry" &&
			(candidate.opensTurn === true ||
				(i === 0 && candidate.entry.kind === "user"))
		) {
			lastTurnStartAt = i;
			break;
		}
	}

	const heldCanonical = new Set<string>();
	for (const item of items) {
		if (item.kind === "entry") {
			heldCanonical.add(canonicalRowKey(item.entry));
		}
	}

	const emitted: TranscriptItem[] = [];
	const folds: FoldView[] = [];
	const createdRuns: FoldRun[] = [];

	let runItems: Array<Extract<TranscriptItem, { kind: "entry" }>> = [];
	/* The run in arrival order: its foldable members AND the blank assistant
	 * rows that passed through it (see the loop below). `runItems` stays the
	 * members only, because the fold's key, count and `hiddenIds` must be the
	 * same facts a reload computes, and a reload has no blank rows. */
	let runSeq: Array<Extract<TranscriptItem, { kind: "entry" }>> = [];
	let runStartAt = 0;

	const flush = () => {
		if (runItems.length === 0) {
			for (const it of runSeq) emitted.push(it);
			runSeq = [];
			return;
		}
		/* Blank rows after the last member are not inside the run (the next
		 * row may be the prose that ends it), so they land after the fold. */
		const lastMember = runItems[runItems.length - 1];
		const cut =
			lastMember === undefined ? 0 : runSeq.lastIndexOf(lastMember) + 1;
		const body = runSeq.slice(0, cut);
		const trailing = runSeq.slice(cut);
		runSeq = [];
		const inNewestTurn = runStartAt >= lastTurnStartAt;
		const inLiveTurn = live && inNewestTurn;
		const runEntries = runItems.map((it) => it.entry);
		/* The latch is honoured for the NEWEST turn whatever `live` says (R2-2):
		 * the stream dips `!live` for a frame at tool boundaries, and gating the
		 * latch on `live` let a latch-held fold paint flat for that one frame.
		 * `buildFoldRun`'s `liveTurn` only gates the latch, so it takes the
		 * newest-turn fact; the emitted item and `createdRuns` keep `inLiveTurn`. */
		const run = buildFoldRun(runEntries, {
			liveTurn: inNewestTurn,
			latchedFoldIds: inNewestTurn ? input.latchedFoldIds : undefined,
		});
		if (run === null) {
			for (const it of body) emitted.push(it);
			for (const it of trailing) emitted.push(it);
			runItems = [];
			return;
		}
		if (inLiveTurn) createdRuns.push(run);
		const open = expanded.has(run.key);
		const barId = foldBarId(run.key);
		const view: FoldView = {
			key: run.key,
			fold: run,
			itemIds: [barId],
			hiddenIds: run.rowIds,
			canonicalIds: run.canonicalIds,
		};
		emitted.push({
			kind: "fold",
			id: barId,
			foldKey: run.key,
			fold: run,
			expanded: open,
			liveTurn: inLiveTurn,
		});
		if (open) {
			/* Interleaved blank rows are members of an open fold: zero-size, they
			 * draw only the guide, which keeps the containment line unbroken. */
			for (const it of body) {
				emitted.push(it);
				view.itemIds.push(it.id);
			}
		} else {
			/* A closed fold still emits its interleaved blank rows (zero-size, right
			 * after the bar) so their testID and the streaming anchor survive. */
			for (const it of body) {
				if (!runItems.includes(it)) emitted.push(it);
			}
		}
		for (const it of trailing) emitted.push(it);
		folds.push(view);
		runItems = [];
	};

	for (let at = 0; at < items.length; at += 1) {
		const item = items[at];
		if (item === undefined) continue;
		if (
			item.kind === "entry" &&
			item.opensTurn !== true &&
			item.inOpenGroup !== true &&
			(isFoldableToolEntry(item.entry) || isFoldReceiptEntry(item.entry))
		) {
			if (runItems.length === 0) runStartAt = at;
			runItems.push(item);
			runSeq.push(item);
			continue;
		}
		/* LIVE/RELOAD PARITY (PR #234 R1-1). The relay's live fold carries one
		 * blank assistant row per tool batch (`isBlankAssistantEntry`); the
		 * history fold drops them. Letting such a row end the run split one
		 * turn's three calls into runs too short to fold live, while a reload of
		 * the same turn folded them. A blank row inside an open run therefore
		 * passes through it: it rides along, never counts toward the run. */
		if (
			runItems.length > 0 &&
			item.kind === "entry" &&
			item.opensTurn !== true &&
			item.inOpenGroup !== true &&
			isBlankAssistantEntry(item.entry)
		) {
			runSeq.push(item);
			continue;
		}
		flush();
		emitted.push(item);
	}
	flush();

	/* The latch survives a `!live` frame (R1-4): the stream dips at tool-segment
	 * boundaries (the relay's "THE SETTLE LATCH" note in `condense-plan.ts`),
	 * and wiping it there dissolved a fold only the latch kept alive, for good.
	 * Pruning to the canonical ids this frame still holds is the reset: rows
	 * that left (a session switch re-keys the list's ref anyway) drop out. */
	const latchedFoldIds = latchFoldedIds(
		input.latchedFoldIds ?? new Set(),
		heldCanonical,
		createdRuns,
	);

	return { items: emitted, folds, latchedFoldIds };
}

/** The group bar's accessible name: what the fold is, and who it is from —
 *  the sender summary a one-line bar cannot show but a screen reader can
 *  hear. The open state rides `accessibilityState`, not this string. */
export function groupAccessibleName(group: QuietGroup): string {
	const [what, count, ...facts] = groupPhrases(group);
	const base = `${what}: ${count}${facts.length ? `, ${facts.join(", ")}` : ""}`;
	if (group.senders.length === 0) return base;
	const senders = group.senders.map((sender) => sender.label).join(", ");
	return `${base}, from ${senders}`;
}

/* --------------------------------------------------------------- the hook */

/**
 * The capture-only hook's parser: comma-separated turn keys to render expanded
 * on a harness page (`lo-expand`), mirroring the `lo-recorder` read-once
 * pattern (`src/stt/recorder.ts`) — a statement about the PAGE, inert on every
 * page that does not carry it, and the only way a still frame can show what a
 * reader sees after opening a bar (the audit harness deliberately drives no
 * taps). Pure, so the parse is testable without a DOM; the list hands it
 * `location.search` when there is one.
 */
export function parseExpandHook(value: string | null): Set<string> {
	if (value === null) return new Set();
	const keys = value
		.split(",")
		.map((key) => key.trim())
		.filter((key) => key.length > 0);
	return new Set(keys);
}
