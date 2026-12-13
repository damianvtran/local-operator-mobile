/**
 * The own-tunnel verdicts: what a failure IS, and the sentence a reader gets.
 *
 * Split from `tunnel-test.ts` for this repo's own reason (`vitest.config.ts`):
 * units run in Node, so anything a test touches must not import `react-native` —
 * and the runner needs `@/connection`, which does. The taxonomy is the part worth
 * asserting, and it is free of both.
 *
 * **The sentences are the taxonomy's, not status codes.** `src/relay/errors.ts`
 * decides which KIND a failure is; this module turns that kind into something a
 * reader can act on, exactly as `refusal.ts` does for the surfaces. Nobody is told
 * "HTTP 503".
 *
 * **Catalogue sentences (M3 S2b-1).** Each sentence is one catalogue message,
 * including the two-part offline sentences: the ". " that joined a relay's detail
 * to the remedy is English punctuation, so the whole sentence is the translator's.
 * The loopback address, the URL scheme and the `lop` command are values, passed
 * as `{address}`/`{scheme}`/`{command}`, never copy. Server text (`detail`,
 * `refused.detail`) passes through untranslated.
 *
 * **Refused addresses (M3 S2b-2b).** The validator in `src/connection/profile.ts`
 * returns a `RouteInvalidCode`, not English, and `routeInvalidSentence` below is
 * the one place a code becomes copy — for the `invalid` verdict and for the
 * connect path in `connection-provider.tsx` alike.
 */

/** The loopback address and port the relay serves; a value, never copy. */
const RELAY_LOOPBACK = "127.0.0.1:4098";

/* Type-only: `@/connection` (the barrel) imports `react-native`, which this
 *  Node-tested module must not load; the import is erased at build time. */
import type { RouteInvalidCode } from "@/connection/profile";
import { t } from "@/i18n";
import type { SentencePlatform } from "@/lib/platform";
import { RelayError } from "@/relay";

/** How long a test may take before the app calls it a timeout — exported so the
 *  sentence and the budget cannot drift apart. */
export const TUNNEL_TEST_TIMEOUT_MS = 8_000;

export type TunnelTestVerdict =
	/** The URL and password work; the relay answered with a session count. */
	| { kind: "ok"; sessions: number }
	/** The address the reader typed is not usable, before any request. */
	| { kind: "invalid"; code: RouteInvalidCode }
	| { kind: "password" }
	/** 403: something in front of the relay refused the request. */
	| { kind: "forbidden"; detail: string | null }
	/** 503 / 502: the tunnel exists but nothing is answering behind it. */
	/** `command` is the CLI command that diagnoses it, never translated; the
	 *  sentence around it is the catalogue's ("On that computer: {command}"). */
	| { kind: "offline"; detail: string | null; command: string }
	/** The certificate was rejected: a self-signed provider edge, or a certificate
	 *  that does not cover this hostname. */
	| { kind: "tls"; detail: string | null }
	/** The host NAME could not be resolved — a typo, or a tunnel that no longer
	 *  publishes it. Distinct from `unreachable` on purpose: the reader fixes these
	 *  in two different places (the address vs the tunnel), and a single "could not
	 *  reach it" would send them to the wrong one. */
	| { kind: "host"; detail: string | null }
	/** The name resolved and nothing answered: refused, no route, dead tunnel. */
	| { kind: "unreachable"; detail: string | null }
	/** The address did not answer in time. */
	| { kind: "timeout" }
	/** A PRIVATE-network address did not answer: either the computer is not
	 *  reachable there, or the OS is holding the app's local-network access —
	 *  iOS's one-time permission, or Android 17's blocked-by-default grant. The
	 *  two causes are indistinguishable from the failure itself: neither platform
	 *  reports its gate's state to the app, and neither denial carries a documented
	 *  signature (TN3179 only describes the Network framework's `localNetworkDenied`
	 *  state, which a `fetch` does not surface). So the sentence names the
	 *  machine-side checks first and the permission as a POSSIBILITY after them,
	 *  never as the diagnosed cause — a denial that renders as a generic "couldn't
	 *  connect" is the defect this kind exists to prevent, and a confident
	 *  misdiagnosis would be the defect it must not introduce. Produced
	 *  only when the caller says the tested address is a private literal (see
	 *  `isPrivateAddress`); the device procedure in ADR 0002 §7 S10 measures what
	 *  a real denial looks like, so a future revision can match a signature if one
	 *  exists. */
	| { kind: "local-network" }
	/** Anything else, with the relay's own words when it gave them. */
	| { kind: "refused"; detail: string | null };

