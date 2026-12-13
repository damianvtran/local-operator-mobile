import type { PrivateCipher } from "./sealed-value";

const BASE64_WHITESPACE = /\s/;

// Expo Crypto 57 forwards strings unchanged to fromCombined, but Android's
// ByteArray bridge requires Uint8Array. Decode on read only: v1 stays base64.
function combinedBytes(ciphertext: string): Uint8Array {
	// Both decoders tolerate whitespace and missing padding that neither
	// platform writes. Don't silently repair a damaged record.
	if (ciphertext.length % 4 !== 0 || BASE64_WHITESPACE.test(ciphertext))
		throw new Error("invalid private record encoding");
	if (typeof Uint8Array.fromBase64 === "function")
		return Uint8Array.fromBase64(ciphertext);
	// Older Hermes: as in image-upload, decode whole base64 groups at a time
	// so a large image draft never needs a second full-size binary string.
	const block = 64 * 1024;
	const padding = ciphertext.endsWith("==")
		? 2
		: ciphertext.endsWith("=")
			? 1
			: 0;
	const bytes = new Uint8Array((ciphertext.length / 4) * 3 - padding);
	let at = 0;
	for (let start = 0; start < ciphertext.length; start += block) {
		const part = atob(ciphertext.slice(start, start + block));
		for (let i = 0; i < part.length; i++) bytes[at++] = part.charCodeAt(i);
	}
	// An interior padded block must not silently leave zero-filled bytes.
	if (at !== bytes.length) throw new Error("invalid private record encoding");
	return bytes;
}

/** The platform implementation owns nonce generation and authentication tags.
 * Key material is a small SecureStore item, never the megabyte-sized draft. This
 * factory is native-only and lazy so a web/Node import cannot touch a keystore. */
export async function nativePrivateCipher(
	keyHex: string,
	installId: string,
): Promise<PrivateCipher> {
	const { AESEncryptionKey, AESSealedData, aesEncryptAsync, aesDecryptAsync } =
		await import("expo-crypto");
	const { Platform } = await import("react-native");
	const key = await AESEncryptionKey.import(keyHex, "hex");
	return {
		async seal(plaintext, associatedData) {
			const sealed = await aesEncryptAsync(
				new TextEncoder().encode(plaintext),
				key,
				{
					nonce: { length: 12 },
					additionalData: new TextEncoder().encode(
						JSON.stringify([installId, associatedData]),
					),
				},
			);
			return sealed.combined("base64");
		},
		async open(ciphertext, associatedData) {
			const plaintext = await aesDecryptAsync(
				// Keep iOS on the native decoder even for multi-megabyte drafts.
				AESSealedData.fromCombined(
					Platform.OS === "android" ? combinedBytes(ciphertext) : ciphertext,
				),
				key,
				{
					additionalData: new TextEncoder().encode(
						JSON.stringify([installId, associatedData]),
					),
				},
			);
			return new TextDecoder("utf-8").decode(plaintext);
		},
	};
}
