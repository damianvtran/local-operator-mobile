import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64UrlEncode } from "./crypto";

/** HKDF `info`, versioned so a future derivation cannot collide with this one. */
export const SAS_INFO = "lop-pair-sas-v1";

const encoder = new TextEncoder();
const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";

function concat(parts: readonly Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

/** `commit = base64url(sha256(np))` — what the claim sends before `np` is revealed. */
export function sasCommit(np: Uint8Array): string {
	return base64UrlEncode(sha256(np));
}

/** The six-digit SAS, as a zero-padded string ("004213"). The derivation is the
 * runtime's `pair_op.sas_code`, byte for byte: HKDF-SHA256(ikm = np ‖ nd ‖
 * device_point ‖ computer_point ‖ utf8(approval_id), salt empty, info
 * "lop-pair-sas-v1", L=8) → big-endian u64 mod 1 000 000. */
export function sasCode(input: {
	np: Uint8Array;
	nd: Uint8Array;
	devicePoint: Uint8Array;
	computerPoint: Uint8Array;
	approvalId: string;
}): string {
	const ikm = concat([
		input.np,
		input.nd,
		input.devicePoint,
		input.computerPoint,
		encoder.encode(input.approvalId),
	]);
	const okm = hkdf(sha256, ikm, undefined, encoder.encode(SAS_INFO), 8);
	let value = 0n;
	for (const byte of okm) value = (value << 8n) | BigInt(byte);
	return (value % 1_000_000n).toString().padStart(6, "0");
}

/** "482913" → "482 913": the grouping the desktop card draws, so the two read alike. */
export function groupSas(code: string): string {
	return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/** `req_<crockford(bytes)>`, unpadded — byte for byte what the computer's
 * `approvals.new_request_id` produces from the same bytes. Requests whose id
 * does not have this shape are refused 422 `approval_invalid`. */
export function requestIdFromBytes(bytes: Uint8Array): string {
	let bits = 0;
	let value = 0;
	let out = "req_";
	for (const byte of bytes) {
		value = ((value << 8) | byte) & 0xffff;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			out += CROCKFORD[(value >> bits) & 0x1f];
		}
	}
	if (bits) out += CROCKFORD[(value << (5 - bits)) & 0x1f];
	return out;
}
