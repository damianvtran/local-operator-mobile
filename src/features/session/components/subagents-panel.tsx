import { useState } from "react";

import { Pressable, ScrollView, Text, View } from "react-native";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import { agentRoleLabel } from "@/features/session/agent-role-label";
import { SegmentedTextRow } from "@/features/session/components/segmented-text-row";
import { compactClauses, rosterBody } from "@/features/session/panels";
import type {
	SubagentProjection,
	SubagentRowView,
} from "@/features/session/projection";
import { rosterSubtitleRuns } from "@/features/session/summary-segments";
import {
	CONTROL,
	ROLE,
	SURFACE,
	state,
	subagentRowSubtitleId,
} from "@/ui/a11y";
import { cx } from "@/ui/variants";

/**
 * The subagent roster (`docs/design/components.md` § 17).
 *
 * The header's summary row is **never dimmed**: a roster's failure count is the
 * one thing on this panel that must stay legible while the panel is quiet, and
 * dimming it is how a failed child goes unnoticed.
 *
 * Nesting is carried by INDENTATION, not by a card inside a card — a card inside a
 * card inside a panel on a 390-wide screen leaves about 300 pt of text. The depth
 * comes from `SubagentRowView.depth`, capped at four steps so a deep chain cannot
 * squeeze the label off a 320 px screen.
 */
export type SubagentsPanelProps = {
	subagents: SubagentProjection;
	open: boolean;
	onToggle: () => void;
	/** Tapping a child opens its own route. */
	onOpenAgent: (jobId: string) => void;
	/** The viewport the panel is inside, so its roster body is bounded by a SHARE of
	 *  the screen rather than by a constant (design round 2, D11/D12). */
	viewportHeight: number;
	/** Short landscape: the clauses share the summary line, in URGENCY order and (while
	 *  collapsed) attention-only, and the opened body is a plain column of whole rows
	 *  with NO scroller of its own — the secondary region owns the one scroll, so a
	 *  thumb never has to choose between two nested scrollers. */
	compact?: boolean;
	testID: string;
};

/** The deepest indentation the layout can afford. Beyond this a chain is a
 *  diagnostic, not a tree the reader is following by eye. */
const MAX_DEPTH_INDENT = 4;

/** One padding role per depth, from the spacing scale rather than from a computed
 *  pixel value: a raw `paddingLeft` would be the one geometry value in this file
 *  outside the token system, and the kit's rule is that spacing goes through the
 *  generated roles (`docs/design/components.md` § 22). The steps are 12 pt apart,
 *  which is the smallest separation that still reads as a hierarchy on a phone. */
const DEPTH_INDENT_CLASSES = [
	"ps-4",
	"ps-7",
	"ps-10",
	"ps-13",
	"ps-16",
] as const;

const indentClass = (depth: number): string =>
	DEPTH_INDENT_CLASSES[Math.min(depth, MAX_DEPTH_INDENT)] ?? "ps-4";

/** Subtitle runs are derived at render time rather than in `subagentRowView`, so
 *  pure projection output stays locale-independent and no memoised projection can
 *  strand a stale language. Custom `agent` names pass through unchanged, an empty
 *  `effort` never leaves a separator, and role/effort are separate atomic runs so
 *  `TUI` never merges with `high` and custom slugs share the page's leading edge. */
const rowSubtitleRuns = (row: SubagentRowView) =>
	rosterSubtitleRuns({
		roleLabel: agentRoleLabel(row.agent),
		effort: row.effort,
	});

