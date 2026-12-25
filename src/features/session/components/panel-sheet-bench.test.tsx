/**
 * Panel-latency benchmark: the shared Sheet's keyboard path and the Change-team
 * sheet.
 *
 * WHAT IT MEASURES — React work per event, not milliseconds. A shared host can
 * run this under load average 100+; counts of host reconciles per parent frame,
 * per keystroke and per keyboard frame are deterministic and say what the user
 * waits for. The wall time is printed beside them, never gated.
 *
 * HOW IT IS DRIVEN. The real `Sheet` and the real `useLiveTeamPicker` /
 * `LiveTeamSheet` run through react-dom (the same reduction
 * `sheet-keyboard.test.tsx` uses). `react-native` is a recorder: every
 * `Pressable` render is one row reconcile, so a count BEHIND the shipped memo
 * boundaries can only go to zero when the production boundary actually holds.
 *
 * A/B: `node scripts/bench/panel-latency-ab.ts` extracts `git archive <base> src`
 * and points `@` at it, so both arms replay these exact scenarios through
 * whichever tree the alias names. The file prints one `[panel-bench]` JSON line
 * per scenario; the variant arm also GATES the reductions (the baseline arm runs
 * with PANEL_BENCH_BASELINE=1, so it only measures).
 */
import { act, Profiler, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* The baseline arm measures the old tree but must not enforce the NEW counts. */
const baseline = process.env.PANEL_BENCH_BASELINE === "1";

import type { CommandAck } from "@/contracts";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const host = vi.hoisted(() => ({
	pressables: 0,
	texts: 0,
	sheetRenders: 0,
	/** The latest props of every host with a testID: the input handlers live here. */
	inputProps: new Map<string, Record<string, unknown>>(),
	layoutAnimations: 0,
	springs: 0,
	timings: 0,
	commits: 0,
	commitMs: 0,
	exiting: false,
	dismissed: 0,
	dismissedWhileListening: -1,
	modalEdges: [] as boolean[],
	finishExit: null as null | (() => void),
	genericHandlers: [] as unknown[],
}));

/** The native keyboard, captured: the REAL keyboard-frame store is driven
 * through the same Keyboard.addListener events the phone delivers (so the store's
 * own event→frame arithmetic and visible-until-didHide rule are part of the
 * measurement, not a stand-in). */
const keyboard = vi.hoisted(() => {
	const listeners = new Map<string, Set<(event: unknown) => void>>();
	return {
		listeners,
		add(event: string, listener: (event: unknown) => void) {
			let set = listeners.get(event);
			if (!set) {
				set = new Set();
				listeners.set(event, set);
			}
			set.add(listener);
			return { remove: () => set?.delete(listener) };
		},
		fire(event: string, payload: unknown) {
			for (const listener of [...(listeners.get(event) ?? [])])
				listener(payload);
		},
	};
});

const showKeyboard = (overlap: number, duration = 250) =>
	keyboard.fire("keyboardWillChangeFrame", {
		duration,
		endCoordinates: { height: overlap, screenY: 844 - overlap },
	});
const hideKeyboard = () => keyboard.fire("keyboardDidHide", undefined);

vi.mock("react-native-reanimated", async () => {
	const { reanimatedModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	const base = reanimatedModuleMock();
	return {
		...base,
		default: base.default,
		useSharedValue: base.useSharedValue,
		useAnimatedStyle: base.useAnimatedStyle,
		runOnJS: base.runOnJS,
		withSpring: (toValue: unknown) => {
			host.springs += 1;
			return toValue;
		},
		withTiming: (toValue: unknown) => {
			host.timings += 1;
			return toValue;
		},
	};
});
vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});
/* Self-contained mock (no `@/` imports): records `useGenericKeyboardHandler`
 *  registrations into `host.genericHandlers` and leaves `useKeyboardHandler`
 *  inert. Identical in baseline and variant arms. */
