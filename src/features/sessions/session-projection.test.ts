import { afterEach, describe, expect, it } from "vitest";

import type { SessionSummary } from "@/contracts";
import {
	attentionWord,
	degradedNote,
	degradedShortNote,
	isNeedsYouSession,
	isRemoteRow,
	isStoppedOnReader,
	needsYouLane,
	needsYouOrderMs,
	relativeTimeFor,
	remoteAttention,
	remoteDeviceLabel,
	rowBusy,
	rowIsRunning,
	rowMark,
	sidebarAttention,
	splitSidebarSections,
	staleNote,
	staleShortNote,
	unreadBadgeCount,
	visiblePeers,
} from "@/features/sessions/session-projection";
import { renderFor, resetLocaleSource, setLocaleSource } from "@/i18n";
import enRemote from "@/i18n/catalogues/en/mobile.remote_sessions.json";
import frRemote from "@/i18n/catalogues/fr/mobile.remote_sessions.json";
import urRemote from "@/i18n/catalogues/ur/mobile.remote_sessions.json";

/**
 * The list's decisions, where a decision is not observable from a rendered frame.
 *
 * The screen itself is proved end to end against the mock relay (the capture
 * matrix's populated/streaming/degraded/ended states), so nothing here renders a
 * component or asserts markup. What is left is the precedence a reviewer argues
 * with, the grouping rule, and the two sentences that must not say the wrong
 * thing about a list that is old or incomplete.
 */

/** A session with every field defaulted, so each case states only what it means. */
function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
	return {
		session_id: "abc12345678",
		section: "active",
		pinned: false,
		conversation_name: "a conversation",
		cwd: "/home/me/projects/app",
		model_label: "opus",
		streaming: false,
		needs_attention: false,
		unseen: false,
		pending_kind: "",
		leaving: "",
		updating: "",
		subagents_running: 0,
		subagents_queued: 0,
		todos_open: 0,
		mtime: 0,
		completion_kind: "",
		...overrides,
	};
}

/** A REMOTE row (another device's conversation), with only its own fields set:
 *  the local-only fields are ABSENT on the wire — the boundary's defaults fill
 *  them, and these cases exist to prove nothing reads those defaults. */
function remoteSession(
	overrides: Partial<SessionSummary> = {},
): SessionSummary {
	return session({
		locality: "remote",
		owner_device: "d_peer000001",
		owner_device_name: "Studio mini",
		reachable: true,
		live_state: "",
		pending: null,
		...overrides,
	});
}

describe("rowMark", () => {
	it("picks the mark by the flow's precedence, first match wins", () => {
		// The case the whole ranking exists for is the first row: an approval gate
		// runs INSIDE a turn, so the loudest row in the list arrives carrying both
		// `needs_attention` and `streaming`, and ranking streaming first would swap
		// the danger mark for a neutral one on exactly that row.
		const cases: Array<[Partial<SessionSummary>, string]> = [
			[{ needs_attention: true, streaming: true, unseen: true }, "decision"],
			[{ streaming: true, unseen: true, ended: true }, "running"],
			[{ unseen: true, ended: true, degraded: true }, "new"],
			[{ ended: true, degraded: true }, "ended"],
			[{ degraded: true }, "degraded"],
			[{}, "idle"],
		];
		for (const [flags, expected] of cases) {
			expect(rowMark(session(flags))).toBe(expected);
		}
	});

	it("treats an absent health receipt exactly like false", () => {
		// Both receipts are optional on the wire: an older relay omits them and
		// absence reads as false, so a plain session must not render as ended.
		expect(rowMark(session({ ended: undefined, degraded: undefined }))).toBe(
			"idle",
		);
	});
});

