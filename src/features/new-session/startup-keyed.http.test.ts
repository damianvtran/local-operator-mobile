import { readFileSync } from "node:fs";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { describe, expect, it } from "vitest";
import { durableStartLicence } from "@/features/home/start-targets";
import { RelayEndpoints } from "@/relay/endpoints";
import { RelayHttpClient } from "@/relay/http";
import {
	memoryEnvelopeStore,
	RetryEnvelopeStore,
} from "@/relay/retry-envelope";
import { sendPersistedCommand } from "@/relay/send-command";
import { fixtureBody } from "@/testing/fixture-relay";
import { StartupCoordinator, type StartupRecord } from "./startup-coordinator";
import { waitForLiveSession } from "./startup-reopen";

/**
 * THE REPORTED FAILURE, OVER REAL HTTP (operator, 2026-11-28: "Start not
 * confirmed" although the computer had started the conversation).
 *
 * The production coordinator, `RelayEndpoints` over `RelayHttpClient` and real
 * `fetch`, against a loopback relay that implements the start-receipt contract
 * (`docs/design/mobile-start-receipts.md`): a keyed start is recorded BEFORE its
 * side effect, replays the same `session_id`, and a body that differs under one
 * key is `409 create_conflict`. It is a FIXTURE of that contract, not the real
 * relay — its job is to make the client's behaviour observable on the wire:
 * request bodies, how many conversations exist, and what a lost response does.
 *
 * `dropFirstResponse` kills the socket AFTER the conversation was created, which
 * is what a 20 s client deadline did to a 19 s start: the computer succeeded, the
 * phone never heard. The legacy relay (no capability, no receipts) shows the
 * contrast — one conversation exists, and the phone stays terminally unsure.
 */
const fixture = (name: string) =>
	JSON.parse(
		readFileSync(
			new URL(`../../../fixtures/relay/http/${name}.json`, import.meta.url),
			"utf8",
		),
	).body as Record<string, unknown>;

const UUID_SHAPE = /^[0-9a-f-]{36}$/;
type Mode = {
	receipts: boolean;
	dropFirstResponse: boolean;
	firstCapabilityRead?: "500" | "hang";
	resume?: "starting" | "refused";
};

const readBody = (request: IncomingMessage) =>
	new Promise<string>((resolve) => {
		let text = "";
		request.on("data", (chunk) => {
			text += String(chunk);
		});
		request.on("end", () => resolve(text));
	});

const json = (response: ServerResponse, status: number, body: unknown) => {
	response.writeHead(status, { "Content-Type": "application/json" });
	response.end(JSON.stringify(body));
};

