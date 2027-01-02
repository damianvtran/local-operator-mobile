/**
 * `/model` on Home, through the REAL hook: the deferred-settings contract, the
 * optimistic pending state, the outcomes it may report and who they belong to.
 *
 * Home's adopted session speaks the SAME contract as the session screen
 * (`features/session/live-settings.ts`): `set_model` with `defer_ok: true` +
 * `request_id`, an outcome taken ONLY from the runtime (`settings_results.model`
 * for that id, or the projection showing the requested model), and never from
 * the ack's `detail` (a read-back that reads the same on a refusal).
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ModelEntry } from "@/contracts";
import { useHomeModel } from "@/features/home/use-home-model";
import { type RelayEndpoints, RelayError } from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

type Projection = NonNullable<Parameters<typeof useHomeModel>[0]["projection"]>;
type Props = Parameters<typeof useHomeModel>[0];
type Pending = {
	sessionId: string;
	body: Record<string, unknown>;
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
};

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let props: Props;
let open: Pending[];
let model: ReturnType<typeof useHomeModel>;
let spoken: string[];
let projection: Projection | null;

function Host(input: Props) {
	model = useHomeModel(input);
	return null;
}

const render = (over: Partial<Props> = {}) => {
	props = { ...props, ...over };
	return act(async () => root.render(createElement(Host, props)));
};
const showProjection = (next: Projection | null) => {
	projection = next;
	return render({ projection });
};
const finish = (run: () => void) =>
	act(async () => {
		run();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
const wait = (ms: number) =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
const entry = (model_id: string, label: string): ModelEntry => ({
	selector: `test/${model_id}`,
	provider: "test",
	model_id,
	name: label,
	label,
	connected: true,
});
const model1 = entry("one", "One");
const model2 = entry("two", "Two");
const proj = (
	selector: string,
	extra: Partial<Projection> = {},
): Projection => ({
	model_selector: selector,
	model_label: selector,
	effort: "",
	...extra,
});
const openSheet = async () => {
	await render({ draft: "/model" });
	await act(async () => {
		expect(model.send(false)).toBe(true);
	});
	expect(model.pickerOpen).toBe(true);
};
const requestIdOf = (index: number) => String(open[index]?.body.request_id);
const pick = async (next: ModelEntry) => {
	await openSheet();
	await finish(() => model.pick(next));
};

beforeEach(() => {
	open = [];
	spoken = [];
	projection = proj("test/zero");
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	props = {
		coordinator: {},
		route: "computer-1",
		sessionId: "synthetic-a",
		client: {
			command: (
				sessionId: string,
				body: Record<string, unknown>,
				options?: Parameters<RelayEndpoints["command"]>[2],
			) =>
				new Promise((resolve, reject) => {
					options?.beforeDispatch?.();
					open.push({ sessionId, body, resolve, reject });
				}),
		} as unknown as RelayEndpoints,
		focused: true,
		draft: "",
		setDraft: (draft) => {
			void render({ draft });
		},
		unavailable: "unavailable",
		announce: (text) => {
			spoken.push(text);
		},
		projection,
		confirmWindowMs: 30,
	};
});

afterEach(async () => {
	// Settle every pending fake command: the per-session command chain is
	// module-level, so a promise left unresolved would hold the next test's
	// commands for the same synthetic session behind it.
	for (const sent of open.splice(0))
		sent.resolve({ ok: true, detail: "queued" });
	await act(async () => root.unmount());
	dom.dispose();
});

describe("a pick on the adopted chat speaks the deferred-settings contract", () => {
	it("closes the sheet at once, sends defer_ok + request_id, and stays PENDING — no notice — until the runtime confirms", async () => {
		await pick(model1);
		expect(open).toHaveLength(1);
		expect(open[0]?.body).toEqual({
			op: "set_model",
			provider: "test",
			model_id: "one",
			defer_ok: true,
			request_id: expect.any(String),
		});
		expect(model.pickerOpen).toBe(false);
		// Optimistic selection is visible immediately; nothing is claimed yet.
		expect(model.optimisticModel).toEqual(model1);
		expect(model.modelPending).toBe(true);
		expect(model.error).toBeNull();
		// A queued ack is pending, not a success notice.
		await finish(() => open[0]?.resolve({ ok: true, detail: "queued" }));
		expect(model.modelPending).toBe(true);
		expect(model.optimisticModel).toEqual(model1);
		expect(spoken).toEqual([]);
		// Only the runtime's identified result for THIS request confirms it.
		await showProjection(
			proj("test/one", {
				settings_results: {
					model: { request_id: requestIdOf(0), ok: true },
				},
			}),
		);
		expect(model.optimisticModel).toBeNull();
		expect(model.modelPending).toBe(false);
		expect(model.error).toBeNull();
		expect("notice" in model).toBe(false);
		expect(model.error).toBeNull();
		// Spoken confirmation only (screen reader), never a drawn success banner.
		expect(spoken).toEqual(["Model, One"]);
	});

	it("reports the runtime's sentence on ok:false, with no green notice", async () => {
		await pick(model1);
		const requestId = requestIdOf(0);
		await finish(() => open[0]?.resolve({ ok: true, detail: "queued" }));
		await showProjection(
			proj("test/zero", {
				settings_results: {
					model: {
						request_id: requestId,
						ok: false,
						code: "model_unavailable",
						message: "Provider offline",
					},
				},
			}),
		);
		expect(model.error).toBe("Provider offline");
		expect(model.optimisticModel).toBeNull();
		expect(spoken).toEqual(["Provider offline"]);
	});

	it("ignores another request's result and a mere read-back ('model: one') ack", async () => {
		await pick(model1);
		await finish(() => open[0]?.resolve({ ok: true, detail: "model: zero" }));
		// Synchronous ack whose detail names ANOTHER model: still pending, no notice.
		expect(model.error).toBeNull();
		expect(model.modelPending).toBe(true);
		await showProjection(
			proj("test/zero", {
				settings_results: {
					model: {
						request_id: "00000000-0000-0000-0000-000000000000",
						ok: true,
					},
				},
			}),
		);
		expect(model.modelPending).toBe(true);
	});

	it("an HTTP refusal surfaces its sentence on the error line, reverts, and announces only a definite refusal", async () => {
		await pick(model1);
		await finish(() =>
			open[0]?.reject(
				new RelayError("rejected", "not connected", {
					status: 422,
					serverError: "not connected",
				}),
			),
		);
		expect(model.error).toBe("not connected");
		expect(model.optimisticModel).toBeNull();
		expect(spoken).toEqual(["not connected"]);

		await openSheet();
		await finish(() => model.pick(model2));
		await finish(() =>
			open[1]?.reject(new RelayError("transport", "fetch failed")),
		);
		// A lost request is not a refusal: error line yes, spoken no.
		expect(model.error).not.toBeNull();
		expect(spoken).toEqual(["not connected"]);
	});

	it("TUI-hosted fallback: a synchronous ack is confirmed ONLY by the projection showing the picked model", async () => {
		await pick(model1);
		// The TUI-hosted owner answers with the read-back whether it switched or not.
		await finish(() => open[0]?.resolve({ ok: true, detail: "model: one" }));
		expect(model.modelPending).toBe(true);
		// The projection moves to the requested selector → confirmed.
		await showProjection(proj("test/one", {}));
		expect(model.optimisticModel).toBeNull();
		expect(model.error).toBeNull();
		expect("notice" in model).toBe(false);
		expect(model.error).toBeNull();
	});

	it("a synchronous ack whose selector never moves times out as an error and reverts — never green", async () => {
		await pick(model1);
		await finish(() => open[0]?.resolve({ ok: true, detail: "model: one" }));
		// Unrelated frames leave the selector on the old model.
		await showProjection(proj("test/zero", {}));
		await wait(60);
		expect(model.error).toBe("unavailable");
		expect(model.optimisticModel).toBeNull();
		expect(model.modelPending).toBe(false);
	});

	it.each([false, true])(
		"uses the adopted Home POST boundary for a legacy reversal (post-POST A=%s)",
		async (fresh) => {
			await render({ confirmWindowMs: 120 });
			await showProjection(proj(model1.selector, { version: 1 }));
			await finish(() => model.pick(model2));
			await finish(() => model.pick(model1));
			expect(open.map(({ body }) => body.model_id)).toEqual(["two"]);
			await showProjection(proj(model1.selector, { version: 2 }));
			await finish(() =>
				open[0]?.resolve({ ok: true, detail: "model: test/two" }),
			);
			expect(open.map(({ body }) => body.model_id)).toEqual(["two", "one"]);
			if (fresh) await showProjection(proj(model1.selector, { version: 3 }));
			await finish(() =>
				open[1]?.resolve({
					ok: true,
					detail: fresh ? "model: test/one" : "model: test/two",
				}),
			);
			await wait(170);
			expect(model.modelPending).toBe(false);
			expect(model.error).toBe(fresh ? null : "unavailable");
		},
	);

	it("the projection moving to the requested model confirms even a queued switch (no settings_results needed)", async () => {
		await pick(model2);
		await finish(() => open[0]?.resolve({ ok: true, detail: "queued" }));
		expect(model.modelPending).toBe(true);
		await showProjection(proj("test/two", {}));
		expect(model.modelPending).toBe(false);
		expect(model.error).toBeNull();
		expect("notice" in model).toBe(false);
	});
});

describe("a pick is never dropped silently", () => {
	it("reports the unavailable line when there is no session yet or no transport", async () => {
		await render({ sessionId: null });
		await finish(() => model.pick(model1));
		expect(open).toHaveLength(0);
		expect(model.error).toBe("unavailable");
		await render({ sessionId: "synthetic-a", client: null, draft: "" });
		await finish(() => model.pick(model1));
		expect(open).toHaveLength(0);
		expect(model.error).toBe("unavailable");
	});

	it("still sends when Home's focus flag flickers, and refuses a disconnected row with feedback", async () => {
		await render({ focused: false });
		await finish(() => model.pick(model1));
		expect(open).toHaveLength(1);
		expect(open[0]?.body).toMatchObject({
			op: "set_model",
			model_id: "one",
			defer_ok: true,
		});
		await render({ focused: true });
		await finish(() => model.pick({ ...model2, connected: false }));
		expect(open).toHaveLength(1);
		expect(model.error).toBe("unavailable");
	});

	it("ignores a press made in a chat that is no longer on screen", async () => {
		await render();
		const stale = model;
		await render({ coordinator: {}, sessionId: "synthetic-b" });
		await finish(() => stale.pick(model1));
		expect(open).toHaveLength(0);
	});
});

describe("a late reply never touches a newer pick or a reopened sheet", () => {
	it("closes IMMEDIATELY before the command settles, and clears the error on the next pick", async () => {
		await pick(model1);
		expect(open).toHaveLength(1);
		expect(model.pickerOpen).toBe(false);
		await finish(() =>
			open[0]?.resolve({ ok: true, refused: true, detail: "no such model" }),
		);
		// A `refused` ack is a pre-admission refusal with no settings result: the
		// lane treats the ack as settled and waits for the projection; the
		// projection cannot confirm "one", so the timeout reverts with the error.
		await wait(60);
		expect(model.error).toBe("unavailable");

		await openSheet();
		expect(model.pickerOpen).toBe(true);
		await finish(() => model.pick(model2));
		expect(model.pickerOpen).toBe(false);
		expect(model.error).toBeNull();
	});

	it("never lets a late reply of an earlier pick close a newly reopened sheet", async () => {
		await pick(model1);
		expect(model.pickerOpen).toBe(false);
		await openSheet();
		expect(model.pickerOpen).toBe(true);
		await finish(() =>
			open[0]?.resolve({ ok: true, refused: true, detail: "late refusal" }),
		);
		// The sheet stays open; a late outcome never closes it.
		expect(model.pickerOpen).toBe(true);
	});

	it("still sends a pick that was waiting behind another", async () => {
		await openSheet();
		await finish(() => {
			model.pick(model1);
			model.pick(model2);
		});
		expect(open.map((sent) => sent.body.model_id)).toEqual(["one"]);
		expect(model.pickerOpen).toBe(false);
		await finish(() => open[0]?.resolve({ ok: true, detail: "queued" }));
		expect(open.map((sent) => sent.body.model_id)).toEqual(["one", "two"]);
		// The newer pick owns the optimistic selection.
		expect(model.optimisticModel).toEqual(model2);
		await openSheet();
		await finish(() => open[1]?.resolve({ ok: true, detail: "queued" }));
		await showProjection(
			proj("test/two", {
				settings_results: {
					model: { request_id: requestIdOf(1), ok: true },
				},
			}),
		);
		expect(model.error).toBeNull();
		expect("notice" in model).toBe(false);
	});
});

describe("an outcome belongs to the chat it was made in", () => {
	it("never reaches another chat, its draft or its own outcome", async () => {
		await pick(model1);
		await render({
			coordinator: {},
			sessionId: "synthetic-b",
			draft: "next message",
		});
		await finish(() => open[0]?.resolve({ ok: true, detail: "model: one" }));
		expect(model.error).toBeNull();
		expect(props.draft).toBe("next message");
	});

	it("is shown after the draft changed and Home was left, without clearing the new draft", async () => {
		await pick(model1);
		await render({ draft: "next message", focused: false });
		await finish(() =>
			open[0]?.reject(new RelayError("transport", "fetch failed")),
		);
		await render({ focused: true });
		expect(model.error).toBe("The relay could not be reached.");
		expect(props.draft).toBe("next message");
	});

	it("sends nothing from a `/model` draft made in the previous chat", async () => {
		await render({ draft: "/model bad" });
		const stale = model;
		await render({ coordinator: {}, sessionId: "synthetic-b" });
		await finish(() => expect(stale.send(false)).toBe(true));
		expect(open).toHaveLength(0);
	});
});

describe("the sheet follows its chat", () => {
	it("stays open through adoption, then switches the new session", async () => {
		await render({ sessionId: null });
		await openSheet();
		expect(model.switching).toBe(false);
		await render({ sessionId: "synthetic-new" });
		expect(model.switching).toBe(true);
		await finish(() => model.pick(model1));
		expect(open[0]?.sessionId).toBe("synthetic-new");
	});

	it("keeps a sheet opened before draft storage, and drops it for a new chat", async () => {
		await render({ coordinator: null, sessionId: null });
		await openSheet();
		await render({ coordinator: {} });
		expect(model.pickerOpen).toBe(true);
		await render({ coordinator: {} });
		expect(model.pickerOpen).toBe(false);
	});
});

describe("the run-settings control opens the same sheet", () => {
	it("switches the running chat, and edits the start before there is one", async () => {
		await render();
		await act(async () => model.openPicker());
		expect(model.switching).toBe(true);
		await finish(() => model.pick(model1));
		expect(open[0]?.body).toMatchObject({
			op: "set_model",
			model_id: "one",
			defer_ok: true,
		});
		expect(model.pickerOpen).toBe(false);
		await render({ coordinator: {}, sessionId: null });
		expect(model.pickerOpen).toBe(false);
		await act(async () => model.openPicker());
		expect(model.pickerOpen).toBe(true);
		expect(model.switching).toBe(false);
	});
	it("ignores a press made in the previous chat", async () => {
		await render();
		const stale = model;
		await render({ coordinator: {}, sessionId: "synthetic-b" });
		await act(async () => model.openPicker());
		await act(async () => stale.openPicker());
		expect(model.pickerOpen).toBe(true);
	});
});
