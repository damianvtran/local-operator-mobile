import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Capabilities, PendingAsk, SessionProjection } from "@/contracts";
import type { AskPairingState } from "@/features/operator-pairing/ask-answer-proof";
import {
	askAnswerMessageBytes,
	readAskPairingState,
} from "@/features/operator-pairing/ask-answer-proof";
import { proofOutcomeNoticeKeys } from "@/features/session/ask-answer";
import {
	askDraftKey,
	forgetAskDrafts,
	writeAskDraft,
} from "@/features/session/ask-drafts";
import {
	CAUGHT_UP_CLOSE_MS,
	NEXT_LINE_MS,
	SENT_HOLD_MS,
} from "@/features/session/ask-queue";
import { resetAskSheetPresence } from "@/features/session/ask-sheet-presence";
import { sessions } from "@/features/session/runtime";
import { t } from "@/i18n";
import { relayErrorFromResponse } from "@/relay/errors";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, ROLE, SURFACE } from "@/ui/a11y";

/**
 * Mounted proof tests for `AsksSheet` (issue #583): real `AsksSheet` -> real
 * `deliverAskAnswer` / `askProofForecast` -> fake relay endpoints, with only
 * the Expo hardware/storage boundary (`signAskAnswerProof`,
 * `readAskPairingState`) mocked and leaf primitives recorded.
 */

vi.mock("react", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react")>();
	return { ...actual, memo: <T,>(component: T): T => component };
});

const host = vi.hoisted(() => ({
	texts: [] as string[],
	classes: [] as string[],
	presses: new Map<string, () => void>(),
	disabled: new Map<string, boolean>(),
	hints: new Map<string, string | undefined>(),
	marked: new Map<string, string>(),
	labels: new Map<string, string>(),
	inputs: new Map<string, Record<string, unknown>>(),
	textsBySlot: {} as Record<string, string[]>,
	footerClasses: [] as string[],
	viewProps: new Map<string, Record<string, unknown>>(),
	viewCounts: new Map<string, number>(),
	viewSlots: new Map<string, string>(),
	textLabels: [] as string[],
	textNodes: [] as Array<Record<string, unknown>>,
	pairing: "unpaired" as "paired" | "unpaired" | "key_lost",
	pairingImpl: null as null | (() => Promise<AskPairingState>),
	/** Set to make the hardware signer throw on the next attempt(s). */
	signError: null as unknown,
	os: "ios",
	scale: 1,
	windowHeight: 844,
	keyboardVisible: false,
	screenReader: false,
	reduceMotion: false,
	pan: null as null | {
		onPanResponderRelease: (e: unknown, g: { dx: number; dy: number }) => void;
	},
}));

vi.mock(
	"@/features/operator-pairing/ask-answer-proof",
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import("@/features/operator-pairing/ask-answer-proof")
			>();
		return {
			...actual,
			readAskPairingState: vi.fn(() =>
				host.pairingImpl ? host.pairingImpl() : Promise.resolve(host.pairing),
			),
			signAskAnswerProof: vi.fn(
				async (
					input: Parameters<
						typeof import("@/features/operator-pairing/ask-answer-proof").signAskAnswerProof
					>[0],
				) => {
					// Build the REAL canonical message bytes even at the mock edge so
					// a partial map or malformed challenge fails before "signing".
					askAnswerMessageBytes(input);
					if (host.signError !== null) throw host.signError;
					return {
						operator_sig: "3006020101020102",
						operator_key_id: "ab".repeat(16),
						operator_cert: "cert.payload.sig",
					};
				},
			),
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
vi.mock("@/state/ui-store", () => ({
	useUiStore: (
		select: (store: { showToast: (m: string) => void }) => unknown,
	) => select({ showToast: () => undefined }),
}));
vi.mock("expo-clipboard", () => ({
	setStringAsync: async () => true,
}));
const hostSlotContext = vi.hoisted(() => ({
	ctx: null as unknown as import("react").Context<string>,
}));

vi.mock("react-native", async () => {
	const { createContext, useContext } = await import("react");
	const SlotContext = createContext<string>("body");
	hostSlotContext.ctx = SlotContext;
	return {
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
		View: (props: {
			children?: ReactNode;
			testID?: string;
			className?: string;
		}) => {
			const slot = useContext(SlotContext);
			if (slot === "footer" && props.className)
				host.footerClasses.push(props.className);
			if (props.testID) {
				host.viewProps.set(props.testID, { ...props });
				host.viewCounts.set(
					props.testID,
					(host.viewCounts.get(props.testID) ?? 0) + 1,
				);
				host.viewSlots.set(props.testID, slot);
			}
			return props.children ?? null;
		},
		Text: (props: {
			children?: ReactNode;
			testID?: string;
			accessibilityLabel?: string;
			"aria-hidden"?: boolean;
			style?: unknown;
		}) => {
			const slot = useContext(SlotContext);
			host.textNodes.push({ ...props, slot });
			if (props.testID && typeof props.children === "string")
				host.marked.set(props.testID, props.children);
			if (props.accessibilityLabel)
				host.textLabels.push(props.accessibilityLabel);
			for (const child of Array.isArray(props.children)
				? props.children
				: [props.children]) {
				if (typeof child === "string") {
					host.texts.push(child);
					host.textsBySlot[slot] = [...(host.textsBySlot[slot] ?? []), child];
				}
			}
			return props.children ?? null;
		},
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
			disabled,
		}: {
			children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
			testID?: string;
			onPress?: () => void;
			disabled?: boolean;
		}) => {
			if (testID && onPress)
				host.presses.set(testID, disabled === true ? () => undefined : onPress);
			return (
				(typeof children === "function"
					? children({ pressed: false })
					: children) ?? null
			);
		},
	};
});
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "black",
	useReducedMotion: () => host.reduceMotion,
}));
vi.mock("@/ui/use-screen-reader", () => ({
	useScreenReaderEnabled: () => host.screenReader,
}));
vi.mock("@/ui/components/segmented", () => ({
	Segmented: ({
		options,
		onChange,
	}: {
		options: { value: string; label: string; testID: string }[];
		onChange: (value: string) => void;
	}) => {
		for (const option of options) {
			host.presses.set(option.testID, () => onChange(option.value));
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
	}: {
		label: string;
		onPress: () => void;
		testID: string;
		disabled?: boolean;
		accessibilityHint?: string;
	}) => {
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
	}: {
		onPress: () => void;
		testID: string;
		accessibilityLabel: string;
	}) => {
		host.presses.set(testID, onPress);
		host.labels.set(testID, accessibilityLabel);
		return null;
	},
}));
vi.mock("@/ui/components/sheet", () => ({
	Sheet: ({
		children,
		footer,
		pinned,
	}: {
		children?: ReactNode;
		footer?: ReactNode;
		pinned?: ReactNode;
	}) => {
		host.texts = [];
		host.textsBySlot = {};
		host.footerClasses = [];
		host.presses.clear();
		host.marked.clear();
		host.hints.clear();
		host.disabled.clear();
		host.viewProps.clear();
		host.viewCounts.clear();
		host.viewSlots.clear();
		host.textLabels = [];
		host.textNodes = [];
		const Ctx = hostSlotContext.ctx;
		return (
			<>
				<Ctx.Provider value="pinned">{pinned}</Ctx.Provider>
				<Ctx.Provider value="body">{children}</Ctx.Provider>
				<Ctx.Provider value="footer">{footer}</Ctx.Provider>
			</>
		);
	},
}));

