/**
 * `POST /api/transcribe`'s answer, read into the app's outcome vocabulary.
 *
 * The daemon has its own sentence for each refusal (contract §4.10) and the design
 * says to show it: "the daemon's own sentence for 402/413/422/503; a retry sentence
 * for 502/transport" (design §2.5). So this module prefers the body's `error`
 * string and falls back to the app's copy only when the body carries none — the
 * relay rewrites its prose, and pinning our own copy of a sentence it owns would
 * describe the state two ways as soon as it changes.
 *
 * Two rules it must not break:
 *
 * - **Never surface a raw upstream payload.** A `502` is "everything else
 *   upstream", and its body may be the provider's transport text; the design
 *   routes it to OUR retry sentence rather than the daemon's. The daemon scrubs
 *   upstream bodies at the client, and this is the second seatbelt.
 * - **A malformed success is refused, not coerced.** A `200` whose body is not
 *   JSON, or whose `text` is not a string, is `failed` — never `""`. Coercing it
 *   would append silence to the draft and report success.
 *
 * `401` is deliberately absent: it is the shared reload rule, raised by the relay
 * transport as a `RelayError` before any status ever reaches this function (see
 * `relay/http.ts`), so a caller applies it once rather than a second time here.
 *
 * No React, no network.
 */

/** The copy this module owns. The daemon's own sentences arrive in the body and
 *  are preferred; these are only the fallbacks for a body that carries none,
 *  plus the canonical Voice Lock client-side outcome and fail-closed copy
 *  (RFC §5.3, §10.1). */
export const STT_COPY = {
	/** 502 / a transport failure: the design's own retry sentence. */
	retry: "Couldn’t transcribe that. Try again.",
	/** 413 fallback, matching the daemon's `STT_MAX_UPLOAD_BYTES` sentence. */
	tooLarge: "Recording is too large — the limit is 20 MB. Try a shorter clip.",
	/** 422 fallback for a missing/empty part or a mime outside the allowlist. */
	badAudio: "That recording could not be read. Try again.",
	/** 503 fallback; the mic is hidden in that state, so this is the race answer. */
	unavailable: "Voice input isn’t available on this machine.",
	/** 500 fallback. */
	failed: "Voice input failed unexpectedly.",
	/** A 200 the client refuses to believe (not JSON, or no `text`). */
	malformed: "Voice input returned an answer this app could not read.",
	/** Voice Lock verified empty outcome: only bystander speech was heard. */
	noTargetSpeech: "Only background speech detected",
	/** Voice Lock verified abstention: speech too short (< 0.4s) to verify. */
	insufficientAudio: "Speech too short to verify voice",
	/** Voice Lock subtle hint when background words were filtered out. */
	ignoredBackground: "Ignored background speech",
	/** Voice Lock calm notice when a short clip was inserted without verification. */
	degradedShortClip: "Short clip — inserted without Voice Lock",
	/** Voice Lock calm notice when profile/auth/consent isn’t ready and text was inserted unfiltered. */
	degradedNotReady: "Voice Lock isn’t ready — inserted without filtering",
	/** Voice Lock visible warning banner shown BEFORE inserting degraded text
	 *  when verification couldn’t complete or the reason is unknown. */
	degradedWarning: "Voice Lock couldn’t verify — inserted without filtering",
	/** 503 `isolation_unavailable`: strict fail-closed refusal (RFC §10.1). */
	isolationUnavailable:
		"Voice Lock is temporarily unavailable, so no unfiltered dictation was inserted. Try again, or check Voice Lock settings on your computer.",
	/** 502/malformed `isolation_unacknowledged`: missing or contradictory metadata. */
	isolationUnacknowledged:
		"Voice Lock could not verify speaker filtering on this response. Check Voice Lock settings or update Local Operator on your computer.",
	/** 403 `personal_auth_required`: org/API-key credential rejected for voiceprint. */
	personalAuthRequired:
		"Voice Lock requires a personal Radient sign-in. Sign in to Radient on your computer, or switch Voice Lock mode.",
	/** 404 `voice_profile_not_found`: no enrolled voice profile on the account. */
	profileNotFound:
		"Voice Lock needs a calibrated voice profile. Calibrate your voice in Settings on your computer, or switch Voice Lock mode.",
	/** 409 `voice_profile_recalibration_required`: model upgrade invalidated vectors. */
	profileRecalibrationRequired:
		"Your Voice Lock profile needs recalibration on your computer before voice input can run.",
	/** 400 `audio_duration_exceeded`: clip exceeded the 600s Voice Lock cap. */
	audioDurationExceeded:
		"Recording exceeds the 10-minute Voice Lock limit. Try a shorter clip.",
	/** 400 `speaker_isolation_unsupported_provider`: non-ElevenLabs provider pinned. */
	unsupportedProvider:
		"Voice Lock isn’t supported by the configured speech provider. Check Voice Lock settings on your computer.",
	/** 400 `speaker_isolation_unsupported_model`: non-diarizing model pinned. */
	unsupportedModel:
		"Voice Lock isn’t supported by the configured speech model. Check Voice Lock settings on your computer.",
} as const;

