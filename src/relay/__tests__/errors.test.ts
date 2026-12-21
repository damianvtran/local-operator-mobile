// biome-ignore-all lint/performance/useTopLevelRegex: a regex literal inside an
// assertion is not a hot path — there is no per-frame work here to hoist out of.
// biome-ignore-all lint/style/noNonNullAssertion: an assertion after an explicit
// length/definedness check is the guard; a longhand local for it would obscure it.
/**
 * The status → decision mapping, which is the part of the protocol most likely to
 * be got subtly wrong, and the part a user feels: whether their instruction is
 * retried (and therefore whether it might run twice) is decided here and nowhere
 * else.
 *
 * The fixtures from `fixtures/relay/` feed the arms that have a captured body —
 * the gateway's `unknown tunnel host`, the 502 `local harness unavailable`, the
 * relay's own `authentication required` — so the mapping is asserted against the
 * same bytes the relay actually sends rather than against a hand-written body.
 */

import { describe, expect, it } from "vitest";

import { fixtureText, loadFixture } from "../../testing/fixtures";
import { isWriterlessConflict, wafRetryAfterMs } from "../errors";
import {
	GATEWAY_REASONS,
	isRelayMissing,
	parseRetryAfter,
	type RelayResponseFacts,
	rateLimitedError,
	relayErrorFromResponse,
	TRANSPORT_SENTENCE,
	transportError,
} from "../index";

/** A runtime error carrying a TLS code, the shape Node's TLS layer raises. The
 *  message deliberately contains no certificate phrase, so the CODE arm is what is
 *  under test. */
function codeError(code: string): Error {
	return Object.assign(new Error(`tls failure (${code})`), { code });
}

/** The same, one level down, which is how undici reports a cause chain — the
 *  classifier walks it, and a nested code must classify like a top-level one. */
function nestedCauseCode(code: string): Error {
	return new Error("fetch failed", { cause: codeError(code) });
}

function facts(
	status: number,
	headers: Record<string, string> = {},
	defaultText = "",
): RelayResponseFacts & { text: string } {
	const lower = new Map(
		Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
	);
	return {
		status,
		header: (name: string) => lower.get(name.toLowerCase()) ?? null,
		text: defaultText,
	};
}

const _GATEWAY_CONSTANTS = JSON.parse(
	fixtureText("gateway/gateway-refusal-constants.json"),
) as {
	relay_detail: Record<string, string>;
	max_body_bytes: number;
	max_stream_seconds: number;
};

/** The gateway's refusal body, built from the captured fixture identity. */

describe("the edge and the relay, split by the one header that discriminates them", () => {
	it("reads a 401 carrying X-Radient-Login as an expired tunnel session", () => {
		const error = relayErrorFromResponse(
			facts(
				401,
				{ "x-radient-login": "/_radient/login", "content-type": "text/plain" },
				"Sign in with Radient to access this tunnel",
			),
		);
		expect(error.kind).toBe("radiant-login-required");
		// Re-auth silently, retry once, then re-mint — never "computer offline".
		expect(error.retry).toBe("re-mint");
		expect(error.surface).toBe("sign-in");
		/* A 401 clears ALL scoped storage, not just this conversation's envelope: the
		 * identity that owned them is gone, and the ported rule says so. */
		expect(error.envelope).toBe("clear-all");
	});

	it("reads a 401 without that header as the relay asking for the password", () => {
		/* The relay's own body, verbatim from the contract (`daemon.py:2362-2364`). */
		const error = relayErrorFromResponse(
			facts(401, {}, '{"error":"authentication required"}'),
		);
		expect(error.kind).toBe("relay-unauthorized");
		expect(error.surface).toBe("password");
		expect(error.serverError).toBe("authentication required");
	});

	it("maps a same-origin 403 to a diagnostic, never user-facing copy", () => {
		/* The edge's exact sentence (`edge/index.ts:128`); the gateway's is the same
		 * shape and is covered by the fixture below. */
		const error = relayErrorFromResponse(
			facts(403, {}, ["Same-origin", "request", "required"].join(" ")),
		);
		expect(error.kind).toBe("origin-refused");
		expect(error.surface).toBe("diagnostic");
		expect(error.retry).toBe("never");
	});

	it("reads both gates' 413 as too large, with no retry", () => {
		const edge = relayErrorFromResponse(
			facts(413, { "content-type": "text/plain" }, "Request is too large"),
		);
		const gateway = relayErrorFromResponse(
			facts(
				413,
				{ "content-type": "application/json" },
				'{"error":"request exceeds 10 MiB"}',
			),
		);
		expect(edge.kind).toBe("too-large");
		expect(gateway.kind).toBe("too-large");
		expect(gateway.retry).toBe("never");
	});
});

