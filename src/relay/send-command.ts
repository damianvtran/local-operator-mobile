/**
 * Sending a `prompt`/`steer` through the persisted retry envelope.
 *
 * This is the one place the two halves meet — the endpoint that performs the
 * request and the store that remembers the instruction — so "hold, send, settle"
 * is written once instead of being re-derived by every composer. The rules it
 * applies are the store's and the error taxonomy's, not its own: it decides
 * nothing about which failures keep an envelope (`RelayError.envelope` does).
 *
 * The property that matters: a retry after an unknown outcome replays the SAME
 * `command_id`. The relay answers `already admitted` for an id it has seen, so a
 * lost acknowledgement costs one extra round trip and never a duplicate turn.
 *
 * **This path is single-flight per session.** Two calls in the same tick — a
 * double-tap that lands before the composer disables its button, two composers on
 * one session, a timer-driven retry — would otherwise both read an empty envelope
 * slot (`holdNew` reads before it writes) and mint two `command_id`s, and the real
 * daemon then runs the instruction TWICE. That is precisely the duplicated
 * instruction this module exists to prevent, so it is fixed here rather than left
 * to each caller:
 *
 * - a second call carrying the SAME bytes joins the unresolved send and shares
 *   its outcome — one request, one id, one admitted instruction;
 * - a second call carrying DIFFERENT bytes waits for the unresolved send and then
 *   runs normally. "Wait" must not become "silently drop what the user typed".
 * - unless the send it waited on OVERLAPPED it and failed AMBIGUOUSLY: its delivery
 *   is unknown and its envelope is still held, so a different instruction must not
 *   take that slot. `holdNew` would hand it the held envelope and the wire would
 *   carry the earlier instruction's bytes again — de-duplicated, so nothing runs
 *   twice, but the caller's own draft would be replaced by one it never issued.
 *   The waiter is refused with `ambiguous-delivery` instead, naming the unresolved
 *   instruction, and the composer re-offers the draft. A DEFINITIVE failure clears
 *   the envelope and the waiter proceeds with a fresh id, which is why the two kinds
 *   are distinguished rather than lumped together.
 *
 * **That refusal needs the two calls to overlap, and saying so is part of the
 * contract.** A LATE re-send — the ordinary composer flow, where the user edits and
 * taps again after the first failure has already surfaced — does not take that path
 * at all: the ambiguous send has left the registry by then, `holdNew` hands back the
 * held envelope, and the result is `reusedPreviousDraft: true` with the EARLIER
 * instruction on the wire. The safety property holds there too, by a different
 * mechanism: `hold` writes an envelope's id and its bytes together and only `runSend`
 * sends them, so no path puts different bytes under the earlier id. What the composer
 * owes the user in both cases is a visible affordance for `reusedPreviousDraft`.
 *
 * The join window is the request's own lifetime (the HTTP layer's 20 s deadline),
 * which keeps it narrow on purpose: two identical sends further apart than that
 * are two instructions, not one double-tap.
 */

import type {
	InputMode,
	PromptImage,
	SkillExpansionReceipt,
} from "../contracts";
import {
	type CommandAdmission,
	DispatchClosedError,
	isDispatchWithdrawn,
	runCommandOperation,
} from "./command-lifecycle";
import type { RelayEndpoints } from "./endpoints";
import { isRelayError, RelayError, transportError } from "./errors";
import {
	type ChildTarget,
	type ContinuationEnvelope,
	type ContinuationOp,
	canonicalChildTarget,
	EnvelopeStorageError,
	type RetryEnvelopeStore,
	sameImages,
	wireSessionOf,
} from "./retry-envelope";
import { enqueueSessionCommand } from "./session-command-chain";

/** Only constructed before dispatch: keeping an older envelope is a safety
 * directive, not evidence that this new draft reached the relay. Never attach
 * adapter exception text to diagnostics: it can contain private file paths. */
export class SendPreparationError extends RelayError {
	readonly stage = "pre-dispatch";
	readonly category = "local-storage";
	constructor(cause: unknown) {
		super("rejected", "instruction not sent: retry preparation failed", {
			envelope: "keep",
			retry: "never",
			diagnostic: "category=local-storage stage=pre-dispatch status=not-sent",
			cause,
		});
	}
}

