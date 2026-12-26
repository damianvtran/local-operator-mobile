/**
 * Rendered bidi-segment regressions for D1 (SubagentPane metadata), D2/D3
 * (SubagentsPanel subtitles + narrow-row cap) and D4 (`task` tool headline).
 *
 * Unlike string-join tests, these mount the real components (inside the real
 * `DirectionProvider` and real `useComposedDir` over mocked `react-native`
 * primitives that record props and parent linkage) so they fail if role, effort
 * and model collapse back into one joined string or lose the page's direction.
 */
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SubagentDetail, TranscriptEntry } from "@/contracts";
import { agentRoleLabel } from "@/features/session/agent-role-label";
import type {
	SubagentProjection,
	SubagentRowView,
} from "@/features/session/projection";
import { resetLocaleSource, setLocaleSource } from "@/i18n";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { DirectionProvider } from "@/ui/direction";

const NOOP = () => {};

type LayoutEvent = {
	nativeEvent: {
		layout: { x: number; y: number; width: number; height: number };
	};
};

type NodeRec = {
	id: string;
	parentId: string | null;
	kind: "View" | "Text" | "ScrollView" | "Pressable";
	className?: string;
	dir?: string;
	numberOfLines?: number;
	ellipsizeMode?: string;
	style?: unknown;
	testID?: string;
	onLayout?: (e: LayoutEvent) => void;
	text: string;
};

const host = vi.hoisted(() => ({
	views: new Map<string, import("react").ReactNode>(),
	nodes: new Map<string, Record<string, unknown>>(),
	language: "en",
	details: {} as Record<string, import("@/contracts").SubagentDetail>,
}));

vi.mock("@/features/auth/connection-provider", () => ({
	useLocaleFrame: () => host.language,
}));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: (role: string) => `token:${role}`,
	useReducedMotion: () => false,
	useTheme: () => ({ active: "dark" }),
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1, scale: 1 }),
}));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@/features/session/keyboard-frame", () => ({
	useKeyboardFrame: () => ({ overlap: 0, height: 0, visible: false }),
}));
vi.mock("@/features/session/pending-echo", () => ({
	usePendingEchoes: () => [],
}));
vi.mock("@/features/session/outbox", () => ({
	outbox: { discard: async () => {} },
}));
vi.mock("@/features/session/use-composer", () => ({
	useComposer: () => ({
		draft: "",
		setDraft: NOOP,
		images: [],
		putBack: NOOP,
		retry: NOOP,
		controls: {},
		sendMark: 0,
		retained: null,
		error: null,
		notice: null,
	}),
}));
vi.mock("@/features/session/use-subagent-runtime", () => ({
	useSubagentRuntime: () => ({
		state: { live: true, resumable: false, note: "", queuedSteers: 0 },
		modelSelector: "",
		effortRungs: [],
		status: null,
		settingsError: null,
		busy: false,
		clearError: NOOP,
		setModel: NOOP,
		setEffort: NOOP,
	}),
}));
vi.mock("@/features/session/use-subagent-transcript", () => ({
	useSubagentTranscript: (key: string) => ({
		detail: host.details[key] ?? null,
		missing: false,
		state: "rows",
		entries: [],
		live: false,
		retry: NOOP,
	}),
}));
vi.mock("@/features/session/components/composer", () => ({
	Composer: () => null,
}));
vi.mock("@/features/session/components/model-sheet", () => ({
	SessionRunSettingsSheet: () => null,
}));
vi.mock("@/features/session/components/pending-echo-row", () => ({
	PendingEchoRows: () => null,
}));
vi.mock("@/features/session/components/todos-panel", () => ({
	TodosPanel: () => null,
}));
vi.mock("@/features/session/components/transcript-list", () => ({
	TranscriptList: () => null,
}));
vi.mock("@/features/session/components/user-message-clamp", () => ({
	UserMessageClamp: ({ children }: { children?: ReactNode }) =>
		children ?? null,
}));
vi.mock("@/ui/components", () => ({
	Badge: ({ label }: { label: string }) => createElement("span", null, label),
	Button: () => null,
	EmptyState: () => null,
	Skeleton: () => null,
}));
vi.mock("lucide-react-native", () => ({
	Hourglass: () => null,
	MessageSquareOff: () => null,
	MessagesSquare: () => null,
}));
vi.mock("@/features/session/components/markdown", () => ({
	Markdown: () => null,
}));
vi.mock("@/features/session/components/live-glyph", () => ({
	LiveGlyph: () => null,
}));