describe("independent sidebar marks", () => {
	const direct = {
		unseen: true,
		human_unread: {
			sequence: 4,
			at_ms: 42000,
			completion_token: "direct",
			anchor_id: "entry",
			kind: "complete",
		},
	} as const;
	it("trusts the explicit idle verdict for a queued mirror without weakening real gates", () => {
		const mirror = session({
			needs_attention: true,
			pending_kind: "ask",
			asks_open: 2,
			running: false,
		});
		expect(isStoppedOnReader(mirror)).toBe(false);
		expect(rowMark(mirror)).toBe("idle");
		expect(rowIsRunning(mirror)).toBe(false);
		expect(sidebarAttention(mirror)).toMatchObject({
			focused: true,
			asks: 2,
			unread: false,
		});
		expect(rowMark({ ...mirror, running: true })).toBe("running");
		expect(rowMark({ ...mirror, running: undefined })).toBe("idle");
		for (const gate of [
			{ ...mirror, pending_kind: "approval" as const },
			{ ...mirror, asks_open: undefined },
		]) {
			expect(rowMark(gate)).toBe("decision");
			expect(rowIsRunning(gate)).toBe(true);
		}
	});
	it("keeps the read dot and ask count beside pins, busy work and approvals", () => {
		for (const extra of [
			{ pinned: true, running: true },
			{ streaming: true },
			{ background_work: true },
			{ subagents_queued: 1 },
			{ needs_attention: true },
		]) {
			const item = session({ ...direct, ...extra, asks_open: 2 });
			expect(sidebarAttention(item)).toMatchObject({ unread: true, asks: 2 });
			expect(rowMark(item)).toBe(item.needs_attention ? "decision" : "running");
		}
		const error = session({
			...direct,
			human_unread: { ...direct.human_unread, kind: "error" },
		});
		expect(sidebarAttention(error)).toMatchObject({
			focused: true,
			error: true,
		});
		expect(sidebarAttention({ ...error, running: true }).unread).toBe(true);
		expect(
			sidebarAttention({
				...error,
				needs_attention: true,
				pending_kind: "approval",
			}).unread,
		).toBe(true);
		// A local wedged+error row is stopped (not actively busy or at a blocking
		// gate), so its danger glyph owns the row without a spurious unread dot (`m1`).
		expect(
			sidebarAttention({ ...error, live_state: "wedged", running: true }),
		).toMatchObject({
			error: true,
			wedged: true,
			unread: false,
		});
		expect(
			sidebarAttention(session({ agent_unread_at_ms: 2, running: true }))
				.unread,
		).toBe(true);
	});
	it("treats a peer queue as a question only, with no local read or timestamp", () => {
		const peer = remoteSession({
			pending_queued: true,
			...direct,
			asks_open: 5,
			ask_opened_at_ms: 23,
		});
		expect(sidebarAttention(peer)).toEqual({
			focused: true,
			peerQuestion: true,
			unread: false,
			urgentNotice: 0,
			wedged: false,
			error: false,
			asks: 0,
			atMs: 0,
		});
		expect(rowMark(peer)).toBe("idle");
		expect(rowMark({ ...peer, running: true })).toBe("running");
		expect(rowMark({ ...peer, pending: "approval" })).toBe("decision");
	});
	it("does not invent attention from stale, remote, negative or routine activity", () => {
		for (const item of [
			session({ ...direct, unseen: false }),
			session({ unseen: true, human_unread: null, completion_kind: "error" }),
			session({
				asks_open: -1,
				ask_opened_at_ms: 500,
				agent_unread_at_ms: -3,
				agent_urgent_at_ms: -5,
			}),
			remoteSession({
				...direct,
				agent_unread_at_ms: 10,
				agent_urgent_at_ms: 10,
				asks_open: 4,
			}),
			remoteSession({ pending_queued: true, reachable: false }),
			remoteSession({ pending_queued: true, pending: "approval" }),
			remoteSession({ live_state: "wedged", reachable: false }),
			session({ pending_queued: true }),
		]) {
			expect(sidebarAttention(item)).toEqual({
				focused: false,
				peerQuestion: false,
				unread: false,
				urgentNotice: 0,
				wedged: false,
				error: false,
				asks: 0,
				atMs: 0,
			});
		}
		expect(
			rowIsRunning(
				remoteSession({
					reachable: false,
					live_state: "busy",
					pending: "approval",
					running: true,
				}),
			),
		).toBe(false);
		expect(
			rowIsRunning(session({ degraded: true, subagents_running: 2 })),
		).toBe(false);
		expect(rowIsRunning(session({ running: false, subagents_queued: 2 }))).toBe(
			false,
		);
	});
});

