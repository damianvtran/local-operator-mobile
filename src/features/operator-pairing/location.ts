/**
 * `location_provide` and `location_cancel` transport (Phase A wire contract).
 *
 * Verified against daemon `capabilities.location_sensor` and runtime dispatch:
 * - **Paired phone with ready P-256 authority (`pairingReady === true`):** runtime
 *   `location_provide` on `/command` ALWAYS requires a verified device signature
 *   (`action: "location"`), so plain-first is a guaranteed refused round-trip (M3).
 *   Go straight to ONE `operatorChallenge` `{action: "location", request_id}` →
 *   `signLocationProof` over the 5-field length-prefixed message (with
 *   `location_digest` over exact fix + prompt nonce) → ONE signed `/command` POST
 *   with TOP-LEVEL `operator_sig`, `operator_key_id`, `operator_cert` (never a
 *   nested `proof` object and never a client-supplied `location_digest` string).
 *   2 HTTP round-trips total (challenge + signed provide), never 3.
 * - **Unpaired phone, or `operator_authority_unconfigured`:** daemon's cookie-gated
 *   `POST /api/location-provide` needs NO challenge (1 round trip) and also records
 *   caller sensor capability.
 * - **`stale_fix` remedy:** on 409 `stale_fix` (broker `recorded_at_ms >= created_at_ms`
 *   and `>= now_ms - 120_000`), recapture ONE fresh GPS fix (`input.recaptureFix`) and
 *   retry ONCE: on `/command` that means a NEW challenge and NEW digest/signature
 *   over the fresh coordinates (never reusing a signature over old coordinates).
 * - **`location_cancel`** goes to daemon `POST /api/location-cancel`
 *   `{session_id, request_id, reason}` — idempotent, never writes sticky `deny`,
 *   never carries coordinates. Already-closed prompts (404/409) count as settled;
 *   HTTP 200 `{status: "ignored"}` (caller/target mismatch) is reported as
 *   (`unknown_or_closed_request` / settled `state`); a foreign-target `not_target_device`
 *   settles only local UI; an unproven `ignored` returns `settled: false`.
 * - Coordinates, nonces and raw CoreLocation messages are NEVER logged here.
 */

import { isLocationClosedCancelError } from "@/location/location-error";
import type { LocationFix } from "@/location/types";
import { isRelayError, type RelayEndpoints } from "@/relay";
import { readLocalApprovalAuthority, signLocationProof } from "./approval";
import { locationDigestHex } from "./crypto";
import type { HardwareKeyAdapter } from "./hardware";
import type { PairingStorage } from "./storage";

export const LOCATION_PROVIDE_DEDUP_PREFIX = "location:";

export function locationDedupKey(requestId: string): string {
	return `${LOCATION_PROVIDE_DEDUP_PREFIX}${requestId}`;
}

export function isOperatorAuthorityUnconfigured(failure: unknown): boolean {
	return (
		isRelayError(failure) && failure.code === "operator_authority_unconfigured"
	);
}

function isStaleFixRefusal(failure: unknown): boolean {
	return (
		isRelayError(failure) &&
		(failure.code === "stale_fix" || failure.serverError === "stale_fix")
	);
}

export type LocationTransportEndpoints = Pick<
	RelayEndpoints,
	"command" | "operatorChallenge" | "locationProvideHttp" | "locationCancelHttp"
>;

