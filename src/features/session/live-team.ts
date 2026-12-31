import { useCallback, useMemo } from "react";
import type { CommandAck, SessionProjection } from "@/contracts";
import {
	connectionStore,
	listStore,
	useConnectionState,
	useListState,
} from "@/features/auth/connection-provider";
import { relaySentence } from "@/features/session/connection-view";
import { sessions } from "@/features/session/runtime";
import type { SessionRuntime } from "@/features/session/use-session";
import { t } from "@/i18n";
import { type RelayEndpoints, RelayError } from "@/relay";
import type { ListSnapshot, ProjectionOwner } from "@/state";
import { isUsable, readEntry, sameProjectionOwner } from "@/state";

type LocalTeamProof = "adopted" | "listed";

/**
 * What the live team control reads off the owner's frame: the bound team, and
 * nothing about the turn. A running turn (or a pending approval/ask) does NOT
 * gate a switch: the owner's `/team <name>` handler (`serving.py`
 * `_team_attach_slash`, the TUI's `_team_attach_slash_result`) calls
 * `Session.attach_team`, which swaps the team brief in the volatile system tail
 * that is re-rendered on every provider step, so the switch applies at the next
 * inference boundary without starting a turn. The desktop header sends the same
 * `slash_result /team` mid-turn and only greys its menu while its OWN switch is
 * in flight — the `sending`/`waiting` latch below is that parity, not a turn gate.
 */
export type TeamFrame = { team: string };
export type LiveTeamOwner = {
	scope: ProjectionOwner;
	client: RelayEndpoints;
	pid: number;
	kind: string;
	frame: TeamFrame;
	read: () => TeamFrame | null;
	/** Runner-local roster and typed owner PATCH; never use the relay slash lane. */
	cloud?: {
		teams: readonly TeamChoice[];
		select: (name: string) => Promise<void>;
	};
};

export function liveTeamOwnerKey({ scope, pid, kind }: LiveTeamOwner): string {
	return JSON.stringify([
		scope.revision,
		scope.tunnelId,
		scope.sessionId,
		pid,
		kind,
	]);
}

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
	return { team: projection.effective_identity.team };
}

