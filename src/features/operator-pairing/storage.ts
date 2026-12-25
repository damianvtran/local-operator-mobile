import {
	expoSecureStore,
	type SecureStoreAdapter,
	type SecureStoreOptions,
	thisDeviceOnlyAccessibility,
} from "@/connection/storage";
import type { PairingRecord } from "./authority";
import { base64UrlDecode, deviceIdFor } from "./crypto";

const DEVICE_ID = /^[0-9a-f]{32}$/i;
const STORAGE_KEY = "lop.mobile.operator-pairing";
const MAX_STORED_CHARS = 2048;

export interface PairingStorage {
	read(): Promise<PairingRecord | null>;
	write(record: PairingRecord): Promise<void>;
	clear(): Promise<void>;
}

export function parsePairingRecord(raw: string): PairingRecord | null {
	try {
		const value = JSON.parse(raw) as Record<string, unknown>;
		if (
			value.version !== 1 ||
			typeof value.deviceId !== "string" ||
			!DEVICE_ID.test(value.deviceId) ||
			typeof value.spki !== "string" ||
			typeof value.pending !== "boolean" ||
			!Number.isSafeInteger(value.deadline) ||
			(value.certificate !== undefined &&
				typeof value.certificate !== "string") ||
			(value.operatorKeyId !== undefined &&
				typeof value.operatorKeyId !== "string") ||
			(value.scope !== undefined &&
				(!Array.isArray(value.scope) ||
					!value.scope.every((scope) => typeof scope === "string"))) ||
			(value.exp !== undefined && !Number.isSafeInteger(value.exp)) ||
			(value.name !== undefined && typeof value.name !== "string") ||
			(value.authorityReady !== undefined &&
				typeof value.authorityReady !== "boolean")
		)
			return null;
		const point = base64UrlDecode(value.spki);
		if (deviceIdFor(point) !== value.deviceId.toLowerCase()) return null;
		return value as unknown as PairingRecord;
	} catch {
		return null;
	}
}

/** SecureStore is used for the small PUBLIC metadata record, never for a private
 * key. It is deliberately outside SECURE_KEYS' credential purge: like the existing
 * web pairing certificate, this public proof survives an account sign-out while
 * the non-exportable hardware key remains in its own platform store. */
export function createPairingStorage(
	adapter: SecureStoreAdapter,
	options: SecureStoreOptions = {},
): PairingStorage {
	return {
		async read() {
			const raw = await adapter.getItemAsync(STORAGE_KEY, options);
			return raw === null ? null : parsePairingRecord(raw);
		},
		async write(record) {
			const raw = JSON.stringify(record);
			if (raw.length > MAX_STORED_CHARS)
				throw new Error("pairing metadata exceeds the secure-store size bound");
			await adapter.setItemAsync(STORAGE_KEY, raw, options);
		},
		async clear() {
			await adapter.deleteItemAsync(STORAGE_KEY, options);
		},
	};
}

let defaultStorage: Promise<PairingStorage> | null = null;

/** Lazy, like the connection adapters, so Node contract tests never load Expo. */
export function defaultPairingStorage(): Promise<PairingStorage> {
	defaultStorage ??= (async () => {
		const [adapter, keychainAccessible] = await Promise.all([
			expoSecureStore(),
			thisDeviceOnlyAccessibility(),
		]);
		return createPairingStorage(adapter, { keychainAccessible });
	})();
	return defaultStorage;
}
