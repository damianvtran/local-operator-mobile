/**
 * How long a memorized transcript position stays restorable.
 *
 * WHY FIVE MINUTES (operator policy): a quick switch back to a conversation
 * within five minutes usually resumes the passage the reader was on. After
 * five minutes the conversation may have materially progressed, so landing on
 * an old offset drops the reader into stale context; opening at the tail shows
 * where the conversation is now. The clock runs from when the position was
 * last measured (`savedAt`), not from when it was first saved: a restore or
 * tail pin that moves the list legitimately restarts it because the reader is
 * at that place again.
 */
export const CONVERSATION_SCROLL_TTL_MS = 5 * 60 * 1000;

/**
 * Where the reader left one conversation: the offset they were at, whether
 * they were close enough to the end to call it the tail, and when that was
 * measured.
 *
 * WHY THE TAIL IS A FLAG AND NOT A NUMBER (review round 1 MINOR-1; QA round 1 Q2).
 * An absolute `contentOffset.y` means "this far down the CONTENT", and the list
 * the reader comes back to is not the list they left: the first paint merges the
 * relay's page with the live frame and holds both, so the merged list carries
 * rows theirs did not, and the remembered offset points at a different row —
 * thousands of points above the newest message (QA measured S2/S4/S5 at
 * 7 722 / 2 404 / 4 387 px off on the ordinary "go back into the conversation I
 * was reading" path). For a reader who was following the end, the end itself is
 * the exact answer and needs no number at all.
 *
 * The two ways of making the ELSEWHERE case survive the merge were both tried and
 * both measured worse than the plain offset here: a row anchor (the top row's id
 * plus how far above the edge it sat) double-counts the estimate for the rows
 * nobody has measured — QA's S2 Back scenario landed 2 209 px past the position
 * it saved — and a distance-from-the-end reserve lands +438 px off on the same
 * scenario, because the unmeasured mass above the reader is estimated at 44 pt
 * when they return and was measured when they left. That residual is the estimate
 * error MAJOR-1/Q1 names; it closes when the relay can state real heights (audit
 * C1), not with a better guess here. The offset is clamped to the content that
 * exists, so a list that shrank cannot leave the reader past its end.
 */
export interface ScrollPlace {
	/** The offset they were scrolled to, as the platform reported it. */
	offset: number;
	/** Within the follow band of the end: reopen at the tail, not at a position. */
	atTail: boolean;
	/** Wall-clock time (`Date.now()`) this position was measured. */
	savedAt: number;
}

/**
 * Return `entry` unchanged while it is younger than `CONVERSATION_SCROLL_TTL_MS`,
 * and `undefined` once it is missing, untimed, or expired.
 *
 * Pure and non-mutating: callers treat an expired entry exactly like a session
 * never visited (the next scroll overwrites the map entry). Strict `<` so
 * exactly five minutes elapsed is already expired, and the `Number.isFinite`
 * guard rejects `NaN`/`Infinity` timestamps regardless of `now`.
 */
export function freshScrollPlace(
	entry: ScrollPlace | undefined,
	now: number = Date.now(),
): ScrollPlace | undefined {
	return entry !== undefined &&
		Number.isFinite(entry.savedAt) &&
		now - entry.savedAt < CONVERSATION_SCROLL_TTL_MS
		? entry
		: undefined;
}

/**
 * Whether opening or switching to a conversation starts somewhere other than
 * the tail: only when the capture hook pinned an explicit anchor (`top` or
 * `away`, which always outranks a saved place) or `saved` is a FRESH entry that
 * was away from the tail. Pass `freshScrollPlace`'s result, never the raw map
 * lookup, so expired and absent entries both take the tail branch (`false`).
 */
export function shouldOpenElsewhere(
	scrollAnchor: "top" | "away" | null,
	saved: ScrollPlace | undefined,
): boolean {
	return scrollAnchor !== null || saved?.atTail === false;
}
