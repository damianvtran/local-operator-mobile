/**
 * Pure geometry, domain, off-scale threshold protection, anti-collision, and
 * formatting math for Phase 2 Team Bridge visuals (`timeseries`, `threshold`,
 * `bar`, `metrics`).
 *
 * Kept free of React Native imports so every invariant is unit-testable in Node
 * and shares `niceTicks`, `labelWidth`, `layoutXLabels`, and `tooltipPlacement`
 * with `inline-chart-model.ts`.
 */

import {
	formatExact,
	labelWidth,
	niceTicks,
	type Ticks,
} from "@/features/session/inline-chart-model";
import type {
	TeamBridgeVisualBar,
	TeamBridgeVisualThreshold,
	TeamBridgeVisualThresholdRule,
	TeamBridgeVisualTimeseries,
} from "@/team-bridge/contract";

const TIGHT_UNITS = new Set([
	"%",
	"ms",
	"s",
	"m",
	"h",
	"d",
	"‰",
	"°",
	"°C",
	"°F",
]);

export type OffScaleThreshold = {
	rule: TeamBridgeVisualThresholdRule;
	direction: "up" | "down";
};

export type ThresholdTagBox = {
	rule: TeamBridgeVisualThresholdRule;
	text: string;
	side: "left" | "right";
	y: number;
	width: number;
};

export type UnderTrackLabelBox = {
	key: string;
	text: string;
	level: TeamBridgeVisualThresholdRule["level"];
	left: number;
	width: number;
};

/**
 * Mobile timeseries plot height (§5.2): `clamp(144, round(W * 0.48), 164)`,
 * secondary visual capped at `132px`.
 */
export function timeseriesPlotHeight(width: number, compact = false): number {
	const base = Math.max(144, Math.min(164, Math.round(width * 0.48)));
	return compact ? Math.min(base, 132) : base;
}

function thresholdDirection(
	operator: TeamBridgeVisualThresholdRule["operator"],
): "high" | "low" | null {
	if (operator === "<" || operator === "<=") return "low";
	if (operator === ">" || operator === ">=") return "high";
	return null;
}

/**
 * Defensive threshold sanitization (§2.2): drop non-finite rules and drop
 * contradictory warning/critical pairs (inverted values OR opposite upper/lower
 * operators) so inverted wash bands can never render.
 */
export function sanitizeVisualThresholds(
	thresholds: readonly TeamBridgeVisualThresholdRule[] | undefined,
): TeamBridgeVisualThresholdRule[] {
	if (!thresholds?.length) return [];
	const finite = thresholds.filter((rule) => Number.isFinite(rule.value));
	const warn = finite.find((rule) => rule.level === "warning");
	const crit = finite.find((rule) => rule.level === "critical");
	if (warn && crit) {
		const warnDir = thresholdDirection(warn.operator);
		const critDir = thresholdDirection(crit.operator);
		const oppositeDirs =
			warnDir !== null && critDir !== null && warnDir !== critDir;
		const effectiveDir = critDir ?? warnDir ?? "high";
		const valid =
			!oppositeDirs &&
			(effectiveDir === "low"
				? warn.value > crit.value
				: warn.value < crit.value);
		if (!valid) {
			return finite.filter(
				(rule) => rule.level !== "warning" && rule.level !== "critical",
			);
		}
	}
	return finite;
}

/** Format a number concisely for labels/ticks (`compact` >= 10,000 -> `250K`). */
export function formatVisualNumber(
	value: number,
	locale: string,
	options: { compact?: boolean; exact?: boolean } = {},
): string {
	if (options.exact) return formatExact(value, locale);
	if (options.compact && Math.abs(value) >= 10_000) {
		return new Intl.NumberFormat(locale, {
			notation: "compact",
			maximumFractionDigits: 1,
		}).format(value);
	}
	return new Intl.NumberFormat(locale, {
		maximumFractionDigits: Math.abs(value) >= 100 ? 1 : 3,
	}).format(value);
}

