import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { type DomShim, installDomShim } from "@/testing/dom-shim";

const rnMock = vi.hoisted(() => ({
	// Simulates a host OS with RTL locale (`I18nManager.isRTL = true`) so the
	// R-MAJOR-1 regression test proves `DisclosureChevron` ignores host state
	// and follows `DirectionContext` (`useIsRTL`) exclusively.
	hostOsIsRTL: false,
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
			pointerEvents?: string;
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
				return rnMock.hostOsIsRTL;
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
					"data-pe": style?.pointerEvents,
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

const calmDisclosureSource = readFileSync(
	new URL("./calm-receipt-disclosure.tsx", import.meta.url),
	"utf8",
);
const COMMENTS_RE = /\/\*[\s\S]*?\*\/|\/\/.*$/gm;
const I18N_MANAGER_RE = /\bI18nManager\b/;
const JSX_POINTER_EVENTS_PROP_RE = /pointerEvents\s*=\s*["']none["']/;

beforeEach(() => {
	rnMock.hostOsIsRTL = false;
	rnMock.pressables.length = 0;
	rnMock.chevronTransforms.length = 0;
});

describe("CalmReceiptDisclosure", () => {
	it("renders settled TurnBar-aligned glyph-free sans line with inline 14pt ChevronRight and TOUCH_FLOOR", () => {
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
		// D1 + R-NIT-1: matches settled `<TurnBar>` (`text-trace text-ink-muted`).
		expect(markup).toContain("text-trace text-ink-muted");
		expect(markup).not.toContain("text-body-sm text-ink-dim");
		expect(markup).toContain('data-icon="ChevronRight"');
		expect(markup).toContain('data-size="14"');
		expect(markup).toContain('data-rotate="0deg"');
		expect(markup).toContain('data-pe="none"');
		expect(markup).toContain("web:focus-visible:outline");
		expect(rnMock.pressables[0]?.accessibilityRole).toBe("button");
		expect(rnMock.pressables[0]?.accessibilityLabel).toBe(
			"Message from reviewer",
		);
		expect(rnMock.pressables[0]?.accessibilityState).toEqual({
			expanded: false,
		});
		expect(rnMock.pressables[0]?.style?.minHeight).toBeGreaterThanOrEqual(44);
		// LTR keeps `py-2` on Pressable and omits extra vertical padding on Text.
		expect(rnMock.pressables[0]?.className).toContain("py-2");
		expect(markup).not.toContain("text-trace text-ink-muted py-2");
	});

	it("indents expanded body behind the shared 1pt containment hairline (D2)", () => {
		const openMarkup = renderToStaticMarkup(
			<CalmReceiptDisclosure label="Message from reviewer" open>
				<p>Expanded prose</p>
			</CalmReceiptDisclosure>,
		);
		expect(openMarkup).toContain("Expanded prose");
		expect(openMarkup).toContain("ps-10 pe-4 pt-1 pb-2");
		expect(openMarkup).toContain("bg-hairline");
		expect(openMarkup).toContain("start-5");
		expect(openMarkup).toContain('data-rotate="90deg"');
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

	it("follows DirectionContext exclusively (R-MAJOR-1) and adds RTL Nastaliq clip headroom (D3)", () => {
		const rtlMarkup = renderToStaticMarkup(
			<DirectionProvider direction="rtl" locale="ur">
				<CalmReceiptDisclosure label="Message from Ada">
					<span>body</span>
				</CalmReceiptDisclosure>
			</DirectionProvider>,
		);
		expect(rtlMarkup).toContain('dir="rtl"');
		expect(rtlMarkup).toContain('data-rotate="180deg"');
		// D3: Pressable drops to `py-1` so Text can carry `py-2` clip headroom
		// inside the same `TOUCH_FLOOR` button height.
		expect(rnMock.pressables.at(-1)?.className).toContain("py-1");
		expect(rtlMarkup).toContain("text-trace text-ink-muted py-2");

		// R-MAJOR-1: An LTR session under an RTL host OS (`I18nManager.isRTL = true`)
		// MUST NOT flip the English chevron backwards.
		rnMock.hostOsIsRTL = true;
		const ltrUnderRtlHost = renderToStaticMarkup(
			<DirectionProvider direction="ltr" locale="en">
				<CalmReceiptDisclosure label="Message from Ada">
					<span>body</span>
				</CalmReceiptDisclosure>
			</DirectionProvider>,
		);
		expect(ltrUnderRtlHost).toContain('data-rotate="0deg"');
		expect(ltrUnderRtlHost).not.toContain('data-rotate="180deg"');

		// Source invariants: no `I18nManager` code usage (R-MAJOR-1) and
		// `pointerEvents` sits inside `style` rather than as a deprecated RN-web
		// JSX prop (R-NIT-2).
		const calmDisclosureCode = calmDisclosureSource.replace(COMMENTS_RE, "");
		expect(calmDisclosureCode).not.toMatch(I18N_MANAGER_RE);
		expect(calmDisclosureCode).not.toMatch(JSX_POINTER_EVENTS_PROP_RE);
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

	it("renders TurnBar-aligned glyph-free bar with inline 14pt ChevronRight, RTL headroom, and a11y", () => {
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
		// D1: primary label matches TurnBar (`text-trace text-ink-muted`), secondary
		// count clauses stay `text-meta text-ink-dim tabular-nums`.
		expect(closed).toContain("text-trace text-ink-muted");
		expect(closed).toContain("text-meta text-ink-dim tabular-nums");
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
		expect(rnMock.pressables[0]?.className).toContain("py-2");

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
		// D3: RTL Nastaliq clip headroom matches CalmReceiptDisclosure.
		expect(rnMock.pressables.at(-1)?.className).toContain("py-1");
		expect(rtlClosed).toContain("text-trace text-ink-muted py-2");
	});
});
