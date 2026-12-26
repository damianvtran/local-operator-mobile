// biome-ignore-all lint/performance/useTopLevelRegex: a regex literal inside an
// assertion is not a hot path — there is no per-frame work here to hoist out of.
// biome-ignore-all lint/style/noNonNullAssertion: an assertion after an explicit
// length/definedness check is the guard; a longhand local for it would obscure it.
/**
 * The endpoint functions: what path, what query, what body, and which schema the
 * answer is checked against.
 *
 * The assertions are about the *wire shape* the relay actually validates, because
 * that is where a client's mistakes are silent: a `pin` sent as a toggle flips
 * back on a retry, a `seen` without the completion token acknowledges nothing, an
 * unclamped `limit` is quietly corrected by the relay so a bug looks like it
 * works, and a `prompt` without a `command_id` is a `422` no test would have
 * caught. The bodies the fixtures captured are parsed through the same code path,
 * so the schemas and the routes cannot disagree.
 */

import { describe, expect, it } from "vitest";
import { parsePayload } from "../../contracts";
import { loadFixture } from "../../testing/fixtures";
import {
	HISTORY_LIMIT,
	isRelayMissing,
	RelayEndpoints,
	RelayError,
	RelayHttpClient,
	type RelayRequest,
	type RequestAuth,
} from "../index";

const BASE = "https://tunnel.example.invalid";
const auth: RequestAuth = {
	cookie: "jwt=access",
	origin: BASE,
	credentials: "omit",
};

/** A stub that records the request and answers with a canned result, so the
 *  endpoint's shape is asserted without a network. The responder is told which
 *  schema is being asked for, because most tests care about exactly one route and
 *  a single canned body would make every other route's answer a parse failure. */
class RecordingHttp {
	readonly requests: RelayRequest[] = [];
	constructor(
		private readonly responder: (
			request: RelayRequest,
			schema: string,
		) => { json?: unknown; text?: string; bytes?: Uint8Array } = () => ({
			json: {},
		}),
	) {}

	async json(schema: string, request: RelayRequest) {
		this.requests.push(request);
		const answer = this.responder(request, schema);
		if (answer.json === undefined)
			throw new Error("no json canned for this test");
		return parsePayload(
			schema as Parameters<typeof parsePayload>[0],
			answer.json,
		);
	}

	async raw(request: RelayRequest) {
		this.requests.push(request);
		const answer = this.responder(request, "");
		return { status: 200, headers: {}, text: answer.text ?? "" };
	}

	async bytes(request: RelayRequest) {
		this.requests.push(request);
		const answer = this.responder(request, "");
		return {
			status: 200,
			mimeType: "image/png",
			bytes: answer.bytes ?? new Uint8Array(),
		};
	}

	async text(request: RelayRequest) {
		this.requests.push(request);
		return this.responder(request, "").text ?? "";
	}

	/** The stream open: recorded, then left PENDING (never EOF).
	 *
	 * `sessionsStream` builds an `SseConnection` around this call, so a path
	 * assertion needs the request recorded and the reader not to fire the
	 * reconnect policy; `stop()` in the test ends the connection. A test that
	 * wants frames feeds them through a real reader in `sse.test.ts`, not here. */
	readonly streamRequests: RelayRequest[] = [];
	async stream(request: RelayRequest): Promise<{
		reader: ReadableStreamDefaultReader<Uint8Array>;
		release: () => Promise<void>;
	}> {
		this.streamRequests.push(request);
		const reader = {
			read: () => new Promise<never>(() => {}),
			cancel: () => Promise.resolve(),
			releaseLock: () => {},
		} as unknown as ReadableStreamDefaultReader<Uint8Array>;
		return { reader, release: async () => {} };
	}
}

function endpoints(
	responder?: (
		request: RelayRequest,
		schema: string,
	) => { json?: unknown; text?: string; bytes?: Uint8Array },
) {
	const http = new RecordingHttp(responder);
	return {
		http,
		client: new RelayEndpoints(http as unknown as RelayHttpClient),
	};
}

