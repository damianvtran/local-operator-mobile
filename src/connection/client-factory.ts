/**
 * Route → configured relay client.
 *
 * The factory is where a `RouteProfile` becomes the two things the protocol layer
 * needs: a base URL and a credential policy. Nothing above this file knows which
 * route is active, and nothing below it knows a route exists — which is what
 * makes the relay client testable in Node and the route switchable without
 * touching a screen.
 *
 * The differences between the routes are exactly three, and each is decided here
 * rather than at a call site:
 *
 * | | Radient tunnel | Custom URL |
 * | --- | --- | --- |
 * | Credential | our own `Cookie` header carrying the grant alone | the platform jar's `lop_mobile` |
 * | Jar | `credentials: 'omit'` | `credentials: 'include'` |
 * | `Set-Cookie` | ignored: the app refreshes through the control plane on its own schedule | the jar's business |
 *
 * **The Radient route is native-only, and that is a property of the browser, not a
 * gap here.** `Cookie` and `Origin` are forbidden header names in `fetch`, so a
 * browser drops both silently: the edge receives no grant and no origin and answers
 * a `401` that reads to the user as "the tunnel session expired". No client-side
 * change can fix that — there is no way to set a forbidden header from a page — so
 * the web target is a design/audit surface over the CUSTOM route, and a route
 * picker must not offer Radient there. See `docs/relay-client.md`.
 */

import {
	isRelayError,
	RelayEndpoints,
	RelayError,
	type RelayFetch,
	RelayHttpClient,
	type RelayResponseFactsWithHeaders,
	TRANSPORT_SENTENCE,
} from "../relay";
import { resolveFetch } from "../relay/platform-fetch";
import {
	type CustomRoute,
	type RouteProfile,
	requestAuthFor,
	routeBaseUrl,
} from "./profile";
import {
	grantNeedsRefresh,
	handleExpired,
	needsRemint,
	type TunnelSession,
} from "./tunnel-session";

/** The credentials a route's requests are built from, resolved per request so a
 *  grant refreshed a moment ago is the one that is used. */
export interface RouteCredentials {
	/** The current tunnel session, or `null` when there is none yet. Read on every
	 *  request, never captured. */
	tunnelSession?: (
		signal?: AbortSignal,
	) => TunnelSession | null | Promise<TunnelSession | null>;
}

export interface CreateRelayClientOptions extends RouteCredentials {
	route: RouteProfile;
	fetchImpl?: typeof globalThis.fetch;
	timeoutMs?: number;
	/** Called on every response, including failures: the connection state machine
	 *  uses it to see a `401`/`503` even from a request it did not originate. */
	onResponse?: (facts: RelayResponseFactsWithHeaders) => void | Promise<void>;
	/** Only the edge's explicit pre-forward401 permits ONE replay, never an
	 * ambiguous transport failure or an arbitrary relay401 after a write. */
	refreshTunnelSession?: (signal?: AbortSignal) => Promise<void>;
	/** A synchronous read only; speculation must never start or join renewal. */
	currentTunnelSession?: () => TunnelSession | null;
	assertCurrent?: () => void;
}

