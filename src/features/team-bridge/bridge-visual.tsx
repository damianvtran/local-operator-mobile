// biome-ignore-all lint/suspicious/noArrayIndexKey: positions identify ordered marks of a single decoded visual dataset.
/**
 * Alert-agnostic Team Bridge visual renderer (`timeseries`, `threshold` B1/B2,
 * `bar` Mode C-Stacked, and `metrics` hairline-divided KPI grid).
 *
 * Design & engineering invariants (Phase 2 Unified Spec §5):
 * - Drawn directly on `surface` (never nested inside `sunken`) so OKLCH
 *   `theme.chart` colors stay >= 3.05:1 across all 59 palettes.
 * - Uses `useTextScale().effectiveScale` (never `scale`) so system Dynamic Type
 *   AX3 (>= LARGE_TEXT_SCALE) cleanly promotes threshold tags to a flex-wrap
 *   key row, collapses `metrics` to 1-col, and drops fixed chip line boxes.
 * - SVG plot containers stay explicitly pinned `direction: "ltr"` (X8) while
 *   headers, B2 condition strips, Mode C-Stacked headers, `metrics`, and
 *   tooltips mirror naturally in RTL (Urdu) with `isolateLtr()` around numeric
 *   and operator runs.
 * - Timeseries plots wrap their horizontal scrub `PanResponder` inside
 *   `<DrawerSwipeClaim>` and register with `noteChartTouch` / `touchOwner`.
 */

import {
	Fragment,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type AccessibilityActionEvent,
	type LayoutChangeEvent,
	PanResponder,
	Platform,
	Pressable,
	Text,
	type TextStyle,
	View,
} from "react-native";
import Svg, {
	Circle,
	ClipPath,
	Defs,
	Line,
	LinearGradient,
	Path,
	Rect,
	Stop,
} from "react-native-svg";
import {
	categoryX,
	keyStep,
	labelWidth,
	layoutXLabels,
	PLOT_MARGIN,
	tooltipPlacement,
} from "@/features/session/inline-chart-model";
import {
	noteChartTouch,
	touchOwner,
} from "@/features/session/inline-chart-touch";
import { t } from "@/i18n";
import type {
	TeamBridgeVisual,
	TeamBridgeVisualBar,
	TeamBridgeVisualMetrics,
	TeamBridgeVisualThreshold,
	TeamBridgeVisualThresholdRule,
	TeamBridgeVisualTimeseries,
	TeamBridgeVisualTone,
} from "@/team-bridge/contract";
import { useTheme } from "@/ui/appearance";
import { useComposedDir } from "@/ui/direction";
import { DrawerSwipeClaim } from "@/ui/drawer-swipe-claim";
import { useShadow } from "@/ui/elevation";
import { LARGE_TEXT_SCALE, lineBoxPt } from "@/ui/text-scale";
import { useTextScale } from "@/ui/text-scale-provider";
import type { ColorRole } from "@/ui/tokens.gen";
import { cx } from "@/ui/variants";
import {
	breachedLevelForValue,
	buildPiecewisePaths,
	formatAxisTimestamps,
	formatThresholdExpression,
	formatVisualNumber,
	formatVisualValue,
	type OffScaleThreshold,
	planBarDomain,
	planInPlotThresholdTags,
	planThresholdGaugeDomain,
	planTimeseriesDomain,
	planUnderTrackLabels,
	sanitizeVisualThresholds,
	timeseriesPlotHeight,
} from "./bridge-visual-model";

type Palette = Record<ColorRole, string>;
type VisualPaint = {
	colors: Palette;
	chart: readonly string[];
	isDark: boolean;
	fontScale: number;
	largeText: boolean;
	locale: string;
	rtl: boolean;
	directionProps: { dir?: "rtl" | "ltr" };
	directionStyle: TextStyle | undefined;
	resolved: boolean;
};

type TooltipRow = {
	color?: string;
	label?: string;
	value: string;
	/** Set true for localized prose (e.g. "No data") that should not be LTR-isolated. */
	localized?: boolean;
};
type TooltipContent = { title?: string; rows: TooltipRow[]; notes?: string[] };

const WRAP: TextStyle | undefined =
	Platform.OS === "web"
		? ({ overflowWrap: "anywhere" } as TextStyle)
		: undefined;
const DEFAULT_PLOT_WIDTH = 300;
const SCRUB_SLOP = 8;
const BAR_INLINE_LIMIT = 6;
const DIM_OPACITY = 0.45;
const TOUCH_TARGET_MIN = 44;

const snap = (n: number) => Math.round(n) + 0.5;
const metaLine = (fontScale: number) => lineBoxPt("meta", fontScale);

/** Web outside-click dismiss shared by every interactive visual (X7). */
function useWebOutsideDismiss(
	ref: RefObject<View | null>,
	active: boolean,
	onDismiss: () => void,
) {
	useEffect(() => {
		if (Platform.OS !== "web" || !active) return;
		const node = ref.current as unknown as {
			contains?: (target: unknown) => boolean;
			ownerDocument?: {
				addEventListener: (
					name: string,
					fn: (event: { target: unknown }) => void,
				) => void;
				removeEventListener: (
					name: string,
					fn: (event: { target: unknown }) => void,
				) => void;
			};
		} | null;
		const doc = node?.ownerDocument;
		if (!node?.contains || !doc) return;
		const onDown = (event: { target: unknown }) => {
			if (!node.contains?.(event.target)) onDismiss();
		};
		doc.addEventListener("pointerdown", onDown);
		return () => doc.removeEventListener("pointerdown", onDown);
	}, [ref, active, onDismiss]);
}

function useNotifyActive(
	active: boolean,
	onActiveChange?: (active: boolean) => void,
) {
	const cbRef = useRef(onActiveChange);
	cbRef.current = onActiveChange;
	useEffect(() => {
		cbRef.current?.(active);
	}, [active]);
	useEffect(
		() => () => {
			cbRef.current?.(false);
		},
		[],
	);
}

function isolateLtr(value: string): string {
	return `\u2066${value}\u2069`;
}

function maybeLtr(value: string, rtl: boolean): string {
	return rtl ? isolateLtr(value) : value;
}

function thresholdDashArray(
	level: TeamBridgeVisualThresholdRule["level"],
): string {
	switch (level) {
		case "critical":
			return "7 3";
		case "warning":
			return "4 3";
		default:
			return "2 3";
	}
}

function thresholdStrokeWidth(
	level: TeamBridgeVisualThresholdRule["level"],
): number {
	return level === "info" ? 1 : 1.5;
}

function thresholdColor(
	level: TeamBridgeVisualThresholdRule["level"],
	colors: Palette,
	resolved: boolean,
): string {
	if (resolved) return colors["ink-muted"];
	switch (level) {
		case "critical":
			return colors.danger;
		case "warning":
			return colors.warning;
		default:
			return colors["ink-muted"];
	}
}

function thresholdTextClass(
	level: TeamBridgeVisualThresholdRule["level"],
	resolved: boolean,
): string {
	if (resolved) return "text-ink-muted";
	switch (level) {
		case "critical":
			return "text-danger";
		case "warning":
			return "text-warning";
		default:
			return "text-ink-muted";
	}
}

function toneTextClass(
	tone: TeamBridgeVisualTone | undefined,
	resolved: boolean,
): string {
	if (resolved) return "text-ink";
	switch (tone) {
		case "danger":
			return "text-danger";
		case "warning":
			return "text-warning";
		case "success":
			return "text-success";
		case "info":
			return "text-info";
		default:
			return "text-ink";
	}
}

function toneBarColor(
	tone: TeamBridgeVisualTone | undefined,
	paint: VisualPaint,
	fallback: string,
): string {
	if (paint.resolved) return fallback;
	switch (tone) {
		case "danger":
			return paint.colors.danger;
		case "warning":
			return paint.colors.warning;
		case "success":
			return paint.colors.success;
		case "info":
			return paint.colors.info;
		default:
			return fallback;
	}
}

/**
 * Format a localized threshold tag, isolating ONLY the numeric/operator
 * expression in an LTR isolate (`\u2066...\u2069`) before interpolating into
 * translated copy so Arabic-script RTL locales (Urdu) never mirror `>` ↔ `<`
 * or detach `%` from the number (UAX#9 W2/N1).
 */
function formatThresholdTag(
	rule: TeamBridgeVisualThresholdRule,
	unit: string | undefined,
	locale: string,
	includeOperator = false,
	rtl = false,
): string {
	const rawValue = formatThresholdExpression(rule, unit, locale, {
		compact: true,
		includeOperator,
	});
	const value = maybeLtr(rawValue, rtl);
	if (rule.label) return `${rule.label} ${value}`;
	switch (rule.level) {
		case "critical":
			return t("mobile.team_bridge.alert.visual_threshold_crit", { value });
		case "warning":
			return t("mobile.team_bridge.alert.visual_threshold_warn", { value });
		default:
			return t("mobile.team_bridge.alert.visual_threshold_target", { value });
	}
}

