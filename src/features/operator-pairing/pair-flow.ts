import {
	isRelayError,
	type PairAvailability,
	type PairClaimResponse,
	type PairFileResult,
	type PairFilingInput,
	type PairFilingRefusal,
	type PairPlatform,
	type PairRecord,
	type PairRequestStatus,
	type PairWithdrawResult,
} from "@/relay";
import {
	type AuthorityEvaluation,
	applyPairingStatus,
	evaluateAuthority,
	PairingMismatchError,
	type PairingRecord,
	type PairingStatusValue,
} from "./authority";
import {
	base64UrlDecode,
	base64UrlEncode,
	bytesToHex,
	DEVICE_KEY_ALIAS,
	deviceIdFor,
	encodePoint,
	rawSignatureToDer,
	secureRandomBytes,
} from "./crypto";
import {
	existingDevicePoint,
	forgetDeviceKey,
	type HardwareKeyAdapter,
	loadOrCreateDevicePoint,
} from "./hardware";
import { requestIdFromBytes, sasCode, sasCommit } from "./sas";
import type {
	PairingStorage,
	PairMode,
	PendingPair,
	PendingPairStorage,
} from "./storage";

/** How often a visible waiting screen asks whether the computer has answered.
 * UI cadence only: the computer enforces its own request window. */
export const STATUS_POLL_MS = 2000;
/** How often `unavailable` re-reads availability while the operator walks back
 * from turning phone approvals on at the computer. UI cadence matched to the
 * web reference (`pair.tsx` D15, 5 s); it polls only the read-only availability
 * endpoint, never re-files blindly, so filing rate limits are untouched. */
export const UNAVAILABLE_POLL_MS = 5000;
/** After this long on the waiting screen, add the "don't see it?" hint. */
export const NOT_SEEN_HINT_MS = 60_000;

const WITHDRAW_TAG = "lop-pair-withdraw-v1";

export const TERMINAL_REASONS: ReadonlySet<string> = new Set([
	"strikes_exhausted",
	"denied_by_user",
	"withdrawn",
	"expired",
	"paired",
]);

export type Availability = "available" | "unavailable" | "unsupported";

export type FileOutcome =
	| { kind: "filed"; pending: PendingPair }
	| { kind: "busy_same"; requestId: string }
	| { kind: "busy_other" }
	| { kind: "rate_limited"; retryAfterS: number | null }
	| { kind: "revoked" }
	| { kind: "unavailable" };

export type WithdrawOutcome = "withdrawn" | "in_progress";

/** The pairing routes the flow drives; RelayEndpoints satisfies it structurally. */
export interface PairingEndpoints {
	pairAvailability(): Promise<PairAvailability>;
	pairRequestClaim(input: {
		spki: string;
		commit: string;
	}): Promise<PairClaimResponse>;
	pairRequestFile(input: PairFilingInput): Promise<PairFileResult>;
	pairRequestStatus(requestId: string): Promise<PairRequestStatus>;
	pairWithdraw(requestId: string, sig: string): Promise<PairWithdrawResult>;
	pairingStatus(deviceId: string): Promise<PairingStatusValue>;
}

/** A refusal the flow does not model as its own outcome (unknown code, or a
 * status like 4xx without a recognised code). The screen shows the refusal
 * sentence and the machine code for support. */
export class PairingRefusalError extends Error {
	override readonly name = "PairingRefusalError";
	readonly code?: string;
	readonly status: number;
	constructor(refusal: { status: number; code?: string; message?: string }) {
		super(refusal.message ?? "pairing was refused");
		this.status = refusal.status;
		this.code = refusal.code;
	}
}

export async function checkAvailability(
	endpoints: PairingEndpoints,
): Promise<Availability> {
	const answer = await endpoints.pairAvailability();
	if (answer.available) return "available";
	return answer.reason === "unsupported" ? "unsupported" : "unavailable";
}

