import { ChevronRight } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import {
	Animated,
	Easing,
	Pressable,
	ScrollView,
	Text,
	View,
} from "react-native";

import { IntentShimmer } from "@/features/session/components/intent-shimmer";
import {
	SPACING_TIER_CLASS,
	type TranscriptSpacingTier,
} from "@/features/session/components/trace-rail";
import { TranscriptImage } from "@/features/session/components/transcript-image";
import {
	ACTIVE_ELAPSED_REVEAL_S,
	buildToolGroupHeader,
	formatToolGroupDuration,
	toolGroupAccessibleName,
} from "@/features/session/tool-group-header-model";
import type { TurnBarFacts } from "@/features/session/turn-condensing";
import { ROLE, transcriptImageId, turnBarId } from "@/ui/a11y";
import { useReducedMotion, useTokenColor } from "@/ui/appearance";
import { useComposedDir, useIsRTL } from "@/ui/direction";
import { HORIZONTAL_SCROLL_PROPS } from "@/ui/horizontal-scroll";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";

/**
 * Unified single-tier condensed tool-group bar.
 *
 * Replaces the old two-tier `TurnBar` + nested `FoldBar` with one calm,
 * glyph-free disclosure bar that condenses from tool #1 across both active and
 * settled turns:
 *   - No leading status glyph (`✓`/`✗`/`⟳`) and no red failure tally on the
 *     collapsed bar (operator ruling: failures remain clearly marked on each
 *     individual row when expanded).
 *   - Full-width `Pressable` spanning the entire transcript row at
 *     `minHeight: TOUCH_FLOOR` (44 pt iOS / 48 pt Android+web) with comfortable
 *     vertical padding and full-row `bg-row-hover` press & web hover highlight.
 *   - Phase-stable high-contrast `IntentShimmer` while `segmentActive === true`;
 *     dimmed present-tense intent while `segmentActive === false && turnActive === true`;
 *     dimmed strictly past-tense summary once `turnActive === false`.
 *   - Live 1Hz elapsed clock (`10s`, `45s`, `1m 9s`) revealed gently once an
 *     active group reaches `>= ACTIVE_ELAPSED_REVEAL_S` (10s), anchored once per
 *     segment so consecutive tools never reset the clock.
 *   - Inline trailing `ChevronRight` (14 pt, `lucide-react-native`) sitting right
 *     beside the label + optional timer, rotating smoothly to point down when
 *     expanded and mirrored in RTL.
 */
export type TurnBarProps = {
	/** Stable key for this bar (`turn.key` for a turn's primary bar or
	 *  `fold:<canonicalKey>` for subsequent/head-cut segments). */
	turnKey: string;
	/** Explicit testID (`turn-bar-<key>` or `fold-bar-<key>`); defaults to `turnBarId(turnKey)`. */
	barId?: string;
	facts: TurnBarFacts;
	/** The opening user prompt's first line, for screen-reader context. */
	headline: string;
	open: boolean;
	onToggle: (open: boolean) => void;
	/** True when THIS bar is the live pulsing tail of an active turn. */
	segmentActive?: boolean;
	/** True while the enclosing turn is still in-flight (defaults to `segmentActive`). */
	turnActive?: boolean;
	/** Monotonic start-instant anchor (`Date.now()` ms) for the live elapsed clock. */
	activeStartedAtMs?: number;
	/** Image loader for compact read-image thumbnail previews while collapsed. */
	loadImage?: (entryId: string, index: number) => Promise<string | null>;
	/**
	 * `false` paints the same bar with nothing behind it to open: no press target,
	 * hover wash or chevron, and a `progressbar` role instead of a disclosure
	 * button. Only `LiveTurnBar` sets it (see there); every real tool-group bar is
	 * interactive.
	 */
	interactive?: boolean;
	/** Provisioning and waiting are not elapsed model time. */
	suppressElapsed?: boolean;
};

