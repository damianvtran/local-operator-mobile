/**
 * Production bindings between `RelayEndpoints` / `listStore` and the pure
 * delivered-banner reconciler (`session-banner-reconcile.ts`).
 *
 * Contains NO native imports and never touches secure storage or credentials:
 * callers pass an ALREADY-ADMITTED `RelayEndpoints` client and the native tray
 * callbacks (`presented` / `dismiss`) from `loadNotifications()`.
 */

import type { Payload } from "@/contracts";
import {
	isAskNotificationItem,
	SESSION_READ_PAGE_LIMIT,
} from "@/features/session/session-notifications-read";
import type { RelayEndpoints } from "@/relay/endpoints";
import type { ListStoreApi } from "@/state/list-store";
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

/** Bare `ask_id`s of OPEN asks (`status === "open"`, the `isOutstanding` rule).
 *  A truncated index cannot prove an ask closed — throw so its banners stay. */
export async function readOpenRelayAskIds(
	client: Pick<RelayEndpoints, "asks">,
	signal?: AbortSignal,
): Promise<string[]> {
	const answer = await client.asks(signal);
	if (signal?.aborted) throw new Error("aborted");
	if (answer.asks_truncated === true) throw new Error("open asks truncated");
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

/**
 * Apply a fresh `GET /api/sessions` frame to `listStore` safely.
 *
 * Omits `digest` on purpose — the exact rule `connection-provider.tsx`'s
 * `refreshList` keeps (line 2812): an HTTP snapshot is not an SSE cursor base,
 * so `applyFrame` clears `lastDigest` and any subsequent `sessions_delta` fails
 * its `base_digest` fence and takes the stream's built-in `omitHave: true`
 * full-seed reconnect (`connection-provider.tsx:1343`). Holding an old digest
 * over HTTP rows could make a delta apply onto the wrong base — that would
 * corrupt the list. Generation check happens before AND inside `applyFrame`.
 */
export function applyRelaySessionsFrame(
	list: ListStoreApi,
	frame: Payload<"sessionListFrame">,
	generation: number,
): boolean {
	if (list.getState().connectionGeneration !== generation) return false;
	list.getState().applyFrame(
		{
			sessions: frame.sessions,
			degraded: frame.degraded,
			capabilities: frame.capabilities,
			...(frame.notifications !== undefined
				? { notifications: frame.notifications }
				: {}),
			...(frame.unread !== undefined ? { unread: frame.unread } : {}),
		},
		Date.now(),
		generation,
	);
	return true;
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
 * Reconcile this relay's delivered computer banners against fresh relay state.
 * `expectedComputer` filters banners to the routed computer's push handle;
 * `isCurrent` (when supplied) fences both frame application and dismissals on
 * route/account changes mid-read.
 */
export async function reconcileRelaySessionBanners(
	client: RelayEndpoints,
	io: {
		tray: NativeTrayPort;
		list?: ListStoreApi;
		generation?: number;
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
			onSessionsFrame: (frame) => {
				if (!stillCurrent() || !io.list) return;
				const generation =
					io.generation ?? io.list.getState().connectionGeneration;
				applyRelaySessionsFrame(io.list, frame, generation);
			},
		},
		{ ...(signal ? { signal } : {}), expectedComputer },
	);
}
