import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/*
 * Issue #427: `Segmented` measures its labels and the track, and its options
 * flip from label-sized to equal shares once every label fits one. Node has
 * no layout engine, so react-native is a recorder and the test fires the
 * `onLayout` events a device would.
 */
type LayoutEvent = { nativeEvent: { layout: { width: number } } };
const host = vi.hoisted(() => ({
	trackLayouts: [] as Array<(event: LayoutEvent) => void>,
	labelLayouts: new Map<string, (event: LayoutEvent) => void>(),
	labelClasses: new Map<string, string>(),
	labelProps: new Map<string, Record<string, unknown>>(),
	optionClasses: new Map<string, string>(),
	presses: new Map<string, () => void>(),
}));
vi.mock("react-native", () => ({
	View: (props: {
		children?: import("react").ReactNode;
		onLayout?: (event: LayoutEvent) => void;
	}) => {
		if (props.onLayout) host.trackLayouts.push(props.onLayout);
		return props.children ?? null;
	},
	Text: (props: {
		children?: import("react").ReactNode;
		onLayout?: (event: LayoutEvent) => void;
		className?: string;
	}) => {
		if (props.onLayout) {
			host.labelLayouts.set(String(props.children), props.onLayout);
			host.labelClasses.set(String(props.children), props.className ?? "");
			host.labelProps.set(String(props.children), props);
		}
		return props.children ?? null;
	},
	Pressable: (props: {
		children?: (state: { pressed: boolean }) => import("react").ReactNode;
		testID: string;
		className?: string;
		onPress: () => void;
	}) => {
		host.optionClasses.set(props.testID, props.className ?? "");
		host.presses.set(props.testID, props.onPress);
		return props.children?.({ pressed: false }) ?? null;
	},
}));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));

const { Segmented } = await import("./segmented");
const { SEGMENTED_FIT, segmentedOptionClasses } = await import("@/ui/variants");

const EQUAL = segmentedOptionClasses("equal");
const PROPORTIONAL = segmentedOptionClasses("proportional");
const OPTIONS = [
	{ value: "system", label: "System", testID: "theme-system" },
	{ value: "light", label: "Light", testID: "theme-light" },
	{ value: "dark", label: "Dark", testID: "theme-dark" },
] as const;
/* Label widths in the selected weight, as a 402 pt iPhone measures them
 *  (issue #427's screenshot: 132 / 116 / 116 pt segments in a 364 pt track). */
const LABELS = { System: 54, Light: 36, Dark: 33 } as const;

const layout = (width: number): LayoutEvent => ({
	nativeEvent: { layout: { width } },
});

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let chosen: string[];

const mount = async (value: (typeof OPTIONS)[number]["value"] = "system") =>
	act(async () =>
		root.render(
			createElement(Segmented, {
				label: "Theme",
				options: OPTIONS,
				value,
				onChange: (next: string) => {
					chosen.push(next);
				},
				testID: "theme",
			}),
		),
	);

/** Lays the labels out at `scale` × their 100 % widths, then the track at
 *  `inner` plus the track's border and padding. */
const measure = async (inner: number, scale = 1) =>
	act(async () => {
		for (const [label, width] of Object.entries(LABELS))
			host.labelLayouts.get(label)?.(layout(width * scale));
		host.trackLayouts.at(-1)?.(layout(inner + 2 * SEGMENTED_FIT.inset));
	});

const classes = () =>
	OPTIONS.map(({ testID }) => host.optionClasses.get(testID));

beforeEach(() => {
	host.trackLayouts = [];
	host.labelLayouts.clear();
	host.labelClasses.clear();
	host.labelProps.clear();
	host.optionClasses.clear();
	host.presses.clear();
	chosen = [];
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("Segmented fit (issue #427)", () => {
	it("is label-sized until measured, then equal thirds when every label fits", async () => {
		await mount();
		expect(classes()).toEqual([PROPORTIONAL, PROPORTIONAL, PROPORTIONAL]);
		await measure(364);
		expect(classes()).toEqual([EQUAL, EQUAL, EQUAL]);
	});

	it("keeps label-sized options when the widest label does not fit a third", async () => {
		await mount();
		// At 200 %: "System" needs 108 + 24 + 1 = 133 pt, × 3 = 399 > 364.
		await measure(364, 2);
		expect(classes()).toEqual([PROPORTIONAL, PROPORTIONAL, PROPORTIONAL]);
		// And back to equal when the type returns to 100 %.
		await measure(364);
		expect(classes()).toEqual([EQUAL, EQUAL, EQUAL]);
	});

	it("measures every label in the selected weight, invisibly and out of the reading order", async () => {
		await mount("light");
		for (const label of Object.keys(LABELS)) {
			const names = host.labelClasses.get(label)?.split(" ") ?? [];
			// Selecting another option must not change the answer.
			expect(names).toContain("font-semibold");
			expect(names).toContain("opacity-0");
			expect(host.labelProps.get(label)?.selectable).toBe(false);
		}
	});

	it("still selects through the options after the layout flips", async () => {
		await mount();
		await measure(364);
		await act(async () => host.presses.get("theme-dark")?.());
		expect(chosen).toEqual(["dark"]);
	});
});
