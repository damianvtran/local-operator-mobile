// biome-ignore-all lint/suspicious/noArrayIndexKey: the settled record's question list is regenerated whole on every render — a parsed detail, not an editable collection — so position IS the identity, the case React's own key docs exempt. A content-derived key would be recomputed every frame to produce the same value.
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { TranscriptEntry } from "@/contracts";
import {
	answeredPairs,
	askStateLine,
	askToneInk,
} from "@/features/session/asks";
import {
	TRACE_BAR_PAD_CLASS,
	TRACE_COLUMN_GAP_CLASS,
	TRACE_EXPANDED_INDENT_CLASS,
	TRACE_GLYPH_BOX_CLASS,
	TRACE_GLYPH_ROW_CLASS,
	TRACE_GLYPH_SLOT_CLASS,
	TRACE_PRESSABLE_BESIDE_GLYPH_CLASS,
	TRACE_TEXT_RAIL_INSET_CLASS,
} from "@/features/session/components/trace-rail";
import { ROLE } from "@/ui/a11y";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";

import { AnsweredValues } from "./answered-values";
import { AskIdFoot } from "./ask-id";
import { AskTimeoutCard, extractTimeoutQuestions } from "./ask-timeout-card";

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
 *  - `ask_timeout`: delegates to `AskTimeoutCard`, which renders the bordered
 *    surface card (`card/rest` tokens) with warning timed-out badge, summary,
 *    questions, disclosure, and `<AskIdFoot>`.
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

	if (entry.kind === "ask_timeout") {
		return (
			<AskTimeoutCard
				entry={entry}
				testID={testID}
				open={controlledOpen}
				onToggle={onToggle}
			/>
		);
	}

	const open = controlledOpen ?? ownOpen;
	const toggle = (next: boolean) => {
		if (controlledOpen !== undefined && onToggle !== undefined) {
			onToggle(next);
			return;
		}
		setOwnOpen(next);
	};

	const status = String(entry.details.status || "answered");
	/* The state line's inputs, from the details the fold already carries. The
	 *  countdown fields are irrelevant here: none of this card's statuses is
	 *  `open`, and `askStateLine` only reads them on that arm. `delivered: true`
	 *  is by construction — this rendered card IS the receipt. */
	const line = askStateLine({ status, delivered: true }, 0);
	const questions = Array.isArray(entry.details.questions)
		? entry.details.questions
		: [];
	const headQuestion = extractTimeoutQuestions(questions)[0] ?? "";
	const pairs = answeredPairs(questions, entry.details.answers);
	const hasDetails = pairs.length > 0;
	/* The ask's OWN id, when the wire carried it (`details.ask_id`): the receipt
	 *  this card draws is the settled half of the same conversation, and the id at
	 *  its foot is what lets a reader match the `a-745e` an agent quotes in prose.
	 *  Absent on a receipt an older runtime wrote, and then nothing is drawn —
	 *  never a placeholder. */
	const askId = String(entry.details.ask_id ?? "").trim();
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
