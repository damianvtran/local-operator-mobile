/** Phone→daemon identity and sensor capability advertisement.
 *
 * Mobile talks to `lop mobile` over stateless HTTP + SSE (no phone→daemon
 * WebSocket hello frame), so the host learns which device is calling and what
 * app capabilities it holds from explicit headers on authenticated requests:
 * - `X-Lop-Device` + `X-Lop-Device-Key`: verified custody pair (`install_id` and
 *   its secret `device_key`, checked by LOP `push_devices.verify_device_key`).
 *   Emitted ONLY as a complete pair — never bare `X-Lop-Device` and never
 *   `X-Lop-Operator-Device-Id` as a location identity (LOP #5964 ignores bare
 *   and operator ids for location and answers 403 `device_identity_unverified`).
 * - `X-Lop-App-Capabilities`: `location_sensor_v1` when `expo-location` native
 *   module actually loads (never advertised on binaries without it).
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
	const installId =
		typeof facts.installId === "string" ? facts.installId.trim() : "";
	const deviceKey =
		typeof facts.deviceKey === "string" ? facts.deviceKey.trim() : "";
	// Atomic pair-only rule (LOP #5964): LOP answers 403 to a bare X-Lop-Device,
	// and sending half a pair can never prove custody of install_id.
	if (installId.length > 0 && deviceKey.length > 0) {
		headers["X-Lop-Device"] = installId;
		headers["X-Lop-Device-Key"] = deviceKey;
	}
	// Location identity is always install_id; never mix operatorDeviceId onto
	// location surfaces (it forked receipts and prompt target ids).
	if (sensorAvailable) {
		headers["X-Lop-App-Capabilities"] = LOCATION_SENSOR_CAPABILITY;
	}
	return headers;
}

const DEVICE_HEADER_KEY = "x-lop-device";
const DEVICE_KEY_HEADER_KEY = "x-lop-device-key";
const OPERATOR_DEVICE_HEADER_KEY = "x-lop-operator-device-id";

function findHeaderKey(
	headers: Record<string, string>,
	lowerName: string,
): string | undefined {
	return Object.keys(headers).find((key) => key.toLowerCase() === lowerName);
}

/** True only when BOTH `X-Lop-Device` and `X-Lop-Device-Key` are non-empty. */
export function hasVerifiedDevicePair(
	headers: Record<string, string>,
): boolean {
	const idKey = findHeaderKey(headers, DEVICE_HEADER_KEY);
	const secretKey = findHeaderKey(headers, DEVICE_KEY_HEADER_KEY);
	const id = idKey !== undefined ? headers[idKey] : undefined;
	const secret = secretKey !== undefined ? headers[secretKey] : undefined;
	return (
		typeof id === "string" &&
		id.trim().length > 0 &&
		typeof secret === "string" &&
		secret.trim().length > 0
	);
}

/**
 * Transport-boundary sanitizer for location-bound requests: guarantees
 * `X-Lop-Device` and `X-Lop-Device-Key` appear only together (or neither) and
 * never mixes `X-Lop-Operator-Device-Id` into location identity.
 */
export function sanitizeLocationWireHeaders(
	headers: Record<string, string>,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		const lower = key.toLowerCase();
		if (lower === OPERATOR_DEVICE_HEADER_KEY) continue;
		if (lower === DEVICE_HEADER_KEY || lower === DEVICE_KEY_HEADER_KEY)
			continue;
		out[key] = value;
	}
	if (hasVerifiedDevicePair(headers)) {
		const idKey = findHeaderKey(headers, DEVICE_HEADER_KEY) as string;
		const secretKey = findHeaderKey(headers, DEVICE_KEY_HEADER_KEY) as string;
		out["X-Lop-Device"] = headers[idKey] as string;
		out["X-Lop-Device-Key"] = headers[secretKey] as string;
	}
	return out;
}

let cachedSensorAvailable: Promise<boolean> | null = null;
let warmResetHook: (() => void) | null = null;
let warmRunner:
	| ((timeoutMs?: number) => Promise<Record<string, string>>)
	| null = null;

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
	warmResetHook?.();
}

/** Synchronous header snapshot read by `src/relay/endpoints.ts` on SSE stream
 *  connects and location command POSTs. Populated asynchronously once local
 *  identity storage and native sensor availability have resolved, so this
 *  module stays pure and importable in Node (no `expo-*` imports here). */
let headerSnapshot: Record<string, string> = {};

export function publishLocationCapabilityHeaders(
	headers: Record<string, string>,
): void {
	const hadPair = hasVerifiedDevicePair(headerSnapshot);
	headerSnapshot = { ...headers };
	const hasPair = hasVerifiedDevicePair(headerSnapshot);
	// Notify ONLY on verified-pair absent -> present transitions so an SSE
	// stream can re-open once with its verified install_id + key, never on
	// renders or pair -> pair key refreshes.
	if (!hadPair && hasPair) {
		for (const listener of [...verifiedPairListeners]) {
			try {
				listener();
			} catch {
				/* listener teardown must never break header publication */
			}
		}
	}
}

const verifiedPairListeners = new Set<() => void>();

/** Subscribe to verified-pair absent→present transitions. Returns unsubscribe. */
export function onLocationVerifiedPairAvailable(
	listener: () => void,
): () => void {
	verifiedPairListeners.add(listener);
	return () => {
		verifiedPairListeners.delete(listener);
	};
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
	warmResetHook?.();
}

/** Explicit bootstrap override loader, if a test/bootstrap registered one. */
export function locationHeaderBootstrapOverride(): HeaderBootstrapLoader | null {
	return bootstrapLoader;
}

/** Wired by `identity-transport.ts` so legacy callers share ONE warm flight. */
export function registerLocationWarmRunner(
	runner: (() => Promise<Record<string, string>>) | null,
	onReset?: () => void,
): void {
	warmRunner = runner;
	warmResetHook = onReset ?? null;
}

/**
 * Resolves location headers (`X-Lop-Device` + `X-Lop-Device-Key` pair-only and
 * `X-Lop-App-Capabilities`) before a session SSE opens or a location HTTP call
 * dispatches. Never races a 1.2 s timer that drops headers on a slow keystore:
 * concurrent callers share ONE deduplicated in-flight promise, and any timeout
 * budget belongs to the underlying HTTP client rather than dropping headers.
 */
export function ensureLocationCapabilityHeaders(
	_timeoutMs?: number,
): Promise<Record<string, string>> {
	if (warmRunner !== null) return warmRunner();
	// Standalone fallback when `identity-transport` has not been imported:
	// coalesce the registered loader with no header-dropping timer.
	if (bootstrapPromise === null) {
		const load = bootstrapLoader ?? defaultLoader;
		if (load === null) {
			return Promise.resolve(locationCapabilityHeadersSnapshot());
		}
		bootstrapPromise = load()
			.then((headers) => {
				if (headers !== null && typeof headers === "object") {
					publishLocationCapabilityHeaders(
						sanitizeLocationWireHeaders(headers),
					);
				}
				return locationCapabilityHeadersSnapshot();
			})
			.catch(() => locationCapabilityHeadersSnapshot())
			.finally(() => {
				bootstrapPromise = null;
			});
	}
	return bootstrapPromise;
}
