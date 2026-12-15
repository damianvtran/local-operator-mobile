/**
 * The sessions list's projections: what a row means, how rows group, and how
 * stale is stated. Pure functions, no React, no platform.
 *
 * Separated from the screen because these are the decisions a reviewer argues
 * with — the precedence of a state mark, which section a row belongs to, what
 * "stale" says — and a decision that can only be observed by rendering it is a
 * decision that gets changed by accident.
 */

import type {
	NotificationsBlock,
	SessionSummary,
	UnreadBlock,
} from "@/contracts";
import type { SidebarBasis } from "@/features/sessions/sidebar-view";
import { renderFor, t } from "@/i18n";

/**
 * The one state mark a row shows (docs/ux/flows.md § 5 step 2).
 *
 * **The precedence is the design.** A row can carry several facts at once: an
 * approval gate runs INSIDE a turn, so the row that most needs the reader
 * arrives with `needs_attention` and `streaming` both true. Ranking streaming
 * first would replace the danger mark with a neutral one on exactly that row.
 * The order is fixed against the web client's documented ranking so the two
 * surfaces never disagree about the same session.
 *
 * `ended` and `degraded` are the relay's health RECEIPTS
 * (`SessionSummary.ended` / `.degraded`, `local-operator` PR #1784 U7). Both are
 * optional on the wire — an older relay omits them and absence reads exactly
 * like `false`. Neither is an error state: a row carrying neither is an ordinary
 * session and must render as one.
 */
export type RowMark =
	| "decision"
	| "running"
	| "new"
	| "ended"
	| "degraded"
	| "idle";

/**
 * True when the row is ANOTHER device's conversation.
 *
 * `locality` is the relay's own discriminator and the only one: a remote row is
 * exactly the one whose `locality` is `"remote"` (the phone's local rows carry
 * no `locality` key at all, and a future relay that stamps `"local"` on them
 * reads the same way here). Nothing else about a row — a missing `cwd`, a
 * defaulted `streaming` — may be used to infer it: the boundary defaults make
 * every omitted local-only field look like an ordinary inert local value.
 */
export function isRemoteRow(session: SessionSummary): boolean {
	return session.locality === "remote";
}

/** The gate a REMOTE row is waiting on, in the answer family's own words — or
 *  `null`.
 *
 *  `pending` is the transport's gate word VERBATIM, and this is its one reading
 *  on the phone: never mapped into the local `pending_kind` vocabulary, never
 *  guessed from a mark. The vocabulary is OPEN by contract (`approval` / `ask`
 *  today, additive tomorrow — round 1, R1-1), so the reading is the relay's own
 *  (`session/catalog.py` `status_code`): a truthy gate that is exactly
 *  `"approval"` spells approval; EVERY other gate word reads as the answer
 *  family, this surface's "question" (`attentionWord`). A falsy gate (`null` /
 *  absent — or an empty word, which the relay's own boundary already turns into
 *  `null`) is no gate. A local row answers `null` here — its gates are
 *  `needs_attention`/`pending_kind`, which is the sibling function below, and
 *  mixing the two vocabularies on one row is how a remote row would silently
 *  read as idle. */
export function remoteAttention(
	session: SessionSummary,
): "approval" | "answer" | null {
	// Defense in depth matching `CatalogEntry.status_code` / TUI `row_state_mark`:
	// a wedged owner has stopped answering and cannot serve a stale parked gate.
	if (
		session.reachable === false ||
		session.live_state === "wedged" ||
		!session.pending
	)
		return null;
	return session.pending === "approval" ? "approval" : "answer";
}

/** The relay mirrors queued asks into the legacy pending slot. Like the
 * session screen's blockingPending, count the queue once, even during work.
 * An approval or a legacy question without a queue remains a real gate, unless
 * the runtime is `wedged` (a non-answering owner cannot serve a stale gate). */
export function isStoppedOnReader(session: SessionSummary): boolean {
	if (session.live_state === "wedged") return false;
	if (isRemoteRow(session)) return remoteAttention(session) !== null;
	const mirror =
		session.pending_kind === "ask" && session.asks_open !== undefined;
	return session.needs_attention && !mirror;
}

