/**
 * View-session notification read: token-bound `op: "read"` on the conversation's
 * unread NON-ASK `notifications.db` items.
 *
 * WHY REVISION TOKENS UNDER A FROZEN `through_seq` (and never `all` or a bare
 * `session_id` sweep). Reading a session view proves the reader is looking at
 * THIS conversation now; it does not prove they saw an item that arrived after
 * they started reading. Freezing the first page's `high_water` as `through_seq`
 * for every later page keeps items created mid-walk out of the selection, and
 * echoing each item's own `{id, revision}` (or the relay's `observed` revision
 * for it, when stated) lets the server refuse `stale_revision` for an item that
 * changed after observation rather than clearing it unseen (R10).
 *
 * OPEN ASKS ARE NEVER IN THE SET. An `ask:` id or `source === "ask"` row is a
 * question the agent is blocked on; viewing the transcript never answers it.
 *
 * PURE: reader and writer are injected so Node tests drive every page, batch and
 * failure branch without a native or HTTP stack. Never throws on API failure —
 * a network/server refusal returns `failed: true` so the caller backs off.
 */

import type {
	NotificationPatchRequest,
	NotificationTarget,
} from "@/relay/endpoints";

/** The route's page bound (`NOTIFICATIONS_LIMIT.max`). */
export const SESSION_READ_PAGE_LIMIT = 100;
/** The route's bound on `ids` per write (`0..500`). */
export const SESSION_READ_BATCH_LIMIT = 500;
/**
 * Walk bound, in pages: 5 pages × 100 rows = at most ONE 500-token write batch.
 *
 * Invariant (not a latency cap): a single session's passive-unread burst that a
 * foreground viewer can be expected to acknowledge in one visit fits in one
 * server write batch. Anything past 500 items stays unread on the server and is
 * caught by the next view/notice trigger — never silently swept and never an
 * unbounded cursor loop.
 */
export const SESSION_READ_MAX_PAGES = 5;

export interface SessionUnreadPageRequest {
	state: "unread";
	session_id: string;
	limit: number;
	through_seq?: number;
	cursor?: string;
}

export interface SessionUnreadPage {
	items: ReadonlyArray<{
		id: string;
		revision: number;
		source: string;
		read?: boolean;
		dismissed?: boolean;
		session: { id: string };
	}>;
	next_cursor: string | null;
	high_water: number;
	observed?: ReadonlyArray<{ id: string; revision: number }>;
}

/** The badge block a `PATCH /api/notifications` answer carries. */
export interface NotificationPatchCounts {
	unread_count: number;
	high_water: number;
	waiting_count?: number;
	waiting_unread_count?: number;
}

export interface NotificationReadWriteAnswer {
	changed: ReadonlyArray<string>;
	skipped?: ReadonlyArray<{ id: string; reason: string }>;
	unread_count: number;
	high_water: number;
	waiting_count?: number;
	waiting_unread_count?: number;
}

export interface SessionNotificationsReadResult {
	/** Distinct non-ask tokens observed under the frozen boundary. */
	observed: number;
	/** Items the server confirmed moved to read. */
	changed: number;
	/** Items the server skipped (e.g. `stale_revision`) — not a transport failure. */
	skipped: number;
	/** True when a page read or a write batch threw (transport/5xx/refusal). */
	failed: boolean;
	/** Last successful write's badge counts, for immediate `listStore` update. */
	counts?: NotificationPatchCounts;
}

export function isAskNotificationItem(item: {
	id: string;
	source: string;
}): boolean {
	return item.id.startsWith("ask:") || item.source === "ask";
}

/** The PATCH body for one batch of ≤500 tokens. Selection `ids` never carries
 *  `observed` (`NotificationPatchRequest` doc). */
export function notificationReadBody(
	batch: readonly NotificationTarget[],
): NotificationPatchRequest {
	return { op: "read", ids: [...batch] };
}

