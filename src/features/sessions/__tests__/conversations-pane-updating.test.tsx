/**
 * Mounted drawer proof: the Agents drawer says `Updating…` with a live spinner
 * while the latest chats are actively being fetched, and keeps the honest static
 * `Last updated …` sentence when the stream is stalled rather than fetching.
 *
 * WHY MOUNTED, WITH THE REAL `ConnectionPill` AND REAL `listStore`. The defect was
 * an interaction between `pillState`, `stale` after a warm-cache paint, and
 * `ConnectionPill`'s message override: unit tests of `pillState` alone passed
 * while the painted pill said "Last updated 6h ago." over a connecting stream.
 * Here `listStore` is the real store (warm cache via `applyFrame(..., "cache")` +
 * `markStale()`), `ConnectionPill` is the shipped component, `FlatList` renders
 * the pane's real `refreshControl` and `ListHeaderComponent`, and text is read
 * back from the rendered DOM tree's text nodes. Only `ActivityIndicator` is a
 * boundary stand-in (`react-native` does not load in Node); it mounts real host
 * nodes and records its active instances so "spinner rendered" is observed.
 */
import { act, createElement, Fragment, type ReactNode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import type { SessionSummary } from "@/contracts";
import { renderFor, resetLocaleSource, setLocaleSource } from "@/i18n";
import { createConfigStore } from "@/state/config-store";
import { createListStore, type ListStore } from "@/state/list-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { LARGE_TEXT_SCALE } from "@/ui/text-scale";

const NOW_MS = 1_800_000_000_000;
const SIX_H_MS = 6 * 60 * 60 * 1000;

const host = vi.hoisted(() => ({
	list: null as unknown as ReturnType<typeof createListStore>,
	store: null as unknown as ReturnType<typeof createConfigStore>,
	appState: null as ((state: string) => void) | null,
	route: { kind: "lan" } as unknown,
	relayClient: { synthetic: true } as unknown,
	effectiveScale: 1,
	conn: {
		refreshList: () => Promise.resolve(),
		relay: null as unknown as () => unknown,
		busy: false,
		streamHealth: "live" as string,
		lastError: null as unknown,
		refreshingList: false,
	},
	refreshControlProps: null as { refreshing?: boolean } | null,
	spinners: new Set<{ color?: string; size?: unknown }>(),
}));

function domText(node: unknown): string {
	const n = node as {
		nodeType?: number;
		nodeValue?: string | null;
		childNodes?: unknown[];
	};
	if (n.nodeType === 3) return n.nodeValue ?? "";
	return (n.childNodes ?? []).map(domText).join("");
}

function Recorder(props: Record<string, unknown>): ReactNode {
	const children =
		typeof props.children === "function"
			? (props.children as (state: { pressed: boolean }) => ReactNode)({
					pressed: false,
				})
			: (props.children as ReactNode);
	return createElement(Fragment, null, children ?? null);
}

function FakeActivityIndicator(props: {
	color?: string;
	size?: unknown;
}): ReactNode {
	useEffect(() => {
		const entry = { color: props.color, size: props.size };
		host.spinners.add(entry);
		return () => {
			host.spinners.delete(entry);
		};
	});
	return createElement("div");
}

function FakeRefreshControl(props: { refreshing?: boolean }): ReactNode {
	host.refreshControlProps = props;
	return null;
}

/** Renders the list's refresh control, header and rows the way a list view does. */
function FlatList(props: {
	data: readonly unknown[];
	renderItem: (info: { item: unknown; index: number }) => ReactNode;
	keyExtractor?: (item: unknown, index: number) => string;
	ListHeaderComponent?: ReactNode;
	refreshControl?: ReactNode;
}): ReactNode {
	return createElement(
		Fragment,
		null,
		props.refreshControl ?? null,
		props.ListHeaderComponent ?? null,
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
	ActivityIndicator: FakeActivityIndicator,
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
	RefreshControl: FakeRefreshControl,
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
		dispatch: () => undefined,
	}),
}));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: (role: string) => (role === "info" ? "#2563eb" : "#111111"),
	useReducedMotion: () => true,
	useKeyboardAppearance: () => "light",
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: host.effectiveScale }),
}));
vi.mock("@/features/auth/connection-provider", () => ({
	listStore: { getState: () => host.list.getState() },
	useLocaleFrame: () => useStore(host.store, (state) => state.language),
	useConnection: () => host.conn,
	useConnectionState: (
		selector: (state: { route: unknown }) => unknown,
	): unknown => selector({ route: host.route }),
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
	SessionRow: () => null,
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
vi.mock("@/ui/components/sheet", () => ({ Sheet: () => null }));
vi.mock("@/ui/components/empty-state", () => ({ EmptyState: () => null }));
vi.mock("@/ui/components/skeleton", () => ({ Skeleton: () => null }));

const { ConversationsPane } = await import(
	"@/features/sessions/conversations-pane"
);

const session = (id: string): SessionSummary =>
	({
		session_id: id,
		section: "active",
		pinned: false,
		conversation_name: `Synthetic chat ${id}`,
		cwd: "/home/alex",
		model_label: "synthetic/model",
		streaming: false,
		needs_attention: false,
		unseen: false,
		pending_kind: "",
		leaving: "",
		updating: "",
		subagents_running: 0,
		subagents_queued: 0,
		todos_open: 0,
		mtime: NOW_MS / 1000 - 3600,
		completion_kind: "",
		tags: [],
	}) as unknown as SessionSummary;

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
	vi.useFakeTimers({ now: NOW_MS });
	host.store = createConfigStore({ now: () => 1 });
	setLocaleSource(() => host.store.getState().language);
	host.list = createListStore();
	host.route = { kind: "lan" };
	host.relayClient = { synthetic: true };
	host.effectiveScale = 1;
	host.conn.busy = false;
	host.conn.streamHealth = "live";
	host.conn.lastError = null;
	host.conn.refreshingList = false;
	host.conn.relay = () => host.relayClient;
	host.refreshControlProps = null;
	host.spinners = new Set();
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

const draw = async () => {
	await act(async () =>
		root.render(
			createElement(ConversationsPane, {
				onClose: () => undefined,
				onNavigate: () => undefined,
				onNewChat: () => undefined,
			}),
		),
	);
};

const text = () => domText(dom.container);
const updatingCopy = () => renderFor("mobile.sidebar.updating", {}, "en");

it("paints Updating… + spinner (not Last updated) on a stale 6h warm cache while streamHealth is live, then switches to Last updated when degraded", async () => {
	// Warm-cache paint from disk: `origin: "cache"` keeps `liveFrameAt` null.
	host.list
		.getState()
		.applyFrame(
			{ sessions: [session("cached-1")], degraded: [] },
			NOW_MS - SIX_H_MS,
			undefined,
			"cache",
		);
	host.list.getState().markStale();
	expect(host.list.getState().stale).toBe(true);
	expect(host.list.getState().liveFrameAt).toBeNull();

	for (const health of ["live", "connecting"]) {
		host.conn.streamHealth = health;
		host.spinners.clear();
		await draw();

		expect(updatingCopy()).toBe("Updating…");
		expect(text()).toContain("Updating…");
		expect(text()).not.toContain("Last updated");
		expect(host.spinners.size).toBe(1);
		// The pill uses the info token's dot color on its spinner.
		expect([...host.spinners][0]?.color).toBe("#2563eb");

		// Stream stalls/backing off: spinner stops, honest age sentence returns.
		host.conn.streamHealth = "degraded";
		await draw();
		expect(text()).not.toContain("Updating…");
		expect(host.spinners.size).toBe(0);
		expect(text()).toContain("Last updated");
		expect(text()).toContain("6h ago");
	}
});

it("keeps the short age line below the Updating pill at large text only", async () => {
	host.list
		.getState()
		.applyFrame(
			{ sessions: [session("cached-1")], degraded: [] },
			NOW_MS - SIX_H_MS,
			undefined,
			"cache",
		);
	host.list.getState().markStale();

	host.effectiveScale = LARGE_TEXT_SCALE + 0.8;
	await draw();
	expect(text()).toContain("Updating…");
	expect(text()).not.toContain("Last updated");
	// Short age sentence ("6h ago.") is the in-list line, below the pill.
	expect(text()).toContain("6h ago.");
	expect(text()).not.toContain("6h ago..");
});

it("shows Updating… and turns RefreshControl on for a manual refresh on a confirmed-live route", async () => {
	// A confirmed live frame on a healthy live stream: `stale` is false and a live
	// frame exists, so ONLY `refreshingList` can raise the updating UI.
	host.list
		.getState()
		.applyFrame({ sessions: [session("live-1")], degraded: [] }, NOW_MS - 1000);
	expect(host.list.getState().stale).toBe(false);
	expect(host.list.getState().liveFrameAt).not.toBeNull();

	await draw();
	expect(text()).not.toContain("Updating…");
	expect(host.spinners.size).toBe(0);
	expect(host.refreshControlProps?.refreshing).toBe(false);

	host.conn.refreshingList = true;
	await draw();
	expect(text()).toContain("Updating…");
	expect(text()).not.toContain("Last updated");
	expect(host.spinners.size).toBe(1);
	expect(host.refreshControlProps?.refreshing).toBe(true);

	host.conn.refreshingList = false;
	await draw();
	expect(text()).not.toContain("Updating…");
	expect(host.spinners.size).toBe(0);
	expect(host.refreshControlProps?.refreshing).toBe(false);
});

it("keeps a stopped refusal on Offline, not Updating…, with the stale line preserved", async () => {
	host.list
		.getState()
		.applyFrame(
			{ sessions: [session("live-1")], degraded: [] },
			NOW_MS - SIX_H_MS,
		);
	host.list.getState().markStale();
	host.conn.streamHealth = "offline";
	host.conn.lastError = { kind: "unauthorized", summary: "Synthetic refusal" };
	await draw();
	expect(text()).not.toContain("Updating…");
	expect(host.spinners.size).toBe(0);
	expect(text()).toContain("Offline.");
	expect(text()).toContain("Last updated");
});
