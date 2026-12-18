/**
 * Which conversation a route belongs to, and what the banner's Answer must do
 * about it. Pure, so the sub-route cases are tested without the router.
 */

import type { SessionSummary } from "@/contracts";
import { sessionLocation } from "@/features/sessions/session-navigation";

const SESSION_PATH = /^\/session\/([^/?#]+)/;
/** The conversation's own screen, and nothing under it. */
const SESSION_ROUTE = /^\/session\/[^/?#]+\/?$/;

/** The conversation a route is in: `/session/<id>` and anything under it (the
 *  agent drill-down, the video) name `<id>`; any other route is `null`. */
export const sessionIdOfPath = (path: string): string | null => {
	const match = SESSION_PATH.exec(path);
	if (match === null) return null;
	try {
		return decodeURIComponent(match[1] ?? "");
	} catch {
		return null;
	}
};

/** What Answer does about the route (the banner's request is made either way):
 *  `stay` on the conversation's own screen, `back` when a sub-screen of the SAME
 *  conversation (`/session/<id>/agent/<job>`, `/video`) is on top - the session
 *  screen is mounted under it but not focused, and the sheet only opens on a
 *  focused one - and `push` from anywhere else, so Back returns to where the
 *  reader was. */
export const answerNavigation = (
	pathname: string,
	sessionId: string,
): "stay" | "back" | "push" => {
	if (sessionIdOfPath(pathname) !== sessionId) return "push";
	return SESSION_ROUTE.test(pathname) ? "stay" : "back";
};

/** Where Answer goes, for the push AND the pop: the list row's own location, so a
 *  remote conversation keeps its `remote=1` / `owner` hints (`RemoteSessionGate`
 *  keys on them; a bare `/session/<id>` would remount it as a local one). Without
 *  a row (a peer that dropped out of the listing) the bare route is all there is. */
export const answerLocation = (
	sessionId: string,
	row: SessionSummary | undefined,
): string =>
	row === undefined
		? `/session/${encodeURIComponent(sessionId)}`
		: sessionLocation(row);