function fixtureBody(rel: string): { status: number; body: unknown } {
	const raw = loadFixture<{ status?: number; body: unknown }>(rel);
	return { status: raw.status ?? 200, body: raw.body };
}

describe("reads use the contract's paths and query", () => {
	it("overrides only send-critical directory and asset reads", async () => {
		const { http, client } = endpoints(() => ({
			json: fixtureBody("http/directories.json").body,
			bytes: new Uint8Array([1]),
		}));
		await client.directories(60_000);
		await client.libraryContent("image", 60_000);
		await client.directories();
		await client.libraryContent("preview");
		expect(http.requests.map((r) => r.timeoutMs)).toEqual([
			60_000,
			60_000,
			undefined,
			undefined,
		]);
	});
	it("clamps a limit the caller gave, and omits one they did not", async () => {
		/* Two rules, because they answer different questions: a supplied value is
		 * corrected into the contract's range, and an absent one stays absent — the
		 * default is the relay's policy, and every captured client request leaves the
		 * parameter off when it has none (see `wireLimit`). */
		const page = fixtureBody("http/history-ok.json").body;
		const { http, client } = endpoints(() => ({ json: page }));
		await client.history("6714def86197", { before: "a1b2", limit: 9_999 });
		await client.history("6714def86197", { limit: 0 });
		await client.history("6714def86197", {});
		expect(http.requests[0]?.path).toBe(
			`/api/sessions/6714def86197/history?before=a1b2&limit=${HISTORY_LIMIT.max}`,
		);
		expect(http.requests[1]?.path).toBe(
			`/api/sessions/6714def86197/history?limit=${HISTORY_LIMIT.min}`,
		);
		expect(http.requests[2]?.path).toBe("/api/sessions/6714def86197/history");
	});

	it("sends inline_ui_image_grid with inline_ui on history and session SSE, and never without it", async () => {
		const { http, client } = endpoints(() => ({
			json: { entries: [], has_more: false },
		}));
		await client.history("6714def86197", { inlineUi: true });
		await client.history("6714def86197", { before: "row-1", inlineUi: true });
		await client.history("6714def86197", { inlineUi: false });
		expect(http.requests[0]?.path).toBe(
			"/api/sessions/6714def86197/history?inline_ui=1&inline_ui_image_grid=1",
		);
		expect(http.requests[1]?.path).toBe(
			"/api/sessions/6714def86197/history?before=row-1&inline_ui=1&inline_ui_image_grid=1",
		);
		expect(http.requests[2]?.path).toBe("/api/sessions/6714def86197/history");

		const rich = client.sessionStream("6714def86197", {
			inlineUi: true,
			steerJournalOrder: true,
			onFrame: () => {},
		});
		rich.connection.start();
		await new Promise((resolve) => setTimeout(resolve, 10));
		rich.stop();
		const plain = client.sessionStream("6714def86197", {
			inlineUi: false,
			onFrame: () => {},
		});
		plain.connection.start();
		await new Promise((resolve) => setTimeout(resolve, 10));
		plain.stop();
		expect(http.streamRequests[0]?.path).toBe(
			"/api/sessions/6714def86197/events?steer_journal_order=1&inline_ui=1&inline_ui_image_grid=1",
		);
		expect(http.streamRequests[1]?.path).toBe(
			"/api/sessions/6714def86197/events",
		);
	});

	it("requests inline-image with one URL-encoded path query param and session id encoded", async () => {
		const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
		const { http, client } = endpoints(() => ({ bytes: payload }));
		const src = "/tmp/my shots/100%+before.png";
		const result = await client.inlineImage("s/1", src);
		expect(http.requests[0]?.method).toBe("GET");
		const url = new URL(http.requests[0]?.path ?? "", BASE);
		expect(url.pathname).toBe("/api/sessions/s%2F1/inline-image");
		expect([...url.searchParams.keys()]).toEqual(["path"]);
		expect(url.searchParams.get("path")).toBe(src);
		expect(result).toEqual({ bytes: payload, mimeType: "image/png" });
	});

	it("escapes a search query rather than concatenating it", async () => {
		const body = fixtureBody("http/search-hit.json").body;
		const { http, client } = endpoints(() => ({ json: body }));
		await client.searchSessions({ query: "hello world & more" });
		expect(http.requests[0]?.path).toContain("q=hello+world+%26+more");
		/* No limit was given, so none is sent: `search-empty.json` records exactly
		 * `?q=hello`, and the relay owns the default. */
		expect(http.requests[0]?.path).not.toContain("limit=");
		/* A limit that IS given goes on the wire, as `search-hit.json` records. */
		await client.searchSessions({ query: "hi", limit: 5 });
		expect(http.requests[1]?.path).toBe("/api/sessions/search?q=hi&limit=5");
	});

	it("asks for the peers' rows on BOTH list transports, or not at all", async () => {
		/* The relay reads `include_peers` once per request (and once per stream
		 * connection), so a client that asked on one transport and not the other
		 * would watch the remote rows vanish on the next repaint — the flap the
		 * relay's own contract warns about. The endpoints layer's half of the rule
		 * is that the SAME flag exists on both, and that leaving it off is exactly
		 * what every older build asked for. */
		const frame = loadFixture<{ data: unknown }>(
			"synthetic/sessions-frame-with-peers.json",
		);
		const { http, client } = endpoints(() => ({ json: frame.data }));
		const answer = await client.sessions({ includePeers: true });
		expect(http.requests[0]?.path).toBe("/api/sessions?include_peers=true");
		expect(answer.sessions.some((row) => row.locality === "remote")).toBe(true);
		await client.sessions();
		expect(http.requests[1]?.path).toBe("/api/sessions");
		const stream = client.sessionsStream({
			includePeers: true,
			onFrame: () => {},
		});
		/* STARTED EXPLICITLY: an `SseConnection` is inert until `start()` — the
		 * provider does this in the app (`connection-provider.tsx`), and a test
		 * that skipped it measured nothing (which is how the provider's own
		 * missing start stayed invisible). */
		stream.connection.start();
		// One macrotask for the connection's own `open` to run; the reader above
		// never ends, so nothing but `stop()` moves the connection afterwards.
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(http.streamRequests[0]?.path).toBe(
			"/api/sessions/events?include_peers=true",
		);
		stream.stop();
		const plain = client.sessionsStream({ onFrame: () => {} });
		plain.connection.start();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(http.streamRequests[1]?.path).toBe("/api/sessions/events");
		plain.stop();
	});

	it("declares steer journal order on the session stream only when asked", async () => {
		/* local-operator #4395: only the exact value `1` opts in, and an older
		 * relay must see no new parameter — so leaving the flag off has to be
		 * the URL every older build opened. */
		const { http, client } = endpoints(() => ({ json: {} }));
		const declared = client.sessionStream("s/1", {
			steerJournalOrder: true,
			onFrame: () => {},
		});
		declared.connection.start();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(http.streamRequests[0]?.path).toBe(
			"/api/sessions/s%2F1/events?steer_journal_order=1",
		);
		declared.stop();
		for (const steerJournalOrder of [false, undefined]) {
			const plain = client.sessionStream("s/1", {
				steerJournalOrder,
				onFrame: () => {},
			});
			plain.connection.start();
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(http.streamRequests.at(-1)?.path).toBe(
				"/api/sessions/s%2F1/events",
			);
			plain.stop();
		}
	});

	it("sends the transfer body exactly as the route validates it, deadline override included", async () => {
		/* The body carries the route's four keys and nothing else — the route
		 * refuses extras — and the per-request deadline rides OUTSIDE it, because
		 * a transport budget is not a wire field. The first attempt keeps the
		 * transport's default; only the user-asked claim extends it. */
		const receipt = loadFixture<{ body: unknown }>(
			"synthetic/transfer-receipt.json",
		);
		const { http, client } = endpoints(() => ({ json: receipt.body }));
		const id = "01234567-89ab-cdef-0123-456789abcdef";
		await client.transfer("9f2c1a7b0d3e", {
			to: "local",
			keep: false,
			wait_s: 0,
			request_id: id,
		});
		expect(http.requests[0]?.method).toBe("POST");
		expect(http.requests[0]?.path).toBe("/api/sessions/9f2c1a7b0d3e/transfer");
		expect(http.requests[0]?.body).toEqual({
			to: "local",
			keep: false,
			wait_s: 0,
			request_id: id,
		});
		expect(http.requests[0]?.timeoutMs).toBeUndefined();
		await client.transfer(
			"9f2c1a7b0d3e",
			{ to: "local", keep: false, wait_s: 300, request_id: id },
			{ timeoutMs: 330_000 },
		);
		expect(http.requests[1]?.timeoutMs).toBe(330_000);
	});
});

