import { useEffect, useRef, useState } from "react";

import {
	type ModalScope,
	modalStackDepth,
	otherModalCount,
	subscribeToModalStack,
} from "@/ui/modal-stack";

/**
 * Whether a closing modal may play an exit animation, or must vanish at once.
 *
 * Pure, so the rule is table-tested (`modal-exit.test.ts`):
 *
 *  - REDUCED MOTION → no. The entry keeps a capped duration because a press
 *    must look like a press; a close has no such debt, and "less motion" is
 *    the whole request.
 *  - ANOTHER MODAL IS UP OR ARRIVING → no. The app's commonest close is a
 *    hand-off: a menu row closes its sheet and opens the next in the same
 *    press, and the drawer's workspace row closes the drawer to raise the
 *    computer switcher. Holding the outgoing modal mounted through an exit
 *    would put two native `Modal`s on screen at once. Stacked presentations
 *    are a known hazard on iOS (a second one raised while the first is still
 *    dismissing), and this change could not be exercised on a device, so a
 *    hand-off stays exactly as instant as it was before exits existed.
 */
export const shouldAnimateExit = (input: {
	reduceMotion: boolean;
	/** Modals still registered AFTER this one closed (`modalStackDepth`). */
	othersOpen: number;
}): boolean => !input.reduceMotion && input.othersOpen === 0;

/** Slack added to the exit's own duration before the fallback unmounts the
 *  modal anyway. Not a cap on measured work: the animation's length is the
 *  caller's token, and this only covers a completion callback that never
 *  arrives (an animation driver that drops it), so a sheet can never be left
 *  mounted and invisible over the app. */
export const EXIT_FALLBACK_SLACK_MS = 120;

/**
 * What a modal's content root answers to while it is mounted.
 *
 * WHY (review round 1, R2). `visible || exiting` keeps the whole `Modal`
 * mounted for the exit, and before the exit existed a closed modal was gone in
 * the same commit — a second tap could not land on it. Left pressable, a fast
 * double-tap on a drawer footer destination ran `router.push` twice (two
 * Settings screens on the stack), a sheet row could fire its action twice and
 * the scrim re-called `onClose`. So the content is inert from the commit that
 * closes it: the exit is something to watch, never something to press. Keyed
 * on the caller's `visible`, not on `exiting`, so there is no frame between
 * the close and the hook's state update in which it is still live.
 */
export const exitPointerEvents = (visible: boolean): "auto" | "none" =>
	visible ? "auto" : "none";

/**
 * At most ONE tick per commit, however many modals change in it.
 *
 * WHY (review round 1, R4). Each sheet ticks on its own `visible` edge, so a
 * hand-off — a menu row closing its sheet and opening the next in one press —
 * fired two simultaneous ticks for what the reader experiences as one surface
 * replacing another. Every effect of one commit runs in the same synchronous
 * flush, so a microtask boundary is exactly "the rest of this commit": the
 * first edge ticks, the others in the flush are the same event. It does not
 * depend on which sheet's effect runs first, which a `modalStackDepth()` check
 * would (registration order follows tree order, not intent).
 *
 * @param defer Injected so the unit test owns the boundary.
 */
export const createTransitionTick = (
	fire: () => void,
	defer: (reset: () => void) => void = queueMicrotask,
) => {
	let spent = false;
	return (): void => {
		if (spent) return;
		spent = true;
		fire();
		defer(() => {
			spent = false;
		});
	};
};

const othersOpenCount = (scope: ModalScope | null | undefined): number =>
	scope ? otherModalCount(scope) : modalStackDepth();

/**
 * Keeps a modal mounted for one exit animation after `visible` goes false.
 *
 * WHY (perf audit P7). Sheets and the conversations drawer animated IN on the
 * native driver and did not animate out at all: on `visible=false` the values
 * were reset and the `Modal` hidden in the same commit, so every one of them
 * blinked away. The exit runs on the same native-driven values as the entry —
 * off the JS thread — and the caller renders `visible || exiting`.
 *
 * SINGLE `Modal` `visible` EDGE. Whether a close animates is decided during the
 * close RENDER (React's render-phase state adjustment), so `exiting` is already
 * `true` in the commit that turns `visible` false — for an exit that will play —
 * and already `false` in that commit when the exit is skipped. `Modal` given
 * `visible || exiting` therefore stays continuously `true` from open through
 * the last exit frame and flips `true → false` EXACTLY ONCE when exit finishes
 * (or immediately on a skipped exit). It never sees `false → true → false`,
 * which made iOS `RCTModalHostViewComponentView` dismiss, re-present and dismiss
 * again on every close.
 *
 * WHAT DOES NOT MOVE. Everything else about a close is still keyed on the
 * caller's `visible`: the modal-stack registration is released immediately (so
 * a sheet opening right after is not told it is covered), and `onClose` has
 * already run. Only the `Modal`'s own unmount — and therefore the platform's
 * `onDismiss` — is later, by the exit's duration.
 *
 * @param animateOut Start the exit; call `done` when it finishes (or is
 *   interrupted). Must be safe to call while the entry is still running.
 * @param reset Put the animated values back to "closed" without animating —
 *   called ONLY in a passive effect AFTER the commit that hands `<Modal>`
 *   `visible=false` (`exiting` already `false`), before `onHidden`, never while
 *   an exit is still showing. On native-driver `Animated.Value`s (e.g. `Sheet`'s
 *   `drop.setValue(0)`), resetting while `exiting` is still committed `true`
 *   updates the mounted view immediately and pops the card back on screen for
 *   the frames before React commits `<Modal visible={false}>`. Still called on
 *   a closed mount, never for a modal reopened before `<Modal>` hid.
 * @param ownScope This modal's `ModalScope` holder from `useModalStackEntry`,
 *   when the caller registers one. On the close render self is still in the
 *   stack (its passive cleanup runs later); passing `ownScope` excludes self
 *   from `othersOpen` so a lone sheet still animates its exit.
 * @param onHidden Called once per close, from the effect of the commit that
 *   stops holding the `Modal` shown: the close itself when the exit is
 *   skipped, otherwise the commit after the exit ends. WHY (#248): a caller
 *   that waits for the `Modal`'s iOS `onDismiss` needs a start point for a
 *   fallback that is never earlier than the native dismissal can begin. With
 *   the single-edge guarantee above, `onHidden` is always the exact commit
 *   where `Modal` was handed `visible=false`. Never called for a modal that
 *   mounts closed, or one reopened mid-exit.
 */
