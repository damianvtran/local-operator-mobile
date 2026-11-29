import {
	act,
	type ComponentProps,
	createElement,
	Profiler,
	type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "@/contracts";
import {
	AskChipDrawnContext,
	AskChipHostContext,
} from "@/features/session/ask-chip-host";
import { SELECT_TEXT_ACTION } from "@/features/session/components/selectable-message";
import {
	type StreamArrival,
	useStreamArrival,
} from "@/features/session/stream-arrival";
import {
	enterTextSelection,
	exitTextSelection,
} from "@/features/session/text-selection";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { DURATIONS } from "@/ui/tokens.gen";

/**
 * Exercise the native branch of the real Markdown renderer on a stub host.
 * Read the first React commit BEFORE turning the clock: inspecting the final
 * DOM alone passes even when the renderer withholds a burst for later ticks.
 * This proves text and animation wiring, not UIKit/Android paint or selection.
 */

type AccessibilityAction = (event: {
	nativeEvent: { actionName: string };
}) => void;
type TestInput = {
	value: string;
	editable: boolean;
	onSelectionChange: (event: {
		nativeEvent: { selection: { start: number; end: number } };
	}) => void;
};

const host = vi.hoisted(() => ({
	firstOpacity: vi.fn(),
	setOpacity: vi.fn(),
	timing: vi.fn(),
	start: vi.fn(),
	stop: vi.fn(),
	body: vi.fn(),
	parseFrame: vi.fn(),
	parseInline: vi.fn(),
	appState: "active",
	appStateListeners: new Set<(state: string) => void>(),
	selectionListeners: new Set<() => void>(),
	plain: null as null | (() => string),
	selectText: null as AccessibilityAction | null,
	input: null as TestInput | null,
	setSelection: vi.fn(),
}));

vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});
vi.mock("react-native", async () => {
	const { createElement, useImperativeHandle } = await import("react");
	const props = (p: {
		className?: string;
		style?: unknown;
		testID?: string;
	}) => ({
		"data-class": p.className,
		"data-style": p.style ? JSON.stringify(p.style) : undefined,
		"data-testid": p.testID,
	});
	const text = ({
		children,
		onAccessibilityAction,
		...rest
	}: {
		children: ReactNode;
		onAccessibilityAction?: AccessibilityAction;
	}) => {
		if (onAccessibilityAction) host.selectText = onAccessibilityAction;
		return createElement("span", props(rest as never), children);
	};
	const view = ({ children, ...rest }: { children: ReactNode }) =>
		createElement("div", props(rest as never), children);
	return {
		Text: text,
		TextInput: ({ ref, ...input }: TestInput & { ref?: unknown }) => {
			useImperativeHandle(ref as never, () => ({
				setSelection: host.setSelection,
			}));
			host.input = input;
			return createElement(
				"div",
				{ "data-testid": "selection-input" },
				input.value,
			);
		},
		View: view,
		ScrollView: view,
		Pressable: view,
		Platform: {
			OS: "ios",
			select: (o: Record<string, unknown>) => o.ios ?? o.default,
		},
		AppState: {
			get currentState() {
				return host.appState;
			},
			addEventListener: (_type: string, listener: (state: string) => void) => {
				host.appStateListeners.add(listener);
				return { remove: () => host.appStateListeners.delete(listener) };
			},
		},
		Linking: { openURL: async () => undefined },
		useWindowDimensions: () => ({ width: 390, height: 844 }),
		Animated: {
			View: view,
			Value: class {
				constructor(opacity: number) {
					host.firstOpacity(opacity);
				}
				setValue(opacity: number) {
					host.setOpacity(opacity);
				}
			},
			timing: (_value: unknown, config: unknown) => {
				host.timing(config);
				return { start: host.start, stop: host.stop };
			},
		},
		Easing: { bezier: () => "curve" },
		AccessibilityInfo: { isReduceMotionEnabled: async () => false },
	};
});
vi.mock("react-native-svg", async () => {
	const { createElement } = await import("react");
	const node = ({ children }: { children: ReactNode }) =>
		createElement("svg", null, children);
	return {
		default: node,
		Defs: node,
		LinearGradient: node,
		Rect: node,
		Stop: node,
	};
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => undefined }));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "#102030",
	useTheme: () => ({ active: { colors: {} }, chart: [], theme: "light" }),
}));
vi.mock("@/ui/direction", () => ({
	useIsRTL: () => false,
	LTR_TEXT: {},
	TEXT_END_CLASS: "",
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("@/features/session/table-scroll-hook", () => ({
	forcedTableScroll: () => null,
}));
vi.mock("@/features/session/streaming-markdown", async (original) => {
	const actual =
		await original<typeof import("@/features/session/streaming-markdown")>();
	return {
		...actual,
		parseMarkdownFrame: (
			...args: Parameters<typeof actual.parseMarkdownFrame>
		) => {
			host.parseFrame();
			return actual.parseMarkdownFrame(...args);
		},
	};
});
vi.mock("@/features/session/markdown", async (original) => {
	const actual = await original<typeof import("@/features/session/markdown")>();
	return {
		...actual,
		parseInline: (text: string) => {
			host.parseInline();
			return actual.parseInline(text);
		},
	};
});
vi.mock("@/features/session/text-selection", async (original) => {
	const actual =
		await original<typeof import("@/features/session/text-selection")>();
	return {
		...actual,
		subscribeTextSelection: (listener: () => void) => {
			host.selectionListeners.add(listener);
			const unsubscribe = actual.subscribeTextSelection(listener);
			return () => {
				host.selectionListeners.delete(listener);
				unsubscribe();
			};
		},
	};
});
/* Observe Markdown renders and its copy source without replacing the real
 * wrapper, which must swap the whole formatted body in and out of selection. */
vi.mock(
	"@/features/session/components/selectable-message",
	async (original) => {
		const actual =
			await original<
				typeof import("@/features/session/components/selectable-message")
			>();
		return {
			...actual,
			SelectableMessage: (
				props: ComponentProps<typeof actual.SelectableMessage>,
			) => {
				host.body();
				host.plain =
					typeof props.text === "function"
						? props.text
						: () => props.text as string;
				return createElement(actual.SelectableMessage, props);
			},
		};
	},
);

import { Markdown } from "@/features/session/components/markdown";

const MOTION = {};
const arrived = (previousText = ""): StreamArrival => ({
	previousText,
	sealed: false,
});

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let renders = 0;
const container = () => dom.container as Element;
const textOf = (node: Node): string =>
	node.nodeValue ?? Array.from(node.childNodes, textOf).join("");
function findTextNode(
	value: string,
	node: Node = container(),
): Node | undefined {
	if (node.nodeType === 3 && node.nodeValue === value) return node;
	for (const child of Array.from(node.childNodes)) {
		const found = findTextNode(value, child);
		if (found) return found;
	}
}
const FRAME_MS = 16;
const tick = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

const STUB_INK_ALPHA = /^rgba\(16, 32, 48, ([\d.]+)\)$/;

// Only the leaf's explicit alpha counts. The outer native block driver's
// opacity is on a View, not on these virtual ink runs.
function fadedInk(node: Node = container()): { text: string; alpha: number }[] {
	const raw = (node as Element).getAttribute?.("data-style");
	const color = raw && (JSON.parse(raw) as { color?: string }).color;
	const alpha = color ? STUB_INK_ALPHA.exec(color)?.[1] : undefined;
	return [
		...(alpha === undefined
			? []
			: [{ text: textOf(node), alpha: Number(alpha) }]),
		...Array.from(node.childNodes).flatMap(fadedInk),
	];
}

const draw = async (
	text: string,
	options: {
		streaming?: boolean;
		motion?: object | null;
		arrival?: StreamArrival | null;
	} = {},
) =>
	act(async () =>
		root.render(
			createElement(
				Profiler,
				{
					id: "md",
					onRender: () => {
						renders += 1;
					},
				},
				createElement(Markdown, {
					text,
					streaming: options.streaming ?? true,
					motion: options.motion === undefined ? MOTION : options.motion,
					arrival: options.arrival === undefined ? arrived() : options.arrival,
				}),
			),
		),
	);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
	vi.stubGlobal("requestAnimationFrame", (cb: (time: number) => void) =>
		setTimeout(() => cb(performance.now()), FRAME_MS),
	);
	vi.stubGlobal("cancelAnimationFrame", clearTimeout);
	dom = installDomShim();
	/* The shim's elements are blank: give them attributes, and a `textContent`
	 * that reads their child nodes (React's single-string fast path writes it). */
	const doc = container().ownerDocument;
	const create = doc.createElement.bind(doc);
	Object.assign(doc, {
		createElement(tag: string) {
			const node = create(tag);
			const attrs = new Map<string, string>();
			Object.assign(node, {
				setAttribute: (key: string, value: string) => attrs.set(key, value),
				getAttribute: (key: string) => attrs.get(key) ?? null,
				removeAttribute: (key: string) => attrs.delete(key),
			});
			Object.defineProperty(node, "textContent", {
				get: () => Array.from(node.childNodes, textOf).join(""),
				set(value: string) {
					for (const child of Array.from(node.childNodes))
						node.removeChild(child);
					if (value) node.appendChild(doc.createTextNode(value));
				},
			});
			return node;
		},
	});
	root = createRoot(container());
	renders = 0;
	vi.clearAllMocks();
	host.appState = "active";
	host.plain = null;
	host.selectText = null;
	host.input = null;
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	exitTextSelection();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const BURST = `${"one two three four five six seven eight nine ten ".repeat(12)}par`;

describe("native arrivals in Markdown", () => {
	it("commits an entire first burst and a later partial word before paint ticks", async () => {
		await draw(BURST);
		expect(textOf(container())).toBe(BURST);
		const next = `${BURST}tial word followed by some unfin`;
		await draw(next, { arrival: arrived(BURST) });
		expect(textOf(container())).toBe(next);
		expect(host.plain?.()).toBe(next);
		// The run starts after the word joined across the arrival boundary,
		// not in the middle of 'partial'. The new trailing 'unfin' is present.
		expect(fadedInk()).toEqual([
			{ text: " word followed by some unfin", alpha: 0.55 },
		]);
		await draw(`${next}ished prose.`, { streaming: false, arrival: null });
		expect(textOf(container())).toBe(`${next}ished prose.`);
		expect(fadedInk()).toEqual([]);
		expect(host.stop).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("paints each suffix on arrival, brightens without replay or parsing, then stops", async () => {
		const seed = "The existing paragraph.";
		const first = `${seed} First addition.`;
		await draw(seed, { arrival: null });
		await draw(first, { arrival: arrived(seed) });
		expect(textOf(container())).toBe(first);
		expect(fadedInk()).toEqual([{ text: " First addition.", alpha: 0.55 }]);
		await tick(FRAME_MS);
		const [firstRun] = fadedInk();
		expect(firstRun?.alpha).toBeGreaterThan(0.55);
		expect(firstRun?.alpha).toBeLessThan(1);
		expect(textOf(container())).toBe(first);
		await draw(first, { arrival: null }); // Same text, a non-text update.
		expect(fadedInk()).toEqual([firstRun]);

		const second = `${first} More arrives.`;
		await draw(second, { arrival: arrived(first) });
		expect(textOf(container())).toBe(second);
		// New ink starts dim; the old text is neither withheld nor dimmed again.
		expect(fadedInk()).toEqual([{ text: " More arrives.", alpha: 0.55 }]);
		const parseAndDrawCounts = () => [
			host.body.mock.calls.length,
			host.parseFrame.mock.calls.length,
			host.parseInline.mock.calls.length,
		];
		const upstream = parseAndDrawCounts();
		const arrivedCommit = renders;
		await tick(DURATIONS.fast + FRAME_MS);
		expect(renders).toBeGreaterThan(arrivedCommit);
		expect(parseAndDrawCounts()).toEqual(upstream);
		expect(fadedInk()).toEqual([]);
		expect(textOf(container())).toBe(second);
		const rested = renders;
		await tick(DURATIONS.fast);
		expect(renders).toBe(rested);
		expect(vi.getTimerCount()).toBe(0);
		expect(host.appStateListeners.size).toBe(0);
	});

	it("fades a new block on the native driver independently of an old paragraph's suffix", async () => {
		const seed = "A paragraph";
		await draw(seed, { arrival: null });
		const text = `${seed} grows.\n\nA new block arrives.`;
		await draw(text, { arrival: arrived(seed) });
		expect(textOf(container())).toBe(`${seed} grows.A new block arrives.`);
		expect(host.firstOpacity).toHaveBeenCalledExactlyOnceWith(0.55);
		expect(host.timing).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				toValue: 1,
				duration: DURATIONS.fast,
				useNativeDriver: true,
				isInteraction: false,
			}),
		);
		expect(host.start).toHaveBeenCalledOnce();
		expect(fadedInk()).toEqual([{ text: " grows.", alpha: 0.55 }]);
		const rewrite = "Rewritten.\n\nNo replay.";
		await draw(rewrite, { arrival: null, motion: {} });
		expect(textOf(container())).toBe("Rewritten.No replay.");
		expect(host.stop).toHaveBeenCalledOnce();
		expect(host.setOpacity).toHaveBeenCalledWith(1);
		expect(host.start).toHaveBeenCalledOnce();
		expect(fadedInk()).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("does not replay a sealed birth when iOS selection exits without a delivery", async () => {
		const Projection = ({ text }: { text: string }) => {
			const tail = {
				id: "fixture-row",
				text,
				kind: "assistant",
				final: false,
				text_complete: false,
			} as TranscriptEntry;
			const cue = useStreamArrival(
				"fixture-session",
				1,
				tail,
				tail.id,
				[tail],
				false,
			);
			return createElement(Markdown, { text, streaming: true, ...cue });
		};
		const show = (text: string) =>
			act(async () => root.render(createElement(Projection, { text })));
		const seed = "Original paragraph.";
		const born = "The new paragraph.";
		const joined = `${seed}\n\n${born}`;
		await show(seed);
		expect(host.start).not.toHaveBeenCalled();
		await show(joined);
		expect(host.firstOpacity).toHaveBeenCalledExactlyOnceWith(0.55);
		expect(host.start).toHaveBeenCalledOnce();
		const birthNode = findTextNode(born);
		expect(birthNode).toBeDefined();
		const parses = host.parseFrame.mock.calls.length;
		const bodyRenders = host.body.mock.calls.length;

		const select = host.selectText;
		if (!select) throw new Error("no iOS Select text action");
		await act(async () =>
			select({ nativeEvent: { actionName: SELECT_TEXT_ACTION } }),
		);
		const input = host.input;
		if (!input) throw new Error("selection did not replace the formatted body");
		expect(input).toMatchObject({ value: joined, editable: false });
		expect(host.setSelection).toHaveBeenCalledExactlyOnceWith(0, joined.length);
		expect(findTextNode(born)).toBeUndefined();
		await act(async () => {
			input.onSelectionChange({
				nativeEvent: { selection: { start: 0, end: joined.length } },
			});
			input.onSelectionChange({
				nativeEvent: { selection: { start: 2, end: 2 } },
			});
		});
		const restored = findTextNode(born);
		expect(restored).toBeDefined();
		expect(restored).not.toBe(birthNode);
		expect(textOf(container())).toBe(seed + born);
		expect(host.parseFrame).toHaveBeenCalledTimes(parses);
		expect(host.body).toHaveBeenCalledTimes(bodyRenders);
		expect(host.firstOpacity).toHaveBeenCalledOnce();
		expect(host.start).toHaveBeenCalledOnce();
	});

	it("hands one suffix clock between paragraphs without remounting the old text", async () => {
		const a = "A paragraph";
		const grown = `${a} grows.`;
		const b = "B starts.";
		const pair = `${grown}\n\n${b}`;
		await draw(a, { arrival: null });
		const selectionBase = host.selectionListeners.size;
		await draw(pair, { arrival: arrived(a) });
		expect(fadedInk()).toEqual([{ text: " grows.", alpha: 0.55 }]);
		const oldTail = findTextNode(" grows.");
		expect(oldTail).toBeDefined();
		await tick(100); // Both leaves would still be live after the handoff.
		expect(vi.getTimerCount()).toBe(1);
		await draw(`${pair} B grows.`, { arrival: arrived(pair) });
		expect(textOf(container())).toBe(`${grown}${b} B grows.`);
		expect(findTextNode(" grows.")).toBe(oldTail);
		expect([
			vi.getTimerCount(),
			host.appStateListeners.size,
			host.selectionListeners.size - selectionBase,
		]).toEqual([1, 1, 1]); // RAF, AppState, and paint's selection subscription.
		expect(fadedInk()).toEqual([{ text: " B grows.", alpha: 0.55 }]);
		await tick(DURATIONS.fast + FRAME_MS);
		expect(fadedInk()).toEqual([]);
		expect(findTextNode(" grows.")).toBe(oldTail);
		expect(vi.getTimerCount()).toBe(0);
		expect(host.appStateListeners.size).toBe(0);
		expect(host.selectionListeners.size).toBe(selectionBase);
	});

	it.each([
		["這是中文", "測試"],
		["日本語の", "文章です"],
		["カタ", "カナ"],
		["ロボットアームのパーツメーカー", "です"],
		["𠮷", "野家"], // A supplementary-plane Han code point at the seam.
	])(
		"paints unspaced CJK %s + %s in full and fades only the suffix",
		async (seed, suffix) => {
			await draw(seed, { arrival: null });
			const full = seed + suffix;
			await draw(full, { arrival: arrived(seed) });
			expect(textOf(container())).toBe(full);
			expect(host.plain?.()).toBe(full);
			expect(fadedInk()).toEqual([{ text: suffix, alpha: 0.55 }]);
		},
	);

	it.each([
		["かな", "\u3099字"],
		["禰", "\u{E0100}明"],
		["Accent ", "\u0301字"],
		["Emoji 👩", "🏽‍💻"],
		["Join 👩‍", "💻"],
		["Flag 🇨", "🇦"],
	])("does not split a joined cluster: %s + %s", async (seed, suffix) => {
		await draw(seed, { arrival: null });
		await draw(seed + suffix, { arrival: arrived(seed) });
		expect(textOf(container())).toBe(seed + suffix);
		expect(fadedInk()).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("puts ordinary punctuation in the first and final commit", async () => {
		await draw("!?", { arrival: arrived() });
		expect(textOf(container())).toBe("!?");
		await draw("!?.", { streaming: false, arrival: null });
		expect(textOf(container())).toBe("!?.");
		expect(vi.getTimerCount()).toBe(0);
	});

	it("fades the appended span of an existing list item without refolding on paint", async () => {
		const seed = "- First item\n- Second item";
		const added = " gains a suffix. ";
		await draw(seed, { arrival: null });
		const firstItem = findTextNode("First item");
		expect(firstItem).toBeDefined();
		await draw(seed + added, { arrival: arrived(seed) });
		expect(textOf(container())).toBe(`•First item•Second item${added}`);
		expect(host.plain?.()).toBe(`• First item\n• Second item${added}`);
		expect(fadedInk()).toEqual([{ text: added, alpha: 0.55 }]);
		expect(host.start).not.toHaveBeenCalled();
		const parsing = [
			host.parseFrame.mock.calls.length,
			host.parseInline.mock.calls.length,
		];
		await tick(DURATIONS.fast + FRAME_MS);
		expect([
			host.parseFrame.mock.calls.length,
			host.parseInline.mock.calls.length,
		]).toEqual(parsing);
		expect(findTextNode("First item")).toBe(firstItem);
		expect(fadedInk()).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("does not also fade inline text when the whole list is newly born", async () => {
		const prose = "Here are the items.";
		await draw(prose, { arrival: null });
		await draw(`${prose}\n\n- First item\n- Second item`, {
			arrival: arrived(prose),
		});
		expect(textOf(container())).toBe(`${prose}•First item•Second item`);
		expect(host.start).toHaveBeenCalledOnce();
		expect(fadedInk()).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each(["selection", "background", "reduced motion", "final"])(
		"retires pending suffix paint for %s without replay",
		async (why) => {
			const seed = "Already visible.";
			const suffix = " Now complete.";
			const text = seed + suffix;
			await draw(seed, { arrival: null });
			const selectionBase = host.selectionListeners.size;
			await draw(text, { arrival: arrived(seed) });
			expect(fadedInk()).toEqual([{ text: suffix, alpha: 0.55 }]);
			const tail = findTextNode(suffix);
			expect(tail).toBeDefined();
			if (why === "selection") {
				await act(async () => enterTextSelection("row-1"));
			} else if (why === "background") {
				await act(async () => {
					host.appState = "background";
					for (const listener of host.appStateListeners) listener("background");
				});
			} else if (why === "final") {
				await draw(text, { arrival: null, streaming: false });
			} else {
				await draw(text, { arrival: null, motion: null });
			}
			expect(fadedInk()).toEqual([]);
			expect(textOf(container())).toBe(text);
			expect(findTextNode(suffix)).toBe(tail);
			expect(host.plain?.()).toBe(text);
			expect(vi.getTimerCount()).toBe(0);
			expect(host.appStateListeners.size).toBe(0);
			expect(host.selectionListeners.size).toBe(selectionBase);
			await act(async () => exitTextSelection());
			host.appState = "active";
			await draw(text, { arrival: null });
			expect(fadedInk()).toEqual([]);
			expect(vi.getTimerCount()).toBe(0);
		},
	);

	it.each([
		["hydrated", { arrival: null }],
		["late mounted", { arrival: { previousText: "", sealed: true } }],
		["reduced motion", { motion: null }],
		["inactive", { streaming: false }],
	] as const)(
		"draws a %s row in full without replaying a fade",
		async (_, props) => {
			await draw(BURST, props);
			expect(textOf(container())).toBe(BURST);
			expect(host.start).not.toHaveBeenCalled();
			expect(fadedInk()).toEqual([]);
			expect(vi.getTimerCount()).toBe(0);
		},
	);

	it("keeps mixed bidi, emoji and code available to copy/select-all on arrival", async () => {
		const prose = "English שלום 👩🏽‍💻 then";
		const code = "printf 'مرحبا'";
		const text = `${prose} \`x !== y\`.\n\n\`\`\`sh\n${code}\n\`\`\``;
		const plain = `${prose} x !== y.\n\n${code}`;
		await draw(text);
		expect(textOf(container())).toContain(`${prose} x !== y.`);
		expect(textOf(container())).toContain(code);
		expect(host.plain?.()).toBe(plain);
		await act(async () => enterTextSelection("row-1"));
		expect(host.plain?.()).toBe(plain);
	});

	it("keeps complete ask ids available on arrival and on settle", async () => {
		const chips = (): string[] => {
			const found: string[] = [];
			const walk = (node: Node) => {
				const id = (
					node as unknown as { getAttribute?: (n: string) => string | null }
				).getAttribute?.("data-testid");
				if (id?.startsWith("ask-chip-")) found.push(id);
				for (const child of Array.from(node.childNodes)) walk(child);
			};
			walk(container());
			return found;
		};
		const withChips = (text: string, streaming: boolean, before?: string) =>
			act(async () =>
				root.render(
					createElement(
						AskChipDrawnContext.Provider,
						{ value: true },
						createElement(
							AskChipHostContext.Provider,
							{
								value: {
									facts: new Map([
										["a-745e", { status: "open", question: "Ship it?" }],
									]),
									open: () => {},
								},
							},
							createElement(Markdown, {
								text,
								streaming,
								motion: streaming ? MOTION : null,
								arrival: before === undefined ? null : arrived(before),
							}),
						),
					),
				),
			);
		const text =
			"Please answer a-745e before we continue with the rest of this plan today ";
		await withChips("Please answer", true);
		await withChips(text, true, "Please answer");
		expect(chips()).toEqual(["ask-chip-a-745e"]);
		expect(fadedInk()).toEqual([]);
		await withChips(text, false);
		expect(chips()).toEqual(["ask-chip-a-745e"]);
		expect(textOf(container())).toContain("before we continue");
	});
});
