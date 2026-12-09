// biome-ignore-all lint/performance/useTopLevelRegex: a regex literal inside an
// assertion is not a hot path — there is no per-request work here to hoist out of.
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
	RelayError,
	RelayHttpClient,
	type RelayRequest,
	type RequestAuth,
} from "../index";

const TUNNEL_ORIGIN =
	"https://aaaaaaaabbbbbbbbccccccccdddddddd-lop.radienthq.com";

/** The tunnel route's policy: we own the cookie header, the platform jar is off,
 *  and the origin is the tunnel's own origin (which is what both gates compare). */
const tunnelAuth: RequestAuth = {
	cookie: "__Host-radient-grant=header.payload.signature",
	origin: TUNNEL_ORIGIN,
	credentials: "omit",
};

/** The custom route's policy: the relay's cookie lives in the platform jar. */
const _customAuth: RequestAuth = {
	cookie: null,
	origin: "https://relay.example.internal",
	credentials: "include",
};

interface Captured {
	url: string;
	init: RequestInit & { headers: Record<string, string> };
	headerNames: string[];
}

function captureFetch(
	responder: (request: Captured) => Response | Promise<Response>,
) {
	const calls: Captured[] = [];
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const headers = (init?.headers ?? {}) as Record<string, string>;
		const captured: Captured = {
			url: String(input),
			init: { ...(init ?? {}), headers },
			headerNames: Object.keys(headers).map((name) => name.toLowerCase()),
		};
		calls.push(captured);
		return await responder(captured);
	}) as unknown as typeof globalThis.fetch;
	return { calls, fetchImpl };
}

function client(
	fetchImpl: typeof globalThis.fetch,
	overrides: Partial<ConstructorParameters<typeof RelayHttpClient>[0]> = {},
) {
	return new RelayHttpClient({
		baseUrl: TUNNEL_ORIGIN,
		auth: () => tunnelAuth,
		fetchImpl,
		...overrides,
	});
}

function json(
	body: unknown,
	status = 200,
	headers: Record<string, string> = {},
): Response {
	return new Response(status === 204 ? null : JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
}

describe("the header contract", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it("never follows a redirect, and never lets anything cache a JSON body", async () => {
		const { calls, fetchImpl } = captureFetch(() =>
			json({ ok: true, version: 5, sessions: 0, dist: false }),
		);
		await client(fetchImpl).json("healthz", {
			method: "GET",
			path: "/healthz",
		});
		expect(calls[0]?.init.redirect).toBe("manual");
		/* `secure_cookie()` is dead code in the relay, so JSON API responses carry no
		 * `Cache-Control` at all — the policy has to be ours. */
		expect(calls[0]?.init.cache).toBe("no-store");
	});

	it("sets a JSON content type only when there is a body", async () => {
		const { calls, fetchImpl } = captureFetch((request) =>
			request.url.endsWith("/pin")
				? json({ ok: true, pinned: true })
				: json({ ok: true, version: 5, sessions: 0, dist: false }),
		);
		const http = client(fetchImpl);
		await http.json("healthz", { method: "GET", path: "/healthz" });
		await http.json("pin", {
			method: "POST",
			path: "/api/sessions/x/pin",
			body: { pinned: true },
		});
		expect(calls[0]?.init.headers["content-type"]).toBeUndefined();
		expect(calls[1]?.init.headers["content-type"]).toBe("application/json");
		expect(calls[1]?.init.body).toBe('{"pinned":true}');
	});

	it("resolves an absolute URL for the owner API without the relay's base", async () => {
		/* The owner API's envelope is `{msg, result}`, which is not a relay payload
		 * this build has a schema for yet; the assertions here are about the URL and
		 * the headers, so the body is the probe's. */
		const { calls, fetchImpl } = captureFetch(() =>
			json({ ok: true, version: 5, sessions: 0, dist: false }),
		);
		await client(fetchImpl).json("healthz", {
			method: "GET",
			path: "",
			absoluteUrl: "https://api.radienthq.com/v1/tunnels",
			headers: { authorization: "Bearer owner-token" },
		});
		expect(calls[0]?.url).toBe("https://api.radienthq.com/v1/tunnels");
		expect(calls[0]?.init.headers.authorization).toBe("Bearer owner-token");
	});
});

