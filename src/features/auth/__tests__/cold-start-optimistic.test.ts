import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RadientTokens, TunnelSession } from "@/connection";
import type { SavedComputer } from "@/connection/saved-computers";
import { configureStartupAuthorizationStorage } from "@/connection/startup-authorization";
import {
	memorySecureStore,
	SecureStorage,
	SecureStoreUnavailableError,
} from "@/connection/storage";
import { optimisticColdStartComputer } from "@/features/auth/cold-start-computer";
import type { ColdStartCredentials } from "@/features/auth/tunnel-storage";
import {
	OUTBOX_INDEX_KEY,
	OUTBOX_KEY_PREFIX,
	outbox,
} from "@/features/session/outbox";
import { reopenPrivateWrites } from "@/features/session/scoped-storage";
import { installDomShim } from "@/testing/dom-shim";

const HOST = "0123456789abcdef0123456789abcdef-lop.radienthq.com";
const ACCOUNT_ID = "acct-opt-1";
const TUNNEL_ID = "tun-opt-1";

const harness = vi.hoisted(() => ({
	creds: {
		tombstone: false,
		savedTunnel: null,
		oauth: null,
		tunnelSession: null,
		savedComputers: [],
		oauthUnavailable: false,
	} as ColdStartCredentials,
	deviceMap: new Map<string, string>(),
	deviceKeysCalls: 0,
	deviceGetCalls: 0,
}));

vi.mock("react-native", () => ({
	Platform: { OS: "ios" },
	AppState: {
		currentState: "active",
		addEventListener: () => ({ remove: () => {} }),
	},
}));

vi.mock("expo-crypto", async () => {
	const crypto = await import("node:crypto");
	return {
		randomUUID: () => crypto.randomUUID(),
		getRandomBytesAsync: async (n: number) =>
			new Uint8Array(crypto.randomBytes(n)),
		digestStringAsync: async (_alg: string, value: string) =>
			crypto.createHash("sha256").update(value).digest("hex"),
		CryptoDigestAlgorithm: { SHA256: "SHA-256" },
	};
});

vi.mock("@/features/session/native-private-store", () => ({
	nativePrivateStore: () => ({
		get: async () => null,
		set: async () => {},
		remove: async () => {},
		keys: async () => [],
		clear: async () => {},
	}),
	eraseNativePrivateInstallation: async () => {},
}));

vi.mock("@/features/session/device-storage", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/features/session/device-storage")>();
	return {
		...actual,
		clearAuthorizationData: async () => {},
		prepareOrdinaryPrivateStorage: async () => {},
		deviceStore: {
			get: async (k: string) => {
				harness.deviceGetCalls += 1;
				return harness.deviceMap.get(k) ?? null;
			},
			set: async (k: string, v: string) => {
				harness.deviceMap.set(k, v);
			},
			remove: async (k: string) => {
				harness.deviceMap.delete(k);
			},
			keys: async () => {
				harness.deviceKeysCalls += 1;
				return [...harness.deviceMap.keys()];
			},
		},
	};
});

vi.mock("@/features/session/picker-cache", () => ({
	clearNativePickerCache: vi.fn(async () => {}),
}));
vi.mock("@/features/session/picker-privacy", () => ({
	pickerPrivacy: { withdraw: vi.fn(), restore: vi.fn() },
}));

vi.mock("@/features/session/warm-store", () => ({
	warmCache: {
		loadList: vi.fn(async () => null),
		saveList: vi.fn(async () => true),
		loadSession: vi.fn(async () => null),
		saveSession: vi.fn(async () => true),
		scheduleSaveSession: vi.fn(),
		flush: vi.fn(async () => {}),
		forgetSaved: vi.fn(),
	},
	pushComputerHandles: {
		lookup: vi.fn(async () => null),
		remember: vi.fn(async () => {}),
		forgetCustomRoutes: vi.fn(async () => {}),
		forgetRoute: vi.fn(async () => {}),
		forgetMemory: vi.fn(),
	},
	clearWarmCache: vi.fn(async () => {}),
}));

