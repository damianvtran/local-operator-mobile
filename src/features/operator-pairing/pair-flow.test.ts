import { p256 } from "@noble/curves/nist.js";
import { describe, expect, it, vi } from "vitest";
import type { PairingStatus, PairRecord } from "@/relay";
import { RelayError } from "@/relay";
import {
	CERTIFICATE,
	DEVICE_ID,
	NOW_MS,
	OPERATOR_KEY_ID,
	point,
	readyRecord,
} from "./__tests__/vectors";
import { base64UrlEncode, bytesToHex, encodePoint, hexToBytes } from "./crypto";
import type { HardwareKeyAdapter } from "./hardware";
import {
	checkAvailability,
	completePairing,
	fileRequest,
	type PairingEndpoints,
	PairingRefusalError,
	rekeyAfterRevocation,
	sasFor,
	withdrawRequest,
} from "./pair-flow";
import { sasCommit } from "./sas";
import type {
	PairingStorage,
	PendingPair,
	PendingPairStorage,
} from "./storage";

function memoryRecord(initial = readyRecord()) {
	let saved: typeof initial | null = initial;
	const storage: PairingStorage = {
		async read() {
			return saved;
		},
		async write(record) {
			saved = record;
		},
		async clear() {
			saved = null;
		},
	};
	return { storage, current: () => saved };
}

const REQUEST_ID_PATTERN = /^req_[0-9a-hjkmnp-tv-z]{13}$/;
const SAS_PATTERN = /^\d{6}$/;

const COMPUTER_POINT = encodePoint(
	p256.getPublicKey(hexToBytes(`${"0".repeat(63)}2`), false),
);

function memoryPending(initial: PendingPair | null = null) {
	let saved: PendingPair | null = initial;
	const storage: PendingPairStorage = {
		async read() {
			return saved;
		},
		async write(pending) {
			saved = pending;
		},
		async clear() {
			saved = null;
		},
	};
	return { storage, current: () => saved };
}

function hardwareMock() {
	let hasKey = true;
	const deleteKey = vi.fn(async () => {
		hasKey = false;
	});
	const generateKey = vi.fn(async (_keyId: string) => {
		hasKey = true;
		return { publicKey: point() };
	});
	const sign = vi.fn(async () => {
		const raw = new Uint8Array(64);
		raw[31] = 1;
		raw[63] = 2;
		return raw;
	});
	const hardware: HardwareKeyAdapter = {
		async generateKey(keyId) {
			return generateKey(keyId);
		},
		async getPublicKey() {
			if (!hasKey)
				throw Object.assign(new Error("key not found"), {
					code: "KEY_NOT_FOUND",
				});
			return { publicKey: point() };
		},
		sign,
		deleteKey,
		async isHardwareBackedAvailable() {
			return true;
		},
	};
	return { hardware, deleteKey, generateKey, sign };
}

function fixedRandom() {
	let call = 0;
	return async (count: number) => {
		call += 1;
		return new Uint8Array(count).fill(call);
	};
}

function recordFor(requestId: string): PairRecord {
	return {
		approval_id: "appr_test",
		request_id: requestId,
		state: "requested",
		expires_at: Math.floor(Date.now() / 1000) + 300,
		device: { device_id: DEVICE_ID },
		what: {
			pair_phone: {
				via: { route: "radient", account: "a@b.c", attested: "edge-v1" },
				computer_id_pub: COMPUTER_POINT,
			},
		},
	};
}

