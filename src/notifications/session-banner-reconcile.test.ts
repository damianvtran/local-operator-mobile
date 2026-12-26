import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionSummary } from "@/contracts";
import type { RelayEndpoints } from "@/relay/endpoints";
import { createListStore } from "@/state/list-store";
import {
	applyRelaySessionsFrame,
	readAllSessionUnreadItems,
	readOpenRelayAskIds,
	reconcileRelaySessionBanners,
} from "./relay-session-reconcile";
import {
	classifySessionBanner,
	getBackgroundSessionReconcile,
	reconcileSessionBanners,
	registerBackgroundSessionReconcile,
	resetBackgroundSessionReconcileForTests,
	runRegisteredBackgroundSessionReconcile,
	type SessionBannerReconcileDeps,
	type SessionListSnapshotLike,
} from "./session-banner-reconcile";

const CMP = "cmp-handle-aaaaaaaa";
const PAGE_BOUND_RE = /page bound/;
const TRUNCATED_RE = /truncated/;

afterEach(() => {
	resetBackgroundSessionReconcileForTests();
	vi.useRealTimers();
});

const completion = (
	identifier: string,
	conversation: string,
	extra: Record<string, unknown> = {},
) => ({
	identifier,
	data: {
		v: 1,
		type: "completion",
		computer: CMP,
		conversation,
		completion_token: `tok-${identifier}`,
		...extra,
	},
});

const notifBanner = (
	identifier: string,
	conversation: string,
	itemId: string,
	rev = 3,
) =>
	completion(identifier, conversation, {
		completion_token: `notif:${itemId}:r${rev}`,
		kind: "urgent",
	});

const askBanner = (identifier: string, conversation: string, askId: string) =>
	completion(identifier, conversation, {
		completion_token: `ask:${askId}`,
		kind: "ask",
	});

interface HarnessOptions {
	presented?: Array<{ identifier: string; data: unknown }>;
	handles?: Record<string, string | null>;
	sessions?: Array<{ session_id: string; unseen?: boolean | null }>;
	unreadBlock?: { count?: number; degraded?: string[] } | null;
	unreadItems?: Record<string, Array<{ id: string; source: string }>>;
	openAsks?: string[];
	failResolve?: boolean;
	failSessions?: boolean;
	failUnreadFor?: string[];
	failAsks?: boolean;
	onDismiss?: (id: string) => void;
}

function harness(options: HarnessOptions = {}) {
	const dismissed: string[] = [];
	const dismissAttempts: string[] = [];
	const resolveCalls: string[] = [];
	const unreadItemCalls: string[] = [];
	let sessionsCalls = 0;
	let openAskCalls = 0;

	const deps: SessionBannerReconcileDeps = {
		presented: async () => options.presented ?? [],
		dismiss: async (id) => {
			dismissAttempts.push(id);
			options.onDismiss?.(id);
			dismissed.push(id);
		},
		resolve: async (handle) => {
			resolveCalls.push(handle);
			if (options.failResolve) throw new Error("resolve network error");
			return options.handles?.[handle] ?? null;
		},
		sessions: async () => {
			sessionsCalls += 1;
			if (options.failSessions) throw new Error("sessions failed");
			const frame: SessionListSnapshotLike = {
				sessions: options.sessions ?? [],
				...(options.unreadBlock !== undefined
					? { unread: options.unreadBlock }
					: {}),
			};
			return frame;
		},
		listUnreadItems: async (sessionId) => {
			unreadItemCalls.push(sessionId);
			if (options.failUnreadFor?.includes(sessionId))
				throw new Error("notifications read failed");
			return options.unreadItems?.[sessionId] ?? [];
		},
		openAskIds: async () => {
			openAskCalls += 1;
			if (options.failAsks) throw new Error("asks failed");
			return options.openAsks ?? [];
		},
	};

	return {
		deps,
		dismissed,
		dismissAttempts,
		resolveCalls,
		unreadItemCalls,
		counts: () => ({
			sessionsCalls,
			openAskCalls,
		}),
	};
}

