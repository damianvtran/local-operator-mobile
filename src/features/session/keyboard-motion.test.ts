import { describe, expect, it } from "vitest";
import { dockLift } from "@/features/session/composer-presentation";
import {
	IOS_KEYBOARD_SEQ_IDLE,
	iosDidHideIsStale,
	iosKeyboardSeqAfterFrame,
} from "@/features/session/keyboard-frame";
import {
	frameAction,
	KEYBOARD_MOTION_IDLE,
	keyboardMotionHandlers,
	rideOffset,
	SETTLE_SNAP_LIMIT,
	settleDecision,
	settleOffset,
	shouldHoldLift,
	supersededHiddenFrame,
} from "@/features/session/keyboard-motion";

describe("rideOffset", () => {
	it("is the native height verbatim, fractions included", () => {
		expect(rideOffset(336)).toBe(336);
		expect(rideOffset(0.5)).toBe(0.5);
	});

	it("never goes negative or non-finite", () => {
		/* A spring overshoot below rest, or a frame that is not a height. */
		expect(rideOffset(-1.5)).toBe(0);
		expect(rideOffset(Number.NaN)).toBe(0);
		expect(rideOffset(Number.POSITIVE_INFINITY)).toBe(0);
	});
});

describe("settleOffset", () => {
	it("snaps a sub-2 pt mismatch to the settled overlap", () => {
		expect(settleOffset(335.4, 336)).toBe(336);
		expect(settleOffset(336.6, 336)).toBe(336);
		expect(settleOffset(1.99 + 100, 100)).toBe(100);
	});

	it("does not snap at the 2 pt boundary or beyond", () => {
		expect(SETTLE_SNAP_LIMIT).toBe(2);
		expect(settleOffset(334, 336)).toBe(334);
		expect(settleOffset(338, 336)).toBe(338);
		expect(settleOffset(100, 336)).toBe(100);
	});

	it("keeps an exact match exactly", () => {
		expect(settleOffset(336, 336)).toBe(336);
	});

	it("leaves a stale target alone (Android: didShow lands after onEnd)", () => {
		/* Show: the motion ended at 336 while the store still holds 0. */
		expect(settleOffset(336, 0)).toBe(336);
		/* Hide: the motion ended at 0 while the store still holds the old 336. */
		expect(settleOffset(0, 336)).toBe(0);
	});
});

describe("shouldHoldLift", () => {
	it("holds when the motion's destination is another whole point", () => {
		expect(shouldHoldLift(0, 336)).toBe(true);
		expect(shouldHoldLift(336, 0)).toBe(true);
		expect(shouldHoldLift(336, 291)).toBe(true);
	});

	it("does not hold a motion that ends where the lift already is", () => {
		expect(shouldHoldLift(336, 336)).toBe(false);
		expect(shouldHoldLift(335.6, 336)).toBe(false);
		expect(shouldHoldLift(0, 0)).toBe(false);
		/* A destination that is not a height is a 0 lift (`rideOffset`). */
		expect(shouldHoldLift(0, Number.NaN)).toBe(false);
		expect(shouldHoldLift(0, -1)).toBe(false);
	});
});

describe("supersededHiddenFrame", () => {
	it("flags a hidden frame only while a controller motion is in flight toward a visible keyboard", () => {
		/* A destination > 0 alone is not proof of a keyboard NOW: it is left behind
		 *  by a show that already landed (owner idle) and by a finger drag (owner
		 *  interactive). Only owner === "controller" is a motion in flight. */
		expect(supersededHiddenFrame(false, 316, "controller")).toBe(true);
		expect(supersededHiddenFrame(false, 0, "controller")).toBe(false);
		expect(supersededHiddenFrame(false, 316, "idle")).toBe(false);
		expect(supersededHiddenFrame(false, 316, "interactive")).toBe(false);
		/* A visible frame (a hide willChangeFrame, a resize) is never superseded
		 *  here: its overlap is what the store says the keyboard is. */
		expect(supersededHiddenFrame(true, 316, "controller")).toBe(false);
		expect(supersededHiddenFrame(true, 0, "controller")).toBe(false);
	});
	it("never supersedes the hide that ends a finger-driven dismissal or a settled show", () => {
		expect(supersededHiddenFrame(false, 95, "interactive")).toBe(false);
		expect(supersededHiddenFrame(false, 316, "idle")).toBe(false);
		expect(supersededHiddenFrame(false, 316, "controller")).toBe(true);
	});
});

describe("frameAction", () => {
	it("tweens when no library motion runs, holds while one does", () => {
		expect(frameAction(true, false)).toBe("tween");
		expect(frameAction(true, true)).toBe("hold");
	});

	it("always applies a hidden frame, so a motion that never ended is freed", () => {
		expect(frameAction(false, false)).toBe("snap");
		expect(frameAction(false, true)).toBe("snap");
	});
});

