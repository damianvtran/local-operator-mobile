import { afterEach, describe, expect, it } from "vitest";

import type { TranscriptEntry } from "@/contracts";
import {
	SPACING_TIER_CLASS,
	spacingTiersOf,
	tailSpacingTier,
} from "@/features/session/components/trace-rail";
import {
	initialLiveBarBridge,
	type LiveBarBridgeInput,
	type LiveBarBridgeState,
	type LiveBarSpec,
	nextLiveBarBridge,
	sessionLiveBar,
	sessionWorkingRegion,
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
	putBackPendingEcho,
	puttable,
	registerPendingEcho,
	setPendingEchoOutbox,
	unpaintPendingEcho,
} from "@/features/session/pending-echo";
import { condensePlan } from "@/features/session/turn-condensing";
import type { ContinuationEnvelope } from "@/relay/retry-envelope";
import { sessionStatusLayout } from "@/ui/size-class";

const input = {
	compact: false,
	streaming: true,
	decisionPending: false,
	startedS: 4,
	testID: "live-turn-bar",
};

describe("sessionLiveBar: who asks for the bar on the session screen", () => {
	it("a running turn asks, seeded with the wire's age", () => {
		expect(sessionLiveBar(input)).toEqual({
			elapsedS: 4,
			testID: "live-turn-bar",
		});
		expect(sessionLiveBar({ ...input, startedS: null })?.elapsedS).toBe(0);
	});

	/* The tablet is the same call as the phone: the layout is not an input. Its
	 * inline working line painted a second live indicator beside the shimmering
	 * turn bar from the first reasoning frame (measured at 834x1194: two live
	 * indicators in 8 of 9 samples), so the tablet gets the bar and yields the line
	 * (`sessionWorkingRegion`). Before this, the tablet's `tray: false` returned
	 * null here and both painted. */
	it("a tablet (834 pt, no tray) asks exactly as a phone does", () => {
		expect(sessionLiveBar(input)).not.toBeNull();
	});

	it.each([
		["short landscape keeps the working line", { compact: true }],
		["an idle session", { streaming: false }],
		["a pending ask or approval", { decisionPending: true }],
	])("%s: no bar", (_name, over) => {
		expect(sessionLiveBar({ ...input, ...over })).toBeNull();
	});
});

/**
 * The session route's decision, end to end through the real functions it calls
 * (`sessionStatusLayout` for the layout, `sessionLiveBar` for the ask,
 * `sessionWorkingRegion` for the inline region): at every layout, while a turn
 * is live, exactly one of {transcript bar, working line} is the indicator.
 */
describe("one live indicator per layout (the route's real decision)", () => {
	const decide = (over: {
		width: number;
		compact: boolean;
		streaming?: boolean;
		decisionPending?: boolean;
	}) => {
		const layout = sessionStatusLayout(over.width, over.compact);
		const bar = sessionLiveBar({
			...input,
			compact: over.compact,
			streaming: over.streaming ?? true,
			decisionPending: over.decisionPending ?? false,
		});
		const working = sessionWorkingRegion(bar, "WORKING");
		return { layout, bar, working };
	};

	it("tablet 834x1194 streaming: the bar, and the inline working region is null", () => {
		const { layout, bar, working } = decide({ width: 834, compact: false });
		expect(layout.inlineSecondary).toBe(true);
		expect(bar).not.toBeNull();
		expect(working).toBeNull();
	});

	it("tablet with a pending decision: no bar, the working line stays", () => {
		const { bar, working } = decide({
			width: 834,
			compact: false,
			decisionPending: true,
		});
		expect(bar).toBeNull();
		expect(working).toBe("WORKING");
	});

	it("tablet idle: no bar and the line is whatever the projection says", () => {
		const { bar, working } = decide({
			width: 834,
			compact: false,
			streaming: false,
		});
		expect(bar).toBeNull();
		expect(working).toBe("WORKING");
	});

	it("short landscape 844x390: unchanged, no bar and the line stays in its sheet", () => {
		const { layout, bar, working } = decide({ width: 844, compact: true });
		expect(layout.inlineSecondary).toBe(false);
		expect(layout.statusSheet).toBe(true);
		expect(bar).toBeNull();
		expect(working).toBe("WORKING");
	});

	it("portrait phone 390x844: the bar; the inline region is not drawn", () => {
		const { layout, bar } = decide({ width: 390, compact: false });
		expect(layout.inlineSecondary).toBe(false);
		expect(bar).not.toBeNull();
	});
});

const row = (
	over: Partial<TranscriptEntry> & Pick<TranscriptEntry, "id" | "kind">,
): TranscriptEntry => ({
	text: "x",
	tool_call_id: "",
	tool_name: "bash",
	tool_state: "running",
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

/**
 * The hand-over: the tail bar and the real bar that replaces it take the SAME
 * vertical tier in the same slot. A tail bar that sat flush while the real bar got
 * `pt-2` after a user row moved the bar 8 pt (measured: 149.1 -> 157.1 at 390).
 */
describe("tailSpacingTier: the live tail takes the tier the real bar will", () => {
	const user = row({ id: "u1", kind: "user" });
	const planOf = (entries: TranscriptEntry[]) =>
		condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});
	const realBarTier = (entries: TranscriptEntry[]) => {
		const after = planOf(entries);
		const real = after.items.find((i) => i.kind === "bar");
		expect(real).toBeDefined();
		return spacingTiersOf(after.items).get(real?.id ?? "");
	};

	it("after the opening user row: block (pt-2), as the real turn bar", () => {
		const tail = tailSpacingTier(planOf([user]).items, false);
		expect(tail).toBe(realBarTier([user, row({ id: "t1", kind: "tool" })]));
		expect(SPACING_TIER_CLASS[tail]).toBe("pt-2");
	});

	it("after the reader's pending message: block (a user row above)", () => {
		expect(tailSpacingTier([], true)).toBe("block");
	});

	it("after answer prose: block, as the bar that follows prose", () => {
		const prose = row({ id: "a1", kind: "assistant", text: "Checking" });
		expect(tailSpacingTier(planOf([user, prose]).items, false)).toBe(
			realBarTier([user, prose, row({ id: "t1", kind: "tool" })]),
		);
	});

	it("flush at the very top, and after a trace line", () => {
		expect(tailSpacingTier([], false)).toBe("first");
		const items = planOf([row({ id: "t0", kind: "tool" })]).items;
		expect(tailSpacingTier(items, false)).toBe("trace");
	});
});

const echo = (over: Partial<PendingEcho> = {}): PendingEcho => ({
	commandId: "cmd-1",
	text: "reopen and run",
	imageCount: 0,
	op: "prompt",
	accepted: false,
	...over,
});

describe("sessionLiveBar: pre-stream sends on the session screen", () => {
	const preStream = {
		compact: false,
		streaming: false,
		decisionPending: false,
		startedS: null,
		testID: "live-turn-bar",
	};

	it("an unanswered pre-stream send / wake asks for plain Thinking with unanswered set", () => {
		const bar = sessionLiveBar({
			...preStream,
			unanswered: true,
		});
		expect(bar).toEqual({
			elapsedS: 0,
			testID: "live-turn-bar",
			unanswered: true,
		});
		/* `label` omitted is `LiveTurnBar`'s catalogued "Thinking" — never a
		 * "Reopening…" or "Starting with …" label that would transition later. */
		expect(bar).not.toHaveProperty("label");
	});

	it("a non-turn slash command (`/help` style: composer `sending`, nothing unanswered, not streaming) asks for NO bar (MINOR-1)", () => {
		// `sending` is no longer even an input to `sessionLiveBar`: the composer's
		// flag goes true for `/help` and `/model`, which return before
		// `paintPendingEcho` and never start a turn. Without a healthy echo or a
		// `streaming` flag, neither the bridge nor `sessionLiveBar` asks.
		const bridge = nextLiveBarBridge(
			initialLiveBarBridge("s1", ""),
			bridgeInput({ echoes: [] }),
		);
		expect(bridge.active).toBe(false);
		expect(
			sessionLiveBar({ ...preStream, unanswered: bridge.active }),
		).toBeNull();
		expect(sessionLiveBar(preStream)).toBeNull();
	});

	it("an ACK'd pre-stream send (echo `accepted: true` still pending) keeps asking", () => {
		const echoes = [echo({ accepted: true })];
		const bridge = nextLiveBarBridge(
			initialLiveBarBridge("s1", ""),
			bridgeInput({ echoes, streaming: false }),
		);
		expect(bridge.active).toBe(true);
		expect(bridge.commandId).toBe("cmd-1");
		expect(
			sessionLiveBar({
				...preStream,
				unanswered: bridge.active,
			}),
		).toEqual({
			elapsedS: 0,
			testID: "live-turn-bar",
			unanswered: true,
		});
	});

	it("carries continuity through `streaming: true` and propagates `unanswered` only while needed", () => {
		const liveUnanswered = sessionLiveBar({
			...preStream,
			streaming: true,
			startedS: 3,
			unanswered: true,
		});
		expect(liveUnanswered).toEqual({
			elapsedS: 3,
			testID: "live-turn-bar",
			unanswered: true,
		});
		// Once `streaming` carries the turn, `unanswered` is no longer forced on.
		expect(
			sessionLiveBar({
				...preStream,
				streaming: true,
				startedS: 3,
				unanswered: false,
			}),
		).toEqual({ elapsedS: 3, testID: "live-turn-bar" });
	});

	it.each([
		["short landscape", { compact: true }],
		["a pending ask or approval", { decisionPending: true }],
		["idle (not streaming, nothing unanswered)", {}],
	])("%s: no bar even when unanswered is otherwise offered", (_name, over) => {
		const overInput = over as { compact?: boolean; decisionPending?: boolean };
		const isIdle = !overInput.compact && !overInput.decisionPending;
		expect(
			sessionLiveBar({
				...preStream,
				...overInput,
				unanswered: !isIdle,
			}),
		).toBeNull();
	});
});

function bridgeInput(
	over: Partial<LiveBarBridgeInput> = {},
): LiveBarBridgeInput {
	return {
		sessionId: "s1",
		echoes: [],
		streaming: false,
		stopReason: "",
		ended: false,
		error: false,
		entries: [],
		...over,
	};
}

/**
 * Simulate React's render-phase state adjustment (`if (next !== state)
 * setState(next)` in `[id].tsx`) to fixed point on ONE input frame BEFORE commit
 * and paint. A single-pass `nextLiveBarBridge` loop misses retire-then-readopt
 * ping-pongs inside one commit — this catches both non-convergence and the state
 * that would actually paint.
 */
const settleBridge = (
	prev: LiveBarBridgeState,
	input: LiveBarBridgeInput,
): LiveBarBridgeState => {
	let state = prev;
	for (let i = 0; i < 8; i++) {
		const next = nextLiveBarBridge(state, input);
		if (next === state) return state;
		state = next;
	}
	throw new Error("bridge failed to converge within 8 render-phase passes");
};

type CommittedFrame = {
	bridge: LiveBarBridgeState;
	spec: LiveBarSpec | null;
	tailShown: boolean;
};

/**
 * Drive input frames through `settleBridge` and return what `[id].tsx` and
 * `TranscriptList` commit for each frame (`spec` from `sessionLiveBar`,
 * `tailShown` from `TranscriptList`'s verbatim `liveBarWanted` over `condensePlan`).
 */
const renderFrames = (
	frames: readonly LiveBarBridgeInput[],
	initial?: LiveBarBridgeState,
): CommittedFrame[] => {
	const first = frames[0];
	let bridge =
		initial ??
		initialLiveBarBridge(
			first?.sessionId ?? "s1",
			first?.stopReason ?? "",
			first?.ended ?? false,
		);
	return frames.map((frame) => {
		bridge = settleBridge(bridge, frame);
		const spec = sessionLiveBar({
			compact: false,
			streaming: frame.streaming,
			unanswered: bridge.active,
			decisionPending: false,
			startedS: frame.streaming ? 2 : null,
			testID: "live-turn-bar",
		});
		const plan = condensePlan({
			entries: frame.entries,
			expanded: new Set(),
			latch: new Map(),
			live: frame.streaming,
		});
		const tailShown =
			spec !== null &&
			!plan.newestTurn.carried &&
			(plan.newestTurn.active || spec.unanswered === true);
		return { bridge, spec, tailShown };
	});
};

const liveBarFor = (
	state: LiveBarBridgeState,
	frame: Partial<LiveBarBridgeInput> = {},
	barOver: Partial<Parameters<typeof sessionLiveBar>[0]> = {},
) => {
	const input = bridgeInput(frame);
	const next = nextLiveBarBridge(state, input);
	const liveBar: LiveBarSpec | null = sessionLiveBar({
		compact: false,
		streaming: input.streaming,
		unanswered: next.active,
		decisionPending: false,
		startedS: input.streaming ? 2 : null,
		testID: "live-turn-bar",
		...barOver,
	});
	const plan = condensePlan({
		entries: input.entries,
		expanded: new Set(),
		latch: new Map(),
		live: input.streaming,
	});
	// Verbatim from `TranscriptList`:
	const liveBarWanted =
		liveBar !== null &&
		!plan.newestTurn.carried &&
		(plan.newestTurn.active || liveBar.unanswered === true);
	return { next, input, liveBar, plan, liveBarWanted };
};