function modeFromRecord(record: PairRecord): PairMode {
	const via = record.what?.pair_phone?.via;
	return via?.route === "radient" && via?.attested === "edge-v1"
		? "confirm"
		: "code";
}

function classifyRefusal(
	refusal: PairFilingRefusal,
): Exclude<FileOutcome, { kind: "filed" }> | null {
	switch (refusal.code) {
		case "pair_request_pending":
			if (refusal.sameKey === true && typeof refusal.requestId === "string")
				return { kind: "busy_same", requestId: refusal.requestId };
			return { kind: "busy_other" };
		case "pair_filing_rate_limited": {
			const seconds = refusal.retryAfterS;
			const usable = typeof seconds === "number" && Number.isFinite(seconds);
			return {
				kind: "rate_limited",
				retryAfterS: usable ? Math.max(0, Math.ceil(seconds)) : null,
			};
		}
		case "pair_device_revoked":
			return { kind: "revoked" };
		case "approval_anchor_unavailable":
			return { kind: "unavailable" };
		default:
			return null;
	}
}

/** U15: forget a removed phone's certificate, pending request and key, then mint
 * a fresh key so the next request names a device id the computer has NOT revoked
 * (`pair_op.require_filing_shape` refuses a revoked device id until the operator
 * authorises it on the computer). Clearing the stored certificate first is what
 * keeps `/pair` hydration from comparing the old certificate against the new key
 * and failing with `key-mismatch` instead of offering to pair again. */
export async function rekeyAfterRevocation(input: {
	hardware: HardwareKeyAdapter;
	storage?: PairingStorage;
	pendingStorage?: PendingPairStorage;
}): Promise<void> {
	await input.storage?.clear();
	await input.pendingStorage?.clear();
	await forgetDeviceKey(input.hardware);
	await loadOrCreateDevicePoint(input.hardware);
}

/** Claim then reveal/file. The order is the security shape: the commit goes
 * first, the computer's nonce comes back, and only then is `np` revealed. */
export async function fileRequest(input: {
	endpoints: PairingEndpoints;
	name: string;
	platform: PairPlatform;
	pendingStorage: PendingPairStorage;
	storage?: PairingStorage;
	hardware: HardwareKeyAdapter;
	randomBytes?: (count: number) => Promise<Uint8Array>;
}): Promise<FileOutcome> {
	const randomBytes = input.randomBytes ?? secureRandomBytes;
	const point = await loadOrCreateDevicePoint(input.hardware);
	const spki = encodePoint(point);
	const np = await randomBytes(32);
	const commit = sasCommit(np);
	let claim: PairClaimResponse;
	try {
		claim = await input.endpoints.pairRequestClaim({ spki, commit });
	} catch (failure) {
		if (isRelayError(failure) && failure.code === "approval_anchor_unavailable")
			return { kind: "unavailable" };
		throw failure;
	}
	const requestId = requestIdFromBytes(await randomBytes(8));
	const filed = await input.endpoints.pairRequestFile({
		request_id: requestId,
		spki,
		commit,
		np: base64UrlEncode(np),
		name: input.name,
		platform: input.platform,
	});
	if (!filed.ok) {
		const outcome = classifyRefusal(filed.refusal);
		if (outcome === null) throw new PairingRefusalError(filed.refusal);
		if (outcome.kind === "revoked")
			await rekeyAfterRevocation({
				hardware: input.hardware,
				storage: input.storage,
				pendingStorage: input.pendingStorage,
			});
		return outcome;
	}
	const record = filed.record;
	const pending: PendingPair = {
		version: 1,
		requestId: record.request_id || requestId,
		deviceId: record.device?.device_id || deviceIdFor(point),
		approvalId: record.approval_id,
		np: base64UrlEncode(np),
		nd: claim.nd,
		computerPub:
			record.what?.pair_phone?.computer_id_pub || claim.computer_id_pub,
		mode: modeFromRecord(record),
		expiresAt: Math.floor(Number(record.expires_at ?? claim.expires_at ?? 0)),
	};
	await input.pendingStorage.write(pending);
	return { kind: "filed", pending };
}

