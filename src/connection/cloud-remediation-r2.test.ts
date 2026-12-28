import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudSwitcherReadySubtitle } from "@/features/auth/computer-switcher-view";
import { cloudRenameLabel } from "@/features/cloud-session/cloud-menu-model";
import {
	cloudSessionListStore,
	selectFencedCloudActionError,
	selectFencedCloudSummaries,
} from "@/features/cloud-session/cloud-session-list";
import {
	markExplicitFasterSwitch,
	resolveSpotSwitchedNoticeRate,
	spotCapacityUnavailablePrompt,
} from "@/features/cloud-session/cloud-spot-notice";
import {
	cloudFreeHoursAllowanceText,
	formatHourlyRateFromPrice,
} from "@/features/cloud-target/cloud-capacity";
import { startCloudSessionFromPrompt } from "@/features/cloud-target/cloud-start";
import { HistoryWindow } from "@/features/session/history-window";
import { renderFor, t } from "@/i18n";
import cloudSessionContext from "@/i18n/catalogues/en/mobile.cloud_session.context.json";
import { RelayError } from "@/relay/errors";
import {
	CloudError,
	type CloudSessionSummary,
	createCloudClient,
	MAX_TIMER_DELAY_MS,
	openCloudByteStream,
	openXhrByteStream,
	type XhrLike,
} from "./cloud-client";
import {
	CloudSseConnection,
	cloudErrorToRelayError,
	cloudProjectionFor,
	createCloudEndpoints,
	openCloudStreamWithDeps,
} from "./cloud-endpoints";

const enc = new TextEncoder();
const VALID_B64 = Buffer.from("hello world").toString("base64");

const jsonRes = (
	status: number,
	body: unknown,
	headers?: Record<string, string>,
) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...(headers ?? {}) },
	});

const summaryOf = (over: Record<string, unknown> = {}): CloudSessionSummary =>
	({
		session_id: "sid-a",
		title: "Cloud chat",
		status: "running",
		compute_mode: "cheap",
		pinned: false,
		...over,
	}) as unknown as CloudSessionSummary;

function sseBytes(text: string): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(c) {
			c.enqueue(enc.encode(text));
			// Keep open so no rotation happens during test.
		},
	});
}

class ScriptedXhr implements XhrLike {
	readyState = 0;
	status = 0;
	responseText = "";
	responseURL = "";
	headersOut: Record<string, string> = {};
	respHeaders: Record<string, string> = {};
	method = "";
	url = "";
	aborted = false;
	onreadystatechange: (() => void) | null = null;
	onerror: (() => void) | null = null;
	ontimeout: (() => void) | null = null;
	onabort: (() => void) | null = null;

	constructor(private readonly script?: (x: ScriptedXhr) => void) {}
	open(method: string, url: string): void {
		this.method = method;
		this.url = url;
	}
	setRequestHeader(name: string, value: string): void {
		this.headersOut[name.toLowerCase()] = value;
	}
	getResponseHeader(name: string): string | null {
		return this.respHeaders[name.toLowerCase()] ?? null;
	}
	send(): void {
		if (this.script) this.script(this);
	}
	abort(): void {
		this.aborted = true;
	}
}