export interface TunnelTestResult {
	verdict: TunnelTestVerdict;
	/** The validated route, present whenever the address itself was usable — so a
	 *  caller can save exactly what it tested. Typed structurally rather than by
	 *  importing `@/connection`, which would drag `react-native` into this module's
	 *  import graph and out of the unit tests. */
	route: { mode: "custom"; baseUrl: string; allowInsecure: boolean } | null;
	/** The password that was tested, so a caller never re-reads it from state that
	 *  may have changed while the request was in flight. */
	password: string;
}

/**
 * The transport-level failures, as the platform spells them.
 *
 * This is message inspection because there is nothing else to inspect: a `fetch`
 * that never reaches the server rejects with a `TypeError` whose only detail is
 * the message, and the platform owns the wording. The list is deliberately SHORT —
 * a pattern that is wrong sends the reader to fix the wrong thing, so the default
 * is "we could not reach it" rather than a confident guess.
 */
const TLS_PATTERN = /certificate|ssl|tls|self.signed|unable to verify/i;
const DNS_PATTERN =
	/getaddrinfo|enotfound|nodename nor servname|name or service not known|hostname could not be found|no address associated/i;
const TIMEOUT_PATTERN = /timeout|timed out|aborted/i;

/** The kind of a thrown non-relay error, from its message alone. Ordered:
 *  certificate, then host name, then timeout, then the honest default. */
export function transportKind(
	error: unknown,
): "tls" | "host" | "unreachable" | "timeout" {
	const message =
		error instanceof Error ? `${error.name}: ${error.message}` : String(error);
	if (TLS_PATTERN.test(message)) return "tls";
	if (DNS_PATTERN.test(message)) return "host";
	if (TIMEOUT_PATTERN.test(message)) return "timeout";
	return "unreachable";
}

/** The catalogue key for each refused-address code. Exhaustive over the union, so
 *  a code added to `profile.ts` breaks this file's types until it has copy rather
 *  than rendering `undefined`; exported so a test can prove every key exists. */
export const ROUTE_INVALID_KEY = {
	empty: "mobile.computers.route_invalid.empty",
	"reserved-host": "mobile.test_workspace.reserved",
	"not-address": "mobile.computers.route_invalid.not_address",
	scheme: "mobile.computers.route_invalid.scheme",
	credentials: "mobile.computers.route_invalid.credentials",
	query: "mobile.computers.route_invalid.query",
	"http-public": "mobile.computers.route_invalid.http_public",
	"insecure-off": "mobile.computers.route_invalid.insecure_off",
	"not-radient": "mobile.computers.route_invalid.not_radient",
	"no-tunnel-id": "mobile.computers.route_invalid.no_tunnel_id",
} as const satisfies Record<RouteInvalidCode, string>;

/** The URL schemes and the example private host the refusals name: values the
 *  reader types or reads off a screen, never copy, so they are passed in rather
 *  than written into each translation. */
const HTTPS = "https://";
const HTTP = "http://";
const PRIVATE_HOST_EXAMPLE = "192.168.x.x";

/** The sentence a reader gets for a refused address, in the active locale. A
 *  switch rather than one `t(key, values)` call because `t` is typed per key: a
 *  key with placeholders must be handed exactly its own, and one without any
 *  takes none. */
export function routeInvalidSentence(code: RouteInvalidCode): string {
	switch (code) {
		case "not-address":
		case "scheme":
			return t(ROUTE_INVALID_KEY[code], { scheme: HTTPS });
		case "http-public":
			return t(ROUTE_INVALID_KEY[code], {
				insecure: HTTP,
				scheme: HTTPS,
				example: PRIVATE_HOST_EXAMPLE,
			});
		default:
			return t(ROUTE_INVALID_KEY[code]);
	}
}

