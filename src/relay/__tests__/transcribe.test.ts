// biome-ignore-all lint/style/noNonNullAssertion: an assertion after a guard is
// the guard.
/**
 * The transcribe transport: the multipart body's field name, the statuses the
 * route reads rather than throws, and the `401` that must go through the shared
 * reload rule instead of being swallowed as a transcription failure.
 */

/* The encoder that actually builds the request body on the phone: SDK 57's global
 * `fetch` is `expo/fetch`, and this is the module it converts a `FormData` with.
 * Reaching into the package's source is deliberate — asserting against our own
 * copy of what we BELIEVE the encoder accepts is how this defect survived review.
 * An expo upgrade that moves the file fails this import loudly instead of
 * quietly weakening the test. */
import { convertFormDataAsync } from "expo/src/winter/fetch/convertFormData";
import { afterEach, describe, expect, it, vi } from "vitest";

import { capabilitiesSchema } from "@/contracts/schemas";
import {
	RelayEndpoints,
	RelayError,
	RelayHttpClient,
	type RelayRequest,
	type RequestAuth,
} from "@/relay";
import {
	isValidTranscriptionSessionId,
	transcribeForm,
	transcribeSessionChunkForm,
} from "@/relay/endpoints";

const BASE = "https://tunnel.example.invalid";
const INVALID_SESSION_ID_ERROR = /Invalid transcription session id/;
const INVALID_CHUNK_INDEX_ERROR = /Invalid transcription chunk index/;
const auth: RequestAuth = { cookie: null, origin: BASE, credentials: "omit" };

/** A fake `RelayHttpClient` that records the one request `transcribe` builds and
 *  answers with a canned status and body. Used where the assertion is about the
 *  REQUEST shape (`accept`, the multipart field name), not the classification. */
class CapturingHttp {
	request: RelayRequest | null = null;
	constructor(private readonly answer: { status: number; text: string }) {}
	async raw(request: RelayRequest) {
		this.request = request;
		return {
			status: this.answer.status,
			headers: {},
			text: this.answer.text,
			redirectHidden: false,
		};
	}
}

describe("transcribeForm", () => {
	it("names the file part `audio` — the daemon's required field", () => {
		const form = transcribeForm({ audio: new Blob(["x"]), filename: "a.m4a" });
		const part = form.get("audio");
		expect(part).toBeInstanceOf(Blob);
		expect(form.get("language") ?? null).toBeNull();
	});

	it("carries the forward-compat fields only when supplied", () => {
		const withFields = transcribeForm({
			audio: new Blob(["x"]),
			language: "en",
			prompt: "names",
			model: "whisper-1",
		});
		expect(withFields.get("language")).toBe("en");
		expect(withFields.get("prompt")).toBe("names");
		expect(withFields.get("model")).toBe("whisper-1");
	});
});

describe("RelayEndpoints.transcribe", () => {
	it("posts multipart to /api/transcribe and permits the refusal statuses", async () => {
		const http = new CapturingHttp({ status: 200, text: '{"text":"hi"}' });
		const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);
		await endpoints.transcribe({ audio: new Blob(["x"]), filename: "r.m4a" });
		const request = http.request!;
		expect(request.method).toBe("POST");
		expect(request.path).toBe("/api/transcribe");
		expect(request.multipart).toBeInstanceOf(FormData);
		expect(request.body).toBeUndefined();
		const accept = [...(request.accept ?? [])].sort();
		expect(accept).toEqual(
			[400, 402, 403, 404, 409, 413, 422, 429, 500, 502, 503].sort(),
		);
		/* `401` is deliberately NOT accepted: the transport's taxonomy must raise
		 * it so the shared reload rule runs once. */
		expect(request.accept ?? []).not.toContain(401);
	});

	it("returns Voice Lock 403 personal_auth_required and 503 isolation_unavailable as data", async () => {
		for (const [status, code] of [
			[403, "personal_auth_required"],
			[503, "isolation_unavailable"],
		] as const) {
			const body = JSON.stringify({ error: "Voice Lock refused", code });
			const fetchImpl = (async () =>
				new Response(body, {
					status,
					headers: { "content-type": "application/json" },
				})) as unknown as typeof globalThis.fetch;
			const endpoints = new RelayEndpoints(
				new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
			);
			expect(await endpoints.transcribe({ audio: new Blob(["x"]) })).toEqual({
				status,
				text: body,
			});
		}
	});

	it("returns the status and body for a refusal rather than throwing", async () => {
		const http = new CapturingHttp({
			status: 413,
			text: JSON.stringify({ error: "too big" }),
		});
		const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);
		const answer = await endpoints.transcribe({ audio: new Blob(["x"]) });
		expect(answer).toEqual({ status: 413, text: '{"error":"too big"}' });
	});

	it("raises a 401 through the shared reload rule (clear-all)", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
			calls.push({ url: String(url), init: init ?? {} });
			return new Response(JSON.stringify({ error: "auth required" }), {
				status: 401,
				headers: { "content-type": "application/json" },
			});
		}) as unknown as typeof globalThis.fetch;
		const client = new RelayHttpClient({
			baseUrl: BASE,
			auth: () => auth,
			fetchImpl,
		});
		const endpoints = new RelayEndpoints(client);
		let thrown: unknown = null;
		try {
			await endpoints.transcribe({ audio: new Blob(["x"]) });
		} catch (cause) {
			thrown = cause;
		}
		expect(thrown).toBeInstanceOf(RelayError);
		expect((thrown as RelayError).kind).toBe("relay-unauthorized");
		expect((thrown as RelayError).envelope).toBe("clear-all");
		/* The body reached the wire as multipart, and NO content-type was set by us
		 * (the platform's serialiser owns the boundary). */
		expect(calls[0]!.init.body).toBeInstanceOf(FormData);
		const headers = calls[0]!.init.headers as Record<string, string>;
		expect(headers["content-type"]).toBeUndefined();
	});

	it("sends a 402 refusal back as data, not as an error", async () => {
		const fetchImpl = (async () =>
			new Response(JSON.stringify({ error: "out of credit" }), {
				status: 402,
				headers: { "content-type": "application/json" },
			})) as unknown as typeof globalThis.fetch;
		const endpoints = new RelayEndpoints(
			new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
		);
		expect(await endpoints.transcribe({ audio: new Blob(["x"]) })).toEqual({
			status: 402,
			text: '{"error":"out of credit"}',
		});
	});
});

