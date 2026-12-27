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
import { RelayError } from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	askAnswerFieldId,
	askDismissReasonId,
	askOtherFieldId,
	askOtherId,
	askSummaryChipId,
	CONTROL,
	SURFACE,
} from "@/ui/a11y";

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
/* This file records what a Sheet PASS rendered: its Text recorder is emptied at
 * the top of every Sheet render. A memoised subtree that legitimately bails out
 * is still on screen, but its Text is not re-recorded, so the recorded last pass
 * would lose text that is actually drawn (e.g. a choice row's option label).
 * Make memo a pass-through here so the recorder reads the same content. The
 * render-count wins memoisation buys are pinned in asks-sheet-bench.test.tsx,
 * and that file (which never mocks memo) also carries the real-React.memo
 * locale-refresh regression for the memoised option row. */
vi.mock("react", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react")>();
	return { ...actual, memo: <T,>(component: T): T => component };
});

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
	windowHeight: 844,
	keyboardVisible: false,
	toasts: [] as string[],
	/** What reached the clipboard (`expo-clipboard`), in order. */
	clipboard: [] as string[],
	/** `expanded` of each `IconButton`, by testID. */
	expanded: new Map<string, boolean | undefined>(),
	/** The `onClose` the sheet was last drawn with (back / Escape / scrim). */
	onClose: null as null | (() => void),
	/** Props of each `TextInput`, by testID, as last drawn. */
	inputs: new Map<string, Record<string, unknown>>(),
	/** `accessibilityLabel` of each `Pressable`, by testID. */
	pressLabels: new Map<string, string | undefined>(),
	/** `disabled` of each `Button`, by testID, as last drawn. */
	disabled: new Map<string, boolean>(),
	/** `accessibilityHint` of each `Button`, by testID, as last drawn. */
	hints: new Map<string, string | undefined>(),
	/** The words of each `Text` that carries a testID, and of each with a `nativeID`. */
	marked: new Map<string, string>(),
	named: new Map<string, string>(),
	/** `describedBy` of each `Button`, by testID: the `nativeID` web reads for it. */
	described: new Map<string, string | undefined>(),
	/** Everything drawn, in order: words, and the testID of each button. */
	drawn: [] as string[],
	os: "ios",
	/** Accessible label of each `IconButton`, by testID. */
	labels: new Map<string, string>(),
	screenReader: false,
	reduceMotion: false,
	title: "",
	toggleDisabled: false,
	pan: null as null | {
		onPanResponderRelease: (e: unknown, g: { dx: number; dy: number }) => void;
	},
}));

/* Mock only the Expo hardware/SecureStore pairing probe so Node tests never wait
 * on a real native bridge read; keep the real `deliverAskAnswer` and forecast. */
vi.mock(
	"@/features/operator-pairing/ask-answer-proof",
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import("@/features/operator-pairing/ask-answer-proof")
			>();
		return {
			...actual,
			readAskPairingState: vi.fn(async () => "unpaired" as const),
		};
	},
);
vi.mock("lucide-react-native", () => ({
	ArrowUpRight: () => null,
	Check: () => null,
	Ellipsis: () => null,
	Eye: () => null,
	EyeOff: () => null,
	Lock: () => null,
}));
/* The ui store the copy toast reads: a recorder, not the app's store. */
vi.mock("@/state/ui-store", () => ({
	useUiStore: (
		select: (store: { showToast: (m: string) => void }) => unknown,
	) => select({ showToast: (message: string) => host.toasts.push(message) }),
}));
/* The ask id's copy door now imports the clipboard, which has no Node entry
 *  (expo-modules-core reads `__DEV__`). */
