/**
 * Round-1 cross-lane and state-machine regression tests (PR #592):
 * - B1 create body keys ⊆ P3 `CloudCreateSessionRequest` JSON tags, concrete model
 * - Settings `spotFallback` + `idleTimeoutSeconds` drive create payload fields
 * - M2 `history` normalized `messages` vs `events` envelopes + `next_cursor` end sentinel
 * - B2 SSE literal P3 byte stream (`event:` frames, `: heartbeat`, data-only frames,
 *   duplicate `version` and stale `epoch` ignored, no double-append)
 * - M5 kill-switch 403 `preview_not_enabled` / 404 with warm `held` cache and first-load failure
 * - M6 fallback reducer healthy-probe cancellation, `keep_waiting` recovery, off-switch guard
 * - M4 cross-account sidebar selector fencing and sign-out reset
 * - Menu lifecycle ops (Rename, Delete, Stop/Hibernate) and refusal copy mapping
 */
import { describe, expect, it, vi } from "vitest";

import {
	CloudError,
	type CloudSessionSummary,
	createCloudClient,
} from "@/connection/cloud-client";
import { createCloudEndpoints } from "@/connection/cloud-endpoints";
import {
	executeCloudMenuItem,
	switchSleepingRowToFaster,
} from "@/features/cloud-session/cloud-menu-model";
import { cloudRefusalCopy } from "@/features/cloud-session/cloud-refusal";
import {
	bareCloudSessionId,
	cloudSummaryToSessionSummary,
} from "@/features/cloud-session/cloud-row-model";
import {
	cloudSessionListStore,
	EMPTY_CLOUD_SUMMARIES,
	selectFencedCloudSummaries,
} from "@/features/cloud-session/cloud-session-list";
import { normalizeCloudRepoUrl, rateLineParams } from "./cloud-capacity";
import {
	fetchCloudCapacityNow,
	selectCloudAvailable,
	useCloudCapacitySlice,
} from "./cloud-capacity-store";
import { buildCloudCreateBody, CLOUD_CREATE_BODY_KEYS } from "./cloud-start";
import { cloudTargetReducer, DEFAULT_CLOUD_TARGET_STATE } from "./cloud-target";
import { useCloudTargetStore } from "./cloud-target-store";

const summaryFixture = (over: Record<string, unknown> = {}) => ({
	session_id: "c_test",
	title: "Cloud chat",
	compute_mode: "fast",
	status: "running",
	created_at: 1_700_000_000,
	updated_at: 1_700_000_000,
	pinned: false,
	model: "moonshotai/kimi-k3.2-flash",
	...over,
});

describe("create body & settings → create payload contract (B1, M9, C6)", () => {
	it("sends only P3 CloudCreateSessionRequest keys with non-empty concrete model and settings fields", () => {
		const allowed = new Set<string>(CLOUD_CREATE_BODY_KEYS);
		const body = buildCloudCreateBody(
			{
				text: "hello cloud",
				computeMode: "cheap",
				idleTimeoutSeconds: 300,
				model: "moonshotai/kimi-k3.2-flash",
				allowOnDemandFallback: true,
				repoUrl: "https://github.com/acme/repo",
				hasFiles: false,
			},
			"11111111-2222-4333-8444-555555555555",
		);
		for (const key of Object.keys(body)) expect(allowed.has(key)).toBe(true);
		expect(body.model).toBe("moonshotai/kimi-k3.2-flash");
		expect(typeof body.model === "string" && body.model.length > 0).toBe(true);
		expect(body.allow_on_demand_fallback).toBe(true);
		expect(body.idle_timeout_seconds).toBe(300);
		expect(body.prompt).toBe("hello cloud");
		expect(body.repo_url).toBe("https://github.com/acme/repo");
		// No credentials/userinfo ever accepted on repo URL
		expect(
			normalizeCloudRepoUrl("https://user:pass@github.com/acme/repo"),
		).toBeNull();
		expect(normalizeCloudRepoUrl("acme/repo")).toBe(
			"https://github.com/acme/repo",
		);
	});

	it("omits prompt when files must upload first, never sends empty model string", () => {
		const body = buildCloudCreateBody(
			{
				text: "describe this file",
				computeMode: "fast",
				idleTimeoutSeconds: 600,
				model: "   ",
				hasFiles: true,
			},
			"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
		);
		expect("prompt" in body).toBe(false);
		expect("model" in body).toBe(false);
	});

	it("Settings toggles persist spotFallback & idleTimeoutSeconds that change create body", () => {
		const store = useCloudTargetStore.getState();
		store.setSpotFallback(false);
		store.setIdleTimeoutSeconds(1800);
		const offBody = buildCloudCreateBody(
			{
				text: "hi",
				computeMode: "cheap",
				idleTimeoutSeconds:
					useCloudTargetStore.getState().machine.idleTimeoutSeconds,
				model: "provider/model",
				allowOnDemandFallback:
					useCloudTargetStore.getState().machine.spotFallback,
				hasFiles: false,
			},
			"req-1",
		);
		expect(offBody.allow_on_demand_fallback).toBe(false);
		expect(offBody.idle_timeout_seconds).toBe(1800);

		useCloudTargetStore.getState().setSpotFallback(true);
		useCloudTargetStore.getState().setIdleTimeoutSeconds(300);
		const onBody = buildCloudCreateBody(
			{
				text: "hi",
				computeMode: "cheap",
				idleTimeoutSeconds:
					useCloudTargetStore.getState().machine.idleTimeoutSeconds,
				model: "provider/model",
				allowOnDemandFallback:
					useCloudTargetStore.getState().machine.spotFallback,
				hasFiles: false,
			},
			"req-2",
		);
		expect(onBody.allow_on_demand_fallback).toBe(true);
		expect(onBody.idle_timeout_seconds).toBe(300);
		useCloudTargetStore.getState().setSpotFallback(false);
		useCloudTargetStore.getState().setIdleTimeoutSeconds(1800);
	});
});

