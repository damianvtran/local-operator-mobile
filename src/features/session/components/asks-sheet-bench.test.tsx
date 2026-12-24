/**
 * Panel-latency benchmark: the asks sheet.
 *
 * The real `AsksSheet` runs through react-dom with the sheet primitive and the
 * leaf controls reduced to recorders (the same reduction
 * `asks-sheet.render.test.tsx` uses). What is counted is the sheet's own React
 * work per event — commits for a keyboard frame, a search-keystroke-like draft
 * change, and an unrelated parent render — not layout (Node has none).
 *
 * `useKeyboardFrame` is a controllable store with the shipped contract
 * (subscribe/getSnapshot); the frames are the interactive-dismissal shape:
 * visible stays true while the overlap travels to 0.
 *
 * A/B: `node scripts/bench/panel-latency-ab.ts` runs this file against
 * `git archive <base> src` and the working tree, interleaved. The file prints
 * `[panel-bench]` JSON lines; the variant arm also gates its reductions (the
 * baseline arm runs with PANEL_BENCH_BASELINE=1 and only measures).
 */
import { act, Profiler, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* The baseline arm measures the old tree but must not enforce the NEW counts. */
const baseline = process.env.PANEL_BENCH_BASELINE === "1";

import type { PendingAsk } from "@/contracts";
import { forgetAskDrafts } from "@/features/session/ask-drafts";
import { resetAskSheetPresence } from "@/features/session/ask-sheet-presence";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { askOtherFieldId } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	commits: 0,
	commitMs: 0,
	pressables: 0,
	inputs: new Map<string, Record<string, unknown>>(),
	sheetRenders: 0,
	windowHeight: 844,
	/** Text strings the Text recorder saw in the current pass (the locale test
	 *  clears this between the two frames). */
	texts: [] as string[],
}));

/** The native keyboard, captured: the REAL keyboard-frame store is driven
 * through the same Keyboard.addListener events the phone delivers. */
const keyboard = vi.hoisted(() => {
	const listeners = new Map<string, Set<(event: unknown) => void>>();
	return {
		listeners,
		add(event: string, listener: (event: unknown) => void) {
			let set = listeners.get(event);
			if (!set) {
				set = new Set();
				listeners.set(event, set);
			}
			set.add(listener);
			return { remove: () => set?.delete(listener) };
		},
		fire(event: string, payload: unknown) {
			for (const listener of [...(listeners.get(event) ?? [])])
				listener(payload);
		},
	};
});

const showKeyboard = (overlap: number, duration = 250) =>
	keyboard.fire("keyboardWillChangeFrame", {
		duration,
		endCoordinates: { height: overlap, screenY: 844 - overlap },
	});
const hideKeyboard = () => keyboard.fire("keyboardDidHide", undefined);

