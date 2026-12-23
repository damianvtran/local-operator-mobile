import type { ReactNode } from "react";
import {
	ActivityIndicator,
	Platform,
	Pressable,
	Text,
	View,
} from "react-native";

import { ROLE, state } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import type { ComposedDirProps } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import {
	BUTTON_VISUAL_HEIGHT,
	type ButtonSize,
	type ButtonVariant,
	buttonClasses,
	CONTROL_DISABLED_INK,
} from "@/ui/variants";

/**
 * The one action affordance. Anything that NAVIGATES is a link, not a button
 * (docs/design/components.md § 2, anti-pattern 11).
 *
 * Icons arrive as a render prop taking `{ color, size }` rather than as an
 * element. That is deliberate: a vector icon needs a colour VALUE, not a class
 * name, so an element-shaped API would force every call site to reach for a hex —
 * the one thing the design system forbids. Here the component resolves the token
 * and the caller cannot spell the colour at all.
 */
export type ButtonProps = {
	label: string;
	/** Clamp the label to ONE line with an ellipsis.
	 *
	 *  For a control whose width can be taken by something else on the same line —
	 *  the rail's Notifications row, where a wide count shares the row at large
	 *  text and the LABEL is the part that gives (code review round 10, m-5). The
	 *  default is unchanged: a label wraps as it always has. */
	labelLines?: 1;
	/** The paragraph direction a label that STARTS with a Latin token has to state
	 *  for itself, from `useComposedDir()` (`@/ui/direction`). Without it
	 *  react-native-web's `dir="auto"` reads the first strong character, so an
	 *  Urdu label opening with `Radient` lays out left-to-right on an RTL page and
	 *  the postposition reads ahead of the noun. Opt-in exactly like
	 *  `SectionHeader.labelDir`: omitted, the label keeps the inferred base and every
	 *  other button is unchanged. */
	labelDir?: ComposedDirProps;
	onPress: () => void;
	variant?: ButtonVariant;
	size?: ButtonSize;
	/** Leading icon slot: `size.controls.*.icon`, `pointer-events: none`. */
	leadingIcon?: (props: { color: string; size: number }) => ReactNode;
	/** Trailing icon slot, same contract. For a disclosure's open/closed mark
	 *  (PR #261 D3): `expanded` is announced, but a sighted reader saw the same
	 *  label whether the section was open or shut. */
	trailingIcon?: (props: { color: string; size: number }) => ReactNode;
	loading?: boolean;
	disabled?: boolean;
	/** Take the height the CONTAINER gives, instead of hugging its own label:
	 *  the target and the visible box grow into it. Two callers need this: two
	 *  buttons side by side must read as one pair even when one label wraps and
	 *  the other does not (the ask footer), and a button must match a neighbour
	 *  whose height follows the reader's type — the Past screen's Search beside
	 *  its field, whose caller sizes the container to the measured field (design
	 *  review round 1, D2). `docs/design/components.md` § 2, "Fill". Opt-in;
	 *  every other button keeps its own height. The floor box grows too: on
	 *  Android and the web the touch floor (48) exceeds `md`'s 44, so an `md`
	 *  button's target IS that box. */
	fill?: boolean;
	/** Short visual labels may need a more descriptive screen-reader name. */
	accessibilityLabel?: string;
	accessibilityHint?: string;
	/** Web only: the `nativeID` of the visible text that says the hint.
	 *  react-native-web has no mapping for `accessibilityHint`, so without this the
	 *  rendered button carries no description (`agent-avatar-view.tsx`). */
	describedBy?: string;
	/** Disclosure state, omitted for ordinary action buttons. */
	expanded?: boolean;
	/** Selection state, for a button that is one row of a choice list (the home's
	 *  options sheet). Announced only — the caller still picks the variant — so a
	 *  selected row is never told by colour alone (`Chip` does the same). Omitted
	 *  for ordinary action buttons, which carry no selection. */
	selected?: boolean;
	/** Required: a control with no identifier cannot be reached by an E2E flow,
	 * and a shared default would put the same one on every button of a screen. */
	testID: string;
};

/** `fill`: grow along the container's main axis (a column, so its height). */
const FILL = { flexGrow: 1 } as const;

const ICON_SIZE: Record<ButtonSize, number> = {
	sm: 14,
	md: 16,
	lg: 18,
	icon: 20,
	fab: 24,
};

