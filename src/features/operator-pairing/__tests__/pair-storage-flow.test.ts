import { p256 } from "@noble/curves/nist.js";
import { describe, expect, it, vi } from "vitest";
import type { SecureStoreAdapter } from "@/connection/storage";
import { type CommandBody, RelayError } from "@/relay";
import { submitApprovalAnswer } from "../approval";
import { base64UrlEncode, encodePoint, hexToBytes } from "../crypto";
import type { HardwareKeyAdapter } from "../hardware";
import {
	completePairing,
	fileRequest,
	type PairingEndpoints,
} from "../pair-flow";
import {
	createPairingStorage,
	createPendingPairStorage,
	parsePairingRecord,
} from "../storage";
import {
	CERTIFICATE,
	COMPRESSED_HEX,
	DEVICE_ID,
	NOW_MS,
	OPERATOR_KEY_ID,
	point,
	readyRecord,
} from "./vectors";

function memoryAdapter() {
	const values = new Map<string, string>();
	const adapter: SecureStoreAdapter = {
		async getItemAsync(key) {
			return values.get(key) ?? null;
		},
		async setItemAsync(key, value) {
			values.set(key, value);
		},
		async deleteItemAsync(key) {
			values.delete(key);
		},
	};
	return { adapter, values };
}

const COMPUTER_POINT = encodePoint(
	p256.getPublicKey(hexToBytes(`${"0".repeat(63)}2`), false),
);
const ND = "zwGNQ0FvfX5T-DpqaylXZQGSXwelFz9NT4-3zdAgSRw";

// Scalar = 1 is the secp256r1 generator whose point vectors.ts CERTIFICATE binds.
function hardwareMock() {
	let hasKey = true;
	const sign = vi.fn(async (_keyId: string, data: Uint8Array) => {
		const scalar = hexToBytes(`${"0".repeat(63)}1`);
		return p256.sign(data, scalar, { format: "compact" });
	});
	const hardware: HardwareKeyAdapter = {
		async generateKey() {
			hasKey = true;
			return { publicKey: hexToBytes(COMPRESSED_HEX) };
		},
		async getPublicKey() {
			if (!hasKey)
				throw Object.assign(new Error("missing"), { code: "KEY_NOT_FOUND" });
			return { publicKey: hexToBytes(COMPRESSED_HEX) };
		},
		sign,
		async deleteKey() {
			hasKey = false;
		},
		async isHardwareBackedAvailable() {
			return true;
		},
	};
	return { hardware, sign };
}

const DER_SIG_RE = /^30[0-9a-f]+$/i;

