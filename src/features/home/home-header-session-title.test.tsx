import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installDomShim } from "@/testing/dom-shim";

vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("expo-web-browser", () => ({
	openBrowserAsync: async () => ({}),
}));

/**
 * Home's adopted-session header on the REAL component tree: real `Home`, real
 * `StartupTranscript`, real `Screen`, real `SessionHealthControl` and real
 * `SessionHealthControl`'s `Sheet` wiring (host `Sheet`/`HeaderComputerChip`
 * leaves mocked only to record visibility / mount in Node's DOM shim).
 *
 * `useSessionRuntime` is mocked with ONE external store subscription per hook
 * call, so tests measure the real subscription count and the real render counts
 * of Home vs `StartupTranscript` — no network, no relay child process.
 */

type MountedEntry = { count: number; props: Record<string, unknown> };

const cloud = vi.hoisted(() => ({
	signedIn: false,
	push: vi.fn(),
	send: () => {},
	grant: {
		accountId: "test-cloud",
		generation: "test-generation",
		current: () => true,
		access: async () => "synthetic",
	},
}));
const host = vi.hoisted(() => {
	const mounted = new Map<string, MountedEntry>();
	/* A stable host primitive component per tag (created ONCE at mock init, never
	 * per render — a new component type per render would remount subtrees).
	 * Tracks both mounted instance count per testID and the latest render's props
	 * (so `onPress` closures are never stale after an update). */
	const makeHost =
		(ReactNS: typeof import("react"), tag: string) =>
		(props: Record<string, unknown>) => {
			const id = typeof props.testID === "string" ? props.testID : undefined;
			ReactNS.useEffect(() => {
				if (id === undefined) return;
				const prev = mounted.get(id);
				mounted.set(id, { count: (prev?.count ?? 0) + 1, props });
				return () => {
					const cur = mounted.get(id);
					if (cur === undefined) return;
					if (cur.count <= 1) mounted.delete(id);
					else mounted.set(id, { count: cur.count - 1, props: cur.props });
				};
			}, [id]);
			ReactNS.useEffect(() => {
				if (id === undefined) return;
				const cur = mounted.get(id);
				if (cur !== undefined) mounted.set(id, { ...cur, props });
			});
			return ReactNS.createElement(
				tag,
				null,
				(props.label as ReactNode) ?? null,
				props.children as ReactNode,
			);
		};

	return {
		mounted,
		makeHost,
		width: 393,
		height: 852,
		scale: 1,
		split: false,
		compact: false,
		tunnelId: "computer-1" as string | null,
		screenProps: [] as Record<string, unknown>[],
		screenTitles: [] as (string | undefined)[],
		startupProps: [] as Record<string, unknown>[],
		sheetProps: [] as Record<string, unknown>[],
		listEntries: [] as number[],
		splitViewRenders: [] as number[],
		sessionIds: {} as Record<string, RuntimeSeed>,
	};
});

type RuntimeSeed = {
	conversationName?: string;
	streaming?: boolean;
	waiting?: boolean;
	link?: "up" | "retrying" | "stopped";
	turnActionsReady?: boolean;
	degraded?: boolean;
	tokenCount?: number;
	entries?: readonly unknown[];
};

const buildRuntime = (seed: RuntimeSeed): Record<string, unknown> => ({
	source: { kind: "live" },
	projection:
		seed.conversationName === undefined && seed.degraded === undefined
			? null
			: {
					conversation_name: seed.conversationName ?? "",
					ended: false,
					degraded: seed.degraded ?? false,
					pid: 4321,
					heartbeat_stale: false,
					pending: seed.waiting ? { kind: "approval", id: "pending-1" } : null,
					streaming: seed.streaming ?? false,
					activity: [],
					activity_started_s: 50,
					total_tokens: seed.tokenCount ?? 10,
					transcript: [],
				},
	entries: seed.entries ?? [],
	streaming: seed.streaming ?? false,
	turnActionsReady: seed.turnActionsReady ?? true,
	link: seed.link ?? "up",
	streamingRowId: null,
	streamArrivalEpoch: null,
	streamArrivalTail: null,
	projectionPid: 4321,
	supplements: [],
	loadImage: async () => null,
	loadSupplementDocument: () => undefined,
	loadSupplementFile: () => undefined,
	loadSupplementSound: () => undefined,
	supplementCommand: () => undefined,
});

