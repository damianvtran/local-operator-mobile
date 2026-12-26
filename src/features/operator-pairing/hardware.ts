import { DEVICE_KEY_ALIAS, uncompressedPoint } from "./crypto";

type DeviceBytes = ReturnType<typeof uncompressedPoint>;

export interface HardwarePublicKey {
	publicKey: DeviceBytes;
}

/** The exact expo-hardware-key surface used here, injected at the platform edge
 * so protocol and negative-path tests never need a native runtime. */
export interface HardwareKeyAdapter {
	generateKey(keyId: string): Promise<HardwarePublicKey>;
	getPublicKey(keyId: string): Promise<HardwarePublicKey>;
	sign(keyId: string, data: DeviceBytes): Promise<DeviceBytes>;
	deleteKey?(keyId: string): Promise<void>;
	isHardwareBackedAvailable(): Promise<boolean>;
}

let defaultAdapter: Promise<HardwareKeyAdapter> | null = null;

export function nativeHardwareKey(): Promise<HardwareKeyAdapter> {
	defaultAdapter ??= import("expo-hardware-key") as Promise<HardwareKeyAdapter>;
	return defaultAdapter;
}

/** Specific codes from expo-hardware-key's `HardwareKeyErrorCode` (`UNKNOWN` is
 * excluded: matching it from text would treat generic wrapper failures as a
 * concrete keystore state). Declared locally so this module never imports
 * `expo-hardware-key` at module scope and pulls its native bridge into Node. */
const KNOWN_HARDWARE_CODES = [
	"KEY_NOT_FOUND",
	"KEY_ALREADY_EXISTS",
	"BIOMETRIC_CANCELLED",
	"BIOMETRIC_LOCKOUT",
	"BIOMETRIC_NOT_ENROLLED",
	"KEY_INVALIDATED",
	"HARDWARE_UNAVAILABLE",
	"NOT_SUPPORTED",
] as const;

const KNOWN_HARDWARE_SET: ReadonlySet<string> = new Set(KNOWN_HARDWARE_CODES);

/* Unpatched Android `ModuleException` formats `"$errorCode|$errorMessage"` and
 * Expo Modules Core wraps it as an `ERR_UNEXPECTED` rejection whose message is
 * `"Call to function ... has been rejected.\n→ Caused by: ... KEY_NOT_FOUND|..."`.
 * Requiring an exact known code immediately followed by `|` (and not preceded by
 * an identifier character) recovers the real code from that wrapper while never
 * matching prose that merely mentions "key", "NOT_FOUND" or a bare code word. */
const EMBEDDED_HARDWARE_CODE = new RegExp(
	`(?:^|[^A-Z0-9_])(${KNOWN_HARDWARE_CODES.join("|")})\\|`,
);

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** Normalize a native key failure across both patched and unpatched bridges.
 * On patched Android `err.code` is already `KEY_NOT_FOUND` and friends; on iOS
 * it always was. On unpatched Android `HardwareKeyError.fromNative` maps Expo's
 * `ERR_UNEXPECTED` to `UNKNOWN`, so the embedded `<CODE>|` prefix in the cause
 * message is the only faithful signal left. */
export function hardwareErrorCode(cause: unknown): string | undefined {
	if (!isObject(cause)) return undefined;
	const direct = cause.code;
	if (typeof direct === "string" && KNOWN_HARDWARE_SET.has(direct))
		return direct;

	const seen = new Set<unknown>();
	let node: unknown = cause;
	for (
		let depth = 0;
		depth < 8 && isObject(node) && !seen.has(node);
		depth += 1
	) {
		seen.add(node);
		if (typeof node.code === "string" && KNOWN_HARDWARE_SET.has(node.code))
			return node.code;
		if (typeof node.message === "string") {
			const match = EMBEDDED_HARDWARE_CODE.exec(node.message);
			if (match?.[1]) return match[1];
		}
		node = node.cause;
	}

	return typeof direct === "string" ? direct : undefined;
}

/** Read the existing hardware key only. Approval must never mint a replacement
 * key implicitly; doing so would invalidate the certificate the operator signed. */
export async function existingDevicePoint(
	adapter: HardwareKeyAdapter,
): Promise<DeviceBytes> {
	return uncompressedPoint(
		(await adapter.getPublicKey(DEVICE_KEY_ALIAS)).publicKey,
	);
}

/** Claim is the only path allowed to create the hardware key. A concurrent claim
 * that loses the generation race re-reads the winner instead of exporting or
 * replacing any key material. */
export async function loadOrCreateDevicePoint(
	adapter: HardwareKeyAdapter,
): Promise<DeviceBytes> {
	try {
		return await existingDevicePoint(adapter);
	} catch (cause) {
		if (hardwareErrorCode(cause) !== "KEY_NOT_FOUND") throw cause;
	}
	try {
		return uncompressedPoint(
			(await adapter.generateKey(DEVICE_KEY_ALIAS)).publicKey,
		);
	} catch (cause) {
		if (hardwareErrorCode(cause) !== "KEY_ALREADY_EXISTS") throw cause;
		return existingDevicePoint(adapter);
	}
}

/** Delete the hardware key so a revoked phone can pair again under a fresh key. */
export async function forgetDeviceKey(
	adapter: HardwareKeyAdapter,
): Promise<void> {
	await adapter.deleteKey?.(DEVICE_KEY_ALIAS);
}
