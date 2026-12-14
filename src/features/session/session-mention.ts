/**
 * Pure projection and formatting rules for inline session mentions
 * (`[Session Name](session://<session_id>)`).
 *
 * Kept free of React and React Native so label precedence, grapheme truncation,
 * status ranking, relative time formatting, and popover clamping are tested
 * directly in Node without a native host.
 */

import type { SessionSummary } from "@/contracts";
import {
	sessionLocation,
	sessionTargetOf,
} from "@/features/sessions/session-navigation";
import {
	attentionWord,
	isRemoteRow,
	isStoppedOnReader,
	remoteDeviceLabel,
	rowMark,
	rowTimeMs,
	sidebarAttention,
} from "@/features/sessions/session-projection";
import type { TopLevelTarget } from "@/features/sessions/top-level-navigation";
import { t } from "@/i18n";
import { homeShortened } from "@/lib/format";

/** Short-ID fallback length when neither live name nor markdown label exists. */
export const SESSION_MENTION_SHORT_ID_LEN = 8;

/** Maximum grapheme clusters painted inline on native (where nested `<Text>`
 *  cannot carry `maxWidth` or `numberOfLines`). Full title always renders in
 *  the details sheet and web hover popover. */
export const SESSION_MENTION_MAX_CHARS = 26;

/** Shared braille running wheel (`working-line.tsx`'s TUI spinner frames):
 *  plain Unicode text glyphs with uniform advance width that stay strictly
 *  inline inside nested `<Text>` on iOS, Android, and web. */
export const SESSION_MENTION_SPINNER_FRAMES = [
	"⣾",
	"⣽",
	"⣻",
	"⢿",
	"⡿",
	"⣟",
	"⣯",
	"⣷",
] as const;

/** Static running mark under Reduce Motion (`live-glyph.tsx`'s running glyph),
 *  distinct from the trailing `…` used for truncated titles. */
export const SESSION_MENTION_SPINNER_REDUCED = "⟳";

/** Tick interval for the single shared spinner loop across all running chips. */
export const SESSION_MENTION_SPINNER_MS = 100;

export type SessionMentionStatusKind =
	| "decision"
	| "running"
	| "error"
	| "degraded"
	| "unreachable"
	| "unread"
	| "ended"
	| "idle"
	| "unresolved";

export type SessionMentionStatusStyle = {
	glyph: string;
	inkClass: string;
	animated: boolean;
};

export interface SessionMentionDetails {
	sessionId: string;
	title: string;
	status: SessionMentionStatusKind;
	statusLabel: string | null;
	remote: boolean;
	device: string | null;
	model: string | null;
	folder: string | null;
	updated: string | null;
	isCurrent: boolean;
}

export interface SessionMentionHoverRect {
	top: number;
	bottom: number;
	left: number;
	right: number;
	width: number;
	height: number;
}

const ELLIPSIS = "…";

type GraphemeSegmenter = {
	segment: (input: string) => Iterable<{ segment: string }>;
};

let cachedSegmenter: GraphemeSegmenter | null | undefined;

function getSegmenter(): GraphemeSegmenter | null {
	if (cachedSegmenter !== undefined) return cachedSegmenter;
	const ctor = (
		Intl as unknown as {
			Segmenter?: new (
				locale?: string,
				options?: { granularity: "grapheme" },
			) => GraphemeSegmenter;
		}
	).Segmenter;
	cachedSegmenter =
		typeof ctor === "function"
			? new ctor(undefined, { granularity: "grapheme" })
			: null;
	return cachedSegmenter;
}

/** Splits text into user-perceived grapheme clusters when `Intl.Segmenter` is
 *  available (preserving ZWJ emoji and combining diacritics across all 8
 *  shipped locales), falling back to Unicode code points. */
function splitGraphemes(text: string): string[] {
	const segmenter = getSegmenter();
	if (segmenter !== null) {
		const out: string[] = [];
		for (const item of segmenter.segment(text)) out.push(item.segment);
		return out;
	}
	return [...text];
}

/** Cross-surface label precedence: live `row.conversation_name` (trimmed,
 *  non-empty) > markdown `[Label]` (trimmed, non-empty) > `sessionId.slice(0, 8)`. */
export function sessionMentionTitle(
	sessionId: string,
	fallbackLabel: string,
	row: Pick<SessionSummary, "conversation_name"> | undefined,
): string {
	const live = row?.conversation_name.trim() ?? "";
	if (live.length > 0) return live;
	const fallback = fallbackLabel.trim();
	if (fallback.length > 0) return fallback;
	return sessionId.slice(0, SESSION_MENTION_SHORT_ID_LEN);
}

