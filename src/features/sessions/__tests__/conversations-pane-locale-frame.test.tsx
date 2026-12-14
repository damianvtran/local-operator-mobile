/**
 * The mounted conversations pane repaints its section headers on a late
 * backend language frame (PR #302 design review, D2).
 *
 * THE DEFECT. `ConversationsPane` keeps its list items — section headers
 * included — in `useMemo(() => buildItems(groups), [groups])`. The header label
 * is a `t()` reading taken inside that memo, and `t()` reads the locale at CALL
 * time, so a re-render alone is not enough: the memo has to re-run. Nothing in
 * its dependency list moves on a language frame, and the pane did not subscribe
 * to one, so "Running"/"Older" kept the previous language until the minute tick
 * moved `now` (and with it `groups`).
 *
 * WHY A MOUNTED TEST, AND WHY FAKE TIMERS. Only a real render through the memo
 * proves a frame moves the painted words. The language moves ONLY through the
 * config store's real reducer; the timers are fake so the pane's 60 s tick
 * cannot fire and hand the memo an unrelated reason to re-run, which would
 * mask the defect. Everything Node cannot load, and every child this contract
 * does not read, is a boundary stub: react-native's primitives (recorded;
 * `FlatList` calls the pane's own `renderItem`), the connection provider's
 * hooks (a real list store, and `useLocaleFrame` bound to this test's config store
 * as `session-row-locale-frame.test.tsx` does), the drawer chrome, the sheets
 * and the rows themselves — the ROW's repaint is proved in that sibling test.
 * The pane, `arrangeSidebar`, `buildItems` and the real `SectionHeader` run.
 */
