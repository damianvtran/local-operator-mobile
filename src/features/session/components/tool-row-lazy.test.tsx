import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry, TranscriptEntryDetails } from "@/contracts";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const pressables = vi.hoisted(() => new Map<string, () => void>());

vi.mock("react-native", async () => {
	const passthrough = ({ children }: { children?: React.ReactNode }) =>
		children ?? null;
	return {
		Platform: { OS: "web" },
		View: passthrough,
		Text: passthrough,
		ScrollView: passthrough,
		Pressable: ({
			children,
			onPress,
			accessibilityLabel,
			testID,
		}: {
			children?:
				| React.ReactNode
				| ((state: { pressed: boolean }) => React.ReactNode);
			onPress?: () => void;
			accessibilityLabel?: string;
			testID?: string;
		}) => {
			const label = accessibilityLabel ?? testID ?? "";
			if (label && onPress) pressables.set(label, onPress);
			return typeof children === "function"
				? children({ pressed: false })
				: (children ?? null);
		},
		useWindowDimensions: () => ({ width: 390, height: 844 }),
		StyleSheet: {
			create: (v: unknown) => v,
			flatten: (v: unknown) => v,
		},
	};
});

vi.mock("lucide-react-native", () => ({
	Hourglass: () => null,
	MessageSquareOff: () => null,
	MessagesSquare: () => null,
	ChevronRight: () => null,
}));

vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => false,
	useTheme: () => ({ active: "light" }),
	useTokenColor: (role: string) => `token:${role}`,
}));

vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1, scale: 1 }),
}));

vi.mock("@/ui/direction", () => ({
	useIsRTL: () => false,
	useComposedDir: () => ({}),
	LTR_TEXT: {},
}));

vi.mock("@/ui/components/button", () => ({
	Button: ({ label, onPress }: { label: string; onPress?: () => void }) => {
		if (onPress) pressables.set(label, onPress);
		return createElement("button", { type: "button", onClick: onPress }, label);
	},
}));

vi.mock("expo-clipboard", () => ({
	setStringAsync: async () => true,
}));

vi.mock("@/features/session/components/markdown", async () => {
	const { createElement } = await import("react");
	return {
		Markdown: ({ text }: { text: string }) =>
			createElement("p", { "data-md": "" }, text),
	};
});

vi.mock("@/features/session/components/live-glyph", () => ({
	LiveGlyph: () => null,
}));

vi.mock("@/features/session/components/bridge-card-body", () => ({
	BridgeCardBodyRegion: () => null,
}));

import { ToolRow } from "./tool-row";

type TextNode = { nodeValue?: unknown; childNodes?: TextNode[] };
const textOf = (node: TextNode): string =>
	String(node.nodeValue ?? "") + (node.childNodes ?? []).map(textOf).join("");

function makeLazyBashEntry(id = "tool-lazy-1"): TranscriptEntry {
	return {
		id,
		kind: "tool",
		text: "",
		tool_call_id: `call-${id}`,
		tool_name: "bash",
		tool_state: "done",
		summary: "pytest -q tests/test_mobile.py",
		intent: "",
		diff_added: 0,
		diff_removed: 0,
		elapsed_s: 0.4,
		error: "",
		details: {},
		details_lazy: true,
		images: [],
		final: true,
		text_complete: true,
	};
}

describe("ToolRow lazy details expand & retry lifecycle", () => {
	let dom: DomShim | null = null;
	let root: ReturnType<typeof createRoot> | null = null;

	afterEach(async () => {
		if (root) {
			await act(async () => root?.unmount());
			root = null;
		}
		dom?.dispose();
		dom = null;
		pressables.clear();
		vi.restoreAllMocks();
	});

	it("resolves delayed async loadEntryDetails out of Loading, renders fetched output/args, and skips refetch on collapse/re-expand", async () => {
		dom = installDomShim();
		root = createRoot(dom.container as Element);
		const entry = makeLazyBashEntry("tool-delayed-1");
		const loadEntryDetails = vi.fn(
			async (): Promise<TranscriptEntryDetails | null> => {
				await new Promise((resolve) => setTimeout(resolve, 40));
				return {
					args: { command: "pytest -q tests/test_mobile.py" },
					output: "42 passed in 0.81s — LAZY_OUTPUT_SENTINEL",
				};
			},
		);

		await act(async () => {
			root?.render(
				createElement(ToolRow, {
					entry,
					open: true,
					onToggleOpen: () => {},
					loadEntryDetails,
				}),
			);
		});

		// Immediately after expand: loading state shown, fetch started once.
		expect(loadEntryDetails).toHaveBeenCalledTimes(1);
		expect(textOf(dom.container as TextNode)).toContain("Loading");

		// Wait past the 40ms async response: must transition OUT of Loading and render details!
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 80));
		});
		expect(textOf(dom.container as TextNode)).not.toContain("Loading");
		expect(textOf(dom.container as TextNode)).toContain("LAZY_OUTPUT_SENTINEL");
		expect(textOf(dom.container as TextNode)).toContain(
			"pytest -q tests/test_mobile.py",
		);

		// Collapsing and re-expanding the same already-loaded row must not refetch.
		await act(async () => {
			root?.render(
				createElement(ToolRow, {
					entry,
					open: false,
					onToggleOpen: () => {},
					loadEntryDetails,
				}),
			);
		});
		await act(async () => {
			root?.render(
				createElement(ToolRow, {
					entry,
					open: true,
					onToggleOpen: () => {},
					loadEntryDetails,
				}),
			);
		});
		expect(loadEntryDetails).toHaveBeenCalledTimes(1);
		expect(textOf(dom.container as TextNode)).toContain("LAZY_OUTPUT_SENTINEL");
	});

	it("transitions to Retry on failure and resolves details cleanly when Retry is tapped", async () => {
		dom = installDomShim();
		root = createRoot(dom.container as Element);
		const entry = makeLazyBashEntry("tool-retry-1");
		let attempt = 0;
		const loadEntryDetails = vi.fn(
			async (): Promise<TranscriptEntryDetails | null> => {
				attempt += 1;
				await new Promise((resolve) => setTimeout(resolve, 35));
				if (attempt === 1) return null;
				return {
					output: "RETRY_RESOLVED_OUTPUT_OK",
				};
			},
		);

		await act(async () => {
			root?.render(
				createElement(ToolRow, {
					entry,
					open: true,
					onToggleOpen: () => {},
					loadEntryDetails,
				}),
			);
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 70));
		});
		expect(loadEntryDetails).toHaveBeenCalledTimes(1);
		expect(textOf(dom.container as TextNode)).not.toContain("Loading");
		expect(textOf(dom.container as TextNode)).toContain("Try again");

		// Tap Retry -> second fetch runs and renders output.
		const retryPress = pressables.get("Try again");
		expect(retryPress).toBeDefined();
		await act(async () => {
			retryPress?.();
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 70));
		});
		expect(loadEntryDetails).toHaveBeenCalledTimes(2);
		expect(textOf(dom.container as TextNode)).toContain(
			"RETRY_RESOLVED_OUTPUT_OK",
		);
	});
});