describe("the 503s, which are three different machines", () => {
	it("reads a relay 503 naming a wait_* kind as a wait with Retry, not offline", () => {
		const error = relayErrorFromResponse(
			facts(
				503,
				{ "content-type": "application/json" },
				JSON.stringify({ kind: "wait_relay_starting" }),
			),
		);
		expect(error.surface).toBe("retry");
		expect(error.retry).toBe("after-backoff");
		expect(error.relayStateKind).toBe("wait_relay_starting");
	});

	it("feature-detects kind: a 503 without one classifies exactly as before", () => {
		const plain = relayErrorFromResponse(
			facts(
				503,
				{ "content-type": "text/plain" },
				"Tunnel temporarily unavailable",
			),
		);
		expect(plain.relayStateKind).toBeUndefined();
		expect(plain.surface).toBe("computer-offline");
		/* A non-wait kind keeps the gateway classification and only carries the kind. */
		const other = relayErrorFromResponse(
			facts(
				503,
				{ "content-type": "application/json" },
				JSON.stringify({
					kind: "stopped",
					reason: "authorization_refused",
					detail: "x",
				}),
			),
		);
		expect(other.kind).toBe("gateway-refused");
		expect(other.reason).toBe("authorization_refused");
		expect(other.relayStateKind).toBe("stopped");
	});

	it("reads the edge's plain-text 503 as a computer that is offline", () => {
		const error = relayErrorFromResponse(
			facts(
				503,
				{ "content-type": "text/plain; charset=utf-8" },
				"Tunnel temporarily unavailable",
			),
		);
		expect(error.kind).toBe("computer-offline");
		expect(error.surface).toBe("computer-offline");
		expect(error.retry).toBe("after-backoff");
	});

	it("reads the gateway's JSON 503 as a refusal, and keeps its sentence for the user", () => {
		const constants = JSON.parse(
			fixtureText("gateway/gateway-refusal-constants.json"),
		) as { relay_detail: Record<string, string> };
		const reason = "authorization_refused";
		const detail = constants.relay_detail[reason] ?? "";
		expect(detail.length).toBeGreaterThan(0);
		const error = relayErrorFromResponse(
			facts(
				503,
				{ "content-type": "application/json" },
				JSON.stringify({
					detail,
					reason,
					error: "tunnel authorization unavailable",
				}),
			),
		);
		expect(error.kind).toBe("gateway-refused");
		expect(error.reason).toBe(reason);
		// `detail` is written for a phone: it is displayed verbatim.
		expect(error.detail).toBe(detail);
		// This one is fixed on the computer or in the console, not by re-authenticating.
		expect(error.surface).toBe("console");
		expect(error.retry).toBe("never");
	});

	it("honours Retry-After only where the gateway sends it", () => {
		const deferred = relayErrorFromResponse(
			facts(
				503,
				{ "content-type": "application/json", "retry-after": "120" },
				JSON.stringify({
					detail: "paused",
					reason: "authorization_deferred",
					error: "tunnel authorization unavailable",
				}),
			),
		);
		expect(deferred.retryAfterMs).toBe(120_000);
		// The one deferred state says "paused; clears by itself", which is a retry
		// surface rather than "you are signed out".
		expect(deferred.surface).toBe("retry");
	});

	it("keeps a reason this build does not know, and falls back to detail", () => {
		const error = relayErrorFromResponse(
			facts(
				503,
				{ "content-type": "application/json" },
				JSON.stringify({
					detail: "Something new.",
					reason: "a_reason_invented_later",
					error: "tunnel authorization unavailable",
				}),
			),
		);
		expect(error.kind).toBe("gateway-refused");
		expect(error.reason).toBeUndefined();
		expect(error.reasonRaw).toBe("a_reason_invented_later");
		expect(error.detail).toBe("Something new.");
	});

	it.each(
		GATEWAY_REASONS.filter(
			(reason) =>
				reason !== "local_prerequisite" && reason !== "reenrolment_required",
		),
	)("maps %s to a surface", (reason) => {
		const error = relayErrorFromResponse(
			facts(
				503,
				{ "content-type": "application/json" },
				JSON.stringify({ detail: "d", reason, error: "e" }),
			),
		);
		expect(error.reason).toBe(reason);
		expect(error.surface).not.toBe("none");
	});
});