describe("needsYouLane", () => {
	const directError = {
		unseen: true,
		human_unread: {
			sequence: 7,
			at_ms: 70_000,
			completion_token: "err-tok",
			anchor_id: "e7",
			kind: "error",
		},
	} as const;

	it("classifies all 4 lanes in strict priority order (0..3) and returns null for passive/idle rows", () => {
		// Lane 0: blocking gates (local approval, legacy ask, reachable remote pending)
		expect(
			needsYouLane(
				session({
					needs_attention: true,
					pending_kind: "approval",
					asks_open: 2,
					agent_urgent_at_ms: 99,
				}),
			),
		).toBe(0);
		expect(
			needsYouLane(
				session({
					needs_attention: true,
					pending_kind: "ask",
					asks_open: undefined,
				}),
			),
		).toBe(0);
		expect(needsYouLane(remoteSession({ pending: "approval" }))).toBe(0);

		// Lane 1: open queued ask (local mirror does NOT claim Lane 0; reachable remote pending_queued)
		expect(
			needsYouLane(
				session({
					needs_attention: true,
					pending_kind: "ask",
					asks_open: 2,
					agent_urgent_at_ms: 99,
				}),
			),
		).toBe(1);
		expect(needsYouLane(remoteSession({ pending_queued: true }))).toBe(1);

		// Lane 2: unread notify(priority="high") even while streaming/busy
		expect(
			needsYouLane(session({ agent_urgent_at_ms: 500, streaming: true })),
		).toBe(2);

		// Lane 3: resting direct/legacy unread error (not busy, not wedged)
		expect(needsYouLane(session(directError))).toBe(3);
		expect(
			needsYouLane(
				session({
					unseen: true,
					human_unread: undefined,
					completion_kind: "error",
				}),
			),
		).toBe(3);

		// Excluded from Needs you:
		// - wedged runtimes (health-check failure, not an error — stay in Running or Pinned)
		const localWedged = session({ live_state: "wedged", running: true });
		expect(needsYouLane(localWedged)).toBeNull();
		expect(rowIsRunning(localWedged)).toBe(true);
		expect(rowBusy(localWedged)).toBe(false);
		const remoteWedged = remoteSession({ live_state: "wedged" });
		expect(needsYouLane(remoteWedged)).toBeNull();
		expect(rowIsRunning(remoteWedged)).toBe(true);
		expect(rowBusy(remoteWedged)).toBe(false);
		// - wedged + stale direct unread error stays out of Needs you
		expect(
			needsYouLane(session({ ...directError, live_state: "wedged" })),
		).toBeNull();
		// - wedged + stale blocking gate (a wedged owner cannot serve a parked gate)
		const localWedgedGate = session({
			live_state: "wedged",
			needs_attention: true,
			pending_kind: "approval",
		});
		expect(isStoppedOnReader(localWedgedGate)).toBe(false);
		expect(needsYouLane(localWedgedGate)).toBeNull();
		expect(rowMark(localWedgedGate)).toBe("degraded");
		const remoteWedgedGate = remoteSession({
			live_state: "wedged",
			pending: "approval",
		});
		expect(remoteAttention(remoteWedgedGate)).toBeNull();
		expect(isStoppedOnReader(remoteWedgedGate)).toBe(false);
		expect(needsYouLane(remoteWedgedGate)).toBeNull();
		expect(rowMark(remoteWedgedGate)).toBe("degraded");
		// - wedged + independent open queued ask STILL elevates into Lane 1
		expect(needsYouLane(session({ live_state: "wedged", asks_open: 2 }))).toBe(
			1,
		);
		expect(
			needsYouLane(
				remoteSession({ live_state: "wedged", pending_queued: true }),
			),
		).toBe(1);
		expect(
			needsYouLane(
				remoteSession({
					live_state: "wedged",
					pending: "approval",
					pending_queued: true,
				}),
			),
		).toBe(1);
		// - resumed/busy error (Running owns it until settled)
		expect(
			needsYouLane(session({ ...directError, streaming: true })),
		).toBeNull();
		expect(needsYouLane(session({ ...directError, running: true }))).toBeNull();
		// - ambient/background error (human_unread: null)
		expect(
			needsYouLane(
				session({
					unseen: true,
					human_unread: null,
					completion_kind: "error",
				}),
			),
		).toBeNull();
		// - passive unread completion or normal notice
		expect(
			needsYouLane(
				session({
					unseen: true,
					human_unread: { ...directError.human_unread, kind: "complete" },
					agent_unread_at_ms: 99,
				}),
			),
		).toBeNull();
		// - unreachable remote gates/asks/wedged
		expect(
			isNeedsYouSession(
				remoteSession({
					reachable: false,
					pending: "approval",
					pending_queued: true,
					live_state: "wedged",
				}),
			),
		).toBe(false);
	});

	it("computes lane-specific event clocks via needsYouOrderMs", () => {
		expect(
			needsYouOrderMs(
				session({
					needs_attention: true,
					last_user_at: 100,
					created_at: 50,
				}),
			),
		).toBe(100_000);
		expect(
			needsYouOrderMs(
				session({
					asks_open: 1,
					ask_opened_at_ms: 88_000,
					created_at: 50,
				}),
			),
		).toBe(88_000);
		expect(
			needsYouOrderMs(
				session({
					agent_urgent_at_ms: 99_000,
					created_at: 50,
				}),
			),
		).toBe(99_000);
		expect(needsYouOrderMs(session(directError))).toBe(70_000);
		expect(
			needsYouOrderMs(
				session({
					live_state: "wedged",
					last_user_at: 40,
					...directError,
				}),
			),
		).toBeNull();
	});
});

describe("attentionWord", () => {
	it("names an ask a question, and defaults an unlabelled decision to approval", () => {
		expect(attentionWord(session({ pending_kind: "ask" }))).toBe("question");
		// `pending_kind` is "" when a relay reports a decision without saying which;
		// the row still has to carry a word rather than an empty slot.
		expect(attentionWord(session({ pending_kind: "" }))).toBe("approval");
	});
});