function endpointsMock(overrides: Partial<PairingEndpoints> = {}) {
	const calls: {
		claim?: { spki: string; commit: string };
		file?: unknown;
		status?: string;
		withdraw?: { requestId: string; sig: string };
	} = {};
	const endpoints: PairingEndpoints = {
		async pairAvailability() {
			return { available: true, reason: "ok" };
		},
		async pairRequestClaim(input) {
			calls.claim = input;
			return {
				nd: "zwGNQ0FvfX5T-DpqaylXZQGSXwelFz9NT4-3zdAgSRw",
				computer_id_pub: COMPUTER_POINT,
				expires_at: Math.floor(Date.now() / 1000) + 300,
			};
		},
		async pairRequestFile(input) {
			calls.file = input;
			return { ok: true as const, record: recordFor(input.request_id) };
		},
		async pairRequestStatus(requestId) {
			calls.status = requestId;
			return {
				state: "requested",
				reason: "waiting",
				mode: "confirm" as const,
			};
		},
		async pairWithdraw(requestId, sig) {
			calls.withdraw = { requestId, sig };
			return { ok: true as const, state: "withdrawn" };
		},
		async pairingStatus() {
			return {
				paired: true,
				device_id: DEVICE_ID,
				certificate: CERTIFICATE,
				operator_key_id: OPERATOR_KEY_ID,
				scope: ["approve"],
				exp: 1_800_000_600,
				authority_ready: true,
			} satisfies PairingStatus;
		},
		...overrides,
	};
	return { endpoints, calls };
}

describe("rekeyAfterRevocation", () => {
	it("clears certificate and pending request before rotating the key", async () => {
		const hardware = hardwareMock();
		const record = memoryRecord();
		const pending = memoryPending({
			version: 1,
			requestId: "req_0000000000000",
			deviceId: DEVICE_ID,
			approvalId: "ap_0000000000000",
			np: base64UrlEncode(new Uint8Array(32)),
			nd: base64UrlEncode(new Uint8Array(32)),
			computerPub: COMPUTER_POINT,
			mode: "code",
			expiresAt: 1_800_000_000,
		});
		await rekeyAfterRevocation({
			hardware: hardware.hardware,
			storage: record.storage,
			pendingStorage: pending.storage,
		});
		expect(record.current()).toBeNull();
		expect(pending.current()).toBeNull();
		expect(hardware.deleteKey).toHaveBeenCalledOnce();
		expect(hardware.generateKey).toHaveBeenCalledOnce();
	});
});

describe("terminal-free pairing availability", () => {
	it("maps available, unavailable and unsupported answers", async () => {
		const available = endpointsMock();
		await expect(checkAvailability(available.endpoints)).resolves.toBe(
			"available",
		);
		const unavailable = endpointsMock({
			async pairAvailability() {
				return { available: false, reason: "no_operator_authority" };
			},
		});
		await expect(checkAvailability(unavailable.endpoints)).resolves.toBe(
			"unavailable",
		);
		const unsupported = endpointsMock({
			async pairAvailability() {
				return { available: false, reason: "unsupported" };
			},
		});
		await expect(checkAvailability(unsupported.endpoints)).resolves.toBe(
			"unsupported",
		);
	});
});

