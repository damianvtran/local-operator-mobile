import { p256 } from "@noble/curves/nist.js";
import { describe, expect, it } from "vitest";
import {
	applyPairingStatus,
	evaluateAuthority,
	PairingMismatchError,
} from "../authority";
import { hexToBytes } from "../crypto";
import {
	CERTIFICATE,
	DEVICE_ID,
	NOW_MS,
	OPERATOR_KEY_ID,
	point,
	readyRecord,
} from "./vectors";

const otherPoint = () =>
	p256.getPublicKey(hexToBytes(`${"0".repeat(63)}2`), false);

describe("pairing authority readiness", () => {
	it("accepts a matching, unexpired certificate with approve scope", () => {
		expect(evaluateAuthority(readyRecord(), point(), NOW_MS)).toEqual({
			kind: "ready",
		});
		expect(
			evaluateAuthority(readyRecord({ scope: undefined }), point(), NOW_MS)
				.kind,
		).toBe("ready");
	});

	it("keeps a claimed key pending until a certificate arrives", () => {
		expect(
			evaluateAuthority(readyRecord({ pending: true }), point(), NOW_MS).kind,
		).toBe("pending");
	});

	it("fences wrong keys, expiry, missing scope and machine authority", () => {
		expect(evaluateAuthority(readyRecord(), otherPoint(), NOW_MS)).toEqual({
			kind: "invalid",
			reason: "key-mismatch",
		});
		expect(
			evaluateAuthority(readyRecord(), point(), 1_800_000_601_000),
		).toEqual({ kind: "authority-not-ready", reason: "expired" });
		expect(
			evaluateAuthority(readyRecord({ scope: ["loosen"] }), point(), NOW_MS),
		).toEqual({ kind: "authority-not-ready", reason: "scope" });
		expect(
			evaluateAuthority(
				readyRecord({ authorityReady: false }),
				point(),
				NOW_MS,
			),
		).toEqual({ kind: "authority-not-ready", reason: "authority" });
	});

	it("merges a valid status and rejects mismatched or tampered proof", () => {
		const pending = readyRecord({ pending: true });
		const merged = applyPairingStatus(
			pending,
			{
				paired: true,
				device_id: DEVICE_ID,
				certificate: CERTIFICATE,
				operator_key_id: OPERATOR_KEY_ID,
				scope: ["approve"],
				exp: 1_800_000_600,
				authority_ready: true,
			},
			point(),
		);
		expect(evaluateAuthority(merged, point(), NOW_MS).kind).toBe("ready");
		expect(() =>
			applyPairingStatus(
				pending,
				{
					paired: true,
					device_id: DEVICE_ID,
					certificate: CERTIFICATE,
					operator_key_id: OPERATOR_KEY_ID,
					exp: 1_800_000_601,
				},
				point(),
			),
		).toThrow(PairingMismatchError);
		expect(() =>
			applyPairingStatus(
				pending,
				{
					paired: true,
					device_id: "0".repeat(32),
					certificate: CERTIFICATE,
					operator_key_id: OPERATOR_KEY_ID,
				},
				point(),
			),
		).toThrow(PairingMismatchError);
		expect(() =>
			applyPairingStatus(
				pending,
				{
					paired: true,
					device_id: DEVICE_ID,
					certificate: CERTIFICATE,
					operator_key_id: OPERATOR_KEY_ID,
				},
				otherPoint(),
			),
		).toThrow(PairingMismatchError);
	});
});
