import {
	connectionStore,
	currentWarmScope,
} from "@/features/auth/connection-provider";
import { sessions } from "@/features/session/runtime";
import { warmCache } from "@/features/session/warm-store";
import { sameProjectionOwner } from "@/state";

const inFlight = new Set<string>();

/**
 * Best-effort RAM hydration from the local encrypted warm cache on touch-down
 * (`onPressIn`). Strictly local disk -> RAM: NEVER opens speculative SSE
 * streams or issues any network request, and re-checks route ownership after
 * the async read before hydrating so cross-account/computer data can never leak.
 */
export function prewarmSessionFromWarmCache(sessionId: string): void {
	const scope = currentWarmScope();
	if (scope === null) return;
	const conn = connectionStore.getState();
	if (conn.route === null) return;
	const owner = {
		revision: conn.revision,
		tunnelId: conn.tunnelId,
		sessionId,
	};
	const existing = sessions.getState().entries[sessionId];
	if (
		existing !== undefined &&
		existing.projection !== null &&
		sameProjectionOwner(existing.owner ?? null, owner)
	) {
		return;
	}
	const key = `${owner.revision}:${owner.tunnelId ?? ""}:${sessionId}`;
	if (inFlight.has(key)) return;
	inFlight.add(key);
	void warmCache
		.loadSession(scope, sessionId)
		.then((cached) => {
			if (!cached) return;
			const nowConn = connectionStore.getState();
			const nowScope = currentWarmScope();
			if (
				nowScope === null ||
				nowScope.accountId !== scope.accountId ||
				nowScope.routeKey !== scope.routeKey ||
				nowConn.revision !== owner.revision ||
				nowConn.tunnelId !== owner.tunnelId
			) {
				return;
			}
			sessions
				.getState()
				.hydrate(sessionId, cached.projection, owner, cached.savedAt);
		})
		.catch(() => {})
		.finally(() => {
			inFlight.delete(key);
		});
}