export const Button = ({
	label,
	labelLines,
	labelDir = {},
	onPress,
	variant = "primary",
	size = "md",
	leadingIcon,
	trailingIcon,
	loading = false,
	disabled = false,
	fill = false,
	accessibilityLabel,
	accessibilityHint,
	describedBy,
	expanded,
	selected,
	testID,
}: ButtonProps) => {
	const iconColor = useTokenColor(
		/* The icon follows the label: `ink-dim` rather than `ink-disabled`, for the
		 *  reason CONTROL_DISABLED_INK records. */
		disabled ? "ink-dim" : variant === "primary" ? "on-accent" : "ink",
	);
	const spinnerColor = useTokenColor(
		variant === "primary" ? "on-accent" : "ink-muted",
	);
	/* Widened to `object` for the reason `SectionHeader` gives: `dir` is a
	 * react-native-web prop that React Native's `TextProps` does not declare.
	 * On native the same value is a `writingDirection` style (`@/ui/direction`),
	 * so the label `Text` it lands on must keep no `style` of its own. */
	const web: object = labelDir;
	const visualHeight = BUTTON_VISUAL_HEIGHT[size];
	const hasLabel = size !== "icon" && size !== "fab";
	const androidLabel = hasLabel && Platform.OS === "android";
	const type = buttonLabelClasses(size, disabled, variant);
	const caption = hasLabel ? (
		<Text
			{...web}
			className={androidLabel ? `${type} text-center` : type}
			numberOfLines={labelLines}
			ellipsizeMode={labelLines === 1 ? "tail" : undefined}
		>
			{label}
		</Text>
	) : null;

	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={accessibilityLabel ?? label}
			accessibilityHint={accessibilityHint}
			{...(Platform.OS === "web" && describedBy !== undefined
				? { "aria-describedby": describedBy }
				: null)}
			accessibilityState={state({
				disabled,
				busy: loading,
				expanded,
				selected,
			})}
			/* `sm` is the one size under the floor, and the floor is now REAL geometry
			 *  rather than `hitSlop`.
			 *
			 *  react-native-web implements no `hitSlop` on `Pressable` (only on the
			 *  legacy `Touchable`), so on the web build — the build the audit harness
			 *  measures, and the build the store screenshots come from — every `sm`
			 *  button was a 32 pt target while the code believed it was 44. The harness
			 *  reads the BOX, and it was right. The pressable box is the floor here and
			 *  the pill is centred inside it, which reaches the floor on both platforms
			 *  honestly. Deliberately no `hitSlop` as well: with the box already at the
			 *  floor it could only grow the target past it and into a neighbour, and
			 *  hit areas must not overlap (`docs/design/components.md` § 0.1). */
			className={androidLabel ? "max-w-full" : undefined}
			style={
				visualHeight < TOUCH_FLOOR
					? {
							minHeight: TOUCH_FLOOR,
							justifyContent: "center",
							...(fill ? FILL : undefined),
						}
					: fill
						? FILL
						: undefined
			}
			testID={testID}
			disabled={disabled}
			onPress={() => {
				// A busy control keeps its own colour instead of taking the disabled
				// binding: it is not disabled, it is in flight, and a control that
				// greys out mid-press reads as a failure.
				if (loading || disabled) return;
				onPress();
			}}
		>
			{({ pressed }) => (
				<View
					className={buttonClasses(
						variant,
						size,
						{ pressed, disabled },
						Platform.OS,
					)}
					style={fill ? FILL : undefined}
				>
					{loading ? (
						<ActivityIndicator
							className={androidLabel ? "ms-1" : undefined}
							size="small"
							color={spinnerColor}
							// A spinner is not content; the label is what a reader needs,
							// and it stays visible (components.md § 0, `loading`).
							accessibilityElementsHidden
							importantForAccessibility="no"
						/>
					) : leadingIcon ? (
						<View
							pointerEvents="none"
							className={androidLabel ? "ms-1" : undefined}
						>
							{leadingIcon({ color: iconColor, size: ICON_SIZE[size] })}
						</View>
					) : null}
					{androidLabel ? (
						// At the exact measured advance Android can paint the last word
						// on a second, clipped line. A zero-height sizer reserves a step
						// of the kit inset either side even in a shrink-wrapped row.
						// Only the live, stretched caption sets height. Let it fill spare
						// width unless that would separate it from its icon or spinner.
						<View
							className={
								loading || leadingIcon || trailingIcon
									? "min-w-0 shrink"
									: "min-w-0 shrink grow"
							}
						>
							<Text
								{...web}
								className={`${type} mx-1 h-0 opacity-0`}
								aria-hidden
								pointerEvents="none"
								selectable={false}
							>
								{label}
							</Text>
							{caption}
						</View>
					) : (
						caption
					)}
					{trailingIcon && !loading ? (
						<View
							pointerEvents="none"
							className={androidLabel ? "me-1" : undefined}
						>
							{trailingIcon({ color: iconColor, size: ICON_SIZE[size] })}
						</View>
					) : null}
				</View>
			)}
		</Pressable>
	);
};

/** The label's own colour comes from the variant, so it is expressed as a role
 * rather than inherited — React Native does not inherit text colour from a View. */
const buttonLabelClasses = (
	size: ButtonSize,
	disabled: boolean,
	variant: ButtonVariant,
): string => {
	const ink = disabled
		? CONTROL_DISABLED_INK
		: variant === "primary"
			? "text-on-accent"
			: variant === "danger"
				? "text-danger"
				: variant === "quiet"
					? "text-ink-muted"
					: "text-ink";
	const type = size === "sm" ? "text-meta" : "text-label";
	return `${type} ${ink}`;
};