import {
	act,
	createElement,
	Fragment,
	isValidElement,
	type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import type { SessionProjection, SessionSummary } from "@/contracts";
import { renderFor, resetLocaleSource, setLocaleSource } from "@/i18n";
import type { RelayEndpoints } from "@/relay";
import { createConfigStore } from "@/state/config-store";
import { createListStore, type ListStore } from "@/state/list-store";
import { createProjectionStore } from "@/state/projection-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const NOW_MS = 1_800_000_000_000;

const host = vi.hoisted(() => ({
	texts: [] as string[],
	appState: null as ((state: string) => void) | null,
	selected: [] as string[],
	activate: () => {},
	resets: [] as { key: string; params: Record<string, string> }[],
	list: null as unknown as ReturnType<typeof createListStore>,
	rows: [] as [string, string, number | undefined][],
	store: null as unknown as ReturnType<
		typeof import("@/state/config-store").createConfigStore
	>,
}));

function strings(node: unknown): string[] {
	if (typeof node === "string") return [node];
	if (Array.isArray(node)) return node.flatMap(strings);
	return [];
}

/** Records every string prop and string child it is handed. */
function Recorder(props: Record<string, unknown>): ReactNode {
	const nested: ReactNode[] = [];
	for (const [name, value] of Object.entries(props)) {
		if (name === "children") continue;
		if (typeof value === "string") host.texts.push(value);
		else if (isValidElement(value)) nested.push(value);
	}
	const children =
		typeof props.children === "function"
			? (props.children as (state: { pressed: boolean }) => ReactNode)({
					pressed: false,
				})
			: (props.children as ReactNode);
	host.texts.push(...strings(children));
	return createElement(Fragment, null, ...nested, children ?? null);
}

/** The list primitive renders each item through the pane's own `renderItem`,
 *  the one place the section headers are drawn. */
function FlatList(props: {
	data: readonly unknown[];
	renderItem: (info: { item: unknown; index: number }) => ReactNode;
	keyExtractor?: (item: unknown, index: number) => string;
	ListHeaderComponent?: unknown;
	ListFooterComponent?: unknown;
	ListEmptyComponent?: unknown;
}): ReactNode {
	return createElement(
		Fragment,
		null,
		...props.data.map((item, index) =>
			createElement(
				Fragment,
				{ key: props.keyExtractor?.(item, index) ?? String(index) },
				props.renderItem({ item, index }),
			),
		),
	);
}

vi.mock("react-native", () => ({
	AppState: {
		currentState: "active",
		addEventListener: (_event: string, listener: (state: string) => void) => {
			host.appState = listener;
			return {
				remove: () => {
					host.appState = null;
				},
			};
		},
	},
	View: Recorder,
	Text: Recorder,
	Pressable: Recorder,
	TextInput: () => null,
	RefreshControl: () => null,
	FlatList,
	Platform: { OS: "ios", select: (o: Record<string, unknown>) => o.ios },
	PixelRatio: { getFontScale: () => 1 },
	Dimensions: {
		get: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
		addEventListener: () => ({ remove: () => undefined }),
	},
	useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
	StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
}));
vi.mock("lucide-react-native", () => {
	const Icon = () => null;
	return {
		ArrowRightLeft: Icon,
		CalendarClock: Icon,
		ChevronRight: Icon,
		CircleAlert: Icon,
		FolderKanban: Icon,
		History: Icon,
		Inbox: Icon,
		Library: Icon,
		MessageSquare: Icon,
		Pin: Icon,
		PinOff: Icon,
		Search: Icon,
		Settings: Icon,
		SquarePen: Icon,
		Tag: Icon,
		X: Icon,
	};
});
vi.mock("react-native-svg", () => ({
	default: () => null,
	Rect: () => null,
}));
vi.mock("expo-router", () => ({
	useIsFocused: () => true,
	useRouter: () => ({ push: () => undefined, replace: () => undefined }),
	router: { navigate: () => undefined },
	useNavigationContainerRef: () => ({
		isReady: () => true,
		getRootState: () => ({
			routes: [
				{ name: "(app)", state: { key: "stack", routes: [{ name: "index" }] } },
			],
		}),
		getCurrentRoute: () => ({ key: "existing" }),
		dispatch: (action: { payload: { routes: typeof host.resets } }) =>
			host.resets.push(...action.payload.routes.slice(1)),
	}),
}));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "#000000",
	useReducedMotion: () => true,
	useKeyboardAppearance: () => "light",
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("@/features/auth/connection-provider", () => ({
	listStore: { getState: () => host.list.getState() },
	useLocaleFrame: () => useStore(host.store, (state) => state.language),
	useConnection: () => ({
		refreshList: () => undefined,
		// A function, not null: since 9e1a2ac3 the pane calls relay() during render.
		relay: () => null,
		busy: false,
		streamHealth: "live",
		lastError: null,
	}),
	useConnectionState: (
		selector: (state: { route: unknown }) => unknown,
	): unknown => selector({ route: { kind: "lan" } }),
	useListState: (selector: (state: ListStore) => unknown) =>
		useStore(host.list, selector),
}));
vi.mock("@/features/sessions/use-sidebar-view", async () => {
	const { DEFAULT_SIDEBAR_VIEW } = await import(
		"@/features/sessions/sidebar-view"
	);
	return {
		useSidebarView: () => ({
			view: DEFAULT_SIDEBAR_VIEW,
			setView: () => undefined,
		}),
	};
});
vi.mock("@/features/agent-avatar/agent-avatar-view", () => ({
	ROW_AVATAR_PT: 24,
}));
vi.mock("@/features/sessions/session-row", () => ({
	SessionRow: ({
		session,
		selected,
		section,
		onActivate,
	}: {
		session: SessionSummary;
		selected: boolean;
		section: string;
		onActivate: (session: SessionSummary) => void;
	}) => {
		host.activate = () => onActivate(session);
		host.rows.push([session.session_id, section, session.asks_open]);
		if (selected) host.selected.push(session.session_id);
		return null;
	},
}));
vi.mock("@/features/sessions/sidebar-view-sheet", () => ({
	SidebarViewButton: () => null,
}));
vi.mock("@/features/sessions/tags-sheet", () => ({
	SessionTagsSheet: () => null,
}));
vi.mock("@/features/sessions/move-sheet", () => ({
	SessionMoveSheet: () => null,
}));
vi.mock("@/features/sessions/workspace-drawer-context", () => ({
	useOptionalWorkspaceDrawer: () => null,
}));
vi.mock("@/features/sessions/workspace-mode-bar", () => ({
	WorkspaceModeBar: () => null,
}));
vi.mock("@/features/auth/computer-entry-points", () => ({
	DrawerComputerRow: () => null,
	switcherFocusReturn: () => undefined,
}));
vi.mock("@/features/auth/computer-switcher-sheet", () => ({
	useComputerSwitcher: () => ({ open: () => undefined }),
}));
vi.mock("@/features/notifications/notifications-off-row", () => ({
	NotificationsOffRow: () => null,
}));
vi.mock("@/team-bridge/navigation", () => ({ TeamBridgeEntry: () => null }));
vi.mock("@/ui/components/connection-pill", () => ({
	ConnectionPill: () => null,
}));
vi.mock("@/ui/components/sheet", () => ({ Sheet: () => null }));
vi.mock("@/ui/components/empty-state", () => ({ EmptyState: () => null }));
vi.mock("@/ui/components/skeleton", () => ({ Skeleton: () => null }));

const { ConversationsPane } = await import(
	"@/features/sessions/conversations-pane"
);
const { useCompletionAck } = await import(
	"@/features/session/use-completion-ack"
);

const session = (
	id: string,
	overrides: Partial<Record<string, unknown>>,
): SessionSummary =>
	({
		session_id: id,
		section: "active",
		pinned: false,
		conversation_name: id,
		cwd: `/home/me/${id}`,
		model_label: "anthropic/claude-opus-5",
		streaming: false,
		needs_attention: false,
		unseen: false,
		pending_kind: "",
		leaving: "",
		updating: "",
		subagents_running: 0,
		subagents_queued: 0,
		todos_open: 0,
		mtime: NOW_MS / 1000 - 60,
		completion_kind: "",
		tags: [],
		...overrides,
	}) as unknown as SessionSummary;

/** The selected unread row remains in place across a language frame. */
const HEADERS = [
	"mobile.sidebar.section.unread",
	"mobile.sidebar.section.running",
	"mobile.sidebar.section.older",
] as const;

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	vi.useFakeTimers({ now: NOW_MS });
	host.store = createConfigStore({ now: () => 1 });
	host.texts = [];
	host.selected = [];
	host.rows = [];
	host.resets = [];
	host.list = createListStore();
	host.list.getState().applyFrame({
		degraded: [],
		sessions: [
			session("unread-one", { agent_unread_at_ms: NOW_MS - 1 }),
			session("running-one", { streaming: true }),
			session("older-one", { mtime: NOW_MS / 1000 - 60 * 86_400 }),
		],
	});
	setLocaleSource(() => host.store.getState().language);
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	resetLocaleSource();
	vi.useRealTimers();
	expect(host.appState).toBeNull();
});

