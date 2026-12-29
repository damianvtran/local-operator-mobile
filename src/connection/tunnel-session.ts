/**
 * Tunnel sessions: mint, refresh, re-mint, revoke.
 *
 * The reason this layer exists at all is that a Radient OAuth access token (1 h,
 * refreshable) is already audienced to `lop`, and the tunnel control plane already
 * accepts a `lop` audience — so the app mints its OWN tunnel session against
 * public endpoints with **zero server changes** (`ADR 0002` §3). The desktop
 * client's browser flow is not needed, and its client id is reused as-is.
 *
 * The two-step mint, and what each step guarantees:
 *
 * 1. `POST /v1/tunnels/session/code` (Bearer OAuth token) returns a one-time code
 *    with a 2-minute TTL, bound to the hostname, the challenge and the state. It
 *    is stored hashed and consumed with `FindOneAndDelete`, so a wrong
 *    `code_verifier` BURNS the code — there is no second attempt with it.
 * 2. `POST /v1/tunnels/session/token` (public) exchanges code + verifier for
 *    `{access_token, refresh_token, expires_in: 300, refresh_expires_in}`.
 *
 * Lifecycle, all one policy and therefore all in this file:
 *
 * | Event | Action |
 * | --- | --- |
 * | Grant has < 60 s left | Refresh proactively, SINGLE-FLIGHT, before the next request |
 * | A request returns `401` + `X-Radient-Login` | Refresh once, retry once; a second failure re-mints |
 * | Refresh fails with `invalid_grant` | Re-mint from a fresh OAuth access token |
 * | The refresh handle is > 25 days old | Re-mint silently — it is ABSOLUTE and never rotates, so it cannot be extended |
 * | Any `429` | Exponential backoff with jitter: the session endpoints are per-IP limited, and a stampede takes out refresh for every device behind that address |
 */

import { z } from "zod";
import { readWithDeadline, resolveFetch } from "../relay/platform-fetch";
import { envelopeSchema, RADIENT_API_BASE } from "./discovery";
import { type CryptoDeps, createPkcePair, randomState } from "./pkce";
import { RADIENT_COOKIES } from "./profile";
import {
	parseOrgMfaForbidden,
	type RadientMfaRequirement,
} from "./radient-oauth";

/* Hoisted: a session request is built on every call to the control plane. */
const TRAILING_SLASHES = /\/+$/;
const DELTA_SECONDS = /^\d+$/;

/** The grant's life. `expires_in` from the server is the authority; this is only
 *  the fallback when a response omits it. */
export const GRANT_SECONDS = 300;
/** Refresh this long before the grant dies, so a request in flight never straddles
 *  the boundary. */
export const GRANT_REFRESH_MARGIN_MS = 60_000;
/** The refresh handle's life is ABSOLUTE and it never rotates, which is why
 *  re-minting is the only renewal and why the day-25 job exists. */
export const HANDLE_ABSOLUTE_DAYS = 30;
export const HANDLE_REMINT_AFTER_DAYS = 25;
const DAY_MS = 24 * 60 * 60 * 1000;

const sessionCodeSchema = z.looseObject({
	code: z.string(),
	state: z.string().optional(),
	callback_uri: z.string().optional(),
});

const sessionTokenSchema = z.looseObject({
	access_token: z.string(),
	refresh_token: z.string(),
	token_type: z.string().optional(),
	expires_in: z.number().optional(),
	refresh_expires_in: z.number().optional(),
});

export type TunnelTokens = z.output<typeof sessionTokenSchema>;

/** The session as the app holds it. `mintedAt` is what makes the day-25 re-mint
 *  schedulable without trusting a countdown a device clock can move. */
export interface TunnelSession {
	grant: string;
	grantExpiresAt: number;
	refreshHandle: string;
	refreshExpiresAt: number;
	hostname: string;
	tunnelId: string;
	mintedAt: number;
}