vi.mock("lucide-react-native", () => ({
	ArrowUpRight: () => null,
	Check: () => null,
	Ellipsis: () => null,
	Eye: () => null,
	EyeOff: () => null,
	Lock: () => null,
}));
vi.mock("@/state/ui-store", () => ({
	useUiStore: () => ({ showToast: () => {} }),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native", async () => {
	const React = await import("react");
	const recorder = (kind: string) =>
		function Recorded(props: Record<string, unknown>) {
			const testID = props.testID as string | undefined;
			if (kind === "TextInput" && testID !== undefined)
				host.inputs.set(testID, props);
			if (kind === "Pressable") host.pressables += 1;
			if (kind === "Text") {
				const text = props.children;
				if (typeof text === "string") host.texts.push(text);
				else if (Array.isArray(text))
					for (const part of text)
						if (typeof part === "string" || typeof part === "number")
							host.texts.push(String(part));
			}
			const children =
				typeof props.children === "function"
					? (props.children as (s: { pressed: boolean }) => ReactNode)({
							pressed: false,
						})
					: (props.children as ReactNode);
			return React.createElement(
				kind === "Text" ? "span" : "div",
				null,
				children,
			);
		};
	return {
		AccessibilityInfo: {
			setAccessibilityFocus: () => {},
			announceForAccessibility: () => {},
		},
		PanResponder: {
			create: () => ({ panHandlers: {} }),
		},
		findNodeHandle: () => 1,
		Keyboard: {
			addListener: (event: string, listener: (e: unknown) => void) =>
				keyboard.add(event, listener),
			dismiss: () => {},
		},
		Dimensions: { get: () => ({ width: 390, height: 844 }) },
		Platform: { OS: "ios", select: (o: Record<string, unknown>) => o.ios },
		useWindowDimensions: () => ({ height: host.windowHeight, width: 390 }),
		Pressable: recorder("Pressable"),
		Text: recorder("Text"),
		TextInput: recorder("TextInput"),
		View: recorder("View"),
	};
});
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "black",
	useReducedMotion: () => false,
}));
vi.mock("@/ui/use-screen-reader", () => ({
	useScreenReaderEnabled: () => false,
}));
vi.mock("@/ui/components/segmented", () => ({
	Segmented: (props: {
		options: { value: string; label: string; testID: string }[];
		onChange: (value: string) => void;
	}) => {
		for (const option of props.options) {
			host.inputs.set(option.testID, {
				onPress: () => props.onChange(option.value),
			});
		}
		return null;
	},
}));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
vi.mock("@/ui/direction", () => ({ useIsRTL: () => false }));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("@/ui/components/button", async () => {
	const React = await import("react");
	return {
		Button: (props: Record<string, unknown>) => {
			if (typeof props.testID === "string")
				host.inputs.set(props.testID, props);
			return React.createElement("button", null, props.label as string);
		},
	};
});
vi.mock("@/ui/components/icon-button", async () => {
	const React = await import("react");
	return {
		IconButton: (props: Record<string, unknown>) => {
			if (typeof props.testID === "string")
				host.inputs.set(props.testID, props);
			return React.createElement("button", null);
		},
	};
});
vi.mock("@/ui/components/sheet", async () => {
	const React = await import("react");
	return {
		Sheet: (props: {
			visible?: boolean;
			children?: ReactNode;
			footer?: ReactNode;
			pinned?: ReactNode;
		}) => {
			host.sheetRenders += 1;
			if (props.visible === false) return null;
			return React.createElement(
				React.Fragment,
				null,
				props.pinned,
				props.children,
				props.footer,
			);
		},
	};
});

const { AsksSheet } = await import("@/features/session/components/asks-sheet");
const { configStore } = await import("@/features/auth/connection-provider");

const ask = (patch: Partial<PendingAsk> & { ask_id: string }): PendingAsk =>
	({
		created_at: 1_000,
		expires_at: Date.now() + 8 * 60_000,
		timeout_s: 900,
		urgent: false,
		status: "open",
		delivered: false,
		session_id: "s1",
		cwd: "",
		questions: [
			{
				id: "q1",
				question: "Which environment should this run in?",
				options: [{ label: "Staging" }, { label: "Production" }],
				multi: false,
				recommended: 0,
				secret: false,
			},
			{
				id: "q2",
				question: "Anything else the operator should know?",
				options: [{ label: "No" }, { label: "Yes" }],
				multi: false,
				secret: false,
			},
		],
		answers: {},
		...patch,
	}) as unknown as PendingAsk;

const ROWS = Array.from({ length: 8 }, (_, index) =>
	ask({ ask_id: `a${index}`, created_at: 1_000 + index }),
);

const client = {
	asks: async () => ({ asks: [...ROWS] }),
	command: async () => ({ ok: true }),
};

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

/* The session route's own prop identities after the memo boundary is honoured:
 * one onClose (a useCallback), one canSettle, one EMPTY sessions array. A
 * re-render of the screen must not change any of them. */
const noop = () => {};
const canSettle = () => true;
const NO_SESSIONS = [] as never;

const tree = (visible = true) => (
	<Profiler
		id="asks"
		onRender={(_id, _phase, duration) => {
			host.commits += 1;
			host.commitMs += duration;
		}}
	>
		<AsksSheet
			visible={visible}
			onClose={noop}
			client={client as never}
			canSettle={canSettle}
			currentSessionId="s1"
			sessions={NO_SESSIONS}
			initialOpenAsk="a0"
		/>
	</Profiler>
);

const reset = () => {
	host.commits = 0;
	host.commitMs = 0;
	host.pressables = 0;
	host.sheetRenders = 0;
};