describe("fractional Python expires_at through real storage read/write", () => {
	it("persists completePairing with an integer deadline and signs the next Approve", async () => {
		const { adapter } = memoryAdapter();
		const storage = createPairingStorage(adapter);
		const pendingStorage = createPendingPairStorage(adapter);
		const { hardware, sign } = hardwareMock();

		// Fractional epoch seconds shaped like Python `time.time() + CLAIM_TTL_S`.
		const fractionalExpiresAt = NOW_MS / 1000 + 300.123456;
		const endpoints: PairingEndpoints = {
			async pairAvailability() {
				return { available: true, reason: "ok" };
			},
			async pairRequestClaim() {
				return {
					nd: ND,
					computer_id_pub: COMPUTER_POINT,
					expires_at: fractionalExpiresAt,
				};
			},
			async pairRequestFile(input) {
				return {
					ok: true as const,
					record: {
						approval_id: "appr_live",
						request_id: input.request_id,
						state: "requested",
						expires_at: fractionalExpiresAt,
						device: { device_id: DEVICE_ID },
						what: {
							pair_phone: {
								via: { route: "radient", attested: "edge-v1" },
								computer_id_pub: COMPUTER_POINT,
							},
						},
					},
				};
			},
			async pairRequestStatus(requestId) {
				return {
					state: "requested",
					reason: "waiting",
					mode: "confirm",
					device_id: DEVICE_ID,
					expires_at: fractionalExpiresAt,
					request_id: requestId,
				};
			},
			async pairWithdraw() {
				return { ok: true as const, state: "withdrawn" };
			},
			async pairingStatus(deviceId) {
				return {
					paired: true,
					device_id: deviceId,
					certificate: CERTIFICATE,
					operator_key_id: OPERATOR_KEY_ID,
					scope: ["approve"],
					exp: 1_800_000_600,
					authority_ready: true,
				};
			},
		};

		const filed = await fileRequest({
			endpoints,
			name: "Android phone",
			platform: "android",
			pendingStorage,
			storage,
			hardware,
		});
		expect(filed.kind).toBe("filed");
		if (filed.kind !== "filed") return;
		expect(Number.isInteger(filed.pending.expiresAt)).toBe(true);
		expect(await pendingStorage.read()).toEqual(filed.pending);

		// Also exercise completePairing with an un-floored fractional expiresAt
		// (a record written before fileRequest's floor was added).
		const pending = {
			...filed.pending,
			expiresAt: (NOW_MS + 123_456.789) / 1000,
		};
		const done = await completePairing({
			endpoints,
			hardware,
			storage,
			pendingStorage,
			pending,
			now: () => NOW_MS,
		});
		expect(done.evaluation.kind).toBe("ready");
		expect(Number.isInteger(done.record.deadline)).toBe(true);

		// The reviewer bug: completePairing's return was ready while this read was null.
		const reread = await storage.read();
		expect(reread).not.toBeNull();
		expect(reread?.certificate).toBe(CERTIFICATE);
		expect(Number.isInteger(reread?.deadline)).toBe(true);
		expect(await pendingStorage.read()).toBeNull();

		const command = vi
			.fn()
			.mockRejectedValueOnce(
				new RelayError("rejected", "operator authority required", {
					status: 422,
					code: "operator_authority_required",
				}),
			)
			.mockResolvedValueOnce({ ok: true, detail: "approved" });
		const operatorChallenge = vi.fn(async () => ({
			challenge: "cd".repeat(32),
			expires_s: 60,
			session_id: "session-abc",
			action: "approve" as const,
			request_id: "req-card-1",
		}));
		const result = await submitApprovalAnswer({
			endpoints: { command, operatorChallenge } as never,
			sessionId: "session-abc",
			requestId: "req-card-1",
			approved: true,
			remember: false,
			storage,
			pendingStorage,
			hardware,
			now: () => NOW_MS,
		});
		expect(result).toEqual({ ok: true, detail: "approved" });
		expect(sign).toHaveBeenCalledTimes(1);
		expect(command).toHaveBeenCalledTimes(2);
		const signedBody = command.mock.calls[1]?.[1] as
			| (CommandBody & Record<string, unknown>)
			| undefined;
		expect(signedBody?.operator_cert).toBe(CERTIFICATE);
		expect(signedBody?.operator_key_id).toBe(OPERATOR_KEY_ID);
		expect(String(signedBody?.operator_sig)).toMatch(DER_SIG_RE);
	});

	it("self-heals a previously persisted fractional deadline on read", async () => {
		const { adapter, values } = memoryAdapter();
		const raw = JSON.stringify({
			...readyRecord(),
			deadline: 1798256762036.33,
		});
		// Simulate a record written by an earlier build straight into SecureStore.
		await adapter.setItemAsync("lop.mobile.operator-pairing", raw);
		const storage = createPairingStorage(adapter);
		const read = await storage.read();
		expect(read).not.toBeNull();
		expect(read?.deadline).toBe(1798256762036);
		expect(read?.certificate).toBe(CERTIFICATE);
		expect(values.get("lop.mobile.operator-pairing")).toContain(
			"1798256762036.33",
		);
		expect(
			parsePairingRecord(
				JSON.stringify({ ...readyRecord(), deadline: Number.NaN }),
			),
		).toBeNull();
	});

	it("points completePairing at point() used by record metadata", () => {
		expect(point().length).toBe(65);
		expect(base64UrlEncode(point()).length).toBeGreaterThan(80);
	});
});
