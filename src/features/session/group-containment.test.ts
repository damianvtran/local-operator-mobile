import { describe, expect, it } from "vitest";

import type { TranscriptEntry } from "@/contracts";
import {
	entryRegister,
	GROUP_GUIDE_START_CLASS,
	GROUP_INSET_CLASS,
	groupDepth,
	isBlankAssistantEntry,
	SPACING_TIER_CLASS,
	spacingTiersOf,
} from "@/features/session/components/trace-rail";
import { groupContainment } from "@/features/session/group-containment";
import {
	condensePlan,
	foldPlan,
	groupPlan,
	type TranscriptItem,
} from "@/features/session/turn-condensing";
import { foldBarId, turnBarId } from "@/ui/a11y";

/**
 * Operator report, iOS build 836: "when you expand action groups the spacing
 * seems to be uneven and it's hard to tell what's part of the group". Two
 * defects, pinned here at the plan level (the render half is in
 * `components/live-glyph.test.tsx`'s "an expanded group keeps the live child
 * indicator" block and `components/transcript-row-blank.test.tsx`):
 *
 *   1. UNEVEN: the live projection carries one blank assistant row per tool
 *      batch, and each one rendered as 24 pt of empty prose rhythm between two
 *      tool rows.
 *   2. CONTAINMENT: an opened bar's rows came back on the bar's own rail.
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
const user = (id: string) => row({ id, kind: "user", text: "do the thing" });
const tool = (id: string, name = "todo", over: Partial<TranscriptEntry> = {}) =>
	row({ id, kind: "tool", tool_call_id: id, tool_name: name, ...over });
const prose = (id: string, text: string) =>
	row({ id, kind: "assistant", text });
/** A tool-only model message as the relay's LIVE fold projects it
 *  (`MessageStartEvent` arm): an assistant row with no text. */
const blank = (id: string) => prose(id, "");
const asItems = (entries: TranscriptEntry[]): TranscriptItem[] =>
	entries.map((entry) => ({ kind: "entry", id: entry.id, entry }));

/** The operator's screenshot, as the wire carried it: a completed turn whose
 *  three actions came in two batches (task + todo add, then todo block), each
 *  batch opened by a blank assistant row, then the closing answer. A second
 *  turn after it makes the first one condensable. */
const screenshotTurn = (): TranscriptEntry[] => [
	user("u1"),
	blank("a1"),
	tool("t1", "task"),
	tool("t2", "todo"),
	blank("a2"),
	tool("t3", "todo"),
	prose("a3", "Delegated; the todo is blocked on review."),
	user("u2"),
	prose("a4", "next"),
];

const plan = (entries: TranscriptEntry[], expanded: ReadonlySet<string>) => {
	const turns = condensePlan({
		entries,
		expanded,
		latch: new Map(),
		live: false,
	});
	return { turns };
};

describe("blank assistant rows take no space (root cause of the uneven gaps)", () => {
	it("classifies only an assistant row with nothing to paint as blank", () => {
		expect(isBlankAssistantEntry(blank("a"))).toBe(true);
		expect(isBlankAssistantEntry(prose("a", "  \n "))).toBe(true);
		expect(isBlankAssistantEntry(prose("a", "on it"))).toBe(false);
		expect(
			isBlankAssistantEntry(
				row({
					id: "a",
					kind: "assistant",
					images: [{ index: 0, mime_type: "image/png" }],
				} as Partial<TranscriptEntry> & Pick<TranscriptEntry, "id" | "kind">),
			),
		).toBe(false);
		// A blank TOOL or notice is not this rule's business.
		expect(isBlankAssistantEntry(tool("t"))).toBe(false);
		expect(entryRegister(blank("a"))).toBe("none");
		expect(entryRegister(prose("a", "x"))).toBe("prose");
	});

	it("keeps tool rows on one even rhythm across a blank batch boundary", () => {
		const tiers = spacingTiersOf(
			asItems([tool("t1"), tool("t2"), blank("a2"), tool("t3")]),
		);
		// Before: a2 = block (8 pt) and t3 = block (8 pt) around a py-1 box.
		expect(tiers.get("a2")).toBe("trace");
		expect(tiers.get("t3")).toBe("trace");
		expect(SPACING_TIER_CLASS.trace).toBe("");
		expect(tiers.get("t2")).toBe("trace");
	});

	it("still separates real prose from trace rows by a block step", () => {
		const tiers = spacingTiersOf(
			asItems([tool("t1"), blank("a1"), prose("a2", "hello"), tool("t2")]),
		);
		expect(tiers.get("a2")).toBe("block");
		expect(tiers.get("t2")).toBe("block");
	});

	it("does not let a leading blank row steal the first item's tier", () => {
		const tiers = spacingTiersOf(asItems([blank("a0"), user("u1")]));
		expect(tiers.get("u1")).toBe("first");
	});
});

