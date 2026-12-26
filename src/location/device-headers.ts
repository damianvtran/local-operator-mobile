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
	/** Push `device_key` secret paired with `install_id` (`X-Lop-Device-Key`).
	 *  Used ONLY in HTTP headers to prove custody of `X-Lop-Device` — NEVER added
	 *  to `knownLocalDeviceIds`, logged, or placed in URLs/errors/state. */
	deviceKey?: string | null;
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
	if (typeof facts.deviceKey === "string" && facts.deviceKey.length > 0) {
		headers["X-Lop-Device-Key"] = facts.deviceKey;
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
	bootstrapPromise = null;
	bootstrapLoader = null;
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

type HeaderBootstrapLoader = () => Promise<Record<string, string>>;
let bootstrapLoader: HeaderBootstrapLoader | null = null;
let defaultLoader: HeaderBootstrapLoader | null = null;
let bootstrapPromise: Promise<Record<string, string>> | null = null;

/** Module-level default loader registered by `local-identity.ts` (keeps this
 *  file free of `local-identity` imports so pure Node/tools graphs stay clean). */
export function registerDefaultLocationHeaderLoader(
	loader: HeaderBootstrapLoader,
): void {
	defaultLoader = loader;
}

/** Test seam (and explicit bootstrap override) for the identity/sensor header loader. */
export function registerLocationHeaderBootstrap(
	loader: HeaderBootstrapLoader | null,
): void {
	bootstrapLoader = loader;
	bootstrapPromise = null;
}

/**
 * Resolves `X-Lop-Device` + `X-Lop-App-Capabilities` ONCE before a session SSE
 * opens (or returns early if a previous bootstrap already ran), bounded by
 * `timeoutMs` so a slow keystore can never hang a stream. Populating `headerSnapshot`
 * here is what lets daemon `api_session_events` record this phone's
 * `location_sensor_v1` capability on cold start before the first `places` call.
 */
export function ensureLocationCapabilityHeaders(
	timeoutMs = 1_200,
): Promise<Record<string, string>> {
	if (bootstrapPromise === null) {
		const load = bootstrapLoader ?? defaultLoader;
		if (load === null) {
			return Promise.resolve(locationCapabilityHeadersSnapshot());
		}
		bootstrapPromise = load()
			.then((headers) => {
				if (
					headers !== null &&
					typeof headers === "object" &&
					Object.keys(headers).length > 0
				) {
					// Prefer a snapshot already refreshed by a direct caller if present.
					if (Object.keys(headerSnapshot).length === 0) {
						headerSnapshot = { ...headers };
					}
				}
				return locationCapabilityHeadersSnapshot();
			})
			.catch(() => locationCapabilityHeadersSnapshot());
	}
	const pending = bootstrapPromise;
	return new Promise<Record<string, string>>((resolve) => {
		const timer = setTimeout(
			() => {
				resolve(locationCapabilityHeadersSnapshot());
			},
			Math.max(0, timeoutMs),
		);
		void pending.then((snapshot) => {
			clearTimeout(timer);
			resolve(snapshot);
		});
	});
}
