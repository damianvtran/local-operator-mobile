import { describe, expect, it } from "vitest";

import type { TranscriptEntry } from "@/contracts";
import {
	SPACING_TIER_CLASS,
	spacingTiersOf,
	tailSpacingTier,
} from "@/features/session/components/trace-rail";
import {
	sessionLiveBar,
	sessionWorkingRegion,
} from "@/features/session/live-bar";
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