/**
 * Negative oracle for the bridge (`streaming` false unless the frame says so):
 * `bridge.active` is false AND the `sessionLiveBar` spec the route would build
 * is null (pre-stream) or carries no `unanswered` override (streaming).
 */
const expectBridgeStopped = (r: ReturnType<typeof liveBarFor>) => {
	expect(r.next.active).toBe(false);
	if (r.input.streaming) {
		expect(r.liveBar).not.toBeNull();
		expect(r.liveBar).not.toHaveProperty("unanswered");
	} else {
		expect(r.liveBar).toBeNull();
		expect(r.liveBarWanted).toBe(false);
	}
};

describe("nextLiveBarBridge: healthy echoes arm the bridge, failures and stopped outbox states never do", () => {
	const prior = [
		row({ id: "u0", kind: "user" }),
		row({ id: "a0", kind: "assistant", text: "done" }),
	];

	it("both unacknowledged and ACK'd healthy echoes keep the bridge active", () => {
		for (const accepted of [false, true]) {
			const r = liveBarFor(initialLiveBarBridge("s1"), {
				entries: prior,
				echoes: [echo({ accepted })],
			});
			expect(r.next.commandId).toBe("cmd-1");
			expect(r.next.active).toBe(true);
			expect(r.liveBar?.unanswered).toBe(true);
		}
	});

	it.each(["refused", "unconfirmed"] as const)(
		"no bar for a `%s` failure echo — on cold open and after an earlier healthy frame",
		(failure) => {
			for (const accepted of [false, true]) {
				const cold = liveBarFor(initialLiveBarBridge("s1"), {
					entries: prior,
					echoes: [echo({ accepted, failure })],
				});
				expectBridgeStopped(cold);
				expect(cold.next.commandId).toBeNull();

				const armed = liveBarFor(initialLiveBarBridge("s1"), {
					entries: prior,
					echoes: [echo({ accepted: false })],
				});
				expect(armed.next.active).toBe(true);
				const failed = liveBarFor(armed.next, {
					entries: prior,
					echoes: [echo({ accepted, failure })],
				});
				expectBridgeStopped(failed);
				// Later frames with the failed row still listed never re-arm it.
				expectBridgeStopped(
					liveBarFor(failed.next, {
						entries: prior,
						echoes: [echo({ accepted, failure })],
					}),
				);
			}
		},
	);

	it.each(["exhausted", "discarded"] as const)(
		"no bar for a stopped outbox `%s` echo on cold open or when `streaming` is false after an arm",
		(outbox) => {
			const cold = liveBarFor(initialLiveBarBridge("s1"), {
				entries: prior,
				echoes: [echo({ accepted: false, outbox })],
			});
			expectBridgeStopped(cold);

			const armed = liveBarFor(initialLiveBarBridge("s1"), {
				entries: prior,
				echoes: [echo({ accepted: false })],
			});
			const outboxed = liveBarFor(armed.next, {
				entries: prior,
				echoes: [echo({ accepted: false, outbox })],
			});
			expectBridgeStopped(outboxed);
			expectBridgeStopped(
				liveBarFor(outboxed.next, {
					entries: prior,
					echoes: [echo({ accepted: false, outbox })],
				}),
			);
		},
	);

	it("an echo withdrawn WITHOUT its row projecting (pre-dispatch failure) ends the bridge immediately", () => {
		const armed = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [echo({ accepted: false })],
		});
		expect(armed.next.active).toBe(true);
		const withdrawn = liveBarFor(armed.next, {
			entries: prior,
			echoes: [],
		});
		expectBridgeStopped(withdrawn);
	});

	it("never lights on a cold-opened idle transcript that merely ends in a user row", () => {
		const cold = liveBarFor(initialLiveBarBridge("s1"), {
			entries: [row({ id: "old-user", kind: "user" })],
		});
		expectBridgeStopped(cold);
		expect(cold.next.commandId).toBeNull();
	});

	it('a stale stop_reason "aborted" from the PREVIOUS turn never drops a new send\'s bridge', () => {
		// Bridge arms at tap while stop_reason is still the previous turn's "aborted".
		let state = liveBarFor(initialLiveBarBridge("s1", "aborted"), {
			entries: prior,
			echoes: [echo({ accepted: false })],
			stopReason: "aborted",
		}).next;
		expect(state.active).toBe(true);
		state = liveBarFor(state, {
			entries: prior,
			echoes: [echo({ accepted: true })],
			stopReason: "aborted",
		}).next;
		// User row projected into entries, runtime.streaming still false, and
		// stop_reason still stale "aborted": bridge must STILL hold.
		const projected = [...prior, row({ id: "cmd-1", kind: "user" })];
		for (let frame = 0; frame < 5; frame++) {
			const r = liveBarFor(state, {
				entries: projected,
				echoes: [],
				streaming: false,
				stopReason: "aborted",
			});
			expect(r.next.active).toBe(true);
			expect(r.next.stopReasonAtStart).toBe("aborted");
			expect(r.liveBar?.unanswered).toBe(true);
			expect(r.liveBar).not.toHaveProperty("label");
			expect(r.liveBarWanted).toBe(true);
			state = r.next;
		}
	});

	it("stale stop_reason 'aborted' at arm on an ENDED session also holds until streaming", () => {
		let state = initialLiveBarBridge("s1", "aborted", true);
		const tap = liveBarFor(state, {
			entries: prior,
			echoes: [echo({ accepted: false })],
			stopReason: "aborted",
			ended: true,
		});
		expect(tap.next.active).toBe(true);
		state = tap.next;
		const projected = liveBarFor(state, {
			entries: [...prior, row({ id: "cmd-1", kind: "user" })],
			echoes: [],
			stopReason: "aborted",
			ended: true,
			streaming: false,
		});
		expect(projected.next.active).toBe(true);
		expect(projected.liveBar?.unanswered).toBe(true);
	});

	it("compact and decisionPending suppress the bar even if the bridge is active", () => {
		const compact = liveBarFor(
			initialLiveBarBridge("s1"),
			{ echoes: [echo({ accepted: false })] },
			{ compact: true },
		);
		expect(compact.next.active).toBe(true);
		expect(compact.liveBar).toBeNull();
		const decision = liveBarFor(
			initialLiveBarBridge("s1"),
			{ echoes: [echo({ accepted: false })] },
			{ decisionPending: true },
		);
		expect(decision.next.active).toBe(true);
		expect(decision.liveBar).toBeNull();
	});

	it("session switch resets latches and stop snapshot cleanly for the new session", () => {
		const s1Armed = liveBarFor(initialLiveBarBridge("s1"), {
			sessionId: "s1",
			entries: [row({ id: "u0", kind: "user" })],
			echoes: [echo({ commandId: "cmd-1", accepted: false })],
			streaming: false,
		}).next;
		expect(s1Armed.active).toBe(true);
		const s1 = liveBarFor(s1Armed, {
			sessionId: "s1",
			entries: [row({ id: "cmd-1", kind: "user" })],
			echoes: [],
			streaming: true,
		}).next;
		expect(s1.sawStreaming).toBe(true);
		expect(s1.active).toBe(false);
		// s2 is an ended session with a fresh send and same command-id string reused:
		// s1's sawStreaming / sawWake / commandId must NOT leak into s2.
		const s2 = liveBarFor(s1, {
			sessionId: "s2",
			entries: [],
			echoes: [echo({ commandId: "cmd-1" })],
			ended: true,
			stopReason: "",
			streaming: false,
		});
		expect(s2.next.sessionId).toBe("s2");
		expect(s2.next.active).toBe(true);
		expect(s2.next.sawStreaming).toBe(false);
		expect(s2.next.sawWake).toBe(false);
		expect(s2.liveBar?.unanswered).toBe(true);
	});

	it("returns the SAME reference when inputs imply no state change (no render loop)", () => {
		const armed = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [echo({ accepted: false })],
		}).next;
		const same = nextLiveBarBridge(
			armed,
			bridgeInput({
				entries: prior,
				echoes: [echo({ accepted: false })],
			}),
		);
		expect(same).toBe(armed);

		const idle = initialLiveBarBridge("s1");
		expect(nextLiveBarBridge(idle, bridgeInput({ entries: prior }))).toBe(idle);
		const retired = liveBarFor(armed, {
			entries: prior,
			echoes: [],
		}).next;
		expect(retired.active).toBe(false);
		// Unchanged empty-echo input keeps `retired` reference-equal.
		expect(
			nextLiveBarBridge(retired, bridgeInput({ entries: prior, echoes: [] })),
		).toBe(retired);
		// A retirement with a healthy echo STILL listed tombstones it; subsequent
		// linger frames (even after `error` clears) keep returning that same state.
		const retiredLingering = liveBarFor(armed, {
			entries: prior,
			echoes: [echo({ accepted: true })],
			error: true,
		}).next;
		expect(retiredLingering.active).toBe(false);
		expect(
			nextLiveBarBridge(
				retiredLingering,
				bridgeInput({
					entries: prior,
					echoes: [echo({ accepted: true })],
					error: false,
				}),
			),
		).toBe(retiredLingering);
	});
});

