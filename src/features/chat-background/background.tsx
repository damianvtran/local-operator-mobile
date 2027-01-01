import {
	lazy,
	memo,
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
import { useReducedMotion, useTheme } from "@/ui/appearance";
import { modalStackDepth, subscribeToModalStack } from "@/ui/modal-stack";
import { Arcade } from "./arcade";
import { Contours, Hexagons } from "./brand";
import { readableOpacity, visibilityLimit } from "./contrast";
import {
	type Background,
	DEFAULT,
	resolveBackground,
	type Target,
	type Visual,
} from "./model";
import { Sunlight } from "./nature";
import { Particles } from "./particles";
import { Plane, Playing } from "./plane";
import { useBackgrounds } from "./preferences";

const MediaLayer = lazy(() => import("./media"));

function useContrast() {
	const [solid, setSolid] = useState(true);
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
	const reduced = useReducedMotion(true);
	const active = useSyncExternalStore(subscribeActive, isActive, isActive);
	const depth = useSyncExternalStore(
		subscribeToModalStack,
		modalStackDepth,
		modalStackDepth,
	);
	return !reduced && active && depth <= (preview ? 1 : 0);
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

type LayerState = { key: string; visual: Visual; opacity: number };
function Layer({
	layer,
	playing,
	transition,
	exit,
	enter,
	onError,
	w,
	h,
}: {
	layer: LayerState;
	playing: boolean;
	transition: boolean;
	exit?: () => void;
	enter: boolean;
	onError?: () => void;
	w: number;
	h: number;
}) {
	const value = exit ? 0 : layer.opacity;
	const [opacity] = useState(() => new Animated.Value(enter ? 0 : value));
	useLayoutEffect(() => {
		if (!transition) {
			opacity.setValue(value);
			return;
		}
		const tween = Animated.timing(opacity, {
			toValue: value,
			duration: 1000,
			easing: Easing.bezier(0.25, 0.1, 0.25, 1),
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
			testID={`chat-background-${"effect" in visual ? visual.effect.type : "media"}`}
		>
			<Playing.Provider value={animate}>
				<Artwork
					visual={visual}
					w={w}
					h={h}
					playing={animate}
					onError={onError}
				/>
			</Playing.Provider>
		</Animated.View>
	);
}

type SurfaceProps = {
	target: Target;
	value: Background;
	preview?: boolean;
	onError?: () => void;
	paused?: boolean;
};
export const Surface = memo(function Surface({
	target,
	value,
	preview = false,
	onError,
	paused = false,
}: SurfaceProps) {
	const { active } = useTheme();
	const solid = useContrast();
	const playing = useMotion(preview) && !paused;
	const [size, setSize] = useState({ w: 0, h: 0 });
	const limit = useMemo(
		() => visibilityLimit(active, target),
		[active, target],
	);
	const current = useMemo(() => {
		const { visual, opacity } = resolveBackground(value, target, active.id);
		if (!visual || !opacity || solid || active.id === "highContrastLight")
			return null;
		return {
			key: JSON.stringify(visual),
			visual,
			opacity: readableOpacity(opacity, limit),
		};
	}, [value, target, active.id, solid, limit]);
	const [state, setState] = useState<{
		target: Target;
		current: LayerState | null;
		outgoing: LayerState | null;
		transition: boolean;
		enter: boolean;
	}>({ target, current, outgoing: null, transition: false, enter: false });
	if (state.target !== target || state.current !== current) {
		const transition =
			playing && !preview && state.target === "newChat" && target === "chat";
		const enter =
			transition && current !== null && current.key !== state.current?.key;
		setState({
			target,
			current,
			outgoing: enter ? state.current : null,
			transition,
			enter,
		});
	}
	const finish = useCallback(
		() => setState((s) => ({ ...s, outgoing: null })),
		[],
	);
	useEffect(() => {
		if (!playing && state.outgoing) finish();
	}, [playing, state.outgoing, finish]);
	const transition = state.transition && playing;
	const outgoing = transition ? state.outgoing : null;
	// Keep the measuring host while disabled, not its textures. This also
	// lets an initially solid welcome fade in an active-only effect on send.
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
			{size.w > 0 && size.h > 0 && (
				<>
					{outgoing && (
						<Layer
							key={outgoing.key}
							layer={outgoing}
							{...size}
							playing={playing}
							transition={transition}
							enter={false}
							exit={finish}
						/>
					)}
					{current && (
						<Layer
							key={current.key}
							layer={current}
							{...size}
							playing={playing}
							transition={transition}
							enter={state.enter}
							onError={onError}
						/>
					)}
				</>
			)}
		</View>
	);
});

type ChatProps = { target: Target; focused: boolean; paused: boolean };
export const ChatBackground = memo(function ChatBackground({
	target,
	focused,
	paused,
}: ChatProps) {
	const saved = useBackgrounds();
	const hydrated = useUiStore((s) => s.themeHydrated);
	if (!focused || !saved || !hydrated) return null;
	return (
		<Surface target={target} value={saved[target] ?? DEFAULT} paused={paused} />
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
	if (solid) return null;
	return (
		<View
			pointerEvents="none"
			aria-hidden
			importantForAccessibility="no-hide-descendants"
			accessibilityElementsHidden
			style={{
				position: "absolute",
				left: 15,
				right: 15,
				top: -6,
				height: 14,
				zIndex: 1,
			}}
		>
			<Playing.Provider value={!paused && motion}>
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
