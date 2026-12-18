import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingAsk } from "@/contracts";
import {
	askDraftKey,
	forgetAskDrafts,
	writeAskDraft,
} from "@/features/session/ask-drafts";
import {
	noteAskArrivals,
	resetAskSheetPresence,
} from "@/features/session/ask-sheet-presence";
import { t } from "@/i18n";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { askDismissReasonId, CONTROL } from "@/ui/a11y";

/**
 * The asks sheet, MOUNTED (ask-panel parity review: the first layout tests
 * were greps over the source, which pin that a string exists and not where it
 * is drawn). This renders the real `AsksSheet` against a fake relay client with
 * only the leaf primitives stubbed (Node has no React Native host), and records
 * what is drawn IN ORDER, so the card's place in the sheet, the settled band and
 * the footer's verbs are asserted as a reader meets them.
 *
 * What it can NOT see: geometry, scroll, focus, the real `Sheet`. Those are the
 * simulator's.
 */
const host = vi.hoisted(() => ({
	/** Strings drawn by `Text` and `Button`, in render order (body, then footer). */
	texts: [] as string[],
	/** Every `className` a `View` carried, in render order. */
	classes: [] as string[],
	presses: new Map<string, () => void>(),
	roles: new Map<string, string | undefined>(),
	states: new Map<string, Record<string, boolean> | undefined>(),
	styles: new Map<string, unknown>(),
	scale: 1,
	keyboardVisible: false,
	screenReader: false,
	reduceMotion: false,
	title: "",
	toggleDisabled: false,
	pan: null as null | {
		onPanResponderRelease: (e: unknown, g: { dx: number; dy: number }) => void;
	},
}));

vi.mock("lucide-react-native", () => ({
	ArrowUpRight: () => null,
	Check: () => null,
}));
/* The ask id's copy door now imports the clipboard, which has no Node entry
 *  (expo-modules-core reads `__DEV__`). */
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native", () => ({
	AccessibilityInfo: {
		setAccessibilityFocus: vi.fn(),
		announceForAccessibility: vi.fn(),
	},
	PanResponder: {
		create: (config: NonNullable<typeof host.pan>) => {
			host.pan = config;
			return { panHandlers: {} };
		},
	},
	findNodeHandle: () => 1,
	Keyboard: { dismiss: vi.fn() },
	Platform: { OS: "ios" },
	View: ({
		children,
		className,
	}: {
		children?: ReactNode;
		className?: string;
	}) => {
		if (className) host.classes.push(className);
		return children ?? null;
	},
	Text: ({
		children,
		className,
	}: {
		children?: ReactNode;
		className?: string;
	}) => {
		if (className) host.classes.push(className);
		/* A label followed by a suffix arrives as an array of children. */
		for (const child of Array.isArray(children) ? children : [children])
			if (typeof child === "string") host.texts.push(child);
		return children ?? null;
	},
	TextInput: Object.assign(() => null, {
		State: { currentlyFocusedInput: () => null },
	}),
	Pressable: ({
		children,
		testID,
		onPress,
		accessibilityRole,
		accessibilityState,
		disabled,
		style,
	}: {
		children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
		testID?: string;
		onPress?: () => void;
		accessibilityRole?: string;
		accessibilityState?: Record<string, boolean>;
		disabled?: boolean;
		style?: unknown;
	}) => {
		/* A disabled Pressable does not call onPress: the mock honours it, so a
		 *  control that loses its `disabled` prop fails the test that presses it. */
		if (testID && onPress)
			host.presses.set(testID, disabled === true ? () => undefined : onPress);
		if (testID) {
			host.roles.set(testID, accessibilityRole);
			host.states.set(testID, accessibilityState);
			host.styles.set(testID, style);
		}
		return (
			(typeof children === "function"
				? children({ pressed: false })
				: children) ?? null
		);
	},
}));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "black",
	useReducedMotion: () => host.reduceMotion,
}));
vi.mock("@/ui/use-screen-reader", () => ({
	useScreenReaderEnabled: () => host.screenReader,
}));
/* The Step | List toggle: each option is pressable by its testID. */
vi.mock("@/ui/components/segmented", () => ({
	Segmented: ({
		options,
		value,
		onChange,
		disabled,
	}: {
		options: { value: string; label: string; testID: string }[];
		value: string;
		onChange: (value: string) => void;
		disabled?: boolean;
	}) => {
		host.toggleDisabled = disabled === true;
		for (const option of options) {
			host.texts.push(option.label);
			host.presses.set(option.testID, () => onChange(option.value));
			host.states.set(option.testID, { selected: option.value === value });
		}
		return null;
	},
}));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
vi.mock("@/ui/direction", () => ({ useIsRTL: () => false }));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: host.scale }),
}));
vi.mock("@/features/session/keyboard-frame", () => ({
	useKeyboardFrame: () => ({ visible: host.keyboardVisible }),
}));
vi.mock("@/ui/components/button", () => ({
	Button: ({
		label,
		onPress,
		testID,
	}: {
		label: string;
		onPress: () => void;
		testID: string;
	}) => {
		host.texts.push(label);
		host.presses.set(testID, onPress);
		return null;
	},
}));
vi.mock("@/ui/components/icon-button", () => ({ IconButton: () => null }));
/* The body is drawn before the footer, as on screen. */
vi.mock("@/ui/components/sheet", () => ({
	Sheet: ({
		children,
		footer,
		pinned,
		title,
	}: {
		title?: string;
		children?: ReactNode;
		footer?: ReactNode;
		pinned?: ReactNode;
	}) => {
		/* Each pass starts a fresh record, so the assertions read the LAST pass
		 * (the sheet re-renders as the read lands and the clock ticks). Its
		 * children render after this function returns. */
		host.title = title ?? "";
		host.texts = [];
		host.classes = [];
		host.presses.clear();
		host.roles.clear();
		host.states.clear();
		host.styles.clear();
		return (
			<>
				{pinned}
				{children}
				{footer}
			</>
		);
	},
}));

