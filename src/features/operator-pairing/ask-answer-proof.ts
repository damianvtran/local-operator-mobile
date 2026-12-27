/**
 * Signed queued-ask answers on the native phone — port of the relay web's
 * `local_operator/mobile/web/src/lib/ask-answer-proof.ts` and Python's
 * `asks/answer_proof.py` / `operator/verify.py:ask_answer_message`
 * (`docs/mobile.md` "Signed ask answers").
 *
 * WHY A SIGNATURE AT ALL. A phone answer reaches the runtime through the Mac's
 * own relay, so the connection itself proves nothing about who sent it. The
 * paired phone holds the one thing the Mac does not — the non-extractable
 * hardware private key named by its operator-signed certificate — so an ES256
 * signature over the exact question, the exact answer and a single-use
 * challenge earns `answered_by.surface = "phone"`, which consent guards accept.
 *
 * A PROOF DECIDES THE LABEL AND NEVER DELIVERY. Anything that stops a proof
 * (unpaired phone, file-only operator key, slow wake, refused signature) still
 * sends the answer plain, exactly as before; the reply's `answer_proof` then
 * reports it did not count. `ask_dismiss` never signs at all.
 *
 * THE BYTES ARE THE RUNTIME'S, BYTE FOR BYTE. Every digest is lowercase hex
 * SHA-256 over 4-byte big-endian length-prefixed UTF-8 fields; the message is
 * the raw domain tag `lop-ask-answer-v1\0` (NOT length-prefixed) followed by the
 * seven `lp(...)` fields. SHA-256 here is `@noble/hashes`' synchronous
 * implementation so Hermes never needs `crypto.subtle`, and the hardware signs
 * the UNHASHED message bytes (the Secure Enclave / Keystore hashes internally).
 */

import { sha256 } from "@noble/hashes/sha2.js";
import type { Capabilities } from "@/contracts";
import { isRelayError } from "@/relay";
import { AuthorityNotReadyError } from "./approval";
import { evaluateAuthority, type PairingRecord } from "./authority";
import {
	bytesToHex,
	CHALLENGE_HEX_CHARS,
	DEVICE_KEY_ALIAS,
	lengthPrefix,
	rawSignatureToDer,
} from "./crypto";
import {
	existingDevicePoint,
	type HardwareKeyAdapter,
	hardwareErrorCode,
	nativeHardwareKey,
} from "./hardware";
import { defaultPairingStorage, type PairingStorage } from "./storage";

/** Domain tag (`verify.py:ASK_ANSWER_DOMAIN = b"lop-ask-answer-v1\x00"`). */
export const ASK_ANSWER_DOMAIN = "lop-ask-answer-v1\u0000";

/** Its own action word, so an ask challenge can never approve a tool card. */
export const ASK_ANSWER_CHALLENGE_ACTION = "answer" as const;

/** Five attempts spaced 2, 4, 8 and 16 s span exactly 30 s of retryable wake
 *  waits — the 30 s cold-wake bound documented in `docs/mobile.md` step 3 (and
 *  the native/web cold-wait copy). After that the plain answer goes out once
 *  rather than holding the reader hostage to a slow boot (wake continues on
 *  the computer up to 3 minutes, `docs/mobile.md` step 3). */
export const ASK_CHALLENGE_ATTEMPTS = 5;
export const ASK_CHALLENGE_RETRY_MS = 2000;

const CHALLENGE_HEX = /^[0-9a-f]{64}$/i;
const BASE64_STANDARD = /^[A-Za-z0-9+/]*={0,2}$/;
const encoder = new TextEncoder();

export type AskAnswerAct = "respond" | "revise" | "decline";

/** Fields of one stored question the digest signs. Every field a phone card
 *  can draw on either renderer is signed (including `command` and
 *  `recommended_all`, which native's card does not draw); extra wire fields
 *  (`command_target`, `human_required`, `question_id`, `bridge`, `site`) are
 *  never read because core's `questions_digest` ignores them too. */