describe("mutations send exactly the bodies the relay validates", () => {
	it("rejects a prompt with no command_id before it leaves the device", async () => {
		const { http, client } = endpoints(() => ({
			json: { ok: true, detail: "prompt admitted" },
		}));
		/* Identity is mandatory over HTTP: a prompt without one is a 422 and, worse,
		 * a command that can never be de-duplicated. */
		await expect(
			client.command("6714def86197", { op: "prompt", text: "hi" } as never),
		).rejects.toThrow();
		expect(http.requests).toHaveLength(0);
	});

	it("refuses an input_mode the relay would refuse, so the refusal happens where it is cheap", async () => {
		const { http, client } = endpoints(() => ({
			json: { ok: true, detail: "" },
		}));
		await expect(
			client.command("9ed9e2f534cd", {
				op: "steer",
				command_id: "cf13127c-6523-4138-a225-0eccdba095da",
				text: "x",
				input_mode: "spoken",
			} as never),
		).rejects.toThrow();
		expect(http.requests).toHaveLength(0);
	});
});

describe("assistant checklist state", () => {
	it("keeps desired item state out of the command stream", async () => {
		const change = {
			message_id: "row",
			index: 0,
			source: "1a9c9c70",
			checked: true,
			expected_revision: 0,
		};
		const { http, client } = endpoints(() => ({
			json: { revision: 0, items: {} },
		}));
		const path = "/api/sessions/6714def86197/checklist";
		await client.sessionChecklist("6714def86197");
		await client.sessionChecklist("6714def86197", change);
		expect(http.requests).toMatchObject([
			{ method: "GET", path },
			{ method: "PUT", path, body: change },
		]);
	});
});

