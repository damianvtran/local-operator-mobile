import type { PromptImage } from "@/contracts";
import {
	type DurableStartProof,
	StartNotDispatched,
} from "@/features/home/start-targets";
import {
	OUTBOX_POLICY,
	outboxVerdict,
	retryDelayMs,
} from "@/features/session/outbox";
import type { StartSessionRequest, StartupRequest } from "@/relay/endpoints";
import { isRelayError, RelayError } from "@/relay/errors";
import {
	type ContinuationEnvelope,
	isValidEnvelope,
} from "@/relay/retry-envelope";

export type StartupPhase =
	| "draft"
	| "starting"
	| "ready"
	/* The create is known not to have been admitted. Keep the queue correctable
	 * but require a new gesture. `unconfirmed` cannot release that identity —
	 * the relay may already have created a conversation. */
	| "refused"
	| "unconfirmed"
	| "blocked";
export type StartupDraft = { text: string; images: PromptImage[] };
export type StartupRecord = {
	version: 1;
	scope: string;
	phase: StartupPhase;
	sessionId: string | null;
	selection: StartSessionRequest | null;
	/** Added to v1 without changing its FIFO: this is the body already admitted,
	 * not a picker value that could be changed or repaired on relaunch. */
	startRequest?: StartupRequest & { create_request_id: string };
	/** The refusal names a session, but it cannot drain until exact live proof. */
	recoverySessionId?: string;
	startConflict?: true;
	draft: StartupDraft;
	queue: ContinuationEnvelope[];
};
export type StartupSnapshot = StartupRecord & {
	error: string | null;
	loaded: boolean;
	/** Envelopes the relay ACKNOWLEDGED (the continuation POST answered 2xx and
	 *  the queue no longer holds them) that the transcript has not shown yet.
	 *
	 *  WHY (operator, TestFlight 906: "make sure that the user message appears
	 *  smoothly in the view optimistically"). A message is on screen as a pending
	 *  row from admission: first from `queue`, then — once delivered — from here,
	 *  until the session's own row with the same id replaces it
	 *  (`witness`). Without this list there is a gap between "left the queue"
	 *  and "the stream wrote the row" in which the reader's message vanished.
	 *
	 *  Snapshot only, never persisted (the record has no such field): after a
	 *  relaunch the transcript is the authority, as for the session screen's
	 *  echoes (`features/session/pending-echo.ts`, "Nothing is persisted"). */
	delivered: ContinuationEnvelope[];
};
export type StartupDeps = {
	store: {
		load(): Promise<StartupRecord | null>;
		save(record: StartupRecord): Promise<void>;
		locateAdoption?(sessionId: string): Promise<void>;
	};
	keyedStart?(signal: AbortSignal): Promise<DurableStartProof | null>;
	start(
		request: StartupRequest,
		active: () => boolean,
		proof?: DurableStartProof,
	): Promise<{ session_id: string }>;
	recover?(
		sessionId: string,
		active: () => boolean,
		signal: AbortSignal,
	): Promise<boolean>;
	send(
		sessionId: string,
		message: ContinuationEnvelope,
		active: () => boolean,
	): Promise<void>;
	isCurrent(): boolean;
	uuid(): string;
	/** Checkpoint only the editor, synchronously before a later auth withdrawal
	 * can prevent a queued ordinary persistence operation from starting. */
	checkpointDraft?(
		draft: StartupDraft,
		sessionId: string | null,
		changed: boolean,
	): void;
};

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Keep the current editor first and the queued images in their original order. */
function mergeQueuedDraft(
	draft: StartupDraft,
	queue: ContinuationEnvelope[],
): StartupDraft {
	return {
		text: [draft.text, ...queue.map((message) => message.text)]
			.filter((part) => part.trim() !== "")
			.join("\n\n"),
		images: copy([
			...draft.images,
			...queue.flatMap((message) => message.images ?? []),
		]),
	};
}

/** A local veto stops one transport leg, not any earlier leg of a retry.
 * The startup FIFO still owns the exact command if its helper releases a slot. */
export class StartupDispatchVeto extends RelayError {
	constructor(readonly veto: "visit" | "licence") {
		super("rejected", "startup dispatch vetoed locally", {
			envelope: "clear",
			retry: "never",
		});
	}
}

function backOff(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal.aborted) return resolve();
		const finish = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		};
		const timer = setTimeout(finish, ms);
		signal.addEventListener("abort", finish, { once: true });
	});
}

