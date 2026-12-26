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
	/** Command id of the currently armed send; `null` whenever `active` is false
	 *  (clean inactive shape — `handledIds` owns retirement memory, not a retained
	 *  single `commandId`). */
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
	/** Bounded ordered list (newest last, max 64) of `commandId`s this bridge
	 *  instance has EVER adopted or retired, plus every healthy echo `commandId`
	 *  present at a retirement frame. `command_id` is a fresh UUID per send
	 *  (`envelopeStore.reserveId()`): once a send's id has been handled it must
	 *  NEVER arm `Thinking` again. Healthy echoes already listed on a terminal
	 *  frame belong to the terminal state that just ended A, so they are
	 *  tombstoned alongside A — a single retained `commandId` lets React's
	 *  pre-commit re-render adopt a second lingering echo on the very next pass,
	 *  and forgets A as soon as a later send B overwrites `commandId`. The ONLY
	 *  exception is an explicit `exhausted → waiting` transition on `exhaustedIds`. */
	handledIds: readonly string[];
	/** Ordered, deduped `commandId`s (in `input.echoes` order, max 64) whose echo
	 *  in the latest input frame has `outbox === "exhausted" && failure === undefined`.
	 *  Tracks WHICH handled ids stopped trying on the immediately preceding frame
	 *  so only an explicit Retry (`outbox.retryNow`: `exhausted → waiting`) can
	 *  revive them — never a stale lingering echo after an abort or `error`. */
	exhaustedIds: readonly string[];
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
	handledIds: [],
	exhaustedIds: [],
});

const HANDLED_IDS_LIMIT = 64;
const EXHAUSTED_IDS_LIMIT = 64;

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Snapshot the frame's `exhausted` (non-failure) echo ids in first-occurrence
 * `echoes` order (max `EXHAUSTED_IDS_LIMIT`). Reuses `prevIds` by reference when
 * contents are unchanged so unchanged frames keep `prev` reference-equal.
 */
const nextExhaustedIdsFor = (
	prevIds: readonly string[],
	echoes: readonly PendingEcho[],
): readonly string[] => {
	const seen = new Set<string>();
	const next: string[] = [];
	for (const echo of echoes) {
		if (echo.outbox !== "exhausted" || echo.failure !== undefined) continue;
		if (seen.has(echo.commandId)) continue;
		seen.add(echo.commandId);
		next.push(echo.commandId);
		if (next.length >= EXHAUSTED_IDS_LIMIT) break;
	}
	return sameIds(prevIds, next) ? prevIds : next;
};

/**
 * Append ids not yet in `prev` (deduped, input order preserved) and keep the last
 * `HANDLED_IDS_LIMIT`. Returns the SAME array reference when nothing new was
 * added so unchanged frames keep `bridgeState` reference-equal to `prev`.
 */
const addHandled = (
	prev: readonly string[],
	ids: readonly string[],
): readonly string[] => {
	const seen = new Set(prev);
	const added: string[] = [];
	for (const id of ids) {
		if (seen.has(id)) continue;
		seen.add(id);
		added.push(id);
	}
	if (added.length === 0) return prev;
	return [...prev, ...added].slice(-HANDLED_IDS_LIMIT);
};

const bridgeState = (
	prev: LiveBarBridgeState,
	next: LiveBarBridgeState,
): LiveBarBridgeState =>
	prev.sessionId === next.sessionId &&
	prev.commandId === next.commandId &&
	prev.active === next.active &&
	prev.stopReasonAtStart === next.stopReasonAtStart &&
	prev.sawStreaming === next.sawStreaming &&
	prev.sawWake === next.sawWake &&
	prev.handledIds === next.handledIds &&
	sameIds(prev.exhaustedIds, next.exhaustedIds)
		? prev
		: next;

/**
 * Healthy echoes carry `Thinking` liveness (`unanswered`):
 * - `outbox === undefined`: the composer's own in-flight / ACK'd send.
 * - `outbox === "waiting"`: the outbox is ACTIVELY retrying the SAME `commandId`
 *   in the background after an ambiguous/temporary failure. It now renders NO
 *   `waiting` subtext (that subtext jittered layout), and an ambiguous 504 into
 *   `waiting` leaves `composer.error` and `retained` null — so `Thinking` must
 *   stay lit continuously across the hand-off into `waiting` with no dropout.
 * - `exhausted` (stopped trying, Retry/Discard shown) and `discarded` (reader
 *   stopped it, put-back on tap) are NEVER healthy: they are not in-progress
 *   work and must not shimmer `Thinking` over their caption/remedy. Any
 *   `failure` (`refused`/`unconfirmed`) is likewise never healthy.
 */