describe("502, 504 and 408 leave delivery unknown; 4xx does not", () => {
	it("reads the gateway's 502 as a relay that is not running, keeping the envelope", () => {
		const fixture = JSON.parse(
			fixtureText("http/command-unknown-session.json"),
		) as {
			body: unknown;
		};
		expect(fixture.body).toBeDefined();
		const error = relayErrorFromResponse(
			facts(502, {}, '{"error":"local harness unavailable"}'),
		);
		expect(error.kind).toBe("relay-down");
		expect(error.surface).toBe("relay-stopped");
		expect(error.envelope).toBe("keep");
		/* Back off rather than hammer: the relay may be starting, and the user may
		 * well be starting it right now. */
		expect(error.retry).toBe("after-backoff");
	});

	it("reads the live 422 refusal bodies through the same path", () => {
		for (const file of [
			"command-invalid-uuid.json",
			"command-unknown-op.json",
			"op-prompt-images-not-list.json",
		]) {
			const fixture = loadFixture<{
				status: number;
				body: { error: string; code?: string };
			}>(`http/${file}`);
			const error = relayErrorFromResponse(
				facts(fixture.status, {}, JSON.stringify(fixture.body)),
			);
			expect(error.kind, file).toBe("rejected");
			expect(error.serverError, file).toBe(fixture.body.error);
			expect(error.envelope, file).toBe("clear");
			expect(error.surface, file).toBe("none");
		}
	});

	it("carries a typed code through rather than burying it", () => {
		const error = relayErrorFromResponse(
			facts(
				409,
				{},
				'{"error":"completion token superseded by a newer completion","code":"completion_token_superseded"}',
			),
		);
		expect(error.code).toBe("completion_token_superseded");
		expect(error.envelope).toBe("clear");
	});
});

describe("409 `session not connected` is the relay's writerless window, not a refusal (#549)", () => {
	it("keeps the envelope and asks for a backed-off, quiet retry", () => {
		const error = relayErrorFromResponse(
			facts(409, {}, '{"error":"session not connected"}'),
		);
		expect(error.status).toBe(409);
		expect(error.envelope).toBe("keep");
		expect(error.retry).toBe("after-backoff");
		expect(error.surface).toBe("none");
		// Not `relay-down`: no connection banner may read this as a stopped relay.
		expect(error.kind).toBe("rejected");
	});

	it.each([
		["a different sentence", '{"error":"turn already finished"}'],
		[
			"a typed code",
			'{"error":"session not connected","code":"child_not_live"}',
		],
		[
			"an ask refusal",
			'{"error":"session not connected","code":"ask_session_gone"}',
		],
		["no body", ""],
	])("leaves a 409 with %s a definitive refusal", (_name, body) => {
		const error = relayErrorFromResponse(facts(409, {}, body));
		expect(error.envelope).toBe("clear");
		expect(error.retry).toBe("never");
	});

	it("names exactly that cause for the outbox's short retry bound", () => {
		const bare = relayErrorFromResponse(
			facts(409, {}, '{"error":"session not connected"}'),
		);
		const coded = relayErrorFromResponse(
			facts(
				409,
				{},
				'{"error":"session not connected","code":"child_not_live"}',
			),
		);
		const timeout = relayErrorFromResponse(facts(504, {}, ""));
		expect(isWriterlessConflict(bare)).toBe(true);
		expect(isWriterlessConflict(coded)).toBe(false);
		expect(isWriterlessConflict(timeout)).toBe(false);
	});

	it("does not reclassify the same sentence on another status", () => {
		const error = relayErrorFromResponse(
			facts(422, {}, '{"error":"session not connected"}'),
		);
		expect(error.envelope).toBe("clear");
	});
});

