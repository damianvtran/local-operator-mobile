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

function errorCode(cause: unknown): string | undefined {
	return typeof cause === "object" && cause !== null && "code" in cause
		? String((cause as { code: unknown }).code)
		: undefined;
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
		if (errorCode(cause) !== "KEY_NOT_FOUND") throw cause;
	}
	try {
		return uncompressedPoint(
			(await adapter.generateKey(DEVICE_KEY_ALIAS)).publicKey,
		);
	} catch (cause) {
		if (errorCode(cause) !== "KEY_ALREADY_EXISTS") throw cause;
		return existingDevicePoint(adapter);
	}
}

/** Delete the hardware key so a revoked phone can pair again under a fresh key. */
export async function forgetDeviceKey(
	adapter: HardwareKeyAdapter,
): Promise<void> {
	await adapter.deleteKey?.(DEVICE_KEY_ALIAS);
}
