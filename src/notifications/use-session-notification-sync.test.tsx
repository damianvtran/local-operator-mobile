/** Hook trigger/guard tests running the REAL `useSessionNotificationSync` and
 * REAL `reconcileRelaySessionBanners` / `reconcileSessionBanners` against a
 * stub `RelayEndpoints` client and a fake native notification tray. */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionSummarySchema } from "@/contracts";
import { useSessionNotificationsRead } from "@/features/session/use-session-notifications-read";
import { sidebarAttention } from "@/features/sessions/session-projection";
import type { RelayEndpoints } from "@/relay/endpoints";
import { drawerRows } from "@/state/drawer-reads";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	noteAutomaticTrayReconcileStarted,
	resetTrayReconcileThrottleForTests,
	TRAY_RECONCILE_MIN_INTERVAL_MS,
} from "./relay-session-reconcile";
import {
	FOREGROUND_RECONCILE_DEBOUNCE_MS,
	useSessionNotificationSync,
} from "./use-session-notification-sync";

const CMP = "cmp-push-handle-01";

const seam = vi.hoisted(() => ({
	appState: "active",
	computerHandle: "cmp-push-handle-01" as string | null,
	appListeners: new Set<(state: string) => void>(),
	received: null as null | ((notification: unknown) => void),
	tray: [] as Array<{ identifier: string; data: unknown }>,
	dismissed: [] as string[],
}));

vi.mock("expo-router", () => ({ useIsFocused: () => true }));

vi.mock("react-native", () => ({
	Platform: { OS: "ios" },
	AppState: {
		get currentState() {
			return seam.appState;
		},
		addEventListener: (_name: string, cb: (state: string) => void) => {
			seam.appListeners.add(cb);
			return { remove: () => seam.appListeners.delete(cb) };
		},
	},
}));

vi.mock("@/features/session/warm-store", () => ({
	pushComputerHandles: { lookup: async () => seam.computerHandle },
}));

vi.mock("@/notifications/native", () => ({
	loadNotifications: async () => ({
		getPresentedNotificationsAsync: async () =>
			seam.tray.map((t) => ({
				request: { identifier: t.identifier, content: { data: t.data } },
			})),
		dismissNotificationAsync: async (id: string) => {
			seam.dismissed.push(id);
			seam.tray = seam.tray.filter((t) => t.identifier !== id);
		},
		addNotificationReceivedListener: (cb: (n: unknown) => void) => {
			seam.received = cb;
			return {
				remove: () => {
					if (seam.received === cb) seam.received = null;
				},
			};
		},
	}),
}));

vi.mock("@/features/auth/connection-provider", async () => {
	const { createListStore } = await import("@/state/list-store");
	const listStore = createListStore();
	const holder = {
		client: null as RelayEndpoints | null,
		route: { mode: "radient", tunnelId: "0123456789abcdef" } as {
			mode: "radient";
			tunnelId: string;
		} | null,
		phase: "live",
		revision: 1,
	};
	return {
		__holder: holder,
		__listStore: listStore,
		listStore,
		connectionStore: {
			getState: () => ({
				revision: holder.revision,
				phase: holder.phase,
				route: holder.route,
			}),
		},
		currentWarmScope: () => ({
			accountId: "synthetic-account",
			routeKey: "radient:0123456789abcdef",
		}),
		useConnection: () => ({ relay: () => holder.client }),
		useConnectionState: (select: (s: object) => unknown) => select(holder),
		useListState: (select: (s: object) => unknown) =>
			select(listStore.getState()),
	};
});

import * as providerMock from "@/features/auth/connection-provider";

const holder = () =>
	(
		providerMock as unknown as {
			__holder: {
				client: RelayEndpoints | null;
				route: { mode: "radient"; tunnelId: string } | null;
				phase: string;
				revision: number;
			};
		}
	).__holder;
const store = () =>
	(
		providerMock as unknown as {
			__listStore: import("@/state/list-store").ListStoreApi;
		}
	).__listStore;

const banner = (id: string, conversation: string, computer = CMP) => ({
	identifier: id,
	data: {
		v: 1,
		type: "completion",
		computer,
		conversation,
		completion_token: `tok-${id}`,
	},
});

