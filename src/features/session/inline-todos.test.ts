import { expect, it } from "vitest";
import type { TodoItem, TranscriptEntry } from "@/contracts";
import { projectTurnTodos, todoPreview } from "./inline-todos";

const entry = (
	id: string,
	args?: Record<string, unknown> | string,
): TranscriptEntry => ({
	id,
	kind: args ? "tool" : "user",
	text: "",
	tool_call_id: "",
	tool_name: args ? "todo" : "",
	tool_state: "done",
	error: "",
	details: { args },
	summary: "",
	intent: "",
	images: [],
	diff_added: 0,
	diff_removed: 0,
	elapsed_s: 0,
	final: true,
	text_complete: true,
});
const item = (
	text: string,
	status: TodoItem["status"] = "pending",
	active = false,
): TodoItem => ({ text, status, reason: "", ...(active ? { active } : {}) });
const wire = [{ name: "Todos", items: [item("Wire", "pending", true)] }];

it("replays nested relay arguments, freezes each turn and follows the last work segment", () => {
	const rows = [
		entry("a"),
		entry("init", {
			op: "init",
			phases: '[{"phase":"Build","items":["A","B"]}]',
		}),
		entry("start", JSON.stringify({ op: "start", items: '["A","B"]' })),
		{ ...entry("audit", {}), tool_name: "read" },
		entry("b"),
		entry("done", { op: "done", items: ["A"] }),
		entry("block", { op: "block", items: ["B"], reason: "Pending review" }),
		entry("extra", { op: "add", phase: "Ship", items: '["C"]' }),
		entry("drop", { op: "drop", phase: "Ship" }),
		entry("c"),
		entry("lazy", { op: "init" }),
	];
	const { owner, plans } = projectTurnTodos(rows, wire);
	expect(owner).toBe("c");
	expect(plans).toEqual([
		{
			owner: "a",
			anchor: "audit",
			phases: [
				{
					name: "Build",
					items: [item("A", "pending", true), item("B", "pending", true)],
				},
			],
		},
		{
			owner: "b",
			anchor: "drop",
			phases: [
				{
					name: "Build",
					items: [
						{ ...item("A", "done"), resolvedAt: 5 },
						{ ...item("B", "blocked"), reason: "Pending review" },
					],
				},
				{ name: "Ship", items: [{ ...item("C", "dropped"), resolvedAt: 8 }] },
			],
		},
		{ owner: "c", anchor: "lazy", phases: wire },
	]);
});

it("never adopts an unrelated snapshot across a new prompt, missing history or failed operations", () => {
	const init = entry("init", { op: "init", items: ["A"] });
	const earlier = [entry("a"), init, entry("b")];
	for (const tail of [
		entry("view", { op: "view" }),
		entry("invalid", "{not json"),
		{ ...init, tool_state: "failed" },
		{ ...init, details: { ...init.details, user_run: true } },
	] as TranscriptEntry[]) {
		const { owner, plans } = projectTurnTodos([...earlier, tail], wire);
		expect(owner).toBe("b");
		expect(plans).toEqual([
			{
				owner: "a",
				anchor: "init",
				phases: [{ name: "Todos", items: [item("A")] }],
			},
		]);
	}
	expect(projectTurnTodos([entry("a"), init], wire, 1).plans).toEqual([]);
	expect(
		projectTurnTodos([...earlier, { ...init, invocation_start: true }], wire)
			.owner,
	).toBeNull();
	expect(
		projectTurnTodos(
			[
				entry("a"),
				init,
				entry("bad", { op: "done", phase: "Todos", items: '["truncated' }),
			],
			[],
		).plans,
	).toEqual([]);
});

it("does not lend the next prompt's snapshot to an earlier lazy receipt", () => {
	const earlier = [entry("a"), entry("lazy", { op: "init" }), entry("b")];
	const init = entry("init-b", { op: "init", items: ["Wire"] });
	expect(projectTurnTodos(earlier, wire).plans).toEqual([]);
	expect(
		projectTurnTodos([...earlier, { ...init, tool_state: "running" }], wire)
			.plans,
	).toEqual([]);
	expect(projectTurnTodos([...earlier, init], wire).plans).toEqual([
		{ owner: "b", anchor: "init-b", phases: wire },
	]);
	// Even an identical list of titles doesn't authorize overwriting A's state.
	const known = [entry("a"), entry("init-a", { op: "init", items: ["Wire"] })];
	expect(
		projectTurnTodos([...known, entry("b")], wire).plans[0]?.phases,
	).toEqual([{ name: "Todos", items: [item("Wire")] }]);
});

it("replays a first add only from a known history start, never across a hole", () => {
	const rows = [
		entry("a"),
		entry("add", { op: "add", items: ["A", "A"] }),
		entry("b"),
	];
	expect(projectTurnTodos(rows, [], -1, true).plans).toEqual([
		{
			owner: "a",
			anchor: "add",
			phases: [{ name: "Todos", items: [item("A")] }],
		},
	]);
	expect(projectTurnTodos(rows, [], -1, false).plans).toEqual([]);
	expect(projectTurnTodos(rows, []).plans).toEqual([]);
	expect(projectTurnTodos(rows, [], 0, true).plans).toEqual([]);
	for (const unknown of [
		entry("lazy", { op: "init" }),
		entry("stripped", "{bad"),
	]) {
		expect(
			projectTurnTodos([entry("old"), unknown, ...rows], [], -1, true).plans,
		).toEqual([]);
	}
});

