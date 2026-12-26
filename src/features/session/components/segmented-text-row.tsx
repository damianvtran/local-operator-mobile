import type { TextStyle, ViewStyle } from "react-native";
import { Text, View } from "react-native";
import type {
	SegmentInput,
	SegmentRun,
} from "@/features/session/summary-segments";
import type { TextDirection } from "@/i18n";
import { useComposedDir } from "@/ui/direction";
import { cx } from "@/ui/variants";

/**
 * Renders a line of mixed-script segment runs (`summary-segments.ts`) on one
 * non-wrapping flex row whose direction is the PAGE's (`useComposedDir()`),
 * never `dir="auto"` from the first character of whichever token comes first.
 *
 * WHY AN OUTER `<View>` ROW AND NOT NESTED `<Text>` SPANS. On iOS and Android a
 * `<Text>` inside `<Text>` is flattened into ONE attributed string by the native
 * text layout manager — `flexDirection: "row"` on a `<Text>` cannot make nested
 * `<Text>` children into separate boxes there. Direct `<Text>` children of a
 * `<View>` row ARE real Yoga flex items (and block-level `<div>` flex items on
 * react-native-web, where `dir` is honored atomically), so on every platform:
 *   - a flex row with `direction: "rtl"` lays children right-to-left (role on the
 *     leading right edge, then ` · `, effort, ` · `, model toward the left), and
 *     `direction: "ltr"` lays them left-to-right from the same leading edge;
 *   - `effort`/`model` runs carry BOTH `dir="ltr"` (web attribute) and
 *     `writingDirection: "ltr"` (native paragraph base + web `direction` inline
 *     style), so their internal order and `numberOfLines={1}` tail ellipsis are
 *     their own; `label` runs use `dir: "auto"` (no `dir` prop, no `writingDirection`)
 *     so an Arabic label resolves `rtl` (`مراجعة …` keeps head at right, `…` on
 *     outer left) and a Latin label resolves `ltr` (`Audit bill…` on the right);
 *   - role runs keep their natural first-strong base (`dir="auto"` on web,
 *     natural base on native) inside their OWN atomic box, so `مصمم TUI` keeps
 *     `مصمم` on the right and `TUI` immediately to its left and can never merge
 *     with `high` across a separator.
 *
 * Inline `style` also carries `flexDirection`/`flexShrink`/`minWidth` so geometry
 * never depends on utility-layer vs RNW base-class stylesheet ordering.
 */

// Web `dir` is a react-native-web prop not present in RN's TextProps/ViewProps
// typings (same typed-spread convention as `src/ui/direction.tsx`).
type DirProp = { readonly dir: TextDirection };
const LTR_DIR: DirProp = { dir: "ltr" };

const LTR_RUN_STYLE: TextStyle = { writingDirection: "ltr" };

/* RNW's `textOneLine` base class sets `maxWidth: "100%"` on `numberOfLines={1}`
 * `<Text>`. Left in place, that pre-clamps each segment's flex base size to the
 * container width, which miscomputes sibling flex positions when siblings cannot
 * all shrink. A large numeric ceiling clears the cap cross-platform (Yoga + CSS)
 * while staying inside RN's `DimensionValue` type. */
const SEGMENT_MAX_WIDTH_CLEAR = 100000;

const shrinkSegmentStyle = (
	run: Pick<SegmentInput, "shrink" | "shrinkWeight" | "minWidth">,
): TextStyle =>
	run.shrink
		? {
				flexShrink: run.shrinkWeight ?? 1,
				minWidth: run.minWidth ?? 0,
				maxWidth: SEGMENT_MAX_WIDTH_CLEAR,
			}
		: { flexShrink: 0, maxWidth: SEGMENT_MAX_WIDTH_CLEAR };

export const SegmentedTextRow = ({
	runs,
	className,
	textClassName,
	testID,
}: {
	readonly runs: readonly SegmentRun[];
	readonly className?: string;
	readonly textClassName: string;
	readonly testID?: string;
}) => {
	const composedDir = useComposedDir();
	const direction: TextDirection =
		composedDir.dir === "rtl" || composedDir.style?.writingDirection === "rtl"
			? "rtl"
			: "ltr";
	const dirProp: DirProp = { dir: direction };
	const rowStyle: ViewStyle = { direction, flexDirection: "row" };
	if (runs.length === 0) return null;

	return (
		<View
			{...dirProp}
			className={cx("min-w-0 flex-row items-center overflow-hidden", className)}
			style={rowStyle}
			testID={testID}
		>
			{runs.map((run) => {
				if (run.kind === "separator") {
					/* No `numberOfLines` on separators: RNW's default `white-space: pre-wrap`
					 * keeps both spaces of `" · "` inside the flex item (an explicit `nowrap`
					 * block would collapse boundary spaces and glue `·` to its neighbor). */
					return (
						<Text
							key={run.key}
							{...dirProp}
							className={cx("shrink-0", textClassName)}
							style={runStyleSeparator}
						>
							{run.text}
						</Text>
					);
				}
				const ltr = run.dir === "ltr";
				// Shrink/minWidth/maxWidth styles ALWAYS apply from `run.shrink` even when
				// `dir` is `"auto"`; only the LTR-specific direction styles are conditional.
				const textStyle: TextStyle = ltr
					? { ...LTR_RUN_STYLE, ...shrinkSegmentStyle(run) }
					: shrinkSegmentStyle(run);
				return (
					<Text
						key={run.key}
						numberOfLines={1}
						ellipsizeMode="tail"
						className={cx(
							textClassName,
							run.shrink
								? run.minWidth
									? "shrink"
									: "min-w-0 shrink"
								: "shrink-0",
						)}
						style={textStyle}
						{...(ltr ? LTR_DIR : {})}
					>
						{run.text}
					</Text>
				);
			})}
		</View>
	);
};

const runStyleSeparator: TextStyle = { flexShrink: 0 };
