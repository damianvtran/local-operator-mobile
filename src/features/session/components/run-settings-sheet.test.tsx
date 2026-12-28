import { act, createElement, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ModelEntry } from "@/contracts";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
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
const kids = (props: Props): ReactNode =>
	typeof props.children === "function"
		? (props.children as (s: { pressed: boolean }) => ReactNode)({
				pressed: false,
			})
		: (props.children as ReactNode);

const presses = vi.hoisted(() => new Map<string, () => void>());
const checkedRungs = vi.hoisted(() => new Map<string, boolean>());
const ledger = vi.hoisted(() => ({
	remembered: [] as string[],
	recents: [] as { selector: string; count: number; lastUsedAt: number }[],
}));
const haptics = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("@/lib/haptics", () => ({
	haptic: (kind: string) => {
		haptics.calls.push(kind);
	},
}));

vi.mock("react-native", () => ({
	View: (props: Props) =>
		createElement(
			"div",
			{ "data-testid": props.testID as string | undefined },
			kids(props),
		),
	Text: (props: Props) =>
		createElement(
			"span",
			{ dir: props.dir as string | undefined },
			kids(props),
		),
	Pressable: (props: Props) => {
		if (typeof props.testID === "string") {
			presses.set(props.testID, props.onPress as () => void);
			if (typeof props["aria-checked"] === "boolean")
				checkedRungs.set(props.testID, props["aria-checked"]);
		}
		return createElement(
			"button",
			{
				type: "button",
				"data-testid": props.testID as string | undefined,
				"aria-label": props.accessibilityLabel as string | undefined,
				"aria-busy": props["aria-busy"] === true ? "true" : undefined,
				disabled: props.disabled as boolean | undefined,
			},
			kids(props),
		);
	},
	ActivityIndicator: () => null,
	ScrollView: (props: Props) => createElement("div", null, kids(props)),
	SectionList: (props: Props) => {
		const sections =
			(props.sections as { title: string; data: unknown[] }[]) ?? [];
		const renderItem = props.renderItem as (info: {
			item: unknown;
			index: number;
			section: unknown;
		}) => ReactNode;
		const renderSectionHeader = props.renderSectionHeader as
			| ((info: { section: unknown }) => ReactNode)
			| undefined;
		const slot = (value: unknown): ReactNode => {
			if (value === null || value === undefined) return null;
			if (typeof value === "function")
				return createElement(value as () => ReactNode);
			return value as ReactNode;
		};
		return createElement(
			"div",
			{ "data-sticky": String(props.stickySectionHeadersEnabled) },
			slot(props.ListHeaderComponent),
			sections.map((section, si) =>
				createElement(
					"div",
					{ key: `${section.title}-${si}` },
					renderSectionHeader ? renderSectionHeader({ section }) : null,
					section.data.map((item, index) =>
						createElement(
							"div",
							{ key: index },
							renderItem({ item, index, section }),
						),
					),
				),
			),
			slot(props.ListFooterComponent),
		);
	},
	/* `@/ui/direction` reads it at import; the web branch emits `dir`. */
	Platform: {
		OS: "web",
		select: (o: Record<string, unknown>) => o.web ?? o.default,
	},
}));
/* During exit `Sheet` keeps its body mounted (`onHidden` has not fired yet);
 * the stub keeps rendering children and exposes `data-visible` so a mounted
 * test can read the rungs on screen throughout `visible === false`. */
const sheet = (props: Props) =>
	createElement(
		"section",
		{
			"data-testid": props.testID as string,
			"data-visible": props.visible === true ? "true" : "false",
			"data-pinned-top-fade":
				props.pinnedTopFade === undefined
					? undefined
					: String(props.pinnedTopFade),
		},
		createElement("h2", null, props.title as string),
		props.pinned as ReactNode,
		kids(props),
	);
vi.mock("@/ui/components", () => ({ Sheet: sheet }));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#000000" }));
vi.mock("@/ui/components/sheet", () => ({ Sheet: sheet }));
vi.mock("@/ui/components/badge", () => ({
	Badge: (props: Props) => createElement("i", null, props.label as string),
}));
vi.mock("@/ui/components/alert", () => ({
	Alert: (props: Props) => createElement("p", null, kids(props)),
}));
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
vi.mock("@/ui/components/input", () => ({
	Input: (props: Props) =>
		createElement("input", {
			type: "text",
			"data-testid": props.testID as string | undefined,
			"aria-label": props.label as string | undefined,
			"data-hide-label": props.hideLabel ? "true" : undefined,
			placeholder: props.placeholder as string | undefined,
			value: props.value as string | undefined,
		}),
}));