it("keeps empty phases and exact whitespace through add, focus and resolution", () => {
	const rows = [
		entry("a"),
		entry("init", {
			op: "init",
			phases: [
				{ phase: "Build", items: [" X", "X"] },
				{ phase: " Build", items: [] },
			],
		}),
		entry("add", { op: "add", phase: " Build", items: ["A  B", "A B"] }),
		entry("start", { op: "start", phase: " Build", items: ["A  B"] }),
		entry("done", { op: "done", items: ["X", "A B"] }),
		entry("b"),
	];
	const phases = projectTurnTodos(rows, wire).plans[0]?.phases;
	expect(
		phases?.map((p) => [
			p.name,
			p.items.map((t) => [t.text, t.status, !!t.active]),
		]),
	).toEqual([
		[
			"Build",
			[
				[" X", "pending", false],
				["X", "done", false],
			],
		],
		[
			" Build",
			[
				["A  B", "pending", true],
				["A B", "done", false],
			],
		],
	]);
});

it("blocks the first eligible duplicate unless a private binding would be required", () => {
	const blocked = (reason: string) =>
		projectTurnTodos(
			[
				entry("a"),
				entry("init", { op: "init", items: ["X", "X"] }),
				entry("block", { op: "block", items: ["X"], reason }),
				entry("b"),
			],
			wire,
		).plans;
	expect(blocked("review")[0]?.phases[0]?.items).toEqual([
		{ ...item("X", "blocked"), reason: "review" },
		item("X"),
	]);
	for (const key of ["wake", "ask", "monitor"])
		expect(blocked(` [${key}:first-1] review`)).toEqual([]);
});

it.each([6, 7, 20])(
	"bounds a preview with %i active items, keeping all wheel markers",
	(count) => {
		const active = Array.from({ length: count }, (_, i) =>
			item(`Work ${i}`, "pending", true),
		);
		const blocker = item("Gate", "blocked");
		for (const extras of [[], [blocker]]) {
			const preview = todoPreview(
				[{ name: "Todos", items: [...active, ...extras] }],
				true,
			);
			expect([...preview.focus]).toEqual(active);
			expect([...preview.keep]).toEqual([
				...active.slice(0, 6 - extras.length),
				...extras,
			]);
			expect(preview.hidden).toBe(count + extras.length - 6);
		}
	},
);

it("uses resolution order, not plan order, for two recent completions with or without matching wire", () => {
	const titles = [..."ABCDEFGH"];
	const rows = [
		entry("a"),
		entry("init", { op: "init", items: titles }),
		...Array.from("HGAH", (title, i) =>
			entry(`done-${i}`, { op: "done", items: [title] }),
		),
	];
	const snapshot = [
		{
			name: "Todos",
			items: titles.map((title) =>
				item(title, "AGH".includes(title) ? "done" : "pending"),
			),
		},
	];
	const preview = (phases: typeof snapshot) =>
		[...todoPreview(phases, true).keep].map((t) => t.text);
	for (const latest of [[], snapshot]) {
		const { plans } = projectTurnTodos(rows, latest);
		expect(preview(plans[0]?.phases ?? [])).toEqual([
			"B",
			"A",
			"G",
			"C",
			"D",
			"E",
		]);
	}
	// A wire update arrived before the last receipt. Don't mix real timestamps
	// with guessed ones, and never write replay chronology onto the store.
	const partial = projectTurnTodos(rows.slice(0, 4), snapshot);
	expect(preview(partial.plans[0]?.phases ?? [])).toEqual([
		"B",
		"H",
		"G",
		"C",
		"D",
		"E",
	]);
	expect(preview(snapshot)).toEqual(["B", "H", "G", "C", "D", "E"]);
});

it("keeps selected work, bounds blocker queues, and prioritizes recent closed and upcoming rows", () => {
	const active = [item("A", "pending", true), item("B", "pending", true)];
	const blocks = Array.from({ length: 14 }, (_, i) =>
		item(`Block ${i}`, "blocked"),
	);
	const busy = todoPreview(
		[{ name: "P", items: [...blocks, ...active] }],
		true,
	);
	expect([...busy.focus]).toEqual(active);
	expect([...busy.keep]).toEqual([...active, ...blocks.slice(0, 4)]);
	expect(busy.hidden).toBe(10);
	const legacy = [
		{
			name: "P",
			items: [
				item("old", "done"),
				item("drop", "dropped"),
				item("done", "done"),
				..."12345".split("").map((n) => item(n)),
			],
		},
	];
	const preview = todoPreview(legacy, true);
	expect([...preview.focus].map((t) => t.text)).toEqual(["1"]);
	expect([...preview.keep].map((t) => t.text)).toEqual([
		"1",
		"done",
		"drop",
		"2",
		"3",
		"4",
	]);
	expect(preview.closed).toBe(3);
	expect(todoPreview(legacy, false).focus.size).toBe(0);
});