export interface SendResult {
	/** The relay's own sentence: `prompt admitted`, or `already admitted` on a
	 *  replay of an id it had seen. */
	detail: string;
	/** True when an earlier unresolved envelope was replayed INSTEAD of `text`. The
	 *  composer must tell the user, or the new draft vanishes without a word. */
	reusedPreviousDraft: boolean;
	commandId: string;
	/** The op the relay ACKNOWLEDGED, which can differ from the op requested when
	 *  a refusal was reconciled (`reconciledOp`). The composer reads it to say
	 *  "queued for the running turn" only for an instruction that really was
	 *  admitted as a steer. */
	op: ContinuationOp;
	/** The receipt's `skills` block, present whenever the relay honoured
	 *  `expand_skills` (even with both lists empty). `skipped` names (without `$`)
	 *  are skills that had no content to attach: the message still went. */
	skills?: SkillExpansionReceipt;
	/** A `child_input` ack's own fields (`docs/SUBAGENT_COMPOSER.md` §3.3):
	 *  `jobId` is the CANONICAL child id after the call — a `resumed` outcome
	 *  relaunched a settled child under a new one, and the composer re-keys its
	 *  page, draft and watch to it (§3.5). Absent on a parent send. */
	child?: {
		jobId: string;
		/** The runtime's `DeliveryOutcome` word, verbatim (`injected`, `queued`,
		 *  `resumed`, `paused`, `cancelled`, `switched`, `failed`) — an open
		 *  string, because the first closed list rejected a real receipt (agent
		 *  review round 1, B1). `null` when the ack named none. */
		outcome: string | null;
		resumedFrom: string | null;
	};
}

/**
 * The other op, when a DEFINITIVE refusal says the session's turn state moved
 * under the send; otherwise `null`.
 *
 * WHY THIS EXISTS: the composer picks `prompt` vs `steer` from the projection it
 * last painted, and the runtime's turn state can flip between that repaint and
 * the request landing (a turn starting from a wake, a subagent result or a goal
 * continuation; a turn ending as the reader taps). Both refusals below are
 * pre-admission (the producer released the identity), so ONE replay under the
 * SAME `command_id` is safe: it can never run the instruction twice.
 *
 *  - `prompt` refused with the runtime's busy sentence (`TurnInFlight`,
 *    "session is already streaming; use steer() …", a 422 from a TUI-hosted
 *    owner) → `steer`. This is the daemon's OWN reconciliation rule
 *    (`attach_client.send_command`: "TurnInFlight or 'already streaming'"), and
 *    `CommandReservations.reject` documents that a released id "still serves the
 *    steer retry".
 *  - `steer` refused with `409 session not connected` → `prompt`. A steer has
 *    nowhere to go without a live runtime, but a prompt to a durable conversation
 *    WAKES it (the daemon's cold-prompt path), which is what the reader meant.
 *
 * Ambiguous failures (408/502/504, transport) are deliberately NOT reconciled:
 * the first op may already be admitted, and replaying it as a different op under
 * the same id is a question only the retry envelope's own replay may ask.
 */
export function reconciledOp(
	op: ContinuationOp,
	error: RelayError,
): ContinuationOp | null {
	const sentence = `${error.serverError ?? ""} ${error.code ?? ""}`;
	if (
		op === "prompt" &&
		error.status === 422 &&
		/already streaming|turn_in_flight/i.test(sentence)
	)
		return "steer";
	if (
		op === "steer" &&
		error.status === 409 &&
		/session not connected/i.test(sentence)
	)
		return "prompt";
	return null;
}