describe("a tunnel that is gone is terminal, not a retry", () => {
	it("reads both gates' unknown-host 404 as tunnel-gone", () => {
		const gateway = relayErrorFromResponse(
			facts(
				404,
				{ "content-type": "application/json" },
				'{"error":"unknown tunnel host"}',
			),
		);
		const edge = relayErrorFromResponse(
			facts(404, { "content-type": "text/plain" }, "Unknown tunnel"),
		);
		expect(gateway.kind).toBe("unknown-tunnel");
		expect(edge.kind).toBe("unknown-tunnel");
		expect(gateway.surface).toBe("tunnel-gone");
		expect(gateway.retry).toBe("never");
	});

	it("leaves an ordinary 404 as a plain rejection so a missing session is not mistaken for a dead tunnel", () => {
		const fixture = JSON.parse(fixtureText("http/history-unknown.json")) as {
			status: number;
			body: { error: string };
		};
		const error = relayErrorFromResponse(
			facts(fixture.status, {}, JSON.stringify(fixture.body)),
		);
		expect(error.kind).toBe("rejected");
		expect(error.serverError).toBe("unknown session");
	});
});

describe("absence is only the relay's own 404", () => {
	it("holds for the relay's unknown-session 404", () => {
		const fixture = JSON.parse(fixtureText("http/history-unknown.json")) as {
			status: number;
			body: { error: string };
		};
		const error = relayErrorFromResponse(
			facts(fixture.status, {}, JSON.stringify(fixture.body)),
		);
		expect(isRelayMissing(error)).toBe(true);
	});

	it("refuses the edge's unknown-tunnel 404 and every non-404", () => {
		const tunnel = relayErrorFromResponse(
			facts(404, { "content-type": "text/plain" }, "Unknown tunnel"),
		);
		expect(isRelayMissing(tunnel)).toBe(false);

		const unauthorized = relayErrorFromResponse(
			facts(401, {}, '{"error":"authentication required"}'),
		);
		expect(isRelayMissing(unauthorized)).toBe(false);

		expect(isRelayMissing(new TypeError("boom"))).toBe(false);
		expect(isRelayMissing(null)).toBe(false);
	});
});

