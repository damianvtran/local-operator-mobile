/** Mount the real `useSessionNotificationsRead` through React DOM and the real
 * `RelayEndpoints` request/response validators. Only OS focus/AppState and the
 * HTTP transport are synthetic. */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionSummarySchema } from "@/contracts";
import { sidebarAttention } from "@/features/sessions/session-projection";
import { resetTrayReconcileThrottleForTests } from "@/notifications/relay-session-reconcile";
import { RelayEndpoints, RelayHttpClient } from "@/relay";
import { drawerRows } from "@/state/drawer-reads";
import { createListStore } from "@/state/list-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	SESSION_NOTICE_DEBOUNCE_MS,
	SESSION_READ_MAX_ATTEMPTS,
	SESSION_READ_RETRY_BASE_MS,
	type SessionNotificationsReadInput,
	useSessionNotificationsRead,
} from "./use-session-notifications-read";

const host = vi.hoisted(() => ({
	focused: true,
	appState: "active",
	listener: null as null | ((state: string) => void),
}));

vi.mock("expo-router", () => ({ useIsFocused: () => host.focused }));
vi.mock("react-native", () => ({
	Platform: { OS: "ios" },
	AppState: {
		get currentState() {
			return host.appState;
		},
		addEventListener: (_name: string, cb: (state: string) => void) => {
			host.listener = cb;
			return {
				remove: () => {
					if (host.listener === cb) host.listener = null;
				},
			};
		},
	},
}));
vi.mock("@/features/session/warm-store", () => ({
	pushComputerHandles: { lookup: async () => "cmp-handle-1" },
}));

const nativeTray = vi.hoisted(() => ({
	items: [] as Array<{ identifier: string; data: unknown }>,
	dismissed: [] as string[],
}));

vi.mock("@/notifications/native", () => ({
	loadNotifications: async () => ({
		getPresentedNotificationsAsync: async () =>
			nativeTray.items.map((t) => ({
				request: { identifier: t.identifier, content: { data: t.data } },
			})),
		dismissNotificationAsync: async (id: string) => {
			nativeTray.dismissed.push(id);
			nativeTray.items = nativeTray.items.filter((t) => t.identifier !== id);
		},
	}),
}));

// Minimal pure seam so the REAL `defaultReconcileTray` resolves the route
// without importing the native-heavy provider module in a Node DOM test.
vi.mock("@/features/auth/connection-provider", () => ({
	connectionStore: {
		getState: () => ({
			route: { mode: "radient", tunnelId: "0123456789abcdef" },
		}),
	},
	currentWarmScope: () => ({ accountId: "synthetic-account" }),
}));

const SID = "aaaaaaaaaaa1";

const wireItem = (
	id: string,
	revision: number,
	source: "notify" | "ask" = "notify",
) => ({
	id,
	source,
	priority: "normal",
	title: `Title ${id}`,
	excerpt: "excerpt",
	created_at: 1_000,
	updated_at: 1_000,
	seq: 10,
	revision,
	read: false,
	read_via: null,
	dismissed: false,
	repeat_count: 1,
	session: { id: SID, title: "S", agent_id: "agent", live: true },
	projects: [],
	ask:
		source === "ask"
			? {
					status: "open",
					deadline_at: 2_000,
					question_count: 1,
					dismissible: true,
				}
			: null,
	actions: { dismiss: source !== "ask", answer: source === "ask", read: true },
});

const summaryRow = (unreadAtMs?: number) =>
	sessionSummarySchema.parse({
		session_id: SID,
		conversation_name: "Synthetic",
		section: "active",
		mtime: 1,
		owner_device: "synthetic-owner",
		locality: "local",
		unseen: false,
		...(unreadAtMs !== undefined ? { agent_unread_at_ms: unreadAtMs } : {}),
	});

function Probe(props: SessionNotificationsReadInput) {
	useSessionNotificationsRead(props);
	return null;
}

