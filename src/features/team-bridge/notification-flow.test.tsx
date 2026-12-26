import { createHash } from "node:crypto";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ADA,
	conversation,
	message,
	SELF,
	status,
	TENANT,
} from "@/team-bridge/__tests__/fixtures";
import {
	TeamBridgeProvider,
	useTeamBridge,
	useTeamBridgeState,
} from "@/team-bridge/provider";
import { threadKey } from "@/team-bridge/store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { TeamBridgeTapRouting } from "./tap-routing";
import { useBridgeRefresh } from "./use-bridge-refresh";

// Real provider, notification subscribers, hub client, store and visibility
// hooks. Only OS, transport and the final navigation action are stand-ins.
const host = vi.hoisted(() => ({
	account: null as string | null,
	settled: false,
	focused: true,
	active: "active",
	ready: false,
	listeners: new Set<(state: string) => void>(),
	onReady: vi.fn(),
	taps: vi.fn(),
	received: vi.fn(),
	presentation: vi.fn(),
	supported: false,
	cold: vi.fn(),
	current: vi.fn(),
	router: { push: vi.fn(), replace: vi.fn(), setParams: vi.fn() },
	drawer: { visible: true, close: vi.fn() },
}));
vi.mock("react-native", () => ({
	Platform: { OS: "web" },
	AppState: {
		get currentState() {
			return host.active;
		},
		addEventListener: (_: string, fn: (state: string) => void) => {
			host.listeners.add(fn);
			return { remove: () => host.listeners.delete(fn) };
		},
	},
}));
vi.mock("expo-router", async () => {
	const { useEffect } = await import("react");
	const navigation = {
		isReady: () => host.ready,
		addListener: (_: string, fn: () => void) => {
			host.onReady = vi.fn(fn);
			return () => {};
		},
		getCurrentRoute: host.current,
	};
	return {
		useRouter: () => host.router,
		useNavigationContainerRef: () => navigation,
		useFocusEffect: (fn: () => () => void) => {
			useEffect(host.focused ? fn : () => {}, [fn, host.focused]);
		},
	};
});
vi.mock("@/features/sessions/workspace-drawer-context", () => ({
	useWorkspaceDrawer: () => host.drawer,
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({
		radientAccountId: host.account,
		radientSignedIn: !!host.account,
		coldStartSettled: host.settled,
		radientAccessToken: async () =>
			host.account
				? `h.${Buffer.from(JSON.stringify({ sub: host.account })).toString("base64url")}.s`
				: null,
		radientRetirementAccessToken: async () => null,
	}),
	useLocaleFrame: () => null,
}));
vi.mock("@/notifications/native", () => ({
	notificationsSupported: () => host.supported,
	loadNotifications: async () => ({
		setNotificationHandler: host.presentation,
		addNotificationResponseReceivedListener: host.taps,
		addNotificationReceivedListener: host.received,
		getLastNotificationResponseAsync: host.cold,
		getPresentedNotificationsAsync: async () => [],
		setBadgeCountAsync: async () => true,
	}),
}));
vi.mock("@/notifications/install-id", () => ({
	readInstallRecord: async () => ({ install_id: "inst-1" }),
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: {} } }));
vi.mock("expo-crypto", () => ({
	CryptoDigestAlgorithm: { SHA256: "SHA-256" },
	digestStringAsync: async (_: string, x: string) =>
		createHash("sha256").update(x).digest("hex"),
}));
vi.mock("@/testing/team-bridge-fixture", () => ({
	teamBridgeFixture: () => null,
}));

const channel = conversation();
const wire = (seq: number, extra: Record<string, unknown> = {}) => ({
	request: {
		identifier: `tap-${seq}`,
		content: {
			data: {
				v: 1,
				type: "team_bridge_message",
				tenant_id: TENANT,
				conversation_id: channel.id,
				message_id: `bcm_${seq}`,
				seq,
				...extra,
			},
		},
	},
});
const response = (seq: number, extra?: Record<string, unknown>) => ({
	notification: wire(seq, extra),
});
const tap = (seq: number, extra?: Record<string, unknown>) =>
	host.taps.mock.calls.at(-1)?.[0](response(seq, extra));
const deliver = (seq: number, extra?: Record<string, unknown>) =>
	host.received.mock.calls.at(-1)?.[0](wire(seq, extra));
function visibility(state: string) {
	host.active = state;
	for (const listener of host.listeners) listener(state);
}
let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let bridge: ReturnType<typeof useTeamBridge>;
let newest = 8;
let requests: string[];
const count = (suffix: string) =>
	requests.filter((path) => path.endsWith(suffix)).length;
