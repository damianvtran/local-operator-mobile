/**
 * The durable outbox against a REAL loopback relay (`node:http`), through the
 * real client stack (`createRelayClient` → `RelayEndpoints` → `sendPersistedCommand`).
 *
 * The relay below models the one property every retry relies on: the
 * daemon's identity ledger. A POST's `command_id` is ADMITTED once; any later
 * POST under the same id is answered `already admitted` and admits nothing.
 * So "the server sees one admission" is measured, not assumed: `admissions`
 * counts ledger inserts, `posts` counts every request that reached it.
 *
 * Time is scaled down (policy below) so a stall the size of a cold wake on a
 * slow tunnel fits in a unit run; the ratios between the client deadline, the
 * server's answer time and the outbox's attempt deadline are what matter.
 */

import { randomUUID } from "node:crypto";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type CustomRoute, createRelayClient } from "@/connection";
import {
	type EnvelopeStore,
	isRelayError,
	memoryEnvelopeStore,
	type RelayEndpoints,
	RetryEnvelopeStore,
	sendPersistedCommand,
} from "@/relay";
import { hdPhoto } from "@/testing/hd-photo";
import { composerControls } from "./composer";
import {
	OUTBOX_POLICY,
	Outbox,
	type OutboxPolicy,
	outboxVerdict,
	retryDelayMs,
} from "./outbox";
import {
	clearPendingEchoes,
	pendingEchoCaption,
	pendingEchoFor,
	putBackPendingEcho,
	registerPendingEcho,
} from "./pending-echo";

const SESSION = "6714def86197";
/** `…/agents/{job}/history`: the child's own history route, job id captured. */
const CHILD_HISTORY_ROUTE = /\/agents\/([^/]+)\/history/;
const TIMEOUT_CAUSE = /^timeout/;

/** Scaled: client default 300 ms stands for the transport's 20 s; the relay's
 *  slow answer (700 ms) for a 45 s cold wake; the outbox's 1.5 s attempt
 *  deadline for its 60 s. */
const CLIENT_DEFAULT_MS = 300;
const POLICY: OutboxPolicy = {
	attemptTimeoutMs: 1_500,
	firstRetryMs: 20,
	maxRetryMs: 80,
	keepTryingMs: 10_000,
	/* Scaled like the rest: real-timer tests must not wait the production 3/6/10 s.
	 * The tests that pin the production schedule use `PRODUCTION_WRITERLESS`. */
	writerlessRetryMs: [20, 40, 60],
};
const PRODUCTION_WRITERLESS: OutboxPolicy = {
	...POLICY,
	writerlessRetryMs: OUTBOX_POLICY.writerlessRetryMs,
};

type Behaviour =
	/** Admit, then never answer: the acknowledgement is lost. */
	| "admit-stall"
	/** Admit, answer after `slowMs`. */
	| "admit-slow"
	/** Drop the connection without admitting (the tunnel lost it). */
	| "drop"
	/** Admit and answer at once. */
	| "ok"
	/** A definitive pre-admission refusal. */
	| "refuse-422"
	/** The relay's runtime link was just replaced: no writer, nothing admitted. */
	| "not-connected-409"
	/** A 409 that carries a typed code: a refusal the reader must see. */
	| "coded-409";

interface Relay {
	baseUrl: string;
	posts: string[];
	inlineUiDeclarations: unknown[];
	admissions: number;
	/** Which history route each reconcile read hit: `parent`, or the job id. */
	historyReads: string[];
	/** Every `child_input` the child received — the relay does not dedupe. */
	childSteers: number;
	/** Whether `/history` shows admitted ids as user rows. */
	transcriptWrites: boolean;
	close(): Promise<void>;
}

const servers: Server[] = [];