vi.mock("@/features/auth/tunnel-storage", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/features/auth/tunnel-storage")>();
	return {
		...actual,
		readColdStartCredentials: vi.fn(async () => harness.creds),
		readSavedTunnel: vi.fn(async () => harness.creds.savedTunnel),
		readStoredOauth: vi.fn(async () => {
			if (harness.creds.oauthUnavailable) {
				throw new SecureStoreUnavailableError("locked", "lop.mobile.oauth");
			}
			return harness.creds.tombstone ? null : harness.creds.oauth;
		}),
		readStoredTunnelSession: vi.fn(async () => harness.creds.tunnelSession),
		readSavedComputers: vi.fn(async () => harness.creds.savedComputers),
		writeStoredTunnelSession: vi.fn(async () => {}),
		writeStoredOauth: vi.fn(async () => ({ persistent: true })),
		clearStoredOauth: vi.fn(async () => {}),
		clearStoredCredentials: vi.fn(async () => {}),
		removeSavedTunnel: vi.fn(async () => {}),
		writeSavedTunnel: vi.fn(async () => ({ persistent: true })),
		rememberLiveComputer: vi.fn(async () => null),
		readHiddenTunnelIds: vi.fn(async () => []),
	};
});

import {
	ConnectionProvider,
	configStore,
	connectionStore,
	currentWarmScope,
	listStore,
	useConnection,
} from "@/features/auth/connection-provider";
import { ledgerFor, resumeHeld } from "@/features/session/outbox-host";
import { sessions } from "@/features/session/runtime";
import { catalogueStore } from "@/state/catalogue-store";

function validOauth(overrides: Partial<RadientTokens> = {}): RadientTokens {
	return {
		access: "rad-access-token",
		refresh: "rad-refresh-token",
		expires_at: Date.now() + 3600_000,
		account_label: "tester",
		account_id: ACCOUNT_ID,
		scope: "openid profile",
		token_type: "Bearer",
		...overrides,
	};
}

function validTunnelSession(
	overrides: Partial<TunnelSession> = {},
): TunnelSession {
	return {
		tunnelId: TUNNEL_ID,
		hostname: HOST,
		grant: "grant-val",
		grantExpiresAt: Date.now() + 300_000,
		refreshHandle: "refresh-handle-val",
		refreshExpiresAt: Date.now() + 86_400_000,
		mintedAt: Date.now() - 60_000,
		...overrides,
	};
}

function validSavedComputer(
	overrides: Partial<Extract<SavedComputer, { transport: "radient" }>> = {},
): Extract<SavedComputer, { transport: "radient" }> {
	return {
		id: "comp-1",
		transport: "radient",
		tunnelId: TUNNEL_ID,
		hostname: HOST,
		name: "Work MacBook",
		account: ACCOUNT_ID,
		addedAt: Date.now() - 86_400_000,
		lastUsedAt: Date.now() - 60_000,
		hidden: false,
		identity: null,
		...overrides,
	};
}

describe("optimisticColdStartComputer preconditions (fail-closed)", () => {
	it("returns target only when account_id, non-hidden last-used computer, and adoptable tunnel session all match", () => {
		const now = Date.now();
		const target = optimisticColdStartComputer({
			oauth: validOauth(),
			saved: [validSavedComputer()],
			tunnelSession: validTunnelSession(),
			now,
		});
		expect(target).not.toBeNull();
		expect(target?.computer.tunnelId).toBe(TUNNEL_ID);
		expect(target?.adopted.grant).toBe("grant-val");
	});

	it("returns null on hidden computer, wrong account, missing account_id, hostname mismatch, or expired tunnel session", () => {
		const now = Date.now();
		expect(
			optimisticColdStartComputer({
				oauth: validOauth(),
				saved: [validSavedComputer({ hidden: true })],
				tunnelSession: validTunnelSession(),
				now,
			}),
		).toBeNull();
		expect(
			optimisticColdStartComputer({
				oauth: validOauth({ account_id: "other-account" }),
				saved: [validSavedComputer()],
				tunnelSession: validTunnelSession(),
				now,
			}),
		).toBeNull();
		expect(
			optimisticColdStartComputer({
				oauth: validOauth({ account_id: null }),
				saved: [validSavedComputer()],
				tunnelSession: validTunnelSession(),
				now,
			}),
		).toBeNull();
		expect(
			optimisticColdStartComputer({
				oauth: validOauth(),
				saved: [validSavedComputer()],
				tunnelSession: validTunnelSession({
					hostname: "fedcba9876543210fedcba9876543210-lop.radienthq.com",
				}),
				now,
			}),
		).toBeNull();
		expect(
			optimisticColdStartComputer({
				oauth: validOauth(),
				saved: [validSavedComputer()],
				tunnelSession: validTunnelSession({
					grantExpiresAt: now - 10_000,
					refreshExpiresAt: now - 1_000,
				}),
				now,
			}),
		).toBeNull();
		expect(
			optimisticColdStartComputer({
				oauth: validOauth(),
				saved: [validSavedComputer()],
				tunnelSession: null,
				now,
			}),
		).toBeNull();
	});
});

