import { Text, View } from "react-native";

import { LARGE_TEXT_SCALE } from "@/ui/text-scale";
import {
	type BadgeAlign,
	badgeClasses,
	badgeInkClasses,
	badgeLineClass,
	type SemanticTone,
} from "@/ui/variants";

/**
 * A badge: static, never interactive (docs/design/components.md § 6).
 *
 * The rule is not stylistic. A badge's border against its own fill does not meet
 * the 3:1 non-text floor, which is legal only because a static badge is resolved
 * against the PAGE rather than against its own ground. Making one a control would
 * turn that pair into a requirement it fails.
 *
 * A badge carries a word or a count, so it is `meta` type by default; pass
 * `mono` for machine words (a version string, an id).
 */
export type BadgeProps = {
	label: string;
	tone?: SemanticTone;
	/** Filled accent/on-accent, for a count that must read against the page
	 *  rather than against a tinted badge (the desktop emphasis pill). */
	emphasis?: boolean;
	/** `mono-label` for a machine string (a version, an id), so the machine voice is
	 * the same as every other machine string here. The label's CASE is preserved:
	 * a badge that uppercased it rendered an identifier wrong (`v0.62.0` became
	 * `V0.62.0`), and case is part of what an identifier says. A word that should be
	 * upper case is the caller's copy to write that way. */
	mono?: boolean;
	testID?: string;
	/** The accessible name, for a badge whose label is only meaningful sighted
	 *  (a bare count). The label stays the rendering; this is what assistive
	 *  tech is told instead of the numeral. */
	accessibilityLabel?: string;
	/** Rendered but not seen: a SPACER built from the badge's own metrics.
	 *
	 *  `opacity` on the badge ITSELF, not on a wrapper, because a wrapper would
	 *  leave the badge inside it a painted node the audit still judges — the
	 *  rail's mirrored count read as a colour-only status (U-03) exactly that way.
	 *  Nothing is announced either: the call site also hides the subtree. */
	hidden?: boolean;
	/** The text scale this badge renders at, when the CALLER knows it. Defaults to
	 *  1, so every call site that passes nothing keeps the geometry it was measured
	 *  with; the count pills that can reach the 300 % step pass their own. */
	scale?: number;
	/** Cross-axis placement in the parent (see `BadgeAlign`). `center` for a
	 *  badge trailing a centred list row; everything else keeps `start`. The
	 *  bordered family only: the filled `emphasis` count pill keeps its own
	 *  measured classes. */
	align?: BadgeAlign;
	/** Opt-in container width clamping and multi-line wrapping for long localized
	 *  labels (e.g. Russian "Проверка администратором" at 200 % text scale).
	 *  Defaults to `false` so single-line badges keep their measured 22 pt box. */
	wrap?: boolean;
};

export const Badge = ({
	label,
	tone = "neutral",
	emphasis = false,
	mono = false,
	testID,
	accessibilityLabel,
	hidden = false,
	scale = 1,
	align = "start",
	wrap = false,
}: BadgeProps) => {
	/* At `LARGE_TEXT_SCALE` and above, a wrapped pill needs the type step's own
	 * unitless line height (1.4 on `text-meta`) rather than fixed 16 pt
	 * `leading-4`, which collides vertically when 24 px glyphs wrap onto two
	 * lines. Single-line badges (`wrap = false`) keep `badgeLineClass(scale)`
	 * verbatim so every measured frame stays unchanged. */
	const lineClass =
		wrap && scale >= LARGE_TEXT_SCALE ? "" : badgeLineClass(scale);
	return (
		<View
			className={`${
				emphasis
					? "self-start rounded-full border-0 bg-accent px-2 py-0.5"
					: badgeClasses(tone, align)
			}${wrap ? " max-w-full shrink" : ""}${hidden ? " opacity-0" : ""}`}
			style={wrap ? { maxWidth: "100%", flexShrink: 1 } : undefined}
			testID={testID}
			accessible={accessibilityLabel !== undefined}
			accessibilityLabel={accessibilityLabel}
		>
			<Text
				/* The line box is the FIXED one at every scale a caller was measured at,
				 *  and only the 300 % step lets the type carry its own — the ordering
				 *  matters, because the reverse changed 672 of 1200 frames (F-1 / D28). */
				className={`${lineClass ? `${lineClass} ` : ""}${mono ? "text-mono-label" : "text-meta"} ${emphasis ? "text-on-accent" : badgeInkClasses(tone)}`}
				// When the call site names the badge, the visible label is a rendering of
				// that name, not a second name: hidden from assistive tech on every
				// platform (the same shape as `Avatar`'s initials).
				accessibilityElementsHidden={accessibilityLabel !== undefined}
				aria-hidden={accessibilityLabel !== undefined}
				importantForAccessibility={
					accessibilityLabel !== undefined ? "no" : "auto"
				}
			>
				{label}
			</Text>
		</View>
	);
};
