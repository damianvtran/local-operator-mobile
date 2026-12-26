/**
 * Subagent role labels repaint on a live language frame while custom profile
 * names, task labels and effort tokens stay literal.
 *
 * Modeled on `session-locale-frame.test.tsx`: both surfaces are mounted once
 * inside `memo()` wrappers whose props never change, only `configStore`'s real
 * `applyFrame` reducer moves `language`, `useLocaleFrame` runs its production
 * body (`useStore` over that store), and `t()` resolves against the same store
 * via `setLocaleSource`.
 *
 * Phase A note: non-en `mobile.roles.json` still hold temporary English
 * scaffolds until the translator wave lands, so this test installs sentinel `fr`
 * values for three `mobile.roles.*` keys IN MEMORY ONLY and restores the exact
 * prior values in `afterEach`. It never reads or edits non-en catalogue files.
 */
import { act, createElement, memo, type ReactNode, useId } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import type { SubagentDetail, SubagentRow } from "@/contracts";
import { projectSubagents } from "@/features/session/projection";
import { CATALOGUES, resetLocaleSource, setLocaleSource } from "@/i18n";
import { createConfigStore } from "@/state/config-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const NOOP = () => {};

const host = vi.hoisted(() => ({
	store: null as unknown as ReturnType<
		typeof import("@/state/config-store").createConfigStore
	>,
	textNodes: new Map<
		string,
		{
			className?: string;
			numberOfLines?: number;
			ariaHidden?: boolean;
			text: string;
		}
	>(),
	viewNodes: new Map<
		string,
		{
			className?: string;
			dir?: string;
			testID?: string;
			text: string;
		}
	>(),
	pressables: new Map<string, string | undefined>(),
	details: {} as Record<string, SubagentDetail>,
}));