describe("unreadBadgeCount", () => {
	it("reads the machine's own count off the block", () => {
		// One number, one source: whatever the machine read (a conversation with
		// three unread completions counts once) is what the badge shows.
		expect(
			unreadBadgeCount({ count: 2, revision: [3, 2, 0], degraded: [] }),
		).toBe(2);
	});

	it("distinguishes a readable zero from unknown", () => {
		// `0` is a real answer (it clears the badge); a missing block and a missing
		// `count` are both UNKNOWN, and unknown must never render as 0.
		expect(
			unreadBadgeCount({ count: 0, revision: [2, 2, 0], degraded: [] }),
		).toBe(0);
		expect(unreadBadgeCount(null)).toBeNull();
		expect(
			unreadBadgeCount({ revision: [2, 0, 0], degraded: ["attention"] }),
		).toBeNull();
	});
});

/** Local noon on a fixed calendar day, so the section boundaries are asserted in
 *  the reader's own timezone rather than in UTC. */
const NOON = new Date(2026, 9, 3, 12, 0, 0, 0).getTime(); // 2026-10-03 12:00 local
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS_T = 24 * HOUR_MS;

describe("splitSidebarSections", () => {
	it("groups without re-sorting; pinned outranks, running outranks the time bins", () => {
		// The relay sorts rows so the phone, the TUI and the desktop agree; a client
		// that re-ordered them would be a fourth opinion. A pinned CONVERSATION
		// belongs with the pinned ones, or pinning an old session appears to do
		// nothing at all — and a running row is Running even at 10 days old, because
		// "what is working right now" is the question that section answers.
		const sections = splitSidebarSections(
			[
				session({ session_id: "1", mtime: NOON / 1000 - 60 }),
				session({
					session_id: "2",
					pinned: true,
					mtime: NOON / 1000 - (30 * DAY_MS_T) / 1000,
				}),
				session({
					session_id: "3",
					streaming: true,
					mtime: NOON / 1000 - (30 * DAY_MS_T) / 1000,
				}),
				session({
					session_id: "4",
					needs_attention: true,
					mtime: NOON / 1000 - (9 * DAY_MS_T) / 1000,
				}),
				session({
					session_id: "5",
					mtime: NOON / 1000 - (3 * DAY_MS_T) / 1000,
				}),
				session({
					session_id: "6",
					mtime: NOON / 1000 - (40 * DAY_MS_T) / 1000,
				}),
			],
			NOON,
		);
		expect(sections.needs_you.map((s) => s.session_id)).toEqual(["4"]);
		expect(sections.pinned.map((s) => s.session_id)).toEqual(["2"]);
		expect(sections.running.map((s) => s.session_id)).toEqual(["3"]);
		expect(sections.today.map((s) => s.session_id)).toEqual(["1"]);
		expect(sections.week.map((s) => s.session_id)).toEqual(["5"]);
		expect(sections.older.map((s) => s.session_id)).toEqual(["6"]);
	});

	it("reads calendar days, so last night is not today", () => {
		// "Today" is the word on screen: a conversation from 11 pm yesterday is not
		// from today at 9 am, whatever a rolling 24 h says.
		const sections = splitSidebarSections(
			[
				session({
					session_id: "late",
					mtime: NOON / 1000 - (15 * HOUR_MS) / 1000,
				}),
				session({
					session_id: "early",
					mtime: NOON / 1000 - (3 * HOUR_MS) / 1000,
				}),
			],
			NOON,
		);
		expect(sections.today.map((s) => s.session_id)).toEqual(["early"]);
		expect(sections.yesterday.map((s) => s.session_id)).toEqual(["late"]);
	});

	it("bins by the reader's clock: `mtime` by default, `created_at` on Created", () => {
		// TestFlight 906: the desktop's default basis is LAST ACTIVE (`mtime`),
		// so a conversation born 6 days ago but last touched 90 days ago is Older
		// by default — and This week only when the reader picks Created, where
		// `created_at` is read before `mtime` (older relays omit it).
		const sixDays = session({
			session_id: "six",
			mtime: NOON / 1000 - (90 * DAY_MS_T) / 1000,
			created_at: NOON / 1000 - (6 * DAY_MS_T) / 1000,
		});
		const sevenDays = session({
			session_id: "seven",
			mtime: NOON / 1000 - (7 * DAY_MS_T) / 1000,
		});
		const active = splitSidebarSections([sixDays, sevenDays], NOON);
		expect(active.week).toEqual([]);
		expect(active.older.map((s) => s.session_id)).toEqual(["six", "seven"]);
		const created = splitSidebarSections([sixDays, sevenDays], NOON, "created");
		expect(created.week.map((s) => s.session_id)).toEqual(["six"]);
		expect(created.older.map((s) => s.session_id)).toEqual(["seven"]);
		expect(relativeTimeFor(sixDays, NOON)).toBe("12w");
		expect(relativeTimeFor(sixDays, NOON, "created")).toBe("6d");
	});
});

