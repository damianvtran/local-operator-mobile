import {
	act,
	type ComponentProps,
	createElement,
	type ReactNode,
	type Ref,
} from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "@/contracts";
import {
	AskChipDrawnContext,
	AskChipHostContext,
} from "@/features/session/ask-chip-host";
import {
	ChecklistContext,
	type ChecklistState,
	createChecklist,
} from "@/features/session/checklist";
import {
	type InlineReplies,
	useInlineReplies,
} from "@/features/session/inline-replies";
import type { AssistantPart } from "@/features/session/inline-ui-parts";
import {
	LIVE_INLINE_UI,
	withInlineUi,
} from "@/features/session/live-inline-ui";
import { reuseRows } from "@/features/session/row-identity";
import { useStreamArrival } from "@/features/session/stream-arrival";
import { beatFromWire } from "@/features/session/supplements";
import { t } from "@/i18n";
import { installDomShim } from "@/testing/dom-shim";
import { TYPE_STEPS, type TypeStepName } from "@/ui/tokens.gen";

// Mount the real block/inline component tree; only native adapters/providers are
// replaced. This proves dispatch/actions, not native layout (browser/device QA).
const host = vi.hoisted(() => ({
	tasks: new Map<string, { press?: () => void; checked?: boolean }>(),
	buttons: new Map<
		string,
		{
			press?: () => void;
			checked?: boolean;
			expanded?: boolean;
			ariaChecked?: boolean;
			ariaExpanded?: boolean;
			disabled?: boolean;
		}
	>(),
	links: [] as {
		label: string;
		press: (event: {
			stopPropagation: () => void;
			preventDefault: () => void;
		}) => void;
	}[],
	open: vi.fn(async (_url: string) => undefined),
	copies: [] as (() => void)[],
	disclosure: null as {
		node: HTMLButtonElement;
		expanded: boolean;
		press: () => void;
	} | null,
	/* Every Pressable's accessibility contract, in mount order (PR #233 R1, M1). */
	pressables: [] as {
		accessible?: boolean;
		accessibilityRole?: string;
		longPress: boolean;
	}[],
	os: "web" as "web" | "ios" | "android",
	/* What `useWindowDimensions` reports: the table seeds its column width
	 *  from it before `onLayout` (which static markup never fires). */
	window: { width: 390, height: 844 },
	/* The reader's text-scale preference (`useTextScale().scale`). */
	scale: 1,
	platformScale: 1,
	markdownImageLoads: [] as unknown[],
	imageGridRenders: [] as Record<string, unknown>[],
}));
/* The chart's plot is wrapped in `DrawerSwipeClaim`, which imports
 *  gesture-handler at module scope; its Node reduction is the shared one. */
vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});
vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	/* The host's styling props are serialised onto the markup (`data-class`,
	 *  `data-style`, `data-testid`) so a test can read the layout CONTRACT the
	 *  component hands the native host — the shared column widths and the code
	 *  face — without a layout engine. */
	const hostProps = (props: {
		className?: string;
		style?: unknown;
		testID?: string;
	}) => ({
		"data-class": props.className,
		"data-style": props.style ? JSON.stringify(props.style) : undefined,
		"data-testid": props.testID,
	});
	const text = ({
		children,
		accessibilityRole,
		accessibilityActions,
		onPress,
		ref,
		...rest
	}: {
		children: ReactNode;
		accessibilityRole?: string;
		accessibilityActions?: { name: string }[];
		ref?: Ref<HTMLElement>;
		className?: string;
		style?: unknown;
		testID?: string;
		onPress?: (event: {
			stopPropagation: () => void;
			preventDefault: () => void;
		}) => void;
	}) => {
		if (accessibilityRole === "link" && onPress)
			host.links.push({ label: String(children), press: onPress });
		return createElement(
			accessibilityRole === "link" ? "a" : "span",
			{
				ref,
				role: accessibilityRole,
				"data-actions": accessibilityActions?.map((a) => a.name).join(","),
				...hostProps(rest),
			},
			children,
		);
	};
	const view = ({
		children,
		ref,
		...rest
	}: {
		children: ReactNode;
		ref?: Ref<HTMLElement>;
		className?: string;
		style?: unknown;
		testID?: string;
		accessible?: boolean;
		accessibilityRole?: string;
		onTouchMove?: unknown;
	}) => {
		/* The iOS selection wrapper is a plain View that reads its hold from raw
		 *  touches (`@/ui/touch-press`; a Pressable there stopped a table inside
		 *  from scrolling). `onTouchMove` marks it, and it is recorded beside the
		 *  Pressables so the accessibility contract below still covers it. */
		if (rest.onTouchMove !== undefined) {
			host.pressables.push({
				accessible: rest.accessible,
				accessibilityRole: rest.accessibilityRole,
				longPress: true,
			});
		}
		return createElement("div", { ...hostProps(rest), ref }, children);
	};
	// React Native's Linking.openURL immediately dereferences its instance receiver;
	// keep that constraint so passing an unbound method cannot silently pass tests.
	class LinkingMock {
		_validateURL(_url: string): void {}

		openURL(url: string): Promise<unknown> {
			this._validateURL(url);
			return host.open(url);
		}
	}
	return {
		Text: text,
		View: view,
		ScrollView: view,
		Pressable: ({
			children,
			onLongPress,
			onPress,
			accessible,
			accessibilityRole,
			accessibilityState,
			"aria-checked": ariaChecked,
			"aria-expanded": expanded,
			accessibilityLabel,
		}: {
			children: ReactNode;
			onLongPress?: () => void;
			onPress?: () => void;
			accessibilityState?: {
				checked?: boolean;
				expanded?: boolean;
				disabled?: boolean;
			};
			"aria-checked"?: boolean;
			"aria-expanded"?: boolean;
			accessibilityLabel?: string;
			accessible?: boolean;
			accessibilityRole?: string;
		}) => {
			if (accessibilityLabel)
				host.buttons.set(accessibilityLabel, {
					press: onPress,
					ariaChecked,
					ariaExpanded: expanded,
					...accessibilityState,
				});
			if (accessibilityRole === "checkbox" && accessibilityLabel)
				host.tasks.set(accessibilityLabel, {
					press: onPress,
					checked: accessibilityState?.checked,
				});
			if (onLongPress) host.copies.push(onLongPress);
			host.pressables.push({
				accessible,
				accessibilityRole,
				longPress: onLongPress !== undefined,
			});
			if (accessibilityRole === "checkbox")
				return createElement(
					"button",
					{
						role: accessibilityRole,
						"aria-label": accessibilityLabel,
						"aria-checked": ariaChecked,
						"data-native-checked": String(accessibilityState?.checked),
					},
					children,
				);
			return expanded !== undefined
				? createElement(
						"button",
						{
							"aria-expanded": expanded,
							"aria-label": accessibilityLabel,
							ref: (node: HTMLButtonElement | null) => {
								if (node && onPress)
									host.disclosure = { node, expanded, press: onPress };
							},
						},
						children,
					)
				: view({ children });
		},
		Platform: {
			get OS() {
				return host.os;
			},
			select: (options: Record<string, unknown>) =>
				host.os in options ? options[host.os] : options.default,
		},
		Linking: new LinkingMock(),
		useWindowDimensions: () => host.window,
		// Inline charts: an inert entrance fade and gesture responder.
		Animated: {
			View: view,
			Value: class {
				setValue() {}
				stopAnimation() {}
			},
			timing: () => ({ start() {} }),
		},
		AccessibilityInfo: { isReduceMotionEnabled: async () => true },
		PanResponder: { create: () => ({ panHandlers: {} }) },
	};
});
vi.mock("react-native-svg", async () => {
	const { createElement } = await import("react");
	const node = ({ children }: { children: ReactNode }) =>
		createElement("svg", null, children);
	return {
		default: node,
		Circle: node,
		Defs: node,
		Line: node,
		LinearGradient: node,
		Path: node,
		Polyline: node,
		Rect: node,
		Stop: node,
	};
});
vi.mock("lucide-react-native", () => ({
	Check: () => null,
	Pencil: () => null,
	ChevronUp: () => null,
	ChevronDown: () => null,
	X: () => null,
}));
vi.mock("expo-clipboard", () => ({
	setStringAsync: vi.fn(async () => undefined),
}));
vi.mock("@/features/session/components/inline-image-grid", async () => {
	const React = await import("react");
	return {
		InlineImageGrid: (props: Record<string, unknown>) => {
			host.imageGridRenders.push(props);
			return React.createElement(
				"span",
				{ "data-stub-image-grid": "yes" },
				"synthetic-image-grid",
			);
		},
	};
});
vi.mock("@/features/session/components/markdown-image", async () => {
	const React = await import("react");
	return {
		MarkdownImage: (props: { load: unknown }) => {
			host.markdownImageLoads.push(props.load);
			return React.createElement("span", null, "synthetic-image-placeholder");
		},
	};
});
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "#ffffff",
	useTheme: () => ({ active: { colors: {} }, chart: [], theme: "light" }),
}));
vi.mock("@/ui/direction", () => ({
	useIsRTL: () => false,
	useDirection: () => "ltr",
	LTR_TEXT: { writingDirection: "ltr" },
	TEXT_END_CLASS: "web:text-end native:text-right",
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({
		scale: host.scale,
		effectiveScale: host.scale * host.platformScale,
	}),
}));
vi.mock("@/features/session/table-scroll-hook", () => ({
	forcedTableScroll: () => null,
}));

