/** Mount the real `useSessionNotificationsRead` through React DOM and the real
 * `RelayEndpoints` request/response validators. Only OS focus/AppState and the
 * HTTP transport are synthetic. */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionSummarySchema } from "@/contracts";
import { sidebarAttention } from "@/features/sessions/session-projection";
import { RelayEndpoints, RelayHttpClient } from "@/relay";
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
			for (const target of body.ids ?? []) {
				if (unreadIds.get(target.id) === target.revision) {
					unreadIds.delete(target.id);
					changed.push(target.id);
				}
			}
			if (unreadIds.size === 0) noticeAtMs = undefined;
			return Response.json({
				changed,
				skipped: [],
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
				sessions: [summaryRow(noticeAtMs)],
				degraded: [],
				capabilities: {},
				unread: { count: unreadIds.size, degraded: [] },
				notifications: {
					unread_count: unreadIds.size,
					waiting_count: 1,
					high_water: 200 + patches.length,
				},
			});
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
			await Promise.resolve();
		});
	};

	beforeEach(() => {
		vi.useFakeTimers();
		host.focused = true;
		host.appState = "active";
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
		patches = [];
		pageRequests = [];
		sessionsGets = 0;
		trayCalls = 0;
		list.getState().applyFrame(
			{
				sessions: [summaryRow(noticeAtMs)],
				degraded: [],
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

	it("clears the blue dot (agent_unread_at_ms + sidebarAttention) from the fresh sessions frame after write", async () => {
		// Only non-ask items unread on server -> after PATCH unread map is empty,
		// host clears `agent_unread_at_ms` -> `noticeAtMs` becomes undefined.
		await draw();
		await flush(5);
		expect(patches).toHaveLength(1);
		const row = list.getState().sessionsById.get(SID);
		expect(row?.agent_unread_at_ms).toBeUndefined();
		expect(row ? sidebarAttention(row).unread : null).toBe(false);
		expect(sessionsGets).toBeGreaterThanOrEqual(1);
		expect(list.getState().notifications?.unread_count).toBe(0);
		// Badge counts from PATCH answer kept waiting_count (ask untouched).
		expect(list.getState().notifications?.waiting_count).toBe(1);
		expect(trayCalls).toBe(1);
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