export interface AskQuestionLike {
	id: unknown;
	question: unknown;
	options?: ReadonlyArray<{
		label?: unknown;
		description?: unknown;
	} | null> | null;
	command?: unknown;
	multi?: unknown;
	secret?: unknown;
	persist?: unknown;
	recommended?: unknown;
	recommended_all?: unknown;
}

export interface AskAnswerImage {
	question_id: unknown;
	mime_type: unknown;
	data_b64: unknown;
}

export interface AskAnswerDigests {
	questions: string;
	answers: string;
	images: string;
}

export interface AskAnswerMessageInput {
	sessionId: string;
	askId: string;
	act: AskAnswerAct;
	/** ALL stored questions of the ask, in the ask's own order (`row.questions`). */
	questions: readonly AskQuestionLike[];
	/** The EXACT answers map sent on the wire (every question id present, a
	 *  skipped one as `[]`). Ignored for `decline`, which signs zero answers. */
	answers?: Readonly<Record<string, readonly string[]>> | null;
	/** Ignored for `decline`, which signs zero images. */
	images?: readonly AskAnswerImage[] | null;
	challenge: string;
}

export interface AskProofFields {
	operator_sig: string;
	operator_key_id: string;
	operator_cert: string;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

/** Refused rather than coerced: `String(5)` and `"5"` must not sign alike. */
function text(value: unknown, field: string): string {
	if (typeof value !== "string") throw new Error(`bad ask ${field}`);
	return value;
}

/** Python `value or ""` for optional string fields, checked as a string. */
function optionalText(value: unknown): string {
	return value ? text(value, "field") : "";
}

/** `answer_proof._is_index`: an integer and never a boolean. */
function isIndex(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value);
}

function sha256Hex(bytes: Uint8Array): string {
	return bytesToHex(sha256(bytes));
}

function digestFields(fields: readonly string[]): string {
	return sha256Hex(concatBytes(fields.map((field) => lengthPrefix(field))));
}

/** Python `base64.b64decode(data, validate=True)`: standard alphabet only,
 *  on-grid padding (`len % 4 === 0`, at most two trailing `=`). `atob` alone is
 *  laxer about stray characters and whitespace, so the shape is checked first. */
function base64ToBytes(data: string): Uint8Array {
	if (data.length % 4 !== 0 || !BASE64_STANDARD.test(data)) {
		throw new Error("bad base64 bytes");
	}
	const binary = atob(data);
	const out = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		out[index] = binary.charCodeAt(index);
	}
	return out;
}

/** `answer_proof.questions_digest`: the stored questions in the ask's order. */
export function questionsDigest(questions: readonly AskQuestionLike[]): string {
	if (!Array.isArray(questions)) throw new Error("bad question list");
	const fields: string[] = ["lop-ask-questions-v1", String(questions.length)];
	for (const question of questions) {
		const options = question.options || [];
		const every = question.recommended_all || [];
		if (!Array.isArray(options) || !Array.isArray(every)) {
			throw new Error("bad option or index list");
		}
		const recommended = question.recommended;
		fields.push(
			text(question.id, "question id"),
			text(question.question, "question"),
			optionalText(question.command),
			question.multi ? "1" : "0",
			question.secret ? "1" : "0",
			question.persist ? "1" : "0",
			isIndex(recommended) ? String(recommended) : "",
			String(every.length),
		);
		for (const row of every) {
			if (!isIndex(row)) throw new Error("bad index");
			fields.push(String(row));
		}
		fields.push(String(options.length));
		for (const option of options) {
			const entry = option ?? {};
			fields.push(
				text(entry.label, "option label"),
				optionalText(entry.description),
			);
		}
	}
	return digestFields(fields);
}

/** `answer_proof.answers_digest`: the exact answers, iterated in the ASK's
 *  question order (never object/sorted-key order). Every question must appear
 *  exactly once — a skipped one as `[]`. */
