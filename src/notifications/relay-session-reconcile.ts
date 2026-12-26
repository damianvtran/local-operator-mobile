/**
 * Production bindings between `RelayEndpoints` / `listStore` and the pure
 * delivered-banner reconciler (`session-banner-reconcile.ts`).
 *
 * Contains NO native imports and never touches secure storage or credentials:
 * callers pass an ALREADY-ADMITTED `RelayEndpoints` client and the native tray
 * callbacks (`presented` / `dismiss`) from `loadNotifications()`.
 */

import {
	isAskNotificationItem,
	SESSION_READ_PAGE_LIMIT,
} from "@/features/session/session-notifications-read";
import type { RelayEndpoints } from "@/relay/endpoints";
import {
	reconcileSessionBanners,
	type SessionBannerReconcileResult,
} from "./session-banner-reconcile";

/**
 * Fail-closed page bound for the reconciler's unread-ITEM read.
 *
 * Invariant: `notif:` dismissal checks that an item id is ABSENT from the unread
 * set. Absence proved over a truncated page is NOT absence in the store, so
 * unlike the write walk (which only acks tokens it enumerated) this walk must
 * never return a partial set. 50 pages = 5,000 unread rows in one conversation
 * bounds a pathological cursor loop while staying far above a session's real
 * unread burst; hitting the bound throws so those banners are KEPT (`unknown`).
 */
export const SESSION_UNREAD_WALK_MAX_PAGES = 50;

export async function readAllSessionUnreadItems(
	client: Pick<RelayEndpoints, "notifications">,
	sessionId: string,
	signal?: AbortSignal,
): Promise<Array<{ id: string; source: string }>> {
	const out = new Map<string, { id: string; source: string }>();
	let throughSeq: number | undefined;
	let cursor: string | undefined;
	const seenCursors = new Set<string>();
	for (let pageIndex = 0; ; pageIndex += 1) {
		if (signal?.aborted) throw new Error("aborted");
		if (pageIndex >= SESSION_UNREAD_WALK_MAX_PAGES) {
			throw new Error("unread walk exceeded page bound");
		}
		const page = await client.notifications(
			{
				state: "unread",
				session_id: sessionId,
				limit: SESSION_READ_PAGE_LIMIT,
				...(throughSeq !== undefined ? { through_seq: throughSeq } : {}),
				...(cursor !== undefined ? { cursor } : {}),
			},
			signal,
		);
		if (signal?.aborted) throw new Error("aborted");
		if (throughSeq === undefined) throughSeq = page.high_water;
		for (const item of page.items) {
			if (isAskNotificationItem(item)) continue;
			if (item.read === true) continue;
			if (!out.has(item.id))
				out.set(item.id, { id: item.id, source: item.source });
		}
		const next = page.next_cursor ?? undefined;
		if (next === undefined) return [...out.values()];
		if (next === cursor || seenCursors.has(next)) {
			throw new Error("unread cursor did not advance");
		}
		seenCursors.add(next);
		cursor = next;
	}
}

/**
 * Bare `ask_id`s of OPEN asks (`status === "open"`, the `isOutstanding` rule).
 *
 * Requires an EXPLICIT `asks_truncated === false` completeness marker. `ask:`
 * dismissal checks absence from the open-ask set, and daemons without the flag
 * (or mid-scan I/O skips returning HTTP 200 with a partial `asks` array and no
 * flag) cannot prove an ask closed. Omitting or `true` throws so `ask:` verdicts
 * become `unknown` and banners stay. Never treat an unflagged array as complete.
 */
export async function readOpenRelayAskIds(
	client: Pick<RelayEndpoints, "asks">,
	signal?: AbortSignal,
): Promise<string[]> {
	const answer = await client.asks(signal);
	if (signal?.aborted) throw new Error("aborted");
	if (answer.asks_truncated !== false) {
		throw new Error(
			answer.asks_truncated === true
				? "open asks truncated"
				: "open asks completeness unproven (asks_truncated not false)",
		);
	}
	return answer.asks
		.filter((ask) => ask.status === "open")
		.map((ask) => ask.ask_id);
}

