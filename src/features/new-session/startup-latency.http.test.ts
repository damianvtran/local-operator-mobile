import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import {
	canKeyStart,
	gatedStart,
	noteStartTargetSupport,
	startTargetSupport,
} from "@/features/home/start-targets";
import { OUTBOX_POLICY } from "@/features/session/outbox";
import { RelayEndpoints } from "@/relay/endpoints";
import { RelayHttpClient } from "@/relay/http";
import {
	memoryEnvelopeStore,
	RetryEnvelopeStore,
} from "@/relay/retry-envelope";
import { sendPersistedCommand } from "@/relay/send-command";
import { StartupCoordinator, type StartupRecord } from "./startup-coordinator";
import { startupEchoes } from "./startup-echoes";

/**
 * WHERE A FIRST SEND'S TIME GOES (TestFlight 906: "when I click to send it
 * takes a while"). The production coordinator, the production relay client
 * (`RelayEndpoints` over `RelayHttpClient` and real `fetch`) and the production
 * persisted command path (`sendPersistedCommand`), against a loopback relay that
 * answers an opted-in Start before runtime readiness and accepts the first
 * prompt or staged upload under the exact receipt SID. The relay answers at once, so every millisecond
 * printed is CLIENT time; a real computer's create latency adds on top of
 * `tap → session id`, which is exactly the interval the optimistic rows now
 * cover.
 *
 * Printed, not gated — EXCEPT the one ordering that is the fix: the message is
 * paintable (via the real preview projection) before admission and before the start POST has reached
 * the relay, so no network latency can sit between the tap and the bubble.
 * Device storage here is in-memory; on a phone each `persist` also seals the
 * record (`native-private-store.ts`), which this does not measure.
 */
const fixture = (name: string) =>
	JSON.parse(
		readFileSync(
			new URL(`../../../fixtures/relay/http/${name}.json`, import.meta.url),
			"utf8",
		),
	).body as unknown;

