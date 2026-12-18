import { useEffect } from "react";

/** The Home header's title frame, fenced to the startup/route scope that
 * produced it. A session id alone is not enough: two computers can reuse an
 * id, and a late frame from the previous route must not paint on the new one. */
export type AdoptedTitleFrame = {
	scope: string;
	sessionId: string;
	title: string;
};

export type AdoptedTitleScope = {
	scope: string;
	sessionId: string | null;
};

/** Accept only a frame for the currently adopted scope. Returning the current
 * object for a duplicate lets React bail out instead of repainting Home for
 * every unchanged projection frame. */
export const acceptAdoptedTitle = (
	current: AdoptedTitleFrame | null,
	next: AdoptedTitleFrame,
	active: AdoptedTitleScope,
): AdoptedTitleFrame | null => {
	if (
		active.sessionId === null ||
		next.scope !== active.scope ||
		next.sessionId !== active.sessionId
	) {
		return current;
	}
	if (
		current?.scope === next.scope &&
		current.sessionId === next.sessionId &&
		current.title === next.title
	) {
		return current;
	}
	return next;
};

/** Only the live projection can name the header. In particular, do not fall
 * back to an unscoped list row: during a computer/route transition that row can
 * still describe the previous connection, even when its session id is reused.
 * Blank names never replace the computer chip with an empty control. */
export const adoptedTitleFor = (
	frame: AdoptedTitleFrame | null,
	active: AdoptedTitleScope,
): string => {
	if (active.sessionId === null) return "";
	return frame?.scope === active.scope && frame.sessionId === active.sessionId
		? frame.title.trim()
		: "";
};

/** Report the projection owned by StartupTranscript to its Home parent. The
 * cleanup is scoped by the callback and session id; Home additionally fences
 * the frame by route scope, so an old cleanup cannot clear a newer session. */
export function useReportAdoptedTitle(
	sessionId: string,
	title: string,
	onTitle: ((sessionId: string, title: string) => void) | undefined,
): void {
	useEffect(() => {
		onTitle?.(sessionId, title);
	}, [onTitle, sessionId, title]);
	useEffect(
		() => () => {
			onTitle?.(sessionId, "");
		},
		[onTitle, sessionId],
	);
}
