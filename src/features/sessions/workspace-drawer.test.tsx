import { readFileSync } from "node:fs";
import { act, createElement, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHomeDrawer } from "@/features/home/use-home-drawer";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { timingCompletions } from "@/testing/native-gesture-mocks";
import { CONTROL } from "@/ui/a11y";
import { layoutFor, sidebarWidthFor } from "@/ui/size-class";
import { TOUCH_TARGET } from "@/ui/tokens.gen";
import type { ConversationsDrawerProps } from "./conversations-drawer";
import type { WorkspaceDrawerBridgeAdapter } from "./workspace-drawer.contract";

const host = vi.hoisted(() => ({
	path: "/session/synthetic-chat",
	isHomeFocused: vi.fn(() => true),
	platform: "web",
	navigate: vi.fn(),
	dismiss: vi.fn(),
	drawer: null as ConversationsDrawerProps | null,
	presses: new Map<string, () => void>(),
	labels: new Map<string, string>(),
	badges: [] as string[],
	badgeTones: [] as string[],
	unread: { count: 7, state: "ready" } as unknown,
	mounts: 0,
	unmounts: 0,
	persistentRows: 0,
	/* Issue #324: what the mode bar measures, so a test can lay it out. */
	textScale: 1,
	trackLayouts: [] as Array<(event: LayoutEvent) => void>,
	labelLayouts: new Map<string, (event: LayoutEvent) => void>(),
	labelClasses: new Map<string, string>(),
	classNames: new Map<string, string>(),
	views: [] as Array<Record<string, unknown>>,
	labelProps: new Map<string, Record<string, unknown>>(),
}));
type LayoutEvent = { nativeEvent: { layout: { width: number } } };
vi.mock("expo-router", () => ({
	useFocusEffect: (effect: () => undefined | (() => void)) => {
		const focused = host.isHomeFocused();
		useEffect(() => {
			if (focused) return effect();
		}, [effect, focused]);
	},
	usePathname: () => host.path,
	useRouter: () => ({ navigate: host.navigate }),
}));
vi.mock("lucide-react-native", () => ({ Menu: () => null, X: () => null }));
vi.mock("react-native-reanimated", async () => {
	const { reanimatedModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return reanimatedModuleMock();
});
vi.mock("react-native", () => ({
	useWindowDimensions: () => ({ width: 390, height: 844 }),
	Platform: {
		get OS() {
			return host.platform;
		},
	},
	Keyboard: { dismiss: host.dismiss },
	ScrollView: (props: { children?: import("react").ReactNode }) =>
		props.children ?? null,
	View: (props: {
		children?: import("react").ReactNode;
		onLayout?: (event: LayoutEvent) => void;
	}) => {
		host.views.push(props);
		if (props.onLayout) host.trackLayouts.push(props.onLayout);
		return props.children ?? null;
	},
	Text: (props: {
		children?: import("react").ReactNode;
		onLayout?: (event: LayoutEvent) => void;
		className?: string;
	}) => {
		const { children, onLayout, className } = props;
		if (onLayout) {
			host.labelLayouts.set(String(children), onLayout);
			host.labelClasses.set(String(children), className ?? "");
			host.labelProps.set(String(children), props);
		}
		return children ?? null;
	},
	Pressable: (props: {
		children?:
			| import("react").ReactNode
			| ((state: { pressed: boolean }) => import("react").ReactNode);
		testID: string;
		onPress: () => void;
		accessibilityLabel: string;
		className?: string;
	}) => {
		host.presses.set(props.testID, props.onPress);
		host.classNames.set(props.testID, props.className ?? "");
		host.labels.set(props.testID, props.accessibilityLabel);
		const content =
			typeof props.children === "function"
				? props.children({ pressed: false })
				: props.children;
		return content ?? null;
	},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useLocaleFrame: () => "en",
	useListState: (select: (state: unknown) => unknown) =>
		select({ unread: host.unread }),
}));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "black",
	useReducedMotion: () => false,
}));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: host.textScale }),
}));
vi.mock("@/ui/components/badge", () => ({
	Badge: ({
		label,
		tone,
		emphasis,
	}: {
		label: string;
		tone?: string;
		emphasis?: boolean;
	}) => {
		host.badges.push(label);
		host.badgeTones.push(emphasis ? "emphasis" : (tone ?? "neutral"));
		return null;
	},
}));
vi.mock("@/ui/components/button", () => ({
	Button: ({ testID, onPress }: { testID: string; onPress: () => void }) => {
		host.presses.set(testID, onPress);
		return null;
	},
}));
vi.mock("@/ui/components/icon-button", () => ({
	IconButton: ({
		testID,
		onPress,
	}: {
		testID: string;
		onPress: () => void;
	}) => {
		host.presses.set(testID, onPress);
		return null;
	},
}));
vi.mock("./conversations-drawer", () => ({
	ConversationsDrawer: (props: ConversationsDrawerProps) => {
		host.drawer = props;
		return props.header ?? null;
	},
}));

