import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ModelEntry } from "@/contracts";
import { MODEL_SEARCH_THRESHOLD } from "@/features/home/picker-search-threshold";
import type { RelayEndpoints } from "@/relay";
import { installDomShim } from "@/testing/dom-shim";
import { CONTROL, effortRungId, modelOptionId, SURFACE } from "@/ui/a11y";

/**
 * The session's run-settings sheet, as DRAWN (issue #325): ONE sheet that the
 * composer's model-and-effort control opens, holding the model list and the
 * effort rungs that used to be two sheets behind two clipped chips.
 *
 * Same Node convention as `checkpoint-rail.test.tsx`: `renderToStaticMarkup`
 * with leaf stubs that keep `testID`, the accessible name and `disabled` in the
 * markup, so the assertions read the sheet's own branching.
 */

type Props = Record<string, unknown> & { children?: unknown };
let pressedRow: string | undefined;
let mounted:
	| {
			rows: Map<string, Props>;
			texts: Set<string>;
			sheet?: Props;
			modelSection?: Props;
			search?: Props;
			alert?: ReactNode;
	  }
	| undefined;
const kids = (props: Props): ReactNode =>
	typeof props.children === "function"
		? (props.children as (s: { pressed: boolean }) => ReactNode)({
				pressed: pressedRow !== undefined && props.testID === pressedRow,
			})
		: (props.children as ReactNode);