export interface SendCommandInput {
	admission?: CommandAdmission;
	client: Pick<RelayEndpoints, "command"> &
		Partial<Pick<RelayEndpoints, "photoUploadAvailable">>;
	envelopes: RetryEnvelopeStore;
	/** The composer's SLOT (`composerSlot`): the session id for the parent's
	 *  composer, `${sessionId}#${jobId}` for a child's. It keys the envelope
	 *  store and the in-flight registry; the wire session is `wireSessionOf` it,
	 *  because a child's instruction rides its parent's command route. */
	sessionId: string;
	op: ContinuationOp;
	/** Set when the instruction addresses a CHILD: the envelope then travels as
	 *  `child_input {job_id, delivery, resume, model}` instead of `op`. Part of
	 *  the payload identity, so a send to the parent and a send to a child with
	 *  the same text are two instructions. */
	child?: ChildTarget;
	text: string;
	images?: PromptImage[];
	/** A durable outbox owns this identity across helper cleanup/expiry. Never
	 * replace it with holdNew's UUID or displace a different unresolved item. */
	envelope?: ContinuationEnvelope;
	/** The silent annotation (design §2.1): `input_mode` and, when a dictation ran,
	 *  the `input_path` the transcribe response returned. Part of the instruction's
	 *  identity, so it is stored WITH the envelope and replayed on a retry. */
	input_mode?: InputMode;
	input_path?: string;
	/** `true` asks the relay to expand `$name` mentions before delivery. Set only
	 *  when the relay licenses it (`capabilities.skill_invocation`), the text
	 *  carries `$` and the conversation is local. Part of the instruction's
	 *  identity and stored WITH the envelope, so a retry asks for the same
	 *  expansion. */
	expand_skills?: boolean;
	/** Called after durable hold and before the request. A fresh composer
	 * can now retire its masked draft; a retry can repaint its existing row.
	 * A joiner is not called: the original caller already owns the echo. */
	onHeld?: (envelope: ContinuationEnvelope) => void;
	/** Synchronous veto after preparation and before every POST, including a
	 * reconciled op. Local to the attempt; never persisted or sent. */
	beforeDispatch?: () => void;
	/** Only a new submission has a revocable editor. Once dispatched, even
	 * a reconciled op must keep the original durable delivery identity. */
	beforeFirstDispatch?: () => void;
	/** Per-attempt deadline for the command POST; omitted, the transport default
	 *  applies. Deliberately NOT part of the payload identity: two attempts of one
	 *  instruction with different budgets are still one instruction. */
	timeoutMs?: number;
}

/** One send's outcome as a VALUE rather than a rejection. The promise carrying it
 *  is shared by every caller of the same instruction, and a promise that rejected
 *  cannot be awaited twice without an unhandled-rejection warning. */
type Settled =
	| { ok: true; result: SendResult }
	| { ok: false; error: RelayError };

/** The unresolved send for one session. */
interface InFlightSend {
	/** The exact bytes, so a concurrent duplicate is recognised as one. */
	payload: SendIdentity;
	/** Resolves to the settled outcome once this send's envelope work is done.
	 *  Never rejects, so any number of callers may await it. */
	finished: Promise<Settled>;
}

/**
 * Keyed by the envelope store, not by session id alone: the single slot a send
 * protects belongs to one store, and two stores (two routes, two tests) must not
 * queue behind each other. A `WeakMap` scopes it that way with nothing to
 * unsubscribe and nothing to leak.
 */
const inFlightByStore = new WeakMap<
	RetryEnvelopeStore,
	Map<string, InFlightSend>
>();

function registryFor(envelopes: RetryEnvelopeStore): Map<string, InFlightSend> {
	const existing = inFlightByStore.get(envelopes);
	if (existing) return existing;
	const created = new Map<string, InFlightSend>();
	inFlightByStore.set(envelopes, created);
	return created;
}

/** The instruction's identity as the wire sees it. The image fields are ordered
 *  here rather than read from the caller's object, so two callers that built the
 *  same image with its fields in a different order are still one instruction. */
export type SendIdentity = { metadata: string; images?: PromptImage[] };
export function sameSend(a: SendIdentity | null, b: SendIdentity): boolean {
	return a?.metadata === b.metadata && sameImages(a.images, b.images);
}
export function payloadKeyOf(input: SendCommandInput): SendIdentity {
	return {
		images: input.images?.map((image) => ({ ...image })),
		metadata: JSON.stringify([
			input.envelope?.command_id ?? null,
			input.op,
			input.text,
			/* The annotation is part of the body's identity: two sends that differ only
			 * in how they were produced must not be joined as one instruction. */
			input.input_mode ?? null,
			input.input_path ?? null,
			input.expand_skills === true,
			/* Canonicalised so an `undefined` field and an absent one are one target. */
			input.child !== undefined ? canonicalChildTarget(input.child) : null,
		]),
	};
}