describe("nextLiveBarBridge: uniform terminal gates apply with or without a lingering echo (R1-M1)", () => {
	const prior = [
		row({ id: "u0", kind: "user" }),
		row({ id: "a0", kind: "assistant", text: "done" }),
	];
	const projected = [...prior, row({ id: "cmd-1", kind: "user" })];

	const armHealthy = (over: Partial<LiveBarBridgeInput> = {}) => {
		const r = liveBarFor(
			initialLiveBarBridge("s1", over.stopReason ?? "", over.ended ?? false),
			{
				entries: prior,
				echoes: [echo({ accepted: false })],
				...over,
			},
		);
		expect(r.next.active).toBe(true);
		return r.next;
	};

	it.each([
		["aborted", "aborted"],
		["end_turn", "end_turn"],
	])(
		"post-send stop_reason change to %s disarms BOTH with echo still listed and after row projection, and never re-lights",
		(_label, stopReason) => {
			const armed = armHealthy({ stopReason: "" });
			for (const keepEcho of [true, false]) {
				const frame = {
					entries: keepEcho ? prior : projected,
					echoes: keepEcho ? [echo({ accepted: true })] : [],
					streaming: false,
					stopReason,
				};
				const stopped = liveBarFor(armed, frame);
				expectBridgeStopped(stopped);
				// Echo has no timeout and is NOT withdrawn on abort: later frames
				// still listing it (or still showing our tail row) must not re-arm.
				let state = stopped.next;
				for (let i = 0; i < 5; i++) {
					const again = liveBarFor(state, frame);
					expectBridgeStopped(again);
					expect(again.next).toBe(state);
					state = again.next;
				}
			}
		},
	);

	it("ended-again (`true -> false -> true`) disarms while healthy echo is still listed AND after echo resolved, and never re-lights", () => {
		for (const keepEcho of [true, false]) {
			const armEnded = armHealthy({ ended: true, stopReason: "" });
			expect(armEnded.sawWake).toBe(false);
			// Session wakes: header dot leaves `ended`.
			const woke = liveBarFor(armEnded, {
				entries: keepEcho ? prior : projected,
				echoes: keepEcho ? [echo({ accepted: true })] : [],
				ended: false,
				stopReason: "",
				streaming: false,
			});
			expect(woke.next.active).toBe(true);
			expect(woke.next.sawWake).toBe(true);

			// Session becomes ended AGAIN before `streaming` ever ran.
			const endedAgainFrame = {
				entries: keepEcho ? prior : projected,
				echoes: keepEcho ? [echo({ accepted: true })] : [],
				ended: true,
				stopReason: "",
				streaming: false,
			};
			const stopped = liveBarFor(woke.next, endedAgainFrame);
			expectBridgeStopped(stopped);
			expect(stopped.liveBarWanted).toBe(false);
			let state = stopped.next;
			for (let i = 0; i < 5; i++) {
				const again = liveBarFor(state, endedAgainFrame);
				expectBridgeStopped(again);
				state = again.next;
			}
		}
	});

	it("session live at arm (`ended: false`) that ends before streaming disarms too (both echo present and projected)", () => {
		for (const keepEcho of [true, false]) {
			const armed = armHealthy({ ended: false });
			expect(armed.sawWake).toBe(true);
			const stopped = liveBarFor(armed, {
				entries: keepEcho ? prior : projected,
				echoes: keepEcho ? [echo({ accepted: true })] : [],
				ended: true,
				streaming: false,
			});
			expectBridgeStopped(stopped);
		}
	});

	it.each([
		["stop_reason unchanged", ""],
		["stop_reason end_turn", "end_turn"],
	])(
		"streaming true -> false NEVER re-lights for an unprojected `accepted` steer echo lingering in `echoes` on EVERY frame (%s)",
		(_name, afterStopReason) => {
			// Healthy steer echo painted while not yet streaming; stays `accepted`
			// and UNPROJECTED through the whole stream and after the turn ends.
			const steerEcho = echo({ op: "steer", accepted: false });
			const tap = liveBarFor(initialLiveBarBridge("s1"), {
				entries: prior,
				echoes: [steerEcho],
				streaming: false,
				stopReason: "",
			});
			expect(tap.next.active).toBe(true);
			expect(tap.liveBar?.unanswered).toBe(true);

			const steerRow = row({
				id: "cmd-1",
				kind: "steer",
				text: "reopen and run",
			});
			const streamed = liveBarFor(tap.next, {
				entries: [...prior, steerRow],
				echoes: [echo({ ...steerEcho, accepted: true })],
				streaming: true,
				stopReason: "",
			});
			// Handed over to streaming: `active` false, spec non-null via `streaming`.
			expectBridgeStopped(streamed);
			expect(streamed.next.sawStreaming).toBe(true);

			// Turn aborts/ends while echo STILL sits in `input.echoes` on every frame.
			let state = streamed.next;
			for (let frame = 0; frame < 8; frame++) {
				const after = liveBarFor(state, {
					entries: [...prior, steerRow],
					echoes: [echo({ ...steerEcho, accepted: true })],
					streaming: false,
					stopReason: afterStopReason,
				});
				expectBridgeStopped(after);
				expect(after.liveBar).toBeNull();
				expect(after.next.commandId).toBeNull();
				expect(after.next.handledIds).toContain("cmd-1");
				state = after.next;
			}
		},
	);

	it("`error: true` ends the bridge with healthy echo present AND after row projected, and clearing error never re-arms a lingering echo", () => {
		const withEcho = liveBarFor(armHealthy(), {
			entries: prior,
			echoes: [echo({ accepted: true })],
			error: true,
			streaming: false,
		});
		expectBridgeStopped(withEcho);
		// Error sentence later cleared while stale healthy echo still listed:
		expectBridgeStopped(
			liveBarFor(withEcho.next, {
				entries: prior,
				echoes: [echo({ accepted: true })],
				error: false,
				streaming: false,
			}),
		);

		const afterRow = liveBarFor(armHealthy(), {
			entries: projected,
			echoes: [],
			error: true,
			streaming: false,
		});
		expectBridgeStopped(afterRow);
	});

	it("retired commandId NEVER re-arms from its lingering healthy echo (any retire cause), while a NEW commandId CAN arm fresh", () => {
		const causes = ["streaming", "stopReason", "error"] as const;
		for (const cause of causes) {
			const echoA = echo({
				commandId: "cmd-A",
				accepted: false,
				text: "send A",
			});
			const armA = liveBarFor(initialLiveBarBridge("s1"), {
				entries: prior,
				echoes: [echoA],
				stopReason: "",
				error: false,
				streaming: false,
			});
			expect(armA.next.active).toBe(true);

			let retired: LiveBarBridgeState;
			if (cause === "streaming") {
				const during = liveBarFor(armA.next, {
					entries: [...prior, row({ id: "cmd-A", kind: "user" })],
					echoes: [echo({ ...echoA, accepted: true })],
					streaming: true,
					stopReason: "",
					error: false,
				});
				expectBridgeStopped(during);
				retired = during.next;
			} else if (cause === "stopReason") {
				const after = liveBarFor(armA.next, {
					entries: prior,
					echoes: [echo({ ...echoA, accepted: true })],
					streaming: false,
					stopReason: "aborted",
					error: false,
				});
				expectBridgeStopped(after);
				retired = after.next;
			} else {
				const after = liveBarFor(armA.next, {
					entries: prior,
					echoes: [echo({ ...echoA, accepted: true })],
					streaming: false,
					stopReason: "",
					error: true,
				});
				expectBridgeStopped(after);
				retired = after.next;
			}
			expect(retired.commandId).toBeNull();
			expect(retired.handledIds).toContain("cmd-A");

			// A's healthy echo lingers (no timeout, not withdrawn on failure/abort).
			// Subsequent frames (even with error cleared and stopReason re-snapshotted
			// only on a NEW id) never re-arm A.
			const lingeringA = [echo({ ...echoA, accepted: true })];
			const postStopReason =
				cause === "streaming" ? "" : retired.stopReasonAtStart;
			const afterStop = cause === "stopReason" ? "aborted" : postStopReason;
			for (let i = 0; i < 4; i++) {
				const linger = liveBarFor(retired, {
					entries: prior,
					echoes: lingeringA,
					stopReason: afterStop,
					error: false,
					streaming: false,
				});
				expectBridgeStopped(linger);
				expect(linger.next.commandId).toBeNull();
				expect(linger.next.handledIds).toContain("cmd-A");
			}

			// NEW send B (`cmd-B` != `cmd-A`) arrives AFTER A retired, while A's echo
			// STILL lingers ahead of B in `echoes`, and stop_reason has since become
			// "aborted" mid-history: B fresh-arms with a NEW stopReasonAtStart snapshot.
			const echoB = echo({
				commandId: "cmd-B",
				accepted: false,
				text: "send B",
			});
			const armB = liveBarFor(retired, {
				entries: prior,
				echoes: [echo({ ...echoA, accepted: true }), echoB],
				stopReason: "aborted",
				error: false,
				streaming: false,
			});
			expect(armB.next.commandId).toBe("cmd-B");
			expect(armB.next.active).toBe(true);
			expect(armB.next.stopReasonAtStart).toBe("aborted");
			expect(armB.liveBar?.unanswered).toBe(true);
			expect(armB.liveBar).not.toHaveProperty("label");

			// B's row projects (A's old echo STILL lingering in `echoes`): B's bridge
			// is keyed on B's id and tail row, never confused by A, then hands over.
			const bProjected = liveBarFor(armB.next, {
				entries: [...prior, row({ id: "cmd-B", kind: "user", text: "send B" })],
				echoes: [echo({ ...echoA, accepted: true })],
				stopReason: "aborted",
				error: false,
				streaming: false,
			});
			expect(bProjected.next.active).toBe(true);
			expect(bProjected.next.commandId).toBe("cmd-B");
			expect(bProjected.liveBar?.unanswered).toBe(true);
		}
	});

	it("never switches commandId or stopReasonAtStart mid-bridge when healthy echoes overlap", () => {
		const echoA = echo({ commandId: "cmd-A", text: "A" });
		const echoB = echo({ commandId: "cmd-B", text: "B" });
		const armed = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [echoA],
			stopReason: "",
		}).next;
		expect(armed.commandId).toBe("cmd-A");

		// Overlapping echoes: B listed FIRST (so neither FIRST-healthy nor
		// LAST-healthy selection may swap away from tracked A).
		const overlap = liveBarFor(armed, {
			entries: prior,
			echoes: [echoB, echoA],
			stopReason: "",
		});
		expect(overlap.next.commandId).toBe("cmd-A");
		expect(overlap.next.stopReasonAtStart).toBe("");
		expect(overlap.next.active).toBe(true);

		// A's echo vanishes WITHOUT A's row projecting while B's healthy echo is
		// still listed: A's bridge ENDS (pre-dispatch withdrawal) — it does NOT
		// silently re-target B on the same armed frame, and both A and healthy B
		// present on that retirement frame are tombstoned in `handledIds`.
		const withdrawnA = liveBarFor(overlap.next, {
			entries: prior,
			echoes: [echoB],
			stopReason: "",
		});
		expectBridgeStopped(withdrawnA);
		expect(withdrawnA.next.commandId).toBeNull();
		// A's echo already left `input.echoes` on this frame, so only currently
		// present healthy B is tombstoned — B never re-arms on linger frames.
		expect(withdrawnA.next.handledIds).toEqual(["cmd-B"]);
		expect(nextLiveBarBridge(withdrawnA.next, withdrawnA.input)).toBe(
			withdrawnA.next,
		);
	});

	it("order independence: user row projects (echo retired) before POST ACK settles — still bridged", () => {
		const tail = [...prior, row({ id: "cmd-1", kind: "user" })];
		const tap = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [echo({ accepted: true })],
			streaming: false,
			error: false,
		});
		// Frame A: SSE projection delivered the user row and retired the echo before
		// the POST fetch ACK frame (`sending` would still have been true on d7d891c4).
		const rowBeforeAck = liveBarFor(tap.next, {
			entries: tail,
			echoes: [],
			streaming: false,
			error: false,
		});
		expect(rowBeforeAck.next.active).toBe(true);
		expect(rowBeforeAck.liveBar?.unanswered).toBe(true);
		expect(rowBeforeAck.liveBarWanted).toBe(true);
		// Frame B: POST ACK settles (no bridge input change), `streaming` still false.
		const afterAck = liveBarFor(rowBeforeAck.next, {
			entries: tail,
			echoes: [],
			streaming: false,
			error: false,
		});
		expect(afterAck.next).toBe(rowBeforeAck.next);
		expect(afterAck.next.active).toBe(true);
		expect(afterAck.liveBar?.unanswered).toBe(true);
		expect(afterAck.liveBar).not.toHaveProperty("label");
	});
});

/**
 * PRIMARY operator scenario (manager real-path capture M2 on `health-ended` with
 * `slow=8000`): on an ended session the header dot (`ended = health === "ended"`)
 * stays `true` through ACK and past the SSE user-row projection — until a new live
 * `pid` projects — and on mock-relay `streaming` is still false then too. The
 * bridge must NEVER drop `Thinking` at ACK; it drops `unanswered` only on hand-over
 * to `streaming`.
 */
describe("nextLiveBarBridge: ended session initial wake never drops at ACK (M2)", () => {
	const settledEarlier = [
		row({ id: "u0", kind: "user", text: "earlier question" }),
		row({ id: "a0", kind: "assistant", text: "earlier answer" }),
	];
	const userRow = row({ id: "cmd-1", kind: "user", text: "reopen and run" });

	it.each([false, true])(
		"stays `active` and `unanswered` from tap echo -> ACK'd echo -> projected row while `ended` stays true -> hands over cleanly at `streaming` (ended false at stream=%s)",
		(endedAtStream) => {
			let state = initialLiveBarBridge("s1", "", true);
			const preStreamSteps: {
				name: string;
				frame: Partial<LiveBarBridgeInput>;
			}[] = [
				{
					name: "tap (unacknowledged echo)",
					frame: {
						entries: settledEarlier,
						echoes: [echo({ accepted: false })],
						ended: true,
						streaming: false,
					},
				},
				{
					name: "waking before ACK (echo still unacknowledged)",
					frame: {
						entries: settledEarlier,
						echoes: [echo({ accepted: false })],
						ended: true,
						streaming: false,
					},
				},
				{
					name: "POST ACK 200 (echo accepted:true still listed, header still Ended)",
					frame: {
						entries: settledEarlier,
						echoes: [echo({ accepted: true })],
						ended: true,
						streaming: false,
					},
				},
				{
					name: "SSE user row projected (echo removed, header STILL Ended, streaming still false)",
					frame: {
						entries: [...settledEarlier, userRow],
						echoes: [],
						ended: true,
						streaming: false,
					},
				},
			];

			for (const step of preStreamSteps) {
				const r = liveBarFor(state, {
					stopReason: "",
					error: false,
					...step.frame,
				});
				expect(r.next.active, step.name).toBe(true);
				expect(r.next.commandId, step.name).toBe("cmd-1");
				expect(r.next.sawWake, step.name).toBe(false);
				expect(r.next.stopReasonAtStart, step.name).toBe("");
				expect(r.liveBar, step.name).toEqual({
					elapsedS: 0,
					testID: "live-turn-bar",
					unanswered: true,
				});
				expect(r.liveBar).not.toHaveProperty("label");
				expect(r.liveBarWanted, step.name).toBe(true);
				expect(sessionWorkingRegion(r.liveBar, "WORKING")).toBeNull();
				state = r.next;
			}

			// Stay active INDEFINITELY after projection while `ended` and `streaming`
			// are unchanged — no timeout, no drop at ~ms 8713, no decay at 10s/30s.
			let prev = state;
			for (let tick = 0; tick < 30; tick++) {
				const r = liveBarFor(state, {
					entries: [...settledEarlier, userRow],
					echoes: [],
					ended: true,
					streaming: false,
					stopReason: "",
					error: false,
				});
				expect(r.next.active, `linger tick ${tick}`).toBe(true);
				expect(r.next).toBe(prev);
				expect(r.liveBar?.unanswered).toBe(true);
				expect(r.liveBarWanted).toBe(true);
				prev = r.next;
			}
			state = prev;

			// Also the reverse ACK/projection interleaving (`echoes` emptied on the
			// same frame its user row lands): threading the ALREADY-armed bridge
			// holds `active` while `ended` stays true. (Starting from an unarmed
			// initial bridge with only a tail user row would be a cold open.)
			const echoStillListed = liveBarFor(initialLiveBarBridge("s1", "", true), {
				entries: settledEarlier,
				echoes: [echo({ accepted: true })],
				ended: true,
				streaming: false,
				stopReason: "",
			});
			expect(echoStillListed.next.active).toBe(true);
			const earlyEmpty = liveBarFor(echoStillListed.next, {
				entries: [...settledEarlier, userRow],
				echoes: [],
				ended: true,
				streaming: false,
				stopReason: "",
				error: false,
			});
			expect(earlyEmpty.next.active).toBe(true);
			expect(earlyEmpty.liveBar?.unanswered).toBe(true);

			// `streaming: true` arrives: bridge sets `active: false` (hands over to the
			// stream); `sessionLiveBar` is still non-null via `streaming` WITHOUT
			// `unanswered`, so `TranscriptList` uses `plan.newestTurn` cleanly.
			const streamed = liveBarFor(state, {
				entries: [...settledEarlier, userRow],
				echoes: [],
				ended: endedAtStream,
				streaming: true,
				stopReason: "",
			});
			expect(streamed.next.active).toBe(false);
			expect(streamed.next.sawStreaming).toBe(true);
			expect(streamed.liveBar).toEqual({
				elapsedS: 2,
				testID: "live-turn-bar",
			});
			expect(streamed.liveBar).not.toHaveProperty("unanswered");
			expect(streamed.liveBar).not.toHaveProperty("label");
			expect(streamed.liveBarWanted).toBe(true);

			// Even if `ended` stays true at stream start, once stream ends the bridge
			// never re-lights.
			const afterStream = liveBarFor(streamed.next, {
				entries: [...settledEarlier, userRow, row({ id: "t1", kind: "tool" })],
				echoes: [],
				ended: endedAtStream,
				streaming: false,
				stopReason: "end_turn",
			});
			expectBridgeStopped(afterStream);
		},
	);
});