function Reader({ kind }: { kind: string }) {
	bridge = useTeamBridge();
	const open = useTeamBridgeState((s) => s.gate === "open");
	useBridgeRefresh({
		tenantId: open && kind ? TENANT : null,
		conversationId: kind === "list" ? undefined : channel.id,
		rootId: kind === "reply" ? "bcm_1" : undefined,
	});
	return null;
}
const render = (kind = "") =>
	act(async () => {
		root.render(
			<TeamBridgeProvider>
				<TeamBridgeTapRouting />
				<Reader kind={kind} />
			</TeamBridgeProvider>,
		);
	});
beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	host.supported = false;
	host.account = SELF;
	host.settled = true;
	host.ready = true;
	host.focused = true;
	host.active = "active";
	host.taps.mockReturnValue({ remove: vi.fn() });
	host.received.mockReturnValue({ remove: vi.fn() });
	host.cold.mockResolvedValue(null);
	host.current.mockReturnValue({ name: "index" });
	newest = 8;
	requests = [];
	vi.stubGlobal("fetch", async (input: string) => {
		const { pathname } = new URL(input);
		requests.push(pathname);
		const row = (seq: number) => message(seq, ADA, "2026-10-21T10:00:00Z");
		const result = pathname.endsWith("/status")
			? status()
			: pathname.endsWith("/messages")
				? {
						messages: Array.from({ length: newest }, (_, i) => row(i + 1)),
						has_more: false,
					}
				: pathname.endsWith("/conversations")
					? {
							conversations: [{ ...channel, latest_seq: newest }],
							has_more: false,
						}
					: pathname.endsWith("/directory")
						? { members: [] }
						: pathname.endsWith("/replies")
							? {
									root: row(1),
									replies: [{ ...row(newest), thread_root_id: "bcm_1" }],
									has_more: false,
								}
							: { total: 0, organizations: [], conversations: [] };
		return Response.json({ result });
	});
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	expect(host.listeners.size).toBe(0);
});

