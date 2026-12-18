/**
 * The decisions the composer's keyboard-controller driver makes, as pure
 * functions, and the worklets that carry them out (`keyboardMotionHandlers`):
 * what a per-frame keyboard height does to the lift (`rideOffset`), whether a
 * motion is a lift (`shouldHoldLift`), what the keyboard store's frame does while
 * a motion runs (`frameAction`) and where the lift rests when it ends
 * (`settleDecision`, `settleOffset`).
 *
 * WHY HERE. The handlers that call these run on reanimated's UI runtime, where
 * a call is legal only into another worklet (`composer-worklets.test.ts` is the
 * story of the launch crash a plain callee causes). The store's frame, native
 * motion and final settle all write the offset on UI, so no deferred JS setter
 * can undo a terminal hide or overwrite a newer native motion.
 */

/** Below this many points a finished motion and the settled overlap are the
 *  same frame measured twice (rounding of a native float against the integer
 *  overlap the store publishes), so landing on the overlap is invisible. At or
 *  above it, the two are DIFFERENT keyboards — see `settleOffset`. */
export const SETTLE_SNAP_LIMIT = 2;

/**
 * The lift for one keyboard frame. The native height is the lift verbatim; the
 * guard is for a frame that is not a height at all (the library reports
 * `NaN`-free numbers today, but an overshoot spring can dip a hair below 0 and a
 * negative lift would pull the composer DOWN through the safe-area padding).
 */
export const rideOffset = (height: number): number => {
	"worklet";
	return Number.isFinite(height) && height > 0 ? height : 0;
};

/**
 * Where the lift should rest once the library's motion has ended: the settled
 * overlap when `current` is within `SETTLE_SNAP_LIMIT` of it, otherwise `current`
 * untouched.
 *
 * NEVER SNAP A LARGE DELTA. On Android the keyboard store's `keyboardDidShow`
 * arrives AFTER the library's `onEnd` (the store has no `willShow` there), so at
 * `onEnd` the target is still the PREVIOUS keyboard's: 0 on a show, the old
 * height on a hide. Snapping to it would drop the composer to the floor and let
 * it climb back when the real frame lands. Leaving the offset alone is always
 * safe, since the store's own timed lift follows once its frame does, from where
 * the motion stopped.
 */
export const settleOffset = (current: number, target: number): number => {
	"worklet";
	const delta = Math.abs(current - target);
	return delta > 0 && delta < SETTLE_SNAP_LIMIT ? target : current;
};

/**
 * Whether a motion that is starting is a LIFT, so the screen must freeze its
 * transcript slack until the settled box is published (`onLift(true)`, PR #230
 * M2). `destination` is the `height` the library's `onStart` reports: the
 * DESTINATION of the motion, not where it is now.
 *
 * WHY THE DESTINATION AND NOT `liftTarget`. On Android the store's frame
 * (`keyboardDidShow`) lands AFTER the library's `onEnd`, so at `onStart` the
 * store's target is still the previous keyboard's and would equal the offset on
 * every show: the lift would never be reported and the screen's slack would
 * chase the composer's own height. The motion's own destination is known at its
 * start on both platforms. Whole points on both sides, as the box tag compares.
 */
export const shouldHoldLift = (
	offset: number,
	destination: number,
): boolean => {
	"worklet";
	return Math.round(rideOffset(destination)) !== Math.round(offset);
};

/** What the lift does with a keyboard-store frame. */
export type FrameAction = "snap" | "hold" | "tween";

