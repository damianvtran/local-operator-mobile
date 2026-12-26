import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";

/** Protocol constants mirrored from local_operator/operator/verify.py. */
const DOMAIN = "lop-operator-v1\u0000";
const DEVICE_CERT_DOMAIN = "lop-operator-device-v1\u0000";
const BASE64URL = /^[A-Za-z0-9_-]*$/;
const HEX_32 = /^[0-9a-f]{32}$/i;
const HEX = /^[0-9a-f]*$/i;

export const CHALLENGE_HEX_CHARS = 64;
export const DEVICE_KEY_ALIAS = "lop.mobile.operator-device";

export type OperatorAction = "approve" | "loosen" | "location";

export interface SignedMessageInput {
	action: OperatorAction;
	sessionId: string;
	requestId: string;
	challenge: string;
	/** Required 64-char lowercase hex location digest for `action: "location"`,
	 * and forbidden for every other action so an approval frame can never carry
	 * (or be confused with) a coordinate-bound digest. */
	extraDigestHex?: string;
}

export interface DeviceCertificate {
	deviceId: string;
	point: Uint8Array;
	label: string;
	issuedAt: number;
	notAfter: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function concat(parts: readonly Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

/** Four-byte big-endian length followed by UTF-8, exactly verify.py's _lp. */
export function lengthPrefix(value: string): Uint8Array {
	const raw = encoder.encode(value);
	const out = new Uint8Array(4 + raw.length);
	new DataView(out.buffer).setUint32(0, raw.length, false);
	out.set(raw, 4);
	return out;
}

/**
 * The runtime binds action, session, request and single-use challenge into one
 * domain-separated message. Hardware signs these original bytes and hashes them
 * itself; pre-hashing here would produce a signature the runtime rejects.
 */
const LOCATION_DIGEST_HEX = /^[0-9a-f]{64}$/;

export function signedMessageBytes(input: SignedMessageInput): Uint8Array {
	const parts = [
		encoder.encode(DOMAIN),
		lengthPrefix(input.action),
		lengthPrefix(input.sessionId),
		lengthPrefix(input.requestId),
		lengthPrefix(input.challenge),
	];
	if (input.action === "location") {
		if (
			input.extraDigestHex === undefined ||
			!LOCATION_DIGEST_HEX.test(input.extraDigestHex)
		)
			throw new Error(
				"location signature requires a 64-character lowercase hex location digest",
			);
		parts.push(lengthPrefix(input.extraDigestHex));
	} else if (input.extraDigestHex !== undefined) {
		throw new Error("extraDigestHex is only valid for action 'location'");
	}
	return concat(parts);
}

/** Half-away-from-zero integer rounding (`h_int` in LOP's `location_digest`).
 *  Never use banker's rounding here: Python's `round` is banker's, and one
 *  half-unit divergence on a negative coordinate breaks cross-language proof. */
export function halfAwayFromZeroInt(value: number): number {
	return value >= 0 ? Math.floor(value + 0.5) : -Math.floor(-value + 0.5);
}

export interface LocationDigestInput {
	lat: number;
	lng: number;
	accuracyM: number;
	recordedAtMs: number;
	nonce: string;
}

/**
 * SHA-256 hex of the canonical all-integer JSON `{"am","la","ln","nonce","rm"}`.
 *
 * Only integers and the lowercase hex nonce are serialized so Python's
 * `json.dumps(..., sort_keys=True, separators=(",", ":"))` and JavaScript emit
 * byte-identical UTF-8 regardless of float formatting (`25.0` vs `25`).
 * Pure (only `@noble/hashes` + TextEncoder): safe to import in Node/vitest.
 */
export function locationDigestHex(input: LocationDigestInput): string {
	if (
		!Number.isFinite(input.lat) ||
		!Number.isFinite(input.lng) ||
		!Number.isFinite(input.accuracyM) ||
		!Number.isFinite(input.recordedAtMs)
	)
		throw new Error("location digest inputs must be finite numbers");
	const am = halfAwayFromZeroInt(input.accuracyM * 10);
	const la = halfAwayFromZeroInt(input.lat * 1e7);
	const ln = halfAwayFromZeroInt(input.lng * 1e7);
	const rm = Math.trunc(input.recordedAtMs);
	const canonical =
		`{"am":${am},"la":${la},"ln":${ln},` +
		`"nonce":${JSON.stringify(input.nonce)},"rm":${rm}}`;
	return bytesToHex(sha256(encoder.encode(canonical)));
}

export function bytesToHex(bytes: Uint8Array): string {
	let out = "";
	for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
	return out;
}

export function hexToBytes(hex: string): Uint8Array {
	if (hex.length % 2 !== 0 || !HEX.test(hex))
		throw new Error("expected an even-length hex string");
	const out = new Uint8Array(hex.length / 2);
	for (let index = 0; index < out.length; index += 1)
		out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
	return out;
}

/** Unpadded base64url without Buffer or btoa, neither of which is portable to Hermes. */
export function base64UrlEncode(bytes: Uint8Array): string {
	const alphabet =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	let out = "";
	for (let index = 0; index < bytes.length; index += 3) {
		const a = bytes[index] ?? 0;
		const b = bytes[index + 1];
		const c = bytes[index + 2];
		const value = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
		out += alphabet[(value >>> 18) & 63];
		out += alphabet[(value >>> 12) & 63];
		if (b !== undefined) out += alphabet[(value >>> 6) & 63];
		if (c !== undefined) out += alphabet[value & 63];
	}
	return out;
}

export function base64UrlDecode(text: string): Uint8Array {
	if (!BASE64URL.test(text) || text.length % 4 === 1)
		throw new Error("invalid base64url");
	const alphabet =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	const out: number[] = [];
	let accumulator = 0;
	let bits = 0;
	for (const character of text) {
		accumulator = (accumulator << 6) | alphabet.indexOf(character);
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out.push((accumulator >>> bits) & 0xff);
		}
	}
	// Non-zero unused bits are a second, non-canonical encoding of the same bytes.
	if (bits > 0 && (accumulator & ((1 << bits) - 1)) !== 0)
		throw new Error("non-canonical base64url");
	return Uint8Array.from(out);
}

/** Hardware returns a compressed point; the relay accepts only uncompressed P-256. */
export function uncompressedPoint(publicKey: Uint8Array): Uint8Array {
	const point = p256.Point.fromBytes(publicKey).toBytes(false);
	if (point.length !== 65 || point[0] !== 4)
		throw new Error("hardware did not return a P-256 point");
	return point;
}

export function encodePoint(point: Uint8Array): string {
	const uncompressed = uncompressedPoint(point);
	return base64UrlEncode(uncompressed);
}

/** A device id is derived from its public point, never chosen by the phone. */
export function deviceIdFor(point: Uint8Array): string {
	return bytesToHex(sha256(uncompressedPoint(point))).slice(0, 32);
}

function derInteger(raw: Uint8Array): Uint8Array {
	let start = 0;
	while (start < raw.length - 1 && raw[start] === 0) start += 1;
	const trimmed = raw.subarray(start);
	const pad = ((trimmed[0] ?? 0) & 0x80) !== 0;
	const out = new Uint8Array(2 + trimmed.length + (pad ? 1 : 0));
	out[0] = 2;
	out[1] = out.length - 2;
	out.set(trimmed, pad ? 3 : 2);
	return out;
}

/** Convert hardware's raw 64-byte r||s to the DER hex the runtime parses. */
export function rawSignatureToDer(raw: Uint8Array): Uint8Array {
	if (raw.length !== 64) throw new Error("a P-256 signature is 64 raw bytes");
	const body = concat([
		derInteger(raw.subarray(0, 32)),
		derInteger(raw.subarray(32)),
	]);
	if (body.length > 0x7f) throw new Error("signature exceeds short-form DER");
	return concat([Uint8Array.from([0x30, body.length]), body]);
}

/**
 * Parse the public certificate statement for local readiness fencing. This does
 * not replace the runtime's signature verification; it prevents the phone from
 * claiming Ready for a certificate issued to another key or past its expiry.
 */
export function parseDeviceCertificate(certificate: string): DeviceCertificate {
	if (certificate.length === 0 || certificate.length > 4096)
		throw new Error("invalid device certificate size");
	const parts = certificate.split(".");
	if (parts.length !== 2 || !parts[0] || !parts[1])
		throw new Error("invalid device certificate envelope");
	const payload = base64UrlDecode(parts[0]);
	const domain = encoder.encode(DEVICE_CERT_DOMAIN);
	if (
		payload.length <= domain.length ||
		!domain.every((byte, index) => payload[index] === byte)
	)
		throw new Error("wrong device certificate domain");
	const body = JSON.parse(
		decoder.decode(payload.subarray(domain.length)),
	) as Record<string, unknown>;
	if (
		body.v !== 1 ||
		typeof body.device_id !== "string" ||
		!HEX_32.test(body.device_id) ||
		typeof body.label !== "string" ||
		!Number.isSafeInteger(body.issued_at) ||
		!Number.isSafeInteger(body.not_after) ||
		typeof body.spki !== "string"
	)
		throw new Error("invalid device certificate statement");
	const point = uncompressedPoint(base64UrlDecode(body.spki));
	/* device_is_admitted compares `device_id == key_id_for(spki)` byte for byte:
	 * accepting an upper-cased id locally would pass this fence and fail the
	 * runtime's admission predicate. */
	if (deviceIdFor(point) !== body.device_id)
		throw new Error("device certificate id does not match its key");
	return {
		deviceId: body.device_id,
		point,
		label: body.label,
		issuedAt: body.issued_at as number,
		notAfter: body.not_after as number,
	};
}

export function samePoint(a: Uint8Array, b: Uint8Array): boolean {
	const left = uncompressedPoint(a);
	const right = uncompressedPoint(b);
	return (
		left.length === right.length &&
		left.every((byte, index) => byte === right[index])
	);
}

/** Cryptographically secure random bytes. WebCrypto where the runtime exposes it
 * (Node tests, web export), expo-crypto on device. Declared as the small surface
 * used here because the native module is imported lazily. */
export async function secureRandomBytes(count: number): Promise<Uint8Array> {
	const web = (globalThis as { crypto?: Crypto }).crypto;
	if (web && typeof web.getRandomValues === "function") {
		const out = new Uint8Array(count);
		web.getRandomValues(out);
		return out;
	}
	const module = (await import("expo-crypto")) as unknown as {
		getRandomBytesAsync?: (count: number) => Promise<Uint8Array>;
		getRandomBytes?: (count: number) => Uint8Array;
	};
	if (module.getRandomBytesAsync)
		return await module.getRandomBytesAsync(count);
	if (module.getRandomBytes) return module.getRandomBytes(count);
	throw new Error("no source of random bytes on this runtime");
}