/** The bar's own box, shared by the pressable bar and `LiveTurnBar` so the hand-over
 *  between them cannot move the text by construction. */
const BAR_SURFACE = "w-full justify-center px-4 py-2";

/** Gentle fade-in duration (ms) when the `>= 10s` active timer first appears. */
const TIMER_REVEAL_MS = 200;
/** Smooth chevron rotation duration (ms) on expand/collapse. */
const CHEVRON_ROTATE_MS = 150;

export const TurnBar = ({
	turnKey,
	barId,
	facts,
	headline,
	open,
	onToggle,
	segmentActive = false,
	turnActive = segmentActive,
	activeStartedAtMs,
	loadImage,
	interactive = true,
	suppressElapsed = false,
}: TurnBarProps) => {
	const composedDir = useComposedDir();
	const isRtl = useIsRTL();
	const reduceMotion = useReducedMotion(false);
	const chevronColor = useTokenColor("ink-dim");

	const [pressed, setPressed] = useState(false);
	const [hovered, setHovered] = useState(false);

	const header = buildToolGroupHeader({
		segmentActive,
		turnActive,
		intents: facts.intents,
		activeTool: facts.activeTool,
		steps: facts.steps,
		durationS: facts.durationS,
		singleFamily: facts.singleFamily,
		partial: facts.partial,
		receiptSender: facts.receiptSender,
		label: facts.label,
		steered: facts.steered,
	});

	// Fallback start anchor when `TurnBar` is mounted directly without a parent
	// anchor map; anchored once per active lifecycle so tools never reset it.
	const localAnchorRef = useRef<number | null>(null);
	const elapsedEnabled = header.allowLiveElapsed && !suppressElapsed;
	if (elapsedEnabled) {
		if (activeStartedAtMs !== undefined) {
			localAnchorRef.current = activeStartedAtMs;
		} else if (localAnchorRef.current === null) {
			const reportedS = Math.max(0, facts.initialElapsedS ?? facts.durationS);
			localAnchorRef.current = Date.now() - reportedS * 1000;
		}
	} else {
		localAnchorRef.current = null;
	}

	const anchorMs = activeStartedAtMs ?? localAnchorRef.current;
	const [nowTick, setNowTick] = useState<number>(() => Date.now());

	useEffect(() => {
		if (!elapsedEnabled) return;
		setNowTick(Date.now());
		const timer = setInterval(() => {
			setNowTick(Date.now());
		}, 1000);
		return () => clearInterval(timer);
	}, [elapsedEnabled]);

	const liveElapsedS =
		elapsedEnabled && anchorMs !== null
			? Math.max(0, Math.floor((nowTick - anchorMs) / 1000))
			: 0;
	const showLiveElapsed =
		elapsedEnabled && liveElapsedS >= ACTIVE_ELAPSED_REVEAL_S;
	const liveElapsedText = showLiveElapsed
		? formatToolGroupDuration(liveElapsedS)
		: null;

	// One-time gentle fade-in when the timer crosses >= 10s; steady on 1Hz ticks.
	const timerOpacityRef = useRef<Animated.Value | null>(null);
	if (
		timerOpacityRef.current === null &&
		typeof Animated?.Value === "function"
	) {
		timerOpacityRef.current = new Animated.Value(
			showLiveElapsed && reduceMotion ? 1 : 0,
		);
	}
	useEffect(() => {
		const opacity = timerOpacityRef.current;
		if (opacity === null) return;
		if (!showLiveElapsed) {
			opacity.setValue(0);
			return;
		}
		if (reduceMotion || typeof Animated?.timing !== "function") {
			opacity.setValue(1);
			return;
		}
		const anim = Animated.timing(opacity, {
			toValue: 1,
			duration: TIMER_REVEAL_MS,
			easing: Easing?.out ? Easing.out(Easing.cubic) : undefined,
			useNativeDriver: true,
		});
		anim.start();
		return () => anim.stop();
	}, [showLiveElapsed, reduceMotion]);

	// Smooth chevron rotation: 0deg (LTR closed) / 180deg (RTL closed) -> 90deg (open).
	const targetChevronDeg = open ? 90 : isRtl ? 180 : 0;
	const chevronDegRef = useRef<Animated.Value | null>(null);
	if (chevronDegRef.current === null && typeof Animated?.Value === "function") {
		chevronDegRef.current = new Animated.Value(targetChevronDeg);
	}
	useEffect(() => {
		const deg = chevronDegRef.current;
		if (deg === null) return;
		if (reduceMotion || typeof Animated?.timing !== "function") {
			deg.setValue(targetChevronDeg);
			return;
		}
		const anim = Animated.timing(deg, {
			toValue: targetChevronDeg,
			duration: CHEVRON_ROTATE_MS,
			easing: Easing?.out ? Easing.out(Easing.cubic) : undefined,
			useNativeDriver: true,
		});
		anim.start();
		return () => anim.stop();
	}, [targetChevronDeg, reduceMotion]);

	const chevronRotation =
		chevronDegRef.current !== null &&
		typeof chevronDegRef.current.interpolate === "function"
			? chevronDegRef.current.interpolate({
					inputRange: [0, 90, 180],
					outputRange: ["0deg", "90deg", "180deg"],
				})
			: `${targetChevronDeg}deg`;

	const accessibleName = toolGroupAccessibleName({
		label: header.label,
		headline,
		liveElapsedText,
	});

	const collapsedImages =
		!open && loadImage && facts.images && facts.images.length > 0
			? facts.images
			: null;

	// Apply page direction only to localized/composed headers; model-authored
	// intents stay natural-direction (`dir="auto"`) so English intents do not
	// truncate from the left in RTL locales like Urdu.
	const isModelAuthoredIntent =
		header.kind === "active-intent" || header.kind === "turn-active-intent";

	const chevron =
		typeof Animated?.View !== "undefined" && chevronDegRef.current !== null ? (
			<Animated.View
				className="shrink-0"
				pointerEvents="none"
				aria-hidden
				style={{ transform: [{ rotate: chevronRotation }] }}
			>
				<ChevronRight size={14} strokeWidth={1.75} color={chevronColor} />
			</Animated.View>
		) : (
			<View
				className="shrink-0"
				pointerEvents="none"
				aria-hidden
				style={{ transform: [{ rotate: `${targetChevronDeg}deg` }] }}
			>
				<ChevronRight size={14} strokeWidth={1.75} color={chevronColor} />
			</View>
		);

	const row = (
		<View className="flex-row items-center gap-2">
			<View className="min-w-0 shrink">
				<IntentShimmer
					text={header.label}
					active={header.showShimmer}
					thinkingGap={header.kind === "thinking-gap"}
					composedDir={isModelAuthoredIntent ? undefined : composedDir}
				/>
			</View>
			{liveElapsedText !== null ? (
				timerOpacityRef.current !== null &&
				typeof Animated?.View !== "undefined" ? (
					<Animated.View
						className="shrink-0"
						style={{ opacity: timerOpacityRef.current }}
						aria-hidden
					>
						<Text className="text-meta text-ink-dim tabular-nums">
							{liveElapsedText}
						</Text>
					</Animated.View>
				) : (
					<Text
						className="shrink-0 text-meta text-ink-dim tabular-nums"
						aria-hidden
					>
						{liveElapsedText}
					</Text>
				)
			) : null}
			{interactive ? chevron : null}
		</View>
	);

	const pressable = interactive ? (
		<Pressable
			testID={barId ?? turnBarId(turnKey)}
			accessibilityRole={ROLE.button}
			accessibilityLabel={accessibleName}
			accessibilityState={{ expanded: open }}
			onPress={() => onToggle(!open)}
			onPressIn={() => setPressed(true)}
			onPressOut={() => setPressed(false)}
			onHoverIn={() => setHovered(true)}
			onHoverOut={() => setHovered(false)}
			style={{ minHeight: TOUCH_FLOOR }}
			className={cx(
				BAR_SURFACE,
				"web:hover:bg-row-hover web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent",
				(pressed || hovered) && "bg-row-hover",
			)}
		>
			{row}
		</Pressable>
	) : (
		/* Same geometry as the pressable bar (full width, 44/48 pt floor, `px-4
		 * py-2`) so the hand-over to the real bar moves nothing. The name is the
		 * label alone: the 1 Hz clock is `aria-hidden` here as on the real bar, and
		 * a name that changed every second would re-announce on the live region. */
		<View
			testID={barId ?? turnBarId(turnKey)}
			accessibilityRole={ROLE.progressbar}
			accessibilityLabel={header.label}
			accessibilityLiveRegion="polite"
			style={{ minHeight: TOUCH_FLOOR }}
			className={BAR_SURFACE}
		>
			{row}
		</View>
	);

	if (collapsedImages === null || !loadImage) {
		return pressable;
	}

	return (
		<View>
			{pressable}
			{/* Compact horizontal thumbnail strip for picture-only `read` calls rolled
			 * into this collapsed tool group; expanding unmounts this preview so full
			 * images appear directly beneath their expanded `Read` rows. */}
			<ScrollView
				{...HORIZONTAL_SCROLL_PROPS}
				horizontal
				showsHorizontalScrollIndicator={false}
				contentContainerClassName="flex-row items-center gap-2 px-4 pb-2"
			>
				{collapsedImages.map((img) => (
					<TranscriptImage
						key={`${img.entryId}:${img.index}`}
						entryId={img.entryId}
						index={img.index}
						mimeType={img.mimeType}
						group={collapsedImages}
						load={loadImage}
						testID={transcriptImageId(img.entryId, img.index)}
						compact
					/>
				))}
			</ScrollView>
		</View>
	);
};

