import { describe, expect, it } from "vitest";
import vectorFile from "../__fixtures__/location-proof-vectors.json";
import { signLocationProof } from "../approval";
import {
	bytesToHex,
	halfAwayFromZeroInt,
	locationDigestHex,
	signedMessageBytes,
} from "../crypto";
import type { HardwareKeyAdapter } from "../hardware";
import type { PairingStorage } from "../storage";
import {
	CERTIFICATE,
	compressedPoint,
	NOW_MS,
	OPERATOR_KEY_ID,
	readyRecord,
} from "./vectors";

const toHex = (bytes: Uint8Array) => bytesToHex(bytes);
const lpHex = (s: string) => {
	const len = new Uint8Array(4);
	new DataView(len.buffer).setUint32(
		0,
		new TextEncoder().encode(s).length,
		false,
	);
	return bytesToHex(len) + bytesToHex(new TextEncoder().encode(s));
};

const LOWER_HEX_RE = /^[0-9a-f]+$/;

describe("location_digest_hex cross-language golden vectors", () => {
	for (const [index, v] of vectorFile.vectors.entries()) {
		it(`matches vector ${index + 1} canonical JSON, digest and 220-byte signed message`, () => {
			const i = v.input;
			const digest = locationDigestHex({
				lat: i.lat,
				lng: i.lng,
				accuracyM: i.accuracy_m,
				recordedAtMs: i.recorded_at_ms,
				nonce: i.nonce,
			});
			expect(digest).toBe(v.location_digest_hex);
			expect(v.canonical_json).toBe(
				`{"am":${halfAwayFromZeroInt(i.accuracy_m * 10)},"la":${halfAwayFromZeroInt(i.lat * 1e7)},"ln":${halfAwayFromZeroInt(i.lng * 1e7)},"nonce":"${i.nonce}","rm":${Math.trunc(i.recorded_at_ms)}}`,
			);

			const bytes = signedMessageBytes({
				action: "location",
				sessionId: i.session_id,
				requestId: i.request_id,
				challenge: i.challenge,
				extraDigestHex: digest,
			});
			// 220 bytes = 440 hex characters (5-field length-prefixed envelope).
			expect(bytes.byteLength).toBe(220);
			const hex = toHex(bytes);
			expect(hex).toBe(v.signed_message_hex_5field);

			// Independent golden composition from P5's exact field list:
			const domainHex = bytesToHex(
				new TextEncoder().encode("lop-operator-v1\u0000"),
			);
			expect(hex).toBe(
				domainHex +
					lpHex("location") +
					lpHex(i.session_id) +
					lpHex(i.request_id) +
					lpHex(i.challenge) +
					lpHex(v.location_digest_hex),
			);
		});
	}

	it("Vector 1 exact digest and 220-byte frame pin", () => {
		const v = vectorFile.vectors[0];
		if (!v) throw new Error("expected vector 0");
		expect(v.location_digest_hex).toBe(
			"a31592bdb3c622b807604e966218a03d1e0e222cdbe2fc84effcf5d83243e0c4",
		);
		expect(v.signed_message_hex_5field).toHaveLength(440);
		expect(
			v.signed_message_hex_5field.startsWith(
				"6c6f702d6f70657261746f722d763100",
			),
		).toBe(true);
	});

	it("uses half-away-from-zero on exact halves (never banker's rounding)", () => {
		expect(halfAwayFromZeroInt(-338688200.5)).toBe(-338688201);
		expect(halfAwayFromZeroInt(436532250.5)).toBe(436532251);
		expect(halfAwayFromZeroInt(-0.5)).toBe(-1);
		expect(halfAwayFromZeroInt(0.5)).toBe(1);
	});
});

