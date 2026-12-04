import { describe, expect, it } from "vitest";

import type { TranscriptEntry } from "@/contracts";
import {
	SPACING_TIER_CLASS,
	spacingTiersOf,
	tailSpacingTier,
} from "@/features/session/components/trace-rail";
import { sessionLiveBar } from "@/features/session/live-bar";
import { condensePlan } from "@/features/session/turn-condensing";

const input = {
	tray: true,
	compact: false,
	streaming: true,
	decisionPending: false,
	startedS: 4,
	testID: "live-turn-bar",
};

describe("sessionLiveBar: who asks for the bar on the session screen", () => {
	it("a portrait phone with a running turn asks, seeded with the wire's age", () => {
		expect(sessionLiveBar(input)).toEqual({
			elapsedS: 4,
			testID: "live-turn-bar",
		});
		expect(sessionLiveBar({ ...input, startedS: null })?.elapsedS).toBe(0);
	});

	it.each([
		["short landscape keeps the working line", { compact: true }],
		["a tablet (no tray) keeps its inline working line", { tray: false }],
		["an idle session", { streaming: false }],
		["a pending ask or approval", { decisionPending: true }],
	])("%s: no bar", (_name, over) => {
		expect(sessionLiveBar({ ...input, ...over })).toBeNull();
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
