/**
 * Local identity reader for location headers and target matching (platform edge).
 *
 * Reads (all best-effort, never throwing, never logging secrets):
 * - push `InstallRecord` (`install_id` + push `device_id`) from keystore;
 * - paired operator record (`record.deviceId`, 32-hex public-key-derived id);
 * - native `expo-location` availability — `location_sensor_v1` is advertised in
 *   `X-Lop-App-Capabilities` ONLY when the native module actually loads.
 */

import { defaultPairingStorage } from "../features/operator-pairing/storage";
import { readInstallRecord } from "../notifications/install-id";
import { defaultLocationSensorAdapter } from "./client";
import {
	buildLocationDeviceHeaders,
	type DeviceIdentityFacts,
	publishLocationCapabilityHeaders,
	registerDefaultLocationHeaderLoader,
} from "./device-headers";

export interface LocalIdentityBundle {
	identity: DeviceIdentityFacts;
	deviceHeaders: Record<string, string>;
	sensorAvailable: boolean;
}

let inFlightIdentity: Promise<LocalIdentityBundle> | null = null;

export function loadLocalIdentityFacts(): Promise<LocalIdentityBundle> {
	// Coalesce concurrent mount-time callers (SSE bootstrap + banner) into one
	// keystore/module read, then clear so post-pairing reads see fresh facts.
	if (inFlightIdentity === null) {
		inFlightIdentity = readLocalIdentityFacts().finally(() => {
			inFlightIdentity = null;
		});
	}
	return inFlightIdentity;
}

async function readLocalIdentityFacts(): Promise<LocalIdentityBundle> {
	let installId: string | null = null;
	let pushDeviceId: string | null = null;
	let operatorDeviceId: string | null = null;
	let deviceKey: string | null = null;

	try {
		const install = await readInstallRecord();
		if (install !== null) {
			installId = install.install_id || null;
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
		/* unpaired phone: X-Lop-Operator-Device-Id omitted */
	}

	const sensorAvailable = await defaultLocationSensorAdapter.isAvailable();
	const identity: DeviceIdentityFacts = {
		installId,
		pushDeviceId,
		operatorDeviceId,
	};
	// Pair X-Lop-Device with X-Lop-Device-Key so daemon's verified device-key
	// check (LOP #5964) proves custody of install_id on location HTTP routes.
	const deviceHeaders = buildLocationDeviceHeaders(
		{ ...identity, deviceKey },
		sensorAvailable,
	);
	publishLocationCapabilityHeaders(deviceHeaders);

	return { identity, deviceHeaders, sensorAvailable };
}

// Register once on module evaluation so `ensureLocationCapabilityHeaders()` from
// `RelayEndpoints` (SSE open / command) resolves identity + device key before SSE.
registerDefaultLocationHeaderLoader(
	async () => (await loadLocalIdentityFacts()).deviceHeaders,
);