export type TunnelSessionFailure =
	/** 402: this tunnel's billing is inactive, so no session can be minted. */
	| "billing"
	/** 401: the phone's OAuth token is not accepted. */
	| "oauth"
	/** 401 `stepup_required`: the token IS accepted (`/v1/me` answers 200) but
	 *  its sign-in needs a fresh two-step confirmation before a tunnel session
	 *  can be minted. A new Radient sign-in does not clear it — the system
	 *  browser reuses the console session without asking for a code — so it must
	 *  never map to `oauth` (TestFlight loop, 2026-12-28). */
	| "stepup"
	/** Server-owned refusals have distinct remedies; none imply device pairing. */
	| "disabled"
	| "harness"
	| "account"
	/** A successful response violated this app's wire contract. */
	| "contract"
	/** Any other refusal, carrying the server's sentence. */
	| "rejected"
	/** No answer at all. */
	| "network"
	/** 5xx/408: the control plane answered but could not serve the request — a
	 *  deploy, an overloaded edge. Transient by nature, so it is retried like
	 *  `network`; distinct from it because Radient WAS reached, and copy that says
	 *  "check this device's connection" would send the reader to the wrong place. */
	| "unavailable"
	/** 429: back off, the limiter is per-IP. */
	| "rate-limited";

export class TunnelSessionError extends Error {
	override readonly name = "TunnelSessionError";
	readonly failure: TunnelSessionFailure;
	readonly status?: number;
	/** Set from `Retry-After` when the server sent one. */
	readonly retryAfterMs?: number;
	/** Classified org-enforced MFA requirement from `403 org_mfa_*` or refresh
	 *  `401 invalid_grant` subtype, when present. */
	readonly mfa?: RadientMfaRequirement;
	/** The `stepup_required` challenge, set only on the `stepup` failure. */
	readonly stepUp?: TunnelStepUpChallenge;
	constructor(
		failure: TunnelSessionFailure,
		message: string,
		status?: number,
		retryAfterMs?: number,
		mfa?: RadientMfaRequirement,
		stepUp?: TunnelStepUpChallenge,
	) {
		super(message);
		this.failure = failure;
		if (status !== undefined) this.status = status;
		if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
		if (mfa !== undefined) this.mfa = mfa;
		if (stepUp !== undefined) this.stepUp = stepUp;
	}
}

/** What a `401 stepup_required` asks for. Only these two fields are read from
 *  the body; nothing else the server sent is kept or shown. */
export interface TunnelStepUpChallenge {
	/** How recent the confirmation must be, in seconds, when the server said. */
	maxAgeSeconds: number | null;
	/** The methods the server accepts (`totp`, `recovery_code`). */
	methods: readonly string[];
}

/** The refusal's machine code: `{code}` flat, or `{error: {code}}` nested —
 *  the same two shapes lop's `_body_code` reads. */
export function bodyCode(value: unknown): string | null {
	if (typeof value !== "object" || value === null) return null;
	const body = value as { code?: unknown; error?: unknown };
	if (typeof body.code === "string" && body.code.length > 0) return body.code;
	if (typeof body.error === "object" && body.error !== null) {
		const nested = (body.error as { code?: unknown }).code;
		if (typeof nested === "string" && nested.length > 0) return nested;
	}
	return null;
}

function stepUpChallengeFrom(value: unknown): TunnelStepUpChallenge {
	const body =
		typeof value === "object" && value !== null
			? (value as { max_age?: unknown; methods?: unknown })
			: {};
	return {
		maxAgeSeconds:
			typeof body.max_age === "number" && Number.isFinite(body.max_age)
				? body.max_age
				: null,
		methods: Array.isArray(body.methods)
			? body.methods.filter((m): m is string => typeof m === "string")
			: [],
	};
}

export interface TunnelSessionDeps {
	fetchImpl?: typeof globalThis.fetch;
	/** Total control-plane request budget, including the response body. Uses the
	 * same 20 s budget as relay HTTP, OAuth and discovery, not a new retry policy. */
	timeoutMs?: number;
	now?: () => number;
	crypto?: CryptoDeps;
	apiBase?: string;
	/** Sleeps for a backoff. Injected so a rate-limit test does not wait. */
	sleep?: (ms: number) => Promise<void>;
	/** Jitter source for the backoff. */
	random?: () => number;
	/** Cancels the in-flight control-plane call. Set per call by the manager from
	 *  the request that needs the session: a route switch or a request deadline
	 *  must not leave a renewal running for a caller that has gone. */
	signal?: AbortSignal;
}

function apiUrl(deps: TunnelSessionDeps, path: string): string {
	return `${(deps.apiBase ?? RADIENT_API_BASE).replace(TRAILING_SLASHES, "")}${path}`;
}

