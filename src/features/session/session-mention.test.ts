import { describe, expect, it } from "vitest";

import type { SessionSummary } from "@/contracts";
import {
	SESSION_MENTION_MAX_CHARS,
	sessionMentionA11yLabel,
	sessionMentionDetails,
	sessionMentionHref,
	sessionMentionPopoverPosition,
	sessionMentionRelativeTime,
	sessionMentionStatus,
	sessionMentionStatusLabel,
	sessionMentionTarget,
	sessionMentionTitle,
	truncateSessionMentionTitle,
} from "@/features/session/session-mention";
import { t } from "@/i18n";

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
	return {
		session_id: "abcdef1234567890",
		section: "active",
		pinned: false,
		conversation_name: "Fix auth redirect",
		cwd: "/Users/dev/work/app",
		model_label: "anthropic/claude-opus-4",
		streaming: false,
		needs_attention: false,
		unseen: false,
		pending_kind: "",
		leaving: "",
		updating: "",
		subagents_running: 0,
		subagents_queued: 0,
		todos_open: 0,
		mtime: 1_700_000_000,
		completion_kind: "",
		...overrides,
	};
}

describe("sessionMentionTitle precedence", () => {
	it("prefers trimmed live conversation_name over markdown label and short ID", () => {
		const row = makeSession({ conversation_name: "  Live Title  " });
		expect(sessionMentionTitle("abcdef123456", "Markdown Label", row)).toBe(
			"Live Title",
		);
	});

	it("falls back to trimmed markdown label when live name is blank or row is unresolved", () => {
		const blankRow = makeSession({ conversation_name: "   " });
		expect(
			sessionMentionTitle("abcdef123456", "  Markdown Label  ", blankRow),
		).toBe("Markdown Label");
		expect(sessionMentionTitle("abcdef123456", "Fallback", undefined)).toBe(
			"Fallback",
		);
	});

	it("falls back to first 8 chars of sessionId when both live and markdown labels are blank", () => {
		expect(sessionMentionTitle("abcdef1234567890", "   ", undefined)).toBe(
			"abcdef12",
		);
		expect(sessionMentionTitle("short", "", undefined)).toBe("short");
	});
});

describe("truncateSessionMentionTitle", () => {
	it("keeps titles within the max grapheme budget untouched", () => {
		const exact = "a".repeat(SESSION_MENTION_MAX_CHARS);
		expect(truncateSessionMentionTitle(exact)).toBe(exact);
	});

	it("truncates long titles with an ellipsis without splitting emoji or combining clusters", () => {
		const over = "a".repeat(SESSION_MENTION_MAX_CHARS + 5);
		const truncated = truncateSessionMentionTitle(over);
		expect(truncated).toBe(`${"a".repeat(SESSION_MENTION_MAX_CHARS - 1)}…`);

		// ZWJ family emoji must not be split mid-sequence.
		const emojis = "👨‍👩‍👧‍👦".repeat(6);
		const clipped = truncateSessionMentionTitle(emojis, 4);
		expect(clipped).toBe("👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦…");
		expect(clipped).not.toContain("\uFFFD");
	});
});

