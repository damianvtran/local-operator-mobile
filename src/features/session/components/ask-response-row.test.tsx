import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TranscriptEntry } from "@/contracts";
import { resetLocaleSource, setLocaleSource } from "@/i18n";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const rnMock = vi.hoisted(() => ({
	pressables: [] as Array<{
		onPress?: () => void;
		accessibilityRole?: string;
		accessibilityLabel?: string;
		accessibilityState?: { expanded?: boolean };
		style?: { minHeight?: number };
		className?: string;
		testID?: string;
	}>,
	chevronTransforms: [] as string[],
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	type HostProps = {
		children?: React.ReactNode;
		className?: string;
		testID?: string;
		role?: string;
		dir?: string;
		style?: {
			minHeight?: number;
			pointerEvents?: string;
			transform?: Array<{ rotate?: string }>;
		};
		accessibilityRole?: string;
		accessibilityLabel?: string;
		accessibilityState?: { expanded?: boolean };
		"aria-expanded"?: boolean;
		"aria-hidden"?: boolean;
		disabled?: boolean;
		onPress?: () => void;
	};
	return {
		Platform: { OS: "web" },
		Animated: undefined,
		Easing: undefined,
		View: ({ children, className, testID, role, style }: HostProps) => {
			const rotate = style?.transform?.[0]?.rotate;
			if (rotate) rnMock.chevronTransforms.push(rotate);
			return React.createElement(
				"div",
				{
					"data-class": className,
					"data-testid": testID,
					role,
					"data-rotate": rotate,
				},
				children,
			);
		},
		Text: ({ children, className, dir }: HostProps) =>
			React.createElement("span", { "data-class": className, dir }, children),
		Pressable: (props: HostProps) => {
			rnMock.pressables.push({
				onPress: props.onPress,
				accessibilityRole: props.accessibilityRole,
				accessibilityLabel: props.accessibilityLabel,
				accessibilityState: props.accessibilityState,
				style: props.style,
				className: props.className,
				testID: props.testID,
			});
			return React.createElement(
				"button",
				{
					type: "button",
					"data-testid": props.testID,
					"data-class": props.className,
					role: props.accessibilityRole,
					"aria-label": props.accessibilityLabel,
					"aria-expanded": props["aria-expanded"],
					disabled: props.disabled,
				},
				props.children,
			);
		},
		StyleSheet: {
			create: (v: unknown) => v,
			flatten: (v: unknown) => v,
		},
	};
});

vi.mock("lucide-react-native", async () => {
	const React = await import("react");
	return {
		Clock: ({
			size,
			color,
			"aria-hidden": ariaHidden,
		}: {
			size?: number;
			color?: string;
			"aria-hidden"?: boolean;
		}) =>
			React.createElement("span", {
				"data-icon": "Clock",
				"data-size": size,
				"data-color": color,
				"aria-hidden": ariaHidden,
			}),
		ChevronRight: ({ size, color }: { size?: number; color?: string }) =>
			React.createElement("span", {
				"data-icon": "ChevronRight",
				"data-size": size,
				"data-color": color,
			}),
	};
});

vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => false,
	useTokenColor: (role: string) => `token:${role}`,
}));

vi.mock("@/lib/haptics", () => ({
	haptic: () => {},
}));

vi.mock("@/state/ui-store", () => ({
	useUiStore: (selector: (s: { showToast: () => void }) => unknown) =>
		selector({ showToast: () => {} }),
}));

const { DirectionProvider } = await import("@/ui/direction");
const { AskResponseRow } = await import("./ask-response-row");
const { extractTimeoutQuestions } = await import("./ask-timeout-card");

const COMMENTS_RE = /\/\*[\s\S]*?\*\/|\/\/.*$/gm;
const OFF_SCALE_SPACING_RE = /\b-?(?:p[trblxyse]?|m[trblxyse]?|gap)-\d+\.5\b/;

const baseEntry = (over: Partial<TranscriptEntry>): TranscriptEntry => ({
	id: "ask-row-1",
	kind: "ask_timeout",
	text: "",
	tool_call_id: "",
	tool_name: "",
	tool_state: "done",
	summary: "",
	intent: "",
	diff_added: 0,
	diff_removed: 0,
	elapsed_s: 0,
	error: "",
	details: {},
	images: [],
	final: true,
	text_complete: true,
	...over,
});

