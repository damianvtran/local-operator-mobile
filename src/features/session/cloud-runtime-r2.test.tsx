import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloudError, createCloudClient } from "@/connection/cloud-client";
import {
	cloudProjectionFor,
	createCloudEndpoints,
} from "@/connection/cloud-endpoints";
import { cloudSessionListStore } from "@/features/cloud-session/cloud-session-list";
import { useCloudSessionSettings } from "@/features/cloud-session/use-cloud-session-settings";
import { useCloudCapacitySlice } from "@/features/cloud-target/cloud-capacity-store";
import { selectCloudNewChatTarget } from "@/features/cloud-target/cloud-target-store";
import {
	useCloudAvailability,
	useCloudCapacity,
} from "@/features/cloud-target/use-cloud-capacity";
import { useHomeCloudTarget } from "@/features/cloud-target/use-home-cloud-target";
import { sessions } from "@/features/session/runtime";
import { useSessionRuntime } from "@/features/session/use-session";
import { installDomShim } from "@/testing/dom-shim";

const h = vi.hoisted(() => ({
	revision: 1,
	withdrawn: false,
	accountId: "acct-1" as string | null,
	signedIn: true,
	phase: "live",
	coldStartSettled: true,
	openStream: null as
		| null
		| ((
				sid: string,
				opts: { signal?: AbortSignal },
		  ) => Promise<{
				reader: ReadableStreamDefaultReader<Uint8Array>;
				release: () => Promise<void>;
		  }>),
	getSession: null as null | ((sid: string) => Promise<unknown>),
	capacityFetch: null as null | ((...args: unknown[]) => Promise<void>),
}));

vi.mock("@/features/auth/connection-provider", () => {
	const access = vi.fn(async () => "tok-oauth");
	const cloudAccess = async () => (h.withdrawn ? null : "tok-cloud");
	const state = () => ({
		route: { mode: "lan", baseUrl: "https://relay.invalid" },
		phase: "live",
		revision: h.revision,
		tunnelId: null,
		capabilities: {},
		sessions: [],
		liveFrameAt: null,
	});
	return {
		useConnection: () => ({
			coldStartSettled: h.coldStartSettled,
			lastError: null,
			radientSignedIn: h.signedIn,
			radientAccountId: h.accountId,
			radientAccessToken: access,
			cloudGrant:
				h.withdrawn || !h.accountId
					? null
					: {
							accountId: h.accountId,
							generation: "synthetic",
							access: cloudAccess,
							current: () => !h.withdrawn,
						},
			relay: () => null,
			route: null,
		}),
		useConnectionState: (sel: (s: unknown) => unknown) => sel(state()),
		configStore: { getState: () => ({}), subscribe: () => () => {} },
		connectionStore: {
			getState: () => ({ phase: "signed-out" }),
			subscribe: () => () => {},
		},
		listStore: {
			getState: () => ({ liveFrameAt: null, capabilities: {}, sessions: [] }),
			subscribe: () => () => {},
		},
		currentWarmScope: () => null,
		useLocaleFrame: () => null,
	};
});

vi.mock("@/connection/cloud-client", async (importOriginal) => {
	const orig =
		await importOriginal<typeof import("@/connection/cloud-client")>();
	return {
		...orig,
		createCloudClient: (deps: Parameters<typeof orig.createCloudClient>[0]) => {
			const base = orig.createCloudClient({
				...deps,
				fetchImpl:
					deps.fetchImpl ??
					(async (url) => {
						const result = String(url).includes("/history")
							? { entries: [], has_more: false }
							: { data: [] };
						return Response.json({ result });
					}),
			});
			return {
				...base,
				openStream: (sid: string, opts: { signal?: AbortSignal }) =>
					h.openStream ? h.openStream(sid, opts) : base.openStream(sid, opts),
				getSession: (sid: string, opts?: { signal?: AbortSignal }) =>
					h.getSession
						? (h.getSession(sid) as Promise<never>)
						: base.getSession(sid, opts),
			};
		},
	};
});

vi.mock(
	"@/features/cloud-target/cloud-capacity-store",
	async (importOriginal) => {
		const orig =
			await importOriginal<
				typeof import("@/features/cloud-target/cloud-capacity-store")
			>();
		return {
			...orig,
			fetchCloudCapacityNow: (...args: unknown[]) =>
				h.capacityFetch ? h.capacityFetch(...args) : Promise.resolve(),
		};
	},
);

