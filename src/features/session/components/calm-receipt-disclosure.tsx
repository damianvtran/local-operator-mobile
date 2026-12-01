import { ChevronRight } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import {
	Animated,
	Easing,
	I18nManager,
	Pressable,
	Text,
	View,
} from "react-native";

import { TRACE_PRESS_WASH_CLASS } from "@/features/session/components/trace-rail";
import { ROLE } from "@/ui/a11y";
import { useReducedMotion, useTokenColor } from "@/ui/appearance";
import { useComposedDir, useIsRTL } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";

/** Smooth chevron rotation duration (ms) on expand/collapse, matching `TurnBar`. */
const CHEVRON_ROTATE_MS = 150;

/** Full-width disclosure pressable classes shared by `CalmReceiptDisclosure` and `QuietGroupBar`,
 *  matching `TurnBar`'s full-bleed touch/hover wash and web focus ring. */
export const CALM_DISCLOSURE_PRESSABLE_CLASS =
	"w-full justify-center px-4 py-2 web:hover:bg-row-hover web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent";

/**
 * Inline trailing 14 pt disclosure chevron shared by calm standalone receipts
 * and `QuietGroupBar`. Points right in LTR (`0deg`), left in RTL (`180deg`),
 * and rotates smoothly to point down (`90deg`) when expanded.
 */
export const DisclosureChevron = ({ open }: { open: boolean }) => {
	// Live locale changes drive `DirectionContext` (`useIsRTL`) without restarting
	// the app; also honour native `I18nManager.isRTL` when set.
	const isRtl = useIsRTL() || Boolean(I18nManager?.isRTL);
	const reduceMotion = useReducedMotion(false);
	const chevronColor = useTokenColor("ink-dim");
	const targetDeg = open ? 90 : isRtl ? 180 : 0;

	const degRef = useRef<Animated.Value | null>(null);
	if (degRef.current === null && typeof Animated?.Value === "function") {
		degRef.current = new Animated.Value(targetDeg);
	}
	useEffect(() => {
		const deg = degRef.current;
		if (deg === null) return;
		if (reduceMotion || typeof Animated?.timing !== "function") {
			deg.setValue(targetDeg);
			return;
		}
		const anim = Animated.timing(deg, {
			toValue: targetDeg,
			duration: CHEVRON_ROTATE_MS,
			easing: Easing?.out ? Easing.out(Easing.cubic) : undefined,
			useNativeDriver: true,
		});
		anim.start();
		return () => anim.stop();
	}, [targetDeg, reduceMotion]);

	const rotation =
		degRef.current !== null && typeof degRef.current.interpolate === "function"
			? degRef.current.interpolate({
					inputRange: [0, 90, 180],
					outputRange: ["0deg", "90deg", "180deg"],
				})
			: `${targetDeg}deg`;

	if (typeof Animated?.View !== "undefined" && degRef.current !== null) {
		return (
			<Animated.View
				className="shrink-0"
				pointerEvents="none"
				aria-hidden
				style={{ transform: [{ rotate: rotation }] }}
			>
				<ChevronRight size={14} strokeWidth={1.75} color={chevronColor} />
			</Animated.View>
		);
	}
	return (
		<View
			className="shrink-0"
			pointerEvents="none"
			aria-hidden
			style={{ transform: [{ rotate: `${targetDeg}deg` }] }}
		>
			<ChevronRight size={14} strokeWidth={1.75} color={chevronColor} />
		</View>
	);
};

/**
 * Calm standalone disclosure row for ungrouped peer, hub, Team Bridge, and
 * non-error background job receipts (matching `<TurnBar>`'s collapsed bar).
 *
 * WHY THIS EXISTS. Standalone inter-agent receipts used to render with the
 * technical monospace rail (`↔` / `↳` / `Hub · From …` + body snippet), which
 * belongs inside an expanded tool/quiet group (`GroupInsetContext > 0`) rather
 * than competing with conversation prose at the top level. Standalone, they
 * read as one quiet dimmed sans line (`Message from <name> >`) with no leading
 * glyph, no body preview, and no card chrome, expanding directly into clean
 * metadata + prose + actions + media.
 */
export type CalmReceiptDisclosureProps = {
	testID?: string;
	/** Dimmed sans-serif disclosure label (e.g. `Message from reviewer`). */
	label: string;
	/** Accessible name for the toggle button; defaults to `label`. */
	accessibilityLabel?: string;
	/** Controlled open state (owned by `TranscriptList` so windowing and Find
	 *  preserve expansions). Omit with `onToggle` for self-managed state. */
	open?: boolean;
	/** Called with the next open state on tap when controlled. */
	onToggle?: (open: boolean) => void;
	/** Expanded body content (optional metadata, prose body, actions, images). */
	children: React.ReactNode;
};

export const CalmReceiptDisclosure = ({
	testID,
	label,
	accessibilityLabel,
	open: controlledOpen,
	onToggle,
	children,
}: CalmReceiptDisclosureProps) => {
	const [ownOpen, setOwnOpen] = useState(false);
	const [pressed, setPressed] = useState(false);
	const [hovered, setHovered] = useState(false);
	const composedDir = useComposedDir();
	const open = controlledOpen ?? ownOpen;

	return (
		<View>
			<Pressable
				testID={testID}
				accessibilityRole={ROLE.button}
				accessibilityLabel={accessibilityLabel ?? label}
				accessibilityState={{ expanded: open }}
				aria-expanded={open}
				onPress={() => {
					if (controlledOpen !== undefined && onToggle !== undefined) {
						onToggle(!controlledOpen);
						return;
					}
					setOwnOpen((current) => !current);
				}}
				onPressIn={() => setPressed(true)}
				onPressOut={() => setPressed(false)}
				onHoverIn={() => setHovered(true)}
				onHoverOut={() => setHovered(false)}
				style={{ minHeight: TOUCH_FLOOR }}
				className={cx(
					CALM_DISCLOSURE_PRESSABLE_CLASS,
					(pressed || hovered) && TRACE_PRESS_WASH_CLASS,
				)}
			>
				<View className="flex-row items-center gap-2">
					<Text
						numberOfLines={1}
						ellipsizeMode="tail"
						className="min-w-0 shrink text-body-sm text-ink-dim"
						{...composedDir}
					>
						{label}
					</Text>
					<DisclosureChevron open={open} />
				</View>
			</Pressable>
			{open ? <View className="gap-1 px-4 pt-1 pb-2">{children}</View> : null}
		</View>
	);
};