function hasLocalTeamProof(
	state: ListSnapshot,
	sessionId: string,
	proof: LocalTeamProof,
): boolean {
	// A URL or cached row cannot authorize a local write. An adopted start
	// already has direct evidence, unless the list says ownership has moved.
	let listed = false;
	for (const row of state.sessions) {
		if (row.session_id !== sessionId) continue;
		if (row.locality === "remote") return false;
		listed = true;
	}
	return (
		proof === "adopted" ||
		(listed && state.liveFrameAt !== null && !state.stale)
	);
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
	const localProved = useListState((state) =>
		hasLocalTeamProof(state, sessionId, local),
	);
	const client = runtime.source.endpoints;
	const { canActOnVisit, projection } = runtime;
	const pid = projection?.pid;
	const kind = projection?.kind;
	const read = useCallback(() => {
		if (!client || !canActOnVisit()) return null;
		// Recheck at press, not merely at render: a logout, route swap, or SSE
		// drop can land before React has withdrawn a captured press handler.
		const connection = connectionStore.getState();
		if (
			connection.revision !== scope.revision ||
			connection.tunnelId !== scope.tunnelId ||
			!isUsable(connection)
		)
			return null;
		if (!hasLocalTeamProof(listStore.getState(), sessionId, local)) return null;
		const entry = readEntry(sessions.getState(), scope.sessionId);
		if (
			!sameProjectionOwner(entry.owner, scope) ||
			!entry.connected ||
			entry.hydrated ||
			entry.awaitingSnapshot ||
			entry.projection?.session_id !== sessionId ||
			entry.projection.pid !== pid ||
			entry.projection.kind !== kind
		)
			return null;
		return liveTeamFrame(entry.projection);
	}, [local, client, canActOnVisit, scope, sessionId, pid, kind]);
	const frame =
		runtime.turnActionsReady && localProved && client
			? liveTeamFrame(projection)
			: null;
	const team = frame?.team;
	return useMemo(
		() =>
			client && pid !== undefined && kind !== undefined && team !== undefined
				? { scope, client, pid, kind, frame: { team }, read }
				: null,
		[scope, client, pid, kind, team, read],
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

export const teamReceiptAccepted = (ack: CommandAck): boolean =>
	ack.refused === false && ack.tone === "success";

type Switch =
	| { kind: "sending" | "waiting"; choice: string | null }
	| { kind: "failed"; choice: string | null; detail: string };

type Operation = {
	change: Switch | null;
	listeners: Set<() => void>;
};

// Both surfaces share the same exclusion. A hidden/unmounted picker is not a
// cancelled POST, and a reconnect is not a new owner. The client WeakMap and
// exact scope + runtime incarnation keep late receipts off replacement owners.
const operations = new WeakMap<RelayEndpoints, Map<string, Operation>>();
function operationFor(client: RelayEndpoints, key: string): Operation {
	let pool = operations.get(client);
	if (!pool) {
		pool = new Map();
		operations.set(client, pool);
	}
	let operation = pool.get(key);
	if (!operation) {
		operation = { change: null, listeners: new Set() };
		pool.set(key, operation);
	}
	return operation;
}

function releaseUnused(
	client: RelayEndpoints,
	key: string,
	operation: Operation,
) {
	if (
		operation.listeners.size === 0 &&
		(operation.change === null || operation.change.kind === "failed")
	) {
		operations.get(client)?.delete(key);
	}
}

function update(
	owner: LiveTeamOwner,
	operation: Operation,
	next: Switch | null,
) {
	operation.change = next;
	for (const listener of operation.listeners) listener();
	releaseUnused(owner.client, liveTeamOwnerKey(owner), operation);
}

export function liveTeamSwitchState(
	client: RelayEndpoints,
	key: string,
): Switch | null {
	return operations.get(client)?.get(key)?.change ?? null;
}

export function subscribeLiveTeamSwitch(
	client: RelayEndpoints,
	key: string,
	listener: () => void,
) {
	const operation = operationFor(client, key);
	operation.listeners.add(listener);
	return () => {
		operation.listeners.delete(listener);
		releaseUnused(client, key, operation);
	};
}

/** Dismiss a failed switch's detail once shown outside the sheet (composer
 *  error line). Only `failed` is cleared: an in-flight `sending`/`waiting` latch
 *  is never cancelled by dismissing an older message. */
export function dismissLiveTeamFailure(owner: LiveTeamOwner) {
	const operation = operations.get(owner.client)?.get(liveTeamOwnerKey(owner));
	if (operation?.change?.kind !== "failed") return;
	update(owner, operation, null);
}

export function checkLiveTeamSwitch(owner: LiveTeamOwner, retry = false) {
	const operation = operations.get(owner.client)?.get(liveTeamOwnerKey(owner));
	const held = operation?.change;
	if (!operation || held?.kind !== "waiting") return;
	const frame = owner.read();
	if (!frame) return;
	if (frame.team === (held.choice ?? "")) update(owner, operation, null);
	// A missing readback must not latch forever. A deliberate check can offer
	// retry after rechecking this owner, but it never automatically resends.
	else if (retry)
		update(owner, operation, {
			kind: "failed",
			choice: held.choice,
			detail: t("mobile.session.live_team.waiting"),
		});
}

/** The catalogue offers names, not control; authority is re-read before POST. */
export async function switchLiveTeam(
	owner: LiveTeamOwner,
	choice: string | null,
	catalogue: readonly TeamChoice[],
): Promise<void> {
	const key = liveTeamOwnerKey(owner);
	const held = liveTeamSwitchState(owner.client, key);
	if (held?.kind === "sending" || held?.kind === "waiting") return;
	const args = owner.cloud ? "" : teamArgs(choice);
	if (
		args === null ||
		(choice !== null && !catalogue.some((team) => team.name === choice))
	)
		return;
	const frame = owner.read();
	if (frame === null || frame.team === (choice ?? "")) return;
	const operation = operationFor(owner.client, key);
	// Publish the latch before invoking the transport, not after a render/await.
	update(owner, operation, { kind: "sending", choice });
	const fallback = t("mobile.session.live_team.failed");
	try {
		if (owner.cloud) {
			await owner.cloud.select(choice ?? "");
			update(owner, operation, { kind: "waiting", choice });
			checkLiveTeamSwitch(owner);
			return;
		}
		const ack = await owner.client.command(owner.scope.sessionId, {
			op: "slash_result",
			command: "team",
			args,
		});
		update(
			owner,
			operation,
			teamReceiptAccepted(ack)
				? { kind: "waiting", choice }
				: { kind: "failed", choice, detail: ack.detail || fallback },
		);
		checkLiveTeamSwitch(owner);
	} catch (error) {
		update(owner, operation, {
			kind: "failed",
			choice,
			detail:
				(error instanceof RelayError ? relaySentence(error) : undefined) ??
				fallback,
		});
	}
}
