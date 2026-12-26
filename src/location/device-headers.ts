/** Phone→daemon identity and sensor capability advertisement.
 *
 * Mobile talks to `lop mobile` over stateless HTTP + SSE (no phone→daemon
 * WebSocket hello frame), so the host learns which device is calling and what
 * app capabilities it holds from explicit headers on authenticated requests:
 * - `X-Lop-Device`: the phone's push `install_id` (already used by daemon push
 *   routes — daemon can cross-check it against its own `push_devices` registry).
 * - `X-Lop-Operator-Device-Id`: paired hardware-key device id (32 hex, derived
 *   from the device's public point), present only once pairing exists.
 * - `X-Lop-App-Capabilities`: comma-separated app capability tokens, carrying
 *   `location_sensor_v1` ONLY after `expo-location` native module loads.
 *
 * Pure and dependency-free so Node tests verify exact header shapes. */

export const LOCATION_SENSOR_CAPABILITY = "location_sensor_v1";

export interface DeviceIdentityFacts {
	installId?: string | null;
	pushDeviceId?: string | null;
	operatorDeviceId?: string | null;
}

/** Candidate ids this phone legitimately answers to when matching a prompt's
 *  `target_device_id` or a consent summary's `this_device_id`. */
export function knownLocalDeviceIds(facts: DeviceIdentityFacts): Set<string> {
	const ids = new Set<string>();
	for (const value of [
		facts.installId,
		facts.pushDeviceId,
		facts.operatorDeviceId,
	]) {
		if (typeof value === "string" && value.length > 0) ids.add(value);
	}
	return ids;
}

export function isTargetDeviceMatch(
	targetDeviceId: string | null | undefined,
	localIds: ReadonlySet<string>,
): boolean {
	if (targetDeviceId === null || targetDeviceId === undefined) return true;
	if (typeof targetDeviceId !== "string" || targetDeviceId.length === 0)
		return false;
	return localIds.has(targetDeviceId);
}

export function buildLocationDeviceHeaders(
	facts: DeviceIdentityFacts,
	sensorAvailable: boolean,
): Record<string, string> {
	const headers: Record<string, string> = {};
	if (typeof facts.installId === "string" && facts.installId.length > 0) {
		headers["X-Lop-Device"] = facts.installId;
	}
	if (
		typeof facts.operatorDeviceId === "string" &&
		facts.operatorDeviceId.length > 0
	) {
		headers["X-Lop-Operator-Device-Id"] = facts.operatorDeviceId;
	}
	if (sensorAvailable) {
		headers["X-Lop-App-Capabilities"] = LOCATION_SENSOR_CAPABILITY;
	}
	return headers;
}

let cachedSensorAvailable: Promise<boolean> | null = null;

/** Resolves native sensor availability once per process so capability headers
 *  never depend on how many renders mounted. */
export function cachedSensorAvailability(
	probe: () => Promise<boolean>,
): Promise<boolean> {
	if (cachedSensorAvailable === null) {
		cachedSensorAvailable = probe()
			.then((ok) => ok === true)
			.catch(() => false);
	}
	return cachedSensorAvailable;
}

export function resetSensorAvailabilityForTests(): void {
	cachedSensorAvailable = null;
	headerSnapshot = {};
}

/** Synchronous header snapshot read by `src/relay/endpoints.ts` on SSE stream
 *  connects and location command POSTs. Populated asynchronously once local
 *  identity storage and native sensor availability have resolved, so this
 *  module stays pure and importable in Node (no `expo-*` imports here). */
let headerSnapshot: Record<string, string> = {};

export function publishLocationCapabilityHeaders(
	headers: Record<string, string>,
): void {
	headerSnapshot = { ...headers };
}

export function locationCapabilityHeadersSnapshot(): Record<string, string> {
	return { ...headerSnapshot };
}
