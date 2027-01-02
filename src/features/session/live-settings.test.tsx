/**
 * The shared live settings lane (`useLiveSettingsSwitch`) against the races a
 * real relay creates: one verdict per pick, never a duplicate and never a
 * superseded pick's outcome.
 *
 * The TUI-hosted owner publishes the projection BEFORE it writes its reply, so
 * the SSE frame confirming a switch can reach the phone while the `set_model`
 * POST is still in flight. The reconciliation effect settles the pick then;
 * when the ack resolves it is a late ack for a token that no longer exists and
 * must stay silent (the ledger's m1: one pick, one `onOutcome`). The same rule
 * covers a pick the reader replaced with a newer one before its ack or failure
 * arrived.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ModelEntry } from "@/contracts";
import {
	type LiveSettingsProjection,
	type SettingsOutcome,
	useLiveSettingsSwitch,
} from "@/features/session/live-settings";
import {
	type CommandBody,
	RelayEndpoints,
	RelayError,
	RelayHttpClient,
} from "@/relay";
import { enqueueSessionCommand } from "@/relay/session-command-chain";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

type HookInput = Parameters<typeof useLiveSettingsSwitch>[0];
type Sent = {
	body: Record<string, unknown>;
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
};

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let props: HookInput;
let sent: Sent[];
let outcomes: SettingsOutcome[];
let hook: ReturnType<typeof useLiveSettingsSwitch>;

function Host(input: HookInput) {
	hook = useLiveSettingsSwitch(input);
	return null;
}

const render = (over: Partial<HookInput> = {}) => {
	props = { ...props, ...over };
	return act(async () => root.render(createElement(Host, props)));
};
/** Run `run` (a resolve/reject of a deferred dispatch) and let the hook's
 *  continuation and its state updates settle inside one `act`. Mirrors
 *  `use-home-model.test.ts`'s `finish`. */