/** Format a numeric value with its canonical unit (omits `"count"` suffix). */
export function formatVisualValue(
	value: number,
	unit: string | undefined,
	locale: string,
	options: { compact?: boolean; exact?: boolean } = {},
): string {
	const num = formatVisualNumber(value, locale, options);
	if (!unit || unit === "count") return num;
	return TIGHT_UNITS.has(unit) ? `${num}${unit}` : `${num} ${unit}`;
}

/** Format a threshold operator + value token (e.g. `>8s`, `>250K`, `<=5%`). */
export function formatThresholdExpression(
	rule: TeamBridgeVisualThresholdRule,
	unit: string | undefined,
	locale: string,
	options: { compact?: boolean; includeOperator?: boolean } = {},
): string {
	const val = formatVisualValue(rule.value, unit, locale, {
		compact: options.compact ?? true,
	});
	if (options.includeOperator === false || !rule.operator) return val;
	return `${rule.operator}${val}`;
}

/** Format RFC3339 timestamps into concise locale-aware X-axis labels. */
export function formatAxisTimestamps(
	timestamps: readonly string[],
	locale: string,
): string[] {
	const parsed = timestamps.map((raw) => Date.parse(raw));
	const finite = parsed.filter((ms) => Number.isFinite(ms));
	if (finite.length === 0) return [...timestamps];
	const spanMs = Math.max(...finite) - Math.min(...finite);
	const formatter =
		spanMs >= 86_400_000
			? new Intl.DateTimeFormat(locale, {
					month: "short",
					day: "numeric",
					hour: "2-digit",
					minute: "2-digit",
					hour12: false,
				})
			: spanMs < 120_000
				? new Intl.DateTimeFormat(locale, {
						hour: "2-digit",
						minute: "2-digit",
						second: "2-digit",
						hour12: false,
					})
				: new Intl.DateTimeFormat(locale, {
						hour: "2-digit",
						minute: "2-digit",
						hour12: false,
					});
	return timestamps.map((raw, index) => {
		const ms = parsed[index];
		return ms !== undefined && Number.isFinite(ms)
			? formatter.format(new Date(ms))
			: raw;
	});
}

/** Evaluate whether `value` breaches `rule`. */
export function isThresholdBreached(
	value: number,
	rule: TeamBridgeVisualThresholdRule,
): boolean {
	const op = rule.operator ?? ">";
	switch (op) {
		case ">":
			return value > rule.value;
		case ">=":
			return value >= rule.value;
		case "<":
			return value < rule.value;
		case "<=":
			return value <= rule.value;
		case "==":
			return value === rule.value;
		case "!=":
			return value !== rule.value;
	}
}

/** Evaluate the highest breached level for a scalar/bar value. */
export function breachedLevelForValue(
	value: number,
	thresholds: readonly TeamBridgeVisualThresholdRule[],
): "critical" | "warning" | null {
	const crit = thresholds.find((rule) => rule.level === "critical");
	if (crit && isThresholdBreached(value, crit)) return "critical";
	const warn = thresholds.find((rule) => rule.level === "warning");
	if (warn && isThresholdBreached(value, warn)) return "warning";
	return null;
}

/**
 * Partition thresholds into in-scale vs off-scale (`> 3x` active data span, §5.2)
 * and compute nice Y-axis ticks for a `timeseries` visual so high/low thresholds
 * never crush the plotted curve.
 */