/** What a failure means for work already committed to the outbox.
 *
 *  This does NOT re-derive anything from status codes: `RelayError.envelope` is
 *  the decision `errors.ts` already made for every kind, and a second table here
 *  is exactly how the two drift apart. Three outcomes matter to the coordinator:
 *
 *   - `definitive` — the relay answered and refused (`clear`): nothing landed, so
 *     the work must become actionable again rather than sit in a HOLD.
 *   - `unauthorized` — the owning identity is gone (`clear-all`): stop, keep the
 *     bytes inaccessible, and let reauthentication mint its own generation.
 *   - `ambiguous` — no usable answer (`keep`): the command may or may not have
 *     been admitted, so the same immutable ID is the only safe replay.
 */
export type FailureClass = "definitive" | "unauthorized" | "ambiguous";

export const classifyFailure = (error: unknown): FailureClass => {
	if (!isRelayError(error)) return "ambiguous";
	if (error.envelope === "clear") return "definitive";
	if (error.envelope === "clear-all") return "unauthorized";
	return "ambiguous";
};

/** The relay's own sentence when it has one, and never a status code. */
const failureMessage = (error: unknown, fallback: string): string =>
	isRelayError(error) && error.displayableMessage.trim() !== ""
		? error.displayableMessage
		: error instanceof Error && error.message.trim() !== ""
			? error.message
			: fallback;
const SAVE_FAILED =
	"Could not save this conversation. Your message is still here; nothing new was sent.";
const REFUSED =
	"The relay refused to start this conversation. Check the folder and model, then send again.";
const SEND_REFUSED =
	"The relay refused that message, so it is back in your draft.";
const UNAUTHORIZED =
	"Sign in again to send this. Your draft has not been sent.";
const BLOCKED =
	"Could not confirm message delivery. Retry keeps the same message identity; later messages are waiting.";
const UNCONFIRMED =
	"Could not confirm that the conversation started. Your queued messages have not been sent. Check Conversations before starting another.";

/** A command's clear-envelope verdict does not prove anything about create.
 * Only typed validation errors from before Start admission release its key. */
function startRefusedBeforeAdmission(error: RelayError | null): boolean {
	if (error?.sessionId) return false;
	switch (error?.code) {
		case "invalid_start_directory":
		case "invalid_start_selection":
		case "invalid_start_request":
		case "invalid_start_target":
		case "invalid_start_effort":
			return error.status === 400;
		case "unknown_start_target":
			return error.status === 400 || error.status === 404;
		case "start_target_registry_unavailable":
			return error.status === 503;
		default:
			return false;
	}
}
/** A send while the start is unconfirmed would join a queue nothing can drain:
 *  there is no session id to address and the create is terminal until a person
 *  reconciles it. Say so and keep the text in the editor instead (UX U1). */
const QUEUE_BUSY =
	"A message is being sent right now. Try again when it finishes.";
const UNCONFIRMED_SEND =
	"This conversation was never confirmed as started, so nothing was queued. Your message is still in the editor — copy it before starting a new session, which opens an empty draft.";

/** One owner per authorization scope. The durable outbox, not the retry helper's
 * expiring slot, owns message identity. Every admission is committed before its
 * network effect; no queued operation is inferred from unsubmitted editor text.
 * Legacy creation remains terminal when unconfirmed. A keyed create may replay
 * exactly the admitted body, or recover only the SID named by its receipt. */
export class StartupCoordinator {
	readonly ready: Promise<void>;
	private record: StartupRecord;
	private value: StartupSnapshot;
	private draftRevision = 0;
	private userDraftEdited = false;
	private reservedRevision = -1;
	private tail: Promise<void> = Promise.resolve();
	private flight: Promise<void> | null = null;
	private pendingKick = false;
	private listeners = new Set<() => void>();
	private active: boolean;
	private revoked = false;
	private unreadable = false;
	private epoch = 0;
	private visit: (() => boolean) | null = null;
	private explicitOnly = false;
	private visitAbort = new AbortController();
	private observation: AbortController | null = null;
	private queueChange = false;

	constructor(
		private readonly scope: string,
		private deps: StartupDeps,
		standalone = true,
	) {
		// Runtime owners are detached until an exact foreground visit claims them.
		// The standalone port keeps the coordinator usable without React navigation.
		this.active = standalone;
		if (standalone) this.visit = () => true;
		this.record = {
			version: 1,
			scope,
			phase: "draft",
			sessionId: null,
			selection: null,
			draft: { text: "", images: [] },
			queue: [],
		};
		this.value = { ...this.record, error: null, loaded: false, delivered: [] };
		this.ready = this.restore();
	}

