import { afterEach, describe, expect, it, vi } from "vitest";
import { SseFrameReader } from "@/relay/sse";
import {
	CloudError,
	createCloudClient,
	openCloudByteStream,
	openXhrByteStream,
	type XhrLike,
} from "./cloud-client";

class FakeXhr implements XhrLike {
	readyState = 0;
	status = 0;
	responseText = "";
	onreadystatechange: (() => void) | null = null;
	onerror: (() => void) | null = null;
	ontimeout: (() => void) | null = null;
	onabort: (() => void) | null = null;
	headers: Record<string, string> = {};
	method = "";
	url = "";
	aborted = false;

	constructor(private readonly onOpenCb?: (x: FakeXhr) => void) {}

	open(method: string, url: string): void {
		this.method = method;
		this.url = url;
	}
	setRequestHeader(name: string, value: string): void {
		this.headers[name.toLowerCase()] = value;
	}
	send(): void {
		this.readyState = 2;
		this.status = 200;
		this.onreadystatechange?.();
		this.onOpenCb?.(this);
	}
	abort(): void {
		this.aborted = true;
	}
	pushText(delta: string): void {
		this.responseText += delta;
		this.readyState = 3;
		this.status = 200;
		this.onreadystatechange?.();
	}
	finishOk(): void {
		this.readyState = 4;
		this.status = 200;
		this.onreadystatechange?.();
	}
}

const jsonResponse = (
	status: number,
	body: unknown,
	headers?: Record<string, string>,
) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...(headers ?? {}) },
	});

describe("Cloud session settings", () => {
	it("uses one typed PATCH with the exact provider, opaque ID and bound receipt; rejects bundles and mixed ops", async () => {
		const requests: unknown[] = [];
		const client = createCloudClient({
			accessToken: async () => "synthetic",
			fetchImpl: async (url, init) => {
				expect(String(url)).toMatch("/sessions/scope/settings");
				if (init?.method === "GET")
					return jsonResponse(200, {
						result: {
							models: [
								{
									provider: "radient",
									model_id: "vendor/model",
									selector: "radient/vendor/model",
								},
								{
									provider: "other",
									model_id: "model",
									selector: "other/model",
									efforts: [],
								},
							],
							teams: [{ name: "remote" }],
							degraded: false,
						},
					});
				expect(init?.method).toBe("PATCH");
				const body = JSON.parse(String(init?.body));
				requests.push(body);
				return jsonResponse(200, {
					result: {
						ok: true,
						request_id: body.effort === "low" ? "wrong" : body.request_id,
					},
				});
			},
		});
		const choices = await client.sessionSettings("cloud:scope");
		expect(choices.models?.[0]?.efforts).toBeUndefined();
		expect(choices.models?.[1]?.efforts).toEqual([]);
		for (const value of [
			{ provider: "radient", model_id: "vendor/model" },
			{ effort: "auto" },
			{ team: "remote" },
			{ team: "" },
		]) {
			await client.changeSessionSetting("scope", value);
			expect(requests.at(-1)).toEqual({
				...value,
				request_id: expect.any(String),
			});
		}
		await expect(
			client.changeSessionSetting("scope", { effort: "low" }),
		).rejects.toMatchObject({ kind: "malformed" });
		await expect(
			client.changeSessionSetting("scope", { team: "remote", effort: "high" }),
		).rejects.toThrow();
		await expect(
			client.changeSessionSetting("scope", {
				team: "remote",
				team_bundle: {},
			} as never),
		).rejects.toThrow();
		expect(requests).toHaveLength(5);
	});
});

