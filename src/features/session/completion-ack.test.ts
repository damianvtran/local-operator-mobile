import { describe, expect, it } from "vitest";

import type { CompletionAttention, TranscriptEntry } from "@/contracts";
import {
	ACK_MAX_BACKOFF_MS,
	type AckGates,
	completionAnchorEntry,
	completionForView,
	mayAcknowledge,
	overlaysBlocked,
	retryDelayMs,
	type ScreenOverlays,
	settlesCompletion,
} from "@/features/session/completion-ack";

/**
 * The transitions the web client learned the hard way, stated once here so the
 * hook only has plumbing left: every gate that must stop an attempt, the
 * cadence that bounds a refusal storm, and the settlement check that refuses to
 * latch on a resolved call.
 */
describe("mayAcknowledge", () => {
	const open: AckGates = {
		appActive: true,
		focused: true,
		blocked: false,
		anchorVisible: true,
		completionComplete: true,
		streaming: false,
		unseen: true,
		hasToken: true,
		hasAnchor: true,
		sameConversation: true,
		hasClient: true,
	};

	it("fires only when every gate holds", () => {
		expect(mayAcknowledge(open)).toBe(true);
	});

	it("a selected published reply replaces passive measurement, not identity or foreground gates", () => {
		const selected = {
			...open,
			selectedReply: true,
			anchorVisible: false,
			completionComplete: false,
			streaming: true,
		};
		expect(mayAcknowledge(selected)).toBe(true);
		for (const gate of [
			"appActive",
			"focused",
			"hasClient",
			"hasToken",
			"hasAnchor",
			"sameConversation",
			"unseen",
		]) {
			expect(mayAcknowledge({ ...selected, [gate]: false })).toBe(false);
		}
		expect(mayAcknowledge({ ...selected, blocked: true })).toBe(false);
	});

	it.each([
		["appActive", { appActive: false }],
		["focused", { focused: false }],
		["blocked", { blocked: true }],
		["anchorVisible", { anchorVisible: false }],
		["completionComplete", { completionComplete: false }],
		["streaming", { streaming: true }],
		["unseen", { unseen: false }],
		["hasToken", { hasToken: false }],
		["hasAnchor", { hasAnchor: false }],
		["sameConversation", { sameConversation: false }],
		["hasClient", { hasClient: false }],
	] as const)("is refused when %s does not hold", (_name, override) => {
		expect(mayAcknowledge({ ...open, ...override })).toBe(false);
	});
});

describe("retryDelayMs", () => {
	it("is flat below the backoff threshold", () => {
		expect(retryDelayMs(0)).toBe(0);
		expect(retryDelayMs(1)).toBe(0);
		expect(retryDelayMs(2)).toBe(0);
	});

	it("back off once the threshold is crossed, doubling to the ceiling", () => {
		// 3 refusals ⇒ 1 s, then 2 s, 4 s, … capped at one minute.
		expect(retryDelayMs(3)).toBe(1_000);
		expect(retryDelayMs(4)).toBe(2_000);
		expect(retryDelayMs(5)).toBe(4_000);
		expect(retryDelayMs(30)).toBe(ACK_MAX_BACKOFF_MS);
	});
});

describe("overlaysBlocked", () => {
	/* The overlay walk (R2-2): `blocked` is built from this set, and this build
	 *  measures no DOM, so the set is the ONLY occlusion channel the ack gate
	 *  has — every sheet the screen can open must hold it, and with none open
	 *  the attempt must fire exactly as `mayAcknowledge` always allowed. */
	const closed: ScreenOverlays = {
		runSettings: false,
		folder: false,
		panel: false,
		asks: false,
		slash: false,
		find: false,
		findBar: false,
	};

	it("holds nothing when nothing is open — no over-gating", () => {
		expect(overlaysBlocked(closed)).toBe(false);
		/* Every other gate holding, `blocked` from this set alone: this is the
		 *  normal case (reader watching the session, no sheet up). */
		expect(
			mayAcknowledge({
				appActive: true,
				focused: true,
				blocked: overlaysBlocked(closed),
				anchorVisible: true,
				completionComplete: true,
				streaming: false,
				unseen: true,
				hasToken: true,
				hasAnchor: true,
				sameConversation: true,
				hasClient: true,
			}),
		).toBe(true);
	});

	it.each([
		["runSettings"],
		["folder"],
		["panel"],
		["asks"],
		["slash"],
		["find"],
		["findBar"],
	] as const)("holds the screen while %s is open", (overlay) => {
		expect(overlaysBlocked({ ...closed, [overlay]: true })).toBe(true);
	});
});