/** Localized tier/rule name alone (without the numeric threshold value) for
 * two-column tooltip/readout rows so values are never duplicated. */
function thresholdTierLabel(rule: TeamBridgeVisualThresholdRule): string {
	if (rule.label) return rule.label;
	switch (rule.level) {
		case "critical":
			return t("mobile.team_bridge.alert.visual_breach_critical");
		case "warning":
			return t("mobile.team_bridge.alert.visual_breach_warning");
		default:
			return t("mobile.team_bridge.alert.visual_threshold_target", {
				value: "",
			}).trim();
	}
}

function formatOffScaleTag(
	entry: OffScaleThreshold,
	unit: string | undefined,
	locale: string,
	rtl = false,
): string {
	const arrow = entry.direction === "up" ? "↑" : "↓";
	const base = formatThresholdTag(entry.rule, unit, locale, false, rtl);
	return `${arrow} ${t("mobile.team_bridge.alert.visual_off_scale", { label: base })}`;
}

function DashSwatch({
	level,
	color,
}: {
	level: TeamBridgeVisualThresholdRule["level"];
	color: string;
}) {
	return (
		<Svg aria-hidden width={14} height={6}>
			<Line
				x1={0}
				x2={14}
				y1={3}
				y2={3}
				stroke={color}
				strokeWidth={thresholdStrokeWidth(level)}
				strokeDasharray={thresholdDashArray(level)}
			/>
		</Svg>
	);
}

function ThresholdKeyRow({
	inScale,
	offScale,
	unit,
	paint,
}: {
	inScale: readonly TeamBridgeVisualThresholdRule[];
	offScale: readonly OffScaleThreshold[];
	unit: string | undefined;
	paint: VisualPaint;
}) {
	if (inScale.length === 0 && offScale.length === 0) return null;
	return (
		<View className="min-w-0 flex-row flex-wrap items-center gap-x-3 gap-y-1">
			{inScale.map((rule, index) => {
				const color = thresholdColor(rule.level, paint.colors, paint.resolved);
				const label = formatThresholdTag(
					rule,
					unit,
					paint.locale,
					true,
					paint.rtl,
				);
				return (
					<View
						key={`in-${index}`}
						className="min-w-0 flex-row items-center gap-1.5"
					>
						<DashSwatch level={rule.level} color={color} />
						<Text
							className={cx(
								"text-meta tabular-nums",
								thresholdTextClass(rule.level, paint.resolved),
							)}
							{...paint.directionProps}
							style={[WRAP, paint.directionStyle]}
						>
							{label}
						</Text>
					</View>
				);
			})}
			{offScale.map((entry, index) => {
				const color = thresholdColor(
					entry.rule.level,
					paint.colors,
					paint.resolved,
				);
				const label = formatOffScaleTag(entry, unit, paint.locale, paint.rtl);
				return (
					<View
						key={`off-${index}`}
						className="min-w-0 flex-row items-center gap-1.5"
					>
						<DashSwatch level={entry.rule.level} color={color} />
						<Text
							className={cx(
								"text-meta tabular-nums",
								thresholdTextClass(entry.rule.level, paint.resolved),
							)}
							{...paint.directionProps}
							style={[WRAP, paint.directionStyle]}
						>
							{label}
						</Text>
					</View>
				);
			})}
		</View>
	);
}

function VisualTooltipRows({
	content,
	paint,
}: {
	content: TooltipContent;
	paint: VisualPaint;
}) {
	return (
		<>
			{content.title ? (
				<Text
					className="text-meta text-ink-muted"
					numberOfLines={2}
					{...paint.directionProps}
					style={[WRAP, paint.directionStyle]}
				>
					{content.title}
				</Text>
			) : null}
			{content.rows.map((row, index) => (
				<View key={index} className="min-w-0 flex-row items-center gap-2">
					{row.color ? (
						<View
							style={{
								width: 8,
								height: 8,
								borderRadius: 2,
								backgroundColor: row.color,
							}}
						/>
					) : null}
					{row.label ? (
						<Text
							className="min-w-0 shrink text-meta text-ink-muted"
							numberOfLines={1}
							{...paint.directionProps}
							style={paint.directionStyle}
						>
							{row.label}
						</Text>
					) : null}
					<Text
						className={cx(
							"ms-auto shrink-0 text-meta tabular-nums",
							row.localized
								? "font-medium text-ink-muted"
								: "font-semibold text-ink",
						)}
						{...paint.directionProps}
						style={paint.directionStyle}
					>
						{row.localized ? row.value : maybeLtr(row.value, paint.rtl)}
					</Text>
				</View>
			))}
			{content.notes?.map((note, index) => (
				<Text
					key={index}
					className="text-meta text-ink-muted"
					numberOfLines={2}
					{...paint.directionProps}
					style={[WRAP, paint.directionStyle]}
				>
					{note}
				</Text>
			))}
		</>
	);
}

/** Floating plot-bounded tooltip used inside `TimeseriesVisual`. */
function VisualTooltip({
	content,
	anchor,
	boxWidth,
	maxBottom,
	paint,
}: {
	content: TooltipContent;
	anchor: { x: number; top: number; bottom?: number };
	boxWidth: number;
	maxBottom: number;
	paint: VisualPaint;
}) {
	const shadow = useShadow("overlay");
	const [size, setSize] = useState<{ width: number; height: number } | null>(
		null,
	);
	const place = tooltipPlacement({
		...anchor,
		width: size?.width ?? 0,
		height: size?.height ?? 0,
		box: boxWidth,
		maxBottom,
	});
	return (
		<View
			onLayout={({ nativeEvent: { layout } }: LayoutChangeEvent) =>
				setSize((current) =>
					current?.width === layout.width && current.height === layout.height
						? current
						: { width: layout.width, height: layout.height },
				)
			}
			style={[
				{
					position: "absolute",
					left: place.left,
					top: place.top,
					zIndex: 20,
					pointerEvents: "none",
					maxWidth: Math.min(248, Math.max(120, boxWidth - 8)),
					backgroundColor: paint.colors.elevated,
					borderRadius: 6,
					paddingHorizontal: 8,
					paddingVertical: 5,
					opacity: size ? 1 : 0,
				},
				shadow ?? undefined,
			]}
		>
			<VisualTooltipRows content={content} paint={paint} />
		</View>
	);
}

/**
 * In-flow elevated readout card used by `ThresholdBulletGaugeVisual` and
 * `BarVisual` on tap: guarantees zero occlusion by sibling visuals/Zone 4 and
 * zero bottom-edge clipping inside `AlertCard`'s `overflow-hidden`.
 */
function VisualInFlowReadout({
	content,
	paint,
}: {
	content: TooltipContent;
	paint: VisualPaint;
}) {
	const shadow = useShadow("overlay");
	return (
		<View
			className="min-w-0 gap-0.5 rounded-sm border border-hairline bg-elevated px-2.5 py-1.5"
			style={shadow ?? undefined}
		>
			<VisualTooltipRows content={content} paint={paint} />
		</View>
	);
}

function BreachStatusCaption({
	level,
	paint,
}: {
	level: "critical" | "warning" | "ok" | null | undefined;
	paint: VisualPaint;
}) {
	if (paint.resolved || (level !== "critical" && level !== "warning")) {
		return null;
	}
	return (
		<Text
			className={cx(
				"text-meta font-medium",
				level === "critical" ? "text-danger" : "text-warning",
			)}
			{...paint.directionProps}
			style={paint.directionStyle}
		>
			{level === "critical"
				? t("mobile.team_bridge.alert.visual_breach_critical")
				: t("mobile.team_bridge.alert.visual_breach_warning")}
		</Text>
	);
}

