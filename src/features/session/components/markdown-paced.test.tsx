import { act, createElement, Profiler, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AskChipDrawnContext,
	AskChipHostContext,
} from "@/features/session/ask-chip-host";
import type { StreamArrival } from "@/features/session/stream-arrival";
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

const host = vi.hoisted(() => ({
	firstOpacity: vi.fn(),
	setOpacity: vi.fn(),
	timing: vi.fn(),
	start: vi.fn(),
	stop: vi.fn(),
	plain: null as null | (() => string),
}));

vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});
vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	const props = (p: {
		className?: string;
		style?: unknown;
		testID?: string;
	}) => ({
		"data-class": p.className,
		"data-style": p.style ? JSON.stringify(p.style) : undefined,
		"data-testid": p.testID,
	});
	const text = ({ children, ...rest }: { children: ReactNode }) =>
		createElement("span", props(rest as never), children);
	const view = ({ children, ...rest }: { children: ReactNode }) =>
		createElement("div", props(rest as never), children);
	return {
		Text: text,
		View: view,
		ScrollView: view,
		Pressable: view,
		Platform: {
			OS: "ios",
			select: (o: Record<string, unknown>) => o.ios ?? o.default,
		},
		AppState: { addEventListener: () => ({ remove() {} }) },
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
/* Capture the real Markdown's text getter at the selectable wrapper boundary,
 * so a test can ask what Copy / select-all would read. */
vi.mock(
	"@/features/session/components/selectable-message",
	async (original) => {
		const actual =
			await original<
				typeof import("@/features/session/components/selectable-message")
			>();
		return {
			...actual,
			SelectableMessage: (props: {
				text: string | (() => string);
				children: ReactNode;
			}) => {
				host.plain =
					typeof props.text === "function"
						? props.text
						: () => props.text as string;
				return props.children;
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
	vi.useFakeTimers();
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
	host.plain = null;
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	exitTextSelection();
	vi.useRealTimers();
});

const BURST = `${"one two three four five six seven eight nine ten ".repeat(12)}par`;

describe("native arrivals in Markdown", () => {
	it("commits an entire first burst and a later partial word without a clock", async () => {
		await draw(BURST);
		expect(textOf(container())).toBe(BURST);
		const next = `${BURST}tial word followed by some unfin`;
		await draw(next, { arrival: arrived(BURST) });
		expect(textOf(container())).toBe(next);
		expect(host.plain?.()).toBe(next);
		// Neither the pause after the burst nor native opacity needs a React tick.
		const committed = renders;
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000);
		});
		expect(renders).toBe(committed);
		expect(vi.getTimerCount()).toBe(0);
		expect(textOf(container())).toBe(next);
		await draw(`${next}ished prose.`, { streaming: false, arrival: null });
		expect(textOf(container())).toBe(`${next}ished prose.`);
		expect(host.stop).toHaveBeenCalledOnce();
	});

	it("fades a new block on the native driver without holding text or reanimating the old paragraph", async () => {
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
		const rewrite = "Rewritten.\n\nNo replay.";
		await draw(rewrite, { arrival: null, motion: {} });
		expect(textOf(container())).toBe("Rewritten.No replay.");
		expect(host.stop).toHaveBeenCalledOnce();
		expect(host.setOpacity).toHaveBeenCalledWith(1);
		expect(host.start).toHaveBeenCalledOnce();
	});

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
		const withChips = (text: string, streaming: boolean) =>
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
								arrival: streaming ? arrived() : null,
							}),
						),
					),
				),
			);
		const text =
			"Please answer a-745e before we continue with the rest of this plan today ";
		await withChips(text, true);
		expect(chips()).toEqual(["ask-chip-a-745e"]);
		await withChips(text, false);
		expect(chips()).toEqual(["ask-chip-a-745e"]);
		expect(textOf(container())).toContain("before we continue");
	});
});