const isHealthyEcho = (echo: PendingEcho): boolean =>
	echo.failure === undefined &&
	(echo.outbox === undefined || echo.outbox === "waiting");

/**
 * Pure, timer-free hand-off state from a healthy send echo to its projected user
 * row and on to the runtime's `streaming` flag. Terminal gates apply UNIFORMLY
 * to the tracked send, both while its echo is still listed and after its user
 * row projects — an unprojected `accepted` echo has no timeout and is not
 * withdrawn by an abort or turn end, so an echo's mere presence never bypasses
 * them.
 *
 * 1. Arm on a healthy echo (`isHealthyEcho`: no `failure`, `outbox` undefined
 *    or actively retrying `"waiting"`) whose `commandId` is NOT in `handledIds`
 *    — OR is in `exhaustedIds` from the prior frame and is NOW `"waiting"`
 *    (`revivedIds`, an `exhausted → waiting` edge) — while idle; pick the NEWEST
 *    (last) such echo, so older lingering unprojected rows never outrank a newer
 *    tap. Snapshot `stop_reason` so a stale `"aborted"` from the previous turn
 *    never cancels a new send. Once armed, NEVER swap to another echo mid-bridge.
 *    Why `exhausted → waiting` is safe: only `outbox.retryNow` (the reader tapping
 *    Retry on an `exhausted` row) restarts a stopped outbox job under the SAME
 *    `commandId` (`outbox.ts`), flipping its echo straight from `exhausted` to
 *    `waiting`. A stale lingering echo after an abort/`stopReason` change or
 *    `error` (`F1`/`F2`) never went through `outbox: "exhausted"` on the prior
 *    frame, so its tombstone in `handledIds` still bars re-arming. The revived id
 *    stays in `handledIds` (never erased from tombstone history) and `exhaustedIds`
 *    moves to `currentExhaustedIds` (no longer listing it), so it cannot revive a
 *    second time on later linger frames without a fresh `exhausted` stop.
 * 2. Retire (`active: false`, `commandId: null`) ATOMICALLY in its own transition
 *    on any uniform gate failure — NEVER adopting another echo in the same branch
 *    or on the same input frame:
 *    - `error`: a composer failure sentence owns the screen;
 *    - `sawStreaming` (`streaming` observed true for this send): the stream and
 *      `plan.newestTurn` own liveness from then on, never re-lit by a turn end;
 *    - `stopReason` changed since THIS send armed (post-send abort/completion);
 *    - ended-AGAIN (`sawWake && ended`): `ended` may still be true from before tap
 *      while an ended session wakes (the header dot stays `Ended` until a new
 *      live `pid` projects, after ACK and user row!), which must NOT drop the
 *      bridge. Only leaving `ended` (`sawWake` latched) and becoming `ended`
 *      again disarms it;
 *    - neither its healthy echo (`trackedEcho`) nor its own projected tail row
 *      (`last.id === commandId`, `user` or `steer`) is on screen: a pre-dispatch
 *      withdrawal that never projected ends the bridge instead of shimmering.
 * 3. The composer's `sending` flag is NOT an input: POST ACK and SSE user-row
 *    projection arrive in either order, and `sending` also covers non-turn slash
 *    commands. `handledIds` (not a single retained `commandId`) remembers every
 *    adopted/retired id, so neither React's pre-commit render loop nor a later
 *    send overwriting `commandId` can re-arm a retired send's lingering echo.
 */