function VisualHeader({
	title,
	subtitle,
	metric,
	window,
	heroValue,
	heroLevel,
	paint,
}: {
	title: string;
	subtitle?: string;
	metric?: string;
	window?: string;
	heroValue?: string;
	heroLevel?: "critical" | "warning" | "ok" | null;
	paint: VisualPaint;
}) {
	const showMetric = Boolean(metric && metric !== title);
	const heroClass = paint.resolved
		? "text-ink"
		: heroLevel === "critical"
			? "text-danger"
			: heroLevel === "warning"
				? "text-warning"
				: "text-ink";
	const showSecondary = Boolean(subtitle || showMetric || window);
	return (
		<View className="min-w-0 gap-0.5">
			<View className="min-w-0 flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<Text
					className="min-w-0 shrink flex-1 text-meta font-semibold text-ink"
					{...paint.directionProps}
					style={[WRAP, paint.directionStyle]}
				>
					{title}
				</Text>
				{heroValue ? (
					<View className="shrink-0 flex-row items-baseline gap-1.5">
						<Text
							className={cx(
								"text-heading font-semibold tabular-nums",
								heroClass,
							)}
							{...paint.directionProps}
							style={paint.directionStyle}
						>
							{maybeLtr(heroValue, paint.rtl)}
						</Text>
						<BreachStatusCaption level={heroLevel} paint={paint} />
					</View>
				) : null}
			</View>
			{showSecondary ? (
				<View className="min-w-0 gap-0.5">
					{subtitle ? (
						<Text
							className="text-meta text-ink-muted"
							{...paint.directionProps}
							style={[WRAP, paint.directionStyle]}
						>
							{subtitle}
						</Text>
					) : null}
					{showMetric || window ? (
						<View className="min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
							{showMetric && metric ? (
								<Text
									className="font-mono text-mono-sm text-ink-dim"
									{...paint.directionProps}
									style={[WRAP, paint.directionStyle]}
								>
									{maybeLtr(metric, paint.rtl)}
								</Text>
							) : null}
							{window ? (
								<Text
									className="text-meta text-ink-muted"
									{...paint.directionProps}
									style={[WRAP, paint.directionStyle]}
								>
									{t("mobile.team_bridge.alert.visual_window", {
										window: maybeLtr(window, paint.rtl),
									})}
								</Text>
							) : null}
						</View>
					) : null}
				</View>
			) : null}
		</View>
	);
}

/* -------------------------------------------------------------------------- */
/* 1. Timeseries visual                                                       */
/* -------------------------------------------------------------------------- */