async function relay(
	script: (postNumber: number) => Behaviour,
	options: {
		slowMs?: number;
		transcriptWrites?: boolean;
		port?: number;
		chunk?: (response: ServerResponse) => void;
	} = {},
): Promise<Relay> {
	const ledger = new Map<string, string>();
	const childLedger = new Map<string, string>();
	const state: Relay = {
		baseUrl: "",
		posts: [],
		inlineUiDeclarations: [],
		historyReads: [],
		childSteers: 0,
		admissions: 0,
		transcriptWrites: options.transcriptWrites ?? false,
		close: async () => {},
	};
	const admit = (id: string, text: string): string => {
		if (ledger.has(id)) return "already admitted";
		ledger.set(id, text);
		state.admissions += 1;
		return "prompt admitted";
	};
	const json = (response: ServerResponse, status: number, body: unknown) => {
		response.writeHead(status, { "content-type": "application/json" });
		response.end(JSON.stringify(body));
	};
	const server = createServer(
		(request: IncomingMessage, response: ServerResponse) => {
			const url = request.url ?? "";
			if (request.method === "GET" && url.includes("/history")) {
				/* The CHILD's history route (`…/agents/{job}/history`) answers the
				 * child's rows: an admitted `child_input` is a `parent_message` row
				 * whose `id` is the command id (observed live, round 1 M4). The
				 * parent's page never carries them. */
				const childRoute = CHILD_HISTORY_ROUTE.exec(url);
				state.historyReads.push(childRoute ? (childRoute[1] ?? "") : "parent");
				const rows = childRoute
					? [...childLedger].map(([id, text]) => operatorRow(id, text))
					: [...ledger].map(([id, text]) => userRow(id, text));
				json(response, 200, {
					entries: state.transcriptWrites ? rows : [],
					has_more: false,
				});
				return;
			}
			if (url.includes("/image-chunk?") && options.chunk) {
				const chunk = options.chunk;
				request.on("end", () => chunk(response));
				request.resume();
				return;
			}
			let raw = "";
			request.on("data", (chunk) => {
				raw += chunk;
			});
			request.on("end", () => {
				const body = JSON.parse(raw) as {
					op?: string;
					command_id: string;
					text: string;
					inline_ui?: unknown;
				};
				state.posts.push(body.command_id);
				state.inlineUiDeclarations.push(body.inline_ui);
				const behaviour = script(state.posts.length);
				if (body.op === "child_input") {
					/* THE RELAY MEASURED IN ROUND 1 (M4): `child_input` is NOT deduped
					 * by `command_id` — a second POST under the same id is a second
					 * steer. Modelled faithfully, so the test below proves the client
					 * reconciles instead of relying on a guarantee the wire lacks. */
					childLedger.set(body.command_id, body.text);
					state.childSteers += 1;
					switch (behaviour) {
						case "admit-stall":
							return;
						case "drop":
							request.socket.destroy();
							return;
						default:
							json(response, 200, {
								ok: true,
								detail: "steer injected",
								job_id: "job-7",
								outcome: "injected",
							});
							return;
					}
				}
				switch (behaviour) {
					case "admit-stall":
						admit(body.command_id, body.text);
						return; // never answered
					case "admit-slow": {
						const detail = admit(body.command_id, body.text);
						setTimeout(
							() => json(response, 200, { ok: true, detail }),
							options.slowMs ?? 700,
						);
						return;
					}
					case "drop":
						request.socket.destroy();
						return;
					case "ok":
						json(response, 200, {
							ok: true,
							detail: admit(body.command_id, body.text),
						});
						return;
					case "refuse-422":
						json(response, 422, { error: "prompt text is empty" });
						return;
					case "not-connected-409":
						json(response, 409, { error: "session not connected" });
						return;
					case "coded-409":
						json(response, 409, {
							error: "session not connected",
							code: "child_not_live",
						});
						return;
				}
			});
		},
	);
	servers.push(server);
	await new Promise<void>((resolve) =>
		server.listen(options.port ?? 0, "127.0.0.1", resolve),
	);
	const { port } = server.address() as AddressInfo;
	state.baseUrl = `http://127.0.0.1:${port}`;
	state.close = () =>
		new Promise<void>((resolve) => {
			server.close(() => resolve());
			server.closeAllConnections();
		});
	return state;
}

function userRow(id: string, text: string) {
	return {
		id,
		kind: "user",
		text,
		tool_call_id: "",
		tool_name: "",
		tool_state: "interrupted",
		summary: "",
		intent: "",
		diff_added: 0,
		diff_removed: 0,
		elapsed_s: 0,
		error: "",
		details: {},
		images: [],
		final: true,
		text_complete: true,
	};
}

/** The child's journal row for an admitted `child_input`, as the relay writes it. */
function operatorRow(id: string, text: string) {
	return {
		...userRow(id, ""),
		kind: "parent_message",
		details: {
			direction: "to_child",
			steer: true,
			body: text,
			actor: "operator",
			surface: "mobile",
		},
	};
}

function clientFor(baseUrl: string): RelayEndpoints {
	return createRelayClient({
		route: {
			mode: "custom",
			baseUrl,
			allowInsecure: true,
		} satisfies CustomRoute,
		timeoutMs: CLIENT_DEFAULT_MS,
	});
}

function envelopesOn(backing: EnvelopeStore = memoryEnvelopeStore()) {
	return new RetryEnvelopeStore({ store: backing, randomUuid: randomUUID });
}

/** The composer's `onHeld`, reduced to what the outbox needs: the row. */
const paint =
	(text: string) =>
	(envelope: { command_id: string; op: "prompt" | "steer" }) =>
		registerPendingEcho(SESSION, {
			commandId: envelope.command_id,
			text,
			imageCount: 0,
			op: envelope.op,
			accepted: false,
		});

async function until(check: () => boolean, ms = 5_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("condition not met in time");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

/** A timer queue the test fires by hand: the schedule is read, never slept. */
function manualTimers() {
	const pending: Array<{ run: () => void; ms: number }> = [];
	return {
		pending,
		fireNext() {
			pending.shift()?.run();
		},
		deps: {
			setTimer: (run: () => void, ms: number) => {
				const timer = { run, ms };
				pending.push(timer);
				return timer;
			},
			clearTimer: (handle: unknown) => {
				const index = pending.indexOf(handle as (typeof pending)[number]);
				if (index >= 0) pending.splice(index, 1);
			},
		},
	};
}

const outboxes: Outbox[] = [];
function makeOutbox(extra: ConstructorParameters<typeof Outbox>[0] = {}) {
	const created = new Outbox({ policy: POLICY, random: () => 0.5, ...extra });
	outboxes.push(created);
	return created;
}

beforeEach(() => clearPendingEchoes());
afterEach(async () => {
	for (const box of outboxes.splice(0)) box.abandonAll();
	clearPendingEchoes();
	await Promise.all(
		servers.splice(0).map(
			(server) =>
				new Promise<void>((resolve) => {
					server.close(() => resolve());
					server.closeAllConnections();
				}),
		),
	);
});

describe("reproduction: a relay slower than the transport default", () => {
	it("BEFORE: the single 20 s-class attempt gives up on a prompt the relay was still admitting", async () => {
		const server = await relay(() => "admit-slow", { slowMs: 700 });
		const envelopes = envelopesOn();
		const failure = await sendPersistedCommand({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
		}).catch((error: unknown) => error);
		expect(isRelayError(failure) && failure.kind).toBe("transport");
		expect(isRelayError(failure) && failure.transportCause).toMatch(
			TIMEOUT_CAUSE,
		);
		// The relay DID admit it; the phone reports an unknown outcome anyway.
		expect(server.admissions).toBe(1);
		expect(await envelopes.peek(SESSION)).not.toBeNull();
	});

	it("AFTER: the outbox's attempt deadline waits the relay out — delivered on one POST", async () => {
		const server = await relay(() => "admit-slow", { slowMs: 700 });
		const envelopes = envelopesOn();
		const outcome = await makeOutbox().deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
		});
		expect(outcome.kind).toBe("delivered");
		expect(server.posts).toHaveLength(1);
		expect(server.admissions).toBe(1);
		expect(server.inlineUiDeclarations).toEqual([true]);
		expect(await envelopes.peek(SESSION)).toBeNull();
	});
});

