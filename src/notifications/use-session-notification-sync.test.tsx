/** Hook trigger/guard tests running the REAL `useSessionNotificationSync` and
 * REAL `reconcileRelaySessionBanners` / `reconcileSessionBanners` against a
 * stub `RelayEndpoints` client and a fake native notification tray. */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RelayEndpoints } from "@/relay/endpoints";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	FOREGROUND_RECONCILE_DEBOUNCE_MS,
	useSessionNotificationSync,
} from "./use-session-notification-sync";

const CMP = "cmp-push-handle-01";

const seam = vi.hoisted(() => ({
	appState: "active",
	appListeners: new Set<(state: string) => void>(),
	received: null as null | ((notification: unknown) => void),
	tray: [] as Array<{ identifier: string; data: unknown }>,
	dismissed: [] as string[],
}));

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
	pushComputerHandles: { lookup: async () => CMP },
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
				degraded: [],
				unread: { count: 14, degraded: [] },
				notifications: { unread_count: 5, waiting_count: 1, high_water: 50 },
			};
		},
		resolveConversation: async (handle: string) => {
			const id = s.handleToSession[handle];
			if (!id) throw new Error("404 unknown handle");
			return { session_id: id };
		},
		notifications: async () => ({
			items: [],
			next_cursor: null,
			high_water: 50,
			unread_count: 5,
			waiting_count: 1,
		}),
		asks: async () => ({ asks: [] }),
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
		seam.appState = "active";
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

	it("waits for first live frame, then cleans banners read elsewhere (e.g. while phone was force-quit) and refreshes listStore", async () => {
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

		// First live SSE frame arrives.
		await act(async () => {
			store()
				.getState()
				.applyFrame(
					{
						sessions: [],
						degraded: [],
						notifications: { unread_count: 5, high_water: 40 },
					},
					Date.now(),
				);
		});
		await draw();
		await advance(5);
		// Ran without needing any push to arrive; updated listStore and dismissed
		// ONLY the proven-read banner (cross-computer/Bridge untouched too).
		expect(relayState.sessionsReads).toBe(1);
		expect(seam.dismissed).toEqual(["b-read"]);
		expect(store().getState().notifications?.unread_count).toBe(5);
		expect(seam.received).not.toBeNull();
	});

	it("reconciles on foreground `attention` push with non-zero count (14), coalescing a burst into one read", async () => {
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
		expect(relayState.sessionsReads).toBe(1); // still debouncing
		await advance(FOREGROUND_RECONCILE_DEBOUNCE_MS);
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
		await advance(FOREGROUND_RECONCILE_DEBOUNCE_MS + 5);
		expect(sessionsEntered).toBe(2); // run 2 started and is hanging on gate

		// Three more pushes land mid-flight; each schedules after 750ms but run()
		// is still pending -> coalesced into `queued = true`.
		for (let i = 0; i < 3; i += 1) {
			await emitPush({ v: 1, type: "attention", computer: CMP, count: 14 });
			await advance(800);
		}
		expect(maxInFlight).toBe(1); // never overlapping
		blockNext = false;
		await act(async () => {
			release?.();
			await vi.advanceTimersByTimeAsync(20);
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
});
