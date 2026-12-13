/**
 * The two routes, as data.
 *
 * A *route* is a connection profile, and per `docs/architecture.md` principle 6
 * the rest of the app does not know which one is active beyond a header policy.
 * Everything route-specific lives here: the shape of the base URL, whether the
 * relay password is involved, how a request authenticates, and how a failure is
 * described to a user.
 *
 * The validations are strict because the two gates in front of the relay are:
 *
 * - **A tunnel hostname is not normalised.** The edge accepts only
 *   `^([a-f0-9]{32})-(lop|oc)$` over https with no port on `.radienthq.com`
 *   (`edge/index.ts:30-37`), so "helpfully" adding `:443` or lower-casing a label
 *   turns a working tunnel into `404 Unknown tunnel`. This module rejects what it
 *   cannot accept verbatim instead of rewriting it.
 * - **Plain http is a deliberate, per-connection decision.** The relay's own docs
 *   assume an identity boundary in front of it, and the relay password rides
 *   this connection, so `http://` is accepted only for a private-network host and
 *   only with the warning acknowledged. The caller renders the warning; this
 *   module is where the rule lives so no screen can quietly skip it.
 */

import type { RequestAuth } from "../relay";
import { isReservedHost } from "./reserved-origin";

/* Hoisted: a route label is computed for every settings row and every diagnostic. */
const RADIENT_HOST_SUFFIX = /\.radienthq\.com$/;
const SCHEME_PREFIX = /^https?:\/\//;

export const RADIENT_HOST_PATTERN = /^[a-f0-9]{32}-(lop|oc)\.radienthq\.com$/;

/** The edge's cookie names. Both are `__Host-` prefixed, so a client must not add
 *  a `Domain` attribute (`tunnel-edge.md` §2.1). The refresh name exists for the
 *  optional edge logout only; no ordinary request carries it. */
export const RADIENT_COOKIES = {
	grant: "__Host-radient-grant",
	refresh: "__Host-radient-refresh",
} as const;

/** The Radient personal tunnel route. No relay password exists on this path: the
 *  local gateway injects the relay's own cookie itself. */
export interface RadientRoute {
	mode: "radient";
	/** The tunnel hostname, exactly as Radient issued it. */
	hostname: string;
	/** The control-plane id, needed to re-mint a session and to show a console
	 *  link. */
	tunnelId: string;
}

/** Any URL in front of a relay, with the relay's own password auth. */
export interface CustomRoute {
	mode: "custom";
	/** Origin with no trailing slash, e.g. `https://relay.example.com`. */
	baseUrl: string;
	/** The user has accepted the cleartext warning for a private-network host. */
	allowInsecure: boolean;
}

export type RouteProfile = RadientRoute | CustomRoute;

/**
 * Why a route was refused, as a stable CODE rather than a sentence.
 *
 * This module is the connection layer: it imports no i18n (nothing under
 * `src/connection` does), and its callers include CI scripts and the mock relay,
 * which only read `ok`. So it names the case and the render site turns the code
 * into catalogue copy (`routeInvalidSentence` in
 * `src/features/auth/tunnel-verdict.ts`, keys `mobile.computers.route_invalid.*`).
 * A code also never carries the input, which can hold a credential in a
 * copy-paste accident.
 */
export type RouteInvalidCode =
	| "empty"
	| "not-address"
	| "reserved-host"
	| "scheme"
	| "credentials"
	| "query"
	| "http-public"
	| "insecure-off"
	| "not-radient"
	| "no-tunnel-id";

export interface InvalidRoute {
	ok: false;
	code: RouteInvalidCode;
}

export type RouteValidation = { ok: true; route: CustomRoute } | InvalidRoute;

/** Hosts that are private by address or name, where plain http can be a
 *  deliberate choice rather than an exposure. */
const PRIVATE_HOST_PATTERNS = [
	/^localhost$/,
	/^127\./,
	/^10\./,
	/^192\.168\./,
	/^172\.(1[6-9]|2\d|3[01])\./,
	/^169\.254\./,
	/^\[::1\]$/,
	/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // CGNAT, which Tailscale uses
	/^.+\.local$/,
	/^.+\.ts\.net$/, // Tailscale MagicDNS
];

