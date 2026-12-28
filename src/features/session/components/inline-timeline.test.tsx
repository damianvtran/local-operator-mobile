import { readFileSync } from "node:fs";
import { act, memo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import { resetLocaleSource, setLocaleSource } from "@/i18n";
import { createConfigStore } from "@/state/config-store";
import { installDomShim } from "@/testing/dom-shim";
import { DirectionProvider } from "@/ui/direction";
import { lineBoxPt } from "@/ui/text-scale";
import { PALETTE } from "@/ui/tokens.gen";
import { decodeInlineUi, type Timeline } from "../inline-ui-parts";
import {
	ChartDataResizeContext,
	InlineUiPreview,
	inlineUiData,
	inlineUiPlainText,
	timelineInlineStartStyle,
} from "./inline-ui-preview";

// Pre-translation stand-ins ONLY inside this test's t() spy: they prove t() is
// re-invoked for timeline keys on a language-only frame (real non-en catalogues
// land in the translator wave, after which real t() returns these translations).
const FR_TIMELINE: Record<string, string> = {
	"mobile.session.timeline_data": "Données de la chronologie",
	"mobile.session.timeline_date": "Date (FR)",
	"mobile.session.timeline_event": "Événement",
	"mobile.session.timeline_details": "Détails",
};

const host = vi.hoisted(() => ({
	store: null as unknown as ReturnType<typeof createConfigStore>,
	language: "en",
	platformOS: "ios",
	effectiveScale: 1,
	plots: [] as unknown[],
	tKeys: [] as string[],
}));

vi.mock("@/i18n", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/i18n")>();
	const t: typeof actual.t = ((
		key: Parameters<typeof actual.t>[0],
		params?: unknown,
	) => {
		host.tKeys.push(key as string);
		if (host.language === "fr" && key in FR_TIMELINE) {
			return FR_TIMELINE[key] as string;
		}
		return (actual.t as (...args: unknown[]) => string)(
			key,
			...(params === undefined ? [] : [params]),
		);
	}) as typeof actual.t;
	return { ...actual, t };
});

vi.mock("@/features/auth/connection-provider", () => ({
	useLocaleFrame: () => useStore(host.store, (state) => state.language),
}));

type RnProps = Record<string, unknown> & { children?: ReactNode };

vi.mock("react-native", () => {
	// Every RN primitive mounts one <div> and records its latest props on the
	// DOM node via an inline ref (re-attached on each commit), so assertions read
	// an exact live tree even after partial memoized re-renders.
	const primitive = (kind: string) => {
		const Component = (props: RnProps) => (
			<div
				ref={(el) => {
					if (el) {
						(el as unknown as Record<string, unknown>).__rn = { kind, props };
					}
				}}
			>
				{props.children}
			</div>
		);
		Component.displayName = `Mock${kind}`;
		return Component;
	};
	return {
		View: primitive("View"),
		Text: primitive("Text"),
		Pressable: primitive("Pressable"),
		ScrollView: primitive("ScrollView"),
		Platform: {
			get OS() {
				return host.platformOS;
			},
		},
	};
});

vi.mock("react-native-svg", () => {
	const noop = () => null;
	return { default: noop, Path: noop };
});

vi.mock("./inline-chart", () => ({
	InlineChartPlot: ({ chart, locale }: { chart: unknown; locale: string }) => {
		host.plots.push({ chart, locale });
		return null;
	},
}));

vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => PALETTE.light["ink-muted"],
}));

vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: host.effectiveScale }),
}));

vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});

type TreeNode = {
	kind: string;
	props: Record<string, unknown>;
	text: string;
	children: TreeNode[];
};