export function retryAfterFrom(response: Response): number | undefined {
	const raw = response.headers.get("retry-after");
	if (!raw) return undefined;
	const trimmed = raw.trim();
	if (DELTA_SECONDS.test(trimmed)) return Number(trimmed) * 1000;
	const date = Date.parse(trimmed);
	if (Number.isNaN(date)) return undefined;
	return Math.max(0, date - Date.now());
}

/** One POST to the control plane, with every failure mode classified once. */
async function postSession(
	url: string,
	body: unknown,
	what: string,
	deps: TunnelSessionDeps,
	bearer?: string,
): Promise<unknown> {
	const fetchImpl = resolveFetch(deps.fetchImpl);
	let response: Response;
	let parsed: unknown;
	try {
		/* Foreground grant maintenance has no relay-request signal. If its POST
		 * hangs, every list/transcript open joins the same single-flight forever:
		 * their own deadlines abandon a waiter, not the manager's flight. Bound
		 * the owner through body consumption so later retries can get a new grant.
		 * Reuse the account request budget and deadline primitive, including its
		 * race for transports that fail to honour AbortSignal after suspension. */
		const result = await readWithDeadline(
			fetchImpl,
			url,
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json",
					...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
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
		throw new TunnelSessionError("network", `${what} could not reach Radient`);
	}

	if (response.status === 429) {
		throw new TunnelSessionError(
			"rate-limited",
			`${what} was rate limited`,
			429,
			retryAfterFrom(response),
		);
	}
	if (response.status === 402) {
		throw new TunnelSessionError(
			"billing",
			"Remote access is not active for this tunnel. Check its billing in the Radient console.",
			402,
		);
	}
	if (response.status === 401) {
		if (bodyCode(parsed) === "stepup_required")
			throw new TunnelSessionError(
				"stepup",
				`${what} needs a two-step confirmation`,
				401,
				undefined,
				undefined,
				stepUpChallengeFrom(parsed),
			);
		throw new TunnelSessionError(
			"oauth",
			`${what} was refused: sign in with Radient again`,
			response.status,
		);
	}
	if (response.status === 403) {
		/* Direct org credit/MFA gate (`OrgMFAGuard` on `/v1/tunnels/*`, RFC §3.1):
		 * a `403 org_mfa_*` requires interactive Radient sign-in with two-step
		 * verification, not a "tunnel disabled" console check. */
		const mfa = parseOrgMfaForbidden(parsed);
		if (mfa) {
			throw new TunnelSessionError(
				"oauth",
				`${what} requires two-step verification`,
				403,
				undefined,
				mfa,
			);
		}
		throw new TunnelSessionError("disabled", "tunnel is unavailable", 403);
	}
	if (response.status === 404) {
		const missingHarness =
			describeEnvelope(parsed)?.includes("harness") === true;
		throw new TunnelSessionError(
			missingHarness ? "harness" : "account",
			"tunnel access was refused",
			404,
		);
	}
	if (!response.ok) {
		const detail =
			describeEnvelope(parsed) ?? `${what} failed (HTTP ${response.status})`;
		/* A server-side outage is not a refusal. As `rejected` it mapped to the
		 * `diagnostic` surface, which the live list stream treats as terminal: one
		 * 5xx on the grant renewal a live route makes every ~4 minutes ended the
		 * connection for good, with no reconnect on its own (TestFlight 453,
		 * "disconnects after some time with no reason"). */
		if (response.status >= 500 || response.status === 408)
			throw new TunnelSessionError(
				"unavailable",
				detail,
				response.status,
				retryAfterFrom(response),
			);
		throw new TunnelSessionError("rejected", detail, response.status);
	}
	return parsed;
}

/** The refusal writer differs from success envelopes. httpErrorResponse in
 * cmd/server/main.go uses {error}; retain msg/message for older servers. A 404
 * must use this actual reason, since status alone cannot distinguish a missing
 * harness from an owner-scoped record that is unavailable. */
function describeEnvelope(value: unknown): string | null {
	if (typeof value !== "object" || value === null) return null;
	const body = value as { error?: unknown; msg?: unknown; message?: unknown };
	const msg = body.error ?? body.msg ?? body.message;
	return typeof msg === "string" && msg.length > 0 ? msg : null;
}

/** How long a `stepup_required` answer stands in for the next mint of the
 *  same host: lop's `STEPUP_NEGATIVE_CACHE_S` (`tunnels/stepup.py`), so the
 *  phone and the desktop back off the same endpoint alike. The invariant it
 *  relies on: the answer cannot change until the reader confirms (which clears
 *  the entry, `clearStepUpRequired`) or the server's own state moves, and a
 *  60 s lag on the second only costs one extra prompt. */
export const STEPUP_NEGATIVE_CACHE_MS = 60_000;

/** Per HOST and SIGN-IN, not per manager: a route switch builds a new manager,
 *  and the foreground warm-up, the live list's renewal and a Retry each mint
 *  through whichever manager is current — all of them must share the one
 *  answer rather than each re-asking `/session/code` while a prompt is open.
 *  The OAuth token is part of the key because the answer belongs to that
 *  sign-in: a new sign-in (or an hourly rotation, at the cost of one request)
 *  is asked afresh rather than refused from an older sign-in's record. */
const stepUpPending = new Map<
	string,
	{ error: TunnelSessionError; until: number }
>();

/** Bumped by every clear. A mint records its `stepup_required` only if no
 *  clear happened while it was in flight: a pre-confirmation answer landing
 *  after a successful step-up would otherwise re-arm the record and refuse
 *  the retry locally — and the reader's next try could spend a single-use
 *  recovery code on a sign-in that was already confirmed. */
const stepUpEpochs = new Map<string, number>();
let stepUpGlobalEpoch = 0;

const hostKey = (hostname: string): string => hostname.toLowerCase();

/** FNV-1a: the record must not keep the token itself, only tell two apart. */
function tokenFingerprint(token: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < token.length; index += 1) {
		hash ^= token.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36);
}

