/**
 * Reads what the signed-in person may know about a Vault item, once per item.
 *
 * WHY A MEMORY. Rows unmount and remount as a virtualised thread scrolls, and
 * every request counts against one per-minute budget shared with the messages
 * themselves (`client.ts`, rate limits). So a settled answer, INCLUDING a
 * failure, is kept and the scroll never asks again. There is no timer and no
 * retry: the only thing that re-reads is the person opening the details sheet,
 * which is also when a changed permission matters.
 *
 * WHOSE ANSWER. Held per hub client (one per signed-in account, `provider.tsx`)
 * and keyed by viewer as well, in memory only: a different account starts with
 * nothing, and nothing outlives the process.
 */
import { useCallback, useEffect, useReducer } from "react";
import { type HubClient, isHubError } from "@/team-bridge/client";
import type { VaultItemRef } from "@/team-bridge/contract";
import type { VaultItemOutcome } from "@/team-bridge/vault";

type Reader = Pick<HubClient, "vaultItemStatus">;
type Entry = { outcome?: VaultItemOutcome; pending?: Promise<void> };

const held = new WeakMap<Reader, Map<string, Entry>>();

function entryFor(hub: Reader, key: string): Entry {
	let entries = held.get(hub);
	if (!entries) {
		entries = new Map();
		held.set(hub, entries);
	}
	let entry = entries.get(key);
	if (!entry) {
		entry = {};
		entries.set(key, entry);
	}
	return entry;
}

/** One request at a time per item. A failed re-read REPLACES the old answer:
 *  metadata this viewer can no longer be shown to have access to is dropped. */
function read(hub: Reader, entry: Entry, ref: VaultItemRef): Promise<void> {
	entry.pending ??= hub
		.vaultItemStatus(ref.vault_id, ref.item_id)
		.then(
			(status) => {
				entry.outcome = { status };
			},
			(error: unknown) => {
				entry.outcome = { errorCode: isHubError(error) ? error.code : null };
			},
		)
		.finally(() => {
			entry.pending = undefined;
		});
	return entry.pending;
}

export function useVaultItemStatus(
	hub: Reader,
	viewerId: string,
	ref: VaultItemRef,
): { outcome: VaultItemOutcome | undefined; refresh: () => void } {
	const [, settled] = useReducer((n: number) => n + 1, 0);
	const entry = entryFor(hub, `${viewerId}:${ref.vault_id}:${ref.item_id}`);
	const refresh = useCallback(() => {
		void read(hub, entry, ref).then(settled);
	}, [hub, entry, ref]);
	useEffect(() => {
		if (!entry.outcome) refresh();
	}, [entry, refresh]);
	return { outcome: entry.outcome, refresh };
}