const bus = vi.hoisted(() => ({
	listeners: new Set<() => void>(),
	hookCalls: [] as string[],
	current: {} as Record<string, unknown>,
	currentSessionId: "",
}));

vi.mock("@/features/session/use-session", async () => {
	const { useSyncExternalStore } = await import("react");
	return {
		useSessionRuntime: (sessionId: string) => {
			bus.hookCalls.push(sessionId);
			return useSyncExternalStore(
				(listener: () => void) => {
					bus.listeners.add(listener);
					return () => {
						bus.listeners.delete(listener);
					};
				},
				() => bus.current,
				() => bus.current,
			);
		},
	};
});

vi.mock("react-native", async () => {
	const ReactNS = await import("react");
	const { createElement } = ReactNS;
	const HostDiv = host.makeHost(ReactNS, "div");
	const HostSpan = host.makeHost(ReactNS, "span");
	return {
		Platform: {
			OS: "web",
			select: (m: Record<string, unknown>) => ("web" in m ? m.web : m.default),
		},
		Dimensions: {
			get: () => ({
				width: host.width,
				height: host.height,
				scale: 3,
				fontScale: 1,
			}),
		},
		useWindowDimensions: () => ({
			width: host.width,
			height: host.height,
			scale: 3,
			fontScale: 1,
		}),
		View: HostDiv,
		Pressable: HostDiv,
		ScrollView: HostDiv,
		Text: HostSpan,
		Image: () => null,
		AccessibilityInfo: { announceForAccessibility: () => {} },
		Keyboard: { dismiss: () => {}, addListener: () => ({ remove: () => {} }) },
		Modal: ({
			visible,
			children,
		}: {
			visible?: boolean;
			children?: ReactNode;
		}) => (visible ? createElement("div", null, children) : null),
	};
});

vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

vi.mock("expo-router", async () => {
	const { useEffect } = await import("react");
	const router = { push: cloud.push, replace: () => {}, back: () => {} };
	return {
		useRouter: () => router,
		useIsFocused: () => true,
		useFocusEffect: (cb: () => (() => void) | undefined) => {
			useEffect(() => cb(), [cb]);
		},
	};
});

vi.mock("@/ui/components/icon-button", async () => ({
	IconButton: host.makeHost(await import("react"), "div"),
}));
vi.mock("lucide-react-native", () => ({
	Cloud: () => null,
	ChevronDown: () => null,
	Gauge: () => null,
	X: () => null,
	Check: () => null,
	Bell: () => null,
	BellDot: () => null,
}));

vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({
		relay: () => null,
		radientSignedIn: cloud.signedIn,
		radientAccountId: cloud.signedIn ? cloud.grant.accountId : null,
		cloudGrant: cloud.signedIn ? cloud.grant : null,
		refusal: null,
		refreshComputers: async () => {},
		signInWithRadient: async () => {},
		signInState: { kind: "idle" },
		signInDiagnostics: null,
		mfaRequirement: null,
		transient: null,
		retry: async () => {},
		busy: false,
		coldStartSettled: true,
		savedTunnel: null,
		restoredAccount: null,
		resumeClock: 0,
	}),
	useConnectionState: <T,>(selector: (s: Record<string, unknown>) => T): T =>
		selector({
			computers: [],
			tunnelId: host.tunnelId,
			route: null,
			phase: "live",
		}),
	useListState: <T,>(selector: (s: Record<string, unknown>) => T): T =>
		selector({
			notifications: [],
			capabilities: null,
			liveFrameAt: null,
			stale: false,
			connectionGeneration: 1,
			sessions: [],
			drawerReads: {},
		}),
	useLocaleFrame: () => "en",
	listStore: { getState: () => ({ beginDrawerVisit: () => {} }) },
}));

vi.mock("@/features/auth/computer-entry-points", async () => {
	const ReactNS = await import("react");
	return { HeaderComputerChip: host.makeHost(ReactNS, "div") };
});
vi.mock("@/features/auth/refusal", () => ({ homeNamedRefusal: () => null }));
vi.mock("@/features/auth/sign-in-panel", () => ({ SignInPanel: () => null }));
vi.mock("@/features/auth/transient-notice", () => ({
	TransientNotice: () => null,
}));
vi.mock("@/features/home/home-markers", () => ({
	HomeStateMarkers: () => null,
}));

