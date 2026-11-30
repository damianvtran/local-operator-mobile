/**
 * The relay HTTP transport: one request path, one header policy, one status
 * mapping.
 *
 * The rules this file exists to enforce, all of them from `ADR 0002` §4 and
 * `docs/relay/tunnel-edge.md` §1.1 — each one is a bug the client would
 * otherwise have to rediscover in the field:
 *
 * - **The `Cookie` header is ours; the platform jar is not.** On the Radient
 *   route the client sets `Cookie` by hand (`credentials: 'omit'`), because the
 *   edge strips `lop_mobile` and the gateway injects the relay's own cookie
 *   itself. On the custom route the jar owns `lop_mobile` (`credentials:
 *   'include'`), because reading `Set-Cookie` back is the uncertain part on iOS.
 *   Which policy applies is the `RequestAuth` the caller supplies, so this file
 *   never has to know which route it is on.
 * - **`Origin` goes on every request, not only mutations.** Both gates compare
 *   an exact string and the relay requires it for mutations; sending it always
 *   costs nothing and removes a class of 403s.
 * - **Never `Sec-Fetch-*`.** A `cross-site`/`same-site` value that is not a
 *   navigation is rejected at the edge, and a native client has no business
 *   claiming browser fetch metadata.
 * - **`redirect: 'manual'` always.** A `/login` success is a 303, and a 303 to
 *   `/_radient/login` on the tunnel route is a diagnostic rather than a page to
 *   follow. Following one would turn a 303 into an HTML body.
 * - **`no-store` is ours.** The relay sets no `Cache-Control` on JSON
 *   (`secure_cookie()` is dead code), so nothing upstream forbids caching it.
 * - **`Set-Cookie` is never read.** On the tunnel route the app owns its session
 *   and refreshes it through the control plane on its own schedule
 *   (`tunnel-edge.md` §2.1: "Accept no `Set-Cookie`"); on the custom route the
 *   platform jar keeps `lop_mobile`. Nothing in this module surfaces a cookie, so
 *   no caller can grow a dependency on one.
 * - **A timeout is a transport error, not an ambiguous success.** There is no
 *   path here that turns an unanswered request into a `2xx`.
 * - **A redirect the platform hid is an outcome, never a `0`.** A browser with
 *   `redirect: 'manual'` answers a form login with an opaque redirect (`status` 0,
 *   no headers, no body) instead of the relay's `303`; `isOpaqueRedirect` names
 *   that shape so no endpoint has to re-discover it (see `endpoints.login`, which
 *   verifies admission rather than trusting it).
 */

import {
	type Payload,
	parseJsonPayload,
	type SchemaName,
	safeParseJsonPayload,
} from "../contracts";
import {
	malformedFrameError,
	RelayError,
	type RelayResponseFacts,
	relayErrorFromResponse,
	type TransportCause,
	transportError,
} from "./errors";
import { resolveFetch } from "./platform-fetch";

/** What the caller's route policy says about this request's credentials. */
export interface RequestAuth {
	/** Value for the `Cookie` header, or `null` to send none. */
	readonly cookie: string | null;
	/** Value for `Origin`, or `null` to send none (a loopback relay accepts an
	 *  absent `Origin`; the edge does not require it on reads). */
	readonly origin: string | null;
	/** `'omit'` when we own the header (tunnel), `'include'` when the platform jar
	 *  owns the relay cookie (custom route). */
	readonly credentials: "omit" | "include";
}

export interface RelayResponseFactsWithHeaders extends RelayResponseFacts {
	/** Lower-cased header names present on the response, for diagnostics. */
	headerNames: readonly string[];
}