vi.mock("react-native", async () => {
	const ReactMod = await import("react");
	const ctx = ReactMod.createContext<string | null>(null);
	type Props = Record<string, unknown> & { children?: ReactNode };

	const textOf = (node: ReactNode): string => {
		if (typeof node === "string" || typeof node === "number")
			return String(node);
		if (Array.isArray(node)) return node.map(textOf).join("");
		if (node && typeof node === "object" && "props" in node) {
			return textOf((node.props as Props).children);
		}
		return "";
	};

	const makePrimitive = (
		kind: "View" | "Text" | "ScrollView" | "Pressable",
	) => {
		return (props: Props) => {
			const parentId = ReactMod.useContext(ctx);
			const id = ReactMod.useId();
			host.nodes.set(id, {
				id,
				parentId,
				kind,
				className: props.className as string | undefined,
				dir: props.dir as string | undefined,
				numberOfLines: props.numberOfLines as number | undefined,
				ellipsizeMode: props.ellipsizeMode as string | undefined,
				style: props.style,
				testID: props.testID as string | undefined,
				onLayout: props.onLayout as ((e: LayoutEvent) => void) | undefined,
				text: textOf(props.children),
			});
			const tag = kind === "Text" ? "span" : "div";
			return ReactMod.createElement(
				ctx.Provider,
				{ value: id },
				ReactMod.createElement(tag, null, props.children),
			);
		};
	};

	return {
		Platform: {
			OS: "web",
			select: (o: Record<string, unknown>) => o.web ?? o.default,
		},
		View: makePrimitive("View"),
		Text: makePrimitive("Text"),
		ScrollView: makePrimitive("ScrollView"),
		Pressable: makePrimitive("Pressable"),
		useWindowDimensions: () => ({ width: 390, height: 844 }),
	};
});

import type { TextStyle } from "react-native";
import {
	TASK_LABEL_MIN_WIDTH,
	taskSummaryRuns,
} from "@/features/session/summary-segments";
import { SegmentedTextRow } from "./segmented-text-row";
import { SubagentPane } from "./subagent-pane";
import { SubagentsPanel } from "./subagents-panel";
import { ToolRow } from "./tool-row";

const allNodes = (): NodeRec[] =>
	[...host.nodes.values()] as unknown as NodeRec[];

const nodeByTestId = (testID: string): NodeRec => {
	const found = allNodes().find((n) => n.testID === testID);
	if (!found) throw new Error(`no rendered node with testID ${testID}`);
	return found;
};

/** Direct `<Text>` children of a container node, in render order. */
const childTexts = (container: NodeRec): NodeRec[] =>
	allNodes().filter((n) => n.kind === "Text" && n.parentId === container.id);

const detailOf = (overrides: Partial<SubagentDetail> = {}): SubagentDetail => ({
	job_id: "job-a",
	label: "Child pane title label",
	agent: "tui-designer",
	status: "running",
	progress: "",
	elapsed_s: 42,
	model_label: "anthropic/claude-opus-5",
	result_text: "",
	error_text: "",
	parent_job_id: null,
	session_id: null,
	prompt: "",
	launch_message_id: "",
	effort: "high",
	ancestors: [],
	ancestor_ids: [],
	child_ids: [],
	peer_ids: [],
	transcript: [],
	todos: [],
	activity: "",
	version: 1,
	...overrides,
});

const PANE_RUNTIME = {
	projection: null,
	models: [],
	hydrated: true,
	awaitingVisit: false,
	attachmentVisit: false,
	canActOnVisit: () => false,
	source: null,
	loadImage: NOOP,
	loadAgent: () => Promise.resolve(null),
	loadAgentHistory: null,
} as unknown as Parameters<typeof SubagentPane>[0]["runtime"];

const toolEntry = (
	agent: string,
	label: string,
	id = "t-1",
): TranscriptEntry => ({
	id,
	kind: "tool",
	text: "",
	tool_call_id: `call-${id}`,
	tool_name: "task",
	tool_state: "running",
	summary: "task",
	intent: "",
	diff_added: 0,
	diff_removed: 0,
	elapsed_s: 14,
	error: "",
	details: { args: { agent, label } },
	images: [],
	final: false,
	text_complete: true,
});

