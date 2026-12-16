/**
 * The persisted retry envelope: the rules that make a command with an UNKNOWN
 * outcome safe to replay.
 *
 * Ported, not re-derived, from `~/local-operator/docs/mobile.md`
 * §"Retry-envelope & generation-ledger lifecycle" and its source of truth
 * `local_operator/mobile/web/src/continuation-command.ts`. The invariant it
 * protects: **the UUID is the identity of the body.** A retry replays the *same*
 * bytes under the *same* `command_id`, so the runtime's durable identity ledger
 * de-duplicates an already-admitted instruction instead of running it twice;
 * re-sending under a fresh UUID after an ambiguous failure is exactly the
 * duplicate this envelope exists to prevent.
 *
 * **The table itself is NOT here.** It is `defaultEnvelopeFor` in `errors.ts`,
 * reached through `RelayError.envelope`, because a second copy of it beside the
 * taxonomy is exactly the defect this module was rebuilt to remove: the two used
 * to disagree, and the operative path cleared a typed instruction on a `503`.
 * `dispositionForOutcome` reads that one verdict and this module only stores the
 * bytes. The rows, for the reader:
 *
 * | Outcome                                       | Envelope |
 * |-----------------------------------------------|----------|
 * | `200` acknowledgement                         | clear    |
 * | `401`                                         | clear-all (scoped storage is gone with the identity) |
 * | `408`, `502`, `504`, an unreadable `2xx`      | **keep** — admission may have happened and only the acknowledgement was lost |
 * | transport failure (no response at all)        | **keep** |
 * | `503` (edge text/plain, or every gateway reason), `502` "local harness unavailable" | **keep** — see below |
 * | every other 4xx/5xx                           | clear — the relay's own pre-admission rejection |
 * | TTL (24 h) or an explicit discard             | clear    |
 * | count bound (8) exceeded                      | evict the oldest, never the active route |
 *
 * The `503` row **deliberately diverges from `contract.md` §5.1**, which puts
 * every status outside `408/502/504` in the clear column. The gateway and the
 * edge sit *upstream* of the relay's `CommandReservations` ledger
 * (`§5.3`), so their refusal proves nothing about whether an earlier attempt
 * reached the runtime; the two mistakes are not symmetric, and replaying a
 * de-duplicated id is free while discarding a typed instruction is not.
 *
 * Two deliberate differences from the web client, both because native storage is
 * not `localStorage`:
 *
 * - Persistence is behind `EnvelopeStore`, an async key/value port. The app's
 *   adapter must be DEVICE STORAGE, not `expo-secure-store`: an envelope can
 *   legitimately be megabytes (a prompt with images) and iOS rejects large
 *   SecureStore values, while nothing here is a secret. See `docs/relay-client.md`
 *   for the dependency this needs.
 * - The stored form carries `saved_at` and is bounded in characters, because a
 *   partially-written item is *possible* on native storage where `localStorage`
 *   was atomic, and a truncated envelope has no trustworthy UUID/body pairing.
 */

import type { InputMode, PromptImage } from "../contracts";
import type { RelayError } from "./errors";
import { PHOTO_RECORD_CHARS } from "./image-limits";

/** Key prefix, identical to the web client's so the two clients describe the
 *  same state in the same words. */
export const ENVELOPE_KEY_PREFIX = "lo-mobile-command:";

/** Compare the actual wire fields, in order. String identity makes the usual
 * immutable-photo path constant time per image without copying its base64. */
export function sameImages(
	left?: readonly PromptImage[],
	right?: readonly PromptImage[],
): boolean {
	return (
		(left?.length ?? 0) === (right?.length ?? 0) &&
		(left?.every(
			(image, index) =>
				image.mime_type === right?.[index]?.mime_type &&
				image.data_b64 === right[index]?.data_b64,
		) ??
			true)
	);
}
/** 24 h, per `docs/mobile.md` §Retry-envelope. */
export const ENVELOPE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_STORED_ENVELOPE_CHARS = PHOTO_RECORD_CHARS;
/** Bounded by COUNT, oldest evicted. */
export const MAX_PENDING_ENVELOPES = 8;

