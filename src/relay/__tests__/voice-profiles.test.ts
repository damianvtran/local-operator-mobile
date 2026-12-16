// biome-ignore-all lint/style/noNonNullAssertion: an assertion after a guard is
// the guard.
/**
 * Voice Lock profile endpoints (`GET /api/voice-profiles` and
 * `POST /api/voice-profiles/{profile_id}/samples`) and capability/payload
 * schemas: strict validation, multipart `audio` upload parity across Web/RN/
 * Expo SDK 57, structured refusal statuses, and non-swallowed `401`.
 */

import { convertFormDataAsync } from "expo/src/winter/fetch/convertFormData";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	parsePayload,
	VoiceProfileSchema,
	VoiceProfilesResponseSchema,
} from "@/contracts";
import {
	RelayEndpoints,
	RelayError,
	RelayHttpClient,
	type RelayRequest,
	type RequestAuth,
} from "@/relay";

const BASE = "https://tunnel.example.invalid";
const auth: RequestAuth = { cookie: null, origin: BASE, credentials: "omit" };

class CapturingHttp {
	request: RelayRequest | null = null;
	constructor(private readonly answer: { status: number; text: string }) {}
	async raw(request: RelayRequest) {
		this.request = request;
		return {
			status: this.answer.status,
			headers: { headerNames: ["content-type"] },
			text: this.answer.text,
			redirectHidden: false,
		};
	}
}

const sampleProfile = {
	id: "vp_0123456789abcdef",
	label: "My Voice",
	sensitivity: "standard",
	is_default: true,
	vector_count: 2,
	created_at: "2026-12-15T12:00:00Z",
	updated_at: "2026-12-16T08:30:00Z",
};

const sampleListing = {
	profiles: [sampleProfile],
	voice_lock: {
		mode: "voiceprint",
		profile_id: "default",
		sensitivity: "standard",
	},
	max_samples_per_profile: 8,
};

describe("capabilities.voice_profiles and voice profile schemas", () => {
	it("treats voice_profiles as strictly additive and absent on older relays", () => {
		const older = parsePayload("sessionListFrame", {
			sessions: [],
			degraded: [],
			capabilities: {},
		});
		expect(older.capabilities.voice_profiles).toBeUndefined();

		const supported = parsePayload("sessionListFrame", {
			sessions: [],
			degraded: [],
			capabilities: { voice_profiles: 1 },
		});
		expect(supported.capabilities.voice_profiles).toBe(1);
	});

	it("rejects non-positive capabilities.voice_profiles values", () => {
		expect(() =>
			parsePayload("sessionListFrame", {
				sessions: [],
				degraded: [],
				capabilities: { voice_profiles: 0 },
			}),
		).toThrow();
	});

	it("validates VoiceProfileSchema and preserves additive fields", () => {
		const parsed = VoiceProfileSchema.parse({
			...sampleProfile,
			future_hint: "mobile",
		});
		expect(parsed.id).toBe(sampleProfile.id);
		expect(parsed.vector_count).toBe(2);
		expect((parsed as Record<string, unknown>).future_hint).toBe("mobile");

		expect(() =>
			VoiceProfileSchema.parse({ ...sampleProfile, vector_count: -1 }),
		).toThrow();
		expect(() =>
			VoiceProfilesResponseSchema.parse({
				...sampleListing,
				max_samples_per_profile: 0,
			}),
		).toThrow();
	});
});

describe("RelayEndpoints.voiceProfiles", () => {
	it("fetches GET /api/voice-profiles and returns parsed profile data on 200", async () => {
		const http = new CapturingHttp({
			status: 200,
			text: JSON.stringify(sampleListing),
		});
		const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);

		const result = await endpoints.voiceProfiles();
		expect(result).toEqual({ ok: true, status: 200, data: sampleListing });
		expect(http.request?.method).toBe("GET");
		expect(http.request?.path).toBe("/api/voice-profiles");
		expect(http.request?.etag).toBe(false);
		expect(http.request?.accept).not.toContain(401);
	});

	it("returns structured error data for 403 personal_auth_required and 503 isolation_unavailable", async () => {
		for (const [status, code, error] of [
			[403, "personal_auth_required", "Personal Radient sign-in required"],
			[503, "isolation_unavailable", "Voice Lock service unavailable"],
		] as const) {
			const body = JSON.stringify({ error, code });
			const fetchImpl = (async () =>
				new Response(body, {
					status,
					headers: { "content-type": "application/json" },
				})) as unknown as typeof globalThis.fetch;
			const endpoints = new RelayEndpoints(
				new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
			);
			expect(await endpoints.voiceProfiles()).toEqual({
				ok: false,
				status,
				error,
				code,
				text: body,
			});
		}
	});

	it("raises malformed-frame when 200 body violates VoiceProfilesResponseSchema", async () => {
		const http = new CapturingHttp({
			status: 200,
			text: JSON.stringify({ profiles: "bad" }),
		});
		const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);
		await expect(endpoints.voiceProfiles()).rejects.toMatchObject({
			kind: "malformed-frame",
		});
	});

	it("does not swallow 401 — raises relay-unauthorized through the shared reload rule", async () => {
		const fetchImpl = (async () =>
			new Response(JSON.stringify({ error: "auth required" }), {
				status: 401,
				headers: { "content-type": "application/json" },
			})) as unknown as typeof globalThis.fetch;
		const endpoints = new RelayEndpoints(
			new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
		);
		let thrown: unknown = null;
		try {
			await endpoints.voiceProfiles();
		} catch (cause) {
			thrown = cause;
		}
		expect(thrown).toBeInstanceOf(RelayError);
		expect((thrown as RelayError).kind).toBe("relay-unauthorized");
		expect((thrown as RelayError).envelope).toBe("clear-all");
	});
});