const isRtlLang = (lang: string) => lang === "ar" || lang === "ur";

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;

const renderTree = async (lang: string, children: ReactNode) => {
	host.language = lang;
	setLocaleSource(() => host.language);
	await act(async () => {
		root?.render(
			<DirectionProvider
				direction={isRtlLang(lang) ? "rtl" : "ltr"}
				locale={lang}
			>
				{children}
			</DirectionProvider>,
		);
	});
};

const mountPane = async (lang: string, detail: Partial<SubagentDetail>) => {
	host.details = {
		"session-1:job-a": detailOf({ job_id: "job-a", ...detail }),
	};
	await renderTree(
		lang,
		<SubagentPane
			sessionId="session-1"
			jobId="job-a"
			runtime={PANE_RUNTIME}
			capabilities={null}
			onOpenAgent={NOOP}
			onReKey={NOOP}
		/>,
	);
};

beforeEach(() => {
	host.nodes.clear();
	host.language = "en";
	dom = installDomShim();
	const docObj = (
		globalThis as unknown as { document: Record<string, unknown> }
	).document;
	docObj.documentElement = {
		getAttribute: () => null,
		setAttribute: () => {},
		removeAttribute: () => {},
	};
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	if (root) {
		await act(async () => root?.unmount());
		root = null;
	}
	dom?.dispose();
	dom = null;
	resetLocaleSource();
});

describe("D1: SubagentPane metadata renders separated atomic runs on composed page direction", () => {
	it.each([
		["ar", "tui-designer"],
		["ar", "reviewer"],
		["ar", "my-custom-bot"],
		["ur", "tui-designer"],
		["ur", "qa-tester"],
	] as const)(
		"%s / %s: role, effort and model are distinct segment nodes under outer dir=rtl",
		async (lang, agent) => {
			await mountPane(lang, {
				agent,
				effort: "high",
				model_label: "anthropic/claude-opus-5",
			});
			const roleLabel = agentRoleLabel(agent);
			const outer = nodeByTestId("subagent-pane-metadata");
			expect(outer.dir).toBe("rtl");
			expect(outer.dir).not.toBe("auto");

			const kids = childTexts(outer);
			const segmentTexts = kids.filter((k) => k.text !== " · ");
			const separators = kids.filter((k) => k.text === " · ");
			expect(segmentTexts.map((s) => s.text)).toEqual([
				roleLabel,
				"high",
				"anthropic/claude-opus-5",
			]);
			expect(separators).toHaveLength(2);
			expect(kids.map((k) => k.text).join("")).toBe(
				`${roleLabel} · high · anthropic/claude-opus-5`,
			);

			// Every segment Text is single-line tail-ellipsizing; LTR runs carry dir="ltr".
			for (const seg of segmentTexts) {
				expect(seg.numberOfLines).toBe(1);
				expect(seg.ellipsizeMode).toBe("tail");
			}
			expect(segmentTexts[1]?.dir).toBe("ltr");
			expect(segmentTexts[2]?.dir).toBe("ltr");
		},
	);

	it("skips a missing effort separator cleanly and keeps LTR outer direction in en", async () => {
		await mountPane("en", {
			agent: "my-custom-bot",
			effort: "",
			model_label: "Opus",
		});
		const outer = nodeByTestId("subagent-pane-metadata");
		expect(outer.dir).toBe("ltr");
		const kids = childTexts(outer);
		expect(kids.map((k) => k.text)).toEqual(["my-custom-bot", " · ", "Opus"]);
	});
});

const rowView = (overrides: Partial<SubagentRowView>): SubagentRowView => ({
	jobId: "job-1",
	label: "Align trace rail baselines",
	status: "running",
	glyph: "⟳",
	inkClass: "text-accent",
	agent: "reviewer",
	effort: "high",
	elapsed: "2 min 14 s",
	depth: 0,
	testID: "subagent-chip-job-1",
	...overrides,
});

const projectionOf = (rows: SubagentRowView[]): SubagentProjection => ({
	rows,
	running: rows.length,
	total: rows.length,
	empty: false,
	clauses: [
		{
			status: "running",
			word: "running",
			count: rows.length,
			inkClass: "text-ink-muted",
		},
	],
	totalLabel: `${rows.length} agents`,
});

