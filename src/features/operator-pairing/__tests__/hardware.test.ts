import { p256 } from "@noble/curves/nist.js";
import { HardwareKeyError } from "expo-hardware-key";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	AuthorityNotReadyError,
	planApprovalFailure,
	signApprovalProof,
} from "../approval";
import {
	bytesToHex,
	DEVICE_KEY_ALIAS,
	hexToBytes,
	uncompressedPoint,
} from "../crypto";
import {
	type HardwareKeyAdapter,
	hardwareErrorCode,
	loadOrCreateDevicePoint,
} from "../hardware";
import type { PairingStorage } from "../storage";
import { CHALLENGE, NOW_MS, readyRecord } from "./vectors";

/* Exercise the REAL bundled `expo-hardware-key` JS wrapper (`normalizeError`,
 * `HardwareKeyError.fromNative`, base64 conversion) by substituting ONLY its
 * native `ExpoHardwareKeyModule` object boundary with Expo's exact Android JS
 * rejection shape (`Error` with `.code = "ERR_UNEXPECTED"` and a message
 * embedding `ModuleException`'s `"KEY_...|..."` text). */

const h = vi.hoisted(() => {
	const path = process.getBuiltinModule(
		"node:path",
	) as typeof import("node:path");
	const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs");
	const { createRequire: req } = process.getBuiltinModule("node:module") as {
		createRequire: typeof import("node:module").createRequire;
	};
	const indexJs = req(import.meta.url).resolve("expo-hardware-key");
	const nativePath = path.join(
		fs.realpathSync(path.dirname(indexJs)),
		"ExpoHardwareKeyModule.js",
	);

	const scalarOne = () => {
		const b = new Uint8Array(32);
		b[31] = 1;
		return b;
	};

	const state = {
		keys: new Map<string, Uint8Array>(),
		fail: {} as Record<string, { code: string; message: string } | undefined>,
		counts: { getPublicKey: 0, generateKey: 0, sign: 0, deleteKey: 0 },
	};

	const expoReject = (fail: { code: string; message: string }) =>
		Object.assign(new Error(fail.message), { code: fail.code });

	const maybeFail = (method: string) => {
		const fail = state.fail[method];
		if (fail) throw expoReject(fail);
	};

	const androidModuleError = (
		code: string,
		method: string,
		detail: string,
	) => ({
		code: "ERR_UNEXPECTED",
		message: `Call to function 'ExpoHardwareKey.${method}' has been rejected.\n→ Caused by: expo.modules.hardwarekey.ModuleException: ${code}|${detail}`,
	});

	const b64Key = (scalar: Uint8Array) => {
		const pub = p256.getPublicKey(scalar, true);
		return Buffer.from(pub).toString("base64");
	};

	const boundary = {
		async getPublicKey(keyId: string) {
			state.counts.getPublicKey += 1;
			maybeFail("getPublicKey");
			const scalar = state.keys.get(keyId);
			if (!scalar) {
				throw expoReject(
					androidModuleError(
						"KEY_NOT_FOUND",
						"getPublicKey",
						`Key '${keyId}' not found`,
					),
				);
			}
			return {
				publicKeyBase64: b64Key(scalar),
				securityLevel: "trusted-execution",
			};
		},
		async generateKey(keyId: string) {
			state.counts.generateKey += 1;
			maybeFail("generateKey");
			if (state.keys.has(keyId)) {
				throw expoReject(
					androidModuleError(
						"KEY_ALREADY_EXISTS",
						"generateKey",
						`Key '${keyId}' already exists`,
					),
				);
			}
			const scalar = scalarOne();
			state.keys.set(keyId, scalar);
			return {
				publicKeyBase64: b64Key(scalar),
				securityLevel: "trusted-execution",
			};
		},
		async sign(keyId: string, dataBase64: string) {
			state.counts.sign += 1;
			maybeFail("sign");
			const scalar = state.keys.get(keyId);
			if (!scalar)
				throw expoReject(
					androidModuleError(
						"KEY_NOT_FOUND",
						"sign",
						`Key '${keyId}' not found`,
					),
				);
			const data = new Uint8Array(Buffer.from(dataBase64, "base64"));
			const sig = p256.sign(data, scalar, { format: "compact" });
			return Buffer.from(sig).toString("base64");
		},
		async deleteKey(keyId: string) {
			state.counts.deleteKey += 1;
			state.keys.delete(keyId);
		},
		async keyExists(keyId: string) {
			return state.keys.has(keyId);
		},
		async isHardwareBackedAvailable() {
			return true;
		},
	};

	return { nativePath, scalarOne, state, androidModuleError, boundary, b64Key };
});