vi.mock("@/features/home/home-pickers", () => ({
	FolderPicker: () => null,
	IdentityPicker: () => null,
	RunSettingsPicker: () => null,
}));
vi.mock("@/features/home/home-splash", () => ({
	HomeRecovery: () => null,
	HomeSplash: () => null,
}));
vi.mock("@/features/home/home-recovery", () => ({
	homeRecoveryKind: () => null,
}));
vi.mock("@/features/home/use-home-drawer", () => ({ useHomeDrawer: () => {} }));
vi.mock("@/features/home/work-list", () => ({ workListSlot: () => null }));

const stableMocks = vi.hoisted(() => ({
	modelSwitch: {
		pickerOpen: false,
		openPicker: () => {},
		closePicker: () => {},
		pick: () => {},
		clear: () => {},
		error: null,
		notice: null,
		send: () => false,
	},
	target: {
		picked: null,
		choose: () => {},
		resolve: () => ({ chosen: null, label: "Default", avatar: null }),
		offered: false,
		roster: [],
		loading: false,
		failure: null,
		recents: [],
		moreRow: null,
		retry: () => {},
		retrying: false,
		reset: () => {},
		invalidate: () => {},
	},
	liveTeamPicker: { row: null, sheet: null },
	voice: { phase: "idle", clearOutcome: () => {} },
	sidebarView: { view: { basis: "recent" } },
	noEchoes: [] as readonly unknown[],
	openTopLevel: () => "route",
	workspaceDrawer: {
		close: () => {},
		newChatRequest: 0,
		consumeNewChatRequest: () => false,
		setAgentsPresentation: () => {},
	},
}));

vi.mock("@/features/home/use-home-model", () => ({
	useHomeModel: () => stableMocks.modelSwitch,
}));
vi.mock("@/features/home/use-start-target", () => ({
	useStartTarget: () => stableMocks.target,
}));

const startupFactory = vi.hoisted(() => ({
	current: null as Record<string, unknown> | null,
	make: (sessionId: string | null) => ({
		snapshot: {
			sessionId,
			selection: null,
			draft: { text: "", images: [] },
			phase: "draft",
			queue: [],
			saving: [],
			delivered: [],
			error: null,
			createRequestId: null,
			recoverySessionId: null,
		},
		coordinator: null,
		parked: [],
		setText: () => {},
		setImages: () => {},
		configure: async () => {},
		send: () => {},
		sendInNewChat: () => {},
		retry: () => {},
		newConversation: async () => () => true,
		restoreQueueToDraft: async () => true,
		discardQueue: async () => true,
		witness: () => {},
	}),
}));
vi.mock("@/features/new-session/use-startup", () => ({
	useStartup: () => startupFactory.current,
}));

vi.mock("@/features/new-session/startup-transcript", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@/features/new-session/startup-transcript")
		>();
	const { createElement } = await import("react");
	return {
		...actual,
		StartupTranscript: (
			props: Parameters<typeof actual.StartupTranscript>[0],
		) => {
			host.startupProps.push(props as unknown as Record<string, unknown>);
			return createElement(actual.StartupTranscript, props);
		},
	};
});

