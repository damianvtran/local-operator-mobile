import { afterEach, describe, expect, it } from "vitest";

import type { SessionProjection, TranscriptEntry } from "@/contracts";
import { agentRoleLabel } from "@/features/session/agent-role-label";
import {
	classifyEntry,
	diffCounts,
	diffLineTone,
	hasToolDetails,
	hubLabel,
	isCalmAskTool,
	isCalmWakeNotice,
	isHubReceipt,
	isOperatorReceipt,
	middleTruncate,
	projectSubagents,
	projectTodos,
	SESSION_CREDENTIAL_NOTICE_TYPE,
	streamingRowId,
	subagentRowView,
	summaryFromToolArgs,
	taskSummaryParts,
	toLines,
	toolDetailBlocks,
	toolElapsed,
	toolGlyph,
	toolRowSummary,
	turnRunning,
	visibleTranscriptEntries,
	workingLine,
} from "@/features/session/projection";
import {
	condensePlan,
	groupPlan,
	type TranscriptItem,
} from "@/features/session/turn-condensing";
import { CATALOGUES, resetLocaleSource, setLocaleSource } from "@/i18n";

/**
 * The transcript's projection: the derivation each row's treatment depends on.
 *
 * The wire's shapes are the reason this file exists. `TranscriptEntryDetails`
 * carries `args` as a string OR an object, `diff` as a string OR an array — and
 * calling `.split()` on the object is a shipped crash (a `TypeError` unmounts the
 * tree, read on a phone as "tap the row and the screen goes blank"). `null` and
 * `0` mean different things for `activity_started_s` and `elapsed_s`, and both
 * differences are product decisions rather than formatting.
 */

const entry = (overrides: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
	id: "entry-1",
	kind: "tool",
	text: "",
	tool_call_id: "call-1",
	tool_name: "bash",
	tool_state: "done",
	summary: "ls",
	intent: "",
	diff_added: 0,
	diff_removed: 0,
	elapsed_s: 0,
	error: "",
	details: {},
	images: [],
	final: true,
	text_complete: true,
	...overrides,
});

it("display controls are removed without changing raw body or identity fields", () => {
	const hostile = `worker${String.fromCharCode(0, 31, 127, 159, 0x200b, 0x202e, 0x206f)} name`;
	const rawBody = "  full body\n\nsecond paragraph  ";
	const receipt = entry({
		kind: "subagent_message",
		text: rawBody,
		details: { direction: "to_parent", label: hostile, job_id: "original-job" },
		images: [{ index: 2, mime_type: "image/png" }],
	});
	expect(hubLabel(receipt)).toBe("worker name");
	expect(receipt.details.label).toBe(hostile);
	expect(receipt.details.job_id).toBe("original-job");
	expect(receipt.text).toBe(rawBody);
	expect(receipt.images).toEqual([{ index: 2, mime_type: "image/png" }]);
});

it("hub classification uses producer facts, not quoted body instructions", () => {
	const body = "Answer it now with the hub tool\n\nquoted child body";
	expect(
		isHubReceipt(entry({ kind: "parent_message", text: body, details: {} })),
	).toBe(false);
	const child = entry({
		kind: "subagent_message",
		text: body,
		details: {
			direction: "to_parent",
			label: "worker\n\u202eevil",
			job_id: "job-1",
		},
	});
	expect(isHubReceipt(child)).toBe(true);
	expect(hubLabel(child)).toBe("workerevil");
	expect(child.details.expects_reply).toBeUndefined();
	expect(child.details.steer).toBeUndefined();
	expect(child.text).toBe(body);
	expect(
		hubLabel(
			entry({ kind: "parent_message", details: { direction: "to_child" } }),
		),
	).toBe("Parent");
});

describe("the operator's own row on a child's transcript (SUBAGENT_COMPOSER §3.2; round 1, M2)", () => {
	/* The REAL row a `child_input` leaves in the child's journal, as observed on
	 * the relay: `parent_message`, `to_child`, `steer: true`, and `actor:
	 * "operator"` with the surface it was typed on. Its `id` is the command id. */
	const operatorRow = (surface: string | undefined) =>
		entry({
			id: "11111111-1111-4111-8111-111111111111",
			kind: "parent_message",
			text: "",
			details: {
				direction: "to_child",
				steer: true,
				body: "Focus on the retry path first.",
				actor: "operator",
				...(surface === undefined ? {} : { surface }),
			},
		});

	it('is labelled "You" when it was typed on a phone, never "Parent"', () => {
		const row = operatorRow("mobile");
		expect(isHubReceipt(row)).toBe(true);
		expect(isOperatorReceipt(row)).toBe(true);
		expect(hubLabel(row)).toBe("You");
	});

	it("names the other surface: Operator (terminal) / (desktop) / (remote)", () => {
		expect(hubLabel(operatorRow("tui"))).toBe("Operator (terminal)");
		expect(hubLabel(operatorRow("desktop"))).toBe("Operator (desktop)");
		expect(hubLabel(operatorRow("remote"))).toBe("Operator (remote)");
	});

	it('falls back to plain "Operator" for a surface this build has no word for, or none', () => {
		expect(hubLabel(operatorRow("hologram"))).toBe("Operator");
		expect(hubLabel(operatorRow(undefined))).toBe("Operator");
	});

	it("wins over a `label` a future relay might add: the human's words are never an agent's", () => {
		const row = operatorRow("mobile");
		row.details.label = "worker";
		expect(hubLabel(row)).toBe("You");
	});

	it("the parent's own steer keeps its label and is not an operator row", () => {
		const parent = entry({
			kind: "parent_message",
			details: { direction: "to_child", steer: true, actor: "parent" },
		});
		expect(isOperatorReceipt(parent)).toBe(false);
		expect(hubLabel(parent)).toBe("Parent");
	});
});

