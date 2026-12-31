/** Cloud v1 has no decision transport. Carry display facts, not an actionable
 * PendingRequest, question contents, proof material or secret input. An absent
 * field is not a clear: gateway status frames and reconnect snapshots are sparse.
 * This state belongs to one authenticated stream, never a device-wide store. */
export function cloudWaitKind(projection: {
	pending_count: number;
	asks_open?: number;
}) {
	if (projection.pending_count > 0) return "approval";
	if (
		"cloudResponseRequired" in projection &&
		projection.cloudResponseRequired === true
	)
		return "response";
	// Unlike the legacy blocking slot, a queued ask need not stop the agent.
	return (projection.asks_open ?? 0) > 0 ? "question" : null;
}
// Only a lifecycle transition is authoritative: unrecognised status strings
// and one-off busy/turn flags say nothing about a human decision.
const INACTIVE = new Set([
	"provisioning",
	"hibernating",
	"hibernated",
	"sleeping",
	"reclaiming",
	"capacity_unavailable",
	"failed",
	"deleting",
	"deleted",
]);
export class CloudWait {
	private responseRequired = false;
	private approvals = 0;
	private questions?: number;
	private generation?: number;
	private pid?: number;

	observe(row: Record<string, unknown>) {
		const {
			active_generation: g,
			pid,
			status,
			pending,
			pending_count: count,
			asks,
			asks_open: open,
		} = row;
		const replaced =
			(typeof g === "number" &&
				this.generation !== undefined &&
				g !== this.generation) ||
			(typeof pid === "number" &&
				pid > 0 &&
				this.pid !== undefined &&
				pid !== this.pid);
		const stopped =
			row.ended === true ||
			(typeof status === "string" && INACTIVE.has(status.trim().toLowerCase()));
		if (replaced || stopped) {
			this.responseRequired = false;
			this.approvals = 0;
			this.questions = undefined;
			this.pid = undefined;
		}
		if (typeof g === "number") this.generation = g;
		if (stopped) return;
		if (typeof pid === "number" && pid > 0) this.pid = pid;
		const kind =
			typeof pending === "string" || pending === null
				? pending
				: pending && typeof pending === "object" && "kind" in pending
					? pending.kind
					: row.pending_kind;
		if (kind === null || typeof kind === "string") {
			this.responseRequired = !!kind && kind !== "approval";
			this.approvals = kind === "approval" ? 1 : 0;
		}
		if (
			typeof count === "number" &&
			Number.isSafeInteger(count) &&
			count >= 0
		) {
			this.approvals = count;
			if (count > 0) this.responseRequired = false;
		}
		// A queued-ask list supersedes the legacy single-question mirror.
		if (typeof open === "number" && Number.isSafeInteger(open) && open >= 0) {
			this.questions = open;
			if (kind === "ask" || kind === undefined) this.responseRequired = false;
		} else if (Array.isArray(asks)) {
			this.questions = asks.filter((a) => a && a.status === "open").length;
			if (kind === "ask" || kind === undefined) this.responseRequired = false;
		}
	}
	get counts() {
		return {
			pending_count: this.approvals,
			...(this.questions !== undefined ? { asks_open: this.questions } : {}),
			...(this.responseRequired ? { cloudResponseRequired: true } : {}),
		};
	}
}
