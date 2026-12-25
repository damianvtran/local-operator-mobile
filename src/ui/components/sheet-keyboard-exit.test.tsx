/**
 * The keyboard frame ACROSS A CLOSE, through the REAL `useModalExit`.
 *
 * Variant: closing dismisses an owned keyboard in `useLayoutEffect` on the
 * close edge, unsubscribes the keyboard store for the exit (zero keyboard work
 * and frozen lift during exit), and `useModalExit` holds `<Modal>` `visible=true`
 * continuously and flips it `false` ONCE at exit end (no `false → true` blip).
 * Lift resets at `onHidden` and the caller's `onHidden` runs once at that moment.
 * Baseline (`PANEL_BENCH_BASELINE=1`) measured the old subscription-through-exit
 * withdrawal and passive-effect `exiting`. Runs in `panel-latency-ab.ts` against
 * `git archive <base> src`, so imports from `@/` must exist on both arms.
 */
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardFrame } from "@/features/session/keyboard-frame";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

vi.mock("react-native-reanimated", async () => {
	const { reanimatedModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return reanimatedModuleMock();
});
vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});
/* Self-contained (no `@/` import) so baseline and variant arms load the exact
 *  same mock regardless of which `src` tree `@` aliases. */
vi.mock("react-native-keyboard-controller", () => ({
	__esModule: true,
	KeyboardProvider: ({ children }: { children?: ReactNode }) =>
		children ?? null,
	useKeyboardHandler: () => {},
	useGenericKeyboardHandler: () => {},
}));

const WINDOW = { width: 390, height: 844 };
const INSETS = { top: 47, bottom: 34, left: 0, right: 0 };
/* The baseline arm measures the old tree but must not enforce the NEW counts. */
const baseline = process.env.PANEL_BENCH_BASELINE === "1";
const report = (tag: string, metrics: Record<string, number | string>) => {
	console.info(`[panel-bench] ${JSON.stringify({ tag, ...metrics })}`);
};

type Rec = { props: Record<string, unknown> };
const host = vi.hoisted(() => ({
	nodes: new Map<string, Rec>(),
	/** The pending completion of `Animated.parallel(...).start(done)` — the exit
	 *  animation. Fired by the test to let the modal really go. */
	exitDone: null as null | (() => void),
	/** `Keyboard.dismiss()` calls made by the sheet's close transition. */
	dismissed: 0,
	/** Keyboard listeners still attached at the first dismissal. */
	dismissedWhileListening: -1,
	/** Durations passed to `Animated.timing` for the rise and scrim. */
	timingDurations: [] as number[],
	/** Every `LayoutAnimation.configureNext` config, in order. */
	layoutAnimations: [] as {
		duration: number;
		update: { duration: number; type: string };
	}[],
	/** Committed changes of the `<Modal>` `visible` prop (`true` at open, …). */
	modalEdges: [] as boolean[],
}));