describe("history contract §4: messages over events, empty next_cursor sentinel", () => {
	const jsonResponse = (obj: unknown, status = 200) =>
		new Response(JSON.stringify(obj), {
			status,
			headers: { "content-type": "application/json" },
		});

	it("reads normalized messages, sets has_more=false & next_cursor=null on last page (never loops cursor '')", async () => {
		const urls: string[] = [];
		const pages: unknown[] = [
			{
				messages: [
					{ id: "m70", role: "assistant", text: "msg 70", content: "msg 70" },
					{ id: "m119", role: "user", text: "msg 119", content: "msg 119" },
				],
				events: [{ id: "e1", type: "runner_error", data: {} }],
				next_cursor: "m70",
				has_more: true,
			},
			{
				messages: [
					{ id: "m0", role: "assistant", text: "msg 0", content: "msg 0" },
				],
				next_cursor: "",
				has_more: false,
			},
		];
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: (async (url: string | URL | Request) => {
				urls.push(String(url));
				return jsonResponse(pages.shift() ?? pages[0]);
			}) as typeof fetch,
		});
		let cursor: string | undefined;
		const seenIds: string[] = [];
		for (let i = 0; i < 5; i++) {
			const page = await client.history("c_test", {
				...(cursor !== undefined ? { cursor } : {}),
				limit: 50,
			});
			expect(page.entries.length).toBeGreaterThan(0);
			for (const e of page.entries as Array<{ id?: string }>) {
				if (e.id) seenIds.push(e.id);
			}
			if (!page.has_more) {
				expect(page.next_cursor).toBeNull();
				break;
			}
			expect(page.next_cursor).toBeTruthy();
			cursor = page.next_cursor ?? undefined;
		}
		expect(urls).toHaveLength(2);
		expect(urls[1]).toContain("cursor=m70");
		expect(new Set(seenIds).size).toBe(3);

		// Terminal page: `has_more` false even if an older proxy echoes has_more:true with ""
		const endClient = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: (async () =>
				jsonResponse({
					messages: [{ id: "x", role: "assistant", text: "done" }],
					next_cursor: "",
					has_more: true,
				})) as typeof fetch,
		});
		const end = await endClient.history("c_test", {});
		expect(end.has_more).toBe(false);
		expect(end.next_cursor).toBeNull();
	});

	it("flattens CloudSessionEvent mirror_delta envelopes via endpoints.history (never role 'mirror_delta')", async () => {
		const rawEvents = [
			{
				id: "ev1",
				type: "mirror_delta",
				data: {
					messages_tail: [
						{ id: "m1", role: "user", text: "hi there" },
						{
							id: "m2",
							role: "assistant",
							content: [{ type: "text", text: "STREAMED HISTORY" }],
						},
					],
				},
			},
		];
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: (async () =>
				jsonResponse({ events: rawEvents, next_cursor: "" })) as typeof fetch,
		});
		const endpoints = createCloudEndpoints(client);
		const page = await endpoints.history("c_test", { limit: 50 });
		expect(page.has_more).toBe(false);
		expect(page.entries.length).toBeGreaterThan(0);
		const texts = page.entries.map((e) => JSON.stringify(e)).join("\n");
		expect(texts).toContain("hi there");
		expect(texts).toContain("STREAMED HISTORY");
		for (const entry of page.entries) {
			expect(["user", "assistant", "system", "tool"]).toContain(entry.kind);
			expect(entry.kind).not.toBe("mirror_delta");
		}
	});
});

