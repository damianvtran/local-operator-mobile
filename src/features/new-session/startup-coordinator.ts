import type { PromptImage } from "@/contracts";
import { afterPhotoPaint } from "@/features/session/send-paint";
import { t } from "@/i18n";
import type { StartSessionRequest } from "@/relay/endpoints";
import { isRelayError } from "@/relay/errors";
import {
	type ContinuationEnvelope,
	isValidEnvelope,
} from "@/relay/retry-envelope";

export type StartupPhase =
	| "draft"
	| "starting"
	| "ready"
	/* A DEFINITE refusal of the create (the relay answered, nothing was made): the
	 * queue survives and the reader may correct the selection and send again —
	 * unlike `unconfirmed`, which means no answer arrived and a second POST could
	 * make a second conversation. */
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
	draft: StartupDraft;
	queue: ContinuationEnvelope[];
};
export type StartupSnapshot = StartupRecord & {
	/** Tap-time rows only. Never part of a recoverable or dispatchable queue. */
	saving?: ContinuationEnvelope[];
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
	};
	start(selection: StartSessionRequest): Promise<{ session_id: string }>;
	send(sessionId: string, message: ContinuationEnvelope): Promise<void>;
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

/** Refusal and failed admission are both reversible. A newer editor must
 * survive, including any attachments added while storage was outstanding. */
const putBack = (
	submitted: { text: string; images?: PromptImage[] },
	current: StartupDraft,
): StartupDraft => ({
	text: [submitted.text, current.text].filter(Boolean).join("\n\n"),
	images: [...(submitted.images ?? []), ...current.images],
});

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
	isRelayError(error) && error.code === "image_too_large"
		? t("mobile.session.composer.images_too_large")
		: isRelayError(error) && error.displayableMessage.trim() !== ""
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
 * Legacy creation has no idempotency key, so a pending/unknown create is terminal
 * until a person reconciles it. Never guess a session from the latest listing. */
export class StartupCoordinator {
	readonly ready: Promise<void>;
	private record: StartupRecord;
	private value: StartupSnapshot;
	private draftRevision = 0;
	private userDraftEdited = false;
	private reservedRevision = -1;
	// While the editor paints empty, preceding writes must still see the
	// submitted draft until the transaction that replaces it with a queue row.
	private savingDraft: StartupDraft | null = null;
	private tail: Promise<void> = Promise.resolve();
	private queuedEdit: Promise<void> | null = null;
	private flight: Promise<void> | null = null;
	private pendingKick = false;
	private listeners = new Set<() => void>();
	private active = true;
	private revoked = false;
	private unreadable = false;
	private epoch = 0;