const { AsksSheet } = await import("./asks-sheet");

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
				question: `Question of ${patch.ask_id}?`,
				options: [{ label: `Option of ${patch.ask_id}` }],
				multi: false,
				secret: false,
			},
		],
		answers: {},
		...patch,
	}) as unknown as PendingAsk;

const command = vi.fn(async () => ({ ok: true }));
let dom: DomShim;
let root: ReturnType<typeof createRoot>;

const OPEN = ask({ ask_id: "A", created_at: 1_000 });

const render = async (
	rows: PendingAsk[],
	props: {
		initialOpenAsk?: string | null;
		sessions?: { session_id: string; conversation_name: string }[];
		canSettle?: () => boolean;
		onClose?: () => void;
		visible?: boolean;
		/** Replaces the relay's read, to hold it open or change what it answers. */
		read?: () => Promise<{ asks: PendingAsk[] }>;
	} = {},
) => {
	host.texts = [];
	host.classes = [];
	host.presses.clear();
	host.roles.clear();
	const client = {
		asks: props.read ?? (async () => ({ asks: [...rows] })),
		command,
	};
	await act(async () =>
		root.render(
			<AsksSheet
				visible={props.visible ?? true}
				onClose={props.onClose ?? (() => undefined)}
				client={client as never}
				canSettle={props.canSettle}
				currentSessionId="s1"
				sessions={props.sessions as never}
				initialOpenAsk={props.initialOpenAsk ?? null}
			/>,
		),
	);
	/* The read resolves after the first commit. */
	await act(async () => undefined);
};
const press = (id: string) => act(async () => host.presses.get(id)?.());
const at = (text: string): number => host.texts.indexOf(text);