/** The two ops whose delivery can be ambiguous. A `set_model` or an
 *  `approval_answer` is not persisted: it is either answered or not, and it
 *  carries no durable identity to replay. */
export type ContinuationOp = "prompt" | "steer";

/** The composer's send/steer/queue chord, as `child_input` names it
 *  (`docs/SUBAGENT_COMPOSER.md` §3.1): a live child is always mid-turn, so every
 *  message to it is a steer and the chord only picks the busy-delivery channel. */
export type ChildDelivery = "steer" | "queue" | "both";

/**
 * The CHILD an instruction addresses, when it addresses one. Part of the
 * envelope's immutable identity: a retry must replay the same message to the
 * same child with the same resume decision, never to the parent, and never as a
 * relaunch the reader did not see coming (§3.1: `resume` is explicit, and a
 * stale snapshot must not set it). `delivery`/`resume`/`model` are omitted —
 * never `undefined` keys — when not chosen, so the stored bytes stay canonical.
 */
export interface ChildTarget {
	job_id: string;
	delivery?: ChildDelivery;
	resume?: boolean;
	/** `provider/model_id` (or `inherit`) a RESUME relaunches under. */
	model?: string;
}

/** The character between a session id and a job id in a composer slot key. Never
 *  part of either id (session ids are hex, job ids are `job-…`/UUIDs), which is
 *  what lets `wireSessionOf` split a slot without a second field. */
export const SLOT_SEPARATOR = "#";

/**
 * The storage SLOT one composer owns: `sessionId` for the parent, and
 * `${sessionId}#${jobId}` for a child's composer (`docs/SUBAGENT_COMPOSER.md`
 * §6). Every per-session store — the envelope slot, the draft, the pending echo,
 * the stop latch, the in-flight registry — keys on the slot, so a child's
 * unresolved instruction can never be replayed as the parent's and a child's
 * draft never shows under the parent's field (§8 risk). The parent's slot IS its
 * session id, so every existing stored draft and envelope keeps its identity.
 */
export function composerSlot(sessionId: string, jobId?: string | null): string {
	return jobId ? `${sessionId}${SLOT_SEPARATOR}${jobId}` : sessionId;
}

/** The session id a slot's requests go to on the wire: a child's instruction
 *  rides its PARENT's command route with `job_id` in the body (§3.7). */
export function wireSessionOf(slot: string): string {
	const at = slot.indexOf(SLOT_SEPARATOR);
	return at === -1 ? slot : slot.slice(0, at);
}

/** The exact bytes of one instruction. `images` are copied, never referenced.
 *
 * `input_mode`/`input_path` are the design's silent annotation (design §2.1,
 * `input-mode-v1`) and they are part of the instruction's IMMUTABLE IDENTITY:
 * a retry replays the stored bytes, annotation included, so they are stored
 * here rather than recomputed at send time. `input_path` is omitted — never
 * `""` — when there was no dictated span to name. */
export interface ContinuationEnvelope {
	op: ContinuationOp;
	command_id: string;
	text: string;
	images?: PromptImage[];
	/** Local-only retry policy. Once staged, never switch to inline JSON on
	 * a reconnect whose first live capability frame has not arrived yet. */
	stagedPhotos?: true;
	/** Local editor ownership, never a wire field. A recovered reply must not
	 * become an ordinary draft (which can execute slash or expand skills). */
	literalReply?: true;
	input_mode?: InputMode;
	input_path?: string;
	/** Ask the relay to expand `$name` mentions (SKM-D1). Part of the retry
	 *  envelope's BYTES: a replay must ask for the same expansion the first attempt
	 *  did, or the retry would send the literal text of a message the user wrote as
	 *  a skill invocation. Omitted — never `false` — when not requested. */
	expand_skills?: boolean;
	/** The child this instruction addresses, when it addresses one; absent for
	 *  the parent's own composer. On the wire the envelope then travels as
	 *  `child_input` (`send-command.ts`), `op` naming the delivery it paints as. */
	child?: ChildTarget;
}

