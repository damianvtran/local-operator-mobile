import {
	lazy,
	memo,
	type RefObject,
	Suspense,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import {
	AccessibilityInfo,
	Animated,
	AppState,
	Easing,
	Platform,
	StyleSheet,
	View,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import { useUiStore } from "@/state/ui-store";
import { chatBackgroundId } from "@/ui/a11y";
import { useReducedMotionReading, useTheme } from "@/ui/appearance";
import { modalStackDepth, subscribeToModalStack } from "@/ui/modal-stack";
import { Arcade } from "./arcade";
import { Contours, Hexagons } from "./brand";
import { readableOpacity, visibilityLimit } from "./contrast";
import { consumeScene, FADE_MS, type SceneClock, sceneFor } from "./handoff";
import {
	type Background,
	DEFAULT,
	resolveBackground,
	type Target,
	type Visual,
} from "./model";
import { Sunlight } from "./nature";
import { Particles } from "./particles";
import { Phase, Plane, Playing } from "./plane";
import { useBackgrounds } from "./preferences";

const MediaLayer = lazy(() => import("./media"));

function useContrast() {
	const [solid, setSolid] = useState<boolean | null>(null);
	useEffect(() => {
		if (Platform.OS === "web") {
			const forced = window.matchMedia(
				"(forced-colors: active), (prefers-contrast: more)",
			);
			const update = () => setSolid(forced.matches);
			update();
			forced.addEventListener("change", update);
			return () => forced.removeEventListener("change", update);
		}
		const ios = Platform.OS === "ios";
		let closed = false;
		const read = () => {
			void Promise.all(
				ios
					? [
							AccessibilityInfo.isDarkerSystemColorsEnabled(),
							AccessibilityInfo.isReduceTransparencyEnabled(),
						]
					: [AccessibilityInfo.isHighTextContrastEnabled()],
			)
				.then((values) => {
					if (!closed) setSolid(values.some(Boolean));
				})
				.catch(() => {});
		};
		const contrast = AccessibilityInfo.addEventListener(
			ios ? "darkerSystemColorsChanged" : "highTextContrastChanged",
			read,
		);
		const transparency = ios
			? AccessibilityInfo.addEventListener("reduceTransparencyChanged", read)
			: null;
		read();
		return () => {
			closed = true;
			contrast.remove();
			transparency?.remove();
		};
	}, []);
	return solid;
}
const subscribeActive = (change: () => void) => {
	const subscription = AppState.addEventListener("change", change);
	return () => subscription.remove();
};
const isActive = () => AppState.currentState === "active";
function useMotion(preview: boolean) {
	const reduced = useReducedMotionReading();
	const active = useSyncExternalStore(subscribeActive, isActive, isActive);
	const depth = useSyncExternalStore(
		subscribeToModalStack,
		modalStackDepth,
		modalStackDepth,
	);
	return reduced === null
		? null
		: !reduced && active && depth <= (preview ? 1 : 0);
}

const Artwork = memo(function Artwork({
	visual,
	w,
	h,
	playing,
	onError,
}: {
	visual: Visual;
	w: number;
	h: number;
	playing: boolean;
	onError?: () => void;
}) {
	const { active } = useTheme();
	const id = `scene${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
	if ("media" in visual)
		return (
			<Suspense fallback={null}>
				<MediaLayer media={visual.media} playing={playing} onError={onError} />
			</Suspense>
		);
	const frame = { colors: active.colors, w, h, id };
	const { effect } = visual;
	switch (effect.type) {
		case "contours":
			return <Contours {...frame} light={active.mode === "light"} />;
		case "hexagons":
			return <Hexagons {...frame} />;
		case "outrun":
		case "tron":
			return <Arcade {...frame} tron={effect.type === "tron"} />;
		case "ocean":
		case "forest":
			return <Sunlight {...frame} forest={effect.type === "forest"} />;
		default:
			return <Particles {...frame} effect={effect} />;
	}
});

function remainingEase(elapsed: number) {
	const ease = Easing.bezier(0.25, 0.1, 0.25, 1);
	const start = elapsed / FADE_MS,
		base = ease(start);
	return base >= 1
		? (t: number) => t
		: (t: number) => (ease(start + (1 - start) * t) - base) / (1 - base);
}
type LayerState = { key: string; visual: Visual; opacity: number };
function Layer({
	layer,
	playing,
	transition,
	exit,
	from,
	phase,
	onError,
	w,
	h,
}: {
	layer: LayerState;
	playing: boolean;
	transition: number | null;
	exit?: () => void;
	from: number;
	phase: number;
	onError?: () => void;
	w: number;
	h: number;
}) {
	const value = exit ? 0 : layer.opacity;
	// Freeze the plane offset at mount. Removing an outgoing sibling or
	// toggling motion must not retime the incoming compositor loop.
	const [offset] = useState(phase);
	const [opacity] = useState(
		() =>
			new Animated.Value(
				transition === null
					? value
					: from +
							(value - from) *
								Easing.bezier(0.25, 0.1, 0.25, 1)(transition / FADE_MS),
			),
	);
	useLayoutEffect(() => {
		if (transition === null) {
			opacity.setValue(value);
			return;
		}
		const tween = Animated.timing(opacity, {
			toValue: value,
			duration: FADE_MS - transition,
			// Use the unplayed suffix, not a second ease-in at the route boundary.
			easing: remainingEase(transition),
			useNativeDriver: true,
			isInteraction: false,
		});
		tween.start(({ finished }) => {
			if (finished) exit?.();
		});
		return () => tween.stop();
	}, [opacity, value, transition, exit]);
	// Source equality is guaranteed by the React key. Updating visibility or
	// sending the first message must retain the running plane, not re-seed it.
	const visual = useRef(layer.visual).current;
	const animate = playing && !("effect" in visual && visual.effect.speed === 0);
	return (
		<Animated.View
			needsOffscreenAlphaCompositing
			style={[StyleSheet.absoluteFill, { opacity }]}
			testID={chatBackgroundId(
				"effect" in visual ? visual.effect.type : "media",
			)}
		>
			<Phase.Provider value={offset}>
				<Playing.Provider value={animate}>
					<Artwork
						visual={visual}
						w={w}
						h={h}
						playing={animate}
						onError={onError}
					/>
				</Playing.Provider>
			</Phase.Provider>
		</Animated.View>
	);
}

type HandoffProps = {
	clock?: RefObject<SceneClock | null>;
	slot?: string;
	welcome?: Background;
};
type SurfaceProps = HandoffProps & {
	target: Target;
	value: Background;
	preview?: boolean;
	onError?: () => void;
	paused?: boolean;
};
export const Surface = memo(function Surface(props: SurfaceProps) {
	const motion = useMotion(!!props.preview);
	const playing = motion === true && !props.paused;
	const solid = useContrast();
	const [size, setSize] = useState({ w: 0, h: 0 });
	// Keep the measuring host for Off, not its textures. First paint happens
	// only after layout and contrast are known, including a fast route change.
	return (
		<View
			pointerEvents="none"
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
			aria-hidden
			style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}
			onLayout={({ nativeEvent: { layout } }) => {
				const w = Math.round(layout.width),
					h = Math.round(layout.height);
				setSize((old) => (old.w === w && old.h === h ? old : { w, h }));
			}}
		>
			{size.w > 0 && size.h > 0 && solid === false && motion !== null && (
				<Composition {...props} {...size} playing={playing} />
			)}
		</View>
	);
});

type CompositionState = {
	target: Target;
	current: LayerState | null;
	previous: LayerState | null;
	elapsed: number | null;
	phase: number;
	started: number;
};
function Composition({
	target,
	value,
	preview,
	playing,
	onError,
	w,
	h,
	clock,
	slot,
	welcome,
}: SurfaceProps & { playing: boolean; w: number; h: number }) {
	const { active } = useTheme();
	const layerFor = useCallback(
		(background: Background, surface: Target): LayerState | null => {
			const { visual, opacity } = resolveBackground(
				background,
				surface,
				active.id,
			);
			if (!visual || !opacity || active.id === "highContrastLight") return null;
			return {
				key: JSON.stringify(visual),
				visual,
				opacity: readableOpacity(opacity, visibilityLimit(active, surface)),
			};
		},
		[active],
	);
	const current = useMemo(
		() => layerFor(value, target),
		[value, target, layerFor],
	);
	const [resume] = useState(() => sceneFor(slot));
	useLayoutEffect(() => consumeScene(resume), [resume]);
	const [state, setState] = useState<CompositionState>(() => {
		const now = performance.now();
		const elapsed =
			playing && resume?.sent !== undefined ? now - resume.sent : FADE_MS;
		const continuing = elapsed < FADE_MS;
		return {
			target,
			current,
			previous: continuing ? layerFor(welcome ?? DEFAULT, "newChat") : null,
			elapsed: continuing ? elapsed : null,
			phase: playing && resume ? now - resume.started : 0,
			started: now,
		};
	});
	if (state.target !== target || state.current !== current) {
		// A send to no art still owns a full fade-out. A settings change on the
		// same target is an immediate replacement, including None and zero.
		const send =
			playing && !preview && state.target === "newChat" && target === "chat";
		setState({
			...state,
			target,
			current,
			previous: send ? state.current : null,
			elapsed: send ? 0 : null,
			started: performance.now(),
		});
	}
	useLayoutEffect(() => {
		if (!clock) return;
		if (target === "newChat") clock.current = { started: state.started };
		else if (clock.current && clock.current.sent === undefined)
			clock.current.sent = state.started;
	}, [clock, target, state.started]);
	useLayoutEffect(
		() => () => {
			if (clock) clock.current = null;
		},
		[clock],
	);
	const finish = useCallback(
		() => setState((s) => ({ ...s, previous: null, elapsed: null })),
		[],
	);
	useEffect(() => {
		if (!playing && state.elapsed !== null) finish();
	}, [playing, state.elapsed, finish]);
	const transition = playing ? state.elapsed : null;
	const previous = state.previous;
	const same = previous?.key === current?.key;
	const shared = { playing, transition, w, h };
	return (
		<>
			{transition !== null && previous && !same && (
				<Layer
					key={previous.key}
					layer={previous}
					{...shared}
					phase={state.phase}
					from={previous.opacity}
					exit={finish}
				/>
			)}
			{current && (
				<Layer
					key={current.key}
					layer={current}
					{...shared}
					phase={same ? state.phase : (state.elapsed ?? state.phase)}
					from={same && previous ? previous.opacity : 0}
					onError={onError}
				/>
			)}
		</>
	);
}

type ChatProps = { target: Target; focused: boolean; paused: boolean };
export const ChatBackground = memo(function ChatBackground({
	target,
	focused,
	paused,
	clock,
	slot,
}: ChatProps & HandoffProps) {
	const saved = useBackgrounds();
	const hydrated = useUiStore((s) => s.themeHydrated);
	if (!focused || !saved || !hydrated) return null;
	return (
		<Surface
			target={target}
			value={saved[target] ?? DEFAULT}
			paused={paused}
			slot={slot}
			clock={clock}
			welcome={saved.newChat}
		/>
	);
});

// The snowbank belongs to the *resolved* effect, not to the palette. It
// lives outside the clipped field so it cannot cover text or move the caret.
export const ArcticCrest = memo(function ArcticCrest({
	target,
	focused,
	paused,
}: ChatProps) {
	const saved = useBackgrounds();
	const { active } = useTheme();
	const hydrated = useUiStore((s) => s.themeHydrated);
	const { visual, opacity } = resolveBackground(
		saved?.[target] ?? DEFAULT,
		target,
		active.id,
	);
	if (
		!focused ||
		!hydrated ||
		!saved ||
		!opacity ||
		!visual ||
		!("effect" in visual) ||
		visual.effect.type !== "snow" ||
		active.id === "highContrastLight"
	)
		return null;
	return <Frost paused={paused} ink={active.colors.ink} />;
});
function Frost({ paused, ink }: { paused: boolean; ink: string }) {
	const solid = useContrast();
	const motion = useMotion(false);
	if (solid !== false) return null;
	return (
		<View
			pointerEvents="none"
			aria-hidden
			importantForAccessibility="no-hide-descendants"
			accessibilityElementsHidden
			style={{
				position: "absolute",
				start: 15,
				end: 15,
				top: -6,
				height: 14,
				zIndex: 1,
			}}
		>
			<Playing.Provider value={!paused && motion === true}>
				<Plane
					duration={18000}
					frames={{
						from: { opacity: 0.65 },
						"50%": { opacity: 0.94 },
						to: { opacity: 0.65 },
					}}
				>
					<Svg
						width="100%"
						height="100%"
						viewBox="0 0 320 14"
						preserveAspectRatio="none"
					>
						<Path
							d="M0 8Q4 3 14 4L20 3L26 4Q44 1 58 4L80 5L84 4L103 5Q122 7 151 6T208 6Q248 6 277 3L282 4Q315 -1 320 8Q282 6 253 7H70Q42 6 0 8Z"
							fill={ink}
						/>
						<Path
							d="M8 6L13 11M10 9L10 12M11 9L15 8M308 6L302 13M304 10L300 9M304 10L306 13M292 6L289 10"
							stroke={ink}
							strokeWidth={0.8}
							opacity={0.52}
						/>
					</Svg>
				</Plane>
			</Playing.Provider>
		</View>
	);
}