describe("cloud-client OAuth Bearer, refresh & token hygiene", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("sends Bearer OAuth token with credentials omit and unwraps house {msg, result} envelope", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const fetchImpl = vi.fn(
			async (url: string | URL | Request, init?: RequestInit) => {
				calls.push({ url: String(url), init: init ?? {} });
				return jsonResponse(200, {
					msg: "ok",
					result: {
						enabled: true,
						eligible: true,
						funded: false,
						free_hours: { enabled: true, remaining_seconds: 14400 },
					},
				});
			},
		);
		const client = createCloudClient({
			accessToken: async () => "tok-access-1",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const cap = await client.capacity();
		expect(cap.enabled).toBe(true);
		expect(cap.funded).toBe(false);
		expect(cap.free_hours?.remaining_seconds).toBe(14400);
		expect(calls[0]?.url).toBe(
			"https://api.radienthq.com/v1/remote-compute/cloud/capacity",
		);
		const headers = calls[0]?.init.headers as Record<string, string>;
		expect(headers.authorization).toBe("Bearer tok-access-1");
		expect(calls[0]?.init.credentials).toBe("omit");
	});

	it("refreshes ONCE on 401 via accessToken({force:true}) and retries, and stops after a second 401", async () => {
		const tokenResponses: string[] = [];
		let callIndex = 0;
		const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
			const auth = (init?.headers as Record<string, string> | undefined)
				?.authorization;
			tokenResponses.push(auth ?? "");
			callIndex += 1;
			if (callIndex <= 1) return jsonResponse(401, { code: "unauthorized" });
			if (callIndex <= 2) {
				return jsonResponse(200, {
					msg: "ok",
					result: { enabled: true, eligible: true, funded: true },
				});
			}
			return jsonResponse(401, { code: "unauthorized" });
		});
		const accessToken = vi.fn(async (opts?: { force?: boolean }) =>
			opts?.force ? "tok-fresh" : "tok-stale",
		);
		const client = createCloudClient({
			accessToken,
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const cap = await client.capacity();
		expect(cap.enabled).toBe(true);
		expect(tokenResponses).toEqual(["Bearer tok-stale", "Bearer tok-fresh"]);
		expect(
			accessToken.mock.calls.filter(
				(c) => (c[0] as { force?: boolean } | undefined)?.force,
			),
		).toHaveLength(1);

		// Second request gets 401 twice (stale then fresh) → throws sign_in without looping.
		// Next fresh call: stale→401, fresh→401:
		fetchImpl.mockClear();
		fetchImpl.mockImplementation(async () => {
			return jsonResponse(401, { code: "unauthorized" });
		});
		accessToken.mockClear();
		await expect(client.capacity({ signal: undefined })).rejects.toMatchObject({
			kind: "sign_in",
			status: 401,
		});
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		expect(accessToken).toHaveBeenCalledTimes(2); // initial + 1 force refresh only
	});

	it("never logs tokens and never exposes raw server msg/error/detail in CloudError", async () => {
		const secretToken = "tok-SUPER-SECRET-DO-NOT-LOG-123";
		const logs: string[] = [];
		for (const fn of ["log", "warn", "error", "info", "debug"] as const) {
			vi.spyOn(console, fn).mockImplementation((...args: unknown[]) => {
				logs.push(args.map(String).join(" "));
			});
		}
		const fetchImpl = vi.fn(async () =>
			jsonResponse(402, {
				msg: "RAW INTERNAL SERVER DETAIL tok-SUPER-SECRET-DO-NOT-LOG-123",
				error: { code: "insufficient_credits", message: "raw stack prose" },
				detail: "leaky detail",
			}),
		);
		const client = createCloudClient({
			accessToken: async () => secretToken,
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		let caught: unknown = null;
		try {
			await client.capacity();
		} catch (e) {
			caught = e;
		}
		expect(caught).toBeInstanceOf(CloudError);
		const err = caught as CloudError;
		expect(err.kind).toBe("insufficient_credits");
		expect(err.code).toBe("insufficient_credits");
		expect(err.message).not.toContain(secretToken);
		expect(err.message).not.toContain("RAW INTERNAL");
		expect(err.message).not.toContain("leaky detail");
		expect(JSON.stringify({ ...err })).not.toContain(secretToken);
		expect(logs.join(" ")).not.toContain(secretToken);
	});

	it("maps machine codes & Retry-After deterministically and rejects images before network", async () => {
		const cases: Array<[number, string, string]> = [
			[402, "insufficient_credits", "insufficient_credits"],
			[402, "billing_inactive", "billing_inactive"],
			[402, "billing_exhausted_running", "billing_exhausted_running"],
			[403, "preview_not_enabled", "preview_not_enabled"],
			[503, "capacity_unavailable", "capacity_unavailable"],
			[503, "admission_unavailable", "admission_unavailable"],
			[503, "attestation_unavailable", "attestation_unavailable"],
			[409, "run_limit", "run_limit"],
			[409, "session_running", "session_running"],
		];
		for (const [status, code, kind] of cases) {
			const fetchImpl = vi.fn(async () =>
				jsonResponse(status, { code }, { "retry-after": "7" }),
			);
			const client = createCloudClient({
				accessToken: async () => "tok",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			});
			try {
				await client.wake("s1");
				throw new Error("expected refusal");
			} catch (cause) {
				expect(cause).toBeInstanceOf(CloudError);
				expect((cause as CloudError).kind).toBe(kind);
				expect((cause as CloudError).retryAfterMs).toBe(7000);
			}
		}

		// Images rejected locally pre-network (never sent to cloud v1).
		const fetchImpl = vi.fn();
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		await expect(
			client.steer("s1", {
				text: "hi",
				request_id: "11111111-1111-4111-8111-111111111111",
				images: [{ data: "x" }],
			}),
		).rejects.toMatchObject({ kind: "cloud_images_unsupported" });
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("switchToFasterAndWake sends PATCH {compute_mode:'fast'} THEN POST /wake {} in strict order", async () => {
		const sequence: Array<{ method: string; url: string; body: unknown }> = [];
		const fetchImpl = vi.fn(
			async (url: string | URL | Request, init?: RequestInit) => {
				sequence.push({
					method: init?.method ?? "GET",
					url: String(url),
					body: init?.body ? JSON.parse(String(init.body)) : undefined,
				});
				return jsonResponse(200, {
					msg: "ok",
					result: { status: "provisioning" },
				});
			},
		);
		const client = createCloudClient({
			accessToken: async () => "tok",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const res = await client.switchToFasterAndWake("sid-9");
		expect(res.status).toBe("provisioning");
		expect(sequence).toHaveLength(2);
		expect(sequence[0]).toEqual({
			method: "PATCH",
			url: "https://api.radienthq.com/v1/remote-compute/cloud/sessions/sid-9",
			body: { compute_mode: "fast" },
		});
		expect(sequence[1]).toEqual({
			method: "POST",
			url: "https://api.radienthq.com/v1/remote-compute/cloud/sessions/sid-9/wake",
			body: {},
		});
	});
});

describe("SSE incremental stream transport with Authorization header (RFC §12 item 5 / §5.1)", () => {
	it("XHR readyState===3 incremental stream feeds SseFrameReader chunk-by-chunk with Bearer auth", async () => {
		const xhrs: FakeXhr[] = [];
		const factory = () => {
			const x = new FakeXhr(() => {
				// Multi-byte emoji split across pushes + partial JSON + keepalive comment.
				x.pushText(
					': keepalive\n\nevent: snapshot\ndata: {"type":"snapshot","version":1,"text":"hi ',
				);
				x.pushText("🚀");
				x.pushText(
					' 世界"}\n\nevent: message_delta\ndata: {"type":"message_delta","version":2,"delta_text":" world"}\n\n',
				);
				x.finishOk();
			});
			xhrs.push(x);
			return x;
		};
		const stream = await openXhrByteStream(
			factory,
			"https://api.radienthq.com/v1/remote-compute/cloud/sessions/s1/stream",
			"tok-sse-bearer",
			undefined,
			5_000,
		);
		const captured = xhrs[0];
		expect(captured).toBeDefined();
		expect(captured?.method).toBe("GET");
		expect(captured?.headers.authorization).toBe("Bearer tok-sse-bearer");
		expect(captured?.headers.accept).toBe("text/event-stream");

		const reader = new SseFrameReader(() => 1_000);
		const got: Array<{ event: string; data: string }> = [];
		for (;;) {
			const step = await stream.reader.read();
			if (step.done) break;
			if (step.value) {
				for (const f of reader.push(step.value)) {
					if (f.event !== "") got.push({ event: f.event, data: f.data });
				}
			}
		}
		expect(got).toHaveLength(2);
		expect(got[0]?.event).toBe("snapshot");
		expect(JSON.parse(got[0]?.data ?? "{}").text).toBe("hi 🚀 世界");
		expect(got[1]?.event).toBe("message_delta");
		expect(JSON.parse(got[1]?.data ?? "{}").delta_text).toBe(" world");
		await stream.release();
	});

	it("SseFrameReader reassembles arbitrary 7-byte slices including inside UTF-8 4-byte sequences", () => {
		const fullWire =
			'event: snapshot\ndata: {"type":"snapshot","version":1,"text":"hi 🚀 世界"}\n\n';
		const fullBytes = new TextEncoder().encode(fullWire);
		const r2 = new SseFrameReader(() => 1_000);
		const got: Array<{ event: string; data: string }> = [];
		for (let off = 0; off < fullBytes.length; off += 7) {
			for (const f of r2.push(fullBytes.slice(off, off + 7))) {
				if (f.event !== "") got.push({ event: f.event, data: f.data });
			}
		}
		for (const f of r2.finish()) {
			if (f.event !== "") got.push({ event: f.event, data: f.data });
		}
		expect(got).toHaveLength(1);
		expect(JSON.parse(got[0]?.data ?? "{}").text).toBe("hi 🚀 世界");
	});

	it("openCloudByteStream falls back to XHR when fetch returns 200 without ReadableStream body", async () => {
		const xhrFactory = () =>
			new FakeXhr((fx) => {
				fx.pushText(
					'event: snapshot\ndata: {"type":"snapshot","version":1}\n\n',
				);
				fx.finishOk();
			});
		const fakeFetch = vi.fn(
			async () =>
				({ status: 200, ok: true, body: null }) as unknown as Response,
		);
		const stream = await openCloudByteStream(
			{
				accessToken: async () => "tok-hermes",
				fetchImpl: fakeFetch,
				xhrFactory,
			},
			"https://api.radienthq.com/v1/remote-compute/cloud/sessions/s1/stream",
			{},
		);
		const reader = new SseFrameReader(() => 1);
		const got: string[] = [];
		for (;;) {
			const step = await stream.reader.read();
			if (step.done) break;
			if (step.value) {
				for (const f of reader.push(step.value)) {
					if (f.event !== "") got.push(f.event);
				}
			}
		}
		expect(got).toContain("snapshot");
		await stream.release();
	});
});
