/**
 * The decisions the composer's keyboard-controller driver makes, as pure
 * functions, and the worklets that carry them out (`keyboardMotionHandlers`):
 * what a per-frame keyboard height does to the lift (`rideOffset`), whether a
 * motion is a lift (`shouldHoldLift`), what the keyboard store's frame does while
 * a motion runs (`frameAction`), whether a hidden frame is an older hide that a
 * newer native show overtook (`supersededHiddenFrame`), and where the lift rests
 * when it ends (`settleDecision`, `settleOffset`).
 *
 * WHY HERE. The handlers that call these run on reanimated's UI runtime, where
 * a call is legal only into another worklet (`composer-worklets.test.ts` is the
 * story of the launch crash a plain callee causes). Both native streams meet on
 * the UI runtime (the keyboard controller's per-frame events and the keyboard
 * store's frames, forwarded from JS through `applyFrame`), and EVERY write to
 * the lift lives there: nothing on the JS thread assigns the offset or the state,
 * so a deferred JS callback can neither undo a terminal hide nor overwrite a
 * newer native motion.
 *
 * WHY NO JS WRITES (operator report, 2026-12-26). A JS assignment to a shared
 * value is not applied where it is written: reanimated schedules it onto the UI
 * runtime (`scheduleOnUI`), behind whatever the UI runtime already holds. So a
 * stale `keyboardDidHide` coming off a busy JS thread — the transcript streaming,
 * a long markdown turn — used to land its `offset = 0` AFTER the fresh keyboard
 * show had finished on the UI runtime: the dock dropped to the floor behind the
 * open keyboard and stayed there. And the store frames the JS thread derived
 * were read through its own JS-side picture of the motion flags, which a late
 * frame could have already cleared. A frame now crosses to the UI runtime as an
 * argument and is judged there, against the controller state it actually meets.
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
 * WHY THE DESTINATION AND NOT THE STORE OVERLAP. On Android the store's frame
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
 * - `snap`: a terminal hidden frame, which preempts any motion.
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
 * hidden frame only from `keyboardDidHide`, and a `did` event is the OS saying
 * the keyboard has left the screen. A controller motion that outlives it never
 * got its `onEnd` (an Android activity paused mid-animation), and holding the
 * flag would silence the timed fallback until the next library motion.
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
 * Whether a hidden store frame is an OLDER hide that a newer native show has
 * overtaken — the iOS ordering hazard (review R3, PR #449).
 *
 * On iOS the keyboard controller observes the same UIKit will/did notifications
 * as the store does, on the main thread: a genuine `keyboardDidHide` is always
 * preceded by its `keyboardWillHide`, whose `onStart(0)` has already set the
 * controller's destination to 0 by the time the store's hidden frame is applied
 * here. A hidden frame that arrives while the controller's destination is still
 * a visible keyboard's (`> 0`) therefore belongs to a hide that was delayed on
 * its way through the JS thread and landed after a fresh open had already
 * started (or finished) on the UI runtime. It must not revoke that open.
 *
 * THE ASSUMPTION THIS RESTS ON. A destination `> 0` is read as proof that a
 * newer show exists, so an iOS `keyboardDidHide` that arrived with NO
 * `keyboardWillHide` before it (and therefore no `onStart(0)` that set the
 * destination back to 0) is indistinguishable here from a stale hide and is
 * treated as one: the store's overlap is retired, the lift is left where the
 * controller's last motion put it, and the dock stays lifted with the keyboard
 * gone. The native premise is verified against react-native-keyboard-controller
 * 1.21.9: `KeyboardMovementObserver+Lifecycle.swift` observes
 * `keyboardWillHideNotification`, whose handler
 * (`+Listeners.swift keyboardWillDisappear`) calls
 * `onEvent("onKeyboardMoveStart", 0, …)` unconditionally, and only that
 * handler schedules the `keyboardDidHide` event — UIKit always pairs them.
 * `keyboard-motion.test.ts` pins the decision for the unpaired hide ("treats a
 * hidden frame with a visible destination as a superseded hide") so the residual
 * is visible if the library ever changes.
 *
 * The check is made ON THE UI RUNTIME against the state the frame meets, not
 * against a revision captured when the JS thread queued it: the JS thread can be
 * arbitrarily behind, and any snapshot it takes then is the newer motion's own.
 */
