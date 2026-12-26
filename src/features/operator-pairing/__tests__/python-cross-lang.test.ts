import { p256 } from "@noble/curves/nist.js";
import { describe, expect, it } from "vitest";
import { signApprovalProof } from "../approval";
import { evaluateAuthority, type PairingRecord } from "../authority";
import {
	bytesToHex,
	deviceIdFor,
	encodePoint,
	hexToBytes,
	parseDeviceCertificate,
	rawSignatureToDer,
	signedMessageBytes,
} from "../crypto";
import type { HardwareKeyAdapter } from "../hardware";
import { sasCode, sasCommit } from "../sas";
import vector from "./python-cross-lang-vectors.json";

// Cross-language pins produced and verified by local_operator.operator.verify
// (`verify_signature`, `signature_verdict`, `DeviceCert.encode`) and
// `pair_op.sas_code` / `sas_commit`. `deviceScalarHex` is a fixed SYNTHETIC test
// scalar derived from a public label (never a real device key) so RFC 6979
// signing is deterministic in CI. The hardware adapter mirrors expo-hardware-key's
// native contract exactly: 33-byte compressed SEC1 public key in, SHA-256 of the
// message computed inside `sign`, 64-byte raw r||s signature out.

function syntheticHardware(): HardwareKeyAdapter {
	const scalar = hexToBytes(vector.deviceScalarHex);
	return {
		async generateKey() {
			return { publicKey: p256.getPublicKey(scalar, true) };
		},
		async getPublicKey() {
			return { publicKey: p256.getPublicKey(scalar, true) };
		},
		async sign(_keyId, data) {
			return p256.sign(data, scalar, { format: "compact" });
		},
		async isHardwareBackedAvailable() {
			return true;
		},
	};
}

function recordFromVector(
	overrides: Partial<PairingRecord> = {},
): PairingRecord {
	return {
		version: 1,
		deviceId: vector.deviceId,
		spki: encodePoint(hexToBytes(vector.devicePointHex)),
		pending: false,
		deadline: vector.nowMs + 600_000,
		certificate: vector.operatorCert,
		operatorKeyId: vector.operatorKeyId,
		scope: ["loosen", "approve"],
		exp: vector.notAfter,
		name: vector.certLabel,
		authorityReady: true,
		...overrides,
	};
}

describe("Python-verified operator signing vectors", () => {
	it("matches verify.py signed_message bytes including the UTF-8 hex challenge", () => {
		const message = signedMessageBytes({
			action: "approve",
			sessionId: vector.sessionId,
			requestId: vector.requestId,
			challenge: vector.challenge,
		});
		expect(bytesToHex(message)).toBe(vector.signedMessageHex);
		// The challenge is signed as its 64 hex CHARACTERS, never unhexed bytes.
		expect(vector.challenge).toHaveLength(64);
		const challengeUtf8Hex = bytesToHex(
			new TextEncoder().encode(vector.challenge),
		);
		expect(vector.challenge).toBe("7a".repeat(32));
		expect(challengeUtf8Hex).toBe("3761".repeat(32));
		expect(vector.signedMessageHex.endsWith(challengeUtf8Hex)).toBe(true);
	});

	it("produces the exact DER hex signature Python verify_signature and signature_verdict admitted", async () => {
		const storage = {
			async read() {
				return recordFromVector();
			},
			async write() {},
			async clear() {},
		};
		const proof = await signApprovalProof({
			sessionId: vector.sessionId,
			requestId: vector.requestId,
			challenge: vector.challenge,
			storage,
			hardware: syntheticHardware(),
			now: () => vector.nowMs,
		});
		expect(proof).toEqual({
			operator_sig: vector.operatorSigDerHex,
			operator_key_id: vector.operatorKeyId,
			operator_cert: vector.operatorCert,
		});
		// High-bit r integer needed a 0x00 DER pad (0x30 0x45 0x02 0x21 0x00 0x9f).
		expect(vector.operatorSigDerHex.startsWith("3045022100")).toBe(true);
		expect(
			bytesToHex(rawSignatureToDer(hexToBytes(vector.operatorSigRawRsHex))),
		).toBe(vector.operatorSigDerHex);
	});

	it("parses DeviceCert.encode output and matches issued_at/not_after fences", () => {
		const cert = parseDeviceCertificate(vector.operatorCert);
		expect(cert.deviceId).toBe(vector.deviceId);
		expect(cert.label).toBe(vector.certLabel);
		expect(cert.issuedAt).toBe(vector.issuedAt);
		expect(cert.notAfter).toBe(vector.notAfter);
		expect(bytesToHex(cert.point)).toBe(vector.devicePointHex);
		expect(deviceIdFor(cert.point)).toBe(vector.deviceId);
		expect(encodePoint(cert.point)).toBe(
			encodePoint(hexToBytes(vector.devicePointHex)),
		);

		const record = recordFromVector();
		const point = hexToBytes(vector.devicePointHex);
		expect(evaluateAuthority(record, point, vector.nowMs)).toEqual({
			kind: "ready",
		});
		expect(
			evaluateAuthority(record, point, (vector.issuedAt - 1) * 1000),
		).toEqual({
			kind: "authority-not-ready",
			reason: "not-yet-valid",
		});
		expect(
			evaluateAuthority(record, point, (vector.notAfter + 1) * 1000),
		).toEqual({
			kind: "authority-not-ready",
			reason: "expired",
		});
	});

	it("matches pair_op.sas_commit and pair_op.sas_code on the shared vector", () => {
		const np = hexToBytes(vector.sas.npHex);
		expect(sasCommit(np)).toBe(vector.sas.commit);
		expect(
			sasCode({
				np,
				nd: hexToBytes(vector.sas.ndHex),
				devicePoint: hexToBytes(vector.sas.devicePointHex),
				computerPoint: hexToBytes(vector.sas.operatorPointHex),
				approvalId: vector.sas.approvalId,
			}),
		).toBe(vector.sas.code);
	});
});
