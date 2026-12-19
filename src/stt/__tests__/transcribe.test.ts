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

import { resetLocaleSource, setLocaleSource, t } from "@/i18n";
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
			sentence: STT_COPY.malformed,
		});
		expect(transcribeOutcome(200, JSON.stringify({ path: "p" }))).toEqual({
			kind: "failed",
			sentence: STT_COPY.malformed,
		});
		expect(
			transcribeOutcome(200, JSON.stringify({ text: 42, path: "p" })),
		).toEqual({ kind: "failed", sentence: STT_COPY.malformed });
	});

	it("prefers the daemon's own sentence for 413/422/402/503/500", () => {
		const body = (sentence: string) => JSON.stringify({ error: sentence });
		expect(transcribeOutcome(413, body("too big"))).toEqual({
			kind: "failed",
			sentence: "too big",
		});
		expect(transcribeOutcome(422, body("bad mime"))).toEqual({
			kind: "failed",
			sentence: "bad mime",
		});
		expect(transcribeOutcome(402, body("out of credit"))).toEqual({
			kind: "failed",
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
			sentence: "Voice input isn't available on this machine.",
		});
		expect(transcribeOutcome(410, body("Session expired"))).toEqual({
			kind: "failed",
			sentence: "Session expired",
		});
		expect(
			transcribeOutcome(410, JSON.stringify({ code: "session_expired" })),
		).toEqual({
			kind: "failed",
			sentence: STT_COPY.sessionExpired,
		});
		expect(transcribeOutcome(500, body("boom"))).toEqual({
			kind: "failed",
			sentence: "boom",
		});
	});

	it("falls back to app copy when a refusal body carries no sentence", () => {
		expect(transcribeOutcome(413, "")).toEqual({
			kind: "failed",
			sentence: STT_COPY.tooLarge,
		});
		expect(transcribeOutcome(422, "<html>")).toEqual({
			kind: "failed",
			sentence: STT_COPY.badAudio,
		});
		expect(transcribeOutcome(503, "{}")).toEqual({
			kind: "failed",
			sentence: STT_COPY.unavailable,
		});
		expect(transcribeOutcome(500, "")).toEqual({
			kind: "failed",
			sentence: STT_COPY.failed,
		});
	});

	it("never surfaces an upstream payload on a 502", () => {
		/* Even when the body carries a sentence, it is not shown — the design routes
		 * 502 to the retry sentence because the body is upstream text. */
		expect(
			transcribeOutcome(502, JSON.stringify({ error: "upstream said: 429" })),
		).toEqual({ kind: "failed", sentence: STT_COPY.retry });
		expect(transcribeOutcome(502, "gateway timeout")).toEqual({
			kind: "failed",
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

	it("attaches a visible pre-insertion degradedWarning on degraded_passthrough when degraded_reason is absent", () => {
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
			degradedWarning:
				"Voice Lock couldn’t verify — inserted without filtering",
		});
		expect(
			outcome.kind === "transcript" &&
				outcome.speakerIsolation !== undefined &&
				"degradedReason" in outcome.speakerIsolation,
		).toBe(false);
	});

	it("maps validated degraded_reason tokens to calm non-empty degradedWarning copy (S-4, S-5)", () => {
		const cases: Array<[string, string]> = [
			[
				"insufficient_audio",
				t("mobile.composer_input.voice.degraded_short_clip"),
			],
			[
				"low_confidence_short_audio",
				t("mobile.composer_input.voice.degraded_short_clip"),
			],
			[
				"profile_not_found",
				t("mobile.composer_input.voice.degraded_not_ready"),
			],
			[
				"profile_recalibration_required",
				t("mobile.composer_input.voice.degraded_not_ready"),
			],
			[
				"personal_auth_required",
				t("mobile.composer_input.voice.degraded_not_ready"),
			],
			["consent_required", t("mobile.composer_input.voice.degraded_not_ready")],
			[
				"verifier_unavailable",
				t("mobile.composer_input.voice.degraded_unverified"),
			],
			[
				"future_reason_42",
				t("mobile.composer_input.voice.degraded_unverified"),
			],
		];
		for (const [degradedReason, expectedWarning] of cases) {
			const outcome = transcribeOutcome(
				200,
				JSON.stringify({
					text: "ship it",
					path: "provider_stt_radient",
					speaker_isolation: {
						applied: false,
						mode: "voiceprint",
						outcome: "degraded_passthrough",
						degraded: true,
						degraded_reason: degradedReason,
						background_words_filtered: 0,
					},
				}),
			);
			expect(outcome, degradedReason).toEqual({
				kind: "transcript",
				text: "ship it",
				path: "provider_stt_radient",
				speakerIsolation: {
					applied: false,
					mode: "voiceprint",
					outcome: "degraded_passthrough",
					degraded: true,
					backgroundWordsFiltered: 0,
					degradedReason,
				},
				degradedWarning: expectedWarning,
			});
			expect(
				outcome.kind === "transcript" &&
					outcome.degradedWarning !== undefined &&
					outcome.degradedWarning.length > 0,
				degradedReason,
			).toBe(true);
			expect(
				outcome.kind === "transcript" ? outcome.degradedWarning : undefined,
				degradedReason,
			).not.toContain(degradedReason);
		}
	});

	it("accepts a 64-char snake_case degraded_reason and drops malformed tokens without reflecting them (S-5)", () => {
		const maxValid = "a".repeat(64);
		const validOutcome = transcribeOutcome(
			200,
			JSON.stringify({
				text: "boundary",
				path: "provider_stt_radient",
				speaker_isolation: {
					applied: false,
					mode: "voiceprint",
					outcome: "degraded_passthrough",
					degraded: true,
					degraded_reason: maxValid,
					background_words_filtered: 0,
				},
			}),
		);
		expect(validOutcome).toEqual({
			kind: "transcript",
			text: "boundary",
			path: "provider_stt_radient",
			speakerIsolation: {
				applied: false,
				mode: "voiceprint",
				outcome: "degraded_passthrough",
				degraded: true,
				backgroundWordsFiltered: 0,
				degradedReason: maxValid,
			},
			degradedWarning: t("mobile.composer_input.voice.degraded_unverified"),
		});

		const malformedReasons: unknown[] = [
			"",
			"a".repeat(65),
			"Insufficient_Audio",
			"insufficient-audio",
			"insufficient audio",
			"<script>alert(1)</script>",
			"verifier_unavailable\nignored",
			42,
			null,
			{ token: "insufficient_audio" },
			["insufficient_audio"],
		];
		for (const badReason of malformedReasons) {
			const outcome = transcribeOutcome(
				200,
				JSON.stringify({
					text: "still inserted with default notice",
					path: "provider_stt_radient",
					speaker_isolation: {
						applied: false,
						mode: "voiceprint",
						outcome: "degraded_passthrough",
						degraded: true,
						degraded_reason: badReason,
						background_words_filtered: 0,
					},
				}),
			);
			expect(outcome, JSON.stringify(badReason)).toEqual({
				kind: "transcript",
				text: "still inserted with default notice",
				path: "provider_stt_radient",
				speakerIsolation: {
					applied: false,
					mode: "voiceprint",
					outcome: "degraded_passthrough",
					degraded: true,
					backgroundWordsFiltered: 0,
				},
				degradedWarning: t("mobile.composer_input.voice.degraded_unverified"),
			});
			expect(
				outcome.kind === "transcript" &&
					outcome.speakerIsolation !== undefined &&
					"degradedReason" in outcome.speakerIsolation,
				JSON.stringify(badReason),
			).toBe(false);
		}
	});

	it("ignores degraded_reason when degraded is false", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({
				text: "verified clip",
				path: "provider_stt_radient",
				speaker_isolation: {
					applied: true,
					mode: "voiceprint",
					outcome: "matched",
					degraded: false,
					degraded_reason: "insufficient_audio",
					background_words_filtered: 2,
				},
			}),
		);
		expect(outcome).toEqual({
			kind: "transcript",
			text: "verified clip",
			path: "provider_stt_radient",
			speakerIsolation: {
				applied: true,
				mode: "voiceprint",
				outcome: "matched",
				degraded: false,
				backgroundWordsFiltered: 2,
			},
		});
		expect(
			outcome.kind === "transcript" &&
				outcome.speakerIsolation !== undefined &&
				"degradedReason" in outcome.speakerIsolation,
		).toBe(false);
	});

	it("preserves backgroundWordsFiltered > 0 on degraded_passthrough", () => {
		const outcome = transcribeOutcome(
			200,
			JSON.stringify({
				text: "short command",
				path: "provider_stt_radient",
				speaker_isolation: {
					applied: false,
					mode: "voiceprint",
					outcome: "degraded_passthrough",
					degraded: true,
					degraded_reason: "low_confidence_short_audio",
					background_words_filtered: 6,
				},
			}),
		);
		expect(outcome).toEqual({
			kind: "transcript",
			text: "short command",
			path: "provider_stt_radient",
			speakerIsolation: {
				applied: false,
				mode: "voiceprint",
				outcome: "degraded_passthrough",
				degraded: true,
				backgroundWordsFiltered: 6,
				degradedReason: "low_confidence_short_audio",
			},
			degradedWarning: t("mobile.composer_input.voice.degraded_short_clip"),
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
			{
				applied: false,
				mode: "voiceprint",
				outcome: "degraded_passthrough",
				degraded: "true",
				degraded_reason: "audio_too_short",
			},
			{
				applied: false,
				mode: "voiceprint",
				outcome: "degraded_passthrough",
				degraded: 1,
				degraded_reason: "audio_too_short",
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
				code: "isolation_unacknowledged",
				sentence: STT_COPY.isolationUnacknowledged,
			});
		}
	});

	it("resolves degradedWarning from the active locale at call time", () => {
		setLocaleSource(() => "fr");
		try {
			const cases: Array<[string | undefined, string]> = [
				[
					"low_confidence_short_audio",
					t("mobile.composer_input.voice.degraded_short_clip"),
				],
				[
					"profile_not_found",
					t("mobile.composer_input.voice.degraded_not_ready"),
				],
				[
					"verifier_unavailable",
					t("mobile.composer_input.voice.degraded_unverified"),
				],
				[undefined, t("mobile.composer_input.voice.degraded_unverified")],
			];
			for (const [degradedReason, expected] of cases) {
				const outcome = transcribeOutcome(
					200,
					JSON.stringify({
						text: "bonjour",
						path: "provider_stt_radient",
						speaker_isolation: {
							applied: false,
							mode: "voiceprint",
							outcome: "degraded_passthrough",
							degraded: true,
							...(degradedReason !== undefined
								? { degraded_reason: degradedReason }
								: {}),
							background_words_filtered: 0,
						},
					}),
				);
				expect(
					outcome.kind === "transcript" ? outcome.degradedWarning : undefined,
					degradedReason ?? "absent",
				).toBe(expected);
				expect(expected).toContain("inséré sans");
			}
		} finally {
			resetLocaleSource();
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
			code: "personal_auth_required",
			sentence: STT_COPY.personalAuthRequired,
		});
	});
});
