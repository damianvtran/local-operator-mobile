/**
 * Transcript condensing polish (Slice 2): the Tier A fold, idle completed-turn
 * condensing, semantic tool names/summaries, Team Bridge receipt attribution,
 * the shared 16 pt / 40 pt rail and the vertical spacing tiers.
 *
 * Every positive case sits beside its negative control, so a pass cannot come
 * from a predicate that is simply always true (or always false).
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { TranscriptEntry } from "@/contracts";
import {
	SPACING_TIER_CLASS,
	spacingTierBetween,
	TRACE_BAR_PAD_CLASS,
	TRACE_COLUMN_GAP_CLASS,
	TRACE_EXPANDED_INDENT_CLASS,
	TRACE_GLYPH_BOX_CLASS,
	TRACE_GLYPH_ROW_CLASS,
	TRACE_GLYPH_SLOT_CLASS,
	TRACE_PRESSABLE_BESIDE_GLYPH_CLASS,
	TRACE_ROW_OUTER_CLASS,
	TRACE_TEXT_RAIL_INSET_CLASS,
} from "@/features/session/components/trace-rail";
import {
	buildFoldRun,
	FOLD_MIN_ACTIONS,
	foldBarAccessibleName,
	foldSettledUnits,
} from "@/features/session/fold-model";
import { groupContainment } from "@/features/session/group-containment";
import {
	bridgeReceiptLabel,
	bridgeReceiptMeta,
	displayToolName,
	toLines,
	toolRowSummary,
} from "@/features/session/projection";
import {
	barAccessibleName,
	barPhrases,
	condensePlan,
	foldPlan,
	groupPlan,
	type LatchedTurn,
	type QuietGroup,
	type TranscriptItem,
} from "@/features/session/turn-condensing";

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
const answer = (id: string) => row({ id, kind: "assistant", text: "done" });
const tool = (id: string, name = "bash", over: Partial<TranscriptEntry> = {}) =>
	row({
		id,
		kind: "tool",
		tool_name: name,
		tool_call_id: `call-${id}`,
		elapsed_s: 1,
		...over,
	});
/** A Tailwind spacing class's numeric step (`px-4` → 4, i.e. 16 pt). */
const SPACING_STEP = /-(\d+)$/;
const OFF_SCALE_SPACING = /\b-?(?:p[trblxyse]?|m[trblxyse]?|gap)-\d+\.5\b/;
const NO_LATCH: ReadonlyMap<string, LatchedTurn> = new Map();
const NONE: ReadonlySet<string> = new Set();
const entryItems = (entries: TranscriptEntry[]): TranscriptItem[] =>
	entries.map((entry) => ({ kind: "entry", id: entry.id, entry }));