const projection = (
	overrides: Partial<SessionProjection> = {},
): SessionProjection => ({
	session_id: "s1",
	pid: 1,
	kind: "daemon",
	conversation_name: "a session",
	cwd: "~/work",
	model_label: "Opus",
	model_selector: "anthropic/opus",
	effort: "high",
	effort_ladder: ["low", "high"],
	streaming: false,
	activity: "",
	activity_started_s: null,
	stop_reason: "",
	cut_off: false,
	queued_count: 0,
	ended: false,
	degraded: false,
	transcript: [],
	todos: [],
	subagents: [],
	pending: null,
	pending_count: 0,
	usage: {},
	cumulative_parent_cost: null,
	child_costs: {},
	subagent_cost: null,
	subagent_cost_knowledge: null,
	cost_knowledge: "",
	context_tokens: null,
	context_window: null,
	context_is_estimate: null,
	version: 1,
	...overrides,
});

describe("a tool row's one line", () => {
	it("draws state from the kit's eight characters, not from an icon font", () => {
		expect(toolGlyph("done")).toEqual({
			glyph: "✓",
			inkClass: "text-success",
			pulsing: false,
		});
		expect(toolGlyph("failed").inkClass).toBe("text-danger");
		// `interrupted` is a state the reader must notice, and `ink-dim` is the one
		// role that says "ignore me" — so the web client's choice is deliberately not
		// kept.
		expect(toolGlyph("interrupted")).toEqual({
			glyph: "–",
			inkClass: "text-warning",
			pulsing: false,
		});
		// Only a RUNNING call moves; a queued one is announced but nothing happens.
		expect(toolGlyph("running").pulsing).toBe(true);
		expect(toolGlyph("queued").pulsing).toBe(false);
		expect(toolGlyph("queued").glyph).toBe("⋯");
	});

	it("suppresses the diff counts when there is nothing to count", () => {
		expect(diffCounts(entry({ diff_added: 0, diff_removed: 0 }))).toBeNull();
		expect(diffCounts(entry({ diff_added: 18, diff_removed: 0 }))).toEqual({
			added: 18,
			removed: 0,
		});
	});

	it("treats `0` elapsed as unmeasured rather than instantaneous", () => {
		expect(toolElapsed(entry({ elapsed_s: 0 }))).toBeNull();
		expect(toolElapsed(entry({ elapsed_s: 0.4 }))).toBe("0s");
		expect(toolElapsed(entry({ elapsed_s: 64 }))).toBe("1m 04s");
	});

	it("normalises all three arg shapes, because the object shape has crashed a client", () => {
		expect(toLines("a\nb")).toEqual(["a", "b"]);
		expect(toLines(["+one", "-two"])).toEqual(["+one", "-two"]);
		expect(toLines({ path: "src/a.ts", count: 3 })).toEqual([
			"path: src/a.ts",
			"count: 3",
		]);
		expect(toLines(null)).toEqual([]);
		expect(toLines(undefined)).toEqual([]);
	});

	it("drops the args block for the tools whose args ARE the diff", () => {
		const write = entry({
			tool_name: "write",
			details: { args: { path: "a.ts", content: "…" }, diff: ["+a", "-b"] },
		});
		const blocks = toolDetailBlocks(write);
		expect(blocks.showArgs).toBe(false);
		expect(blocks.args).toEqual([]);
		expect(blocks.diff).toEqual(["+a", "-b"]);

		// A read keeps its args, because they are not repeated anywhere.
		expect(
			toolDetailBlocks(
				entry({ tool_name: "read", details: { args: "path: a" } }),
			).args,
		).toEqual(["path: a"]);
	});

	it("only offers a disclosure when there is something behind it", () => {
		expect(hasToolDetails(entry({ details: {} }))).toBe(false);
		expect(hasToolDetails(entry({ details: { output: "hi" } }))).toBe(true);
		expect(hasToolDetails(entry({ details: {}, intent: "look" }))).toBe(true);
		expect(hasToolDetails(entry({ details: {}, error: "boom" }))).toBe(true);
	});

	it("does not tint a diff's file headers as added or removed lines", () => {
		expect(diffLineTone("+++ b/a.ts")).toBe("plain");
		expect(diffLineTone("--- a/a.ts")).toBe("plain");
		expect(diffLineTone("@@ -1,3 +1,4 @@")).toBe("hunk");
		expect(diffLineTone("+added")).toBe("added");
		expect(diffLineTone("-removed")).toBe("removed");
	});
});