describe("relativeTimeFor", () => {
	it("labels the same clock that ordered the unread row, never a later automated turn", () => {
		const item = session({
			mtime: NOON / 1000,
			agent_unread_at_ms: NOON - 3 * HOUR_MS,
			created_at: (NOON - 5 * DAY_MS_T) / 1000,
		});
		expect(relativeTimeFor(item, NOON)).toBe("3h");
		expect(relativeTimeFor(item, NOON, "created")).toBe("5d");
		expect(
			relativeTimeFor(session({ mtime: NOON / 1000, asks_open: 1 }), NOON),
		).toBeNull();
	});

	it("spells the units the panel's rows use, and none for a running row", () => {
		// The section says WHEN; the row must say how long ago. Minutes are spelled
		// `min` (the spec's examples), and a running row carries no time at all —
		// "now" is all a running row's time could say, and the section already does.
		const at = (ms: number) => session({ mtime: NOON / 1000 - ms / 1000 });
		expect(relativeTimeFor(at(30 * 1000), NOON)).toBe("now");
		expect(relativeTimeFor(at(5 * MINUTE_MS), NOON)).toBe("5 min");
		expect(relativeTimeFor(at(59 * MINUTE_MS), NOON)).toBe("59 min");
		expect(relativeTimeFor(at(3 * HOUR_MS), NOON)).toBe("3h");
		expect(relativeTimeFor(at(2 * DAY_MS_T), NOON)).toBe("2d");
		expect(relativeTimeFor(at(10 * DAY_MS_T), NOON)).toBe("1w");
		expect(relativeTimeFor(at(400 * DAY_MS_T), NOON)).toBe("1y");
		expect(
			relativeTimeFor(session({ mtime: NOON / 1000, streaming: true }), NOON),
		).toBeNull();
		expect(
			relativeTimeFor(
				session({ mtime: NOON / 1000, needs_attention: true }),
				NOON,
			),
		).toBeNull();
	});
});

describe("staleNote", () => {
	it("carries the age, and says nothing when there is nothing to be stale about", () => {
		// The cold-start rule: the last known list keeps rendering while the stream
		// reconnects, marked as old. "Stale" alone gives a reader no way to judge
		// whether to wait, and a list no frame has ever reached is not stale — it is
		// empty, which is a different screen.
		expect(
			staleNote({ stale: false, lastFrameAt: 1_000, now: 2_000 }),
		).toBeNull();
		expect(
			staleNote({ stale: true, lastFrameAt: null, now: 2_000 }),
		).toBeNull();
		expect(staleNote({ stale: true, lastFrameAt: 1_000, now: 31_000 })).toBe(
			"Last updated 30s ago.",
		);
		expect(
			staleNote({ stale: true, lastFrameAt: 1_000, now: 1_000 + 5 * 60_000 }),
		).toBe("Last updated 5 min ago.");
	});
});

describe("degradedNote", () => {
	it("says which kind of degradation it is", () => {
		// `sessions` means rows may be MISSING and `attention` means the new markers
		// may be out of date. A reader who sees a short list with no explanation will
		// believe it is complete.
		expect(degradedNote([])).toBeNull();
		expect(degradedNote(["sessions"])).toContain("missing rows");
		expect(degradedNote(["attention"])).toContain("out of date");
		expect(degradedNote(["sessions", "attention"])).toContain("incomplete");
	});
});

/**
 * The two short forms, which exist because of a measured line budget rather than
 * for style: at 320 pt with the platform text at 200 % the degraded banner is
 * capped at two lines (about 52 characters) and the stale line beside it at one
 * (about twelve), and the long sentences run 22 to 80. What must hold is that
 * the SHORT form is complete in its own right — the reader gets the whole
 * sentence, not a truncation of it — and that the two forms of one fact never
 * disagree.
 */
