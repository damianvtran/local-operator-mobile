/**
 * When the session composer shrinks to its one-row pill while the reader scrolls
 * the transcript, and when it grows back. Arithmetic and one tiny signal: nothing
 * here draws and nothing imports React or `react-native`, so every rule is
 * asserted in Node with a fake clock.
 *
 * WHY THIS EXISTS (operator, 2026-11-23). The dock rests as the 112 pt card, which
 * costs the transcript 56 pt more than the 56 pt pill. While the reader is moving
 * through the transcript they are not writing, so the composer yields that room
 * and returns the moment they stop or reach for it. Rest is the FULL CARD; a typed
 * draft still shrinks (the pill shows its first line, the text is never altered).
 *
 * THE NUMBERS ARE DESIGN VALUES, NOT MEASURED. Source: the composer-compaction
 * design spec of 2026-11-23 (§4.1, §4.5) and its tuned prototype. No device trace
 * of this app's scrolling exists yet, so there is no distribution here to cap
 * against — tune them from TestFlight, not from these comments (AGENTS.md,
 * "Measure before you cap").
 *
 * WHICH SCROLLS COUNT. Only the READER'S gesture can shrink the dock: a drag the
 * finger holds (`beginDrag` … `endDrag`), or the release of a fast one. The list
 * also moves itself — the tail pin on every streaming growth, a history load, a
 * find reveal, `snapToTail` — and the platforms deliver `onScroll` for those like
 * any other offset. They arrive here as `noteOffset` outside a drag and are
 * recorded as a distance only: they can never shrink the dock. Momentum alone
 * never flips either; only its drag (distance or release velocity) does. This is
 * the same split `transcript-presence.ts` makes for the checkpoint rail.
 *
 * WHY A SUBSCRIPTION AND NOT STATE. The list reports at scroll rate; the Composer
 * lives in the session screen beside the whole transcript. A React state flip per
 * scroll event would re-render all of it. The screen owns this object, the list
 * reports into it, the Composer subscribes, and the only thing that ever reaches
 * React is the boolean flip.
 *
 * GROWING IS THE READER'S TAP, NEVER THE SCROLL (operator, 2026-12-18: "we could
 * just have it expand only when the user taps on the bar to input"; this reverses
 * the 2026-11-23 rule that grew the pill back on settling at the tail, which moved
 * the mic out from under a finger that was about to press it). A pill becomes the
 * card only through a pin (`setPinned`: focus, keyboard, a draft, an attachment, an
 * error), `grow()` (a send) or `setEnabled(false)`. Reaching the tail, or
 * jump-to-latest, changes nothing.
 *
 * NOTHING TO SCROLL, NOTHING TO SHRINK. A transcript that fits its viewport has no
 * distance to travel, so a bounce or a fling on it never shrinks the dock (QA Q1).
 * A fling toward the tail from inside the band goes nowhere and is ignored; one
 * away from it carries the reader off and shrinks (QA Q3).
 *
 * KNOWN LIMIT — ON WEB THE DOCK NEVER SHRINKS FROM SCROLLING. react-native-web
 * emits only `onScroll` (no drag or momentum events: see `transcript-presence.ts`),
 * so every web offset reads as one the app made. Accepted: the compaction is a
 * touch behaviour. `initialShrunk` is the test seam that lets a web frame render
 * the shrunk state. It works on web because the screen-reader gate is OFF there
 * (`screenReaderSignalUsable`): react-native-web reports a screen reader as always
 * running, which would otherwise disable the compaction, and the seam with it.
 */

/** A reader's drag that nets this far from where it began, either direction,
 *  shrinks the dock. Above a few points so a tap's wobble never does; below a
 *  line of text so the room is given back as soon as the reader is clearly
 *  travelling. */
export const SHRINK_DISTANCE_PT = 24;
/** A release at or above this speed shrinks the dock even if the drag was short:
 *  the reader flicked, and the glide will carry them well past `SHRINK_DISTANCE_PT`.
 *  The same 1000 pt/s the checkpoint rail uses for "fast" (`RAIL_FAST_PT_PER_MS`). */
export const FLING_PT_PER_S = 1000;
/** Within this distance of the end of the transcript the reader is "at the tail".
 *  Deliberately under `SHRINK_DISTANCE_PT` so one drag cannot satisfy shrink and
 *  grow-back at once and flicker at the boundary. */
