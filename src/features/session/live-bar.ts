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
 * `unanswered` (from `nextLiveBarBridge`) asks for the SAME bar (label omitted,
 * plain catalogued "Thinking") from the instant Send is tapped — including the
 * multi-second wake of an ended session — until `streaming` and the plan's turn
 * rows carry it, so there is no composer reopening subtext and no hand-over
 * transition. The composer's raw `sending` flag is deliberately NOT an input:
 * it also goes true for non-turn slash commands (`/help`, `/model`) that never
 * paint an echo or start a turn. Normal prompt/steer sends paint a healthy echo
 * synchronously at tap (`paintPendingEcho` before `beforeSend`) so `unanswered`
 * covers them from tap; when no echo can be painted `composer.error` is set and
 * nothing should shimmer.
 */
export const sessionLiveBar = (input: {
	/** Short landscape (`useCompactChrome`). */
	compact: boolean;
	streaming: boolean;
	/** A healthy unanswered message from this send is on screen — still an echo, or
	 *  just projected as a user row (`nextLiveBarBridge`). Defaults to `false`. */
	unanswered?: boolean;
	decisionPending: boolean;
	startedS: number | null;
	testID: string;
}): LiveBarSpec | null => {
	return !input.compact &&
		!input.decisionPending &&
		(input.streaming || input.unanswered === true)
		? {
				elapsedS: input.streaming ? (input.startedS ?? 0) : 0,
				testID: input.testID,
				// `label` stays omitted: plain catalogued "Thinking" from tap to hand-over.
				...(input.unanswered === true ? { unanswered: true } : {}),
			}
		: null;
};

export type LiveBarBridgeState = {
	sessionId: string;
	/** Tracked command id. RETAINED after `active` goes false until a different
	 *  new send's command id is adopted, so a lingering echo of this retired id
	 *  can never re-arm `unanswered` (`null` only before the first send). */
	commandId: string | null;
	/** Whether this tracked send currently asks for `unanswered`. */
	active: boolean;
	/** `projection.stop_reason` when THIS `commandId` first armed. Compared by
	 *  CHANGE so a stale `"aborted"` from a previous turn never cancels a new send. */
	stopReasonAtStart: string;
	/** Latched once `streaming` is observed true for THIS `commandId`: the stream
	 *  owns liveness from then on, so a later turn end can never re-light it. */
	sawStreaming: boolean;
	/** Latched once the session has been observed non-ended (`!ended` or
	 *  `streaming`) for THIS `commandId`. Distinguishes an ended session's FIRST
	 *  wake (still `ended` on the header dot long after ACK — keep Thinking) from
	 *  an ended-AGAIN transition after it already woke (disarm). */
	sawWake: boolean;
};

export type LiveBarBridgeInput = {
	sessionId: string;
	/** Echoes still owed a projected row (`usePendingEchoes`). */
	echoes: readonly PendingEcho[];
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
	ended = false,
): LiveBarBridgeState => ({
	sessionId,
	commandId: null,
	active: false,
	stopReasonAtStart: stopReason,
	sawStreaming: false,
	sawWake: !ended,
});

const bridgeState = (
	prev: LiveBarBridgeState,
	sessionId: string,
	commandId: string | null,
	active: boolean,
	stopReasonAtStart: string,
	sawStreaming: boolean,
	sawWake: boolean,
): LiveBarBridgeState =>
	prev.sessionId === sessionId &&
	prev.commandId === commandId &&
	prev.active === active &&
	prev.stopReasonAtStart === stopReasonAtStart &&
	prev.sawStreaming === sawStreaming &&
	prev.sawWake === sawWake
		? prev
		: {
				sessionId,
				commandId,
				active,
				stopReasonAtStart,
				sawStreaming,
				sawWake,
			};

const isHealthyEcho = (echo: PendingEcho): boolean =>
	echo.failure === undefined && echo.outbox === undefined;

