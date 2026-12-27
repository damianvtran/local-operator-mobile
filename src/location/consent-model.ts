/** Pure helpers for the Location Settings section (`/api/location-consent`).
 *  Reads redacted receipt summaries only — never coordinates. */

import type { LocationConsentSummary } from "@/relay";
import { knownLocalDeviceIds } from "./device-headers";
import type { LocationPrecision } from "./types";

/** Broker Layer-1 location consent gate name (`local_operator/harness/approval.py`
 *  `LOCATION_CONSENT_GATE`, sent as `PendingRequest.title` by `ask_approval`). */
export const LOCATION_CONSENT_GATE = "location data access";

export function isLocationConsentApproval(
	view: { kind: string; title: string } | null | undefined,
): boolean {
	return view?.kind === "approval" && view.title === LOCATION_CONSENT_GATE;
}

export interface LocationConsentView {
	thisDeviceId: string | null;
	/** True when this device's receipt entry exists, is not revoked, and has `device_gps`. */
	rememberedOnThisDevice: boolean;
	/** Per-device `network_approx` scope on THIS device's unrevoked receipt (never global OR). */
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
	// S-4: match receipts ONLY against locally derived device ids (install/push/operator),
	// never `summary.this_device_id` (which falls back to shared "relay-client").
	const localIds = knownLocalDeviceIds(localIdentity);
	const summaryThis =
		summary &&
		typeof summary.this_device_id === "string" &&
		summary.this_device_id.length > 0
			? summary.this_device_id
			: null;

	let remembered = false;
	let networkApprox = false;
	const precision: LocationPrecision =
		summary?.privacy_location_precision ??
		summary?.location_precision ??
		"balanced";
	const privacyAccess = summary?.privacy_location_access ?? "ask";

	if (summary?.devices !== undefined && localIds.size > 0) {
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
			if (isRevoked) continue;
			const scopes = Array.isArray(entry.scopes) ? entry.scopes : [];
			if (scopes.includes("device_gps")) remembered = true;
			if (scopes.includes("network_approx")) networkApprox = true;
		}
	}

	return {
		thisDeviceId: summaryThis,
		rememberedOnThisDevice: remembered,
		// C4/S-4: strictly this device's own unrevoked scope; never global any-device OR.
		networkApprox,
		precision,
		privacyAccess,
	};
}
