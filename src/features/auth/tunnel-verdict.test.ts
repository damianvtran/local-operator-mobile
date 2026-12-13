import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RouteInvalidCode } from "@/connection/profile";
import {
	classify,
	ROUTE_INVALID_KEY,
	routeInvalidSentence,
	TUNNEL_TEST_TIMEOUT_MS,
	type TunnelTestVerdict,
	transportKind,
	verdictSentence,
} from "@/features/auth/tunnel-verdict";
import computers from "@/i18n/catalogues/en/mobile.computers.json";
import workspace from "@/i18n/catalogues/en/mobile.test_workspace.json";
import type { SentencePlatform } from "@/lib/platform";
import { RelayError } from "@/relay";

/** The Settings saved card's verdict call, carrying its own "Test again" label. */
const SAVED_CARD_SENTENCE =
	/verdictSentence\(\s*verdict,\s*sentencePlatform\(\),\s*t\("mobile\.settings\.own_tunnel\.test_again"\),?\s*\)/;
/** The Settings edit form's verdict call, on the default "Test the connection". */
const EDIT_FORM_SENTENCE = /verdictSentence\(verdict, sentencePlatform\(\)\)/;

/**
 * The own-tunnel verdict taxonomy.
 *
 * This is the logic the feature is made of: a self-hosted tunnel fails in ways
 * that look identical from a phone, each with a different fix, and every one of
 * them is decided HERE rather than in a screen. The runner that feeds it
 * (`tunnel-test.ts`) is proven outside-in against the mock relay, because it needs
 * `@/connection` and cannot be imported by a Node test.
 */

/** Where a sentence could name a Settings path, so the wording for each is held to
 *  the same rules, not just the one the tests happen to run on. */
const PLATFORMS: SentencePlatform[] = ["ios", "android", "web"];

const transport = (message: string) => {
	// The shape the relay layer produces when `fetch` itself rejects: a
	// `transport` RelayError whose cause carries the platform's own wording.
	const cause = new TypeError(message);
	return new RelayError("transport", `could not reach it: ${message}`, {
		detail: message,
		cause,
	});
};

describe("transportKind", () => {
	it("recognises a certificate problem, because that is a different fix", () => {
		// A self-signed edge is the common owned-tunnel failure, and "unreachable"
		// would send the reader to check DNS instead of the certificate.
		for (const message of [
			"unable to verify the first certificate",
			"SSL certificate problem: self signed certificate",
			"TLS handshake failed",
		]) {
			expect(transportKind(new TypeError(message))).toBe("tls");
		}
	});

	it("recognises a timeout", () => {
		expect(transportKind(new Error("tunnel test timeout"))).toBe("timeout");
		expect(transportKind(new Error("The operation was aborted"))).toBe(
			"timeout",
		);
	});

	it("names an unresolvable host as its own outcome, not as unreachable", () => {
		// The review's rule: a host that does not resolve gets its own sentence,
		// because the reader fixes it in the address, not in the tunnel.
		for (const message of [
			"getaddrinfo ENOTFOUND nope.invalid",
			"nodename nor servname provided, or not known",
			"Name or service not known",
		]) {
			expect(transportKind(new TypeError(message))).toBe("host");
		}
	});

	it("defaults to unreachable rather than guessing", () => {
		// A wrong specific pattern sends someone to fix the wrong thing: a socket that
		// refused the connection stayed unreachable, because the NAME was fine.
		expect(transportKind(new TypeError("Network request failed"))).toBe(
			"unreachable",
		);
		expect(
			transportKind(new TypeError("connect ECONNREFUSED 127.0.0.1:4098")),
		).toBe("unreachable");
	});
});