describe("stall → retry → delivered once", () => {
	it("replays the SAME command_id after a lost acknowledgement; the relay admits it once", async () => {
		const server = await relay((n) => (n === 1 ? "admit-stall" : "ok"));
		const envelopes = envelopesOn();
		const box = makeOutbox();
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		// The composer is released while the outbox keeps going.
		expect(outcome.kind).toBe("background");
		const id = outcome.kind === "background" ? outcome.commandId : "";
		expect(pendingEchoFor(SESSION, id)?.outbox).toBe("waiting");
		expect(box.entryFor(SESSION)?.phase).toBe("waiting");

		await until(() => box.entryFor(SESSION) === null);
		expect(server.posts.length).toBeGreaterThanOrEqual(2);
		expect(new Set(server.posts)).toEqual(new Set([id]));
		expect(server.inlineUiDeclarations).toEqual(server.posts.map(() => true));
		expect(server.admissions).toBe(1);
		const echo = pendingEchoFor(SESSION, id);
		expect(echo?.accepted).toBe(true);
		expect(echo?.outbox).toBeUndefined();
		expect(await envelopes.peek(SESSION)).toBeNull();
	});
});

describe("an ambiguous outcome is reconciled by id before any resend", () => {
	it("finds the command in the transcript and settles it with no second POST", async () => {
		const server = await relay(() => "admit-stall", { transcriptWrites: true });
		const envelopes = envelopesOn();
		const box = makeOutbox();
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		expect(outcome.kind).toBe("background");
		await until(() => box.entryFor(SESSION) === null);
		expect(server.posts).toHaveLength(1);
		expect(server.admissions).toBe(1);
		const id = server.posts[0] ?? "";
		expect(pendingEchoFor(SESSION, id)?.accepted).toBe(true);
		expect(await envelopes.peek(SESSION)).toBeNull();
	});
});

describe("a CHILD envelope is reconciled against the child's own history (round 1, M4)", () => {
	it("an ambiguous `child_input` is settled from `…/agents/{job}/history`, with no second steer", async () => {
		const server = await relay(() => "admit-stall", { transcriptWrites: true });
		const envelopes = envelopesOn();
		const box = makeOutbox();
		const slot = `${SESSION}#job-7`;
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: slot,
			op: "steer",
			text: "focus on retries",
			child: { job_id: "job-7", delivery: "steer" },
			onHeld: (envelope) =>
				registerPendingEcho(slot, {
					commandId: envelope.command_id,
					text: "focus on retries",
					imageCount: 0,
					op: envelope.op,
					accepted: false,
				}),
		});
		expect(outcome.kind).toBe("background");
		await until(() => box.entryFor(slot) === null);
		// ONE steer reached the child: the retry read the child's rows and stopped.
		expect(server.posts).toHaveLength(1);
		expect(server.childSteers).toBe(1);
		expect(server.historyReads).toEqual(["job-7"]);
		const id = server.posts[0] ?? "";
		expect(pendingEchoFor(slot, id)?.accepted).toBe(true);
		expect(await envelopes.peek(slot)).toBeNull();
	});

	it("BEFORE (the relay's own behaviour): a replayed `child_input` without reconcile is a SECOND steer", async () => {
		/* The control: with the reconcile forced to miss, the same id lands twice
		 * and the child is steered twice — which is why the read is mandatory. */
		const server = await relay((n) => (n === 1 ? "admit-stall" : "ok"), {
			transcriptWrites: true,
		});
		const box = makeOutbox({ reconcile: async () => false });
		const slot = `${SESSION}#job-7`;
		await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes: envelopesOn(),
			sessionId: slot,
			op: "steer",
			text: "focus on retries",
			child: { job_id: "job-7", delivery: "steer" },
		});
		await until(() => box.entryFor(slot) === null);
		expect(server.posts).toHaveLength(2);
		expect(new Set(server.posts).size).toBe(1);
		expect(server.childSteers).toBe(2);
	});
});