import { InlineReplyBar, InlineReplyHost } from "./inline-reply-card";
import { inlineUiData, inlineUiPlainText } from "./inline-ui-preview";
import { Markdown } from "./markdown";

function nodeText(node: Node): string {
	return node.nodeValue ?? Array.from(node.childNodes, nodeText).join("");
}

function ownsNode(owner: Node, child: Node): boolean {
	for (let node: Node | null = child; node; node = node.parentNode) {
		if (node === owner) return true;
	}
	return false;
}

async function withWebMount(
	work: (host: ReturnType<typeof webMount>) => Promise<void>,
) {
	const host = webMount();
	try {
		await work(host);
	} finally {
		await act(async () => host.root.unmount());
		host.dom.dispose();
	}
}

function webMount() {
	host.os = "web";
	const dom = installDomShim();
	const container = dom.container as Element;
	const doc = container.ownerDocument;
	const root = createRoot(container);
	const fades: {
		node: HTMLElement;
		cancel: ReturnType<typeof vi.fn>;
		keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
		options?: number | KeyframeAnimationOptions;
	}[] = [];
	const listeners = new Set<EventListenerOrEventListenerObject>();
	let chosen: Node[] = [];
	const create = doc.createElement.bind(doc);
	const add = doc.addEventListener.bind(doc);
	const remove = doc.removeEventListener.bind(doc);
	Object.assign(doc, {
		createElement(tag: string) {
			const node = create(tag);
			Object.assign(node, {
				tagName: tag.toUpperCase(),
				nodeName: tag.toUpperCase(),
			});
			Object.defineProperty(node, "isConnected", {
				get: () => ownsNode(container, node),
			});
			// React's single-text fast path writes textContent, whereas the basic
			// shim only stores a string. Give that path an inspectable text node.
			Object.defineProperty(node, "textContent", {
				get: () => Array.from(node.childNodes, nodeText).join(""),
				set(text: string) {
					for (const child of Array.from(node.childNodes))
						node.removeChild(child);
					if (text) node.appendChild(doc.createTextNode(text));
				},
			});
			node.animate = vi.fn((keyframes, options) => {
				const cancel = vi.fn();
				fades.push({ node, cancel, keyframes, options });
				return { cancel } as unknown as Animation;
			});
			return node;
		},
		// React uses the namespace factory for the mocked SVG plot element.
		createElementNS: (_namespace: string, tag: string) =>
			doc.createElement(tag),
		getSelection: () => ({
			isCollapsed: chosen.length === 0,
			rangeCount: chosen.length === 0 ? 0 : 1,
			// The shim has no live Range. Model endpoint ancestry here; the
			// browser replay checks actual Range endpoints, offsets and text.
			getRangeAt: () => ({
				intersectsNode: (node: Node) =>
					chosen.some((endpoint) => ownsNode(node, endpoint)),
			}),
		}),
		addEventListener(
			type: string,
			listener: EventListenerOrEventListenerObject,
		) {
			if (type === "selectionchange") listeners.add(listener);
			else add(type, listener);
		},
		removeEventListener(
			type: string,
			listener: EventListenerOrEventListenerObject,
		) {
			if (type === "selectionchange") listeners.delete(listener);
			else remove(type, listener);
		},
	});
	const motion = {};
	return {
		container,
		dom,
		fades,
		root,
		draw: async (
			text: string,
			previousText?: string,
			streaming = true,
			assistantParts?: readonly AssistantPart[],
		) =>
			act(async () =>
				root.render(
					createElement(Markdown, {
						text,
						assistantParts,
						streaming,
						arrival:
							previousText === undefined
								? null
								: { previousText, sealed: false },
						motion: streaming ? motion : null,
					}),
				),
			),
		select: (...nodes: Node[]) => {
			chosen = nodes;
		},
		clearSelection: async () =>
			act(async () => {
				chosen = [];
				for (const listener of listeners) {
					if (typeof listener === "function")
						listener(new Event("selectionchange"));
				}
			}),
	};
}

it.each(["prefix", "suffix", "crossing", "unrelated"])(
	"handles %s selection across a matching final without replaying the fade",
	async (selection) => {
		await withWebMount(
			async ({ container, draw, fades, select, clearSelection }) => {
				const seed = "Existing prose.";
				const text = `${seed} Select these words.`;
				await draw(seed);
				await draw(text, seed);
				expect(fades).toHaveLength(1);
				const fade = fades[0];
				const span = fade?.node.parentNode;
				const prefix = span?.childNodes[0];
				const suffix = fade?.node.childNodes[0];
				if (!fade || !span || !prefix || !suffix)
					throw new Error("Missing selectable split nodes");
				const { node, cancel } = fade;
				expect(nodeText(prefix)).toBe(seed);
				expect(nodeText(suffix)).toBe(" Select these words.");
				if (selection === "unrelated") select(container);
				else if (selection === "prefix") select(prefix);
				else if (selection === "suffix") select(suffix);
				else select(prefix, suffix);
				await draw(text, undefined, false);
				expect(cancel).toHaveBeenCalledOnce();
				expect(fades).toHaveLength(1);
				expect(nodeText(container)).toBe(text);
				if (selection === "unrelated") {
					expect(node.parentNode).toBeNull();
				} else {
					expect(prefix.parentNode).toBe(span);
					expect(suffix.parentNode).toBe(node);
					expect(node.parentNode).toBe(span);
				}
				await clearSelection();
				expect(node.parentNode).toBeNull();
				expect(nodeText(container)).toBe(text);
			},
		);
	},
);

it("cancels prose paint when an open fence becomes code without restarting or replacing the wrapper", async () => {
	await withWebMount(async ({ draw, fades }) => {
		const seed = "Existing paragraph.";
		const prose = `${seed}\n\n\x60\x60`;
		const code = `${prose}\x60sh\nprintf adopted\n\x60\x60\x60`;
		await draw(seed);
		await draw(prose, seed);
		expect(fades).toHaveLength(1);
		const fade = fades[0];
		if (!fade) throw new Error("Missing prose fade");
		expect(fade.keyframes).toEqual([{ opacity: 0.55 }, { opacity: 1 }]);
		await draw(code, prose);
		expect(fade.cancel).toHaveBeenCalledOnce();
		expect(fades).toHaveLength(1);
		expect(fade.node.isConnected).toBe(true);
		expect(nodeText(fade.node)).toContain("printf adopted");
	});
});

it("fades code from fresh source even if the preceding paragraph grows, without fading replay or adopted source", async () => {
	await withWebMount(async ({ draw, fades }) => {
		const seed = "Existing paragraph.";
		const live = `${seed} More prose.\n\n\x60\x60\x60sh\nprintf hello\n\x60\x60\x60`;
		await draw(seed);
		await draw(live, seed);
		const hosts = fades.map(({ node }) => [
			node.tagName.toLowerCase(),
			nodeText(node),
		]);
		expect(hosts).toEqual([
			["span", " More prose."],
			["div", expect.stringContaining("printf hello")],
		]);
		expect(fades[0]?.keyframes).toEqual([{ opacity: 0.55 }, { opacity: 1 }]);
		expect(fades[1]?.keyframes).toEqual([{ opacity: 0.96 }, { opacity: 1 }]);
		expect(fades[1]?.options).not.toHaveProperty("delay");
		await draw(live); // An identical snapshot has no birth cue.
		expect(fades).toHaveLength(2);
	});
	await withWebMount(async ({ container, draw, fades }) => {
		const oldFence = "Existing paragraph.\n\n\x60\x60";
		await draw(oldFence);
		await draw(`${oldFence}\x60sh\nprintf adopted\n\x60\x60\x60`, oldFence);
		expect(nodeText(container)).toContain("printf adopted");
		expect(fades).toHaveLength(0);
	});
});