/** Truncates a session title safely at grapheme boundaries for inline display. */
export function truncateSessionMentionTitle(
	title: string,
	maxChars: number = SESSION_MENTION_MAX_CHARS,
): string {
	const trimmed = title.trim();
	if (trimmed.length === 0 || maxChars <= 0) return "";
	const clusters = splitGraphemes(trimmed);
	if (clusters.length <= maxChars) return trimmed;
	if (maxChars === 1) return ELLIPSIS;
	return `${clusters
		.slice(0, maxChars - 1)
		.join("")
		.trimEnd()}${ELLIPSIS}`;
}

/** Classifies a mentioned session's live state using the sidebar's shared
 *  projection rules (`rowMark`, `sidebarAttention`, `isRemoteRow`), preserving
 *  blocking-decision precedence while distinguishing errors and unreachable
 *  remote peers from ordinary idle or unread rows. */
export function sessionMentionStatus(
	row: SessionSummary | undefined,
): SessionMentionStatusKind {
	if (row === undefined) return "unresolved";
	const mark = rowMark(row);
	if (mark === "decision") return "decision";
	if (mark === "running") return "running";
	if (isRemoteRow(row) && row.reachable === false) return "unreachable";
	if (mark === "degraded") return "degraded";
	const attention = sidebarAttention(row);
	// Resting sessions with open queued asks (`asks_open > 0`) or a remote peer's
	// queued question (`pending_queued: true`) still need reader input even though
	// `isStoppedOnReader` returns false for the non-blocking queue mirror. Checked
	// after running/unreachable/degraded so active work keeps its spinner while
	// resting queued asks show the warning attention mark rather than Idle.
	if (attention.asks > 0 || attention.peerQuestion) return "decision";
	if (attention.error) return "error";
	// `sidebarAttention().unread` tracks only passive notices (`notice > urgentNotice`)
	// so rows don't paint a second dot beside the urgent marker; resting urgent-only
	// rows (`agent_unread_at_ms === agent_urgent_at_ms > 0`) still carry unread attention.
	if (attention.unread || attention.urgentNotice > 0) return "unread";
	if (mark === "ended") return "ended";
	return "idle";
}

const STATUS_STYLES: Readonly<
	Record<SessionMentionStatusKind, SessionMentionStatusStyle>
> = {
	running: {
		glyph: SESSION_MENTION_SPINNER_REDUCED,
		inkClass: "text-accent-active dark:text-accent-hover",
		animated: true,
	},
	decision: {
		glyph: "!",
		inkClass: "text-warning",
		animated: false,
	},
	error: {
		glyph: "✗",
		inkClass: "text-danger",
		animated: false,
	},
	degraded: {
		glyph: "!",
		inkClass: "text-danger",
		animated: false,
	},
	unread: {
		glyph: "●",
		inkClass: "text-accent-active dark:text-accent-hover",
		animated: false,
	},
	unreachable: {
		glyph: "○",
		inkClass: "text-ink-dim",
		animated: false,
	},
	ended: {
		glyph: "○",
		inkClass: "text-ink-dim",
		animated: false,
	},
	idle: {
		glyph: "○",
		inkClass: "text-ink-dim",
		animated: false,
	},
	unresolved: {
		glyph: "○",
		inkClass: "text-ink-dim",
		animated: false,
	},
};

export function sessionMentionStatusStyle(
	status: SessionMentionStatusKind,
): SessionMentionStatusStyle {
	return STATUS_STYLES[status];
}

/** Human-readable live status label in the active locale, or `null` when the
 *  session is absent from the live list (honest absence rather than guessing). */
export function sessionMentionStatusLabel(
	row: SessionSummary | undefined,
	status: SessionMentionStatusKind = sessionMentionStatus(row),
): string | null {
	switch (status) {
		case "decision": {
			if (row === undefined) {
				return t("relay.chrome.session.subtitle.waiting");
			}
			const attention = sidebarAttention(row);
			// A queued ask (local `asks_open > 0` or remote `pending_queued`) is always
			// a question even when `pending_kind` is empty — never mislabel it approval.
			const kind =
				!isStoppedOnReader(row) &&
				(attention.asks > 0 || attention.peerQuestion)
					? "question"
					: attentionWord(row);
			return t("mobile.sidebar.row_label.waiting", { kind });
		}
		case "running":
			return t("relay.chrome.session.subtitle.working_plain");
		case "error":
			return t("mobile.notifications.preferences.errors");
		case "degraded":
			return t("relay.chrome.session.subtitle.not_answering");
		case "unreachable":
			return t("mobile.sidebar.row_status.not_reachable");
		case "unread":
			return t("mobile.sidebar.row.new");
		case "ended":
			return t("relay.chrome.session.subtitle.ended");
		case "idle":
			return t("relay.chrome.session.subtitle.idle");
		case "unresolved":
			return null;
	}
}

/** Relative updated time from the row's `mtime` clock (`rowTimeMs`), using the
 *  shared `mobile.time.*` rungs. Returns `null` when `mtime` is absent/no-claim. */