describe("a definitive refusal stops", () => {
	it("on the first attempt: the composer gets the error, no retry", async () => {
		const server = await relay(() => "refuse-422");
		const box = makeOutbox();
		const failure = await box
			.deliver({
				client: clientFor(server.baseUrl),
				envelopes: envelopesOn(),
				sessionId: SESSION,
				op: "prompt",
				text: "hello",
			})
			.catch((error: unknown) => error);
		expect(isRelayError(failure) && failure.status).toBe(422);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(server.posts).toHaveLength(1);
		expect(box.entryFor(SESSION)).toBeNull();
	});

	it("in the background: the row becomes the put-back row and nothing more is sent", async () => {
		const server = await relay((n) => (n === 1 ? "drop" : "refuse-422"));
		const envelopes = envelopesOn();
		const box = makeOutbox();
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		expect(outcome.kind).toBe("background");
		await until(() => box.entryFor(SESSION) === null);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(server.posts).toHaveLength(2);
		expect(server.admissions).toBe(0);
		const id = server.posts[0] ?? "";
		expect(pendingEchoFor(SESSION, id)?.failure).toBe("refused");
		expect(await envelopes.peek(SESSION)).toBeNull();
	});
});

describe("409 `session not connected` is retried quietly under the same id (#549)", () => {
	it("two 409s then a 200: delivered, one command id, no refusal, no second envelope", async () => {
		const server = await relay((n) => (n <= 2 ? "not-connected-409" : "ok"));
		const envelopes = envelopesOn();
		const box = makeOutbox();
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		// The composer is released with no error to word: the outbox owns it.
		expect(outcome.kind).toBe("background");
		const id = outcome.kind === "background" ? outcome.commandId : "";
		expect(pendingEchoFor(SESSION, id)?.outbox).toBe("waiting");
		expect(pendingEchoFor(SESSION, id)?.failure).toBeUndefined();
		await until(() => box.entryFor(SESSION) === null);
		expect(server.posts).toEqual([id, id, id]);
		expect(server.admissions).toBe(1);
		const echo = pendingEchoFor(SESSION, id);
		expect(echo?.accepted).toBe(true);
		expect(echo?.failure).toBeUndefined();
		expect(await envelopes.peek(SESSION)).toBeNull();
	});

	it("a steer refused twice still reconciles to a prompt under its id, then retries quietly", async () => {
		const server = await relay((n) => (n <= 2 ? "not-connected-409" : "ok"));
		const envelopes = envelopesOn();
		const box = makeOutbox();
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "steer",
			text: "hello",
			onHeld: paint("hello"),
		});
		expect(outcome.kind).toBe("background");
		await until(() => box.entryFor(SESSION) === null);
		expect(new Set(server.posts).size).toBe(1);
		expect(server.admissions).toBe(1);
		expect(await envelopes.peek(SESSION)).toBeNull();
	});

	it("a 409 that never clears: 1 + 3 retries (3/6/10 s) under one id, then the stopped state, words kept", async () => {
		const server = await relay(() => "not-connected-409");
		const envelopes = envelopesOn();
		const timers = manualTimers();
		const box = makeOutbox({
			policy: PRODUCTION_WRITERLESS,
			random: () => 1,
			...timers.deps,
		});
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		expect(outcome.kind).toBe("background");
		const id = server.posts[0] ?? "";
		const scheduled: number[] = [];
		for (let post = 1; post <= 3; post++) {
			await until(() => timers.pending.length === 1);
			scheduled.push(timers.pending[0]?.ms ?? -1);
			timers.fireNext();
			await until(() => server.posts.length === post + 1);
		}
		await until(() => box.entryFor(SESSION)?.phase === "failed");
		expect(scheduled).toEqual([3_000, 6_000, 10_000]);
		expect(server.posts).toEqual([id, id, id, id]);
		expect(server.admissions).toBe(0);
		expect(timers.pending).toHaveLength(0);
		expect(pendingEchoFor(SESSION, id)?.outbox).toBe("exhausted");
		expect(await envelopes.peek(SESSION)).not.toBeNull();
		// Nothing more is sent after the budget: no timer is armed to send it.
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(server.posts).toHaveLength(4);
	});

	it("each of those delays is jittered within [d/2, d], so the whole run is 9.5-19 s", async () => {
		const server = await relay(() => "not-connected-409");
		const timers = manualTimers();
		const box = makeOutbox({
			policy: PRODUCTION_WRITERLESS,
			random: () => 0,
			...timers.deps,
		});
		await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes: envelopesOn(),
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		const scheduled: number[] = [];
		for (let post = 1; post <= 3; post++) {
			await until(() => timers.pending.length === 1);
			scheduled.push(timers.pending[0]?.ms ?? -1);
			timers.fireNext();
			await until(() => server.posts.length === post + 1);
		}
		expect(scheduled).toEqual([1_500, 3_000, 5_000]);
	});

	it("Retry after that stop gets a fresh budget of 3 more retries", async () => {
		const server = await relay(() => "not-connected-409");
		const timers = manualTimers();
		const box = makeOutbox({
			policy: PRODUCTION_WRITERLESS,
			random: () => 1,
			...timers.deps,
		});
		await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes: envelopesOn(),
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		for (let post = 1; post <= 3; post++) {
			await until(() => timers.pending.length === 1);
			timers.fireNext();
			await until(() => server.posts.length === post + 1);
		}
		await until(() => box.entryFor(SESSION)?.phase === "failed");

		box.retryNow(SESSION);
		await until(() => server.posts.length === 5);
		for (let post = 5; post <= 7; post++) {
			await until(() => timers.pending.length === 1);
			timers.fireNext();
			await until(() => server.posts.length === post + 1);
		}
		await until(() => box.entryFor(SESSION)?.phase === "failed");
		expect(server.posts).toHaveLength(8);
		expect(new Set(server.posts).size).toBe(1);
		expect(timers.pending).toHaveLength(0);
	});

	it("any other outcome resets the 409 count: 409, 409, timeout, then 3 more 409 retries", async () => {
		const server = await relay((n) => (n === 3 ? "drop" : "not-connected-409"));
		const timers = manualTimers();
		const box = makeOutbox({
			policy: PRODUCTION_WRITERLESS,
			random: () => 1,
			...timers.deps,
		});
		await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes: envelopesOn(),
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		// 409 → 3 s, 409 → 6 s, then the drop (plain wait: doubling schedule).
		for (let post = 1; post <= 6; post++) {
			await until(() => timers.pending.length === 1);
			timers.fireNext();
			await until(() => server.posts.length === post + 1);
		}
		await until(() => box.entryFor(SESSION)?.phase === "failed");
		// 1 (409) + 2 (409) + 3 (drop) + 4,5,6 (409, three retries) + 7 (spent).
		expect(server.posts).toHaveLength(7);
	});

	it("plain timeouts keep the 15 min window: they retry well past 4 attempts", async () => {
		const server = await relay((n) => (n <= 6 ? "drop" : "ok"));
		const box = makeOutbox();
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes: envelopesOn(),
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		expect(outcome.kind).toBe("background");
		await until(() => box.entryFor(SESSION) === null);
		expect(server.posts).toHaveLength(7);
		expect(server.admissions).toBe(1);
	});

	it("a 409 WITH a code is still a refusal the composer words, never retried", async () => {
		const server = await relay(() => "coded-409");
		const box = makeOutbox();
		const failure = await box
			.deliver({
				client: clientFor(server.baseUrl),
				envelopes: envelopesOn(),
				sessionId: SESSION,
				op: "prompt",
				text: "hello",
			})
			.catch((error: unknown) => error);
		expect(isRelayError(failure) && failure.status).toBe(409);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(server.posts).toHaveLength(1);
		expect(box.entryFor(SESSION)).toBeNull();
	});
});