describe("classify", () => {
	it("maps the relay's own kinds onto the six reader-visible outcomes", () => {
		const cases: Array<[RelayError, TunnelTestVerdict["kind"]]> = [
			[
				new RelayError("relay-unauthorized", "authentication required"),
				"password",
			],
			[new RelayError("radiant-login-required", "sign in again"), "password"],
			[new RelayError("origin-refused", "cross-origin refused"), "forbidden"],
			[
				new RelayError("computer-offline", "Tunnel temporarily unavailable"),
				"offline",
			],
			[new RelayError("relay-down", "relay is not answering"), "offline"],
			[new RelayError("unknown-tunnel", "unknown tunnel host"), "unreachable"],
			[new RelayError("too-large", "too large"), "refused"],
		];
		for (const [error, kind] of cases) {
			expect(classify(error).kind).toBe(kind);
		}
	});

	it("gives an offline verdict the command that fixes it", () => {
		// The remedy is the difference between a diagnosis and an action, and the
		// command is the CLI's own (`lop mobile status`).
		const verdict = classify(new RelayError("computer-offline", "unavailable"));
		expect(verdict).toMatchObject({
			kind: "offline",
			command: "lop mobile status",
		});
	});

	it("reads a rejected fetch's cause, not just its wrapper", () => {
		expect(
			classify(transport("self signed certificate in certificate chain")).kind,
		).toBe("tls");
		expect(classify(transport("Network request failed")).kind).toBe(
			"unreachable",
		);
	});

	it("treats a bare thrown value the way a failed fetch arrives", () => {
		expect(classify(new Error("getaddrinfo ENOTFOUND x")).kind).toBe("host");
	});

	it("splits the two outcomes the protocol layer now distinguishes", () => {
		// `certificate-rejected` and `host-unresolved` arrive as kinds PR #7's
		// remediation added. They are read by name here (this branch's union predates
		// them), and they must land on DIFFERENT verdicts.
		const certificate = new RelayError(
			"certificate-rejected" as never,
			"the certificate was rejected",
		);
		const host = new RelayError(
			"host-unresolved" as never,
			"the host name could not be found",
		);
		expect(classify(certificate).kind).toBe("tls");
		expect(classify(host).kind).toBe("host");
		expect(verdictSentence(classify(certificate), "ios")).not.toBe(
			verdictSentence(classify(host), "ios"),
		);
	});
});

describe("verdictSentence", () => {
	it("counts the sessions it can actually see", () => {
		expect(verdictSentence({ kind: "ok", sessions: 1 }, "ios")).toContain(
			"1 session",
		);
		expect(verdictSentence({ kind: "ok", sessions: 4 }, "ios")).toContain(
			"4 sessions",
		);
	});

	it("never shows a status code", () => {
		// The operator's rule for this screen, and the flows' rule for every refusal
		// surface: a reader is told what happened and what to change. A three-digit
		// code appearing here means somebody pasted a raw error instead of writing
		// the sentence.
		const verdicts: TunnelTestVerdict[] = [
			{ kind: "ok", sessions: 2 },
			{ kind: "invalid", code: "empty" },
			{ kind: "password" },
			{ kind: "forbidden", detail: "The edge refused a cross-origin request." },
			{
				kind: "offline",
				detail: "Tunnel temporarily unavailable",
				command: "lop mobile status",
			},
			{ kind: "tls", detail: "unable to verify the first certificate" },
			{ kind: "host", detail: "ENOTFOUND" },
			{ kind: "unreachable", detail: null },
			{ kind: "timeout" },
			{ kind: "local-network" },
			{ kind: "refused", detail: null },
		];
		for (const platform of PLATFORMS) {
			for (const verdict of verdicts) {
				// Addresses and ports legitimately contain three digits, so they are
				// stripped before the check: what must never appear is a bare status code.
				const prose = verdictSentence(verdict, platform)
					.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "ADDRESS")
					.replace(/:\d+/g, ":PORT");
				expect(prose).not.toMatch(/\b[1-5]\d{2}\b/);
				expect(prose).not.toMatch(/\bHTTP\b/);
			}
		}
	});

	it("says what to change for the failures that need a change", () => {
		// A 403 and a certificate failure are the two a reader can act on, so the
		// sentence has to name the change rather than only the symptom.
		expect(verdictSentence({ kind: "forbidden", detail: null }, "ios")).toMatch(
			/allow the app through/i,
		);
		expect(verdictSentence({ kind: "tls", detail: null }, "ios")).toMatch(
			/certificate/i,
		);
		expect(verdictSentence({ kind: "host", detail: null }, "ios")).toMatch(
			/host name could not be found/i,
		);
		expect(
			verdictSentence(
				{
					kind: "offline",
					detail: null,
					command: "lop mobile status",
				},
				"ios",
			),
		).toMatch(/lop mobile status/);
	});
});

