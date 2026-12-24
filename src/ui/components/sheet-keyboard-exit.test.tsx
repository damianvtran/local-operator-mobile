/**
 * The keyboard frame ACROSS A CLOSE, through the REAL `useModalExit`.
 *
 * A pick closes with its own keyboard up, so the sheet calls `Keyboard.dismiss`
 * and keeps the frame subscription through the exit: the OS hide frame drives
 * the lift on its curve and duration, while the pre-close keyboard snapshot
 * keeps the cap, inset and chrome frozen (review R1-m1: the surface must not
 * fall down behind the still-open keyboard). A borrowed keyboard or no keyboard
 * still stops listening at `visible=false` and keeps the frozen frame through
 * the exit. The final clear rides `useModalExit`'s `onHidden` — its one reliable
 * "the Modal let go" moment. This file drives that hook for real
 * (sheet-keyboard.test.tsx mocks it, so it cannot see this bug).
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
		Modal: (p: { visible: boolean; children?: ReactNode }) =>
			p.visible ? React.createElement(React.Fragment, null, p.children) : null,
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

describe("Sheet: the keyboard frame through a close (real useModalExit)", () => {
	it("keeps the pre-close frame through an exit with no withdrawal frame", async () => {
		const onHidden = vi.fn();
		await render(true, onHidden);
		await act(async () =>
			store.emit({ visible: true, overlap: 336, duration: 250 }),
		);
		expect(spacer()).toBeDefined();

		await render(false, onHidden);
		/* The close commit: useModalExit's effect has not set `exiting` yet. The
		 * frame must survive it (the old `visible || exiting` clear dropped it
		 * right here). */
		expect(spacer()).toBeDefined();
		expect(onHidden).not.toHaveBeenCalled();

		/* The exit animation is still running: still frozen. */
		await act(async () => undefined);
		expect(spacer()).toBeDefined();
		expect(onHidden).not.toHaveBeenCalled();

		/* Let the modal really go: its `onHidden` is the clear — and the caller's
		 * own onHidden is still called, once, at that same moment (the wrapper
		 * must not swallow it). */
		expect(host.exitDone).not.toBeNull();
		await act(async () => host.exitDone?.());
		expect(spacer()).toBeUndefined();
		expect(store.listeners.size).toBe(0);
		expect(onHidden).toHaveBeenCalledTimes(1);
	});

	it("does not act after the sheet unmounts mid-exit", async () => {
		/* Observable facts, not a React warning string: React 19 no longer emits
		 * the setState-after-unmount warning this test used to grep for. */
		const onHidden = vi.fn();
		await render(true, onHidden);
		await act(async () =>
			store.emit({ visible: true, overlap: 336, duration: 250 }),
		);
		await render(false, onHidden);
		const done = host.exitDone;
		expect(done).not.toBeNull();
		/* The owned keyboard's withdrawal is still driven through this
		 * subscription until the exit completes. */
		expect(store.listeners.size).toBe(baseline ? 0 : 1);
		await act(async () => root.unmount());
		/* The unsubscribed exit can still call its completion; nothing may act:
		 * the caller's onHidden is not invoked, and no listener comes back. */
		await act(async () => done?.());
		expect(onHidden).not.toHaveBeenCalled();
		expect(store.listeners.size).toBe(0);
		/* A root for afterEach's unmount; this test already unmounted its own. */
		dom.dispose();
		dom = installDomShim();
		root = createRoot(dom.container as Element);
	});

	it("starts the keyboard hide with the close and keeps following its withdrawal", async () => {
		await render(true);
		await act(async () =>
			store.emit({ visible: true, overlap: 336, duration: 250 }),
		);
		expect(host.dismissed).toBe(0);

		await render(false);
		/* useModalExit still owns the Modal for the exit. The keyboard need not
		 * wait for it: put it down with the close so both transitions overlap. */
		expect(host.dismissed).toBe(1);
		/* ...and stay subscribed so the OS's hide frame can drive the surface. */
		expect(host.dismissedWhileListening).toBe(baseline ? 0 : 1);
		expect(store.listeners.size).toBe(baseline ? 0 : 1);
		expect(host.exitDone).not.toBeNull();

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
		expect(host.timingDurations).toEqual([120, 120]);
		expect(host.exitDone).not.toBeNull();
	});

	it("rides the OS keyboard withdrawal on its own curve and lands with it", async () => {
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
		if (!baseline) {
			/* The exit is the keyboard's length, not the generic 120 ms close. */
			expect(host.timingDurations).toEqual([250, 250]);
			expect(host.layoutAnimations).toEqual([]);
			expect(spacer()?.props.style).toEqual({ height: 336 });
		}

		/* iOS's hide `willChangeFrame`: overlap 0, visible still true. The lift
		 * follows the OS frame on its curve and over its duration. */
		await act(async () =>
			store.emit({ visible: true, overlap: 0, duration: 250 }),
		);
		const liftAfterWithdrawal = (
			spacer()?.props.style as { height?: number } | undefined
		)?.height;
		const withdrawalLayouts = host.layoutAnimations.length;
		const withdrawalDuration = host.layoutAnimations[0]?.duration ?? 0;
		report("sheet.keyboard-withdraw", {
			exitDuration,
			withdrawalLayouts,
			withdrawalDuration,
			liftAfterWithdrawal: liftAfterWithdrawal ?? -1,
		});
		if (!baseline) {
			expect(spacer()?.props.style).toEqual({ height: 0 });
			expect(host.layoutAnimations).toEqual([
				{ duration: 250, update: { duration: 250, type: "keyboard" } },
			]);
			/* The cap, inset and chrome stay on the pre-close snapshot: only the
			 * spacer travelled, so the surface did not grow while leaving. */
			expect(
				JSON.stringify(host.nodes.get(SURFACE.sheetBody)?.props.style),
			).toBe(bodyBefore);
		}

		/* didHide is not a second layout or a second animation: the hide frame
		 * already landed the lift, and the exit's own completion clears. */
		await act(async () => store.emit(store.hidden));
		if (!baseline) {
			expect(host.layoutAnimations).toHaveLength(1);
			expect(
				JSON.stringify(host.nodes.get(SURFACE.sheetBody)?.props.style),
			).toBe(bodyBefore);
			expect(host.timingDurations).toEqual([250, 250]);
		}

		await act(async () => host.exitDone?.());
		expect(spacer()).toBeUndefined();
		expect(store.listeners.size).toBe(0);
	});
});
