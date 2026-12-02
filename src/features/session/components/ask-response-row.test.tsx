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
	it("renders ask_timeout as a bordered surface card with Clock badge, questions, disclosure, and AskIdFoot", () => {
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

		// Bordered card matching AskCard / card/rest design-kit tokens.
		expect(markup).toContain('data-testid="ask-timeout-card"');
		expect(markup).toContain(
			"rounded-md border border-hairline bg-surface p-3",
		);
		// Status indicator: Clock icon (14pt, warning ink) + warning badge + summary.
		expect(markup).toContain('role="status"');
		expect(markup).toContain('data-icon="Clock"');
		expect(markup).toContain('data-size="14"');
		expect(markup).toContain('data-color="token:warning"');
		expect(markup).toContain("border-warning-border bg-warning-wash");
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
		expect(markup).not.toContain("what the agent was told");
		expect(markup).not.toContain(
			"User did not respond within 5m; proceed with defaults.",
		);
		expect(markup).toContain('data-icon="ChevronRight"');
		expect(markup).toContain('data-rotate="0deg"');
		// AskIdFoot present in card footer.
		expect(markup).toContain('data-testid="ask-id-copy-a-745e"');
		expect(markup).toContain("a-745e");
		// Disclosure Pressable meets TOUCH_FLOOR and carries web focus-visible ring.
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
			"rounded-md border border-hairline bg-surface p-3",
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
		expect(markup).not.toContain("what the agent was told");
		expect(markup).not.toContain('data-icon="ChevronRight"');
		expect(rnMock.pressables).toHaveLength(0);
	});

	it("expands on tap to reveal what the agent was told in a sunken well", async () => {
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

			expect(textOf(dom.container as DomNode)).toContain("Show less");
			expect(textOf(dom.container as DomNode)).toContain(
				"what the agent was told",
			);
			expect(textOf(dom.container as DomNode)).toContain(
				"Deadline passed — continue without user confirmation.",
			);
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

	it("renders localized timed-out badge and RTL composedDir + Nastaliq headroom in Urdu", () => {
		setLocaleSource(() => "ur");
		const entry = baseEntry({
			kind: "ask_timeout",
			text: "Timed out after 5m",
			details: {
				ask_id: "a-1234",
				status: "timed_out",
				urgent: true,
				text: "Proceed without answer.",
			},
		});

		const markup = renderToStaticMarkup(
			<DirectionProvider direction="rtl" locale="ur">
				<AskResponseRow entry={entry} testID="ask-timeout-card" />
			</DirectionProvider>,
		);

		expect(markup).toContain("وقت ختم");
		expect(markup).toContain("مزید دکھائیں");
		expect(markup).toContain('dir="rtl"');
		expect(markup).toContain('data-rotate="180deg"');
		expect(markup).toContain("text-trace text-ink-muted py-2");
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