export interface RelayHttpOptions {
	/** Relay base URL with no trailing slash — the tunnel origin or the custom
	 *  base. Every route is resolved against it. */
	baseUrl: string;
	/** Resolved per request so a grant refreshed a moment ago is the one used.
	 *  `signal` is the request's own abort signal: a route switch or the deadline
	 *  firing must be able to cancel a credential renewal that is still in flight,
	 *  otherwise the renewal outlives the request that needed it. */
	auth: (signal?: AbortSignal) => RequestAuth | Promise<RequestAuth>;
	/** Injected for tests and for `expo/fetch` on a platform where the global
	 *  fetch cannot stream. Defaults to the global. */
	fetchImpl?: typeof globalThis.fetch;
	/** A route can renew credentials between sends. Its wrapper receives the
	 * request's guarded fetch, not an unguarded way to replay the request. */
	wrapFetch?: (send: typeof globalThis.fetch) => typeof globalThis.fetch;
	/** Route-level response observer, including authentication failures. A typed
	 *  device-key refusal on a deviceCredential request stays operation-local;
	 *  callers still receive its thrown RelayError with status/code intact. */
	onResponse?: (facts: RelayResponseFactsWithHeaders) => void | Promise<void>;
	/** Per-request deadline. `0` disables it (a stream needs its own budget). */
	timeoutMs?: number;
	/** Prefix for diagnostics a developer reads: never a URL a user sees, never a
	 *  token. */
	diagnostic?: string;
}

export interface RelayRequest {
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	/** Path beginning with `/`, already escaped by the caller. Empty for a request
	 *  addressed by `absoluteUrl` (the owner API is not the relay and shares no
	 *  base with it). */
	path?: string;
	/** JSON body. Serialised once and reused, never re-encoded per attempt. */
	body?: unknown;
	/** Form body for `POST /login`, which the relay only accepts as
	 *  `application/x-www-form-urlencoded`. */
	form?: Record<string, string>;
	/** Multipart body for `POST /api/transcribe`, whose `audio` part is a file.
	 *  The platform sets `content-type` itself, boundary included, so this one is
	 *  deliberately left OUT of `buildHeaders`. */
	multipart?: FormData;
	/** Absolute URL for the owner API (`api.radienthq.com`), which is not the
	 *  relay and does not share its base. */
	absoluteUrl?: string;
	/** This endpoint additionally authenticates a device record. Only its typed
	 * device_key_required refusal is local; cookie/edge failures remain global. */
	deviceCredential?: true;
	/** Extra headers for the rare route that needs them (the owner API's bearer). */
	headers?: Record<string, string>;
	/** No timeout at all: used by an SSE open, whose deadline is the stream's. */
	streaming?: boolean;
	/**
	 * Statuses this route treats as a SUCCESS rather than classifying as a failure.
	 *
	 * It exists for exactly one shape on this wire: the relay answers a successful
	 * form login with `303 → /`, and a `303` is not `response.ok`. Without this, the
	 * custom route's only credential path would be classified as an error even
	 * though the relay accepted the password.
	 */
	accept?: readonly number[];
	signal?: AbortSignal;
	/** A caller's local dispatch authority can expire during credential renewal.
	 * Check immediately before fetch; preserve the typed refusal without a POST. */
	beforeFetch?: () => void;
	/**
	 * Per-request deadline override, in ms. Omitted, the client's own
	 * `timeoutMs` applies (20 s by default); `0` disables the deadline for this
	 * request, as the client option does.
	 *
	 * It exists for exactly one shape on this wire: the session-transfer CLAIM
	 * (a same-id re-issue of a move), whose wait the contract bounds in minutes
	 * and which is a deliberate, user-asked wait — not the sub-second control
	 * read every other route is. A move's FIRST attempt deliberately keeps the
	 * default deadline (the two-step design: a short attempt, then the claim).
	 */
	timeoutMs?: number;
}

/** A response whose body is a byte stream, handed to `sse.ts`. */
export interface RelayStreamResponse {
	status: number;
	headers: RelayResponseFactsWithHeaders;
	reader: ReadableStreamDefaultReader<Uint8Array>;
	/** Releases the body. Idempotent, and always safe to call twice: a stream
	 *  loop calls it in a `finally` and the caller may call it on teardown. */
	release: () => Promise<void>;
}

/* Hoisted: matched per request. */
const TRAILING_SLASHES = /\/+$/;

