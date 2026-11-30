/**
 * Phase-stable, high-contrast active text shimmer for the unified condensed
 * tool-group bar across Web, iOS, and Android (zero new native dependencies).
 *
 * Platform rendering:
 *   - Web (`Platform.OS === "web"`): crisp CSS `background-clip: text`
 *     left-to-right sweeping beam (`1.5s linear infinite`, tight `±5.5ch` peak
 *     over dimmed baseline, `:dir(rtl)` reverse, monotonic phase anchored once
 *     to `performance.now() % 1500`). Generated pseudo-element text
 *     (`::before { content: attr(data-shimmer-text) }`) prevents doubled DOM
 *     text for selection, copy, Find-in-page, and screen readers. Styles are
 *     injected lazily into `<style id="lo-intent-shimmer-style">` on web so
 *     Uniwind's native-compiled `src/ui/theme.css` stays untouched.
 *   - Native (iOS & Android): high-contrast dual-layer luminance pulse driven
 *     by ONE shared module-level `Animated.loop` (`useNativeDriver: true`,
 *     1500ms period) — dimmed `ink-dim` base overlaid with a boosted peak `ink`
 *     layer that pulses `0 -> 1 -> 0` and cross-fades smoothly over `200ms` on
 *     settle without resetting phase when live intents change.
 *
 * Calm-motion state machine (shared across all platforms):
 *   - `PROCESS_TITLE_MINIMUM_MS = 150`: dwell between rapid active intent swaps
 *     so fast tool bursts never strobe; bypassed immediately on active entry
 *     (`false -> true`) and on settle (`true -> false`).
 *   - `THINKING_GAP_GRACE_MS = 400`: holds the prior tool intent across brief
 *     inter-tool pauses before swapping to `"Thinking"`.
 *   - `EXIT_FADE_MS = 200`: smooth exit cross-fade on settle before releasing
 *     all animation resources so settled bars carry zero active animations.
 *   - `useReducedMotion()`: renders static legible `text-ink-muted` text with
 *     zero animation on all platforms.
 */

import {
	type CSSProperties,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	Animated,
	Easing,
	Platform,
	StyleSheet,
	Text,
	View,
} from "react-native";

import { useReducedMotion, useTheme } from "@/ui/appearance";
import type { ComposedDirProps } from "@/ui/direction";
import { createSharedLoop } from "@/ui/shared-loop";
import { cx } from "@/ui/variants";

/** Full shimmer period (ms), shared by web CSS sweep and native pulse. */
export const SHIMMER_PERIOD_MS = 1500;

/** Minimum dwell (ms) between rapid active intent swaps so bursts never strobe. */
export const PROCESS_TITLE_MINIMUM_MS = 150;

/** Grace window (ms) holding the last tool intent across inter-tool thinking gaps. */
export const THINKING_GAP_GRACE_MS = 400;

/** Cross-fade duration (ms) when settling (`active: true -> false`). */
export const EXIT_FADE_MS = 200;

const WEB_STYLE_ID = "lo-intent-shimmer-style";

const WEB_SHIMMER_CSS = `
@keyframes lo-intent-shimmer-sweep {
	from { background-position: 105% 0, 0 0; }
	to { background-position: -5% 0, 0 0; }
}
.lo-intent-shimmer {
	display: inline-grid;
	min-width: 0;
	max-width: 100%;
	vertical-align: bottom;
}
.lo-intent-shimmer-base,
.lo-intent-shimmer-wave {
	grid-area: 1 / 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	transition: opacity ${EXIT_FADE_MS}ms cubic-bezier(0.25, 1, 0.5, 1), color ${EXIT_FADE_MS}ms cubic-bezier(0.25, 1, 0.5, 1);
}
.lo-intent-shimmer-base {
	opacity: 1;
}
.lo-intent-shimmer[data-active="true"] .lo-intent-shimmer-base {
	opacity: 0;
}
.lo-intent-shimmer-wave {
	opacity: 0;
	pointer-events: none;
	-webkit-background-clip: text;
	background-clip: text;
	color: transparent;
	-webkit-text-fill-color: transparent;
	background-image: linear-gradient(
		90deg,
		transparent calc(50% - 5.5ch),
		var(--lo-shimmer-peak) 50%,
		transparent calc(50% + 5.5ch)
	), linear-gradient(var(--lo-shimmer-base), var(--lo-shimmer-base));
	background-size: 250% 100%, 100% 100%;
	background-repeat: no-repeat;
	background-position: 105% 0, 0 0;
}
.lo-intent-shimmer-wave::before {
	content: attr(data-shimmer-text);
}
.lo-intent-shimmer-wave:not([data-run="true"]) {
	display: none;
}
.lo-intent-shimmer[data-active="true"] .lo-intent-shimmer-wave {
	opacity: 1;
}
.lo-intent-shimmer-wave[data-run="true"] {
	animation: lo-intent-shimmer-sweep ${SHIMMER_PERIOD_MS}ms linear infinite;
	animation-delay: var(--lo-shimmer-phase, 0ms);
}
:dir(rtl) .lo-intent-shimmer-wave[data-run="true"] {
	animation-direction: reverse;
}
@media (prefers-reduced-motion: reduce), (forced-colors: active) {
	.lo-intent-shimmer[data-active="true"] .lo-intent-shimmer-base {
		opacity: 1;
	}
	.lo-intent-shimmer-wave,
	.lo-intent-shimmer-wave[data-run="true"] {
		display: none;
		animation: none;
	}
}
`;

