import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { act, createElement, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	CompletionAttention,
	SessionProjection,
	TranscriptEntry,
} from "@/contracts";
import {
	ACK_CHECK_MS,
	type AnchorReader,
	completionForView,
} from "@/features/session/completion-ack";
import { useCompletionAck } from "@/features/session/use-completion-ack";
import { TAIL_CLAMP_OFFSET_PT } from "@/features/session/windowing";
import type { RelayEndpoints } from "@/relay";
import { completionAnchorId } from "@/ui/a11y";
import { TranscriptList } from "./transcript-list";

// Exercise the actual list hooks and event handlers with a null native host,
// just like the provider's mounted wire tests. This proves reconciliation/prop
// and tail-policy contracts, NOT native pixels, focus, keyboard or IME behavior.
const host = vi.hoisted(() => ({
	props: null as unknown,
	scroll: vi.fn(),
	mounts: 0,
	unmounts: 0,
	firstRow: null as number | null,
	layouts: new Set<ListProps["onLayout"]>(),
	marker: null as { bottom: number; width: number } | null,
}));
vi.mock("expo-router", () => ({ useIsFocused: () => true }));
/* The null host has no accessibility or theme engine. Answer only the motion
 * preference so the real list can still exercise its footer/tail policies. */
/* `TranscriptList` wraps the host in the keyboard-controller's gesture area on
 *  Android 11+; the real module is native source Node cannot load. */