export async function resolveRelayConversationId(
	client: Pick<RelayEndpoints, "resolveConversation">,
	handle: string,
	signal?: AbortSignal,
): Promise<string | null> {
	try {
		const answer = await client.resolveConversation(handle, { signal });
		return typeof answer.session_id === "string" && answer.session_id.length > 0
			? answer.session_id
			: null;
	} catch {
		/* 404 (handle unknown to THIS computer) or transport error: never dismiss. */
		return null;
	}
}

export interface NativeTrayPort {
	presented(): Promise<ReadonlyArray<{ identifier: string; data: unknown }>>;
	dismiss(identifier: string): Promise<void>;
}

/** Load the native tray through `loadNotifications` (null on web/unsupported). */
export async function loadNativeTrayPort(): Promise<NativeTrayPort | null> {
	const { loadNotifications } = await import("@/notifications/native");
	const module = await loadNotifications();
	if (module === null) return null;
	return {
		async presented() {
			try {
				const delivered = await module.getPresentedNotificationsAsync();
				return delivered.map((notification) => ({
					identifier: notification.request.identifier,
					data: notification.request.content.data,
				}));
			} catch {
				return [];
			}
		},
		async dismiss(identifier) {
			await module.dismissNotificationAsync(identifier);
		},
	};
}

/**
 * Minimum spacing between automatic tray reconciles started by push wakes.
 *
 * Invariant: a tray reconcile is a READ-ONLY convergence pass over server state
 * the SSE stream already repaints, and host #5900 broadcasts SSE `sessions` on
 * every read move. Anchoring push-triggered passes to a fixed 5 s window (never
 * sliding them forward on each arrival) bounds back-to-back full handle-resolve
 * + unread/ask walks from a self-echoed `attention` push or a push burst without
 * starving later wakes or delaying local read-on-view updates.
 */
export const TRAY_RECONCILE_MIN_INTERVAL_MS = 5_000;

let lastAutomaticTrayReconcileAt: number | null = null;

/** Record that an automatic background/post-write tray reconcile started. */
export function noteAutomaticTrayReconcileStarted(
	now: number = Date.now(),
): void {
	lastAutomaticTrayReconcileAt = now;
}

/** Milliseconds until another push-triggered tray reconcile may start (fixed anchor). */
export function trayReconcileCooldownRemainingMs(
	now: number = Date.now(),
): number {
	if (lastAutomaticTrayReconcileAt === null) return 0;
	return Math.max(
		0,
		lastAutomaticTrayReconcileAt + TRAY_RECONCILE_MIN_INTERVAL_MS - now,
	);
}

export function resetTrayReconcileThrottleForTests(): void {
	lastAutomaticTrayReconcileAt = null;
}

/**
 * Reconcile this relay's delivered computer banners against fresh relay state.
 * `expectedComputer` filters banners to the routed computer's push handle;
 * `isCurrent` (when supplied) fences dismissals on route/account changes mid-read.
 *
 * READ-ONLY over `listStore`: banner verdicts use this pass's single fetched
 * `client.sessions()` frame locally and never apply it to `listStore` — applying
 * a digest-less REST snapshot would clear SSE `lastDigest` (forcing full stream
 * reseeds on the next delta) and overwrite newer SSE rows/counts.
 */
export async function reconcileRelaySessionBanners(
	client: RelayEndpoints,
	io: {
		tray: NativeTrayPort;
		isCurrent?: () => boolean;
	},
	options: { signal?: AbortSignal; expectedComputer?: string | null } = {},
): Promise<SessionBannerReconcileResult> {
	const { signal, expectedComputer } = options;
	const stillCurrent = () =>
		!signal?.aborted && (io.isCurrent ? io.isCurrent() : true);
	return reconcileSessionBanners(
		{
			presented: () => io.tray.presented(),
			dismiss: async (identifier) => {
				if (!stillCurrent()) throw new Error("stale route");
				await io.tray.dismiss(identifier);
			},
			resolve: (handle, s) =>
				resolveRelayConversationId(client, handle, s ?? signal),
			sessions: (s) =>
				client.sessions({ includePeers: true, signal: s ?? signal }),
			listUnreadItems: (sessionId, s) =>
				readAllSessionUnreadItems(client, sessionId, s ?? signal),
			openAskIds: (s) => readOpenRelayAskIds(client, s ?? signal),
		},
		{ ...(signal ? { signal } : {}), expectedComputer },
	);
}
