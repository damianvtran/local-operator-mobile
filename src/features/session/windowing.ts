import { REST_END_SLACK_PT } from "./reader-scroll-hold";

/**
 * The transcript's windowing policy, as arithmetic rather than as vibes.
 *
 * A live transcript is the one list in this app that can be hundreds of rows long
 * (the relay's own `long-transcript` scenario is 520), and every row can change
 * height as it streams. So the list has to be virtualised — and a virtualised list
 * has exactly one number that decides both its memory footprint and its smoothness:
 * how many rows are mounted at once.
 *
 * That number is derived here, as a pure function of the viewport, so it is a
 * pinned property rather than a hope. The reason it needs pinning at all is that
 * the failure is invisible in both directions: too few mounted rows and the reader
 * scrolls into blank space on a fast flick, too many and a 520-row transcript
 * mounts 520 row trees, each of which is re-rendered by the next streamed frame.
 *
 * `TARGET_MOUNTED_ROWS` is the ceiling, and the window is expressed in FLATLIST'S
 * OWN units (`windowSize` counts viewport heights, not rows) so the derived value
 * can be handed straight to the component. Mounting a whole screen plus a screen
 * either side is what keeps a flick ahead of the renderer without keeping the
 * conversation in memory.
 */

/** The estimate for one row. Rows vary — an expanded tool row is many times this —
 *  and the number that matters is the COUNT of mounted rows, which this only has
 *  to get the right order of magnitude for. Taken from the tool row's line box,
 *  which is the most common row in a long transcript. */
export const ESTIMATED_ROW_PT = 44;

/** Never mount more than this, whatever the viewport. */
export const TARGET_MOUNTED_ROWS = 60;

/** At least this many rows, so a short transcript is fully rendered and a tall
 *  viewport does not open on a half-empty screen. */
export const MIN_INITIAL_ROWS = 12;

/** FlatList's own bounds for `windowSize`, in viewport heights. Below 3 a flick
 *  outruns the renderer; above 11 the ceiling above is unreachable anyway. */
const MIN_WINDOW_SIZE = 3;
const MAX_WINDOW_SIZE = 11;

export interface WindowPolicy {
	initialNumToRender: number;
	maxToRenderPerBatch: number;
	windowSize: number;
	/** How many rows the policy expects to have mounted, for the test that pins
	 *  it and for a diagnostic line. */
	estimatedMountedRows: number;
}

/** How many rows fit on screen, from the viewport. At least one. */
export const estimateVisibleRows = (viewportPt: number): number =>
	Math.max(1, Math.ceil(viewportPt / ESTIMATED_ROW_PT));

/* ------------------------------------------------------------ layout facts --
 *
 * The three numbers the list needs to OPEN AT THE TAIL before its first paint:
 * where to start rendering, what offset each row is at, and where the end of
 * the content is. They are arithmetic over the height cache rather than props
 * to a component, because the failure they prevent — a first frame drawn from
 * the top of a 520-row conversation and then scrolled — is silent in a test and
 * obvious in a still.
 *
 * THE CACHE IS THE HONEST HALF. `FlatList` needs `getItemLayout` to place the
 * list anywhere other than the top, and that function must answer for rows that
 * have never laid out. The answer here is the row's own last measured height
 * when it has one, and `ESTIMATED_ROW_PT` when it does not. The estimate is
 * deliberately the SMALL side of the real distribution (a text row is taller
 * than a tool row's line box): an under-estimate leaves the reader short of the
 * content's end while the rows above them mount, which resolves as they scroll
 * and measure; the other direction is content the reader can scroll into and
 * find blank, which is the failure `windowing`'s own note rejects. Rows the
 * reader has actually seen are all measured, and a rendered row writes its
 * height into the cache on every layout, so the estimate only ever covers the
 * middle of a conversation nobody has looked at yet.
 */

/** One row's metrics, in the shape `getItemLayout` returns. */
export interface RowLayout {
	length: number;
	offset: number;
	index: number;
}

/** What one row occupies: its measured height, or the estimate. */
export const rowHeightPt = (
	id: string | undefined,
	heights: ReadonlyMap<string, number>,
): number =>
	(id === undefined ? undefined : heights.get(id)) ?? ESTIMATED_ROW_PT;

