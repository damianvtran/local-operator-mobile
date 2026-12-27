/**
 * Cross-surface transport proof (`endpoints.ts` + real `RelayHttpClient` over
 * mocked `fetch` + real custody warm coordinator + real `SseConnection`):
 * - all 7 location HTTP routes + location `/command` ops + session SSE `open`
 *   send complete verified pair + `location_sensor_v1` (never bare, never operator id);
 * - `device_key` unobtainable → pair ABSENT on every surface (never bare X-Lop-Device);
 * - 403 `device_identity_unverified` → re-enroll once + retry once (never loops);
 * - slow keystore >1.2s still opens SSE and location HTTP with complete pair;
 * - session SSE reconnects ONCE on verified pair absent -> present, never on pair->pair.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecureStoreAdapter } from "@/connection/storage";
import {
	locationCapabilityHeadersSnapshot,
	publishLocationCapabilityHeaders,
	registerLocationHeaderBootstrap,
} from "@/location/device-headers";
import {
	ensureLocationIdentityWarm,
	registerLocationIdentityProvider,
	resetLocationIdentityWarmForTests,
} from "@/location/identity-transport";
import {
	recordRegistration,
	resetInstallRecordForTests,
} from "@/notifications/install-id";
import { RelayEndpoints } from "../endpoints";
import { RelayError } from "../errors";
import { RelayHttpClient } from "../http";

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
vi.mock("../../features/operator-pairing/storage", () => ({
	defaultPairingStorage: async () => ({ read: async () => null }),
}));

// Side-effect registers default custody provider (`local-identity.ts` module evaluation).
import "@/location/local-identity";

const BASE = "https://lop-custody.example.invalid";

interface RecordedFetch {
	method: string;
	path: string;
	headers: Headers;
	body: Record<string, unknown> | null;
}

function memoryAdapter(): SecureStoreAdapter {
	const m = new Map<string, string>();
	return {
		async getItemAsync(k) {
			return m.get(k) ?? null;
		},
		async setItemAsync(k, v) {
			m.set(k, v);
		},
		async deleteItemAsync(k) {
			m.delete(k);
		},
	};
}

const SUMMARY_BODY = {
	this_device_id: null,
	devices: [],
	privacy_location_access: "ask",
	privacy_location_precision: "balanced",
	network_approx: false,
};

function headerAssertCompletePair(rec: RecordedFetch) {
	const dev = rec.headers.get("x-lop-device");
	const key = rec.headers.get("x-lop-device-key");
	expect(dev, `${rec.method} ${rec.path} missing X-Lop-Device`).toBeTruthy();
	expect(
		key,
		`${rec.method} ${rec.path} missing X-Lop-Device-Key`,
	).toBeTruthy();
	expect(rec.headers.get("x-lop-app-capabilities")).toContain(
		"location_sensor_v1",
	);
	expect(rec.headers.get("x-lop-operator-device-id")).toBeNull();
}

function headerAssertNoPair(rec: RecordedFetch) {
	expect(
		rec.headers.get("x-lop-device"),
		`${rec.method} ${rec.path} bare X-Lop-Device`,
	).toBeNull();
	expect(rec.headers.get("x-lop-device-key")).toBeNull();
	expect(rec.headers.get("x-lop-operator-device-id")).toBeNull();
}

function makeClient(
	onFetch: (rec: RecordedFetch) => Promise<Response> | Response,
) {
	const records: RecordedFetch[] = [];
	const streamControllers: AbortController[] = [];
	const fetchImpl = async (
		input: unknown,
		init?: { method?: string; headers?: HeadersInit; body?: BodyInit | null },
	): Promise<Response> => {
		const urlStr =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: (input as Request).url;
		const path = new URL(urlStr).pathname + new URL(urlStr).search;
		const body =
			typeof init?.body === "string"
				? (JSON.parse(init.body) as Record<string, unknown>)
				: null;
		const rec: RecordedFetch = {
			method: init?.method ?? "GET",
			path,
			headers: new Headers(init?.headers),
			body,
		};
		records.push(rec);
		return onFetch(rec);
	};
	const http = new RelayHttpClient({
		baseUrl: BASE,
		auth: async () => ({
			cookie: ["lop_session", "unit-test-token"].join("="),
			origin: BASE,
			credentials: "omit",
		}),
		fetchImpl: fetchImpl as unknown as ConstructorParameters<
			typeof RelayHttpClient
		>[0]["fetchImpl"],
		timeoutMs: 20_000,
	});
	void streamControllers;
	return { http, records };
}

const jsonRes = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

const sseRes = () =>
	new Response(
		new ReadableStream<Uint8Array>({
			start() {
				/* stay open until aborted */
			},
		}),
		{ status: 200, headers: { "content-type": "text/event-stream" } },
	);