/**
 * The store's frame, as the lift's driver sees it.
 *
 * - `tween`: no library motion runs, so the store's timed lift is the driver
 *   (a frame the library never reports, a platform without the module).
 * - `hold`: a library motion runs and owns the offset; the frame must not start
 *   a second tween over it. It is REMEMBERED, so the end of the motion can repair
 *   a divergence (`settleDecision`).
 * - `snap`: a terminal hidden frame for the current motion, if any.
 *
 * AN INTERACTIVE DRAG NEVER HOLDS (PR C). On iOS a finger-driven dismissal is
 * reported ONLY as `onInteractive` frames (the library emits no start, and no
 * end when the keyboard springs back up), so nothing will call `onEnd` for it:
 * a held frame would strand the lift where the last drag frame left it. The
 * RELEASE is the store's frame (`keyboardWillChangeFrame`), and it tweens the
 * lift from the drag's last height to the frame's overlap. When the release is a
 * dismissal the library's `onStart` follows and takes the offset over
 * (`cancelAnimation`), so the tween is only ever the first leg of the same move.
 *
 * WHY A HIDDEN FRAME PREEMPTS MOTION (the stuck-motion rule). The store emits a
 * hidden frame only from `keyboardDidHide` (iOS's hide `willChangeFrame` keeps
 * `visible`, `keyboard-frame.ts`), and a `did` event is the OS saying the
 * keyboard has left the screen. A `motionActive` that outlives it never got its
 * `onEnd` (an Android activity paused mid-animation), and holding the flag would
 * silence the timed fallback until the next library motion. On iOS a hide
 * also revokes old controller frames: a late end can report the old
 * keyboard's full height, not just the final zero of the hide.
 */
export const frameAction = (
	visible: boolean,
	motionActive: boolean,
	interactive = false,
): FrameAction => {
	"worklet";
	if (!visible) return "snap";
	return motionActive && !interactive ? "hold" : "tween";
};

/**
 * Where the lift rests when the library's motion ended: the settled overlap
 * when a store frame was held during the motion (`frameAction` -> `hold`) or the
 * two are within `SETTLE_SNAP_LIMIT`, otherwise `current` untouched.
 *
 * A HELD FRAME IS AUTHORITATIVE. The library's final height is the keyboard
 * VIEW's frame and the store's overlap is `window.height - screenY`; on iPad
 * floating, split view and Stage Manager they differ by tens of points
 * (198 vs 168), and `publishBox` discards every box whose offset is not the
 * overlap (TestFlight 753 class). The frame arrived while the motion ran, so it
 * describes THIS motion's end and the offset is brought to it.
 *
 * A frame that has NOT been held is the stale Android case (`settleOffset`):
 * the target still belongs to the previous keyboard, so it is left alone and the
 * store's timed lift follows when its frame lands.
 */
export const settleDecision = ({
	current,
	target,
	frameSeenDuringMotion,
}: {
	current: number;
	target: number;
	frameSeenDuringMotion: boolean;
}): number => {
	"worklet";
	return frameSeenDuringMotion ? target : settleOffset(current, target);
};

type SharedNumber = { value: number };

export type KeyboardMotionState = {
	revision: number;
	startRevision: number;
	owner: "idle" | "controller" | "interactive";
	overlap: number;
	duration: number;
	destination: number;
	held: boolean;
};

export const KEYBOARD_MOTION_IDLE: KeyboardMotionState = {
	revision: 0,
	startRevision: 0,
	owner: "idle",
	overlap: 0,
	duration: 200,
	destination: 0,
	held: false,
};

/** Both native streams meet on the UI runtime. JS only observes the lift and
 * requests a fresh measurement; it never writes back a captured offset. A
 * revision belongs to one owner and also tags its deferred JS notifications. */