describe("direct outcomes and broad receipt watermarks", () => {
	const human = {
		sequence: 4,
		completion_token: "direct",
		anchor_id: "a4",
		at_ms: 4000,
		kind: "complete",
	} as const;
	const attention: CompletionAttention = {
		conversation_id: "session/abc",
		revision: [7, 2],
		unseen: true,
		completion_token: "wake",
		anchor_id: "a7",
		kind: "complete",
		human_unread: human,
		human_unread_supported: true,
	};
	it("holds an unsupported or stale displaced target rather than choosing the wake", () => {
		for (const mismatch of [
			{ human_unread_supported: undefined },
			{ human_unread_supported: false },
			{ unseen: false },
			{ revision: [7, 4] },
			{ revision: [3, 2] },
			{ revision: [7, -1] },
			{ revision: [4, 2] },
			{ completion_token: "direct" },
		] satisfies Array<Partial<CompletionAttention>>) {
			expect(completionForView({ ...attention, ...mismatch })).toBeNull();
		}
		expect(
			completionForView({ ...attention, completion_token: null }),
		).toMatchObject({ token: "direct", anchorId: "a4" });
	});
	it("accepts only the exact retained sequence, including below an even newer unseen ambient head", () => {
		const observed = completionForView(attention);
		if (!observed) throw new Error("expected a retained target");
		const expected = { ...observed, conversationId: attention.conversation_id };
		const read: CompletionAttention = {
			...attention,
			revision: [7, 4],
			human_unread: null,
		};
		expect(settlesCompletion(read, expected)).toBe(true);
		expect(
			settlesCompletion(
				{ ...read, revision: [9, 4], completion_token: "other-wake" },
				expected,
			),
		).toBe(true);
		expect(
			settlesCompletion({ ...read, completion_token: null }, expected),
		).toBe(true);
		expect(
			settlesCompletion(read, expected, { ...attention, revision: [9, 2] }),
		).toBe(false);
		for (const mismatch of [
			{ conversation_id: "session/other" },
			{ revision: [6, 4] },
			{ revision: [7, 3] },
			{ revision: [7, 5] },
			{ revision: [7, 7], unseen: false },
			{ completion_token: "direct" },
			{ completion_token: "" },
			{ human_unread: undefined },
			{ human_unread: { ...human, sequence: 6 } },
		] satisfies Array<Partial<CompletionAttention>>) {
			expect(settlesCompletion({ ...read, ...mismatch }, expected)).toBe(false);
		}
	});
	it("a direct head needs matching identity, a cleared direct record and no later sequence", () => {
		const head: CompletionAttention = {
			...attention,
			revision: [4, 2],
			completion_token: "direct",
			anchor_id: "a4",
			human_unread_supported: undefined,
		};
		expect(completionForView({ ...head, anchor_id: "different" })).toBeNull();
		const observed = completionForView(head);
		if (!observed) throw new Error("expected the direct head");
		const expected = { ...observed, conversationId: head.conversation_id };
		const read: CompletionAttention = {
			...head,
			human_unread: null,
			unseen: false,
			revision: [4, 4],
		};
		expect(settlesCompletion(read, expected)).toBe(true);
		expect(
			settlesCompletion({ ...read, human_unread: undefined }, expected),
		).toBe(false);
		expect(settlesCompletion({ ...read, revision: [5, 4] }, expected)).toBe(
			false,
		);
	});
});

describe("settlesCompletion", () => {
	const expected = { conversationId: "session/abc", token: "token-a" };

	it("requires all three fields to agree — and `unseen` false", () => {
		expect(
			settlesCompletion(
				{
					conversation_id: "session/abc",
					completion_token: "token-a",
					unseen: false,
				},
				expected,
			),
		).toBe(true);
	});

	it.each([
		[
			"a 200 that still says unseen",
			{
				conversation_id: "session/abc",
				completion_token: "token-a",
				unseen: true,
			},
		],
		[
			"an answer about another conversation",
			{
				conversation_id: "session/other",
				completion_token: "token-a",
				unseen: false,
			},
		],
		[
			"an answer about another token",
			{
				conversation_id: "session/abc",
				completion_token: "token-b",
				unseen: false,
			},
		],
		[
			"an answer with no token at all",
			{ conversation_id: "session/abc", completion_token: null, unseen: false },
		],
	] as const)("refuses to settle on %s", (_name, answer) => {
		expect(settlesCompletion(answer, expected)).toBe(false);
	});
});

/**
 * Issue #322: a conversation whose live tail (the relay's 80-row frame) is all
 * peer receipts and tool rows names a completion anchor that only exists in
 * the history the reader paged in. The gate read the anchor from the live
 * tail alone, so a completion the reader could see never counted as complete
 * and its notification never cleared.
 */
describe("completionAnchorEntry", () => {
	const row = (
		id: string,
		over: Partial<TranscriptEntry> = {},
	): TranscriptEntry => ({
		id,
		kind: "assistant",
		text: "Done.",
		tool_call_id: "",
		tool_name: "",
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
	const tail = [
		row("m-peer-1", { kind: "peer_message" }),
		row("m-tool-1", { kind: "tool" }),
	];

	it("finds an anchor that only the paged-in history holds", () => {
		const paged = row("m-answer");
		expect(completionAnchorEntry("m-answer", [paged, ...tail], tail)).toBe(
			paged,
		);
	});

	it("prefers the live frame's copy when both hold the anchor", () => {
		const held = row("m-tool-1", { kind: "tool", final: false });
		const live = row("m-tool-1", { kind: "tool" });
		expect(completionAnchorEntry("m-tool-1", [held], [live])).toBe(live);
	});

	it("answers undefined for a missing anchor or none at all", () => {
		expect(completionAnchorEntry("m-gone", tail, tail)).toBeUndefined();
		expect(completionAnchorEntry(null, tail, tail)).toBeUndefined();
		expect(completionAnchorEntry(undefined, tail, tail)).toBeUndefined();
	});
});