vi.mock("@/features/notifications/notifications-model", () => ({
	notificationsEnabled: () => true,
}));
vi.mock("@/features/session/ask-watch-live", () => ({
	useLiveInboxBadge: () => 0,
}));
vi.mock("@/features/session/attach", () => ({
	readImagesFrom: async () => ({ images: [], notice: null }),
	readPastedImages: async () => [],
	readWebImageFile: async () => ({}),
}));
vi.mock("@/features/session/components/composer", () => ({
	Composer: ({ onSend }: { onSend: () => void }) => {
		cloud.send = onSend;
		return null;
	},
}));
vi.mock("@/features/session/components/live-team-picker", () => ({
	useLiveTeamPicker: () => stableMocks.liveTeamPicker,
}));
vi.mock("@/features/session/composer", () => ({
	attachFailureLine: () => "",
	composerCopy: () => ({ attachError: "" }),
	pasteNothingLine: () => "",
}));
vi.mock("@/features/session/composer-controls", () => ({
	runSettingsSummary: () => "",
}));
vi.mock("@/features/session/live-team", () => ({
	useLiveTeamOwner: () => null,
}));
vi.mock("@/features/session/outbox", () => ({
	OUTBOX_POLICY: { attemptTimeoutMs: 10_000 },
}));
vi.mock("@/features/session/resume-hold", () => ({
	heldTimer: () => () => {},
}));
vi.mock("@/features/session/runtime", () => ({ deviceOnline: () => true }));
vi.mock("@/features/session/use-camera-visit", () => ({
	useCameraVisit: () => () => true,
}));
vi.mock("@/features/session/use-dictation", () => ({
	useHomeDictation: () => stableMocks.voice,
}));
vi.mock("@/features/sessions/conversations-pane", () => ({
	ConversationsPane: () => null,
}));
vi.mock("@/features/sessions/session-navigation", () => ({
	sessionTargetOf: (s: { session_id?: string }) => ({
		pathname: "/session/[id]",
		params: { id: s.session_id ?? "" },
	}),
}));
vi.mock("@/features/sessions/top-level-navigation", () => ({
	useOpenTopLevel: () => stableMocks.openTopLevel,
	sessionTarget: (id: string) => ({
		pathname: "/session/[id]",
		params: { id },
	}),
}));
vi.mock("@/features/sessions/use-sidebar-view", () => ({
	useSidebarView: () => stableMocks.sidebarView,
}));
vi.mock("@/features/sessions/workspace-drawer", async () => {
	const ReactNS = await import("react");
	const { CONTROL } = await import("@/ui/a11y");
	const Base = host.makeHost(ReactNS, "div");
	return {
		WorkspaceDrawerButton: ({ testID, ...rest }: { testID?: string }) =>
			ReactNS.createElement(Base, {
				...rest,
				testID: testID ?? CONTROL.homeSidebar,
			}),
	};
});
vi.mock("@/features/sessions/workspace-drawer-context", () => ({
	useWorkspaceDrawer: () => stableMocks.workspaceDrawer,
}));
vi.mock("@/state/drawer-reads", () => ({ drawerRows: () => [] }));
vi.mock("@/state/ui-store", () => ({
	useUiStore: (selector: (s: { showToast: () => void }) => unknown) =>
		selector({ showToast: () => {} }),
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#111111" }));
vi.mock("@/ui/components/adaptive", async () => {
	const ReactNS = await import("react");
	return {
		ReadableColumn: ({ children }: { children?: ReactNode }) =>
			ReactNS.createElement("div", null, children),
		SplitView: (props: { list?: ReactNode; detail?: ReactNode }) => {
			host.splitViewRenders.push(1);
			return ReactNS.createElement(
				"div",
				null,
				props.list ?? null,
				props.detail ?? null,
			);
		},
	};
});
vi.mock("@/ui/components/alert", async () => ({
	Alert: host.makeHost(await import("react"), "div"),
}));
vi.mock("@/ui/components/button", async () => {
	const ReactNS = await import("react");
	return { Button: host.makeHost(ReactNS, "div") };
});
vi.mock("@/ui/components/chrome-surface", () => ({
	useChromeGlass: () => false,
}));
vi.mock("@/ui/components/refusal-surface", () => ({
	RefusalSurface: () => null,
}));
vi.mock("@/ui/components/screen", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/ui/components/screen")>();
	const { createElement } = await import("react");
	return {
		...actual,
		Screen: (props: Parameters<typeof actual.Screen>[0]) => {
			host.screenProps.push(props as unknown as Record<string, unknown>);
			host.screenTitles.push(props.title);
			return createElement(actual.Screen, props);
		},
	};
});
vi.mock("@/ui/components/sheet", async () => {
	const { createElement } = await import("react");
	return {
		Sheet: (props: Record<string, unknown>) => {
			host.sheetProps.push(props);
			return props.visible
				? createElement("div", null, props.children as ReactNode)
				: null;
		},
	};
});
vi.mock("@/ui/direction", () => ({ useComposedDir: () => ({}) }));
vi.mock("@/ui/drawer-swipe-claim", () => ({
	DrawerSwipeClaim: ({ children }: { children?: ReactNode }) =>
		children ?? null,
}));
vi.mock("@/ui/layout", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/ui/layout")>();
	return {
		...actual,
		useLayout: () => ({
			...actual.layoutFor(host.width, host.height),
			split: host.split,
		}),
		useCompactChrome: () => host.compact,
	};
});
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: host.scale }),
}));