beforeEach(() => {
	vi.clearAllMocks();
	host.scale = 1;
	host.keyboardVisible = false;
	host.screenReader = false;
	host.reduceMotion = false;
	forgetAskDrafts();
	resetAskSheetPresence();
	vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
		run();
		return 1;
	});
	vi.stubGlobal("cancelAnimationFrame", () => undefined);
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("the card layout", () => {
	it("Step draws the open card then the honesty line, with the pinned verbs after the body", async () => {
		await render([OPEN, ask({ ask_id: "B", created_at: 2_000 })], {
			initialOpenAsk: "A",
		});
		const question = at("Question of A?");
		const option = at("Option of A");
		const honesty = at(t("mobile.asks.honesty"));
		const send = at(t("mobile.asks.send_answer"));
		for (const index of [question, option, honesty, send])
			expect(index).toBeGreaterThan(-1);
		expect(question).toBeLessThan(option);
		/* One card, not a card plus rows: B is the stepper's to reach. */
		expect(at("Question of B?")).toBe(-1);
		expect(option).toBeLessThan(honesty);
		expect(honesty).toBeLessThan(send);
	});

	it("List draws the waiting rows, then Timed out, then Settled, then the honesty line", async () => {
		const answered = ask({
			ask_id: "C",
			status: "answered",
			answers: { q1: ["Option of C"] },
		});
		const lapsed = ask({ ask_id: "T", status: "timed_out" });
		await render(
			[answered, lapsed, ask({ ask_id: "B", created_at: 2_000 }), OPEN],
			{ initialOpenAsk: "A" },
		);
		await press(CONTROL.askViewList);
		const rowA = at("Question of A?");
		const rowB = at("Question of B?");
		const timedOut = at(t("mobile.asks.queue.timed_out"));
		const rowT = at("Question of T?");
		const heading = at(t("mobile.asks.settled"));
		const settled = at("Question of C?");
		const honesty = at(t("mobile.asks.honesty"));
		for (const index of [rowA, rowB, timedOut, rowT, heading, settled, honesty])
			expect(index).toBeGreaterThan(-1);
		expect(rowA).toBeLessThan(timedOut);
		expect(rowB).toBeLessThan(timedOut);
		expect(timedOut).toBeLessThan(rowT);
		expect(rowT).toBeLessThan(heading);
		expect(heading).toBeLessThan(settled);
		expect(settled).toBeLessThan(honesty);
		/* A list is not a card: no options and no verbs. */
		expect(host.texts).not.toContain("Option of A");
		expect(host.presses.has(CONTROL.askRespond)).toBe(false);
	});

	it("opens on the ask it was asked to open, not on the head of the queue", async () => {
		/* B is the older ask and so leads the queue; A is open all the same. */
		await render([OPEN, ask({ ask_id: "B", created_at: 10 })], {
			initialOpenAsk: "A",
		});
		expect(at("Option of A")).toBeGreaterThan(-1);
		expect(at("Option of B")).toBe(-1);
	});

	it("opens on the head of the queue when nothing was asked for", async () => {
		/* The nearest deadline leads (PR 1's queue order), whatever the wire order. */
		await render([OPEN, ask({ ask_id: "B", expires_at: Date.now() + 60_000 })]);
		expect(at("Option of B")).toBeGreaterThan(-1);
		expect(at("Option of A")).toBe(-1);
	});

	it("names a foreign conversation on its own row in the list, above the question", async () => {
		const foreign = ask({ ask_id: "F", session_id: "s2" });
		await render([OPEN, foreign], {
			initialOpenAsk: "A",
			sessions: [{ session_id: "s2", conversation_name: "Other chat" }],
		});
		await press(CONTROL.askViewList);
		expect(at("Other chat")).toBeGreaterThan(-1);
		expect(at("Other chat")).toBeLessThan(at("Question of F?"));
	});

	it("draws no settled heading when nothing is settled", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.texts).not.toContain(t("mobile.asks.settled"));
	});
});

describe("the footer", () => {
	it("stacks Send and Decline at large text, side by side otherwise", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.classes).toContain("flex-row gap-2");
		host.scale = 2;
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.classes).not.toContain("flex-row gap-2");
		expect(host.texts).toContain(t("mobile.asks.send_answer"));
		expect(host.texts).toContain(t("mobile.asks.decline"));
	});

	it("says why Send is grey, and offers Dismiss… on a waiting ask", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.texts).toContain(t("mobile.asks.progress.pick_or_type"));
		expect(host.texts).toContain(t("mobile.asks.dismiss_open"));
		expect(host.presses.has(CONTROL.askDismiss)).toBe(true);
	});

	it("keeps Dismiss… on the progress row at normal text, on its own row at large text", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.classes).toContain("flex-row items-center gap-x-3");
		/* Never narrower than the touch floor, whatever the language. */
		expect(host.styles.get(CONTROL.askDismiss)).toEqual({
			minHeight: 44,
			minWidth: 44,
		});
		host.scale = 2;
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.classes).not.toContain("flex-row items-center gap-x-3");
		expect(host.classes).toContain("gap-1");
		/* QA r3 Q1: flex-1 on the sentence is the ROW's rule; in the stacked column
		 *  it collapsed the sentence to nothing at accessibility sizes. */
		expect(host.classes).toContain("text-start text-meta text-ink-dim");
		expect(host.classes).not.toContain(
			"min-w-0 flex-1 text-start text-meta text-ink-dim",
		);
		expect(host.texts).toContain(t("mobile.asks.dismiss_open"));
		expect(host.texts).toContain(t("mobile.asks.progress.pick_or_type"));
	});

	it("steps Dismiss… aside while the keyboard is up", async () => {
		host.keyboardVisible = true;
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.texts).not.toContain(t("mobile.asks.dismiss_open"));
		expect(host.presses.has(CONTROL.askDismiss)).toBe(false);
	});

	it("asks why before a waiting ask is dismissed, and sends the reason", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		await press(CONTROL.askDismiss);
		expect(host.texts).toContain(t("mobile.asks.dismiss_title", { count: 1 }));
		/* Nothing has left yet. */
		expect(command).not.toHaveBeenCalled();
		await press(askDismissReasonId("moot"));
		expect(command).toHaveBeenCalledWith("s1", {
			op: "ask_dismiss",
			ask_id: "A",
			reason: "moot",
		});
	});

	it("does not settle an ask through a footer captured before the session blurred", async () => {
		let active = true;
		await render([OPEN], { initialOpenAsk: "A", canSettle: () => active });
		await press(CONTROL.askDismiss);
		const confirmDismiss = host.presses.get(askDismissReasonId("moot"));
		expect(confirmDismiss).toEqual(expect.any(Function));
		active = false;
		await act(async () => confirmDismiss?.());
		expect(command).not.toHaveBeenCalled();
	});

	it("dismisses a lapsed ask at once, with no reason", async () => {
		const lapsed = ask({ ask_id: "T", status: "timed_out" });
		await render([lapsed], { initialOpenAsk: "T" });
		expect(host.texts).toContain(t("mobile.asks.dismiss"));
		await press(CONTROL.askDismiss);
		expect(command).toHaveBeenCalledWith("s1", {
			op: "ask_dismiss",
			ask_id: "T",
		});
	});
});