const { AsksSheet } = await import("./asks-sheet");

const CAPS: Capabilities = {
	ask_answer_proof: { available: true, version: 1 },
};
const NO_CAPS: Capabilities = {};

const PROOF_REPLY = {
	ok: true,
	detail: "ok",
	answer_proof: { counted: true, surface: "phone", reason: "ok" },
};
const PLAIN_REPLY = {
	ok: true,
	detail: "ok",
	answer_proof: { counted: false, surface: "remote", reason: "unsigned" },
};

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
				question: `Delete files of ${patch.ask_id}?`,
				options: [{ label: "Approve" }, { label: "Keep" }],
				multi: false,
				secret: false,
				persist: false,
			},
		],
		...patch,
	}) as unknown as PendingAsk;

const command = vi.fn();
const operatorChallenge = vi.fn();
let dom: DomShim;
let root: ReturnType<typeof createRoot>;

type RenderOptions = {
	capabilities?: Capabilities;
	projectionAskProof?: { counts?: unknown; reason?: unknown } | null;
	frameRows?: PendingAsk[];
	initialOpenAsk?: string | null;
	visible?: boolean;
	onPairPhone?: () => void;
	onClose?: () => void;
	currentSessionId?: string;
	client?: unknown;
	read?: () => Promise<{ asks: PendingAsk[] }>;
};

const flushMicrotasks = async () => {
	for (let i = 0; i < 16; i += 1) await Promise.resolve();
};

const render = async (rows: PendingAsk[], opts: RenderOptions = {}) => {
	const client = opts.client ?? {
		asks: opts.read ?? (async () => ({ asks: [...rows] })),
		command,
		operatorChallenge,
	};
	const draw = (visible: boolean) =>
		root.render(
			<AsksSheet
				visible={visible}
				onClose={opts.onClose ?? (() => undefined)}
				client={client as never}
				currentSessionId={opts.currentSessionId ?? "s1"}
				initialOpenAsk={opts.initialOpenAsk ?? null}
				frameRows={opts.frameRows ?? null}
				capabilities={opts.capabilities ?? CAPS}
				projectionAskProof={opts.projectionAskProof}
				onPairPhone={opts.onPairPhone}
			/>,
		);
	await act(async () => draw(opts.visible ?? true));
	await act(async () => {
		if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
		else await new Promise((resolve) => setTimeout(resolve, 0));
		await flushMicrotasks();
	});
	return draw;
};

const press = async (id: string) => {
	await act(async () => {
		host.presses.get(id)?.();
		if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
		else await new Promise((resolve) => setTimeout(resolve, 0));
		await flushMicrotasks();
	});
};

const seedDraft = (askId: string, sessionId = "s1") => {
	writeAskDraft(
		askDraftKey(sessionId, askId),
		{ answers: { q1: ["Approve"] }, others: {}, skipped: [] },
		new Set(),
	);
};

const shownNotice = () => host.marked.get(SURFACE.asksSheetApprovalNotice);

beforeEach(() => {
	vi.clearAllMocks();
	sessions.getState().reset();
	command.mockReset();
	operatorChallenge.mockReset();
	command.mockImplementation(async () => ({ ...PROOF_REPLY }));
	operatorChallenge.mockImplementation(
		async (
			sessionId: string,
			input: { action: string; request_id: string },
		) => ({
			challenge: "ab".repeat(32),
			expires_s: 30,
			session_id: sessionId,
			action: input.action,
			request_id: input.request_id,
		}),
	);
	host.pairing = "paired";
	host.pairingImpl = null;
	host.signError = null;
	host.os = "ios";
	host.scale = 1;
	host.windowHeight = 844;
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
	vi.useRealTimers();
});