export type SpeakerIsolationOutcome =
	| "matched"
	| "no_target_speech"
	| "insufficient_audio"
	| "degraded_passthrough";

/** Verified wire representation of `/api/transcribe`'s `speaker_isolation` block. */
export interface SpeakerIsolationMetadata {
	applied: boolean;
	mode: string;
	outcome: SpeakerIsolationOutcome;
	degraded: boolean;
	backgroundWordsFiltered: number;
	/** Validated snake_case machine token explaining why `degraded` is true
	 *  (e.g. `insufficient_audio`, `verifier_unavailable`). Omitted when not
	 *  degraded or when the wire token fails strict validation (S-5). */
	degradedReason?: string;
}

export type FilteredEmptyReason = "no_target_speech" | "insufficient_audio";

export type VoiceLockErrorCode =
	| "isolation_unavailable"
	| "isolation_unacknowledged"
	| "personal_auth_required"
	| "voice_profile_not_found"
	| "voice_profile_recalibration_required"
	| "audio_duration_exceeded"
	| "speaker_isolation_unsupported_provider"
	| "speaker_isolation_unsupported_model";

export type TranscribeOutcome =
	| {
			kind: "transcript";
			text: string;
			path: string;
			/** Present only when the response carried `speaker_isolation` metadata. */
			speakerIsolation?: SpeakerIsolationMetadata;
			/** Present ONLY on attended `degraded_passthrough`; the composer MUST
			 *  surface this visible warning banner before inserting `text` (RFC §10.1). */
			degradedWarning?: string;
	  }
	/** A landed but blank transcript: the design's one non-alarming sentence. */
	| { kind: "empty" }
	/** A verified terminal empty outcome from Voice Lock (`no_target_speech` or
	 *  `insufficient_audio`): never an error, never triggers fallback or retry,
	 *  and the local recording is still discarded cleanly (RFC §5.3, §10.1). */
	| {
			kind: "filtered_empty";
			reason: FilteredEmptyReason;
			sentence: string;
			backgroundWordsFiltered: number;
	  }
	/** Any refusal, already carrying the sentence to show. `code` is set for
	 *  recognized Voice Lock fail-closed errors so callers can distinguish them
	 *  without silently falling back. */
	| { kind: "failed"; sentence: string; code?: VoiceLockErrorCode };

const VOICE_LOCK_ERROR_COPY: Record<VoiceLockErrorCode, string> = {
	isolation_unavailable: STT_COPY.isolationUnavailable,
	isolation_unacknowledged: STT_COPY.isolationUnacknowledged,
	personal_auth_required: STT_COPY.personalAuthRequired,
	voice_profile_not_found: STT_COPY.profileNotFound,
	voice_profile_recalibration_required: STT_COPY.profileRecalibrationRequired,
	audio_duration_exceeded: STT_COPY.audioDurationExceeded,
	speaker_isolation_unsupported_provider: STT_COPY.unsupportedProvider,
	speaker_isolation_unsupported_model: STT_COPY.unsupportedModel,
};

function isVoiceLockErrorCode(
	value: string | null,
): value is VoiceLockErrorCode {
	return value !== null && Object.hasOwn(VOICE_LOCK_ERROR_COPY, value);
}