describe("ConnectionProvider optimistic cold start, revocation teardown, and stable relay", () => {
	const cleanups: Array<() => Promise<void>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			await fn?.();
		}
		vi.unstubAllGlobals();
	});

	async function runProviderScenario(config: {
		tunnelsStatus: number;
		tunnelsBody: unknown;
		tombstone?: boolean;
		oauthUnavailable?: boolean;
		tunnelsDelayMs?: number;
		onDiscoveryStarted?: (
			conn: ReturnType<typeof useConnection>,
		) => Promise<void> | void;
	}) {
		const authStorage = new SecureStorage(memorySecureStore());
		configureStartupAuthorizationStorage({
			read: () => authStorage.readStartupAuthorization(),
			write: (record) => authStorage.writeStartupAuthorization(record),
		});
		connectionStore.getState().endRoute();
		listStore.getState().reset();
		sessions.getState().reset();
		catalogueStore.getState().reset();
		configStore.getState().reset();

		const requestedPaths: Array<{
			path: string;
			search: string;
			at: number;
		}> = [];
		let tunnelsRespondedAt = Number.POSITIVE_INFINITY;
		const startMs = performance.now();
		const openRes = new Set<ServerResponse>();
		let latestConn: ReturnType<typeof useConnection> | null = null;

		const server = createServer((req: IncomingMessage, res: ServerResponse) => {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			requestedPaths.push({
				path: url.pathname,
				search: url.search,
				at: performance.now() - startMs,
			});
			if (url.pathname === "/v1/tunnels") {
				if (config.onDiscoveryStarted && latestConn) {
					void config.onDiscoveryStarted(latestConn);
				}
				setTimeout(() => {
					tunnelsRespondedAt = performance.now() - startMs;
					res.writeHead(config.tunnelsStatus, {
						"content-type": "application/json",
					});
					res.end(JSON.stringify(config.tunnelsBody));
				}, config.tunnelsDelayMs ?? 120);
				return;
			}
			if (url.pathname === "/v1/auth/oauth/token") {
				res.writeHead(400, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "invalid_grant" }));
				return;
			}
			if (url.pathname === "/api/sessions/events") {
				// Enforce REAL Python `daemon.py:9370` semantics: only stamp `digest`
				// when `?have=` is present OR `?delta=1` is requested!
				const wantDigest =
					url.searchParams.has("have") || url.searchParams.get("delta") === "1";
				const body = wantDigest
					? { sessions: [], degraded: [], capabilities: {}, digest: "list-d1" }
					: { sessions: [], degraded: [], capabilities: {} };
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(`event: sessions\ndata: ${JSON.stringify(body)}\n\n`);
				openRes.add(res);
				req.on("close", () => openRes.delete(res));
				return;
			}
			if (url.pathname === "/api/config/events") {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(
					`event: config\ndata: ${JSON.stringify({ language: "en", changed_keys: [] })}\n\n`,
				);
				openRes.add(res);
				req.on("close", () => openRes.delete(res));
				return;
			}
			if (url.pathname === "/api/models") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						models: [{ id: "m1", label: "Model 1", provider: "test" }],
						default: "m1",
					}),
				);
				return;
			}
			if (url.pathname === "/api/sessions") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ sessions: [], degraded: [] }));
				return;
			}
			res.writeHead(404);
			res.end("{}");
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const addr = server.address();
		const port = typeof addr === "object" && addr ? addr.port : 0;
		const base = `http://127.0.0.1:${port}`;

		const origFetch = globalThis.fetch.bind(globalThis);
		vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
			const raw =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (raw.includes("radienthq.com") || raw.includes("api.radient")) {
				const parsed = new URL(raw);
				return origFetch(`${base}${parsed.pathname}${parsed.search}`, init);
			}
			return origFetch(input, init);
		});

		harness.creds = {
			tombstone: config.tombstone === true,
			savedTunnel: null,
			oauth: config.tombstone || config.oauthUnavailable ? null : validOauth(),
			tunnelSession:
				config.tombstone || config.oauthUnavailable
					? null
					: validTunnelSession(),
			savedComputers:
				config.tombstone || config.oauthUnavailable
					? []
					: [validSavedComputer()],
			oauthUnavailable: config.oauthUnavailable === true,
		};

		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		let relayChanges = 0;
		let prevRelay: unknown = null;
		let modelsEffectRuns = 0;

		function Probe() {
			const conn = useConnection();
			latestConn = conn;
			if (prevRelay !== null && prevRelay !== conn.relay) {
				relayChanges += 1;
			}
			prevRelay = conn.relay;
			useEffect(() => {
				const client = conn.relay();
				if (!client) return;
				modelsEffectRuns += 1;
				void client.models().catch(() => {});
			}, [conn.relay]);
			return null;
		}

		cleanups.push(async () => {
			await act(async () => root.unmount());
			dom.dispose();
			for (const r of openRes) r.end();
			openRes.clear();
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		});

		await act(async () => {
			root.render(
				createElement(ConnectionProvider, null, createElement(Probe)),
			);
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 260));
		});

		return {
			connectionStore,
			listStore,
			requestedPaths,
			tunnelsRespondedAt,
			relayChanges,
			modelsEffectRuns,
			base,
		};
	}

	it("connects optimistically in parallel with /v1/tunnels, requests ?have= to populate listStore.lastDigest on frame 1, and keeps relay stable", async () => {
		const res = await runProviderScenario({
			tunnelsStatus: 200,
			tunnelsBody: {
				msg: "ok",
				result: [
					{
						id: TUNNEL_ID,
						name: "Work MacBook",
						hostname: HOST,
						status: "active",
						updated_at: "2026-12-08T20:00:00Z",
						billing: { active: true, eligible: true },
						harnesses: [
							{ id: "local-operator", enabled: true, hostname: HOST },
						],
					},
				],
			},
		});
		expect(res.connectionStore.getState().phase).toBe("live");
		expect(res.listStore.getState().liveFrameAt).not.toBeNull();
		// Real daemon.py:9370 semantics: first seed only stamps digest because client sent `?have=`!
		expect(res.listStore.getState().lastDigest).toBe("list-d1");
		expect(res.requestedPaths.some((r) => r.path === "/v1/tunnels")).toBe(true);
		expect(
			res.requestedPaths.some((r) => r.path === "/api/sessions/events"),
		).toBe(true);
		// Optimistic SSE fired IN PARALLEL with /v1/tunnels (arrived BEFORE /v1/tunnels even responded!)
		const tunnelsReq = res.requestedPaths.find((r) => r.path === "/v1/tunnels");
		const sseReq = res.requestedPaths.find(
			(r) => r.path === "/api/sessions/events",
		);
		expect(tunnelsReq).toBeDefined();
		expect(sseReq).toBeDefined();
		if (tunnelsReq && sseReq) {
			expect(sseReq.at).toBeLessThan(res.tunnelsRespondedAt);
			expect(new URLSearchParams(sseReq.search).has("have")).toBe(true);
		}
		// Stable relay fired /api/models exactly ONCE!
		expect(res.modelsEffectRuns).toBe(1);
		expect(res.relayChanges).toBeLessThanOrEqual(1);
	});

	it("runs full route teardown (stores, warm scope, route) when /v1/tunnels returns 401 unauthorized", async () => {
		const res = await runProviderScenario({
			tunnelsStatus: 401,
			tunnelsBody: { error: "unauthorized" },
		});
		const state = res.connectionStore.getState();
		expect(state.route).toBeNull();
		expect(state.surface).toBe("sign-in");
		expect(state.detail).toBe("Your Radient session expired.");
		expect(res.listStore.getState().frameCount).toBe(0);
		expect(Object.keys(sessions.getState().entries)).toHaveLength(0);
		expect(Object.keys(catalogueStore.getState().scopes)).toHaveLength(0);
		expect(currentWarmScope()).toBeNull();
	});

	it("runs full route teardown when /v1/tunnels succeeds without the optimistic tunnel, preserving discovered computers", async () => {
		const otherHost = "fedcba9876543210fedcba9876543210-lop.radienthq.com";
		const res = await runProviderScenario({
			tunnelsStatus: 200,
			tunnelsBody: {
				msg: "ok",
				result: [
					{
						id: "tun-other-2",
						name: "Studio Mac",
						hostname: otherHost,
						status: "active",
						updated_at: "2026-12-08T20:00:00Z",
						billing: { active: true, eligible: true },
						harnesses: [
							{ id: "local-operator", enabled: true, hostname: otherHost },
						],
					},
				],
			},
		});
		const state = res.connectionStore.getState();
		expect(state.route).toBeNull();
		expect(res.listStore.getState().frameCount).toBe(0);
		expect(currentWarmScope()).toBeNull();
		// Freshly discovered computers stay available for the picker screen!
		expect(state.computers.map((c) => c.tunnelId)).toEqual(["tun-other-2"]);
	});

	it("tears down optimistic route when /v1/tunnels reports a changed hostname for the same tunnelId", async () => {
		const rotatedHost = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lop.radienthq.com";
		const res = await runProviderScenario({
			tunnelsStatus: 200,
			tunnelsBody: {
				msg: "ok",
				result: [
					{
						id: TUNNEL_ID,
						name: "Work MacBook",
						hostname: rotatedHost,
						status: "active",
						updated_at: "2026-12-08T20:05:00Z",
						billing: { active: true, eligible: true },
						harnesses: [
							{ id: "local-operator", enabled: true, hostname: rotatedHost },
						],
					},
				],
			},
		});
		const state = res.connectionStore.getState();
		expect(state.route).toBeNull();
		expect(res.listStore.getState().frameCount).toBe(0);
		expect(currentWarmScope()).toBeNull();
		expect(state.computers[0]?.hostname).toBe(rotatedHost);
	});

	it("does not clobber a manual route switch performed while background discovery is in flight", async () => {
		let switched = false;
		const res = await runProviderScenario({
			tunnelsStatus: 200,
			tunnelsDelayMs: 90,
			tunnelsBody: { msg: "ok", result: [] },
			onDiscoveryStarted: () => {
				if (switched) return;
				switched = true;
				// Simulate the user manually switching to a custom route mid-discovery.
				setTimeout(() => {
					connectionStore.getState().startRoute({
						mode: "custom",
						baseUrl: "http://127.0.0.1:9",
						allowInsecure: true,
					});
				}, 15);
			},
		});
		const state = res.connectionStore.getState();
		expect(state.route).toEqual({
			mode: "custom",
			baseUrl: "http://127.0.0.1:9",
			allowInsecure: true,
		});
	});

	it("tombstone never auto-connects or hits /v1/tunnels", async () => {
		const res = await runProviderScenario({
			tombstone: true,
			tunnelsStatus: 200,
			tunnelsBody: { msg: "ok", result: [] },
		});
		expect(res.connectionStore.getState().route).toBeNull();
		expect(res.requestedPaths).toEqual([]);
	});
});

