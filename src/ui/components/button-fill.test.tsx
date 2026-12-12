import { act, Children, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { TYPE_STEPS } from "@/ui/tokens.gen";
import type { ButtonProps } from "./button";

/**
 * `Button fill` (ask-panel parity review, minor 3): the footer's Send and
 * Decline sit side by side and must read as one pair even when one label wraps.
 * Only leaf primitives are stubbed (Node has no React Native host); what is
 * asserted is the style and class the Button hands them.
 */
const seen = vi.hoisted(() => ({
	platform: { OS: "ios" },
	style: undefined as unknown,
	pillStyle: undefined as unknown,
}));
vi.mock("react-native", () => ({
	Platform: seen.platform,
	ActivityIndicator: () => null,
	Text: ({ children }: { children?: ReactNode }) => children ?? null,
	View: ({ children, style }: { children?: ReactNode; style?: unknown }) => {
		seen.pillStyle = style;
		return children ?? null;
	},
	Pressable: ({
		children,
		style,
	}: {
		children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
		style?: unknown;
	}) => {
		seen.style = style;
		return (
			(typeof children === "function"
				? children({ pressed: false })
				: children) ?? null
		);
	},
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "black" }));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));

const { Button } = await import("./button");

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
const render = (fill?: boolean) =>
	act(async () =>
		root.render(
			<Button label="Send" onPress={() => undefined} testID="b" fill={fill} />,
		),
	);

beforeEach(() => {
	seen.platform.OS = "ios";
	seen.style = undefined;
	seen.pillStyle = undefined;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("Button fill", () => {
	it("grows the pressable and the pill to the shared row's height", async () => {
		await render(true);
		expect(seen.style).toEqual({ flexGrow: 1 });
		expect(seen.pillStyle).toEqual({ flexGrow: 1 });
	});
	it("leaves every other button at its own height", async () => {
		await render();
		expect(seen.style).toBeUndefined();
		expect(seen.pillStyle).toBeUndefined();
	});
});

// The pressable's accessible name survives even if Android clips a word. Inspect
// the actual slot and its two distinct jobs: intrinsic width and drawn height.
type Box = ReactElement<{ className: string; children: ReactNode }>;
const boxes = (element: Box) =>
	Children.toArray(element.props.children) as Box[];
const pill = (over: Partial<ButtonProps> = {}): Box => {
	const button = Button({
		label: "Sign in with Radient",
		onPress: vi.fn(),
		testID: "cta",
		...over,
	});
	return button.props.children({ pressed: false });
};

describe("Android label width", () => {
	it.each([
		["sm", "text-meta", "px-2 gap-0.5"],
		["md", "text-label", "px-3 gap-1"],
		["lg", "text-label", "px-5 gap-1.5"],
	] as const)(
		"%s lends one step of each inset to the shrinkable live label",
		(size, type, geometry) => {
			seen.platform.OS = "android";
			const row = pill({ size });
			expect(row.props.className).toContain(geometry);
			const slot = boxes(row)[0] as Box;
			expect(slot.props.className).toBe("min-w-0 shrink grow");
			const [measure, live] = boxes(slot);
			expect(measure?.props).toMatchObject({
				className: `${type} text-on-accent mx-1 h-0 opacity-0`,
				"aria-hidden": true,
				pointerEvents: "none",
				selectable: false,
				children: live?.props.children,
			});
			expect(live?.props).toMatchObject({
				className: `${type} text-on-accent text-center`,
				children: "Sign in with Radient",
				numberOfLines: undefined,
				ellipsizeMode: undefined,
			});
			expect(TYPE_STEPS[type === "text-meta" ? "meta" : "label"].weight).toBe(
				size === "sm" ? 500 : 600,
			);
		},
	);

	it("keeps icons and loading next to the label, including RTL and opt-in truncation", () => {
		seen.platform.OS = "android";
		const icon = () => null;
		const props = {
			leadingIcon: icon,
			trailingIcon: icon,
			labelDir: { style: { writingDirection: "rtl" } },
		} as const;
		const [lead, slot, trail] = boxes(pill({ ...props, labelLines: 1 }));
		expect(lead?.props.className).toBe("ms-1");
		expect(trail?.props.className).toBe("me-1");
		expect(slot?.props.className).toBe("min-w-0 shrink");
		expect(boxes(slot as Box)[1]?.props).toMatchObject({
			style: props.labelDir.style,
			numberOfLines: 1,
			ellipsizeMode: "tail",
		});
		const loading = boxes(pill({ ...props, loading: true }));
		expect(loading.map((box) => box.props.className)).toEqual([
			"ms-1",
			"min-w-0 shrink",
		]);
		expect(boxes(pill({ size: "icon", leadingIcon: icon }))).toHaveLength(1);
	});

	it.each(["web", "ios"])("keeps one unwrapped Text node on %s", (os) => {
		seen.platform.OS = os;
		const row = pill();
		expect(row.props.className.split(" ")).toEqual(
			expect.arrayContaining(["px-4", "gap-2"]),
		);
		const children = boxes(row);
		expect(children).toHaveLength(1);
		expect(children[0]?.props).toMatchObject({
			className: "text-label text-on-accent",
			children: "Sign in with Radient",
		});
	});
});
