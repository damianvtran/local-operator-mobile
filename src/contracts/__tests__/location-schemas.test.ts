import { describe, expect, it } from "vitest";
import {
	locationStore,
	normalizeLocationPrompt,
	publishSseLocationPrompt,
} from "@/location/location-store";
import { decodeFrame } from "@/relay/sse";
import { createProjectionStore } from "@/state/projection-store";
import { loadFixture } from "@/testing/fixtures";
import { parsePayload } from "../parse";
import {
	capabilitiesSchema,
	commandOpSchema,
	locationPromptSchema,
	sessionProjectionSchema,
} from "../schemas";

const baseProjection = parsePayload(
	"sessionProjection",
	loadFixture<{ data: unknown }>("sse/sse-projection-live-idle.json").data,
);

const p6Prompt = {
	request_id: "0123456789abcdef0123456789abcdef",
	session_id: "sess-1",
	kind: "fix",
	nonce: "b".repeat(64),
	created_at_ms: 1798000000000,
	expires_at_ms: 1798000060000,
	precision: "balanced",
	origin: "device_gps",
	target_device_id: "install-uuid-1",
	status: "open",
};

describe("location schemas & capability negotiation", () => {
	it("locationPromptSchema accepts §C.3 and P6 prompt shapes and nullable on session state", () => {
		const specShape = {
			version: 1,
			request_id: "abc",
			nonce: "n".repeat(64),
			session_id: "sess-1",
			target_device_id: null,
			target_surface: "mobile",
			precision: "precise",
			max_age_s: 45,
			created_at: 1798000000.0,
			expires_at: 1798000900.0,
		};
		expect(locationPromptSchema.safeParse(specShape).success).toBe(true);
		expect(locationPromptSchema.safeParse(p6Prompt).success).toBe(true);
		expect(locationPromptSchema.nullable().safeParse(null).success).toBe(true);

		const without = sessionProjectionSchema.safeParse(baseProjection);
		expect(without.success).toBe(true);
		if (without.success) expect(without.data.location_prompt).toBeUndefined();

		const withNull = sessionProjectionSchema.safeParse({
			...baseProjection,
			location_prompt: null,
		});
		expect(withNull.success).toBe(true);

		const withPrompt = sessionProjectionSchema.safeParse({
			...baseProjection,
			location_prompt: p6Prompt,
		});
		expect(withPrompt.success).toBe(true);
	});

	it("capabilitiesSchema parses location_sensor and tolerates its absence", () => {
		const older = capabilitiesSchema.parse({});
		expect(older.location_sensor).toBeUndefined();
		const supported = capabilitiesSchema.parse({
			location_sensor: { available: true, version: 1 },
		});
		expect(supported.location_sensor).toEqual({
			available: true,
			version: 1,
		});
	});

	it("commandOpSchema parses location_provide and location_cancel with additive fields", () => {
		const provide = parsePayload("commandOp", {
			op: "location_provide",
			request_id: "r1",
			nonce: "n".repeat(64),
			lat: 43.653225,
			lng: -79.383186,
			accuracy_m: 12.3,
			recorded_at_ms: 1798000000123,
			source: "ios_corelocation",
			os_reduced_accuracy: true,
		});
		expect(provide.op).toBe("location_provide");

		const signed = commandOpSchema.parse({
			op: "location_provide",
			request_id: "r1",
			nonce: "n".repeat(64),
			lat: 1,
			lng: 2,
			accuracy_m: 5,
			recorded_at_ms: 1798000000123,
			source: "android_fused",
			operator_sig: "3044",
			operator_key_id: "0123456789abcdef0123456789abcdef",
			operator_cert: "cert",
		});
		expect(signed.operator_sig).toBe("3044");
		// Out of range latitude refused before send.
		expect(
			commandOpSchema.safeParse({
				op: "location_provide",
				request_id: "r1",
				nonce: "n".repeat(64),
				lat: 95,
				lng: 2,
				accuracy_m: 5,
				recorded_at_ms: 1,
				source: "ios_corelocation",
			}).success,
		).toBe(false);

		const cancel = commandOpSchema.parse({
			op: "location_cancel",
			request_id: "r1",
			reason: "cancelled",
		});
		expect(cancel.op).toBe("location_cancel");
	});

	it("operator_challenge payload accepts location action", () => {
		const parsed = parsePayload("operatorChallenge", {
			challenge: "a".repeat(64),
			expires_s: 120,
			session_id: "sess-1",
			action: "location",
			request_id: "r1",
		});
		expect(parsed.action).toBe("location");
	});

	it("projection delta meta updates and clears location_prompt", () => {
		const store = createProjectionStore();
		const seed = sessionProjectionSchema.parse(baseProjection);
		store.getState().beginStream("sess-1");
		const frameRes = store.getState().applyFrame("sess-1", seed);
		expect(frameRes).not.toBe("dropped-older");
		const res = store.getState().applyDelta(
			"sess-1",
			{
				session_id: seed.session_id,
				base_version: seed.version,
				version: seed.version + 1,
				meta: { location_prompt: p6Prompt },
			},
			undefined,
		);
		expect(res.applied).toBe(true);
		expect(res.projection?.location_prompt).toMatchObject({
			request_id: p6Prompt.request_id,
		});

		const cleared = store.getState().applyDelta(
			"sess-1",
			{
				session_id: seed.session_id,
				base_version: seed.version + 1,
				version: seed.version + 2,
				meta: { location_prompt: null },
			},
			undefined,
		);
		expect(cleared.projection?.location_prompt).toBeNull();
	});
});

describe("SSE location_prompt decoding & store reconciliation", () => {
	it("decodes event: location_prompt and JSON wrapper type: location_prompt", () => {
		const frame = decodeFrame({
			event: "location_prompt",
			data: JSON.stringify(p6Prompt),
			receivedAt: 1,
		});
		expect(frame.kind).toBe("location_prompt");
		if (frame.kind === "location_prompt") {
			expect(frame.sessionId).toBe("sess-1");
			expect(normalizeLocationPrompt(frame.data)?.requestId).toBe(
				p6Prompt.request_id,
			);
		}

		const wrapped = decodeFrame({
			event: "location_prompt",
			data: JSON.stringify({
				type: "location_prompt",
				location_prompt: null,
				session_id: "sess-1",
			}),
			receivedAt: 2,
		});
		expect(wrapped).toEqual({
			kind: "location_prompt",
			sessionId: "sess-1",
			data: null,
		});
	});

	it("status closed dismisses local prompt and never throws on malformed SSE", () => {
		expect(
			normalizeLocationPrompt({ ...p6Prompt, status: "closed" }),
		).toBeNull();
		const bad = decodeFrame({
			event: "location_prompt",
			data: "{not json",
			receivedAt: 3,
		});
		expect(bad.kind).toBe("ignorable");

		publishSseLocationPrompt("sess-x", p6Prompt);
		expect(locationStore.getState().prompts["sess-x"]?.requestId).toBe(
			p6Prompt.request_id,
		);
		publishSseLocationPrompt("sess-x", { ...p6Prompt, status: "closed" });
		expect(locationStore.getState().prompts["sess-x"]).toBeNull();
	});
});
