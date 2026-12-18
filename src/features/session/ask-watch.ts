/**
 * The app's one standing view of EVERY waiting ask, and the arrival cue that
 * rises from it (ask revamp, PR 2; design spec §1 and §6).
 *
 * WHY A WATCHER AND NOT THE OPEN CONVERSATION'S STREAM. The bar and the old
 * open policy read only the conversation on screen, so a question raised in any
 * other conversation was invisible until the reader happened to open it
 * (operator report 2026-12-17: two asks and no sign of either in the app). The
 * list stream already tells every screen how many asks each row has
 * (`asks_open`); this module turns a CHANGE in that number, a return to the
 * foreground, or a silent stream into one read of `GET /api/asks` - the
 * index-backed aggregate the sheet reads - and steps the shared arrival rule
 * (`stepArrival`) on what it finds.
 *
 * The rules themselves are `ask-foreground.ts`'s, not this file's: nothing here
 * decides WHAT is a new ask, how banners merge, or how long they stay. This file
 * only supplies the facts (the clock, the foreground, the open conversation) and
 * applies the verdict (one haptic, one announcement, the banner's state).
 *
 * Plain functions and a zustand vanilla store, no React: a test drives it with a
 * fake clock and a fake read, like the other stores.
 */

import { createStore } from "zustand/vanilla";

import type { PendingAsk } from "@/contracts";
import {
	type ArrivalAsk,
	type ArrivalCue,
	type ArrivalState,
	INITIAL_ARRIVAL_STATE,
	type StreamConnection,
	stepArrival,
	streamLiveness,
} from "@/features/session/ask-foreground";

export interface AskWatchSnapshot {
	/** Every ask the last read returned (all conversations, every status), or
	 *  `null` before the first success. The count reads `waitingAsks` of it. */
	asks: readonly PendingAsk[] | null;
	/** Client-clock ms of the last successful read. */
	readAt: number | null;
	/** The banner showing, or `null`. */
	cue: ArrivalCue | null;
	/** Bumps on every cue, merged or not: the host keys the announcement and the
	 *  bar's one pulse off it, so a repeat of an identical cue still fires. */
	cueSeq: number;
}

/** The facts the watcher cannot know for itself. */
export interface AskWatchDeps {
	/** `GET /api/asks`. Rejects on a failed read. */
	read: () => Promise<readonly PendingAsk[]>;
	now: () => number;
	/** The conversation on screen, or `null` (Sessions list, inbox, ...). */
	currentSessionId: () => string | null;
	/** A conversation's display name for the banner. */
	sessionName: (sessionId: string) => string | undefined;
	foreground: () => boolean;
	/** The keyboard is up: the banner shows but nothing buzzes. */
	typing: () => boolean;
	/** The reader's switch (Settings, default on). */
	hapticEnabled: () => boolean;
	haptic: (kind: "light" | "warning") => void;
}

export const initialAskWatch = (): AskWatchSnapshot => ({
	asks: null,
	readAt: null,
	cue: null,
	cueSeq: 0,
});

export function createAskWatch(deps: AskWatchDeps) {
	const store = createStore<AskWatchSnapshot>(initialAskWatch);
	let arrival: ArrivalState = INITIAL_ARRIVAL_STATE;
	/** The open-ask list last seen (`null`: no baseline, so no cue can rise from
	 *  the first read). Advances while backgrounded too, so coming back does not
	 *  replay a backlog as a banner (`stepArrival`, NOT IN FRONT). */
	let prev: readonly ArrivalAsk[] | null = null;
	let inflight: Promise<void> | null = null;
	let again = false;
	/** Client-clock ms of the last attempt (success or not), for the stall check:
	 *  a refresh that finds nothing is retried once per window, not per tick. */
	let lastAttemptAt: number | null = null;
	let epoch = 0;

	const facts = (rows: readonly PendingAsk[]): ArrivalAsk[] =>
		rows.map((row) => ({
			ask_id: row.ask_id,
			session_id: row.session_id,
			session_name:
				row.session_id === undefined
					? undefined
					: deps.sessionName(row.session_id),
			urgent: row.urgent,
			status: row.status,
			question: String(row.questions?.[0]?.question ?? "").trim(),
		}));

	const apply = (rows: readonly PendingAsk[]): void => {
		const now = deps.now();
		const next = facts(rows);
		const verdict = stepArrival(arrival, {
			prev,
			next,
			foreground: deps.foreground(),
			typing: deps.typing(),
			now,
			currentSessionId: deps.currentSessionId(),
		});
		arrival = verdict.state;
		prev = next;
		const cue = verdict.cue;
		store.setState((state) => ({
			asks: rows,
			readAt: now,
			cue: cue ?? state.cue,
			cueSeq: cue === null ? state.cueSeq : state.cueSeq + 1,
		}));
		if (cue !== null && cue.haptic !== "none" && deps.hapticEnabled()) {
			deps.haptic(cue.haptic);
		}
	};

	/** Read the aggregate now. Coalesced: a call while one is in flight asks for
	 *  exactly one more after it, however many arrive. Never throws: a failed read
	 *  leaves the last good list and the next trigger retries. */
	const refresh = (): Promise<void> => {
		lastAttemptAt = deps.now();
		if (inflight !== null) {
			again = true;
			return inflight;
		}
		const mine = epoch;
		inflight = (async () => {
			try {
				const rows = await deps.read();
				if (mine === epoch) apply(rows);
			} catch {
				/* Silence is the honest state: the stall pill says "not live". */
			} finally {
				/* Only the read of the CURRENT epoch may clear the slot: a `reset()` while
				 * this one was in flight starts a new epoch whose own read may already
				 * hold `inflight`, and clearing it here would let a third read start
				 * beside it. */
				if (mine === epoch) inflight = null;
				if (again && mine === epoch) {
					again = false;
					void refresh();
				}
			}
		})();
		return inflight;
	};

	return {
		store,
		refresh,
		/** The banner left (swipe, Answer, auto-hide). The ask stays in the count. */
		dismissCue: (): void => {
			arrival = INITIAL_ARRIVAL_STATE;
			store.setState({ cue: null });
		},
		/** The stall check, called on a timer and on return to the foreground. */
		liveness: (input: {
			lastFrameAt: number | null;
			connection: StreamConnection;
		}) =>
			streamLiveness({
				now: deps.now(),
				lastFrameAt: input.lastFrameAt,
				connection: input.connection,
				lastRefreshAt: lastAttemptAt,
			}),
		/** A new computer or a sign-out: nothing seen before applies. */
		reset: (): void => {
			epoch += 1;
			arrival = INITIAL_ARRIVAL_STATE;
			prev = null;
			again = false;
			inflight = null;
			lastAttemptAt = null;
			store.setState(initialAskWatch());
		},
	};
}

export type AskWatch = ReturnType<typeof createAskWatch>;
