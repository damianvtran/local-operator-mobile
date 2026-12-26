import { describe, expect, it } from "vitest";
import { locationConsentViewFromSummary } from "../consent-model";
import {
	buildLocationDeviceHeaders,
	isTargetDeviceMatch,
	knownLocalDeviceIds,
} from "../device-headers";

describe("device capability headers and target matching", () => {
	it("builds headers with X-Lop-Device, operator id and location_sensor_v1 only when native loads", () => {
		const facts = {
			installId: "11111111-2222-3333-4444-555555555555",
			pushDeviceId: "push-uuid",
			operatorDeviceId: "0123456789abcdef0123456789abcdef",
		};
		const withNative = buildLocationDeviceHeaders(facts, true);
		expect(withNative["X-Lop-Device"]).toBe(facts.installId);
		expect(withNative["X-Lop-Operator-Device-Id"]).toBe(facts.operatorDeviceId);
		expect(withNative["X-Lop-App-Capabilities"]).toBe("location_sensor_v1");

		const withoutNative = buildLocationDeviceHeaders(facts, false);
		expect("X-Lop-App-Capabilities" in withoutNative).toBe(false);
		expect(withoutNative["X-Lop-Device"]).toBe(facts.installId);
	});

	it("matches target_device_id null or any local id, never a foreign device", () => {
		const local = knownLocalDeviceIds({
			installId: "install-1",
			pushDeviceId: "push-1",
			operatorDeviceId: "op-1",
		});
		expect(isTargetDeviceMatch(null, local)).toBe(true);
		expect(isTargetDeviceMatch("install-1", local)).toBe(true);
		expect(isTargetDeviceMatch("push-1", local)).toBe(true);
		expect(isTargetDeviceMatch("op-1", local)).toBe(true);
		expect(isTargetDeviceMatch("other-phone", local)).toBe(false);
		expect(isTargetDeviceMatch("", local)).toBe(false);
	});

	it("computes remembered-on-this-device from consent summary receipts", () => {
		const summary = {
			this_device_id: "install-1",
			devices: {
				"install-1": {
					scopes: ["device_gps"],
					revoked_at: null,
				},
				other: { scopes: ["device_gps"], revoked_at: null },
			},
			privacy_location_precision: "precise" as const,
			network_approx: false,
			privacy_location_access: "ask",
		};
		const view = locationConsentViewFromSummary(summary, {
			installId: "install-1",
		});
		expect(view.rememberedOnThisDevice).toBe(true);
		expect(view.precision).toBe("precise");

		// Revoked receipt → not remembered, and never shows other device's receipt.
		const revoked = locationConsentViewFromSummary(
			{
				...summary,
				devices: {
					"install-1": { scopes: ["device_gps"], revoked_at: 1798000001 },
					other: { scopes: ["device_gps"], revoked_at: null },
				},
			},
			{ installId: "install-1" },
		);
		expect(revoked.rememberedOnThisDevice).toBe(false);

		const fresh = locationConsentViewFromSummary(null, {
			installId: "install-1",
		});
		expect(fresh.rememberedOnThisDevice).toBe(false);
		expect(fresh.precision).toBe("balanced");
	});
});