/* The frecency ledger reaches device storage; capture the recording call so
 *  the pick behaviour can be asserted without a native store. */
vi.mock("@/features/session/model-recents", async (importOriginal) => ({
	...((await importOriginal()) as typeof import("@/features/session/model-recents")),
	rememberModelSelection: async (selector: string) => {
		ledger.remembered.push(selector);
	},
	useModelRecents: () => ledger.recents,
}));

/* `installDomShim` nodes are bare stubs; rich JSX props (`dir`, `disabled`,
 * `aria-*`) make react-dom call `removeAttribute`/`getAttribute` on them. */
const withDomAttributes = (dom: DomShim) => {
	const doc = (
		dom.container as {
			ownerDocument: { createElement: (tag: string) => unknown };
		}
	).ownerDocument;
	const baseCreate = doc.createElement.bind(doc);
	doc.createElement = (tag: string) => {
		const node = baseCreate(tag) as Record<string, unknown>;
		node.removeAttribute = () => undefined;
		node.getAttribute = () => null;
		node.hasAttribute = () => false;
		node.setAttribute = () => undefined;
		return node;
	};
};

const { ModelOptionRow, ModelSheet, SessionRunSettingsSheet } = await import(
	"./model-sheet"
);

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

const draw = (over: Partial<Parameters<typeof SessionRunSettingsSheet>[0]>) =>
	renderToStaticMarkup(
		createElement(SessionRunSettingsSheet, {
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
			...over,
		}),
	);

beforeEach(() => {
	ledger.recents = [];
	ledger.remembered.length = 0;
	haptics.calls.length = 0;
});

describe("the session's run-settings sheet (issue #325)", () => {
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

	it("does not repeat loading/empty footer copy under a locked model section (design D3)", () => {
		const locked = {
			kind: "locked" as const,
			lock: {
				reason: "Resume this session to change the model",
				value: "Opus 5",
			},
		};
		const loading = draw({ models: [], loading: true, model: locked });
		expect(loading).toContain("Resume this session to change the model");
		expect(loading).not.toContain("Loading…");
		const empty = draw({ models: [], model: locked });
		expect(empty).toContain("Resume this session to change the model");
		expect(empty).not.toContain("No models available");
	});

	it("renders provider-grouped browse with grounded sticky headers and no MODEL eyebrow", () => {
		const sectionsHtml = draw({});
		expect(sectionsHtml).toContain('data-sticky="true"');
		expect(sectionsHtml).toContain('data-pinned-top-fade="false"');
		expect(sectionsHtml).not.toContain("<h3>Model</h3>");
		expect(sectionsHtml).toContain("<h3>Effort</h3>");
		/* Each provider heading carries its slug and its count. */
		expect(sectionsHtml).toContain(
			"<div><span>anthropic</span><span>2</span></div>",
		);
	});

	it("shows route subtitles in Recents but not under a provider heading, and paints model.name", () => {
		ledger.recents = [
			{ selector: "anthropic/claude-opus-5", count: 2, lastUsedAt: Date.now() },
		];
		const html = draw({
			models: [
				{
					...model("claude-opus-5", "anthropic/claude-opus-5"),
					name: "Opus 5",
				},
				{
					...model("claude-haiku-4-5", "anthropic/claude-haiku-4-5"),
					name: "Haiku 4.5",
				},
			],
		});
		/* `name` is the human display string; `label` (raw selector on reseller
		 *  rows) must never be painted as primary or spoken as the name. */
		expect(html).not.toContain('aria-label="anthropic/');
		expect(html).toContain('aria-label="Opus 5, anthropic"');
		expect(html).toContain("<span>Opus 5</span>");
		expect(html).toContain("<span>anthropic</span>");
		expect(html).toContain("<div><span>Recents</span><span>1</span></div>");
		/* Provider-section row: no route in aria-label (header names provider). */
		expect(html).toContain('aria-label="Haiku 4.5"');
		expect(html).toContain("<span>Haiku 4.5</span>");
	});

	it("offers Retry when an ended chat's stored catalogue could not be read (PR #350)", () => {
		const html = draw({ models: [], failed: true, onRetry: () => undefined });
		expect(html).toContain(`data-testid="${CONTROL.sessionModelsRetry}"`);
		expect(html).not.toContain("No models available");
	});
});

