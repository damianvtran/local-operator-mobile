/**
 * Pure projection of Radient Cloud session summaries onto `SessionSummary` rows
 * for the canonical sidebar (`arrangeSidebar` → Pinned / Running / Today /
 * Yesterday) — zero React Native or zustand imports so Node tests and
 * `session-navigation.ts` can import it without cycles.
 */

import {
	type CloudComputeMode,
	type CloudSessionSummary,
	cloudEpochSeconds,
} from "@/connection/cloud-client";
import {
	isCloudSleepingRow,
	normalizeCloudStatus,
} from "@/connection/cloud-endpoints";
import { parsePayload } from "@/contracts/parse";
import type { Payload } from "@/contracts/schemas";
import { t } from "@/i18n";

export type SessionSummary = Payload<"sessionSummary">;

/** Tag key preserved by `sessionSummarySchema` (`looseObject`) on our rows. */
const CLOUD_ROW_TAG = "cloud" as const;

export function isCloudListRow(row: unknown): boolean {
	return (
		row !== null &&
		typeof row === "object" &&
		(row as Record<string, unknown>)[CLOUD_ROW_TAG] === true
	);
}

export function cloudStatusOf(row: unknown): string {
	if (!row || typeof row !== "object") return "";
	const s = (row as Record<string, unknown>).cloud_status;
	return typeof s === "string" ? s : "";
}

export function cloudComputeModeOf(row: unknown): CloudComputeMode {
	if (!row || typeof row !== "object") return "fast";
	return (row as Record<string, unknown>).cloud_compute_mode === "cheap"
		? "cheap"
		: "fast";
}

export function cloudReasonCodeOf(row: unknown): string | null {
	if (!row || typeof row !== "object") return null;
	const c = (row as Record<string, unknown>).cloud_reason_code;
	return typeof c === "string" ? c : null;
}

export function isCloudRowSleeping(row: unknown): boolean {
	return isCloudSleepingRow(cloudStatusOf(row));
}

/**
 * Map a server `CloudSessionSummary` into a `SessionSummary` the shared sidebar
 * arranges in canonical sections. `ended` stays `false` so hibernated (`SLEEPING`)
 * cloud rows are never hidden by "hide ended" — they are wakeable conversations.
 */
/** Sidebar/row namespace prefix so a cloud id can never collide with a local id. */
export const CLOUD_ROW_ID_PREFIX = "cloud:";

export function cloudRowSessionId(rawId: string): string {
	const bare = bareCloudSessionId(rawId);
	return `${CLOUD_ROW_ID_PREFIX}${bare}`;
}

export function bareCloudSessionId(id: string): string {
	return id.startsWith(CLOUD_ROW_ID_PREFIX)
		? id.slice(CLOUD_ROW_ID_PREFIX.length)
		: id;
}

export function cloudSummaryToSessionSummary(
	summary: CloudSessionSummary,
): SessionSummary {
	const status = normalizeCloudStatus(summary.status);
	// `status === "running"` on P3 means the VM is AWAKE, not that a turn is
	// executing. Active turn = explicit server `turn_running`/`busy` true (or
	// legacy boolean `running`/`streaming` true), never `streaming !== false`.
	// Sleeping (`hibernated`/`hibernating`/`reclaiming`/`capacity_unavailable`)
	// and idle awake VMs stay out of `Running`.
	const runningTurn =
		status === "running" &&
		(summary.turn_running === true ||
			summary.busy === true ||
			(summary.turn_running === undefined &&
				summary.busy === undefined &&
				(summary.running === true || summary.streaming === true)));
	const mtime = cloudEpochSeconds(
		summary.last_activity_at ??
			summary.updated_at ??
			summary.created_at ??
			Date.now(),
	);
	const created = cloudEpochSeconds(
		summary.created_at ?? summary.updated_at ?? Date.now(),
	);
	const modelLabel =
		typeof summary.model === "string"
			? summary.model
			: summary.model && typeof summary.model === "object"
				? String(
						(summary.model as Record<string, unknown>).name ??
							(summary.model as Record<string, unknown>).id ??
							"",
					)
				: "";
	return parsePayload("sessionSummary", {
		session_id: cloudRowSessionId(summary.session_id),
		section: "active",
		pinned: summary.pinned === true,
		conversation_name: summary.title.trim() || t("mobile.cloud_session.name"),
		model_label: modelLabel,
		streaming: runningTurn,
		running: runningTurn,
		live_state: runningTurn ? "busy" : "idle",
		mtime: mtime > 0 ? mtime : Math.floor(Date.now() / 1000),
		created_at: created > 0 ? created : Math.floor(Date.now() / 1000),
		ended: false,
		degraded: status === "failed",
		cwd: summary.repo_label ?? "",
		cloud_provisioning: status === "provisioning",
		cloud: true,
		cloud_status: summary.status,
		cloud_compute_mode: summary.compute_mode,
		cloud_reason_code: summary.reason_code ?? null,
		cloud_sleeping: isCloudSleepingRow(summary.status),
	});
}
