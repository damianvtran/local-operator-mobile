import { describe, expect, it, vi } from "vitest";
import type { SessionProjection } from "@/contracts";
import { cloudSessionListStore } from "@/features/cloud-session/cloud-session-list";
import type { RelayError } from "@/relay/errors";
import mirroredAsk from "../../fixtures/relay/synthetic/sse-projection-asks.json";
import legacyAsk from "../../fixtures/relay/synthetic/sse-projection-pending-ask.json";
import { createCloudClient } from "./cloud-client";
import { createCloudEndpoints } from "./cloud-endpoints";
import { CloudWait, cloudWaitKind } from "./cloud-wait";

const enc = new TextEncoder();
const SESSION_DETAIL_RE = /\/sessions\/[^/]+$/;

function sseResponse(
	events: Array<{ event: string; data: unknown }>,
	splits = 3,
): Response {
	const wire = events
		.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`)
		.join("");
	const bytes = enc.encode(wire);
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const step = Math.max(1, Math.floor(bytes.length / splits));
			for (let i = 0; i < bytes.length; i += step) {
				controller.enqueue(bytes.slice(i, i + step));
			}
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

const json = (result: unknown, status = 200, code?: string) =>
	new Response(
		JSON.stringify(
			status < 300
				? { msg: "ok", result }
				: { code, msg: "SERVER PROSE SECRET" },
		),
		{ status, headers: { "content-type": "application/json" } },
	);

function mockCloudFetch(overrides?: {
	onSteer?: () => Response;
	onDetail?: () => Promise<Response>;
	streamFactory?: (call: number) => Response;
}) {
	const requests: Array<{
		method: string;
		url: string;
		body: unknown;
		auth?: string;
	}> = [];
	let streamCalls = 0;
	const fetchImpl = vi.fn(
		async (url: string | URL | Request, init?: RequestInit) => {
			const u = String(url);
			const pathname = new URL(u).pathname;
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(String(init.body)) : undefined;
			const auth = (init?.headers as Record<string, string> | undefined)
				?.authorization;
			requests.push({ method, url: u, body, auth });

			if (pathname.endsWith("/stream")) {
				streamCalls += 1;
				if (overrides?.streamFactory)
					return overrides.streamFactory(streamCalls);
				return sseResponse([]);
			}
			if (pathname.endsWith("/steer")) {
				if (overrides?.onSteer) return overrides.onSteer();
				return json(
					{
						accepted: true,
						queued: false,
						status: "running",
						command_id: body.request_id,
					},
					202,
				);
			}
			if (pathname.endsWith("/stop")) {
				return json({ status: "running" });
			}
			if (pathname.endsWith("/history")) {
				return json({
					messages: [
						{ id: "m1", role: "user", text: "hello" },
						{ id: "m2", role: "assistant", text: "hi there" },
					],
					has_more: false,
				});
			}
			if (pathname.includes("/v1/models")) {
				return json({ data: [{ id: "anthropic/claude-sonnet-4" }] });
			}
			if (SESSION_DETAIL_RE.test(pathname)) {
				if (overrides?.onDetail) return overrides.onDetail();
				return json({
					session_id: pathname.split("/").pop(),
					title: "Cloud chat",
					status: "running",
					compute_mode: "fast",
				});
			}
			return json({});
		},
	);
	return { fetchImpl, requests };
}

describe("cloud-endpoints RelayEndpoints adapter over /v1/remote-compute/cloud", () => {
	it("prompt/steer map to POST /steer {text, request_id} with Bearer OAuth and never images", async () => {
		const { fetchImpl, requests } = mockCloudFetch();
		const client = createCloudClient({
			accessToken: async () => "tok-oauth",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const ep = createCloudEndpoints(client);
		const ack = await ep.command("s1", {
			op: "prompt",
			command_id: "11111111-1111-4111-8111-111111111111",
			text: "ship it",
		} as never);
		expect(ack.ok).toBe(true);
		const steerReq = requests.find((r) => r.url.endsWith("/steer"));
		expect(steerReq?.method).toBe("POST");
		expect(steerReq?.url).toBe(
			"https://api.radienthq.com/v1/remote-compute/cloud/sessions/s1/steer",
		);
		expect(steerReq?.auth).toBe("Bearer tok-oauth");
		expect(steerReq?.body).toEqual({
			text: "ship it",
			request_id: "11111111-1111-4111-8111-111111111111",
		});
	});

	it("abort and cancel map to POST /stop {mode:'interrupt'} (never an /interrupt route)", async () => {
		const { fetchImpl, requests } = mockCloudFetch();
		const ep = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "tok",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		await ep.command("s2", { op: "abort" } as never);
		await ep.command("s2", { op: "cancel" } as never);
		const stopReqs = requests.filter((r) => r.url.endsWith("/stop"));
		expect(stopReqs).toHaveLength(2);
		expect(stopReqs[0]?.body).toEqual({ mode: "interrupt" });
		expect(stopReqs[1]?.body).toEqual({ mode: "interrupt" });
		expect(requests.some((r) => r.url.endsWith("/interrupt"))).toBe(false);
	});

	it("rejects image prompts with typed cloud_images_unsupported before network", async () => {
		const { fetchImpl, requests } = mockCloudFetch();
		const ep = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "tok",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		let caught: unknown = null;
		try {
			await ep.command("s1", {
				op: "prompt",
				command_id: "11111111-1111-4111-8111-111111111111",
				text: "look",
				images: [{ data: "aGVsbG8=", media_type: "image/png" }],
			} as never);
		} catch (e) {
			caught = e;
		}
		expect(caught).not.toBeNull();
		expect((caught as RelayError).code).toBe("cloud_images_unsupported");
		expect(requests.some((r) => r.url.endsWith("/steer"))).toBe(false);
	});

	it("maps 402 insufficient_credits to RelayError status 402 with code and no raw server prose", async () => {
		const { fetchImpl } = mockCloudFetch({
			onSteer: () => json(null, 402, "insufficient_credits"),
		});
		const ep = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "tok",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		try {
			await ep.command("s1", {
				op: "prompt",
				command_id: "11111111-1111-4111-8111-111111111111",
				text: "hi",
			} as never);
			throw new Error("should have thrown");
		} catch (e) {
			const err = e as RelayError;
			expect(err.status).toBe(402);
			expect(err.code).toBe("insufficient_credits");
			expect(err.envelope).toBe("clear");
			expect(err.message).not.toContain("SERVER PROSE SECRET");
		}
	});

	it("history returns schema-valid entries and photoUploadAvailable is false", async () => {
		const { fetchImpl } = mockCloudFetch();
		const ep = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "tok",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		const page = await ep.history("s1", { limit: 10 });
		expect(page.entries).toHaveLength(2);
		expect(page.entries[0]?.kind).toBe("user");
		expect(page.entries[1]?.text).toBe("hi there");
		expect(ep.photoUploadAvailable("s1")).toBe(false);
	});

	it("holds only a safe approval/ask wait across sparse, replayed and reconnect frames", async () => {
		// A held-open response lets us check each published projection, not just the
		// final state after the async initial history races the first frame.
		let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
		const { fetchImpl, requests } = mockCloudFetch({
			streamFactory: () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(c) {
							controller = c;
						},
					}),
					{ headers: { "content-type": "text/event-stream" } },
				),
		});
		const adapter = () =>
			createCloudEndpoints(
				createCloudClient({
					accessToken: async () => "fixture",
					fetchImpl: fetchImpl as unknown as typeof fetch,
				}),
			);
		const first = adapter();
		const frames: SessionProjection[] = [];
		function open(ep: ReturnType<typeof adapter>) {
			controller = undefined;
			const stream = ep.sessionStream("gate", {
				onFrame: (f) => {
					if (f.kind === "projection") frames.push(f.data);
				},
			});
			stream.connection.start();
			return stream;
		}
		const send = async (
			type: string,
			version: number,
			data: Record<string, unknown> = {},
			epoch = "a",
		) => {
			const before = frames.length;
			controller?.enqueue(
				enc.encode(
					`event: ${type}\ndata: ${JSON.stringify({ type, version, epoch, ...data })}\n\n`,
				),
			);
			await new Promise<void>((resolve) => setImmediate(resolve));
			return frames.slice(before);
		};
		const latest = () => {
			const frame = frames.at(-1);
			if (!frame) throw new Error("Missing Cloud projection");
			return frame;
		};
		const secret = "synthetic-private-canary";
		const pending = {
			request_id: secret,
			kind: "approval",
			title: secret,
			detail: secret,
			options: [],
			secret: true,
			question_index: 0,
			question_total: 1,
			recommended: null,
			persist: false,
		};
		let stream = open(first);
		try {
			await vi.waitFor(() => expect(controller).toBeDefined());
			const session = {
				session_id: "gate",
				status: "running",
				turn_running: true,
			};
			await send("snapshot", 1, { session });
			await send("projection", 2, {
				projection: {
					pid: 4,
					streaming: true,
					activity: "Running bash",
					activity_started_s: 660,
					pending,
					pending_count: 1,
					ask_proof: { challenge: secret },
					challenge: secret,
					context_tokens: 135,
				},
			});
			expect(latest()).toMatchObject({
				pending: null,
				pending_count: 1,
				activity: "",
				activity_started_s: null,
				streaming: false,
				context_tokens: 135,
			});
			await send("session_status", 3, { session, turn_running: false });
			expect(cloudWaitKind(latest())).toBe("approval");
			await send("projection_delta", 4, { streaming: true });
			expect(cloudWaitKind(latest())).toBe("approval");
			stream.stop();
			const offset = frames.length;
			stream = open(first);
			await vi.waitFor(() => expect(controller).toBeDefined());
			await send("snapshot", 1, { session }, "b");
			expect(frames.length).toBeGreaterThan(offset);
			for (const f of frames.slice(offset))
				expect(cloudWaitKind(f)).toBe("approval");
			await send(
				"projection",
				2,
				{
					projection: {
						pending: { ...pending, kind: "ask" },
						pending_count: 0,
					},
				},
				"b",
			);
			expect(cloudWaitKind(latest())).toBe("response");
			await send(
				"projection",
				3,
				{
					projection: {
						pending: null,
						asks: [
							{
								ask_id: secret,
								status: "open",
								questions: [{ secret: true, question: secret }],
							},
						],
					},
				},
				"b",
			);
			expect(cloudWaitKind(latest())).toBe("question");
			expect(latest().streaming).toBe(true);
			await send(
				"projection",
				4,
				{ projection: { asks: [{ status: "timed_out" }], asks_open: 0 } },
				"b",
			);
			expect(cloudWaitKind(latest())).toBeNull();
			await send(
				"approval_request",
				5,
				{ request_id: secret, detail: secret },
				"b",
			);
			expect(cloudWaitKind(latest())).toBe("approval");
			await send(
				"projection",
				6,
				{
					projection: {
						pending: null,
						pending_count: 0,
						streaming: true,
						activity: "Continuing",
					},
				},
				"b",
			);
			expect(latest()).toMatchObject({
				activity: "Continuing",
				streaming: true,
				pending_count: 0,
			});
			for (const [v, extra, epoch] of [
				[5, {}, "b"],
				[7, {}, "a"],
				[7, { session_id: "other" }, "b"],
				[7, { projection: { session_id: "other" } }, "b"],
			] as const) {
				expect(await send("approval_request", v, extra, epoch)).toHaveLength(0);
			}
			expect(cloudWaitKind(latest())).toBeNull();
			await send("approval_request", 7, {}, "b");
			expect(cloudWaitKind(latest())).toBe("approval");
			stream.stop();
			stream = open(adapter());
			await vi.waitFor(() => expect(controller).toBeDefined());
			await send("snapshot", 1, { session });
			expect(cloudWaitKind(latest())).toBeNull();
			expect(JSON.stringify(frames)).not.toContain(secret);
			expect(requests.every((r) => r.method === "GET")).toBe(true);
		} finally {
			stream.stop();
		}
	});

	it("uses the real legacy and queued ask front instead of the overloaded pending_count", async () => {
		const { fetchImpl } = mockCloudFetch({
			streamFactory: () =>
				sseResponse(
					[legacyAsk, mirroredAsk].map(({ data }) => ({
						event: "projection",
						data: {
							type: "projection",
							projection: { ...data, session_id: "gate" },
						},
					})),
				),
		});
		const ep = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "fixture",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		const states: Array<[string | null, boolean, string]> = [];
		const stream = ep.sessionStream("gate", {
			onFrame: (f) => {
				if (f.kind === "projection" && f.data.pid === legacyAsk.data.pid)
					states.push([
						cloudWaitKind(f.data),
						f.data.streaming,
						f.data.activity,
					]);
			},
		});
		try {
			stream.connection.start();
			await vi.waitFor(() =>
				expect(states).toContainEqual([
					"question",
					true,
					mirroredAsk.data.activity,
				]),
			);
			expect(states).toContainEqual(["response", false, ""]);
			expect(states.map(([kind]) => kind)).not.toContain("approval");
		} finally {
			stream.stop();
		}
	});

	it("accepts only same-session summary evidence not superseded by newer decision events", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		cloudSessionListStore.getState().setAccount("synthetic");
		const reads: Array<(response: Response) => void> = [];
		let controller: ReadableStreamDefaultController<Uint8Array>;
		const { fetchImpl, requests } = mockCloudFetch({
			onDetail: () => new Promise<Response>((resolve) => reads.push(resolve)),
			streamFactory: () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(c) {
							controller = c;
						},
					}),
					{ headers: { "content-type": "text/event-stream" } },
				),
		});
		const ep = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "fixture",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		const frames: SessionProjection[] = [];
		const open = () => {
			const next = ep.sessionStream("gate", {
				onFrame: (f) => {
					if (f.kind === "projection") frames.push(f.data);
				},
			});
			next.connection.start();
			return next;
		};
		const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
		const session = {
			session_id: "gate",
			status: "running",
			compute_mode: "fast",
		};
		const fulfill = async (fields: Record<string, unknown>) => {
			const reply = reads.shift();
			if (!reply) throw new Error("Expected a pending GET");
			reply(json({ ...session, ...fields }));
			await flush();
		};
		const send = async (type: string, fields: Record<string, unknown> = {}) => {
			controller.enqueue(
				enc.encode(
					`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`,
				),
			);
			await flush();
		};
		const resync = async () => {
			await send("projection_delta");
			await vi.advanceTimersByTimeAsync(250);
			await flush();
		};
		const latest = () => {
			const frame = frames.at(-1);
			if (!frame) throw new Error("Missing Cloud projection");
			return frame;
		};
		const foreign = {
			session_id: "other",
			pending: "approval",
			title: "foreign-title",
			turn_running: true,
		};
		const canary = "private-fixture";
		const extraneous = {
			challenge: canary,
			request_id: canary,
			unknown: { proof: canary },
			cost: { amount_usd: 0.25, challenge: canary },
			model: { selector: "provider/model", request_id: canary },
		};
		let stream = open();
		try {
			await flush();
			await fulfill(foreign);
			expect(latest()).toMatchObject({
				pending_count: 0,
				streaming: false,
				conversation_name: "",
			});
			await resync();
			await fulfill(foreign);
			expect(latest()).toMatchObject({
				pending_count: 0,
				streaming: false,
				conversation_name: "",
			});
			await resync();
			await send("approval_request", { request_id: canary });
			await fulfill({ pending: null });
			expect(cloudWaitKind(latest())).toBe("approval");
			stream.stop();
			stream = open();
			await flush();
			await send("snapshot", {
				epoch: "new",
				version: 1,
				session: { ...session, ...extraneous, title: "safe" },
			});
			expect(cloudWaitKind(latest())).toBe("approval");
			expect(
				JSON.stringify(cloudSessionListStore.getState().sessions),
			).not.toContain(canary);
			await fulfill({ pending: null, title: "older" });
			expect(cloudWaitKind(latest())).toBeNull();
			expect(latest().conversation_name).toBe("safe");
			await resync();
			await send("projection", { pending: null, pending_count: 0 });
			await fulfill({ pending: "approval" });
			expect(cloudWaitKind(latest())).toBeNull();
			await resync();
			await send("session_status", {
				version: 2,
				session: { ...session, ...extraneous, effort: "high" },
			});
			await fulfill({ pending: "approval" });
			expect(cloudWaitKind(latest())).toBe("approval");
			const rows = cloudSessionListStore.getState().sessions;
			expect(rows).toMatchObject([
				{
					session_id: "gate",
					model: { selector: "provider/model" },
					cost: { amount_usd: 0.25 },
					effort: "high",
				},
			]);
			expect(JSON.stringify(rows)).not.toContain(canary);
			expect(JSON.stringify(frames)).not.toContain(canary);
			expect(JSON.stringify(frames)).not.toContain("foreign-title");
			await send("projection_delta", { meta: { pending: null, asks_open: 1 } });
			expect(cloudWaitKind(latest())).toBe("question");
			await send("projection_delta", { remove_meta: ["asks", "asks_open"] });
			expect(cloudWaitKind(latest())).toBeNull();
			await send("projection_delta", {
				remove_meta: ["asks_open"],
				meta: { asks_open: 2 },
			});
			expect(cloudWaitKind(latest())).toBe("question");
			expect(requests.every((r) => r.method === "GET")).toBe(true);
		} finally {
			stream.stop();
			cloudSessionListStore.getState().reset();
			vi.useRealTimers();
		}
	});

	it("clears waits at runner replacement, terminal status or explicit clear, never on a sparse update", () => {
		const wait = new CloudWait();
		const observe = (row: Record<string, unknown>) => {
			wait.observe(row);
			return cloudWaitKind(wait.counts);
		};
		expect(observe({ pid: 5, active_generation: 1, pending: "approval" })).toBe(
			"approval",
		);
		expect(observe({ status: "running", busy: false })).toBe("approval");
		expect(observe({ pid: 8 })).toBeNull();
		expect(observe({ pending_count: 2 })).toBe("approval");
		expect(observe({ pending_count: 0 })).toBeNull();
		expect(observe({ pending: { kind: "approval" } })).toBe("approval");
		expect(observe({ pending: null })).toBeNull();
		expect(observe({ pending_kind: "ask" })).toBe("response");
		expect(observe({ active_generation: 2 })).toBeNull();
		expect(observe({ asks_open: 2, pending: "approval" })).toBe("approval");
		expect(observe({ pending: null, pending_count: 0 })).toBe("question");
		expect(observe({ status: "hibernated" })).toBeNull();
	});

	it("clears the previous runner on reconnect before a generation-less snapshot", async () => {
		const snapshots: Array<{ pid?: number }> = [];
		let secondOpen = -1;
		const { fetchImpl } = mockCloudFetch({
			streamFactory: (n) => {
				if (n === 2) secondOpen = snapshots.length;
				return sseResponse([
					{
						event: "snapshot",
						data: {
							type: "snapshot",
							epoch: String(n),
							version: 1,
							session: { session_id: "scope", status: "running" },
						},
					},
					{
						event: "projection",
						data: {
							type: "projection",
							epoch: String(n),
							version: 2,
							projection:
								n === 1
									? {
											pid: 37,
											effort: "high",
											model_selector: "old",
											context_tokens: 95,
											cumulative_parent_cost: 3.5,
										}
									: { pid: 77 },
						},
					},
				]);
			},
		});
		const endpoints = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "fixture",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		const stream = endpoints.sessionStream("scope", {
			onFrame: (frame) => {
				if (frame.kind === "projection") snapshots.push(frame.data);
			},
		});
		stream.connection.start();
		try {
			await vi.waitFor(
				() => expect(snapshots.some((row) => row.pid === 77)).toBe(true),
				{ timeout: 3000 },
			);
			// An initial history response may emit another first-lease frame.
			expect(secondOpen).toBeGreaterThan(0);
			expect(snapshots.slice(0, secondOpen).some((row) => row.pid === 37)).toBe(
				true,
			);
			const after = snapshots.slice(secondOpen - 1);
			expect(after[0]?.pid).toBe(0);
			for (const frame of after)
				expect(frame).toMatchObject({
					model_selector: "",
					effort: "",
					context_tokens: null,
					cumulative_parent_cost: null,
				});
		} finally {
			stream.stop();
		}
	});

	it("retains runner readings over status/deltas and clears them on explicit null or replacement", async () => {
		const facts = {
			pid: 42,
			model_selector: "radient/vendor/model",
			model_label: "Model",
			effort: "high",
			effort_ladder: ["low", "high"],
			activity_started_s: 4,
			cumulative_parent_cost: 0.25,
			child_costs: {},
			cost_knowledge: "known",
			context_tokens: 120,
			context_window: 8000,
			context_is_estimate: false,
			usage: { input_tokens: 80, output_tokens: 40 },
		};
		const bodies = [
			{
				type: "snapshot",
				session: {
					session_id: "scope",
					status: "running",
					active_generation: 1,
				},
			},
			{ type: "projection", projection: { ...facts, streaming: true } },
			{ type: "message_delta", message_id: "msg", text: "first" },
			{ type: "session_status", status: "running", turn_running: true },
			{
				type: "projection",
				projection: {
					context_tokens: null,
					usage: {},
					cumulative_parent_cost: 0,
				},
			},
			{ type: "message_delta", message_id: "msg", text: " second" },
			{
				type: "session_status",
				session: { status: "running", active_generation: 2 },
			},
		];
		const { fetchImpl } = mockCloudFetch({
			streamFactory: () =>
				sseResponse(
					bodies.map((body, i) => ({
						event: body.type,
						data: { ...body, epoch: "first", version: i + 1 },
					})),
				),
		});
		const endpoints = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "synthetic",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		const snapshots: unknown[] = [];
		const stream = endpoints.sessionStream("scope", {
			onFrame: (frame) => {
				if (frame.kind === "projection") snapshots.push(frame.data);
			},
		});
		stream.connection.start();
		try {
			await vi.waitFor(() =>
				expect(snapshots.length).toBeGreaterThanOrEqual(bodies.length),
			);
			expect(snapshots).toContainEqual(
				expect.objectContaining({
					...facts,
					streaming: true,
					transcript: expect.arrayContaining([
						expect.objectContaining({ text: "first" }),
					]),
				}),
			);
			expect(snapshots).toContainEqual(
				expect.objectContaining({
					context_tokens: null,
					context_window: 8000,
					cumulative_parent_cost: 0,
					usage: {},
					transcript: expect.arrayContaining([
						expect.objectContaining({ text: "first second" }),
					]),
				}),
			);
			expect(snapshots.at(-1)).toMatchObject({
				context_window: null,
				cumulative_parent_cost: null,
				effort: "",
				usage: {},
			});
		} finally {
			stream.stop();
		}
	});

	it("sessionStream parses chunked §5.1 snapshot/deltas with epoch fence and ignores other-epoch frames", async () => {
		const { fetchImpl, requests } = mockCloudFetch({
			streamFactory: () =>
				sseResponse(
					[
						{
							event: "snapshot",
							data: {
								type: "snapshot",
								epoch: "epoch-A",
								version: 1,
								session: {
									session_id: "cs9",
									title: "Cloud chat",
									status: "running",
									compute_mode: "fast",
								},
								messages_tail: [
									{ id: "a1", role: "assistant", text: "Hello 🚀" },
								],
								pending_queue: [],
								billing: {},
							},
						},
						{
							event: "message",
							data: {
								type: "message_delta",
								epoch: "epoch-A",
								version: 2,
								id: "a1",
								delta_text: " world",
							},
						},
						{
							event: "message",
							data: {
								// Delta from a stale epoch must be dropped (RFC §5.1).
								type: "message_delta",
								epoch: "epoch-OLD",
								version: 99,
								id: "a1",
								text: "STALE EPOCH TEXT",
							},
						},
					],
					11,
				),
		});
		const ep = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "tok-sse",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		const frames: Array<{
			kind: string;
			data: {
				version: number;
				transcript: Array<{ id: string; text: string }>;
				session_id: string;
			};
		}> = [];
		const stream = ep.sessionStream("cs9", {
			onFrame: (f) => {
				if (f.kind === "projection") {
					frames.push(f as (typeof frames)[number]);
				}
			},
			onState: () => undefined,
			onError: () => undefined,
		});
		stream.connection.start();
		await new Promise((r) => setTimeout(r, 80));
		stream.stop();

		expect(
			requests.some(
				(r) =>
					r.url.endsWith("/sessions/cs9/stream") && r.auth === "Bearer tok-sse",
			),
		).toBe(true);
		expect(frames.length).toBeGreaterThanOrEqual(2);
		for (let i = 1; i < frames.length; i += 1) {
			const prev = frames[i - 1];
			const curr = frames[i];
			if (prev && curr)
				expect(curr.data.version).toBeGreaterThan(prev.data.version);
		}
		for (const f of frames) {
			expect(f.data.session_id).toBe("cs9");
			expect(JSON.stringify(f.data)).not.toContain("STALE EPOCH TEXT");
		}
		const allText = JSON.stringify(frames.map((f) => f.data.transcript));
		expect(allText).toContain("🚀");
		expect(allText).toContain("world");
	});

	it("raw daemon `projection` SSE frames are re-stamped with cloud session_id and validated", async () => {
		const { fetchImpl } = mockCloudFetch({
			streamFactory: () =>
				sseResponse(
					[
						{
							event: "projection",
							data: {
								session_id: "daemon-internal-sid",
								pid: 1234,
								kind: "session",
								conversation_name: "Daemon proj",
								cwd: "/workspace",
								model_label: "m",
								model_selector: "p/m",
								effort: "",
								effort_ladder: [],
								streaming: false,
								activity: "",
								activity_started_s: null,
								stop_reason: "",
								cut_off: false,
								queued_count: 0,
								ended: false,
								degraded: false,
								transcript: [],
								todos: [],
								subagents: [],
								pending: null,
								pending_count: 0,
								usage: {},
								cumulative_parent_cost: null,
								child_costs: {},
								subagent_cost: null,
								subagent_cost_knowledge: null,
								cost_knowledge: "unavailable",
								context_tokens: null,
								context_window: null,
								context_is_estimate: null,
								version: 1,
								attention: {},
							},
						},
					],
					2,
				),
		});
		const ep = createCloudEndpoints(
			createCloudClient({
				accessToken: async () => "tok",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		);
		const seen: string[] = [];
		const stream = ep.sessionStream("cs-daemon", {
			onFrame: (f) => {
				if (f.kind === "projection") seen.push(f.data.session_id);
			},
			onState: () => undefined,
			onError: () => undefined,
		});
		stream.connection.start();
		await new Promise((r) => setTimeout(r, 60));
		stream.stop();
		expect(seen.length).toBeGreaterThan(0);
		expect(seen.every((id) => id === "cs-daemon")).toBe(true);
	});
});
