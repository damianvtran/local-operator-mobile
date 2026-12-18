import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArrivalCue } from "@/features/session/ask-foreground";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/**
 * The arrival banner's two reader-facing decisions: what the first line says
 * (a question raised where the reader already is needs no conversation name) and
 * how the card is laid out at large text (stacked, nothing truncated to a stub).
 * Units run in Node, so `react-native` is a pass-through that records what is
 * drawn; real geometry is the rendered frames' (`docs/evidence/ask-arrival`).
 */
const probe = vi.hoisted(() => ({
	scale: 1,
	/** `Text` draws in order: its words and the `numberOfLines` it asked for. */
	texts: [] as Array<{ text: string; lines: number | undefined }>,
	pressables: [] as Array<{
		testID?: string;
		style?: { minHeight?: number; minWidth?: number };
		className?: string;
		onPress?: () => void;
	}>,
	/** Each `accessible` element: what a screen reader reads and can do. */
	accessibles: [] as Array<{
		label?: string;
		actions?: Array<{ name: string; label: string }>;
		onAction?: (event: { nativeEvent: { actionName: string } }) => void;
	}>,
	/** Every prop name any primitive received: focus would show up here. */
	props: new Set<string>(),
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	const note = (props: Record<string, unknown>) => {
		for (const key of Object.keys(props)) probe.props.add(key);
	};
	return {
		Animated: {
			Value: class {},
			View: (props: Record<string, unknown>) => {
				note(props);
				return React.createElement(
					"div",
					null,
					(props.children as React.ReactNode) ?? null,
				);
			},
			timing: () => ({ start() {} }),
		},
		PanResponder: { create: () => ({ panHandlers: {} }) },
		View: (props: Record<string, unknown>) => {
			note(props);
			if (props.accessible === true) {
				probe.accessibles.push({
					label: props.accessibilityLabel as string | undefined,
					actions: props.accessibilityActions as never,
					onAction: props.onAccessibilityAction as never,
				});
			}
			return React.createElement(
				"div",
				null,
				(props.children as React.ReactNode) ?? null,
			);
		},
		Text: (props: { children?: React.ReactNode; numberOfLines?: number }) => {
			note(props);
			probe.texts.push({
				text: String(props.children ?? ""),
				lines: props.numberOfLines,
			});
			return React.createElement("span", null, props.children ?? null);
		},
		Pressable: (props: {
			children?: React.ReactNode;
			testID?: string;
			style?: { minHeight?: number; minWidth?: number };
			className?: string;
			onPress?: () => void;
		}) => {
			note(props);
			probe.pressables.push(props);
			return React.createElement("button", null, props.children ?? null);
		},
	};
});
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
vi.mock("@/ui/appearance", () => ({ useReducedMotion: () => true }));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: probe.scale }),
}));

const { AskArrivalBanner, bannerLabel, bannerLayout, bannerTitle } =
	await import("@/features/session/components/ask-arrival-banner");
const { SURFACE } = await import("@/ui/a11y");

const cue = (over: Partial<ArrivalCue> = {}): ArrivalCue => ({
	titleKey: "one",
	count: 1,
	askIds: ["a-3f07"],
	sessionIds: ["s1"],
	sessionName: "Refactor the relay client",
	question: "Which branch should I deploy the relay client fix from?",
	urgent: false,
	sameConversation: false,
	haptic: "light",
	announce: "polite",
	autoHideMs: 6000,
	merged: false,
	...over,
});

describe("bannerTitle", () => {
	it("names the conversation when the question is raised elsewhere", () => {
		expect(bannerTitle(cue())).toBe(
			"New question from Refactor the relay client",
		);
	});

	it("drops the name for a question raised in the conversation on screen", () => {
		expect(bannerTitle(cue({ sameConversation: true }))).toBe("New question");
	});

	it("keeps the name for a merged same-conversation cue (no unnamed many_same key exists)", () => {
		expect(
			bannerTitle(
				cue({ titleKey: "many_same", count: 2, sameConversation: true }),
			),
		).toBe("2 new questions from Refactor the relay client");
	});
});