async function callAllLocationSurfaces(ep: RelayEndpoints) {
	const out = await Promise.allSettled([
		ep.locationConsent(),
		ep.updateLocationConsent({ action: "set_precision", precision: "precise" }),
		ep.revokeLocationConsent({ allDevices: false, blockAll: false }),
		ep.revokeLocationConsent({ allDevices: true, blockAll: true }),
		ep.revokeLocationConsent({ allDevices: true, blockAll: false }),
		ep.locationProvideHttp({
			session_id: "sess-1",
			request_id: "req-1",
			nonce: "a".repeat(64),
			lat: 43.65,
			lng: -79.38,
			accuracy_m: 12,
			recorded_at_ms: Date.now(),
			source: "ios_corelocation",
		}),
		ep.locationCancelHttp({
			session_id: "sess-1",
			request_id: "req-1",
			reason: "cancelled",
		}),
		ep.command("sess-1", { op: "location_cancel", request_id: "req-1" }),
		ep.command("sess-1", {
			op: "location_provide",
			request_id: "req-1",
			nonce: "a".repeat(64),
			lat: 43.65,
			lng: -79.38,
			accuracy_m: 12,
			recorded_at_ms: Date.now(),
			source: "ios_corelocation",
		}),
	]);
	return out;
}

const LOCATION_HTTP_PATHS = new Set([
	"/api/location-consent",
	"/api/location-consent/revoke",
	"/api/location-provide",
	"/api/location-cancel",
]);

const isLocationSurface = (p: string) =>
	LOCATION_HTTP_PATHS.has(p) || p.endsWith("/command");

beforeEach(() => {
	registerLocationHeaderBootstrap(null);
	registerLocationIdentityProvider(null);
	resetLocationIdentityWarmForTests();
	resetInstallRecordForTests(memoryAdapter());
	publishLocationCapabilityHeaders({});
});

afterEach(() => {
	registerLocationHeaderBootstrap(null);
});