function ensureWebShimmerStyles(): void {
	if (typeof document === "undefined" || !document.head) return;
	if (document.getElementById(WEB_STYLE_ID) !== null) return;
	const style = document.createElement("style");
	style.id = WEB_STYLE_ID;
	style.textContent = WEB_SHIMMER_CSS;
	document.head.appendChild(style);
}

function nowMs(): number {
	return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** Monotonic CSS negative `animation-delay` anchored to the process clock so
 *  in-place text updates and virtualized remounts stay continuous in phase. */
export function computeShimmerPhaseDelay(clockMs: number = nowMs()): string {
	const offset = Math.round(
		((clockMs % SHIMMER_PERIOD_MS) + SHIMMER_PERIOD_MS) % SHIMMER_PERIOD_MS,
	);
	return offset === 0 ? "0ms" : `-${offset}ms`;
}

const LEADING_HASH_RE = /^#/;

function parseHexRgb(hex: string | undefined): [number, number, number] | null {
	if (typeof hex !== "string") return null;
	const clean = hex.trim().replace(LEADING_HASH_RE, "");
	if (clean.length === 3) {
		const r = Number.parseInt((clean[0] ?? "0").repeat(2), 16);
		const g = Number.parseInt((clean[1] ?? "0").repeat(2), 16);
		const b = Number.parseInt((clean[2] ?? "0").repeat(2), 16);
		return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)
			? null
			: [r, g, b];
	}
	if (clean.length === 6) {
		const r = Number.parseInt(clean.slice(0, 2), 16);
		const g = Number.parseInt(clean.slice(2, 4), 16);
		const b = Number.parseInt(clean.slice(4, 6), 16);
		return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)
			? null
			: [r, g, b];
	}
	return null;
}

/** Dimmed baseline color for the active shimmer: solid `ink-dim` in light mode
 *  (`>= 5.20:1` across all 18 light palettes) and `ink-dim` at 85% alpha in
 *  dark mode (`>= 4.53:1` across all 41 dark palettes on both `canvas` and
 *  `row-hover`), preserving WCAG AA legibility throughout the entire sweep/pulse
 *  trough while keeping a crisp ~3x peak-to-base shimmer contrast. */
export function shimmerBaseColor(
	inkDimHex: string | undefined,
	isDark: boolean,
): string {
	const rgb =
		parseHexRgb(inkDimHex) ?? (isDark ? [142, 148, 158] : [107, 114, 128]);
	if (!isDark) {
		return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
	}
	return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.85)`;
}

/** High-contrast luminous peak color for the active shimmer: blends `ink` 50%
 *  toward `#ffffff` in dark mode and 45% toward `#000000` in light mode so the
 *  sweep/pulse reads crisply across all 55 light & dark palettes. */
export function shimmerPeakColor(
	inkHex: string | undefined,
	isDark: boolean,
): string {
	const rgb = parseHexRgb(inkHex) ?? (isDark ? [232, 234, 237] : [17, 24, 39]);
	if (isDark) {
		const r = Math.round(rgb[0] * 0.5 + 255 * 0.5);
		const g = Math.round(rgb[1] * 0.5 + 255 * 0.5);
		const b = Math.round(rgb[2] * 0.5 + 255 * 0.5);
		return `rgb(${r}, ${g}, ${b})`;
	}
	const r = Math.round(rgb[0] * 0.55);
	const g = Math.round(rgb[1] * 0.55);
	const b = Math.round(rgb[2] * 0.55);
	return `rgb(${r}, ${g}, ${b})`;
}

/* Lazy module-level native shared pulse loop: created only when the first
 * native active shimmer mounts, so Node unit tests with partial `react-native`
 * mocks never touch `Animated.Value` at import time. */
let nativePulseValue: Animated.Value | null = null;
let nativePulseAnim: Animated.CompositeAnimation | null = null;
let nativePulseLoop: ReturnType<typeof createSharedLoop> | null = null;