const run = async (imageBytes: number) => {
	const marks: Record<string, number> = {};
	const at = (name: string) => {
		marks[name] ??= performance.now();
	};
	const { session_id } = fixture("start-session") as { session_id: string };
	const starts: unknown[] = [];
	const commands: { path: string; body: unknown }[] = [];
	const chunks: Buffer[] = [];
	const server = createServer(async (request, response) => {
		const path = request.url ?? "";
		const parts: Buffer[] = [];
		for await (const part of request) parts.push(part);
		const data = Buffer.concat(parts);
		let answer: unknown = { ok: true };
		if (path === "/api/sessions/start") {
			at("start POST received");
			starts.push(JSON.parse(data.toString()));
			answer = { ok: true, starting: true, session_id };
		} else if (path.startsWith(`/api/sessions/${session_id}/image-chunk?`)) {
			chunks.push(data);
		} else {
			at("continuation POST received");
			commands.push({ path, body: JSON.parse(data.toString()) });
			answer = { ok: true, detail: "queued" };
		}
		response.writeHead(200, { "Content-Type": "application/json" });
		response.end(JSON.stringify(answer));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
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
		client.bindImageUploads((sid, started) => started && sid === session_id);
		noteStartTargetSupport(
			client,
			startTargetSupport({
				session_start: {
					version: 1,
					durable_idempotency: true,
					accept_starting: true,
				},
			} as import("@/contracts").Capabilities),
		);
		const envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
		let disk: StartupRecord | null = null;
		let counter = 0;
		const coordinator = new StartupCoordinator("synthetic-scope", {
			store: {
				load: async () => disk,
				save: async (record) => {
					disk = structuredClone(record);
				},
			},
			canKeyStart: () => canKeyStart(client),
			start: (selection, beforeDispatch) =>
				gatedStart(client, selection, {
					beforeDispatch,
					timeoutMs: OUTBOX_POLICY.attemptTimeoutMs,
				}),
			send: async (sessionId, envelope, beforeDispatch) => {
				await sendPersistedCommand({
					client,
					sessionId,
					envelopes,
					...envelope,
					envelope,
					beforeDispatch,
					timeoutMs: OUTBOX_POLICY.attemptTimeoutMs,
				});
			},
			isCurrent: () => true,
			uuid: () =>
				`00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
		});
		await coordinator.ready;
		await coordinator.configure({ cwd: "/synthetic" });
		const images =
			imageBytes > 0
				? [
						{
							mime_type: "image/png",
							data_b64: Buffer.alloc(imageBytes).toString("base64"),
						},
					]
				: [];
		coordinator.edit("synthetic first message", images);
		coordinator.subscribe(() => {
			const snap = coordinator.snapshot();
			if (startupEchoes(snap).length > 0)
				at("message paintable (optimistic row)");
			if (snap.sessionId !== null) at("session id published (old mount)");
			if (snap.delivered.length > 0) at("continuation acknowledged");
		});
		const tap = performance.now();
		const saving = coordinator.enqueue(() =>
			at("durable admission (keyboard yields)"),
		);
		coordinator.detach();
		await saving;
		const head = coordinator.snapshot().queue[0];
		await coordinator.settled();
		expect(starts).toEqual([
			{
				cwd: "/synthetic",
				create_request_id: expect.any(String),
				accept_starting: true,
			},
		]);
		expect(commands).toEqual([
			{
				path: `/api/sessions/${session_id}/${imageBytes ? "image-command" : "command"}`,
				body: expect.objectContaining({
					command_id: head?.command_id,
					text: "synthetic first message",
					op: "prompt",
					...(imageBytes ? { image_uploads: [expect.any(String)] } : {}),
				}),
			},
		]);
		expect(Buffer.concat(chunks).equals(Buffer.alloc(imageBytes))).toBe(true);
		expect(coordinator.snapshot().delivered).toEqual([head]);
		expect(await envelopes.peek(session_id)).toBeNull();
		const rows = Object.entries(marks)
			.map(([name, time]) => [name, Number((time - tap).toFixed(2))] as const)
			.sort((a, b) => a[1] - b[1]);
		return { marks, rows };
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
};

it.each(["unlicensed", "foreign", "missing flag"])(
	"rejects a %s early receipt",
	async (kind) => {
		const client = new RelayEndpoints(
			new RelayHttpClient({
				baseUrl: "http://127.0.0.1:1",
				auth: () => ({ cookie: null, origin: null, credentials: "omit" }),
				fetchImpl: async () =>
					Response.json({
						ok: true,
						session_id: kind === "foreign" ? "wrong" : "abcdef012345",
						starting: kind === "missing flag" ? undefined : true,
					}),
			}),
		);
		await expect(
			client.startSession(
				kind === "unlicensed"
					? {}
					: {
							create_request_id: "00000000-0000-4000-8000-000000000001",
							accept_starting: true,
						},
			),
		).rejects.toMatchObject({ kind: "malformed-frame" });
	},
);

it("measures tap → paint → start → session id → continuation (printed)", async () => {
	for (const [label, bytes] of [
		["text only", 0],
		["one 1.5 MB image", 1.5 * 1024 * 1024],
	] as const) {
		const samples: Array<Record<string, number>> = [];
		for (let i = 0; i < 20; i++) {
			const { marks, rows } = await run(bytes);
			const paint = marks["message paintable (optimistic row)"];
			const startPost = marks["start POST received"];
			expect(paint).toBeDefined();
			expect(startPost).toBeDefined();
			// THE FIX'S ORDERING: the row can paint before any network happens.
			expect(paint as number).toBeLessThanOrEqual(
				marks["durable admission (keyboard yields)"] as number,
			);
			expect(paint as number).toBeLessThanOrEqual(startPost as number);
			samples.push(Object.fromEntries(rows));
		}
		const names = Object.keys(samples[0] ?? {});
		const median = (values: number[]) =>
			[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
		console.log(
			`STARTUP LATENCY (${label}, n=${samples.length}, ms from tap; median [min..max] p95 >1s)\n${names
				.map((name) => {
					const values = samples.map((s) => s[name] as number);
					const p95 = values.sort((a, b) => a - b)[
						Math.ceil(values.length * 0.95) - 1
					];
					return `  ${name.padEnd(38)} ${median(values)} [${Math.min(...values)}..${Math.max(...values)}] ${p95} ${values.filter((ms) => ms > 1000).length}`;
				})
				.join("\n")}`,
		);
	}
}, 60_000);