	snapshot = (): StartupSnapshot => this.value;
	hasPendingAdmission = () => this.reservedRevision === this.draftRevision;
	hasDraftEdits = (): boolean => this.userDraftEdited;
	/** A late optional proof may fill only a genuinely untouched empty editor.
	 * User typing/discard, submitted work and an existing SID are never inferred. */
	async restoreDraft(
		draft: StartupDraft,
		markProvenance: () => void,
		canInstall = () => true,
	): Promise<boolean> {
		await this.ready;
		if (
			this.revoked ||
			this.unreadable ||
			!this.value.loaded ||
			!canInstall() ||
			!this.deps.isCurrent() ||
			this.draftRevision !== 0 ||
			this.value.draft.text !== "" ||
			this.value.draft.images.length !== 0 ||
			this.value.queue.length !== 0 ||
			!["draft", "ready"].includes(this.value.phase)
		)
			return false;
		markProvenance();
		this.draftRevision++;
		this.publish({ draft: copy(draft) }, false);
		await this.persist(
			(record) => ({ ...record, draft: this.value.draft }),
			canInstall,
		);
		return true;
	}
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};
	private publish(patch: Partial<StartupSnapshot> = {}, checkpoint = true) {
		const draftChanged =
			patch.draft !== undefined && patch.draft !== this.value.draft;
		if (checkpoint && draftChanged) this.userDraftEdited = true;
		const sessionChanged =
			patch.sessionId !== undefined && patch.sessionId !== this.value.sessionId;
		this.value = { ...this.value, ...patch };
		if (checkpoint && (draftChanged || sessionChanged))
			this.deps.checkpointDraft?.(
				this.value.draft,
				this.value.sessionId,
				draftChanged,
			);
		for (const listener of this.listeners) listener();
	}

	private async restore() {
		try {
			const saved = await this.deps.store.load();
			if (this.revoked) return;
			if (saved !== null) {
				if (!validRecord(saved, this.scope))
					throw new Error("invalid startup record");
				this.record = copy(saved);
				/* A RESTORED MODEL IS NOT A CHOICE (review round 2, R2-3). A build that
				 *  predates the home-defaults fix wrote `catalogue.models[0]` into every
				 *  record, and nothing on disk tells that invented model from one a reader
				 *  picked. The home already strips it once it renders, but `resume()`
				 *  replays a saved queue straight away — before any screen effect commits —
				 *  and once the phase is `starting` no correction can land, so the invented
				 *  override would reach `POST /api/sessions/start` once after the upgrade.
				 *  Dropping it HERE, the one place every restore passes through, closes that
				 *  ordering: absent fields make the computer apply its own configured
				 *  default, and a reader who wants another model picks it again in the sheet
				 *  (the home drops a restored model on remount anyway, so nothing a reader
				 *  could rely on is lost). The folder is kept: it is the reader's.
				 *
				 *  `effort` goes with the model, for the same reason: it was chosen
				 *  against a ladder, a capability and a computer this restore cannot
				 *  re-check before `resume()` replays the queue, and an effort the relay no
				 *  longer licenses is a refused keyed start.
				 *
				 *  `agent`/`team` are deliberately KEPT (contract "PR 2"): the app never
				 *  invents one, so a record naming a team is the reader's own choice, and
				 *  dropping it would start the queued message as the default agent while
				 *  they meant the team. It is re-gated where the bytes leave instead —
				 *  `gatedStart` refuses it locally unless the relay's live frame licensed
				 *  it — so a relay that lost the capability gets no field. */
				if (
					this.record.selection !== null &&
					this.record.sessionId === null &&
					this.record.startRequest === undefined
				) {
					const {
						provider: _provider,
						model_id: _model,
						effort: _effort,
						...kept
					} = this.record.selection;
					this.record.selection = kept;
				}
				// A process may have died after the POST but before saving the SID.
				if (
					this.record.phase === "starting" &&
					this.record.sessionId === null &&
					this.record.startRequest === undefined
				)
					this.record.phase = "unconfirmed";
				this.publish(
					{
						...this.record,
						draft:
							this.draftRevision === 0 ? this.record.draft : this.value.draft,
						error: this.record.phase === "unconfirmed" ? UNCONFIRMED : null,
					},
					false,
				); // Reading a draft must not renew its retention lifetime.
			}
		} catch {
			// Corrupt/foreign state is not an empty form. Never overwrite its bytes.
			this.unreadable = true;
			this.publish({
				error:
					"Could not restore this conversation safely. No messages will be sent.",
			});
		} finally {
			this.publish({ loaded: true });
		}
	}

	/** Each storage transaction captures the latest editor, not the editor that
	 * happened to exist before an earlier asynchronous write completed. */
	private persist(
		transform: (record: StartupRecord) => StartupRecord,
		canWrite = () => true,
		adopting?: string,
	): Promise<boolean> {
		let success = false;
		const operation = this.tail.then(async () => {
			await this.ready;
			const deps = this.deps;
			if (this.unreadable || this.revoked || !deps.isCurrent() || !canWrite())
				return;
			const next = transform(copy({ ...this.record, draft: this.value.draft }));
			try {
				if (adopting !== undefined && deps.store.locateAdoption) {
					// The locator is only a hint if this matching record does not commit.
					await deps.store.locateAdoption(adopting);
					if (this.revoked || !deps.isCurrent() || !canWrite()) return;
				}
				await deps.store.save(next);
				if (this.revoked || !deps.isCurrent()) return;
				this.record = next;
				this.publish({ ...next, draft: this.value.draft });
				success = true;
			} catch {
				this.publish({ error: SAVE_FAILED });
			}
		});
		this.tail = operation;
		return operation.then(() => success);
	}

	/** Serialize recovery acknowledgements behind the ordinary write they cover. */
	persistRecoveryMetadata(
		update: () => void,
		canWrite?: () => boolean,
	): Promise<boolean> {
		return this.persist((record) => {
			update();
			return record;
		}, canWrite);
	}
	edit(text: string, images: PromptImage[]) {
		if (this.revoked || !this.deps.isCurrent()) return Promise.resolve(false);
		this.draftRevision += 1;
		this.publish({ draft: copy({ text, images }) });
		return this.persist((record) => record);
	}

	async configure(selection: StartSessionRequest, replace = false) {
		const epoch = this.epoch;
		const current = () => this.allowed(epoch);
		await this.ready;
		if (!current()) return;
		/* A selected target is immutable once creation is in progress or a SID exists.
		 * `refused` is neither: the relay answered "no", so nothing was created and the
		 * reader is correcting a request that never happened. Keep the refusal
		 * while editing the selection: a picker update is not permission to resend. */
		const applies = (record: StartupRecord) =>
			record.sessionId === null &&
			(record.phase === "draft" || record.phase === "refused") &&
			(replace || record.selection === null) &&
			JSON.stringify(record.selection) !== JSON.stringify(selection);
		if (!applies(this.record)) return;
		/* Decided AGAIN inside the write, against the record as it stands when the
		 * write runs. Two configures with the same body can be issued in one tick
		 * (the home's picker commit, then its supersede effect on the next render):
		 * both passed the check above against the not-yet-saved record, both
		 * persisted, and the second's `kick` landed on the first's flight as a
		 * `pendingKick` — which re-drained the record after a refusal and sent the
		 * same refused start a second time, 20-50 ms later (PR #358 QA Q2). */
		let applied = false;
		const saved = await this.persist((record) => {
			if (!applies(record)) return record;
			applied = true;
			return { ...record, selection: copy(selection) };
		}, current);
		if (saved && applied && current() && !this.explicitOnly) this.kick();
	}

	async enqueue(onAccepted?: () => void) {
		const epoch = this.epoch;
		const current = () => this.allowed(epoch);
		if (
			!current() ||
			this.queueChange ||
			this.reservedRevision === this.draftRevision
		)
			return;
		/* Nothing may be added to a queue that cannot drain. An unconfirmed create
		 * has no session id and no automatic recovery (`retry()` refuses it), so an
		 * append here is the trap UX U1 found: Send looked enabled and silently
		 * stacked text that could never leave. The draft stays the reader's. */
		if (this.record.phase === "unconfirmed" && this.record.sessionId === null) {
			this.publish({ error: UNCONFIRMED_SEND });
			return;
		}
		const draft = copy(this.value.draft);
		if (draft.text.trim() === "" && draft.images.length === 0) return;
		if (this.record.queue.length >= 64) {
			this.publish({ error: "The queue is full. Your draft is still here." });
			return;
		}
		const revision = this.draftRevision;
		this.reservedRevision = revision;
		const envelope: ContinuationEnvelope = {
			op: "prompt",
			command_id: this.deps.uuid(),
			text: draft.text,
			...(draft.images.length ? { images: draft.images } : {}),
		};
		const saved = await this.persist(
			(record) => ({
				...record,
				phase: record.phase === "refused" ? "draft" : record.phase,
				queue: [...record.queue, envelope],
				draft:
					revision === this.draftRevision
						? { text: "", images: [] }
						: this.value.draft,
			}),
			current,
		);
		if (!saved) {
			if (this.reservedRevision === revision) this.reservedRevision = -1;
			return;
		}
		if (revision === this.draftRevision) {
			this.draftRevision += 1;
			this.publish({ draft: { text: "", images: [] } });
		}
		if (!current()) return;
		this.explicitOnly = false;
		this.kick();
		// Admission is the intentional UI transition, not the tap or a transient
		// `starting` render (React may batch that render with the start receipt).
		// Dispatch is already scheduled; a keyboard animation never gates it.
		onAccepted?.();
	}

	private allowed(epoch = this.epoch) {
		return (
			epoch === this.epoch &&
			this.active &&
			this.visit?.() === true &&
			!this.revoked &&
			!this.unreadable &&
			this.deps.isCurrent()
		);
	}
	bind(deps: StartupDeps, eligible: () => boolean) {
		this.pause();
		const visit = () => eligible();
		this.visit = visit;
		this.deps = deps;
		return () => {
			if (this.visit !== visit) return;
			this.visit = null;
			this.pause();
		};
	}

	/** New changes storage selection, not dispatch. The old Home queue needs a
	 * new explicit gesture even if its pointer is the one still selected. */
	holdAutomatic() {
		this.explicitOnly = true;
	}
	private kick() {
		if (
			!this.allowed() ||
			this.queueChange ||
			this.record.queue.length === 0 ||
			this.record.phase === "blocked" ||
			this.record.phase === "refused" ||
			this.record.phase === "unconfirmed"
		)
			return;
		/* A tap that arrives while a drain is still unwinding must not be dropped:
		 * Retry right after a refusal is the common case, and the drain that was
		 * running has already decided its outcome. Remember the request and re-run
		 * once the current flight settles. */
		if (this.flight) {
			this.pendingKick = true;
			return;
		}
		const epoch = this.epoch;
		this.launch(() => this.drain(epoch));
	}

	private launch(run: () => Promise<void>) {
		this.flight = Promise.resolve()
			.then(run)
			.finally(() => {
				this.flight = null;
				if (this.pendingKick) {
					this.pendingKick = false;
					this.kick();
				}
			});
	}
	private adopt(sessionId: string, ownsWrite: () => boolean) {
		// The witness can settle its own record after focus moves; only the
		// original visit could dispatch the next command, never the late ACK.
		return this.persist(
			(record) => ({
				...record,
				sessionId,
				phase: "ready",
				startRequest: undefined,
				recoverySessionId: undefined,
				startConflict: undefined,
			}),
			ownsWrite,
			sessionId,
		);
	}

	private async create(epoch: number, deps: StartupDeps): Promise<boolean> {
		const active = () => this.allowed(epoch);
		const ownsWrite = () => !this.revoked && deps.isCurrent();
		const signal = this.visitAbort.signal;
		const deadline = Date.now() + OUTBOX_POLICY.keepTryingMs;
		// A restored reservation is already potentially on the wire. A later
		// 4xx or local target refusal cannot un-create an earlier attempt.
		let mayHaveStarted = this.record.startRequest !== undefined;
		let failures = 0;
		const stop = async (
			phase: StartupPhase,
			error: string,
			patch: Partial<StartupRecord> = {},
		) => {
			const saved = await this.persist(
				(record) => ({ ...record, ...patch, phase }),
				ownsWrite,
			);
			if (saved && ownsWrite()) this.publish({ error });
			return false;
		};
		const refuse = (failure?: unknown) => {
			// Opt out before persisting: a reattach during a held or failed
			// checkpoint must not automatically send the old reservation.
			this.explicitOnly = true;
			this.pendingKick = false;
			return stop("refused", failureMessage(failure, REFUSED), {
				startRequest: undefined,
			});
		};
		if (this.record.selection === null) return false;
		// A released v1 legacy reservation might already have reached the relay.
		if (this.record.phase === "starting" && !this.record.startRequest)
			return stop("unconfirmed", UNCONFIRMED);
		while (active() && Date.now() < deadline) {
			let retryAfter: number | undefined;
			let requestingStart = false;
			try {
				const proof = await deps.keyedStart?.(signal);
				if (!active()) return false;
				if (
					this.record.startRequest &&
					(proof?.keyed === false || proof === undefined)
				)
					// A reserved but never dispatched key can be released, but even
					// that path must wait for an explicit gesture before a legacy Start.
					return mayHaveStarted ? stop("unconfirmed", UNCONFIRMED) : refuse();
				if (proof !== null) {
					if (this.record.phase !== "starting") {
						// The existing admission commit freezes the WHOLE wire body.
						// There is no new pre-POST write on the ordinary fast path.
						const saved = await this.persist(
							(record) => ({
								...record,
								phase: "starting",
								startRequest:
									record.startRequest ??
									(proof?.keyed && record.selection
										? { ...record.selection, create_request_id: deps.uuid() }
										: undefined),
							}),
							active,
						);
						if (!saved) return false;
						if (!active()) return mayHaveStarted ? false : refuse();
					}
					const request = this.record.startRequest ?? this.record.selection;
					if (!request) return false;
					this.publish({ error: null });
					requestingStart = true;
					const reply = await deps.start(
						copy(request),
						() => active() && Date.now() < deadline,
						proof,
					);
					return this.adopt(reply.session_id, ownsWrite);
				}
			} catch (failure) {
				if (!ownsWrite()) return false;
				const preflight = failure instanceof StartNotDispatched;
				const detail = preflight ? failure.cause : failure;
				const error = isRelayError(detail) ? detail : null;
				if (classifyFailure(detail) === "unauthorized") {
					return stop("blocked", UNAUTHORIZED);
				} else if (preflight) {
					// This invocation never entered transport. Settle it now, not
					// after a backoff that a route change could abort. A prior wire
					// attempt, including an unproven cold receipt, is still unknown.
					return mayHaveStarted
						? stop("unconfirmed", UNCONFIRMED)
						: refuse(
								detail instanceof StartupDispatchVeto ? undefined : detail,
							);
				} else if (
					this.record.startRequest &&
					error?.status === 409 &&
					error.code === "create_indeterminate" &&
					error.sessionId
				) {
					return stop("unconfirmed", UNCONFIRMED, {
						recoverySessionId: error.sessionId,
					});
				} else if (
					this.record.startRequest &&
					error?.code === "create_conflict"
				) {
					return stop("unconfirmed", failureMessage(error, UNCONFIRMED), {
						startConflict: true,
					});
				} else if (
					this.record.startRequest &&
					(error?.code === "create_capacity" ||
						error?.code === "create_receipts_unavailable" ||
						error?.code === "start_target_unsaved")
				) {
					// Even a receipt-store error can be AFTER spawn. Never replace its key.
					return stop("unconfirmed", failureMessage(error, UNCONFIRMED));
				} else if (requestingStart && startRefusedBeforeAdmission(error)) {
					return mayHaveStarted
						? stop("unconfirmed", UNCONFIRMED)
						: refuse(failure);
				} else if (error && outboxVerdict(error) !== "retry") {
					// An unmarked response may follow a create. Only the affirmative
					// checks above can release its immutable reservation. A discovery
					// refusal, by contrast, has not sent a Start at all.
					return !mayHaveStarted && !requestingStart
						? refuse(failure)
						: stop("unconfirmed", UNCONFIRMED);
				} else if (requestingStart) {
					if (!this.record.startRequest)
						return stop("unconfirmed", UNCONFIRMED);
					mayHaveStarted = true;
				}
				retryAfter = error?.retryAfterMs;
			}
			const delay = retryDelayMs(
				++failures,
				Math.random,
				OUTBOX_POLICY,
				retryAfter,
			);
			if (!active() || Date.now() + delay >= deadline) break;
			await backOff(delay, signal);
		}
		return active()
			? mayHaveStarted
				? stop("unconfirmed", UNCONFIRMED)
				: refuse()
			: false;
	}

	private async drain(epoch: number) {
		const deps = this.deps;
		const active = () => this.allowed(epoch);
		const ownsWrite = () => !this.revoked && deps.isCurrent();
		if (!active()) return;
		if (this.record.sessionId === null && !(await this.create(epoch, deps)))
			return;
		while (
			active() &&
			this.record.sessionId !== null &&
			this.record.queue.length > 0
		) {
			const message = this.record.queue[0];
			if (!message) return;
			try {
				await deps.send(this.record.sessionId, copy(message), active);
			} catch (failure) {
				if (failure instanceof StartupDispatchVeto || !ownsWrite()) return;
				const outcome = classifyFailure(failure);
				if (outcome === "definitive") {
					// A definitive refusal returns these bytes, not just an error. If
					// a new editor revision arrives during the commit, merge into it.
					const saved = await this.putBack([message], ownsWrite);
					if (saved)
						this.publish({ error: failureMessage(failure, SEND_REFUSED) });
					else return;
					continue;
				}
				await this.persist((record) => ({ ...record, phase: "blocked" }));
				this.publish({
					error: outcome === "unauthorized" ? UNAUTHORIZED : BLOCKED,
				});
				return;
			}
			if (!ownsWrite()) return;
			/* Delivered BEFORE the queue drops it, so in no published frame is the
			 * message in neither list (the row would blink out). For that instant it
			 * is in both; the view dedupes by `command_id`, preferring this one. */
			this.publish(
				{
					// A Retry replays the same id; it must not stack a second row.
					delivered: [
						...this.value.delivered.filter(
							(held) => held.command_id !== message.command_id,
						),
						copy(message),
					],
				},
				false,
			);
			// If this commit fails, the same immutable ID remains the retry authority.
			if (
				!(await this.persist((record) => ({
					...record,
					queue: record.queue.filter(
						(entry) => entry.command_id !== message.command_id,
					),
				})))
			) {
				this.record.phase = "blocked";
				this.publish({ phase: "blocked" });
				return;
			}
			this.publish({ error: null });
		}
	}

	/** The reader's way out of a queue nothing can drain. Every queued message
	 *  returns to the editor it came from — text joined in arrival order, images in
	 *  the same order — and the queue is cleared in the same committed transaction,
	 *  so one message can never be both "queued" and "in the editor". */
	async restoreQueueToDraft(): Promise<boolean> {
		return this.changeQueue(true);
	}

	private async changeQueue(restore: boolean): Promise<boolean> {
		const epoch = this.epoch;
		const active = () => this.allowed(epoch);
		await this.ready;
		if (!active() || this.queueChange || this.record.queue.length === 0)
			return false;
		this.queueChange = true;
		try {
			// A passive exact observation can be cancelled. A command that may
			// already be admitted, or a witnessed adoption, still owns the head.
			if (this.observation) {
				this.observation.abort();
				await this.flight;
			}
			if (!active()) return false;
			return await this.replaceQueue(restore, active);
		} finally {
			this.queueChange = false;
		}
	}

	private async replaceQueue(restore: boolean, active: () => boolean) {
		/* A drain owns the queue head while it is in flight: moving or dropping the
		 * queue under it let an admitted message be re-sent under a new id (duplicate
		 * delivery) or lost with no id to reconcile (R11-1). Refusing is honest and
		 * immediate; the reader can act the moment the flight settles. */
		if (this.flight !== null) {
			this.publish({ error: QUEUE_BUSY });
			return false;
		}
		if (!restore)
			return this.persist((record) => ({ ...record, queue: [] }), active);
		return this.putBack(this.record.queue, active);
	}

	private async putBack(queue: ContinuationEnvelope[], active: () => boolean) {
		let revision = -1;
		const ids = new Set(queue.map((message) => message.command_id));
		const saved = await this.persist((record) => {
			revision = this.draftRevision;
			return {
				...record,
				queue: record.queue.filter((message) => !ids.has(message.command_id)),
				draft: mergeQueuedDraft(record.draft, queue),
			};
		}, active);
		if (!saved || this.revoked || !this.deps.isCurrent()) return false;
		const typedWhileSaving = revision !== this.draftRevision;
		const draft = typedWhileSaving
			? mergeQueuedDraft(this.value.draft, queue)
			: this.record.draft;
		this.draftRevision++;
		this.publish({ draft });
		if (typedWhileSaving) await this.persist((record) => record);
		return true;
	}

	/** The transcript now carries these ids: their delivered rows are owned by
	 *  the session's own entries, so the pending stand-ins are dropped. Keyed on
	 *  the envelope's `command_id`, which the relay writes as the user entry's
	 *  id (`features/session/pending-echo.ts`, "Reconciliation is by IDENTITY").
	 *  A no-op (no publish) when nothing changes, so a caller may report every
	 *  frame's ids. */
	witness(ids: ReadonlySet<string>): void {
		const kept = this.value.delivered.filter(
			(message) => !ids.has(message.command_id),
		);
		if (kept.length === this.value.delivered.length) return;
		this.publish({ delivered: kept }, false);
	}

	/** Explicit discard. Queued bytes are the reader's; they go only when said so. */
	async discardQueue(): Promise<boolean> {
		return this.changeQueue(false);
	}

	private async recoverExact(epoch: number, sessionId: string) {
		const deps = this.deps;
		const observe = new AbortController();
		const active = () => this.allowed(epoch) && !observe.signal.aborted;
		if (!active() || !deps.recover || this.queueChange) return;
		this.observation = observe;
		try {
			const witnessed = await deps.recover(sessionId, active, observe.signal);
			if (!witnessed || !deps.isCurrent() || this.revoked) return;
			// The projection callback checked the visit synchronously. The exact
			// live witness owns durability from there, even if New
			// commits before that write. It never owns the newer visit's dispatch.
			this.observation = null;
			if (
				await this.adopt(sessionId, () => !this.revoked && deps.isCurrent())
			) {
				this.publish({ error: null });
				if (this.allowed(epoch)) this.pendingKick = true;
			}
		} catch (failure) {
			if (active())
				this.publish({ error: failureMessage(failure, UNCONFIRMED) });
		} finally {
			if (this.observation === observe) this.observation = null;
		}
	}

	async retry() {
		const epoch = this.epoch;
		const active = () => this.allowed(epoch);
		await this.ready;
		if (!active() || this.queueChange || this.record.queue.length === 0) return;
		this.explicitOnly = false;
		if (this.record.phase === "unconfirmed") {
			if (this.record.recoverySessionId !== undefined) {
				if (!this.flight) {
					const sid = this.record.recoverySessionId;
					this.launch(() => this.recoverExact(epoch, sid));
				}
				return;
			}
			if (!this.record.startRequest || this.record.startConflict) return;
			if (
				await this.persist(
					(record) => ({ ...record, phase: "starting" }),
					active,
				)
			) {
				if (active()) this.kick();
			}
			return;
		}
		if (
			this.record.sessionId !== null &&
			(await this.persist((record) => ({ ...record, phase: "ready" }), active))
		) {
			this.publish({ error: null });
			if (active()) this.kick();
		} else if (
			this.record.phase === "draft" ||
			this.record.phase === "refused" ||
			this.record.phase === "starting"
		) {
			/* A refused create is retryable: nothing was made, so this is a NEW attempt
			 * with the selection as it stands, not a replay of an unknown outcome. */
			if (
				this.record.phase === "refused" &&
				!(await this.persist(
					(record) => ({ ...record, phase: "draft" }),
					active,
				))
			)
				return;
			this.publish({ error: null });
			if (active()) this.kick();
		}
	}
	pause() {
		this.active = false;
		this.epoch += 1;
		this.pendingKick = false;
		this.visitAbort.abort();
		this.visitAbort = new AbortController();
		this.observation?.abort();
	}
	resume(exact = false) {
		this.active = true;
		if (exact || !this.explicitOnly) this.kick();
	}
	/** Stop writes before the auth owner purges storage. A late HTTP response must
	 * not recreate private data after sign-out's cleanup completed. */
	revoke() {
		this.revoked = true;
		this.pause();
		this.publish({
			draft: { text: "", images: [] },
			queue: [],
			delivered: [],
			error: null,
		});
	}
	async flush() {
		await this.ready;
		await this.tail;
	}
	/**
	 * "Nothing of mine is still running": the persistence tail AND the drain.
	 *
	 * Separate from `flush()` on purpose. `flush()` is the persistence barrier the
	 * typing path uses while a create may legitimately still be in flight; a
	 * retirement that waited on it would be wrong to redefine. This is the one
	 * retirement awaits before the purge (review round 2, R1-4: `flush()` alone
	 * reported quiescence with `client.command` still open).
	 */
	async quiesce() {
		await this.ready;
		await this.flight;
		await this.tail;
	}
	async settled() {
		await this.flush();
		await this.flight;
		await this.tail;
	}
}