/** The six digits for a pending request, recomputed from what was persisted. */
export async function sasFor(
	pending: PendingPair,
	hardware: HardwareKeyAdapter,
): Promise<string> {
	const point = await existingDevicePoint(hardware);
	return sasCode({
		np: base64UrlDecode(pending.np),
		nd: base64UrlDecode(pending.nd),
		devicePoint: point,
		computerPoint: base64UrlDecode(pending.computerPub),
		approvalId: pending.approvalId,
	});
}

/** Poll the filed request. A 404 is mapped to expired by the endpoint. */
export function pollRequest(
	endpoints: PairingEndpoints,
	requestId: string,
): Promise<PairRequestStatus> {
	return endpoints.pairRequestStatus(requestId);
}

/** Cancel this phone's own request, signed so only this key can. */
export async function withdrawRequest(input: {
	endpoints: PairingEndpoints;
	hardware: HardwareKeyAdapter;
	pendingStorage: PendingPairStorage;
	requestId: string;
}): Promise<WithdrawOutcome> {
	const message = new TextEncoder().encode(`${WITHDRAW_TAG}${input.requestId}`);
	const raw = await input.hardware.sign(DEVICE_KEY_ALIAS, message);
	const sig = bytesToHex(rawSignatureToDer(raw));
	const result = await input.endpoints.pairWithdraw(input.requestId, sig);
	if (result.ok) {
		await input.pendingStorage.clear();
		return "withdrawn";
	}
	if (result.code === "approval_in_progress") return "in_progress";
	/* Unknown or already-gone requests have nothing left to cancel; treating
	 * them as withdrawn lets the person start again instead of looping. */
	if (result.status === 404) {
		await input.pendingStorage.clear();
		return "withdrawn";
	}
	throw new PairingRefusalError({
		status: result.status,
		code: result.code,
	});
}

/** `paired`: fetch and keep the certificate, then clear the pending request. */
export async function completePairing(input: {
	endpoints: PairingEndpoints;
	hardware: HardwareKeyAdapter;
	storage: PairingStorage;
	pendingStorage: PendingPairStorage;
	pending: PendingPair;
	now?: () => number;
}): Promise<{ record: PairingRecord; evaluation: AuthorityEvaluation }> {
	const status = await input.endpoints.pairingStatus(input.pending.deviceId);
	if (!status.paired || !status.certificate)
		throw new Error("certificate not ready");
	const now = (input.now ?? Date.now)();
	const point = await existingDevicePoint(input.hardware);
	const base: PairingRecord = {
		version: 1,
		deviceId: input.pending.deviceId.toLowerCase(),
		spki: encodePoint(point),
		pending: true,
		deadline: Math.floor(Math.max(now, input.pending.expiresAt * 1000)),
		name: status.name,
	};
	const record = applyPairingStatus(base, status, point);
	const evaluation = evaluateAuthority(record, point, now);
	if (evaluation.kind === "invalid")
		throw new PairingMismatchError("pairing status failed the readiness fence");
	await input.storage.write(record);
	await input.pendingStorage.clear();
	return { record, evaluation };
}

/** Whole minutes left, rounded up (0 once unlocked). The spoken rate-limit line
 * is pinned to this bucket so it changes at most once per minute and once more
 * on unlock, while the visual m:ss line ticks freely. */
export function minuteBucket(seconds: number): number {
	return Math.max(0, Math.ceil(seconds / 60));
}

/** Seconds → "m:ss", the format the computer's card counts down in. */
export function formatCountdown(seconds: number): string {
	const whole = Math.max(0, Math.ceil(seconds));
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export type {
	PairFilingInput,
	PairingStorage,
	PairPlatform,
	PendingPair,
	PendingPairStorage,
};
