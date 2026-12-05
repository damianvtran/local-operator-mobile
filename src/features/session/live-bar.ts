/**
 * The turn's one live bar, as a host asks `TranscriptList` for it
 * (`liveBar`). The list decides WHETHER it shows (only when the plan it just drew
 * has no live carrier); the host decides whether this surface wants one at all.
 */
export type LiveBarSpec = {
	/** The thinking-gap's own label (the optimistic "Starting with …"); `null`
	 *  is the catalogued "Thinking". */
	label?: string | null;
	/** Seconds the current phase already ran, from the wire; seeds the clock. */
	elapsedS?: number;
	testID?: string;
	/** The reader's message is on screen and unanswered: the turn is underway for
	 *  them before the relay says so, so the bar shows from the send even while
	 *  the newest turn in `entries` is a settled earlier one. */
	unanswered?: boolean;
};

/**
 * Whether the SESSION SCREEN's transcript asks for the live bar, and with what
 * clock seed.
 *
 * Every layout that is not short landscape (`!compact`): a portrait phone, whose
 * working line is not pinned anywhere (#425 removed the second spinner beside the
 * turn bar), AND a tablet, whose working line sat in the inline region under the
 * transcript and so painted a second live indicator beside the shimmering turn bar
 * from the first reasoning frame (measured at 834x1194: two live indicators in 8 of
 * 9 samples). The bar in the transcript is the turn's one indicator there, so the
 * host drops the inline working line while this asks (`sessionWorkingRegion`)
 * rather than keeping both. Short landscape keeps the line in
 * its status sheet/strip (no transcript bar: the sheet is closed in the run, and
 * the strip is its only live signal). A pending ask or approval is the decision
 * card's moment, not a working one: no bar, and the working line stays as it was.
 * `startedS` only seeds the clock once at mount, so passing the per-frame wire
 * value is harmless.
 */
export const sessionLiveBar = (input: {
	/** Short landscape (`useCompactChrome`). */
	compact: boolean;
	streaming: boolean;
	decisionPending: boolean;
	startedS: number | null;
	testID: string;
}): LiveBarSpec | null =>
	!input.compact && input.streaming && !input.decisionPending
		? { elapsedS: input.startedS ?? 0, testID: input.testID }
		: null;

/**
 * The inline working region's node: the working line, unless the transcript's live
 * bar is asked for (`bar !== null`), in which case `null`. The one place the
 * route's "bar XOR line" rule lives, so a test drives the real decision and the
 * route cannot drift from it: both painted was the tablet duplicate. `null` is
 * filtered out of the region by the route, so no empty row or gap is left where the
 * line was. The compact status sheet reads the line itself, not this.
 */
export const sessionWorkingRegion = <T>(
	bar: LiveBarSpec | null,
	workingLine: T,
): T | null => (bar !== null ? null : workingLine);
