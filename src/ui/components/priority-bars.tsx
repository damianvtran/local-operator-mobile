import Svg, { Rect } from "react-native-svg";

import { useTokenColor } from "@/ui/appearance";

export type PriorityBarsLevel = "low" | "normal" | "high";

/**
 * 14×12pt three-bar priority glyph drawn directly with `react-native-svg`.
 *
 * Used as the trailing indicator on a conversation row with an unread
 * high-priority `notify(priority="high")` notice — matching the visual weight
 * of `<CircleAlert size={16} />` for unread errors without introducing a
 * warning pill or colour-only cue (the row pairs this with the `"urgent"`
 * status word and `"urgent update"` in its atomic accessibility label).
 */
export const PriorityBars = ({
	priority = "high",
	color,
}: {
	priority?: PriorityBarsLevel;
	/** Optional explicit stroke/fill hex. Defaults to the theme's `warning` token. */
	color?: string;
}) => {
	const warningInk = useTokenColor("warning");
	const fill = color ?? warningInk;
	const activeBars = priority === "high" ? 3 : priority === "normal" ? 2 : 1;
	return (
		<Svg width={14} height={12} viewBox="0 0 14 12" fill="none" aria-hidden>
			<Rect x={1} y={7} width={3} height={4} rx={1} fill={fill} />
			<Rect
				x={5.5}
				y={4}
				width={3}
				height={7}
				rx={1}
				fill={fill}
				fillOpacity={activeBars >= 2 ? 1 : 0.28}
			/>
			<Rect
				x={10}
				y={1}
				width={3}
				height={10}
				rx={1}
				fill={fill}
				fillOpacity={activeBars >= 3 ? 1 : 0.28}
			/>
		</Svg>
	);
};
