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
const PENDING_KEY = "lop.mobile.operator-pair-pending";
const MAX_STORED_CHARS = 2048;
const REQUEST_ID = /^req_[0-9a-hjkmnp-tv-z]{13}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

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
			typeof value.deadline !== "number" ||
			!Number.isFinite(value.deadline) ||
			value.deadline < 0 ||
			(value.certificate !== undefined &&
				typeof value.certificate !== "string") ||
			(value.operatorKeyId !== undefined &&
				typeof value.operatorKeyId !== "string") ||
			(value.scope !== undefined &&
				(!Array.isArray(value.scope) ||
					!value.scope.every((scope) => typeof scope === "string"))) ||
			(value.exp !== undefined &&
				(typeof value.exp !== "number" || !Number.isFinite(value.exp))) ||
			(value.name !== undefined && typeof value.name !== "string") ||
			(value.authorityReady !== undefined &&
				typeof value.authorityReady !== "boolean")
		)
			return null;
		const point = base64UrlDecode(value.spki);
		if (deviceIdFor(point) !== value.deviceId.toLowerCase()) return null;
		/* Python's `expires_at` is a float (`time.time() + ttl`), so earlier builds
		 * persisted fractional `deadline` values. Normalize finite numbers down to
		 * whole milliseconds on read so those records self-heal instead of reading
		 * back as `null` and wiping the pairing. Flooring never extends expiry. */
		return {
			...(value as unknown as PairingRecord),
			deadline: Math.floor(value.deadline),
			...(value.exp !== undefined
				? { exp: Math.floor(value.exp as number) }
				: {}),
		};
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
			if (!Number.isFinite(record.deadline))
				throw new Error("pairing deadline must be a finite timestamp");
			const raw = JSON.stringify({
				...record,
				deadline: Math.floor(record.deadline),
				...(record.exp !== undefined ? { exp: Math.floor(record.exp) } : {}),
			});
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

export type PairMode = "confirm" | "code";

/** The filed request a reload resumes or withdraws. Holds `np` because the SAS
 * is recomputed from it on resume; by the time it is stored it has already been
 * revealed to the computer, so it is no longer a secret. Public metadata only. */
export interface PendingPair {
	version: 1;
	requestId: string;
	deviceId: string;
	approvalId: string;
	/** base64url of the phone's 32-byte SAS nonce. */
	np: string;
	/** base64url of the computer's 32-byte SAS nonce. */
	nd: string;
	/** base64url uncompressed P-256 operator point. */
	computerPub: string;
	mode: PairMode;
	/** Epoch seconds after which the computer stops accepting the request. */
	expiresAt: number;
}

export function parsePendingPair(raw: string): PendingPair | null {
	try {
		if (raw.length > MAX_STORED_CHARS) return null;
		const value = JSON.parse(raw) as Record<string, unknown>;
		if (
			value.version !== 1 ||
			typeof value.requestId !== "string" ||
			!REQUEST_ID.test(value.requestId) ||
			typeof value.deviceId !== "string" ||
			!DEVICE_ID.test(value.deviceId) ||
			typeof value.approvalId !== "string" ||
			value.approvalId.length === 0 ||
			value.approvalId.length > 128 ||
			typeof value.np !== "string" ||
			!BASE64URL.test(value.np) ||
			typeof value.nd !== "string" ||
			!BASE64URL.test(value.nd) ||
			typeof value.computerPub !== "string" ||
			!BASE64URL.test(value.computerPub) ||
			(value.mode !== "confirm" && value.mode !== "code") ||
			typeof value.expiresAt !== "number" ||
			!Number.isFinite(value.expiresAt) ||
			value.expiresAt < 0
		)
			return null;
		if (base64UrlDecode(value.np).length !== 32) return null;
		if (base64UrlDecode(value.nd).length !== 32) return null;
		if (base64UrlDecode(value.computerPub).length !== 65) return null;
		return value as unknown as PendingPair;
	} catch {
		return null;
	}
}

export interface PendingPairStorage {
	read(): Promise<PendingPair | null>;
	write(pending: PendingPair): Promise<void>;
	clear(): Promise<void>;
}

/** Pending request storage, separate from the certificate record: filing never
 * overwrites an existing valid certificate, and settling clears only this key. */
export function createPendingPairStorage(
	adapter: SecureStoreAdapter,
	options: SecureStoreOptions = {},
): PendingPairStorage {
	return {
		async read() {
			const raw = await adapter.getItemAsync(PENDING_KEY, options);
			return raw === null ? null : parsePendingPair(raw);
		},
		async write(pending) {
			const raw = JSON.stringify(pending);
			if (raw.length > MAX_STORED_CHARS)
				throw new Error("pending pairing exceeds the secure-store size bound");
			await adapter.setItemAsync(PENDING_KEY, raw, options);
		},
		async clear() {
			await adapter.deleteItemAsync(PENDING_KEY, options);
		},
	};
}

let defaultPendingStorage: Promise<PendingPairStorage> | null = null;

export function defaultPendingPairStorage(): Promise<PendingPairStorage> {
	defaultPendingStorage ??= (async () => {
		const [adapter, keychainAccessible] = await Promise.all([
			expoSecureStore(),
			thisDeviceOnlyAccessibility(),
		]);
		return createPendingPairStorage(adapter, { keychainAccessible });
	})();
	return defaultPendingStorage;
}
