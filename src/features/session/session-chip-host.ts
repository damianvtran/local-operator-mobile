import { createContext, useContext } from "react";

import type { SessionSummary } from "@/contracts";
import type { SessionMentionHoverRect } from "@/features/session/session-mention";
import type { ListStoreApi } from "@/state/list-store";

/**
 * Host contract for inline session-mention chips (`[Name](session://<id>)`).
 *
 * WHY A CONTEXT CARRYING THE STORE REFERENCE (instead of importing
 * `connection-provider` from the chip):
 *  1. `markdown.tsx` is imported by Node unit tests and the offline sample
 *     workspace, neither of which may load native Expo/auth modules from
 *     `connection-provider.tsx`.
 *  2. Passing the `ListStoreApi` instance once in a memoised host lets each
 *     chip subscribe directly via `useStore(host.store, s => s.sessionsById.get(id))`
 *     — O(1) lookup and ZERO re-renders when unrelated sessions update — while
 *     tests inject an isolated `createListStore()`.
 *  3. Hoisting `inspect` (touch details Sheet) and `hoverEnter`/`hoverLeave`
 *     (web hover popover) at the host means rendering 50 chips mounts zero
 *     hidden Sheets and zero hidden popovers.
 */
export interface SessionMentionInspectRequest {
	sessionId: string;
	fallbackLabel: string;
}

export interface SessionMentionHoverRequest
	extends SessionMentionInspectRequest {
	rect: SessionMentionHoverRect;
}

export interface SessionChipHost {
	store: ListStoreApi;
	/** Currently open session id on a session screen, so self-links are a no-op. */
	currentSessionId?: string;
	/** Optional home directory for shortening `cwd` in details views. */
	homeDirectory?: string | null;
	/** Active locale frame from `useLocaleFrame()`, propagated through the memoised
	 *  host so live language switches repaint mounted chips and details views. */
	locale?: string | null;
	/** Navigates to the mentioned session (chip tap or details CTA). */
	open: (sessionId: string, row: SessionSummary | undefined) => void;
	/** Opens the hoisted compact details Sheet (touch long-press / context menu). */
	inspect: (request: SessionMentionInspectRequest) => void;
	/** Opens the lazy web hover popover for non-touch pointers. */
	hoverEnter?: (request: SessionMentionHoverRequest) => void;
	/** Schedules closing the web hover popover when the pointer leaves. */
	hoverLeave?: (sessionId: string) => void;
}

export const SessionChipHostContext = createContext<SessionChipHost | null>(
	null,
);

/**
 * Whether this markdown surface is trusted to render interactive session chips.
 *
 * SEPARATE FROM THE HOST (mirroring `AskChipDrawnContext`): a session screen
 * provides `SessionChipHostContext` over its transcript list, while only
 * trusted prose surfaces (`AssistantMarkdown` in `transcript-row.tsx` and
 * `notification-detail.tsx`) opt into `SessionChipDrawnContext = true`.
 * Untrusted or read-only surfaces inside or outside the transcript
 * (`bridge-card-body.tsx`, `tool-row.tsx`'s inbound bridge body,
 * `library-detail.tsx`, `team-bridge/thread-screen.tsx`) inherit `false` and
 * render any `session://` link as inert plain text.
 */
export const SessionChipDrawnContext = createContext(false);

export const useSessionChipHost = (): SessionChipHost | null =>
	useContext(SessionChipHostContext);

export const sessionChipsDrawn = (): boolean =>
	useContext(SessionChipDrawnContext);