function TimeseriesVisual({
	visual,
	paint,
	compact,
	onActiveChange,
}: {
	visual: TeamBridgeVisualTimeseries;
	paint: VisualPaint;
	compact: boolean;
	onActiveChange?: (active: boolean) => void;
}) {
	const gradientId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
	const [measuredWidth, setMeasuredWidth] = useState(0);
	const [activeIndex, setActiveIndex] = useState<number | null>(null);
	const rootRef = useRef<View>(null);

	const clear = useCallback(() => setActiveIndex(null), []);
	useNotifyActive(activeIndex !== null, onActiveChange);
	useWebOutsideDismiss(rootRef, activeIndex !== null, clear);
	useEffect(() => {
		if (activeIndex !== null) touchOwner.clear = clear;
		else if (touchOwner.clear === clear) touchOwner.clear = null;
	}, [activeIndex, clear]);
	useEffect(
		() => () => {
			if (touchOwner.clear === clear) touchOwner.clear = null;
		},
		[clear],
	);

	const width = measuredWidth > 0 ? measuredWidth : DEFAULT_PLOT_WIDTH;
	const plotHeight = timeseriesPlotHeight(width, compact);
	const domain = useMemo(() => planTimeseriesDomain(visual), [visual]);
	const xLabels = useMemo(
		() =>
			visual.timestamps
				? formatAxisTimestamps(visual.timestamps, paint.locale)
				: [...(visual.labels ?? [])],
		[visual.timestamps, visual.labels, paint.locale],
	);
	const count = xLabels.length;

	const yTickStrings = useMemo(
		() =>
			domain.ticks.values.map((v) =>
				formatVisualValue(v, visual.unit, paint.locale, { compact: true }),
			),
		[domain.ticks.values, visual.unit, paint.locale],
	);

	const widestTick = Math.max(
		0,
		...yTickStrings.map((label) => labelWidth(label, paint.fontScale)),
	);
	const labelBox = metaLine(paint.fontScale);
	const x0 = Math.max(PLOT_MARGIN.minLeft, Math.ceil(widestTick + 8));
	const x1 = Math.max(x0 + 1, width - PLOT_MARGIN.right);
	// Reserve half the top Y-axis tick line height plus clearance so AX3 Dynamic
	// Type never rises above the plot box into ThresholdKeyRow.
	const y0 = Math.max(10, Math.ceil(labelBox / 2) + 2);
	const y1 = y0 + plotHeight;
	const plotWidth = x1 - x0;
	const bottomPad = Math.max(22, Math.ceil(labelBox) + 6);
	const svgHeight = y1 + bottomPad;

	const { slot, at: xAt } = useMemo(
		() => categoryX(count, x0, x1, true),
		[count, x0, x1],
	);
	const yAt = useCallback(
		(value: number) => y1 - domain.yNorm(value) * plotHeight,
		[y1, domain, plotHeight],
	);

	const tagPlan = useMemo(
		() =>
			planInPlotThresholdTags({
				thresholds: domain.inScale,
				yOf: yAt,
				plotWidth,
				y0,
				y1,
				fontScale: paint.fontScale,
				largeText: paint.largeText,
				hasOffScale: domain.offScale.length > 0,
				formatTag: (rule) =>
					formatThresholdTag(rule, visual.unit, paint.locale, false, paint.rtl),
			}),
		[
			domain.inScale,
			domain.offScale.length,
			yAt,
			plotWidth,
			y0,
			y1,
			paint.fontScale,
			paint.largeText,
			visual.unit,
			paint.locale,
			paint.rtl,
		],
	);

	const xBoxes = useMemo(
		() =>
			layoutXLabels({
				texts: xLabels,
				anchors: xLabels.map((_, i) => xAt(i)),
				edges: true,
				lo: 0,
				hi: width,
				fontScale: paint.fontScale,
			}),
		[xLabels, xAt, width, paint.fontScale],
	);

	const latestFinite = useMemo(() => {
		if (visual.current_value !== undefined) return visual.current_value;
		const first = visual.series[0];
		return first?.values.filter((v): v is number => v !== null).at(-1);
	}, [visual.current_value, visual.series]);

	const heroLevel = useMemo(() => {
		if (visual.breached_level) return visual.breached_level;
		if (latestFinite !== undefined) {
			return breachedLevelForValue(latestFinite, [
				...domain.inScale,
				...domain.offScale.map((o) => o.rule),
			]);
		}
		return null;
	}, [visual.breached_level, latestFinite, domain.inScale, domain.offScale]);

	const hitIndex = useCallback(
		(touchX: number): number => {
			if (count <= 1) return 0;
			const raw = Math.round((touchX - x0) / (slot || 1));
			return Math.max(0, Math.min(count - 1, raw));
		},
		[count, x0, slot],
	);

	const gestureLatest = useRef({
		hitIndex,
		activeIndex,
		setActiveIndex,
	});
	gestureLatest.current = { hitIndex, activeIndex, setActiveIndex };

	const panResponder = useMemo(() => {
		const state = { x: 0, scrubbing: false };
		return PanResponder.create({
			onStartShouldSetPanResponder: () => true,
			onShouldBlockNativeResponder: () => false,
			onMoveShouldSetPanResponder: (_, g) =>
				Math.abs(g.dx) > SCRUB_SLOP && Math.abs(g.dx) > Math.abs(g.dy),
			onPanResponderGrant: ({ nativeEvent }) => {
				state.x = nativeEvent.locationX;
				state.scrubbing = false;
			},
			onPanResponderMove: (_, g) => {
				if (
					!state.scrubbing &&
					Math.abs(g.dx) > SCRUB_SLOP &&
					Math.abs(g.dx) > Math.abs(g.dy)
				) {
					state.scrubbing = true;
				}
				if (!state.scrubbing) return;
				const idx = gestureLatest.current.hitIndex(state.x + g.dx);
				if (idx !== gestureLatest.current.activeIndex) {
					gestureLatest.current.setActiveIndex(idx);
				}
			},
			onPanResponderTerminationRequest: () => !state.scrubbing,
			onPanResponderRelease: (_, g) => {
				if (!state.scrubbing && Math.hypot(g.dx, g.dy) <= SCRUB_SLOP) {
					const idx = gestureLatest.current.hitIndex(state.x);
					gestureLatest.current.setActiveIndex(
						idx === gestureLatest.current.activeIndex ? null : idx,
					);
				}
				state.scrubbing = false;
			},
			onPanResponderTerminate: () => {
				state.scrubbing = false;
				gestureLatest.current.setActiveIndex(null);
			},
		});
	}, []);

	// Web keyboard navigation + outside click dismiss (matching inline-chart.tsx).
	useEffect(() => {
		if (Platform.OS !== "web") return;
		const node = rootRef.current as unknown as {
			addEventListener?: (
				name: string,
				fn: (event: { key: string; preventDefault: () => void }) => void,
			) => void;
			removeEventListener?: (
				name: string,
				fn: (event: { key: string; preventDefault: () => void }) => void,
			) => void;
		} | null;
		if (!node?.addEventListener) return;
		const onKey = (event: { key: string; preventDefault: () => void }) => {
			const step = keyStep(event.key);
			if (!step) return;
			event.preventDefault();
			setActiveIndex((current) => {
				if (step === "clear" || count === 0) return null;
				if (step === "first") return 0;
				if (step === "last") return count - 1;
				if (current === null) return 0;
				if (step === "next") return Math.min(count - 1, current + 1);
				if (step === "previous") return Math.max(0, current - 1);
				return current;
			});
		};
		node.addEventListener("keydown", onKey);
		return () => node.removeEventListener?.("keydown", onKey);
	}, [count]);

	// Critical breach zone wash (breach side only, omitted when resolved).
	const critRule = domain.inScale.find((rule) => rule.level === "critical");
	const critWash = useMemo(() => {
		if (!critRule || paint.resolved) return null;
		const cy = yAt(critRule.value);
		const op = critRule.operator ?? ">";
		if (op === "<" || op === "<=") {
			const h = Math.max(0, y1 - cy);
			return h > 0 ? { y: cy, height: h } : null;
		}
		const h = Math.max(0, cy - y0);
		return h > 0 ? { y: y0, height: h } : null;
	}, [critRule, paint.resolved, yAt, y0, y1]);

	const multiSeries = visual.series.length > 1;
	const showAreaFill = !multiSeries && visual.sparse !== true;
	const noDataLabel = t("mobile.session.inline_chart.no_data");

	// Build tooltip and spoken readout for the scrubbed/focused point, including
	// explicit "No data" feedback when landing on a null gap.
	const activeTooltip = useMemo(() => {
		if (activeIndex === null || activeIndex < 0 || activeIndex >= count) {
			return null;
		}
		const xLabel = xLabels[activeIndex] ?? "";
		const rows: TooltipRow[] = [];
		const ys: number[] = [];
		let hasFinite = false;
		visual.series.forEach((series, sIndex) => {
			const val = series.values[activeIndex];
			const color =
				paint.chart[sIndex % paint.chart.length] ?? paint.colors.accent;
			if (val === null || val === undefined) {
				if (multiSeries) {
					rows.push({
						color,
						label: series.label,
						value: noDataLabel,
						localized: true,
					});
				}
				return;
			}
			hasFinite = true;
			rows.push({
				color,
				label: multiSeries ? series.label : undefined,
				value: formatVisualValue(val, visual.unit, paint.locale, {
					exact: true,
				}),
			});
			ys.push(yAt(val));
		});
		if (!hasFinite && rows.length === 0) {
			rows.push({ value: noDataLabel, localized: true });
		}
		const position = t("mobile.team_bridge.alert.visual_point_position", {
			index: activeIndex + 1,
			count,
		});
		const spoken = [
			xLabel,
			...rows.map((r) => (r.label ? `${r.label} ${r.value}` : r.value)),
			position,
		]
			.filter(Boolean)
			.join(", ");
		const midY = (y0 + y1) / 2;
		return {
			content: { title: xLabel, rows },
			anchor: {
				x: xAt(activeIndex),
				top: ys.length > 0 ? Math.min(...ys) - 6 : midY - 6,
				bottom: ys.length > 0 ? Math.max(...ys) + 6 : midY + 6,
			},
			spoken,
		};
	}, [
		activeIndex,
		count,
		xLabels,
		visual.series,
		visual.unit,
		multiSeries,
		noDataLabel,
		paint.chart,
		paint.colors.accent,
		paint.locale,
		y0,
		y1,
		yAt,
		xAt,
	]);

	const restingSummary = t("mobile.team_bridge.alert.visual_series_summary", {
		title: visual.title,
		points: count,
	});
	const valueText = activeTooltip?.spoken ?? restingSummary;
	const a11yNow = activeIndex !== null ? activeIndex + 1 : 0;

	return (
		<View className="min-w-0 gap-2">
			<VisualHeader
				title={visual.title}
				subtitle={visual.subtitle}
				metric={visual.metric}
				window={visual.window}
				heroValue={
					latestFinite !== undefined
						? formatVisualValue(latestFinite, visual.unit, paint.locale)
						: undefined
				}
				heroLevel={heroLevel}
				paint={paint}
			/>

			{tagPlan.mode === "keyRow" ? (
				<ThresholdKeyRow
					inScale={domain.inScale}
					offScale={domain.offScale}
					unit={visual.unit}
					paint={paint}
				/>
			) : null}

			{multiSeries ? (
				<View className="min-w-0 flex-row flex-wrap items-center gap-x-3 gap-y-1">
					{visual.series.map((series, index) => (
						<View key={index} className="flex-row items-center gap-1.5">
							<View
								style={{
									width: 10,
									height: 3,
									borderRadius: 1.5,
									backgroundColor:
										paint.chart[index % paint.chart.length] ??
										paint.colors.accent,
								}}
							/>
							<Text
								className="text-meta text-ink-muted"
								{...paint.directionProps}
								style={[WRAP, paint.directionStyle]}
							>
								{series.label}
							</Text>
						</View>
					))}
				</View>
			) : null}

			<DrawerSwipeClaim>
				<View
					ref={rootRef}
					onLayout={({ nativeEvent }: LayoutChangeEvent) => {
						const next = Math.round(nativeEvent.layout.width);
						if (next > 0 && next !== measuredWidth) setMeasuredWidth(next);
					}}
					accessible
					focusable
					accessibilityRole="adjustable"
					accessibilityLabel={restingSummary}
					accessibilityValue={{
						min: 0,
						max: count,
						now: a11yNow,
						text: valueText,
					}}
					aria-valuetext={valueText}
					aria-valuemin={0}
					aria-valuemax={count}
					aria-valuenow={a11yNow}
					accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
					onAccessibilityAction={({
						nativeEvent,
					}: AccessibilityActionEvent) => {
						if (nativeEvent.actionName === "increment") {
							setActiveIndex((cur) =>
								cur === null ? 0 : Math.min(count - 1, cur + 1),
							);
						} else if (nativeEvent.actionName === "decrement") {
							setActiveIndex((cur) =>
								cur === null ? Math.max(0, count - 1) : Math.max(0, cur - 1),
							);
						}
					}}
					onTouchStart={() => noteChartTouch(clear)}
					// X8: SVG plot geometry is physical left-to-right regardless of UI locale.
					style={{ height: svgHeight, direction: "ltr" }}
					className="relative rounded-sm web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:outline-accent"
				>
					<Svg aria-hidden width={width} height={svgHeight}>
						{showAreaFill ? (
							<Defs>
								<LinearGradient
									id={`area-${gradientId}`}
									x1="0"
									y1="0"
									x2="0"
									y2="1"
								>
									<Stop
										offset="0"
										stopColor={paint.chart[0] ?? paint.colors.accent}
										stopOpacity={paint.isDark ? 0.18 : 0.14}
									/>
									<Stop
										offset="1"
										stopColor={paint.chart[0] ?? paint.colors.accent}
										stopOpacity={0}
									/>
								</LinearGradient>
							</Defs>
						) : null}

						{/* Horizontal gridlines */}
						{domain.ticks.values.map((tick, index) => {
							const gy = snap(yAt(tick));
							return (
								<Line
									key={`grid-${index}`}
									x1={x0}
									x2={x1}
									y1={gy}
									y2={gy}
									stroke={paint.colors.hairline}
									strokeWidth={1}
								/>
							);
						})}

						{/* Critical breach zone wash (breach side only, never yellow wash) */}
						{critWash ? (
							<Rect
								x={x0}
								y={critWash.y}
								width={plotWidth}
								height={critWash.height}
								fill={paint.colors["danger-wash"]}
								fillOpacity={0.65}
							/>
						) : null}

						{/* Threshold reference lines (dual-encoded dash patterns) */}
						{domain.inScale.map((rule, index) => {
							const ty = snap(yAt(rule.value));
							return (
								<Line
									key={`thr-${index}`}
									x1={x0}
									x2={x1}
									y1={ty}
									y2={ty}
									stroke={thresholdColor(
										rule.level,
										paint.colors,
										paint.resolved,
									)}
									strokeWidth={thresholdStrokeWidth(rule.level)}
									strokeDasharray={thresholdDashArray(rule.level)}
								/>
							);
						})}

						{/* Series paths, sparse markers, and static terminal beacon */}
						{visual.series.map((series, sIndex) => {
							const color =
								paint.chart[sIndex % paint.chart.length] ?? paint.colors.accent;
							const coords = series.values.map((value, i) =>
								value === null ? null : { x: xAt(i), y: yAt(value) },
							);
							const { linePath, areaPath } = buildPiecewisePaths(coords, y1);
							let lastCoord: { x: number; y: number } | null = null;
							for (let i = coords.length - 1; i >= 0; i--) {
								const c = coords[i];
								if (c) {
									lastCoord = c;
									break;
								}
							}
							return (
								<Fragment key={`series-${sIndex}`}>
									{showAreaFill && sIndex === 0 && areaPath ? (
										<Path d={areaPath} fill={`url(#area-${gradientId})`} />
									) : null}
									{linePath ? (
										<Path
											d={linePath}
											stroke={color}
											strokeWidth={2}
											strokeLinecap="round"
											strokeLinejoin="round"
											fill="none"
										/>
									) : null}
									{visual.sparse
										? coords.map((pt, i) =>
												pt ? (
													<Circle
														key={`sp-${sIndex}-${i}`}
														cx={pt.x}
														cy={pt.y}
														r={3.5}
														fill={color}
														stroke={paint.colors.surface}
														strokeWidth={1.5}
													/>
												) : null,
											)
										: null}
									{lastCoord ? (
										<>
											<Circle
												cx={lastCoord.x}
												cy={lastCoord.y}
												r={6}
												fill={color}
												fillOpacity={0.22}
											/>
											<Circle
												cx={lastCoord.x}
												cy={lastCoord.y}
												r={3.5}
												fill={color}
												stroke={paint.colors.surface}
												strokeWidth={1.5}
											/>
										</>
									) : null}
								</Fragment>
							);
						})}

						{/* Active scrub hairline + point highlight */}
						{activeIndex !== null ? (
							<>
								<Line
									x1={snap(xAt(activeIndex))}
									x2={snap(xAt(activeIndex))}
									y1={y0}
									y2={y1}
									stroke={paint.colors["hairline-strong"]}
									strokeWidth={1}
								/>
								{visual.series.map((series, sIndex) => {
									const val = series.values[activeIndex];
									if (val === null || val === undefined) return null;
									const color =
										paint.chart[sIndex % paint.chart.length] ??
										paint.colors.accent;
									return (
										<Circle
											key={`act-${sIndex}`}
											cx={xAt(activeIndex)}
											cy={yAt(val)}
											r={4.5}
											fill={color}
											stroke={paint.colors.surface}
											strokeWidth={1.5}
										/>
									);
								})}
							</>
						) : null}
					</Svg>

					{/* Y-axis tick labels in left gutter */}
					{domain.ticks.values.map((tick, index) => (
						<Text
							key={`yt-${index}`}
							className="absolute text-right text-meta tabular-nums text-ink-muted"
							numberOfLines={1}
							style={{
								left: 0,
								width: x0 - 6,
								top: yAt(tick) - labelBox / 2,
							}}
						>
							{yTickStrings[index]}
						</Text>
					))}

					{/* In-plot surface-backed threshold tags (100-150% scale, non-colliding) */}
					{tagPlan.mode === "inPlot"
						? tagPlan.tags.map((tag, index) => {
								const tagLeft =
									tag.side === "left" ? x0 + 4 : x1 - tag.width - 4;
								return (
									<View
										key={`tag-${index}`}
										style={{
											position: "absolute",
											left: tagLeft,
											top: tag.y - labelBox / 2 - 2,
											pointerEvents: "none",
											backgroundColor: paint.colors.surface,
											borderRadius: 4,
											paddingHorizontal: 4,
											paddingVertical: 1,
										}}
									>
										<Text
											numberOfLines={1}
											className={cx(
												"text-meta font-medium tabular-nums",
												thresholdTextClass(tag.rule.level, paint.resolved),
											)}
											{...paint.directionProps}
											style={paint.directionStyle}
										>
											{tag.text}
										</Text>
									</View>
								);
							})
						: null}

					{/* X-axis thinned labels */}
					{xBoxes.map((box, index) => (
						<Text
							key={`xt-${index}`}
							className="absolute text-meta tabular-nums text-ink-muted"
							numberOfLines={1}
							style={{
								left: box.left,
								width: box.width,
								top: y1 + 4,
								textAlign: box.align,
							}}
						>
							{box.text}
						</Text>
					))}

					{/* Gesture overlay for tap & horizontal scrub */}
					<View
						{...panResponder.panHandlers}
						style={{ position: "absolute", top: 0, bottom: 0, left: 0, width }}
					/>

					{/* Scrub/tap tooltip */}
					{activeTooltip ? (
						<VisualTooltip
							content={activeTooltip.content}
							anchor={activeTooltip.anchor}
							boxWidth={width}
							maxBottom={y1}
							paint={paint}
						/>
					) : null}

					{/* Hidden polite live region */}
					<Text
						accessibilityLiveRegion="polite"
						aria-live="polite"
						style={{
							position: "absolute",
							width: 1,
							height: 1,
							opacity: 0,
							overflow: "hidden",
						}}
					>
						{activeTooltip?.spoken ?? ""}
					</Text>
				</View>
			</DrawerSwipeClaim>
		</View>
	);
}

