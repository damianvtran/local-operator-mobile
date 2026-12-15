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
						item("A", "done"),
						{ ...item("B", "blocked"), reason: "Pending review" },
					],
				},
				{ name: "Ship", items: [item("C", "dropped")] },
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