beforeEach(() => {
	rnMock.pressables.length = 0;
	rnMock.chevronTransforms.length = 0;
});

afterEach(() => {
	resetLocaleSource();
});

describe("AskResponseRow — timed-out ask card", () => {
	it("keeps strictly on-scale spacing in ask-timeout-card.tsx (BLOCKER-1 / U-42)", () => {
		const source = readFileSync(
			new URL("./ask-timeout-card.tsx", import.meta.url),
			"utf8",
		).replace(COMMENTS_RE, "");
		expect(source).not.toMatch(OFF_SCALE_SPACING_RE);
	});

	it("renders ask_timeout as a bordered surface card with Clock badge, questions, flush disclosure, and AskIdFoot", () => {
		const entry = baseEntry({
			kind: "ask_timeout",
			text: "Timed out after 5m — the agent goes ahead without your answer",
			details: {
				ask_id: "a-745e",
				status: "timed_out",
				questions: [
					{
						id: "q1",
						question: "Which target branch should I deploy?",
						multi: false,
						secret: false,
						persist: false,
						options: [],
					},
					{
						id: "q2",
						question: "Run smoke tests after deploy?",
						multi: false,
						secret: false,
						persist: false,
						options: [],
					},
				],
				text: "User did not respond within 5m; proceed with defaults.",
			},
		});

		const markup = renderToStaticMarkup(
			<AskResponseRow entry={entry} testID="ask-timeout-card" />,
		);

		// Bordered card matching AskCard / card/rest design-kit tokens (tightened pb-1 with footer; D3).
		expect(markup).toContain('data-testid="ask-timeout-card"');
		expect(markup).toContain(
			"gap-2 rounded-md border border-hairline bg-surface px-3 pt-3 pb-1",
		);
		// Status indicator: Clock icon (14pt, warning ink) + on-scale py-1 warning badge + summary.
		expect(markup).toContain('role="status"');
		expect(markup).toContain('data-icon="Clock"');
		expect(markup).toContain('data-size="14"');
		expect(markup).toContain('data-color="token:warning"');
		expect(markup).toContain("border-warning-border bg-warning-wash px-2 py-1");
		expect(markup).toContain("timed out");
		expect(markup).toContain(
			"Timed out after 5m — the agent goes ahead without your answer",
		);
		// Multi-question display in prominent reading weight + ordinals.
		expect(markup).toContain("text-body-read font-medium text-ink");
		expect(markup).toContain("Which target branch should I deploy?");
		expect(markup).toContain("Run smoke tests after deploy?");
		expect(markup).toContain("1/2");
		expect(markup).toContain("2/2");
		// Disclosure closed at rest; model notice hidden until tapped.
		expect(markup).toContain("Show more");
		expect(markup).not.toContain(
			"User did not respond within 5m; proceed with defaults.",
		);
		expect(markup).toContain('data-icon="ChevronRight"');
		expect(markup).toContain('data-rotate="0deg"');
		// AskIdFoot present in card footer.
		expect(markup).toContain('data-testid="ask-id-copy-a-745e"');
		expect(markup).toContain("a-745e");
		// Disclosure Pressable sits flush on start rail (no px-1, no flex-1; D3), meets TOUCH_FLOOR.
		const toggleBtn = rnMock.pressables.find(
			(p) => p.accessibilityState?.expanded !== undefined,
		);
		expect(toggleBtn?.accessibilityRole).toBe("button");
		expect(toggleBtn?.accessibilityLabel).toBe(
			"Show more, Which target branch should I deploy?",
		);
		expect(toggleBtn?.accessibilityState).toEqual({ expanded: false });
		expect(toggleBtn?.style?.minHeight).toBeGreaterThanOrEqual(44);
		expect(toggleBtn?.className).toContain("web:focus-visible:outline");
		expect(toggleBtn?.className).not.toContain("px-1");
		expect(toggleBtn?.className).not.toContain("flex-1");
	});

	it("gracefully omits questions and disclosure when older core omits them, falling back to askStateLine", () => {
		const entry = baseEntry({
			kind: "ask_timeout",
			text: "",
			details: {
				status: "timed_out",
			},
		});

		const markup = renderToStaticMarkup(
			<AskResponseRow entry={entry} testID="ask-timeout-card" />,
		);

		expect(markup).toContain(
			"gap-2 rounded-md border border-hairline bg-surface p-3",
		);
		expect(markup).toContain('data-icon="Clock"');
		expect(markup).toContain("timed out");
		// Falls back cleanly to askStateLine when entry.text is empty.
		expect(markup).toContain(
			"Timed out — the agent goes ahead without your answer",
		);
		// No empty question block, no disclosure button, no AskIdFoot.
		expect(markup).not.toContain("text-body-read font-medium text-ink");
		expect(markup).not.toContain("Show more");
		expect(markup).not.toContain('data-icon="ChevronRight"');
		expect(rnMock.pressables).toHaveLength(0);
	});

	it("handles plain string question arrays and ignores malformed entries without rendering [object Object] (MAJOR-4)", () => {
		expect(
			extractTimeoutQuestions([
				"Deploy now?",
				{ id: "q2", question: "Notify channel?" },
				{ id: "bad", question: { nested: true } },
				null,
				42,
				"   ",
			]),
		).toEqual(["Deploy now?", "Notify channel?"]);

		const entry = baseEntry({
			kind: "ask_timeout",
			text: "Timed out after 2m",
			details: {
				status: "timed_out",
				questions: [
					"Deploy now?",
					{ id: "bad", question: { broken: 1 } },
				] as unknown as TranscriptEntry["details"]["questions"],
			},
		});

		const markup = renderToStaticMarkup(
			<AskResponseRow entry={entry} testID="ask-timeout-card" />,
		);
		expect(markup).toContain("Deploy now?");
		expect(markup).not.toContain("[object Object]");
	});

	it("trims whitespace askId and suppresses duplicate disclosure when told equals timeoutSummary (MINOR-2)", () => {
		const entry = baseEntry({
			kind: "ask_timeout",
			text: "Timed out after 5m — the agent goes ahead without your answer",
			details: {
				ask_id: "   ",
				status: "timed_out",
				text: "  Timed out after 5m — the agent goes ahead without your answer  ",
			},
		});

		const markup = renderToStaticMarkup(
			<AskResponseRow entry={entry} testID="ask-timeout-card" />,
		);
		expect(markup).not.toContain("Show more");
		expect(markup).not.toContain("ask-id-copy-");
		expect(rnMock.pressables).toHaveLength(0);
	});

	it("expands on tap to reveal the timeout notice cleanly without an unlocalized English micro-heading (D6)", async () => {
		const dom: DomShim = installDomShim();
		const root = createRoot(dom.container as Element);
		type DomNode = {
			nodeType?: number;
			nodeValue?: string | null;
			textContent?: string | null;
			childNodes?: DomNode[];
		};
		const textOf = (node: DomNode): string =>
			node.nodeType === 3
				? (node.nodeValue ?? "")
				: (node.childNodes?.length ?? 0) === 0
					? (node.textContent ?? "")
					: (node.childNodes ?? []).map(textOf).join("");
		const entry = baseEntry({
			kind: "ask_timeout",
			text: "Timed out after 10m",
			details: {
				ask_id: "a-99aa",
				status: "timed_out",
				questions: [
					{
						id: "q1",
						question: "Proceed with cleanup?",
						multi: false,
						secret: false,
						persist: false,
						options: [],
					},
				],
				text: "Deadline passed — continue without user confirmation.",
			},
		});

		try {
			await act(async () =>
				root.render(<AskResponseRow entry={entry} testID="ask-timeout-card" />),
			);
			expect(textOf(dom.container as DomNode)).toContain(
				"Proceed with cleanup?",
			);
			expect(textOf(dom.container as DomNode)).not.toContain(
				"Deadline passed — continue without user confirmation.",
			);
			expect(rnMock.chevronTransforms.at(-1)).toBe("0deg");

			const toggleBtn = rnMock.pressables.find(
				(p) => p.accessibilityState?.expanded !== undefined,
			);
			await act(async () => toggleBtn?.onPress?.());

			const expandedText = textOf(dom.container as DomNode);
			expect(expandedText).toContain("Show less");
			expect(expandedText).toContain(
				"Deadline passed — continue without user confirmation.",
			);
			expect(expandedText).not.toContain("what the agent was told");
			expect(rnMock.chevronTransforms.at(-1)).toBe("90deg");
			const updatedBtn = [...rnMock.pressables]
				.reverse()
				.find((p) => p.accessibilityState?.expanded !== undefined);
			expect(updatedBtn?.accessibilityState).toEqual({ expanded: true });
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("handles Urdu RTL Nastaliq badge headroom (D1), co-aligned questions/ordinals (D2), clean Urgent without middot (D5), and natural-dir wire summary (MINOR-1)", () => {
		setLocaleSource(() => "ur");
		const entry = baseEntry({
			kind: "ask_timeout",
			text: "Timed out after 5m — the agent goes ahead (ask a-1234)",
			details: {
				ask_id: "a-1234",
				status: "timed_out",
				urgent: true,
				questions: [
					{
						id: "q1",
						question: "Which branch should I deploy?",
						multi: false,
						secret: false,
						persist: false,
						options: [],
					},
					{
						id: "q2",
						question: "کیا ٹیسٹ چلائیں؟",
						multi: false,
						secret: false,
						persist: false,
						options: [],
					},
				],
				text: "Proceed without answer.",
			},
		});

		const markup = renderToStaticMarkup(
			<DirectionProvider direction="rtl" locale="ur">
				<AskResponseRow entry={entry} testID="ask-timeout-card" />
			</DirectionProvider>,
		);

		// D1: RTL badge gets generous on-scale `py-2` headroom for Nastaliq glyphs.
		expect(markup).toContain("border-warning-border bg-warning-wash px-2 py-2");
		expect(markup).toContain("وقت ختم");
		// D5: Urgent label strips leading middot beside the bordered pill.
		expect(markup).toContain(">فوری<");
		expect(markup).not.toContain("· فوری");
		// D2: Both ordinals and questions (English-in-Urdu and Urdu-in-Urdu) carry dir="rtl"
		// with FSI/PDI isolation so Latin `?` stays natural while text stays adjacent to `1/2`.
		expect(markup).toContain('dir="rtl">1/2<');
		expect(markup).toContain(
			'dir="rtl">\u2068Which branch should I deploy?\u2069<',
		);
		expect(markup).toContain('dir="rtl">2/2<');
		expect(markup).toContain('dir="rtl">\u2068کیا ٹیسٹ چلائیں؟\u2069<');
		// MINOR-1: English wire summary omits dir="rtl" so `(ask a-1234)` is not bidi-mangled.
		expect(markup).toContain(
			'<span data-class="text-start text-trace text-ink-muted">Timed out after 5m — the agent goes ahead (ask a-1234)</span>',
		);
		expect(markup).toContain("مزید دکھائیں");
		expect(markup).toContain('data-rotate="180deg"');
		expect(markup).toContain("text-trace text-ink-muted py-2");
	});

	it("strips leading middot from English Urgent label beside the bordered badge (D5)", () => {
		const entry = baseEntry({
			kind: "ask_timeout",
			text: "Timed out after 1m",
			details: { status: "timed_out", urgent: true },
		});
		const markup = renderToStaticMarkup(
			<AskResponseRow entry={entry} testID="ask-timeout-card" />,
		);
		expect(markup).toContain(">Urgent<");
		expect(markup).not.toContain("· Urgent");
	});

	it("keeps ask_response on the quiet trace-rail treatment", () => {
		const entry = baseEntry({
			kind: "ask_response",
			details: {
				ask_id: "a-55cc",
				status: "answered",
				questions: [
					{
						id: "q1",
						question: "Ship now?",
						multi: false,
						secret: false,
						persist: false,
						options: [],
					},
				],
				answers: { q1: ["Yes"] },
			},
		});

		const markup = renderToStaticMarkup(
			<AskResponseRow entry={entry} testID="ask-response-card" />,
		);

		expect(markup).not.toContain("border-hairline bg-surface");
		expect(markup).not.toContain('data-icon="Clock"');
		expect(markup).toContain("✓");
		expect(markup).toContain("Answered — the agent was told · Ship now?");
		expect(markup).toContain("a-55cc");
	});
});
