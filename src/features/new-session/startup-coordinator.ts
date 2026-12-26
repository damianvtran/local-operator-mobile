import type { PromptImage } from "@/contracts";
import {
	OUTBOX_POLICY,
	outboxVerdict,
	retryDelayMs,
} from "@/features/session/outbox";
import { afterPhotoPaint } from "@/features/session/send-paint";
import { t } from "@/i18n";
import type { StartSessionRequest, StartupRequest } from "@/relay/endpoints";
import { isRelayError, RelayError, START_RECEIPT_SID } from "@/relay/errors";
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
	/** Only issued after a live receipt advertisement. While set, selection is
	 * the immutable wire body, not a suggestion for the next editor. */
	createRequestId?: string;
	/** Not an adopted SID: only an explicit, matching Resume can release this hold. */
	recoverySessionId?: string;
	/** Separate the reader's caption from generated asset metadata and from
	 * the next draft. Without a FIFO this is unsent recovery, never a send. */
	contextCaption?: string;
	contextRefused?: boolean;
	/** Only a gesture that requested a new chat may create an association.
	 * A later unlink must not turn a pending reply into a link request. */
	contextNeedsLink?: boolean;
	draft: StartupDraft;
	queue: ContinuationEnvelope[];
};
export type StartupSnapshot = StartupRecord & {
	/** Tap-time rows only. Never part of a recoverable or dispatchable queue. */
	saving?: ContinuationEnvelope[];
	preparing?: boolean;
	linkFailed?: boolean;
	/** Navigation receipt only. Never authority for another send. */
	deliveredSessionId?: string;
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
	/** A different transport invalidates a flight; another view of it does not. */
	client?: object;
	/** External context is captured once per gesture, not reconstructed on a
	 * retry. The plain editor remains independent of the immutable payload. */
	context?: {
		sessionId: string | null;
		prepare(text: string): Promise<StartupDraft>;
		link(sessionId: string): Promise<void>;
	};
	store: {
		load(): Promise<StartupRecord | null>;
		save(record: StartupRecord): Promise<void>;
	};
	canKeyStart?(): boolean;
	beginBackgroundTask?(): () => void;
	resumeSession?(
		sessionId: string,
		beforeDispatch: () => void,
	): Promise<{ session_id: string; starting?: unknown }>;
	start(
		selection: StartupRequest,
		beforeDispatch: () => void,
	): Promise<{ session_id: string }>;
	send(
		sessionId: string,
		message: ContinuationEnvelope,
		beforeDispatch: () => void,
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
const startRefusalMessage = (failure: unknown) =>
	isRelayError(failure) &&
	[
		"invalid_start_directory",
		"invalid_start_selection",
		"invalid_start_effort",
	].includes(failure.code ?? "")
		? t("mobile.home.startup_queue.change_settings")
		: failureMessage(failure, REFUSED);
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
const unconfirmedMessage = (record: StartupRecord) =>
	record.recoverySessionId
		? t("mobile.home.startup_queue.resume_note")
		: record.createRequestId
			? t("mobile.home.startup_queue.retry_start")
			: t("mobile.home.startup_queue.legacy_start");
const QUEUE_BUSY =
	"A message is being sent right now. Try again when it finishes.";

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
	private discarding = false;
	private listeners = new Set<() => void>();
	private active = true;
	private foreground = true;
	private releaseSend: (() => void) | null = null;
	private readonly waitingForPaint = new Set<() => void>();
	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	private folderTimer: ReturnType<typeof setTimeout> | null = null;
	private retryUntil = 0;
	private failures = 0;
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
				if (!validRecord(saved, this.scope, !!this.deps.context))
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
				// An admitted keyed request is not a restored picker default: changing
				// even one field would invalidate the relay's fingerprint.
				if (this.record.selection !== null && !this.record.createRequestId) {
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
						error:
							this.record.phase === "unconfirmed"
								? unconfirmedMessage(this.record)
								: null,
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

	async configure(
		selection: StartSessionRequest,
		replace: boolean | "sync" = false,
	) {
		await this.ready;
		/* A selected target is immutable once creation is in progress or a SID exists.
		 * `refused` is neither: the relay answered "no", so nothing was created and the
		 * reader is correcting a request that never happened. It is therefore treated
		 * as editable and returns to `draft` — otherwise the copy told them to check
		 * the folder while every control that could change it stayed disabled (QA). */
		const applies = (record: StartupRecord) =>
			record.sessionId === null &&
			// Passive picker/default synchronization must neither change an
			// already submitted target nor silently retry a refused Start.
			(!record.queue.length ||
				!record.selection ||
				(record.phase === "refused" && replace === true)) &&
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

	/** Locking is not navigation. Only a foreground gesture gets grace, from
	 * the tap (before any storage await) to the last ACK or a stopped queue. */
	private beginSend() {
		this.releaseSend ??= this.deps.beginBackgroundTask?.() ?? (() => {});
	}
	private endSend() {
		if (this.folderTimer !== null) clearTimeout(this.folderTimer);
		this.folderTimer = null;
		this.releaseSend?.();
		this.releaseSend = null;
	}
	private finishIfIdle() {
		if (
			this.flight ||
			this.value.saving?.length ||
			this.value.preparing ||
			this.retryTimer ||
			!this.releaseSend
		)
			return;
		// Send can beat the initial directory read. Give it the same bounded
		// window as the request, never a permanent background assertion.
		if (
			this.record.phase === "draft" &&
			!this.record.selection &&
			this.record.queue.length
		) {
			this.folderTimer ??= setTimeout(
				() => this.endSend(),
				OUTBOX_POLICY.attemptTimeoutMs,
			);
			return;
		}
		this.endSend();
	}
	private photoPaint() {
		// A locked phone may stop producing animation frames immediately.
		return new Promise<void>((resolve) => {
			const done = () => {
				this.waitingForPaint.delete(done);
				resolve();
			};
			this.waitingForPaint.add(done);
			void afterPhotoPaint().then(done);
		});
	}
	async enqueue(onAccepted?: () => void) {
		if (
			this.revoked ||
			this.unreadable ||
			this.reservedRevision === this.draftRevision
		)
			return;
		// A queued failure has a distinct retry action. If the user has already
		// moved it back to the editor (including on an older build), Send must
		// submit the edited bytes, not append to a terminal queue.
		if (this.record.phase === "unconfirmed" && this.record.queue.length) {
			this.publish({ error: unconfirmedMessage(this.record) });
			return;
		}
		const draft = this.value.draft;
		if (draft.text.trim() === "" && draft.images.length === 0) return;
		if (this.record.queue.length + (this.value.saving?.length ?? 0) >= 64) {
			this.publish({ error: "The queue is full. Your draft is still here." });
			return;
		}
		if (!this.active || !this.foreground || !this.deps.isCurrent()) return;
		const context = this.deps.context;
		if (
			context &&
			(this.value.preparing ||
				this.value.contextCaption !== undefined ||
				this.value.saving?.length ||
				this.record.queue.length)
		)
			return;
		this.beginSend();
		const revision = this.draftRevision;
		this.reservedRevision = revision;
		let payload = draft;
		if (context) {
			const epoch = this.epoch;
			this.publish({
				preparing: true,
				error: null,
				linkFailed: false,
				deliveredSessionId: undefined,
			});
			try {
				payload = await context.prepare(draft.text);
				if (!this.allowed(epoch)) throw new Error("authorization changed");
			} catch {
				this.reservedRevision = -1;
				if (!this.revoked && this.deps.isCurrent()) {
					if (revision !== this.draftRevision)
						await this.keepCaption(draft.text);
					if (!this.revoked)
						this.publish({
							preparing: false,
							error: t("mobile.session.composer.not_sent_storage"),
						});
				}
				this.finishIfIdle();
				return;
			}
		}
		const envelope: ContinuationEnvelope = {
			op: "prompt",
			command_id: this.deps.uuid(),
			text: payload.text,
			...(payload.images.length ? { images: payload.images } : {}),
		};
		// Reserve the FIFO position synchronously, but do not make it dispatchable
		// or checkpoint the empty editor until the atomic outbox write succeeds.
		const unchanged = revision === this.draftRevision;
		if (unchanged) this.savingDraft = draft;
		const admission = this.persist(
			(record) => ({
				...record,
				phase:
					(record.phase === "unconfirmed" || record.phase === "refused") &&
					!record.queue.length &&
					!record.createRequestId
						? "draft"
						: record.phase,
				...(context
					? // The asset’s current binding is authoritative, including an
						// explicit unlink. Only a pending FIFO can own an earlier SID.
						{
							selection: {},
							sessionId: context.sessionId,
							phase: context.sessionId
								? ("ready" as const)
								: ("draft" as const),
							contextCaption: draft.text,
							contextNeedsLink: context.sessionId === null,
							contextRefused: undefined,
						}
					: {}),
				queue: [...record.queue, envelope],
				draft: this.value.draft,
			}),
			draft.images.length ? this.photoPaint() : undefined,
		);
		this.publish(
			{
				preparing: false,
				...(context ? { contextCaption: draft.text } : {}),
				saving: [...(this.value.saving ?? []), envelope],
				...(unchanged ? { draft: { text: "", images: [] } } : {}),
			},
			false,
		);
		const saved = await admission;
		if (this.revoked) return;
		const saving = this.value.saving?.filter((item) => item !== envelope);
		if (this.savingDraft === draft) this.savingDraft = null;
		if (!saved) {
			if (context && revision !== this.draftRevision) {
				await this.keepCaption(draft.text);
				if (!this.revoked) this.publish({ saving });
			} else this.returnToDraft(draft, { saving, contextCaption: undefined });
			this.finishIfIdle();
			return;
		}
		if (revision === this.draftRevision) {
			this.draftRevision += 1;
			this.publish({ saving, draft: { text: "", images: [] } });
		} else this.publish({ saving });
		this.kick(
			this.record.phase === "unconfirmed" && this.record.queue[0] === envelope,
		);
		this.finishIfIdle();
		// Admission is the intentional UI transition, not the tap or a transient
		// `starting` render (React may batch that render with the start receipt).
		// Dispatch is already scheduled; a keyboard animation never gates it.
		onAccepted?.();
	}

	/** Preserve even when the admission write itself failed. Subsequent edits
	 * carry the caption if the device remains unwritable. */
	private async keepCaption(text: string) {
		if (this.revoked || !this.deps.isCurrent()) return;
		this.record = { ...this.record, contextCaption: text };
		this.publish({ contextCaption: text });
		await this.persist((record) => ({ ...record, contextCaption: text }));
	}
	async restoreCaption() {
		const text = this.record.contextCaption;
		if (
			!this.deps.context ||
			!text ||
			!this.active ||
			!this.allowed() ||
			this.value.preparing ||
			this.value.saving?.length ||
			this.record.queue.length
		)
			return;
		// A put-back is an edit, not an admission. Publish it synchronously so
		// keystrokes during the checkpoint apply to the combined text.
		this.draftRevision++;
		this.record = { ...this.record, contextCaption: undefined };
		this.publish({
			contextCaption: undefined,
			draft: putBack({ text }, this.value.draft),
			error: null,
		});
		await this.persist((record) => ({ ...record, contextCaption: undefined }));
	}

	private allowed(epoch = this.epoch) {
		return (
			epoch === this.epoch &&
			((this.active && this.foreground) || this.releaseSend !== null) &&
			!this.revoked &&
			!this.unreadable &&
			this.deps.isCurrent()
		);
	}
	bind(deps: StartupDeps) {
		if (deps.client !== this.deps.client || !this.deps.isCurrent())
			this.pause();
		this.deps = deps;
	}
	private kick(explicit = false) {
		if (
			!this.allowed() ||
			this.record.queue.length === 0 ||
			(!explicit &&
				["blocked", "unconfirmed", "refused"].includes(this.record.phase))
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
		if (this.folderTimer !== null) clearTimeout(this.folderTimer);
		this.folderTimer = null;
		const epoch = this.epoch;
		this.flight = Promise.resolve()
			.then(() => this.drain(epoch))
			.finally(() => {
				this.flight = null;
				if (this.pendingKick) {
					this.pendingKick = false;
					this.kick();
				}
				this.finishIfIdle();
			});
	}
	private async drain(epoch: number) {
		const deps = this.deps;
		if (!this.allowed(epoch) || !this.record.queue.length) return;
		const beforeDispatch = () => {
			if (!this.allowed(epoch))
				throw new RelayError("transport", "visit ended", { retry: "never" });
		};
		if (this.record.sessionId === null) {
			if (!this.record.selection) return;
			const previous = this.record.createRequestId;
			const recovery = this.record.recoverySessionId;
			if (previous && !deps.canKeyStart?.()) {
				this.publish({ error: t("mobile.home.startup_queue.check_start") });
				return;
			}
			const key = previous ?? (deps.canKeyStart?.() ? deps.uuid() : undefined);
			// Commit the exact selection and its key as one reservation. A cold
			// restart cannot tell whether a request escaped, so it offers Retry
			// rather than sending on launch or guessing from recent sessions.
			if (
				!(await this.persist((record) => ({
					...record,
					phase: "starting",
					contextRefused: undefined,
					createRequestId: key,
				})))
			) {
				this.hold(
					this.record.phase === "unconfirmed" ? "unconfirmed" : "refused",
				);
				return;
			}
			const selection = this.record.selection;
			if (!selection || this.revoked) return;
			this.publish({ error: null });
			let sessionId: string;
			try {
				beforeDispatch();
				if (recovery) {
					// Start only looks for a live owner. A receipt whose owner exited
					// needs explicit Resume; never accept a different or booting child.
					const reply = await deps.resumeSession?.(recovery, () => {
						beforeDispatch();
						if (!deps.canKeyStart?.())
							throw new Error("receipt support withdrawn");
					});
					if (reply?.session_id !== recovery || reply.starting === true)
						throw new Error("resume not confirmed");
					sessionId = recovery;
				} else {
					const request = key
						? { ...selection, create_request_id: key }
						: copy(selection);
					sessionId = (await deps.start(request, beforeDispatch)).session_id;
				}
			} catch (failure) {
				if (this.revoked) return;
				const outcome = classifyFailure(failure);
				// A later refusal says nothing about a prior unanswered attempt.
				// Nor does a proxy 5xx or a receipt conflict prove a failed spawn.
				const held =
					recovery ??
					(key && isRelayError(failure)
						? failure.startReceiptSessionId
						: undefined);
				// These two typed failures come from the agent/team binding gate
				// before spawn. A generic 503 does not carry that guarantee.
				const targetRefused =
					isRelayError(failure) &&
					failure.status === 503 &&
					(failure.code === "start_target_unsaved" ||
						failure.code === "start_target_registry_unavailable");
				const refused =
					!previous &&
					outcome === "definitive" &&
					isRelayError(failure) &&
					((failure.status ?? 0) < 500 || targetRefused) &&
					failure.status !== 403 &&
					failure.status !== 409;
				const phase =
					outcome === "unauthorized"
						? "blocked"
						: refused
							? "refused"
							: "unconfirmed";
				const result: Partial<StartupRecord> = {
					phase,
					contextRefused: deps.context && refused ? true : undefined,
					createRequestId: refused ? undefined : key,
					recoverySessionId: held,
				};
				const saved = await this.persist((record) => ({
					...record,
					...result,
				}));
				if (this.revoked) return;
				if (!saved) {
					// Keep the known outcome in memory. The next explicit Retry must
					// durably reserve again before dispatch. Cold “starting” remains
					// unconfirmed if the outcome never made it to disk.
					this.record = { ...this.record, ...result };
					this.publish(result);
				} else
					this.publish({
						error: refused
							? startRefusalMessage(failure)
							: outcome === "unauthorized"
								? UNAUTHORIZED
								: recovery
									? t("mobile.home.startup_queue.check_start")
									: unconfirmedMessage(this.record),
					});
				if (key && !held && saved && phase === "unconfirmed") {
					this.scheduleRetry(failure, epoch);
					if (this.retryTimer)
						this.publish({ error: t("mobile.home.startup_queue.retrying") });
				}
				return;
			}
			// Never send until the exact returned identity is durable. A late
			// response may settle its own record, but cannot start a new command.
			if (
				!(await this.persist((record) => ({
					...record,
					sessionId,
					phase: "ready",
					createRequestId: undefined,
					recoverySessionId: undefined,
				})))
			) {
				if (!this.revoked) this.hold("unconfirmed");
				return;
			}
			this.resetRetry();
		} else if (this.record.phase === "blocked") {
			if (
				!(await this.persist((record) => ({
					...record,
					phase: "ready",
					contextRefused: undefined,
				})))
			)
				return;
			this.publish({ error: null });
		}
		while (
			this.allowed(epoch) &&
			this.record.sessionId !== null &&
			this.record.queue.length > 0
		) {
			const message = this.record.queue[0];
			if (!message) return;
			try {
				await deps.send(
					this.record.sessionId,
					{
						...message,
						...(message.images
							? { images: message.images.map((image) => ({ ...image })) }
							: {}),
					},
					beforeDispatch,
				);
				if (this.revoked) return;
				this.resetRetry();
			} catch (failure) {
				if (this.revoked) return;
				const outcome = classifyFailure(failure);
				// A contextual send has no ordinary editor that can recreate the
				// exact media. Keep it actionable in place even after a refusal.
				if (outcome === "definitive" && !deps.context) {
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
				if (
					!(await this.persist((record) => ({
						...record,
						phase: "blocked",
						contextRefused:
							deps.context && outcome === "definitive" ? true : undefined,
					})))
				) {
					if (!this.revoked) {
						if (deps.context && outcome === "definitive")
							this.record.contextRefused = true;
						this.hold("blocked");
					}
					return;
				}
				this.publish({
					error:
						outcome === "unauthorized"
							? UNAUTHORIZED
							: outcome === "definitive"
								? t(
										isRelayError(failure) && failure.code === "image_too_large"
											? "mobile.session.composer.images_too_large"
											: "mobile.session.pending_echo.exhausted",
									)
								: BLOCKED,
				});
				if (outcome === "ambiguous") this.scheduleRetry(failure, epoch);
				return;
			}
			if (
				deps.context &&
				this.record.contextNeedsLink &&
				!this.deps.context?.sessionId &&
				this.allowed(epoch)
			) {
				// A failed association must NEVER replay an acknowledged command.
				try {
					await (this.deps.context ?? deps.context).link(this.record.sessionId);
				} catch {
					if (!this.revoked) this.publish({ linkFailed: true });
				}
				if (this.revoked) return;
			}
			/* Delivered BEFORE the queue drops it, so in no published frame is the
			 * message in neither list (the row would blink out). For that instant it
			 * is in both; the view dedupes by `command_id`, preferring this one. */
			this.publish(
				{
					deliveredSessionId: this.record.sessionId,
					// A Retry replays the same id; it must not stack a second row.
					delivered: [
						...(deps.context ? [] : this.value.delivered).filter(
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
					...(deps.context
						? {
								sessionId: null,
								phase: "draft" as const,
								contextCaption: undefined,
								contextNeedsLink: undefined,
								contextRefused: undefined,
							}
						: {}),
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
		if (this.deps.context) return false;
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
		this.resetRetry();
		this.endSend();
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
			return {
				...record,
				queue: [],
				draft: { text, images },
				phase: record.sessionId ? "ready" : record.phase,
			};
		});
		if (!saved || merged === null) return false;
		if (revision === this.draftRevision) {
			// Only repaint the editor if nobody typed during the transaction; a newer
			// keystroke is the reader's, and the next edit persists it over this merge.
			this.draftRevision += 1;
			this.publish({
				draft: merged,
				error:
					this.record.phase === "unconfirmed"
						? unconfirmedMessage(this.record)
						: null,
			});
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
		if (
			this.discarding ||
			(this.deps.context && (!this.active || !this.record.contextRefused))
		)
			return false;
		if (!this.allowed() || this.record.queue.length === 0) return false;
		if (this.flight !== null) {
			this.publish({ error: QUEUE_BUSY });
			return false;
		}
		this.resetRetry();
		this.endSend();
		// The old head remains visible until its removal commits. A second tap
		// during that interval must not dispatch it behind the discard write.
		this.discarding = true;
		const saved = await this.persist((record) => ({
			...record,
			queue: [],
			phase: !this.deps.context && record.sessionId ? "ready" : "draft",
			...(this.deps.context
				? {
						sessionId: null,
						contextCaption: undefined,
						contextNeedsLink: undefined,
						contextRefused: undefined,
					}
				: {}),
			createRequestId: undefined,
			recoverySessionId: undefined,
		}));
		this.discarding = false;
		if (saved) this.publish({ error: null });
		return saved;
	}

	/** If a checkpoint fails, never let an older in-memory phase silently
	 * run a second start. The last durable reservation also holds on launch. */
	private hold(phase: StartupPhase) {
		this.record = { ...this.record, phase };
		this.publish({ phase, contextRefused: this.record.contextRefused });
	}
	private resetRetry() {
		if (this.retryTimer) clearTimeout(this.retryTimer);
		this.retryTimer = null;
		this.retryUntil = 0;
		this.failures = 0;
	}
	private scheduleRetry(failure: unknown, epoch: number) {
		if (
			!this.allowed(epoch) ||
			!isRelayError(failure) ||
			outboxVerdict(failure) !== "retry"
		)
			return;
		// Share the outbox's measured backoff, but don't leave the startup
		// screen retrying beyond a single slow-request window. Retry stays live.
		if (!this.retryUntil)
			this.retryUntil = Date.now() + OUTBOX_POLICY.attemptTimeoutMs;
		const delay = retryDelayMs(
			++this.failures,
			Math.random,
			OUTBOX_POLICY,
			failure.retryAfterMs,
		);
		if (Date.now() + delay >= this.retryUntil) return;
		const head = this.record.queue[0];
		this.retryTimer = setTimeout(() => {
			this.retryTimer = null;
			if (
				this.allowed(epoch) &&
				this.record.queue[0] === head &&
				Date.now() <= this.retryUntil
			)
				this.kick(true);
			else if (this.allowed(epoch) && this.record.phase === "unconfirmed")
				this.publish({
					error: unconfirmedMessage(this.record),
				});
			this.finishIfIdle();
		}, delay);
	}
	async retry(sendInNewChat = false) {
		if (
			this.discarding ||
			!this.allowed() ||
			!this.active ||
			!this.foreground ||
			!this.record.queue.length ||
			this.flight
		)
			return;
		if (
			this.record.phase === "unconfirmed" &&
			!this.record.createRequestId &&
			!sendInNewChat
		)
			return;
		if (this.record.phase === "blocked" && !this.record.sessionId) return;
		this.resetRetry();
		this.beginSend();
		this.kick(true);
		this.finishIfIdle();
	}
	setForeground(foreground: boolean) {
		this.foreground = foreground;
		if (!foreground) {
			for (const finish of this.waitingForPaint) finish();
		} else if (this.active) {
			// Do not shorten a relay's Retry-After on unlock. The timer still
			// owns the exact head; ordinary admitted work can resume immediately.
			if (!this.retryTimer && !this.flight) this.kick();
		}
	}
	/** Navigation withdraws the editor, not an explicit Send. Only a gesture
	 * already holding the send lease can finish admission, creation and retry. */
	detach() {
		this.active = false;
		for (const finish of this.waitingForPaint) finish();
	}
	pause() {
		this.active = false;
		this.epoch += 1;
		if (this.retryTimer && this.record.phase === "unconfirmed")
			this.publish({ error: unconfirmedMessage(this.record) });
		this.resetRetry();
		this.endSend();
		for (const finish of this.waitingForPaint) finish();
	}
	resume(foreground = true) {
		this.active = true;
		this.setForeground(foreground);
	}
	/** Stop writes before the auth owner purges storage. A late HTTP response must
	 * not recreate private data after sign-out's cleanup completed. */
	revoke() {
		this.revoked = true;
		this.pause();
		this.savingDraft = null;
		this.publish({
			draft: { text: "", images: [] },
			queue: [],
			saving: [],
			preparing: false,
			contextCaption: undefined,
			contextNeedsLink: undefined,
			contextRefused: undefined,
			deliveredSessionId: undefined,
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

const CREATE_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validRecord(
	value: StartupRecord,
	scope: string,
	contextual: boolean,
): boolean {
	return (
		value.version === 1 &&
		value.scope === scope &&
		(value.contextNeedsLink === undefined ||
			(contextual && typeof value.contextNeedsLink === "boolean")) &&
		(value.contextCaption === undefined ||
			(contextual && typeof value.contextCaption === "string")) &&
		(value.contextRefused === undefined ||
			(contextual &&
				value.contextRefused === true &&
				(value.phase === "blocked" || value.phase === "refused"))) &&
		(value.recoverySessionId === undefined ||
			(value.createRequestId !== undefined &&
				typeof value.recoverySessionId === "string" &&
				START_RECEIPT_SID.test(value.recoverySessionId))) &&
		(value.createRequestId === undefined ||
			(typeof value.createRequestId === "string" &&
				CREATE_ID.test(value.createRequestId) &&
				value.sessionId === null &&
				value.selection !== null)) &&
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
			(contextual && Object.keys(value.selection).length === 0) ||
			(typeof value.selection.cwd === "string" &&
				value.selection.cwd.length > 0)) &&
		typeof value.draft?.text === "string" &&
		Array.isArray(value.draft.images) &&
		Array.isArray(value.queue) &&
		value.queue.length <= 64 &&
		value.queue.every(isValidEnvelope)
	);
}
