/**
 * Radient sign-in: authorization-code + PKCE against the existing `lop` client.
 *
 * Nothing here is new to Radient — the client id, the redirect forms and the
 * scopes all already exist, which is the whole reason `ADR 0002` chose this
 * option: a `lop`-audienced access token is already in the tunnel control plane's
 * audience allow-list, so the SAME token mints tunnel sessions with no server
 * change. The two endpoints are the desktop client's, verbatim
 * (`local_operator/providers/oauth/radient.py:35-37`).
 *
 * The two rules that decide whether this flow works in practice:
 *
 * - **The browser session, not a WebView.** The console signs users in through
 *   Google/Microsoft, which block WebView user agents. This is not a detail that
 *   can be "simplified" later; an embedded renderer must never be put in front of
 *   a credential.
 * - **The listener must be bound before the browser opens and closed on every
 *   exit path** — including cancel and timeout. A listener that outlives the flow
 *   is an open port on the user's device for no reason.
 *
 * The expiry skew is the desktop client's five minutes, which is what keeps a
 * token from expiring mid-request on a slow link.
 */

import {
	RequestDeadlineError,
	readWithDeadline,
	resolveFetch,
} from "../relay/platform-fetch";
import {
	type AuthBrowserSession,
	type CallbackListener,
	LoopbackUnavailableError,
	loopbackRedirectUri,
	parseCallbackUrl,
} from "./loopback";
import { type CryptoDeps, createPkcePair, randomState } from "./pkce";

/** Desktop/test fallback only. iOS binds an ephemeral device-local port before
 * constructing the authorization URL; it never assumes HTTP interception. */
export const CALLBACK_PORT = 54_549;

export const RADIENT_OAUTH = {
	clientId: "lop",
	authorizeUrl: "https://console.radienthq.com/oauth/authorize",
	tokenUrl: "https://api.radienthq.com/v1/auth/oauth/token",
	scopes: "openid profile email offline_access",
	/** Upper bound on the refresh skew applied to `expires_in`. Bounded
	 *  proportionally to `Math.floor(expiresInMs / 4)` so short-lived tokens near
	 *  dynamic or absolute org-MFA session caps never expire at birth and trigger
	 *  a tight refresh loop (RFC §2 GAP-3, §5.3). */
	expirySkewMs: 5 * 60 * 1000,
	/** How long the browser sheet may stay open before the attempt is abandoned.
	 *  Raised to 10 minutes (600 s) so first-time users installing an
	 *  authenticator app and saving recovery codes during 1-pass inline OAuth
	 *  MFA enrollment do not time out mid-setup (RFC §2 GAP-5, §5.3, D-11). */
	browserTimeoutMs: 10 * 60 * 1000,
	/** Total budget for one token/refresh request, headers and body. The relay
	 *  client's default (`relay/http.ts`), so a slow link fails the same way on
	 *  either host, and short enough that a stalled sign-in ends in Try again. */
	requestTimeoutMs: 20_000,
} as const;

/** What is stored after a successful sign-in. */
export interface RadientTokens {
	access: string;
	refresh: string | null;
	/** Epoch ms, minus the skew — so comparing against `Date.now()` is the whole
	 *  expiry check. */
	expires_at: number;
	scope: string;
	token_type: string;
	/** Shown as the signed-in identity. Only ever a label, and only when the token
	 *  response carried one; no userinfo call is made (the endpoint is unverified). */
	account_label: string | null;
	/**
	 * The Radient account id: the `sub` claim of the token response's `id_token`
	 * (Radient's token endpoint mints one on both the code and the refresh grant,
	 * because the scope asks for `openid`; the desktop client reads the same claim,
	 * `identity_from_token_response` in local-operator's Radient OAuth provider).
	 * Opaque and never an email. Used ONLY to scope the saved Radient computers to
	 * the account that used them (`SavedRadientComputer.account`) — never as an
	 * authorization input, which is why the token is decoded without verifying its
	 * signature. Optional: a credential stored before this field existed has none,
	 * and a response without an `id_token` keeps the previous value.
	 */
	account_id?: string | null;
	/** Random local namespace, persisted with this OAuth proof only. Never
	 * sent to the service or derived from token bytes or a display identity. */
	cloud_generation?: string;
}