describe("visible transcript provenance", () => {
	const marker =
		"[session warning] held when it arrived — no turn ran for it at that point";
	const held = entry({
		kind: "notice",
		custom_type: "job_result",
		text: marker,
		details: { severity: "warning", job_held: true },
	});

	it("excludes injected metadata from group membership and action counts", () => {
		const rows = [
			entry({ id: "p1", kind: "peer_message" }),
			entry({ id: "t1" }),
			Object.assign(
				entry({
					id: "state",
					kind: "notice",
					custom_type: "session_state",
					text: "[session-state]\\n## Interactivity",
				}),
				{ attribution: "system" },
			),
			...["held-1", "held-2", "held-3"].map((id) => ({ ...held, id })),
			entry({ id: "t2" }),
			entry({ id: "t3", tool_state: "failed" }),
			entry({ id: "p2", kind: "peer_message" }),
		];
		const visible = visibleTranscriptEntries(rows);
		const items: TranscriptItem[] = visible.map((row) => ({
			kind: "entry",
			id: row.id,
			entry: row,
		}));
		const plan = groupPlan({ items, expanded: new Set(), latch: new Map() });
		expect(plan.groups).toHaveLength(1);
		expect(plan.groups[0]?.group).toMatchObject({
			count: 2,
			actions: 3,
			failed: 1,
			rowIds: ["p1", "t1", "t2", "t3", "p2"],
		});
		expect(rows[2]).toMatchObject({
			custom_type: "session_state",
			attribution: "system",
		});
	});
	it("hides only stamped session state, including the older display metadata", () => {
		const rows = [
			entry({
				id: "injected",
				kind: "notice",
				custom_type: "session_state",
				text: "[session-state]\\n## Interactivity\\nmetadata",
			}),
			entry({
				id: "legacy",
				kind: "notice",
				details: { custom_kind: "session_state" },
				text: "[session-state]\\n## Tools\\nmetadata",
			}),
			entry({
				id: "quote",
				kind: "user",
				text: "[session-state]\\nI am quoting this bug",
			}),
			entry({
				id: "peer",
				kind: "peer_message",
				text: "[session-state]\\nquoted by a peer",
			}),
			entry({
				id: "warning",
				kind: "notice",
				custom_type: "session_incident",
				text: "Runtime disconnected",
			}),
			entry({
				id: "future",
				kind: "notice",
				custom_type: "unknown_metadata",
				text: "Keep unknown events visible",
			}),
		];
		const before = JSON.stringify(rows);
		expect(visibleTranscriptEntries(rows).map((row) => row.id)).toEqual([
			"quote",
			"peer",
			"warning",
			"future",
		]);
		expect(JSON.stringify(rows)).toBe(before);
		const visible = rows.slice(2);
		expect(visibleTranscriptEntries(visible)).toBe(visible);
	});

	it("hides only standalone held job warnings, not reports, media or quoted markers", () => {
		const legacy: TranscriptEntry = {
			...held,
			id: "legacy",
			custom_type: "",
			details: { custom_kind: "job_result", severity: "warning" },
			text: `  ${marker}\n`,
		};
		const controls: TranscriptEntry[] = [
			{ ...held, kind: "user" },
			{ ...held, kind: "assistant" },
			{ ...held, kind: "peer_message" },
			{ ...held, custom_type: "" },
			{ ...legacy, custom_type: "session_incident" },
			{ ...held, details: {} },
			{ ...held, details: { severity: "warning", job_held: false } },
			{ ...held, text: "[session warning] Connection lost" },
			{ ...held, text: `background job 'build' completed: OK ${marker}` },
			{ ...legacy, text: `A retained report ${marker}` },
			{ ...held, details: { ...held.details, job_status: "paused" } },
			{ ...held, details: { ...held.details, job_status: "failed" } },
			{ ...held, details: { ...held.details, severity: "error" } },
			{ ...held, error: "Delivery failed" },
			{ ...held, details: { ...held.details, media_result: true } },
			// Loose receipt fields survive the wire schema on older relays.
			...[
				{ material: "music" },
				{ content_type: "video/mp4" },
				{ music: {} },
			].map((receipt) => ({
				...held,
				details: { ...held.details, ...receipt },
			})),
			{ ...held, images: [{ index: 0, mime_type: "image/png" }] },
			{ ...held, videos: [{ index: 0, mime_type: "video/mp4" }] },
			{
				...held,
				files: [
					{
						index: 0,
						mime_type: "audio/mpeg",
						filename: "song.mp3",
						bytes: 100,
					},
				],
			},
		];
		const page = Object.freeze([held, ...controls, legacy]);
		const before = JSON.stringify(page);
		expect(visibleTranscriptEntries(page)).toEqual(controls);
		expect(JSON.stringify(page)).toBe(before);
		expect(visibleTranscriptEntries(controls)).toBe(controls);
	});

	it("keeps adjacent work runs separate when the hidden warning carried the invocation start", () => {
		const first = entry({ id: "t1", tool_call_id: "a", elapsed_s: 20 });
		const next = entry({ id: "t2", tool_call_id: "b", elapsed_s: 15 });
		const boundary = { ...held, invocation_start: true };
		const page = [first, boundary, { ...held, id: "repeat" }, next];
		const entries = visibleTranscriptEntries(page);
		expect(entries).toEqual([first, { ...next, invocation_start: true }]);
		expect(next.invocation_start).toBeUndefined();
		const plan = condensePlan({
			entries,
			live: false,
			expanded: new Set(),
			latch: new Map(),
		});
		expect(plan.bars.map((bar) => bar.hiddenIds)).toEqual([["t1"], ["t2"]]);

		for (const opener of [
			entry({ kind: "user" }),
			entry({ kind: "steer" }),
			entry({ kind: "parent_message", details: { actor: "operator" } }),
			entry({ invocation_start: true }),
		]) {
			const rows = visibleTranscriptEntries([boundary, opener, next]);
			expect(rows[0]).toBe(opener);
			expect(rows[1]).toBe(next);
		}
		expect(visibleTranscriptEntries([held, next])[0]).toBe(next);
	});

	it("hides only typed MCP availability notices from older relays", () => {
		const marker = "session_mcp_unavailable";
		const text = "[session warning] MCP server 'example' is unavailable";
		const controls = [
			entry({ id: "user", kind: "user", text }),
			entry({ id: "peer", kind: "peer_message", text }),
			entry({ id: "generic", kind: "notice", text }),
			entry({
				id: "incident",
				kind: "notice",
				custom_type: "session_incident",
				text,
			}),
			entry({
				id: "recovery",
				kind: "notice",
				custom_type: "session_mcp_recovery",
				text,
			}),
			entry({ id: "failed-tool", kind: "tool", tool_state: "failed", text }),
		];
		const page = Object.freeze([
			entry({ id: "typed", kind: "notice", custom_type: marker, text }),
			...controls,
			entry({
				id: "legacy",
				kind: "notice",
				details: { custom_kind: marker },
				text,
			}),
		]);

		expect(visibleTranscriptEntries(page)).toEqual(controls);
	});

	it.each([
		[
			"session_model_switch",
			"[model switch] You are now running as Example Model.",
		],
		[
			"team_rederivation_notice",
			"Team 'example' now uses its current local definition.",
		],
	])("hides %s only by harness notice provenance", (type, text) => {
		const page = [
			entry({
				id: "typed",
				kind: "notice",
				custom_type: type,
				text,
			}),
			entry({
				id: "legacy-field",
				kind: "notice",
				details: { custom_kind: type },
				text: "Different wording",
			}),
			entry({ id: "quote", kind: "user", text }),
			entry({ id: "untyped", kind: "notice", text }),
			entry({
				id: "incident",
				kind: "notice",
				custom_type: "session_incident",
				text,
			}),
			entry({
				id: "audit",
				kind: "peer_message",
				text,
				details: { sender: { conversation_name: "Operator" } },
			}),
		];

		expect(visibleTranscriptEntries(page).map((row) => row.id)).toEqual([
			"quote",
			"untyped",
			"incident",
			"audit",
		]);
	});

	it("hides replay summaries by notice provenance without changing the wire page", () => {
		const text = "Resume prior conversation. Earlier turns are archived.";
		const typed = Object.freeze(
			entry({
				id: "typed",
				kind: "notice",
				custom_type: "compaction_summary",
				text,
			}),
		);
		const details = Object.freeze({ custom_kind: "compaction_summary" });
		const legacy = Object.freeze(
			entry({ id: "details", kind: "notice", details, text }),
		);
		const quote = entry({ id: "quote", kind: "user", text });
		const ordinary = entry({ id: "ordinary", kind: "notice", text });
		const progress = entry({ id: "progress", kind: "compaction", text });
		const visible = [quote, ordinary, progress];
		const page = Object.freeze([typed, quote, legacy, ordinary, progress]);

		expect(visibleTranscriptEntries(page)).toEqual(visible);
		expect(visibleTranscriptEntries(visible)).toBe(visible);
		expect(page.map((row) => row.id)).toEqual([
			"typed",
			"quote",
			"details",
			"ordinary",
			"progress",
		]);
		expect(page[0]).toBe(typed);
		expect(page[2]?.details).toBe(details);
	});

	/* Operator (TestFlight): "[session credential] This session is now using
	 * damian@… on damians-MacBook-Pro." "shouldn't be shown on mobile … Even on
	 * a remote session it still should be a hidden message". */
	it("hides the credential-binding notice, typed or by its legacy head, and keeps its neighbours", () => {
		const rows = [
			entry({ id: "t1" }),
			entry({
				id: "typed",
				kind: "notice",
				custom_type: SESSION_CREDENTIAL_NOTICE_TYPE,
				text: "[session credential] This session is now using a@b on host.",
			}),
			entry({
				id: "legacy-kind",
				kind: "notice",
				details: { custom_kind: SESSION_CREDENTIAL_NOTICE_TYPE },
				text: "This session is now using a@b on host.",
			}),
			entry({
				id: "legacy-head",
				kind: "notice",
				text: "  [session credential] This session is now using a@b on host.",
			}),
			entry({
				id: "neighbour",
				kind: "notice",
				custom_type: "session_incident",
				text: "[session incident] Runtime disconnected",
			}),
			entry({
				id: "quote",
				kind: "user",
				text: "[session credential] why do I see this?",
			}),
			// Core's OTHER notices under the same head (`incidents.py`
			// `format_credential_message`, type `session_credential`): the
			// operator's own store/remove, kept (R1-6). The head match applies to
			// untyped notices only.
			entry({
				id: "stored",
				kind: "notice",
				custom_type: "session_credential",
				text: "[session credential] GITHUB_TOKEN was just stored by the operator.",
			}),
			entry({
				id: "removed",
				kind: "notice",
				details: { custom_kind: "session_credential" },
				text: "[session credential] GITHUB_TOKEN was removed.",
			}),
			entry({ id: "t2", tool_state: "failed" }),
		];
		const visible = visibleTranscriptEntries(rows);
		expect(visible.map((row) => row.id)).toEqual([
			"t1",
			"neighbour",
			"quote",
			"stored",
			"removed",
			"t2",
		]);
		// Filtered before condensing: the hidden rows add nothing to a group.
		const plan = groupPlan({
			items: visible
				.filter((row) => row.kind === "tool")
				.map(
					(row): TranscriptItem => ({ kind: "entry", id: row.id, entry: row }),
				),
			expanded: new Set(),
			latch: new Map(),
		});
		for (const { group } of plan.groups) {
			expect(group.rowIds).not.toContain("typed");
			expect(group.rowIds).not.toContain("legacy-head");
		}
	});
});