/** Builds the relay client for a route. */
export function createRelayClient(
	options: CreateRelayClientOptions,
): RelayEndpoints {
	const { route, tunnelSession, onResponse } = options;
	const auth = async (signal?: AbortSignal) =>
		requestAuthFor(route, { grant: (await tunnelSession?.(signal))?.grant });
	const baseFetch = resolveFetch(options.fetchImpl);
	const fetchImpl: RelayFetch = async (input, { beforeDispatch, ...init }) => {
		const signal = init?.signal ?? undefined;
		options.assertCurrent?.();
		const response = await baseFetch(input, init);
		if (
			route.mode !== "radient" ||
			response.status !== 401 ||
			!response.headers.has("x-radient-login") ||
			!options.refreshTunnelSession
		)
			return response;
		// A ReadableStream cannot be replayed. JSON, FormData and the other
		// buffered bodies used by endpoints are reusable; never retry lost writes.
		if (
			typeof ReadableStream !== "undefined" &&
			init?.body instanceof ReadableStream
		)
			return response;
		options.assertCurrent?.();
		const rejectedCookie = new Headers(init?.headers).get("cookie");
		let currentAuth = await auth(signal);
		if (currentAuth.cookie === rejectedCookie)
			await options.refreshTunnelSession(signal);
		options.assertCurrent?.();
		currentAuth = await auth(signal);
		options.assertCurrent?.();
		const headers = new Headers(init?.headers);
		if (currentAuth.cookie) headers.set("cookie", currentAuth.cookie);
		await response.body?.cancel();
		// A pre-forward refusal permits a replay, not a new POST after Discard.
		beforeDispatch?.();
		return baseFetch(input, { ...init, headers });
	};
	const http = new RelayHttpClient({
		baseUrl: routeBaseUrl(route),
		/* The grant, and nothing else. The refresh handle is not passed at all: a
		 * client that cannot see it here cannot send it, and the edge's transparent
		 * refresh (which needs it) never switches on. */
		auth,
		fetchImpl,
		timeoutMs: options.timeoutMs,
		diagnostic: `relay ${route.mode}`,
		/* No `Set-Cookie` handling on either route. On the tunnel route the app owns
		 * its session and ignores whatever the edge tries to set; on the custom route
		 * the platform jar keeps `lop_mobile` and the app never reads it. */
		onResponse,
	});
	// Same origin, headers, jar and platform transport. A speculative refusal
	// never retries, joins a grant flight, or invalidates the interactive route.
	const standby = new RelayHttpClient({
		baseUrl: routeBaseUrl(route),
		auth: () => {
			options.assertCurrent?.();
			if (route.mode === "custom") return requestAuthFor(route);
			const session = options.currentTunnelSession?.();
			if (
				!session?.grant.trim() ||
				session.hostname !== route.hostname ||
				session.tunnelId !== route.tunnelId ||
				handleExpired(session) ||
				needsRemint(session) ||
				grantNeedsRefresh(session)
			)
				throw new RelayError("rejected", "No ready tunnel grant");
			return requestAuthFor(route, { grant: session.grant });
		},
		fetchImpl: (input, { beforeDispatch: _guard, ...init }) => {
			options.assertCurrent?.();
			return baseFetch(input, init);
		},
	});
	return new RelayEndpoints(
		http,
		async (bytes) => {
			// Hermes lacks WebCrypto on some devices. Keep platform modules out
			// of the protocol layer and hash the decoded bytes, never base64 text.
			if (globalThis.crypto?.subtle)
				return globalThis.crypto.subtle.digest("SHA-256", bytes);
			const native = await import("expo-crypto");
			return native.digest(native.CryptoDigestAlgorithm.SHA256, bytes);
		},
		standby,
	);
}

export interface CustomRouteSignIn {
	ok: true;
	/** True when the relay answered 303, which is the only success shape. */
	signedIn: boolean;
	/** The relay's own sentence for a refusal of the PASSWORD, when it gave one. */
	detail?: string;
	/**
	 * The classified failure that stopped the password being JUDGED at all, or
	 * `null` when the relay itself answered the question.
	 *
	 * This distinction is the whole reason the field exists. `client.login()`
	 * classifies through the taxonomy and THROWS for every status the route does
	 * not answer with — a 502 from the gateway, an edge 503, a 403 from the relay's
	 * cross-origin gate, a transport failure — and the caller of this boundary has
	 * no `try`/`catch` to tell those from a refused password. Before this field,
	 * `signedIn: false` meant both, so the connect flow reported every one of them
	 * as "That password was not accepted." with a password that was correct
	 * (design round 3, D21 — the same class as QA round 1's Q-01, on the path the
	 * earlier fix did not reach).
	 */
	failure: RelayError | null;
}

/**
 * Signs in to a custom route.
 *
 * The request is the relay client's (`RelayEndpoints.login`), not a second copy of
 * it: the status a browser hides, the taxonomy's refusal copy and the admission
 * verification are one implementation, in `src/relay/`. A parallel raw-fetch
 * version here would have to re-derive exactly that, and would silently diverge on
 * the web target — which is what this replaced.
 *
 * **The contract at this boundary is a VERDICT, never a rejection.** `ok: true` is
 * unconditional and the return type says so, because this is what a screen calls:
 * an unhandled rejection is not a refusal the user can act on. `client.login()`
 * classifies through the taxonomy, which THROWS outside the two statuses the route
 * answers with — a `403` from the relay's cross-origin gate (the browser surface
 * this route exists for), a `502`, or no answer at all — so every throw is mapped
 * back into this shape, carrying the taxonomy's own sentence. Any future
 * delegation here keeps that: classify, then return.
 *
 * `CustomRouteSignIn.detail` prefers the taxonomy's sentence (the web path, where
 * the transport shows no status) and falls back to the route's own words for the
 * refusal a caller can see.
 */