describe("AsksSheet signed answers — pre-send notice and signing", () => {
	it("paired + capability + per-row ask_proof counts:true: hides notice and sends signed command", async () => {
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		expect(shownNotice()).toBeUndefined();

		expect(host.disabled.get(CONTROL.askRespond)).toBe(false);
		await press(CONTROL.askRespond);

		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		expect(operatorChallenge).toHaveBeenCalledWith("s1", {
			action: "answer",
			request_id: "A",
		});
		expect(command).toHaveBeenCalledTimes(1);
		const [sid, body] = command.mock.calls[0]!;
		expect(sid).toBe("s1");
		expect(body).toEqual({
			op: "ask_respond",
			ask_id: "A",
			answers: { q1: ["Approve"] },
			operator_sig: "3006020101020102",
			operator_key_id: "ab".repeat(16),
			operator_cert: "cert.payload.sig",
		});
		expect(host.texts).not.toContain(t("mobile.asks.proof.not_counted"));
	});

	it("uses projectionAskProof for currentSessionId when row lacks row.ask_proof", async () => {
		const row = ask({ ask_id: "A" }); // no session_id needed beyond default s1
		seedDraft("A");
		await render([row], {
			initialOpenAsk: "A",
			projectionAskProof: { counts: true, reason: "ok" },
		});
		expect(shownNotice()).toBeUndefined();

		await press(CONTROL.askRespond);
		expect(operatorChallenge).toHaveBeenCalledOnce();
		expect(command.mock.calls[0]![1]).toMatchObject({
			op: "ask_respond",
			operator_sig: "3006020101020102",
		});
	});

	it("sends PLAIN + shows notice when unpaired", async () => {
		host.pairing = "unpaired";
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));

		await press(CONTROL.askRespond);

		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).toEqual({
			op: "ask_respond",
			ask_id: "A",
			answers: { q1: ["Approve"] },
		});
	});

	it.each([
		[
			"counts:false operator_key_file_only",
			{ counts: false, reason: "operator_key_file_only" },
			CAPS,
		],
		["missing capability", { counts: true, reason: "ok" }, NO_CAPS],
		[
			"capability version 2",
			{ counts: true, reason: "ok" },
			{ ask_answer_proof: { available: true, version: 2 } } as Capabilities,
		],
		["key_lost phone", { counts: true, reason: "ok" }, CAPS],
	] as const)(
		"sends PLAIN + shows notice for %s",
		async (_label, proofBlock, caps) => {
			if (_label === "key_lost phone") host.pairing = "key_lost";
			const row = ask({ ask_id: "A", ask_proof: proofBlock });
			seedDraft("A");
			await render([row], { initialOpenAsk: "A", capabilities: caps });
			expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));

			await press(CONTROL.askRespond);
			expect(operatorChallenge).not.toHaveBeenCalled();
			expect(command).toHaveBeenCalledOnce();
			expect(command.mock.calls[0]![1]).not.toHaveProperty("operator_sig");
		},
	);

	it("sends PLAIN + notice when ask_proof and projectionAskProof are both absent (fail-safe runtime_unsupported)", async () => {
		const row = ask({ ask_id: "A" });
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));

		await press(CONTROL.askRespond);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command).toHaveBeenCalledOnce();
		expect(command.mock.calls[0]![1]).toEqual({
			op: "ask_respond",
			ask_id: "A",
			answers: { q1: ["Approve"] },
		});
	});

	it("cross-session row without its own row.ask_proof NEVER borrows currentSessionId's forecast", async () => {
		const foreign = ask({ ask_id: "A", session_id: "s2" });
		seedDraft("A", "s2");
		await render([foreign], {
			initialOpenAsk: "A",
			projectionAskProof: { counts: true, reason: "ok" },
		});
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));

		await press(CONTROL.askRespond);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command).toHaveBeenCalledOnce();
		expect(command.mock.calls[0]![0]).toBe("s2");
		expect(command.mock.calls[0]![1]).not.toHaveProperty("operator_sig");
	});

	it("cross-session row WITH its own row.ask_proof counts:true signs on its own session_id", async () => {
		const foreign = ask({
			ask_id: "A",
			session_id: "s2",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A", "s2");
		await render([foreign], {
			initialOpenAsk: "A",
			projectionAskProof: { counts: false, reason: "session_on_other_device" },
		});
		expect(shownNotice()).toBeUndefined();

		await press(CONTROL.askRespond);
		expect(operatorChallenge).toHaveBeenCalledWith(
			"s2",
			expect.objectContaining({ action: "answer", request_id: "A" }),
		);
		expect(command.mock.calls[0]![0]).toBe("s2");
		expect(command.mock.calls[0]![1]).toMatchObject({
			op: "ask_respond",
			operator_sig: "3006020101020102",
		});
	});

	it("session_on_other_device on currentSessionId projection is never signed", async () => {
		const row = ask({ ask_id: "A" });
		seedDraft("A");
		await render([row], {
			initialOpenAsk: "A",
			projectionAskProof: { counts: false, reason: "session_on_other_device" },
		});
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));

		await press(CONTROL.askRespond);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command.mock.calls[0]![1]).not.toHaveProperty("operator_sig");
	});

	it("ask_dismiss is NEVER signed and NEVER requests a challenge even when countable", async () => {
		const row = ask({
			ask_id: "A",
			status: "timed_out",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		expect(host.presses.has(CONTROL.askDismiss)).toBe(true);
		await press(CONTROL.askDismiss);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).toEqual({
			op: "ask_dismiss",
			ask_id: "A",
		});
	});

	it("decline may sign when countable (questions digested, zero answers/images) and sends ask_decline", async () => {
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		await render([row], { initialOpenAsk: "A" });
		await press(CONTROL.askMore);
		await press(CONTROL.askDecline);
		expect(operatorChallenge).toHaveBeenCalledOnce();
		expect(command).toHaveBeenCalledOnce();
		expect(command.mock.calls[0]![1]).toEqual({
			op: "ask_decline",
			ask_id: "A",
			operator_sig: "3006020101020102",
			operator_key_id: "ab".repeat(16),
			operator_cert: "cert.payload.sig",
		});
	});

	it("sign failure falls back to ONE plain send (proof decides label, never delivery)", async () => {
		host.signError = new Error("keystore unavailable");
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });

		await press(CONTROL.askRespond);
		expect(operatorChallenge).toHaveBeenCalledOnce();
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).toEqual({
			op: "ask_respond",
			ask_id: "A",
			answers: { q1: ["Approve"] },
		});
	});
});

