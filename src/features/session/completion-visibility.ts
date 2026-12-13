/**
 * "Is the completion's END actually on screen?" — the one question the ack gate
 * asks. The marker immediately follows the answer, before any supplement.
 * It has zero height but spans the row; an unlaid-out or detached host can
 * return an empty rectangle. Neither that nor missing geometry proves a read.
 * Match the web's sample two points inside the end, not the first line of a
 * long answer and not the tail of the scrollable content.
 */
export function anchorBottomVisible(
	marker: { bottom: number; width: number } | null | undefined,
	viewport: { top: number; bottom: number; width: number } | null | undefined,
): boolean {
	if (!marker || !viewport || !(marker.width > 0 && viewport.width > 0))
		return false;
	const y = marker.bottom - 2;
	return y >= viewport.top && y < viewport.bottom;
}

/**
 * The `unseen` completion is complete: its answer has actually finished
 * rendering. Mirrors the web's `data-completion-complete="true"` half of the
 * anchor selector — acknowledging a row that is still growing would be
 * acknowledging a result the reader has not seen the end of.
 */
export function entryComplete(entry: {
	final: boolean;
	text_complete: boolean;
}): boolean {
	return entry.final && entry.text_complete === true;
}
