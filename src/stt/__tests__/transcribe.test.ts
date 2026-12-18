// biome-ignore-all lint/style/noNonNullAssertion: the assertions are the guard —
// a fixture whose shape is asserted then indexed is exactly what a test is for.
/**
 * Each `POST /api/transcribe` status mapped to its sentence.
 *
 * The two rules that matter: the daemon's own sentence is preferred where it
 * exists (so a rewrite on the relay side is not fought by a second copy here), and
 * `502` never surfaces the upstream body — it is routed to the app's retry
 * sentence. A malformed success is refused, never coerced to `""`.
 */

import { describe, expect, it } from "vitest";

import { STT_COPY, transcribeOutcome } from "@/stt/transcribe";

describe("transcribeOutcome", () => {
	it("reads a success into text and the returned path", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({
				text: "hello there",
				provider: "radient",
				model: "whisper-1",
				path: "provider_stt_radient",
			}),
		);
		expect(outcome).toEqual({
			kind: "transcript",
			text: "hello there",
			path: "provider_stt_radient",
		});
	});

	it("reads an absent path as empty, so the caller stores absence", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({ text: "hi", provider: "radient", path: null }),
		);
		expect(outcome).toEqual({ kind: "transcript", text: "hi", path: "" });
	});

	it("answers a blank transcript with the empty arm", () => {
		expect(
			transcribeOutcome(200, JSON.stringify({ text: "", path: "p" })),
		).toEqual({ kind: "empty" });
		expect(
			transcribeOutcome(200, JSON.stringify({ text: "   ", path: "p" })),
		).toEqual({ kind: "empty" });
	});

	it("refuses a malformed success instead of coercing it to ''", () => {
		expect(transcribeOutcome(200, "not json")).toEqual({
			kind: "failed",
			retryable: true,
			sentence: STT_COPY.malformed,
		});
		expect(transcribeOutcome(200, JSON.stringify({ path: "p" }))).toEqual({
			kind: "failed",
			retryable: true,
			sentence: STT_COPY.malformed,
		});
		expect(
			transcribeOutcome(200, JSON.stringify({ text: 42, path: "p" })),
		).toEqual({
			kind: "failed",
			sentence: STT_COPY.malformed,
			retryable: true,
		});
	});

	it("prefers the daemon's own sentence for 413/422/402/503/500", () => {
		const body = (sentence: string) => JSON.stringify({ error: sentence });
		expect(transcribeOutcome(413, body("too big"))).toEqual({
			kind: "failed",
			retryable: false,
			sentence: "too big",
		});
		expect(transcribeOutcome(422, body("bad mime"))).toEqual({
			kind: "failed",
			retryable: false,
			sentence: "bad mime",
		});
		expect(transcribeOutcome(402, body("out of credit"))).toEqual({
			kind: "failed",
			retryable: false,
			sentence: "out of credit",
		});
		expect(
			transcribeOutcome(
				503,
				JSON.stringify({
					error: "Voice input isn't available on this machine.",
					code: "stt_unavailable",
				}),
			),
		).toEqual({
			kind: "failed",
			retryable: false,
			sentence: "Voice input isn't available on this machine.",
		});
		expect(transcribeOutcome(500, body("boom"))).toEqual({
			kind: "failed",
			retryable: true,
			sentence: "boom",
		});
	});

	it("falls back to app copy when a refusal body carries no sentence", () => {
		expect(transcribeOutcome(413, "")).toEqual({
			kind: "failed",
			retryable: false,
			sentence: STT_COPY.tooLarge,
		});
		expect(transcribeOutcome(422, "<html>")).toEqual({
			kind: "failed",
			retryable: false,
			sentence: STT_COPY.badAudio,
		});
		expect(transcribeOutcome(503, "{}")).toEqual({
			kind: "failed",
			retryable: false,
			sentence: STT_COPY.unavailable,
		});
		expect(transcribeOutcome(500, "")).toEqual({
			kind: "failed",
			retryable: true,
			sentence: STT_COPY.failed,
		});
	});

	it("never surfaces an upstream payload on a 502", () => {
		/* Even when the body carries a sentence, it is not shown — the design routes
		 * 502 to the retry sentence because the body is upstream text. */
		expect(
			transcribeOutcome(502, JSON.stringify({ error: "upstream said: 429" })),
		).toEqual({ kind: "failed", sentence: STT_COPY.retry, retryable: true });
		expect(transcribeOutcome(502, "gateway timeout")).toEqual({
			kind: "failed",
			retryable: true,
			sentence: STT_COPY.retry,
		});
	});
});