/**
 * The offset of every row, in one O(n) walk: `offsets[at]` is where row `at`
 * starts and `offsets[count]` is the content's estimated height.
 *
 * WHY A TABLE AND NOT `rowLayout` PER CALL. The list asks for a layout once per
 * row per batch, and `rowLayout` walks every row above the index, so answering a
 * batch with it is O(n²) in the plan's length — ~26 000 additions per batch at the
 * merge's ≤161 rows, and unbounded growth if a later page read lengthens the plan
 * (review round 1, NIT-2). The list memoises this table and invalidates it when a
 * row's height changes, so a batch costs one walk.
 *
 * The single arithmetic lives here: `rowLayout` is this table read at one index.
 */
export const rowOffsets = (
	count: number,
	itemIdAt: (at: number) => string | undefined,
	heights: ReadonlyMap<string, number>,
): number[] => {
	const offsets = [0];
	for (let at = 0; at < count; at += 1) {
		offsets.push((offsets[at] ?? 0) + rowHeightPt(itemIdAt(at), heights));
	}
	return offsets;
};

/**
 * The layout of one rendered row, from the top of the content.
 *
 * `itemIdAt` is the rendered item's id at an index (a `transcript-row-…` entry
 * id or a bar's `turn-bar-…`): the heights are cached by id, so the layout does
 * not shift when the plan re-emits the same rows differently.
 */
export const rowLayout = (
	index: number,
	itemIdAt: (at: number) => string | undefined,
	heights: ReadonlyMap<string, number>,
): RowLayout => {
	const offsets = rowOffsets(index + 1, itemIdAt, heights);
	return {
		length: (offsets[index + 1] ?? 0) - (offsets[index] ?? 0),
		offset: offsets[index] ?? 0,
		index,
	};
};

/**
 * The index the list must OPEN at so its first render mounts the tail rows.
 *
 * `FlatList` renders `initialNumToRender` rows from `initialScrollIndex` up, so
 * the index is the first of the last screenful rather than the very last row:
 * starting at the last row alone mounts one row and then expands, and the first
 * frame the reader sees is a nearly empty one. Clamped at 0 so a conversation
 * shorter than a screen still renders whole.
 */
export const tailStartIndex = (
	rowCount: number,
	initialNumToRender: number,
): number => Math.max(0, rowCount - Math.max(1, initialNumToRender));

/**
 * An offset past any real content, for pinning the list to its end.
 *
 * `scrollToEnd` on the list is computed from the SAME row metrics that are
 * estimated for rows nobody has measured, so on a long conversation it can stop
 * short of the true end (under-estimated rows) — the defect reads as the newest
 * row being just off screen. Every platform clamps a scroll past the content's
 * end, so asking for an impossible offset is exact on native and on the web and
 * needs no height to be right.
 *
 * A billion points, not `Number.MAX_SAFE_INTEGER`: Android's `ReactScrollView`
 * takes the destination as an `int`, reached through `PixelUtil.toPixelFromDIP`,
 * which multiplies by the display density and converts the double back to an int
 * (`ReactScrollViewCommandHelper.kt` → `scrollTo(int, int)`); the conversion
 * SATURATES, so a value that overflows the int is `Int.MAX_VALUE` — still a
 * clamp to the content's end, which is the whole requirement. The value is
 * therefore safe for the same reason an even larger one would be, and a billion
 * points is simply far more than any content reaches.
 */
export const TAIL_CLAMP_OFFSET_PT = 1_000_000_000;

/**
 * The window for a viewport and a transcript length.
 *
 * `viewportPt` should be the transcript list's own height, not the screen's: the
 * header, panels and composer all take their share first, and using the screen
 * height would over-estimate by roughly half on a phone with a pending card open.
 *
 * `windowSize` is `floor`, not `ceil`, so the ceiling holds from below: the mounted
 * count is roughly `visible × windowSize`, and rounding up on a 320 pt viewport
 * overshoots the budget by a whole screen. `MIN_WINDOW_SIZE` is still allowed to
 * exceed the budget on a large viewport (a 1112 pt tablet mounts ~78 by this rule),
 * and that is deliberate: a window smaller than three screens on a tall display is
 * the worse failure — the reader flicks into blank space — and mounting ~80 short
 * rows is not what makes a tablet slow.
 */
