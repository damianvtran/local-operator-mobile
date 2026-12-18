// biome-ignore-all lint/style/noNonNullAssertion: an assertion after a length or
// definedness guard is the guard; a longhand local for it would obscure it.
/**
 * The dictation flow's retention rule (RFC `docs/design/mobile-stt.md` §1: "no
 * audio kept after the request", narrowed so a failed take can be retried):
 *
 * - the FILE is deleted as soon as its bytes are read, BEFORE the upload, on every
 *   path — including a read that fails — so it never survives on disk past
 *   `readTake`;
 * - `dictate` uploads the in-memory take, owns no file and holds nothing; a retry
 *   re-sends the SAME bytes and never reads a file again.
 */

import { describe, expect, it } from "vitest";

import { RelayError } from "@/relay";
import {
	dictate,
	readTake,
	type Take,
	type TranscribeWireResult,
	takeUploadPart,
} from "@/stt/dictate";
import type { MicrophoneRecording } from "@/stt/recorder";
import { STT_COPY } from "@/stt/transcribe";

const RECORDING: MicrophoneRecording = {
	uri: "file:///tmp/recording.m4a",
	mimeType: "audio/mp4",
	name: "recording.m4a",
	durationMs: 1200,
};

const BYTES = new Uint8Array([7, 8, 9]);
const TAKE: Take = {
	name: RECORDING.name,
	mimeType: RECORDING.mimeType,
	bytes: BYTES,
};

/** Records the ORDER of read, discard and upload so "the file is gone BEFORE the
 *  upload" is asserted, not just the discard's occurrence. */
function harness(transcribe: () => Promise<TranscribeWireResult>): {
	deps: Parameters<typeof dictate>[1];
	order: string[];
} {
	const order: string[] = [];
	return {
		order,
		deps: {
			transcribe: async () => {
				order.push("transcribe");
				return transcribe();
			},
		},
	};
}

/** The read/discard half, recording its own order into `order`. */
function fileDeps(order: string[], read: () => Promise<Uint8Array>) {
	return {
		read: async () => {
			order.push("read");
			return read();
		},
		discard: async () => {
			order.push("discard");
		},
	};
}

const OK = async (): Promise<TranscribeWireResult> => ({
	status: 200,
	text: JSON.stringify({ text: "hello", path: "provider_stt_radient" }),
});

describe("readTake: the file ends at the read, before any upload", () => {
	it("returns the bytes and deletes the file once, after the read", async () => {
		const order: string[] = [];
		const take = await readTake(
			RECORDING,
			fileDeps(order, async () => BYTES),
		);
		expect(take).toEqual(TAKE);
		expect(take?.bytes).toBe(BYTES);
		expect(order).toEqual(["read", "discard"]);
	});

	it("still deletes the file when the read fails, and returns no take", async () => {
		const order: string[] = [];
		const take = await readTake(
			RECORDING,
			fileDeps(order, async () => {
				throw new Error("EIO");
			}),
		);
		expect(take).toBeNull();
		expect(order).toEqual(["read", "discard"]);
	});

	it("the upload part serves the SAME bytes on every call (a retry reads no file)", async () => {
		const part = takeUploadPart(TAKE);
		expect(part.name).toBe("recording.m4a");
		expect(part.type).toBe("audio/mp4");
		expect(await part.bytes()).toBe(BYTES);
		expect(await takeUploadPart(TAKE).bytes()).toBe(BYTES);
	});

	it("deletes the file BEFORE the upload starts, on a success, a refusal and a 401", async () => {
		for (const answer of [
			OK,
			async () => ({ status: 422, text: "{}" }),
			async () => {
				throw new RelayError("relay-unauthorized", "auth required", {
					status: 401,
				});
			},
		]) {
			const h = harness(answer);
			const take = await readTake(
				RECORDING,
				fileDeps(h.order, async () => BYTES),
			);
			await dictate(take!, h.deps).catch(() => undefined);
			expect(h.order).toEqual(["read", "discard", "transcribe"]);
		}
	});
});