describe("filing a terminal-free pairing request", () => {
	it("claims with commit only, then reveals np and files the request", async () => {
		const { endpoints, calls } = endpointsMock();
		const hardware = hardwareMock();
		const pending = memoryPending();
		const outcome = await fileRequest({
			endpoints,
			name: "iPhone (2026-12-25)",
			platform: "ios",
			pendingStorage: pending.storage,
			hardware: hardware.hardware,
			randomBytes: fixedRandom(),
		});
		expect(outcome.kind).toBe("filed");
		if (outcome.kind !== "filed") return;
		const filed = outcome.pending;
		expect(filed.requestId).toMatch(REQUEST_ID_PATTERN);
		expect(filed.deviceId).toBe(DEVICE_ID);
		expect(filed.approvalId).toBe("appr_test");
		expect(filed.mode).toBe("confirm");
		expect(filed.computerPub).toBe(COMPUTER_POINT);
		expect(pending.current()).toEqual(filed);
		expect(calls.claim?.commit).toBe(sasCommit(new Uint8Array(32).fill(1)));
		expect(calls.file).toMatchObject({
			request_id: filed.requestId,
			spki: encodePoint(point()),
			commit: sasCommit(new Uint8Array(32).fill(1)),
			np: base64UrlEncode(new Uint8Array(32).fill(1)),
			name: "iPhone (2026-12-25)",
			platform: "ios",
		});
		expect(calls.file).not.toHaveProperty("privateKey");
		await expect(sasFor(filed, hardware.hardware)).resolves.toMatch(
			SAS_PATTERN,
		);
		expect(filed.expiresAt).toBeGreaterThan(Date.now() / 1000);
	});

	it("classifies the pending/rate-limit/revoked refusals", async () => {
		const hardware = hardwareMock();
		const pending = memoryPending();
		const busySame = endpointsMock({
			async pairRequestFile() {
				return {
					ok: false as const,
					refusal: {
						status: 409,
						code: "pair_request_pending",
						sameKey: true,
						requestId: "req_aaaaaaaaaaaaa",
					},
				};
			},
		});
		await expect(
			fileRequest({
				endpoints: busySame.endpoints,
				name: "Phone",
				platform: "android",
				pendingStorage: pending.storage,
				hardware: hardware.hardware,
				randomBytes: fixedRandom(),
			}),
		).resolves.toEqual({ kind: "busy_same", requestId: "req_aaaaaaaaaaaaa" });

		const busyOther = endpointsMock({
			async pairRequestFile() {
				return {
					ok: false as const,
					refusal: {
						status: 409,
						code: "pair_request_pending",
						sameKey: false,
					},
				};
			},
		});
		await expect(
			fileRequest({
				endpoints: busyOther.endpoints,
				name: "Phone",
				platform: "android",
				pendingStorage: pending.storage,
				hardware: hardware.hardware,
				randomBytes: fixedRandom(),
			}),
		).resolves.toEqual({ kind: "busy_other" });

		const limited = endpointsMock({
			async pairRequestFile() {
				return {
					ok: false as const,
					refusal: {
						status: 429,
						code: "pair_filing_rate_limited",
						retryAfterS: 90.2,
					},
				};
			},
		});
		await expect(
			fileRequest({
				endpoints: limited.endpoints,
				name: "Phone",
				platform: "android",
				pendingStorage: pending.storage,
				hardware: hardware.hardware,
				randomBytes: fixedRandom(),
			}),
		).resolves.toEqual({ kind: "rate_limited", retryAfterS: 91 });

		const limitedNoWait = endpointsMock({
			async pairRequestFile() {
				return {
					ok: false as const,
					refusal: { status: 429, code: "pair_filing_rate_limited" },
				};
			},
		});
		await expect(
			fileRequest({
				endpoints: limitedNoWait.endpoints,
				name: "Phone",
				platform: "android",
				pendingStorage: pending.storage,
				hardware: hardware.hardware,
				randomBytes: fixedRandom(),
			}),
		).resolves.toEqual({ kind: "rate_limited", retryAfterS: null });

		const revoked = endpointsMock({
			async pairRequestFile() {
				return {
					ok: false as const,
					refusal: { status: 422, code: "pair_device_revoked" },
				};
			},
		});
		const staleRecord = memoryRecord();
		await expect(
			fileRequest({
				endpoints: revoked.endpoints,
				name: "Phone",
				platform: "android",
				pendingStorage: pending.storage,
				storage: staleRecord.storage,
				hardware: hardware.hardware,
				randomBytes: fixedRandom(),
			}),
		).resolves.toEqual({ kind: "revoked" });
		expect(hardware.deleteKey).toHaveBeenCalledOnce();
		expect(hardware.generateKey).toHaveBeenCalledOnce();
		// Regression: leaving the old certificate beside the fresh key made
		// /pair hydration fail with key-mismatch instead of offering to pair.
		expect(staleRecord.current()).toBeNull();
		expect(pending.current()).toBeNull();

		const unavailable = endpointsMock({
			async pairRequestFile() {
				return {
					ok: false as const,
					refusal: { status: 422, code: "approval_anchor_unavailable" },
				};
			},
		});
		await expect(
			fileRequest({
				endpoints: unavailable.endpoints,
				name: "Phone",
				platform: "android",
				pendingStorage: pending.storage,
				hardware: hardware.hardware,
				randomBytes: fixedRandom(),
			}),
		).resolves.toEqual({ kind: "unavailable" });
	});

	it("maps a claim anchor refusal to unavailable and an unknown refusal to an error", async () => {
		const hardware = hardwareMock();
		const pending = memoryPending();
		const claimRefused = endpointsMock({
			async pairRequestClaim() {
				throw new RelayError("rejected", "no anchor", {
					status: 422,
					code: "approval_anchor_unavailable",
				});
			},
		});
		await expect(
			fileRequest({
				endpoints: claimRefused.endpoints,
				name: "Phone",
				platform: "ios",
				pendingStorage: pending.storage,
				hardware: hardware.hardware,
				randomBytes: fixedRandom(),
			}),
		).resolves.toEqual({ kind: "unavailable" });

		const unknown = endpointsMock({
			async pairRequestFile() {
				return {
					ok: false as const,
					refusal: { status: 422, code: "approval_invalid", message: "bad" },
				};
			},
		});
		await expect(
			fileRequest({
				endpoints: unknown.endpoints,
				name: "Phone",
				platform: "ios",
				pendingStorage: pending.storage,
				hardware: hardware.hardware,
				randomBytes: fixedRandom(),
			}),
		).rejects.toBeInstanceOf(PairingRefusalError);
	});
});