describe("the narrow-configuration short forms", () => {
	/** The characters one `body-sm` line holds at 200 % in a 232 dp column,
	 *  MEASURED rather than assumed: the banner's own first line broke after
	 *  `Some rows may be` (16 characters) and the 24-character refusal detail took
	 *  two lines, so a line holds at least 16 and fewer than 25. */
	const LINE_CHARS = 16;
	/** Where the one-line bound is asserted: four characters under the measurement
	 *  above, because a bound that sits exactly on a measurement has no margin for
	 *  a different glyph mix (review round 2, R2-5). */
	const STALE_CHARS = 12;

	it("keeps every degraded kind distinguishable, and inside its two lines", () => {
		expect(degradedShortNote(["sessions"])).toContain("missing");
		expect(degradedShortNote(["attention"])).toContain("stale");
		expect(degradedShortNote(["sessions", "attention"])).toContain(
			"incomplete",
		);
		for (const degraded of [
			["sessions"],
			["attention"],
			["sessions", "attention"],
		]) {
			expect(degradedShortNote(degraded).length).toBeLessThanOrEqual(
				LINE_CHARS * 2,
			);
		}
	});

	it("carries the age in a form one line can hold", () => {
		// The long form is `Last updated 30s ago.` — 22 characters, which one line
		// truncates to `Last updated …` and so hides the only fact this line carries
		// (review round 1, D3).
		expect(staleShortNote({ stale: false, lastFrameAt: 1_000 })).toBeNull();
		expect(staleShortNote({ stale: true, lastFrameAt: null })).toBeNull();
		expect(
			staleShortNote({ stale: true, lastFrameAt: 1_000, now: 2_000 }),
		).toBe("Just now.");
		expect(
			staleShortNote({ stale: true, lastFrameAt: 1_000, now: 31_000 }),
		).toBe("30s ago.");
		expect(
			staleShortNote({
				stale: true,
				lastFrameAt: 1_000,
				now: 1_000 + 5 * 60_000,
			}),
		).toBe("5 min ago.");
	});

	it("stays inside one line at every age a list can be", () => {
		// R2-5: the minutes-only form grew without limit — a week-old list read
		// `10080 min ago.` — so the bound is asserted at the far end of the range,
		// not only at the ages the fixtures happen to sit in.
		const ages = [
			0,
			4_000,
			30_000,
			59_000,
			60_000,
			59 * 60_000,
			60 * 60_000,
			23 * 3_600_000,
			24 * 3_600_000,
			7 * 86_400_000,
			400 * 86_400_000,
		];
		for (const elapsed of ages) {
			const short = staleShortNote({
				stale: true,
				lastFrameAt: 0,
				now: elapsed,
			});
			expect(short).not.toBeNull();
			expect((short ?? "").length).toBeLessThanOrEqual(STALE_CHARS);
		}
		expect(
			staleShortNote({
				stale: true,
				lastFrameAt: 0,
				now: 7 * 86_400_000,
			}),
		).toBe("7d ago.");
	});

	it("never says a different age from the long form it replaces", () => {
		// One phrase behind both: a short form that drifted from the long one would
		// put two ages on the same screen, one in the pill and one beneath it.
		for (const elapsed of [
			0,
			4_000,
			5_000,
			59_000,
			60_000,
			299_000,
			3_600_000,
			86_400_000,
			7 * 86_400_000,
		]) {
			const input = { stale: true, lastFrameAt: 0, now: elapsed };
			const long = staleNote(input) ?? "";
			const short = staleShortNote(input) ?? "";
			expect(long.length).toBeGreaterThan(short.length);
			const age = short.slice(0, -1);
			expect(long.toLowerCase()).toContain(age.toLowerCase());
		}
	});
});