describe("timeouts and transport failures are never a success", () => {
	it("turns an expired deadline into a transport error", async () => {
		const neverSettles = ((_: RequestInfo | URL, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) => {
				/* Honour the abort the client's deadline raises, the way fetch does. */
				init?.signal?.addEventListener("abort", () =>
					reject(new Error("The operation was aborted.")),
				);
			})) as unknown as typeof globalThis.fetch;
		const http = client(neverSettles, { timeoutMs: 20 });
		const error = (await http
			.json("healthz", { method: "GET", path: "/healthz" })
			.catch((caught: unknown) => caught)) as RelayError;
		expect(error).toBeInstanceOf(RelayError);
		expect(error.kind).toBe("transport");
		expect(error.envelope).toBe("keep");
	});

	it("names its own deadline in Last error, and a cut connection as a reset (PR #261 U2-2)", async () => {
		const neverSettles = ((_: RequestInfo | URL, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(new Error("The operation was aborted.")),
				);
			})) as unknown as typeof globalThis.fetch;
		const timedOut = (await client(neverSettles, { timeoutMs: 20 })
			.json("healthz", { method: "GET", path: "/healthz" })
			.catch((caught: unknown) => caught)) as RelayError;
		/* 20 ms rounds to 0 s; the 20 s production default reads "timeout 20s". */
		expect(timedOut.summary).toBe("transport timeout 0s");
		const cut = (async () => {
			throw new TypeError("Failed to fetch");
		}) as unknown as typeof globalThis.fetch;
		const reset = (await client(cut, { timeoutMs: 20_000 })
			.json("healthz", { method: "GET", path: "/healthz" })
			.catch((caught: unknown) => caught)) as RelayError;
		expect(reset.summary).toBe("transport reset");
		/* A fixed identifier, never the runtime's own words. */
		expect(reset.summary).not.toContain("Failed");
	});

	it("names a deadline that fires during the body read as a timeout", async () => {
		const stalledBody = ((_: RequestInfo | URL, init?: RequestInit) =>
			Promise.resolve({
				ok: true,
				status: 200,
				type: "basic",
				headers: new Headers({ "content-type": "application/json" }),
				body: null,
				text: () =>
					new Promise<string>((_resolve, reject) =>
						init?.signal?.addEventListener("abort", () =>
							reject(new Error("aborted")),
						),
					),
			})) as unknown as typeof globalThis.fetch;
		const error = (await client(stalledBody, { timeoutMs: 1_000 })
			.json("healthz", { method: "GET", path: "/healthz" })
			.catch((caught: unknown) => caught)) as RelayError;
		expect(error).toBeInstanceOf(RelayError);
		expect(error.summary).toBe("transport timeout 1s");
	});

	it("covers credential renewal with the request's own deadline", async () => {
		// Review round 1, R1-M2: on the tunnel route `auth()` renews an expiring
		// grant, so it is a network round trip. The deadline used to be armed AFTER
		// it, which excluded the renewal from the request's budget entirely — a
		// stalled token endpoint held the caller for as long as the renewal took.
		let sent = 0;
		const fetchImpl = (async () => {
			sent += 1;
			return json({ ok: true });
		}) as unknown as typeof globalThis.fetch;
		const http = client(fetchImpl, {
			timeoutMs: 20,
			/* A renewal that never answers, and that ignores its signal — the race is
			 * what has to enforce the budget, not the renewal's cooperation. */
			auth: () => new Promise<RequestAuth>(() => undefined),
		});
		const started = Date.now();
		const error = (await http
			.json("healthz", { method: "GET", path: "/healthz" })
			.catch((caught: unknown) => caught)) as RelayError;
		expect(error).toBeInstanceOf(RelayError);
		expect(error.kind).toBe("transport");
		expect(Date.now() - started).toBeLessThan(2000);
		// Nothing was sent with credentials nobody is waiting for any more.
		expect(sent).toBe(0);
	});

	it("hands the caller's abort to the renewal and sends nothing after it", async () => {
		// A route switch must cancel the pending renewal, not just the fetch: the
		// signal travels INTO auth (review round 1, R1-M2).
		const controller = new AbortController();
		let authSignal: AbortSignal | undefined;
		let sawAbort = false;
		let sent = 0;
		const fetchImpl = (async () => {
			sent += 1;
			return json({ ok: true });
		}) as unknown as typeof globalThis.fetch;
		const http = client(fetchImpl, {
			timeoutMs: 0,
			auth: (signal) => {
				authSignal = signal;
				return new Promise<RequestAuth>(() => {
					signal?.addEventListener("abort", () => {
						sawAbort = true;
					});
				});
			},
		});
		const pending = http.json("healthz", {
			method: "GET",
			path: "/healthz",
			signal: controller.signal,
		});
		await vi.waitFor(() => expect(authSignal).toBeDefined());
		controller.abort();
		const error = (await pending.catch(
			(caught: unknown) => caught,
		)) as RelayError;
		expect(sawAbort).toBe(true);
		expect(error).toBeInstanceOf(RelayError);
		expect(error.kind).toBe("transport");
		expect(sent).toBe(0);
	});

	it("aborts an in-flight request when the caller's signal fires", async () => {
		const controller = new AbortController();
		const seen: boolean[] = [];
		/* The request must actually be in flight before the abort, or the mock would
		 * be asserting an abort that no fetch ever received. */
		let markStarted: () => void = () => undefined;
		const started = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) => {
				markStarted();
				const fail = () => {
					seen.push(true);
					reject(new Error("aborted"));
				};
				if (init?.signal?.aborted) {
					fail();
					return;
				}
				init?.signal?.addEventListener("abort", fail);
			})) as unknown as typeof globalThis.fetch;
		const http = client(hanging, { timeoutMs: 0 });
		const request: RelayRequest = {
			method: "GET",
			path: "/healthz",
			signal: controller.signal,
		};
		const pending = http
			.json("healthz", request)
			.catch((caught: unknown) => caught);
		await started;
		controller.abort();
		const error = (await pending) as RelayError;
		expect(seen).toEqual([true]);
		expect(error.kind).toBe("transport");
	});
});

