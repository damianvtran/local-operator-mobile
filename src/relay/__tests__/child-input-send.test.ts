import { describe, expect, it } from "vitest";
import {
	composerSlot,
	memoryEnvelopeStore,
	RelayError,
	RetryEnvelopeStore,
	sendPersistedCommand,
	wireSessionOf,
} from "@/relay";

/**
 * A CHILD's instruction through the persisted send path
 * (`docs/SUBAGENT_COMPOSER.md` §3.3, §6, §8): the envelope slot is the compound
 * key, the wire carries `child_input` + `job_id` to the PARENT's route, a retry
 * replays the same child and the same resume decision, and the ack's canonical
 * `job_id` comes back for the page to re-key on.
 */

const image = { mime_type: "image/png" as const, data_b64: "aGVsbG8=" };

function recordingClient(
	answer: (body: Record<string, unknown>) => Record<string, unknown>,
) {
	const calls: Array<{ sessionId: string; body: Record<string, unknown> }> = [];
	return {
		calls,
		client: {
			command: async (sessionId: string, body: Record<string, unknown>) => {
				calls.push({ sessionId, body });
				return { ok: true as const, detail: "steer injected", ...answer(body) };
			},
		},
	};
}

describe("composerSlot / wireSessionOf", () => {
	it("keeps the parent's slot as its bare session id, and splits a child's", () => {
		expect(composerSlot("abc123")).toBe("abc123");
		expect(composerSlot("abc123", null)).toBe("abc123");
		expect(composerSlot("abc123", "job-7")).toBe("abc123#job-7");
		expect(wireSessionOf("abc123#job-7")).toBe("abc123");
		expect(wireSessionOf("abc123")).toBe("abc123");
	});
});

describe("sendPersistedCommand with a child target", () => {
	it("stores under the compound slot and sends `child_input` on the parent's route", async () => {
		const envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
		const { client, calls } = recordingClient(() => ({
			job_id: "job-7",
			outcome: "injected",
		}));
		const slot = composerSlot("sess-1", "job-7");
		const result = await sendPersistedCommand({
			client,
			envelopes,
			sessionId: slot,
			op: "steer",
			text: "focus on retries",
			images: [image],
			input_mode: "typed",
			child: { job_id: "job-7", delivery: "steer" },
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.sessionId).toBe("sess-1");
		expect(calls[0]?.body).toMatchObject({
			op: "child_input",
			job_id: "job-7",
			text: "focus on retries",
			images: [image],
			input_mode: "typed",
			delivery: "steer",
		});
		// Never the parent's op, never a resume the reader did not ask for, and
		// never the prompt route's skill expansion.
		expect(calls[0]?.body).not.toHaveProperty("resume");
		expect(calls[0]?.body).not.toHaveProperty("expand_skills");
		expect(result.child).toEqual({
			jobId: "job-7",
			outcome: "injected",
			resumedFrom: null,
		});
		// The envelope settled on the ack: nothing retained under the slot, and
		// nothing ever touched the parent's slot.
		expect(await envelopes.peek(slot)).toBeNull();
		expect(await envelopes.peek("sess-1")).toBeNull();
	});

	it("a send to the parent and a send to a child with the same text are two instructions", async () => {
		const envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
		const { client, calls } = recordingClient(() => ({}));
		await Promise.all([
			sendPersistedCommand({
				client,
				envelopes,
				sessionId: "sess-1",
				op: "steer",
				text: "same words",
			}),
			sendPersistedCommand({
				client,
				envelopes,
				sessionId: composerSlot("sess-1", "job-7"),
				op: "steer",
				text: "same words",
				child: { job_id: "job-7" },
			}),
		]);
		expect(calls).toHaveLength(2);
		const ops = calls.map((call) => call.body.op).sort();
		expect(ops).toEqual(["child_input", "steer"]);
		const ids = new Set(calls.map((call) => call.body.command_id));
		expect(ids.size).toBe(2);
	});

	it("carries the explicit resume and model, and reports the new canonical id", async () => {
		const envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
		const { client, calls } = recordingClient(() => ({
			job_id: "job-7-r1",
			outcome: "resumed",
			resumed_from: "job-7",
		}));
		const result = await sendPersistedCommand({
			client,
			envelopes,
			sessionId: composerSlot("sess-1", "job-7"),
			op: "prompt",
			text: "carry on",
			child: {
				job_id: "job-7",
				delivery: "steer",
				resume: true,
				model: "anthropic/claude-opus-5",
			},
		});
		expect(calls[0]?.body).toMatchObject({
			op: "child_input",
			job_id: "job-7",
			resume: true,
			model: "anthropic/claude-opus-5",
		});
		expect(result.child).toEqual({
			jobId: "job-7-r1",
			outcome: "resumed",
			resumedFrom: "job-7",
		});
	});

	it("a retry replays the SAME child, id and resume decision from the envelope (§8)", async () => {
		const envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
		const slot = composerSlot("sess-1", "job-7");
		let attempts = 0;
		const client = {
			command: async (_sessionId: string, body: Record<string, unknown>) => {
				attempts += 1;
				if (attempts === 1)
					throw new RelayError("ambiguous-delivery", "timed out", {
						envelope: "keep",
						retry: "same-id",
					});
				return {
					ok: true as const,
					detail: "steer injected",
					job_id: String(body.job_id),
					outcome: "injected" as const,
				};
			},
		};
		await expect(
			sendPersistedCommand({
				client,
				envelopes,
				sessionId: slot,
				op: "steer",
				text: "first try",
				child: { job_id: "job-7", delivery: "queue" },
			}),
		).rejects.toBeInstanceOf(RelayError);
		const held = await envelopes.peek(slot);
		expect(held?.child).toEqual({ job_id: "job-7", delivery: "queue" });
		// The retry: `holdNew` hands back the held envelope, child included.
		const replay = await sendPersistedCommand({
			client,
			envelopes,
			sessionId: slot,
			op: "steer",
			text: "a different draft typed since",
			child: { job_id: "job-7", delivery: "queue" },
		});
		expect(replay.reusedPreviousDraft).toBe(true);
		expect(replay.commandId).toBe(held?.command_id);
		expect(attempts).toBe(2);
	});

	it("does not reconcile a child's refusal into another op: `child_not_live` is the reader's call", async () => {
		const envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
		let attempts = 0;
		const client = {
			command: async () => {
				attempts += 1;
				throw new RelayError("rejected", "session not connected", {
					status: 409,
					serverError: "session not connected",
					envelope: "clear",
					retry: "never",
				});
			},
		};
		await expect(
			sendPersistedCommand({
				client,
				envelopes,
				sessionId: composerSlot("sess-1", "job-7"),
				op: "steer",
				text: "x",
				child: { job_id: "job-7" },
			}),
		).rejects.toBeInstanceOf(RelayError);
		// A PARENT steer with this refusal replays once as a prompt; a child's
		// does not — one request, no silent relaunch.
		expect(attempts).toBe(1);
	});

	it("refuses a corrupt stored child target rather than replaying a 422", async () => {
		const envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
		await expect(
			envelopes.hold("sess-1#job-7", {
				op: "steer",
				command_id: "11111111-1111-4111-8111-111111111111",
				text: "x",
				child: { job_id: "", delivery: "steer" },
			}),
		).rejects.toThrow();
		await expect(
			envelopes.hold("sess-1#job-7", {
				op: "steer",
				command_id: "11111111-1111-4111-8111-111111111111",
				text: "x",
				child: { job_id: "job-7", delivery: "sideways" as never },
			}),
		).rejects.toThrow();
	});
});
