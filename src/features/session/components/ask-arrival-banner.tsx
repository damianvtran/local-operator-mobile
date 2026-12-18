import { useEffect, useRef } from "react";
import { Animated, PanResponder, Pressable, Text, View } from "react-native";

import type { ArrivalCue } from "@/features/session/ask-foreground";
import { t } from "@/i18n";
import { SURFACE } from "@/ui/a11y";
import { useReducedMotion } from "@/ui/appearance";
import { TOUCH_FLOOR } from "@/ui/layout";
import { LARGE_TEXT_SCALE } from "@/ui/text-scale";
import { useTextScale } from "@/ui/text-scale-provider";

/**
 * The arrival banner: one card at the top of the screen that says a question
 * arrived, without taking the screen (design spec §1; operator ruling 2026-12-17,
 * "show a banner and a count").
 *
 * WHAT IT NEVER DOES. It never opens the sheet, never takes keyboard focus (it
 * holds no text input, and a press of its buttons does not blur the composer
 * under it) and never covers more than its own card: the wrapper is
 * `pointerEvents="box-none"`, so a thumb outside the card reaches the screen.
 * Closing it loses nothing - the ask keeps its place in the count.
 *
 * Pure presentation: the cue, the two actions and the layout come in; the timer,
 * the haptic and the navigation are the host's (`ask-arrival-host.tsx`).
 */
export const bannerTitle = (cue: ArrivalCue): string => {
	if (cue.titleKey === "many_mixed") {
		return t("mobile.asks.arrival.many_mixed", { count: cue.count });
	}
	if (cue.titleKey === "many_same" && cue.sessionName !== null) {
		return t("mobile.asks.arrival.many_same", {
			count: cue.count,
			name: cue.sessionName,
		});
	}
	/* A question raised in the conversation already on screen needs no name: "New
	 *  question from <this conversation>" tells the reader where they already are.
	 *  (A merged cue keeps `many_same`: the catalogue has no unnamed form of it, and
	 *  `many_mixed` is written for different conversations.) */
	return cue.sessionName === null || cue.sameConversation
		? t("mobile.asks.arrival.one_unnamed")
		: t("mobile.asks.arrival.one", { name: cue.sessionName });
};

/** The screen reader's one reading of the card: Urgent first (it changes how
 *  fast the reader should act), then the title, then the question. */
export const bannerLabel = (cue: ArrivalCue): string =>
	[
		cue.urgent ? t("mobile.asks.arrival.urgent") : "",
		bannerTitle(cue),
		cue.question,
	]
		.filter((part) => part.length > 0)
		.join(". ");

/**
 * How the card lays out at the reader's text size (spec §8, large text). Past
 * `LARGE_TEXT_SCALE` the one-row card (title, question and Answer side by side)
 * leaves the words a sliver - measured at 200 %: "New questio…" - so the card
 * stacks: the title wraps in full, the question gets two lines, and Answer drops
 * below on its own full-width row. The Urgent tag stays beside the title and wraps
 * under it rather than shrinking it. The threshold is the ask bar's own, so the
 * two surfaces change shape at the same size.
 */
export const bannerLayout = (
	scale: number,
): {
	stacked: boolean;
	titleLines: number | undefined;
	questionLines: number;
} =>
	scale > LARGE_TEXT_SCALE
		? { stacked: true, titleLines: undefined, questionLines: 2 }
		: { stacked: false, titleLines: 2, questionLines: 1 };

/** A swipe up of at least this far closes the banner. Half the card's minimum
 *  height (64 pt, spec §1): a flick, not a graze. */
const SWIPE_UP_PT = 32;

