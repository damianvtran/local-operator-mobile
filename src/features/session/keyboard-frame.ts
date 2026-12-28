import { useRef, useSyncExternalStore } from "react";
import {
	Dimensions,
	Keyboard,
	type KeyboardEvent,
	Platform,
} from "react-native";

import { keyboardOverlap } from "@/features/session/composer-presentation";

/**
 * The software keyboard's frame, as ONE source for every reader.
 *
 * WHY ONE SOURCE (TestFlight 753: pasted images pushed Send under the
 * keyboard). The composer lifts itself above the keyboard and the session
 * screen computes the composer's ceiling; the screen used to know nothing about
 * the keyboard, so it capped the composer against the full window while the
 * composer separately guessed a bound from the window's top. Both now read this
 * store, so the overlap the composer lifts by and the overlap the screen caps
 * against are the same number from the same native event.
 *
 * WHAT "OVERLAP" MEANS. The part of the window the keyboard covers, in pt:
 * `window height - keyboard top`. On iOS the window keeps its full height with
 * the keyboard up, so this is the keyboard's height above the window bottom. On
 * Android the app is edge-to-edge (mandatory from Expo SDK 54 / RN 0.81 on), and
 * an edge-to-edge window is NOT resized by the IME even under the default
 * `adjustResize` (`softwareKeyboardLayoutMode: "resize"`): the IME is an inset,
 * so the overlap is likewise the keyboard's height. Should a window ever resize
 * instead, the event's `screenY` equals the new window height and the overlap
 * is 0 — the window height already ends at the keyboard — so both contracts
 * give the composer the same visible room without a platform branch.
 *
 * EVENTS. iOS `keyboardWillChangeFrame` fires before the keyboard moves (with
 * its animation's duration) and again for every height change while it is up
 * — the predictive bar, the emoji keyboard. Android has no "will" events;
 * `keyboardDidShow` fires on show and again when the IME changes height.
 * `keyboardDidHide` ends it on both. iOS opens from an off-screen frame or
 * `keyboardWillShow`, not from an orphan resize after hide. Only didHide hides
 * a visible keyboard (iOS's hide `willChangeFrame` reports overlap 0 first) —
 * and on iOS a didHide that a newer show overtook in the JS event order is
 * dropped (`iosDidHideIsStale`).
 *
 * One native subscription is shared by all readers and removed with the last
 * of them; the frame resets then, so a remount never starts from a stale one.
 */
export type KeyboardFrame = {
	visible: boolean;
	/** Whole pt, so a measurement tagged with it compares exactly. */
	overlap: number;
	/** The native animation's duration, in ms (200 when the platform gives none). */
	duration: number;
};

export const KEYBOARD_HIDDEN: KeyboardFrame = {
	visible: false,
	overlap: 0,
	duration: 200,
};

/** The frame a native keyboard event describes, given the one before it. */
export const keyboardFrameFrom = (
	previous: KeyboardFrame,
	windowHeight: number,
	event: Pick<KeyboardEvent, "duration" | "endCoordinates">,
): KeyboardFrame => {
	const overlap = Math.round(
		keyboardOverlap(windowHeight, event.endCoordinates.screenY),
	);
	return {
		visible: previous.visible || overlap > 0 || event.endCoordinates.height > 0,
		overlap,
		duration: event.duration || 200,
	};
};

type Listener = (frame: KeyboardFrame) => void;
let current: KeyboardFrame = KEYBOARD_HIDDEN;
const listeners = new Set<Listener>();
let native: { remove: () => void }[] | null = null;

const emit = (next: KeyboardFrame) => {
	current = next;
	for (const listener of [...listeners]) listener(next);
};

/**
 * The frame of a keyboard that is ALREADY up when the store (re)starts.
 *
 * WHY (PR #216 review m2). The store resets to hidden when its last reader
 * leaves, and the native events only describe CHANGES: a reader arriving while
 * the keyboard is up would read "hidden" until the keyboard next moved, so a
 * session composer mounting over an open keyboard never lifted and the screen
 * capped it against the full window. RN's `Keyboard.metrics()` is the frame the
 * last show reported, `undefined` while hidden; it carries no duration, so the
 * seed uses the default (nothing animates on a seed anyway).
 */
