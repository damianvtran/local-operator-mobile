import { isCloudError } from "@/connection/cloud-client";
import {
	type Attempt,
	answerBody,
	type CloudDecision,
	type CloudRequestApi,
	confirmedReceipt,
	type RequestItem,
	type RequestReceipt,
	type RequestSet,
	requestSetSchema,
} from "@/connection/cloud-requests";

type Result =
	| RequestReceipt
	| "sending"
	| "refused"
	| "stale"
	| "unsupported"
	| "unconfirmed";
type Outcome = { attempt: Attempt; result: Result };
export interface RequestView {
	set: RequestSet | null;
	phase: "current" | "updating" | "stale";
	outcome?: Outcome;
}
const empty: RequestView = { set: null, phase: "stale" };
function sameRevision(
	first: RequestSet,
	next: Pick<
		RequestSet,
		| "session_id"
		| "generation"
		| "set_revision"
		| "trust_revision"
		| "availability"
	>,
) {
	return (
		first.session_id === next.session_id &&
		first.generation === next.generation &&
		first.set_revision === next.set_revision &&
		first.trust_revision === next.trust_revision &&
		first.availability === next.availability
	);
}
function joinPage(first: RequestSet, next: RequestSet): RequestSet | null {
	if (
		!sameRevision(first, next) ||
		first.total !== next.total ||
		first.pending_count !== next.pending_count ||
		first.asks_open !== next.asks_open ||
		first.capabilities.length !== next.capabilities.length ||
		!first.capabilities.every((c) => next.capabilities.includes(c))
	)
		return null;
	const items = [...first.items, ...next.items];
	return new Set(items.map((i) => i.id)).size === items.length
		? { ...next, items }
		: null;
}

/** Ephemeral owner projection, never a delivery queue. One instance per open
 * account grant + Cloud session. The only attempt retained for reconciliation
 * contains no input; close, missing detail and timeouts never repeat a write. */
