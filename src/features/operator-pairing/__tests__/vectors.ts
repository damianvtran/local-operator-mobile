import type { PairingRecord } from "../authority";
import { encodePoint, hexToBytes } from "../crypto";

export const POINT_HEX =
	"046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
export const COMPRESSED_HEX =
	"036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
export const DEVICE_ID = "698bea63dc44a344663ff1429aea1084";
export const OPERATOR_KEY_ID = "ab".repeat(16);
export const CHALLENGE = "cd".repeat(32);
export const NOW_MS = 1_800_000_000_000;
export const CERTIFICATE =
	"bG9wLW9wZXJhdG9yLWRldmljZS12MQB7ImRldmljZV9pZCI6IjY5OGJlYTYzZGM0NGEzNDQ2NjNmZjE0MjlhZWExMDg0IiwiaXNzdWVkX2F0IjoxNzk5OTk5OTkwLCJsYWJlbCI6InN5bnRoZXRpYyIsIm5vdF9hZnRlciI6MTgwMDAwMDYwMCwic3BraSI6IkJHc1gwZkxoTEVKSC1Mem01V09rUVBKM0EzMkJMZXN6b1BTaE9VWFltTUtXVC1OQzR2NGFmNXVPNS10S2ZBLWVGaXZPTTFkck1WN095N1pBYURlX1VmVSIsInYiOjF9.c2ln";

export const point = () => hexToBytes(POINT_HEX);
export const compressedPoint = () => hexToBytes(COMPRESSED_HEX);

export function readyRecord(
	overrides: Partial<PairingRecord> = {},
): PairingRecord {
	return {
		version: 1,
		deviceId: DEVICE_ID,
		spki: encodePoint(point()),
		pending: false,
		deadline: NOW_MS + 600_000,
		certificate: CERTIFICATE,
		operatorKeyId: OPERATOR_KEY_ID,
		scope: ["approve"],
		exp: 1_800_000_600,
		name: "synthetic",
		authorityReady: true,
		...overrides,
	};
}