function begin(
	input: SendCommandInput,
	registry: Map<string, InFlightSend>,
	predecessor: InFlightSend | undefined,
	payload: SendIdentity,
): InFlightSend {
	/* The whole hold -> HTTP -> settle lifecycle is the registered operation. Doing
	 * it here rather than in `runSend` is what makes "through final settle" exact: a
	 * purge that starts mid-flight waits for the envelope's disposition to be
	 * written (or deliberately kept as ambiguity), never for a half of it. */
	/* A closed barrier is a REFUSAL TO START, not a failed send: nothing was put on
	 * the wire and nothing must be recorded as ambiguity. It therefore joins the
	 * existing non-rejecting `Settled` channel rather than arriving as a rejected
	 * operation — a rejected `finished` also made the registry's cleanup chain an
	 * unhandled rejection (review round 3, R3-1), because `void finished.then(...)`
	 * has no rejection arm and the failure is already reported through `outcomeOf`. */
	const lifecycle = async (): Promise<Settled> => {
		if (predecessor) {
			const settled = await predecessor.finished;
			/* A DIFFERENT instruction must not take the single envelope slot while the
			 * send it waited on has an UNKNOWN delivery: `holdNew` would return that
			 * held envelope and put the earlier instruction's bytes on the wire again
			 * under its id. Nothing runs twice — the relay de-duplicates the replay —
			 * but the caller that lost the race would have its own draft silently
			 * replaced by an instruction it never issued, which is the outcome this
			 * guard makes explicit. A DEFINITIVE failure has already cleared the
			 * envelope, so that waiter proceeds with a fresh id. */
			if (
				!sameSend(predecessor.payload, payload) &&
				!settled.ok &&
				settled.error.envelope === "keep"
			) {
				return {
					ok: false,
					// Preparation can fail while an OLDER unresolved envelope still
					// owns the slot. Do not dispatch a waiting new draft automatically.
					error:
						settled.error instanceof SendPreparationError
							? settled.error
							: unresolvedPredecessor(settled.error, input.sessionId),
				};
			}
		}
		try {
			return { ok: true, result: await runSend(input) };
		} catch (cause) {
			return {
				ok: false,
				error: isRelayError(cause)
					? cause
					: transportError(cause, "send command"),
			};
		}
	};
	const finished: Promise<Settled> = (
		input.admission
			? !input.admission.current()
			: isDispatchWithdrawn()
	)
		? Promise.resolve<Settled>({
				ok: false,
				error: new DispatchClosedError(),
			})
		: input.admission
			? input.admission.run(lifecycle)
			: runCommandOperation(lifecycle);
	const entry: InFlightSend = { payload, finished };
	registry.set(input.sessionId, entry);
	void finished.then(() => {
		/* Cleared by IDENTITY: an earlier send finishing late must not remove the
		 * entry a later one has since registered for the same session. */
		if (registry.get(input.sessionId) === entry)
			registry.delete(input.sessionId);
	});
	return entry;
}

function outcomeOf(settled: Settled): SendResult {
	if (settled.ok) return settled.result;
	throw settled.error;
}

/** The outcome for a caller whose DIFFERENT instruction waited on one whose
 *  delivery is still unknown. It never reaches the wire: either it would reuse the
 *  earlier instruction's id for other bytes, or it would mint a second id while the
 *  first may still be admitted. `envelope: "keep"` is deliberate — the held
 *  envelope belongs to the unresolved instruction and the caller's next move is to
 *  retry THAT one (same id, de-duplicated) or discard it.
 *
 * `retry: "never"` is stated explicitly for this caller rather than left to the
 * taxonomy's row: `same-id` is right for a caller that minted an envelope, and this
 * one never did — the instruction to retry is the held one, which the diagnostic
 * names. A retry here would be a NEW instruction, not a replay. */
