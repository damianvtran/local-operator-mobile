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
	retainCloudSummary,
} from "@/connection/cloud-client";
import {
	SESSION_READ_MAX_PAGES,
	SESSION_READ_PAGE_LIMIT,
} from "@/features/session/session-notifications-read";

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
	authFailed: boolean;
	actionError: {
		sessionId: string;
		/** Only a matching projected command can settle a dropped ACK. */
		commandId?: string;
		/** Owning Radient account — fences cross-account error display/clears. */
		accountId?: string | null;
		kind: string;
		code: string | null;
		status: number | null;
		retryAfterMs: number | null;
	} | null;
	setActionError: (err: CloudSessionListState["actionError"]) => void;
	clearActionError: (sessionId: string, accountId?: string | null) => void;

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
		authFailed: false,
		actionError: null,

		setAccount: (accountId) => {
			if (get().accountId === accountId) return;
			++listRequestSeq;
			set({
				accountId,
				sessions: [],
				loading: false,
				loadingAccountId: null,
				failed: false,
				loaded: false,
				lastFetchedAt: null,
				authFailed: false,
				actionError: null,
			});
		},

		setRows: (accountId, rows) => {
			if (get().accountId !== accountId) return;
			set({
				sessions: rows.map(retainCloudSummary),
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
			const safe = retainCloudSummary(row);
			const idx = current.findIndex((r) => r.session_id === row.session_id);
			const next =
				idx >= 0
					? current.map((r, i) => (i === idx ? { ...r, ...safe } : r))
					: [safe, ...current];
			set({ sessions: next });
		},

		removeRow: (accountId, sessionId) => {
			if (get().accountId !== accountId) return;
			set({
				sessions: get().sessions.filter((r) => r.session_id !== sessionId),
			});
		},

		refresh: async (client, accountId) => {
			// Only the account lifecycle can rebind. A late menu callback from A
			// must not put its list back on screen after B signs in.
			if (!accountId || get().accountId !== accountId) return;
			const seq = ++listRequestSeq;
			const before = get().sessions;
			set({ loading: true, loadingAccountId: accountId });
			try {
				// Reuse the mobile foreground session-read budget (5 × 100). Only
				// exhaustion proves absence: a repeated cursor, cap or dropped page
				// must not delete older account rows. First page wins at boundaries.
				const rows = new Map<string, CloudSessionSummary>();
				const cursors = new Set<string>();
				let cursor: string | undefined;
				let complete = false;
				for (let page = 0; page < SESSION_READ_MAX_PAGES; page++) {
					try {
						const res = await client.listSessions({
							limit: SESSION_READ_PAGE_LIMIT,
							cursor,
						});
						if (get().accountId !== accountId || seq !== listRequestSeq) return;
						for (const row of res.sessions)
							if (!rows.has(row.session_id))
								rows.set(row.session_id, retainCloudSummary(row));
						cursor = res.next_cursor || undefined;
						if (!cursor?.trim()) {
							complete = true;
							break;
						}
						if (cursors.has(cursor)) break;
						cursors.add(cursor);
					} catch (error) {
						if (
							page === 0 ||
							(isCloudError(error) &&
								(error.kind === "sign_in" ||
									error.kind === "preview_not_enabled" ||
									error.status === 401 ||
									error.status === 404))
						)
							throw error;
						if (get().accountId !== accountId || seq !== listRequestSeq) return;
						break;
					}
				}
				if (!complete)
					for (const row of before)
						if (!rows.has(row.session_id)) rows.set(row.session_id, row);
				// A delayed poll must not replace a newer SSE row, undo a
				// deletion or erase a just-created chat while the request flew.
				const current = get().sessions;
				const after = new Map(current.map((row) => [row.session_id, row]));
				const original = new Map(before.map((row) => [row.session_id, row]));
				const sessions =
					current === before
						? [...rows.values()]
						: [
								...current.filter(
									(row) => original.get(row.session_id) !== row,
								),
								...[...rows.values()].filter(
									(row) =>
										original.get(row.session_id) === after.get(row.session_id),
								),
							];
				set({
					sessions,
					loading: false,
					loadingAccountId: null,
					failed: !complete,
					loaded: true,
					lastFetchedAt: Date.now(),
					authFailed: false,
				});
			} catch (cause) {
				if (get().accountId !== accountId || seq !== listRequestSeq) return;
				// Non-allowlisted (`preview_not_enabled`) hides cloud surfaces cleanly.
				if (
					isCloudError(cause) &&
					(cause.kind === "preview_not_enabled" || cause.status === 404)
				) {
					set({
						sessions: [],
						loading: false,
						failed: false,
						loaded: true,
						authFailed: false,
					});
					return;
				}
				const isAuth =
					(isCloudError(cause) && cause.kind === "sign_in") ||
					(typeof cause === "object" &&
						cause !== null &&
						"status" in cause &&
						(cause as { status?: number | null }).status === 401);
				set({
					loading: false,
					failed: true,
					loaded: true,
					...(isAuth ? { authFailed: true } : {}),
				});
			}
		},

		reset: () => {
			++listRequestSeq;
			set({
				accountId: null,
				loadingAccountId: null,
				loading: false,
				failed: false,
				loaded: false,
				sessions: [],
				lastFetchedAt: null,
				authFailed: false,
				actionError: null,
			});
		},
		setActionError: (err) => {
			if (
				err !== null &&
				err.accountId != null &&
				get().accountId !== err.accountId
			) {
				return;
			}
			set({ actionError: err });
		},
		clearActionError: (sessionId: string, accountId?: string | null) => {
			const cur = get().actionError;
			if (cur === null || cur.sessionId !== sessionId) return;
			if (
				accountId !== undefined &&
				(accountId === null ||
					get().accountId !== accountId ||
					(cur.accountId != null && cur.accountId !== accountId))
			) {
				return;
			}
			set({ actionError: null });
		},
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

export function selectFencedCloudActionError(
	state: Pick<CloudSessionListState, "accountId" | "actionError">,
	accountId: string | null,
	sessionId: string,
): NonNullable<CloudSessionListState["actionError"]> | undefined {
	if (
		accountId === null ||
		accountId === "" ||
		state.accountId === null ||
		state.accountId !== accountId ||
		state.actionError === null ||
		state.actionError.sessionId !== sessionId ||
		(state.actionError.accountId != null &&
			state.actionError.accountId !== accountId)
	) {
		return undefined;
	}
	return state.actionError;
}

export const EMPTY_CLOUD_SUMMARIES: readonly CloudSessionSummary[] =
	Object.freeze([]);

/**
 * Synchronous render-time account fence (Reviewer M4): account B's first render
 * NEVER sees account A's cached rows while the store still holds them. Returns
 * the module-level EMPTY_CLOUD_SUMMARIES constant when unfenced so Zustand's
 * reference-identity check never re-render loops.
 */
export function selectFencedCloudSummaries(
	state: {
		accountId: string | null;
		sessions: readonly CloudSessionSummary[];
	},
	opts: {
		cloudAvailable: boolean;
		radientSignedIn: boolean;
		cloudAccountId: string | null;
	},
): readonly CloudSessionSummary[] {
	if (
		!opts.cloudAvailable ||
		!opts.radientSignedIn ||
		opts.cloudAccountId === null ||
		state.accountId !== opts.cloudAccountId
	) {
		return EMPTY_CLOUD_SUMMARIES;
	}
	return state.sessions;
}
