import type { HumanUnread, SessionSummary } from "@/contracts";

/** A visit names only what was on the pressed row. An Inbox notice is not
 * a chat receipt: seeing its callout changes the drawer, never the Inbox. */
export type DrawerRead = { reply?: HumanUnread; notice?: number };
export type DrawerVisit = DrawerRead & { routeKey: string; sessionId: string };
export type DrawerReads = ReadonlyMap<string, DrawerRead>;

export function sameReply(
	a?: HumanUnread | null,
	b?: HumanUnread | null,
): boolean {
	return (
		!!a &&
		!!b &&
		a.sequence === b.sequence &&
		a.completion_token === b.completion_token &&
		a.anchor_id === b.anchor_id
	);
}

/** A re-selection can change just the notice while /seen is in flight. Retire
 * the exact parts already viewed, never the entire replacement by reference. */
export function pendingVisit(
	visit: DrawerVisit,
	read: DrawerRead | undefined,
): DrawerVisit | null {
	if (!read) return visit;
	const reply = sameReply(visit.reply, read.reply) ? undefined : visit.reply;
	const notice = visit.notice === read.notice ? undefined : visit.notice;
	if (!reply && !notice) return null;
	if (reply === visit.reply && notice === visit.notice) return visit;
	return { ...visit, reply, notice };
}

/** Check each source independently. A newer reply, or a fresh notice on a
 * conversation whose reply we just acknowledged, must still be visible. */
export function matchingRead(
	row: SessionSummary | undefined,
	read: DrawerRead,
): DrawerRead | null {
	if (!row || row.locality === "remote") return null;
	const reply =
		row.unseen && sameReply(row.human_unread, read.reply)
			? read.reply
			: undefined;
	const notice =
		read.notice && read.notice > 0 && row.agent_unread_at_ms === read.notice
			? read.notice
			: undefined;
	return reply || notice ? { reply, notice } : null;
}

/** The list, its digest and machine aggregates belong to the stream. Overlay
 * confirmed reads only for the drawer while waiting for it to catch up. */
export function drawerRows(
	rows: SessionSummary[],
	reads: DrawerReads,
): SessionSummary[] {
	if (!reads.size) return rows;
	return rows.map((row) => {
		const read = reads.get(row.session_id);
		const match = read && matchingRead(row, read);
		if (!match) return row;
		return {
			...row,
			...(match.reply ? { human_unread: null } : {}),
			...(match.notice ? { agent_unread_at_ms: undefined } : {}),
		};
	});
}
