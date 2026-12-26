/**
 * `location_provide` and `location_cancel` transport (P6 §15.2 & §15.6).
 *
 * Security and reliability rules:
 * - Plain `POST /api/sessions/{id}/command` `{op: "location_provide", ...}` FIRST
 *   on a phone with ready P-256 pairing. Coordinates NEVER ride a prompt or
 *   outbox path, so they never create an optimistic user bubble in chat and
 *   never enter the model's prompt journal.
 * - Exactly ONE retry on typed `operator_authority_required`: fetch a single-use
 *   challenge `{action: "location", request_id}` once, sign the 5-field
 *   length-prefixed frame (with `location_digest` over the exact coordinates +
 *   prompt nonce) once, and retry ONCE with TOP-LEVEL `operator_sig`,
 *   `operator_key_id`, `operator_cert` (the exact `submitApprovalAnswer` wire
 *   shape `_operator_signature_check` reads — never a nested `proof` object).
 *   A second refusal after that retry surfaces to the UI; it NEVER loops.
 * - Phones without a ready P-256 pairing (or a host that answers
 *   `operator_authority_unconfigured`) fall back once to daemon's cookie-gated
 *   `POST /api/location-provide` (`gate(request)` authenticated, `X-Lop-Device`
 *   headers identify the phone). On 409 `stale_fix` (cached pre-prompt GPS
 *   rejected by broker `recorded_at_ms >= prompt.created_at_ms`), recapture a
 *   FRESH GPS fix once and POST once more.
 * - Cancellation goes to daemon `POST /api/location-cancel` `{session_id,
 *   request_id}` — idempotent, never sticky denial, never carries coordinates.
 * - Coordinates and raw CoreLocation messages are NEVER logged here.
 */

import type { LocationFix } from "@/location/types";
import { isRelayError, type RelayEndpoints } from "@/relay";
import {
	isSigningAuthorityRefusal,
	readLocalApprovalAuthority,
	signLocationProof,
} from "./approval";
import { locationDigestHex } from "./crypto";
import type { HardwareKeyAdapter } from "./hardware";
import type { PairingStorage } from "./storage";

export const LOCATION_PROVIDE_DEDUP_PREFIX = "location:";

/** Dedup namespace for command-lifecycle maps so location runs never collide
 *  with chat messages or other gates. */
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
	/** Takes a NEW fresh fix (never a cached one) for one `stale_fix` retry. */
	recaptureFix?: () => Promise<LocationFix>;
}): Promise<unknown> {
	const { endpoints, sessionId, requestId, nonce, deviceHeaders } = input;
	const commandOpts = deviceHeaders ? { headers: deviceHeaders } : {};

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

	// Daemon HTTP fallback: bounded to at most ONE fresh recapture on `stale_fix`
	// and ONE follow-up POST. No unbounded retry loop under any failure.
	const submitViaDaemonHttp = async (
		firstFix: LocationFix,
	): Promise<unknown> => {
		try {
			return await endpoints.locationProvideHttp(
				httpProvideBody(firstFix),
				deviceHeaders ? { headers: deviceHeaders } : {},
			);
		} catch (failure) {
			if (!isStaleFixRefusal(failure) || !input.recaptureFix) throw failure;
			const freshFix = await input.recaptureFix();
			return endpoints.locationProvideHttp(
				httpProvideBody(freshFix),
				deviceHeaders ? { headers: deviceHeaders } : {},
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

	if (!pairingReady) return submitViaDaemonHttp(input.fix);

	const plain = {
		op: "location_provide",
		request_id: requestId,
		nonce,
		lat: input.fix.lat,
		lng: input.fix.lng,
		accuracy_m: input.fix.accuracyM,
		recorded_at_ms: input.fix.recordedAtMs,
		source: input.fix.source,
		os_reduced_accuracy: input.fix.osReducedAccuracy,
	} as const;

	try {
		return await endpoints.command(sessionId, plain, commandOpts);
	} catch (failure) {
		if (isOperatorAuthorityUnconfigured(failure)) {
			return submitViaDaemonHttp(input.fix);
		}
		if (!isSigningAuthorityRefusal(failure)) throw failure;
	}

	// Remedyable typed refusal: mint one challenge, sign once, retry ONCE.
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
		lat: input.fix.lat,
		lng: input.fix.lng,
		accuracyM: input.fix.accuracyM,
		recordedAtMs: input.fix.recordedAtMs,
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

	// Top-level fields ONLY — `_operator_signature_check` reads `operator_sig`,
	// `operator_key_id`, `operator_cert` off the frame, and challenge lookup is
	// keyed server-side by `(conn, "location", request_id)`. No nested `proof`.
	const signedBody = {
		...plain,
		operator_sig: proof.operator_sig,
		operator_key_id: proof.operator_key_id,
		operator_cert: proof.operator_cert,
	};

	try {
		return await endpoints.command(sessionId, signedBody, commandOpts);
	} catch (retryFailure) {
		if (isOperatorAuthorityUnconfigured(retryFailure)) {
			return submitViaDaemonHttp(input.fix);
		}
		throw retryFailure;
	}
}

/** Sends `location_cancel` via the daemon's idempotent `POST /api/location-cancel`.
 *  Already-closed prompts (404/409) are treated as settled so a user cancel
 *  racing broker resolution never shows a false error. Never sends coordinates. */
export async function sendLocationCancel(input: {
	endpoints: Pick<RelayEndpoints, "locationCancelHttp">;
	sessionId: string;
	requestId: string;
	deviceHeaders?: Record<string, string>;
}): Promise<void> {
	try {
		await input.endpoints.locationCancelHttp(
			{
				session_id: input.sessionId,
				request_id: input.requestId,
			},
			input.deviceHeaders ? { headers: input.deviceHeaders } : {},
		);
	} catch (failure) {
		if (
			isRelayError(failure) &&
			(failure.status === 404 || failure.status === 409)
		) {
			return;
		}
		throw failure;
	}
}
