import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { installDomShim } from "@/testing/dom-shim";
import { themeEntry } from "@/ui/tokens.gen";
import { Surface } from "./background";
import { type Background, DEFAULT, type Target } from "./model";

// A real React mount. Record only the layout, opacity and compositor host
// boundaries: a React remount would lose both the original value and phase.
const host = vi.hoisted(() => ({
	reduced: false,
	opacity: [] as number[],
	layout: (_e: unknown) => {},
	layers: new Map<string, object>(),
	motion: [] as string[],
	fades: [] as { toValue: number; duration: number; finish: () => void }[],
}));
vi.mock("@/state/ui-store", () => ({}));
vi.mock("./preferences", () => ({}));
vi.mock("@/ui/appearance", () => ({
	useTheme: () => ({ active: themeEntry("outrun", "dark") }),
	useReducedMotion: () => host.reduced,
}));
vi.mock("@/ui/modal-stack", () => ({
	subscribeToModalStack: () => () => {},
	modalStackDepth: () => 0,
}));
vi.mock("react-native-svg", () => ({ default: () => null }));
vi.mock("./arcade", () => ({ Arcade: () => null }));
vi.mock("./nature", () => ({ Sunlight: () => null }));
vi.mock("./brand", () => ({ Contours: () => null }));
vi.mock("./particles", async () => {
	const { Plane } = await import("./plane");
	return {
		Particles: () => (
			<Plane
				frames={{ from: { opacity: 0 }, to: { opacity: 1 } }}
				duration={1000}
			/>
		),
	};
});
vi.mock("react-native-reanimated", () => ({
	default: {
		View: ({ style }: { style: { animationPlayState: string }[] }) => {
			host.motion.push(style[2]?.animationPlayState ?? "");
			return null;
		},
	},
}));
vi.mock("react-native", async () => {
	const { useLayoutEffect } = await import("react");
	const subscribe = () => ({ remove: () => {} });
	return {
		Platform: { OS: "android" },
		StyleSheet: { absoluteFill: {} },
		AppState: { currentState: "active", addEventListener: subscribe },
		AccessibilityInfo: {
			isHighTextContrastEnabled: async () => false,
			addEventListener: subscribe,
		},
		Easing: { bezier: () => null },
		View: ({
			children,
			onLayout,
		}: {
			children: ReactNode;
			onLayout: typeof host.layout;
		}) => {
			host.layout = onLayout;
			return children;
		},
		Animated: {
			Value: class {
				constructor(value: number) {
					host.opacity.push(value);
				}
				setValue() {}
			},
			View: ({
				children,
				testID,
				style,
			}: {
				children: ReactNode;
				testID: string;
				style: [object, { opacity: object }];
			}) => {
				useLayoutEffect(() => {
					host.layers.set(testID, style[1].opacity);
					return () => {
						host.layers.delete(testID);
					};
				}, [testID, style]);
				return children;
			},
			timing: (_: object, options: { toValue: number; duration: number }) => ({
				start: (complete: (result: { finished: boolean }) => void) => {
					host.fades.push({
						...options,
						finish: () => complete({ finished: true }),
					});
				},
				stop: () => {},
			}),
		},
	};
});
describe("first-send composition", () => {
	it("dims the existing plane, cross-fades different sources, removes Off immediately and stops motion", async () => {
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		const paint = (
			target: Target,
			value: Background = DEFAULT,
			paused = false,
		) =>
			act(async () =>
				root.render(<Surface target={target} value={value} paused={paused} />),
			);
		try {
			await paint("newChat");
			await act(async () =>
				host.layout({ nativeEvent: { layout: { width: 390, height: 750 } } }),
			);
			const initial = host.layers.get("chat-background-outrun");
			expect(initial).toBeDefined();
			await paint("chat");
			expect(host.layers.get("chat-background-outrun")).toBe(initial);
			expect(host.fades).toHaveLength(1);
			expect(host.fades[0]?.duration).toBe(1000);
			expect(host.fades[0]?.toValue).toBeLessThan(host.opacity[0] ?? 0);
			await paint("newChat");
			await paint("chat", { source: "stars" });
			expect(host.layers.size).toBe(2);
			expect(host.opacity.at(-1)).toBe(0);
			await act(async () => host.fades.find((f) => f.toValue === 0)?.finish());
			expect(host.layers.size).toBe(1);
			expect(host.motion.at(-1)).toBe("running");
			await paint("chat", { source: "stars" }, true);
			expect(host.motion.at(-1)).toBe("paused");
			await paint("newChat");
			await paint("chat", { source: "none" });
			expect(host.layers.size).toBe(0);
			await paint("newChat", {
				source: "custom",
				effect: { type: "stars", speed: 0 },
			});
			expect(host.motion.at(-1)).toBe("paused");
			const before = host.fades.length;
			host.reduced = true;
			await paint("chat", { source: "rain" });
			expect(host.motion.at(-1)).toBe("paused");
			expect(host.fades).toHaveLength(before);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});
});