describe("Voice Lock speaker_isolation parsing and fail-closed errors", () => {
	it("treats no_target_speech as a clean terminal filtered_empty outcome, never an error", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({
				text: "",
				provider: "elevenlabs",
				model: "scribe_v3",
				path: "provider_stt_radient",
				speaker_isolation: {
					applied: true,
					mode: "voiceprint",
					outcome: "no_target_speech",
					degraded: false,
					background_words_filtered: 22,
				},
			}),
		);
		expect(outcome).toEqual({
			kind: "filtered_empty",
			reason: "no_target_speech",
			sentence: "Only background speech detected",
			backgroundWordsFiltered: 22,
		});
	});

	it("never inserts text on no_target_speech even if a server echoed non-empty text", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({
				text: "leaked bystander words",
				path: "provider_stt_radient",
				speaker_isolation: {
					applied: true,
					mode: "voiceprint",
					outcome: "no_target_speech",
					degraded: false,
					background_words_filtered: 3,
				},
			}),
		);
		expect(outcome).toEqual({
			kind: "filtered_empty",
			reason: "no_target_speech",
			sentence: STT_COPY.noTargetSpeech,
			backgroundWordsFiltered: 3,
		});
	});

	it("treats insufficient_audio cleanly without erroring", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({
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
		);
		expect(outcome).toEqual({
			kind: "filtered_empty",
			reason: "insufficient_audio",
			sentence: "Speech too short to verify voice",
			backgroundWordsFiltered: 0,
		});
	});

	it("parses matched transcript with background_words_filtered metadata", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({
				text: "Open the settings panel.",
				provider: "elevenlabs",
				model: "scribe_v3",
				path: "provider_stt_radient",
				speaker_isolation: {
					applied: true,
					mode: "voiceprint",
					outcome: "matched",
					degraded: false,
					background_words_filtered: 17,
				},
			}),
		);
		expect(outcome).toEqual({
			kind: "transcript",
			text: "Open the settings panel.",
			path: "provider_stt_radient",
			speakerIsolation: {
				applied: true,
				mode: "voiceprint",
				outcome: "matched",
				degraded: false,
				backgroundWordsFiltered: 17,
			},
		});
	});

	it("accepts first_speaker matched transcripts cleanly", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({
				text: "check deployment",
				path: "provider_stt_elevenlabs",
				speaker_isolation: {
					applied: true,
					mode: "first_speaker",
					outcome: "matched",
					degraded: false,
					background_words_filtered: 5,
				},
			}),
		);
		expect(outcome).toEqual({
			kind: "transcript",
			text: "check deployment",
			path: "provider_stt_elevenlabs",
			speakerIsolation: {
				applied: true,
				mode: "first_speaker",
				outcome: "matched",
				degraded: false,
				backgroundWordsFiltered: 5,
			},
		});
	});

	it("attaches a visible pre-insertion degradedWarning on degraded_passthrough", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({
				text: "deploy the fix",
				path: "provider_stt_radient",
				speaker_isolation: {
					applied: false,
					mode: "voiceprint",
					outcome: "degraded_passthrough",
					degraded: true,
					background_words_filtered: 0,
				},
			}),
		);
		expect(outcome).toEqual({
			kind: "transcript",
			text: "deploy the fix",
			path: "provider_stt_radient",
			speakerIsolation: {
				applied: false,
				mode: "voiceprint",
				outcome: "degraded_passthrough",
				degraded: true,
				backgroundWordsFiltered: 0,
			},
			degradedWarning: "Voice Lock unavailable — unfiltered dictation",
		});
	});

	it("returns empty on degraded_passthrough when text is blank", () => {
		expect(
			transcribeOutcome(
				200,
				JSON.stringify({
					text: "   ",
					path: "provider_stt_radient",
					speaker_isolation: {
						applied: false,
						mode: "voiceprint",
						outcome: "degraded_passthrough",
						degraded: true,
					},
				}),
			),
		).toEqual({ kind: "empty" });
	});

	it("fails closed on malformed or contradictory speaker_isolation metadata", () => {
		const badPayloads = [
			// Non-boolean flags (truthy coercion must be refused)
			{
				applied: "true",
				mode: "voiceprint",
				outcome: "matched",
				degraded: false,
			},
			// Contradictory applied + degraded
			{ applied: true, mode: "voiceprint", outcome: "matched", degraded: true },
			// Voiceprint unapplied and non-degraded
			{
				applied: false,
				mode: "voiceprint",
				outcome: "matched",
				degraded: false,
			},
			// Unknown outcome under applied voiceprint
			{
				applied: true,
				mode: "voiceprint",
				outcome: "bypassed",
				degraded: false,
			},
			// Mode none claiming applied=true
			{ applied: true, mode: "none", outcome: "matched", degraded: false },
			// Missing required fields
			{ applied: true, degraded: false },
			// Primitive instead of object
			"voiceprint",
		];
		for (const speaker_isolation of badPayloads) {
			expect(
				transcribeOutcome(
					200,
					JSON.stringify({
						text: "unverified text that must not insert",
						path: "provider_stt_radient",
						speaker_isolation,
					}),
				),
			).toEqual({
				kind: "failed",
				retryable: false,
				code: "isolation_unacknowledged",
				sentence: STT_COPY.isolationUnacknowledged,
			});
		}
	});

	it("fails closed on 503 isolation_unavailable with clear actionable copy", () => {
		expect(
			transcribeOutcome(
				503,
				JSON.stringify({
					code: "isolation_unavailable",
					error: "upstream voiceprint service timed out",
				}),
			),
		).toEqual({
			kind: "failed",
			retryable: true,
			code: "isolation_unavailable",
			sentence: STT_COPY.isolationUnavailable,
		});
	});

	it("fails closed on 403 personal_auth_required with clear actionable copy", () => {
		expect(
			transcribeOutcome(
				403,
				JSON.stringify({
					error_code: "personal_auth_required",
					error: "API keys cannot access biometric voice profiles",
				}),
			),
		).toEqual({
			kind: "failed",
			retryable: false,
			code: "personal_auth_required",
			sentence: STT_COPY.personalAuthRequired,
		});
	});

	it("maps structured Voice Lock 400/404/409/502 codes to actionable copy", () => {
		const cases = [
			[404, "voice_profile_not_found", STT_COPY.profileNotFound],
			[
				409,
				"voice_profile_recalibration_required",
				STT_COPY.profileRecalibrationRequired,
			],
			[400, "audio_duration_exceeded", STT_COPY.audioDurationExceeded],
			[
				400,
				"speaker_isolation_unsupported_provider",
				STT_COPY.unsupportedProvider,
			],
			[400, "speaker_isolation_unsupported_model", STT_COPY.unsupportedModel],
			[502, "isolation_unacknowledged", STT_COPY.isolationUnacknowledged],
		] as const;
		for (const [status, code, sentence] of cases) {
			expect(
				transcribeOutcome(status, JSON.stringify({ code, error: "raw" })),
			).toEqual({
				kind: "failed",
				retryable: false,
				code,
				sentence,
			});
		}
	});

	it("reads nested FastAPI detail.error_code envelopes on Voice Lock refusals", () => {
		expect(
			transcribeOutcome(
				403,
				JSON.stringify({
					detail: { error_code: "personal_auth_required" },
				}),
			),
		).toEqual({
			kind: "failed",
			retryable: false,
			code: "personal_auth_required",
			sentence: STT_COPY.personalAuthRequired,
		});
	});
});