describe("AsksSheet signed answers — refusals and honest outcome", () => {
	it("409 ask_not_answerable on challenge: ZERO command sends, surfaces error, allows retry", async () => {
		const refusal = relayErrorFromResponse({
			status: 409,
			header: () => null,
			body: { error: "ask already answered", code: "ask_not_answerable" },
			text: JSON.stringify({
				error: "ask already answered",
				code: "ask_not_answerable",
			}),
		});
		operatorChallenge.mockRejectedValueOnce(refusal);
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });

		await press(CONTROL.askRespond);

		// 409 ask_not_answerable rethrown -> NO plain fallback send!
		expect(command).toHaveBeenCalledTimes(0);
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		expect(host.marked.get(SURFACE.asksSheetRefusal)).toBe(
			t("mobile.asks.refused_open"),
		);

		// sentAsks cleanup ran: pressing Send again tries again (and succeeds).
		await press(CONTROL.askRespond);
		expect(operatorChallenge).toHaveBeenCalledTimes(2);
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).toMatchObject({
			op: "ask_respond",
			operator_sig: "3006020101020102",
		});
	});

	it("409 ask_not_answerable on the signed command POST itself is NEVER retried or sent plain", async () => {
		const refusal = relayErrorFromResponse({
			status: 409,
			header: () => null,
			body: { error: "ask not answerable", code: "ask_not_answerable" },
			text: JSON.stringify({
				error: "ask not answerable",
				code: "ask_not_answerable",
			}),
		});
		command.mockRejectedValueOnce(refusal);
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });

		await press(CONTROL.askRespond);
		expect(command).toHaveBeenCalledTimes(1);
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
	});

	it("plain 409 'session not connected' on challenge falls back to ONE plain send", async () => {
		operatorChallenge.mockRejectedValueOnce(
			relayErrorFromResponse({
				status: 409,
				header: () => null,
				body: { error: "session not connected" },
				text: JSON.stringify({ error: "session not connected" }),
			}),
		);
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });

		await press(CONTROL.askRespond);
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).not.toHaveProperty("operator_sig");
	});

	it("renders ONE budgeted pair-remedy note in footer (never pinned), holds past auto-advance/auto-close, and offers a tappable Pair action (D1-1, D1-2, D1-6)", async () => {
		vi.useFakeTimers();
		host.pairing = "unpaired";
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		const first = ask({
			ask_id: "A",
			session_id: "s1",
			ask_proof: { counts: true, reason: "ok" },
		});
		const second = ask({
			ask_id: "B",
			session_id: "s1",
			created_at: 2_000,
		});
		seedDraft("A");
		const onPairPhone = vi.fn();
		const onClose = vi.fn();
		await render([first, second], {
			initialOpenAsk: "A",
			onPairPhone,
			onClose,
		});
		await press(CONTROL.askRespond);

		// ONE outcome note, in the budgeted bottom footer, NEVER in Sheet.pinned.
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome)).toBe(1);
		expect(host.viewSlots.get(SURFACE.asksSheetProofOutcome)).toBe("footer");
		const fullPair = t("mobile.asks.proof.pair_remedy");
		const compactShown = t("mobile.asks.proof.not_counted_short");
		// Default geometry (844 pt, scale 1) is `full`: `shown` draws the whole
		// post-send pair_remedy sentence, never pre-send approval_notice* copy.
		expect(host.textsBySlot.footer ?? []).toContain(fullPair);
		expect(host.textsBySlot.footer ?? []).not.toContain(
			t("mobile.asks.approval_notice"),
		);
		expect(host.textsBySlot.footer ?? []).not.toContain(
			t("mobile.asks.approval_notice_short"),
		);
		expect(host.textsBySlot.footer ?? []).not.toContain(
			t("mobile.asks.approval_notice_brief"),
		);
		expect(host.textLabels).toContain(fullPair);
		expect(host.textsBySlot.pinned ?? []).not.toContain(compactShown);
		expect(host.textsBySlot.pinned ?? []).not.toContain(fullPair);
		expect(host.textsBySlot.pinned ?? []).not.toContain(
			t("mobile.asks.queue.sent", { done: 1, total: 2 }),
		);

		// Tappable Pair action with existing pairing label.
		expect(host.presses.has(CONTROL.askProofPair)).toBe(true);
		expect(host.texts).toContain(t("mobile.operator_pairing.pair_phone"));

		// Well past SENT_HOLD_MS + NEXT_LINE_MS + CAUGHT_UP_CLOSE_MS (~3.2 s):
		// neither auto-advance to B nor auto-close fires while the note is held.
		await act(async () => {
			await vi.advanceTimersByTimeAsync(
				SENT_HOLD_MS + NEXT_LINE_MS + CAUGHT_UP_CLOSE_MS + 5_000,
			);
			await flushMicrotasks();
		});
		expect(onClose).not.toHaveBeenCalled();
		expect(host.texts).toContain(first.questions[0]!.question);
		expect(host.texts).not.toContain(second.questions[0]!.question);
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome)).toBe(1);

		// Pressing Pair invokes the parent's handler and clears the note.
		await press(CONTROL.askProofPair);
		expect(onPairPhone).toHaveBeenCalledTimes(1);
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
	});

	it("renders the generic not-counted note when a proof was not countable for host policy (file-only key)", async () => {
		command.mockImplementation(async () => ({
			ok: true,
			answer_proof: {
				counted: false,
				surface: "remote",
				reason: "operator_key_file_only",
			},
		}));
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: false, reason: "operator_key_file_only" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });

		await press(CONTROL.askRespond);
		expect(host.texts).toContain(t("mobile.asks.proof.not_counted"));
	});

	it("renders NO not-counted note when the reply counts the answer as phone proof", async () => {
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });

		await press(CONTROL.askRespond);
		expect(host.texts).not.toContain(t("mobile.asks.proof.not_counted"));
		expect(host.texts).not.toContain(t("mobile.asks.proof.pair_remedy"));
	});
});

