/**
 * A press and a long-press read from RAW touch events, for the ancestors of a
 * horizontal scroller.
 *
 * WHY THIS EXISTS. A `Pressable` claims the JS responder when a touch lands in
 * it. Put one around a horizontal `ScrollView` and, on iOS, the scroller's drag
 * never starts: the markdown table, code block and diagram in a message were
 * wrapped by exactly such a `Pressable` (the iOS select-text long-press), so a
 * wide table could not be scrolled from anywhere inside it. Measured on an
 * iOS 27.2 simulator with the mock relay's `tables` scenario: the same swipe
 * moves the table when the wrapper is a plain `View` and does nothing when it
 * is a `Pressable`, with the system's full-screen swipe-back on or off.
 *
 * Touch events (`onTouchStart` and friends) are only OBSERVED: they bubble
 * without claiming the responder, so the native scroll recognizer keeps the
 * gesture and RN sends `touchCancel` to the observer when a scroll takes over.
 * That cancel, plus the movement slop, is what ends a pending long-press.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { GestureResponderEvent, PointerEvent } from "react-native";

/** `Pressable`'s own default `delayLongPress`, so a hold feels the same. */
export const LONG_PRESS_DELAY_MS = 500;
/** How far a finger may drift (pt) before the touch is a drag, not a hold. */
export const LONG_PRESS_SLOP_PT = 10;

export type TouchPressOptions = {
	/** A touch that lifted without moving and without reaching the delay. */
	onPress?: () => void;
	/** The finger stayed down and still for the delay. */
	onLongPress?: () => void;
	delayMs?: number;
	slopPt?: number;
};

export type TimerApi = {
	set: (callback: () => void, ms: number) => unknown;
	clear: (handle: unknown) => void;
};