const recordKey = (hostname: string, token: string): string =>
	`${hostKey(hostname)}\u0000${tokenFingerprint(token)}`;

function stepUpEpoch(hostname: string): string {
	return `${stepUpGlobalEpoch}.${stepUpEpochs.get(hostKey(hostname)) ?? 0}`;
}

function pendingStepUp(
	hostname: string,
	token: string,
	now: number,
): TunnelSessionError | null {
	const key = recordKey(hostname, token);
	const entry = stepUpPending.get(key);
	if (!entry) return null;
	if (entry.until <= now) {
		stepUpPending.delete(key);
		return null;
	}
	return entry.error;
}

/** Forgets every recorded `stepup_required` for `hostname` (after a
 *  successful step-up), or with no host every record (sign-out, a revoked
 *  authorization, tests). */
export function clearStepUpRequired(hostname?: string): void {
	if (hostname === undefined) {
		stepUpPending.clear();
		stepUpGlobalEpoch += 1;
		return;
	}
	const host = hostKey(hostname);
	stepUpEpochs.set(host, (stepUpEpochs.get(host) ?? 0) + 1);
	for (const key of [...stepUpPending.keys()])
		if (key.startsWith(`${host}\u0000`)) stepUpPending.delete(key);
}

/** Builds the app's session shape from a token response. `refresh_expires_in` is
 *  the remaining seconds of the 30-day window, so it can be shorter than 30 days
 *  and must be used as given. */
export function sessionFromTokens(
	tokens: TunnelTokens,
	input: { hostname: string; tunnelId: string },
	now: () => number = () => Date.now(),
): TunnelSession {
	const mintedAt = now();
	const grantSeconds = tokens.expires_in ?? GRANT_SECONDS;
	const handleSeconds =
		tokens.refresh_expires_in ?? (HANDLE_ABSOLUTE_DAYS * DAY_MS) / 1000;
	return {
		grant: tokens.access_token,
		grantExpiresAt: mintedAt + grantSeconds * 1000,
		refreshHandle: tokens.refresh_token,
		refreshExpiresAt: mintedAt + handleSeconds * 1000,
		hostname: input.hostname,
		tunnelId: input.tunnelId,
		mintedAt,
	};
}

/**
 * Mints a session: code, then token.
 *
 * The PKCE verifier never leaves this function, and the `state` is checked by the
 * SERVER (`session.go` compares it), which is why a mismatch is a refusal here
 * rather than a silent success.
 */