/* -------------------------------------------------------------------------- */
/* 2. Threshold visual: Case B1 (Horizontal Bullet Gauge) & Case B2 (Rule)    */
/* -------------------------------------------------------------------------- */

function ThresholdBulletGaugeVisual({
	visual,
	paint,
	onLongPress,
	onActiveChange,
}: {
	visual: TeamBridgeVisualThreshold;
	paint: VisualPaint;
	onLongPress?: () => void;
	onActiveChange?: (active: boolean) => void;
}) {
	const clipId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
	const containerRef = useRef<View>(null);
	const [measuredWidth, setMeasuredWidth] = useState(0);
	const [tooltipOpen, setTooltipOpen] = useState(false);

	const clear = useCallback(() => setTooltipOpen(false), []);
	useNotifyActive(tooltipOpen, onActiveChange);
	useWebOutsideDismiss(containerRef, tooltipOpen, clear);
	useEffect(() => {
		if (tooltipOpen) touchOwner.clear = clear;
		else if (touchOwner.clear === clear) touchOwner.clear = null;
	}, [tooltipOpen, clear]);
	useEffect(
		() => () => {
			if (touchOwner.clear === clear) touchOwner.clear = null;
		},
		[clear],
	);

	const width = measuredWidth > 0 ? measuredWidth : DEFAULT_PLOT_WIDTH;
	const current = visual.current_value ?? 0;
	const domain = useMemo(() => planThresholdGaugeDomain(visual), [visual]);
	const allThresholds = useMemo(
		() => [...domain.inScale, ...domain.offScale.map((o) => o.rule)],
		[domain.inScale, domain.offScale],
	);

	const breachLevel =
		visual.breached_level ?? breachedLevelForValue(current, allThresholds);
	const currentText = formatVisualValue(current, visual.unit, paint.locale);

	const trackY = 8;
	const trackH = 12;
	const svgH = 28;
	const pinX = Math.max(2, Math.min(width - 2, domain.xNorm(current) * width));
	const barFill = paint.resolved
		? paint.colors["ink-muted"]
		: breachLevel === "critical"
			? paint.colors.danger
			: breachLevel === "warning"
				? paint.colors.warning
				: (paint.chart[0] ?? paint.colors.accent);

	// Compute warning & critical wash regions inside the clipped 12px track.
	const warnRule = domain.inScale.find((r) => r.level === "warning");
	const critRule = domain.inScale.find((r) => r.level === "critical");
	const zoneRect = (
		rule: TeamBridgeVisualThresholdRule | undefined,
		boundRule?: TeamBridgeVisualThresholdRule,
	) => {
		if (!rule || paint.resolved) return null;
		const rx = domain.xNorm(rule.value) * width;
		const op = rule.operator ?? ">";
		if (op === "<" || op === "<=") {
			const startX = boundRule ? domain.xNorm(boundRule.value) * width : 0;
			const x = Math.min(startX, rx);
			const w = Math.max(0, rx - x);
			return w > 0 ? { x, width: w } : null;
		}
		const endX = boundRule ? domain.xNorm(boundRule.value) * width : width;
		const w = Math.max(0, endX - rx);
		return w > 0 ? { x: rx, width: w } : null;
	};
	const warnBand = zoneRect(warnRule, critRule);
	const critBand = zoneRect(critRule);

	const underPlan = useMemo(
		() =>
			planUnderTrackLabels({
				items: domain.inScale.map((rule, index) => ({
					key: `thr-${index}`,
					text: formatThresholdTag(
						rule,
						visual.unit,
						paint.locale,
						true,
						paint.rtl,
					),
					level: rule.level,
					x: domain.xNorm(rule.value) * width,
				})),
				trackWidth: width,
				fontScale: paint.fontScale,
				largeText: paint.largeText,
				hasOffScale: domain.offScale.length > 0,
			}),
		[
			domain,
			visual.unit,
			paint.locale,
			paint.rtl,
			paint.fontScale,
			paint.largeText,
			width,
		],
	);

	const summaryParts = [
		currentText,
		...allThresholds.map((rule) =>
			formatThresholdTag(rule, visual.unit, paint.locale, true),
		),
	].join(", ");
	const a11yLabel = t("mobile.team_bridge.alert.visual_threshold_summary", {
		title: visual.title,
		summary: summaryParts,
	});

	const tooltipContent: TooltipContent = {
		title: visual.title,
		rows: [
			{
				color: barFill,
				label: t("mobile.team_bridge.alert.visual_current_label"),
				value: formatVisualValue(current, visual.unit, paint.locale, {
					exact: true,
				}),
			},
			...allThresholds.map((rule) => ({
				color: thresholdColor(rule.level, paint.colors, paint.resolved),
				label: thresholdTierLabel(rule),
				value: formatThresholdExpression(rule, visual.unit, paint.locale, {
					compact: false,
					includeOperator: true,
				}),
			})),
		],
	};

	const labelBox = metaLine(paint.fontScale);

	return (
		<View ref={containerRef} className="min-w-0 gap-2">
			<VisualHeader
				title={visual.title}
				subtitle={visual.subtitle}
				metric={visual.metric}
				window={visual.window}
				heroValue={currentText}
				heroLevel={breachLevel}
				paint={paint}
			/>

			<Pressable
				accessible
				accessibilityRole="button"
				accessibilityLabel={a11yLabel}
				onTouchStart={() => noteChartTouch(clear)}
				onLongPress={onLongPress}
				onPress={() => setTooltipOpen((open) => !open)}
				onLayout={({ nativeEvent }: LayoutChangeEvent) => {
					const next = Math.round(nativeEvent.layout.width);
					if (next > 0 && next !== measuredWidth) setMeasuredWidth(next);
				}}
				// X8: bullet gauge axis is physical left-to-right; minHeight meets 44pt floor.
				style={{
					direction: "ltr",
					minHeight: TOUCH_TARGET_MIN,
					justifyContent: "center",
				}}
				className="relative min-w-0 rounded-sm web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:outline-accent"
			>
				<Svg aria-hidden width={width} height={svgH}>
					<Defs>
						<ClipPath id={`track-${clipId}`}>
							<Rect
								x={0.5}
								y={trackY}
								width={Math.max(1, width - 1)}
								height={trackH}
								rx={4}
							/>
						</ClipPath>
					</Defs>

					{/* Base 12px sunken track */}
					<Rect
						x={0.5}
						y={trackY}
						width={Math.max(1, width - 1)}
						height={trackH}
						rx={4}
						fill={paint.colors.sunken}
					/>

					{/* Clipped semantic wash bands (warning + danger) */}
					{warnBand ? (
						<Rect
							x={warnBand.x}
							y={trackY}
							width={warnBand.width}
							height={trackH}
							fill={paint.colors["warning-wash"]}
							clipPath={`url(#track-${clipId})`}
						/>
					) : null}
					{critBand ? (
						<Rect
							x={critBand.x}
							y={trackY}
							width={critBand.width}
							height={trackH}
							fill={paint.colors["danger-wash"]}
							clipPath={`url(#track-${clipId})`}
						/>
					) : null}

					{/* 6px inner value bar */}
					<Rect
						x={1}
						y={trackY + 3}
						width={Math.max(2, pinX - 1)}
						height={6}
						rx={2}
						fill={barFill}
						clipPath={`url(#track-${clipId})`}
					/>

					{/* Mandatory 1px border-control track outline (WCAG 3:1 against surface) */}
					<Rect
						x={0.5}
						y={trackY}
						width={Math.max(1, width - 1)}
						height={trackH}
						rx={4}
						fill="none"
						stroke={paint.colors["border-control"]}
						strokeWidth={1}
					/>

					{/* Threshold ticks: warning dashed, critical solid + 4px top triangle */}
					{domain.inScale.map((rule, index) => {
						const tx = snap(
							Math.max(
								2,
								Math.min(width - 2, domain.xNorm(rule.value) * width),
							),
						);
						const color = thresholdColor(
							rule.level,
							paint.colors,
							paint.resolved,
						);
						if (rule.level === "critical") {
							return (
								<Fragment key={`tk-${index}`}>
									<Path
										d={`M${(tx - 4).toFixed(1)} 2 L${(tx + 4).toFixed(1)} 2 L${tx.toFixed(1)} 6 Z`}
										fill={color}
									/>
									<Line
										x1={tx}
										x2={tx}
										y1={trackY - 1}
										y2={trackY + trackH + 1}
										stroke={color}
										strokeWidth={2}
									/>
								</Fragment>
							);
						}
						return (
							<Line
								key={`wl-${index}`}
								x1={tx}
								x2={tx}
								y1={trackY - 1}
								y2={trackY + trackH + 1}
								stroke={color}
								strokeWidth={1.5}
								strokeDasharray={rule.level === "warning" ? "3 2" : "2 2"}
							/>
						);
					})}

					{/* 3x18px current-value vertical pin with surface knockout */}
					<Rect
						x={pinX - 2.5}
						y={trackY - 4}
						width={5}
						height={20}
						rx={2}
						fill={paint.colors.surface}
					/>
					<Rect
						x={pinX - 1.5}
						y={trackY - 3}
						width={3}
						height={18}
						rx={1.5}
						fill={barFill}
					/>
				</Svg>

				{underPlan.mode === "underTrack" ? (
					<View style={{ height: Math.ceil(labelBox) + 2 }}>
						{underPlan.boxes.map((box) => (
							<Text
								key={box.key}
								numberOfLines={1}
								className={cx(
									"absolute text-meta tabular-nums",
									thresholdTextClass(box.level, paint.resolved),
								)}
								{...paint.directionProps}
								style={[
									{ left: box.left, width: box.width, top: 0 },
									paint.directionStyle,
								]}
							>
								{box.text}
							</Text>
						))}
					</View>
				) : null}
			</Pressable>

			{underPlan.mode === "keyRow" ? (
				<ThresholdKeyRow
					inScale={domain.inScale}
					offScale={domain.offScale}
					unit={visual.unit}
					paint={paint}
				/>
			) : null}

			{tooltipOpen ? (
				<VisualInFlowReadout content={tooltipContent} paint={paint} />
			) : null}
		</View>
	);
}