const WHITESPACE_RE = /\s+/;
const OPACITY_RE = /opacity/;
const OPACITY_CLASS_RE = /opacity-/;
const CELL_LABEL_RE = /^(Date|Event|Details): /;
const DIR_PROP_RE = /\bdir[=:{]/;

type DisclosureProps = {
	accessibilityRole: string;
	"aria-expanded": boolean;
	accessibilityLabel: string;
	onPress: () => void;
};

type StubDomNode = {
	nodeType: number;
	nodeValue?: string | null;
	textContent?: string | null;
	childNodes?: StubDomNode[];
	__rn?: { kind: string; props: Record<string, unknown> };
};

function domText(node: StubDomNode): string {
	if (node.nodeType === 3)
		return String(node.nodeValue ?? node.textContent ?? "");
	// react-dom assigns element.textContent directly for single string children,
	// and dom-shim stores that as a property without materializing child nodes.
	const children = node.childNodes ?? [];
	if (children.length === 0) return String(node.textContent ?? "");
	return children.map(domText).join("");
}

function toTree(node: StubDomNode): TreeNode[] {
	const out: TreeNode[] = [];
	for (const child of node.childNodes ?? []) {
		if (child.nodeType !== 1) continue;
		if (child.__rn) {
			out.push({
				kind: child.__rn.kind,
				props: child.__rn.props,
				text: child.__rn.kind === "Text" ? domText(child) : "",
				children: toTree(child),
			});
		} else {
			out.push(...toTree(child));
		}
	}
	return out;
}

const flatten = (nodes: TreeNode[]): TreeNode[] =>
	nodes.flatMap((node) => [node, ...flatten(node.children)]);

const dotMarginTopOf = (node: TreeNode | undefined): number =>
	((node?.props.style ?? {}) as { marginTop: number }).marginTop;

const sampleTimeline = (): Timeline => ({
	type: "timeline",
	title: "Industrial Revolution to Workers' Rights",
	events: [
		{
			date: "1802",
			label: "First Factory Act",
			description: "Limited child labour hours on paper; unenforced",
		},
		{
			date: "1833",
			label: "Factory Act + inspectors",
			description: "First effective factory inspectors appointed",
		},
		{
			date: "c. 1840s",
			label: "Factory Act + inspectors",
		},
		{
			date: "1883",
			label: "Ten Hours Act",
			description: "   ",
		},
	],
	// Padded label matches BOTH duplicate "Factory Act + inspectors" labels.
	highlight: ["  Factory Act + inspectors  "],
});

describe("timeline InlineUiPreview", () => {
	let dom: ReturnType<typeof installDomShim>;
	let root: ReturnType<typeof createRoot>;

	beforeEach(() => {
		dom = installDomShim();
		(
			globalThis.document as unknown as Record<string, unknown>
		).documentElement = {
			getAttribute: () => null,
			setAttribute() {},
			removeAttribute() {},
		};
		root = createRoot(dom.container as Element);
		host.store = createConfigStore({ now: () => 1 });
		host.language = "en";
		host.platformOS = "ios";
		host.effectiveScale = 1;
		host.plots = [];
		host.tKeys = [];
		setLocaleSource(() => host.store.getState().language);
		host.store
			.getState()
			.applyFrame({ changed_keys: ["language"], language: "en" }, 1);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		dom.dispose();
		resetLocaleSource();
	});

	const renderData = async (
		data: ReturnType<typeof inlineUiData>,
		options: {
			markReaderResize?: () => void;
			memoized?: boolean;
			direction?: "ltr" | "rtl";
			locale?: string;
		} = {},
	) => {
		const preview = <InlineUiPreview data={data} />;
		const tree = options.direction ? (
			<DirectionProvider
				direction={options.direction}
				locale={options.locale ?? (options.direction === "rtl" ? "ar" : "en")}
			>
				{preview}
			</DirectionProvider>
		) : (
			preview
		);
		const wrapped = options.markReaderResize ? (
			<ChartDataResizeContext.Provider value={options.markReaderResize}>
				{tree}
			</ChartDataResizeContext.Provider>
		) : (
			tree
		);
		await act(async () => {
			root.render(
				options.memoized
					? (() => {
							const Row = memo(() => wrapped);
							return <Row />;
						})()
					: wrapped,
			);
		});
	};

	const tree = () => toTree(dom.container as unknown as StubDomNode);
	const all = () => flatten(tree());

	it("inlineUiData maps timeline rows without chart/header and plain text has clean TSV", () => {
		const value = sampleTimeline();
		const data = inlineUiData(value);
		expect(data.chart).toBeUndefined();
		expect(data.header).toBeUndefined();
		expect(data.timeline).toBe(value);
		expect(data.rows).toEqual([
			[
				"1802",
				"First Factory Act",
				"Limited child labour hours on paper; unenforced",
			],
			[
				"1833",
				"Factory Act + inspectors",
				"First effective factory inspectors appointed",
			],
			["c. 1840s", "Factory Act + inspectors"],
			["1883", "Ten Hours Act"],
		]);
		const plain = inlineUiPlainText(data);
		expect(plain).toBe(
			[
				"Industrial Revolution to Workers' Rights",
				"1802\tFirst Factory Act\tLimited child labour hours on paper; unenforced",
				"1833\tFactory Act + inspectors\tFirst effective factory inspectors appointed",
				"c. 1840s\tFactory Act + inspectors",
				"1883\tTen Hours Act",
			].join("\n"),
		);
		for (const line of plain.split("\n")) {
			expect(line.endsWith("\t")).toBe(false);
		}
		expect(plain).not.toContain("Details");
		expect(plain).not.toContain("Event\t");
	});

	it("renders header title, ordered events, highlight classes, no dimming and connectors only on non-last rows", async () => {
		const value = sampleTimeline();
		await renderData(inlineUiData(value));

		// Timeline is not an SVG chart and its rail is not a ScrollView.
		expect(host.plots).toEqual([]);
		expect(all().filter((n) => n.kind === "ScrollView")).toHaveLength(0);

		const headers = all().filter(
			(n) => n.kind === "Text" && n.props.accessibilityRole === "header",
		);
		expect(headers).toHaveLength(1);
		expect(headers[0]?.text).toBe(value.title);
		expect(headers[0]?.props.className).toBe(
			"mb-1 text-body-lg font-medium text-ink",
		);

		const rows = all().filter(
			(n) => n.props.className === "flex-row items-stretch gap-3",
		);
		expect(rows).toHaveLength(4);
		const expectedDotTop = lineBoxPt("meta", 1) / 2 - 6;
		const connectors = all().filter(
			(n) => n.props.className === "mt-1 w-px flex-1 bg-hairline",
		);
		expect(connectors).toHaveLength(3);

		const expectedOrder: string[] = [];
		value.events.forEach((event, index) => {
			const row = rows[index];
			expect(row).toBeDefined();
			if (!row) return;
			const last = index === value.events.length - 1;
			const [railCol, content] = row.children;
			expect(railCol?.props.className).toBe(
				"w-4 shrink-0 flex-col items-center self-stretch",
			);
			expect(railCol?.props["aria-hidden"]).toBe(true);
			expect(railCol?.props.accessibilityElementsHidden).toBe(true);
			const [dotBox, connector] = railCol?.children ?? [];
			expect(dotBox?.props.className).toBe(
				"size-3 items-center justify-center",
			);
			expect(dotMarginTopOf(dotBox)).toBeCloseTo(expectedDotTop, 6);
			const highlighted = index === 1 || index === 2;
			expect(dotBox?.children[0]?.props.className).toBe(
				highlighted
					? "size-3 rounded-full bg-accent"
					: "size-2 rounded-full bg-ink-muted",
			);
			if (last) {
				expect(connector).toBeUndefined();
			} else {
				expect(connector?.props.className).toBe("mt-1 w-px flex-1 bg-hairline");
			}
			expect(content?.props.className).toBe(
				last ? "min-w-0 flex-1" : "min-w-0 flex-1 pb-5",
			);

			const texts = content?.children.filter((c) => c.kind === "Text") ?? [];
			const desc = event.description?.trim();
			expect(texts).toHaveLength(desc ? 3 : 2);
			expect(texts[0]?.text).toBe(event.date);
			expect(texts[1]?.text).toBe(event.label);
			expectedOrder.push(event.date, event.label);
			if (highlighted) {
				expect(texts[0]?.props.className).toContain("font-semibold");
				expect(texts[0]?.props.className).toContain("text-ink");
				expect(texts[1]?.props.className).toBe(
					"mt-0.5 text-body-sm font-semibold text-accent",
				);
			} else {
				expect(texts[0]?.props.className).toBe("text-meta text-ink-muted ");
				expect(texts[1]?.props.className).toBe(
					"mt-0.5 text-body-sm font-medium text-ink",
				);
			}
			if (desc) {
				expectedOrder.push(desc);
				expect(texts[2]?.text).toBe(desc);
				expect(texts[2]?.props.className).toBe(
					"mt-1 text-body-sm text-ink-muted",
				);
			}
			for (const tNode of texts) {
				// Explicit page-inline-start alignment; natural bidi base preserved (no
				// dir, no writingDirection) and full unclamped text.
				expect(tNode.props.style).toEqual({ textAlign: "left" });
				const st = tNode.props.style as Record<string, unknown>;
				expect("writingDirection" in st).toBe(false);
				expect("dir" in tNode.props).toBe(false);
				expect("numberOfLines" in tNode.props).toBe(false);
			}
			for (const node of flatten([row])) {
				const cls =
					typeof node.props.className === "string" ? node.props.className : "";
				expect(cls).not.toMatch(OPACITY_CLASS_RE);
				const style = JSON.stringify(node.props.style ?? {});
				expect(style).not.toMatch(OPACITY_RE);
			}
		});

		// Verify rendered text order on the content columns matches authored order.
		const renderedContentTexts = rows.flatMap((row) =>
			(row.children[1]?.children ?? [])
				.filter((c) => c.kind === "Text")
				.map((c) => c.text),
		);
		expect(renderedContentTexts).toEqual(expectedOrder);
	});

	it("scales dot box marginTop with effectiveScale so dot stays on first line", async () => {
		host.effectiveScale = 2;
		await renderData(inlineUiData(sampleTimeline()));
		const dotBoxes = all().filter(
			(n) => n.props.className === "size-3 items-center justify-center",
		);
		expect(dotBoxes.length).toBe(4);
		expect(dotMarginTopOf(dotBoxes[0])).toBeCloseTo(
			lineBoxPt("meta", 2) / 2 - 6,
			6,
		);
	});

	it("toggles Timeline data disclosure with markReaderResize before setExpanded, localized headers and emphasis rows", async () => {
		const value = sampleTimeline();
		const calls: string[] = [];
		let latestExpanded: boolean | undefined;
		const markReaderResize = vi.fn(() => {
			calls.push(`resize:expanded=${String(latestExpanded)}`);
		});
		await renderData(inlineUiData(value), { markReaderResize, memoized: true });

		const getDisclosure = (): DisclosureProps => {
			const found = all().find((n) => n.kind === "Pressable");
			if (!found) throw new Error("expected disclosure Pressable");
			const props = found.props as unknown as DisclosureProps;
			latestExpanded = props["aria-expanded"];
			return props;
		};
		expect(getDisclosure()).toMatchObject({
			accessibilityRole: "button",
			accessibilityLabel:
				"Timeline data · Industrial Revolution to Workers' Rights",
			"aria-expanded": false,
		});
		expect(all().filter((n) => n.kind === "ScrollView")).toHaveLength(0);

		calls.length = 0;
		await act(async () => {
			getDisclosure().onPress();
		});
		expect(markReaderResize).toHaveBeenCalledTimes(1);
		// At resize-mark time the disclosure had not yet re-rendered expanded.
		expect(calls).toEqual(["resize:expanded=false"]);
		expect(getDisclosure()["aria-expanded"]).toBe(true);

		const scrollers = all().filter((n) => n.kind === "ScrollView");
		expect(scrollers).toHaveLength(1); // ONLY the table scrolls horizontally
		const headerTexts = all().filter(
			(n) =>
				n.kind === "Text" &&
				(n.text === "Date" || n.text === "Event" || n.text === "Details"),
		);
		expect(headerTexts.map((n) => n.text)).toEqual([
			"Date",
			"Event",
			"Details",
		]);
		const widths = ["w-28", "w-40", "w-56"];
		headerTexts.forEach((h, index) => {
			expect(h.props.className).toContain(widths[index]);
			expect(h.props.className).toContain("min-h-7 px-2 py-1.5");
			expect(h.props.className).not.toContain("text-end");
			expect(h.props.className).not.toContain("text-right");
		});

		// Expanded table sits directly below the rail; rows render in authored order.
		const scroller = scrollers[0];
		const gridBody = scroller?.children[0];
		const tableRows = (gridBody?.children ?? []).slice(1);
		expect(tableRows).toHaveLength(4);
		tableRows.forEach((rowNode, i) => {
			const cellTexts = (rowNode.children ?? []).map(
				(cell) => cell.children[0] as TreeNode,
			);
			const highlighted = i === 1 || i === 2;
			for (const cell of cellTexts) {
				const cls = String(cell.props.className);
				expect(cls).not.toContain("text-end");
				if (highlighted) {
					expect(cls.split(WHITESPACE_RE)).toContain("font-semibold");
				} else {
					expect(cls.split(WHITESPACE_RE)).not.toContain("font-semibold");
				}
				expect(cell.props.accessibilityLabel).toMatch(CELL_LABEL_RE);
			}
		});

		// Collapse restores rail-only view.
		await act(async () => {
			getDisclosure().onPress();
		});
		expect(getDisclosure()["aria-expanded"]).toBe(false);
		expect(all().filter((n) => n.kind === "ScrollView")).toHaveLength(0);
	});

	it("repaints open disclosure label and headers on a live locale-only frame without closing it", async () => {
		const value = sampleTimeline();
		await renderData(inlineUiData(value), { memoized: true });

		const getDisclosure = (): DisclosureProps => {
			const found = all().find((n) => n.kind === "Pressable");
			if (!found) throw new Error("expected disclosure Pressable");
			return found.props as unknown as DisclosureProps;
		};

		await act(async () => {
			getDisclosure().onPress();
		});
		expect(getDisclosure()["aria-expanded"]).toBe(true);
		expect(all().some((n) => n.kind === "Text" && n.text === "Event")).toBe(
			true,
		);

		host.tKeys = [];
		await act(async () => {
			host.language = "fr";
			host.store
				.getState()
				.applyFrame({ changed_keys: ["language"], language: "fr" }, 2);
		});

		expect(host.tKeys).toEqual(
			expect.arrayContaining([
				"mobile.session.timeline_data",
				"mobile.session.timeline_date",
				"mobile.session.timeline_event",
				"mobile.session.timeline_details",
			]),
		);
		expect(getDisclosure()).toMatchObject({
			"aria-expanded": true,
			accessibilityLabel:
				"Données de la chronologie · Industrial Revolution to Workers' Rights",
		});
		const texts = all()
			.filter((n) => n.kind === "Text")
			.map((n) => n.text);
		expect(texts).toContain("Données de la chronologie");
		expect(texts).toContain("Date (FR)");
		expect(texts).toContain("Événement");
		expect(texts).toContain("Détails");
		// Event data itself is authored content and never translated by t().
		expect(texts).toContain("First Factory Act");
	});

	it("keeps chart path behavior unchanged (plot rendered, Chart data label, numeric end alignment)", async () => {
		const data = inlineUiData({
			type: "bar",
			title: "Readings",
			data: [["A", 12]],
		});
		await renderData(data);
		expect(host.plots.length).toBeGreaterThan(0);

		const getDisclosure = (): DisclosureProps => {
			const found = all().find((n) => n.kind === "Pressable");
			if (!found) throw new Error("expected disclosure Pressable");
			return found.props as unknown as DisclosureProps;
		};
		expect(getDisclosure()).toMatchObject({
			"aria-expanded": false,
			accessibilityLabel: "Chart data · Readings",
		});
		await act(async () => {
			getDisclosure().onPress();
		});
		expect(getDisclosure()["aria-expanded"]).toBe(true);
		const texts = all().filter((n) => n.kind === "Text");
		const headers = texts.filter((n) => n.text === "A" || n.text === "12");
		expect(headers.length).toBeGreaterThanOrEqual(1);
		const valueCell = texts.find((n) => n.text === "12" && n.props.className);
		expect(valueCell?.props.className).toContain(
			"web:text-end native:text-right",
		);
		// Chart data cells never get the timeline text-column alignment style.
		expect("style" in (valueCell?.props ?? {})).toBe(false);
	});

	it("end-to-end decodeInlineUi feeds InlineUiPreview without fallback drift", async () => {
		const decoded = decodeInlineUi({
			type: "timeline",
			title: "  Rights  ",
			events: [
				{
					date: " 1901 ",
					label: " Factories Act ",
					description: "  Consolidated earlier acts ",
				},
			],
			highlight: [" Factories Act "],
		});
		expect(decoded?.type).toBe("timeline");
		if (!decoded) throw new Error("expected timeline");
		await renderData(inlineUiData(decoded));
		const texts = all()
			.filter((n) => n.kind === "Text")
			.map((n) => n.text);
		expect(texts).toContain("Rights");
		expect(texts).toContain("1901");
		expect(texts).toContain("Factories Act");
		expect(texts).toContain("Consolidated earlier acts");
	});

	it("resolves page inline-start textAlign per platform and direction without touching bidi base (D1)", () => {
		// Web CSS text-align is physical and explicit (never `start`, which follows dir=auto).
		expect(timelineInlineStartStyle("ltr", true)).toEqual({
			textAlign: "left",
		});
		expect(timelineInlineStartStyle("rtl", true)).toEqual({
			textAlign: "right",
		});
		// Native omits writingDirection so base stays NSWritingDirectionNatural.
		const nLtr = timelineInlineStartStyle("ltr", false);
		const nRtl = timelineInlineStartStyle("rtl", false);
		expect(nLtr).toEqual({ textAlign: "left" });
		expect(nRtl).toEqual({ textAlign: "left" });
		expect("writingDirection" in nRtl).toBe(false);
		// Simulate RN's documented iOS layoutDirection left/right swap
		// (RCTAttributedTextUtils.mm:198-205): native `left` must land on physical
		// LEFT under LTR and physical RIGHT under RTL (= page inline-start).
		const afterRnSwap = (ta: string | undefined, rtl: boolean) =>
			rtl ? (ta === "left" ? "right" : ta === "right" ? "left" : ta) : ta;
		expect(afterRnSwap(nLtr.textAlign, false)).toBe("left");
		expect(afterRnSwap(nRtl.textAlign, true)).toBe("right");
	});

	const bidiMixTimeline = (): Timeline => ({
		type: "timeline",
		title: "Mixed scripts and numeric ranges",
		events: [
			{
				date: "1848–1914",
				label: "Latin Factory Charter",
				description: "Latin sentence details",
			},
			{
				date: "1802",
				label: "قانون المصانع الأول",
				description: "تنظيم ساعات العمل في المصانع",
			},
		],
		highlight: ["Latin Factory Charter"],
	});

	const railValueTexts = () =>
		all()
			.filter((n) => n.props.className === "flex-row items-stretch gap-3")
			.flatMap((row) =>
				(row.children[1]?.children ?? []).filter((c) => c.kind === "Text"),
			);

	it.each([
		{ direction: "rtl" as const, platform: "web" },
		{ direction: "rtl" as const, platform: "ios" },
		{ direction: "ltr" as const, platform: "web" },
		{ direction: "ltr" as const, platform: "ios" },
	])(
		"aligns date/label/description blocks to page inline-start on $direction ($platform) with natural bidi base",
		async ({ direction, platform }) => {
			host.platformOS = platform;
			await renderData(inlineUiData(bidiMixTimeline()), {
				direction,
				locale: direction === "rtl" ? "ar" : "en",
			});
			const valueTexts = railValueTexts();
			// 2 dates + 2 labels + 2 descriptions = 6 value <Text>s, none missing style.
			expect(valueTexts).toHaveLength(6);
			const expected = timelineInlineStartStyle(direction, platform === "web");
			for (const node of valueTexts) {
				expect(node.props.style).toEqual(expected);
				// Never force dir or writingDirection to page direction: dir="auto" (web)
				// and natural base (native) keep "1848–1914" in authored order and Latin
				// labels LTR inside an RTL page.
				expect("dir" in node.props).toBe(false);
				expect(
					(node.props.style as Record<string, unknown>).writingDirection,
				).toBeUndefined();
				expect("numberOfLines" in node.props).toBe(false);
			}
			expect(valueTexts[0]?.text).toBe("1848–1914");
			expect(valueTexts[1]?.text).toBe("Latin Factory Charter");
			expect(valueTexts[3]?.text).toBe("1802");
			expect(valueTexts[4]?.text).toBe("قانون المصانع الأول");
		},
	);

	it("applies page inline-start alignment to textColumns headers and cells but not chart cells", async () => {
		host.platformOS = "web";
		const value = bidiMixTimeline();
		await renderData(inlineUiData(value), { direction: "rtl", locale: "ar" });
		const disclosure = all().find((n) => n.kind === "Pressable");
		if (!disclosure) throw new Error("expected disclosure Pressable");
		await act(async () => {
			(disclosure.props.onPress as () => void)();
		});
		const headers = all().filter(
			(n) =>
				n.kind === "Text" &&
				typeof n.props.className === "string" &&
				(n.props.className.includes("w-28") ||
					n.props.className.includes("w-40") ||
					n.props.className.includes("w-56")) &&
				n.props.className.includes("font-medium") &&
				n.props.className.includes("text-body-sm") &&
				n.props.className.includes("py-1.5"),
		);
		expect(headers).toHaveLength(3);
		for (const h of headers) {
			expect(h.props.style).toEqual({ textAlign: "right" });
			expect("dir" in h.props).toBe(false);
		}
		// Table cells carry accessibilityLabel "header: value" (Date/التاریخ etc.).
		const label = "1848–1914";
		const dateCell = all().find(
			(n) =>
				n.kind === "Text" && n.text === label && n.props.accessibilityLabel,
		);
		expect(dateCell?.props.style).toEqual({ textAlign: "right" });
		expect("dir" in (dateCell?.props ?? {})).toBe(false);
	});

	it("pins TimelineRail source to wire all three text blocks without forcing dir or writingDirection (D1)", () => {
		const source = readFileSync(
			new URL("./inline-ui-preview.tsx", import.meta.url),
			"utf8",
		);
		const start = source.indexOf("function TimelineRail");
		const end = source.indexOf("export function InlineUiPreview");
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const railSource = source.slice(start, end).replace(/\/\/[^\n]*/g, "");
		expect(railSource).toContain("timelineInlineStartStyle(");
		// split by the literal yields occurrences + 1: all three <Text>s must have it.
		expect(railSource.split("style={alignStyle}")).toHaveLength(4);
		// Forcing page dir/writingDirection on the value Text would reverse LTR
		// ranges like "1848–1914" under an RTL page (designer control probe).
		expect(railSource).not.toMatch(DIR_PROP_RE);
		expect(railSource).not.toContain("writingDirection");
		expect(railSource).not.toContain("useComposedDir");
	});
});
