import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { installDomShim } from "@/testing/dom-shim";
import { themeEntry } from "@/ui/tokens.gen";
import { Surface } from "./background";
import { offerScene, type SceneClock, sceneFor } from "./handoff";
import { type Background, DEFAULT, type Target } from "./model";

// A real React mount. Record only the layout, opacity and compositor host
// boundaries: a React remount would lose both the original value and phase.
const host = vi.hoisted(() => ({
	reduced: false as boolean | null,
	notify: () => {},
	delays: [] as number[],
	opacity: [] as number[],
	layout: (_e: unknown) => {},
	layers: new Map<string, object>(),
	motion: [] as string[],
	fades: [] as { toValue: number; duration: number; finish: () => void }[],
}));
vi.mock("@/state/ui-store", () => ({}));
vi.mock("./preferences", () => ({}));
vi.mock("@/ui/appearance", async () => {
	const { useSyncExternalStore } = await import("react");
	const subscribe = (fn: () => void) => {
		host.notify = fn;
		return () => {
			host.notify = () => {};
		};
	};
	return {
		useTheme: () => ({ active: themeEntry("outrun", "dark") }),
		useReducedMotionReading: () =>
			useSyncExternalStore(subscribe, () => host.reduced),
	};
});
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
		View: ({
			style,
		}: {
			style: { animationPlayState: string; animationDelay: number }[];
		}) => {
			host.motion.push(style[2]?.animationPlayState ?? "");
			host.delays.push(style[2]?.animationDelay ?? 0);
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
		Easing: { bezier: () => (t: number) => t * t },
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
	it("dims the existing plane, cross-fades different sources, fades to Off only on send and stops motion", async () => {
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
			for (const off of [
				{ source: "none" },
				{ source: "theme", opacity: 0 },
			] as const) {
				await paint("newChat");
				const beforeOff = host.layers.get("chat-background-outrun");
				await paint("chat", off);
				expect(host.layers.get("chat-background-outrun")).toBe(beforeOff);
				expect(host.fades.at(-1)).toMatchObject({ duration: 1000, toValue: 0 });
				await act(async () => host.fades.at(-1)?.finish());
				expect(host.layers.size).toBe(0);
			}
			await paint("chat");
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

it("transfers a live Cloud phase and only the remaining fade, once and only to the new slot", async () => {
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	const timer = vi.spyOn(performance, "now").mockReturnValue(100);
	const clock = { current: null as SceneClock | null };
	const value = { source: "stars" } as const;
	const layout = () =>
		act(async () =>
			host.layout({ nativeEvent: { layout: { width: 390, height: 750 } } }),
		);
	const paint = (key: string, target: Target, slot?: string) =>
		act(async () =>
			root.render(
				<Surface
					key={key}
					target={target}
					clock={key === "home" ? clock : undefined}
					slot={slot}
					value={value}
					welcome={value}
				/>,
			),
		);
	host.reduced = false;
	try {
		await paint("home", "newChat");
		await layout();
		const bright = host.opacity.at(-1) ?? 0;
		timer.mockReturnValue(1210);
		await paint("home", "chat");
		expect(clock.current).toEqual({ started: 100, sent: 1210 });
		timer.mockReturnValue(1420);
		offerScene("new#grant", clock.current);
		expect(sceneFor("new#other")).toBeUndefined();
		host.reduced = null;
		const before = host.fades.length;
		await paint("new", "chat", "new#grant");
		await layout();
		expect(host.layers.size).toBe(0);
		timer.mockReturnValue(1460);
		await act(async () => {
			host.reduced = false;
			host.notify();
		});
		expect(host.fades).toHaveLength(before + 1);
		expect(host.fades.at(-1)?.duration).toBe(750);
		const dim = host.fades.at(-1)?.toValue ?? 0;
		expect(host.opacity.at(-1)).toBeCloseTo(
			bright + (dim - bright) * 0.25 ** 2,
			6,
		);
		expect(host.delays.at(-1)).toBe(-360);
		await paint("again", "chat", "new#grant");
		await layout();
		expect(host.fades).toHaveLength(before + 1);
		expect(host.opacity.at(-1)).toBe(dim);
		expect(host.delays.at(-1)).toBe(0);
	} finally {
		timer.mockRestore();
		await act(async () => root.unmount());
		dom.dispose();
	}
});