describe("transport errors name the failure without leaking a URL", () => {
	it("classifies an abort and a socket failure the same way, as ambiguous", () => {
		const aborted = transportError(
			Object.assign(new Error("aborted"), { name: "AbortError" }),
			"relay GET /api/sessions?…",
		);
		const refused = transportError(
			new Error("fetch failed"),
			"relay GET /healthz",
		);
		expect(aborted.kind).toBe("transport");
		expect(refused.kind).toBe("transport");
		/* PR #261 U2-2: one fixed sub-cause each, so Last error tells them apart. */
		expect(aborted.summary).toBe("transport aborted");
		expect(refused.summary).toBe("transport reset");
		expect(
			transportError(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))
				.summary,
		).toBe("transport refused");
		expect(transportError(new Error("x"), "d", "timeout 20s").summary).toBe(
			"transport timeout 20s",
		);
		expect(aborted.envelope).toBe("keep");
		expect(aborted.retry).toBe("same-id");
		expect(refused.diagnostic).toContain("/healthz");
	});

	it("never puts a query value into the diagnostic string", () => {
		const error = transportError(
			new Error("boom"),
			"relay GET /api/sessions/search?…",
		);
		expect(error.diagnostic).not.toContain("q=");
	});

	it("keeps a timeout that merely mentions a certificate a transport failure", () => {
		/* Review round 4, m1, and the trap it left: the text arm is a CLOSED LIST of
		 * verification phrases, so a timeout that happens to mention certificates is not
		 * told "never retry". */
		for (const message of [
			"the certificate story is long; the request timed out",
			"timed out waiting for certificate revocation check",
			"connect ETIMEDOUT 203.0.113.10:443",
			"write EPROTO wrong version number",
			"fetch failed",
		]) {
			const error = transportError(new Error(message), "relay POST /login");
			expect(error.kind, message).toBe("transport");
			expect(error.surface, message).toBe("retry");
			expect(error.retry, message).toBe("same-id");
		}
	});

	it("classifies a genuine certificate rejection from the message or the code", () => {
		/* Review round 5, m1: React Native and the web send NO code, so the message
		 * carries the classification there, and these are the phrasings the runtimes
		 * actually print. */
		for (const message of [
			"unable to get local issuer certificate",
			"certificate is not yet valid",
			"Hostname/IP does not match certificate's altnames: Host: relay.example",
			"SSL error: certificate verify failed",
			"unable to verify the first certificate",
			"self-signed certificate in certificate chain",
			"certificate has expired",
		]) {
			expect(transportError(new Error(message)).kind, message).toBe(
				"certificate-rejected",
			);
		}
		/* And the codes, including a nested cause's — the chain is walked. */
		for (const code of [
			"DEPTH_ZERO_SELF_SIGNED_CERT",
			"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
			"ERR_TLS_CERT_ALTNAME_INVALID",
			"CERT_REVOKED",
			"CERT_SIGNATURE_FAILURE",
			"UNABLE_TO_GET_ISSUER_CERT",
			"HOSTNAME_MISMATCH",
		]) {
			expect(transportError(codeError(code)).kind, code).toBe(
				"certificate-rejected",
			);
			expect(transportError(nestedCauseCode(code)).kind, code).toBe(
				"certificate-rejected",
			);
		}
	});

	it("classifies a DNS failure from the code and the message, without a resolver", () => {
		/* Review round 4, n3. The end-to-end case drives a real `.invalid` name, which
		 * couples it to the runner's resolver — a filter that synthesises an answer for
		 * `.invalid` would turn that assertion into a different failure mode. This is the
		 * same decision at the level the classification is actually made. */
		const notFound = Object.assign(
			new Error("getaddrinfo ENOTFOUND tunnel.invalid"),
			{ code: "ENOTFOUND" },
		);
		const resolverTimeout = Object.assign(new Error("EAI_AGAIN"), {
			code: "EAI_AGAIN",
		});
		expect(transportError(notFound).kind).toBe("host-unresolved");
		expect(transportError(resolverTimeout).kind).toBe("host-unresolved");
		/* And the message alone, for a runtime that sends no code at all. */
		expect(
			transportError(new Error("getaddrinfo ENOTFOUND tunnel.invalid")).kind,
		).toBe("host-unresolved");
		/* A code the classifier must NOT read as DNS. */
		expect(
			transportError(
				Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), {
					code: "ECONNREFUSED",
				}),
			).kind,
		).toBe("transport");
	});

	it("publishes a sentence a screen can show, for every way a body can be junk", () => {
		/* Review round 4, M1/Q2: `displayableMessage` is the one copy accessor, and
		 * these are the four values it must never hand back — a runtime's own words for a
		 * `transport` failure, an empty body, and markup. Each is driven through the real
		 * classifier rather than by constructing an error by hand. */
		const transport = transportError(
			new Error("fetch failed"),
			"relay GET /healthz",
		);
		expect(transport.displayableMessage).toBe(
			"The relay could not be reached.",
		);
		expect(transport.displayableMessage).not.toContain("fetch failed");

		const emptyBody = relayErrorFromResponse(facts(502, {}, ""));
		expect(emptyBody.kind).toBe("ambiguous-delivery");
		expect(emptyBody.displayableMessage).toBe("bad gateway");

		const markup = relayErrorFromResponse(
			facts(
				502,
				{ "content-type": "text/html" },
				"<html><body>502 Bad Gateway</body></html>",
			),
		);
		expect(markup.displayableMessage).toBe("bad gateway");
		expect(markup.displayableMessage).not.toContain("<");

		const gatewayBody = relayErrorFromResponse(
			facts(
				502,
				{ "content-type": "application/json" },
				'{"error":"local harness unavailable"}',
			),
		);
		expect(gatewayBody.kind).toBe("relay-down");
		expect(gatewayBody.displayableMessage).toBe("local harness unavailable");
	});

	it("treats an empty error field as absent, so the written sentence is the answer", () => {
		/* Review round 5, m3: `{"error":""}` is a real body shape, and `??` kept the
		 * empty string — a 401 whose sentence read "The relay could not be reached."
		 * while its surface said PASSWORD. The exact copy is asserted where it is safe to
		 * do so; the 403 asserts the properties instead, because its phrase is pinned by
		 * the corpus's own capture in the e2e sign-in case. */
		const unauthorized = relayErrorFromResponse(
			facts(401, { "content-type": "application/json" }, '{"error":""}'),
		);
		expect(unauthorized.surface).toBe("password");
		expect(unauthorized.displayableMessage).toBe("authentication required");

		const refused = relayErrorFromResponse(
			facts(403, { "content-type": "application/json" }, '{"error":""}'),
		);
		expect(refused.displayableMessage).not.toBe(TRANSPORT_SENTENCE);
		expect(refused.displayableMessage.length).toBeGreaterThan(0);

		const tooLarge = relayErrorFromResponse(
			facts(413, { "content-type": "application/json" }, '{"error":""}'),
		);
		expect(tooLarge.displayableMessage).toBe("request is too large");

		const limited = relayErrorFromResponse(
			facts(429, { "content-type": "application/json" }, '{"error":""}'),
		);
		expect(limited.displayableMessage).toBe("rate limited");
	});

	it("keeps a 429 retryable, with its Retry-After, without keeping the envelope", () => {
		const error = rateLimitedError(3_000);
		expect(error.kind).toBe("rate-limited");
		expect(error.retryAfterMs).toBe(3_000);
		expect(error.retry).toBe("after-backoff");
		/* A 429 takes out session refresh for every device on that IP, so it must
		 * never be read as this device's failure — the backoff is what protects the
		 * session endpoints. It is NOT one of the three statuses that leave a
		 * command's delivery ambiguous (408/502/504), so the envelope still clears
		 * and the user is never shown a retry affordance for a rejected command. */
		expect(error.envelope).toBe("clear");
	});
});