// Like the composer and transcript, native SVG/Reanimated decoration is
// a leaf. Header adoption and transcript identity are exercised below.
vi.mock("@/features/chat-background/background", () => ({
	ChatBackground: () => null,
	ArcticCrest: () => null,
}));
vi.mock("@/features/session/checklist", async () => {
	const { createContext } = await import("react");
	return {
		ChecklistContext: createContext(null),
		useSessionChecklist: () => null,
	};
});
vi.mock("@/features/session/components/pending-echo-row", () => ({
	PendingEchoRows: () => null,
}));
vi.mock("@/features/session/components/turn-bar", () => ({
	LiveTurnBar: () => null,
}));
vi.mock("@/features/session/components/trace-rail", () => ({
	tailSpacingTier: () => 0,
}));
vi.mock("@/features/session/components/transcript-list", async () => {
	const { createElement } = await import("react");
	return {
		TranscriptList: (props: {
			entries: readonly unknown[];
			empty?: ReactNode;
			pending?: ReactNode;
		}) => {
			host.listEntries.push(props.entries.length);
			return createElement(
				"div",
				null,
				props.entries.length === 0 ? (props.empty ?? null) : null,
				props.pending ?? null,
			);
		},
	};
});

const Home = (await import("./home")).default;
const { CONTROL, SCREEN } = await import("@/ui/a11y");
const { t } = await import("@/i18n");

const textNodes = (node: unknown, out: string[] = []): string[] => {
	if (node === null || typeof node !== "object") return out;
	const n = node as {
		nodeType?: number;
		nodeValue?: string | null;
		childNodes?: unknown[];
	};
	if (n.nodeType === 3) {
		if (n.nodeValue) out.push(n.nodeValue);
		return out;
	}
	for (const child of n.childNodes ?? []) textNodes(child, out);
	return out;
};

const lastScreen = (): Record<string, unknown> => {
	const props = host.screenProps.at(-1);
	if (!props) throw new Error("Screen was never rendered");
	return props;
};

const lastHealthSheet = (): Record<string, unknown> => {
	const props = host.sheetProps
		.filter((s) => s.testID === CONTROL.sessionHealthSheet)
		.at(-1);
	if (!props) throw new Error("Health sheet was never rendered");
	return props;
};

const mustPress = (testID: string) => {
	const entry = host.mounted.get(testID);
	if (!entry || typeof entry.props.onPress !== "function") {
		throw new Error(`No pressable mounted for ${testID}`);
	}
	return entry.props.onPress as () => void;
};

let dom: ReturnType<typeof installDomShim> | null = null;
let root: ReturnType<typeof createRoot> | null = null;

const setAdopted = async (sessionId: string | null) => {
	startupFactory.current = startupFactory.make(sessionId);
	bus.currentSessionId = sessionId ?? "";
	const seed = (sessionId && host.sessionIds[sessionId]) || {
		conversationName: "",
	};
	bus.current = buildRuntime(seed);
	await act(async () => {
		for (const l of [...bus.listeners]) l();
		root?.render(<Home />);
	});
};

const setSeed = async (sessionId: string, patch: RuntimeSeed) => {
	const nextSeed = { ...(host.sessionIds[sessionId] ?? {}), ...patch };
	host.sessionIds[sessionId] = nextSeed;
	if (bus.currentSessionId === sessionId) {
		bus.current = buildRuntime(nextSeed);
		await act(async () => {
			for (const l of [...bus.listeners]) l();
		});
	}
};

const renderHome = async () => {
	await act(async () => {
		root?.render(<Home />);
	});
};

beforeEach(() => {
	host.mounted.clear();
	host.screenProps.length = 0;
	host.screenTitles.length = 0;
	host.startupProps.length = 0;
	host.sheetProps.length = 0;
	host.listEntries.length = 0;
	host.splitViewRenders.length = 0;
	host.sessionIds = {};
	host.width = 393;
	host.height = 852;
	host.scale = 1;
	host.split = false;
	host.compact = false;
	host.tunnelId = "computer-1";
	bus.listeners.clear();
	bus.hookCalls.length = 0;
	bus.current = buildRuntime({ conversationName: "" });
	bus.currentSessionId = "";
	startupFactory.current = startupFactory.make(null);
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	if (root !== null) await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
});