export const useModalExit = (input: {
	visible: boolean;
	reduceMotion: boolean;
	durationMs: number;
	animateOut: (done: () => void) => void;
	reset: () => void;
	/** Close in ONE commit, with no exit, even when one would be allowed: read
	 *  at the closing commit, so it must be set in the same update as the close.
	 *  For a close that hands off to a system picker on iOS — see `Sheet`'s
	 *  `exitInstantly`. Still honoured; `useModalExit` itself no longer needs
	 *  `exitInstantly` to avoid re-presenting the native `Modal`. */
	skip?: boolean;
	/** This modal's modal-stack scope holder, so render-phase `othersOpen`
	 *  excludes self before its passive-effect unregistration. */
	ownScope?: ModalScope | null;
	onHidden?: () => void;
}): boolean => {
	/* `exiting` and the `visible` it belongs to share ONE state object: the close
	 *  commit must never mount with `exiting` still false when the exit animates. */
	const [closeState, setCloseState] = useState({
		visible: input.visible,
		exiting: false,
	});
	const othersNow = othersOpenCount;
	const decision = useRef({ closed: false, animate: false });
	if (closeState.visible !== input.visible) {
		const closed = closeState.visible && !input.visible;
		const animate =
			closed &&
			input.skip !== true &&
			shouldAnimateExit({
				reduceMotion: input.reduceMotion,
				othersOpen: othersNow(input.ownScope),
			});
		decision.current = { closed, animate };
		setCloseState({ visible: input.visible, exiting: animate });
	}
	const exiting =
		closeState.visible === input.visible ? closeState.exiting : false;
	/* Bumped by `finish` below; the effect on it reports the hide from the
	 *  commit that lets the Modal go. A COUNTER, not a flag read in an effect
	 *  on `exiting`: when `finish` runs in the same pass as the exit's start (an
	 *  animation that completes at once, a sibling opening a modal in the close
	 *  commit), React could otherwise bail out and an effect on `exiting` would
	 *  never run (review round 1, R2). A new count always commits. */
	const [hides, setHides] = useState(0);
	const reported = useRef(0);
	const was = useRef(input.visible);
	/* The callbacks are read through a ref so the effect below depends on
	 *  `visible` alone: a caller's inline closures must not restart an exit. */
	const latest = useRef(input);
	latest.current = input;
	useEffect(() => {
		if (input.visible) {
			was.current = true;
			return undefined;
		}
		const closed = was.current && decision.current.closed;
		was.current = false;
		const { durationMs, animateOut, reset } = latest.current;
		if (!closed || !decision.current.animate) {
			/* Skipped exit: `exiting` is already false in this commit, so this
			 *  commit is the one that hid the Modal. `reset` still runs on a closed
			 *  mount (matching prior behaviour); `onHidden` never does. */
			reset();
			if (closed) latest.current.onHidden?.();
			return undefined;
		}
		let live = true;
		const finish = () => {
			if (!live) return;
			live = false;
			clearTimeout(fallback);
			unsubscribe();
			/* Do NOT `reset()` here: `exiting` is still `true` in the committed
			 * tree and `<Modal>` is still shown until React commits the update
			 * scheduled below. `reset` runs in the post-hide effect on `hides`. */
			setHides((count) => count + 1);
			setCloseState((state) =>
				state.exiting ? { ...state, exiting: false } : state,
			);
		};
		/* A modal that opens DURING the exit ends it at once — the same
		 *  two-modals hazard `shouldAnimateExit` refuses up front, arriving a
		 *  tick later (a sibling's effect, a deferred open). */
		const unsubscribe = subscribeToModalStack(() => {
			if (othersNow(latest.current.ownScope) > 0) finish();
		});
		const fallback = setTimeout(finish, durationMs + EXIT_FALLBACK_SLACK_MS);
		const cleanup = () => {
			/* Reopened (or unmounted) mid-exit: the entry owns the values now. */
			live = false;
			clearTimeout(fallback);
			unsubscribe();
		};
		if (othersNow(latest.current.ownScope) > 0) {
			finish();
			return cleanup;
		}
		animateOut(finish);
		return cleanup;
	}, [input.visible]);
	useEffect(() => {
		if (hides === reported.current) return;
		reported.current = hides;
		/* Reopened before this effect ran: `<Modal>` never committed hidden and
		 * the entry animation owns the values now — neither reset nor report. */
		if (input.visible || exiting) return;
		latest.current.reset();
		latest.current.onHidden?.();
	}, [hides, input.visible, exiting]);
	return exiting;
};