describe("Team Bridge notification to visible reader", () => {
	it("opens the cold response alone after OAuth restore, without a computer", async () => {
		host.account = null;
		host.settled = false;
		host.cold.mockResolvedValue(response(25));
		await render();
		expect(host.router.push).not.toHaveBeenCalled();
		host.account = SELF;
		host.settled = true;
		await render();
		expect(host.router.push.mock.calls).toEqual([
			[`/team-bridge/${TENANT}/${channel.id}?messageId=bcm_25&seq=25`],
		]);
	});

	it("keeps the newest tap through cold restore, inactive app and late navigator readiness", async () => {
		host.account = null;
		host.settled = false;
		host.active = "background";
		host.ready = false;
		host.cold.mockResolvedValue(response(10));
		await render();
		await act(async () => {
			tap(11);
			tap(12);
		});
		host.account = SELF;
		host.settled = true;
		await render();
		expect(bridge.store.getState().gate).toBe("open");
		await act(async () => visibility("active"));
		expect(host.router.push).not.toHaveBeenCalled();
		await act(async () => {
			host.ready = true;
			host.onReady();
		});
		expect(host.router.push.mock.calls).toEqual([
			[`/team-bridge/${TENANT}/${channel.id}?messageId=bcm_12&seq=12`],
		]);
		expect(host.drawer.close).toHaveBeenCalledOnce();
	});
	it("retargets a mounted channel, preserves approval routing and gives a reply its own exact target", async () => {
		host.current.mockReturnValue({
			name: "team-bridge/[tenantId]/[conversationId]",
			params: { tenantId: TENANT, conversationId: channel.id },
		});
		await render();
		await act(async () => tap(13));
		expect(host.router.setParams).toHaveBeenCalledWith(
			expect.objectContaining({
				messageId: "bcm_13",
				seq: "13",
				restored: "0",
			}),
		);
		expect(host.router.push).not.toHaveBeenCalled();
		await act(async () => tap(14, { thread_root_id: "bcm_1" }));
		expect(host.router.push).toHaveBeenCalledWith(
			`/team-bridge/${TENANT}/${channel.id}/thread/bcm_1?messageId=bcm_14&seq=14`,
		);
		await act(async () =>
			tap(15, { type: "team_bridge_approval_required", approval_id: "a1" }),
		);
		expect(host.router.push).toHaveBeenLastCalledWith(
			"/team-bridge/approvals?approvalId=a1",
		);
	});
	it("discards queued taps across an account switch, wrong tenant, binding mismatch or newer relay tap", async () => {
		host.ready = false;
		await render();
		await act(async () => tap(16));
		host.account = ADA;
		await render();
		await act(async () => {
			host.ready = true;
			host.onReady();
		});
		await act(async () => tap(17, { tenant_id: "other" }));
		await act(async () => tap(18, { read_binding: "a".repeat(32) }));
		await act(async () => {
			tap(19);
			tap(20, { type: "completion" });
		});
		expect(host.router.push).not.toHaveBeenCalled();
		const read_binding = createHash("sha256")
			.update(`tb-read-v1\ninst-1\n${ADA}\nbcm_21`)
			.digest("hex")
			.slice(0, 32);
		await act(async () => tap(21, { read_binding }));
		expect(host.router.push).toHaveBeenCalledOnce();
	});
	it("recovers unmapped envelopes only for verified receipts and taps, never foreground presentation", async () => {
		host.supported = true;
		await render("timeline");
		expect(host.presentation).toHaveBeenCalledOnce();
		const handleNotification =
			host.presentation.mock.calls.at(-1)?.[0].handleNotification;
		const bound = (account: string) =>
			wire(9, {
				read_binding: createHash("sha256")
					.update(`tb-read-v1\ninst-1\n${account}\nbcm_9`)
					.digest("hex")
					.slice(0, 32),
			});
		const prior = bound(SELF);
		host.account = ADA;
		await render("timeline");
		const reads = count("/messages");
		const body = JSON.stringify(prior.request.content.data);
		for (const request of [
			{ content: { data: { body } } },
			{ content: { data: {} }, trigger: { remoteMessage: { data: { body } } } },
		]) {
			await act(async () => {
				host.received.mock.calls.at(-1)?.[0]({ request });
				host.taps.mock.calls.at(-1)?.[0]({ notification: { request } });
			});
			expect(await handleNotification({ request })).toMatchObject({
				shouldShowBanner: false,
				shouldShowList: false,
				shouldPlaySound: false,
			});
		}
		expect(host.router.push).not.toHaveBeenCalled();
		expect(count("/messages")).toBe(reads);
		const current = bound(ADA);
		expect(await handleNotification(current)).toMatchObject({
			shouldShowBanner: true,
			shouldShowList: true,
			shouldPlaySound: true,
		});
		const recovered = {
			request: { content: { data: { body: current.request.content.data } } },
		};
		await act(async () => host.received.mock.calls.at(-1)?.[0](recovered));
		expect(count("/messages")).toBe(reads + 1);
		await act(async () =>
			host.taps.mock.calls.at(-1)?.[0]({ notification: recovered }),
		);
		expect(host.router.push).toHaveBeenCalledOnce();
	});
	it("re-reads only matching visible messages, even across batched lock/unlock and blur/refocus; poll is bounded", async () => {
		await render("timeline");
		const tail = () =>
			bridge.store
				.getState()
				.threads[threadKey(TENANT, channel.id)]?.messages.at(-1)?.seq;
		expect(tail()).toBe(8);
		await act(async () => {
			deliver(8, { tenant_id: "elsewhere" });
			deliver(9, { conversation_id: "other" });
		});
		expect(count("/messages")).toBe(1);
		newest = 9;
		await act(async () => deliver(9));
		expect(tail()).toBe(9);
		newest = 10;
		await act(async () => {
			visibility("background");
			deliver(10);
			await vi.advanceTimersByTimeAsync(60000);
		});
		expect(count("/messages")).toBe(2);
		await act(async () => visibility("active"));
		expect(tail()).toBe(10);
		newest = 11;
		await act(async () => {
			visibility("inactive");
			visibility("active");
		});
		expect(tail()).toBe(11);
		host.focused = false;
		await render("timeline");
		newest = 12;
		await act(async () => {
			deliver(12);
			await vi.advanceTimersByTimeAsync(40000);
		});
		expect(tail()).toBe(11);
		host.focused = true;
		await render("timeline");
		expect(tail()).toBe(12);
		newest = 13;
		await act(async () => vi.advanceTimersByTimeAsync(20000));
		expect(tail()).toBe(13);
		expect(count("/messages")).toBe(6);
	});
	it("refreshes the channel list despite unchanged unread and filters a visible reply by exact root", async () => {
		await render("list");
		newest = 16;
		await act(async () => deliver(16));
		expect(
			bridge.store.getState().orgs[TENANT]?.conversations[0]?.latest_seq,
		).toBe(16);
		expect(count("/conversations")).toBe(2);
		await render("reply");
		await act(async () => deliver(17, { thread_root_id: "bcm_other" }));
		expect(count("/replies")).toBe(1);
		newest = 18;
		await act(async () => deliver(18, { thread_root_id: "bcm_1" }));
		expect(count("/replies")).toBe(2);
		expect(
			Object.values(bridge.store.getState().replyThreads)[0]?.replies.at(-1)
				?.seq,
		).toBe(18);
	});
});
