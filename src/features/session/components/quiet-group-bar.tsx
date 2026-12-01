import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import {
	CALM_DISCLOSURE_PRESSABLE_CLASS,
	DisclosureChevron,
} from "@/features/session/components/calm-receipt-disclosure";
import { TRACE_PRESS_WASH_CLASS } from "@/features/session/components/trace-rail";
import {
	groupAccessibleName,
	groupPhrases,
	type QuietGroup,
} from "@/features/session/turn-condensing";
import { quietGroupId, ROLE } from "@/ui/a11y";
import { useComposedDir, useIsRTL } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";

/**
 * The quiet group's bar: one calm glyph-free row standing in for a run of
 * delivery receipts, matching `<TurnBar>`'s collapsed bar.
 * `turn-condensing.ts`'s `groupPlan` owns every decision this renders — which
 * runs fold, what the bar says, and what freezes when the group closes — so
 * this file owns only the row, and the bar cannot disagree with the model
 * about the facts it states.
 *
 * **Glyph-free like `<TurnBar>`**: no leading monospace glyph and no bordered
 * card on the collapsed line — dimmed sans text plus an inline trailing 14 pt
 * `ChevronRight` (rotated 90° on expand, mirrored in RTL). Technical
 * `<CollapsedRow>` / glyph-rail styling appears only on the member rows once
 * the reader expands the group (`GroupInsetContext > 0`).
 */
export type QuietGroupBarProps = {
	/** The group's `qg:<first row id>` — the stable key the latch and the
	 *  reader's expansion are held by, and the bar's identifier. */
	groupKey: string;
	group: QuietGroup;
	open: boolean;
	onToggle: (open: boolean) => void;
};

const unbreakable = (detail: string): string => detail.replace(/ /g, "\u00A0");

export const QuietGroupBar = ({
	groupKey,
	group,
	open,
	onToggle,
}: QuietGroupBarProps) => {
	// The one copy function, shared with the tests: the first phrase is what
	// the fold is, the rest are its counts. Splitting here keeps the string
	// single-sourced rather than re-spelling "Peer messages" at the render
	// site — the turn bar's own split.
	const [what, ...details] = groupPhrases(group);
	// A composed line (label + counts): state the page's base, never `auto` (Q2-1).
	const isRtl = useIsRTL();
	const composedDir = useComposedDir();
	const [pressed, setPressed] = useState(false);
	const [hovered, setHovered] = useState(false);
	return (
		<Pressable
			testID={quietGroupId(groupKey)}
			accessibilityRole={ROLE.button}
			accessibilityLabel={groupAccessibleName(group)}
			accessibilityState={{ expanded: open }}
			aria-expanded={open}
			onPress={() => onToggle(!open)}
			onPressIn={() => setPressed(true)}
			onPressOut={() => setPressed(false)}
			onHoverIn={() => setHovered(true)}
			onHoverOut={() => setHovered(false)}
			style={{ minHeight: TOUCH_FLOOR }}
			className={cx(
				CALM_DISCLOSURE_PRESSABLE_CLASS,
				isRtl ? "py-1" : "py-2",
				(pressed || hovered) && TRACE_PRESS_WASH_CLASS,
			)}
		>
			<View className="flex-row items-center gap-2">
				<Text
					numberOfLines={1}
					ellipsizeMode="tail"
					className={cx(
						"min-w-0 shrink text-trace text-ink-muted",
						isRtl && "py-2",
					)}
					{...composedDir}
				>
					{what}
					{details.length > 0 ? (
						/* Proportional, not `font-mono`: localized words (Q1-3 — the
						 * monospace stack breaks Urdu's cursive joins). */
						<Text className="text-meta text-ink-dim tabular-nums">
							{` · ${details.map(unbreakable).join(" · ")}`}
						</Text>
					) : null}
				</Text>
				<DisclosureChevron open={open} />
			</View>
		</Pressable>
	);
};
