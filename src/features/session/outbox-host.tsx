import { useEffect, useRef, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import {
	getStartupAuthorization,
	subscribeStartupAuthorization,
} from "@/connection/startup-authorization";
import {
	useConnection,
	useConnectionState,
} from "@/features/auth/connection-provider";
import { deliveryFor } from "@/features/cloud-session/cloud-delivery";
import { deviceStore } from "@/features/session/device-storage";
import { envelopeStoreFor } from "@/features/session/envelope-store";
import {
	OUTBOX_INDEX_KEY,
	OUTBOX_KEY_PREFIX,
	type OutboxLedger,
	outbox,
} from "@/features/session/outbox";
import { scopedStore } from "@/features/session/scoped-storage";
import { isUsable } from "@/state/connection-store";

/**
 * Connects the process-wide outbox (`outbox.ts`) to the app's lifecycle. Root-
 * mounted beside the other headless hosts in `app/_layout.tsx`, inside
 * `ConnectionProvider`, so it outlives every screen — the property that lets a
 * send continue after the reader leaves its conversation.
 *
 * Three jobs, and only these:
 *
 * - hand the outbox the CURRENT relay client (a renewed credential or a
 *   switched route replaces it; a retry must not use a stale one);
 * - resume every send the outbox owned (its ledger, `OutboxLedger`) when a
 *   client becomes usable — the relaunch path: the envelope survived the kill
 *   in device storage, and the row is repainted from it before the attempt;
 * - on every return to the foreground, nudge waiting sends (skipping their
 *   backoff, since iOS froze the timers while suspended) and pick up any
 *   owned send not running in this process yet.
 *
 * A change of authorization scope (sign-out, account switch) abandons every
 * job without touching storage; the auth layer owns that purge.
 */
export function OutboxHost(): null {
	const connection = useConnection();
	const grant = connection.cloudGrant;
	useEffect(() => {
		if (!grant?.current()) return;
		const delivery = deliveryFor(grant);
		const resume = () => {
			if (!grant.current()) return;
			delivery.queue.onForeground();
			// An unreadable vault keeps the envelope for a later foreground.
			void delivery.resume().catch(() => undefined);
		};
		resume();
		const sub = AppState.addEventListener("change", (state) => {
			if (state === "active") resume();
		});
		return () => {
			sub.remove();
			delivery.close();
		};
	}, [grant]);
	const usable = useConnectionState((state) => isUsable(state));
	/* Subscribed so a route switch re-renders this host: `relay()` reads a ref,
	 *  and a live→live swap would otherwise leave the outbox the old client. */
	useConnectionState((state) => state.route);
	const client = usable ? connection.relay() : null;
	const scope =
		useSyncExternalStore(
			subscribeStartupAuthorization,
			getStartupAuthorization,
			getStartupAuthorization,
		)?.scope ?? null;

	// biome-ignore lint/correctness/useExhaustiveDependencies: `scope` is a TRIGGER — the cleanup runs when the identity changes, abandoning the old identity's jobs.
	useEffect(() => {
		return () => outbox.abandonAll();
	}, [scope]);

	useEffect(() => {
		outbox.setLedger(scope === null ? null : ledgerFor(scope));
	}, [scope]);

	useEffect(() => {
		outbox.setClient(client);
		if (client !== null && scope !== null) void resumeHeld(scope);
	}, [client, scope]);

	const sawBackgroundRef = useRef(AppState.currentState === "background");
	useEffect(() => {
		const subscription = AppState.addEventListener("change", (state) => {
			if (state === "background") {
				sawBackgroundRef.current = true;
				return;
			}
			// Only real `background -> active` wakes should nudge held outbox sends
			// (brief `inactive -> active` transitions like Face ID / Control Center
			// never froze JS timers or dropped sockets).
			if (state !== "active" || !sawBackgroundRef.current) return;
			sawBackgroundRef.current = false;
			outbox.onForeground();
			if (client !== null && scope !== null) void resumeHeld(scope);
		});
		return () => subscription.remove();
	}, [client, scope]);

	return null;
}

/** Per-scope serialization queue for `OUTBOX_INDEX_KEY` read-modify-writes so
 *  concurrent `add`/`remove` calls never lose a session id. */
const indexChains = new Map<string, Promise<unknown>>();
function serializeIndex<T>(scope: string, work: () => Promise<T>): Promise<T> {
	const previous = indexChains.get(scope) ?? Promise.resolve();
	const next = previous.then(work, work);
	const settled = next.then(
		() => undefined,
		() => undefined,
	);
	indexChains.set(scope, settled);
	void settled.finally(() => {
		if (indexChains.get(scope) === settled) indexChains.delete(scope);
	});
	return next;
}

function parseOutboxIndex(raw: string): string[] | null {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return null;
		const seen = new Set<string>();
		for (const item of parsed) {
			if (typeof item === "string" && item.length > 0 && item !== "index") {
				seen.add(item);
			}
		}
		return [...seen];
	} catch {
		return null;
	}
}