/** The relay vouches for all live work (including jobs and waits) in one
 * flag. Older versions only advertise the running/queued child counts.
 * A `wedged` runtime has stopped reporting its heartbeat — it stays in
 * `Running` (or `Pinned`) with its "not answering" status rather than a live
 * spinner — so it is never reported as actively busy on either local or
 * remote rows. */
export function rowBusy(session: SessionSummary): boolean {
	if (isRemoteRow(session))
		return (
			session.reachable !== false &&
			(session.live_state === "busy" ||
				(session.running === true && session.live_state !== "wedged"))
		);
	if (session.live_state === "wedged") return false;
	if (session.streaming) return true;
	if (session.running !== undefined) return session.running;
	if (session.ended || session.degraded) return false;
	return (
		session.background_work ??
		((session.subagents_running ?? 0) > 0 ||
			(session.subagents_queued ?? 0) > 0)
	);
}

/**
 * True when work is live or waiting on the reader. This drives the indicator
 * independently of placement: a pinned or queued-ask row can still be running.
 *
 * LOCAL rows read the relay's live work, blocking gate and wedged state.
 * REMOTE rows read the transport's `pending`/`live_state` VERBATIM, per the
 * relay's own staging rule: any gate word, or a busy/wedged owner. The other
 * two live words are deliberately NOT Running: `idle` is live but not working,
 * and `attached` means a terminal is watching — neither is this list's
 * "Running", and inventing a third spelling for either is the drift the shared
 * vocabulary exists to stop.
 */
export function rowIsRunning(session: SessionSummary): boolean {
	if (isRemoteRow(session)) {
		return (
			remoteAttention(session) !== null ||
			rowBusy(session) ||
			(session.reachable !== false && session.live_state === "wedged")
		);
	}
	return (
		rowBusy(session) ||
		isStoppedOnReader(session) ||
		session.live_state === "wedged"
	);
}

/** Only the route owner can attest to local replies and notifications. Mesh
 * rows describe the peer's gate and liveness, not this reader's watermarks.
 * An old relay's broad mark remains readable, but never promotes a session. */
export function sidebarAttention(session: SessionSummary) {
	const local = !isRemoteRow(session);
	const human = local && session.unseen ? session.human_unread : null;
	const notice =
		local && (session.agent_unread_at_ms ?? 0) > 0
			? (session.agent_unread_at_ms ?? 0)
			: 0;
	const urgentNotice =
		local && (session.agent_urgent_at_ms ?? 0) > 0
			? (session.agent_urgent_at_ms ?? 0)
			: 0;
	const asks = local ? Math.max(0, session.asks_open ?? 0) : 0;
	// A peer can attest to a queue, not its size, age or a local read. A real
	// gate keeps its own status; don't reinterpret an older peer's `pending`.
	const peerQuestion =
		!local &&
		session.reachable !== false &&
		remoteAttention(session) === null &&
		session.pending_queued === true;
	const wedged =
		(local || session.reachable !== false) && session.live_state === "wedged";
	const reply = Boolean(human?.completion_token);
	const legacy = local && session.human_unread === undefined && session.unseen;
	const error =
		human?.kind === "error" || (legacy && session.completion_kind === "error");
	// `agent_unread_at_ms` mirrors `agent_urgent_at_ms` so older clients that
	// only read `agent_unread_at_ms` never lose urgent items. Avoid painting a
	// second passive unread dot when the notice is solely that urgent item.
	const passiveNotice = notice > urgentNotice;
	return {
		focused:
			reply || notice > 0 || urgentNotice > 0 || asks > 0 || peerQuestion,
		peerQuestion,
		// A resting failure has its own danger glyph (including when wedged, where
		// the runtime is stopped rather than actively working). While live work or
		// a blocking decision owns the leading slot, keep the separate read dot too.
		unread:
			passiveNotice ||
			((reply || legacy) &&
				(!error || rowBusy(session) || isStoppedOnReader(session))),
		urgentNotice,
		wedged,
		error,
		asks,
		// Resolved asks lose their clock too. An ambient change to mtime is
		// never a reason to move a still-unread answer up the list.
		atMs: Math.max(
			0,
			human?.at_ms ?? 0,
			notice,
			urgentNotice,
			asks > 0 ? (session.ask_opened_at_ms ?? 0) : 0,
		),
	};
}

