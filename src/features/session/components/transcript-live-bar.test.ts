import { act, Children, createElement, isValidElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "@/contracts";
import {
	initialLiveBarBridge,
	type LiveBarBridgeInput,
	type LiveBarBridgeState,
	type LiveBarSpec,
	nextLiveBarBridge,
	sessionLiveBar,
} from "@/features/session/live-bar";
import {
	clearPendingEchoes,
	type EchoDraft,
	markPendingEchoAccepted,
	owedPendingEchoes,
	type PaintedEcho,
	type PendingEcho,
	paintPendingEcho,
	pendingEchoCaption,
	pendingEchoFor,
	puttable,
	registerPendingEcho,
	setPendingEchoOutbox,
	unpaintPendingEcho,
	usePendingEchoes,
} from "@/features/session/pending-echo";
import type { TranscriptItem } from "@/features/session/turn-condensing";
import type { ContinuationEnvelope } from "@/relay/retry-envelope";
import { TranscriptList, type TranscriptListProps } from "./transcript-list";
import { LiveTurnBar } from "./turn-bar";

/**
 * ONE live indicator per turn, decided by the list from the plan it drew — the
 * mechanism the startup transcript and the session screen share. The real list
 * runs on a null native host (`transcript-footer.test.ts`'s harness); what is
 * asserted is whether the footer carries the live bar and how it is spaced, NOT
 * native pixels (the measured hand-over is in the PR's real-path evidence).
 */
const host = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("react-native-keyboard-controller", async () => {
	const { keyboardControllerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return keyboardControllerModuleMock();
});
vi.mock("@/ui/appearance", () => ({ useReducedMotion: () => true }));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("react-native", async () => {
	const React = await import("react");
	return {
		Platform: { OS: "web" },
		Text: ({ children }: { children?: React.ReactNode }) => children ?? null,
		View: ({ children }: { children?: React.ReactNode }) => children ?? null,
		FlatList: React.forwardRef(
			(props: { ListFooterComponent?: React.ReactElement }, ref) => {
				React.useImperativeHandle(ref, () => ({ scrollToOffset() {} }), []);
				host.props = props;
				return props.ListFooterComponent ?? null;
			},
		),
	};
});
vi.mock("@/features/session/components/transcript-edge-fades", () => ({
	TranscriptEdgeFades: () => null,
}));
vi.mock("@/features/session/components/todos-panel", () => ({
	InlineTodos: () => null,
}));
vi.mock("@/features/session/components/transcript-row", () => ({
	TranscriptRow: () => null,
}));
vi.mock("@/features/session/components/inline-ui-preview", async () => ({
	ChartDataResizeContext: (await import("react")).createContext(null),
}));
/* The bar's own look is `turn-bar.test.ts`'s; here only that it is mounted. */
vi.mock("@/features/session/components/turn-bar", () => ({
	TurnBar: () => null,
	LiveTurnBar: () => null,
}));
vi.mock("@/features/session/components/quiet-group-bar", () => ({
	QuietGroupBar: () => null,
}));
vi.mock("@/features/session/components/fold-bar", () => ({
	FoldBar: () => null,
}));
vi.mock("@/features/session/components/supplement-block", () => ({
	SupplementBlock: () => null,
}));
vi.mock("@/ui/components/button", () => ({ Button: () => null }));
vi.mock("@/features/session/components/older-history-edge", () => ({
	OlderHistoryEdge: () => null,
}));

const row = (
	over: Partial<TranscriptEntry> & Pick<TranscriptEntry, "id" | "kind">,
): TranscriptEntry => ({
	text: "",
	tool_call_id: "",
	tool_name: "web_search",
	tool_state: "done",
	summary: "",
	intent: "",
	diff_added: 0,
	diff_removed: 0,
	elapsed_s: 0,
	error: "",
	details: {},
	images: [],
	final: true,
	text_complete: true,
	...over,
});
const user = row({ id: "u1", kind: "user", text: "look into it" });
const reasoning = (done: boolean) =>
	row({
		id: "r1",
		kind: "reasoning",
		text: "hm",
		final: done,
		text_complete: done,
	});
const tool = (state: TranscriptEntry["tool_state"]) =>
	row({ id: "tc-1", kind: "tool", tool_state: state });
const prose = (over: Partial<TranscriptEntry> = {}) =>
	row({
		id: "a1",
		kind: "assistant",
		text: "Checking the advisories",
		...over,
	});
const callsTools = () =>
	prose({ calls_tools: true } as Partial<TranscriptEntry>);

const held = row({
	id: "held",
	kind: "notice",
	text: "[session warning] held when it arrived — no turn ran for it at that point",
	custom_type: "job_result",
	details: { severity: "warning", job_held: true },
	invocation_start: true,
});
const SPEC: LiveBarSpec = { elapsedS: 4, testID: "live-turn-bar" };

let root: ReturnType<typeof createRoot> | null = null;
let serial = 0;
async function render(
	entries: TranscriptEntry[],
	extra: Partial<TranscriptListProps> = {},
) {
	await act(async () =>
		root?.render(
			createElement(TranscriptList, {
				sessionId: `live-bar-${++serial}`,
				entries,
				streamingRowId: null,
				turnLive: true,
				testID: "test-transcript",
				...extra,
			}),
		),
	);
}
/** The live bar element in the footer, or `null`: what the reader would get. */
const tail = (): { tier: string; elapsedS?: number } | null => {
	const footer = (host.props as { ListFooterComponent: React.ReactElement })
		.ListFooterComponent as React.ReactElement<{ children?: React.ReactNode }>;
	const found = Children.toArray(footer.props.children).filter(
		(child) => isValidElement(child) && child.type === LiveTurnBar,
	);
	expect(found.length).toBeLessThanOrEqual(1);
	const [bar] = found;
	return isValidElement(bar)
		? (bar.props as { tier: string; elapsedS?: number })
		: null;
};
const Echo = () => null;
const PENDING = createElement(Echo);

beforeEach(() => {
	const doc = {
		nodeType: 9,
		activeElement: null,
		addEventListener() {},
		removeEventListener() {},
	};
	vi.stubGlobal("window", {
		document: doc,
		HTMLIFrameElement: class {},
		HTMLElement: class {},
		addEventListener() {},
		removeEventListener() {},
	});
	vi.stubGlobal("document", doc);
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("requestAnimationFrame", () => 0);
	vi.stubGlobal("cancelAnimationFrame", () => {});
	root = createRoot({
		nodeType: 1,
		nodeName: "DIV",
		tagName: "DIV",
		namespaceURI: "http://www.w3.org/1999/xhtml",
		ownerDocument: doc,
		addEventListener() {},
		removeEventListener() {},
	} as unknown as Element);
});
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	vi.unstubAllGlobals();
});