export function planTimeseriesDomain(visual: TeamBridgeVisualTimeseries): {
	ticks: Ticks;
	lo: number;
	hi: number;
	yNorm: (value: number) => number;
	inScale: TeamBridgeVisualThresholdRule[];
	offScale: OffScaleThreshold[];
} {
	const dataPoints: number[] = [];
	for (const series of visual.series) {
		for (const value of series.values) {
			if (value !== null && Number.isFinite(value)) dataPoints.push(value);
		}
	}
	if (
		visual.current_value !== undefined &&
		Number.isFinite(visual.current_value)
	) {
		dataPoints.push(visual.current_value);
	}
	const dataMin = dataPoints.length > 0 ? Math.min(...dataPoints) : 0;
	const dataMax = dataPoints.length > 0 ? Math.max(...dataPoints) : 1;
	const activeSpan = Math.max(
		dataMax - dataMin,
		Math.abs(dataMax) * 0.1,
		Math.abs(dataMin) * 0.1,
		1,
	);

	const thresholds = sanitizeVisualThresholds(visual.thresholds);
	const inScale: TeamBridgeVisualThresholdRule[] = [];
	const offScale: OffScaleThreshold[] = [];

	const hasExplicitBounds =
		visual.min !== undefined &&
		visual.max !== undefined &&
		visual.min < visual.max;

	for (const rule of thresholds) {
		if (hasExplicitBounds) {
			const min = visual.min as number;
			const max = visual.max as number;
			if (rule.value < min || rule.value > max) {
				offScale.push({
					rule,
					direction: rule.value > max ? "up" : "down",
				});
			} else {
				inScale.push(rule);
			}
			continue;
		}
		const dist =
			rule.value > dataMax
				? rule.value - dataMax
				: rule.value < dataMin
					? dataMin - rule.value
					: 0;
		if (dist > activeSpan * 3) {
			offScale.push({
				rule,
				direction: rule.value > dataMax ? "up" : "down",
			});
		} else {
			inScale.push(rule);
		}
	}

	const domainVals = [...dataPoints, ...inScale.map((rule) => rule.value)];
	const unboundedMin = domainVals.length > 0 ? Math.min(...domainVals) : 0;
	const unboundedMax = domainVals.length > 0 ? Math.max(...domainVals) : 1;
	// Guard single explicit min/max against data range so lo < hi holds
	// unconditionally even when only one bound is supplied.
	const rawMin =
		visual.min !== undefined
			? Math.min(visual.min, unboundedMin)
			: unboundedMin;
	const rawMax =
		visual.max !== undefined
			? Math.max(visual.max, unboundedMax)
			: unboundedMax;

	// Include zero when close (within 1/3 of span), matching inline-chart-model.
	const span = Math.max(0, rawMax - rawMin);
	const minWithZero =
		visual.min === undefined && rawMin > 0 && rawMin <= span / 3 ? 0 : rawMin;
	const maxWithZero =
		visual.max === undefined && rawMax < 0 && -rawMax <= span / 3 ? 0 : rawMax;

	let tickMin = minWithZero;
	let tickMax = maxWithZero;
	if (tickMin === tickMax) {
		const pad = tickMin === 0 ? 1 : Math.abs(tickMin) * 0.1;
		if (visual.min !== undefined && tickMin <= visual.min) {
			tickMax = tickMin + pad;
		} else if (visual.max !== undefined && tickMax >= visual.max) {
			tickMin = tickMax - pad;
		}
	}

	const ticks = niceTicks(tickMin, tickMax, 4);
	const lo = Math.min(ticks.lo, rawMin);
	let hi = Math.max(ticks.hi, rawMax);
	if (!(lo < hi)) hi = lo + 1;
	const range = hi - lo;
	const yNorm = (value: number) =>
		Math.max(0, Math.min(1, (value - lo) / range));
	return { ticks, lo, hi, yNorm, inScale, offScale };
}

/**
 * Plan the horizontal scale for a `threshold` Case B1 bullet gauge
 * (`current_value !== undefined`) with `> 3x` off-scale protection.
 */