/**
 * The priority lane a row occupies in **Needs you**, or `null` when nothing
 * requires the reader's intervention right now:
 *
 *   - Lane `0`: blocking gate (`approval` / legacy `ask` / reachable remote `pending`)
 *   - Lane `1`: open queued ask (`asks_open > 0` / reachable remote `pending_queued`)
 *   - Lane `2`: unread `notify(priority="high")` (`agent_urgent_at_ms > 0`)
 *   - Lane `3`: direct unread error while not actively working and not wedged
 *
 * A `wedged` runtime failed its health check rather than producing an error, so
 * it stays where it belongs (`Running`, or `Pinned` when pinned) with its
 * "not answering" status instead of elevating into Needs you — unless an
 * independent queued ask (Lane 1) or high-priority notice (Lane 2) elevates it.
 *
 * Shared across the drawer (`arrangeSidebar` / `splitSidebarSections`) and Home
 * (`workListFor`) so the two surfaces never disagree about what Needs you means.
 */
export type NeedsYouLane = 0 | 1 | 2 | 3;

export function needsYouLane(session: SessionSummary): NeedsYouLane | null {
	if (isStoppedOnReader(session)) return 0;
	const attention = sidebarAttention(session);
	if (attention.asks > 0 || attention.peerQuestion) return 1;
	if (attention.urgentNotice > 0) return 2;
	if (attention.error && !rowBusy(session) && !attention.wedged) return 3;
	return null;
}

export function isNeedsYouSession(session: SessionSummary): boolean {
	return needsYouLane(session) !== null;
}

/** The event clock used to order rows newest-first within each Needs you lane. */
export function needsYouOrderMs(
	session: SessionSummary,
	lane: NeedsYouLane | null = needsYouLane(session),
): number | null {
	if (lane === null) return null;
	if (lane === 0) return runningOrderMs(session);
	if (lane === 1) {
		const askMs =
			!isRemoteRow(session) &&
			typeof session.ask_opened_at_ms === "number" &&
			Number.isFinite(session.ask_opened_at_ms) &&
			session.ask_opened_at_ms > 0
				? session.ask_opened_at_ms
				: null;
		return askMs ?? runningOrderMs(session);
	}
	if (lane === 2) {
		const urgentMs =
			!isRemoteRow(session) &&
			typeof session.agent_urgent_at_ms === "number" &&
			Number.isFinite(session.agent_urgent_at_ms) &&
			session.agent_urgent_at_ms > 0
				? session.agent_urgent_at_ms
				: null;
		return urgentMs ?? runningOrderMs(session);
	}
	const errorMs =
		!isRemoteRow(session) &&
		session.unseen &&
		typeof session.human_unread?.at_ms === "number" &&
		Number.isFinite(session.human_unread.at_ms) &&
		session.human_unread.at_ms > 0
			? session.human_unread.at_ms
			: null;
	return errorMs ?? runningOrderMs(session) ?? rowTimeMs(session, "active");
}

export function rowMark(session: SessionSummary): RowMark {
	if (isRemoteRow(session)) {
		/* The remote ladder, in the same precedence order as the local one: the
		 * gate outranks everything (a decision runs INSIDE a turn), then the two
		 * live words that are this list's Running. `wedged` takes the degraded
		 * mark, not the running one: `wedged` is the owner having STOPPED
		 * reporting, and the mark's job is to say what the reader needs to know —
		 * that row needs a person, not a spinner. `unseen`/`ended` cannot occur:
		 * this device holds no attention store or generation record for a peer's
		 * conversation, so their defaults read `false` and are not consulted. */
		if (remoteAttention(session) !== null) return "decision";
		if (rowBusy(session)) return "running";
		if (session.live_state === "wedged") return "degraded";
		return "idle";
	}
	if (isStoppedOnReader(session)) return "decision";
	if (rowBusy(session)) return "running";
	const attention = sidebarAttention(session);
	if (attention.unread || attention.error || attention.urgentNotice > 0)
		return "new";
	if (session.ended) return "ended";
	if (session.degraded || session.live_state === "wedged") return "degraded";
	return "idle";
}

