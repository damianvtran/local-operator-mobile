/**
 * Pure device-custody and location identity warm coordinator (LOP #5964 contract).
 *
 * Why this module exists and stays pure (no `react-native` / `expo-*` imports):
 * - `src/relay/endpoints.ts` must remain importable in pure Node scripts and unit
 *   suites without evaluating `expo-crypto` / `react-native` (which throws
 *   `__DEV__ is not defined` or Flow `Unexpected "typeof"` outside Metro/Vitest).
 * - `src/location/local-identity.ts` supplies the native keystore/pairing/sensor
 *   provider via `setDefaultLocationIdentityProvider` on module evaluation, and
 *   `ensureLocationIdentityWarm` lazily imports `./local-identity` itself when no
 *   provider is registered yet — so transport never depends on a UI import side
 *   effect and never forms a static `local-identity` ↔ `endpoints` cycle.
 * - Custody `POST /api/location-device/enroll` (tokenless, paired-session cookie
 *   auth) mints the exact same row `device_key` as push `/api/push/register`.
 *   Both mutations therefore share ONE module-level serialized queue
 *   (`withDeviceKeyMutationLock`) wrapping ONLY network mint + keystore persist
 *   (never an OS permission dialog) so overlapping calls never leave the phone
 *   holding an older rotated-out `device_key`.
 * - Headers are strictly pair-only (`X-Lop-Device` + `X-Lop-Device-Key` together
 *   or neither). Never bare `X-Lop-Device`, never `X-Lop-Operator-Device-Id` on
 *   location surfaces. Failures are never cached permanently (only a short
 *   retry-spacing floor bounds repeated failed enroll POSTs while offline).
 */

import {
	buildLocationDeviceHeaders,
	hasVerifiedDevicePair,
	locationCapabilityHeadersSnapshot,
	locationHeaderBootstrapOverride,
	publishLocationCapabilityHeaders,
	registerLocationWarmRunner,
	sanitizeLocationWireHeaders,
} from "./device-headers";
import { locationErrorCode } from "./location-error";

/* ------------------------------------------------------------------ mutex */

let deviceKeyMutationTail: Promise<void> = Promise.resolve();

/**
 * Serializes every `device_key` mint + persist critical section on this phone:
 * both custody `enroll` + `InstallRecord` persist and push `registerDevice` +
 * `recordRegistration` persist. Also re-exported from `local-identity.ts`.
 */