/**
 * The pure hand-off sequence, threading the exact bridge state and
 * `sessionLiveBar` `[id].tsx` runs and applying `TranscriptList`'s `liveBarWanted`
 * rule over `condensePlan`. Proves no frame asks for `null` before hand-over and
 * no frame paints zero live indicators or two at once — both on a live session
 * and on an ended session whose header stays `ended` through wake.
 */
describe("send-to-turn hand-off sequence (pure `liveBarWanted` proof)", () => {
	const settledEarlier = [
		row({ id: "u0", kind: "user", text: "earlier question" }),
		row({ id: "a0", kind: "assistant", text: "earlier answer" }),
	];
	const userRow = row({ id: "cmd-1", kind: "user", text: "reopen and run" });
	const toolRunning = row({
		id: "tc-new",
		kind: "tool",
		tool_name: "bash",
		tool_state: "running",
	});

	const frames: {
		name: string;
		entries: TranscriptEntry[];
		pendingEchoes: PendingEcho[];
		streaming: boolean;
		carriedByTurn: boolean;
	}[] = [
		{
			name: "tap (wake not started yet)",
			entries: settledEarlier,
			pendingEchoes: [echo({ accepted: false })],
			streaming: false,
			carriedByTurn: false,
		},
		{
			name: "wake still running (beforeSend preparing)",
			entries: settledEarlier,
			pendingEchoes: [echo({ accepted: false })],
			streaming: false,
			carriedByTurn: false,
		},
		{
			name: "POST ACK (accepted echo still pending)",
			entries: settledEarlier,
			pendingEchoes: [echo({ accepted: true })],
			streaming: false,
			carriedByTurn: false,
		},
		{
			name: "user row projected, runtime.streaming still false for a frame",
			entries: [...settledEarlier, userRow],
			pendingEchoes: [],
			streaming: false,
			carriedByTurn: false,
		},
		{
			name: "user row projected, runtime.streaming now true",
			entries: [...settledEarlier, userRow],
			pendingEchoes: [],
			streaming: true,
			carriedByTurn: false,
		},
		{
			name: "first tool row / carried turn bar (segmentActive)",
			entries: [...settledEarlier, userRow, toolRunning],
			pendingEchoes: [],
			streaming: true,
			carriedByTurn: true,
		},
	];

	const runSequence = (ended: boolean) => {
		let state = initialLiveBarBridge("s1", "", ended);
		return frames.map((f) => {
			const r = liveBarFor(state, {
				entries: f.entries,
				echoes: f.pendingEchoes,
				streaming: f.streaming,
				ended,
			});
			state = r.next;
			return {
				...r,
				name: f.name,
				carriedByTurn: f.carriedByTurn,
				echoCount: f.pendingEchoes.length,
			};
		});
	};

	it.each([false, true])(
		"ended=%s: never returns a null spec and never changes label from tap to carried hand-off",
		(ended) => {
			for (const r of runSequence(ended)) {
				expect(r.liveBar, r.name).not.toBeNull();
				expect(r.liveBar?.label ?? null).toBeNull();
				expect(r.liveBar?.testID).toBe("live-turn-bar");
			}
		},
	);

	it.each([false, true])(
		"ended=%s: TranscriptList's liveBarWanted yields exactly one live indicator on every frame",
		(ended) => {
			runSequence(ended).forEach((r) => {
				expect(r.plan.newestTurn.carried, r.name).toBe(r.carriedByTurn);
				expect(r.liveBarWanted, r.name).toBe(!r.carriedByTurn);
				const liveIndicators =
					(r.liveBarWanted ? 1 : 0) + (r.plan.newestTurn.carried ? 1 : 0);
				expect(liveIndicators, r.name).toBe(1);
				if (r.liveBarWanted) {
					const tier = tailSpacingTier(r.plan.items, r.echoCount > 0);
					expect(tier, r.name).toBe("block");
				}
			});
		},
	);
});

describe("nextLiveBarBridge: handledIds tombstones + atomic retire (R2 F1/F2)", () => {
	const prior = [
		row({ id: "u0", kind: "user" }),
		row({ id: "a0", kind: "assistant", text: "done" }),
	];
	const echoA = echo({ commandId: "cmd-A", text: "send A", accepted: true });
	const echoB = echo({ commandId: "cmd-B", text: "send B", accepted: true });
	const echoC = echo({ commandId: "cmd-C", text: "send C", accepted: false });

	const expectDark = (f: CommittedFrame) => {
		expect(f.bridge.active).toBe(false);
		expect(f.spec).toBeNull();
		expect(f.tailShown).toBe(false);
	};

	it("F1: abort stopReason with overlapping healthy echoes [B, A] retires A atomically, never adopts B on React's pre-commit re-render, and later arms only NEW C", () => {
		const armFrame = bridgeInput({
			entries: prior,
			echoes: [echoA],
			stopReason: "",
			streaming: false,
			error: false,
		});
		const overlapFrame = bridgeInput({
			entries: prior,
			echoes: [echoB, echoA],
			stopReason: "",
			streaming: false,
			error: false,
		});
		const initial = renderFrames([armFrame, overlapFrame]);
		expect(initial[0]?.bridge.active).toBe(true);
		expect(initial[0]?.bridge.commandId).toBe("cmd-A");
		expect(initial[0]?.spec?.unanswered).toBe(true);
		expect(initial[1]?.bridge.active).toBe(true);
		expect(initial[1]?.bridge.commandId).toBe("cmd-A");
		expect(initial[1]?.spec?.unanswered).toBe(true);

		const abortFrame = bridgeInput({
			entries: prior,
			echoes: [echoB, echoA],
			stopReason: "aborted",
			streaming: false,
			error: false,
		});
		const prev = initial[1];
		if (prev === undefined) throw new Error("missing overlap frame");
		const [aborted] = renderFrames([abortFrame], prev.bridge);
		if (aborted === undefined) throw new Error("missing abort frame");
		expectDark(aborted);
		expect(aborted.bridge.commandId).toBeNull();
		expect(aborted.bridge.handledIds).toEqual(["cmd-B", "cmd-A"]);
		// Committed state is already a fixed point: zero further re-renders.
		expect(nextLiveBarBridge(aborted.bridge, abortFrame)).toBe(aborted.bridge);

		// 20 identical linger frames with [B, A] still healthy and listed: never re-light,
		// and return the exact same state reference every time.
		const linger = renderFrames(
			Array.from({ length: 20 }, () => abortFrame),
			aborted.bridge,
		);
		for (const f of linger) {
			expectDark(f);
			expect(f.bridge).toBe(aborted.bridge);
		}

		// A genuinely NEW send C (not in handledIds) still arms fresh alongside [B, A].
		const cFrame = bridgeInput({
			entries: prior,
			echoes: [echoB, echoA, echoC],
			stopReason: "aborted",
			streaming: false,
			error: false,
		});
		const [cArmed] = renderFrames([cFrame], aborted.bridge);
		if (cArmed === undefined) throw new Error("missing C frame");
		expect(cArmed.bridge.active).toBe(true);
		expect(cArmed.bridge.commandId).toBe("cmd-C");
		expect(cArmed.spec?.unanswered).toBe(true);
		expect(cArmed.tailShown).toBe(true);
	});

	it("F1 via `error: true`: armed A with [B, A] retires atomically, converges (no ping-pong), stays dark while error holds AND after error clears", () => {
		const errorFrame = bridgeInput({
			entries: prior,
			echoes: [echoB, echoA],
			stopReason: "",
			streaming: false,
			error: true,
		});
		const [armed, errored] = renderFrames([
			bridgeInput({ entries: prior, echoes: [echoA], error: false }),
			errorFrame,
		]);
		expect(armed?.bridge.active).toBe(true);
		if (errored === undefined) throw new Error("missing error frame");
		expectDark(errored);
		expect(errored.bridge.handledIds).toEqual(["cmd-B", "cmd-A"]);

		const duringError = renderFrames(
			Array.from({ length: 20 }, () => errorFrame),
			errored.bridge,
		);
		for (const f of duringError) {
			expectDark(f);
			expect(f.bridge).toBe(errored.bridge);
		}

		// Error sentence later cleared while both stale healthy echoes remain listed.
		const clearedFrame = { ...errorFrame, error: false };
		const afterClear = renderFrames(
			Array.from({ length: 20 }, () => clearedFrame),
			errored.bridge,
		);
		for (const f of afterClear) {
			expectDark(f);
			expect(f.bridge).toBe(errored.bridge);
		}
	});

	it("F1 via ended-again: armed A (sawWake latched) with [B, A] retires on ended-again and neither A nor B re-arms on linger frames", () => {
		let state = initialLiveBarBridge("s1", "", true);
		state = settleBridge(
			state,
			bridgeInput({ entries: prior, echoes: [echoA], ended: true }),
		);
		expect(state.active).toBe(true);
		expect(state.sawWake).toBe(false);
		state = settleBridge(
			state,
			bridgeInput({ entries: prior, echoes: [echoB, echoA], ended: false }),
		);
		expect(state.active).toBe(true);
		expect(state.sawWake).toBe(true);
		expect(state.commandId).toBe("cmd-A");

		const endedAgain = bridgeInput({
			entries: prior,
			echoes: [echoB, echoA],
			ended: true,
			streaming: false,
			error: false,
		});
		const [stopped] = renderFrames([endedAgain], state);
		if (stopped === undefined) throw new Error("missing ended-again frame");
		expectDark(stopped);

		const lingerFrames = [
			...Array.from({ length: 20 }, () => endedAgain),
			...Array.from({ length: 20 }, () => ({ ...endedAgain, ended: false })),
		];
		for (const f of renderFrames(lingerFrames, stopped.bridge)) {
			expectDark(f);
			expect(f.bridge).toBe(stopped.bridge);
		}
	});

	it("F2: retired A never re-arms after B fresh-arms and B's echo is withdrawn pre-dispatch (error: false, A's healthy echo still listed)", () => {
		const u0Only = [row({ id: "u0", kind: "user" })];
		const armA = bridgeInput({
			entries: u0Only,
			echoes: [echoA],
			stopReason: "",
			streaming: false,
			error: false,
		});
		const retireA = bridgeInput({
			entries: u0Only,
			echoes: [echoA],
			stopReason: "end_turn",
			streaming: false,
			error: false,
		});
		const armB = bridgeInput({
			entries: u0Only,
			echoes: [echoA, echoB],
			stopReason: "end_turn",
			streaming: false,
			error: false,
		});
		const steps = renderFrames([armA, retireA, armB]);
		const retiredA = steps[1];
		if (retiredA === undefined) throw new Error("missing retire A frame");
		expect(steps[0]?.bridge.active).toBe(true);
		expect(steps[0]?.bridge.commandId).toBe("cmd-A");
		expectDark(retiredA);
		expect(retiredA.bridge.handledIds).toContain("cmd-A");
		expect(steps[2]?.bridge.active).toBe(true);
		expect(steps[2]?.bridge.commandId).toBe("cmd-B");
		expect(steps[2]?.spec?.unanswered).toBe(true);
		const armedB = steps[2];
		if (armedB === undefined) throw new Error("missing B frame");

		// B withdrawn via replyRevoked()/withdrawPendingEcho: NO user row for B in
		// `entries` (last row is earlier `u0`), `error` stays false, retired A's
		// healthy echo is STILL in `echoes`.
		const withdrawnB = bridgeInput({
			entries: u0Only,
			echoes: [echoA],
			stopReason: "end_turn",
			streaming: false,
			error: false,
		});
		const [afterWithdraw] = renderFrames([withdrawnB], armedB.bridge);
		if (afterWithdraw === undefined) throw new Error("missing withdraw frame");
		expectDark(afterWithdraw);
		expect(afterWithdraw.bridge.commandId).toBeNull();
		expect(afterWithdraw.bridge.handledIds).toEqual(["cmd-A"]);

		const linger = renderFrames(
			Array.from({ length: 20 }, () => withdrawnB),
			afterWithdraw.bridge,
		);
		for (const f of linger) {
			expectDark(f);
			expect(f.bridge).toBe(afterWithdraw.bridge);
		}
	});

	it("picks the LAST (newest) unhandled healthy echo on cold idle adoption, never a handled one", () => {
		const cold = renderFrames([
			bridgeInput({ entries: prior, echoes: [echoA, echoB, echoC] }),
		]);
		expect(cold[0]?.bridge.commandId).toBe("cmd-C");
		expect(cold[0]?.bridge.active).toBe(true);
	});

	it("bounds `handledIds` to the last 64 ids across >64 sequential sends and keeps reference equality when unchanged", () => {
		let state = initialLiveBarBridge("s1");
		let listed: PendingEcho[] = [];
		let stopReason = "end_turn";
		for (let i = 0; i < 80; i++) {
			const id = `cmd-${i}`;
			// `handledIds` only retains ids still healthy in `input.echoes`, so keep
			// a sliding window of <=64 lingering healthy echoes (real sessions list
			// far fewer). Older retired ids stay tombstoned while still in window.
			listed = [
				...listed,
				echo({ commandId: id, text: id, accepted: true }),
			].slice(-64);
			const tap = bridgeInput({
				entries: prior,
				echoes: listed,
				stopReason,
				streaming: false,
				error: false,
			});
			const armed = settleBridge(state, tap);
			expect(armed.active).toBe(true);
			expect(armed.commandId).toBe(id);
			expect(armed.handledIds).toContain(id);
			expect(armed.handledIds.length).toBeLessThanOrEqual(64);
			// Unchanged input on the armed bridge is reference-equal (`prev`).
			expect(nextLiveBarBridge(armed, tap)).toBe(armed);

			stopReason = `stop-${i}`;
			const retire = bridgeInput({
				entries: prior,
				echoes: listed,
				stopReason,
				streaming: false,
				error: false,
			});
			state = settleBridge(armed, retire);
			expect(state.active).toBe(false);
			expect(state.commandId).toBeNull();
			expect(state.handledIds).toContain(id);
			expect(state.handledIds.length).toBeLessThanOrEqual(64);
			// Unchanged idle input with tombstoned echoes still listed returns `prev`.
			expect(nextLiveBarBridge(state, retire)).toBe(state);
		}
		expect(state.handledIds).toHaveLength(64);
		expect(state.handledIds).toEqual(
			Array.from({ length: 64 }, (_, k) => `cmd-${k + 16}`),
		);
	});
});

