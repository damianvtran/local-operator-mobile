import { describe, expect, it } from "vitest";
import {
	canonicalCanRunCloudCompute,
	canonicalCloudAvailable,
	canonicalCloudReady,
	formatHourlyRateFromPrice,
	rateLineParams,
} from "./cloud-capacity";

describe("canonical cloud gates (RFC §7.3 item 4)", () => {
	it("cloudAvailable is radientSignedIn && capacity.enabled === true, optimistic while pending", () => {
		expect(
			canonicalCloudAvailable({
				radientSignedIn: false,
				capacity: { enabled: true },
				capacityPending: false,
			}),
		).toBe(false);
		expect(
			canonicalCloudAvailable({
				radientSignedIn: true,
				capacity: { enabled: true },
				capacityPending: false,
			}),
		).toBe(true);
		expect(
			canonicalCloudAvailable({
				radientSignedIn: true,
				capacity: { enabled: false },
				capacityPending: false,
			}),
		).toBe(false);
		expect(
			canonicalCloudAvailable({
				radientSignedIn: true,
				capacity: null,
				capacityPending: true,
			}),
		).toBe(true);
		expect(
			canonicalCloudAvailable({
				radientSignedIn: true,
				capacity: null,
				capacityPending: false,
			}),
		).toBe(false);
	});

	it("cloudAvailable is NEVER gated on funded or cloudReady/eligible", () => {
		// funded:false + eligible:false still leaves cloudAvailable true (composer + landing work).
		expect(
			canonicalCloudAvailable({
				radientSignedIn: true,
				capacity: { enabled: true },
				capacityPending: false,
			}),
		).toBe(true);
		expect(
			canonicalCloudReady({
				capacityApiReachable: true,
				capacity: { enabled: true, eligible: false },
			}),
		).toBe(false);
		expect(
			canonicalCloudReady({
				capacityApiReachable: false,
				capacity: { enabled: true, eligible: true },
			}),
		).toBe(false);
		expect(
			canonicalCloudReady({
				capacityApiReachable: true,
				capacity: { enabled: true, eligible: true },
			}),
		).toBe(true);
	});

	it("canRunCloudCompute is capacity.funded === true and free hours NEVER bypass funded", () => {
		expect(canonicalCanRunCloudCompute({ funded: false })).toBe(false);
		expect(canonicalCanRunCloudCompute({ funded: true })).toBe(true);
		expect(canonicalCanRunCloudCompute(null)).toBe(false);
	});

	it("formats exact decimal hourly rates from server strings without float drift", () => {
		expect(formatHourlyRateFromPrice("0.03981717")).toBe("$0.04");
		expect(formatHourlyRateFromPrice("0.13029")).toBe("$0.13");
		expect(formatHourlyRateFromPrice("1.005")).toBe("$1.01");
		expect(formatHourlyRateFromPrice("0.004")).toBe("$0.00");
		expect(formatHourlyRateFromPrice(null)).toBeNull();
		expect(formatHourlyRateFromPrice(undefined)).toBeNull();

		const cap = {
			enabled: true,
			eligible: true,
			funded: true,
			compute_modes: [{ id: "cheap", price_usd_per_hour: "0.03981717" }],
		};
		expect(rateLineParams(cap, "cheap")).toEqual({ rate: "$0.04" });
		// Missing server price → omit rate line entirely (never hardcode / $0.00).
		expect(rateLineParams(cap, "fast")).toBeNull();
	});
});
