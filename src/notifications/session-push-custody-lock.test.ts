/**
 * Cross-module device_key serialization proof: push `registerSessionPushDevice`
 * (`POST /api/push/register` + persist) and custody `ensureLocationIdentityWarm`
 * (`POST /api/location-device/enroll` + persist) BOTH rotate the SAME LOP row's
 * single `device_key`. Runs against real implementations with one fake LOP
 * registry that tracks server-side overlap and last-minted key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SecureStoreAdapter } from "@/connection/storage";
import {
	readInstallRecord,
	resetInstallRecordForTests,
} from "@/notifications/install-id";
import { registerSessionPushDevice } from "@/notifications/session-push-registration";
import "@/location/local-identity";
import { registerLocationHeaderBootstrap } from "@/location/device-headers";
import {
	ensureLocationIdentityWarm,
	registerLocationIdentityProvider,
	resetLocationIdentityWarmForTests,
} from "@/location/identity-transport";

const nativeSeam = vi.hoisted(() => ({
	permissionStatus: "granted",
	registerDeviceCalls: 0,
}));

vi.hoisted(() => {
	(globalThis as unknown as { __DEV__: boolean }).__DEV__ = true;
});

vi.mock("expo-crypto", () => ({
	randomUUID: () => globalThis.crypto.randomUUID(),
}));
vi.mock("react-native", () => ({
	Platform: { OS: "ios" },
}));
vi.mock("expo-constants", () => ({
	default: { expoConfig: { version: "0.0.0", ios: { buildNumber: "953" } } },
}));
vi.mock("expo-secure-store", () => ({
	getItemAsync: async () => null,
	setItemAsync: async () => undefined,
	deleteItemAsync: async () => undefined,
}));
vi.mock("expo-location", () => ({
	getCurrentPositionAsync: async () => ({
		coords: { latitude: 43.65, longitude: -79.38, accuracy: 10 },
	}),
}));
vi.mock("@/notifications/native", () => ({
	notificationsSupported: () => true,
	loadNotifications: async () => ({
		getPermissionsAsync: async () => ({
			status: nativeSeam.permissionStatus,
			granted: nativeSeam.permissionStatus === "granted",
		}),
	}),
	devicePushToken: async () => ({ platform: "ios", token: "os-push-token-1" }),
}));

function makeMemoryStore(): SecureStoreAdapter {
	const map = new Map<string, string>();
	return {
		async getItemAsync(k) {
			return map.get(k) ?? null;
		},
		async setItemAsync(k, v) {
			map.set(k, v);
		},
		async deleteItemAsync(k) {
			map.delete(k);
		},
	};
}

/** Simulated LOP push_devices row with ONE mutable `device_key` hash. */
function fakeLopRegistry(holdMs: number) {
	let seq = 0;
	let currentKey = "";
	let active = 0;
	let maxConcurrentServerMints = 0;
	const mintedOrder: string[] = [];

	const mint = async (): Promise<string> => {
		active += 1;
		maxConcurrentServerMints = Math.max(maxConcurrentServerMints, active);
		seq += 1;
		const minted = `lop-minted-key-${seq}`;
		// Server commits rotation before responding; overlapping clients that
		// persisted out of order would leave the older key in mobile's keystore.
		currentKey = minted;
		mintedOrder.push(minted);
		await new Promise((r) => setTimeout(r, holdMs));
		active -= 1;
		return minted;
	};

	return {
		mint,
		get currentKey() {
			return currentKey;
		},
		get maxConcurrentServerMints() {
			return maxConcurrentServerMints;
		},
		get mintedOrder() {
			return mintedOrder;
		},
	};
}

beforeEach(() => {
	nativeSeam.permissionStatus = "granted";
	registerLocationIdentityProvider(null);
	registerLocationHeaderBootstrap(null);
	resetLocationIdentityWarmForTests();
	resetInstallRecordForTests(makeMemoryStore());
});

describe("push registration and custody enrollment share ONE device_key mutation lock", () => {
	it("concurrent push register and custody enroll never overlap on LOP and keystore holds LOP's last-minted key", async () => {
		for (const holdMs of [80, 30, 120]) {
			registerLocationHeaderBootstrap(null);
			resetLocationIdentityWarmForTests();
			resetInstallRecordForTests(makeMemoryStore());
			const reg = fakeLopRegistry(holdMs);

			const pushClient = {
				registerDevice: async () => {
					nativeSeam.registerDeviceCalls += 1;
					const deviceKey = await reg.mint();
					return { device_id: "row-push", device_key: deviceKey };
				},
			};
			const enrollHttp = {
				getJson: async () => ({
					capabilities: {
						location_sensor: {
							available: true,
							custody_enroll_endpoint: "/api/location-device/enroll",
						},
					},
				}),
				postJson: async () => {
					const deviceKey = await reg.mint();
					return {
						ok: true,
						device_id: "row-custody",
						device_key: deviceKey,
					};
				},
			};

			const [pushRes, warmHeaders] = await Promise.all([
				registerSessionPushDevice(pushClient, {
					routeKey: `route-${holdMs}-${Date.now()}`,
					force: true,
				}),
				ensureLocationIdentityWarm(enrollHttp),
			]);

			expect(pushRes.outcome).toBe("registered");
			// Mutex proof: at no point were two device_key-minting requests in flight at LOP.
			expect(reg.maxConcurrentServerMints).toBe(1);
			// The keystore's device_key MUST be LOP's current (last-minted) key —
			// not an earlier key rotated out by the overlapping caller.
			const stored = await readInstallRecord();
			expect(stored?.device_key).toBe(reg.currentKey);
			expect(stored?.device_key).toBe(reg.mintedOrder.at(-1));
			// Warm headers also carry the surviving pair (complete or re-synced).
			if ("X-Lop-Device" in warmHeaders) {
				expect("X-Lop-Device-Key" in warmHeaders).toBe(true);
			}
		}
	});

	it("push-declined phone skips push register but custody enroll still produces full pair", async () => {
		nativeSeam.permissionStatus = "denied";
		resetInstallRecordForTests(makeMemoryStore());
		const reg = fakeLopRegistry(10);
		let pushPosted = 0;
		const pushRes = await registerSessionPushDevice(
			{
				registerDevice: async () => {
					pushPosted += 1;
					return { device_id: "x", device_key: "never" };
				},
			},
			{ routeKey: "denied-route", force: true },
		);
		expect(pushRes.outcome).toBe("permission");
		expect(pushPosted).toBe(0);

		const headers = await ensureLocationIdentityWarm({
			getJson: async () => ({
				capabilities: {
					location_sensor: {
						available: true,
						custody_enroll_endpoint: "/api/location-device/enroll",
					},
				},
			}),
			postJson: async () => ({
				ok: true,
				device_id: "custody-only",
				device_key: await reg.mint(),
			}),
		});
		expect(headers["X-Lop-Device"]).toBeTruthy();
		expect(headers["X-Lop-Device-Key"]).toBe(reg.currentKey);
		const stored = await readInstallRecord();
		expect(stored?.device_key).toBe(reg.currentKey);
	});
});