describe("settleDecision", () => {
	it("brings the offset to a held frame's overlap whatever the delta", () => {
		/* iPad floating keyboard: the library's final height is the keyboard
		 *  VIEW's frame (198), the store's overlap is window - screenY (168). */
		expect(
			settleDecision({
				current: 198,
				target: 168,
				frameSeenDuringMotion: true,
			}),
		).toBe(168);
		expect(
			settleDecision({ current: 0, target: 336, frameSeenDuringMotion: true }),
		).toBe(336);
	});

	it("without a held frame it is `settleOffset`: snaps under 2 pt, else leaves it", () => {
		const unheld = (current: number, target: number) =>
			settleDecision({ current, target, frameSeenDuringMotion: false });
		expect(unheld(335.4, 336)).toBe(336);
		expect(unheld(198, 168)).toBe(198);
		/* The stale Android target: show ended at 336 while the store holds 0. */
		expect(unheld(336, 0)).toBe(336);
		expect(unheld(0, 336)).toBe(0);
	});
});

/** Drive the shipped controller and frame worklets against shared values. The
 * UI-to-JS queue and animation completions are deferred so tests can deliver
 * them on either side of a native frame, rather than reimplementing settle. */
const rig = ({ overlap = 0, ios = true, reducedMotion = false } = {}) => {
	const keyboardOffset = { value: overlap };
	const motionState = { value: { ...KEYBOARD_MOTION_IDLE, overlap } };
	const events: string[] = [];
	const completions: ((finished?: boolean) => void)[] = [];
	const pending: (() => void)[] = [];
	/* The JS timers of ambiguous hidden frames (`deferHidden` -> the keyboard's
	 *  duration passes -> `reconcileHidden` back on the UI runtime). */
	const deferred: number[] = [];
	const { applyFrame, reconcileHidden, controller } = keyboardMotionHandlers({
		keyboardOffset,
		motionState,
		ios,
		reducedMotion,
		cancelAnimation: () => events.push(`cancel@${keyboardOffset.value}`),
		withTiming: (to, _config, complete) => {
			events.push(`tween:${keyboardOffset.value}->${to}`);
			completions.push(complete);
			return to;
		},
		runOnJS: (fn) => (revision) => pending.push(() => fn(revision)),
		holdLift: () => events.push(`hold@${motionState.value.revision}`),
		publishSoon: (revision) => events.push(`publish@${revision}`),
		deferHidden: (revision) => {
			events.push(`defer@${revision}`);
			pending.push(() => deferred.push(revision));
		},
	});
	return {
		...controller,
		state: motionState,
		offset: keyboardOffset,
		events,
		applyFrame,
		visible: (height: number) =>
			applyFrame({ visible: true, overlap: height, duration: 250 }),
		didHide: () => applyFrame({ visible: false, overlap: 0, duration: 200 }),
		finishTweens: () => {
			for (const complete of completions.splice(0)) complete(true);
		},
		flushJS: () => {
			for (const fn of pending.splice(0)) fn();
		},
		/* The keyboard's own duration passed: JS read the OS's live keyboard state
		 *  and runs the deferred reconciliation back on the UI runtime. */
		reconcile: () => {
			for (const revision of deferred.splice(0)) {
				reconcileHidden(revision);
			}
		},
	};
};

const height = (value: number) => ({ height: value });