export function answersDigest(
	questions: readonly AskQuestionLike[],
	answers: Readonly<Record<string, readonly string[]>> | null | undefined,
): string {
	if (
		answers === null ||
		typeof answers !== "object" ||
		Array.isArray(answers)
	) {
		throw new Error("bad answers map");
	}
	const ids = questions.map((question) => text(question.id, "question id"));
	const answerKeys = Object.keys(answers);
	if (
		answerKeys.length !== ids.length ||
		answerKeys.some((key) => !ids.includes(key))
	) {
		throw new Error("every question once");
	}
	const fields: string[] = ["lop-ask-answers-v1", String(ids.length)];
	for (const id of ids) {
		const cells = answers[id];
		if (!Array.isArray(cells)) throw new Error("bad answer list");
		fields.push(id, String(cells.length));
		for (const cell of cells) fields.push(text(cell, "answer"));
	}
	return digestFields(fields);
}

/** `answer_proof.images_digest`: question id, declared mime type, and SHA-256
 *  of each image's DECODED bytes, in the order sent. */
export function imagesDigest(
	images: readonly AskAnswerImage[] | null | undefined,
): string {
	if (images !== null && images !== undefined && !Array.isArray(images)) {
		throw new Error("bad image list");
	}
	const list = images || [];
	const fields: string[] = ["lop-ask-images-v1", String(list.length)];
	for (const image of list) {
		if (image === null || typeof image !== "object" || Array.isArray(image)) {
			throw new Error("bad image");
		}
		const data = text(image.data_b64, "image");
		if (!data) throw new Error("no image bytes");
		fields.push(
			text(image.question_id, "image question id"),
			text(image.mime_type, "image mime type"),
			sha256Hex(base64ToBytes(data)),
		);
	}
	return digestFields(fields);
}

export function askAnswerDigests(
	input: Omit<AskAnswerMessageInput, "sessionId" | "askId" | "challenge">,
): AskAnswerDigests {
	const declined = input.act === "decline";
	return {
		questions: questionsDigest(input.questions),
		// `answer_proof.message_for` signs `answers_digest([], {})` for a decline
		// (fields `["lop-ask-answers-v1", "0"]`), zeroing whatever its frame carries.
		answers: declined
			? answersDigest([], {})
			: answersDigest(input.questions, input.answers ?? {}),
		images: imagesDigest(declined ? null : (input.images ?? null)),
	};
}

/** `verify.py:ask_answer_message`: raw domain bytes then `lp` of each of
 *  session_id, ask_id, act, questions hex, answers hex, images hex, challenge. */
export function askAnswerMessageBytes(
	input: AskAnswerMessageInput,
): Uint8Array {
	const sessionId = text(input.sessionId, "session id");
	const askId = text(input.askId, "ask id");
	text(input.act, "act");
	const act: AskAnswerAct = input.act;
	const challenge = text(input.challenge, "challenge");
	if (
		challenge.length !== CHALLENGE_HEX_CHARS ||
		!CHALLENGE_HEX.test(challenge)
	) {
		throw new Error("refusing to sign a malformed ask challenge");
	}
	const digests = askAnswerDigests({
		act,
		questions: input.questions,
		answers: input.answers,
		images: input.images,
	});
	return concatBytes([
		encoder.encode(ASK_ANSWER_DOMAIN),
		lengthPrefix(sessionId),
		lengthPrefix(askId),
		lengthPrefix(act),
		lengthPrefix(digests.questions),
		lengthPrefix(digests.answers),
		lengthPrefix(digests.images),
		lengthPrefix(challenge),
	]);
}

function isUnusableKeyFailure(cause: unknown): boolean {
	return ["KEY_NOT_FOUND", "KEY_INVALIDATED", "HARDWARE_UNAVAILABLE"].includes(
		hardwareErrorCode(cause) ?? "",
	);
}

/** Sign one ask answer with this phone's existing hardware key. Never mints a
 *  key (`existingDevicePoint` only): a fresh key has no operator certificate,
 *  so minting one could only produce a refused proof. Throws
 *  `AuthorityNotReadyError` when local pairing authority is not ready. */