export async function mintTunnelSession(
	input: { tunnelId: string; hostname: string; oauthAccessToken: string },
	deps: TunnelSessionDeps = {},
): Promise<TunnelSession> {
	const now = deps.now ?? (() => Date.now());
	const pending = pendingStepUp(input.hostname, input.oauthAccessToken, now());
	if (pending) throw pending;
	const epoch = stepUpEpoch(input.hostname);
	const cryptoDeps = deps.crypto ?? {};
	const pkce = await createPkcePair(cryptoDeps);
	const state = await randomState(cryptoDeps);

	let codeBody: unknown;
	try {
		codeBody = await postSession(
			apiUrl(deps, "/v1/tunnels/session/code"),
			{
				tunnel_id: input.tunnelId,
				hostname: input.hostname,
				state,
				code_challenge: pkce.challenge,
				code_challenge_method: "S256",
			},
			"the tunnel session code request",
			deps,
			input.oauthAccessToken,
		);
	} catch (error) {
		if (
			error instanceof TunnelSessionError &&
			error.failure === "stepup" &&
			stepUpEpoch(input.hostname) === epoch
		)
			stepUpPending.set(recordKey(input.hostname, input.oauthAccessToken), {
				error,
				until: now() + STEPUP_NEGATIVE_CACHE_MS,
			});
		throw error;
	}

	// issueSessionCode uses responses.WriteJSON ({msg,result}); token/refresh
	// use c.JSON directly. Unwrap this endpoint only, retaining older raw servers.
	const envelope = envelopeSchema.safeParse(codeBody);
	const code = sessionCodeSchema.safeParse(
		envelope.success ? envelope.data.result : codeBody,
	);
	if (!code.success) {
		throw new TunnelSessionError(
			"contract",
			"Radient returned a session code this app could not read",
		);
	}

	const tokenBody = await postSession(
		apiUrl(deps, "/v1/tunnels/session/token"),
		{
			code: code.data.code,
			code_verifier: pkce.verifier,
			hostname: input.hostname,
		},
		"the tunnel session token exchange",
		deps,
	);

	const tokens = sessionTokenSchema.safeParse(tokenBody);
	if (!tokens.success) {
		throw new TunnelSessionError(
			"contract",
			"Radient returned session tokens this app could not read",
		);
	}
	return sessionFromTokens(
		tokens.data,
		{ hostname: input.hostname, tunnelId: input.tunnelId },
		deps.now,
	);
}

/**
 * Refreshes the grant.
 *
 * The refresh token that comes back is THE SAME ONE — deliberately not rotated
 * (`session.go:159-183`) — so the handle is carried through unchanged and only the
 * grant and its expiry move.
 */
export async function refreshTunnelSession(
	session: TunnelSession,
	deps: TunnelSessionDeps = {},
): Promise<TunnelSession> {
	const body = await postSession(
		apiUrl(deps, "/v1/tunnels/session/refresh"),
		{ refresh_token: session.refreshHandle, hostname: session.hostname },
		"the tunnel session refresh",
		deps,
	);
	const tokens = sessionTokenSchema.safeParse(body);
	if (!tokens.success) {
		throw new TunnelSessionError(
			"contract",
			"Radient returned session tokens this app could not read",
		);
	}
	const now = deps.now ?? (() => Date.now());
	const refreshedAt = now();
	return {
		...session,
		grant: tokens.data.access_token,
		grantExpiresAt:
			refreshedAt + (tokens.data.expires_in ?? GRANT_SECONDS) * 1000,
		/* The server's remaining window is authoritative when it sends one; the local
		 * `mintedAt` is never used to extend it. When it is silent, the handle is
		 * the SAME non-rotating one, so its existing absolute expiry still holds —
		 * defaulting to 0 would declare a valid 30-day handle dead and send the user
		 * to sign-in, the exact forced sign-in the day-25 re-mint prevents. */
		refreshExpiresAt:
			tokens.data.refresh_expires_in !== undefined
				? refreshedAt + tokens.data.refresh_expires_in * 1000
				: session.refreshExpiresAt,
	};
}

/**
 * Revokes the session.
 *
 * Through the tunnel first (`POST /_radient/logout`), because that is the path the
 * Worker forwards to the control plane AND the one that deletes the refresh
 * session server-side. If the hostname is gone the Worker 404s on `identity()`, so
 * the direct control-plane route is the fallback — and it is idempotent, answering
 * `200` even when the handle is unknown.
 */
