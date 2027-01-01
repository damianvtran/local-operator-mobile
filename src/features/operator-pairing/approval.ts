import type { NoParamKey } from "@/i18n";
import { type CommandBody, isRelayError, type RelayEndpoints } from "@/relay";
import {
	type AuthorityReason,
	applyPairingStatus,
	evaluateAuthority,
	type PairingRecord,
} from "./authority";
import {
	bytesToHex,
	CHALLENGE_HEX_CHARS,
	DEVICE_KEY_ALIAS,
	deviceIdFor,
	encodePoint,
	rawSignatureToDer,
	signedMessageBytes,
	type uncompressedPoint,
} from "./crypto";
import {
	existingDevicePoint,
	type HardwareKeyAdapter,
	hardwareErrorCode,
	nativeHardwareKey,
} from "./hardware";
import { rekeyAfterRevocation } from "./pair-flow";
import {
	defaultPairingStorage,
	defaultPendingPairStorage,
	type PairingStorage,
	type PendingPairStorage,
} from "./storage";

const CHALLENGE_HEX = /^[0-9a-f]{64}$/i;

export const OPERATOR_AUTHORITY_REQUIRED_CODE = "operator_authority_required";
export const OPERATOR_AUTHORITY_UNCONFIGURED_CODE =
	"operator_authority_unconfigured";
export const OPERATOR_DEVICE_REVOKED_CODE = "operator_device_revoked";
export const OPERATOR_DEVICE_UNCONFIRMED_CODE = "operator_device_unconfirmed";

export const AUTHORITY_REFUSAL_CODES = [
	OPERATOR_AUTHORITY_REQUIRED_CODE,
	OPERATOR_AUTHORITY_UNCONFIGURED_CODE,
] as const;

export function isAuthorityRefusal(failure: unknown): boolean {
	return (
		isRelayError(failure) &&
		failure.code !== undefined &&
		(AUTHORITY_REFUSAL_CODES as readonly string[]).includes(failure.code)
	);
}

/** A plain refusal that THIS phone's signature can remedy. An unconfigured host
 * has no usable anchor (`verify.py` refuses every signature when `operator_spki`
 * is None), so spending a challenge and a hardware signature on
 * `operator_authority_unconfigured` can only fail a second time. */
export function isSigningAuthorityRefusal(failure: unknown): boolean {
	return (
		isRelayError(failure) && failure.code === OPERATOR_AUTHORITY_REQUIRED_CODE
	);
}

export function isOperatorDeviceRevoked(failure: unknown): boolean {
	return isRelayError(failure) && failure.code === OPERATOR_DEVICE_REVOKED_CODE;
}

export function isOperatorDeviceUnconfirmed(failure: unknown): boolean {
	return (
		isRelayError(failure) && failure.code === OPERATOR_DEVICE_UNCONFIRMED_CODE
	);
}

export interface ApprovalFailurePlan {
	/** Localized key for a phone-side state; omit to show the relay's own sentence. */
	copyKey?: NoParamKey;
	/** Whether the card's Pair remedy applies (`operator_device_unconfirmed` and
	 * `operator_authority_unconfigured` explicitly forbid a re-pair prompt). */
	pairRemedy: boolean;
}

type NotReadyReason = AuthorityNotReadyError["reason"];

/* Keyed exhaustively by reason so a new AuthorityNotReadyError reason fails
 * typecheck until its remedy is chosen explicitly. Only reasons that re-pairing
 * actually resolves get `pairRemedy: true`:
 * - incomplete / certificate: missing or mismatched saved proof -> fresh pairing
 *   writes a complete matching record (`completePairing` overwrites it).
 * - expired / scope: re-filing for the SAME hardware key gets a new 90-day cert
 *   with `devices.DEVICE_SCOPES` (`loosen`, `approve`), whereas Check Status
 *   re-reads the very same stored expired/scope-limited certificate.
 * - key-mismatch / key-unavailable: key lost, invalidated or rotated -> pairing
 *   claims/creates the current hardware key and binds a cert to it.
 * Pairing CANNOT fix `authority` (the host's `authority_ready` flag is false
 * regardless of certificates), `not-yet-valid` (phone clock behind computer's
 * `issued_at` — a re-minted cert is dated by that same computer clock), or
 * `pending` (a pairing request already awaits the computer's confirmation). */