export const supersededHiddenFrame = (
	visible: boolean,
	destination: number,
	interactive = false,
): boolean => {
	"worklet";
	// A finger-driven dismissal ends in didHide while the drag's own destination
	// is still the finger's height: that hide is REAL, only a controller motion
	// (a show the user asked for) supersedes a hide.
	return !visible && destination > 0 && !interactive;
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

/** Who is writing the lift right now. */
export type KeyboardMotionOwner = "idle" | "controller" | "interactive";

/**
 * Everything the keyboard lift knows, in ONE shared value written only on the
 * UI runtime, so a transition and the state it produced can never be split.
 *
 * - `revision`: bumps on every transition (a controller start, an interactive
 *   start, a store frame that took ownership, a hide). A deferred JS
 *   notification carries the revision it belongs to; a newer one makes it stale.
 * - `overlap`: the latest ACCEPTED keyboard-store overlap — the value a settled
 *   measurement is tagged with and `publishBox` waits for (`0` once hidden).
 * - `duration`: the store's animation duration for the last accepted frame.
 * - `destination`: the controller's (or the finger's) latest destination. `> 0`
 *   means the native side has seen a visible keyboard since its last hide; that
 *   is what makes a later hidden store frame a stale one (`supersededHiddenFrame`).
 * - `held`: a store frame arrived while a controller motion was running; it
 *   describes that motion's end and settles the lift to `overlap`.
 */
export type KeyboardMotionState = {
	revision: number;
	owner: KeyboardMotionOwner;
	overlap: number;
	duration: number;
	destination: number;
	held: boolean;
};

export const KEYBOARD_MOTION_IDLE: KeyboardMotionState = {
	revision: 0,
	owner: "idle",
	overlap: 0,
	duration: 200,
	destination: 0,
	held: false,
};

type SharedNumber = { value: number };

/**
 * The handlers `useKeyboardHandler` is given, plus `applyFrame`, which forwards
 * a keyboard-store frame from the JS thread onto the UI runtime. Built here,
 * with the shared values and the reanimated calls INJECTED, so a Node test can
 * drive both streams against plain objects and read what each transition did
 * (the component cannot mount in Node).
 *
 * Every worklet carries its own `"worklet"` directive: the library does not
 * workletize the handlers (`composer-worklets.test.ts`), and `applyFrame` is
 * handed to `runOnUI`.
 */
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
	/* A JS notification from an owner that has since been replaced must not
	 *  raise the host's lift or publish a stale measurement. */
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
	/**
	 * A keyboard-store frame, applied on the UI runtime. `seed` is the mount
	 * snapshot: it positions the lift without animating and never raises a lift.
	 */
	const applyFrame = (
		frame: { visible: boolean; overlap: number; duration: number },
		seed = false,
	) => {
		"worklet";
		const state = motionState.value;
		// An initial hidden snapshot (not a didHide) cannot revoke a controller
		// show that has already started, notably before Android's first didShow.
		if (seed && !frame.visible) return;
		if (
			ios &&
			supersededHiddenFrame(
				frame.visible,
				state.destination,
				state.owner === "interactive",
			)
		) {
			// This hide belongs to the keyboard BEFORE the controller's current
			// one. Retire the store's overlap without revoking the newer motion;
			// a hide `willChangeFrame` may already have started a tween to 0, so
			// put a settled lift back where the native motion left it. RELIES ON
			// `supersededHiddenFrame`: iOS RN-KC always sends the hide's
			// `onStart(0)` before its `didHide`, so a hide met at a visible
			// destination here is a stale one; an unpaired `didHide` would leave
			// the dock lifted (pinned in `keyboard-motion.test.ts`).
			motionState.value = { ...state, overlap: 0, held: false };
			if (
				state.owner === "idle" &&
				shouldHoldLift(keyboardOffset.value, state.destination)
			) {
				cancelAnimation(keyboardOffset);
				keyboardOffset.value = state.destination;
			}
			return;
		}
		const overlap = frame.visible ? rideOffset(frame.overlap) : 0;
		const duration = frame.duration > 0 ? frame.duration : state.duration;
		const action = frameAction(
			frame.visible,
			state.owner !== "idle",
			state.owner === "interactive",
		);
		if (action === "hold") {
			motionState.value = {
				...state,
				overlap,
				duration,
				held: !seed,
			};
			return;
		}
		const revision = state.revision + 1;
		motionState.value = {
			...state,
			revision,
			owner: "idle",
			overlap,
			duration,
			held: false,
			// A hidden frame is the OS saying the keyboard left the screen: the
			// controller's destination is stale from here on, and the next hide
			// must be judged against the keyboard that comes after it.
			destination: action === "snap" ? 0 : state.destination,
		};
		if (action === "snap" || seed) {
			keyboardOffset.value = overlap;
			runOnJS(reportSettle)(revision);
			return;
		}
		if (shouldHoldLift(keyboardOffset.value, overlap)) {
			runOnJS(reportHold)(revision);
		}
		if (Math.round(keyboardOffset.value) === Math.round(overlap)) {
			// Already there (a rounding point, or the offset a native motion just
			// landed on ahead of this frame): land it and publish, no tween.
			keyboardOffset.value = overlap;
			runOnJS(reportSettle)(revision);
			return;
		}
		tween(overlap, duration, revision);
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
					owner: "controller",
					destination,
					// The iOS observer can repeat a will event for the same keyboard
					// without a new store frame (R2): keep the overlap held for that
					// motion. A motion to a different destination starts clean.
					held:
						state.held &&
						(!ios ||
							(state.owner === "controller" &&
								state.destination === destination)),
				};
				cancelAnimation(keyboardOffset);
				if (shouldHoldLift(keyboardOffset.value, destination)) {
					runOnJS(reportHold)(revision);
				}
			},
			onMove: (event: { height: number }) => {
				"worklet";
				// Android's inset watcher also sends standalone Move/End pairs with
				// no Start (modal sync, R4), so only iOS confines a move to its own
				// motion. On iOS a move after a terminal hide, a drag release or a
				// finished motion is an orphan of an older keyboard and must not
				// re-lift the dock.
				if (ios && motionState.value.owner !== "controller") return;
				keyboardOffset.value = rideOffset(event.height);
			},
			onInteractive: (event: { height: number }) => {
				"worklet";
				const state = motionState.value;
				const height = rideOffset(event.height);
				if (state.owner !== "interactive") {
					// A finger drag has no onStart on iOS, but it can only exist
					// while a keyboard is on screen: an orphan frame after a
					// terminal hide (or before any show) must not raise the lift.
					if (
						ios &&
						state.overlap === 0 &&
						(state.owner !== "controller" || state.destination === 0)
					)
						return;
					const revision = state.revision + 1;
					motionState.value = {
						...state,
						revision,
						owner: "interactive",
						destination: height,
						held: false,
					};
					cancelAnimation(keyboardOffset);
					// A drag starts within a point of the old offset: hold even then.
					runOnJS(reportHold)(revision);
				} else {
					motionState.value = { ...state, destination: height };
				}
				keyboardOffset.value = height;
			},
			onEnd: (event: { height: number }) => {
				"worklet";
				const state = motionState.value;
				const current = rideOffset(event.height);
				// iOS timed start/end describe the same destination, and a drag is
				// ended by the store's release frame, never `onEnd`: any other end
				// is an orphan of an older motion (the stale end after a hide, R3).
				// Android's end reads the actual inset, and its modal sync may
				// send it unpaired (R4).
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
				motionState.value = {
					...state,
					owner: "idle",
					destination: current,
					held: false,
				};
				if (reducedMotion || Math.abs(settled - current) < SETTLE_SNAP_LIMIT) {
					keyboardOffset.value = settled;
					runOnJS(reportSettle)(state.revision);
					return;
				}
				// A held frame that disagrees with the native end (iPad floating /
				// split view) is reconciled on the store's duration; Reduce Motion
				// snaps it instead (review D1).
				keyboardOffset.value = current;
				tween(settled, state.duration, state.revision);
			},
		},
	};
};