describe("the native upload's bytes part", () => {
	/* The runtime's `FormData` keeps a part as given — React Native's does, and
	 * `expo/fetch` patches it — while this Node host's undici `FormData` stringifies
	 * anything that is not a `Blob`. So the assertions run against a stand-in with
	 * the runtime's semantics, and the ENCODER stays the real one. */
	class RuntimeFormData {
		readonly parts: [string, unknown][] = [];
		append(name: string, value: unknown) {
			this.parts.push([name, value]);
		}
		get(name: string) {
			return this.parts.find(([key]) => key === name)?.[1] ?? null;
		}
		entries() {
			return this.parts[Symbol.iterator]();
		}
	}

	const audioBytes = new TextEncoder().encode("fake-m4a-bytes");
	const bytesPart = {
		name: "recording.m4a",
		type: "audio/mp4",
		bytes: async () => audioBytes,
	};

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("is the `audio` field of the body the encoder builds", async () => {
		vi.stubGlobal("FormData", RuntimeFormData);
		const form = transcribeForm({ audio: bytesPart });
		expect(form.get("audio")).toBe(bytesPart);

		const { body } = await convertFormDataAsync(
			form as unknown as FormData,
			"TESTBOUNDARY",
		);
		const text = new TextDecoder().decode(body);
		expect(text).toContain(
			'content-disposition: form-data; name="audio"; filename="recording.m4a"',
		);
		expect(text).toContain("content-type: audio/mp4");
		expect(text).toContain("fake-m4a-bytes");
	});

	it("reproduces what the `{ uri }` descriptor hits, so bytes are what make the upload possible", async () => {
		/* The premise of the fix, kept as a control: this is the encoder's own
		 * refusal — defect 2 — and it is why the caller cannot hand over the
		 * descriptor React Native's `fetch` would have read. */
		vi.stubGlobal("FormData", RuntimeFormData);
		const uriPart = {
			uri: "file:///cache/recording.m4a",
			name: "recording.m4a",
			type: "audio/mp4",
		};
		const form = transcribeForm({ audio: uriPart });
		expect(form.get("audio")).toEqual(uriPart);
		await expect(
			convertFormDataAsync(form as unknown as FormData, "TESTBOUNDARY"),
		).rejects.toThrow("Unsupported FormDataPart implementation");
	});

	it("leaves the Blob arm a Blob, with its filename", () => {
		/* The path the web/Node targets upload through, unchanged by the bytes arm. */
		const form = transcribeForm({
			audio: new Blob(["x"], { type: "audio/mp4" }),
			filename: "take.m4a",
		});
		expect(form.get("audio")).toBeInstanceOf(Blob);
	});
});