const NOT_READY_PLAN: Record<NotReadyReason, ApprovalFailurePlan> = {
	incomplete: {
		copyKey: "mobile.operator_pairing.approval_not_ready",
		pairRemedy: true,
	},
	certificate: {
		copyKey: "mobile.operator_pairing.approval_not_ready",
		pairRemedy: true,
	},
	expired: {
		copyKey: "mobile.operator_pairing.approval_expired",
		pairRemedy: true,
	},
	scope: {
		copyKey: "mobile.operator_pairing.approval_scope",
		pairRemedy: true,
	},
	"key-mismatch": {
		copyKey: "mobile.operator_pairing.approval_key_unavailable",
		pairRemedy: true,
	},
	"key-unavailable": {
		copyKey: "mobile.operator_pairing.approval_key_unavailable",
		pairRemedy: true,
	},
	authority: {
		copyKey: "mobile.operator_pairing.approval_authority_off",
		pairRemedy: false,
	},
	"not-yet-valid": {
		copyKey: "mobile.operator_pairing.approval_not_yet_valid",
		pairRemedy: false,
	},
	pending: {
		copyKey: "mobile.operator_pairing.approval_pending",
		pairRemedy: false,
	},
};

/** Pure presentation decision for `useComposer.answerApproval`, kept outside
 * the hook because the RN renderer is not loadable in the Node test runner. */
/* Fallback for an unrecognized reason: never offer Pair on an unmapped failure. */
const UNKNOWN_NOT_READY_PLAN: ApprovalFailurePlan = Object.freeze({
	pairRemedy: false,
});

export function planApprovalFailure(failure: unknown): ApprovalFailurePlan {
	if (failure instanceof AuthorityNotReadyError) {
		/* Own-property lookup only: indexing a plain object with a prototype key
		 * like "toString" would otherwise return Object.prototype.toString, whose
		 * truthy function value bypasses `?? fallback` and carries no pairRemedy. */
		const known = Object.hasOwn(NOT_READY_PLAN, failure.reason)
			? NOT_READY_PLAN[failure.reason]
			: undefined;
		return known ?? UNKNOWN_NOT_READY_PLAN;
	}
	if (isOperatorDeviceRevoked(failure))
		return { copyKey: "mobile.operator_pairing.revoked", pairRemedy: true };
	if (isOperatorDeviceUnconfirmed(failure))
		return {
			copyKey: "mobile.operator_pairing.device_unconfirmed",
			pairRemedy: false,
		};
	if (isSigningAuthorityRefusal(failure))
		return {
			copyKey: "mobile.operator_pairing.approval_refused_signature",
			pairRemedy: true,
		};
	return { pairRemedy: false };
}

function isUnusableKeyFailure(cause: unknown): boolean {
	return ["KEY_NOT_FOUND", "KEY_INVALIDATED", "HARDWARE_UNAVAILABLE"].includes(
		hardwareErrorCode(cause) ?? "",
	);
}

export class AuthorityNotReadyError extends Error {
	override readonly name = "AuthorityNotReadyError";
	constructor(
		readonly reason: AuthorityReason | "pending" | "key-unavailable",
		options?: ErrorOptions,
	) {
		super(`operator approval authority is not ready: ${reason}`, options);
	}
}

export interface OperatorProofFields {
	operator_sig: string;
	operator_key_id: string;
	operator_cert: string;
}

type DeviceBytes = ReturnType<typeof uncompressedPoint>;

/** Sign one fresh approve challenge with the original, unhashed message bytes.
 * Every retry calls this again with a new challenge; no proof is cached here. */
interface DeviceSignerSession {
	hardware: HardwareKeyAdapter;
	operatorKeyId: string;
	certificate: string;
}

interface CertificateRecovery {
	status: RelayEndpoints["pairingStatus"];
	persist?: () => Promise<void>;
}

/** Shared readiness + certificate checks so `approve` and `location` proofs use
 *  the exact same hardware key, certificate and DER signature encoding. */