export function sessionMentionRelativeTime(
	row: SessionSummary | undefined,
	now: number = Date.now(),
): string | null {
	if (row === undefined) return null;
	const at = rowTimeMs(row, "active");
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

/** Builds the complete details payload shared by the hoisted touch Sheet and
 *  the lazy web hover popover. */
export function sessionMentionDetails(
	sessionId: string,
	fallbackLabel: string,
	row: SessionSummary | undefined,
	options: {
		currentSessionId?: string;
		homeDirectory?: string | null;
		now?: number;
	} = {},
): SessionMentionDetails {
	const title = sessionMentionTitle(sessionId, fallbackLabel, row);
	const status = sessionMentionStatus(row);
	const statusLabel = sessionMentionStatusLabel(row, status);
	const remote = row !== undefined && isRemoteRow(row);
	const device = remote && row !== undefined ? remoteDeviceLabel(row) : null;
	const rawModel = row?.model_label.trim() ?? "";
	// Remote rows omit cwd and show `On {device}` instead (`session-row.tsx`),
	// because a peer's filesystem path is foreign to this device.
	const rawFolder = !remote ? (row?.cwd.trim() ?? "") : "";
	const folder =
		rawFolder.length > 0
			? options.homeDirectory
				? homeShortened(rawFolder, options.homeDirectory)
				: rawFolder
			: null;
	return {
		sessionId,
		title,
		status,
		statusLabel,
		remote,
		device,
		model: rawModel.length > 0 ? rawModel : null,
		folder,
		updated: sessionMentionRelativeTime(row, options.now),
		isCurrent:
			options.currentSessionId !== undefined &&
			sessionId === options.currentSessionId,
	};
}

/** Accessible label for the inline chip, folded with the locale's own list
 *  separator so screen readers hear session context, title, and live state. */
export function sessionMentionA11yLabel(
	details: Pick<
		SessionMentionDetails,
		"title" | "statusLabel" | "device" | "isCurrent"
	>,
): string {
	const parts: string[] = [
		t("mobile.session_health.menu_title"),
		details.title,
	];
	if (details.statusLabel !== null) parts.push(details.statusLabel);
	if (details.device !== null) {
		parts.push(
			t("mobile.sidebar.row_label.on_device", { device: details.device }),
		);
	}
	if (details.isCurrent) {
		parts.push(t("mobile.home.picker.badge_this_chat"));
	}
	return parts
		.slice(1)
		.reduce(
			(first, second) => t("mobile.sidebar.row_label.join", { first, second }),
			parts[0] ?? "",
		);
}

/** Top-level route target for a session mention, matching every other session
 *  opener (`session/[id].tsx`, `notification-detail.tsx`, `conversations-pane.tsx`)
 *  so opening a mentioned session replaces the single top-level screen in
 *  `[Home, T]` instead of stacking two `session/[id]` screens where iOS has no
 *  back gesture or back button (`docs/design/navigation-gestures.md`). Preserves
 *  remote owner params via `sessionTargetOf(row)` when resolved. */
export function sessionMentionTarget(
	sessionId: string,
	row: SessionSummary | undefined,
): TopLevelTarget {
	return row !== undefined
		? sessionTargetOf(row)
		: { name: "session/[id]", params: { id: sessionId } };
}

/** URL form of the same destination (`sessionLocation(row)` when resolved,
 *  encoded `/session/<id>` otherwise). */
export function sessionMentionHref(
	sessionId: string,
	row: SessionSummary | undefined,
): string {
	return row !== undefined
		? sessionLocation(row)
		: `/session/${encodeURIComponent(sessionId)}`;
}

const POPOVER_GAP_PX = 8;
const POPOVER_MARGIN_PX = 12;

/** Computes viewport-clamped coordinates for the web hover popover, preferring
 *  above the hovered chip when room exists and flipping below otherwise. */
export function sessionMentionPopoverPosition(
	anchor: SessionMentionHoverRect,
	viewport: { width: number; height: number },
	card: { width: number; height: number } = { width: 288, height: 180 },
): { x: number; y: number } {
	const maxX = Math.max(
		POPOVER_MARGIN_PX,
		viewport.width - card.width - POPOVER_MARGIN_PX,
	);
	const x = Math.min(Math.max(anchor.left, POPOVER_MARGIN_PX), maxX);
	const aboveY = anchor.top - card.height - POPOVER_GAP_PX;
	const belowY = anchor.bottom + POPOVER_GAP_PX;
	const maxY = Math.max(
		POPOVER_MARGIN_PX,
		viewport.height - card.height - POPOVER_MARGIN_PX,
	);
	const preferredY = aboveY >= POPOVER_MARGIN_PX ? aboveY : belowY;
	const y = Math.min(Math.max(preferredY, POPOVER_MARGIN_PX), maxY);
	return { x, y };
}
