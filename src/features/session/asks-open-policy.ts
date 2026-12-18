/**
 * What the asks sheet shows: which row is expanded, and which rows it draws.
 *
 * This file used to decide when the sheet OPENED BY ITSELF on entering a
 * conversation with questions waiting (a ledger of dismissals, a 45 s window, an
 * origin per open). The operator ruled that out on 2026-12-17 ("show a banner and
 * a count", never an unasked sheet), the arrival banner (`ask-foreground.ts`,
 * `ask-watch.ts`) took over the announcing, and that machinery was deleted with
 * its tests. What stays is what the sheet itself still reads.
 */

import type { PendingAsk } from "@/contracts";
import { isOutstanding } from "@/features/session/asks";

/**
 * The sheet's expansion choice, as a pure reducer (round 2, Q5/M2).
 *
 * `undefined` = the reader has not chosen in THIS opening, so the opening's own
 * pre-expanded ask (`initialOpenAsk`) applies from the first render; a string or
 * `null` is the reader's (or the walk's) own pick.
 *
 * WHY `closed` EXISTS. The sheet component stays mounted while it is hidden, so a
 * choice left over from one opening was still in state when the next began: a
 * policy open (which writes the head ask in) followed by a bar press painted one
 * stale EXPANDED frame (292 -> 86 px, measured) before the opening effect
 * collapsed it. Forgetting the choice whenever the sheet goes away makes the next
 * opening start from `initialOpenAsk` alone - which is `null` for a bar press -
 * on its very first render. Pure and exported because the component cannot be
 * rendered in this repository's Node test environment.
 */
export type ExpansionChoice = string | null | undefined;
export type ExpansionAction =
	| { type: "opening"; initial: string | null }
	| { type: "pick"; ask: string | null }
	| { type: "toggle"; ask: string }
	| { type: "closed" };

export const reduceExpansion = (
	choice: ExpansionChoice,
	action: ExpansionAction,
): ExpansionChoice => {
	switch (action.type) {
		case "opening":
			return action.initial;
		case "pick":
			return action.ask;
		case "toggle":
			return choice === action.ask ? null : action.ask;
		case "closed":
			return undefined;
	}
};

/** The ask drawn expanded: the reader's choice, else the opening's own. */
export const shownExpansion = (
	choice: ExpansionChoice,
	initial: string | null,
): string | null => (choice === undefined ? initial : choice);

/**
 * The rows the sheet draws: the aggregate read UNION the frame rows the app
 * already holds, keyed by `ask_id`.
 *
 * WHY A UNION AND NOT A SWITCH (issue #247). This used to draw the frame's seed
 * until the first successful aggregate read and the aggregate ALONE after it - so
 * a sheet the reader opened by hand after closing it (same mount, the read
 * already done) drew only the aggregate. When that read answers with an empty or
 * partial queue - a relay whose index has not caught up, an older daemon - the
 * sheet painted nothing while the conversation's own frame held the question, and
 * the question came back only on an app relaunch. Neither source can be made
 * complete, so the rows are both.
 *
 * THE RULES, each load-bearing:
 *
 *  * An AGGREGATE row WINS for an ask in both: it is the richer row (the frame's
 *    rows carry no `cwd` and no reliable `session_id`) and the aggregate is the
 *    one route that can answer for another conversation.
 *  * A frame row absent from the aggregate is kept ONLY while it is OUTSTANDING
 *    in the frame (`isOutstanding`, the predicate the bar and the auto-open
 *    use): the frame is the live SSE view, so an ask answered, declined or
 *    expired anywhere drops out of it, and a frame row is no evidence of a
 *    question that is finished.
 *  * A kept frame row is STAMPED with the conversation whose frame it came from.
 *    Frame rows carry no `session_id`, and the answer path is
 *    `client.command(sessionId, ...)`: an unstamped row would settle against the
 *    empty id and the sheet would refuse its own answer.
 *  * BEFORE THE FIRST SUCCESSFUL READ the frame rows are kept WHOLE, not merely
 *    the outstanding ones - the old seed contract (round 2, U9). The failure
 *    keeps the sheet up, so the rows it is up for must stay, and a lapsed ask's
 *    only control lives in exactly that list. `aggregateRead` marks the first
 *    SUCCESS, not the last read: after one success a later failed RE-read keeps
 *    the last good aggregate (the sheet only replaces its rows on a success)
 *    and the outstanding-only filter above applies, so that failure does not
 *    re-admit a lapsed frame row.
 *  * `settled` - ids this sheet has already answered, declined or dismissed - are
 *    suppressed from the FRAME side. The settle request lands before the next
 *    frame does, so without it a stale frame row would put the question the
 *    reader just answered back in the list.
 */
export interface DrawnRowsInput {
	/** The live frame's rows for `currentSessionId` (`projection.asks`), or null
	 *  when that frame does not publish asks (the capability proxy). */
	frame: readonly PendingAsk[] | null | undefined;
	/** The aggregate read's rows (`GET /api/asks`); empty until it succeeds. */
	aggregate: readonly PendingAsk[];
	/** Whether the aggregate has been read SUCCESSFULLY at least once. */
	aggregateRead: boolean;
	/** The conversation the frame rows belong to. */
	currentSessionId?: string | null;
	/** Ask ids this sheet has settled since it mounted. */
	settled?: ReadonlySet<string> | null;
}

export const drawnRows = ({
	frame,
	aggregate,
	aggregateRead,
	currentSessionId,
	settled,
}: DrawnRowsInput): readonly PendingAsk[] => {
	const drawn: readonly PendingAsk[] = Array.isArray(aggregate)
		? aggregate
		: [];
	if (!Array.isArray(frame) || frame.length === 0) return drawn;
	const seen = new Set(drawn.map((row) => row.ask_id));
	const kept: PendingAsk[] = [];
	for (const row of frame) {
		if (!row || typeof row.ask_id !== "string" || seen.has(row.ask_id))
			continue;
		if (settled?.has(row.ask_id)) continue;
		if (aggregateRead && !isOutstanding(String(row.status || "open"))) continue;
		seen.add(row.ask_id);
		kept.push(
			currentSessionId ? { ...row, session_id: currentSessionId } : row,
		);
	}
	return kept.length === 0 ? drawn : [...drawn, ...kept];
};