describe("the armed second message's drain is keyed on state, not on a callback (#549)", () => {
	it("inside onBackgroundAccepted the outbox no longer owns the send and its row is already accepted", async () => {
		const server = await relay((n) => (n === 1 ? "drop" : "ok"));
		const envelopes = envelopesOn();
		const box = makeOutbox();
		const seen: Array<{
			owns: boolean;
			entry: unknown;
			accepted: boolean | undefined;
		}> = [];
		let id = "";
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
			onBackgroundAccepted: (commandId) => {
				seen.push({
					owns: box.owns(SESSION),
					entry: box.entryFor(SESSION),
					accepted: pendingEchoFor(SESSION, commandId)?.accepted,
				});
			},
		});
		expect(outcome.kind).toBe("background");
		id = outcome.kind === "background" ? outcome.commandId : "";
		await until(() => seen.length === 1);
		// So a drain that waited for `owns()` to be true here, or read the entry,
		// would never fire: the effect must read the settled state instead.
		expect(seen[0]).toEqual({ owns: false, entry: null, accepted: true });
		expect(server.posts).toEqual([id, id]);
	});
});

describe("background → foreground", () => {
	it("frozen timers (iOS suspension) do not strand the send: foreground attempts at once", async () => {
		const server = await relay((n) => (n === 1 ? "drop" : "ok"));
		const envelopes = envelopesOn();
		/* A timer that never fires stands for JS suspended in the background:
		 * the scheduled retry does not run until the app is foregrounded. */
		const frozen: Array<() => void> = [];
		const box = makeOutbox({
			setTimer: (run) => {
				frozen.push(run);
				return frozen.length;
			},
			clearTimer: () => {},
		});
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		expect(outcome.kind).toBe("background");
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(server.posts).toHaveLength(1);
		expect(box.entryFor(SESSION)?.phase).toBe("waiting");

		box.onForeground();
		await until(() => box.entryFor(SESSION) === null);
		expect(server.posts).toHaveLength(2);
		expect(new Set(server.posts).size).toBe(1);
		expect(server.admissions).toBe(1);
	});
});

