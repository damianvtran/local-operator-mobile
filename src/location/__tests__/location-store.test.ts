import { beforeEach, describe, expect, it } from "vitest";
import {
	locationStore,
	publishSseLocationPrompt,
	setLocationDeviceIdentity,
	setSessionLocationStatus,
} from "../location-store";

const promptFrame = (overrides: Record<string, unknown> = {}) => ({
	version: 1,
	request_id: "req-a",
	nonce: "b2".repeat(32),
	session_id: "sess-store",
	kind: "fix",
	target_device_id: "install-1",
	target_surface: "mobile",
	precision: "balanced",
	status: "pending",
	...overrides,
});

describe("locationStore D2 outcome preservation & S-4 local identity hygiene", () => {
	beforeEach(() => {
		locationStore.setState({
			prompts: {},
			status: {},
			thisDeviceId: null,
			localIds: [],
		});
	});

	it("D2: server location_prompt clear preserves os_denied, authority_required, capture_failed and error", () => {
		for (const kind of [
			"os_denied",
			"authority_required",
			"capture_failed",
			"error",
		] as const) {
			publishSseLocationPrompt("sess-store", promptFrame());
			setSessionLocationStatus("sess-store", kind, "req-a");
			// Server acknowledges our location_cancel with location_prompt: null.
			publishSseLocationPrompt("sess-store", null);
			expect(locationStore.getState().prompts["sess-store"]).toBeNull();
			expect(locationStore.getState().status["sess-store"]).toEqual({
				kind,
				requestId: "req-a",
			});
		}
	});

	it("D2: server clear still resets transient capturing/submitting/backgrounded to idle", () => {
		for (const kind of ["capturing", "submitting", "backgrounded"] as const) {
			publishSseLocationPrompt("sess-store", promptFrame());
			setSessionLocationStatus("sess-store", kind, "req-a");
			publishSseLocationPrompt("sess-store", null);
			expect(locationStore.getState().status["sess-store"]).toEqual({
				kind: "idle",
				requestId: null,
			});
		}
	});

	it("D2: explicit NEW prompt id resets an old actionable outcome banner", () => {
		publishSseLocationPrompt("sess-store", promptFrame());
		setSessionLocationStatus("sess-store", "os_denied", "req-a");
		publishSseLocationPrompt("sess-store", null);
		expect(locationStore.getState().status["sess-store"]?.kind).toBe(
			"os_denied",
		);

		// New prompt (different request_id) arrives: old outcome no longer applies.
		publishSseLocationPrompt(
			"sess-store",
			promptFrame({ request_id: "req-b" }),
		);
		expect(locationStore.getState().status["sess-store"]).toEqual({
			kind: "idle",
			requestId: "req-b",
		});
	});

	it("S-4: setLocationDeviceIdentity unions local ids and never injects server this_device_id", () => {
		setLocationDeviceIdentity(null, ["install-1", "push-1"]);
		setLocationDeviceIdentity("relay-client", ["operator-1"]);
		const state = locationStore.getState();
		expect(state.thisDeviceId).toBe("relay-client");
		expect(new Set(state.localIds)).toEqual(
			new Set(["install-1", "push-1", "operator-1"]),
		);
		expect(state.localIds).not.toContain("relay-client");
		expect(state.localIds).not.toContain("");
	});
});