describe("AsksSheet outcome scope and accessibility (round 1 remediation)", () => {
	const pairFull = () => t("mobile.asks.proof.pair_remedy");
	const notCountedFull = () => t("mobile.asks.proof.not_counted");

	it("scopes the outcome to its own ask: never in List view, never on unrelated B, never after a counted settle (D1-2 / R1-m2)", async () => {
		vi.useFakeTimers();
		host.pairing = "unpaired";
		command.mockImplementation(async () => ({
			ok: true,
			answer_proof: {
				counted: false,
				surface: "remote",
				reason: "operator_key_file_only",
			},
		}));
		const a = ask({
			ask_id: "A",
			session_id: "s1",
			ask_proof: { counts: false, reason: "operator_key_file_only" },
		});
		const b = ask({
			ask_id: "B",
			session_id: "s1",
			created_at: 2_000,
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		seedDraft("B");
		await render([a, b], { initialOpenAsk: "A" });
		await press(CONTROL.askRespond);
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome)).toBe(1);
		expect(host.textsBySlot.footer ?? []).toContain(notCountedFull());

		// List view never shows it.
		await press(CONTROL.askViewList);
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
		expect(host.texts).not.toContain(notCountedFull());

		// Back to Step (picks A's position or head), then explicitly step to B:
		// A's note must never appear over unrelated B.
		await press(CONTROL.askViewStep);
		await press(CONTROL.askStepNext);
		expect(host.texts).toContain("Delete files of B?");
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
		expect(host.texts).not.toContain(notCountedFull());

		// Now B settles with counted:true proof -> never shows A's note or any note.
		host.pairing = "paired";
		command.mockImplementation(
			async (_sid: string, body: Record<string, unknown>) =>
				body.operator_sig ? { ...PROOF_REPLY } : { ...PLAIN_REPLY },
		);
		await press(CONTROL.askRespond);
		expect(command.mock.calls.at(-1)![1]).toHaveProperty("operator_sig");
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SENT_HOLD_MS + 100);
			await flushMicrotasks();
		});
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
		expect(host.texts).not.toContain(notCountedFull());
		expect(host.texts).not.toContain(pairFull());
	});

	it("renders text without a dead Pair button when onPairPhone is absent and still holds it (D1-2)", async () => {
		vi.useFakeTimers();
		host.pairing = "unpaired";
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		const onClose = vi.fn();
		await render([row], { initialOpenAsk: "A", onClose }); // no onPairPhone
		await press(CONTROL.askRespond);

		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome)).toBe(1);
		expect(host.viewSlots.get(SURFACE.asksSheetProofOutcome)).toBe("footer");
		expect(host.textLabels).toContain(pairFull());
		expect(host.presses.has(CONTROL.askProofPair)).toBe(false);
		expect(host.texts).not.toContain(t("mobile.operator_pairing.pair_phone"));

		await act(async () => {
			await vi.advanceTimersByTimeAsync(
				SENT_HOLD_MS + CAUGHT_UP_CLOSE_MS + 6_000,
			);
			await flushMicrotasks();
		});
		expect(onClose).not.toHaveBeenCalled();
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome)).toBe(1);
	});

	it.each([
		["short bucket", 568, 2, false, "mobile.asks.proof.not_counted_short"],
		["brief bucket", 568, 2, true, "mobile.asks.proof.not_counted_short"],
	] as const)(
		"uses post-send budgeted complete words at tight geometry (%s) in footer, full sentence in accessibilityLabel (D1-1, D2-1)",
		async (_label, height, scale, keyboard, shownKey) => {
			host.windowHeight = height;
			host.scale = scale;
			host.keyboardVisible = keyboard;
			command.mockImplementation(async () => ({
				ok: true,
				answer_proof: {
					counted: false,
					surface: "remote",
					reason: "operator_key_file_only",
				},
			}));
			const row = ask({
				ask_id: "A",
				ask_proof: { counts: false, reason: "operator_key_file_only" },
			});
			seedDraft("A");
			await render([row], { initialOpenAsk: "A" });
			await press(CONTROL.askRespond);

			expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome)).toBe(1);
			expect(host.viewSlots.get(SURFACE.asksSheetProofOutcome)).toBe("footer");
			const shown = t(shownKey);
			expect(host.textsBySlot.footer ?? []).toContain(shown);
			expect(host.textsBySlot.pinned ?? []).not.toContain(shown);
			expect(host.textLabels).toContain(notCountedFull());
		},
	);

	it("normal counted:true respond keeps byte-identical SENT_HOLD_MS advance and green strip", async () => {
		vi.useFakeTimers();
		host.pairing = "paired";
		const a = ask({
			ask_id: "A",
			session_id: "s1",
			ask_proof: { counts: true, reason: "ok" },
		});
		const b = ask({
			ask_id: "B",
			session_id: "s1",
			created_at: 2_000,
			ask_proof: { counts: true, reason: "ok" },
		});
		let current = [a, b];
		seedDraft("A");
		const onClose = vi.fn();
		await render([a, b], {
			initialOpenAsk: "A",
			onClose,
			read: async () => ({ asks: [...current] }),
		});
		command.mockImplementationOnce(async () => {
			current = current.map((r) =>
				r.ask_id === "A" ? { ...r, status: "answered" } : r,
			);
			return { ...PROOF_REPLY };
		});
		await press(CONTROL.askRespond);

		expect(host.textsBySlot.pinned ?? []).toContain(
			t("mobile.asks.queue.sent", { done: 1, total: 2 }),
		);
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SENT_HOLD_MS + 50);
			await flushMicrotasks();
		});
		expect(host.textsBySlot.pinned ?? []).toContain(
			t("mobile.asks.queue.sent_next", { done: 1, total: 2, id: "B" }),
		);
		expect(host.texts).toContain("Delete files of B?");
		expect(onClose).not.toHaveBeenCalled();
	});

	it("normal counted:true last respond moves to All caught up on SENT_HOLD_MS and closes on CAUGHT_UP_CLOSE_MS", async () => {
		vi.useFakeTimers();
		host.pairing = "paired";
		const a = ask({
			ask_id: "A",
			session_id: "s1",
			ask_proof: { counts: true, reason: "ok" },
		});
		let current = [a];
		seedDraft("A");
		const onClose = vi.fn();
		await render([a], {
			initialOpenAsk: "A",
			onClose,
			read: async () => ({ asks: [...current] }),
		});
		command.mockImplementationOnce(async () => {
			current = [{ ...a, status: "answered" }];
			return { ...PROOF_REPLY };
		});
		await press(CONTROL.askRespond);
		expect(host.textsBySlot.pinned ?? []).toContain(
			t("mobile.asks.queue.sent", { done: 1, total: 1 }),
		);
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SENT_HOLD_MS + 50);
			await flushMicrotasks();
		});
		expect(onClose).not.toHaveBeenCalled();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(CAUGHT_UP_CLOSE_MS + 50);
			await flushMicrotasks();
		});
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("iOS announces the exact outcome sentence once on appearance, none on re-render or scale bucket change, again for a new outcome, and resets on close (D1-5)", async () => {
		const { AccessibilityInfo } = await import("react-native");
		const announce = vi.mocked(AccessibilityInfo.announceForAccessibility);
		host.os = "ios";
		host.pairing = "unpaired";
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		const a = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		const b = ask({
			ask_id: "B",
			created_at: 2_000,
			ask_proof: { counts: true, reason: "ok" },
		});
		const c = ask({
			ask_id: "C",
			created_at: 3_000,
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		seedDraft("B");
		seedDraft("C");
		const opts: RenderOptions = { initialOpenAsk: "A" };
		const draw = await render([a, b, c], opts);

		announce.mockClear();
		await press(CONTROL.askRespond);
		const firstText = pairFull();
		expect(announce).toHaveBeenCalledTimes(1);
		expect(announce).toHaveBeenCalledWith(firstText);
		expect(host.textLabels).toContain(firstText);

		// Re-render at same scale AND after a text-scale bucket change: no re-announce.
		await act(async () => {
			draw(true);
			await flushMicrotasks();
		});
		host.scale = 2;
		await act(async () => {
			draw(true);
			await flushMicrotasks();
		});
		expect(announce).toHaveBeenCalledTimes(1);

		// A NEW outcome on B announces once with its own exact sentence.
		await press(CONTROL.askStepNext);
		command.mockImplementation(async () => ({
			ok: true,
			answer_proof: {
				counted: false,
				surface: "remote",
				reason: "operator_key_file_only",
			},
		}));
		await press(CONTROL.askRespond);
		const secondText = notCountedFull();
		expect(announce).toHaveBeenCalledTimes(2);
		expect(announce).toHaveBeenLastCalledWith(secondText);

		// Close clears outcome + announcement ref; reopen does not re-announce stale text.
		announce.mockClear();
		await act(async () => {
			draw(false);
			await flushMicrotasks();
		});
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
		opts.initialOpenAsk = "C";
		await act(async () => {
			draw(true);
			await flushMicrotasks();
		});
		expect(announce).not.toHaveBeenCalledWith(firstText);
		expect(announce).not.toHaveBeenCalledWith(secondText);

		// A fresh outcome after reopen announces normally again.
		announce.mockClear();
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		await press(CONTROL.askRespond);
		expect(
			announce.mock.calls.filter((call) => call[0] === firstText),
		).toHaveLength(1);
	});

	it("Android sets accessibilityLiveRegion='polite' and role='status' and does NOT call iOS announceForAccessibility (D1-5)", async () => {
		const { AccessibilityInfo } = await import("react-native");
		const announce = vi.mocked(AccessibilityInfo.announceForAccessibility);
		host.os = "android";
		host.pairing = "unpaired";
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		announce.mockClear();
		await press(CONTROL.askRespond);

		const props = host.viewProps.get(SURFACE.asksSheetProofOutcome);
		expect(props).toBeDefined();
		expect(props?.accessibilityLiveRegion).toBe("polite");
		expect(props?.role).toBe(ROLE.status);
		expect(announce).not.toHaveBeenCalledWith(pairFull());
		expect(announce).not.toHaveBeenCalledWith(notCountedFull());
	});
});

