import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { type DomShim, installDomShim } from "@/testing/dom-shim";

const rnMock = vi.hoisted(() => ({
	isRTL: false,
	pressables: [] as Array<{
		onPress?: () => void;
		accessibilityRole?: string;
		accessibilityLabel?: string;
		accessibilityState?: { expanded?: boolean };
		style?: { minHeight?: number };
		className?: string;
	}>,
	chevronTransforms: [] as string[],
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	type HostProps = {
		children?: React.ReactNode;
		className?: string;
		testID?: string;
		dir?: string;
		style?: {
			minHeight?: number;
			transform?: Array<{ rotate?: string }>;
			writingDirection?: string;
		};
		accessibilityRole?: string;
		accessibilityLabel?: string;
		accessibilityState?: { expanded?: boolean };
		"aria-expanded"?: boolean;
		onPress?: () => void;
	};
	return {
		Platform: { OS: "web" },
		Animated: undefined,
		Easing: undefined,
		I18nManager: {
			get isRTL() {
				return rnMock.isRTL;
			},
		},
		View: ({ children, className, testID, style }: HostProps) => {
			const rotate = style?.transform?.[0]?.rotate;
			if (rotate) rnMock.chevronTransforms.push(rotate);
			return React.createElement(
				"div",
				{
					"data-class": className,
					"data-testid": testID,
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

const { DirectionProvider } = await import("@/ui/direction");
const { CalmReceiptDisclosure } = await import("./calm-receipt-disclosure");
const { QuietGroupBar } = await import("./quiet-group-bar");

beforeEach(() => {
	rnMock.isRTL = false;
	rnMock.pressables.length = 0;
	rnMock.chevronTransforms.length = 0;
});

describe("CalmReceiptDisclosure", () => {
	it("renders dimmed glyph-free sans line with inline 14pt ChevronRight and TOUCH_FLOOR", () => {
		const markup = renderToStaticMarkup(
			<CalmReceiptDisclosure label="Message from reviewer">
				<p>Hidden body prose</p>
			</CalmReceiptDisclosure>,
		);
		expect(markup).toContain("Message from reviewer");
		expect(markup).not.toContain("Hidden body prose");
		expect(markup).not.toContain("↔");
		expect(markup).not.toContain("↳");
		expect(markup).not.toContain("▸");
		expect(markup).toContain("text-body-sm text-ink-dim");
		expect(markup).toContain('data-icon="ChevronRight"');
		expect(markup).toContain('data-size="14"');
		expect(markup).toContain('data-rotate="0deg"');
		expect(markup).toContain("web:focus-visible:outline");
		expect(rnMock.pressables[0]?.accessibilityRole).toBe("button");
		expect(rnMock.pressables[0]?.accessibilityLabel).toBe(
			"Message from reviewer",
		);
		expect(rnMock.pressables[0]?.accessibilityState).toEqual({
			expanded: false,
		});
		expect(rnMock.pressables[0]?.style?.minHeight).toBeGreaterThanOrEqual(44);
	});

	it("expands on tap to reveal prose body and rotates ChevronRight to 90deg", async () => {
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
		try {
			await act(async () =>
				root.render(
					<CalmReceiptDisclosure label="Message from coder">
						<span>Expanded body details</span>
					</CalmReceiptDisclosure>,
				),
			);
			expect(rnMock.chevronTransforms.at(-1)).toBe("0deg");
			expect(textOf(dom.container as DomNode)).not.toContain(
				"Expanded body details",
			);

			await act(async () => rnMock.pressables.at(-1)?.onPress?.());
			expect(rnMock.chevronTransforms.at(-1)).toBe("90deg");
			expect(rnMock.pressables.at(-1)?.accessibilityState).toEqual({
				expanded: true,
			});
			expect(textOf(dom.container as DomNode)).toContain(
				"Expanded body details",
			);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("sets dir=rtl and mirrors closed ChevronRight to 180deg in RTL (DirectionProvider and I18nManager)", () => {
		const rtlMarkup = renderToStaticMarkup(
			<DirectionProvider direction="rtl" locale="ur">
				<CalmReceiptDisclosure label="Message from Ada">
					<span>body</span>
				</CalmReceiptDisclosure>
			</DirectionProvider>,
		);
		expect(rtlMarkup).toContain('dir="rtl"');
		expect(rtlMarkup).toContain('data-rotate="180deg"');

		// I18nManager.isRTL fallback mirrors chevron even outside DirectionProvider.
		rnMock.isRTL = true;
		const i18nRtlMarkup = renderToStaticMarkup(
			<CalmReceiptDisclosure label="Message from Ada">
				<span>body</span>
			</CalmReceiptDisclosure>,
		);
		expect(i18nRtlMarkup).toContain('data-rotate="180deg"');
	});
});

describe("QuietGroupBar calm alignment", () => {
	const group = {
		key: "qg:p1",
		count: 3,
		senders: [{ label: "reviewer", count: 3 }],
		actions: 2,
		failed: 0,
		open: false,
		rowIds: ["p1", "t1", "t2", "p2", "p3"],
	};

	it("renders glyph-free dimmed sans bar with inline 14pt ChevronRight and keeps group phrases/a11y", () => {
		const closed = renderToStaticMarkup(
			<QuietGroupBar
				groupKey="qg:p1"
				group={group}
				open={false}
				onToggle={() => {}}
			/>,
		);
		expect(closed).toContain("Peer messages");
		expect(closed).toContain("3");
		expect(closed).toContain("2\u00A0actions");
		expect(closed).toContain('data-icon="ChevronRight"');
		expect(closed).toContain('data-size="14"');
		expect(closed).toContain('data-rotate="0deg"');
		expect(closed).not.toContain("↔");
		expect(closed).not.toContain("▸");
		expect(closed).not.toContain("▾");
		expect(closed).toContain("web:focus-visible:outline");
		expect(rnMock.pressables[0]?.accessibilityLabel).toBe(
			"Peer messages: 3, 2 actions, from reviewer",
		);
		expect(rnMock.pressables[0]?.accessibilityState).toEqual({
			expanded: false,
		});

		const opened = renderToStaticMarkup(
			<QuietGroupBar groupKey="qg:p1" group={group} open onToggle={() => {}} />,
		);
		expect(opened).toContain('data-rotate="90deg"');

		const rtlClosed = renderToStaticMarkup(
			<DirectionProvider direction="rtl" locale="ur">
				<QuietGroupBar
					groupKey="qg:p1"
					group={group}
					open={false}
					onToggle={() => {}}
				/>
			</DirectionProvider>,
		);
		expect(rtlClosed).toContain('dir="rtl"');
		expect(rtlClosed).toContain('data-rotate="180deg"');
	});
});
