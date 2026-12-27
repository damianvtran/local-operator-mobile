import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { ROLE, state } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { TOUCH_FLOOR } from "@/ui/layout";
import { iconButtonClasses } from "@/ui/variants";

/**
 * An icon-only control: same 44×44 box as `Button` size `icon`, transparent fill,
 * `ink-muted` ink (docs/design/components.md § 3).
 *
 * `accessibilityLabel` is REQUIRED and cannot be derived — a glyph has no text.
 * Making it optional is how the app ends up with an unlabelled control, which is
 * anti-pattern 8 and also means Maestro cannot see it.
 *
 * The icon never receives the pointer: a press that lands on the glyph has to
 * resolve to the button, so the glyph sits in a `pointerEvents="none"` wrapper.
 */
export type IconButtonProps = {
	accessibilityLabel: string;
	onPress: () => void;
	icon: (props: { color: string; size: number }) => ReactNode;
	/** Sizes are 12 / 14 / 16 / 20 / 22 / 24; 12 is the floor (§ 3). 22 exists for
	 *  the native chrome's menu/search/find glyphs, where 24 crowded the 44 pt target
	 *  and the original 20 read light (user feedback, this batch). Brand marks are
	 *  unaffected — they are their own component with their own sizes. */
	size?: 12 | 14 | 16 | 20 | 22 | 24;
	disabled?: boolean;
	/** Adds `border-control` where the icon alone does not carry the affordance. */
	outlined?: boolean;
	/** A quiet fill for a control whose subject is not at its default (the
	 *  drawer's customised View options); never a selection or pressed state. */
	active?: boolean;
	/** A button that opens a menu or panel says whether it is open. */
	expanded?: boolean;
	/** Work is in flight for this control: `busy` for native screen readers and
	 *  `aria-busy` for react-native-web, which ignores `accessibilityState`. */
	busy?: boolean;
	accessibilityHint?: string;
	testID: string;
};

export const IconButton = ({
	accessibilityLabel,
	onPress,
	icon,
	size = 20,
	disabled = false,
	outlined = false,
	active = false,
	expanded,
	busy,
	accessibilityHint,
	testID,
}: IconButtonProps) => {
	const color = useTokenColor(
		/* The EXEMPT ink, deliberately — this is the one place it is the right role.
		 *  The kit's rule (`CONTROL_DISABLED_INK`, src/ui/variants.ts) is about a
		 *  disabled LABEL, because a label NAMES the action; an icon-only control has
		 *  no such label, and a glyph is exempt as an inactive component's own shape
		 *  (SC 1.4.3 for the text rule's scope, SC 1.4.11 for what it draws). So the
		 *  disabled glyph keeps `ink-disabled`: 2.58-2.96:1 light / 1.99-2.37:1 dark
		 *  across the grounds a control sits on.
		 *
		 *  The `CONTROL_DISABLED_INK` on `iconButtonClasses`' disabled branch is not a
		 *  second answer to this: an SVG takes its colour as a PROP and `IconButton`
		 *  renders no `Text`, so nothing inherits that class and it paints nothing.
		 *  This binding is the shipped colour; that one is the shared helper's idiom. */
		disabled ? "ink-disabled" : "ink-muted",
	);

	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={accessibilityLabel}
			accessibilityHint={accessibilityHint}
			accessibilityState={state({ disabled, expanded, busy })}
			aria-busy={busy === true ? true : undefined}
			disabled={disabled}
			testID={testID}
			onPress={onPress}
			/* On the PRESSABLE, not on its inner box: the audit measures the
			 * interactive element, and an icon button whose visual is 32 pt with a
			 * 44 pt child reported as a 32x32 button below the floor (a real FAIL, 36
			 * cells). The hit area is the thing that has to meet it. */
			style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
		>
			{({ pressed }) => (
				<View
					className={iconButtonClasses(
						{ pressed, disabled },
						{ outlined, active },
					)}
				>
					<View pointerEvents="none">{icon({ color, size })}</View>
				</View>
			)}
		</Pressable>
	);
};