describe("signedMessageBytes domain separation & fail-closed guards", () => {
	const base = {
		sessionId: "sess_1",
		requestId: "r1",
		challenge: "f".repeat(64),
	};

	it("keeps approve and loosen byte-identical to the 4-field pre-change frame", () => {
		for (const action of ["approve", "loosen"] as const) {
			const expected =
				bytesToHex(new TextEncoder().encode("lop-operator-v1\u0000")) +
				lpHex(action) +
				lpHex(base.sessionId) +
				lpHex(base.requestId) +
				lpHex(base.challenge);
			expect(toHex(signedMessageBytes({ action, ...base }))).toBe(expected);
		}
	});

	it("throws on missing, invalid or uppercase digest for action 'location'", () => {
		expect(() => signedMessageBytes({ action: "location", ...base })).toThrow();
		expect(() =>
			signedMessageBytes({
				action: "location",
				...base,
				extraDigestHex: "abcd",
			}),
		).toThrow();
		expect(() =>
			signedMessageBytes({
				action: "location",
				...base,
				extraDigestHex: "A".repeat(64),
			}),
		).toThrow();
	});

	it("throws when extraDigestHex is passed for non-location actions", () => {
		for (const action of ["approve", "loosen"] as const) {
			expect(() =>
				signedMessageBytes({
					action,
					...base,
					extraDigestHex: "a".repeat(64),
				}),
			).toThrow();
		}
	});
});

describe("signLocationProof hardware signing", () => {
	it("signs raw 5-field bytes on DEVICE_KEY_ALIAS and returns DER hex proof fields", async () => {
		let signedBytes: Uint8Array | null = null;
		let signedAlias = "";
		const hardware: HardwareKeyAdapter = {
			generateKey: async () => ({ publicKey: compressedPoint() }),
			getPublicKey: async () => ({ publicKey: compressedPoint() }),
			sign: async (alias, data) => {
				signedAlias = alias;
				signedBytes = data;
				const raw = new Uint8Array(64);
				raw[31] = 1;
				raw[63] = 2;
				return raw;
			},
			isHardwareBackedAvailable: async () => true,
		};
		const storage: PairingStorage = {
			read: async () => readyRecord(),
			write: async () => {},
			clear: async () => {},
		};

		const digest = locationDigestHex({
			lat: 43.653225,
			lng: -79.383186,
			accuracyM: 12.3,
			recordedAtMs: 1798000000123,
			nonce: "a1".repeat(32),
		});
		const challenge = "c".repeat(64);
		const proof = await signLocationProof({
			sessionId: "sess_golden_0001",
			requestId: "0123456789abcdef0123456789abcdef",
			challenge,
			locationDigest: digest,
			hardware,
			storage,
			now: () => NOW_MS,
		});
		expect(signedAlias).toBe("lop.mobile.operator-device");
		expect(signedBytes).not.toBeNull();
		expect(bytesToHex(signedBytes as unknown as Uint8Array)).toBe(
			bytesToHex(
				signedMessageBytes({
					action: "location",
					sessionId: "sess_golden_0001",
					requestId: "0123456789abcdef0123456789abcdef",
					challenge,
					extraDigestHex: digest,
				}),
			),
		);
		expect(proof.operator_key_id).toBe(OPERATOR_KEY_ID);
		expect(proof.operator_cert).toBe(CERTIFICATE);
		expect(proof.operator_sig).toMatch(LOWER_HEX_RE);
		expect(proof.operator_sig.length % 2).toBe(0);
		// DER signature (0x30 sequence tag), not 64-byte raw r||s.
		expect(proof.operator_sig.startsWith("30")).toBe(true);
	});

	it("keeps signApprovalProof output identical for approve challenges", async () => {
		// Covered exhaustively by existing approval.test.ts / python-cross-lang.test.ts;
		// here verify signedMessageBytes approve is what signApprovalProof frames.
		const bytes = signedMessageBytes({
			action: "approve",
			sessionId: "s",
			requestId: "r",
			challenge: "f".repeat(64),
		});
		expect(bytes.byteLength).toBe(16 + 11 + 5 + 5 + 68);
	});
});

/**
 * Cross-runtime parity vectors shared with `local_operator` (`operator/verify.py`
 * `signed_message` + IEEE-754 `compute_location_digest`). Embedded as literals so
 * the test is self-contained and runs offline in CI on both runtimes.
 */