const optionRowMarkup = (html: string, id: string): string => {
	const marker = `data-testid="${modelOptionId(id)}"`;
	const start = html.indexOf(marker);
	if (start < 0) return "";
	return html.slice(start, html.indexOf("</button>", start));
};
const rungRowMarkup = (html: string, rung: string): string => {
	const marker = `data-testid="${effortRungId(rung)}"`;
	const start = html.indexOf(marker);
	if (start < 0) return "";
	return html.slice(start, html.indexOf("</button>", start));
};

describe("a staged live switch is visibly pending (issue #590)", () => {
	it("marks the picked model row pending (accent spinner + busy, not ✓) and speaks the pending word", () => {
		const pending = draw({
			selectedModel: "anthropic/claude-haiku-4-5",
			pendingModel: "anthropic/claude-haiku-4-5",
		});
		const row = optionRowMarkup(pending, "claude-haiku-4-5");
		/* Design D2/D4: the ✓ slot holds a spinner (aria-busy) rather than a static
		 *  ellipsis, and the accessible name carries the pending word. */
		expect(row).toContain('aria-busy="true"');
		expect(row).toContain(`aria-label="claude-haiku-4-5, Switching…"`);
		expect(row).not.toContain("✓");
		const other = optionRowMarkup(pending, "claude-opus-5");
		expect(other).not.toContain('aria-busy="true"');
		expect(other).not.toContain("Switching");
		const settled = draw({ selectedModel: "anthropic/claude-haiku-4-5" });
		const rowSettled = optionRowMarkup(settled, "claude-haiku-4-5");
		expect(rowSettled).toContain("✓");
		expect(rowSettled).not.toContain('aria-busy="true"');
		expect(rowSettled).not.toContain("Switching");
	});

	it("marks the picked effort rung pending (busy + pending word) until confirmed", () => {
		const pending = draw({
			selectedEffort: "medium",
			pendingEffort: "medium",
		});
		const rung = rungRowMarkup(pending, "medium");
		expect(rung).toContain('aria-busy="true"');
		expect(rung).toContain("Switching…");
		expect(rungRowMarkup(pending, "high")).not.toContain('aria-busy="true"');
		const settled = draw({ selectedEffort: "medium" });
		expect(rungRowMarkup(settled, "medium")).not.toContain('aria-busy="true"');
	});

	it("marks the sheet summary pending with a quiet Switching… line (design D5) that clears on confirmation", () => {
		const pending = draw({
			selectedModel: "anthropic/claude-haiku-4-5",
			pendingModel: "anthropic/claude-haiku-4-5",
		});
		expect(pending).toContain(`data-testid="${SURFACE.runSettingsPending}"`);
		expect(pending).toContain("Switching…");
		const settled = draw({ selectedModel: "anthropic/claude-haiku-4-5" });
		expect(settled).not.toContain(
			`data-testid="${SURFACE.runSettingsPending}"`,
		);
		// An effort-only pending switch marks the summary too.
		const effortPending = draw({ pendingEffort: "medium" });
		expect(effortPending).toContain(
			`data-testid="${SURFACE.runSettingsPending}"`,
		);
	});

	it("keeps a disconnected model row inert, disabled and labelled 'not connected'", () => {
		const offline = {
			...model("claude-haiku-4-5", "Haiku 4.5"),
			connected: false,
		};
		const html = draw({
			models: [model("claude-opus-5", "Opus 5"), offline],
		});
		const row = optionRowMarkup(html, "claude-haiku-4-5");
		expect(row).toContain("disabled");
		expect(row).toContain("not connected");
		expect(row).not.toContain("✓");
		// The connected sibling stays pickable.
		expect(optionRowMarkup(html, "claude-opus-5")).not.toContain(
			"not connected",
		);
	});
});