function getNativePulse(): {
	value: Animated.Value;
	retain: () => () => void;
} | null {
	if (typeof Animated?.Value !== "function") return null;
	if (nativePulseValue === null) {
		nativePulseValue = new Animated.Value(0);
	}
	if (nativePulseLoop === null) {
		const pulse = nativePulseValue;
		nativePulseLoop = createSharedLoop({
			start: () => {
				const half = Math.round(SHIMMER_PERIOD_MS / 2);
				const ease = Easing?.inOut ? Easing.inOut(Easing.sin) : undefined;
				nativePulseAnim = Animated.loop(
					Animated.sequence([
						Animated.timing(pulse, {
							toValue: 1,
							duration: half,
							easing: ease,
							useNativeDriver: true,
						}),
						Animated.timing(pulse, {
							toValue: 0,
							duration: half,
							easing: ease,
							useNativeDriver: true,
						}),
					]),
				);
				nativePulseAnim.start();
			},
			stop: () => {
				nativePulseAnim?.stop();
				nativePulseAnim = null;
				pulse.setValue(0);
			},
		});
	}
	return { value: nativePulseValue, retain: nativePulseLoop.retain };
}

export interface IntentShimmerProps {
	text: string;
	active: boolean;
	/** True when `text` is the inter-tool `"Thinking"` fallback inside an active
	 *  group; holds the previous intent for `THINKING_GAP_GRACE_MS` (400ms). */
	thinkingGap?: boolean;
	/** Optional page-base direction for composed copy (`useComposedDir()`). */
	composedDir?: ComposedDirProps;
	/** Additional class names for the text face. */
	className?: string;
}

