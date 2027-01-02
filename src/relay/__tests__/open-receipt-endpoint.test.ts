/**
 * `RelayEndpoints.openReceipt` over the real HTTP client:
 * - with a stored verified custody pair the one POST goes out to
 *   `/api/interactions/receipt` carrying the `X-Lop-Device` + `X-Lop-Device-Key`
 *   pair and the web client's body shape (six keys, never `surface`);
 * - with no verified pair NOTHING is sent and the call resolves false, so a
 *   credential-less open can never be recorded as `relay-web`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecureStoreAdapter } from "@/connection/storage";
import {
	publishLocationCapabilityHeaders,
	registerLocationHeaderBootstrap,
} from "@/location/device-headers";
import {
	registerLocationIdentityProvider,
	resetLocationIdentityWarmForTests,
} from "@/location/identity-transport";
import {
	ensureInstallRecord,
	recordRegistration,
	resetInstallRecordForTests,
} from "@/notifications/install-id";
import { RelayEndpoints } from "../endpoints";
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

import "@/location/local-identity";

const BASE = "https://lop-receipt.example.invalid";

const BODY = {
	stream_id: "0123456789abcdef0123456789abcdef",
	session_id: "abcdef123456",
	click_ms: 1_700_000_000_000,
	routed_ms: 1_700_000_000_012,
	parsed_ms: 1_700_000_000_080,
	painted_ms: 1_700_000_000_090,
};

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

function makeClient(onFetch: (rec: RecordedFetch) => Response) {
	const records: RecordedFetch[] = [];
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
			cookie: null,
			origin: BASE,
			credentials: "omit",
		}),
		fetchImpl: fetchImpl as unknown as ConstructorParameters<
			typeof RelayHttpClient
		>[0]["fetchImpl"],
		timeoutMs: 20_000,
	});
	return { http, records };
}

const jsonRes = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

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

describe("RelayEndpoints.openReceipt", () => {
	it("posts the bounded body with the verified device pair and never a surface", async () => {
		await ensureInstallRecord();
		await recordRegistration("push-row-1", "stored-device-key");
		const { http, records } = makeClient((rec) => {
			if (rec.path === "/api/interactions/receipt") {
				return jsonRes({ recorded: true });
			}
			return jsonRes({ sessions: [], capabilities: {} });
		});
		const ep = new RelayEndpoints(http);
		const sent = await ep.openReceipt(BODY);
		expect(sent).toBe(true);
		const posts = records.filter(
			(rec) => rec.path === "/api/interactions/receipt",
		);
		expect(posts).toHaveLength(1);
		const post = posts[0];
		if (post === undefined) throw new Error("expected one receipt POST");
		expect(post.method).toBe("POST");
		expect(post.headers.get("x-lop-device")).toBeTruthy();
		expect(post.headers.get("x-lop-device-key")).toBe("stored-device-key");
		expect(post.headers.get("x-lop-operator-device-id")).toBeNull();
		expect(post.body).toEqual(BODY);
		expect(Object.keys(post.body ?? {}).sort()).toEqual([
			"click_ms",
			"painted_ms",
			"parsed_ms",
			"routed_ms",
			"session_id",
			"stream_id",
		]);
		expect("surface" in (post.body ?? {})).toBe(false);
	});

	it("sends nothing when no verified device pair is available", async () => {
		// Install id exists but no custody key (enroll endpoint absent on this relay).
		await ensureInstallRecord();
		const { http, records } = makeClient((rec) => {
			if (rec.path === "/api/sessions") {
				return jsonRes({ sessions: [], capabilities: {} });
			}
			return jsonRes({});
		});
		const ep = new RelayEndpoints(http);
		const sent = await ep.openReceipt(BODY);
		expect(sent).toBe(false);
		expect(
			records.filter((rec) => rec.path === "/api/interactions/receipt"),
		).toHaveLength(0);
	});
});