const finish = async (run: () => void) => {
	await act(async () => {
		run();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
};
const wait = async (ms: number) => {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
};

const entry = (model_id: string, label: string): ModelEntry => ({
	selector: `test/${model_id}`,
	provider: "test",
	model_id,
	name: label,
	label,
	connected: true,
});
const modelOne = entry("one", "One");
const modelTwo = entry("two", "Two");
const proj = (
	selector: string,
	extra: Partial<LiveSettingsProjection> = {},
): LiveSettingsProjection => ({
	model_selector: selector,
	model_label: selector,
	effort: "",
	...extra,
});
const requestIdOf = (index: number) => String(sent[index]?.body.request_id);
const kinds = () =>
	outcomes.map((outcome) => `${outcome.kind}:${outcome.via}:${outcome.ok}`);

/** Fire a pick and let its microtasks reach the dispatch. The hook's own
 *  promise is intentionally not awaited: it settles only when the test answers
 *  the request. */
const pickModel = async (model: ModelEntry) => {
	await act(async () => {
		void hook.switchModel(model).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
};
const pickEffort = async (effort: string) => {
	await act(async () => {
		void hook.switchEffort(effort).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
};

beforeEach(() => {
	sent = [];
	outcomes = [];
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	props = {
		owner: {},
		projection: proj("test/zero"),
		dispatch: (body, options) =>
			new Promise((resolve, reject) => {
				options?.beforeDispatch();
				sent.push({ body, resolve, reject });
			}),
		onOutcome: (outcome) => {
			outcomes.push(outcome);
		},
		confirmWindowMs: 40,
	};
});

afterEach(async () => {
	for (const request of sent.splice(0))
		request.resolve({ ok: true, detail: "queued" });
	await act(async () => root.unmount());
	dom.dispose();
});

const ackSwitch = (index: number, detail = "queued") =>
	finish(() => sent[index]?.resolve({ ok: true, detail }));

const renderOrdered = (
	projection: LiveSettingsProjection,
	confirmWindowMs = 1_000,
) => {
	const endpoints = new RelayEndpoints(
		new RelayHttpClient({
			baseUrl: "https://settings.example.invalid",
			auth: () => ({ cookie: null, origin: null, credentials: "omit" }),
			fetchImpl: (_url, init) =>
				new Promise((resolve, reject) => {
					sent.push({
						body: JSON.parse(String(init.body)),
						resolve: (reply) => resolve(Response.json(reply)),
						reject,
					});
				}),
		}),
	);
	return render({
		projection,
		dispatch: (body, options) =>
			enqueueSessionCommand(props.owner, () =>
				endpoints.command("synthetic-settings", body as CommandBody, options),
			),
		confirmWindowMs,
	});
};

const reverseModel = async (firstDetail?: string) => {
	await renderOrdered(proj(modelOne.selector));
	await pickModel(modelTwo);
	await pickModel(modelOne);
	expect(sent.map(({ body }) => body.model_id)).toEqual([modelTwo.model_id]);
	await ackSwitch(0, firstDetail);
	expect(sent.map(({ body }) => body.model_id)).toEqual([
		modelTwo.model_id,
		modelOne.model_id,
	]);
};

describe("reversing a pending live pick to the projected value", () => {
	it.each([true, false])(
		"waits for the queued reversal's own verdict (ok=%s)",
		async (ok) => {
			await reverseModel();
			const requestId = requestIdOf(1);
			await ackSwitch(1);
			expect(hook.modelPhase).toBe("queued");
			expect(hook.optimisticModel).toBe(modelOne);
			expect(outcomes).toEqual([]);

			// Even a fresh projection with a different label still shows A.
			await render({
				projection: proj(modelOne.selector, { model_label: "One (renamed)" }),
			});
			expect(hook.optimisticModel).toBe(modelOne);
			expect(outcomes).toEqual([]);
			await render({
				projection: proj(modelTwo.selector, {
					settings_results: { model: { request_id: requestIdOf(0), ok: true } },
				}),
			});
			expect(hook.optimisticModel).toBe(modelOne);
			expect(outcomes).toEqual([]);

			const message = ok ? "model: one" : "Model is unavailable";
			await render({
				projection: proj(ok ? modelOne.selector : modelTwo.selector, {
					settings_results: { model: { request_id: requestId, ok, message } },
				}),
			});
			expect(hook.optimisticModel).toBeNull();
			expect(kinds()).toEqual([`model:result:${ok}`]);
			expect(outcomes[0]).toMatchObject({ requestId, message });
		},
	);

	it("keeps the reversal pending on B and confirms a real return to A before its ACK", async () => {
		await reverseModel();
		await render({ projection: proj(modelTwo.selector) });
		expect(props.projection?.model_selector).toBe(modelTwo.selector);
		expect(hook.optimisticModel).toBe(modelOne);
		expect(hook.modelPhase).toBe("in-flight");
		expect(outcomes).toEqual([]);

		await render({ projection: proj(modelOne.selector) });
		expect(hook.optimisticModel).toBeNull();
		expect(kinds()).toEqual(["model:projection:true"]);
		await ackSwitch(1);
		expect(kinds()).toEqual(["model:projection:true"]);
	});

	it("does not mistake the pre-tap value or B's late frame for a legacy reversal verdict", async () => {
		await reverseModel("model: two");
		// Legacy owners publish before replying, but the phone can receive the
		// read-back before the independently delivered projection paints.
		await ackSwitch(1, "model: one");
		expect(hook.modelPhase).toBe("settled");
		expect(outcomes).toEqual([]);
		await render({ projection: proj(modelTwo.selector) });
		expect(hook.optimisticModel).toBe(modelOne);
		expect(outcomes).toEqual([]);
		await render({ projection: proj(modelOne.selector) });
		expect(hook.optimisticModel).toBeNull();
		expect(kinds()).toEqual(["model:projection:true"]);
	});

	it("ignores an unrelated projection that still shows the pre-tap effort", async () => {
		const projection = proj(modelOne.selector, { effort: "low" });
		await renderOrdered(projection);
		await pickEffort("high");
		await pickEffort("low");
		expect(sent.map(({ body }) => body.effort)).toEqual(["high"]);
		await ackSwitch(0);
		expect(sent.map(({ body }) => body.effort)).toEqual(["high", "low"]);
		await ackSwitch(1);
		await render({
			projection: { ...projection, model_label: "One (renamed)" },
		});
		expect(hook.optimisticEffort).toBe("low");
		expect(hook.effortPhase).toBe("queued");
		expect(outcomes).toEqual([]);
		await render({ projection: { ...projection, effort: "high" } });
		expect(hook.optimisticEffort).toBe("low");
		await render({ projection: { ...projection } });
		expect(hook.optimisticEffort).toBeNull();
		expect(kinds()).toEqual(["effort:projection:true"]);
	});

	it("a repeated tap of the same reversal still cannot settle from the original A", async () => {
		await reverseModel();
		await pickModel(modelOne);
		expect(sent).toHaveLength(2);
		await ackSwitch(1);
		expect(sent).toHaveLength(3);
		await ackSwitch(2);
		expect(hook.optimisticModel).toBe(modelOne);
		expect(outcomes).toEqual([]);
		const requestId = requestIdOf(2);
		await render({
			projection: proj(modelOne.selector, {
				settings_results: { model: { request_id: requestId, ok: true } },
			}),
		});
		expect(hook.optimisticModel).toBeNull();
		expect(kinds()).toEqual(["model:result:true"]);
		expect(outcomes[0]?.requestId).toBe(requestId);
	});

	it.each(["model", "effort"] as const)(
		"accepts a fresh coalesced legacy %s frame at the confirmation boundary",
		async (kind) => {
			const projection = {
				...proj(modelOne.selector, { effort: "low" }),
				version: 1,
			};
			await renderOrdered(projection, 120);
			if (kind === "model") {
				await pickModel(modelTwo);
				await pickModel(modelOne);
			} else {
				await pickEffort("high");
				await pickEffort("low");
			}
			await ackSwitch(0, kind === "model" ? "model: two" : "effort: high");
			expect(sent).toHaveLength(2);
			// Core can omit B and deliver the final A after POST, before the reply.
			await render({ projection: { ...projection, version: 3 } });
			expect(outcomes).toEqual([]);
			await ackSwitch(1, kind === "model" ? "model: one" : "effort: low");
			await wait(170);
			expect(kinds()).toEqual([`${kind}:projection:true`]);
			expect(requestIdOf(1)).toBe(outcomes[0]?.requestId);
		},
	);

	it.each(["model", "effort"] as const)(
		"rejects pre-POST A as confirmation of a legacy %s reversal",
		async (kind) => {
			const projection = {
				...proj(modelOne.selector, { effort: "low" }),
				version: 1,
			};
			await renderOrdered(projection, 120);
			if (kind === "model") {
				await pickModel(modelTwo);
				await pickModel(modelOne);
			} else {
				await pickEffort("high");
				await pickEffort("low");
			}
			// An unrelated A frame arrives while the FIFO still holds the reversal.
			expect(sent).toHaveLength(1);
			await render({ projection: { ...projection, version: 2 } });
			expect(sent).toHaveLength(1);
			await ackSwitch(0, kind === "model" ? "model: test/two" : "effort: high");
			expect(sent).toHaveLength(2);
			// Model reads back the still-effective B. Legacy effort only echoes A.
			await ackSwitch(1, kind === "model" ? "model: test/two" : "effort: low");
			expect(kind === "model" ? hook.modelPhase : hook.effortPhase).toBe(
				"settled",
			);
			await wait(170);
			expect(kinds()).toEqual([`${kind}:timeout:false`]);
			await render({
				projection: {
					...(kind === "model"
						? proj(modelTwo.selector, { effort: "low" })
						: { ...projection, effort: "high" }),
					version: 3,
				},
			});
			expect(kinds()).toEqual([`${kind}:timeout:false`]);
		},
	);

	it("does not confirm an unattributed return to A observed before its POST", async () => {
		const projection = { ...proj(modelOne.selector), version: 1 };
		await renderOrdered(projection);
		await pickModel(modelTwo);
		await pickModel(modelOne);
		await render({ projection: { ...proj(modelTwo.selector), version: 2 } });
		await render({ projection: { ...projection, version: 3 } });
		expect(sent).toHaveLength(1);
		expect(hook.optimisticModel).toBe(modelOne);
		expect(outcomes).toEqual([]);

		await ackSwitch(0);
		expect(sent).toHaveLength(2);
		await ackSwitch(1);
		expect(hook.modelPhase).toBe("queued");
		expect(outcomes).toEqual([]);
		await render({ projection: { ...projection, version: 4 } });
		expect(kinds()).toEqual(["model:projection:true"]);
	});

	it.each(["old A", "same-version A", "late B", "older verdict"] as const)(
		"still times out when the only legacy evidence is %s",
		async (frame) => {
			const projection = { ...proj(modelOne.selector), version: 1 };
			await renderOrdered(projection, 120);
			await pickModel(modelTwo);
			await pickModel(modelOne);
			await ackSwitch(0, "model: two");
			await ackSwitch(1, "model: one");
			if (frame === "same-version A") {
				await render({ projection: { ...projection } });
			} else if (frame === "late B") {
				await render({
					projection: { ...proj(modelTwo.selector), version: 2 },
				});
			} else if (frame === "older verdict") {
				await render({
					projection: {
						...projection,
						version: 3,
						settings_results: {
							model: { request_id: requestIdOf(0), ok: true },
						},
					},
				});
			}
			await wait(170);
			expect(kinds()).toEqual(["model:timeout:false"]);
			expect(hook.optimisticModel).toBeNull();
		},
	);

	it("does not borrow an earlier A verdict while the repeated reversal cannot yet POST", async () => {
		await reverseModel();
		await pickModel(modelOne);
		const firstA = requestIdOf(1);
		expect(sent).toHaveLength(2);
		await render({
			projection: proj(modelTwo.selector, {
				settings_results: { model: { request_id: requestIdOf(0), ok: true } },
			}),
		});
		await render({
			projection: proj(modelOne.selector, {
				settings_results: { model: { request_id: firstA, ok: true } },
			}),
		});
		expect(sent).toHaveLength(2);
		expect(hook.optimisticModel).toBe(modelOne);
		expect(outcomes).toEqual([]);

		await ackSwitch(1);
		expect(sent).toHaveLength(3);
		await ackSwitch(2);
		expect(hook.modelPhase).toBe("queued");
		expect(outcomes).toEqual([]);
		const requestId = requestIdOf(2);
		await render({
			projection: proj(modelOne.selector, {
				settings_results: {
					model: { request_id: requestId, ok: false, message: "A refused" },
				},
			}),
		});
		expect(hook.optimisticModel).toBeNull();
		expect(kinds()).toEqual(["model:result:false"]);
		expect(outcomes[0]).toMatchObject({ requestId, message: "A refused" });
	});

	it("does not use a return carrying only a different effort verdict", async () => {
		const projection = proj(modelOne.selector, { effort: "low" });
		await renderOrdered(projection);
		await pickEffort("high");
		await pickEffort("low");
		await ackSwitch(0);
		await render({ projection: { ...projection, effort: "high" } });
		await render({
			projection: {
				...projection,
				settings_results: { effort: { request_id: requestIdOf(0), ok: true } },
			},
		});
		expect(hook.optimisticEffort).toBe("low");
		expect(outcomes).toEqual([]);
		// The other kind's result does not make a value-only effort return ambiguous.
		await render({
			projection: {
				...projection,
				settings_results: { model: { request_id: "other-kind", ok: true } },
			},
		});
		expect(kinds()).toEqual(["effort:projection:true"]);
		await ackSwitch(1);
		expect(kinds()).toEqual(["effort:projection:true"]);
	});

	it("preserves a same-value model pick when no different pick is pending", async () => {
		await renderOrdered(proj(modelOne.selector));
		await pickModel(modelOne);
		await ackSwitch(0);
		expect(hook.optimisticModel).toBeNull();
		expect(kinds()).toEqual(["model:projection:true"]);
	});
});

describe("one outcome per pick (m1)", () => {
	it("a projection frame that confirms the pick before the ack resolves still emits ONE outcome", async () => {
		await render();
		await pickModel(modelOne);
		expect(sent).toHaveLength(1);
		// TUI-hosted owner: the projection moves BEFORE its reply is written.
		await render({ projection: proj("test/one") });
		expect(kinds()).toEqual(["model:projection:true"]);
		expect(hook.optimisticModel).toBeNull();
		// The ack lands afterwards: a late ack for a token the lane already
		// settled must not emit the same verdict a second time.
		await finish(() => sent[0]?.resolve({ ok: true, detail: "model: one" }));
		expect(kinds()).toEqual(["model:projection:true"]);
	});

	it("an identified settings_results frame that settles the pick before the ack still emits ONE outcome", async () => {
		await render();
		await pickModel(modelOne);
		await render({
			projection: proj("test/zero", {
				settings_results: { model: { request_id: requestIdOf(0), ok: true } },
			}),
		});
		expect(kinds()).toEqual(["model:result:true"]);
		await finish(() => sent[0]?.resolve({ ok: true, detail: "queued" }));
		expect(kinds()).toEqual(["model:result:true"]);
	});

	it("a superseded pick's late identified result is NOT emitted while the newer pick is pending", async () => {
		await render();
		await pickModel(modelOne);
		await pickModel(modelTwo);
		expect(sent).toHaveLength(2);
		expect(hook.optimisticModel).toEqual(modelTwo);
		// The runtime's result for the OLD request arrives while the new pick
		// owns the staged state: it belongs to a pick the reader moved past.
		await render({
			projection: proj("test/zero", {
				settings_results: { model: { request_id: requestIdOf(0), ok: true } },
			}),
		});
		await finish(() => sent[0]?.resolve({ ok: true, detail: "queued" }));
		expect(kinds()).toEqual([]);
		expect(hook.optimisticModel).toEqual(modelTwo);
		// The newer pick's own verdict is the only one reported.
		await finish(() => sent[1]?.resolve({ ok: true, detail: "queued" }));
		await render({
			projection: proj("test/two", {
				settings_results: { model: { request_id: requestIdOf(1), ok: true } },
			}),
		});
		expect(kinds()).toEqual(["model:result:true"]);
		expect(outcomes[0]?.model).toEqual(modelTwo);
		expect(hook.optimisticModel).toBeNull();
	});

	it("a superseded pick's HTTP failure is silent and leaves the newer pick's confirmation window armed", async () => {
		await render();
		await pickModel(modelOne);
		await pickModel(modelTwo);
		// The newer pick gets a synchronous ack: it waits on its 40 ms window.
		await finish(() => sent[1]?.resolve({ ok: true, detail: "model: two" }));
		// The old pick's request fails after it was superseded: no refusal is
		// spoken for a pick the reader moved past, and the shared timer is not
		// cleared out from under the pick that owns it.
		await finish(() =>
			sent[0]?.reject(
				new RelayError("rejected", "not connected", { status: 422 }),
			),
		);
		expect(kinds()).toEqual([]);
		expect(hook.optimisticModel).toEqual(modelTwo);
		// The projection confirms the newer pick inside its window — a timer the
		// old failure would otherwise have cleared had it run unguarded.
		await render({ projection: proj("test/two") });
		expect(kinds()).toEqual(["model:projection:true"]);
		expect(outcomes[0]?.model).toEqual(modelTwo);
	});

	it("a superseded pick's failure after the window would have expired still leaves the newer pick intact", async () => {
		await render();
		await pickModel(modelOne);
		await pickModel(modelTwo);
		await finish(() =>
			sent[0]?.reject(new RelayError("transport", "fetch failed")),
		);
		expect(kinds()).toEqual([]);
		expect(hook.optimisticModel).toEqual(modelTwo);
		// The newer pick is still in flight (no timer armed for it yet): an
		// unrelated frame must not settle it and its own ack still lands.
		await render({ projection: proj("test/zero") });
		expect(kinds()).toEqual([]);
		await finish(() => sent[1]?.resolve({ ok: true, detail: "queued" }));
		await render({ projection: proj("test/two") });
		expect(kinds()).toEqual(["model:projection:true"]);
	});

	it("a superseded effort pick's result is not emitted", async () => {
		await render({ projection: { ...proj("test/one"), effort: "low" } });
		await pickEffort("high");
		await pickEffort("max");
		await render({
			projection: {
				...proj("test/one"),
				effort: "low",
				settings_results: { effort: { request_id: requestIdOf(0), ok: true } },
			},
		});
		await finish(() => sent[0]?.resolve({ ok: true, detail: "queued" }));
		expect(kinds()).toEqual([]);
		expect(hook.optimisticEffort).toBe("max");
		await finish(() => sent[1]?.resolve({ ok: true, detail: "queued" }));
		await render({
			projection: {
				...proj("test/one"),
				effort: "max",
				settings_results: { effort: { request_id: requestIdOf(1), ok: true } },
			},
		});
		expect(kinds()).toEqual(["effort:result:true"]);
		expect(outcomes[0]?.effort).toBe("max");
	});

	it("an effort projection frame that confirms the pick before the ack resolves still emits ONE outcome", async () => {
		await render({ projection: { ...proj("test/one"), effort: "low" } });
		await pickEffort("high");
		await render({ projection: { ...proj("test/one"), effort: "high" } });
		expect(kinds()).toEqual(["effort:projection:true"]);
		await finish(() => sent[0]?.resolve({ ok: true, detail: "effort: high" }));
		expect(kinds()).toEqual(["effort:projection:true"]);
		await wait(60);
		expect(kinds()).toEqual(["effort:projection:true"]);
	});
});