describe("relaunch", () => {
	it("resumes from the persisted envelope after a kill: repaints the row, delivers under the original id", async () => {
		/* The device storage outlives the process; everything in memory does not. */
		const backing = memoryEnvelopeStore();
		/* The ownership ledger is device storage too (`OutboxLedger`). */
		const owned = new Set<string>();
		const ledger = {
			add: async (id: string) => {
				owned.add(id);
			},
			remove: async (id: string) => {
				owned.delete(id);
			},
		};
		const down = await relay(() => "drop");
		const first = makeOutbox();
		first.setLedger(ledger);
		const outcome = await first.deliver({
			client: clientFor(down.baseUrl),
			envelopes: envelopesOn(backing),
			sessionId: SESSION,
			op: "prompt",
			text: "survive the kill",
			onHeld: paint("survive the kill"),
		});
		expect(outcome.kind).toBe("background");
		const id = outcome.kind === "background" ? outcome.commandId : "";
		// Custody was recorded before the first attempt and kept at hand-off.
		expect([...owned]).toEqual([SESSION]);
		// Kill: the outbox and the echo store are gone; only storage remains.
		first.abandonAll();
		clearPendingEchoes();
		await down.close();

		const up = await relay(() => "ok");
		const relaunched = makeOutbox();
		relaunched.setLedger(ledger);
		relaunched.setClient(clientFor(up.baseUrl));
		const envelopes = envelopesOn(backing);
		// The host resumes exactly the ledger's sessions.
		await relaunched.resume(
			[...owned].map((sessionId) => ({ sessionId, envelopes })),
		);
		// The row is back, from the envelope's own bytes, before the answer.
		expect(pendingEchoFor(SESSION, id)?.text).toBe("survive the kill");
		await until(() => relaunched.entryFor(SESSION) === null);
		expect(up.posts).toEqual([id]);
		expect(up.admissions).toBe(1);
		expect(pendingEchoFor(SESSION, id)?.accepted).toBe(true);
		expect(await envelopes.peek(SESSION)).toBeNull();
		// Delivered: the mark goes with the job.
		expect(owned.size).toBe(0);
	});

	it("a kill DURING the composer's first attempt still resumes it (QA round 1, Q1)", async () => {
		const backing = memoryEnvelopeStore();
		const owned = new Set<string>();
		const ledger = {
			add: async (id: string) => {
				owned.add(id);
			},
			remove: async (id: string) => {
				owned.delete(id);
			},
		};
		/* The relay admits and never answers: the attached attempt is still out
		 * (the 60 s window on a slow link) when the app is killed. */
		const slow = await relay(() => "admit-stall");
		let markedAtFirstPost: boolean | null = null;
		const watch = setInterval(() => {
			if (markedAtFirstPost === null && slow.posts.length > 0)
				markedAtFirstPost = owned.has(SESSION);
		}, 1);
		const first = makeOutbox();
		first.setLedger(ledger);
		let id = "";
		void first
			.deliver({
				client: clientFor(slow.baseUrl),
				envelopes: envelopesOn(backing),
				sessionId: SESSION,
				op: "prompt",
				text: "killed mid-send",
				onHeld: (envelope) => {
					id = envelope.command_id;
					paint("killed mid-send")(envelope);
				},
			})
			.catch(() => undefined);
		await until(() => slow.posts.length === 1);
		clearInterval(watch);
		// Custody was on disk before the first byte, not only at hand-off.
		expect(markedAtFirstPost).toBe(true);
		expect(first.entryFor(SESSION)?.phase).toBe("sending");
		// Kill mid-attempt: only storage survives.
		first.abandonAll();
		clearPendingEchoes();
		await slow.close();
		expect([...owned]).toEqual([SESSION]);

		const up = await relay(() => "ok");
		const relaunched = makeOutbox();
		relaunched.setLedger(ledger);
		relaunched.setClient(clientFor(up.baseUrl));
		const envelopes = envelopesOn(backing);
		await relaunched.resume(
			[...owned].map((sessionId) => ({ sessionId, envelopes })),
		);
		// The conversation list's marker (`useOutboxPhase`) reads this entry.
		expect(relaunched.entryFor(SESSION)?.phase).toBe("waiting");
		expect(pendingEchoFor(SESSION, id)?.text).toBe("killed mid-send");
		await until(() => relaunched.entryFor(SESSION) === null);
		// Same UUID as the killed attempt; never a new one.
		expect(up.posts).toEqual([id]);
		expect(pendingEchoFor(SESSION, id)?.accepted).toBe(true);
		expect(owned.size).toBe(0);
	});

	it("a kill before the envelope is held leaves only a stale mark, dropped on resume", async () => {
		const backing = memoryEnvelopeStore();
		const owned = new Set<string>([SESSION]);
		const relaunched = makeOutbox();
		relaunched.setLedger({
			add: async (id: string) => {
				owned.add(id);
			},
			remove: async (id: string) => {
				owned.delete(id);
			},
		});
		await relaunched.resume([
			{ sessionId: SESSION, envelopes: envelopesOn(backing) },
		]);
		expect(relaunched.entryFor(SESSION)).toBeNull();
		await until(() => owned.size === 0);
	});
});