describe("AsksSheet post-send outcome wording & live-region parity (D2-1)", () => {
	const noticeKeys = [
		"mobile.asks.approval_notice",
		"mobile.asks.approval_notice_short",
		"mobile.asks.approval_notice_brief",
	] as const;

	const outcomeTextNodes = () => {
		const visible = host.textNodes.filter(
			(n) =>
				n.slot === "footer" &&
				typeof n.children === "string" &&
				(n.children === t("mobile.asks.proof.not_counted_short") ||
					n.children === t("mobile.asks.proof.not_counted") ||
					n.children === t("mobile.asks.proof.pair_remedy")),
		);
		return visible;
	};

	it("renders post-send outcome text stating delivery + non-count (never approval_notice*) in full, short and brief buckets, and maps null to post-send copy", async () => {
		// `null` requires menuOpen + incomplete Send (unreachable while a held
		// card keeps its complete draft); pin its mapping through t(...) directly.
		for (const kind of ["pair_remedy", "not_counted"] as const) {
			const keys = proofOutcomeNoticeKeys({
				kind,
				bucket: null,
				withPairAction: false,
			});
			expect(noticeKeys).not.toContain(keys.shown);
			expect(t(keys.shown)).toContain("reached the agent");
			expect(t(keys.shown)).toContain("didn't count as approval");
		}

		const cases = [
			{
				label: "full",
				height: 844,
				scale: 1,
				keyboard: false,
				withPair: false,
			},
			{
				label: "full+pair",
				height: 844,
				scale: 1,
				keyboard: false,
				withPair: true,
			},
			{
				label: "short",
				height: 568,
				scale: 2,
				keyboard: false,
				withPair: false,
			},
			{
				label: "short+pair",
				height: 568,
				scale: 2,
				keyboard: false,
				withPair: true,
			},
			{
				label: "brief",
				height: 568,
				scale: 2,
				keyboard: true,
				withPair: false,
			},
			{
				label: "brief+pair",
				height: 568,
				scale: 2,
				keyboard: true,
				withPair: true,
			},
		] as const;

		for (const c of cases) {
			host.pairing = "unpaired";
			host.windowHeight = c.height;
			host.scale = c.scale;
			host.keyboardVisible = c.keyboard;
			command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
			const row = ask({
				ask_id: "A",
				ask_proof: { counts: true, reason: "ok" },
			});
			seedDraft("A");
			await render([row], {
				initialOpenAsk: "A",
				...(c.withPair ? { onPairPhone: vi.fn() } : {}),
			});
			await press(CONTROL.askRespond);

			expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome)).toBe(1);
			expect(host.viewSlots.get(SURFACE.asksSheetProofOutcome)).toBe("footer");
			const drawn = outcomeTextNodes();
			// `full`+`withPair` draws proof.pair_remedy; tighter buckets draw not_counted_short.
			const keys = proofOutcomeNoticeKeys({
				kind: "pair_remedy",
				bucket: c.label.startsWith("full")
					? "full"
					: c.label.startsWith("short")
						? "short"
						: "brief",
				withPairAction: c.withPair,
			});
			const expectedShown = t(keys.shown);
			expect(drawn.map((n) => n.children)).toEqual([expectedShown]);
			expect(expectedShown).toContain("reached the agent");
			expect(expectedShown).toContain("didn't count as approval");
			for (const preKey of noticeKeys) {
				expect(host.texts).not.toContain(t(preKey));
			}
			expect(host.textLabels).toContain(t(keys.text));
		}
	});

	it("web role='status' exposes the FULL post-send sentence once via a visually hidden node while hiding shown from AT (D2-1)", async () => {
		host.os = "web";
		// Brief bucket (`568 - 253` overlap = 315 / 2 = 157.5 room) so shown is the
		// compact key while `text` is the longer proof.pair_remedy sentence.
		host.scale = 2;
		host.keyboardVisible = true;
		host.windowHeight = 568;
		host.pairing = "unpaired";
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A", onPairPhone: vi.fn() });
		await press(CONTROL.askRespond);

		const statusProps = host.viewProps.get(SURFACE.asksSheetProofOutcome);
		expect(statusProps?.role).toBe(ROLE.status);
		expect(statusProps?.accessibilityLiveRegion).toBe("polite");

		const shortText = t("mobile.asks.proof.not_counted_short");
		const fullText = t("mobile.asks.proof.pair_remedy");
		expect(shortText).not.toBe(fullText);
		const visibleNodes = host.textNodes.filter(
			(n) => n.slot === "footer" && n.children === shortText,
		);
		expect(visibleNodes).toHaveLength(1);
		expect(visibleNodes[0]?.["aria-hidden"]).toBe(true);
		expect(visibleNodes[0]?.accessibilityLabel).toBeUndefined();

		const spokenNodes = host.textNodes.filter(
			(n) => n.slot === "footer" && n.children === fullText,
		);
		expect(spokenNodes).toHaveLength(1);
		expect(spokenNodes[0]?.["aria-hidden"]).toBeUndefined();
		expect(spokenNodes[0]?.accessibilityLabel).toBeUndefined();
		expect(spokenNodes[0]?.style).toEqual({
			position: "absolute",
			width: 1,
			height: 1,
			overflow: "hidden",
			opacity: 0,
		});
		expect(host.textLabels).not.toContain(fullText);
	});

	it("native outcome uses a single accessibilityLabel node (no hidden duplicate text)", async () => {
		host.os = "android";
		// `short` bucket: drawn words are compact while `accessibilityLabel` is the
		// full sentence, so a doubled full-text node would be observable.
		host.windowHeight = 568;
		host.scale = 2;
		host.pairing = "unpaired";
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: false, reason: "operator_key_file_only" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		await press(CONTROL.askRespond);

		const fullText = t("mobile.asks.proof.not_counted");
		const labelled = host.textNodes.filter(
			(n) => n.accessibilityLabel === fullText,
		);
		expect(labelled).toHaveLength(1);
		expect(labelled[0]?.slot).toBe("footer");
		expect(labelled[0]?.["aria-hidden"]).toBeUndefined();
		expect(host.textsBySlot.footer ?? []).toContain(
			t("mobile.asks.proof.not_counted_short"),
		);
		// Full post-send sentence never drawn a second time as child text on native.
		expect(host.textsBySlot.footer ?? []).not.toContain(fullText);
		expect(host.textNodes.filter((n) => n.children === fullText)).toHaveLength(
			0,
		);
	});
});

