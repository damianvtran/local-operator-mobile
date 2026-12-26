/**
 * Marks a genuinely-viewed session's unread NON-ASK `notifications.db` items
 * read on the server (`PATCH /api/notifications` `{op: "read", ids}`), then
 * applies the returned badge counts immediately and records exact-token drawer
 * reads so `sidebarAttention` blue dots clear on Home and the drawer via
 * `drawerRows` without waiting for the daemon's next SSE scan tick — and WITHOUT
 * writing `listStore` rows, `unread`, or `lastDigest` (SSE owns list state, and a
 * digest-less REST `applyFrame` would break `sessions_delta` base fences).
 *
 * Separate from `useCompletionAck` on purpose. That hook's evidence-gated
 * `attention.db` receipt (`client.seen` on `completionForView` tokens, with
 * anchor geometry) is unchanged — viewing a conversation here never auto-acks
 * a chat completion receipt and never touches open asks. What it adds is the
 * inbox-item half: reading the session clears its passive unread notices
 * (`notifications.db`) with exact `{id, revision}` tokens frozen under the
 * first page's `through_seq`.
 *
 * Cadence:
 *  - Once per visit (`sessionId` + `routeKey` + `generation`), when the screen
 *    FIRST becomes focused + AppState `active` + unblocked (the same `blocked`
 *    gate as `useCompletionAck`), never while still loading or covered.
 *  - Again while still actively viewing when `agent_unread_at_ms` or
 *    `agent_urgent_at_ms` advances, debounced ~750 ms so notice bursts
 *    coalesce into one frozen-boundary walk.
 *  - Single-flight (one queued rerun if a trigger lands mid-flight); failures
 *    back off exponentially (capped) up to a bounded attempt count and stop
 *    immediately on blur, backgrounding, blocking or unmount.
 */

import { useIsFocused } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { retryDelayMs } from "@/features/session/completion-ack";
import { pushComputerHandles } from "@/features/session/warm-store";
import {
	loadNativeTrayPort,
	noteAutomaticTrayReconcileStarted,
	reconcileRelaySessionBanners,
} from "@/notifications/relay-session-reconcile";
import { sessionPushRouteKey } from "@/notifications/session-push-registration-state";
import type { RelayEndpoints } from "@/relay";
import type { NotificationTarget } from "@/relay/endpoints";
import type { ListStoreApi } from "@/state/list-store";
import {
	readSessionNotifications,
	type SessionUnreadPageRequest,
} from "./session-notifications-read";

/** Debounce for notice-stamp advances while already viewing. */
export const SESSION_NOTICE_DEBOUNCE_MS = 750;
/** Bounded retry budget per visit/burst — never an infinite refusal loop. */
export const SESSION_READ_MAX_ATTEMPTS = 5;
export const SESSION_READ_RETRY_BASE_MS = 1_000;
export const SESSION_READ_RETRY_CAP_MS = 15_000;

export interface SessionNotificationsReadInput {
	sessionId: string;
	endpoints: RelayEndpoints | null;
	/** `listStore`'s `connectionGeneration`. */
	generation: number;
	/** Navigation route key (`useRoute().key`), part of visit identity. */
	routeKey: string;
	/** The session row's `agent_unread_at_ms` / `agent_urgent_at_ms`. */
	agentUnreadAtMs?: number | null;
	agentUrgentAtMs?: number | null;
	/** The SAME `blocked` expression passed to `useCompletionAck`. */
	blocked: boolean;
	list: ListStoreApi;
	/** Test seam for tray reconciliation; production default reconciles the
	 *  routed computer's delivered banners after a successful ack. */
	reconcileTray?: (
		endpoints: RelayEndpoints,
		list: ListStoreApi,
		generation: number,
		signal: AbortSignal,
	) => Promise<void>;
}

const defaultReconcileTray = async (
	endpoints: RelayEndpoints,
	list: ListStoreApi,
	generation: number,
	signal: AbortSignal,
): Promise<void> => {
	const tray = await loadNativeTrayPort();
	if (tray === null || signal.aborted) return;
	// Expected computer handle binds dismissals (especially handle-less `digest`
	// banners, which have no conversation for resolveConversation to verify).
	let expectedComputer: string | null = null;
	try {
		const snap = list.getState();
		if (snap.connectionGeneration !== generation) return;
		const { connectionStore, currentWarmScope } = await import(
			"@/features/auth/connection-provider"
		);
		const route = connectionStore.getState().route;
		const accountId = currentWarmScope()?.accountId ?? null;
		if (route) {
			expectedComputer = await pushComputerHandles.lookup({
				accountId,
				routeKey: sessionPushRouteKey(route),
			});
		}
	} catch {
		expectedComputer = null;
	}
	if (signal.aborted) return;
	if (expectedComputer === null) {
		// Cannot prove this computer's identity: never dismiss cross-computer-
		// ambiguous banners (especially handle-less `digest` banners).
		return;
	}
	if (list.getState().connectionGeneration !== generation) return;
	// Anchor the shared push-wake cooldown so the silent `attention` push the
	// host broadcasts in response to our own PATCH is coalesced rather than
	// immediately launching a second full reconcile pass.
	noteAutomaticTrayReconcileStarted();
	await reconcileRelaySessionBanners(
		endpoints,
		{
			tray,
			isCurrent: () =>
				!signal.aborted && list.getState().connectionGeneration === generation,
		},
		{ signal, expectedComputer },
	);
};