export const IntentShimmer = ({
	text,
	active,
	thinkingGap = false,
	composedDir,
	className,
}: IntentShimmerProps) => {
	const reduceMotion = useReducedMotion(false);
	const theme = useTheme();
	const isDark = theme?.isDark ?? true;
	const colors = theme?.active?.colors;

	const [phaseDelay] = useState<string>(() => computeShimmerPhaseDelay());
	const [displayedText, setDisplayedText] = useState<string>(text);
	const [running, setRunning] = useState<boolean>(active && !reduceMotion);
	const [prevActive, setPrevActive] = useState<boolean>(active);
	const prevActiveRef = useRef<boolean>(active);
	const displayedAtRef = useRef<number>(nowMs());

	// Render-time synchronization prevents a 1-frame stale paint:
	// - Entering active (`false -> true`) starts the shimmer and swaps immediately
	//   to the active intent (never shimmering stale settled text).
	// - Settling (`!active`) bypasses dwell/grace immediately so settled past-tense
	//   copy never flashes a stale `-ing` intent.
	const enteredActive = active && !prevActive;
	if (prevActive !== active) {
		setPrevActive(active);
	}
	if (active && !reduceMotion && !running) {
		setRunning(true);
	}
	if (reduceMotion && running) {
		setRunning(false);
	}
	if ((!active || enteredActive) && displayedText !== text) {
		setDisplayedText(text);
	}

	// Keep the shimmer alive for EXIT_FADE_MS (200ms) on settle for a smooth
	// cross-fade, then unmount the animation completely for zero idle cost.
	useEffect(() => {
		if (active || !running) return;
		const timer = setTimeout(() => {
			setRunning(false);
		}, EXIT_FADE_MS);
		return () => clearTimeout(timer);
	}, [active, running]);

	// Dwell rapid active tool-to-tool swaps (150ms) and hold across brief
	// inter-tool thinking gaps (400ms) so consecutive tool calls feel calm.
	useEffect(() => {
		const now = nowMs();
		const wasActive = prevActiveRef.current;
		prevActiveRef.current = active;
		if (!active) {
			displayedAtRef.current = now;
			return;
		}
		if (!wasActive) {
			displayedAtRef.current = now;
			if (text !== displayedText) {
				setDisplayedText(text);
			}
			return;
		}
		if (text === displayedText) return;
		const delay =
			thinkingGap && displayedText.length > 0
				? THINKING_GAP_GRACE_MS
				: Math.max(
						0,
						PROCESS_TITLE_MINIMUM_MS - (now - displayedAtRef.current),
					);
		if (delay === 0) {
			setDisplayedText(text);
			displayedAtRef.current = now;
			return;
		}
		const timer = setTimeout(() => {
			setDisplayedText(text);
			displayedAtRef.current = nowMs();
		}, delay);
		return () => clearTimeout(timer);
	}, [text, active, thinkingGap, displayedText]);

	const animate = !reduceMotion && (active || running);

	// Web: inject shimmer CSS once when an active shimmer mounts.
	useEffect(() => {
		if (Platform.OS === "web" && animate) {
			ensureWebShimmerStyles();
		}
	}, [animate]);

	// Native: retain the shared luminance loop and drive the 200ms exit fade.
	const nativeFadeRef = useRef<Animated.Value | null>(null);
	if (
		Platform.OS !== "web" &&
		nativeFadeRef.current === null &&
		typeof Animated?.Value === "function"
	) {
		nativeFadeRef.current = new Animated.Value(active ? 1 : 0);
	}

	useEffect(() => {
		if (Platform.OS === "web" || !animate) return;
		const shared = getNativePulse();
		if (shared === null) return;
		return shared.retain();
	}, [animate]);

	useEffect(() => {
		if (Platform.OS === "web") return;
		const fade = nativeFadeRef.current;
		if (fade === null || typeof Animated?.timing !== "function") return;
		if (active && !reduceMotion) {
			fade.setValue(1);
			return;
		}
		if (running && !reduceMotion) {
			const anim = Animated.timing(fade, {
				toValue: 0,
				duration: EXIT_FADE_MS,
				useNativeDriver: true,
			});
			anim.start();
			return () => anim.stop();
		}
		fade.setValue(0);
	}, [active, running, reduceMotion]);

	const baseColor = useMemo(
		() => shimmerBaseColor(colors?.["ink-dim"], isDark),
		[colors, isDark],
	);
	const peakColor = useMemo(
		() => shimmerPeakColor(colors?.ink, isDark),
		[colors, isDark],
	);

	// Use explicit page direction for composed/localized headers; allow model-authored
	// intents (where `composedDir` is omitted) to resolve their own natural direction
	// (`dir="auto"`) so English intents do not truncate from the left in RTL locales.
	const webDir = composedDir?.dir ?? "auto";
	const webDirProps: object = { dir: webDir };
	const nativeDirStyle = composedDir?.style;

	// Settled or reduced-motion: plain static legible `<Text>`, zero animation overhead.
	if (!animate) {
		return (
			<Text
				numberOfLines={1}
				ellipsizeMode="tail"
				className={cx("text-trace text-ink-muted", className)}
				{...webDirProps}
				style={nativeDirStyle}
			>
				{displayedText}
			</Text>
		);
	}

	// Web: crisp CSS `background-clip: text` left-to-right sweeping beam.
	if (Platform.OS === "web") {
		const cssVars = {
			"--lo-shimmer-phase": phaseDelay,
			"--lo-shimmer-base": baseColor,
			"--lo-shimmer-peak": peakColor,
		} as CSSProperties;
		return (
			<Text
				numberOfLines={1}
				ellipsizeMode="tail"
				className={cx("text-trace", className)}
				{...webDirProps}
			>
				<span
					className="lo-intent-shimmer"
					data-active={active ? "true" : undefined}
					dir={webDir}
					style={cssVars}
				>
					<span className="lo-intent-shimmer-base text-ink-muted">
						{displayedText}
					</span>
					<span
						aria-hidden={true}
						className="lo-intent-shimmer-wave"
						data-run={running ? "true" : undefined}
						data-shimmer-text={running ? displayedText : undefined}
					/>
				</span>
			</Text>
		);
	}

	// Native (iOS & Android): high-contrast dual-layer luminance pulse driven on the
	// native thread (`useNativeDriver: true`), phase-shared across all active bars.
	// On settle (`active: true -> false`), `fade` cross-fades the shimmering overlay
	// `1 -> 0` while the flow-sizing settled `text-ink-muted` layer fades `0 -> 1`
	// over `EXIT_FADE_MS` (200ms) so there is zero brightness snap on unmount.
	const shared = getNativePulse();
	const fade = nativeFadeRef.current;
	const settledOpacity =
		fade !== null && typeof fade.interpolate === "function"
			? fade.interpolate({
					inputRange: [0, 1],
					outputRange: [1, 0],
				})
			: active
				? 0
				: 1;
	const shimmerGroupOpacity = fade ?? (active ? 1 : 0);
	const peakOpacity = shared !== null ? shared.value : 0;

	return (
		<View className="relative min-w-0 shrink">
			<Animated.Text
				numberOfLines={1}
				ellipsizeMode="tail"
				className={cx("text-trace text-ink-muted", className)}
				style={[{ opacity: settledOpacity }, nativeDirStyle]}
			>
				{displayedText}
			</Animated.Text>
			<Animated.View
				aria-hidden
				pointerEvents="none"
				style={[StyleSheet.absoluteFill, { opacity: shimmerGroupOpacity }]}
			>
				<Text
					numberOfLines={1}
					ellipsizeMode="tail"
					className={cx("text-trace", className)}
					style={[{ color: baseColor }, nativeDirStyle]}
				>
					{displayedText}
				</Text>
				<Animated.Text
					numberOfLines={1}
					ellipsizeMode="tail"
					className={cx("text-trace", className)}
					style={[
						StyleSheet.absoluteFill,
						{ color: peakColor, opacity: peakOpacity },
						nativeDirStyle,
					]}
				>
					{displayedText}
				</Animated.Text>
			</Animated.View>
		</View>
	);
};