describe("classifySessionBanner", () => {
	it("skips Team Bridge, attention, Crossing and non-banner shapes", () => {
		for (const type of [
			"team_bridge_message",
			"team_bridge_approval_required",
			"team_bridge_read",
			"team_bridge",
			"attention",
			"crossing_request_changed",
			"crossing_approval_changed",
		]) {
			expect(
				classifySessionBanner(
					{ v: 1, type, computer: CMP, conversation: "cv1" },
					CMP,
				),
			).toBeNull();
		}
		expect(classifySessionBanner(null)).toBeNull();
		expect(
			classifySessionBanner({ type: "unknown_no_conversation" }),
		).toBeNull();
		expect(classifySessionBanner("not json")).toBeNull();
	});

	it("accepts unknown/missing type with a string conversation handle (baseline compat)", () => {
		expect(
			classifySessionBanner({ conversation: "cv1", computer: CMP }, CMP),
		).toEqual({ kind: "completion", conversation: "cv1" });
	});

	it("parses notif: (greedy item id up to last :r<digits>), ask: and completion tokens", () => {
		expect(
			classifySessionBanner({
				type: "completion",
				conversation: "cv1",
				completion_token: "notif:item:with:colon:r42",
			}),
		).toEqual({
			kind: "notif",
			conversation: "cv1",
			itemId: "item:with:colon",
		});
		expect(
			classifySessionBanner({
				type: "completion",
				conversation: "cv1",
				completion_token: "ask:ask-123",
			}),
		).toEqual({ kind: "ask", conversation: "cv1", askId: "ask-123" });
		expect(
			classifySessionBanner({
				type: "completion",
				conversation: "cv1",
				completion_token: "00000000-0000-4000-8000-000000000000",
			}),
		).toEqual({ kind: "completion", conversation: "cv1" });
		expect(
			classifySessionBanner({ type: "digest", computer: CMP }, CMP),
		).toEqual({
			kind: "digest",
		});
	});

	it("skips banners whose computer differs from expectedComputer (and allows bare banners)", () => {
		expect(
			classifySessionBanner(
				{ type: "completion", computer: "other-cmp", conversation: "cv1" },
				CMP,
			),
		).toBeNull();
		expect(
			classifySessionBanner({ type: "digest", computer: "other-cmp" }, CMP),
		).toBeNull();
	});

	it("parses body-wrapped, dataString, JSON-string and unwrapped content.data shapes identically (f)", () => {
		const obj = {
			v: 1,
			type: "completion",
			computer: CMP,
			conversation: "cv1",
			completion_token: "notif:n-77:r5",
		};
		const shapes: unknown[] = [
			obj, // unwrapped content.data
			{ body: obj }, // iOS background task userInfo.body
			{ body: JSON.stringify(obj) }, // Android FCM body string
			{ dataString: JSON.stringify(obj) }, // Android dataString
			JSON.stringify(obj), // raw JSON string
		];
		for (const shape of shapes) {
			expect(classifySessionBanner(shape, CMP)).toEqual({
				kind: "notif",
				conversation: "cv1",
				itemId: "n-77",
			});
		}
	});
});