export class CloudRequests {
	private view: RequestView = empty;
	private listeners = new Set<() => void>();
	private connected = false;
	private generation?: number;
	private running?: boolean;
	private read?: AbortController;
	private write?: AbortController;
	constructor(
		readonly sid: string,
		private readonly api: CloudRequestApi,
		private readonly current: () => boolean,
	) {}
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};
	snapshot = () => (this.current() ? this.view : empty);
	get canRefresh() {
		return (
			this.current() &&
			this.connected &&
			this.view.outcome?.result !== "sending"
		);
	}
	// Project only the minimum display facts needed by the composer's Stop
	// and live-tool rules. Never project the request, binding, or attempt.
	get counts() {
		const { set } = this.snapshot();
		if (!set || set.availability === "sleeping" || this.running === false)
			return null;
		const pending = set.items.filter((i) => i.state === "pending");
		const approvals = pending.filter((i) => i.kind === "approval").length;
		const open = set.items.filter(
			(i) => i.kind === "ask" && i.state === "open",
		).length;
		const blocked = (set.pending_count ?? pending.length) > 0;
		return {
			pending_count: approvals,
			asks_open: set.asks_open ?? open,
			cloudResponseRequired: blocked && !approvals,
		};
	}
	get negotiated() {
		return this.snapshot().set !== null;
	}
	/** Forget an acknowledged result; don't lose the reference needed to check
	 * an indeterminate outcome when the sheet is opened again. */
	dismissReceipt() {
		if (this.canRefresh && !this.unsettled())
			this.publish({ ...this.view, outcome: undefined });
	}
	private publish(next: RequestView) {
		this.view = this.current() ? next : empty;
		for (const listener of this.listeners) listener();
	}
	private valid(signal: AbortSignal) {
		return !signal.aborted && this.current() && this.connected;
	}
	private invalidate(clear = false) {
		this.read?.abort();
		this.write?.abort();
		let { outcome } = this.view;
		if (outcome?.result === "sending")
			outcome = { ...outcome, result: "unconfirmed" };
		this.publish(clear ? empty : { ...this.view, phase: "stale", outcome });
	}
	// A summary may revoke freshness but cannot manufacture a connection,
	// or release a stalled gate using history alone.
	observeSummary(row: { status: string; active_generation?: unknown }) {
		if (!this.connected || !this.negotiated) return;
		const g = row.active_generation;
		this.observe({
			generation: typeof g === "number" && g > 0 ? g : undefined,
			running: row.status.trim().toLowerCase() === "running",
		});
	}
	disconnect(revoke = false) {
		this.connected = false;
		this.running = undefined;
		this.invalidate(revoke || !this.current());
	}
	/** Called by the existing stream after session, epoch and version checks.
	 * An absent field is not an empty set, including on a mirror-only snapshot. */
	observe(event: {
		requests?: unknown;
		gap?: boolean;
		snapshot?: boolean;
		generation?: number;
		running?: boolean;
	}) {
		if (!this.current()) {
			this.invalidate(true);
			return;
		}
		const reconnect = !this.connected;
		this.connected = true;
		const changed =
			event.generation !== undefined &&
			this.generation !== undefined &&
			event.generation !== this.generation;
		if (
			event.generation !== undefined &&
			this.generation !== undefined &&
			event.generation < this.generation
		) {
			this.invalidate();
			void this.refresh();
			return;
		}
		if (event.generation !== undefined) this.generation = event.generation;
		const resumed = event.running === true && this.running === false;
		if (event.running !== undefined) this.running = event.running;
		if (
			this.view.set &&
			(changed || event.gap || event.running === false || reconnect)
		)
			this.invalidate();
		const parsed =
			event.requests !== undefined
				? requestSetSchema.safeParse(event.requests)
				: undefined;
		if (
			parsed &&
			(!parsed.success ||
				parsed.data.session_id !== this.sid ||
				(event.generation !== undefined &&
					parsed.data.generation !== event.generation))
		) {
			this.invalidate();
			if (this.view.set) void this.refresh();
			return;
		}
		const next = parsed?.data;
		if (!next) {
			if (
				this.view.set &&
				(changed || resumed || reconnect || event.gap || event.snapshot)
			)
				void this.refresh();
			return;
		}
		const old = this.view.set;
		const conflict =
			this.generation !== undefined && next.generation !== this.generation;
		if (!conflict) this.generation = next.generation;
		// An authoritative stream set always supersedes an older HTTP read, even
		// when its frame has no version or the same transcript activity.
		this.read?.abort();
		if (
			conflict ||
			event.gap ||
			changed ||
			(old &&
				(old.generation !== next.generation ||
					old.trust_revision !== next.trust_revision))
		) {
			this.invalidate();
			// A gap or a changed trust scope fences every offer. A partial
			// snapshot still cannot settle rows omitted from this page.
			if (!old || !conflict) this.apply(next, false);
			void this.refresh();
			return;
		}
		const pending = this.view.outcome;
		if (pending?.result === "sending" && old) {
			const before = old.items.find((i) => i.id === pending.attempt.id);
			const after = next.items.find((i) => i.id === pending.attempt.id);
			if (
				!before ||
				!after ||
				before.revision !== after.revision ||
				before.binding !== after.binding ||
				next.availability !== "live" ||
				!next.complete
			)
				this.invalidate();
		}
		this.apply(next);
		if (next.next_cursor) void this.refresh(next);
		else if ((reconnect || pending?.result === "sending") && this.unsettled())
			void this.refresh();
	}
	private apply(next: RequestSet, fresh = true) {
		const old = this.view.set;
		const complete =
			next.complete &&
			(next.total === null || next.total === next.items.length);
		// Keep omissions visible but inert until the final page of the same read.
		if (!complete && old && old.generation === next.generation) {
			const ids = new Set(next.items.map((i) => i.id));
			next = {
				...next,
				complete: false,
				items: [...next.items, ...old.items.filter((i) => !ids.has(i.id))],
			};
		}
		this.generation = next.generation;
		this.publish({
			set: next,
			phase:
				complete &&
				fresh &&
				!(next.availability === "live" && this.running === false)
					? "current"
					: "stale",
			outcome:
				old?.generation === next.generation ? this.view.outcome : undefined,
		});
	}
	private unsettled() {
		const outcome = this.view.outcome;
		return outcome?.result === "unconfirmed" ||
			(typeof outcome?.result === "object" &&
				outcome.result.status === "accepted")
			? outcome.attempt
			: null;
	}
	private startRead() {
		this.read?.abort();
		this.read = new AbortController();
		this.publish({ ...this.view, phase: "updating" });
		return this.read.signal;
	}
	async refresh(first?: RequestSet) {
		if (!this.canRefresh || !this.view.set) return;
		const signal = this.startRead();
		const attempt = this.unsettled();
		try {
			if (attempt) {
				// A missing receipt is not a rejection and must not suppress the set read.
				const detail = await this.api
					.detail(this.sid, attempt.id, signal, attempt.attempt_id)
					.catch((error) => {
						if (isCloudError(error) && error.status === 401) throw error;
						return null;
					});
				if (!this.valid(signal)) return;
				const receipt =
					detail &&
					detail.generation === this.generation &&
					confirmedReceipt(detail.receipt, attempt);
				if (receipt)
					this.publish({ ...this.view, outcome: { attempt, result: receipt } });
			}
			let page = first ?? (await this.api.list(this.sid, signal));
			const seen = new Set<string>();
			while (page?.next_cursor && this.valid(signal)) {
				const cursor = page.next_cursor;
				if (seen.has(cursor)) throw new Error("Repeated request cursor");
				seen.add(cursor);
				const next = await this.api.list(this.sid, signal, cursor);
				page = next && joinPage(page, next);
			}
			if (!this.valid(signal)) return;
			if (
				!page ||
				(this.generation !== undefined && page.generation < this.generation)
			)
				throw new Error("Stale request set");
			this.apply(page);
		} catch (error) {
			if (this.valid(signal))
				this.invalidate(isCloudError(error) && error.status === 401);
		}
	}
	async detail(item: RequestItem) {
		const { set } = this.view;
		if (
			!set ||
			!this.canReview(item) ||
			item.detail_complete ||
			set.availability !== "live"
		)
			return;
		const signal = this.startRead();
		try {
			const detail = await this.api.detail(this.sid, item.id, signal);
			if (!this.valid(signal)) return;
			if (
				!detail ||
				!sameRevision(set, detail) ||
				detail.item.kind !== item.kind ||
				detail.item.origin !== item.origin ||
				detail.item.revision !== item.revision
			) {
				void this.refresh();
				return;
			}
			this.apply({
				...set,
				items: set.items.map((i) => (i === item ? detail.item : i)),
			});
		} catch (error) {
			if (this.valid(signal))
				this.invalidate(isCloudError(error) && error.status === 401);
		}
	}
	canReview(item: RequestItem) {
		const { set, phase, outcome } = this.snapshot();
		return (
			!!set &&
			this.connected &&
			phase === "current" &&
			set.items.includes(item) &&
			outcome?.result !== "sending" &&
			!(
				outcome?.attempt.id === item.id &&
				outcome.attempt.revision === item.revision &&
				typeof outcome.result === "object"
			)
		);
	}
	async submit(item: RequestItem, decision: CloudDecision) {
		const { set } = this.view;
		if (!set || !this.canReview(item)) return;
		// Hermes may not expose WebCrypto. Load its secure source only on
		// an actual gesture and recheck the row after crossing that await.
		const attempt_id =
			globalThis.crypto?.randomUUID?.() ??
			(await import("expo-crypto")).randomUUID();
		if (!this.canReview(item)) return;
		const attempt: Attempt = {
			id: item.id,
			attempt_id,
			action: decision.action,
			revision: item.revision,
		};
		if (!answerBody(set, item, decision, attempt.attempt_id)) return;
		this.write = new AbortController();
		const { signal } = this.write;
		this.publish({ ...this.view, outcome: { attempt, result: "sending" } });
		let result: Result = "unconfirmed";
		try {
			result =
				(await this.api.answer(
					set,
					item,
					decision,
					attempt.attempt_id,
					signal,
				)) ?? "unconfirmed";
		} catch (error) {
			if (isCloudError(error)) {
				if (error.status === 401) {
					if (this.valid(signal)) this.invalidate(true);
					return;
				}
				if (error.status === 409) result = "stale";
				else if (error.status === 403 || error.status === 422)
					result = "unsupported";
				else if ([400, 404, 413, 429, 503].includes(error.status ?? 0))
					result = "refused";
			}
		}
		if (!this.valid(signal)) return;
		this.publish({ ...this.view, outcome: { attempt, result } });
		// Re-read rather than optimistically removing a row (or its siblings).
		await this.refresh();
	}
}