function unresolvedPredecessor(
	cause: RelayError,
	sessionId: string,
): RelayError {
	return new RelayError(
		"ambiguous-delivery",
		"an earlier instruction on this session has an unknown outcome, so this one was not sent",
		{
			diagnostic: `a different instruction waited for a send whose delivery is unknown; the instruction to retry is the one held for session ${sessionId}`,
			retry: "never",
			envelope: "keep",
			cause,
		},
	);
}

/**
 * Holds, sends and settles one instruction, joining or waiting for an unresolved
 * send on the same session (see the header).
 */
export async function sendPersistedCommand(
	input: SendCommandInput,
): Promise<SendResult> {
	const registry = registryFor(input.envelopes);
	const unresolved = registry.get(input.sessionId);
	const payload = payloadKeyOf(input);
	if (unresolved && sameSend(unresolved.payload, payload)) {
		/* The same instruction: join it. The joiner's own bytes ARE what is being
		 * sent, so `reusedPreviousDraft` stays false — nothing was discarded. The
		 * wait is registered as an operation, because a purge that starts now still
		 * has to see this settle before it may delete the envelope. */
		return outcomeOf(
			await (input.admission
				? input.admission.run(() => unresolved.finished)
				: runCommandOperation(() => unresolved.finished)),
		);
	}
	return outcomeOf(await begin(input, registry, unresolved, payload).finished);
}