vi.mock("react-native", () => ({
	AppState: {
		currentState: "active",
		addEventListener: () => ({ remove: () => undefined }),
	},
	Platform: { OS: "web" },
}));

vi.mock("@/state/warm-sync", () => ({ warmSync: { view: () => () => {} } }));
vi.mock("@/features/session/warm-store", () => ({
	warmCache: { loadSession: async () => null },
}));
vi.mock("@/location/identity-transport", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/location/identity-transport")>()),
	ensureLocationIdentityWarm: async () => ({}),
}));
vi.mock("expo-crypto", async () => ({
	randomUUID: (await import("node:crypto")).randomUUID,
}));

const enc = new TextEncoder();

function mountHook<T>(useIt: () => T) {
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	let current!: T;
	const Probe = () => {
		current = useIt();
		return null;
	};
	return {
		mount: async () => {
			await act(async () => {
				root.render(createElement(Probe));
			});
		},
		rerender: async () => {
			await act(async () => {
				root.render(createElement(Probe));
			});
		},
		read: () => current,
		close: async () => {
			await act(async () => root.unmount());
			dom.dispose();
		},
	};
}

describe("P8 R2 mounted runtime & account-scope regressions (S-1, S-3, S-7)", () => {
	beforeEach(() => {
		h.accountId = "acct-1";
		h.signedIn = true;
		h.withdrawn = false;
		h.coldStartSettled = true;
		h.openStream = null;
		h.getSession = null;
		h.capacityFetch = vi.fn(async () => undefined) as never;
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("takes settings only from the live runner and rejects captured choices after an account change", async () => {
		const changes: unknown[] = [];
		const client = createCloudClient({
			accessToken: async () => "synthetic",
			fetchImpl: async (_url, init) => {
				if (init?.method === "GET")
					return Response.json({
						result: {
							degraded: false,
							models: [
								{
									provider: "radient",
									model_id: "vendor/model",
									selector: "radient/vendor/model",
								},
							],
							teams: [{ name: "runner" }],
						},
					});
				const { request_id, ...value } = JSON.parse(String(init?.body));
				changes.push(value);
				return Response.json({ result: { request_id, ok: true } });
			},
		});
		const source = {
			endpoints: createCloudEndpoints(client),
			baseUrl: "https://api.invalid",
			fromOrigin: false,
			reason: "ok" as const,
		};
		const projection = {
			...cloudProjectionFor({
				sessionId: "test",
				summary: null,
				entries: [],
				version: 1,
			}),
			pid: 12,
			model_selector: "radient/vendor/model",
			effort_ladder: ["low", "high"],
			effective_identity: { team: "", speaker: "test", role_of_speaker: "" },
		};
		cloudSessionListStore.getState().setAccount("acct-1");
		const hook = mountHook(() =>
			useCloudSessionSettings(client, "acct-1", "test", {
				source,
				projection,
				turnActionsReady: true,
				canActOnVisit: () => true,
			}),
		);
		try {
			await hook.mount();
			const captured = hook.read();
			expect(captured.efforts).toEqual(["low", "high"]);
			expect(changes).toEqual([]);
			await act(async () => captured.selectEffort("invalid"));
			await act(async () => captured.selectEffort("high"));
			const model = captured.models[0];
			if (!model) throw new Error("missing live runner model");
			await act(async () => captured.selectModel(model));
			await act(async () => captured.teamOwner?.cloud?.select("runner"));
			cloudSessionListStore.getState().setAccount("acct-2");
			await act(async () => captured.selectEffort("low"));
			expect(changes).toEqual([
				{ effort: "high" },
				{ provider: "radient", model_id: "vendor/model" },
				{ team: "runner" },
			]);
		} finally {
			await hook.close();
			cloudSessionListStore.getState().reset();
		}
	});

	it("reopens Cloud streams for a fresh request controller and retires captured gestures on unmount", async () => {
		const sid = "remount";
		const requests_v1 = {
			schema: "requests_v1",
			session_id: sid,
			generation: 1,
			set_revision: "v1",
			trust_revision: null,
			availability: "live",
			total: 1,
			pending_count: 1,
			asks_open: 0,
			capabilities: ["read", "deny"],
			complete: true,
			items: [
				{
					id: "gate",
					kind: "approval",
					origin: "self",
					revision: "r",
					binding: "b",
					state: "pending",
					detail_complete: true,
					actions: [{ action: "deny", proof: "none" }],
					gate: {
						request_id: "1111222233334444",
						kind: "approval",
						title: "bash",
						detail: "Run the workspace checks",
						options: [],
						secret: false,
						question_index: 0,
						question_total: 1,
						recommended: null,
						persist: false,
						approval_mode: "",
						approval_provenance: "",
						approval_global_mode: "",
						taint_raised: false,
						bridge_latched: false,
					},
				},
			],
		};
		const opened = vi.fn(async () => {
			const stream = new ReadableStream<Uint8Array>({
				start(c) {
					c.enqueue(
						enc.encode(
							`data: ${JSON.stringify({ type: "projection", epoch: "one", version: 1, session_id: sid, requests_v1 })}\n\n`,
						),
					);
				},
			});
			return { reader: stream.getReader(), release: async () => undefined };
		});
		h.openStream = opened;
		h.getSession = async () => ({ session_id: sid, status: "running" });
		const screen = () =>
			mountHook(() => useSessionRuntime(sid, true, { cloud: true }));
		const first = screen();
		await first.mount();
		const old = first.read().cloudRequests;
		const gate = old?.snapshot().set?.items[0];
		expect(gate).toBeDefined();
		await first.close();
		const second = screen();
		try {
			await second.mount();
			expect(opened).toHaveBeenCalledTimes(2);
			expect(second.read().cloudRequests?.snapshot().set?.items).toHaveLength(
				1,
			);
			if (!old || !gate) throw new Error("Missing previous controller");
			expect(old.canReview(gate)).toBe(false);
			await old.submit(gate, { action: "deny" });
			expect(old.snapshot().set).toBeNull();
		} finally {
			await second.close();
		}
	});
	it("S-1: mounted useSessionRuntime(cloud:true) opens live SSE and applies live projection frames to store", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (e: unknown) => unhandled.push(e);
		process.on("unhandledRejection", onUnhandled);
		const openStreamMock = vi.fn(
			async (_sid: string, _opts: { signal?: AbortSignal }) => {
				const stream = new ReadableStream<Uint8Array>({
					start(c) {
						const f1 =
							"event: projection\ndata: " +
							JSON.stringify({
								type: "projection",
								epoch: "e1",
								version: 1,
								session_id: "cloud-s1",
								messages: [
									{ id: "m1", role: "assistant", text: "LIVE_CLOUD_FRAME_ONE" },
								],
							}) +
							"\n\n";
						const f2 =
							"event: projection\ndata: " +
							JSON.stringify({
								type: "projection",
								epoch: "e1",
								version: 2,
								session_id: "cloud-s1",
								messages: [
									{ id: "m1", role: "assistant", text: "LIVE_CLOUD_FRAME_ONE" },
									{ id: "m2", role: "assistant", text: "LIVE_CLOUD_FRAME_TWO" },
								],
							}) +
							"\n\n";
						c.enqueue(enc.encode(f1));
						c.enqueue(enc.encode(f2));
						// Intentionally do not close: hold live stream open.
					},
				});
				return { reader: stream.getReader(), release: async () => undefined };
			},
		);
		h.openStream = openStreamMock;
		h.getSession = async (sid: string) => ({
			session_id: sid,
			status: "running",
			compute_mode: "fast",
			title: "Cloud chat",
		});

		const hook = mountHook(() =>
			useSessionRuntime("cloud-s1", true, { cloud: true }),
		);
		try {
			await hook.mount();
			const deadline = Date.now() + 2500;
			while (Date.now() < deadline) {
				const tr =
					sessions.getState().entries["cloud-s1"]?.projection?.transcript;
				const text = JSON.stringify(tr ?? []);
				if (text.includes("LIVE_CLOUD_FRAME_TWO")) break;
				await act(async () => {
					await new Promise((r) => setTimeout(r, 30));
				});
			}
			const tr =
				sessions.getState().entries["cloud-s1"]?.projection?.transcript ?? [];
			const texts = tr.map((e) => e.text).join(" ");
			expect(openStreamMock.mock.calls.length).toBeGreaterThanOrEqual(1);
			expect(texts).toContain("LIVE_CLOUD_FRAME_ONE");
			expect(texts).toContain("LIVE_CLOUD_FRAME_TWO");
			expect(unhandled).toEqual([]);
		} finally {
			await hook.close();
			process.off("unhandledRejection", onUnhandled);
		}
	}, 15000);

	it("S-3: mounted useSessionRuntime never retries /stream over 5 minutes on 403 preview_not_enabled or 404 not_found", async () => {
		for (const [kind, status, code] of [
			["preview_not_enabled", 403, "preview_not_enabled"],
			["not_found", 404, "not_found"],
		] as const) {
			h.signedIn = true;
			h.accountId = "acct-1";
			const openStreamMock = vi.fn(async () => {
				throw new CloudError({ kind, status, code });
			});
			h.openStream = openStreamMock;
			h.getSession = async (sid: string) => ({
				session_id: sid,
				status: "running",
				compute_mode: "fast",
				title: "Cloud chat",
			});
			const unhandled: unknown[] = [];
			const onUnhandled = (e: unknown) => unhandled.push(e);
			process.on("unhandledRejection", onUnhandled);
			const hook = mountHook(() =>
				useSessionRuntime(`cloud-${code}`, true, { cloud: true }),
			);
			try {
				await hook.mount();
				await act(async () => {
					await new Promise((r) => setTimeout(r, 30));
				});
				vi.useFakeTimers();
				await act(async () => {
					await vi.advanceTimersByTimeAsync(300_000);
				});
				expect(openStreamMock.mock.calls.length).toBe(1);
				expect(unhandled).toEqual([]);
			} finally {
				await hook.close();
				process.off("unhandledRejection", onUnhandled);
				vi.useRealTimers();
			}
		}
	}, 20000);

	it("withdrawal closes settings, capacity and stream while the ordinary credential still exists", async () => {
		h.withdrawn = true;
		const get = vi.fn(async () => ({}));
		h.getSession = get;
		const hook = mountHook(() => ({
			runtime: useSessionRuntime("retiring", true, { cloud: true }),
			available: useCloudAvailability(),
			capacity: useCloudCapacity(),
		}));
		try {
			await hook.mount();
			const { runtime, capacity, available } = hook.read();
			expect(runtime.source.endpoints).toBeNull();
			expect(available).toBe(false);
			expect(capacity.cloudAvailable).toBe(false);
			await capacity.refresh(true);
			expect(h.capacityFetch).not.toHaveBeenCalled();
			expect(get).not.toHaveBeenCalled();
			await expect(
				capacity.client.sessionSettings("retiring"),
			).rejects.toMatchObject({ kind: "sign_in" });
			await expect(
				capacity.client.changeSessionSetting("retiring", { effort: "high" }),
			).rejects.toMatchObject({ kind: "sign_in" });
		} finally {
			await hook.close();
		}
	});
	it("S-7: useCloudCapacity performs 0 fetches and returns null capacity when radientAccountId is null", async () => {
		h.accountId = null;
		h.signedIn = true;
		useCloudCapacitySlice.setState({
			accountId: "acct-other",
			capacity: {
				enabled: true,
				eligible: true,
				funded: true,
				compute_modes: [],
			} as never,
			pending: false,
			failed: false,
			fetchedAt: Date.now(),
		});
		const spy = vi.fn(async () => undefined);
		h.capacityFetch = spy;
		const hook = mountHook(() => useCloudCapacity());
		try {
			await hook.mount();
			await hook.rerender();
			expect(spy).not.toHaveBeenCalled();
			expect(hook.read().capacity).toBeNull();
		} finally {
			await hook.close();
		}
	});

	it("S-7: fresh Home mount under account B after A set cloud target while Home unmounted resolves B default (not cloud)", async () => {
		h.accountId = "acct-A";
		h.signedIn = true;
		const hookA = mountHook(() => useHomeCloudTarget("draft-a", true));
		await hookA.mount();
		await act(async () => {
			selectCloudNewChatTarget("fast");
		});
		expect(hookA.read().preferredTarget.kind).toBe("cloud");
		await hookA.close();

		// Account switches A -> B while Home is NOT mounted (prevAccountRef never sees it).
		h.accountId = "acct-B";
		h.signedIn = true;
		expect(useHomeCloudTarget !== null).toBe(true);

		let firstRenderKind: string | null = null;
		const hookB = mountHook(() => {
			const c = useHomeCloudTarget("draft-b", true);
			if (firstRenderKind === null) firstRenderKind = c.preferredTarget.kind;
			return c;
		});
		try {
			await hookB.mount();
			expect(firstRenderKind).toBe("computer");
			expect(hookB.read().preferredTarget.kind).toBe("computer");
		} finally {
			await hookB.close();
		}
	});
});