describe("P8 R2 security regressions (S-1..S-6)", () => {
	beforeEach(() => {
		cloudSessionListStore.getState().reset();
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("S-1: sessionStream is lazy (RelayEndpoints contract) and starts cleanly after handle binding", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (e: unknown) => unhandled.push(e);
		process.on("unhandledRejection", onUnhandled);
		try {
			let streamOpens = 0;
			const base = createCloudClient({ accessToken: async () => "tok" });
			const client = {
				...base,
				openStream: vi.fn(async () => {
					streamOpens += 1;
					return {
						reader: sseBytes(
							`data: ${JSON.stringify({ type: "projection", epoch: "e1", version: 1, messages: [{ id: "m1", role: "assistant", text: "HELLO_LIVE" }] })}\n\n`,
						).getReader(),
						release: async () => undefined,
					};
				}),
				getSession: vi.fn(async () => summaryOf()),
				history: vi.fn(async () => ({
					entries: [],
					has_more: false,
					next_cursor: null,
					events: [],
				})),
			};
			const ep = createCloudEndpoints(client as never);
			let handle:
				| {
						sink: {
							onFrame: (f: unknown) => void;
							onState: (s: unknown) => void;
							onError: (e: unknown) => void;
						};
				  }
				| undefined;
			const received: string[] = [];
			const states: string[] = [];
			const stream = ep.sessionStream("cloud-s1", {
				onFrame: (f) => handle?.sink.onFrame(f),
				onState: (s) => handle?.sink.onState(s),
				onError: (e) => handle?.sink.onError(e),
			});
			expect(streamOpens).toBe(0); // never eager before handle assigned
			handle = {
				sink: {
					onFrame: (f) => received.push(JSON.stringify(f)),
					onState: (s) => states.push((s as { state: string }).state),
					onError: () => undefined,
				},
			};
			stream.connection.start();
			expect(streamOpens).toBe(1);
			const deadline = Date.now() + 2000;
			while (
				Date.now() < deadline &&
				!received.some((r) => r.includes("HELLO_LIVE"))
			) {
				await new Promise((r) => setTimeout(r, 15));
			}
			stream.stop();
			expect(streamOpens).toBe(1);
			expect(states).toContain("open");
			expect(received.join("\n")).toContain("HELLO_LIVE");
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});

	it("S-2: A stream session_status after A→B switch never writes into B's store; actionError fenced & clear fenced", async () => {
		cloudSessionListStore.getState().setAccount("acct-A");
		let pushFrame: ((s: string) => void) | null = null;
		const clientBase = createCloudClient({ accessToken: async () => "tok" });
		const client = {
			...clientBase,
			openStream: vi.fn(async () => {
				let ctrl!: ReadableStreamDefaultController<Uint8Array>;
				const rs = new ReadableStream<Uint8Array>({
					start(c) {
						ctrl = c;
					},
				});
				pushFrame = (s: string) => ctrl.enqueue(enc.encode(s));
				return { reader: rs.getReader(), release: async () => undefined };
			}),
			getSession: vi.fn(async () => summaryOf()),
			history: vi.fn(async () => ({
				entries: [],
				has_more: false,
				next_cursor: null,
				events: [],
			})),
		};
		const ep = createCloudEndpoints(client as never);
		const stream = ep.sessionStream("sid-a", { onFrame: () => undefined });
		stream.connection.start();
		await new Promise((r) => setTimeout(r, 20));

		cloudSessionListStore.getState().setAccount("acct-B");
		expect(cloudSessionListStore.getState().sessions).toEqual([]);
		(pushFrame as ((s: string) => void) | null)?.(
			`data: ${JSON.stringify({ type: "session_status", epoch: "e1", version: 1, title: "ACCT_A_PRIVATE_TITLE", status: "running" })}\n\n`,
		);
		await new Promise((r) => setTimeout(r, 30));
		stream.stop();

		const st = cloudSessionListStore.getState();
		expect(
			st.sessions.some(
				(r) =>
					(r.title as string | undefined) === "ACCT_A_PRIVATE_TITLE" ||
					(r as { session_id?: string }).session_id === "sid-a",
			),
		).toBe(false);
		expect(
			selectFencedCloudSummaries(st, {
				cloudAvailable: true,
				radientSignedIn: true,
				cloudAccountId: "acct-B",
			}),
		).toEqual([]);

		// (b) command rejection after account switch A→B never surfaces in B.
		cloudSessionListStore.getState().setAccount("acct-A");
		let rejectSteer!: (e: unknown) => void;
		const steerPromise = new Promise((_, rej) => {
			rejectSteer = rej;
		});
		const client2 = {
			...clientBase,
			steer: vi.fn(() => steerPromise),
			stop: vi.fn(async () => ({ status: "running" })),
		};
		const ep2 = createCloudEndpoints(client2 as never);
		const cmdP = ep2
			.command("sid-a", {
				op: "steer",
				command_id: "11111111-1111-4111-8111-111111111111",
				text: "hi",
			} as never)
			.catch((e: unknown) => e);
		cloudSessionListStore.getState().setAccount("acct-B");
		rejectSteer(new CloudError({ kind: "insufficient_credits", status: 402 }));
		await cmdP;
		const stAfter = cloudSessionListStore.getState();
		expect(
			selectFencedCloudActionError(stAfter, "acct-B", "sid-a"),
		).toBeUndefined();

		// (c) clearActionError from A does not clear B's current actionError.
		cloudSessionListStore.getState().setActionError({
			sessionId: "sid-a",
			accountId: "acct-B",
			kind: "insufficient_credits",
			code: "insufficient_credits",
			status: 402,
			retryAfterMs: null,
		});
		cloudSessionListStore.getState().clearActionError("sid-a", "acct-A");
		expect(
			selectFencedCloudActionError(
				cloudSessionListStore.getState(),
				"acct-B",
				"sid-a",
			),
		).toBeDefined();
		// An A-originated setActionError while store is on B is ignored too.
		cloudSessionListStore.getState().setActionError({
			sessionId: "sid-a",
			accountId: "acct-A",
			kind: "invalid",
			code: null,
			status: 400,
			retryAfterMs: null,
		});
		expect(cloudSessionListStore.getState().actionError?.accountId).toBe(
			"acct-B",
		);
	});

	it("S-3: cloudErrorToRelayError never gives retry-never errors a retry surface", () => {
		for (const input of [
			{ kind: "preview_not_enabled", status: 403, code: "preview_not_enabled" },
			{ kind: "not_found", status: 404, code: "not_found" },
			{ kind: "not_configured", status: 503, code: "not_configured" },
			{
				kind: "insufficient_credits",
				status: 402,
				code: "insufficient_credits",
			},
		] as const) {
			const e = cloudErrorToRelayError(new CloudError(input));
			expect(e.retry).toBe("never");
			expect(e.surface).not.toBe("retry");
		}
	});

	it.each(["fetch", "xhr"] as const)(
		"S-3: %s /stream 403 preview_not_enabled and 404 not_found do zero retries over 5 minutes",
		async (transport) => {
			for (const [status, code] of [
				[403, "preview_not_enabled"],
				[404, "not_found"],
			] as const) {
				vi.useFakeTimers();
				const unhandled: unknown[] = [];
				const onUnhandled = (e: unknown) => unhandled.push(e);
				process.on("unhandledRejection", onUnhandled);
				try {
					let streamCalls = 0;
					const fetchImpl = vi.fn(async (_u: string | URL | Request) => {
						if (transport === "xhr") {
							throw new TypeError("network down on fetch");
						}
						return jsonRes(status, { error: { code } }, {});
					});
					const xhrFactory = () =>
						new ScriptedXhr((x) => {
							x.status = status;
							x.responseText = JSON.stringify({ error: { code } });
							x.readyState = 2;
							x.onreadystatechange?.();
						});
					const baseClient = createCloudClient({
						accessToken: async () => "tok",
						fetchImpl: fetchImpl as unknown as typeof fetch,
						xhrFactory: transport === "xhr" ? xhrFactory : undefined,
					});
					const client = {
						...baseClient,
						openStream: (sid: string, opts?: { signal?: AbortSignal }) => {
							streamCalls += 1;
							return baseClient.openStream(sid, opts);
						},
						getSession: async (sid: string) =>
							summaryOf({ session_id: sid, status: "running" }),
						history: async () => ({
							entries: [],
							has_more: false,
							next_cursor: null,
							events: [],
						}),
					};
					const ep = createCloudEndpoints(client as never);
					const errs: Array<{ surface: string; retry: string }> = [];
					const stream = ep.sessionStream("cs-off", {
						onFrame: () => undefined,
						onError: (e) =>
							errs.push({
								surface: (e as { surface: string }).surface,
								retry: (e as { retry: string }).retry,
							}),
					});
					stream.connection.start();
					await vi.advanceTimersByTimeAsync(0);
					await vi.advanceTimersByTimeAsync(300_000);
					expect(streamCalls).toBe(1);
					expect(stream.connection.isRunning).toBe(false);
					expect(errs.length).toBe(1);
					expect(errs[0]?.surface).not.toBe("retry");
					expect(errs[0]?.retry).toBe("never");
					stream.stop();
					expect(unhandled).toEqual([]);
				} finally {
					process.off("unhandledRejection", onUnhandled);
					vi.useRealTimers();
				}
			}
		},
	);

	it.each(["fetch", "xhr"] as const)(
		"S-3: %s /stream 429 honors Retry-After: 30 (no retry at 29,999ms, retries after 30,001ms)",
		async (transport) => {
			vi.useFakeTimers();
			try {
				let streamCalls = 0;
				const okStream = () =>
					new Response(sseBytes(""), {
						status: 200,
						headers: { "content-type": "text/event-stream" },
					});
				const fetchImpl = vi.fn(async (_u: string | URL | Request) => {
					if (transport === "xhr") throw new TypeError("force xhr");
					streamCalls += 1;
					if (streamCalls === 1) {
						return jsonRes(
							429,
							{ error: { code: "rate_limited" } },
							{ "Retry-After": "30" },
						);
					}
					return okStream();
				});
				const xhrFactory = () =>
					new ScriptedXhr((x) => {
						streamCalls += 1;
						if (streamCalls === 1) {
							x.status = 429;
							x.responseText = JSON.stringify({
								error: { code: "rate_limited" },
							});
							x.respHeaders["retry-after"] = "30";
							x.readyState = 2;
							x.onreadystatechange?.();
						} else {
							x.status = 200;
							x.readyState = 2;
							x.onreadystatechange?.();
						}
					});
				const baseClient = createCloudClient({
					accessToken: async () => "tok",
					fetchImpl: fetchImpl as unknown as typeof fetch,
					xhrFactory: transport === "xhr" ? xhrFactory : undefined,
				});
				let openStreamCalls = 0;
				const client = {
					...baseClient,
					openStream: (sid: string, opts?: { signal?: AbortSignal }) => {
						openStreamCalls += 1;
						return baseClient.openStream(sid, opts);
					},
					getSession: async (sid: string) =>
						summaryOf({ session_id: sid, status: "running" }),
					history: async () => ({
						entries: [],
						has_more: false,
						next_cursor: null,
						events: [],
					}),
				};
				const ep = createCloudEndpoints(client as never);
				const stream = ep.sessionStream("cs-429", {
					onFrame: () => undefined,
					onError: () => undefined,
				});
				stream.connection.start();
				await vi.advanceTimersByTimeAsync(0);
				expect(openStreamCalls).toBe(1);
				await vi.advanceTimersByTimeAsync(29_999);
				expect(openStreamCalls).toBe(1);
				await vi.advanceTimersByTimeAsync(2);
				expect(openStreamCalls).toBe(2);
				stream.stop();
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it("S-3: XHR non-2xx parses body code and Retry-After identically to fetch", async () => {
		const x1 = await openXhrByteStream(
			() =>
				new ScriptedXhr((x) => {
					x.status = 403;
					x.responseText = JSON.stringify({
						error: { code: "preview_not_enabled" },
					});
					x.readyState = 2;
					x.onreadystatechange?.();
				}),
			"https://api.radienthq.com/v1/remote-compute/cloud/sessions/s/stream",
			"tok",
			undefined,
			5000,
		).catch((e: unknown) => e);
		expect(x1).toBeInstanceOf(CloudError);
		expect((x1 as CloudError).kind).toBe("preview_not_enabled");

		const x2 = await openXhrByteStream(
			() =>
				new ScriptedXhr((x) => {
					x.status = 429;
					x.respHeaders["retry-after"] = "30";
					x.responseText = "{}";
					x.readyState = 2;
					x.onreadystatechange?.();
				}),
			"https://api.radienthq.com/v1/remote-compute/cloud/sessions/s/stream",
			"tok",
			undefined,
			5000,
		).catch((e: unknown) => e);
		expect((x2 as CloudError).retryAfterMs).toBe(30_000);

		// Also through client.openStream XHR fallback:
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: (async () => {
				throw new TypeError("network");
			}) as unknown as typeof fetch,
			xhrFactory: () =>
				new ScriptedXhr((x) => {
					x.status = 403;
					x.responseText = JSON.stringify({
						error: { code: "preview_not_enabled" },
					});
					x.readyState = 2;
					x.onreadystatechange?.();
				}),
		});
		const viaClient = await client.openStream("s").catch((e: unknown) => e);
		expect((viaClient as CloudError).kind).toBe("preview_not_enabled");
	});

	it("S-4: pre-aborted signal and mid-initial-fetch abort suppress all frames and streams", async () => {
		const base = createCloudClient({ accessToken: async () => "tok" });
		let resolveSummary!: (s: CloudSessionSummary) => void;
		const getSession = vi.fn(
			() =>
				new Promise<CloudSessionSummary>((res) => {
					resolveSummary = res;
				}),
		);
		const openStream = vi.fn();
		const client = {
			...base,
			openStream,
			getSession,
			history: vi.fn(async () => ({
				entries: [],
				has_more: false,
				next_cursor: null,
				events: [],
			})),
		};
		const ep = createCloudEndpoints(client as never);

		// Pre-aborted: inert handle, no initial fetches, start is no-op.
		const pre = new AbortController();
		pre.abort();
		const preFrames: unknown[] = [];
		const s0 = ep.sessionStream("s-pre", {
			signal: pre.signal,
			onFrame: (f) => preFrames.push(f),
		});
		s0.connection.start();
		await new Promise((r) => setTimeout(r, 10));
		expect(openStream).toHaveBeenCalledTimes(0);
		expect(getSession).toHaveBeenCalledTimes(0);
		expect(preFrames).toHaveLength(0);

		// Abort before deferred getSession resolves -> 0 onFrame calls.
		const ac = new AbortController();
		const frames: unknown[] = [];
		const handle = ep.sessionStream("s-mid", {
			signal: ac.signal,
			onFrame: (f) => frames.push(f),
		});
		ac.abort();
		resolveSummary(summaryOf());
		await new Promise((r) => setTimeout(r, 20));
		handle.connection.start();
		handle.stop();
		expect(frames).toHaveLength(0);
		expect(openStream).toHaveBeenCalledTimes(0);
	});

	it("S-4: openCloudByteStream keeps external abort forwarding after headers and release() aborts controller", async () => {
		let capturedSignal: AbortSignal | undefined;
		const fetchImpl = vi.fn(
			async (_u: string | URL | Request, init?: RequestInit) => {
				capturedSignal = init?.signal ?? undefined;
				return new Response(sseBytes(""), { status: 200 });
			},
		) as unknown as typeof fetch;
		const ac = new AbortController();
		const s1 = await openCloudByteStream(
			{ accessToken: async () => "tok", fetchImpl },
			"/v1/remote-compute/cloud/sessions/a/stream",
			{ signal: ac.signal },
		);
		expect(capturedSignal?.aborted).toBe(false);
		ac.abort();
		expect(capturedSignal?.aborted).toBe(true);
		await s1.release();
		await s1.release();

		// release() alone also aborts the per-open fetch controller.
		let sig2: AbortSignal | undefined;
		const s2 = await openCloudByteStream(
			{
				accessToken: async () => "tok",
				fetchImpl: (async (_u: unknown, init?: RequestInit) => {
					sig2 = init?.signal ?? undefined;
					return new Response(sseBytes(""), { status: 200 });
				}) as unknown as typeof fetch,
			},
			"/v1/remote-compute/cloud/sessions/b/stream",
		);
		await s2.release();
		expect(sig2?.aborted).toBe(true);
	});

	it("S-5: non-https and non-Radient origins are rejected before fetch/xhr ever runs", async () => {
		const fetchSpy = vi.fn(
			async (_url: string | URL | Request, _init?: RequestInit) =>
				jsonRes(200, { ok: true, path: ["uploads", "hello.txt"].join("/") }),
		);
		const xhrSpy = vi.fn();
		const deps = {
			accessToken: async () => "secret-token",
			fetchImpl: fetchSpy as unknown as typeof fetch,
			xhrFactory: () => {
				xhrSpy();
				return new ScriptedXhr();
			},
		};
		for (const bad of [
			"http://192.168.1.50:9999/sse",
			"https://evil.example.com/sse",
			"httpfoo://evil.example.com/sse",
		]) {
			if (bad === "httpfoo://evil.example.com/sse") {
				// Non-http scheme string is treated as a relative path on the
				// canonical https origin — never an off-origin URL.
				await openCloudByteStream(
					{
						...deps,
						fetchImpl: (async (u: string) => {
							expect(u.startsWith("https://api.radienthq.com/")).toBe(true);
							return jsonRes(403, { error: { code: "preview_not_enabled" } });
						}) as unknown as typeof fetch,
					},
					bad,
				).catch(() => undefined);
				continue;
			}
			const err = await openCloudByteStream(deps, bad).catch((e: unknown) => e);
			expect(err).toBeInstanceOf(CloudError);
			expect((err as CloudError).kind).toBe("transport");
		}
		expect(fetchSpy).toHaveBeenCalledTimes(0);
		expect(xhrSpy).toHaveBeenCalledTimes(0);

		// Evil baseUrl rejected before any fetch.
		expect(() =>
			createCloudClient({
				accessToken: async () => "tok",
				baseUrl: "http://192.168.1.50:9999",
				fetchImpl: fetchSpy as unknown as typeof fetch,
			}),
		).toThrow(CloudError);
		expect(() =>
			createCloudClient({
				accessToken: async () => "tok",
				baseUrl: "https://evil.example.com",
				fetchImpl: fetchSpy as unknown as typeof fetch,
			}),
		).toThrow(CloudError);
		// openCloudStreamWithDeps respects explicit allowed test baseUrl/origin.
		await openCloudStreamWithDeps(
			{
				accessToken: async () => "tok",
				baseUrl: "https://api.radienthq.com",
				fetchImpl: (async () =>
					jsonRes(403, {
						error: { code: "preview_not_enabled" },
					})) as unknown as typeof fetch,
			},
			"s",
		).catch(() => undefined);
		expect(fetchSpy).toHaveBeenCalledTimes(0);
	});

	it("S-5: 3xx / opaqueredirect responses and XHR responseURL cross-origin are rejected", async () => {
		const fetch302 = vi.fn(async () =>
			jsonRes(302, {}, { Location: "https://evil.example.com" }),
		);
		const s302 = await openCloudByteStream(
			{
				accessToken: async () => "tok",
				fetchImpl: fetch302 as unknown as typeof fetch,
			},
			"/v1/remote-compute/cloud/sessions/a/stream",
		).catch((e: unknown) => e);
		expect(s302).toBeInstanceOf(CloudError);
		expect(fetch302).toHaveBeenCalledTimes(1);

		const opaque = await openCloudByteStream(
			{
				accessToken: async () => "tok",
				fetchImpl: (async () =>
					({
						type: "opaqueredirect",
						status: 0,
						headers: new Headers(),
					}) as unknown as Response) as unknown as typeof fetch,
			},
			"/v1/remote-compute/cloud/sessions/a/stream",
		).catch((e: unknown) => e);
		expect(opaque).toBeInstanceOf(CloudError);
		expect((opaque as CloudError).kind).toBe("transport");

		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: fetch302 as unknown as typeof fetch,
		});
		await expect(client.capacity()).rejects.toBeInstanceOf(CloudError);

		// XHR responseURL origin mismatch rejected before body resolves.
		const xErr = await openXhrByteStream(
			() =>
				new ScriptedXhr((x) => {
					x.status = 200;
					x.responseURL = "https://evil.example.com/stolen";
					x.readyState = 2;
					x.onreadystatechange?.();
				}),
			"https://api.radienthq.com/v1/remote-compute/cloud/sessions/s/stream",
			"tok",
			undefined,
			5000,
		).catch((e: unknown) => e);
		expect(xErr).toBeInstanceOf(CloudError);
	});

	it("S-6: uploadFile rejects traversal/control/oversize paths & base64 pre-network and normalizes valid paths", async () => {
		const fetchSpy = vi.fn(
			async (_url: string | URL | Request, _init?: RequestInit) =>
				jsonRes(200, { ok: true, path: ["uploads", "hello.txt"].join("/") }),
		);
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: fetchSpy as unknown as typeof fetch,
		});
		const badPaths = [
			"../../../../etc/cron.d/pwn",
			"/etc/passwd",
			"a\\b",
			"a/../../b",
			"a\u0000b.txt",
			"C:/x.txt",
			"uploads/",
			`${"x".repeat(201)}.txt`,
		];
		for (const p of badPaths) {
			const e = await client
				.uploadFile("s1", { path: p, content_base64: VALID_B64 })
				.catch((err: unknown) => err);
			expect(e).toBeInstanceOf(CloudError);
			expect((e as CloudError).kind).toBe("invalid");
			expect((e as CloudError).status).toBe(400);
		}
		const badB64 = await client
			.uploadFile("s1", {
				path: "hello.txt",
				content_base64: "A".repeat(6_000_004),
			})
			.catch((err: unknown) => err);
		expect((badB64 as CloudError).kind).toBe("invalid");
		const nonAlphabet = await client
			.uploadFile("s1", { path: "hello.txt", content_base64: "!!!!" })
			.catch((err: unknown) => err);
		expect((nonAlphabet as CloudError).kind).toBe("invalid");
		expect(fetchSpy).toHaveBeenCalledTimes(0);

		await client.uploadFile("s1", {
			path: "hello.txt",
			content_base64: VALID_B64,
		});
		await client.uploadFile("s1", {
			path: ["uploads", "hello.txt"].join("/"),
			content_base64: VALID_B64,
		});
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		for (const [, init] of fetchSpy.mock.calls) {
			const body = JSON.parse(String(init?.body));
			expect(body.path).toBe(["uploads", "hello.txt"].join("/"));
		}

		// startCloudSessionFromPrompt rejects invalid files BEFORE VM create.
		const createSession = vi.fn();
		const startErr = await startCloudSessionFromPrompt({
			client: { createSession } as never,
			text: "hi",
			computeMode: "cheap",
			idleTimeoutSeconds: 900,
			files: [{ path: "../../../etc/passwd", contentBase64: VALID_B64 }],
		}).catch((e: unknown) => e);
		expect((startErr as CloudError).kind).toBe("invalid");
		expect(createSession).toHaveBeenCalledTimes(0);
	});
});