export async function revokeTunnelSession(
	session: TunnelSession,
	deps: TunnelSessionDeps = {},
): Promise<{ revoked: boolean; via: "tunnel" | "control-plane" | "none" }> {
	const fetchImpl = resolveFetch(deps.fetchImpl);
	try {
		// Retirement gates the next native admission. A stale tunnel must not
		// hold that barrier forever before the control-plane fallback is tried.
		const { response } = await readWithDeadline(
			fetchImpl,
			`https://${session.hostname}/_radient/logout`,
			{
				method: "POST",
				headers: {
					accept: "application/json",
					origin: `https://${session.hostname}`,
					cookie: `${RADIENT_COOKIES.refresh}=${session.refreshHandle}`,
				},
				credentials: "omit",
				redirect: "manual",
				...(deps.signal ? { signal: deps.signal } : {}),
			},
			deps.timeoutMs ?? 20_000,
			async (answer) => {
				// Only the status is part of logout's contract; discard any body so
				// the old transport is not retained across the route switch.
				await answer.body?.cancel();
			},
		);
		if (response.ok || response.status === 303 || response.status === 204) {
			return { revoked: true, via: "tunnel" };
		}
	} catch {
		/* Fall through: a tunnel that cannot be reached still has a server-side
		 * session, and the control-plane route is reachable from anywhere. */
	}

	try {
		await postSession(
			apiUrl(deps, "/v1/tunnels/session/logout"),
			{ refresh_token: session.refreshHandle, hostname: session.hostname },
			"the tunnel session logout",
			deps,
		);
		return { revoked: true, via: "control-plane" };
	} catch {
		/* Logout is best-effort for the LOCAL state: the caller still deletes the
		 * secure-store items, and deleting this device's tokens already ends this
		 * device's access. */
		return { revoked: false, via: "none" };
	}
}

/* ------------------------------------------------------------------ policy */

/** True when the grant should be refreshed before the next request. */
export function grantNeedsRefresh(
	session: TunnelSession,
	now: () => number = () => Date.now(),
): boolean {
	return session.grantExpiresAt - now() <= GRANT_REFRESH_MARGIN_MS;
}

/** True when the handle is old enough that a re-mint must happen in the
 *  background, which is what keeps the 30-day absolute bound invisible. */
export function needsRemint(
	session: TunnelSession,
	now: () => number = () => Date.now(),
): boolean {
	return now() - session.mintedAt >= HANDLE_REMINT_AFTER_DAYS * DAY_MS;
}

/** True when the handle is past its absolute life. The HANDLE cannot be extended
 *  or refreshed, so only an authenticated re-mint through the control plane can
 *  replace it; the owner's Radient login is untouched unless that mint refuses. */
export function handleExpired(
	session: TunnelSession,
	now: () => number = () => Date.now(),
): boolean {
	return session.refreshExpiresAt <= now();
}

/**
 * Exponential backoff with jitter for a `429`.
 *
 * The session endpoints are limited to 5/s burst 20 PER IP, so a device behind a
 * shared address must not retry in lockstep with its neighbours; the jitter is
 * what stops a herd from re-forming on every attempt.
 */
export function backoffDelayMs(
	attempt: number,
	random: () => number = Math.random,
): number {
	const base = Math.min(30_000, 500 * 2 ** Math.max(0, attempt));
	return Math.floor(base / 2 + random() * (base / 2));
}

export interface TunnelSessionManagerDeps extends TunnelSessionDeps {
	/** Read the OAuth set, refreshing it first if needed. Returns `null` when the
	 *  user must sign in, which is the one case a re-mint cannot fix. */
	oauthAccessToken: () => Promise<string | null>;
	/** Persist the session. Called after every mutation of it, so a crash mid-flow
	 *  cannot leave the store behind the manager. */
	persist?: (session: TunnelSession) => Promise<void>;
	initial?: TunnelSession | null;
	/** A PROACTIVE re-mint (the day-25 one, while the handle still works) met
	 *  `stepup_required`. The current session keeps serving; this raises the
	 *  confirmation without blocking. Only an expired handle blocks. */
	onStepUpRequired?: (error: TunnelSessionError) => void;
}

