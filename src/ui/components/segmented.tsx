import { Pressable, Text, View } from "react-native";

import { ROLE, state } from "@/ui/a11y";
import { TOUCH_FLOOR } from "@/ui/layout";
import { useSegmentFit } from "@/ui/segment-fit";
import {
	SEGMENTED_FIT,
	segmentedItemClasses,
	segmentedLabelClasses,
	segmentedLabelWeight,
	segmentedOptionClasses,
	segmentedTrackClasses,
} from "@/ui/variants";

/**
 * A segmented control: choose ONE value from a small set (the theme preference,
 * the effort rung).
 *
 * Not a tab bar. Tabs switch VIEWS and move an indicator; a segmented control
 * picks a value and does not animate, because there is no position change to
 * read (docs/design/components.md § 11).
 *
 * Selection is never colour alone: the selected item also takes the heavier label
 * weight. An accent tint is close to a 1.0x luminance ratio against the track, so
 * for a low-vision reader the tint alone is not a difference.
 */
export type SegmentedOption<T extends string> = {
	value: T;
	label: string;
	/** The Maestro selector for this option, so a flow can press it by name. */
	testID: string;
};

export type SegmentedProps<T extends string> = {
	/** The group's accessible name — what is being chosen. */
	label: string;
	options: ReadonlyArray<SegmentedOption<T>>;
	value: T;
	onChange: (value: T) => void;
	disabled?: boolean;
	/** Optional: a screen that does not name the group is still addressable. */
	testID: string;
};

export const Segmented = <T extends string>({
	label,
	options,
	value,
	onChange,
	disabled = false,
	testID,
}: SegmentedProps<T>) => {
	/* EQUAL SHARES WHEN EVERY LABEL FITS ONE, else label-sized and wrapping.
	 *
	 * Equal shares (issue #427): sized by label, the Theme control's System /
	 * Light / Dark measured 132 / 116 / 116 pt on an iPhone 17 Pro, which reads
	 * as uneven. So the track and every label are MEASURED (`useSegmentFit`,
	 * the drawer mode bar's rule from #324/#333), and when
	 * `n × (widest label + chrome + 1 pt) ≤ the inner track` each option takes
	 * `min-w-0 flex-1`, an equal share.
	 *
	 * Otherwise, and until the measurement lands, the options keep their natural
	 * width and the track wraps. Measured before that rule: at 200 % text every
	 * label on the Settings Appearance row truncated to a single character with
	 * an ellipsis — 7 of 7 labels on a 320 pt and a 390 pt phone, 5 of 7 at
	 * 150 % — because three EQUAL thirds cannot hold "System"/"Dark"/"Light" at
	 * double size. So:
	 *
	 *  - `flex-wrap` on the track, so an option that no longer fits moves to its
	 *    own line instead of being squeezed into a truncated sliver;
	 *  - `grow shrink-0` on the option, so a label is never shrunk below its
	 *    words while `grow` still fills the track when there is room.
	 *
	 * No scale hook: large text fails the fit by measurement, so the layout
	 * answers for itself at every size, and a control that asked how large the
	 * type is would break on the first platform whose answer differs. For the
	 * same reason nothing is remembered between mounts (`rememberAs`): without a
	 * scale to key it by, a fit seeded from 100 % could paint truncated thirds
	 * for a frame at 200 %, and the proportional first frame is the safe one.
	 */
	const fit = useSegmentFit({
		enabled: true,
		count: options.length,
		geometry: SEGMENTED_FIT,
	});
	const optionClasses = segmentedOptionClasses(fit.mode);
	return (
		<View
			className={`${segmentedTrackClasses} flex-wrap`}
			accessibilityRole={ROLE.radiogroup}
			accessibilityLabel={label}
			testID={testID}
			onLayout={fit.onTrackLayout}
		>
			{/* THE MEASURER, as in the drawer's mode bar (`workspace-mode-bar.tsx`):
			 *  every label at its natural width, in the selected weight (the wider
			 *  one, so selecting an option never changes the answer), laid out where
			 *  nothing constrains it — absolute, so out of the wrapping row, and a
			 *  column, so no two labels share a line. A live label cannot be measured
			 *  instead: once the shares are equal its box is the share, not the word.
			 *  Invisible, untouchable and hidden from assistive technology; it comes
			 *  first so it paints beneath the options, the transparency sits on each
			 *  label (the web audit's U-08 reads a node's own opacity), and
			 *  `selectable={false}` keeps the duplicates out of a web selection. */}
			<View
				aria-hidden
				pointerEvents="none"
				className="absolute start-0 top-0 items-start"
			>
				{options.map((option, index) => (
					<Text
						key={option.value}
						className={`text-label ${segmentedLabelWeight(true)} opacity-0`}
						onLayout={fit.onLabelLayout[index]}
						numberOfLines={1}
						selectable={false}
					>
						{option.label}
					</Text>
				))}
			</View>
			{options.map((option) => {
				const selected = option.value === value;
				return (
					<Pressable
						key={option.value}
						accessibilityRole={ROLE.radio}
						accessibilityLabel={option.label}
						accessibilityState={state({ selected, disabled })}
						// react-native-web does not read `accessibilityState`, so on the web
						// build a radio with only that had no checked state at all and a
						// screen reader could not tell which value was chosen (measured:
						// `aria-checked` was absent, before and after a click). `aria-checked`
						// is the ARIA state for role=radio; native ignores it in favour of the
						// state above, so the two are written together, not chosen between.
						aria-checked={selected}
						// The sizing belongs HERE, on the touchable, not on the pill inside it:
						// the touchable is the track's flex child, so a class on the inner view
						// sizes nothing and the options collapse to their labels, leaving the
						// rest of the well empty (measured at 390: 191 px of labels in a 358 px
						// track).
						className={optionClasses}
						disabled={disabled}
						testID={option.testID}
						onPress={() => onChange(option.value)}
					>
						{({ pressed }) => (
							<View
								className={segmentedItemClasses({
									selected,
									disabled,
									pressed,
								})}
								/* The floor is real geometry, not slop: react-native-web has no
								 *  `hitSlop` on `Pressable`, so a track that reached the floor by
								 *  slop had none on the web build the audit measures (QA round 1
								 *  measured these segments at 44 pt where this build takes 48). */
								style={{ minHeight: TOUCH_FLOOR }}
							>
								<Text
									className={`text-label ${segmentedLabelWeight(selected)} ${segmentedLabelClasses(
										{ disabled, selected },
									)}`}
									numberOfLines={1}
								>
									{option.label}
								</Text>
							</View>
						)}
					</Pressable>
				);
			})}
		</View>
	);
};