describe("keyboardMotionHandlers", () => {
	it("rides iOS native frames and repairs an iPad view height that differs from the window overlap", () => {
		const s = rig();
		s.onStart(height(198));
		s.visible(168);
		s.onMove(height(120.5));
		expect(s.offset.value).toBe(120.5);
		s.onEnd(height(198));
		expect(s.offset.value).toBe(168);
		expect(s.state.value).toMatchObject({ owner: "idle", held: false });
		expect(s.events).toEqual(["cancel@0", "tween:198->168"]);
		s.finishTweens();
		s.flushJS();
		expect(s.events.slice(-2)).toEqual(["hold@1", "publish@1"]);
	});

	it("iOS: a repeated will event retains the held overlap, but a terminal hide clears it", () => {
		const s = rig();
		s.onStart(height(198));
		s.visible(168);
		s.onMove(height(120));
		s.onStart(height(198));
		s.onEnd(height(198));
		s.finishTweens();
		s.flushJS();
		expect(s.offset.value).toBe(168);
		expect(s.events.slice(-2)).toEqual(["hold@2", "publish@2"]);

		s.onStart(height(198));
		s.visible(168);
		s.didHide();
		s.onStart(height(198));
		s.onEnd(height(198));
		expect(s.offset.value).toBe(198);
	});

	it("iOS: snaps a divergent held overlap under Reduce Motion and publishes immediately", () => {
		const s = rig({ reducedMotion: true });
		s.onStart(height(198));
		s.visible(168);
		s.onEnd(height(198));
		s.flushJS();
		expect(s.offset.value).toBe(168);
		expect(s.events).toEqual(["cancel@0", "hold@1", "publish@1"]);
	});

	it("Android: start, move and end work before the first didShow, even with a hidden mounting seed", () => {
		const s = rig({ ios: false });
		s.onStart(height(336));
		s.applyFrame({ visible: false, overlap: 0, duration: 200 }, true);
		s.onMove(height(180));
		expect(s.offset.value).toBe(180);
		s.flushJS();
		expect(s.events).toEqual(["cancel@0", "hold@1"]);
		s.onEnd(height(300));
		// End's actual inset may be different from the predicted start height.
		expect(s.offset.value).toBe(300);
		s.visible(300);
		s.finishTweens();
		s.flushJS();
		expect(s.offset.value).toBe(300);
		expect(s.events.at(-1)).toBe(`publish@${s.state.value.revision}`);
	});

	it("Android: an older end does not prevent subsequent closing frames from settling", () => {
		const s = rig({ ios: false, overlap: 394 });
		s.onStart(height(0));
		s.onMove(height(36));
		s.onEnd(height(394));
		s.onMove(height(15));
		expect(s.offset.value).toBe(15);
		s.onEnd(height(0));
		s.flushJS();
		expect(s.offset.value).toBe(0);
		expect(s.events.at(-1)).toBe(`publish@${s.state.value.revision}`);
	});

	it("Android: honors modal sync in both directions without a paired start or RN frame", () => {
		const s = rig({ ios: false, overlap: 394 });
		for (const next of [0, 300]) {
			s.onMove(height(next));
			expect(s.offset.value).toBe(next);
			s.onEnd(height(next));
			s.flushJS();
			expect(s.offset.value).toBe(next);
		}
		expect(s.events).toEqual(["publish@0", "publish@0"]);
	});

	it("seeds an already-open keyboard without a tween or a synthetic lift", () => {
		const s = rig();
		s.applyFrame({ visible: true, overlap: 316, duration: 200 }, true);
		s.flushJS();
		expect(s.offset.value).toBe(316);
		expect(s.events).toEqual(["publish@1"]);
	});

	it("a motion that ends where it began raises no lift", () => {
		const s = rig({ overlap: 336 });
		s.onStart(height(336));
		s.onEnd(height(336));
		s.flushJS();
		expect(s.events).toEqual(["cancel@336", "publish@1"]);
	});

	it("does not let an old end finish an interrupted iOS show or hide", () => {
		const s = rig();
		s.onStart(height(394));
		s.visible(394);
		s.onMove(height(200));
		s.onStart(height(0));
		s.onMove(height(40));
		s.onEnd(height(394));
		expect(s.offset.value).toBe(40);
		expect(s.state.value.owner).toBe("controller");
		s.didHide();
		s.onStart(height(316));
		s.visible(316);
		s.onMove(height(90));
		s.onEnd(height(0));
		s.onEnd(height(394));
		expect(s.offset.value).toBe(90);
		s.onEnd(height(316));
		expect(s.offset.value).toBe(316);
		expect(s.state.value.owner).toBe("idle");
	});

	it("iOS (R3 open): a stale didHide arriving after a fresh show started cannot revoke it", () => {
		/* The round-2 replay: the hide was delayed on its way through the JS
		 *  store, so the UI runtime has already started (and is running) the
		 *  fresh show when it lands. The staleness check reads the controller's
		 *  destination AT APPLY TIME, so no JS snapshot can be stale. */
		const s = rig({ overlap: 394 });
		s.onStart(height(0));
		s.onMove(height(27));
		s.onStart(height(316));
		s.didHide(); // the old hide reaches the store now
		s.onMove(height(90));
		s.onEnd(height(0)); // an orphan end of the old hide: not this destination
		expect(s.offset.value).toBe(90);
		s.onEnd(height(316));
		s.flushJS();
		expect(s.offset.value).toBe(316);
		expect(s.state.value).toMatchObject({ owner: "idle", overlap: 0 });
		// The fresh show's own store frame then settles and publishes.
		s.visible(316);
		s.flushJS();
		expect(s.offset.value).toBe(316);
		expect(s.state.value.overlap).toBe(316);
	});

	it("iOS (R3 settled, PR #597 review M1): a stale didHide LAST is dropped by the store's iOS sequence and never reaches the lift", () => {
		/* The old hide's willChangeFrame + didHide are delayed behind the fresh
		 *  show: the show settled on the controller, then the hide's frames land,
		 *  didHide last, with nothing following. RN's Keyboard.isVisible() mirrors
		 *  that didHide, so the arbitration is the store's own event sequence
		 *  (keyboard-frame.ts `iosDidHideIsStale`): a hide marker followed by a
		 *  newer visible will frame makes this didHide the OLD hide's. The store
		 *  swallows it; applyFrame never sees a hidden frame, nothing is deferred,
		 *  and the settled show's lift stays. */
		const s = rig();
		s.onStart(height(316));
		s.onMove(height(90));
		s.onEnd(height(316));
		expect(s.offset.value).toBe(316);
		// The store's iOS will frames in arrival order: the hide's will-frame
		// (overlap 0, accepted because the keyboard was visible) then the fresh
		// show's (overlap 316).
		let seq = iosKeyboardSeqAfterFrame(IOS_KEYBOARD_SEQ_IDLE, 0);
		s.visible(0);
		expect(s.offset.value).toBe(0);
		seq = iosKeyboardSeqAfterFrame(seq, 316);
		s.visible(316);
		expect(s.offset.value).toBe(316);
		// The stale didHide arrives last; the store's own didHide listener asks
		// the sequence and consumes it instead of emitting KEYBOARD_HIDDEN
		// (`keyboard-frame.test.ts` drives the real listener).
		expect(iosDidHideIsStale(seq)).toBe(true);
		if (!iosDidHideIsStale(seq)) s.didHide();
		s.flushJS();
		s.flushJS();
		s.reconcile();
		expect(s.offset.value).toBe(316);
		expect(s.state.value).toMatchObject({
			owner: "idle",
			overlap: 316,
			hiddenPending: false,
		});
	});

	it("iOS (R3 settled): a fresh show's store frame before the timer still wins over the deferred hide", () => {
		const s = rig();
		s.onStart(height(316));
		s.onMove(height(90));
		s.onEnd(height(316));
		s.visible(0);
		s.didHide();
		expect(s.state.value).toMatchObject({ hiddenPending: true });
		s.visible(316);
		s.flushJS();
		s.flushJS();
		s.reconcile(); // a newer store frame already bumped the revision
		s.flushJS();
		expect(s.offset.value).toBe(316);
		expect(s.state.value).toMatchObject({
			owner: "idle",
			overlap: 316,
			hiddenPending: false,
		});
	});

	it("PR #597 D2: the unpaired-hide landing tweens to rest on the keyboard's duration instead of teleporting", () => {
		const s = rig();
		s.onStart(height(316));
		s.onMove(height(180));
		s.onEnd(height(316));
		expect(s.offset.value).toBe(316);
		// No willChangeFrame preceded this didHide (its hide will-frame was lost):
		// the store emits the hidden frame at a settled visible destination, the
		// lift is still at the controller's destination, and the frame is deferred.
		s.didHide();
		s.flushJS();
		s.flushJS();
		s.reconcile();
		expect(s.state.value).toMatchObject({
			owner: "idle",
			overlap: 0,
			destination: 0,
			hiddenPending: false,
		});
		// An animated landing (the rig's withTiming reports it), not an instant
		// assignment: the lift hovers back to its inset rather than snapping.
		expect(s.events.filter((event) => event.startsWith("tween:"))).toContain(
			"tween:316->0",
		);
		s.finishTweens();
		s.flushJS();
		expect(s.offset.value).toBe(0);
		expect(s.events.some((event) => event.startsWith("publish@"))).toBe(true);
	});

	it("PR #597 N1: the unpaired-hide landing snaps under Reduce Motion, like onEnd", () => {
		const s = rig({ reducedMotion: true });
		s.onStart(height(316));
		s.onMove(height(180));
		s.onEnd(height(316));
		s.didHide();
		s.flushJS();
		s.flushJS();
		s.reconcile();
		expect(s.state.value).toMatchObject({
			owner: "idle",
			overlap: 0,
			destination: 0,
			hiddenPending: false,
		});
		expect(s.offset.value).toBe(0);
		expect(s.events.filter((event) => event.startsWith("tween:"))).toEqual([]);
		s.flushJS();
		expect(s.events.some((event) => event.startsWith("publish@"))).toBe(true);
	});

	it("iOS: an orphan interactive frame cannot supersede a queued terminal hide", () => {
		const s = rig({ overlap: 394 });
		/* The keyboard leaves: native hide start sets destination 0, the store
		 *  reports the hidden frame, and frames queued from the old motion (a
		 *  move, an interactive frame, a stale end at the old height) land after. */
		s.onStart(height(0));
		s.didHide();
		s.onMove(height(68));
		s.onInteractive(height(35));
		s.onEnd(height(394));
		s.flushJS();
		expect(s.offset.value).toBe(0);
		expect(s.state.value.owner).toBe("idle");
	});

	it("iOS: a terminal hide is not undone by the hide motion's own late frames", () => {
		/* The #449 negative control on the UI-thread handlers: a didHide that
		 *  lands before the last onMove/onEnd of the same hide used to be
		 *  followed by those frames writing the old height back (offset 394). */
		const s = rig({ overlap: 394 });
		s.onStart(height(0));
		s.onMove(height(27));
		s.didHide();
		s.onMove(height(68));
		s.onEnd(height(394));
		s.flushJS();
		expect(s.offset.value).toBe(0);
		expect(s.state.value).toMatchObject({
			owner: "idle",
			overlap: 0,
			destination: 0,
		});
		// The dock rests on its safe inset (8 pt above a 34 pt inset), not 394.
		expect(dockLift(s.offset.value, 34)).toBe(dockLift(0, 34));
	});

	it("iOS: a genuine hide whose store frame beats the controller's hide start still lands at 0", () => {
		/* The microsecond race the other way: the RN didHide is delivered before
		 *  the controller's onStart(0) worklet ran. It is judged stale at apply
		 *  time (destination still 316) and only the store overlap is retired;
		 *  the controller's own hide motion then brings the lift to 0 and settles. */
		const s = rig();
		s.onStart(height(316));
		s.onMove(height(90));
		s.onEnd(height(316));
		s.didHide();
		expect(s.state.value.overlap).toBe(0);
		s.onStart(height(0));
		s.onMove(height(40));
		s.onEnd(height(0));
		s.flushJS();
		expect(s.offset.value).toBe(0);
		expect(s.state.value).toMatchObject({
			owner: "idle",
			overlap: 0,
			destination: 0,
		});
		expect(s.events.at(-1)?.startsWith("publish@")).toBe(true);
	});

	it("keeps the dock on its safe inset after sheet search or composer dismissal", () => {
		// Close and the default backdrop share onClose; admitted Home Send
		// blurs its own field. Drive the native hide common to these paths.
		const s = rig({ overlap: 394 });
		s.onStart(height(0));
		s.visible(0);
		s.onMove(height(27));
		s.didHide();
		const revision = s.state.value.revision;
		s.onMove(height(35));
		s.onInteractive(height(68));
		s.onEnd(height(394));
		s.flushJS();
		expect(s.offset.value).toBe(0);
		expect(s.state.value).toMatchObject({
			revision,
			owner: "idle",
			overlap: 0,
		});
		// Only the hidden measurement survives; its predecessor's queued hold
		// cannot reopen the transcript's lift budget.
		expect(s.events).toEqual([
			"cancel@394",
			"cancel@27",
			`publish@${revision}`,
		]);
		expect(dockLift(s.offset.value, 34)).toBe(dockLift(0, 34));
	});

	it("a queued old end/re-measure cannot replace the hidden measurement, and a no-keyboard Send needs no event", () => {
		const s = rig({ overlap: 394 });
		s.onStart(height(0));
		s.onEnd(height(0)); // old JS publish is now queued
		s.didHide();
		s.flushJS();
		const current = s.state.value.revision;
		expect(s.events).toEqual(["cancel@394", "cancel@0", `publish@${current}`]);
		// A queued Send without keyboard ownership gives no new native motion;
		// paint and the settled measurement tag are already at rest.
		expect(s.offset.value).toBe(s.state.value.overlap);
		expect(s.offset.value).toBe(0);
	});

	it("authorizes a fresh iOS visible frame without controller onStart and fences old tween completions", () => {
		const s = rig();
		s.visible(394);
		s.didHide();
		s.finishTweens();
		s.visible(316);
		s.onEnd(height(394));
		s.finishTweens();
		s.flushJS();
		expect(s.offset.value).toBe(316);
		expect(s.state.value).toMatchObject({ owner: "idle", overlap: 316 });
		expect(s.events.filter((event) => event.startsWith("publish"))).toEqual([
			"publish@3",
		]);
	});

	it("follows an interactive drag from either a seeded keyboard or a native show in flight", () => {
		const seeded = rig({ overlap: 148 });
		for (const pt of [147.5, 96, 40]) {
			seeded.onInteractive(height(pt));
			expect(seeded.offset.value).toBe(pt);
		}
		seeded.visible(148); // cancel/spring back (iOS has no interactive end)
		expect(seeded.offset.value).toBe(148);
		expect(seeded.state.value.owner).toBe("idle");
		seeded.onInteractive(height(120));
		expect(seeded.offset.value).toBe(120);
		expect(seeded.state.value.owner).toBe("interactive");

		const opening = rig();
		opening.onStart(height(336));
		opening.onInteractive(height(90));
		expect(opening.offset.value).toBe(90);
		expect(opening.state.value.owner).toBe("interactive");
		opening.onEnd(height(336)); // a stale timed end cannot cut off the drag
		expect(opening.offset.value).toBe(90);
	});

	it("tweens off a 148 pt drag on release, then refuses orphan frames while still visible at zero", () => {
		const s = rig({ overlap: 148 });
		s.onInteractive(height(40));
		s.visible(0); // iOS willChangeFrame, still visible until didHide
		expect(s.events).toContain("tween:40->0");
		s.onInteractive(height(90));
		s.onMove(height(90));
		expect(s.offset.value).toBe(0);
		expect(s.state.value.owner).toBe("idle");
		s.onStart(height(0));
		s.onInteractive(height(90));
		expect(s.offset.value).toBe(0);
		s.didHide();
		expect(s.state.value).toMatchObject({ owner: "idle", overlap: 0 });
	});

	it("didHide frees a stuck drag; the next positive visible frame allows a new drag", () => {
		const s = rig({ overlap: 336 });
		s.onInteractive(height(95));
		s.didHide();
		expect(s.offset.value).toBe(0);
		expect(s.state.value.owner).toBe("idle");
		s.visible(300);
		s.onInteractive(height(210));
		expect(s.offset.value).toBe(210);
	});

	it("a host with no lift bookkeeping (the Home composer) recovers a stuck lift on the terminal hide", () => {
		/* The operator's 2026-12-26 screenshot is the Home composer that ADOPTED a
		 *  running session: `<Composer>` there gets no `onMeasure`/`onLift`/`limit`
		 *  (home.tsx), so `holdLift` and `publishSoon` have no host to tell. The
		 *  lift is left ~336 pt up with the keyboard gone; its recovery must not
		 *  depend on a host callback. Both are no-ops here, as they are on Home. */
		const keyboardOffset = { value: 336 };
		const motionState = { value: { ...KEYBOARD_MOTION_IDLE, overlap: 336 } };
		const { applyFrame, controller } = keyboardMotionHandlers({
			keyboardOffset,
			motionState,
			ios: true,
			reducedMotion: false,
			cancelAnimation: () => undefined,
			withTiming: (to) => to,
			runOnJS: (fn) => (revision) => fn(revision),
			holdLift: () => undefined,
			publishSoon: () => undefined,
			deferHidden: () => undefined,
		});
		controller.onStart(height(0));
		controller.onMove(height(40));
		applyFrame({ visible: false, overlap: 0, duration: 200 });
		expect(keyboardOffset.value).toBe(0);
		// The hide motion's own late frames cannot re-lift the dock.
		controller.onMove(height(68));
		controller.onEnd(height(394));
		expect(keyboardOffset.value).toBe(0);
		// A fresh keyboard is still honoured on the same host.
		controller.onStart(height(336));
		controller.onMove(height(180));
		controller.onEnd(height(336));
		expect(keyboardOffset.value).toBe(336);
		expect(motionState.value).toMatchObject({
			owner: "idle",
			overlap: 0,
			destination: 336,
		});
	});
});