/** The attention word a decision row carries. `pending_kind` is `"approval"`,
 *  `"ask"`, or empty, and the empty case still has to say something: the relay
 *  said something needs a decision and did not say which. A REMOTE row's gate
 *  is its `pending` word, mapped onto the same two words this surface already
 *  shows — only `approval` spells approval, and every other gate word is what
 *  the app spells "question" for the local ask gate. */
export function attentionWord(
	session: SessionSummary,
): "approval" | "question" {
	if (isRemoteRow(session)) {
		return remoteAttention(session) === "approval" ? "approval" : "question";
	}
	return session.pending_kind === "ask" ? "question" : "approval";
}

/**
 * The §1.4 badge number, off the frame-level `unread` block — or `null` for
 * every state where the number is not readable.
 *
 * The badge means "conversations with unread notifications" (ADR 0006 §1.4),
 * and the number is the MACHINE's own read (§1.1) — a conversation with three
 * unread completions counts once, and no client recomputes it from its own
 * list. This function therefore deliberately does NOT fall back to counting
 * `unseen` rows and does NOT return `0` for absence: an older relay omits the
 * block, and a degraded one withholds `count`, and both absences mean
 * **unknown** — the header shows no number rather than one the machine did
 * not give. (`0` — a readable count of zero — is a real answer and clears the
 * badge, which is what the caller's `> 0` check is for.)
 */
export function unreadBadgeCount(block: UnreadBlock | null): number | null {
	if (block === null || block.count === undefined) return null;
	return block.count;
}

/**
 * The stale line, or `null`.
 *
 * The cold-start rule (`docs/architecture.md` § Lifecycle) is that the last known
 * list keeps rendering while the stream reconnects, marked as old rather than
 * blanked. This is the marking: a sentence with the age in it, because "stale"
 * alone gives the reader no way to judge whether to wait or to act.
 */
export type StaleNoteInput = {
	stale: boolean;
	lastFrameAt: number | null;
	now?: number;
};

export function staleNote(input: StaleNoteInput): string | null {
	const age = stalePhrase(input);
	return age === null ? null : `Last updated ${age.phrase}.`;
}

/**
 * The same age, in a form that fits ONE line at the platform's largest text size.
 *
 * The stale line shares the degraded band with the banner, and the band is what
 * decides how many rows are complete: at 320 pt / 200 % a `body-sm` line is
 * 40.6 dp and the band has about 55 dp left under a capped banner, so this line
 * may occupy one line and no more (review round 6, M-B). Capping it there is not
 * enough by itself — a capped 22-character sentence paints `Last updated …` and
 * hides the age, which is the only thing this line carries, and hiding the
 * actionable part is the D29 defect in reverse (D3). So the narrow
 * configuration gets an age-only sentence that fits whole: one line holds about
 * twelve characters at that size.
 *
 * The connection pill directly above carries the long sentence as its message,
 * so the short form drops the verb and keeps the number. That pill is ONE line
 * (`singleLine`, so it cannot run past the drawer's edge — Sherman's "Not
 * answering" report, PR #258), and at 320 pt / 200 % the long sentence
 * tail-truncates there; its whole text stays the pill's accessible name. This
 * short line is therefore where the AGE is guaranteed visible at large text, and
 * it must keep fitting whole.
 */
export function staleShortNote(input: StaleNoteInput): string | null {
	const age = stalePhrase(input);
	if (age === null) return null;
	/* Branch on the structural flag, never on the rendered text: comparing with
	 * the string "just now" silently stops matching the moment the phrase is
	 * rendered in any other wording. */
	return `${age.justNow ? "Just now" : age.phrase}.`;
}

/**
 * How old the last frame is, as a phrase with no verb — `just now`, `30s ago`,
 * `5 min ago`, `3h ago`, `2d ago` — or `null` when nothing has ever been stale.
 *
 * The unit is the largest that keeps the phrase short, and that is what BOUNDS
 * the short sentence: a minutes-only form grew without limit, so a week-old list
 * read `10080 min ago.` — fourteen characters against the twelve one line holds
 * at 200 % — and the short form exists precisely to fit one line whole (review
 * round 2, R2-5).
 *
 * One phrase for both sentences, so the long form and the short form cannot
 * disagree about the age the reader is being told.
 */
type StaleAge = { justNow: boolean; phrase: string };