export function planThresholdGaugeDomain(visual: TeamBridgeVisualThreshold): {
	lo: number;
	hi: number;
	xNorm: (value: number) => number;
	inScale: TeamBridgeVisualThresholdRule[];
	offScale: OffScaleThreshold[];
} {
	const current = visual.current_value ?? 0;
	const thresholds = sanitizeVisualThresholds(visual.thresholds);
	const inScale: TeamBridgeVisualThresholdRule[] = [];
	const offScale: OffScaleThreshold[] = [];

	const hasExplicitBounds =
		visual.min !== undefined &&
		visual.max !== undefined &&
		visual.min < visual.max;

	const nearest = thresholds.reduce<TeamBridgeVisualThresholdRule | undefined>(
		(best, rule) => {
			if (!best) return rule;
			return Math.abs(rule.value - current) < Math.abs(best.value - current)
				? rule
				: best;
		},
		undefined,
	);
	const anchorMin =
		visual.min !== undefined
			? visual.min
			: Math.min(
					current >= 0 ? 0 : current,
					current,
					nearest?.value ?? current,
				);
	const anchorMax =
		visual.max !== undefined
			? visual.max
			: Math.max(current, nearest?.value ?? current);
	const activeSpan = Math.max(
		anchorMax - anchorMin,
		Math.abs(current) * 0.25,
		1,
	);

	for (const rule of thresholds) {
		if (hasExplicitBounds) {
			const min = visual.min as number;
			const max = visual.max as number;
			if (rule.value < min || rule.value > max) {
				offScale.push({
					rule,
					direction: rule.value > max ? "up" : "down",
				});
			} else {
				inScale.push(rule);
			}
			continue;
		}
		const dist =
			rule.value > anchorMax
				? rule.value - anchorMax
				: rule.value < anchorMin
					? anchorMin - rule.value
					: 0;
		if (dist > activeSpan * 3) {
			offScale.push({
				rule,
				direction: rule.value > anchorMax ? "up" : "down",
			});
		} else {
			inScale.push(rule);
		}
	}

	const vals = [current, ...inScale.map((rule) => rule.value)];
	const rawMin = Math.min(...vals);
	const rawMax = Math.max(...vals);
	const lo =
		visual.min !== undefined
			? Math.min(visual.min, rawMin)
			: rawMin >= 0
				? 0
				: rawMin - Math.max(Math.abs(rawMin) * 0.1, 1);
	const boundedMax =
		visual.max !== undefined ? Math.max(visual.max, rawMax) : rawMax;
	const headroom =
		visual.max !== undefined
			? 0
			: Math.max((boundedMax - lo) * 0.15, Math.abs(boundedMax) * 0.1, 1);
	let hi = visual.max !== undefined ? boundedMax : boundedMax + headroom;
	if (!(lo < hi)) hi = lo + 1;
	const range = hi - lo;
	const xNorm = (value: number) =>
		Math.max(0, Math.min(1, (value - lo) / range));
	return { lo, hi, xNorm, inScale, offScale };
}

/**
 * Plan the horizontal scale for a `bar` chart (Mode C-Stacked) with `> 3x`
 * off-scale threshold protection and explicit min/max off-scale partitioning.
 */