const CONTENT_TYPE_JSON = "application/json";
const CONTENT_TYPE_FORM = "application/x-www-form-urlencoded";

function isRedirectStatus(status: number): boolean {
	return status >= 300 && status < 400;
}

/**
 * True when the platform handed back a redirect it refuses to describe.
 *
 * `fetch(url, { redirect: 'manual' })` in a browser answers an opaque redirect:
 * `type: 'opaqueredirect'`, `status` 0, no headers and no body — the target is
 * cross-origin as far as the CORS model is concerned, so its URL and its status
 * are unreadable by design. Node's undici and `expo/fetch` return the real `303`,
 * which is why the fixture suite, the native app and `scripts/relay-smoke.ts` all
 * see the truth while a browser user sees `0`. Without this check the relay's
 * successful form login is classified as a failure with an empty message.
 *
 * `status === 0` is tested alongside the type because a polyfill may omit `type`.
 * Nothing else on this wire answers 0, and the tolerance is bounded on two sides so
 * it cannot widen later: `open()` only treats a hidden redirect as an outcome when
 * the route DECLARED a redirect among the statuses it reads (`accept` carries a
 * 3xx), and the only routes that do — `login`, `logout`, `loginPage` — re-ask a
 * gated route before believing a success. A status-0 response anywhere else is a
 * transport failure, which is what `open()` raises for it. A future polyfill (or a
 * runtime that starts answering 0 for something new) therefore cannot turn a
 * failure into a signed-in session, and a route that reads 0 without a verification
 * read is a route whose author has to add one.
 */
export function isOpaqueRedirect(response: Response): boolean {
	return response.type === "opaqueredirect" || response.status === 0;
}

export class RelayHttpClient {
	private readonly baseUrl: string;
	private readonly auth: RelayHttpOptions["auth"];
	private readonly fetchImpl: typeof globalThis.fetch;
	private readonly wrapFetch: RelayHttpOptions["wrapFetch"];
	private readonly onResponse: RelayHttpOptions["onResponse"];
	private readonly timeoutMs: number;
	private readonly diagnostic: string;

	constructor(options: RelayHttpOptions) {
		this.baseUrl = options.baseUrl.replace(TRAILING_SLASHES, "");
		this.auth = options.auth;
		/* Bound, not merely captured: see `platform-fetch.ts` for the browser
		 * brand-check this avoids. A missing fetch is a build problem and is loud
		 * here, rather than every request failing later as a transport error. */
		this.fetchImpl = resolveFetch(options.fetchImpl);
		this.wrapFetch = options.wrapFetch;
		this.onResponse = options.onResponse;
		this.timeoutMs = options.timeoutMs ?? 20_000;
		this.diagnostic = options.diagnostic ?? "relay";
	}

	url(request: RelayRequest): string {
		if (request.absoluteUrl) return request.absoluteUrl;
		return `${this.baseUrl}${request.path}`;
	}

	/**
	 * Performs one request and returns the raw response plus its body text.
	 *
	 * Failure classification happens here rather than in each endpoint, so a
	 * `503` from the edge and a `503` from the gateway cannot be read two
	 * different ways by two screens.
	 */
	async raw(request: RelayRequest): Promise<{
		status: number;
		headers: RelayResponseFactsWithHeaders;
		text: string;
		/** True when the platform hid a redirect, so `status` is 0 and neither the
		 *  headers nor the body say what the server actually answered. The endpoint
		 *  decides what that means; see `endpoints.login`. */
		redirectHidden: boolean;
	}> {
		const { response, release, timeoutCause } = await this.open(request);
		try {
			const text = await response.text();
			return {
				status: response.status,
				headers: responseFacts(response),
				text,
				redirectHidden: isOpaqueRedirect(response),
			};
		} catch (cause) {
			/* The body is inside the deadline (see `open`), so a deadline that fires
			 * during the read, a caller's abort, and a reset mid-body all arrive here.
			 * None of them produced an answer, so the taxonomy's own rule applies: a
			 * `transport` failure, whose envelope is kept because the delivery is
			 * unknown. Without this the caller saw a raw `AbortError` from the platform
			 * rather than a classified failure. */
			throw transportError(
				cause,
				`${this.diagnostic} ${request.method} ${redactPath(request.path)} body`,
				timeoutCause(),
			);
		} finally {
			await release();
		}
	}