/** Whether `verdictSentence` OPENS with server text: the offline sentence with a
 *  relay detail is `{detail}`-initial in every locale (ur: `{detail}۔ اس کمپیوٹر
 *  پر چلائیں: {command}`), and that detail is usually Latin. On an RTL page the
 *  render site must then state the page's direction (`useComposedDir`), or
 *  `dir="auto"` lays the whole line out LTR. A predicate about the sentence's
 *  shape, not a direction: the direction is the surface's fact, so the render
 *  site applies it (`src/ui/direction.tsx`). Every other verdict either opens
 *  with catalogue prose (`invalid` too, since M3 S2b-2b) or IS server text,
 *  which must keep its own inferred base — hence no blanket spread. */
export const verdictOpensWithDetail = (verdict: TunnelTestVerdict): boolean =>
	verdict.kind === "offline" && Boolean(verdict.detail);

/** The one-line sentence beside each verdict, in the app's voice: no status code,
 *  no apology, and a remedy where one exists. `platform` is required rather than
 *  defaulted: a wrong Settings path is worse than no Settings path, so every
 *  caller has to say which platform it is rendering for. */
export function verdictSentence(
	verdict: TunnelTestVerdict,
	platform: SentencePlatform,
	/** The label of the test button ACTUALLY shown beside this verdict, which the
	 *  local-network sentences name as the control to tap. Defaults to the "Test
	 *  the connection" button of the own-tunnel screen and the Settings edit form;
	 *  the Settings saved card passes its own "Test again", or the sentence would
	 *  point at a button the reader cannot see (#254 deferred finding). */
	action: string = t("mobile.computers.own_tunnel.test"),
): string {
	switch (verdict.kind) {
		case "ok":
			return t("mobile.computers.own_tunnel.verdict_sessions", {
				sessions: verdict.sessions,
			});
		case "invalid":
			return routeInvalidSentence(verdict.code);
		case "password":
			return t("mobile.computers.own_tunnel.verdict_password");
		case "forbidden":
			return t("mobile.computers.own_tunnel.verdict_forbidden", {
				address: RELAY_LOOPBACK,
			});
		case "offline":
			/* Two sentences, so two separators: the relay's own line ends without
			 *  punctuation and used to run straight into the remedy
			 *  ("Tunnel temporarily unavailable On that computer: lop mobile status").
			 *  The separator now lives in the message, where a locale can change it. */
			return verdict.detail
				? t("mobile.computers.own_tunnel.verdict_offline_detail", {
						detail: verdict.detail,
						command: verdict.command,
					})
				: t("mobile.computers.own_tunnel.verdict_offline", {
						command: verdict.command,
					});
		case "tls":
			return t("mobile.computers.own_tunnel.verdict_tls", {
				scheme: "https://",
			});
		case "host":
			return t("mobile.computers.own_tunnel.verdict_host");
		case "unreachable":
			return t("mobile.computers.own_tunnel.verdict_unreachable");
		case "timeout":
			return t("mobile.computers.own_tunnel.verdict_timeout", {
				seconds: Math.round(TUNNEL_TEST_TIMEOUT_MS / 1000),
			});
		case "local-network":
			/* The machine-side check leads; the OS gate follows as a possibility,
			 *  never as the diagnosed cause (see the kind's comment above). The retry is
			 *  load-bearing, not politeness: the first connect can be refused while
			 *  the iOS alert is still on screen (TN3179: the system "may deny the
			 *  operation immediately, before the user has responded to the alert"),
			 *  so granting changes nothing until the test runs again — and the sentence
			 *  names that control by its real label, "Test the connection", because
			 *  "test again" pointed at a button labelled otherwise. */
			if (platform === "ios") {
				/* Apple's own path, from TN3179 ("Settings > Privacy & Security >
				 *  Local Network"); the OS adds the app to that list after an
				 *  attempt. The permission stays a POSSIBILITY: whether a denial is
				 *  even distinguishable from an unreachable computer is what S10
				 *  measures, so the copy must not assert it (see the kind above). */
				return t("mobile.computers.own_tunnel.verdict_local_network_ios", {
					action,
				});
			}
			/* Android carries the machine-side half only while the build targets 36:
			 *  local network is open there (legacy apps receive an implicit grant)
			 *  and `ACCESS_LOCAL_NETWORK` is declared but deliberately never requested
			 *  until the targetSdk-37 bump, so a Settings path would name a gate this
			 *  build cannot have. The permission half lands WITH that bump, where
			 *  Google's own path names the group: "Settings > Apps > [App Name] >
			 *  Permissions > Nearby devices". Web keeps this same sentence: a browser
			 *  has no such permission to grant. */
			/* `{action}` is the button's own key, so the sentence names the control by
			 *  the label it carries in every locale. */
			return t("mobile.computers.own_tunnel.verdict_local_network", {
				action,
			});
		case "refused":
			return verdict.detail ?? t("mobile.computers.own_tunnel.verdict_refused");
	}
}

