import {
	type BadgeSource,
	clearBadgeSource,
	setBadgeSource,
} from "@/notifications/app-badge";
import type {
	BackgroundUnreadScope,
	UnreadSnapshot,
} from "@/notifications/background-clear";
import type { TeamBridgeState } from "@/team-bridge/store";

/**
 * Team Bridge's contribution to the app icon badge (`src/notifications/app-badge.ts`
 * owns the badge; this only decides what Team Bridge reports).
 *
 * The number is the hub's account-wide unread total — the same read the drawer's
 * Bridge badge paints (`refreshUnread`), so the icon and the in-app count agree.
 * Muted conversations are already excluded by the hub; `mention` ones still count,
 * matching the hub's own unread rule.
 */
export const TEAM_BRIDGE_BADGE: BadgeSource = "teamBridge";

/**
 * Pure: what one store state says about the badge.
 *  - a number  → report it;
 *  - `"clear"` → this account can no longer see Bridge (signed out, or no plan):
 *    the badge must not keep claiming messages the reader cannot open;
 *  - `null`    → nothing known (first read in flight, a failed read, a transient
 *    `unavailable`/`update_required` gate): leave the last number standing.
 */
export function teamBridgeBadge(
	state: Pick<TeamBridgeState, "gate" | "unreadKnown" | "totalUnread"> & {
		crossingPendingCount?: number;
	},
): number | "clear" | null {
	const crossing = Math.max(0, state.crossingPendingCount ?? 0);
	if (state.gate === "signed_out") return "clear";
	if (state.gate === "plan_required") return crossing > 0 ? crossing : "clear";
	if (state.unreadKnown) return state.totalUnread + crossing;
	if (crossing > 0) return crossing;
	return null;
}

/** Apply one decision to the badge owner. */
export function applyTeamBridgeBadge(
	decision: number | "clear" | null,
): Promise<void> | undefined {
	if (decision === null) return undefined;
	return decision === "clear"
		? clearBadgeSource(TEAM_BRIDGE_BADGE)
		: setBadgeSource(TEAM_BRIDGE_BADGE, decision);
}

/**
 * Follow a store: apply the current decision now and on every change that moves
 * it. Returns the unsubscribe. The provider calls `clearBadgeSource` itself on
 * teardown (account switch), because a store that is merely retired never
 * publishes the reset state that would clear it.
 */
export function followTeamBridgeBadge(store: {
	getState(): TeamBridgeState;
	subscribe(listener: (state: TeamBridgeState) => void): () => void;
}): () => void {
	let last = teamBridgeBadge(store.getState());
	void applyTeamBridgeBadge(last);
	return store.subscribe((state) => {
		const next = teamBridgeBadge(state);
		if (next === last) return;
		last = next;
		void applyTeamBridgeBadge(next);
	});
}

/**
 * The signed-in store as the background notification task sees it
 * (`src/notifications/background-clear.ts`). The task re-reads unread through
 * `refreshUnread` — never around it — so the store's single-flight and
 * generation check still decide whether a late answer may land, and the badge
 * still moves only through `followTeamBridgeBadge` → `app-badge.ts`.
 *
 * `refreshUnread` resolves to a snapshot only when an account-unread read
 * PUBLISHED during the call: `unreadReads` rises only on that read's success
 * path. A conversation patch also replaces `organizations` and `totalUnread`
 * while `unreadKnown` is already true, so the array alone cannot prove the
 * read landed (review R1-m1). A dropped, failed or gate-reset read resolves
 * `null`, and the task dismisses nothing on it.
 */
export function backgroundUnreadScope(scope: {
	store: {
		getState(): TeamBridgeState;
		subscribe(
			listener: (state: TeamBridgeState, previous: TeamBridgeState) => void,
		): () => void;
	};
	actions: { refreshUnread(current?: () => boolean): Promise<void> };
	isActive(): boolean;
}): BackgroundUnreadScope {
	return {
		isActive: () => scope.isActive(),
		async refreshUnread(
			current?: () => boolean,
		): Promise<UnreadSnapshot | null> {
			let landed: UnreadSnapshot | null = null;
			const stop = scope.store.subscribe((state, previous) => {
				if (state.gate === "signed_out" || state.gate === "plan_required") {
					landed = null;
					return;
				}
				if (
					state.unreadKnown &&
					!state.unreadFailed &&
					state.unreadReads > previous.unreadReads
				) {
					landed = {
						total: state.totalUnread,
						byTenant: new Map(
							state.organizations.map((o) => [o.tenantId, o.unread]),
						),
					};
				}
			});
			try {
				await scope.actions.refreshUnread(current);
			} finally {
				stop();
			}
			return scope.isActive() ? landed : null;
		},
	};
}