describe("the conversation-tag routes", () => {
	it("reads the catalogue with GET and assigns with PUT on the session path", async () => {
		const catalogue = fixtureBody("http/tags-populated.json").body;
		const assigned = fixtureBody("http/session-tags-assigned.json").body;
		const { http, client } = endpoints((_request, schema) => ({
			json: schema === "tags" ? catalogue : assigned,
		}));

		await client.tags();
		await client.setSessionTags("6714def86197", ["cb65004501"], "cb65004501");

		expect(http.requests[0]).toMatchObject({
			method: "GET",
			path: "/api/tags",
		});
		expect(http.requests[1]).toMatchObject({
			method: "PUT",
			path: "/api/sessions/6714def86197/tags",
			body: { tags: ["cb65004501"], primary: "cb65004501" },
		});
	});

	it("always sends `primary`, including null, and no other key", async () => {
		const assigned = fixtureBody("http/session-tags-cleared.json").body;
		const { http, client } = endpoints(() => ({ json: assigned }));

		await client.setSessionTags("6714def86197", [], null);

		const sent = http.requests[0]?.body as Record<string, unknown>;
		expect(Object.keys(sent).sort()).toEqual(["primary", "tags"]);
		expect(sent).toEqual({ tags: [], primary: null });
	});

	it("has no catalogue write — the phone cannot create or rename tags", () => {
		const methods = Object.getOwnPropertyNames(RelayEndpoints.prototype);
		for (const absent of ["createTag", "renameTag", "deleteTag"]) {
			expect(methods).not.toContain(absent);
		}
	});
});