const list = () =>
	host.props as {
		data: TranscriptItem[];
		renderItem: (props: {
			item: TranscriptItem;
		}) => React.ReactElement<{ gapMarker: React.ReactElement | null }>;
	};
const bars = () => list().data.filter((item) => item.kind === "bar");

describe("work on either side of a hidden notice", () => {
	const previous = [user, { ...tool("done"), elapsed_s: 20 }];
	const next = { ...tool("done"), id: "tc-2", elapsed_s: 15 };
	const settled = { sessionId: "history", turnLive: false };

	it("keeps a witnessed head complete before and after paging, but not a cut-off tool", async () => {
		const page = [held, next, prose()];
		await render(page, settled);
		expect(bars()[0]?.facts.durationS).toBe(15);
		expect(bars()[0]?.facts.partial).not.toBe(true);
		await render([...previous, ...page], settled);
		expect(bars().map((bar) => bar.facts.durationS)).toEqual([20, 15]);
		expect(bars()[1]?.facts.partial).not.toBe(true);
		await render([next, prose()], { turnLive: false });
		expect(bars()[0]?.facts.partial).toBe(true);
	});

	it("splits before a legacy hidden cursor during auto-fill and marks its successor on failure", async () => {
		const legacy = row({
			id: "cursor",
			kind: "notice",
			text: held.text,
			details: { custom_kind: "job_result", severity: "warning" },
		});
		const blank = row({ id: "blank", kind: "assistant" });
		const entries = [...previous, blank, legacy, next, prose()];
		const gap = { ...settled, historyGapBefore: legacy.id };
		await render(entries, gap);
		expect(bars().map((bar) => bar.facts.durationS)).toEqual([20, 15]);
		await render(entries, { ...gap, historyGap: "failed" });
		const marked = list().data.filter(
			(item) => list().renderItem({ item }).props.gapMarker !== null,
		);
		expect(marked).toEqual([bars()[1]]);
		expect(bars().map((bar) => bar.facts.durationS)).toEqual([20, 15]);
		// Closing the gap on this same mount restores a single continuous run.
		await render(entries, settled);
		expect(bars().map((bar) => bar.facts.durationS)).toEqual([35]);
	});
});

describe("the list adds the live bar only where no row carries the turn", () => {
	it("session route, first token: exactly one bar, at the tier the real bar takes", async () => {
		await render([user], { liveBar: SPEC });
		expect(tail()).toMatchObject({ tier: "block", elapsedS: 4 });
	});

	it.each([
		["a tool", [user, tool("done")]],
		["a closed answer", [user, prose()]],
		["no visible rows", []],
	] as const)(
		"a hidden invocation after %s gets its own first-token wait",
		async (_, past) => {
			// Same live session and same visible rows: only the pending edge changes.
			const props = { sessionId: "same-session", liveBar: SPEC };
			await render([...past], props);
			expect(tail()).toBeNull();
			await render([...past, held], props);
			expect(tail()).toMatchObject({ elapsedS: 4 });
			expect(bars().some((bar) => bar.turnActive)).toBe(false);
			await render([...past, held, { ...tool("running"), id: "tc-2" }], props);
			expect(tail()).toBeNull();
		},
	);

	it("prose that finished but declares calls_tools: the gap gets the bar", async () => {
		await render([user, callsTools()], { liveBar: SPEC });
		expect(tail()).toMatchObject({ tier: "block" });
	});

	it.each([
		["live thinking (the reasoning-only turn bar)", [user, reasoning(false)]],
		["finished reasoning, no tool yet", [user, reasoning(true)]],
		["a running tool", [user, tool("running")]],
		["between tool calls", [user, tool("done")]],
		[
			"answer text still streaming",
			[user, prose({ final: false, text_complete: false })],
		],
	])("%s: the turn already says it, no second bar", async (_name, entries) => {
		await render(entries, { liveBar: SPEC });
		expect(tail()).toBeNull();
	});

	it("a finished answer while the stream flag lingers: no flash of a bar", async () => {
		await render([user, prose()], { liveBar: SPEC });
		expect(tail()).toBeNull();
		await render([held, prose()], { liveBar: SPEC });
		expect(tail()).toBeNull();
	});

	it("landscape / tablet / pending ask (the host passes none): the list adds none", async () => {
		await render([user], { liveBar: null });
		expect(tail()).toBeNull();
		await render([user, callsTools()], { liveBar: undefined });
		expect(tail()).toBeNull();
	});

	it("a settled conversation asks for nothing", async () => {
		await render([user, prose()], { liveBar: SPEC, turnLive: false });
		expect(tail()).toBeNull();
	});

	it("mid-turn send: the running turn's bar stays the one, the unanswered echo adds none", async () => {
		await render([user, tool("running")], {
			liveBar: { ...SPEC, unanswered: true },
			pending: PENDING,
		});
		expect(tail()).toBeNull();
	});

	it("an unanswered send into a settled conversation: the bar, after the echo", async () => {
		await render([user, prose()], {
			liveBar: { ...SPEC, unanswered: true },
			turnLive: false,
			pending: PENDING,
		});
		expect(tail()).toMatchObject({ tier: "block" });
	});

	it("an unanswered send with no rows at all (startup, before the first frame)", async () => {
		await render([], {
			liveBar: { ...SPEC, unanswered: true },
			pending: PENDING,
		});
		expect(tail()).toMatchObject({ tier: "block" });
	});

	it("hands the Cloud opening bubble to history without adding a second bar or starting model time", async () => {
		for (const [entries, label] of [
			[[], "Starting on Radient Cloud"],
			[[user], "Waiting"],
		] as const) {
			await render([...entries], {
				turnLive: false,
				pending: entries.length ? null : PENDING,
				liveBar: { label, unanswered: true, suppressElapsed: true },
			});
			expect(tail()).toMatchObject({ label, suppressElapsed: true });
		}
		await render([user], { liveBar: SPEC });
		expect(tail()).toMatchObject({ label: null, elapsedS: 4 });
	});

	it("the bar leaves the moment a row carries the turn", async () => {
		await render([user], { liveBar: SPEC });
		expect(tail()).not.toBeNull();
		await render([user, reasoning(false)], { liveBar: SPEC });
		expect(tail()).toBeNull();
	});
});