	/**
	 * Opens a request and returns the status and headers WITHOUT consuming the
	 * body, so an SSE caller can read it as a stream.
	 *
	 * A non-2xx is thrown here rather than handed to the stream loop: the two
	 * have different remedies (`sse.ts` reopens on a clean EOF, but a 401 or a
	 * `503 reason` must reach the connection state machine), and returning a
	 * "successful" 401 response to a stream reader is exactly how an
	 * `EventSource`-shaped client retries forever on a stale session.
	 */
	async open(request: RelayRequest): Promise<{
		response: Response;
		release: () => Promise<void>;
		/** `timeout <N>s` once this request's own deadline has fired: a body read
		 *  still runs inside it (see below). */
		timeoutCause: () => TransportCause | undefined;
	}> {
		const controller = new AbortController();
		/* One deadline, and WHO it covers differs by response class — the distinction
		 * is the whole point of this option:
		 *
		 * - a NON-STREAM read is bounded from dispatch until its body has been read,
		 *   which is what `release()` marks. A proxy that answers with headers and then
		 *   stalls the body is an ordinary shape, and clearing the deadline when the
		 *   headers arrived left the caller pending for ever (QA round 4, Q1: still
		 *   pending at 30 s against a 500 ms deadline). The budget is TOTAL elapsed time
		 *   for the request, not idle time: a body that keeps trickling is cut when the
		 *   budget is spent, so an unusually large response over a slow link needs a
		 *   larger client-level `timeoutMs` — the image surface is the one to watch;
		 * - a STREAM is bounded only until the response arrives, and the deadline is
		 *   cleared just before this returns it: its body is deliberately long-lived
		 *   and `sse.ts`'s silence watchdog owns everything after the headers. Keeping
		 *   the deadline armed there would cut a healthy stream at the deadline;
		 *   leaving it unarmed *until* the response arrives would let a connector that
		 *   never answers hang the connect phase, which the watchdog cannot see.
		 *
		 * A refusal body (the non-2xx arm below) is read with the deadline still armed
		 * for both classes: it is a short read, and it is what turns a 503 into the
		 * gateway's own sentence. */
		const deadlineMs = request.timeoutMs ?? this.timeoutMs;
		/* Raised BEFORE the abort, so a failure it causes is named
		 *  `timeout <N>s` in Last error rather than a bare `transport` (PR #261
		 *  U2-2: a hang and a reset read the same). */
		let timedOut = false;
		const deadline =
			deadlineMs > 0
				? setTimeout(() => {
						timedOut = true;
						controller.abort();
					}, deadlineMs)
				: undefined;
		const timeoutCause = (): TransportCause | undefined =>
			timedOut ? `timeout ${Math.round(deadlineMs / 1000)}s` : undefined;
		/* The caller's signal wins: a route switch must be able to abort an in-flight
		 * request — including its BODY, which is why this listener now outlives the
		 * response and is removed by `release()` rather than here. */
		const onExternalAbort = () => controller.abort();
		request.signal?.addEventListener("abort", onExternalAbort, { once: true });
		const clearDeadline = () => {
			if (deadline !== undefined) clearTimeout(deadline);
		};
		const detach = () => {
			clearDeadline();
			request.signal?.removeEventListener("abort", onExternalAbort);
		};

		/* The deadline is armed BEFORE authentication is resolved: on the tunnel route
		 * `auth()` renews an expiring grant, which is a network round trip, and arming
		 * the timer afterwards made the request's own budget exclude it — a stalled
		 * token endpoint held the caller for as long as the renewal took
		 * (review round 1, R1-M2). The race is what enforces the budget even when the
		 * renewal cannot be cancelled; the signal is what lets a route switch cancel it
		 * promptly when the renewal does observe one. */
		let auth: RequestAuth;
		try {
			auth = await raceAbort(this.auth(controller.signal), controller.signal);
		} catch (cause) {
			detach();
			// A deliberate local refusal keeps its own class and surface; only an
			// untyped failure is a transport fault (review round 1, R1-M5).
			if (cause instanceof RelayError) throw cause;
			throw transportError(
				cause,
				`${this.diagnostic} ${request.method} ${redactPath(request.path)} (credentials)`,
				timeoutCause(),
			);
		}
		const headers = buildHeaders(auth, request);

		let response: Response;
		try {
			const guard = request.beforeFetch;
			const send: typeof globalThis.fetch = guard
				? (input, init) => {
						guard();
						return this.fetchImpl(input, init);
					}
				: this.fetchImpl;
			const fetchRequest = this.wrapFetch?.(send) ?? send;
			response = await fetchRequest(this.url(request), {
				method: request.method,
				headers,
				body: serialiseBody(request),
				/* We own authentication on the tunnel route, so the jar must not attach
				 * or store anything; on the custom route the jar is the design. */
				credentials: auth.credentials,
				/* A 303 to /login is a diagnostic, never a page to render. */
				redirect: "manual",
				/* The relay sets no Cache-Control on JSON; the policy has to be ours. */
				cache: "no-store",
				signal: controller.signal,
			});
		} catch (cause) {
			detach();
			if (cause instanceof RelayError) throw cause;
			throw transportError(
				cause,
				`${this.diagnostic} ${request.method} ${redactPath(request.path)}`,
				timeoutCause(),
			);
		}

		const facts = responseFacts(response);
		// Only this endpoint's non-edge 401 needs its typed body before deciding
		// whether it invalidates the route. All other response hooks retain their
		// immediate timing (including real edge expiry and revocation failures).
		const inspectDeviceRefusal =
			request.deviceCredential &&
			response.status === 401 &&
			!facts.header("x-radient-login") &&
			!request.accept?.includes(response.status);
		if (!inspectDeviceRefusal) await this.onResponse?.(facts);

		const release = async () => {
			/* Called when the caller is finished with this response — after the body is
			 * read, or when a stream tears down — so it is also where the deadline and
			 * the caller's abort listener stop applying. Both are idempotent. */
			detach();
			try {
				await response.body?.cancel();
			} catch {
				/* Cancelling an already-finished body throws on some runtimes and means
				 * nothing here: the body is gone either way. */
			}
		};

		if (isOpaqueRedirect(response)) {
			/* A redirect the platform hid. A route that declared a redirect among the
			 * outcomes it READS (`accept` carries a 3xx, as `/login` and `/logout` do)
			 * gets the response back and decides for itself — `endpoints.login` verifies
			 * admission with a follow-up read instead of trusting this. Anywhere else a
			 * hidden redirect is a transport failure: there is no status, no body and no
			 * header to classify, and saying so is the only honest sentence available. */
			if (!(request.accept ?? []).some(isRedirectStatus)) {
				await release();
				throw new RelayError(
					"transport",
					"the platform hid a redirect this route does not expect",
					{
						status: 0,
						diagnostic: `${this.diagnostic} ${request.method} ${redactPath(request.path)}`,
					},
				);
			}
		} else if (!response.ok && !request.accept?.includes(response.status)) {
			/* Read the body for the taxonomy: the gateway's refusal carries the only
			 * sentence written for a phone, and losing it turns a fixable state into
			 * "something went wrong". A body that cannot be read still classifies. */
			let bodyText = "";
			try {
				bodyText = await response.text();
			} catch {
				bodyText = "";
			}
			await release();
			const error = relayErrorFromResponse(
				{ ...facts, text: bodyText },
				`${this.diagnostic} ${request.method} ${redactPath(request.path)}`,
			);
			// The sound-cache report can reject THIS device's key after the relay
			// cookie has passed admission. Keep that refusal on the operation: it
			// must still throw, but must not quarantine a healthy session route.
			// An absent/unreadable code or the edge's login marker is never exempt.
			if (inspectDeviceRefusal && error.code !== "device_key_required")
				await this.onResponse?.(facts);
			throw error;
		}

		/* The stream's body is the long-lived part: from here on its deadline is
		 * `sse.ts`'s silence watchdog, not this timer. The abort LISTENER stays
		 * attached so a route switch still tears the stream down. */
		if (request.streaming) clearDeadline();

		return { response, release, timeoutCause };
	}

