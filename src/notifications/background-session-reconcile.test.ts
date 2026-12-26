/** Background task + `runBackgroundPushRefresh` integration with the registered
 * computer-session reconciler: injected OS envelopes through the ACTUAL task
 * callback, real `reconcileRelaySessionBanners` and fake tray/relay client. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nativeSeam = vi.hoisted(() => ({
	tray: [] as Array<{ identifier: string; data: unknown }>,
	dismissed: [] as string[],
}));
const outboxSeam = vi.hoisted(() => ({ drain: vi.fn(async () => undefined) }));

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("@/features/session/outbox", () => ({
	outbox: { drainForBackgroundWake: outboxSeam.drain },
}));
vi.mock("@/notifications/native", () => ({
	loadNotifications: async () => ({
		getPresentedNotificationsAsync: async () =>
			nativeSeam.tray.map((t) => ({
				request: { identifier: t.identifier, content: { data: t.data } },
			})),
		dismissNotificationAsync: async (id: string) => {
			nativeSeam.dismissed.push(id);
			nativeSeam.tray = nativeSeam.tray.filter((t) => t.identifier !== id);
		},
	}),
}));

import type { RelayEndpoints } from "@/relay/endpoints";
import {
	BackgroundResult,
	type BackgroundUnreadScope,
	resetBackgroundUnreadScopeForTests,
} from "./background-clear";
import { runBackgroundPushRefresh } from "./background-push-refresh";
import { backgroundNotificationTask } from "./background-task";
import {
	loadNativeTrayPort,
	reconcileRelaySessionBanners,
} from "./relay-session-reconcile";
import { registerBackgroundSessionReconcile } from "./session-banner-reconcile";

const CMP = "cmp-background-handle";
const SID = "aaaaaaaaaaa1";

// `backgroundNotificationTask({data})` unwraps the task event's `data` once, so
// the OS envelope's task-arg `data` wraps the NotificationTaskPayload (`data`).
const ios = (body: Record<string, unknown>) => ({
	data: { data: { body, dataString: JSON.stringify(body) } },
	notification: null,
});
const android = (body: Record<string, unknown>) => ({
	data: { data: { body: JSON.stringify(body) } },
});

const completionBanner = (
	id: string,
	conversation: string,
	computer = CMP,
) => ({
	identifier: id,
	data: {
		v: 1,
		type: "completion",
		computer,
		conversation,
		completion_token: `tok-${id}`,
	},
});

describe("background computer `attention` session reconciliation", () => {
	afterEach(() => {
		registerBackgroundSessionReconcile(null);
		resetBackgroundUnreadScopeForTests();
		vi.useRealTimers();
	});

	beforeEach(() => {
		nativeSeam.tray = [];
		nativeSeam.dismissed = [];
		outboxSeam.drain.mockClear();
	});

	it.each([
		["iOS", ios],
		["Android", android],
	])(
		"%s silent attention with count=14 dismisses only proven-read banners through backgroundNotificationTask, concurrently with outbox drain",
		async (_os, wrap) => {
			const active = true;
			let bridgeReads = 0;
			const client = {
				sessions: async () => ({
					sessions: [
						{ session_id: SID, unseen: false },
						{ session_id: "bbbbbbbbbbb2", unseen: true },
					],
					degraded: [],
					unread: { count: 14, degraded: [] },
				}),
				resolveConversation: async (handle: string) => {
					const map: Record<string, string> = {
						cv1: SID,
						cv2: "bbbbbbbbbbb2",
					};
					if (!map[handle]) throw new Error("404");
					return { session_id: map[handle] };
				},
				notifications: async () => ({
					items: [],
					next_cursor: null,
					high_water: 10,
					unread_count: 14,
					waiting_count: 1,
				}),
				asks: async () => ({
					asks: [{ ask_id: "open1", status: "open" }],
					asks_truncated: false,
				}),
			} as unknown as RelayEndpoints;

			// Register reconciler exactly like `connection-provider.tsx`'s live route.
			registerBackgroundSessionReconcile(async (push, signal) => {
				if (!active || signal.aborted || push.computer !== CMP) return false;
				const tray = await loadNativeTrayPort();
				if (tray === null || signal.aborted || !active) return false;
				const result = await reconcileRelaySessionBanners(
					client,
					{
						tray,
						isCurrent: () => active && !signal.aborted,
					},
					{ signal, expectedComputer: CMP },
				);
				return result.dismissed.length > 0;
			});
			// Team Bridge scope also present — proves Bridge badge still refreshes
			// and Bridge banners are NEVER dismissed by the computer path.
			const bridgeScope: BackgroundUnreadScope = {
				isActive: () => true,
				refreshUnread: async () => {
					bridgeReads += 1;
					return { total: 2, byTenant: new Map() };
				},
			};
			const { registerBackgroundUnreadScope } = await import(
				"./background-clear"
			);
			const stopBridge = registerBackgroundUnreadScope(bridgeScope);

			nativeSeam.tray = [
				completionBanner("read-comp", "cv1"),
				completionBanner("unread-comp", "cv2"),
				{
					identifier: "notif-read",
					data: {
						v: 1,
						type: "completion",
						computer: CMP,
						conversation: "cv1",
						completion_token: "notif:item-1:r4",
					},
				},
				{
					identifier: "ask-open",
					data: {
						v: 1,
						type: "completion",
						computer: CMP,
						conversation: "cv1",
						completion_token: "ask:open1",
					},
				},
				completionBanner("other-computer", "cv1", "cmp-OTHER"),
				{
					identifier: "bridge-banner",
					data: { v: 1, type: "team_bridge_message", tenant_id: "t1" },
				},
			];

			const result = await backgroundNotificationTask(
				wrap({ v: 1, type: "attention", computer: CMP, count: 14 }),
			);
			stopBridge();
			expect(result).toBe(BackgroundResult.NewData);
			expect(outboxSeam.drain).toHaveBeenCalledTimes(1);
			expect(bridgeReads).toBe(1);
			expect(nativeSeam.dismissed.sort()).toEqual(
				["notif-read", "read-comp"].sort(),
			);
			const remaining = nativeSeam.tray.map((t) => t.identifier).sort();
			expect(remaining).toEqual(
				["ask-open", "bridge-banner", "other-computer", "unread-comp"].sort(),
			);
		},
	);

	it("unregistered reconciler + no Bridge scope falls back cleanly without throwing", async () => {
		nativeSeam.tray = [completionBanner("read-comp", "cv1")];
		const result = await backgroundNotificationTask(
			ios({ v: 1, type: "attention", computer: CMP, count: 0 }),
		);
		// No reconciler and no live warm scope: NoData, and never a blind
		// `count === 0` tray sweep — the banner stays rather than being guessed.
		expect(result).toBe(BackgroundResult.NoData);
		expect(nativeSeam.dismissed).toEqual([]);
	});

	it("passes the REMAINING budget after Bridge clear to warm sync, and bounds a hung reconciler to that same budget", async () => {
		vi.useFakeTimers();
		const pushed = vi.fn(async () => false);
		let reconcilerSignalAborted = false;
		registerBackgroundSessionReconcile(
			(_push, signal) =>
				new Promise<boolean>(() => {
					signal.addEventListener("abort", () => {
						reconcilerSignalAborted = true;
					});
				}),
		);
		const pending = runBackgroundPushRefresh(
			{ data: { body: { v: 1, type: "attention", computer: CMP, count: 14 } } },
			{
				scope: async () => ({
					isActive: () => true,
					refreshUnread: async () => {
						await new Promise((resolve) => setTimeout(resolve, 5_000));
						return { total: 0, byTenant: new Map() };
					},
				}),
				presented: async () => [],
				dismiss: async () => undefined,
				badgeSettled: async () => undefined,
			},
			{ pushed },
			25_000,
		);
		await vi.advanceTimersByTimeAsync(5_000);
		// Hung reconciler is bounded by its own 25 s AbortController timer: after
		// 25 s it is aborted and resolves false; `sync.pushed` receives the
		// remaining budget `Math.max(0, deadline - Date.now())` (0 here).
		expect(reconcilerSignalAborted).toBe(false);
		await vi.advanceTimersByTimeAsync(20_000);
		const result = await pending;
		expect(reconcilerSignalAborted).toBe(true);
		expect(pushed).toHaveBeenCalledWith(
			{ reason: "attention", computer: CMP },
			0,
		);
		// Reconciler did not change anything and warm sync got 0 ms -> NoData from
		// Bridge (Bridge unread returned a value at 5s so `runBackgroundClear` NewData;
		// `pushed` returned false, `reconciled` false -> `cleared` = NewData).
		expect(result).toBe(BackgroundResult.NewData);
	});
});
