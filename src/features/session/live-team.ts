import { useCallback, useMemo } from "react";
import type { CommandAck, SessionProjection } from "@/contracts";
import {
	connectionStore,
	listStore,
	useConnectionState,
	useListState,
} from "@/features/auth/connection-provider";
import { turnRunning } from "@/features/session/projection";
import { sessions } from "@/features/session/runtime";
import type { SessionRuntime } from "@/features/session/use-session";
import type { RelayEndpoints } from "@/relay";
import type { ProjectionOwner } from "@/state";
import { isUsable, readEntry, sameProjectionOwner } from "@/state";

export type LocalTeamProof = "adopted" | "listed" | null;

export type TeamFrame = { team: string; busy: boolean };
export type LiveTeamOwner = {
	scope: ProjectionOwner;
	client: RelayEndpoints;
	frame: TeamFrame;
	read: () => TeamFrame | null;
};

export function liveTeamFrame(
	projection: SessionProjection | null,
): TeamFrame | null {
	if (
		projection === null ||
		projection.pid <= 0 ||
		projection.ended ||
		projection.degraded ||
		projection.heartbeat_stale ||
		projection.effective_identity === undefined
	)
		return null;
	return {
		team: projection.effective_identity.team,
		busy: turnRunning(projection) || projection.pending != null,
	};
}

/** Share only the team reading from the route's existing owner subscription. */
export function useLiveTeamOwner(
	sessionId: string,
	runtime: Pick<
		SessionRuntime,
		"source" | "projection" | "canActOnVisit" | "turnActionsReady"
	>,
	local: LocalTeamProof,
): LiveTeamOwner | null {
	const revision = useConnectionState((state) => state.revision);
	const tunnelId = useConnectionState((state) => state.tunnelId);
	const scope = useMemo(
		() => ({ revision, tunnelId, sessionId }),
		[revision, tunnelId, sessionId],
	);
	const remote = useListState((state) =>
		state.sessions.some(
			(row) => row.session_id === sessionId && row.locality === "remote",
		),
	);
	const client = runtime.source.endpoints;
	const canActOnVisit = runtime.canActOnVisit;
	const read = useCallback(() => {
		if (!local || !client || !canActOnVisit()) return null;
		// Recheck at press, not merely at render: a logout, route swap, or SSE
		// drop can land before React has withdrawn a captured press handler.
		const connection = connectionStore.getState();
		if (
			connection.revision !== scope.revision ||
			connection.tunnelId !== scope.tunnelId ||
			!isUsable(connection)
		)
			return null;
		const row = listStore
			.getState()
			.sessions.find((row) => row.session_id === scope.sessionId);
		if (row?.locality === "remote" || (local === "listed" && row === undefined))
			return null;
		const entry = readEntry(sessions.getState(), scope.sessionId);
		if (
			!sameProjectionOwner(entry.owner, scope) ||
			!entry.connected ||
			entry.hydrated ||
			entry.awaitingSnapshot ||
			entry.projection?.session_id !== sessionId
		)
			return null;
		return liveTeamFrame(entry.projection);
	}, [local, client, canActOnVisit, scope, sessionId]);
	const frame =
		runtime.turnActionsReady && local && client && !remote
			? liveTeamFrame(runtime.projection)
			: null;
	const team = frame?.team;
	const busy = frame?.busy;
	return useMemo(
		() =>
			client && team !== undefined && busy !== undefined
				? { scope, client, frame: { team, busy }, read }
				: null,
		[scope, client, team, busy, read],
	);
}

/** A catalogue slug is exactly one literal token, never a management verb or a
 * team + request. `=` is the owner's escape, including for teams named `clear`,
 * `chart`, or `promote`. Only the separate clear action sends the bare verb. */
const TEAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export function teamArgs(team: string | null): string | null {
	if (team === null) return "clear";
	return team.trim() === team && TEAM_NAME.test(team) ? `=${team}` : null;
}

export type TeamChoice = { name: string; label?: string };

/** No start licence is consulted: that catalogue offers names, not control. */
export function liveTeamCommand(
	owner: LiveTeamOwner,
	choice: string | null,
	catalogue: readonly TeamChoice[],
): Promise<CommandAck> | null {
	const frame = owner.read();
	if (frame === null || frame.busy || frame.team === (choice ?? ""))
		return null;
	if (choice !== null && !catalogue.some((team) => team.name === choice))
		return null;
	const args = teamArgs(choice);
	return args === null
		? null
		: owner.client.command(owner.scope.sessionId, {
				op: "slash_result",
				command: "team",
				args,
			});
}

export const teamReceiptAccepted = (ack: CommandAck): boolean =>
	ack.refused === false && ack.tone === "success";