const NO_TOGGLE = () => {};

/**
 * The live turn bar for a live turn that has painted nothing of its own yet: the
 * same shimmering label, the same `>= 10s` live clock and the same row geometry
 * as the condensed tool-group bar that takes over when the first tool call lands,
 * minus the chevron (there is nothing behind it to open).
 *
 * WHY IT EXISTS. An in-progress state carried on a separate spinner row
 * (`WorkingLine`) beside the list left two elements for one turn (`Thinking 18s ›`
 * over `⁞ thinking 3s`). A turn gets ONE live indicator: this bar while no row
 * carries it, the real bar after. `TranscriptList` mounts it (`liveBar`) only
 * when the plan it just drew has no live carrier (`CondensePlan.newestTurn`), on
 * the startup transcript and the session screen alike, so it is never beside a
 * bar or streaming text that already says the same thing.
 *
 * `label` is the thinking-gap's own override (the optimistic "Starting with …");
 * `null` is the catalogued "Thinking". `elapsedS` seeds the clock with the age the
 * wire already reported, so adopting a turn that is already running does not
 * restart it at zero.
 */
export const LiveTurnBar = ({
	label = null,
	elapsedS = 0,
	testID,
	suppressElapsed,
	tier = "first",
}: {
	label?: string | null;
	elapsedS?: number;
	testID?: string;
	suppressElapsed?: boolean;
	/** The vertical-rhythm tier the real bar would take in this slot
	 *  (`tailSpacingTier`), so the hand-over to it moves nothing. */
	tier?: TranscriptSpacingTier;
}) => (
	<View className={SPACING_TIER_CLASS[tier]}>
		<TurnBar
			turnKey="live-turn"
			suppressElapsed={suppressElapsed}
			barId={testID}
			facts={{ steps: 0, durationS: 0, label, initialElapsedS: elapsedS }}
			headline=""
			open={false}
			onToggle={NO_TOGGLE}
			segmentActive
			interactive={false}
		/>
	</View>
);