/**
 * Send tokens in `op: "read"` batches of at most 500. Exported separately from
 * the page walk so multi-batch chunking is directly testable past 500 tokens.
 * A thrown batch marks `failed: true`; batches that already succeeded keep
 * their confirmed `changed` count and latest badge counts.
 */
export async function writeNotificationReadBatches(
	writeRead: (
		ids: NotificationTarget[],
	) => Promise<NotificationReadWriteAnswer>,
	tokens: readonly NotificationTarget[],
): Promise<Omit<SessionNotificationsReadResult, "observed">> {
	let changed = 0;
	let skipped = 0;
	let counts: NotificationPatchCounts | undefined;
	const list = [...tokens];
	for (let start = 0; start < list.length; start += SESSION_READ_BATCH_LIMIT) {
		const batch = list.slice(start, start + SESSION_READ_BATCH_LIMIT);
		try {
			const answer = await writeRead(batch);
			changed += answer.changed.length;
			skipped += answer.skipped?.length ?? 0;
			counts = {
				unread_count: answer.unread_count,
				high_water: answer.high_water,
				...(answer.waiting_count !== undefined
					? { waiting_count: answer.waiting_count }
					: {}),
				...(answer.waiting_unread_count !== undefined
					? { waiting_unread_count: answer.waiting_unread_count }
					: {}),
			};
		} catch {
			return { changed, skipped, failed: true, ...(counts ? { counts } : {}) };
		}
	}
	return { changed, skipped, failed: false, ...(counts ? { counts } : {}) };
}

/**
 * Observe this session's unread non-ask items under the first page's frozen
 * `through_seq` and mark those exact `{id, revision}` tokens read.
 */
export async function readSessionNotifications(
	readUnreadPage: (
		request: SessionUnreadPageRequest,
	) => Promise<SessionUnreadPage>,
	writeRead: (
		ids: NotificationTarget[],
	) => Promise<NotificationReadWriteAnswer>,
	input: { sessionId: string },
): Promise<SessionNotificationsReadResult> {
	const tokens = new Map<string, NotificationTarget>();
	let throughSeq: number | undefined;
	let cursor: string | undefined;
	const seenCursors = new Set<string>();
	let pages = 0;

	try {
		for (;;) {
			const page = await readUnreadPage({
				state: "unread",
				session_id: input.sessionId,
				limit: SESSION_READ_PAGE_LIMIT,
				...(throughSeq !== undefined ? { through_seq: throughSeq } : {}),
				...(cursor !== undefined ? { cursor } : {}),
			});
			pages += 1;
			if (throughSeq === undefined) throughSeq = page.high_water;
			/* Membership comes from `items` (and the session scope), while the
			 * revision prefers the server's own `observed` token when stated —
			 * the same rule `observeConversationScope` keeps. */
			const stated = new Map(
				(page.observed ?? []).map((token) => [token.id, token.revision]),
			);
			for (const item of page.items) {
				if (isAskNotificationItem(item)) continue;
				if (item.session.id !== input.sessionId) continue;
				if (tokens.has(item.id)) continue;
				if (tokens.size >= SESSION_READ_BATCH_LIMIT) break;
				tokens.set(item.id, {
					id: item.id,
					revision: stated.get(item.id) ?? item.revision,
				});
			}
			const next = page.next_cursor ?? undefined;
			if (
				next === undefined ||
				next === cursor ||
				seenCursors.has(next) ||
				pages >= SESSION_READ_MAX_PAGES ||
				tokens.size >= SESSION_READ_BATCH_LIMIT
			) {
				break;
			}
			seenCursors.add(next);
			cursor = next;
		}
	} catch {
		return { observed: tokens.size, changed: 0, skipped: 0, failed: true };
	}

	if (tokens.size === 0) {
		return { observed: 0, changed: 0, skipped: 0, failed: false };
	}
	const result = await writeNotificationReadBatches(writeRead, [
		...tokens.values(),
	]);
	return { observed: tokens.size, ...result };
}