export async function signAskAnswerProof(
	input: AskAnswerMessageInput & {
		storage?: PairingStorage;
		hardware?: HardwareKeyAdapter;
		now?: () => number;
	},
): Promise<AskProofFields> {
	/* Build (and validate) the exact message BEFORE reading storage or touching
	 * the keystore, so a malformed challenge or partial answer map never spends
	 * a hardware signature. */
	const message = askAnswerMessageBytes(input);
	const storage = input.storage ?? (await defaultPairingStorage());
	const hardware = input.hardware ?? (await nativeHardwareKey());
	const record = await storage.read();
	if (record === null) throw new AuthorityNotReadyError("incomplete");

	let point: Uint8Array;
	try {
		point = await existingDevicePoint(hardware);
	} catch (cause) {
		throw new AuthorityNotReadyError("key-unavailable", { cause });
	}
	const evaluation = evaluateAuthority(
		record,
		point,
		(input.now ?? Date.now)(),
	);
	if (evaluation.kind !== "ready")
		throw new AuthorityNotReadyError(
			evaluation.reason ??
				(evaluation.kind === "pending" ? "pending" : "incomplete"),
		);
	if (!record.certificate || !record.operatorKeyId)
		throw new AuthorityNotReadyError("incomplete");

	let raw: Awaited<ReturnType<HardwareKeyAdapter["sign"]>>;
	try {
		raw = await hardware.sign(DEVICE_KEY_ALIAS, message);
	} catch (cause) {
		if (isUnusableKeyFailure(cause))
			throw new AuthorityNotReadyError("key-unavailable", { cause });
		throw cause;
	}
	return {
		operator_sig: bytesToHex(rawSignatureToDer(raw)),
		operator_key_id: record.operatorKeyId,
		operator_cert: record.certificate,
	};
}

export type AskPairingState = "paired" | "unpaired" | "key_lost";

/** Local, read-only pairing state for the ask forecast: no network calls and
 *  never creates a key. A stored certificate whose hardware key was evicted or
 *  invalidated is `key_lost` ("pair again"), never silently a new key. */
export async function readAskPairingState(input?: {
	storage?: PairingStorage;
	hardware?: HardwareKeyAdapter;
	now?: () => number;
}): Promise<AskPairingState> {
	let record: PairingRecord | null;
	try {
		const storage = input?.storage ?? (await defaultPairingStorage());
		record = await storage.read();
	} catch {
		return "unpaired";
	}
	if (record === null || record.pending || !record.certificate) {
		return "unpaired";
	}
	try {
		const hardware = input?.hardware ?? (await nativeHardwareKey());
		const point = await existingDevicePoint(hardware);
		const evaluation = evaluateAuthority(
			record,
			point,
			(input?.now ?? Date.now)(),
		);
		return evaluation.kind === "ready" ? "paired" : "unpaired";
	} catch {
		/* A certificate is on file, so a private key that cannot be read
		 * (evicted `KEY_NOT_FOUND`, invalidated `KEY_INVALIDATED`, or unavailable
		 * keystore) is `key_lost` — it cannot sign and must never be reported as
		 * `paired`. Never mint a replacement key here. */
		return "key_lost";
	}
}

/** Only `{available: true, version: 1}` speaks this proof contract. */
export function relaySupportsAskProof(
	capabilities: Capabilities | null | undefined,
): boolean {
	const block = capabilities?.ask_answer_proof;
	return block?.available === true && block.version === 1;
}

export interface AskProofMode {
	counts: boolean;
	reason: string;
}

/** Pre-send forecast: whether a proof from this phone would count on the
 *  computer that owns this ask. `askProof` must be THIS ask's own row/projection
 *  block — never another session's (a proof never crosses the mesh). */