function nonEmptyString(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** Pull both the daemon's human `error` sentence and machine `code`/`error_code`
 *  off a refusal body. Never throws on non-JSON bodies. */
function serverErrorInfo(bodyText: string): {
	sentence: string | null;
	code: string | null;
} {
	try {
		const parsed: unknown = JSON.parse(bodyText);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
			return { sentence: null, code: null };
		const record = parsed as Record<string, unknown>;
		const rawError = record.error;
		const sentence =
			typeof rawError === "string" && rawError.trim() !== "" ? rawError : null;
		let code = nonEmptyString(record.code) ?? nonEmptyString(record.error_code);
		if (code === null) {
			for (const containerKey of ["detail", "error"] as const) {
				const nested = record[containerKey];
				if (
					typeof nested === "object" &&
					nested !== null &&
					!Array.isArray(nested)
				) {
					const nestedRecord = nested as Record<string, unknown>;
					code =
						nonEmptyString(nestedRecord.code) ??
						nonEmptyString(nestedRecord.error_code);
					if (code !== null) break;
				}
			}
		}
		return { sentence, code };
	} catch {
		/* A non-JSON error body means "no more than the status" (contract §2.1). */
		return { sentence: null, code: null };
	}
}

interface RawSpeakerIsolation {
	applied: boolean;
	mode: string;
	outcome: string;
	degraded: boolean;
	backgroundWordsFiltered: number;
	degradedReason?: string;
}

/** Strict allowlist for wire `degraded_reason` tokens (S-5): snake_case machine
 *  identifiers up to 64 chars only so arbitrary upstream strings are never
 *  stored or reflected into UI copy. */
const DEGRADED_REASON_PATTERN = /^[a-z0-9_]{1,64}$/;

/** Map a validated `degraded_reason` token to calm, user-facing notice copy.
 *  Never reflects raw upstream tokens (S-5) and ALWAYS returns a non-empty
 *  string so every `degraded_passthrough` enters the pre-insertion warning
 *  path before transcript insertion (S-4). */
function degradedWarningForReason(reason: string | undefined): string {
	switch (reason) {
		case "insufficient_audio":
		case "low_confidence_short_audio":
			return STT_COPY.degradedShortClip;
		case "profile_not_found":
		case "profile_recalibration_required":
		case "personal_auth_required":
		case "consent_required":
			return STT_COPY.degradedNotReady;
		default:
			return STT_COPY.degradedWarning;
	}
}

/** Strict parser for `speaker_isolation` metadata (mirrors `voice_lock.py`).
 *  Security-critical flags (`applied`, `degraded`) require exact booleans — no
 *  truthy coercion — so malformed or spoofed metadata fails closed. */
function parseRawSpeakerIsolation(raw: unknown): RawSpeakerIsolation | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		return null;
	const record = raw as Record<string, unknown>;
	if (typeof record.applied !== "boolean") return null;
	if (typeof record.degraded !== "boolean") return null;
	const mode = nonEmptyString(record.mode);
	const outcome = nonEmptyString(record.outcome);
	if (mode === null || outcome === null) return null;
	const filteredRaw = record.background_words_filtered;
	const backgroundWordsFiltered =
		typeof filteredRaw === "number" &&
		Number.isInteger(filteredRaw) &&
		filteredRaw >= 0
			? filteredRaw
			: 0;
	const rawReason = record.degraded_reason;
	const degradedReason =
		record.degraded === true &&
		typeof rawReason === "string" &&
		DEGRADED_REASON_PATTERN.test(rawReason)
			? rawReason
			: undefined;
	return {
		applied: record.applied,
		mode,
		outcome,
		degraded: record.degraded,
		backgroundWordsFiltered,
		...(degradedReason !== undefined ? { degradedReason } : {}),
	};
}

function unacknowledgedFailure(): TranscribeOutcome {
	return {
		kind: "failed",
		code: "isolation_unacknowledged",
		sentence: STT_COPY.isolationUnacknowledged,
	};
}

/** A successful body, in the shape contract §4.10 + RFC §5.3/§10.1 name.
 *  `path` is OMITTED when empty so the caller stores absence rather than `""`. */