const frame = (language: string, at: number): void =>
	host.store
		.getState()
		.applyFrame({ changed_keys: ["language"], language }, at);

const painted = (text: string): boolean => host.texts.includes(text);

it.each(["new", "current", "list-first", "delta-first", "empty"])(
	"carries one tap to its exact route and re-bins on receipt (%s)",
	async (arrival) => {
		const reselect = arrival !== "new";
		const behind = reselect && arrival !== "current";
		const reply = {
			sequence: 5,
			anchor_id: "a5",
			completion_token: "direct",
			kind: "complete",
			at_ms: NOW_MS,
		} as const;
		const row = session("chat", {
			unseen: true,
			human_unread: reply,
			agent_unread_at_ms: arrival === "empty" ? NOW_MS : undefined,
		});
		const { applyFrame, applyDelta } = host.list.getState();
		applyFrame({ degraded: [], sessions: [session("chat", {})], digest: "d0" });
		const pane = (
			<ConversationsPane currentSessionId={reselect ? "chat" : undefined} />
		);
		const attention = {
			conversation_id: "session/chat",
			completion_token: "direct",
			anchor_id: "a5",
			kind: "complete",
			human_unread: reply,
			unseen: true,
			revision: [5, 0],
		};
		const seen = vi.fn(async () => ({
			attention: {
				...attention,
				human_unread: null,
				unseen: false,
				revision: [5, 5],
			},
		}));
		const endpoints = { seen } as unknown as RelayEndpoints;
		const projections = createProjectionStore();
		const stream = projections.getState();
		const next = {
			session_id: "chat",
			version: 31,
			streaming: false,
			attention,
			transcript: [],
		} as unknown as SessionProjection;
		const prior = {
			...attention,
			completion_token: "old",
			anchor_id: "a4",
			unseen: false,
			human_unread: null,
			revision: [4, 4],
		};
		stream.beginStream("chat");
		stream.applyFrame(
			"chat",
			behind
				? {
						...next,
						version: 30,
						attention: arrival === "empty" ? {} : prior,
					}
				: next,
		);
		function Destination({
			routeKey,
			blocked,
		}: {
			routeKey: string;
			blocked: boolean;
		}) {
			const visit = useStore(host.list, (state) => state.drawerVisit);
			const projection = useStore(
				projections,
				(state) => state.entries.chat?.projection ?? null,
			);
			useCompletionAck({
				sessionId: "chat",
				drawer: {
					list: host.list,
					generation: 0,
					routeKey,
					visit,
				},
				endpoints,
				projection,
				entries: [],
				anchorReader: { current: null },
				blocked,
			});
			return null;
		}
		// The current chat stays mounted under the drawer. Its stream and the
		// list stream are independent: either one can report the reply first.
		const draw = (routeKey: string | undefined, blocked: boolean) =>
			act(async () =>
				root.render(
					<>
						{pane}
						{routeKey && <Destination routeKey={routeKey} blocked={blocked} />}
					</>,
				),
			);
		await draw(reselect ? "existing" : undefined, true);
		host.rows = [];
		await act(async () => {
			if (arrival === "delta-first")
				expect(
					applyDelta({ base_digest: "d0", digest: "d1", upsert: [row] }),
				).toBe(true);
			else applyFrame({ degraded: [], sessions: [row] });
		});
		expect(host.rows).toEqual([["chat", "unread", undefined]]);
		expect(host.list.getState().drawerVisit).toBeNull();
		await act(async () => host.activate());
		expect(host.resets).toHaveLength(reselect ? 0 : 1);
		if (!reselect) expect(host.resets[0]?.params).toEqual({ id: "chat" });
		const routeKey = reselect ? "existing" : host.resets[0]?.key;
		expect(routeKey).toBeTruthy();
		expect(host.list.getState().drawerVisit).toMatchObject({
			routeKey,
			sessionId: "chat",
			reply,
		});
		expect(host.list.getState().drawerReads.size).toBe(0);
		host.rows = [];
		await draw(routeKey, false);
		if (behind) {
			expect(seen).not.toHaveBeenCalled();
			expect(host.list.getState().drawerVisit?.reply).toEqual(reply);
			if (arrival === "empty") {
				// The visit clears its notice even before the reply is available.
				expect(host.list.getState().drawerReads.get("chat")).toEqual({
					notice: NOW_MS,
				});
				expect(host.rows.at(-1)).toEqual(["chat", "unread", undefined]);
			} else expect(host.list.getState().drawerReads.size).toBe(0);
			host.rows = [];
			await act(async () => {
				if (arrival === "delta-first")
					expect(
						stream.applyDelta("chat", {
							session_id: "chat",
							base_version: 30,
							version: 31,
							digest: "v31",
							meta: { attention },
						}).applied,
					).toBe(true);
				else expect(stream.applyFrame("chat", next)).toBe("accepted-newer");
			});
		}
		expect(seen).toHaveBeenCalledExactlyOnceWith("chat", "direct", undefined);
		expect(host.list.getState().drawerVisit).toBeNull();
		expect(host.rows).toEqual([["chat", "today", undefined]]);
		expect(host.list.getState().sessions[0]).toBe(row);
	},
);

