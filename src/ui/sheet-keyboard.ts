/**
 * Where a bottom sheet sits, and how tall it may be, while the software
 * keyboard is up.
 *
 * WHY THIS EXISTS (operator, TestFlight 1295: "the search input doesn't move up
 * with the keyboard so I can't see what I'm typing or what the matched options
 * are"). `Sheet` renders inside a React Native `Modal`, and a native `Modal` is
 * NOT resized for the keyboard: on iOS its window keeps the full screen height,
 * and on Android the app is edge-to-edge, so the IME is an inset rather than a
 * resize. The sheet's cap came from its column's `onLayout`, on the assumption
 * that the column shrinks when a keyboard opens — true on the web (the visual
 * viewport shrinks), false on both native platforms. So the surface stayed
 * anchored to the screen bottom and the keyboard was drawn over its body.
 *
 * Plain module, no `react-native` or React import, so the arithmetic and the
 * keyboard handlers are unit-tested in Node (`vitest.config.ts`); `sheet.tsx`
 * feeds it `react-native-keyboard-controller`'s per-frame events on the UI
 * runtime and #216's keyboard store for seed/fallback on JS.
 *
 * EVERY function below that a worklet can reach carries `"worklet"` as its
 * first statement, transitively (`sheet-worklets.test.ts` pins this): a plain
 * helper called from a UI-runtime worklet throws
 * `[Worklets] Tried to synchronously call a Remote Function` on device.
 */

import type {
	cancelAnimation as reanimatedCancelAnimation,
	SharedValue,
} from "react-native-reanimated";

import { rideOffset } from "@/features/session/keyboard-motion";

/**
 * How far to lift the sheet's bottom edge so it sits on the keyboard's top.
 *
 * `overlap` is the store's `window height - keyboard top`. Normally that is
 * the lift. The exception is a host that DID resize for the keyboard (an
 * Android window under `adjustResize` that is not edge-to-edge, or any future
 * Modal that resizes): then the column this sheet measured is already shorter
 * than the window by about the keyboard's height, its bottom already sits on
 * the keyboard, and lifting by the overlap again would leave a keyboard-sized
 * gap under the sheet (the "double lift"). The shrink is subtracted, and a
 * shrink of under half the overlap is treated as chrome noise (a status or
 * navigation bar the column excludes), not as a resize.
 *
 * `columnHeight` 0 means "not measured yet": the column is the window.
 */
export const sheetKeyboardLift = ({
	overlap,
	columnHeight,
	windowHeight,
}: {
	overlap: number;
	columnHeight: number;
	windowHeight: number;
}): number => {
	"worklet";
	if (overlap <= 0) return 0;
	const shrink =
		columnHeight > 0 ? Math.max(0, windowHeight - columnHeight) : 0;
	if (shrink * 2 < overlap) return overlap;
	return Math.max(0, overlap - shrink);
};

/**
 * The tallest the sheet's SURFACE may be with the keyboard up: the space
 * between the safe top and the keyboard's top, so the title, a pinned search
 * field and as many rows as fit stay visible and the body scrolls for the
 * rest. `capHeight` is the column (or the window before `onLayout`).
 */
export const sheetKeyboardRoom = ({
	capHeight,
	lift,
	safeTop,
}: {
	capHeight: number;
	lift: number;
	safeTop: number;
}): number => {
	"worklet";
	return Math.max(0, capHeight - lift - safeTop);
};

/**
 * A `resizable` sheet's body height for one keyboard frame.
 *
 * With the keyboard up the body fills what the keyboard leaves (spec D3), never
 * more than its own resting size; with the keyboard down it is the reader's
 * Medium/Large resting height. Computed from the same `overlap` that drives the
 * spacer lift so body and lift share ONE frame on the UI thread — never a
 * `withTiming`/`withSpring` chasing native frames.
 */
export const sheetResizableBodyHeight = ({
	overlap,
	capHeight,
	columnHeight,
	windowHeight,
	safeTop,
	chrome,
	restingBodyHeight,
}: {
	overlap: number;
	capHeight: number;
	columnHeight: number;
	windowHeight: number;
	safeTop: number;
	chrome: number;
	restingBodyHeight: number;
}): number => {
	"worklet";
	const nextOverlap = Number.isFinite(overlap) && overlap > 0 ? overlap : 0;
	if (nextOverlap <= 0) return Math.max(0, restingBodyHeight);
	const lift = sheetKeyboardLift({
		overlap: nextOverlap,
		columnHeight,
		windowHeight,
	});
	const room = sheetKeyboardRoom({ capHeight, lift, safeTop });
	return Math.min(restingBodyHeight, Math.max(0, room - chrome));
};

type SharedNumber = { value: number };
type SharedFlag = { value: boolean };

