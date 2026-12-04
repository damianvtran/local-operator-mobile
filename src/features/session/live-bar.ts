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
 * Only a portrait phone (`tray && !compact`: `sessionStatusLayout`'s tray is
 * phone-or-short-landscape): its working line is not pinned anywhere (#425
 * removed the second spinner beside the turn bar), so the bar in the transcript
 * is the turn's one indicator. Short landscape keeps the line in its status
 * sheet and a tablet (no tray) in its inline region — a bar there would be the
 * second indicator. A pending ask or approval is the decision card's moment, not
 * a working one. `startedS` only seeds the clock once at mount, so passing the
 * per-frame wire value is harmless.
 */
export const sessionLiveBar = (input: {
	/** `sessionStatusLayout(...).tray`. */
	tray: boolean;
	compact: boolean;
	streaming: boolean;
	decisionPending: boolean;
	startedS: number | null;
	testID: string;
}): LiveBarSpec | null =>
	input.tray && !input.compact && input.streaming && !input.decisionPending
		? { elapsedS: input.startedS ?? 0, testID: input.testID }
		: null;