/** Reads the O(1) outbox index when present, or performs a one-time legacy
 *  migration scan of `OUTBOX_KEY_PREFIX` marks and persists the index. */
async function readOrMigrateOutboxIndex(scope: string): Promise<string[]> {
	const store = scopedStore(deviceStore, scope);
	const raw = await store.get(OUTBOX_INDEX_KEY);
	if (raw !== null) {
		const parsed = parseOutboxIndex(raw);
		if (parsed !== null) return parsed;
	}
	const keys = await store.keys();
	const ids = [
		...new Set(
			keys
				.filter(
					(key) =>
						key.startsWith(OUTBOX_KEY_PREFIX) && key !== OUTBOX_INDEX_KEY,
				)
				.map((key) => key.slice(OUTBOX_KEY_PREFIX.length))
				.filter((id) => id !== "" && id !== "index"),
		),
	];
	// Persist the migrated index best-effort so every subsequent wake is O(1)
	// (1 decrypt instead of scanning and decrypting every key in deviceStore).
	await store.set(OUTBOX_INDEX_KEY, JSON.stringify(ids)).catch(() => {});
	return ids;
}

/** The outbox's ownership marks, in this identity's scoped device storage. */
export function ledgerFor(scope: string): OutboxLedger {
	const store = scopedStore(deviceStore, scope);
	return {
		add: (sessionId) =>
			serializeIndex(scope, async () => {
				const ids = await readOrMigrateOutboxIndex(scope);
				if (!ids.includes(sessionId)) ids.push(sessionId);
				await Promise.all([
					store.set(`${OUTBOX_KEY_PREFIX}${sessionId}`, "1"),
					store.set(OUTBOX_INDEX_KEY, JSON.stringify(ids)),
				]);
			}),
		remove: (sessionId) =>
			serializeIndex(scope, async () => {
				const ids = await readOrMigrateOutboxIndex(scope);
				const next = ids.filter((id) => id !== sessionId);
				await Promise.all([
					store.remove(`${OUTBOX_KEY_PREFIX}${sessionId}`),
					store.set(OUTBOX_INDEX_KEY, JSON.stringify(next)),
				]);
			}),
	};
}

/** Every session the outbox owned under this scope (its ledger index), handed
 *  to `resume`. Best effort: unreadable storage leaves the composer's own
 *  retained-retry path, which reads the same envelope on mount. */
export async function resumeHeld(scope: string): Promise<void> {
	try {
		const ids = await serializeIndex(scope, () =>
			readOrMigrateOutboxIndex(scope),
		);
		const held = ids.map((sessionId) => ({
			sessionId,
			envelopes: envelopeStoreFor(sessionId, scope),
		}));
		await outbox.resume(held);
	} catch {
		/* See the doc comment. */
	}
}