describe("sessionMentionStatus precedence and labels", () => {
	it("ranks decision above running, and distinguishes unreachable, degraded, error, unread, ended, idle, unresolved", () => {
		expect(sessionMentionStatus(undefined)).toBe("unresolved");
		expect(sessionMentionStatusLabel(undefined)).toBeNull();

		// Approval gate runs inside a turn: decision must outrank streaming.
		const decisionAndStreaming = makeSession({
			streaming: true,
			needs_attention: true,
			pending_kind: "approval",
		});
		expect(sessionMentionStatus(decisionAndStreaming)).toBe("decision");
		expect(sessionMentionStatusLabel(decisionAndStreaming)).toBe(
			t("mobile.sidebar.row_label.waiting", { kind: "approval" }),
		);

		const running = makeSession({ streaming: true });
		expect(sessionMentionStatus(running)).toBe("running");
		expect(sessionMentionStatusLabel(running)).toBe(
			t("relay.chrome.session.subtitle.working_plain"),
		);

		const unreachableRemote = makeSession({
			locality: "remote",
			reachable: false,
			owner_device_name: "Studio Mac",
		});
		expect(sessionMentionStatus(unreachableRemote)).toBe("unreachable");
		expect(sessionMentionStatusLabel(unreachableRemote)).toBe(
			t("mobile.sidebar.row_status.not_reachable"),
		);

		const degraded = makeSession({ degraded: true });
		expect(sessionMentionStatus(degraded)).toBe("degraded");
		expect(sessionMentionStatusLabel(degraded)).toBe(
			t("relay.chrome.session.subtitle.not_answering"),
		);

		const wedgedRemote = makeSession({
			locality: "remote",
			reachable: true,
			live_state: "wedged",
		});
		expect(sessionMentionStatus(wedgedRemote)).toBe("degraded");

		const unreadError = makeSession({
			unseen: true,
			human_unread: {
				completion_token: "tok-1",
				kind: "error",
				sequence: 1,
				anchor_id: "a1",
				at_ms: 1_700_000_000_000,
			},
		});
		expect(sessionMentionStatus(unreadError)).toBe("error");
		expect(sessionMentionStatusLabel(unreadError)).toBe(
			t("mobile.notifications.preferences.errors"),
		);

		const unread = makeSession({
			unseen: true,
			human_unread: {
				completion_token: "tok-2",
				kind: "complete",
				sequence: 2,
				anchor_id: "a2",
				at_ms: 1_700_000_000_000,
			},
		});
		expect(sessionMentionStatus(unread)).toBe("unread");
		expect(sessionMentionStatusLabel(unread)).toBe(t("mobile.sidebar.row.new"));

		const ended = makeSession({ ended: true });
		expect(sessionMentionStatus(ended)).toBe("ended");
		expect(sessionMentionStatusLabel(ended)).toBe(
			t("relay.chrome.session.subtitle.ended"),
		);

		const idle = makeSession();
		expect(sessionMentionStatus(idle)).toBe("idle");
		expect(sessionMentionStatusLabel(idle)).toBe(
			t("relay.chrome.session.subtitle.idle"),
		);

		// Resting queued asks (`asks_open > 0` local and `pending_queued` remote)
		// classify as decision / question waiting rather than falling through to Idle.
		const queuedAskLocal = makeSession({
			streaming: false,
			needs_attention: true,
			pending_kind: "ask",
			asks_open: 2,
		});
		expect(sessionMentionStatus(queuedAskLocal)).toBe("decision");
		expect(sessionMentionStatusLabel(queuedAskLocal)).toBe(
			t("mobile.sidebar.row_label.waiting", { kind: "question" }),
		);

		const queuedAskEmptyPending = makeSession({
			streaming: false,
			needs_attention: false,
			pending_kind: "",
			asks_open: 1,
		});
		expect(sessionMentionStatus(queuedAskEmptyPending)).toBe("decision");
		expect(sessionMentionStatusLabel(queuedAskEmptyPending)).toBe(
			t("mobile.sidebar.row_label.waiting", { kind: "question" }),
		);

		const queuedAskRemote = makeSession({
			locality: "remote",
			reachable: true,
			pending: null,
			pending_queued: true,
			live_state: "idle",
		});
		expect(sessionMentionStatus(queuedAskRemote)).toBe("decision");
		expect(sessionMentionStatusLabel(queuedAskRemote)).toBe(
			t("mobile.sidebar.row_label.waiting", { kind: "question" }),
		);

		// While actively streaming, queued asks keep the running spinner.
		const streamingWithQueuedAsk = makeSession({
			streaming: true,
			needs_attention: true,
			pending_kind: "ask",
			asks_open: 2,
		});
		expect(sessionMentionStatus(streamingWithQueuedAsk)).toBe("running");

		// Resting urgent-notice-only sessions (`agent_unread_at_ms === agent_urgent_at_ms > 0`
		// or `agent_urgent_at_ms > 0` alone) must classify as unread rather than idle
		// even though `sidebarAttention().unread` only tracks passive notices (`M2`).
		const urgentMirrored = makeSession({
			agent_unread_at_ms: 1_700_000_000_000,
			agent_urgent_at_ms: 1_700_000_000_000,
		});
		expect(sessionMentionStatus(urgentMirrored)).toBe("unread");
		expect(sessionMentionStatusLabel(urgentMirrored)).toBe(
			t("mobile.sidebar.row.new"),
		);

		const urgentOnly = makeSession({
			agent_urgent_at_ms: 1_700_000_000_000,
		});
		expect(sessionMentionStatus(urgentOnly)).toBe("unread");
		expect(sessionMentionStatusLabel(urgentOnly)).toBe(
			t("mobile.sidebar.row.new"),
		);
	});
});