describe("the local-network verdict", () => {
	const unreachable = () => transport("Network request failed");

	it("is produced for a private address only, and only for the outcomes the OS gate can mimic", () => {
		// The seam's caller passes true only for literal addresses
		// (`isPrivateAddress`); a name never reaches this branch.
		expect(classify(unreachable(), { privateAddress: true })).toEqual({
			kind: "local-network",
		});
		// Without the route context the same failure keeps its own reading; the
		// verdict is a property of (failure, address), not of the failure.
		expect(classify(unreachable()).kind).toBe("unreachable");
		expect(
			classify(new Error("The operation was aborted"), { privateAddress: true })
				.kind,
		).toBe("local-network");
		// A rejected certificate and an unresolvable name keep their verdicts on a
		// private host too: different fixes, and folding them into the permission
		// sentence would send the reader to the wrong one.
		expect(
			classify(transport("self signed certificate in certificate chain"), {
				privateAddress: true,
			}).kind,
		).toBe("tls");
		expect(
			classify(new Error("getaddrinfo ENOTFOUND x"), { privateAddress: true })
				.kind,
		).toBe("host");
	});

	it("states the machine-side check, and the permission as a possibility only where the build can honour it", () => {
		const verdict: TunnelTestVerdict = { kind: "local-network" };
		// The machine-side check is the more common cause on a LAN, so it leads on
		// every platform; the retry names the control by its real label.
		for (const platform of ["ios", "android", "web"] as const) {
			const sentence = verdictSentence(verdict, platform);
			expect(sentence).toContain("awake");
			expect(sentence).toContain("Test the connection");
			// Nothing asserts the permission as the cause — S10 has not run, so the
			// copy may not name it as "the gate" or claim a denial's signature.
			expect(sentence).not.toContain("remaining gate");
			expect(sentence).not.toContain("fails this way");
		}
		const ios = verdictSentence(verdict, "ios");
		expect(ios).toContain("may be the local-network permission");
		expect(ios).toContain("Settings → Privacy & Security → Local Network");
		expect(ios.indexOf("awake")).toBeLessThan(ios.indexOf("Settings"));
		// Android's Settings path lands with the targetSdk-37 bump, where the
		// permission can actually block; on the shipping (36) build a path would
		// name a gate the app cannot have, so the sentence carries no path at all.
		expect(verdictSentence(verdict, "android")).not.toContain("Settings");
		expect(verdictSentence(verdict, "android")).not.toContain("permission");
	});

	it("keeps the machine-only wording free of a phone menu it cannot grant", () => {
		const sentence = verdictSentence({ kind: "local-network" }, "web");
		expect(sentence).not.toContain("Settings");
		expect(sentence).toContain("Test the connection");
		// Android ships this same machine-only half for as long as it targets 36 —
		// the permission half rides with the targetSdk-37 bump.
		expect(verdictSentence({ kind: "local-network" }, "android")).toBe(
			sentence,
		);
		// And it is still not the generic sentence this verdict exists to replace.
		expect(sentence).not.toBe(
			verdictSentence({ kind: "unreachable", detail: null }, "web"),
		);
	});

	/* #254 deferred finding: Settings' saved card shows a "Test again" button, yet
	 *  the local-network sentence always named "Test the connection" — a control
	 *  that is not on that card. The caller now passes the label it shows. */
	it("names the test button the caller actually shows", () => {
		for (const platform of ["ios", "android", "web"] as const) {
			const sentence = verdictSentence(
				{ kind: "local-network" },
				platform,
				"Test again",
			);
			expect(sentence).toContain("Test again");
			expect(sentence).not.toContain("Test the connection");
		}
	});

	it("has the Settings saved card pass its own Test again label", () => {
		const source = readFileSync(
			new URL("../settings/own-tunnel-settings.tsx", import.meta.url),
			"utf8",
		);
		// The saved card is the block before `{editing ?`; its verdict sentence must
		// carry the saved card's button label, and the edit form's must not.
		const [savedCard, editForm] = source.split("{editing ? (");
		expect(savedCard).toMatch(SAVED_CARD_SENTENCE);
		expect(editForm).toMatch(EDIT_FORM_SENTENCE);
	});
});

