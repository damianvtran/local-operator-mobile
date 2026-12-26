/**
 * Local identity reader for location headers and target matching (platform edge).
 *
 * Reads (all best-effort, never throwing, never logging secrets):
 * - push `InstallRecord` (`install_id` + push `device_id`) from keystore;
 * - paired operator record (`record.deviceId`, 32-hex public-key-derived id);
 * - native `expo-location` availability — `location_sensor_v1` is advertised in
 *   `X-Lop-App-Capabilities` ONLY when the native module actually loads.
 */

import { defaultPairingStorage } from "@/features/operator-pairing/storage";
import { readInstallRecord } from "@/notifications/install-id";
import { defaultLocationSensorAdapter } from "./client";
import {
	buildLocationDeviceHeaders,
	type DeviceIdentityFacts,
	publishLocationCapabilityHeaders,
} from "./device-headers";

export interface LocalIdentityBundle {
	identity: DeviceIdentityFacts;
	deviceHeaders: Record<string, string>;
	sensorAvailable: boolean;
}

export async function loadLocalIdentityFacts(): Promise<LocalIdentityBundle> {
	let installId: string | null = null;
	let pushDeviceId: string | null = null;
	let operatorDeviceId: string | null = null;

	try {
		const install = await readInstallRecord();
		if (install !== null) {
			installId = install.install_id || null;
			pushDeviceId = install.device_id ?? null;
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
	const deviceHeaders = buildLocationDeviceHeaders(identity, sensorAvailable);
	publishLocationCapabilityHeaders(deviceHeaders);

	return { identity, deviceHeaders, sensorAvailable };
}