	/** Parses a `2xx` JSON body against its schema. A body that does not match is
	 *  a `malformed-frame` `RelayError`, never a silent `any`. */
	async json<K extends SchemaName>(
		schema: K,
		request: RelayRequest,
	): Promise<Payload<K>> {
		const { text, status, headers } = await this.raw(request);
		const result = safeParseJsonPayload(schema, text);
		if (result.ok) return result.data;
		throw malformedFrameError(
			`${this.diagnostic} ${request.method} ${redactPath(request.path)}`,
			result.error,
			status,
			headers.headerNames,
		);
	}

	/** As `json`, for the body callers that already hold the text. */
	parse<K extends SchemaName>(
		schema: K,
		text: string,
		status = 200,
	): Payload<K> {
		try {
			return parseJsonPayload(schema, text);
		} catch (cause) {
			throw malformedFrameError(`${this.diagnostic} body`, cause, status, []);
		}
	}

	/** A `2xx` text body. Used for the routes that answer HTML or plain text and
	 *  for diagnostics; it never parses JSON. */
	async text(request: RelayRequest): Promise<string> {
		const { text } = await this.raw(request);
		return text;
	}

	/**
	 * A `2xx` binary body: `GET /api/sessions/{id}/image` answers raw image bytes
	 * with the stored mime type.
	 *
	 * The bytes go through `arrayBuffer()` rather than `text()` on purpose — a
	 * transcript screenshot decoded as UTF-8 is corrupted in a way that renders as
	 * a broken image with no error anywhere.
	 */
	async bytes(
		request: RelayRequest,
		maxBytes?: number,
	): Promise<{ status: number; mimeType: string | null; bytes: Uint8Array }> {
		const { response, release, timeoutCause } = await this.open(request);
		try {
			const buffer =
				maxBytes === undefined
					? new Uint8Array(await response.arrayBuffer())
					: await boundedResponseBytes(response, maxBytes);
			return {
				status: response.status,
				mimeType: response.headers.get("content-type"),
				bytes: buffer,
			};
		} catch (cause) {
			/* As in `raw`: a body read is inside the deadline, and a failure here
			 * produced no answer. */
			throw transportError(
				cause,
				`${this.diagnostic} ${request.method} ${redactPath(request.path)} body`,
				timeoutCause(),
			);
		} finally {
			await release();
		}
	}

