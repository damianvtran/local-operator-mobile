import { describe, expect, it } from "vitest";
import type { ChildStatus, ModelEntry, SubagentRow } from "@/contracts";
import {
	childComposerState,
	childEffortRungs,
	childModelSelector,
	childRefreshKey,
	childResumeHint,
	subagentMessagingEnabled,
} from "./subagent-composer";

/**
 * The pure half of the child's composer (`docs/SUBAGENT_COMPOSER.md` §3.1, §6):
 * what each child state means for a send, and the §8 risk it guards — a resume
 * minted off a missing or stale snapshot.
 */

const rowOf = (over: Partial<SubagentRow> = {}): SubagentRow => ({
	job_id: "job-run",
	label: "qa",
	agent: "qa-tester",
	status: "running",
	progress: "",
	elapsed_s: 3,
	model_label: "anthropic/claude-opus-5",
	result_text: "",
	error_text: "",
	parent_job_id: null,
	session_id: null,
	prompt: "",
	launch_message_id: "m1",
	effort: "med",
	ancestors: [],
	ancestor_ids: [],
	child_ids: [],
	peer_ids: [],
	transcript: [],
	todos: [],
	activity: "",
	...over,
});

describe("subagentMessagingEnabled", () => {
	it("reads the relay's flag with the same truth rule as every other feature gate", () => {
		expect(subagentMessagingEnabled(null)).toBe(false);
		expect(subagentMessagingEnabled({ features: {} } as never)).toBe(false);
		expect(
			subagentMessagingEnabled({
				features: { subagent_messaging: 0 },
			} as never),
		).toBe(false);
		expect(
			subagentMessagingEnabled({
				features: { subagent_messaging: "" },
			} as never),
		).toBe(false);
		expect(
			subagentMessagingEnabled({
				features: { subagent_messaging: 1 },
			} as never),
		).toBe(true);
		expect(
			subagentMessagingEnabled({
				features: { subagent_messaging: true },
			} as never),
		).toBe(true);
	});
});

describe("childComposerState", () => {
	it("is unknown — never resumable — with no snapshot at all (§8: no resume off a missing row)", () => {
		const state = childComposerState(null, null);
		expect(state.note).toBe("unknown");
		expect(state.live).toBe(false);
		expect(state.resumable).toBe(false);
	});

	it("a running row is live: a send is a steer, not a resume", () => {
		const state = childComposerState(rowOf(), null);
		expect(state).toMatchObject({
			live: true,
			resumable: false,
			paused: false,
			note: "live",
		});
		expect(childResumeHint(state.note)).toBeNull();
	});

	it("a queued row is pending: still live (the send buffers), with its own note", () => {
		expect(childComposerState(rowOf({ status: "queued" }), null).note).toBe(
			"pending",
		);
	});

	it("a settled row is resumable and says so", () => {
		for (const status of [
			"completed",
			"failed",
			"cancelled",
			"parked",
		] as const) {
			const state = childComposerState(rowOf({ status }), null);
			expect(state.live).toBe(false);
			expect(state.resumable).toBe(true);
			expect(state.note).toBe("settled");
			expect(childResumeHint(state.note)).not.toBeNull();
		}
	});

	it("`paused` outranks a `running` word: Stop paused it, the next send resumes", () => {
		const state = childComposerState(rowOf({ paused: true }), null);
		expect(state.live).toBe(false);
		expect(state.paused).toBe(true);
		expect(state.resumable).toBe(true);
		expect(state.note).toBe("paused");
	});

	it("the relay's own `input_ready`/`live` verdict outranks the status word", () => {
		expect(childComposerState(rowOf({ input_ready: false }), null).live).toBe(
			false,
		);
		expect(
			childComposerState(rowOf({ status: "completed" }), {
				job_id: "job-run",
				live: true,
				resumable: false,
			}).live,
		).toBe(true);
	});

	it("reads the streaming flag and queued count off the row, with `child_status` refining them", () => {
		const row = rowOf({ streaming: true, queued_steers: 2 });
		expect(childComposerState(row, null)).toMatchObject({
			streaming: true,
			queuedSteers: 2,
		});
		expect(
			childComposerState(row, { job_id: "job-run", queued_steers: 0 }),
		).toMatchObject({ queuedSteers: 0 });
	});
});

describe("childRefreshKey", () => {
	it("is null without `transcript_seq` (an older relay keeps the poll)", () => {
		expect(childRefreshKey(null)).toBeNull();
		expect(childRefreshKey(rowOf())).toBeNull();
	});

	it("moves exactly when the cursor, the status word or the pause flag moves", () => {
		const a = childRefreshKey(rowOf({ transcript_seq: 4 }));
		const b = childRefreshKey(rowOf({ transcript_seq: 5 }));
		const c = childRefreshKey(
			rowOf({ transcript_seq: 5, status: "completed" }),
		);
		const d = childRefreshKey(rowOf({ transcript_seq: 5, paused: true }));
		expect(a).not.toBe(b);
		expect(b).not.toBe(c);
		expect(b).not.toBe(d);
		// Unrelated fields do not move it: a progress tick is not a reason to read.
		expect(childRefreshKey(rowOf({ transcript_seq: 5, progress: "x" }))).toBe(
			b,
		);
	});
});

describe("the sheet's rungs and selector", () => {
	const models: ModelEntry[] = [
		{
			provider: "anthropic",
			model_id: "claude-opus-5",
			selector: "anthropic/claude-opus-5",
			label: "Claude Opus 5",
			efforts: ["low", "high"],
		} as ModelEntry,
	];

	it("prefers `child_status.effort_choices`, else the catalogue entry's ladder, else none", () => {
		const status: ChildStatus = {
			job_id: "job-run",
			effort_choices: ["minimal", "max"],
		};
		expect(childEffortRungs(status, models, "anthropic/claude-opus-5")).toEqual(
			["minimal", "max"],
		);
		expect(childEffortRungs(null, models, "anthropic/claude-opus-5")).toEqual([
			"low",
			"high",
		]);
		expect(childEffortRungs(null, models, "openai/gpt-x")).toEqual([]);
	});

	it("names the model from the status pair, else the row's label", () => {
		expect(
			childModelSelector(
				{ job_id: "job-run", model: { provider: "openai", model_id: "o5" } },
				rowOf(),
			),
		).toBe("openai/o5");
		expect(childModelSelector(null, rowOf())).toBe("anthropic/claude-opus-5");
		expect(childModelSelector(null, null)).toBe("");
	});
});
