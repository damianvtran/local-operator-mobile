import type { PromptImage } from "@/contracts";
import {
	OUTBOX_POLICY,
	outboxVerdict,
	retryDelayMs,
} from "@/features/session/outbox";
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
	draft: StartupDraft;
	queue: ContinuationEnvelope[];
};
export type StartupSnapshot = StartupRecord & {
	error: string | null;
	loaded: boolean;
	/** A keyed start has already failed to hear back at least once in this window
	 *  and is trying again on its own. Snapshot only: the honest "still starting"
	 *  line, never an error (the phase stays `starting`). */
	retrying: boolean;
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
	/** `selection` is the WIRE body: it carries `create_request_id` exactly when
	 *  the coordinator holds a key for this intent. */
	start(selection: StartSessionRequest): Promise<{ session_id: string }>;
	/** Whether this relay advertised `capabilities.session_start.durable_idempotency`
	 *  (a live reading — a cached frame is not a licence). Absent or `false`: no
	 *  key is minted or sent and the legacy terminal `unconfirmed` rule applies. */
	keyedStart?(): Promise<boolean>;
	/** Backoff wait, injectable so tests never sleep. */
	sleep?(ms: number): Promise<void>;
	random?(): number;
	now?(): number;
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
/* No creation key (an older relay): the create may exist and nothing can replay
 * it, so the copy sends the reader to the list instead of at a second start. */
const unconfirmedLegacy = () => t("mobile.home.start.unconfirmed_legacy");
/* A keyed start that outlasted the keep-trying window: nothing is lost and a
 * Retry cannot start a second conversation. */
const unconfirmedKeyed = () => t("mobile.home.start.unconfirmed_keyed");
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
	private tail: Promise<void> = Promise.resolve();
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
						error:
							this.record.phase === "unconfirmed"
								? this.record.createRequestId === undefined
									? unconfirmedLegacy()
									: unconfirmedKeyed()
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
	): Promise<boolean> {
		let success = false;
		const operation = this.tail.then(async () => {
			await this.ready;
			if (this.unreadable || this.revoked) return;
			const next = transform(copy({ ...this.record, draft: this.value.draft }));
			try {
				await this.deps.store.save(next);
				if (this.revoked) return;
				this.record = next;
				// `createRequestId` is named so a dropped key CLEARS the published one:
				// spreading a record that lacks the field would leave the old value.
				this.publish({
					...next,
					createRequestId: next.createRequestId,
					draft: this.value.draft,
				});
				success = true;
			} catch {
				this.publish({ error: SAVE_FAILED });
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
		this.publish({ draft: copy({ text, images }) });
		void this.persist((record) => record);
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
			/* A changed body is a NEW intent: the computer froze the first body under
			 *  the old key and answers a different one with `409 create_conflict`. The
			 *  old key is dropped only here, where the reader edits a start that was
			 *  definitively refused or never sent — never from a pending/unknown one
			 *  (this write applies to `draft`/`refused` with no session id). */
			const { createRequestId: _spent, ...rest } = record;
			return { ...rest, phase: "draft", selection: copy(selection) };
		});
		if (saved && applied) this.kick();
	}

	async enqueue(onAccepted?: () => void) {
		if (this.revoked || this.reservedRevision === this.draftRevision) return;
		/* Nothing may be added to a queue that cannot drain. An unconfirmed create
		 * has no session id and no automatic recovery (`retry()` refuses it), so an
		 * append here is the trap UX U1 found: Send looked enabled and silently
		 * stacked text that could never leave. The draft stays the reader's. */
		if (
			this.record.phase === "unconfirmed" &&
			this.record.sessionId === null &&
			this.record.createRequestId === undefined
		) {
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
		const saved = await this.persist((record) => ({
			...record,
			queue: [...record.queue, envelope],
			draft:
				revision === this.draftRevision
					? { text: "", images: [] }
					: this.value.draft,
		}));
		if (!saved) {
			if (this.reservedRevision === revision) this.reservedRevision = -1;
			return;
		}
		if (revision === this.draftRevision) {
			this.draftRevision += 1;
			this.publish({ draft: { text: "", images: [] } });
		}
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
			(this.record.phase === "unconfirmed" &&
				this.record.createRequestId === undefined)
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
			/* THE KEY IS COMMITTED WITH THE ADMISSION, BEFORE THE NETWORK EFFECT. A
			 *  process killed mid-POST must relaunch knowing which key the computer may
			 *  hold a receipt for; minting it after the request would lose exactly the
			 *  case the key exists for. Minted once per intent: a record that has one
			 *  (a retry, a relaunch) reuses it byte for byte. Only a relay that
			 *  advertises durable idempotency is sent one (the contract forbids it
			 *  otherwise), so the capability is read BEFORE the admission is written. */
			let mint: string | undefined;
			if (this.record.createRequestId === undefined) {
				let licensed = false;
				try {
					licensed = (await deps.keyedStart?.()) === true;
				} catch {
					licensed = false;
				}
				if (!this.allowed(epoch)) return;
				if (licensed) mint = deps.uuid();
			}
			if (
				!(await this.persist((record) => ({
					...record,
					phase: "starting",
					...(mint !== undefined && record.createRequestId === undefined
						? { createRequestId: mint }
						: {}),
				})))
			)
				return;
			if (!this.allowed(epoch)) return;
			const key = this.record.createRequestId;
			const sleep =
				deps.sleep ??
				((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
			const now = deps.now ?? Date.now;
			const random = deps.random ?? Math.random;
			/* The keep-trying window opens at every drain — a fresh Send, Retry, the
			 *  next foreground or the next launch — exactly like the send outbox's
			 *  (`OUTBOX_POLICY.keepTryingMs`). */
			const windowStart = now();
			let failures = 0;
			let sessionId: string;
			this.publish({ retrying: false }, false);
			for (;;) {
				try {
					sessionId = (
						await deps.start(
							key === undefined
								? copy(selection)
								: { create_request_id: key, ...copy(selection) },
						)
					).session_id;
					break;
				} catch (failure) {
					if (key !== undefined && isRelayError(failure)) {
						/* `create_indeterminate` is a HOLD on a conversation the computer
						 *  already named: resume exactly that one — never a new key, never
						 *  a "latest session" guess (contract "Client obligations"). */
						if (
							failure.code === "create_indeterminate" &&
							failure.sessionId !== undefined
						) {
							sessionId = failure.sessionId;
							break;
						}
						const refusal = keyedRefusal(failure);
						if (refusal !== null) {
							/* Nothing was created (conflict, capacity and an unusable
							 *  receipt store are all answered before any spawn), so the queue
							 *  stays and the key is KEPT: Retry replays it, and falling back
							 *  to an unkeyed start here would silently drop the guarantee. */
							await this.persist((record) => ({ ...record, phase: "refused" }));
							this.publish({ retrying: false, error: refusal }, false);
							return;
						}
					}
					const outcome = classifyFailure(failure);
					if (outcome === "definitive") {
						// The relay refused the request itself: nothing exists, so the queue
						// stays and the selection becomes correctable again.
						await this.persist((record) => ({ ...record, phase: "refused" }));
						this.publish({
							retrying: false,
							error: failureMessage(failure, REFUSED),
						});
						return;
					}
					if (outcome === "ambiguous" && key !== undefined) {
						/* AMBIGUOUS IS SAFE TO REPEAT WITH A KEY: a replay answers the
						 *  same conversation whether or not the first request landed. A
						 *  pause (background, replaced scope) leaves the record in
						 *  `starting` for `resume()` to pick up — it is not a failure. */
						if (!this.allowed(epoch)) return;
						failures += 1;
						const delay = retryDelayMs(
							failures,
							random,
							OUTBOX_POLICY,
							isRelayError(failure) ? failure.retryAfterMs : undefined,
						);
						const stop = isRelayError(failure)
							? outboxVerdict(failure) === "stop"
							: false;
						if (
							stop ||
							now() - windowStart + delay > OUTBOX_POLICY.keepTryingMs
						) {
							await this.persist((record) => ({
								...record,
								phase: "unconfirmed",
							}));
							this.publish({ retrying: false, error: unconfirmedKeyed() });
							return;
						}
						this.publish({ retrying: true }, false);
						await sleep(delay);
						if (!this.allowed(epoch)) return;
						continue;
					}
					// Unauthorized and ambiguous-without-a-key both stop automatic work;
					// only the ambiguous case is a permanent HOLD, because only it could
					// have created something that nothing can replay.
					await this.persist((record) => ({
						...record,
						phase: outcome === "unauthorized" ? "blocked" : "unconfirmed",
					}));
					this.publish({
						retrying: false,
						error:
							outcome === "unauthorized" ? UNAUTHORIZED : unconfirmedLegacy(),
					});
					return;
				}
			}
			this.publish({ retrying: false }, false);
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
				await deps.send(this.record.sessionId, copy(message));
			} catch (failure) {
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
						await this.persist((record) => ({
							...record,
							queue: record.queue.filter(
								(entry) => entry.command_id !== message.command_id,
							),
							draft: restored ?? record.draft,
						}))
					) {
						this.publish({
							...(restored ? { draft: restored } : {}),
							error: failureMessage(failure, SEND_REFUSED),
						});
					}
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
			const held = record.queue.map((message) => copy(message));
			const text = [record.draft.text, ...held.map((message) => message.text)]
				.filter((part) => part.trim() !== "")
				.join("\n\n");
			const images = [
				...record.draft.images,
				...held.flatMap((message) => message.images ?? []),
			].map((image) => copy(image));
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
		if (!this.allowed()) return;
		/* An unconfirmed start is terminal ONLY without a key. With one, Retry is a
		 *  replay: the same key answers the same conversation, so it cannot make a
		 *  second one. */
		if (this.record.phase === "unconfirmed") {
			if (this.record.createRequestId === undefined) return;
			this.publish({ error: null });
			this.kick();
			return;
		}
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

/** The refusals a keyed start can draw before anything is created
 *  (`docs/design/mobile-start-receipts.md` "Refusals"), as the sentence to show,
 *  or `null` for any other failure. They arrive as 409/503s the transport
 *  taxonomy would otherwise read as "computer offline" (ambiguous) — which would
 *  retry a capacity refusal forever or call a conflict a lost response. */
const keyedRefusal = (failure: {
	code?: string | undefined;
}): string | null => {
	switch (failure.code) {
		case "create_conflict":
			return t("mobile.home.start.conflict");
		case "create_capacity":
		case "create_receipts_unavailable":
			return t("mobile.home.start.receipts_unavailable");
		default:
			return null;
	}
};