/* ---------------------------------------------------------------- W2-M1 */

interface Ev {
	id: string;
	type: string;
	data: Record<string, unknown>;
	created_at: string;
}

function p3BuildMessages(events: readonly Ev[]) {
	const byId = new Map<string, Record<string, unknown>>();
	const order: string[] = [];
	for (const ev of events) {
		if (ev.type !== "mirror_delta") continue;
		const data = ev.data ?? {};
		const items: Record<string, unknown>[] = [];
		if (Array.isArray(data.messages_tail)) {
			for (const m of data.messages_tail as Record<string, unknown>[]) {
				if (m && typeof m === "object") items.push(m);
			}
		}
		if (Array.isArray(data.events)) {
			for (const m of data.events as Record<string, unknown>[]) {
				if (
					m &&
					typeof m === "object" &&
					("role" in m || "text" in m || "content" in m)
				) {
					items.push(m);
				}
			}
		}
		items.forEach((m, idx) => {
			const roleRaw = typeof m.role === "string" ? m.role : "assistant";
			const role = ["user", "assistant", "system", "tool"].includes(roleRaw)
				? roleRaw
				: "assistant";
			const text =
				typeof m.text === "string"
					? m.text
					: typeof m.content === "string"
						? m.content
						: "";
			if (text.trim() === "") return;
			const id =
				typeof m.id === "string" && m.id.trim() !== ""
					? m.id
					: `${ev.id}:${idx}`;
			if (!byId.has(id)) order.push(id);
			byId.set(id, {
				id,
				role,
				text,
				content: text,
				created_at: ev.created_at,
			});
		});
	}
	return order.map((id) => byId.get(id) as Record<string, unknown>);
}