describe("remote rows", () => {
	const at = (ms: number) => NOON / 1000 - ms / 1000;

	it("is decided by `locality` alone — never by a missing cwd or a defaulted flag", () => {
		expect(isRemoteRow(remoteSession())).toBe(true);
		expect(isRemoteRow(session())).toBe(false);
		// A future relay that stamps `"local"` on every row reads exactly like
		// absence, and a row that merely LOOKS incomplete (no cwd, no model) is
		// not remote: the boundary defaults make every local row look complete and
		// every remote row look local. The discriminator is the only reading.
		expect(isRemoteRow(session({ locality: "local", cwd: "" }))).toBe(false);
	});

	it("bins by the transport's own words: gates are Needs you, busy and wedged are Running", () => {
		// The relay's vocabulary, verbatim. Blocking gates surface in Needs you
		// (demoting back to Running if Needs you is hidden); busy and wedged peers
		// stay in Running (or Pinned when pinned); a live but idle row is NOT
		// Running, and `attached` means a terminal is watching — neither invents a
		// third spelling of "running".
		const peerRows = [
			remoteSession({
				session_id: "approval",
				pending: "approval",
				mtime: at(30 * DAY_MS_T),
			}),
			remoteSession({
				session_id: "answer",
				pending: "answer",
				mtime: at(30 * DAY_MS_T),
			}),
			remoteSession({
				/* Round 1, R1-1: the live wire's OTHER gate word — a peer waiting
				 *  on a free-text question. It bins and marks exactly like the
				 *  answer family it belongs to. */
				session_id: "ask",
				pending: "ask",
				mtime: at(30 * DAY_MS_T),
			}),
			remoteSession({
				session_id: "busy",
				live_state: "busy",
				mtime: at(30 * DAY_MS_T),
			}),
			remoteSession({
				session_id: "wedged",
				live_state: "wedged",
				mtime: at(30 * DAY_MS_T),
			}),
			remoteSession({
				session_id: "pinned-wedged",
				pinned: true,
				live_state: "wedged",
				mtime: at(30 * DAY_MS_T),
			}),
			remoteSession({
				session_id: "idle",
				live_state: "idle",
				mtime: at(5 * MINUTE_MS),
			}),
			remoteSession({
				session_id: "attached",
				live_state: "attached",
				mtime: at(5 * MINUTE_MS),
			}),
			remoteSession({
				session_id: "cold",
				live_state: "",
				mtime: at(40 * DAY_MS_T),
			}),
		];
		const sections = splitSidebarSections(peerRows, NOON);
		expect(sections.needs_you.map((s) => s.session_id)).toEqual([
			"approval",
			"answer",
			"ask",
		]);
		expect(sections.pinned.map((s) => s.session_id)).toEqual(["pinned-wedged"]);
		expect(sections.running.map((s) => s.session_id)).toEqual([
			"busy",
			"wedged",
		]);
		expect(sections.today.map((s) => s.session_id)).toEqual([
			"idle",
			"attached",
		]);
		expect(sections.older.map((s) => s.session_id)).toEqual(["cold"]);

		// When Needs you is hidden, approval/answer/ask demote cleanly to Running.
		const demoted = splitSidebarSections(peerRows, NOON, "active", true, false);
		expect(demoted.needs_you).toEqual([]);
		expect(demoted.pinned.map((s) => s.session_id)).toEqual(["pinned-wedged"]);
		expect(demoted.running.map((s) => s.session_id)).toEqual([
			"approval",
			"answer",
			"ask",
			"busy",
			"wedged",
		]);
	});

	it("pins a remote row by this device's own pin, before any bin", () => {
		const sections = splitSidebarSections(
			[
				remoteSession({
					session_id: "pinned",
					pinned: true,
					mtime: at(30 * DAY_MS_T),
				}),
			],
			NOON,
		);
		expect(sections.pinned.map((s) => s.session_id)).toEqual(["pinned"]);
		expect(sections.running).toEqual([]);
	});

	it("a <= 0 stamp is a NO CLAIM: no label, Older, and never an ancient date", () => {
		// An old-build peer's non-number birth stamp arrives as `0.0`; the row
		// must paint NO label and file by the time branch (Older) with the relay's
		// own order kept (it ranked the no-claim row last inside its bin).
		const zero = remoteSession({ session_id: "zero", created_at: 0, mtime: 0 });
		const negative = remoteSession({
			session_id: "negative",
			created_at: -5,
			mtime: -5,
		});
		const real = remoteSession({
			session_id: "real",
			created_at: at(40 * DAY_MS_T),
			mtime: at(40 * DAY_MS_T),
		});
		expect(relativeTimeFor(zero, NOON)).toBeNull();
		expect(relativeTimeFor(negative, NOON)).toBeNull();
		expect(relativeTimeFor(real, NOON)).toBe("5w");
		const sections = splitSidebarSections([real, zero, negative], NOON);
		expect(sections.older.map((s) => s.session_id)).toEqual([
			"real",
			"zero",
			"negative",
		]);
	});

	it("a remote row's gate words map onto the two words this surface shows", () => {
		expect(remoteAttention(remoteSession({ pending: "approval" }))).toBe(
			"approval",
		);
		expect(remoteAttention(remoteSession({ pending: "answer" }))).toBe(
			"answer",
		);
		// Round 1, R1-1: the vocabulary is OPEN — `ask` is a real gate word, and
		// only `approval` spells approval; every other non-empty word is the
		// answer family this surface spells "question".
		expect(remoteAttention(remoteSession({ pending: "ask" }))).toBe("answer");
		expect(remoteAttention(remoteSession({ pending: "future_gate" }))).toBe(
			"answer",
		);
		// An empty word is NO gate, not an answer: the relay's boundary turns it
		// into `null`, and the truthiness reading keeps that true if one arrives.
		expect(remoteAttention(remoteSession({ pending: "" }))).toBeNull();
		expect(remoteAttention(remoteSession())).toBeNull();
		expect(attentionWord(remoteSession({ pending: "approval" }))).toBe(
			"approval",
		);
		expect(attentionWord(remoteSession({ pending: "answer" }))).toBe(
			"question",
		);
		expect(attentionWord(remoteSession({ pending: "ask" }))).toBe("question");
		// A local row's reading is untouched.
		expect(attentionWord(session({ pending_kind: "ask" }))).toBe("question");
	});

	it("marks a remote row from the transport's words, with the local ladder untouched", () => {
		expect(rowMark(remoteSession({ pending: "approval" }))).toBe("decision");
		// The answer family — `ask` included — is the same decision mark.
		expect(rowMark(remoteSession({ pending: "ask" }))).toBe("decision");
		expect(rowMark(remoteSession({ pending: "future_gate" }))).toBe("decision");
		expect(rowMark(remoteSession({ live_state: "busy" }))).toBe("running");
		// `wedged` is the owner having STOPPED reporting: the degraded mark, which
		// says a person is needed, not a spinner.
		expect(rowMark(remoteSession({ live_state: "wedged" }))).toBe("degraded");
		expect(rowMark(remoteSession({ live_state: "idle" }))).toBe("idle");
		// The local defaults a remote row carries (streaming false, unseen false)
		// must not be consulted: a busy remote row is running, not idle.
		expect(
			rowMark(remoteSession({ live_state: "busy", streaming: false })),
		).toBe("running");
	});

	it("labels a device by its name, else the id's tail — never the id whole", () => {
		expect(remoteDeviceLabel(remoteSession())).toBe("Studio mini");
		expect(
			remoteDeviceLabel(
				remoteSession({
					owner_device_name: "",
					owner_device: "d_0000a1b2c3d4",
				}),
			),
		).toBe("device …b2c3d4");
		expect(
			remoteDeviceLabel(
				remoteSession({ owner_device_name: "", owner_device: "" }),
			),
		).toBe("another device");
	});

	it("reveals each device once, in first-seen order, and skips rows with no id", () => {
		const peers = visiblePeers([
			session({ session_id: "local" }),
			remoteSession({
				session_id: "a",
				owner_device: "d_a",
				owner_device_name: "Alpha",
			}),
			remoteSession({
				session_id: "b",
				owner_device: "d_b",
				owner_device_name: "Beta",
			}),
			remoteSession({
				session_id: "a2",
				owner_device: "d_a",
				owner_device_name: "Alpha",
			}),
			remoteSession({
				session_id: "anon",
				owner_device: "",
				owner_device_name: "",
			}),
		]);
		expect(peers).toEqual([
			{ deviceId: "d_a", label: "Alpha" },
			{ deviceId: "d_b", label: "Beta" },
		]);
	});
});