describe("OutboxHost O(1) index, one-time legacy migration, and background gating", () => {
	afterEach(() => {
		outbox.abandonAll();
		vi.restoreAllMocks();
	});

	it("migrates legacy outbox keys once, then resumes in O(1) without calling store.keys()", async () => {
		const suffix = ":authorization:scope-1";
		harness.deviceMap.clear();
		harness.deviceKeysCalls = 0;
		harness.deviceGetCalls = 0;
		for (let i = 0; i < 50; i += 1) {
			harness.deviceMap.set(`lo-mobile-draft:${i}${suffix}`, `draft-${i}`);
		}
		harness.deviceMap.set(`${OUTBOX_KEY_PREFIX}legacy-sess${suffix}`, "1");

		const resumeSpy = vi
			.spyOn(outbox, "resume")
			.mockImplementation(async () => {});
		reopenPrivateWrites("scope-1");

		// First resume: no index yet -> 1 legacy keys() migration + writes OUTBOX_INDEX_KEY.
		await resumeHeld("scope-1");
		expect(harness.deviceKeysCalls).toBe(1);
		expect(harness.deviceMap.get(`${OUTBOX_INDEX_KEY}${suffix}`)).toBe(
			'["legacy-sess"]',
		);
		expect(resumeSpy).toHaveBeenCalledTimes(1);

		// Second resume: index exists -> O(1) single get, ZERO keys() calls!
		harness.deviceGetCalls = 0;
		await resumeHeld("scope-1");
		expect(harness.deviceKeysCalls).toBe(1);
		expect(harness.deviceGetCalls).toBe(1);

		// ledgerFor add/remove updates the index in place without scanning keys().
		const ledger = ledgerFor("scope-1");
		await ledger.add("sess-new");
		expect(
			JSON.parse(harness.deviceMap.get(`${OUTBOX_INDEX_KEY}${suffix}`) ?? "[]"),
		).toEqual(["legacy-sess", "sess-new"]);
		await ledger.remove("legacy-sess");
		expect(
			JSON.parse(harness.deviceMap.get(`${OUTBOX_INDEX_KEY}${suffix}`) ?? "[]"),
		).toEqual(["sess-new"]);
		expect(harness.deviceKeysCalls).toBe(1);
	});
});