/** Exact P3 `ListEventsPage` semantics (`cloud_store.go:625-671`). */
function listEventsPage(allAsc: readonly Ev[], cursor: string, limit: number) {
	let end = allAsc.length;
	if (cursor !== "") {
		const idx = allAsc.findIndex((e) => e.id === cursor);
		if (idx === -1) {
			return { events: [], messages: [], next_cursor: "", has_more: false };
		}
		end = idx;
	}
	const start = Math.max(0, end - limit);
	const page = allAsc.slice(start, end);
	const hasMore = start > 0 && page.length > 0;
	const next = hasMore ? (page[0]?.id ?? "") : "";
	return {
		events: page,
		messages: p3BuildMessages(page),
		next_cursor: next,
		has_more: next !== "",
	};
}

describe("P8 R2 security round-2 delta regressions (S-8..S-11)", () => {
	afterEach(() => {
		// Restore spies BEFORE real timers: a setTimeout spy captured under fake
		// timers would otherwise overwrite native setTimeout in restoreAllMocks.
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	const STREAM_URL =
		"https://api.radienthq.com/v1/remote-compute/cloud/sessions/sid-1/stream";

	it("S-8: Retry-After parser clamps numeric seconds, HTTP-dates and non-finite/overflow inputs", async () => {
		const future400d = new Date(
			Date.now() + 400 * 24 * 3600 * 1000,
		).toUTCString();
		const pastDate = new Date(Date.now() - 60_000).toUTCString();
		const cases: Array<[string, number]> = [
			["2592000", MAX_TIMER_DELAY_MS], // 30 days -> > 2^31-1 ms
			[future400d, MAX_TIMER_DELAY_MS],
			["9".repeat(30), MAX_TIMER_DELAY_MS],
			["9".repeat(400), MAX_TIMER_DELAY_MS], // Infinity seconds
			["0", 0],
			[pastDate, 0],
			["not-a-date", 0], // non-HTTP-date NaN -> null on CloudError
		];
		for (const [header, expected] of cases) {
			const client = createCloudClient({
				accessToken: async () => "tok",
				fetchImpl: (async () =>
					jsonRes(
						429,
						{ error: { code: "rate_limited" } },
						{ "Retry-After": header },
					)) as unknown as typeof fetch,
			});
			const err = await client.openStream("sid-1").catch((e: unknown) => e);
			expect(err).toBeInstanceOf(CloudError);
			if (header === "not-a-date") {
				expect((err as CloudError).retryAfterMs).toBeNull();
			} else {
				expect((err as CloudError).retryAfterMs).toBe(expected);
				expect(Number.isFinite((err as CloudError).retryAfterMs)).toBe(true);
			}
		}

		// XHR non-2xx path shares the same parser and must also clamp.
		const xErr = await openXhrByteStream(
			() =>
				new ScriptedXhr((x) => {
					x.status = 429;
					x.respHeaders["retry-after"] = "2592000";
					x.responseText = "{}";
					x.readyState = 2;
					x.onreadystatechange?.();
				}),
			STREAM_URL,
			"tok",
			undefined,
			5000,
		).catch((e: unknown) => e);
		expect((xErr as CloudError).retryAfterMs).toBe(MAX_TIMER_DELAY_MS);
	});

	it.each([
		["delta-seconds 2592000", "2592000"],
		["HTTP-date 400 days out", "HTTP_DATE"],
		["30-digit delta-seconds", "9".repeat(30)],
	] as const)(
		"S-8: /stream 429 Retry-After %s never overflows setTimeout or hot-loops (fake timers)",
		async (_label, rawHeader) => {
			vi.useFakeTimers();
			const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
			const streamUrls: string[] = [];
			const fetchImpl = (async (input: unknown) => {
				const url =
					typeof input === "string"
						? input
						: input instanceof URL
							? input.toString()
							: (input as Request).url;
				if (url.endsWith("/stream")) streamUrls.push(url);
				return jsonRes(
					429,
					{ error: { code: "rate_limited" } },
					{
						"Retry-After":
							rawHeader === "HTTP_DATE"
								? new Date(Date.now() + 400 * 24 * 3600 * 1000).toUTCString()
								: rawHeader,
					},
				);
			}) as unknown as typeof fetch;
			const client = createCloudClient({
				accessToken: async () => "tok",
				fetchImpl,
			});
			const conn = new CloudSseConnection(
				(signal) => client.openStream("sid-1", { signal }),
				() => {},
				() => {},
				() => {},
			);
			conn.start();
			await vi.advanceTimersByTimeAsync(0);
			expect(streamUrls.length).toBe(1);

			// 5 minutes later: still no reconnect (previously fired every ~1 ms).
			await vi.advanceTimersByTimeAsync(300_000);
			expect(streamUrls.length).toBe(1);
			expect(
				setTimeoutSpy.mock.calls.some(([, ms]) => ms === MAX_TIMER_DELAY_MS),
			).toBe(true);
			for (const [, ms] of setTimeoutSpy.mock.calls) {
				expect(typeof ms).toBe("number");
				expect(ms as number).toBeGreaterThan(1);
				expect(ms as number).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
			}

			// It still honours the clamped ceiling and reconnects once at 2^31-1 ms.
			await vi.advanceTimersByTimeAsync(MAX_TIMER_DELAY_MS - 300_000 - 1);
			expect(streamUrls.length).toBe(1);
			await vi.advanceTimersByTimeAsync(2);
			expect(streamUrls.length).toBe(2);
			conn.stop();
			setTimeoutSpy.mockRestore();
		},
	);

	it("S-8: defense-in-depth loop clamp handles direct RelayError retryAfterMs (non-finite / huge / negative)", async () => {
		vi.useFakeTimers();
		for (const raw of [
			Number.POSITIVE_INFINITY,
			Number.NaN,
			-5,
			-Number.POSITIVE_INFINITY,
			10 ** 14,
		]) {
			let calls = 0;
			const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
			const conn = new CloudSseConnection(
				async () => {
					calls += 1;
					throw new RelayError("rate-limited", "rate limited", {
						status: 429,
						retryAfterMs: raw,
					});
				},
				() => {},
				() => {},
				() => {},
			);
			conn.start();
			await vi.advanceTimersByTimeAsync(300_000);
			// Huge finite hint waits at MAX_TIMER_DELAY_MS; non-finite/negative hints fall
			// back to the bounded 0.5-5s backoff curve (never 1ms or negative).
			if (Number.isFinite(raw) && raw > 0) {
				expect(calls).toBe(1);
			} else {
				expect(calls).toBeLessThan(150);
				expect(calls).toBeGreaterThan(1);
			}
			for (const [, ms] of setTimeoutSpy.mock.calls) {
				expect(ms as number).toBeGreaterThanOrEqual(250);
				expect(ms as number).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
			}
			conn.stop();
			setTimeoutSpy.mockRestore();
		}
	});

	it("S-8: real-timer sessionStream with 429 Retry-After 2592000 makes <=1 /stream request in 150ms", async () => {
		const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
		let streamCalls = 0;
		let totalCalls = 0;
		const fetchImpl = (async (input: unknown) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: (input as Request).url;
			totalCalls += 1;
			if (url.endsWith("/stream")) streamCalls += 1;
			return jsonRes(
				429,
				{ error: { code: "rate_limited" } },
				{ "Retry-After": "2592000" },
			);
		}) as unknown as typeof fetch;
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl,
		});
		const eps = createCloudEndpoints(client);
		const h = eps.sessionStream("sid-1", {
			onFrame: () => {},
			onState: () => {},
			onError: () => {},
		});
		h.connection.start();
		await new Promise((r) => setTimeout(r, 150));
		h.stop();
		// sessionStream intentionally issues one initial getSession + history alongside /stream.
		expect(streamCalls).toBeLessThanOrEqual(1);
		expect(totalCalls).toBeLessThanOrEqual(3);
		for (const [, ms] of setTimeoutSpy.mock.calls) {
			if (typeof ms === "number") {
				expect(ms).toBeGreaterThanOrEqual(0);
				expect(ms).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
			}
		}
	}, 15_000);

	it("S-9: 503 Retry-After is carried on RelayError and honoured at 60s (plus clamped on huge 5xx hints)", async () => {
		const mapped = cloudErrorToRelayError(
			new CloudError({
				kind: "unreachable",
				status: 503,
				retryAfterMs: 60_000,
			}),
		);
		expect(mapped.retryAfterMs).toBe(60_000);
		expect(mapped.retry).toBe("after-backoff");
		expect(mapped.surface).toBe("retry");

		vi.useFakeTimers();
		let calls = 0;
		const fetchImpl = (async () => {
			calls += 1;
			return jsonRes(
				503,
				{ error: { code: "unavailable" } },
				{ "Retry-After": "60" },
			);
		}) as unknown as typeof fetch;
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl,
		});
		const conn = new CloudSseConnection(
			(signal) => client.openStream("sid-1", { signal }),
			() => {},
			() => {},
			() => {},
		);
		conn.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(calls).toBe(1);
		await vi.advanceTimersByTimeAsync(59_999);
		expect(calls).toBe(1);
		await vi.advanceTimersByTimeAsync(2);
		expect(calls).toBe(2);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(calls).toBe(3);
		conn.stop();

		// Huge 5xx Retry-After must also be capped at MAX_TIMER_DELAY_MS (no overflow).
		let hugeCalls = 0;
		const hugeFetch = (async () => {
			hugeCalls += 1;
			return jsonRes(
				503,
				{ error: { code: "unavailable" } },
				{ "Retry-After": "2592000" },
			);
		}) as unknown as typeof fetch;
		const hugeClient = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: hugeFetch,
		});
		const hugeConn = new CloudSseConnection(
			(signal) => hugeClient.openStream("sid-1", { signal }),
			() => {},
			() => {},
			() => {},
		);
		hugeConn.start();
		await vi.advanceTimersByTimeAsync(300_000);
		expect(hugeCalls).toBe(1);
		hugeConn.stop();
	});

	it("S-10: reconnect() during backoff wakes loop immediately (including long Retry-After and double-wake)", async () => {
		vi.useFakeTimers();
		let calls = 0;
		const conn = new CloudSseConnection(
			async () => {
				calls += 1;
				throw new CloudError({
					kind: "unreachable",
					status: 503,
					retryAfterMs: 30_000,
				});
			},
			() => {},
			() => {},
			() => {},
		);
		conn.start();
		await vi.advanceTimersByTimeAsync(50);
		expect(calls).toBe(1);

		conn.reconnect();
		conn.reconnect(); // second call in same tick must not re-wake or corrupt state
		await vi.advanceTimersByTimeAsync(10);
		expect(calls).toBe(2);
		expect(conn.isRunning).toBe(true);
		conn.stop();
		expect(conn.isRunning).toBe(false);
	});

	it("S-10: stop() during backoff settles sleep and leaves no timer or further opens", async () => {
		vi.useFakeTimers();
		let calls = 0;
		const errors: unknown[] = [];
		const states: string[] = [];
		const conn = new CloudSseConnection(
			async () => {
				calls += 1;
				throw new CloudError({ kind: "unreachable", status: 503 });
			},
			() => {},
			(s) => {
				states.push(s.state);
			},
			(e) => errors.push(e),
		);
		conn.start();
		await vi.advanceTimersByTimeAsync(50);
		expect(calls).toBe(1);
		expect(conn.isRunning).toBe(true);

		conn.stop();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(calls).toBe(1);
		expect(conn.isRunning).toBe(false);
		expect(states[states.length - 1]).toBe("closed");
		expect(errors).toHaveLength(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("S-11: openXhrByteStream pre-headers external abort aborts XHR and rejects immediately", async () => {
		// Deterministic fake-timer proof: settles within the 5ms abort tick and clears openTimeout.
		vi.useFakeTimers();
		const holder: { xhr: ScriptedXhr | null } = { xhr: null };
		let scriptRan = false;
		class PreHeaderXhr extends ScriptedXhr {
			constructor() {
				super(() => {
					scriptRan = true;
				});
				this.readyState = 1;
			}
			override abort(): void {
				super.abort();
				// Real XHR fires onabort synchronously inside abort().
				this.onabort?.();
			}
		}
		const ctl = new AbortController();
		const p = openXhrByteStream(
			() => {
				const x = new PreHeaderXhr();
				holder.xhr = x;
				return x;
			},
			STREAM_URL,
			"tok",
			ctl.signal,
			15_000,
		);
		const assertion = expect(p).rejects.toMatchObject({ kind: "transport" });
		await vi.advanceTimersByTimeAsync(0);
		expect(scriptRan).toBe(true);
		expect(holder.xhr?.aborted).toBe(false);
		ctl.abort();
		await assertion;
		expect(holder.xhr?.aborted).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(20_000);
	});

	it("S-11: real-timer pre-headers abort settles within 200ms (not pending until 15s openTimeout)", async () => {
		const holder: { xhr: ScriptedXhr | null } = { xhr: null };
		class PreHeaderXhr extends ScriptedXhr {
			constructor() {
				super((x) => {
					setTimeout(() => ctl.abort(), 5);
					expect(x.readyState).toBe(1);
				});
				this.readyState = 1;
			}
		}
		const ctl = new AbortController();
		const p = openXhrByteStream(
			() => {
				const x = new PreHeaderXhr();
				holder.xhr = x;
				return x;
			},
			STREAM_URL,
			"tok",
			ctl.signal,
			15_000,
		);
		const outcome = await Promise.race([
			p.then(
				() => "resolved",
				() => "rejected",
			),
			new Promise<string>((r) =>
				setTimeout(() => r("still-pending-after-200ms"), 200),
			),
		]);
		expect(outcome).toBe("rejected");
		expect(holder.xhr?.aborted).toBe(true);
	}, 5_000);
});

describe("W2-M1 cross-lane history cursor pagination (RelayEndpoints.history → client.history → HistoryWindow)", () => {
	it("120 events / 120 daemon message ids with limit=50 reach all 120 unique messages in order, zero overlap, cursor always ev_", async () => {
		const allEv: Ev[] = [];
		for (let i = 0; i < 120; i += 1) {
			const n = String(i).padStart(3, "0");
			allEv.push({
				id: `ev_${n}`,
				type: "mirror_delta",
				created_at: new Date(1700000000000 + i * 1000).toISOString(),
				data: {
					messages_tail: [
						{ id: `msg_${n}`, role: "assistant", text: `message ${n}` },
					],
				},
			});
		}
		const seenCursors: Array<string | null> = [];
		const fetchImpl = (async (u: string) => {
			const url = new URL(String(u));
			const cursorParam = url.searchParams.get("cursor");
			seenCursors.push(cursorParam);
			const limit = Number(url.searchParams.get("limit") ?? "50");
			// Exactly P3's `ListEventsPage(cursor ?? "", limit)`.
			const res = listEventsPage(allEv, cursorParam ?? "", limit);
			return jsonRes(200, { msg: "ok", result: res });
		}) as unknown as typeof fetch;

		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl,
		});
		const ep = createCloudEndpoints(client);
		const window = new HistoryWindow(
			(before, signal) => ep.history("c_page", { before, limit: 50, signal }),
			() => undefined,
		);

		await window.load(true);
		expect(window.rows).toHaveLength(50);
		expect(window.rows[0]?.id).toBe("msg_070");
		expect(window.hasMore).toBe(true);

		await window.load(false);
		expect(window.hasMore).toBe(true);
		expect(window.olderState).toBe("more");

		await window.load(false);
		const ids = window.rows.map((r) => r.id);
		const expected = Array.from(
			{ length: 120 },
			(_, i) => `msg_${String(i).padStart(3, "0")}`,
		);
		expect(ids).toEqual(expected);
		expect(new Set(ids).size).toBe(120);
		expect(window.hasMore).toBe(false);
		expect(window.olderState).toBe("end");

		for (const c of seenCursors) {
			expect(c).not.toBe("");
			expect(c?.startsWith("msg_") ?? false).toBe(false);
		}
		expect(seenCursors.filter((c) => c !== null).length).toBe(2);
		for (const c of seenCursors.filter((c) => c !== null)) {
			expect(c?.startsWith("ev_")).toBe(true);
		}
	});

	it("multi-message events, message-free events and fallback `ev:idx` ids also paginate without loss", async () => {
		const allEv: Ev[] = [];
		const expectedIds: string[] = [];
		for (let i = 0; i < 130; i += 1) {
			const n = String(i).padStart(3, "0");
			const evId = `ev_${n}`;
			const data: Record<string, unknown> = {};
			if (i % 7 === 0) {
				// Non-transcript event (status envelope): no messages.
				data.messages_tail = [{ role: "system", text: "" }];
			} else if (i % 5 === 0) {
				// Two messages in one event, one without a daemon id -> ev:idx fallback.
				data.events = [
					{ role: "user", text: `fallback msg at ${i}` },
					{ id: `msg_${n}_b`, role: "assistant", text: `second ${i}` },
				];
				expectedIds.push(`${evId}:0`, `msg_${n}_b`);
			} else {
				data.messages_tail = [
					{ id: `msg_${n}`, role: "assistant", text: `m ${i}` },
				];
				expectedIds.push(`msg_${n}`);
			}
			allEv.push({
				id: evId,
				type: "mirror_delta",
				created_at: new Date(1700000000000 + i * 1000).toISOString(),
				data,
			});
		}
		const seenCursors: Array<string | null> = [];
		const fetchImpl = (async (u: string) => {
			const url = new URL(String(u));
			const c = url.searchParams.get("cursor");
			seenCursors.push(c);
			const res = listEventsPage(
				allEv,
				c ?? "",
				Number(url.searchParams.get("limit") ?? "40"),
			);
			return jsonRes(200, { result: res });
		}) as unknown as typeof fetch;
		const ep = createCloudEndpoints(
			createCloudClient({ accessToken: async () => "tok", fetchImpl }),
		);
		const w = new HistoryWindow(
			(before) => ep.history("c_mix", { before, limit: 40 }),
			() => undefined,
		);
		await w.load(true);
		let guard = 0;
		while (w.hasMore && guard < 30) {
			await w.load(false);
			guard += 1;
		}
		expect(w.error).toBeNull();
		expect(w.hasMore).toBe(false);
		const ids = w.rows.map((r) => r.id);
		expect(new Set(ids).size).toBe(ids.length); // zero duplicates
		expect(ids.sort()).toEqual([...expectedIds].sort());
		for (const c of seenCursors) {
			if (c !== null) {
				expect(c).not.toBe("");
				expect(c.startsWith("ev_")).toBe(true);
			}
		}
	});

	it("cloudProjectionFor sets transcript_has_older truthfully so seedFromProjection never marks hasMore=false early", () => {
		const p = cloudProjectionFor({
			sessionId: "s1",
			summary: summaryOf(),
			entries: [],
			version: 1,
		});
		expect(p.transcript_has_older).toBe(true);
	});

	it("bareSid: client and endpoints strip cloud: prefix on session paths", async () => {
		const urls: string[] = [];
		const fetchImpl = (async (u: string) => {
			urls.push(String(u));
			return jsonRes(200, {
				session_id: "abc",
				status: "running",
				compute_mode: "fast",
				accepted: true,
				command_id: "c1",
			});
		}) as unknown as typeof fetch;
		const base = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl,
		});
		await base.getSession("cloud:abc");
		await base.steer("cloud:abc", { text: "x", request_id: "r1" });
		await base.stop("cloud:abc", "interrupt");
		const client = {
			...base,
			steer: vi.fn(async (_sid: string, _body: unknown, _opts?: unknown) => ({
				accepted: true,
				queued: false,
				status: "running",
				command_id: "c2",
			})),
			stop: vi.fn(async () => ({ status: "running" })),
		};
		const ep = createCloudEndpoints(client as never);
		await ep.command("cloud:abc", {
			op: "steer",
			command_id: "11111111-1111-4111-8111-111111111111",
			text: "hello",
		} as never);
		expect(client.steer.mock.calls[0]?.[0]).toBe("abc");
		expect(urls).toHaveLength(3);
		for (const u of urls) {
			expect(u).toContain("/sessions/abc");
			expect(u).not.toContain("cloud%3A");
		}
	});
});