/** What is written to storage. The wrapper is what makes an old item readable
 *  and a corrupt one recognisable. */
export interface StoredEnvelope {
	version: 1;
	saved_at: number;
	envelope: ContinuationEnvelope;
}

/** The persistence port. `keys()` exists so the count bound can evict the oldest
 *  without the module owning a separate index — an index and the items it points
 *  at drift the first time a write fails. */
export interface EnvelopeStore {
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<void>;
	remove(key: string): Promise<void>;
	/** Every key this module has written. */
	keys(): Promise<string[]>;
}

/** In-memory store: the default in tests, and the shape an adapter wraps. */
export function memoryEnvelopeStore(): EnvelopeStore {
	const items = new Map<string, string>();
	return {
		async get(key) {
			return items.get(key) ?? null;
		},
		async set(key, value) {
			items.set(key, value);
		},
		async remove(key) {
			items.delete(key);
		},
		async keys() {
			return [...items.keys()];
		},
	};
}

/** Raised when an instruction cannot be retained. The caller must NOT send it:
 *  an instruction it cannot persist is one whose failure it could not recover. */
export class EnvelopeStorageError extends Error {
	override readonly name = "EnvelopeStorageError";
	constructor(message: string, cause?: unknown) {
		super(message, cause === undefined ? undefined : { cause });
	}
}

/** What the caller should do with the stored envelope after an outcome. */
export type EnvelopeDisposition = "kept" | "cleared" | "cleared-all";

/** `lo-mobile-command:<sessionId>`. */
export function envelopeKey(sessionId: string): string {
	return `${ENVELOPE_KEY_PREFIX}${sessionId}`;
}

export function sessionIdFromKey(key: string): string | null {
	return key.startsWith(ENVELOPE_KEY_PREFIX)
		? key.slice(ENVELOPE_KEY_PREFIX.length)
		: null;
}

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A shape check for a stored envelope. It is explicit rather than a schema
 *  because it guards our own storage format, not the wire: a value that fails it
 *  is corrupt (a partial write, a quota truncation) and the only safe reading of
 *  a corrupt item is *no envelope*, never a guess at the UUID/body pairing. */
export function isValidEnvelope(value: unknown): value is ContinuationEnvelope {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as Partial<ContinuationEnvelope>;
	if (candidate.op !== "prompt" && candidate.op !== "steer") return false;
	if (
		typeof candidate.command_id !== "string" ||
		!UUID_PATTERN.test(candidate.command_id)
	)
		return false;
	if (typeof candidate.text !== "string") return false;
	if (
		candidate.literalReply !== undefined &&
		(candidate.literalReply !== true ||
			candidate.expand_skills !== undefined ||
			candidate.images !== undefined)
	)
		return false;
	if (
		candidate.stagedPhotos !== undefined &&
		(candidate.stagedPhotos !== true ||
			candidate.child ||
			!candidate.images?.length)
	)
		return false;
	if (candidate.images !== undefined) {
		if (!Array.isArray(candidate.images)) return false;
		for (const image of candidate.images) {
			if (typeof image !== "object" || image === null) return false;
			const { data_b64: data, mime_type: mime } = image as Partial<PromptImage>;
			if (typeof data !== "string" || typeof mime !== "string") return false;
		}
	}
	/* The annotation is validated as strictly as the relay validates it
	 * (`types.validate_control_frame`): an `input_mode` outside the closed
	 * vocabulary is refused at the boundary, because a malformed present value is a
	 * `422` the runtime will not coerce. An absent field is the legacy reading and
	 * stays absent — `undefined` is fine, `""` is not. */
	if (candidate.input_mode !== undefined) {
		if (
			candidate.input_mode !== "typed" &&
			candidate.input_mode !== "dictated" &&
			candidate.input_mode !== "mixed"
		)
			return false;
	}
	if (candidate.input_path !== undefined) {
		if (typeof candidate.input_path !== "string") return false;
		/* `undefined` is the legacy "no path"; `""` is a malformed PRESENT value —
		 * `holdNew` never stores one and `annotationForSend` omits the field instead —
		 * so it is refused like any other bad string rather than read as absent. */
		if (candidate.input_path === "") return false;
		if (candidate.input_path.length > 96) return false;
	}
	/* The relay expands only a literal `true`; a stored `false`/string is a
	 * corrupt item, not a "no". */
	if (candidate.expand_skills !== undefined && candidate.expand_skills !== true)
		return false;
	if (candidate.child !== undefined && !isValidChildTarget(candidate.child))
		return false;
	return true;
}

