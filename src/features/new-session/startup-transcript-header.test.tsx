import { act, memo, type ReactNode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	activeHomeSessionHeaderFacts,
	type HomeHeaderFacts,
	type HomeHeaderFactsUpdate,
	homeSessionHeaderTitled,
	reduceHomeSessionHeaderFacts,
} from "@/features/home/home-session-header";
import { installDomShim } from "@/testing/dom-shim";
import type { StartupSettingsProjectionUpdate } from "./startup-transcript";

type RuntimeSeed = {
	conversationName?: string;
	link?: "up" | "retrying" | "stopped";
	turnActionsReady?: boolean;
	pending?: { kind: string; id?: string } | null;
	asks?: unknown;
	degraded?: boolean;
	heartbeatStale?: boolean;
	ended?: boolean;
	pid?: number;
	streaming?: boolean;
	entries?: readonly unknown[];
	activityStartedS?: number;
	tokenCount?: number;
	settings?: { version: number; model_selector: string };
};

const runtimeBus = vi.hoisted(() => ({
	listeners: new Set<() => void>(),
	hookCalls: [] as { sessionId: string; focused: boolean }[],
	seed: {} as RuntimeSeed,
	subscribe: (listener: () => void) => {
		runtimeBus.listeners.add(listener);
		return () => {
			runtimeBus.listeners.delete(listener);
		};
	},
	// Snapshot identity tracks `seed`: every `setSeed` publishes a new object,
	// exactly like the relay store publishing a new runtime wrapper per frame.
	current: {} as Record<string, unknown>,
}));

const buildRuntimeSnapshot = (seed: RuntimeSeed): Record<string, unknown> => ({
	source: { kind: "live" },
	projection:
		seed.conversationName === undefined &&
		seed.degraded === undefined &&
		seed.pending === undefined
			? null
			: {
					conversation_name: seed.conversationName ?? "",
					ended: seed.ended ?? false,
					degraded: seed.degraded ?? false,
					pid: seed.pid ?? 1234,
					heartbeat_stale: seed.heartbeatStale ?? false,
					pending: seed.pending ?? null,
					asks: seed.asks,
					streaming: seed.streaming ?? false,
					activity: [],
					activity_started_s: seed.activityStartedS ?? 100,
					total_tokens: seed.tokenCount ?? 10,
					transcript: [],
					...seed.settings,
				},
	entries: seed.entries ?? [],
	streaming: seed.streaming ?? false,
	turnActionsReady: seed.turnActionsReady ?? true,
	link: seed.link ?? "up",
	streamingRowId: null,
	streamArrivalEpoch: null,
	streamArrivalTail: null,
	projectionPid: seed.pid ?? 1234,
	supplements: [],
	loadImage: async () => null,
	loadSupplementDocument: () => undefined,
	loadSupplementFile: () => undefined,
	loadSupplementSound: () => undefined,
	supplementCommand: () => undefined,
});

vi.mock("@/features/session/use-session", async () => {
	const { useSyncExternalStore } = await import("react");
	return {
		useSessionRuntime: (sessionId: string, focused: boolean) => {
			runtimeBus.hookCalls.push({ sessionId, focused });
			return useSyncExternalStore(
				runtimeBus.subscribe,
				() => runtimeBus.current,
				() => runtimeBus.current,
			);
		},
	};
});

vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	return {
		View: ({ children }: { children?: ReactNode }) =>
			createElement("div", null, children),
		Text: ({ children }: { children?: ReactNode }) =>
			createElement("span", null, children),
		ScrollView: ({ children }: { children?: ReactNode }) =>
			createElement("div", null, children),
	};
});

vi.mock("expo-router", () => ({
	useIsFocused: () => true,
	useRouter: () => ({ push: () => {} }),
}));

vi.mock("@/features/session/checklist", async () => {
	const { createContext } = await import("react");
	return {
		ChecklistContext: createContext(null),
		useSessionChecklist: () => null,
	};
});

vi.mock("@/features/session/live-team", () => ({
	useLiveTeamOwner: () => null,
}));

vi.mock("@/features/session/components/pending-echo-row", () => ({
	PendingEchoRows: () => null,
}));
vi.mock("@/features/session/components/turn-bar", () => ({
	LiveTurnBar: () => null,
}));
vi.mock("@/features/session/components/trace-rail", () => ({
	tailSpacingTier: () => 0,
}));
vi.mock("@/ui/components/button", () => ({
	Button: () => null,
}));
vi.mock("@/features/sessions/top-level-navigation", () => ({
	useOpenTopLevel: () => () => {},
	sessionTarget: (sessionId: string) => ({
		pathname: "/session/[id]",
		params: { id: sessionId },
	}),
}));

const listSpy = vi.hoisted(() => ({
	entriesLengths: [] as number[],
}));