describe("nextLiveBarBridge: outbox `waiting` rides `Thinking` continuously (no subtext), `exhausted`/`discarded` never do", () => {
	const prior = [
		row({ id: "u0", kind: "user" }),
		row({ id: "a0", kind: "assistant", text: "done" }),
	];
	const userRow = row({ id: "cmd-1", kind: "user", text: "reopen and run" });

	it("a cold `outbox: waiting` echo (no failure) arms `unanswered` Thinking and has no subtext caption", () => {
		const waiting = echo({ accepted: false, outbox: "waiting" });
		const r = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [waiting],
			streaming: false,
		});
		expect(r.next.active).toBe(true);
		expect(r.liveBar).toEqual({
			elapsedS: 0,
			testID: "live-turn-bar",
			unanswered: true,
		});
		expect(r.liveBarWanted).toBe(true);
		expect(pendingEchoCaption(waiting, false)).toBeNull();
	});

	it.each([false, true])(
		"ended=%s: healthy echo -> `outbox: waiting` -> ACK'd waiting -> projected user row keeps `Thinking` with ZERO bridge or `tailShown` gap and NO subtext",
		(ended) => {
			const initial = initialLiveBarBridge("s1", "", ended);
			const mkFrame = (
				echoes: PendingEcho[],
				entries: TranscriptEntry[],
				streaming = false,
			): LiveBarBridgeInput => ({
				sessionId: "s1",
				echoes,
				streaming,
				stopReason: "",
				ended,
				// Ambiguous 504 into outbox `waiting` leaves composer.error null.
				error: false,
				entries,
			});
			const tapEcho = echo({ accepted: false });
			const waitingEcho = echo({ accepted: false, outbox: "waiting" });
			const ackWaitingEcho = echo({ accepted: true, outbox: "waiting" });

			const sequence: LiveBarBridgeInput[] = [
				mkFrame([tapEcho], prior),
				mkFrame([waitingEcho], prior),
				...Array.from({ length: 10 }, () => mkFrame([waitingEcho], prior)),
				mkFrame([ackWaitingEcho], prior),
				mkFrame([tapEcho], prior),
				mkFrame([], [...prior, userRow]),
				...Array.from({ length: 10 }, () => mkFrame([], [...prior, userRow])),
			];
			const committed = renderFrames(sequence, initial);
			const first = committed[0];
			if (first === undefined) throw new Error("missing first frame");
			expect(first.bridge.active).toBe(true);
			for (const [index, f] of committed.entries()) {
				expect(f.bridge.active, `frame ${index} bridge active`).toBe(true);
				// Identical armed bridge reference on EVERY pre-stream frame: not even
				// a render-phase state transition, let alone a dropout.
				expect(f.bridge, `frame ${index} reference stability`).toBe(
					first.bridge,
				);
				expect(f.spec, `frame ${index} spec`).toEqual({
					elapsedS: 0,
					testID: "live-turn-bar",
					unanswered: true,
				});
				expect(f.tailShown, `frame ${index} tailShown`).toBe(true);
			}
			expect(pendingEchoCaption(tapEcho, false)).toBeNull();
			expect(pendingEchoCaption(waitingEcho, false)).toBeNull();
			expect(pendingEchoCaption(ackWaitingEcho, false)).toBeNull();

			// Streaming hand-off still hands over cleanly to `streaming`.
			const streamFrame = mkFrame([], [...prior, userRow], true);
			const [streamed] = renderFrames(
				[streamFrame],
				committed[committed.length - 1]?.bridge,
			);
			expect(streamed?.bridge.active).toBe(false);
			expect(streamed?.spec).not.toBeNull();
			expect(streamed?.spec).not.toHaveProperty("unanswered");
			expect(streamed?.tailShown).toBe(true);
		},
	);

	it("`outbox: waiting` -> `exhausted` or `discarded` (unprojected) stops `Thinking` and never re-lights even if a stale sibling waiting echo lingers", () => {
		const waitingA = echo({
			commandId: "cmd-A",
			accepted: false,
			outbox: "waiting",
		});
		const waitingW = echo({
			commandId: "cmd-W",
			accepted: false,
			outbox: "waiting",
		});
		for (const stop of ["exhausted", "discarded"] as const) {
			const stopA = echo({ commandId: "cmd-A", accepted: false, outbox: stop });
			const cold = liveBarFor(initialLiveBarBridge("s1"), {
				entries: prior,
				echoes: [echo({ commandId: "cmd-EX", accepted: false, outbox: stop })],
			});
			expectBridgeStopped(cold);
			expect(cold.next.commandId).toBeNull();

			// Unique `commandId` per row (the store keys rows by `commandId`). A stops
			// while a sibling healthy `waiting` echo W is STILL listed on the stop
			// frame: W is tombstoned alongside A's retirement so neither re-lights,
			// while A itself is NOT trapped in `handledIds` on its way out.
			const settled = renderFrames([
				bridgeInput({ entries: prior, echoes: [waitingA] }),
				bridgeInput({ entries: prior, echoes: [waitingA, waitingW] }),
				bridgeInput({ entries: prior, echoes: [stopA, waitingW] }),
			]);
			const stopped = settled[2];
			expect(settled[0]?.bridge.active).toBe(true);
			expect(settled[1]?.bridge.active).toBe(true);
			if (stopped === undefined) throw new Error("missing stop frame");
			expect(stopped.bridge.active).toBe(false);
			expect(stopped.bridge.commandId).toBeNull();
			expect(stopped.bridge.handledIds).toEqual(["cmd-W"]);
			expect(stopped.spec).toBeNull();
			expect(stopped.tailShown).toBe(false);
			expect(pendingEchoCaption(stopA, false)).not.toBeNull();

			const lingerFrame = bridgeInput({
				entries: prior,
				echoes: [stopA, waitingW],
			});
			const linger = renderFrames(
				Array.from({ length: 10 }, () => lingerFrame),
				stopped.bridge,
			);
			for (const f of linger) {
				expect(f.bridge.active).toBe(false);
				expect(f.bridge).toBe(stopped.bridge);
				expect(f.spec).toBeNull();
				expect(f.tailShown).toBe(false);
			}
		}
	});

	it("`outbox: waiting` WITH `failure: refused` is NOT healthy: no Thinking bar, keeps failure caption, and never re-arms while failed", () => {
		const failedWaiting = echo({
			accepted: false,
			outbox: "waiting",
			failure: "refused",
		});
		expect(pendingEchoCaption(failedWaiting, false)).toBe(
			"not sent — tap to put back",
		);
		const cold = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [failedWaiting],
		});
		expectBridgeStopped(cold);
		expect(cold.next.commandId).toBeNull();

		// Real `refusePendingEcho` shape also clears `outbox` and keeps
		// `failure: "refused"` — a `refused` envelope is discarded and never
		// clears `failure` in place, so it never re-arms while failed.
		const refusedRow = echo({
			accepted: false,
			failure: "refused",
		});
		const activeWaiting = echo({ accepted: false, outbox: "waiting" });
		const frames = [
			bridgeInput({ entries: prior, echoes: [activeWaiting] }),
			bridgeInput({ entries: prior, echoes: [failedWaiting] }),
			...Array.from({ length: 10 }, () =>
				bridgeInput({ entries: prior, echoes: [failedWaiting] }),
			),
			...Array.from({ length: 10 }, () =>
				bridgeInput({ entries: prior, echoes: [refusedRow] }),
			),
		];
		const committed = renderFrames(frames);
		expect(committed[0]?.bridge.active).toBe(true);
		for (const f of committed.slice(1)) {
			expect(f.bridge.active).toBe(false);
			expect(f.spec).toBeNull();
			expect(f.tailShown).toBe(false);
		}
		const last = committed[committed.length - 1];
		if (last === undefined) throw new Error("missing last refused frame");
		const lastFrame = frames[frames.length - 1];
		if (lastFrame === undefined) throw new Error("missing last frame");
		expect(nextLiveBarBridge(last.bridge, lastFrame)).toBe(last.bridge);
	});
});