/** A stored child target is refused as corrupt on any field the wire would
 *  refuse (`child_input`'s shape, §3.3): a replay must not become a 422. */
function isValidChildTarget(value: unknown): value is ChildTarget {
	if (typeof value !== "object" || value === null) return false;
	const child = value as Partial<ChildTarget>;
	if (typeof child.job_id !== "string" || child.job_id === "") return false;
	if (
		child.delivery !== undefined &&
		child.delivery !== "steer" &&
		child.delivery !== "queue" &&
		child.delivery !== "both"
	)
		return false;
	if (child.resume !== undefined && typeof child.resume !== "boolean")
		return false;
	if (
		child.model !== undefined &&
		(typeof child.model !== "string" || child.model === "")
	)
		return false;
	return true;
}

/** The target with only its CHOSEN fields, so two envelopes to one child with
 *  the same choices serialise to the same bytes (`payloadKeyOf` joins on them). */
export function canonicalChildTarget(child: ChildTarget): ChildTarget {
	return {
		job_id: child.job_id,
		...(child.delivery !== undefined ? { delivery: child.delivery } : {}),
		...(child.resume === true ? { resume: true } : {}),
		...(child.model !== undefined && child.model !== ""
			? { model: child.model }
			: {}),
	};
}

export interface RetryEnvelopeDeps {
	store: EnvelopeStore;
	/** Injected so the TTL and the eviction order are testable. */
	now?: () => number;
	/** Injected so a stored envelope's id is deterministic in a test. */
	randomUuid?: () => string;
}

/**
 * The envelope store.
 *
 * Everything here is async because native storage is async, and everything here
 * is failure-visible because the alternative — swallowing a storage error — is a
 * command that cannot be recovered and a user who is never told.
 */
export class RetryEnvelopeStore {
	private readonly store: EnvelopeStore;
	private readonly now: () => number;
	private readonly randomUuid: () => string;

	/** An identity for the tap-time row, not permission to dispatch it. */
	reserveId(): string {
		return this.randomUuid();
	}

	constructor(deps: RetryEnvelopeDeps) {
		this.store = deps.store;
		this.now = deps.now ?? (() => Date.now());
		this.randomUuid = deps.randomUuid ?? defaultUuid;
	}