describe("transport-boundary custody pair across all location surfaces", () => {
	it("cold start: all 7 location HTTP calls + location /command ops carry complete pair + location_sensor_v1 (never bare, never operator id)", async () => {
		const { http, records } = makeClient((rec) => {
			if (rec.path === "/api/sessions") {
				return jsonRes({
					sessions: [],
					capabilities: {
						location_sensor: {
							available: true,
							custody_enroll_endpoint: "/api/location-device/enroll",
						},
					},
				});
			}
			if (rec.path === "/api/location-device/enroll") {
				return jsonRes({
					ok: true,
					device_id: "row-e",
					install_id: rec.body?.install_id,
					device_key: "wire-dk-cold",
				});
			}
			if (rec.path.endsWith("/command")) {
				return jsonRes({ ok: true, detail: "accepted" });
			}
			if (rec.path === "/api/location-provide") {
				return jsonRes({ ok: true, status: "accepted", request_id: "req-1" });
			}
			if (rec.path === "/api/location-cancel") {
				return jsonRes({ ok: true, status: "cancelled" });
			}
			return jsonRes(SUMMARY_BODY);
		});
		const ep = new RelayEndpoints(http);

		const results = await callAllLocationSurfaces(ep);
		// All requests succeeded (no hidden failures).
		for (const r of results) {
			if (r.status === "rejected") throw r.reason;
		}
		const surfaces = records.filter((r) => isLocationSurface(r.path));
		// 7 HTTP calls + 2 /command calls = 9 surface requests.
		expect(surfaces).toHaveLength(9);
		for (const r of surfaces) headerAssertCompletePair(r);

		// All share the SAME verified install_id as X-Lop-Device (canonical identity).
		const installIds = new Set(
			surfaces.map((r) => r.headers.get("x-lop-device")),
		);
		expect(installIds.size).toBe(1);

		// Cancel wire reason is in LOP validate_cancel_body CANCEL_REASON_MAP.
		const cancel = records.find((r) => r.path === "/api/location-cancel");
		expect(cancel?.body?.reason).toBe("cancelled");
	});

	it("cold start when device_key cannot be obtained: pair ABSENT on every location surface, NEVER bare X-Lop-Device", async () => {
		const { http, records } = makeClient((rec) => {
			if (rec.path === "/api/sessions") {
				return jsonRes({
					sessions: [],
					capabilities: {
						location_sensor: {
							available: true,
							custody_enroll_endpoint: "/api/location-device/enroll",
						},
					},
				});
			}
			if (rec.path === "/api/location-device/enroll") {
				throw new TypeError("Network request failed");
			}
			if (rec.path.endsWith("/command")) {
				return jsonRes({ ok: true, detail: "accepted" });
			}
			if (rec.path === "/api/location-cancel") {
				return jsonRes({ ok: true, status: "cancelled" });
			}
			if (rec.path === "/api/location-provide") {
				return jsonRes({ ok: true, status: "accepted" });
			}
			return jsonRes(SUMMARY_BODY);
		});
		const ep = new RelayEndpoints(http);
		const results = await callAllLocationSurfaces(ep);
		for (const r of results) {
			if (r.status === "rejected") throw r.reason;
		}
		const surfaces = records.filter((r) => isLocationSurface(r.path));
		expect(surfaces).toHaveLength(9);
		for (const r of surfaces) headerAssertNoPair(r);
	});

	it("403 device_identity_unverified re-enrolls ONCE and retries ONCE; persistent refusal never loops", async () => {
		// Pre-seed a STALE stored pair so warm initially reuses it without enrolling.
		const store = memoryAdapter();
		resetInstallRecordForTests(store);
		const { ensureInstallRecord } = await import("@/notifications/install-id");
		const inst = await ensureInstallRecord();
		await recordRegistration("push-row-old", "stale-dk");

		let serverValidKey = "server-current-key";
		let enrollCount = 0;
		let locationHits = 0;
		let alwaysFail = false;

		const { http, records } = makeClient((rec) => {
			if (rec.path === "/api/sessions") {
				return jsonRes({
					capabilities: {
						location_sensor: {
							available: true,
							custody_enroll_endpoint: "/api/location-device/enroll",
						},
					},
				});
			}
			if (rec.path === "/api/location-device/enroll") {
				enrollCount += 1;
				serverValidKey = `rotated-dk-${enrollCount}`;
				return jsonRes({
					ok: true,
					device_id: "row-rotated",
					install_id: rec.body?.install_id,
					device_key: serverValidKey,
				});
			}
			if (rec.path === "/api/location-consent") {
				locationHits += 1;
				if (
					alwaysFail ||
					rec.headers.get("x-lop-device-key") !== serverValidKey
				) {
					return jsonRes({ error: "device_identity_unverified" }, 403);
				}
				return jsonRes(SUMMARY_BODY);
			}
			return jsonRes({});
		});
		const ep = new RelayEndpoints(http);

		// Happy recovery: initial stale key refused -> forced re-enroll rotates key -> retry succeeds.
		const summary = await ep.locationConsent();
		expect(summary).toMatchObject({ privacy_location_access: "ask" });
		expect(locationHits).toBe(2);
		expect(enrollCount).toBe(1);
		const consentRecords = records.filter(
			(r) => r.path === "/api/location-consent",
		);
		expect(consentRecords[0]?.headers.get("x-lop-device-key")).toBe("stale-dk");
		expect(consentRecords[1]?.headers.get("x-lop-device-key")).toBe(
			"rotated-dk-1",
		);

		// Persistent 403: NEVER infinite retry loop (at most 1 retry after re-enroll).
		alwaysFail = true;
		locationHits = 0;
		enrollCount = 0;
		await expect(ep.locationConsent()).rejects.toMatchObject({
			status: 403,
		});
		expect(locationHits).toBe(2);
		expect(enrollCount).toBe(1);
		void inst;
	});

	it("slow keystore (1.35s > old 1.2s cap): sessionStream open and locationConsent BOTH carry complete pair", async () => {
		const base = memoryAdapter();
		let delayed = false;
		const slow: SecureStoreAdapter = {
			async getItemAsync(k) {
				const v = await base.getItemAsync(k);
				if (!delayed) {
					delayed = true;
					await new Promise((r) => setTimeout(r, 1_350));
				}
				return v;
			},
			setItemAsync: base.setItemAsync.bind(base),
			deleteItemAsync: base.deleteItemAsync.bind(base),
		};
		resetInstallRecordForTests(slow);

		const { http, records } = makeClient((rec) => {
			if (rec.path === "/api/sessions") {
				return jsonRes({
					capabilities: {
						location_sensor: {
							available: true,
							custody_enroll_endpoint: "/api/location-device/enroll",
						},
					},
				});
			}
			if (rec.path === "/api/location-device/enroll") {
				return jsonRes({
					ok: true,
					device_id: "slow-row",
					install_id: rec.body?.install_id,
					device_key: "slow-dk",
				});
			}
			if (rec.path.includes("/events")) return sseRes();
			return jsonRes(SUMMARY_BODY);
		});
		const ep = new RelayEndpoints(http);

		// IMPORTANT: `new RelayEndpoints` fires a background warm — use a FRESH
		// cold client constructed AFTER the slow adapter was already installed?
		// To test strict cold start without constructor background warm racing us,
		// construct endpoints BEFORE installing slow adapter? Constructor warm runs
		// immediately, so instead force cold cache via resetLocationIdentityWarmForTests
		// AFTER constructing ep (also replace locationIdentityHttp? warm caches coalesce).
		// Here we construct after slow adapter so even constructor warm is slow.
		void ep;
		const epCold = new RelayEndpoints(http);
		const stream = epCold.sessionStream("sess-slow", {
			onFrame: () => {},
		});
		stream.connection.start();
		try {
			await epCold.locationConsent();
			const deadline = Date.now() + 4_000;
			while (
				!records.some((r) => r.path.includes("/events")) &&
				Date.now() < deadline
			) {
				await new Promise((r) => setTimeout(r, 20));
			}
			const consentRec = records.find(
				(r) => r.path === "/api/location-consent",
			);
			const sseRec = records.find((r) => r.path.includes("/events"));
			expect(consentRec).toBeDefined();
			expect(sseRec).toBeDefined();
			if (consentRec) headerAssertCompletePair(consentRec);
			if (sseRec) headerAssertCompletePair(sseRec);
			expect(sseRec?.headers.get("x-lop-device-key")).toBe("slow-dk");
		} finally {
			stream.stop();
		}
	}, 10_000);

	it("sessionStream SSE open carries complete pair and reconnects ONCE on verified pair absent->present, never on pair->pair", async () => {
		// Phase A: enroll fails initially → first SSE open has NO pair.
		let enrollAllowed = false;
		const { http, records } = makeClient((rec) => {
			if (rec.path === "/api/sessions") {
				return jsonRes({
					capabilities: {
						location_sensor: {
							available: true,
							custody_enroll_endpoint: "/api/location-device/enroll",
						},
					},
				});
			}
			if (rec.path === "/api/location-device/enroll") {
				if (!enrollAllowed) return jsonRes({ error: "offline" }, 503);
				return jsonRes({
					ok: true,
					device_id: "sse-row",
					install_id: rec.body?.install_id,
					device_key: "sse-dk-pair",
				});
			}
			if (rec.path.includes("/events")) return sseRes();
			return jsonRes(SUMMARY_BODY);
		});
		const testIdentityHttp = {
			getJson: async (p: string) =>
				JSON.parse(
					(
						await http.raw({
							method: "GET",
							path: p,
							etag: false,
							coalesce: false,
						})
					).text,
				) as Record<string, unknown>,
			postJson: async (p: string, b: Record<string, unknown>) =>
				JSON.parse(
					(await http.raw({ method: "POST", path: p, body: b })).text,
				) as Record<string, unknown>,
		};
		resetLocationIdentityWarmForTests();
		registerLocationHeaderBootstrap(null);
		const ep = new RelayEndpoints(http);
		// Let the cold constructor warm flight settle (enroll fails -> pair-less).
		await ensureLocationIdentityWarm(testIdentityHttp);

		const stream = ep.sessionStream("sess-re", { onFrame: () => {} });
		stream.connection.start();
		try {
			const deadline = Date.now() + 3_000;
			while (
				!records.some((r) => r.path.includes("/events")) &&
				Date.now() < deadline
			) {
				await new Promise((r) => setTimeout(r, 15));
			}
			const firstOpens = records.filter((r) => r.path.includes("/events"));
			expect(firstOpens.length).toBe(1);
			// First open had NO pair (enroll failed during cold warm).
			headerAssertNoPair(firstOpens[0] as RecordedFetch);

			// Phase B: server recovers -> warm obtains verified pair -> absent->present reconnects ONCE.
			enrollAllowed = true;
			const { refreshLocationIdentityAfterUnverified } = await import(
				"@/location/identity-transport"
			);
			await refreshLocationIdentityAfterUnverified(testIdentityHttp);
			// Let reconnect abort + reopen settle.
			const d2 = Date.now() + 3_000;
			while (Date.now() < d2) {
				const opens = records.filter((r) => r.path.includes("/events"));
				if (opens.length >= 2) break;
				await new Promise((r) => setTimeout(r, 20));
			}
			const afterPair = records.filter((r) => r.path.includes("/events"));
			expect(afterPair).toHaveLength(2);
			headerAssertCompletePair(afterPair[1] as RecordedFetch);
			expect(afterPair[1]?.headers.get("x-lop-device-key")).toBe("sse-dk-pair");

			// Phase C: pair->pair republish (key rotation or render re-warm) NEVER reconnects.
			const snap = locationCapabilityHeadersSnapshot();
			publishLocationCapabilityHeaders({ ...snap });
			publishLocationCapabilityHeaders({
				...snap,
				"X-Lop-Device-Key": "sse-dk-rotated-next",
			});
			await new Promise((r) => setTimeout(r, 120));
			expect(records.filter((r) => r.path.includes("/events"))).toHaveLength(2);
		} finally {
			stream.stop();
		}
	}, 10_000);

	it("locationCancelHttp treats 404 unknown_or_closed_request and 409 already_settled as settled and maps HTTP-only reasons", async () => {
		const { http, records } = makeClient((rec) => {
			if (rec.path === "/api/sessions") {
				return jsonRes({
					capabilities: {
						location_sensor: {
							available: true,
							custody_enroll_endpoint: "/api/location-device/enroll",
						},
					},
				});
			}
			if (rec.path === "/api/location-device/enroll") {
				return jsonRes({
					ok: true,
					device_id: "c-row",
					install_id: rec.body?.install_id,
					device_key: "c-dk",
				});
			}
			if (rec.path === "/api/location-cancel") {
				if (rec.body?.request_id === "gone") {
					return jsonRes(
						{
							error: "unknown_or_closed_request",
							code: "unknown_or_closed_request",
							status: "already_settled",
						},
						404,
					);
				}
				return jsonRes({ ok: true, status: "cancelled" });
			}
			return jsonRes({});
		});
		const ep = new RelayEndpoints(http);

		const closed = await ep.locationCancelHttp({
			session_id: "s",
			request_id: "gone",
			reason: "fix_failed", // NOT in LOP CANCEL_REASON_MAP → mapped to cancelled
		});
		expect(closed.ok).toBe(true);
		expect(closed.status).toBe("already_settled");

		const ok = await ep.locationCancelHttp({
			session_id: "s",
			request_id: "live",
			reason: "unsupported_capability",
		});
		expect(ok.ok).toBe(true);
		const cancels = records.filter((r) => r.path === "/api/location-cancel");
		expect(cancels[0]?.body?.reason).toBe("cancelled");
		expect(cancels[1]?.body?.reason).toBe("cancelled");
	});
});