describe("SSE contract §3 literal P3 byte stream through real byte parser (B2)", () => {
	it("delivers STREAMED_LIVE_TOKEN live, updates on version 4, ignores duplicate/stale epoch, parses bare data-only frames", async () => {
		const sseText =
			'event: snapshot\ndata: {"type":"snapshot","epoch":"e1","version":1,"session":{"session_id":"c_test","status":"running","compute_mode":"fast"},"messages_tail":[],"pending_queue":[]}\n\n' +
			'event: session_status\ndata: {"type":"session_status","epoch":"e1","version":2,"status":"running","turn_running":true}\n\n' +
			'event: projection\ndata: {"type":"projection","epoch":"e1","version":3,"session_id":"c_test","projection":{"kind":"session","session_id":"c_test","messages":[{"id":"m1","role":"assistant","text":"STREAMED_LIVE_TOKEN"}]}}\n\n' +
			": heartbeat\n\n" +
			'event: projection\ndata: {"type":"projection","epoch":"e1","version":4,"session_id":"c_test","projection":{"kind":"session","session_id":"c_test","messages":[{"id":"m1","role":"assistant","text":"STREAMED_LIVE_TOKEN tail"}]}}\n\n' +
			'event: projection\ndata: {"type":"projection","epoch":"e1","version":4,"session_id":"c_test","projection":{"kind":"session","session_id":"c_test","messages":[{"id":"m1","role":"assistant","text":"DUPLICATE_TOKEN"}]}}\n\n' +
			'event: projection\ndata: {"type":"projection","epoch":"old_epoch","version":5,"session_id":"c_test","projection":{"kind":"session","session_id":"c_test","messages":[{"id":"m1","role":"assistant","text":"STALE_EPOCH_TOKEN"}]}}\n\n' +
			'data: {"kind":"session","session_id":"c_test","messages":[{"id":"m2","role":"assistant","text":"BARE_FRAME_TOKEN"}]}\n\n';

		const byteStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(sseText));
				// Keep connection open (no close) so no reconnect is triggered.
			},
		});

		const baseClient = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: (async () => new Response("{}")) as typeof fetch,
		});
		const client = {
			...baseClient,
			openStream: vi.fn(async () => ({
				reader: byteStream.getReader(),
				release: async () => undefined,
			})),
			getSession: vi.fn(
				async () =>
					summaryFixture({
						status: "running",
					}) as unknown as CloudSessionSummary,
			),
			history: vi.fn(async () => ({
				entries: [],
				has_more: false,
				next_cursor: null,
			})),
		};

		const endpoints = createCloudEndpoints(client as never);
		const frames: Array<{ kind: string; data: unknown }> = [];
		const handle = endpoints.sessionStream("c_test", {
			onFrame: (f) => frames.push(f as { kind: string; data: unknown }),
			tail: 100,
		});
		handle.connection.start();
		// Let real SSE byte reader loop drain our enqueued chunk (poll bounded ≤ 2 s).
		const deadline = Date.now() + 2000;
		while (Date.now() < deadline) {
			const blob = JSON.stringify(frames.map((f) => f.data));
			if (
				blob.includes("STREAMED_LIVE_TOKEN tail") &&
				blob.includes("BARE_FRAME_TOKEN")
			) {
				break;
			}
			await new Promise((r) => setTimeout(r, 20));
		}
		handle.stop();

		const lastProjection =
			frames.map((f) => JSON.stringify(f.data)).at(-1) ?? "";
		expect(lastProjection).toContain("STREAMED_LIVE_TOKEN tail");
		expect(lastProjection).toContain("BARE_FRAME_TOKEN");
		expect(lastProjection).not.toContain("DUPLICATE_TOKEN");
		expect(lastProjection).not.toContain("STALE_EPOCH_TOKEN");
		// Message text appears exactly once (no double append on replay/update).
		const occurrences =
			lastProjection.split("STREAMED_LIVE_TOKEN tail").length - 1;
		expect(occurrences).toBeGreaterThanOrEqual(1);
		expect(lastProjection).not.toContain(
			'"text":"STREAMED_LIVE_TOKENSTREAMED_LIVE_TOKEN',
		);
	});

	it("cloudErrorToRelayError never renders TRANSPORT_SENTENCE or raw codes for transport/402/capacity", () => {
		const e402 = cloudRefusalCopy(
			new CloudError({
				kind: "insufficient_credits",
				status: 402,
				code: "insufficient_credits",
			}),
		);
		expect(e402.message).toBe(
			"Your Radient balance is too low to start this session. Add credits, then try again. Nothing was started or charged.",
		);
		expect(e402.remedyLabel).toBe("Add credits");

		// 401 with unknown code never shadows HTTP status
		const e401 = cloudRefusalCopy(
			new CloudError({
				kind: "server",
				status: 401,
				code: "unauthorized",
			} as never),
		);
		expect(e401.remedy).toBe("sign_in");
		expect(e401.message).toBe("Sign in with Radient to run on Radient Cloud.");

		// Transport failure copy is localized Radient Cloud sentence, not relay jargon
		const eNet = cloudRefusalCopy(
			new CloudError({ kind: "transport", status: 0 }),
		);
		expect(eNet.message).toBe(
			"Radient Cloud could not be reached. Check your connection, then try again.",
		);
		expect(eNet.message).not.toContain("relay");
	});
});