describe("single-tier immediate condensing (active & idle)", () => {
	const turn = [user("u1"), tool("t1"), tool("t2"), answer("a1")];

	it("condenses the settled LAST turn once the session is idle", () => {
		const plan = condensePlan({
			entries: turn,
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		expect(plan.turns[0]?.condensed).toBe(true);
		expect(plan.items.map((item) => item.kind)).toEqual([
			"entry",
			"bar",
			"entry",
		]);
		// The opening prompt is marked condensed while its finished turn is collapsed:
		// its image strip waits for the bar, its text keeps the 8-line Show more clamp.
		expect(plan.items[0]).toMatchObject({ id: "u1", condensed: true });
		expect(plan.items[1]).toMatchObject({
			kind: "bar",
			segmentActive: false,
			turnActive: false,
		});
	});

	it("condenses an active turn immediately from tool #1 without clamping the opening prompt", () => {
		const activeTurn = [
			user("u1"),
			tool("t1", "bash", { tool_state: "running", intent: "Running checks" }),
		];
		const plan = condensePlan({
			entries: activeTurn,
			expanded: NONE,
			latch: NO_LATCH,
			live: true,
		});
		expect(plan.turns[0]?.condensed).toBe(true);
		expect(plan.items.map((item) => item.kind)).toEqual(["entry", "bar"]);
		expect(plan.items[0]).not.toHaveProperty("condensed");
		expect(plan.items[1]).toMatchObject({
			kind: "bar",
			segmentActive: true,
			turnActive: true,
		});
	});

	it("keeps an idle-condensed turn condensed when the next turn starts live", () => {
		const idle = condensePlan({
			entries: turn,
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		const next = condensePlan({
			entries: [
				...turn,
				user("u2"),
				tool("t3", "bash", { tool_state: "running" }),
			],
			expanded: NONE,
			latch: idle.latch,
			live: true,
		});
		expect(next.turns[0]?.condensed).toBe(true);
		expect(next.turns[1]?.condensed).toBe(true);
		const bars = next.items.filter((item) => item.kind === "bar");
		expect(bars[0]).toMatchObject({
			turnKey: "u1",
			segmentActive: false,
			turnActive: false,
		});
		expect(bars[1]).toMatchObject({
			turnKey: "u2",
			segmentActive: true,
			turnActive: true,
		});
		// The second turn's prompt is a turn boundary for the spacing tiers.
		expect(next.items.find((item) => item.id === "u2")).toMatchObject({
			opensTurn: true,
		});
	});

	it("un-clamps the prompt when the reader opens the bar", () => {
		const plan = condensePlan({
			entries: turn,
			expanded: new Set(["u1"]),
			latch: NO_LATCH,
			live: false,
		});
		expect(plan.items[0]).not.toHaveProperty("condensed");
		expect(plan.items.map((item) => item.id)).toContain("t1");
	});

	it("condenses a stopped turn without a closing answer into past tense without latching prematurely", () => {
		const plan = condensePlan({
			entries: [user("u1"), tool("t1")],
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		expect(plan.turns[0]?.condensed).toBe(true);
		expect(plan.items[1]).toMatchObject({
			kind: "bar",
			segmentActive: false,
			turnActive: false,
		});
		// Not structurally closed yet, so a resumed stream can still merge tool #2 into `u1`.
		expect(plan.latch.has("u1")).toBe(false);
	});
});

describe("Tier A fold runs", () => {
	it(`folds immediately from ${FOLD_MIN_ACTIONS} tool call (and never 0)`, () => {
		expect(buildFoldRun([])).toBeNull();
		const single = buildFoldRun([tool("a")]);
		expect(single?.actions).toHaveLength(1);
		const run = buildFoldRun([tool("a"), tool("b", "read"), tool("c", "grep")]);
		expect(run?.key).toBe("fold:call:call-a");
		expect(run?.actions).toHaveLength(3);
		if (run === null) throw new Error("expected a fold");
		expect(foldSettledUnits(run.countSegments, run.receiptEntries)).toEqual([
			"2 files",
			"1 shell",
		]);
	});

	it("tracks failedCount internally without announcing failure tallies on the collapsed bar", () => {
		const run = buildFoldRun([
			tool("a"),
			tool("b", "bash", { tool_state: "failed" }),
			tool("c"),
		]);
		const clean = buildFoldRun([tool("a"), tool("b"), tool("c")]);
		if (run === null || clean === null) throw new Error("expected folds");
		expect(run.failedCount).toBe(1);
		expect(foldBarAccessibleName(run)).toBe("Worked for 3s");
		expect(foldBarAccessibleName(run)).not.toContain("failed");
		expect(clean.failedCount).toBe(0);
		expect(foldBarAccessibleName(clean)).toBe("Worked for 3s");
	});

	it("names the running call on a live fold", () => {
		const run = buildFoldRun([
			tool("a"),
			tool("b"),
			tool("c", "mcp__github__search_issues", { tool_state: "running" }),
		]);
		expect(run?.running).toBe(true);
		expect(run?.liveAction?.displayName).toBe("search_issues");
	});

	it("breaks a run on a media card and on prose, condensing from tool #1 on both sides", () => {
		const items = entryItems([
			user("u1"),
			tool("a"),
			tool("b"),
			tool("img", "generate_image"),
			tool("c"),
			tool("d"),
			tool("e"),
			answer("x"),
		]);
		const plan = foldPlan({ items, expanded: NONE, live: true });
		expect(plan.items.map((item) => item.kind)).toEqual([
			"entry", // prompt
			"fold", // a, b condense immediately from tool #1
			"entry", // the image card stays visible
			"fold", // c, d, e
			"entry", // answer
		]);
		expect(plan.folds.map((f) => [...f.hiddenIds])).toEqual([
			["a", "b"],
			["c", "d", "e"],
		]);
	});

	it("never folds no_reply (the quiet close is not work)", () => {
		const items = entryItems([tool("q", "no_reply")]);
		expect(foldPlan({ items, expanded: NONE }).folds).toHaveLength(0);
	});

	it("re-emits the folded rows after its bar when the reader opens it", () => {
		const items = entryItems([tool("a"), tool("b"), tool("c")]);
		const closed = foldPlan({ items, expanded: NONE });
		const key = closed.folds[0]?.key ?? "";
		const open = foldPlan({ items, expanded: new Set([key]) });
		expect(open.items.map((item) => item.id)).toEqual([
			`fold-bar-${key}`,
			"a",
			"b",
			"c",
		]);
	});

	it("keys the fold canonically across live-to-durable replacement", () => {
		const live = buildFoldRun([
			tool("tc-1", "bash", { tool_call_id: "1" }),
			tool("tc-2", "bash", { tool_call_id: "2" }),
			tool("tc-3", "bash", { tool_call_id: "3" }),
		]);
		const durable = buildFoldRun([
			tool("m:1", "bash", { tool_call_id: "1" }),
			tool("m:2", "bash", { tool_call_id: "2" }),
			tool("m:3", "bash", { tool_call_id: "3" }),
		]);
		expect(live?.key).toBe(durable?.key);
		expect(live?.rowIds).not.toEqual(durable?.rowIds);
	});
});

describe("semantic tool names and summaries", () => {
	it("strips the mcp__<server>__ prefix, and leaves plain names alone", () => {
		expect(displayToolName("mcp__linear__list_issues")).toBe("list_issues");
		expect(displayToolName("bash")).toBe("bash");
	});

	it("replaces a Python-repr summary with the call's own intent", () => {
		const summary = toolRowSummary({
			tool_name: "jobs",
			summary: "i='Checking the build', op='peek'",
			intent: "",
			details: {},
		});
		expect(summary).not.toContain("i='");
		expect(summary).toContain("Checking the build");
		// Negative control: an ordinary summary passes through untouched.
		expect(
			toolRowSummary({
				tool_name: "bash",
				summary: "git status",
				intent: "",
				details: {},
			}),
		).toBe("git status");
	});

	it("formats nested args as JSON, never [object Object]", () => {
		const lines = toLines({ query: { q: "x" }, tags: [{ a: 1 }], n: 2 });
		expect(lines.join("\n")).not.toContain("[object Object]");
		expect(lines).toEqual(['query: {"q":"x"}', 'tags: [{"a":1}]', "n: 2"]);
	});
});

describe("Team Bridge receipt attribution", () => {
	const receipt = (bridge: object) =>
		row({
			id: "b1",
			kind: "notice",
			custom_type: "team_bridge_message",
			text: "hello",
			details: { bridge_receipt: bridge } as TranscriptEntry["details"],
		});

	it("names the sender and the channel", () => {
		const entry = receipt({
			v: 1,
			sender: { name: "Ada" },
			conversation: { kind: "channel", label: "release" },
			attachment_count: 2,
		});
		expect(bridgeReceiptLabel(entry)).toBe("Ada");
		expect(bridgeReceiptMeta(entry)).toBe("#release · 2 attachments");
	});

	it("says DM for a direct message, and falls back without a v1 receipt", () => {
		expect(
			bridgeReceiptMeta(receipt({ v: 1, conversation: { kind: "dm" } })),
		).toBe("DM");
		const unversioned = receipt({ v: 2, sender: { name: "Ada" } });
		expect(bridgeReceiptLabel(unversioned)).toBe("Team Bridge");
		expect(bridgeReceiptMeta(unversioned)).toBe("");
	});

	it("strips bidi controls from the sender name", () => {
		const entry = receipt({ v: 1, sender: { name: "A\u202Eda" } });
		expect(bridgeReceiptLabel(entry)).toBe("Ada");
	});
});

describe("the shared rail and spacing tiers", () => {
	it("puts the glyph at 16 pt and the text at 40 pt", () => {
		const pt = (cls: string): number => {
			const step = SPACING_STEP.exec(cls.split(" ")[0] ?? "");
			return step ? Number(step[1]) * 4 : Number.NaN;
		};
		const glyphX = pt(TRACE_ROW_OUTER_CLASS) + pt(TRACE_BAR_PAD_CLASS);
		const textX =
			glyphX + pt(TRACE_GLYPH_BOX_CLASS) + pt(TRACE_COLUMN_GAP_CLASS);
		expect(glyphX).toBe(16);
		expect(textX).toBe(40);
		// An expanded panel's `ps-6` inside the `px-4` row lands on that rail too.
		expect(pt(TRACE_ROW_OUTER_CLASS) + pt(TRACE_EXPANDED_INDENT_CLASS)).toBe(
			40,
		);
	});

	/* PR #223 CI (U-41, "rail drift: line 2 starts 24pt off the row's rail"):
	 * the audit reads every text node inside a caret-bearing button as one of
	 * its lines, so a glyph INSIDE the button set line 1 at 16 pt while a
	 * wrapped line sat on 40 pt. The glyph now lives in a sibling slot. */
	it("starts the pressable after the glyph and every line it owns at 40 pt", () => {
		const step = (cls: string): number => {
			const match = /^[a-z]+-(\d+)$/.exec(cls);
			return match === null ? Number.NaN : Number(match[1]) * 4;
		};
		const pick = (classes: string, prefix: string): number =>
			step(classes.split(" ").find((c) => c.startsWith(prefix)) ?? "");
		const slotX = pick(TRACE_ROW_OUTER_CLASS, "px-");
		const pressableX = slotX + pick(TRACE_GLYPH_SLOT_CLASS, "w-");
		expect(slotX).toBe(16);
		// The button's box starts AFTER the glyph (32 pt): drawn under it, U-08
		// read the glyph's ink inside a control it is not part of (30 FAIL).
		expect(pressableX).toBe(32);
		expect(pressableX + pick(TRACE_TEXT_RAIL_INSET_CLASS, "ps-")).toBe(40);
		// The same 40 pt the shared rail declares for the old in-row layout.
		expect(
			slotX +
				pick(TRACE_GLYPH_BOX_CLASS, "w-") +
				pick(TRACE_COLUMN_GAP_CLASS, "gap-"),
		).toBe(40);
		expect(TRACE_GLYPH_ROW_CLASS.split(" ")).toContain("items-baseline");
		expect(TRACE_PRESSABLE_BESIDE_GLYPH_CLASS).not.toMatch(/-m[se]-/);
	});

	it.each(["collapsed-row", "tool-row", "ask-response-row"])(
		"%s draws its glyph outside the pressable",
		(name) => {
			const source = readFileSync(
				new URL(`./components/${name}.tsx`, import.meta.url),
				"utf8",
			);
			const open = source.indexOf("<Pressable");
			const close = source.indexOf("</Pressable>");
			expect(open).toBeGreaterThan(0);
			const inside = source.slice(open, close);
			const before = source.slice(0, open);
			expect(inside).not.toContain("TRACE_GLYPH_BOX_CLASS");
			expect(inside).not.toContain('"text-start font-mono text-mono-sm"');
			expect(inside).toContain("TRACE_PRESSABLE_BESIDE_GLYPH_CLASS");
			expect(inside).toContain("TRACE_TEXT_RAIL_INSET_CLASS");
			expect(before).toContain("TRACE_GLYPH_ROW_CLASS");
			expect(before).toContain("TRACE_GLYPH_SLOT_CLASS");
			expect(before).toMatch(/pointerEvents="none"/);
			// U-42: no off-scale half step anywhere in the row.
			const code = source
				.replace(/\/\*[\s\S]*?\*\//g, "")
				.replace(/\/\/.*$/gm, "");
			expect(code).not.toMatch(
				/\b-?(?:p[trblxyse]?|m[trblxyse]?|gap)-\d+\.5\b/,
			);
		},
	);

	it.each(["quiet-group-bar", "calm-receipt-disclosure"])(
		"%s matches TurnBar's glyph-free calm disclosure and on-scale spacing (U-42)",
		(name) => {
			const source = readFileSync(
				new URL(`./components/${name}.tsx`, import.meta.url),
				"utf8",
			);
			const code = source
				.replace(/\/\*[\s\S]*?\*\//g, "")
				.replace(/\/\/.*$/gm, "");
			expect(code).not.toContain("TRACE_GLYPH_BOX_CLASS");
			expect(code).not.toContain("font-mono");
			expect(code).not.toContain("↔");
			expect(code).not.toContain("▸");
			expect(code).not.toContain("▾");
			expect(code).toContain("DisclosureChevron");
			expect(code).toContain("minHeight: TOUCH_FLOOR");
			expect(code).not.toMatch(OFF_SCALE_SPACING);
		},
	);

	it("separates turns by 16 pt, registers by 8 pt, and trace lines by nothing", () => {
		expect(spacingTierBetween(null, "user", false)).toBe("first");
		expect(spacingTierBetween("prose", "user", true)).toBe("turn");
		expect(spacingTierBetween("user", "trace", false)).toBe("block");
		expect(spacingTierBetween("trace", "prose", false)).toBe("block");
		expect(spacingTierBetween("trace", "trace", false)).toBe("trace");
		// A mid-turn steer is a register change, never a turn boundary.
		expect(spacingTierBetween("trace", "user", false)).toBe("block");
		expect(SPACING_TIER_CLASS).toEqual({
			first: "",
			turn: "pt-4",
			block: "pt-2",
			trace: "",
		});
	});
});

/* ------------------------------------------------- round 1 remediation (PR 223) */

const peerRow = (id: string, over: Partial<TranscriptEntry> = {}) =>
	row({
		id,
		kind: "peer_message",
		text: "a peer note",
		details: { sender: { conversation_name: "reviewer" } },
		...over,
	});
const NO_GROUPS: ReadonlyMap<string, QuietGroup> = new Map();
/** The list's two passes (`condensePlan` -> `groupPlan`), in its order, over one frame. */
const pipeline = (
	entries: TranscriptEntry[],
	options: {
		live: boolean;
		expanded?: ReadonlySet<string>;
		latch?: ReadonlyMap<string, LatchedTurn>;
		sessionId?: string;
		gapIndex?: number;
	},
) => {
	const expanded = options.expanded ?? NONE;
	const plan = condensePlan({
		entries,
		expanded,
		latch: options.latch ?? NO_LATCH,
		gapIndex: options.gapIndex ?? -1,
		live: options.live,
		...(options.sessionId !== undefined
			? { sessionId: options.sessionId }
			: {}),
	});
	const grouped = groupPlan({
		items: plan.items,
		expanded,
		gapIndex: plan.gapItemIndex,
		latch: NO_GROUPS,
		...(options.sessionId !== undefined
			? { sessionId: options.sessionId }
			: {}),
	});
	return { plan, grouped };
};

/** R1-2: the list's `groupPlan` call carries `sessionId` and re-plans on it. */
const GROUP_PLAN_SESSION_WIRING =
	/groupPlan\(\{[\s\S]{0,1200}?\bsessionId,\s*\}\),\s*\[plan, expanded, sessionId\]/;

describe("certified peer cycles reach the list (R1-2)", () => {
	const cycle = (sessionId: string): TranscriptEntry[] => [
		user("u1"),
		peerRow("p1", {
			details: {
				sender: { conversation_name: "reviewer" },
				peer_cycle: {
					version: 1,
					session_id: sessionId,
					first_id: "p1",
					last_id: "s1",
					quiet_call_id: "q1",
					member_ids: ["p1", "s1"],
				},
			} as TranscriptEntry["details"],
		}),
		tool("s1", "send"),
	];
	const groupKeys = (entries: TranscriptEntry[], sessionId?: string) =>
		pipeline(entries, {
			live: true,
			...(sessionId !== undefined ? { sessionId } : {}),
		}).grouped.groups.map((group) => group.key);

	it("groups a single-receipt cycle stamped for THIS session", () => {
		expect(groupKeys(cycle("sess-1"), "sess-1")).toEqual(["qg:p1"]);
	});

	it("never groups it for another session, a subagent's composite id, or no id", () => {
		expect(groupKeys(cycle("sess-1"), "sess-2")).toEqual([]);
		expect(groupKeys(cycle("sess-1"), "sess-1:child-7")).toEqual([]);
		expect(groupKeys(cycle("sess-1"))).toEqual([]);
	});

	it("does not group through missing history, even with a certified cycle", () => {
		const options = { live: false, sessionId: "sess-1" };
		const disconnected = pipeline(cycle("sess-1"), {
			...options,
			gapIndex: 2,
		});
		expect(disconnected.grouped.groups).toHaveLength(0);
		expect(disconnected.plan.bars[0]?.hiddenIds).toEqual(["s1"]);

		const peers = ["p1", "p2", "p3", "p4"].map((id) => peerRow(id));
		const { grouped } = pipeline([tool("a"), tool("b"), ...peers], {
			...options,
			gapIndex: 4,
		});
		expect(grouped.latch.size).toBe(0);
		expect(grouped.groups.map((group) => group.hiddenIds)).toEqual([
			["p1", "p2"],
			["p3", "p4"],
		]);
	});

	it("is wired: the list hands groupPlan its sessionId and re-plans on it", () => {
		const source = readFileSync(
			new URL("./components/transcript-list.tsx", import.meta.url),
			"utf8",
		);
		expect(source).toMatch(GROUP_PLAN_SESSION_WIRING);
	});
});

describe("an opened quiet group shows its rows (R1-3 / U1-2)", () => {
	const entries = [
		user("u1"),
		peerRow("p1"),
		tool("r1", "read"),
		tool("r2", "read"),
		tool("r3", "read"),
		peerRow("p2"),
		row({
			id: "a1",
			kind: "assistant",
			text: "Reading the reply",
			final: false,
			text_complete: false,
		}),
	];
	const kinds = (expanded: ReadonlySet<string>) =>
		pipeline(entries, { live: true, expanded }).grouped.items.map(
			(item) => `${item.kind}:${item.id}`,
		);

	it("closed: one group bar (control — the group exists)", () => {
		expect(kinds(NONE)).toEqual([
			"entry:u1",
			"group:quiet-group-qg:p1",
			"entry:a1",
		]);
	});

	it("open: the member rows directly, with no nested bar over the same rows", () => {
		const open = kinds(new Set(["qg:p1"]));
		expect(
			open.filter((id) => id.startsWith("fold:") || id.startsWith("bar:")),
		).toEqual([]);
		expect(open).toEqual([
			"entry:u1",
			"group:quiet-group-qg:p1",
			"entry:p1",
			"entry:r1",
			"entry:r2",
			"entry:r3",
			"entry:p2",
			"entry:a1",
		]);
	});

	it("still condenses the same three reads into a single-tier bar when no quiet group owns them", () => {
		const bare = [
			user("u1"),
			tool("r1", "read"),
			tool("r2", "read"),
			tool("r3", "read"),
		];
		expect(
			pipeline(bare, { live: true }).grouped.items.some(
				(item) => item.kind === "bar",
			),
		).toBe(true);
	});
});

describe("the fold latch across a `!live` frame (R1-4)", () => {
	it("keeps the ids it painted, pruning only rows the frame no longer holds", () => {
		const items = entryItems([user("u1"), tool("t1"), tool("t2"), tool("t3")]);
		const live = foldPlan({ items, expanded: NONE, live: true });
		expect(live.latchedFoldIds.size).toBe(3);
		const dip = foldPlan({
			items,
			expanded: NONE,
			live: false,
			latchedFoldIds: live.latchedFoldIds,
		});
		expect([...dip.latchedFoldIds].sort()).toEqual(
			[...live.latchedFoldIds].sort(),
		);
		const slid = foldPlan({
			items: entryItems([user("u1"), tool("t2"), tool("t3")]),
			expanded: NONE,
			live: false,
			latchedFoldIds: dip.latchedFoldIds,
		});
		expect([...slid.latchedFoldIds].sort()).toEqual([
			"call:call-t2",
			"call:call-t3",
		]);
	});

	it("keeps single-tier bars folded across a `!live` dip and merges subsequent tools seamlessly", () => {
		const mid = [user("u1"), tool("t1")];
		const live1 = condensePlan({
			entries: mid,
			expanded: NONE,
			latch: NO_LATCH,
			live: true,
		});
		const dip = condensePlan({
			entries: mid,
			expanded: NONE,
			latch: live1.latch,
			live: false,
		});
		const resumed = condensePlan({
			entries: [...mid, tool("t2", "bash", { tool_state: "running" })],
			expanded: NONE,
			latch: dip.latch,
			live: true,
		});
		const bars = resumed.items.filter((item) => item.kind === "bar");
		expect(bars).toHaveLength(1);
		expect(bars[0]).toMatchObject({
			turnKey: "u1",
			segmentActive: true,
			turnActive: true,
		});
		expect(bars[0]?.facts.steps).toBe(2);
	});
});

describe("a condensed newest turn keeps chronological bars across a continuation (U1-1)", () => {
	const hub = (id: string) =>
		row({
			id,
			kind: "subagent_message",
			text: "auditor: done",
			details: { direction: "to_parent", body: "done" },
		});
	const first = [user("u1"), tool("t1"), answer("a1")];
	const continued = [
		...first,
		hub("h1"),
		tool("t2", "read"),
		tool("t3", "bash", { elapsed_s: 2 }),
		answer("a2"),
	];
	const bars = (items: TranscriptItem[]) =>
		items.filter((item) => item.kind === "bar");

	it("keeps the first bar frozen above a1 and condenses the continuation cleanly after a1, matching reload", () => {
		const f1 = condensePlan({
			entries: first,
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		expect(f1.latch.get("u1")?.facts.steps).toBe(1);
		// Continuation runs after a1: first bar stays frozen, continuation condenses chronologically below a1.
		const f2 = condensePlan({
			entries: [
				...first,
				hub("h1"),
				tool("t2", "read"),
				tool("t3", "bash", { tool_state: "running", elapsed_s: 2 }),
			],
			expanded: NONE,
			latch: f1.latch,
			live: true,
		});
		expect(bars(f2.items)).toHaveLength(2);
		expect(bars(f2.items)[0]).toMatchObject({
			turnKey: "u1",
			segmentActive: false,
			turnActive: false,
		});
		expect(bars(f2.items)[1]).toMatchObject({
			segmentActive: true,
			turnActive: true,
		});
		// Idle after a2 settles: exact reload parity.
		const f3 = condensePlan({
			entries: continued,
			expanded: NONE,
			latch: f2.latch,
			live: false,
		});
		const reload = condensePlan({
			entries: continued,
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		expect(bars(f3.items)).toHaveLength(2);
		expect(f3.items.map((item) => item.id)).toEqual(
			reload.items.map((item) => item.id),
		);
		expect(f3.turns[0]?.hiddenIds).toEqual(reload.turns[0]?.hiddenIds);
		// …and stays identical once a newer turn opens.
		const next = [...continued, user("u2")];
		const f4 = condensePlan({
			entries: next,
			expanded: NONE,
			latch: f3.latch,
			live: true,
		});
		expect(f4.latch.get("u1")?.facts.steps).toBe(1);
		expect(f4.bars.map((b) => b.facts.steps)).toEqual([1, 2]);
	});

	it("a one-frame `!live` dip after a1 still matches reload once a2 settles", () => {
		const mid = [user("u1"), tool("t1"), answer("a1")];
		const dip = condensePlan({
			entries: mid,
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		const resumed = [...mid, tool("t2"), tool("t3")];
		const live = condensePlan({
			entries: resumed,
			expanded: NONE,
			latch: dip.latch,
			live: true,
		});
		expect(bars(live.items)).toHaveLength(2);
		const settled = [...resumed, answer("a2")];
		const idle = condensePlan({
			entries: settled,
			expanded: NONE,
			latch: live.latch,
			live: false,
		});
		const reload = condensePlan({
			entries: settled,
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		expect(idle.items.map((item) => item.id)).toEqual(
			reload.items.map((item) => item.id),
		);
		expect(idle.bars.map((b) => b.facts)).toEqual(
			reload.bars.map((b) => b.facts),
		);
	});

	it("never moves the latch on an EARLIER closing (a transport-cap regression)", () => {
		const f1 = condensePlan({
			entries: continued,
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		const capped = continued.map((entry) =>
			entry.id === "a2" ? { ...entry, text_complete: false } : entry,
		);
		const f2 = condensePlan({
			entries: capped,
			expanded: NONE,
			latch: f1.latch,
			live: false,
		});
		expect(f2.latch.get("u1")).toBe(f1.latch.get("u1"));
	});
});

describe("the turn bar's painted words (past-tense collapsed header)", () => {
	it("paints past-tense worked duration or steps without outcome words or failure tallies", () => {
		expect(barPhrases({ steps: 4, durationS: 4, failed: 1 })).toEqual([
			"Worked for 4s",
		]);
		expect(barPhrases({ steps: 2, durationS: 0, steered: true })).toEqual([
			"Steered · Worked · 2 steps",
		]);
		expect(barPhrases({ steps: 0, durationS: 0 })).toEqual(["Turn condensed"]);
	});

	it("names the turn headline and past-tense summary without failure tallies for screen readers", () => {
		expect(
			barAccessibleName({ steps: 4, durationS: 4, failed: 1 }, "Fix it"),
		).toBe("Fix it: Worked for 4s");
	});
});

describe("standalone calm ask tool condensing (MAJOR-1)", () => {
	it("emits a lone calm ask tool flat at depth 0 while folding multi-tool stretches and failed asks into TurnBar", () => {
		const askRow = row({
			id: "ask-1",
			kind: "tool",
			tool_name: "ask",
			tool_call_id: "call-ask-1",
			tool_state: "done",
			summary: "ask",
			details: {
				args: {
					questions: "[{'id': 'q1', 'question': 'Deploy to prod?'}]",
					timeout: "45m",
				},
				output: "Queued ask a-745e",
			},
		});
		const entries = [user("u1"), askRow, answer("a1")];
		const plan = condensePlan({
			entries,
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		// Lone calm ask emits flat outside any TurnBar so TranscriptRow draws CalmReceiptDisclosure.
		expect(plan.bars).toHaveLength(0);
		expect(plan.items.map((item) => item.id)).toEqual(["u1", "ask-1", "a1"]);
		const depthMap = groupContainment(plan.items, plan.turns, [], plan.bars);
		expect(depthMap.get("ask-1") ?? 0).toBe(0);

		// Live stream with a leading blank assistant row before a lone calm ask plans identically.
		const livePlan = condensePlan({
			entries: [
				user("u1"),
				row({ id: "blank-1", kind: "assistant", text: "" }),
				askRow,
				answer("a1"),
			],
			expanded: NONE,
			latch: NO_LATCH,
			live: true,
		});
		expect(livePlan.bars).toHaveLength(0);
		const liveDepth = groupContainment(
			livePlan.items,
			livePlan.turns,
			[],
			livePlan.bars,
		);
		expect(liveDepth.get("ask-1") ?? 0).toBe(0);

		// Multi-tool stretch [read, ask] still folds into a TurnBar (depth 1 when expanded).
		const readRow = row({
			id: "read-1",
			kind: "tool",
			tool_name: "read",
			tool_call_id: "call-read-1",
			tool_state: "done",
			summary: "src/app.ts",
		});
		const multiEntries = [user("u2"), readRow, askRow, answer("a2")];
		const multiClosed = condensePlan({
			entries: multiEntries,
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		expect(multiClosed.bars).toHaveLength(1);
		expect(multiClosed.items.map((item) => item.kind)).toEqual([
			"entry",
			"bar",
			"entry",
		]);
		const firstBar = multiClosed.bars[0];
		expect(firstBar).toBeDefined();
		const expandedSet = new Set(firstBar ? [firstBar.key] : []);
		const multiExpanded = condensePlan({
			entries: multiEntries,
			expanded: expandedSet,
			latch: NO_LATCH,
			live: false,
		});
		const expandedDepth = groupContainment(
			multiExpanded.items,
			multiExpanded.turns,
			[],
			multiExpanded.bars,
		);
		expect(expandedDepth.get("ask-1")).toBe(1);

		// Failed standalone ask tool still folds into a TurnBar.
		const failedAsk = {
			...askRow,
			id: "ask-fail",
			tool_state: "failed" as const,
			error: "queue closed",
		};
		const failedPlan = condensePlan({
			entries: [user("u3"), failedAsk, answer("a3")],
			expanded: NONE,
			latch: NO_LATCH,
			live: false,
		});
		expect(failedPlan.bars).toHaveLength(1);
	});
});