	/**
	 * Retains `envelope` for `sessionId`, after validating it and evicting the
	 * oldest OTHER session's envelope if the count bound is reached.
	 *
	 * Eviction happens *before* the write so a new envelope can never be the one
	 * evicted — the failure the web client's own comment calls out (an envelope
	 * that evicts itself makes a retry impossible exactly when it is needed).
	 */
	async hold(sessionId: string, envelope: ContinuationEnvelope): Promise<void> {
		if (!isValidEnvelope(envelope)) {
			/* Named precisely: the caller's bug could be the op (not a continuable op),
			 * a missing text field, a malformed image, or — the one that matters most —
			 * a `command_id` that is not a UUID, because a non-UUID id would defeat the
			 * de-duplication this whole module exists for. */
			/* Read before the guard narrows `envelope` to `never`: the check for the id
			 * must happen on the value that was passed in, not on the narrowed type. */
			const candidateId =
				typeof (envelope as { command_id?: unknown }).command_id === "string"
					? (envelope as { command_id: string }).command_id
					: "";
			throw new EnvelopeStorageError(
				candidateId.length > 0 && !UUID_PATTERN.test(candidateId)
					? "command_id must be a UUID for the relay to de-duplicate a replay"
					: "this instruction cannot be retained safely for retry",
			);
		}
		// Keep a too-large camera roll out of the serializer. The exact check
		// below still accounts for JSON escapes and all envelope metadata.
		const imageChars =
			envelope.images?.reduce(
				(length, image) => length + image.data_b64.length,
				0,
			) ?? 0;
		if (imageChars + envelope.text.length >= MAX_STORED_ENVELOPE_CHARS)
			throw new EnvelopeStorageError(
				"this instruction is too large to retain safely for retry",
			);
		const key = envelopeKey(sessionId);
		const raw = JSON.stringify({
			version: 1,
			saved_at: this.now(),
			envelope,
		} satisfies StoredEnvelope);
		if (raw.length > MAX_STORED_ENVELOPE_CHARS) {
			throw new EnvelopeStorageError(
				"this instruction is too large to retain safely for retry",
			);
		}
		await this.evictOldest(key);
		try {
			await this.store.set(key, raw);
		} catch (cause) {
			throw new EnvelopeStorageError(
				"this instruction could not be retained safely for retry",
				cause,
			);
		}
	}

	/**
	 * Creates and retains an envelope, or reuses the one already held.
	 *
	 * Reuse is the whole point: a second send while one is pending must replay the
	 * SAME UUID rather than create a second instruction.
	 *
	 * `annotation` is the design's `input_mode`/`input_path` pair. It is applied
	 * only when a NEW envelope is minted — a reused envelope already carries the
	 * bytes it was retained with, and overwriting its annotation would put a
	 * provenance on a body it did not describe. `input_path` is copied only when
	 * present: an absent path stays absent, never `""` (design §2.1).
	 */
	async holdNew(
		sessionId: string,
		op: ContinuationOp,
		text: string,
		images?: PromptImage[],
		annotation?: {
			stagedPhotos?: boolean;
			input_mode?: InputMode;
			input_path?: string;
			expand_skills?: boolean;
			/** The child addressed, copied field by field so an `undefined`
			 *  `delivery`/`resume` never becomes a stored key. */
			child?: ChildTarget;
		},
	): Promise<{ envelope: ContinuationEnvelope; reused: boolean }> {
		const existing = await this.peek(sessionId, { requireReadable: true });
		/* `reused` is the signal the composer needs: returning the stored envelope
		 * is right for a double-tap or a retry, but it silently discards the `text`
		 * this call was handed, so a caller that sends a genuinely NEW draft while an
		 * earlier one is unresolved must be able to tell and say "you still have an
		 * unsent message" instead of replaying the old bytes as if they were new. */
		if (existing) return { envelope: existing, reused: true };
		const envelope: ContinuationEnvelope = {
			op,
			command_id: this.randomUuid(),
			text,
			...(images && images.length > 0
				? { images: images.map((image) => ({ ...image })) }
				: {}),
			...(annotation?.stagedPhotos ? { stagedPhotos: true } : {}),
			...(annotation?.input_mode !== undefined
				? { input_mode: annotation.input_mode }
				: {}),
			...(annotation?.input_path !== undefined && annotation.input_path !== ""
				? { input_path: annotation.input_path }
				: {}),
			...(annotation?.expand_skills === true ? { expand_skills: true } : {}),
			...(annotation?.child !== undefined
				? { child: canonicalChildTarget(annotation.child) }
				: {}),
		};
		await this.hold(sessionId, envelope);
		return { envelope, reused: false };
	}