describe("a lagging JS thread (two-runtime replay of the composer)", () => {
	/* The composer no longer writes the lift from JS: the store's subscription
	 *  forwards each frame through `runOnUI(applyFrame)`, so it lands on the UI
	 *  runtime's queue beside the native keyboard-controller worklets, and every
	 *  decision is made there (`keyboard-motion.ts`). These replays model that
	 *  one queue and the worst orderings the operator's 2026-12-26 report
	 *  allows: the keyboard hid and reopened while the JS thread was busy
	 *  streaming the transcript, so the store's frames arrived late; and a
	 *  terminal hide whose own motion frames landed after it. */
	const replay = ({ begin = 0 } = {}) => {
		const ui: (() => void)[] = [];
		const js: (() => void)[] = [];
		const keyboardOffset = { value: begin };
		const motionState = { value: { ...KEYBOARD_MOTION_IDLE, overlap: begin } };
		const published: number[] = [];
		const events: string[] = [];
		const deferred: number[] = [];
		const { applyFrame, reconcileHidden, controller } = keyboardMotionHandlers({
			keyboardOffset,
			motionState,
			ios: true,
			reducedMotion: false,
			cancelAnimation: () => {},
			withTiming: (to, _config, complete) => {
				keyboardOffset.value = to;
				complete?.(true);
				return to;
			},
			runOnJS: (fn) => (revision) => {
				js.push(() => fn(revision));
			},
			holdLift: () => events.push("hold"),
			publishSoon: (revision) => {
				events.push(`publishSoon@${revision}`);
				/* composer.tsx `publishBox`: the settled box is tagged with the
				 * offset, and refused while the lift is not at the settled overlap. */
				const offset = Math.round(keyboardOffset.value);
				if (offset !== Math.round(motionState.value.overlap)) {
					events.push("publishBlocked");
					return;
				}
				published.push(offset);
			},
			deferHidden: (revision) => {
				js.push(() => deferred.push(revision));
			},
		});
		const native = (
			kind: "onStart" | "onMove" | "onEnd" | "onInteractive",
			height: number,
		) => ui.push(() => controller[kind]({ height }));
		// A store frame forwarded from the JS thread (`runOnUI(applyFrame)`).
		const fromJs = (visible: boolean, overlap: number, seed = false) =>
			ui.push(() => applyFrame({ visible, overlap, duration: 250 }, seed));
		const flushUi = () => {
			let guard = 0;
			while (ui.length > 0 && guard++ < 500) ui.shift()?.();
		};
		const flushJs = () => {
			let guard = 0;
			while (js.length > 0 && guard++ < 500) js.shift()?.();
		};
		return {
			keyboardOffset,
			motionState,
			published,
			events,
			native,
			fromJs,
			flushUi,
			flushJs,
			/* The keyboard's own duration passed: JS runs every deferred hidden
			 *  reconciliation back on the UI runtime. */
			tickKeyboard: () => {
				for (const revision of deferred.splice(0)) {
					ui.push(() => reconcileHidden(revision));
				}
			},
		};
	};

	it("Defect A: a hide that came and went behind a busy JS thread cannot drop the reopened keyboard's lift", () => {
		const r = replay();
		/* The keyboard opened, was dismissed, and reopened with the field
		 *  focused — every native motion ran on the UI runtime while the JS
		 *  thread was still busy. The lift ends on the fresh keyboard. */
		r.native("onStart", 316);
		r.native("onMove", 120);
		r.native("onEnd", 316);
		r.native("onStart", 0);
		r.native("onMove", 40);
		r.native("onEnd", 0);
		r.native("onStart", 316);
		r.native("onMove", 180);
		r.native("onEnd", 316);
		r.flushUi();
		expect(r.keyboardOffset.value).toBe(316);
		/* The store's frames arrive late, in order, each drained before the
		 *  next: the hide's willChangeFrame (visible, overlap 0), the stale
		 *  didHide, then the fresh show's frame. */
		r.fromJs(true, 0);
		r.flushUi();
		r.fromJs(false, 0);
		r.flushUi();
		/* The stale didHide meets a settled visible destination and is DEFERRED,
		 *  never believed on the spot and never snapping the lift back from the
		 *  destination: it must not drop the reopened keyboard's lift by itself. */
		expect(r.motionState.value).toMatchObject({ hiddenPending: true });
		expect(r.keyboardOffset.value).toBe(0);
		r.fromJs(true, 316);
		r.flushUi();
		r.flushJs();
		/* The fresh show's own frame settles the lift; the deferred
		 *  reconciliation is stale (revision moved) and changes nothing. */
		r.tickKeyboard();
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(316);
		expect(r.motionState.value).toMatchObject({
			owner: "idle",
			overlap: 316,
			hiddenPending: false,
		});
		expect(r.published.at(-1)).toBe(316);
	});

	it("Defect A (batch): frames drained in one JS burst still settle on the open keyboard", () => {
		const r = replay();
		r.native("onStart", 316);
		r.native("onEnd", 316);
		r.native("onStart", 0);
		r.native("onEnd", 0);
		r.native("onStart", 316);
		r.native("onEnd", 316);
		r.flushUi();
		r.fromJs(true, 0);
		r.fromJs(false, 0);
		r.fromJs(true, 316);
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(316);
		expect(r.published.at(-1)).toBe(316);
	});

	it("Defect B: a terminal hide is not re-lifted by its own late motion frames", () => {
		const r = replay({ begin: 394 });
		r.native("onStart", 0);
		r.native("onMove", 27);
		r.native("onEnd", 0);
		r.fromJs(false, 0); // didHide reaches the store
		r.native("onMove", 68); // queued frames of the same hide, landing after
		r.native("onEnd", 394);
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(0);
		expect(r.motionState.value).toMatchObject({
			owner: "idle",
			overlap: 0,
			destination: 0,
		});
		expect(r.published).toEqual([0]);
		// The dock rests on its safe inset, not at the old keyboard's height.
		expect(dockLift(r.keyboardOffset.value, 34)).toBe(dockLift(0, 34));
	});

	it("a composer mounting over an open keyboard seeds the lift without animating", () => {
		const r = replay();
		r.fromJs(true, 316, true);
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(316);
		expect(r.motionState.value).toMatchObject({ owner: "idle", overlap: 316 });
		expect(r.published).toEqual([316]);
	});

	it("an unpaired didHide (no controller onStart(0)) lands the dock on its inset once the keyboard's duration passes", () => {
		/* OPERATOR REPORT, 2026-12-28. The dock was left floating at keyboard
		 *  height with the keyboard dismissed: a real `didHide` met a visible
		 *  controller destination because the hide's `onStart(0)` was lost or late,
		 *  and the old classification read it as an OLD hide a newer show overtook.
		 *  The classification now needs a controller motion that is RUNNING; met
		 *  at a settled destination the frame is deferred, and with nothing newer
		 *  arriving `reconcileHidden` lands the lift at 0 (the stale didHide case
		 *  never gets there: the store's iOS sequence drops it, PR #597 M1). */
		const r = replay();
		r.native("onStart", 316);
		r.native("onMove", 180);
		r.native("onEnd", 316);
		r.flushUi();
		r.fromJs(true, 316); // the show's own store frame settles the box
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(316);
		expect(r.published).toEqual([316]);

		// keyboardDidHide with its controller onStart(0) never delivered.
		r.fromJs(false, 0);
		r.flushUi();
		r.flushJs();
		expect(r.motionState.value).toMatchObject({
			owner: "idle",
			overlap: 0,
			destination: 316,
			hiddenPending: true,
		});
		// The deferred answer: no newer keyboard event came, so the hide stands.
		r.tickKeyboard();
		r.flushUi();
		r.flushJs();
		expect(r.motionState.value).toMatchObject({
			owner: "idle",
			overlap: 0,
			destination: 0,
			hiddenPending: false,
		});
		expect(r.keyboardOffset.value).toBe(0);
		expect(dockLift(r.keyboardOffset.value, 34)).toBe(dockLift(0, 34));
		expect(r.published.at(-1)).toBe(0);

		// The assumption's other half, for contrast: the paired hide — willHide's
		// onStart(0) ahead of the same didHide — lands immediately, no timer.
		const paired = replay();
		paired.native("onStart", 316);
		paired.native("onEnd", 316);
		paired.flushUi();
		paired.fromJs(true, 316);
		paired.flushUi();
		paired.flushJs();
		paired.native("onStart", 0);
		paired.native("onMove", 40);
		paired.native("onEnd", 0);
		paired.fromJs(false, 0);
		paired.flushUi();
		paired.flushJs();
		expect(paired.keyboardOffset.value).toBe(0);
		expect(paired.motionState.value).toMatchObject({
			owner: "idle",
			hiddenPending: false,
		});
		expect(paired.published.at(-1)).toBe(0);
	});

	it("PR #597 M1: a stale didHide LAST is swallowed by the store's iOS sequence, so nothing is deferred and nothing is zeroed", () => {
		/* The fresh show settled on the controller; the old hide's frames land
		 *  after it and nothing else follows. The store's iOS sequence (hide
		 *  will-frame 0, then the fresh show's will-frame 316) makes this didHide
		 *  the OLD hide's, so the store never forwards a hidden frame and the
		 *  composer's lift is untouched (origin/main kept 316 here too). */
		const r = replay();
		r.native("onStart", 316);
		r.native("onMove", 180);
		r.native("onEnd", 316);
		r.native("onStart", 0);
		r.native("onMove", 40);
		r.native("onEnd", 0);
		r.native("onStart", 316);
		r.native("onMove", 180);
		r.native("onEnd", 316);
		r.flushUi();
		r.fromJs(true, 316); // the fresh show's own frame settles the box
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(316);
		// The store's will frames in arrival order: the old hide's (overlap 0)
		// and the fresh show's (overlap 316).
		let seq = iosKeyboardSeqAfterFrame(IOS_KEYBOARD_SEQ_IDLE, 0);
		r.fromJs(true, 0);
		r.flushUi();
		seq = iosKeyboardSeqAfterFrame(seq, 316);
		r.fromJs(true, 316);
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(316);
		// The didHide arrives LAST; the store consumes it and forwards nothing.
		expect(iosDidHideIsStale(seq)).toBe(true);
		if (!iosDidHideIsStale(seq)) {
			r.fromJs(false, 0);
			r.flushUi();
		}
		r.flushJs();
		r.tickKeyboard();
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(316);
		expect(r.motionState.value).toMatchObject({
			owner: "idle",
			overlap: 316,
			hiddenPending: false,
		});
		expect(r.published.at(-1)).toBe(316);
	});

	it("a hidden frame met during an in-flight controller motion is stale and never moves the lift", () => {
		/* The hide belongs to the keyboard BEFORE the controller's current show:
		 *  retiring the store's overlap is all it may do. The old code also WROTE
		 *  the lift from `destination` when the offset differed. */
		const r = replay();
		r.native("onStart", 316);
		r.native("onMove", 120);
		r.flushUi();
		expect(r.keyboardOffset.value).toBe(120);
		r.fromJs(false, 0); // the old hide's didHide, met mid-show
		r.flushUi();
		expect(r.motionState.value).toMatchObject({
			owner: "controller",
			overlap: 0,
			destination: 316,
			hiddenPending: false,
		});
		expect(r.keyboardOffset.value).toBe(120);
		r.native("onMove", 60);
		r.native("onEnd", 316);
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(316);
		r.fromJs(true, 316);
		r.flushUi();
		r.flushJs();
		expect(r.keyboardOffset.value).toBe(316);
		expect(r.motionState.value).toMatchObject({ owner: "idle", overlap: 316 });
		expect(r.published.at(-1)).toBe(316);
	});

	it("a finger-driven dismissal's hide is terminal on the spot (never deferred, never lifted)", () => {
		const r = replay({ begin: 336 });
		r.native("onInteractive", 95);
		r.flushUi();
		expect(r.keyboardOffset.value).toBe(95);
		r.fromJs(false, 0);
		r.flushUi();
		r.flushJs();
		expect(r.motionState.value).toMatchObject({
			owner: "idle",
			overlap: 0,
			destination: 0,
			hiddenPending: false,
		});
		expect(r.keyboardOffset.value).toBe(0);
		expect(r.published.at(-1)).toBe(0);
	});
});