	/**
	 * Opens an SSE route.
	 *
	 * `Accept: text/event-stream` and `Cache-Control: no-cache` are sent, and the
	 * response's `x-accel-buffering` is preserved by the gateway's allow-list —
	 * which is what turns buffering off at an nginx-family proxy.
	 */
	async stream(request: RelayRequest): Promise<RelayStreamResponse> {
		const { response, release } = await this.open({
			...request,
			streaming: true,
		});
		const body = response.body;
		if (!body || typeof body.getReader !== "function") {
			await release();
			/* Expo's fetch supports a streaming body; the global on a platform that
			 * does not is the failure this names, rather than a stream that silently
			 * yields nothing and looks like a quiet relay. */
			throw new RelayError(
				"transport",
				"this runtime cannot stream a response body (no ReadableStream on the response)",
				{
					diagnostic: `${this.diagnostic} ${request.method} ${redactPath(request.path)}`,
				},
			);
		}
		return {
			status: response.status,
			headers: responseFacts(response),
			reader: body.getReader(),
			release,
		};
	}
}

/**
 * The header contract, in one place.
 *
 * `accept` is set per request shape; `content-type` only when there is a body,
 * because a `GET` with a content type is a smell a proxy can act on.
 */
/** Resolves `work` unless `signal` aborts first.
 *
 * The request deadline must cover the credential renewal on the tunnel route, and
 * that renewal is an `await` this class does not own: a token endpoint that stops
 * answering would otherwise hold the caller for the renewal's whole life while the
 * request's own timer had not even started. Rejecting on abort also stops the
 * request from being sent with credentials nobody is waiting for any more. */
