import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commandOpSchema, parsePayload, subagentRowSchema } from "../index";

/** A captured `/command` body (`fixtures/relay/http`, live provenance). */
const captured = (name: string): unknown =>
	(
		JSON.parse(
			readFileSync(
				new URL(`../../../fixtures/relay/http/${name}.json`, import.meta.url),
				"utf8",
			),
		) as { body: unknown }
	).body;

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

	it('the REAL `child_pause` ack — `outcome: "paused"` — parses (round 1, B1: the closed list refused it and every Stop painted an error)', () => {
		const ack = parsePayload("commandAck", captured("command-child-pause"));
		expect(ack.outcome).toBe("paused");
		expect(ack.job_id).toBe("j-done-r1");
		// The whole DeliveryOutcome vocabulary rides the open field.
		for (const word of ["cancelled", "switched", "failed", "injected"])
			expect(
				parsePayload("commandAck", { ok: true, detail: "x", outcome: word })
					.outcome,
			).toBe(word);
	});

	it("the REAL `child_input` receipts parse: injected under the same id, resumed under a new one", () => {
		const injected = parsePayload(
			"commandAck",
			captured("command-child-input-injected"),
		);
		expect(injected.outcome).toBe("injected");
		const resumed = parsePayload(
			"commandAck",
			captured("command-child-input-resumed"),
		);
		expect(resumed.outcome).toBe("resumed");
		expect(resumed.job_id).toBe("j-done-r2");
		expect(resumed.resumed_from).toBe("j-done-r1");
		const model = parsePayload(
			"commandAck",
			captured("command-child-set-model"),
		);
		expect(model.model_label).toBe("test/other-model");
	});

	it("the REAL `child_status` answer is `{ok, status}` and parses as `childStatusAck` (round 1, M1: the flat reading was always null on a real relay)", () => {
		const running = parsePayload(
			"childStatusAck",
			captured("command-child-status"),
		);
		expect(running.status.effort_choices).toEqual(["low", "medium", "high"]);
		expect(running.status.model?.provider).toBe("test");
		expect(running.status.input_ready).toBe(true);
		expect(running.status.label).toBe("qa");
		const paused = parsePayload(
			"childStatusAck",
			captured("command-child-status-paused"),
		);
		expect(paused.status.paused).toBe(true);
		expect(paused.status.resumable).toBe(true);
		expect(paused.status.effort_choices).toEqual([]);
		// The flat shape the old mock served is NOT the wire.
		expect(() =>
			parsePayload("childStatusAck", { ok: true, job_id: "job-7", live: true }),
		).toThrow();
		// A child with no kept session dir answers `session_id: null`.
		expect(
			parsePayload("childStatusAck", {
				ok: true,
				status: { job_id: "j", session_id: null },
			}).status.session_id,
		).toBeNull();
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