function ThresholdRuleOnlyVisual({
	visual,
	paint,
}: {
	visual: TeamBridgeVisualThreshold;
	paint: VisualPaint;
}) {
	const thresholds = useMemo(
		() => sanitizeVisualThresholds(visual.thresholds),
		[visual.thresholds],
	);
	if (thresholds.length === 0) return null;

	const multiStage = thresholds.length > 1;
	const showMetric = Boolean(visual.metric && visual.metric !== visual.title);

	const chipSpec = (rule: TeamBridgeVisualThresholdRule) => {
		const isActiveTier =
			!paint.resolved &&
			(!multiStage ||
				visual.breached_level === rule.level ||
				(visual.breached_level === undefined && rule.level === "critical"));
		if (!isActiveTier) {
			return {
				shell: "border-hairline bg-sunken",
				ink: paint.resolved ? "text-ink" : "text-ink-muted",
			};
		}
		if (rule.level === "critical") {
			return {
				shell: "border-danger-border bg-danger-wash",
				ink: "text-danger",
			};
		}
		if (rule.level === "warning") {
			return {
				shell: "border-warning-border bg-warning-wash",
				ink: "text-warning",
			};
		}
		return {
			shell: "border-hairline bg-sunken",
			ink: "text-ink",
		};
	};

	const summaryText = thresholds
		.map((rule) =>
			multiStage
				? formatThresholdTag(rule, visual.unit, paint.locale, true)
				: formatThresholdExpression(rule, visual.unit, paint.locale, {
						compact: true,
						includeOperator: true,
					}),
		)
		.join(" · ");

	const stacked = multiStage || paint.largeText;

	return (
		<View
			accessible
			accessibilityLabel={t(
				"mobile.team_bridge.alert.visual_threshold_summary",
				{
					title: visual.title,
					summary: visual.window
						? `${summaryText}, ${t("mobile.team_bridge.alert.visual_window", { window: visual.window })}`
						: summaryText,
				},
			)}
			className={cx(
				"min-w-0 gap-y-1.5",
				stacked
					? "flex-col items-stretch"
					: "flex-row flex-wrap items-center justify-between gap-x-2",
			)}
		>
			<View
				className={cx(
					"min-w-0 gap-0.5",
					!stacked && "min-w-[140px] shrink flex-1",
				)}
			>
				<Text
					className="text-meta font-medium text-ink"
					{...paint.directionProps}
					style={[WRAP, paint.directionStyle]}
				>
					{visual.title}
				</Text>
				{showMetric && visual.metric ? (
					<Text
						className="font-mono text-mono-sm text-ink-dim"
						{...paint.directionProps}
						style={[WRAP, paint.directionStyle]}
					>
						{maybeLtr(visual.metric, paint.rtl)}
					</Text>
				) : null}
			</View>

			<View className="min-w-0 max-w-full shrink flex-row flex-wrap items-center gap-1.5">
				{thresholds.map((rule, index) => {
					const spec = chipSpec(rule);
					const label = multiStage
						? formatThresholdTag(
								rule,
								visual.unit,
								paint.locale,
								true,
								paint.rtl,
							)
						: maybeLtr(
								formatThresholdExpression(rule, visual.unit, paint.locale, {
									compact: true,
									includeOperator: true,
								}),
								paint.rtl,
							);
					return (
						<View
							key={index}
							className={cx(
								"max-w-full min-h-6 self-start rounded-sm border px-2 py-0.5",
								spec.shell,
							)}
						>
							{/* No fixed leading-4 so chips expand cleanly at AX3 Dynamic Type. */}
							<Text
								className={cx(
									"font-mono text-mono-sm font-semibold tabular-nums",
									spec.ink,
								)}
								{...paint.directionProps}
								style={[WRAP, paint.directionStyle]}
							>
								{label}
							</Text>
						</View>
					);
				})}
				{visual.window ? (
					<Text
						className="text-meta text-ink-muted"
						{...paint.directionProps}
						style={[WRAP, paint.directionStyle]}
					>
						{t("mobile.team_bridge.alert.visual_window", {
							window: maybeLtr(visual.window, paint.rtl),
						})}
					</Text>
				) : null}
			</View>
		</View>
	);
}