/**
 * Owns the current session and the two flows that keep it alive.
 *
 * The single-flight refresh is the point of the class: several screens ask for the
 * grant at once on a cold start, and N concurrent refreshes against a 5/s limiter
 * is the stampede that breaks every device on the address.
 */
export class TunnelSessionManager {
	private session: TunnelSession | null;
	private refreshInFlight: Promise<TunnelSession> | null = null;
	private remintInFlight: Promise<TunnelSession> | null = null;
	private mintInFlight: Promise<TunnelSession> | null = null;

	private readonly deps: TunnelSessionManagerDeps;
	private retired = false;
	private retirement: Promise<void> | null = null;
	private readonly mutations = new Set<Promise<unknown>>();
	private readonly revoked = new Set<string>();

	private track<T>(operation: Promise<T>): Promise<T> {
		this.mutations.add(operation);
		void operation.then(
			() => this.mutations.delete(operation),
			() => this.mutations.delete(operation),
		);
		return operation;
	}

	private async revokeSession(session: TunnelSession): Promise<void> {
		if (this.revoked.has(session.refreshHandle)) return;
		this.revoked.add(session.refreshHandle);
		await revokeTunnelSession(session, this.deps);
	}

	/** Withdraw the manager immediately, then drain writes/mints before the
	 * caller clears shared storage or lets another route read it. A late minted
	 * session must be revoked even when there was no current session at logout.
	 * `revokeCurrent=false` preserves an already-established credential across a
	 * route switch/unmount (the restore contract); it never permits adoption or
	 * persistence of a session whose mint/refresh response arrives after retirement. */
	retire(revokeCurrent = true): Promise<void> {
		if (this.retirement) return this.retirement;
		this.retired = true;
		const current = this.session;
		this.session = null;
		this.retirement = (async () => {
			await Promise.allSettled([...this.mutations]);
			if (current && revokeCurrent) await this.revokeSession(current);
		})();
		return this.retirement;
	}

	constructor(deps: TunnelSessionManagerDeps) {
		this.deps = deps;
		this.session = deps.initial ?? null;
	}

	get current(): TunnelSession | null {
		return this.session;
	}

	/** Replaces the session (a fresh sign-in, a stored session restored at cold
	 *  start). */
	adopt(session: TunnelSession): Promise<void> {
		return this.track(
			(async () => {
				if (this.retired) {
					await this.revokeSession(session);
					throw new TunnelSessionError(
						"rejected",
						"The tunnel route has ended",
					);
				}
				this.session = session;
				await this.deps.persist?.(session);
			})(),
		);
	}

	/** Mints from scratch, using a fresh OAuth access token. Single-flight:
	 *  two callers that race on a cold start share one `/session/code`, and so
	 *  one `stepup_required` answer rather than two. */
	mint(input: { tunnelId: string; hostname: string }): Promise<TunnelSession> {
		if (this.mintInFlight) return this.mintInFlight;
		this.mintInFlight = this.runMint(input).finally(() => {
			this.mintInFlight = null;
		});
		return this.mintInFlight;
	}

	private runMint(input: {
		tunnelId: string;
		hostname: string;
	}): Promise<TunnelSession> {
		return this.track(
			(async () => {
				if (this.retired)
					throw new TunnelSessionError(
						"rejected",
						"The tunnel route has ended",
					);
				const token = await this.deps.oauthAccessToken();
				if (!token)
					throw new TunnelSessionError("oauth", "sign in with Radient again");
				const session = await mintTunnelSession(
					{ ...input, oauthAccessToken: token },
					this.deps,
				);
				await this.adopt(session);
				return session;
			})(),
		);
	}

	/** Refreshes the grant, single-flight. Concurrent callers await the same
	 *  request rather than each firing their own. */
	async refresh(signal?: AbortSignal): Promise<TunnelSession> {
		const current = this.requireSession();
		if (this.refreshInFlight) return this.refreshInFlight;
		this.refreshInFlight = this.track(this.runRefresh(current, signal)).finally(
			() => {
				this.refreshInFlight = null;
			},
		);
		return this.refreshInFlight;
	}

