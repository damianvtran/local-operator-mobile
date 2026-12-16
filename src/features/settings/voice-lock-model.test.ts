import { describe, expect, it } from "vitest";

import {
	applyUpdatedVoiceProfile,
	canAddPhoneSample,
	isSampleLimitReached,
	isTerminalVoiceLockFailureKey,
	resolveActiveVoiceProfile,
	type VoiceProfile,
	type VoiceProfilesResponse,
	voiceLockLoadFailureKey,
	voiceLockModeKey,
	voiceLockSampleFailureKey,
	voiceProfilesSupported,
} from "./voice-lock-model";

const profile = (overrides: Partial<VoiceProfile> = {}): VoiceProfile => ({
	id: "vp_primary",
	label: "My Voice",
	sensitivity: "standard",
	is_default: true,
	vector_count: 2,
	...overrides,
});

const listing = (
	overrides: Partial<VoiceProfilesResponse> = {},
): VoiceProfilesResponse => ({
	profiles: [profile()],
	voice_lock: {
		mode: "voiceprint",
		profile_id: "default",
		sensitivity: "standard",
	},
	max_samples_per_profile: 8,
	...overrides,
});

describe("voiceProfilesSupported", () => {
	it("returns false when capability is absent or invalid and true for positive integers", () => {
		expect(voiceProfilesSupported(null)).toBe(false);
		expect(voiceProfilesSupported(undefined)).toBe(false);
		expect(voiceProfilesSupported({})).toBe(false);
		expect(voiceProfilesSupported({ voice_profiles: 0 })).toBe(false);
		expect(voiceProfilesSupported({ voice_profiles: -1 })).toBe(false);
		expect(voiceProfilesSupported({ voice_profiles: 1.5 })).toBe(false);
		expect(voiceProfilesSupported({ voice_profiles: 1 })).toBe(true);
		expect(voiceProfilesSupported({ voice_profiles: 2 })).toBe(true);
	});
});

describe("resolveActiveVoiceProfile", () => {
	it("returns null when no profiles are enrolled", () => {
		expect(resolveActiveVoiceProfile(listing({ profiles: [] }))).toBeNull();
	});

	it("prefers an explicitly configured profile_id over is_default", () => {
		const secondary = profile({
			id: "vp_secondary",
			label: "Studio",
			is_default: false,
		});
		const data = listing({
			profiles: [profile(), secondary],
			voice_lock: {
				mode: "voiceprint",
				profile_id: "vp_secondary",
				sensitivity: "strict",
			},
		});
		expect(resolveActiveVoiceProfile(data)?.id).toBe("vp_secondary");
	});

	it("selects the default profile when profile_id is 'default', or falls back to the first profile", () => {
		const first = profile({ id: "vp_first", is_default: false });
		const second = profile({ id: "vp_default", is_default: true });
		expect(
			resolveActiveVoiceProfile(listing({ profiles: [first, second] }))?.id,
		).toBe("vp_default");

		expect(resolveActiveVoiceProfile(listing({ profiles: [first] }))?.id).toBe(
			"vp_first",
		);
	});
});

describe("sample capacity helpers", () => {
	it("allows adding a phone mic sample only when profile exists, recorder works, and slots remain", () => {
		expect(canAddPhoneSample(profile({ vector_count: 2 }), 8, true)).toBe(true);
		expect(canAddPhoneSample(profile({ vector_count: 8 }), 8, true)).toBe(
			false,
		);
		expect(canAddPhoneSample(profile({ vector_count: 2 }), 8, false)).toBe(
			false,
		);
		expect(canAddPhoneSample(null, 8, true)).toBe(false);

		expect(isSampleLimitReached(profile({ vector_count: 8 }), 8)).toBe(true);
		expect(isSampleLimitReached(profile({ vector_count: 9 }), 8)).toBe(true);
		expect(isSampleLimitReached(profile({ vector_count: 7 }), 8)).toBe(false);
		expect(isSampleLimitReached(null, 8)).toBe(false);
	});

	it("merges an updated profile into the cached listing cleanly", () => {
		const updated = profile({ vector_count: 3 });
		const next = applyUpdatedVoiceProfile(listing(), updated);
		expect(next.profiles[0]?.vector_count).toBe(3);
	});
});

describe("voiceLockModeKey", () => {
	it("maps every Voice Lock mode token to its display key", () => {
		expect(voiceLockModeKey("voiceprint")).toBe(
			"mobile.settings.voice_lock.mode_voiceprint",
		);
		expect(voiceLockModeKey("first_speaker")).toBe(
			"mobile.settings.voice_lock.mode_first_speaker",
		);
		expect(voiceLockModeKey("off")).toBe("mobile.settings.voice_lock.mode_off");
		expect(voiceLockModeKey("unknown")).toBe(
			"mobile.settings.voice_lock.mode_off",
		);
	});
});

