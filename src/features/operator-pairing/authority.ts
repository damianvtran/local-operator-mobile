import {
	base64UrlDecode,
	deviceIdFor,
	parseDeviceCertificate,
	samePoint,
} from "./crypto";

const OPERATOR_KEY_ID = /^[0-9a-f]{32}$/i;

/** Public pairing metadata only. The private key never enters this record. */
export interface PairingRecord {
	version: 1;
	deviceId: string;
	/** Uncompressed P-256 point, base64url. */
	spki: string;
	pending: boolean;
	/** Epoch milliseconds after which automatic polling stops. */
	deadline: number;
	certificate?: string;
	operatorKeyId?: string;
	scope?: string[];
	exp?: number;
	name?: string;
	authorityReady?: boolean;
}

export interface PairingStatusValue {
	paired: boolean;
	device_id: string;
	certificate?: string;
	operator_key_id?: string;
	scope?: string[];
	exp?: number;
	name?: string;
	authority_ready?: boolean;
}

export type AuthorityKind =
	| "pending"
	| "ready"
	| "authority-not-ready"
	| "invalid";
export type AuthorityReason =
	| "key-mismatch"
	| "incomplete"
	| "certificate"
	| "expired"
	| "not-yet-valid"
	| "scope"
	| "authority";

export interface AuthorityEvaluation {
	kind: AuthorityKind;
	reason?: AuthorityReason;
}

export class PairingMismatchError extends Error {
	override readonly name = "PairingMismatchError";
}

/** Ready is a local fencing decision, not a claim that the runtime accepted a
 * signature. The runtime remains the final certificate and signature verifier. */
export function evaluateAuthority(
	record: PairingRecord,
	publicPoint: Uint8Array,
	nowMs: number,
): AuthorityEvaluation {
	let storedPoint: Uint8Array;
	try {
		storedPoint = base64UrlDecode(record.spki);
	} catch {
		return { kind: "invalid", reason: "key-mismatch" };
	}
	if (
		deviceIdFor(publicPoint) !== record.deviceId.toLowerCase() ||
		!samePoint(storedPoint, publicPoint)
	)
		return { kind: "invalid", reason: "key-mismatch" };
	if (record.pending) return { kind: "pending" };
	if (!record.certificate || !record.operatorKeyId)
		return { kind: "invalid", reason: "incomplete" };

	let certificate: ReturnType<typeof parseDeviceCertificate>;
	try {
		certificate = parseDeviceCertificate(record.certificate);
	} catch {
		return { kind: "invalid", reason: "certificate" };
	}
	if (
		certificate.deviceId !== record.deviceId.toLowerCase() ||
		!samePoint(certificate.point, publicPoint) ||
		(record.exp !== undefined && record.exp !== certificate.notAfter)
	)
		return { kind: "invalid", reason: "certificate" };
	const nowS = Math.floor(nowMs / 1000);
	/* verify_device_cert refuses BOTH directions (`now < issued_at` as well as
	 * `now > not_after`): a certificate dated in the future is refused by the
	 * runtime even with a valid operator signature, so local Ready must not
	 * promise otherwise and send a signature that is certain to fail. */
	if (certificate.issuedAt > nowS)
		return { kind: "authority-not-ready", reason: "not-yet-valid" };
	if (certificate.notAfter <= nowS)
		return { kind: "authority-not-ready", reason: "expired" };
	if (record.scope !== undefined && !record.scope.includes("approve"))
		return { kind: "authority-not-ready", reason: "scope" };
	if (record.authorityReady === false)
		return { kind: "authority-not-ready", reason: "authority" };
	return { kind: "ready" };
}

/** Merge only a status for the same derived key. Structural mismatches leave the
 * previous record untouched; expiry, scope and machine readiness are stored and
 * evaluated separately so Check Status can recover without claiming again. */
export function applyPairingStatus(
	current: PairingRecord,
	status: PairingStatusValue,
	publicPoint: Uint8Array,
): PairingRecord {
	if (status.device_id.toLowerCase() !== current.deviceId.toLowerCase())
		throw new PairingMismatchError("pairing status names a different device");
	if (!status.paired) {
		if (current.pending) return current;
		return { ...current, authorityReady: false };
	}
	if (!status.certificate || !status.operator_key_id)
		throw new PairingMismatchError("paired status omitted its proof material");
	if (!OPERATOR_KEY_ID.test(status.operator_key_id))
		throw new PairingMismatchError(
			"paired status returned an invalid operator key id",
		);

	let certificate: ReturnType<typeof parseDeviceCertificate>;
	try {
		certificate = parseDeviceCertificate(status.certificate);
	} catch (cause) {
		throw new PairingMismatchError(
			"paired status returned an invalid certificate",
			{
				cause,
			},
		);
	}
	if (
		certificate.deviceId !== current.deviceId.toLowerCase() ||
		!samePoint(certificate.point, publicPoint) ||
		(status.exp !== undefined && status.exp !== certificate.notAfter)
	)
		throw new PairingMismatchError(
			"certificate does not match this phone's key",
		);

	return {
		...current,
		pending: false,
		certificate: status.certificate,
		operatorKeyId: status.operator_key_id,
		scope: status.scope,
		exp: certificate.notAfter,
		name: status.name ?? current.name,
		authorityReady: status.authority_ready !== false,
	};
}