export const keyboardMotionHandlers = <Offset extends SharedNumber>(deps: {
	keyboardOffset: Offset;
	motionState: { value: KeyboardMotionState };
	ios: boolean;
	reducedMotion: boolean;
	cancelAnimation: (value: Offset) => void;
	withTiming: (
		to: number,
		config: { duration: number },
		callback: (finished?: boolean) => void,
	) => number;
	runOnJS: (fn: (revision: number) => void) => (revision: number) => void;
	holdLift: () => void;
	publishSoon: (revision: number) => void;
}) => {
	const {
		keyboardOffset,
		motionState,
		ios,
		reducedMotion,
		cancelAnimation,
		withTiming,
		runOnJS,
		holdLift,
		publishSoon,
	} = deps;
	const reportHold = (revision: number) => {
		if (motionState.value.revision === revision) holdLift();
	};
	const reportSettle = (revision: number) => {
		if (motionState.value.revision === revision) publishSoon(revision);
	};
	const tween = (target: number, duration: number, revision: number) => {
		"worklet";
		keyboardOffset.value = withTiming(target, { duration }, (finished) => {
			"worklet";
			if (finished) runOnJS(reportSettle)(revision);
		});
	};
	const applyFrame = (
		frame: { visible: boolean; overlap: number; duration: number },
		seed = false,
		hideAtRevision?: number,
	) => {
		"worklet";
		const state = motionState.value;
		// An initial hidden snapshot (not a didHide) cannot revoke a controller
		// show that has already started, notably before Android's first didShow.
		if (seed && !frame.visible) return;
		// A native iOS show can start while the previous hide waits in runOnUI.
		// Retire its store overlap without revoking the newer controller. Only a
		// native start can supersede the hide, not a late move or interactive frame.
		if (
			ios &&
			!frame.visible &&
			hideAtRevision !== undefined &&
			state.startRevision > hideAtRevision &&
			state.destination > 0
		) {
			motionState.value = { ...state, overlap: 0, held: false };
			return;
		}
		const overlap = frame.visible ? frame.overlap : 0;
		const action = frameAction(
			frame.visible,
			state.owner !== "idle",
			state.owner === "interactive",
		);
		if (action === "hold") {
			motionState.value = {
				...state,
				overlap,
				duration: frame.duration,
				held: !seed,
			};
			return;
		}
		// didHide and a store-driven drag release revoke the previous writer on
		// UI before touching its offset, including any tween already in flight.
		const revision = state.revision + 1;
		motionState.value = {
			...state,
			revision,
			owner: "idle",
			overlap,
			duration: frame.duration,
			held: false,
		};
		if (action === "snap" || seed) {
			keyboardOffset.value = overlap;
			runOnJS(reportSettle)(revision);
			return;
		}
		if (shouldHoldLift(keyboardOffset.value, overlap))
			runOnJS(reportHold)(revision);
		tween(overlap, frame.duration, revision);
	};
	return {
		applyFrame,
		controller: {
			onStart: (event: { height: number }) => {
				"worklet";
				const state = motionState.value;
				const revision = state.revision + 1;
				const destination = rideOffset(event.height);
				motionState.value = {
					...state,
					revision,
					startRevision: revision,
					owner: "controller",
					destination,
					// The iOS observer can repeat a will event without a new store
					// frame. Keep the overlap for that motion, not a different one.
					held:
						state.held &&
						(!ios ||
							(state.owner === "controller" &&
								state.destination === destination)),
				};
				cancelAnimation(keyboardOffset);
				if (shouldHoldLift(keyboardOffset.value, event.height)) {
					runOnJS(reportHold)(revision);
				}
			},
			onMove: (event: { height: number }) => {
				"worklet";
				// Android's modal watcher also sends standalone Move/End pairs.
				if (!ios || motionState.value.owner === "controller") {
					keyboardOffset.value = rideOffset(event.height);
				}
			},
			onInteractive: (event: { height: number }) => {
				"worklet";
				const state = motionState.value;
				if (state.owner !== "interactive") {
					// A drag can start without onStart, but only from a keyboard
					// that's still on screen (or a new native show has taken over).
					if (
						ios &&
						state.overlap === 0 &&
						!(state.owner === "controller" && state.destination > 0)
					)
						return;
					const revision = state.revision + 1;
					motionState.value = { ...state, revision, owner: "interactive" };
					cancelAnimation(keyboardOffset);
					// A drag starts within a point of the old offset: hold even then.
					runOnJS(reportHold)(revision);
				}
				keyboardOffset.value = rideOffset(event.height);
			},
			onEnd: (event: { height: number }) => {
				"worklet";
				const state = motionState.value;
				const current = rideOffset(event.height);
				// iOS timed start/end describe the same destination; the RN
				// store ends a drag. Android's end instead reads the actual inset
				// (including a drag rebound), and modal sync may send it unpaired.
				if (
					ios &&
					(state.owner !== "controller" ||
						Math.round(current) !== Math.round(state.destination))
				)
					return;
				const settled = settleDecision({
					current,
					target: state.overlap,
					frameSeenDuringMotion: state.held,
				});
				motionState.value = { ...state, owner: "idle", held: false };
				if (
					!reducedMotion &&
					Math.abs(settled - current) >= SETTLE_SNAP_LIMIT
				) {
					keyboardOffset.value = current;
					tween(settled, state.duration, state.revision);
					return;
				}
				keyboardOffset.value = settled;
				runOnJS(reportSettle)(state.revision);
			},
		},
	};
};
