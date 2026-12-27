/**
 * Pure long-press menu model for a Radient Cloud sidebar row (RFC §5 L279/L282,
 * §7.3 L415, §7.4 L570).
 *
 * Omits `Move to device` / `Recall` / `Tags` entirely on cloud rows (never
 * disabled grey rows). Compute actions branch on lifecycle:
 * - SLEEPING (`hibernated` / `capacity_unavailable`): `Compute speed on next wake`
 *   options `Cheaper`/`Faster`; `Faster` performs `PATCH {compute_mode:"fast"}`
 *   THEN `POST /wake` `{}` explicitly so the row wakes on on-demand capacity.
 *   On `capacity_unavailable`, `Try again` (`remedy.try_again`) calls `/wake`.
 * - Active (`provisioning` / `running` / `hibernating` / `reclaiming`): `Start new
 *   chat with {speed}` opens a NEW draft pre-set to that speed (never mutates
 *   the live session's `compute_mode`).
 */

import type { CloudClient, CloudComputeMode } from "@/connection/cloud-client";
import { normalizeCloudStatus } from "@/connection/cloud-endpoints";
import { t } from "@/i18n";
import { cloudRefusalCopy } from "./cloud-refusal";
import { cloudStatusOf, isCloudRowSleeping } from "./cloud-row-model";

export type CloudMenuActionKind =
	| "try_again"
	| "next_wake_cheap"
	| "next_wake_fast"
	| "new_chat_cheap"
	| "new_chat_fast"
	| "pin"
	| "open";

export interface CloudMenuItem {
	key: CloudMenuActionKind;
	label: string;
	/** Group label rendered above compute options (e.g. `Compute speed on next wake`). */
	groupLabel?: string;
}

export function cloudMenuItems(row: unknown): CloudMenuItem[] {
	const items: CloudMenuItem[] = [];
	const status = normalizeCloudStatus(cloudStatusOf(row));
	const cheaper = t("mobile.cloud_session.tier.cheaper_title");
	const faster = t("mobile.cloud_session.tier.faster_title");

	if (status === "capacity_unavailable") {
		items.push({
			key: "try_again",
			label: t("mobile.cloud_session.remedy.try_again"),
		});
	}

	if (isCloudRowSleeping(row)) {
		const groupLabel = t("mobile.cloud_session.compute.next_wake");
		items.push(
			{
				key: "next_wake_cheap",
				label: cheaper,
				groupLabel,
			},
			{
				key: "next_wake_fast",
				label: faster,
				groupLabel,
			},
		);
	} else if (status !== "failed" && status !== "deleting") {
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
		{
			key: "open",
			label: t("mobile.sidebar.menu.open"),
		},
	);
	return items;
}

/** Explicit PATCH-then-/wake helper (unit-tested for strict ordering). */
export async function switchSleepingRowToFaster(
	client: Pick<CloudClient, "patchSession" | "wake">,
	sessionId: string,
): Promise<void> {
	await client.patchSession(sessionId, { compute_mode: "fast" });
	await client.wake(sessionId);
}

export type CloudMenuOutcome =
	| { kind: "done"; toast?: string }
	| { kind: "open_new_draft"; computeMode: CloudComputeMode };

export interface CloudMenuDeps {
	client: CloudClient;
	accountId: string;
	onSummaryChanged?: () => void;
	refreshList: () => Promise<unknown> | unknown;
	onRefetchRow?: () => Promise<unknown>;
}

/**
 * Runs one menu item against the real cloud client. Returns a pure outcome the
 * view turns into navigation, or a user-safe toast string (ALWAYS from
 * `cloudRefusalCopy`, never raw server prose or codes).
 */
export async function executeCloudMenuItem(
	sessionId: string,
	pinned: boolean,
	item: CloudMenuActionKind,
	deps: CloudMenuDeps,
): Promise<CloudMenuOutcome> {
	const { client } = deps;
	try {
		switch (item) {
			case "open":
				return { kind: "done" };
			case "new_chat_cheap":
				return { kind: "open_new_draft", computeMode: "cheap" };
			case "new_chat_fast":
				return { kind: "open_new_draft", computeMode: "fast" };
			case "try_again":
				// RFC §5 L279: promptless `Try again` on capacity_unavailable calls `/wake`.
				await client.wake(sessionId);
				deps.onSummaryChanged?.();
				return { kind: "done" };
			case "next_wake_fast":
				// Explicit PATCH {compute_mode:"fast"} THEN POST /wake {}.
				await switchSleepingRowToFaster(client, sessionId);
				deps.onSummaryChanged?.();
				return { kind: "done" };
			case "next_wake_cheap":
				await client.patchSession(sessionId, { compute_mode: "cheap" });
				deps.onSummaryChanged?.();
				return { kind: "done" };
			case "pin":
				await client.patchSession(sessionId, { pinned: !pinned });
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
			// RFC L570: silent session-summary refetch + `compute.next_wake` hint.
			await deps.onRefetchRow?.().catch(() => undefined);
			deps.onSummaryChanged?.();
			return { kind: "done", toast: refusal.message };
		}
		// Refresh summary so row state reflects reality (e.g. 409 session_running
		// after a race), and surface verified refusal copy only.
		await deps.onRefetchRow?.().catch(() => undefined);
		deps.onSummaryChanged?.();
		return { kind: "done", toast: refusal.message };
	}
}