export const TAIL_BAND_PT = 16;
/** The largest single step AWAY from the tail that is still jitter, in points. A
 *  finger that has stopped (or lifts) still reports a sub-point wobble, and one
 *  such step used to zero the run, so a fling TOWARD the tail shrank the dock and
 *  nothing grew it back (review R4-2 / QA Q1). A step at or under this costs the
 *  run only what it moved back; a larger one, or one that comes with the dock's own resize, ends the run.
 *  A DESIGN VALUE like the rest, not a measurement: it sits under
 *  `TOWARD_TAIL_MIN_PT`, so one wobble cannot undo a run that counted. Tune it on
 *  TestFlight. */
export const TOWARD_RESET_PT = 2;
/** The least time between two scroll-driven flips. A tap, a send, a jump or a pin
 *  is the reader's intent and is not held. */
export const HOLD_MS = 300;

export type ComposerCompaction = {
	/** The reader's finger went down on the list at this offset. */
	beginDrag(offsetY: number): void;
	/** The list scrolled to `offsetY`, `distanceToTail` points short of its end
	 *  (negative past it), its viewport `viewportHeight` tall. Shrinks only while a
	 *  drag holds the list. The viewport is how the tail test stays independent of
	 *  the dock's own height change (see `atTail`); absent, it reads as unchanged. */
	noteOffset(
		offsetY: number,
		distanceToTail: number,
		viewportHeight?: number,
	): void;
	/** The finger lifted. `velocityPtPerS` is the release velocity (the list
	 *  reports pt/ms; multiply by 1000). Only its magnitude is read: its sign is
	 *  platform-dependent (offset rate on iOS, finger rate on Android). */
	endDrag(velocityPtPerS: number): void;
	/** The list's glide after a release began or ended. */
	setCoasting(coasting: boolean): void;
	/** Something is on the card that must stay visible (attachment, dictation,
	 *  error, `$` tray, `/` sheet, focus/keyboard). While pinned the dock never
	 *  shrinks, and a pin appearing grows it back at once. */
	setPinned(pinned: boolean): void;
	/** Off for a screen reader, a tablet or split layout, or short landscape: the
	 *  dock stays whatever the Composer already makes it, and the signal rests at
	 *  "not shrunk". */
	setEnabled(enabled: boolean): void;
	/** The reader asked for the card: a send, jump-to-latest, a tap on the pill.
	 *  Beats the hold, and the next scroll-driven flip is not held either. */
	grow(): void;
	subscribe(listener: (shrunk: boolean) => void): () => void;
	readShrunk(): boolean;
	dispose(): void;
};

export type ComposerCompactionOptions = {
	/** The clock the hold is measured against; injectable for tests. Timers are
	 *  the platform's `setTimeout`, which vitest's fake timers drive together
	 *  with `Date.now`. */
	now?: () => number;
	/** Start shrunk. The test seam for rendering frames of the shrunk state,
	 *  chiefly on web where no reader gesture can reach it. */
	initialShrunk?: boolean;
};

/** A distance to the tail that has not been reported yet reads as "far". */
const FAR_PT = Number.POSITIVE_INFINITY;

/** An offset with the elastic overscroll taken off: past the top reads as the top
 *  and past the end as the end. Bounce at the tail would otherwise net 24 pt on a
 *  reader who never left it, and shrink a dock the reader never left. */
const withoutOverscroll = (offsetY: number, distanceToTail: number): number =>
	Math.max(0, offsetY) +
	Math.min(0, Number.isFinite(distanceToTail) ? distanceToTail : 0);