vi.mock(h.nativePath, () => ({ default: h.boundary }));

const adapter = (await import(
	"expo-hardware-key"
)) as unknown as HardwareKeyAdapter;

beforeEach(() => {
	h.state.keys.clear();
	h.state.fail = {};
	h.state.counts = { getPublicKey: 0, generateKey: 0, sign: 0, deleteKey: 0 };
});

describe("hardwareErrorCode normalizer", () => {
	it("normalizes real HardwareKeyError from ERR_UNEXPECTED carrying KEY_NOT_FOUND| to KEY_NOT_FOUND", () => {
		const err = HardwareKeyError.fromNative(
			"ERR_UNEXPECTED",
			"Call to function 'ExpoHardwareKey.getPublicKey' has been rejected.\n→ Caused by: expo.modules.hardwarekey.ModuleException: KEY_NOT_FOUND|Key 'lop.mobile.operator-device' not found",
		);
		expect(err).toBeInstanceOf(HardwareKeyError);
		expect(err.code).toBe("UNKNOWN");
		expect(hardwareErrorCode(err)).toBe("KEY_NOT_FOUND");
	});

	it("passes clean patched-native codes through and searches cause chain on wrapper errors", () => {
		expect(hardwareErrorCode({ code: "KEY_ALREADY_EXISTS" })).toBe(
			"KEY_ALREADY_EXISTS",
		);
		const causeChain = Object.assign(
			new Error("outer wrapper failed", {
				cause: Object.assign(new Error("KEY_INVALIDATED|key invalidated"), {
					code: "ERR_UNEXPECTED",
				}),
			}),
			{ code: "ERR_UNEXPECTED" },
		);
		expect(hardwareErrorCode(causeChain)).toBe("KEY_INVALIDATED");
	});

	it("never matches bare codes without pipe, prose words, or glued identifiers", () => {
		const negatives = [
			"key not found in keystore",
			"NOT_FOUND",
			"Key KEY_NOT_FOUND failed",
			"FOO_KEY_NOT_FOUND|prefix glued to identifier",
			"UNKNOWN|opaque wrapper code",
		];
		for (const message of negatives) {
			const err = HardwareKeyError.fromNative("ERR_UNEXPECTED", message);
			expect(err.code).toBe("UNKNOWN");
			expect(hardwareErrorCode(err)).toBe("UNKNOWN");
		}
		expect(hardwareErrorCode(new Error("plain failure"))).toBeUndefined();
	});
});