describe("dictate", () => {
	it("returns the transcript from the in-memory take", async () => {
		const seen: Take[] = [];
		const outcome = await dictate(TAKE, {
			transcribe: async (take) => {
				seen.push(take);
				return OK();
			},
		});
		expect(outcome).toEqual({
			kind: "transcript",
			text: "hello",
			path: "provider_stt_radient",
		});
		expect(seen[0]).toBe(TAKE);
	});

	it("an empty transcript is the empty outcome", async () => {
		const h = harness(async () => ({
			status: 200,
			text: JSON.stringify({ text: "" }),
		}));
		expect(await dictate(TAKE, h.deps)).toEqual({ kind: "empty" });
	});

	it("reports the daemon's sentence on a refusal, NOT retryable (the take itself is refused)", async () => {
		const h = harness(async () => ({
			status: 422,
			text: JSON.stringify({ error: "Unsupported audio format: text/plain." }),
		}));
		expect(await dictate(TAKE, h.deps)).toEqual({
			kind: "failed",
			sentence: "Unsupported audio format: text/plain.",
			retryable: false,
		});
	});

	it("answers the retry sentence, RETRYABLE, on a transport failure", async () => {
		const h = harness(async () => {
			throw new Error("network down");
		});
		expect(await dictate(TAKE, h.deps)).toEqual({
			kind: "failed",
			sentence: STT_COPY.retry,
			retryable: true,
		});
	});

	it("re-throws a 401 (the shared reload rule)", async () => {
		const unauthorized = new RelayError("relay-unauthorized", "auth required", {
			status: 401,
		});
		expect(unauthorized.envelope).toBe("clear-all");
		const h = harness(async () => {
			throw unauthorized;
		});
		await expect(dictate(TAKE, h.deps)).rejects.toBe(unauthorized);
		expect(h.order).toEqual(["transcribe"]);
	});

	it("passes the abort signal through to the upload", async () => {
		const seen: (AbortSignal | undefined)[] = [];
		const controller = new AbortController();
		await dictate(
			TAKE,
			{
				transcribe: async (_take, options) => {
					seen.push(options?.signal);
					return { status: 200, text: JSON.stringify({ text: "x" }) };
				},
			},
			{ signal: controller.signal },
		);
		expect(seen[0]).toBe(controller.signal);
	});

	it("reads every Voice Lock outcome from the in-memory take (filtered empty, matched, degraded, 503, 403)", async () => {
		const scenarios: Array<{
			name: string;
			response: TranscribeWireResult;
			expectedKind: string;
		}> = [
			{
				name: "no_target_speech",
				response: {
					status: 200,
					text: JSON.stringify({
						text: "",
						path: "provider_stt_radient",
						speaker_isolation: {
							applied: true,
							mode: "voiceprint",
							outcome: "no_target_speech",
							degraded: false,
							background_words_filtered: 14,
						},
					}),
				},
				expectedKind: "filtered_empty",
			},
			{
				name: "insufficient_audio",
				response: {
					status: 200,
					text: JSON.stringify({
						text: "",
						path: "provider_stt_radient",
						speaker_isolation: {
							applied: true,
							mode: "voiceprint",
							outcome: "insufficient_audio",
							degraded: false,
							background_words_filtered: 0,
						},
					}),
				},
				expectedKind: "filtered_empty",
			},
			{
				name: "matched with background filtered",
				response: {
					status: 200,
					text: JSON.stringify({
						text: "ship it",
						path: "provider_stt_radient",
						speaker_isolation: {
							applied: true,
							mode: "voiceprint",
							outcome: "matched",
							degraded: false,
							background_words_filtered: 9,
						},
					}),
				},
				expectedKind: "transcript",
			},
			{
				name: "degraded_passthrough",
				response: {
					status: 200,
					text: JSON.stringify({
						text: "unfiltered draft",
						path: "provider_stt_radient",
						speaker_isolation: {
							applied: false,
							mode: "voiceprint",
							outcome: "degraded_passthrough",
							degraded: true,
							background_words_filtered: 0,
						},
					}),
				},
				expectedKind: "transcript",
			},
			{
				name: "503 isolation_unavailable",
				response: {
					status: 503,
					text: JSON.stringify({ code: "isolation_unavailable" }),
				},
				expectedKind: "failed",
			},
			{
				name: "403 personal_auth_required",
				response: {
					status: 403,
					text: JSON.stringify({ code: "personal_auth_required" }),
				},
				expectedKind: "failed",
			},
		];

		for (const scenario of scenarios) {
			const h = harness(async () => scenario.response);
			const outcome = await dictate(TAKE, h.deps);
			expect(outcome.kind, scenario.name).toBe(scenario.expectedKind);
			expect(h.order, scenario.name).toEqual(["transcribe"]);
		}
	});
});