it("retires cancelled and skipped block births when Reduce Motion is turned off", async () => {
	await withWebMount(async ({ root, fades }) => {
		function Live({ text, reduce }: { text: string; reduce: boolean }) {
			const row = {
				id: "assistant",
				kind: "assistant",
				text,
			} as TranscriptEntry;
			const { arrival, motion } = useStreamArrival(
				"session",
				1,
				row,
				row.id,
				[row],
				reduce,
			);
			return createElement(Markdown, {
				text,
				streaming: true,
				arrival,
				motion,
			});
		}
		const draw = async (text: string, reduce = false) =>
			act(async () => root.render(createElement(Live, { text, reduce })));
		await draw("Seed paragraph.");
		const live = "Seed paragraph.\n\nFirst block.";
		await draw(live);
		expect(fades).toHaveLength(1);
		await draw(live, true);
		expect(fades[0]?.cancel).toHaveBeenCalledOnce();
		await draw(live);
		expect(fades).toHaveLength(1);
		const skipped = `${live}\n\nSkip this block.`;
		await draw(skipped, true);
		await draw(skipped);
		expect(fades).toHaveLength(1);
		await draw(`${skipped}\n\nNext fresh block.`);
		expect(fades).toHaveLength(2);
		expect(fades[1]?.node.textContent).toBe("Next fresh block.");
	});
});

import { GroupInsetContext } from "./trace-rail";

const INLINE_UI_ORDER =
	/Before 😀[\s\S]*Daily counts[\s\S]*Monday[\s\S]*17[\s\S]*After the grid/;
