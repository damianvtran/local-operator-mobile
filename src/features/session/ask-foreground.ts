/**
 * What the app says while it is in front: the arrival cue for a new ask, and the
 * stall check on the stream that would deliver it. The second half of the ask
 * revamp's shared rules (operator rulings 2026-12-17; design spec §1 and §6).
 *
 * ONE COPY OF THE RULES. The app and the relay web page both draw this, and two
 * implementations of "when does a question announce itself" is how they drift. The
 * canonical cases live in `fixtures/relay/synthetic/ask-rules.vectors.json`; the
 * relay page vendors that file and runs the same cases against its own port of
 * these functions (see the fixtures README).
 *
 * THE SHEET NEVER OPENS BY ITSELF. A cue is a banner, a count and (maybe) one
 * haptic - never a sheet, never keyboard focus. That is the ruling ("show a
 * banner and a count"), and it is why nothing here returns an "open" verdict.
 *
 * KEYS, NOT SENTENCES. Everything user-visible comes back as a catalogue key plus
 * its parameters (`titleKey`), because the words belong to the i18n catalogue and
 * this module is shared with a surface that has its own.
 *
 * No React, no React Native: pure readings of facts the caller already holds.
 */

import { isOutstanding } from "@/features/session/asks";

/** Asks arriving within this long of the first one in a cue share its banner
 *  ("2 new questions from {name}"). Design spec §1. */
export const ARRIVAL_MERGE_MS = 3_000;

/** A non-urgent banner hides itself after this long; an urgent one stays until
 *  the reader acts. The ask is never lost: it keeps its place in the count. */
export const BANNER_AUTO_HIDE_MS = 8_000;

/** Silence on a foreground stream that is long enough to go and look. */
export const STALL_REFRESH_MS = 30_000;

/** The facts about one ask that the cue reads. A `PendingAsk` row, plus the
 *  conversation's display name the caller already knows. */
export interface ArrivalAsk {
	ask_id: string;
	session_id?: string;
	session_name?: string;
	urgent?: boolean;
	status: string;
	/** The ask's first question; the banner's second line. */
	question?: string;
}

export type ArrivalTitleKey = "one" | "many_same" | "many_mixed";
export type ArrivalHaptic = "none" | "light" | "warning";

/** One banner. `merged` means "this REPLACES the banner already showing" (the
 *  same cue grown by later arrivals inside the merge window), not a second one. */
export interface ArrivalCue {
	/** `one`: "New question from {name}" · `many_same`: "{count} new questions
	 *  from {name}" · `many_mixed`: "{count} new questions". */
	titleKey: ArrivalTitleKey;
	count: number;
	askIds: string[];
	sessionIds: string[];
	/** The one conversation's name, when `titleKey` carries `{name}`. */
	sessionName: string | null;
	/** The first new ask's first question (the banner's line 2 for `one`). */
	question: string;
	urgent: boolean;
	/** Every new ask is in the conversation on screen (the bar pulses once). */
	sameConversation: boolean;
	haptic: ArrivalHaptic;
	/** Screen-reader priority for the announcement. */
	announce: "polite" | "assertive";
	/** `null`: stays until acted on (urgent). */
	autoHideMs: number | null;
	merged: boolean;
}

/** What carries between steps: the banner still inside its merge window. */
export interface ArrivalState {
	cue: ArrivalCue | null;
	/** `now` of the FIRST arrival in `cue`: the merge window runs from it. */
	since: number;
}

export const INITIAL_ARRIVAL_STATE: ArrivalState = { cue: null, since: 0 };

export interface ArrivalStep {
	/** The open-ask list last seen, or `null` when there is no baseline yet (the
	 *  first read after launch or sign-in): nothing can have ARRIVED against it. */
	prev: readonly ArrivalAsk[] | null;
	next: readonly ArrivalAsk[];
	foreground: boolean;
	typing: boolean;
	/** Epoch milliseconds, the CLIENT clock. */
	now: number;
	/** The conversation on screen, when there is one. */
	currentSessionId?: string | null;
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];