export const AskArrivalBanner = ({
	cue,
	top,
	onAnswer,
	onClose,
}: {
	cue: ArrivalCue;
	/** Distance below the screen's top edge: the status bar's inset plus a gap. */
	top: number;
	onAnswer: () => void;
	onClose: () => void;
}) => {
	const reduceMotion = useReducedMotion();
	const { effectiveScale } = useTextScale();
	const layout = bannerLayout(effectiveScale);
	const slide = useRef(new Animated.Value(reduceMotion ? 0 : -80)).current;
	useEffect(() => {
		if (reduceMotion) return;
		Animated.timing(slide, {
			toValue: 0,
			duration: 180,
			useNativeDriver: true,
		}).start();
	}, [reduceMotion, slide]);

	const closeRef = useRef(onClose);
	closeRef.current = onClose;
	const pan = useRef(
		PanResponder.create({
			// Claim only a mostly-vertical upward drag: taps and the button stay theirs.
			onMoveShouldSetPanResponder: (_event, g) =>
				g.dy < -8 && Math.abs(g.dy) > Math.abs(g.dx),
			onPanResponderRelease: (_event, g) => {
				if (g.dy <= -SWIPE_UP_PT) closeRef.current();
			},
		}),
	).current;

	const title = bannerTitle(cue);
	const answerButton = (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={t("mobile.asks.arrival.answer")}
			testID={SURFACE.askArrivalAnswer}
			onPress={onAnswer}
			className={
				layout.stacked
					? "items-center justify-center self-stretch rounded-md bg-accent px-4"
					: "items-center justify-center rounded-md bg-accent px-4"
			}
			style={{ minHeight: TOUCH_FLOOR }}
		>
			<Text className="text-body-sm font-semibold text-on-accent">
				{t("mobile.asks.arrival.answer")}
			</Text>
		</Pressable>
	);
	/* A visible way out for a banner that does not time out (urgent), 44 pt at any
	 * text size. Its label is the existing `close` string. */
	const closeButton = (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={t("mobile.asks.arrival.close")}
			testID={SURFACE.askArrivalClose}
			onPress={onClose}
			className={
				layout.stacked
					? "items-center justify-center self-start rounded-md"
					: "items-center justify-center rounded-md"
			}
			style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
		>
			<Text aria-hidden className="text-body-sm text-ink-muted">
				✕
			</Text>
		</Pressable>
	);
	return (
		<View
			pointerEvents="box-none"
			className="absolute start-3 end-3"
			style={{ top, zIndex: 60 }}
		>
			<Animated.View
				{...pan.panHandlers}
				testID={SURFACE.askArrivalBanner}
				/* The live region is the Android half of the announcement; iOS is
				 *  announced by the host (`announceForAccessibility`). */
				accessibilityLiveRegion={cue.announce}
				style={{
					transform: [{ translateY: slide }],
					minHeight: 64,
					borderRadius: 14,
					shadowColor: "#000",
					shadowOpacity: 0.16,
					shadowRadius: 12,
					shadowOffset: { width: 0, height: 4 },
					elevation: 6,
				}}
				className={
					layout.stacked
						? "flex-row overflow-hidden border border-hairline bg-elevated py-2 pe-3"
						: "flex-row items-center gap-3 overflow-hidden border border-hairline bg-elevated py-2 pe-3"
				}
			>
				{/* The 3 pt leading bar: the accent, and the only colour the card owns. */}
				<View className="self-stretch bg-accent" style={{ width: 3 }} />
				<View
					className={
						layout.stacked
							? "min-w-0 flex-1 gap-2 ps-3"
							: "min-w-0 flex-1 gap-0.5"
					}
				>
					{/* The words are ONE accessible element (a parent that is `accessible`
					 *  would swallow the buttons, so it is only this block), read as
					 *  "Urgent, title, question", with the dismiss action on it. Answer
					 *  and Close stay their own buttons. */}
					<View
						accessible
						accessibilityLabel={bannerLabel(cue)}
						accessibilityActions={[
							{ name: "dismiss", label: t("mobile.asks.arrival.close") },
						]}
						onAccessibilityAction={(event) => {
							if (event.nativeEvent.actionName === "dismiss") onClose();
						}}
						className="gap-0.5"
					>
						<View
							className={
								layout.stacked
									? "flex-row flex-wrap items-start gap-x-2 gap-y-1"
									: "flex-row items-start gap-2"
							}
						>
							<Text
								className="min-w-0 shrink text-body-sm font-semibold text-ink"
								numberOfLines={layout.titleLines}
							>
								{title}
							</Text>
							{cue.urgent ? (
								<Text className="shrink-0 rounded-sm bg-accent-wash px-1.5 text-meta text-accent">
									{t("mobile.asks.arrival.urgent")}
								</Text>
							) : null}
						</View>
						{cue.question.length > 0 ? (
							<Text
								className="text-body-sm text-ink-muted"
								numberOfLines={layout.questionLines}
								ellipsizeMode="tail"
							>
								{cue.question}
							</Text>
						) : null}
					</View>
					{layout.stacked ? answerButton : null}
				</View>
				{layout.stacked ? null : answerButton}
				{closeButton}
			</Animated.View>
		</View>
	);
};