describe("which failures can be retried from the held take", () => {
	const retryable = (status: number, body: string): boolean | undefined => {
		const outcome = transcribeOutcome(status, body);
		return outcome.kind === "failed" ? outcome.retryable : undefined;
	};
	const code = (c: string) => JSON.stringify({ code: c });

	it("retries a transient fault: 500, 502, an unknown status, a malformed 200, isolation_unavailable", () => {
		expect(retryable(500, "")).toBe(true);
		expect(retryable(500, JSON.stringify({ error: "boom" }))).toBe(true);
		expect(retryable(502, "gateway timeout")).toBe(true);
		expect(retryable(504, "")).toBe(true);
		expect(retryable(418, "{}")).toBe(true);
		expect(retryable(200, "not json")).toBe(true);
		expect(retryable(200, JSON.stringify({ text: 42 }))).toBe(true);
		expect(retryable(503, code("isolation_unavailable"))).toBe(true);
	});

	it("never retries a refusal a re-send would repeat: 413, 422, 402, 403, plain 503", () => {
		expect(retryable(413, "")).toBe(false);
		expect(retryable(422, "")).toBe(false);
		expect(retryable(402, "")).toBe(false);
		expect(retryable(403, "")).toBe(false);
		expect(retryable(403, code("personal_auth_required"))).toBe(false);
		expect(retryable(503, "{}")).toBe(false);
		expect(retryable(503, JSON.stringify({ error: "not set up" }))).toBe(false);
	});

	it("never retries a set-up or consent state: every other Voice Lock code", () => {
		for (const c of [
			"isolation_unacknowledged",
			"voice_profile_not_found",
			"voice_profile_recalibration_required",
			"audio_duration_exceeded",
			"speaker_isolation_unsupported_provider",
			"speaker_isolation_unsupported_model",
		])
			expect(retryable(400, code(c)), c).toBe(false);
		expect(retryable(502, code("isolation_unacknowledged"))).toBe(false);
	});
});
