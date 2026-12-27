/**
 * Local identity reader + custody provider for location headers (platform edge).
 *
 * Reads (all best-effort, never throwing, never logging secrets):
 * - push `InstallRecord` (`install_id` + push `device_id` + `device_key`) from keystore;
 * - paired operator record (`record.deviceId`, 32-hex public-key-derived id) —
 *   used ONLY for local target matching (`knownLocalDeviceIds`), NEVER sent in
 *   `X-Lop-Operator-Device-Id` on location headers;
 * - native `expo-location` availability — `location_sensor_v1` is advertised in
 *   `X-Lop-App-Capabilities` ONLY when the native module actually loads.
 *
 * Custody `device_key` (`X-Lop-Device-Key` paired with `X-Lop-Device`) is obtained
 * via tokenless `POST /api/location-device/enroll` (feature-detected from daemon
 * `capabilities.location_sensor.custody_enroll_endpoint`) INDEPENDENTLY of OS push
 * notification permission — a push-declined phone can still share location. Never
 * prompts for push permission here; never emits a bare `X-Lop-Device`.
 */

import { Platform } from "react-native";
import { defaultPairingStorage } from "../features/operator-pairing/storage";
import {
	ensureInstallRecord,
	readInstallRecord,
	recordRegistration,
	writeInstallRecord,
} from "../notifications/install-id";
import { defaultLocationSensorAdapter } from "./client";
import {
	buildLocationDeviceHeaders,
	type DeviceIdentityFacts,
	locationCapabilityHeadersSnapshot,
	registerDefaultLocationHeaderLoader,
} from "./device-headers";
import {
	canonicalInstallId,
	ensureLocationIdentityWarm,
	type LocationIdentityProvider,
	setDefaultLocationIdentityProvider,
	withDeviceKeyMutationLock,
} from "./identity-transport";

export { ensureLocationIdentityWarm, withDeviceKeyMutationLock };

export interface LocalIdentityBundle {
	identity: DeviceIdentityFacts;
	deviceHeaders: Record<string, string>;
	sensorAvailable: boolean;
}

let inFlightIdentity: Promise<LocalIdentityBundle> | null = null;

export function loadLocalIdentityFacts(): Promise<LocalIdentityBundle> {
	// Coalesce concurrent mount-time callers (SSE bootstrap + banner) into one
	// warm/keystore flight, then clear so post-enrollment reads see fresh facts.
	if (inFlightIdentity === null) {
		inFlightIdentity = readLocalIdentityFacts().finally(() => {
			inFlightIdentity = null;
		});
	}
	return inFlightIdentity;
}

const custodyProvider: LocationIdentityProvider = {
	async ensureInstallId() {
		// `ensureInstallRecord` persists `install_id` in the keystore without any
		// dependency on OS push notification permission or push token fetch.
		const record = await ensureInstallRecord();
		return canonicalInstallId(record.install_id);
	},
	async readStoredKey() {
		const install = await readInstallRecord();
		if (install === null) return { installId: null, deviceKey: null };
		return {
			installId: canonicalInstallId(install.install_id),
			deviceKey:
				typeof install.device_key === "string" && install.device_key.length > 0
					? install.device_key
					: null,
		};
	},
	async persistCustodyKey(input) {
		// Reuses `recordRegistration`'s atomic `{...record, device_id, device_key}`
		// merge into `InstallRecord` (preserving `install_id` and bridge generation
		// and push preferences) — called inside `withDeviceKeyMutationLock`.
		if (typeof input.deviceId === "string" && input.deviceId.length > 0) {
			await recordRegistration(input.deviceId, input.deviceKey);
		} else {
			const current = await ensureInstallRecord();
			await writeInstallRecord({
				...current,
				device_key: input.deviceKey,
			});
		}
	},
	sensorAvailable: () => defaultLocationSensorAdapter.isAvailable(),
	platform: () => {
		if (Platform.OS === "ios" || Platform.OS === "android") return Platform.OS;
		return null;
	},
};

// Register transport-owned custody provider and legacy header loader on module
// evaluation (`app/_layout.tsx` imports this module at composition root before
// any RelayEndpoints/SSE exists, so provider registration never depends on a
// screen mounting). Kick one coalesced warm immediately so importing this
// module warms the verified pair without waiting on a location banner.
setDefaultLocationIdentityProvider(custodyProvider);
registerDefaultLocationHeaderLoader(async () => {
	try {
		return await ensureLocationIdentityWarm();
	} catch {
		return locationCapabilityHeadersSnapshot();
	}
});
void ensureLocationIdentityWarm().catch(() => undefined);

async function readLocalIdentityFacts(): Promise<LocalIdentityBundle> {
	// Warm ensures `install_id` + custody `device_key` (serialized, pair-only) and
	// publishes `locationCapabilityHeadersSnapshot()` before we read keystore.
	await ensureLocationIdentityWarm();

	let installId: string | null = null;
	let pushDeviceId: string | null = null;
	let operatorDeviceId: string | null = null;
	let deviceKey: string | null = null;

	try {
		const install = await readInstallRecord();
		if (install !== null) {
			installId = canonicalInstallId(install.install_id) || null;
			pushDeviceId = install.device_id ?? null;
			deviceKey = install.device_key ?? null;
		}
	} catch {
		/* keystore unavailable (web fallback / locked): proceed without install id */
	}

	try {
		const storage = await defaultPairingStorage();
		const record = await storage.read();
		if (record !== null && typeof record.deviceId === "string") {
			operatorDeviceId = record.deviceId;
		}
	} catch {
		/* unpaired phone: operatorDeviceId only used for local matching */
	}

	const sensorAvailable = await defaultLocationSensorAdapter.isAvailable();
	const identity: DeviceIdentityFacts = {
		installId,
		pushDeviceId,
		operatorDeviceId,
	};
	// Pair X-Lop-Device with X-Lop-Device-Key atomically — never emit a bare id.
	const deviceHeaders = buildLocationDeviceHeaders(
		{ installId, deviceKey },
		sensorAvailable,
	);

	return { identity, deviceHeaders, sensorAvailable };
}