/**
 * The keyboard's frame as React Native's `Keyboard` module mirrors it: its
 * `isVisible()` / `metrics()` are the last `keyboardDidShow` coordinates
 * (`undefined` while hidden), i.e. an EVENT MIRROR that a `keyboardDidHide`
 * clears — not a live query of the OS keyboard. Used to SEED the store when
 * its first reader subscribes (a reader arriving over an open keyboard,
 * PR #216 review m2) and nowhere else. `KEYBOARD_HIDDEN` when the platform
 * cannot say.
 */
export const keyboardFrameLive = (): KeyboardFrame => {
	const metrics = Keyboard.isVisible?.() ? Keyboard.metrics?.() : undefined;
	if (!metrics) return KEYBOARD_HIDDEN;
	const frame = keyboardFrameFrom(
		KEYBOARD_HIDDEN,
		Dimensions.get("window").height,
		{
			duration: 0,
			endCoordinates: metrics,
		},
	);
	// RN caches didShow coordinates, not the current responder's geometry.
	// Off-screen iOS metrics must not seed a visible keyboard on remount.
	return Platform.OS === "ios" && frame.overlap === 0 ? KEYBOARD_HIDDEN : frame;
};

/** The iOS keyboard's event sequence since the last `keyboardDidHide`: whether
 *  a HIDE's `willChangeFrame` (overlap 0) was seen, and whether a VISIBLE will
 *  frame (overlap > 0) arrived after it. See `iosDidHideIsStale`. */
export type IosKeyboardSeq = { hideMarked: boolean; shownSinceHide: boolean };

export const IOS_KEYBOARD_SEQ_IDLE: IosKeyboardSeq = {
	hideMarked: false,
	shownSinceHide: false,
};

/** Fold one ACCEPTED iOS will frame (its computed overlap) into the sequence. */
export const iosKeyboardSeqAfterFrame = (
	seq: IosKeyboardSeq,
	overlap: number,
): IosKeyboardSeq => {
	if (overlap === 0) return { hideMarked: true, shownSinceHide: false };
	if (!seq.hideMarked || seq.shownSinceHide) return seq;
	return { hideMarked: true, shownSinceHide: true };
};

/**
 * Whether a `keyboardDidHide` arriving NOW belongs to an OLDER hide that a
 * newer show overtook (PR #597 review M1; review R3, PR #449).
 *
 * WHY THE STORE, NOT A KEYBOARD QUERY. RN delivers the keyboard notifications
 * on the JS thread per event name, so an old hide's `didHide` can land AFTER
 * the newer show's frames. Neither RN's `Keyboard.isVisible()`/`metrics()` nor
 * react-native-keyboard-controller's controller state can arbitrate: RN
 * mirrors those flags from `keyboardDidShow`/`keyboardDidHide`, so the very
 * `didHide` in question clears them. The store's own event sequence is the one
 * witness that survives: a hide's `willChangeFrame` reports overlap 0, and a
 * visible will frame that arrived after it and before this `didHide` can only
 * belong to a NEWER keyboard. That `didHide` is consumed and does NOT emit
 * `KEYBOARD_HIDDEN` — the keyboard on screen stays lifted.
 *
 * A `didHide` with no marker (its hide `willChangeFrame` was lost) or with no
 * newer visible frame is believed, as before; the sequence resets on every
 * `didHide`.
 */
export const iosDidHideIsStale = (seq: IosKeyboardSeq): boolean =>
	seq.hideMarked && seq.shownSinceHide;

/** The live sequence of the one native subscription (`subscribeKeyboardFrame`). */
let iosSeq: IosKeyboardSeq = IOS_KEYBOARD_SEQ_IDLE;

const handleIOSFrame = (event: KeyboardEvent, showing = false) => {
	if ("isEventFromThisApp" in event && !event.isEventFromThisApp) return;
	const height = Dimensions.get("window").height;
	const next = keyboardFrameFrom(current, height, event);
	if (!current.visible) {
		if (next.overlap === 0) return;
		// A resize of the old keyboard can cross the modal dismissal. The
		// begin frame distinguishes it from an opening; an explicit WillShow
		// also allows genuine openings from a partially visible position.
		if (
			!showing &&
			"startCoordinates" in event &&
			event.startCoordinates &&
			keyboardOverlap(height, event.startCoordinates.screenY) > 0
		)
			return;
	}
	iosSeq = iosKeyboardSeqAfterFrame(iosSeq, next.overlap);
	emit(next);
};