describe("bannerLayout", () => {
	it("is one row at default and moderately large text", () => {
		for (const scale of [1, 1.2, 1.4]) {
			expect(bannerLayout(scale)).toEqual({
				stacked: false,
				titleLines: 2,
				questionLines: 1,
			});
		}
	});

	it("stacks past the ask bar's large-text threshold, with the title untruncated", () => {
		for (const scale of [1.5, 2]) {
			expect(bannerLayout(scale)).toEqual({
				stacked: true,
				titleLines: undefined,
				questionLines: 2,
			});
		}
	});
});

let shim: DomShim;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	shim = installDomShim();
	root = createRoot(shim.container as Element);
	probe.scale = 1;
	probe.texts = [];
	probe.pressables = [];
	probe.accessibles = [];
	probe.props = new Set();
});
afterEach(() => {
	act(() => root.unmount());
	shim.dispose();
});

const draw = (
	over: Partial<ArrivalCue> = {},
	handlers: { onAnswer?: () => void; onClose?: () => void } = {},
) =>
	act(() =>
		root.render(
			createElement(AskArrivalBanner, {
				cue: cue(over),
				top: 0,
				onAnswer: handlers.onAnswer ?? (() => {}),
				onClose: handlers.onClose ?? (() => {}),
			}),
		),
	);

describe("AskArrivalBanner rendered", () => {
	it("at 200 % puts Answer after the question, wraps title and question, keeps Urgent", () => {
		probe.scale = 2;
		draw({ urgent: true });
		const order = probe.texts.map((entry) => entry.text);
		expect(order).toEqual([
			"New question from Refactor the relay client",
			"Urgent",
			"Which branch should I deploy the relay client fix from?",
			"Answer",
			"✕",
		]);
		expect(probe.texts[0]?.lines).toBeUndefined();
		expect(probe.texts[2]?.lines).toBe(2);
		const answer = probe.pressables.find(
			(entry) => entry.testID === SURFACE.askArrivalAnswer,
		);
		expect(answer?.style?.minHeight).toBe(44);
		expect(answer?.className).toContain("self-stretch");
	});

	it("at default size keeps the one-row card: a two-line title, a one-line question", () => {
		draw();
		expect(probe.texts[0]?.lines).toBe(2);
		expect(probe.texts[1]?.lines).toBe(1);
		const answer = probe.pressables.find(
			(entry) => entry.testID === SURFACE.askArrivalAnswer,
		);
		expect(answer?.className).not.toContain("self-stretch");
		expect(answer?.style?.minHeight).toBe(44);
	});

	it("never takes keyboard focus, at either layout", () => {
		for (const scale of [1, 2]) {
			probe.scale = scale;
			probe.props = new Set();
			draw();
			expect(probe.props.has("autoFocus")).toBe(false);
			expect(probe.props.has("onFocus")).toBe(false);
			expect(probe.props.has("showSoftInputOnFocus")).toBe(false);
		}
	});

	it("has a visible 44 pt Close button, at default and large text, wired to onClose", () => {
		for (const scale of [1, 2]) {
			probe.scale = scale;
			probe.pressables = [];
			let closed = 0;
			draw({}, { onClose: () => (closed += 1) });
			const close = probe.pressables.find(
				(entry) => entry.testID === SURFACE.askArrivalClose,
			);
			expect(close?.style?.minHeight).toBe(44);
			expect(close?.style?.minWidth).toBe(44);
			close?.onPress?.();
			expect(closed).toBe(1);
		}
	});

	it("reads as one element, Urgent first, with a working dismiss action; Answer stays its own button", () => {
		let closed = 0;
		draw({ urgent: true }, { onClose: () => (closed += 1) });
		expect(probe.accessibles).toHaveLength(1);
		const words = probe.accessibles[0];
		expect(words?.label).toBe(
			"Urgent. New question from Refactor the relay client. Which branch should I deploy the relay client fix from?",
		);
		expect(words?.actions?.map((action) => action.name)).toEqual(["dismiss"]);
		words?.onAction?.({ nativeEvent: { actionName: "dismiss" } });
		expect(closed).toBe(1);
		words?.onAction?.({ nativeEvent: { actionName: "activate" } });
		expect(closed).toBe(1);
		expect(
			probe.pressables.some(
				(entry) => entry.testID === SURFACE.askArrivalAnswer,
			),
		).toBe(true);
	});
});

describe("bannerLabel", () => {
	it("leaves Urgent out for an ordinary question", () => {
		expect(bannerLabel(cue())).toBe(
			"New question from Refactor the relay client. Which branch should I deploy the relay client fix from?",
		);
	});
});
