import { TYPE_STEPS, type TypeStepName } from "@/ui/tokens.gen";

/**
 * The line box a nested inline chip (inline code, an ask-id chip) must take from
 * the paragraph it sits in.
 *
 * WHY. The chip's class (`text-mono-sm`) carries its own line height — 12 x 1.45 =
 * 17.4pt — and it is drawn as a nested `<Text>`. UIKit takes the paragraph style
 * of a paragraph's FIRST character for every line of it, so a paragraph that
 * STARTS with a code span was set at 17.4pt instead of its own 21.7pt
 * (`body-read`, 14 x 1.55): visibly tight lines, only for those paragraphs
 * (operator report, 2026-11-28). A paragraph with code later is fine because the
 * first character is plain. Giving the chip the parent's own line box makes the
 * first character's paragraph style the same as everyone else's.
 *
 * THE SCALE IS THE PREFERENCE'S, NOT `effectiveScale`. React Native multiplies a
 * `lineHeight` style by the platform's font scale itself (as it does `fontSize`),
 * and `effectiveScale` already contains that factor; using it here would apply the
 * platform scale twice. The class-derived values the paragraph resolves to are the
 * same basis: step size x lineHeight x the preference's scale, platform factor
 * applied by RN.
 *
 * No React, no React Native, so the step parse is testable in Node. Web is the
 * caller's `undefined`: an inline box never shrinks a web line, and an explicit
 * pt value there would fight the root-font-size scaling.
 */

/** `text-body-lg` must win over `text-body`, hence the lookahead on a boundary. */
const TYPE_STEP_CLASS =
	/(?:^|\s)text-(display|title|heading|body-lg|body-sm|body-read|body|trace|meta|label)(?=\s|$)/;

/** The type step a paragraph's utility classes name; the message body's `body-read` when none. */
export const typeStepOf = (className: string | undefined): TypeStepName => {
	const step = className?.match(TYPE_STEP_CLASS)?.[1];
	return (step ?? "body-read") as TypeStepName;
};

/** The explicit `lineHeight` (pt) for a chip nested in a paragraph styled `className`. */
export const inlineChipLineHeight = (
	className: string | undefined,
	scale: number,
): number => {
	const step = TYPE_STEPS[typeStepOf(className)];
	return step.size * step.lineHeight * scale;
};