describe("the session sheet records picks in the frecency ledger", () => {
	it("records a concrete pick by the model's own selector and commits it", () => {
		ledger.remembered.length = 0;
		presses.clear();
		/* A selector that differs from `provider/model_id`: the ledger lookup keys
		 *  by `ModelEntry.selector`, so the recording must name that same key or
		 *  the recent row silently never appears (review round 1). */
		const aliased: ModelEntry = {
			...model("claude-opus-5", "Opus 5"),
			selector: "anthropic/opus-alias",
		};
		const onPickModel = vi.fn();
		const html = renderToStaticMarkup(
			createElement(SessionRunSettingsSheet, {
				visible: true,
				onClose: () => undefined,
				models: [aliased],
				selectedModel: "anthropic/claude-opus-5",
				selectedEffort: "high",
				model: { kind: "list" },
				effort: { kind: "ladder", rungs: ["low", "medium", "high"] },
				summary: "Opus 5 · High",
				error: null,
				onPickModel,
				onPickEffort: () => undefined,
			}),
		);
		expect(html).toContain(`data-testid="${modelOptionId("claude-opus-5")}"`);
		const press = presses.get(modelOptionId("claude-opus-5"));
		expect(press).toBeDefined();
		press?.();
		expect(ledger.remembered).toEqual(["anthropic/opus-alias"]);
		expect(onPickModel).toHaveBeenCalledTimes(1);
		expect(onPickModel.mock.calls[0]?.[0]).toBe(aliased);
	});

	it("closes in the same press on both a model row and an effort rung", () => {
		const onClose = vi.fn();
		const onPickModel = vi.fn();
		const onPickEffort = vi.fn();
		draw({ onClose, onPickModel, onPickEffort });

		presses.get(modelOptionId("claude-opus-5"))?.();
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(onPickModel).toHaveBeenCalledTimes(1);
		expect(onPickModel).toHaveBeenCalledWith(MODELS[0]);
		expect(onPickEffort).not.toHaveBeenCalled();

		presses.get(effortRungId("low"))?.();
		expect(onClose).toHaveBeenCalledTimes(2);
		expect(onPickEffort).toHaveBeenCalledTimes(1);
		expect(onPickEffort).toHaveBeenCalledWith("low");
		expect(onPickModel).toHaveBeenCalledTimes(1);
	});

	it("keeps the pre-pick rung selected through exit and refreshes on reopen (D2)", async () => {
		const onPickEffort = vi.fn();
		let setVisible: (next: boolean) => void = () => undefined;
		function Host() {
			const [visible, setVisibleState] = useState(true);
			const [chosen, setChosen] = useState("high");
			setVisible = setVisibleState;
			return createElement(SessionRunSettingsSheet, {
				visible,
				onClose: () => setVisibleState(false),
				models: MODELS,
				selectedModel: "anthropic/claude-opus-5",
				selectedEffort: chosen,
				model: { kind: "list" },
				effort: { kind: "ladder", rungs: ["low", "medium", "high"] },
				summary: "Opus 5 · High",
				error: null,
				onPickModel: () => undefined,
				onPickEffort: (rung: string) => {
					onPickEffort(rung);
					/* Optimistic state moves in the same press that closes, as on
					 * the session screen; `selectedEffort` flips High → Low at once. */
					setChosen(rung);
				},
			});
		}
		const dom = installDomShim();
		withDomAttributes(dom);
		const root = createRoot(dom.container as Element);
		try {
			await act(async () => root.render(createElement(Host)));
			expect(checkedRungs.get(effortRungId("high"))).toBe(true);
			expect(checkedRungs.get(effortRungId("low"))).toBe(false);

			await act(async () => {
				presses.get(effortRungId("low"))?.();
			});
			expect(onPickEffort).toHaveBeenCalledTimes(1);
			expect(onPickEffort).toHaveBeenCalledWith("low");
			/* Exit window: `Sheet` was handed `visible={false}` while its body is
			 * still mounted, and the checkmark has NOT jumped to Low. */
			expect(checkedRungs.get(effortRungId("high"))).toBe(true);
			expect(checkedRungs.get(effortRungId("low"))).toBe(false);

			await act(async () => setVisible(true));
			expect(checkedRungs.get(effortRungId("low"))).toBe(true);
			expect(checkedRungs.get(effortRungId("high"))).toBe(false);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});
});

describe("ModelOptionRow labels and route subtitle", () => {
	const reseller: ModelEntry = {
		selector: "openrouter/moonshotai/kimi-k3.2-flash",
		provider: "openrouter",
		model_id: "moonshotai/kimi-k3.2-flash",
		/* `name` is the human display string; `label` is the parity selector on
		 *  reseller rows (contract.md §3.9). */
		name: "Kimi K3.2 Flash",
		label: "openrouter/moonshotai/kimi-k3.2-flash",
		connected: true,
	};
	const drawRow = (over: Partial<Parameters<typeof ModelOptionRow>[0]> = {}) =>
		renderToStaticMarkup(
			createElement(ModelOptionRow, {
				model: reseller,
				selected: false,
				onPress: () => undefined,
				...over,
			}),
		);

	it("renders model.name, never the reseller parity label, and no provider when showRoute is off", () => {
		const html = drawRow();
		expect(html).toContain('aria-label="Kimi K3.2 Flash"');
		expect(html).toContain("<span>Kimi K3.2 Flash</span>");
		expect(html).not.toContain("openrouter/moonshotai/kimi-k3.2-flash");
		expect(html).not.toContain("<span>openrouter</span>");
	});

	it("leads with the provider route in subtitle and accessible name when showRoute is on", () => {
		const html = drawRow({ showRoute: true });
		expect(html).toContain('aria-label="Kimi K3.2 Flash, openrouter"');
		expect(html).toContain("<span>openrouter</span>");
	});

	it("orders accessible context as name, route, not connected, badge", () => {
		const html = drawRow({
			model: { ...reseller, connected: false },
			showRoute: true,
			badge: "Default",
		});
		expect(html).toContain(
			'aria-label="Kimi K3.2 Flash, openrouter, not connected, Default"',
		);
		expect(html).toContain("disabled");
	});

	it("falls back to model_id only when name is empty", () => {
		const html = drawRow({ model: { ...reseller, name: "" } });
		expect(html).toContain(`<span>${reseller.model_id}</span>`);
		expect(html).toContain(`aria-label="${reseller.model_id}"`);
	});
});

describe("touch feedback on a model row tap", () => {
	it("leaves touch feedback to Sheet's single close tick (no duplicate haptic in ModelSheet)", () => {
		presses.clear();
		const onClose = vi.fn();
		const onPickModel = vi.fn();
		const onPickEffort = vi.fn();
		draw({ onClose, onPickModel, onPickEffort });

		/* ModelSheet closes synchronously on pick; `Sheet`'s close transition then
		 * emits the ONE `selection` tick (see `src/ui/modal-exit.test.ts`). A direct
		 * haptic here would fire a second overlapping tick (review round 1 D1). */
		presses.get(modelOptionId("claude-haiku-4-5"))?.();
		expect(haptics.calls).toEqual([]);
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(onPickModel).toHaveBeenCalledTimes(1);
		expect(onPickModel).toHaveBeenCalledWith(MODELS[1]);
		expect(onPickEffort).not.toHaveBeenCalled();
	});

	it("closes and commits on the standalone ModelSheet (Home/New chat) without its own haptic", () => {
		presses.clear();
		const onClose = vi.fn();
		const onPickModel = vi.fn();
		renderToStaticMarkup(
			createElement(ModelSheet, {
				visible: true,
				onClose,
				title: "Model",
				headings: { model: "Model", effort: "Effort" },
				effortTestID: SURFACE.effortSheet,
				modelTestID: SURFACE.modelSheet,
				models: MODELS,
				selectedModel: "anthropic/claude-opus-5",
				onPickModel,
			}),
		);
		presses.get(modelOptionId("claude-haiku-4-5"))?.();
		expect(haptics.calls).toEqual([]);
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(onPickModel).toHaveBeenCalledWith(MODELS[1]);
	});

	it("keeps disconnected model rows inert and never dispatches a haptic from ModelSheet", () => {
		presses.clear();
		const offline: ModelEntry = {
			...model("claude-haiku-4-5", "Haiku 4.5"),
			connected: false,
		};
		const opus = model("claude-opus-5", "Opus 5");
		const html = draw({ models: [opus, offline] });
		expect(optionRowMarkup(html, "claude-haiku-4-5")).toContain("disabled");

		presses.get(modelOptionId("claude-haiku-4-5"))?.();
		expect(haptics.calls).toEqual([]);

		presses.get(effortRungId("low"))?.();
		expect(haptics.calls).toEqual([]);
	});
});
