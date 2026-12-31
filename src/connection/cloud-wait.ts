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
	// A repeated clear is still authoritative, even if it leaves the counts
	// unchanged. Conversely a busy bit or a new SSE version is not a decision.
	private order = 0;
	private lastDecision = 0;
	// Order concurrent reads by dispatch, not by response arrival. A read
	// reserves its place but does not itself count as a decision.
	reserveRead() {
		return ++this.order;
	}

	observe(row: Record<string, unknown>, order = ++this.order) {
		if (order < this.lastDecision) return;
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
			this.lastDecision = order;
			this.responseRequired = false;
			this.approvals = 0;
			this.questions = undefined;
			this.pid = undefined;
		}
		if (typeof g === "number") this.generation = g;
		if (stopped) return;
		if (typeof pid === "number" && pid > 0) this.pid = pid;
		// The daemon removes keys before applying delta.meta. A removal of the
		// queue must not release a separate blocking approval (or vice versa).
		const removed = Array.isArray(row.remove_meta) ? row.remove_meta : [];
		const removeQueue =
			removed.includes("asks") || removed.includes("asks_open");
		const removeFront =
			removed.includes("pending") || removed.includes("pending_kind");
		const kind =
			typeof pending === "string" || pending === null
				? pending
				: pending && typeof pending === "object" && "kind" in pending
					? pending.kind
					: row.pending_kind;
		const explicit = kind === null || typeof kind === "string";
		const counted =
			typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
		const tally =
			typeof open === "number" && Number.isSafeInteger(open) && open >= 0;
		const queued = tally || Array.isArray(asks);
		if (
			!explicit &&
			!counted &&
			!queued &&
			!removeQueue &&
			!removeFront &&
			!removed.includes("pending_count")
		)
			return;
		this.lastDecision = order;
		if (removeQueue) this.questions = undefined;
		if (removeFront) this.responseRequired = false;
		if (removeFront || removed.includes("pending_count")) this.approvals = 0;
		if (tally) this.questions = open;
		else if (Array.isArray(asks))
			this.questions = asks.filter((a) => a?.status === "open").length;
		// Legacy runners count questions in pending_count too. Only the typed
		// front tells us whether it is an approval, a blocking question, or a
		// nonblocking mirror of the queue. Never infer approval over a typed ask.
		if (explicit) {
			this.responseRequired =
				!!kind && kind !== "approval" && !(kind === "ask" && queued);
			this.approvals = kind === "approval" ? (counted ? count : 1) : 0;
		} else {
			if (counted) this.approvals = count;
			if (queued || (counted && count > 0)) this.responseRequired = false;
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