describe("the rendered sentence, through the real classifier", () => {
	/* The finding this pins (review M1 / QA Q-02): the verdict's `detail` was built
	 *  from `error.summary` — the loggable `"<kind> <status> <reason>"` line — so an
	 *  offline Alert read "computer-offline 503 Tunnel temporarily unavailable On that
	 *  computer: lop mobile status". The hand-built verdicts above could not catch it,
	 *  because they never passed through `classify`. These do. */
	it("gives a refusal the guidance instead, with no kind and no status in it", () => {
		// `forbidden` is the one verdict that does not render the relay's words: its
		// sentence says what is likely in front of the tunnel and what to allow.
		const sentence = verdictSentence(
			classify(new RelayError("origin-refused", "refused", { status: 403 })),
			"ios",
		);
		expect(sentence).toContain("access policy");
		expect(sentence).not.toContain("origin-refused");
		// The sentence names a loopback ADDRESS on purpose, so addresses and ports are
		// stripped before looking for a bare status code — the same normalisation the
		// "never shows a status code" case above uses.
		const prose = sentence
			.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "ADDRESS")
			.replace(/:\d+/g, ":PORT");
		expect(prose).not.toMatch(/\b[1-5]\d{2}\b/);
	});

	it("carries the relay's own words, and neither the kind nor a status code", () => {
		const cases: Array<[RelayError, string]> = [
			[
				new RelayError("computer-offline", "Tunnel temporarily unavailable", {
					status: 503,
				}),
				"Tunnel temporarily unavailable",
			],
			[
				new RelayError("relay-down", "The relay is not answering", {
					status: 502,
				}),
				"The relay is not answering",
			],
			[
				new RelayError("too-large", "That message is too large", {
					status: 413,
				}),
				"That message is too large",
			],
		];
		// `forbidden` carries the taxonomy's own guidance rather than the detail; it is
		// checked separately below, so it is not in the table.
		for (const [error, expected] of cases) {
			const sentence = verdictSentence(classify(error), "ios");
			expect(sentence).toContain(expected);
			expect(sentence).not.toContain(error.kind);
			expect(sentence).not.toMatch(/\b[1-5]\d{2}\b/);
		}
	});
});

/* M3 S2b-2b: the address validator returns codes and this module owns the copy.
 * The table is the only bridge, so it is checked against the en source itself:
 * a key typed into the table but missing from the catalogue would throw at render
 * time on exactly the screen that is telling the reader their address is wrong. */
const UNFILLED_PLACEHOLDER = /[{}]/;

describe("refused-address codes", () => {
	const codes = Object.keys(ROUTE_INVALID_KEY) as RouteInvalidCode[];
	const english: Record<string, string> = { ...computers, ...workspace };

	it("maps every code to a key that exists in the English catalogue", () => {
		expect(codes).toHaveLength(10);
		expect(routeInvalidSentence("reserved-host")).toBe(
			workspace["mobile.test_workspace.reserved"],
		);
		for (const code of codes) {
			expect(english[ROUTE_INVALID_KEY[code]], code).toBeTypeOf("string");
		}
		expect(new Set(Object.values(ROUTE_INVALID_KEY)).size).toBe(codes.length);
	});

	it("renders every code with its values filled, never a placeholder or the key", () => {
		for (const code of codes) {
			const sentence = routeInvalidSentence(code);
			expect(sentence, code).not.toMatch(UNFILLED_PLACEHOLDER);
			expect(sentence, code).not.toContain("mobile.");
		}
		expect(routeInvalidSentence("http-public")).toBe(
			"http:// is only allowed for a private address. Use https://, or a private host such as 192.168.x.x.",
		);
		expect(verdictSentence({ kind: "invalid", code: "empty" }, "ios")).toBe(
			"Enter the address of your relay.",
		);
	});
});

describe("the timeout's translator note", () => {
	/* #257 review N5: the note tells translators the limit ("today N") while the
	 * rendered `{seconds}` comes from TUNNEL_TEST_TIMEOUT_MS; nothing tied them, and
	 * the note said 10 for a while after the constant moved. */
	it("names the same seconds the sentence renders", () => {
		const notes = JSON.parse(
			readFileSync(
				new URL(
					"../../i18n/catalogues/en/mobile.computers.context.json",
					import.meta.url,
				),
				"utf8",
			),
		) as Record<string, { note: string }>;
		const note = notes["mobile.computers.own_tunnel.verdict_timeout"]?.note;
		expect(note).toContain(`today ${TUNNEL_TEST_TIMEOUT_MS / 1000})`);
	});
});