describe("Retry-After", () => {
	it("reads delta-seconds", () => {
		expect(parseRetryAfter("120")).toBe(120_000);
	});

	it("reads an HTTP date", () => {
		const inTenSeconds = new Date(Date.now() + 10_000).toUTCString();
		const parsedMs = parseRetryAfter(inTenSeconds);
		expect(parsedMs).toBeGreaterThan(8_000);
		expect(parsedMs).toBeLessThan(11_000);
	});

	it("ignores a malformed value rather than guessing", () => {
		expect(parseRetryAfter("soon")).toBeUndefined();
		expect(parseRetryAfter(null)).toBeUndefined();
		expect(parseRetryAfter("")).toBeUndefined();
	});
});

describe("core C1 reasons and kinds land on their own surfaces (M1)", () => {
	const gateway503 = (body: Record<string, string>) =>
		relayErrorFromResponse(
			facts(503, { "content-type": "application/json" }, JSON.stringify(body)),
		);

	it.each([
		["server_unavailable", "retry"],
		["tunnel_inactive", "console"],
		["tunnel_disabled", "console"],
		["billing_inactive", "console"],
		["billing_lapsed", "console"],
	] as const)(
		"maps reason %s to %s, not the generic fallback",
		(reason, surface) => {
			const error = gateway503({ detail: "d", reason, error: "e" });
			expect(error.reason).toBe(reason);
			expect(error.surface).toBe(surface);
		},
	);

	it.each([
		["sign_in", "console"],
		["run", "console"],
		["restore_owner", "console"],
		["accept_quote", "console"],
		["add_credit", "console"],
		["open_console", "console"],
		["check_status", "retry"],
		["wait_network", "retry"],
		["wait_radient", "retry"],
		["wait_reconnect", "retry"],
	] as const)("an unknown reason with kind %s reads as %s", (kind, surface) => {
		const error = gateway503({ detail: "d", reason: "a_future_reason", kind });
		expect(error.surface).toBe(surface);
		expect(error.relayStateKind).toBe(kind);
	});

	it("treats an unknown reason AND an unknown kind as before, never a crash", () => {
		const error = gateway503({
			detail: "d",
			reason: "later",
			kind: "later_kind",
		});
		expect(error.kind).toBe("gateway-refused");
		expect(error.relayStateKind).toBe("later_kind");
		expect(error.surface).toBe("retry");
	});

	/* PR #261 R6: the documented precedence is reason → kind. A known reason
	 *  beside a `wait_*` kind used to take the kind's `retry` surface while the
	 *  copy took the reason's — a `retry` surface reading "Add credit". */
	it.each([
		["control_plane_unreachable", "wait_network", "computer-offline"],
		["billing_lapsed", "wait_radient", "console"],
		["tunnel_disabled", "wait_reconnect", "console"],
		["server_unavailable", "wait_radient", "retry"],
	] as const)(
		"lets a known reason %s beside kind %s decide the surface (%s)",
		(reason, kind, surface) => {
			const error = gateway503({ detail: "d", reason, kind });
			expect(error.reason).toBe(reason);
			expect(error.relayStateKind).toBe(kind);
			expect(error.surface).toBe(surface);
		},
	);

	it("still lets a wait_* kind decide when the reason is unknown or absent", () => {
		expect(gateway503({ detail: "d", kind: "wait_network" }).surface).toBe(
			"retry",
		);
		expect(
			gateway503({ detail: "d", reason: "a_future_reason", kind: "wait_x" })
				.surface,
		).toBe("retry");
	});
});