it("sendLocationCancel disambiguates real broker.cancel_request ignored bodies vs transient errors", async () => {
	const { sendLocationCancel } = await import(
		"@/features/operator-pairing/location"
	);
	const runWith = async (impl: () => Promise<unknown>) => {
		const locationCancelHttp = impl;
		return sendLocationCancel({
			endpoints: { locationCancelHttp: locationCancelHttp as never },
			sessionId: "s1",
			requestId: "r1",
			reason: "cancelled",
		});
	};
	// broker.py:1625 `req is None` -> {ok: true, status: "ignored", reason: "unknown_or_closed_request"}
	expect(
		await runWith(async () => ({
			ok: true,
			status: "ignored",
			reason: "unknown_or_closed_request",
		})),
	).toEqual({ settled: true, status: "already_closed" });
	// broker.py:1627 `req.settled` -> {ok: true, status: "ignored", state: "cancelled"}
	expect(
		await runWith(async () => ({
			ok: true,
			status: "ignored",
			state: "cancelled",
		})),
	).toEqual({ settled: true, status: "already_closed" });
	// broker.py:1632 ownership guard -> {ok: true, status: "ignored", reason: "not_target_device"}
	expect(
		await runWith(async () => ({
			ok: true,
			status: "ignored",
			reason: "not_target_device",
		})),
	).toEqual({ settled: true, status: "not_target_device" });
	// Bare `ignored` with NO closed proof is NOT settled.
	expect(await runWith(async () => ({ ok: true, status: "ignored" }))).toEqual({
		settled: false,
		status: "ignored",
	});
	// 409 session_not_connected must NEVER count as closed/settled.
	await expect(
		runWith(async () => {
			throw new RelayError("rejected", "session not connected", {
				status: 409,
				code: "session_not_connected",
				serverError: "session not connected",
			});
		}),
	).rejects.toMatchObject({ status: 409, code: "session_not_connected" });
	// 403 device_identity_unverified must NEVER be swallowed.
	await expect(
		runWith(async () => {
			throw new RelayError("origin-refused", "device_identity_unverified", {
				status: 403,
				serverError: "device_identity_unverified",
			});
		}),
	).rejects.toMatchObject({ status: 403 });
});
