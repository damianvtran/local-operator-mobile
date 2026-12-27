/**
 * Custody key enrollment, pair-only header atomicity and shared device_key lock
 * against REAL `identity-transport.ts` + `local-identity.ts` + `install-id.ts`.
 * Only OS/keystore boundaries are seam-injected (in-memory SecureStoreAdapter);
 * push permission is denied throughout to prove custody never depends on it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RelayError } from "@/relay/errors";
import "../local-identity";

const pushSeam = vi.hoisted(() => ({
	requestPermissions: vi.fn(async () => ({ status: "granted" })),
	getPermissions: vi.fn(async () => ({ status: "denied", granted: false })),
}));

vi.hoisted(() => {
	(globalThis as unknown as { __DEV__: boolean }).__DEV__ = true;
});

vi.mock("expo-crypto", () => ({
	randomUUID: () => globalThis.crypto.randomUUID(),
}));
vi.mock("react-native", () => ({
	Platform: { OS: "ios" },
	Linking: { openSettings: async () => {} },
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
vi.mock("expo-notifications", () => ({
	getPermissionsAsync: pushSeam.getPermissions,
	requestPermissionsAsync: pushSeam.requestPermissions,
}));
vi.mock("../../features/operator-pairing/storage", () => ({
	defaultPairingStorage: async () => ({ read: async () => null }),
}));

import type { SecureStoreAdapter } from "@/connection/storage";
import {
	readInstallRecord,
	resetInstallRecordForTests,
} from "@/notifications/install-id";
import { defaultLocationSensorAdapter } from "../client";
import {
	locationCapabilityHeadersSnapshot,
	registerLocationHeaderBootstrap,
} from "../device-headers";
import {
	custodyEnrollPathFromCapabilities,
	ensureLocationIdentityWarm,
	registerLocationIdentityProvider,
	resetLocationIdentityWarmForTests,
	withDeviceKeyMutationLock,
} from "../identity-transport";

interface MemoryStore extends SecureStoreAdapter {
	data: Map<string, string>;
}

function makeStore(initial?: Record<string, string>): MemoryStore {
	const data = new Map<string, string>(Object.entries(initial ?? {}));
	return {
		data,
		async getItemAsync(key: string) {
			return data.get(key) ?? null;
		},
		async setItemAsync(key: string, value: string) {
			data.set(key, value);
		},
		async deleteItemAsync(key: string) {
			data.delete(key);
		},
	};
}

function fakeCapsHttp(
	caps: Record<string, unknown> = {
		location_sensor: {
			available: true,
			version: 1,
			custody_enroll_endpoint: "/api/location-device/enroll",
		},
	},
) {
	const enrollBodies: Array<Record<string, unknown>> = [];
	let enrollImpl: (body: Record<string, unknown>) => Promise<unknown> = async (
		body,
	) => ({
		ok: true,
		device_id: "row-1",
		install_id: body.install_id,
		device_key: "custody-dk-1",
	});
	return {
		enrollBodies,
		setEnrollImpl(fn: (body: Record<string, unknown>) => Promise<unknown>) {
			enrollImpl = fn;
		},
		http: {
			getJson: async (path: string) => {
				expect(path).toBe("/api/sessions");
				return { sessions: [], capabilities: caps };
			},
			postJson: async (path: string, body: Record<string, unknown>) => {
				expect(path).toBe("/api/location-device/enroll");
				enrollBodies.push(body);
				return enrollImpl(body);
			},
		},
	};
}

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function expectNoPair(h: Record<string, string>) {
	expect("X-Lop-Device" in h).toBe(false);
	expect("X-Lop-Device-Key" in h).toBe(false);
	expect("X-Lop-Operator-Device-Id" in h).toBe(false);
}

function expectFullPair(h: Record<string, string>, key: string) {
	expect(h["X-Lop-Device"]).toMatch(UUID_RE);
	expect(h["X-Lop-Device-Key"]).toBe(key);
	expect("X-Lop-Operator-Device-Id" in h).toBe(false);
}

beforeEach(async () => {
	// Touch adapter module path once so client.ts sensor isAvailable probes mocked expo-location cleanly.
	await defaultLocationSensorAdapter.isAvailable();
	registerLocationIdentityProvider(null);
	registerLocationHeaderBootstrap(null);
	resetLocationIdentityWarmForTests();
	resetInstallRecordForTests(makeStore());
	pushSeam.requestPermissions.mockClear();
	pushSeam.getPermissions.mockClear();
});

afterEach(() => {
	vi.useRealTimers();
	registerLocationHeaderBootstrap(null);
	registerLocationIdentityProvider(null);
});

describe("custody device_key acquisition and atomic pair-only headers", () => {
	it("push-declined phone (empty InstallRecord, OS push denied) gets custody pair WITHOUT push permission prompt or /api/push/register", async () => {
		const store = makeStore(); // InstallRecord is null
		resetInstallRecordForTests(store);
		const { http, enrollBodies } = fakeCapsHttp();

		const headers = await ensureLocationIdentityWarm(http);
		expectFullPair(headers, "custody-dk-1");
		expect(headers["X-Lop-App-Capabilities"]).toBe("location_sensor_v1");

		// Enroll body strictly {install_id, platform} — NEVER token/device_id.
		expect(enrollBodies).toHaveLength(1);
		const firstBody = enrollBodies[0] as Record<string, unknown>;
		expect(Object.keys(firstBody).sort()).toEqual(["install_id", "platform"]);
		expect(firstBody.platform).toBe("ios");
		expect(String(firstBody.install_id)).toMatch(UUID_RE);
		expect(firstBody.install_id).toBe(
			(headers["X-Lop-Device"] ?? "").toLowerCase(),
		);

		// Persisted to keystore and reused on subsequent warm calls (no rotation churn).
		const rec = await readInstallRecord();
		expect(rec?.device_key).toBe("custody-dk-1");
		expect(rec?.install_id.toLowerCase()).toBe(firstBody.install_id);

		const again = await ensureLocationIdentityWarm(http);
		expectFullPair(again, "custody-dk-1");
		expect(enrollBodies).toHaveLength(1);
		// Never prompted for push permission (and push status was read 0 times by custody!).
		expect(pushSeam.requestPermissions).not.toHaveBeenCalled();
		expect(pushSeam.getPermissions).not.toHaveBeenCalled();
		// Warm snapshot also pair-only complete.
		expectFullPair(locationCapabilityHeadersSnapshot(), "custody-dk-1");
	});

	it("legacy daemon without custody_enroll_endpoint: uses stored push device_key, else emits NEITHER pair header", async () => {
		const legacyCaps = { location_sensor: { available: true, version: 1 } };
		// 1) No stored device_key: no enroll attempt, no bare X-Lop-Device.
		const empty = fakeCapsHttp(legacyCaps);
		const h1 = await ensureLocationIdentityWarm(empty.http);
		expectNoPair(h1);
		expect(h1["X-Lop-App-Capabilities"]).toBe("location_sensor_v1");
		expect(empty.enrollBodies).toHaveLength(0);

		// 2) Stored push device_key present: reuses it, no enroll POST.
		registerLocationHeaderBootstrap(null);
		resetLocationIdentityWarmForTests();
		const seeded = makeStore();
		resetInstallRecordForTests(seeded);
		const { ensureInstallRecord, writeInstallRecord } = await import(
			"@/notifications/install-id"
		);
		const inst = await ensureInstallRecord();
		await writeInstallRecord({
			...inst,
			device_id: "push-row-9",
			device_key: "push-dk-9",
		});
		const withKey = fakeCapsHttp(legacyCaps);
		const h2 = await ensureLocationIdentityWarm(withKey.http);
		expectFullPair(h2, "push-dk-9");
		expect(h2["X-Lop-Device"]).toBe(inst.install_id.toLowerCase());
		expect(withKey.enrollBodies).toHaveLength(0);
	});

	it("transient enroll failure emits NO pair headers, never throws, and retries successfully after backoff", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_800_000_000_000);
		const { http, enrollBodies, setEnrollImpl } = fakeCapsHttp();
		let fail = true;
		setEnrollImpl(async (body) => {
			if (fail) throw new Error("network unreachable");
			return {
				ok: true,
				device_id: "row-ok",
				install_id: body.install_id,
				device_key: "dk-after-retry",
			};
		});

		const h1 = await ensureLocationIdentityWarm(http);
		expectNoPair(h1);
		expect(locationCapabilityHeadersSnapshot()["X-Lop-Device"]).toBeUndefined();
		expect(enrollBodies).toHaveLength(1);

		// Within backoff window no hammer loop, still pair-less.
		vi.advanceTimersByTime(500);
		const h2 = await ensureLocationIdentityWarm(http);
		expectNoPair(h2);
		expect(enrollBodies).toHaveLength(1);

		// After backoff + server recovery: pair present, failure NOT permanently cached.
		fail = false;
		vi.advanceTimersByTime(2_500);
		const h3 = await ensureLocationIdentityWarm(http);
		expectFullPair(h3, "dk-after-retry");
		expect(enrollBodies).toHaveLength(2);
	});

	it("device_revoked refusal surfaces pair-less WITHOUT retry loop across repeated warm calls", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_800_000_000_000);
		const { http, enrollBodies, setEnrollImpl } = fakeCapsHttp();
		setEnrollImpl(async () => {
			throw new RelayError("origin-refused", "Device revoked", {
				status: 403,
				code: "device_revoked",
				serverError: "Device revoked",
			});
		});
		for (let i = 0; i < 6; i++) {
			vi.advanceTimersByTime(5_000);
			const h = await ensureLocationIdentityWarm(http);
			expectNoPair(h);
		}
		expect(enrollBodies).toHaveLength(1);
	});

	it("coalesces N concurrent warm calls across a slow (>1.2s) keystore read into ONE enroll with zero dropped pair headers", async () => {
		const base = makeStore();
		let firstRead = true;
		const slowStore: SecureStoreAdapter = {
			getItemAsync: async (k) => {
				const val = await base.getItemAsync(k);
				if (firstRead) {
					firstRead = false;
					// Exceed the old 1.2s timeout-race cap; no timeout drops headers now.
					await new Promise((r) => setTimeout(r, 1_350));
				}
				return val;
			},
			setItemAsync: base.setItemAsync.bind(base),
			deleteItemAsync: base.deleteItemAsync.bind(base),
		};
		resetInstallRecordForTests(slowStore);
		const { http, enrollBodies } = fakeCapsHttp();

		const startedAt = Date.now();
		const results = await Promise.all(
			Array.from({ length: 12 }, () => ensureLocationIdentityWarm(http)),
		);
		const elapsed = Date.now() - startedAt;
		expect(elapsed).toBeGreaterThanOrEqual(1_300);
		for (const h of results) expectFullPair(h, "custody-dk-1");
		// Concurrent callers shared ONE flight → exactly ONE enroll POST.
		expect(enrollBodies).toHaveLength(1);
	}, 10_000);

	it("custodyEnrollPathFromCapabilities unwraps /api/sessions envelope and rejects non-local endpoints", () => {
		expect(
			custodyEnrollPathFromCapabilities({
				capabilities: {
					location_sensor: {
						available: true,
						custody_enroll_endpoint: "/api/location-device/enroll",
					},
				},
			}),
		).toBe("/api/location-device/enroll");
		expect(
			custodyEnrollPathFromCapabilities({
				location_sensor: {
					available: true,
					custody_enroll_endpoint: "https://evil.example/enroll",
				},
			}),
		).toBeNull();
		expect(custodyEnrollPathFromCapabilities({})).toBeNull();
	});
});

describe("withDeviceKeyMutationLock serialization", () => {
	it("serializes critical sections FIFO and survives a rejecting section", async () => {
		const order: string[] = [];
		let releaseA: () => void = () => {};
		const _unusedRA = null;
		const gateA = new Promise<void>((r) => {
			releaseA = r;
		});

		const a = withDeviceKeyMutationLock(async () => {
			order.push("A:start");
			await gateA;
			order.push("A:persist");
		});
		// Yield so A enters the critical section before queueing B.
		await Promise.resolve();
		await Promise.resolve();
		const b = withDeviceKeyMutationLock(async () => {
			order.push("B:start");
			order.push("B:persist");
		});

		// Let microtasks settle while A is still blocked: B must NOT have started.
		await new Promise((r) => setTimeout(r, 20));
		expect(order).toEqual(["A:start"]);

		releaseA();
		await Promise.all([a, b]);
		expect(order).toEqual(["A:start", "A:persist", "B:start", "B:persist"]);

		// Rejection never poisons the chain.
		await expect(
			withDeviceKeyMutationLock(async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
		const after = await withDeviceKeyMutationLock(async () => "ok");
		expect(after).toBe("ok");
	});
});