describe("completing and withdrawing a request", () => {
	it("fetches the certificate, stores the ready record and clears the pending request", async () => {
		const { endpoints } = endpointsMock();
		const hardware = hardwareMock();
		const pending = memoryPending();
		const filed = await fileRequest({
			endpoints,
			name: "iPhone",
			platform: "ios",
			pendingStorage: pending.storage,
			hardware: hardware.hardware,
			randomBytes: fixedRandom(),
		});
		if (filed.kind !== "filed") throw new Error("expected filed");
		let stored: unknown = null;
		const storage = {
			async read() {
				return null;
			},
			async write(record: unknown) {
				stored = record;
			},
			async clear() {},
		};
		const done = await completePairing({
			endpoints,
			hardware: hardware.hardware,
			storage: storage as never,
			pendingStorage: pending.storage,
			pending: filed.pending,
			now: () => NOW_MS,
		});
		expect(done.evaluation.kind).toBe("ready");
		expect(done.record.pending).toBe(false);
		expect(done.record.certificate).toBe(CERTIFICATE);
		expect(done.record.operatorKeyId).toBe(OPERATOR_KEY_ID);
		expect(stored).toEqual(done.record);
		expect(pending.current()).toBeNull();
	});

	it("signs the withdraw message with the device key and clears on success or 404", async () => {
		const hardware = hardwareMock();
		const cleared = vi.fn(async () => {});
		const pendingStorage: PendingPairStorage = {
			async read() {
				return null;
			},
			async write() {},
			clear: cleared,
		};
		const { endpoints, calls } = endpointsMock();
		await expect(
			withdrawRequest({
				endpoints,
				hardware: hardware.hardware,
				pendingStorage,
				requestId: "req_aaaaaaaaaaaaa",
			}),
		).resolves.toBe("withdrawn");
		expect(hardware.sign).toHaveBeenCalledWith(
			"lop.mobile.operator-device",
			new TextEncoder().encode("lop-pair-withdraw-v1req_aaaaaaaaaaaaa"),
		);
		expect(calls.withdraw?.requestId).toBe("req_aaaaaaaaaaaaa");
		expect(calls.withdraw?.sig).toBe(
			bytesToHex(
				new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02]),
			),
		);
		expect(cleared).toHaveBeenCalledTimes(1);

		const inProgress = endpointsMock({
			async pairWithdraw() {
				return {
					ok: false as const,
					status: 409,
					code: "approval_in_progress",
				};
			},
		});
		await expect(
			withdrawRequest({
				endpoints: inProgress.endpoints,
				hardware: hardware.hardware,
				pendingStorage,
				requestId: "req_aaaaaaaaaaaaa",
			}),
		).resolves.toBe("in_progress");
		expect(cleared).toHaveBeenCalledTimes(1);

		const gone = endpointsMock({
			async pairWithdraw() {
				return { ok: false as const, status: 404 };
			},
		});
		await expect(
			withdrawRequest({
				endpoints: gone.endpoints,
				hardware: hardware.hardware,
				pendingStorage,
				requestId: "req_aaaaaaaaaaaaa",
			}),
		).resolves.toBe("withdrawn");
		expect(cleared).toHaveBeenCalledTimes(2);
	});
});