describe("a 2xx body that does not match its schema", () => {
	it("is a malformed-frame error, not a value with missing fields", async () => {
		const { fetchImpl } = captureFetch(() =>
			json({ ok: true, version: "five", sessions: 0, dist: false }),
		);
		const http = client(fetchImpl);
		const error = (await http
			.json("healthz", { method: "GET", path: "/healthz" })
			.catch((caught: unknown) => caught)) as RelayError;
		expect(error.kind).toBe("malformed-frame");
		expect(error.message).toContain("healthz");
		/* Admission was never proven, so a persisted command stays retryable. */
		expect(error.envelope).toBe("keep");
	});
});

describe("streams", () => {
	it("returns a reader without consuming the body, so frames survive", async () => {
		const { fetchImpl } = captureFetch(
			() =>
				new Response(
					'event: sessions\ndata: {"sessions":[],"degraded":[],"capabilities":{}}\n\n',
					{
						status: 200,
						headers: { "content-type": "text/event-stream; charset=utf-8" },
					},
				),
		);
		const http = client(fetchImpl);
		const stream = await http.stream({
			method: "GET",
			path: "/api/sessions/events",
		});
		const { value } = await stream.reader.read();
		expect(new TextDecoder().decode(value)).toContain("event: sessions");
		await stream.release();
	});
});

