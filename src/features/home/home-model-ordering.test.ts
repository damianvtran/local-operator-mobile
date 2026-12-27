/**
 * Issue #590: the Send → model-switch race on Home's adopted session.
 *
 * A `prompt`/`steer` rides the runtime's op chain while `set_model` rides the
 * switch lane, which does not wait on the op chain. The phone therefore orders
 * them itself: every command for a session is dispatched through ONE chain
 * (`@/relay/session-command-chain`), so a pick made after Send reaches the wire
 * only once the prompt/steer HTTP reply has settled (resolved OR refused), and a
 * send started after a pick waits behind it.
 *
 * Driven through the REAL `useHomeModel` pick and the REAL `sendPersistedCommand`
 * transport with a scripted fake client.
 */
import { randomUUID } from "node:crypto";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ModelEntry } from "@/contracts";
import { useHomeModel } from "@/features/home/use-home-model";
import {
	memoryEnvelopeStore,
	type RelayEndpoints,
	RelayError,
	RetryEnvelopeStore,
	sendPersistedCommand,
} from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const SID = "synthetic-ordering-session-a";
const model1: ModelEntry = {
	selector: "test/one",
	provider: "test",
	model_id: "one",
	name: "One",
	label: "One",
	connected: true,
};

type Call = { sessionId: string; body: Record<string, unknown> };
let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let calls: Call[];
let model: ReturnType<typeof useHomeModel>;
let props: Parameters<typeof useHomeModel>[0];

/** A client that answers every command immediately (used by the clean-chain case). */
const client = {
	command: (sessionId: string, body: Record<string, unknown>) => {
		calls.push({ sessionId, body });
		return Promise.resolve({
			ok: true,
			detail: body.op === "prompt" ? "prompt admitted" : "queued",
		});
	},
} as unknown as RelayEndpoints;

/* The fake client needs the pending resolver reachable by the TEST (to release
 * the prompt), not by the next call. Kept outside the map the client reads. */
let pendingPrompt: ((value: unknown) => void) | null = null;

function Host(input: Parameters<typeof useHomeModel>[0]) {
	model = useHomeModel(input);
	return null;
}

const flush = async () => {
	for (let i = 0; i < 4; i += 1)
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
};
const ops = () => calls.map((call) => String(call.body.op));
const promptSend = (text: string) =>
	sendPersistedCommand({
		client,
		envelopes: new RetryEnvelopeStore({ store: memoryEnvelopeStore() }),
		sessionId: SID,
		op: "prompt",
		text,
		envelope: {
			op: "prompt",
			command_id: randomUUID(),
			text,
		},
	});

/** A client whose prompt call stays on the wire until the test releases it. */
const blockingClient = {
	command: (sessionId: string, body: Record<string, unknown>) => {
		calls.push({ sessionId, body });
		const op = String(body.op);
		if (op === "prompt" || op === "steer") {
			return new Promise((resolve) => {
				pendingPrompt = resolve;
			});
		}
		return Promise.resolve({ ok: true, detail: "queued" });
	},
} as unknown as RelayEndpoints;

const blockingPromptSend = (
	text: string,
	envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() }),
) =>
	sendPersistedCommand({
		client: blockingClient,
		envelopes,
		sessionId: SID,
		op: "prompt",
		text,
		envelope: {
			op: "prompt",
			command_id: randomUUID(),
			text,
		},
	});

beforeEach(async () => {
	calls = [];
	pendingPrompt = null;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	props = {
		coordinator: {},
		route: "computer-1",
		sessionId: SID,
		client: blockingClient,
		focused: true,
		draft: "",
		setDraft: () => undefined,
		unavailable: "unavailable",
		announce: () => undefined,
		projection: null,
		confirmWindowMs: 30,
	};
	await act(async () => root.render(createElement(Host, props)));
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("Home adopted session: a switch is ordered behind an in-flight send", () => {
	it("dispatches `set_model` only after the prompt's reply settles", async () => {
		const sending = blockingPromptSend("hello");
		await flush();
		// The prompt is on the wire (blocked); the pick must not overtake it.
		expect(ops()).toEqual(["prompt"]);
		await act(async () => model.pick(model1));
		await flush();
		expect(ops()).toEqual(["prompt"]);
		// The optimistic selection is already visible while the switch waits.
		expect(model.optimisticModel).toEqual(model1);
		expect(model.modelPending).toBe(true);

		await act(async () => {
			pendingPrompt?.({ ok: true, detail: "prompt admitted" });
			await sending;
		});
		await flush();
		expect(ops()).toEqual(["prompt", "set_model"]);
		expect(calls[1]?.sessionId).toBe(SID);
		expect(calls[1]?.body).toMatchObject({
			op: "set_model",
			provider: "test",
			model_id: "one",
			defer_ok: true,
			request_id: expect.any(String),
		});
	});

	it("still dispatches the switch behind a REFUSED prompt (a failed send must not block it)", async () => {
		const sending = blockingPromptSend("hello");
		// Settle the rejection into a value now so it is never unhandled.
		const outcome = sending.then(
			() => null,
			(error: unknown) => error,
		);
		await flush();
		expect(ops()).toEqual(["prompt"]);
		await act(async () => model.pick(model1));
		await flush();
		expect(ops()).toEqual(["prompt"]);
		await act(async () => {
			pendingPrompt?.(
				Promise.reject(
					new RelayError("rejected", "not connected", {
						status: 422,
						serverError: "not connected",
						envelope: "clear",
					}),
				),
			);
		});
		await expect(outcome).resolves.toBeInstanceOf(RelayError);
		await flush();
		expect(ops()).toEqual(["prompt", "set_model"]);
	});

	it("puts a send started after a pick behind the switch", async () => {
		const envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
		// A set_model that stays on the wire until the test releases it.
		let releaseModel: ((value: unknown) => void) | null = null;
		const orderedClient = {
			command: (sessionId: string, body: Record<string, unknown>) => {
				calls.push({ sessionId, body });
				if (body.op === "set_model") {
					return new Promise((resolve) => {
						releaseModel = resolve;
					});
				}
				return Promise.resolve({ ok: true, detail: "prompt admitted" });
			},
		} as unknown as RelayEndpoints;
		await act(async () =>
			root.render(createElement(Host, { ...props, client: orderedClient })),
		);
		await act(async () => model.pick(model1));
		await flush();
		expect(ops()).toEqual(["set_model"]);
		const sending = sendPersistedCommand({
			client: orderedClient,
			envelopes,
			sessionId: SID,
			op: "prompt",
			text: "after the pick",
			envelope: {
				op: "prompt",
				command_id: randomUUID(),
				text: "after the pick",
			},
		});
		await flush();
		// The prompt waits behind the unanswered switch.
		expect(ops()).toEqual(["set_model"]);
		await act(async () => {
			releaseModel?.({ ok: true, detail: "queued" });
		});
		await sending;
		await flush();
		expect(ops()).toEqual(["set_model", "prompt"]);
	});
});

// The non-blocking client above is only used to prove the chain's simplest
// path in isolation (prompt settles immediately, then the switch dispatches).
describe("the per-session chain settles cleanly", () => {
	it("runs a switch after a prompt that resolved normally", async () => {
		const sending = promptSend("quick");
		await expect(sending).resolves.toMatchObject({ detail: "prompt admitted" });
		await act(async () =>
			root.render(createElement(Host, { ...props, client })),
		);
		await act(async () => model.pick(model1));
		await flush();
		expect(ops()).toEqual(["prompt", "set_model"]);
	});
});