export function planBarDomain(visual: TeamBridgeVisualBar): {
	lo: number;
	hi: number;
	xNorm: (value: number) => number;
	inScale: TeamBridgeVisualThresholdRule[];
	offScale: OffScaleThreshold[];
} {
	const visible = visual.items.slice(0, 6);
	const vals = visible.map((item) => item.value);
	const dataMin = vals.length > 0 ? Math.min(0, ...vals) : 0;
	const dataMax = vals.length > 0 ? Math.max(0, ...vals) : 1;
	const activeSpan = Math.max(dataMax - dataMin, Math.abs(dataMax) * 0.1, 1);

	const thresholds = sanitizeVisualThresholds(visual.thresholds);
	const inScale: TeamBridgeVisualThresholdRule[] = [];
	const offScale: OffScaleThreshold[] = [];

	const hasExplicitBounds =
		visual.min !== undefined &&
		visual.max !== undefined &&
		visual.min < visual.max;

	for (const rule of thresholds) {
		if (hasExplicitBounds) {
			const min = visual.min as number;
			const max = visual.max as number;
			if (rule.value < min || rule.value > max) {
				offScale.push({
					rule,
					direction: rule.value > max ? "up" : "down",
				});
			} else {
				inScale.push(rule);
			}
			continue;
		}
		const dist =
			rule.value > dataMax
				? rule.value - dataMax
				: rule.value < dataMin
					? dataMin - rule.value
					: 0;
		if (dist > activeSpan * 3) {
			offScale.push({
				rule,
				direction: rule.value > dataMax ? "up" : "down",
			});
		} else {
			inScale.push(rule);
		}
	}

	const allVals = [...vals, ...inScale.map((rule) => rule.value)];
	const lo =
		visual.min !== undefined
			? Math.min(visual.min, ...allVals)
			: Math.min(0, ...allVals);
	let hi =
		visual.max !== undefined
			? Math.max(visual.max, ...allVals)
			: Math.max(0, ...allVals);
	if (!(lo < hi)) hi = lo + 1;
	const range = hi - lo;
	const xNorm = (value: number) =>
		Math.max(0, Math.min(1, (value - lo) / range));
	return { lo, hi, xNorm, inScale, offScale };
}

/**
 * Anti-collision planner for timeseries threshold tags (§5.2 #1):
 * - Promotes to top flex-wrap Threshold Key Row whenever `largeText` (AX3),
 *   any threshold is off-scale, `> 2` thresholds exist, or horizontal collision
 *   would occur.
 * - Otherwise places `surface`-backed pill tags inside the plot, shifting `Warn`
 *   to the left edge when `|yCrit - yWarn| < 18 * fontScale`.
 */
export function planInPlotThresholdTags(input: {
	thresholds: readonly TeamBridgeVisualThresholdRule[];
	yOf: (value: number) => number;
	plotWidth: number;
	y0: number;
	y1: number;
	fontScale: number;
	largeText: boolean;
	hasOffScale: boolean;
	formatTag: (rule: TeamBridgeVisualThresholdRule) => string;
}): { mode: "inPlot" | "keyRow"; tags: ThresholdTagBox[] } {
	const {
		thresholds,
		yOf,
		plotWidth,
		y0,
		y1,
		fontScale,
		largeText,
		hasOffScale,
		formatTag,
	} = input;
	if (thresholds.length === 0) {
		return { mode: "inPlot", tags: [] };
	}
	if (largeText || hasOffScale || thresholds.length > 2 || plotWidth < 120) {
		return { mode: "keyRow", tags: [] };
	}

	const pillPad = 10;
	const rawTags = thresholds.map((rule) => {
		const text = formatTag(rule);
		const width = labelWidth(text, fontScale) + pillPad;
		const y = Math.max(y0 + 10, Math.min(y1 - 10, yOf(rule.value)));
		return { rule, text, width, y, side: "right" as "left" | "right" };
	});

	if (rawTags.some((tag) => tag.width > plotWidth * 0.58)) {
		return { mode: "keyRow", tags: [] };
	}

	if (rawTags.length === 2) {
		const first = rawTags[0] as (typeof rawTags)[number];
		const second = rawTags[1] as (typeof rawTags)[number];
		const minGap = 18 * fontScale;
		if (Math.abs(first.y - second.y) < minGap) {
			// Keep critical on right and shift warning/info left; if they still
			// collide horizontally, promote to the top Threshold Key Row.
			const mover = first.rule.level === "critical" ? second : first;
			mover.side = "left";
			if (first.width + second.width + 12 > plotWidth) {
				return { mode: "keyRow", tags: [] };
			}
		}
	}

	return { mode: "inPlot", tags: rawTags };
}