	private async runRefresh(
		current: TunnelSession,
		signal?: AbortSignal,
	): Promise<TunnelSession> {
		const deps = signal ? { ...this.deps, signal } : this.deps;
		try {
			const refreshed = await refreshTunnelSession(current, deps);
			/* Compare-and-set: `current` was read before the request went out. If a
			 * re-mint (or a fresh sign-in) replaced the session while this refresh
			 * was in flight, adopting the result would resurrect the OLD handle and
			 * its `mintedAt` over the newer session. The newer one wins. */
			if (this.session !== current && this.session !== null) {
				return this.session;
			}
			await this.adopt(refreshed);
			return refreshed;
		} catch (error) {
			if (!(error instanceof TunnelSessionError)) throw error;
			/* `invalid_grant` (which the control plane answers for an empty, unknown,
			 * expired or hostname-mismatched handle) is the one refresh failure a
			 * re-mint can fix. A `403 org_mfa_*` refusal carries `error.mfa` and
			 * cannot be solved by re-minting — rethrow immediately so callers keep
			 * the structured MFA metadata without a redundant `/session/code` call. */
			if (
				!error.mfa &&
				(error.failure === "oauth" ||
					error.status === 400 ||
					error.status === 401)
			) {
				return await this.remint();
			}
			throw error;
		}
	}

	/**
	 * Re-mints silently, single-flight.
	 *
	 * This is what makes the 30-day absolute handle invisible: past day 25 the
	 * session is replaced before the user can meet its expiry, and only a lapsed
	 * OAuth grant (90 days of no use) reaches the sign-in screen.
	 */
	async remint(signal?: AbortSignal): Promise<TunnelSession> {
		const current = this.requireSession();
		if (this.remintInFlight) return this.remintInFlight;
		this.remintInFlight = this.track(this.runRemint(current, signal)).finally(
			() => {
				this.remintInFlight = null;
			},
		);
		return this.remintInFlight;
	}

	private async runRemint(
		current: TunnelSession,
		signal?: AbortSignal,
	): Promise<TunnelSession> {
		const deps = signal ? { ...this.deps, signal } : this.deps;
		const token = await this.deps.oauthAccessToken();
		if (!token)
			throw new TunnelSessionError("oauth", "sign in with Radient again");
		const minted = await mintTunnelSession(
			{
				tunnelId: current.tunnelId,
				hostname: current.hostname,
				oauthAccessToken: token,
			},
			deps,
		);
		await this.adopt(minted);
		return minted;
	}

	/**
	 * Returns a grant that is valid for at least the refresh margin, refreshing or
	 * re-minting first when required.
	 *
	 * Callers use this instead of reading `current`, so no request can be built from
	 * a grant that is about to expire — which is the shape of the "hard 401 five
	 * minutes later" failure the ADR warns about.
	 */
	async usableSession(signal?: AbortSignal): Promise<TunnelSession> {
		let session = this.requireSession();
		if (handleExpired(session, this.deps.now)) {
			// Expiry ends THIS scoped handle, not the owner's Radient login. Mint
			// through the authenticated control plane again; it rechecks ownership,
			// tunnel version and revocation. Never extend/trust the expired handle.
			session = await this.remint(signal);
		}
		if (needsRemint(session, this.deps.now)) {
			try {
				session = await this.remint(signal);
			} catch (error) {
				/* The handle still has days left: a confirmation is not a reason to
				 *  stop the reader now. Ask without blocking and keep serving; the
				 *  per-host record holds the re-ask to one request a minute. */
				if (
					!(error instanceof TunnelSessionError) ||
					error.failure !== "stepup" ||
					!this.deps.onStepUpRequired
				)
					throw error;
				this.deps.onStepUpRequired(error);
			}
		}
		if (grantNeedsRefresh(session, this.deps.now))
			session = await this.refresh(signal);
		return session;
	}

	/** Revokes and clears. Best-effort server-side, load-bearing locally: the
	 *  caller's next step is deleting the stored items, which is what ends this
	 *  device's access. */
	async revoke(): Promise<{
		revoked: boolean;
		via: "tunnel" | "control-plane" | "none";
	}> {
		const current = this.session;
		this.session = null;
		if (!current) return { revoked: false, via: "none" };
		return await revokeTunnelSession(current, this.deps);
	}

	private requireSession(): TunnelSession {
		if (this.retired)
			throw new TunnelSessionError("rejected", "The tunnel route has ended");
		if (!this.session) {
			throw new TunnelSessionError(
				"oauth",
				"no tunnel session: mint one before using the relay",
			);
		}
		return this.session;
	}
}