/**
 * Feed one observation of the open-ask list; get the cue it earns, if any.
 *
 * THE RULE. The cue fires when an open ask appears that the previous list did not
 * hold, while the app is in front - whatever delivered it (stream, refresh,
 * reconnect). Keyed on ids, not on the bare count, so one ask answered while
 * another arrives in the same read still announces the arrival; an ask that was
 * already in `prev` never cues twice. Only `open` rows count: a timed-out row is
 * not waiting (`isOutstanding`).
 *
 * NOT IN FRONT: no cue, and the state is untouched. The caller keeps advancing
 * `prev` while backgrounded, so coming back does not replay a backlog as a cue -
 * the "While you were away" summary (§6) is the surface for that.
 *
 * TYPING: the banner still shows, but with no haptic: a buzz under a thumb that
 * is mid-word is an interruption the banner alone is not.
 *
 * MERGING: a rise within `ARRIVAL_MERGE_MS` of the cue's first arrival grows that
 * cue (`merged: true`, no second haptic - unless the merge made it urgent, which
 * earns the stronger one).
 */
export function stepArrival(
	state: ArrivalState,
	step: ArrivalStep,
): { state: ArrivalState; cue: ArrivalCue | null } {
	if (!step.foreground || step.prev === null) return { state, cue: null };
	const before = new Set(
		step.prev
			.filter((row) => isOutstanding(String(row.status || "open")))
			.map((row) => row.ask_id),
	);
	const arrived = step.next.filter(
		(row) =>
			isOutstanding(String(row.status || "open")) && !before.has(row.ask_id),
	);
	if (arrived.length === 0) return { state, cue: null };

	const open = state.cue;
	const merging = open !== null && step.now - state.since <= ARRIVAL_MERGE_MS;
	const askIds = unique([
		...(merging ? open.askIds : []),
		...arrived.map((row) => row.ask_id),
	]);
	const sessionIds = unique([
		...(merging ? open.sessionIds : []),
		...arrived.map((row) => row.session_id ?? ""),
	]);
	const urgent =
		arrived.some((row) => row.urgent === true) ||
		(merging && open.urgent === true);
	const names = unique(
		arrived.map((row) => row.session_name ?? "").filter((n) => n !== ""),
	);
	const sessionName =
		sessionIds.length === 1
			? ((merging ? open.sessionName : null) ?? names[0] ?? null)
			: null;
	const titleKey: ArrivalTitleKey =
		askIds.length === 1
			? "one"
			: sessionIds.length === 1
				? "many_same"
				: "many_mixed";

	let haptic: ArrivalHaptic = urgent ? "warning" : "light";
	if (step.typing) haptic = "none";
	else if (merging && !(urgent && !open.urgent)) haptic = "none";

	const cue: ArrivalCue = {
		titleKey,
		count: askIds.length,
		askIds,
		sessionIds,
		sessionName,
		question: merging ? open.question : (arrived[0]?.question ?? ""),
		urgent,
		sameConversation:
			step.currentSessionId != null &&
			sessionIds.every((id) => id === step.currentSessionId),
		haptic,
		announce: urgent ? "assertive" : "polite",
		autoHideMs: urgent ? null : BANNER_AUTO_HIDE_MS,
		merged: merging,
	};
	return { state: { cue, since: merging ? state.since : step.now }, cue };
}

/** The stream's connection as the connection pill reads it. */
export type StreamConnection = "connected" | "reconnecting" | "disconnected";

export type StreamLiveness = "live" | "stale" | "refresh-now";

/**
 * Whether a foreground view of the asks can still be trusted.
 *
 *  - `refresh-now`: `STALL_REFRESH_MS` of silence - go and read the asks. Counted
 *    from the later of the last frame and the last refresh attempt, so a refresh
 *    that finds nothing is retried once per 30 s, not on every tick.
 *  - `stale`: the stream is not connected (the "Not live" / "Reconnecting" pill
 *    and the bar's "may be out of date" mark), but the silence has not yet earned
 *    a refresh.
 *  - `live`: connected and recently heard from. With no frame yet (`null`) a
 *    connected stream is `live`: the seed read, not this check, owns that wait.
 *
 * A stalled stream is the failure with no signal - the connection reads
 * `connected` while nothing arrives - so the silence is judged whatever the
 * connection says.
 */
export function streamLiveness(input: {
	now: number;
	lastFrameAt: number | null;
	connection: StreamConnection;
	lastRefreshAt?: number | null;
}): StreamLiveness {
	const heard = Math.max(input.lastFrameAt ?? 0, input.lastRefreshAt ?? 0);
	if (heard > 0 && input.now - heard >= STALL_REFRESH_MS) return "refresh-now";
	if (input.connection !== "connected") return "stale";
	return "live";
}
