/**
 * Which model Home shows once a chat exists: the one the chat runs, read from its
 * list row, never the pick for the next start and never another chat's.
 *
 * `home.tsx` renders no box in Node, so the switch is driven through the REAL
 * `useHomeModel` beside the REAL reading, over a list the test plays the computer
 * for; the wiring is read as source at the end.
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ModelEntry } from "@/contracts";
import { homeRunSettings } from "@/features/home/home-run-settings";
import { defaultEffortFor, effortOffer } from "@/features/home/picker-model";
import { useHomeModel } from "@/features/home/use-home-model";
import { type RelayEndpoints, RelayError } from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const entry = (
	provider: string,
	model_id: string,
	label: string,
	efforts?: string[],
): ModelEntry => ({
	selector: `${provider}/${model_id}`,
	provider,
	model_id,
	name: model_id,
	label,
	connected: true,
	...(efforts === undefined ? {} : { efforts }),
});
const mock = entry("test", "mock", "QA Mock", ["low", "medium", "high"]);
const alpha = entry("test", "alpha", "QA Alpha", ["low", "medium", "high"]);
const beta = entry("test", "beta", "QA Beta", []);
const gamma = entry("test", "gamma", "QA Gamma", ["low"]);
const models = [mock, alpha, beta, gamma];
const catalogueDefault = { ...mock, effort: "medium" };

type Input = Parameters<typeof homeRunSettings>[0];
const read = (over: Partial<Input> = {}) => {
	const chosenModel = over.chosenModel ?? null;
	const known = { models, catalogueDefault, ...over };
	return homeRunSettings({
		sessionId: null,
		sessions: [],
		connected: true,
		modelsRead: "ready",
		chosenModel,
		chosenEffort: null,
		offer: effortOffer({ supported: true, chosenModel, ...known }),
		defaultEffort: defaultEffortFor(chosenModel, known.catalogueDefault),
		...known,
	});
};
const row = (session_id: string, model_label: string, effort?: string) => ({
	session_id,
	model_label,
	effort,
});
const text = (chip: ReturnType<typeof read>["chips"]["effort"]) =>
	chip === null || chip.kind === "loading" ? (chip?.kind ?? null) : chip.text;
/** Everything Home shows about the model, as one value. */
const shown = (settings: ReturnType<typeof read>) => ({
	label: text(settings.chips.model),
	ticks: settings.rows.flatMap((item) =>
		item.selected
			? [item.kind === "model" ? item.model.selector : "default"]
			: [],
	),
	dot: settings.custom,
});
const MOCK = { label: "QA Mock", ticks: ["test/mock"], dot: false };
const ALPHA = { label: "QA Alpha", ticks: ["test/alpha"], dot: true };
const BETA = { label: "QA Beta", ticks: ["test/beta"], dot: true };

describe("before the chat exists", () => {
	it("shows the reader's pick, else the computer's default", () => {
		expect(shown(read())).toEqual(MOCK);
		expect(shown(read({ chosenModel: alpha }))).toEqual(ALPHA);
		expect(shown(read({ chosenEffort: "high" }))).toEqual({
			...MOCK,
			dot: true,
		});
	});
	it("ignores the list, whatever other chats run", () => {
		expect(shown(read({ sessions: [row("a", "test/beta")] }))).toEqual(MOCK);
	});
});

describe("once the chat exists", () => {
	it("shows the running model over the pick for the start", () => {
		const sessions = [row("a", "test/beta")];
		expect(shown(read({ sessionId: "a", sessions }))).toEqual(BETA);
		expect(
			shown(read({ sessionId: "a", sessions, chosenModel: alpha })),
		).toEqual(BETA);
	});
	it("has no dot on the computer's default, whatever was picked for the start", () => {
		expect(
			shown(
				read({
					sessionId: "a",
					sessions: [row("a", "test/mock", "medium")],
					chosenModel: alpha,
					chosenEffort: "high",
				}),
			),
		).toEqual(MOCK);
	});
	it("shows the running effort, and dots one that is not the default's", () => {
		const settings = read({
			sessionId: "a",
			sessions: [row("a", "test/mock", "high")],
			chosenEffort: "low",
		});
		expect(text(settings.chips.effort)).toBe("High");
		expect(settings.effort).toEqual({
			offer: { kind: "ladder", rungs: ["low", "medium", "high"], exact: true },
			chosen: "high",
			defaultEffort: "medium",
		});
		expect(settings.custom).toBe(true);
	});
	it("claims no effort the chat did not report", () => {
		const settings = read({
			sessionId: "a",
			sessions: [row("a", "test/mock")],
			chosenEffort: "low",
		});
		expect(settings.chips.effort).toBeNull();
		expect(settings.effort).toBeNull();
		expect(settings.custom).toBe(false);
	});
	it("names no model until the chat's own row says one", () => {
		const base = { sessionId: "a", chosenModel: alpha };
		const waiting = read({ ...base, sessions: [row("b", "test/beta")] });
		expect(shown(waiting)).toEqual({ label: "loading", ticks: [], dot: false });
		const blank = read({ ...base, sessions: [row("a", "")] });
		expect(shown(blank)).toEqual({ label: "\u2014", ticks: [], dot: false });
	});
	it("names a model the catalogue does not list, and ticks nothing for it", () => {
		const other = entry("other", "lab/one", "Lab One");
		const settings = read({
			sessionId: "a",
			sessions: [row("a", "lab/one", "xhigh")],
			models: [...models, other],
		});
		expect(shown(settings).ticks).toEqual([]);
		expect(settings.effort?.offer).toEqual({
			kind: "ladder",
			rungs: ["xhigh"],
			exact: true,
		});
		expect(settings.effort?.defaultEffort).toBeNull();
		expect(
			shown(read({ sessionId: "a", sessions: [row("a", "test/gone")] })),
		).toEqual({ label: "gone", ticks: [], dot: true });
	});
	it("makes no claim against a default the computer never named", () => {
		expect(
			read({
				sessionId: "a",
				sessions: [row("a", "test/beta")],
				catalogueDefault: undefined,
			}).custom,
		).toBe(false);
	});
});