/**
 * m1: the list's tail tier is WIRED from the plan it drew, not a constant. Every
 * case above follows a user row (or the pending echo), where the tier is `block`,
 * so a list that hard-coded `"block"` passed them all. A live tail bar after a
 * TRACE line sits flush (`trace`, no `pt-2`) exactly as the real bar would after
 * it, so the hand-over moves nothing.
 */
describe("the tail bar's spacing follows the line before it", () => {
	it("after a trace line (a warning notice in the live first-token wait): trace, not block", async () => {
		const notice = row({
			id: "n1",
			kind: "notice",
			text: "model fell back",
			details: { severity: "warning" },
		});
		await render([user, notice], { liveBar: SPEC });
		expect(tail()).toMatchObject({ tier: "trace" });
	});

	it("after a trace line at the end of a settled turn the reader just wrote into: trace", async () => {
		await render([user, tool("done")], {
			liveBar: { ...SPEC, unanswered: true },
			turnLive: false,
		});
		expect(tail()).toMatchObject({ tier: "trace" });
	});

	it("after prose: block (the discriminating pair for the cases above)", async () => {
		await render([user, callsTools()], { liveBar: SPEC });
		expect(tail()).toMatchObject({ tier: "block" });
	});
});

describe("send to an ended session: Thinking bar from tap to the turn's own carrier", () => {
	it.each([false, true])(
		"ended=%s: keeps the same `Thinking` tail bar mounted across echo -> ACK -> projected user row -> stream",
		async (ended) => {
			const sessionId = `send-ended-hand-off-${ended}`;
			const settled = [
				row({ id: "u0", kind: "user", text: "earlier" }),
				row({ id: "a0", kind: "assistant", text: "earlier answer" }),
			];
			const projectedUser = row({
				id: "cmd-1",
				kind: "user",
				text: "reopen and run",
			});
			const mkEcho = (accepted: boolean): PendingEcho => ({
				commandId: "cmd-1",
				text: "reopen and run",
				imageCount: 0,
				op: "prompt",
				accepted,
			});
			const tailProps = () => {
				const footer = (
					host.props as { ListFooterComponent: React.ReactElement }
				).ListFooterComponent as React.ReactElement<{
					children?: React.ReactNode;
				}>;
				const found = Children.toArray(footer.props.children).filter(
					(child) => isValidElement(child) && child.type === LiveTurnBar,
				);
				expect(found.length).toBeLessThanOrEqual(1);
				const [bar] = found;
				return isValidElement(bar)
					? (bar.props as {
							label: string | null;
							tier: string;
							testID?: string;
						})
					: null;
			};

			const steps: {
				entries: TranscriptEntry[];
				echoes: PendingEcho[];
				streaming: boolean;
				carriedByTurn: boolean;
			}[] = [
				{
					entries: settled,
					echoes: [mkEcho(false)],
					streaming: false,
					carriedByTurn: false,
				},
				{
					entries: settled,
					echoes: [mkEcho(false)],
					streaming: false,
					carriedByTurn: false,
				},
				{
					// ACK + echo still listed while header is still `ended`.
					entries: settled,
					echoes: [mkEcho(true)],
					streaming: false,
					carriedByTurn: false,
				},
				{
					// Echo resolved into user row, header STILL `ended` (M2): no dropout.
					entries: [...settled, projectedUser],
					echoes: [],
					streaming: false,
					carriedByTurn: false,
				},
				{
					// Many seconds into the wake, still before `streaming`.
					entries: [...settled, projectedUser],
					echoes: [],
					streaming: false,
					carriedByTurn: false,
				},
				{
					entries: [...settled, projectedUser],
					echoes: [],
					streaming: true,
					carriedByTurn: false,
				},
				{
					entries: [...settled, projectedUser, tool("running")],
					echoes: [],
					streaming: true,
					carriedByTurn: true,
				},
			];

			let bridge: LiveBarBridgeState = initialLiveBarBridge(
				sessionId,
				"",
				ended,
			);
			for (const [index, step] of steps.entries()) {
				const nextBridge = nextLiveBarBridge(bridge, {
					sessionId,
					echoes: step.echoes,
					streaming: step.streaming,
					stopReason: "",
					ended,
					error: false,
					entries: step.entries,
				});
				bridge = nextBridge;
				const liveBar = sessionLiveBar({
					compact: false,
					streaming: step.streaming,
					unanswered: nextBridge.active,
					decisionPending: false,
					startedS: null,
					testID: "live-turn-bar",
				});
				expect(nextBridge.active, `step ${index} bridge active`).toBe(
					!step.streaming,
				);
				// Host never stops asking and never changes the label on any frame.
				expect(liveBar, `step ${index}`).not.toBeNull();
				expect(liveBar?.label ?? null, `step ${index} spec label`).toBeNull();
				await render(step.entries, {
					sessionId,
					turnLive: step.streaming,
					pending: step.echoes.length > 0 ? PENDING : null,
					liveBar,
				});
				const props = tailProps();
				if (!step.carriedByTurn) {
					expect(props, `step ${index}`).not.toBeNull();
					expect(props?.label, `step ${index} label`).toBeNull();
					expect(props?.tier, `step ${index} tier`).toBe("block");
					expect(props?.testID).toBe("live-turn-bar");
					// Exactly one live carrier: the tail bar, no live bar in the body.
					expect(
						bars().some((bar) => bar.segmentActive),
						`step ${index} no body carrier yet`,
					).toBe(false);
				} else {
					// Carried by the real turn bar in the list body: no duplicate tail.
					expect(props, `step ${index}`).toBeNull();
					expect(
						bars().filter((bar) => bar.kind === "bar" && bar.segmentActive)
							.length,
						`step ${index} exactly one carried bar`,
					).toBe(1);
				}
			}
		},
	);

	it("unanswered bridge stops on post-send abort and stays off while its healthy echo lingers", async () => {
		const sessionId = "send-abort-lingering-echo";
		const settled = [
			row({ id: "u0", kind: "user", text: "earlier" }),
			row({ id: "a0", kind: "assistant", text: "earlier answer" }),
		];
		const mkEcho = (accepted: boolean): PendingEcho => ({
			commandId: "cmd-1",
			text: "reopen and run",
			imageCount: 0,
			op: "steer",
			accepted,
		});

		const steps: {
			entries: TranscriptEntry[];
			echoes: PendingEcho[];
			streaming: boolean;
			stopReason: string;
			expectBridgeActive: boolean;
			expectTailBar: boolean;
		}[] = [
			{
				entries: settled,
				echoes: [mkEcho(false)],
				streaming: false,
				stopReason: "",
				expectBridgeActive: true,
				expectTailBar: true,
			},
			{
				entries: settled,
				echoes: [mkEcho(true)],
				streaming: false,
				stopReason: "",
				expectBridgeActive: true,
				expectTailBar: true,
			},
			{
				// Turn aborted / completed before its echo resolves; an unprojected
				// `accepted` steer echo has no timeout and is NOT withdrawn.
				entries: settled,
				echoes: [mkEcho(true)],
				streaming: false,
				stopReason: "aborted",
				expectBridgeActive: false,
				expectTailBar: false,
			},
			{
				// Lingering echo on every later frame, even if stop_reason settles back
				// to the start snapshot: the retired commandId never re-arms.
				entries: settled,
				echoes: [mkEcho(true)],
				streaming: false,
				stopReason: "",
				expectBridgeActive: false,
				expectTailBar: false,
			},
			{
				entries: settled,
				echoes: [mkEcho(true)],
				streaming: false,
				stopReason: "aborted",
				expectBridgeActive: false,
				expectTailBar: false,
			},
		];

		let bridge: LiveBarBridgeState = initialLiveBarBridge(sessionId, "");
		for (const [index, step] of steps.entries()) {
			const nextBridge = nextLiveBarBridge(bridge, {
				sessionId,
				echoes: step.echoes,
				streaming: step.streaming,
				stopReason: step.stopReason,
				ended: false,
				error: false,
				entries: step.entries,
			});
			bridge = nextBridge;
			const liveBar = sessionLiveBar({
				compact: false,
				streaming: step.streaming,
				unanswered: nextBridge.active,
				decisionPending: false,
				startedS: null,
				testID: "live-turn-bar",
			});
			expect(nextBridge.active, `step ${index} bridge active`).toBe(
				step.expectBridgeActive,
			);
			if (step.expectBridgeActive) {
				expect(nextBridge.commandId, `step ${index} tracked id`).toBe("cmd-1");
				expect(liveBar, `step ${index} spec`).toMatchObject({
					unanswered: true,
				});
			} else {
				expect(nextBridge.commandId, `step ${index} inactive id`).toBeNull();
				expect(nextBridge.handledIds, `step ${index} tombstone`).toContain(
					"cmd-1",
				);
				expect(liveBar, `step ${index} spec`).toBeNull();
			}
			await render(step.entries, {
				sessionId,
				turnLive: step.streaming,
				pending: step.echoes.length > 0 ? PENDING : null,
				liveBar,
			});
			const props = tail();
			if (step.expectTailBar) {
				expect(props, `step ${index} tail bar`).toMatchObject({
					tier: "block",
				});
			} else {
				expect(props, `step ${index} tail bar`).toBeNull();
				expect(
					bars().some((bar) => bar.segmentActive),
					`step ${index} body live bar`,
				).toBe(false);
			}
		}
	});
});