beforeEach(() => {
	reset();
	host.texts = [];
	host.inputs.clear();
	host.windowHeight = 844;
	keyboard.listeners.clear();
	forgetAskDrafts();
	resetAskSheetPresence();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	/* A test that switches the language must not leak it into the next. */
	configStore.getState().reset();
});

const report = (tag: string, metrics: Record<string, number | string>) => {
	console.info(`[panel-bench] ${JSON.stringify({ tag, ...metrics })}`);
};

const mount = async () => {
	await act(async () => root.render(tree(true)));
	await act(async () => undefined);
};

describe("asks sheet bench", () => {
	it("bench: interactive keyboard dismissal frames", async () => {
		await mount();
		reset();
		const started = performance.now();
		for (let step = 0; step <= 20; step += 1) {
			await act(async () => showKeyboard(Math.round(336 * (1 - step / 20))));
		}
		await act(async () => hideKeyboard());
		report("asks.keyboard-frames", {
			frames: 22,
			commits: host.commits,
			pressableRenders: host.pressables,
			sheetRenders: host.sheetRenders,
			wallMs: Math.round(performance.now() - started),
		});
		/* Only the visibility flip (and a footer bucket crossing) commits: the
		 * overlap frames themselves compare equal and schedule nothing. Was 23. */
		if (!baseline) {
			expect(host.commits).toBeLessThanOrEqual(6);
			expect(host.pressables).toBeLessThanOrEqual(60);
		}
	});

	it("bench: one keystroke in the Other field", async () => {
		await mount();
		reset();
		const field = host.inputs.get(askOtherFieldId("q1"));
		if (typeof field?.onChangeText !== "function")
			throw new Error("no Other field handler");
		const onChangeText = field.onChangeText as (text: string) => void;
		const started = performance.now();
		for (const text of ["h", "he", "hel", "hell", "hello"])
			await act(async () => onChangeText(text));
		report("asks.keystroke", {
			keystrokes: 5,
			commits: host.commits,
			pressableRenders: host.pressables,
			sheetRenders: host.sheetRenders,
			wallMs: Math.round(performance.now() - started),
		});
		/* The unchanged question's option Pressables are not reconciled (was 55
		 * over the five keystrokes): what remains is the edited question's own
		 * rows, the skips and the sheet chrome. */
		if (!baseline) expect(host.pressables).toBeLessThanOrEqual(30);
	});

	it("bench: unrelated parent render", async () => {
		await mount();
		reset();
		const frames = 20;
		const started = performance.now();
		for (let index = 0; index < frames; index += 1)
			await act(async () => root.render(tree(true)));
		report("asks.parent-frame", {
			frames,
			commits: host.commits,
			perFrame: host.commits / frames,
			pressableRenders: host.pressables,
			wallMs: Math.round(performance.now() - started),
		});
		if (!baseline) expect(host.pressables).toBe(0);
	});

	it("bench: hidden sheet refreshed by a parent render", async () => {
		await mount();
		await act(async () => root.render(tree(false)));
		reset();
		const frames = 20;
		const started = performance.now();
		for (let index = 0; index < frames; index += 1)
			await act(async () => root.render(tree(false)));
		report("asks.hidden-parent-frame", {
			frames,
			commits: host.commits,
			perFrame: host.commits / frames,
			pressableRenders: host.pressables,
			wallMs: Math.round(performance.now() - started),
		});
	});

	/* REAL React.memo (this harness never mocks it): a language frame while the
	 * sheet is open must repaint the memoised ChoiceOption subtree too. Before
	 * ChoiceOption got the locale value as a prop, the sheet's own copy went
	 * French while the RecommendedTag in the memoised row stayed English. */
	it("locale switch repaints the memoised option row (real React.memo)", async () => {
		await mount();
		if (!baseline) {
			expect(host.texts).toContain("Recommended");
			expect(host.texts).toContain("Staging");
			host.texts = [];
			await act(async () => {
				configStore
					.getState()
					.applyFrame({ changed_keys: ["language"], language: "fr" });
			});
			expect(host.texts).toContain("Recommandée");
			/* The sheet's other copy follows the same frame (the subscription). */
			expect(host.texts).toContain("Autre");
			expect(host.texts).not.toContain("Recommended");
		}
	});
});
