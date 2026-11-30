import type { PromptImage } from "@/contracts";
import {
	type DurableStartProof,
	isUnsavedStartTarget,
} from "@/features/home/start-targets";
import {
	OUTBOX_POLICY,
	outboxVerdict,
	retryDelayMs,
} from "@/features/session/outbox";
import { t } from "@/i18n";
import type { StartSessionRequest } from "@/relay/endpoints";
import { isRelayError, RelayError } from "@/relay/errors";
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
	| "recover"
	| "blocked";

/** Why creation stopped, persisted so a relaunch keeps the same safe remedy. */
type StartHold = "capability" | "receipts" | "conflict";
export type StartupDraft = { text: string; images: PromptImage[] };
export type StartupRecord = {
	version: 1;
	scope: string;
	phase: StartupPhase;
	sessionId: string | null;
	selection: StartSessionRequest | null;
	/** The creation key of this start INTENT (`create_request_id`,
	 *  `docs/design/mobile-start-receipts.md`), minted once and committed in the
	 *  same transaction that admits the start — BEFORE its network effect — so a
	 *  process killed mid-POST relaunches knowing which key the computer may have
	 *  recorded. Present only when the relay advertised durable idempotency at
	 *  admission. OPTIONAL and not a version bump on purpose: a record saved by an
	 *  earlier build has none and keeps its old behaviour (a lost create is
	 *  terminal `unconfirmed`, never re-POSTed), while a record with one is safe
	 *  to replay indefinitely. It is kept beside `selection`, not in it, because
	 *  the home compares selections by value. */
	createRequestId?: string;
	startHold?: StartHold;
	/** The receipt names an identity but does not prove a live owner. Keep it
	 *  separate: `sessionId` is the authority to route and drain commands. */
	recoverySessionId?: string;
	draft: StartupDraft;
	queue: ContinuationEnvelope[];
};
export type StartupSnapshot = StartupRecord & {
	error: string | null;
	loaded: boolean;
	/** An unanswered capability read or keyed start is being retried. */
	retrying: boolean;
	/** Explicit recovery is reopening or waiting for an exact live owner. */
	recovering?: boolean;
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
	/** `selection` is the WIRE body: it carries `create_request_id` exactly when
	 *  the coordinator holds a key for this intent. The transport rechecks the
	 *  foreground fence after credentials; a local handoff cannot extend the window. */
	start(
		selection: StartSessionRequest,
		proof: DurableStartProof | undefined,
		fence: { active(): boolean; withinBudget(): boolean },
	): Promise<{ session_id: string }>;
	/** `null` is no authenticated answer; only a negative proof licenses legacy.
	 * The attempt carries its proof through storage to the final dispatch gate. */
	keyedStart?(): Promise<DurableStartProof | null>;
	resumeSession?(
		sessionId: string,
		active: () => boolean,
	): Promise<{
		session_id: string;
		pid: number;
		starting?: boolean;
	}>;
	waitForLiveSession?(
		sessionId: string,
		pid: number,
		signal: AbortSignal,
	): Promise<boolean>;
	/** Passive backoff, injectable so tests never sleep. Must honor cancellation. */
	sleep?(ms: number, signal: AbortSignal): Promise<void>;
	random?(): number;
	now?(): number;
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

/** Only the durable queue has the authoritative bytes to move into the editor. */
const queuedDraft = ({ draft, queue }: StartupRecord): StartupDraft => ({
	text: [draft.text, ...queue.map((item) => item.text)]
		.filter((text) => text !== "")
		.join("\n\n"),
	images: copy([
		...draft.images,
		...queue.flatMap((item) => item.images ?? []),
	]),
});

/** `starting` on disk seals a potentially admitted request; with no work left
 * to drain it must not also put Home in its active starting presentation. */
export const hasStartingWork = (record: StartupRecord): boolean =>
	record.phase === "starting" && record.queue.length > 0;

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

export class StartupDispatchRetired extends RelayError {
	constructor() {
		// The auxiliary retry envelope was staged, but this request never left.
		// Release that slot; the startup outbox retains the immutable instruction.
		super("rejected", "startup foreground changed before dispatch", {
			envelope: "clear",
			retry: "never",
		});
	}
}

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
export const startRecoveryAction = (record: StartupRecord) => {
	if (record.phase === "recover") return "resume";
	if (record.phase !== "unconfirmed" && record.phase !== "refused") return null;
	if (record.startHold === "conflict") return "conversations";
	if (record.startHold === "capability" || record.startHold === "receipts")
		return "retry";
	if (record.phase === "unconfirmed")
		return record.createRequestId === undefined ? "conversations" : "retry";
	return null;
};

const recoveryMessage = (record: StartupRecord): string | null => {
	if (record.phase === "recover") return t("mobile.home.start.indeterminate");
	switch (record.startHold) {
		case "capability":
			return t("mobile.home.start.capability_unconfirmed");
		case "receipts":
			return t("mobile.home.start.receipts_unavailable");
		case "conflict":
			return t("mobile.home.start.conflict");
		default:
			return record.phase !== "unconfirmed"
				? null
				: record.createRequestId === undefined
					? t("mobile.home.start.unconfirmed_legacy")
					: t("mobile.home.start.unconfirmed_keyed");
	}
};

/** This timer owns no network command or queue item. Cancelling a wait never
 *  cancels or reclassifies a POST that might already have reached the relay. */
const wait = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve) => {
		if (signal.aborted) return resolve();
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});

