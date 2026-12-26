import type { TranscriptEntry } from "@/contracts";
import type { PendingEcho } from "@/features/session/pending-echo";

/**
 * The turn's one live bar, as a host asks `TranscriptList` for it
 * (`liveBar`). The list decides WHETHER it shows (only when the plan it just drew
 * has no live carrier); the host decides whether this surface wants one at all.
 */
export type LiveBarSpec = {
	/** The thinking-gap's own label (the optimistic "Starting with …"); `null`
	 *  is the catalogued "Thinking". */
	label?: string | null;
	/** Seconds the current phase already ran, from the wire; seeds the clock. */
	elapsedS?: number;
	testID?: string;
	/** The reader's message is on screen and unanswered: the turn is underway for
	 *  them before the relay says so, so the bar shows from the send even while
	 *  the newest turn in `entries` is a settled earlier one. */
	unanswered?: boolean;
};

/**
 * Whether the SESSION SCREEN's transcript asks for the live bar, and with what
 * clock seed.
 *
 * Every layout that is not short landscape (`!compact`): a portrait phone, whose
 * working line is not pinned anywhere (#425 removed the second spinner beside the
 * turn bar), AND a tablet, whose working line sat in the inline region under the
 * transcript and so painted a second live indicator beside the shimmering turn bar
 * from the first reasoning frame (measured at 834x1194: two live indicators in 8 of
 * 9 samples). The bar in the transcript is the turn's one indicator there, so the
 * host drops the inline working line while this asks (`sessionWorkingRegion`)
 * rather than keeping both. Short landscape keeps the line in
 * its status sheet/strip (no transcript bar: the sheet is closed in the run, and
 * the strip is its only live signal). A pending ask or approval is the decision
 * card's moment, not a working one: no bar, and the working line stays as it was.
 * `startedS` only seeds the clock once at mount, so passing the per-frame wire
 * value is harmless.
 *
 * `sending` / `unanswered` ask for the SAME bar (label omitted, plain catalogued
 * "Thinking") from the instant Send is tapped — including the multi-second wake
 * of an ended session — until `streaming` and the plan's turn rows carry it, so
 * there is no composer reopening subtext and no hand-over transition.
 */
export const sessionLiveBar = (input: {
	/** Short landscape (`useCompactChrome`). */
	compact: boolean;
	streaming: boolean;
	/** A message send is in flight on the composer (`useComposer().sending`), before
	 *  the stream's first frame. Defaults to `false`. */
	sending?: boolean;
	/** A healthy unanswered message from this send is on screen — still an echo, or
	 *  just projected as a user row (`nextLiveBarBridge`). Defaults to `false`. */
	unanswered?: boolean;
	decisionPending: boolean;
	startedS: number | null;
	testID: string;
}): LiveBarSpec | null => {
	const unanswered = input.unanswered === true || input.sending === true;
	return !input.compact &&
		!input.decisionPending &&
		(input.streaming || unanswered)
		? {
				elapsedS: input.streaming ? (input.startedS ?? 0) : 0,
				testID: input.testID,
				// `label` stays omitted: plain catalogued "Thinking" from tap to hand-over.
				...(unanswered ? { unanswered: true } : {}),
			}
		: null;
};

export type LiveBarBridgeState = {
	sessionId: string;
	/** Command id of the send being bridged (`null` = bridge inactive). */
	commandId: string | null;
	/** `projection.stop_reason` when this send's bridge armed. Compared by CHANGE
	 *  so a stale `"aborted"` from a previous turn never cancels a new send. */
	stopReasonAtStart: string;
	/** Latched once `streaming` is observed for this send: the stream owns liveness
	 *  from then on, so a later turn end can never re-light the bridge. */
	sawStreaming: boolean;
};

export type LiveBarBridgeInput = {
	sessionId: string;
	/** Echoes still owed a projected row (`usePendingEchoes`). */
	echoes: readonly PendingEcho[];
	sending: boolean;
	streaming: boolean;
	/** `projection.stop_reason ?? ""`. */
	stopReason: string;
	/** The header dot's ended verdict (`ended = health === "ended"`, which covers
	 *  `pid === 0` disk folds too — `projection.ended` is never sent over the relay). */
	ended: boolean;
	/** `composer.error !== null`: a failure sentence is showing on the composer. */
	error: boolean;
	entries: readonly TranscriptEntry[];
};

