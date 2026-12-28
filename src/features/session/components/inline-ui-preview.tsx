// biome-ignore-all lint/suspicious/noArrayIndexKey: a decoded payload replaces the whole matrix; positions identify cells even when labels repeat.
import { createContext, useContext, useState } from "react";
import {
	Platform,
	Pressable,
	ScrollView,
	Text,
	type TextStyle,
	View,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import {
	formatExact,
	type PlotChart,
	withUnit,
} from "@/features/session/inline-chart-model";
import {
	type InlineImageGrid as InlineImageGridPayload,
	imageGridBasename,
} from "@/features/session/inline-image-grid-schema";
import type {
	InlineReply,
	InlineUi,
	Timeline,
} from "@/features/session/inline-ui-parts";
import { activeLocale, type TextDirection, t } from "@/i18n";
import { useTokenColor } from "@/ui/appearance";
import { TEXT_END_CLASS, useDirection } from "@/ui/direction";
import { HORIZONTAL_SCROLL_PROPS } from "@/ui/horizontal-scroll";
import { lineBoxPt } from "@/ui/text-scale";
import { useTextScale } from "@/ui/text-scale-provider";
import { InlineChartPlot } from "./inline-chart";

/** A numeric cell of a chart's data table, kept as a number so the table can
 * format it like the tooltip does (Q5); `rows` keeps the authored text for
 * plain-text copy. */
type Measure = { value: number; unit?: string };

export type InlineUiData = {
	title: string;
	header?: string[];
	rows: string[][];
	measures?: (Measure | null)[][];
	chart?: PlotChart;
	reply?: InlineReply;
	imageGrid?: InlineImageGridPayload;
	timeline?: Timeline;
};

const cell = (value: string | number | null) =>
	value === null ? "—" : String(value);
// Exact as authored. `withUnit` applies the shared spacing rule (§2 Units):
// "42%" and "21.5°C" stay tight, every other unit takes one space.
const measure = (value: number, unit?: string) => withUnit(String(value), unit);

export function inlineUiData(value: InlineUi): InlineUiData {
	const { title } = value;
	switch (value.type) {
		case "actions":
		case "preferences":
			// Selection/copy gets the authored choices, not the reader's private
			// edits. Only the live session host can make these parts interactive.
			return {
				title,
				reply: value,
				rows: [
					...(value.description ? [[value.description]] : []),
					...(value.type === "actions"
						? value.items.map((item) =>
								[
									item.label,
									item.description,
									item.prompt ?? item.target,
								].filter((s): s is string => !!s),
							)
						: value.fields.map((field) => [
								field.label,
								...(field.kind === "text"
									? [field.placeholder ?? ""]
									: field.options),
							])),
				],
			};
		case "image_grid":
			// Plain-text copy carries title + (label, src) rows; the renderer mounts
			// InlineImageGrid from `imageGrid` instead of a data table or plot.
			return {
				title,
				imageGrid: value,
				rows: value.images.map((item) => [
					item.label ?? imageGridBasename(item.src),
					item.src,
				]),
			};
		case "table":
		case "spreadsheet":
			return {
				title,
				header: value.columns,
				rows: value.rows.map((row) => row.map(cell)),
			};
		case "heatmap":
			// §4: heatmaps are charts now — cells are marks, exact values sit in
			// the Chart data table like every other chart.
			return {
				title,
				chart: value,
				header: ["", ...value.columns],
				rows: value.rows.map((row, index) => [
					value.rowLabels[index] ?? "",
					...row.map((n) => (n === null ? cell(n) : measure(n, value.unit))),
				]),
				measures: value.rows.map((row) => [
					null,
					...row.map((n) =>
						n === null ? null : { value: n, unit: value.unit },
					),
				]),
			};
		case "scatter":
			return {
				title,
				chart: value,
				header: [value.xLabel, value.yLabel],
				rows: value.data.map((point) => point.map(cell)),
				measures: value.data.map((point) => point.map((n) => ({ value: n }))),
			};
		case "series":
			return {
				title,
				chart: value,
				header: ["", ...value.series.map(({ label }) => label)],
				// Preview original values, not percent/stack transformations. Dual-axis
				// values keep their own units rather than sharing a misleading scale.
				rows: value.labels.map((label, i) => [
					label,
					...value.series.map(({ values, axis }) => {
						const n = values[i];
						const unit =
							axis === "right" && value.mode === "dual"
								? value.rightUnit
								: value.unit;
						return n === undefined ? "" : measure(n, unit);
					}),
				]),
				measures: value.labels.map((_, i) => [
					null,
					...value.series.map(({ values, axis }) => {
						const n = values[i];
						const unit =
							axis === "right" && value.mode === "dual"
								? value.rightUnit
								: value.unit;
						return n === undefined ? null : { value: n, unit };
					}),
				]),
			};
		case "timeline":
			// Like image_grid, no `header` and no `chart` here: Markdown's rich
			// parts memo has no locale dependency, so a t() header built here
			// would go stale on a live locale frame. The open table builds its
			// localized header after useLocaleFrame() and plain-text copy stays
			// clean `title\ndate\tlabel[\tdescription]` TSV.
			return {
				title,
				timeline: value,
				rows: value.events.map((event) =>
					event.description?.trim()
						? [event.date, event.label, event.description.trim()]
						: [event.date, event.label],
				),
			};
		default:
			return {
				title,
				chart: value,
				rows: value.data.map(([label, n]) => [label, measure(n, value.unit)]),
				measures: value.data.map(([, n]) => [
					null,
					{ value: n, unit: value.unit },
				]),
			};
	}
}

export const inlineUiPlainText = ({ title, header, rows }: InlineUiData) =>
	[
		title,
		...(header ? [header.join("\t")] : []),
		...rows.map((row) => row.join("\t")),
	].join("\n");

// A chart can also render outside a scrolling transcript (e.g. the visual
// fixture); only the host that owns the scroll offset handles the resize.
export const ChartDataResizeContext = createContext<(() => void) | null>(null);

function ChartDisclosure({
	chart,
	data,
}: {
	chart: PlotChart;
	data: InlineUiData;
}) {
	return <InlineDataDisclosure data={data} chart={chart} />;
}

function TimelineDisclosure({
	timeline,
	data,
}: {
	timeline: Timeline;
	data: InlineUiData;
}) {
	return <InlineDataDisclosure data={data} timeline={timeline} />;
}

function InlineDataDisclosure({
	data,
	chart,
	timeline,
}: {
	data: InlineUiData;
	chart?: PlotChart;
	timeline?: Timeline;
}) {
	const [expanded, setExpanded] = useState(false);
	const markReaderResize = useContext(ChartDataResizeContext);
	const ink = useTokenColor("ink-muted");
	// Transcript rows are memoized: subscribe here so the label, plot and open
	// table update together without re-keying the row, closing the data, or
	// moving focus.
	useLocaleFrame();
	const isTimeline = timeline !== undefined;
	const label = isTimeline
		? t("mobile.session.timeline_data")
		: t("mobile.session.inline_chart_data");
	const emphasisRows = timeline
		? (() => {
				const highlights = new Set(
					(timeline.highlight ?? []).map((label) => label.trim()),
				);
				return timeline.events.flatMap((event, index) =>
					highlights.has(event.label.trim()) ? [index] : [],
				);
			})()
		: undefined;
	return (
		<>
			{chart ? <InlineChartPlot chart={chart} locale={activeLocale()} /> : null}
			{timeline ? <TimelineRail value={timeline} /> : null}
			{/* Secondary detail stays local to the figure, not a modal. Selection
			 * still copies exact data even before this disclosure is opened. */}
			{/* §6: collapsed by default; hover/tap on the plot gives any single
			 * value, so the exact table stays one tap away instead of doubling
			 * the figure's height. The 44 pt row keeps the touch floor. */}
			<Pressable
				accessibilityRole="button"
				accessibilityLabel={`${label} · ${data.title}`}
				aria-expanded={expanded}
				className="mt-1 min-h-11 flex-row items-center gap-1 self-start rounded-sm border border-transparent active:bg-row-hover web:focus-visible:border-accent"
				onPress={() => {
					markReaderResize?.();
					setExpanded((open) => !open);
				}}
			>
				<Text className="shrink text-meta text-ink-muted">{label}</Text>
				<Svg aria-hidden width={16} height={16} viewBox="0 0 16 16">
					<Path
						d={expanded ? "M4 10l4-4 4 4" : "M4 6l4 4 4-4"}
						fill="none"
						stroke={ink}
						strokeWidth={1.5}
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</Svg>
			</Pressable>
			{expanded ? (
				isTimeline ? (
					<InlineUiGrid
						data={{
							...data,
							header: [
								t("mobile.session.timeline_date"),
								t("mobile.session.timeline_event"),
								t("mobile.session.timeline_details"),
							],
						}}
						textColumns
						emphasisRows={emphasisRows}
					/>
				) : (
					<InlineUiGrid data={data} chart />
				)
			) : null}
		</>
	);
}

/**
 * D1: block alignment must follow the PAGE's inline-start (beside the rail and
 * inside a text column), while each value's bidi base stays its own so numeric
 * ranges like "1848–1914" never reverse and Latin labels on an RTL page still
 * read left-to-right. Web needs an explicit physical CSS `text-align` because
 * `text-align: start` resolves against `<Text dir="auto">`'s own direction (so a
 * numeric date under an RTL page would align left). On native, RN swaps
 * `left`/`right` under an RTL layoutDirection (RCTAttributedTextUtils.mm:198-205,
 * direction.tsx TEXT_END_CLASS), so native `"left"` lands on physical left
 * under LTR layout and physical right under RTL layout. `dir` and
 * `writingDirection` are deliberately NOT set: setting either to the page
 * direction would change the bidi base of numeric ranges (iOS reads base from
 * `writingDirection` alone, direction.tsx:181-190).
 */
export const timelineInlineStartStyle = (
	direction: TextDirection,
	isWeb: boolean,
): TextStyle => ({
	textAlign: isWeb && direction === "rtl" ? "right" : "left",
});

function TimelineRail({ value }: { value: Timeline }) {
	const { effectiveScale } = useTextScale();
	const direction = useDirection();
	const alignStyle = timelineInlineStartStyle(direction, Platform.OS === "web");
	const highlights = new Set(
		(value.highlight ?? []).map((label) => label.trim()),
	);
	// Centres the 12px dot box on the text-meta first line box at any dynamic
	// type scale without a physical edge property.
	const dotMarginTop = Math.max(0, lineBoxPt("meta", effectiveScale) / 2 - 6);
	return (
		<View>
			{value.events.map((event, index) => {
				const last = index === value.events.length - 1;
				const highlighted = highlights.has(event.label.trim());
				const description = event.description?.trim();
				return (
					// Explicit page-start textAlign + unset dir/writingDirection lets each
					// string keep its own bidi base while its block aligns beside the rail.
					<View key={index} className="flex-row items-stretch gap-3">
						<View
							aria-hidden
							accessibilityElementsHidden
							className="w-4 shrink-0 flex-col items-center self-stretch"
						>
							<View
								className="size-3 items-center justify-center"
								style={{ marginTop: dotMarginTop }}
							>
								<View
									className={
										highlighted
											? "size-3 rounded-full bg-accent"
											: "size-2 rounded-full bg-ink-muted"
									}
								/>
							</View>
							{last ? null : <View className="mt-1 w-px flex-1 bg-hairline" />}
						</View>
						<View className={`min-w-0 flex-1${last ? "" : " pb-5"}`}>
							<Text
								style={alignStyle}
								className={`text-meta text-ink-muted ${highlighted ? "font-semibold text-ink" : ""}`}
							>
								{event.date}
							</Text>
							<Text
								style={alignStyle}
								className={`mt-0.5 text-body-sm ${highlighted ? "font-semibold text-accent" : "font-medium text-ink"}`}
							>
								{event.label}
							</Text>
							{description ? (
								<Text
									className="mt-1 text-body-sm text-ink-muted"
									style={alignStyle}
								>
									{description}
								</Text>
							) : null}
						</View>
					</View>
				);
			})}
		</View>
	);
}

export function InlineUiPreview({ data }: { data: InlineUiData }) {
	// image_grid parts are rendered by Markdown via its lazy InlineImageGrid
	// boundary (keeps expo-image out of chart/table-only Markdown hosts).
	// Timelines sit directly on the message ground with a vertical rail that
	// mirrors to inline-start in RTL; only their optional table scrolls sideways.
	if (data.timeline)
		return (
			<View className="py-2">
				<Text
					accessibilityRole="header"
					className="mb-1 text-body-lg font-medium text-ink"
				>
					{data.title}
				</Text>
				<TimelineDisclosure timeline={data.timeline} data={data} />
			</View>
		);
	// Charts (heatmaps included, §4) sit directly on the message ground (§1):
	// no card, border or fill, so nothing reads as an opaque slab and the plot
	// uses the full width. Tables keep their sunken card as before.
	if (data.chart)
		return (
			<View className="py-2">
				<Text
					accessibilityRole="header"
					className="mb-1 text-body-lg font-medium text-ink"
				>
					{data.title}
				</Text>
				<ChartDisclosure chart={data.chart} data={data} />
			</View>
		);
	return (
		<View className="rounded-sm border border-hairline bg-sunken">
			<Text
				accessibilityRole="header"
				className="px-3 py-2 text-body-lg font-medium text-ink"
			>
				{data.title}
			</Text>
			<InlineUiGrid data={data} />
		</View>
	);
}

function InlineUiGrid({
	data,
	chart = false,
	textColumns = false,
	emphasisRows,
}: {
	data: InlineUiData;
	/** Chart data table (§6): 28 px rows, values right-aligned. */
	chart?: boolean;
	/** Timeline data table: natural start alignment and wider prose columns. */
	textColumns?: boolean;
	emphasisRows?: readonly number[];
}) {
	const { header, rows, measures } = data;
	const locale = activeLocale();
	const direction = useDirection();
	// textColumns holds prose/dates beside an inline-start header, not numbers
	// aligned to TEXT_END_CLASS: pin page inline-start while leaving bidi base auto.
	const textAlignProps = textColumns
		? {
				style: timelineInlineStartStyle(direction, Platform.OS === "web"),
			}
		: {};
	const columnClass = (index: number) =>
		textColumns
			? `${index === 0 ? "w-28" : index === 1 ? "w-40" : "w-56"} min-h-7 px-2 py-1.5`
			: chart
				? "min-h-7 w-28 justify-center px-2"
				: "w-28 px-2 py-1";
	// Category first, then values: only numeric value columns align to the end;
	// text/prose columns never take TEXT_END_CLASS. The table follows the
	// reading direction (it is not pinned LTR like the plot).
	const align = (j: number) =>
		!textColumns && chart && j > 0 ? TEXT_END_CLASS : "";
	return (
		<ScrollView horizontal {...HORIZONTAL_SCROLL_PROPS}>
			<View>
				{header ? (
					<View className="flex-row border-b border-hairline">
						{header.map((label, index) => (
							<Text
								key={index}
								{...textAlignProps}
								className={`${columnClass(index)} ${align(index)} text-body-sm font-medium text-ink`}
							>
								{label}
							</Text>
						))}
					</View>
				) : null}
				{rows.map((row, i) => (
					<View key={i} className="flex-row border-b border-hairline">
						{row.map((authored, j) => {
							// Q5: the same grouped exact format as the tooltip.
							const m = chart ? measures?.[i]?.[j] : undefined;
							const text = m
								? withUnit(formatExact(m.value, locale), m.unit)
								: authored;
							const label = header?.[j];
							return (
								<View key={j} className={columnClass(j)}>
									<Text
										{...textAlignProps}
										accessibilityLabel={label ? `${label}: ${text}` : undefined}
										className={`${align(j)} text-body-sm tabular-nums text-ink${emphasisRows?.includes(i) ? " font-semibold" : ""}`}
									>
										{text}
									</Text>
								</View>
							);
						})}
					</View>
				))}
			</View>
		</ScrollView>
	);
}