/** The subset of `PRIVATE_HOST_PATTERNS` that is a LITERAL address — no name
 *  (`localhost`, `.local`, `.ts.net`) is in it. The split exists because the two
 *  callers ask different questions: `isPrivateHost` answers "could http to this
 *  host be a deliberate LAN choice", where a name counts; the `local-network`
 *  verdict (`tunnel-verdict.ts`) answers "could the OS's local-network gate be
 *  holding this attempt", and a NAME may not be read that way — when a name
 *  fails to resolve, none of the platforms this app can measure lets it tell a
 *  typo apart from a gated host (on the web target every transport failure
 *  arrives detail-less; measured 2026-10-06), and sending a typo'd `.local` to a
 *  Settings path is exactly the misdiagnosis the taxonomy exists to prevent.
 *  Revisit when the device round (ADR 0002 §7, S10) can measure a denial on a
 *  name. */
const PRIVATE_ADDRESS_PATTERNS = [
	/^127(\.\d{1,3}){3}$/,
	/^10(\.\d{1,3}){3}$/,
	/^192\.168(\.\d{1,3}){2}$/,
	/^172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}$/,
	/^169\.254(\.\d{1,3}){2}$/,
	/^\[::1\]$/,
	/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d{1,3}){2}$/, // CGNAT, which Tailscale uses
];

export function isPrivateHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	return PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(host));
}

/** Private by ADDRESS only: `isPrivateHost` minus the name patterns. Used by the
 *  verdict path, which may not claim a name (see the comment above). */
export function isPrivateAddress(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	return PRIVATE_ADDRESS_PATTERNS.some((pattern) => pattern.test(host));
}

/**
 * Validates and normalises a custom base URL.
 *
 * Accepts `https://…` always; accepts `http://…` only for a private-network host
 * AND only when `allowInsecure` was passed, which the UI must obtain by showing
 * the warning first. A path is stripped (the relay's routes are absolute), but a
 * scheme, host or port is never rewritten — a proxy that rewrites `Host` already
 * breaks the relay's exact-origin mutation check, and a client that rewrites it
 * would only make that harder to diagnose.
 */
export function validateCustomBaseUrl(
	input: string,
	options: { allowInsecure?: boolean } = {},
): RouteValidation {
	const trimmed = input.trim();
	if (trimmed.length === 0) return { ok: false, code: "empty" };

	let url: URL;
	try {
		url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
	} catch {
		return { ok: false, code: "not-address" };
	}

	if (url.protocol !== "https:" && url.protocol !== "http:") {
		return { ok: false, code: "scheme" };
	}
	if (isReservedHost(url.hostname)) return { ok: false, code: "reserved-host" };
	if (url.username || url.password) {
		/* Credentials in a URL end up in a log, a screenshot and a crash report. */
		return { ok: false, code: "credentials" };
	}
	if (url.search || url.hash) {
		return { ok: false, code: "query" };
	}

	if (url.protocol === "http:") {
		if (!isPrivateHost(url.hostname)) {
			return { ok: false, code: "http-public" };
		}
		if (options.allowInsecure !== true) {
			return { ok: false, code: "insecure-off" };
		}
	}

	/* The path is dropped: every relay route is absolute, and a user pasting a
	 * deep link to `/login` would otherwise see every call 404. */
	return {
		ok: true,
		route: {
			mode: "custom",
			baseUrl: `${url.origin}`,
			allowInsecure: url.protocol === "http:",
		},
	};
}

/** Validates a Radient tunnel hostname. Accepts only the exact form the edge
 *  serves, because anything else is a `404 Unknown tunnel` the user cannot
 *  diagnose. */
export function validateRadientHostname(
	hostname: string,
	tunnelId: string,
): { ok: true; route: RadientRoute } | InvalidRoute {
	const host = hostname.trim().toLowerCase();
	if (!RADIENT_HOST_PATTERN.test(host)) {
		return { ok: false, code: "not-radient" };
	}
	if (tunnelId.trim().length === 0) {
		return { ok: false, code: "no-tunnel-id" };
	}
	return {
		ok: true,
		route: { mode: "radient", hostname: host, tunnelId: tunnelId.trim() },
	};
}

