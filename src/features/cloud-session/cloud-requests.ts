import { isCloudError } from "@/connection/cloud-client";
import {
	type Attempt,
	answerBody,
	availableActions,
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
	/** The latest unresolved request can differ from the latest gesture. */
	unresolved?: Outcome;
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
 * account grant + Cloud session. Reconciliation keeps only attempt metadata,
 * never the review, input, or any operation that can be replayed. */
export class CloudRequests {
	private view: RequestView = empty;
	private listeners = new Set<() => void>();
	private connected = false;
	private generation?: number;
	private running?: boolean;
	private read?: AbortController;
	private write?: AbortController;
	private unresolved = new Map<string, Outcome>();
	private settled = new Set<string>();
	private interrupted = new Set<string>();
	private reviews = new Map<string, string>();
	reviewFor(id: string) {
		return this.reviews.get(id);
	}
	private stopping = false;
	private authenticationLost = false;
	get requiresAuthentication() {
		return this.authenticationLost;
	}
	authenticated() {
		if (this.current()) this.authenticationLost = false;
	}
	private revisionKey(row: { id: string; revision: string }) {
		return JSON.stringify([row.id, row.revision]);
	}
	private remember(outcome: Outcome) {
		const { attempt, result } = outcome;
		if (
			result === "unconfirmed" ||
			(typeof result === "object" && result.status === "accepted")
		)
			this.unresolved.set(attempt.attempt_id, outcome);
		if (typeof result === "object" && result.status === "settled") {
			this.settled.add(this.revisionKey(attempt));
			this.unresolved.delete(attempt.attempt_id);
		}
	}
	// Stop retires every binding the user could have reviewed, even if a
	// stale projection is delivered after the interrupt completes.
	interrupt() {
		if (!this.negotiated) return;
		this.stopping = true;
		for (const row of this.view.set?.items ?? [])
			if (row.binding) this.interrupted.add(row.binding);
		this.invalidate();
		return () => {
			this.stopping = false;
			this.invalidate();
			void this.refresh();
		};
	}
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
		if (this.canRefresh) this.publish({ ...this.view, outcome: undefined });
	}
	private publish(next: RequestView) {
		if (!this.current() || !next.set) {
			this.unresolved.clear();
			this.interrupted.clear();
			this.settled.clear();
			this.reviews.clear();
			this.view = empty;
		} else {
			const unresolved =
				[...this.unresolved.values()].find((o) => o.result === "unconfirmed") ??
				this.unresolved.values().next().value;
			this.view = { ...next, unresolved };
		}
		for (const listener of this.listeners) listener();
	}
	private valid(signal: AbortSignal) {
		return !signal.aborted && this.current() && this.connected;
	}
	private invalidate(clear = false) {
		this.read?.abort();
		this.write?.abort();
		let { outcome } = this.view;
		if (outcome?.result === "sending") {
			outcome = { ...outcome, result: "unconfirmed" };
			this.remember(outcome);
		}
		if (clear) this.authenticationLost = true;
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
		this.invalidate(revoke);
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
		if (this.authenticationLost) return;
		if (!this.current()) {
			this.invalidate();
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
		if (changed) this.unresolved.clear();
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
			if (!before || !this.matchesOffer(next, before, pending.attempt.action))
				this.invalidate();
		}
		this.apply(next);
		if (next.next_cursor) void this.refresh(next);
		else if (
			(reconnect || pending?.result === "sending") &&
			this.unresolved.size
		)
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
		const moved = old?.generation !== next.generation;
		if (moved) {
			this.settled.clear();
			this.interrupted.clear();
			this.unresolved.clear();
		}
		this.generation = next.generation;
		let outcome = moved ? undefined : this.view.outcome;
		const result = outcome?.result;
		// Delivery can land on a later frame. It is never proof of consent,
		// nor is a new answer by someone else delivery of our own attempt.
		if (
			outcome &&
			typeof result === "object" &&
			result.delivered === false &&
			result.status === "settled"
		) {
			const delivered = next.items.find(
				(i) => i.id === result.id && i.ask?.delivered === true,
			);
			// A different revision may be somebody else's edit. Retire the stale
			// delivery warning instead of attributing that delivery to this attempt.
			if (delivered)
				outcome =
					delivered.revision === result.revision &&
					delivered.state === result.state
						? { ...outcome, result: { ...result, delivered: true } }
						: undefined;
		}
		this.publish({
			set: next,
			phase:
				complete &&
				fresh &&
				!this.stopping &&
				!(next.availability === "live" && this.running === false)
					? "current"
					: "stale",
			outcome,
		});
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
		try {
			// Only a missing or provisional receipt needs a detail lookup. There is
			// no per-card polling and no stored answer with which to retry a POST.
			for (const { attempt } of [...this.unresolved.values()]) {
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
				if (receipt) {
					const outcome = { attempt, result: receipt };
					this.remember(outcome);
					if (
						!this.view.outcome ||
						this.view.outcome.attempt.attempt_id === attempt.attempt_id
					)
						this.publish({ ...this.view, outcome });
				}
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
	private matchesOffer(
		set: RequestSet,
		item: RequestItem,
		action: Attempt["action"],
	) {
		const row = set.items.find((i) => i.id === item.id);
		return (
			!!row &&
			row.binding === item.binding &&
			row.revision === item.revision &&
			row.kind === item.kind &&
			row.origin === item.origin &&
			row.gate?.request_id === item.gate?.request_id &&
			row.gate?.question_index === item.gate?.question_index &&
			row.ask?.ask_id === item.ask?.ask_id &&
			availableActions(set, row).includes(action)
		);
	}
	// Keep unchanged sibling forms mounted across transient submission and
	// set hydration. A stale scope, accepted attempt or settled revision is
	// different: no new decision can be marshalled from that review.
	retainForm(item: RequestItem) {
		const { set, phase, outcome } = this.snapshot();
		return (
			this.connected &&
			!this.stopping &&
			phase !== "stale" &&
			!!set?.items.includes(item) &&
			!this.interrupted.has(item.binding ?? "") &&
			!this.settled.has(this.revisionKey(item)) &&
			!(outcome?.attempt.id === item.id && outcome.result === "sending") &&
			![...this.unresolved.values()].some(
				(o) => o.attempt.id === item.id && typeof o.result === "object",
			)
		);
	}
	canReview(item: RequestItem) {
		return (
			this.view.phase === "current" && this.canRefresh && this.retainForm(item)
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
		this.reviews.set(item.id, attempt.attempt_id);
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
					() =>
						this.valid(signal) &&
						!!this.view.set &&
						this.view.phase === "current" &&
						this.matchesOffer(this.view.set, item, attempt.action),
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
		this.remember({ attempt, result });
		this.publish({ ...this.view, outcome: { attempt, result } });
		// Re-read rather than optimistically removing a row (or its siblings).
		await this.refresh();
	}
}