const END_ALIGNED_BULLET =
	/data-class="[^"]*web:text-end native:text-right[^"]*"[^>]*>•/;

describe("rendered assistant markdown dispatch", () => {
	beforeEach(() => {
		host.links = [];
		host.copies = [];
		host.pressables = [];
		host.open.mockClear();
	});
	// These physical indices and stamps come from Core's CommonMark owner.
	it.each([
		{
			text: "- ```md\n  - [x] ExampleInItem\n  ```\n- [ ] RealItem",
			labels: ["RealItem"],
			source: "a35b6a98",
			index: 1,
		},
		{
			text: "- normal\n\n      - [x] indented_example\n\n- [ ] Actual",
			labels: ["Actual"],
			source: "6bd8bde1",
			index: 1,
		},
		{
			text: "- [ ] Parent\n  continuation\n    - [ ] Nested",
			labels: ["Parent", "Nested"],
			source: "367eb71c",
			index: 1,
		},
		{
			text: "    - [ ] Example\n\n- [ ] Work",
			labels: ["Work"],
			source: "6ab4e564",
			index: 1,
		},
		{
			text: "- [ ] Café 🍜\r\n- [X] Arroz",
			labels: ["Café 🍜", "Arroz"],
			source: "b6c908c5",
			index: 1,
		},
		{
			text: "- [ ] First\r\n- [ ] Second\r\n- [ ] Third",
			labels: ["First", "Second", "Third"],
			source: "b11a5ea5",
			index: 2,
		},
	])(
		"binds only eligible checklist rows for $source",
		async ({ text, labels, source, index }) => {
			await withWebMount(async ({ root }) => {
				host.tasks.clear();
				const send = vi.fn();
				const store = createChecklist(async (change) => {
					if (change) send(change);
					return { revision: 0, items: {} };
				});
				await act(async () =>
					root.render(
						createElement(
							ChecklistContext.Provider,
							{ value: store },
							createElement(Markdown, { messageId: "answer", text }),
						),
					),
				);
				expect([...host.tasks.keys()]).toEqual(labels);
				const selected = host.tasks.get(labels.at(-1) ?? "");
				await act(async () => selected?.press?.());
				expect(send).toHaveBeenCalledWith({
					message_id: "answer",
					source,
					index,
					checked: !selected?.checked,
					expected_revision: 0,
				});
			});
		},
	);

	it("keeps a hydrated checklist usable through failed reads and rolls back rejected writes", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		try {
			await withWebMount(async ({ root, container }) => {
				let reads = 0;
				let writes = 0;
				const store = createChecklist(async (change) => {
					if (change) {
						if (++writes === 1) throw new Error("rejected");
					} else if (++reads !== 2) throw new Error("offline");
					return {
						revision: 2,
						items: {
							a: { 1: { revision: 2, checked: true, source: "6ab4e564" } },
						},
					};
				});
				await act(async () =>
					root.render(
						createElement(
							ChecklistContext.Provider,
							{ value: store },
							createElement(Markdown, {
								messageId: "a",
								text: "    - [ ] Example\n\n- [ ] Work",
							}),
							createElement(Markdown, { messageId: "b", text: "- [ ] Tea" }),
						),
					),
				);
				expect(host.tasks.get("Work")?.press).toBeUndefined();
				expect(
					nodeText(container).split(t("relay.health.reconnecting")),
				).toHaveLength(2);
				await act(async () => {
					await vi.advanceTimersByTimeAsync(4500);
				});
				expect(reads).toBe(4);
				expect(host.tasks.get("Work")?.checked).toBe(true);
				expect(nodeText(container)).not.toContain(
					t("relay.transcript.checklist_failed"),
				);
				await act(async () => host.tasks.get("Work")?.press?.());
				expect(host.tasks.get("Work")?.checked).toBe(true);
				expect(nodeText(container)).toContain(
					t("relay.transcript.checklist_failed"),
				);
				await act(async () => host.tasks.get("Work")?.press?.());
				expect(writes).toBe(2);
				expect(nodeText(container)).not.toContain(
					t("relay.transcript.checklist_failed"),
				);
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("aligns bullets to the reading end only when sharing a task column", () => {
		const list = (text: string) =>
			renderToStaticMarkup(
				createElement(Markdown, { messageId: "answer", text }),
			);
		expect(list("- [ ] Tea\n- Coffee")).toMatch(END_ALIGNED_BULLET);
		expect(list("- Tea\n- Coffee")).not.toMatch(END_ALIGNED_BULLET);
	});

	it("binds nested tasks after a widget and keeps examples and links independent", async () => {
		await withWebMount(async ({ root }) => {
			host.tasks.clear();
			const send = vi.fn();
			const store = createChecklist(async (change): Promise<ChecklistState> => {
				if (!change) return { revision: 0, items: {} };
				send(change);
				return {
					revision: 1,
					items: { answer: { 3: { ...change, revision: 1 } } },
				};
			});
			const assistantParts: AssistantPart[] = [
				{ kind: "markdown", text: "# Packing list\n- [ ] Tea\n- [x] Coffee\n" },
				{ kind: "ui", value: { type: "bar", title: "A", data: [["A", 1]] } },
				{
					kind: "markdown",
					text: "- [X] Coffee\n  - [ ] **Cup** [link](https://example.test)\n- bullet\n\n```md\n- [ ] Code\n```\n- [ ] 🍵",
				},
			];
			await act(async () =>
				root.render(
					createElement(
						ChecklistContext.Provider,
						{ value: store },
						createElement(Markdown, {
							messageId: "answer",
							text: "fallback",
							assistantParts,
						}),
					),
				),
			);
			expect([...host.tasks.keys()]).toEqual([
				"Tea",
				"Coffee",
				"Cup link",
				"🍵",
			]);
			expect(host.tasks.get("Coffee")?.checked).toBe(true);
			expect(host.tasks.get("Tea")?.checked).toBe(false);
			host.links[0]?.press({
				stopPropagation: vi.fn(),
				preventDefault: vi.fn(),
			});
			expect(host.open).toHaveBeenCalledOnce();
			expect(send).not.toHaveBeenCalled();
			await act(async () => host.tasks.get("Cup link")?.press?.());
			expect(send).toHaveBeenCalledWith({
				message_id: "answer",
				source: "1a9c9c70",
				checked: true,
				expected_revision: 0,
				index: 3,
			});
			expect(host.tasks.get("Cup link")?.checked).toBe(true);
		});
	});
	it("places typed blocks between exact prose and never interprets a literal lop-ui fence", () => {
		const legacy = '```lop-ui\n{"title":"Source code"}\n```';
		const unnegotiated = renderToStaticMarkup(
			createElement(Markdown, { text: legacy }),
		);
		expect(unnegotiated).toContain("lop-ui");
		expect(unnegotiated).toContain("&quot;title&quot;:&quot;Source code&quot;");
		const markup = renderToStaticMarkup(
			createElement(Markdown, {
				text: legacy,
				assistantParts: [
					{ kind: "markdown", text: "Before 😀\n" },
					{
						kind: "ui",
						value: {
							type: "spreadsheet",
							title: "Daily counts",
							columns: ["Day", "Count"],
							rows: [["Monday", 17]],
						},
					},
					{ kind: "markdown", text: "\nAfter the grid" },
				],
			}),
		);
		expect(markup).toMatch(INLINE_UI_ORDER);
		expect(markup).not.toContain("Source code");
	});

	it("adds one accessible disclosure without visually repeating the exact grid", () => {
		const value = {
			type: "series" as const,
			mode: "dual" as const,
			title: "Mixed units",
			labels: ["Monday"],
			unit: "items",
			rightUnit: "ms",
			series: [
				{ label: "Volume", values: [17009], axis: "left" as const },
				{ label: "Latency", values: [-12.375], axis: "right" as const },
			],
		};
		const markup = renderToStaticMarkup(
			createElement(Markdown, {
				text: "Legacy",
				assistantParts: [{ kind: "ui", value }],
			}),
		);
		expect(markup).toContain('aria-expanded="false"');
		expect(markup).toContain('aria-label="Chart data · Mixed units"');
		expect(markup).not.toContain("-12.375");
		expect(inlineUiPlainText(inlineUiData(value))).toBe(
			"Mixed units\n\tVolume\tLatency\nMonday\t17009 items\t-12.375 ms",
		);
	});

	it("routes image_grid inline UI parts to InlineImageGrid with session context or safe host fallback", async () => {
		const grid = {
			type: "image_grid" as const,
			title: "Before and after",
			columns: 2,
			images: [
				{ src: "/work/before.png", label: "Before" },
				{ src: "/work/after.png" },
			],
		};
		expect(inlineUiPlainText(inlineUiData(grid))).toBe(
			"Before and after\nBefore\t/work/before.png\nafter.png\t/work/after.png",
		);
		const loadInlineImage = vi.fn(async () => ({
			bytes: new Uint8Array(),
			mimeType: "image/png",
		}));
		host.imageGridRenders.length = 0;
		await withWebMount(async ({ root, container }) => {
			await act(async () => {
				root.render(
					createElement(Markdown, {
						text: "Fallback",
						assistantParts: [{ kind: "ui", value: grid }],
						imageGridContext: {
							sessionId: "sess-1",
							messageId: "row-9",
							loadInlineImage,
						},
					}),
				);
				await new Promise((resolve) => setTimeout(resolve, 30));
			});
			expect(nodeText(container)).toContain("synthetic-image-grid");
			expect(host.imageGridRenders).toHaveLength(1);
			expect(host.imageGridRenders[0]).toMatchObject({
				value: grid,
				sessionId: "sess-1",
				messageId: "row-9",
				partIndex: 0,
				loadInlineImage,
			});
			expect(nodeText(container)).not.toContain("Before\n");
		});

		host.imageGridRenders.length = 0;
		await withWebMount(async ({ root, container }) => {
			await act(async () => {
				root.render(
					createElement(Markdown, {
						messageId: "row-9",
						text: "Fallback",
						assistantParts: [{ kind: "ui", value: grid }],
					}),
				);
				await new Promise((resolve) => setTimeout(resolve, 30));
			});
			expect(nodeText(container)).toContain("synthetic-image-grid");
			expect(host.imageGridRenders[0]).toMatchObject({
				sessionId: "",
				messageId: "row-9",
				partIndex: 0,
				loadInlineImage: undefined,
			});
		});
		expect(loadInlineImage).not.toHaveBeenCalled();
	});

	it("keeps touched selections when collapsed and recycled; the dock reopens the live card, not desktop actions", async () => {
		await withWebMount(async ({ root, container }) => {
			const row = {
				id: "guide",
				kind: "assistant",
				final: true,
				text: "Legacy",
			} as TranscriptEntry;
			const entries = withInlineUi(
				{
					version: 1,
					messages: {
						guide: {
							version: 1,
							text: "Before\n",
							widgets: [
								{
									offset: 7,
									payload: {
										type: "preferences",
										title: "Trip",
										fields: [
											{
												kind: "single",
												id: "pace",
												label: "Pace",
												options: ["Slow", "Busy"],
											},
											{
												kind: "multi",
												id: "themes",
												label: "Themes",
												options: ["Art", "Food"],
												default: ["Food"],
											},
										],
									},
								},
								{
									offset: 7,
									payload: {
										type: "actions",
										title: "Tools",
										items: [{ label: "Look up", target: "browser" }],
									},
								},
							],
						},
					},
				},
				[row],
			);
			let state: InlineReplies | undefined;
			function Chat({
				mounted,
				blocked,
			}: {
				mounted: boolean;
				blocked: boolean;
			}) {
				state = useInlineReplies("guide-session", entries, blocked);
				return (
					<InlineReplyHost.Provider value={{ replies: state, busy: false }}>
						{mounted ? (
							<Markdown
								messageId={row.id}
								text={row.text}
								assistantParts={entries[0]?.[LIVE_INLINE_UI]}
							/>
						) : null}
						<InlineReplyBar replies={state} busy={false} />
					</InlineReplyHost.Provider>
				);
			}
			const render = async (mounted: boolean, blocked = false) => {
				host.buttons.clear();
				await act(async () =>
					root.render(<Chat mounted={mounted} blocked={blocked} />),
				);
			};
			const press = async (name: string) => {
				const button = host.buttons.get(name);
				if (!button?.press || button.disabled)
					throw new Error(`Missing enabled control ${name}`);
				await act(async () => button.press?.());
			};
			await render(true);
			expect(nodeText(container)).toContain(t("mobile.inline_reply.desktop"));
			expect(state?.count).toBe(1);
			await press("Pace: Busy");
			await press("Themes: Art");
			await press("Trip");
			expect(host.buttons.get("Trip")).toMatchObject({
				expanded: false,
				ariaExpanded: false,
			});
			await render(false);
			await press(t("mobile.inline_reply.pending", { count: 1 }));
			expect(state?.reveal?.id).toBe(row.id);
			await render(true);
			expect(host.buttons.get("Trip")).toMatchObject({
				expanded: true,
				ariaExpanded: true,
			});
			expect(host.buttons.get("Pace: Busy")).toMatchObject({
				checked: true,
				ariaChecked: true,
			});
			expect(host.buttons.get("Pace: Slow")).toMatchObject({
				checked: false,
				ariaChecked: false,
			});
			expect(host.buttons.get("Themes: Art")).toMatchObject({
				checked: true,
				ariaChecked: true,
			});
			expect(host.buttons.get("Themes: Food")?.checked).toBe(true);
			await render(true, true);
			expect(host.buttons.get("Themes: Art")?.disabled).toBe(true);
			expect(nodeText(container)).toContain(t("mobile.inline_reply.blocked"));
			expect(host.open).not.toHaveBeenCalled();
		});
	});

	it("keeps a reused SSE row interactive across history key order, but not an array revision", async () => {
		await withWebMount(async ({ root }) => {
			const row = {
				id: "trip",
				kind: "assistant",
				final: true,
				text: "Legacy",
			} as TranscriptEntry;
			const frame = (payload: unknown) =>
				withInlineUi(
					{
						version: 1,
						messages: {
							trip: { version: 1, text: "", widgets: [{ offset: 0, payload }] },
						},
					},
					[row],
				);
			const options = ["Slow", "Busy"];
			const sse = frame({
				fields: [
					{
						default: "Slow",
						id: "pace",
						kind: "single",
						label: "Pace",
						options,
					},
				],
				title: "Trip",
				type: "preferences",
			});
			const history = (choices: string[]) =>
				frame({
					type: "preferences",
					title: "Trip",
					fields: [
						{
							kind: "single",
							label: "Pace",
							options: choices,
							id: "pace",
							default: "Slow",
						},
					],
				});
			let state!: InlineReplies;
			function Chat({ entries }: { entries: typeof sse }) {
				state = useInlineReplies("trip", entries, false);
				const reused = reuseRows(sse, entries);
				return (
					<InlineReplyHost.Provider value={{ replies: state, busy: false }}>
						<Markdown
							text={row.text}
							messageId={row.id}
							assistantParts={reused[0]?.[LIVE_INLINE_UI]}
						/>
					</InlineReplyHost.Provider>
				);
			}
			await act(async () => root.render(<Chat entries={sse} />));
			const [key] = state.cards.keys();
			if (!key) throw new Error("Missing decoded card");
			await act(async () => state.open({ key, kind: "review" }));
			await act(async () => state.editor?.edit("Please include no stairs."));
			const editor = state.editor;
			host.buttons.clear();
			const refreshed = history(options);
			expect(reuseRows(sse, refreshed)).toBe(sse);
			await act(async () => root.render(<Chat entries={refreshed} />));
			expect(state.editor?.identity).toBe(editor?.identity);
			expect(state.editor?.revision).toBe(editor?.revision);
			expect(host.buttons.get("Pace: Slow")?.checked).toBe(true);
			await act(async () => host.buttons.get("Pace: Slow")?.press?.());
			expect(state.editor?.draft).toBe("Please include no stairs.");
			expect(state.editor?.revision).toBe(editor?.revision);
			await act(async () => host.buttons.get("Pace: Busy")?.press?.());
			expect(state.editor?.revision).not.toBe(editor?.revision);
			expect(state.editor?.draft).toBe(
				"Trip:\n- Pace: Busy\n\nPlease include no stairs.",
			);
			await act(async () => editor?.accepted());
			expect(state.count).toBe(1);
			await act(async () =>
				root.render(<Chat entries={history([...options].reverse())} />),
			);
			expect(state.editor).toBeNull();
			expect(state.cards.has(key)).toBe(false);
		});
	});

	it("updates answers alongside review edits and counts new field, review and prompt work again", async () => {
		await withWebMount(async ({ root }) => {
			const field = {
				kind: "text" as const,
				id: "note",
				label: "Note",
				default: "Museum",
			};
			const entries = withInlineUi(
				{
					version: 1,
					messages: {
						trip: {
							version: 1,
							text: "",
							widgets: [
								{
									offset: 0,
									payload: {
										type: "preferences",
										title: "Trip",
										fields: [field],
									},
								},
								{
									offset: 0,
									payload: {
										type: "actions",
										title: "Next",
										items: [{ label: "Go", prompt: "Go" }],
									},
								},
							],
						},
					},
				},
				[
					{
						id: "trip",
						kind: "assistant",
						final: true,
						text: "Legacy",
					} as TranscriptEntry,
				],
			);
			let state!: InlineReplies;
			function Chat() {
				state = useInlineReplies("trip", entries, false);
				return null;
			}
			await act(async () => root.render(<Chat />));
			const [key, action] = state.cards.keys();
			if (!key || !action) throw new Error("Missing decoded cards");
			const review = () => act(async () => state.open({ key, kind: "review" }));
			const prompt = () =>
				act(async () =>
					state.open({ key: action, kind: "prompt", index: 0, prompt: "Go" }),
				);
			await review();
			const original = state.editor?.revision;
			await act(async () =>
				state.editor?.edit(`${state.editor.draft}\nPlease include no stairs.`),
			);
			expect(state.editor?.revision).not.toBe(original);
			await act(async () => state.editor?.accepted());
			expect(state.count).toBe(1);
			await act(async () => state.open({ key, kind: "field", field }));
			await act(async () => state.editor?.edit("Gallery"));
			expect(state.count).toBe(2);
			await act(async () => state.editor?.review?.());
			expect(state.editor?.draft).toBe(
				"Trip:\n- Note: Gallery\nPlease include no stairs.",
			);
			await act(async () => state.editor?.accepted());
			await review();
			await act(async () => state.editor?.edit("No stairs, please."));
			expect(state.count).toBe(2);
			await prompt();
			await act(async () => state.editor?.accepted());
			expect(state.count).toBe(1);
			await prompt();
			await act(async () => state.editor?.edit("Keep going"));
			expect(state.count).toBe(2);
		});
	});

	it("parks a put-back literal without a generated card, revokes on Ask or owner change", async () => {
		await withWebMount(async ({ root }) => {
			let replies!: InlineReplies;
			function Chat({ blocked, scope }: { blocked: boolean; scope: string }) {
				replies = useInlineReplies(scope, [], blocked);
				return <InlineReplyBar replies={replies} busy={false} />;
			}
			const draw = (blocked = false, scope = "A") =>
				act(async () => root.render(<Chat blocked={blocked} scope={scope} />));
			await draw();
			const restore = replies.restore;
			await act(async () => {
				expect(restore("local-1", "/compact", "dictated")).toBe(true);
			});
			expect(replies.cards.size).toBe(0);
			expect(replies.editor).toMatchObject({
				draft: "/compact",
				path: "dictated",
			});
			const first = replies.editor;
			await act(async () => replies.editor?.edit("/compact please"));
			expect(replies.editor?.revision).not.toBe(first?.revision);
			await act(async () => first?.accepted());
			await draw(true);
			expect(replies.editor).toBeNull();
			expect(restore("local-2", "Blocked")).toBe(false);
			await draw();
			const reopen = () =>
				act(async () =>
					host.buttons
						.get(t("mobile.inline_reply.pending", { count: 1 }))
						?.press?.(),
				);
			await reopen();
			expect(replies.editor?.draft).toBe("/compact please");
			await act(async () =>
				host.buttons.get(t("mobile.inline_reply.close"))?.press?.(),
			);
			expect(replies.editor).toBeNull();
			await reopen();
			await act(async () => replies.editor?.accepted());
			expect(replies.count).toBe(0);
			await act(async () => {
				expect(restore("local-2", "Other")).toBe(true);
			});
			await draw(false, "B");
			expect(restore("old-scope", "Old")).toBe(false);
			expect(replies.count).toBe(0);
			expect(replies.editor).toBeNull();
		});
	});

	it("keeps a negotiated chart open and unfaded through the matching final", async () => {
		await withWebMount(async ({ container, draw, fades }) => {
			const seed = "Existing prose.";
			const parts: AssistantPart[] = [
				{ kind: "markdown", text: seed },
				{
					kind: "ui",
					value: { type: "bar", title: "Readings", data: [["Exact", 1.765]] },
				},
			];
			const legacy = `${seed}\n\nLegacy chart listing`;
			await draw(seed);
			await draw(legacy, seed, true, parts);
			const disclosure = host.disclosure;
			if (!disclosure) throw new Error("Missing mounted chart disclosure");
			expect(disclosure.expanded).toBe(false);
			await act(async () => disclosure.press());
			expect(host.disclosure?.expanded).toBe(true);

			// Real SSE decoding can reconstruct the sidecar on the final frame.
			await draw(legacy, undefined, false, structuredClone(parts));
			expect(host.disclosure?.node).toBe(disclosure.node);
			expect(host.disclosure?.expanded).toBe(true);
			expect(nodeText(container)).toContain("1.765");
			expect(nodeText(container)).not.toContain("Legacy chart listing");
			expect(fades).toHaveLength(0);
		});
	});

	it.each([
		"[Reuters](https://www.reuters.com/world/)",
		"- **[Reuters](https://www.reuters.com/world/)**",
		"# [Reuters](https://www.reuters.com/world/)",
		"> [Reuters](https://www.reuters.com/world/)",
		"| Source |\n| --- |\n| [Reuters](https://www.reuters.com/world/) |",
	])("mounts an accessible actionable label in %s", async (source) => {
		const markup = renderToStaticMarkup(
			createElement(Markdown, { text: source }),
		);
		expect(markup).toContain('role="link"');
		expect(markup).not.toContain("[Reuters]");
		expect(host.links).toHaveLength(1);
		expect(host.links[0]?.label).toBe("Reuters");
		const stopPropagation = vi.fn();
		host.links[0]?.press({ stopPropagation, preventDefault: vi.fn() });
		await Promise.resolve();
		expect(stopPropagation).toHaveBeenCalledOnce();
		expect(host.open).toHaveBeenCalledExactlyOnceWith(
			"https://www.reuters.com/world/",
		);
	});
	it.each([
		{
			name: "Markdown youtube.com/watch link",
			source: "[YouTube](https://www.youtube.com/watch?v=abc123)",
			label: "YouTube",
			href: "https://www.youtube.com/watch?v=abc123",
		},
		{
			name: "Markdown youtu.be link",
			source: "[YouTube](https://youtu.be/abc123)",
			label: "YouTube",
			href: "https://youtu.be/abc123",
		},
		{
			name: "bare youtube.com/watch URL",
			source: "https://www.youtube.com/watch?v=abc123",
			label: "https://www.youtube.com/watch?v=abc123",
			href: "https://www.youtube.com/watch?v=abc123",
		},
		{
			name: "bare youtu.be URL",
			source: "https://youtu.be/abc123",
			label: "https://youtu.be/abc123",
			href: "https://youtu.be/abc123",
		},
	])(
		"dispatches $name through the native receiver",
		async ({ source, label, href }) => {
			const markup = renderToStaticMarkup(
				createElement(Markdown, { text: source }),
			);
			expect(markup).toContain('role="link"');
			expect(host.links.map((link) => link.label)).toEqual([label]);
			host.links[0]?.press({
				stopPropagation: vi.fn(),
				preventDefault: vi.fn(),
			});
			await Promise.resolve();
			expect(host.open).toHaveBeenCalledExactlyOnceWith(href);
		},
	);
	it.each(["]", "["])(
		"dispatches a linked code-span label containing %s",
		async (bracket) => {
			const markup = renderToStaticMarkup(
				createElement(Markdown, {
					text: `[a \`${bracket}\` b](https://example.com)`,
				}),
			);
			expect(markup.match(/role="link"/g)).toHaveLength(3);
			expect(host.links.map((link) => link.label)).toEqual([
				"a ",
				bracket,
				" b",
			]);
			for (const link of host.links) {
				link.press({ stopPropagation: vi.fn(), preventDefault: vi.fn() });
				await Promise.resolve();
			}
			expect(host.open.mock.calls).toEqual(
				Array.from({ length: 3 }, () => ["https://example.com"]),
			);
		},
	);
	it.each([
		'https://example.com "literal `"',
		"https://example.com/`",
		'https://example.com "escaped \\" quote `"',
	])(
		"keeps both labels actionable after opaque destination %s",
		async (destination) => {
			const markup = renderToStaticMarkup(
				createElement(Markdown, {
					text: `[one](${destination}) [two](https://example.org) \`code\``,
				}),
			);
			expect(host.links.map((link) => link.label)).toEqual(["one", "two"]);
			expect(markup).not.toContain("[two]");
			expect(markup).toContain("code");
			for (const link of host.links) {
				link.press({ stopPropagation: vi.fn(), preventDefault: vi.fn() });
				await Promise.resolve();
			}
			expect(host.open.mock.calls).toEqual([
				[
					destination.startsWith("https://example.com/`")
						? "https://example.com/`"
						: "https://example.com",
				],
				["https://example.org"],
			]);
		},
	);
	it("never wires unsafe links or link-shaped inline/fenced code", () => {
		const markup = renderToStaticMarkup(
			createElement(Markdown, {
				text: "[unsafe](javascript:alert(1)) <script>alert(1)</script>\n\n`[code](https://example.com)`\n\n```ts\n[fenced](https://example.com)\n```",
			}),
		);
		expect(host.links).toHaveLength(0);
		expect(host.open).not.toHaveBeenCalled();
		expect(markup).toContain("&lt;script&gt;");
		expect(markup).toContain("[code](https://example.com)");
		expect(markup).toContain("[fenced](https://example.com)");
	});
});

/* The operator's report (iPhone build 773): the "wait & bash sleep — Actual
 *  Impact" answer, reconstructed from the screenshot's visible cells. Its
 *  label column carries inline code and is the longest column, which is what
 *  made each row's flex layout settle on different boundaries. */
const IMPACT_ANSWER = [
	"Your instinct on `wait` was spot-on — once I separated **true** `wait_ms` **timeouts** from event-driven early returns, the picture changed completely:",
	"",
	"### `wait` & `bash sleep` — Actual Impact",
	"",
	"| Pattern | Calls (%) | 24h Calls | Lifetime | 24h Cost |",
	"| --- | --- | --- | --- | --- |",
	"| `wait` early return (inbound message) | 4,121 (46.3%) | 550 | $66.64 | $8.12 |",
	"| `wait` child settled | 2,266 (25.5%) | 114 | $24.79 | $1.66 |",
	"| `hub`/peer wake-ups | 1,083 (12.2%) | 115 | $6.28 | $0.97 |",
	"| true `wait_ms` timeouts | 663 (7.4%) | 123 | $10.91 | $0.40 |",
	"| `bash sleep` (any), 484 CI polls | 13 | $1.28 | $0.40 | 54% (161/296) |",
	"",
	"```bash",
	"lop wait --job 4f2c --wait-ms 600000   # long line that must scroll, never wrap",
	"```",
].join("\n");

/* Rows are found by their test ids and each row's cells are the cell styles
 *  between it and the next row marker; the table is the only owner of either id. */
const ROW_MARK = /data-testid="md-table-(?:head|row)"/g;
const CELL_STYLE = /data-style="([^"]*)" data-testid="md-table-cell"/g;
const decodeQuotes = (value: string) => value.replace(/&quot;/g, '"');
/** Any horizontal or all-side padding utility, on any platform variant. */
const CHIP_PADDING = /(^|\s)(web:)?p[xse]?-/;
const INLINE_CHIP =
	/<span data-class="([^"]*)"(?: data-style="([^"]*)")?>wait<\/span>/;
const FENCE_BODY =
	/<span data-class="[^"]*font-mono[^"]*" data-style="([^"]*)">lop wait/;

