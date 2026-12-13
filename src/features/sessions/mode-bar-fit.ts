import {
	forgetSegmentFit,
	SEGMENT_FIT_MARGIN,
	type SegmentMode,
	segmentMode,
	useSegmentFit,
} from "@/ui/segment-fit";

/*
 * The drawer's Agents | Team Bridge track (issue #324). The fit rule and its
 * measuring hook moved to `@/ui/segment-fit` so the shared `Segmented`
 * control uses the same rule (issue #427); this module keeps the bar's
 * geometry and the names its callers and tests already import.
 */
export type ModeBarSegmentMode = SegmentMode;

/** The track's `p-1`: the inset between its measured box and its segments. */
export const MODE_TRACK_INSET = 4;
/** The track's `gap-1` between the two segments. */
export const MODE_SEGMENT_GAP = 4;
/** What a segment adds around its label: the content's `px-2` on both sides
 *  (16) and its 1 pt `border` on both sides (2). */
export const MODE_SEGMENT_CHROME = 18;
export const MODE_FIT_MARGIN = SEGMENT_FIT_MARGIN;

export const modeBarSegmentMode = segmentMode;
export const forgetModeBarFit = forgetSegmentFit;

const GEOMETRY = {
	inset: MODE_TRACK_INSET,
	gap: MODE_SEGMENT_GAP,
	chrome: MODE_SEGMENT_CHROME,
} as const;

/**
 * Measures the mode track and its two labels and answers the layout to use.
 *
 * `key` names what was measured (the bar, the text scale and both label
 * strings): a remembered fit seeds a new mount only when its key matches, and
 * any other mount starts unmeasured, i.e. proportional. `enabled` is
 * false at large text, where the track wraps instead and nothing is measured.
 */
export const useModeBarFit = (enabled: boolean, key?: string) => {
	const fit = useSegmentFit({
		enabled,
		count: 2,
		geometry: GEOMETRY,
		rememberAs: key,
	});
	return {
		mode: fit.mode,
		onTrackLayout: fit.onTrackLayout,
		onAgentsLabelLayout: fit.onLabelLayout[0],
		onBridgeLabelLayout: fit.onLabelLayout[1],
	};
};