export const initialLiveBarBridge = (
	sessionId: string,
	stopReason = "",
): LiveBarBridgeState => ({
	sessionId,
	commandId: null,
	stopReasonAtStart: stopReason,
	sawStreaming: false,
});

const bridgeState = (
	prev: LiveBarBridgeState,
	sessionId: string,
	commandId: string | null,
	stopReasonAtStart: string,
	sawStreaming: boolean,
): LiveBarBridgeState =>
	prev.sessionId === sessionId &&
	prev.commandId === commandId &&
	prev.stopReasonAtStart === stopReasonAtStart &&
	prev.sawStreaming === sawStreaming
		? prev
		: { sessionId, commandId, stopReasonAtStart, sawStreaming };

/**
 * Pure, timer-free hand-off state from a healthy send echo to its projected user
 * row and on to the runtime's `streaming` flag.
 *
 * 1. Any healthy echo (`failure === undefined`, `outbox === undefined`, whether
 *    `accepted: false` or `accepted: true`) arms/keeps the bridge on its
 *    `commandId`, capturing the current `stop_reason` so a pre-existing
 *    `"aborted"` is never mistaken for a new stop. Failed (`refused`/`unconfirmed`)
 *    and outbox (`waiting`/`exhausted`/`discarded`) rows never arm it: their
 *    captions and Retry/Discard remedies own the screen.
 * 2. Once the echo resolves with no healthy echo left, the bridge holds ONLY while
 *    the turn has not streamed (`!sawStreaming`, `!streaming`), the session has not
 *    ended, no composer error is showing, `stop_reason` has not changed since
 *    bridge start (post-bridge abort/completion), and the LAST row of `entries`
 *    is THIS send's own user/steer row (`id === commandId`). `sending` is NOT a
 *    condition: the POST fetch ACK and the SSE user-row projection arrive from
 *    independent event sources in EITHER order, so while `sending` is still true
 *    the bridge stays armed and `sessionLiveBar` renders via `sending` anyway.
 *    An echo withdrawn by a pre-dispatch failure never projects that row (and
 *    raises `error`), so its bridge ends instead of shimmering over an error.
 */
export const nextLiveBarBridge = (
	prev: LiveBarBridgeState,
	input: LiveBarBridgeInput,
): LiveBarBridgeState => {
	const base =
		prev.sessionId === input.sessionId
			? prev
			: initialLiveBarBridge(input.sessionId, input.stopReason);
	// A composer failure sentence owns the screen: never shimmer Thinking above
	// an error, even while a stale echo is still listed.
	if (input.error) {
		return bridgeState(base, input.sessionId, null, input.stopReason, false);
	}
	let healthyEcho: PendingEcho | undefined;
	for (const echo of input.echoes) {
		if (echo.failure === undefined && echo.outbox === undefined)
			healthyEcho = echo;
	}
	if (healthyEcho !== undefined) {
		const sameSend = base.commandId === healthyEcho.commandId;
		return bridgeState(
			base,
			input.sessionId,
			healthyEcho.commandId,
			sameSend ? base.stopReasonAtStart : input.stopReason,
			sameSend ? base.sawStreaming || input.streaming : input.streaming,
		);
	}
	if (base.commandId === null || base.sawStreaming || input.streaming) {
		return bridgeState(base, input.sessionId, null, input.stopReason, false);
	}
	const last = input.entries[input.entries.length - 1];
	const active =
		!input.ended &&
		input.stopReason === base.stopReasonAtStart &&
		last !== undefined &&
		last.id === base.commandId &&
		(last.kind === "user" || last.kind === "steer");
	return active
		? base
		: bridgeState(base, input.sessionId, null, input.stopReason, false);
};

/**
 * The inline working region's node: the working line, unless the transcript's live
 * bar is asked for (`bar !== null`), in which case `null`. The one place the
 * route's "bar XOR line" rule lives, so a test drives the real decision and the
 * route cannot drift from it: both painted was the tablet duplicate. `null` is
 * filtered out of the region by the route, so no empty row or gap is left where the
 * line was. The compact status sheet reads the line itself, not this.
 */
export const sessionWorkingRegion = <T>(
	bar: LiveBarSpec | null,
	workingLine: T,
): T | null => (bar !== null ? null : workingLine);
