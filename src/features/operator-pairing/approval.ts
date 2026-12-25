import { type CommandBody, isRelayError, type RelayEndpoints } from "@/relay";
import { type AuthorityReason, evaluateAuthority } from "./authority";
import {
	bytesToHex,
	CHALLENGE_HEX_CHARS,
	DEVICE_KEY_ALIAS,
	rawSignatureToDer,
	signedMessageBytes,
	type uncompressedPoint,
} from "./crypto";
import {
	existingDevicePoint,
	type HardwareKeyAdapter,
	nativeHardwareKey,
} from "./hardware";
import { defaultPairingStorage, type PairingStorage } from "./storage";

const CHALLENGE_HEX = /^[0-9a-f]{64}$/i;

export const AUTHORITY_REFUSAL_CODES = [
	"operator_authority_required",
	"operator_authority_unconfigured",
] as const;

export function isAuthorityRefusal(failure: unknown): boolean {
	return (
		isRelayError(failure) &&
		failure.code !== undefined &&
		(AUTHORITY_REFUSAL_CODES as readonly string[]).includes(failure.code)
	);
}

export class AuthorityNotReadyError extends Error {
	override readonly name = "AuthorityNotReadyError";
	constructor(
		readonly reason: AuthorityReason | "pending" | "key-unavailable",
		options?: ErrorOptions,
	) {
		super(`operator approval authority is not ready: ${reason}`, options);
	}
}

export interface OperatorProofFields {
	operator_sig: string;
	operator_key_id: string;
	operator_cert: string;
}

type DeviceBytes = ReturnType<typeof uncompressedPoint>;

/** Sign one fresh approve challenge with the original, unhashed message bytes.
 * Every retry calls this again with a new challenge; no proof is cached here. */
export async function signApprovalProof(input: {
	sessionId: string;
	requestId: string;
	challenge: string;
	storage?: PairingStorage;
	hardware?: HardwareKeyAdapter;
	now?: () => number;
}): Promise<OperatorProofFields> {
	if (
		!input.sessionId ||
		!input.requestId ||
		!CHALLENGE_HEX.test(input.challenge) ||
		input.challenge.length !== CHALLENGE_HEX_CHARS
	)
		throw new Error(
			"refusing to sign an unbound or malformed approval challenge",
		);
	const storage = input.storage ?? (await defaultPairingStorage());
	const hardware = input.hardware ?? (await nativeHardwareKey());
	const record = await storage.read();
	if (record === null) throw new AuthorityNotReadyError("incomplete");

	let point: DeviceBytes;
	try {
		point = await existingDevicePoint(hardware);
	} catch (cause) {
		throw new AuthorityNotReadyError("key-unavailable", { cause });
	}
	const evaluation = evaluateAuthority(
		record,
		point,
		(input.now ?? Date.now)(),
	);
	if (evaluation.kind !== "ready")
		throw new AuthorityNotReadyError(
			evaluation.reason ??
				(evaluation.kind === "pending" ? "pending" : "incomplete"),
		);
	if (!record.certificate || !record.operatorKeyId)
		throw new AuthorityNotReadyError("incomplete");

	const raw = await hardware.sign(
		DEVICE_KEY_ALIAS,
		signedMessageBytes({
			action: "approve",
			sessionId: input.sessionId,
			requestId: input.requestId,
			challenge: input.challenge,
		}),
	);
	return {
		operator_sig: bytesToHex(rawSignatureToDer(raw)),
		operator_key_id: record.operatorKeyId,
		operator_cert: record.certificate,
	};
}

export type ApprovalEndpoints = Pick<
	RelayEndpoints,
	"command" | "operatorChallenge"
>;

/**
 * Preserve the relay's ordinary approval path, and answer only its typed
 * authority refusal with this phone's proof. Deny never challenges or signs.
 * There is deliberately no retry loop: an ambiguous signed POST returns to the
 * operator, who reviews the still-pending request and taps Approve again.
 */
export async function submitApprovalAnswer(input: {
	endpoints: ApprovalEndpoints;
	sessionId: string;
	requestId: string;
	approved: boolean;
	remember: boolean;
	signProof?: typeof signApprovalProof;
}): Promise<unknown> {
	const plain = {
		op: "approval_answer",
		request_id: input.requestId,
		approved: input.approved,
		remember: input.remember,
	} as const;
	if (!input.approved) return input.endpoints.command(input.sessionId, plain);

	try {
		return await input.endpoints.command(input.sessionId, plain);
	} catch (failure) {
		if (!isAuthorityRefusal(failure)) throw failure;
	}

	const challenge = await input.endpoints.operatorChallenge(input.sessionId, {
		action: "approve",
		request_id: input.requestId,
	});
	const signProof = input.signProof ?? signApprovalProof;
	const proof = await signProof({
		sessionId: input.sessionId,
		requestId: input.requestId,
		challenge: challenge.challenge,
	});
	const body: CommandBody & OperatorProofFields = { ...plain, ...proof };
	return input.endpoints.command(input.sessionId, body);
}
