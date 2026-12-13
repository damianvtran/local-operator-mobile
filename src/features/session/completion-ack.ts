/**
 * The ack-on-view decision logic, in the pure: when MAY an attempt go out, how
 * long to wait after a refusal, and whether an answer settles the completion it
 * was about.
 *
 * Separated from the hook (`use-completion-ack.ts`) so the transitions the web
 * client learned the hard way are testable in this repo's Node-only suite — the
 * hook itself imports `expo-router`/`react-native` and is exercised by the web
 * harness and QA instead. The three functions are the hook's entire judgement;
 * everything left in the hook is plumbing.
 */

import type {
	CompletionAttention,
	EmptyAttention,
	TranscriptEntry,
} from "@/contracts";

/** The flat poll cadence while the completion has not been acknowledged. */
export const ACK_CHECK_MS = 500;
/** Consecutive refusals before the cadence starts backing off. */
export const ACK_FAILURES_BEFORE_BACKOFF = 3;
/** Ceiling on the backed-off cadence: ~1 attempt/minute, not ~7,200/hour. */
export const ACK_MAX_BACKOFF_MS = 60_000;

/** The delay to impose after `refusals` consecutive unresolved outcomes, or `0`
 *  while the flat cadence still applies. The web's formula, kept identical:
 *  3 refusals ⇒ 1 s, then doubling, capped at one minute. */
export function retryDelayMs(refusals: number): number {
	if (refusals < ACK_FAILURES_BEFORE_BACKOFF) return 0;
	return Math.min(
		ACK_MAX_BACKOFF_MS,
		ACK_CHECK_MS * 2 ** (refusals - ACK_FAILURES_BEFORE_BACKOFF + 1),
	);
}

/**
 * The projection's attention RECORD, or `null` when there is none.
 *
 * The wire serves the EXACTLY-EMPTY object when a conversation has no folded
 * attention yet (a durable rebuild of a never-completed session — captured
 * live at `ae6c9eb6`, `sse-projection-checkpoints-empty.json`), and the field
 * is optional besides. Both read as "no record": every consumer reads the
 * record's FIELDS, so the empty shape narrows to `null` in one place instead
 * of an `in`-check at each call site — and nothing is defaulted from an absent
 * record, so no fabricated `unseen: false` can claim a completion was seen.
 */
export function attentionRecord(
	projection:
		| { attention?: CompletionAttention | EmptyAttention }
		| null
		| undefined,
): CompletionAttention | null {
	const attention = projection?.attention;
	if (attention === undefined) return null;
	return "conversation_id" in attention ? attention : null;
}

/** The list reports the identity it actually measured. Entry ids alone may
 * repeat across conversations and a replacement can reuse the same row. */
export interface VisibleAnchor {
	sessionId: string;
	anchorId: string;
	token: string;
}

/** Only the mounted marker can sample its position at the instant of an ack. */
export type AnchorReader = () => VisibleAnchor | null;

export interface ViewCompletion {
	token: string;
	anchorId: string;
	latestSequence: number;
	/** Only a positively identified direct outcome has this sequence. */
	humanSequence?: number;
}

function validRevision([
	published,
	read,
]: CompletionAttention["revision"]): boolean {
	return (
		Number.isSafeInteger(published) &&
		Number.isSafeInteger(read) &&
		read >= 0 &&
		read <= published
	);
}

/** Choose the row to measure AND the token to send in one decision. A newer
 * automatic turn cannot stand in for an unseen human reply. Older relays can
 * pass through the record without implementing the target: hold, never fall
 * back to acknowledging the later head and thereby reading both. */
export function completionForView(
	attention: CompletionAttention | null,
): ViewCompletion | null {
	if (!attention?.unseen || !validRevision(attention.revision)) return null;
	const [latestSequence, read] = attention.revision;
	if (latestSequence === read) return null;
	const human = attention.human_unread;
	// An explicit null settles the human lane even if a later automatic head
	// remains unseen. Only a legacy projection omits the lane entirely.
	if (human === null) return null;
	const current = attention.completion_token;
	if (human === undefined)
		return current && attention.anchor_id
			? { token: current, anchorId: attention.anchor_id, latestSequence }
			: null;
	if (
		human.sequence <= read ||
		human.sequence > latestSequence ||
		!human.anchor_id ||
		!human.completion_token
	)
		return null;
	const reply = {
		token: human.completion_token,
		anchorId: human.anchor_id,
		humanSequence: human.sequence,
		latestSequence,
	};
	if (human.sequence === latestSequence)
		return current === reply.token && attention.anchor_id === reply.anchorId
			? reply
			: null;
	if (attention.human_unread_supported !== true || current === reply.token)
		return null;
	return reply;
}

export function isRetained(completion: ViewCompletion): boolean {
	return (
		completion.humanSequence !== undefined &&
		completion.humanSequence < completion.latestSequence
	);
}

/**
 * The anchored completion row, as the gate reads it: the live frame's copy
 * first (the freshest representation of a row both hold), then the rows the
 * transcript actually renders — the reader's paged-in history included.
 *
 * WHY BOTH. The live frame is the relay's capped tail (80 rows). A completion
 * followed by a long run of peer receipts and tool rows falls out of that tail
 * while still being the conversation's anchor; the reader pages it in from
 * `/history` and can see it, but a live-tail-only lookup answered "not
 * loaded", so `completionComplete` stayed false and the notification never
 * cleared (issue #322). Searching from the newest end: the anchor is almost
 * always near it.
 */
export function completionAnchorEntry(
	anchorId: string | null | undefined,
	rendered: readonly TranscriptEntry[],
	live: readonly TranscriptEntry[],
): TranscriptEntry | undefined {
	if (typeof anchorId !== "string") return undefined;
	const inLive = live.find((entry) => entry.id === anchorId);
	if (inLive !== undefined) return inLive;
	for (let at = rendered.length - 1; at >= 0; at -= 1) {
		if (rendered[at]?.id === anchorId) return rendered[at];
	}
	return undefined;
}