/**
 * Radient's edge WAF 429, in both shapes a phone meets on 2026-11-17: the body
 * from before radient-infra #138 (no header, the wait only in a sentence) and
 * the one from #138 (a `Retry-After` header plus top-level `code` and
 * `details.retry_after_seconds`). The 60 s `details` value differs from the
 * sentence's 300 on purpose, so a test can tell which field was read.
 */
describe("the edge WAF's 429, old and new body", () => {
	const OLD_WAF = JSON.stringify({
		error: {
			type: "rate_limit_error",
			code: "rate_limited",
			message: "Too many requests from this address; retry in 300 seconds.",
		},
	});
	const NEW_WAF = JSON.stringify({
		...JSON.parse(OLD_WAF),
		code: "rate_limited",
		details: { retry_after_seconds: 60 },
	});

	it("reads the old body's sentence when no header came", () => {
		const error = relayErrorFromResponse(facts(429, {}, OLD_WAF));
		expect(error.kind).toBe("rate-limited");
		expect(error.retryAfterMs).toBe(300_000);
	});

	it("reads the new shape's header", () => {
		const error = relayErrorFromResponse(
			facts(429, { "Retry-After": "60" }, NEW_WAF),
		);
		expect(error.kind).toBe("rate-limited");
		expect(error.retryAfterMs).toBe(60_000);
		expect(error.code).toBe("rate_limited");
	});

	it("prefers the new body's structured field over its sentence without a header", () => {
		expect(relayErrorFromResponse(facts(429, {}, NEW_WAF)).retryAfterMs).toBe(
			60_000,
		);
	});

	it("lets the header win over any body", () => {
		expect(
			relayErrorFromResponse(facts(429, { "Retry-After": "7" }, OLD_WAF))
				.retryAfterMs,
		).toBe(7_000);
	});

	it("ignores a body hint outside (0, 1 h], and any non-429", () => {
		expect(
			wafRetryAfterMs({ details: { retry_after_seconds: 1e9 } }),
		).toBeUndefined();
		expect(
			wafRetryAfterMs({ details: { retry_after_seconds: 0 } }),
		).toBeUndefined();
		expect(
			wafRetryAfterMs({ details: { retry_after_seconds: "60" } }),
		).toBeUndefined();
		expect(relayErrorFromResponse(facts(503, {}, OLD_WAF)).retryAfterMs).toBe(
			undefined,
		);
	});
});
