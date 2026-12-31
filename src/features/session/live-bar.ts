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
	suppressElapsed?: boolean;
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
	/** Bounded ordered list (deduped, max 64) of `commandId`s already adopted or
	 *  tombstoned on a retirement frame AND whose echo is CURRENTLY still healthy
	 *  in `input.echoes`. Keeps a continuously lingering healthy echo of a retired
	 *  send (F1/F2) tombstoned, while letting an id that left the healthy set
	 *  (`outbox: "exhausted"`/`"discarded"`, `failure` set, or withdrawn/projected
	 *  out of `input.echoes`) fresh-arm again when a user-initiated Retry or new
	 *  `paintPendingEcho` re-enters the healthy set under the SAME `commandId`. */
	handledIds: readonly string[];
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
});

const HANDLED_IDS_LIMIT = 64;

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * `commandId`s of currently healthy echoes in first-occurrence `echoes` order,
 * bounded to the last `HANDLED_IDS_LIMIT`. On a retirement frame this tombstones
 * every healthy echo belonging to the terminal state that just ended A.
 */
const healthyIds = (echoes: readonly PendingEcho[]): readonly string[] => {
	const seen = new Set<string>();
	const next: string[] = [];
	for (const echo of echoes) {
		if (!isHealthyEcho(echo) || seen.has(echo.commandId)) continue;
		seen.add(echo.commandId);
		next.push(echo.commandId);
	}
	return next.length > HANDLED_IDS_LIMIT
		? next.slice(-HANDLED_IDS_LIMIT)
		: next;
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
	sameIds(prev.handledIds, next.handledIds)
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
 *    or actively retrying `"waiting"`) whose `commandId` is NOT in `keptHandled`
 *    (`handledIds` pruned to ids still healthy in `input.echoes`) while idle and
 *    neither `error` nor `streaming` is showing; pick the NEWEST (last) such
 *    echo, so older lingering unprojected rows never outrank a newer tap.
 *    Snapshot `stop_reason` so a stale `"aborted"` from the previous turn never
 *    cancels a new send. Once armed, NEVER swap to another echo mid-bridge.
 *    Why pruning `handledIds` to currently healthy echoes is safe and covers
 *    both Retry paths: a passively lingering echo (F1's `[B, A]` after abort or
 *    `error`, F2's A after B is withdrawn) NEVER leaves the healthy set, so its
 *    id STAYS in `keptHandled` and never re-arms. By contrast, a send that stops
 *    trying (`outbox: "exhausted"`) or fails unconfirmed (`failure` set, cleared
 *    by `use-composer.retry()`'s `paintPendingEcho` under the retained UUID)
 *    leaves the healthy set first — dropping its tombstone — and only re-enters
 *    the healthy set on an explicit user Retry / fresh repaint, starting a new
 *    recovery episode with fresh `stopAtStart` / `sawWake` / `sawStreaming`
 *    latches. Holding off adoption while `input.error || input.streaming` makes
 *    that revival independent of whether React batches `setError(null)` with
 *    `paintPendingEcho` or renders them on consecutive passes.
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
 *    commands. `handledIds` (pruned on idle frames to ids whose echo is STILL
 *    healthy in `input.echoes`) keeps continuously lingering retired echoes
 *    from re-arming on React's pre-commit render loop, without tombstoning an
 *    id across a real retry episode (`exhausted` stop or `unconfirmed` failure)
 *    that leaves and re-enters the healthy set under the SAME `commandId`.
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
			// Leave `handledIds` untouched while armed: this branch never adopts,
			// and any exit either overwrites it (`healthyIds` on retirement) or
			// prunes it (`keptHandled` on idle). Preserving it keeps the exact armed
			// reference across echo projection (`echoes` -> `[]`, tail user row).
			return bridgeState(prev, {
				sessionId: input.sessionId,
				commandId,
				active: true,
				stopReasonAtStart: stopAtStart,
				sawStreaming: sawStreamingNow,
				sawWake: sawWakeNow,
				handledIds: base.handledIds,
			});
		}

		// Atomic retire in THIS frame: tombstone every currently-present healthy
		// echo on the terminal frame (they belong to the turn state that just ended
		// A, not a fresh send), so the next render-phase pass on this same input has
		// no unhandled sibling echo to adopt — while an `exhausted` or `failure`
		// echo (not healthy now) is NOT trapped on its way out. Keep observed
		// latches while inactive (reference stability); idle snapshots fresh latches.
		return bridgeState(prev, {
			sessionId: input.sessionId,
			commandId: null,
			active: false,
			stopReasonAtStart: input.stopReason,
			sawStreaming: sawStreamingNow,
			sawWake: sawWakeNow,
			handledIds: healthyIds(input.echoes),
		});
	}

	// Idle only: prune `handledIds` to ids whose echo is STILL healthy in this
	// frame's `input.echoes`. Reuses `base.handledIds` by reference when nothing
	// dropped out so unchanged idle frames stay reference-equal.
	const healthyIdSet = new Set<string>();
	for (const echo of input.echoes) {
		if (isHealthyEcho(echo)) healthyIdSet.add(echo.commandId);
	}
	const filteredHandled = base.handledIds.filter((id) => healthyIdSet.has(id));
	const keptHandled = sameIds(base.handledIds, filteredHandled)
		? base.handledIds
		: filteredHandled;

	// Order-independence guard: never adopt (or newly tombstone) candidates while
	// composer `error` or `streaming` is showing. Whether Retry's `setError(null)`
	// and `paintPendingEcho` commit together or on consecutive passes, A fresh-arms
	// on the first frame where `error === false` and A's echo is healthy.
	if (input.error || input.streaming) {
		return bridgeState(prev, {
			sessionId: input.sessionId,
			commandId: null,
			active: false,
			stopReasonAtStart: base.stopReasonAtStart,
			sawStreaming: base.sawStreaming,
			sawWake: base.sawWake,
			handledIds: keptHandled,
		});
	}

	// Idle: adopt the newest (last) unhandled healthy id; never a retired id whose
	// healthy echo merely lingered continuously.
	let candidate: PendingEcho | undefined;
	const keptSet = new Set(keptHandled);
	for (const echo of input.echoes) {
		if (isHealthyEcho(echo) && !keptSet.has(echo.commandId)) {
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
			handledIds: keptHandled,
		});
	}

	const commandId = candidate.commandId;
	const stopAtStart = input.stopReason;
	const sawStreamingNow = input.streaming;
	const sawWakeNow = !input.ended || input.streaming;
	const active =
		!input.error && !sawStreamingNow && !(sawWakeNow && input.ended);
	return bridgeState(prev, {
		sessionId: input.sessionId,
		commandId: active ? commandId : null,
		active,
		stopReasonAtStart: stopAtStart,
		sawStreaming: sawStreamingNow,
		sawWake: sawWakeNow,
		handledIds: addHandled(keptHandled, [commandId]),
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