/* -------------------------------------------------------------------------- */
/* 3. Bar visual (Mode C-Stacked on Mobile)                                   */
/* -------------------------------------------------------------------------- */

function BarVisual({
	visual,
	paint,
	onLongPress,
	onActiveChange,
}: {
	visual: TeamBridgeVisualBar;
	paint: VisualPaint;
	onLongPress?: () => void;
	onActiveChange?: (active: boolean) => void;
}) {
	const containerRef = useRef<View>(null);
	const [measuredWidth, setMeasuredWidth] = useState(0);
	const [activeRow, setActiveRow] = useState<number | null>(null);

	const clear = useCallback(() => setActiveRow(null), []);
	useNotifyActive(activeRow !== null, onActiveChange);
	useWebOutsideDismiss(containerRef, activeRow !== null, clear);
	useEffect(() => {
		if (activeRow !== null) touchOwner.clear = clear;
		else if (touchOwner.clear === clear) touchOwner.clear = null;
	}, [activeRow, clear]);
	useEffect(
		() => () => {
			if (touchOwner.clear === clear) touchOwner.clear = null;
		},
		[clear],
	);

	const width = measuredWidth > 0 ? measuredWidth : DEFAULT_PLOT_WIDTH;
	const visible = visual.items.slice(0, BAR_INLINE_LIMIT);
	const domain = useMemo(() => planBarDomain(visual), [visual]);
	const allThresholds = useMemo(
		() => [...domain.inScale, ...domain.offScale.map((o) => o.rule)],
		[domain.inScale, domain.offScale],
	);
	const categorical = visual.palette === "categorical";
	const a11ySummary = t("mobile.team_bridge.alert.visual_bar_summary", {
		title: visual.title,
		count: visual.items.length,
	});

	return (
		<View
			ref={containerRef}
			className="min-w-0 gap-2"
			accessibilityLabel={a11ySummary}
			onLayout={({ nativeEvent }: LayoutChangeEvent) => {
				const next = Math.round(nativeEvent.layout.width);
				if (next > 0 && next !== measuredWidth) setMeasuredWidth(next);
			}}
		>
			<VisualHeader
				title={visual.title}
				subtitle={visual.subtitle}
				metric={visual.metric}
				window={visual.window}
				paint={paint}
			/>

			<ThresholdKeyRow
				inScale={domain.inScale}
				offScale={domain.offScale}
				unit={visual.unit}
				paint={paint}
			/>

			<View className="min-w-0 gap-1">
				{visible.map((item, index) => {
					const breach = breachedLevelForValue(item.value, allThresholds);
					const baseColor = categorical
						? (paint.chart[index % paint.chart.length] ?? paint.colors.accent)
						: (paint.chart[0] ?? paint.colors.accent);
					const fillColor = categorical
						? baseColor
						: item.tone && item.tone !== "default"
							? toneBarColor(item.tone, paint, baseColor)
							: !paint.resolved && breach === "critical"
								? paint.colors.danger
								: !paint.resolved && breach === "warning"
									? paint.colors.warning
									: baseColor;
					const barFraction = domain.xNorm(item.value);
					const barW = Math.max(2, barFraction * width);
					const isDimmed = activeRow !== null && activeRow !== index;
					const isActive = activeRow === index;
					const valueText = formatVisualValue(
						item.value,
						visual.unit,
						paint.locale,
					);

					return (
						<View
							key={index}
							className="relative min-w-0 gap-1"
							style={{ zIndex: isActive ? 20 : 0 }}
						>
							<Pressable
								accessibilityRole="button"
								accessibilityLabel={`${item.label}, ${valueText}`}
								onTouchStart={() => noteChartTouch(clear)}
								onLongPress={onLongPress}
								onPress={() =>
									setActiveRow((cur) => (cur === index ? null : index))
								}
								className="min-w-0 gap-1 rounded-sm py-1 web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:outline-accent"
								style={{
									opacity: isDimmed ? DIM_OPACITY : 1,
									minHeight: TOUCH_TARGET_MIN,
									justifyContent: "center",
								}}
							>
								<View className="min-w-0 flex-row flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
									<Text
										className="min-w-0 shrink text-meta text-ink"
										{...paint.directionProps}
										style={[WRAP, paint.directionStyle]}
									>
										{item.label}
									</Text>
									<View className="shrink-0 flex-row items-baseline gap-1.5">
										<Text
											className={cx(
												"text-meta font-semibold tabular-nums",
												!paint.resolved && breach === "critical"
													? "text-danger"
													: !paint.resolved && breach === "warning"
														? "text-warning"
														: "text-ink",
											)}
											{...paint.directionProps}
											style={paint.directionStyle}
										>
											{maybeLtr(valueText, paint.rtl)}
										</Text>
										<BreachStatusCaption level={breach} paint={paint} />
									</View>
								</View>

								{/* Full-width 10px bar directly on surface with 1px hairline
								 * guide (omits solid sunken fill so all 59 palettes pass >= 3.05:1). */}
								<View style={{ direction: "ltr", height: 14 }}>
									<Svg aria-hidden width={width} height={14}>
										<Line
											x1={0}
											x2={width}
											y1={snap(12)}
											y2={snap(12)}
											stroke={paint.colors.hairline}
											strokeWidth={1}
										/>
										<Rect
											x={0}
											y={2}
											width={barW}
											height={10}
											rx={3}
											fill={fillColor}
										/>
										{domain.inScale.map((rule, rIndex) => {
											const tx = snap(
												Math.max(
													1,
													Math.min(width - 1, domain.xNorm(rule.value) * width),
												),
											);
											return (
												<Line
													key={`bt-${rIndex}`}
													x1={tx}
													x2={tx}
													y1={0}
													y2={14}
													stroke={thresholdColor(
														rule.level,
														paint.colors,
														paint.resolved,
													)}
													strokeWidth={thresholdStrokeWidth(rule.level)}
													strokeDasharray={thresholdDashArray(rule.level)}
												/>
											);
										})}
									</Svg>
								</View>
							</Pressable>

							{isActive ? (
								<VisualInFlowReadout
									content={{
										title: item.label,
										rows: [
											{
												color: fillColor,
												label:
													allThresholds.length > 0
														? t("mobile.team_bridge.alert.visual_current_label")
														: undefined,
												value: formatVisualValue(
													item.value,
													visual.unit,
													paint.locale,
													{ exact: true },
												),
											},
											...allThresholds.map((rule) => ({
												color: thresholdColor(
													rule.level,
													paint.colors,
													paint.resolved,
												),
												label: thresholdTierLabel(rule),
												value: formatThresholdExpression(
													rule,
													visual.unit,
													paint.locale,
													{ compact: false, includeOperator: true },
												),
											})),
										],
									}}
									paint={paint}
								/>
							) : null}
						</View>
					);
				})}
			</View>

			{visual.items.length > BAR_INLINE_LIMIT ? (
				<Text
					className="text-meta text-ink-muted"
					{...paint.directionProps}
					style={[WRAP, paint.directionStyle]}
				>
					{t("mobile.team_bridge.alert.visual_bar_showing_top", {
						shown: BAR_INLINE_LIMIT,
						total: visual.items.length,
					})}
				</Text>
			) : null}
		</View>
	);
}

