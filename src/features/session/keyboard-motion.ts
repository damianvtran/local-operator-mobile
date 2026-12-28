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
 * Whether a hidden store frame is an OLDER hide that a native show RUNNING NOW
 * has overtaken (review R3, PR #449; narrowed by PR #597 review M1).
 *
 * On iOS the keyboard controller observes the same UIKit will/did notifications
 * as the store does, on the main thread: a genuine `keyboardDidHide` is preceded
 * by its `keyboardWillHide`, whose `onStart(0)` sets the controller's
 * destination to 0. A hidden frame met while a controller motion is IN FLIGHT
 * toward a visible keyboard (`owner === "controller"` and `destination > 0`)
 * therefore belongs to a hide delayed on its way through the JS thread, and
 * must not revoke that newer show. It only RETIRES the store's overlap
 * (`applyFrame`); it never moves the lift and never writes one from
 * `destination`.
 *
 * WHY THE OWNER, NOT THE DESTINATION ALONE (operator report, 2026-12-28). A
 * visible `destination` outlives the motion that set it: a settled show leaves
 * it at the keyboard height with the owner back at "idle", and a finger drag
 * leaves it at the finger's height. A REAL `keyboardDidHide` whose controller
 * `onStart(0)` was lost or late met that state and used to be read as stale —
 * the dock was left floating at keyboard height with the keyboard gone. Met at
 * a settled destination (`owner !== "controller"`) the hidden frame is
 * AMBIGUOUS, not superseded: `applyFrame` defers it, and `reconcileHidden`
 * asks the OS (live keyboard visibility, passed in by the composer) whether the
 * keyboard is really gone before landing the lift on its inset.
 */
export const supersededHiddenFrame = (
	visible: boolean,
	destination: number,
	owner: KeyboardMotionOwner = "idle",
): boolean => {
	"worklet";
	// ONLY A MOTION RUNNING NOW SUPERSEDES A HIDE (operator report, 2026-12-28).
	// A visible `destination` on its own proves nothing about the PRESENT: it is
	// left behind by a show that has already landed (owner back to "idle"), and
	// by a finger drag whose destination is the finger's last height (owner
	// "interactive"). A real `didHide` met in either state — the controller's
	// hide `onStart(0)` lost or late — was read as "superseded" and the dock was
	// left floating at keyboard height with the keyboard gone. Only a controller
	// motion that is IN FLIGHT (owner === "controller") is proof of a newer
	// keyboard: everything else is judged by `applyFrame` (terminal, or deferred
	// to `reconcileHidden` when the two streams disagree).
	return !visible && destination > 0 && owner === "controller";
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
 * - `hiddenPending`: a hidden store frame met a visible controller destination
 *   with no native motion running — the ambiguous case `applyFrame` defers to
 *   `reconcileHidden` (see there). Any newer transition bumps `revision`, which
 *   makes the pending reconciliation a no-op.
 */
export type KeyboardMotionState = {
	revision: number;
	owner: KeyboardMotionOwner;
	overlap: number;
	duration: number;
	destination: number;
	held: boolean;
	hiddenPending: boolean;
};

export const KEYBOARD_MOTION_IDLE: KeyboardMotionState = {
	revision: 0,
	owner: "idle",
	overlap: 0,
	duration: 200,
	destination: 0,
	held: false,
	hiddenPending: false,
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
	/** Called (through `runOnJS`) when a hidden store frame meets a visible
	 *  controller destination with no motion running: JS waits the keyboard's own
	 *  duration and then calls the returned `reconcileHidden` on the UI runtime. */
	deferHidden: (revision: number) => void;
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
		deferHidden,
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
			supersededHiddenFrame(frame.visible, state.destination, state.owner)
		) {
			// A native controller motion is IN FLIGHT toward a visible keyboard:
			// this hidden frame belongs to the keyboard BEFORE it. Retire the
			// store's overlap without touching the lift — the motion owns it and
			// lands it (its `onMove`/`onEnd` follow). Never WRITE a lift from
			// `destination` here: a write is how a real hide whose controller
			// start was lost left the dock floating at keyboard height with the
			// keyboard gone (operator report, 2026-12-28).
			motionState.value = { ...state, overlap: 0, held: false };
			return;
		}
		const overlap = frame.visible ? rideOffset(frame.overlap) : 0;
		const duration = frame.duration > 0 ? frame.duration : state.duration;
		if (
			ios &&
			!seed &&
			!frame.visible &&
			state.owner === "idle" &&
			state.destination > 0
		) {
			// THE AMBIGUOUS HIDDEN FRAME (operator report, 2026-12-28). The OS
			// says the keyboard left (`didHide`), the controller's last
			// destination is still a visible keyboard, and no native motion is
			// running now. Two worlds produce exactly this state: a REAL hide
			// whose controller `onStart(0)` was lost or arrived late (the dock
			// must rest on its inset), and an OLD `didHide` that a newer show
			// overtook (the dock must stay lifted; the newer keyboard's own frame
			// or motion is still coming). Nothing here can tell them apart, so
			// the lift is NOT decided now: retire the store's overlap and ask JS
			// to come back after the keyboard's own duration. A newer transition
			// (a controller `onStart`, a visible store frame, a drag) bumps
			// `revision`, which makes that reconciliation a no-op; if none
			// arrives, `reconcileHidden` trusts the OS and lands the lift at 0.
			const revision = state.revision + 1;
			motionState.value = {
				...state,
				revision,
				overlap: 0,
				held: false,
				hiddenPending: true,
			};
			runOnJS(deferHidden)(revision);
			return;
		}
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
			hiddenPending: false,
			// A hidden frame is the OS saying the keyboard left the screen: the
			// controller's destination is stale from here on, and the next hide
			// must be judged against the keyboard that comes after it.
			destination: action === "snap" ? 0 : state.destination,
		};
		if (action === "snap" || seed) {
			/* A terminal hidden frame preempts any motion — including a tween a
			 *  stale visible frame started — so the lift cannot be dragged back off
			 *  its inset by the animation that was running. */
			if (action === "snap") cancelAnimation(keyboardOffset);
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
		/**
		 * The delayed answer to an ambiguous hidden frame (`applyFrame` deferred it
		 * to JS for the keyboard's own duration). The composer's timer passes the
		 * OS's LIVE keyboard visibility at that moment (`keyboardFrameLive()` and the
		 * store's frame), because the store's own `current` is hidden in BOTH cases:
		 *  - `keyboardVisible` true: the keyboard is ON SCREEN — the hidden frame was
		 *    a STALE `didHide` a newer show overtook (PR #597 review M1). Its hide
		 *    `willChangeFrame` may have tweened the lift toward 0, so put a settled
		 *    lift back where the controller's last motion left it, settle the overlap
		 *    to the live keyboard's, and publish. Nothing is zeroed.
		 *  - `keyboardVisible` false: the OS says the keyboard is gone — a REAL hide
		 *    whose controller `onStart(0)` was lost or late (operator report
		 *    2026-12-28). Land the lift on its inset — animated on the keyboard's own
		 *    duration, never an instant teleport from where the hide left it (review
		 *    D2) — clear the stale destination, and publish.
		 * A newer transition since the deferral (a controller `onStart`, a visible
		 * store frame, a drag) has bumped `revision`, which makes this a no-op.
		 */
		reconcileHidden: (
			revision: number,
			keyboardVisible: boolean,
			overlap: number,
		) => {
			"worklet";
			const state = motionState.value;
			if (state.revision !== revision || !state.hiddenPending) return;
			if (keyboardVisible) {
				const live =
					rideOffset(overlap) > 0 ? rideOffset(overlap) : state.overlap;
				motionState.value = {
					...state,
					overlap: live,
					held: false,
					hiddenPending: false,
				};
				if (
					state.owner === "idle" &&
					shouldHoldLift(keyboardOffset.value, state.destination)
				) {
					cancelAnimation(keyboardOffset);
					keyboardOffset.value = state.destination;
				}
				if (
					Math.round(keyboardOffset.value) ===
					Math.round(motionState.value.overlap)
				)
					runOnJS(reportSettle)(state.revision);
				return;
			}
			const settled = state.revision + 1;
			motionState.value = {
				...state,
				revision: settled,
				owner: "idle",
				overlap: 0,
				destination: 0,
				held: false,
				hiddenPending: false,
			};
			if (Math.round(keyboardOffset.value) === 0) {
				keyboardOffset.value = 0;
				runOnJS(reportSettle)(settled);
				return;
			}
			tween(0, state.duration > 0 ? state.duration : 200, settled);
		},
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
					hiddenPending: false,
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
						hiddenPending: false,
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
					hiddenPending: false,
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