vi.mock("react-native-keyboard-controller", async () => {
	const { keyboardControllerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return keyboardControllerModuleMock();
});
vi.mock("@/ui/appearance", () => ({ useReducedMotion: () => true }));
/* The list renders the "Jump to latest" chip, whose label ladder reads the app's
 * resolved text scale. This suite exercises tail policy, not type size, so the
 * provider is answered here rather than through `uniwind` (the same seam every
 * other component test that pulls the provider in uses). */
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("react-native", async () => {
	const React = await import("react");
	return {
		Platform: { OS: "web" },
		Text: ({ children }: { children?: React.ReactNode }) => children ?? null,
		AppState: {
			currentState: "active",
			addEventListener: () => ({ remove() {} }),
		},
		View: React.forwardRef(
			(
				{
					children,
					onLayout,
					testID,
				}: {
					children?: React.ReactNode;
					onLayout?: ListProps["onLayout"];
					testID?: string;
				},
				ref,
			) => {
				React.useImperativeHandle(
					ref,
					() => ({
						getBoundingClientRect: () =>
							testID === completionAnchorId("footer-row-0")
								? host.marker
								: null,
					}),
					[testID],
				);
				React.useLayoutEffect(() => {
					if (!onLayout) return;
					host.layouts.add(onLayout);
					return () => {
						host.layouts.delete(onLayout);
					};
				}, [onLayout]);
				return children ?? null;
			},
		),
		FlatList: React.forwardRef((props: ListProps, ref) => {
			React.useImperativeHandle(
				ref,
				() => ({
					scrollToOffset: host.scroll,
					getNativeScrollRef: () => ({
						getBoundingClientRect: () => ({ top: 80, bottom: 580, width: 320 }),
					}),
				}),
				[],
			);
			host.props = props;
			if (host.firstRow !== null)
				return React.createElement(
					React.Fragment,
					null,
					...props.data
						.slice(host.firstRow)
						.map((item) =>
							React.createElement(
								React.Fragment,
								{ key: item.id },
								props.renderItem({ item }),
							),
						),
					props.ListFooterComponent,
				);
			return props.ListFooterComponent ?? null;
		}),
	};
});
/* The edge fades are a drawing (an Animated opacity over a react-native-svg
 * gradient); nothing here asserts pixels, and the RN host this file mocks has no
 * Animated to drive them with. The list's contract with them — that it aims both
 * bands from the facts it already keeps — is `transcript-scroll-cue.test.ts`'s.
 */
vi.mock("@/features/session/components/transcript-edge-fades", () => ({
	TranscriptEdgeFades: () => null,
}));
vi.mock("@/features/session/components/todos-panel", () => ({
	InlineTodos: () => null,
}));
vi.mock("@/features/session/components/transcript-row", () => ({
	TranscriptRow: () => null,
}));
/* Rows are null here, so keep the resize provider's shape without loading the
 * chart renderer (native SVG). The chart's mounted test drives its consumer. */
vi.mock("@/features/session/components/inline-ui-preview", async () => ({
	ChartDataResizeContext: (await import("react")).createContext(null),
}));
vi.mock("@/features/session/components/turn-bar", () => ({
	TurnBar: () => null,
}));
vi.mock("@/features/session/components/quiet-group-bar", () => ({
	QuietGroupBar: () => null,
}));
vi.mock("@/features/session/components/fold-bar", () => ({
	FoldBar: () => null,
}));
vi.mock("@/features/session/components/supplement-block", () => ({
	SupplementBlock: () => null,
}));
/* The history header's buttons are the list's only `Button` use. The real one
 * reaches `@/ui/appearance` and react-native primitives this file's null host
 * does not provide, so the module would fail to load before any case ran. The
 * footer contracts here never press it; the history header's own behaviour is
 * `history-window.test.ts`'s and `history-wiring.test.ts`'s. */
vi.mock("@/ui/components/button", () => ({
	Button: () => null,
}));
/* The older edge (`older-history-edge.tsx`) replaced the header's Button and
 * reaches the same primitives; its own behaviour is
 * `older-history-edge.test.tsx`'s. */
vi.mock("@/features/session/components/older-history-edge", () => ({
	OlderHistoryEdge: () => null,
}));

interface ListProps {
	data: { id: string }[];
	renderItem: (props: { item: { id: string } }) => React.ReactNode;
	contentContainerStyle: { paddingBottom: number };
	initialScrollIndex?: number;
	ListFooterComponent: React.ReactElement<{ children?: React.ReactNode }>;
	onContentSizeChange: (width: number, height: number) => void;
	onLayout: (event: { nativeEvent: { layout: { height: number } } }) => void;
	onScroll: (event: {
		nativeEvent: {
			contentOffset: { y: number };
			contentSize: { height: number };
			layoutMeasurement: { height: number };
		};
	}) => void;
}
const props = () => host.props as ListProps;
let root: ReturnType<typeof createRoot> | null = null;
let serial = 0;
let session = "";
function Notice({ visible }: { visible: boolean }) {
	useEffect(() => {
		host.mounts += 1;
		return () => {
			host.unmounts += 1;
		};
	}, []);
	// The real ConnectionBanner likewise remains the same component when it
	// renders null for C1. No host DOM/native nodes are fabricated in this test.
	return visible ? null : null;
}
const seed = JSON.parse(
	readFileSync(
		new URL("../../../../fixtures/relay/http/history-ok.json", import.meta.url),
		"utf8",
	),
).body.entries[0] as TranscriptEntry;
const rows = (count: number): TranscriptEntry[] =>
	Array.from({ length: count }, (_, i) => ({
		...seed,
		id: `footer-row-${i}`,
		kind: "user",
		text: `message ${i}`,
	}));
async function render(entries: TranscriptEntry[], visible: boolean | null) {
	await act(async () =>
		root?.render(
			createElement(TranscriptList, {
				sessionId: session,
				entries,
				streamingRowId: null,
				anchorId: entries.at(-1)?.id ?? null,
				footer:
					visible === null ? undefined : createElement(Notice, { visible }),
				testID: "test-transcript",
			}),
		),
	);
}
beforeEach(() => {
	session = `footer-test-${++serial}`;
	host.mounts = 0;
	host.unmounts = 0;
	host.scroll.mockClear();
	const doc = {
		nodeType: 9,
		activeElement: null,
		addEventListener() {},
		removeEventListener() {},
	};
	vi.stubGlobal("window", {
		document: doc,
		HTMLIFrameElement: class {},
		HTMLElement: class {},
		addEventListener() {},
		removeEventListener() {},
	});
	vi.stubGlobal("document", doc);
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("requestAnimationFrame", () => 0);
	vi.stubGlobal("cancelAnimationFrame", () => {});
	root = createRoot({
		nodeType: 1,
		nodeName: "DIV",
		tagName: "DIV",
		namespaceURI: "http://www.w3.org/1999/xhtml",
		ownerDocument: doc,
		addEventListener() {},
		removeEventListener() {},
	} as unknown as Element);
});
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	host.firstRow = null;
	host.marker = null;
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("acknowledges only a mounted, visible reply end, independent of footer growth and padding", async () => {
	vi.useFakeTimers();
	host.firstRow = 0;
	const entries = rows(2).map((row) => ({
		...row,
		kind: "assistant" as const,
		final: true,
		text_complete: true,
	}));
	const attention: CompletionAttention = {
		conversation_id: `session/${session}`,
		unseen: true,
		revision: [2, 0],
		kind: "complete",
		completion_token: "ambient",
		anchor_id: "footer-row-1",
		human_unread_supported: true,
		human_unread: {
			sequence: 1,
			at_ms: 10,
			completion_token: "reply",
			anchor_id: "footer-row-0",
			kind: "complete",
		},
	};
	const projection = {
		session_id: session,
		attention,
		transcript: entries,
		streaming: false,
	} as SessionProjection;
	const seen = vi.fn(async () => ({
		ok: true,
		attention: { ...attention, revision: [2, 1], human_unread: null },
	}));
	const endpoints = { seen } as unknown as RelayEndpoints;
	function Reader({ blocked }: { blocked: boolean }) {
		const anchorReader = useRef<AnchorReader | null>(null);
		const completion = completionForView(attention);
		useCompletionAck({
			sessionId: session,
			entries,
			projection,
			anchorReader,
			endpoints,
			blocked,
		});
		return createElement(TranscriptList, {
			sessionId: session,
			entries,
			streamingRowId: null,
			testID: "test-transcript",
			anchorId: completion?.anchorId,
			anchorToken: completion?.token,
			anchorReader,
		});
	}
	const draw = (blocked: boolean) =>
		act(async () => root?.render(createElement(Reader, { blocked })));
	const tick = () =>
		act(async () => {
			await vi.advanceTimersByTimeAsync(ACK_CHECK_MS);
		});
	const scroll = (offset: number, footer: number) => {
		const height =
			100 + 480 + props().contentContainerStyle.paddingBottom + footer;
		host.marker = { bottom: 80 + 100 - offset, width: 320 };
		props().onScroll({
			nativeEvent: {
				contentOffset: { y: offset },
				contentSize: { height },
				layoutMeasurement: { height: 500 },
			},
		});
	};
	await draw(false);
	expect(props().contentContainerStyle.paddingBottom).toBe(40);
	expect(host.layouts.size).toBe(2);
	await act(async () => {
		props().onLayout({ nativeEvent: { layout: { height: 500 } } });
		[...host.layouts].forEach((layout, index) => {
			layout({ nativeEvent: { layout: { height: index ? 480 : 100 } } });
		});
		scroll(120, 0); // A ends 20 pt above the viewport, not 20 pt inside it.
	});
	await tick();
	expect(seen).not.toHaveBeenCalled();
	await act(async () => scroll(165, 90));
	await tick();
	expect(seen).not.toHaveBeenCalled();
	// A row leaving the render window invalidates even a positive reading.
	await draw(true);
	await act(async () => scroll(60, 90));
	host.firstRow = 1;
	await draw(false);
	await tick();
	expect(seen).not.toHaveBeenCalled();
	host.firstRow = 0;
	host.marker = null;
	await draw(false);
	await tick();
	expect(seen).not.toHaveBeenCalled();
	await act(async () => scroll(60, 90)); // The same A actually ends 40 pt inside.
	await tick();
	expect(seen).toHaveBeenCalledExactlyOnceWith(
		session,
		"reply",
		"human_unread",
	);
});

describe("permanent transcript notice footer", () => {
	it.each([0, 1, 520])(
		"keeps notice outside the actual %i rows and preserves its host",
		async (count) => {
			const entries = rows(count);
			await render(entries, false);
			const before = props();
			const footerType = before.ListFooterComponent.type;
			const data = before.data;
			const initialIndex = before.initialScrollIndex;
			await render(entries, true);
			expect(props().ListFooterComponent.type).toBe(footerType);
			expect(props().data).toBe(data);
			expect(props().initialScrollIndex).toBe(initialIndex);
			expect(host.mounts).toBe(1);
			expect(host.unmounts).toBe(0);
			await render(entries, false);
			expect(host.mounts).toBe(1);
			expect(host.unmounts).toBe(0);
		},
	);
	it("accepts no optional footer without introducing a fake row", async () => {
		await render([], null);
		expect(props().data).toEqual([]);
		/* The host keeps ONE shape (pending slot, then notice) so the notice is
		 *  never remounted when a pending row appears (PR #191 review, N1); with
		 *  neither, both slots are empty — no element, so no fake row. */
		expect(
			[props().ListFooterComponent.props.children].flat().filter(Boolean),
		).toEqual([]);
		expect(host.mounts).toBe(0);
	});
	it.each([900, 876, 300])(
		"notice growth respects a reader resting at offset %i, even 24 pt from the tail",
		async (offset) => {
			const entries = rows(20);
			await render(entries, false);
			await act(async () => {
				props().onLayout({ nativeEvent: { layout: { height: 100 } } });
				props().onContentSizeChange(320, 1000);
				// A real initial tail scroll establishes the previous geometry.
				// The next event can then represent an actual reader move UP;
				// a first-ever offset300 from offset0 is down, not relinquishment.
				props().onScroll({
					nativeEvent: {
						contentOffset: { y: 900 },
						contentSize: { height: 1000 },
						layoutMeasurement: { height: 100 },
					},
				});
				props().onScroll({
					nativeEvent: {
						contentOffset: { y: offset },
						contentSize: { height: 1000 },
						layoutMeasurement: { height: 100 },
					},
				});
			});
			host.scroll.mockClear();
			await render(entries, true);
			await act(async () => props().onContentSizeChange(320, 1235));
			if (offset === 900)
				expect(host.scroll).toHaveBeenCalledWith({
					offset: TAIL_CLAMP_OFFSET_PT,
					animated: false,
				});
			else expect(host.scroll).not.toHaveBeenCalled();
		},
	);
});

const source = readFileSync(
	new URL("../../../../app/(app)/session/[id].tsx", import.meta.url),
	"utf8",
);
// TypeScript 7 ships the CLI but no compiler AST API. Reuse Expo's existing
// Metro parser instead of installing/depending on another compiler tree.
const require = createRequire(import.meta.url);
const expoRequire = createRequire(require.resolve("expo/package.json"));
const metroRequire = createRequire(
	expoRequire.resolve("@expo/metro-config/package.json"),
);
type Ast = { type: string; [key: string]: unknown };
const parser = metroRequire("@babel/parser") as {
	parse: (input: string, options: object) => Ast;
};
const tree = parser.parse(source, {
	sourceType: "module",
	plugins: ["typescript", "jsx"],
});
function ast(value: unknown): Ast {
	if (!value || typeof value !== "object" || !("type" in value))
		throw new Error("Expected AST node");
	return value as Ast;
}
const jsx = (node: Ast) => node.type === "JSXElement";
const opening = (node: Ast) => ast(node.openingElement);
const tag = (node: Ast) =>
	node.type === "JSXFragment"
		? "Fragment"
		: String(ast(opening(node).name).name);
const text = (node: Ast) => source.slice(Number(node.start), Number(node.end));
const parent = new WeakMap<Ast, Ast>();
const all: Ast[] = [];
function walk(node: Ast) {
	if (jsx(node)) all.push(node);
	for (const value of Object.values(node)) {
		for (const item of Array.isArray(value) ? value : [value]) {
			if (item && typeof item === "object" && "type" in item) {
				const child = ast(item);
				parent.set(child, node);
				walk(child);
			}
		}
	}
}
walk(tree);
const column = all.find((node) =>
	text(opening(node)).includes("testID={SURFACE.sessionColumn}"),
);
if (!column) throw new Error("Missing column");
const children = (column.children as Ast[]).filter((node) =>
	node.type === "JSXText"
		? String(node.value).trim().length > 0
		: node.type !== "JSXExpressionContainer" ||
			ast(node.expression).type !== "JSXEmptyExpression",
);
function slot(name: string) {
	const node = all.find((candidate) => tag(candidate) === name);
	if (!node) throw new Error(`Missing ${name}`);
	let direct = node;
	while (parent.get(direct) !== column && parent.has(direct))
		direct = parent.get(direct) as Ast;
	const attributes = opening(node).attributes as Ast[];
	return {
		index: children.indexOf(direct),
		key: attributes.find(
			(prop) => prop.type === "JSXAttribute" && ast(prop.name).name === "key",
		),
	};
}
describe("session banner-only relocation structure", () => {
	it("leaves composer and documented pinned controls at their original sibling slots", () => {
		// PR92 adds a permanent close-panel conditional before FindBar; these
		// are the original PR92 slots, not main's pre-integration indices.
		expect(slot("Composer")).toEqual({ index: 8, key: undefined });
		expect(slot("FindBar").index).toBe(4);
		expect(slot("PendingCard").index).toBe(5);
		expect(slot("AskBar").index).toBe(7);
		// PR92's already-reviewed secondary region keeps working/panel nodes
		// inside one permanently mounted scroller. It is not the composer host.
		const secondary = children[1];
		expect(secondary && jsx(secondary) ? tag(secondary) : null).toBe(
			"ScrollView",
		);
		expect(secondary && text(secondary)).toContain("regionItems.map");
		const composer = all.find((node) => tag(node) === "Composer");
		if (!composer) throw new Error("Missing pinned composer");
		/* The composer's slot is now its swipe claim (commit 2: the page pan
		 *  must not take a drag that starts in the field), so the claim is the
		 *  column's direct child and the composer is the claim's. Nothing else
		 *  may sit between them: a reparent would break the pinned `limit`. */
		const claim = parent.get(composer) as Ast;
		expect(tag(claim)).toBe("DrawerSwipeClaim");
		expect(parent.get(claim)).toBe(column);
		expect(children.indexOf(claim)).toBe(8);
		expect(children[6] && jsx(children[6]) ? tag(children[6]) : null).toBe(
			"View",
		);
		expect(all.filter((node) => tag(node) === "Composer")).toHaveLength(1);
	});
	it("binds only the notice to the list footer, never the composer or completion anchor", () => {
		const list = all.find((node) => tag(node) === "TranscriptList");
		if (!list) throw new Error("Missing list");
		const attrs = text(opening(list));
		expect(attrs).toContain("footer={transcriptNotice}");
		expect(attrs).toContain("entries={runtime.entries}");
		// Pin each expression, not the line breaks inside its JSX braces.
		// Keep every match so duplicate props cannot hide a stale binding.
		const expressions = (name: string) =>
			(opening(list).attributes as Ast[])
				.filter(
					(prop) =>
						prop.type === "JSXAttribute" && ast(prop.name).name === name,
				)
				.map((prop) => text(ast(ast(prop.value).expression)));
		expect(expressions("anchorId")).toEqual(["completion?.anchorId ?? null"]);
		expect(expressions("anchorToken")).toEqual(["completion?.token ?? null"]);
		expect(expressions("anchorReader")).toEqual(["anchorReader"]);
		expect(expressions("onAnchorVisible")).toEqual([]);
		expect(attrs).not.toContain("Composer");
	});
	it("keeps non-list notices in bounded disconnected/recovery/loading content", () => {
		let initializer = "";
		function find(node: Ast) {
			if (
				node.type === "VariableDeclarator" &&
				ast(node.id).name === "transcript"
			)
				initializer = text(ast(node.init));
			for (const value of Object.values(node))
				for (const item of Array.isArray(value) ? value : [value])
					if (item && typeof item === "object" && "type" in item)
						find(ast(item));
		}
		find(tree);
		expect(initializer.match(/transcriptNotice/g)).toHaveLength(4);
		expect(initializer.match(/<ScrollView/g)).toHaveLength(3);
		expect(initializer).not.toContain("<Composer");
	});
});