interface FakeRelayState {
	unseen: Record<string, boolean>;
	handleToSession: Record<string, string>;
	sessionsReads: number;
	notifReads: number;
	resolves: number;
	degraded?: string[];
	onSessions?: () => void;
}

const makeClient = (s: FakeRelayState): RelayEndpoints =>
	({
		sessions: async () => {
			s.sessionsReads += 1;
			s.onSessions?.();
			return {
				sessions: Object.entries(s.unseen).map(([session_id, unseen]) => ({
					session_id,
					unseen,
				})),
				degraded: s.degraded ?? [],
				unread: { count: 14, degraded: [] },
				notifications: { unread_count: 5, waiting_count: 1, high_water: 50 },
			};
		},
		resolveConversation: async (handle: string) => {
			s.resolves += 1;
			const id = s.handleToSession[handle];
			if (!id) throw new Error("404 unknown handle");
			return { session_id: id };
		},
		notifications: async () => {
			s.notifReads += 1;
			return {
				items: [],
				next_cursor: null,
				high_water: 50,
				unread_count: 5,
				waiting_count: 1,
			};
		},
		asks: async () => ({ asks: [], asks_truncated: false }),
	}) as unknown as RelayEndpoints;

function Probe() {
	useSessionNotificationSync();
	return null;
}