describe("AsksSheet tri-state pairing & fresh read on Send (D1-3 / R1-m1)", () => {
	it("while deferred initial pairing read is pending on a countable host: no notice flash, no Send hint flash, and footer layout identical before/after resolving 'paired'", async () => {
		let resolvePairing: (value: AskPairingState) => void = () => undefined;
		const deferred = new Promise<AskPairingState>((resolve) => {
			resolvePairing = resolve;
		});
		host.pairingImpl = () => deferred;
		host.pairing = "paired";
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		// Intentionally leave the question unfilled so progressLine renders:
		// its visibility must not jump when pairing resolves to paired.
		await render([row], { initialOpenAsk: "A" });

		expect(vi.mocked(readAskPairingState)).toHaveBeenCalledTimes(1);
		expect(shownNotice()).toBeUndefined();
		expect(host.hints.get(CONTROL.askRespond)).toBeUndefined();
		const progress = t("mobile.asks.progress.pick_or_type");
		expect(host.textsBySlot.footer ?? []).toContain(progress);
		const before = {
			texts: [...(host.textsBySlot.footer ?? [])],
			classes: [...host.footerClasses],
			hint: host.hints.get(CONTROL.askRespond),
		};

		await act(async () => {
			resolvePairing("paired");
			await flushMicrotasks();
		});

		expect(vi.mocked(readAskPairingState)).toHaveBeenCalledTimes(1);
		expect(shownNotice()).toBeUndefined();
		const after = {
			texts: [...(host.textsBySlot.footer ?? [])],
			classes: [...host.footerClasses],
			hint: host.hints.get(CONTROL.askRespond),
		};
		expect(after).toEqual(before);
	});

	it("early Send tap before initial pairing read resolves awaits the SHARED read (1 native read total) and signs instead of sending plain", async () => {
		let resolvePairing: (value: AskPairingState) => void = () => undefined;
		const deferred = new Promise<AskPairingState>((resolve) => {
			resolvePairing = resolve;
		});
		host.pairingImpl = () => deferred;
		host.pairing = "paired";
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		expect(vi.mocked(readAskPairingState)).toHaveBeenCalledTimes(1);

		// Tap Send while the opening read is still unresolved.
		await press(CONTROL.askRespond);
		expect(command).not.toHaveBeenCalled();
		expect(operatorChallenge).not.toHaveBeenCalled();
		// Shares the in-flight promise: no second native read started.
		expect(vi.mocked(readAskPairingState)).toHaveBeenCalledTimes(1);

		await act(async () => {
			resolvePairing("paired");
			await flushMicrotasks();
		});
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).toHaveProperty("operator_sig");
		expect(vi.mocked(readAskPairingState)).toHaveBeenCalledTimes(1);
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
		expect(host.texts).not.toContain(t("mobile.asks.proof.pair_remedy"));
	});

	it("phone paired while visible stayed true refreshes on Send and signs (U2: no stale notice, no plain send, no pair_remedy)", async () => {
		host.pairing = "unpaired";
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" }); // visible stays true throughout
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));
		expect(vi.mocked(readAskPairingState)).toHaveBeenCalledTimes(1);

		host.pairing = "paired";
		await press(CONTROL.askRespond);

		expect(vi.mocked(readAskPairingState)).toHaveBeenCalledTimes(2);
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).toHaveProperty("operator_sig");
		expect(shownNotice()).toBeUndefined();
		expect(host.texts).not.toContain(t("mobile.asks.proof.pair_remedy"));
		expect(host.viewCounts.get(SURFACE.asksSheetProofOutcome) ?? 0).toBe(0);
	});

	it("unpaired phone on a stale counts:true host block refreshes and sends plain immediately with 0 challenges (no wake loop)", async () => {
		host.pairing = "unpaired";
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));
		expect(vi.mocked(readAskPairingState)).toHaveBeenCalledTimes(1);

		await press(CONTROL.askRespond);
		expect(vi.mocked(readAskPairingState)).toHaveBeenCalledTimes(2);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).not.toHaveProperty("operator_sig");
	});

	it("resets pairingState to null on close: reopen after unpair never inherits stale 'paired' and an early reopen Send reads fresh", async () => {
		host.pairing = "paired";
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: true, reason: "ok" },
		});
		const second = ask({
			ask_id: "B",
			session_id: "s1",
			created_at: 2_000,
			ask_proof: { counts: true, reason: "ok" },
		});
		seedDraft("A");
		seedDraft("B");
		const opts: RenderOptions = { initialOpenAsk: "A" };
		const draw = await render([row, second], opts);
		expect(shownNotice()).toBeUndefined();

		await act(async () => {
			draw(false);
			await flushMicrotasks();
		});

		// Unpaired while closed; make the reopen read deferred so we can press Send mid-read.
		host.pairing = "unpaired";
		let resolveReopen: (value: AskPairingState) => void = () => undefined;
		const reopenDeferred = new Promise<AskPairingState>((resolve) => {
			resolveReopen = resolve;
		});
		host.pairingImpl = () => reopenDeferred;
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		await act(async () => {
			draw(true);
			await flushMicrotasks();
		});
		// Still reading after reopen: no notice claim yet (not stale unpaired or paired).
		expect(shownNotice()).toBeUndefined();

		// Early Send on reopened sheet must NOT take stale `pairingState === "paired"`
		// challenge path: it awaits fresh read -> "unpaired" -> plain, 0 challenges.
		await press(CONTROL.askRespond);
		expect(operatorChallenge).not.toHaveBeenCalled();
		await act(async () => {
			resolveReopen("unpaired");
			await flushMicrotasks();
		});
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).not.toHaveProperty("operator_sig");
		expect(host.textLabels).toContain(t("mobile.asks.proof.pair_remedy"));

		// Move to still-open B: notice reflects the fresh `unpaired` state update.
		await press(CONTROL.askStepNext);
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));
	});
});

