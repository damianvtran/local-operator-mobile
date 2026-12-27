import { act, createElement, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ModelEntry } from "@/contracts";
import type { HomeFolders } from "@/features/home/home-defaults";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	CONTROL,
	effortRungId,
	homeFolderRowId,
	modelOptionId,
	SURFACE,
} from "@/ui/a11y";

/**
 * The home's pickers, as DRAWN — the folder sheet's full-path header and its
 * read-only form (issue #325), and the one run-settings sheet that replaced the
 * separate model and effort sheets.
 *
 * The repo's component-test convention (`checkpoint-rail.test.tsx`,
 * `tags-sheet-locale-frame.test.tsx`): Node, `renderToStaticMarkup`, and leaf
 * stubs for the primitives, so what is asserted is the picker's own branching —
 * which rows, which lines, which controls — not a native layout. The stubs keep
 * the props a reader depends on (`testID`, the accessible name, `disabled`,
 * `selectable`) visible in the markup.
 */

type Props = Record<string, unknown> & { children?: unknown };
const kids = (props: Props): ReactNode =>
	typeof props.children === "function"
		? (props.children as (s: { pressed: boolean }) => ReactNode)({
				pressed: false,
			})
		: (props.children as ReactNode);

const presses = new Map<string, () => void>();
const checkedRungs = new Map<string, boolean>();