describe("the option rows' roles", () => {
	const questionWith = (multi: boolean) =>
		ask({
			ask_id: "M",
			questions: [
				{
					id: "q1",
					question: "Pick some?",
					options: [{ label: "One" }, { label: "Two" }],
					multi,
					secret: false,
				},
			] as never,
		});
	it("gives a multi-select question checkbox rows", async () => {
		await render([questionWith(true)], { initialOpenAsk: "M" });
		expect(host.roles.get("ask-other-q1")).toBe("checkbox");
	});
	it("reports a multi-select row as checked, a single-select row as selected", async () => {
		await render([questionWith(true)], { initialOpenAsk: "M" });
		expect(host.states.get("ask-other-q1")).toEqual({
			checked: false,
			disabled: false,
		});
		await render([questionWith(false)], { initialOpenAsk: "M" });
		expect(host.states.get("ask-other-q1")).toEqual({
			selected: false,
			disabled: false,
		});
	});
	it("gives a single-select question radio rows", async () => {
		await render([questionWith(false)], { initialOpenAsk: "M" });
		expect(host.roles.get("ask-other-q1")).toBe("radio");
	});
});

describe("the queue (ask revamp PR 2b)", () => {
	/* a-44e0 expires first, so it leads (the spec's own example). */
	const FIRST = ask({
		ask_id: "FIRST",
		expires_at: Date.now() + 12 * 60_000,
	});
	const SECOND = ask({
		ask_id: "SECOND",
		expires_at: Date.now() + 41 * 60_000,
	});
	const answerOf = (id: string) => ({ q1: [`Option of ${id}`] });
	const draftFor = (id: string) =>
		writeAskDraft(
			askDraftKey("s1", id),
			{ answers: answerOf(id), others: {}, skipped: [] },
			new Set(),
		);

	afterEach(() => {
		vi.useRealTimers();
	});

	it("titles the sheet from the waiting asks, and says All caught up when none wait", async () => {
		await render([FIRST, SECOND]);
		expect(host.title).toBe("2 questions waiting");
		await render([ask({ ask_id: "D", status: "answered" })]);
		expect(host.title).toBe(t("mobile.asks.queue.caught_up"));
		/* Never over a queue that has not been read. */
		await render([ask({ ask_id: "T", status: "timed_out" }), FIRST]);
		expect(host.title).toBe("1 question waiting");
	});

	it("does not claim a timed-out count over answered rows (the #326 shape)", async () => {
		const rows = [
			ask({ ask_id: "T1", status: "timed_out" }),
			ask({ ask_id: "T2", status: "timed_out" }),
			ask({ ask_id: "D", status: "answered" }),
		];
		await render(rows);
		expect(host.title).toBe(t("mobile.asks.queue.caught_up"));
		expect(host.title.toLowerCase()).not.toContain("timed out");
	});

	it("shows the stepper, steps with the arrows and keeps the order of the queue", async () => {
		await render([SECOND, FIRST]);
		expect(host.texts).toContain(
			t("mobile.asks.queue.position", { current: 1, total: 2 }),
		);
		expect(host.texts).toContain("Question of FIRST?");
		expect(host.states.get(CONTROL.askStepPrev)).toEqual({ disabled: true });
		await press(CONTROL.askStepNext);
		expect(host.texts).toContain(
			t("mobile.asks.queue.position", { current: 2, total: 2 }),
		);
		expect(host.texts).toContain("Question of SECOND?");
		expect(host.states.get(CONTROL.askStepNext)).toEqual({ disabled: true });
		await press(CONTROL.askStepPrev);
		expect(host.texts).toContain("Question of FIRST?");
	});

	it("labels the arrows for a screen reader", async () => {
		await render([FIRST, SECOND]);
		const source = await import("node:fs").then((fs) =>
			fs.readFileSync("src/features/session/components/asks-sheet.tsx", "utf8"),
		);
		expect(source).toContain('t("mobile.asks.queue.previous")');
		expect(source).toContain('t("mobile.asks.queue.next")');
		expect(t("mobile.asks.queue.previous")).toBe("Previous question");
		expect(t("mobile.asks.queue.next")).toBe("Next question");
	});

	it("draws 1/2 at large text", async () => {
		host.scale = 2;
		await render([FIRST, SECOND]);
		expect(host.texts).toContain(
			t("mobile.asks.queue.position_short", { current: 1, total: 2 }),
		);
		expect(host.texts).not.toContain(
			t("mobile.asks.queue.position", { current: 1, total: 2 }),
		);
	});

	it("draws no stepper for a lone ask", async () => {
		await render([FIRST]);
		expect(host.presses.has(CONTROL.askStepNext)).toBe(false);
		expect(host.presses.has(CONTROL.askViewList)).toBe(false);
	});

	it("keeps each ask's own draft when stepping away and back", async () => {
		draftFor("SECOND");
		await render([FIRST, SECOND]);
		await press(CONTROL.askStepNext);
		/* SECOND's draft came back as typed, so the body it sends is that answer. */
		await press(CONTROL.askRespond);
		expect(command).toHaveBeenCalledWith("s1", {
			op: "ask_respond",
			ask_id: "SECOND",
			answers: answerOf("SECOND"),
		});
	});

	it("lists one row per ask with the id at its end, and a row opens that ask in Step", async () => {
		await render([FIRST, SECOND]);
		await press(CONTROL.askViewList);
		expect(host.texts).toContain("Question of FIRST?");
		expect(host.texts).toContain("Question of SECOND?");
		expect(host.texts).toContain("FIRST");
		expect(host.states.get(CONTROL.askViewList)).toEqual({ selected: true });
		await press("ask-row-SECOND");
		expect(host.texts).toContain("Option of SECOND");
		expect(host.states.get(CONTROL.askViewStep)).toEqual({ selected: true });
	});

	it("keeps a timed-out ask out of the stepper and reachable in the list under its own heading", async () => {
		const lapsed = ask({ ask_id: "T", status: "timed_out" });
		await render([lapsed, FIRST]);
		/* One waiting ask: nothing to step, so no counter and no arrows (D4). */
		expect(host.texts).not.toContain(
			t("mobile.asks.queue.position", { current: 1, total: 1 }),
		);
		expect(host.presses.has(CONTROL.askStepNext)).toBe(false);
		await press(CONTROL.askViewList);
		expect(host.texts).toContain(t("mobile.asks.queue.timed_out"));
		await press("ask-row-T");
		/* The existing lapsed card: read-only, Dismiss alone, no arrows. */
		expect(host.texts).toContain(t("mobile.asks.dismiss"));
		expect(host.presses.has(CONTROL.askRespond)).toBe(false);
		expect(host.presses.has(CONTROL.askStepNext)).toBe(false);
		expect(host.texts).toContain(t("mobile.asks.queue.timed_out"));
	});

	it("opens a timed-out-only queue on the list", async () => {
		await render([ask({ ask_id: "T", status: "timed_out" })]);
		expect(host.title).toBe(t("mobile.asks.queue.caught_up"));
		expect(host.texts).toContain(t("mobile.asks.queue.timed_out"));
		expect(host.texts).toContain("Question of T?");
		expect(host.presses.has(CONTROL.askStepNext)).toBe(false);
	});

	describe("after a send (spec §3)", () => {
		const live = (rows: PendingAsk[]) => {
			command.mockImplementation((async (
				_session: string,
				body: { ask_id: string },
			) => {
				const at = rows.findIndex((row) => row.ask_id === body.ask_id);
				/* A new object, as a re-read returns: the sheet must not lean on the
				 * row it was handed being edited under it. */
				if (at >= 0)
					rows[at] = { ...rows[at], status: "answered" } as PendingAsk;
				return { ok: true };
			}) as never);
		};

		it("holds the card under a green line, then moves to the next ask and names it", async () => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			const first = ask({
				ask_id: "FIRST",
				expires_at: Date.now() + 12 * 60_000,
			});
			const second = ask({
				ask_id: "SECOND",
				expires_at: Date.now() + 41 * 60_000,
			});
			const rows = [first, second];
			live(rows);
			draftFor("FIRST");
			await render(rows);
			await press(CONTROL.askRespond);
			expect(host.texts).toContain(
				t("mobile.asks.queue.sent", { done: 1, total: 2 }),
			);
			/* Still on the answered ask: it is not yanked away at once. */
			expect(host.texts).not.toContain("Question of SECOND?");
			await act(async () => {
				vi.advanceTimersByTime(1_199);
			});
			expect(host.texts).not.toContain("Question of SECOND?");
			await act(async () => {
				vi.advanceTimersByTime(2);
			});
			expect(host.texts).toContain("Question of SECOND?");
			expect(host.texts).toContain(
				t("mobile.asks.queue.sent_next", { done: 1, total: 2, id: "SECOND" }),
			);
			expect(host.title).toBe("1 question waiting");
		});

		it("does not send the held ask twice", async () => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			const rows = [
				FIRST,
				ask({ ask_id: "SECOND", expires_at: Date.now() + 41 * 60_000 }),
			];
			live(rows);
			draftFor("FIRST");
			await render(rows);
			await press(CONTROL.askRespond);
			await press(CONTROL.askRespond);
			expect(command).toHaveBeenCalledTimes(1);
		});

		it("says All caught up after the last one and closes itself 2 s later", async () => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			const only = ask({ ask_id: "ONLY" });
			const rows = [only];
			live(rows);
			draftFor("ONLY");
			const onClose = vi.fn();
			await render(rows, { onClose });
			await press(CONTROL.askRespond);
			await act(async () => {
				vi.advanceTimersByTime(1_300);
			});
			/* The title says it; the strip carries the count and does not repeat it. */
			expect(host.title).toBe(t("mobile.asks.queue.caught_up"));
			expect(host.texts).not.toContain(t("mobile.asks.queue.caught_up"));
			expect(host.texts).toContain(
				t("mobile.asks.queue.sent", { done: 1, total: 1 }),
			);
			expect(onClose).not.toHaveBeenCalled();
			await act(async () => {
				vi.advanceTimersByTime(1_999);
			});
			expect(onClose).not.toHaveBeenCalled();
			await act(async () => {
				vi.advanceTimersByTime(2);
			});
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it.each([
			["a screen reader is on", { screenReader: true, reduceMotion: false }],
			["Reduce Motion is on", { screenReader: false, reduceMotion: true }],
		])("stays open after All caught up when %s", async (_name, flags) => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			host.screenReader = flags.screenReader;
			host.reduceMotion = flags.reduceMotion;
			const rows = [ask({ ask_id: "ONLY" })];
			live(rows);
			draftFor("ONLY");
			const onClose = vi.fn();
			await render(rows, { onClose });
			await press(CONTROL.askRespond);
			await act(async () => {
				vi.advanceTimersByTime(10_000);
			});
			expect(host.title).toBe(t("mobile.asks.queue.caught_up"));
			expect(onClose).not.toHaveBeenCalled();
		});

		it("moves on at once, with no Sent line, after a decline", async () => {
			const rows = [
				FIRST,
				ask({ ask_id: "SECOND", expires_at: Date.now() + 41 * 60_000 }),
			];
			live(rows);
			await render(rows);
			await press(CONTROL.askDecline);
			expect(host.texts).toContain("Question of SECOND?");
			expect(host.texts).not.toContain(
				t("mobile.asks.queue.sent", { done: 1, total: 2 }),
			);
		});
	});

	describe("a question that arrives while the sheet is open", () => {
		it("shows an N-new-questions strip, and Show jumps to the new ask", async () => {
			const fresh = ask({
				ask_id: "NEW",
				urgent: true,
				created_at: 5_000,
			});
			const rows: PendingAsk[] = [FIRST];
			await render(rows);
			expect(host.presses.has(CONTROL.askNewShow)).toBe(false);
			rows.push(fresh);
			await act(async () => noteAskArrivals(["NEW"]));
			await act(async () => undefined);
			expect(host.texts).toContain(
				t("mobile.asks.queue.arrived", { count: 1 }),
			);
			/* The urgent newcomer outranks it, but the card the reader is on stays. */
			expect(host.texts).toContain("Question of FIRST?");
			expect(host.texts).not.toContain("Question of NEW?");
			await press(CONTROL.askNewShow);
			/* Urgent leads the queue, and Show lands on it. */
			expect(host.texts).toContain("Question of NEW?");
			expect(host.presses.has(CONTROL.askNewShow)).toBe(false);
		});

		it("draws nothing for an arrival it was never told about", async () => {
			await render([FIRST, SECOND]);
			expect(host.texts).not.toContain(
				t("mobile.asks.queue.arrived", { count: 1 }),
			);
		});
	});
});

