import { createRequire } from "node:module";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversation as makeConversation } from "@/team-bridge/__tests__/fixtures";
import type { Conversation, Message } from "@/team-bridge/contract";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	platformOs: "ios" as "ios" | "android" | "web",
	params: {} as Record<string, string | undefined>,
	conversations: [] as Conversation[],
	replyThread: undefined as
		| {
				root?: Message;
				replies: Message[];
				state: "idle" | "loading" | "ready" | "error";
				moreAfterSeq: number | null;
		  }
		| undefined,
	testIDs: new Set<string>(),
	renderItem: undefined as ((row: { item: unknown }) => unknown) | undefined,
	texts: [] as string[],
	presses: new Map<string, () => void>(),
	composerPlaceholder: undefined as string | undefined,
	input: { value: "", onChangeText: (_value: string) => {} },
	subscribe: vi.fn(async (_receive: unknown) => () => {}),
	current: vi.fn(),
	push: vi.fn(),
	replace: vi.fn(),
	setParams: vi.fn(),
	openBrowserAsync: vi.fn(async () => ({ type: "opened" })),
	actions: {
		watchMessages: () => () => undefined,
		messageArrived: vi.fn(),
		refreshUnread: vi.fn(),
		loadOrganization: vi.fn(async () => undefined),
		loadThread: vi.fn(async () => undefined),
		loadOlder: vi.fn(async () => undefined),
		loadReplyThread: vi.fn(async () => undefined),
		loadMoreReplies: vi.fn(async () => undefined),
		markRead: vi.fn(async () => true),
		markReplyThreadRead: vi.fn(async () => true),
		sendReply: vi.fn(async () => undefined),
		setNotify: vi.fn(async () => undefined),
		adopt: vi.fn(),
	},
}));

