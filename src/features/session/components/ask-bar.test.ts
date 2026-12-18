import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingAsk } from "@/contracts";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/**
 * The ask bar above the composer (operator feedback, TestFlight build 753:
 * "make it so that timed out questions don't show up as a bar like this, and
 * maybe improve the position/placement, it looks ugly").
 *
 * Units run in Node, so `react-native` is a pass-through that records the
 * Pressable's props (its name, test id and press) and the class names drawn.
 * Geometry is a rendered-frame question, not a unit one.
 */

const probe = vi.hoisted(() => ({
	pressables: [] as Array<{
		testID?: string;
		accessibilityLabel?: string;
		accessibilityHint?: string;
		onPress?: () => void;
		className?: string;
		disabled?: boolean;
		accessibilityState?: unknown;
	}>,
	classes: [] as string[],
	/** The pulse's wash: every `setValue` and every timing it started. */
	washSets: [] as number[],
	washClasses: [] as string[],
	timings: [] as number[],
	reduceMotion: false,
	scale: 1,
	/** `numberOfLines` of each `Text`, in draw order, keyed by its words. */
	lines: new Map<string, number | undefined>(),
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	return {
		/* The pulse's wash: this suite never changes `pulse`, so the animation is
		 *  never started; the shapes only have to construct. */
		Animated: {
			Value: class {
				setValue(value: number) {
					probe.washSets.push(value);
				}
			},
			View: ({
				children,
				className,
			}: {
				children?: React.ReactNode;
				className?: string;
			}) => {
				if (className) probe.washClasses.push(className);
				return React.createElement("div", null, children ?? null);
			},
			timing: (_value: unknown, config: { duration: number }) => ({
				start() {
					probe.timings.push(config.duration);
				},
			}),
		},
		View: ({
			children,
			className,
		}: {
			children?: React.ReactNode;
			className?: string;
		}) => {
			if (className) probe.classes.push(className);
			return React.createElement("div", null, children ?? null);
		},
		Text: ({
			children,
			className,
			numberOfLines,
		}: {
			children?: React.ReactNode;
			className?: string;
			numberOfLines?: number;
		}) => {
			if (className) probe.classes.push(className);
			if (typeof children === "string")
				probe.lines.set(children, numberOfLines);
			return React.createElement("span", null, children ?? null);
		},
		Pressable: (props: {
			children: (state: { pressed: boolean }) => React.ReactNode;
			testID?: string;
			accessibilityLabel?: string;
			accessibilityHint?: string;
			onPress?: () => void;
			className?: string;
			disabled?: boolean;
		}) => {
			probe.pressables.push(props);
			if (props.className) probe.classes.push(props.className);
			return React.createElement(
				"button",
				null,
				props.children({ pressed: false }),
			);
		},
	};
});
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
vi.mock("@/ui/direction", () => ({
	TEXT_END_CLASS: "web:text-end native:text-right",
}));
vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => probe.reduceMotion,
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: probe.scale }),
}));

/** Any of the old card's border classes. */
const CARD_BORDER = /\bborder\b|border-accent-border|border-hairline/;

const { AskBar, PULSE_MS } = await import(
	"@/features/session/components/ask-bar"
);
const { SURFACE } = await import("@/ui/a11y");

const ask = (
	id: string,
	status: string,
	question: string,
	created = 1,
): PendingAsk =>
	({
		ask_id: id,
		status,
		created_at: created,
		questions: [{ question }],
	}) as unknown as PendingAsk;

let shim: DomShim;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	shim = installDomShim();
	root = createRoot(shim.container as Element);
	probe.pressables = [];
	probe.classes = [];
	probe.washSets = [];
	probe.washClasses = [];
	probe.timings = [];
	probe.reduceMotion = false;
	probe.scale = 1;
	probe.lines = new Map();
});
afterEach(() => {
	act(() => root.unmount());
	shim.dispose();
});

type Node = {
	nodeValue?: string | null;
	textContent?: string | null;
	childNodes: Node[];
};
/* The DOM shim writes a lone string child as `textContent`, so both are read
 *  (the same walker as `working-line.test.ts`). */
const textOf = (node: Node): string =>
	node.childNodes.length === 0
		? (node.nodeValue ?? node.textContent ?? "")
		: node.childNodes.map(textOf).join("");

const draw = (asks: PendingAsk[] | undefined, onOpen = () => {}) => {
	act(() => root.render(createElement(AskBar, { asks, onOpen })));
	return textOf(shim.container as unknown as Node);
};