function stalePhrase(input: StaleNoteInput): StaleAge | null {
	if (!input.stale || input.lastFrameAt === null) return null;
	const now = input.now ?? Date.now();
	const seconds = Math.max(0, Math.round((now - input.lastFrameAt) / 1000));
	/* WHY ENGLISH, EXPLICITLY. Both callers wrap this phrase in English that is
	 * still unkeyed until slice O3-b keys it ("Last updated …." and the short
	 * form's "Just now." / trailing "."). A localized age inside those sentences
	 * read as mixed-script, mixed-direction text in `ur`, so the age is pinned to
	 * the English catalogue and both sentences stay wholly English, exactly as
	 * before O3-a. O3-b moves sentence and age to `t()` together.
	 *
	 * The mixed spacing (`12s ago`, `5 min ago`, `3h ago`) is this phrase's
	 * shipped register; each rung names the key family that renders it exactly. */
	const age = (phrase: string): StaleAge => ({ justNow: false, phrase });
	if (seconds < 5)
		return {
			justNow: true,
			phrase: renderFor("mobile.time.relative.just_now", {}, "en"),
		};
	if (seconds < 60)
		return age(
			renderFor(
				"mobile.time.relative.seconds_ago_compact",
				{ count: seconds },
				"en",
			),
		);
	const minutes = Math.round(seconds / 60);
	if (minutes < 60)
		return age(
			renderFor("mobile.time.relative.minutes_ago", { count: minutes }, "en"),
		);
	const hours = Math.round(minutes / 60);
	if (hours < 24)
		return age(
			renderFor(
				"mobile.time.relative.hours_ago_compact",
				{ count: hours },
				"en",
			),
		);
	return age(
		renderFor(
			"mobile.time.relative.days_ago_compact",
			{ count: Math.round(hours / 24) },
			"en",
		),
	);
}

/**
 * The list's own degradation, as a sentence (`degraded: ["sessions"]` /
 * `["attention"]`).
 *
 * A listing the relay could not fully walk is NOT "you have no conversations",
 * and a reader who sees a short list with no explanation will believe it is
 * complete. The two markers mean different things and say so separately.
 */
export function degradedNote(degraded: readonly string[]): string | null {
	if (degraded.length === 0) return null;
	if (degraded.includes("sessions") && degraded.includes("attention"))
		return "Some conversations could not be read just now, and this list may be incomplete.";
	if (degraded.includes("sessions"))
		return "Some conversations could not be read just now, so this list may be missing rows.";
	return "Recent activity could not be read, so the new markers may be out of date.";
}

/**
 * The same three facts, in sentences that survive the one configuration where the
 * long ones cannot be painted whole.
 *
 * At 320 pt with the platform text at 200 % the banner is capped at two lines —
 * about 52 characters — while the long sentences run 73 to 80, so the reader saw
 * `! Some conversations …` and nothing more: a warning with neither a cause nor a
 * consequence, at the one text size where it most needs to be spelled out
 * (design round 5, D29). Shortening the COPY is the honest fix and the cap is
 * what keeps the truncation: swapping in a complete sentence loses nothing to a
 * screen reader, whereas truncating the long one loses the second half of it
 * there too.
 *
 * Each variant keeps its long counterpart's distinction — rows missing, markers
 * stale, or both — so the three states remain three states in words. */