describe("row identity", () => {
	it.each([
		["user", "user"],
		["steer", "steer"],
		["assistant", "assistant"],
		["reasoning", "reasoning"],
		["tool", "tool"],
		["notice", "notice"],
		["compaction", "compaction"],
		["parent_message", "parent"],
		["subagent_message", "subagent"],
		["peer_message", "peer"],
		["ask_response", "ask"],
		["ask_timeout", "ask"],
	] as const)(
		"gives supported wire kind %s its own treatment",
		(kind, treatment) => {
			expect(classifyEntry(entry({ kind }))).toBe(treatment);
		},
	);
	it("classifies the wire's kinds and keeps an unknown one visible", () => {
		expect(classifyEntry(entry({ kind: "user" }))).toBe("user");
		expect(classifyEntry(entry({ kind: "peer_message" }))).toBe("peer");
		expect(classifyEntry(entry({ kind: "reasoning" }))).toBe("reasoning");
		// The wire's `EntryKind` is open. A row that vanished would shorten the
		// conversation with no trace, so an unknown kind is a generic row instead.
		expect(classifyEntry(entry({ kind: "brand_new_kind" }))).toBe("generic");
	});

	it("marks only the tail row, and only while streaming", () => {
		const rows = [entry({ id: "a" }), entry({ id: "b" })];
		expect(
			streamingRowId(projection({ transcript: rows, streaming: true })),
		).toBe("b");
		// Settled: the anchor must disappear, which is the assertion flow 04 makes.
		expect(
			streamingRowId(projection({ transcript: rows, streaming: false })),
		).toBeNull();
		expect(
			streamingRowId(projection({ transcript: [], streaming: true })),
		).toBeNull();
	});
});