describe("AsksSheet projection-store ask_proof fallback and parity (D1-4)", () => {
	let projVersion = 0;
	const applyCachedProjection = (
		sessionId: string,
		askProof: { counts: boolean; reason: string } | undefined,
	) => {
		projVersion += 1;
		sessions.getState().applyFrame(
			sessionId,
			{
				version: projVersion,
				ask_proof: askProof,
			} as unknown as SessionProjection,
			false,
		);
	};

	it("session mount and notification mount give the SAME forecast & signed outcome on a #5712-era daemon (row lacks ask_proof, cached projection has ask_proof.counts:true)", async () => {
		applyCachedProjection("s1", { counts: true, reason: "ok" });
		const row = ask({ ask_id: "A", session_id: "s1" }); // no row.ask_proof
		host.pairing = "paired";
		seedDraft("A");
		const opts: RenderOptions = {
			initialOpenAsk: "A",
			currentSessionId: "s1",
			projectionAskProof: { counts: true, reason: "ok" }, // session-screen prop
		};
		const draw = await render([row], opts);
		const sessionMountNotice = shownNotice();
		expect(sessionMountNotice).toBeUndefined();

		// Close and reopen with notification-mount props (no projectionAskProof prop).
		await act(async () => {
			draw(false);
			await flushMicrotasks();
		});
		opts.projectionAskProof = undefined;
		await act(async () => {
			draw(true);
			await flushMicrotasks();
		});
		expect(shownNotice()).toBe(sessionMountNotice);

		await press(CONTROL.askRespond);
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).toHaveProperty("operator_sig");
	});

	it("opens ZERO SSE streams and calls NO stream endpoints on client (reads only existing store)", async () => {
		applyCachedProjection("s1", { counts: true, reason: "ok" });
		const touched: string[] = [];
		const strictClient = new Proxy(
			{
				asks: async () => ({ asks: [ask({ ask_id: "A", session_id: "s1" })] }),
				command,
				operatorChallenge,
			},
			{
				get(target, prop, receiver) {
					const key = String(prop);
					if (!["asks", "command", "operatorChallenge"].includes(key)) {
						throw new Error(`unexpected relay client access: ${key}`);
					}
					touched.push(key);
					return Reflect.get(target, prop, receiver);
				},
			},
		);
		seedDraft("A");
		await render([ask({ ask_id: "A", session_id: "s1" })], {
			initialOpenAsk: "A",
			client: strictClient,
		});
		expect(shownNotice()).toBeUndefined();
		await press(CONTROL.askRespond);
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).toHaveProperty("operator_sig");
		expect(
			touched.every((key) =>
				["asks", "command", "operatorChallenge"].includes(key),
			),
		).toBe(true);
	});

	it("uses cached projection ask_proof ONLY for a row matching THAT session_id — never borrows currentSessionId's or another session's", async () => {
		applyCachedProjection("s2", { counts: true, reason: "ok" });
		// s2's OWN cached projection ask_proof applies to s2's row even though currentSessionId is s1.
		const s2Row = ask({ ask_id: "B2", session_id: "s2" });
		seedDraft("B2", "s2");
		const d2 = await render([s2Row], {
			initialOpenAsk: "B2",
			currentSessionId: "s1",
			projectionAskProof: { counts: true, reason: "ok" }, // s1's block
		});
		expect(shownNotice()).toBeUndefined();
		await press(CONTROL.askRespond);
		expect(operatorChallenge).toHaveBeenCalledWith(
			"s2",
			expect.objectContaining({ action: "answer", request_id: "B2" }),
		);
		expect(command.mock.calls[0]![0]).toBe("s2");
		expect(command.mock.calls[0]![1]).toHaveProperty("operator_sig");
		await act(async () => {
			d2(false);
			await flushMicrotasks();
		});

		// s3 has NO row.ask_proof and NO cached projection: must NOT borrow s1's or s2's.
		command.mockClear();
		operatorChallenge.mockClear();
		const s3Row = ask({ ask_id: "F3", session_id: "s3" });
		seedDraft("F3", "s3");
		await render([s3Row], {
			initialOpenAsk: "F3",
			currentSessionId: "s1",
			projectionAskProof: { counts: true, reason: "ok" },
		});
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));
		await press(CONTROL.askRespond);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command.mock.calls.at(-1)![0]).toBe("s3");
		expect(command.mock.calls.at(-1)![1]).not.toHaveProperty("operator_sig");
	});

	it("row.ask_proof always wins over a cached projection ask_proof", async () => {
		applyCachedProjection("s1", { counts: true, reason: "ok" });
		const row = ask({
			ask_id: "A",
			ask_proof: { counts: false, reason: "operator_key_file_only" },
		});
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));
		await press(CONTROL.askRespond);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command.mock.calls[0]![1]).not.toHaveProperty("operator_sig");
	});

	it("treats an open stream awaiting its seed snapshot as unknown (no premature runtime_unsupported flash), then deterministic once loaded lacking ask_proof", async () => {
		sessions.getState().beginStream("s1");
		const row = ask({ ask_id: "A", session_id: "s1" }); // no row.ask_proof
		host.pairing = "paired";
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		// Snapshot still loading: no false "won't count" claim.
		expect(shownNotice()).toBeUndefined();

		// Snapshot lands and genuinely LACKS ask_proof: deterministic runtime_unsupported.
		await act(async () => {
			applyCachedProjection("s1", undefined);
			await flushMicrotasks();
		});
		expect(shownNotice()).toBe(t("mobile.asks.approval_notice"));

		// Plain once, never signed on absent block.
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		await press(CONTROL.askRespond);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).not.toHaveProperty("operator_sig");
	});

	it("unknown snapshot loading NEVER signs blind on Send (plain once, 0 challenges), and a snapshot carrying ask_proof signs", async () => {
		sessions.getState().beginStream("s1");
		const row = ask({ ask_id: "A", session_id: "s1" });
		command.mockImplementation(async () => ({ ...PLAIN_REPLY }));
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		expect(shownNotice()).toBeUndefined();
		await press(CONTROL.askRespond);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(command).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).not.toHaveProperty("operator_sig");
	});

	it("resolves unknown to countable (notice stays hidden, Send signs) when a pending snapshot lands with ask_proof.counts:true", async () => {
		sessions.getState().beginStream("s1");
		const row = ask({ ask_id: "A", session_id: "s1" });
		host.pairing = "paired";
		seedDraft("A");
		await render([row], { initialOpenAsk: "A" });
		expect(shownNotice()).toBeUndefined();
		await act(async () => {
			applyCachedProjection("s1", { counts: true, reason: "ok" });
			await flushMicrotasks();
		});
		expect(shownNotice()).toBeUndefined();
		await press(CONTROL.askRespond);
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		expect(command.mock.calls[0]![1]).toHaveProperty("operator_sig");
	});
});

// Type-level smoke guard for pairing state union.
const _pairingStates: readonly AskPairingState[] = [
	"paired",
	"unpaired",
	"key_lost",
];
void _pairingStates;