/** The one place an envelope is held, sent and settled. */
async function runSend(input: SendCommandInput): Promise<SendResult> {
	const { client, envelopes, sessionId } = input;
	const stage =
		!input.child &&
		!!input.images?.length &&
		client.photoUploadAvailable?.(sessionId);
	let held: { envelope: ContinuationEnvelope; reused: boolean };
	try {
		if (input.envelope) {
			const expected = input.envelope;
			const existing = await envelopes.peek(sessionId, {
				requireReadable: true,
			});
			const expectedPayload = payloadKeyOf({
				...input,
				...expected,
				envelope: expected,
			});
			if (
				!sameSend(expectedPayload, payloadKeyOf(input)) ||
				(existing &&
					!sameSend(
						payloadKeyOf({ ...input, ...existing, envelope: existing }),
						expectedPayload,
					))
			) {
				throw new EnvelopeStorageError(
					"a different unresolved instruction owns this session",
				);
			}
			const envelope =
				stage || existing?.stagedPhotos
					? { ...expected, stagedPhotos: true as const }
					: expected;
			await envelopes.hold(sessionId, envelope);
			held = { envelope, reused: false };
		} else {
			held = await envelopes.holdNew(
				sessionId,
				input.op,
				input.text,
				input.images,
				{
					stagedPhotos: stage,
					input_mode: input.input_mode,
					input_path: input.input_path,
					expand_skills: input.expand_skills,
					child: input.child,
				},
			);
		}
	} catch (cause) {
		// Scope this classification to preparation. A failed re-hold AFTER the
		// first HTTP attempt must remain ambiguous, never become “not sent”.
		throw new SendPreparationError(cause);
	}
	let { envelope } = held;
	/* Notify ONCE: reconciliation re-holds the swapped envelope but must
	 * not retire a newer draft or publish a second row. */
	input.onHeld?.(envelope);
	/* A child's instruction goes to the PARENT's command route: the slot key
	 * (`sid#job`) is storage identity only (`wireSessionOf`). */
	const wireSession = wireSessionOf(sessionId);
	const deliver = (
		sent: ContinuationEnvelope,
		beforeDispatch = input.beforeDispatch,
	) => {
		beforeDispatch?.();
		const common = {
			command_id: sent.command_id,
			text: sent.text,
			...(sent.images && sent.images.length > 0 ? { images: sent.images } : {}),
			/* From the ENVELOPE, not from `input`: a replayed envelope carries the
			 * annotation it was retained with, so a retry sends identical bytes. */
			...(sent.input_mode !== undefined ? { input_mode: sent.input_mode } : {}),
			...(sent.input_path !== undefined ? { input_path: sent.input_path } : {}),
		};
		/* `child_input` instead of the envelope's op (`docs/SUBAGENT_COMPOSER.md`
		 * §3.3): same text/images/annotation as a steer, plus the child fields the
		 * envelope was retained with — a retry replays the SAME resume decision, so
		 * a relaunch is never minted by a replay the reader did not ask for. No
		 * `expand_skills`: the relay's skill expansion is a prompt-route branch
		 * (§3.7) and a child op must not reach it. */
		const body =
			sent.child !== undefined
				? {
						op: "child_input" as const,
						job_id: sent.child.job_id,
						...common,
						...(sent.child.delivery !== undefined
							? { delivery: sent.child.delivery }
							: {}),
						...(sent.child.resume === true ? { resume: true } : {}),
						...(sent.child.model !== undefined
							? { model: sent.child.model }
							: {}),
					}
				: {
						op: sent.op,
						...common,
						...(sent.expand_skills === true ? { expand_skills: true } : {}),
					};
		const photos =
			!sent.child && sent.images?.length && client.photoUploadAvailable;
		/* Every prompt/steer is dispatched on the SAME per-session command chain
		 * the live settings lane queues `set_model`/`set_effort` on: a switch made
		 * after this send waits for the send's reply to settle, and one made before
		 * it is dispatched first — the two can never interleave on the runtime
		 * (issue #590: Send then switch raced and the send failed with the
		 * provider's own 400 while the switch still looked successful). The send is
		 * only queued at the wire call so its durable hold, retries and background
		 * hand-off stay outside the lane. */
		return enqueueSessionCommand(wireSession, () => {
			if (!photos && input.timeoutMs === undefined && !beforeDispatch)
				return client.command(wireSession, body);
			return client.command(wireSession, body, {
				timeoutMs: input.timeoutMs,
				...(photos ? { stagedPhotos: sent.stagedPhotos === true } : {}),
				...(beforeDispatch ? { beforeDispatch } : {}),
			});
		});
	};
	try {
		let ack: Awaited<ReturnType<typeof deliver>>;
		try {
			ack = await deliver(
				envelope,
				input.beforeFirstDispatch
					? () => {
							input.beforeDispatch?.();
							input.beforeFirstDispatch?.();
						}
					: input.beforeDispatch,
			);
		} catch (first) {
			/* No reconciliation for a child: `prompt`↔`steer` is the PARENT's turn
			 * state moving under the send. A child's `409 child_not_live` is the
			 * reader's decision to make (resume or not, §3.1), never a silent replay. */
			const alternate =
				envelope.child === undefined && isRelayError(first)
					? reconciledOp(envelope.op, first)
					: null;
			if (alternate === null) throw first;
			input.beforeDispatch?.();
			/* ONE replay under the same id with the op the session's real state
			 * asks for (see `reconciledOp`). The swapped envelope is HELD before the
			 * round trip, so an ambiguous failure of the replay retains — and a later
			 * Retry replays — the op that can actually land. */
			envelope = { ...envelope, op: alternate };
			await envelopes.hold(sessionId, envelope);
			ack = await deliver(envelope);
		}
		await envelopes.settle(sessionId, { kind: "ack" });
		return {
			detail: ack.detail,
			reusedPreviousDraft: held.reused,
			commandId: envelope.command_id,
			op: envelope.op,
			...(ack.skills !== undefined ? { skills: ack.skills } : {}),
			/* The ack's `job_id` is canonical (§3.5); a relay that omits it (an
			 * `already admitted` replay names no child) leaves the id as sent. */
			...(envelope.child !== undefined
				? {
						child: {
							jobId: ack.job_id ?? envelope.child.job_id,
							outcome: ack.outcome ?? null,
							resumedFrom: ack.resumed_from ?? null,
						},
					}
				: {}),
		};
	} catch (cause) {
		/* Anything that is not already a classified error is a transport failure:
		 * the request may or may not have arrived, which is the keep case. */
		const error = isRelayError(cause)
			? cause
			: transportError(cause, "send command");
		await envelopes.settle(sessionId, { kind: "failed", error });
		throw error;
	}
}