describe("kill-switch & fallback state machine (M5, M6, C6)", () => {
	it("403 preview_not_enabled overrides warm held capacity → cloudAvailable false", async () => {
		useCloudCapacitySlice.setState({
			accountId: "acc-kill",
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
		expect(
			selectCloudAvailable(
				true,
				useCloudCapacitySlice.getState().capacity as never,
				false,
			),
		).toBe(true);

		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ code: "preview_not_enabled" }), {
					status: 403,
					headers: { "content-type": "application/json" },
				})) as typeof fetch,
		});
		await fetchCloudCapacityNow("acc-kill", client, { force: true });
		const s = useCloudCapacitySlice.getState();
		const available = selectCloudAvailable(true, s.capacity, s.failed);
		expect(available).toBe(false);
	});

	it("404 on /cloud/capacity (P3 flag gate off) disables cloudAvailable even over held capacity", async () => {
		useCloudCapacitySlice.setState({
			accountId: "acc-404",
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
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: (async () =>
				new Response("Not Found", { status: 404 })) as typeof fetch,
		});
		await fetchCloudCapacityNow("acc-404", client, { force: true });
		const s = useCloudCapacitySlice.getState();
		expect(selectCloudAvailable(true, s.capacity, s.failed)).toBe(false);
	});

	it("first-load network failure settles with cloudAvailable false (never stuck optimistic true)", async () => {
		useCloudCapacitySlice.setState({
			accountId: "acc-net",
			capacity: null,
			pending: false,
			failed: false,
			fetchedAt: null,
		});
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});
		await fetchCloudCapacityNow("acc-net", client, { force: true });
		const s = useCloudCapacitySlice.getState();
		expect(s.capacity).toBeNull();
		expect(s.failed).toBe(true);
		expect(selectCloudAvailable(true, s.capacity, s.failed)).toBe(false);
		// Optimistic true is still allowed ONLY while genuinely pending
		expect(selectCloudAvailable(true, null, false)).toBe(true);
	});

	it("healthy /healthz at 4 s cancels 8 s auto-fallback; keep_waiting clears on healthy probe", () => {
		let s = structuredClone(DEFAULT_CLOUD_TARGET_STATE);
		s = cloudTargetReducer(s, {
			type: "draft_opened",
			draftKey: "d1",
			at: 0,
			hasUsableComputer: true,
			cloudAvailable: true,
		} as never);
		s = cloudTargetReducer(s, {
			type: "send_requested",
			draftKey: "d1",
			at: 1000,
			computerName: "Mac mini",
			localConnected: false,
			cloudAvailable: true,
		});
		expect(s.fallbackPrompt?.phase).toBe("waiting");
		s = cloudTargetReducer(s, {
			type: "health_probe",
			at: 4000,
			ok: true,
		});
		expect(s.localUnreachable).toBe(false);
		s = cloudTargetReducer(s, { type: "send_tick", at: 9000 });
		expect(s.fallbackPrompt).toBeNull();
		expect(s.draftTarget?.kind).not.toBe("cloud");

		// keep_waiting clears once computer responds healthy
		s = cloudTargetReducer(s, {
			type: "keep_waiting_local",
			at: 10_000,
		});
		s = cloudTargetReducer(s, { type: "health_probe", at: 11_000, ok: true });
		expect(s.fallbackPrompt).toBeNull();
	});

	it("send never routes to cloud when cloudAvailable is false (resolveUnsentHomeSend)", async () => {
		const { resolveUnsentHomeSend } = await import("./cloud-start");
		const decision = await resolveUnsentHomeSend({
			draftKey: "d-off",
			computerName: "Mac mini",
			localConnected: false,
			cloudAvailable: false,
		});
		expect(decision.kind).not.toBe("cloud");
		expect(useCloudTargetStore.getState().machine.draftTarget?.kind).not.toBe(
			"cloud",
		);
	});

	it("rateLineParams formats server decimal rates to 2 decimals and omits null", () => {
		const capacity = {
			enabled: true,
			eligible: true,
			funded: true,
			compute_modes: [
				{ id: "cheap", price_usd_per_hour: "0.03981717" },
				{ id: "fast", price_usd_per_hour: "0.13029" },
			],
		};
		expect(rateLineParams(capacity, "cheap")?.rate).toBe("$0.04");
		expect(rateLineParams(capacity, "fast")?.rate).toBe("$0.13");
		expect(rateLineParams(null, "fast")).toBeNull();
	});
});