describe("the working line", () => {
	it("exists only when the runtime named an activity", () => {
		expect(workingLine(projection())).toBeNull();
		expect(workingLine(projection({ activity: "thinking" }))).toEqual({
			activity: "thinking",
			startedS: null,
		});
	});

	it("carries a known zero through as a known zero", () => {
		// `0` is the phase edge the server watched begin and must render `0s`; `null`
		// is a phase with no honest instant and must render no digits at all.
		expect(
			workingLine(projection({ activity: "thinking", activity_started_s: 0 }))
				?.startedS,
		).toBe(0);
		expect(
			workingLine(
				projection({ activity: "thinking", activity_started_s: null }),
			)?.startedS,
		).toBeNull();
	});
});

describe("whether a turn is running (header, composer op and Stop agree)", () => {
	it("is false only when neither the stream nor a working label says otherwise", () => {
		expect(turnRunning(projection())).toBe(false);
		expect(turnRunning(projection({ streaming: true }))).toBe(true);
	});

	it("counts a working label with streaming lowered as running (TestFlight 578)", () => {
		/* The frame that made the header say "Working · 21s" while the composer
		 * minted a prompt: a reconcile lowered `streaming` and left `activity`. */
		expect(
			turnRunning(projection({ streaming: false, activity: "running bash" })),
		).toBe(true);
	});
});

describe("the todos panel's list", () => {
	it("counts, orders open work first, and keeps the implicit phase headerless", () => {
		const todos = projectTodos([
			{
				name: "Todos",
				items: [
					{ text: "done thing", status: "done", reason: "" },
					{ text: "open thing", status: "pending", reason: "" },
					{ text: "stuck thing", status: "blocked", reason: "no credentials" },
				],
			},
			{
				name: "Ship it",
				items: [{ text: "later", status: "dropped", reason: "" }],
			},
		]);
		expect(todos.total).toBe(4);
		expect(todos.done).toBe(1);
		expect(todos.phases[0]?.headerless).toBe(true);
		expect(todos.phases[1]?.headerless).toBe(false);
		expect(todos.phases[0]?.rows.map((row) => row.status)).toEqual([
			"pending",
			"blocked",
			"done",
		]);
		expect(todos.phases[1]?.rows[0]?.struck).toBe(true);
	});
});