/**
 * The conversations panel's sections, and the row's relative time — the
 * desktop's own vocabulary and rules (`local-operator-ui` `chat-list-sections.ts`,
 * read at 854afeb7), adopted here because the panel IS the sessions list now.
 *
 *   UNREAD     outstanding queued asks, even during work, plus resting
 *              conversations with direct outcomes or notices.
 *   RUNNING    other live turns, jobs and gates. No time: a running
 *              row's time is "now", which says nothing.
 *   TODAY      last moved on this local calendar day. Calendar days rather than a
 *              rolling 24 h, because "today" is the word on screen: a
 *              conversation from 11 pm yesterday is not from today at 9 am,
 *              whatever the arithmetic says.
 *   YESTERDAY  the preceding local calendar day.
 *   THIS WEEK  the five local calendar days before yesterday.
 *   OLDER      everything else.
 *
 * PINNED outranks the binning — the app's existing rule (a pinned previous
 * conversation belongs with the pinned ones, or pinning appears to do nothing).
 *
 * **Nothing here re-sorts.** Bucketing is a `filter`: the order the reader sees
 * is decided BEFORE this call by the one arrangement (`sidebar-view.ts`
 * `arrangeRows`, the desktop's `pageOrder`), which reads the same clock this
 * function bins by — so a row's bin, its label and its position are three
 * readings of one clock, and a section cannot draw a row its label contradicts.
 *
 * WHICH CLOCK is the reader's `basis` (TestFlight 906, 2026-11-13: the drawer
 * must order the way the desktop does). The desktop's default is `active` —
 * the catalogue's `mtime`, its `updated_at` — and `created` is the birth
 * (`created_at`, falling back to `mtime` on a relay that predates it; a REMOTE
 * row's two clocks are the same number, the peer's `started` claim). Until
 * 2026-11-13 this panel binned by birth only, which is why a conversation used
 * a minute ago could sit under "Older". A clock of `<= 0` is the relay's NO
 * CLAIM — an old-build peer's non-number birth stamp arrives as `0.0` — and
 * such a row bins as Older with NO label (`relativeTimeFor`) and sorts after
 * every row with a clock; never as a 1970 date (the desktop sidebar's rule,
 * `local-operator-ui` #903).
 *
 * THIS WEEK is the desktop's calendar rule (`chat-list-sections.ts`
 * `sectionOf`): on or after local midnight six days before today. A rolling
 * "under seven days" disagreed with it for rows late on the seventh evening.
 */
export type SidebarSections = {
	needs_you: SessionSummary[];
	pinned: SessionSummary[];
	unread: SessionSummary[];
	running: SessionSummary[];
	today: SessionSummary[];
	yesterday: SessionSummary[];
	week: SessionSummary[];
	older: SessionSummary[];
};

/** A row's time in epoch MILLISECONDS on the reader's `basis` — `active` reads
 *  the activity clock (`mtime`), `created` the birth (`created_at`, else `mtime`
 *  on a relay that predates it) — or `null` when the row carries NO usable clock.
 *
 * `null` is a REAL reading here, not an error: a stamp `<= 0` is the relay's
 * no-claim (a non-number birth stamp — an old-build peer's — is read as `0.0`
 * at the relay's own boundary), and no surface may render a no-claim as an
 * ancient date. The row paints no label and the arrangement places it after
 * every row that has a clock. */
export function rowTimeMs(
	session: SessionSummary,
	basis: SidebarBasis = "active",
): number | null {
	const stamp =
		basis === "created" ? (session.created_at ?? session.mtime) : session.mtime;
	return typeof stamp === "number" && Number.isFinite(stamp) && stamp > 0
		? stamp * 1000
		: null;
}

/**
 * The instant a RUNNING row orders by, in ms, or `null`. The desktop's
 * `runningOrderMs` chain (`chat-list-sections.ts`): the person's last message
 * (`last_user_at`, v0.102.5+) × 1000, else the row's birth, else `null`.
 * Neither clock moves when the assistant replies, so a response streaming into
 * a running conversation never reshuffles the Running section under the
 * reader's thumb; only the person speaking lifts it.
 *
 * A non-finite or `<= 0` `last_user_at` is "no claim" (the desktop's same
 * refusal), never 1970. `created_at` ONLY as the fallback — not
 * `rowTimeMs(…, "created")`, whose older-relay fallback is `mtime`, the very
 * clock a streamed reply moves (review round 1 on #255, M3). A relay with
 * neither gives `null`, so the row sorts last in its lane by arrival.
 */
export function runningOrderMs(session: SessionSummary): number | null {
	const isClaim = (value: unknown): value is number =>
		typeof value === "number" && Number.isFinite(value) && value > 0;
	if (isClaim(session.last_user_at)) return session.last_user_at * 1000;
	return isClaim(session.created_at) ? session.created_at * 1000 : null;
}

/**
 * Passive unread lane: when `Needs you` is shown, `Unread` holds resting
 * non-error completions and normal notices only (gates, asks, urgent notices,
 * and resting errors live in `Needs you`). When `Needs you` is hidden,
 * open asks, urgent notices, and resting errors demote cleanly back into
 * `Unread` (with asks leading lane 0) so hiding the section never hides rows.
 */