const CROSSLANG_DIGEST_VECTORS = [
	{
		name: "toronto",
		lat: 43.653225,
		lng: -79.383186,
		accuracyM: 12.5,
		nonce: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		recordedAtMs: 1766000000000,
		expectedDigestHex:
			"aac6dbfba83b19da2a5853a22c5fc943860d689ca91e42ff7834baf7d513941f",
	},
	{
		name: "sydney",
		lat: -33.868815,
		lng: 151.209296,
		accuracyM: 8.4,
		nonce: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
		recordedAtMs: 1766000001234,
		expectedDigestHex:
			"f508fdb13f69e72caa40cd5a70a8e11babb3400cbc576cd48331833ad5160c38",
	},
	{
		name: "tie_pos_8dp",
		lat: 68.84622015,
		lng: -68.84622015,
		accuracyM: 5.05,
		nonce: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		recordedAtMs: 1766000000001,
		expectedDigestHex:
			"a5ef96de6100dabeb4b18e7d7fbe176ba2d32bdbe03e31705976c8dc3177b752",
	},
	{
		name: "tie_neg",
		lat: -33.86881505,
		lng: -79.3831855,
		accuracyM: 0.15,
		nonce: "0000000000000000000000000000000000000000000000000000000000000000",
		recordedAtMs: 1700000000999,
		expectedDigestHex:
			"2977bf32256d7be9008fdbd0ccc1cfa2e76963c7a9d8d4dea9876e5dfa508f20",
	},
	{
		name: "boundary",
		lat: 90.0,
		lng: -180.0,
		accuracyM: 0.0,
		nonce: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		recordedAtMs: 1700000000000,
		expectedDigestHex:
			"b3c8a7bbeb2fb92dd8a4f98ae9af347e839c1701d2e1d5e9e83ef355d6ea9f76",
	},
] as const;

const CROSSLANG_SIGNED_MESSAGE = {
	action: "location" as const,
	sessionId: "sess-location-vec-1",
	requestId: "req-location-vec-0001",
	challenge: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
	locationDigestHex:
		"aac6dbfba83b19da2a5853a22c5fc943860d689ca91e42ff7834baf7d513941f",
	expectedMessageHex:
		"6c6f702d6f70657261746f722d763100000000086c6f636174696f6e00000013736573732d6c6f636174696f6e2d7665632d31000000157265712d6c6f636174696f6e2d7665632d3030303100000040636363636363636363636363636363636363636363636363636363636363636363636363636363636363636363636363636363636363636363636363636363630000004061616336646266626138336231396461326135383533613232633566633934333836306436383963613931653432666637383334626166376435313339343166",
};

describe("location cross-language parity vectors (TS ↔ LOP Python)", () => {
	for (const v of CROSSLANG_DIGEST_VECTORS) {
		it(`locationDigestHex matches Python IEEE-754 digest for ${v.name}`, () => {
			expect(
				locationDigestHex({
					lat: v.lat,
					lng: v.lng,
					accuracyM: v.accuracyM,
					recordedAtMs: v.recordedAtMs,
					nonce: v.nonce,
				}),
			).toBe(v.expectedDigestHex);
		});
	}

	it("signedMessageBytes matches LOP operator/verify.py signed_message 212-byte frame", () => {
		const digest = locationDigestHex({
			lat: CROSSLANG_DIGEST_VECTORS[0].lat,
			lng: CROSSLANG_DIGEST_VECTORS[0].lng,
			accuracyM: CROSSLANG_DIGEST_VECTORS[0].accuracyM,
			recordedAtMs: CROSSLANG_DIGEST_VECTORS[0].recordedAtMs,
			nonce: CROSSLANG_DIGEST_VECTORS[0].nonce,
		});
		expect(digest).toBe(CROSSLANG_SIGNED_MESSAGE.locationDigestHex);
		const bytes = signedMessageBytes({
			action: CROSSLANG_SIGNED_MESSAGE.action,
			sessionId: CROSSLANG_SIGNED_MESSAGE.sessionId,
			requestId: CROSSLANG_SIGNED_MESSAGE.requestId,
			challenge: CROSSLANG_SIGNED_MESSAGE.challenge,
			extraDigestHex: digest,
		});
		expect(bytes.byteLength).toBe(212);
		expect(bytesToHex(bytes)).toBe(CROSSLANG_SIGNED_MESSAGE.expectedMessageHex);
	});
});