describe("binary bodies", () => {
	it("returns bytes and the mime type", async () => {
		const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
		const { fetchImpl } = captureFetch(
			() =>
				new Response(bytes, {
					status: 200,
					headers: { "content-type": "image/png" },
				}),
		);
		const http = client(fetchImpl);
		const result = await http.bytes({
			method: "GET",
			path: "/api/sessions/x/image?entry=y&i=0",
		});
		expect(Array.from(result.bytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);
		expect(result.mimeType).toBe("image/png");
	});
});

describe("a runtime that cannot stream is named, not faked", () => {
	it("refuses a response with no readable body", async () => {
		const { fetchImpl } = captureFetch(
			() =>
				({
					ok: true,
					status: 200,
					headers: new Headers(),
					body: null,
				}) as unknown as Response,
		);
		const http = client(fetchImpl);
		const error = (await http
			.stream({ method: "GET", path: "/api/sessions/events" })
			.catch((caught: unknown) => caught)) as RelayError;
		expect(error).toBeInstanceOf(RelayError);
		expect(error.kind).toBe("transport");
		expect(error.message).toContain("cannot stream");
	});
});

describe("a runtime with no fetch at all", () => {
	it("fails at construction, naming the problem, rather than on every request", () => {
		/* The failure this prevents: the app boots on a platform that never bound the
		 * global, and every request fails later as a `transport` error — which reads
		 * as "the relay is unreachable" when the real problem is the build. */
		vi.stubGlobal("fetch", undefined);
		try {
			expect(
				() =>
					new RelayHttpClient({
						baseUrl: TUNNEL_ORIGIN,
						auth: () => tunnelAuth,
					}),
			).toThrow(/no fetch on this runtime/);

			/* An injected implementation is the caller's own function and needs no
			 * global, so construction still succeeds — the boundary is the fallback. */
			const injected = (async () =>
				new Response("{}", {
					status: 200,
					headers: { "content-type": "application/json" },
				})) as unknown as typeof globalThis.fetch;
			expect(
				() =>
					new RelayHttpClient({
						baseUrl: TUNNEL_ORIGIN,
						auth: () => tunnelAuth,
						fetchImpl: injected,
					}),
			).not.toThrow();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("streaming headers, ETag/304 cache, and abort-safe GET coalescing", () => {
	it("sends Accept: text/event-stream and Cache-Control: no-cache when streaming", async () => {
		const { calls, fetchImpl } = captureFetch(
			() =>
				new Response(
					'event: sessions\ndata: {"sessions":[],"degraded":[]}\n\n',
					{
						status: 200,
						headers: { "content-type": "text/event-stream; charset=utf-8" },
					},
				),
		);
		const http = client(fetchImpl);
		const stream = await http.stream({
			method: "GET",
			path: "/api/sessions/events",
		});
		const headers = new Headers(calls[0]?.init.headers);
		expect(headers.get("accept")).toBe("text/event-stream");
		expect(headers.get("cache-control")).toBe("no-cache");
		expect(calls[0]?.init.cache).toBe("no-store");
		await stream.release();
	});

	it("caches 200 JSON responses with ETag, sends If-None-Match, serves 304 from cache, enforces >1 MiB skip & LRU eviction, and clears on clearCache()", async () => {
		let rev = 1;
		const seenIfNoneMatch: Array<string | null> = [];
		const { fetchImpl } = captureFetch(({ url, init }) => {
			const hdrs = new Headers(init.headers);
			const inm = hdrs.get("if-none-match");
			seenIfNoneMatch.push(inm);
			if (url.endsWith("/api/big")) {
				return new Response(
					JSON.stringify({
						ok: true,
						version: 1,
						sessions: 0,
						dist: false,
						pad: "x".repeat(1_100_000),
					}),
					{
						status: 200,
						headers: {
							"content-type": "application/json",
							etag: 'W/"big-1"',
						},
					},
				);
			}
			const currentEtag = `W/"rev-${rev}"`;
			if (inm === currentEtag) {
				return new Response(null, {
					status: 304,
					headers: { etag: currentEtag },
				});
			}
			return new Response(
				JSON.stringify({ ok: true, version: rev, sessions: 0, dist: false }),
				{
					status: 200,
					headers: {
						"content-type": "application/json",
						etag: currentEtag,
					},
				},
			);
		});

		const http = client(fetchImpl);
		const first = await http.json("healthz", {
			method: "GET",
			path: "/api/models",
		});
		expect(first.version).toBe(1);
		expect(seenIfNoneMatch[0]).toBeNull();

		// Second call sends If-None-Match and receives 304 -> parses cached text
		const second = await http.json("healthz", {
			method: "GET",
			path: "/api/models",
		});
		expect(second.version).toBe(1);
		expect(seenIfNoneMatch[1]).toBe('W/"rev-1"');

		// Server updates ETag -> 200 replaces cache
		rev = 2;
		const third = await http.json("healthz", {
			method: "GET",
			path: "/api/models",
		});
		expect(third.version).toBe(2);
		expect(seenIfNoneMatch[2]).toBe('W/"rev-1"');

		// Responses > 1 MiB are never cached
		await http.json("healthz", { method: "GET", path: "/api/big" });
		await http.json("healthz", { method: "GET", path: "/api/big" });
		expect(seenIfNoneMatch.at(-1)).toBeNull();

		// clearCache() wipes cached entries (route/account switch isolation)
		http.clearCache();
		await http.json("healthz", { method: "GET", path: "/api/models" });
		expect(seenIfNoneMatch.at(-1)).toBeNull();

		// LRU cap (64 entries): filling 65 distinct paths evicts the oldest entry
		for (let i = 0; i < 65; i += 1) {
			await http.json("healthz", { method: "GET", path: `/api/lru/${i}` });
		}
		const beforeProbe = seenIfNoneMatch.length;
		await http.json("healthz", { method: "GET", path: "/api/lru/0" });
		// Entry 0 was evicted -> no If-None-Match header sent
		expect(seenIfNoneMatch[beforeProbe]).toBeNull();
	});

	it("coalesces concurrent identical GETs and isolates per-caller AbortSignal without cancelling siblings", async () => {
		let fetchCount = 0;
		let capturedSignal: AbortSignal | undefined;
		const pendingFetch: { resolve: ((res: Response) => void) | null } = {
			resolve: null,
		};
		const fetchImpl = (async (
			_url: string | URL | Request,
			init?: RequestInit,
		) => {
			fetchCount += 1;
			capturedSignal = init?.signal ?? undefined;
			return new Promise<Response>((resolve, reject) => {
				pendingFetch.resolve = resolve;
				init?.signal?.addEventListener("abort", () => {
					const err = new Error("aborted");
					err.name = "AbortError";
					reject(err);
				});
			});
		}) as unknown as typeof globalThis.fetch;

		const http = client(fetchImpl);
		const acA = new AbortController();
		const acB = new AbortController();

		const pA = http.json("healthz", {
			method: "GET",
			path: "/api/models",
			signal: acA.signal,
		});
		const pB = http.json("healthz", {
			method: "GET",
			path: "/api/models",
			signal: acB.signal,
		});
		// Let auth microtask dispatch the single shared fetch
		await Promise.resolve();
		await Promise.resolve();
		expect(fetchCount).toBe(1);

		// Aborting caller A rejects ONLY caller A without aborting the shared fetch
		acA.abort();
		await expect(pA).rejects.toMatchObject({
			kind: "transport",
			message: expect.stringMatching(/abort/i),
		});
		expect(capturedSignal?.aborted).toBe(false);

		// Resolve shared fetch -> caller B succeeds cleanly
		pendingFetch.resolve?.(
			new Response(
				JSON.stringify({ ok: true, version: 5, sessions: 0, dist: false }),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			),
		);
		await expect(pB).resolves.toMatchObject({ ok: true, version: 5 });

		// When ALL coalesced callers abort, the shared underlying AbortController aborts too
		const acC = new AbortController();
		const acD = new AbortController();
		const pC = http.json("healthz", {
			method: "GET",
			path: "/api/commands",
			signal: acC.signal,
		});
		const pD = http.json("healthz", {
			method: "GET",
			path: "/api/commands",
			signal: acD.signal,
		});
		await Promise.resolve();
		await Promise.resolve();
		expect(fetchCount).toBe(2);
		acC.abort();
		await expect(pC).rejects.toMatchObject({
			kind: "transport",
			message: expect.stringMatching(/abort/i),
		});
		expect(capturedSignal?.aborted).toBe(false);
		acD.abort();
		await expect(pD).rejects.toMatchObject({
			kind: "transport",
			message: expect.stringMatching(/abort/i),
		});
		expect(capturedSignal?.aborted).toBe(true);
	});

	it("still refuses opaque redirects (status 0) on ETag-cached GETs instead of treating 304 as a redirect", async () => {
		let callCount = 0;
		const fetchImpl = (async () => {
			callCount += 1;
			if (callCount === 1) {
				return new Response(
					JSON.stringify({ ok: true, version: 1, sessions: 0, dist: false }),
					{
						status: 200,
						headers: {
							"content-type": "application/json",
							etag: 'W/"health-v1"',
						},
					},
				);
			}
			// Simulate browser `redirect: "manual"` opaque redirect (e.g. proxy auth redirect)
			return {
				type: "opaqueredirect",
				status: 0,
				ok: false,
				headers: new Headers(),
				body: null,
				text: async () => "",
			} as unknown as Response;
		}) as unknown as typeof globalThis.fetch;

		const http = client(fetchImpl);
		const seeded = await http.json("healthz", {
			method: "GET",
			path: "/healthz",
		});
		expect(seeded.version).toBe(1);

		await expect(
			http.json("healthz", { method: "GET", path: "/healthz" }),
		).rejects.toMatchObject({
			kind: "transport",
			status: 0,
		});
	});
});