vi.mock("@/features/auth/connection-provider", () => ({
	useLocaleFrame: () => useStore(host.store, (state) => state.language),
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#111111" }));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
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
vi.mock("react-native", () => {
	type Props = {
		children?: ReactNode;
		className?: string;
		numberOfLines?: number;
		dir?: string;
		"aria-hidden"?: boolean;
		accessibilityLabel?: string;
		testID?: string;
	};
	const textOf = (node: ReactNode): string => {
		if (typeof node === "string" || typeof node === "number")
			return String(node);
		if (Array.isArray(node)) return node.map(textOf).join("");
		if (node && typeof node === "object" && "props" in node)
			return textOf((node.props as Props).children);
		return "";
	};
	return {
		Platform: { OS: "ios", select: (o: Record<string, unknown>) => o.ios },
		useWindowDimensions: () => ({ width: 390, height: 844 }),
		View: ({ children, className, dir, testID }: Props) => {
			const id = useId();
			host.viewNodes.set(id, {
				className,
				dir,
				testID,
				text: textOf(children),
			});
			return createElement("div", null, children);
		},
		ScrollView: ({ children }: Props) => createElement("div", null, children),
		Text: ({ children, className, numberOfLines, ...rest }: Props) => {
			const id = useId();
			host.textNodes.set(id, {
				className,
				numberOfLines,
				ariaHidden: rest["aria-hidden"],
				text: textOf(children),
			});
			return createElement("span", null, children);
		},
		Pressable: ({ children, accessibilityLabel, testID }: Props) => {
			if (testID !== undefined) host.pressables.set(testID, accessibilityLabel);
			return createElement("div", null, children);
		},
	};
});

import { SubagentPane } from "./subagent-pane";
import { SubagentsPanel } from "./subagents-panel";

const wireRow = (
	overrides: Partial<SubagentRow> &
		Pick<SubagentRow, "job_id" | "label" | "agent">,
): SubagentRow =>
	({
		status: "running",
		progress: "",
		elapsed_s: 12,
		model_label: "Opus",
		result_text: "",
		error_text: "",
		parent_job_id: null,
		session_id: null,
		prompt: "",
		launch_message_id: "",
		effort: "",
		ancestors: [],
		ancestor_ids: [],
		child_ids: [],
		peer_ids: [],
		transcript: [],
		todos: [],
		activity: "",
		...overrides,
	}) satisfies SubagentRow;

const detailOf = (overrides: Partial<SubagentDetail> = {}): SubagentDetail => ({
	job_id: "job-a",
	label: "Child pane title label",
	agent: "coder",
	status: "running",
	progress: "",
	elapsed_s: 12,
	model_label: "anthropic/claude-opus-5-5",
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

const PANEL_PROJECTION = projectSubagents([
	wireRow({
		job_id: "job-a",
		label: "Ship role labels",
		agent: "coder",
		effort: "high",
		status: "running",
	}),
	wireRow({
		job_id: "job-b",
		label: "Write release notes",
		agent: "changelog-writer",
		effort: "",
		status: "completed",
	}),
	wireRow({
		job_id: "job-c",
		label: "Check QA pass",
		agent: "qa-tester",
		effort: "",
		status: "queued",
	}),
]);

const StaticPanel = memo(() => (
	<SubagentsPanel
		subagents={PANEL_PROJECTION}
		open
		onToggle={NOOP}
		onOpenAgent={NOOP}
		viewportHeight={800}
		testID="subagents-panel"
	/>
));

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

const StaticPanes = memo(() => (
	<>
		<SubagentPane
			sessionId="session-1"
			jobId="job-a"
			runtime={PANE_RUNTIME}
			capabilities={null}
			onOpenAgent={NOOP}
			onReKey={NOOP}
		/>
		<SubagentPane
			sessionId="session-1"
			jobId="job-b"
			runtime={PANE_RUNTIME}
			capabilities={null}
			onOpenAgent={NOOP}
			onReKey={NOOP}
		/>
	</>
));

const SENTINELS: Record<string, string> = {
	"mobile.roles.coder": "Développeur sentinel",
	"mobile.roles.qa_tester": "Testeur QA sentinel",
};
const originalSentinels = new Map<string, string>();

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

const frame = (language: string, at: number) =>
	host.store
		.getState()
		.applyFrame({ changed_keys: ["language"], language }, at);

const valuesWhere = (
	match: (entry: {
		className?: string;
		numberOfLines?: number;
		ariaHidden?: boolean;
	}) => boolean,
): string[] =>
	[...host.textNodes.values()].filter(match).map((entry) => entry.text);

const viewTextWhere = (
	match: (entry: {
		className?: string;
		dir?: string;
		testID?: string;
	}) => boolean,
): string[] =>
	[...host.viewNodes.values()].filter(match).map((entry) => entry.text);

/** Row subtitles are now isolated segment runs inside one `SegmentedTextRow`
 *  container per row (`<testID>-subtitle`); its concatenated text is still the
 *  exact `role · effort` line. */
const panelSubtitles = (): string[] =>
	viewTextWhere((e) => e.testID?.endsWith("-subtitle") === true);

const panelLabels = (): string[] =>
	valuesWhere((e) => e.className === "text-body-sm text-ink");

/** The `SubagentPane` status-strip metadata container (segmented runs). */
const paneMetadata = (): string[] =>
	viewTextWhere((e) => e.testID === "subagent-pane-metadata");

beforeEach(() => {
	host.store = createConfigStore({ now: () => 1 });
	host.textNodes.clear();
	host.viewNodes.clear();
	host.pressables.clear();
	host.details = {
		"session-1:job-a": detailOf({
			job_id: "job-a",
			agent: "coder",
			effort: "high",
		}),
		"session-1:job-b": detailOf({
			job_id: "job-b",
			agent: "changelog-writer",
			effort: "",
		}),
	};
	setLocaleSource(() => host.store.getState().language);
	for (const [key, value] of Object.entries(SENTINELS)) {
		const catalogue = CATALOGUES.fr as Record<string, string>;
		originalSentinels.set(key, catalogue[key] as string);
		catalogue[key] = value;
	}
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	const catalogue = CATALOGUES.fr as Record<string, string>;
	for (const [key, value] of originalSentinels) catalogue[key] = value;
	originalSentinels.clear();
	resetLocaleSource();
});

describe("built-in role display labels follow a live language frame", () => {
	it("SubagentsPanel repaints localized subtitles while labels, custom agents and accessibility names stay literal", async () => {
		await act(async () => {
			frame("en", 1);
			root.render(<StaticPanel />);
		});
		expect(panelSubtitles()).toEqual([
			"Coder · high",
			"changelog-writer",
			"QA tester",
		]);
		expect(panelLabels()).toEqual([
			"Ship role labels",
			"Write release notes",
			"Check QA pass",
		]);

		await act(async () => frame("fr", 2));
		// `coder` and `qa-tester` repaint; effort (`high`) and custom profile
		// (`changelog-writer`) do not, and empty effort adds no trailing `" · "`.
		expect(panelSubtitles()).toEqual([
			"Développeur sentinel · high",
			"changelog-writer",
			"Testeur QA sentinel",
		]);
		expect(panelLabels()).toEqual([
			"Ship role labels",
			"Write release notes",
			"Check QA pass",
		]);
		expect(host.pressables.get("subagent-chip-job-a")).toBe(
			"Ship role labels, running",
		);
		expect(host.pressables.get("subagent-chip-job-b")).toBe(
			"Write release notes, completed",
		);

		await act(async () => frame("en", 3));
		expect(panelSubtitles()).toEqual([
			"Coder · high",
			"changelog-writer",
			"QA tester",
		]);
	});

	it("SubagentPane repaints header metadata on language switch while keeping effort, model and custom agent names", async () => {
		await act(async () => {
			frame("en", 1);
			root.render(<StaticPanes />);
		});
		expect(paneMetadata()).toEqual([
			"Coder · high · anthropic/claude-opus-5-5",
			"changelog-writer · anthropic/claude-opus-5-5",
		]);

		await act(async () => frame("fr", 2));
		expect(paneMetadata()).toEqual([
			"Développeur sentinel · high · anthropic/claude-opus-5-5",
			"changelog-writer · anthropic/claude-opus-5-5",
		]);

		await act(async () => frame("en", 3));
		expect(paneMetadata()).toEqual([
			"Coder · high · anthropic/claude-opus-5-5",
			"changelog-writer · anthropic/claude-opus-5-5",
		]);
	});
});