it("holds Send during a create retry and retains the original draft receipt and creation key", async () => {
	cloud.signedIn = true;
	cloud.push.mockClear();
	const submitted = startupFactory.make(null);
	submitted.snapshot.draft.text = "first";
	const clear = vi.fn(() => false);
	const captureDraft = vi.fn(() => clear);
	startupFactory.current = { ...submitted, captureDraft };
	const posts: unknown[] = [];
	let refreshed = 0;
	let release = () => {};
	const blocked = new Promise<void>((resolve) => {
		release = resolve;
	});
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		const path = new URL(url).pathname;
		if (path.endsWith("/models"))
			return Response.json({ data: [{ id: "test/model" }] });
		if (path.endsWith("/capacity")) {
			if (++refreshed > 1) await blocked;
			return Response.json({
				result: {
					enabled: true,
					eligible: true,
					funded: true,
					compute_modes: [],
				},
			});
		}
		if (init.method !== "POST" || !path.endsWith("/sessions"))
			throw Error("unexpected transport");
		posts.push(JSON.parse(String(init.body)));
		if (posts.length === 1) throw Error("dropped response");
		return Response.json({
			result: {
				session_id: "synthetic",
				status: "provisioning",
				compute_mode: "fast",
			},
		});
	});
	try {
		await renderHome();
		await act(async () => cloud.send());
		expect(posts).toHaveLength(1);
		const retry = mustPress(CONTROL.cloudHomeRefusalCheckAgain);
		const oldSend = cloud.send;
		await act(async () => {
			retry();
			retry();
			oldSend();
		});
		submitted.snapshot.draft.text = "second";
		await renderHome();
		await act(async () => cloud.send());
		expect(refreshed).toBe(2);
		expect(posts).toHaveLength(1);
		await act(async () => release());
		expect(posts).toHaveLength(2);
		expect(posts[1]).toEqual(posts[0]);
		expect(captureDraft).toHaveBeenCalledTimes(1);
		expect(clear).toHaveBeenCalledOnce();
		expect(cloud.push).toHaveBeenCalledOnce();
		await act(async () => retry());
		expect(cloud.push).toHaveBeenCalledOnce();
	} finally {
		cloud.signedIn = false;
		release();
		vi.unstubAllGlobals();
	}
});
describe("Home adopted-session header", () => {
	it("keeps HeaderComputerChip (and bell) before a name exists and in split, with no session health control", async () => {
		host.sessionIds.s1 = { conversationName: "" };
		await setAdopted("s1");
		await setSeed("s1", { conversationName: "   " });

		expect(host.mounted.get(CONTROL.computersButton)?.count).toBe(1);
		expect(host.mounted.has(CONTROL.sessionHealth)).toBe(false);
		expect(host.mounted.has(CONTROL.homeNotifications)).toBe(true);
		expect(host.mounted.has(CONTROL.homeSidebar)).toBe(true);
		expect(lastScreen().headerDensity).toBe("home");
		expect(lastScreen().title).toBeUndefined();
		expect(lastScreen().titleNode).toBeUndefined();

		// Split with an unnamed session also keeps its existing header rules.
		host.split = true;
		await renderHome();
		expect(host.mounted.has(CONTROL.computersButton)).toBe(false);
		expect(host.mounted.has(CONTROL.sessionHealth)).toBe(false);
		expect(host.mounted.has(CONTROL.homeNotifications)).toBe(true);
		expect(host.splitViewRenders.length).toBeGreaterThan(0);
		const action = lastScreen().headerAction as {
			props: { className: string };
		};
		expect(action.props.className).toContain("justify-end");
	});

	it("switches a named adopted session to SessionHealthControl with subtitle, drawer and bell, and opens health sheet on tap", async () => {
		host.sessionIds.s1 = { conversationName: "" };
		await setAdopted("s1");
		expect(host.mounted.get(CONTROL.computersButton)?.count).toBe(1);

		// Relay names the session over the existing SSE stream -> live swap.
		await setSeed("s1", { conversationName: "  Fix tunnel backoff  " });

		expect(host.mounted.has(CONTROL.computersButton)).toBe(false);
		expect(host.mounted.get(CONTROL.sessionHealth)?.count).toBe(1);
		expect(host.mounted.get(CONTROL.homeSidebar)?.count).toBe(1);
		expect(host.mounted.get(CONTROL.homeNotifications)?.count).toBe(1);
		expect(
			host.mounted.get(CONTROL.homeNotifications)?.props.accessibilityLabel,
		).toBe("Notifications");

		const screen = lastScreen();
		expect(screen.headerDensity).toBeUndefined();
		expect(screen.title).toBe("Fix tunnel backoff");
		expect(screen.compact).toBe(false);

		let texts = textNodes(dom?.container);
		expect(texts).toContain("Fix tunnel backoff");
		expect(texts).toContain(t("relay.chrome.session.subtitle.idle"));

		// Working <-> Idle <-> Waiting for you via existing running + pending.
		await setSeed("s1", {
			conversationName: "Fix tunnel backoff",
			streaming: true,
		});
		texts = textNodes(dom?.container);
		expect(texts).toContain(t("relay.chrome.session.subtitle.working_plain"));

		await setSeed("s1", { streaming: false, waiting: true });
		expect(textNodes(dom?.container)).toContain(
			t("relay.chrome.session.subtitle.waiting"),
		);

		await setSeed("s1", { waiting: false });
		expect(textNodes(dom?.container)).toContain(
			t("relay.chrome.session.subtitle.idle"),
		);

		// Tap opens the session health sheet (same control as resumed route).
		await act(async () => {
			mustPress(CONTROL.sessionHealth)();
		});
		expect(lastHealthSheet().visible).toBe(true);
		expect(
			host.mounted.get(CONTROL.sessionHealth)?.props.accessibilityState,
		).toMatchObject({ expanded: true });

		// Close restores closed state.
		const onClose = lastHealthSheet().onClose as () => void;
		await act(async () => {
			onClose();
		});
		expect(lastHealthSheet().visible).toBe(false);

		// Later rename updates live.
		await setSeed("s1", { conversationName: "Tunnel reconnect backoff" });
		texts = textNodes(dom?.container);
		expect(texts).toContain("Tunnel reconnect backoff");
		expect(texts).not.toContain("Fix tunnel backoff");

		// Named in split: STILL no title header and no chip (D12).
		host.split = true;
		await renderHome();
		expect(host.mounted.has(CONTROL.sessionHealth)).toBe(false);
		expect(host.mounted.has(CONTROL.computersButton)).toBe(false);
		expect(lastScreen().title).toBeUndefined();
		expect(lastScreen().titleNode).toBeUndefined();
		expect(lastScreen().headerDensity).toBe("home");
		expect(host.mounted.has(CONTROL.homeNotifications)).toBe(true);

		// Leaving split with the session still named restores titled header.
		host.split = false;
		await renderHome();
		expect(host.mounted.get(CONTROL.sessionHealth)?.count).toBe(1);
		expect(textNodes(dom?.container)).toContain("Tunnel reconnect backoff");
	});

	it("reverts immediately with NO stale-title flash on New chat (sessionId null), session switch, or computer switch", async () => {
		host.sessionIds.s1 = { conversationName: "First session title" };
		await setAdopted("s1");
		expect(textNodes(dom?.container)).toContain("First session title");

		// 1. New chat: sessionId -> null. Every Screen render AFTER this point
		//    must have title undefined (no passive-cleanup stale frame).
		host.screenTitles.length = 0;
		await setAdopted(null);
		expect(host.screenTitles.length).toBeGreaterThan(0);
		expect(host.screenTitles.every((t) => t === undefined)).toBe(true);
		expect(host.mounted.has(CONTROL.sessionHealth)).toBe(false);
		expect(host.mounted.get(CONTROL.computersButton)?.count).toBe(1);

		// 2. Direct switch session-1 (named) -> session-2 (different name), with
		//    s1's passive cleanup running in the same batch.
		host.sessionIds.s1 = { conversationName: "First session title" };
		host.sessionIds.s2 = { conversationName: "Second session title" };
		await setAdopted("s1");
		host.screenTitles.length = 0;
		startupFactory.current = startupFactory.make("s2");
		bus.currentSessionId = "s2";
		bus.current = buildRuntime(host.sessionIds.s2 ?? {});
		await act(async () => {
			for (const l of [...bus.listeners]) l();
			root?.render(<Home />);
		});
		expect(host.screenTitles).not.toContain("First session title");
		expect(host.screenTitles.at(-1)).toBe("Second session title");
		expect(textNodes(dom?.container)).toContain("Second session title");
		expect(textNodes(dom?.container)).not.toContain("First session title");

		// 3. Computer change (tunnelId): even if sessionId briefly stays "s2",
		//    the FIRST render after tunnelId changes reverts to chip synchronously.
		host.screenTitles.length = 0;
		host.tunnelId = "computer-2";
		// Give computer-2's session an unnamed snapshot so chip stays up.
		host.sessionIds.s2 = { conversationName: "" };
		bus.current = buildRuntime(host.sessionIds.s2);
		await renderHome();
		await act(async () => {
			for (const l of [...bus.listeners]) l();
		});
		expect(host.screenTitles[0]).toBeUndefined();
		expect(host.screenTitles).not.toContain("Second session title");
		expect(host.mounted.has(CONTROL.sessionHealth)).toBe(false);
		expect(host.mounted.get(CONTROL.computersButton)?.count).toBe(1);
	});

	it("keeps ONE useSessionRuntime subscription and re-renders Home ZERO times on token streaming; onHeaderFacts identity stable", async () => {
		host.sessionIds.s1 = { conversationName: "Streaming session" };
		await setAdopted("s1");
		expect(host.mounted.get(CONTROL.sessionHealth)?.count).toBe(1);
		expect(bus.listeners.size).toBe(1);

		// Re-render Home for its own reason (open then close the health sheet):
		// onHeaderFacts callback identity must never change across Home renders.
		await act(async () => {
			mustPress(CONTROL.sessionHealth)();
		});
		await act(async () => {
			(lastHealthSheet().onClose as () => void)();
		});
		const firstCallback = host.startupProps.at(-1)?.onHeaderFacts;
		expect(
			host.startupProps.every((p) => p.onHeaderFacts === firstCallback),
		).toBe(true);

		// Let things settle, then stream 20 token frames.
		host.screenProps.length = 0;
		host.startupProps.length = 0;
		host.listEntries.length = 0;
		bus.hookCalls.length = 0;

		for (let i = 1; i <= 20; i += 1) {
			await setSeed("s1", {
				conversationName: "Streaming session",
				tokenCount: 100 + i,
				entries: Array.from({ length: i }, (_, k) => ({
					id: `row-${k}`,
					kind: "user",
					text: `chunk ${k}`,
				})),
			});
		}

		// Home itself never re-rendered: it neither re-created `<Screen>` NOR
		// re-created `<StartupTranscript>` elements for 20 token frames...
		expect(host.screenProps.length).toBe(0);
		expect(host.startupProps.length).toBe(0);
		// ...while the real `StartupTranscript` DID re-render from its own single
		// runtime store subscription and delivered every new entry set to the list.
		expect(host.listEntries.at(-1)).toBe(20);
		expect(host.listEntries.length).toBeGreaterThan(0);
		// Exactly ONE `useSessionRuntime` call per `StartupTranscript` render...
		expect(bus.hookCalls.length).toBe(host.listEntries.length);
		expect(bus.hookCalls.every((id) => id === "s1")).toBe(true);
		expect(bus.listeners.size).toBe(1);
		// ...and Home (`Screen`) NEVER re-rendered from streaming tokens.
		expect(host.screenProps.length).toBe(0);
		expect(host.mounted.get(CONTROL.sessionHealth)?.count).toBe(1);
		expect(textNodes(dom?.container)).toContain("Streaming session");
	});

	it("keeps screen testID and compact geometry consistent with the resumed header", async () => {
		host.sessionIds.s1 = { conversationName: "Landscape chat" };
		await setAdopted("s1");
		expect(lastScreen().testID).toBe(SCREEN.home);

		host.compact = true;
		await renderHome();
		expect(lastScreen().compact).toBe(true);
		expect(lastScreen().headerDensity).toBeUndefined();

		// Untitled compact never applies session compact (byte-for-byte pre-name).
		host.compact = true;
		await setSeed("s1", { conversationName: "" });
		expect(lastScreen().compact).toBe(false);
		expect(lastScreen().headerDensity).toBe("home");
	});
});
