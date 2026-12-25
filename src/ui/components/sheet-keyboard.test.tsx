/**
 * TestFlight 1295 (operator, iPhone): "The model search doesn't properly work on
 * mobile, the search input doesn't move up with the keyboard so I can't see
 * what I'm typing or what the matched options are".
 *
 * The cause: `Sheet` lives in a native `Modal`, which is not resized for the
 * keyboard, and the sheet had no keyboard handling at all — its cap assumed the
 * column shrinks with the keyboard, which only the web does. These tests mount
 * the REAL `Sheet` (and the real `RunSettingsPicker`) through react-dom and drive the
 * keyboard through #216's keyboard store, the one boundary that is native.
 *
 * `react-native` is reduced to recording hosts: every kit node registers its
 * latest props and its ancestry under a key (its `testID`, or `dialog` for the
 * surface), so a test reads the geometry the sheet ASKED for — the spacer's
 * height, the body's `maxHeight` — and where a node sits in the tree. Layout
 * itself is native and is not what these assert.
 */
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelEntry } from "@/contracts";
import type { HomeModelRow } from "@/features/home/home-defaults";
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

const WINDOW = { width: 390, height: 844 };
const INSETS = { top: 47, bottom: 34, left: 0, right: 0 };
const KEYBOARD = 336;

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
	const { Pressable, Text } = await import("react-native");
	return {
		/* The real Alert renders its one remedy through `Button`; this reduction
		 *  must keep the action's testID and press handler visible so a rendered
		 *  test can find the Retry button (code review round 1 R1-M1). */
		Alert: (props: {
			children?: ReactNode;
			severity?: string;
			action?: { label: string; onPress?: () => void; testID?: string };
		}) =>
			React.createElement(
				"span",
				{ "data-alert": props.severity ?? "error" },
				props.children,
				props.action
					? React.createElement(
							Pressable,
							{
								testID: props.action.testID,
								accessibilityLabel: props.action.label,
								onPress: props.action.onPress,
							},
							React.createElement(Text, null, props.action.label),
						)
					: null,
			),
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
const { SURFACE, CONTROL } = await import("@/ui/a11y");
const { RunSettingsPicker } = await import("@/features/home/home-pickers");
const { SessionRunSettingsSheet } = await import(
	"@/features/session/components/model-sheet"
);
const { modelOptionId } = await import("@/ui/a11y");
const { MODEL_SEARCH_THRESHOLD } = await import(
	"@/features/home/picker-search-threshold"
);

const node = (key: string) => host.nodes.get(key);
/** The rendered text under a DOM-shim node (recurses through text nodes). */
const domText = (n: unknown): string => {
	const entry = n as {
		nodeType?: number;
		nodeValue?: string | null;
		textContent?: string | null;
		childNodes?: unknown[];
	};
	if (typeof entry.textContent === "string" && entry.textContent !== "")
		return entry.textContent;
	if (entry.nodeType === 3) return entry.nodeValue ?? "";
	return (entry.childNodes ?? []).map(domText).join(" ");
};
const spacerHeight = () =>
	(node(SURFACE.sheetKeyboardSpacer)?.props.style as { height?: number })
		?.height ?? 0;
const bodyPadding = () =>
	(
		node(SURFACE.sheetBody)?.props.contentContainerStyle as
			| { paddingBottom?: number }
			| undefined
	)?.paddingBottom ??
	(
		node(SURFACE.sheetBody)?.props.style as
			| { paddingBottom?: number }
			| undefined
	)?.paddingBottom ??
	/** List-mode body: the gutter moved into the SectionList's content container. */
	(
		host.sectionList.contentContainerStyle as
			| { paddingBottom?: number }
			| undefined
	)?.paddingBottom;
const bodyMinHeight = () =>
	(node(SURFACE.sheetBody)?.props.style as { minHeight?: number } | undefined)
		?.minHeight;
const bodyMaxHeight = () =>
	(node(SURFACE.sheetBody)?.props.style as { maxHeight?: number } | undefined)
		?.maxHeight;
/** Fire the native layout the sheet measures its chrome from. */
const layout = (key: string, height: number) =>
	act(() => {
		(node(key)?.props.onLayout as (e: unknown) => void)?.({
			nativeEvent: { layout: { height, width: WINDOW.width } },
		});
	});
const showKeyboard = (overlap = KEYBOARD) =>
	act(() =>
		store.emit({ visible: true, overlap, duration: 250 } as KeyboardFrame),
	);
const hideKeyboard = () => act(() => store.emit(store.hidden));
/** The mocked ScrollView keeps no instance; React 19 hands the Sheet's ref
 *  through as a prop, so a test gives it the one method used. The ref object is
 *  the Sheet's own, so the stub survives the body remounting on a new visit. */
const stubScrollTo = () => {
	const scrollTo = vi.fn();
	const body = node(SURFACE.sheetBody)?.props.ref as { current: unknown };
	body.current = { scrollTo };
	return scrollTo;
};
/** The body's own layout: its viewport height, as native reports it. */
const layoutBody = (viewport: number) =>
	act(() => {
		(node(SURFACE.sheetBody)?.props.onLayout as (e: unknown) => void)?.({
			nativeEvent: { layout: { height: viewport, width: WINDOW.width } },
		});
	});
/** The body's content height. */
const sizeBody = (content: number) =>
	act(() => {
		(
			node(SURFACE.sheetBody)?.props.onContentSizeChange as (
				w: number,
				h: number,
			) => void
		)?.(WINDOW.width, content);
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
const mountSheet = async (pinned?: ReactNode, visible = true) => {
	await act(async () =>
		root.render(
			<Sheet
				visible={visible}
				onClose={() => {}}
				title="Model"
				detent="full"
				pinned={pinned}
			>
				<p>rows</p>
			</Sheet>,
		),
	);
};

describe("Sheet over the software keyboard (TestFlight 1295)", () => {
	it("lifts the surface onto the keyboard and caps it between the safe top and the keyboard top", async () => {
		await mountSheet();
		/* The column fills the Modal's window: a native Modal does not resize. */
		await layout("column", WINDOW.height);
		const keyboardDownCap = bodyMaxHeight();
		expect(keyboardDownCap).toBe(Math.round(WINDOW.height * 0.92) - TITLE_ROW);
		expect(node(SURFACE.sheetKeyboardSpacer)).toBeUndefined();

		await showKeyboard();
		/* The spacer under the bottom-anchored surface IS the lift. */
		expect(spacerHeight()).toBe(KEYBOARD);
		/* Surface = title row + body ≤ window − safe top − keyboard. */
		expect(bodyMaxHeight()).toBe(
			WINDOW.height - INSETS.top - KEYBOARD - TITLE_ROW,
		);
		/* The home-indicator inset is behind the keyboard: not spent. */
		expect(bodyPadding()).toBe(24);
		/* Moved on iOS's own keyboard curve, at the keyboard's duration. */
		expect(host.layoutAnimations).toEqual([
			{ duration: 250, type: "keyboard" },
		]);

		await hideKeyboard();
		expect(node(SURFACE.sheetKeyboardSpacer)).toBeUndefined();
		expect(bodyMaxHeight()).toBe(keyboardDownCap);
		expect(bodyPadding()).toBe(24 + INSETS.bottom);
	});

	it("starts above a keyboard that is already open when it mounts", async () => {
		store.current = { visible: true, overlap: KEYBOARD, duration: 250 };
		await mountSheet();
		expect(spacerHeight()).toBe(KEYBOARD);
	});

	it("spends the pinned region out of the keyboard room too", async () => {
		await mountSheet(<p>search</p>);
		await layout(SURFACE.sheetPinned, PINNED);
		await showKeyboard();
		expect(bodyMaxHeight()).toBe(
			WINDOW.height - INSETS.top - KEYBOARD - TITLE_ROW - PINNED,
		);
	});

	it("holds the cap under a pinned slot so the field does not move as results change (design D2)", async () => {
		await mountSheet(<p>search</p>);
		await layout(SURFACE.sheetPinned, PINNED);
		await showKeyboard();
		const cap = WINDOW.height - INSETS.top - KEYBOARD - TITLE_ROW - PINNED;
		expect(bodyMaxHeight()).toBe(cap);
		expect(bodyMinHeight()).toBe(cap);
	});

	it("keeps hugging its content without a pinned slot", async () => {
		await mountSheet();
		await showKeyboard();
		expect(bodyMaxHeight()).toBeGreaterThan(0);
		expect(bodyMinHeight()).toBeUndefined();
	});

	it("marks the pinned edge with a hairline, and fades rows scrolled under it (design D1)", async () => {
		await mountSheet(<p>search</p>);
		await layout(SURFACE.sheetPinned, PINNED);
		expect(node(SURFACE.sheetPinned)?.props.className).toContain(
			"border-hairline",
		);
		const scroll = (y: number) =>
			act(() =>
				(node(SURFACE.sheetBody)?.props.onScroll as (e: unknown) => void)?.({
					nativeEvent: { contentOffset: { y } },
				}),
			);
		expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
		await scroll(40);
		const fade = node(SURFACE.sheetPinnedFade)?.props.style as {
			top?: number;
		};
		/* Placed at the pinned region's bottom edge (title seed + pinned). */
		expect(fade?.top).toBe(TITLE_ROW + PINNED);
		await scroll(0);
		expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
	});

	it("does not carry the last visit's scroll into a region pinned on the next one (R6-1, the identity picker)", async () => {
		/* The identity picker pins its search only once its list is searchable,
		 *  which can turn on between visits. The body remounts at offset 0 and a
		 *  fresh ScrollView reports its size, never a scroll. */
		await mountSheet();
		const scrollTo = stubScrollTo();
		await layoutBody(400);
		await sizeBody(1200);
		await act(() =>
			(node(SURFACE.sheetBody)?.props.onScroll as (e: unknown) => void)?.({
				nativeEvent: { contentOffset: { y: 200 } },
			}),
		);
		await mountSheet(undefined, false);
		await mountSheet(<p>search</p>);
		await layoutBody(400);
		await sizeBody(1200);
		await layout(SURFACE.sheetPinned, PINNED);
		await layoutBody(400 - PINNED);
		expect(scrollTo).not.toHaveBeenCalled();
		expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
	});

	it("stays on the keyboard through the exit of a sheet closed with the keyboard up (R1-m1)", async () => {
		await mountSheet();
		await showKeyboard();
		expect(spacerHeight()).toBe(KEYBOARD);
		/* A pick closes the sheet; the focused field keeps the keyboard up while
		 *  the Modal stays mounted for the exit. */
		host.exiting = true;
		await mountSheet(undefined, false);
		expect(spacerHeight()).toBe(KEYBOARD);
		/* The exit landed: the frame is dropped with the subscription. */
		host.exiting = false;
		await mountSheet(undefined, false);
		expect(node(SURFACE.sheetKeyboardSpacer)).toBeUndefined();
	});

	it("restores the home-indicator inset with the overlap, not at didHide (R1-n1)", async () => {
		await mountSheet();
		await showKeyboard();
		expect(bodyPadding()).toBe(24);
		/* iOS's hide `willChangeFrame`: overlap 0 while `visible` holds. */
		await act(() =>
			store.emit({ visible: true, overlap: 0, duration: 250 } as KeyboardFrame),
		);
		expect(bodyPadding()).toBe(24 + INSETS.bottom);
	});

	it("does not double-lift on Android when the window already resized for the keyboard", async () => {
		host.platform = "android";
		const { keyboardFrameFrom } = await import(
			"@/features/session/keyboard-frame"
		);
		await mountSheet();
		/* adjustResize that really resized: the column measures the shorter
		 *  window, while `Dimensions` still reports the full one and the event's
		 *  keyboard top sits 336 pt above it — the store's overlap is 336. */
		const resized = WINDOW.height - KEYBOARD;
		await layout("column", resized);
		const frame = keyboardFrameFrom(store.hidden, WINDOW.height, {
			duration: 0,
			endCoordinates: {
				screenX: 0,
				screenY: WINDOW.height - KEYBOARD,
				width: WINDOW.width,
				height: KEYBOARD,
			},
		});
		expect(frame.overlap).toBe(KEYBOARD);
		await act(() => store.emit(frame));
		expect(node(SURFACE.sheetKeyboardSpacer)).toBeUndefined();
		expect(bodyMaxHeight()).toBe(resized - INSETS.top - TITLE_ROW);
		/* Android has no keyboard curve: the generic ease, not `keyboard`. */
		expect(host.layoutAnimations).toEqual([
			{ duration: 200, type: "easeInEaseOut" },
		]);
	});

	it("lifts on Android edge-to-edge, where the window is not resized", async () => {
		host.platform = "android";
		await mountSheet();
		await layout("column", WINDOW.height);
		await showKeyboard();
		expect(spacerHeight()).toBe(KEYBOARD);
	});
});

/* One past `MODEL_SEARCH_THRESHOLD`: the list long enough to earn a search. */
const MODELS: ModelEntry[] = Array.from(
	{ length: MODEL_SEARCH_THRESHOLD + 1 },
	(_, i) => ({
		selector: `openai/m-${i}`,
		provider: "openai",
		model_id: `m-${i}`,
		name: `Model ${i}`,
	}),
);
/** Model rows for an arbitrary catalogue: one unselected row per model. */
const rowsFor = (models: ModelEntry[]) =>
	models.map((model) => ({
		kind: "model",
		model,
		selected: false,
		isDefault: false,
	})) as unknown as HomeModelRow[];

/* Supersedes #335's scroll-reveal rule: effort leads, and the model search is
 *  pinned under the title (above the body) from the FIRST FRAME whenever the
 *  catalogue is long enough to earn one — so it stays above the keyboard for
 *  the whole visit. The whole body is ONE virtualised SectionList whose header
 *  carries the summary, error, effort rungs and model heading. */
describe("RunSettingsPicker over the virtualised model list (TestFlight 1295, supersedes #335)", () => {
	const mountPicker = async (
		onPick: (m: ModelEntry | null) => void,
		{
			visible = true,
			models = MODELS,
			error = null,
			failure = null,
			onRetry = () => {},
			rows,
		}: {
			visible?: boolean;
			models?: ModelEntry[];
			error?: string | null;
			/** Home's catalogue-read failure copy; non-null makes `failed` true. */
			failure?: string | null;
			onRetry?: () => void;
			rows?: HomeModelRow[];
		} = {},
	) =>
		act(async () =>
			root.render(
				<RunSettingsPicker
					visible={visible}
					onClose={() => {}}
					editable
					summary="Model 0"
					error={error}
					model={{
						models,
						rows: rows ?? rowsFor(models),
						chosen: false,
						loading: false,
						failure,
						onRetry,
						retrying: false,
						onPick,
					}}
					effort={{
						offer: { kind: "ladder", rungs: ["low", "high"], exact: true },
						chosen: null,
						defaultEffort: null,
						onPick: () => {},
					}}
				/>,
			),
		);
	const rowCount = (models: ModelEntry[] = MODELS) =>
		[...host.nodes.keys()].filter((k) =>
			models.some((m) => modelOptionId(m.model_id) === k),
		).length;
	const listSections = () =>
		(host.sectionList.sections as
			| { kind?: string; data: ModelEntry[] }[]
			| undefined) ?? [];
	const recentsOrder = () =>
		(
			listSections().find((section) => section.kind === "recents")?.data ?? []
		).map((model) => model.selector);
	/** The height the virtualised list can show: the capped body minus any
	 *  outer padding (the bottom gutter now lives inside the list content). */
	const listViewport = () => {
		const style = node(SURFACE.sheetBody)?.props.style as
			| { minHeight?: number; maxHeight?: number; paddingBottom?: number }
			| undefined;
		const height = style?.minHeight ?? style?.maxHeight ?? 0;
		return height - (style?.paddingBottom ?? 0);
	};
	const pressRow = async (modelId: string) => {
		const entry = node(modelOptionId(modelId));
		expect(entry, `row ${modelId} is rendered`).toBeDefined();
		const onPress = entry?.props.onPress as () => void;
		await act(async () => {
			onPress();
		});
	};

	it("pins the search from the first frame and keeps the header in the list (supersedes #335)", async () => {
		await mountPicker(() => {});
		const search = node(CONTROL.homeModelSearch);
		expect(search).toBeDefined();
		expect(search?.path).toContain(SURFACE.sheetPinned);
		expect(search?.path).not.toContain(SURFACE.sheetBody);
		/* No measurement or scroll has happened: the first frame is already pinned. */
		expect(host.scrollViews).toEqual([]);
		/* Summary, effort and model heading are in the scrolling list header, not
		 *  fixed siblings above it. */
		expect(node(SURFACE.runSettingsHeader)?.path).toContain(SURFACE.modelList);
		expect(node(SURFACE.runSettingsSummary)?.path).toContain(SURFACE.modelList);
		expect(node(CONTROL.homeEffortPicker)?.path).toContain(SURFACE.modelList);
		expect(node(CONTROL.homeModelPicker)?.path).toContain(SURFACE.modelList);
		expect(node(CONTROL.homeModelPicker)?.path).toContain(SURFACE.sheetBody);
		expect(rowCount()).toBe(MODELS.length);
		/* A second visit starts pinned on its first frame too. */
		await mountPicker(() => {}, { visible: false });
		await mountPicker(() => {});
		expect(node(CONTROL.homeModelSearch)?.path).toContain(SURFACE.sheetPinned);
	});

	it("never pins a search over a list short enough to see whole", async () => {
		await mountPicker(() => {}, {
			models: MODELS.slice(0, MODEL_SEARCH_THRESHOLD),
		});
		expect(node(CONTROL.homeModelSearch)).toBeUndefined();
		expect(node(SURFACE.sheetPinned)).toBeUndefined();
		expect(rowCount()).toBe(MODEL_SEARCH_THRESHOLD);
	});

	it("pads the first body block off the pinned search hairline (design D4)", async () => {
		await mountPicker(() => {});
		expect(node(SURFACE.runSettingsHeader)?.props.className).toContain("pt-3");
		await mountPicker(() => {}, { visible: false });
		await mountPicker(() => {}, {
			models: MODELS.slice(0, MODEL_SEARCH_THRESHOLD),
		});
		expect(node(SURFACE.runSettingsHeader)?.props.className).toBeUndefined();
	});

	it("gives the model list at least two rows on a 320×568 and a 390×844 phone, with or without an error Alert (design D1/D2)", async () => {
		const SIZES = [
			{ name: "iphone-se", width: 320, height: 568 },
			{ name: "iphone-15", width: 390, height: 844 },
		] as const;
		/* A conservative pinned-search height (label + 44 pt field + padding). */
		const SEARCH_PINNED = 88;
		/* Two 44 pt model rows (`min-h-11`). */
		const TWO_ROWS = 88;
		for (const size of SIZES) {
			host.window = { width: size.width, height: size.height };
			await mountPicker(() => {});
			await layout("column", size.height);
			await layout(SURFACE.sheetPinned, SEARCH_PINNED);
			const plain = listViewport();
			expect(plain, `${size.name} list viewport`).toBeGreaterThanOrEqual(
				TWO_ROWS,
			);
			expect(
				(host.sectionList.style as { flexGrow?: number } | undefined)?.flexGrow,
				`${size.name} list fills the capped body`,
			).toBe(1);
			await mountPicker(() => {}, { error: "Could not change the model." });
			await layout(SURFACE.sheetPinned, SEARCH_PINNED);
			/* The error Alert lives in the scrolling header: the list viewport
			 *  does not shrink (design D2 / review MAJOR 2). */
			expect(
				listViewport(),
				`${size.name} error-Alert list viewport`,
			).toBeGreaterThanOrEqual(TWO_ROWS);
			expect(listViewport()).toBe(plain);
			await mountPicker(() => {}, { visible: false });
		}
	});

	it("gives the session sheet's model list two rows at 320×568 and 390×844 in normal and error states", async () => {
		const mountSession = async (error: string | null) =>
			act(async () =>
				root.render(
					<SessionRunSettingsSheet
						visible
						onClose={() => {}}
						models={MODELS}
						selectedModel={MODELS[0]?.selector ?? ""}
						selectedEffort="low"
						model={{ kind: "list" }}
						effort={{ kind: "ladder", rungs: ["low", "high"] }}
						summary="Model 0 · Low"
						error={error}
						onPickModel={() => {}}
						onPickEffort={() => {}}
					/>,
				),
			);
		for (const size of [
			{ width: 320, height: 568 },
			{ width: 390, height: 844 },
		] as const) {
			host.window = { width: size.width, height: size.height };
			await mountSession(null);
			await layout("column", size.height);
			await layout(SURFACE.sheetPinned, 88);
			const plain = listViewport();
			expect(plain).toBeGreaterThanOrEqual(88);
			await mountSession("Could not change the model.");
			await layout(SURFACE.sheetPinned, 88);
			expect(listViewport()).toBeGreaterThanOrEqual(88);
			expect(listViewport()).toBe(plain);
		}
	});

	it("keeps the field and the body above the keyboard, spending the pinned region out of the cap", async () => {
		await mountPicker(() => {});
		await layout("column", WINDOW.height);
		await layout(SURFACE.sheetPinned, PINNED);
		await showKeyboard();
		expect(spacerHeight()).toBe(KEYBOARD);
		expect(bodyMaxHeight()).toBe(
			WINDOW.height - INSETS.top - KEYBOARD - TITLE_ROW - PINNED,
		);
		expect(bodyMinHeight()).toBe(bodyMaxHeight());
		/* The home-indicator inset is behind the keyboard: not spent. */
		expect(bodyPadding()).toBe(24);
		await hideKeyboard();
		expect(spacerHeight()).toBe(0);
		expect(bodyPadding()).toBe(24 + INSETS.bottom);
	});

	it("holds the body at its cap while typing narrows the results (design D2)", async () => {
		await mountPicker(() => {});
		await layout("column", WINDOW.height);
		await layout(SURFACE.sheetPinned, PINNED);
		await showKeyboard();
		const before = {
			rows: rowCount(),
			min: bodyMinHeight(),
			max: bodyMaxHeight(),
		};
		expect(before.min).toBe(before.max);
		const search = node(CONTROL.homeModelSearch);
		await act(() =>
			(search?.props.onChangeText as (q: string) => void)?.("m-1"),
		);
		/* Fewer rows, the same body: the bottom-anchored surface keeps its height,
		 *  so the field's y (keyboard top − surface height + title row) holds. */
		expect(rowCount()).toBeLessThan(before.rows);
		expect(rowCount()).toBeGreaterThan(0);
		expect(bodyMinHeight()).toBe(before.min);
		expect(bodyMaxHeight()).toBe(before.max);
		expect(spacerHeight()).toBe(KEYBOARD);
	});

	it("keeps the search and its results through the closing exit", async () => {
		await mountPicker(() => {});
		const search = node(CONTROL.homeModelSearch);
		await act(() =>
			(search?.props.onChangeText as (q: string) => void)?.("m-1"),
		);
		const filtered = rowCount();
		expect(filtered).toBeLessThan(MODELS.length);
		expect(filtered).toBeGreaterThan(0);

		/* The Sheet is mid-exit: its Modal still paints the last visit. */
		host.exiting = true;
		await mountPicker(() => {}, { visible: false });
		expect(rowCount()).toBe(filtered);
		expect(node(CONTROL.homeModelSearch)?.props.value).toBe("m-1");

		/* The real exit lands: `onHidden` drops the body and the search. The next
		 * open must start from the unfiltered list again. */
		host.exiting = false;
		await act(async () => host.onHidden?.());
		await mountPicker(() => {});
		expect(node(CONTROL.homeModelSearch)?.props.value).toBe("");
		expect(rowCount()).toBe(MODELS.length);
	});

	it("picks a model row in one tap with the keyboard up", async () => {
		const onPick = vi.fn();
		await mountPicker(onPick);
		await showKeyboard();
		expect(host.sectionList.keyboardShouldPersistTaps).toBe("handled");
		const row = [...host.nodes.entries()].find(
			([key, r]) =>
				MODELS.some((m) => modelOptionId(m.model_id) === key) &&
				r.path.includes(SURFACE.sheetBody) &&
				typeof r.props.onPress === "function",
		);
		expect(row).toBeDefined();
		const press = row?.[1].props.onPress as () => void;
		act(() => press());
		expect(onPick).toHaveBeenCalledTimes(1);
		const picked = MODELS.find((m) => modelOptionId(m.model_id) === row?.[0]);
		expect(onPick).toHaveBeenCalledWith(picked);
		/* The pick is recorded in the frecency ledger by its own selector. */
		expect(host.remembered).toEqual([picked?.selector]);
	});

	it("freezes the recents order for the visit and applies a pick on reopen (review MINOR 7)", async () => {
		const now = Date.now();
		host.recents = [
			{ selector: "openai/m-1", count: 1, lastUsedAt: now - 20_000 },
			{ selector: "openai/m-5", count: 1, lastUsedAt: now - 10_000 },
		];
		await mountPicker(() => {});
		expect(recentsOrder()).toEqual(["openai/m-5", "openai/m-1"]);
		await pressRow("m-1");
		expect(host.remembered).toEqual(["openai/m-1"]);
		/* The ledger now ranks m-1 first, but the OPEN sheet keeps its order. */
		expect(host.recents[0]?.selector).toBe("openai/m-1");
		await mountPicker(() => {});
		expect(recentsOrder()).toEqual(["openai/m-5", "openai/m-1"]);
		/* Reopen: the new order applies. */
		await mountPicker(() => {}, { visible: false });
		await mountPicker(() => {});
		expect(recentsOrder()).toEqual(["openai/m-1", "openai/m-5"]);
	});

	it("suppresses the pinned-region fade over sticky model headers (pinnedTopFade={false})", async () => {
		/* ModelSheet's section headers stick flush under the pinned search
		 *  hairline, so an opaque header + hairline replace the 24 px gradient
		 *  (design §2.3 / trade-off 7). Plain sheets keep the fade — see
		 *  `sheet-pinned-top-fade.test.tsx`. */
		await mountPicker(() => {});
		expect(host.sectionList.stickySectionHeadersEnabled).toBe(true);
		await layout(SURFACE.sheetPinned, PINNED);
		expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
		const onScroll = host.sectionList.onScroll as (e: unknown) => void;
		await act(async () =>
			onScroll({ nativeEvent: { contentOffset: { y: 40 } } }),
		);
		expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
		await act(async () =>
			onScroll({ nativeEvent: { contentOffset: { y: 0 } } }),
		);
		expect(node(SURFACE.sheetPinnedFade)).toBeUndefined();
	});

	it("shows the no-match line when the query filters every model out", async () => {
		await mountPicker(() => {});
		const search = node(CONTROL.homeModelSearch);
		await act(() =>
			(search?.props.onChangeText as (q: string) => void)?.("zzz-no-such"),
		);
		expect(rowCount()).toBe(0);
		const textOf = (node: unknown): string => {
			const n = node as {
				nodeType?: number;
				nodeValue?: string | null;
				textContent?: string | null;
				childNodes?: unknown[];
			};
			if (typeof n.textContent === "string" && n.textContent !== "")
				return n.textContent;
			if (n.nodeType === 3) return n.nodeValue ?? "";
			return (n.childNodes ?? []).map(textOf).join(" ");
		};
		expect(textOf(dom.container)).toContain("No models match");
	});

	/* PR #563 wave 1: a catalogue long enough to earn the pinned search and spanning
	 *  TWO providers so browse draws at least two sticky provider groups. */
	const SECOND_MODELS: ModelEntry[] = [
		...Array.from({ length: 8 }, (_, i) => ({
			selector: `alpha/m-alpha-${i}`,
			provider: "alpha",
			model_id: `m-alpha-${i}`,
			name: `Alpha ${i}`,
		})),
		...Array.from({ length: 7 }, (_, i) => ({
			selector: `beta/m-beta-${i}`,
			provider: "beta",
			model_id: `m-beta-${i}`,
			name: `Beta ${i}`,
		})),
	];
	const FAILURE_TEXT = "Couldn't read this computer's models.";

	it("keeps Home's catalogue-read failure Alert and Retry mounted while searching matching rows (code R1-M1)", async () => {
		/* The regression: with `models.length > 12`, `failed` true (stale models kept
		 *  by Home) and a matching query, `modelLead` used to unmount, leaving
		 *  tappable stale rows with neither the warning nor its only in-sheet Retry. */
		const onRetry = vi.fn();
		await mountPicker(() => {}, {
			models: SECOND_MODELS,
			failure: FAILURE_TEXT,
			onRetry,
		});
		expect(node(CONTROL.homeModelPickerRetry)).toBeDefined();
		expect(domText(dom.container)).toContain(FAILURE_TEXT);

		const search = node(CONTROL.homeModelSearch);
		expect(
			search,
			"the search is pinned for a catalogue past the threshold",
		).toBeDefined();
		await act(() =>
			(search?.props.onChangeText as (q: string) => void)?.("alpha"),
		);
		const matched = rowCount(SECOND_MODELS);
		expect(matched).toBeGreaterThan(0);
		expect(matched).toBeLessThan(SECOND_MODELS.length);
		/* Matching rows AND the warning text AND the Retry button stay mounted. */
		expect(domText(dom.container)).toContain(FAILURE_TEXT);
		const retry = node(CONTROL.homeModelPickerRetry);
		expect(retry).toBeDefined();
		const pressRetry = retry?.props.onPress as (() => void) | undefined;
		expect(pressRetry).toBeDefined();
		await act(async () => {
			pressRetry?.();
		});
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("keeps the failure Retry on the no-match branch while failed (code R1-M1)", async () => {
		const onRetry = vi.fn();
		await mountPicker(() => {}, {
			models: SECOND_MODELS,
			failure: FAILURE_TEXT,
			onRetry,
		});
		const search = node(CONTROL.homeModelSearch);
		await act(() =>
			(search?.props.onChangeText as (q: string) => void)?.("zzz-no-such"),
		);
		expect(rowCount(SECOND_MODELS)).toBe(0);
		expect(domText(dom.container)).toContain("No models match");
		expect(domText(dom.container)).toContain(FAILURE_TEXT);
		const retry = node(CONTROL.homeModelPickerRetry);
		expect(retry).toBeDefined();
		const pressRetry = retry?.props.onPress as (() => void) | undefined;
		expect(pressRetry).toBeDefined();
		await act(async () => {
			pressRetry?.();
		});
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("still hides the non-error model lead during a normal search and restores it when cleared (R1-M1 boundary)", async () => {
		const rows: HomeModelRow[] = [
			{ kind: "default", selected: false },
			...rowsFor(SECOND_MODELS),
		];
		await mountPicker(() => {}, { models: SECOND_MODELS, rows });
		expect(node(CONTROL.homeDefaultModel)).toBeDefined();
		const search = node(CONTROL.homeModelSearch);
		await act(() =>
			(search?.props.onChangeText as (q: string) => void)?.("alpha"),
		);
		expect(rowCount(SECOND_MODELS)).toBeGreaterThan(0);
		/* `!failed` search declutter holds: the non-error lead steps aside ... */
		expect(node(CONTROL.homeDefaultModel)).toBeUndefined();
		await act(() => (search?.props.onChangeText as (q: string) => void)?.(""));
		/* ... and returns with the browse list. */
		expect(node(CONTROL.homeDefaultModel)).toBeDefined();
	});

	it("puts the browse-only inter-section gap in section footers, never above a section's first row or inside search (design D1)", async () => {
		await mountPicker(() => {}, { models: SECOND_MODELS });
		expect(host.sectionList.stickySectionHeadersEnabled).toBe(true);
		/* A global SectionSeparatorComponent also renders as the LEADING separator
		 *  of each section's first row (between the sticky header and its rows);
		 *  a section footer is a separate non-sticky cell. */
		expect(host.sectionList.SectionSeparatorComponent).toBeUndefined();
		expect(host.sectionList.ItemSeparatorComponent).toBeUndefined();
		expect(node(SURFACE.runSettingsHeader)?.props.className).toBe("pt-3 pb-4");
		const renderFooter = host.sectionList.renderSectionFooter as
			| ((info: { section: unknown }) => ReactElement | null)
			| undefined;
		expect(typeof renderFooter).toBe("function");
		const sections = listSections();
		expect(sections.length).toBeGreaterThanOrEqual(2);
		expect(renderFooter?.({ section: sections[0] })).not.toBeNull();
		/* Only BETWEEN groups: no trailing gap after the last group. */
		expect(
			renderFooter?.({ section: sections[sections.length - 1] }),
		).toBeNull();

		/* Search: no gap prop at all, flat results draw no heading, and the
		 *  header keeps its prior search spacing (no bottom pad). */
		const search = node(CONTROL.homeModelSearch);
		await act(() =>
			(search?.props.onChangeText as (q: string) => void)?.("alpha"),
		);
		expect(host.sectionList.renderSectionFooter).toBeUndefined();
		expect(host.sectionList.SectionSeparatorComponent).toBeUndefined();
		expect(node(SURFACE.runSettingsHeader)?.props.className).toBe("pt-3");
		const results = listSections();
		expect(results.length).toBeGreaterThan(0);
		const renderHeader = host.sectionList.renderSectionHeader as (info: {
			section: unknown;
		}) => ReactNode;
		expect(
			renderToStaticMarkup(
				renderHeader({ section: results[0] }) as ReactElement,
			),
		).toBe("");
	});
});
