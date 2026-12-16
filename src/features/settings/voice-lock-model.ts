/**
 * Pure Voice Lock mobile settings and calibration rules.
 *
 * Kept free of React, React Native, and network imports so every state choice,
 * profile selection, sample-capacity check, and refusal-to-coaching mapping is
 * unit-tested directly in Node (`voice-lock-model.test.ts`).
 */

import type { Capabilities, Payload } from "@/contracts";

/** Inferred wire payload types from `schemas.ts` (`z.looseObject`), matching
 *  `RelayEndpoints.voiceProfiles` and `RelayEndpoints.addVoiceProfileSample`. */
export type VoiceProfilesResponse = Payload<"voiceProfiles">;
export type VoiceProfile = VoiceProfilesResponse["profiles"][number];

/** Maximum recording length for one phone-mic calibration clip, in seconds.
 *  Enforced both by the JS auto-stop timer and by `expo-audio`'s native
 *  `forDuration` bound so backgrounding cannot produce an unbounded file. */
export const VOICE_LOCK_SAMPLE_MAX_SECONDS = 10;
export const VOICE_LOCK_SAMPLE_MAX_MS = VOICE_LOCK_SAMPLE_MAX_SECONDS * 1000;

export type VoiceLockModeKey =
	| "mobile.settings.voice_lock.mode_voiceprint"
	| "mobile.settings.voice_lock.mode_first_speaker"
	| "mobile.settings.voice_lock.mode_off";

export type VoiceLockFailureKey =
	| "mobile.settings.voice_lock.load_error"
	| "mobile.settings.voice_lock.err_too_short"
	| "mobile.settings.voice_lock.err_too_long"
	| "mobile.settings.voice_lock.err_low_snr"
	| "mobile.settings.voice_lock.err_clipped"
	| "mobile.settings.voice_lock.err_multi_speaker"
	| "mobile.settings.voice_lock.err_audio_invalid"
	| "mobile.settings.voice_lock.err_sample_limit"
	| "mobile.settings.voice_lock.err_profile_not_found"
	| "mobile.settings.voice_lock.err_recalibration_required"
	| "mobile.settings.voice_lock.err_personal_auth"
	| "mobile.settings.voice_lock.err_unavailable"
	| "mobile.settings.voice_lock.err_too_large"
	| "mobile.settings.voice_lock.err_rate_limited"
	| "mobile.settings.voice_lock.err_mic_denied"
	| "mobile.settings.voice_lock.err_mic_failed"
	| "mobile.settings.voice_lock.err_generic";

/** Whether the connected relay advertises mobile Voice Lock profile routes.
 *  Absence is an older relay: Settings must render nothing and issue zero
 *  `/api/voice-profiles` requests. */
export function voiceProfilesSupported(
	capabilities: Capabilities | null | undefined,
): boolean {
	const version = capabilities?.voice_profiles;
	return (
		typeof version === "number" && Number.isInteger(version) && version > 0
	);
}

/** Resolves which enrolled profile this phone's microphone sample targets.
 *  Prefers the configured `voice_lock.profile_id` when it names a specific
 *  profile, otherwise falls back to the account's default profile, then the
 *  first profile in the list, or `null` when no profile has been set up yet. */
export function resolveActiveVoiceProfile(
	data: VoiceProfilesResponse,
): VoiceProfile | null {
	if (data.profiles.length === 0) return null;
	const configuredId = data.voice_lock.profile_id.trim();
	if (configuredId !== "" && configuredId !== "default") {
		const exact = data.profiles.find((profile) => profile.id === configuredId);
		if (exact !== undefined) return exact;
	}
	const defaultProfile = data.profiles.find((profile) => profile.is_default);
	return defaultProfile ?? data.profiles[0] ?? null;
}

/** Whether the "Add this phone’s mic" button should be shown for the active
 *  profile on this device. */
export function canAddPhoneSample(
	profile: VoiceProfile | null,
	maxSamples: number,
	recorderAvailable: boolean,
): boolean {
	return (
		profile !== null && recorderAvailable && profile.vector_count < maxSamples
	);
}

/** Whether the active profile has already filled every calibration slot. */
export function isSampleLimitReached(
	profile: VoiceProfile | null,
	maxSamples: number,
): boolean {
	return profile !== null && profile.vector_count >= maxSamples;
}

/** Returns a fresh `VoiceProfilesResponse` with `updated` merged into its
 *  profiles list so the UI immediately reflects the incremented sample count. */