vi.mock("expo-constants", () => ({
	default: { expoConfig: {} },
}));
vi.mock("expo-crypto", () => ({
	randomUUID: () => "00000000-0000-4000-8000-000000000000",
}));
vi.mock("expo-router", async () => {
	const { useEffect } = await import("react");
	return {
		useLocalSearchParams: () => host.params,
		useNavigationContainerRef: () => ({
			isReady: () => true,
			getCurrentRoute: host.current,
			addListener: () => () => {},
		}),
		useFocusEffect: (effect: () => undefined | (() => void)) => {
			useEffect(effect, [effect]);
		},
		useRouter: () => ({
			canGoBack: () => true,
			back: vi.fn(),
			replace: host.replace,
			push: host.push,
			setParams: host.setParams,
		}),
	};
});
vi.mock("expo-web-browser", () => ({
	openBrowserAsync: host.openBrowserAsync,
}));
vi.mock("react-native", () => ({
	Platform: {
		get OS() {
			return host.platformOs;
		},
	},
	AppState: {
		currentState: "active",
		addEventListener: () => ({ remove: () => undefined }),
	},
	Animated: {
		Value: class {
			setValue() {}
		},
		View: ({ children }: { children?: ReactNode }) => children ?? null,
		timing: () => ({ start: () => undefined }),
	},
	Easing: { out: () => () => 0, cubic: () => 0 },
	FlatList: ({
		testID,
		ListEmptyComponent,
		renderItem,
	}: {
		testID?: string;
		ListEmptyComponent?: ReactNode;
		renderItem?: (row: { item: unknown }) => unknown;
	}) => {
		host.renderItem = renderItem;
		if (testID) host.testIDs.add(testID);
		return ListEmptyComponent ?? null;
	},
	RefreshControl: () => null,
	Pressable: ({
		children,
		testID,
		onPress,
	}: {
		children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
		testID?: string;
		onPress?: () => void;
	}) => {
		if (testID) host.testIDs.add(testID);
		if (testID && onPress) host.presses.set(testID, onPress);
		return typeof children === "function"
			? children({ pressed: false })
			: (children ?? null);
	},
	View: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		if (testID) host.testIDs.add(testID);
		return children ?? null;
	},
	Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		if (testID) host.testIDs.add(testID);
		if (typeof children === "string") host.texts.push(children);
		return children ?? null;
	},
}));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("lucide-react-native", () => ({
	Bell: () => null,
	BellOff: () => null,
	Check: () => null,
	Globe: () => null,
	ArrowUp: () => null,
	Paperclip: () => null,
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useLocaleFrame: () => "en",
	useConnection: () => ({
		radientAccountId: "acct_me",
		coldStartSettled: true,
	}),
}));
vi.mock("@/features/session/components/attach-sheet", () => ({
	AttachSheet: () => null,
}));
vi.mock("@/features/session/components/markdown", () => ({
	Markdown: () => null,
}));
vi.mock("@/features/session/text-selection", () => ({
	activeTextSelection: () => null,
	leafSelectable: () => false,
	subscribeTextSelection: () => () => undefined,
	textSelectionContainerScroll: () => undefined,
	textSelectionContainerTouch: () => undefined,
	textSelectionContainerTouchCancel: () => undefined,
	textSelectionContainerTouchEnd: () => undefined,
	usesSelectionMode: () => false,
}));
vi.mock("@/features/session/use-camera-visit", () => ({
	useCameraVisit: () => ({}),
}));
vi.mock("@/state/ui-store", () => ({
	useUiStore: () => () => undefined,
}));
vi.mock("@/team-bridge/drafts", () => ({
	clearTeamBridgeDraft: () => undefined,
	readTeamBridgeDraft: () => ({ text: "", tokens: [] }),
	teamBridgeDraftKey: () => "draft_key",
	writeTeamBridgeDraft: () => undefined,
}));
vi.mock("@/features/sessions/workspace-drawer-context", () => ({
	useWorkspaceDrawer: () => ({ visible: false }),
}));
vi.mock("@/team-bridge/push", () => ({
	subscribeTeamBridgeTaps: host.subscribe,
	setWatchedThread: vi.fn(),
}));
vi.mock("@/team-bridge/delivered-reads", () => ({
	matchesBridgeAccount: vi.fn(),
}));
const bridge = {
	hub: {},
	actions: host.actions,
	isActive: () => true,
	store: {
		getState: () => ({
			selfAccountId: "acct_me",
			selectedTenantId: "tnt_a",
			organizations: [{ tenantId: "tnt_a" }],
		}),
	},
};
vi.mock("@/team-bridge/provider", () => ({
	useTeamBridge: () => bridge,
	useTeamBridgeState: <T,>(selector: (state: Record<string, unknown>) => T) =>
		selector({
			gate: "open",
			selfAccountId: "acct_me",
			organizations: [
				{ tenantId: "tnt_a", name: "Acme", readOnly: false, unread: 0 },
			],
			orgs: {
				tnt_a: {
					conversations: host.conversations,
					conversationsState: "ready",
					people: [],
					peopleState: "ready",
				},
			},
			threads: {},
			replyThreads: host.replyThread
				? { "tnt_a/bcv_ext/bcm_1": host.replyThread }
				: {},
			attachments: null,
			blocked: new Map(),
		}),
}));
vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => true,
	useShadow: () => null,
	useTheme: () => ({ theme: "light" }),
	useTokenColor: () => "#000000",
}));
vi.mock("@/ui/components/alert", () => ({
	Alert: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		if (testID) host.testIDs.add(testID);
		if (typeof children === "string") host.texts.push(children);
		return children ?? null;
	},
}));
vi.mock("@/ui/components/badge", () => ({
	Badge: ({ label }: { label: string }) => {
		host.texts.push(label);
		return label;
	},
}));
vi.mock("@/ui/components/button", () => ({
	Button: ({
		label,
		testID,
		onPress,
	}: {
		label: string;
		testID: string;
		onPress: () => void;
	}) => {
		host.testIDs.add(testID);
		host.presses.set(testID, onPress);
		host.texts.push(label);
		return null;
	},
}));
vi.mock("@/ui/components/chrome-surface", () => ({
	useChromeGlass: () => false,
}));
vi.mock("@/ui/components/screen", () => ({
	Screen: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		if (testID) host.testIDs.add(testID);
		return children ?? null;
	},
}));
vi.mock("@/ui/components/sheet", () => ({ Sheet: () => null }));
vi.mock("@/ui/components/skeleton", () => ({ Skeleton: () => null }));
vi.mock("@/ui/layout", () => ({
	TOUCH_FLOOR: 44,
	useCompactChrome: () => false,
}));
vi.mock("@/ui/motion", () => ({
	DURATIONS: { draw: 0 },
	effectiveDuration: () => 0,
	useReducedMotion: () => true,
}));
vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});
vi.mock("./alert-card", () => ({ AlertCard: () => null }));
vi.mock("./attachment-source", () => ({
	pasteTeamBridgeImage: vi.fn(),
	pickTeamBridgeImages: vi.fn(),
	prepareTeamBridgeImage: vi.fn(),
	releaseTeamBridgeSource: vi.fn(),
	takeTeamBridgePhoto: vi.fn(),
}));
vi.mock("./attachment-views", () => ({
	ComposerAttachments: () => null,
	MessageAttachments: () => null,
}));
vi.mock("./block-boundary", () => ({
	BlockBoundary: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("./composer-dock", () => ({
	BridgeComposerDock: ({
		children,
		testID,
	}: {
		children?: ReactNode;
		testID?: string;
	}) => {
		if (testID) host.testIDs.add(testID);
		return children ?? null;
	},
}));
vi.mock("./drawer-adapter", () => ({
	BridgeThreadDrawerButton: () => null,
}));
vi.mock("./embedded", () => ({ useEmbeddedBridge: () => null }));
vi.mock("./gate", () => ({
	RADIENT_CONSOLE_TEAM_URL: "https://console.radienthq.com/dashboard/team",
	BridgeBack: () => null,
	BridgeGate: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("./last-target-hooks", () => ({
	useRememberedThread: () => undefined,
}));
vi.mock("./mentions/mention-strip", () => ({
	MentionNotice: () => null,
	MentionStrip: () => null,
	mentionNoticeText: () => "",
}));
vi.mock("./mentions/use-mentions", () => ({
	useMentions: () => ({
		view: null,
		notice: null,
		dismissNotice: () => undefined,
		onChangeText: () => undefined,
		onSelectionChange: () => undefined,
		selection: undefined,
		pick: () => undefined,
		suspend: () => undefined,
	}),
}));
vi.mock("./message-actions-sheet", () => ({
	bridgeSelectionId: () => "sel",
	messageActionAccessibility: () => ({}),
	useMessageActions: () => ({
		controller: { reactable: false, open: () => undefined },
		openMessageId: null,
		sheet: null,
	}),
}));
vi.mock("./message-delivery", () => ({ MessageDelivery: () => null }));
vi.mock("./profile-card", () => ({
	ProfileAuthorName: () => null,
	ProfileAuthorPhoto: () => null,
	ProfileSheet: () => null,
	UnknownSenderAvatar: () => null,
}));
vi.mock("./reaction-pills", () => ({ ReactionPills: () => null }));
vi.mock("./reply-thread-chip", () => ({ ReplyThreadChip: () => null }));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("@/ui/components/textarea", () => ({
	Textarea: (props: typeof host.input & { placeholder?: string }) => {
		host.input = props;
		host.composerPlaceholder = props.placeholder;
		return null;
	},
}));
vi.mock("./use-thread-anchor", () => ({
	useThreadAnchor: () => ({
		pending: false,
		highlightId: null,
		highlightPhase: null,
		followChanged: () => undefined,
	}),
}));

const { TeamBridgeTapRouting } = await import("./tap-routing");
const { default: TeamBridgeThreadScreen } = await import("./thread-screen");
const { default: TeamBridgeReplyThreadScreen } = await import(
	"./reply-thread-screen"
);
const { RADIENT_CONSOLE_TEAM_URL } = await import("./gate");

const strictLockConversation: Conversation = makeConversation({
	id: "bcv_ext",
	tenant_id: "tnt_a",
	name: "partner-launch",
	external: true,
	tenant_access_state: "inactive_plan_required",
	tenant_can_post: false,
	connected_tenants: [
		{
			tenant_id: "tnt_a",
			tenant_name: "Acme",
			role: "host",
			status: "inactive",
			is_self: true,
		},
		{
			tenant_id: "tnt_b",
			tenant_name: "Partner Co",
			role: "member",
			status: "active",
			is_self: false,
		},
	],
});

const activeExternalConversation: Conversation = makeConversation({
	...strictLockConversation,
	tenant_access_state: "active",
	tenant_can_post: true,
});

const sampleRoot: Message = {
	id: "bcm_1",
	conversation_id: "bcv_ext",
	seq: 5,
	sender: { account_id: "acct_partner", kind: "human", display_label: "Sam" },
	body: "Hello from partner",
	origin: "human",
	created_at: "2026-12-16T10:00:00Z",
};

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

async function mount(node: ReactNode) {
	host.testIDs.clear();
	host.texts.length = 0;
	host.presses.clear();
	host.renderItem = undefined;
	host.composerPlaceholder = undefined;
	await act(async () => {
		root.render(node);
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	host.platformOs = "ios";
	host.params = {
		tenantId: "tnt_a",
		id: "bcv_ext",
		conversationId: "bcv_ext",
		rootId: "bcm_1",
	};
	host.conversations = [strictLockConversation];
	host.replyThread = {
		root: sampleRoot,
		replies: [],
		state: "ready",
		moreAfterSeq: null,
	};
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

/* `VaultChips` looks nothing up outside an `internal` scope, and the row passes
 *  on what its screen decided. This pins that decision: a screen that sent a
 *  constant would put credential metadata in an external channel. */
describe("the Vault scope each screen gives its rows", () => {
	const internal = makeConversation({ id: "bcv_ext", tenant_id: "tnt_a" });
	const screens = {
		conversation: TeamBridgeThreadScreen,
		"reply thread": TeamBridgeReplyThreadScreen,
	};
	const cases = [
		["internal", "internal", [internal]],
		["external", "flagged external", [activeExternalConversation]],
		[
			"external",
			"connected to another organization without the flag",
			[{ ...activeExternalConversation, external: undefined }],
		],
	] as const;
	it.each(
		(Object.keys(screens) as (keyof typeof screens)[]).flatMap((screen) =>
			cases.map(([scope, room, rows]) => [screen, scope, room, rows] as const),
		),
	)("%s: %s when the room is %s", async (screen, scope, _room, rows) => {
		host.conversations = [...rows];
		const Screen = screens[screen];
		await mount(<Screen />);
		const row = host.renderItem?.({
			item: { type: "message", key: sampleRoot.id, message: sampleRoot },
		}) as { props: Record<string, unknown> } | undefined;
		expect(row?.props).toMatchObject({
			vaultScope: scope,
			viewerId: "acct_me",
		});
	});

	it("treats a room that has not loaded as unknown, or draws no rows at all", async () => {
		host.conversations = [];
		// A push can open a thread before its conversation is known.
		await mount(<TeamBridgeReplyThreadScreen />);
		const row = host.renderItem?.({
			item: { type: "message", key: sampleRoot.id, message: sampleRoot },
		}) as { props: Record<string, unknown> } | undefined;
		expect(row?.props.vaultScope).toBe("unknown");
		// The conversation screen holds its list back until then.
		await mount(<TeamBridgeThreadScreen />);
		expect(host.renderItem).toBeUndefined();
	});
});

describe("Crossing thread & reply-thread regressions (MAJOR-3, D2, D3, D4)", () => {
	it("skips loadThread polling on Strict Lock inactive_plan_required and gates Console CTA to web", async () => {
		host.platformOs = "ios";
		await mount(<TeamBridgeThreadScreen />);
		expect(host.actions.loadThread).not.toHaveBeenCalled();
		expect(host.testIDs.has(SURFACE.teamBridgeExternalBanner)).toBe(true);
		expect(host.testIDs.has(SURFACE.teamBridgeInactiveNotice)).toBe(true);
		expect(host.testIDs.has(CONTROL.teamBridgeInactiveConsole)).toBe(false);
		expect(host.texts).toContain(
			"This external channel is inactive. Manage your organization in the Radient Console to resume messaging.",
		);

		host.platformOs = "web";
		await act(async () => root.unmount());
		root = createRoot(dom.container as Element);
		await mount(<TeamBridgeThreadScreen />);
		expect(host.actions.loadThread).not.toHaveBeenCalled();
		expect(host.testIDs.has(CONTROL.teamBridgeInactiveConsole)).toBe(true);
		expect(host.texts).toContain(
			"Inactive. Subscribe in Radient Console to resume posting in this external channel.",
		);
		await act(async () => {
			host.presses.get(CONTROL.teamBridgeInactiveConsole)?.();
		});
		expect(host.openBrowserAsync).toHaveBeenCalledWith(
			RADIENT_CONSOLE_TEAM_URL,
		);
	});

	it("keeps the external channel composer placeholder compact without unbounded org names (D2)", async () => {
		host.conversations = [activeExternalConversation];
		await mount(<TeamBridgeThreadScreen />);
		expect(host.texts).toContain("External channel · Partner Co");
		expect(host.composerPlaceholder).toBe("Message external channel");
	});

	it("keeps an edited reply and its retry identity through a channel notification and Back", async () => {
		// Expo stack keys drive the mounted reply screen and composer. Simulate
		// the OS event and edit via the native field's onChangeText boundary.
		const { StackRouter } = createRequire(import.meta.url)(
			"expo-router/build/react-navigation/routers/index.js",
		);
		const channel = "team-bridge/[tenantId]/[conversationId]";
		const reply = `${channel}/thread/[rootId]`;
		const config = {
			routeNames: [channel, reply],
			routeParamList: { [reply]: host.params },
			routeGetIdList: {},
		};
		const router = StackRouter({ initialRouteName: reply });
		let stack = router.getInitialState(config);
		const original = stack.routes[0].key;
		const dispatch = (type: string, params?: object) => {
			stack = router.getStateForAction(
				stack,
				{ type, payload: { name: channel, params } },
				config,
			);
		};
		host.current.mockImplementation(() => stack.routes[stack.index]);
		host.setParams.mockImplementation((params) =>
			dispatch("SET_PARAMS", params),
		);
		host.push.mockImplementation(() => dispatch("PUSH"));
		host.replace.mockImplementation(() => dispatch("REPLACE"));
		host.conversations = [activeExternalConversation];
		const render = () =>
			mount(
				<>
					<TeamBridgeTapRouting />
					{stack.routes.map((route: { name: string; key: string }) =>
						route.name === reply ? (
							<TeamBridgeReplyThreadScreen key={route.key} />
						) : null,
					)}
				</>,
			);
		await render();
		const receive = host.subscribe.mock.calls[0]?.[0] as (push: object) => void;
		const push = {
			tenantId: "tnt_a",
			conversationId: "bcv_ext",
			messageId: "bcm_6",
			seq: 6,
		};
		await act(async () => host.input.onChangeText("Hold for review"));
		host.actions.sendReply.mockRejectedValueOnce(new Error("lost response"));
		await act(async () => host.presses.get(CONTROL.teamBridgeSend)?.());
		expect(host.input.value).toBe("Hold for review");
		await act(async () => receive({ ...push, threadRootId: "bcm_1" }));
		expect(stack.routes[stack.index].key).toBe(original);
		await act(async () => receive(push));
		await render();
		expect(stack.routes[stack.index].name).toBe(channel);
		expect(stack.routes[0].key).toBe(original);
		dispatch("GO_BACK");
		await render();
		expect(host.input.value).toBe("Hold for review");
		await act(async () => host.presses.get(CONTROL.teamBridgeSend)?.());
		expect(host.actions.sendReply).toHaveBeenCalledTimes(2);
		expect(host.actions.sendReply.mock.calls[1]).toEqual(
			host.actions.sendReply.mock.calls[0],
		);
		expect(host.input.value).toBe("");
	});

	it("holds back reply composer on cold open and blocks reply polling with Strict Lock cues (D3)", async () => {
		// Cold open before org conversations resolve: never flashes an enabled reply composer.
		host.conversations = [];
		await mount(<TeamBridgeReplyThreadScreen />);
		expect(host.testIDs.has(SURFACE.teamBridgeReplyComposer)).toBe(false);

		// Strict Lock inactive channel: skips loadReplyThread and renders external + inactive cues.
		vi.clearAllMocks();
		host.conversations = [strictLockConversation];
		host.platformOs = "web";
		await act(async () => root.unmount());
		root = createRoot(dom.container as Element);
		await mount(<TeamBridgeReplyThreadScreen />);
		expect(host.actions.loadReplyThread).not.toHaveBeenCalled();
		expect(host.testIDs.has(SURFACE.teamBridgeExternalBanner)).toBe(true);
		expect(host.testIDs.has(SURFACE.teamBridgeInactiveNotice)).toBe(true);
		expect(host.testIDs.has(CONTROL.teamBridgeInactiveConsole)).toBe(true);
	});
});
