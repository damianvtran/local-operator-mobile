/**
 * Two-step confirmation ("step-up") for a tunnel session mint.
 *
 * `POST /v1/tunnels/session/code` answers `401 stepup_required` when the
 * reader's sign-in has not confirmed a second factor recently enough, while the
 * same token still reads `/v1/me` and `/v1/tunnels`. A fresh Radient sign-in
 * does not help: the system browser reuses the console session without asking
 * for a code. The remedy is `POST /v1/auth/mfa/step-up` with the SAME OAuth
 * access token and one authenticator or recovery code; it stamps the token's
 * sign-in (`sid`), after which the mint is retried once.
 *
 * Contract source: local-operator `local_operator/tunnels/stepup.py`
 * (`complete_step_up`), the desktop client of the same endpoint. Each refusal
 * has its own remedy, so each is its own failure:
 *
 * | Answer | Failure | Remedy |
 * | --- | --- | --- |
 * | 2xx | none | Clear the host's negative cache, retry the mint once |
 * | 401 `invalid_code` / `code_replayed` | `invalid-code` | Ask again (never automatically) |
 * | 429, or `mfa_locked` | `locked` | Wait out `Retry-After`; no attempt meanwhile |
 * | 403 `reauth_required` | `reauth` | A full Radient sign-in: the token has no `sid` |
 * | no answer | `network` | Retry |
 *
 * Neither the code nor the token is logged, and no server sentence is shown:
 * only the code literal and `attempts_left` / `retry_after` are read.
 */

import { z } from "zod";
import { readWithDeadline, resolveFetch } from "../relay/platform-fetch";
import { RADIENT_API_BASE } from "./discovery";
import {
	bodyCode,
	clearStepUpRequired,
	retryAfterFrom,
	type TunnelSessionDeps,
} from "./tunnel-session";

const TRAILING_SLASHES = /\/+$/;

export type TunnelStepUpFailure =
	/** 401 `invalid_code` or `code_replayed`: the code was wrong or already used. */
	| "invalid-code"
	/** 429 or `mfa_locked`: too many attempts; wait before the next. */
	| "locked"
	/** 403 `reauth_required`: this sign-in cannot be stepped up at all. */
	| "reauth"
	/** No answer. */
	| "network"
	/** 5xx/408: Radient answered but could not serve the request. */
	| "unavailable"
	/** Any other refusal. */
	| "rejected";

export class TunnelStepUpError extends Error {
	override readonly name = "TunnelStepUpError";
	readonly failure: TunnelStepUpFailure;
	readonly status?: number;
	/** Wrong codes the server will still take before it revokes the sign-in. */
	readonly attemptsLeft?: number;
	/** `code_replayed`: the code was right but already spent. */
	readonly replayed?: boolean;
	/** From `Retry-After`, or the body's `retry_after` seconds. */
	readonly retryAfterMs?: number;
	constructor(
		failure: TunnelStepUpFailure,
		message: string,
		extra: {
			status?: number;
			attemptsLeft?: number;
			replayed?: boolean;
			retryAfterMs?: number;
		} = {},
	) {
		super(message);
		this.failure = failure;
		if (extra.status !== undefined) this.status = extra.status;
		if (extra.attemptsLeft !== undefined)
			this.attemptsLeft = extra.attemptsLeft;
		if (extra.replayed !== undefined) this.replayed = extra.replayed;
		if (extra.retryAfterMs !== undefined)
			this.retryAfterMs = extra.retryAfterMs;
	}
}

/** Exactly one of the two: the endpoint refuses a body with both or neither. */
export type TunnelStepUpSecret = { code: string } | { recoveryCode: string };

export interface TunnelStepUpResult {
	method: string | null;
	stepupFreshUntil: string | null;
	recoveryCodesLeft: number | null;
}

const resultSchema = z.looseObject({
	method: z.string().optional(),
	stepup_fresh_until: z.string().optional(),
	recovery_codes_left: z.number().optional(),
});

/** lop's `MAX_RETRY_AFTER_S` bound for a body-supplied `retry_after`: a larger
 *  value is not a wait anyone should be told to sit out, so it is ignored. */
const MAX_RETRY_AFTER_SECONDS = 3600;