const CREATE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function validRecord(value: StartupRecord, scope: string): boolean {
	return (
		value?.version === 1 &&
		value.scope === scope &&
		[
			"draft",
			"starting",
			"ready",
			"refused",
			"unconfirmed",
			"blocked",
		].includes(value.phase) &&
		(value.sessionId === null ||
			(typeof value.sessionId === "string" && value.sessionId.length > 0)) &&
		(value.selection === null ||
			(typeof value.selection?.cwd === "string" &&
				value.selection.cwd.length > 0)) &&
		(value.startRequest === undefined ||
			(value.sessionId === null &&
				value.selection !== null &&
				typeof value.startRequest?.create_request_id === "string" &&
				CREATE_ID.test(value.startRequest.create_request_id) &&
				Object.entries(value.startRequest).every(
					([name, field]) =>
						name === "create_request_id" ||
						([
							"cwd",
							"provider",
							"model_id",
							"effort",
							"agent",
							"team",
						].includes(name) &&
							typeof field === "string"),
				) &&
				["starting", "unconfirmed", "blocked"].includes(value.phase))) &&
		(value.recoverySessionId === undefined ||
			(value.startRequest !== undefined &&
				value.phase === "unconfirmed" &&
				typeof value.recoverySessionId === "string" &&
				value.recoverySessionId.length > 0)) &&
		(value.startConflict === undefined ||
			(value.startConflict === true && value.startRequest !== undefined)) &&
		typeof value.draft?.text === "string" &&
		Array.isArray(value.draft.images) &&
		Array.isArray(value.queue) &&
		value.queue.length <= 64 &&
		value.queue.every(isValidEnvelope)
	);
}