const cancellableDelay = (ms: number, signal: AbortSignal): Promise<void> =>
	new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});

export const useSessionNotificationsRead = ({
	sessionId,
	endpoints,
	generation,
	routeKey,
	agentUnreadAtMs,
	agentUrgentAtMs,
	blocked,
	list,
	reconcileTray = defaultReconcileTray,
}: SessionNotificationsReadInput): void => {
	const focused = useIsFocused();
	const [appActive, setAppActive] = useState(
		() => AppState.currentState === "active",
	);
	useEffect(() => {
		const subscription = AppState.addEventListener("change", (state) => {
			setAppActive(state === "active");
		});
		return () => subscription.remove();
	}, []);
	const active = focused && appActive && !blocked && endpoints !== null;

	const liveRef = useRef({
		sessionId,
		endpoints,
		generation,
		routeKey,
		agentUnreadAtMs,
		agentUrgentAtMs,
		blocked,
		reconcileTray,
		focused,
	});
	liveRef.current = {
		sessionId,
		endpoints,
		generation,
		routeKey,
		agentUnreadAtMs,
		agentUrgentAtMs,
		blocked,
		reconcileTray,
		focused,
	};

	const controllerRef = useRef<{
		kick: (debounceMs: number) => void;
		setViewing: (viewing: boolean) => void;
	} | null>(null);
	const lastStampRef = useRef({
		sessionId,
		notice: agentUnreadAtMs ?? 0,
		urgent: agentUrgentAtMs ?? 0,
	});

	useEffect(() => {
		if (endpoints === null) {
			controllerRef.current = null;
			return;
		}
		const isViewing = () => {
			const live = liveRef.current;
			return (
				!disposed &&
				live.endpoints === endpoints &&
				live.generation === generation &&
				live.routeKey === routeKey &&
				live.sessionId === sessionId &&
				live.focused &&
				!live.blocked &&
				AppState.currentState === "active" &&
				list.getState().connectionGeneration === generation
			);
		};

		let disposed = false;
		let running = false;
		let pending = false;
		let pendingDelay = 0;
		let visitDone = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let currentAbort: AbortController | null = null;

		const runOnce = async (controller: AbortController): Promise<boolean> => {
			const readUnreadPage = (request: SessionUnreadPageRequest) =>
				endpoints.notifications(request, controller.signal);
			const writeRead = (ids: NotificationTarget[]) =>
				endpoints.patchNotifications({ op: "read", ids }, controller.signal);

			const result = await readSessionNotifications(readUnreadPage, writeRead, {
				sessionId,
			});
			if (controller.signal.aborted) return false;

			// Apply badge counts from whichever batches DID succeed (watermark-
			// checked in the store), even if a later batch failed.
			if (
				result.counts &&
				list.getState().connectionGeneration === generation
			) {
				const held = list.getState().notifications;
				list.getState().applyInboxCounts(
					{
						unread_count: result.counts.unread_count,
						high_water: result.counts.high_water,
						waiting_count: result.counts.waiting_count ?? held?.waiting_count,
						waiting_unread_count:
							result.counts.waiting_unread_count ?? held?.waiting_unread_count,
					},
					generation,
				);
			}
			if (result.failed) return false;
			// Server write succeeded: the visit ack is DONE even if the reader
			// backgrounds or opens a sheet before our trailing tray refresh
			// settles — otherwise an abort mid-refresh would re-run the visit ack.
			visitDone = true;

			// Nothing moved to read (`observed === 0 && changed === 0`, or all
			// tokens skipped unchanged): skip ALL post-walk list/tray work — no
			// `GET /api/sessions`, no `listStore` repaint, no tray reconcile storm.
			if (result.changed === 0) return true;

			if (list.getState().connectionGeneration === generation) {
				// Clear this session's passive-notice blue dot immediately on Home
				// and Drawer via the stream-safe `drawerReads` overlay (`drawerRows`).
				// `recordDrawerRead` binds to the exact current stamp: newer SSE
				// notices replace it and the next caught-up SSE frame retires it, all
				// while `sessions`, `unread`, and `lastDigest` stay untouched.
				const snap = list.getState();
				const row = snap.sessionsById.get(sessionId);
				if (row) {
					const notice = row.agent_unread_at_ms ?? undefined;
					const urgentNotice = row.agent_urgent_at_ms ?? undefined;
					if ((notice ?? 0) > 0 || (urgentNotice ?? 0) > 0) {
						snap.recordDrawerRead(
							sessionId,
							{
								...(notice !== undefined ? { notice } : {}),
								...(urgentNotice !== undefined ? { urgentNotice } : {}),
							},
							generation,
							routeKey,
						);
					}
				}
				// This phone's own delivered banners for what was just read go now.
				// `reconcileTray` fetches `client.sessions` ONCE internally (do NOT
				// pre-fetch `endpoints.sessions` here — that caused a duplicate GET
				// and an older REST frame overwriting SSE state). Host #5900 already
				// broadcasts a fresh SSE `sessions` frame on read moves.
				try {
					await liveRef.current.reconcileTray(
						endpoints,
						list,
						generation,
						controller.signal,
					);
				} catch {
					/* Tray sync is best-effort; foreground sync also reconciles. */
				}
			}
			return true;
		};

		const execute = async (): Promise<void> => {
			if (disposed || running) {
				if (!disposed) pending = true;
				return;
			}
			if (!isViewing()) return;
			running = true;
			const controller = new AbortController();
			currentAbort = controller;
			try {
				for (
					let attempt = 0;
					attempt < SESSION_READ_MAX_ATTEMPTS;
					attempt += 1
				) {
					if (!isViewing() || controller.signal.aborted) return;
					const ok = await runOnce(controller).catch(() => false);
					if (ok || controller.signal.aborted || !isViewing()) return;
					// Stop retrying the moment the screen is no longer viewed; leave
					// `visitDone` false so returning to the view still acks once.
					if (!isViewing()) return;
					if (attempt + 1 >= SESSION_READ_MAX_ATTEMPTS) {
						// Exhausted retries WITHOUT a confirmed write: leave `visitDone`
						// false so a later genuine inactive->active / blurred->focused /
						// blocked->unblocked transition retries this visit. This cannot
						// loop while staying viewing: `setViewing` is driven only by the
						// `[active]` effect edge (not re-renders) and `kick` only by a
						// strictly increasing notice stamp.
						return;
					}
					const delayMs = Math.min(
						SESSION_READ_RETRY_CAP_MS,
						Math.max(
							SESSION_READ_RETRY_BASE_MS * 2 ** attempt,
							retryDelayMs(attempt + 3),
						),
					);
					await cancellableDelay(delayMs, controller.signal);
				}
			} finally {
				running = false;
				if (currentAbort === controller) currentAbort = null;
				if (pending && !disposed) {
					const delay = pendingDelay;
					pending = false;
					pendingDelay = 0;
					schedule(delay);
				}
			}
		};

		const schedule = (delayMs: number) => {
			if (disposed || !isViewing()) return;
			if (running) {
				pending = true;
				pendingDelay = delayMs;
				return;
			}
			if (timer !== null) clearTimeout(timer);
			timer = setTimeout(() => {
				timer = null;
				void execute();
			}, delayMs);
		};

		const kick = (debounceMs: number) => {
			if (!isViewing()) return;
			schedule(debounceMs);
		};

		controllerRef.current = {
			kick,
			setViewing: (viewing) => {
				if (!viewing) {
					pending = false;
					if (timer !== null) {
						clearTimeout(timer);
						timer = null;
					}
					currentAbort?.abort();
				} else if (!visitDone) {
					// Only the initial visit ack waits for unblocked+active (and runs
					// as soon as it becomes true). Once the visit's write has landed,
					// reopening a sheet or returning from Home must NOT re-ack — only
					// a newer notice stamp while viewing does.
					schedule(0);
				}
			},
		};

		lastStampRef.current = {
			sessionId,
			notice: liveRef.current.agentUnreadAtMs ?? 0,
			urgent: liveRef.current.agentUrgentAtMs ?? 0,
		};
		if (isViewing()) schedule(0);

		return () => {
			disposed = true;
			pending = false;
			if (timer !== null) clearTimeout(timer);
			currentAbort?.abort();
			if (controllerRef.current?.kick === kick) controllerRef.current = null;
		};
		// `reconcileTray` is read through `liveRef` so a caller passing an inline
		// callback never tears down and restarts an in-flight visit write.
	}, [endpoints, generation, list, routeKey, sessionId]);

	// App focus / sheet visibility / foreground transitions.
	useEffect(() => {
		controllerRef.current?.setViewing(active);
	}, [active]);

	// Newer passive-notice watermarks while still viewing (a notice arriving
	// into an open session after the initial visit ack).
	const noticeStamp = `${agentUnreadAtMs ?? 0}:${agentUrgentAtMs ?? 0}`;
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the two stamps and active, not object identity
	useEffect(() => {
		const notice = agentUnreadAtMs ?? 0;
		const urgent = agentUrgentAtMs ?? 0;
		const prev = lastStampRef.current;
		lastStampRef.current = { sessionId, notice, urgent };
		if (prev.sessionId !== sessionId) return;
		if (!active) return;
		if (notice > prev.notice || urgent > prev.urgent) {
			controllerRef.current?.kick(SESSION_NOTICE_DEBOUNCE_MS);
		}
	}, [active, noticeStamp, sessionId]);
};