describe("useSessionNotificationsRead", () => {
	let dom: DomShim;
	let root: ReturnType<typeof createRoot>;
	let client: RelayEndpoints;
	let list: ReturnType<typeof createListStore>;
	let generation: number;
	let trayCalls: number;

	// In-memory server inbox for this session.
	let unreadIds: Map<string, number>;
	let failPatches: number;
	let noticeAtMs: number | undefined;
	let patches: Array<{
		op: string;
		ids?: Array<{ id: string; revision: number }>;
	}>;
	let pageRequests: Array<Record<string, unknown>>;
	let sessionsGets: number;
	let asksGets: number;
	let resolveGets: number;
	let skipAllPatches: boolean;
	let sessionsRowNoticeOverride: number | undefined;
	let sessionsUnreadCountOverride: number | undefined;

	const handleFetch = async (
		url: string,
		init?: { method?: string; body?: unknown },
	): Promise<Response> => {
		const parsed = new URL(url);
		if (parsed.pathname === "/api/notifications" && init?.method === "PATCH") {
			const body = JSON.parse(String(init.body)) as {
				op: string;
				ids?: Array<{ id: string; revision: number }>;
			};
			patches.push(body);
			if (failPatches > 0) {
				failPatches -= 1;
				return Response.json(
					{ error: "temporary failure", code: "internal" },
					{ status: 503 },
				);
			}
			const changed: string[] = [];
			const skipped: Array<{ id: string; reason: string }> = [];
			for (const target of body.ids ?? []) {
				if (skipAllPatches) {
					skipped.push({ id: target.id, reason: "stale_revision" });
					continue;
				}
				if (unreadIds.get(target.id) === target.revision) {
					unreadIds.delete(target.id);
					changed.push(target.id);
				}
			}
			if (unreadIds.size === 0) noticeAtMs = undefined;
			return Response.json({
				changed,
				skipped,
				unread_count: unreadIds.size,
				waiting_count: 1, // one open ask is STILL waiting on server and client
				high_water: 200 + patches.length,
			});
		}
		if (parsed.pathname === "/api/notifications") {
			const state = parsed.searchParams.get("state");
			const sessionId = parsed.searchParams.get("session_id");
			pageRequests.push(Object.fromEntries(parsed.searchParams.entries()));
			const items = [...unreadIds.entries()]
				.filter(() => state === "unread" && sessionId === SID)
				.map(([id, rev]) => wireItem(id, rev));
			return Response.json({
				items,
				next_cursor: null,
				unread_count: unreadIds.size,
				waiting_count: 1,
				high_water: 200,
			});
		}
		if (parsed.pathname === "/api/sessions") {
			sessionsGets += 1;
			return Response.json({
				sessions: [
					summaryRow(
						sessionsRowNoticeOverride !== undefined
							? sessionsRowNoticeOverride
							: noticeAtMs,
					),
				],
				degraded: [],
				capabilities: {},
				unread: {
					count: sessionsUnreadCountOverride ?? unreadIds.size,
					degraded: [],
				},
				notifications: {
					unread_count: unreadIds.size,
					waiting_count: 1,
					high_water: 200 + patches.length,
				},
			});
		}
		if (parsed.pathname === "/api/asks") {
			asksGets += 1;
			return Response.json({ asks: [], asks_truncated: false });
		}
		if (parsed.pathname.startsWith("/api/push/conversation/")) {
			resolveGets += 1;
			return Response.json({ session_id: SID });
		}
		throw new Error(`unexpected request ${init?.method} ${url}`);
	};

	const baseProps = (): SessionNotificationsReadInput => ({
		sessionId: SID,
		endpoints: client,
		generation,
		routeKey: "route-1",
		agentUnreadAtMs: noticeAtMs,
		blocked: false,
		list,
		reconcileTray: async () => {
			trayCalls += 1;
		},
	});

	/** Props using the REAL `defaultReconcileTray` (undefined triggers hook default). */
	const defaultTrayProps = (
		overrides: Partial<SessionNotificationsReadInput> = {},
	): Partial<SessionNotificationsReadInput> => ({
		reconcileTray: undefined,
		...overrides,
	});

	const draw = async (
		overrides: Partial<SessionNotificationsReadInput> = {},
	) => {
		await act(async () => {
			root.render(createElement(Probe, { ...baseProps(), ...overrides }));
		});
	};

	const flush = async (ms = 0) => {
		await act(async () => {
			if (ms > 0) await vi.advanceTimersByTimeAsync(ms);
			else await vi.advanceTimersByTimeAsync(1);
			// Drain multi-hop fetch/parse/dynamic-import microtask chains without
			// advancing fake timers (which could fire backoff timers early).
			for (let i = 0; i < 100; i += 1) await Promise.resolve();
		});
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);
		resetTrayReconcileThrottleForTests();
		host.focused = true;
		host.appState = "active";
		nativeTray.items = [];
		nativeTray.dismissed = [];
		dom = installDomShim();
		root = createRoot(dom.container as Element);
		list = createListStore();
		generation = list.getState().connectionGeneration;
		unreadIds = new Map([
			["n1", 3],
			["n2", 5],
		]);
		// An open ask rides `waiting`/unread items on a real server: give it an
		// item too and prove the write NEVER names it.
		noticeAtMs = 1_700;
		failPatches = 0;
		skipAllPatches = false;
		patches = [];
		pageRequests = [];
		sessionsGets = 0;
		asksGets = 0;
		resolveGets = 0;
		sessionsRowNoticeOverride = undefined;
		sessionsUnreadCountOverride = undefined;
		trayCalls = 0;
		list.getState().applyFrame(
			{
				sessions: [summaryRow(noticeAtMs)],
				degraded: [],
				digest: "D0",
				unread: { count: 2, degraded: [] },
				notifications: { unread_count: 3, waiting_count: 1, high_water: 10 },
			},
			1,
			generation,
			"live",
		);
		client = new RelayEndpoints(
			new RelayHttpClient({
				baseUrl: "https://0123456789abcdef0123456789abcdef-lop.example.com",
				auth: () => ({
					origin: null,
					cookie: "synthetic-cookie",
					credentials: "omit",
				}),
				fetchImpl: (input, init) =>
					handleFetch(
						String(input),
						init as { method?: string; body?: unknown },
					),
			}),
		);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		dom.dispose();
		vi.useRealTimers();
		expect(host.listener).toBeNull();
	});

	it("waits until unblocked+focused+active, then acks non-ask tokens ONCE per visit and updates badge & blue dot", async () => {
		// Seed server unread map WITH an ask item to prove it is never written.
		unreadIds.set("ask:aaaaaaaaaaa1:q1", 9);
		list
			.getState()
			.applyInboxCounts(
				{ unread_count: 3, waiting_count: 1, high_water: 10 },
				generation,
			);
		const beforeRow = list.getState().sessions[0];
		expect(beforeRow ? sidebarAttention(beforeRow).unread : null).toBe(true);

		// Still blocked (sheet open / loading): zero network traffic.
		await draw({ blocked: true });
		await flush(2_000);
		expect(pageRequests).toHaveLength(0);
		expect(patches).toHaveLength(0);

		// Sheet closes -> genuinely viewed -> one boundary walk + PATCH.
		await draw({ blocked: false });
		await flush(5);
		expect(pageRequests.length).toBeGreaterThanOrEqual(1);
		expect(patches).toHaveLength(1);
		expect(patches[0]).toEqual({
			op: "read",
			ids: [
				{ id: "n1", revision: 3 },
				{ id: "n2", revision: 5 },
			],
		});
		// Badge moved 3 -> 1 from the PATCH answer (the 1 left is the OPEN ASK,
		// never marked read), and the write named ONLY the two non-ask tokens.
		expect(list.getState().notifications?.unread_count).toBe(1);
		expect(unreadIds.has("ask:aaaaaaaaaaa1:q1")).toBe(true);

		// Re-renders, sheet open/close, blur/refocus within SAME visit: no new ack.
		await draw({ blocked: true });
		await draw({ blocked: false });
		host.focused = false;
		await draw({ blocked: false });
		host.focused = true;
		await draw({ blocked: false });
		await flush(10_000);
		expect(patches).toHaveLength(1);
		expect(trayCalls).toBe(1);
	});

	it("clears the blue dot via drawerReads overlay immediately after write without touching SSE rows, unread, or lastDigest", async () => {
		// Only non-ask items unread on server -> after PATCH server clears notice.
		await draw();
		await flush(5);
		expect(patches).toHaveLength(1);
		// No post-walk `GET /api/sessions` from runOnce (reconcileTray is mocked).
		expect(sessionsGets).toBe(0);
		// Stream-owned state is untouched: digest, unread block, raw row stamp.
		expect(list.getState().lastDigest).toBe("D0");
		expect(list.getState().unread?.count).toBe(2);
		expect(list.getState().sessionsById.get(SID)?.agent_unread_at_ms).toBe(
			1_700,
		);
		// Home/Drawer render `drawerRows(...)` -> blue dot cleared immediately.
		const overlaid = drawerRows(
			list.getState().sessions,
			list.getState().drawerReads,
		)[0];
		expect(overlaid?.agent_unread_at_ms).toBeUndefined();
		expect(overlaid ? sidebarAttention(overlaid).unread : null).toBe(false);
		expect(list.getState().notifications?.unread_count).toBe(0);
		// Badge counts from PATCH answer kept waiting_count (ask untouched).
		expect(list.getState().notifications?.waiting_count).toBe(1);
		expect(trayCalls).toBe(1);

		// Next SSE delta (stream caught up) applies cleanly on D0 and retires overlay.
		expect(
			list.getState().applyDelta(
				{
					base_digest: "D0",
					digest: "D1",
					upsert: [summaryRow(undefined)],
					fields: { unread: { count: 0, degraded: [] } },
				},
				2,
				generation,
			),
		).toBe(true);
		expect(list.getState().drawerReads.has(SID)).toBe(false);
		expect(list.getState().lastDigest).toBe("D1");
	});

	it("acks again when agent_unread_at_ms advances while still viewing (debounced, coalesced)", async () => {
		await draw();
		await flush(5);
		expect(patches).toHaveLength(1);

		// New notice arrives while viewing, twice in a burst within 750 ms.
		noticeAtMs = 1_800;
		unreadIds.set("n3", 11);
		await draw({ agentUnreadAtMs: 1_800 });
		await flush(300);
		expect(patches).toHaveLength(1); // still inside debounce

		noticeAtMs = 1_850;
		unreadIds.set("n4", 12);
		await draw({ agentUnreadAtMs: 1_850 });
		await flush(SESSION_NOTICE_DEBOUNCE_MS);
		expect(patches).toHaveLength(2);
		expect(patches[1]?.ids).toEqual(
			expect.arrayContaining([
				{ id: "n3", revision: 11 },
				{ id: "n4", revision: 12 },
			]),
		);

		// Unrelated re-render with SAME stamp: no new ack.
		await draw({ agentUnreadAtMs: 1_850, blocked: false });
		await flush(5_000);
		expect(patches).toHaveLength(2);
	});

	it("backs off on server refusal and stops retrying when backgrounded/unmounted", async () => {
		failPatches = SESSION_READ_MAX_ATTEMPTS + 3;
		await draw();
		// First attempt + retry backoffs (1s, 2s, 4s, 8s...). Advance partially.
		await flush(1_500);
		const callsMidway = patches.length;
		expect(callsMidway).toBeGreaterThanOrEqual(2);

		// App goes to background mid-retry -> aborts and stops immediately.
		await act(async () => {
			host.appState = "background";
			host.listener?.("background");
		});
		const beforeBg = patches.length;
		await flush(60_000);
		expect(patches.length).toBe(beforeBg);
	});

	it("retries a transient failure and succeeds within the bounded attempt budget", async () => {
		failPatches = 2; // first 2 PATCHes 503, 3rd succeeds
		await draw();
		await flush(
			SESSION_READ_RETRY_BASE_MS + 2 * SESSION_READ_RETRY_BASE_MS + 50,
		);
		expect(patches.length).toBe(3);
		expect(unreadIds.size).toBe(0);
		expect(trayCalls).toBe(1);
	});

	it("R1-3: observed === 0 && changed === 0 does zero post-walk work (no sessions GET, no list writes, no tray reconcile)", async () => {
		unreadIds = new Map(); // only nothing left -> observed 0, changed 0
		const beforeFrame = list.getState();
		await draw(defaultTrayProps());
		await flush(5_000);
		expect(pageRequests.length).toBe(1); // walked once to prove nothing unread
		expect(patches).toHaveLength(0); // never PATCHes an empty token set
		expect(sessionsGets).toBe(0);
		expect(asksGets).toBe(0);
		expect(resolveGets).toBe(0);
		expect(nativeTray.dismissed).toEqual([]);
		expect(list.getState().lastDigest).toBe("D0");
		expect(list.getState().unread?.count).toBe(2);
		expect(list.getState().frameCount).toBe(beforeFrame.frameCount);
	});

	it("R1-3: changed > 0 with real defaultReconcileTray fetches client.sessions AT MOST ONCE and never regresses SSE state", async () => {
		// Tray has a completion banner so a buggy tray reconcile would do full work.
		nativeTray.items = [
			{
				identifier: "b-comp",
				data: {
					v: 1,
					type: "completion",
					computer: "cmp-handle-1",
					conversation: "cv1",
					completion_token: "tok-b-comp",
				},
			},
		];
		// Simulate an OLDER REST sessions snapshot (row notice 1000, unread 4).
		sessionsRowNoticeOverride = 1_000;
		sessionsUnreadCountOverride = 4;
		await draw(defaultTrayProps());
		await flush(50);

		expect(patches).toHaveLength(1); // changed = 2 > 0
		// The ONLY sessions GET is the single one inside defaultReconcileTray.
		expect(sessionsGets).toBe(1);
		expect(list.getState().lastDigest).toBe("D0");
		expect(list.getState().sessionsById.get(SID)?.agent_unread_at_ms).toBe(
			1_700,
		);
		expect(list.getState().unread?.count).toBe(2);
		// Blue dot still cleared locally via drawerReads overlay.
		const overlaid = drawerRows(
			list.getState().sessions,
			list.getState().drawerReads,
		)[0];
		expect(overlaid ? sidebarAttention(overlaid).unread : null).toBe(false);
		expect(
			list
				.getState()
				.applyDelta(
					{ base_digest: "D0", digest: "D1", upsert: [summaryRow()] },
					3,
					generation,
				),
		).toBe(true);
	});

	it("R1-3: all tokens skipped stale_revision (observed > 0, changed === 0) skips tray/list storm", async () => {
		skipAllPatches = true;
		await draw(defaultTrayProps());
		await flush(5_000);
		expect(patches).toHaveLength(1);
		expect(sessionsGets).toBe(0);
		expect(asksGets).toBe(0);
		expect(list.getState().lastDigest).toBe("D0");
		expect(list.getState().unread?.count).toBe(2);
	});

	it("R1-5: exhausting SESSION_READ_MAX_ATTEMPTS leaves visitDone false — zero requests while viewing, one fresh bounded burst on blur+refocus and background+active", async () => {
		failPatches = 1_000; // persistent 503 on every PATCH
		await draw();
		await flush(1);
		await flush(30_000); // covers 1s + 2s + 4s + 8s backoff + all 5 attempts
		expect(patches).toHaveLength(SESSION_READ_MAX_ATTEMPTS);
		const getsAfterBurst = pageRequests.length;
		expect(trayCalls).toBe(0);
		expect(sessionsGets).toBe(0);

		// Stay active+focused+unblocked: re-render repeatedly and advance minutes.
		for (let i = 0; i < 4; i += 1) {
			await draw({ blocked: false });
			await flush(60_000);
		}
		expect(patches).toHaveLength(SESSION_READ_MAX_ATTEMPTS);
		expect(pageRequests).toHaveLength(getsAfterBurst);

		// Blur: still zero. Refocus: ONE fresh bounded burst (5 more attempts), then stops.
		host.focused = false;
		await draw({ blocked: false });
		await flush(60_000);
		expect(patches).toHaveLength(SESSION_READ_MAX_ATTEMPTS);
		host.focused = true;
		await draw({ blocked: false });
		await flush(30_000);
		expect(patches).toHaveLength(2 * SESSION_READ_MAX_ATTEMPTS);
		await draw({ blocked: false });
		await flush(180_000);
		expect(patches).toHaveLength(2 * SESSION_READ_MAX_ATTEMPTS);

		// Background+active transition retries again and succeeds once server recovers.
		failPatches = 0;
		host.appState = "background";
		await act(async () => host.listener?.("background"));
		await draw({ blocked: false });
		await flush(60_000);
		expect(patches).toHaveLength(2 * SESSION_READ_MAX_ATTEMPTS);
		host.appState = "active";
		await act(async () => host.listener?.("active"));
		await draw({ blocked: false });
		await flush(50);
		expect(patches).toHaveLength(2 * SESSION_READ_MAX_ATTEMPTS + 1);
		expect(unreadIds.size).toBe(0);
		expect(trayCalls).toBe(1);
		// Once recovered, further focus/sheet transitions never re-ack this visit.
		await draw({ blocked: true });
		await draw({ blocked: false });
		await flush(60_000);
		expect(patches).toHaveLength(2 * SESSION_READ_MAX_ATTEMPTS + 1);
	});

	it("stops and does not apply results after unmount mid-write", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const slowClient = new RelayEndpoints(
			new RelayHttpClient({
				baseUrl: "https://0123456789abcdef0123456789abcdef-lop.example.com",
				auth: () => ({
					origin: null,
					cookie: "synthetic-cookie",
					credentials: "omit",
				}),
				fetchImpl: async (input, init) => {
					const u = new URL(String(input));
					if (u.pathname === "/api/notifications" && init?.method === "PATCH") {
						patches.push(JSON.parse(String(init.body)));
						await gate;
						return Response.json({
							changed: ["n1", "n2"],
							skipped: [],
							unread_count: 0,
							high_water: 999,
						});
					}
					return handleFetch(
						String(input),
						init as { method?: string; body?: unknown },
					);
				},
			}),
		);
		await draw({ endpoints: slowClient });
		await flush(5);
		expect(patches).toHaveLength(1);
		await act(async () => root.unmount());
		release();
		await flush(50);
		// Store badge never received the late write's counts.
		expect(list.getState().notifications?.unread_count).toBe(3);
		expect(trayCalls).toBe(0);
	});
});