export function applyUpdatedVoiceProfile(
	data: VoiceProfilesResponse,
	updated: VoiceProfile,
): VoiceProfilesResponse {
	let replaced = false;
	const profiles = data.profiles.map((profile) => {
		if (profile.id !== updated.id) return profile;
		replaced = true;
		return updated;
	});
	return {
		...data,
		profiles: replaced ? profiles : [...profiles, updated],
	};
}

/** Maps a relay Voice Lock mode token to its localized display key. */
export function voiceLockModeKey(mode: string): VoiceLockModeKey {
	switch (mode) {
		case "voiceprint":
			return "mobile.settings.voice_lock.mode_voiceprint";
		case "first_speaker":
			return "mobile.settings.voice_lock.mode_first_speaker";
		default:
			return "mobile.settings.voice_lock.mode_off";
	}
}

const SAMPLE_CODE_TO_KEY: Readonly<Record<string, VoiceLockFailureKey>> = {
	enrollment_too_short: "mobile.settings.voice_lock.err_too_short",
	enrollment_too_long: "mobile.settings.voice_lock.err_too_long",
	enrollment_low_snr: "mobile.settings.voice_lock.err_low_snr",
	enrollment_clipped: "mobile.settings.voice_lock.err_clipped",
	enrollment_multi_speaker_detected:
		"mobile.settings.voice_lock.err_multi_speaker",
	enrollment_audio_invalid: "mobile.settings.voice_lock.err_audio_invalid",
	sample_limit_reached: "mobile.settings.voice_lock.err_sample_limit",
	voice_profile_not_found: "mobile.settings.voice_lock.err_profile_not_found",
	voice_profile_recalibration_required:
		"mobile.settings.voice_lock.err_recalibration_required",
	personal_auth_required: "mobile.settings.voice_lock.err_personal_auth",
	isolation_unavailable: "mobile.settings.voice_lock.err_unavailable",
};

/** Maps a sample-upload refusal code and HTTP status to warm, actionable
 *  coaching copy inside the calibration sheet. Never reflects raw upstream
 *  `502`/`500` prose into the UI. */
export function voiceLockSampleFailureKey(
	code: string | null | undefined,
	status: number,
): VoiceLockFailureKey {
	if (code && Object.hasOwn(SAMPLE_CODE_TO_KEY, code)) {
		const mapped = SAMPLE_CODE_TO_KEY[code];
		if (mapped !== undefined) return mapped;
	}
	switch (status) {
		case 403:
			return "mobile.settings.voice_lock.err_personal_auth";
		case 404:
			return "mobile.settings.voice_lock.err_profile_not_found";
		case 409:
			return "mobile.settings.voice_lock.err_sample_limit";
		case 413:
			return "mobile.settings.voice_lock.err_too_large";
		case 422:
			return "mobile.settings.voice_lock.err_audio_invalid";
		case 429:
			return "mobile.settings.voice_lock.err_rate_limited";
		case 503:
			return "mobile.settings.voice_lock.err_unavailable";
		default:
			return "mobile.settings.voice_lock.err_generic";
	}
}

const TERMINAL_SAMPLE_FAILURE_KEYS: ReadonlySet<VoiceLockFailureKey> = new Set([
	"mobile.settings.voice_lock.err_profile_not_found",
	"mobile.settings.voice_lock.err_recalibration_required",
	"mobile.settings.voice_lock.err_sample_limit",
	"mobile.settings.voice_lock.err_personal_auth",
]);

/** Whether a sample-upload refusal requires Desktop/account action before
 *  another recording can succeed — the sheet should offer Close rather than a
 *  misleading "Try again" recording CTA. */
export function isTerminalVoiceLockFailureKey(
	key: VoiceLockFailureKey,
): boolean {
	return TERMINAL_SAMPLE_FAILURE_KEYS.has(key);
}

/** Maps a `GET /api/voice-profiles` refusal to a calm section status key. */
export function voiceLockLoadFailureKey(
	code: string | null | undefined,
	status?: number,
): VoiceLockFailureKey {
	if (code === "personal_auth_required" || status === 403) {
		return "mobile.settings.voice_lock.err_personal_auth";
	}
	if (status === 429) {
		return "mobile.settings.voice_lock.err_rate_limited";
	}
	if (code === "isolation_unavailable" || status === 503) {
		return "mobile.settings.voice_lock.err_unavailable";
	}
	return "mobile.settings.voice_lock.load_error";
}