describe("the reader stays in control", () => {
	it("stops after the keep-trying window (envelope kept), and Retry delivers under the same id", async () => {
		let healthy = false;
		const server = await relay(() => (healthy ? "ok" : "drop"));
		const envelopes = envelopesOn();
		let clock = 0;
		const box = makeOutbox({
			now: () => clock,
			policy: { ...POLICY, keepTryingMs: 1_000 },
		});
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		const id = outcome.kind === "background" ? outcome.commandId : "";
		clock = 5_000; // past the window
		await until(() => box.entryFor(SESSION)?.phase === "failed");
		expect(pendingEchoFor(SESSION, id)?.outbox).toBe("exhausted");
		expect(await envelopes.peek(SESSION)).not.toBeNull();

		healthy = true;
		box.retryNow(SESSION);
		await until(() => box.entryFor(SESSION) === null);
		expect(new Set(server.posts)).toEqual(new Set([id]));
		expect(server.admissions).toBe(1);
		expect(pendingEchoFor(SESSION, id)?.accepted).toBe(true);
	});

	it("Discard stops retrying, drops the envelope and the row", async () => {
		const server = await relay(() => "drop");
		const envelopes = envelopesOn();
		const box = makeOutbox({ policy: { ...POLICY, firstRetryMs: 200 } });
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		const id = outcome.kind === "background" ? outcome.commandId : "";
		await box.discard(SESSION);
		const sent = server.posts.length;
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(server.posts).toHaveLength(sent);
		expect(box.entryFor(SESSION)).toBeNull();
		// The row stays, as the put-back row (UX round 1, U2)…
		expect(pendingEchoFor(SESSION, id)?.outbox).toBe("discarded");
		expect(await envelopes.peek(SESSION)).toBeNull();
		// …and its tap puts the words back in the composer, row gone.
		const restored: string[] = [];
		putBackPendingEcho(SESSION, id, {
			read: () => ({ text: "", imageCount: 0 }),
			clear: () => {},
			restore: () => {},
			prepend: (text) => restored.push(text),
		});
		expect(restored).toEqual(["hello"]);
		expect(pendingEchoFor(SESSION, id)).toBeUndefined();
	});

	it.each([1, 2])(
		"Discard during a retry chunk stops all subsequent POSTs (%i photos)",
		async (count) => {
			const held = Promise.withResolvers<ServerResponse>();
			let chunks = 0;
			const server = await relay(() => "ok", {
				chunk(response) {
					if (++chunks === 1) response.destroy();
					else if (chunks === 2) held.resolve(response);
					else response.end('{"ok":true}');
				},
			});
			const client = clientFor(server.baseUrl);
			client.bindImageUploads(() => true);
			const envelopes = envelopesOn();
			const box = makeOutbox();
			const outcome = await box.deliver({
				client,
				envelopes,
				sessionId: SESSION,
				op: "prompt",
				text: "cancel upload",
				images: Array.from({ length: count }, () => hdPhoto(1)),
				onHeld: paint("cancel upload"),
			});
			expect(outcome.kind).toBe("background");
			box.onForeground();
			const response = await held.promise;
			expect(server.posts).toEqual([]);
			const discarded = box.discard(SESSION);
			expect(box.entryFor(SESSION)?.phase).toBe("discarding");
			response.end('{"ok":true}');
			await discarded;
			expect(chunks).toBe(2);
			expect(server.posts).toEqual([]);
			expect(server.admissions).toBe(0);
			expect(await envelopes.peek(SESSION)).toBeNull();
			const id = outcome.kind === "background" ? outcome.commandId : "";
			expect(pendingEchoFor(SESSION, id)?.outbox).toBe("discarded");
		},
	);

	it.each(["auth", "refresh", "fallback", "reconcile", "accepted"])(
		"Discard at the photo command boundary: %s",
		async (stage) => {
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const pause = () => {
				entered.resolve();
				return release.promise;
			};
			const posts: string[] = [];
			const client = createRelayClient({
				route: {
					mode: "radient",
					hostname: `${"a".repeat(32)}-lop.radienthq.com`,
					tunnelId: "test",
				},
				tunnelSession: async () => {
					if (stage === "auth" && posts.length === 2) await pause();
					return null;
				},
				refreshTunnelSession: pause,
				fetchImpl: async (input) => {
					const path = new URL(String(input)).pathname;
					posts.push(path);
					if (posts.length === 1) throw new TypeError("dropped chunk");
					if (path.endsWith("/image-chunk")) return Response.json({ ok: true });
					if (stage === "refresh")
						return new Response(null, {
							status: 401,
							headers: { "x-radient-login": "required" },
						});
					await pause();
					if (stage === "fallback") {
						const code = "image_refs_unsupported";
						return Response.json({ code, error: code }, { status: 422 });
					}
					if (stage === "reconcile")
						return Response.json(
							{ error: "already streaming" },
							{ status: 422 },
						);
					return Response.json({ ok: true, detail: "accepted" });
				},
			});
			client.bindImageUploads(() => true);
			const box = makeOutbox({ reconcile: async () => false });
			const envelopes = envelopesOn();
			const outcome = await box.deliver({
				client,
				envelopes,
				sessionId: SESSION,
				op: "prompt",
				text: "test",
				images: [hdPhoto(1)],
				onHeld: paint("test"),
			});
			expect(outcome.kind).toBe("background");
			box.onForeground();
			await entered.promise;
			const discarded = box.discard(SESSION);
			release.resolve();
			await discarded;
			const routes = ["image-chunk", "image-chunk"];
			if (stage !== "auth") routes.push("image-command");
			expect(posts).toEqual(
				routes.map((route) => `/api/sessions/${SESSION}/${route}`),
			);
			const id = outcome.kind === "background" ? outcome.commandId : "";
			expect(pendingEchoFor(SESSION, id)?.accepted).toBe(stage === "accepted");
			expect(await envelopes.peek(SESSION)).toBeNull();
		},
	);

	it("Discard during the reconcile read sends nothing more (agent review round 1, R1)", async () => {
		const server = await relay(() => "drop");
		const envelopes = envelopesOn();
		let reconcileStarted = false;
		let answer: (landed: boolean) => void = () => {};
		const box = makeOutbox({
			reconcile: () => {
				reconcileStarted = true;
				return new Promise<boolean>((resolve) => {
					answer = resolve;
				});
			},
		});
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		expect(outcome.kind).toBe("background");
		// The retry is inside its history check (a slow GET on a bad link).
		await until(() => reconcileStarted);
		const before = server.posts.length;
		const discarded = box.discard(SESSION);
		answer(false);
		await discarded;
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(server.posts).toHaveLength(before);
		expect(box.entryFor(SESSION)).toBeNull();
		expect(await envelopes.peek(SESSION)).toBeNull();
	});

	it("Discard while a POST is on the wire changes the row at once (UX round 1, U1)", async () => {
		// The retry is admitted and never answered: the full attempt deadline.
		const server = await relay((n) => (n === 1 ? "drop" : "admit-stall"));
		const envelopes = envelopesOn();
		const box = makeOutbox();
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		const id = outcome.kind === "background" ? outcome.commandId : "";
		await until(() => server.posts.length === 2);
		const tapped = Date.now();
		const discarded = box.discard(SESSION);
		// Same tick, before any await: the row and the entry already moved.
		expect(pendingEchoFor(SESSION, id)?.outbox).toBe("discarded");
		expect(box.entryFor(SESSION)?.phase).toBe("discarding");
		expect(
			composerControls({
				streaming: false,
				hasDraft: true,
				hasImages: false,
				sending: false,
				envelopePending: false,
				outboxPhase: "discarding",
				ended: false,
			}).disabledReason,
		).toBe(
			"Discarding your earlier message. You can send this one in a moment.",
		);
		await discarded;
		// It waited out the attempt it could not abort, and sent nothing new.
		expect(Date.now() - tapped).toBeGreaterThan(POLICY.attemptTimeoutMs / 2);
		expect(server.posts).toHaveLength(2);
		expect(box.entryFor(SESSION)).toBeNull();
		expect(await envelopes.peek(SESSION)).toBeNull();
		expect(pendingEchoFor(SESSION, id)?.outbox).toBe("discarded");
	});

	it("an attempt already on the wire that lands after Discard still shows as sent", async () => {
		const server = await relay((n) => (n === 1 ? "drop" : "admit-slow"), {
			slowMs: 300,
		});
		const envelopes = envelopesOn();
		const box = makeOutbox();
		const outcome = await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "hello",
			onHeld: paint("hello"),
		});
		const id = outcome.kind === "background" ? outcome.commandId : "";
		await until(() => server.posts.length === 2);
		await box.discard(SESSION);
		// The truth beats the discard: the relay took it, the row says so.
		expect(server.admissions).toBe(1);
		expect(pendingEchoFor(SESSION, id)?.accepted).toBe(true);
		expect(pendingEchoFor(SESSION, id)?.outbox).toBeUndefined();
		expect(box.entryFor(SESSION)).toBeNull();
	});

	it("refuses a DIFFERENT instruction on the same session while one is owned", async () => {
		const server = await relay(() => "drop");
		const envelopes = envelopesOn();
		const box = makeOutbox({ policy: { ...POLICY, firstRetryMs: 5_000 } });
		await box.deliver({
			client: clientFor(server.baseUrl),
			envelopes,
			sessionId: SESSION,
			op: "prompt",
			text: "first",
		});
		const refused = await box
			.deliver({
				client: clientFor(server.baseUrl),
				envelopes,
				sessionId: SESSION,
				op: "prompt",
				text: "second",
			})
			.catch((error: unknown) => error);
		expect(isRelayError(refused) && refused.kind).toBe("ambiguous-delivery");
		expect(server.posts).toHaveLength(1);
	});
});

