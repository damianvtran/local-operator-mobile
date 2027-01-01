// biome-ignore-all lint/style/noNonNullAssertion: each indexed mock call is preceded by a call-count assertion.
import { p256 } from "@noble/curves/nist.js";
import { describe, expect, it, vi } from "vitest";
import { type CommandBody, RelayError } from "@/relay";
import {
	type ApprovalEndpoints,
	AuthorityNotReadyError,
	planApprovalFailure,
	signApprovalProof,
	submitApprovalAnswer,
} from "../approval";
import type { PairingRecord } from "../authority";
import { bytesToHex, hexToBytes, signedMessageBytes } from "../crypto";
import type { HardwareKeyAdapter } from "../hardware";
import type { PairingStorage, PendingPairStorage } from "../storage";

function mutableStorage(initial: PairingRecord | null = readyRecord()) {
	let value = initial;
	const storage: PairingStorage = {
		async read() {
			return value;
		},
		async write(record) {
			value = record;
		},
		async clear() {
			value = null;
		},
	};
	return { storage, current: () => value };
}

import {
	CERTIFICATE,
	CHALLENGE,
	compressedPoint,
	NOW_MS,
	OPERATOR_KEY_ID,
	readyRecord,
} from "./vectors";

const storageFor = (record = readyRecord()): PairingStorage => ({
	async read() {
		return record;
	},
	async write() {},
	async clear() {},
});

function hardwareMock() {
	const sign = vi.fn(
		async (
			_keyId: string,
			_data: Parameters<HardwareKeyAdapter["sign"]>[1],
		) => {
			const raw = hexToBytes("00".repeat(64));
			raw[31] = 1;
			raw[63] = 2;
			return raw;
		},
	);
	const hardware: HardwareKeyAdapter = {
		async generateKey() {
			return { publicKey: compressedPoint() };
		},
		async getPublicKey() {
			return { publicKey: compressedPoint() };
		},
		sign,
		async isHardwareBackedAvailable() {
			return true;
		},
	};
	return { hardware, sign };
}

const authorityRefusal = () =>
	new RelayError("rejected", "operator authority required", {
		status: 422,
		code: "operator_authority_required",
	});

describe("hardware approval proof", () => {
	it("signs the original framed bytes and returns all wire proof fields", async () => {
		const { hardware, sign } = hardwareMock();
		const proof = await signApprovalProof({
			sessionId: "session-abc",
			requestId: "approval-1",
			challenge: CHALLENGE,
			storage: storageFor(),
			hardware,
			now: () => NOW_MS,
		});
		expect(sign).toHaveBeenCalledOnce();
		const message = sign.mock.calls[0]![1];
		expect(bytesToHex(message)).toBe(
			bytesToHex(
				signedMessageBytes({
					action: "approve",
					sessionId: "session-abc",
					requestId: "approval-1",
					challenge: CHALLENGE,
				}),
			),
		);
		expect(message.length).toBeGreaterThan(32);
		expect(proof).toEqual({
			operator_sig: "3006020101020102",
			operator_key_id: OPERATOR_KEY_ID,
			operator_cert: CERTIFICATE,
		});
	});

	it("rejects a wrong key, expiry and malformed challenge without signing", async () => {
		const { hardware, sign } = hardwareMock();
		hardware.getPublicKey = async () => ({
			publicKey: p256.getPublicKey(hexToBytes(`${"0".repeat(63)}2`), false),
		});
		await expect(
			signApprovalProof({
				sessionId: "s",
				requestId: "r",
				challenge: CHALLENGE,
				storage: storageFor(),
				hardware,
				now: () => NOW_MS,
			}),
		).rejects.toBeInstanceOf(AuthorityNotReadyError);
		await expect(
			signApprovalProof({
				sessionId: "s",
				requestId: "r",
				challenge: CHALLENGE,
				storage: storageFor(readyRecord()),
				hardware: hardwareMock().hardware,
				now: () => 1_800_000_601_000,
			}),
		).rejects.toMatchObject({ reason: "expired" });
		await expect(
			signApprovalProof({
				sessionId: "s",
				requestId: "r",
				challenge: "not-a-challenge",
				storage: storageFor(),
				hardware,
			}),
		).rejects.toThrow("unbound or malformed");
		expect(sign).not.toHaveBeenCalled();
	});
});