/** The relay base URL for a route. */
export function routeBaseUrl(route: RouteProfile): string {
	return route.mode === "radient" ? `https://${route.hostname}` : route.baseUrl;
}

/** The exact `Origin` both gates compare. Sent on every request, not only
 *  mutations: it costs nothing and removes a class of 403s (`ADR 0002` §4). */
export function routeOrigin(route: RouteProfile): string {
	return routeBaseUrl(route);
}

/** The relay password only exists on the custom route. On the Radient route the
 *  gateway injects the relay's cookie itself, so the app must never ask for the
 *  password there — and must never silently fall back to it, which would make the
 *  auth state unverifiable. */
export function requiresRelayPassword(route: RouteProfile): boolean {
	return route.mode === "custom";
}

/** A stable key for "the route I used last", and for per-route caches. It
 *  contains no credential. */
export function routeKey(route: RouteProfile): string {
	return route.mode === "radient"
		? `radient:${route.hostname}`
		: `custom:${route.baseUrl}`;
}

/** A short label for a settings row or a diagnostic line. */
export function routeLabel(route: RouteProfile): string {
	if (route.mode === "radient")
		return route.hostname.replace(RADIENT_HOST_SUFFIX, "");
	return route.baseUrl.replace(SCHEME_PREFIX, "");
}

/**
 * The credential policy a request is built with.
 *
 * Tunnel route: we own the `Cookie` header and the platform jar is off
 * (`credentials: 'omit'`), because the edge strips `lop_mobile` and re-sets only
 * its own `__Host-radient-*` pair — which is why the grant value is read straight
 * out of the secure store instead of a jar.
 *
 * **Only the grant is ever sent on an ordinary request** (`tunnel-edge.md` §2.1:
 * "exactly one cookie"; ADR 0002 §6: the refresh handle goes to the control plane
 * only). Presenting the handle is what switches on the edge's transparent
 * refresh, which re-sets both cookies on a proxied response and would hand the
 * app's 30-day credential to a code path it cannot inspect, schedule or revoke.
 * The app refreshes on its own schedule through the control plane instead.
 *
 * Custom route: the jar owns `lop_mobile` (`credentials: 'include'`), because
 * reading `Set-Cookie` back is the uncertain part on iOS and the jar is the
 * design rather than the fallback.
 *
 * **The tunnel branch only works outside a browser.** `Cookie` and `Origin` are
 * forbidden header names in `fetch`: a browser drops this header without an error,
 * the edge sees no grant, and the `401` it returns reads as an expired session. So
 * the Radient route is native-only by construction, the web target is a
 * design/audit surface over the custom route, and a route picker on web must not
 * offer Radient. See `docs/relay-client.md`.
 */
export function requestAuthFor(
	route: RouteProfile,
	credentials: { grant?: string | null } = {},
): RequestAuth {
	if (route.mode === "custom") {
		/* No cookie header at all: setting one would defeat the jar's bookkeeping,
		 * and a duplicated `lop_mobile` reads as a wrong password. */
		return { cookie: null, origin: routeOrigin(route), credentials: "include" };
	}
	return {
		cookie: radientCookieHeader(credentials.grant),
		origin: routeOrigin(route),
		credentials: "omit",
	};
}

/** The `Cookie` header for an ordinary tunnel request: the grant, alone. An empty
 *  or whitespace-only grant is absent, not a value — sending
 *  `__Host-radient-grant=` would present a blank credential the edge answers with
 *  a 401 that looks like an expired session. */
export function radientCookieHeader(
	grant: string | null | undefined,
): string | null {
	const value = grant?.trim();
	return value ? `${RADIENT_COOKIES.grant}=${value}` : null;
}

/** True when a route can carry the relay password at all. Named for the check a
 *  screen makes so the reason is written once. */
export function canSendRelayPassword(route: RouteProfile): boolean {
	return route.mode === "custom";
}