describe("operator report: table columns and code faces (build 773)", () => {
	beforeEach(() => {
		host.os = "web";
	});

	it("gives the header and every body row the SAME explicit column widths", () => {
		const markup = renderToStaticMarkup(
			createElement(Markdown, { text: IMPACT_ANSWER }),
		);
		const marks = [...markup.matchAll(ROW_MARK)].map((mark) => mark.index ?? 0);
		const rows = marks.map((start, index) =>
			[...markup.slice(start, marks[index + 1]).matchAll(CELL_STYLE)].map(
				(cell) =>
					JSON.parse(decodeQuotes(cell[1] ?? "{}")) as Record<string, number>,
			),
		);
		// One header + five body rows, five cells each.
		expect(rows).toHaveLength(6);
		for (const row of rows) expect(row).toHaveLength(5);
		const header = rows[0] ?? [];
		for (const cell of header) {
			// A fixed width, not a flex share: a row-local flex pass is what let
			// each iOS row settle on its own boundaries.
			expect(cell.width).toBeGreaterThan(0);
			expect(cell.flexGrow ?? 0).toBe(0);
			expect(cell.flexShrink).toBe(0);
		}
		for (const row of rows.slice(1))
			expect(row.map((cell) => cell.width)).toEqual(
				header.map((cell) => cell.width),
			);
	});

	it("renders inline code as a mono chip, natively naming a bundled face", () => {
		for (const os of ["web", "ios", "android"] as const) {
			host.os = os;
			const markup = renderToStaticMarkup(
				createElement(Markdown, { text: "Use `wait` not `bash sleep`." }),
			);
			const chip = markup.match(INLINE_CHIP);
			expect(chip).not.toBeNull();
			expect(chip?.[1]).toContain("font-mono");
			// `elevated`, not `sunken`: sunken is the header's own fill, so a
			// backticked header cell drew no chip at all (PR #224 m2 / D1).
			expect(chip?.[1]).toContain("bg-elevated");
			expect(chip?.[1]).not.toContain("bg-sunken");
			// No chip padding: 2pt is off space.scale (U-42) and unpriced width
			// that broke a 64-char digest in its column (U-39) — CI 42948464285.
			expect(chip?.[1]).not.toMatch(CHIP_PADDING);
			const style = chip?.[2] ? JSON.parse(decodeQuotes(chip[2])) : {};
			// React Native cannot resolve a CSS fallback LIST: the theme's
			// `--font-mono` stack silently became the system face on iPhone.
			expect(style.fontFamily).toBe(
				os === "web" ? undefined : "JetBrainsMono-Regular",
			);
			// No `calt` ligatures natively: `!=` must not draw as `≠` (D4).
			expect(style.fontVariant).toEqual(
				os === "web" ? undefined : ["no-contextual"],
			);
		}
	});

	it("gives a fenced block's body the bundled mono face natively", () => {
		host.os = "ios";
		const markup = renderToStaticMarkup(
			createElement(Markdown, { text: IMPACT_ANSWER }),
		);
		const body = markup.match(FENCE_BODY);
		expect(body).not.toBeNull();
		expect(JSON.parse(decodeQuotes(body?.[1] ?? "{}")).fontFamily).toBe(
			"JetBrainsMono-Regular",
		);
	});
});