describe("sessionMentionDetails, href, relative time, and popover clamping", () => {
	it("formats relative updated times and omits no-claim timestamps", () => {
		const now = 1_700_003_600_000;
		expect(
			sessionMentionRelativeTime(makeSession({ mtime: now / 1000 }), now),
		).toBe(t("mobile.time.relative.now"));
		expect(
			sessionMentionRelativeTime(makeSession({ mtime: now / 1000 - 300 }), now),
		).toBe(t("mobile.time.short.minutes_spaced", { count: 5 }));
		expect(
			sessionMentionRelativeTime(makeSession({ mtime: 0 }), now),
		).toBeNull();
	});

	it("assembles local and remote details with home-shortened folder and owner device", () => {
		const localRow = makeSession({
			session_id: "local-1",
			cwd: "/Users/dev/work/app",
			model_label: "claude-opus-4",
		});
		const localDetails = sessionMentionDetails(
			"local-1",
			"Fallback",
			localRow,
			{
				currentSessionId: "local-1",
				homeDirectory: "/Users/dev",
				now: 1_700_000_000_000,
			},
		);
		expect(localDetails.folder).toBe("~/work/app");
		expect(localDetails.model).toBe("claude-opus-4");
		expect(localDetails.device).toBeNull();
		expect(localDetails.isCurrent).toBe(true);
		expect(sessionMentionA11yLabel(localDetails)).toContain(
			"Fix auth redirect",
		);
		expect(sessionMentionA11yLabel(localDetails)).toContain(
			t("mobile.home.picker.badge_this_chat"),
		);

		const remoteRow = makeSession({
			session_id: "remote-1",
			locality: "remote",
			owner_device: "dev-123456",
			owner_device_name: "Studio Mac",
			reachable: true,
			live_state: "busy",
			model_label: "",
		});
		const remoteDetails = sessionMentionDetails(
			"remote-1",
			"Fallback",
			remoteRow,
		);
		expect(remoteDetails.remote).toBe(true);
		expect(remoteDetails.device).toBe("Studio Mac");
		expect(remoteDetails.model).toBeNull();
		expect(remoteDetails.folder).toBeNull();
		expect(sessionMentionTarget("remote-1", remoteRow)).toEqual({
			name: "session/[id]",
			params: { id: "remote-1", remote: "1", owner: "dev-123456" },
		});
		expect(sessionMentionTarget("unresolved-1", undefined)).toEqual({
			name: "session/[id]",
			params: { id: "unresolved-1" },
		});
		expect(sessionMentionHref("remote-1", remoteRow)).toBe(
			"/session/remote-1?remote=1&owner=dev-123456",
		);
		expect(sessionMentionHref("unresolved-1", undefined)).toBe(
			"/session/unresolved-1",
		);
	});

	it("places the web hover popover above when room exists, flips below near top, and clamps horizontally", () => {
		const above = sessionMentionPopoverPosition(
			{ top: 300, bottom: 320, left: 100, right: 200, width: 100, height: 20 },
			{ width: 800, height: 600 },
			{ width: 288, height: 180 },
		);
		expect(above).toEqual({ x: 100, y: 112 });

		const below = sessionMentionPopoverPosition(
			{ top: 40, bottom: 60, left: 700, right: 780, width: 80, height: 20 },
			{ width: 800, height: 600 },
			{ width: 288, height: 180 },
		);
		expect(below).toEqual({ x: 500, y: 68 });
	});
});
