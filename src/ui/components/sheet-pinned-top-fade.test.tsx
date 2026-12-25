/**
 * `Sheet.pinnedTopFade`: the additive opt-in that keeps the 24 px top gradient
 * from painting over sticky section headers (ModelSheet passes `false`). The
 * default stays `true`, so every existing caller and the generic pinned-region
 * fade are unchanged. Kept in its own file so the model-picker diff does not
 * collide with the keyboard-sheet tests maintained on another branch.
 *
 * Mounts the REAL `Sheet` through react-dom; `react-native` is reduced to
 * recording hosts (see `sheet-keyboard.test.tsx` for the full harness notes).
 */
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardFrame } from "@/features/session/keyboard-frame";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/* `Sheet` imports reanimated and gesture-handler; Node has neither (see the
 * shared reduction's own note). */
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
/* `Sheet` also reads `useGenericKeyboardHandler` (merged from #562): unmocked,
 * its externalized CJS entry `require`s raw Flow `react-native`, which Node
 * parses natively and rejects on Flow `typeof` syntax. */
vi.mock("react-native-keyboard-controller", async () => {
	const { keyboardControllerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return keyboardControllerModuleMock();
});

const WINDOW = { width: 390, height: 844 };
const INSETS = { top: 47, bottom: 34, left: 0, right: 0 };

type Rec = { props: Record<string, unknown>; path: string[] };
const host = vi.hoisted(() => ({
	nodes: new Map<string, Rec>(),
	platform: "ios" as string,
	layoutAnimations: [] as { duration: number; type: string }[],
	/* What `useModalExit` reports: true while a closed sheet's exit runs. */
	exiting: false,
	/* Every ScrollView's latest props, keyed or not (the slash sheet's nested
	 *  list has no testID). */
	scrollViews: [] as Record<string, unknown>[],
	/* The virtualised model list's latest props (keyed by SURFACE.modelList). */
	sectionList: {} as Record<string, unknown>,
	/* Selectors handed to the frecency ledger by a pick. */
	remembered: [] as string[],
	/* The in-memory recents ledger the picker reads (`useModelRecents`). */
	recents: [] as { selector: string; count: number; lastUsedAt: number }[],
	/* The window the sheet measures its detent cap against. */
	window: { width: 390, height: 844 },
	/* The latest `onHidden` handed to the mocked `useModalExit` (the Sheet's
	 * wrapper), so a test can land the end of the exit. */
	onHidden: null as null | (() => void),
}));

/** #216's keyboard store, controllable: same exports, same contract. */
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
vi.mock("@/features/session/keyboard-frame", async () => {
	/* The REAL event→frame arithmetic, so the Android case below is fed what
	 *  the store would make of a resizing window's event. */
	const actual = await vi.importActual<
		typeof import("@/features/session/keyboard-frame")
	>("@/features/session/keyboard-frame");
	return {
		KEYBOARD_HIDDEN: store.hidden,
		keyboardFrameFrom: actual.keyboardFrameFrom,
		subscribeKeyboardFrame: (listener: (f: KeyboardFrame) => void) => {
			store.listeners.add(listener);
			return () => {
				store.listeners.delete(listener);
			};
		},
		keyboardFrameNow: () => store.current,
	};
});

vi.mock("react-native", async () => {
	const React = await import("react");
	const Path = React.createContext<string[]>([]);
	/** A host that renders its children and records its props under a key. */
	const recorder = (kind: string) =>
		function Recorded(props: Record<string, unknown>) {
			const path = React.useContext(Path);
			const key =
				(props.testID as string | undefined) ??
				(props.role === "dialog" ? "dialog" : undefined);
			React.useLayoutEffect(() => {
				if (key === undefined) return;
				host.nodes.set(key, { props, path });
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
				{ value: key === undefined ? path : [...path, key] },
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
	const done = { start: (cb?: () => void) => cb?.() };
	const ScrollRecorder = recorder("ScrollView");
	return {
		AccessibilityInfo: { setAccessibilityFocus: () => {} },
		Animated: {
			View: recorder("View"),
			Value,
			timing: () => done,
			parallel: () => done,
		},
		Easing: { bezier: () => () => 0 },
		findNodeHandle: () => null,
		LayoutAnimation: {
			configureNext: (c: { update: { duration: number; type: string } }) => {
				host.layoutAnimations.push(c.update);
			},
			Types: { keyboard: "keyboard", easeInEaseOut: "easeInEaseOut" },
		},
		Keyboard: { dismiss: () => {} },
		Modal: (p: { visible: boolean; children?: ReactNode }) =>
			p.visible ? React.createElement(React.Fragment, null, p.children) : null,
		Platform: {
			get OS() {
				return host.platform;
			},
			select: (o: Record<string, unknown>) => o[host.platform] ?? o.default,
		},
		Pressable: recorder("Pressable"),
		ScrollView: (props: Record<string, unknown>) => {
			host.scrollViews.push(props);
			return React.createElement(ScrollRecorder, props);
		},
		Text: recorder("Text"),
		TextInput: recorder("TextInput"),
		View: recorder("View"),
		SectionList: (props: Record<string, unknown>) => {
			host.sectionList = props;
			const sections =
				(props.sections as {
					kind?: string;
					title: string;
					data: unknown[];
				}[]) ?? [];
			const renderItem = props.renderItem as (info: {
				item: unknown;
				index: number;
				section: unknown;
			}) => ReactNode;
			const renderSectionHeader = props.renderSectionHeader as
				| ((info: { section: unknown }) => ReactNode)
				| undefined;
			const keyExtractor = props.keyExtractor as
				| ((item: unknown, index: number) => string)
				| undefined;
			const slot = (value: unknown): ReactNode => {
				if (value === null || value === undefined) return null;
				if (typeof value === "function")
					return React.createElement(value as () => ReactNode);
				return value as ReactNode;
			};
			const Renderer = recorder("SectionList");
			return React.createElement(
				Renderer,
				props,
				slot(props.ListHeaderComponent),
				...sections.flatMap((section, si) => [
					renderSectionHeader
						? React.createElement(
								React.Fragment,
								{ key: `h-${si}-${section.title}` },
								renderSectionHeader({ section }),
							)
						: null,
					...section.data.map((item, index) =>
						React.createElement(
							React.Fragment,
							{ key: keyExtractor ? keyExtractor(item, index) : index },
							renderItem({ item, index, section }),
						),
					),
				]),
				slot(props.ListFooterComponent),
			);
		},
		useWindowDimensions: () => host.window,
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
vi.mock("lucide-react-native", () => ({ X: () => null, Folder: () => null }));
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
/* The sheet's column: recorded under `column` so a test can fire its onLayout. */
vi.mock("@/ui/direction", async () => {
	const React = await import("react");
	const { View } = await import("react-native");
	return {
		DirectionView: (p: Record<string, unknown>) =>
			React.createElement(View, { ...p, testID: "column" }),
		/* The run-settings sheet's section headings (`SectionHeader`) read it. */
		useDirection: () => "ltr",
		/* Its summary line states the page's base; `{}` on an LTR page. */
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
vi.mock("@/ui/modal-exit", () => ({
	createTransitionTick: () => () => {},
	exitPointerEvents: () => "auto",
	useModalExit: (input: { onHidden?: () => void }) => {
		host.onHidden = input.onHidden ?? null;
		return host.exiting;
	},
}));
vi.mock("@/ui/components/input", async () => {
	const { TextInput } = await import("react-native");
	return { Input: TextInput };
});
/* Leaves the picker draws that this contract does not read. The barrel is
 *  narrowed to `Sheet` because it re-exports every kit component (and with
 *  them reanimated's native worklets, which do not load in Node). */
vi.mock("@/ui/components/alert", async () => {
	const React = await import("react");
	return {
		Alert: (props: { children?: ReactNode }) =>
			React.createElement("span", { "data-alert": "error" }, props.children),
	};
});
vi.mock("@/ui/components/badge", () => ({ Badge: () => null }));
vi.mock("@/ui/components/button", () => ({ Button: () => null }));
vi.mock("@/ui/components", async () => ({
	Sheet: (await import("./sheet")).Sheet,
}));
/* The recents ledger reaches device storage; its arithmetic is covered by
 *  `model-recents.test.ts`, so this harness keeps the ledger in memory and
 *  re-ranks it with the REAL `recordModelUse` on a pick. */
vi.mock("@/features/session/model-recents", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/features/session/model-recents")>();
	return {
		...actual,
		rememberModelSelection: async (selector: string) => {
			host.remembered.push(selector);
			host.recents = actual.recordModelUse(host.recents, selector, Date.now());
		},
		useModelRecents: () => host.recents,
	};
});

const { Sheet } = await import("./sheet");
const { SURFACE } = await import("@/ui/a11y");

const node = (key: string) => host.nodes.get(key);
/** Fire the native layout the sheet measures its chrome from. */
const layout = (key: string, height: number) =>
	act(() => {
		(node(key)?.props.onLayout as (e: unknown) => void)?.({
			nativeEvent: { layout: { height, width: WINDOW.width } },
		});
	});
let dom: DomShim;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	host.nodes.clear();
	host.platform = "ios";
	host.layoutAnimations = [];
	host.exiting = false;
	host.onHidden = null;
	host.scrollViews = [];
	host.sectionList = {};
	host.remembered = [];
	host.recents = [];
	host.window = { width: 390, height: 844 };
	store.current = store.hidden;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

/** The title row's seed (`CHROME_SEED_HEADER`): it has no testID, so its
 *  onLayout is never fired here and the sheet spends the seed. */
const TITLE_ROW = 64;
const PINNED = 56;
const mountSheet = async (
	pinned?: ReactNode,
	visible = true,
	pinnedTopFade?: boolean,
) => {
	await act(async () =>
		root.render(
			<Sheet
				visible={visible}
				onClose={() => {}}
				title="Model"
				detent="full"
				pinned={pinned}
				pinnedTopFade={pinnedTopFade}
			>
				<p>rows</p>
			</Sheet>,
		),
	);
};
const scrollBody = (y: number) =>
	act(() =>
		(node(SURFACE.sheetBody)?.props.onScroll as (e: unknown) => void)?.({
			nativeEvent: { contentOffset: { y } },
		}),
	);

describe("Sheet pinnedTopFade", () => {
	it("paints the top pinned-region fade by default and for pinnedTopFade={true}", async () => {
		for (const option of [undefined, true] as const) {
			await mountSheet(<p>search</p>, true, option);
			await layout(SURFACE.sheetPinned, PINNED);
			expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
			await scrollBody(40);
			const fade = node(SURFACE.sheetPinnedFade)?.props.style as {
				top?: number;
			};
			expect(fade?.top).toBe(TITLE_ROW + PINNED);
			await scrollBody(0);
			expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
			await mountSheet(undefined, false);
		}
	});

	it("suppresses only the top fade when pinnedTopFade={false}, even past the y > 1 threshold", async () => {
		await mountSheet(<p>search</p>, true, false);
		await layout(SURFACE.sheetPinned, PINNED);
		await scrollBody(40);
		expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
		await scrollBody(2);
		expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
		/* The pinned slot and hairline are untouched. */
		expect(node(SURFACE.sheetPinned)?.props.className).toContain(
			"border-hairline",
		);
	});
});