export const nextLiveBarBridge = (
	prev: LiveBarBridgeState,
	input: LiveBarBridgeInput,
): LiveBarBridgeState => {
	const base =
		prev.sessionId === input.sessionId
			? prev
			: initialLiveBarBridge(input.sessionId, input.stopReason, input.ended);

	const last = input.entries[input.entries.length - 1];
	const currentExhaustedIds = nextExhaustedIdsFor(
		base.exhaustedIds,
		input.echoes,
	);

	if (base.active && base.commandId !== null) {
		// Already armed on this send: keep its identity and start snapshot.
		const commandId = base.commandId;
		const stopAtStart = base.stopReasonAtStart;
		const sawStreamingNow = base.sawStreaming || input.streaming;
		const sawWakeNow = base.sawWake || !input.ended || input.streaming;
		let trackedEcho: PendingEcho | undefined;
		for (const echo of input.echoes) {
			if (echo.commandId === commandId && isHealthyEcho(echo)) {
				trackedEcho = echo;
				break;
			}
		}
		const stillActive =
			!input.error &&
			!sawStreamingNow &&
			input.stopReason === stopAtStart &&
			!(sawWakeNow && input.ended) &&
			(trackedEcho !== undefined ||
				(last !== undefined &&
					last.id === commandId &&
					(last.kind === "user" || last.kind === "steer")));

		if (stillActive) {
			return bridgeState(prev, {
				sessionId: input.sessionId,
				commandId,
				active: true,
				stopReasonAtStart: stopAtStart,
				sawStreaming: sawStreamingNow,
				sawWake: sawWakeNow,
				handledIds: base.handledIds,
				exhaustedIds: currentExhaustedIds,
			});
		}

		// Atomic retire in THIS frame: tombstone this send plus every healthy echo
		// already listed on the terminal frame (they belong to the turn state that
		// just ended A, not a fresh send), so the next render-phase pass on this
		// same input has no unhandled sibling echo to adopt. Keep observed latches
		// while inactive (reference stability); Branch B snapshots fresh latches.
		const terminalIds = [commandId];
		for (const echo of input.echoes) {
			if (isHealthyEcho(echo)) terminalIds.push(echo.commandId);
		}
		return bridgeState(prev, {
			sessionId: input.sessionId,
			commandId: null,
			active: false,
			stopReasonAtStart: input.stopReason,
			sawStreaming: sawStreamingNow,
			sawWake: sawWakeNow,
			handledIds: addHandled(base.handledIds, terminalIds),
			exhaustedIds: currentExhaustedIds,
		});
	}

	// Explicit outbox Retry (`retryNow`) is the ONLY `exhausted → waiting` source:
	// the id was `exhausted` on the prior frame (`base.exhaustedIds`) and is now
	// `"waiting"` (and no longer listed as `exhausted` on this frame).
	const currentExhaustedSet = new Set(currentExhaustedIds);
	const revivedIds = new Set<string>();
	for (const echo of input.echoes) {
		if (
			isHealthyEcho(echo) &&
			echo.outbox === "waiting" &&
			base.exhaustedIds.includes(echo.commandId) &&
			!currentExhaustedSet.has(echo.commandId)
		) {
			revivedIds.add(echo.commandId);
		}
	}

	// Idle: adopt an unhandled healthy id OR a just-revived Retry id (newest/last
	// listed); never a retired id whose healthy echo merely lingers.
	let candidate: PendingEcho | undefined;
	for (const echo of input.echoes) {
		if (
			isHealthyEcho(echo) &&
			(!base.handledIds.includes(echo.commandId) ||
				revivedIds.has(echo.commandId))
		) {
			candidate = echo;
		}
	}
	if (candidate === undefined) {
		return bridgeState(prev, {
			sessionId: input.sessionId,
			commandId: null,
			active: false,
			stopReasonAtStart: base.stopReasonAtStart,
			sawStreaming: base.sawStreaming,
			sawWake: base.sawWake,
			handledIds: base.handledIds,
			exhaustedIds: currentExhaustedIds,
		});
	}

	// Adopt (fresh or revived) and record in `handledIds` immediately — even if a
	// terminal gate rejects it right here. Computing `active` inline (rather than
	// emitting an armed state for a second pass to retire) means a gated-out
	// candidate returns `active: false` once, stays handled, and never re-adopts.
	const commandId = candidate.commandId;
	const stopAtStart = input.stopReason;
	const sawStreamingNow = input.streaming;
	const sawWakeNow = !input.ended || input.streaming;
	const active =
		!input.error &&
		!sawStreamingNow &&
		input.stopReason === stopAtStart &&
		!(sawWakeNow && input.ended);
	return bridgeState(prev, {
		sessionId: input.sessionId,
		commandId: active ? commandId : null,
		active,
		stopReasonAtStart: stopAtStart,
		sawStreaming: sawStreamingNow,
		sawWake: sawWakeNow,
		handledIds: addHandled(base.handledIds, [commandId]),
		exhaustedIds: currentExhaustedIds,
	});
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