export function askProofForecast(input: {
	capabilities: Capabilities | null | undefined;
	askProof: { counts?: unknown; reason?: unknown } | null | undefined;
	pairing: AskPairingState;
}): AskProofMode {
	if (!relaySupportsAskProof(input.capabilities)) {
		return { counts: false, reason: "relay_unsupported" };
	}
	const block = input.askProof;
	if (block === null || block === undefined || typeof block !== "object") {
		return { counts: false, reason: "runtime_unsupported" };
	}
	if (block.counts !== true) {
		const reason =
			typeof block.reason === "string" && block.reason
				? block.reason
				: "not_counted";
		return { counts: false, reason };
	}
	if (input.pairing === "key_lost")
		return { counts: false, reason: "key_lost" };
	if (input.pairing !== "paired") return { counts: false, reason: "unpaired" };
	return { counts: true, reason: "ok" };
}

export interface AskAnswerReplyLike {
	ok?: boolean;
	detail?: string;
	answer_proof?: {
		counted?: boolean;
		surface?: string;
		reason?: string;
	} | null;
}

export interface AskAnswerSenders {
	requestChallenge: (
		sessionId: string,
		input: { action: "answer"; request_id: string },
	) => Promise<{ challenge: string }>;
	sign: (input: AskAnswerMessageInput) => Promise<AskProofFields>;
	sendPlain: (
		sessionId: string,
		command: Record<string, unknown>,
	) => Promise<AskAnswerReplyLike>;
	sendWithProof: (
		sessionId: string,
		command: Record<string, unknown> & AskProofFields,
	) => Promise<AskAnswerReplyLike>;
	/** Injected by tests so retry waits settle without real timers. */
	delay?: (ms: number) => Promise<void>;
}

export interface DeliverAskAnswerInput {
	sessionId: string;
	askId: string;
	act: AskAnswerAct;
	/** The EXACT command body sent plain or with proof fields added. */
	command: Record<string, unknown>;
	questions: readonly AskQuestionLike[];
	answers?: Readonly<Record<string, readonly string[]>> | null;
	images?: readonly AskAnswerImage[] | null;
	mode: AskProofMode;
	senders: AskAnswerSenders;
	onWaking?: () => void;
	maxChallengeAttempts?: number;
	retryDelayMs?: number;
}

export interface AskAnswerOutcome {
	counted: boolean;
	reason: string;
}

export interface DeliveredAskAnswer {
	reply: AskAnswerReplyLike;
	counted: boolean;
	reason: string;
	signed: boolean;
}

function defaultDelay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableWake(failure: unknown): boolean {
	// `relayErrorFromResponse` carries the body's boolean `retryable` onto
	// `RelayError.retryable` (`daemon.py` `_wake_to_sign` 503 body).
	return (
		isRelayError(failure) &&
		failure.status === 503 &&
		failure.code === "session_not_running" &&
		failure.retryable === true
	);
}

function isAskRefusal(failure: unknown): boolean {
	// ONLY 409 + `ask_not_answerable` is the queue's real refusal. A plain 409
	// (`session not connected`, no code) is a proof-step failure and MUST fall
	// back to the plain send so the answer is never blocked.
	return (
		isRelayError(failure) &&
		failure.status === 409 &&
		failure.code === "ask_not_answerable"
	);
}

function challengeFailureReason(failure: unknown): string {
	if (isRelayError(failure) && failure.code === "session_not_running") {
		return "session_not_running";
	}
	return "proof_unavailable";
}

async function requestChallengeBounded(
	input: DeliverAskAnswerInput,
): Promise<string> {
	const { senders } = input;
	const attempts = Math.max(
		1,
		input.maxChallengeAttempts ?? ASK_CHALLENGE_ATTEMPTS,
	);
	const retryDelayMs = input.retryDelayMs ?? ASK_CHALLENGE_RETRY_MS;
	const delay = senders.delay ?? defaultDelay;
	for (let attempt = 1; ; attempt += 1) {
		try {
			const reply = await senders.requestChallenge(input.sessionId, {
				action: ASK_ANSWER_CHALLENGE_ACTION,
				request_id: input.askId,
			});
			if (!reply || typeof reply.challenge !== "string" || !reply.challenge) {
				throw new Error("the session sent no challenge");
			}
			return reply.challenge;
		} catch (failure) {
			if (!isRetryableWake(failure) || attempt >= attempts) throw failure;
			input.onWaking?.();
			await delay(retryDelayMs * 2 ** (attempt - 1));
		}
	}
}