describe("nextLiveBarBridge: explicit outbox Retry revives Thinking (D1) without weakening F1/F2 tombstones", () => {
	afterEach(() => {
		clearPendingEchoes();
	});

	const prior = [
		row({ id: "u0", kind: "user" }),
		row({ id: "a0", kind: "assistant", text: "done" }),
	];
	const exhaustedCaption = "couldn’t deliver — stopped trying";

	/** Count `nextLiveBarBridge` calls until it returns its input state (`===`). */
	const passesToFixedPoint = (
		prev: LiveBarBridgeState,
		frame: LiveBarBridgeInput,
	): { state: LiveBarBridgeState; passes: number } => {
		let state = prev;
		for (let pass = 1; pass <= 8; pass++) {
			const next = nextLiveBarBridge(state, frame);
			if (next === state) return { state, passes: pass };
			state = next;
		}
		throw new Error("bridge failed to converge within 8 render-phase passes");
	};

	const barFor = (state: LiveBarBridgeState, streaming = false) =>
		sessionLiveBar({
			compact: false,
			streaming,
			unanswered: state.active,
			decisionPending: false,
			startedS: streaming ? 4 : null,
			testID: "live-turn-bar",
		});

	it("D1 happy trace through real pending-echo store: healthy -> `waiting` -> `exhausted` retires -> Retry revives -> 20 linger frames -> ACK -> projected user row -> streaming handoff", () => {
		const sessionId = "d1-happy-store";
		const id = "cmd-A";
		const initial = initialLiveBarBridge(sessionId, "");

		const frameNow = (over: Partial<LiveBarBridgeInput> = {}) => {
			const entries = over.entries ?? prior;
			const held = pendingEchoFor(sessionId, id);
			const echoes =
				over.echoes ??
				(held === undefined ? [] : owedPendingEchoes([held], entries));
			return bridgeInput({
				sessionId,
				entries,
				streaming: false,
				stopReason: "",
				ended: false,
				error: false,
				...over,
				echoes,
			});
		};

		// 1. Fresh send A arms plain catalogued `Thinking`.
		registerPendingEcho(
			sessionId,
			echo({ commandId: id, text: "send A", accepted: false }),
		);
		const armedFrame = frameNow();
		const [armed] = renderFrames([armedFrame], initial);
		if (armed === undefined) throw new Error("missing armed frame");
		expect(armed.bridge.active).toBe(true);
		expect(armed.bridge.commandId).toBe(id);
		expect(armed.bridge.handledIds).toEqual([id]);
		expect(armed.spec).toEqual({
			elapsedS: 0,
			testID: "live-turn-bar",
			unanswered: true,
		});
		expect(armed.spec).not.toHaveProperty("label");
		expect(armed.tailShown).toBe(true);

		// 2. Outbox background retry (`waiting`): `Thinking` stays on the exact same
		// bridge reference and no subtext appears.
		setPendingEchoOutbox(sessionId, id, "waiting");
		const waitingFrame = frameNow();
		const [waitingCommitted] = renderFrames([waitingFrame], armed.bridge);
		if (waitingCommitted === undefined)
			throw new Error("missing waiting frame");
		expect(waitingCommitted.bridge).toBe(armed.bridge);
		expect(waitingCommitted.bridge.active).toBe(true);
		expect(waitingCommitted.spec).toEqual(armed.spec);
		expect(waitingCommitted.tailShown).toBe(true);
		const waitingEcho = pendingEchoFor(sessionId, id);
		if (waitingEcho === undefined) throw new Error("missing waiting echo");
		expect(waitingEcho.outbox).toBe("waiting");
		expect(pendingEchoCaption(waitingEcho, false)).toBeNull();

		// 3. Outbox stops (`stop()` -> `setPendingEchoOutbox(..., "exhausted")`):
		// bridge retires, `Thinking` goes dark, stopped caption names Retry.
		setPendingEchoOutbox(sessionId, id, "exhausted");
		const exhaustedFrame = frameNow();
		const exhaustedFixed = passesToFixedPoint(armed.bridge, exhaustedFrame);
		expect(exhaustedFixed.passes).toBeLessThanOrEqual(2);
		const retiredBridge = exhaustedFixed.state;
		expect(settleBridge(armed.bridge, exhaustedFrame)).toStrictEqual(
			retiredBridge,
		);
		expect(settleBridge(retiredBridge, exhaustedFrame)).toBe(retiredBridge);
		expect(nextLiveBarBridge(retiredBridge, exhaustedFrame)).toBe(
			retiredBridge,
		);
		const [stoppedCommitted] = renderFrames([exhaustedFrame], retiredBridge);
		if (stoppedCommitted === undefined)
			throw new Error("missing stopped frame");
		expect(stoppedCommitted.bridge).toBe(retiredBridge);
		expect(stoppedCommitted.bridge.active).toBe(false);
		expect(stoppedCommitted.bridge.commandId).toBeNull();
		// `exhausted` is not healthy: A drops out of `handledIds` on retirement so
		// an explicit Retry can revive it under the same `commandId`.
		expect(stoppedCommitted.bridge.handledIds).toEqual([]);
		expect(stoppedCommitted.spec).toBeNull();
		expect(stoppedCommitted.tailShown).toBe(false);
		expect(barFor(retiredBridge)).toBeNull();
		const stoppedEcho = pendingEchoFor(sessionId, id);
		if (stoppedEcho === undefined) throw new Error("missing exhausted echo");
		expect(pendingEchoCaption(stoppedEcho, false)).toBe(exhaustedCaption);
		// Lingering on `exhausted` itself never re-arms on its own.
		for (let i = 0; i < 5; i++) {
			expect(nextLiveBarBridge(retiredBridge, exhaustedFrame)).toBe(
				retiredBridge,
			);
		}

		// 4. Reader taps Retry: `retryNow` synchronously calls
		// `setPendingEchoOutbox(sessionId, commandId, "waiting")` BEFORE `attempt`.
		setPendingEchoOutbox(sessionId, id, "waiting");
		const retryFrame = frameNow();
		expect(retryFrame.error).toBe(false);
		expect(retryFrame.echoes).toHaveLength(1);
		expect(retryFrame.echoes[0]).toMatchObject({
			commandId: id,
			outbox: "waiting",
			accepted: false,
		});
		const retryEcho = pendingEchoFor(sessionId, id);
		if (retryEcho === undefined) throw new Error("missing retry echo");
		expect(pendingEchoCaption(retryEcho, false)).toBeNull();

		// Revives on the VERY FIRST pass (no committed dropout and no transient
		// idle pass), and converges to exact reference equality within 2 passes.
		const firstPass = nextLiveBarBridge(retiredBridge, retryFrame);
		expect(firstPass.active).toBe(true);
		expect(firstPass.commandId).toBe(id);
		const retryFixed = passesToFixedPoint(retiredBridge, retryFrame);
		expect(retryFixed.passes).toBeLessThanOrEqual(2);
		const revivedBridge = retryFixed.state;
		expect(settleBridge(retiredBridge, retryFrame)).toStrictEqual(
			revivedBridge,
		);
		expect(settleBridge(revivedBridge, retryFrame)).toBe(revivedBridge);
		expect(nextLiveBarBridge(revivedBridge, retryFrame)).toBe(revivedBridge);
		expect(revivedBridge.active).toBe(true);
		expect(revivedBridge.commandId).toBe(id);
		expect(revivedBridge.handledIds).toContain(id);
		expect(revivedBridge.handledIds).toEqual([id]);

		const [revivedCommitted] = renderFrames([retryFrame], revivedBridge);
		if (revivedCommitted === undefined)
			throw new Error("missing revived frame");
		expect(revivedCommitted.bridge).toBe(revivedBridge);
		expect(revivedCommitted.spec).toEqual({
			elapsedS: 0,
			testID: "live-turn-bar",
			unanswered: true,
		});
		expect(revivedCommitted.spec).not.toHaveProperty("label");
		expect(revivedCommitted.tailShown).toBe(true);

		// 5. 20 linger frames during the retry window: no toggling, exact ref.
		const linger = renderFrames(
			Array.from({ length: 20 }, () => retryFrame),
			revivedBridge,
		);
		for (const [index, f] of linger.entries()) {
			expect(f.bridge, `linger ${index} bridge ref`).toBe(revivedBridge);
			expect(f.bridge.active, `linger ${index} active`).toBe(true);
			expect(f.spec, `linger ${index} spec`).toEqual({
				elapsedS: 0,
				testID: "live-turn-bar",
				unanswered: true,
			});
			expect(f.tailShown, `linger ${index} tailShown`).toBe(true);
		}

		// 6. Retry attempt ACKs (`markPendingEchoAccepted` clears `outbox`).
		markPendingEchoAccepted(sessionId, id);
		const ackFrame = frameNow();
		const [acked] = renderFrames([ackFrame], revivedBridge);
		if (acked === undefined) throw new Error("missing ACK frame");
		expect(acked.bridge).toBe(revivedBridge);
		expect(acked.bridge.active).toBe(true);
		expect(acked.spec).not.toBeNull();
		expect(acked.tailShown).toBe(true);
		const ackEcho = pendingEchoFor(sessionId, id);
		if (ackEcho === undefined) throw new Error("missing ACK echo");
		expect(ackEcho.accepted).toBe(true);
		expect(ackEcho.outbox).toBeUndefined();
		expect(pendingEchoCaption(ackEcho, false)).toBeNull();

		// 7. Projected user row (`echoes` becomes [] via `owedPendingEchoes`):
		// bridge stays lit on its projected tail row until `streaming`.
		const projectedEntries = [
			...prior,
			row({ id, kind: "user", text: "send A" }),
		];
		const projectedFrame = frameNow({ entries: projectedEntries });
		expect(projectedFrame.echoes).toEqual([]);
		const [projectedCommitted] = renderFrames([projectedFrame], acked.bridge);
		if (projectedCommitted === undefined)
			throw new Error("missing projected frame");
		expect(projectedCommitted.bridge.active).toBe(true);
		expect(projectedCommitted.bridge.commandId).toBe(id);
		expect(projectedCommitted.spec).toEqual({
			elapsedS: 0,
			testID: "live-turn-bar",
			unanswered: true,
		});
		expect(projectedCommitted.tailShown).toBe(true);

		// 8. Streaming handoff: `streaming` owns liveness cleanly.
		const streamFrame = frameNow({
			entries: projectedEntries,
			streaming: true,
		});
		const [streamed] = renderFrames([streamFrame], projectedCommitted.bridge);
		if (streamed === undefined) throw new Error("missing stream frame");
		expect(streamed.bridge.active).toBe(false);
		expect(streamed.bridge.sawStreaming).toBe(true);
		expect(streamed.spec).not.toBeNull();
		expect(streamed.spec).not.toHaveProperty("unanswered");
		expect(streamed.tailShown).toBe(true);
	});

	it("revives on repeated exhaustion + Retry cycles, and on an ended session (`ended: true` revival and linger frames)", () => {
		const id = "cmd-A";
		const aEcho = (outbox?: PendingEcho["outbox"]) =>
			echo({
				commandId: id,
				text: "send A",
				accepted: false,
				...(outbox === undefined ? {} : { outbox }),
			});

		let state = initialLiveBarBridge("s-repeat", "");
		const run = (outbox?: PendingEcho["outbox"]) => {
			const frame = bridgeInput({
				entries: prior,
				echoes: [aEcho(outbox)],
			});
			state = settleBridge(state, frame);
			return { state, frame };
		};

		expect(run().state.active).toBe(true);
		expect(run("waiting").state.active).toBe(true);
		const stopped1 = run("exhausted");
		expect(stopped1.state.active).toBe(false);
		expect(stopped1.state.handledIds).not.toContain(id);
		const first = stopped1.frame.echoes[0];
		if (first === undefined) throw new Error("missing stopped echo");
		expect(pendingEchoCaption(first, false)).toBe(exhaustedCaption);

		const revived1 = run("waiting");
		expect(revived1.state.active).toBe(true);
		expect(revived1.state.commandId).toBe(id);
		expect(barFor(revived1.state)).toMatchObject({ unanswered: true });

		// Second exhaustion + Retry on the SAME mounted bridge instance.
		const stopped2 = run("exhausted");
		expect(stopped2.state.active).toBe(false);
		expect(stopped2.state.commandId).toBeNull();
		expect(stopped2.state.handledIds).not.toContain(id);
		expect(barFor(stopped2.state)).toBeNull();
		const second = stopped2.frame.echoes[0];
		if (second === undefined) throw new Error("missing second stopped echo");
		expect(pendingEchoCaption(second, false)).toBe(exhaustedCaption);

		const revived2 = run("waiting");
		expect(revived2.state.active).toBe(true);
		expect(revived2.state.commandId).toBe(id);
		expect(revived2.state.handledIds).toEqual([id]);
		expect(revived2.state.handledIds).toContain(id);
		expect(barFor(revived2.state)).toMatchObject({ unanswered: true });
		const third = revived2.frame.echoes[0];
		if (third === undefined) throw new Error("missing revived echo");
		expect(pendingEchoCaption(third, false)).toBeNull();
		for (let i = 0; i < 20; i++) {
			expect(nextLiveBarBridge(revived2.state, revived2.frame)).toBe(
				revived2.state,
			);
		}

		// Ended session (`ended: true`, `streaming: false`): Retry revival lights
		// `Thinking` and holds while the header dot is still `ended`.
		const endedId = "cmd-ended";
		const eEcho = (outbox?: PendingEcho["outbox"]) =>
			echo({
				commandId: endedId,
				text: "wake A",
				accepted: false,
				...(outbox === undefined ? {} : { outbox }),
			});
		let endedState = initialLiveBarBridge("s-ended-retry", "", true);
		const endedRun = (outbox?: PendingEcho["outbox"]) => {
			const frame = bridgeInput({
				sessionId: "s-ended-retry",
				entries: prior,
				echoes: [eEcho(outbox)],
				ended: true,
				streaming: false,
				error: false,
			});
			endedState = settleBridge(endedState, frame);
			return { state: endedState, frame };
		};
		expect(endedRun().state.active).toBe(true);
		const endedStopped = endedRun("exhausted");
		expect(endedStopped.state.active).toBe(false);
		expect(endedStopped.state.handledIds).not.toContain(endedId);

		const endedRetryFrame = bridgeInput({
			sessionId: "s-ended-retry",
			entries: prior,
			echoes: [eEcho("waiting")],
			ended: true,
			streaming: false,
			error: false,
		});
		const endedRevival = passesToFixedPoint(
			endedStopped.state,
			endedRetryFrame,
		);
		expect(endedRevival.passes).toBeLessThanOrEqual(2);
		const endedRevivedState = endedRevival.state;
		expect(settleBridge(endedStopped.state, endedRetryFrame)).toStrictEqual(
			endedRevivedState,
		);
		expect(settleBridge(endedRevivedState, endedRetryFrame)).toBe(
			endedRevivedState,
		);
		expect(endedRevivedState.active).toBe(true);
		expect(endedRevivedState.commandId).toBe(endedId);
		expect(endedRevivedState.sawWake).toBe(false);
		expect(endedRevivedState.handledIds).toEqual([endedId]);
		for (let i = 0; i < 10; i++) {
			const next = nextLiveBarBridge(endedRevivedState, endedRetryFrame);
			expect(next).toBe(endedRevivedState);
			expect(barFor(next)).toMatchObject({ unanswered: true });
		}
	});

	it("F2 trace with an unrelated `exhausted` echo E on linger frames: retired A never re-arms, E never arms, state reference stable", () => {
		const eA = echo({ commandId: "cmd-A", text: "send A", accepted: true });
		const eB = echo({ commandId: "cmd-B", text: "send B", accepted: true });
		const eE = echo({
			commandId: "cmd-E",
			text: "stopped E",
			accepted: false,
			outbox: "exhausted",
		});
		const u0Only = [row({ id: "u0", kind: "user" })];

		const [armedA, retiredA, armedB, afterWithdraw] = renderFrames([
			bridgeInput({
				entries: u0Only,
				echoes: [eA],
				stopReason: "",
				error: false,
			}),
			bridgeInput({
				entries: u0Only,
				echoes: [eA, eE],
				stopReason: "end_turn",
				error: false,
			}),
			bridgeInput({
				entries: u0Only,
				echoes: [eA, eE, eB],
				stopReason: "end_turn",
				error: false,
			}),
			bridgeInput({
				entries: u0Only,
				echoes: [eA, eE],
				stopReason: "end_turn",
				error: false,
			}),
		]);
		if (
			armedA === undefined ||
			retiredA === undefined ||
			armedB === undefined ||
			afterWithdraw === undefined
		) {
			throw new Error("missing F2+E frames");
		}
		expect(armedA.bridge.active).toBe(true);
		expect(armedA.bridge.commandId).toBe("cmd-A");
		expect(retiredA.bridge.active).toBe(false);
		expect(retiredA.bridge.handledIds).not.toContain("cmd-E");
		expect(armedB.bridge.active).toBe(true);
		expect(armedB.bridge.commandId).toBe("cmd-B");
		expect(afterWithdraw.bridge.active).toBe(false);
		expect(afterWithdraw.bridge.commandId).toBeNull();
		expect(afterWithdraw.bridge.handledIds).toEqual(["cmd-A"]);
		expect(afterWithdraw.bridge.handledIds).not.toContain("cmd-E");

		const lingerFrame = bridgeInput({
			entries: u0Only,
			echoes: [eA, eE],
			stopReason: "end_turn",
			error: false,
		});
		expect(settleBridge(afterWithdraw.bridge, lingerFrame)).toBe(
			afterWithdraw.bridge,
		);
		const linger = renderFrames(
			Array.from({ length: 20 }, () => lingerFrame),
			afterWithdraw.bridge,
		);
		for (const [index, f] of linger.entries()) {
			expect(f.bridge, `linger ${index} ref`).toBe(afterWithdraw.bridge);
			expect(f.bridge.active, `linger ${index} active`).toBe(false);
			expect(f.spec, `linger ${index} spec`).toBeNull();
			expect(f.tailShown, `linger ${index} tailShown`).toBe(false);
			expect(f.bridge.handledIds).not.toContain("cmd-E");
		}
	});

	it("an `exhausted` echo never auto-arms on mount or later frames (`error: false`, `ended: false`), and `exhausted`/`failure` echoes stay out of `handledIds`", () => {
		const exhausted = echo({
			commandId: "cmd-EX",
			text: "stopped",
			accepted: false,
			outbox: "exhausted",
		});
		const failedExhausted = echo({
			commandId: "cmd-FX",
			text: "failed",
			accepted: false,
			outbox: "exhausted",
			failure: "unconfirmed",
		});
		const cold = bridgeInput({
			entries: prior,
			echoes: [exhausted, failedExhausted],
			streaming: false,
			error: false,
			ended: false,
		});
		const coldFixed = passesToFixedPoint(initialLiveBarBridge("s1"), cold);
		expect(coldFixed.passes).toBeLessThanOrEqual(2);
		const settledCold = coldFixed.state;
		expect(settleBridge(initialLiveBarBridge("s1"), cold)).toStrictEqual(
			settledCold,
		);
		expect(settleBridge(settledCold, cold)).toBe(settledCold);
		expect(settledCold.active).toBe(false);
		expect(settledCold.commandId).toBeNull();
		expect(settledCold.handledIds).toEqual([]);
		expect(barFor(settledCold)).toBeNull();
		expect(pendingEchoCaption(exhausted, false)).toBe(exhaustedCaption);
		expect(nextLiveBarBridge(settledCold, cold)).toBe(settledCold);
		for (const f of renderFrames(
			Array.from({ length: 20 }, () => cold),
			settledCold,
		)) {
			expect(f.bridge).toBe(settledCold);
			expect(f.bridge.active).toBe(false);
			expect(f.spec).toBeNull();
			expect(f.tailShown).toBe(false);
		}
	});

	it("dedups/caps `handledIds` at 64 in `input.echoes` order on retirement, shares array reference when unchanged, and scopes state to `sessionId`", () => {
		// Retirement tombstones ALL currently healthy listed echoes (deduped in
		// `input.echoes` order, last 64 kept). An id is healthy here so it lands in
		// `handledIds`; `exhausted` and `failure` echoes never enter `handledIds`.
		const dupA = echo({ commandId: "h-dup-a" });
		const dupB = echo({ commandId: "h-dup-b" });
		const rest = Array.from({ length: 75 }, (_, i) =>
			echo({ commandId: `h-${i}`, text: `e${i}` }),
		);
		const capEchoes = [dupB, dupA, dupB, ...rest];
		// Arm a seed send first so `capFrame` enters the atomic retirement branch.
		const seed = echo({ commandId: "cmd-seed" });
		const armedSeed = settleBridge(
			initialLiveBarBridge("s1"),
			bridgeInput({ entries: prior, echoes: [seed], stopReason: "" }),
		);
		expect(armedSeed.active).toBe(true);
		const capFrame = bridgeInput({
			entries: prior,
			echoes: capEchoes,
			stopReason: "aborted",
		});
		const capped = nextLiveBarBridge(armedSeed, capFrame);
		// 77 unique ids in order: [h-dup-b, h-dup-a, h-0..h-74]; last 64 are h-11..h-74.
		const expected64 = Array.from({ length: 64 }, (_, i) => `h-${i + 11}`);
		expect(capped.active).toBe(false);
		expect(capped.handledIds).toEqual(expected64);
		expect(capped.handledIds).toHaveLength(64);

		// Non-retirement pruning & reference sharing on a realistic <=64 set:
		// healthy h1/h2 are tombstoned; `exhausted` and `failure` siblings are NOT.
		const healthySet = [
			echo({ commandId: "h1" }),
			echo({ commandId: "h2" }),
			echo({ commandId: "h1" }),
			echo({ commandId: "ex", outbox: "exhausted" }),
			echo({ commandId: "fx", failure: "unconfirmed" }),
		];
		const smallArmed = settleBridge(
			initialLiveBarBridge("s1"),
			bridgeInput({
				entries: prior,
				echoes: [echo({ commandId: "seed-2" })],
				stopReason: "",
			}),
		);
		const smallRetireFrame = bridgeInput({
			entries: prior,
			echoes: healthySet,
			stopReason: "aborted",
			error: true,
		});
		const smallRetired = settleBridge(smallArmed, smallRetireFrame);
		expect(smallRetired.active).toBe(false);
		expect(smallRetired.handledIds).toEqual(["h1", "h2"]);
		// Clearing `error` still keeps h1/h2 tombstoned (both healthy and listed),
		// and the settled state + `handledIds` array reference are shared.
		const clearFrame = bridgeInput({
			entries: prior,
			echoes: healthySet,
			stopReason: "aborted",
			error: false,
		});
		const settledClear = settleBridge(smallRetired, clearFrame);
		expect(settledClear.active).toBe(false);
		expect(settledClear.handledIds).toBe(smallRetired.handledIds);
		const sameContentsFrame = bridgeInput({
			entries: prior,
			echoes: [...healthySet],
			stopReason: "aborted",
			error: false,
		});
		const sameState = nextLiveBarBridge(settledClear, sameContentsFrame);
		expect(sameState).toBe(settledClear);
		expect(sameState.handledIds).toBe(settledClear.handledIds);

		// Session switch starts clean `handledIds` (no `s1` tombstones leak).
		const otherSession = nextLiveBarBridge(
			settledClear,
			bridgeInput({
				sessionId: "s2-other",
				entries: prior,
				echoes: [
					echo({
						commandId: "h1",
						outbox: "waiting",
					}),
				],
			}),
		);
		expect(otherSession.sessionId).toBe("s2-other");
		expect(otherSession.handledIds).toEqual(["h1"]);
		expect(otherSession.active).toBe(true);
	});
});

