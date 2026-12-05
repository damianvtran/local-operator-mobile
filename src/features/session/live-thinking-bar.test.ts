import { describe, expect, it } from "vitest";

import type { TranscriptEntry } from "@/contracts";
import { condensePlan } from "@/features/session/turn-condensing";

/**
 * Operator: "make sure it's the same as the UI where thinking has the shimmering
 * and then updates to the grouped style with right chevron, instead of having the
 * separate loading indicator". The live thinking phase (reasoning, no tool yet) is
 * the turn bar, not a flat static `◇ Thinking ▸` row beside a second indicator,
 * and `newestTurn` tells a host exactly when NOTHING carries the turn.
 */
const row = (
	over: Partial<TranscriptEntry> & Pick<TranscriptEntry, "id" | "kind">,
): TranscriptEntry => ({
	text: "",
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
const user = row({ id: "u1", kind: "user", text: "look into it" });
const reasoning = (done: boolean, id = "r1") =>
	row({
		id,
		kind: "reasoning",
		text: "weighing options",
		final: done,
		text_complete: done,
	});
const tool = (state: TranscriptEntry["tool_state"], id = "tc-1") =>
	row({ id, kind: "tool", tool_name: "web_search", tool_state: state });
const prose = (over: Partial<TranscriptEntry> = {}) =>
	row({
		id: "a1",
		kind: "assistant",
		text: "Checking the advisories",
		...over,
	});
/** Prose that finished but declares calls the relay has not sent yet. */
const callsTools = (over: Partial<TranscriptEntry> = {}) =>
	prose({ calls_tools: true, ...over } as Partial<TranscriptEntry>);

const plan = (entries: TranscriptEntry[], live = true) =>
	condensePlan({ entries, expanded: new Set(), latch: new Map(), live });
const bars = (p: ReturnType<typeof plan>) =>
	p.items.filter((item) => item.kind === "bar");
const flatReasoning = (p: ReturnType<typeof plan>) =>
	p.items.filter(
		(item) => item.kind === "entry" && item.entry.kind === "reasoning",
	);

describe("the live thinking phase is the turn bar", () => {
	it.each([
		["streaming reasoning", [user, reasoning(false)]],
		["finished reasoning, no tool yet", [user, reasoning(true)]],
	])("%s: one shimmering bar, no flat reasoning row", (_name, entries) => {
		const p = plan(entries);
		expect(bars(p)).toHaveLength(1);
		expect(bars(p)[0]).toMatchObject({
			kind: "bar",
			turnKey: "u1",
			segmentActive: true,
			turnActive: true,
			facts: { steps: 0 },
		});
		expect(flatReasoning(p)).toHaveLength(0);
		expect(p.newestTurn).toEqual({ active: true, carried: true });
	});

	it("keeps its key when the first tool lands, so it grows into the grouped bar", () => {
		const thinking = bars(plan([user, reasoning(true)]))[0];
		const grouped = bars(plan([user, reasoning(true), tool("running")]))[0];
		expect(thinking?.id).toBeDefined();
		expect(thinking?.id).toBe(grouped?.id);
		expect(grouped).toMatchObject({ segmentActive: true, facts: { steps: 1 } });
	});

	it("opens onto the reasoning it stands for", () => {
		const p = condensePlan({
			entries: [user, reasoning(false)],
			expanded: new Set(["u1"]),
			latch: new Map(),
			live: true,
		});
		expect(
			p.items.some(
				(item) =>
					item.kind === "entry" &&
					item.entry.id === "r1" &&
					item.inOpenGroup === true,
			),
		).toBe(true);
	});

	it("a settled reasoning-only turn is still the flat disclosure", () => {
		const p = plan(
			[user, reasoning(true), prose({ id: "a9", text: "Done" })],
			false,
		);
		expect(bars(p)).toHaveLength(0);
		expect(flatReasoning(p)).toHaveLength(1);
		expect(p.newestTurn.active).toBe(false);
	});

	it("reasoning the turn has moved past has no present tense: it stays flat", () => {
		const p = plan([user, reasoning(true), callsTools()]);
		expect(bars(p)).toHaveLength(0);
		expect(flatReasoning(p)).toHaveLength(1);
	});
});

describe("newestTurn: when nothing carries the live turn", () => {
	it("first-token wait: active, not carried", () => {
		expect(plan([user]).newestTurn).toEqual({ active: true, carried: false });
		expect(plan([]).newestTurn).toEqual({ active: false, carried: false });
	});

	it.each([
		["a running tool", [user, tool("running")]],
		["between tool calls", [user, tool("done")]],
		["between tools, reasoning again", [user, tool("done"), reasoning(false)]],
		[
			"answer text still streaming",
			[user, prose({ final: false, text_complete: false })],
		],
	])("%s: carried", (_name, entries) => {
		expect(plan(entries).newestTurn).toEqual({ active: true, carried: true });
	});

	it("prose that finished but declares calls_tools: active, NOT carried", () => {
		expect(plan([user, callsTools()]).newestTurn).toEqual({
			active: true,
			carried: false,
		});
	});

	it("a finished answer closes the turn even while the stream flag lingers", () => {
		expect(plan([user, prose()]).newestTurn).toEqual({
			active: false,
			carried: false,
		});
	});

	it("only the newest turn counts", () => {
		const older = [user, prose({ id: "a0", text: "Done" })];
		const next = row({ id: "u2", kind: "user", text: "and now?" });
		expect(plan([...older, next]).newestTurn).toEqual({
			active: true,
			carried: false,
		});
	});
});