vi.mock("react-native", () => ({
	View: (props: Props) =>
		createElement(
			"div",
			{
				"data-testid": props.testID as string | undefined,
				role: props.accessibilityRole as string | undefined,
				"aria-label": props.accessibilityLabel as string | undefined,
			},
			kids(props),
		),
	Text: (props: Props) =>
		createElement(
			"span",
			{ "data-selectable": props.selectable ? "yes" : undefined },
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
			null,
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
	/* `@/ui/direction` (the run-settings summary's base) reads it at import. */
	Platform: {
		OS: "web",
		select: (o: Record<string, unknown>) => o.web ?? o.default,
	},
}));
vi.mock("lucide-react-native", () => ({ Folder: () => null }));
/* The identity picker's avatar (main #358) shares the module; it reaches the
 *  native warm store, which this Node reduction does not carry. */
vi.mock("@/features/agent-avatar/agent-avatar-view", () => ({
	AgentAvatarImage: () => null,
	useAgentAvatarUri: () => null,
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#000" }));
const sheet = (props: Props) =>
	createElement(
		"section",
		{
			"data-testid": props.testID as string,
			"data-visible": props.visible === true ? "true" : "false",
		},
		createElement("h2", null, props.title as string),
		kids(props),
	);
vi.mock("@/ui/components/sheet", () => ({ Sheet: sheet }));
vi.mock("@/ui/components", () => ({ Sheet: sheet }));
vi.mock("@/ui/components/alert", () => ({
	Alert: (props: Props) => createElement("p", null, kids(props)),
}));
vi.mock("@/ui/components/badge", () => ({
	Badge: (props: Props) => createElement("i", null, props.label as string),
}));
vi.mock("@/ui/components/button", () => ({
	Button: (props: Props) =>
		createElement(
			"button",
			{ type: "button", "data-testid": props.testID as string },
			props.label as string,
		),
}));
vi.mock("@/ui/components/input", () => ({
	Input: (props: Props) =>
		createElement("input", { "data-testid": props.testID as string }),
}));

const { FolderPicker } = await import("@/features/home/home-pickers");

const FOLDERS: HomeFolders = {
	home: "/Users/demo",
	default: "/Users/demo/code/app",
	recent: ["/Users/demo/code/local-operator"],
	tmp: "/private/tmp",
};

const folderSheet = (over: Partial<Parameters<typeof FolderPicker>[0]>) =>
	renderToStaticMarkup(
		createElement(FolderPicker, {
			visible: true,
			onClose: () => undefined,
			folders: FOLDERS,
			current: "/Users/demo/code/local-operator",
			failure: null,
			onRetry: () => undefined,
			retrying: false,
			editable: true,
			onPick: () => undefined,
			...over,
		}),
	);

describe("the folder sheet's header (issue #325)", () => {
	it("leads with the FULL current path, selectable, above the choices", () => {
		const html = folderSheet({});
		const header = html.indexOf(`data-testid="${CONTROL.homeFolderCurrent}"`);
		expect(header).toBeGreaterThan(-1);
		expect(html).toContain("Current folder");
		/* Whole and unshortened: the chip that used to name it cut it to `loc`. */
		expect(html).toContain(
			'<span data-selectable="yes">/Users/demo/code/local-operator</span>',
		);
		expect(header).toBeLessThan(html.indexOf(homeFolderRowId(0)));
	});

	it("still offers the computer's folders and Other path while the folder can change", () => {
		const html = folderSheet({});
		for (let row = 0; row < 4; row += 1)
			expect(html).toContain(`data-testid="${homeFolderRowId(row)}"`);
		expect(html).toContain(`data-testid="${CONTROL.homeFolderOther}"`);
		expect(html).not.toContain(
			"A conversation keeps the folder it started in. To use another folder, start a new chat.",
		);
	});

	it("is read-only once the conversation has started: the path and why, no dead rows", () => {
		/* The relay takes a folder only at start (`StartSessionRequest.cwd`);
		 *  there is no in-session op to change it. */
		const html = folderSheet({ editable: false, folders: null });
		expect(html).toContain(
			'<span data-selectable="yes">/Users/demo/code/local-operator</span>',
		);
		expect(html).toContain(
			"A conversation keeps the folder it started in. To use another folder, start a new chat.",
		);
		expect(html).not.toContain(homeFolderRowId(0));
		expect(html).not.toContain(CONTROL.homeFolderOther);
		/* Not the list's loading line: a running conversation reads no folders. */
		expect(html).not.toContain("Loading…");
	});

	it("draws no header while no folder is known", () => {
		expect(folderSheet({ current: null })).not.toContain(
			CONTROL.homeFolderCurrent,
		);
	});
});

vi.mock("@/ui/components/section-header", () => ({
	SectionHeader: (props: Props) =>
		createElement("h3", null, props.label as string),
}));

/* `installDomShim` nodes are bare stubs; rich JSX props (`disabled`,
 * `aria-label`) make react-dom call `removeAttribute`/`getAttribute` on them. */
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

const { RunSettingsPicker } = await import("@/features/home/home-pickers");

const opus: ModelEntry = {
	selector: "anthropic/claude-opus-5",
	provider: "anthropic",
	model_id: "claude-opus-5",
	name: "claude-opus-5",
	label: "Opus 5",
	connected: true,
	efforts: ["low", "medium", "high"],
};

const runSettings = (
	over: Partial<Parameters<typeof RunSettingsPicker>[0]> = {},
) =>
	renderToStaticMarkup(
		createElement(RunSettingsPicker, {
			visible: true,
			onClose: () => undefined,
			editable: true,
			summary: "Opus 5 · High",
			model: {
				models: [opus],
				rows: [{ model: opus, selected: true, isDefault: true, kind: "model" }],
				chosen: false,
				loading: false,
				failure: null,
				onRetry: () => undefined,
				retrying: false,
				onPick: () => undefined,
			},
			effort: {
				offer: {
					kind: "ladder",
					rungs: ["low", "medium", "high"],
					exact: true,
				},
				chosen: null,
				defaultEffort: "high",
				onPick: () => undefined,
			},
			...over,
		}),
	);

describe("the home's run-settings sheet (issue #325)", () => {
	it("keeps a picked rung's width: no 'This conversation' badge in the compact group (round 2 D1/Q4)", () => {
		/* A badge added on pick made the group wrap again under the thumb, so a
		 *  second tap at the same point hit another rung. The source line under
		 *  the heading already says "Chosen for this conversation". */
		const html = runSettings({
			effort: {
				offer: {
					kind: "ladder",
					rungs: ["low", "medium", "high"],
					exact: true,
				},
				chosen: "low",
				defaultEffort: "high",
				onPick: () => undefined,
			},
		});
		const group = html.slice(
			html.indexOf(`data-testid="${SURFACE.effortRungs}"`),
			html.indexOf(`data-testid="${CONTROL.homeModelPicker}"`),
		);
		expect(html).toContain("Chosen for this conversation");
		expect(group).toContain(`aria-label="Low"`);
		expect(group).not.toContain("This conversation");
		// The default's badge is static (it never moves on a pick), so it stays.
		expect(group).toContain(`aria-label="High, Default"`);
	});

	it("is ONE sheet — the current values, the effort rungs, then the model list (D1)", () => {
		const html = runSettings();
		expect(html).toContain(`data-testid="${SURFACE.runSettingsSheet}"`);
		expect(html).toContain("<h2>Model and effort</h2>");
		const summary = html.indexOf(`data-testid="${SURFACE.runSettingsSummary}"`);
		const model = html.indexOf(`data-testid="${CONTROL.homeModelPicker}"`);
		const effort = html.indexOf(`data-testid="${CONTROL.homeEffortPicker}"`);
		expect(summary).toBeGreaterThan(-1);
		expect(html).toContain("Opus 5 · High");
		expect(effort).toBeGreaterThan(summary);
		expect(model).toBeGreaterThan(effort);
		expect(html).toContain(`data-testid="${SURFACE.effortRungs}"`);
		expect(html).toContain(`data-testid="${modelOptionId("claude-opus-5")}"`);
		for (const rung of ["low", "medium", "high"])
			expect(html).toContain(`data-testid="${effortRungId(rung)}"`);
	});

	it("shows a refused switch inside the sheet", () => {
		expect(runSettings({ error: "no such model" })).toContain("no such model");
	});

	it("claims no source for a running chat's model, whichever one is ticked", () => {
		const model = {
			models: [opus],
			rows: [
				{
					model: opus,
					selected: true,
					isDefault: false,
					kind: "model" as const,
				},
			],
			chosen: false,
			loading: false,
			failure: null,
			onRetry: () => undefined,
			retrying: false,
			onPick: () => undefined,
		};
		const line = "Default from this computer";
		expect(runSettings({ model, effort: null })).toContain(line);
		const switching = runSettings({
			model: { ...model, pickDefaultAsModel: true },
			effort: null,
		});
		expect(switching).not.toContain(line);
		expect(switching).toContain(modelOptionId(opus.model_id));
		// No effort reported: the section is left out, not described.
		expect(switching).not.toContain(CONTROL.homeEffortPicker);
	});

	it("says once, not per section, that a started conversation's options are fixed", () => {
		const html = runSettings({ editable: false });
		const fixed =
			"This conversation&#x27;s starting options are fixed. Use Conversation details for its live controls.";
		expect(html.split(fixed)).toHaveLength(2);
		expect(html).toMatch(
			new RegExp(
				`data-testid="${modelOptionId("claude-opus-5")}"[^>]*disabled`,
			),
		);
	});

	it("keeps the effort section's own explanation when the computer cannot take one", () => {
		const html = runSettings({
			effort: {
				offer: { kind: "unsupported" },
				chosen: null,
				defaultEffort: null,
				onPick: () => undefined,
			},
		});
		expect(html).toContain("too old to accept an effort");
		expect(html).not.toContain(effortRungId("high"));
	});

	it("keeps the pre-pick effort chosen through exit and refreshes on reopen (D2)", async () => {
		const onPick = vi.fn();
		let setVisible: (next: boolean) => void = () => undefined;
		function Host() {
			const [visible, setVisibleState] = useState(true);
			const [chosen, setChosen] = useState<string | null>("high");
			setVisible = setVisibleState;
			return createElement(RunSettingsPicker, {
				visible,
				onClose: () => setVisibleState(false),
				editable: true,
				summary: "Opus 5 · High",
				model: {
					models: [opus],
					rows: [
						{ model: opus, selected: true, isDefault: true, kind: "model" },
					],
					chosen: false,
					loading: false,
					failure: null,
					onRetry: () => undefined,
					retrying: false,
					onPick: () => undefined,
				},
				effort: {
					offer: {
						kind: "ladder",
						rungs: ["low", "medium", "high"],
						exact: true,
					},
					chosen,
					defaultEffort: "medium",
					onPick: (next: string | null) => {
						onPick(next);
						if (next !== null) setChosen(next);
					},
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
			expect(onPick).toHaveBeenCalledTimes(1);
			expect(onPick).toHaveBeenCalledWith("low");
			/* `chosen` already moved to "low" in the close commit, but the rungs
			 * still on screen through exit draw the pre-pick "high". */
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

const homeRowMarkup = (html: string, id: string): string => {
	const marker = `data-testid="${modelOptionId(id)}"`;
	const start = html.indexOf(marker);
	if (start < 0) return "";
	return html.slice(start, html.indexOf("</button>", start));
};
const haiku: ModelEntry = {
	...opus,
	selector: "anthropic/claude-haiku-4-5",
	model_id: "claude-haiku-4-5",
	name: "claude-haiku-4-5",
	label: "Haiku 4.5",
};

describe("the home model sheet shows a live switch pending and never hides a dead row (issue #590)", () => {
	it("moves the ✓ optimistically, marks the picked row pending (accent spinner + busy) and speaks the pending word", () => {
		const html = runSettings({
			model: {
				models: [opus, haiku],
				rows: [
					{ model: haiku, selected: true, isDefault: false, kind: "model" },
					{ model: opus, selected: false, isDefault: true, kind: "model" },
				],
				pendingSelector: "anthropic/claude-haiku-4-5",
				chosen: true,
				loading: false,
				failure: null,
				onRetry: () => undefined,
				retrying: false,
				onPick: () => undefined,
			},
		});
		const pending = homeRowMarkup(html, "claude-haiku-4-5");
		expect(pending).toContain('aria-busy="true"');
		expect(pending).toContain("Switching…");
		expect(pending).not.toContain("✓");
		expect(homeRowMarkup(html, "claude-opus-5")).not.toContain(
			'aria-busy="true"',
		);
		// The sheet summary carries the quiet pending line while the switch waits.
		expect(html).toContain(`data-testid="${SURFACE.runSettingsPending}"`);
		const settled = runSettings({
			model: {
				models: [opus, haiku],
				rows: [
					{ model: haiku, selected: true, isDefault: false, kind: "model" },
					{ model: opus, selected: false, isDefault: true, kind: "model" },
				],
				chosen: true,
				loading: false,
				failure: null,
				onRetry: () => undefined,
				retrying: false,
				onPick: () => undefined,
			},
		});
		expect(homeRowMarkup(settled, "claude-haiku-4-5")).toContain("✓");
		expect(settled).not.toContain(
			`data-testid="${SURFACE.runSettingsPending}"`,
		);
	});

	it("renders disconnected and read-only rows disabled, with the reason on the row", () => {
		const offline = { ...haiku, connected: false };
		const disconnected = runSettings({
			model: {
				models: [opus, offline],
				rows: [
					{ model: opus, selected: true, isDefault: true, kind: "model" },
					{ model: offline, selected: false, isDefault: false, kind: "model" },
				],
				chosen: false,
				loading: false,
				failure: null,
				onRetry: () => undefined,
				retrying: false,
				onPick: () => undefined,
			},
		});
		const dead = homeRowMarkup(disconnected, "claude-haiku-4-5");
		expect(dead).toContain("disabled");
		expect(dead).toContain("not connected");
		// The connected sibling stays pickable.
		expect(homeRowMarkup(disconnected, "claude-opus-5")).not.toContain(
			"disabled",
		);
		const lockedOut = runSettings({ editable: false });
		expect(homeRowMarkup(lockedOut, "claude-opus-5")).toContain("disabled");
	});
});