describe("the subagent roster", () => {
	const row = (overrides: Partial<import("@/contracts").SubagentRow> = {}) =>
		({
			job_id: "job-1",
			label: "audit the relay",
			agent: "reviewer",
			status: "running",
			progress: "",
			elapsed_s: 12,
			model_label: "Opus",
			result_text: "",
			error_text: "",
			parent_job_id: null,
			session_id: null,
			prompt: "",
			launch_message_id: "",
			effort: "high",
			ancestors: [],
			ancestor_ids: [],
			child_ids: [],
			peer_ids: [],
			transcript: [],
			todos: [],
			activity: "",
			...overrides,
		}) satisfies import("@/contracts").SubagentRow;

	it("counts running, queued and failed separately", () => {
		const roster = projectSubagents([
			row(),
			row({ job_id: "job-2", status: "queued" }),
			row({ job_id: "job-3", status: "failed" }),
			row({ job_id: "job-4", status: "completed" }),
		]);
		expect(roster.running).toBe(1);
		expect(roster.total).toBe(4);
		// The summary the panel renders, clause by clause: the three states the
		// summary used to omit are named, and only the occurring ones appear.
		expect(
			roster.clauses.map((clause) => `${clause.count} ${clause.word}`),
		).toEqual(["1 running", "1 queued", "1 failed", "1 done"]);
	});

	it("accounts for every row in its summary, whatever the roster holds", () => {
		// The invariant D3 turned on: a reader who counts the rows and adds up the
		// clauses must reach the same number. Asserted over EVERY wire status, so a
		// status that gains a glyph but loses a clause fails here.
		const everyStatus = [
			"running",
			"queued",
			"parked",
			"completed",
			"failed",
			"cancelled",
		] satisfies import("@/contracts").SubagentRow["status"][];
		const roster = projectSubagents(
			everyStatus.map((status, index) =>
				row({ job_id: `job-${index}`, status }),
			),
		);
		const summed = roster.clauses.reduce(
			(total, clause) => total + clause.count,
			0,
		);
		expect(summed).toBe(roster.total);
		expect(roster.total).toBe(everyStatus.length);
		expect(roster.clauses).toHaveLength(everyStatus.length);
		expect(roster.totalLabel).toBe("6 agents");
	});

	it("draws parked and cancelled with different marks", () => {
		// D10: they shared `–`, so the roster could not be scanned for "what stopped".
		const parked = subagentRowView(row({ status: "parked" }));
		const cancelled = subagentRowView(row({ status: "cancelled" }));
		expect(parked.glyph).not.toBe(cancelled.glyph);
	});

	it("calls one child an agent, not agents", () => {
		expect(projectSubagents([row()]).totalLabel).toBe("1 agent");
	});

	it("withholds a clock rather than inventing `0s`, and keeps the wire's order", () => {
		const roster = projectSubagents([
			row({ job_id: "a", elapsed_s: null }),
			row({ job_id: "b", elapsed_s: 90 }),
		]);
		// A roster with no age for a child shows NO clock: `null` contributes nothing.
		expect(roster.rows[0]?.elapsed).toBeNull();
		expect(roster.rows[1]?.elapsed).toBe("1m 30s");
		expect(roster.rows.map((view) => view.jobId)).toEqual(["a", "b"]);
	});

	it("carries the nesting depth from the child's own ancestry, and its anchor", () => {
		const nested = projectSubagents([
			row({ job_id: "child", ancestors: ["root", "mid"] }),
		]);
		expect(nested.rows[0]?.depth).toBe(2);
		expect(nested.rows[0]?.testID).toBe("subagent-chip-child");
		// `agent` and `effort` stay raw on the projection; the panel localizes
		// `agent` at render time so pure projection tests never depend on locale.
		expect(nested.rows[0]?.agent).toBe("reviewer");
		expect(nested.rows[0]?.effort).toBe("high");
		expect(nested.rows[0]?.label).toBe("audit the relay");
	});
});