export function createComposerCompaction(
	options: ComposerCompactionOptions = {},
): ComposerCompaction {
	const now = options.now ?? Date.now;
	let shrunk = options.initialShrunk === true;
	let enabled = true;
	let pinned = false;
	let dragging = false;
	/* Where the current drag began, overscroll removed. */
	let dragStart: number | null = null;
	let distance = FAR_PT;
	/* The list's viewport, only to tell the dock's own resize (which the list
	 *  answers with a clamped offset) from the finger, so a clamp never reads as a
	 *  run toward the tail. */
	let viewport: number | null = null;
	/* THE READER'S LAST RUN TOWARD THE TAIL. `towardRun` is how far the finger's current run has carried the RAW offset
	 *  toward the tail since the last reversal (a step away over `TOWARD_RESET_PT`) or
	 *  touch; it is judged on the raw
	 *  offset, so the dock's own resize cannot feed it, and it only counts inside
	 *  a drag, so the tail pin cannot either. A fling that ends toward the tail
	 *  goes nowhere and must not shrink the dock (`endDrag`). */
	let lastRawOffset: number | null = null;
	let towardRun = 0;
	/* Whether the list has anything to scroll: content taller than its viewport.
	 *  Unknown until the first offset, and then it reads as scrollable. */
	let scrollable = true;
	/* `-Infinity`: nothing held until the first flip. */
	let lastFlipAt = Number.NEGATIVE_INFINITY;
	const listeners = new Set<(shrunk: boolean) => void>();

	const emit = (): void => {
		for (const listener of listeners) listener(shrunk);
	};
	const set = (next: boolean, held: boolean): void => {
		if (shrunk === next) return;
		/* A scroll-driven flip waits out the hold; the reader's own intent does not. */
		if (held && now() - lastFlipAt < HOLD_MS) return;
		shrunk = next;
		/* Intent also resets the hold, so the next scroll-driven flip is free. */
		lastFlipAt = held ? now() : Number.NEGATIVE_INFINITY;
		emit();
	};
	const requestShrink = (): void => {
		if (!enabled || pinned) return;
		set(true, true);
	};
	return {
		beginDrag(offsetY) {
			dragging = true;
			dragStart = withoutOverscroll(offsetY, distance);
			lastRawOffset = offsetY;
			towardRun = 0;
		},
		noteOffset(offsetY, distanceToTail, viewportHeight) {
			distance = distanceToTail;
			/* offset + distance is content − viewport, whatever the overscroll: the
			 *  scrollable range, negative when everything already fits. A bounce on
			 *  a short transcript has nowhere to go, so it must not shrink the dock. */
			scrollable = offsetY + distanceToTail > 0;
			/* An offset report that carries a NEW viewport is the dock's own resize
			 *  talking (the list clamps its offset to the new end), not the finger. */
			const resized =
				viewportHeight !== undefined &&
				viewport !== null &&
				viewportHeight !== viewport;
			if (viewportHeight !== undefined) viewport = viewportHeight;
			if (dragging && dragStart !== null) {
				const net = Math.abs(
					withoutOverscroll(offsetY, distanceToTail) - dragStart,
				);
				/* The run is brought up to date BEFORE the shrink: a listener that
				 *  resizes the list at once can re-enter with the clamped offset, and
				 *  it must find this event's offset already recorded, or the clamp
				 *  would read as a run toward the tail. */
				const step = offsetY - (lastRawOffset ?? offsetY);
				if (step > 0) towardRun += step;
				else if (step < 0)
					towardRun =
						resized || -step > TOWARD_RESET_PT
							? 0
							: Math.max(0, towardRun + step);
				lastRawOffset = offsetY;
				if (net >= SHRINK_DISTANCE_PT && scrollable) requestShrink();
			}
			lastRawOffset = offsetY;
		},
		endDrag(velocityPtPerS) {
			dragging = false;
			dragStart = null;
			/* A fling TOWARD the tail from inside the band goes nowhere: shrinking
			 *  there goes nowhere. A fling AWAY from
			 *  it that starts inside the band carries the reader off (QA Q3), so
			 *  only a toward-tail drag is exempt. "Toward" comes from the finger's own
			 *  offset motion (`towardRun`), never from the velocity's sign: iOS
			 *  reports the offset's rate (positive toward the end) but Android
			 *  reports the finger's (positive = offset falling), so the sign means
			 *  opposite things there. Only the magnitude is read from the velocity. */
			const towardTail = towardRun > 0 && distance <= TAIL_BAND_PT;
			if (
				Math.abs(velocityPtPerS) >= FLING_PT_PER_S &&
				scrollable &&
				!towardTail
			)
				requestShrink();
		},
		setCoasting() {
			/* Kept for the list's wiring: nothing waits on a glide now that the
			 *  scroll never grows the dock. */
		},
		setPinned(next) {
			pinned = next;
			if (pinned) set(false, false);
		},
		setEnabled(next) {
			enabled = next;
			if (!enabled) {
				dragging = false;
				dragStart = null;
				set(false, false);
			}
		},
		grow() {
			set(false, false);
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		readShrunk() {
			return shrunk;
		},
		dispose() {
			listeners.clear();
		},
	};
}