/* PR #365 design D4: the two fallbacks used to be English literals inside a
 * plain .ts module, which the string scanner cannot see, so every locale got
 * "device …<tail>" / "another device" inside its translated sentence. Expected
 * values come from the catalogue JSON itself (not renderFor, which is the path
 * under test), with `{tail}` substituted by hand, so a value edit stays green
 * and a regression to a literal does not. fr is LTR Latin; ur is RTL Arabic
 * script around a Latin tail. */
describe("the remote device label speaks the reader's language", () => {
	afterEach(resetLocaleSource);

	const ID = "d_00ff00a1b2c3";
	const TAIL = "a1b2c3";
	const cases = [
		["fr", frRemote],
		["ur", urRemote],
	] as const;

	it.each(cases)(
		"%s: both fallbacks come from the catalogue",
		(locale, cat) => {
			setLocaleSource(() => locale);
			const idTail = cat["mobile.remote_sessions.device_label.id_tail"];
			const unknown = cat["mobile.remote_sessions.device_label.unknown"];
			// Guard: a value equal to English would pass without the locale applying.
			expect(idTail).not.toBe(
				enRemote["mobile.remote_sessions.device_label.id_tail"],
			);
			expect(unknown).not.toBe(
				enRemote["mobile.remote_sessions.device_label.unknown"],
			);
			expect(ID.slice(-6)).toBe(TAIL);

			const tailed = remoteDeviceLabel({
				owner_device_name: "",
				owner_device: ID,
			});
			expect(tailed).toBe(idTail.replace("{tail}", TAIL));
			// Only the tail is shown — never the whole id.
			expect(tailed).not.toContain(ID);
			expect(
				remoteDeviceLabel({ owner_device_name: "  ", owner_device: "  " }),
			).toBe(unknown);
		},
	);

	it.each(cases)("%s: a named device passes through verbatim", (locale) => {
		setLocaleSource(() => locale);
		expect(
			remoteDeviceLabel({ owner_device_name: "Studio Mac", owner_device: ID }),
		).toBe("Studio Mac");
	});
});

/* C1 (ur audit): the age helpers sit inside English sentences that stay
 * unkeyed until slice O3-b keys them, so under a non-en locale the age must
 * still render from the English catalogue — no mixed-script sentence. */
const ENGLISH_ONLY = /^[\x20-\x7E\u00B7\u2014\u2019]*$/;

describe("the stale lines stay wholly English under a non-en locale", () => {
	afterEach(resetLocaleSource);

	it("keeps Last updated … English and still takes the just-now branch", () => {
		setLocaleSource(() => "ur");
		// Negative control: the ur age tokens are not Latin, and the ur "just now"
		// is not the English text the old string comparison looked for.
		expect(
			renderFor(
				"mobile.time.relative.seconds_ago_compact",
				{ count: 12 },
				"ur",
			),
		).not.toMatch(ENGLISH_ONLY);
		expect(renderFor("mobile.time.relative.just_now", {}, "ur")).not.toBe(
			"just now",
		);
		const long = staleNote({ stale: true, lastFrameAt: 1_000, now: 13_000 });
		expect(long).toBe("Last updated 12s ago.");
		expect(long).toMatch(ENGLISH_ONLY);
		expect(
			staleShortNote({ stale: true, lastFrameAt: 1_000, now: 13_000 }),
		).toBe("12s ago.");
		// The just-now branch is structural, so it triggers whatever the locale.
		expect(
			staleShortNote({ stale: true, lastFrameAt: 1_000, now: 2_000 }),
		).toBe("Just now.");
		expect(staleNote({ stale: true, lastFrameAt: 1_000, now: 2_000 })).toBe(
			"Last updated just now.",
		);
	});
});