describe("RelayEndpoints.addVoiceProfileSample", () => {
	it("posts multipart audio to /api/voice-profiles/{encoded}/samples and accepts refusal statuses without 401", async () => {
		const updated = { ...sampleProfile, vector_count: 3 };
		const http = new CapturingHttp({
			status: 200,
			text: JSON.stringify({ profile: updated }),
		});
		const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);

		const result = await endpoints.addVoiceProfileSample("vp_a/b", {
			audio: new Blob(["m4a-data"]),
			filename: "sample.m4a",
		});

		expect(result).toEqual({ ok: true, status: 200, profile: updated });
		const request = http.request!;
		expect(request.method).toBe("POST");
		expect(request.path).toBe("/api/voice-profiles/vp_a%2Fb/samples");
		expect(request.multipart).toBeInstanceOf(FormData);
		expect(request.multipart?.get("audio")).toBeInstanceOf(Blob);
		expect(request.body).toBeUndefined();

		const accept = [...(request.accept ?? [])].sort((a, b) => a - b);
		expect(accept).toEqual([400, 403, 404, 409, 413, 422, 429, 500, 502, 503]);
		expect(request.accept ?? []).not.toContain(401);
	});

	it("returns promoted Voice Lock quality codes as structured data across refusal statuses", async () => {
		const cases = [
			[400, "enrollment_too_short", "Sample too short"],
			[400, "enrollment_low_snr", "Too much background noise"],
			[400, "enrollment_clipped", "Audio clipped"],
			[400, "enrollment_multi_speaker_detected", "Multiple speakers"],
			[409, "sample_limit_reached", "Sample limit reached"],
			[404, "voice_profile_not_found", "Profile not found"],
			[403, "personal_auth_required", "Personal auth required"],
			[503, "isolation_unavailable", "Service unavailable"],
		] as const;

		for (const [status, code, error] of cases) {
			const body = JSON.stringify({ error, code });
			const fetchImpl = (async () =>
				new Response(body, {
					status,
					headers: { "content-type": "application/json" },
				})) as unknown as typeof globalThis.fetch;
			const endpoints = new RelayEndpoints(
				new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
			);
			const result = await endpoints.addVoiceProfileSample(sampleProfile.id, {
				audio: new Blob(["audio"]),
				filename: "phone.m4a",
			});
			expect(result).toEqual({
				ok: false,
				status,
				error,
				code,
				text: body,
			});
		}
	});

	it("raises 401 through the shared reload rule instead of swallowing it", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
			calls.push({ url: String(url), init: init ?? {} });
			return new Response(JSON.stringify({ error: "auth required" }), {
				status: 401,
				headers: { "content-type": "application/json" },
			});
		}) as unknown as typeof globalThis.fetch;
		const endpoints = new RelayEndpoints(
			new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
		);

		let thrown: unknown = null;
		try {
			await endpoints.addVoiceProfileSample(sampleProfile.id, {
				audio: new Blob(["audio"]),
				filename: "phone.m4a",
			});
		} catch (cause) {
			thrown = cause;
		}
		expect(thrown).toBeInstanceOf(RelayError);
		expect((thrown as RelayError).kind).toBe("relay-unauthorized");
		expect((thrown as RelayError).envelope).toBe("clear-all");
		expect(calls[0]!.init.body).toBeInstanceOf(FormData);
		const headers = calls[0]!.init.headers as Record<string, string>;
		expect(headers["content-type"]).toBeUndefined();
	});

	describe("Expo SDK 57 bytes part encoding", () => {
		class RuntimeFormData {
			readonly parts: [string, unknown][] = [];
			append(name: string, value: unknown) {
				this.parts.push([name, value]);
			}
			get(name: string) {
				return this.parts.find(([key]) => key === name)?.[1] ?? null;
			}
			entries() {
				return this.parts[Symbol.iterator]();
			}
		}

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it("encodes TranscribeAudioBytesPart under the `audio` multipart field", async () => {
			vi.stubGlobal("FormData", RuntimeFormData);
			const http = new CapturingHttp({
				status: 200,
				text: JSON.stringify({
					profile: { ...sampleProfile, vector_count: 3 },
				}),
			});
			const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);
			const audioBytes = new TextEncoder().encode("fake-aac-m4a-bytes");

			await endpoints.addVoiceProfileSample(sampleProfile.id, {
				audio: {
					name: "phone-mic.m4a",
					type: "audio/mp4",
					bytes: async () => audioBytes,
				},
			});

			const { body } = await convertFormDataAsync(
				http.request!.multipart as unknown as FormData,
			);
			const wire = new TextDecoder().decode(body);
			expect(wire).toContain('name="audio"; filename="phone-mic.m4a"');
			expect(wire).toContain("content-type: audio/mp4");
			expect(wire).toContain("fake-aac-m4a-bytes");
		});
	});
});
