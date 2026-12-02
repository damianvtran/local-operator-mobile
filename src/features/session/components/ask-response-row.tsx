// biome-ignore-all lint/suspicious/noArrayIndexKey: the settled record's question list is regenerated whole on every render — a parsed detail, not an editable collection — so position IS the identity, the case React's own key docs exempt. A content-derived key would be recomputed every frame to produce the same value.
import { Clock } from "lucide-react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { TranscriptEntry } from "@/contracts";
import {
	answeredPairs,
	askStateLine,
	askToneInk,
} from "@/features/session/asks";
import { DisclosureChevron } from "@/features/session/components/calm-receipt-disclosure";
import {
	TRACE_BAR_PAD_CLASS,
	TRACE_COLUMN_GAP_CLASS,
	TRACE_EXPANDED_INDENT_CLASS,
	TRACE_GLYPH_BOX_CLASS,
	TRACE_GLYPH_ROW_CLASS,
	TRACE_GLYPH_SLOT_CLASS,
	TRACE_PRESS_WASH_CLASS,
	TRACE_PRESSABLE_BESIDE_GLYPH_CLASS,
	TRACE_TEXT_RAIL_INSET_CLASS,
} from "@/features/session/components/trace-rail";
import { t } from "@/i18n";
import { ROLE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { useComposedDir, useIsRTL } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";

import { AnsweredValues } from "./answered-values";
import { AskIdFoot } from "./ask-id";

/**
 * The ask response card — a settled ask's record in the transcript
 * (`ask_response` for answered / late / declined, `ask_timeout` for the
 * deadline), design §4/§5.
 *
 * TWO TREATMENTS BY KIND:
 *
 *  - `ask_response`: quiet trace-rail disclosure (glyph, one line, Q&A behind
 *    tap), NOT the pending card's accent frame — a settled answer is a record,
 *    not an open decision.
 *  - `ask_timeout`: bordered surface card (`card/rest` tokens: `rounded-md
 *    border border-hairline bg-surface p-3`, matching `AskCard` in
 *    `asks-sheet.tsx`) with an unmistakable warning-toned timed-out badge
 *    (`Clock` icon + localized `mobile.asks.chip.timed_out`, never colour
 *    alone), timeout summary, question text(s) when carried by the wire
 *    (gracefully omitted on older cores), optional expandable disclosure for
 *    what the agent was told (`details.text`), and `<AskIdFoot>` in the footer.
 *    The bordered card keeps a timed-out ask visually distinct from plain
 *    trace lines so the reader sees immediately that a question elapsed
 *    unanswered and the agent moved on.
 */
export type AskResponseRowProps = {
	entry: TranscriptEntry;
	testID: string;
	/** Controlled open state (owned by `TranscriptList` so windowing and Find
	 *  preserve disclosures). Omit with `onToggle` for self-managed state. */
	open?: boolean;
	/** Called with the next open state on tap when controlled. */
	onToggle?: (open: boolean) => void;
};

const GLYPH: Record<string, string> = {
	answered: "✓",
	late: "✓",
	declined: "✕",
	timed_out: "!",
};

export const AskResponseRow = ({
	entry,
	testID,
	open: controlledOpen,
	onToggle,
}: AskResponseRowProps) => {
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

	const timeout = entry.kind === "ask_timeout";
	const status = String(
		entry.details.status || (timeout ? "timed_out" : "answered"),
	);
	/* The state line's inputs, from the details the fold already carries. The
	 *  countdown fields are irrelevant here: none of this card's statuses is
	 *  `open`, and `askStateLine` only reads them on that arm. `delivered: true`
	 *  is by construction — this rendered card IS the receipt. */
	const line = askStateLine({ status, delivered: true }, 0);
	const questions = Array.isArray(entry.details.questions)
		? entry.details.questions
		: [];
	const askQuestions = questions
		.map((question) => String(question?.question ?? "").trim())
		.filter((question) => question.length > 0);
	const headQuestion = askQuestions[0] ?? "";
	const pairs = answeredPairs(questions, entry.details.answers);
	const told = timeout ? String(entry.details.text || "") : "";
	const hasTold = told.trim() !== "";
	const hasDetails = pairs.length > 0 || hasTold;
	/* The ask's OWN id, when the wire carried it (`details.ask_id`): the receipt
	 *  this card draws is the settled half of the same conversation, and the id at
	 *  its foot is what lets a reader match the `a-745e` an agent quotes in prose.
	 *  Absent on a receipt an older runtime wrote, and then nothing is drawn —
	 *  never a placeholder. */
	const askId = String(entry.details.ask_id ?? "");

	if (timeout) {
		const timeoutSummary = entry.text.trim() || line.text;
		const toggleLabel = open
			? t("mobile.session.user_message.show_less")
			: t("mobile.session.user_message.show_more");
		return (
			<View
				className="gap-2 rounded-md border border-hairline bg-surface p-3"
				testID={testID}
			>
				{/* Timed-out status indicator: warning badge (Clock icon + localized
				 *  chip word, never colour alone) plus the formatted timeout summary. */}
				<View role={ROLE.status} className="gap-1">
					<View className="flex-row flex-wrap items-center gap-2">
						<View className="flex-row items-center gap-1 self-start rounded-sm border border-warning-border bg-warning-wash px-2 py-0.5">
							<Clock size={14} color={warningInk} aria-hidden />
							<Text className="text-meta text-warning" {...composedDir}>
								{t("mobile.asks.chip.timed_out")}
							</Text>
						</View>
						{entry.details.urgent === true ? (
							<Text
								className="text-meta font-medium text-warning"
								{...composedDir}
							>
								{t("mobile.asks.urgent")}
							</Text>
						) : null}
					</View>
					{timeoutSummary !== "" ? (
						<Text
							className="text-start text-trace text-ink-muted"
							{...composedDir}
						>
							{timeoutSummary}
						</Text>
					) : null}
				</View>

				{/* Questions asked, when the wire populated `details.questions`;
				 *  cleanly omitted on older cores that emit only the timeout notice. */}
				{askQuestions.length > 0 ? (
					<View className="gap-1">
						{askQuestions.map((questionText, index) => (
							<View key={index} className="flex-row items-baseline gap-2">
								{askQuestions.length > 1 ? (
									<Text className="shrink-0 font-mono text-mono-sm text-ink-dim tabular-nums">
										{`${index + 1}/${askQuestions.length}`}
									</Text>
								) : null}
								<Text className="min-w-0 flex-1 text-start text-body-read font-medium text-ink">
									{questionText}
								</Text>
							</View>
						))}
					</View>
				) : null}

				{/* Card footer: optional disclosure for what the agent was told +
				 *  copyable AskIdFoot as non-nested siblings, each meeting TOUCH_FLOOR. */}
				{hasTold || askId !== "" ? (
					<View className="flex-row items-center justify-between gap-2">
						{hasTold ? (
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
									"min-w-0 flex-1 flex-row items-center gap-2 rounded-sm px-1 web:hover:bg-row-hover web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent",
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
						) : (
							<View className="flex-1" />
						)}
						{askId !== "" ? <AskIdFoot askId={askId} /> : null}
					</View>
				) : null}

				{open && hasTold ? (
					<View className="gap-1 rounded-sm bg-sunken px-3 py-2">
						<Text className="text-meta text-ink-dim">
							what the agent was told
						</Text>
						<Text className="whitespace-pre-wrap text-body-sm text-ink-muted">
							{told}
						</Text>
					</View>
				) : null}
			</View>
		);
	}

	const tone = status === "declined" ? "text-ink-muted" : askToneInk(line.tone);

	return (
		<View className={cx("rounded-sm", TRACE_BAR_PAD_CLASS)} testID={testID}>
			{/* Glyph outside the pressable, baseline-aligned (`TRACE_GLYPH_ROW_CLASS`
			 *  in `trace-rail.ts`): a receipt wrapped onto its second line keeps
			 *  the button's 40 pt rail under U-41. */}
			<View className={TRACE_GLYPH_ROW_CLASS}>
				<View
					className={TRACE_GLYPH_SLOT_CLASS}
					pointerEvents="none"
					aria-hidden
				>
					<Text className={cx(TRACE_GLYPH_BOX_CLASS, tone)} aria-hidden>
						{GLYPH[status] ?? "•"}
					</Text>
				</View>
				<Pressable
					accessibilityRole={hasDetails ? ROLE.button : ROLE.text}
					accessibilityLabel={
						headQuestion.length > 0
							? `${line.text}, ${headQuestion}`
							: line.text
					}
					accessibilityState={hasDetails ? { expanded: open } : undefined}
					disabled={!hasDetails}
					onPress={() => hasDetails && toggle(!open)}
					style={{ minHeight: TOUCH_FLOOR }}
					className={cx(TRACE_PRESSABLE_BESIDE_GLYPH_CLASS, "justify-center")}
				>
					<View
						className={cx(
							"flex-row items-start py-2",
							TRACE_TEXT_RAIL_INSET_CLASS,
							TRACE_COLUMN_GAP_CLASS,
						)}
					>
						<Text
							className="min-w-0 flex-1 text-trace text-ink-muted"
							numberOfLines={2}
						>
							{headQuestion.length > 0
								? `${line.text} · ${headQuestion}`
								: line.text}
						</Text>
						{hasDetails ? (
							<Text className="text-trace" aria-hidden>
								<Text className="font-mono text-mono-sm text-ink-dim">
									{open ? "▾" : "▸"}
								</Text>
							</Text>
						) : null}
					</View>
				</Pressable>
			</View>
			{open && hasDetails ? (
				<View
					className={cx("flex-col gap-2 pb-1", TRACE_EXPANDED_INDENT_CLASS)}
				>
					{pairs.length > 0
						? pairs.map((pair, index) => (
								<View key={index}>
									<Text className="text-body-sm text-ink-muted">
										{pair.question}
									</Text>
									{/* One value per line with the `Other` boundary — the same frame the
									 *  asks sheet's settled row draws (`answered-values.tsx`). */}
									<AnsweredValues values={pair.values} />
								</View>
							))
						: null}
				</View>
			) : null}
			{askId === "" ? null : <AskIdFoot askId={askId} />}
		</View>
	);
};
