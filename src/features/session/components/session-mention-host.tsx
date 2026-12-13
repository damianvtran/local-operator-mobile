import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Platform } from "react-native";

import type { SessionSummary } from "@/contracts";
import { listStore, useLocaleFrame } from "@/features/auth/connection-provider";
import {
	SessionMentionHoverCard,
	SessionMentionSheet,
} from "@/features/session/components/session-mention-sheet";
import {
	type SessionChipHost,
	SessionChipHostContext,
	type SessionMentionHoverRequest,
	type SessionMentionInspectRequest,
} from "@/features/session/session-chip-host";
import { sessionMentionTarget } from "@/features/session/session-mention";
import { useOpenTopLevel } from "@/features/sessions/top-level-navigation";
import { useOptionalWorkspaceDrawer } from "@/features/sessions/workspace-drawer-context";

/** Delay before dismissing the web hover popover so a mouse moving from the
 *  inline chip into the popover card does not flicker it shut. */
const HOVER_CLOSE_DELAY_MS = 120;

export type SessionMentionHostProps = {
	currentSessionId?: string;
	homeDirectory?: string | null;
	children?: ReactNode;
};

/**
 * Screen-level provider for inline session mentions.
 *
 * Keeps `inspected` (hoisted Sheet) and `hovered` (lazy web hover popover)
 * inside this wrapper rather than in the parent screen's state, so hovering or
 * inspecting a chip never re-renders the screen or its transcript list, and
 * rendering 50 chips mounts at most one closed Sheet and zero popovers.
 */
export function SessionMentionHost({
	currentSessionId,
	homeDirectory,
	children,
}: SessionMentionHostProps) {
	const openTopLevel = useOpenTopLevel();
	// Subscribe to live language frames so mounted chips, hoisted Sheet, and web
	// hover popover immediately re-localize on `/api/config/events` updates.
	const language = useLocaleFrame();
	const drawer = useOptionalWorkspaceDrawer();
	const effectiveHomeDirectory = homeDirectory ?? drawer?.homeDirectory ?? null;
	const [inspected, setInspected] =
		useState<SessionMentionInspectRequest | null>(null);
	const [hovered, setHovered] = useState<SessionMentionHoverRequest | null>(
		null,
	);
	const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearCloseTimer = useCallback(() => {
		if (closeTimer.current !== null) {
			clearTimeout(closeTimer.current);
			closeTimer.current = null;
		}
	}, []);

	useEffect(() => clearCloseTimer, [clearCloseTimer]);

	const open = useCallback(
		(sessionId: string, row: SessionSummary | undefined) => {
			clearCloseTimer();
			setHovered(null);
			if (currentSessionId !== undefined && sessionId === currentSessionId) {
				return;
			}
			// `session/[id]` is a top-level route (`docs/design/navigation-gestures.md`,
			// `app/(app)/_layout.tsx`): opening a mentioned session replaces the
			// single top-level screen in `[Home, T]` via `useOpenTopLevel`, matching
			// `AsksSheet` and `NotificationDetail` instead of pushing a second
			// `session/[id]` above a screen with no back button.
			openTopLevel(sessionMentionTarget(sessionId, row));
		},
		[clearCloseTimer, currentSessionId, openTopLevel],
	);

	const inspect = useCallback(
		(request: SessionMentionInspectRequest) => {
			clearCloseTimer();
			setHovered(null);
			setInspected(request);
		},
		[clearCloseTimer],
	);

	const hoverEnter = useCallback(
		(request: SessionMentionHoverRequest) => {
			if (Platform.OS !== "web") return;
			clearCloseTimer();
			setHovered(request);
		},
		[clearCloseTimer],
	);

	const hoverLeave = useCallback(
		(sessionId: string) => {
			if (Platform.OS !== "web") return;
			clearCloseTimer();
			closeTimer.current = setTimeout(() => {
				closeTimer.current = null;
				setHovered((current) =>
					current?.sessionId === sessionId ? null : current,
				);
			}, HOVER_CLOSE_DELAY_MS);
		},
		[clearCloseTimer],
	);

	const dismissHover = useCallback(() => {
		clearCloseTimer();
		setHovered(null);
	}, [clearCloseTimer]);

	const closeSheet = useCallback(() => setInspected(null), []);

	const host = useMemo<SessionChipHost>(
		() => ({
			store: listStore,
			currentSessionId,
			homeDirectory: effectiveHomeDirectory,
			locale: language,
			open,
			inspect,
			...(Platform.OS === "web" ? { hoverEnter, hoverLeave } : {}),
		}),
		[
			currentSessionId,
			effectiveHomeDirectory,
			hoverEnter,
			hoverLeave,
			inspect,
			language,
			open,
		],
	);

	return (
		<SessionChipHostContext.Provider value={host}>
			{children}
			<SessionMentionSheet
				request={inspected}
				store={listStore}
				currentSessionId={currentSessionId}
				homeDirectory={effectiveHomeDirectory}
				onClose={closeSheet}
				onOpen={open}
			/>
			{Platform.OS === "web" && hovered !== null && inspected === null ? (
				<SessionMentionHoverCard
					request={hovered}
					store={listStore}
					currentSessionId={currentSessionId}
					homeDirectory={effectiveHomeDirectory}
					onPointerEnter={clearCloseTimer}
					onPointerLeave={() => hoverLeave(hovered.sessionId)}
					onDismiss={dismissHover}
					onOpen={open}
				/>
			) : null}
		</SessionChipHostContext.Provider>
	);
}