describe("capabilitiesSchema.stt_sessions", () => {
	it("preserves optional stt_sessions fields when advertised and leaves them absent on older relays", () => {
		const older = capabilitiesSchema.parse({});
		expect(older.stt_sessions).toBeUndefined();

		const advertised = capabilitiesSchema.parse({
			stt: { available: true, path: "provider_stt_radient" },
			stt_sessions: {
				available: true,
				max_chunk_bytes: 10_485_760,
				chunk_rotation_s: 30,
			},
		});
		expect(advertised.stt_sessions).toEqual({
			available: true,
			max_chunk_bytes: 10_485_760,
			chunk_rotation_s: 30,
		});
	});
});

describe("transcription session endpoints (/api/transcribe/sessions*)", () => {
	const SESSION_ID = "tsess_0192abcd-ef34-5678-90ab-cdef12345678";
	const EXPECTED_ACCEPT = [
		400, 402, 403, 404, 409, 410, 413, 422, 429, 500, 501, 502, 503,
	].sort();

	it("validates tsess_ session ids and rejects malformed or path-traversal ids before any request", async () => {
		expect(isValidTranscriptionSessionId(SESSION_ID)).toBe(true);
		expect(isValidTranscriptionSessionId("tsess_a0F-9")).toBe(true);

		const badIds = [
			"",
			"sess_1234",
			"tsess_",
			"tsess_../other",
			"tsess_1234/chunks",
			"tsess_xyz",
			"tsess_1234?foo=bar",
			"../tsess_1234",
		];
		for (const bad of badIds) {
			expect(isValidTranscriptionSessionId(bad), bad).toBe(false);
		}

		const http = new CapturingHttp({ status: 200, text: "{}" });
		const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);

		for (const bad of badIds) {
			await expect(
				endpoints.appendTranscriptionSessionChunk(bad, {
					audio: new Blob(["x"]),
					chunkIndex: 0,
					idempotencyKey: "take-0",
				}),
			).rejects.toThrow(INVALID_SESSION_ID_ERROR);
			await expect(endpoints.completeTranscriptionSession(bad)).rejects.toThrow(
				INVALID_SESSION_ID_ERROR,
			);
			await expect(endpoints.getTranscriptionSession(bad)).rejects.toThrow(
				INVALID_SESSION_ID_ERROR,
			);
			await expect(endpoints.cancelTranscriptionSession(bad)).rejects.toThrow(
				INVALID_SESSION_ID_ERROR,
			);
			expect(http.request).toBeNull();
		}
	});

	it("builds chunk multipart form with audio, chunk_index, idempotency_key, client='mobile', and optional session_id", () => {
		const form = transcribeSessionChunkForm({
			audio: new Blob(["chunk-bytes"], { type: "audio/mp4" }),
			filename: "seg-0.m4a",
			chunkIndex: 3,
			idempotencyKey: "take-1-3",
			session_id: "lop-sess-42",
			language: "en",
		});
		expect(form.get("audio")).toBeInstanceOf(Blob);
		expect(form.get("chunk_index")).toBe("3");
		expect(form.get("idempotency_key")).toBe("take-1-3");
		expect(form.get("client")).toBe("mobile");
		expect(form.get("session_id")).toBe("lop-sess-42");
		expect(form.get("language")).toBe("en");

		const minimal = transcribeSessionChunkForm({
			audio: new Blob(["x"]),
			chunkIndex: 0,
			idempotencyKey: "take-0-0",
		});
		expect(minimal.get("chunk_index")).toBe("0");
		expect(minimal.get("idempotency_key")).toBe("take-0-0");
		expect(minimal.get("client")).toBe("mobile");
		expect(minimal.get("session_id") ?? null).toBeNull();

		expect(() =>
			transcribeSessionChunkForm({
				audio: new Blob(["x"]),
				chunkIndex: -1,
				idempotencyKey: "take-bad",
			}),
		).toThrow(INVALID_CHUNK_INDEX_ERROR);
	});

	it("createTranscriptionSession posts JSON to /api/transcribe/sessions with exact accepted statuses", async () => {
		const http = new CapturingHttp({
			status: 201,
			text: JSON.stringify({ session_id: SESSION_ID }),
		});
		const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);
		const body = {
			provider: "radient",
			model: "scribe_v1",
			language: "en",
			vad_mode: "silero",
			idempotency_key: "take-create-1",
			session_id: "conv-9",
		};
		const res = await endpoints.createTranscriptionSession(body);
		expect(res.status).toBe(201);
		const req = http.request!;
		expect(req.method).toBe("POST");
		expect(req.path).toBe("/api/transcribe/sessions");
		expect(req.body).toEqual(body);
		expect([...(req.accept ?? [])].sort()).toEqual(EXPECTED_ACCEPT);
		expect(req.accept ?? []).not.toContain(401);
	});

	it("appendTranscriptionSessionChunk posts multipart to /api/transcribe/sessions/{id}/chunks", async () => {
		const http = new CapturingHttp({
			status: 200,
			text: JSON.stringify({ text: "hello", chunk_index: 0 }),
		});
		const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);
		const res = await endpoints.appendTranscriptionSessionChunk(SESSION_ID, {
			audio: new Blob(["m4a"], { type: "audio/mp4" }),
			filename: "chunk-0.m4a",
			chunkIndex: 0,
			idempotencyKey: "take-1-0",
		});
		expect(res.status).toBe(200);
		const req = http.request!;
		expect(req.method).toBe("POST");
		expect(req.path).toBe(`/api/transcribe/sessions/${SESSION_ID}/chunks`);
		expect(req.multipart).toBeInstanceOf(FormData);
		expect(req.multipart?.get("chunk_index")).toBe("0");
		expect(req.multipart?.get("idempotency_key")).toBe("take-1-0");
		expect(req.multipart?.get("client")).toBe("mobile");
		expect([...(req.accept ?? [])].sort()).toEqual(EXPECTED_ACCEPT);
	});

	it("completeTranscriptionSession, getTranscriptionSession, and cancelTranscriptionSession hit the exact routes", async () => {
		const http = new CapturingHttp({ status: 200, text: '{"status":"ok"}' });
		const endpoints = new RelayEndpoints(http as unknown as RelayHttpClient);

		await endpoints.completeTranscriptionSession(SESSION_ID);
		expect(http.request!.method).toBe("POST");
		expect(http.request!.path).toBe(
			`/api/transcribe/sessions/${SESSION_ID}/complete`,
		);
		expect([...(http.request!.accept ?? [])].sort()).toEqual(EXPECTED_ACCEPT);

		await endpoints.getTranscriptionSession(SESSION_ID);
		expect(http.request!.method).toBe("GET");
		expect(http.request!.path).toBe(`/api/transcribe/sessions/${SESSION_ID}`);
		expect(http.request!.etag).toBe(false);
		expect(http.request!.coalesce).toBe(false);
		expect([...(http.request!.accept ?? [])].sort()).toEqual(EXPECTED_ACCEPT);

		await endpoints.cancelTranscriptionSession(SESSION_ID);
		expect(http.request!.method).toBe("DELETE");
		expect(http.request!.path).toBe(`/api/transcribe/sessions/${SESSION_ID}`);
		expect([...(http.request!.accept ?? [])].sort()).toEqual(EXPECTED_ACCEPT);
	});

	it("returns 410, 500, 501, 409, and 413 refusals as data without throwing", async () => {
		for (const [status, payload] of [
			[
				410,
				JSON.stringify({
					code: "session_expired",
					error: "Transcription session expired",
				}),
			],
			[500, JSON.stringify({ error: "Internal transcription error" })],
			[
				501,
				JSON.stringify({
					code: "transcription_sessions_disabled",
					error: "Sessions disabled",
				}),
			],
			[409, JSON.stringify({ code: "chunk_out_of_order", error: "Conflict" })],
			[413, JSON.stringify({ error: "Chunk exceeds limit" })],
		] as const) {
			const fetchImpl = (async () =>
				new Response(payload, {
					status,
					headers: { "content-type": "application/json" },
				})) as unknown as typeof globalThis.fetch;
			const endpoints = new RelayEndpoints(
				new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
			);
			const res =
				status === 501
					? await endpoints.createTranscriptionSession()
					: await endpoints.appendTranscriptionSessionChunk(SESSION_ID, {
							audio: new Blob(["x"]),
							chunkIndex: 0,
							idempotencyKey: "k-0",
						});
			expect(res).toEqual({ status, text: payload });
		}
	});

	it("re-throws 401 as RelayError clear-all on all 5 session endpoints", async () => {
		const fetchImpl = (async () =>
			new Response(JSON.stringify({ error: "auth required" }), {
				status: 401,
				headers: { "content-type": "application/json" },
			})) as unknown as typeof globalThis.fetch;
		const endpoints = new RelayEndpoints(
			new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
		);

		const calls = [
			() => endpoints.createTranscriptionSession(),
			() =>
				endpoints.appendTranscriptionSessionChunk(SESSION_ID, {
					audio: new Blob(["x"]),
					chunkIndex: 0,
					idempotencyKey: "k-0",
				}),
			() => endpoints.completeTranscriptionSession(SESSION_ID),
			() => endpoints.getTranscriptionSession(SESSION_ID),
			() => endpoints.cancelTranscriptionSession(SESSION_ID),
		];
		for (const call of calls) {
			let thrown: unknown = null;
			try {
				await call();
			} catch (cause) {
				thrown = cause;
			}
			expect(thrown).toBeInstanceOf(RelayError);
			expect((thrown as RelayError).kind).toBe("relay-unauthorized");
			expect((thrown as RelayError).envelope).toBe("clear-all");
		}
	});
});