async function prepareDeviceSigner(input: {
	recovery?: CertificateRecovery;
	sessionId: string;
	requestId: string;
	challenge: string;
	storage?: PairingStorage;
	hardware?: HardwareKeyAdapter;
	now?: () => number;
}): Promise<DeviceSignerSession> {
	if (
		!input.sessionId ||
		!input.requestId ||
		!CHALLENGE_HEX.test(input.challenge) ||
		input.challenge.length !== CHALLENGE_HEX_CHARS
	)
		throw new Error(
			"refusing to sign an unbound or malformed approval challenge",
		);
	const storage = input.storage ?? (await defaultPairingStorage());
	const hardware = input.hardware ?? (await nativeHardwareKey());
	const saved = await storage.read();
	if (!saved && !input.recovery) throw new AuthorityNotReadyError("incomplete");
	let point: DeviceBytes;
	try {
		point = await existingDevicePoint(hardware);
	} catch (cause) {
		throw new AuthorityNotReadyError(saved ? "key-unavailable" : "incomplete", {
			cause,
		});
	}
	const now = input.now ?? Date.now;
	let record = saved;
	let evaluation = record ? evaluateAuthority(record, point, now()) : null;
	// A phone can miss certificate delivery or lose its public metadata while
	// the same hardware key remains admitted. Do not claim, replace a key,
	// or override pending, wrong-key, expired, or out-of-scope decisions.
	if (
		input.recovery &&
		(!record ||
			evaluation?.reason === "incomplete" ||
			evaluation?.reason === "certificate")
	) {
		const deviceId = deviceIdFor(point);
		const status = await input.recovery.status(deviceId);
		if (!status.paired) throw new AuthorityNotReadyError("incomplete");
		if (!status.scope?.includes("approve"))
			throw new AuthorityNotReadyError("scope");
		if (status.authority_ready !== true)
			throw new AuthorityNotReadyError("authority");
		if (saved?.operatorKeyId && saved.operatorKeyId !== status.operator_key_id)
			throw new AuthorityNotReadyError("certificate");
		const base =
			saved ??
			({
				version: 1,
				deviceId,
				spki: encodePoint(point),
				pending: true,
				deadline: 0,
			} satisfies PairingRecord);
		let restored: PairingRecord;
		try {
			restored = applyPairingStatus(base, status, point);
		} catch (cause) {
			throw new AuthorityNotReadyError("certificate", { cause });
		}
		record = restored;
		evaluation = evaluateAuthority(restored, point, now());
		// Status is public metadata, not proof of admission. Cache only after
		// signed acceptance and leave any newer local pairing untouched.
		input.recovery.persist = async () => {
			if (JSON.stringify(await storage.read()) === JSON.stringify(saved))
				await storage.write(restored);
		};
	}
	if (!record || !evaluation) throw new AuthorityNotReadyError("incomplete");
	if (evaluation.kind !== "ready")
		throw new AuthorityNotReadyError(
			evaluation.reason ??
				(evaluation.kind === "pending" ? "pending" : "incomplete"),
		);
	if (!record.certificate || !record.operatorKeyId)
		throw new AuthorityNotReadyError("incomplete");
	return {
		hardware,
		operatorKeyId: record.operatorKeyId,
		certificate: record.certificate,
	};
}

async function signPreparedBytes(
	prepared: DeviceSignerSession,
	bytes: Uint8Array,
): Promise<OperatorProofFields> {
	let raw: Awaited<ReturnType<HardwareKeyAdapter["sign"]>>;
	try {
		raw = await prepared.hardware.sign(DEVICE_KEY_ALIAS, bytes);
	} catch (cause) {
		// Hardware eviction/invalidation between getPublicKey and sign is the same
		// operator remedy as a lost key: pair again, never a raw native error code.
		if (isUnusableKeyFailure(cause))
			throw new AuthorityNotReadyError("key-unavailable", { cause });
		throw cause;
	}
	return {
		operator_sig: bytesToHex(rawSignatureToDer(raw)),
		operator_key_id: prepared.operatorKeyId,
		operator_cert: prepared.certificate,
	};
}

export async function signApprovalProof(input: {
	recovery?: CertificateRecovery;
	sessionId: string;
	requestId: string;
	challenge: string;
	storage?: PairingStorage;
	hardware?: HardwareKeyAdapter;
	now?: () => number;
}): Promise<OperatorProofFields> {
	const prepared = await prepareDeviceSigner(input);
	return signPreparedBytes(
		prepared,
		signedMessageBytes({
			action: "approve",
			sessionId: input.sessionId,
			requestId: input.requestId,
			challenge: input.challenge,
		}),
	);
}

/** Sign one fresh single-use `location` challenge over the exact
 *  `locationDigestHex` of the coordinates about to be sent. Raw unhashed bytes
 *  go straight to the Secure Enclave (it hashes internally for ECDSA). */
export async function signLocationProof(input: {
	sessionId: string;
	requestId: string;
	challenge: string;
	locationDigest: string;
	storage?: PairingStorage;
	hardware?: HardwareKeyAdapter;
	now?: () => number;
}): Promise<OperatorProofFields> {
	const prepared = await prepareDeviceSigner(input);
	return signPreparedBytes(
		prepared,
		signedMessageBytes({
			action: "location",
			sessionId: input.sessionId,
			requestId: input.requestId,
			challenge: input.challenge,
			extraDigestHex: input.locationDigest,
		}),
	);
}

