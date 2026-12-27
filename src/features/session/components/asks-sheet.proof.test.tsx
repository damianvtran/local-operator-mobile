import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Capabilities, PendingAsk } from "@/contracts";
import type { AskPairingState } from "@/features/operator-pairing/ask-answer-proof";
import { askAnswerMessageBytes } from "@/features/operator-pairing/ask-answer-proof";
import {
	askDraftKey,
	forgetAskDrafts,
	writeAskDraft,
} from "@/features/session/ask-drafts";
import { NEXT_LINE_MS, SENT_HOLD_MS } from "@/features/session/ask-queue";
import { resetAskSheetPresence } from "@/features/session/ask-sheet-presence";
import { t } from "@/i18n";
import { relayErrorFromResponse } from "@/relay/errors";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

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
	pairing: "unpaired" as "paired" | "unpaired" | "key_lost",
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
			readAskPairingState: vi.fn(async () => host.pairing),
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
	View: ({ children }: { children?: ReactNode }) => children ?? null,
	Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		if (testID && typeof children === "string")
			host.marked.set(testID, children);
		for (const child of Array.isArray(children) ? children : [children])
			if (typeof child === "string") host.texts.push(child);
		return children ?? null;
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
}));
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
		host.presses.clear();
		host.marked.clear();
		host.hints.clear();
		host.disabled.clear();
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
};

const render = async (rows: PendingAsk[], opts: RenderOptions = {}) => {
	const client = {
		asks: async () => ({ asks: [...rows] }),
		command,
		operatorChallenge,
	};
	const draw = (visible: boolean) =>
		root.render(
			<AsksSheet
				visible={visible}
				onClose={() => undefined}
				client={client as never}
				currentSessionId="s1"
				initialOpenAsk={opts.initialOpenAsk ?? null}
				frameRows={opts.frameRows ?? null}
				capabilities={opts.capabilities ?? CAPS}
				projectionAskProof={opts.projectionAskProof}
			/>,
		);
	await act(async () => draw(opts.visible ?? true));
	await act(async () => {
		if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
		else await new Promise((resolve) => setTimeout(resolve, 0));
	});
	return draw;
};

const press = async (id: string) => {
	await act(async () => {
		host.presses.get(id)?.();
		if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
		else await new Promise((resolve) => setTimeout(resolve, 0));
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
	host.signError = null;
	host.os = "ios";
	host.scale = 1;
	host.windowHeight = 844;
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

	it("renders the pair-remedy note for an uncounted answer and keeps it past SENT_HOLD_MS and after-line clearing", async () => {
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
		await render([first, second], {
			initialOpenAsk: "A",
		});
		await press(CONTROL.askRespond);

		// Immediately after send: non-counted note is drawn alongside the Sent strip.
		expect(host.texts).toContain(t("mobile.asks.proof.pair_remedy"));
		expect(host.texts).not.toContain(t("mobile.asks.proof.not_counted"));

		// Advance past the Sent hold AND the following Next line's lifetime:
		// `after` advances and then clears to null; the outcome note must stay.
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SENT_HOLD_MS + 50);
		});
		expect(host.texts).toContain(t("mobile.asks.proof.pair_remedy"));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(NEXT_LINE_MS + 100);
		});
		expect(host.texts).toContain(t("mobile.asks.proof.pair_remedy"));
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

// Type-level smoke guard for pairing state union.
const _pairingStates: readonly AskPairingState[] = [
	"paired",
	"unpaired",
	"key_lost",
];
void _pairingStates;