describe("a fitting table's first frame is its settled frame (PR #224 m1 / D2)", () => {
	const FITS = "| Key | Value |\n| --- | --- |\n| `a` | b |";
	const cellWidths = (markup: string) => {
		const head = markup.indexOf('data-testid="md-table-head"');
		const row = markup.indexOf('data-testid="md-table-row"');
		return [...markup.slice(head, row).matchAll(CELL_STYLE)].map(
			(cell) =>
				(JSON.parse(decodeQuotes(cell[1] ?? "{}")) as { width: number }).width,
		);
	};
	const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

	beforeEach(() => {
		host.os = "web";
		host.window = { width: 390, height: 844 };
	});

	it("fills the seeded column before any onLayout has run", () => {
		// Static markup never fires onLayout, so this IS the first frame. QA
		// measured the fitting table at 356 px once settled at 390 (390 − 2·16
		// gutters − 2·1 border); before the seed it painted at 171.4 first.
		const at390 = cellWidths(
			renderToStaticMarkup(createElement(Markdown, { text: FITS })),
		);
		expect(at390).toHaveLength(2);
		expect(sum(at390)).toBeCloseTo(356, 6);
		host.window = { width: 320, height: 640 };
		const at320 = cellWidths(
			renderToStaticMarkup(createElement(Markdown, { text: FITS })),
		);
		expect(sum(at320)).toBeCloseTo(286, 6);
	});

	it("draws no cue on a row exactly as wide as its bleeded viewport (U-40)", () => {
		// CI run 42948464285: S5 rich-rows on iphone-se drew the cue on a 302pt
		// row in a 302pt viewport. Priced: Key 4·12 + 10·12 = 168, natural =
		// 168 + 3 borders + 4·12 padding = 219. At 235 the column is 203, the
		// bleeded viewport's content 203 + 16 − 2 = 217 and the row 219 − 2 =
		// 217: it fits exactly, so nothing scrolls. One pt narrower, it does.
		const EXACT = "| Key | abcdefghij |\n| --- | --- |\n| a | b |";
		const cue = 'data-testid="md-table-scroll-cue"';
		host.window = { width: 235, height: 640 };
		const exact = renderToStaticMarkup(
			createElement(Markdown, { text: EXACT }),
		);
		expect(sum(cellWidths(exact))).toBeCloseTo(217, 6);
		expect(exact).not.toContain(cue);
		host.window = { width: 234, height: 640 };
		expect(
			renderToStaticMarkup(createElement(Markdown, { text: EXACT })),
		).toContain(cue);
	});

	it("seeds the column inside an opened group without the group's inset (PR #234 R1-4)", () => {
		// 390 − 2·16 gutters − 2·1 border = 356 at the top level; one opened
		// group indents the row 24 pt, two 48 pt, and the seed must follow.
		const inGroup = (inset: number) =>
			sum(
				cellWidths(
					renderToStaticMarkup(
						createElement(
							GroupInsetContext.Provider,
							{ value: inset },
							createElement(Markdown, { text: FITS }),
						),
					),
				),
			);
		expect(inGroup(0)).toBeCloseTo(356, 6);
		expect(inGroup(24)).toBeCloseTo(332, 6);
		expect(inGroup(48)).toBeCloseTo(308, 6);
	});

	it("falls back to the priced boxes when the window is unknown", () => {
		host.window = { width: 0, height: 0 };
		const priced = sum(
			cellWidths(renderToStaticMarkup(createElement(Markdown, { text: FITS }))),
		);
		expect(priced).toBeLessThan(286);
		expect(priced).toBeGreaterThan(0);
	});
});