/**
 * The four `useGenericKeyboardHandler` handlers for `Sheet`. Generic (not
 * `useKeyboardHandler`) because `useKeyboardHandler` calls `useResizeMode()`,
 * which flips global Android `SOFT_INPUT_ADJUST_RESIZE` on mount and back on
 * unmount; `Sheet` only wants UI-thread frame callbacks, never a window resize
 * mode change.
 *
 * Built with every shared value and reanimated call INJECTED so Node tests
 * drive the handlers against plain `{ value }` objects. All geometry and flags
 * are read from shared values and handlers are registered with `[]` deps, so
 * they never close over render-scope values that go stale.
 *
 * - `onStart` does NOT write `overlapSV` (`event.height` is the destination on
 *   iOS, not the current position): `onMove` frames carry the position.
 * - Coarse React `keyboardShown` is notified through `runOnJS` ONLY when
 *   `overlap > 0` flips boolean — at most twice per show/hide, never per frame.
 * - `closingSV` freezes both lift and body height once closing starts, so an
 *   exit is pure transform/opacity with zero layout changes. ALL four handlers
 *   bail out at the very top while `closingSV.value` is true (closed or exiting):
 *   `Sheet` stays mounted with `visible={false}` on every route, so keyboard
 *   frames aimed at other inputs still reach these worklets and must not touch
 *   flags, lift, `cancelAnimation` or `runOnJS`.
 * - `cancelAnimation` is typed as Reanimated's own worklet signature and called
 *   directly (never wrapped in a plain arrow, which is a Remote Function on the
 *   UI runtime). The `SharedValue` cast is type-only and erased at compile time;
 *   Node tests pass plain `{ value }` objects that lack `SharedValue`'s methods.
 */
export const sheetKeyboardMotionHandlers = (deps: {
	overlapSV: SharedNumber;
	motionActiveSV: SharedFlag;
	interactiveSV: SharedFlag;
	/** Last known coarse keyboard-up flag (also read by the resize pan). */
	keyboardUp: SharedFlag;
	resizeBody: SharedNumber;
	resizeDragging: SharedFlag;
	resizableSV: SharedFlag;
	closingSV: SharedFlag;
	columnHeightSV: SharedNumber;
	windowHeightSV: SharedNumber;
	capHeightSV: SharedNumber;
	safeTopSV: SharedNumber;
	chromeSV: SharedNumber;
	/** Non-keyboard resting body height for the current Medium/Large size. */
	restingBodyHeightSV: SharedNumber;
	cancelAnimation: typeof reanimatedCancelAnimation;
	runOnJS: <A extends unknown[]>(
		fn: (...args: A) => void,
	) => (...args: A) => void;
	setKeyboardShown: (shown: boolean) => void;
}) => {
	const {
		overlapSV,
		motionActiveSV,
		interactiveSV,
		keyboardUp,
		resizeBody,
		resizeDragging,
		resizableSV,
		closingSV,
		columnHeightSV,
		windowHeightSV,
		capHeightSV,
		safeTopSV,
		chromeSV,
		restingBodyHeightSV,
		cancelAnimation,
		runOnJS,
		setKeyboardShown,
	} = deps;
	return {
		onStart: (_event: { height: number }) => {
			"worklet";
			if (closingSV.value) return;
			interactiveSV.value = false;
			motionActiveSV.value = true;
			cancelAnimation(overlapSV as unknown as SharedValue<number>);
		},
		onMove: (event: { height: number }) => {
			"worklet";
			if (closingSV.value) return;
			const next = rideOffset(event.height);
			overlapSV.value = next;
			if (keyboardUp.value !== next > 0) {
				keyboardUp.value = next > 0;
				runOnJS(setKeyboardShown)(next > 0);
			}
			if (resizableSV.value && !resizeDragging.value) {
				resizeBody.value = sheetResizableBodyHeight({
					overlap: next,
					capHeight: capHeightSV.value,
					columnHeight: columnHeightSV.value,
					windowHeight: windowHeightSV.value,
					safeTop: safeTopSV.value,
					chrome: chromeSV.value,
					restingBodyHeight: restingBodyHeightSV.value,
				});
			}
		},
		onInteractive: (event: { height: number }) => {
			"worklet";
			if (closingSV.value) return;
			if (!interactiveSV.value) {
				interactiveSV.value = true;
				motionActiveSV.value = true;
				cancelAnimation(overlapSV as unknown as SharedValue<number>);
			}
			const next = rideOffset(event.height);
			overlapSV.value = next;
			if (keyboardUp.value !== next > 0) {
				keyboardUp.value = next > 0;
				runOnJS(setKeyboardShown)(next > 0);
			}
			if (resizableSV.value && !resizeDragging.value) {
				resizeBody.value = sheetResizableBodyHeight({
					overlap: next,
					capHeight: capHeightSV.value,
					columnHeight: columnHeightSV.value,
					windowHeight: windowHeightSV.value,
					safeTop: safeTopSV.value,
					chrome: chromeSV.value,
					restingBodyHeight: restingBodyHeightSV.value,
				});
			}
		},
		onEnd: (event: { height: number }) => {
			"worklet";
			if (closingSV.value) return;
			interactiveSV.value = false;
			motionActiveSV.value = false;
			const next = rideOffset(event.height);
			overlapSV.value = next;
			if (keyboardUp.value !== next > 0) {
				keyboardUp.value = next > 0;
				runOnJS(setKeyboardShown)(next > 0);
			}
			if (resizableSV.value && !resizeDragging.value) {
				resizeBody.value = sheetResizableBodyHeight({
					overlap: next,
					capHeight: capHeightSV.value,
					columnHeight: columnHeightSV.value,
					windowHeight: windowHeightSV.value,
					safeTop: safeTopSV.value,
					chrome: chromeSV.value,
					restingBodyHeight: restingBodyHeightSV.value,
				});
			}
		},
	};
};
