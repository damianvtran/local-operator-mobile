import {
	type webcrypto as CryptoTypes,
	createCipheriv,
	randomBytes,
} from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { nativePrivateCipher } from "./native-private-cipher";
import { SealedValue } from "./sealed-value";

const platform = vi.hoisted(() => ({ OS: "android" }));
vi.mock("react-native", () => ({ Platform: platform }));

/** Execute the production cipher adapter, not a replacement PrivateCipher.
 * Expo's AES surface is backed by Node WebCrypto here: async key import,
 * Uint8Array inputs, combined base64 output and authenticated additionalData
 * mirror the SDK 57 native contract. This is NOT native bridge proof. */
vi.mock("expo-crypto", async () => {
	const { webcrypto } = await import("node:crypto");
	class Data {
		constructor(readonly bytes: Uint8Array) {}
		static fromCombined(bytes: Uint8Array | string) {
			if (platform.OS === "ios") {
				// Preserve Swift's native decoder, particularly for large drafts.
				if (typeof bytes !== "string") throw new TypeError("expected base64");
				return new Data(Buffer.from(bytes, "base64"));
			}
			// SDK 57 forwards strings unchanged, but Android's ByteArray bridge
			// rejects them before decryption. Don't silently decode for the caller.
			if (!(bytes instanceof Uint8Array))
				throw new TypeError("expected Uint8Array");
			return new Data(bytes);
		}
		async combined(format: string) {
			expect(format).toBe("base64");
			return Buffer.from(this.bytes).toString("base64");
		}
	}
	return {
		AESEncryptionKey: {
			import: async (encoded: string, format: string) => {
				expect(format).toBe("hex");
				return webcrypto.subtle.importKey(
					"raw",
					Buffer.from(encoded, "hex"),
					"AES-GCM",
					false,
					["encrypt", "decrypt"],
				);
			},
		},
		AESSealedData: Data,
		aesEncryptAsync: async (
			plaintext: Uint8Array,
			key: CryptoTypes.CryptoKey,
			options: { nonce: { length: number }; additionalData: Uint8Array },
		) => {
			expect(plaintext).toBeInstanceOf(Uint8Array);
			expect(options.nonce).toEqual({ length: 12 });
			const nonce = webcrypto.getRandomValues(new Uint8Array(12));
			const ciphertext = await webcrypto.subtle.encrypt(
				{ name: "AES-GCM", iv: nonce, additionalData: options.additionalData },
				key,
				plaintext,
			);
			return new Data(Buffer.concat([nonce, new Uint8Array(ciphertext)]));
		},
		aesDecryptAsync: async (
			sealed: Data,
			key: CryptoTypes.CryptoKey,
			options: { additionalData: Uint8Array },
		) =>
			new Uint8Array(
				await webcrypto.subtle.decrypt(
					{
						name: "AES-GCM",
						iv: sealed.bytes.slice(0, 12),
						additionalData: options.additionalData,
					},
					key,
					sealed.bytes.slice(12),
				),
			),
	};
});

describe("actual native private cipher adapter against the SDK-shaped port", () => {
	it("opens an existing v1 startup record only for its original owner", async () => {
		// Construct the persisted format independently of the adapter: a change
		// to both seal and open must not strand existing drafts on upgrade.
		const key = randomBytes(32);
		const install = "synthetic-installation";
		const context = "startup/owner-a";
		const binding = JSON.stringify(["lo-mobile-private", 1, context]);
		const nonce = randomBytes(12);
		const writer = createCipheriv("aes-256-gcm", key, nonce);
		writer.setAAD(Buffer.from(JSON.stringify([install, binding])));
		const combined = Buffer.concat([
			nonce,
			writer.update("saved draft!"),
			writer.final(),
			writer.getAuthTag(),
		]);
		const record = (ciphertext: string) =>
			JSON.stringify({ version: 1, ciphertext });
		const encoded = combined.toString("base64");
		const saved = record(encoded);
		const reader = new SealedValue(
			await nativePrivateCipher(key.toString("hex"), install),
		);
		await expect(reader.decode(context, saved)).resolves.toBe("saved draft!");
		await expect(reader.decode("startup/owner-b", saved)).rejects.toThrow();
		combined[12] = (combined[12] ?? 0) ^ 1;
		for (const invalid of [
			"",
			"!!!!",
			"AQ==",
			encoded.slice(0, -2),
			`${encoded}\r\n\r\n`,
			combined.toString("base64"),
		]) {
			await expect(reader.decode(context, record(invalid))).rejects.toThrow();
		}
		await expect(reader.decode(context, saved)).resolves.toBe("saved draft!");
	});

	it("continues to open base64 natively on iOS", async () => {
		platform.OS = "ios";
		try {
			const cipher = await nativePrivateCipher("11".repeat(32), "fixture");
			const saved = await cipher.seal("hello", "startup/active");
			await expect(cipher.open(saved, "startup/active")).resolves.toBe("hello");
		} finally {
			platform.OS = "android";
		}
	});

	it("roundtrips long Unicode and a 341 KiB binary-sized base64 payload", async () => {
		const cipher = await nativePrivateCipher(
			"11".repeat(32),
			"synthetic-installation",
		);
		// Synthetic bytes exercise serialization size, not PNG decoding or a photo.
		const plaintext = JSON.stringify({
			text: "Draft 🧭 اردو 中文\n".repeat(100),
			image: Buffer.alloc(341 * 1024).toString("base64"),
		});
		const ciphertext = await cipher.seal(plaintext, "device/synthetic-record");
		expect(ciphertext).not.toContain("Draft");
		const reopened = await nativePrivateCipher(
			"11".repeat(32),
			"synthetic-installation",
		);
		expect(await reopened.open(ciphertext, "device/synthetic-record")).toBe(
			plaintext,
		);
		await expect(
			cipher.open(ciphertext, "device/other-record"),
		).rejects.toThrow();
		const other = await nativePrivateCipher(
			"11".repeat(32),
			"different-installation",
		);
		await expect(
			other.open(ciphertext, "device/synthetic-record"),
		).rejects.toThrow();
	});
});
