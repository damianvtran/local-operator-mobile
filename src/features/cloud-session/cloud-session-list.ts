/**
 * Account-scoped Radient Cloud session list store + sidebar projection.
 *
 * Separate from `listStore` (which belongs to the active computer `route` and
 * is wiped on every route switch): cloud sessions belong to the Radient
 * `account_id`, never to one computer's tunnel. Keeping a dedicated store keyed
 * by `account_id` lets `conversations-pane` show cloud rows alongside local and
 * mesh rows in canonical sections (Pinned / Running / Today / Yesterday via
 * `arrangeSidebar`) without coupling cloud visibility to tunnel admission.
 */

import { create } from "zustand";
import {
	type CloudClient,
	type CloudSessionSummary,
	isCloudError,
} from "@/connection/cloud-client";

export {
	cloudComputeModeOf,
	cloudReasonCodeOf,
	cloudStatusOf,
	cloudSummaryToSessionSummary,
	isCloudListRow,
	isCloudRowSleeping,
	type SessionSummary,
} from "./cloud-row-model";

interface CloudSessionListState {
	accountId: string | null;
	/** Account id of an in-flight request (prevents cross-account clobber). */
	loadingAccountId: string | null;
	loading: boolean;
	failed: boolean;
	/** True once an initial answer settled (so empty list ≠ still loading). */
	loaded: boolean;
	sessions: CloudSessionSummary[];
	lastFetchedAt: number | null;

	setAccount(accountId: string | null): void;
	setRows(accountId: string, rows: readonly CloudSessionSummary[]): void;
	upsertRow(accountId: string, row: CloudSessionSummary): void;
	removeRow(accountId: string, sessionId: string): void;
	refresh(client: CloudClient, accountId: string): Promise<void>;
	reset(): void;
}

let listRequestSeq = 0;

export const cloudSessionListStore = create<CloudSessionListState>(
	(set, get) => ({
		accountId: null,
		loadingAccountId: null,
		loading: false,
		failed: false,
		loaded: false,
		sessions: [],
		lastFetchedAt: null,

		setAccount: (accountId) => {
			if (get().accountId === accountId) return;
			set({
				accountId,
				sessions: [],
				loading: false,
				loadingAccountId: null,
				failed: false,
				loaded: false,
				lastFetchedAt: null,
			});
		},

		setRows: (accountId, rows) => {
			if (get().accountId !== accountId) return;
			set({
				sessions: [...rows],
				loading: false,
				loadingAccountId: null,
				failed: false,
				loaded: true,
				lastFetchedAt: Date.now(),
			});
		},

		upsertRow: (accountId, row) => {
			if (get().accountId !== accountId) return;
			const current = get().sessions;
			const idx = current.findIndex((r) => r.session_id === row.session_id);
			const next =
				idx >= 0
					? current.map((r, i) => (i === idx ? { ...r, ...row } : r))
					: [row, ...current];
			set({ sessions: next });
		},

		removeRow: (accountId, sessionId) => {
			if (get().accountId !== accountId) return;
			set({
				sessions: get().sessions.filter((r) => r.session_id !== sessionId),
			});
		},

		refresh: async (client, accountId) => {
			if (!accountId) return;
			get().setAccount(accountId);
			const seq = ++listRequestSeq;
			set({ loading: true, loadingAccountId: accountId });
			try {
				const res = await client.listSessions({ limit: 100 });
				// Fence: only apply if still the current account and latest request.
				if (get().accountId !== accountId) return;
				if (seq !== listRequestSeq) return;
				set({
					sessions: res.sessions,
					loading: false,
					loadingAccountId: null,
					failed: false,
					loaded: true,
					lastFetchedAt: Date.now(),
				});
			} catch (cause) {
				if (get().accountId !== accountId || seq !== listRequestSeq) return;
				// Non-allowlisted (`preview_not_enabled`) hides cloud surfaces cleanly.
				if (isCloudError(cause) && cause.kind === "preview_not_enabled") {
					set({ sessions: [], loading: false, failed: false, loaded: true });
					return;
				}
				set({ loading: false, failed: true, loaded: true });
			}
		},

		reset: () =>
			set({
				accountId: null,
				loadingAccountId: null,
				loading: false,
				failed: false,
				loaded: false,
				sessions: [],
				lastFetchedAt: null,
			}),
	}),
);

export function findCloudSummary(
	accountId: string | null,
	sessionId: string,
): CloudSessionSummary | undefined {
	const s = cloudSessionListStore.getState();
	if (accountId !== null && s.accountId !== accountId) return undefined;
	return s.sessions.find((row) => row.session_id === sessionId);
}