/* PR #233 review R1, M1: on iOS an accessible container hides its children from
 *  VoiceOver, so the answer's long-press wrapper must not be one, or the links
 *  and the code block's copy button become unreachable. */
describe("iOS VoiceOver reach inside a selectable answer", () => {
	beforeEach(() => {
		host.links = [];
		host.pressables = [];
	});
	const ANSWER =
		"See [Reuters](https://www.reuters.com/world/).\n\n```sh\nls\n```";

	it("keeps the wrapper non-accessible and the link and copy button reachable", () => {
		host.os = "ios";
		const markup = renderToStaticMarkup(
			createElement(Markdown, { text: ANSWER }),
		);
		const [wrapper, ...inner] = host.pressables;
		// The outermost entry is the selection wrapper (a touch-driven View, not a
		// Pressable, so a table inside can scroll): a hold, no role, and
		// explicitly NOT one accessibility element.
		expect(wrapper).toEqual({
			accessible: false,
			accessibilityRole: undefined,
			longPress: true,
		});
		// The code block's copy control stays its own accessible button (a
		// touch-driven View on iOS, `ScrollSafePressable`, so a wide block scrolls).
		expect(inner).toEqual([
			{ accessible: true, accessibilityRole: "button", longPress: true },
		]);
		expect(markup).toContain('role="link"');
		expect(host.links.map((link) => link.label)).toEqual(["Reuters"]);
		// VoiceOver's way into the mode: a "Select text" action on the paragraph.
		expect(markup).toContain('data-actions="selectText"');
	});

	it("keeps linked checklist text and Select text outside the accessible iOS checkbox", () => {
		host.os = "ios";
		const markup = renderToStaticMarkup(
			createElement(Markdown, {
				messageId: "answer",
				text: "- [x] **Plan** [docs](https://example.test)\n- [ ] Next",
			}),
		);
		const [wrapper, checkbox, label] = host.pressables;
		expect(wrapper?.accessible).toBe(false);
		expect(checkbox?.accessibilityRole).toBe("checkbox");
		expect(label).toEqual({
			accessible: false,
			accessibilityRole: undefined,
			longPress: true,
		});
		expect(markup).toContain(
			'aria-label="Plan docs" aria-checked="true" data-native-checked="true"',
		);
		expect(markup).toContain(
			'aria-label="Next" aria-checked="false" data-native-checked="false"',
		);
		expect(markup).toContain("border-border-control");
		const firstEnd = markup.indexOf("</button>");
		expect(firstEnd).toBeGreaterThan(0);
		expect(markup.indexOf('role="link"')).toBeGreaterThan(firstEnd);
		expect(markup.indexOf('data-actions="selectText"')).toBeGreaterThan(
			firstEnd,
		);
	});

	it("adds no Select text action where the leaf selects natively", () => {
		for (const os of ["android", "web"] as const) {
			host.os = os;
			const markup = renderToStaticMarkup(
				createElement(Markdown, { text: ANSWER }),
			);
			expect(markup).not.toContain("data-actions=");
		}
	});
});

describe("ask-id chips inside the real markdown tree (PR #387 round 1, m5)", () => {
	/* The parser's rules are `ask-chip.test.ts`'s; what a source grep cannot see is
	 *  whether the REAL renderer reaches a chip through each inline shape a
	 *  sentence and a table give it. */
	const chipMarkup = (text: string) =>
		renderToStaticMarkup(
			createElement(
				AskChipDrawnContext.Provider,
				{ value: true },
				createElement(
					AskChipHostContext.Provider,
					{
						value: {
							facts: new Map([
								["a-745e", { status: "open", question: "Ship it?" }],
								["a-e53b", { status: "withdrawn", question: "" }],
							]),
							open: () => {},
						},
					},
					createElement(Markdown, { text }),
				),
			),
		);

	it("chips an id in prose, in bold, in a code span and in a table cell", () => {
		const markup = chipMarkup(
			[
				"Prose a-745e here.",
				"",
				"**Bold a-e53b**",
				"",
				"`a-745e`",
				"",
				"| ask | state |",
				"| --- | --- |",
				"| a-e53b | withdrawn |",
			].join("\n"),
		);
		expect(markup.match(/data-testid="ask-chip-a-745e"/g) ?? []).toHaveLength(
			2,
		);
		expect(markup.match(/data-testid="ask-chip-a-e53b"/g) ?? []).toHaveLength(
			2,
		);
	});

	it("leaves a URL, a file name and a link label literal", () => {
		const markup = chipMarkup(
			[
				"https://x/a-745e logs/a-e53b a-745e.json",
				"",
				"[a-745e](https://example.com)",
			].join("\n"),
		);
		expect(markup).not.toContain("ask-chip-a-745e");
	});
});