describe("the queue, review remediation (wave 1)", () => {
	const A = ask({ ask_id: "A", expires_at: Date.now() + 10 * 60_000 });
	const B = ask({ ask_id: "B", expires_at: Date.now() + 20 * 60_000 });
	const draftOf = (id: string) =>
		writeAskDraft(
			askDraftKey("s1", id),
			{ answers: { q1: [`Option of ${id}`] }, others: {}, skipped: [] },
			new Set(),
		);
	/** A relay that answers `asks` from `current`, and marks an answered ask in it. */
	const relay = (current: PendingAsk[]) => {
		command.mockImplementation((async (
			_session: string,
			body: { ask_id: string },
		) => {
			const at = current.findIndex((row) => row.ask_id === body.ask_id);
			if (at >= 0)
				current[at] = { ...current[at], status: "answered" } as PendingAsk;
			return { ok: true };
		}) as never);
		return async () => ({ asks: [...current] });
	};
	const timers = () =>
		vi.useFakeTimers({
			toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"],
		});
	const advance = (ms: number) =>
		act(async () => {
			vi.advanceTimersByTime(ms);
		});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("keeps the card the reader is on when the pinned ask vanishes and an urgent one then arrives (M1)", async () => {
		timers();
		const current = [A, B];
		await render([], {
			read: async () => ({ asks: [...current] }),
			initialOpenAsk: "A",
		});
		expect(host.texts).toContain("Question of A?");
		/* A is answered on the desktop: the next re-read no longer has it. */
		current.splice(0, 1);
		await advance(20_000);
		await act(async () => undefined);
		expect(host.texts).toContain("Question of B?");
		/* An urgent question outranks B, but B stays under the reader. */
		current.push(ask({ ask_id: "U", urgent: true, created_at: 5_000 }));
		await act(async () => noteAskArrivals(["U"]));
		await act(async () => undefined);
		expect(host.texts).toContain("Question of B?");
		expect(host.texts).not.toContain("Question of U?");
		expect(host.presses.has(CONTROL.askNewShow)).toBe(true);
	});

	it("does not close when a question arrives during the caught-up countdown (m1)", async () => {
		timers();
		const current = [ask({ ask_id: "ONLY" })];
		const read = relay(current);
		draftOf("ONLY");
		const onClose = vi.fn();
		await render([], { read, onClose });
		await press(CONTROL.askRespond);
		await advance(1_300);
		expect(host.title).toBe(t("mobile.asks.queue.caught_up"));
		current.push(ask({ ask_id: "LATE" }));
		await act(async () => noteAskArrivals(["LATE"]));
		await act(async () => undefined);
		await advance(5_000);
		expect(onClose).not.toHaveBeenCalled();
		expect(host.title).toBe("1 question waiting");
	});

	it("sends an ask at most once, even from a footer press captured before the render (m2)", async () => {
		draftOf("A");
		await render([A, B], { initialOpenAsk: "A" });
		const stale = host.presses.get(CONTROL.askRespond);
		await act(async () => {
			void stale?.();
			void stale?.();
		});
		expect(command).toHaveBeenCalledTimes(1);
		/* ...and once the re-read has landed as well. */
		await act(async () => {
			void stale?.();
		});
		expect(command).toHaveBeenCalledTimes(1);
	});

	it("allows a retry after a refused send (m2)", async () => {
		draftOf("A");
		command.mockRejectedValueOnce(new Error("refused"));
		await render([A, B], { initialOpenAsk: "A" });
		await press(CONTROL.askRespond);
		await press(CONTROL.askRespond);
		expect(command).toHaveBeenCalledTimes(2);
	});

	it("shows the neutral title until THIS opening's read lands (m3)", async () => {
		await render([A, B]);
		expect(host.title).toBe("2 questions waiting");
		await render([A, B], { visible: false });
		let release: () => void = () => undefined;
		const held = new Promise<{ asks: PendingAsk[] }>((resolve) => {
			release = () => resolve({ asks: [A] });
		});
		await render([A, B], { read: () => held });
		expect(host.title).toBe(t("mobile.asks.title_fallback"));
		await act(async () => release());
		await act(async () => undefined);
		expect(host.title).toBe("1 question waiting");
	});

	it("locks the arrows and the toggle while a send is in flight (m4)", async () => {
		draftOf("A");
		let finish: () => void = () => undefined;
		command.mockImplementation(
			(() =>
				new Promise((resolve) => {
					finish = () => resolve({ ok: true });
				})) as never,
		);
		await render([A, B], { initialOpenAsk: "A" });
		expect(host.states.get(CONTROL.askStepNext)).toEqual({ disabled: false });
		expect(host.toggleDisabled).toBe(false);
		await act(async () => {
			void host.presses.get(CONTROL.askRespond)?.();
		});
		expect(host.states.get(CONTROL.askStepNext)).toEqual({ disabled: true });
		expect(host.toggleDisabled).toBe(true);
		/* The arrow's own prop is what stops the press, not just its state. */
		await press(CONTROL.askStepNext);
		expect(host.texts).toContain("Question of A?");
		await act(async () => finish());
	});

	it("ignores Show and a swipe while a send is in flight, and keeps the new ask counted (P10)", async () => {
		const current = [A, B];
		draftOf("A");
		let finish: () => void = () => undefined;
		command.mockImplementation(
			(() =>
				new Promise((resolve) => {
					finish = () => resolve({ ok: true });
				})) as never,
		);
		await render([], {
			read: async () => ({ asks: [...current] }),
			initialOpenAsk: "A",
		});
		current.push(ask({ ask_id: "F", expires_at: Date.now() + 30 * 60_000 }));
		await act(async () => noteAskArrivals(["F"]));
		await act(async () => undefined);
		await act(async () => {
			void host.presses.get(CONTROL.askRespond)?.();
		});
		await press(CONTROL.askNewShow);
		await act(async () =>
			host.pan?.onPanResponderRelease({}, { dx: -120, dy: 0 }),
		);
		expect(host.texts).toContain("Question of A?");
		/* F was not marked seen: the strip still offers it. */
		expect(host.presses.has(CONTROL.askNewShow)).toBe(true);
		await act(async () => finish());
	});

	it("keeps the caught-up countdown when the parent re-renders with a new onClose (m6)", async () => {
		timers();
		const current = [ask({ ask_id: "ONLY" })];
		const read = relay(current);
		draftOf("ONLY");
		const first = vi.fn();
		const second = vi.fn();
		await render([], { read, onClose: first });
		await press(CONTROL.askRespond);
		await advance(1_300);
		await advance(1_000);
		await render([], { read, onClose: second });
		await advance(1_001);
		expect(first).not.toHaveBeenCalled();
		expect(second).toHaveBeenCalledTimes(1);
	});

	it("does not close a sheet that was closed during the countdown (m7)", async () => {
		timers();
		const current = [ask({ ask_id: "ONLY" })];
		const read = relay(current);
		draftOf("ONLY");
		const onClose = vi.fn();
		await render([], { read, onClose });
		await press(CONTROL.askRespond);
		await advance(1_300);
		await render([], { read, onClose, visible: false });
		await advance(5_000);
		expect(onClose).not.toHaveBeenCalled();
	});

	it("drops the Next line after a few seconds (D1)", async () => {
		timers();
		const current = [A, B];
		const read = relay(current);
		draftOf("A");
		await render([], { read, initialOpenAsk: "A" });
		await press(CONTROL.askRespond);
		await advance(1_300);
		const next = t("mobile.asks.queue.sent_next", {
			done: 1,
			total: 2,
			id: "B",
		});
		expect(host.texts).toContain(next);
		await advance(4_100);
		expect(host.texts).not.toContain(next);
	});

	it("has no Step | List toggle once nothing waits, except to leave an open card (D2)", async () => {
		await render([ask({ ask_id: "T", status: "timed_out" })]);
		expect(host.presses.has(CONTROL.askViewList)).toBe(false);
		await render([A, B]);
		expect(host.presses.has(CONTROL.askViewList)).toBe(true);
	});

	it("names the source of a single arrival and keeps counting the rest after Show (D3)", async () => {
		const current = [A];
		const f1 = ask({ ask_id: "F1", session_id: "s2" });
		const f2 = ask({ ask_id: "F2", session_id: "s2" });
		await render([], {
			read: async () => ({ asks: [...current] }),
			sessions: [{ session_id: "s2", conversation_name: "Other chat" }],
		});
		current.push(f1);
		await act(async () => noteAskArrivals(["F1"]));
		await act(async () => undefined);
		expect(host.texts).toContain(
			t("mobile.asks.arrival.one", { name: "Other chat" }),
		);
		current.push(f2);
		await act(async () => noteAskArrivals(["F2"]));
		await act(async () => undefined);
		expect(host.texts).toContain(t("mobile.asks.queue.arrived", { count: 2 }));
		await press(CONTROL.askNewShow);
		/* Show took the reader to the first new ask only; the other is still new. */
		expect(host.texts).toContain("Question of F1?");
		expect(host.presses.has(CONTROL.askNewShow)).toBe(true);
		expect(host.texts).toContain(
			t("mobile.asks.arrival.one", { name: "Other chat" }),
		);
	});

	it("offers no counter or arrows when a single ask waits (D4)", async () => {
		await render([A]);
		expect(host.presses.has(CONTROL.askStepNext)).toBe(false);
	});

	it("says Done, not Sent, once the sitting has declined an ask (D4)", async () => {
		timers();
		const current = [A, B];
		const read = relay(current);
		draftOf("B");
		await render([], { read, initialOpenAsk: "A" });
		await press(CONTROL.askDecline);
		await act(async () => undefined);
		expect(host.texts).toContain("Question of B?");
		await press(CONTROL.askRespond);
		expect(host.texts).toContain(t("mobile.common.done"));
		expect(host.texts).not.toContain(
			t("mobile.asks.queue.sent", { done: 2, total: 2 }),
		);
	});

	it("holds the Sent line longer under a screen reader before moving on (D5)", async () => {
		timers();
		host.screenReader = true;
		const current = [A, B];
		const read = relay(current);
		draftOf("A");
		await render([], { read, initialOpenAsk: "A" });
		await press(CONTROL.askRespond);
		await advance(1_300);
		expect(host.texts).not.toContain("Option of B");
		await advance(2_800);
		expect(host.texts).toContain("Option of B");
	});
});