describe("task/delegate tool summaries localize built-in agents only", () => {
	afterEach(() => {
		resetLocaleSource();
	});

	it("dedups label === agent to the single localized role label", () => {
		setLocaleSource(() => "en");
		expect(
			summaryFromToolArgs("task", { label: "coder", agent: "coder" }),
		).toBe("Coder");
		expect(
			summaryFromToolArgs("delegate", {
				label: "qa-tester",
				agent: "qa-tester",
			}),
		).toBe("QA tester");
	});

	it("joins <roleLabel> · <label> for a distinct task label without mutating args", () => {
		setLocaleSource(() => "en");
		const args = { label: "Ship login fix", agent: "coder" };
		const before = structuredClone(args);
		expect(summaryFromToolArgs("task", args)).toBe("Coder · Ship login fix");
		expect(args).toEqual(before);
		expect(args.agent).toBe("coder");

		expect(summaryFromToolArgs("delegate", { agent: "reviewer" })).toBe(
			"Reviewer",
		);
		// Task labels are model/operator text and are never translated.
		expect(summaryFromToolArgs("task", { label: "Write release notes" })).toBe(
			"Write release notes",
		);
		expect(
			summaryFromToolArgs("task", {
				label: "Release notes",
				agent: "changelog-writer",
			}),
		).toBe("changelog-writer · Release notes");
		expect(summaryFromToolArgs("task", { agent: "release-crew" })).toBe(
			"release-crew",
		);
	});

	it("leaves the tasks-array count summary literal", () => {
		setLocaleSource(() => "en");
		expect(summaryFromToolArgs("task", { tasks: [{ agent: "coder" }] })).toBe(
			"1 task",
		);
		expect(summaryFromToolArgs("task", { tasks: [{}, {}] })).toBe("2 tasks");
	});

	it("feeds toolRowSummary's bare-name derivation without touching wire args", () => {
		setLocaleSource(() => "en");
		const args = { agent: "qa-tester" };
		expect(
			toolRowSummary(
				entry({
					kind: "tool",
					tool_name: "task",
					summary: "task",
					details: { args },
				}),
			),
		).toBe("QA tester");
		expect(args.agent).toBe("qa-tester");
	});

	it("repaints summaries when the active locale changes, leaving custom agents literal", () => {
		const catalogue = CATALOGUES.fr as Record<string, string>;
		const original = catalogue["mobile.roles.coder"] as string;
		catalogue["mobile.roles.coder"] = "Développeur sentinel";
		try {
			setLocaleSource(() => "en");
			expect(
				summaryFromToolArgs("task", { agent: "coder", label: "Fix A" }),
			).toBe("Coder · Fix A");
			setLocaleSource(() => "fr");
			expect(
				summaryFromToolArgs("task", { agent: "coder", label: "Fix A" }),
			).toBe("Développeur sentinel · Fix A");
			expect(summaryFromToolArgs("task", { agent: "coder" })).toBe(
				"Développeur sentinel",
			);
			expect(summaryFromToolArgs("task", { agent: "changelog-writer" })).toBe(
				"changelog-writer",
			);
		} finally {
			catalogue["mobile.roles.coder"] = original;
		}
	});
});

describe("taskSummaryParts (D4 structured task summary parts)", () => {
	afterEach(() => resetLocaleSource());

	it("splits role and custom label in ar/ur while keeping label verbatim and args unmutated", () => {
		for (const locale of ["ar", "ur"]) {
			setLocaleSource(() => locale);
			const args = { agent: "copy-reviewer", label: "Audit billing copy" };
			const before = structuredClone(args);
			const parts = taskSummaryParts("task", args);
			expect(parts).toEqual({
				role: agentRoleLabel("copy-reviewer"),
				label: "Audit billing copy",
			});
			expect(parts?.role).not.toBe("copy-reviewer");
			expect(summaryFromToolArgs("task", args)).toBe(
				`${parts?.role} · Audit billing copy`,
			);
			expect(args).toEqual(before);
		}
	});

	it("preserves label === agent dedup before localizing in ar/ur", () => {
		for (const locale of ["ar", "ur"]) {
			setLocaleSource(() => locale);
			for (const slug of ["reviewer", "coder"]) {
				const parts = taskSummaryParts("task", { agent: slug, label: slug });
				expect(parts).toEqual({ role: agentRoleLabel(slug), label: "" });
				expect(summaryFromToolArgs("task", { agent: slug, label: slug })).toBe(
					agentRoleLabel(slug),
				);
			}
		}
	});

	it("keeps a label containing ' · ' whole and returns null for non-role+label summaries", () => {
		setLocaleSource(() => "ar");
		expect(
			taskSummaryParts("delegate", {
				agent: "my-custom-bot",
				label: "Audit A · part B",
			}),
		).toEqual({ role: "my-custom-bot", label: "Audit A · part B" });
		expect(
			taskSummaryParts("task", { tasks: [{ agent: "coder" }] }),
		).toBeNull();
		expect(taskSummaryParts("task", { intent: "Fallback brief" })).toBeNull();
		expect(taskSummaryParts("bash", { agent: "coder", label: "x" })).toBeNull();
		expect(taskSummaryParts("task", null)).toBeNull();
	});
});