/**
 * Operator report (2026-11-28): some paragraphs in the transcript have tight line
 * spacing. Every one starts with inline code. The chip's class (`text-mono-sm`)
 * carries ITS OWN line height (12 x 1.45 = 17.4pt) on a nested `<Text>`, and iOS
 * takes the paragraph style of the paragraph's FIRST character for every line of
 * it, so a code-first paragraph is set at the chip's 17.4pt instead of its own
 * 21.7pt (body-read: 14 x 1.55). A paragraph with code later is fine, because the
 * first character is plain.
 *
 * The static renderer resolves no classes, so the effective line height is read
 * the way Uniwind resolves it: an explicit `style.lineHeight` wins, otherwise the
 * `text-<step>` class's own `size x lineHeight x scale`. The assertion is that the
 * chip never sets a line box different from the paragraph it sits in; that the
 * first-character rule makes the difference visible is UIKit's, not asserted here.
 */
const STEP =
	/(?:^|\s)text-(display|title|heading|body-lg|body-sm|body-read|body|trace|meta|label|mono-sm|mono-code|mono)(?=\s|$)/;
const MID_CHIP =
	/<span data-class="(font-mono text-mono-sm[^"]*)"(?: data-style="([^"]*)")?>1a0d427f/;
const FIRST_CHIP =
	/<span data-class="(font-mono text-mono-sm[^"]*)"(?: data-style="([^"]*)")?>lint/;
describe("inline code keeps its paragraph's line box (operator report: tight spacing)", () => {
	const setNativeScale = (os: "ios" | "android", scale = 1) => {
		host.os = os;
		host.scale = scale;
		// Native applies the platform multiplier itself. Keep the two scales
		// distinct here so the tests catch passing an already multiplied height.
		host.platformScale = 1.3;
	};
	afterEach(() => {
		host.os = "web";
		host.platformScale = 1;
		host.scale = 1;
	});

	const stepOf = (className: string): TypeStepName => {
		const step = className.match(STEP)?.[1];
		if (!step) throw new Error(`no type step in "${className}"`);
		return step as TypeStepName;
	};
	/** pt of one line as the platform would resolve the span's own style. */
	const lineHeightOf = (className: string, style: string | undefined) => {
		const explicit = style
			? (JSON.parse(decodeQuotes(style)) as { lineHeight?: number }).lineHeight
			: undefined;
		const step = TYPE_STEPS[stepOf(className)];
		return explicit ?? step.size * step.lineHeight * host.scale;
	};
	/** `<outer text><first child = code chip>`: a paragraph that STARTS with code. */
	const CODE_FIRST =
		/<span (?:data-actions="[^"]*" )?data-class="([^"]*text-(?:title|heading|body-lg|body-sm|body-read)[^"]*)"(?: data-style="[^"]*")?><span data-class="(font-mono text-mono-sm[^"]*)"(?: data-style="([^"]*)")?>/g;

	const SENTENCE =
		"`lint` failed on the new head `ce5a7ffb`, so I am reading it";
	const SURFACES: Record<string, { text: string; base: TypeStepName }> = {
		paragraph: { text: SENTENCE, base: "body-read" },
		list: { text: `- ${SENTENCE}`, base: "body-read" },
		quote: { text: `> ${SENTENCE}`, base: "body-sm" },
		heading1: { text: `# ${SENTENCE}`, base: "title" },
		heading2: { text: `## ${SENTENCE}`, base: "heading" },
		heading3: { text: `### ${SENTENCE}`, base: "body-lg" },
		"table cell": {
			text: `| a | b |\n| --- | --- |\n| ${SENTENCE} | x |`,
			base: "body-sm",
		},
	};

	for (const os of ["ios", "android"] as const) {
		for (const scale of [1, 2]) {
			for (const [surface, { text, base }] of Object.entries(SURFACES)) {
				it(`${os} x${scale}: a ${surface} starting with code has one line height`, () => {
					setNativeScale(os, scale);
					const markup = renderToStaticMarkup(
						createElement(Markdown, { text }),
					);
					const found = [...markup.matchAll(CODE_FIRST)];
					expect(found.length).toBeGreaterThan(0);
					for (const [, outer, chip, chipStyle] of found) {
						expect(stepOf(outer ?? "")).toBe(base);
						expect(lineHeightOf(chip ?? "", chipStyle)).toBeCloseTo(
							lineHeightOf(outer ?? "", undefined),
							5,
						);
					}
				});
			}
		}
	}

	it("gives a code span in the MIDDLE of a paragraph the same line box too", () => {
		setNativeScale("ios");
		const markup = renderToStaticMarkup(
			createElement(Markdown, {
				text: "Head is `1a0d427f`; checks are green.",
			}),
		);
		const chip = markup.match(MID_CHIP);
		expect(chip).not.toBeNull();
		expect(lineHeightOf(chip?.[1] ?? "", chip?.[2])).toBeCloseTo(14 * 1.55, 5);
	});

	it("leaves the web chip alone: an inline box never shrinks a web line", () => {
		host.os = "web";
		const markup = renderToStaticMarkup(
			createElement(Markdown, { text: SENTENCE }),
		);
		const chip = markup.match(FIRST_CHIP);
		expect(chip).not.toBeNull();
		expect(chip?.[2] ?? "").not.toContain("lineHeight");
	});
});

describe("recorded image fallback preserves legacy Markdown", () => {
	type ImageContext = NonNullable<
		ComponentProps<typeof Markdown>["imageContext"]
	>;
	const context = (
		loadFile: ReturnType<typeof vi.fn>,
		capability = true,
	): ImageContext => {
		const beat = beatFromWire({
			anchor: "answer-1",
			job: "job-1",
			version: 1,
			state: "done",
			files: [{ path: "artifacts/guide.png", kind: "image" }],
		});
		if (beat === null) throw new Error("synthetic beat did not parse");
		return {
			sessionId: "session-1",
			messageId: "answer-1",
			cwd: "/workspace",
			beat,
			client: capability
				? ({ loadFile } as unknown as ImageContext["client"])
				: undefined,
		};
	};

	beforeEach(() => {
		host.os = "web";
		host.scale = 1;
		host.platformScale = 1;
		host.links = [];
		host.markdownImageLoads.length = 0;
	});

	it.each([
		{
			kind: "remote",
			source: "![Guide](https://example.invalid/guide.png)",
			capability: true,
		},
		{
			kind: "unmatched local",
			source: "![Guide](/workspace/artifacts/missing.png)",
			capability: true,
		},
		{
			kind: "missing supplement capability",
			source: "![Guide](/workspace/artifacts/guide.png)",
			capability: false,
		},
	])(
		"keeps the base inline rendering for $kind destinations",
		async ({ source, capability }) => {
			const loadFile = vi.fn();
			const imageContext = context(loadFile, capability);
			host.links = [];
			const legacy = renderToStaticMarkup(
				createElement(Markdown, { text: source }),
			);
			const legacyLinks = host.links.map((link) => link.label);
			host.links = [];
			const head = renderToStaticMarkup(
				createElement(Markdown, { text: source, imageContext }),
			);
			expect(head).toBe(legacy);
			expect(host.links.map((link) => link.label)).toEqual(legacyLinks);
			expect(host.markdownImageLoads).toHaveLength(0);
			expect(loadFile).not.toHaveBeenCalled();

			host.links = [];
			await withWebMount(async ({ root, container }) => {
				await act(async () =>
					root.render(createElement(Markdown, { text: source, imageContext })),
				);
				expect(nodeText(container)).toBe("!Guide");
				expect(host.links.map((link) => link.label)).toEqual(legacyLinks);
				expect(nodeText(container)).not.toContain("Image no longer available");
				expect(nodeText(container)).not.toContain(
					"synthetic-image-placeholder",
				);
				expect(host.markdownImageLoads).toHaveLength(0);
				expect(loadFile).not.toHaveBeenCalled();
			});
		},
	);
});