/** Subscribe to keyboard frames; the listener runs synchronously in the native
 *  event, which is what lets the composer start its lift in the same frame.
 *  A reader that must start from the keyboard's present state (the composer's
 *  lift) reads `keyboardFrameNow()` right after subscribing: the store is seeded
 *  here, before the first native event (`keyboardFrameLive`). */
export const subscribeKeyboardFrame = (listener: Listener): (() => void) => {
	listeners.add(listener);
	if (native === null && Platform.OS !== "web") {
		current = keyboardFrameLive();
		iosSeq = IOS_KEYBOARD_SEQ_IDLE;
		const hide = Keyboard.addListener("keyboardDidHide", () => {
			/* AN OLD HIDE'S didHide AFTER A NEWER SHOW'S FRAMES (PR #597 review
			 *  M1): consumed, not believed — the keyboard on screen stays. */
			if (Platform.OS === "ios" && iosDidHideIsStale(iosSeq)) {
				iosSeq = IOS_KEYBOARD_SEQ_IDLE;
				return;
			}
			iosSeq = IOS_KEYBOARD_SEQ_IDLE;
			emit(KEYBOARD_HIDDEN);
		});
		native =
			Platform.OS === "ios"
				? [
						hide,
						Keyboard.addListener("keyboardWillChangeFrame", handleIOSFrame),
						Keyboard.addListener("keyboardWillShow", (event) => {
							if (!current.visible) handleIOSFrame(event, true);
						}),
					]
				: [
						hide,
						Keyboard.addListener("keyboardDidShow", (event) =>
							emit(
								keyboardFrameFrom(
									current,
									Dimensions.get("window").height,
									event,
								),
							),
						),
					];
	}
	return () => {
		listeners.delete(listener);
		if (listeners.size > 0 || native === null) return;
		for (const sub of native) sub.remove();
		native = null;
		iosSeq = IOS_KEYBOARD_SEQ_IDLE;
		current = KEYBOARD_HIDDEN;
	};
};

export const keyboardFrameNow = (): KeyboardFrame => current;

/** The current keyboard frame, re-rendering on every change. */
export const useKeyboardFrame = (): KeyboardFrame =>
	useSyncExternalStore(
		subscribeKeyboardFrame,
		keyboardFrameNow,
		() => KEYBOARD_HIDDEN,
	);

/**
 * A derived SLICE of the keyboard frame: the caller re-renders only when the
 * selected value changes, not on every frame event.
 *
 * WHY (panel latency, 2026-12-23). An interactive dismissal fires
 * `keyboardWillChangeFrame` repeatedly while `visible` stays true and only the
 * overlap travels. A sheet that reads the FRAME (the asks sheet's footer fit)
 * used to re-render its whole 3k-line body on every one of those events; the
 * one value it wanted — a footer word bucket — moves at three thresholds. This
 * hook compares the SELECTED value: the subscription callback then sees an
 * unchanged snapshot, so React never schedules the render at all (useSync
 * ExternalStore's `checkIfSnapshotChanged`).
 *
 * `deps` are the selector's real inputs (window height, text scale, a menu
 * flag). When one changes the cache is dropped and the value is recomputed from
 * the present frame, so a fresh closure cannot be left reading a stale value.
 * `equals` is the comparison over the selected value; the default is Object.is.
 *
 * The snapshot cache is what makes getSnapshot referentially stable between
 * store events, which is what useSyncExternalStore requires.
 */
export function useKeyboardFrameValue<T>(
	select: (frame: KeyboardFrame) => T,
	deps: readonly unknown[],
	equals: (a: T, b: T) => boolean = Object.is,
): T {
	const cache = useRef<{ frame: KeyboardFrame; value: T } | null>(null);
	const lastDeps = useRef<readonly unknown[]>(deps);
	const latest = useRef(select);
	latest.current = select;
	const sameDeps =
		lastDeps.current.length === deps.length &&
		lastDeps.current.every((value, index) => Object.is(value, deps[index]));
	if (!sameDeps) {
		lastDeps.current = deps;
		cache.current = null;
	}
	const snapshot = () => {
		const frame = keyboardFrameNow();
		const held = cache.current;
		if (held !== null && held.frame === frame) return held.value;
		const selected = latest.current(frame);
		if (held !== null && equals(held.value, selected)) {
			// Keep the OLD reference: the store has not changed for this reader.
			cache.current = { frame, value: held.value };
			return held.value;
		}
		cache.current = { frame, value: selected };
		return selected;
	};
	return useSyncExternalStore(subscribeKeyboardFrame, snapshot, snapshot);
}