describe("a switch moves the label only once the chat runs the new model", () => {
	type Pending = {
		sessionId: string;
		resolve: (value: unknown) => void;
		reject: (error: unknown) => void;
	};
	let chatA: typeof chat;
	let chatB: typeof chat;
	let dom: DomShim;
	let root: ReturnType<typeof createRoot>;
	let open: Pending[];
	let chat: { coordinator: object; sessionId: string };
	let sessions: ReturnType<typeof row>[];
	let model: ReturnType<typeof useHomeModel>;
	let settings: ReturnType<typeof read>;

	const client = {
		command: (sessionId: string) =>
			new Promise((resolve, reject) => {
				open.push({ sessionId, resolve, reject });
			}),
	} as unknown as RelayEndpoints;
	function Host(props: { chat: typeof chat; sessions: typeof sessions }) {
		model = useHomeModel({
			...props.chat,
			route: "computer-1",
			client,
			focused: true,
			draft: "",
			setDraft: () => undefined,
			unavailable: "unavailable",
			announce: () => undefined,
		});
		// The pick for a start, which outlives it and which neither chat runs.
		settings = read({
			sessionId: props.chat.sessionId,
			sessions: props.sessions,
			chosenModel: gamma,
		});
		return null;
	}
	const show = (next: typeof chat) => {
		chat = next;
		return act(async () =>
			root.render(createElement(Host, { chat, sessions })),
		);
	};
	/** The computer's list frame: the row now names what the chat runs. */
	const frame = (id: string, label: string) => {
		sessions = sessions.map((item) =>
			item.session_id === id ? row(id, label) : item,
		);
		return show(chat);
	};
	const settle = (run: () => void) =>
		act(async () => {
			run();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	const pick = async (next: ModelEntry) => {
		await act(async () => model.openPicker());
		expect(model.switching).toBe(true);
		await settle(() => model.pick(next));
	};

	beforeEach(async () => {
		// Fresh each time: a chat's coordinator also keys its command queue.
		chatA = { coordinator: {}, sessionId: "a" };
		chatB = { coordinator: {}, sessionId: "b" };
		open = [];
		sessions = [row("a", "test/alpha"), row("b", "test/mock")];
		dom = installDomShim();
		root = createRoot(dom.container as Element);
		await show(chatA);
	});
	afterEach(async () => {
		await act(async () => root.unmount());
		dom.dispose();
	});

	it("keeps the old model while the pick is pending, then follows the chat", async () => {
		await pick(beta);
		expect(open).toHaveLength(1);
		expect(shown(settings)).toEqual(ALPHA);
		await settle(() => open[0]?.resolve({ ok: true, detail: "model: beta" }));
		await frame("a", "test/beta");
		expect(shown(settings)).toEqual(BETA);
	});
	it("keeps the old model after a refusal or a lost request", async () => {
		await pick(beta);
		await settle(() =>
			open[0]?.resolve({ ok: true, refused: true, detail: "no" }),
		);
		expect(model.error).toBe("no");
		expect(shown(settings)).toEqual(ALPHA);
		await settle(() => model.pick(beta));
		await settle(() => open[1]?.reject(new RelayError("transport", "lost")));
		expect(shown(settings)).toEqual(ALPHA);
	});
	it("never shows one chat's model on another, though its reply lands there", async () => {
		await pick(beta);
		await show(chatB);
		expect(shown(settings)).toEqual(MOCK);
		await settle(() => open[0]?.resolve({ ok: true, detail: "model: beta" }));
		expect(shown(settings)).toEqual(MOCK);
		await frame("a", "test/beta");
		expect(shown(settings)).toEqual(MOCK);
		await show(chatA);
		expect(shown(settings)).toEqual(BETA);
		await show(chatB);
		expect(shown(settings)).toEqual(MOCK);
	});
});

const RUN_SETTINGS_INPUT =
	/homeRunSettings\(\{\s*sessionId: startup\.snapshot\.sessionId,\s*sessions: rawSessions,/;
const CONTROL_WIRING =
	/modelChip=\{chips\.model\}\s*effortChip=\{chips\.effort\}\s*onOpenRunSettings=\{modelSwitch\.openPicker\}\s*runSettingsCustom=\{runSettings\.custom\}/;
const SHEET_VISIBLE = /visible=\{modelSwitch\.pickerOpen\}/;
const SHEET_ROWS = /rows: runSettings\.rows,/;

describe("Home's wiring", () => {
	it("feeds the control and the sheet from the one reading, and opens the switching sheet", () => {
		const home = readFileSync(new URL("./home.tsx", import.meta.url), "utf8");
		expect(home).toMatch(RUN_SETTINGS_INPUT);
		expect(home).toMatch(CONTROL_WIRING);
		expect(home).toMatch(SHEET_VISIBLE);
		expect(home).toMatch(SHEET_ROWS);
		// No second derivation of the running model beside that reading.
		expect(home).not.toContain("model_label");
	});
});