const REAL_TIMERS: TimerApi = {
	set: (callback, ms) => setTimeout(callback, ms),
	clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type TouchPress = {
	start: (x: number, y: number, touches: number) => void;
	move: (x: number, y: number, touches: number) => void;
	end: () => void;
	cancel: () => void;
};

/**
 * The state machine, free of React Native so a test can drive it with fake
 * timers. `read` supplies the CURRENT handlers on every call (a hook passes a
 * ref), so the machine itself never needs to be rebuilt.
 */
export function createTouchPress(
	read: () => TouchPressOptions,
	timers: TimerApi = REAL_TIMERS,
): TouchPress {
	type Phase = "idle" | "down" | "held" | "dragged";
	let phase: Phase = "idle";
	let originX = 0;
	let originY = 0;
	let handle: unknown;

	const clear = () => {
		if (handle !== undefined) timers.clear(handle);
		handle = undefined;
	};
	const finish = (next: Phase) => {
		clear();
		phase = next;
	};

	return {
		start(x, y, touches) {
			clear();
			// A second finger is a pinch or a scroll, never a press.
			if (touches > 1) {
				phase = "dragged";
				return;
			}
			phase = "down";
			originX = x;
			originY = y;
			const { delayMs = LONG_PRESS_DELAY_MS, onLongPress } = read();
			if (onLongPress === undefined) return;
			handle = timers.set(() => {
				handle = undefined;
				if (phase !== "down") return;
				phase = "held";
				read().onLongPress?.();
			}, delayMs);
		},
		move(x, y, touches) {
			if (phase !== "down") return;
			const { slopPt = LONG_PRESS_SLOP_PT } = read();
			if (touches > 1 || Math.hypot(x - originX, y - originY) > slopPt) {
				finish("dragged");
			}
		},
		end() {
			const was = phase;
			finish("idle");
			if (was === "down") read().onPress?.();
		},
		cancel() {
			finish("idle");
		},
	};
}

export type TouchPressHandlers = {
	onTouchStart: (event: GestureResponderEvent) => void;
	onTouchMove: (event: GestureResponderEvent) => void;
	onTouchEnd: () => void;
	onTouchCancel: () => void;
};

/** The state machine as the four `View` props that feed it. */
export function useTouchPress(options: TouchPressOptions): TouchPressHandlers {
	const latest = useRef(options);
	latest.current = options;
	const machine = useMemo(() => createTouchPress(() => latest.current), []);
	// A row that unmounts mid-hold (the list windows it out) must not fire later.
	useEffect(() => machine.cancel, [machine]);
	return useMemo<TouchPressHandlers>(
		() => ({
			onTouchStart: (event) =>
				machine.start(
					event.nativeEvent.pageX,
					event.nativeEvent.pageY,
					event.nativeEvent.touches.length,
				),
			onTouchMove: (event) =>
				machine.move(
					event.nativeEvent.pageX,
					event.nativeEvent.pageY,
					event.nativeEvent.touches.length,
				),
			onTouchEnd: machine.end,
			onTouchCancel: machine.cancel,
		}),
		[machine],
	);
}

export type BodyPressHandlers = {
	onTouchStartCapture?: (event: GestureResponderEvent) => void;
	onTouchStart?: (event: GestureResponderEvent) => void;
	onTouchMove?: (event: GestureResponderEvent) => void;
	onTouchEnd?: () => void;
	onTouchCancel?: () => void;
	onPointerDownCapture?: (event: PointerEvent) => void;
	onPointerDown?: (event: PointerEvent) => void;
	onPointerMove?: (event: PointerEvent) => void;
	onPointerUp?: () => void;
	onPointerCancel?: () => void;
	onResponderGrantCapture?: () => void;
};

const NO_BODY_PRESS: BodyPressHandlers = {};
const IGNORE_LONG_PRESS = () => {};

/** React Native Web can deliver a synthesized mouse pointer with an empty
 * `pointerType` and `isPrimary: false` (the desktop browser path does this).
 * Only a typed, explicitly non-primary pointer is a second touch; treating the
 * synthesized mouse as a pinch made every ordinary web body tap a no-op. */
const pointerCount = (native: {
	isPrimary: boolean;
	pointerType: string;
}): number => (native.pointerType !== "" && native.isPrimary === false ? 2 : 1);

/* RNW does not forward pointer-capture or responder-grant-capture props on a
 * View. Read the DOM target on the ordinary pointer path as well, so a link,
 * button, or other nested control never also toggles the surrounding message. */
const WEB_INTERACTIVE =
	'button,a,input,textarea,select,[role="button"],[role="link"],[role="checkbox"],[role="switch"],[contenteditable="true"]';
type WebClosest = { closest?: (selector: string) => unknown };
type WebContainer = { contains?: (node: unknown) => boolean };
const nestedWebControl = (event: PointerEvent): boolean => {
	const target = (event as unknown as { target?: unknown }).target as
		| WebClosest
		| null
		| undefined;
	const current = (event as unknown as { currentTarget?: unknown })
		.currentTarget;
	const control = target?.closest?.(WEB_INTERACTIVE);
	if (!control || control === current) return false;
	const container = current as WebContainer | null | undefined;
	return container?.contains ? container.contains(control) : true;
};

/**
 * A body tap observed without claiming the responder, for a clamp around a
 * selectable message. Native uses the same raw-touch path as `useTouchPress`;
 * web uses pointer events so a mouse drag or a long hold cannot turn into a
 * click-toggle. The capture-phase reset and responder marker keep a nested
 * button/link/scroller's gesture from also toggling the body.
 *
 * The long-press callback is deliberately a no-op: the body may contain its
 * own selection handler, but this observer must still enter the HELD phase so
 * releasing that hold never fires `onPress`.
 */
export function useBodyPress(
	onPress: (() => void) | undefined,
	pointer = false,
): BodyPressHandlers {
	const latest = useRef(onPress);
	latest.current = onPress;
	const nestedResponder = useRef(false);
	const resetNested = useCallback(() => {
		nestedResponder.current = false;
	}, []);
	const noteNested = useCallback(() => {
		nestedResponder.current = true;
	}, []);
	const machine = useMemo(
		() =>
			createTouchPress(() => ({
				onPress:
					latest.current === undefined
						? undefined
						: () => {
								if (!nestedResponder.current) latest.current?.();
							},
				onLongPress:
					latest.current === undefined ? undefined : IGNORE_LONG_PRESS,
			})),
		[],
	);
	useEffect(() => machine.cancel, [machine]);
	/* Reset after the release as well as in the capture phase. React Native Web
	 * does not forward every pointer-capture prop, and a nested control must not
	 * leave the next ordinary body tap suppressed. The machine reads the marker
	 * synchronously during `end`, before this reset. */
	const finish = useCallback(() => {
		machine.end();
		nestedResponder.current = false;
	}, [machine]);
	const cancel = useCallback(() => {
		machine.cancel();
		nestedResponder.current = false;
	}, [machine]);

	const touch = useMemo<BodyPressHandlers>(
		() => ({
			onTouchStartCapture: resetNested,
			onTouchStart: (event) =>
				machine.start(
					event.nativeEvent.pageX,
					event.nativeEvent.pageY,
					event.nativeEvent.touches.length,
				),
			onTouchMove: (event) =>
				machine.move(
					event.nativeEvent.pageX,
					event.nativeEvent.pageY,
					event.nativeEvent.touches.length,
				),
			onTouchEnd: finish,
			onTouchCancel: cancel,
			onResponderGrantCapture: noteNested,
		}),
		[cancel, finish, machine, noteNested, resetNested],
	);
	const pointerHandlers = useMemo<BodyPressHandlers>(
		() => ({
			onPointerDownCapture: resetNested,
			onPointerDown: (event) => {
				const native = event.nativeEvent;
				if (nestedWebControl(event)) {
					nestedResponder.current = true;
					machine.cancel();
					return;
				}
				// A new ordinary pointer always starts with a clean nested marker;
				// RNW may not deliver the capture-phase reset after a lost up.
				nestedResponder.current = false;
				// Right/middle clicks are not message toggles. A secondary pointer
				// is a pinch/scroll and is rejected by the shared state machine.
				if (native.button !== 0 && native.pointerType !== "touch") {
					machine.cancel();
					return;
				}
				machine.start(native.pageX, native.pageY, pointerCount(native));
			},
			onPointerMove: (event) =>
				machine.move(
					event.nativeEvent.pageX,
					event.nativeEvent.pageY,
					pointerCount(event.nativeEvent),
				),
			onPointerUp: finish,
			onPointerCancel: cancel,
			onResponderGrantCapture: noteNested,
		}),
		[cancel, finish, machine, noteNested, resetNested],
	);

	return onPress === undefined
		? NO_BODY_PRESS
		: pointer
			? pointerHandlers
			: touch;
}