describe("nextLiveBarBridge: unified handledIds — composer `unconfirmed` Retry and `refused` rows (R3-MAJOR-1)", () => {
	afterEach(() => {
		clearPendingEchoes();
	});

	const prior = [
		row({ id: "u0", kind: "user" }),
		row({ id: "a0", kind: "assistant", text: "done" }),
	];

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

	const envelopeFor = (
		commandId: string,
		text: string,
	): ContinuationEnvelope => ({
		op: "prompt",
		command_id: commandId,
		text,
	});

	/** Fixed point within <=3 render-phase passes (React's `setState` budget). */
	const fixedWithin3 = (
		prev: LiveBarBridgeState,
		frame: LiveBarBridgeInput,
	): { state: LiveBarBridgeState; passes: number } => {
		let state = prev;
		for (let pass = 1; pass <= 3; pass++) {
			const next = nextLiveBarBridge(state, frame);
			if (next === state) return { state, passes: pass };
			state = next;
		}
		throw new Error("bridge failed to converge within 3 render-phase passes");
	};

	const thinkingSpec: LiveBarSpec = {
		elapsedS: 0,
		testID: "live-turn-bar",
		unanswered: true,
	};
	const barActive = (state: LiveBarBridgeState) =>
		sessionLiveBar({
			compact: false,
			streaming: false,
			unanswered: state.active,
			decisionPending: false,
			startedS: null,
			testID: "live-turn-bar",
		});

	it.each(["batched", "error-first", "echo-first"] as const)(
		"composer `unconfirmed` kept-row Retry revives Thinking under the SAME commandId (%s render timing order) -> linger -> waiting -> ACK -> row -> stream",
		(order) => {
			const sessionId = `composer-retry-${order}`;
			const id = "cmd-composer-retained-uuid";
			const text = "send A";
			const envelope = envelopeFor(id, text);
			const { state: draftState, draft } = fakeDraft(text);

			const frameNow = (over: Partial<LiveBarBridgeInput> = {}) => {
				const entries = over.entries ?? prior;
				const held = pendingEchoFor(sessionId, id);
				const echoes =
					over.echoes ??
					(held === undefined ? [] : owedPendingEchoes([held], entries));
				return bridgeInput({
					sessionId,
					entries,
					streaming: false,
					stopReason: "",
					ended: false,
					error: false,
					...over,
					echoes,
				});
			};
			// 1. Send A paints echo (`use-composer.runSend` `onHeld`) -> `Thinking`.
			const painted: PaintedEcho = paintPendingEcho(
				sessionId,
				envelope,
				{ text, images: undefined },
				draft,
			);
			expect(draftState.text).toBe("");
			const armed = settleBridge(
				initialLiveBarBridge(sessionId, ""),
				frameNow(),
			);
			expect(armed.active).toBe(true);
			expect(armed.commandId).toBe(id);
			const tapEcho = pendingEchoFor(sessionId, id);
			if (tapEcho === undefined) throw new Error("missing painted echo");
			expect(pendingEchoCaption(tapEcho, false)).toBeNull();
			expect(barActive(armed)).toEqual(thinkingSpec);
			expect(barActive(armed)).not.toHaveProperty("label");

			// 2. Fails `unconfirmed` with a non-empty newer draft in the composer ->
			// `unpaintPendingEcho` keeps the row and calls `failPendingEcho` (`failure`).
			const newerDraft = "newer words typed while A was in flight";
			draftState.text = newerDraft;
			const kept = unpaintPendingEcho(
				sessionId,
				painted,
				{ text, images: [] },
				draft,
				"unconfirmed",
			);
			expect(kept).toBe("kept");
			expect(draftState.text).toBe(newerDraft);
			const failedEcho = pendingEchoFor(sessionId, id);
			if (failedEcho === undefined) throw new Error("missing kept echo");
			expect(failedEcho.failure).toBe("unconfirmed");
			expect(pendingEchoCaption(failedEcho, false)).toBe(
				"not confirmed — retry below",
			);
			expect(puttable(failedEcho)).toBe(false);

			const failedFrame = frameNow({ error: true });
			const failedFixed = fixedWithin3(armed, failedFrame);
			expect(failedFixed.passes).toBeLessThanOrEqual(3);
			expect(settleBridge(armed, failedFrame)).toStrictEqual(failedFixed.state);
			expect(settleBridge(failedFixed.state, failedFrame)).toBe(
				failedFixed.state,
			);
			const retiredBridge = failedFixed.state;
			expect(retiredBridge.active).toBe(false);
			expect(retiredBridge.commandId).toBeNull();
			// A's echo is NOT healthy (`failure` set), so it is NOT tombstoned.
			expect(retiredBridge.handledIds).not.toContain(id);
			expect(retiredBridge.handledIds).toEqual([]);
			expect(nextLiveBarBridge(retiredBridge, failedFrame)).toBe(retiredBridge);
			expect(barActive(retiredBridge)).toBeNull();
			for (const f of renderFrames(
				Array.from({ length: 20 }, () => failedFrame),
				retiredBridge,
			)) {
				expect(f.bridge).toBe(retiredBridge);
				expect(f.spec).toBeNull();
				expect(f.tailShown).toBe(false);
			}

			// 3. Reader taps Retry (`use-composer.retry`): replays the SAME retained
			// envelope and `paintPendingEcho` clears `failure` under `id` (`:1415`).
			// Drive all three real commit orderings of `setError(null)` and repaint.
			const repaint = () =>
				paintPendingEcho(
					sessionId,
					envelope,
					{ text: draftState.text.trim(), images: undefined },
					draft,
				);
			let afterTapFrames: LiveBarBridgeInput[];
			if (order === "error-first") {
				// `setError(null)` renders first while `failure` is still on the row.
				const errorOnlyFrame = frameNow({ error: false });
				repaint();
				afterTapFrames = [errorOnlyFrame, frameNow({ error: false })];
			} else if (order === "echo-first") {
				// Repaint renders first while composer `error` is still truthy.
				repaint();
				afterTapFrames = [
					frameNow({ error: true }),
					frameNow({ error: false }),
				];
			} else {
				// React batches `setError(null)` and the store notification together.
				repaint();
				afterTapFrames = [frameNow({ error: false })];
			}
			const healedEcho = pendingEchoFor(sessionId, id);
			if (healedEcho === undefined) throw new Error("missing repainted echo");
			expect(healedEcho.failure).toBeUndefined();
			expect(healedEcho.commandId).toBe(id);
			expect(pendingEchoCaption(healedEcho, false)).toBeNull();
			expect(draftState.text).toBe(newerDraft); // newer draft never clobbered

			let cursor = retiredBridge;
			for (const intermediate of afterTapFrames.slice(0, -1)) {
				const interFixed = fixedWithin3(cursor, intermediate);
				expect(interFixed.passes).toBeLessThanOrEqual(3);
				expect(settleBridge(cursor, intermediate)).toStrictEqual(
					interFixed.state,
				);
				expect(settleBridge(interFixed.state, intermediate)).toBe(
					interFixed.state,
				);
				expect(interFixed.state.active).toBe(false);
				// Never tombstone A on an `error: true` guard frame!
				expect(interFixed.state.handledIds).not.toContain(id);
				expect(nextLiveBarBridge(interFixed.state, intermediate)).toBe(
					interFixed.state,
				);
				cursor = interFixed.state;
			}

			const revivalFrame = afterTapFrames[afterTapFrames.length - 1];
			if (revivalFrame === undefined) throw new Error("missing revival frame");
			// Fresh-arms on the VERY FIRST pass of the first healthy + error-free frame.
			const firstPass = nextLiveBarBridge(cursor, revivalFrame);
			expect(firstPass.active).toBe(true);
			expect(firstPass.commandId).toBe(id);
			const revivedFixed = fixedWithin3(cursor, revivalFrame);
			expect(revivedFixed.passes).toBeLessThanOrEqual(3);
			expect(revivedFixed.state).toStrictEqual(firstPass);
			expect(settleBridge(cursor, revivalFrame)).toStrictEqual(
				revivedFixed.state,
			);
			expect(settleBridge(revivedFixed.state, revivalFrame)).toBe(
				revivedFixed.state,
			);
			const revivedBridge = revivedFixed.state;
			expect(revivedBridge.stopReasonAtStart).toBe("");
			expect(revivedBridge.sawStreaming).toBe(false);
			expect(revivedBridge.sawWake).toBe(true);
			expect(revivedBridge.handledIds).toEqual([id]);
			const [revivedCommitted] = renderFrames([revivalFrame], revivedBridge);
			if (revivedCommitted === undefined)
				throw new Error("missing revived committed frame");
			expect(revivedCommitted.spec).toEqual(thinkingSpec);
			expect(revivedCommitted.spec).not.toHaveProperty("label");
			expect(revivedCommitted.tailShown).toBe(true);

			// 4. 20 reference-stable linger frames, then outbox backgrounds it
			// (`outbox: "waiting"`): `Thinking` stays on the SAME bridge reference.
			for (const f of renderFrames(
				Array.from({ length: 20 }, () => revivalFrame),
				revivedBridge,
			)) {
				expect(f.bridge).toBe(revivedBridge);
				expect(f.bridge.active).toBe(true);
				expect(f.spec).toEqual(thinkingSpec);
				expect(f.tailShown).toBe(true);
			}
			setPendingEchoOutbox(sessionId, id, "waiting");
			const waitingFrame = frameNow();
			const [waitingCommitted] = renderFrames([waitingFrame], revivedBridge);
			if (waitingCommitted === undefined)
				throw new Error("missing backgrounded frame");
			expect(waitingCommitted.bridge).toBe(revivedBridge);
			expect(waitingCommitted.bridge.active).toBe(true);
			expect(waitingCommitted.spec).toEqual(thinkingSpec);
			const bgEcho = pendingEchoFor(sessionId, id);
			if (bgEcho === undefined) throw new Error("missing waiting echo");
			expect(bgEcho.outbox).toBe("waiting");
			expect(pendingEchoCaption(bgEcho, false)).toBeNull();

			// 5. ACK (`markPendingEchoAccepted`): clears `outbox`, stays `Thinking`.
			markPendingEchoAccepted(sessionId, id);
			const ackFrame = frameNow();
			const [acked] = renderFrames([ackFrame], revivedBridge);
			if (acked === undefined) throw new Error("missing ACK frame");
			expect(acked.bridge).toBe(revivedBridge);
			expect(acked.bridge.active).toBe(true);
			expect(acked.spec).toEqual(thinkingSpec);
			const ackEcho = pendingEchoFor(sessionId, id);
			if (ackEcho === undefined) throw new Error("missing ACK echo");
			expect(ackEcho.accepted).toBe(true);
			expect(ackEcho.outbox).toBeUndefined();
			expect(pendingEchoCaption(ackEcho, false)).toBeNull();

			// 6. Projected user row (`owedPendingEchoes` drops echo): still bridged.
			const projectedEntries = [...prior, row({ id, kind: "user", text })];
			const projectedFrame = frameNow({ entries: projectedEntries });
			expect(projectedFrame.echoes).toEqual([]);
			const [projectedCommitted] = renderFrames([projectedFrame], acked.bridge);
			if (projectedCommitted === undefined)
				throw new Error("missing projected frame");
			expect(projectedCommitted.bridge).toBe(revivedBridge);
			expect(projectedCommitted.bridge.active).toBe(true);
			expect(projectedCommitted.bridge.commandId).toBe(id);
			expect(projectedCommitted.spec).toEqual(thinkingSpec);
			expect(projectedCommitted.tailShown).toBe(true);
			expect(nextLiveBarBridge(projectedCommitted.bridge, projectedFrame)).toBe(
				projectedCommitted.bridge,
			);

			// 7. Streaming hand-off: `streaming` owns liveness with zero bar dropout.
			const streamFrame = frameNow({
				entries: projectedEntries,
				streaming: true,
			});
			const [streamed] = renderFrames([streamFrame], projectedCommitted.bridge);
			if (streamed === undefined) throw new Error("missing stream frame");
			expect(streamed.bridge.active).toBe(false);
			expect(streamed.bridge.sawStreaming).toBe(true);
			expect(streamed.spec).not.toBeNull();
			expect(streamed.spec).not.toHaveProperty("unanswered");
			expect(streamed.tailShown).toBe(true);
		},
	);

	it("a revived composer retry that backgrounds and later exhausts turns Thinking off with exhausted caption, then revives again on outbox Retry", () => {
		const sessionId = "composer-retry-then-exhaust";
		const id = "cmd-two-stage-retry";
		const text = "send A";
		const envelope = envelopeFor(id, text);
		const { state: draftState, draft } = fakeDraft(text);
		const frameNow = () => {
			const held = pendingEchoFor(sessionId, id);
			const echoes = held === undefined ? [] : owedPendingEchoes([held], prior);
			return bridgeInput({ sessionId, entries: prior, echoes, error: false });
		};

		const painted = paintPendingEcho(
			sessionId,
			envelope,
			{ text, images: undefined },
			draft,
		);
		draftState.text = "draft typed meanwhile";
		unpaintPendingEcho(
			sessionId,
			painted,
			{ text, images: [] },
			draft,
			"unconfirmed",
		);
		let state = settleBridge(
			initialLiveBarBridge(sessionId),
			bridgeInput({ sessionId, entries: prior, error: true }),
		);
		expect(state.active).toBe(false);

		// Composer Retry #1 revives `Thinking`, then backgrounds to `waiting`.
		paintPendingEcho(
			sessionId,
			envelope,
			{ text: draftState.text.trim(), images: undefined },
			draft,
		);
		state = settleBridge(state, frameNow());
		expect(state.active).toBe(true);
		setPendingEchoOutbox(sessionId, id, "waiting");
		const waitingState = settleBridge(state, frameNow());
		expect(waitingState).toBe(state);
		expect(barActive(waitingState)).toMatchObject({ unanswered: true });

		// Outbox exhausts (`keepTryingMs` spent): `Thinking` off + Retry caption.
		setPendingEchoOutbox(sessionId, id, "exhausted");
		const exhaustedFrame = frameNow();
		const exhaustedFixed = fixedWithin3(waitingState, exhaustedFrame);
		expect(exhaustedFixed.passes).toBeLessThanOrEqual(3);
		state = exhaustedFixed.state;
		expect(state.active).toBe(false);
		expect(state.handledIds).not.toContain(id);
		expect(barActive(state)).toBeNull();
		expect(nextLiveBarBridge(state, exhaustedFrame)).toBe(state);
		const stoppedEcho = pendingEchoFor(sessionId, id);
		if (stoppedEcho === undefined) throw new Error("missing exhausted echo");
		expect(pendingEchoCaption(stoppedEcho, false)).toBe(
			"couldn’t deliver — stopped trying",
		);
		for (let i = 0; i < 10; i++) {
			expect(nextLiveBarBridge(state, exhaustedFrame)).toBe(state);
		}

		// Outbox Retry (`retryNow` -> `setPendingEchoOutbox(..., "waiting")`): revives.
		setPendingEchoOutbox(sessionId, id, "waiting");
		const retryFrame = frameNow();
		const revived = nextLiveBarBridge(state, retryFrame);
		expect(revived.active).toBe(true);
		expect(revived.commandId).toBe(id);
		expect(barActive(revived)).toEqual(thinkingSpec);
		expect(barActive(revived)).not.toHaveProperty("label");
		for (let i = 0; i < 20; i++) {
			expect(nextLiveBarBridge(revived, retryFrame)).toBe(revived);
		}
		const revivedEcho = pendingEchoFor(sessionId, id);
		if (revivedEcho === undefined) throw new Error("missing revived echo");
		expect(pendingEchoCaption(revivedEcho, false)).toBeNull();
	});

	it('`refused` failure rows (`failure: "refused"`) never light `Thinking` while showing `not sent — tap to put back`, even after composer `error` clears, and stay dark on put-back', () => {
		const sessionId = "composer-refused-row";
		const id = "cmd-refused-row";
		const text = "send refused A";
		const envelope = envelopeFor(id, text);
		const { state: draftState, draft } = fakeDraft(text);

		const painted = paintPendingEcho(
			sessionId,
			envelope,
			{ text, images: undefined },
			draft,
		);
		const heldAtTap = pendingEchoFor(sessionId, id);
		if (heldAtTap === undefined) throw new Error("missing tap echo");
		const state = settleBridge(
			initialLiveBarBridge(sessionId),
			bridgeInput({
				sessionId,
				entries: prior,
				echoes: owedPendingEchoes([heldAtTap], prior),
				error: false,
			}),
		);
		expect(state.active).toBe(true);

		draftState.text = "newer text in composer";
		const kept = unpaintPendingEcho(
			sessionId,
			painted,
			{ text, images: [] },
			draft,
			"refused",
		);
		expect(kept).toBe("kept");
		const refusedEcho = pendingEchoFor(sessionId, id);
		if (refusedEcho === undefined) throw new Error("missing refused echo");
		expect(refusedEcho.failure).toBe("refused");
		expect(pendingEchoCaption(refusedEcho, false)).toBe(
			"not sent — tap to put back",
		);
		expect(puttable(refusedEcho)).toBe(true);

		const makeFrame = (error: boolean) =>
			bridgeInput({
				sessionId,
				entries: prior,
				echoes: [refusedEcho],
				error,
			});
		// Fails while `error: true`, then linger both with error held and after
		// composer `error` later clears: `failure: "refused"` is never healthy.
		const failedFixed = fixedWithin3(state, makeFrame(true));
		expect(failedFixed.passes).toBeLessThanOrEqual(3);
		expect(failedFixed.state.active).toBe(false);
		expect(barActive(failedFixed.state)).toBeNull();
		let settled = failedFixed.state;
		for (const frame of [
			...Array.from({ length: 10 }, () => makeFrame(true)),
			...Array.from({ length: 20 }, () => makeFrame(false)),
		]) {
			const fixed = fixedWithin3(settled, frame);
			expect(fixed.passes).toBeLessThanOrEqual(3);
			expect(fixed.state.active).toBe(false);
			expect(barActive(fixed.state)).toBeNull();
			expect(nextLiveBarBridge(fixed.state, frame)).toBe(fixed.state);
			settled = fixed.state;
		}
		expect(settled.handledIds).not.toContain(id);

		// Real remedy on a `refused` row: tap to put back withdraws the echo and
		// prepends its text to the draft — never lights `Thinking`.
		putBackPendingEcho(sessionId, id, draft);
		expect(pendingEchoFor(sessionId, id)).toBeUndefined();
		expect(draftState.text).toContain(text);
		expect(draftState.text).toContain("newer text in composer");
		const afterPutBack = bridgeInput({
			sessionId,
			entries: prior,
			echoes: [],
			error: false,
		});
		const putBackFixed = fixedWithin3(settled, afterPutBack);
		expect(putBackFixed.passes).toBeLessThanOrEqual(3);
		expect(putBackFixed.state.active).toBe(false);
		expect(barActive(putBackFixed.state)).toBeNull();
		expect(nextLiveBarBridge(putBackFixed.state, afterPutBack)).toBe(
			putBackFixed.state,
		);
	});
});
