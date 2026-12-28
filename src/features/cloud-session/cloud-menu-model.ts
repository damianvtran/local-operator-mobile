/**
 * Pure long-press menu model for a Radient Cloud sidebar row (RFC §5 L279/L282,
 * §7.2 L415, §7.3 L462, §7.4 L570).
 *
 * Omits `Move to device` / `Recall` / `Tags` entirely on cloud rows (never
 * disabled grey rows). Compute and lifecycle actions branch on server status:
 * - `capacity_unavailable` (SLEEPING): `Try again` (`/wake` unchanged) AND explicit
 *   `Switch to Faster` (`PATCH {compute_mode:"fast"}` then `/wake` — the ONLY
 *   menu item that pairs PATCH with immediate wake, behind its explicit label).
 * - SLEEPING (`hibernated` / `capacity_unavailable`): `Compute speed on next wake`
 *   options `Cheaper`/`Faster` — BOTH perform `PATCH {compute_mode}` ONLY and
 *   NEVER call `/wake` (an "on next wake" menu must never start paid compute now).
 * - Active rows: `running` offers `Stop the running turn` (`/stop interrupt`),
 *   `provisioning` offers `Cancel start` (`/stop hibernate`); both offer
 *   `Start new chat with {speed}` (opens a NEW draft, never mutates live speed).
 * - All non-deleting rows: `Pin`/`Unpin`, rename (`PATCH title`) and `Delete`
 *   (`DELETE` after `delete_confirm.body` confirmation), then `Open`.
 *   Labels reuse existing localized catalogue strings — zero English literals.
 */

import type { CloudClient, CloudComputeMode } from "@/connection/cloud-client";
import { normalizeCloudStatus } from "@/connection/cloud-endpoints";
import { t } from "@/i18n";
import { cloudRefusalCopy } from "./cloud-refusal";
import {
	bareCloudSessionId,
	cloudStatusOf,
	isCloudRowSleeping,
} from "./cloud-row-model";

export type CloudMenuActionKind =
	| "try_again"
	| "switch_fast"
	| "next_wake_cheap"
	| "next_wake_fast"
	| "new_chat_cheap"
	| "new_chat_fast"
	| "pin"
	| "rename"
	| "stop_turn"
	| "cancel_start"
	| "delete"
	| "open";

export interface CloudMenuItem {
	key: CloudMenuActionKind;
	label: string;
	/** Group label rendered above compute options (e.g. `Compute speed on next wake`). */
	groupLabel?: string;
}

function rowTitleOf(row: unknown): string {
	if (row !== null && typeof row === "object") {
		const name = (row as { conversation_name?: unknown }).conversation_name;
		if (typeof name === "string" && name.trim() !== "") return name.trim();
	}
	return t("mobile.cloud_session.name");
}

/** Localized rename dialog/menu label (`Edit {name}` from projects catalogue). */
export function cloudRenameLabel(row: unknown): string {
	return t("mobile.projects.milestone.edit_label", {
		name: rowTitleOf(row),
	});
}

export function cloudMenuItems(row: unknown): CloudMenuItem[] {
	const items: CloudMenuItem[] = [];
	const status = normalizeCloudStatus(cloudStatusOf(row));
	const cheaper = t("mobile.cloud_session.tier.cheaper_title");
	const faster = t("mobile.cloud_session.tier.faster_title");

	if (status === "capacity_unavailable") {
		items.push(
			{
				key: "try_again",
				label: t("mobile.cloud_session.remedy.try_again"),
			},
			{
				key: "switch_fast",
				label: t("mobile.cloud_session.spot.switch_fast"),
			},
		);
	}

	if (isCloudRowSleeping(row) && status !== "capacity_unavailable") {
		const groupLabel = t("mobile.cloud_session.compute.next_wake");
		items.push(
			{ key: "next_wake_cheap", label: cheaper, groupLabel },
			{ key: "next_wake_fast", label: faster, groupLabel },
		);
	} else if (
		status !== "failed" &&
		status !== "deleting" &&
		status !== "capacity_unavailable"
	) {
		items.push(
			{
				key: "new_chat_cheap",
				label: t("mobile.cloud_session.compute.new_chat", { speed: cheaper }),
			},
			{
				key: "new_chat_fast",
				label: t("mobile.cloud_session.compute.new_chat", { speed: faster }),
			},
		);
		if (status === "running") {
			items.push({
				key: "stop_turn",
				label: t("mobile.session.composer.stop_turn_label"),
			});
		} else if (status === "provisioning") {
			items.push({
				key: "cancel_start",
				label: t("mobile.cloud_session.starting.cancel"),
			});
		}
	}

	if (status === "deleting") {
		return items;
	}

	const pinned =
		row !== null &&
		typeof row === "object" &&
		(row as { pinned?: unknown }).pinned === true;
	items.push(
		{
			key: "pin",
			label: pinned
				? t("mobile.sidebar.menu.unpin")
				: t("mobile.sidebar.menu.pin"),
		},
		{ key: "rename", label: cloudRenameLabel(row) },
		{ key: "delete", label: t("mobile.projects.detail.delete_confirm") },
		{ key: "open", label: t("mobile.sidebar.menu.open") },
	);
	return items;
}