const world = async (mode: Mode) => {
	/** Every POST /api/sessions/start body, verbatim, in arrival order. */
	const starts: Array<Record<string, unknown>> = [];
	const sessions: string[] = [];
	const receipts = new Map<string, { sid: string; body: string }>();
	let dropped = false;
	const requests: string[] = [];
	const resumeIds: string[] = [];
	let frames: ServerResponse | undefined;
	let opened!: () => void;
	const observing = new Promise<void>((resolve) => {
		opened = resolve;
	});
	const projection = fixtureBody("sse/sse-projection-live-idle.json") as Record<
		string,
		unknown
	>;
	const publishFrame = (
		sessionId: string,
		pid: number,
		ended = false,
		heartbeat: boolean | null = false,
	) =>
		frames?.write(
			`event: projection\ndata: ${JSON.stringify({ ...projection, session_id: sessionId, pid, ended, heartbeat_stale: heartbeat })}\n\n`,
		);
	const server = createServer(async (request, response) => {
		const path = request.url ?? "";
		const raw = await readBody(request);
		if (path === "/api/sessions" && request.method === "GET") {
			requests.push("list");
			if (requests.length === 1) {
				if (mode.firstCapabilityRead === "500") {
					json(response, 500, { error: "not available" });
					return;
				}
				if (mode.firstCapabilityRead === "hang") return;
			}
			const frame = fixture("sessions-empty");
			const capabilities = {
				...(frame.capabilities as object),
				...(mode.receipts
					? {
							session_start: {
								version: 1,
								durable_idempotency: true,
								receipt_capacity: 4096,
								effort: true,
							},
						}
					: {}),
			};
			json(response, 200, { ...frame, capabilities });
			return;
		}
		if (path === "/api/sessions/start") {
			const body = JSON.parse(raw) as Record<string, unknown>;
			requests.push("start");
			starts.push(body);
			const key = body.create_request_id;
			let sid: string;
			if (mode.receipts && typeof key === "string") {
				const { create_request_id: _key, ...intent } = body;
				const frozen = JSON.stringify(intent);
				const held = receipts.get(key);
				if (held && held.body !== frozen) {
					json(response, 409, {
						error: "create_conflict",
						code: "create_conflict",
					});
					return;
				}
				if (held) sid = held.sid;
				else {
					sid = `sid-${sessions.length + 1}`;
					sessions.push(sid);
					receipts.set(key, { sid, body: frozen });
				}
			} else {
				sid = `sid-${sessions.length + 1}`;
				sessions.push(sid);
			}
			if (mode.resume !== undefined) {
				json(response, 409, {
					error: "create_indeterminate",
					code: "create_indeterminate",
					session_id: sid,
				});
				return;
			}
			if (mode.dropFirstResponse && !dropped) {
				dropped = true;
				// The conversation exists; the answer never arrives.
				request.socket.destroy();
				return;
			}
			json(response, 200, { ok: true, pid: 1, session_id: sid });
			return;
		}
		if (path === "/api/sessions/resume") {
			const { session_id: sid } = JSON.parse(raw) as { session_id: string };
			resumeIds.push(sid);
			requests.push("resume");
			if (mode.resume === "refused") json(response, 404, { error: "missing" });
			else
				json(response, 200, {
					ok: true,
					pid: 1,
					session_id: sid,
					starting: true,
				});
			return;
		}
		if (path === "/api/sessions/sid-1/events") {
			requests.push("observe");
			response.writeHead(200, { "Content-Type": "text/event-stream" });
			frames = response;
			publishFrame("sid-1", 0, true); // death of the prior runtime, not this boot
			publishFrame("sid-1", 1, false, null); // disk seed with a PID but no live heartbeat
			publishFrame("other-sid", 1);
			opened();
			return;
		}
		if (path.endsWith("/command")) {
			requests.push(`command:${path}`);
			json(response, 200, fixture("command-prompt-ok"));
			return;
		}
		json(response, 404, { error: "not found" });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("no port");
	const client = new RelayEndpoints(
		new RelayHttpClient({
			fetchImpl: (...args) => globalThis.fetch(...args),
			baseUrl: `http://127.0.0.1:${address.port}`,
			// A loopback relay needs no credential; nothing secret exists here.
			auth: () => ({ cookie: null, origin: null, credentials: "omit" }),
		}),
	);
	let disk: StartupRecord | null = null;
	let counter = 0;
	const delays: number[] = [];
	const envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
	const coordinator = new StartupCoordinator("synthetic-scope", {
		store: {
			load: async () => disk,
			save: async (record) => {
				disk = structuredClone(record);
			},
		},
		start: (selection) => client.startSession(selection),
		keyedStart: (recheck) => durableStartLicence(client, undefined, recheck),
		resumeSession: (sid) => client.resumeSession(sid),
		waitForLiveSession: (sid, signal) =>
			waitForLiveSession(client, sid, signal),
		sleep: async (ms) => {
			delays.push(ms);
		},
		send: async (sessionId, envelope) => {
			await sendPersistedCommand({
				client,
				sessionId,
				envelopes,
				...envelope,
				envelope,
			});
		},
		isCurrent: () => true,
		uuid: () =>
			// A real UUID shape; the relay (and this fixture) keys on it verbatim.
			`00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
	});
	return {
		coordinator,
		starts,
		sessions,
		requests,
		resumeIds,
		observing,
		publishFrame,
		delays,
		disk: () => disk,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
};

describe("a start whose response is lost, over real HTTP", () => {
	it("keyed relay: retries the same key, replays the same conversation, creates exactly one", async () => {
		const w = await world({ receipts: true, dropFirstResponse: true });
		try {
			await w.coordinator.ready;
			await w.coordinator.configure({ cwd: "/synthetic", model_id: "m" });
			w.coordinator.edit("synthetic first message", []);
			await w.coordinator.enqueue();
			await w.coordinator.settled();
			console.log(
				`KEYED START (relay fixture, response dropped once)\n${w.starts
					.map((body, i) => `  POST #${i + 1} body ${JSON.stringify(body)}`)
					.join(
						"\n",
					)}\n  conversations created on the relay: ${JSON.stringify(w.sessions)}\n  backoff waits (ms): ${JSON.stringify(w.delays)}\n  final: ${JSON.stringify({ phase: w.coordinator.snapshot().phase, sessionId: w.coordinator.snapshot().sessionId, queued: w.coordinator.snapshot().queue.length })}`,
			);
			expect(w.starts).toHaveLength(2);
			expect(w.starts[0]?.create_request_id).toMatch(UUID_SHAPE);
			expect(w.starts[1]).toEqual(w.starts[0]);
			expect(w.sessions).toEqual(["sid-1"]);
			expect(w.coordinator.snapshot()).toMatchObject({
				phase: "ready",
				sessionId: "sid-1",
				queue: [],
			});
			expect(w.delays).toHaveLength(1);
		} finally {
			await w.close();
		}
	});

	it.each(["500", "hang"] as const)(
		"an unknown licence (%s) sends only after a successful capability read",
		async (firstCapabilityRead) => {
			const w = await world({
				receipts: true,
				dropFirstResponse: false,
				firstCapabilityRead,
			});
			try {
				await w.coordinator.ready;
				await w.coordinator.configure({ cwd: "/synthetic" });
				w.coordinator.edit("saved during the probe", []);
				await w.coordinator.enqueue();
				await w.coordinator.settled();
				expect(w.requests).toEqual([
					"list",
					"list",
					"start",
					"command:/api/sessions/sid-1/command",
				]);
				expect(w.starts).toHaveLength(1);
				expect(w.starts[0]?.create_request_id).toMatch(UUID_SHAPE);
				expect(w.delays).toHaveLength(1);
				expect(w.coordinator.snapshot().phase).toBe("ready");
				console.log(
					`CAPABILITY ${firstCapabilityRead}: ${w.requests.join(" → ")}; keyed starts=${w.starts.length}`,
				);
			} finally {
				await w.close();
			}
		},
		10_000,
	);

	it.each(["live", "ended", "refused"] as const)(
		"indeterminate: explicit exact Resume, %s outcome, no second create",
		async (outcome) => {
			const w = await world({
				receipts: true,
				dropFirstResponse: false,
				resume: outcome === "refused" ? "refused" : "starting",
			});
			try {
				await w.coordinator.ready;
				await w.coordinator.configure({ cwd: "/synthetic" });
				w.coordinator.edit("saved for the named SID", []);
				await w.coordinator.enqueue();
				await w.coordinator.settled();
				const held = w.disk();
				expect(w.requests).toEqual(["list", "start"]);
				expect(held).toMatchObject({
					phase: "recover",
					sessionId: null,
					recoverySessionId: "sid-1",
				});
				const resuming = w.coordinator.resumeHeld();
				if (outcome !== "refused") {
					await w.observing;
					expect(w.requests).toEqual(["list", "start", "resume", "observe"]);
					expect(w.coordinator.snapshot().sessionId).toBeNull();
					w.publishFrame(
						"sid-1",
						outcome === "ended" ? 0 : 1,
						outcome === "ended",
					);
				}
				await resuming;
				await w.coordinator.settled();
				expect(w.resumeIds).toEqual(["sid-1"]);
				expect(w.starts).toHaveLength(1);
				expect(w.sessions).toEqual(["sid-1"]);
				const commands = w.requests.filter((r) => r.startsWith("command:"));
				if (outcome === "live") {
					expect(commands).toEqual(["command:/api/sessions/sid-1/command"]);
					expect(w.coordinator.snapshot()).toMatchObject({
						phase: "ready",
						sessionId: "sid-1",
						queue: [],
					});
				} else {
					expect(commands).toEqual([]);
					expect(w.disk()).toEqual(held);
				}
				console.log(
					`RESUME ${outcome}: ${w.requests.join(" → ")}; retained queue=${w.coordinator.snapshot().queue.length}`,
				);
			} finally {
				w.coordinator.pause();
				await w.close();
			}
		},
	);

	it("legacy relay: no key on the wire; the conversation exists but the phone stays terminally unsure", async () => {
		const w = await world({ receipts: false, dropFirstResponse: true });
		try {
			await w.coordinator.ready;
			await w.coordinator.configure({ cwd: "/synthetic" });
			w.coordinator.edit("synthetic first message", []);
			await w.coordinator.enqueue();
			await w.coordinator.settled();
			expect(w.requests).toEqual(["list", "start"]);
			expect(w.starts).toHaveLength(1);
			expect(w.starts[0]).not.toHaveProperty("create_request_id");
			expect(w.sessions).toEqual(["sid-1"]);
			expect(w.coordinator.snapshot().phase).toBe("unconfirmed");
			expect(w.disk()).not.toHaveProperty("createRequestId");
			// Retry must NOT make a second conversation for the same intent.
			await w.coordinator.retry();
			await w.coordinator.settled();
			expect(w.sessions).toEqual(["sid-1"]);
		} finally {
			await w.close();
		}
	});
});
