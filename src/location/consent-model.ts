/** Pure helpers for the Location Settings section (`/api/location-consent`).
 *  Reads redacted receipt summaries only — never coordinates. */

import type { LocationConsentSummary } from "@/relay";
import { knownLocalDeviceIds } from "./device-headers";
import type { LocationPrecision } from "./types";

export interface LocationConsentView {
	thisDeviceId: string | null;
	/** True when this device's receipt entry exists, is not revoked, and has `device_gps`. */
	rememberedOnThisDevice: boolean;
	networkApprox: boolean;
	precision: LocationPrecision;
	privacyAccess: string;
}

export function locationConsentViewFromSummary(
	summary: LocationConsentSummary | null,
	localIdentity: {
		installId?: string | null;
		pushDeviceId?: string | null;
		operatorDeviceId?: string | null;
	},
): LocationConsentView {
	const localIds = knownLocalDeviceIds(localIdentity);
	const summaryThis =
		summary &&
		typeof summary.this_device_id === "string" &&
		summary.this_device_id.length > 0
			? summary.this_device_id
			: null;
	if (summaryThis !== null) localIds.add(summaryThis);

	let remembered = false;
	if (summary?.devices !== undefined) {
		const entries = Array.isArray(summary.devices)
			? summary.devices.map((d) => [d.device_id ?? "", d] as const)
			: Object.entries(summary.devices);
		for (const [key, entry] of entries) {
			const candidateIds = new Set<string>(key.length > 0 ? [key] : []);
			if (entry.device_id) candidateIds.add(entry.device_id);
			const isThisDevice = [...candidateIds].some((id) => localIds.has(id));
			if (!isThisDevice) continue;
			const isRevoked =
				entry.revoked === true ||
				(entry.revoked_at !== null && entry.revoked_at !== undefined);
			const scopes = Array.isArray(entry.scopes) ? entry.scopes : [];
			if (!isRevoked && scopes.includes("device_gps")) remembered = true;
			if (
				thisDeviceMatches(summaryThis, candidateIds, localIds) &&
				!isRevoked
			) {
				// This device's receipt also carries explicit network_approx scope.
				if (scopes.includes("network_approx")) {
					return {
						thisDeviceId: summaryThis ?? [...candidateIds][0] ?? null,
						rememberedOnThisDevice: remembered,
						networkApprox: true,
						precision:
							summary.privacy_location_precision ??
							summary.location_precision ??
							"balanced",
						privacyAccess: summary.privacy_location_access ?? "ask",
					};
				}
			}
		}
	}

	const precision: LocationPrecision =
		summary?.privacy_location_precision ??
		summary?.location_precision ??
		"balanced";
	const networkApprox =
		summary?.network_approx ??
		summary?.network_approx_enabled ??
		summary?.privacy_location_ip_fallback ??
		false;

	return {
		thisDeviceId: summaryThis,
		rememberedOnThisDevice: remembered,
		networkApprox,
		precision,
		privacyAccess: summary?.privacy_location_access ?? "ask",
	};
}

function thisDeviceMatches(
	summaryThis: string | null,
	candidateIds: ReadonlySet<string>,
	localIds: ReadonlySet<string>,
): boolean {
	if (summaryThis !== null && candidateIds.has(summaryThis)) return true;
	for (const id of candidateIds) if (localIds.has(id)) return true;
	return false;
}