describe("an error from a real http client still arrives as one typed error", () => {
	it("turns a 404 for an unknown session into a RelayError the caller can act on", async () => {
		const unknown = fixtureBody("http/history-unknown.json");
		const fetchImpl = (async () =>
			new Response(JSON.stringify(unknown.body), {
				status: unknown.status,
				headers: { "content-type": "application/json" },
			})) as unknown as typeof globalThis.fetch;
		const http = new RelayHttpClient({
			baseUrl: BASE,
			auth: () => auth,
			fetchImpl,
		});
		const client = new RelayEndpoints(http);
		const error = (await client
			.history("ffffffffffff")
			.catch((caught: unknown) => caught)) as RelayError;
		expect(error).toBeInstanceOf(RelayError);
		expect(error.kind).toBe("rejected");
		expect(error.serverError).toBe("unknown session");
		/* A missing session is not a broken tunnel. */
		expect(error.surface).toBe("none");
	});

	it("fetches image bytes with the stored mime type", async () => {
		const bytes = new Uint8Array([0x89, 0x50]);
		const fetchImpl = (async () =>
			new Response(bytes, {
				status: 200,
				headers: { "content-type": "image/png" },
			})) as unknown as typeof globalThis.fetch;
		const client = new RelayEndpoints(
			new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
		);
		const image = await client.image("9ed9e2f534cd", "abc-123", 0);
		expect(image.mimeType).toBe("image/png");
		expect(Array.from(image.bytes)).toEqual([0x89, 0x50]);
	});

	/* The agent-profile-picture route: the path is the contract's own and the
	 *  digest rides `v`, so the URL is content-addressed; a relay without the
	 *  route (or a removed picture) answers its own 404, which callers read as
	 *  "draw the glyph" through `isRelayMissing`. */
	it("fetches an agent picture by id with the row's digest as `v`", async () => {
		const seen: string[] = [];
		const fetchImpl = (async (url: string) => {
			seen.push(url);
			return new Response(new Uint8Array([0x89, 0x50]), {
				status: 200,
				headers: { "content-type": "image/png", etag: `"${"a".repeat(64)}"` },
			});
		}) as unknown as typeof globalThis.fetch;
		const client = new RelayEndpoints(
			new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
		);
		const picture = await client.agentAvatar("research/er", "a".repeat(64));
		expect(seen).toEqual([
			`${BASE}/v1/agents/research%2Fer/avatar?v=${"a".repeat(64)}`,
		]);
		expect(picture.mimeType).toBe("image/png");
		expect(Array.from(picture.bytes)).toEqual([0x89, 0x50]);
	});

	it("adds `size` only when the caller asks for a variant", async () => {
		const seen: string[] = [];
		const fetchImpl = (async (url: string) => {
			seen.push(url);
			return new Response(new Uint8Array([0x89, 0x50]), {
				status: 200,
				headers: { "content-type": "image/png" },
			});
		}) as unknown as typeof globalThis.fetch;
		const client = new RelayEndpoints(
			new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
		);
		await client.agentAvatar("researcher", "a".repeat(64), 128);
		await client.agentAvatar("researcher", "a".repeat(64), undefined);
		expect(seen).toEqual([
			`${BASE}/v1/agents/researcher/avatar?v=${"a".repeat(64)}&size=128`,
			`${BASE}/v1/agents/researcher/avatar?v=${"a".repeat(64)}`,
		]);
	});

	it("an unset picture is the relay's own 404", async () => {
		const fetchImpl = (async () =>
			new Response(JSON.stringify({ error: "not_found" }), {
				status: 404,
				headers: { "content-type": "application/json" },
			})) as unknown as typeof globalThis.fetch;
		const client = new RelayEndpoints(
			new RelayHttpClient({ baseUrl: BASE, auth: () => auth, fetchImpl }),
		);
		const error = await client
			.agentAvatar("researcher", "a".repeat(64))
			.catch((caught: unknown) => caught);
		expect(isRelayMissing(error)).toBe(true);
	});
});
