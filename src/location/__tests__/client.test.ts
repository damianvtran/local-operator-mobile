import { describe, expect, it, vi } from "vitest";
import {
	createLocationSensorAdapter,
	LocationCaptureError,
	type LocationModuleLike,
} from "../client";

const position = (
	overrides: Partial<{
		latitude: number;
		longitude: number;
		accuracy: number | null;
		timestamp: number;
	}> = {},
) => ({
	coords: {
		latitude: overrides.latitude ?? 43.653225,
		longitude: overrides.longitude ?? -79.383186,
		accuracy: overrides.accuracy === undefined ? 12.3 : overrides.accuracy,
	},
	timestamp: overrides.timestamp ?? 1798000000123,
});

function fakeModule(
	overrides: Partial<LocationModuleLike> = {},
): LocationModuleLike {
	return {
		LocationAccuracy: { Low: 2, Balanced: 3, High: 4 },
		getForegroundPermissionsAsync: vi.fn(async () => ({
			status: "granted",
			granted: true,
			canAskAgain: true,
		})),
		requestForegroundPermissionsAsync: vi.fn(async () => ({
			status: "granted",
			granted: true,
			canAskAgain: true,
		})),
		getCurrentPositionAsync: vi.fn(async () => position()),
		getLastKnownPositionAsync: vi.fn(async () => null),
		...overrides,
	};
}

describe("lazy expo-location boundary", () => {
	it("returns null module and isAvailable=false when import fails (old OTA binary)", async () => {
		const loader = vi.fn(async () => {
			throw new Error("native module ExpoLocation not found");
		});
		const adapter = createLocationSensorAdapter(loader as never);
		expect(await adapter.isAvailable()).toBe(false);
		expect(await adapter.checkForegroundPermission()).toBeNull();
		await expect(adapter.captureOnce("balanced", 100)).rejects.toBeInstanceOf(
			LocationCaptureError,
		);
		// Cached loader failure — never re-imports on every render.
		expect(loader).toHaveBeenCalledTimes(1);
	});

	it("reads foreground permission fresh on every check and maps reduced/coarse accuracy", async () => {
		const getPerm = vi
			.fn()
			.mockResolvedValueOnce({
				status: "granted",
				granted: true,
				canAskAgain: true,
				ios: { scope: "whenInUse", accuracy: "reduced" },
			})
			.mockResolvedValueOnce({
				status: "denied",
				granted: false,
				canAskAgain: false,
				android: { accuracy: "none" },
			});
		const adapter = createLocationSensorAdapter(async () =>
			fakeModule({ getForegroundPermissionsAsync: getPerm }),
		);
		const first = await adapter.checkForegroundPermission();
		expect(first).toEqual({
			granted: true,
			status: "granted",
			canAskAgain: true,
			osReducedAccuracy: true,
		});
		const second = await adapter.checkForegroundPermission();
		expect(second?.status).toBe("denied");
		expect(second?.canAskAgain).toBe(false);
		expect(second?.osReducedAccuracy).toBe(true);
		expect(getPerm).toHaveBeenCalledTimes(2);
	});

	it("maps coarse/balanced/precise to Low/Balanced/High and never shows settings dialog", async () => {
		const getCurrent = vi.fn(async () => position());
		const mod = fakeModule({ getCurrentPositionAsync: getCurrent });
		const adapter = createLocationSensorAdapter(async () => mod);
		for (const [precision, expected] of [
			["coarse", 2],
			["balanced", 3],
			["precise", 4],
		] as const) {
			const fix = await adapter.captureOnce(precision, 500);
			expect(getCurrent).toHaveBeenLastCalledWith({
				accuracy: expected,
				mayShowUserSettingsDialog: false,
			});
			expect(fix.accuracyM).toBe(12.3);
			expect(fix.recordedAtMs).toBe(1798000000123);
			expect(["ios_corelocation", "android_fused"]).toContain(fix.source);
		}
	});

	it("falls back to last-known within 45s carrying its real timestamp, else throws fix_failed", async () => {
		const staleTs = Date.now() - 10_000;
		const getCurrent = vi.fn(
			() => new Promise<never>(() => {}), // never resolves → hits timeout
		);
		const lastKnown = vi.fn(async () => position({ timestamp: staleTs }));
		const adapter = createLocationSensorAdapter(async () =>
			fakeModule({
				getCurrentPositionAsync: getCurrent,
				getLastKnownPositionAsync: lastKnown,
			}),
		);
		const fix = await adapter.captureOnce("balanced", 20);
		expect(fix.recordedAtMs).toBe(staleTs);
		expect(lastKnown).toHaveBeenCalledWith({ maxAge: 45_000 });

		const noLast = createLocationSensorAdapter(async () =>
			fakeModule({
				getCurrentPositionAsync: vi.fn(() => new Promise<never>(() => {})),
				getLastKnownPositionAsync: vi.fn(async () => null),
			}),
		);
		await expect(noLast.captureOnce("balanced", 20)).rejects.toThrow(
			LocationCaptureError,
		);
	});
});

describe("captureOnce minRecordedAtMs freshness floor (M2)", () => {
	it("rejects pre-prompt last-known cached fixes instead of returning guaranteed 409 bytes", async () => {
		const promptMs = Date.now();
		const prePromptTs = promptMs - 20_000;
		const mod = fakeModule({
			getCurrentPositionAsync: vi.fn(async () =>
				position({ timestamp: prePromptTs }),
			),
			getLastKnownPositionAsync: vi.fn(async () =>
				position({ timestamp: prePromptTs }),
			),
		});
		const adapter = createLocationSensorAdapter(async () => mod);
		await expect(
			adapter.captureOnce("balanced", 100, { minRecordedAtMs: promptMs }),
		).rejects.toBeInstanceOf(LocationCaptureError);
		expect(mod.getLastKnownPositionAsync).toHaveBeenCalledTimes(1);
	});

	it("accepts last-known fix newer than prompt created_at_ms inside bounded budget", async () => {
		const promptMs = Date.now() - 5_000;
		const freshTs = promptMs + 1_000;
		const mod = fakeModule({
			getCurrentPositionAsync: vi.fn(() => new Promise<never>(() => {})),
			getLastKnownPositionAsync: vi.fn(async () =>
				position({ timestamp: freshTs }),
			),
		});
		const adapter = createLocationSensorAdapter(async () => mod);
		const fix = await adapter.captureOnce("balanced", 50, {
			minRecordedAtMs: promptMs,
		});
		expect(fix.recordedAtMs).toBe(freshTs);
	});
});