describe("groupContainment", () => {
	it("marks nothing while every bar is closed — collapse restores the layout", () => {
		const { turns } = plan(screenshotTurn(), new Set());
		expect(turns.items.some((item) => item.kind === "bar")).toBe(true);
		expect(
			groupContainment(turns.items, turns.turns, [], turns.bars).size,
		).toBe(0);
	});

	it("contains every flat member row of an opened single-tier bar at depth 1 (zero nested FoldBars)", () => {
		const { turns } = plan(screenshotTurn(), new Set(["u1"]));
		const depth = groupContainment(turns.items, turns.turns, [], turns.bars);
		const ids = turns.items.map((item) => item.id);
		expect(ids).toContain(turnBarId("u1"));
		expect(turns.items.some((item) => item.kind === "fold")).toBe(false);
		// Interleaved blank `a2` stays inside the bar so the guide is unbroken;
		// leading blank `a1` sits outside before the bar; closing prose `a3` stays on the page rail.
		const members = ids.filter((id) => depth.has(id));
		expect(members).toEqual(["t1", "t2", "a2", "t3"]);
		for (const id of members) expect(depth.get(id)).toBe(1);
		expect(depth.has("a3")).toBe(false);
		expect(depth.has(turnBarId("u1"))).toBe(false);
	});

	it("contains multiple chronological bars independently at depth 1 without nesting", () => {
		const entries = [
			user("u1"),
			tool("t1", "read"),
			tool("t2", "read"),
			prose("mid", "Found it."),
			tool("t3", "bash"),
			prose("a3", "Done."),
		];
		const { turns } = plan(entries, new Set(["u1"]));
		const depth = groupContainment(turns.items, turns.turns, [], turns.bars);
		expect(depth.get("t1")).toBe(1);
		expect(depth.get("t2")).toBe(1);
		expect(depth.has("mid")).toBe(false);
		expect(depth.has("a3")).toBe(false);
		expect(depth.has(foldBarId("fold:call:t3"))).toBe(false);
	});

	it("contains an opened fold's rows outside any turn bar at depth 1", () => {
		const entries = [user("u1"), tool("t1"), tool("t2"), tool("t3")];
		const items = asItems(entries);
		const closed = foldPlan({ items, expanded: new Set(), live: true });
		const key = closed.folds[0]?.key ?? "";
		expect(groupContainment(closed.items, [], closed.folds).size).toBe(0);
		const open = foldPlan({ items, expanded: new Set([key]), live: true });
		const depth = groupContainment(open.items, [], open.folds);
		expect([...depth.entries()]).toEqual([
			["t1", 1],
			["t2", 1],
			["t3", 1],
		]);
	});

	it("contains an opened QuietGroupBar's member rows at depth 1 and clears on close", () => {
		const entries = [
			user("u1"),
			row({
				id: "p1",
				kind: "peer_message",
				text: "first",
				details: { sender: { conversation_name: "reviewer" } },
			}),
			row({
				id: "p2",
				kind: "peer_message",
				text: "second",
				details: { sender: { conversation_name: "reviewer" } },
			}),
			prose("a1", "Done."),
		];
		const items = asItems(entries);
		const closed = groupPlan({ items, expanded: new Set(), latch: new Map() });
		expect(groupContainment(closed.items, [], []).size).toBe(0);

		const open = groupPlan({
			items,
			expanded: new Set(["qg:p1"]),
			latch: new Map(),
		});
		const depth = groupContainment(open.items, [], []);
		expect(depth.get("p1")).toBe(1);
		expect(depth.get("p2")).toBe(1);
		expect(depth.has("quiet-group-qg:p1")).toBe(false);
		expect(depth.has("a1")).toBe(false);
	});

	it("maps depth to one 24 pt step and one guide per level, capped", () => {
		expect(GROUP_INSET_CLASS[groupDepth(undefined)]).toBe("");
		expect(GROUP_INSET_CLASS[groupDepth(1)]).toBe("ps-6");
		expect(GROUP_INSET_CLASS[groupDepth(2)]).toBe("ps-12");
		expect(groupDepth(9)).toBe(3);
		expect(GROUP_GUIDE_START_CLASS.slice(0, 2)).toEqual([
			"start-5",
			"start-11",
		]);
	});
});