export async function signInToCustomRoute(
	route: CustomRoute,
	password: string,
	options: { fetchImpl?: typeof globalThis.fetch } = {},
): Promise<CustomRouteSignIn> {
	const client = createRelayClient({
		route,
		...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
	});
	/** A refusal the relay's own admission read answered belongs to the PASSWORD; it
	 *  is the only failure this boundary reports as one. */
	const isPasswordRefusal = (error: RelayError): boolean =>
		error.kind === "relay-unauthorized" ||
		error.kind === "radiant-login-required";
	try {
		const outcome = await client.login(password);
		if (outcome.signedIn) return { ok: true, signedIn: true, failure: null };
		/* `verified` is true when the outcome came from the admission read the
		 *  browser path forces (`endpoints.login`), which is a real answer about the
		 *  password rather than the platform hiding a status. An unverified
		 *  `signedIn: false` is the transport's own report of one of the two statuses
		 *  this route answers with, the other being 303 — so it too is a refusal. */
		return {
			ok: true,
			signedIn: false,
			failure: null,
			detail: outcome.detail ?? "That password was not accepted.",
		};
	} catch (cause) {
		if (isRelayError(cause)) {
			return {
				ok: true,
				signedIn: false,
				failure: isPasswordRefusal(cause) ? null : cause,
				detail: refusalSentence(cause),
			};
		}
		/* Nothing in the client can reject with a non-`RelayError` (every fetch failure
		 *  is wrapped as `transport`), so this is unreachable-by-construction and is
		 *  reported as the tunnel failure it is rather than as a wrong password. */
		return {
			ok: true,
			signedIn: false,
			failure: null,
			detail: TRANSPORT_SENTENCE,
		};
	}
}

/** The sentence for a failure this boundary caught. It reads the taxonomy's ONE copy
 *  accessor, so this boundary cannot publish `""` for a body-less 502, markup for a
 *  proxy's error page, or a runtime's own words for a `transport` failure (review
 *  round 4, M1) — a screen calling this has no `try`/`catch`, so what it returns is
 *  what a user reads. A failure that never got as far as the taxonomy is, by
 *  definition, one the request never reached the relay for. */
function refusalSentence(cause: unknown): string {
	return isRelayError(cause) ? cause.displayableMessage : TRANSPORT_SENTENCE;
}

/** What a sign-out established. */
export interface CustomRouteSignOut {
	/** True when the relay's session is gone — read from the status where the
	 *  platform showed one, verified with a read where it hid the redirect. */
	signedOut: boolean;
	/** True when the answer came from that verification read rather than a status. */
	verified: boolean;
}

/** Signs out of a custom route, which is the relay's own `/logout`: it is not
 *  auth-gated and does not check CSRF, so a client calling it must expect to be
 *  signed out regardless of the cookie it presented. The app's own private state
 *  (envelopes, projections, credentials) is cleared by its callers, because native
 *  has no `Clear-Site-Data`.
 *
 * The verdict is RETURNED, not discarded: a sign-out the relay did not perform is a
 * live 30-day cookie in the platform jar, and a screen that warns the user needs to
 * be able to see that. Like `signInToCustomRoute`, this never rejects — a relay
 * that is already gone is a sign-out that already happened — and the answer then
 * says `verified: false` rather than claiming either way. */
export async function signOutOfCustomRoute(
	route: CustomRoute,
	options: { fetchImpl?: typeof globalThis.fetch } = {},
): Promise<CustomRouteSignOut> {
	const client = createRelayClient({
		route,
		...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
	});
	try {
		const outcome = await client.logout();
		return { signedOut: outcome.signedOut, verified: outcome.verified };
	} catch {
		return { signedOut: false, verified: false };
	}
}