vi.mock("react-native", () => ({
	View: (props: Props) => {
		if (mounted) {
			if (props.testID === SURFACE.modelSheet) mounted.modelSection = props;
			return createElement("div", null, kids(props));
		}
		return createElement(
			"div",
			{
				"data-testid": props.testID as string | undefined,
				className: props.className as string | undefined,
			},
			kids(props),
		);
	},
	Text: (props: Props) => {
		if (mounted && typeof props.children === "string")
			mounted.texts.add(props.children);
		return createElement(
			"span",
			props.dir ? { dir: props.dir as string } : null,
			kids(props),
		);
	},
	Pressable: (props: Props) => {
		if (mounted) {
			if (typeof props.testID === "string")
				mounted.rows.set(props.testID, props);
			return createElement("div", null, kids(props));
		}
		return createElement(
			"button",
			{
				type: "button",
				"data-testid": props.testID as string | undefined,
				"aria-label": props.accessibilityLabel as string | undefined,
				disabled: props.disabled as boolean | undefined,
			},
			kids(props),
		);
	},
	ActivityIndicator: () => null,
	ScrollView: (props: Props) => createElement("div", null, kids(props)),
	/* `@/ui/direction` reads it at import; the web branch emits `dir`. */
	Platform: {
		OS: "web",
		select: (o: Record<string, unknown>) => o.web ?? o.default,
	},
}));
const sheet = (props: Props) => {
	if (mounted) {
		mounted.sheet = props;
		mounted.rows.clear();
		mounted.texts.clear();
		mounted.search = undefined;
		mounted.alert = undefined;
		return props.visible
			? createElement("section", null, props.pinned as ReactNode, kids(props))
			: null;
	}
	return props.visible
		? createElement(
				"section",
				{
					"data-testid": props.testID as string,
					"data-search-enabled": typeof props.onBodyScroll === "function",
				},
				createElement("h2", null, props.title as string),
				props.pinned as ReactNode,
				kids(props),
			)
		: null;
};
vi.mock("@/ui/components", () => ({ Sheet: sheet }));
vi.mock("@/ui/components/sheet", () => ({ Sheet: sheet }));
vi.mock("@/ui/components/badge", () => ({
	Badge: (props: Props) => createElement("i", null, props.label as string),
}));
vi.mock("@/ui/components/alert", () => ({
	Alert: (props: Props) => {
		if (mounted) mounted.alert = kids(props);
		return createElement("p", null, kids(props));
	},
}));
vi.mock("@/ui/components/input", () => ({
	Input: (props: Props) => {
		if (mounted) mounted.search = props;
		return null;
	},
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#69f" }));
vi.mock("@/ui/components/button", () => ({
	Button: (props: Props) =>
		createElement(
			"button",
			{ type: "button", "data-testid": props.testID as string },
			props.label as string,
		),
}));
/* The page's direction for composed lines (`useComposedDir`): `{}` on an LTR
 *  page, `{ dir: "rtl" }` on web under Urdu. */
const page = vi.hoisted(() => ({ composed: {} as { dir?: "rtl" } }));
vi.mock("@/ui/direction", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/ui/direction")>()),
	useComposedDir: () => page.composed,
}));
vi.mock("@/ui/components/section-header", () => ({
	SectionHeader: (props: Props) =>
		createElement("h3", null, props.label as string),
}));

const { useStoredModel } = await import("../use-stored-model");
const { SessionRunSettingsSheet } = await import("./model-sheet");

const model = (id: string, label: string): ModelEntry => ({
	selector: `anthropic/${id}`,
	provider: "anthropic",
	model_id: id,
	name: id,
	label,
	connected: true,
});
const MODELS = [
	model("claude-opus-5", "Opus 5"),
	model("claude-haiku-4-5", "Haiku 4.5"),
];

type SheetProps = Parameters<typeof SessionRunSettingsSheet>[0];
const defaults: SheetProps = {
	visible: true,
	onClose: () => undefined,
	models: MODELS,
	selectedModel: "anthropic/claude-opus-5",
	selectedEffort: "high",
	model: { kind: "list" },
	effort: { kind: "ladder", rungs: ["low", "medium", "high"] },
	summary: "Opus 5 · High",
	error: null,
	onPickModel: () => undefined,
	onPickEffort: () => undefined,
};
const draw = (over: Partial<SheetProps>) =>
	renderToStaticMarkup(
		createElement(SessionRunSettingsSheet, { ...defaults, ...over }),
	);

/** The real sheet and picker hook, with the relay boundary held by hand so the
 * HTTP reply and its authoritative projection can arrive independently. */
const mountPicker = async (
	run: (picker: ReturnType<typeof pickerHarness>) => Promise<void>,
) => {
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	try {
		await run(pickerHarness(root));
	} finally {
		await act(async () => root.unmount());
		mounted = undefined;
		dom.dispose();
	}
};
const call = (handler: unknown, ...args: unknown[]) => {
	expect(handler).toBeTypeOf("function");
	(handler as (...params: unknown[]) => void)(...args);
};
const pickerHarness = (root: ReturnType<typeof createRoot>) => {
	const view: NonNullable<typeof mounted> = {
		rows: new Map(),
		texts: new Set(),
	};
	mounted = view;
	const requests: {
		body: unknown;
		resolve: () => void;
		reject: (error: Error) => void;
	}[] = [];
	const client = {
		command: (_sessionId: string, body: unknown) =>
			new Promise<void>((resolve, reject) => {
				requests.push({ body, resolve, reject });
			}),
	} as unknown as RelayEndpoints;
	function Host({ sessionId, ...props }: SheetProps & { sessionId: string }) {
		const settings = useStoredModel({
			client,
			sessionId,
			enabled: false,
			ended: false,
			pickerOpen: props.visible,
			projectedModel: props.selectedModel,
			projectedEffort: props.selectedEffort,
		});
		return createElement(SessionRunSettingsSheet, {
			...props,
			pendingPick: settings.pendingPick,
			error:
				settings.settingsError === null
					? null
					: `Could not change the ${settings.settingsError}.`,
			onPickModel: (entry) => void settings.selectModel(entry).catch(() => {}),
			onPickEffort: (effort) =>
				void settings.selectEffort(effort).catch(() => {}),
		});
	}
	return {
		view,
		requests,
		render: (over: Partial<SheetProps> & { sessionId?: string } = {}) =>
			act(async () =>
				root.render(
					createElement(Host, { ...defaults, sessionId: "session-a", ...over }),
				),
			),
		press: (id: string) => act(async () => call(view.rows.get(id)?.onPress)),
		state: (id: string) => view.rows.get(id)?.accessibilityState,
	};
};

describe("the session's run-settings sheet (issue #325)", () => {
	it("offers the pinned search only above the shared home threshold", () => {
		const catalogue = Array.from(
			{ length: MODEL_SEARCH_THRESHOLD + 1 },
			(_, i) => model(`model-${i}`, `Model ${i}`),
		);
		expect(draw({ models: catalogue })).toContain('data-search-enabled="true"');
		expect(draw({ models: catalogue.slice(1) })).toContain(
			'data-search-enabled="false"',
		);
	});

	it.each([modelOptionId("claude-haiku-4-5"), effortRungId("low")])(
		"shows kit press feedback on %s, not on an idle row",
		(id) => {
			expect(draw({})).not.toContain("bg-sunken");
			pressedRow = id;
			try {
				expect(draw({})).toContain("bg-sunken");
			} finally {
				pressedRow = undefined;
			}
		},
	);

	it("filters the session catalogue by provider and label from the pinned field", async () => {
		await mountPicker(async ({ view, render }) => {
			const models = [
				...MODELS,
				...Array.from({ length: MODEL_SEARCH_THRESHOLD }, (_, i) =>
					model(`extra-${i}`, `Extra ${i}`),
				),
			];
			await render({ models });
			expect(view.search).toBeUndefined();
			expect(view.sheet?.onBodyScroll).toBeTypeOf("function");
			await act(async () => {
				call(view.modelSection?.onLayout, {
					nativeEvent: { layout: { y: 120 } },
				});
				call(view.sheet?.onBodyScroll, {
					y: 120,
					viewport: 300,
					content: 1200,
				});
			});
			expect(view.search?.label).toBe("Search models");
			const type = (query: string) =>
				act(async () => call(view.search?.onChangeText, query));
			await type("anthropic haiku");
			expect(
				[...view.rows.keys()].filter((id) => id.startsWith("model-option-")),
			).toEqual([modelOptionId("claude-haiku-4-5")]);
			await type("other-provider haiku");
			expect(view.rows.has(modelOptionId("claude-haiku-4-5"))).toBe(false);
			expect(view.texts).toContain("No models match");
			await render({ models, visible: false });
			await render({ models });
			expect(view.rows.has(modelOptionId("claude-haiku-4-5"))).toBe(true);
		});
	});

	it.each([
		[
			modelOptionId("claude-haiku-4-5"),
			modelOptionId("claude-opus-5"),
			{ op: "set_model", provider: "anthropic", model_id: "claude-haiku-4-5" },
			{ selectedModel: "anthropic/claude-haiku-4-5" },
		],
		[
			effortRungId("low"),
			effortRungId("high"),
			{ op: "set_effort", effort: "low" },
			{ selectedEffort: "low" },
		],
	] as const)(
		"keeps %s busy after ACK until the projection confirms",
		async (target, effective, command, projection) => {
			await mountPicker(async ({ requests, render, press, state }) => {
				await render();
				await press(target);
				expect(requests.map(({ body }) => body)).toEqual([command]);
				expect(state(target)).toMatchObject({ busy: true, selected: false });
				expect(state(effective)).toMatchObject({ selected: true });
				await act(async () => requests[0]?.resolve());
				expect(state(target)).toMatchObject({ busy: true, selected: false });
				await render(projection);
				expect(state(target)).toMatchObject({ selected: true });
				expect(state(target)).not.toMatchObject({ busy: true });
				await render();
				expect(state(target)).not.toMatchObject({ busy: true });
			});
		},
	);

	it("only the latest tap may fail in the sheet; refusal clears busy, not selection", async () => {
		await mountPicker(async ({ view, requests, render, press, state }) => {
			await render();
			await press(modelOptionId("claude-haiku-4-5"));
			await press(effortRungId("low"));
			await act(async () => requests[0]?.reject(new Error("older refusal")));
			expect(view.alert).toBeUndefined();
			expect(state(effortRungId("low"))).toMatchObject({ busy: true });
			await act(async () => requests[1]?.reject(new Error("latest refusal")));
			expect(view.alert).toBe("Could not change the effort.");
			expect(state(effortRungId("low"))).not.toMatchObject({ busy: true });
			expect(state(effortRungId("high"))).toMatchObject({ selected: true });
			await render({ visible: false });
			await render();
			expect(view.alert).toBe("Could not change the effort.");
		});
	});

	it.each(["close", "session change"])(
		"does not replay an old refusal after %s",
		async (boundary) => {
			await mountPicker(async ({ view, requests, render, press, state }) => {
				const target = modelOptionId("claude-haiku-4-5");
				await render();
				await press(target);
				if (boundary === "close") await render({ visible: false });
				await render({
					sessionId: boundary === "close" ? "session-a" : "session-b",
				});
				expect(state(target)).not.toMatchObject({ busy: true });
				await act(async () =>
					requests[0]?.reject(new Error("refusal from the old scope")),
				);
				expect(view.alert).toBeUndefined();
			});
		},
	);

	it("is one sheet: the current values, the effort rungs, then the model list (D1)", () => {
		const html = draw({});
		expect(html).toContain(`data-testid="${SURFACE.runSettingsSheet}"`);
		expect(html).toContain("<h2>Model and effort</h2>");
		/* The current values lead, so effort is never below the fold: the
		 *  model list is 1400 pt tall on a real catalogue (design D1). */
		const summary = html.indexOf(`data-testid="${SURFACE.runSettingsSummary}"`);
		const efforts = html.indexOf(`data-testid="${SURFACE.effortSheet}"`);
		const models = html.indexOf(`data-testid="${SURFACE.modelSheet}"`);
		expect(summary).toBeGreaterThan(-1);
		expect(html).toContain("Opus 5 · High");
		expect(efforts).toBeGreaterThan(summary);
		expect(models).toBeGreaterThan(efforts);
		expect(html).toContain(`data-testid="${modelOptionId("claude-opus-5")}"`);
		expect(html).toContain(
			`data-testid="${modelOptionId("claude-haiku-4-5")}"`,
		);
		for (const rung of ["low", "medium", "high"])
			expect(html).toContain(`data-testid="${effortRungId(rung)}"`);
		/* Compact: the rungs wrap side by side rather than one full row each. */
		expect(html).toContain(`data-testid="${SURFACE.effortRungs}"`);
	});

	it("labels the session's rungs in the summary's words, not the daemon's (round 2 D2)", () => {
		const html = draw({
			effort: { kind: "ladder", rungs: ["low", "high", "xhigh"] },
		});
		expect(html).toContain(`aria-label="High"`);
		expect(html).toContain(`aria-label="Extra high"`);
		expect(html).not.toContain(`aria-label="xhigh"`);
	});

	it("says, in the kit's words, that a live model has no effort setting", () => {
		const html = draw({ effort: { kind: "none" } });
		expect(html).toContain("This model has no effort setting.");
		expect(html).not.toContain(effortRungId("high"));
	});

	it("draws no effort section when the phone cannot know the effort (R5-3/Q1)", () => {
		const html = draw({ effort: { kind: "hidden" }, summary: "mock" });
		expect(html).not.toContain(`data-testid="${SURFACE.effortSheet}"`);
		expect(html).not.toContain("This model has no effort setting.");
		expect(html).not.toContain("<h3>Effort</h3>");
		expect(html).toContain(`data-testid="${SURFACE.modelSheet}"`);
	});

	it("lays the summary out on the page's base, like the headings (design D2)", () => {
		/* `Claude Opus 5 · درمیانی` starts with a Latin letter, so `dir="auto"`
		 *  gave it an LTR base on an RTL sheet. */
		page.composed = { dir: "rtl" };
		try {
			const html = draw({ summary: "Opus 5 · زیادہ" });
			expect(html).toContain('<span dir="rtl">Opus 5 · زیادہ</span>');
		} finally {
			page.composed = {};
		}
		expect(draw({})).toContain("<span>Opus 5 · High</span>");
	});

	it("shows a value that cannot change read-only, with the reason, instead of dead rows (R1)", () => {
		const html = draw({
			model: {
				kind: "locked",
				lock: {
					reason: "Resume this session to change the model",
					value: "Opus 5",
				},
			},
			effort: {
				kind: "locked",
				lock: {
					reason: "Resume this session to change the effort",
					value: "High",
				},
			},
		});
		expect(html).toContain("Resume this session to change the model");
		expect(html).toContain("<span>Opus 5</span>");
		expect(html).toContain("Resume this session to change the effort");
		expect(html).toContain("<span>High</span>");
		expect(html).not.toContain("This model has no effort setting.");
		expect(html).not.toContain(modelOptionId("claude-opus-5"));
		expect(html).not.toContain(effortRungId("high"));
	});

	it("shows a refused change INSIDE the open sheet, above both sections (R2/D2)", () => {
		const html = draw({ error: "Could not change the model." });
		const alert = html.indexOf("<p>Could not change the model.</p>");
		expect(alert).toBeGreaterThan(-1);
		expect(alert).toBeLessThan(
			html.indexOf(`data-testid="${SURFACE.effortSheet}"`),
		);
		expect(draw({})).not.toContain("<p>");
	});

	it("keys the list's loading and empty lines", () => {
		expect(draw({ models: [], loading: true })).toContain("Loading…");
		expect(draw({ models: [] })).toContain("No models available");
	});

	it("offers Retry when an ended chat's stored catalogue could not be read (PR #350)", () => {
		const html = draw({ models: [], failed: true, onRetry: () => undefined });
		expect(html).toContain(`data-testid="${CONTROL.sessionModelsRetry}"`);
		expect(html).not.toContain("No models available");
	});
});