export type ApprovalEndpoints = Pick<
	RelayEndpoints,
	"command" | "operatorChallenge"
> &
	Partial<Pick<RelayEndpoints, "pairingStatus">>;

export interface LocalApprovalAuthoritySnapshot {
	/** Whether `evaluateAuthority` reports `ready` for this phone's current key. */
	ready: boolean;
	/** Serialized stored record, or `null` when absent/corrupt. Distinguishes a
	 * fresh certificate written by re-pairing from an already-ready record that
	 * did not change during the `/pair` visit. */
	fingerprint: string | null;
}

/** Read-only local readiness for signing approvals. Reads only the existing
 * hardware key (never mints one) and calls no network endpoint, so returning
 * from `/pair` can verify whether pairing actually resolved authority without
 * side effects. Storage or keychain failures report `ready: false`. */
export async function readLocalApprovalAuthority(input?: {
	storage?: PairingStorage;
	hardware?: HardwareKeyAdapter;
	now?: () => number;
}): Promise<LocalApprovalAuthoritySnapshot> {
	try {
		const storage = input?.storage ?? (await defaultPairingStorage());
		const record = await storage.read();
		if (record === null) return { ready: false, fingerprint: null };
		const fingerprint = JSON.stringify(record);
		const hardware = input?.hardware ?? (await nativeHardwareKey());
		const point = await existingDevicePoint(hardware);
		const evaluation = evaluateAuthority(
			record,
			point,
			(input?.now ?? Date.now)(),
		);
		return { ready: evaluation.kind === "ready", fingerprint };
	} catch {
		return { ready: false, fingerprint: null };
	}
}

/**
 * Preserve the relay's ordinary approval path, and answer only its typed
 * authority refusal with this phone's proof. Deny never challenges or signs.
 * There is deliberately no retry loop: an ambiguous signed POST returns to the
 * operator, who reviews the still-pending request and taps Approve again.
 */
export async function submitApprovalAnswer(input: {
	endpoints: ApprovalEndpoints;
	sessionId: string;
	requestId: string;
	approved: boolean;
	remember: boolean;
	storage?: PairingStorage;
	pendingStorage?: PendingPairStorage;
	hardware?: HardwareKeyAdapter;
	now?: () => number;
	signProof?: typeof signApprovalProof;
}): Promise<unknown> {
	const plain = {
		op: "approval_answer",
		request_id: input.requestId,
		approved: input.approved,
		remember: input.remember,
	} as const;
	if (!input.approved) return input.endpoints.command(input.sessionId, plain);

	try {
		return await input.endpoints.command(input.sessionId, plain);
	} catch (failure) {
		if (!isSigningAuthorityRefusal(failure)) throw failure;
	}

	const challenge = await input.endpoints.operatorChallenge(input.sessionId, {
		action: "approve",
		request_id: input.requestId,
	});
	if (
		challenge.session_id !== input.sessionId ||
		challenge.action !== "approve" ||
		challenge.request_id !== input.requestId
	)
		throw new Error("operator challenge response names a different binding");

	const signProof = input.signProof ?? signApprovalProof;
	const recovery: CertificateRecovery | undefined = input.endpoints
		.pairingStatus
		? { status: input.endpoints.pairingStatus.bind(input.endpoints) }
		: undefined;
	const proof = await signProof({
		sessionId: input.sessionId,
		requestId: input.requestId,
		challenge: challenge.challenge,
		storage: input.storage,
		hardware: input.hardware,
		now: input.now,
		recovery,
	});
	const body: CommandBody & OperatorProofFields = { ...plain, ...proof };
	try {
		const ack = await input.endpoints.command(input.sessionId, body);
		if (recovery?.persist && ack.ok && !ack.refused) {
			try {
				await recovery.persist();
			} catch {
				/* Never retry an accepted decision for a cache failure. */
			}
		}
		return ack;
	} catch (failure) {
		if (isOperatorDeviceRevoked(failure)) {
			// The relay's `_device_refusal` says the anchor or local list removed
			// this phone. Its old certificate/key record cannot be reused on the
			// same device id (`require_filing_shape` refuses a revoked id), so
			// rekey now; rethrow the typed relay refusal so the UI keys on its
			// code rather than a cleanup error.
			try {
				await rekeyAfterRevocation({
					hardware: input.hardware ?? (await nativeHardwareKey()),
					storage: input.storage ?? (await defaultPairingStorage()),
					pendingStorage:
						input.pendingStorage ?? (await defaultPendingPairStorage()),
				});
			} catch {
				/* Stale metadata was cleared first; surface the relay refusal. */
			}
		}
		throw failure;
	}
}