/**
 * The payload claims of an `id_token`, or `null` for anything that is not a
 * readable JWT. Decoded WITHOUT verifying the signature: the token comes straight
 * from Radient's own token endpoint over TLS, and every claim read from it is a
 * label or a scoping key, never an authorization input.
 */
function idTokenClaims(token: unknown): Record<string, unknown> | null {
	if (typeof token !== "string") return null;
	const parts = token.split(".");
	if (parts.length !== 3 || !parts[1]) return null;
	try {
		const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
		const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
		/* JWT payloads are UTF-8 JSON, but `atob` returns one Latin-1 char per BYTE:
		 * fed straight to `JSON.parse`, "José Müller" read back as "JosÃ© MÃ¼ller"
		 * (PR #262 review m1). Hermes ships `atob`, so devices took that branch.
		 * The bytes go through `TextDecoder`, which the relay's SSE reader already
		 * relies on at runtime (`relay/sse.ts`); were it ever missing, the throw is
		 * caught below and the account is merely unlabelled, never unsigned-in. */
		const json =
			typeof atob === "function"
				? new TextDecoder("utf-8").decode(
						Uint8Array.from(atob(padded), (char) => char.charCodeAt(0)),
					)
				: /* Hermes without `atob`: the same fallback `pkce.ts` uses for `btoa`;
					 * `Buffer#toString()` already decodes UTF-8. */
					(
						globalThis as unknown as {
							Buffer: {
								from(value: string, encoding: string): { toString(): string };
							};
						}
					).Buffer.from(padded, "base64").toString();
		const claims: unknown = JSON.parse(json);
		return claims !== null && typeof claims === "object"
			? (claims as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

const nonBlank = (value: unknown): string | null =>
	typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/** An email's maximum length (RFC 5321 path limit), so no real address is cut. */
export const ACCOUNT_LABEL_MAX_CODE_POINTS = 254;

/* Line breaks and other whitespace controls read as one space, not as a glued
 * word: "A\nB" shows "A B" on Settings' single-identity line. */
const LABEL_WHITESPACE = /[\s\u0085\u2028\u2029]+/gu;
/* Every remaining C0/C1 control (`Cc`) and invisible format character (`Cf`:
 * the bidi embeddings/overrides/isolates U+202A–202E and U+2066–2069, the
 * LRM/RLM/ALM marks, zero-width space/non-joiner, soft hyphen, BOM, tags) —
 * except U+200D ZERO WIDTH JOINER, which composes family/profession emoji a
 * display name may legitimately carry. The same discipline as `displayText` in
 * `features/session/supplements.ts`, which strips ZWJ too; that one renders
 * model-authored text, this one the user's own IdP profile. `\p{…}` is already
 * relied on under Hermes there. */
const LABEL_INVISIBLE = /(?!\u200d)[\p{Cc}\p{Cf}]/gu;

/**
 * A claim made safe to SHOW and to PERSIST: invisible and control characters
 * stripped, whitespace collapsed, trimmed, and clamped to
 * {@link ACCOUNT_LABEL_MAX_CODE_POINTS} code points (with a trailing "…" when
 * cut), or `null` when nothing visible is left.
 *
 * Why the clamp matters beyond layout (PR #262 review m2): the label is stored
 * inside the oauth keystore item, which `SecureStorage` refuses above
 * `MAX_SECURE_VALUE_CHARS` (2,048). An oversized `name` claim made
 * `writeStoredOauth` report `persistent: false`, so a sign-in that looked fine
 * silently did not survive a restart, all because of a display string. 254 code
 * points is at most 254 UTF-16 pairs plus JSON escaping — well inside that cap
 * beside a real access and refresh token.
 */
export function accountDisplayLabel(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const visible = value
		.replace(LABEL_WHITESPACE, " ")
		.replace(LABEL_INVISIBLE, "")
		.trim();
	if (visible.length === 0) return null;
	/* Code points, not UTF-16 units, so the cut never splits a surrogate pair. */
	const points = Array.from(visible);
	if (points.length <= ACCOUNT_LABEL_MAX_CODE_POINTS) return visible;
	return `${points
		.slice(0, ACCOUNT_LABEL_MAX_CODE_POINTS - 1)
		.join("")
		.trimEnd()}…`;
}

/**
 * The `sub` claim of an `id_token`, or `null` for anything that is not a readable
 * JWT carrying one. Best effort by design: a missing or malformed token changes
 * nothing about sign-in, it only leaves the account unknown.
 */
export function accountIdFromIdToken(token: unknown): string | null {
	return nonBlank(idTokenClaims(token)?.sub);
}

/**
 * The signed-in identity to SHOW (Settings' account title): the `id_token`'s
 * `email`, else its `name`, else `null`.
 *
 * Why the id_token: Radient's token endpoint does not put `email`/`name` at the
 * top level of the token response; they ride in the `id_token` it mints on both
 * grants because the scope asks for `openid profile email` (`agent-server`
 * `idTokenClaims`; the desktop client reads the same claims in
 * `identity_from_token_response`). Reading only the top level left
 * `account_label` null for every real sign-in, so Settings told a signed-in
 * Radient user "Not signed in with Radient" (PR #261 design round 2).
 */
export function accountLabelFromIdToken(token: unknown): string | null {
	const claims = idTokenClaims(token);
	return (
		accountDisplayLabel(claims?.email) ?? accountDisplayLabel(claims?.name)
	);
}

/** Maximum display length for an organization name carried on MFA auth errors
 *  (RFC §5.1, §5.3): long enough for real org names while preventing forged
 *  multi-sentence prompts. Counted in code points so a cut never splits a
 *  surrogate pair. */
export const ORG_NAME_MAX_CODE_POINTS = 80;

/* ANSI CSI (7-bit `\x1b[` and 8-bit C1 `\x9b`) and OSC (`\x1b]...\x07`) escape
 * sequences stripped before generic C0/C1 control removal so leftover escape
 * parameters like `[31m` or `31m` never appear in user-facing re-auth copy. */
const ANSI_ESCAPE_SEQUENCE =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional sanitization of hostile ANSI escape sequences from server/header strings
	/(?:(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\))/gu;
/* Every C0/C1 control (`Cc`, including ESC U+001B and DEL U+007F) and invisible
 * format character (`Cf`, including BiDi marks/embeddings/overrides/isolates
 * U+061C, U+200E–U+200F, U+202A–U+202E, U+2066–U+2069, zero-width space, BOM)
 * — preserving ZWNJ/ZWJ for Urdu/Hindi orthography and emoji sequences, matching
 * `src/contracts/display-name.ts`. */
const ORG_NAME_UNSAFE = /(?![\u200c\u200d])[\p{Cc}\p{Cf}]/gu;
const JOINERS_ONLY = /[\u200c\u200d]/gu;
const EDGE_WHITESPACE_OR_JOINERS = /^[\s\u200c\u200d]+|[\s\u200c\u200d]+$/gu;
const TRAILING_WHITESPACE_OR_JOINERS = /[\s\u200c\u200d]+$/u;

/**
 * Sanitizes an organization name carried on MFA refresh/API refusals: strips
 * ANSI escape sequences, C0/C1 controls (including ESC/DEL), and BiDi/invisible
 * format characters, collapses whitespace, trims leading/trailing whitespace
 * and invisible joiners, and caps to {@link ORG_NAME_MAX_CODE_POINTS} code
 * points, returning `null` when nothing visible remains so callers fall back
 * to generic copy.
 */
export function sanitizeOrgName(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const cleaned = value
		.replace(ANSI_ESCAPE_SEQUENCE, "")
		.replace(LABEL_WHITESPACE, " ")
		.replace(ORG_NAME_UNSAFE, "")
		.replace(LABEL_WHITESPACE, " ")
		.replace(EDGE_WHITESPACE_OR_JOINERS, "");
	if (cleaned.replace(JOINERS_ONLY, "").trim().length === 0) return null;
	const points = Array.from(cleaned);
	if (points.length <= ORG_NAME_MAX_CODE_POINTS) return cleaned;
	const prefix = points
		.slice(0, ORG_NAME_MAX_CODE_POINTS - 1)
		.join("")
		.replace(TRAILING_WHITESPACE_OR_JOINERS, "");
	return prefix.replace(JOINERS_ONLY, "").trim().length === 0
		? null
		: `${prefix}…`;
}

/**
 * Closed set of org-enforced two-step verification subtypes emitted on OAuth
 * refresh refusals (`401 invalid_grant`) and per-org API refusals (`403`).
 */
export type RadientMfaSubtype =
	| "mfa_enrollment_required"
	| "mfa_reauth_required";

export interface RadientMfaRequirement {
	readonly subtype: RadientMfaSubtype;
	/** Sanitized organization name (`<= 80` code points), or `null` when absent. */
	readonly orgName: string | null;
}

const OAUTH_MFA_SUBTYPES: ReadonlySet<string> = new Set<RadientMfaSubtype>([
	"mfa_enrollment_required",
	"mfa_reauth_required",
]);

const FORBIDDEN_MFA_CODES: Readonly<Record<string, RadientMfaSubtype>> = {
	org_mfa_enrollment_required: "mfa_enrollment_required",
	org_mfa_reauth_required: "mfa_reauth_required",
};

/**
 * Classifies an OAuth token-endpoint refusal body (`401 invalid_grant` with
 * `error_subtype: "mfa_enrollment_required" | "mfa_reauth_required"` and
 * optional `org_name`). Unknown subtypes return `null`, degrading safely to
 * ordinary `invalid_grant` tombstoning.
 */
export function parseOAuthMfaSubtype(
	body: unknown,
): RadientMfaRequirement | null {
	if (body === null || typeof body !== "object") return null;
	const record = body as {
		error?: unknown;
		error_subtype?: unknown;
		org_name?: unknown;
	};
	if (record.error !== "invalid_grant") return null;
	if (
		typeof record.error_subtype !== "string" ||
		!OAUTH_MFA_SUBTYPES.has(record.error_subtype)
	) {
		return null;
	}
	return {
		subtype: record.error_subtype as RadientMfaSubtype,
		orgName: sanitizeOrgName(record.org_name),
	};
}

/**
 * Classifies a `403` org-API refusal body (`{ code: "org_mfa_enrollment_required"
 * | "org_mfa_reauth_required", details?: { org_name?: "..." } }`) from Radient
 * endpoints (`/v1/tunnels/*`, `/v1/messaging/*`). Unknown codes return `null`.
 */
export function parseOrgMfaForbidden(
	body: unknown,
): RadientMfaRequirement | null {
	if (body === null || typeof body !== "object") return null;
	const record = body as {
		code?: unknown;
		details?: unknown;
		org_name?: unknown;
	};
	if (
		typeof record.code !== "string" ||
		!Object.hasOwn(FORBIDDEN_MFA_CODES, record.code)
	) {
		return null;
	}
	const subtype = FORBIDDEN_MFA_CODES[record.code];
	if (!subtype) return null;
	const details =
		record.details !== null && typeof record.details === "object"
			? (record.details as { org_name?: unknown })
			: null;
	return {
		subtype,
		orgName:
			sanitizeOrgName(details?.org_name) ?? sanitizeOrgName(record.org_name),
	};
}

/**
 * Proportional refresh skew bound (RFC §2 GAP-3, §5.3): caps the client's
 * proactive refresh lead time at one quarter of the token's lifetime so
 * dynamically clamped tokens near a grace/session cap remain usable instead of
 * triggering a tight refresh storm.
 */
export function effectiveExpirySkewMs(
	expiresInMs: number,
	expirySkewMs: number = RADIENT_OAUTH.expirySkewMs,
): number {
	return Math.min(expirySkewMs, Math.floor(Math.max(0, expiresInMs) / 4));
}

/** Truthful generic message shown when the browser redirects back with
 *  `?error=access_denied` (covers both ordinary consent cancel and canceled
 *  inline MFA setup without falsely claiming which occurred; RFC §5.3, §8.4). */
export const OAUTH_ACCESS_DENIED_MESSAGE =
	"Sign-in was canceled in your browser. Start again when you are ready.";

export type RadientAuthFailure =
	/** The refresh token is gone, expired or revoked: the user must sign in again. */
	| "invalid_grant"
	/** The user dismissed the browser sheet, aborted, or returned `access_denied`. */
	| "cancelled"
	/** The server answered with an error we should not retry blindly. */
	| "rejected"
	/** No answer at all. */
	| "network";

export interface RadientAuthErrorOptions {
	readonly mfaSubtype?: RadientMfaSubtype;
	readonly orgName?: string | null;
	readonly oauthError?: string;
}

export class RadientAuthError extends Error {
	override readonly name = "RadientAuthError";
	readonly failure: RadientAuthFailure;
	readonly status?: number;
	/** Classified org-enforced MFA reason from `error_subtype`, when present. */
	readonly mfaSubtype?: RadientMfaSubtype;
	/** Sanitized organization name (`<= 80` code points), or `null` when absent. */
	readonly orgName?: string | null;
	/** OAuth callback `error` token (e.g. `"access_denied"`), when present. */
	readonly oauthError?: string;
	constructor(
		failure: RadientAuthFailure,
		message: string,
		status?: number,
		options?: RadientAuthErrorOptions,
	) {
		super(message);
		this.failure = failure;
		if (status !== undefined) this.status = status;
		if (options?.mfaSubtype !== undefined) this.mfaSubtype = options.mfaSubtype;
		if (options?.orgName !== undefined) this.orgName = options.orgName;
		if (options?.oauthError !== undefined) this.oauthError = options.oauthError;
	}
}

/** Extracts an org-MFA requirement carried by a `RadientAuthError`, if any. */
export function mfaRequirementFromError(
	error: unknown,
): RadientMfaRequirement | null {
	if (!(error instanceof RadientAuthError) || !error.mfaSubtype) return null;
	return {
		subtype: error.mfaSubtype,
		orgName: error.orgName ?? null,
	};
}

export interface RadientOAuthDeps {
	fetchImpl?: typeof globalThis.fetch;
	now?: () => number;
	crypto?: CryptoDeps;
	/** Overridable so a test can assert the exact URL the console receives. */
	authorizeUrl?: string;
	tokenUrl?: string;
	/** Per-request budget override; `RADIENT_OAUTH.requestTimeoutMs` otherwise. */
	timeoutMs?: number;
	/** Aborts the request, e.g. when the sign-in that needs it is superseded. */
	signal?: AbortSignal;
}

/** The authorize URL the system browser opens. Exported so the shape is
 *  assertable without opening a browser. */
export function authorizationUrl(input: {
	redirectUri: string;
	state: string;
	challenge: string;
	authorizeUrl?: string;
	scopes?: string;
}): string {
	const url = new URL(input.authorizeUrl ?? RADIENT_OAUTH.authorizeUrl);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", RADIENT_OAUTH.clientId);
	url.searchParams.set("redirect_uri", input.redirectUri);
	url.searchParams.set("state", input.state);
	url.searchParams.set("code_challenge", input.challenge);
	url.searchParams.set("code_challenge_method", "S256");
	url.searchParams.set("scope", input.scopes ?? RADIENT_OAUTH.scopes);
	return url.toString();
}

interface TokenResponse {
	access_token?: unknown;
	refresh_token?: unknown;
	expires_in?: unknown;
	token_type?: unknown;
	scope?: unknown;
	email?: unknown;
	name?: unknown;
	id_token?: unknown;
	error?: unknown;
	error_subtype?: unknown;
	error_description?: unknown;
	org_name?: unknown;
}

function tokensFromResponse(
	body: TokenResponse,
	now: () => number,
	previousRefresh: string | null,
	previousAccount: string | null = null,
	previousLabel: string | null = null,
): RadientTokens {
	const access = body.access_token;
	if (typeof access !== "string" || access.length === 0) {
		throw new RadientAuthError(
			"rejected",
			"the token response carried no access token",
		);
	}
	const expiresIn =
		typeof body.expires_in === "number" && Number.isFinite(body.expires_in)
			? body.expires_in
			: 3600;
	const refresh =
		typeof body.refresh_token === "string" && body.refresh_token.trim() !== ""
			? body.refresh_token
			: previousRefresh;
	/* A top-level `email`/`name` still wins if a server ever sends one; otherwise
	 * the id_token's claims, and a refresh without an id_token keeps the label the
	 * grant already had — the same rule `account_id` follows. */
	const labelSource =
		accountDisplayLabel(body.email) ??
		accountDisplayLabel(body.name) ??
		accountLabelFromIdToken(body.id_token) ??
		previousLabel;
	const expiresInMs = expiresIn * 1000;
	const skewMs = effectiveExpirySkewMs(expiresInMs);
	return {
		access,
		refresh,
		/* The proportional skew is applied at write time, so every later read is a
		 * plain comparison and short capped tokens never trigger a refresh loop. */
		expires_at: now() + expiresInMs - skewMs,
		scope: typeof body.scope === "string" ? body.scope : RADIENT_OAUTH.scopes,
		token_type:
			typeof body.token_type === "string" ? body.token_type : "Bearer",
		account_label: labelSource,
		account_id: accountIdFromIdToken(body.id_token) ?? previousAccount,
	};
}

async function postJson(
	url: string,
	payload: unknown,
	deps: RadientOAuthDeps,
	what: string,
): Promise<TokenResponse> {
	const fetchImpl = resolveFetch(deps.fetchImpl);
	let response: Response;
	let body: TokenResponse;
	try {
		/* Bounded: this is the request the sign-in screen waits on after the browser
		 * sheet closes, and the renewal every tunnel re-mint waits on. Unbounded, a
		 * stalled answer held "Signing you in…" for ever (TestFlight 453). A deadline
		 * is a `network` failure — no answer — so the grant is never judged by it. */
		({ response, body } = await readWithDeadline(
			fetchImpl,
			url,
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json",
				},
				body: JSON.stringify(payload),
				...(deps.signal ? { signal: deps.signal } : {}),
			},
			deps.timeoutMs ?? RADIENT_OAUTH.requestTimeoutMs,
			async (answer) => {
				try {
					/* A boundary cast onto a type whose every field is `unknown`: it asserts
					 * only "this is an object", and `tokensFromResponse` narrows each field
					 * it reads (typeof checks) before using it, so no value is trusted. */
					return (await answer.json()) as TokenResponse;
				} catch {
					return {};
				}
			},
		));
	} catch (cause) {
		throw new RadientAuthError(
			"network",
			cause instanceof RequestDeadlineError
				? `${what} did not answer in time`
				: `${what} could not reach Radient`,
			undefined,
		);
	}
	if (!response.ok) {
		const errorCode = typeof body.error === "string" ? body.error : "";
		/* `invalid_grant` is the one failure that means "sign in again": everything
		 * else is worth a retry, or a look at the server's own sentence. */
		const failure: RadientAuthFailure =
			errorCode === "invalid_grant" || response.status === 401
				? "invalid_grant"
				: "rejected";
		const mfa = failure === "invalid_grant" ? parseOAuthMfaSubtype(body) : null;
		const detail =
			typeof body.error_description === "string"
				? body.error_description
				: errorCode || `${what} failed`;
		throw new RadientAuthError(
			failure,
			detail,
			response.status,
			mfa ? { mfaSubtype: mfa.subtype, orgName: mfa.orgName } : undefined,
		);
	}
	return body;
}

/**
 * Runs one interactive sign-in.
 *
 * Order matters and is deliberate: bind/settle the listener FIRST, then open the
 * browser, then resolve on whichever path delivers the code. The listener is
 * closed in a `finally`, so a cancel, a timeout and a failure all leave no port
 * behind.
 */
export async function signInWithRadient(deps: {
	browser: AuthBrowserSession;
	signal?: AbortSignal;
	/** Required where the platform cannot return a callback URL — i.e. Android. */
	listener?: CallbackListener;
	now?: () => number;
	fetchImpl?: typeof globalThis.fetch;
	crypto?: CryptoDeps;
	authorizeUrl?: string;
	tokenUrl?: string;
	/** Fires once the authorize URL is known, so a UI can show "waiting for your
	 *  browser" before the sheet appears. */
	onAuthorizeUrl?: (url: string) => void;
	/** Native sheet closed with a verified callback; token exchange is still pending. */
	onCallbackReceived?: () => void;
	/** The exchange's budget; `RADIENT_OAUTH.requestTimeoutMs` otherwise. */
	requestTimeoutMs?: number;
}): Promise<RadientTokens> {
	const cancel = () => {
		void deps.browser.dismiss().catch(() => undefined);
	};
	deps.signal?.addEventListener("abort", cancel);
	try {
		if (deps.signal?.aborted)
			throw new RadientAuthError("cancelled", "sign-in was cancelled");
		const now = deps.now ?? (() => Date.now());
		const cryptoDeps = deps.crypto ?? {};
		const state = await randomState(cryptoDeps);
		const pkce = await createPkcePair(cryptoDeps);

		const redirectUri =
			deps.listener?.redirectUri ??
			(await deps.browser.prepareRedirect?.()) ??
			loopbackRedirectUri(CALLBACK_PORT);
		if (!deps.listener && !deps.browser.returnsCallback) {
			/* The platform can neither bind a listener nor hand back the callback URL, so
			 * the code would go nowhere. Failing here beats a browser sheet the user
			 * completes for nothing. */
			throw new RadientAuthError(
				"rejected",
				"this platform cannot capture the OAuth callback: no listener and no browser callback",
			);
		}

		if (deps.signal?.aborted)
			throw new RadientAuthError("cancelled", "sign-in was cancelled");
		const authorizeUrl = authorizationUrl({
			redirectUri,
			state,
			challenge: pkce.challenge,
			authorizeUrl: deps.authorizeUrl,
		});
		deps.onAuthorizeUrl?.(authorizeUrl);

		/* Started BEFORE the browser opens: a fast callback must not be missed because
		 * nothing was listening yet. */
		const fromListener = deps.listener ? deps.listener.waitForCode() : null;
		const fromBrowser = await deps.browser.open(authorizeUrl, redirectUri);
		if (deps.signal?.aborted)
			throw new RadientAuthError("cancelled", "sign-in was cancelled");
		if (fromBrowser) {
			/* iOS: the device-local listener completed the system browser session. */
			let result: ReturnType<typeof parseCallbackUrl>;
			try {
				result = parseCallbackUrl(fromBrowser, state, redirectUri);
			} catch (error) {
				if (
					error instanceof LoopbackUnavailableError &&
					error.oauthError === "access_denied"
				) {
					/* `?error=access_denied` is a deliberate cancel in the browser
					 * (either consent cancel or backing out of inline MFA setup), never
					 * an unexpected failure. */
					throw new RadientAuthError(
						"cancelled",
						OAUTH_ACCESS_DENIED_MESSAGE,
						undefined,
						{ oauthError: "access_denied" },
					);
				}
				throw error;
			}
			deps.onCallbackReceived?.();
			return await exchangeCode(result.code, redirectUri, pkce.verifier, {
				now,
				fetchImpl: deps.fetchImpl,
				tokenUrl: deps.tokenUrl,
				signal: deps.signal,
				timeoutMs: deps.requestTimeoutMs,
			});
		}
		if (!fromListener) {
			/* The browser closed without a URL and there is nothing listening: the user
			 * dismissed the sheet. This is a cancellation, not an error to retry. */
			throw new RadientAuthError("cancelled", "sign-in was cancelled");
		}
		/* Android: the listener collected the code while the tab stayed open, and the
		 * promise settles once the user returns (or the state check fails). */
		let result: Awaited<typeof fromListener>;
		try {
			result = await fromListener;
		} catch (error) {
			if (
				error instanceof LoopbackUnavailableError &&
				error.oauthError === "access_denied"
			) {
				throw new RadientAuthError(
					"cancelled",
					OAUTH_ACCESS_DENIED_MESSAGE,
					undefined,
					{ oauthError: "access_denied" },
				);
			}
			throw error;
		}
		deps.onCallbackReceived?.();
		return await exchangeCode(result.code, redirectUri, pkce.verifier, {
			now,
			fetchImpl: deps.fetchImpl,
			tokenUrl: deps.tokenUrl,
			signal: deps.signal,
			timeoutMs: deps.requestTimeoutMs,
		});
	} finally {
		deps.signal?.removeEventListener("abort", cancel);
		/* Every exit path, including cancel and timeout: a listener that outlives the
		 * flow is an open port on the user's device. */
		await deps.listener?.close().catch(() => undefined);
		await deps.browser.dismiss().catch(() => undefined);
	}
}

/** Exchanges the authorization code for tokens. Split out so the token handling
 *  is tested without a browser. */
export async function exchangeCode(
	code: string,
	redirectUri: string,
	verifier: string,
	deps: RadientOAuthDeps = {},
): Promise<RadientTokens> {
	const now = deps.now ?? (() => Date.now());
	const body = await postJson(
		deps.tokenUrl ?? RADIENT_OAUTH.tokenUrl,
		{
			grant_type: "authorization_code",
			client_id: RADIENT_OAUTH.clientId,
			code,
			redirect_uri: redirectUri,
			code_verifier: verifier,
		},
		deps,
		"the Radient token exchange",
	);
	return tokensFromResponse(body, now, null);
}

/**
 * Refreshes the access token with the rolling refresh token.
 *
 * Radient rotates the refresh token on every use, so the new one is stored when
 * the response carries it and the previous one is kept when it does not — losing
 * a rotated token would sign the user out on the next refresh.
 */
export async function refreshRadientTokens(
	tokens: RadientTokens,
	deps: RadientOAuthDeps = {},
): Promise<RadientTokens> {
	if (!tokens.refresh) {
		throw new RadientAuthError("invalid_grant", "no refresh token is stored");
	}
	const now = deps.now ?? (() => Date.now());
	const body = await postJson(
		deps.tokenUrl ?? RADIENT_OAUTH.tokenUrl,
		{
			grant_type: "refresh_token",
			client_id: RADIENT_OAUTH.clientId,
			refresh_token: tokens.refresh,
		},
		deps,
		"the Radient token refresh",
	);
	return {
		...tokensFromResponse(
			body,
			now,
			tokens.refresh,
			tokens.account_id ?? null,
			tokens.account_label,
		),
		...(tokens.cloud_generation
			? { cloud_generation: tokens.cloud_generation }
			: {}),
	};
}

/**
 * True when the access token needs refreshing before use.
 *
 * `expires_at` already carries the skew, so this is the only expiry comparison in
 * the codebase; a second one beside it is how two screens disagree about whether
 * the user is signed in.
 */
export function accessTokenNeedsRefresh(
	tokens: RadientTokens,
	now: number = Date.now(),
): boolean {
	return tokens.expires_at <= now;
}

/** True when the refresh token itself is gone, which is a sign-in. */
export function isSignedOut(tokens: RadientTokens | null): boolean {
	return tokens === null || tokens.refresh === null;
}