it("moves one live conversation on ask deltas without waiting for the minute tick", async () => {
	frame("en", 2);
	const busy = (asks_open: number, unseen: boolean) =>
		session("busy", { streaming: true, asks_open, unseen });
	const { applyFrame, applyDelta } = host.list.getState();
	applyFrame(
		{ sessions: [busy(0, false)], degraded: [], digest: "d0" },
		NOW_MS,
		0,
		"cache",
	);
	await act(async () =>
		root.render(
			<ConversationsPane
				onClose={() => undefined}
				onNavigate={() => undefined}
				onNewChat={() => undefined}
			/>,
		),
	);
	expect(host.rows).toEqual([["busy", "running", 0]]);
	// Reading clears the dot, not the ask. Even the last count-only delta
	// must invalidate the pane's memoised groups and retire the empty header.
	for (const [i, [count, unseen]] of (
		[
			[2, true],
			[2, false],
			[1, false],
			[0, false],
		] as const
	).entries()) {
		host.rows = [];
		host.texts = [];
		await act(async () => {
			expect(
				applyDelta({
					base_digest: `d${i}`,
					digest: `d${i + 1}`,
					upsert: [busy(count, unseen)],
				}),
			).toBe(true);
		});
		expect(host.rows).toEqual([
			["busy", count ? "needs_you" : "running", count],
		]);
		expect(
			painted(
				renderFor("mobile.sidebar.section.needs_you_count", { count: 1 }, "en"),
			),
		).toBe(count > 0);
		expect(
			painted(
				renderFor(
					"mobile.sidebar.section.needs_you_announcement",
					{ count: 1 },
					"en",
				),
			),
		).toBe(count > 0);
		expect(painted(renderFor("mobile.sidebar.section.running", {}, "en"))).toBe(
			count === 0,
		);
	}
});