	constructor(
		private readonly scope: string,
		private deps: StartupDeps,
	) {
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
	hasDraftEdits = (): boolean => this.userDraftEdited;
	/** A late optional proof may fill only a genuinely untouched empty editor.
	 * User typing/discard, submitted work and an existing SID are never inferred. */
	async restoreDraft(
		draft: StartupDraft,
		markProvenance: () => void,
	): Promise<boolean> {
		await this.ready;
		if (
			this.revoked ||
			this.unreadable ||
			!this.value.loaded ||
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
		await this.persist((record) => ({ ...record, draft: this.value.draft }));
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

	private returnToDraft(
		submitted: { text: string; images?: PromptImage[] },
		patch: Partial<StartupSnapshot>,
	) {
		this.draftRevision++;
		this.savingDraft = null;
		this.publish({ ...patch, draft: putBack(submitted, this.value.draft) });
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
				if (this.record.selection !== null) {
					const {
						provider: _provider,
						model_id: _model,
						effort: _effort,
						...kept
					} = this.record.selection;
					this.record.selection = kept;
				}
				// A process may have died after the POST but before saving the SID.
				if (this.record.phase === "starting" && this.record.sessionId === null)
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
		paint?: Promise<void>,
	): Promise<boolean> {
		let success = false;
		const operation = this.tail.then(async () => {
			await this.ready;
			if (this.unreadable || this.revoked) return;
			// Transforms replace fields, never mutate the previous record. Share the
			// immutable photo bytes instead of round-tripping the editor and FIFO
			// through JSON before the store itself serializes them.
			if (this.queuedEdit === operation) this.queuedEdit = null;
			if (paint) await paint;
			if (this.revoked) return;
			const next = transform({
				...this.record,
				draft: this.savingDraft ?? this.value.draft,
			});
			try {
				await this.deps.store.save(next);
				if (this.revoked) return;
				this.record = next;
				this.publish({ ...next, draft: this.value.draft });
				success = true;
			} catch {
				if (!this.revoked) this.publish({ error: SAVE_FAILED });
			}
		});
		this.tail = operation;
		return operation.then(() => success);
	}

	/** Serialize recovery acknowledgements behind the ordinary write they cover. */
	persistRecoveryMetadata(update: () => void): Promise<boolean> {
		return this.persist((record) => {
			update();
			return record;
		});
	}
	edit(text: string, images: PromptImage[]) {
		if (this.revoked) return;
		this.draftRevision += 1;
		this.savingDraft = null;
		// Own the two string fields on attachment changes. Typing and dictation
		// pass our existing array back, so a text edit need not touch the bytes.
		const owned =
			images === this.value.draft.images
				? images
				: images.map((image) => ({ ...image }));
		this.publish({ draft: { text, images: owned } });
		// Only a not-yet-started editor write at the very end can cover this
		// revision. Admission, configuration and metadata remain FIFO barriers.
		if (this.queuedEdit === this.tail) return;
		void this.persist((record) => record);
		this.queuedEdit = this.tail;
	}

	async configure(selection: StartSessionRequest, replace = false) {
		await this.ready;
		/* A selected target is immutable once creation is in progress or a SID exists.
		 * `refused` is neither: the relay answered "no", so nothing was created and the
		 * reader is correcting a request that never happened. It is therefore treated
		 * as editable and returns to `draft` — otherwise the copy told them to check
		 * the folder while every control that could change it stayed disabled (QA). */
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
			return { ...record, phase: "draft", selection: copy(selection) };
		});
		if (saved && applied) this.kick();
	}

	async enqueue(onAccepted?: () => void) {
		if (this.revoked || this.reservedRevision === this.draftRevision) return;
		/* Nothing may be added to a queue that cannot drain. An unconfirmed create
		 * has no session id and no automatic recovery (`retry()` refuses it), so an
		 * append here is the trap UX U1 found: Send looked enabled and silently
		 * stacked text that could never leave. The draft stays the reader's. */
		if (this.record.phase === "unconfirmed" && this.record.sessionId === null) {
			this.publish({ error: UNCONFIRMED_SEND });
			return;
		}
		const draft = this.value.draft;
		if (draft.text.trim() === "" && draft.images.length === 0) return;
		if (this.record.queue.length + (this.value.saving?.length ?? 0) >= 64) {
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
		// Reserve the FIFO position synchronously, but do not make it dispatchable
		// or checkpoint the empty editor until the atomic outbox write succeeds.
		this.savingDraft = draft;
		const admission = this.persist(
			(record) => ({
				...record,
				queue: [...record.queue, envelope],
				draft: this.value.draft,
			}),
			draft.images.length ? afterPhotoPaint() : undefined,
		);
		this.publish(
			{
				saving: [...(this.value.saving ?? []), envelope],
				draft: { text: "", images: [] },
			},
			false,
		);
		const saved = await admission;
		if (this.revoked) return;
		const saving = this.value.saving?.filter((item) => item !== envelope);
		if (this.savingDraft === draft) this.savingDraft = null;
		if (!saved) {
			this.returnToDraft(draft, { saving });
			return;
		}
		if (revision === this.draftRevision) {
			this.draftRevision += 1;
			this.publish({ saving, draft: { text: "", images: [] } });
		} else this.publish({ saving });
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
			!this.revoked &&
			!this.unreadable &&
			this.deps.isCurrent()
		);
	}
	bind(deps: StartupDeps) {
		this.epoch += 1;
		this.deps = deps;
		this.active = true;
	}
	private kick() {
		if (
			!this.allowed() ||
			this.record.queue.length === 0 ||
			this.record.phase === "blocked" ||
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
		this.flight = Promise.resolve()
			.then(() => this.drain())
			.finally(() => {
				this.flight = null;
				if (this.pendingKick) {
					this.pendingKick = false;
					this.kick();
				}
			});
	}
	private async drain() {
		const epoch = this.epoch;
		const deps = this.deps;
		if (!this.allowed(epoch)) return;
		if (this.record.sessionId === null) {
			const selection = this.record.selection;
			if (selection === null) return;
			if (!(await this.persist((record) => ({ ...record, phase: "starting" }))))
				return;
			if (!this.allowed(epoch)) return;
			let sessionId: string;
			try {
				sessionId = (await deps.start(copy(selection))).session_id;
			} catch (failure) {
				const outcome = classifyFailure(failure);
				if (outcome === "definitive") {
					// The relay refused the request itself: nothing exists, so the queue
					// stays and the selection becomes correctable again.
					await this.persist((record) => ({ ...record, phase: "refused" }));
					this.publish({
						error: failureMessage(failure, REFUSED),
					});
					return;
				}
				// Unauthorized and ambiguous both stop automatic work; only the ambiguous
				// case is a permanent HOLD, because only it could have created something.
				await this.persist((record) => ({
					...record,
					phase: outcome === "unauthorized" ? "blocked" : "unconfirmed",
				}));
				this.publish({
					error: outcome === "unauthorized" ? UNAUTHORIZED : UNCONFIRMED,
				});
				return;
			}
			// Late completion may save its own SID, but cannot navigate or dispatch in
			// a replaced scope. Explicit privacy revocation forbids even that write.
			if (
				!(await this.persist((record) => ({
					...record,
					sessionId,
					phase: "ready",
				})))
			)
				return;
		}
		while (
			this.allowed(epoch) &&
			this.record.sessionId !== null &&
			this.record.queue.length > 0
		) {
			const message = this.record.queue[0];
			if (!message) return;
			try {
				await deps.send(this.record.sessionId, {
					...message,
					...(message.images
						? { images: message.images.map((image) => ({ ...image })) }
						: {}),
				});
				if (this.revoked) return;
			} catch (failure) {
				if (this.revoked) return;
				const outcome = classifyFailure(failure);
				if (outcome === "definitive") {
					/* The relay answered "no" about THIS command. Replaying it would be a
					 * lie about delivery and would stall everything behind it, so the item
					 * leaves the queue and its bytes go back to the editor the reader owns. */
					const restored = await this.persist((record) => ({
						...record,
						queue: record.queue.filter(
							(entry) => entry.command_id !== message.command_id,
						),
						draft: putBack(message, record.draft),
					}));
					if (this.revoked) return;
					if (!restored) {
						// No committed removal: do not spin against a rejected head.
						this.record.phase = "blocked";
						this.publish({ phase: "blocked" });
						return;
					}
					this.returnToDraft(message, {
						error: failureMessage(failure, SEND_REFUSED),
					});
					continue;
				}
				await this.persist((record) => ({ ...record, phase: "blocked" }));
				this.publish({
					error: outcome === "unauthorized" ? UNAUTHORIZED : BLOCKED,
				});
				return;
			}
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
						message,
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
		await this.ready;
		if (!this.allowed() || this.record.queue.length === 0) return false;
		/* A drain owns the queue head while it is in flight: moving or dropping the
		 * queue under it let an admitted message be re-sent under a new id (duplicate
		 * delivery) or lost with no id to reconcile (R11-1). Refusing is honest and
		 * immediate; the reader can act the moment the flight settles. */
		if (this.flight !== null) {
			this.publish({ error: QUEUE_BUSY });
			return false;
		}
		/* The merge is computed INSIDE the transaction, against the record's draft at
		 * execution time: the editor may have been typed into while this awaited the
		 * persistence tail, and merging a stale snapshot would silently drop it. */
		const revision = this.draftRevision;
		let merged: StartupDraft | null = null;
		const saved = await this.persist((record) => {
			const held = record.queue;
			const text = [record.draft.text, ...held.map((message) => message.text)]
				.filter((part) => part.trim() !== "")
				.join("\n\n");
			const images = [
				...record.draft.images,
				...held.flatMap((message) => message.images ?? []),
			].map((image) => ({ ...image }));
			merged = { text, images };
			return { ...record, queue: [], draft: { text, images } };
		});
		if (!saved || merged === null) return false;
		if (revision === this.draftRevision) {
			// Only repaint the editor if nobody typed during the transaction; a newer
			// keystroke is the reader's, and the next edit persists it over this merge.
			this.draftRevision += 1;
			this.publish({ draft: merged });
		}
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
		await this.ready;
		if (!this.allowed() || this.record.queue.length === 0) return false;
		if (this.flight !== null) {
			this.publish({ error: QUEUE_BUSY });
			return false;
		}
		return this.persist((record) => ({ ...record, queue: [] }));
	}

	async retry() {
		await this.ready;
		if (!this.allowed() || this.record.phase === "unconfirmed") return;
		if (
			this.record.sessionId !== null &&
			(await this.persist((record) => ({ ...record, phase: "ready" })))
		) {
			this.publish({ error: null });
			this.kick();
		} else if (
			this.record.phase === "draft" ||
			this.record.phase === "refused"
		) {
			/* A refused create is retryable: nothing was made, so this is a NEW attempt
			 * with the selection as it stands, not a replay of an unknown outcome. */
			if (this.record.phase === "refused")
				await this.persist((record) => ({ ...record, phase: "draft" }));
			this.publish({ error: null });
			this.kick();
		}
	}
	pause() {
		this.active = false;
		this.epoch += 1;
	}
	resume() {
		this.active = true;
		this.kick();
	}
	/** Stop writes before the auth owner purges storage. A late HTTP response must
	 * not recreate private data after sign-out's cleanup completed. */
	revoke() {
		this.revoked = true;
		this.active = false;
		this.savingDraft = null;
		this.publish({
			draft: { text: "", images: [] },
			queue: [],
			saving: [],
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

function validRecord(value: StartupRecord, scope: string): boolean {
	return (
		value.version === 1 &&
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
			(typeof value.selection.cwd === "string" &&
				value.selection.cwd.length > 0)) &&
		typeof value.draft?.text === "string" &&
		Array.isArray(value.draft.images) &&
		Array.isArray(value.queue) &&
		value.queue.length <= 64 &&
		value.queue.every(isValidEnvelope)
	);
}
