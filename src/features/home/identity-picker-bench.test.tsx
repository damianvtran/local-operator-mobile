/**
 * Panel-latency benchmark: the NEW-conversation identity (team/agent) picker.
 *
 * The real `IdentityPicker` renders through react-dom with the leaf controls
 * reduced to recorders (the reduction `home-pickers.test.tsx` uses). The sheet
 * is a thin recorder that respects `visible` (the native Modal does not paint
 * its children while hidden), so the counts are the rows the phone actually
 * reconciles.
 *
 * A/B: `node scripts/bench/panel-latency-ab.ts` runs this file against
 * `git archive <base> src` and the working tree, interleaved. The file prints
 * `[panel-bench]` JSON lines; the variant arm also gates its reductions (the
 * baseline arm runs with PANEL_BENCH_BASELINE=1 and only measures).
 */
import { act, Profiler, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* The baseline arm measures the old tree but must not enforce the NEW counts. */
const baseline = process.env.PANEL_BENCH_BASELINE === "1";

import type {
	IdentityRoster,
	StartTarget,
} from "@/features/home/start-targets";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, homeIdentityRowId } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	commits: 0,
	commitMs: 0,
	pressables: 0,
	inputs: new Map<string, Record<string, unknown>>(),
	sheetRenders: 0,
	/** The fake Sheet normally hides its children when `visible` is false. A
	 *  closing Sheet's native Modal still paints through the exit, so this lets
	 *  the close-transition test keep that surface on screen. */
	showHidden: false,
	sheetOnHidden: null as null | (() => void),
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	const recorder = (kind: string) =>
		function Recorded(props: Record<string, unknown>) {
			const testID = props.testID as string | undefined;
			if (testID !== undefined) host.inputs.set(testID, props);
			if (kind === "Pressable") host.pressables += 1;
			const children =
				typeof props.children === "function"
					? (props.children as (s: { pressed: boolean }) => ReactNode)({
							pressed: false,
						})
					: (props.children as ReactNode);
			return React.createElement(
				kind === "Text" ? "span" : "div",
				null,
				children,
			);
		};
	return {
		Platform: {
			OS: "web",
			select: (o: Record<string, unknown>) => o.web ?? o.default,
		},
		Pressable: recorder("Pressable"),
		ScrollView: recorder("ScrollView"),
		Text: recorder("Text"),
		View: recorder("View"),
		useWindowDimensions: () => ({ width: 390, height: 844 }),
	};
});
vi.mock("lucide-react-native", () => ({
	Bot: () => null,
	Folder: () => null,
	Users: () => null,
}));
vi.mock("@/features/agent-avatar/agent-avatar-view", () => ({
	AgentAvatarImage: () => null,
	useAgentAvatarUri: () => null,
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#000" }));
vi.mock("@/ui/components/sheet", async () => {
	const React = await import("react");
	return {
		Sheet: (props: {
			visible?: boolean;
			children?: ReactNode;
			pinned?: ReactNode;
			onHidden?: () => void;
		}) => {
			host.sheetRenders += 1;
			host.sheetOnHidden = props.onHidden ?? null;
			if (props.visible === false && !host.showHidden) return null;
			return React.createElement(
				React.Fragment,
				null,
				props.pinned,
				props.children,
			);
		},
	};
});
vi.mock("@/ui/components", async () => {
	const React = await import("react");
	return {
		Sheet: (props: {
			visible?: boolean;
			children?: ReactNode;
			pinned?: ReactNode;
			onHidden?: () => void;
		}) => {
			host.sheetRenders += 1;
			host.sheetOnHidden = props.onHidden ?? null;
			if (props.visible === false && !host.showHidden) return null;
			return React.createElement(
				React.Fragment,
				null,
				props.pinned,
				props.children,
			);
		},
	};
});
vi.mock("@/ui/components/alert", async () => {
	const React = await import("react");
	return {
		Alert: (props: { children?: ReactNode }) =>
			React.createElement("p", null, props.children),
	};
});
vi.mock("@/ui/components/badge", async () => {
	const React = await import("react");
	return {
		Badge: (props: { label?: string }) =>
			React.createElement("i", null, props.label as string),
	};
});
vi.mock("@/ui/components/button", async () => {
	const React = await import("react");
	return {
		Button: (props: { label?: string; testID?: string }) => {
			if (props.testID) host.inputs.set(props.testID, props);
			return React.createElement("button", null, props.label as string);
		},
	};
});
vi.mock("@/ui/components/input", async () => {
	const React = await import("react");
	return {
		Input: (props: Record<string, unknown>) => {
			if (typeof props.testID === "string")
				host.inputs.set(props.testID, props);
			return React.createElement("div", null);
		},
	};
});

const { IdentityPicker } = await import("@/features/home/home-pickers");

const makeRoster = (teams: number, agents: number): IdentityRoster => ({
	teams: Array.from({ length: teams }, (_, index) => ({
		kind: "team" as const,
		name: `team-${index}`,
		label: `Team ${index}`,
		description: "",
		manager: `manager-${index}`,
		memberCount: 3,
		agentId: null,
		avatarSha256: null,
	})),
	agents: Array.from({ length: agents }, (_, index) => ({
		kind: "agent" as const,
		name: `agent-${index}`,
		label: `Agent ${index}`,
		description: `Handles the agent ${index} duties`,
		manager: null,
		memberCount: null,
		agentId: `a-${index}`,
		avatarSha256: null,
	})),
	degraded: false,
});

const ROSTER = makeRoster(30, 60);

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

const reset = () => {
	host.commits = 0;
	host.commitMs = 0;
	host.pressables = 0;
	host.sheetRenders = 0;
	host.showHidden = false;
	host.sheetOnHidden = null;
};

beforeEach(() => {
	reset();
	host.inputs.clear();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

const report = (tag: string, metrics: Record<string, number | string>) => {
	console.info(`[panel-bench] ${JSON.stringify({ tag, ...metrics })}`);
};

function Host({ tick, visible = true }: { tick: number; visible?: boolean }) {
	void tick;
	// The home spells these props inline on every render (home.tsx:1663-1699):
	// new closures and a fresh returnFocus array are part of the real contract.
	return (
		<IdentityPicker
			visible={visible}
			onClose={() => {}}
			supported
			roster={ROSTER}
			loading={false}
			failure={null}
			onRetry={() => {}}
			retrying={false}
			recents={[]}
			chosen={null}
			editable
			onPick={() => {}}
			returnFocusTestID={[CONTROL.composerContext, CONTROL.homeIdentityPill]}
		/>
	);
}

const renderTree = (tick: number) => (
	<Profiler
		id="identity"
		onRender={(_id, _phase, duration) => {
			host.commits += 1;
			host.commitMs += duration;
		}}
	>
		<Host tick={tick} />
	</Profiler>
);

describe("identity picker bench", () => {
	it("bench: unrelated home render while the picker is open", async () => {
		await act(async () => root.render(renderTree(0)));
		reset();
		const frames = 20;
		const started = performance.now();
		for (let tick = 1; tick <= frames; tick += 1)
			await act(async () => root.render(renderTree(tick)));
		report("identity.parent-frame", {
			frames,
			commits: host.commits,
			pressableRenders: host.pressables,
			perFrame: host.pressables / frames,
			wallMs: Math.round(performance.now() - started),
		});
		/* The 90 roster rows no longer reconcile on a home frame: one default row
		 * at most. Was 91/frame. */
		if (!baseline) expect(host.pressables).toBeLessThanOrEqual(20);
	});

	it("bench: one search keystroke", async () => {
		await act(async () => root.render(renderTree(0)));
		reset();
		const search = host.inputs.get(CONTROL.homeIdentitySearch);
		if (typeof search?.onChangeText !== "function")
			throw new Error("no identity search field");
		const onChangeText = search.onChangeText as (text: string) => void;
		const started = performance.now();
		for (const query of ["t", "te", "tea", "team", "team 1"]) {
			await act(async () => onChangeText(query));
		}
		report("identity.keystroke", {
			keystrokes: 5,
			commits: host.commits,
			pressableRenders: host.pressables,
			perKeystroke: host.pressables / 5,
			wallMs: Math.round(performance.now() - started),
		});
		/* Was 193 over the five keystrokes (38.6 each). */
		if (!baseline) expect(host.pressables).toBeLessThanOrEqual(5);
	});

	it("bench: closed picker parent render", async () => {
		const closed = () => (
			<Profiler
				id="identity"
				onRender={() => {
					host.commits += 1;
				}}
			>
				<Host tick={0} visible={false} />
			</Profiler>
		);
		await act(async () => root.render(closed()));
		reset();
		const frames = 20;
		for (let index = 0; index < frames; index += 1)
			await act(async () => root.render(closed()));
		report("identity.hidden-parent-frame", {
			frames,
			commits: host.commits,
			pressableRenders: host.pressables,
		});
	});

	it("bench: a team pick keeps the filtered list through the exit", async () => {
		function ClosingHost() {
			const [view, setView] = useState<{
				visible: boolean;
				chosen: StartTarget | null;
				recents: StartTarget[];
			}>({ visible: true, chosen: null, recents: [] });
			return (
				<IdentityPicker
					visible={view.visible}
					onClose={() => setView((held) => ({ ...held, visible: false }))}
					supported
					roster={ROSTER}
					loading={false}
					failure={null}
					onRetry={() => {}}
					retrying={false}
					recents={view.recents}
					chosen={view.chosen}
					editable
					onPick={(next) =>
						setView({
							visible: false,
							chosen: next,
							recents: next === null ? [] : [next],
						})
					}
					returnFocusTestID={[
						CONTROL.composerContext,
						CONTROL.homeIdentityPill,
					]}
				/>
			);
		}

		await act(async () => root.render(<ClosingHost />));
		const search = host.inputs.get(CONTROL.homeIdentitySearch);
		if (typeof search?.onChangeText !== "function")
			throw new Error("no identity search field");
		await act(async () =>
			(search.onChangeText as (text: string) => void)("team-1"),
		);
		const row = host.inputs.get(homeIdentityRowId("team", "team-1", "main"));
		if (typeof row?.onPress !== "function")
			throw new Error("no matching team row");

		reset();
		/* Let the fake Sheet render what the native Modal paints during its exit. */
		host.showHidden = true;
		await act(async () => (row.onPress as () => void)());
		report("identity.pick-exit", { pressableRenders: host.pressables });
		/* The row pick commits a new recency/chosen state and closes the sheet.
		 * During its exit the reader must still see the list they tapped — not the
		 * unfiltered roster and not a moved Recent band. */
		if (!baseline) {
			expect(host.pressables).toBeLessThanOrEqual(1);
			expect(host.inputs.get(CONTROL.homeIdentitySearch)?.value).toBe("team-1");
		}

		await act(async () => host.sheetOnHidden?.());
		if (!baseline) {
			expect(host.inputs.get(CONTROL.homeIdentitySearch)?.value).toBe("");
		}
	});

	it("clears the search when a close is reopened before the exit lands", async () => {
		let reopen: () => void = () => {};
		function ReopeningHost() {
			const [view, setView] = useState<{
				visible: boolean;
				chosen: StartTarget | null;
				recents: StartTarget[];
			}>({ visible: true, chosen: null, recents: [] });
			reopen = () => setView((held) => ({ ...held, visible: true }));
			return (
				<IdentityPicker
					visible={view.visible}
					onClose={() => setView((held) => ({ ...held, visible: false }))}
					supported
					roster={ROSTER}
					loading={false}
					failure={null}
					onRetry={() => {}}
					retrying={false}
					recents={view.recents}
					chosen={view.chosen}
					editable
					onPick={(next) =>
						setView({
							visible: false,
							chosen: next,
							recents: next === null ? [] : [next],
						})
					}
					returnFocusTestID={[
						CONTROL.composerContext,
						CONTROL.homeIdentityPill,
					]}
				/>
			);
		}

		await act(async () => root.render(<ReopeningHost />));
		const search = host.inputs.get(CONTROL.homeIdentitySearch);
		if (typeof search?.onChangeText !== "function")
			throw new Error("no identity search field");
		await act(async () =>
			(search.onChangeText as (text: string) => void)("team-1"),
		);
		const row = host.inputs.get(homeIdentityRowId("team", "team-1", "main"));
		if (typeof row?.onPress !== "function")
			throw new Error("no matching team row");
		host.showHidden = true;
		await act(async () => (row.onPress as () => void)());
		if (!baseline) {
			expect(host.inputs.get(CONTROL.homeIdentitySearch)?.value).toBe("team-1");
		}

		/* Cancel the exit by reopening: useModalExit does not call onHidden on this
		 * path, so the opening edge has to clear the next visit's search. */
		await act(async () => reopen());
		if (!baseline) {
			expect(host.inputs.get(CONTROL.homeIdentitySearch)?.value).toBe("");
		}
	});
});
