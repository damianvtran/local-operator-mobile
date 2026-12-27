/**
 * Pure classification of daemon location error refusals (LOP #5964).
 *
 * Wire ground truth (read directly from LOP `daemon.py`, `places/http_api.py`,
 * `places/broker.py`, `session/session.py`):
 * - `/api/location-provide` refusals (`fix_result_response`) serialize BOTH
 *   `{"error": code, "code": code}` plus HTTP status, and on 409 already-settled
 *   also `status: "already_settled"`, `already_settled: true` while `error`/`code`
 *   stay `"unknown_or_closed_request"`.
 * - `/api/location-device/enroll` and `/api/push/register` state refusals
 *   (`_push_call`) serialize `{"code": "device_revoked"|"device_unpaired", "error":
 *   "<human message>"}` (403), so `code` is the machine code while `error` is prose.
 * - `_verified_location_caller` refusals serialize `{"error":
 *   "device_identity_unverified"}` (403) with NO `code` field.
 * - `relayErrorFromResponse` therefore puts machine codes in `RelayError.code`
 *   (from body `code`) and/or `RelayError.serverError` (from body `error`).
 *
 * This module is dependency-light (only `../relay/errors`) so transport,
 * capture controller and pure Node tests all share ONE parser.
 */

import { isRelayError } from "../relay/errors";

export function locationErrorCode(failure: unknown): string | null {
	if (isRelayError(failure)) {
		if (typeof failure.code === "string" && failure.code.length > 0) {
			return failure.code;
		}
		for (const candidate of [failure.serverError, failure.reasonRaw]) {
			if (typeof candidate === "string" && isMachineToken(candidate)) {
				return candidate;
			}
		}
		return null;
	}
	if (failure !== null && typeof failure === "object") {
		const obj = failure as Record<string, unknown>;
		for (const key of ["code", "error", "reason"] as const) {
			const v = obj[key];
			if (typeof v === "string" && isMachineToken(v)) return v;
		}
	}
	return null;
}

const MACHINE_TOKEN_RE = /^[a-z][a-z0-9_]{1,63}$/;
const isMachineToken = (value: string): boolean => MACHINE_TOKEN_RE.test(value);

export type LocationProvideFailureClass =
	| "closed"
	| "stale"
	| "consent_revoked"
	| "target_mismatch"
	| "nonce_mismatch"
	| "invalid_fix"
	| "retryable"
	| "client_terminal";

export function locationFailureStatus(failure: unknown): number | undefined {
	if (isRelayError(failure)) return failure.status;
	if (failure !== null && typeof failure === "object") {
		const s = (failure as { status?: unknown }).status;
		if (typeof s === "number" && Number.isFinite(s)) return s;
	}
	return undefined;
}

/**
 * Classifies a `location_provide` failure into the canonical custody contract
 * §3.5 buckets. Never guesses "retry" for deterministic 4xx domain refusals:
 * `target_mismatch` leaves the broker request open for its real target device
 * (so caller must NOT cancel it), while `consent_revoked`/`nonce_mismatch`/
 * `invalid_fix` settle server-side on LOP #5964.
 */
export function classifyLocationProvideFailure(
	failure: unknown,
): LocationProvideFailureClass {
	const code = locationErrorCode(failure);
	const status = locationFailureStatus(failure);

	if (
		code === "unknown_or_closed_request" ||
		code === "already_settled" ||
		(status === 404 && !isRelayKind(failure, "unknown-tunnel"))
	) {
		return "closed";
	}
	if (code === "consent_revoked") return "consent_revoked";
	if (code === "target_mismatch") return "target_mismatch";
	if (code === "nonce_mismatch") return "nonce_mismatch";
	if (code === "stale_fix") return "stale";
	if (code === "invalid_fix") return "invalid_fix";

	// Transient failures: session temporarily unattached, timeout, explicit
	// 408/429/5xx, or no HTTP response at all (network/transport failure).
	if (
		code === "session_not_connected" ||
		code === "location_timeout" ||
		isRelayKind(failure, "transport") ||
		isRelayKind(failure, "ambiguous-delivery") ||
		isRelayKind(failure, "rate-limited") ||
		status === 408 ||
		status === 429 ||
		(status !== undefined && status >= 500)
	) {
		return "retryable";
	}
	// Untyped local/network throws carry no HTTP status: delivery is unknown.
	if (status === undefined) return "retryable";

	// Every other HTTP 4xx on location provide is a deterministic client/domain
	// refusal (session_mismatch, invalid_fields, device_identity_unverified,
	// device_revoked/unpaired, bare/unknown 409 already consumed): never Retry.
	return "client_terminal";
}

function isRelayKind(failure: unknown, kind: string): boolean {
	return isRelayError(failure) && failure.kind === kind;
}

/**
 * True when a `location_cancel` refusal means the request is already closed or
 * cancelled server-side (treated as confirmed cancellation — never a retryable
 * cancel error, never re-sent in a loop). Foreign 403 identity/consent refusals
 * are NOT closed signals.
 */
export function isLocationClosedCancelError(failure: unknown): boolean {
	const code = locationErrorCode(failure);
	if (
		code === "unknown_or_closed_request" ||
		code === "already_settled" ||
		code === "request_not_found"
	) {
		return true;
	}
	if (failure !== null && typeof failure === "object") {
		const obj = failure as Record<string, unknown>;
		if (obj.status === "already_settled" || obj.already_settled === true) {
			return true;
		}
	}
	const status = locationFailureStatus(failure);
	// LOP /api/location-cancel 404 means unknown/closed request_id; 403 carries
	// device_identity_unverified / device_revoked which are NOT closed signals.
	if (
		status === 404 &&
		code !== "device_revoked" &&
		code !== "device_unpaired" &&
		code !== "device_identity_unverified" &&
		code !== "session_not_connected"
	) {
		return true;
	}
	if (status === 409 && code !== null) {
		// Only an explicit closed/already_settled code above can confirm a 409;
		// a 409 `session_not_connected` (daemon.py:8913) is transient, never closed.
		return false;
	}
	return false;
}