/**
 * Under-track label relaxation for `threshold` B1 gauges (§5.2 #2):
 * relaxes centered labels inside `[0, trackWidth]` with a 6px minimum gap,
 * collapsing to a flex-wrap key row on collision, off-scale, or AX3.
 */
export function planUnderTrackLabels(input: {
	items: readonly {
		key: string;
		text: string;
		level: TeamBridgeVisualThresholdRule["level"];
		x: number;
	}[];
	trackWidth: number;
	fontScale: number;
	largeText: boolean;
	hasOffScale: boolean;
}): { mode: "underTrack" | "keyRow"; boxes: UnderTrackLabelBox[] } {
	const { items, trackWidth, fontScale, largeText, hasOffScale } = input;
	if (items.length === 0) return { mode: "underTrack", boxes: [] };
	if (largeText || hasOffScale || trackWidth < 120) {
		return { mode: "keyRow", boxes: [] };
	}

	const gap = 6;
	const sorted = [...items]
		.sort((a, b) => a.x - b.x)
		.map((item) => {
			const width = labelWidth(item.text, fontScale);
			const left = Math.max(
				0,
				Math.min(trackWidth - width, item.x - width / 2),
			);
			return { ...item, width, left };
		});

	// Forward relaxation pass
	for (let i = 1; i < sorted.length; i++) {
		const prev = sorted[i - 1];
		const cur = sorted[i];
		if (prev && cur && cur.left < prev.left + prev.width + gap) {
			cur.left = prev.left + prev.width + gap;
		}
	}
	// Pull back inside right boundary if needed
	const last = sorted.at(-1);
	if (last && last.left + last.width > trackWidth) {
		const shift = last.left + last.width - trackWidth;
		for (const box of sorted) box.left -= shift;
	}
	// Verify zero overlap and within [0, trackWidth]
	for (let i = 0; i < sorted.length; i++) {
		const cur = sorted[i];
		const next = sorted[i + 1];
		if (!cur) continue;
		if (cur.left < -0.5 || cur.left + cur.width > trackWidth + 0.5) {
			return { mode: "keyRow", boxes: [] };
		}
		if (next && cur.left + cur.width + gap - 0.5 > next.left) {
			return { mode: "keyRow", boxes: [] };
		}
	}

	return {
		mode: "underTrack",
		boxes: sorted.map(({ key, text, level, left, width }) => ({
			key,
			text,
			level,
			left,
			width,
		})),
	};
}

/**
 * Piecewise-linear SVG path builder (§5.2 #1): never cubic splines, and `null`
 * points cleanly break the `<Path>` instead of interpolating across missing data.
 */
export function buildPiecewisePaths(
	points: readonly ({ x: number; y: number } | null)[],
	baselineY: number,
): { linePath: string; areaPath: string } {
	const lineSegments: string[] = [];
	const areaSegments: string[] = [];
	let segment: { x: number; y: number }[] = [];

	const flush = () => {
		if (segment.length === 0) return;
		const cmds = segment.map(
			(pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`,
		);
		// An isolated single point between null gaps needs a zero-length L so
		// round linecaps render a visible dot on CoreGraphics/Skia/Web SVG.
		if (segment.length === 1) {
			const only = segment[0] as { x: number; y: number };
			cmds.push(`L${only.x.toFixed(1)} ${only.y.toFixed(1)}`);
		}
		lineSegments.push(cmds.join(" "));
		if (segment.length >= 2) {
			const first = segment[0] as { x: number; y: number };
			const last = segment.at(-1) as { x: number; y: number };
			areaSegments.push(
				`${cmds.join(" ")} L${last.x.toFixed(1)} ${baselineY.toFixed(1)} L${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`,
			);
		}
		segment = [];
	};

	for (const pt of points) {
		if (pt === null) flush();
		else segment.push(pt);
	}
	flush();

	return {
		linePath: lineSegments.join(" "),
		areaPath: areaSegments.join(" "),
	};
}