/** Explicit PATCH-then-/wake helper for the explicit `Switch to Faster` action. */
export async function switchSleepingRowToFaster(
	client: Pick<CloudClient, "patchSession" | "wake">,
	sessionId: string,
): Promise<void> {
	await client.patchSession(sessionId, { compute_mode: "fast" });
	await client.wake(sessionId);
}

export type CloudMenuOutcome =
	| { kind: "done"; toast?: string; error?: boolean }
	| { kind: "open_new_draft"; computeMode: CloudComputeMode };

export interface CloudMenuDeps {
	client: CloudClient;
	accountId: string;
	onSummaryChanged?: () => void;
	refreshList: () => Promise<unknown> | unknown;
	onRefetchRow?: () => Promise<unknown>;
	/** New title for `rename` (UI collects text before calling). */
	renameTitle?: string;
}

/**
 * Runs one menu item against the real cloud client. `delete` executes the
 * confirmed DELETE — the UI layer MUST show `delete_confirm.body` confirmation
 * before passing `"delete"` here. Refusal toasts always come from
 * `cloudRefusalCopy` (never raw server prose or codes).
 */
export async function executeCloudMenuItem(
	sessionId: string,
	pinned: boolean,
	item: CloudMenuActionKind,
	deps: CloudMenuDeps,
): Promise<CloudMenuOutcome> {
	const { client } = deps;
	const bareSid = bareCloudSessionId(sessionId);
	const syncStore = async (
		fn: (
			store: typeof import("./cloud-session-list").cloudSessionListStore,
		) => void,
	) => {
		const { cloudSessionListStore } = await import("./cloud-session-list");
		fn(cloudSessionListStore);
	};
	try {
		switch (item) {
			case "open":
				return { kind: "done" };
			case "new_chat_cheap":
				return { kind: "open_new_draft", computeMode: "cheap" };
			case "new_chat_fast":
				return { kind: "open_new_draft", computeMode: "fast" };
			case "try_again":
				await client.wake(bareSid);
				deps.onSummaryChanged?.();
				return { kind: "done" };
			case "switch_fast":
				await switchSleepingRowToFaster(client, bareSid);
				deps.onSummaryChanged?.();
				return { kind: "done" };
			case "next_wake_fast":
				// Under "Compute speed on next wake": PATCH ONLY — never /wake.
				await client.patchSession(bareSid, { compute_mode: "fast" });
				deps.onSummaryChanged?.();
				return { kind: "done" };
			case "next_wake_cheap":
				await client.patchSession(bareSid, { compute_mode: "cheap" });
				deps.onSummaryChanged?.();
				return { kind: "done" };
			case "pin": {
				const next = await client.patchSession(bareSid, { pinned: !pinned });
				await syncStore((store) =>
					store.getState().upsertRow(deps.accountId, next),
				);
				deps.onSummaryChanged?.();
				return { kind: "done" };
			}
			case "rename": {
				const title = deps.renameTitle?.trim() ?? "";
				if (title === "") return { kind: "done" };
				const next = await client.patchSession(bareSid, { title });
				await syncStore((store) =>
					store.getState().upsertRow(deps.accountId, next),
				);
				deps.onSummaryChanged?.();
				return { kind: "done" };
			}
			case "stop_turn":
				await client.stop(bareSid, "interrupt");
				deps.onSummaryChanged?.();
				return { kind: "done" };
			case "cancel_start":
				await client.stop(bareSid, "hibernate");
				deps.onSummaryChanged?.();
				return { kind: "done" };
			case "delete":
				await client.deleteSession(bareSid);
				await syncStore((store) =>
					store.getState().removeRow(deps.accountId, bareSid),
				);
				deps.onSummaryChanged?.();
				return { kind: "done" };
		}
	} catch (cause) {
		const refusal = cloudRefusalCopy(cause);
		if (refusal.silent) return { kind: "done" };
		if (
			cause instanceof Error &&
			"code" in cause &&
			cause.code === "session_running"
		) {
			await deps.onRefetchRow?.().catch(() => undefined);
			deps.onSummaryChanged?.();
			// L570: silent summary refetch + inline `compute.next_wake` group header
			// already states the fact; never toast a bare fragment without context.
			return { kind: "done" };
		}
		await deps.onRefetchRow?.().catch(() => undefined);
		deps.onSummaryChanged?.();
		return { kind: "done", toast: refusal.message, error: true };
	}
}