/** #216's keyboard store, controllable. */
const store = vi.hoisted(() => {
	const listeners = new Set<(frame: KeyboardFrame) => void>();
	const hidden: KeyboardFrame = { visible: false, overlap: 0, duration: 200 };
	return {
		hidden,
		current: hidden,
		listeners,
		emit(frame: KeyboardFrame) {
			this.current = frame;
			for (const listener of [...listeners]) listener(frame);
		},
	};
});
vi.mock("@/features/session/keyboard-frame", () => ({
	KEYBOARD_HIDDEN: store.hidden,
	keyboardFrameFrom: () => store.current,
	subscribeKeyboardFrame: (listener: (f: KeyboardFrame) => void) => {
		store.listeners.add(listener);
		return () => {
			store.listeners.delete(listener);
		};
	},
	keyboardFrameNow: () => store.current,
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	const Path = React.createContext<string[]>([]);
	const recorder = (kind: string) =>
		function Recorded(props: Record<string, unknown>) {
			const key =
				(props.testID as string | undefined) ??
				(props.role === "dialog" ? "dialog" : undefined);
			React.useLayoutEffect(() => {
				if (key === undefined) return;
				host.nodes.set(key, { props });
			});
			React.useLayoutEffect(
				() => () => {
					if (key !== undefined) host.nodes.delete(key);
				},
				[key],
			);
			const children =
				typeof props.children === "function"
					? (props.children as (s: { pressed: boolean }) => ReactNode)({
							pressed: false,
						})
					: (props.children as ReactNode);
			return React.createElement(
				Path.Provider,
				{ value: key === undefined ? [] : [key] },
				React.createElement(kind === "Text" ? "span" : "div", null, children),
			);
		};
	class Value {
		constructor(public v: number) {}
		setValue(v: number) {
			this.v = v;
		}
		interpolate() {
			return 0;
		}
	}
	return {
		AccessibilityInfo: { setAccessibilityFocus: () => {} },
		Animated: {
			View: recorder("View"),
			Value,
			timing: (_value: unknown, config: { duration?: number }) => {
				if (typeof config?.duration === "number")
					host.timingDurations.push(config.duration);
				return { start: () => {} };
			},
			parallel: () => ({
				start: (done?: () => void) => {
					host.exitDone = done ?? null;
				},
			}),
		},
		Easing: { bezier: () => () => 0 },
		findNodeHandle: () => null,
		LayoutAnimation: {
			configureNext: (config: {
				duration: number;
				update: { duration: number; type: string };
			}) => {
				host.layoutAnimations.push(config);
			},
			Types: { keyboard: "keyboard", easeInEaseOut: "easeInEaseOut" },
		},
		Keyboard: {
			dismiss: () => {
				if (host.dismissed === 0)
					host.dismissedWhileListening = store.listeners.size;
				host.dismissed += 1;
			},
		},
		Modal: (p: { visible: boolean; children?: ReactNode }) => {
			const last = React.useRef<boolean | null>(null);
			React.useLayoutEffect(() => {
				if (last.current === p.visible) return;
				last.current = p.visible;
				host.modalEdges.push(p.visible);
			}, [p.visible]);
			return p.visible
				? React.createElement(React.Fragment, null, p.children)
				: null;
		},
		Platform: {
			OS: "ios",
			select: (o: Record<string, unknown>) => o.ios ?? o.default,
		},
		Pressable: recorder("Pressable"),
		ScrollView: recorder("ScrollView"),
		Text: recorder("Text"),
		TextInput: recorder("TextInput"),
		View: recorder("View"),
		useWindowDimensions: () => WINDOW,
	};
});
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => INSETS,
}));
vi.mock("react-native-svg", () => {
	const Null = () => null;
	return {
		default: Null,
		Defs: Null,
		LinearGradient: Null,
		Rect: Null,
		Stop: Null,
	};
});
vi.mock("uniwind", () => ({
	ScopedVariables: (p: { children?: ReactNode }) => p.children ?? null,
}));
vi.mock("lucide-react-native", () => ({ X: () => null }));
vi.mock("@/lib/haptics", () => ({ haptic: () => {} }));
vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => false,
	useTokenColor: () => "#000000",
	useTheme: () => ({ isDark: false }),
}));
vi.mock("@/ui/elevation", () => ({ useShadow: () => ({}) }));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ variables: {}, effectiveScale: 1 }),
}));
vi.mock("@/ui/direction", async () => {
	const React = await import("react");
	const { View } = await import("react-native");
	return {
		DirectionView: (p: Record<string, unknown>) =>
			React.createElement(View, { ...p, testID: "column" }),
		useDirection: () => "ltr",
		useComposedDir: () => ({}),
	};
});
vi.mock("@/ui/components/modal-stack-entry", async () => {
	const React = await import("react");
	return {
		ModalScopeContext: React.createContext(null),
		useModalStackEntry: () => ({ covered: false, dims: true, scope: null }),
	};
});
vi.mock("@/ui/modal-dismissal-ledger", () => ({
	useModalDismissal: () => () => {},
}));
vi.mock("@/ui/components/input", async () => {
	const { TextInput } = await import("react-native");
	return { Input: TextInput };
});
vi.mock("@/ui/components/alert", () => ({ Alert: () => null }));
vi.mock("@/ui/components/badge", () => ({ Badge: () => null }));
vi.mock("@/ui/components/button", () => ({ Button: () => null }));
vi.mock("@/ui/components", async () => ({
	Sheet: (await import("@/ui/components/sheet")).Sheet,
}));