describe("voiceLockSampleFailureKey", () => {
	it.each([
		["enrollment_too_short", 400, "mobile.settings.voice_lock.err_too_short"],
		["enrollment_too_long", 400, "mobile.settings.voice_lock.err_too_long"],
		["enrollment_low_snr", 400, "mobile.settings.voice_lock.err_low_snr"],
		["enrollment_clipped", 400, "mobile.settings.voice_lock.err_clipped"],
		[
			"enrollment_multi_speaker_detected",
			400,
			"mobile.settings.voice_lock.err_multi_speaker",
		],
		[
			"enrollment_audio_invalid",
			422,
			"mobile.settings.voice_lock.err_audio_invalid",
		],
		[
			"sample_limit_reached",
			409,
			"mobile.settings.voice_lock.err_sample_limit",
		],
		[
			"voice_profile_not_found",
			404,
			"mobile.settings.voice_lock.err_profile_not_found",
		],
		[
			"voice_profile_recalibration_required",
			409,
			"mobile.settings.voice_lock.err_recalibration_required",
		],
		[
			"personal_auth_required",
			403,
			"mobile.settings.voice_lock.err_personal_auth",
		],
		[
			"isolation_unavailable",
			503,
			"mobile.settings.voice_lock.err_unavailable",
		],
	] as const)(
		"maps promoted code %s (HTTP %i) to %s",
		(code, status, expected) => {
			expect(voiceLockSampleFailureKey(code, status)).toBe(expected);
		},
	);

	it("falls back cleanly by HTTP status when code is absent or unknown", () => {
		expect(voiceLockSampleFailureKey(null, 413)).toBe(
			"mobile.settings.voice_lock.err_too_large",
		);
		expect(voiceLockSampleFailureKey(null, 429)).toBe(
			"mobile.settings.voice_lock.err_rate_limited",
		);
		expect(voiceLockSampleFailureKey(null, 502)).toBe(
			"mobile.settings.voice_lock.err_generic",
		);
		expect(voiceLockSampleFailureKey("unexpected_code", 500)).toBe(
			"mobile.settings.voice_lock.err_generic",
		);
	});
});

describe("isTerminalVoiceLockFailureKey", () => {
	it("marks desktop-action refusals as terminal and recording coaching as retryable", () => {
		expect(
			isTerminalVoiceLockFailureKey(
				"mobile.settings.voice_lock.err_profile_not_found",
			),
		).toBe(true);
		expect(
			isTerminalVoiceLockFailureKey(
				"mobile.settings.voice_lock.err_recalibration_required",
			),
		).toBe(true);
		expect(
			isTerminalVoiceLockFailureKey(
				"mobile.settings.voice_lock.err_sample_limit",
			),
		).toBe(true);
		expect(
			isTerminalVoiceLockFailureKey(
				"mobile.settings.voice_lock.err_personal_auth",
			),
		).toBe(true);

		expect(
			isTerminalVoiceLockFailureKey("mobile.settings.voice_lock.err_too_short"),
		).toBe(false);
		expect(
			isTerminalVoiceLockFailureKey("mobile.settings.voice_lock.err_low_snr"),
		).toBe(false);
		expect(
			isTerminalVoiceLockFailureKey(
				"mobile.settings.voice_lock.err_mic_denied",
			),
		).toBe(false);
		expect(
			isTerminalVoiceLockFailureKey(
				"mobile.settings.voice_lock.err_unavailable",
			),
		).toBe(false);
		expect(
			isTerminalVoiceLockFailureKey(
				"mobile.settings.voice_lock.err_rate_limited",
			),
		).toBe(false);
	});
});

describe("voiceLockLoadFailureKey", () => {
	it("maps auth, rate limit, outage, and generic load failures", () => {
		expect(voiceLockLoadFailureKey("personal_auth_required", 403)).toBe(
			"mobile.settings.voice_lock.err_personal_auth",
		);
		expect(voiceLockLoadFailureKey(null, 429)).toBe(
			"mobile.settings.voice_lock.err_rate_limited",
		);
		expect(voiceLockLoadFailureKey("isolation_unavailable", 503)).toBe(
			"mobile.settings.voice_lock.err_unavailable",
		);
		expect(voiceLockLoadFailureKey(null, 500)).toBe(
			"mobile.settings.voice_lock.load_error",
		);
	});
});