const { forgetModeBarFit } = await import("./mode-bar-fit");
const { WorkspaceDrawerProvider, WorkspaceDrawerButton } = await import(
	"./workspace-drawer"
);
const { useWorkspaceDrawer } = await import("./workspace-drawer-context");
const { modeBarLayout, MODE_BADGE_INSET, WorkspaceModeBar } = await import(
	"./workspace-mode-bar"
);
const { MODE_SEGMENT_CHROME, MODE_SEGMENT_GAP, MODE_TRACK_INSET } =
	await import("./mode-bar-fit");
let controller: ReturnType<typeof useWorkspaceDrawer>;
let setDraft: (text: string) => void;
let draft = "";
function Chat() {
	controller = useWorkspaceDrawer();
	[draft, setDraft] = useState("unsent synthetic draft");
	useEffect(() => {
		host.mounts += 1;
		return () => {
			host.unmounts += 1;
		};
	}, []);
	return createElement(WorkspaceDrawerButton, { testID: "chat-menu" });
}
let dom: DomShim;
let root: ReturnType<typeof createRoot>;
const mount = (adapter?: WorkspaceDrawerBridgeAdapter) =>
	act(async () =>
		root.render(
			<WorkspaceDrawerProvider bridgeAdapter={adapter}>
				<Chat />
			</WorkspaceDrawerProvider>,
		),
	);