vi.mock("expo-clipboard", () => ({
	setStringAsync: async (text: string) => {
		host.clipboard.push(text);
		return true;
	},
}));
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
	Platform: {
		get OS() {
			return host.os;
		},
	},
	useWindowDimensions: () => ({ height: host.windowHeight, width: 390 }),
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
		testID,
		nativeID,
	}: {
		children?: ReactNode;
		className?: string;
		testID?: string;
		nativeID?: string;
	}) => {
		if (className) host.classes.push(className);
		if (testID && typeof children === "string")
			host.marked.set(testID, children);
		if (nativeID && typeof children === "string")
			host.named.set(nativeID, children);
		/* A label followed by a suffix arrives as an array of children. */
		for (const child of Array.isArray(children) ? children : [children])
			if (typeof child === "string") {
				host.texts.push(child);
				host.drawn.push(child);
			}
		return children ?? null;
	},
	/* Records each field's props by testID, so a test can type into it and read
	 *  how it was configured (multiline, Return, the keyboard toolbar). */
	TextInput: Object.assign(
		(props: { testID?: string }) => {
			if (props.testID) host.inputs.set(props.testID, props);
			return null;
		},
		{ State: { currentlyFocusedInput: () => null } },
	),
	Pressable: ({
		children,
		testID,
		onPress,
		accessibilityRole,
		accessibilityState,
		accessibilityLabel,
		disabled,
		style,
	}: {
		children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
		accessibilityLabel?: string;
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
			host.pressLabels.set(testID, accessibilityLabel);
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
	useKeyboardFrame: () => ({
		visible: host.keyboardVisible,
		overlap: host.keyboardVisible ? 253 : 0,
	}),
	/* The selector form the sheet reads: run the selector against the host's
	 * frame. (No store equality here — the harness re-renders explicitly.) */
	useKeyboardFrameValue: (
		select: (frame: { visible: boolean; overlap: number }) => unknown,
	) =>
		select({
			visible: host.keyboardVisible,
			overlap: host.keyboardVisible ? 253 : 0,
		}),
}));
vi.mock("@/ui/components/button", () => ({
	Button: ({
		label,
		onPress,
		testID,
		disabled,
		accessibilityHint,
		describedBy,
	}: {
		label: string;
		onPress: () => void;
		testID: string;
		disabled?: boolean;
		accessibilityHint?: string;
		describedBy?: string;
	}) => {
		host.drawn.push(testID);
		host.described.set(testID, describedBy);
		host.texts.push(label);
		host.presses.set(testID, onPress);
		host.disabled.set(testID, disabled === true);
		host.hints.set(testID, accessibilityHint);
		return null;
	},
}));
vi.mock("@/ui/components/icon-button", () => ({
	IconButton: ({
		onPress,
		testID,
		accessibilityLabel,
		expanded,
	}: {
		onPress: () => void;
		testID: string;
		accessibilityLabel: string;
		expanded?: boolean;
	}) => {
		host.drawn.push(testID);
		host.presses.set(testID, onPress);
		host.labels.set(testID, accessibilityLabel);
		host.expanded.set(testID, expanded);
		return null;
	},
}));
/* The body is drawn before the footer, as on screen. */
vi.mock("@/ui/components/sheet", () => ({
	Sheet: ({
		children,
		footer,
		pinned,
		title,
		onClose,
	}: {
		onClose?: () => void;
		title?: string;
		children?: ReactNode;
		footer?: ReactNode;
		pinned?: ReactNode;
	}) => {
		/* Each pass starts a fresh record, so the assertions read the LAST pass
		 * (the sheet re-renders as the read lands and the clock ticks). Its
		 * children render after this function returns. */
		host.title = title ?? "";
		host.onClose = onClose ?? null;
		host.texts = [];
		host.classes = [];
		host.presses.clear();
		host.roles.clear();
		host.states.clear();
		host.styles.clear();
		host.disabled.clear();
		host.hints.clear();
		host.marked.clear();
		host.named.clear();
		host.described.clear();
		host.drawn = [];
		host.labels.clear();
		host.inputs.clear();
		host.pressLabels.clear();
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
	/* The read and local pairing read resolve after the first commit. */
	await act(async () => {
		for (let i = 0; i < 16; i += 1) await Promise.resolve();
	});
};
/** Call a recorded `TextInput` prop, failing loudly when the field was not drawn. */
const call = (
	field: Record<string, unknown> | undefined,
	prop: string,
	...args: unknown[]
): void => {
	const handler = field?.[prop];
	if (typeof handler !== "function")
		throw new Error(`field has no ${prop} handler`);
	handler(...args);
};
const press = (id: string) =>
	act(async () => {
		host.presses.get(id)?.();
		for (let i = 0; i < 16; i += 1) await Promise.resolve();
	});
const at = (text: string): number => host.texts.indexOf(text);
/** Decline and Dismiss… live behind the Send bar's `⋯` (spec §4). */
const pressMore = () => press(CONTROL.askMore);
const pressDecline = async () => {
	await pressMore();
	await press(CONTROL.askDecline);
};

beforeEach(() => {
	vi.clearAllMocks();
	/* A test that scripted the relay's answer must not leak it into the next. */
	command.mockReset();
	command.mockImplementation(async () => ({ ok: true }));
	host.scale = 1;
	host.windowHeight = 844;
	host.os = "ios";
	host.keyboardVisible = false;
	host.toasts = [];
	host.clipboard = [];
	host.expanded.clear();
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

describe("the footer (the Send bar, PR 2c)", () => {
	it("is ONE row: Send and a ⋯ beside it, whatever the text size", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.texts).toContain(t("mobile.asks.send_answer"));
		expect(host.presses.has(CONTROL.askMore)).toBe(true);
		expect(host.labels.get(CONTROL.askMore)).toBe(
			t("mobile.asks.more_actions"),
		);
		/* Closed: nothing of Decline / Dismiss… is drawn yet. */
		expect(host.presses.has(CONTROL.askDecline)).toBe(false);
		host.scale = 2;
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.presses.has(CONTROL.askMore)).toBe(true);
	});

	it("says why Send is grey, and keeps Dismiss… behind the ⋯", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.disabled.get(CONTROL.askRespond)).toBe(true);
		expect(host.texts).toContain(t("mobile.asks.progress.pick_or_type"));
		await pressMore();
		expect(host.texts).toContain(t("mobile.asks.decline"));
		expect(host.texts).toContain(t("mobile.asks.dismiss_open"));
		expect(host.presses.has(CONTROL.askDismiss)).toBe(true);
	});

	it("keeps Decline and Dismiss… reachable while the keyboard is up (frames 27a/27b)", async () => {
		host.keyboardVisible = true;
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.presses.has(CONTROL.askMore)).toBe(true);
		await pressMore();
		expect(host.texts).toContain(t("mobile.asks.dismiss_open"));
		expect(host.presses.has(CONTROL.askDismiss)).toBe(true);
	});

	it("asks why before a waiting ask is dismissed, and sends the reason", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		await pressMore();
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
		await pressMore();
		await press(CONTROL.askDismiss);
		const confirmDismiss = host.presses.get(askDismissReasonId("moot"));
		expect(confirmDismiss).toEqual(expect.any(Function));
		active = false;
		await act(async () => confirmDismiss?.());
		expect(command).not.toHaveBeenCalled();
	});

	it("lets a lapsed ask be answered late and dismissed at once, with no reason and no Decline", async () => {
		const lapsed = ask({ ask_id: "T", status: "timed_out" });
		await render([lapsed], { initialOpenAsk: "T" });
		expect(host.texts).toContain(t("mobile.asks.send_late"));
		expect(host.texts).toContain(t("mobile.asks.dismiss"));
		expect(host.presses.has(CONTROL.askMore)).toBe(false);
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
		/* A timed-out ask can still be sent late: not "All caught up" (D1), and
		 *  still no count of timed-out asks. */
		expect(host.title).toBe(t("mobile.asks.title_fallback"));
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
		/* The lapsed card: Send late and Dismiss, no arrows, no Decline. */
		expect(host.texts).toContain(t("mobile.asks.dismiss"));
		expect(host.texts).toContain(t("mobile.asks.send_late"));
		expect(host.presses.has(CONTROL.askDecline)).toBe(false);
		expect(host.presses.has(CONTROL.askStepNext)).toBe(false);
		expect(host.texts).toContain(t("mobile.asks.queue.timed_out"));
	});

	it("opens a timed-out-only queue on the list", async () => {
		await render([ask({ ask_id: "T", status: "timed_out" })]);
		expect(host.title).toBe(t("mobile.asks.title_fallback"));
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
				/* `counted: true` proof outcome: the normal SENT_HOLD_MS advance and
				 * caught-up auto-close path (an uncounted `counted: false` answer
				 * intentionally HOLDS instead of auto-advancing — covered in
				 * `asks-sheet.proof.test.tsx`). */
				return {
					ok: true,
					answer_proof: { counted: true, surface: "phone", reason: "ok" },
				};
			}) as never);
		};

		it("never calls the answer just sent a kept draft while the hold stands", async () => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			const rows = [
				ask({ ask_id: "ONLY", expires_at: Date.now() + 12 * 60_000 }),
			];
			live(rows);
			draftFor("ONLY");
			await render(rows);
			await press(CONTROL.askRespond);
			/* The re-read now says answered, and the draft state still holds the
			 *  answer that went: only the sheet's own `settled` memory tells the card
			 *  it is the receipt (status alone would read `kept`). */
			expect(host.texts).not.toContain(t("mobile.asks.kept_note"));
			expect(host.presses.has(CONTROL.askCopyAnswer)).toBe(false);
		});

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
			await pressDecline();
			expect(host.texts).toContain("Question of SECOND?");
			expect(host.texts).not.toContain(
				t("mobile.asks.queue.sent", { done: 1, total: 2 }),
			);
			/* The move-on cue (PR 2b's follow-up): neutral, and it names where. */
			expect(host.texts).toContain(
				t("mobile.asks.queue.declined_next", { id: "SECOND" }),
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
			/* `counted: true` keeps the standard post-send advance/close cadence. */
			return {
				ok: true,
				answer_proof: { counted: true, surface: "phone", reason: "ok" },
			};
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
			for (let i = 0; i < 16; i += 1) await Promise.resolve();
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
		await pressDecline();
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

/* ------------------------------------------------------------------------
 * PR 2c: the answer card and its states (spec §4 and §5; the operator's rulings
 * of 2026-12-17: late answers, one vocabulary, a kept draft).
 * ---------------------------------------------------------------------- */
describe("the answer card and its states (ask revamp PR 2c)", () => {
	const QUESTIONS_3 = [
		{
			id: "q1",
			question: "Which branch?",
			options: [{ label: "main" }, { label: "next" }],
			multi: false,
			secret: false,
		},
		{
			id: "q2",
			question: "Which tests?",
			options: [{ label: "unit" }, { label: "all" }],
			multi: true,
			secret: false,
		},
		{
			id: "q3",
			question: "Anything else?",
			options: [],
			multi: false,
			secret: false,
		},
	];
	const keep = (
		id: string,
		record: {
			answers?: Record<string, string[]>;
			others?: Record<string, { open: boolean; text: string }>;
			skipped?: string[];
		},
	) =>
		writeAskDraft(
			askDraftKey("s1", id),
			{
				answers: record.answers ?? {},
				others: record.others ?? {},
				skipped: record.skipped ?? [],
			},
			new Set(),
		);
	const typed = { open: true, text: "ship it on Friday" };

	describe("one state vocabulary", () => {
		it("says every state in the same words, icon and ink everywhere in the sheet", async () => {
			const now = Date.now();
			const rows = [
				ask({ ask_id: "a-0001", expires_at: now + 41 * 60_000 + 5_000 }),
				ask({ ask_id: "a-0002", status: "timed_out" }),
				ask({ ask_id: "a-0003", status: "answered", delivered: true }),
				ask({ ask_id: "a-0004", status: "answered", delivered: false }),
				ask({
					ask_id: "a-0005",
					status: "answered",
					delivered: true,
					answered_by: { surface: "desktop" },
				} as never),
				ask({
					ask_id: "a-0006",
					status: "answered",
					delivered: true,
					answered_by: { surface: "tui" },
				} as never),
				ask({
					ask_id: "a-0007",
					status: "answered",
					delivered: true,
					answered_by: { surface: "remote" },
				} as never),
				ask({ ask_id: "a-0008", status: "late", delivered: true }),
				ask({ ask_id: "a-0009", status: "declined" }),
				ask({ ask_id: "a-0010", status: "dismissed" }),
				ask({ ask_id: "a-0011", status: "withdrawn" }),
				ask({ ask_id: "a-0012", status: "expired" }),
				ask({ ask_id: "a-0013", status: "from_the_future" as never }),
			];
			await render(rows);
			await press(CONTROL.askViewList);
			for (const words of [
				t("mobile.asks.state.open_in", { duration: "41 m" }),
				t("mobile.asks.state.timed_out"),
				t("mobile.asks.state.answered"),
				t("mobile.asks.state.delivering"),
				t("mobile.asks.state.answered_desktop"),
				t("mobile.asks.state.answered_terminal"),
				t("mobile.asks.state.answered_remote"),
				t("mobile.asks.state.late"),
				t("mobile.asks.state.declined"),
				t("mobile.asks.state.dismissed"),
				t("mobile.asks.state.withdrawn"),
				t("mobile.asks.state.expired"),
				t("mobile.asks.state.unknown", { status: "from the future" }),
			]) {
				expect(host.texts).toContain(words);
			}
		});

		it("draws the open card's line with the same words as its row, in a polite status region", async () => {
			await render(
				[
					ask({
						ask_id: "a-3f07",
						expires_at: Date.now() + 41 * 60_000 + 5_000,
					}),
				],
				{
					initialOpenAsk: "a-3f07",
				},
			);
			expect(host.texts).toContain(
				t("mobile.asks.state.open_in", { duration: "41 m" }),
			);
			expect(host.roles.get("ask-row-a-3f07")).toBeUndefined();
		});
	});

	describe("a timed-out ask can still be answered, and is then LATE", () => {
		const lapsed = () =>
			ask({
				ask_id: "a-9a2c",
				status: "timed_out",
				questions: [QUESTIONS_3[0]],
			} as never);

		it("offers Send late, disabled until answered, and says the agent has gone ahead", async () => {
			await render([lapsed()], { initialOpenAsk: "a-9a2c" });
			expect(host.texts).toContain(t("mobile.asks.send_late"));
			expect(host.texts).toContain(t("mobile.asks.late_note"));
			expect(host.disabled.get(CONTROL.askRespond)).toBe(true);
			expect(host.presses.has(CONTROL.askDecline)).toBe(false);
		});

		it("sends the answer through ask_respond, stays on the card and reads LATE", async () => {
			const current = [lapsed()];
			command.mockImplementation((async (
				_session: string,
				body: { ask_id: string },
			) => {
				current[0] = {
					...current[0],
					status: "late",
					delivered: true,
				} as PendingAsk;
				return { ok: true, ...body };
			}) as never);
			keep("a-9a2c", { answers: { q1: ["main"] } });
			await render([], {
				initialOpenAsk: "a-9a2c",
				read: async () => ({ asks: [...current] }),
			});
			expect(host.disabled.get(CONTROL.askRespond)).toBe(false);
			await press(CONTROL.askRespond);
			expect(command).toHaveBeenCalledWith("s1", {
				op: "ask_respond",
				ask_id: "a-9a2c",
				answers: { q1: ["main"] },
			});
			await act(async () => undefined);
			expect(host.texts).toContain(t("mobile.asks.state.late"));
			/* Not a send in the walk: no green "Sent" line, no move on. */
			expect(host.texts).not.toContain(
				t("mobile.asks.queue.sent", { done: 1, total: 1 }),
			);
			/* And nothing left to press twice. */
			expect(host.presses.has(CONTROL.askRespond)).toBe(false);
			/* The draft WENT to the agent: the card is the receipt, never "kept". */
			expect(host.texts).not.toContain(t("mobile.asks.kept_note"));
			expect(host.presses.has(CONTROL.askCopyAnswer)).toBe(false);
		});

		it("keeps what was typed on a card that timed out under the reader, with Copy my answer", async () => {
			keep("a-9a2c", { answers: { q1: ["next"] } });
			await render([lapsed()], { initialOpenAsk: "a-9a2c" });
			expect(host.texts).toContain(t("mobile.asks.kept_note"));
			expect(host.texts).toContain(t("mobile.asks.send_late"));
			expect(host.texts).toContain(t("mobile.asks.copy_answer"));
			expect(host.texts).toContain(t("mobile.asks.dismiss"));
			await press(CONTROL.askCopyAnswer);
			expect(host.toasts).toContain(t("mobile.asks.answer_copied"));
		});
	});

	describe("a draft is kept when the ask is over", () => {
		it("keeps it on a withdrawn ask, read-only, with Copy my answer and no Send", async () => {
			keep("a-3f07", { answers: { q1: ["Option of a-3f07"] } });
			await render([ask({ ask_id: "a-3f07", status: "withdrawn" })], {
				initialOpenAsk: "a-3f07",
			});
			expect(host.texts).toContain(t("mobile.asks.state.withdrawn"));
			expect(host.texts).toContain(t("mobile.asks.kept_note"));
			expect(host.texts).toContain("Option of a-3f07");
			expect(host.presses.has(CONTROL.askRespond)).toBe(false);
			expect(host.presses.has(CONTROL.askDecline)).toBe(false);
			expect(host.presses.has(CONTROL.askCopyAnswer)).toBe(true);
			await press(CONTROL.askCopyAnswer);
			expect(host.toasts).toEqual([t("mobile.asks.answer_copied")]);
		});

		it("keeps it on an ask answered on the desktop, and says where", async () => {
			keep("a-3f07", { others: { q1: typed } });
			await render(
				[
					ask({
						ask_id: "a-3f07",
						status: "answered",
						delivered: true,
						answered_by: { surface: "desktop" },
					} as never),
				],
				{ initialOpenAsk: "a-3f07" },
			);
			expect(host.texts).toContain(t("mobile.asks.state.answered_desktop"));
			expect(host.texts).toContain(t("mobile.asks.kept_note"));
			expect(host.presses.has(CONTROL.askRespond)).toBe(false);
		});

		it("draws no kept note when nothing was typed", async () => {
			await render([ask({ ask_id: "a-3f07", status: "withdrawn" })], {
				initialOpenAsk: "a-3f07",
			});
			expect(host.texts).not.toContain(t("mobile.asks.kept_note"));
			expect(host.presses.has(CONTROL.askCopyAnswer)).toBe(false);
		});

		it("keeps the draft in the store while the row is listed, and not after it leaves", async () => {
			const { readAskDraft } = await import("@/features/session/ask-drafts");
			keep("a-3f07", { answers: { q1: ["Option of a-3f07"] } });
			const rows = [ask({ ask_id: "a-3f07", status: "withdrawn" })];
			await render(rows, { initialOpenAsk: "a-3f07" });
			expect(readAskDraft(askDraftKey("s1", "a-3f07"))).not.toBeNull();
			rows.length = 0;
			await render(rows);
			await act(async () => undefined);
			expect(readAskDraft(askDraftKey("s1", "a-3f07"))).toBeNull();
		});
	});

	describe("a refused answer says it in plain words and names the surface", () => {
		const open = () => ask({ ask_id: "a-3f07" });
		const refuse = (message: string) =>
			command.mockRejectedValue(
				new RelayError("rejected", message, {
					status: 409,
					serverError: message,
				}),
			);

		it("names the desktop when it answered first, never the computer's sentence", async () => {
			const current = [open()];
			refuse("already answered by desktop.");
			keep("a-3f07", { answers: { q1: ["Option of a-3f07"] } });
			await render([], {
				initialOpenAsk: "a-3f07",
				read: async () => ({ asks: [...current] }),
			});
			current[0] = {
				...current[0],
				status: "answered",
				delivered: true,
				answered_by: { surface: "desktop" },
			} as PendingAsk;
			await press(CONTROL.askRespond);
			await act(async () => undefined);
			/* The strip names the surface; no second red line repeats it (D5). */
			expect(host.texts).toContain(t("mobile.asks.state.answered_desktop"));
			expect(host.texts.join("\n")).not.toContain(
				"already answered by desktop.",
			);
			expect(host.texts.join("\n")).not.toContain("Not sent.");
			/* The reader's own words stay, now under the kept note. */
			expect(host.texts).toContain(t("mobile.asks.kept_note"));
		});

		it("says the agent no longer needs an answer when it was withdrawn", async () => {
			const current = [open()];
			refuse(
				"the agent withdrew this question — if you have an answer, send it as a chat message.",
			);
			keep("a-3f07", { answers: { q1: ["Option of a-3f07"] } });
			await render([], {
				initialOpenAsk: "a-3f07",
				read: async () => ({ asks: [...current] }),
			});
			current[0] = { ...current[0], status: "withdrawn" } as PendingAsk;
			await press(CONTROL.askRespond);
			await act(async () => undefined);
			expect(host.texts).toContain(t("mobile.asks.state.withdrawn"));
			expect(host.texts.join("\n")).not.toContain("withdrew this question");
		});

		it("reads a refused Decline and a refused Dismiss the same way, never the raw sentence", async () => {
			const raw = "raw server sentence 4091";
			const current = [open()];
			refuse(raw);
			await render([], {
				initialOpenAsk: "a-3f07",
				read: async () => ({ asks: [...current] }),
			});
			current[0] = { ...current[0], status: "withdrawn" } as PendingAsk;
			await pressDecline();
			await act(async () => undefined);
			expect(host.texts).toContain(t("mobile.asks.state.withdrawn"));
			expect(host.texts.join("\n")).not.toContain(raw);
		});

		it("reads a refused Dismiss of a lapsed ask in plain words too", async () => {
			const raw = "raw server sentence 4091";
			refuse(raw);
			const lapsed = [ask({ ask_id: "a-9a2c", status: "timed_out" })];
			await render([], {
				initialOpenAsk: "a-9a2c",
				read: async () => ({ asks: [...lapsed] }),
			});
			await press(CONTROL.askDismiss);
			await act(async () => undefined);
			expect(host.texts.join("\n")).not.toContain(raw);
			expect(host.texts).toContain(t("mobile.asks.refused_open"));
		});

		it("says it was not sent, offline, when nothing reached the computer, and allows a retry", async () => {
			command.mockRejectedValueOnce(new Error("Network request failed"));
			keep("a-3f07", { answers: { q1: ["Option of a-3f07"] } });
			await render([open()], { initialOpenAsk: "a-3f07" });
			await press(CONTROL.askRespond);
			await act(async () => undefined);
			expect(host.texts).toContain(t("mobile.asks.state.not_sent"));
			expect(host.texts.join("\n")).not.toContain("Network request failed");
			command.mockResolvedValue({ ok: true } as never);
			await press(CONTROL.askRespond);
			expect(command).toHaveBeenCalledTimes(2);
		});

		it("says it plainly when the ask still reads open and the computer said no", async () => {
			refuse("something the app cannot name");
			keep("a-3f07", { answers: { q1: ["Option of a-3f07"] } });
			await render([open()], { initialOpenAsk: "a-3f07" });
			await press(CONTROL.askRespond);
			await act(async () => undefined);
			expect(host.texts).toContain(t("mobile.asks.refused_open"));
			expect(host.texts.join("\n")).not.toContain("cannot name");
		});
	});

	describe("a secret is never kept, copied or shown again (review M1)", () => {
		const SECRET_Q = {
			id: "k",
			question: "API key?",
			options: [],
			multi: false,
			secret: true,
		};
		const secretAsk = (status: string) =>
			ask({ ask_id: "a-3f07", status, questions: [SECRET_Q] } as never);
		const typeSecret = async () => {
			await render([secretAsk("open")], { initialOpenAsk: "a-3f07" });
			await act(async () =>
				call(
					host.inputs.get(askAnswerFieldId("k")),
					"onChangeText",
					"swordfish-1",
				),
			);
		};

		it("says nothing is kept and offers no Copy when a secret ask times out", async () => {
			await typeSecret();
			await render([secretAsk("timed_out")], { initialOpenAsk: "a-3f07" });
			await act(async () => undefined);
			expect(host.texts).not.toContain(t("mobile.asks.kept_note"));
			expect(host.presses.has(CONTROL.askCopyAnswer)).toBe(false);
			/* Still sendable late, with what the sheet holds in memory. */
			expect(host.texts).toContain(t("mobile.asks.send_late"));
			expect(host.texts).toContain(t("mobile.asks.late_note"));
			expect(host.clipboard).toEqual([]);
			expect(host.texts.join("\n")).not.toContain("swordfish-1");
		});

		it("draws only the state when a secret ask is withdrawn, and never touches the clipboard", async () => {
			await typeSecret();
			await render([secretAsk("withdrawn")], { initialOpenAsk: "a-3f07" });
			await act(async () => undefined);
			expect(host.texts).toContain(t("mobile.asks.state.withdrawn"));
			expect(host.texts).not.toContain(t("mobile.asks.kept_note"));
			expect(host.presses.has(CONTROL.askCopyAnswer)).toBe(false);
			expect(host.inputs.has(askAnswerFieldId("k"))).toBe(false);
			expect(host.clipboard).toEqual([]);
			expect(host.texts.join("\n")).not.toContain("swordfish-1");
		});

		it("copies only the typed, non-secret answers of a mixed ask, and draws no secret field", async () => {
			keep("a-3f07", { answers: { q3: ["ship it on Friday"] } });
			await render(
				[
					ask({
						ask_id: "a-3f07",
						status: "withdrawn",
						questions: [SECRET_Q, QUESTIONS_3[2]],
					} as never),
				],
				{ initialOpenAsk: "a-3f07" },
			);
			expect(host.texts).toContain(t("mobile.asks.kept_note"));
			expect(host.inputs.has(askAnswerFieldId("k"))).toBe(false);
			await press(CONTROL.askCopyAnswer);
			/* The clipboard module loads on use: let that import settle. */
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(host.clipboard).toHaveLength(1);
			expect(host.clipboard[0]).toContain("ship it on Friday");
			expect(host.clipboard[0]).not.toContain("API key");
		});
	});

	describe("the ⋯ menu (review minors)", () => {
		const three = () =>
			ask({ ask_id: "a-3f07", questions: QUESTIONS_3 } as never);

		it("is announced as expanded or collapsed, and its rows are menu items", async () => {
			await render([OPEN], { initialOpenAsk: "A" });
			expect(host.expanded.get(CONTROL.askMore)).toBe(false);
			await pressMore();
			expect(host.expanded.get(CONTROL.askMore)).toBe(true);
			expect(host.roles.get(CONTROL.askDecline)).toBe("menuitem");
		});

		it("closes on back / Escape before the sheet does, and on a touch outside it", async () => {
			const onClose = vi.fn();
			await render([OPEN], { initialOpenAsk: "A", onClose });
			await pressMore();
			expect(host.presses.has(CONTROL.askDecline)).toBe(true);
			await act(async () => host.onClose?.());
			expect(onClose).not.toHaveBeenCalled();
			expect(host.presses.has(CONTROL.askDecline)).toBe(false);
			await act(async () => host.onClose?.());
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("is not open again on an ask the reader stepped away from and came back to", async () => {
			const rows = [
				ask({ ask_id: "a-3f07", expires_at: Date.now() + 10 * 60_000 }),
				ask({ ask_id: "a-9a2c", expires_at: Date.now() + 41 * 60_000 }),
			];
			await render(rows, { initialOpenAsk: "a-3f07" });
			await pressMore();
			await press(CONTROL.askStepNext);
			await press(CONTROL.askStepPrev);
			expect(host.presses.has(CONTROL.askDecline)).toBe(false);
			expect(host.expanded.get(CONTROL.askMore)).toBe(false);
		});

		it("names the question its Skip skips, and skips the one being edited", async () => {
			host.keyboardVisible = true;
			await render([three()], { initialOpenAsk: "a-3f07" });
			await act(async () =>
				call(host.inputs.get(askAnswerFieldId("q3")), "onFocus"),
			);
			await pressMore();
			expect(host.texts).toContain(
				t("mobile.asks.question_of", { number: 3, total: 3 }),
			);
			await press(CONTROL.askMenuSkip);
			await act(async () => undefined);
			/* Three unanswered became two, and the one that went is the third (the one
			 *  being edited), not the first: its in-card link now offers to undo. */
			expect(host.texts).toContain(t("mobile.asks.send_more", { count: 2 }));
			expect(host.texts).toContain(t("mobile.asks.unskip"));
		});
	});

	describe("a late card, in order (designer D2, N3)", () => {
		const lapsed = () => ask({ ask_id: "a-3f07", status: "timed_out" });

		it("tints the state strip, and says it can still be sent beside the kept note", async () => {
			keep("a-3f07", { answers: { q1: ["Option of a-3f07"] } });
			await render([lapsed()], { initialOpenAsk: "a-3f07" });
			expect(host.classes.join(" ")).toContain("bg-warning-wash");
			expect(host.texts).toContain(t("mobile.asks.kept_note"));
			expect(host.texts).toContain(t("mobile.asks.late_note"));
		});

		it("gives a late card with nothing chosen the reason Send late is grey", async () => {
			await render([lapsed()], { initialOpenAsk: "a-3f07" });
			expect(host.disabled.get(CONTROL.askRespond)).toBe(true);
			expect(host.texts).toContain(t("mobile.asks.progress.pick_or_type"));
		});
	});

	describe("the pinned question title (caret fix 420e5725)", () => {
		it("rides in the footer, after the body's own copy of the title", async () => {
			host.keyboardVisible = true;
			await render(
				[ask({ ask_id: "a-3f07", questions: QUESTIONS_3 } as never)],
				{ initialOpenAsk: "a-3f07" },
			);
			await act(async () =>
				call(host.inputs.get(askAnswerFieldId("q3")), "onFocus"),
			);
			const body = host.texts.indexOf("Anything else?");
			const pinned = host.texts.indexOf(
				t("mobile.asks.question_of", { number: 3, total: 3 }),
			);
			expect(pinned).toBeGreaterThan(body);
			expect(host.texts.lastIndexOf("Anything else?")).toBeGreaterThan(pinned);
		});
	});

	describe("the Send bar", () => {
		const three = () =>
			ask({ ask_id: "a-3f07", questions: QUESTIONS_3 } as never);

		it("says why Send is grey: Answer N more to send, then Send answers", async () => {
			keep("a-3f07", { answers: { q1: ["main"] } });
			await render([three()], { initialOpenAsk: "a-3f07" });
			expect(host.texts).toContain(t("mobile.asks.send_more", { count: 2 }));
			expect(host.disabled.get(CONTROL.askRespond)).toBe(true);
		});

		it("reads Send answers, enabled, once every question is answered", async () => {
			keep("a-3f07", {
				answers: { q1: ["main"], q2: ["unit"], q3: ["fine"] },
			});
			await render([three()], { initialOpenAsk: "a-3f07" });
			expect(host.texts).toContain(t("mobile.asks.send_answers"));
			expect(host.disabled.get(CONTROL.askRespond)).toBe(false);
		});

		it("shows N of M answered under the bar for several questions", async () => {
			keep("a-3f07", { answers: { q1: ["main"], q2: ["unit"] } });
			await render([three()], { initialOpenAsk: "a-3f07" });
			expect(host.texts).toContain(
				t("mobile.asks.progress.tally", { answered: 2, total: 3 }),
			);
		});

		it("puts Skip in the ⋯ menu for the question that is not answered, and skipping counts", async () => {
			keep("a-3f07", { answers: { q1: ["main"], q2: ["unit"] } });
			await render([three()], { initialOpenAsk: "a-3f07" });
			await pressMore();
			expect(host.texts).toContain(t("mobile.asks.skip"));
			await press(CONTROL.askMenuSkip);
			expect(host.texts).toContain(t("mobile.asks.send_answers"));
			expect(host.disabled.get(CONTROL.askRespond)).toBe(false);
		});

		it("sends the whole map with the late flag absent for a waiting ask", async () => {
			keep("a-3f07", { answers: { q1: ["main"], q2: ["unit"], q3: ["fine"] } });
			await render([three()], { initialOpenAsk: "a-3f07" });
			await press(CONTROL.askRespond);
			expect(command).toHaveBeenCalledWith("s1", {
				op: "ask_respond",
				ask_id: "a-3f07",
				answers: { q1: ["main"], q2: ["unit"], q3: ["fine"] },
			});
		});
	});

	describe("with the keyboard up", () => {
		const three = () =>
			ask({ ask_id: "a-3f07", questions: QUESTIONS_3 } as never);
		const focus = (questionId: string) =>
			act(async () =>
				call(host.inputs.get(askAnswerFieldId(questionId)), "onFocus"),
			);

		it("folds the finished questions to chips, keeps the one being edited, and pins its title", async () => {
			host.keyboardVisible = true;
			keep("a-3f07", { answers: { q1: ["main"], q2: ["unit", "all"] } });
			await render([three()], { initialOpenAsk: "a-3f07" });
			await focus("q3");
			expect(host.presses.has(askSummaryChipId("q1"))).toBe(true);
			expect(host.presses.has(askSummaryChipId("q2"))).toBe(true);
			expect(host.texts).toContain(
				t("mobile.asks.summary.chip", { number: 1, answer: "main" }),
			);
			expect(host.texts).toContain(
				t("mobile.asks.summary.chip", { number: 2, answer: "unit, all" }),
			);
			/* The sticky title, and the field itself. */
			expect(host.texts).toContain(
				t("mobile.asks.question_of", { number: 3, total: 3 }),
			);
			expect(host.inputs.has(askAnswerFieldId("q3"))).toBe(true);
			/* The Send bar is still there, Dismiss… behind its ⋯. */
			expect(host.presses.has(CONTROL.askMore)).toBe(true);
		});

		it("opens a question again from its chip", async () => {
			host.keyboardVisible = true;
			keep("a-3f07", { answers: { q1: ["main"], q2: ["unit"] } });
			await render([three()], { initialOpenAsk: "a-3f07" });
			await focus("q3");
			await press(askSummaryChipId("q1"));
			expect(host.presses.has(askSummaryChipId("q1"))).toBe(false);
			expect(host.presses.has(askSummaryChipId("q2"))).toBe(true);
		});

		it("folds nothing with the keyboard down, or for a single question", async () => {
			keep("a-3f07", { answers: { q1: ["main"], q2: ["unit"] } });
			await render([three()], { initialOpenAsk: "a-3f07" });
			expect(host.presses.has(askSummaryChipId("q1"))).toBe(false);
			host.keyboardVisible = true;
			await render([ask({ ask_id: "a-9a2c" })], { initialOpenAsk: "a-9a2c" });
			expect(host.presses.size).toBeGreaterThan(0);
			expect(
				[...host.presses.keys()].some((id) =>
					id.startsWith("ask-summary-chip"),
				),
			).toBe(false);
		});

		it("never shows a secret's value in its chip", async () => {
			host.keyboardVisible = true;
			const rows = [
				ask({
					ask_id: "a-3f07",
					questions: [
						{
							id: "k",
							question: "API key?",
							options: [],
							multi: false,
							secret: true,
						},
						QUESTIONS_3[2],
					],
				} as never),
			];
			await render(rows, { initialOpenAsk: "a-3f07" });
			await act(async () =>
				call(
					host.inputs.get(askAnswerFieldId("k")),
					"onChangeText",
					"swordfish-1",
				),
			);
			await focus("q3");
			expect(host.texts.join("\n")).not.toContain("swordfish-1");
			expect(host.texts).toContain(
				t("mobile.asks.summary.chip", { number: 1, answer: "••••" }),
			);
		});

		it("shrinks the new-question strip to one line, still one tap to Show", async () => {
			host.keyboardVisible = true;
			const rows = [ask({ ask_id: "a-3f07" })];
			await render(rows, { initialOpenAsk: "a-3f07" });
			noteAskArrivals(["a-9a2c"]);
			rows.push(ask({ ask_id: "a-9a2c", urgent: true, created_at: 5_000 }));
			await render(rows, { initialOpenAsk: "a-3f07" });
			await act(async () => undefined);
			/* The compact strip is itself the button (a pressable chip). */
			expect(host.presses.has(SURFACE.asksSheetArrived)).toBe(true);
			expect(host.presses.has(CONTROL.askNewShow)).toBe(false);
		});
	});

	describe("the Other answer", () => {
		const choice = () =>
			ask({
				ask_id: "a-3f07",
				questions: [{ ...QUESTIONS_3[0], recommended: 0 }],
			} as never);

		it("draws the field before it is selected, and typing in it selects Other", async () => {
			await render([choice()], { initialOpenAsk: "a-3f07" });
			const field = host.inputs.get(askOtherFieldId("q1"));
			expect(field).toBeDefined();
			expect(host.states.get(askOtherId("q1"))).toMatchObject({
				selected: false,
			});
			await act(async () => call(field, "onChangeText", "something else"));
			expect(host.states.get(askOtherId("q1"))).toMatchObject({
				selected: true,
			});
			expect(host.disabled.get(CONTROL.askRespond)).toBe(false);
		});

		it("is multiline: Return adds a line, the keyboard toolbar carries Done, five lines then it scrolls", async () => {
			await render([choice()], { initialOpenAsk: "a-3f07" });
			const field = host.inputs.get(askOtherFieldId("q1"));
			expect(field?.multiline).toBe(true);
			expect(field?.submitBehavior).toBe("newline");
			expect(field?.inputAccessoryViewID).toBe("ask-answer-done-bar");
			const style = field?.style as { lineHeight: number; maxHeight: number };
			/* Five lines plus the field's own 16 pt of padding. */
			expect(style.maxHeight).toBe(style.lineHeight * 5 + 16);
		});

		it("tags the recommended option", async () => {
			await render([choice()], { initialOpenAsk: "a-3f07" });
			expect(host.texts).toContain(t("mobile.asks.recommended_tag"));
		});
	});

	describe("a secret answer", () => {
		const secret = () =>
			ask({
				ask_id: "a-3f07",
				questions: [
					{
						id: "k",
						question: "API key?",
						options: [],
						multi: false,
						secret: true,
					},
				],
			} as never);

		it("is masked until the eye is pressed, labelled for the action, with the lock note and no Other row", async () => {
			await render([secret()], { initialOpenAsk: "a-3f07" });
			const field = () => host.inputs.get(askAnswerFieldId("k"));
			expect(field()?.secureTextEntry).toBe(true);
			expect(host.pressLabels.get(CONTROL.askSecretToggle)).toBe(
				t("mobile.asks.secret_show"),
			);
			expect(host.texts).toContain(t("mobile.asks.secret_note"));
			expect(host.states.has(askOtherId("k"))).toBe(false);
			await press(CONTROL.askSecretToggle);
			expect(field()?.secureTextEntry).toBe(false);
			expect(host.pressLabels.get(CONTROL.askSecretToggle)).toBe(
				t("mobile.asks.secret_hide"),
			);
		});
	});

	describe("the move-on cue", () => {
		it("says Dismissed · Next after a dismissal moves on, in the neutral register", async () => {
			const rows = [
				ask({ ask_id: "a-3f07", expires_at: Date.now() + 10 * 60_000 }),
				ask({ ask_id: "a-9a2c", expires_at: Date.now() + 41 * 60_000 }),
			];
			await render(rows, { initialOpenAsk: "a-3f07" });
			await pressMore();
			await press(CONTROL.askDismiss);
			await press(askDismissReasonId("moot"));
			await act(async () => undefined);
			expect(host.texts).toContain(
				t("mobile.asks.queue.dismissed_next", { id: "a-9a2c" }),
			);
		});
	});
});

describe("an answer from this phone is not approval to delete or move files", () => {
	const FULL = t("mobile.asks.approval_notice");
	const SHORT = t("mobile.asks.approval_notice_short");
	const BRIEF = t("mobile.asks.approval_notice_brief");
	const shown = () => host.marked.get(SURFACE.asksSheetApprovalNotice);
	const question = (id: string, secret: boolean) => ({
		id,
		question: `Question ${id}?`,
		options: [],
		multi: false,
		secret,
	});

	it("says so directly above Send before anything is picked, and with Send to a screen reader", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.disabled.get(CONTROL.askRespond)).toBe(true);
		expect(shown()).toBe(FULL);
		/* Directly above: nothing is drawn between the line and Send. */
		expect(at(FULL)).toBe(at(t("mobile.asks.send_answer")) - 1);
		expect(host.hints.get(CONTROL.askRespond)).toBe(FULL);
	});

	it("stays on an answer that is ready and can still be changed", async () => {
		writeAskDraft(
			askDraftKey("s1", "A"),
			{ answers: { q1: ["Option of A"] }, others: {}, skipped: [] },
			new Set(),
		);
		await render([OPEN], { initialOpenAsk: "A" });
		expect(host.disabled.get(CONTROL.askRespond)).toBe(false);
		expect(shown()).toBe(FULL);
	});

	it("is on a timed-out ask, which can still be answered late", async () => {
		await render([ask({ ask_id: "L", status: "timed_out" })], {
			initialOpenAsk: "L",
		});
		expect(host.texts).toContain(t("mobile.asks.send_late"));
		expect(shown()).toBe(FULL);
	});

	it("is on an ask that mixes a secret with a question, and not on a secret-only one", async () => {
		await render(
			[
				ask({
					ask_id: "M",
					questions: [question("k", true), question("q", false)],
				} as never),
			],
			{ initialOpenAsk: "M" },
		);
		expect(shown()).toBe(FULL);
		await render(
			[ask({ ask_id: "K", questions: [question("k", true)] } as never)],
			{ initialOpenAsk: "K" },
		);
		expect(host.disabled.has(CONTROL.askRespond)).toBe(true);
		expect(shown()).toBeUndefined();
		expect(host.hints.get(CONTROL.askRespond)).toBeUndefined();
	});

	it.each([
		"answered",
		"declined",
		"dismissed",
		"withdrawn",
		"expired",
		"late",
	])("is absent on a settled or read-only ask (%s)", async (status) => {
		await render([ask({ ask_id: "S", status })], { initialOpenAsk: "S" });
		expect(host.texts).toContain("Question of S?");
		expect(shown()).toBeUndefined();
	});

	it("gives way to the dismissal reasons, where there is no Send", async () => {
		await render([OPEN], { initialOpenAsk: "A" });
		await pressMore();
		await press(CONTROL.askDismiss);
		expect(host.presses.has(askDismissReasonId("moot"))).toBe(true);
		expect(shown()).toBeUndefined();
	});

	it("keeps its full words over the keyboard at normal text on a 568 pt screen", async () => {
		host.windowHeight = 568;
		host.keyboardVisible = true;
		await render([OPEN], { initialOpenAsk: "A" });
		expect(shown()).toBe(FULL);
		expect(host.texts).toContain(t("mobile.asks.progress.pick_or_type"));
	});

	it("says it in fewer words where large text leaves no room, and Send still speaks it whole", async () => {
		host.windowHeight = 568;
		host.scale = 2;
		await render([OPEN], { initialOpenAsk: "A" });
		expect(shown()).toBe(SHORT);
		expect(host.hints.get(CONTROL.askRespond)).toBe(FULL);
		expect(host.texts).toContain(t("mobile.asks.progress.pick_or_type"));
		/* Typing there, the line that explains a grey Send makes way for the field. */
		host.keyboardVisible = true;
		await render([OPEN], { initialOpenAsk: "A" });
		expect(shown()).toBe(BRIEF);
		expect(host.hints.get(CONTROL.askRespond)).toBe(FULL);
		expect(host.texts).not.toContain(t("mobile.asks.progress.pick_or_type"));
	});

	/* The screens the notice was measured on: [height, text scale, keyboard up]. */
	const SIZES = [
		[568, 1, false],
		[568, 1, true],
		[568, 2, false],
		[568, 2, true],
		[844, 1, false],
		[844, 2, true],
	] as const;
	const renderAt = async ([
		height,
		scale,
		keyboard,
	]: (typeof SIZES)[number]) => {
		host.windowHeight = height;
		host.scale = scale;
		host.keyboardVisible = keyboard;
		await render([OPEN], { initialOpenAsk: "A" });
	};

	it("says where to approve at every size, the shortest included (design D1)", async () => {
		const seen = new Set<string | undefined>();
		for (const size of SIZES) {
			await renderAt(size);
			expect(shown()).toContain("on your computer");
			seen.add(shown());
		}
		expect(seen).toEqual(new Set([FULL, SHORT, BRIEF]));
	});

	it("describes Send with the whole sentence on the web at every size, menu open or closed (M1)", async () => {
		host.os = "web";
		const description = () =>
			host.named.get(host.described.get(CONTROL.askRespond) ?? "");
		for (const size of SIZES) {
			await renderAt(size);
			expect(description()).toBe(FULL);
			await pressMore();
			expect(host.expanded.get(CONTROL.askMore)).toBe(true);
			expect(description()).toBe(FULL);
			await pressMore();
		}
	});

	/* The footer is anchored at the bottom, so Send and `⋯` sit where the things
	 *  drawn from their row DOWN put them: the same list is the same place. */
	const fromSendDown = () =>
		host.drawn.slice(host.drawn.indexOf(CONTROL.askRespond));

	it("leaves Send and ⋯ where they are when ⋯ opens, at every size (M2)", async () => {
		for (const size of SIZES) {
			await renderAt(size);
			const closed = fromSendDown();
			expect(closed.slice(0, 2)).toEqual([CONTROL.askRespond, CONTROL.askMore]);
			await pressMore();
			expect(host.presses.has(CONTROL.askDecline)).toBe(true);
			expect(fromSendDown()).toEqual(closed);
			await pressMore();
			expect(fromSendDown()).toEqual(closed);
		}
	});

	it("sits between the open menu and Send, and leaves the menu alone only while Send is grey (D4)", async () => {
		await renderAt([568, 1, false]);
		await pressMore();
		const decline = host.drawn.indexOf(t("mobile.asks.decline"));
		expect(decline).toBeGreaterThan(-1);
		expect(host.drawn.indexOf(FULL)).toBeGreaterThan(decline);
		expect(host.drawn.indexOf(FULL)).toBe(
			host.drawn.indexOf(CONTROL.askRespond) - 1,
		);
		await pressMore();
		/* 320x568 at 200 %: no room for the menu, the notice and the line under Send. */
		await renderAt([568, 2, false]);
		expect(shown()).toBe(SHORT);
		await pressMore();
		expect(host.disabled.get(CONTROL.askRespond)).toBe(true);
		expect(shown()).toBeUndefined();
		await pressMore();
		writeAskDraft(
			askDraftKey("s1", "R"),
			{ answers: { q1: ["Option of R"] }, others: {}, skipped: [] },
			new Set(),
		);
		await render([ask({ ask_id: "R" })], { initialOpenAsk: "R" });
		await pressMore();
		expect(host.disabled.get(CONTROL.askRespond)).toBe(false);
		expect(shown()).toBe(BRIEF);
	});
});

describe("status changes are announced (PR 2c)", () => {
	it("announces a card that turns timed out while it is open, once", async () => {
		const { AccessibilityInfo } = await import("react-native");
		vi.useFakeTimers({
			toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"],
		});
		try {
			const current = [ask({ ask_id: "a-3f07" })];
			await render([], {
				initialOpenAsk: "a-3f07",
				read: async () => ({ asks: [...current] }),
			});
			expect(AccessibilityInfo.announceForAccessibility).not.toHaveBeenCalled();
			current[0] = { ...current[0], status: "timed_out" } as PendingAsk;
			await act(async () => {
				vi.advanceTimersByTime(21_000);
			});
			await act(async () => undefined);
			expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(
				t("mobile.asks.state.timed_out"),
			);
		} finally {
			vi.useRealTimers();
		}
	});
});