describe("policy and copy", () => {
	it("backs off exponentially with equal jitter, capped, honouring Retry-After as a floor", () => {
		const policy = {
			...POLICY,
			firstRetryMs: 2_000,
			maxRetryMs: 30_000,
			keepTryingMs: 900_000,
		};
		expect(retryDelayMs(1, () => 0, policy)).toBe(1_000);
		expect(retryDelayMs(1, () => 1, policy)).toBe(2_000);
		expect(retryDelayMs(3, () => 1, policy)).toBe(8_000);
		expect(retryDelayMs(10, () => 1, policy)).toBe(30_000);
		expect(retryDelayMs(10, () => 0, policy)).toBe(15_000);
		expect(retryDelayMs(1, () => 0, policy, 20_000)).toBe(20_000);
	});

	it("reads the taxonomy's verdicts: keep → retry, clear → refused, never → stop", async () => {
		const server = await relay(() => "refuse-422");
		const error = await clientFor(server.baseUrl)
			.command(SESSION, {
				op: "prompt",
				command_id: randomUUID(),
				text: "x",
			})
			.catch((caught: unknown) => caught);
		expect(isRelayError(error) && outboxVerdict(error)).toBe("refused");
	});

	it("captions only terminal outbox states (`exhausted`/`discarded`, not `waiting`), and blocks the composer with its own sentence", () => {
		const base = {
			commandId: "c",
			text: "t",
			imageCount: 0,
			op: "prompt" as const,
			accepted: false,
		};
		expect(
			pendingEchoCaption({ ...base, outbox: "waiting" }, false),
		).toBeNull();
		expect(pendingEchoCaption({ ...base, outbox: "exhausted" }, false)).toBe(
			"couldn’t deliver — stopped trying",
		);
		expect(pendingEchoCaption({ ...base, outbox: "discarded" }, false)).toBe(
			"discarded — it may already have arrived · tap to put back",
		);
		const controlsAt = (
			outboxPhase: "sending" | "waiting" | "failed" | "discarding" | null,
		) =>
			composerControls({
				streaming: false,
				hasDraft: true,
				hasImages: false,
				sending: false,
				envelopePending: false,
				outboxPhase,
				ended: false,
			});
		expect(controlsAt("waiting").primary.disabled).toBe(true);
		expect(controlsAt("waiting").disabledReason).toBe(
			"Your earlier message is still sending. You can send this one once it’s delivered.",
		);
		// Stopped: the hint agrees with the row (UX round 1, U3 / review R6).
		expect(controlsAt("failed").primary.disabled).toBe(true);
		expect(controlsAt("failed").disabledReason).toBe(
			"Your earlier message stopped sending. Retry or discard it above to send this one.",
		);
		expect(controlsAt(null).primary.disabled).toBe(false);
		expect(controlsAt(null).disabledReason).toBeNull();
	});
});
