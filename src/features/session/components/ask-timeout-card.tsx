// biome-ignore-all lint/suspicious/noArrayIndexKey: the settled record's question list is regenerated whole on every render — a parsed detail, not an editable collection — so position IS the identity, the case React's own key docs exempt. A content-derived key would be recomputed every frame to produce the same value.
import { Clock } from "lucide-react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { TranscriptEntry } from "@/contracts";
import { askStateLine } from "@/features/session/asks";
import { DisclosureChevron } from "@/features/session/components/calm-receipt-disclosure";
import { TRACE_PRESS_WASH_CLASS } from "@/features/session/components/trace-rail";
import { t } from "@/i18n";
import { ROLE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { useComposedDir, useIsRTL } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";

import { AskIdFoot } from "./ask-id";

/** Strip the leading middle-dot prefix from `mobile.asks.urgent` (`"· Urgent"` / `"· فوری"`)
 *  when it sits beside a bordered pill rather than inline after plain text (D5). */
const LEADING_MIDDOT_RE = /^\s*·\s*/;

/**
 * Strictly extract trimmed non-empty question strings from `details.questions`,
 * accepting either plain strings or `{ question: string }` objects so malformed
 * or non-string entries never render `"[object Object]"` (MAJOR-4).
 */
export function extractTimeoutQuestions(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	for (const item of raw) {
		const text =
			typeof item === "string"
				? item
				: item !== null &&
						typeof item === "object" &&
						typeof (item as { question?: unknown }).question === "string"
					? (item as { question: string }).question
					: "";
		const trimmed = text.trim();
		if (trimmed.length > 0) out.push(trimmed);
	}
	return out;
}

/**
 * Bordered surface card for a timed-out ask (`entry.kind === "ask_timeout"`).
 *
 * Extracted from `AskResponseRow` so `ask-response-row.tsx` keeps its trace-rail
 * glyph-outside-pressable invariant for `ask_response` receipts, while timed-out
 * asks render on the design kit's `card/rest` surface (`rounded-md border
 * border-hairline bg-surface`, matching `AskCard` in `asks-sheet.tsx`) with
 * strictly on-scale spacing (`space.scale`: 4/8/12 pt — zero half-steps).
 */
export type AskTimeoutCardProps = {
	entry: TranscriptEntry;
	testID: string;
	/** Controlled open state (owned by `TranscriptList` so windowing and Find
	 *  preserve disclosures). Omit with `onToggle` for self-managed state. */
	open?: boolean;
	/** Called with the next open state on tap when controlled. */
	onToggle?: (open: boolean) => void;
};

export const AskTimeoutCard = ({
	entry,
	testID,
	open: controlledOpen,
	onToggle,
}: AskTimeoutCardProps) => {
	const [ownOpen, setOwnOpen] = useState(false);
	const [pressed, setPressed] = useState(false);
	const [hovered, setHovered] = useState(false);
	const warningInk = useTokenColor("warning");
	const composedDir = useComposedDir();
	const isRtl = useIsRTL();
	const open = controlledOpen ?? ownOpen;
	const toggle = (next: boolean) => {
		if (controlledOpen !== undefined && onToggle !== undefined) {
			onToggle(next);
			return;
		}
		setOwnOpen(next);
	};

	const status = String(entry.details.status || "timed_out");
	const line = askStateLine({ status, delivered: true }, 0);
	const timeoutSummary = entry.text.trim() || line.text;
	const askQuestions = extractTimeoutQuestions(entry.details.questions);
	const headQuestion = askQuestions[0] ?? "";
	const told = String(entry.details.text || "");
	const trimmedTold = told.trim();
	// Suppress the disclosure when the model notice is blank or identical to the
	// already-visible timeout summary (MINOR-2: no duplicate disclosure body).
	const hasTold = trimmedTold !== "" && trimmedTold !== timeoutSummary;
	const askId = String(entry.details.ask_id ?? "").trim();
	const hasFooter = hasTold || askId !== "";
	const urgentLabel =
		entry.details.urgent === true
			? t("mobile.asks.urgent").replace(LEADING_MIDDOT_RE, "")
			: "";
	const toggleLabel = open
		? t("mobile.session.user_message.show_less")
		: t("mobile.session.user_message.show_more");

	return (
		<View
			className={cx(
				"gap-2 rounded-md border border-hairline bg-surface",
				// Tighten bottom padding when a TOUCH_FLOOR footer sits at the bottom
				// (its 44/48 pt hit box already provides visual bottom breathing room; D3).
				hasFooter ? "px-3 pt-3 pb-1" : "p-3",
			)}
			testID={testID}
		>
			{/* Timed-out status indicator: warning badge (Clock icon + localized chip
			 *  word, never colour alone) plus the formatted timeout summary. */}
			<View role={ROLE.status} className="gap-1">
				<View className="flex-row flex-wrap items-center gap-2">
					{/* On-scale vertical padding: `py-1` LTR and `py-2` RTL so Urdu
					 *  Nastaliq ascenders/descenders never clip inside the border (D1). */}
					<View
						className={cx(
							"flex-row items-center gap-1 self-start rounded-sm border border-warning-border bg-warning-wash px-2",
							isRtl ? "py-2" : "py-1",
						)}
					>
						<Clock size={14} color={warningInk} aria-hidden />
						<Text className="text-meta text-warning" {...composedDir}>
							{t("mobile.asks.chip.timed_out")}
						</Text>
					</View>
					{urgentLabel !== "" ? (
						<Text
							className="text-meta font-medium text-warning"
							{...composedDir}
						>
							{urgentLabel}
						</Text>
					) : null}
				</View>
				{/* Omit `composedDir` on the English wire summary so trailing
				 *  parenthetical punctuation like `(ask a-745e)` is not bidi-mangled
				 *  under Urdu RTL (MINOR-1). */}
				{timeoutSummary !== "" ? (
					<Text className="text-start text-trace text-ink-muted">
						{timeoutSummary}
					</Text>
				) : null}
			</View>

			{/* Questions asked, when the wire populated `details.questions`; cleanly
			 *  omitted on older cores. `composedDir` keeps ordinals and questions
			 *  co-aligned on the RTL start edge for both Urdu and English prompts (D2). */}
			{askQuestions.length > 0 ? (
				<View className="gap-1">
					{askQuestions.map((questionText, index) => (
						<View key={index} className="flex-row items-baseline gap-2">
							{askQuestions.length > 1 ? (
								<Text
									className="shrink-0 font-mono text-mono-sm text-ink-dim tabular-nums"
									{...composedDir}
								>
									{`${index + 1}/${askQuestions.length}`}
								</Text>
							) : null}
							<Text
								className="min-w-0 flex-1 text-start text-body-read font-medium text-ink"
								{...composedDir}
							>
								{/* FSI/PDI isolates Latin questions under RTL paragraph alignment so
								 *  trailing `?` stays natural while text stays adjacent to `1/2` (D2). */}
								{isRtl ? `\u2068${questionText}\u2069` : questionText}
							</Text>
						</View>
					))}
				</View>
			) : null}

			{/* Card footer: disclosure toggle flush on the start rail (no `px-1` or
			 *  `flex-1`, D3) and copyable `AskIdFoot` as non-nested TOUCH_FLOOR siblings. */}
			{hasTold && askId !== "" ? (
				<View className="flex-row items-center justify-between gap-2">
					<Pressable
						accessibilityRole={ROLE.button}
						accessibilityLabel={
							headQuestion.length > 0
								? `${toggleLabel}, ${headQuestion}`
								: `${toggleLabel}, ${timeoutSummary}`
						}
						accessibilityState={{ expanded: open }}
						aria-expanded={open}
						onPress={() => toggle(!open)}
						onPressIn={() => setPressed(true)}
						onPressOut={() => setPressed(false)}
						onHoverIn={() => setHovered(true)}
						onHoverOut={() => setHovered(false)}
						style={{ minHeight: TOUCH_FLOOR }}
						className={cx(
							"min-w-0 shrink flex-row items-center gap-2 rounded-sm web:hover:bg-row-hover web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent",
							(pressed || hovered) && TRACE_PRESS_WASH_CLASS,
						)}
					>
						<Text
							className={cx(
								"min-w-0 shrink text-trace text-ink-muted",
								isRtl && "py-2",
							)}
							numberOfLines={1}
							ellipsizeMode="tail"
							{...composedDir}
						>
							{toggleLabel}
						</Text>
						<DisclosureChevron open={open} />
					</Pressable>
					<AskIdFoot askId={askId} />
				</View>
			) : hasTold ? (
				<Pressable
					accessibilityRole={ROLE.button}
					accessibilityLabel={
						headQuestion.length > 0
							? `${toggleLabel}, ${headQuestion}`
							: `${toggleLabel}, ${timeoutSummary}`
					}
					accessibilityState={{ expanded: open }}
					aria-expanded={open}
					onPress={() => toggle(!open)}
					onPressIn={() => setPressed(true)}
					onPressOut={() => setPressed(false)}
					onHoverIn={() => setHovered(true)}
					onHoverOut={() => setHovered(false)}
					style={{ minHeight: TOUCH_FLOOR }}
					className={cx(
						"max-w-full self-start flex-row items-center gap-2 rounded-sm web:hover:bg-row-hover web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent",
						(pressed || hovered) && TRACE_PRESS_WASH_CLASS,
					)}
				>
					<Text
						className={cx(
							"min-w-0 shrink text-trace text-ink-muted",
							isRtl && "py-2",
						)}
						numberOfLines={1}
						ellipsizeMode="tail"
						{...composedDir}
					>
						{toggleLabel}
					</Text>
					<DisclosureChevron open={open} />
				</Pressable>
			) : askId !== "" ? (
				<AskIdFoot askId={askId} />
			) : null}

			{/* Expanded notice well: no unlocalized English micro-heading (D6). */}
			{open && hasTold ? (
				<View className="mb-2 rounded-sm bg-sunken px-3 py-2">
					<Text className="whitespace-pre-wrap text-body-sm text-ink-muted">
						{told}
					</Text>
				</View>
			) : null}
		</View>
	);
};