describe("Copy & settings helpers (C15, C16, C17, C18, C19, C20, C21, W2-m1, N1)", () => {
	it("C15: spotCapacityUnavailablePrompt shows rate prompt + Switch only when fastRate known", () => {
		const known = spotCapacityUnavailablePrompt({ rate: "$0.13" }, "fallback");
		expect(known.body).toBe(
			"Spot capacity is unavailable right now. Switch to Faster at $0.13 per hour to continue now.",
		);
		expect(known.showSwitchFast).toBe(true);

		const unknown = spotCapacityUnavailablePrompt(
			null,
			t("mobile.cloud_session.refusal.capacity_unavailable"),
		);
		expect(unknown.body).toBe(
			"No cloud machines are free right now. Try again in a few minutes.",
		);
		expect(unknown.showSwitchFast).toBe(false);
	});

	it("C16: switched notice rate resolution (a) client fallback, (b) server fast compute_mode, (c) null rate & explicit switch", () => {
		const cap = {
			enabled: true,
			eligible: true,
			funded: true,
			compute_modes: [
				{ id: "fast", price_usd_per_hour: "0.13029" },
				{ id: "cheap", price_usd_per_hour: "0.04" },
			],
		};
		const fastRate = formatHourlyRateFromPrice(
			cap.compute_modes[0]?.price_usd_per_hour,
		);
		// (a) client spotFallback route params
		const r1 = resolveSpotSwitchedNoticeRate({
			sessionId: "s-a",
			requestedComputeMode: "cheap",
			spotSwitchedParam: true,
			spotFallbackRateParam: "$0.13",
			sessionComputeMode: "fast",
		});
		expect(r1).toBe("$0.13");
		expect(
			t("mobile.cloud_session.spot.switched_notice", { rate: r1 ?? "" }),
		).toBe(
			"Switched to Faster at $0.13 per hour because spot capacity is full.",
		);

		// (b) requested cheap, server summary / compute_mode returned fast
		const r2 = resolveSpotSwitchedNoticeRate({
			sessionId: "s-b",
			requestedComputeMode: "cheap",
			sessionComputeMode: "fast",
			capacityFastRate: fastRate,
		});
		expect(r2).toBe("$0.13");

		// (c) null rate never fabricates — returns null so notice is suppressed
		const r3 = resolveSpotSwitchedNoticeRate({
			sessionId: "s-c",
			requestedComputeMode: "cheap",
			spotSwitchedParam: true,
			sessionComputeMode: "fast",
			capacityFastRate: null,
			summaryPriceUsdPerHour: null,
		});
		expect(r3).toBeNull();

		// summary rate fallback when capacity fast rate missing
		const r4 = resolveSpotSwitchedNoticeRate({
			sessionId: "s-d",
			spotSwitchedParam: true,
			summaryPriceUsdPerHour: "$0.13029",
		});
		expect(r4).toBe("$0.13");

		// explicit Switch to Faster tap suppresses segment-level notice
		markExplicitFasterSwitch("s-explicit");
		expect(
			resolveSpotSwitchedNoticeRate({
				sessionId: "s-explicit",
				requestedComputeMode: "cheap",
				sessionComputeMode: "fast",
				capacityFastRate: "$0.13",
			}),
		).toBeNull();

		// Home is NOT pre-shown spot.fallback_prompt as a switched notice
		expect(
			t("mobile.cloud_session.spot.switched_notice", { rate: "$0.13" }),
		).not.toContain("to continue now");
	});

	it("C16: startCloudSessionFromPrompt returns computeMode so server-direct cheap→fast is detected", async () => {
		const res = await startCloudSessionFromPrompt({
			client: {
				createSession: async () => ({
					session_id: "cs_srv",
					status: "provisioning",
					compute_mode: "fast",
				}),
			},
			text: "hello",
			computeMode: "cheap",
			idleTimeoutSeconds: 900,
		});
		expect(res.computeMode).toBe("fast");
		expect(
			resolveSpotSwitchedNoticeRate({
				sessionId: res.sessionId,
				requestedComputeMode: "cheap",
				sessionComputeMode: res.computeMode,
				capacityFastRate: "$0.13",
			}),
		).toBe("$0.13");
	});

	it("C17: switcher subtitle is Ready · Faster regardless of funded flag", () => {
		const sub = cloudSwitcherReadySubtitle(
			t("mobile.cloud_session.tier.faster_title"),
		);
		expect(sub).toBe("Ready · Faster");
		expect(sub).not.toBe(t("mobile.refusal.balance_out.title"));
	});

	it("W2-m1: sub-hour free time never renders 0 hours and renders allowance even when cheapRate is null", () => {
		const baseCap = {
			enabled: true,
			eligible: true,
			funded: true,
			free_hours: { enabled: true, remaining_seconds: 2700 },
			compute_modes: [{ id: "cheap", price_usd_per_hour: "0.04" }],
		};
		const withRate = cloudFreeHoursAllowanceText(baseCap);
		expect(withRate).toBeTruthy();
		expect(withRate?.startsWith("0 ")).toBe(false);
		expect(withRate).not.toContain("0 free compute hour");

		const noRate = cloudFreeHoursAllowanceText({
			...baseCap,
			compute_modes: [],
		});
		expect(noRate).toBeTruthy();
		expect(noRate).not.toContain("0 free compute hour");
		expect(noRate).toContain("free compute hour");
	});

	it("C18/C20/C21: exact i18n values, notes and placeholder keys across locales", () => {
		for (const loc of [
			"en",
			"fr",
			"es",
			"ar",
			"ur",
			"zh-CN",
			"hi",
			"ru",
			"uk",
			"pt",
			"ko",
			"vi",
		]) {
			const mixed = renderFor(
				"mobile.cloud_session.allowance.mixed",
				{ hours: 1, rate: "$0.04" },
				loc,
			);
			expect(mixed).toBeTruthy();
			expect(mixed).not.toContain("—");
			expect(mixed).not.toContain("묣");
			expect(
				renderFor("mobile.cloud_session.menu.rename", {}, loc),
			).toBeTruthy();
			expect(
				renderFor("mobile.cloud_session.workspace.repo_placeholder", {}, loc),
			).toBe("owner/repo");
		}
		expect(cloudRenameLabel()).toBe("Rename chat");
		expect(
			renderFor("mobile.cloud_session.spot.switch_fast", {}, "zh-CN"),
		).toBe("切换到更快");
		expect(
			renderFor(
				"mobile.cloud_session.spot.fallback_prompt",
				{ rate: "$0.13" },
				"zh-CN",
			),
		).toBe(
			"当前没有可用的 spot 算力。立即切换到更快（每小时 $0.13）即可继续。",
		);

		const ctx = cloudSessionContext as Record<string, { note: string }>;
		expect(ctx["mobile.cloud_session.settings.policy_auto"]?.note).toContain(
			"(default)",
		);
		expect(ctx["mobile.cloud_session.refusal.sign_in"]?.note).not.toBe(
			ctx["mobile.cloud_session.refusal.unreachable"]?.note,
		);
	});

	it("C19: status_on_device exists in all 12 locales and uses ICU placeholders", () => {
		for (const loc of [
			"en",
			"fr",
			"es",
			"ar",
			"ur",
			"zh-CN",
			"hi",
			"ru",
			"uk",
			"pt",
			"ko",
			"vi",
		]) {
			const v = renderFor(
				"mobile.sidebar.row.status_on_device",
				{ status: "S", location: "L" },
				loc,
			);
			expect(v).toContain("S");
			expect(v).toContain("L");
		}
		expect(
			t("mobile.sidebar.row.status_on_device", {
				status: "Starting…",
				location: t("mobile.sidebar.row.on_device", {
					device: "Radient Cloud",
				}),
			}),
		).toBe("Starting… · On Radient Cloud");
	});
});