describe("the mounted conversations pane repaints its headers on a language frame", () => {
	it("rebins at local midnight on resume, even without an interval or a list frame", async () => {
		const midnight = new Date(2026, 2, 9).getTime();
		vi.setSystemTime(midnight - 1);
		host.list.getState().applyFrame({
			degraded: [],
			sessions: [session("yesterday", { mtime: (midnight - 1) / 1000 })],
		});
		frame("fr", 2);
		await act(async () =>
			root.render(
				createElement(ConversationsPane, {
					onClose: () => undefined,
					onNavigate: () => undefined,
					onNewChat: () => undefined,
				}),
			),
		);
		expect(painted(renderFor("mobile.sidebar.section.today", {}, "fr"))).toBe(
			true,
		);
		host.texts = [];
		vi.setSystemTime(midnight);
		await act(async () => host.appState?.("background"));
		expect(host.texts).toEqual([]);
		await act(async () => host.appState?.("active"));
		expect(painted(renderFor("mobile.sidebar.section.today", {}, "fr"))).toBe(
			false,
		);
		expect(painted(renderFor("mobile.time.bucket.yesterday", {}, "fr"))).toBe(
			true,
		);
	});

	it("follows fr → ur without the minute tick", async () => {
		for (const key of HEADERS) {
			// Guard: a header whose fr and ur (or ur and English) read the same
			// could pass without any repaint.
			expect(renderFor(key, {}, "fr")).not.toBe(renderFor(key, {}, "ur"));
			expect(renderFor(key, {}, "ur")).not.toBe(renderFor(key, {}, "en"));
		}
		frame("fr", 2);
		await act(async () =>
			root.render(
				createElement(ConversationsPane, {
					currentSessionId: "unread-one",
					onClose: () => undefined,
					onNavigate: () => undefined,
					onNewChat: () => undefined,
					homeDirectory: "/home/me",
				} as unknown as Parameters<typeof ConversationsPane>[0]),
			),
		);
		for (const key of HEADERS) {
			expect(painted(renderFor(key, {}, "fr"))).toBe(true);
		}

		expect(host.selected).toEqual(["unread-one"]);
		host.selected = [];
		host.texts = [];
		await act(async () => frame("ur", 3));
		expect(host.selected).toEqual(["unread-one"]);
		for (const key of HEADERS) {
			expect(painted(renderFor(key, {}, "ur"))).toBe(true);
			expect(painted(renderFor(key, {}, "fr"))).toBe(false);
		}
	});
});
