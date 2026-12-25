// biome-ignore-all lint/style/noNonNullAssertion: each indexed mock call is preceded by a call-count assertion.
import { p256 } from "@noble/curves/nist.js";
import { describe, expect, it, vi } from "vitest";
import { type CommandBody, RelayError } from "@/relay";
import {
	type ApprovalEndpoints,
	AuthorityNotReadyError,
	signApprovalProof,
	submitApprovalAnswer,
} from "../approval";
import { bytesToHex, hexToBytes, signedMessageBytes } from "../crypto";
import type { HardwareKeyAdapter } from "../hardware";
import type { PairingStorage } from "../storage";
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
});