describe("D2: SubagentsPanel subtitles isolate role and effort under composed direction", () => {
	it("renders ar tui-designer and custom my-custom-bot with the same outer dir and separate runs", async () => {
		const proj = projectionOf([
			rowView({
				jobId: "j1",
				testID: "subagent-chip-j1",
				agent: "tui-designer",
				effort: "high",
			}),
			rowView({
				jobId: "j2",
				testID: "subagent-chip-j2",
				agent: "my-custom-bot",
				effort: "med",
			}),
			rowView({
				jobId: "j3",
				testID: "subagent-chip-j3",
				agent: "reviewer",
				effort: "",
			}),
		]);
		await renderTree(
			"ar",
			<SubagentsPanel
				subagents={proj}
				open
				onToggle={NOOP}
				onOpenAgent={NOOP}
				viewportHeight={700}
				testID="panel"
			/>,
		);
		const sub1 = nodeByTestId("subagent-chip-j1-subtitle");
		const sub2 = nodeByTestId("subagent-chip-j2-subtitle");
		const sub3 = nodeByTestId("subagent-chip-j3-subtitle");
		expect(sub1.dir).toBe("rtl");
		expect(sub2.dir).toBe("rtl");
		expect(sub3.dir).toBe("rtl");

		expect(childTexts(sub1).map((n) => n.text)).toEqual([
			agentRoleLabel("tui-designer"),
			" · ",
			"high",
		]);
		expect(childTexts(sub2).map((n) => n.text)).toEqual([
			"my-custom-bot",
			" · ",
			"med",
		]);
		// Empty effort leaves no trailing separator.
		expect(childTexts(sub3).map((n) => n.text)).toEqual([
			agentRoleLabel("reviewer"),
		]);
		for (const sub of [sub1, sub2]) {
			for (const t of childTexts(sub)) {
				if (t.text !== " · ") {
					expect(t.numberOfLines).toBe(1);
					expect(t.ellipsizeMode).toBe("tail");
				}
			}
		}
	});
});

describe("D3: narrow 320pt single-line rows and non-uniform measured heights never slice a row", () => {
	it("keeps title and subtitle single-line and lands maxHeight on cumulative row boundaries", async () => {
		const rows = [
			rowView({ jobId: "r0", testID: "subagent-chip-r0", agent: "reviewer" }),
			rowView({
				jobId: "r1",
				testID: "subagent-chip-r1",
				agent: "copy-reviewer",
			}),
			rowView({
				jobId: "r2",
				testID: "subagent-chip-r2",
				agent: "tui-designer",
			}),
			rowView({
				jobId: "r3",
				testID: "subagent-chip-r3",
				agent: "architect",
				effort: "med",
			}),
		];
		await renderTree(
			"fr",
			<SubagentsPanel
				subagents={projectionOf(rows)}
				open
				onToggle={NOOP}
				onOpenAgent={NOOP}
				viewportHeight={700}
				testID="panel-320"
			/>,
		);
		// Window width 390 in hook mock; simulate narrow row texts at 320pt by props:
		// title Text and all subtitle segment Texts are numberOfLines={1} ellipsizeMode=tail.
		const titles = allNodes().filter(
			(n) => n.kind === "Text" && n.className === "text-body-sm text-ink",
		);
		expect(titles).toHaveLength(4);
		for (const t of titles) expect(t.numberOfLines).toBe(1);

		const rowViews = allNodes().filter((n) => typeof n.onLayout === "function");
		expect(rowViews).toHaveLength(4);

		// Heights modeled after D3's non-uniform wrap case: row 0 53.1pt, rows 1-3 70pt.
		const heights = [53.1, 70, 70, 70];
		await act(async () => {
			rowViews.forEach((v, i) => {
				v.onLayout?.({
					nativeEvent: {
						layout: { x: 0, y: i * 60, width: 200, height: heights[i] ?? 0 },
					},
				});
			});
		});

		const scroller = nodeByTestId("subagents-body");
		const maxHeight = (scroller.style as { maxHeight?: number } | undefined)
			?.maxHeight;
		if (typeof maxHeight !== "number")
			throw new Error("expected numeric subagents-body maxHeight");
		// Recomputed by rosterBody over the measured heights (not row 0 alone): cap is
		// between row 2 and row 3 at exact cumulative bottom 193.1, never 4*53.1=212.4.
		expect(maxHeight).toBeCloseTo(193.1, 6);
		let top = 0;
		heights.forEach((h) => {
			const bottom = top + h;
			expect(bottom <= maxHeight + 1e-9 || top >= maxHeight - 1e-9).toBe(true);
			top = bottom;
		});
	});
});