beforeEach(() => {
	vi.clearAllMocks();
	timingCompletions.length = 0;
	host.presses.clear();
	host.labels.clear();
	host.badges = [];
	host.mounts = 0;
	host.unmounts = 0;
	host.persistentRows = 0;
	host.textScale = 1;
	host.trackLayouts = [];
	host.labelLayouts.clear();
	host.labelClasses.clear();
	host.classNames.clear();
	host.views = [];
	host.labelProps.clear();
	forgetModeBarFit();
	host.platform = "web";
	host.isHomeFocused.mockReturnValue(true);
	host.unread = { count: 7, state: "ready" };
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("one workspace drawer above the mounted chat", () => {
	it("opens from a chat without navigating or remounting its draft; close restores its trigger only after web dismissal", async () => {
		await mount();
		await act(async () => setDraft("edited draft and caret owner"));
		const restore = vi.fn();
		await act(async () => controller.open({ returnFocus: restore }));
		expect(host.drawer?.visible).toBe(true);
		expect(host.drawer?.currentSessionId).toBe("synthetic-chat");
		expect(host.navigate).not.toHaveBeenCalled();
		expect(host.mounts).toBe(1);
		expect(host.unmounts).toBe(0);
		expect(draft).toBe("edited draft and caret owner");
		await act(async () => host.drawer?.onClose());
		expect(host.drawer?.visible).toBe(false);
		expect(restore).not.toHaveBeenCalled();
		await act(async () => host.drawer?.onDismiss?.());
		expect(restore).toHaveBeenCalledOnce();
		expect(draft).toBe("edited draft and caret owner");
	});
	it.each(["ios", "android"])(
		"restores the %s trigger when the close settles, not when it starts",
		async (platform) => {
			host.platform = platform;
			await mount();
			const restore = vi.fn();
			await act(async () => controller.open({ returnFocus: restore }));
			await act(async () => host.drawer?.onClose());
			/* The overlay still holds `accessibilityViewIsModal` while the panel
			 *  slides out, so focus must not be moved yet (m2). */
			expect(restore).not.toHaveBeenCalled();
			await act(async () => timingCompletions.at(-1)?.(true));
			expect(restore).toHaveBeenCalledOnce();
			await act(async () => host.drawer?.onDismiss?.());
			expect(restore).toHaveBeenCalledOnce();
		},
	);
	it("primes only the shell, reveals the content on the drag, and drops both (M2)", async () => {
		await mount();
		await act(async () => controller.prime());
		expect(host.drawer?.presented).toBe(true);
		expect(host.drawer?.revealed).toBe(false);
		await act(async () => controller.reveal());
		expect(host.drawer?.revealed).toBe(true);
		await act(async () => controller.abandon());
		expect(host.drawer?.presented).toBe(false);
		expect(host.drawer?.revealed).toBe(false);
	});
	it("a prime can ask for a pane: Team Bridge from a fresh shell, never over a running settle (#429)", async () => {
		const pane = vi.fn(() => null);
		const adapter = {
			bridgePane: pane,
			bridgeBadge: {
				count: null,
				state: "unavailable" as const,
				a11yLabel: "Synthetic Bridge unavailable",
			},
		};
		await mount(adapter);
		await act(async () => controller.prime("team-bridge"));
		await act(async () => controller.reveal());
		expect(pane).toHaveBeenCalled();
		await act(async () => controller.abandon());
		/* Back on Agents, then a close still settling: a touch that takes that
		 *  panel over keeps the pane it shows instead of swapping it mid-flight. */
		await act(async () => controller.open());
		await act(async () => host.presses.get(CONTROL.workspaceDrawerAgents)?.());
		pane.mockClear();
		await act(async () => controller.close());
		await act(async () => controller.prime("team-bridge"));
		await act(async () => controller.reveal());
		expect(pane).not.toHaveBeenCalled();
	});
	it("a prime that never opens the drawer gives the remembered pane back (R1-2)", async () => {
		const pane = vi.fn(() => null);
		const adapter = {
			bridgePane: pane,
			bridgeBadge: {
				count: null,
				state: "unavailable" as const,
				a11yLabel: "Synthetic Bridge unavailable",
			},
		};
		await mount(adapter);
		/* A tap or a scroll on a channel: primed for Team Bridge, then dropped.
		 *  The drawer never showed that pane, so the next open is on Agents. */
		await act(async () => controller.prime("team-bridge"));
		await act(async () => controller.abandon());
		pane.mockClear();
		await act(async () => controller.open());
		expect(pane).not.toHaveBeenCalled();
	});
	it("a prime that does open the drawer keeps the pane it asked for (R1-2)", async () => {
		const pane = vi.fn(() => null);
		await mount({
			bridgePane: pane,
			bridgeBadge: {
				count: null,
				state: "unavailable" as const,
				a11yLabel: "Synthetic Bridge unavailable",
			},
		});
		await act(async () => controller.prime("team-bridge"));
		await act(async () => controller.reveal());
		await act(async () => controller.settle(true));
		await act(async () => controller.abandon());
		/* The close re-renders the panel: still Team Bridge, nothing restored. */
		pane.mockClear();
		await act(async () => controller.close());
		expect(pane).toHaveBeenCalled();
	});
	it("a prime without a Bridge adapter stays on Agents", async () => {
		await mount();
		await act(async () => controller.prime("team-bridge"));
		await act(async () => controller.reveal());
		expect(host.presses.has(CONTROL.workspaceDrawerTeamBridge)).toBe(false);
		expect(host.drawer?.revealed).toBe(true);
	});
	it("does not restore the old chat's focus on navigation and consumes New chat once across route remounts", async () => {
		await mount();
		const restore = vi.fn();
		await act(async () => controller.open({ returnFocus: restore }));
		await act(async () => host.drawer?.onNavigate?.());
		await act(async () => host.drawer?.onDismiss?.());
		expect(restore).not.toHaveBeenCalled();
		await act(async () => host.drawer?.onNewChat?.());
		expect(host.navigate).toHaveBeenCalledExactlyOnceWith("/");
		expect(controller.consumeNewChatRequest(controller.newChatRequest)).toBe(
			true,
		);
		expect(controller.consumeNewChatRequest(controller.newChatRequest)).toBe(
			false,
		);
	});
	it("renders no promised Bridge entry without an adapter, then switches content without a route push", async () => {
		await mount();
		expect(host.presses.has(CONTROL.workspaceDrawerTeamBridge)).toBe(false);
		const pane = vi.fn(
			(_props: { onNavigate: () => void; onClose?: () => void }) => null,
		);
		await mount({
			bridgePane: pane,
			bridgeBadge: {
				count: null,
				state: "unavailable",
				a11yLabel: "Synthetic Bridge unavailable",
			},
		});
		await act(async () => controller.open());
		expect(host.presses.has(CONTROL.workspaceDrawerAgents)).toBe(true);
		expect(host.presses.has(CONTROL.workspaceDrawerTeamBridge)).toBe(true);
		await act(async () =>
			host.presses.get(CONTROL.workspaceDrawerTeamBridge)?.(),
		);
		expect(pane).toHaveBeenCalled();
		expect(host.navigate).not.toHaveBeenCalled();
		const callbacks = pane.mock.calls.at(-1)?.[0];
		expect(callbacks).toEqual({
			onNavigate: expect.any(Function),
			onClose: expect.any(Function),
		});
	});
	it("uses the relay unread projection for the same menu label and suppresses an unknown count", async () => {
		await mount();
		expect(host.labels.get("chat-menu")).toBe(
			"Open conversations, 7 new conversations",
		);
		expect(host.badges.at(-1)).toBe("7");
		host.unread = null;
		host.badges = [];
		await mount();
		expect(host.labels.get("chat-menu")).toBe("Open conversations");
		expect(host.badges).toEqual([]);
	});
	it("names and badges the trigger after the pane it opens: agent unreads only on Home/chats, Team Bridge unreads (green) on a bridge thread (R1-3/U1-3/D1-3)", async () => {
		host.unread = { count: 0, state: "ready" };
		host.badges = [];
		host.badgeTones = [];
		const bridgeAdapter: WorkspaceDrawerBridgeAdapter = {
			bridgePane: () => null,
			bridgeBadge: {
				count: 3,
				state: "ready",
				a11yLabel: "Team Bridge · 3 unread",
			},
		};
		// Home/chat trigger opens Agents: bridge unreads must not rename it.
		// (The drawer header's mode bar paints its own green "3"; the trigger
		// must add no red one.)
		await mount(bridgeAdapter);
		expect(host.labels.get("chat-menu")).toBe("Open conversations");
		expect(host.badgeTones).not.toContain("danger");
		// The thread header's trigger opens Team Bridge: its count, its name,
		// and the same green emphasis pill the drawer's segment uses.
		await act(async () =>
			root.render(
				<WorkspaceDrawerProvider bridgeAdapter={bridgeAdapter}>
					<WorkspaceDrawerButton testID="bridge-menu" mode="team-bridge" />
				</WorkspaceDrawerProvider>,
			),
		);
		expect(host.labels.get("bridge-menu")).toBe("Team Bridge · 3 unread");
		expect(host.badges.at(-1)).toBe("3");
		expect(host.badgeTones).not.toContain("danger");
		// Agent unreads keep the danger tone on the Home trigger.
		host.unread = { count: 7, state: "ready" };
		host.badgeTones = [];
		await mount(bridgeAdapter);
		expect(host.badgeTones).toContain("danger");
		// Negative control: a loading bridge badge never paints a count.
		host.badges = [];
		await act(async () =>
			root.render(
				<WorkspaceDrawerProvider
					bridgeAdapter={{
						bridgePane: () => null,
						bridgeBadge: {
							count: null,
							state: "loading",
							a11yLabel: "Team Bridge · loading",
						},
					}}
				>
					<WorkspaceDrawerButton testID="bridge-menu" mode="team-bridge" />
				</WorkspaceDrawerProvider>,
			),
		);
		expect(host.labels.get("bridge-menu")).toBe("Open conversations");
		expect(host.badges).toEqual([]);
	});
});

/** Mount the Home ownership effect inside the REAL shared provider. The native
 * pane/drawer renderer is a boundary double here: one synthetic row per visible
 * owner exposes duplicates without relying on selectors to choose a lucky copy.
 * Real DOM hit testing and pixels remain the compiled-web QA lane. */
function ResponsiveHome({
	forcePanelOpen,
	width,
	height,
}: {
	forcePanelOpen: boolean;
	width: number;
	height: number;
}) {
	const { split } = layoutFor(width, height);
	useHomeDrawer(forcePanelOpen, split);
	host.persistentRows = split ? 1 : 0;
	return <Chat />;
}
const home = (forcePanelOpen: boolean, width: number, height = 834) =>
	act(async () =>
		root.render(
			<WorkspaceDrawerProvider>
				<ResponsiveHome
					forcePanelOpen={forcePanelOpen}
					width={width}
					height={height}
				/>
			</WorkspaceDrawerProvider>,
		),
	);
const rowOwners = () => host.persistentRows + (host.drawer?.visible ? 1 : 0);

describe("Home responsive workspace ownership (Q-tablet)", () => {
	it("wide Conversations uses only its persistent pane, without opening a modal", async () => {
		await home(true, 1112);
		expect(rowOwners()).toBe(1);
		expect(host.drawer?.visible).toBe(false);
		expect(host.dismiss).not.toHaveBeenCalled();
	});
	it("narrow Conversations opens exactly one shared modal", async () => {
		await home(true, 390, 844);
		expect(rowOwners()).toBe(1);
		expect(host.drawer?.visible).toBe(true);
		expect(host.dismiss).toHaveBeenCalledOnce();
	});
	it("rotation transfers ownership without leaving a stale overlay or remounting the draft", async () => {
		await home(true, 390, 844);
		await act(async () => setDraft("synthetic rotation draft"));
		await home(true, 1112);
		expect(rowOwners()).toBe(1);
		expect(host.drawer?.visible).toBe(false);
		await home(true, 390, 844);
		expect(rowOwners()).toBe(1);
		expect(host.drawer?.visible).toBe(true);
		expect(host.mounts).toBe(1);
		expect(host.unmounts).toBe(0);
		expect(draft).toBe("synthetic rotation draft");
		expect(host.navigate).not.toHaveBeenCalled();
	});
	it("non-forced Home stays closed; its menu opens once and expanding closes it", async () => {
		await home(false, 390, 844);
		expect(rowOwners()).toBe(0);
		expect(host.dismiss).not.toHaveBeenCalled();
		await act(async () => host.presses.get("chat-menu")?.());
		expect(rowOwners()).toBe(1);
		expect(host.dismiss).toHaveBeenCalledOnce();
		await home(false, 1112);
		expect(rowOwners()).toBe(1);
		expect(host.drawer?.visible).toBe(false);
		await home(false, 390, 844);
		expect(rowOwners()).toBe(0);
	});
	it("a retained background Home cannot steal a chat menu on resize; refocusing reconciles it", async () => {
		await home(false, 390, 844);
		host.isHomeFocused.mockReturnValue(false);
		await home(false, 390, 844);
		await act(async () => host.presses.get("chat-menu")?.());
		expect(host.drawer?.visible).toBe(true);
		await home(false, 1112);
		expect(host.drawer?.visible).toBe(true);
		host.isHomeFocused.mockReturnValue(true);
		await home(false, 1112);
		expect(host.drawer?.visible).toBe(false);
		expect(host.mounts).toBe(1);
		expect(host.navigate).not.toHaveBeenCalled();
	});
});

/* Node has no layout engine, so the mode track's geometry is pinned as the
 * class contract that produces it plus the width budget it was sized from
 * (design D1-2 / UX U1-1, measured on the #222 web build at 100 %). */
describe("the mode track stays one row below large text (D1-2/U1-1/Q1-2/U1-2, #324)", () => {
	const split = (value: string) => value.split(" ");
	it("below LARGE_TEXT_SCALE: equal halves when both labels fit, content-sized otherwise (#324)", () => {
		/* Issue #324 supersedes D1-2/D2-1 for the case where both labels fit
		 *  in half the track: the operator wants equal segments. The
		 *  content-sized layout stays the fallback (and the first frame). */
		expect(modeBarLayout(false)).toEqual(modeBarLayout(false, "proportional"));
		const equal = modeBarLayout(false, "equal");
		expect(split(equal.segment)).toEqual(["min-w-0", "flex-1"]);
		expect(equal.track).toBe(modeBarLayout(false).track);
		expect(equal.content).toBe(modeBarLayout(false).content);
		expect(equal.badge).toBe("overlay");
		/* The fit arithmetic's constants are this track's classes. */
		expect(split(equal.track)).toEqual(
			expect.arrayContaining([
				`p-${MODE_TRACK_INSET / 4}`,
				`gap-${MODE_SEGMENT_GAP / 4}`,
			]),
		);
		expect(split(equal.content)).toContain("px-2");
		expect(MODE_SEGMENT_CHROME).toBe(2 * 8 + 2 * 1);
		/* Both segments' content boxes carry the 1 pt border the chrome counts. */
		const source = readFileSync(
			new URL("./workspace-mode-bar.tsx", import.meta.url),
			"utf8",
		);
		expect(source).toContain(
			'"flex-1 flex-row items-center justify-center rounded-sm border py-1"',
		);
		expect(source).toContain(
			'"flex-1 flex-row items-center justify-center gap-1 rounded-sm border py-1"',
		);
	});
	it("below LARGE_TEXT_SCALE: no wrap, content-sized segments, equal heights, centred", () => {
		const layout = modeBarLayout(false);
		expect(split(layout.track)).toEqual(
			expect.arrayContaining([
				"flex-nowrap",
				"items-stretch",
				"content-center",
			]),
		);
		expect(split(layout.track)).not.toContain("flex-wrap");
		expect(split(layout.segment)).toEqual(["min-w-0", "grow", "shrink"]);
		expect(split(layout.content)).toEqual(["flex-nowrap", "px-2"]);
		// U2-1/U2-2: the count is out of flow, so it costs no width at all.
		expect(layout.badge).toBe("overlay");
		/* The TRUE 320 pt budget (U2-1): the drawer panel is
		 *  `sidebarWidthFor(320, 48)`, and the row's px-2 (16) + gap-1 (4)
		 *  + the 48 pt close button + the track's p-1 (8) leave a 196 pt
		 *  inner track, and its gap-1 (4) leaves 192 pt for the two
		 *  segments — every step on space.scale (U-42). The 225 pt this test used to assume was wrong. The 48 pt
		 *  (Android / web) floor is the tighter of the two platforms. */
		const floor = TOUCH_TARGET.android;
		const panel = sidebarWidthFor(320, floor);
		expect(panel).toBe(272);
		const track = panel - 16 - 4 - floor - 8;
		expect(track).toBe(196);
		const segments = track - 4;
		expect(segments).toBe(192);
		const agents = 47 + 16 + 2;
		const bridge = 79 + 16 + 2;
		expect(agents + bridge).toBeLessThanOrEqual(segments);
		// An inline count (4 gap + a 30.5 "99+" pill) would still overflow,
		// which is why the count stays an out-of-flow overlay.
		expect(agents + bridge + 4 + 30.5).toBeGreaterThan(segments);
		/* The overlay rises into the track's p-1 (4) + the row's pt-2 (8)
		 *  above the segment, and reaches into the track's p-1 (4) + the
		 *  gap-1 (4) before the close button without touching it. */
		expect(-MODE_BADGE_INSET.top).toBeLessThanOrEqual(4 + 8);
		expect(-MODE_BADGE_INSET.end).toBeLessThan(4 + 4);
	});
	it("at large text: wraps whole segments, never mid-word (200 % / Urdu RTL, D2-1) and still centres wrapped rows", () => {
		const layout = modeBarLayout(true);
		// A fit measured below large text never reaches the wrapping layout.
		expect(modeBarLayout(true, "equal")).toEqual(layout);
		expect(split(layout.track)).toEqual(
			expect.arrayContaining(["flex-wrap", "items-stretch", "content-center"]),
		);
		/* D2-1: content-proportioned segments, never `flex-1` halves (93 pt
		 *  each of the then-190 pt track left "Bridge", ~80 pt at 28 px, a 73 pt
		 *  box), and a label that never shrinks below its longest word. */
		expect(split(layout.segment)).toEqual(["min-w-0", "grow", "shrink"]);
		expect(split(layout.content)).toContain("flex-wrap");
		expect(split(layout.label)).not.toContain("min-w-0");
		expect(split(layout.label)).not.toContain("shrink");
		expect(layout.badge).toBe("inline");
	});
});

/* Issue #324, wired: the bar measures its track and both labels, then
 * picks the layout. Node has no layout engine, so the test plays the layout
 * events a real host would send and reads the classes the segments get. */
describe("the mode bar measures before it splits into equal halves (#324)", () => {
	const PROPORTIONAL = "min-w-0 grow shrink";
	const EQUAL = "min-w-0 flex-1";
	const adapter: WorkspaceDrawerBridgeAdapter = {
		bridgePane: () => null,
		bridgeBadge: {
			count: 7,
			state: "ready",
			a11yLabel: "Synthetic Team Bridge, 7 unread",
		},
	};
	const layout = (width: number): LayoutEvent => ({
		nativeEvent: { layout: { width } },
	});
	const agentsClass = () => host.classNames.get(CONTROL.workspaceDrawerAgents);
	/* The track's box is its inner width plus p-1 on both sides: 402 pt
	 *  iPhone → 286 + 8, 320 pt Android → 196 + 8 (mode-bar-fit.test.ts). */
	const measure = async (track: number) =>
		act(async () => {
			host.labelLayouts.get("Agents")?.(layout(47));
			host.labelLayouts.get("Team Bridge")?.(layout(79));
			host.trackLayouts.at(-1)?.(layout(track + 8));
		});

	it("renders the proportional layout until it has measured, then equal halves when both labels fit (402 pt)", async () => {
		await mount(adapter);
		await act(async () => controller.open());
		expect(agentsClass()).toBe(PROPORTIONAL);
		await measure(286);
		expect(agentsClass()).toBe(EQUAL);
		// The unread count is still the out-of-flow overlay, and the Agents
		// control keeps its selector (#314's focus fix presses it by id).
		expect(host.badges.at(-1)).toBe("7");
		expect(host.presses.has(CONTROL.workspaceDrawerAgents)).toBe(true);
	});

	it("measures the labels in the selected weight, so selecting a segment cannot flip the layout", async () => {
		await mount(adapter);
		await act(async () => controller.open());
		expect(host.labelClasses.get("Agents")).toContain("font-semibold");
		expect(host.labelClasses.get("Team Bridge")).toContain("font-semibold");
		/* Transparent on the label ITSELF: the web audit's U-08 overlap check
		 *  reads a node's own opacity, so a transparent wrapper left the ruler
		 *  counted as painted text over the Agents segment (8 FAIL rows). */
		expect(host.labelClasses.get("Agents")?.split(" ")).toContain("opacity-0");
		expect(host.labelClasses.get("Team Bridge")?.split(" ")).toContain(
			"opacity-0",
		);
		await measure(286);
		await act(async () =>
			host.presses.get(CONTROL.workspaceDrawerTeamBridge)?.(),
		);
		expect(agentsClass()).toBe(EQUAL);
	});

	/* PR #333 review R1-1 / QA Q1-3: the ruler is a measuring device, not
	 *  copy. Removing `aria-hidden` or `pointerEvents="none"` from it, or
	 *  making its labels selectable, must fail here — not only in a capture. */
	it("hides the measuring copy from assistive technology, touch and text selection", async () => {
		await mount(adapter);
		await act(async () => controller.open());
		const rulers = host.views.filter(
			(v) =>
				String(v.className ?? "")
					.split(" ")
					.includes("absolute") &&
				String(v.className ?? "").includes("start-0 top-0"),
		);
		expect(rulers.length).toBeGreaterThan(0);
		for (const ruler of rulers) {
			expect(ruler["aria-hidden"]).toBe(true);
			expect(ruler.pointerEvents).toBe("none");
		}
		for (const label of ["Agents", "Team Bridge"]) {
			// `selectable={false}` is react-native-web's `user-select: none`.
			expect(host.labelProps.get(label)?.selectable).toBe(false);
		}
	});

	it("falls back to proportional when the track is too narrow for equal halves (320 pt)", async () => {
		await mount(adapter);
		await act(async () => controller.open());
		await measure(286);
		expect(agentsClass()).toBe(EQUAL);
		await act(async () => host.trackLayouts.at(-1)?.(layout(196 + 8)));
		expect(agentsClass()).toBe(PROPORTIONAL);
	});

	it("leaves large text on its wrapping layout and measures nothing there", async () => {
		host.textScale = 2;
		await mount(adapter);
		await act(async () => controller.open());
		expect(host.labelLayouts.size).toBe(0);
		await act(async () => host.trackLayouts.at(-1)?.(layout(286 + 8)));
		expect(agentsClass()).toBe(modeBarLayout(true).segment);
	});

	it("a reopened drawer starts from the last fit, so its first frame does not jump", async () => {
		await mount(adapter);
		await act(async () => controller.open());
		await measure(286);
		await act(async () => root.unmount());
		host.classNames.clear();
		root = createRoot(dom.container as Element);
		await mount(adapter);
		await act(async () => controller.open());
		// No layout event yet on this mount: the remembered fit is the first frame.
		expect(agentsClass()).toBe(EQUAL);
	});

	/* PR #333 review R1-2: the docked split pane's bar has no close button,
	 *  so its track is wider than the drawer's. A fit remembered by one must
	 *  not seed the other's first frame (an iPad resize from docked to
	 *  drawer would otherwise paint one squeezed frame). */
	it("does not seed the docked pane's bar from the drawer's fit", async () => {
		await mount(adapter);
		await act(async () => controller.open());
		await measure(286);
		expect(agentsClass()).toBe(EQUAL);
		await act(async () => root.unmount());
		host.classNames.clear();
		root = createRoot(dom.container as Element);
		await act(async () =>
			root.render(
				<WorkspaceModeBar
					mode="agents"
					onSelectMode={() => undefined}
					bridgeBadge={adapter.bridgeBadge}
				/>,
			),
		);
		// No layout event yet on the docked bar: it starts proportional.
		expect(agentsClass()).toBe(PROPORTIONAL);
	});

	it("does not reuse a fit measured at another text size", async () => {
		await mount(adapter);
		await act(async () => controller.open());
		await measure(286);
		await act(async () => root.unmount());
		host.classNames.clear();
		host.textScale = 1.3;
		root = createRoot(dom.container as Element);
		await mount(adapter);
		await act(async () => controller.open());
		expect(agentsClass()).toBe(PROPORTIONAL);
	});
});

/* U-42 TRIPWIRE (PR #222 CI). The web audit failed 1,152 rows at 320 pt and
 * 1,200 at tablet landscape because the mode bar used 2 / 6 / 10 pt half steps
 * (`*-0.5`, `*-1.5`, `*-2.5`); space.scale is 4 pt multiples. Node cannot
 * render, so this pins the source; the rendered U-42 proof is the audit. */
describe("workspace drawer spacing", () => {
	it("uses on-scale padding, margin and gap only", () => {
		/* Both halves of the old file: the provider and the mode bar split out of it. */
		for (const file of ["./workspace-drawer.tsx", "./workspace-mode-bar.tsx"]) {
			const source = readFileSync(new URL(file, import.meta.url), "utf8");
			expect(source, file).not.toMatch(
				/\b-?(?:p|px|py|pt|pb|ps|pe|pl|pr|m|mx|my|mt|mb|ms|me|ml|mr|gap|gap-x|gap-y)-\d+\.5\b/,
			);
		}
		for (const largeText of [false, true]) {
			const layout = modeBarLayout(largeText);
			expect(`${layout.track} ${layout.content}`).not.toMatch(/\.5\b/);
		}
	});
});