export const SubagentsPanel = ({
	subagents,
	open,
	onToggle,
	onOpenAgent,
	viewportHeight,
	compact = false,
	testID,
}: SubagentsPanelProps) => {
	/* Localized role labels in row subtitles read `t()` at render time: subscribe
	 * to language frames (before the `subagents.empty` early return) so a live
	 * locale switch repaints open rosters under memoised parents. */
	useLocaleFrame();
	/* Every row's measured height (indexed by row position), not row 0 alone: rows
	 * can differ in height at large text scales or before single-line ellipsis
	 * settles, and a cap computed from row 0 cut row 4 to a 32 % glyph fragment
	 * (design round 1, D3). Passing per-row heights lets `rosterBody` set the cap
	 * to an exact cumulative row boundary. */
	const [rowHeights, setRowHeights] = useState<readonly number[]>([]);
	if (subagents.empty) return null;
	/* The summary's words and counts come from `projectSubagents`, which owns the
	 * one table keyed by every wire status: a status this panel has never heard of
	 * is a typecheck failure there rather than a clause missing here. */
	const body = rosterBody({
		viewportHeight,
		rowCount: subagents.rows.length,
		rowHeights,
	});

	/* Compact: urgency-ordered and attention-only, open or closed (`compactClauses`):
	 *  opened, the body's rows already carry every child's own status, so repeating
	 *  all six clauses in the header only wrapped it to three lines and pushed the
	 *  first row under the fold. The accessible name below is built from
	 *  `subagents.clauses`, so every status stays announced whatever the header paints. */
	const shownClauses = compact
		? compactClauses(subagents.clauses, false)
		: subagents.clauses;
	const clauseTexts = shownClauses.map((clause) => (
		<Text
			key={clause.status}
			className={`shrink-0 text-meta ${clause.inkClass}`}
		>
			{clause.count} {clause.word}
		</Text>
	));

	return (
		<View className="border-t border-hairline" testID={testID}>
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={`Subagents, ${subagents.totalLabel}, ${subagents.clauses
					.map((clause) => `${clause.count} ${clause.word}`)
					.join(", ")}`}
				accessibilityState={state({ expanded: open })}
				onPress={onToggle}
				testID={CONTROL.subagentsDisclosure}
			>
				{/* TWO ROWS in one container, at every scale and on every device (design pass
				    `fix/hero-tables-strips` §2.2). The clause block gets the row's full content
				    width — before, it was `flex-1` BESIDE the label, so the six clauses were
				    confined to `row − label − caret` and wrapped AROUND the label: on the 320 pt
				    floor clause line 1 rendered above the label and clause line 3 below it, with
				    the caret riding the middle (D2/D3). The label line is `items-start`, so the
				    caret tracks the FIRST line even when the label itself wraps at 200 %; the
				    clauses wrap under their own line and never around anything. The 125 % `stacked`
				    branch is DELETED with this shape: layout must not change by device or scale,
				    and one structure at 100 % and 200 % is the reason to prefer it over a
				    fit-conditional stack. `gap-x-3` is the between-components tier for side-by-side
				    clauses; `gap-y-1` keeps wrapped clause lines reading as one block. */}
				<View className="min-h-11 gap-y-1 px-4 py-2">
					<View className="flex-row items-start gap-2">
						<View
							className={
								compact
									? "min-w-0 flex-1 flex-row flex-wrap items-center gap-x-2 gap-y-1"
									: "min-w-0 flex-1 flex-row flex-wrap items-center gap-2"
							}
						>
							<Text className="text-mono-sm text-ink-dim">subagents</Text>
							<Text className="text-mono-sm text-ink-muted">
								{subagents.totalLabel}
							</Text>
							{compact ? clauseTexts : null}
						</View>
						<Text className="text-meta text-ink-dim" aria-hidden>
							{open ? "▾" : "▸"}
						</Text>
					</View>
					{compact ? null : (
						<View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
							{clauseTexts}
						</View>
					)}
				</View>
			</Pressable>
			{open ? (
				<ScrollView
					// A whole number of rows, capped by a share of the viewport: the fixed
					// 256 pt body pushed the composer off a 568 pt screen (D11) and cut the
					// sixth row into a lone glyph (D12). In compact the cap and the scroll
					// move to the secondary region (one scroll owner, no nested scroller),
					// and this stays a ScrollView so the tree does not change shape — and
					// remount — when the device rotates.
					style={compact ? undefined : { maxHeight: body.maxHeight }}
					scrollEnabled={!compact}
					testID={SURFACE.subagentsBody}
				>
					{subagents.rows.map((row, index) => (
						<Pressable
							key={row.jobId}
							accessibilityRole={ROLE.button}
							accessibilityLabel={`${row.label}, ${row.status}`}
							onPress={() => onOpenAgent(row.jobId)}
							testID={row.testID}
						>
							<View
								onLayout={(event) => {
									/* Sub-pixel precision, and bail out on an unchanged value so
									 * measuring never loops a render. */
									const height =
										Math.round(event.nativeEvent.layout.height * 100) / 100;
									setRowHeights((prev) => {
										if (prev[index] === height) return prev;
										const next = prev.slice();
										next[index] = height;
										return next;
									});
								}}
								className={cx(
									"min-h-11 flex-row items-start gap-2 py-2 pe-4",
									indentClass(row.depth),
								)}
							>
								<Text
									className={cx("w-5 text-mono-sm", row.inkClass)}
									aria-hidden
								>
									{row.glyph}
								</Text>
								<View className="min-w-0 flex-1">
									<Text className="text-body-sm text-ink" numberOfLines={1}>
										{row.label}
									</Text>
									<SegmentedTextRow
										runs={rowSubtitleRuns(row)}
										className="text-meta text-ink-dim"
										textClassName="text-meta text-ink-dim"
										testID={subagentRowSubtitleId(row.testID)}
									/>
									{/* The running marker `07-subagent-drilldown` asserts by name. It is a
									    sibling of the label rather than a wrapper, so it adds no geometry. */}
									{row.status === "running" ? (
										<View testID={SURFACE.subagentRunning} aria-hidden />
									) : null}
								</View>
								{/* `elapsed === null` renders NOTHING — no clock, not `0s`: a roster with
								    no age for a child must not invent one. */}
								{row.elapsed !== null ? (
									<Text className="shrink-0 text-mono-sm text-ink-dim tabular-nums">
										{row.elapsed}
									</Text>
								) : null}
							</View>
						</Pressable>
					))}
				</ScrollView>
			) : null}
			{/* The cue: a bounded scroller whose last visible row is whole still has to
			    say that more is below, or the reader counts five rows against a summary
			    that promised six. */}
			{open && !compact && body.hiddenRows > 0 ? (
				<Text className="px-4 pb-1 text-meta text-ink-dim">
					+{body.hiddenRows} more
				</Text>
			) : null}
		</View>
	);
};
