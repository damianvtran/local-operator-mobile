import { createContext, type ReactNode, useContext } from "react";
import {
	PixelRatio,
	Platform,
	StyleSheet,
	View,
	type ViewStyle,
} from "react-native";
import Animated, { type CSSAnimationKeyframes } from "react-native-reanimated";
import Svg from "react-native-svg";
import type { ThemeEntry } from "@/ui/tokens.gen";
import { rasterScale } from "./raster";

export type Palette = ThemeEntry["colors"];
export type Frame = { w: number; h: number; colors: Palette; id: string };
export const Playing = createContext(false);
// Negative CSS delay resumes an existing loop without a frame callback.
export const Phase = createContext(0);

// Android SvgView owns an ARGB bitmap at *physical* view dimensions.
// Cap it before drawing, then enlarge the texture, not the coordinate system.
// The extra softness is intentional here; these are not foreground icons.
export function Texture({
	width,
	height,
	top = 0,
	viewBox = `0 0 ${width} ${height}`,
	children,
}: {
	width: number;
	height: number;
	top?: number;
	viewBox?: string;
	children: ReactNode;
}) {
	const scale =
		Platform.OS === "web" ? 1 : rasterScale(width, height, PixelRatio.get());
	return (
		<View
			style={{
				position: "absolute",
				left: 0,
				top,
				width: width / scale,
				height: height / scale,
				transformOrigin: "top left",
				transform: [{ scale }],
			}}
		>
			<Svg
				width="100%"
				height="100%"
				viewBox={viewBox}
				preserveAspectRatio="none"
			>
				{children}
			</Svg>
		</View>
	);
}

// Static SVG textures, animated as whole native views. Never rebuild paths,
// allocate particles, run a JS frame loop or read transcript layout on a tick.
// Pausing the compositor timeline preserves phase across focus changes.
export function Plane({
	frames,
	duration,
	children,
	style,
	delay = 0,
	linear = false,
}: {
	frames: CSSAnimationKeyframes<ViewStyle>;
	duration: number;
	children?: ReactNode;
	style?: ViewStyle;
	delay?: number;
	linear?: boolean;
}) {
	const playing = useContext(Playing);
	const elapsed = useContext(Phase);
	return (
		<Animated.View
			style={[
				StyleSheet.absoluteFill,
				style,
				{
					animationName: frames,
					animationDuration: duration,
					animationDelay: delay - (elapsed % duration),
					animationPlayState: playing ? "running" : "paused",
					animationIterationCount: "infinite",
					animationTimingFunction: linear ? "linear" : "ease-in-out",
				},
			]}
		>
			{children}
		</Animated.View>
	);
}

// Repeatable even when an OS motion change or rotation rebuilds a texture.
export function randomSequence(seed = 7) {
	let n = seed;
	return () => {
		n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
		return n / 4294967296;
	};
}
export const path = (count: number, draw: (index: number) => string) =>
	Array.from({ length: count }, (_, i) => draw(i)).join(" ");
export const round = (n: number) => Math.round(n * 10) / 10;
export const shift = (x: number, y: number) => ({
	transform: [{ translateX: x }, { translateY: y }],
});