describe("mounted session bridge host: React render-phase adjustment never re-arms retired echoes (R2 F1/F2)", () => {
	const settled = [
		row({ id: "u0", kind: "user", text: "earlier" }),
		row({ id: "a0", kind: "assistant", text: "earlier answer" }),
	];
	const mkEcho = (commandId: string): PendingEcho => ({
		commandId,
		text: `send ${commandId}`,
		imageCount: 0,
		op: "prompt",
		accepted: true,
	});

	/* Exact `[id].tsx:1359-1384` render-phase pattern: `useState` + synchronous
	 * `setBridgeState` during render, then `sessionLiveBar` into `TranscriptList`. */
	const SessionBridgeHost = (props: { input: LiveBarBridgeInput }) => {
		const [bridgeState, setBridgeState] = useState(() =>
			initialLiveBarBridge(
				props.input.sessionId,
				props.input.stopReason,
				props.input.ended,
			),
		);
		const nextBridge = nextLiveBarBridge(bridgeState, props.input);
		if (nextBridge !== bridgeState) setBridgeState(nextBridge);
		const liveBar = sessionLiveBar({
			compact: false,
			streaming: props.input.streaming,
			unanswered: nextBridge.active,
			decisionPending: false,
			startedS: null,
			testID: "live-turn-bar",
		});
		return createElement(TranscriptList, {
			sessionId: props.input.sessionId,
			entries: [...props.input.entries],
			streamingRowId: null,
			turnLive: props.input.streaming,
			testID: "test-transcript",
			pending: props.input.echoes.length > 0 ? PENDING : null,
			liveBar,
		});
	};

	const mountFrame = async (input: LiveBarBridgeInput) => {
		await act(async () =>
			root?.render(
				createElement(SessionBridgeHost, { key: input.sessionId, input }),
			),
		);
	};

	const expectNoTailBar = () => {
		expect(tail()).toBeNull();
		expect(bars().some((bar) => bar.segmentActive)).toBe(false);
	};

	it("F1: mounted host paints no tail bar after abort with [B, A] healthy echoes lingering, across 20 re-renders, then lights for new C", async () => {
		const sessionId = "f1-react-host";
		const frame = (
			echoes: PendingEcho[],
			stopReason = "",
		): LiveBarBridgeInput => ({
			sessionId,
			echoes,
			streaming: false,
			stopReason,
			ended: false,
			error: false,
			entries: settled,
		});
		const eA = mkEcho("cmd-A");
		const eB = mkEcho("cmd-B");
		const eC = mkEcho("cmd-C");

		await mountFrame(frame([eA]));
		expect(tail(), "A armed tail bar").not.toBeNull();
		await mountFrame(frame([eB, eA]));
		expect(tail(), "overlap still on A").not.toBeNull();

		await mountFrame(frame([eB, eA], "aborted"));
		expectNoTailBar();
		for (let i = 0; i < 20; i++) {
			await mountFrame(frame([eB, eA], "aborted"));
			expectNoTailBar();
		}

		await mountFrame(frame([eB, eA, eC], "aborted"));
		expect(tail(), "new send C arms tail bar").toMatchObject({ tier: "block" });
	});

	it("F2: mounted host never re-arms retired A after B arms and B's echo is withdrawn (error: false)", async () => {
		const sessionId = "f2-react-host";
		const frame = (
			echoes: PendingEcho[],
			stopReason: string,
		): LiveBarBridgeInput => ({
			sessionId,
			echoes,
			streaming: false,
			stopReason,
			ended: false,
			error: false,
			entries: settled,
		});
		const eA = mkEcho("cmd-A");
		const eB = mkEcho("cmd-B");

		await mountFrame(frame([eA], ""));
		expect(tail()).not.toBeNull();
		await mountFrame(frame([eA], "end_turn"));
		expectNoTailBar();
		await mountFrame(frame([eA, eB], "end_turn"));
		expect(tail(), "B fresh-armed tail bar").not.toBeNull();

		// B withdrawn pre-dispatch (`replyRevoked` -> `withdrawPendingEcho`), `error`
		// stays false and A's healthy echo is STILL in `echoes`.
		for (let i = 0; i < 20; i++) {
			await mountFrame(frame([eA], "end_turn"));
			expectNoTailBar();
		}
	});

	it("mounted host keeps `Thinking` tail bar continuous across outbox `waiting` -> projected row (no subtext gap), never lights for `exhausted`/`discarded`", async () => {
		const sessionId = "outbox-waiting-mounted";
		const frame = (
			echoes: PendingEcho[],
			entries: TranscriptEntry[],
		): LiveBarBridgeInput => ({
			sessionId,
			echoes,
			streaming: false,
			stopReason: "",
			ended: false,
			error: false,
			entries,
		});
		const base = mkEcho("cmd-1");
		const waiting: PendingEcho = { ...base, outbox: "waiting" };
		const projected = [...settled, row({ id: "cmd-1", kind: "user" })];

		await mountFrame(frame([base], settled));
		expect(tail()).toMatchObject({ tier: "block" });
		for (let i = 0; i < 10; i++) {
			await mountFrame(frame([waiting], settled));
			expect(tail(), `waiting tick ${i} tail bar`).toMatchObject({
				tier: "block",
			});
		}
		// User row projects: tail bar stays mounted with zero `null` frames.
		await mountFrame(frame([], projected));
		expect(tail()).toMatchObject({ tier: "block" });

		for (const outbox of ["exhausted", "discarded"] as const) {
			const coldId = `outbox-${outbox}-mounted`;
			await mountFrame({
				...frame([{ ...mkEcho("cmd-x"), outbox }], settled),
				sessionId: coldId,
			});
			expectNoTailBar();
		}
	});

	describe("explicit outbox Retry revival (D1) on the mounted session host", () => {
		afterEach(() => {
			clearPendingEchoes();
		});

		/** Full props of the mounted footer `LiveTurnBar` (to verify plain Thinking label). */
		const tailBarProps = (): Record<string, unknown> | null => {
			const footer = (host.props as { ListFooterComponent: React.ReactElement })
				.ListFooterComponent as React.ReactElement<{
				children?: React.ReactNode;
			}>;
			const found = Children.toArray(footer.props.children).filter(
				(child) => isValidElement(child) && child.type === LiveTurnBar,
			);
			expect(found.length).toBeLessThanOrEqual(1);
			const [bar] = found;
			return isValidElement(bar)
				? (bar.props as Record<string, unknown>)
				: null;
		};

		const expectThinkingTailBar = () => {
			expect(tail()).toMatchObject({ tier: "block" });
			const props = tailBarProps();
			expect(props?.testID).toBe("live-turn-bar");
			expect(props?.label ?? null).toBeNull();
			expect(bars().some((bar) => bar.segmentActive)).toBe(false);
		};

		it("revives Thinking on Retry after `exhausted` (real store `setPendingEchoOutbox`), holds 20 linger frames, and hands off via ACK -> projected row -> stream", async () => {
			const sessionId = "d1-mounted-retry-store";
			const id = "cmd-A";
			const inputNow = (
				over: Partial<LiveBarBridgeInput> = {},
			): LiveBarBridgeInput => {
				const entries = over.entries ?? settled;
				const held = pendingEchoFor(sessionId, id);
				const echoes =
					over.echoes ??
					(held === undefined ? [] : owedPendingEchoes([held], entries));
				return {
					sessionId,
					echoes,
					streaming: false,
					stopReason: "",
					ended: false,
					error: false,
					...over,
					entries,
				};
			};

			act(() => {
				registerPendingEcho(sessionId, {
					commandId: id,
					text: "send A",
					imageCount: 0,
					op: "prompt",
					accepted: false,
				});
			});
			await mountFrame(inputNow());
			expectThinkingTailBar();

			act(() => {
				setPendingEchoOutbox(sessionId, id, "waiting");
			});
			await mountFrame(inputNow());
			expectThinkingTailBar();
			const waitingEcho = pendingEchoFor(sessionId, id);
			if (waitingEcho === undefined) throw new Error("missing waiting echo");
			expect(pendingEchoCaption(waitingEcho, false)).toBeNull();

			// Outbox exhausts: Retry/Discard row shows stopped caption, `Thinking` off.
			act(() => {
				setPendingEchoOutbox(sessionId, id, "exhausted");
			});
			await mountFrame(inputNow());
			expectNoTailBar();
			const exhaustedEcho = pendingEchoFor(sessionId, id);
			if (exhaustedEcho === undefined)
				throw new Error("missing exhausted echo");
			expect(pendingEchoCaption(exhaustedEcho, false)).toBe(
				"couldn’t deliver — stopped trying",
			);

			// Reader taps Retry: `outbox.retryNow` flips `exhausted -> waiting` under
			// the SAME commandId BEFORE the network attempt resolves.
			act(() => {
				setPendingEchoOutbox(sessionId, id, "waiting");
			});
			const retryInput = inputNow();
			await mountFrame(retryInput);
			expectThinkingTailBar();
			const retryEcho = pendingEchoFor(sessionId, id);
			if (retryEcho === undefined) throw new Error("missing retry echo");
			expect(pendingEchoCaption(retryEcho, false)).toBeNull();

			// 20 linger re-renders on the same mounted host: `Thinking` never drops.
			for (let i = 0; i < 20; i++) {
				await mountFrame({ ...retryInput, echoes: [...retryInput.echoes] });
				expectThinkingTailBar();
			}

			// Retry lands (ACK): `markPendingEchoAccepted` clears `outbox`, no gap.
			act(() => {
				markPendingEchoAccepted(sessionId, id);
			});
			await mountFrame(inputNow());
			expectThinkingTailBar();

			// User row projects into `entries` (echo filtered out by `usePendingEchoes`).
			const projected = [...settled, row({ id, kind: "user", text: "send A" })];
			await mountFrame(inputNow({ entries: projected }));
			expectThinkingTailBar();

			// Stream starts before the first stream row: `streaming` drives the SAME
			// tail bar (bridge `unanswered` off, zero visual dropout).
			await mountFrame(inputNow({ entries: projected, streaming: true }));
			expectThinkingTailBar();

			// First running tool row makes `plan.newestTurn` carry its own turn bar:
			// the tail yields to exactly one live bar in the body.
			await mountFrame(
				inputNow({
					entries: [...projected, { ...tool("running"), id: "tc-cmd-A" }],
					streaming: true,
				}),
			);
			expect(tail()).toBeNull();
			expect(
				bars().filter((bar) => bar.kind === "bar" && bar.segmentActive),
			).toHaveLength(1);
		});

		it("revives on a second exhaustion + Retry and on an ended session (`ended: true`), and never lights for un-retried `exhausted` echoes", async () => {
			const sessionId = "d1-mounted-repeat";
			const id = "cmd-R";
			const withOutbox = (
				commandId: string,
				outbox: PendingEcho["outbox"],
			): PendingEcho => ({
				commandId,
				text: `send ${commandId}`,
				imageCount: 0,
				op: "prompt",
				accepted: false,
				...(outbox === undefined ? {} : { outbox }),
			});
			const frame = (
				echoes: PendingEcho[],
				over: Partial<LiveBarBridgeInput> = {},
			): LiveBarBridgeInput => ({
				sessionId,
				echoes,
				streaming: false,
				stopReason: "",
				ended: false,
				error: false,
				entries: settled,
				...over,
			});

			await mountFrame(frame([withOutbox(id, "waiting")]));
			expectThinkingTailBar();
			for (let cycle = 0; cycle < 2; cycle++) {
				await mountFrame(frame([withOutbox(id, "exhausted")]));
				expectNoTailBar();
				await mountFrame(frame([withOutbox(id, "waiting")]));
				expectThinkingTailBar();
			}

			// Ended session Retry: fresh mount keyed by a new sessionId, `ended: true`.
			const endedSession = "d1-mounted-ended";
			const endedId = "cmd-ended";
			const endedFrame = (outbox: PendingEcho["outbox"]) =>
				frame([withOutbox(endedId, outbox)], {
					sessionId: endedSession,
					ended: true,
				});
			await mountFrame(endedFrame("waiting"));
			expectThinkingTailBar();
			await mountFrame(endedFrame("exhausted"));
			expectNoTailBar();
			await mountFrame(endedFrame("waiting"));
			expectThinkingTailBar();
			for (let i = 0; i < 10; i++) {
				await mountFrame(endedFrame("waiting"));
				expectThinkingTailBar();
			}

			// Unrelated `exhausted` echo E alone never lights `Thinking` on mount.
			await mountFrame(
				frame([withOutbox("cmd-EX", "exhausted")], {
					sessionId: "cold-exhausted-only",
				}),
			);
			expectNoTailBar();
		});

		it("F2 trace with an unrelated `exhausted` echo E lingering alongside retired A: neither re-arms across 20 mounted frames", async () => {
			const sessionId = "f2-with-exhausted-sibling";
			const eA = mkEcho("cmd-A");
			const eB = mkEcho("cmd-B");
			const eE: PendingEcho = {
				commandId: "cmd-E",
				text: "stopped E",
				imageCount: 0,
				op: "prompt",
				accepted: false,
				outbox: "exhausted",
			};
			const frame = (echoes: PendingEcho[]): LiveBarBridgeInput => ({
				sessionId,
				echoes,
				streaming: false,
				stopReason: "end_turn",
				ended: false,
				error: false,
				entries: settled,
			});

			await mountFrame({ ...frame([eA]), stopReason: "" });
			expect(tail()).not.toBeNull();
			await mountFrame(frame([eA, eE]));
			expectNoTailBar();
			await mountFrame(frame([eA, eE, eB]));
			expect(tail()).not.toBeNull();
			for (let i = 0; i < 20; i++) {
				await mountFrame(frame([eA, eE]));
				expectNoTailBar();
			}
		});
	});

	describe("composer `unconfirmed` kept-row Retry on the mounted host (R3-MAJOR-1)", () => {
		afterEach(async () => {
			// Unmount first (outer afterEach also unmounts; `root` is null-safe), then
			// clear the store so no mounted subscriber is notified outside `act`.
			await act(async () => root?.unmount());
			root = null;
			clearPendingEchoes();
		});

		/** Every `nextLiveBarBridge` output produced during a render/act step. */
		const renderPasses: LiveBarBridgeState[] = [];

		/** Real `usePendingEchoes` subscription + verbatim `[id].tsx` render-phase
		 *  `useState` adjustment feeding the real `TranscriptList`. */
		const StoreBridgeHost = (props: {
			sessionId: string;
			entries: TranscriptEntry[];
			error: boolean;
			streaming?: boolean;
		}) => {
			const streaming = props.streaming ?? false;
			const echoes = usePendingEchoes(props.sessionId, props.entries);
			const input: LiveBarBridgeInput = {
				sessionId: props.sessionId,
				echoes,
				streaming,
				stopReason: "",
				ended: false,
				error: props.error,
				entries: props.entries,
			};
			const [bridgeState, setBridgeState] = useState(() =>
				initialLiveBarBridge(input.sessionId, input.stopReason, input.ended),
			);
			const nextBridge = nextLiveBarBridge(bridgeState, input);
			renderPasses.push(nextBridge);
			if (nextBridge !== bridgeState) setBridgeState(nextBridge);
			const liveBar = sessionLiveBar({
				compact: false,
				streaming: input.streaming,
				unanswered: nextBridge.active,
				decisionPending: false,
				startedS: null,
				testID: "live-turn-bar",
			});
			return createElement(TranscriptList, {
				sessionId: input.sessionId,
				entries: [...input.entries],
				streamingRowId: null,
				turnLive: input.streaming,
				testID: "test-transcript",
				pending: input.echoes.length > 0 ? PENDING : null,
				liveBar,
			});
		};

		const tailBarProps = (): Record<string, unknown> | null => {
			const footer = (host.props as { ListFooterComponent: React.ReactElement })
				.ListFooterComponent as React.ReactElement<{
				children?: React.ReactNode;
			}>;
			const found = Children.toArray(footer.props.children).filter(
				(child) => isValidElement(child) && child.type === LiveTurnBar,
			);
			expect(found.length).toBeLessThanOrEqual(1);
			const [bar] = found;
			return isValidElement(bar)
				? (bar.props as Record<string, unknown>)
				: null;
		};

		const expectThinkingTailBar = () => {
			expect(tail()).toMatchObject({ tier: "block" });
			const props = tailBarProps();
			expect(props?.testID).toBe("live-turn-bar");
			expect(props?.label ?? null).toBeNull();
			expect(bars().some((bar) => bar.segmentActive)).toBe(false);
		};

		const renderStore = async (props: {
			sessionId: string;
			entries: TranscriptEntry[];
			error: boolean;
			streaming?: boolean;
		}) => {
			renderPasses.length = 0;
			await act(async () => {
				root?.render(createElement(StoreBridgeHost, { ...props }));
			});
			return [...renderPasses];
		};

		const fakeDraft = (text: string) => {
			const state = { text };
			const draft: EchoDraft = {
				read: () => ({ text: state.text.trim(), imageCount: 0 }),
				clear: () => {
					state.text = "";
				},
				restore: (t) => {
					state.text = t;
				},
				prepend: (t) => {
					state.text = state.text.trim() === "" ? t : `${t}\n${state.text}`;
				},
			};
			return { state, draft };
		};

		it.each(["batched", "error-first", "echo-first"] as const)(
			"Retry after kept `unconfirmed` failure revives Thinking (%s order), holds through outbox waiting -> ACK -> projected row -> stream",
			async (order) => {
				const sessionId = `mounted-composer-retry-${order}`;
				const id = "cmd-mounted-retained-uuid";
				const text = "send A";
				const envelope: ContinuationEnvelope = {
					op: "prompt",
					command_id: id,
					text,
				};
				const { state: draftState, draft } = fakeDraft(text);

				// 1. Send A paints echo -> mounted host shows plain `Thinking`.
				const painted: PaintedEcho = paintPendingEcho(
					sessionId,
					envelope,
					{ text, images: undefined },
					draft,
				);
				const tapPasses = await renderStore({
					sessionId,
					entries: settled,
					error: false,
				});
				expect(tapPasses.length).toBeLessThanOrEqual(3);
				expectThinkingTailBar();

				// 2. Fails `unconfirmed` with a non-empty newer draft (`error` line below).
				const newerDraft = "newer words in composer";
				act(() => {
					draftState.text = newerDraft;
					unpaintPendingEcho(
						sessionId,
						painted,
						{ text, images: [] },
						draft,
						"unconfirmed",
					);
				});
				const failPasses = await renderStore({
					sessionId,
					entries: settled,
					error: true,
				});
				expect(failPasses.length).toBeLessThanOrEqual(3);
				const failedState = failPasses[failPasses.length - 1];
				if (failedState === undefined) throw new Error("missing failed state");
				expect(failedState.active).toBe(false);
				expect(failedState.handledIds).not.toContain(id);
				expectNoTailBar();
				const failedEcho = pendingEchoFor(sessionId, id);
				if (failedEcho === undefined) throw new Error("missing failed echo");
				expect(pendingEchoCaption(failedEcho, false)).toBe(
					"not confirmed — retry below",
				);

				// 3. Retry: `setError(null)` and `paintPendingEcho` in the three orders.
				const repaint = () =>
					paintPendingEcho(
						sessionId,
						envelope,
						{ text: draftState.text.trim(), images: undefined },
						draft,
					);
				let revivedState: LiveBarBridgeState;
				if (order === "batched") {
					renderPasses.length = 0;
					await act(async () => {
						root?.render(
							createElement(StoreBridgeHost, {
								sessionId,
								entries: settled,
								error: false,
							}),
						);
						repaint();
					});
					expect(renderPasses.length).toBeLessThanOrEqual(3);
					const last = renderPasses[renderPasses.length - 1];
					if (last === undefined) throw new Error("missing batched state");
					revivedState = last;
				} else if (order === "error-first") {
					const errCleared = await renderStore({
						sessionId,
						entries: settled,
						error: false,
					});
					expect(errCleared.length).toBeLessThanOrEqual(3);
					expect(errCleared[errCleared.length - 1]?.active).toBe(false);
					expectNoTailBar();
					renderPasses.length = 0;
					await act(async () => {
						repaint();
					});
					expect(renderPasses.length).toBeLessThanOrEqual(3);
					const last = renderPasses[renderPasses.length - 1];
					if (last === undefined) throw new Error("missing revived state");
					revivedState = last;
				} else {
					// Repaint notifies subscribers BEFORE `setError(null)` renders.
					renderPasses.length = 0;
					await act(async () => {
						repaint();
					});
					expect(renderPasses.length).toBeLessThanOrEqual(3);
					expect(renderPasses[renderPasses.length - 1]?.active).toBe(false);
					expectNoTailBar();
					const errCleared = await renderStore({
						sessionId,
						entries: settled,
						error: false,
					});
					expect(errCleared.length).toBeLessThanOrEqual(3);
					const last = errCleared[errCleared.length - 1];
					if (last === undefined)
						throw new Error("missing error-cleared state");
					revivedState = last;
				}

				expect(revivedState.active).toBe(true);
				expect(revivedState.commandId).toBe(id);
				expect(draftState.text).toBe(newerDraft);
				expectThinkingTailBar();

				// 20 reference-stable linger frames (identical props & store snapshot).
				for (let i = 0; i < 20; i++) {
					const lingerPasses = await renderStore({
						sessionId,
						entries: settled,
						error: false,
					});
					expect(lingerPasses).toHaveLength(1);
					expect(lingerPasses[0]).toBe(revivedState);
					expectThinkingTailBar();
				}

				// 4. Outbox backgrounds the retry (`waiting`): still `Thinking`, same ref.
				renderPasses.length = 0;
				await act(async () => {
					setPendingEchoOutbox(sessionId, id, "waiting");
				});
				expect(renderPasses[renderPasses.length - 1]).toBe(revivedState);
				expectThinkingTailBar();

				// 5. ACK -> projected user row -> streaming hand-off.
				renderPasses.length = 0;
				await act(async () => {
					markPendingEchoAccepted(sessionId, id);
				});
				expect(renderPasses[renderPasses.length - 1]).toBe(revivedState);
				expectThinkingTailBar();

				const projected = [...settled, row({ id, kind: "user", text })];
				const projectedPasses = await renderStore({
					sessionId,
					entries: projected,
					error: false,
				});
				expect(projectedPasses.length).toBeLessThanOrEqual(3);
				expect(projectedPasses[projectedPasses.length - 1]).toBe(revivedState);
				expectThinkingTailBar();

				await renderStore({
					sessionId,
					entries: projected,
					error: false,
					streaming: true,
				});
				expectThinkingTailBar();
				expect(renderPasses[renderPasses.length - 1]?.sawStreaming).toBe(true);
			},
		);

		it("mounted host never lights `Thinking` for a `refused` kept row (`not sent — tap to put back`)", async () => {
			const sessionId = "mounted-refused-row";
			const id = "cmd-mounted-refused";
			const text = "send refused";
			const envelope: ContinuationEnvelope = {
				op: "prompt",
				command_id: id,
				text,
			};
			const { state: draftState, draft } = fakeDraft(text);
			const painted = paintPendingEcho(
				sessionId,
				envelope,
				{ text, images: undefined },
				draft,
			);
			await renderStore({ sessionId, entries: settled, error: false });
			expectThinkingTailBar();

			await act(async () => {
				draftState.text = "different draft now";
				unpaintPendingEcho(
					sessionId,
					painted,
					{ text, images: [] },
					draft,
					"refused",
				);
			});
			await renderStore({ sessionId, entries: settled, error: true });
			expectNoTailBar();
			const refusedEcho = pendingEchoFor(sessionId, id);
			if (refusedEcho === undefined) throw new Error("missing refused echo");
			expect(pendingEchoCaption(refusedEcho, false)).toBe(
				"not sent — tap to put back",
			);
			expect(puttable(refusedEcho)).toBe(true);

			// Even after `error` clears, a `refused` row stays dark across 20 frames.
			for (let i = 0; i < 20; i++) {
				const passes = await renderStore({
					sessionId,
					entries: settled,
					error: false,
				});
				expect(passes).toHaveLength(1);
				expect(passes[0]?.active).toBe(false);
				expectNoTailBar();
			}
		});
	});
});