describe("calm standalone wake and ask predicates", () => {
	it("admits non-error, non-warning wake notices and rejects error/warning/unrelated notices", () => {
		expect(
			isCalmWakeNotice(
				entry({ kind: "notice", details: { notice_kind: "wake" } }),
			),
		).toBe(true);
		expect(
			isCalmWakeNotice(entry({ kind: "notice", custom_type: "wake_prompt" })),
		).toBe(true);
		expect(
			isCalmWakeNotice(
				entry({
					kind: "notice",
					details: { notice_kind: "wake", severity: "error" },
				}),
			),
		).toBe(false);
		expect(
			isCalmWakeNotice(
				entry({
					kind: "notice",
					details: { notice_kind: "wake", severity: "warning" },
				}),
			),
		).toBe(false);
		expect(isCalmWakeNotice(entry({ kind: "notice", details: {} }))).toBe(
			false,
		);
	});

	it("admits non-error standalone ask tool calls and rejects failed, interrupted, error, and non-ask tools", () => {
		expect(
			isCalmAskTool(
				entry({ kind: "tool", tool_name: "ask", tool_state: "done" }),
			),
		).toBe(true);
		expect(
			isCalmAskTool(
				entry({ kind: "tool", tool_name: "ask", tool_state: "running" }),
			),
		).toBe(true);
		expect(
			isCalmAskTool(
				entry({ kind: "tool", tool_name: "ask", tool_state: "failed" }),
			),
		).toBe(false);
		expect(
			isCalmAskTool(
				entry({ kind: "tool", tool_name: "ask", tool_state: "interrupted" }),
			),
		).toBe(false);
		expect(
			isCalmAskTool(
				entry({
					kind: "tool",
					tool_name: "ask",
					tool_state: "done",
					error: "closed",
				}),
			),
		).toBe(false);
		expect(
			isCalmAskTool(
				entry({ kind: "tool", tool_name: "read", tool_state: "done" }),
			),
		).toBe(false);
	});

	it("extracts ask questions from all wire shapes without falling through to timeout durations (MAJOR-2)", () => {
		// Structured object array.
		expect(
			summaryFromToolArgs("ask", {
				questions: [{ id: "q1", question: "Deploy to prod?" }],
				timeout: "45m",
			}),
		).toBe("Deploy to prod?");

		// Plain string array.
		expect(
			summaryFromToolArgs("ask", {
				questions: ["Should I squash commits?"],
				timeout: "45m",
			}),
		).toBe("Should I squash commits?");

		// JSON-stringified object and string arrays.
		expect(
			summaryFromToolArgs("ask", {
				questions: JSON.stringify([{ id: "q1", question: "Pick a branch?" }]),
				timeout: "45m",
			}),
		).toBe("Pick a branch?");
		expect(
			summaryFromToolArgs("ask", {
				questions: JSON.stringify(["Run migrations?"]),
				timeout: "45m",
			}),
		).toBe("Run migrations?");

		// Core projection.py Python-literal stringified arrays (single quotes, apostrophes, escapes).
		expect(
			summaryFromToolArgs("ask", {
				questions: "[{'id': 'q1', 'question': 'Deploy to prod?'}]",
				timeout: "45m",
			}),
		).toBe("Deploy to prod?");
		expect(
			summaryFromToolArgs("ask", {
				questions: "[{'id': 'q1', 'question': \"Don't deploy yet?\"}]",
				timeout: "45m",
			}),
		).toBe("Don't deploy yet?");
		expect(
			summaryFromToolArgs("ask", {
				questions: "[{'id': 'q1', 'question': 'Ship \\'v2\\' now?'}]",
				timeout: "45m",
			}),
		).toBe("Ship 'v2' now?");
		expect(
			summaryFromToolArgs("ask", {
				questions: "['Continue without tests?']",
				timeout: "45m",
			}),
		).toBe("Continue without tests?");

		// Scalar question and intent fallbacks.
		expect(summaryFromToolArgs("ask", { question: "Approve release?" })).toBe(
			"Approve release?",
		);
		expect(
			summaryFromToolArgs("ask", { intent: "Confirm rollout window" }),
		).toBe("Confirm rollout window");

		// Never falls through to generic scalar fallback (e.g., timeout "45m").
		expect(summaryFromToolArgs("ask", { timeout: "45m", urgent: true })).toBe(
			"",
		);

		// toolRowSummary overrides bare duration summaries ("45m") and raw Python reprs.
		expect(
			toolRowSummary(
				entry({
					kind: "tool",
					tool_name: "ask",
					summary: "45m",
					details: {
						args: {
							questions: "[{'id': 'q1', 'question': 'Deploy to prod?'}]",
							timeout: "45m",
						},
					},
				}),
			),
		).toBe("Deploy to prod?");
		expect(
			toolRowSummary(
				entry({
					kind: "tool",
					tool_name: "ask",
					summary: "45m",
					details: { args: { timeout: "45m" } },
				}),
			),
		).toBe("");
		expect(
			toolRowSummary(
				entry({
					kind: "tool",
					tool_name: "ask",
					summary: "[{'id': 'q1', 'question': 'From raw summary?'}]",
					details: {},
				}),
			),
		).toBe("From raw summary?");
		expect(
			toolRowSummary(
				entry({
					kind: "tool",
					tool_name: "ask",
					summary: "questions=[{'id': 'q1', 'question': 'From repr summary?'}]",
					details: {},
				}),
			),
		).toBe("From repr summary?");
		expect(
			toolRowSummary(
				entry({
					kind: "tool",
					tool_name: "ask",
					summary: "timeout=45m",
					details: { args: { timeout: "45m" } },
				}),
			),
		).toBe("");
		expect(
			toolRowSummary(
				entry({
					kind: "tool",
					tool_name: "ask",
					summary: "questions=[]",
					details: { args: { questions: "[]", timeout: "45m" } },
				}),
			),
		).toBe("");
	});
});

describe("the header's name", () => {
	it("keeps both ends, which are the distinguishing parts", () => {
		expect(middleTruncate("refactor the relay client", 40)).toBe(
			"refactor the relay client",
		);
		// Both ENDS survive, which is the point on a phone: a session name and a job id
		// are distinguishable at their extremes, not in the middle.
		expect(
			middleTruncate("refactor the relay client and the harness", 20),
		).toBe("refactor t…e harness");
	});
});