	/** The envelope held for a session, or `null`. Expired, oversized and corrupt
	 *  items are removed rather than returned. */
	async peek(
		sessionId: string,
		options?: { requireReadable?: boolean },
	): Promise<ContinuationEnvelope | null> {
		const key = envelopeKey(sessionId);
		let raw: string | null;
		try {
			raw = await this.store.get(key);
		} catch (cause) {
			// A passive read can hide an unavailable item, but a new send MUST NOT
			// interpret an unreadable slot as empty and overwrite an unresolved id.
			if (options?.requireReadable) {
				throw new EnvelopeStorageError(
					"retry storage could not be read safely",
					cause,
				);
			}
			/* A read failure is indistinguishable from an empty slot for the caller,
			 * and returning an envelope we could not verify would be worse. The item
			 * is left in place: the next read may succeed. */
			return null;
		}
		if (raw === null) return null;
		if (raw.length > MAX_STORED_ENVELOPE_CHARS) {
			await this.remove(key);
			return null;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			await this.remove(key);
			return null;
		}
		const stored = parseStored(parsed);
		if (!stored) {
			/* A pre-`version` item from an older build is accepted once and upgraded
			 * with a fresh timestamp, so it cannot get unbounded storage lifetime. */
			if (isValidEnvelope(parsed)) {
				await this.replace(key, {
					version: 1,
					saved_at: this.now(),
					envelope: parsed,
				});
				return parsed;
			}
			await this.remove(key);
			return null;
		}
		const age = this.now() - stored.saved_at;
		/* `saved_at` in the future means a clock change or a forged item; either way
		 * the TTL cannot be evaluated, so the envelope is discarded rather than
		 * granted an unbounded life. */
		if (age < 0 || age > ENVELOPE_TTL_MS) {
			await this.remove(key);
			return null;
		}
		return stored.envelope;
	}

	async has(sessionId: string): Promise<boolean> {
		return (await this.peek(sessionId)) !== null;
	}

	/** Explicit discard: the user abandoned the instruction. */
	async clear(sessionId: string): Promise<void> {
		await this.remove(envelopeKey(sessionId));
	}

	/**
	 * Clears every envelope. Called on logout, on an identity change, and on any
	 * `401` — the scoped storage belongs to an identity that no longer holds.
	 */
	async clearAll(): Promise<void> {
		let keys: string[];
		try {
			keys = await this.store.keys();
		} catch {
			return;
		}
		for (const key of keys) {
			if (key.startsWith(ENVELOPE_KEY_PREFIX)) await this.remove(key);
		}
	}

	/**
	 * Applies an outcome to the stored envelope and reports what happened, so a
	 * caller can render the receipt ladder (`docs/relay/contract.md` §5.4) without
	 * re-implementing the table.
	 *
	 * `sessionId` is omitted only for the `401` arm, which clears everything.
	 */
	async settle(
		sessionId: string | null,
		outcome: SettleOutcome,
	): Promise<EnvelopeDisposition> {
		const disposition = dispositionForOutcome(outcome);
		if (disposition === "cleared-all") {
			await this.clearAll();
			return "cleared-all";
		}
		if (disposition === "kept") return "kept";
		if (sessionId !== null) await this.clear(sessionId);
		return "cleared";
	}

	private async replace(key: string, stored: StoredEnvelope): Promise<void> {
		try {
			await this.store.set(key, JSON.stringify(stored));
		} catch {
			/* Only reached while upgrading a legacy item; leaving the legacy item in
			 * place is correct, because it is still readable as-is. */
		}
	}

	private async remove(key: string): Promise<void> {
		try {
			await this.store.remove(key);
		} catch {
			/* Best-effort: a failed removal is retried by the next `peek`, which
			 * re-evaluates the TTL, and every removal path is idempotent. */
		}
	}