vi.mock("react-native-keyboard-controller", () => ({
	__esModule: true,
	KeyboardProvider: ({ children }: { children?: ReactNode }) =>
		children ?? null,
	useKeyboardHandler: () => {},
	useGenericKeyboardHandler: (handlers: unknown) => {
		host.genericHandlers.push(handlers);
	},
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	const recorder = (kind: string) =>
		function Recorded(props: Record<string, unknown>) {
			const testID = props.testID as string | undefined;
			if (testID !== undefined) host.inputProps.set(testID, props);
			if (kind === "Pressable") host.pressables += 1;
			if (kind === "Text") host.texts += 1;
			const children =
				typeof props.children === "function"
					? (props.children as (s: { pressed: boolean }) => ReactNode)({
							pressed: false,
						})
					: (props.children as ReactNode);
			return React.createElement(
				kind === "Text" ? "span" : "div",
				null,
				children,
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
			timing: () => ({ start: () => {}, stop: () => {} }),
			parallel: () => ({
				start: (cb?: () => void) => {
					host.finishExit = cb ?? null;
				},
				stop: () => {},
			}),
		},
		Easing: { bezier: () => () => 0 },
		findNodeHandle: () => null,
		LayoutAnimation: {
			configureNext: () => {
				host.layoutAnimations += 1;
			},
			Types: { keyboard: "keyboard", easeInEaseOut: "easeInEaseOut" },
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
		Keyboard: {
			addListener: (event: string, listener: (e: unknown) => void) =>
				keyboard.add(event, listener),
			dismiss: () => {
				if (host.dismissed === 0) {
					let listening = 0;
					for (const set of keyboard.listeners.values()) listening += set.size;
					host.dismissedWhileListening = listening;
				}
				host.dismissed += 1;
			},
		},
		Dimensions: { get: () => ({ width: 390, height: 844 }) },
		Platform: {
			OS: "ios",
			select: (o: Record<string, unknown>) => o.ios ?? o.default,
		},
		Pressable: recorder("Pressable"),
		ScrollView: recorder("ScrollView"),
		Text: recorder("Text"),
		TextInput: recorder("TextInput"),
		View: recorder("View"),
		useWindowDimensions: () => ({ width: 390, height: 844 }),
	};
});
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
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
/* REAL `useModalExit` (`@/ui/modal-exit`) in both arms: the baseline arm measures
 *  its real exit (with `visible` blip) and the variant arm its real single-edge
 *  exit. */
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
const { SURFACE, CONTROL } = await import("@/ui/a11y");
const { useLiveTeamPicker } = await import(
	"@/features/session/components/live-team-picker"
);

type Owner = NonNullable<Parameters<typeof useLiveTeamPicker>[0]>;

const accepted: CommandAck = {
	ok: true,
	detail: "Accepted",
	refused: false,
	tone: "success",
};

const TEAM_COUNT = 40;
const teams = Array.from({ length: TEAM_COUNT }, (_, index) => ({
	name: `team-${index}`,
	label: `Team ${index}`,
}));

const owner = (): Owner => ({
	scope: { revision: 1, tunnelId: "local", sessionId: "s1" },
	client: {
		command: async () => accepted,
		startTargets: async () => ({ degraded: false, teams, agents: [] }),
	} as unknown as Owner["client"],
	pid: 1,
	kind: "session",
	frame: { team: "" },
	read: () => ({ team: "" }),
});

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

const reset = () => {
	host.pressables = 0;
	host.texts = 0;
	host.sheetRenders = 0;
	host.layoutAnimations = 0;
	host.springs = 0;
	host.timings = 0;
	host.commits = 0;
	host.commitMs = 0;
	host.dismissed = 0;
	host.dismissedWhileListening = -1;
	host.modalEdges = [];
	host.finishExit = null;
};

beforeEach(() => {
	reset();
	host.inputProps.clear();
	host.genericHandlers = [];
	keyboard.listeners.clear();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

const report = (tag: string, metrics: Record<string, number | string>) => {
	console.info(`[panel-bench] ${JSON.stringify({ tag, ...metrics })}`);
};

describe("panel latency bench", () => {
	it("bench: fixed sheet, keyboard frames", async () => {
		let probeRenders = 0;
		function Probe() {
			probeRenders += 1;
			return null;
		}
		const tree = (
			<Profiler
				id="sheet"
				onRender={(_id, _phase, duration) => {
					host.commits += 1;
					host.commitMs += duration;
				}}
			>
				<Sheet visible onClose={() => {}} title="Model" detent="full">
					<Probe />
				</Sheet>
			</Profiler>
		);
		await act(async () => root.render(tree));
		reset();
		probeRenders = 0;

		const started = performance.now();
		// An interactive keyboard dismissal: visible stays true, the overlap
		// travels from 336 pt to 0 in 21 native frames, then didHide lands.
		for (let step = 0; step <= 20; step += 1) {
			await act(async () => showKeyboard(Math.round(336 * (1 - step / 20))));
		}
		await act(async () => hideKeyboard());
		const wallMs = Math.round(performance.now() - started);
		report("sheet.keyboard-frames", {
			commits: host.commits,
			probeRenders,
			layoutAnimations: host.layoutAnimations,
			springs: host.springs,
			timings: host.timings,
			wallMs,
		});
		if (!baseline) {
			/* Shared-value fallback: at most two coarse `keyboardShown` flips (overlap
			 *  >0 at first frame, 0 at last), NO LayoutAnimation, NO spring/timing. */
			expect(host.layoutAnimations).toBe(0);
			expect(host.springs).toBe(0);
			expect(host.timings).toBe(0);
			expect(host.commits).toBeLessThanOrEqual(3);
		}
	});

	it("bench: resizable sheet, keyboard hide tail", async () => {
		function Probe() {
			return null;
		}
		const tree = (visible: boolean) => (
			<Profiler
				id="sheet"
				onRender={() => {
					host.commits += 1;
				}}
			>
				<Sheet
					visible={visible}
					onClose={() => {}}
					title="Ask"
					detent="full"
					resizable
					resizeKey="bench"
				>
					<Probe />
				</Sheet>
			</Profiler>
		);
		await act(async () => root.render(tree(true)));
		await act(async () => showKeyboard(336));
		reset();
		await act(async () => hideKeyboard());
		report("sheet.keyboard-hide", {
			commits: host.commits,
			springs: host.springs,
			timings: host.timings,
			layoutAnimations: host.layoutAnimations,
		});
		if (!baseline) {
			/* Direct shared-value assignment on the store's `didHide` snap: NO
			 * spring or timing tail and NO LayoutAnimation after the keyboard left. */
			expect(host.springs).toBe(0);
			expect(host.timings).toBe(0);
			expect(host.layoutAnimations).toBe(0);
		}
		void tree;
	});

	it("bench: Change-team sheet — parent session frame", async () => {
		let picker!: ReturnType<typeof useLiveTeamPicker>;
		const ownerValue = owner();
		function Host({ tick }: { tick: number }) {
			void tick; // the changing prop IS the parent frame
			picker = useLiveTeamPicker(ownerValue);
			return picker.sheet;
		}
		await act(async () => root.render(<Host tick={0} />));
		await act(async () => {
			picker.row?.onPress();
		});
		// The roster read settles.
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => root.render(<Host tick={1} />));
		reset();
		const frames = 20;
		const started = performance.now();
		for (let tick = 2; tick < 2 + frames; tick += 1) {
			await act(async () => root.render(<Host tick={tick} />));
		}
		const wallMs = Math.round(performance.now() - started);
		report("team.parent-frame", {
			frames,
			pressableRenders: host.pressables,
			perFrame: host.pressables / frames,
			wallMs,
		});
		if (!baseline) expect(host.pressables).toBe(0);
	});

	it("bench: Change-team sheet — one search keystroke", async () => {
		let picker!: ReturnType<typeof useLiveTeamPicker>;
		const ownerValue = owner();
		function Host({ tick }: { tick: number }) {
			void tick; // the changing prop IS the parent frame
			picker = useLiveTeamPicker(ownerValue);
			return picker.sheet;
		}
		await act(async () => root.render(<Host tick={0} />));
		await act(async () => {
			picker.row?.onPress();
		});
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => root.render(<Host tick={1} />));
		reset();
		const search = host.inputProps.get(CONTROL.liveTeamSearch);
		if (typeof search?.onChangeText !== "function")
			throw new Error("no live-team search field");
		const onChangeText = search.onChangeText as (text: string) => void;
		const started = performance.now();
		for (const query of ["t", "te", "tea", "team", "team 1"]) {
			await act(async () => onChangeText(query));
		}
		const wallMs = Math.round(performance.now() - started);
		report("team.keystroke", {
			keystrokes: 5,
			pressableRenders: host.pressables,
			perKeystroke: host.pressables / 5,
			wallMs,
		});
		/* Rows whose drawn props did not change are not reconciled: the old
		 * count was 186 (37.2/keystroke) — this is the small chrome only. */
		if (!baseline) expect(host.pressables).toBeLessThanOrEqual(15);
	});

	it("bench: Sheet body content size change — fixed vs resizable", async () => {
		await act(async () =>
			root.render(
				<Profiler
					id="sheet"
					onRender={() => {
						host.commits += 1;
					}}
				>
					<Sheet visible onClose={() => {}} title="Model" detent="full">
						<p>rows</p>
					</Sheet>
				</Profiler>,
			),
		);
		reset();
		const body = host.inputProps.get(SURFACE.sheetBody);
		const onContentSizeChange = body?.onContentSizeChange as
			| ((width: number, height: number) => void)
			| undefined;
		if (typeof onContentSizeChange !== "function")
			throw new Error("no sheet body content-size handler");
		await act(async () => onContentSizeChange(390, 400));
		await act(async () => onContentSizeChange(390, 420));
		report("sheet.content-size-fixed", { commits: host.commits });
		if (!baseline) expect(host.commits).toBe(0);
	});

	it("bench: duplicate keyboard frame is a no-op", async () => {
		await act(async () =>
			root.render(
				<Profiler
					id="sheet"
					onRender={() => {
						host.commits += 1;
					}}
				>
					<Sheet visible onClose={() => {}} title="Model" detent="full">
						<p>rows</p>
					</Sheet>
				</Profiler>,
			),
		);
		await act(async () => showKeyboard(336));
		reset();
		await act(async () => showKeyboard(336));
		report("sheet.duplicate-frame", {
			commits: host.commits,
			layoutAnimations: host.layoutAnimations,
		});
		if (!baseline) {
			expect(host.commits).toBe(0);
			expect(host.layoutAnimations).toBe(0);
		}
	});

	it("bench: closing with the keyboard up starts the dismissal now", async () => {
		await act(async () =>
			root.render(
				<Sheet visible onClose={() => {}} title="Model" detent="full">
					<p>rows</p>
				</Sheet>,
			),
		);
		await act(async () => showKeyboard(336));
		reset();
		await act(async () =>
			root.render(
				<Sheet visible={false} onClose={() => {}} title="Model" detent="full">
					<p>rows</p>
				</Sheet>,
			),
		);
		const countListeners = () => {
			let listening = 0;
			for (const set of keyboard.listeners.values()) listening += set.size;
			return listening;
		};
		const listenersAfterClose = countListeners();
		const edgesDuringClose = [...host.modalEdges];
		if (host.finishExit) {
			const done = host.finishExit;
			host.finishExit = null;
			await act(async () => done());
		}
		let blips = 0;
		for (let i = 0; i < host.modalEdges.length; i += 1) {
			if (
				host.modalEdges[i] === false &&
				host.modalEdges.slice(i + 1).includes(true)
			)
				blips += 1;
		}
		report("sheet.close-keyboard", {
			dismissed: host.dismissed,
			dismissedWhileListening: host.dismissedWhileListening,
			listenersAfterClose,
			modalFalseBlips: blips,
			closeEdgesCommitted: edgesDuringClose.length,
		});
		if (!baseline) {
			expect(host.dismissed).toBe(1);
			/* Dismissed on the close edge while still listening, then unsubscribed
			 * for the exit, ONE `true→false` Modal edge (0 edges recorded during the
			 * close itself and 1 false blip-free edge after `finishExit`). */
			expect(host.dismissedWhileListening).toBeGreaterThan(0);
			expect(listenersAfterClose).toBe(0);
			expect(edgesDuringClose).toEqual([]);
			expect(host.modalEdges).toEqual([false]);
			expect(blips).toBe(0);
		}
	});
});