/** A send while a legacy start is unconfirmed would join a queue nothing can
 *  drain. Say so and keep the text in the editor instead (UX U1). */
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
	private tail: Promise<void> = Promise.resolve();
	private flight: Promise<void> | null = null;
	private pendingKick = false;
	private backoff: AbortController | null = null;
	private reopenWatch: AbortController | null = null;
	private queueSurgery = false;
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
		this.value = {
			...this.record,
			error: null,
			loaded: false,
			delivered: [],
			retrying: false,
		};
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

	private async restore() {
		const { isCurrent } = this.deps;
		try {
			const saved = await this.deps.store.load();
			if (this.revoked || !isCurrent()) return;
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
				/* NOT for a keyed record: its body was frozen by the computer's receipt
				 *  under the key, so a replay must be byte-identical and a stripped model
				 *  would be `409 create_conflict`. A key only exists on a record this
				 *  build (never an invented-model build) admitted, so there is nothing
				 *  invented to remove. */
				if (
					this.record.selection !== null &&
					this.record.createRequestId === undefined
				) {
					const {
						provider: _provider,
						model_id: _model,
						effort: _effort,
						...kept
					} = this.record.selection;
					this.record.selection = kept;
				}
				/* A process may have died after the POST but before saving the SID. With
				 *  a persisted key that is recoverable — the same key replays to the same
				 *  conversation — so the phase stays `starting` and `resume()` re-POSTs
				 *  it. Without one (an earlier build, or an older relay) the create may
				 *  exist and cannot be replayed: it stays terminal. */
				if (
					this.record.phase === "starting" &&
					this.record.sessionId === null &&
					this.record.createRequestId === undefined
				)
					this.record.phase = "unconfirmed";
				this.publish(
					{
						...this.record,
						draft:
							this.draftRevision === 0 ? this.record.draft : this.value.draft,
						error: recoveryMessage(this.record),
					},
					false,
				); // Reading a draft must not renew its retention lifetime.
			}
		} catch {
			if (this.revoked || !isCurrent()) return;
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
		ownsWrite: () => boolean = () => true,
		mergeDraft?: (record: StartupRecord) => StartupDraft,
		beforeSave?: () => Promise<void>,
	): Promise<boolean> {
		const { isCurrent: authorized } = this.deps;
		let success = false;
		const operation = this.tail.then(async () => {
			await this.ready;
			if (this.unreadable || this.revoked || !authorized() || !ownsWrite())
				return;
			let moved: StartupRecord | null = null;
			try {
				if (beforeSave) {
					await beforeSave();
					if (this.revoked || !authorized() || !ownsWrite()) return;
				}
				const before = copy({ ...this.record, draft: this.value.draft });
				let revision = this.draftRevision;
				let next = transform(before);
				if (mergeDraft) next.draft = mergeDraft(before);
				for (;;) {
					await this.deps.store.save(next);
					// An authorized write survives a same-coordinator pause, but
					// cannot publish or dispatch on behalf of the retired flight.
					if (this.revoked || !authorized()) return;
					this.record = next;
					if (mergeDraft) moved = before;
					if (!ownsWrite()) return;
					if (!mergeDraft || revision === this.draftRevision) break;
					// Until the move is published, typing owns only the visible
					// editor. Reconcile it with the ORIGINAL queue in this same
					// serialized write, never with a draft already merged on disk.
					revision = this.draftRevision;
					next = {
						...next,
						draft: mergeDraft({ ...before, draft: this.value.draft }),
					};
				}
				if (mergeDraft) this.draftRevision++;
				// Optional fields must also clear in the observer when they leave disk.
				this.publish({
					...next,
					createRequestId: next.createRequestId,
					startHold: next.startHold,
					recoverySessionId: next.recoverySessionId,
					draft: mergeDraft ? next.draft : this.value.draft,
				});
				success = true;
			} catch {
				if (this.revoked || !authorized() || !ownsWrite()) return;
				if (moved && mergeDraft) {
					// The first save transferred ownership, so subsequent editor
					// writes must keep those bytes even if this reconciliation failed.
					this.draftRevision++;
					this.publish({
						queue: this.record.queue,
						draft: mergeDraft({ ...moved, draft: this.value.draft }),
						error: SAVE_FAILED,
					});
				} else this.publish({ error: SAVE_FAILED });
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
	edit(text: string, images: PromptImage[]): Promise<boolean> {
		if (this.revoked) return Promise.resolve(false);
		this.draftRevision += 1;
		this.publish({ draft: copy({ text, images }) });
		return this.persist((record) => record);
	}

	async configure(selection: StartSessionRequest, replace = false) {
		const epoch = this.epoch;
		await this.ready;
		// The receipt identity comes from admission, never the picker/wire input.
		if ("create_request_id" in selection) return;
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
			/* A changed body is a NEW intent: the computer froze the first body under
			 *  the old key and answers a different one with `409 create_conflict`. The
			 *  old key is dropped only here, where the reader edits a start that was
			 *  definitively refused or never sent — never from a pending/unknown one
			 *  (this write applies to `draft`/`refused` with no session id). */
			const { createRequestId: _spent, startHold: _hold, ...rest } = record;
			return { ...rest, phase: "draft", selection: copy(selection) };
		});
		if (saved && applied) this.kick(false, epoch);
	}

	async enqueue(onAccepted?: () => void) {
		const epoch = this.epoch;
		if (
			this.revoked ||
			this.queueSurgery ||
			this.reservedRevision === this.draftRevision
		)
			return;
		/* Do not stack new work behind a terminal legacy/conflict hold. Keep
		 * the current draft editable and point at the actual recovery action. */
		if (startRecoveryAction(this.record) === "conversations") {
			if (this.record.startHold !== "conflict")
				this.publish({ error: UNCONFIRMED_SEND });
			return;
		}
		const reopening =
			this.record.queue.length === 0 ? startRecoveryAction(this.record) : null;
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
		const saved = await this.persist((record) => ({
			...record,
			queue: [...record.queue, envelope],
			draft:
				revision === this.draftRevision
					? { text: "", images: [] }
					: this.value.draft,
		}));
		if (!saved || this.revoked || !this.deps.isCurrent()) {
			if (this.reservedRevision === revision) this.reservedRevision = -1;
			return;
		}
		if (revision === this.draftRevision) {
			this.draftRevision += 1;
			this.publish({ draft: { text: "", images: [] } });
		}
		// Admission can survive New on disk, but its old UI/dispatch intent cannot.
		if (!this.allowed(epoch)) return;
		// Send from an empty, held editor is the explicit request to try its
		// original binding again. Behind a populated hold it only appends; the
		// visible Retry/Resume still owns that already queued work.
		if (reopening === "resume") {
			void this.resumeHeld();
		} else if (reopening === "retry") {
			void this.retry();
		} else {
			this.kick(
				this.record.phase === "refused" && this.record.startHold === undefined,
			);
		}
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
		this.pendingKick = false;
		this.interruptWaits();
		this.deps = deps;
		this.active = true;
	}
	private kick(explicit = false, epoch = this.epoch) {
		if (!this.allowed(epoch) || this.record.queue.length === 0) return;
		if (
			!explicit &&
			this.record.phase !== "draft" &&
			this.record.phase !== "starting" &&
			this.record.phase !== "ready"
		)
			return;
		if (explicit && (this.flight || this.queueSurgery)) return;
		if (this.flight || this.queueSurgery) {
			this.pendingKick = true;
			return;
		}
		this.runFlight(() => this.drain(epoch));
		if (explicit && startRecoveryAction(this.record) === "retry")
			this.publish({ retrying: true, error: null }, false);
	}

	private runFlight(work: () => Promise<void>) {
		this.flight = Promise.resolve()
			.then(work)
			.finally(() => {
				this.flight = null;
				// A cancelled Retry may not have reached `starting`: restore the
				// held notice instead of leaving an inert busy button on foreground.
				if (
					!this.revoked &&
					this.deps.isCurrent() &&
					this.value.retrying &&
					startRecoveryAction(this.record) === "retry"
				)
					this.publish(
						{
							retrying: false,
							error: this.value.error ?? recoveryMessage(this.record),
						},
						false,
					);
				if (this.pendingKick && !this.queueSurgery) {
					this.pendingKick = false;
					this.kick();
				}
			});
		return this.flight;
	}

	private interruptWaits() {
		this.backoff?.abort();
		this.reopenWatch?.abort();
	}

	private async backOff(ms: number) {
		const timer = new AbortController();
		this.backoff = timer;
		try {
			await (this.deps.sleep ?? wait)(ms, timer.signal);
			return !timer.signal.aborted;
		} finally {
			this.backoff = null;
		}
	}

	private async startConversation(epoch: number, deps: StartupDeps) {
		if (this.record.selection === null) return false;
		const active = () => this.allowed(epoch);
		// On disk, `starting` means a POST might have left, even if the process
		// died before it could record a timeout. A later refusal cannot erase that
		// history. Only a refusal with no earlier possible admission is editable.
		let mayHaveStarted =
			this.record.phase === "starting" ||
			(this.record.phase === "unconfirmed" &&
				this.record.createRequestId !== undefined);
		const hold = async (
			phase: StartupPhase,
			reason?: StartHold,
			error?: string,
			ownsWrite = active,
			retireReceipt = false,
		) => {
			if (
				!(await this.persist(
					(record) => ({
						...record,
						phase,
						startHold: reason,
						// The proved first binding failure leaves a reserved key
						// that cannot spawn on replay, even with unchanged settings.
						...(phase === "refused" && retireReceipt
							? { createRequestId: undefined }
							: {}),
					}),
					ownsWrite,
				))
			)
				return;
			if (ownsWrite())
				this.publish(
					{ retrying: false, error: error ?? recoveryMessage(this.record) },
					false,
				);
		};
		// Without a key there is no second POST, including a foreground after
		// the original attempt was suspended before we could record its answer.
		if (
			this.record.phase === "starting" &&
			this.record.createRequestId === undefined
		) {
			await hold("unconfirmed");
			return false;
		}
		const now = deps.now ?? Date.now;
		const windowStart = now();
		let failures = 0;
		const nextDelay = (failure?: unknown) => {
			const error = isRelayError(failure) ? failure : null;
			const delay = retryDelayMs(
				++failures,
				deps.random ?? Math.random,
				OUTBOX_POLICY,
				error?.retryAfterMs,
			);
			return (error && outboxVerdict(error) === "stop") ||
				now() - windowStart + delay > OUTBOX_POLICY.keepTryingMs
				? null
				: delay;
		};

		while (active()) {
			let proof: DurableStartProof | null | undefined;
			try {
				proof = await deps.keyedStart?.();
			} catch (error) {
				if (classifyFailure(error) === "unauthorized") {
					await hold("blocked", undefined, UNAUTHORIZED);
					return false;
				}
				proof = null;
			}
			if (!active()) return false;
			const licensed = proof === null ? null : (proof?.keyed ?? false);
			// A missing answer is NOT a legacy advertisement. Nor can a replay be
			// downgraded to unkeyed, even if the same address now serves an older relay.
			if (
				licensed === null ||
				(this.record.createRequestId !== undefined && !licensed)
			) {
				const delay = licensed === null ? nextDelay() : null;
				if (delay === null) {
					await hold("unconfirmed", "capability");
					return false;
				}
				this.publish({ retrying: true, error: null }, false);
				if (!(await this.backOff(delay))) return false;
				continue;
			}
			if (this.record.phase !== "starting") {
				// Freeze the body that actually wins the storage transaction. A picker
				// may have persisted a newer selection while the list read was pending.
				if (
					!(await this.persist(
						(record) => ({
							...record,
							phase: "starting",
							startHold: undefined,
							createRequestId:
								record.createRequestId ?? (licensed ? deps.uuid() : undefined),
						}),
						active,
					))
				)
					return false;
			}
			if (!active() || this.record.selection === null) return false;
			const body = copy(this.record.selection);
			const admittedKey = this.record.createRequestId;
			if (admittedKey !== undefined) body.create_request_id = admittedKey;
			this.publish({ error: null }, false);
			if (!active()) return false;
			const ownsWrite = () => deps.isCurrent() && !this.revoked;
			let sessionId: string;
			try {
				sessionId = (
					await deps.start(body, proof ?? undefined, {
						active,
						withinBudget: () =>
							now() - windowStart < OUTBOX_POLICY.keepTryingMs,
					})
				).session_id;
			} catch (failure) {
				if (!ownsWrite()) return false;
				const error = isRelayError(failure) ? failure : null;
				const outcome = classifyFailure(failure);
				if (outcome === "unauthorized") {
					await hold("blocked", undefined, UNAUTHORIZED, ownsWrite);
					return false;
				}
				if (error?.code === "create_capability_unconfirmed") {
					await hold("unconfirmed", "capability", undefined, ownsWrite);
					return false;
				}
				if (admittedKey !== undefined) {
					if (
						error?.code === "create_indeterminate" &&
						error.sessionId !== undefined
					) {
						const recoverySessionId = error.sessionId;
						if (
							(await this.persist(
								(record) => ({
									...record,
									phase: "recover",
									recoverySessionId,
								}),
								ownsWrite,
							)) &&
							ownsWrite()
						)
							this.publish(
								{ retrying: false, error: recoveryMessage(this.record) },
								false,
							);
						return false;
					}
					if (error?.code === "create_conflict") {
						await hold("unconfirmed", "conflict", undefined, ownsWrite);
						return false;
					}
					if (
						error?.code === "create_capacity" ||
						error?.code === "create_receipts_unavailable"
					) {
						// `_finish` can fail with receipts-unavailable AFTER spawning,
						// even on the first attempt. Only capacity proves pre-create.
						await hold(
							mayHaveStarted || error.code === "create_receipts_unavailable"
								? "unconfirmed"
								: "refused",
							"receipts",
							undefined,
							ownsWrite,
						);
						return false;
					}
				}
				if (
					outcome === "definitive" &&
					(error?.sessionId === undefined || isUnsavedStartTarget(error))
				) {
					if (mayHaveStarted)
						await hold("unconfirmed", undefined, undefined, ownsWrite);
					else
						await hold(
							"refused",
							undefined,
							failureMessage(failure, REFUSED),
							ownsWrite,
							error !== null && isUnsavedStartTarget(error),
						);
					return false;
				}
				if (admittedKey === undefined) {
					await hold("unconfirmed", undefined, undefined, ownsWrite);
					return false;
				}
				if (!active()) return false;
				mayHaveStarted = true;
				const delay = nextDelay(failure);
				if (delay === null) {
					await hold("unconfirmed");
					return false;
				}
				this.publish({ retrying: true }, false);
				if (!(await this.backOff(delay))) return false;
				continue;
			}
			// Navigation away in the SAME scope may retain the receipt for Home's
			// old local record. Auth withdrawal may not publish it or drain anything.
			return this.acceptSession(sessionId, ownsWrite);
		}
		return false;
	}

	private async acceptSession(sessionId: string, ownsWrite: () => boolean) {
		const locate = this.deps.store.locateAdoption;
		// Only an exact Start/Resume witness reaches this transaction. Publish
		// discovery before the record can carry the SID; a crash between the two
		// leaves a hint, never an adopted record that cannot be found after New.
		const saved = await this.persist(
			(record) => ({
				...record,
				phase: "ready",
				sessionId,
				recoverySessionId: undefined,
			}),
			ownsWrite,
			undefined,
			locate && (() => locate(sessionId)),
		);
		if (saved && ownsWrite())
			this.publish({ retrying: false, error: null }, false);
		return saved;
	}

	private async drain(epoch: number) {
		const deps = this.deps;
		const ownsWrite = () => deps.isCurrent() && !this.revoked;
		if (!this.allowed(epoch)) return;
		if (
			this.record.sessionId === null &&
			!(await this.startConversation(epoch, deps))
		)
			return;
		while (
			this.allowed(epoch) &&
			this.record.sessionId !== null &&
			this.record.queue.length > 0
		) {
			const message = this.record.queue[0];
			if (!message) return;
			try {
				await deps.send(this.record.sessionId, copy(message), () =>
					this.allowed(epoch),
				);
			} catch (failure) {
				// A local foreground veto is not a relay refusal or uncertainty.
				// Keep the exact outbox head available to a future current owner.
				if (failure instanceof StartupDispatchRetired || !ownsWrite()) return;
				const outcome = classifyFailure(failure);
				if (outcome === "definitive") {
					/* The relay answered "no" about THIS command. Replaying it would be a
					 * lie about delivery and would stall everything behind it, so the item
					 * leaves the queue and its bytes go back to the editor the reader owns. */
					const restored =
						this.record.draft.text.trim() === "" &&
						this.record.draft.images.length === 0
							? {
									text: message.text,
									images: message.images ? copy(message.images) : [],
								}
							: null;
					if (
						(await this.persist(
							(record) => ({
								...record,
								queue: record.queue.filter(
									(entry) => entry.command_id !== message.command_id,
								),
								draft: restored ?? record.draft,
							}),
							ownsWrite,
						)) &&
						ownsWrite()
					) {
						this.publish({
							...(restored ? { draft: restored } : {}),
							error: failureMessage(failure, SEND_REFUSED),
						});
					}
					continue;
				}
				await this.persist(
					(record) => ({ ...record, phase: "blocked" }),
					ownsWrite,
				);
				if (!ownsWrite()) return;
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
				!(await this.persist(
					(record) => ({
						...record,
						queue: record.queue.filter(
							(entry) => entry.command_id !== message.command_id,
						),
					}),
					ownsWrite,
				))
			) {
				if (!ownsWrite()) return;
				this.record.phase = "blocked";
				this.publish({ phase: "blocked" });
				return;
			}
			if (ownsWrite()) this.publish({ error: null });
		}
	}

	private async changeQueue(change: () => Promise<boolean>) {
		const epoch = this.epoch;
		await this.ready;
		const isCurrent = this.deps.isCurrent;
		if (!this.allowed(epoch) || this.record.queue.length === 0) return false;
		// Neither a retry timer nor an exact-SID observation owns a POST. Stop
		// it before moving anything; the create, resume POST and command paths
		// still guard their immutable queue head through admission.
		const passive = this.backoff ?? this.reopenWatch;
		if (
			this.queueSurgery ||
			this.reservedRevision === this.draftRevision ||
			(this.flight !== null && passive === null)
		) {
			this.publish({ error: QUEUE_BUSY });
			return false;
		}
		this.queueSurgery = true;
		const sleeping = this.backoff !== null;
		let changed = false;
		try {
			if (passive !== null) {
				passive.abort();
				await this.flight;
				// Like an already-started storage write, the user's explicit move
				// survives a foreground change, but not withdrawal of its owner.
				if (this.revoked || !isCurrent() || !this.deps.isCurrent())
					return false;
			}
			changed = await change();
			if (sleeping && this.record.queue.length === 0)
				this.publish({ retrying: false }, false);
			return changed;
		} finally {
			this.queueSurgery = false;
			if (this.pendingKick) {
				this.pendingKick = false;
				this.kick();
			} else if (sleeping && !changed) {
				this.kick(false, epoch);
			}
		}
	}

	/** The reader's way out of a queue nothing can drain. Every queued message
	 *  returns to the editor it came from — text joined in arrival order, images in
	 *  the same order — and the queue is cleared in the same committed transaction,
	 *  so one message can never be both "queued" and "in the editor". */
	restoreQueueToDraft(): Promise<boolean> {
		return this.changeQueue(() =>
			this.persist(
				(record) => ({ ...record, queue: [] }),
				undefined,
				queuedDraft,
			),
		);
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
	discardQueue(): Promise<boolean> {
		return this.changeQueue(() =>
			this.persist((record) => ({ ...record, queue: [] })),
		);
	}

	async retry() {
		const epoch = this.epoch;
		await this.ready;
		if (!this.allowed(epoch)) return;
		const phase = this.record.phase;
		const action = startRecoveryAction(this.record);
		if (
			action === "retry" ||
			(action === null && (phase === "refused" || phase === "draft"))
		) {
			// A refused flight might just be unwinding. Never change its state to
			// draft and reopen its body to editing solely to replay the same key.
			await this.flight;
			if (this.record.phase === phase && !this.flight) this.kick(true, epoch);
		} else if (
			phase === "blocked" &&
			this.record.sessionId !== null &&
			(await this.persist((record) => ({ ...record, phase: "ready" })))
		) {
			this.publish({ error: null });
			this.kick(false, epoch);
		}
	}

	async resumeHeld() {
		const epoch = this.epoch;
		await this.ready;
		if (
			this.record.phase !== "recover" ||
			this.value.recovering ||
			this.record.queue.length === 0
		)
			return;
		await this.flight; // The refusing flight may just have published its hold.
		const deps = this.deps;
		const sid = this.record.recoverySessionId;
		const active = () => this.allowed(epoch);
		if (
			!active() ||
			this.flight ||
			this.queueSurgery ||
			this.record.phase !== "recover" ||
			this.record.queue.length === 0 ||
			sid === undefined ||
			!deps.resumeSession
		)
			return;
		const resume = deps.resumeSession;
		const observer = new AbortController();
		const ownsWitness = () => active() && !observer.signal.aborted;
		return this.runFlight(async () => {
			try {
				if (!active()) return;
				this.publish({ recovering: true, error: null }, false);
				if (!active()) return;
				const answer = await resume(sid, ownsWitness);
				if (!active()) return;
				// An early ACK proves birth of a process, not readiness. Follow that
				// SID's existing projection route, not a listing or another create.
				let live = answer.session_id === sid && answer.pid > 0;
				if (live && answer.starting) {
					this.reopenWatch = observer;
					try {
						live =
							(await deps.waitForLiveSession?.(
								sid,
								answer.pid,
								observer.signal,
							)) === true;
					} finally {
						this.reopenWatch = null;
					}
				}
				// Cancellation wins even if a frame raced abort. Once observation is
				// over, queue surgery stays guarded through SID commit and drain.
				if (!ownsWitness()) return;
				if (!live) {
					this.publish({ error: t("mobile.home.start.resume_failed") }, false);
					return;
				}
				// The exact noncancelled witness can finish same-auth persistence
				// after New, but the retired epoch cannot use it to drain.
				const ownsAdoption = () => !this.revoked && deps.isCurrent();
				if ((await this.acceptSession(sid, ownsAdoption)) && active())
					await this.drain(epoch);
			} catch (failure) {
				if (ownsWitness())
					this.publish(
						{
							error:
								classifyFailure(failure) === "unauthorized"
									? UNAUTHORIZED
									: t("mobile.home.start.resume_failed"),
						},
						false,
					);
			} finally {
				if (!this.revoked && deps.isCurrent())
					this.publish(
						{
							recovering: false,
							// Clean up the busy flag and explain the CURRENT hold, not
							// the expired observation's outcome.
							error: this.value.error ?? recoveryMessage(this.record),
						},
						false,
					);
			}
		});
	}

	pause() {
		this.active = false;
		const epoch = ++this.epoch;
		this.pendingKick = false;
		this.interruptWaits();
		return epoch;
	}
	/** A refused New leaves this owner selected, not its retired flight. Only
	 * the exact pause can yield to a new explicit gesture; never kick here. */
	restoreExplicitAfterPause(epoch: number) {
		if (epoch === this.epoch && !this.revoked && this.deps.isCurrent())
			this.active = true;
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
		this.interruptWaits();
		this.publish(
			{
				phase: "draft",
				sessionId: null,
				selection: null,
				createRequestId: undefined,
				startHold: undefined,
				recoverySessionId: undefined,
				draft: { text: "", images: [] },
				queue: [],
				delivered: [],
				retrying: false,
				recovering: false,
				error: null,
			},
			false,
		);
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
		while (this.flight) await this.flight;
		await this.tail;
	}
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validRecord(value: StartupRecord, scope: string): boolean {
	return (
		value.version === 1 &&
		value.scope === scope &&
		[
			"draft",
			"starting",
			"ready",
			"refused",
			"unconfirmed",
			"recover",
			"blocked",
		].includes(value.phase) &&
		(value.sessionId === null ||
			(typeof value.sessionId === "string" && value.sessionId.length > 0)) &&
		(value.selection === null ||
			(typeof value.selection.cwd === "string" &&
				value.selection.cwd.length > 0 &&
				!("create_request_id" in value.selection))) &&
		// A corrupt key is not a legacy record. Treat its bytes as unreadable,
		// rather than stripping it and issuing a different, unkeyed create.
		(value.createRequestId === undefined ||
			(typeof value.createRequestId === "string" &&
				UUID.test(value.createRequestId))) &&
		(value.startHold === undefined ||
			(value.startHold === "capability" && value.phase === "unconfirmed") ||
			(value.createRequestId !== undefined &&
				((value.startHold === "receipts" &&
					(value.phase === "refused" || value.phase === "unconfirmed")) ||
					(value.startHold === "conflict" &&
						value.phase === "unconfirmed")))) &&
		(value.phase === "recover"
			? value.sessionId === null &&
				value.createRequestId !== undefined &&
				typeof value.recoverySessionId === "string" &&
				value.recoverySessionId.length > 0
			: value.recoverySessionId === undefined) &&
		typeof value.draft?.text === "string" &&
		Array.isArray(value.draft.images) &&
		Array.isArray(value.queue) &&
		value.queue.length <= 64 &&
		value.queue.every(isValidEnvelope)
	);
}