/** Maps a `RelayError` (or a transport failure) onto a verdict. Pure. */
export function classify(
	error: unknown,
	/** What the caller knows about the tested address: a private LITERAL address
	 *  changes what a connect that never completed most likely MEANS, and the
	 *  verdict says so (`local-network`). Omitted, the classification is the
	 *  failure's own. A name never promotes — see `isPrivateAddress`. */
	options: { privateAddress?: boolean } = {},
): TunnelTestVerdict {
	const verdict = verdictForError(error);
	/* `unreachable` and `timeout` only. A rejected certificate stays `tls` even on
	 *  a private address — retrying cannot fix it, and the local-network permission
	 *  cannot either, so folding it in would send the reader to the wrong fix. An
	 *  unresolvable NAME stays `host` for the same reason — and a platform that
	 *  hides the DNS reason makes "typo" and "gated host" one shape, so the caller
	 *  passes literals only and a name cannot take this branch by accident. */
	if (
		options.privateAddress === true &&
		(verdict.kind === "unreachable" || verdict.kind === "timeout")
	) {
		return { kind: "local-network" };
	}
	return verdict;
}

/** The verdict a failure earns from itself alone; `classify` applies the route's
 *  context on top, so the route-dependent reading has exactly one home. */
function verdictForError(error: unknown): TunnelTestVerdict {
	if (error instanceof RelayError) {
		/* Every `detail` below is `displayableMessage`, never `summary`: the summary is
		 *  the ONE loggable line (`"<kind> <status> <reason>"`) and it is what two of
		 *  these verdicts RENDER — so a reader was shown "computer-offline 503 Tunnel
		 *  temporarily unavailable". The relay layer's own accessor is the copy a screen
		 *  may show, and the taxonomy already forbids a status code in reader copy. */
		const detail = error.displayableMessage;
		switch (error.kind) {
			case "certificate-rejected":
				return { kind: "tls", detail };
			case "host-unresolved":
				return { kind: "host", detail };
			case "relay-unauthorized":
			case "radiant-login-required":
				return { kind: "password" };
			case "origin-refused":
				return { kind: "forbidden", detail };
			case "computer-offline":
			case "gateway-refused":
			case "relay-down":
				return {
					kind: "offline",
					detail,
					command: "lop mobile status",
				};
			case "unknown-tunnel":
				return { kind: "unreachable", detail };
			case "transport":
				/* A transport RelayError wraps a rejected fetch, and its `cause` is
				 *  where the platform's wording lives — the only thing separating a
				 *  rejected certificate from an unresolvable name from a socket that
				 *  never answered. */
				return fromTransport(error.cause ?? error, detail);
			default:
				return { kind: "refused", detail };
		}
	}
	return fromTransport(error, null);
}

/** One place turns a transport-level failure into a reader-visible outcome. */
function fromTransport(
	error: unknown,
	detail: string | null,
): TunnelTestVerdict {
	switch (transportKind(error)) {
		case "tls":
			return { kind: "tls", detail };
		case "host":
			return { kind: "host", detail };
		case "timeout":
			return { kind: "timeout" };
		default:
			return { kind: "unreachable", detail };
	}
}