/* -------------------------------------------------------------------------- */
/* 4. Metrics visual (Open hairline-divided KPI grid directly on surface)     */
/* -------------------------------------------------------------------------- */

function MetricsVisual({
	visual,
	paint,
}: {
	visual: TeamBridgeVisualMetrics;
	paint: VisualPaint;
}) {
	const formatDelta = (
		delta: number | undefined,
		unit: string | undefined,
		deltaLabel: string | undefined,
	): string | null => {
		if (delta === undefined && !deltaLabel) return null;
		const parts: string[] = [];
		if (delta !== undefined) {
			const sign = delta > 0 ? "+" : "";
			parts.push(
				`${sign}${formatVisualValue(delta, unit, paint.locale, { compact: true })}`,
			);
		}
		if (deltaLabel) parts.push(deltaLabel);
		return parts.join(" ");
	};

	// AX3 (>= LARGE_TEXT_SCALE): 1-column hairline-divided horizontal key-value list.
	if (paint.largeText) {
		return (
			<View className="min-w-0 gap-2">
				<VisualHeader
					title={visual.title}
					subtitle={visual.subtitle}
					window={visual.window}
					paint={paint}
				/>
				<View className="min-w-0">
					{visual.stats.map((stat, index) => {
						const unit = stat.unit ?? visual.unit;
						const valueText = formatVisualValue(stat.value, unit, paint.locale);
						const deltaText = formatDelta(stat.delta, unit, stat.delta_label);
						return (
							<View
								key={index}
								className={cx(
									"min-w-0 gap-0.5 py-2",
									index > 0 && "border-t border-hairline",
								)}
							>
								<View className="min-w-0 flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
									<Text
										className="min-w-0 shrink text-meta text-ink-muted"
										{...paint.directionProps}
										style={[WRAP, paint.directionStyle]}
									>
										{stat.label}
									</Text>
									<Text
										className={cx(
											"text-heading font-semibold tabular-nums",
											toneTextClass(stat.tone, paint.resolved),
										)}
										{...paint.directionProps}
										style={paint.directionStyle}
									>
										{maybeLtr(valueText, paint.rtl)}
									</Text>
								</View>
								{deltaText ? (
									<Text
										className="text-meta tabular-nums text-ink-muted"
										{...paint.directionProps}
										style={[WRAP, paint.directionStyle]}
									>
										{maybeLtr(deltaText, paint.rtl)}
									</Text>
								) : null}
							</View>
						);
					})}
				</View>
			</View>
		);
	}

	// 100-150% scale: open 2-column hairline-divided grid directly on `surface`.
	const rows: (typeof visual.stats)[] = [];
	for (let i = 0; i < visual.stats.length; i += 2) {
		rows.push(visual.stats.slice(i, i + 2));
	}

	return (
		<View className="min-w-0 gap-2">
			<VisualHeader
				title={visual.title}
				subtitle={visual.subtitle}
				window={visual.window}
				paint={paint}
			/>
			<View className="min-w-0">
				{rows.map((pair, rowIndex) => (
					<View
						key={rowIndex}
						className={cx(
							"min-w-0 flex-row",
							rowIndex > 0 && "mt-2.5 border-t border-hairline pt-2.5",
						)}
					>
						{pair.map((stat, colIndex) => {
							const unit = stat.unit ?? visual.unit;
							const valueText = formatVisualValue(
								stat.value,
								unit,
								paint.locale,
							);
							const deltaText = formatDelta(stat.delta, unit, stat.delta_label);
							return (
								<View
									key={colIndex}
									className={cx(
										"min-w-0 flex-1 gap-0.5",
										colIndex === 0 && pair.length > 1 && "pe-3",
										colIndex > 0 && "border-s border-hairline ps-3",
									)}
								>
									<Text
										className="text-meta text-ink-muted"
										{...paint.directionProps}
										style={[WRAP, paint.directionStyle]}
									>
										{stat.label}
									</Text>
									<Text
										className={cx(
											"text-heading font-semibold tabular-nums",
											toneTextClass(stat.tone, paint.resolved),
										)}
										{...paint.directionProps}
										style={paint.directionStyle}
									>
										{maybeLtr(valueText, paint.rtl)}
									</Text>
									{deltaText ? (
										<Text
											className="text-meta tabular-nums text-ink-muted"
											{...paint.directionProps}
											style={[WRAP, paint.directionStyle]}
										>
											{maybeLtr(deltaText, paint.rtl)}
										</Text>
									) : null}
								</View>
							);
						})}
					</View>
				))}
			</View>
		</View>
	);
}

/* -------------------------------------------------------------------------- */
/* Public Alert-Agnostic Components                                           */
/* -------------------------------------------------------------------------- */

export function BridgeVisual({
	visual,
	locale,
	resolved = false,
	compact = false,
	onLongPress,
	onActiveChange,
}: {
	visual: TeamBridgeVisual;
	locale: string;
	resolved?: boolean;
	compact?: boolean;
	onLongPress?: () => void;
	onActiveChange?: (active: boolean) => void;
}) {
	const theme = useTheme();
	const { effectiveScale } = useTextScale();
	const { style: directionStyle, ...directionProps } = useComposedDir();
	const rtl =
		directionProps.dir === "rtl" || directionStyle?.writingDirection === "rtl";

	const paint: VisualPaint = {
		colors: theme.active.colors,
		chart: theme.chart,
		isDark: theme.isDark,
		fontScale: effectiveScale,
		largeText: effectiveScale >= LARGE_TEXT_SCALE,
		locale,
		rtl,
		directionProps,
		directionStyle,
		resolved,
	};

	switch (visual.kind) {
		case "timeseries":
			return (
				<TimeseriesVisual
					visual={visual}
					paint={paint}
					compact={compact}
					onActiveChange={onActiveChange}
				/>
			);
		case "threshold":
			return visual.current_value !== undefined ? (
				<ThresholdBulletGaugeVisual
					visual={visual}
					paint={paint}
					onLongPress={onLongPress}
					onActiveChange={onActiveChange}
				/>
			) : (
				<ThresholdRuleOnlyVisual visual={visual} paint={paint} />
			);
		case "bar":
			return (
				<BarVisual
					visual={visual}
					paint={paint}
					onLongPress={onLongPress}
					onActiveChange={onActiveChange}
				/>
			);
		case "metrics":
			return <MetricsVisual visual={visual} paint={paint} />;
	}
}

export function BridgeVisualList({
	visuals,
	locale,
	resolved = false,
	inSunkenWell = false,
	onLongPress,
}: {
	visuals: readonly TeamBridgeVisual[];
	locale: string;
	resolved?: boolean;
	/** Set true when rendering folded visuals inside Zone 4's `bg-sunken` well so
	 * every visual still draws directly on `surface` (contrast floor >= 3.05:1). */
	inSunkenWell?: boolean;
	/** Forwarded to nested interactive `<Pressable>` visuals so long-press opens
	 * the message-actions sheet consistently across the card. */
	onLongPress?: () => void;
}) {
	const [activeIndex, setActiveIndex] = useState<number | null>(null);
	if (visuals.length === 0) return null;
	return (
		<View
			className={cx(
				inSunkenWell
					? "min-w-0 rounded-xs bg-surface p-2.5"
					: "mt-1 min-w-0 border-t border-hairline pt-3 pb-1",
				activeIndex !== null && "relative z-20",
			)}
		>
			{visuals.map((visual, index) => (
				<View
					key={`${visual.kind}-${visual.title}-${index}`}
					className={cx(
						"relative min-w-0",
						index > 0 && "mt-3 border-t border-hairline pt-3",
					)}
					style={{ zIndex: activeIndex === index ? 20 : 0 }}
				>
					<BridgeVisual
						visual={visual}
						locale={locale}
						resolved={resolved}
						compact={index > 0 || inSunkenWell}
						onLongPress={onLongPress}
						onActiveChange={(active) =>
							setActiveIndex((cur) =>
								active ? index : cur === index ? null : cur,
							)
						}
					/>
				</View>
			))}
		</View>
	);
}

export { formatVisualNumber };