/** Every gate of one attempt, as facts. */
export interface AckGates {
	/** `AppState === "active"` — a backgrounded app is not a reader. */
	appActive: boolean;
	/** The session screen is the focused route. */
	focused: boolean;
	/** A sheet or panel holds the screen (the web's `blocked`). */
	blocked: boolean;
	/** A successful drawer visit to this exact, already published human
	 * outcome. A later turn may be streaming; it is not the selected reply. */
	selectedReply?: boolean;
	/** The completion's end is on screen (`TranscriptList`'s measurement). */
	anchorVisible: boolean;
	/** The anchored completion's representation is complete — `final &&
	 *  text_complete`, the web selector's `data-completion-complete` half.
	 *  Settled streaming is NOT the same fact: transport caps can leave the row
	 *  a prefix while keeping its message id (`docs/relay/contract.md`), and
	 *  acknowledging one would acknowledge a result the reader has not seen the
	 *  end of. A row that is not loaded resolves to NOT complete, the same
	 *  direction as unknown geometry. */
	completionComplete: boolean;
	streaming: boolean;
	unseen: boolean;
	/** The attention names a `completion_token`. */
	hasToken: boolean;
	/** And an `anchor_id` — without one there is no row to have seen. */
	hasAnchor: boolean;
	/** `projection.session_id` and the attention's `conversation_id` both name
	 *  this screen's session: identity is part of the verdict, never assumed. */
	sameConversation: boolean;
	/** There is a relay client to send the acknowledgement through. */
	hasClient: boolean;
}

export function mayAcknowledge(gates: AckGates): boolean {
	return (
		gates.appActive &&
		gates.focused &&
		!gates.blocked &&
		(gates.selectedReply ||
			(gates.anchorVisible && gates.completionComplete && !gates.streaming)) &&
		gates.unseen &&
		gates.hasToken &&
		gates.hasAnchor &&
		gates.sameConversation &&
		gates.hasClient
	);
}

/**
 * The overlays the session screen can hold open, as facts — the native build's
 * stand-in for the web's occlusion check.
 *
 * The web confirms every attempt with `document.elementFromPoint`, and its
 * sheets are full-column scrims, so an open sheet blocks by OCCLUSION. The
 * native viewport measures bounds, not occlusion, which makes this set the
 * ONLY overlay channel the gate has: every sheet the screen can open over the
 * transcript must appear here, or the 500 ms loop acknowledges a completion
 * nobody could see (review round 2, R2-2 — the asks and slash sheets were the
 * miss).
 */
export interface ScreenOverlays {
	/** The run-settings sheet (the model list and the effort rungs, one sheet
	 *  since issue #325). */
	runSettings: boolean;
	/** The read-only folder sheet (the conversation's full path). */
	folder: boolean;
	/** Either bottom panel — todos or subagents (one at a time). */
	panel: boolean;
	/** The queued-questions sheet. */
	asks: boolean;
	/** The slash-command sheet (open while the composer's draft leads with `/`). */
	slash: boolean;
	/** The find sheet (browse mode: the results cover the transcript). */
	find: boolean;
	/** The find navigate bar. Like a panel, it takes a band of the screen and
	 *  the reader is MID-JUMP while it is up — a completion the jump passed
	 *  over has not been read by this app's definition, and the conservative
	 *  arm (hold the ack) is the one the rest of this list takes. */
	findBar: boolean;
}

/** Whether any open overlay holds the screen — the `blocked` gate's own list,
 *  walked as one expression so a test can turn each term on alone. */
export function overlaysBlocked(overlays: ScreenOverlays): boolean {
	return (
		overlays.runSettings ||
		overlays.folder ||
		overlays.panel ||
		overlays.asks ||
		overlays.slash ||
		overlays.find ||
		overlays.findBar
	);
}

/** Verify the response, not just HTTP success. Reading a retained reply advances
 * only through that sequence: the later completion and broad unread survive.
 * A response naming a newer human outcome can never settle the observed one. */
export function settlesCompletion(
	answer: Pick<
		CompletionAttention,
		"conversation_id" | "completion_token" | "unseen" | "human_unread"
	> &
		Partial<Pick<CompletionAttention, "revision">>,
	expected: {
		conversationId: string;
		token: string;
		latestSequence?: number;
		humanSequence?: number;
	},
	latest?: CompletionAttention | null,
): boolean {
	if (
		answer.conversation_id !== expected.conversationId ||
		answer.human_unread != null
	)
		return false;
	const requested = expected.humanSequence ?? expected.latestSequence;
	if (requested !== undefined) {
		const revision = answer.revision;
		if (
			!revision ||
			!validRevision(revision) ||
			revision[1] !== requested ||
			revision[0] < (expected.latestSequence ?? requested)
		)
			return false;
		if (
			latest &&
			(latest.conversation_id !== expected.conversationId ||
				revision[0] < latest.revision[0] ||
				revision[1] < latest.revision[1])
		)
			return false;
		if (expected.humanSequence !== undefined && answer.human_unread !== null)
			return false;
		// The broad head can advance again in flight. It must remain unread;
		// only the exact observed direct sequence was acknowledged.
		if (
			expected.latestSequence !== undefined &&
			requested < expected.latestSequence
		) {
			return (
				answer.unseen === true &&
				answer.completion_token !== expected.token &&
				(answer.completion_token === null || !!answer.completion_token)
			);
		}
		if (revision[0] !== requested) return false;
	}
	return answer.unseen === false && answer.completion_token === expected.token;
}
