import { describe, expect, it } from "vitest";
import { commandOpSchema, parsePayload, subagentRowSchema } from "../index";

/**
 * The subagent-messaging wire (`docs/SUBAGENT_COMPOSER.md` §3.3, §3.5): the
 * five job-addressed ops the device may send, their body rules, the receipt
 * fields the ack gains, the `child_status` payload and the live-child row
 * fields. Hand-written bodies, because no captured corpus carries these yet —
 * the relay side lands in the same window.
 */

const UUID = "11111111-1111-4111-8111-111111111111";

describe("the child ops on the command route", () => {
	it("accepts `child_input` with the composer's whole body", () => {
		const parsed = commandOpSchema.safeParse({
			op: "child_input",
			job_id: "job-7",
			command_id: UUID,
			text: "focus on retries",
			images: [{ mime_type: "image/png", data_b64: "aGVsbG8=" }],
			input_mode: "typed",
			input_path: "mobile.composer",
			delivery: "both",
			resume: true,
			model: "anthropic/claude-opus-5",
		});
		expect(parsed.success).toBe(true);
	});

	it("refuses `child_input` without a job id, a command id or text — the ops are job-addressed, never an optional field on `steer`", () => {
		expect(
			commandOpSchema.safeParse({
				op: "child_input",
				command_id: UUID,
				text: "x",
			}).success,
		).toBe(false);
		expect(
			commandOpSchema.safeParse({
				op: "child_input",
				job_id: "",
				command_id: UUID,
				text: "x",
			}).success,
		).toBe(false);
		expect(
			commandOpSchema.safeParse({
				op: "child_input",
				job_id: "job-7",
				text: "x",
			}).success,
		).toBe(false);
		expect(
			commandOpSchema.safeParse({
				op: "child_input",
				job_id: "job-7",
				command_id: UUID,
				text: "x",
				delivery: "sideways",
			}).success,
		).toBe(false);
		// `steer` stays steer: a `job_id` on it is ignored by the schema (loose),
		// which is why the client never spells a child that way.
		const steer = commandOpSchema.safeParse({
			op: "steer",
			command_id: UUID,
			text: "x",
			job_id: "job-7",
		});
		expect(steer.success).toBe(true);
	});

	it("`child_set_model` takes the provider+model pair together, or effort alone", () => {
		const ok = (body: Record<string, unknown>) =>
			commandOpSchema.safeParse({
				op: "child_set_model",
				job_id: "job-7",
				...body,
			}).success;
		expect(ok({ provider: "anthropic", model_id: "claude-opus-5" })).toBe(true);
		expect(ok({ effort: "high" })).toBe(true);
		expect(
			ok({ provider: "anthropic", model_id: "claude-opus-5", effort: "high" }),
		).toBe(true);
		expect(ok({ provider: "anthropic" })).toBe(false);
		expect(ok({ model_id: "claude-opus-5" })).toBe(false);
		expect(ok({})).toBe(false);
	});

	it("`child_recall`, `child_pause` and `child_status` carry the job id", () => {
		expect(
			commandOpSchema.safeParse({
				op: "child_recall",
				job_id: "job-7",
				command_id: UUID,
			}).success,
		).toBe(true);
		expect(
			commandOpSchema.safeParse({
				op: "child_recall",
				job_id: "job-7",
				command_id: "nope",
			}).success,
		).toBe(false);
		expect(
			commandOpSchema.safeParse({
				op: "child_pause",
				job_id: "job-7",
				reason: "operator",
			}).success,
		).toBe(true);
		expect(commandOpSchema.safeParse({ op: "child_pause" }).success).toBe(
			false,
		);
		expect(
			commandOpSchema.safeParse({ op: "child_status", job_id: "job-7" })
				.success,
		).toBe(true);
	});
});

describe("the receipts", () => {
	it("the command ack carries the canonical job id, the outcome and the resumed-from id", () => {
		const ack = parsePayload("commandAck", {
			ok: true,
			detail: "subagent resumed",
			job_id: "job-7-r1",
			outcome: "resumed",
			resumed_from: "job-7",
		});
		expect(ack.job_id).toBe("job-7-r1");
		expect(ack.outcome).toBe("resumed");
		expect(ack.resumed_from).toBe("job-7");
		// Every other op's ack is untouched.
		expect(
			parsePayload("commandAck", { ok: true, detail: "pong" }).job_id,
		).toBeUndefined();
	});

	it("`child_status` parses a full answer and a partial one", () => {
		const full = parsePayload("childStatus", {
			job_id: "job-7",
			status: "running",
			live: true,
			paused: false,
			resumable: false,
			streaming: true,
			queued_steers: 1,
			model: {
				provider: "anthropic",
				model_id: "claude-opus-5",
				label: "Claude",
			},
			effort: "med",
			effort_choices: ["low", "medium", "high"],
			audio_capable: false,
		});
		expect(full.effort_choices).toEqual(["low", "medium", "high"]);
		const partial = parsePayload("childStatus", { job_id: "job-7" });
		expect(partial.live).toBeUndefined();
		expect(() => parsePayload("childStatus", { status: "running" })).toThrow();
	});
});

describe("the live-child row fields", () => {
	const row = {
		job_id: "job-7",
		label: "qa",
		agent: "qa-tester",
		status: "running",
		progress: "",
		elapsed_s: 1,
		model_label: "anthropic/claude-opus-5",
		result_text: "",
		error_text: "",
		parent_job_id: null,
		session_id: null,
		prompt: "",
		launch_message_id: "m1",
		effort: "",
		ancestors: [],
		ancestor_ids: [],
		child_ids: [],
		peer_ids: [],
		transcript: [],
		todos: [],
		activity: "",
	};

	it("are optional — an older relay's row still parses — and typed when present", () => {
		expect(subagentRowSchema.safeParse(row).success).toBe(true);
		const live = subagentRowSchema.safeParse({
			...row,
			transcript_seq: 12,
			streaming: true,
			queued_steers: 2,
			input_ready: true,
			paused: false,
		});
		expect(live.success).toBe(true);
		expect(
			subagentRowSchema.safeParse({ ...row, transcript_seq: "12" }).success,
		).toBe(false);
	});
});