/* Single-tier live/reload parity: the live projection carries a blank assistant
 * row per tool batch and the history fold does not. Once zero-size blank rows
 * are filtered out, live and reload plan to the exact same single-tier bar,
 * flat expanded rows, and depth-1 containment in every open state. */
describe("live and reload plan an opened turn identically", () => {
	const withoutBlanks = (entries: TranscriptEntry[]) =>
		entries.filter((entry) => !isBlankAssistantEntry(entry));
	const blankIds = (entries: TranscriptEntry[]) =>
		new Set(entries.filter(isBlankAssistantEntry).map((entry) => entry.id));
	const shape = (
		entries: TranscriptEntry[],
		expanded: ReadonlySet<string>,
		hide: ReadonlySet<string>,
	) => {
		const { turns } = plan(entries, expanded);
		const depth = groupContainment(turns.items, turns.turns, [], turns.bars);
		const visible = turns.items.filter((item) => !hide.has(item.id));
		return {
			items: visible.map((item) => `${item.kind}:${item.id}`),
			depth: visible.map((item) => depth.get(item.id) ?? 0),
			bars: turns.bars.map((bar) => [
				bar.key,
				bar.hiddenIds.filter((id) => !hide.has(id)),
			]),
		};
	};

	const cases: Array<[string, TranscriptEntry[]]> = [
		["the screenshot turn (task, todo | todo)", screenshotTurn()],
		[
			"read | read | read",
			[
				user("u1"),
				blank("a1"),
				tool("t1", "read"),
				blank("a2"),
				tool("t2", "read"),
				blank("a3"),
				tool("t3", "read"),
				prose("a4", "Read all three."),
				user("u2"),
				prose("a5", "next"),
			],
		],
		[
			"bash, bash | read",
			[
				user("u1"),
				blank("a1"),
				tool("t1", "bash"),
				tool("t2", "bash"),
				blank("a2"),
				tool("t3", "read"),
				prose("a3", "Ran and read."),
				user("u2"),
				prose("a4", "next"),
			],
		],
	];

	for (const [name, live] of cases) {
		it(`${name}: same plan in every open state`, () => {
			const reload = withoutBlanks(live);
			const hide = blankIds(live);
			for (const expanded of [new Set<string>(), new Set(["u1"])]) {
				const fromLive = shape(live, expanded, hide);
				const fromReload = shape(reload, expanded, new Set());
				expect(fromLive, [...expanded].join(",")).toEqual(fromReload);
			}
		});
	}

	it("keeps blank rows in order when expanding a single-tier bar", () => {
		const live = screenshotTurn();
		const closed = plan(live, new Set()).turns.items.map((i) => i.id);
		expect(closed).toEqual(["u1", "a1", turnBarId("u1"), "a3", "u2", "a4"]);
		const open = plan(live, new Set(["u1"])).turns;
		expect(open.items.map((i) => i.id)).toEqual([
			"u1",
			"a1",
			turnBarId("u1"),
			"t1",
			"t2",
			"a2",
			"t3",
			"a3",
			"u2",
			"a4",
		]);
	});

	it("folds a live turn's batches into the one run a reload folds (QA Q1)", () => {
		const live = [
			user("u1"),
			blank("a1"),
			tool("t1"),
			tool("t2"),
			tool("t3"),
			blank("a2"),
			tool("t4"),
			tool("t5"),
		];
		const reload = withoutBlanks(live);
		const run = (entries: TranscriptEntry[]) =>
			condensePlan({
				entries,
				expanded: new Set(),
				latch: new Map(),
				live: true,
			});
		const hide = blankIds(live);
		expect(
			run(live).bars.map((b) => b.hiddenIds.filter((id) => !hide.has(id))),
		).toEqual([["t1", "t2", "t3", "t4", "t5"]]);
		expect(
			run(live).bars.map((b) => b.hiddenIds.filter((id) => !hide.has(id))),
		).toEqual(run(reload).bars.map((b) => [...b.hiddenIds]));
		expect(
			run(live)
				.items.filter((item) => !hide.has(item.id))
				.map((item) => item.id),
		).toEqual(run(reload).items.map((item) => item.id));
	});

	it("folds immediately from tool #1 even across an interleaved blank row", () => {
		const live = [
			user("u1"),
			tool("t1"),
			blank("a1"),
			tool("t2"),
			prose("a2", "ok"),
		];
		const planned = condensePlan({
			entries: live,
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});
		expect(planned.bars).toHaveLength(1);
		expect(planned.bars[0]?.hiddenIds).toEqual(["t1", "a1", "t2"]);
		expect(planned.items.map((i) => i.id)).toEqual([
			"u1",
			turnBarId("u1"),
			"a2",
		]);
	});
});