export function unreadLane(
	session: SessionSummary,
	showNeedsYou = true,
): 0 | 1 | null {
	const attention = sidebarAttention(session);
	if (showNeedsYou) {
		if (needsYouLane(session) !== null) return null;
		if (rowIsRunning(session)) return null;
		return attention.focused ? 1 : null;
	}
	if (isStoppedOnReader(session)) return null;
	if (attention.asks > 0 || attention.peerQuestion) return 0;
	return (attention.focused || attention.error) && !rowIsRunning(session)
		? 1
		: null;
}

/** Active uses the last attention event, not a later automated turn. On
 * older relays an open question may lack a timestamp; the same stable fallback
 * as Running is preferable to promoting it on every transcript write. */
export function orderKeyMs(
	session: SessionSummary,
	basis: SidebarBasis,
	inUnread = false,
): number | null {
	if (!inUnread && rowIsRunning(session)) return runningOrderMs(session);
	const attention = sidebarAttention(session);
	if (basis === "active" && attention.focused)
		return attention.atMs || runningOrderMs(session);
	return rowTimeMs(session, basis);
}

/** Each boundary is local midnight, even across a 23- or 25-hour day. */
const startOfDayMs = (date: Date, daysAgo: number): number =>
	new Date(
		date.getFullYear(),
		date.getMonth(),
		date.getDate() - daysAgo,
	).getTime();

export function splitSidebarSections(
	sessions: readonly SessionSummary[],
	now: number = Date.now(),
	basis: SidebarBasis = "active",
	showUnread = true,
	showNeedsYou = true,
): SidebarSections {
	const out: SidebarSections = {
		needs_you: [],
		pinned: [],
		unread: [],
		running: [],
		today: [],
		yesterday: [],
		week: [],
		older: [],
	};
	const date = new Date(now);
	const today = startOfDayMs(date, 0);
	const yesterday = startOfDayMs(date, 1);
	const week = startOfDayMs(date, 6);
	for (const session of sessions) {
		// Hiding Needs you disables elevation, never access to the row: pinned
		// rows return to Pinned, gates to Running, asks/urgent/errors to
		// Unread or time buckets.
		if (showNeedsYou && needsYouLane(session) !== null) {
			out.needs_you.push(session);
			continue;
		}
		if (session.pinned) {
			out.pinned.push(session);
			continue;
		}
		// Hiding Unread disables promotion, not access to the row.
		if (showUnread && unreadLane(session, showNeedsYou) !== null) {
			out.unread.push(session);
			continue;
		}
		if (rowIsRunning(session)) {
			out.running.push(session);
			continue;
		}
		const at = rowTimeMs(session, basis);
		if (at !== null && at >= today) out.today.push(session);
		else if (at !== null && at >= yesterday) out.yesterday.push(session);
		else if (at !== null && at >= week) out.week.push(session);
		else out.older.push(session);
	}
	return out;
}

/**
 * The row's trailing relative time — `now`, `5 min`, `3h`, `2d` — the companion
 * of the sections above. Without it a time-based section is illegible: the
 * section says WHEN, the row must say how long ago.
 *
 * Minutes are spelled `min` (the spec's own examples). Weeks and years fold the
 * same way the desktop's `relativeTime` does, so a long-cold row stays short.
 *
 * `null` for a row the panel paints no time on — a running row (see the section
 * comment above), or a row whose clock is a NO CLAIM (`rowTimeMs`). The rule
 * lives HERE, not at the render site, so the row and the section cannot disagree
 * about which rows carry a time.
 */
export function relativeTimeFor(
	session: SessionSummary,
	now: number = Date.now(),
	basis: SidebarBasis = "active",
): string | null {
	if (rowIsRunning(session)) return null;
	const at = orderKeyMs(session, basis);
	if (at === null) return null;
	const minutes = Math.floor(Math.max(0, now - at) / 60_000);
	if (minutes < 1) return t("mobile.time.relative.now");
	if (minutes < 60)
		return t("mobile.time.short.minutes_spaced", { count: minutes });
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return t("mobile.time.short.hours", { count: hours });
	const days = Math.floor(hours / 24);
	if (days < 7) return t("mobile.time.short.days", { count: days });
	const weeks = Math.floor(days / 7);
	if (days < 365) return t("mobile.time.short.weeks", { count: weeks });
	return t("mobile.time.short.years", { count: Math.floor(days / 365) });
}