describe("useSessionNotificationSync", () => {
	let dom: DomShim;
	let root: ReturnType<typeof createRoot>;
	let relayState: FakeRelayState;

	const draw = async () => {
		await act(async () => {
			root.render(createElement(Probe));
		});
	};
	const advance = async (ms: number) => {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(ms);
		});
	};
	const emitAppState = async (next: string) => {
		await act(async () => {
			seam.appState = next;
			for (const cb of [...seam.appListeners]) cb(next);
		});
	};
	const emitPush = async (data: Record<string, unknown>) => {
		await act(async () => {
			seam.received?.({ request: { content: { data } } });
		});
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);
		resetTrayReconcileThrottleForTests();
		seam.appState = "active";
		seam.computerHandle = CMP;
		seam.appListeners.clear();
		seam.received = null;
		seam.tray = [];
		seam.dismissed = [];
		const h = holder();
		store().getState().reset(); // bumps generation, clears liveFrameAt -> null
		h.phase = "live";
		h.revision += 1;
		h.route = { mode: "radient", tunnelId: "0123456789abcdef" };
		relayState = {
			unseen: { aaaaaaaaaaa1: false, bbbbbbbbbbb2: true },
			handleToSession: { cv1: "aaaaaaaaaaa1", cv2: "bbbbbbbbbbb2" },
			sessionsReads: 0,
			notifReads: 0,
			resolves: 0,
		};
		h.client = makeClient(relayState);
		dom = installDomShim();
		root = createRoot(dom.container as Element);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		dom.dispose();
		vi.useRealTimers();
	});

	it("waits for first live frame, then cleans banners read elsewhere WITHOUT mutating listStore", async () => {
		seam.tray = [
			banner("b-read", "cv1"),
			banner("b-unread", "cv2"),
			{
				identifier: "bridge",
				data: { v: 1, type: "team_bridge_message", conversation: "cv1" },
			},
		];
		await draw();
		await advance(5_000);
		expect(relayState.sessionsReads).toBe(0); // liveFrameAt still null

		// First live SSE frame arrives with its own digest, unread block and row.
		const seedRow = {
			session_id: "bbbbbbbbbbb2",
			unseen: true,
			agent_unread_at_ms: 2_000,
		};
		await act(async () => {
			store()
				.getState()
				.applyFrame(
					{
						sessions: [
							seedRow as unknown as import("@/contracts").SessionSummary,
						],
						degraded: [],
						digest: "SSE-D1",
						unread: { count: 7, degraded: [] },
						notifications: { unread_count: 5, high_water: 40 },
					},
					Date.now(),
				);
		});
		const frameCountBefore = store().getState().frameCount;
		await draw();
		await advance(5);
		// Ran without needing any push to arrive and dismissed ONLY the proven-read
		// banner — while leaving listStore's digest, rows, unread, and frameCount alone.
		expect(relayState.sessionsReads).toBe(1);
		expect(seam.dismissed).toEqual(["b-read"]);
		expect(store().getState().lastDigest).toBe("SSE-D1");
		expect(store().getState().unread?.count).toBe(7);
		expect(
			store().getState().sessionsById.get("bbbbbbbbbbb2")?.agent_unread_at_ms,
		).toBe(2_000);
		expect(store().getState().notifications?.unread_count).toBe(5);
		expect(store().getState().frameCount).toBe(frameCountBefore);
		expect(seam.received).not.toBeNull();
	});

	it("reconciles on foreground `attention` push with non-zero count (14), coalescing a burst into one read past the min-interval window", async () => {
		store().getState().applyFrame({ sessions: [], degraded: [] });
		seam.tray = [banner("b-read", "cv1"), banner("b-unread", "cv2")];
		await draw();
		await advance(5);
		expect(relayState.sessionsReads).toBe(1); // initial pass

		for (let i = 0; i < 3; i += 1) {
			await emitPush({
				v: 1,
				type: "attention",
				computer: CMP,
				count: 14,
			});
			await advance(200);
		}
		expect(relayState.sessionsReads).toBe(1); // still inside push min-interval
		await advance(FOREGROUND_RECONCILE_DEBOUNCE_MS);
		expect(relayState.sessionsReads).toBe(1); // NOT an immediate second storm
		await advance(TRAY_RECONCILE_MIN_INTERVAL_MS);
		expect(relayState.sessionsReads).toBe(2); // ONE coalesced pass for 3 pushes
		expect(seam.dismissed).toEqual(["b-read"]);
	});

	it("ignores non-attention foreground pushes (completion/Bridge) for this sync", async () => {
		store().getState().applyFrame({ sessions: [], degraded: [] });
		seam.tray = [banner("b-read", "cv1")];
		await draw();
		await advance(5);
		expect(relayState.sessionsReads).toBe(1);
		await emitPush({
			v: 1,
			type: "completion",
			computer: CMP,
			conversation: "cv1",
		});
		await advance(10_000);
		expect(relayState.sessionsReads).toBe(1);
	});

	it("skips while backgrounded and reconciles on return to AppState 'active'", async () => {
		store().getState().applyFrame({ sessions: [], degraded: [] });
		// `b-unread` stays unread and keeps the tray non-empty on later passes.
		seam.tray = [banner("b-read", "cv1"), banner("b-unread", "cv2")];
		await draw();
		await advance(5);
		expect(relayState.sessionsReads).toBe(1);

		await emitAppState("background");
		await emitPush({ v: 1, type: "attention", computer: CMP, count: 0 });
		await advance(10_000);
		expect(relayState.sessionsReads).toBe(1); // no foreground reconcile while backgrounded

		await emitAppState("active");
		await advance(5);
		expect(relayState.sessionsReads).toBe(2); // caught up on foreground
		expect(seam.dismissed).toEqual(["b-read"]);
	});

	it("serializes overlapping runs: pushes during an in-flight read queue at most ONE rerun", async () => {
		store().getState().applyFrame({ sessions: [], degraded: [] });
		seam.tray = [banner("b-unread", "cv2")]; // keep -> nothing dismissed so no dedupe noise
		let inFlight = 0;
		let maxInFlight = 0;
		let release: (() => void) | null = null;
		let blockNext = false;
		let sessionsEntered = 0;
		const base = makeClient(relayState);
		const client = {
			...base,
			sessions: async (...args: Parameters<RelayEndpoints["sessions"]>) => {
				sessionsEntered += 1;
				inFlight += 1;
				maxInFlight = Math.max(maxInFlight, inFlight);
				if (blockNext) {
					await new Promise<void>((r) => {
						release = r;
					});
				}
				try {
					return await base.sessions(...args);
				} finally {
					inFlight -= 1;
				}
			},
		} as RelayEndpoints;
		holder().client = client;

		await draw();
		await advance(5); // initial pass completes
		expect(sessionsEntered).toBe(1);

		blockNext = true;
		await emitPush({ v: 1, type: "attention", computer: CMP, count: 14 });
		// Push-triggered runs observe the minimum-interval cooldown first.
		await advance(TRAY_RECONCILE_MIN_INTERVAL_MS + 5);
		expect(sessionsEntered).toBe(2); // run 2 started and is hanging on gate

		// Three more pushes land mid-flight; run() is still pending -> coalesced
		// into a single `queued` rerun (never overlapping reads).
		for (let i = 0; i < 3; i += 1) {
			await emitPush({ v: 1, type: "attention", computer: CMP, count: 14 });
			await advance(800);
		}
		expect(maxInFlight).toBe(1); // never overlapping
		expect(sessionsEntered).toBe(2); // still one in-flight read
		blockNext = false;
		await act(async () => {
			release?.();
			await vi.advanceTimersByTimeAsync(TRAY_RECONCILE_MIN_INTERVAL_MS);
		});
		// Exactly ONE queued rerun ran after run 2 finished (total 3 entries).
		expect(sessionsEntered).toBe(3);
		expect(maxInFlight).toBe(1);
	});

	it("aborts/discards in-flight results when the route changes mid-read", async () => {
		store().getState().applyFrame({ sessions: [], degraded: [] });
		seam.tray = [banner("b-read", "cv1")];
		let release: (() => void) | null = null;
		// Old route's read (when it eventually lands) claims session cv1 is READ
		// (`unseen: false`) — which would dismiss `b-read` if applied after route
		// switch. New route's own read says cv1 is STILL UNSEEN (`unseen: true`).
		let oldReads = 0;
		const slowClient = {
			...makeClient(relayState),
			sessions: async () => {
				oldReads += 1;
				await new Promise<void>((r) => {
					release = r;
				});
				return {
					sessions: [{ session_id: "aaaaaaaaaaa1", unseen: false }],
					degraded: [],
				};
			},
		} as unknown as RelayEndpoints;
		holder().client = slowClient;
		await draw();
		await advance(5);
		expect(oldReads).toBe(1);

		// Route switches to another computer while GET /api/sessions is in flight.
		const newClient = {
			...makeClient(relayState),
			sessions: async () => ({
				sessions: [{ session_id: "aaaaaaaaaaa1", unseen: true }],
				degraded: [],
			}),
		} as unknown as RelayEndpoints;
		holder().client = newClient;
		holder().revision += 1;
		store().getState().reset();
		store().getState().applyFrame({ sessions: [], degraded: [] });
		await draw();
		await act(async () => {
			release?.();
			await vi.advanceTimersByTimeAsync(20);
		});
		// Old route's late result dismissed nothing of the tray; new route runs.
		expect(seam.dismissed).toEqual([]);
		expect(seam.tray).toHaveLength(1);
	});

	it("unmount tears down listeners and timers cleanly", async () => {
		store().getState().applyFrame({ sessions: [], degraded: [] });
		seam.tray = [banner("b-read", "cv1")];
		await draw();
		await advance(5);
		expect(seam.received).not.toBeNull();
		expect(seam.appListeners.size).toBeGreaterThan(0);
		await act(async () => root.unmount());
		expect(seam.received).toBeNull();
		expect(seam.appListeners.size).toBe(0);
		await advance(10_000);
		expect(relayState.sessionsReads).toBe(1);
	});

	it("R1-3: ignores cross-computer `attention` pushes (zero extra sessions/notification reads) while same-computer pushes still reconcile", async () => {
		store().getState().applyFrame({ sessions: [], degraded: [] });
		seam.tray = [banner("b-read", "cv1"), banner("b-unread", "cv2")];
		await draw();
		await advance(5);
		expect(relayState.sessionsReads).toBe(1);

		const resolvesAfterInitial = relayState.resolves;
		expect(resolvesAfterInitial).toBe(2); // cv1 + cv2 resolved once each
		await emitPush({
			v: 1,
			type: "attention",
			computer: "other-computer-handle",
			count: 0,
		});
		await advance(60_000);
		expect(relayState.sessionsReads).toBe(1);
		expect(relayState.notifReads).toBe(0);
		expect(relayState.resolves).toBe(resolvesAfterInitial); // zero new resolves
		expect(seam.dismissed).toEqual(["b-read"]); // only initial pass dismissed

		// Same-computer wake after cooldown still reconciles.
		await emitPush({ v: 1, type: "attention", computer: CMP, count: 2 });
		await advance(TRAY_RECONCILE_MIN_INTERVAL_MS);
		expect(relayState.sessionsReads).toBe(2);
	});

	it("R1-4: skips foreground reconcile entirely when route computer handle is unresolvable (null)", async () => {
		seam.computerHandle = null;
		store().getState().applyFrame({ sessions: [], degraded: [] });
		seam.tray = [
			banner("b-read", "cv1"),
			{ identifier: "dig", data: { v: 1, type: "digest", computer: CMP } },
		];
		await draw();
		await advance(30_000);
		expect(relayState.sessionsReads).toBe(0);
		expect(seam.dismissed).toEqual([]);
	});

	it("R1-2: foreground reconcile keeps completion banners on degraded attention frames", async () => {
		store().getState().applyFrame({ sessions: [], degraded: [] });
		relayState.degraded = ["attention"];
		relayState.unseen.aaaaaaaaaaa1 = false; // stale mark served by degraded frame
		seam.tray = [banner("b-read", "cv1")];
		await draw();
		await advance(5);
		expect(relayState.sessionsReads).toBe(1);
		expect(seam.dismissed).toEqual([]);
		expect(seam.tray).toHaveLength(1);
	});

	it("R1-3 ordered state machine on real createListStore: view-read runOnce + foreground useSessionNotificationSync never wipe D1, regress rows/unread, or fail next delta fence", async () => {
		const SID = "aaaaaaaaaaa1";
		const rowWithNotice = (ms?: number) =>
			sessionSummarySchema.parse({
				session_id: SID,
				conversation_name: "Synthetic",
				section: "active",
				mtime: 1,
				owner_device: "synthetic-owner",
				locality: "local",
				unseen: false,
				...(ms !== undefined ? { agent_unread_at_ms: ms } : {}),
			});

		const seedToD1 = (): number => {
			const gen = store().getState().connectionGeneration;
			store()
				.getState()
				.applyFrame(
					{
						sessions: [rowWithNotice(1_500)],
						degraded: [],
						digest: "D0",
						unread: { count: 3, degraded: [] },
						notifications: {
							unread_count: 3,
							waiting_count: 1,
							high_water: 100,
						},
					},
					100,
					gen,
					"live",
				);
			expect(
				store()
					.getState()
					.applyDelta(
						{
							base_digest: "D0",
							digest: "D1",
							upsert: [rowWithNotice(2_000)],
							fields: {
								unread: { count: 5, degraded: [] },
								notifications: {
									unread_count: 5,
									waiting_count: 1,
									high_water: 110,
								},
							},
						},
						200,
						gen,
					),
			).toBe(true);
			expect(store().getState().lastDigest).toBe("D1");
			return gen;
		};

		let serverItems: Array<{ id: string; revision: number }> = [];
		let sessionsReads = 0;
		let notifReads = 0;
		let patchCalls = 0;
		let asksReads = 0;
		const notifQueries: Array<Record<string, unknown>> = [];
		const resetCounts = () => {
			sessionsReads = 0;
			notifReads = 0;
			patchCalls = 0;
			asksReads = 0;
			notifQueries.length = 0;
		};

		const client = {
			sessions: async () => {
				sessionsReads += 1;
				// Older REST frame: row notice 1000 (regressed from 2000), unread.count 4.
				return {
					sessions: [{ ...rowWithNotice(1_000), unseen: false }],
					degraded: [],
					unread: { count: 4, degraded: [] },
					notifications: {
						unread_count: 4,
						waiting_count: 1,
						high_water: 100,
					},
				};
			},
			resolveConversation: async (handle: string) => {
				if (handle !== "cv1") throw new Error("404 unknown handle");
				return { session_id: SID };
			},
			notifications: async (q?: { cursor?: string }) => {
				notifReads += 1;
				notifQueries.push((q ?? {}) as Record<string, unknown>);
				const offset = q?.cursor ? Number(q.cursor) : 0;
				const page = serverItems.slice(offset, offset + 100);
				const nextOffset = offset + 100;
				return {
					items: page.map((it) => ({
						id: it.id,
						revision: it.revision,
						source: "notify",
						read: false,
						session: { id: SID },
					})),
					next_cursor:
						nextOffset < serverItems.length ? String(nextOffset) : null,
					high_water: 120,
					unread_count: serverItems.length,
					waiting_count: 1,
				};
			},
			patchNotifications: async (body: {
				ids?: Array<{ id: string; revision: number }>;
			}) => {
				patchCalls += 1;
				const ids = body.ids ?? [];
				const present = new Set(serverItems.map((i) => i.id));
				const changedIds = ids
					.filter((i) => present.has(i.id))
					.map((i) => i.id);
				const changedSet = new Set(changedIds);
				serverItems = serverItems.filter((i) => !changedSet.has(i.id));
				return {
					changed: changedIds,
					skipped: [],
					unread_count: serverItems.length,
					waiting_count: 1,
					high_water: 120,
				};
			},
			// `asks_truncated` omitted: `ask:` banners must NEVER be dismissed.
			asks: async () => {
				asksReads += 1;
				return { asks: [] };
			},
		} as unknown as RelayEndpoints;
		holder().client = client;

		const CombinedProbe = (props: {
			generation: number;
			unreadAtMs: number;
		}) => {
			useSessionNotificationsRead({
				sessionId: SID,
				endpoints: client,
				generation: props.generation,
				routeKey: "route-state-machine",
				agentUnreadAtMs: props.unreadAtMs,
				blocked: false,
				list: store(),
				// reconcileTray omitted -> REAL defaultReconcileTray runs once on write.
			});
			useSessionNotificationSync();
			return null;
		};

		const askOnlyTray = [
			{
				identifier: "b-ask-open",
				data: {
					v: 1,
					type: "completion",
					computer: CMP,
					conversation: "cv1",
					completion_token: "ask:ask-still-open",
				},
			},
		];

		const renderCombined = async (key: string, gen: number) => {
			await act(async () => {
				root.render(
					createElement(CombinedProbe, {
						key,
						generation: gen,
						unreadAtMs: 2_000,
					}),
				);
			});
		};

		// ---- Scenario A: observed === 0 && changed === 0 ----
		store().getState().reset();
		resetTrayReconcileThrottleForTests();
		const genA = seedToD1();
		serverItems = [];
		resetCounts();
		seam.tray = [...askOnlyTray];
		await renderCombined("scenario-zero", genA);
		await advance(50);
		expect(patchCalls).toBe(0);
		expect(notifReads).toBe(1); // view walk only
		expect(sessionsReads).toBe(1); // foreground initial reconcile only, ZERO from view-read
		expect(asksReads).toBe(1);
		expect(store().getState().lastDigest).toBe("D1");
		expect(store().getState().sessionsById.get(SID)?.agent_unread_at_ms).toBe(
			2_000,
		);
		expect(store().getState().unread?.count).toBe(5);
		expect(store().getState().notifications?.high_water).toBe(110);
		expect(seam.dismissed).toEqual([]); // unflagged asks keeps ask banner
		expect(
			store()
				.getState()
				.applyDelta(
					{
						base_digest: "D1",
						digest: "D-after-A",
						upsert: [rowWithNotice(2_000)],
					},
					300,
					genA,
				),
		).toBe(true);

		// ---- Scenario B: small changed (1) + cross-computer push + self-echo push ----
		store().getState().reset();
		resetTrayReconcileThrottleForTests();
		const genB = seedToD1();
		serverItems = [{ id: "n-small", revision: 3 }];
		resetCounts();
		seam.tray = [...askOnlyTray];
		await renderCombined("scenario-small", genB);
		await advance(50);
		expect(patchCalls).toBe(1);
		expect(serverItems).toHaveLength(0); // n-small marked read
		expect(notifReads).toBe(1); // ONE view walk (no banner notif: walk for ask banner)
		expect(sessionsReads).toBe(2); // exactly 1 in view's reconcileTray + 1 foreground initial
		expect(store().getState().lastDigest).toBe("D1");
		expect(store().getState().sessionsById.get(SID)?.agent_unread_at_ms).toBe(
			2_000,
		);
		expect(store().getState().unread?.count).toBe(5);
		// Local blue dot cleared immediately on Home/Drawer overlay.
		const overlaidB = drawerRows(
			store().getState().sessions,
			store().getState().drawerReads,
		)[0];
		expect(overlaidB ? sidebarAttention(overlaidB).unread : null).toBe(false);
		expect(
			store()
				.getState()
				.applyDelta(
					{
						base_digest: "D1",
						digest: "D2",
						upsert: [rowWithNotice(2_000)],
					},
					300,
					genB,
				),
		).toBe(true);
		expect(store().getState().lastDigest).toBe("D2");

		// Self-echo attention push (same computer) arriving right after our PATCH:
		// throttled past 750 ms debounce, coalesces into at most ONE pass after the
		// min-interval window (checked while the cooldown is still fresh).
		await emitPush({ v: 1, type: "attention", computer: CMP, count: 1 });
		await advance(FOREGROUND_RECONCILE_DEBOUNCE_MS);
		expect(sessionsReads).toBe(2); // NO immediate post-PATCH storm
		await advance(TRAY_RECONCILE_MIN_INTERVAL_MS);
		expect(sessionsReads).toBe(3); // ONE coalesced pass
		expect(store().getState().lastDigest).toBe("D2");
		expect(store().getState().sessionsById.get(SID)?.agent_unread_at_ms).toBe(
			2_000,
		);
		expect(store().getState().unread?.count).toBe(5);

		// Cross-computer attention wake: ZERO extra sessions/notification/ask reads.
		await emitPush({
			v: 1,
			type: "attention",
			computer: "other-computer-handle",
			count: 0,
		});
		await advance(60_000);
		expect(sessionsReads).toBe(3);
		expect(notifReads).toBe(1);
		expect(asksReads).toBe(3);
		expect(patchCalls).toBe(1);
		expect(store().getState().lastDigest).toBe("D2");
		expect(store().getState().unread?.count).toBe(5);

		// ---- Scenario C: large changed (250 items across 3 pages) ----
		store().getState().reset();
		resetTrayReconcileThrottleForTests();
		const genC = seedToD1();
		serverItems = Array.from({ length: 250 }, (_, i) => ({
			id: `n-bulk-${i}`,
			revision: 2,
		}));
		resetCounts();
		seam.tray = [...askOnlyTray];
		await renderCombined("scenario-large", genC);
		await advance(100);
		expect(patchCalls).toBe(1);
		expect(serverItems).toHaveLength(0); // all 250 changed
		expect(notifReads).toBe(3); // 3 pages walked
		expect(sessionsReads).toBe(2); // 1 view tray reconcile + 1 foreground initial
		const paged = notifQueries.filter((q) => typeof q.cursor === "string");
		expect(paged).toHaveLength(2);
		for (const q of paged) expect(q.through_seq).toBe(120); // frozen boundary
		expect(store().getState().lastDigest).toBe("D1");
		expect(store().getState().sessionsById.get(SID)?.agent_unread_at_ms).toBe(
			2_000,
		);
		expect(store().getState().unread?.count).toBe(5);
		expect(store().getState().notifications?.high_water).toBe(120); // monotonic from 110
		expect(
			store()
				.getState()
				.applyDelta(
					{
						base_digest: "D1",
						digest: "D2-large",
						upsert: [rowWithNotice(2_000)],
					},
					400,
					genC,
				),
		).toBe(true);
	});

	it("R1-3: a self-echo attention push after a recent post-write tray reconcile does not trigger an immediate second storm", async () => {
		store().getState().applyFrame({ sessions: [], degraded: [] });
		seam.tray = [banner("b-unread", "cv2")];
		await draw();
		await advance(5);
		expect(relayState.sessionsReads).toBe(1); // initial pass

		// Simulate our own view-read's post-write tray reconcile finishing now.
		noteAutomaticTrayReconcileStarted(Date.now());
		await emitPush({ v: 1, type: "attention", computer: CMP, count: 1 });
		await advance(FOREGROUND_RECONCILE_DEBOUNCE_MS);
		expect(relayState.sessionsReads).toBe(1); // no immediate second storm
		await advance(TRAY_RECONCILE_MIN_INTERVAL_MS);
		expect(relayState.sessionsReads).toBe(2); // bounded trailing pass only
	});
});