vi.mock("@/features/session/components/transcript-list", async () => {
	const { createElement } = await import("react");
	return {
		TranscriptList: (props: {
			entries: readonly unknown[];
			empty?: ReactNode;
			pending?: ReactNode;
		}) => {
			listSpy.entriesLengths.push(props.entries.length);
			return createElement(
				"div",
				null,
				props.empty ?? null,
				props.pending ?? null,
			);
		},
	};
});

const { StartupTranscript } = await import("./startup-transcript");

let dom: ReturnType<typeof installDomShim> | null = null;
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
	runtimeBus.listeners.clear();
	runtimeBus.hookCalls.length = 0;
	listSpy.entriesLengths.length = 0;
	runtimeBus.seed = {
		conversationName: "",
		link: "up",
		turnActionsReady: true,
	};
	runtimeBus.current = buildRuntimeSnapshot(runtimeBus.seed);
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	if (root !== null) {
		await act(async () => root?.unmount());
	}
	root = null;
	dom?.dispose();
	dom = null;
});

const setSeed = async (next: RuntimeSeed) => {
	runtimeBus.seed = { ...runtimeBus.seed, ...next };
	runtimeBus.current = buildRuntimeSnapshot(runtimeBus.seed);
	await act(async () => {
		for (const listener of [...runtimeBus.listeners]) listener();
	});
};

const noop = () => {};

it("keeps the adopted settings projection clock current without reporting token ticks to Home", async () => {
	const updates: StartupSettingsProjectionUpdate[] = [];
	await setSeed({
		conversationName: "Adopted chat",
		settings: { version: 1, model_selector: "test/one" },
	});
	await act(async () =>
		root?.render(
			<StartupTranscript
				sessionId="session-1"
				headerComputerId="computer-1"
				onStreaming={noop}
				onSettingsProjection={(update) => updates.push(update)}
			/>,
		),
	);
	const initial = updates[0]?.projection;
	expect(initial?.version).toBe(1);
	// A version-only frame may be Core's coalesced final A or a token tick.
	await setSeed({ settings: { version: 3, model_selector: "test/one" } });
	expect(updates).toHaveLength(1);
	expect(initial?.version).toBe(3);
	await setSeed({ settings: { version: 4, model_selector: "test/two" } });
	expect(updates).toHaveLength(2);
	expect(updates[1]?.projection).toMatchObject({
		version: 4,
		model_selector: "test/two",
	});
	expect(initial?.version).toBe(3);
});

