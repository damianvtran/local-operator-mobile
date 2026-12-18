/**
 * One vocabulary for how an ask is doing, as catalogue KEYS: the icon, the ink and
 * the state word every surface (bar, row, card, list, relay page) draws. Design
 * spec §5; the late-answer and timed-out rulings are the operator's, 2026-12-17.
 *
 * WHY A SECOND MODULE BESIDE `askStateLine`. `askStateLine` returns the English
 * sentence and a four-way tone for the phone's existing rows. This returns no
 * words at all - `state` is the key the catalogue translates - plus the icon and
 * a colour-named tone, because the relay page draws the same table with its own
 * strings. The two are meant to converge when the UI moves over; until then
 * neither calls the other.
 *
 * WHO ANSWERED. The runtime stamps `answered_by.surface` with `desktop`,
 * `terminal`/`tui`, or `remote` - the last for EVERY phone and relay-page answer
 * (`asks/surfaces.py`: the phone daemon relays the portal's answer and cannot
 * prove which). So "another phone" and "the web" are not distinguishable from the
 * wire; a client knows only whether IT sent the answer (`answeredHere`). The
 * `answered_remote` key therefore reads "on another phone or the web".
 */

export type AskStateIcon =
	| "dot"
	| "spinner"
	| "check"
	| "check_device"
	| "timer"
	| "blocked"
	| "undo"
	| "alert";

export type AskStateTone = "green" | "amber" | "grey" | "red";

export type AskStateKey =
	| "open"
	| "open_overdue"
	| "delivering"
	| "answered"
	| "answered_desktop"
	| "answered_terminal"
	| "answered_remote"
	| "late"
	| "declined"
	| "dismissed"
	| "timed_out"
	| "withdrawn"
	| "expired"
	| "not_sent"
	| "unknown";

export interface AskStateReading {
	icon: AskStateIcon;
	tone: AskStateTone;
	state: AskStateKey;
	/** Milliseconds to the deadline for an open ask with one; else `null`. */
	remainingMs: number | null;
}

export interface AskStateRow {
	status?: string;
	delivered?: boolean;
	expires_at?: number;
	answered_by?: { surface?: unknown } | null;
}

const reading = (
	icon: AskStateIcon,
	tone: AskStateTone,
	state: AskStateKey,
	remainingMs: number | null = null,
): AskStateReading => ({ icon, tone, state, remainingMs });

/** Where else an answer was given, from the wire's surface label. `null` for a
 *  label that says nothing a reader can use (`unverified`, `mirror`, absent). */
const elsewhere = (surface: unknown): AskStateKey | null => {
	switch (surface) {
		case "desktop":
			return "answered_desktop";
		case "terminal":
		case "tui":
			return "answered_terminal";
		case "remote":
			return "answered_remote";
		default:
			return null;
	}
};

/**
 * The reading for one ask at `now` (epoch milliseconds, the client clock).
 *
 *  - `notSent` is the client's own fact (an answer that failed to leave the
 *    device) and outranks the wire status: nothing was delivered.
 *  - An open ask with a deadline already past on the client clock is
 *    `open_overdue`, amber: the runtime has not folded the timeout yet, the answer
 *    controls stay (the runtime decides), but the reader must not be told it is
 *    comfortably open. No deadline (`expires_at` 0) is plain `open`.
 *  - `answered` with `delivered: false` is `delivering` whoever answered; only a
 *    delivered row is "answered" (no surface may claim the agent was told early).
 *  - A status from a newer runtime reads `unknown`, grey - never as a known one.
 */
export function askStateReading(
	row: AskStateRow,
	opts: { now: number; answeredHere?: boolean; notSent?: boolean },
): AskStateReading {
	if (opts.notSent === true) return reading("alert", "red", "not_sent");
	const status = String(row.status || "open");
	switch (status) {
		case "open": {
			const expires = Number(row.expires_at) || 0;
			if (expires <= 0) return reading("dot", "green", "open");
			const left = expires - opts.now;
			return left > 0
				? reading("dot", "green", "open", left)
				: reading("timer", "amber", "open_overdue", left);
		}
		case "answered": {
			if (row.delivered !== true) {
				return reading("spinner", "green", "delivering");
			}
			const other =
				opts.answeredHere === true ? null : elsewhere(row.answered_by?.surface);
			return other === null
				? reading("check", "green", "answered")
				: reading("check_device", "green", other);
		}
		case "late":
			return reading("timer", "amber", "late");
		case "timed_out":
			return reading("timer", "amber", "timed_out");
		case "declined":
			return reading("blocked", "grey", "declined");
		case "dismissed":
			return reading("blocked", "grey", "dismissed");
		case "withdrawn":
			return reading("undo", "grey", "withdrawn");
		case "expired":
			return reading("timer", "grey", "expired");
		default:
			return reading("dot", "grey", "unknown");
	}
}