export const windowPolicy = (
	viewportPt: number,
	rowCount: number,
): WindowPolicy => {
	const visible = estimateVisibleRows(viewportPt);
	const windowSize = Math.min(
		MAX_WINDOW_SIZE,
		Math.max(MIN_WINDOW_SIZE, Math.floor(TARGET_MOUNTED_ROWS / visible)),
	);
	const initialNumToRender = Math.min(
		rowCount,
		Math.max(MIN_INITIAL_ROWS, visible),
	);
	const maxToRenderPerBatch = Math.max(4, Math.ceil(visible / 2));
	const estimatedMountedRows = Math.min(
		rowCount,
		Math.max(initialNumToRender, visible * windowSize),
	);
	return {
		initialNumToRender,
		maxToRenderPerBatch,
		windowSize,
		estimatedMountedRows,
	};
};

/**
 * A changed distance alone is not reader intent: estimated content settling, streaming,
 * and our own end clamp can all change it (D21). But geometry changing is not a blanket
 * exemption either (R4-1): a reader scrolling UP200 while a row grows1pt must leave
 * following. Content growth cannot explain any backwards clamp.
 *
 * A clamp can only reduce the offset when the scrollable end SHRANK. Its maximum
 * explainable movement is bounded by both the reduction in the end and the part of the
 * previous offset beyond the new end:
 *   oldEnd = max(0, oldContent - oldViewport)
 *   newEnd = max(0, content - viewport)
 *   allowance = min(max(0, oldEnd - newEnd), max(0, oldOffset - newEnd))
 * Any upward movement beyond that allowance (plus half a point of rounding) belongs to
 * the reader, even if a stream/layout change happened in the same scroll event. Returning
 * false also persists in scrollPlaces: later content/layout callbacks cannot pin them.
 * A real backwards clamp lands at the new end; our own pin advances or clamps there.
 * Neither is reader movement. No time-based ignore window or geometry-wide exemption.
 * Snapshots are from the PREVIOUS scroll event, not refs overwritten by onLayout.
 */
export const nextAtTail = (input: {
	wasAtTail: boolean;
	distanceToEnd: number;
	bandPt: number;
	offsetY: number;
	previousOffsetY: number;
	viewportPt: number;
	previousViewportPt: number;
	contentPt: number;
	previousContentPt: number;
}): boolean => {
	if (input.distanceToEnd < input.bandPt && !input.wasAtTail) {
		/* A reader who came to rest inside the band, short of the end, chose
		 *  that place (TestFlight 1157); a trailing scroll event at the same
		 *  offset used to re-acquire them, and the next re-measure pinned them.
		 *  Only the END re-acquires a reader who is away from it. #296 round 1 also
		 *  let a downward move into the band re-acquire, and QA (Q1-1) showed why that
		 *  is wrong on native: when a row ABOVE the first visible one changes height,
		 *  iOS maintainVisibleContentPosition moves the offset by the same amount and
		 *  forces a scroll event. The offset went down, the distance to the end did
		 *  not change, and the reader had not moved; re-acquiring there let the next
		 *  re-measure write the end (2410 -> 2442). Every real reader move on native
		 *  and web runs under the scroll hold (`reader-scroll-hold.ts`), whose rest
		 *  decides follow; what reaches this path without a hold is a screen reader,
		 *  focus, or the platform, and of those only arriving AT the end means "take
		 *  me back to following".
		 *  Same slack as the rest decision, so the two never drift (#296 R1-n1). */
		return input.distanceToEnd <= REST_END_SLACK_PT;
	}
	if (!input.wasAtTail) return false;
	// Even inside the band, a real upward scroll must release follow before
	// the next streamed resize. Ignore only an actual landing or a clamp.
	if (input.distanceToEnd <= REST_END_SLACK_PT) return true;
	const previousEnd = Math.max(
		0,
		input.previousContentPt - input.previousViewportPt,
	);
	const currentEnd = Math.max(0, input.contentPt - input.viewportPt);
	const clampAllowance = Math.min(
		Math.max(0, previousEnd - currentEnd),
		Math.max(0, input.previousOffsetY - currentEnd),
	);
	const upwardMovement = input.previousOffsetY - input.offsetY;
	return upwardMovement <= clampAllowance + 0.5;
};