describe("reconcileSessionBanners", () => {
	it("(a) dismisses completion banners for sessions now unseen:false even with non-zero attention count, keeps still-unseen", async () => {
		// `attention.count` is 14 in the push that triggered this pass — the pure
		// reconciler never receives or reads it. Prove via the background entry too.
		const h = harness({
			presented: [
				completion("b-read", "cv1"),
				completion("b-unread", "cv2"),
				completion("b-missing-row", "cv3"),
			],
			handles: {
				cv1: "aaaaaaaaaaa1",
				cv2: "aaaaaaaaaaa2",
				cv3: "aaaaaaaaaaa3",
			},
			sessions: [
				{ session_id: "aaaaaaaaaaa1", unseen: false },
				{ session_id: "aaaaaaaaaaa2", unseen: true },
			],
		});
		registerBackgroundSessionReconcile(async (_push, signal) => {
			const r = await reconcileSessionBanners(h.deps, {
				signal,
				expectedComputer: CMP,
			});
			return r.dismissed.length > 0;
		});
		const changed = await runRegisteredBackgroundSessionReconcile(
			{ computer: CMP, count: 14 },
			10_000,
		);
		expect(changed).toBe(true);
		expect(h.dismissed).toEqual(["b-read"]);
		expect(h.dismissed).not.toContain("b-unread");
		expect(h.dismissed).not.toContain("b-missing-row");
	});

	it("(b) notif: banner dismissed iff item absent from session's unread items; kept on still-unread or failed fetch", async () => {
		const h = harness({
			presented: [
				notifBanner("read-1", "cv1", "item-a"),
				notifBanner("still-unread", "cv1", "item-b"),
				notifBanner("other-sess-ok", "cv2", "item-c"),
				notifBanner("non-ask-unread-kept", "cv2", "item-live"),
				notifBanner("failed-sess", "cv3", "item-d"),
			],
			handles: {
				cv1: "aaaaaaaaaaa1",
				cv2: "aaaaaaaaaaa2",
				cv3: "aaaaaaaaaaa3",
			},
			sessions: [],
			unreadItems: {
				aaaaaaaaaaa1: [{ id: "item-b", source: "notify" }],
				// cv2 has an unread ASK row (`item-c` itself is NOT unread — it was
				// dismissed or read, so its banner goes) and an unread NON-ASK row
				// `item-live` (which must keep `non-ask-unread-kept`). The ask row
				// never keeps a `notif:` banner and never masks non-ask rows.
				aaaaaaaaaaa2: [
					{ id: "ask:aaaaaaaaaaa2:q1", source: "ask" },
					{ id: "item-live", source: "notify" },
				],
			},
			failUnreadFor: ["aaaaaaaaaaa3"],
		});
		const result = await reconcileSessionBanners(h.deps);
		expect(h.dismissed.sort()).toEqual(["other-sess-ok", "read-1"].sort());
		expect(result.dismissed.sort()).toEqual(["other-sess-ok", "read-1"].sort());
		expect(h.dismissed).not.toContain("still-unread");
		expect(h.dismissed).not.toContain("non-ask-unread-kept");
		expect(h.dismissed).not.toContain("failed-sess");
		expect(result.unknown).toBe(1); // failed-sess only
		expect(result.kept).toBe(2); // still-unread + non-ask-unread-kept
	});

	it("(b) per-session unread reads are deduped per session and cached across that session's banners", async () => {
		const h = harness({
			presented: [
				notifBanner("n1", "cv1", "x1"),
				notifBanner("n2", "cv1", "x2"),
				completion("c1", "cv1"),
			],
			handles: { cv1: "aaaaaaaaaaa1" },
			sessions: [{ session_id: "aaaaaaaaaaa1", unseen: true }],
			unreadItems: { aaaaaaaaaaa1: [{ id: "x1", source: "notify" }] },
		});
		await reconcileSessionBanners(h.deps);
		expect(h.unreadItemCalls).toEqual(["aaaaaaaaaaa1"]);
		expect(h.dismissed).toEqual(["n2"]);
	});

	it("(c) ask: banner kept while open, dismissed when closed, kept when asks read fails", async () => {
		const openHarness = harness({
			presented: [askBanner("ask-open", "cv1", "a1")],
			handles: { cv1: "aaaaaaaaaaa1" },
			openAsks: ["a1"],
		});
		const r1 = await reconcileSessionBanners(openHarness.deps);
		expect(openHarness.dismissed).toEqual([]);
		expect(r1.kept).toBe(1);

		const closedHarness = harness({
			presented: [askBanner("ask-closed", "cv1", "a1")],
			handles: { cv1: "aaaaaaaaaaa1" },
			openAsks: [],
		});
		await reconcileSessionBanners(closedHarness.deps);
		expect(closedHarness.dismissed).toEqual(["ask-closed"]);

		const failedHarness = harness({
			presented: [askBanner("ask-failed", "cv1", "a1")],
			handles: { cv1: "aaaaaaaaaaa1" },
			failAsks: true,
		});
		const r3 = await reconcileSessionBanners(failedHarness.deps);
		expect(failedHarness.dismissed).toEqual([]);
		expect(r3.unknown).toBe(1);
		expect(failedHarness.counts().openAskCalls).toBe(1);
	});

	it("open asks are never read when there are no ask: banners", async () => {
		const h = harness({
			presented: [completion("c1", "cv1")],
			handles: { cv1: "aaaaaaaaaaa1" },
			sessions: [{ session_id: "aaaaaaaaaaa1", unseen: false }],
		});
		await reconcileSessionBanners(h.deps);
		expect(h.counts().openAskCalls).toBe(0);
	});

	it("(d) leaves cross-computer and Team Bridge / attention / crossing banners completely untouched", async () => {
		const h = harness({
			presented: [
				completion("other-cmp", "cv1", { computer: "cmp-OTHER" }),
				{
					identifier: "tb-1",
					data: { v: 1, type: "team_bridge_message", conversation: "cv1" },
				},
				{
					identifier: "tb-2",
					data: {
						v: 1,
						type: "team_bridge_approval_required",
						conversation: "cv1",
					},
				},
				{
					identifier: "att-1",
					data: { v: 1, type: "attention", computer: CMP, count: 0 },
				},
				{
					identifier: "cr-1",
					data: {
						v: 1,
						type: "crossing_request_changed",
						conversation: "cv1",
					},
				},
			],
			handles: { cv1: "aaaaaaaaaaa1" },
			sessions: [{ session_id: "aaaaaaaaaaa1", unseen: false }],
		});
		const result = await reconcileSessionBanners(h.deps, {
			expectedComputer: CMP,
		});
		expect(result).toEqual({ dismissed: [], kept: 0, unknown: 0 });
		expect(h.dismissed).toEqual([]);
		// Nothing in scope -> zero network calls at all.
		expect(h.resolveCalls).toEqual([]);
		expect(h.counts().sessionsCalls).toBe(0);
	});

	it("cross-computer mismatched banner ignored while same-computer banner still reconciled", async () => {
		const h = harness({
			presented: [
				completion("other", "cv1", { computer: "cmp-OTHER" }),
				completion("mine", "cv2"),
			],
			handles: { cv1: "aaaaaaaaaaa1", cv2: "aaaaaaaaaaa2" },
			sessions: [
				{ session_id: "aaaaaaaaaaa1", unseen: false },
				{ session_id: "aaaaaaaaaaa2", unseen: false },
			],
		});
		await reconcileSessionBanners(h.deps, { expectedComputer: CMP });
		expect(h.dismissed).toEqual(["mine"]);
	});

	it("(e) NEVER dismisses a banner that arrived DURING the authoritative reads", async () => {
		const tray = [completion("early-banner", "cv1")];
		let presentedCalls = 0;
		const dismissed: string[] = [];
		const deps: SessionBannerReconcileDeps = {
			presented: async () => {
				presentedCalls += 1;
				return tray.map((b) => ({ ...b }));
			},
			dismiss: async (id) => {
				dismissed.push(id);
			},
			resolve: async () => {
				// A new push arrives on the phone mid-read (unread, not in snapshot).
				tray.push(completion("late-arrival", "cv1"));
				return "aaaaaaaaaaa1";
			},
			sessions: async () => ({
				sessions: [{ session_id: "aaaaaaaaaaa1", unseen: false }],
			}),
			listUnreadItems: async () => [],
			openAskIds: async () => [],
		};
		const result = await reconcileSessionBanners(deps);
		expect(presentedCalls).toBe(1);
		expect(dismissed).toEqual(["early-banner"]);
		expect(dismissed).not.toContain("late-arrival");
		expect(result).toEqual({
			dismissed: ["early-banner"],
			kept: 0,
			unknown: 0,
		});
	});

	it("unknown/404 conversation handle is never dismissed, for completion, notif and ask banners alike", async () => {
		const h = harness({
			presented: [
				completion("c-unknown", "cv-missing"),
				notifBanner("n-unknown", "cv-missing", "i1"),
				askBanner("a-unknown", "cv-missing", "ask1"),
			],
			handles: {}, // none resolve -> null
			sessions: [{ session_id: "aaaaaaaaaaa1", unseen: false }],
			openAsks: [],
		});
		const result = await reconcileSessionBanners(h.deps);
		expect(result.dismissed).toEqual([]);
		expect(h.dismissed).toEqual([]);
		expect(result.unknown).toBe(3);
	});

	it("sessions read failure keeps completion and digest banners; openAskIds failure keeps ask banners only", async () => {
		const h = harness({
			presented: [
				completion("c1", "cv1"),
				{
					identifier: "dig-1",
					data: { v: 1, type: "digest", computer: CMP },
				},
			],
			handles: { cv1: "aaaaaaaaaaa1" },
			failSessions: true,
		});
		const r = await reconcileSessionBanners(h.deps);
		expect(r.dismissed).toEqual([]);
		expect(r.unknown).toBe(2);
	});

	it("digest banners dismiss ONLY on authoritative unread count===0 with no degraded, never otherwise", async () => {
		const cases: Array<{
			name: string;
			unreadBlock?: { count?: number; degraded?: string[] } | null;
			dismiss: boolean;
		}> = [
			{
				name: "count 0 healthy",
				unreadBlock: { count: 0, degraded: [] },
				dismiss: true,
			},
			{
				name: "count 14 non-zero",
				unreadBlock: { count: 14, degraded: [] },
				dismiss: false,
			},
			{
				name: "count 0 but degraded",
				unreadBlock: { count: 0, degraded: ["attention"] },
				dismiss: false,
			},
			{
				name: "unread block absent (unknown, never 0)",
				unreadBlock: undefined,
				dismiss: false,
			},
			{
				name: "empty unread block (degraded relay shape without count)",
				unreadBlock: { degraded: [] },
				dismiss: false,
			},
		];
		for (const c of cases) {
			const h = harness({
				presented: [
					{ identifier: "dig", data: { v: 1, type: "digest", computer: CMP } },
				],
				...(c.unreadBlock !== undefined ? { unreadBlock: c.unreadBlock } : {}),
			});
			await reconcileSessionBanners(h.deps);
			expect(h.dismissed, c.name).toEqual(c.dismiss ? ["dig"] : []);
		}
	});

	it("resolves each distinct handle once and bounds concurrency to the configured limit (6)", async () => {
		const handles: Record<string, string> = {};
		const banners: Array<{ identifier: string; data: unknown }> = [];
		for (let i = 0; i < 20; i += 1) {
			handles[`cv${i}`] = `session-${i}`;
			banners.push(completion(`b${i}a`, `cv${i}`));
			banners.push(completion(`b${i}b`, `cv${i}`)); // duplicate handle
		}
		let inFlight = 0;
		let maxInFlight = 0;
		const dismissed: string[] = [];
		const deps: SessionBannerReconcileDeps = {
			presented: async () => banners,
			dismiss: async (id) => {
				dismissed.push(id);
			},
			resolve: async (handle) => {
				inFlight += 1;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await new Promise((r) => setTimeout(r, 5));
				inFlight -= 1;
				return handles[handle] ?? null;
			},
			sessions: async () => ({
				sessions: Object.values(handles).map((session_id) => ({
					session_id,
					unseen: false,
				})),
			}),
			listUnreadItems: async () => [],
			openAskIds: async () => [],
		};
		await reconcileSessionBanners(deps, { concurrency: 6 });
		expect(dismissed).toHaveLength(40);
		expect(maxInFlight).toBeLessThanOrEqual(6);
		expect(maxInFlight).toBeGreaterThan(1);
	});

	it("a dismiss() throw (already swiped / refused) does not stop other dismissals and is not counted as dismissed", async () => {
		const h = harness({
			presented: [completion("bad", "cv1"), completion("good", "cv2")],
			handles: { cv1: "aaaaaaaaaaa1", cv2: "aaaaaaaaaaa2" },
			sessions: [
				{ session_id: "aaaaaaaaaaa1", unseen: false },
				{ session_id: "aaaaaaaaaaa2", unseen: false },
			],
			onDismiss: (id) => {
				if (id === "bad") throw new Error("already gone");
			},
		});
		// Override harness's push-on-success by making dismiss throw before push:
		h.deps.dismiss = async (id) => {
			h.dismissAttempts.push(id);
			if (id === "bad") throw new Error("already gone");
			h.dismissed.push(id);
		};
		const result = await reconcileSessionBanners(h.deps);
		expect(result).toEqual({
			dismissed: ["good"],
			kept: 1,
			unknown: 0,
		});
	});

	it("an already-aborted signal dismisses nothing", async () => {
		const h = harness({
			presented: [completion("c1", "cv1")],
			handles: { cv1: "aaaaaaaaaaa1" },
			sessions: [{ session_id: "aaaaaaaaaaa1", unseen: false }],
		});
		const controller = new AbortController();
		controller.abort();
		const result = await reconcileSessionBanners(h.deps, {
			signal: controller.signal,
		});
		expect(result.dismissed).toEqual([]);
		expect(h.dismissed).toEqual([]);
	});

	it("reconciles presented items whose data is a raw iOS `{body}` envelope (f end-to-end)", async () => {
		const h = harness({
			presented: [
				{
					identifier: "ios-1",
					data: {
						body: {
							v: 1,
							type: "completion",
							computer: CMP,
							conversation: "cv1",
							completion_token: "notif:item-9:r2",
						},
					},
				},
			],
			handles: { cv1: "aaaaaaaaaaa1" },
			unreadItems: { aaaaaaaaaaa1: [] },
		});
		await reconcileSessionBanners(h.deps, { expectedComputer: CMP });
		expect(h.dismissed).toEqual(["ios-1"]);
	});
});