function finish(
	reply: AskAnswerReplyLike,
	fallbackReason: string,
	signed: boolean,
): DeliveredAskAnswer {
	const proof = reply?.answer_proof;
	if (proof && typeof proof === "object") {
		if (proof.counted === true) {
			return { reply, counted: true, reason: "ok", signed };
		}
		const wireReason = typeof proof.reason === "string" ? proof.reason : "";
		/* The reply states what was recorded; when it only says `unsigned` (or
		 * nothing), the local reason why this answer went plain is more specific. */
		const reason =
			(!wireReason || wireReason === "unsigned") &&
			fallbackReason &&
			fallbackReason !== "ok"
				? fallbackReason
				: wireReason || fallbackReason || "unsigned";
		return { reply, counted: false, reason, signed };
	}
	return {
		reply,
		counted: false,
		reason:
			fallbackReason && fallbackReason !== "ok"
				? fallbackReason
				: "runtime_unsupported",
		signed,
	};
}

/**
 * Send one ask answer, signing it only when a proof would count here.
 *
 * THE ORDER IS THE CONTRACT (`docs/mobile.md`, web `deliverAskAnswer`):
 *  1. `mode.counts === false`: no challenge; the plain answer goes out once.
 *  2. Countable: request `action: "answer"` challenge (retrying ONLY `503`
 *     `session_not_running` with `retryable: true` on the challenge), sign the
 *     runtime's exact bytes, send once with `operator_sig`/`_key_id`/`_cert`.
 *  3. Challenge/sign failure falls back to ONE plain send — EXCEPT `409`
 *     `ask_not_answerable`, which is rethrown with ZERO command sends.
 *  4. Once `sendPlain` or `sendWithProof` has been called, its result or error
 *     propagates directly: an answer command is NEVER retried or re-sent plain.
 */
export async function deliverAskAnswer(
	input: DeliverAskAnswerInput,
): Promise<DeliveredAskAnswer> {
	const { senders } = input;
	if (!input.mode.counts) {
		const reply = await senders.sendPlain(input.sessionId, input.command);
		return finish(reply, input.mode.reason, false);
	}

	let challenge: string;
	try {
		challenge = await requestChallengeBounded(input);
	} catch (failure) {
		if (isAskRefusal(failure)) throw failure;
		const reply = await senders.sendPlain(input.sessionId, input.command);
		return finish(reply, challengeFailureReason(failure), false);
	}

	let proof: AskProofFields;
	try {
		proof = await senders.sign({
			sessionId: input.sessionId,
			askId: input.askId,
			act: input.act,
			questions: input.questions,
			answers: input.answers ?? null,
			images: input.images ?? null,
			challenge,
		});
	} catch (failure) {
		const fallback =
			failure instanceof AuthorityNotReadyError
				? failure.reason === "key-unavailable" ||
					failure.reason === "key-mismatch"
					? "key_lost"
					: failure.reason === "incomplete"
						? "unpaired"
						: "proof_unavailable"
				: "proof_unavailable";
		const reply = await senders.sendPlain(input.sessionId, input.command);
		return finish(reply, fallback, false);
	}

	const reply = await senders.sendWithProof(input.sessionId, {
		...input.command,
		...proof,
	});
	return finish(reply, "ok", true);
}

/** Which outcome sentence an uncounted answer gets. Only pairing remedies get
 *  their own line; every other cause shares the plain "did not count" note. */
export function askProofOutcomeKind(
	reason: string,
): "pair_remedy" | "not_counted" {
	return reason === "unpaired" || reason === "key_lost"
		? "pair_remedy"
		: "not_counted";
}
