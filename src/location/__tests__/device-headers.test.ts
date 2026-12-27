import { describe, expect, it } from "vitest";
import { locationConsentViewFromSummary } from "../consent-model";
import {
	buildLocationDeviceHeaders,
	isTargetDeviceMatch,
	knownLocalDeviceIds,
	sanitizeLocationWireHeaders,
} from "../device-headers";

describe("device capability headers and target matching", () => {
	it("emits X-Lop-Device and X-Lop-Device-Key ONLY as a complete pair, never bare, never operator id (R2-1)", () => {
		const facts = {
			installId: "11111111-2222-3333-4444-555555555555",
			deviceKey: "dk-secret-1",
			pushDeviceId: "push-uuid",
			operatorDeviceId: "0123456789abcdef0123456789abcdef",
		};
		const withPair = buildLocationDeviceHeaders(facts, true);
		expect(withPair).toEqual({
			"X-Lop-Device": facts.installId,
			"X-Lop-Device-Key": facts.deviceKey,
			"X-Lop-App-Capabilities": "location_sensor_v1",
		});
		expect("X-Lop-Operator-Device-Id" in withPair).toBe(false);

		const withoutCaps = buildLocationDeviceHeaders(facts, false);
		expect("X-Lop-App-Capabilities" in withoutCaps).toBe(false);
		expect(withoutCaps["X-Lop-Device"]).toBe(facts.installId);
		expect(withoutCaps["X-Lop-Device-Key"]).toBe(facts.deviceKey);

		// Bare installId without device_key must emit NEITHER header (all falsy checks
		// are not enough — assert key ABSENCE via `in` and Object.keys).
		for (const incomplete of [
			{ installId: facts.installId },
			{ installId: facts.installId, deviceKey: null },
			{ installId: facts.installId, deviceKey: "   " },
			{ deviceKey: facts.deviceKey },
			{ installId: "  ", deviceKey: facts.deviceKey },
			{ installId: facts.installId, operatorDeviceId: facts.operatorDeviceId },
			{ operatorDeviceId: facts.operatorDeviceId },
		]) {
			const h = buildLocationDeviceHeaders(incomplete, true);
			expect("X-Lop-Device" in h).toBe(false);
			expect("X-Lop-Device-Key" in h).toBe(false);
			expect("X-Lop-Operator-Device-Id" in h).toBe(false);
			expect(h).toEqual({ "X-Lop-App-Capabilities": "location_sensor_v1" });
		}
	});

	it("sanitizeLocationWireHeaders strips bare X-Lop-Device and X-Lop-Operator-Device-Id (defense in depth)", () => {
		const clean = sanitizeLocationWireHeaders({
			"X-Lop-Device": "bare-inst",
			"X-Lop-Operator-Device-Id": "op-32hex",
			"X-Lop-App-Capabilities": "location_sensor_v1",
			"Content-Type": "application/json",
		});
		expect(clean).toEqual({
			"X-Lop-App-Capabilities": "location_sensor_v1",
			"Content-Type": "application/json",
		});
		const full = sanitizeLocationWireHeaders({
			"X-Lop-Device": "inst-1",
			"X-Lop-Device-Key": "dk-1",
			"X-Lop-Operator-Device-Id": "op-1",
		});
		expect(full).toEqual({
			"X-Lop-Device": "inst-1",
			"X-Lop-Device-Key": "dk-1",
		});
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

	it("C4: networkApprox switch tracks THIS device's scope, never global network_approx or another device's scope", () => {
		// Two devices: other phone has network_approx scope and global summary flag
		// is true, while THIS phone has only device_gps → this phone's switch is OFF.
		const twoDevice = {
			this_device_id: "install-1",
			devices: {
				"install-1": { scopes: ["device_gps"], revoked_at: null },
				"other-phone": {
					scopes: ["device_gps", "network_approx"],
					revoked_at: null,
				},
			},
			privacy_location_precision: "balanced" as const,
			network_approx: true, // global OR across devices
			privacy_location_access: "ask" as const,
		};
		expect(
			locationConsentViewFromSummary(twoDevice, { installId: "install-1" })
				.networkApprox,
		).toBe(false);

		// Turn on `network_approx` for THIS phone → true; turn off → false even
		// though the other phone still has it on.
		const toggledOn = {
			...twoDevice,
			devices: {
				...twoDevice.devices,
				"install-1": {
					scopes: ["device_gps", "network_approx"],
					revoked_at: null,
				},
			},
		};
		expect(
			locationConsentViewFromSummary(toggledOn, { installId: "install-1" })
				.networkApprox,
		).toBe(true);
		const toggledOff = {
			...toggledOn,
			network_approx: true,
			devices: {
				...toggledOn.devices,
				"install-1": { scopes: ["device_gps"], revoked_at: null },
			},
		};
		expect(
			locationConsentViewFromSummary(toggledOff, { installId: "install-1" })
				.networkApprox,
		).toBe(false);
	});
});

describe("X-Lop-Device-Key custody header (LOP #5964 pairing)", () => {
	it("includes X-Lop-Device-Key alongside X-Lop-Device and never puts key in localIds or error strings", () => {
		const facts = {
			installId: "install-abc",
			deviceKey: "secret-device-key-xyz",
		};
		const headers = buildLocationDeviceHeaders(facts, true);
		expect(headers["X-Lop-Device"]).toBe("install-abc");
		expect(headers["X-Lop-Device-Key"]).toBe("secret-device-key-xyz");
		expect(headers["X-Lop-App-Capabilities"]).toBe("location_sensor_v1");
		expect(knownLocalDeviceIds(facts).has("secret-device-key-xyz")).toBe(false);
		expect(knownLocalDeviceIds(facts).has("install-abc")).toBe(true);
		expect(
			JSON.stringify(Array.from(knownLocalDeviceIds(facts))),
		).not.toContain("secret-device-key-xyz");

		const noKey = buildLocationDeviceHeaders(
			{ installId: "install-abc" },
			false,
		);
		expect("X-Lop-Device-Key" in noKey).toBe(false);
	});
});