function bodyRetryAfterMs(value: unknown): number | undefined {
	const sources: unknown[] = [value];
	if (typeof value === "object" && value !== null)
		sources.push((value as { result?: unknown }).result);
	for (const source of sources) {
		if (typeof source !== "object" || source === null) continue;
		const raw = (source as { retry_after?: unknown }).retry_after;
		if (
			typeof raw === "number" &&
			Number.isFinite(raw) &&
			raw > 0 &&
			raw <= MAX_RETRY_AFTER_SECONDS
		)
			return raw * 1000;
	}
	return undefined;
}

/** Concurrent submissions for the same host (a double tap, two screens) share
 *  one request: a second POST of the same code would answer `code_replayed`
 *  and count against the reader's attempts. */
const inFlight = new Map<string, Promise<TunnelStepUpResult>>();

export function submitTunnelStepUp(
	input: {
		hostname: string;
		oauthAccessToken: string;
		secret: TunnelStepUpSecret;
	},
	deps: TunnelSessionDeps = {},
): Promise<TunnelStepUpResult> {
	const key = input.hostname.toLowerCase();
	const existing = inFlight.get(key);
	if (existing) return existing;
	const flight = postStepUp(input, deps).finally(() => {
		if (inFlight.get(key) === flight) inFlight.delete(key);
	});
	inFlight.set(key, flight);
	return flight;
}

async function postStepUp(
	input: {
		hostname: string;
		oauthAccessToken: string;
		secret: TunnelStepUpSecret;
	},
	deps: TunnelSessionDeps,
): Promise<TunnelStepUpResult> {
	const body =
		"code" in input.secret
			? { code: input.secret.code.trim() }
			: { recovery_code: input.secret.recoveryCode.trim() };
	const url = `${(deps.apiBase ?? RADIENT_API_BASE).replace(TRAILING_SLASHES, "")}/v1/auth/mfa/step-up`;
	let response: Response;
	let parsed: unknown;
	try {
		const result = await readWithDeadline(
			resolveFetch(deps.fetchImpl),
			url,
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json",
					authorization: `Bearer ${input.oauthAccessToken}`,
				},
				body: JSON.stringify(body),
				credentials: "omit",
				...(deps.signal ? { signal: deps.signal } : {}),
			},
			deps.timeoutMs ?? 20_000,
			async (answer): Promise<unknown> => {
				try {
					return await answer.json();
				} catch {
					return undefined;
				}
			},
		);
		response = result.response;
		parsed = result.body;
	} catch {
		throw new TunnelStepUpError("network", "step-up could not reach Radient");
	}

	const code = bodyCode(parsed);
	const status = response.status;
	if (status === 429 || code === "mfa_locked") {
		const retryAfterMs = retryAfterFrom(response) ?? bodyRetryAfterMs(parsed);
		throw new TunnelStepUpError("locked", "step-up is locked", {
			status,
			...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
		});
	}
	if (status === 403 && code === "reauth_required")
		throw new TunnelStepUpError("reauth", "step-up needs a new sign-in", {
			status,
		});
	if (status === 401 && (code === "invalid_code" || code === "code_replayed")) {
		const raw =
			typeof parsed === "object" && parsed !== null
				? (parsed as { attempts_left?: unknown }).attempts_left
				: undefined;
		throw new TunnelStepUpError("invalid-code", "step-up code was refused", {
			status,
			replayed: code === "code_replayed",
			...(typeof raw === "number" && Number.isInteger(raw) && raw >= 0
				? { attemptsLeft: raw }
				: {}),
		});
	}
	if (status >= 500 || status === 408)
		throw new TunnelStepUpError("unavailable", "step-up is unavailable", {
			status,
		});
	if (status < 200 || status >= 300)
		throw new TunnelStepUpError(
			"rejected",
			`step-up was refused (HTTP ${status})`,
			{ status },
		);

	/* Success may arrive flat or under the `{msg, result}` envelope; the fields
	 *  are optional either way, so a bare 2xx is still a success. */
	const result =
		typeof parsed === "object" &&
		parsed !== null &&
		typeof (parsed as { result?: unknown }).result === "object"
			? (parsed as { result: unknown }).result
			: parsed;
	const fields = resultSchema.safeParse(result ?? {});
	clearStepUpRequired(input.hostname);
	return {
		method: fields.success ? (fields.data.method ?? null) : null,
		stepupFreshUntil: fields.success
			? (fields.data.stepup_fresh_until ?? null)
			: null,
		recoveryCodesLeft: fields.success
			? (fields.data.recovery_codes_left ?? null)
			: null,
	};
}