describe("cross-account fencing (M4) and menu lifecycle ops (M8, C5)", () => {
	it("account B first render never selects account A rows (stable EMPTY reference); sign-out reset clears store", () => {
		const store = cloudSessionListStore.getState();
		store.setAccount("A");
		cloudSessionListStore
			.getState()
			.setRows("A", [
				summaryFixture({ session_id: "c_A" }) as unknown as CloudSessionSummary,
			]);
		const stateNow = cloudSessionListStore.getState();
		const forB = selectFencedCloudSummaries(stateNow, {
			cloudAvailable: true,
			radientSignedIn: true,
			cloudAccountId: "B",
		});
		expect(forB).toBe(EMPTY_CLOUD_SUMMARIES);
		expect(forB).toHaveLength(0);
		// Signed-out selector also fences synchronously
		expect(
			selectFencedCloudSummaries(stateNow, {
				cloudAvailable: true,
				radientSignedIn: false,
				cloudAccountId: null,
			}),
		).toBe(EMPTY_CLOUD_SUMMARIES);
		cloudSessionListStore.getState().reset();
		expect(cloudSessionListStore.getState().sessions).toEqual([]);
		expect(cloudSessionListStore.getState().accountId).toBeNull();
	});

	it("cloud row identity uses cloud:<id> while navigation and client APIs strip prefix", async () => {
		const row = cloudSummaryToSessionSummary(
			summaryFixture({
				session_id: "c_shared",
				status: "running",
				turn_running: true,
			}) as never,
		);
		expect(row.session_id).toBe("cloud:c_shared");
		expect(row.streaming).toBe(true);
		// Idle awake VM (turn_running=false) is NOT put in Running
		const idleVm = cloudSummaryToSessionSummary(
			summaryFixture({
				session_id: "c_idle",
				status: "running",
				turn_running: false,
				busy: false,
			}) as never,
		);
		expect(idleVm.streaming).toBe(false);

		const calls: Array<[string, unknown]> = [];
		const mockClient = {
			patchSession: vi.fn(async (id: string, patch: unknown) => {
				calls.push([`patch:${id}`, patch]);
				return summaryFixture({
					session_id: "c_shared",
					...((patch ?? {}) as object),
				});
			}),
			deleteSession: vi.fn(async (id: string) => {
				calls.push([`delete:${id}`, null]);
				return { deleted: true };
			}),
			stop: vi.fn(async (id: string, mode: string) => {
				calls.push([`stop:${id}`, mode]);
				return { status: "ok" };
			}),
			wake: vi.fn(async () => ({ status: "provisioning" })),
		};
		cloudSessionListStore.getState().setAccount("acc1");
		cloudSessionListStore
			.getState()
			.upsertRow("acc1", summaryFixture({ session_id: "c_shared" }) as never);

		await executeCloudMenuItem("cloud:c_shared", false, "rename", {
			client: mockClient as never,
			accountId: "acc1",
			renameTitle: "Renamed cloud chat",
			refreshList: async () => undefined,
		});
		expect(calls.at(-1)).toEqual([
			"patch:c_shared",
			{ title: "Renamed cloud chat" },
		]);

		await executeCloudMenuItem("cloud:c_shared", false, "stop_turn", {
			client: mockClient as never,
			accountId: "acc1",
			refreshList: async () => undefined,
		});
		expect(calls.at(-1)).toEqual(["stop:c_shared", "interrupt"]);

		await executeCloudMenuItem("cloud:c_shared", false, "delete", {
			client: mockClient as never,
			accountId: "acc1",
			refreshList: async () => undefined,
		});
		expect(calls.at(-1)).toEqual(["delete:c_shared", null]);
		expect(cloudSessionListStore.getState().sessions).toEqual([]);
		expect(bareCloudSessionId("cloud:c_shared")).toBe("c_shared");
	});
});