/**
 * Pure, timer-free hand-off state from a healthy send echo to its projected user
 * row and on to the runtime's `streaming` flag. Terminal gates apply UNIFORMLY
 * to the tracked send, both while its echo is still listed and after its user
 * row projects — an unprojected `accepted` echo has no timeout and is not
 * withdrawn by an abort or turn end, so an echo's mere presence never bypasses
 * them.
 *
 * 1. Arm on the FIRST healthy echo (`failure` and `outbox` undefined) while idle,
 *    snapshotting `stop_reason` so a stale `"aborted"` from the previous turn never
 *    cancels a new send. Once armed, NEVER swap to another echo mid-bridge.
 * 2. Retire (`active: false`, keeping `commandId` so its lingering echo cannot
 *    re-arm) on any uniform gate failure:
 *    - `error`: a composer failure sentence owns the screen;
 *    - `sawStreaming` (`streaming` observed true for this send): the stream and
 *      `plan.newestTurn` own liveness from then on, never re-lit by a turn end;
 *    - `stopReason` changed since THIS send armed (post-send abort/completion);
 *    - ended-AGAIN (`sawWake && ended`): `ended` may still be true from before tap
 *      while an ended session wakes (the header dot stays `Ended` until a new
 *      live `pid` projects, after ACK and user row!), which must NOT drop the
 *      bridge. Only leaving `ended` (`sawWake` latched) and becoming `ended`
 *      again disarms it;
 *    - neither its healthy echo (`nextEcho`) nor its own projected tail row
 *      (`last.id === commandId`, `user` or `steer`) is on screen: a pre-dispatch
 *      withdrawal that never projected ends the bridge instead of shimmering.
 * 3. The composer's `sending` flag is NOT an input: POST ACK and SSE user-row
 *    projection arrive in either order, and `sending` also covers non-turn slash
 *    commands. `commandId` is retained on retire so a later frame with the same
 *    lingering echo never re-arms it; only a DIFFERENT new healthy echo can arm.
 */
export const nextLiveBarBridge = (
	prev: LiveBarBridgeState,
	input: LiveBarBridgeInput,
): LiveBarBridgeState => {
	const base =
		prev.sessionId === input.sessionId
			? prev
			: initialLiveBarBridge(input.sessionId, input.stopReason, input.ended);

	let commandId: string | null;
	let stopAtStart: string;
	let sawStreamingNow: boolean;
	let sawWakeNow: boolean;
	let nextEcho: PendingEcho | undefined;

	if (base.active && base.commandId !== null) {
		// Already armed on this send: keep its identity and start snapshot.
		commandId = base.commandId;
		stopAtStart = base.stopReasonAtStart;
		sawStreamingNow = base.sawStreaming || input.streaming;
		sawWakeNow = base.sawWake || !input.ended || input.streaming;
		for (const echo of input.echoes) {
			if (echo.commandId === commandId && isHealthyEcho(echo)) {
				nextEcho = echo;
				break;
			}
		}
	} else {
		// Idle (or never armed): adopt only a DIFFERENT command id, never the
		// just-retired one whose healthy echo may still linger unprojected.
		let freshEcho: PendingEcho | undefined;
		for (const echo of input.echoes) {
			if (isHealthyEcho(echo) && echo.commandId !== base.commandId) {
				freshEcho = echo;
				break;
			}
		}
		if (freshEcho === undefined) {
			return bridgeState(
				base,
				input.sessionId,
				base.commandId,
				false,
				base.stopReasonAtStart,
				base.sawStreaming,
				base.sawWake,
			);
		}
		commandId = freshEcho.commandId;
		nextEcho = freshEcho;
		stopAtStart = input.stopReason;
		sawStreamingNow = input.streaming;
		sawWakeNow = !input.ended || input.streaming;
	}

	const last = input.entries[input.entries.length - 1];
	const active =
		!input.error &&
		!sawStreamingNow &&
		input.stopReason === stopAtStart &&
		!(sawWakeNow && input.ended) &&
		(nextEcho !== undefined ||
			(last !== undefined &&
				last.id === commandId &&
				(last.kind === "user" || last.kind === "steer")));
	return bridgeState(
		base,
		input.sessionId,
		commandId,
		active,
		stopAtStart,
		sawStreamingNow,
		sawWakeNow,
	);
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
