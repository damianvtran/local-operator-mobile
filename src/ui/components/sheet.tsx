import { X } from "lucide-react-native";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	AccessibilityInfo,
	Animated,
	Easing,
	findNodeHandle,
	Keyboard,
	Modal,
	Platform,
	Pressable,
	type ScrollView,
	type Text,
	useWindowDimensions,
	View,
	type ViewStyle,
} from "react-native";
import {
	Gesture,
	GestureDetector,
	GestureHandlerRootView,
} from "react-native-gesture-handler";
import { useGenericKeyboardHandler } from "react-native-keyboard-controller";
import Animated2, {
	cancelAnimation,
	runOnJS,
	useAnimatedStyle,
	useSharedValue,
	withSpring,
	withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { ScopedVariables } from "uniwind";
import {
	type KeyboardFrame,
	keyboardFrameNow,
	subscribeKeyboardFrame,
} from "@/features/session/keyboard-frame";
import { frameAction } from "@/features/session/keyboard-motion";
import { t } from "@/i18n";
import { haptic } from "@/lib/haptics";
import { CONTROL, ROLE, SURFACE } from "@/ui/a11y";
import { useReducedMotion, useTokenColor } from "@/ui/appearance";
import { Heading } from "@/ui/components/heading";
import { IconButton } from "@/ui/components/icon-button";
import {
	ModalScopeContext,
	useModalStackEntry,
} from "@/ui/components/modal-stack-entry";
import { SheetBodyScrollContext } from "@/ui/components/sheet-body-scroll";
import { type ComposedDirProps, DirectionView } from "@/ui/direction";
import { useShadow } from "@/ui/elevation";
import { useModalDismissal } from "@/ui/modal-dismissal-ledger";
import {
	createTransitionTick,
	exitPointerEvents,
	useModalExit,
} from "@/ui/modal-exit";
import { effectiveDuration, parseCubicBezier } from "@/ui/motion";
import {
	guardScrimFocus,
	keyboardInput,
	PROGRAMMATIC_FOCUS_CLASS,
	scrimFocusRedirect,
	titleRingQuiet,
} from "@/ui/programmatic-focus";
import {
	sheetKeyboardLift,
	sheetKeyboardMotionHandlers,
	sheetKeyboardRoom,
	sheetResizableBodyHeight,
} from "@/ui/sheet-keyboard";
import {
	dragMode,
	openingResizeSize,
	recallResizeSize,
	rememberResizeSize,
	resistResizeDrag,
	type SheetResizeSize,
	settleResize,
	sheetResizeSizes,
} from "@/ui/sheet-resize";
import {
	FOCUS_HEADER_GAP,
	focusScrollTarget,
	pinnedRevealScroll,
} from "@/ui/sheet-scroll";
import { useTextScale } from "@/ui/text-scale-provider";
import { DURATIONS, EASINGS } from "@/ui/tokens.gen";
import {
	cx,
	SHEET_DETENTS,
	SHEET_SURFACE_CLASS,
	type SheetDetent,
} from "@/ui/variants";

/**
 * What the header and the pinned footer are assumed to cost on the FIRST frame,
 * before `onLayout` has answered.
 *
 * Deliberately generous (a 56 pt title row and a 104 pt action region at 100 %,
 * against 56 + 52 measured on the narrowest phone): these only shrink the body
 * for one frame, and the failure they guard against is a surface drawn taller
 * than the column — which is the shape that puts a sheet's own title in the
 * device's top unsafe band.
 */
const CHROME_SEED_HEADER = 64;
const CHROME_SEED_FOOTER = 112;
/** The body never collapses to nothing, however tall the reader's type is. */
const MIN_CONTENT_HEIGHT = 120;

/**
 * The cut-edge fade's height, in pt — the markdown table's own band width.
 *
 * WHY IT EXISTS (design D63-1): at 200 % on a 320 pt phone the sheet's fixed
 * chrome left a ~145 pt body, and the second result row was cut to a 5 pt
 * strip of ascender tops a hair above the pinned footer with NO cue between —
 * a partially drawn row reads as a rendering fault, not as content. The band
 * paints the sheet's own ground, transparent at the content edge and solid at
 * the footer edge, so a cut row fades INTO the chrome: the standard "there is
 * more below" of the app's own table scrollers. It is drawn only while that
 * is true (the body overflows and is not scrolled to its end).
 */
const SHEET_BODY_FADE = 24;

/**
 * How long the keyboard's own move of the sheet is given before a focused field's
 * reveal is re-computed. The platform's keyboard animation is ~250 ms; the surface
 * follows it on the same curve, so anything sooner measures a body that is still
 * moving.
 */
const KEYBOARD_SETTLE_MS = 350;

/**
 * Gradient ids must be unique per instance (two sheets can share one document,
 * and `url(#…)` resolves to the first id in it). A module counter, like the
 * markdown table's fades: the id must be stable across re-renders — a
 * recomputed id would drop the fill mid-frame.
 */
let sheetFadeSeq = 0;

/* ONE gate for every sheet in the app, at module scope on purpose: the two
 *  sheets of a hand-off are different component instances, and only a shared
 *  gate can see that their edges are one event (`createTransitionTick`). */
const sheetTransitionTick = createTransitionTick(() => haptic("selection"));

/**
 * A bottom sheet: bottom-anchored, never centred — a centred dialog on a phone is
 * under neither thumb (docs/design/components.md § 8).
 *
 * The detent cap is a fraction of the SCROLL COLUMN this sheet lives in, not of
 * the viewport. That distinction is the reason the height is measured with
 * `onLayout`: the two numbers are identical until a keyboard opens, which is
 * exactly when the mistake bites — the shipped web client measured a `60dvh` card
 * putting its own send button under the column's clipped foot at 360×780.
 *
 * **No drag-to-dismiss.** A drag handle that dismisses is a trap on a surface
 * that holds a typed answer, so dismissal stays the scrim, the Close control and
 * Escape. A sheet may opt into `resizable`, which gives the grab bar a drag that
 * RESIZES between two heights (Medium and Large) and springs back past either
 * end — never a dismissal. Off by default: the handle exists only where the drag
 * does, which is the rule this primitive shipped with.
 *
 * Focus: on a phone the platform moves focus into a modal for us, and the
 * platform's own behaviour is what a screen reader follows. What the kit asks for
 * that is NOT automatic — returning focus to the opener on close — is left to the
 * caller, because only the caller holds the opener's ref.
 */
export type SheetProps = {
	visible: boolean;
	onClose: () => void;
	/** Web: after focus return. RN fires this after native dismissal on iOS,
	 * not Android (https://reactnative.dev/docs/modal#ondismiss). */
	onDismiss?: () => void;
	/**
	 * Close in ONE commit, with no exit animation (passed through as `skip` to
	 * `useModalExit`). Optional for hand-offs: `useModalExit` now decides its exit
	 * synchronously in the close render, so `<Modal>`'s `visible` stays `true`
	 * continuously through any exit and flips `true → false` exactly once —
	 * iOS `RCTModalHostViewComponentView` never re-presents a closing sheet,
	 * with or without `exitInstantly`. Callers that pass `exitInstantly` for a
	 * system-picker or Paste hand-off still get an immediate close.
	 */
	exitInstantly?: boolean;
	/** Once per close, after the commit that stops holding the native Modal
	 * shown (after any exit animation): the earliest point a caller may start
	 * a fallback for an `onDismiss` that never arrives (#248). */
	onHidden?: () => void;
	/** The native Modal reported the sheet presented (its `onShow`). Diagnostic
	 *  only: iOS can fail a presentation with no callback (`exitInstantly`), so
	 *  an open with no `onShown` is the evidence Commands records (#433). */
	onShown?: () => void;
	/** The sheet's accessible name; also its visible title. */
	title: string;
	/** Opt-in for a picker whose first announcement is its purpose, not Close. */
	focusTitle?: boolean;
	/** Drawer openers unmount; return to the persistent Home chip after RNW has
	 * completed its own focus return, never during the closing animation.
	 * A LIST is a fallback order: the first candidate that actually takes focus
	 * wins. One id is not enough when the caller cannot know which screen will
	 * be underneath at dismissal (UX round 1, U2 — a session screen has no Home
	 * chip, so focus fell to `body`). */
	returnFocusTestID?: string | readonly string[];
	detent?: SheetDetent;
	children: React.ReactNode;
	/**
	 * The pinned region: what answers the sheet, and the surface that reports why
	 * it refused, OUTSIDE the scroll region (docs/design/components.md § 8/§ 13).
	 *
	 * Why this exists rather than "make the sheet taller". A form whose answering
	 * control scrolls with its fields can put that control out of reach — measured
	 * on this slice's own create form at the `content` detent: on a 320 pt phone at
	 * 100 % the visible band ended at the Status chips, so `Create` and the relay's
	 * refusal were both below the fold, and at 200 % they were on EVERY phone; the
	 * refusal element was in the DOM in 27 of 28 captured combinations and painted
	 * in 11. Raising the detent does not fix it (the form is taller than the window
	 * at every detent), which is why the kit's rule is the three-region one: the
	 * header, the scrolling body, and a pinned action region that never scrolls.
	 */
	footer?: React.ReactNode;
	/**
	 * A pinned region UNDER the title and ABOVE the scrolling body: what must stay
	 * in view while the body scrolls — a search field above its results (the
	 * model picker). Measured into the chrome the cap is spent on, like the title
	 * row and the footer.
	 *
	 * Why a slot and not "put it first in the body": a field in the body scrolls
	 * away with the rows it filters, and with the keyboard up the body is a few
	 * rows tall — the reader typed into a field they could no longer see
	 * (TestFlight 1295).
	 */
	pinned?: React.ReactNode;
	/** Sticky section headers sit flush under pinned chrome; a 24px top fade would
	 *  paint over them. Default stays true for plain scroll bodies. */
	pinnedTopFade?: boolean;
	/** How many lines the title may wrap to. ONE by default (the app's
	 *  truncation idiom, below); a sheet whose title IS its state — the session
	 *  health sheet's "Not answering" — passes 2, because an ellipsis there cuts
	 *  the one word the sheet exists to say ("Not answe…" at 320 pt / 200 %,
	 *  design round 1 D7). THREE is for a title that carries a name the reader
	 *  must not lose: the Guard consent question names the asking organisation
	 *  (`Share Guard stats with {org}?`), and at 200 % text or in Urdu at 320 pt
	 *  two lines cut the org or the verb (design D2, PR #402). Opt-in: the
	 *  default stays one line. */
	titleLines?: 1 | 2 | 3;
	/** Dim the header's Close control while the sheet is mid-act (an answer in
	 *  flight): the scrim, Escape and back are already held by the caller, and a
	 *  Close that looks live but does nothing is a lie (UX U4, PR #402). Opt-in. */
	closeDisabled?: boolean;
	/** The title's base direction, from `useComposedDir()`, for a title composed
	 *  from a translated frame and a Latin token (the Guard consent heading,
	 *  `Guard کے اعداد و شمار {org} کے ساتھ…`). Passed to `Heading.composedDir`;
	 *  omitted, the title keeps the inferred base and every other sheet is
	 *  unchanged. */
	titleDir?: ComposedDirProps;
	testID?: string;
	/**
	 * Two sizes, Medium and Large, dragged between from the header (the grab bar
	 * goes in with it). OFF by default: a sheet that opts in is the exception, so
	 * every other sheet keeps the height its detent gives it and the rule in
	 * docs/design/components.md § 8 holds for all of them.
	 *
	 * Resize, never dismiss: past either size the surface resists and springs
	 * back, because closing a sheet discards a typed answer (ADR 0005 § 2). Close
	 * stays the scrim, the Close control and Escape/back.
	 */
	resizable?: boolean;
	/**
	 * Which sheet's remembered size this is. Several resizable sheets would
	 * otherwise share one choice; the default suits the one sheet that opts in.
	 */
	resizeKey?: string;
	/**
	 * The first tap on the dim area HIDES THE KEYBOARD rather than closing the
	 * sheet, when the keyboard is up. Opt-in, because it is only a kindness where
	 * the reader is typing an answer: elsewhere the first tap closing the sheet is
	 * the behaviour the rest of the app already has.
	 */
	dismissKeyboardOnScrimTap?: boolean;
	/**
	 * A tap on the body's own space — the question text, the gap between cards —
	 * puts the keyboard away. Opt-in because it is about typing an answer: the
	 * scrolling body of a search sheet also *is* its control (spec 3.3 rule 3).
	 *
	 * `keyboardShouldPersistTaps="handled"` alone does not do this: a tap on a
	 * `Text` child is consumed by that child, so the body's copy — which is most
	 * of what a reader sees between controls — never reaches the scroller.
	 */
	dismissKeyboardOnBodyTap?: boolean;
	/**
	 * The platform's own way of putting the keyboard away from the scrolling
	 * body: iOS's `interactive` follows the finger, Android's `on-drag` waits for
	 * the drag to end. Opt-in, and only meaningful with `resizable` in practice —
	 * a sheet whose body is a short form has nothing to drag.
	 */
	keyboardDismissMode?: "none" | "on-drag" | "interactive";
	/**
	 * Whether the body owns its scrolling (default). Turn it OFF for a body that
	 * IS a virtualised list (a `SectionList` of models): a VirtualizedList nested
	 * in the sheet's ScrollView loses its windowing and warns, so list mode
	 * renders the children in a plain View with the same height cap and leaves
	 * scrolling to them. The list IS the capped body: it must fill it (flexGrow),
	 * not sit under fixed siblings that can squeeze it to nothing. The body
	 * content carries its own bottom gutter (see `SheetBodyScroll`
	 * `contentBottomPadding`) and reports scroll facts through the context's
	 * `reportBodyScroll`, so the pinned-region fade still works over a list.
	 */
	scroll?: boolean;
};

export const Sheet = ({
	visible,
	onClose,
	onDismiss,
	exitInstantly = false,
	onHidden,
	onShown,
	title,
	focusTitle = false,
	returnFocusTestID,
	detent = "content",
	children,
	footer,
	pinned,
	pinnedTopFade = true,
	titleLines = 1,
	closeDisabled = false,
	titleDir,
	testID,
	resizable = false,
	resizeKey = "sheet",
	dismissKeyboardOnScrimTap = false,
	dismissKeyboardOnBodyTap = false,
	keyboardDismissMode,
	scroll = true,
}: SheetProps) => {
	const titleRef = useRef<Text>(null);
	/* The scrim's DOM node, read only by the web focus guard below. */
	const scrimRef = useRef<View>(null);
	/* The header row, read only by the web focus guard below to find this sheet's
	 *  own Close (a nested sheet has its own, so the search is scoped). */
	const headerRef = useRef<View>(null);
	const reduceMotion = useReducedMotion();
	const shadow = useShadow("overlay");
	const scrimColour = useTokenColor("scrim");
	/* The home-indicator inset belongs to the SCROLL CONTENT, not the sheet's own
	 *  bottom edge: the surface stays anchored where flex puts it (screen bottom),
	 *  and the last row of content has to clear the indicator. Without it the last
	 *  row sat ~10 pt UNDER the indicator on a 34 pt-inset device — the rest of the
	 *  app already reads the insets (`screen.tsx`), so this was an inconsistency
	 *  of the primitive, not a policy (`E2` D1/U-05). */
	const insets = useSafeAreaInsets();
	/* The scaled type variables, republished INSIDE the modal — the why is at
	 *  the `ScopedVariables` call below. */
	const { variables } = useTextScale();
	const [columnHeight, setColumnHeight] = useState(0);
	const rise = useRef(new Animated.Value(0)).current;
	const scrimFade = useRef(new Animated.Value(0)).current;
	/* Exit slide of the WHOLE surface card off the bottom: 0 open, → 1 on exit,
	 *  interpolated to `[0, windowHeight]` on a native-driver `translateY`. Pure
	 *  transform — no layout changes during exit. */
	const drop = useRef(new Animated.Value(0)).current;

	/* Registered from `visible` (released on close immediately, not held for the
	 *  exit); declared before `useModalExit` so `ownScope` excludes this sheet's
	 *  own still-registered entry from the close render's `othersOpen`. */
	const { covered, dims: drawsDim, scope } = useModalStackEntry(visible);

	/* Whether this keyboard is the sheet's to put down. A sheet can open over a
	 *  keyboard that belongs to the composer behind it (the Modal is transparent,
	 *  so its presenter and first responder stay). A seed never claims it; only a
	 *  keyboard that RISES (overlap 0 → >0) while this sheet is open is owned. */
	const ownsKeyboard = useRef(false);

	/* UI-thread keyboard position and arbitration flags. `overlapSV` is the raw
	 *  overlap/height (pt, ≥0) driven by `react-native-keyboard-controller` per
	 *  frame; `closingSV` freezes lift/body updates for the exit so exit does
	 *  pure transform/opacity with zero layout work. */
	const overlapSV = useSharedValue(
		visible ? Math.max(0, keyboardFrameNow().overlap) : 0,
	);
	const motionActiveSV = useSharedValue(false);
	const interactiveSV = useSharedValue(false);
	const closingSV = useSharedValue(!visible);
	const keyboardUp = useSharedValue(overlapSV.value > 0);
	const resizableSV = useSharedValue(resizable);

	/* The ONLY keyboard React state: coarse "overlap > 0", updated through a ref
	 *  mirror so an equal boolean never schedules a React render pass. Every
	 *  intermediate keyboard frame moves shared values (`overlapSV`, `resizeBody`)
	 *  without re-rendering `Sheet` or `bodyScroll`. */
	const [keyboardShown, setKeyboardShownState] = useState(
		() => visible && overlapSV.value > 0,
	);
	const keyboardShownRef = useRef(keyboardShown);
	const setKeyboardShown = useCallback((next: boolean) => {
		if (keyboardShownRef.current === next) return;
		keyboardShownRef.current = next;
		setKeyboardShownState(next);
	}, []);

	/* THE EXIT. Full withdrawal off the screen bottom (`drop` 0 → 1) plus scrim
	 *  fade on the native driver over `duration.base` (180 ms token) with
	 *  `out-expo` on `drop` (immediate departure, never floating above a
	 *  withdrawing keyboard). `useModalExit` holds `shown` continuously true and
	 *  flips `<Modal>` `visible` false ONCE, after `done`. */
	const exitMs = effectiveDuration(DURATIONS.base, reduceMotion);
	const exiting = useModalExit({
		visible,
		reduceMotion,
		durationMs: exitMs,
		skip: exitInstantly,
		ownScope: scope,
		reset: () => {
			rise.setValue(0);
			drop.setValue(0);
			scrimFade.setValue(0);
		},
		animateOut: (done) => {
			Animated.parallel([
				Animated.timing(drop, {
					toValue: 1,
					duration: exitMs,
					easing: Easing.bezier(...parseCubicBezier(EASINGS["out-expo"])),
					useNativeDriver: true,
				}),
				Animated.timing(scrimFade, {
					toValue: 0,
					duration: exitMs,
					useNativeDriver: true,
				}),
			]).start(done);
		},
		onHidden: () => {
			/* After the commit that really hid `<Modal>`: drop the frozen keyboard
			 *  lift so the next open starts clean before it re-seeds. */
			overlapSV.value = 0;
			keyboardUp.value = false;
			motionActiveSV.value = false;
			interactiveSV.value = false;
			ownsKeyboard.current = false;
			setKeyboardShown(false);
			onHidden?.();
		},
	});

	/* One tick when the sheet arrives and one when it leaves (P16) — on a real
	 *  transition only, never for a sheet that mounts closed. Through the shared
	 *  gate, so a sheet handing off to another in one press is ONE tick (R4). */
	const wasVisible = useRef(visible);
	useEffect(() => {
		if (wasVisible.current !== visible) {
			sheetTransitionTick();
		}
		wasVisible.current = visible;
	}, [visible]);

	/* Close-side keyboard & freeze BEFORE paint/passive effects. Runs in
	 *  `useLayoutEffect` on the true→false edge so `Keyboard.dismiss()` starts
	 *  with the close frame rather than one passive-effect task later, and only
	 *  for a keyboard this sheet owns (never a borrowed composer keyboard). */
	const closeEdgeVisible = useRef(visible);
	useLayoutEffect(() => {
		closingSV.value = !visible;
		if (visible) {
			/* Seed synchronously from the store (after subscribing on passive
			 *  effect it re-seeds too, in case first subscribe read native metrics):
			 *  a sheet opened over an already-up keyboard starts above it at once. */
			ownsKeyboard.current = false;
			const present = keyboardFrameNow();
			const seedOverlap =
				Number.isFinite(present.overlap) && present.overlap > 0
					? present.overlap
					: 0;
			overlapSV.value = seedOverlap;
			keyboardUp.value = seedOverlap > 0;
			setKeyboardShown(seedOverlap > 0);
		} else if (closeEdgeVisible.current) {
			if (
				(overlapSV.value > 0 || keyboardShownRef.current) &&
				ownsKeyboard.current
			) {
				Keyboard.dismiss();
			}
			ownsKeyboard.current = false;
		}
		closeEdgeVisible.current = visible;
	}, [visible, closingSV, overlapSV, keyboardUp, setKeyboardShown]);

	/* Entry: rise and scrim over their token durations, `drop` back to 0 (a reopen
	 *  mid-exit glides back from wherever `drop` reached instead of snapping). */
	useEffect(() => {
		if (!visible) return;
		Animated.parallel([
			Animated.timing(rise, {
				toValue: 1,
				duration: effectiveDuration(DURATIONS.slow, reduceMotion),
				easing: Easing.bezier(...parseCubicBezier(EASINGS["out-expo"])),
				useNativeDriver: true,
			}),
			Animated.timing(drop, {
				toValue: 0,
				duration: effectiveDuration(DURATIONS.base, reduceMotion),
				easing: Easing.bezier(...parseCubicBezier(EASINGS["out-expo"])),
				useNativeDriver: true,
			}),
			Animated.timing(scrimFade, {
				toValue: 1,
				duration: effectiveDuration(DURATIONS.fast, reduceMotion),
				useNativeDriver: true,
			}),
		]).start();
	}, [visible, rise, drop, scrimFade, reduceMotion]);

	const fraction = SHEET_DETENTS[detent];
	/*
	 * THE CAP EXISTS FROM THE FIRST FRAME, and that is the whole reason for the
	 * window fallback.
	 *
	 * `columnHeight` comes from `onLayout`, which react-native-web answers from a
	 * `ResizeObserver` — a frame LATER. Until it lands, a bounded detent had no
	 * bound at all, so a tall sheet was painted at its full natural height for one
	 * frame and its own header row sat inside the device's top unsafe band.
	 * MEASURED, not reasoned about: this slice's audit re-drives the create cell,
	 * reads the geometry as soon as the sheet's marker appears, and reported
	 * `U-05 dialog content sits at 1pt, inside the 20pt unsafe top inset` — while
	 * the captured FRAME of the same cell (taken after the settle window, when
	 * `onLayout` had landed) was correctly capped. The window's height is the right
	 * seed rather than a guess: the column IS the window until a keyboard opens,
	 * which is the case `onLayout` exists to correct — ON THE WEB ONLY. A native
	 * `Modal` is not resized for the keyboard (iOS keeps the full window; Android
	 * is edge-to-edge, so the IME is an inset), so there the column never shrinks
	 * and the keyboard is handled from its own frame below (`keyboardLift`).
	 */
	const windowHeight = useWindowDimensions().height;
	const capHeight = columnHeight > 0 ? columnHeight : windowHeight;
	/*
	 * THE CAP IS SPENT ACROSS THREE REGIONS, not on the body alone.
	 *
	 * The detent bounds the SURFACE — header, scrolling body, pinned footer — so the
	 * body gets the cap MINUS the two rows that never scroll. Bounding only the body
	 * (what this did before the footer existed) drew a surface as tall as the cap
	 * PLUS the header, and with a footer it would have been the cap plus both: the
	 * header could pass the column's own top and land in the unsafe band, which is
	 * the `U-05` shape this file already carries a fix for. Bounding the surface
	 * itself (`maxHeight` on it, with `flexShrink` on the body) was tried first and
	 * measured WRONG: react-native-web does not shrink a `ScrollView` inside a
	 * max-constrained column, so the surface was bounded while its content spilled
	 * past the sheet's own edge over the scrim — the audit's `U-08` reported the
	 * spill as a 318x238pt overlap on every scale, and the pinned action was drawn
	 * below the viewport rather than above it.
	 *
	 * The two measured rows are what they are only after `onLayout`, so the first
	 * frame uses `CHROME_SEED` — deliberately generous, because the failure it
	 * guards against is a surface that is too tall rather than too short.
	 */
	const [headerHeight, setHeaderHeight] = useState(0);
	const [footerHeight, setFooterHeight] = useState(0);
	const [pinnedHeight, setPinnedHeight] = useState(0);
	const measuredChrome = headerHeight + footerHeight;
	const chrome =
		(measuredChrome > 0
			? measuredChrome
			: footer === undefined
				? CHROME_SEED_HEADER
				: CHROME_SEED_HEADER + CHROME_SEED_FOOTER) +
		(pinned === undefined ? 0 : pinnedHeight);
	const detentContentHeight =
		fraction === null
			? undefined
			: Math.max(MIN_CONTENT_HEIGHT, Math.round(capHeight * fraction) - chrome);

	/* ── THE OPT-IN RESIZE (`resizable`) ─────────────────────────────────────
	 * Two sizes, Medium and Large, dragged between from the header. The body's
	 * HEIGHT is what animates and the footer never moves, so a taller sheet grows
	 * its content region instead of sliding Answer/Decline off the bottom edge
	 * (docs/design/components.md § 8; the arithmetic is in `@/ui/sheet-resize`).
	 *
	 * The gesture lives INSIDE the `Modal` and gets its own
	 * `GestureHandlerRootView`: a native `Modal` is a separate root view on iOS,
	 * so touches inside it never reach a handler root mounted at the app root
	 * (react-native-gesture-handler's "Usage with modals"). It is mounted per
	 * sheet and only when a sheet opts in — `app/_layout.tsx` is shared with other
	 * lanes, and a root there would not reach these touches anyway. */
	const [contentHeight, setContentHeight] = useState(0);
	/* Medium and Large WITHOUT the keyboard ceiling: keyboard frames never rewrite
	 *  the size the reader chose, they only overlay the keyboard's body room. */
	const resizeSizes = sheetResizeSizes({
		capHeight,
		chrome,
		contentHeight: contentHeight > 0 ? contentHeight : Number.POSITIVE_INFINITY,
		floor: MIN_CONTENT_HEIGHT,
		ceiling: Number.POSITIVE_INFINITY,
	});
	const [resizeSize, setResizeSize] = useState<SheetResizeSize>(
		() => recallResizeSize(resizeKey) ?? "medium",
	);
	const nonKeyboardRestingBodyHeight =
		resizeSize === "large" ? resizeSizes.large : resizeSizes.medium;
	const resizeBody = useSharedValue(resizeSizes.medium);
	const resizeDragStart = useSharedValue(0);
	const resizeMin = useSharedValue(resizeSizes.medium);
	const resizeMax = useSharedValue(resizeSizes.large);
	const resizeDragging = useSharedValue(false);
	const keyboardDismissedByDrag = useSharedValue(false);
	const dragStartedWithKeyboard = useSharedValue(false);
	const resizeSizeRef = useRef<SheetResizeSize>(resizeSize);
	const snappedTarget = useRef<number | null>(null);
	const remember = useCallback(
		(next: SheetResizeSize, springTarget?: number) => {
			rememberResizeSize(resizeKey, next);
			/* A release that lands on the size already chosen changes no state, so
			 *  the sync effect never runs to consume the target: clearing it here
			 *  is what keeps a stale value from skipping a LATER, needed spring
			 *  (review r3 m-b). */
			if (resizeSizeRef.current === next) {
				snappedTarget.current = null;
				return;
			}
			snappedTarget.current = springTarget ?? null;
			resizeSizeRef.current = next;
			haptic("selection");
			setResizeSize(next);
		},
		[resizeKey],
	);
	const dismissKeyboard = useCallback(() => {
		Keyboard.dismiss();
	}, []);

	/* Infrequent geometry mirrored into shared values so the `[]`-dep keyboard
	 *  handlers never close over stale render-scope numbers. Runs after every
	 *  render in `useLayoutEffect` (before passive store seed and before paint). */
	const columnHeightSV = useSharedValue(columnHeight);
	const windowHeightSV = useSharedValue(windowHeight);
	const capHeightSV = useSharedValue(capHeight);
	const safeTopSV = useSharedValue(insets.top);
	const chromeSV = useSharedValue(chrome);
	const restingBodyHeightSV = useSharedValue(nonKeyboardRestingBodyHeight);
	useLayoutEffect(() => {
		columnHeightSV.value = columnHeight;
		windowHeightSV.value = windowHeight;
		capHeightSV.value = capHeight;
		safeTopSV.value = insets.top;
		chromeSV.value = chrome;
		restingBodyHeightSV.value = nonKeyboardRestingBodyHeight;
		resizableSV.value = resizable;
	});

	const resizableTarget = useCallback(
		(overlap: number) =>
			sheetResizableBodyHeight({
				overlap,
				capHeight: capHeightSV.value,
				columnHeight: columnHeightSV.value,
				windowHeight: windowHeightSV.value,
				safeTop: safeTopSV.value,
				chrome: chromeSV.value,
				restingBodyHeight: restingBodyHeightSV.value,
			}),
		[
			capHeightSV,
			columnHeightSV,
			windowHeightSV,
			safeTopSV,
			chromeSV,
			restingBodyHeightSV,
		],
	);

	/* Coarse JS snapshot of keyboard room (for callbacks/reveal settle only — never
	 *  a per-frame style input). Keyed on overlap > 0, so iOS's hide
	 *  `willChangeFrame` restores the home-indicator inset at overlap 0 rather
	 *  than re-animating at `didHide` (review R1-n1). */
	const jsKeyboardLift = keyboardShown
		? sheetKeyboardLift({
				overlap: overlapSV.value,
				columnHeight,
				windowHeight,
			})
		: 0;
	const jsKeyboardRoom = keyboardShown
		? sheetKeyboardRoom({
				capHeight,
				lift: jsKeyboardLift,
				safeTop: insets.top,
			})
		: null;
	const restingBodyHeight =
		jsKeyboardRoom === null
			? nonKeyboardRestingBodyHeight
			: Math.max(0, jsKeyboardRoom - chrome);
	const jsMaxContentHeight =
		jsKeyboardRoom === null
			? detentContentHeight
			: Math.min(
					detentContentHeight ?? Number.POSITIVE_INFINITY,
					Math.max(0, jsKeyboardRoom - chrome),
				);
	const restingHeightRef = useRef(restingBodyHeight);
	restingHeightRef.current = restingBodyHeight;
	const settleToResting = useCallback(() => {
		resizeBody.value = reduceMotion
			? withTiming(restingHeightRef.current, { duration: 120 })
			: withSpring(restingHeightRef.current, { damping: 28, stiffness: 300 });
	}, [reduceMotion, resizeBody]);

	/* Opening size follows content measurement until a reader chooses (spec 3.1). */
	useEffect(() => {
		if (!resizable || contentHeight <= 0) return;
		if (recallResizeSize(resizeKey) !== null) return;
		const opening = openingResizeSize({
			contentHeight,
			medium: resizeSizes.medium,
		});
		if (opening === resizeSizeRef.current) return;
		resizeSizeRef.current = opening;
		setResizeSize(opening);
	}, [resizable, contentHeight, resizeKey, resizeSizes.medium]);

	/* NON-KEYBOARD resize sync ONLY. Keyboard frames never run `withTiming` or
	 *  `withSpring` here: the UI-thread handlers and store fallback write
	 *  `resizeBody.value` directly in lockstep with `overlapSV`. This effect only
	 *  settles Medium/Large size picks, content hugs and geometry changes while
	 *  the keyboard is down. */
	useEffect(() => {
		if (!resizable) return;
		resizeMin.value = resizeSizes.medium;
		resizeMax.value = resizeSizes.large;
		if (resizeDragging.value || closingSV.value) return;
		if (overlapSV.value > 0) {
			resizeBody.value = resizableTarget(overlapSV.value);
			return;
		}
		const springingTo = snappedTarget.current;
		snappedTarget.current = null;
		if (
			springingTo !== null &&
			Math.abs(springingTo - nonKeyboardRestingBodyHeight) < 0.5
		)
			return;
		if (Math.abs(resizeBody.value - nonKeyboardRestingBodyHeight) < 0.5) return;
		resizeBody.value = reduceMotion
			? withTiming(nonKeyboardRestingBodyHeight, { duration: 120 })
			: withSpring(nonKeyboardRestingBodyHeight, {
					damping: 28,
					stiffness: 300,
				});
	}, [
		resizable,
		nonKeyboardRestingBodyHeight,
		reduceMotion,
		resizeSizes.medium,
		resizeSizes.large,
		resizeBody,
		resizeMin,
		resizeMax,
		resizeDragging,
		closingSV,
		overlapSV,
		resizableTarget,
	]);

	/* UI-thread keyboard driver. `useGenericKeyboardHandler` (NOT
	 *  `useKeyboardHandler`) avoids `useResizeMode()` flipping Android
	 *  `SOFT_INPUT_ADJUST_RESIZE` globally on mount. `[]` deps: handlers close
	 *  over only shared values and module-stable functions. */
	useGenericKeyboardHandler(
		sheetKeyboardMotionHandlers({
			overlapSV,
			motionActiveSV,
			interactiveSV,
			keyboardUp,
			resizeBody,
			resizeDragging,
			resizableSV,
			closingSV,
			columnHeightSV,
			windowHeightSV,
			capHeightSV,
			safeTopSV,
			chromeSV,
			restingBodyHeightSV,
			/* Reanimated's `cancelAnimation` worklet itself, NEVER wrapped in a JS
			 * arrow: the keyboard handlers run on Reanimated's UI runtime, where a
			 * plain closure is a Remote Function and synchronously throws
			 * `[Worklets] Tried to synchronously call a Remote Function` on the
			 * first keyboard `onStart` (the iOS input-focus crash). */
			cancelAnimation,
			runOnJS,
			setKeyboardShown,
		}),
		[],
	);

	/* Store SEED + FALLBACK while open. Unsubscribed as soon as `visible` goes
	 *  false: zero keyboard store work during exit (lift is frozen by
	 *  `closingSV` and the surface withdraws via `drop`). Store fallback applies
	 *  only when library motion is not owning the frame (`frameAction`). */
	const prevStoreOverlap = useRef(keyboardFrameNow().overlap);
	useEffect(() => {
		if (!visible) return;
		let listening = true;
		const applyFrame = (frame: KeyboardFrame, seed: boolean) => {
			if (!listening) return;
			const nextOverlap =
				Number.isFinite(frame.overlap) && frame.overlap > 0 ? frame.overlap : 0;
			const nextShown = nextOverlap > 0;
			if (seed) {
				/* A seed describes a keyboard already up before this sheet opened
				 * (the composer's): never claim ownership on a seed. */
				prevStoreOverlap.current = nextOverlap;
				cancelAnimation(overlapSV);
				overlapSV.value = nextOverlap;
				keyboardUp.value = nextShown;
				setKeyboardShown(nextShown);
				if (resizableSV.value && !resizeDragging.value) {
					resizeBody.value = resizableTarget(nextOverlap);
				}
				return;
			}
			if (!nextShown) ownsKeyboard.current = false;
			else if (prevStoreOverlap.current <= 0) ownsKeyboard.current = true;
			prevStoreOverlap.current = nextOverlap;
			const action = frameAction(
				frame.visible,
				motionActiveSV.value,
				interactiveSV.value,
			);
			if (action === "hold") return; // library motion owns lift and shown flag
			if (action === "snap") {
				/* `didHide` (or store hidden): keyboard is off the screen — snap lift
				 * to 0 and free flags in case a motion never reported `onEnd`. At
				 * overlap 0 `keyboardShown` is already false, so nothing re-renders. */
				motionActiveSV.value = false;
				interactiveSV.value = false;
				cancelAnimation(overlapSV);
				overlapSV.value = 0;
				keyboardUp.value = false;
				setKeyboardShown(false);
				if (resizableSV.value && !resizeDragging.value) {
					resizeBody.value = resizableTarget(0);
				}
				return;
			}
			if (interactiveSV.value) {
				/* Interactive release reported by the store (no library `onEnd` on a
				 * drag that springs back): one timed settle from finger position,
				 * and `keyboardShown` flips when lift lands at 0 (never mid-tween). */
				interactiveSV.value = false;
				motionActiveSV.value = false;
				keyboardUp.value = nextShown;
				if (nextShown) {
					cancelAnimation(overlapSV);
					overlapSV.value = withTiming(nextOverlap, {
						duration: frame.duration,
					});
					setKeyboardShown(true);
					if (resizableSV.value && !resizeDragging.value) {
						resizeBody.value = resizableTarget(nextOverlap);
					}
				} else {
					overlapSV.value = withTiming(
						nextOverlap,
						{ duration: frame.duration },
						(finished) => {
							if (finished) runOnJS(setKeyboardShown)(false);
						},
					);
					if (resizableSV.value && !resizeDragging.value) {
						resizeBody.value = resizableTarget(0);
					}
				}
				return;
			}
			cancelAnimation(overlapSV);
			overlapSV.value = nextOverlap;
			keyboardUp.value = nextShown;
			setKeyboardShown(nextShown);
			if (resizableSV.value && !resizeDragging.value) {
				resizeBody.value = resizableTarget(nextOverlap);
			}
		};
		const unsubscribe = subscribeKeyboardFrame((frame) =>
			applyFrame(frame, false),
		);
		/* Read AFTER subscribing so a first subscriber gets the store's native
		 * metrics seed (`subscribeKeyboardFrame` seeds itself synchronously). */
		applyFrame(keyboardFrameNow(), true);
		return () => {
			listening = false;
			unsubscribe();
		};
	}, [
		visible,
		overlapSV,
		motionActiveSV,
		interactiveSV,
		resizableSV,
		resizeDragging,
		resizeBody,
		keyboardUp,
		setKeyboardShown,
		resizableTarget,
	]);
	const resizePan = Gesture.Pan()
		/* 8 pt of vertical travel starts it and 20 pt sideways cancels it, so a
		 *  chiefly-horizontal move never resizes the sheet (spec 3.2). */
		.minDistance(8)
		.failOffsetX([-20, 20])
		/* The latch is taken on BOTH begin and start: `onBegin` is the touch-down,
		 *  `onStart` the activation (after `minDistance`), and a platform that only
		 *  reports one of them would otherwise leave the latch at its initial
		 *  false and let the drag resize after the keyboard had gone. */
		.onBegin(() => {
			"worklet";
			resizeDragging.value = true;
			resizeDragStart.value = resizeBody.value;
			dragStartedWithKeyboard.value = keyboardUp.value;
		})
		.onStart(() => {
			"worklet";
			dragStartedWithKeyboard.value = keyboardUp.value;
		})
		.onUpdate((event) => {
			"worklet";
			if (
				dragMode({
					startedWithKeyboard: dragStartedWithKeyboard.value,
					keyboardUp: keyboardUp.value,
				}) === "dismiss"
			) {
				/* Downward only: an upward drag on a sheet that already fills its room
				 *  has nothing to grow into. Once per drag, so a long pull does not
				 *  re-dismiss repeatedly. */
				if (event.translationY > 8 && !keyboardDismissedByDrag.value) {
					keyboardDismissedByDrag.value = true;
					runOnJS(dismissKeyboard)();
				}
				return;
			}
			resizeBody.value = resistResizeDrag({
				height: resizeDragStart.value - event.translationY,
				min: resizeMin.value,
				max: resizeMax.value,
			});
		})
		.onEnd((event) => {
			"worklet";
			resizeDragging.value = false;
			keyboardDismissedByDrag.value = false;
			if (
				dragMode({
					startedWithKeyboard: dragStartedWithKeyboard.value,
					keyboardUp: keyboardUp.value,
				}) === "dismiss"
			) {
				/* A keyboard-dismissing drag never picks a size: put the body back on
				 *  the resting height, whatever the finger left it at. On the JS side,
				 *  because the resting height may have changed while the keyboard was
				 *  going (the sync effect skipped it mid-drag). */
				runOnJS(settleToResting)();
				return;
			}
			const settled = settleResize({
				height: resizeBody.value,
				velocityY: event.velocityY,
				min: resizeMin.value,
				max: resizeMax.value,
			});
			/* A release past an end still lands ON that end, never past it: past
			 *  Medium the sheet springs BACK, it does not close (spec 3.2, Ben's
			 *  answer to a-5712: "resist, stay open"). */
			const target = settled === "large" ? resizeMax.value : resizeMin.value;
			resizeBody.value = reduceMotion
				? withTiming(target, { duration: 120 })
				: withSpring(target, {
						damping: 28,
						stiffness: 300,
						velocity: -event.velocityY,
					});
			runOnJS(remember)(settled, target);
		})
		.onFinalize(() => {
			"worklet";
			resizeDragging.value = false;
			keyboardDismissedByDrag.value = false;
		});
	const resizeBodyStyle = useAnimatedStyle(() => ({
		height: resizeBody.value,
	}));
	/* Spacer lift and non-resizable body cap run as Reanimated styles on the UI
	 *  thread off `overlapSV`: every keyboard frame moves them in lockstep with
	 *  NO React render, NO `LayoutAnimation`, and NO JS `setKeyboard` per frame.
	 *  Render-scope geometry (`columnHeight`, `capHeight`, `chrome`, …) is captured
	 *  fresh by `useAnimatedStyle` on each render. */
	const spacerStyle = useAnimatedStyle(() => ({
		height: sheetKeyboardLift({
			overlap: overlapSV.value,
			columnHeight: columnHeightSV.value,
			windowHeight: windowHeightSV.value,
		}),
	}));
	const nonResizeBodyStyle = useAnimatedStyle((): ViewStyle => {
		const overlap = overlapSV.value;
		let maxHeight: number | undefined;
		if (overlap > 0) {
			const lift = sheetKeyboardLift({
				overlap,
				columnHeight,
				windowHeight,
			});
			const room = sheetKeyboardRoom({
				capHeight,
				lift,
				safeTop: insets.top,
			});
			maxHeight = Math.min(
				detentContentHeight ?? Number.POSITIVE_INFINITY,
				Math.max(0, room - chrome),
			);
		} else {
			maxHeight = detentContentHeight;
		}
		const cap =
			maxHeight === undefined
				? null
				: pinned !== undefined
					? { maxHeight, minHeight: maxHeight }
					: { maxHeight };
		if (scroll) return cap ?? {};
		return { ...cap, flexShrink: 1 };
	});
	/* The home indicator is behind the keyboard while it is up, so its inset is
	 *  not spent under the last row (the composer's #219 rule, `composerOuterGap`).
	 *  Keyed on coarse overlap > 0, NOT `frame.visible` (R1-n1 / design D3): iOS's
	 *  hide `willChangeFrame` has overlap 0 before `didHide`, and `keyboardShown`
	 *  is already false there so `didHide` never fires a second state update. */
	const bottomInset = keyboardShown ? 0 : insets.bottom;
	/* What the body content must clear at the bottom: 24 pt plus the safe-area
	 *  inset, or 16 pt under a pinned footer. The scrolling body spends it on its
	 *  `contentContainerStyle`; a list-owned body reads it from the sheet body
	 *  context and puts it in its own content container (a padding on the plain
	 *  list-mode View would be a fixed blank band under the list). */
	const contentBottomPadding = footer === undefined ? 24 + bottomInset : 16;
	/* The body's scroll facts collapse to ONE boolean ("there is more below"):
	 * the raw numbers live in a ref because a state update per scroll tick would
	 * re-render the sheet's whole subtree to move a gradient; `syncBodyCue` is
	 * the only writer of the state, and it is called only from the ScrollView's
	 * own handlers. */
	const scrollFacts = useRef({ contentH: 0, viewportH: 0, y: 0 });
	/* Bring a focused field into view (see `@/ui/sheet-scroll` for the two
	 *  anchors and the arithmetic). Both nodes are measured with `measureLayout`
	 *  AGAINST THE SCROLL VIEW, so the numbers are content positions — the space
	 *  `scrollTo` takes — and no window frame or offset is involved. */
	const bodyRef = useRef<ScrollView>(null);
	/* Whether the current `pinned` region has been laid out once. Its FIRST
	 *  layout over a scrolled body shrinks the body, which moves the body's top
	 *  and every row under the reader's finger; the body then scrolls by the
	 *  measured shrink and the rows stay put (design round 4, D1; round 5, D4;
	 *  `pinnedRevealScroll`). A later re-measure (rotation, text size) is not an
	 *  appearance, and a region that goes away arms the next one — its stale
	 *  height too, so the next appearance is a CHANGE the check below sees. */
	const pinnedLaidOut = useRef(false);
	/* A region's appearance over a scrolled body, until the body's own `onLayout`
	 *  reports the height it shrank to: the body's height and offset then, and
	 *  the offset already asked for before paint (`to`, the layout effect below). */
	const pendingReveal = useRef<{
		viewportBefore: number;
		from: number;
		to: number | null;
	} | null>(null);
	/* Scroll to where the rows were, for a body that is now `viewportAfter` tall.
	 *  Asked again only when the offset differs, so a second ask for the same
	 *  shrink is a no-op rather than a second jump. */
	const applyReveal = useCallback(
		(
			reveal: { viewportBefore: number; from: number },
			viewportAfter: number,
		) => {
			const y = pinnedRevealScroll({
				y: reveal.from,
				viewportBefore: reveal.viewportBefore,
				viewportAfter,
				content: scrollFacts.current.contentH,
			});
			if (y === null || Math.abs(y - scrollFacts.current.y) < 1) return y;
			bodyRef.current?.scrollTo({ y, animated: false });
			/* The scroll's own event follows; the cue reads the offset the reader
			 *  now sees. */
			scrollFacts.current.y = y;
			return y;
		},
		[],
	);
	const pinnedPresent = pinned !== undefined;
	useEffect(() => {
		if (pinnedPresent) return;
		pinnedLaidOut.current = false;
		pendingReveal.current = null;
		setPinnedHeight(0);
	}, [pinnedPresent]);
	/* Under a pinned region the body is HELD at the cap (min = max, below), so
	 *  its new height is known once the region's height is. When the hold equals
	 *  the height it measured before — the body was at its floor and the sheet
	 *  grew by the whole region — no re-layout is coming, the rows did not move,
	 *  and a later resize (the keyboard) is not this appearance's to correct. */
	const heldBodyHeight =
		pinned === undefined || resizable ? undefined : jsMaxContentHeight;
	/* BEFORE PAINT (design round 6, D5): the commit that shrinks the body is the
	 *  one that knows its new height, so the offset is asked for here, not from
	 *  the body's `onLayout` — that arrives a frame later on the web (a
	 *  `ResizeObserver`), and the rows painted dropped by the shrink for it. The
	 *  body's `onLayout` still checks the measured height (below): a held height
	 *  the layout did not honour, or a native scroll clamped to the old end
	 *  because it ran before the new frame was mounted, is asked again there. */
	useLayoutEffect(() => {
		const reveal = pendingReveal.current;
		if (
			reveal === null ||
			reveal.to !== null ||
			pinnedHeight === 0 ||
			heldBodyHeight === undefined
		)
			return;
		if (Math.abs(heldBodyHeight - reveal.viewportBefore) < 1) {
			pendingReveal.current = null;
			return;
		}
		const to = applyReveal(reveal, heldBodyHeight);
		if (to === null) pendingReveal.current = null;
		else reveal.to = to;
	}, [pinnedHeight, heldBodyHeight, applyReveal]);
	/* The last field asked to be revealed, so the reveal can be repeated once the
	 *  keyboard has finished moving the sheet (see the effect below). */
	const lastReveal = useRef<{ block: View | null; field: View | null } | null>(
		null,
	);
	const revealField = useCallback(
		(target: { block: View | null; field: View | null }) => {
			const field = target.field;
			if (!resizable || field === null) return;
			lastReveal.current = target;
			const scroll = bodyRef.current;
			if (scroll === null) return;
			/* `measureLayout` against the scroll view, not `measureInWindow`: the
			 *  coordinates it yields are the CONTENT's, which is the space
			 *  `scrollTo` takes, so no window frame and no offset bookkeeping are
			 *  involved. (The window route was measured not to move the body at
			 *  all — see the evidence note in the PR.) */
			const measure = (
				node: View | null,
				then: (y: number, h: number) => void,
			) => {
				if (node === null) return;
				node.measureLayout(
					scroll as unknown as number,
					(_x, y, _w, h) => then(y, h),
					() => undefined,
				);
			};
			measure(field, (fieldY, fieldH) => {
				const viewportHeight = scrollFacts.current.viewportH;
				measure(target.block, (blockY, blockH) => {
					scroll.scrollTo({
						y: focusScrollTarget({
							viewportHeight,
							blockTop: blockY,
							blockHeight: blockH,
							fieldTop: fieldY,
							fieldHeight: fieldH,
						}),
						animated: !reduceMotion,
					});
				});
			});
		},
		[resizable, reduceMotion],
	);
	const scrollToBlock = useCallback(
		(block: View | null) => {
			const scroll = bodyRef.current;
			if (block === null || scroll === null) return;
			/* Measured against the scroll view, like `revealField`: a content
			 *  position is the space `scrollTo` takes. */
			block.measureLayout(
				scroll as unknown as number,
				(_x, y) =>
					scroll.scrollTo({
						y: Math.max(0, y - FOCUS_HEADER_GAP),
						animated: !reduceMotion,
					}),
				() => undefined,
			);
		},
		[reduceMotion],
	);
	const scrollListeners = useRef(new Set<(y: number) => void>());
	const subscribeScroll = useCallback((listener: (y: number) => void) => {
		scrollListeners.current.add(listener);
		listener(scrollFacts.current.y);
		return () => {
			scrollListeners.current.delete(listener);
		};
	}, []);
	const blockTop = useCallback(
		(block: View | null, then: (y: number) => void) => {
			const scroll = bodyRef.current;
			if (block === null || scroll === null) return;
			block.measureLayout(
				scroll as unknown as number,
				(_x, y) => then(y),
				() => undefined,
			);
		},
		[],
	);
	/* `syncBodyCue` is defined below with the cue state; the ref lets a
	 *  list-owned body's scroll report call the latest closure without rebuilding
	 *  the context value on every render. */
	const syncBodyCueRef = useRef<() => void>(() => {});
	const reportBodyScroll = useCallback(
		(facts: { y?: number; viewport?: number; content?: number }) => {
			if (facts.y !== undefined) {
				scrollFacts.current.y = facts.y;
				for (const listener of scrollListeners.current) listener(facts.y);
			}
			if (facts.viewport !== undefined)
				scrollFacts.current.viewportH = facts.viewport;
			if (facts.content !== undefined)
				scrollFacts.current.contentH = facts.content;
			syncBodyCueRef.current();
		},
		[],
	);
	const bodyScroll = useMemo(
		() => ({
			revealField,
			scrollToBlock,
			subscribeScroll,
			blockTop,
			reportBodyScroll,
			contentBottomPadding,
		}),
		[
			revealField,
			scrollToBlock,
			subscribeScroll,
			blockTop,
			reportBodyScroll,
			contentBottomPadding,
		],
	);
	/* A KEYBOARD THAT GOES AWAY CANCELS THE PENDING RE-REVEAL: the second pass
	 *  exists for the keyboard's own move, and a field the reader has left must
	 *  not drag the body under their next scroll when the keyboard is later put
	 *  away or the size is changed (review r1 F4). Declared BEFORE the settle
	 *  effect, so a dismissal's effect pass clears the target first. */
	useEffect(() => {
		if (!keyboardShown) lastReveal.current = null;
	}, [keyboardShown]);
	/* THE KEYBOARD MOVES THE TARGET AFTER FOCUS. `onFocus` fires while the sheet is
	 * still where it was with the keyboard down, and the keyboard then lifts the
	 * surface and SHRINKS the body over ~300 ms — so a reveal computed on the focus
	 * event lands the field where the body used to be, and the field the reader is
	 * typing into stays under the pinned footer (measured in the evidence run: the
	 * body did not move at all). Re-run the same reveal once that move has settled,
	 * and only once: a later manual scroll must not be undone.
	 */
	// biome-ignore lint/correctness/useExhaustiveDependencies: `restingBodyHeight` is the TRIGGER (the sheet has finished moving), not a value this reads — the same shape as the opening effect's `population`.
	useEffect(() => {
		if (!resizable) return;
		const target = lastReveal.current;
		if (target === null) return;
		const timer = setTimeout(() => {
			revealField(target);
			lastReveal.current = null;
		}, KEYBOARD_SETTLE_MS);
		return () => clearTimeout(timer);
	}, [resizable, restingBodyHeight, revealField]);
	const [bodyCue, setBodyCue] = useState(false);
	/* "Something has scrolled up under the pinned region" — the mirror of
	 *  `bodyCue`, drawn only under a `pinned` slot (design D1). */
	const [topCue, setTopCue] = useState(false);
	const syncBodyCue = () => {
		const { contentH, viewportH, y } = scrollFacts.current;
		setBodyCue(
			viewportH > 0 && contentH > viewportH + 1 && y + viewportH < contentH - 2,
		);
		setTopCue(y > 1);
	};
	syncBodyCueRef.current = syncBodyCue;
	const fadeId = useRef("");
	if (fadeId.current === "") {
		sheetFadeSeq += 1;
		fadeId.current = `sheet-body-fade-${sheetFadeSeq}`;
	}
	const topFadeId = `${fadeId.current}-top`;
	const ground = useTokenColor("elevated");
	/* A modal that mounts while another is up stands down rather than painting a
	 *  second full-viewport surface over it — the rule and its reasoning are in
	 *  `@/ui/modal-stack`, and the registration (`useModalStackEntry` above)
	 *  lives here because this is where the `Modal` is rendered. */
	/* `exiting` holds the Modal continuously through one exit animation. It is
	 *  never true while another modal is up (`shouldAnimateExit`), and is already
	 *  decided in the close render so `shown` never blips false mid-close. */
	const shown = (visible || exiting) && !covered;
	/* The Modal unmounts the body while hidden, so the next visit starts at
	 *  offset 0 — and a fresh ScrollView reports its size, never a scroll. Facts
	 *  kept from the last visit would reach the cut-edge cue (and the bottom
	 *  fade) with that visit's offset: the run-settings sheet pinned its search
	 *  at open and the reveal scrolled to the old models (#335, review R6-1). */
	useEffect(() => {
		if (shown) return;
		scrollFacts.current = { contentH: 0, viewportH: 0, y: 0 };
		pendingReveal.current = null;
	}, [shown]);
	/* The LEDGER stays keyed on the caller's close, not on `shown`: a dismissal
	 *  is owed from the commit that closes the sheet — the exit animation only
	 *  moves the `onDismiss` that settles it later. Keyed on `shown`, the debt
	 *  would not exist while the sheet animates out, and a screen waiting on it
	 *  (Settings' refusal reveal, Q9) would move the reader mid-exit;
	 *  `modal-dismissal-ledger.test.ts` fails on exactly that. */
	const dismissed = useModalDismissal(
		visible && !covered,
		Platform.OS === "web",
	);

	/**
	 * Keep the pointer-only scrim from holding focus, on every web sheet.
	 *
	 * The scrim is `tabIndex={-1}` on the web, so nothing TABS to it — but focus can
	 * still be PLACED on it, and two paths do. react-native-web's modal trap focuses
	 * the first node that accepts focus whenever Tab wraps past the last control
	 * (and when the sheet opens), and that is this scrim: an unmarked stop named
	 * "Close" that Enter would act on (review round 1: R1 / D1 / Q1). And opening a
	 * title-focusing sheet from the drawer's workspace row closes the drawer in the
	 * same press: the pane's focused node unmounts and the trap re-enters at the
	 * scrim, so a reader heard "Close" instead of the title they just opened (QA
	 * round 2, Q7). The guard (`guardScrimFocus`) moves focus off the scrim — to
	 * the title when the sheet focuses its title, otherwise to its Close when the
	 * last input was a KEY (`scrimFocusRedirect`, `keyboardInput`). Inside a trap
	 * walk the trap then continues to the panel's first control (the title, or
	 * Close), which is where a wrap lands. A sheet opened by touch, mouse or with
	 * no input keeps its quiet open-time focus on the scrim; from there Shift+Tab
	 * goes to the first control, and Enter dismisses (review round 2, Q7).
	 *
	 * WHY A LISTENER ON THE SCRIM AND NOT A RE-FOCUS. The guard fires only when the
	 * SCRIM ITSELF is focused, so a control that is still on screen — the persistent
	 * pane header in split layout, which is `returnFocusTestID`'s `activeElement ===
	 * body` guard for the same reason — is never robbed of focus by a blanket
	 * refocus. The listener is web-only: native has no `<div>` and no focus trap.
	 *
	 * The title's ring is hidden only for the focus the sheet places on it while
	 * opening (`titleRingQuiet`): once it has been blurred, a wrap that forwards
	 * focus back to it shows the ring like any other stop.
	 */
	const [titleBlurred, setTitleBlurred] = useState(false);
	useEffect(() => {
		if (shown) setTitleBlurred(false);
	}, [shown]);
	useEffect(() => {
		if (!shown || Platform.OS !== "web") return;
		const scrim = scrimRef.current as unknown as HTMLElement | null;
		const title = titleRef.current as unknown as HTMLElement | null;
		const header = headerRef.current as unknown as HTMLElement | null;
		if (!scrim) return;
		const onTitleBlur = () => setTitleBlurred(true);
		title?.addEventListener("blur", onTitleBlur);
		const unguard = guardScrimFocus(scrim, () => {
			const to = scrimFocusRedirect(focusTitle, keyboardInput());
			if (to === "title") return title;
			if (to === "close")
				return header?.querySelector<HTMLElement>(
					`[data-testid="${CONTROL.sheetClose}"]`,
				);
			return null;
		});
		return () => {
			unguard();
			title?.removeEventListener("blur", onTitleBlur);
		};
	}, [shown, focusTitle]);

	/* Both scroll bodies run on Reanimated `ScrollView` so non-resizable caps also
	 *  follow `overlapSV` on the UI thread; `reanimatedModuleMock` maps it to RN's
	 *  `ScrollView` in Node, keeping tree shape and testIDs unchanged. */
	const Body = Animated2.ScrollView;
	const grabColour = useTokenColor("ink-muted");
	const ModalRoot = resizable ? GestureHandlerRootView : View;
	/* GestureDetector is a wrapper, so a non-resizable sheet renders the row alone.
	 *  A resizable one mounts one extra `GestureHandlerRootView` inside the Modal
	 *  (`ModalRoot`) and all sheets get one extra flex `View` around the column
	 *  (`DirectionView`) — layout-neutral, but not literally the same tree. */
	const headerRow = (
		<View
			ref={headerRef}
			className="flex-row items-center gap-2 px-4 py-3"
			onLayout={(event) => setHeaderHeight(event.nativeEvent.layout.height)}
		>
			<Heading
				ref={titleRef}
				tabIndex={focusTitle ? -1 : undefined}
				level={2}
				/* The title is focused by CODE on open (never a Tab stop),
				 *  so the browser's default ring around it marked no key the
				 *  reader pressed. Only that first focus is quiet: a Tab wrap
				 *  forwarded back here shows the ring (`@/ui/programmatic-focus`). */
				className={cx(
					"flex-1 text-title text-ink",
					focusTitle && titleRingQuiet(titleBlurred)
						? PROGRAMMATIC_FOCUS_CLASS
						: undefined,
				)}
				/* ONE LINE, the app's truncation idiom (36 call sites, the rows
				 * themselves included): at 200 % on a 320 pt phone the WRAPPED
				 * title was the sheet's single biggest chrome block — 81 pt of a
				 * 525 pt surface (design D63-1) — and a single-line title that
				 * ellipsizes keeps its full accessible name. */
				numberOfLines={titleLines}
				composedDir={titleDir}
			>
				{title}
			</Heading>
			{resizable ? (
				/* The grab bar is the size control (36×5 pt pill, 6 pt from the top).
				 *  Its visible mark rides the row's own padding so the header's
				 *  MEASURED height — the chrome the cap spends — does not move. It
				 *  sits AFTER the title in the tree because RN routes a touch to the
				 *  topmost sibling: drawn first, the title took every tap in the band
				 *  and the control never fired (measured in the evidence run: the tap
				 *  "succeeded" at Medium and nothing moved).
				 *
				 *  TWO NODES, because the centring needs one. The header is a ROW, and
				 *  in Yoga an absolute child with auto insets is placed on the MAIN
				 *  axis by the PARENT's `justifyContent`, not by its own `alignSelf`:
				 *  the single-node version put a 120 pt target at the row's start edge,
				 *  over the title, so a tap on the title's first letters flipped the
				 *  size (design r2 D9 -> r3 D10, measured in Yoga at 390 pt: frame
				 *  left 16, centre 76, screen centre 195). The OUTER view spans the
				 *  header and centres its children; the Pressable inside is the real
				 *  44 × 120 target. `box-none` keeps the band's own space transparent to
				 *  touches and to the accessibility tree, so the title stays tappable
				 *  and readable outside the pill.
				 *
				 *  THE PRESSABLE IS A REAL 44 pt-TALL FRAME containing the pill, not a
				 *  5 pt pill grown by `hitSlop`: hit slop does not grow the frame
				 *  VoiceOver reads, so the adjustable control was announced 5 pt tall
				 *  (design r1 D3 / review N2). The close button is a later sibling and
				 *  stays on top of the band's trailing end. `start`/`end` rather than
				 *  `left`/`right`: the band mirrors with the page, and the physical-edge
				 *  guard keeps its two documented uses. A tap toggles Medium/Large
				 *  without a drag; the whole header row stays the drag zone; and a
				 *  reader who cannot drag adjusts the same size from the VoiceOver /
				 *  TalkBack action list (spec 3.6). */
				<View
					pointerEvents="box-none"
					style={{
						position: "absolute",
						top: 0,
						start: 0,
						end: 0,
						height: 44,
						alignItems: "center",
					}}
				>
					<Pressable
						accessibilityRole={ROLE.adjustable}
						accessibilityLabel={t("mobile.common.resize_panel")}
						accessibilityValue={{
							text:
								resizeSize === "large"
									? t("mobile.common.size.large")
									: t("mobile.common.size.medium"),
						}}
						/* Only the action that can happen at THIS size is offered: an
						 *  "adjust up" already at Large is a control that does nothing
						 *  (review r1 N1). */
						accessibilityActions={
							resizeSize === "large"
								? [
										{
											name: "decrement",
											label: t("mobile.common.size.shorter"),
										},
									]
								: [{ name: "increment", label: t("mobile.common.size.taller") }]
						}
						onAccessibilityAction={(event) => {
							/* The same rule as the tap below: while the keyboard pins the
							 *  body, this control does not write a size the reader cannot
							 *  see change — it puts the keyboard away instead (UX r2 U9). */
							if (keyboardShown) {
								Keyboard.dismiss();
								return;
							}
							const action = event.nativeEvent.actionName;
							if (action === "increment") remember("large");
							if (action === "decrement") remember("medium");
						}}
						onPress={() => {
							/* With the keyboard up the bar is not a size control: a tap there
							 *  puts the keyboard away and writes nothing, so the size the
							 *  reader chose with the keyboard down is not overwritten by a
							 *  stray tap while they were typing (UX r1 U5). */
							if (keyboardShown) {
								Keyboard.dismiss();
								return;
							}
							remember(resizeSizeRef.current === "large" ? "medium" : "large");
						}}
						testID={CONTROL.sheetGrabBar}
						style={{
							/* 44 × 120, centred by the wrapper above (design r3 D10): the target
							 *  is real without making the title a size toggle. 120 pt keeps it
							 *  ~80 pt clear of Close at 320 pt. */
							width: 120,
							height: 44,
							alignItems: "center",
							paddingTop: 6,
						}}
					>
						<View
							style={{
								width: 36,
								height: 5,
								borderRadius: 3,
								backgroundColor: grabColour,
								opacity: 0.6,
							}}
						/>
					</Pressable>
				</View>
			) : null}
			<IconButton
				accessibilityLabel={t("mobile.common.close")}
				testID={CONTROL.sheetClose}
				onPress={onClose}
				disabled={closeDisabled}
				icon={({ color, size }) => <X color={color} size={size} />}
			/>
		</View>
	);

	/* The body's inner content, shared by the scrolling body and the plain capped
	 *  View used when a virtualised list owns the scrolling (`scroll={false}`). */
	const bodyChildren = (
		<SheetBodyScrollContext.Provider value={bodyScroll}>
			{dismissKeyboardOnBodyTap ? (
				<Pressable
					accessible={false}
					importantForAccessibility="no"
					onPress={() => Keyboard.dismiss()}
					style={{ minHeight: "100%" }}
				>
					{children}
				</Pressable>
			) : (
				children
			)}
		</SheetBodyScrollContext.Provider>
	);

	return (
		/* The scope publishes this sheet as the HOST of anything a modal is raised
		 *  inside it — the conversations pane's menu is the app's nested case. */
		<ModalScopeContext.Provider value={scope}>
			<Modal
				visible={shown}
				transparent
				animationType="none"
				onRequestClose={onClose}
				onShow={() => {
					/* Only for an open the caller asked for (QA round 1, Q1): `useModalExit`
					 *  keeps `Modal` `visible` single-edged on close, and `visible` guards
					 *  even a native re-report while closing. */
					if (visible) onShown?.();
					if (!focusTitle || !titleRef.current) return;
					if (Platform.OS === "web")
						(titleRef.current as unknown as HTMLElement).focus({
							preventScroll: true,
						});
					else {
						const handle = findNodeHandle(titleRef.current);
						if (handle !== null)
							AccessibilityInfo.setAccessibilityFocus(handle);
					}
				}}
				onDismiss={
					Platform.OS === "web"
						? () => {
								/* ONLY ONCE THE SURFACE IS GONE. `useModalExit` is now single-edge,
								 *  so RNW's `Modal` is never handed `visible=false` before the exit
								 *  ends and its `onDismiss` arrives only at the real unmount. The
								 *  `if (shown) return` guard stays belt-and-suspenders (a dismissal
								 *  reported while still shown must settle no focus return, ledger
								 *  or caller callback). Pinned by `sheet-dismiss-timing.test.tsx`
								 *  and `sheet-dismissal.test.ts`. */
								if (shown) return;
								// Settle the fallback before publishing the ledger transition; Settings'
								// refusal reveal must run after ALL focus-return work (#122).
								if (
									!visible &&
									returnFocusTestID &&
									(document.activeElement === document.body ||
										document.activeElement === null)
								) {
									/* Presence in the DOM is not focusability: an earlier
									 *  screen stays mounted but hidden under the stack, and
									 *  an exiting modal is kept mounted inert, so the same
									 *  testID can match a node `focus()` silently refuses.
									 *  Every match of every candidate is tried, and only a
									 *  node that BECAME `activeElement` ends the search. */
									candidates: for (const id of [returnFocusTestID].flat()) {
										for (const target of document.querySelectorAll<HTMLElement>(
											`[data-testid="${id}"]`,
										)) {
											target.focus({ preventScroll: true });
											if (document.activeElement === target) break candidates;
										}
									}
								}
								dismissed();
								onDismiss?.();
							}
						: onDismiss
				}
				// The covered application is inert while the sheet is up: `aria-modal`
				// alone does not remove it from keyboard or screen-reader navigation.
				accessibilityViewIsModal
				testID={testID}
			>
				{/* The scaled type-scale variables are RE-PUBLISHED inside the modal:
				 *  a React Native `Modal` renders through its own root — on the web,
				 *  react-native-web portals it to a fresh node under `document.body` —
				 *  which sits outside the element `TextScaleProvider` writes the scaled
				 *  variables onto, so the sheet's own type kept the 100 % sizes while
				 *  everything around it scaled (measured: the sheet title stayed 20 px
				 *  at a 200 % setting — design D2). This is the provider's own mechanism
				 *  applied one level down; on native it merely re-provides the same
				 *  context. */}
				<ScopedVariables variables={variables}>
					{/* The gesture root has to be INSIDE the modal (see the resize block
					 *  above); `View` for every sheet that did not opt in, so nothing else
					 *  changes at all. */}
					<ModalRoot style={{ flex: 1 }}>
						{/* Same rule as `Dialog`: the modal root is a separate root, so the
						 *  direction is re-applied here or a sheet opened in an Urdu session keeps
						 *  its leading/trailing chrome on the English edges. */}
						<DirectionView
							className="flex-1 justify-end"
							/* Inert from the close on: the exit keeps this mounted, and a
							 *  second tap must not land on a sheet that is leaving (R2). */
							pointerEvents={exitPointerEvents(visible)}
							onLayout={(event) => {
								const height = event.nativeEvent.layout.height;
								columnHeightSV.value = height;
								setColumnHeight(height);
							}}
						>
							{/*
							 * THE SCRIM IS DRAWN ONLY WHEN THIS SHEET IS THE ONE DIM. Hosted
							 * by a surface that already dims the screen (the conversations
							 * drawer), this stays exactly what it also always was — the
							 * topmost PRESS LAYER, so a tap outside still closes the sheet —
							 * and paints no dim of its own (design round 5, D7/D8/D9: the
							 * hand-over between two dimmers flashed the strip undimmed for
							 * 40-89 ms on close, dipped to 0.570 on open and pulsed to 0.91).
							 * `opacity` stays 1 rather than animating: there is no dim here
							 * to fade, and a faded press layer would swallow presses while
							 * invisible.
							 *
							 * What keeps the audit's overlap rule quiet is NOT this layer's
							 * transparency — round 6 claimed that and CI disproved it (six
							 * `U-08` FAILs on `S15/menu-open`). `isGhost` is
							 * `clippedAway || (ariaHidden && !ownInk)`, so an interactive,
							 * non-aria-hidden box stays in the pair set however transparent it
							 * is; the host's layer leaves it instead, by stopping being a
							 * control while this modal owns the dismiss.
							 */}
							<Animated.View
								style={{ opacity: drawsDim ? scrimFade : 1 }}
								className="absolute inset-0"
							>
								<Pressable
									ref={scrimRef}
									className={cx("flex-1", PROGRAMMATIC_FOCUS_CLASS)}
									style={{
										backgroundColor: drawsDim ? scrimColour : "transparent",
									}}
									accessibilityRole={ROLE.button}
									accessibilityLabel={t("mobile.common.close")}
									// The labelled close button remains available; a picker's scrim is
									// pointer-only so initial focus never starts on a duplicate Close.
									// On the WEB every sheet's scrim is pointer-only for the keyboard:
									// react-native-web's focus trap lands on this first focusable
									// node, and its browser ring outlined the whole viewport over the
									// row menu (`@/ui/programmatic-focus`). Close and Escape are the
									// keyboard routes; native keeps its tab stop.
									accessible={!focusTitle}
									accessibilityElementsHidden={focusTitle}
									importantForAccessibility={
										focusTitle ? "no-hide-descendants" : "auto"
									}
									tabIndex={focusTitle || Platform.OS === "web" ? -1 : 0}
									testID={CONTROL.sheetScrim}
									/* First tap with the keyboard up puts the keyboard away and
									 *  leaves the sheet open; closing is then one press away.
									 *  Opt-in: where nothing is being typed, the first tap
									 *  keeps meaning "close". */
									onPress={
										dismissKeyboardOnScrimTap && keyboardShown
											? () => Keyboard.dismiss()
											: onClose
									}
									/* A SCREEN READER'S ACTIVATION ALWAYS CLOSES. The visual first
									 *  tap's "keyboard away, stay open" is a refinement for a
									 *  finger; VoiceOver already announces this element "Close", and
									 *  a control that says Close and only hides a keyboard is a lie
									 *  (review r1). `onAccessibilityTap` is the path a double-tap
									 *  takes, so the announcement and the result agree. */
									onAccessibilityTap={onClose}
								/>
							</Animated.View>

							<Animated.View
								/* THE SURFACE IS THE DIALOG. `accessibilityViewIsModal` on the
								 *  Modal keeps the app behind it out of the tree, but nothing
								 *  named the dialog itself: a reader entered a surface whose
								 *  heading was just the first text node. `role` (not
								 *  `accessibilityRole` — RN's AccessibilityRole has no dialog)
								 *  plus the title gives it the accessible name the title is
								 *  already showing. */
								role={ROLE.dialog}
								aria-label={title}
								className={SHEET_SURFACE_CLASS}
								style={{
									...shadow,
									/* THE SIDE BANDS, for the same reason the bottom one below is spent on
									 *  the scroll content: a bottom sheet is full-bleed, so the moment the notch
									 *  moves to an edge — landscape — its title AND its close control paint
									 *  inside the unsafe band. Measured at iphone-15-landscape (insets 59/59,
									 *  resolved by the capture rig): the title's left edge is x = 17, and the
									 *  close control's right edge reaches x = 828 of 844.
									 *
									 *  The padding rides on the SURFACE, which carries the fill, so the sheet
									 *  stays full-bleed behind the band and only its content is inset — the
									 *  shape `Screen` uses (it pads its root, not its children). It is NOT
									 *  `ConversationsDrawer`'s widen-and-pad: that spends the inset out of a
									 *  FIXED-width panel's outer geometry, and a full-viewport surface has no
									 *  outer geometry left to widen. */
									paddingLeft: insets.left,
									paddingRight: insets.right,
									transform: [
										{
											translateY: rise.interpolate({
												inputRange: [0, 1],
												outputRange: [40, 0],
											}),
										},
										{
											translateY: drop.interpolate({
												inputRange: [0, 1],
												outputRange: [0, windowHeight],
											}),
										},
									],
								}}
							>
								{resizable ? (
									<GestureDetector gesture={resizePan}>
										{headerRow}
									</GestureDetector>
								) : (
									headerRow
								)}
								{pinned === undefined ? null : (
									<View
										/* The hairline is the pinned region's edge (design D1): rows scroll
										 *  up UNDER it, and without a line a provider label cut mid-glyph
										 *  under the field read as a rendering fault — the footer's own
										 *  boundary, mirrored. */
										className="px-4 border-b border-hairline"
										testID={SURFACE.sheetPinned}
										onLayout={(event) => {
											const height = event.nativeEvent.layout.height;
											setPinnedHeight(height);
											if (pinnedLaidOut.current) return;
											pinnedLaidOut.current = true;
											const { y, viewportH } = scrollFacts.current;
											if (y > 0 && viewportH > 0)
												pendingReveal.current = {
													viewportBefore: viewportH,
													from: y,
													to: null,
												};
										}}
									>
										{pinned}
									</View>
								)}
								{scroll ? (
									<Body
										ref={bodyRef}
										testID={SURFACE.sheetBody}
										/* A row tapped while the keyboard is up is picked in ONE tap. The
										 *  default (`never`) spends the first tap dismissing the keyboard,
										 *  which in a search sheet reads as "the row didn't respond". A tap
										 *  on empty body space still dismisses it (`handled`). */
										keyboardShouldPersistTaps="handled"
										/* Opt-in (the ask panel's Other field): the platform's own
										 *  dismissal, so a swipe down on the body puts the keyboard away
										 *  — iOS follows the finger, Android waits for the drag to end. */
										keyboardDismissMode={keyboardDismissMode}
										/* A sheet with a `pinned` slot is a search over its body, so it HOLDS
										 *  its cap instead of hugging its content (design D2): the surface is
										 *  bottom-anchored (to the keyboard, while it is up), so a hugging body
										 *  moved the field the reader is typing in by every result a keystroke
										 *  removed — 59 → ≈272 pt for one query on a 430×932 phone. Sheets
										 *  without one keep hugging. The cap is held with the keyboard down
										 *  too: the `content` detent (`SHEET_DETENTS.content`, 0.6) still
										 *  yields a cap, so a narrowed query keeps the sheet at that height
										 *  after the keyboard is dismissed — the field stays put, and the
										 *  held height never exceeds the detent. */
										style={resizable ? resizeBodyStyle : nonResizeBodyStyle}
										contentContainerClassName="px-4"
										/* `pb-6` (24) plus the safe-area inset, computed rather than spelled
										 *  as a class so the indicator's height rides the DEVICE, and the model /
										 *  effort / slash sheets are corrected by the same line. With a pinned
										 *  footer the inset belongs to the FOOTER (it is the last thing drawn),
										 *  so the body keeps only the gutters — double-spending it would leave a
										 *  dead band between the last field and the action. */
										contentContainerStyle={{
											paddingBottom: contentBottomPadding,
										}}
										/* The three readings the cut-edge fade is earned from (its own
										 *  comment on `syncBodyCue`): the viewport, the content, and the scroll
										 *  position. A ref, not state — the state they collapse to is the one
										 *  boolean below. */
										onLayout={(event) => {
											const height = event.nativeEvent.layout.height;
											scrollFacts.current.viewportH = height;
											/* Only a CHANGED height settles the reveal. On Fabric a body
											 *  that only MOVED reports too (the region inserted above it
											 *  pushes it down at its old height), and consuming the
											 *  reveal there lost the shrink that follows (review R7-1). */
											const reveal = pendingReveal.current;
											if (
												reveal !== null &&
												Math.abs(height - reveal.viewportBefore) >= 1
											) {
												pendingReveal.current = null;
												applyReveal(reveal, height);
											}
											syncBodyCue();
										}}
										onContentSizeChange={(_width, height) => {
											scrollFacts.current.contentH = height;
											/* The opening size and the content hug are decided from
											 *  this measurement (the resize block above) — only a
											 *  RESIZABLE sheet consumes it, so a fixed sheet must not
											 *  re-render on every content height it reports. */
											if (resizable) setContentHeight(height);
											syncBodyCue();
										}}
										onScroll={(event) => {
											scrollFacts.current.y = event.nativeEvent.contentOffset.y;
											for (const listener of scrollListeners.current) {
												listener(scrollFacts.current.y);
											}
											syncBodyCue();
										}}
										scrollEventThrottle={16}
									>
										{/* The body's own space, as one press target UNDER the content:
										 *  an option card or a field handles its own press and wins, so
										 *  only a tap on copy or empty space reaches this and puts the
										 *  keyboard away (opt-in, see the prop).
										 *
										 *  INVISIBLE TO THE ACCESSIBILITY TREE. A Pressable is an
										 *  accessibility element by default and an accessible parent
										 *  GROUPS its children: as shipped, it announced the whole body as
										 *  one node and the ask sheet's Other field left the tree (QA r1
										 *  Q1 / review F3, reproduced with `maestro hierarchy`). The same
										 *  opt-out `selectable-message.tsx` uses for its rows. */}
										{bodyChildren}
									</Body>
								) : (
									<Animated2.View
										testID={SURFACE.sheetBody}
										className="px-4"
										/* `px-4` mirrors the scroll path's contentContainerClassName. The height
										 *  cap is the SAME one the scrolling body gets, held at `pinned` so a
										 *  narrowing result list does not move the pinned search field. No
										 *  paddingBottom here: a list-owned body puts the bottom gutter inside
										 *  its own content container (the scroll path's content padding), so the
										 *  last row can scroll clear instead of a fixed blank band sitting under
										 *  the list. */
										style={resizable ? resizeBodyStyle : nonResizeBodyStyle}
									>
										{bodyChildren}
									</Animated2.View>
								)}
								{footer === undefined ? null : (
									<View
										className={cx(
											"px-4 pt-3",
											/* The divider is the cut region's CLOSE, paired with the fade below:
											 * the fade fades the body's last partial row into the surface, and
											 * the hairline traces where content stops being scrollable — the
											 * pair is the boundary cue design D63-1 asked for. */
											"border-t border-hairline",
										)}
										onLayout={(event) =>
											setFooterHeight(event.nativeEvent.layout.height)
										}
										style={{ paddingBottom: 24 + bottomInset }}
									>
										{footer}
									</View>
								)}
								{pinned !== undefined &&
								pinnedHeight > 0 &&
								pinnedTopFade &&
								topCue ? (
									/* The footer fade's mirror under the pinned region (design D1):
									 *  solid at the hairline, transparent toward the content, shown only
									 *  while rows have scrolled up under it. The header's measured height
									 *  (its seed for the one frame before `onLayout`) places it. */
									<View
										pointerEvents="none"
										aria-hidden
										testID={SURFACE.sheetPinnedFade}
										style={{
											position: "absolute",
											left: insets.left,
											right: insets.right,
											top:
												(headerHeight > 0 ? headerHeight : CHROME_SEED_HEADER) +
												pinnedHeight,
											height: SHEET_BODY_FADE,
										}}
									>
										<Svg width="100%" height="100%">
											<Defs>
												<LinearGradient
													id={topFadeId}
													x1="0%"
													y1="0%"
													x2="0%"
													y2="100%"
												>
													<Stop
														key="far"
														offset="0"
														stopColor={ground}
														stopOpacity={1}
													/>
													<Stop
														key="near"
														offset="1"
														stopColor={ground}
														stopOpacity={0}
													/>
												</LinearGradient>
											</Defs>
											<Rect
												width="100%"
												height="100%"
												fill={`url(#${topFadeId})`}
											/>
										</Svg>
									</View>
								) : null}
								{footer !== undefined && footerHeight > 0 && bodyCue ? (
									/* The cut-edge cue (design D63-1): a band of the sheet's own ground
									 *  over the bottom of the scrolling body, transparent at the content
									 *  edge and solid at the footer edge, so a partially drawn row reads as
									 *  "more below" instead of as a rendering fault. Truthful by
									 *  construction: shown only while the body overflows and is not
									 *  scrolled to its end. */
									<View
										pointerEvents="none"
										aria-hidden
										testID={SURFACE.sheetBodyFade}
										style={{
											position: "absolute",
											left: insets.left,
											right: insets.right,
											bottom: footerHeight,
											height: SHEET_BODY_FADE,
										}}
									>
										<Svg width="100%" height="100%">
											<Defs>
												<LinearGradient
													id={fadeId.current}
													x1="0%"
													y1="0%"
													x2="0%"
													y2="100%"
												>
													<Stop
														key="near"
														offset="0"
														stopColor={ground}
														stopOpacity={0}
													/>
													<Stop
														key="far"
														offset="1"
														stopColor={ground}
														stopOpacity={1}
													/>
												</LinearGradient>
											</Defs>
											<Rect
												width="100%"
												height="100%"
												fill={`url(#${fadeId.current})`}
											/>
										</Svg>
									</View>
								) : null}
							</Animated.View>
							{/* The keyboard's footprint, under the bottom-anchored surface: the
							 *  column is `justify-end`, so this lifts the surface's bottom edge to
							 *  the keyboard's top on the UI thread. Mounted while coarse
							 *  `keyboardShown` is true; at overlap 0 the lift is already 0. */}
							{keyboardShown ? (
								<Animated2.View
									pointerEvents="none"
									testID={SURFACE.sheetKeyboardSpacer}
									style={spacerStyle}
								/>
							) : null}
						</DirectionView>
					</ModalRoot>
				</ScopedVariables>
			</Modal>
		</ModalScopeContext.Provider>
	);
};