function successOutcome(bodyText: string): TranscribeOutcome {
	let parsed: unknown;
	try {
		parsed = JSON.parse(bodyText);
	} catch {
		return { kind: "failed", sentence: STT_COPY.malformed };
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return { kind: "failed", sentence: STT_COPY.malformed };
	}
	const record = parsed as Record<string, unknown>;
	const text = record.text;
	if (typeof text !== "string") {
		return { kind: "failed", sentence: STT_COPY.malformed };
	}
	const rawPath = record.path;
	/* The token that ACTUALLY ran, stored as returned — never re-derived from the
	 * capability. An absent/blank path reads as `""` here and the caller stores it
	 * as absence (no `input_path`), never as an empty string on the wire. */
	const path = typeof rawPath === "string" ? rawPath.trim() : "";
	const rawIsolation = record.speaker_isolation;

	/* Standard non-Voice-Lock response: preserve the exact existing shape. */
	if (rawIsolation === undefined || rawIsolation === null) {
		if (text.trim() === "") return { kind: "empty" };
		return { kind: "transcript", text, path };
	}

	const isolation = parseRawSpeakerIsolation(rawIsolation);
	if (isolation === null) return unacknowledgedFailure();

	/* Explicit off/none passthrough echoed by a server: treat as plain STT. */
	if (
		(isolation.mode === "none" || isolation.mode === "off") &&
		isolation.applied === false &&
		isolation.degraded === false
	) {
		if (text.trim() === "") return { kind: "empty" };
		return { kind: "transcript", text, path };
	}

	/* Verified speaker isolation (applied === true && degraded === false). */
	if (
		isolation.applied === true &&
		isolation.degraded === false &&
		(isolation.mode === "voiceprint" || isolation.mode === "first_speaker")
	) {
		if (isolation.outcome === "no_target_speech") {
			return {
				kind: "filtered_empty",
				reason: "no_target_speech",
				sentence: STT_COPY.noTargetSpeech,
				backgroundWordsFiltered: isolation.backgroundWordsFiltered,
			};
		}
		if (isolation.outcome === "insufficient_audio") {
			return {
				kind: "filtered_empty",
				reason: "insufficient_audio",
				sentence: STT_COPY.insufficientAudio,
				backgroundWordsFiltered: isolation.backgroundWordsFiltered,
			};
		}
		if (isolation.outcome === "matched") {
			if (text.trim() === "") {
				if (
					isolation.mode === "voiceprint" ||
					isolation.backgroundWordsFiltered > 0
				) {
					return {
						kind: "filtered_empty",
						reason: "no_target_speech",
						sentence: STT_COPY.noTargetSpeech,
						backgroundWordsFiltered: isolation.backgroundWordsFiltered,
					};
				}
				return { kind: "empty" };
			}
			return {
				kind: "transcript",
				text,
				path,
				speakerIsolation: {
					applied: true,
					mode: isolation.mode,
					outcome: "matched",
					degraded: false,
					backgroundWordsFiltered: isolation.backgroundWordsFiltered,
				},
			};
		}
		return unacknowledgedFailure();
	}

	/* Explicit attended degraded passthrough (applied === false && degraded === true). */
	if (
		isolation.applied === false &&
		isolation.degraded === true &&
		isolation.mode === "voiceprint" &&
		isolation.outcome === "degraded_passthrough"
	) {
		if (text.trim() === "") return { kind: "empty" };
		return {
			kind: "transcript",
			text,
			path,
			speakerIsolation: {
				applied: false,
				mode: isolation.mode,
				outcome: "degraded_passthrough",
				degraded: true,
				backgroundWordsFiltered: isolation.backgroundWordsFiltered,
				...(isolation.degradedReason !== undefined
					? { degradedReason: isolation.degradedReason }
					: {}),
			},
			degradedWarning: degradedWarningForReason(isolation.degradedReason),
		};
	}

	/* Any contradictory flag combination fails closed (RFC §10.1). */
	return unacknowledgedFailure();
}

/**
 * Map one transcribe response to an outcome. `status` is the HTTP status and
 * `bodyText` is the raw body; nothing else is needed, so the whole mapping is
 * table-testable without a socket.
 */
export function transcribeOutcome(
	status: number,
	bodyText: string,
): TranscribeOutcome {
	if (status === 200) return successOutcome(bodyText);
	const { sentence, code } = serverErrorInfo(bodyText);

	/* Recognized Voice Lock machine codes ALWAYS resolve to clear, actionable,
	 * fail-closed copy (never raw upstream text, never silent fallback). */
	if (isVoiceLockErrorCode(code)) {
		return {
			kind: "failed",
			code,
			sentence: VOICE_LOCK_ERROR_COPY[code],
		};
	}

	switch (status) {
		case 413:
			return { kind: "failed", sentence: sentence ?? STT_COPY.tooLarge };
		case 422:
			return { kind: "failed", sentence: sentence ?? STT_COPY.badAudio };
		case 402:
			/* A quota refusal — a real sentence the reader must see, so a body
			 * without one falls back to the generic retry rather than a guess. */
			return { kind: "failed", sentence: sentence ?? STT_COPY.retry };
		case 403:
			return { kind: "failed", sentence: sentence ?? STT_COPY.failed };
		case 503:
			return { kind: "failed", sentence: sentence ?? STT_COPY.unavailable };
		case 500:
			return { kind: "failed", sentence: sentence ?? STT_COPY.failed };
		case 502:
			/* Never the body: a 502 is upstream by definition and the design routes
			 * it to our retry sentence. (Structured `isolation_unacknowledged` 502s
			 * from our own daemon are handled above before reaching here.) */
			return { kind: "failed", sentence: STT_COPY.retry };
		default:
			return { kind: "failed", sentence: sentence ?? STT_COPY.retry };
	}
}