describe("StartupTranscript header facts reporting", () => {
	it("uses ONE runtime subscription and reports ONLY primitive facts on name changes", async () => {
		const updates: HomeHeaderFactsUpdate[] = [];
		const onHeaderFacts = (u: HomeHeaderFactsUpdate) => updates.push(u);

		await act(async () =>
			root?.render(
				<StartupTranscript
					sessionId="session-1"
					headerComputerId="computer-1"
					onStreaming={noop}
					onHeaderFacts={onHeaderFacts}
				/>,
			),
		);

		// One hook call per StartupTranscript render, all for the adopted session,
		// and exactly ONE live store subscriber (no second runtime in a header).
		const renderCallsAtMount = runtimeBus.hookCalls.length;
		expect(renderCallsAtMount).toBeGreaterThan(0);
		expect(
			runtimeBus.hookCalls.every(
				(c) => c.sessionId === "session-1" && c.focused,
			),
		).toBe(true);
		expect(runtimeBus.listeners.size).toBe(1);
		expect(updates).toEqual([
			{
				type: "report",
				facts: {
					sessionId: "session-1",
					computerId: "computer-1",
					title: "",
					health: "live",
					waiting: false,
					degraded: false,
				},
			},
		]);

		// Provisional opener title arrives -> exactly ONE more report.
		await setSeed({ conversationName: "  Fix tunnel retry  " });
		expect(updates).toHaveLength(2);
		expect(updates[1]).toMatchObject({
			type: "report",
			facts: { title: "Fix tunnel retry" },
		});

		// Generated title replaces provisional title -> ONE more report.
		await setSeed({ conversationName: "Fix tunnel reconnect backoff" });
		expect(updates).toHaveLength(3);
		expect(updates[2]).toMatchObject({
			type: "report",
			facts: { title: "Fix tunnel reconnect backoff" },
		});
	});

	it("never reports or re-renders Home on streaming token updates that keep primitives equal", async () => {
		let homeRenders = 0;
		const homeStateRefs: (HomeHeaderFacts | null)[] = [];
		const deliveredToCallback: HomeHeaderFactsUpdate[] = [];

		function HomeLike({ sessionId }: { sessionId: string }) {
			homeRenders += 1;
			const [facts, setFacts] = useState<HomeHeaderFacts | null>(null);
			homeStateRefs.push(facts);
			const onFacts = useMemo(
				() => (update: HomeHeaderFactsUpdate) => {
					deliveredToCallback.push(update);
					// Note: scope ref pattern like Home's — for this single session test
					// the scope only changes when the test changes `sessionId`.
					setFacts((prev) =>
						reduceHomeSessionHeaderFacts(prev, update, {
							sessionId,
							computerId: "computer-1",
						}),
					);
				},
				[sessionId],
			);
			return (
				<StartupTranscript
					sessionId={sessionId}
					headerComputerId="computer-1"
					onStreaming={noop}
					onHeaderFacts={onFacts}
				/>
			);
		}

		runtimeBus.current = buildRuntimeSnapshot({
			conversationName: "Token streaming test",
			entries: [{ id: "m0" }],
		});
		await act(async () => root?.render(<HomeLike sessionId="session-1" />));
		const rendersBeforeStream = homeRenders;
		const refBeforeStream = homeStateRefs.at(-1);
		const updatesBeforeStream = deliveredToCallback.length;
		const hookCallsBeforeStream = runtimeBus.hookCalls.length;
		expect(refBeforeStream?.title).toBe("Token streaming test");

		// 25 streamed chunks: `entries` and `projection` are NEW object identities
		// every time, activity clock and token count advance, but title/health/
		// waiting/degraded do not change.
		for (let i = 1; i <= 25; i += 1) {
			await setSeed({
				conversationName: "Token streaming test",
				entries: Array.from({ length: i + 1 }, (_, k) => ({ id: `m${k}` })),
				tokenCount: 10 + i,
				activityStartedS: 100 + i,
			});
		}

		// Transcript itself kept receiving new entries (existing behavior intact).
		expect(listSpy.entriesLengths.at(-1)).toBe(26);
		// Home never re-rendered, Home's state reference never changed, and the
		// report callback was never invoked again (neither report nor clear).
		expect(homeRenders).toBe(rendersBeforeStream);
		expect(Object.is(homeStateRefs.at(-1), refBeforeStream)).toBe(true);
		expect(deliveredToCallback.length).toBe(updatesBeforeStream);
		// StartupTranscript re-rendered from its own subscription — ONE hook per
		// render, never an extra runtime call for a header.
		const childRendersDuringStream =
			runtimeBus.hookCalls.length - hookCallsBeforeStream;
		expect(childRendersDuringStream).toBe(25);
		expect(runtimeBus.listeners.size).toBe(1);
	});

	it("keeps `working` on the existing onStreaming channel without duplicating it in header reports", async () => {
		const streamingValues: boolean[] = [];
		const updates: HomeHeaderFactsUpdate[] = [];
		runtimeBus.current = buildRuntimeSnapshot({
			conversationName: "Working session",
			streaming: false,
		});

		await act(async () =>
			root?.render(
				<StartupTranscript
					sessionId="session-1"
					onStreaming={(v) => streamingValues.push(v)}
					onHeaderFacts={(u) => updates.push(u)}
				/>,
			),
		);
		expect(streamingValues.at(-1)).toBe(false);
		expect(updates).toHaveLength(1);

		await setSeed({ conversationName: "Working session", streaming: true });
		expect(streamingValues.at(-1)).toBe(true);
		// `streaming` flip alone adds NO `onHeaderFacts` report: `health` stays
		// "live" (BUSY IS GREEN), `title`/`waiting` unchanged, and Home's `running`
		// state already updates via `onStreaming`.
		expect(updates).toHaveLength(1);

		await setSeed({ conversationName: "Working session", streaming: false });
		expect(streamingValues.at(-1)).toBe(false);
		expect(updates).toHaveLength(1);
	});

	it("matches resumed-header waiting and health rules", async () => {
		const reports: Extract<HomeHeaderFactsUpdate, { type: "report" }>[] = [];
		const onHeaderFacts = (u: HomeHeaderFactsUpdate) => {
			if (u.type === "report") reports.push(u);
		};

		runtimeBus.current = buildRuntimeSnapshot({
			conversationName: "Needs decision",
			turnActionsReady: true,
			pending: { kind: "approval", id: "p1" },
		});
		await act(async () =>
			root?.render(
				<StartupTranscript
					sessionId="session-1"
					onStreaming={noop}
					onHeaderFacts={onHeaderFacts}
				/>,
			),
		);
		expect(reports.at(-1)?.facts.waiting).toBe(true);

		// Retained frame before visit acceptance: must NOT say Waiting for you.
		await setSeed({
			conversationName: "Needs decision",
			turnActionsReady: false,
			pending: { kind: "approval", id: "p1" },
		});
		expect(reports.at(-1)?.facts.waiting).toBe(false);

		// Legacy mirrored ask card (`kind === "ask"` with `asks` present): ignored.
		await setSeed({
			conversationName: "Needs decision",
			turnActionsReady: true,
			pending: { kind: "ask", id: "a1" },
			asks: [{ id: "a1" }],
		});
		expect(reports.at(-1)?.facts.waiting).toBe(false);

		// Link drop flips health to reconnecting (even if title unchanged).
		await setSeed({ conversationName: "Needs decision", link: "retrying" });
		expect(reports.at(-1)?.facts.health).toBe("reconnecting");

		// Client stopped retrying: `headerHealth` returns null (no dot, no control).
		await setSeed({ conversationName: "Needs decision", link: "stopped" });
		expect(reports.at(-1)?.facts.health).toBeNull();

		// Dropped control socket reports degraded flag for the sheet's copy.
		await setSeed({
			conversationName: "Needs decision",
			link: "up",
			degraded: true,
		});
		expect(reports.at(-1)?.facts).toMatchObject({
			health: "not_answering",
			degraded: true,
		});
	});

	it("tags unmount/session-switch cleanups with their own sessionId and never clears newer facts", async () => {
		const updates: HomeHeaderFactsUpdate[] = [];
		const onHeaderFacts = (u: HomeHeaderFactsUpdate) => updates.push(u);
		runtimeBus.current = buildRuntimeSnapshot({ conversationName: "First" });

		await act(async () =>
			root?.render(
				<StartupTranscript
					sessionId="s1"
					headerComputerId="c1"
					onStreaming={noop}
					onHeaderFacts={onHeaderFacts}
				/>,
			),
		);
		runtimeBus.current = buildRuntimeSnapshot({ conversationName: "Second" });
		await act(async () => {
			// Simulate scope moving to s2 BEFORE s1's passive cleanup runs.
			for (const listener of [...runtimeBus.listeners]) listener();
			root?.render(
				<StartupTranscript
					sessionId="s2"
					headerComputerId="c1"
					onStreaming={noop}
					onHeaderFacts={onHeaderFacts}
				/>,
			);
		});

		const clears = updates.filter((u) => u.type === "clear");
		expect(clears).toContainEqual({
			type: "clear",
			sessionId: "s1",
			computerId: "c1",
		});
		const lastReport = updates.filter((u) => u.type === "report").at(-1);
		expect(lastReport).toMatchObject({
			type: "report",
			facts: { sessionId: "s2", title: "Second" },
		});

		// Even if s1's clear arrives AFTER s2's report (or scope is already s2),
		// the reducer ignores it.
		const scopeS2 = { sessionId: "s2", computerId: "c1" };
		const s2Facts = reduceHomeSessionHeaderFacts(
			null,
			{
				type: "report",
				facts: {
					sessionId: "s2",
					computerId: "c1",
					title: "Second",
					health: "live",
					waiting: false,
					degraded: false,
				},
			},
			scopeS2,
		);
		const afterS1Clear = reduceHomeSessionHeaderFacts(
			s2Facts,
			{ type: "clear", sessionId: "s1", computerId: "c1" },
			scopeS2,
		);
		expect(afterS1Clear).toBe(s2Facts);
		expect(
			homeSessionHeaderTitled(
				activeHomeSessionHeaderFacts(afterS1Clear, scopeS2),
				false,
			),
		).toBe(true);

		// Unmount cleanup is tagged with the session that is unmounting.
		await act(async () => root?.unmount());
		root = null;
		expect(updates.at(-1)).toEqual({
			type: "clear",
			sessionId: "s2",
			computerId: "c1",
		});
	});

	it("is memo-friendly and leaves existing props (onStreaming/onWitness/echoes) untouched", async () => {
		const streamingValues: boolean[] = [];
		const witnessed: string[][] = [];
		const onStreaming = (v: boolean) => streamingValues.push(v);
		const onWitness = (ids: ReadonlySet<string>) => {
			witnessed.push([...ids]);
		};
		const MemoTranscript = memo(StartupTranscript);

		function Parent({ tick }: { tick: number }) {
			return (
				<div data-tick={tick}>
					<MemoTranscript
						sessionId="session-1"
						onStreaming={onStreaming}
						onWitness={onWitness}
					/>
				</div>
			);
		}

		runtimeBus.current = {
			...buildRuntimeSnapshot({ conversationName: "Memo", streaming: true }),
			entries: [{ id: "cmd-1", kind: "user", role: "user", text: "hi" }],
		};
		await act(async () => root?.render(<Parent tick={0} />));
		const callsAfterMount = runtimeBus.hookCalls.length;

		// Parent re-renders with unchanged props: memo skips StartupTranscript.
		await act(async () => root?.render(<Parent tick={1} />));
		expect(runtimeBus.hookCalls.length).toBe(callsAfterMount);
		expect(streamingValues.at(-1)).toBe(true);
		// onWitness still reports command ids projected from entries.
		expect(witnessed.at(-1)).toEqual(["cmd-1"]);
	});
});