describe("approval answer authority fallback", () => {
	it("leaves deny and an ordinarily accepted approve unsigned", async () => {
		const command = vi.fn(async (_sessionId: string, _body: CommandBody) => ({
			ok: true,
		}));
		const operatorChallenge = vi.fn();
		const signProof = vi.fn();
		const endpoints = {
			command,
			operatorChallenge,
		} as unknown as ApprovalEndpoints;
		await submitApprovalAnswer({
			endpoints,
			sessionId: "s",
			requestId: "r",
			approved: false,
			remember: true,
			signProof,
		});
		await submitApprovalAnswer({
			endpoints,
			sessionId: "s",
			requestId: "r",
			approved: true,
			remember: false,
			signProof,
		});
		expect(command).toHaveBeenCalledTimes(2);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(signProof).not.toHaveBeenCalled();
		expect(command.mock.calls[0]![1]).toEqual({
			op: "approval_answer",
			request_id: "r",
			approved: false,
			remember: true,
		});
	});

	it("adds proof only after the typed authority refusal", async () => {
		const command = vi
			.fn()
			.mockRejectedValueOnce(authorityRefusal())
			.mockResolvedValueOnce({ ok: true });
		const operatorChallenge = vi.fn(async () => ({
			challenge: CHALLENGE,
			expires_s: 60,
			session_id: "s",
			action: "approve" as const,
			request_id: "r",
		}));
		const signProof = vi.fn(async () => ({
			operator_sig: "30aa",
			operator_key_id: OPERATOR_KEY_ID,
			operator_cert: CERTIFICATE,
		}));
		const endpoints = {
			command,
			operatorChallenge,
		} as unknown as ApprovalEndpoints;
		await submitApprovalAnswer({
			endpoints,
			sessionId: "s",
			requestId: "r",
			approved: true,
			remember: false,
			signProof,
		});
		expect(operatorChallenge).toHaveBeenCalledWith("s", {
			action: "approve",
			request_id: "r",
		});
		expect(command).toHaveBeenCalledTimes(2);
		expect(command.mock.calls[1]![1]).toMatchObject({
			op: "approval_answer",
			request_id: "r",
			approved: true,
			operator_sig: "30aa",
			operator_key_id: OPERATOR_KEY_ID,
			operator_cert: CERTIFICATE,
		});
	});

	it("does not retry an ambiguous signed POST; explicit retries get fresh challenges", async () => {
		const command = vi
			.fn()
			.mockRejectedValueOnce(authorityRefusal())
			.mockRejectedValueOnce(new Error("connection dropped"))
			.mockRejectedValueOnce(authorityRefusal())
			.mockResolvedValueOnce({ ok: true });
		const challenges = ["ab".repeat(32), "cd".repeat(32)];
		const operatorChallenge = vi.fn(async () => ({
			challenge: challenges[operatorChallenge.mock.calls.length - 1]!,
			expires_s: 60,
			session_id: "s",
			action: "approve" as const,
			request_id: "r",
		}));
		const signProof = vi.fn(async ({ challenge }: { challenge: string }) => ({
			operator_sig: challenge === challenges[0] ? "30aa" : "30bb",
			operator_key_id: OPERATOR_KEY_ID,
			operator_cert: CERTIFICATE,
		}));
		const endpoints = {
			command,
			operatorChallenge,
		} as unknown as ApprovalEndpoints;
		const input = {
			endpoints,
			sessionId: "s",
			requestId: "r",
			approved: true,
			remember: false,
			signProof,
		} as const;
		await expect(submitApprovalAnswer(input)).rejects.toThrow(
			"connection dropped",
		);
		expect(command).toHaveBeenCalledTimes(2);
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		await submitApprovalAnswer(input);
		expect(operatorChallenge).toHaveBeenCalledTimes(2);
		expect(signProof.mock.calls.map((call) => call[0].challenge)).toEqual(
			challenges,
		);
		expect(command.mock.calls[3]![1].operator_sig).toBe("30bb");
	});

	it("does not sign after an unrelated failure", async () => {
		const command = vi.fn(async () => {
			throw new Error("ordinary failure");
		});
		const operatorChallenge = vi.fn();
		const signProof = vi.fn();
		await expect(
			submitApprovalAnswer({
				endpoints: {
					command,
					operatorChallenge,
				} as unknown as ApprovalEndpoints,
				sessionId: "s",
				requestId: "r",
				approved: true,
				remember: false,
				signProof,
			}),
		).rejects.toThrow("ordinary failure");
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(signProof).not.toHaveBeenCalled();
	});

	it("never signs on operator_authority_unconfigured (no anchor to verify it)", async () => {
		const unconfigured = new RelayError("rejected", "authority unconfigured", {
			status: 422,
			code: "operator_authority_unconfigured",
		});
		const command = vi.fn(async () => {
			throw unconfigured;
		});
		const operatorChallenge = vi.fn();
		const signProof = vi.fn();
		await expect(
			submitApprovalAnswer({
				endpoints: {
					command,
					operatorChallenge,
				} as unknown as ApprovalEndpoints,
				sessionId: "s",
				requestId: "r",
				approved: true,
				remember: false,
				signProof,
			}),
		).rejects.toBe(unconfigured);
		expect(command).toHaveBeenCalledTimes(1);
		expect(operatorChallenge).not.toHaveBeenCalled();
		expect(signProof).not.toHaveBeenCalled();
		expect(planApprovalFailure(unconfigured)).toEqual({ pairRemedy: false });
	});

	it("does not loop when the signed POST itself is refused for authority", async () => {
		const command = vi.fn(async () => {
			throw authorityRefusal();
		});
		const operatorChallenge = vi.fn(async () => ({
			challenge: CHALLENGE,
			expires_s: 60,
			session_id: "s",
			action: "approve" as const,
			request_id: "r",
		}));
		const signProof = vi.fn(async () => ({
			operator_sig: "30aa",
			operator_key_id: OPERATOR_KEY_ID,
			operator_cert: CERTIFICATE,
		}));
		await expect(
			submitApprovalAnswer({
				endpoints: {
					command,
					operatorChallenge,
				} as unknown as ApprovalEndpoints,
				sessionId: "s",
				requestId: "r",
				approved: true,
				remember: false,
				signProof,
			}),
		).rejects.toMatchObject({ code: "operator_authority_required" });
		expect(command).toHaveBeenCalledTimes(2);
		expect(operatorChallenge).toHaveBeenCalledTimes(1);
		expect(signProof).toHaveBeenCalledTimes(1);
	});

	it("refuses to sign a challenge minted for another session or card", async () => {
		const command = vi.fn(async () => {
			throw authorityRefusal();
		});
		const operatorChallenge = vi.fn(async () => ({
			challenge: CHALLENGE,
			expires_s: 60,
			session_id: "other-session",
			action: "approve" as const,
			request_id: "r",
		}));
		const signProof = vi.fn();
		await expect(
			submitApprovalAnswer({
				endpoints: {
					command,
					operatorChallenge,
				} as unknown as ApprovalEndpoints,
				sessionId: "s",
				requestId: "r",
				approved: true,
				remember: false,
				signProof,
			}),
		).rejects.toThrow("different binding");
		expect(signProof).not.toHaveBeenCalled();
		expect(command).toHaveBeenCalledTimes(1);
	});

	it.each([
		["unpaired", { paired: false }],
		["wrong device", { device_id: "ff".repeat(16) }],
		["bad certificate", { certificate: "bad" }],
		["authority unavailable", { authority_ready: false }],
		["missing scope", { scope: ["loosen"] }],
	] as const)(
		"does not sign or persist a recovered %s response",
		async (_, override) => {
			const { hardware, sign } = hardwareMock();
			const record = mutableStorage(null);
			const command = vi.fn().mockRejectedValueOnce(authorityRefusal());
			const pairingStatus = vi.fn(async (device_id: string) => ({
				paired: true,
				device_id,
				certificate: CERTIFICATE,
				operator_key_id: OPERATOR_KEY_ID,
				scope: ["approve"],
				authority_ready: true,
				...override,
			}));
			const operatorChallenge = vi.fn(async () => ({
				challenge: CHALLENGE,
				expires_s: 60,
				session_id: "s",
				action: "approve",
				request_id: "r",
			}));
			await expect(
				submitApprovalAnswer({
					endpoints: {
						command,
						operatorChallenge,
						pairingStatus,
					} as ApprovalEndpoints,
					sessionId: "s",
					requestId: "r",
					approved: true,
					remember: false,
					storage: record.storage,
					hardware,
					now: () => NOW_MS,
				}),
			).rejects.toBeInstanceOf(AuthorityNotReadyError);
			expect(pairingStatus).toHaveBeenCalledWith(readyRecord().deviceId);
			expect(sign).not.toHaveBeenCalled();
			expect(command).toHaveBeenCalledOnce();
			expect(record.current()).toBeNull();
		},
	);

	it.each([true, false])(
		"rekeys only on signed revocation (cached: %s)",
		async (cached) => {
			const { hardware, sign } = hardwareMock();
			let keyPresent = true;
			const deleteKey = vi.fn(async () => {
				keyPresent = false;
			});
			hardware.deleteKey = deleteKey;
			hardware.getPublicKey = async () => {
				if (!keyPresent)
					throw Object.assign(new Error("no key"), { code: "KEY_NOT_FOUND" });
				return { publicKey: compressedPoint() };
			};
			const generateKey = vi.fn(async () => {
				keyPresent = true;
				return { publicKey: compressedPoint() };
			});
			hardware.generateKey = generateKey;
			const record = mutableStorage(cached ? readyRecord() : null);
			const write = vi.spyOn(record.storage, "write");
			const pairingStatus = vi.fn(async (device_id: string) => ({
				paired: true,
				device_id,
				certificate: CERTIFICATE,
				operator_key_id: OPERATOR_KEY_ID,
				scope: ["approve"],
				authority_ready: true,
			}));
			const pendingStore: PendingPairStorage = {
				async read() {
					return null;
				},
				async write() {},
				clear: vi.fn(async () => {}),
			};
			const revoked = new RelayError("rejected", "removed on computer", {
				status: 403,
				code: "operator_device_revoked",
			});
			const command = vi
				.fn()
				.mockRejectedValueOnce(authorityRefusal())
				.mockRejectedValueOnce(revoked);
			const operatorChallenge = vi.fn(async () => ({
				challenge: CHALLENGE,
				expires_s: 60,
				session_id: "s",
				action: "approve" as const,
				request_id: "r",
			}));
			await expect(
				submitApprovalAnswer({
					endpoints: {
						command,
						operatorChallenge,
						pairingStatus,
					} as unknown as ApprovalEndpoints,
					sessionId: "s",
					requestId: "r",
					approved: true,
					remember: false,
					storage: record.storage,
					pendingStorage: pendingStore,
					hardware,
					now: () => NOW_MS,
				}),
			).rejects.toBe(revoked);
			expect(pairingStatus).toHaveBeenCalledTimes(cached ? 0 : 1);
			expect(write).not.toHaveBeenCalled();
			expect(sign).toHaveBeenCalledTimes(1);
			expect(record.current()).toBeNull();
			expect(pendingStore.clear).toHaveBeenCalledTimes(1);
			expect(deleteKey).toHaveBeenCalledTimes(1);
			expect(generateKey).toHaveBeenCalledTimes(1);
			expect(planApprovalFailure(revoked)).toEqual({
				copyKey: "mobile.operator_pairing.revoked",
				pairRemedy: true,
			});
		},
	);

	it("keeps key and cert on 403 operator_device_unconfirmed and offers no Pair prompt", async () => {
		const { hardware } = hardwareMock();
		const deleteKey = vi.fn(async () => {});
		hardware.deleteKey = deleteKey;
		const record = mutableStorage();
		const unconfirmed = new RelayError("rejected", "not confirmed here", {
			status: 403,
			code: "operator_device_unconfirmed",
		});
		const command = vi
			.fn()
			.mockRejectedValueOnce(authorityRefusal())
			.mockRejectedValueOnce(unconfirmed);
		const operatorChallenge = vi.fn(async () => ({
			challenge: CHALLENGE,
			expires_s: 60,
			session_id: "session-abc",
			action: "approve" as const,
			request_id: "r",
		}));
		await expect(
			submitApprovalAnswer({
				endpoints: {
					command,
					operatorChallenge,
				} as unknown as ApprovalEndpoints,
				sessionId: "session-abc",
				requestId: "r",
				approved: true,
				remember: false,
				storage: record.storage,
				hardware,
				now: () => NOW_MS,
			}),
		).rejects.toBe(unconfirmed);
		expect(record.current()).not.toBeNull();
		expect(deleteKey).not.toHaveBeenCalled();
		expect(planApprovalFailure(unconfirmed)).toEqual({
			copyKey: "mobile.operator_pairing.device_unconfirmed",
			pairRemedy: false,
		});
	});

	const NOT_READY_CASES = [
		["incomplete", "mobile.operator_pairing.approval_not_ready", true],
		["certificate", "mobile.operator_pairing.approval_not_ready", true],
		["expired", "mobile.operator_pairing.approval_expired", true],
		["scope", "mobile.operator_pairing.approval_scope", true],
		["key-mismatch", "mobile.operator_pairing.approval_key_unavailable", true],
		[
			"key-unavailable",
			"mobile.operator_pairing.approval_key_unavailable",
			true,
		],
		["authority", "mobile.operator_pairing.approval_authority_off", false],
		["not-yet-valid", "mobile.operator_pairing.approval_not_yet_valid", false],
		["pending", "mobile.operator_pairing.approval_pending", false],
	] as const;

	it("maps every AuthorityNotReadyError reason to its exact remedy and copy", () => {
		expect(NOT_READY_CASES).toHaveLength(9);
		for (const [reason, copyKey, pairRemedy] of NOT_READY_CASES) {
			expect(planApprovalFailure(new AuthorityNotReadyError(reason))).toEqual({
				copyKey,
				pairRemedy,
			});
		}
	});

	it("returns safe no-Pair fallback for unknown or prototype keys, never Object.prototype members", () => {
		for (const reason of [
			"toString",
			"constructor",
			"hasOwnProperty",
			"valueOf",
			"__proto__",
			"bogus",
		]) {
			const plan = planApprovalFailure(
				new AuthorityNotReadyError(
					reason as unknown as AuthorityNotReadyError["reason"],
				),
			);
			expect(plan).toEqual({ pairRemedy: false });
			expect("copyKey" in plan).toBe(false);
		}
		for (const [reason, copyKey, pairRemedy] of NOT_READY_CASES) {
			expect(planApprovalFailure(new AuthorityNotReadyError(reason))).toEqual({
				copyKey,
				pairRemedy,
			});
		}
	});
});
