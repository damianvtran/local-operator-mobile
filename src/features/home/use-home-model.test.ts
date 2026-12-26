/**
 * `/model` on Home, through the REAL hook: who an outcome belongs to, and what a
 * closed sheet may and may not stop. The relay client is resolved by hand.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useHomeModel } from "@/features/home/use-home-model";
import { type RelayEndpoints, RelayError } from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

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

function Host(input: Props) {
	model = useHomeModel(input);
	return null;
}

const render = (over: Partial<Props> = {}) => {
	props = { ...props, ...over };
	return act(async () => root.render(createElement(Host, props)));
};
const finish = (run: () => void) =>
	act(async () => {
		run();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
const model1 = { provider: "test", model_id: "one" };
const model2 = { provider: "test", model_id: "two" };
const openSheet = async () => {
	await render({ draft: "/model" });
	await act(async () => {
		expect(model.send(false)).toBe(true);
	});
	expect(model.pickerOpen).toBe(true);
};

beforeEach(() => {
	open = [];
	spoken = [];
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	props = {
		coordinator: {},
		route: "computer-1",
		sessionId: "synthetic-a",
		client: {
			command: (sessionId: string, body: Record<string, unknown>) =>
				new Promise((resolve, reject) => {
					open.push({ sessionId, body, resolve, reject });
				}),
		} as unknown as RelayEndpoints,
		focused: true,
		draft: "",
		setDraft: (draft) => {
			void render({ draft });
		},
		unavailable: "unavailable",
		announce: (text) => spoken.push(text),
	};
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("closing the sheet does not cancel a submitted pick", () => {
	it("closes IMMEDIATELY before the command settles, still reports refusals on the closed sheet's error line, and clears error on next pick", async () => {
		await openSheet();
		await finish(() => model.pick(model1));
		/* Closed synchronously on the pick, while open[0] is STILL unresolved. */
		expect(open).toHaveLength(1);
		expect(model.pickerOpen).toBe(false);
		await finish(() =>
			open[0]?.resolve({ ok: true, refused: true, detail: "no such model" }),
		);
		expect(model.pickerOpen).toBe(false);
		expect(model.error).toBe("no such model");

		/* Reopen before the second pick (first pick closed the sheet): the next
		 *  pick clears `feedback` (`setFeedback(null)`) AND closes again at once. */
		await openSheet();
		expect(model.pickerOpen).toBe(true);
		await finish(() => model.pick(model2));
		expect(model.pickerOpen).toBe(false);
		expect(model.error).toBeNull();
		await finish(() =>
			open[1]?.reject(
				new RelayError("rejected", "not connected", {
					status: 422,
					serverError: "not connected",
				}),
			),
		);
		expect(model.pickerOpen).toBe(false);
		expect(model.error).toBe("not connected");
	});

	it("never lets a late ack or refusal of an earlier pick close a newly reopened sheet", async () => {
		await openSheet();
		await act(async () => {
			model.pick(model1);
		});
		expect(model.pickerOpen).toBe(false);
		/* Reader reopens the picker while the first switch is STILL in flight. */
		await openSheet();
		expect(model.pickerOpen).toBe(true);
		await finish(() =>
			open[0]?.resolve({ ok: true, refused: true, detail: "late refusal" }),
		);
		expect(model.pickerOpen).toBe(true);
		expect(model.error).toBe("late refusal");

		/* Same for a success ACK arriving after a reopen on another pick. */
		await openSheet();
		await act(async () => {
			model.pick(model2);
		});
		await openSheet();
		await finish(() => open[1]?.resolve({ ok: true, detail: "model: two" }));
		expect(model.pickerOpen).toBe(true);
		expect(model.notice).toBe("model: two");
	});

	it("still sends a pick that was waiting behind another", async () => {
		await openSheet();
		await finish(() => {
			model.pick(model1);
			model.pick(model2);
		});
		expect(open.map((sent) => sent.body.model_id)).toEqual(["one"]);
		/* Closed on the first pick without cancelling the queued second. */
		expect(model.pickerOpen).toBe(false);
		await finish(() => open[0]?.resolve({ ok: true, detail: "model: one" }));
		expect(open.map((sent) => sent.body.model_id)).toEqual(["one", "two"]);
		await finish(() => open[1]?.resolve({ ok: true, detail: "model: two" }));
		expect(model.notice).toBe("model: two");
	});
});

describe("an outcome belongs to the chat it was made in", () => {
	const typed = async () => {
		await render({ draft: "/model bad" });
		await finish(() => expect(model.send(false)).toBe(true));
		expect(open).toHaveLength(1);
	};

	it("is shown after the draft changed and Home was left, without clearing the new draft", async () => {
		await typed();
		await render({ draft: "next message", focused: false });
		await finish(() =>
			open[0]?.reject(new RelayError("transport", "fetch failed")),
		);
		await render({ focused: true });
		expect(model.error).toBe("The relay could not be reached.");
		expect(props.draft).toBe("next message");
	});

	it("survives the same chat's route reopening", async () => {
		const { coordinator } = props;
		await typed();
		await render({ coordinator: null, draft: "" });
		await finish(() =>
			open[0]?.resolve({ ok: true, refused: true, detail: "refused" }),
		);
		expect(model.error).toBeNull();
		await render({ coordinator, draft: "/model bad" });
		expect(model.error).toBe("refused");
	});

	it("never reaches another chat, its draft or its own outcome", async () => {
		await typed();
		await render({
			coordinator: {},
			sessionId: "synthetic-b",
			draft: "/model bad",
		});
		await finish(() => open[0]?.resolve({ ok: true, detail: "old result" }));
		expect(model.notice).toBeNull();
		expect(model.error).toBeNull();
		expect(props.draft).toBe("/model bad");
	});

	it("sends nothing from a press made in the previous chat", async () => {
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
		expect(open[0]?.body).toMatchObject({ op: "set_model", model_id: "one" });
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

describe("a pick's outcome is spoken", () => {
	const rejected = new RelayError("rejected", "not connected", {
		status: 422,
		serverError: "not connected",
	});
	const pick = async () => {
		await openSheet();
		await finish(() => model.pick(model1));
		expect(spoken).toEqual([]);
	};
	it.each<[string, (sent: Pending | undefined) => void, string[]]>([
		[
			"a confirmed switch",
			(sent) => sent?.resolve({ ok: true, detail: "model: one" }),
			["model: one"],
		],
		[
			"a refusal",
			(sent) => sent?.resolve({ ok: true, refused: true, detail: "no" }),
			["no"],
		],
		["an HTTP refusal", (sent) => sent?.reject(rejected), ["not connected"]],
		[
			"nothing for a lost request, whose result is unknown",
			(sent) => sent?.reject(new RelayError("transport", "lost")),
			[],
		],
	])("says %s", async (_name, settle, expected) => {
		await pick();
		await finish(() => settle(open[0]));
		expect(spoken).toEqual(expected);
	});
	it("says nothing once another chat, or another screen, is in front", async () => {
		await pick();
		await render({ focused: false });
		await finish(() => open[0]?.resolve({ ok: true, detail: "model: one" }));
		expect(spoken).toEqual([]);
		await render({ focused: true });
		await finish(() => model.pick(model2));
		await render({ coordinator: {}, sessionId: "synthetic-b" });
		await finish(() => open[1]?.reject(rejected));
		expect(spoken).toEqual([]);
	});
});