export async function submitLocationProvide(input: {
	endpoints: LocationTransportEndpoints;
	sessionId: string;
	requestId: string;
	nonce: string;
	fix: LocationFix;
	deviceHeaders?: Record<string, string>;
	storage?: PairingStorage;
	hardware?: HardwareKeyAdapter;
	now?: () => number;
	readAuthority?: typeof readLocalApprovalAuthority;
	signProof?: typeof signLocationProof;
	/** Takes a NEW fresh fix (never a cached one) for the single `stale_fix` retry. */
	recaptureFix?: () => Promise<LocationFix>;
}): Promise<unknown> {
	const { endpoints, sessionId, requestId, nonce, deviceHeaders } = input;
	// An explicit `{}` must NEVER be forwarded as an `options.headers` override:
	// `RelayEndpoints` merges warm pair headers when no non-empty override given.
	const explicitHeadersOpts =
		deviceHeaders !== undefined && Object.keys(deviceHeaders).length > 0
			? { headers: deviceHeaders }
			: {};

	const httpProvideBody = (fix: LocationFix) => ({
		session_id: sessionId,
		request_id: requestId,
		nonce,
		lat: fix.lat,
		lng: fix.lng,
		accuracy_m: fix.accuracyM,
		recorded_at_ms: fix.recordedAtMs,
		source: fix.source,
		os_reduced_accuracy: fix.osReducedAccuracy,
	});

	// Direct daemon HTTP fix endpoint (`/api/location-provide`): 1 round trip, no
	// challenge, records sensor capability. Bounded to at most ONE fresh recapture
	// on `stale_fix` and ONE follow-up POST — no unbounded retry under any failure.
	const submitViaDaemonHttp = async (
		firstFix: LocationFix,
	): Promise<unknown> => {
		try {
			return await endpoints.locationProvideHttp(
				httpProvideBody(firstFix),
				explicitHeadersOpts,
			);
		} catch (failure) {
			if (!isStaleFixRefusal(failure) || !input.recaptureFix) throw failure;
			const freshFix = await input.recaptureFix();
			return endpoints.locationProvideHttp(
				httpProvideBody(freshFix),
				explicitHeadersOpts,
			);
		}
	};

	let pairingReady = false;
	try {
		const snapshot = await (input.readAuthority ?? readLocalApprovalAuthority)({
			...(input.storage !== undefined ? { storage: input.storage } : {}),
			...(input.hardware !== undefined ? { hardware: input.hardware } : {}),
			...(input.now !== undefined ? { now: input.now } : {}),
		});
		pairingReady = snapshot.ready === true;
	} catch {
		pairingReady = false;
	}

	// Unpaired phone: plain `/command` `location_provide` would be refused for
	// lacking device authority; use the cookie-gated HTTP endpoint directly.
	if (!pairingReady) return submitViaDaemonHttp(input.fix);

	// Challenge FIRST, sign ONCE, send ONE signed `/command` per fix attempt (M3).
	const sendSignedOnce = async (fix: LocationFix): Promise<unknown> => {
		const commandBody = {
			op: "location_provide",
			request_id: requestId,
			nonce,
			lat: fix.lat,
			lng: fix.lng,
			accuracy_m: fix.accuracyM,
			recorded_at_ms: fix.recordedAtMs,
			source: fix.source,
			os_reduced_accuracy: fix.osReducedAccuracy,
		} as const;
		const challenge = await endpoints.operatorChallenge(sessionId, {
			action: "location",
			request_id: requestId,
		});
		if (
			challenge.session_id !== sessionId ||
			challenge.action !== "location" ||
			challenge.request_id !== requestId
		) {
			throw new Error("operator challenge response names a different binding");
		}
		const locationDigest = locationDigestHex({
			lat: fix.lat,
			lng: fix.lng,
			accuracyM: fix.accuracyM,
			recordedAtMs: fix.recordedAtMs,
			nonce,
		});
		const proof = await (input.signProof ?? signLocationProof)({
			sessionId,
			requestId,
			challenge: challenge.challenge,
			locationDigest,
			...(input.storage !== undefined ? { storage: input.storage } : {}),
			...(input.hardware !== undefined ? { hardware: input.hardware } : {}),
			...(input.now !== undefined ? { now: input.now } : {}),
		});
		return endpoints.command(
			sessionId,
			{
				...commandBody,
				operator_sig: proof.operator_sig,
				operator_key_id: proof.operator_key_id,
				operator_cert: proof.operator_cert,
			},
			explicitHeadersOpts,
		);
	};

	try {
		return await sendSignedOnce(input.fix);
	} catch (failure) {
		if (isOperatorAuthorityUnconfigured(failure)) {
			return submitViaDaemonHttp(input.fix);
		}
		if (isStaleFixRefusal(failure) && input.recaptureFix) {
			// Fresh coordinates → fresh challenge → fresh 5-field digest → fresh signature.
			const freshFix = await input.recaptureFix();
			try {
				return await sendSignedOnce(freshFix);
			} catch (secondFailure) {
				if (isOperatorAuthorityUnconfigured(secondFailure)) {
					return submitViaDaemonHttp(freshFix);
				}
				throw secondFailure;
			}
		}
		// Bounded: no plain fallback loop, never a second signing retry loop.
		throw failure;
	}
}

/** Sends `location_cancel` via the daemon's idempotent `POST /api/location-cancel`.
 *  Already-closed prompts (404/409) are treated as settled so a user cancel racing
 *  broker resolution never shows a false error. `status: "ignored"` is surfaced as
 *  `settled: false`. Never sends coordinates. */
export async function sendLocationCancel(input: {
	endpoints: Pick<RelayEndpoints, "locationCancelHttp">;
	sessionId: string;
	requestId: string;
	reason?: string;
	deviceHeaders?: Record<string, string>;
}): Promise<{ settled: boolean; status: string }> {
	const cancelHeadersOpts =
		input.deviceHeaders !== undefined &&
		Object.keys(input.deviceHeaders).length > 0
			? { headers: input.deviceHeaders }
			: {};
	try {
		const res = await input.endpoints.locationCancelHttp(
			{
				session_id: input.sessionId,
				request_id: input.requestId,
				...(input.reason !== undefined ? { reason: input.reason } : {}),
			},
			cancelHeadersOpts,
		);
		const status = res?.status ?? "cancelled";
		if (status === "ignored") {
			// LOP `broker.cancel_request` (broker.py:1625-1632) answers HTTP 200
			// `status: "ignored"` for three distinct cases — never conflate them:
			const reason = res?.reason;
			if (reason === "unknown_or_closed_request") {
				// Unknown/already pruned request_id: cancel is idempotently satisfied.
				return { settled: true, status: "already_closed" };
			}
			if (reason === "not_target_device") {
				// Broker refused to cancel ANOTHER phone's prompt (`by_device_id`
				// ownership guard) and left it open for its real target. Do not
				// loop Cancel forever locally — settle only this phone's local view.
				return { settled: true, status: "not_target_device" };
			}
			if (typeof res?.state === "string") {
				// `req.settled` already true server-side: already closed.
				return { settled: true, status: "already_closed" };
			}
			// `status: "ignored"` with none of those proofs is NOT confirmed cancel.
			return { settled: false, status };
		}
		return {
			settled: res?.ok !== false,
			status,
		};
	} catch (failure) {
		// Only explicit already-closed proofs count as settled; 403
		// `device_identity_unverified`, 409 `session_not_connected` and network
		// failures rethrow so callers surface retryable `cancel_failed`.
		if (isLocationClosedCancelError(failure)) {
			return { settled: true, status: "already_closed" };
		}
		throw failure;
	}
}