describe("AskBar (build 753)", () => {
	it("paints nothing for a queue of only timed-out asks", () => {
		const text = draw([
			ask("t1", "timed_out", "May I remove the clean build?"),
			ask("t2", "timed_out", "Which branch?"),
		]);
		expect(probe.pressables).toHaveLength(0);
		expect(text).toBe("");
	});

	it("paints one row for one pending ask among timed-out ones, naming only the waiting question", () => {
		let opened = 0;
		const text = draw(
			[
				ask("t1", "timed_out", "Old lapsed question", 0),
				ask("o1", "open", "Ship it today?", 2),
			],
			() => {
				opened += 1;
			},
		);
		expect(probe.pressables).toHaveLength(1);
		const bar = probe.pressables[0];
		if (bar === undefined) throw new Error("no bar drawn");
		/* Test id, accessible name and hint are unchanged. */
		expect(bar.testID).toBe(SURFACE.askBar);
		expect(bar.accessibilityLabel).toBe("1 question waiting");
		expect(bar.accessibilityHint).toBe("Show the questions");
		/* Visible: glyph, short count, the waiting question, chevron. */
		expect(text).toBe("?1 question· Ship it today?▸");
		bar.onPress?.();
		expect(opened).toBe(1);
	});

	it("is borderless at rest: no card border or resting wash", () => {
		draw([ask("o1", "open", "Ship it today?")]);
		const drawn = probe.classes.join(" ");
		expect(drawn).not.toMatch(CARD_BORDER);
		expect(drawn).not.toContain("bg-accent-wash");
		expect(drawn).not.toContain("bg-surface");
	});

	it("paints nothing for no asks or a missing list", () => {
		draw([]);
		draw(undefined);
		expect(probe.pressables).toHaveLength(0);
	});

	it("stale: marked, but still pressable and not announced as disabled", () => {
		let opened = 0;
		act(() =>
			root.render(
				createElement(AskBar, {
					asks: [ask("o1", "open", "Ship it today?")],
					onOpen: () => {
						opened += 1;
					},
					stale: true,
				}),
			),
		);
		const text = textOf(shim.container as unknown as Node);
		expect(text).toContain("may be out of date");
		const bar = probe.pressables[0];
		if (bar === undefined) throw new Error("no bar drawn");
		expect(bar.disabled).toBeUndefined();
		expect(bar.accessibilityState).toBeUndefined();
		expect(bar.accessibilityLabel).toBe(
			"1 question waiting. may be out of date",
		);
		bar.onPress?.();
		expect(opened).toBe(1);
	});

	it("stale at 200 %: the mark is the whole sentence and wraps instead of truncating", () => {
		probe.scale = 2;
		act(() =>
			root.render(
				createElement(AskBar, {
					asks: [ask("o1", "open", "Ship it today?")],
					onOpen: () => {},
					stale: true,
				}),
			),
		);
		const text = textOf(shim.container as unknown as Node);
		expect(text).toContain("may be out of date");
		/* The preview is dropped at large text; the mark takes its row. */
		expect(text).not.toContain("Ship it today?");
		expect(probe.lines.has("may be out of date")).toBe(true);
		expect(probe.lines.get("may be out of date")).toBeUndefined();
	});

	it("pulses once per change of `pulse`, with a ring, and not at all under Reduce Motion", () => {
		const bar = (pulse: number) =>
			act(() =>
				root.render(
					createElement(AskBar, {
						asks: [ask("o1", "open", "Ship it today?")],
						onOpen: () => {},
						pulse,
					}),
				),
			);
		bar(0);
		bar(0);
		expect(probe.timings).toEqual([]);
		bar(1);
		expect(probe.washSets).toEqual([1]);
		expect(probe.timings).toEqual([PULSE_MS]);
		bar(1);
		expect(probe.timings).toEqual([PULSE_MS]);
		/* The ring: an accent border on the wash, so the pulse is seen against the
		 * canvas rather than a 1.01:1 tint. */
		expect(probe.washClasses.join(" ")).toContain("border-accent");
	});

	it("does not pulse under Reduce Motion", () => {
		probe.reduceMotion = true;
		act(() =>
			root.render(
				createElement(AskBar, {
					asks: [ask("o1", "open", "Ship it today?")],
					onOpen: () => {},
					pulse: 0,
				}),
			),
		);
		act(() =>
			root.render(
				createElement(AskBar, {
					asks: [ask("o1", "open", "Ship it today?")],
					onOpen: () => {},
					pulse: 1,
				}),
			),
		);
		expect(probe.timings).toEqual([]);
		expect(probe.washSets).toEqual([]);
	});
});