const { Sheet } = await import("@/ui/components/sheet");
const { SURFACE } = await import("@/ui/a11y");

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
	host.nodes.clear();
	host.exitDone = null;
	host.dismissed = 0;
	host.dismissedWhileListening = -1;
	host.timingDurations = [];
	host.layoutAnimations = [];
	host.modalEdges = [];
	store.current = store.hidden;
	store.listeners.clear();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

const render = async (visible: boolean, onHidden?: () => void) => {
	await act(async () =>
		root.render(
			<Sheet
				visible={visible}
				onClose={() => {}}
				onHidden={onHidden}
				title="Model"
				detent="full"
			>
				<p>rows</p>
			</Sheet>,
		),
	);
};
const spacer = () => host.nodes.get(SURFACE.sheetKeyboardSpacer);

const modalFalseBlips = (edges: boolean[]): number => {
	let blips = 0;
	for (let i = 0; i < edges.length; i += 1) {
		if (edges[i] === false && edges.slice(i + 1).includes(true)) blips += 1;
	}
	return blips;
};

describe("Sheet: the keyboard frame through a close (real useModalExit)", () => {
	it("keeps lift frozen through an exit with no withdrawal frame and clears it at onHidden", async () => {
		const onHidden = vi.fn();
		await render(true, onHidden);
		await act(async () =>
			store.emit({ visible: true, overlap: 336, duration: 250 }),
		);
		expect(spacer()).toBeDefined();
		const frozenStyle = JSON.stringify(spacer()?.props.style);

		await render(false, onHidden);
		/* Exit is running: Modal stays shown, lift stays frozen, caller's
		 *  onHidden has not fired. */
		expect(spacer()).toBeDefined();
		expect(onHidden).not.toHaveBeenCalled();
		expect(host.exitDone).not.toBeNull();
		await act(async () => undefined);
		expect(spacer()).toBeDefined();
		expect(JSON.stringify(spacer()?.props.style)).toBe(frozenStyle);
		expect(onHidden).not.toHaveBeenCalled();
		if (!baseline) {
			expect(store.listeners.size).toBe(0);
			expect(host.modalEdges).toEqual([true]);
		}

		/* Let the modal really go: `onHidden` drops the lift and forwards the
		 *  caller's own onHidden ONCE, after `<Modal>` went `visible=false`. */
		await act(async () => host.exitDone?.());
		expect(spacer()).toBeUndefined();
		expect(store.listeners.size).toBe(0);
		expect(onHidden).toHaveBeenCalledTimes(1);
		if (!baseline) expect(host.modalEdges).toEqual([true, false]);
	});

	it("does not act after the sheet unmounts mid-exit", async () => {
		const onHidden = vi.fn();
		await render(true, onHidden);
		await act(async () =>
			store.emit({ visible: true, overlap: 336, duration: 250 }),
		);
		await render(false, onHidden);
		const done = host.exitDone;
		expect(done).not.toBeNull();
		/* Variant unsubscribes keyboard frames for the exit; baseline kept its
		 *  owned-keyboard withdrawal subscription alive (1). */
		expect(store.listeners.size).toBe(baseline ? 1 : 0);
		await act(async () => root.unmount());
		await act(async () => done?.());
		expect(onHidden).not.toHaveBeenCalled();
		expect(store.listeners.size).toBe(0);
		/* A root for afterEach's unmount; this test already unmounted its own. */
		dom.dispose();
		dom = installDomShim();
		root = createRoot(dom.container as Element);
	});

	it("starts the keyboard hide on the close edge and stops listening during exit", async () => {
		await render(true);
		await act(async () =>
			store.emit({ visible: true, overlap: 336, duration: 250 }),
		);
		expect(host.dismissed).toBe(0);
		host.timingDurations = [];

		await render(false);
		expect(host.dismissed).toBe(1);
		/* `Keyboard.dismiss()` fires while the close is starting, not after exit. */
		expect(host.dismissedWhileListening).toBeGreaterThan(0);
		expect(host.exitDone).not.toBeNull();
		if (!baseline) {
			/* Variant dismisses in useLayoutEffect (still listening then) and
			 *  unsubscribes for the exit — zero keyboard store work during exit. */
			expect(host.dismissedWhileListening).toBe(1);
			expect(store.listeners.size).toBe(0);
			expect(host.timingDurations).toEqual([180, 180]);
		} else {
			expect(store.listeners.size).toBe(1);
		}

		await act(async () => host.exitDone?.());
		expect(host.dismissed).toBe(1);
	});

	it("leaves a keyboard that was already up for another field alone", async () => {
		/* The composer's field already owns it; this sheet is just on top. */
		store.current = { visible: true, overlap: 336, duration: 250 };
		await render(true);
		expect(spacer()).toBeDefined();
		host.timingDurations = [];
		await render(false);
		expect(host.dismissed).toBe(0);
		expect(store.listeners.size).toBe(0);
		if (!baseline) {
			expect(host.timingDurations).toEqual([180, 180]);
			expect(host.modalEdges).toEqual([true]);
			await act(async () => host.exitDone?.());
			expect(host.modalEdges).toEqual([true, false]);
		} else {
			expect(host.timingDurations).toEqual([120, 120]);
		}
		expect(host.exitDone).not.toBeNull();
	});

	it("closes with one native Modal edge and zero keyboard layout animations (A/B)", async () => {
		await render(true);
		await act(async () =>
			store.emit({ visible: true, overlap: 336, duration: 250 }),
		);
		const bodyBefore = JSON.stringify(
			host.nodes.get(SURFACE.sheetBody)?.props.style,
		);
		host.timingDurations = [];
		host.layoutAnimations = [];

		await render(false);
		const exitDuration = host.timingDurations[0] ?? 0;
		const listenersDuringExit = store.listeners.size;
		if (!baseline) {
			/* Token 180 ms `duration.base` slide, pure transform/opacity, frozen lift. */
			expect(host.timingDurations).toEqual([180, 180]);
			expect(host.layoutAnimations).toEqual([]);
			expect(spacer()?.props.style).toEqual({ height: 336 });
			expect(host.modalEdges).toEqual([true]);
		}

		/* Store frames during exit must not relayout an exiting variant sheet. */
		await act(async () =>
			store.emit({ visible: true, overlap: 0, duration: 250 }),
		);
		await act(async () => store.emit(store.hidden));
		const layoutCount = host.layoutAnimations.length;
		const layoutDuration = host.layoutAnimations[0]?.update.duration ?? 0;
		if (!baseline) {
			expect(spacer()?.props.style).toEqual({ height: 336 });
			expect(host.layoutAnimations).toEqual([]);
			expect(
				JSON.stringify(host.nodes.get(SURFACE.sheetBody)?.props.style),
			).toBe(bodyBefore);
			expect(host.timingDurations).toEqual([180, 180]);
		}

		await act(async () => host.exitDone?.());
		expect(spacer()).toBeUndefined();
		expect(store.listeners.size).toBe(0);
		if (!baseline) expect(host.modalEdges).toEqual([true, false]);
		report("sheet.keyboard-withdraw", {
			exitDuration,
			layoutAnimations: layoutCount,
			layoutDuration,
			listenersDuringExit,
			modalFalseBlips: modalFalseBlips(host.modalEdges),
		});
		if (!baseline) expect(modalFalseBlips(host.modalEdges)).toBe(0);
	});
});