function raceAbort<T>(work: T | Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) return Promise.reject(new Error("aborted"));
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(new Error("aborted"));
		signal.addEventListener("abort", onAbort, { once: true });
		Promise.resolve(work).then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener("abort", onAbort);
				reject(error);
			},
		);
	});
}

function buildHeaders(
	auth: RequestAuth,
	request: RelayRequest,
): Record<string, string> {
	const headers: Record<string, string> = {
		accept: request.form ? "text/html, application/json" : CONTENT_TYPE_JSON,
	};
	if (request.form) headers["content-type"] = CONTENT_TYPE_FORM;
	/* Multipart is the one body whose content type we must NOT set: the boundary is
	 * generated by the platform's serialiser, and a `content-type` we wrote
	 * ourselves would either omit it or disagree with the encoded body — the relay
	 * then answers `422 invalid multipart body` for a request that looked fine. */ else if (
		request.multipart !== undefined
	) {
		/* no content-type: the platform supplies `multipart/form-data; boundary=…` */
	} else if (request.body !== undefined)
		headers["content-type"] = CONTENT_TYPE_JSON;
	if (auth.cookie) headers.cookie = auth.cookie;
	if (auth.origin) headers.origin = auth.origin;
	if (request.headers) Object.assign(headers, request.headers);
	/* Deliberately absent, and named here so a future edit does not add them:
	 * `sec-fetch-site` / `sec-fetch-mode` (rejected at the edge unless it is a
	 * navigation), `authorization` on the tunnel route (the edge deletes it), and
	 * `x-forwarded-*` (stripped, and a lie off a browser). */
	return headers;
}

function serialiseBody(request: RelayRequest): string | FormData | undefined {
	if (request.form) {
		/* The relay's login route only reads a form body; `URLSearchParams` escapes
		 * it the way a browser would, which is what the daemon's parser expects. */
		return new URLSearchParams(request.form).toString();
	}
	/* Handed to `fetch` as-is: it serialises the boundary and names it in the
	 * content type it generates, so re-encoding it here would corrupt the file part. */
	if (request.multipart !== undefined) return request.multipart;
	if (request.body === undefined) return undefined;
	return JSON.stringify(request.body);
}

function responseFacts(response: Response): RelayResponseFactsWithHeaders {
	const header = (name: string) => response.headers.get(name);
	const headerNames: string[] = [];
	response.headers.forEach((_value, key) => {
		headerNames.push(key.toLowerCase());
	});
	return {
		status: response.status,
		header,
		headerNames: headerNames.sort(),
	};
}

/** Path without query values: a query can carry a search term or a hostname and
 *  neither belongs in a diagnostic string. */
function redactPath(path: string | undefined): string {
	if (!path) return "";
	const index = path.indexOf("?");
	return index === -1 ? path : `${path.slice(0, index)}?…`;
}

/** Bound an untrusted custom-sound body while receiving it, not after a giant
 * allocation. The server's size metadata and Content-Length are not trusted.
 * Canceling the reader also prevents a dishonest streaming response hanging
 * around after the caller has refused it. */
async function boundedResponseBytes(
	response: Response,
	limit: number,
): Promise<Uint8Array> {
	const reader = response.body?.getReader();
	if (!reader) throw new Error("Sound body is not readable");
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.length;
			if (size > limit) throw new Error("Sound body exceeds limit");
			chunks.push(value);
		}
	} finally {
		await reader.cancel();
		reader.releaseLock();
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.length;
	}
	return bytes;
}
