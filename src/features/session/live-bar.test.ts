import { describe, expect, it } from "vitest";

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
import type { PendingEcho } from "@/features/session/pending-echo";
import { condensePlan } from "@/features/session/turn-condensing";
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

	it("a pre-stream send / wake asks for plain Thinking with unanswered set", () => {
		const bar = sessionLiveBar({
			...preStream,
			sending: true,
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

	it("an in-flight send (`sending: true`) alone marks the spec unanswered so the list paints it pre-stream", () => {
		expect(
			sessionLiveBar({ ...preStream, sending: true, unanswered: false }),
		).toEqual({
			elapsedS: 0,
			testID: "live-turn-bar",
			unanswered: true,
		});
	});

	it("an ACK'd pre-stream send (echo `accepted: true` still pending) keeps asking", () => {
		const echoes = [echo({ accepted: true })];
		const bridge = nextLiveBarBridge(
			initialLiveBarBridge("s1", ""),
			bridgeInput({ echoes, sending: false, streaming: false }),
		);
		expect(bridge.commandId).toBe("cmd-1");
		expect(
			sessionLiveBar({
				...preStream,
				sending: false,
				unanswered: bridge.commandId !== null,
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
		["idle (not streaming, not sending, nothing unanswered)", {}],
	])("%s: no bar even when send inputs are present", (_name, over) => {
		const overInput = over as { compact?: boolean; decisionPending?: boolean };
		const isIdle = !overInput.compact && !overInput.decisionPending;
		expect(
			sessionLiveBar({
				...preStream,
				...overInput,
				sending: isIdle ? false : true,
				unanswered: isIdle ? false : true,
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
		sending: false,
		streaming: false,
		stopReason: "",
		ended: false,
		error: false,
		entries: [],
		...over,
	};
}

const liveBarFor = (
	state: LiveBarBridgeState,
	frame: Partial<LiveBarBridgeInput> = {},
) => {
	const input = bridgeInput(frame);
	const next = nextLiveBarBridge(state, input);
	const liveBar: LiveBarSpec | null = sessionLiveBar({
		compact: false,
		streaming: input.streaming,
		sending: input.sending,
		unanswered: next.commandId !== null,
		decisionPending: false,
		startedS: input.streaming ? 2 : null,
		testID: "live-turn-bar",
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

describe("nextLiveBarBridge: healthy echoes arm the bridge, failures and outbox never do", () => {
	const prior = [
		row({ id: "u0", kind: "user" }),
		row({ id: "a0", kind: "assistant", text: "done" }),
	];

	it("both unacknowledged and ACK'd healthy echoes keep the bridge active", () => {
		for (const accepted of [false, true]) {
			const { next } = liveBarFor(initialLiveBarBridge("s1"), {
				entries: prior,
				echoes: [echo({ accepted })],
				sending: false,
			});
			expect(next.commandId).toBe("cmd-1");
		}
	});

	it.each(["refused", "unconfirmed"] as const)(
		"no bar for a `%s` failure echo — on open and after an earlier healthy frame",
		(failure) => {
			for (const accepted of [false, true]) {
				const cold = liveBarFor(initialLiveBarBridge("s1"), {
					entries: prior,
					echoes: [echo({ accepted, failure })],
					sending: false,
					streaming: false,
				});
				expect(cold.next.commandId).toBeNull();
				expect(cold.liveBar).toBeNull();
				const armed = liveBarFor(initialLiveBarBridge("s1"), {
					entries: prior,
					echoes: [echo({ accepted: false })],
					sending: true,
					streaming: false,
				}).next;
				const failed = liveBarFor(armed, {
					entries: prior,
					echoes: [echo({ accepted, failure })],
					sending: false,
					streaming: false,
				});
				expect(failed.next.commandId).toBeNull();
				expect(failed.liveBar).toBeNull();
			}
		},
	);

	it.each(["waiting", "exhausted", "discarded"] as const)(
		"no bar for an outbox `%s` echo when `streaming` and `sending` are false",
		(outbox) => {
			const armed = liveBarFor(initialLiveBarBridge("s1"), {
				entries: prior,
				echoes: [echo({ accepted: false })],
				sending: true,
			}).next;
			const { next, liveBar } = liveBarFor(armed, {
				entries: prior,
				echoes: [echo({ accepted: false, outbox })],
				sending: false,
				streaming: false,
			});
			expect(next.commandId).toBeNull();
			expect(liveBar).toBeNull();
		},
	);

	it("an echo withdrawn WITHOUT its row projecting (pre-dispatch failure) ends the bridge", () => {
		const armed = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [echo({ accepted: false })],
			sending: true,
		}).next;
		const { next, liveBar } = liveBarFor(armed, {
			entries: prior,
			echoes: [],
			sending: false,
			streaming: false,
		});
		expect(next.commandId).toBeNull();
		expect(liveBar).toBeNull();
	});

	it("never lights on a cold-opened idle transcript that merely ends in a user row", () => {
		const { next, liveBar } = liveBarFor(initialLiveBarBridge("s1"), {
			entries: [row({ id: "old-user", kind: "user" })],
		});
		expect(next.commandId).toBeNull();
		expect(liveBar).toBeNull();
	});

	it('(a) a stale stop_reason "aborted" from the PREVIOUS turn never drops a new send\'s bridge', () => {
		// Bridge arms at tap while stop_reason is still the previous turn's "aborted".
		let state = liveBarFor(initialLiveBarBridge("s1", "aborted"), {
			entries: prior,
			echoes: [echo({ accepted: false })],
			sending: true,
			stopReason: "aborted",
		}).next;
		state = liveBarFor(state, {
			entries: prior,
			echoes: [echo({ accepted: true })],
			sending: false,
			stopReason: "aborted",
		}).next;
		// User row projected into entries, runtime.streaming still false, and
		// stop_reason still stale "aborted": bridge must STILL hold.
		const projected = [...prior, row({ id: "cmd-1", kind: "user" })];
		const r = liveBarFor(state, {
			entries: projected,
			echoes: [],
			sending: false,
			streaming: false,
			stopReason: "aborted",
		});
		expect(r.next.commandId).toBe("cmd-1");
		expect(r.liveBar).not.toBeNull();
		expect(r.liveBarWanted).toBe(true);
	});

	it.each([
		["session ended", { ended: true, stopReason: "" }],
		[
			'post-send stop_reason -> "completed"',
			{ ended: false, stopReason: "completed" },
		],
		[
			'post-send stop_reason -> "aborted"',
			{ ended: false, stopReason: "aborted" },
		],
	])(
		"(b) tail user row followed by %s without streaming: bridge and bar stop",
		(_name, over) => {
			const armed = liveBarFor(initialLiveBarBridge("s1"), {
				entries: prior,
				echoes: [echo({ accepted: true })],
				sending: false,
				stopReason: "",
			}).next;
			const r = liveBarFor(armed, {
				entries: [...prior, row({ id: "cmd-1", kind: "user" })],
				echoes: [],
				sending: false,
				streaming: false,
				...(over as Partial<LiveBarBridgeInput>),
			});
			expect(r.next.commandId).toBeNull();
			expect(r.liveBar).toBeNull();
			expect(r.liveBarWanted).toBe(false);
		},
	);

	it("(c) once streaming went true then false, the bridge NEVER re-lights for that send", () => {
		const tailUser = [
			row({ id: "u0", kind: "user" }),
			row({ id: "cmd-1", kind: "user" }),
		];
		const armed = liveBarFor(initialLiveBarBridge("s1"), {
			entries: [row({ id: "cmd-1", kind: "user", text: "reopen and run" })],
			echoes: [echo({ accepted: true })],
			sending: false,
		}).next;
		const streamed = liveBarFor(armed, {
			entries: tailUser,
			echoes: [],
			streaming: true,
			sending: false,
		});
		// Hand-off to `streaming` clears the bridge's `commandId` (disarmed for this send).
		expect(streamed.next.commandId).toBeNull();
		// Turn ends while the tail happens still to be a user row: bridge stays off.
		const after = liveBarFor(streamed.next, {
			entries: tailUser,
			echoes: [],
			streaming: false,
			sending: false,
		});
		expect(after.next.commandId).toBeNull();
		expect(after.liveBar).toBeNull();
		expect(after.liveBarWanted).toBe(false);
	});

	it("order independence: user row projects (echo gone) one frame BEFORE `sending` flips false keeps the bridge armed throughout", () => {
		const tail = [...prior, row({ id: "cmd-1", kind: "user" })];
		const tap = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [echo({ accepted: true })],
			sending: true,
			streaming: false,
			error: false,
		});
		// Frame A: SSE projection delivered the user row and retired the echo, while
		// the POST fetch promise (`sending`) has not resolved false yet.
		const rowBeforeAck = liveBarFor(tap.next, {
			entries: tail,
			echoes: [],
			sending: true,
			streaming: false,
			error: false,
		});
		expect(rowBeforeAck.next.commandId).toBe("cmd-1");
		expect(rowBeforeAck.liveBar).not.toBeNull();
		expect(rowBeforeAck.liveBar?.unanswered).toBe(true);
		expect(rowBeforeAck.liveBarWanted).toBe(true);
		// Frame B: `sending` flips false, `streaming` still false for a frame.
		const afterAck = liveBarFor(rowBeforeAck.next, {
			entries: tail,
			echoes: [],
			sending: false,
			streaming: false,
			error: false,
		});
		expect(afterAck.next.commandId).toBe("cmd-1");
		expect(afterAck.liveBar).not.toBeNull();
		expect(afterAck.liveBar?.unanswered).toBe(true);
		expect(afterAck.liveBarWanted).toBe(true);
		expect(afterAck.liveBar?.label ?? null).toBeNull();
	});

	it("failure honesty: `error: true` ends the bridge on a projected tail and never runs beside a healthy echo", () => {
		const tail = [...prior, row({ id: "cmd-1", kind: "user" })];
		const armed = liveBarFor(initialLiveBarBridge("s1"), {
			entries: tail,
			echoes: [echo({ accepted: true })],
			sending: false,
			error: false,
		}).next;
		const failedAfterRow = liveBarFor(armed, {
			entries: tail,
			echoes: [],
			sending: false,
			streaming: false,
			error: true,
		});
		expect(failedAfterRow.next.commandId).toBeNull();
		expect(failedAfterRow.liveBar).toBeNull();
		const errorWithEcho = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [echo({ accepted: false })],
			sending: false,
			streaming: false,
			error: true,
		});
		expect(errorWithEcho.next.commandId).toBeNull();
		expect(errorWithEcho.liveBar).toBeNull();
	});

	it("returns the SAME reference when inputs imply no state change (no render loop)", () => {
		const armed = liveBarFor(initialLiveBarBridge("s1"), {
			entries: prior,
			echoes: [echo({ accepted: false })],
			sending: true,
		}).next;
		const same = nextLiveBarBridge(
			armed,
			bridgeInput({
				entries: prior,
				echoes: [echo({ accepted: false })],
				sending: true,
			}),
		);
		expect(same).toBe(armed);
	});
});

/**
 * The pure hand-off sequence across a send to an ENDED session, threading the
 * exact bridge state and `sessionLiveBar` `[id].tsx` runs and applying
 * `TranscriptList`'s `liveBarWanted` rule over `condensePlan`. Proves no frame
 * asks for `null` and no frame paints zero live indicators or two at once.
 */
describe("send-to-ended hand-off sequence (pure `liveBarWanted` proof)", () => {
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
		sending: boolean;
		streaming: boolean;
		carriedByTurn: boolean;
	}[] = [
		{
			name: "tap (wake not started yet)",
			entries: settledEarlier,
			pendingEchoes: [echo({ accepted: false })],
			sending: true,
			streaming: false,
			carriedByTurn: false,
		},
		{
			name: "wake still running (beforeSend preparing)",
			entries: settledEarlier,
			pendingEchoes: [echo({ accepted: false })],
			sending: true,
			streaming: false,
			carriedByTurn: false,
		},
		{
			name: "POST ACK (sending false, accepted echo still pending)",
			entries: settledEarlier,
			pendingEchoes: [echo({ accepted: true })],
			sending: false,
			streaming: false,
			carriedByTurn: false,
		},
		{
			name: "user row projected, runtime.streaming still false for a frame",
			entries: [...settledEarlier, userRow],
			pendingEchoes: [],
			sending: false,
			streaming: false,
			carriedByTurn: false,
		},
		{
			name: "user row projected, runtime.streaming now true",
			entries: [...settledEarlier, userRow],
			pendingEchoes: [],
			sending: false,
			streaming: true,
			carriedByTurn: false,
		},
		{
			name: "first tool row / carried turn bar (segmentActive)",
			entries: [...settledEarlier, userRow, toolRunning],
			pendingEchoes: [],
			sending: false,
			streaming: true,
			carriedByTurn: true,
		},
	];

	const runSequence = () => {
		let state = initialLiveBarBridge("s1", "");
		return frames.map((f) => {
			const r = liveBarFor(state, {
				entries: f.entries,
				echoes: f.pendingEchoes,
				sending: f.sending,
				streaming: f.streaming,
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

	it("never returns a null spec and never changes label from tap to carried hand-off", () => {
		for (const r of runSequence()) {
			expect(r.liveBar, r.name).not.toBeNull();
			expect(r.liveBar?.label ?? null).toBeNull();
			expect(r.liveBar?.testID).toBe("live-turn-bar");
		}
	});

	it("TranscriptList's liveBarWanted yields exactly one live indicator on every frame", () => {
		runSequence().forEach((r) => {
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
	});
});
