// biome-ignore-all lint/style/noNonNullAssertion: tuple parts are checked by the parsing assertion.
// biome-ignore-all lint/performance/useTopLevelRegex: assertion-only expressions are not hot paths.
import { describe, expect, it } from "vitest";
import {
	base64UrlDecode,
	base64UrlEncode,
	bytesToHex,
	deviceIdFor,
	encodePoint,
	hexToBytes,
	lengthPrefix,
	parseDeviceCertificate,
	rawSignatureToDer,
	signedMessageBytes,
	uncompressedPoint,
} from "./crypto";

const POINT_HEX =
	"046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
const COMPRESSED_HEX =
	"036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
const DEVICE_ID = "698bea63dc44a344663ff1429aea1084";
const CERTIFICATE =
	"bG9wLW9wZXJhdG9yLWRldmljZS12MQB7ImRldmljZV9pZCI6IjY5OGJlYTYzZGM0NGEzNDQ2NjNmZjE0MjlhZWExMDg0IiwiaXNzdWVkX2F0IjoxNzk5OTk5OTkwLCJsYWJlbCI6InN5bnRoZXRpYyIsIm5vdF9hZnRlciI6MTgwMDAwMDYwMCwic3BraSI6IkJHc1gwZkxoTEVKSC1Mem01V09rUVBKM0EzMkJMZXN6b1BTaE9VWFltTUtXVC1OQzR2NGFmNXVPNS10S2ZBLWVGaXZPTTFkck1WN095N1pBYURlX1VmVSIsInYiOjF9.c2ln";

// Independently derived with local_operator.operator.verify on 2026-12-18.
describe("operator protocol framing", () => {
	it("matches the Python approve message byte for byte", () => {
		const message = signedMessageBytes({
			action: "approve",
			sessionId: "session-abc",
			requestId: "approval-1",
			challenge: "ab".repeat(32),
		});
		expect(bytesToHex(message)).toBe(
			"6c6f702d6f70657261746f722d76310000000007617070726f76650000000b73657373696f6e2d6162630000000a617070726f76616c2d3100000040" +
				"6162".repeat(32),
		);
	});

	it("length-prefixes adjacent fields so their boundaries cannot shift", () => {
		const first = signedMessageBytes({
			action: "approve",
			sessionId: "ab",
			requestId: "c",
			challenge: "ab".repeat(32),
		});
		const second = signedMessageBytes({
			action: "approve",
			sessionId: "a",
			requestId: "bc",
			challenge: "ab".repeat(32),
		});
		expect(bytesToHex(first)).not.toBe(bytesToHex(second));
		expect(bytesToHex(lengthPrefix("ab"))).not.toBe(
			bytesToHex(lengthPrefix("a")),
		);
	});
});

describe("hardware point and signature encoding", () => {
	it("decompresses the hardware point and derives the Python device id", () => {
		const point = uncompressedPoint(hexToBytes(COMPRESSED_HEX));
		expect(bytesToHex(point)).toBe(POINT_HEX);
		expect(deviceIdFor(point)).toBe(DEVICE_ID);
		expect(base64UrlDecode(encodePoint(point))).toEqual(point);
	});

	it("round-trips base64url without Buffer and rejects non-canonical input", () => {
		for (const hex of ["", "00", "fffefd"]) {
			const value = hexToBytes(hex);
			expect(base64UrlDecode(base64UrlEncode(value))).toEqual(value);
		}
		expect(() => base64UrlDecode("AB")).toThrow("non-canonical");
		expect(() => base64UrlDecode("a")).toThrow("invalid base64url");
	});

	it("converts raw r||s to DER, including sign padding", () => {
		const raw = hexToBytes("00".repeat(64));
		raw[31] = 1;
		raw[63] = 2;
		expect(bytesToHex(rawSignatureToDer(raw))).toBe("3006020101020102");
		raw[0] = 0x80;
		expect(bytesToHex(rawSignatureToDer(raw))).toBe(
			"30260221008000000000000000000000000000000000000000000000000000000000000001020102",
		);
		expect(() => rawSignatureToDer(hexToBytes("00".repeat(63)))).toThrow(
			"64 raw bytes",
		);
	});
});

describe("device certificate fencing", () => {
	it("parses the independent Python certificate vector", () => {
		const certificate = parseDeviceCertificate(CERTIFICATE);
		expect(certificate.deviceId).toBe(DEVICE_ID);
		expect(bytesToHex(certificate.point)).toBe(POINT_HEX);
		expect(certificate.notAfter).toBe(1_800_000_600);
	});

	it("rejects a certificate whose statement was tampered with", () => {
		const [payload, signature] = CERTIFICATE.split(".");
		const bytes = base64UrlDecode(payload!);
		const text = new TextDecoder()
			.decode(bytes)
			.replace(DEVICE_ID, "0".repeat(32));
		const changed = `${base64UrlEncode(new TextEncoder().encode(text))}.${signature}`;
		expect(() => parseDeviceCertificate(changed)).toThrow(
			/id does not match|invalid/,
		);
	});

	it("rejects an upper-cased device_id that device_is_admitted would refuse", () => {
		const [payload, signature] = CERTIFICATE.split(".");
		const text = new TextDecoder()
			.decode(base64UrlDecode(payload!))
			.replace(DEVICE_ID, DEVICE_ID.toUpperCase());
		const changed = `${base64UrlEncode(new TextEncoder().encode(text))}.${signature}`;
		expect(() => parseDeviceCertificate(changed)).toThrow(/id does not match/);
	});
});