const flatStyle = (s: unknown): Record<string, unknown> => {
	if (!s) return {};
	if (Array.isArray(s)) return Object.assign({}, ...s.map(flatStyle));
	return s as Record<string, unknown>;
};

describe("D4: task tool headline isolates role and custom label on composed direction", () => {
	it("renders ar/ur copy-reviewer + Audit billing copy as role + natural-dir label runs under dir=rtl", async () => {
		for (const lang of ["ar", "ur"]) {
			await renderTree(
				lang,
				<ToolRow
					entry={toolEntry("copy-reviewer", "Audit billing copy")}
					open={false}
				/>,
			);
			const outer = nodeByTestId("tool-row-task-summary");
			expect(outer.dir).toBe("rtl");
			expect(outer.dir).not.toBe("auto");
			const kids = childTexts(outer);
			expect(kids.map((n) => n.text)).toEqual([
				agentRoleLabel("copy-reviewer"),
				" · ",
				"Audit billing copy",
			]);
			const labelSeg = kids[2];
			// `dir: "auto"` omits the `dir` prop (RNW defaults `dir="auto"`) and omits
			// forced LTR writingDirection so Latin labels resolve `ltr` naturally.
			expect(labelSeg?.dir).toBeUndefined();
			expect(flatStyle(labelSeg?.style).writingDirection).toBeUndefined();
			expect(flatStyle(labelSeg?.style).direction).toBeUndefined();
			expect(labelSeg?.numberOfLines).toBe(1);
			expect(labelSeg?.ellipsizeMode).toBe("tail");
		}
	});

	it.each(["ar", "ur"])(
		"renders %s Arabic task labels without forced LTR and with readable floor + role yield (D4a/D4b)",
		async (lang) => {
			await renderTree(
				lang,
				<ToolRow
					entry={toolEntry(
						"ux-reviewer",
						"مراجعة تجربة المستخدم",
						`ar-${lang}`,
					)}
					open={false}
				/>,
			);
			const outer = nodeByTestId("tool-row-task-summary");
			expect(outer.dir).toBe("rtl");
			const kids = childTexts(outer);
			expect(kids.map((n) => n.text)).toEqual([
				agentRoleLabel("ux-reviewer"),
				" · ",
				"مراجعة تجربة المستخدم",
			]);
			const [roleSeg, sepSeg, labelSeg] = kids;
			const labelStyle = flatStyle(labelSeg?.style) as TextStyle;
			const roleStyle = flatStyle(roleSeg?.style) as TextStyle;
			const sepStyle = flatStyle(sepSeg?.style) as TextStyle;

			// D4a: label establishes natural base (`dir="auto"` on RNW, no forced ltr).
			expect(labelSeg?.dir).not.toBe("ltr");
			expect(labelSeg?.dir).toBeUndefined();
			expect(labelStyle.writingDirection).toBeUndefined();
			expect(labelStyle.direction).toBeUndefined();
			expect(labelSeg?.numberOfLines).toBe(1);
			expect(labelSeg?.ellipsizeMode).toBe("tail");

			// D4b: maxWidth cap cleared on every run; role shares shrink down to 0;
			// label has a positive readable floor and higher shrink weight so
			// separator + label never get pushed outside the summary clip.
			for (const k of kids) {
				expect(flatStyle(k.style).maxWidth).not.toBe("100%");
				expect(
					typeof flatStyle(k.style).maxWidth === "number" || k.text === " · ",
				).toBe(true);
			}
			expect(Number(roleStyle.flexShrink)).toBeGreaterThan(0);
			expect(roleStyle.minWidth).toBe(0);
			expect(Number(labelStyle.flexShrink)).toBeGreaterThan(
				Number(roleStyle.flexShrink),
			);
			expect(Number(labelStyle.minWidth)).toBe(TASK_LABEL_MIN_WIDTH);
			expect(TASK_LABEL_MIN_WIDTH).toBeGreaterThanOrEqual(24);
			expect(sepStyle.flexShrink).toBe(0);
		},
	);

	it("applies shrink styles on dir=auto runs and LTR styles only on dir=ltr runs in SegmentedTextRow", async () => {
		await renderTree(
			"ar",
			<SegmentedTextRow
				runs={[
					{
						kind: "segment",
						key: "role",
						text: "مصمم TUI",
						dir: "auto",
						shrink: true,
					},
					{ kind: "separator", key: "s1", text: " · " },
					{
						kind: "segment",
						key: "model",
						text: "anthropic/claude-opus-5",
						dir: "ltr",
						shrink: true,
					},
					{ kind: "separator", key: "s2", text: " · " },
					{
						kind: "segment",
						key: "effort",
						text: "high",
						dir: "ltr",
						shrink: false,
					},
				]}
				textClassName="text-meta text-ink-dim"
				testID="seg-unit"
			/>,
		);
		const kids = childTexts(nodeByTestId("seg-unit"));
		expect(kids.map((k) => k.text)).toEqual([
			"مصمم TUI",
			" · ",
			"anthropic/claude-opus-5",
			" · ",
			"high",
		]);
		const autoStyle = flatStyle(kids[0]?.style);
		expect(autoStyle.flexShrink).toBe(1);
		expect(autoStyle.minWidth).toBe(0);
		expect(kids[0]?.dir).toBeUndefined();

		const modelStyle = flatStyle(kids[2]?.style);
		expect(modelStyle.flexShrink).toBe(1);
		expect(modelStyle.minWidth).toBe(0);
		expect(modelStyle.writingDirection).toBe("ltr");
		expect(kids[2]?.dir).toBe("ltr");

		expect(flatStyle(kids[4]?.style).flexShrink).toBe(0);
		expect(kids[4]?.dir).toBe("ltr");
		for (const k of kids) {
			expect(flatStyle(k.style).maxWidth).not.toBe("100%");
		}
	});

	it("keeps narrow-slot minimum flex contribution of taskSummaryRuns well below 85px", () => {
		const runs = taskSummaryRuns({
			role: "my-custom-bot",
			label: "Nightly changelog · part two",
		});
		expect(runs).toHaveLength(3);
		const role = runs[0];
		const label = runs[2];
		if (role?.kind !== "segment" || label?.kind !== "segment") {
			throw new Error("expected role and label segments");
		}
		// Worst-case sum of minimum widths: role (minWidth 0) + separator + label floor
		// must stay well under an ~85px summary slot so role absorbs all remaining
		// negative free space and separator + label stay inside the clip box.
		const minSum = 0 + 12 + (label.minWidth ?? 0);
		expect(minSum).toBeLessThan(85);
		expect(role.shrink).toBe(true);
	});

	it("never mis-splits a custom task label containing ' · '", async () => {
		await renderTree(
			"ar",
			<ToolRow entry={toolEntry("coder", "Audit A · part B")} open={false} />,
		);
		const kids = childTexts(nodeByTestId("tool-row-task-summary"));
		expect(kids.map((n) => n.text)).toEqual([
			agentRoleLabel("coder"),
			" · ",
			"Audit A · part B",
		]);
	});

	it("preserves label === agent dedup and gives custom and built-in adjacent rows identical outer dir", async () => {
		await renderTree(
			"ar",
			<>
				<ToolRow entry={toolEntry("coder", "coder", "t-a")} open={false} />
				<ToolRow
					entry={toolEntry("my-custom-bot", "my-custom-bot", "t-b")}
					open={false}
				/>
			</>,
		);
		const outers = allNodes().filter(
			(n) => n.testID === "tool-row-task-summary",
		);
		expect(outers).toHaveLength(2);
		expect(outers.map((o) => o.dir)).toEqual(["rtl", "rtl"]);
		const firstOuter = outers[0];
		const secondOuter = outers[1];
		if (!firstOuter || !secondOuter) throw new Error("expected two summaries");
		expect(childTexts(firstOuter).map((n) => n.text)).toEqual([
			agentRoleLabel("coder"),
		]);
		expect(childTexts(secondOuter).map((n) => n.text)).toEqual([
			"my-custom-bot",
		]);
	});

	it("leaves non-task tool summaries on the original single Text path", async () => {
		const bash = {
			...toolEntry("coder", "x"),
			tool_name: "bash",
			summary: "pytest -q src/features/session",
		};
		await renderTree("ar", <ToolRow entry={bash} open={false} />);
		expect(allNodes().some((n) => n.testID === "tool-row-task-summary")).toBe(
			false,
		);
		expect(
			allNodes().some(
				(n) => n.kind === "Text" && n.text === "pytest -q src/features/session",
			),
		).toBe(true);
	});
});