describe("loadOrCreateDevicePoint with real expo-hardware-key wrapper on Android", () => {
	it("creates a fresh key once on ERR_UNEXPECTED KEY_NOT_FOUND and reuses it on the next call", async () => {
		const point1 = await loadOrCreateDevicePoint(adapter);
		const point2 = await loadOrCreateDevicePoint(adapter);

		expect(point1.length).toBe(65);
		expect(point1[0]).toBe(4);
		expect(bytesToHex(point1)).toBe(bytesToHex(point2));
		expect(h.state.counts.getPublicKey).toBe(2);
		expect(h.state.counts.generateKey).toBe(1);
	});

	it("recovers from an ERR_UNEXPECTED KEY_ALREADY_EXISTS generation race by re-reading the winner", async () => {
		const winnerScalar = hexToBytes(`${"0".repeat(63)}2`);
		const origGet = h.boundary.getPublicKey;
		const origGen = h.boundary.generateKey;
		let getCalls = 0;
		h.boundary.getPublicKey = async (keyId: string) => {
			getCalls += 1;
			if (getCalls === 1) {
				const f = h.androidModuleError(
					"KEY_NOT_FOUND",
					"getPublicKey",
					`Key '${keyId}' not found`,
				);
				throw Object.assign(new Error(f.message), { code: f.code });
			}
			return origGet(keyId);
		};
		h.boundary.generateKey = async (keyId: string) => {
			// Another concurrent claim won the race and installed the alias.
			h.state.keys.set(keyId, winnerScalar);
			h.state.counts.generateKey += 1;
			const f = h.androidModuleError(
				"KEY_ALREADY_EXISTS",
				"generateKey",
				`Key '${keyId}' already exists`,
			);
			throw Object.assign(new Error(f.message), { code: f.code });
		};
		try {
			const got = await loadOrCreateDevicePoint(adapter);
			expect(bytesToHex(got)).toBe(
				bytesToHex(uncompressedPoint(p256.getPublicKey(winnerScalar, false))),
			);
			expect(h.state.counts.generateKey).toBe(1);
			expect(getCalls).toBe(2);
		} finally {
			h.boundary.getPublicKey = origGet;
			h.boundary.generateKey = origGen;
		}
	});

	it("does NOT generate or delete a key for an unrelated UNKNOWN error mentioning key/NOT_FOUND in prose", async () => {
		h.state.fail.getPublicKey = {
			code: "ERR_UNEXPECTED",
			message:
				"Call to function 'ExpoHardwareKey.getPublicKey' has been rejected.\n→ Caused by: SecurityException: key NOT_FOUND in keystore index",
		};
		await expect(loadOrCreateDevicePoint(adapter)).rejects.toMatchObject({
			name: "HardwareKeyError",
			code: "UNKNOWN",
		});
		expect(h.state.counts.generateKey).toBe(0);
		expect(h.state.counts.deleteKey).toBe(0);
	});
});

describe("signApprovalProof on unusable Android hardware keys", () => {
	it("maps Android ERR_UNEXPECTED KEY_INVALIDATED on sign to key-unavailable with Pair remedy", async () => {
		// Scalar = 1 is secp256r1 generator point G, which vectors.ts CERTIFICATE binds.
		h.state.keys.set(DEVICE_KEY_ALIAS, h.scalarOne());
		h.state.fail.sign = {
			code: "ERR_UNEXPECTED",
			message:
				"Call to function 'ExpoHardwareKey.sign' has been rejected.\n→ Caused by: expo.modules.hardwarekey.ModuleException: KEY_INVALIDATED|Key 'lop.mobile.operator-device' was invalidated (new biometric enrolled)",
		};
		const storage: PairingStorage = {
			async read() {
				return readyRecord();
			},
			async write() {},
			async clear() {},
		};
		let caught: unknown;
		try {
			await signApprovalProof({
				sessionId: "session-abc",
				requestId: "req-1",
				challenge: CHALLENGE,
				storage,
				hardware: adapter,
				now: () => NOW_MS,
			});
		} catch (cause) {
			caught = cause;
		}
		expect(caught).toBeInstanceOf(AuthorityNotReadyError);
		expect((caught as AuthorityNotReadyError).reason).toBe("key-unavailable");
		expect(planApprovalFailure(caught)).toEqual({
			copyKey: "mobile.operator_pairing.approval_key_unavailable",
			pairRemedy: true,
		});
		expect(h.state.counts.sign).toBe(1);
		expect(h.state.counts.deleteKey).toBe(0);
	});

	it("leaves non-key hardware failures un-rekeyed and without a Pair prompt", async () => {
		h.state.keys.set(DEVICE_KEY_ALIAS, h.scalarOne());
		h.state.fail.sign = {
			code: "ERR_UNEXPECTED",
			message:
				"Call to function 'ExpoHardwareKey.sign' has been rejected.\n→ Caused by: java.lang.IllegalStateException: key operation interrupted",
		};
		const storage: PairingStorage = {
			async read() {
				return readyRecord();
			},
			async write() {},
			async clear() {},
		};
		let caught: unknown;
		try {
			await signApprovalProof({
				sessionId: "session-abc",
				requestId: "req-1",
				challenge: CHALLENGE,
				storage,
				hardware: adapter,
				now: () => NOW_MS,
			});
		} catch (cause) {
			caught = cause;
		}
		expect(caught).not.toBeInstanceOf(AuthorityNotReadyError);
		expect(planApprovalFailure(caught)).toEqual({ pairRemedy: false });
		expect(h.state.counts.deleteKey).toBe(0);
	});
});