describe("background session reconcile registry", () => {
	it("clears on unregister ONLY when the slot still holds that entry", () => {
		const fnA = vi.fn(async () => true);
		const fnB = vi.fn(async () => true);
		const stopA = registerBackgroundSessionReconcile(fnA);
		const stopB = registerBackgroundSessionReconcile(fnB);
		expect(getBackgroundSessionReconcile()).toBe(fnB);
		// Stale route A's cleanup runs after route B registered: must not clear B.
		stopA();
		expect(getBackgroundSessionReconcile()).toBe(fnB);
		stopB();
		expect(getBackgroundSessionReconcile()).toBeNull();
	});

	it("runRegisteredBackgroundSessionReconcile aborts a hung reconciler at budget and resolves false, never throws", async () => {
		vi.useFakeTimers();
		const holder: { signal?: AbortSignal } = {};
		registerBackgroundSessionReconcile(
			(_push, signal) =>
				new Promise<boolean>(() => {
					holder.signal = signal;
				}),
		);
		const pending = runRegisteredBackgroundSessionReconcile(
			{ computer: CMP, count: 0 },
			5_000,
		);
		await vi.advanceTimersByTimeAsync(4_999);
		expect(holder.signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(await pending).toBe(false);
		expect(holder.signal?.aborted).toBe(true);
	});

	it("runRegisteredBackgroundSessionReconcile is a fast false when none registered, budget <=0, or fn throws", async () => {
		expect(
			await runRegisteredBackgroundSessionReconcile(
				{ computer: CMP, count: 0 },
				5_000,
			),
		).toBe(false);
		registerBackgroundSessionReconcile(async () => true);
		expect(
			await runRegisteredBackgroundSessionReconcile(
				{ computer: CMP, count: 0 },
				0,
			),
		).toBe(false);
		registerBackgroundSessionReconcile(async () => {
			throw new Error("boom");
		});
		expect(
			await runRegisteredBackgroundSessionReconcile(
				{ computer: CMP, count: 0 },
				5_000,
			),
		).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Production relay adapters (`relay-session-reconcile.ts`)
// ---------------------------------------------------------------------------

describe("relay-session-reconcile adapters", () => {
	const notifItem = (id: string, sessionId: string, source = "notify") => ({
		id,
		revision: 1,
		source,
		priority: "normal",
		title: "t",
		excerpt: "e",
		created_at: 1,
		updated_at: 1,
		seq: 1,
		read: false,
		read_via: null,
		dismissed: false,
		repeat_count: 1,
		session: { id: sessionId, title: "s", agent_id: "a", live: true },
		projects: [],
		ask: null,
		actions: { dismiss: true, answer: false, read: true },
	});

	it("readAllSessionUnreadItems paginates with frozen through_seq and throws on incomplete/error/cursor-repeat reads", async () => {
		const client = {
			notifications: vi.fn(
				async (q?: { cursor?: string; through_seq?: number }) => {
					if (!q?.cursor)
						return {
							items: [notifItem("a", "s1"), notifItem("ask:s1:q", "s1", "ask")],
							next_cursor: "page2",
							high_water: 99,
							unread_count: 3,
							waiting_count: 1,
						};
					expect(q.through_seq).toBe(99);
					return {
						items: [notifItem("b", "s1")],
						next_cursor: null,
						high_water: 99,
						unread_count: 3,
						waiting_count: 1,
					};
				},
			),
		};
		const items = await readAllSessionUnreadItems(
			client as unknown as Pick<RelayEndpoints, "notifications">,
			"s1",
		);
		expect(items).toEqual([
			{ id: "a", source: "notify" },
			{ id: "b", source: "notify" },
		]);

		// Cursor repeat -> throw (never partial set)
		const stuckClient = {
			notifications: async () => ({
				items: [notifItem("a", "s1")],
				next_cursor: "same",
				high_water: 1,
				unread_count: 1,
				waiting_count: 0,
			}),
		};
		await expect(
			readAllSessionUnreadItems(
				stuckClient as unknown as Pick<RelayEndpoints, "notifications">,
				"s1",
			),
		).rejects.toThrow();

		// Page cap hit with more pages left -> throw (truncation is NOT proof of read)
		const endlessClient = {
			notifications: async (q?: { cursor?: string }) => ({
				items: [notifItem(`i-${q?.cursor ?? "0"}`, "s1")],
				next_cursor: `c-${Number(q?.cursor?.slice(2) ?? 0) + 1}`,
				high_water: 100_000,
				unread_count: 100_000,
				waiting_count: 0,
			}),
		};
		await expect(
			readAllSessionUnreadItems(
				endlessClient as unknown as Pick<RelayEndpoints, "notifications">,
				"s1",
			),
		).rejects.toThrow(PAGE_BOUND_RE);
	});

	it("readOpenRelayAskIds filters status==='open' and refuses truncated answers", async () => {
		const okClient = {
			asks: async () => ({
				asks: [
					{ ask_id: "a1", status: "open" },
					{ ask_id: "a2", status: "answered" },
					{ ask_id: "a3", status: "timed_out" },
				],
			}),
		};
		expect(
			await readOpenRelayAskIds(
				okClient as unknown as Pick<RelayEndpoints, "asks">,
			),
		).toEqual(["a1"]);
		const truncatedClient = {
			asks: async () => ({
				asks: [{ ask_id: "a1", status: "open" }],
				asks_truncated: true,
			}),
		};
		await expect(
			readOpenRelayAskIds(
				truncatedClient as unknown as Pick<RelayEndpoints, "asks">,
			),
		).rejects.toThrow(TRUNCATED_RE);
	});

	it("reconcileRelaySessionBanners: truncation on unread items keeps notif: banners (fail closed end-to-end)", async () => {
		const client = {
			sessions: async () => ({ sessions: [], degraded: [] }),
			resolveConversation: async () => ({ session_id: "aaaaaaaaaaa1" }),
			notifications: async (q?: { cursor?: string }) => ({
				items: [notifItem(`other-${q?.cursor ?? "0"}`, "aaaaaaaaaaa1")],
				next_cursor: `c-${Number(q?.cursor?.slice(2) ?? 0) + 1}`,
				high_water: 999_999,
				unread_count: 999_999,
				waiting_count: 0,
			}),
			asks: async () => ({ asks: [] }),
		} as unknown as RelayEndpoints;
		const trayItems = [
			{
				identifier: "notif-b",
				data: {
					v: 1,
					type: "completion",
					computer: CMP,
					conversation: "cv1",
					completion_token: "notif:item-z:r1",
				},
			},
		];
		const dismissed: string[] = [];
		const result = await reconcileRelaySessionBanners(
			client,
			{
				tray: {
					presented: async () => trayItems,
					dismiss: async (id) => {
						dismissed.push(id);
					},
				},
			},
			{ expectedComputer: CMP },
		);
		expect(dismissed).toEqual([]);
		expect(result.dismissed).toEqual([]);
		expect(result.unknown).toBe(1);
	});

	it("applyRelaySessionsFrame respects generation and drops stale lastDigest rather than keeping it over HTTP rows", () => {
		const list = createListStore();
		const row = {
			session_id: "aaaaaaaaaaa1",
			conversation_name: "S",
			cwd: "/tmp",
			unseen: false,
		} as unknown as SessionSummary;
		const gen = list.getState().connectionGeneration;
		list.getState().applyFrame(
			{
				sessions: [row],
				degraded: [],
				digest: "sse-digest-1",
			},
			100,
			gen,
		);
		expect(list.getState().lastDigest).toBe("sse-digest-1");

		// Wrong generation: ignored completely.
		expect(
			applyRelaySessionsFrame(
				list,
				{
					sessions: [],
					degraded: [],
				} as unknown as Parameters<typeof applyRelaySessionsFrame>[1],
				gen + 1,
			),
		).toBe(false);
		expect(list.getState().sessions).toHaveLength(1);

		// Current generation: applied; lastDigest cleared (never held stale over
		// an HTTP snapshot), so a later `sessions_delta` cannot apply on wrong base.
		const frame = {
			sessions: [{ ...row, agent_unread_at_ms: undefined }],
			degraded: [],
			capabilities: {},
			notifications: { unread_count: 0, waiting_count: 0, high_water: 5 },
			unread: { count: 0, degraded: [] },
		} as unknown as Parameters<typeof applyRelaySessionsFrame>[1];
		expect(applyRelaySessionsFrame(list, frame, gen)).toBe(true);
		expect(list.getState().lastDigest).toBeNull();
		expect(list.getState().notifications?.unread_count).toBe(0);
		expect(
			list.getState().applyDelta(
				{
					base_digest: "sse-digest-1",
					digest: "next",
					upsert: [row],
				},
				Date.now(),
				gen,
			),
		).toBe(false);
	});
});
