import { useCallback, useEffect, useMemo, useState } from "react";

/**
 * Whether a segmented track can split into equal shares: the drawer's
 * Agents | Team Bridge bar (issue #324) and the shared `Segmented` control
 * (issue #427).
 *
 * Kept free of `react-native` so Node can pin the arithmetic: there is no
 * layout engine in the unit suite, so the component measures and this decides.
 */
export type SegmentMode = "equal" | "proportional";

/** Slack each segment keeps beyond its measured label (PR #333 QA Q1-1).
 *  react-native-web's `onLayout` reports `offsetWidth`, which rounds to the
 *  nearest pixel (measured: the selected "Team Bridge" is 79.11 px and
 *  reports 79), and native snaps layout to device pixels. Without slack a
 *  measured exact fit chose halves whose label box was 0.11 px too narrow,
 *  and "Team Bridge" wrapped at 322 px. 1 pt covers the ±0.5 px rounding. */
export const SEGMENT_FIT_MARGIN = 1;

/**
 * `"equal"` when every segment's natural width, plus `SEGMENT_FIT_MARGIN`,
 * fits in an equal share of the track (`n × (widest + margin) + gaps ≤
 * track`), otherwise `"proportional"`.
 *
 * `track` is the track's INNER width (inside its border and padding);
 * `segments` are each segment's natural width (label plus the segment's own
 * padding and border). Anything not yet measured — `null`, or a 0 from a box
 * that has not laid out — answers `"proportional"`, because that layout is
 * the one that is correct without a measurement: it can only ever under-use
 * the track, never squeeze a label.
 */
export const segmentMode = (
	track: number | null,
	segments: ReadonlyArray<number | null>,
	gap: number,
): SegmentMode => {
	if (track === null || !(track > 0) || segments.length === 0)
		return "proportional";
	let widest = 0;
	for (const width of segments) {
		if (width === null || !(width > 0)) return "proportional";
		widest = Math.max(widest, width);
	}
	const needed =
		segments.length * (widest + SEGMENT_FIT_MARGIN) +
		(segments.length - 1) * gap;
	return needed <= track ? "equal" : "proportional";
};

/** What a track draws around its segments, in pt. */
export type SegmentGeometry = {
	/** Between the track's measured box and its segments, per side (its
	 *  border plus its padding). */
	inset: number;
	/** Between two segments. */
	gap: number;
	/** What a segment adds around its label, both sides together. */
	chrome: number;
};

/** The one field of a `LayoutChangeEvent` this reads; structural so the
 *  module stays importable in Node. */
export type LayoutEvent = { nativeEvent: { layout: { width: number } } };

type Fit = {
	/** The track's inner width. */
	track: number | null;
	/** Each label's natural width, measured in the selected weight. */
	labels: ReadonlyArray<number | null>;
};

/**
 * The last fit a remembering track measured, and what it measured (`key`).
 *
 * WHY REMEMBER IT. The drawer is a `Modal` that mounts its header on every
 * open, and `onLayout` answers a frame after the first paint, so a bar that
 * only trusted its own measurement would paint the proportional split and then
 * jump to equal halves on every open. Seeding the next mount with the last
 * fit for the same bar (drawer or docked pane), labels and text size makes
 * that first frame already right; only the first open after launch (still
 * sliding in from off screen; Reduce Motion shortens the slide) pays the
 * correction. The bar is part of the key because the docked pane has no close
 * button and so a wider track (PR #333 review R1-2): a fit from one never
 * seeds the other. A seed from the same bar at a different window width is
 * corrected by the next `onLayout` like a rotation would be.
 */
let remembered: (Fit & { key: string }) | null = null;

/** Clears the remembered fit; for tests, which must each start unmeasured. */
export const forgetSegmentFit = (): void => {
	remembered = null;
};

const UNMEASURED: Fit = { track: null, labels: [] };

/**
 * Measures a track and its `count` labels and answers the layout to use.
 *
 * `enabled` false skips the decision (always proportional), for a layout that
 * wraps instead. `rememberAs` opts into seeding a new mount from the last fit
 * measured under the same key (the bar, the text scale and every label
 * string); without it every mount starts unmeasured, i.e. proportional.
 *
 * Returns one stable `onLabelLayout` handler per label, in order.
 */
export const useSegmentFit = ({
	enabled,
	count,
	geometry: { inset, gap, chrome },
	rememberAs,
}: {
	enabled: boolean;
	count: number;
	geometry: SegmentGeometry;
	rememberAs?: string;
}) => {
	const [fit, setFit] = useState<Fit>(() =>
		rememberAs !== undefined && remembered?.key === rememberAs
			? remembered
			: UNMEASURED,
	);
	/* Remembered after commit rather than inside the setters: a state updater
	 *  must stay pure (React may run it twice). Within one mount the labels are
	 *  never reset when the key changes: a locale whose labels are the same
	 *  width sends no new `onLayout`, and a reset would strand the track on the
	 *  fallback; a label that did change re-reports within a frame. */
	useEffect(() => {
		if (rememberAs !== undefined) remembered = { ...fit, key: rememberAs };
	}, [fit, rememberAs]);
	const onTrackLayout = useCallback(
		(event: LayoutEvent) => {
			const track = event.nativeEvent.layout.width - 2 * inset;
			setFit((current) =>
				current.track === track ? current : { ...current, track },
			);
		},
		[inset],
	);
	const onLabelLayout = useMemo(
		() =>
			Array.from({ length: count }, (_, index) => (event: LayoutEvent) => {
				const width = event.nativeEvent.layout.width;
				setFit((current) => {
					if (current.labels[index] === width) return current;
					const labels = Array.from(
						{ length: Math.max(count, current.labels.length) },
						(_, at) => current.labels[at] ?? null,
					);
					labels[index] = width;
					return { ...current, labels };
				});
			}),
		[count],
	);
	const mode: SegmentMode = enabled
		? segmentMode(
				fit.track,
				Array.from({ length: count }, (_, index) => {
					const width = fit.labels[index] ?? null;
					return width === null ? null : width + chrome;
				}),
				gap,
			)
		: "proportional";
	return { mode, onTrackLayout, onLabelLayout };
};