export function withDeviceKeyMutationLock<T>(fn: () => Promise<T>): Promise<T> {
	const run = deviceKeyMutationTail.then(fn, fn);
	deviceKeyMutationTail = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

/* ------------------------------------------------------------- interfaces */

export interface LocationIdentityHttp {
	getJson: (path: string) => Promise<unknown>;
	postJson: (path: string, body: Record<string, unknown>) => Promise<unknown>;
}

export interface LocationIdentityProvider {
	/** Ensures `InstallRecord` exists (minting canonical UUID once, never gated on push permission). */
	ensureInstallId: () => Promise<string | null>;
	/** Reads stored `InstallRecord` id + key (read-only). */
	readStoredKey: () => Promise<{
		installId: string | null;
		deviceKey: string | null;
	}>;
	/** Atomically merges custody `device_id`/`device_key` into `InstallRecord`. */
	persistCustodyKey: (input: {
		installId: string;
		deviceId?: string | null;
		deviceKey: string;
	}) => Promise<void>;
	sensorAvailable: () => Promise<boolean>;
	/** Native iOS/Android platform; null on web/unsupported where custody rows must not be minted. */
	platform: () => "ios" | "android" | null;
	/** Already-received daemon capabilities (`listStore`), avoids an HTTP round trip when present. */
	readCachedCapabilities?: () => unknown;
}

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Canonical lowercase UUID spelling matches LOP `_install_id` (`str(uuid.UUID(...))`). */
export function canonicalInstallId(raw: string): string {
	const trimmed = raw.trim();
	return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

export function custodyEnrollPathFromCapabilities(
	rawCaps: unknown,
): string | null {
	if (rawCaps === null || typeof rawCaps !== "object") return null;
	const outer = rawCaps as Record<string, unknown>;
	const caps =
		outer.capabilities !== null &&
		typeof outer.capabilities === "object" &&
		!("location_sensor" in outer)
			? (outer.capabilities as Record<string, unknown>)
			: outer;
	const ls = caps.location_sensor;
	if (ls === null || typeof ls !== "object") return null;
	const rec = ls as Record<string, unknown>;
	if (rec.available !== true) return null;
	const ep = rec.custody_enroll_endpoint;
	if (typeof ep !== "string" || !ep.startsWith("/") || ep.startsWith("//")) {
		return null;
	}
	return ep;
}

/* ------------------------------------------------------ provider & state */

let explicitProvider: LocationIdentityProvider | null = null;
let defaultProvider: LocationIdentityProvider | null = null;

/** Test seam: explicit provider override (`null` restores default). */
export function registerLocationIdentityProvider(
	provider: LocationIdentityProvider | null,
): void {
	explicitProvider = provider;
	invalidateLocationIdentityWarm();
}

/** Registered by `local-identity.ts` at module evaluation (never a UI side effect). */
export function setDefaultLocationIdentityProvider(
	provider: LocationIdentityProvider,
): void {
	defaultProvider = provider;
}

/** Resolve the custody identity provider registered by app bootstrap
 *  (`local-identity.ts` imported at `app/_layout.tsx` composition root, before
 *  any `RelayEndpoints` or SSE stream exists). Kept free of any static or dynamic
 *  `import("./local-identity")` here so `identity-transport.ts` — imported by
 *  `src/relay/endpoints.ts` — stays 100% native-free and relative-only for Node
 *  tooling (`scripts/**` under `tsconfig.tools.json`) and never stalls 5s on an
 *  `expo-modules-core` import in Node tests. */
function resolveProvider(): Promise<LocationIdentityProvider | null> {
	return Promise.resolve(explicitProvider ?? defaultProvider);
}

let defaultHttp: LocationIdentityHttp | null = null;

/** Last constructed `RelayEndpoints` HTTP adapter, for no-arg warm callers. */
export function setDefaultLocationIdentityHttp(
	http: LocationIdentityHttp,
): void {
	defaultHttp = http;
}

// Spacing floor between FAILED custody attempts — not a timeout cap: no timer
// ever aborts a slow keystore read or drops headers. Derived from the house's
// measured first network-retry delay `STREAM_RETRY_BASE_MS = 250` (`relay/sse.ts`)
// with 8× margin (`2_000 ms`) so an offline phone cannot hammer enroll in a tight
// loop across 7 concurrent routes, while concurrent warm callers ALWAYS share
// ONE in-flight promise (`inFlightWarm`) regardless of this floor.
const CUSTODY_RETRY_BACKOFF_MS = 8 * 250;

let resolvedPairWarm = false;
let inFlightWarm: Promise<Record<string, string>> | null = null;
let inFlightRefresh: Promise<Record<string, string>> | null = null;
let overrideFlight: Promise<Record<string, string>> | null = null;
let custodyRefusal: "device_revoked" | "device_unpaired" | null = null;
let lastCustodyFailureAt = 0;
let capsCache = new WeakMap<LocationIdentityHttp, Promise<unknown>>();

export function invalidateLocationIdentityWarm(): void {
	resolvedPairWarm = false;
}

function resetWarmCaches(): void {
	resolvedPairWarm = false;
	overrideFlight = null;
	custodyRefusal = null;
	lastCustodyFailureAt = 0;
	capsCache = new WeakMap<LocationIdentityHttp, Promise<unknown>>();
	// Do not clear inFlightWarm/inFlightRefresh synchronously here: any in-flight
	// run clears its own slot by identity on settle, and callers awaiting the old
	// flight still get that flight's result. Resetting slots prevents new callers
	// from joining a pre-reset flight.
	inFlightWarm = null;
	inFlightRefresh = null;
}

export function resetLocationIdentityWarmForTests(): void {
	resetWarmCaches();
}

// Wire `device-headers` legacy entry points + reset seam into this coordinator.
registerLocationWarmRunner(
	() => ensureLocationIdentityWarm(),
	resetLocationIdentityWarmForTests,
);

/* ------------------------------------------------------- warm execution */

interface CustodyOutcome {
	installId: string | null;
	deviceKey: string | null;
	refusal?: "device_revoked" | "device_unpaired";
}

async function readCapabilities(
	http: LocationIdentityHttp,
	provider: LocationIdentityProvider,
): Promise<unknown> {
	if (provider.readCachedCapabilities !== undefined) {
		try {
			const live = provider.readCachedCapabilities();
			if (
				live !== null &&
				typeof live === "object" &&
				Object.keys(live).length > 0
			) {
				return live;
			}
		} catch {
			/* fall back to GET /api/sessions below */
		}
	}
	let pending = capsCache.get(http);
	if (pending === undefined) {
		pending = http.getJson("/api/sessions").catch((err: unknown) => {
			// Never cache a failed capabilities read permanently.
			capsCache.delete(http);
			throw err;
		});
		capsCache.set(http, pending);
	}
	return pending;
}

/** Must be called INSIDE `withDeviceKeyMutationLock`. Never logs `device_key`. */
async function ensureCustodyKeyLocked(
	http: LocationIdentityHttp,
	provider: LocationIdentityProvider,
	forceEnroll: boolean,
): Promise<CustodyOutcome> {
	let installId: string | null = null;
	try {
		const rawId = await provider.ensureInstallId();
		if (typeof rawId === "string" && rawId.trim().length > 0) {
			installId = canonicalInstallId(rawId);
		}
	} catch {
		installId = null;
	}
	if (installId === null) return { installId: null, deviceKey: null };

	const stored = await readStoredKeySafe(provider);
	const storedKey =
		stored.installId !== null &&
		canonicalInstallId(stored.installId) === installId &&
		typeof stored.deviceKey === "string" &&
		stored.deviceKey.length > 0
			? stored.deviceKey
			: null;

	const platform = provider.platform();
	if (platform === null) {
		// Web/session-only store: do not mint daemon custody rows.
		return { installId, deviceKey: storedKey };
	}
	if (custodyRefusal !== null) {
		// Revoked/unpaired rows refuse enroll permanently (LOP tombstone): never
		// loop enroll and never emit a pair-less bare claim as verified identity.
		return { installId, deviceKey: null, refusal: custodyRefusal };
	}

	if (storedKey !== null && !forceEnroll) {
		// Reuse stored key without even fetching capabilities: calling enroll
		// ROTATES `device_key` on LOP and invalidates the old key immediately,
		// and both legacy/modern branches return `storedKey` identically. Skipping
		// the `/api/sessions` GET here removes a network RTT from every cold
		// warm on an already-registered phone.
		return { installId, deviceKey: storedKey };
	}

	const caps = await readCapabilities(http, provider);
	const enrollPath = custodyEnrollPathFromCapabilities(caps);
	if (enrollPath === null) {
		// Older daemon without `custody_enroll_endpoint` (or no stored key):
		// never emit a partial pair — NEITHER header without `device_key`.
		return { installId, deviceKey: storedKey };
	}

	try {
		const body = await http.postJson(enrollPath, {
			install_id: installId,
			platform,
		});
		if (body === null || typeof body !== "object") {
			throw new Error("custody enroll body is not an object");
		}
		const rec = body as Record<string, unknown>;
		const key = rec.device_key;
		if (
			rec.ok === false ||
			typeof key !== "string" ||
			key.length === 0 ||
			(typeof rec.install_id === "string" &&
				canonicalInstallId(rec.install_id) !== installId)
		) {
			throw new Error("custody enroll response invalid");
		}
		const deviceId =
			typeof rec.device_id === "string" && rec.device_id.length > 0
				? rec.device_id
				: undefined;
		await provider.persistCustodyKey({
			installId,
			...(deviceId !== undefined ? { deviceId } : {}),
			deviceKey: key,
		});
		lastCustodyFailureAt = 0;
		custodyRefusal = null;
		return { installId, deviceKey: key };
	} catch (failure) {
		const code = locationErrorCode(failure);
		if (code === "device_revoked" || code === "device_unpaired") {
			custodyRefusal = code;
			return { installId, deviceKey: null, refusal: code };
		}
		lastCustodyFailureAt = Date.now();
		throw failure;
	}
}

async function readStoredKeySafe(
	provider: LocationIdentityProvider,
): Promise<{ installId: string | null; deviceKey: string | null }> {
	try {
		const stored = await provider.readStoredKey();
		return {
			installId:
				typeof stored.installId === "string" && stored.installId.length > 0
					? stored.installId
					: null,
			deviceKey:
				typeof stored.deviceKey === "string" && stored.deviceKey.length > 0
					? stored.deviceKey
					: null,
		};
	} catch {
		return { installId: null, deviceKey: null };
	}
}

async function sensorAvailableSafe(
	provider: LocationIdentityProvider | null,
): Promise<boolean> {
	if (provider === null) return false;
	try {
		return (await provider.sensorAvailable()) === true;
	} catch {
		return false;
	}
}

async function runWarmFlight(
	http: LocationIdentityHttp | null,
	forceEnroll: boolean,
): Promise<Record<string, string>> {
	const provider = await resolveProvider();
	const sensorAvailable = await sensorAvailableSafe(provider);
	let outcome: CustodyOutcome = { installId: null, deviceKey: null };

	try {
		if (http !== null && provider !== null) {
			try {
				outcome = await withDeviceKeyMutationLock(() =>
					ensureCustodyKeyLocked(http, provider, forceEnroll),
				);
			} catch {
				// Transient enroll/capabilities failure: on non-forced warm fall back
				// to any stored complete pair; on forced refresh drop the known-
				// unverified pair rather than re-emitting it. Never emit bare.
				if (!forceEnroll && provider !== null) {
					const stored = await readStoredKeySafe(provider);
					outcome = {
						installId:
							stored.installId !== null
								? canonicalInstallId(stored.installId)
								: null,
						deviceKey: stored.deviceKey,
					};
				}
			}
		} else if (provider !== null) {
			const stored = await readStoredKeySafe(provider);
			outcome = {
				installId:
					stored.installId !== null
						? canonicalInstallId(stored.installId)
						: null,
				deviceKey: stored.deviceKey,
			};
		}
	} catch {
		outcome = { installId: null, deviceKey: null };
	}

	const headers = buildLocationDeviceHeaders(
		{
			installId: outcome.installId,
			deviceKey: outcome.deviceKey,
		},
		sensorAvailable,
	);
	publishLocationCapabilityHeaders(headers);
	resolvedPairWarm = hasVerifiedDevicePair(headers);
	return { ...headers };
}

function trackFlight(
	promise: Promise<Record<string, string>>,
): Promise<Record<string, string>> {
	const clear = () => {
		if (inFlightWarm === promise) inFlightWarm = null;
		if (inFlightRefresh === promise) inFlightRefresh = null;
	};
	void promise.then(clear, clear);
	return promise;
}

/**
 * Deduplicated shared warm entry used by `RelayEndpoints` location HTTP methods,
 * location `/command` ops and session SSE `open`, and by `PlacesCard` Cancel.
 * Concurrent callers share ONE enrollment/load flight; failures never poison
 * future warm calls permanently.
 */
export function ensureLocationIdentityWarm(
	http?: LocationIdentityHttp,
): Promise<Record<string, string>> {
	const override = locationHeaderBootstrapOverride();
	if (override !== null) {
		if (overrideFlight === null) {
			overrideFlight = override()
				.then((headers) => {
					publishLocationCapabilityHeaders(
						sanitizeLocationWireHeaders(headers ?? {}),
					);
					return locationCapabilityHeadersSnapshot();
				})
				.catch(() => locationCapabilityHeadersSnapshot());
		}
		return overrideFlight;
	}

	const targetHttp = http ?? defaultHttp;
	if (inFlightWarm !== null) return inFlightWarm;
	if (
		resolvedPairWarm &&
		hasVerifiedDevicePair(locationCapabilityHeadersSnapshot())
	) {
		return Promise.resolve(locationCapabilityHeadersSnapshot());
	}
	if (Date.now() - lastCustodyFailureAt < CUSTODY_RETRY_BACKOFF_MS) {
		return Promise.resolve(locationCapabilityHeadersSnapshot());
	}

	const flight = trackFlight(runWarmFlight(targetHttp, false));
	inFlightWarm = flight;
	return flight;
}

/**
 * Contract §2.3: on a `403 device_identity_unverified` from a location route,
 * re-enroll ONCE (serialized and coalesced across concurrent 403s so N callers
 * never mint N rotating keys) and let the caller retry its request ONCE.
 */
export function refreshLocationIdentityAfterUnverified(
	http?: LocationIdentityHttp,
): Promise<Record<string, string>> {
	if (inFlightRefresh !== null) return inFlightRefresh;
	invalidateLocationIdentityWarm();
	lastCustodyFailureAt = 0;
	const targetHttp = http ?? defaultHttp;
	const flight = trackFlight(runWarmFlight(targetHttp, true));
	inFlightWarm = flight;
	inFlightRefresh = flight;
	return flight;
}

/**
 * Called by push `registerDevice` after `recordRegistration` persists a fresh
 * `device_key` inside `withDeviceKeyMutationLock`. Push registration rotated
 * LOP's key hash, so replace snapshot with the new stored pair immediately and
 * clear any prior custody refusal — without reconnecting an already paired SSE
 * (pair→pair is not an absent→present transition).
 */
export async function syncLocationHeadersAfterPushRegistration(): Promise<void> {
	invalidateLocationIdentityWarm();
	lastCustodyFailureAt = 0;
	custodyRefusal = null;
	const provider = await resolveProvider();
	const sensorAvailable = await sensorAvailableSafe(provider);
	const stored =
		provider !== null
			? await readStoredKeySafe(provider)
			: { installId: null, deviceKey: null };
	const headers = buildLocationDeviceHeaders(
		{
			installId:
				stored.installId !== null ? canonicalInstallId(stored.installId) : null,
			deviceKey: stored.deviceKey,
		},
		sensorAvailable,
	);
	publishLocationCapabilityHeaders(headers);
	resolvedPairWarm = hasVerifiedDevicePair(headers);
}