	/** Evicts the oldest envelope when the count bound would be exceeded, skipping
	 *  `keepKey` (the one about to be written) so an active route's envelope is
	 *  never the one evicted. */
	private async evictOldest(keepKey: string): Promise<void> {
		let keys: string[];
		try {
			keys = (await this.store.keys()).filter((key) =>
				key.startsWith(ENVELOPE_KEY_PREFIX),
			);
		} catch {
			return;
		}
		if (keys.length < MAX_PENDING_ENVELOPES) return;
		const candidates: { key: string; savedAt: number }[] = [];
		for (const key of keys) {
			if (key === keepKey) continue;
			candidates.push({ key, savedAt: await this.savedAt(key) });
		}
		candidates.sort((left, right) => left.savedAt - right.savedAt);
		/* Remove enough that the new write lands at or under the bound. */
		const excess = keys.length - MAX_PENDING_ENVELOPES + 1;
		for (const candidate of candidates.slice(0, Math.max(0, excess))) {
			await this.remove(candidate.key);
		}
	}

	private async savedAt(key: string): Promise<number> {
		try {
			const raw = await this.store.get(key);
			if (raw === null) return Number.POSITIVE_INFINITY;
			const parsed: unknown = JSON.parse(raw);
			const stored = parseStored(parsed);
			if (stored) return stored.saved_at;
			/* A legacy or corrupt item has no trustworthy age; treat it as newest so a
			 * well-formed envelope is evicted first, and let `peek` prune it. */
			return Number.POSITIVE_INFINITY;
		} catch {
			return Number.POSITIVE_INFINITY;
		}
	}
}

/** Everything that can happen to a command: it was acknowledged, or it failed
 *  with a classified `RelayError`.
 *
 *  There is deliberately no status-keyed arm. The envelope disposition is a
 *  property of the ERROR (`RelayError.envelope`, decided once in `errors.ts`), not
 *  of a bare status: `503` alone cannot say whether the connector is absent
 *  (delivery unknown) or refusing (never forwarded), and a second table keyed on
 *  status is exactly what let the two disagree. */
export type SettleOutcome =
	| { kind: "ack" }
	| { kind: "failed"; error: RelayError };

export function dispositionForOutcome(
	outcome: SettleOutcome,
): EnvelopeDisposition {
	if (outcome.kind === "ack") return "cleared";
	switch (outcome.error.envelope) {
		case "keep":
			return "kept";
		case "clear-all":
			return "cleared-all";
		case "clear":
			return "cleared";
	}
}

/** Reads a stored item, tolerant of the wrapper's absence. Returns `null` when
 *  the wrapper is present but malformed — a wrapping without a valid envelope is
 *  corrupt, never a legacy item. */
function parseStored(value: unknown): StoredEnvelope | null {
	if (typeof value !== "object" || value === null) return null;
	const candidate = value as Partial<StoredEnvelope>;
	if (candidate.version !== 1) return null;
	if (
		typeof candidate.saved_at !== "number" ||
		!Number.isFinite(candidate.saved_at)
	)
		return null;
	if (!isValidEnvelope(candidate.envelope)) return null;
	return {
		version: 1,
		saved_at: candidate.saved_at,
		envelope: candidate.envelope,
	};
}

/** Browser/Node default. Native callers inject Expo's cryptographic UUID port:
 * a Hermes runtime need not expose this browser global. Refuse rather than
 * invent a predictable id when no secure port exists, because retry identity
 * is a delivery-safety boundary. */
function defaultUuid(): string {
	const cryptoObject = (globalThis as { crypto?: Crypto }).crypto;
	if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
		return cryptoObject.randomUUID();
	}
	throw new EnvelopeStorageError(
		"no crypto.randomUUID on this runtime: a command id cannot be generated safely for retry",
	);
}
