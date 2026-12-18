/**
 * What the app says while it is in front, part 2: the ONE waiting count every
 * surface reads, the connection pill, and the bar's source (ask revamp PR 2d;
 * design spec §2 and §6).
 *
 * ONE NUMBER. The AskBar, the session row chip, the rail's Inbox row, the home
 * bell and the inbox's "Waiting on you" heading all say how many asks WAIT on
 * the reader - open and still answerable; a timed-out ask is not waiting
 * (operator ruling 2026-12-17). The row chip reads `asks_open` through
 * `sidebarAttention`; the total here is that same reading summed over the rows,
 * so the chip, the total and the bell cannot drift apart.
 *
 * NO REACT, NO REACT NATIVE: pure readings of facts the caller holds, like the
 * rest of the ask rules. The words are catalogue keys the component draws.
 */

import type { NotificationsBlock, PendingAsk } from "@/contracts";
import {
	type StreamConnection,
	streamLiveness,
} from "@/features/session/ask-foreground";
import {
	inboxBadgeCount,
	sidebarAttention,
} from "@/features/sessions/session-projection";

/** The rows the list stream carries, as far as the count reads them. */
type CountedRow = Parameters<typeof sidebarAttention>[0];

/** How many asks wait on the reader across every conversation: the sum of the
 *  row chips (`sidebarAttention(row).asks`, which excludes a peer's rows - their
 *  queue is not this reader's to count). */
export function waitingTotal(rows: readonly CountedRow[]): number {
	let total = 0;
	for (const row of rows) total += sidebarAttention(row).asks;
	return total;
}

/**
 * The inbox entry point's number: the unread UPDATES the relay counted, plus the
 * asks waiting NOW.
 *
 * WHY THE WAITING HALF IS LIVE. The relay's `notifications` block rides the list
 * frame and is re-sent only on its next scan tick, so a question raised a moment
 * ago moved the row chip (`asks_open` is on the same frame) but not the bell.
 * The waiting half is read off the rows, which move with the question; the
 * updates half stays the relay's. The block's own `waiting_unread_count` (an ask
 * the reader has not yet SEEN) is replaced: the reader asked for the number of
 * asks waiting, read or not.
 *
 * UNKNOWN STAYS UNKNOWN (`inboxBadgeCount`'s rule): a block the relay could not
 * read draws no numeral - unless asks are known to wait, which is never a zero.
 */
export function liveInboxBadge(
	block: NotificationsBlock | null,
	waiting: number,
): number | null {
	if (inboxBadgeCount(block) === null) return waiting > 0 ? waiting : null;
	return (block?.unread_count ?? 0) + waiting;
}

/** What the connection pill draws. */
export type PillKind = "none" | "reconnecting" | "not_live";

export interface PillReading {
	kind: PillKind;
	/** Client-clock ms the asks were last known good, for "updated 3 m ago". */
	updatedAt: number | null;
}

export const PILL_HIDDEN: PillReading = { kind: "none", updatedAt: null };

/**
 * The pill, from the shared stall verdict (`streamLiveness`) and the stream's
 * connection.
 *
 *  - `live`: nothing.
 *  - `stale` / `refresh-now` on a reconnecting stream: "Reconnecting…".
 *  - `stale` / `refresh-now` otherwise: "Not live - updated {ago}". A stream that
 *    says it is connected but has been silent 30 s is the stall, and it is not
 *    live either; it clears when a refresh succeeds (the verdict is judged from
 *    the last SUCCESSFUL read, `lastReadAt`, so a refresh that is merely tried -
 *    or that fails - leaves the pill up).
 */
export function judgePill(input: {
	now: number;
	connection: StreamConnection;
	lastFrameAt: number | null;
	lastReadAt: number | null;
}): PillReading {
	const verdict = streamLiveness({
		now: input.now,
		lastFrameAt: input.lastFrameAt,
		connection: input.connection,
		lastRefreshAt: input.lastReadAt,
	});
	if (verdict === "live") return PILL_HIDDEN;
	const heard = Math.max(input.lastFrameAt ?? 0, input.lastReadAt ?? 0);
	return {
		kind: input.connection === "reconnecting" ? "reconnecting" : "not_live",
		updatedAt: heard > 0 ? heard : null,
	};
}

export const samePill = (a: PillReading, b: PillReading): boolean =>
	a.kind === b.kind && a.updatedAt === b.updatedAt;

/**
 * The asks the conversation's bar draws.
 *
 * WHY NOT JUST THE FRAME'S. The bar read `projection.asks` and nothing else, so
 * the moment the conversation had no projection of its own (a reconnect that
 * changes who owns the held frame, a cold mount before the first frame) the bar
 * vanished - the very time the reader most needs to see that a question waits.
 * The watcher's last good read of `GET /api/asks` is the fallback: the same asks
 * the sheet reads, for THIS conversation only, marked "may be out of date" by the
 * caller.
 *
 * A projection that is present is authoritative, even when its `asks` is absent:
 * absence is the capability proxy ("this relay forwards no queue"), not a gap.
 */
export function askBarAsks(input: {
	allowed: boolean;
	projectionPresent: boolean;
	frameAsks: PendingAsk[] | undefined;
	watched: readonly PendingAsk[] | null;
	sessionId: string;
}): PendingAsk[] | undefined {
	if (!input.allowed) return undefined;
	if (input.projectionPresent) return input.frameAsks;
	if (input.watched === null) return undefined;
	return input.watched.filter((row) => row.session_id === input.sessionId);
}