export function degradedShortNote(degraded: readonly string[]): string {
	if (degraded.includes("sessions") && degraded.includes("attention"))
		return "This list may be incomplete.";
	if (degraded.includes("sessions")) return "Some rows may be missing.";
	return "New markers may be stale.";
}

/**
 * A remote row's device label: the owner's name, else the id's TAIL — the
 * desktop's own `deviceLabel` rule, adopted so one device is never spelled two
 * ways across two clients.
 *
 * The tail rather than the id whole because a 34-character hash does not fit a
 * row and says nothing a person recognises; the tail still tells two unnamed
 * devices apart. "another device" is the honest last resort when the transport
 * named neither — never an empty string on a line the reader must understand.
 *
 * Both fallbacks are catalogue keys, not literals, because the label lands
 * INSIDE translated sentences ("On {device}", "Can't reach {device}", the
 * header's owner subtitle and health copy): an English fragment there broke
 * every other locale's sentence (PR #365 design D4). The name itself is the
 * reader's own and is never translated. Called at render time, so a caller
 * that memoizes the result must list the language frame as a dependency.
 */
export function remoteDeviceLabel(
	session: Pick<SessionSummary, "owner_device" | "owner_device_name">,
): string {
	const name = session.owner_device_name?.trim();
	if (name) return name;
	const id = session.owner_device?.trim() ?? "";
	return id.length > 0
		? t("mobile.remote_sessions.device_label.id_tail", { tail: id.slice(-6) })
		: t("mobile.remote_sessions.device_label.unknown");
}

/** One peer the loaded list reveals: the device id a move can name, and the
 *  label to show for it. */
export type VisiblePeer = { deviceId: string; label: string };

/**
 * The devices the sessions payload ITSELF reveals, in first-seen order.
 *
 * This is the whole destination catalogue the phone has today: a device appears
 * when it owns at least one visible session, and disappears when it owns none.
 * That is a named GAP, not the design — a full peer picker needs the network's
 * own device listing (the desktop's peers route, `lop network peers`) served to
 * this plane; until that route exists, offering exactly the devices whose rows
 * the reader can see is the honest scope. A device the transport did not give
 * an id for cannot be a destination (the move takes an id or `"local"`), so
 * such rows contribute no entry rather than a dead one.
 */
export function visiblePeers(
	sessions: readonly SessionSummary[],
): VisiblePeer[] {
	const out: VisiblePeer[] = [];
	const seen = new Set<string>();
	for (const session of sessions) {
		if (!isRemoteRow(session)) continue;
		const deviceId = session.owner_device?.trim() ?? "";
		if (deviceId.length === 0 || seen.has(deviceId)) continue;
		seen.add(deviceId);
		out.push({ deviceId, label: remoteDeviceLabel(session) });
	}
	return out;
}

/**
 * The inbox badge's number, or `null` when the relay did not say.
 *
 * The SAME rule as `unreadBadgeCount`, applied to a different store: the number
 * is the machine's own read of the inbox (`notifications.unread_count` on the
 * list frame, contract §5.4), never a count this client derives from the rows it
 * happens to hold. `null` — an older relay, or a frame that has not carried the
 * block yet — draws NO number rather than a zero: absence is unknown, and a zero
 * is a real answer that clears the badge.
 */
export function inboxBadgeCount(
	block: NotificationsBlock | null,
): number | null {
	if (block === null) return null;
	/* ONE FORMULA ON EVERY SURFACE (D16): the badge is the unread updates PLUS the
	 * unread open asks — a priority ask is exactly what must not be undercounted.
	 * The core publishes the split (`items.counts`: `waiting_unread_count`), the
	 * desktop and TUI sum it, and the phone summing only `unread_count` read 6
	 * where they read 7 (NC7).
	 *
	 * UNKNOWN STAYS UNKNOWN: a block the relay could not read arrives as `{}` (or
	 * with the field absent on an older relay), and the answer is `null` — no
	 * numeral — never a zero the reader would trust (T6/NC5). */
	if (block.unread_count === undefined) return null;
	return block.unread_count + (block.waiting_unread_count ?? 0);
}
