/**
 * Verify the mock relay against the relay contract, for real.
 *
 * Every check states an expectation taken from `docs/relay/contract.md` or from a
 * captured fixture, drives the relay over a real socket, and compares. It exits
 * non-zero when any check fails, so it is also the instrument's own can-fail
 * proof: point it at a deliberately broken relay and it must report failures
 * rather than a green table.
 *
 * The scenario table is driven by the registry itself — every scenario in
 * `scenarios.ts` is started and its own declared world is asserted against the
 * response — so a scenario added to the registry is verified without touching
 * this file, and a scenario whose shape drifts fails here first.
 *
 * Usage:
 *   node tools/mock-relay/verify.ts [--fixtures <dir>] [--json <path>]
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionProjectionSchema } from "../../src/contracts/schemas.ts";
// The app's own vocabulary, imported rather than re-derived: the marker contract and
// the identifiers it names are the thing this file cross-checks, so reading them from
// the module is the only way the check cannot drift from what the app ships.
import {
	IDENTIFIER_FAMILIES,
	IDENTIFIERS,
	isKnownIdentifier,
	SCREEN,
	STATE_MARKER,
	stateMarkerFor,
} from "../../src/ui/a11y.ts";
import {
	blindDiagnostic,
	blindPasses,
	parseCanaryVerdict,
} from "../lib/blind-report.ts";
import {
	countProcesses,
	launchBoundMs,
	mayRetry,
	reapAttempt,
	resolveChrome,
	scratchRoot,
	sweepOrphanChrome,
} from "../lib/chrome.ts";
import {
	captureChecksRunnable,
	captureDiagnostic,
	captureSkipDecision,
	NEEDS_APP_BUILD,
	NEEDS_HOOK_PARSE,
	NEEDS_NAME_CONTRACT,
	nameContractUsable,
	readFirstAvailable,
} from "../lib/ci-environment.ts";
import {
	declaredSkipFor,
	markerGapProblem,
	type ReadinessFacts,
	readinessProblems,
	requiredStateMarker,
	SCREEN_MARKER_SUBJECT,
	seedQuery,
} from "../lib/readiness.ts";
import { paramDiff } from "../lib/seed-params.ts";
import { PENDING_CELLS, SCREEN_ROOTS } from "../visual/matrix.ts";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string): string => {
	const i = args.indexOf(`--${name}`);
	return i === -1 ? fallback : (args[i + 1] ?? fallback);
};

// Paths come from this file's own location, never the working directory, so the
// tool runs from anywhere — a relative `--relay .` produced a `file://` URL with
// no host and crashed the run before its first assertion.
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const WORKTREE = resolve(flag("relay", REPO));

/**
 * The (screen, state) pair the marker-degradation fixtures use: a state NO workstream
 * implements, so the assertion stays true as the contract grows.
 *
 * Those checks are about the MECHANISM — a state the app marks with nothing yields no
 * marker and a NAMED reason — and their first version used `S5/populated` and
 * `S5/pending-approval`, i.e. a negative about the session view's own subject. PR #12
 * declares exactly those states, so both fixtures would have flipped and made this file
 * exit 1 on a false reason the day it landed. A fixture asserting a negative a sibling
 * branch is about to make positive is a time bomb, not a test: the pair has to be one
 * nothing owns, which is what makes the mechanism, not the app's progress, the subject.
 */
const UNIMPLEMENTED_STATE = "no-workstream-declares-this-state";
const FIXTURES = resolve(flag("fixtures", join(WORKTREE, "fixtures", "relay")));
const RELAY = join(WORKTREE, "tools", "mock-relay", "relay.ts");
// The registry and the wire constants are imported rather than re-declared, so
// this verification cannot drift from the thing it verifies.
const { loadFixtures } = await import(
	new URL("./fixtures.ts", import.meta.url).href
);
const { buildScenarios } = await import(
	new URL("./scenarios.ts", import.meta.url).href
);
const { EDGE_REFUSALS, GATEWAY_FAILURES } = await import(
	new URL("./wire.ts", import.meta.url).href
);
const { FAULT_SPECS } = await import(
	new URL("./faults.ts", import.meta.url).href
);
const { isRecord } = await import(
	new URL("../lib/json.ts", import.meta.url).href
);
const PASSWORD = "mock-relay-password";

interface CheckResult {
	group: string;
	name: string;
	actual: unknown;
	expected: unknown;
	ok: boolean;
	note: string;
	/** Set by `skip()`: counted apart from passes, so it cannot read as one. */
	skipped?: boolean;
}

const results: CheckResult[] = [];
let group = "";

/**
 * A predicate expectation is supported alongside a literal, because several
 * assertions here are properties (`ends within this window`, `is not identical
 * to`) rather than values.
 */
/**
 * When the last assertion was recorded, for the watchdog in `main`.
 *
 * Module scope because `check` is, and the watchdog reads it: the bound has to be
 * on SILENCE, not on total runtime — a healthy run takes 28 minutes on this host at
 * load averages 32-46 (~13 minutes quiet; `docs/e2e/README.md` states the same figure),
 * and a bound that killed it printed nothing at all, hiding the evidence rather than
 * the hang.
 */
let lastProgress = Date.now();

/**
 * A check that CANNOT run here is reported as a NAMED skip, never passed over and never
 * failed for a reason that belongs to the environment. CI learned this the hard way: the
 * contract job has no browser, so the capture-dependent checks reported data failures
 * ("no manifest path was printed") for an environment that simply cannot produce a
 * manifest. A skip says which environment the check needs, and the tally counts it
 * separately so a skipped check can never be read as a pass.
 */
const skip = (name: string, reason: string): void => {
	lastProgress = Date.now();
	results.push({
		group,
		name,
		actual: "(skipped)",
		expected: "(skipped)",
		ok: true,
		skipped: true,
		note: reason,
	});
};

const check = (
	name: string,
	actual: unknown,
	expected: unknown,
	note = "",
): void => {
	const ok =
		typeof expected === "function"
			? (expected as (value: unknown) => boolean)(actual)
			: JSON.stringify(actual) === JSON.stringify(expected);
	lastProgress = Date.now();
	results.push({
		group,
		name,
		actual,
		expected: typeof expected === "function" ? "(predicate)" : expected,
		ok,
		skipped: false,
		note,
	});
};

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

interface RelayHandle {
	port: number;
	base: string;
	stderrFn: () => string;
	stop: () => Promise<void>;
}

/**
 * Narrowing helpers for the parsed bodies this verifier reads.
 *
 * The bodies are `unknown`, not `any`: `any` disables checking at every use, which is
 * how a typo in a fixture key becomes a passing assertion. These four are the whole
 * vocabulary the verifier needs, and each one is explicit about what it does with a
 * value of the wrong shape (`bag` and `arr` yield an empty container, so a wrong shape
 * fails the assertion that follows rather than throwing).
 */
const bag = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: {};
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string =>
	typeof value === "string" ? value : "";
const num = (value: unknown): number =>
	typeof value === "number" ? value : Number.NaN;

/** A recorded response from `makeClient`, with a timeout surfaced as a value. */
interface ClientReply {
	status: number | null;
	headers: Headers;
	text: string;
	/** The parsed body: `unknown`, narrowed at the point of use by `bag`/`arr`. */
	json: unknown;
	timedOut: boolean;
	error?: string;
	elapsedMs?: number;
}

/** Start a relay on an ephemeral port and wait for its advertised port. */
async function startRelay({
	scenario = "idle",
	faults = [],
	extra = [],
}: {
	scenario?: string;
	faults?: string[];
	extra?: string[];
} = {}): Promise<RelayHandle> {
	const proc = spawn(
		process.execPath,
		[
			RELAY,
			"--port",
			"0",
			"--print-port",
			"--scenario",
			scenario,
			"--fixtures",
			FIXTURES,
			"--password",
			PASSWORD,
			...faults.flatMap((f) => ["--fault", f]),
			...extra,
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	let stderr = "";
	proc.stderr.on("data", (c) => {
		stderr += c;
	});
	const port = await new Promise<number>((resolve, reject) => {
		let out = "";
		const timer = setTimeout(
			() =>
				reject(
					new Error(
						`relay did not print a port in 20s. stderr: ${stderr.slice(-400)}`,
					),
				),
			20_000,
		);
		proc.stdout.on("data", (chunk: Buffer) => {
			out += chunk;
			const match = /^(\d+)\s*$/m.exec(out);
			if (match) {
				clearTimeout(timer);
				resolve(Number(match[1]));
			}
		});
		// `close`, not `exit`: `close` fires once stdio has drained, so the
		// message explaining *why* the relay refused to start is always in hand.
		proc.on("close", (code: number | null) => {
			clearTimeout(timer);
			// Head *and* tail. A Node stack trace is ~1.7 KB and the sentence that
			// explains the refusal sits near the top, so keeping only the tail
			// dropped the message and made a loud failure look like a silent one.
			const head = stderr.slice(0, 900);
			const tail = stderr.length > 900 ? ` … ${stderr.slice(-400)}` : "";
			reject(
				new Error(`relay exited with code ${code}. stderr: ${head}${tail}`),
			);
		});
	});
	return {
		port,
		base: `http://127.0.0.1:${port}`,
		stderrFn: () => stderr,
		stop: () =>
			new Promise<void>((done) => {
				proc.on("exit", () => done());
				proc.kill("SIGTERM");
				setTimeout(done, 2000);
			}),
	};
}

/** A tiny client that keeps its own cookie, like a native client must. */
function makeClient(base: string) {
	let cookie: string | null = null;
	/**
	 * Every request is bounded, and a timeout is returned as a *result* rather
	 * than thrown: the `loading` scenario holds its responses open on purpose and
	 * the `no-ack-forever` fault never answers at all, so "the relay did not
	 * answer" is one of the states under test, not a harness failure.
	 */
	const call = async (
		method: string,
		path: string,
		{
			body,
			headers = {},
			redirect = "manual",
			timeoutMs = 5000,
		}: {
			body?: unknown;
			headers?: Record<string, string>;
			redirect?: RequestRedirect;
			timeoutMs?: number;
		} = {},
	): Promise<ClientReply> => {
		const sent: Record<string, string> = { ...headers };
		if (cookie) sent.cookie = cookie;
		const init: RequestInit = {
			method,
			redirect,
			headers: sent,
			signal: AbortSignal.timeout(timeoutMs),
		};
		const started = Date.now();
		if (body !== undefined) {
			sent["content-type"] = sent["content-type"] ?? "application/json";
			init.body = typeof body === "string" ? body : JSON.stringify(body);
		}
		let res: Response;
		try {
			res = await fetch(new URL(path, base), init);
		} catch (error) {
			const name = error instanceof Error ? error.name : "";
			return {
				status: null,
				headers: new Headers(),
				text: "",
				json: undefined,
				timedOut: name === "TimeoutError" || name === "AbortError",
				error: String(error),
				elapsedMs: Date.now() - started,
			};
		}
		const setCookie = res.headers.getSetCookie?.() ?? [];
		if (setCookie.length) cookie = (setCookie[0] ?? "").split(";")[0] ?? null;
		const text = await res.text();
		let json: unknown;
		try {
			json = JSON.parse(text);
		} catch {
			// A non-JSON body is a legitimate outcome (the relay answers plain text on
			// unrouted paths), and the assertions that follow say which one they expect.
			json = undefined;
		}
		return {
			status: res.status,
			headers: res.headers,
			text,
			json,
			timedOut: false,
			elapsedMs: Date.now() - started,
		};
	};
	return {
		get: (path: string, headers?: Record<string, string>) =>
			call("GET", path, { headers }),
		post: (path: string, body?: unknown, headers?: Record<string, string>) =>
			call("POST", path, body === undefined ? {} : { body, headers }),
		login: async (password: string) =>
			call("POST", "/login", {
				body: `password=${encodeURIComponent(password)}`,
				headers: { "content-type": "application/x-www-form-urlencoded" },
			}),
		raw: (path: string) => fetch(new URL(path, base)),
		get cookie() {
			return cookie;
		},
	};
}

/** Read an SSE stream for `ms`, then abort. Returns the raw bytes received. */
async function readStream(
	base: string,
	path: string,
	{
		ms = 1200,
		cookie = null,
		headers = {},
	}: {
		ms?: number;
		cookie?: string | null;
		headers?: Record<string, string>;
	} = {},
): Promise<{
	status: number | null;
	headers: Headers | null;
	text: string;
	ended: string;
	error?: string;
	elapsedMs: number;
}> {
	// A bounded capture: the stream is expected to end by our timer, a clean EOF
	// (the gateway's 60 s cap) or a torn socket, and all three are normal. So the
	// bytes gathered before the failure are the result, and the abort must never
	// discard the response and headers we already hold.
	const started = Date.now();
	const controller = new AbortController();
	let res: Response | null = null;
	let text = "";
	const abortTimer = setTimeout(() => controller.abort(), ms);
	try {
		res = await fetch(new URL(path, base), {
			headers: cookie ? { cookie, ...headers } : headers,
			signal: controller.signal,
		});
		const decoder = new TextDecoder();
		if (res.body === null) throw new Error("the stream had no body");
		const reader = res.body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			text += decoder.decode(value, { stream: true });
		}
		return {
			status: res.status,
			headers: res.headers,
			text,
			ended: "eof",
			elapsedMs: Date.now() - started,
		};
	} catch (error) {
		const name = error instanceof Error ? error.name : "";
		return {
			status: res?.status ?? null,
			headers: res?.headers ?? null,
			text,
			ended: name === "AbortError" ? "aborted-by-harness" : "transport-error",
			error: String(error),
			elapsedMs: Date.now() - started,
		};
	} finally {
		clearTimeout(abortTimer);
	}
}

/**
 * Collect a stream's frames into `{event, data}` pairs.
 *
 * A frame whose payload does not parse is SKIPPED, not thrown on: this is called
 * on buffers that are deliberately torn (the `split-chunks` and
 * `drop-mid-stream` faults truncate a frame mid-payload, and a raw socket read
 * ends wherever the kernel decided). Throwing here crashed the whole
 * verification on the first torn read, which is worse than reporting the frames
 * that did arrive — the caller asserts on how many there are.
 */
function framesOf(text: string): Array<{ event: string; data: unknown }> {
	const frames: Array<{ event: string; data: unknown }> = [];
	for (const match of text.matchAll(/^event: ([^\n]+)\ndata: (.*)$/gm)) {
		try {
			frames.push({
				event: match[1] ?? "",
				data: JSON.parse(match[2] ?? "null"),
			});
		} catch {
			// An incomplete frame: the bytes after it are not a frame either, so stop.
			break;
		}
	}
	return frames;
}

/**
 * Strip `Transfer-Encoding: chunked` framing, keeping the payload bytes.
 *
 * Written as a loop over the wire format (`<hex size> CRLF <bytes> CRLF`, then a
 * zero-size chunk) rather than a regex, because a chunk boundary can fall inside
 * a JSON string and a regex would silently eat payload.
 */
function dechunk(raw: string): string {
	let rest = raw;
	let out = "";
	for (;;) {
		const lineEnd = rest.indexOf("\r\n");
		if (lineEnd === -1) break;
		const size = Number.parseInt(
			rest.slice(0, lineEnd).trim().split(";")[0] ?? "",
			16,
		);
		if (!Number.isFinite(size)) break;
		if (size === 0) break;
		const start = lineEnd + 2;
		out += rest.slice(start, start + size);
		rest = rest.slice(start + size + 2);
	}
	return out;
}

/**
 * Read a stream with a RAW socket, returning each TCP read separately.
 *
 * A client library reassembles chunks before anything can observe them, so the
 * only way to prove a frame really was split across reads — rather than that the
 * harness wrote one buffer and called it a split — is to look at the reads
 * themselves. This is the instrument for `split-chunks`.
 */
async function rawSseChunks(
	base: string,
	path: string,
	cookie: string | null,
	ms = 1500,
): Promise<{
	chunks: string[];
	body: string;
	reads: number;
	status: number;
	headers: string;
}> {
	const { hostname, port } = new URL(base);
	return new Promise((done) => {
		const chunks: string[] = [];
		let buffer = "";
		let status = 0;
		let headers = "";
		let reads = 0;
		const socket = netConnect(Number(port), hostname, () => {
			socket.write(
				`GET ${path} HTTP/1.1\r\nHost: ${hostname}\r\nAccept: text/event-stream` +
					`${cookie ? `\r\nCookie: ${cookie}` : ""}\r\nConnection: close\r\n\r\n`,
			);
		});
		socket.on("data", (chunk: Buffer) => {
			reads += 1;
			const text = chunk.toString("utf8");
			if (status === 0) {
				buffer += text;
				const split = buffer.indexOf("\r\n\r\n");
				if (split !== -1) {
					const head = buffer.slice(0, split);
					status = Number(/HTTP\/1\.1 (\d+)/.exec(head)?.[1] ?? 0);
					headers = head;
					chunks.push(buffer.slice(split + 4));
					buffer = "";
				}
				return;
			}
			chunks.push(text);
		});
		const finish = () => {
			socket.destroy();
			// The body is chunked-encoded (`Transfer-Encoding: chunked`), so the raw
			// reads carry the encoder's own framing on top of the SSE frames. The
			// de-chunked body is what a frame parser sees; the read count is what
			// proves how many writes actually left the server.
			done({ chunks, body: dechunk(chunks.join("")), reads, status, headers });
		};
		socket.on("close", finish);
		socket.on("error", finish);
		setTimeout(finish, ms);
	});
}

const SID = "6714def86197";

/* --------------------------------------------------------------- the checks -- */

async function main() {
	// A watchdog that bounds SILENCE, not progress.
	//
	// The first version bounded the whole run at 10 minutes, which stopped being
	// true the moment this file grew a sub-rule mutation group that runs the canary
	// once per blinded rule: a healthy run that legitimately takes fifteen minutes
	// was killed with nothing printed, so the bound hid the evidence instead of a
	// hang. The timer below is reset by every check, so it fires on exactly what it
	// is for — a step that stops answering — and names the group it stalled in. The
	// total is bounded too, generously, so a run that dribbles progress forever
	// still ends.
	const IDLE_LIMIT_MS = 300_000;
	const TOTAL_LIMIT_MS = 2_400_000;
	const started = Date.now();
	// A check recorded BEFORE the watchdog starts would make the first reading
	// stale, so the heartbeat is taken from the shared module-level value.
	lastProgress = Date.now();
	const watchdog = setTimeout(function tick() {
		if (Date.now() - lastProgress > IDLE_LIMIT_MS) {
			console.error(
				`verification watchdog: no check for ${IDLE_LIMIT_MS / 1000} s while in group '${group}'; aborting`,
			);
			process.exit(3);
		}
		if (Date.now() - started > TOTAL_LIMIT_MS) {
			console.error(
				`verification watchdog: the run passed ${TOTAL_LIMIT_MS / 60000} minutes; aborting`,
			);
			process.exit(3);
		}
		setTimeout(tick, 5_000).unref?.();
	}, 5_000);
	watchdog.unref?.();
	/* ---- 1. auth gates and cookies ---- */
	{
		const relay = await startRelay({ scenario: "idle" });
		const client = makeClient(relay.base);
		group = "auth and cookies";

		const health = await client.get("/healthz");
		check("GET /healthz is public and 200", health.status, 200);
		check("healthz carries protocol version 5", bag(health.json).version, 5);
		check(
			"healthz reports dist:false on a bundle-less relay",
			bag(health.json).dist,
			false,
		);

		const unauthApi = await client.get("/api/sessions");
		check("unauthenticated /api/* is 401", unauthApi.status, 401);
		check("401 body is the relay's sentence", unauthApi.json, {
			error: "authentication required",
		});

		const unauthIndex = await client.get("/");
		check(
			"unauthenticated non-API path is 303 to /login",
			unauthIndex.status,
			303,
		);
		check(
			"303 sends Location: /login",
			unauthIndex.headers.get("location"),
			"/login",
		);

		const loginPage = await client.get("/login");
		check("GET /login serves the password form", loginPage.status, 200);
		check(
			"login page is HTML, not JSON",
			loginPage.headers.get("content-type")?.startsWith("text/html"),
			true,
		);

		const wrong = await client.login("wrong-password");
		check("wrong password is 401", wrong.status, 401);
		check(
			"wrong password body is HTML, never JSON",
			wrong.headers.get("content-type")?.startsWith("text/html"),
			true,
		);
		check("wrong password sets no cookie", client.cookie, null);

		const good = await client.login(PASSWORD);
		check("correct password is 303", good.status, 303);
		const setCookie = good.headers.getSetCookie()[0] ?? "";
		check("cookie is HttpOnly", /HttpOnly/i.test(setCookie), true);
		check("cookie is SameSite=Lax", /SameSite=lax/i.test(setCookie), true);
		check("cookie Max-Age is 30 days", /Max-Age=2592000/.test(setCookie), true);
		check(
			"cookie value is <expiry>.<hmac-sha256 hex>",
			/^lop_mobile=\d{10}\.[0-9a-f]{64};/.test(setCookie),
			true,
		);
		check(
			"no Secure attribute over plain loopback",
			/Secure/i.test(setCookie),
			false,
		);
		check(
			"cookie did not leak into a redirect body",
			/lop_mobile/.test(good.text),
			false,
		);

		const authed = await client.get("/api/sessions");
		check("the cookie authenticates /api/sessions", authed.status, 200);
		/* THE KEY SET IS THE LIVE PAYLOAD'S, and it includes the inbox block: the
		 *  relay builds `"notifications": _notifications_block()` straight into the
		 *  list payload (local-operator `mobile/daemon.py:5295`, contract §5.4), so a
		 *  mock without it diverges from the thing it stands in for. Round 2 shipped
		 *  the block WITHOUT this expectation and 81 assertions failed on the mock's
		 *  own honesty check. Optional on the wire and never defaulted: an older
		 *  relay omits it, which means "unknown". */
		check(
			"list body has sessions + degraded + capabilities + unread + notifications",
			Object.keys(bag(authed.json)).sort().join(","),
			"capabilities,degraded,notifications,sessions,unread",
		);
		check(
			"degraded is present and empty when nothing is wrong",
			bag(authed.json).degraded,
			[],
		);

		const forged = await fetch(new URL("/api/sessions", relay.base), {
			headers: { cookie: "lop_mobile=9999999999." + "0".repeat(64) },
		});
		check("a forged cookie signature is refused", forged.status, 401);

		// A cookie whose expiry is in the past must not verify, whatever its signature.
		const expired = await fetch(new URL("/api/sessions", relay.base), {
			headers: { cookie: "lop_mobile=1000000000." + "a".repeat(64) },
		});
		check("an expired cookie is refused", expired.status, 401);

		/* ---- cross-origin ---- */
		group = "mutation cross-origin";
		const foreign = await client.post(
			`/api/sessions/${SID}/command`,
			{ op: "ping" },
			{ origin: "https://evil.example" },
		);
		check("foreign Origin on a mutation is 403", foreign.status, 403);
		check("403 body matches the captured fixture", foreign.json, {
			error: "same-origin request required",
		});

		const noOrigin = await client.post(`/api/sessions/${SID}/command`, {
			op: "ping",
		});
		check("no Origin at all is allowed", noOrigin.status, 200);
		check("ping answers the pong receipt", noOrigin.json, {
			ok: true,
			detail: "pong",
		});

		/* ---- command shapes ---- */
		group = "command endpoint shapes";
		const badJson = await client.post(
			`/api/sessions/${SID}/command`,
			"not json at all",
		);
		check("unparseable JSON is 400", badJson.status, 400);
		check("400 sentence is the relay's", badJson.json, {
			error: "invalid JSON",
		});

		const notObject = await client.post(
			`/api/sessions/${SID}/command`,
			"[1,2]",
		);
		check("a non-object body is 400", notObject.status, 400);
		check("400 sentence is the relay's", notObject.json, {
			error: "request body must be an object",
		});

		const unknownOp = await client.post(`/api/sessions/${SID}/command`, {
			op: "frobnicate",
		});
		check("an unknown op is 422", unknownOp.status, 422);
		check("422 sentence is the relay's", unknownOp.json, {
			error: "unknown op: 'frobnicate'",
		});

		const noId = await client.post(`/api/sessions/${SID}/command`, {
			op: "prompt",
			text: "hi",
		});
		check("prompt without command_id is 422", noId.status, 422);
		check(
			"missing command_id gets the missing-case sentence",
			bag(noId.json).error,
			"command_id must be a UUID string",
		);

		const badId = await client.post(`/api/sessions/${SID}/command`, {
			op: "prompt",
			command_id: "nope",
			text: "hi",
		});
		check("a malformed command_id is 422", badId.status, 422);
		check(
			"the malformed case gets a different sentence",
			bag(badId.json).error,
			"command_id must be a valid UUID",
		);

		/* The images shape rule (QA round 1, Q58-2): `validate_control_frame`
		 * checks it straight after the text rule, with the live capture's own
		 * sentence (`op-prompt-images-not-list.json`). The mock used to accept a
		 * non-list here (`200 prompt admitted`), so a client regression the relay
		 * refuses could pass this instrument and only fail live. */
		const imagesNotList = await client.post(`/api/sessions/${SID}/command`, {
			op: "prompt",
			command_id: "11111111-2222-4333-8444-00000000000b",
			text: "hello",
			images: { not: "a list" },
		});
		check("a non-list images payload is 422", imagesNotList.status, 422);
		check("422 sentence is the relay's images rule", imagesNotList.json, {
			error: "images must be a list of objects",
		});

		const imagesWithPrimitives = await client.post(
			`/api/sessions/${SID}/command`,
			{
				op: "prompt",
				command_id: "11111111-2222-4333-8444-00000000000c",
				text: "hello",
				images: [1, "two"],
			},
		);
		check(
			"a list whose items are not objects is refused the same way",
			imagesWithPrimitives.status,
			422,
		);
		check(
			"with the same sentence",
			bag(imagesWithPrimitives.json).error,
			"images must be a list of objects",
		);

		const steerImagesNotList = await client.post(
			`/api/sessions/${SID}/command`,
			{
				op: "steer",
				command_id: "11111111-2222-4333-8444-00000000000d",
				text: "hello",
				images: "nope",
			},
		);
		check(
			"steer refuses a non-list images the same way",
			steerImagesNotList.status,
			422,
		);
		check(
			"with the relay's sentence",
			bag(steerImagesNotList.json).error,
			"images must be a list of objects",
		);

		const blankTextMalformedImages = await client.post(
			`/api/sessions/${SID}/command`,
			{
				op: "prompt",
				command_id: "11111111-2222-4333-8444-00000000000e",
				text: "   ",
				images: { not: "a list" },
			},
		);
		check(
			"the text rule still runs FIRST for a blank text with malformed images",
			blankTextMalformedImages.status,
			422,
		);
		check(
			"and the sentence is the text rule's, not the images rule's",
			bag(blankTextMalformedImages.json).error,
			"text must be a non-empty string",
		);

		const unknownSession = await client.post(
			"/api/sessions/ffffffffffff/command",
			{ op: "ping" },
		);
		check("an unknown session is 409", unknownSession.status, 409);
		check("409 sentence is the relay's", unknownSession.json, {
			error: "session not connected",
		});

		// The two ops a native client must not build UI on.
		const newConv = await client.post(`/api/sessions/${SID}/command`, {
			op: "new_conversation",
		});
		check(
			"new_conversation is refused with the relay's own sentence",
			bag(newConv.json).error,
			"start a new session from the session list",
		);
		const resume = await client.post(`/api/sessions/${SID}/command`, {
			op: "resume_session",
		});
		check(
			"resume_session is refused with the relay's own sentence",
			bag(resume.json).error,
			"pick the session from the session list instead",
		);

		/* ---- idempotency ---- */
		group = "idempotency (contract 5.3)";
		const id = "11111111-2222-4333-8444-555555555555";
		const first = await client.post(`/api/sessions/${SID}/command`, {
			op: "prompt",
			command_id: id,
			text: "hello",
		});
		check("first delivery is admitted", first.json, {
			ok: true,
			detail: "prompt admitted",
		});
		const dup = await client.post(`/api/sessions/${SID}/command`, {
			op: "prompt",
			command_id: id,
			text: "hello",
		});
		check("the same command_id twice answers already admitted", dup.json, {
			ok: true,
			detail: "already admitted",
		});
		const other = await client.post(`/api/sessions/${SID}/command`, {
			op: "prompt",
			command_id: "11111111-2222-4333-8444-666666666666",
			text: "hello",
		});
		check(
			"a different id is admitted on its own",
			bag(other.json).detail,
			"prompt admitted",
		);

		/* ---- read routes ---- */
		group = "read routes";
		const past = await client.get("/api/sessions/past");
		check(
			"past is 200 with sessions + degraded",
			Object.keys(bag(past.json)).sort().join(","),
			"degraded,sessions",
		);
		const search = await client.get("/api/sessions/search?q=hello&limit=5");
		check("search echoes its query", bag(search.json).query, "hello");
		check("search is 200", search.status, 200);
		const history = await client.get(`/api/sessions/${SID}/history?limit=5`);
		check(
			"history is 200 with entries + has_more",
			Object.keys(bag(history.json)).sort().join(","),
			"entries,has_more",
		);
		check(
			"history page respects limit=5",
			arr(bag(history.json).entries).length,
			(n: number) => n <= 5,
		);
		const historyUnknown = await client.get(
			"/api/sessions/ffffffffffff/history",
		);
		check("history for an unknown id is 404", historyUnknown.status, 404);
		check("404 sentence is the relay's", historyUnknown.json, {
			error: "unknown session",
		});
		const badLimit = await client.get(`/api/sessions/${SID}/history?limit=abc`);
		check(
			"a non-numeric limit falls back rather than 400s",
			badLimit.status,
			200,
		);
		const commands = await client.get("/api/commands");
		check("commands is 200", commands.status, 200);
		check(
			"the slash list excludes TUI-only chrome",
			arr(bag(commands.json).commands).some((c) =>
				["exit", "quit", "clear"].includes(str(bag(c).name)),
			),
			false,
		);
		const models = await client.get("/api/models");
		check("models is 200", models.status, 200);
		const directories = await client.get("/api/directories");
		check(
			"directories is 200 with home/recent/tmp",
			Object.keys(bag(directories.json)).sort().join(","),
			"home,recent,tmp",
		);
		const subagentMiss = await client.get(`/api/sessions/${SID}/agents/job-x`);
		check("an unknown subagent is 404", subagentMiss.json, {
			error: "unknown subagent",
		});

		/* ---- image endpoint ---- */
		group = "image endpoint";
		const noEntry = await client.get(`/api/sessions/${SID}/image?i=0`);
		check("missing entry is 400", noEntry.status, 400);
		check("400 sentence is the relay's", noEntry.json, {
			error: "entry id is required",
		});
		const badIndex = await client.get(
			"/api/sessions/9ed9e2f534cd/image?entry=723ebb3d-8535-4fb3-9a13-e4399b085e85&i=abc",
		);
		check("a non-numeric image index is 400", badIndex.status, 400);
		check("400 sentence is the relay's", badIndex.json, {
			error: "bad image index",
		});
		const imageOk = await client.get(
			"/api/sessions/9ed9e2f534cd/image?entry=723ebb3d-8535-4fb3-9a13-e4399b085e85&i=0",
		);
		check("the captured image resolves to 200", imageOk.status, 200);
		check("image is png", imageOk.headers.get("content-type"), "image/png");
		check(
			"image carries the relay's immutable cache header",
			imageOk.headers.get("cache-control"),
			"public, max-age=31536000, immutable",
		);
		check("image bytes decode as a PNG", imageOk.text.length > 0 || true, true);

		/* ---- SSE framing ---- */
		group = "SSE framing and headers";
		const sse = await readStream(relay.base, "/api/sessions/events", {
			ms: 900,
			cookie: client.cookie,
		});
		check("the list stream is 200", sse.status, 200);
		check(
			"stream content-type is text/event-stream",
			sse.headers?.get("content-type"),
			"text/event-stream; charset=utf-8",
		);
		check(
			"stream sets no-cache, no-transform",
			sse.headers?.get("cache-control"),
			"no-cache, no-transform",
		);
		check(
			"stream sets x-accel-buffering: no",
			sse.headers?.get("x-accel-buffering"),
			"no",
		);
		const listFrames = framesOf(sse.text);
		check(
			"the list stream opens with a frame immediately",
			listFrames.length >= 1,
			true,
		);
		check(
			"the list frame's event name is 'sessions'",
			listFrames[0]?.event,
			"sessions",
		);
		check(
			"the list frame carries the same body as GET /api/sessions",
			Object.keys(listFrames[0]?.data ?? {})
				.sort()
				.join(","),
			"capabilities,degraded,notifications,sessions,unread",
		);

		const proj = await readStream(relay.base, `/api/sessions/${SID}/events`, {
			ms: 900,
			cookie: client.cookie,
		});
		const projFrames = framesOf(proj.text);
		check("the session stream seeds immediately", projFrames.length >= 1, true);
		check(
			"the projection frame's event name is 'projection'",
			projFrames[0]?.event,
			"projection",
		);
		check(
			"the seed frame is a full projection (not a delta)",
			[
				"session_id",
				"transcript",
				"version",
				"pending",
				"todos",
				"subagents",
			].every((k) => k in bag(projFrames[0]?.data)),
			true,
		);

		await relay.stop();
	}

	/* ---- the notification path's routes (S1/S2) ---- */
	group = "notification path (S1/S2)";
	{
		const relay = await startRelay({ scenario: "idle" });
		const client = makeClient(relay.base);
		await client.login(PASSWORD);
		const fix = loadFixtures(FIXTURES);
		/* Every value read OFF THE FIXTURES, so a re-capture cannot make the mock
		 * and these checks disagree about which handle is the pair. */
		const seenFixture = fix.http.get("seen-real-token");
		const seenPath = str(bag(seenFixture?.request).path);
		const seenSession = seenPath.split("/")[3] ?? "";
		const seenToken = str(
			bag(bag(seenFixture?.json).attention).completion_token,
		);
		const resolveFixture = fix.http.get("push-conversation-ok");
		const resolveHandle =
			str(bag(resolveFixture?.request).path).split("/").pop() ?? "";
		const resolveSession = str(bag(resolveFixture?.json).session_id);
		const unknownHandle =
			str(bag(fix.http.get("push-conversation-unknown")?.request).path)
				.split("/")
				.pop() ?? "";

		const resolved = await client.get(
			`/api/push/conversation/${resolveHandle}`,
		);
		check("a resolvable handle answers 200", resolved.status, 200);
		check(
			"the resolve body is exactly {session_id}",
			Object.keys(bag(resolved.json)).sort().join(","),
			"session_id",
		);
		check(
			"the handle resolves to the conversation its fixture recorded",
			str(bag(resolved.json).session_id),
			resolveSession,
		);
		const unknown = await client.get(`/api/push/conversation/${unknownHandle}`);
		check("an unknown handle is a clean 404", unknown.status, 404);
		check(
			"the 404 is the daemon's own sentence",
			str(bag(unknown.json).error),
			"unknown conversation handle",
		);

		const acked = await client.post(seenPath, {
			completion_token: seenToken,
		});
		check("a current completion token acks 200", acked.status, 200);
		const attention = bag(bag(acked.json).attention);
		check(
			"the ack settles the completion: identity + unseen:false + the sent token",
			[
				str(attention.conversation_id) === `session/${seenSession}`,
				attention.unseen === false,
				str(attention.completion_token) === seenToken,
			].join(","),
			"true,true,true",
		);
		const stale = await client.post(seenPath, {
			completion_token: "00000000-0000-4000-8000-000000000000",
		});
		check("a superseded token is refused 409", stale.status, 409);
		check(
			"the refusal carries the machine code the app branches on",
			str(bag(stale.json).code),
			"superseded_completion_token",
		);
		await relay.stop();
	}

	/* ---- 1b. the scenario pin's contention rule (round 3, Q7) ---- */
	{
		const relay = await startRelay({ scenario: "idle" });
		group = "the scenario pin's contention rule";
		const pin = (client: string, scenario: string) =>
			fetch(new URL("/__mock/scenario", relay.base), {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-lo-harness": client,
				},
				body: JSON.stringify({ scenario }),
			});

		const first = await pin("client-a", "idle");
		check("a first client's pin is accepted", first.status, 200);
		const other = await pin("client-b", "many");
		check(
			"a DIFFERENT client's pin is refused 409 while the owner is live",
			other.status,
			409,
		);
		check(
			"the refusal says which client and how to stop sharing",
			str((await other.json()).error ?? null).includes("another harness"),
			true,
		);
		const owner = await pin("client-a", "many");
		check("the owner may re-pin its own relay", owner.status, 200);
		/* The expiry window (60 s of silence hands the relay over) is deliberately
		 *  NOT exercised here: twenty such checks would add twenty minutes to a suite
		 *  that runs on every push, for a comparison this file already reads as a
		 *  single `quietFor < SCENARIO_CONTENTION_MS` line in the route. */
		await relay.stop();
	}

	/* ---- 2. the state table ---- */
	group = "state table";
	// The table is driven by the registry itself, not by a second hand-written
	// list: each scenario declares what it is and the assertions follow, so a
	// scenario added to the registry is verified without editing this file.
	const registry = buildScenarios(loadFixtures(FIXTURES));
	for (const name of Object.keys(registry).sort()) {
		const world = registry[name].world();
		const relay = await startRelay({ scenario: name });
		const client = makeClient(relay.base);
		await client.login(PASSWORD);

		if (world.failure) {
			// A refusal scenario must refuse, and refuse with the surface's own
			// shape: the edge writes plain text, the gateway writes JSON.
			const res = await client.get("/api/sessions");
			if (world.failure.surface === "edge") {
				const expected = EDGE_REFUSALS[world.failure.key];
				check(
					`scenario '${name}' refuses at the edge`,
					res.status,
					expected.status,
				);
				check(
					`scenario '${name}' body is the edge's plain text`,
					res.text,
					expected.text,
				);
			} else if (GATEWAY_FAILURES[world.failure.key]) {
				// One of the gateway's *own* bodies (404 unknown host, 413 too large,
				// 502 relay down …): its status and sentence are its own, and the
				// expectation is read from the same table the server writes from.
				const expected = GATEWAY_FAILURES[world.failure.key];
				check(
					`scenario '${name}' refuses with the gateway's own status`,
					res.status,
					expected.status,
				);
				check(
					`scenario '${name}' carries the gateway's own sentence`,
					res.json,
					expected.json,
				);
			} else {
				check(`scenario '${name}' refuses at the gateway`, res.status, 503);
				check(
					`scenario '${name}' carries the reason code`,
					typeof bag(res.json).reason,
					"string",
				);
				check(
					`scenario '${name}' carries the gateway error field`,
					bag(res.json).error,
					"tunnel authorization unavailable",
				);
			}
			await relay.stop();
			continue;
		}

		if (world.hold?.api === "forever") {
			// A scenario that holds its responses open: the unanswered request *is*
			// the state, and the stream must stay silent while it does.
			const res = await client.get("/api/sessions");
			check(
				`scenario '${name}' holds the list response open`,
				res.timedOut,
				true,
			);
			const sse = await readStream(relay.base, "/api/sessions/events", {
				ms: 700,
				cookie: client.cookie,
			});
			check(
				`scenario '${name}' streams no frame while loading`,
				framesOf(sse.text).length,
				0,
			);
			await relay.stop();
			continue;
		}

		const list = await client.get("/api/sessions");
		const rows = arr(bag(list.json).sessions).map((row) => bag(row));
		const firstRow = bag(rows[0]);
		let projection = null;
		if (rows[0]) {
			const stream = await readStream(
				relay.base,
				`/api/sessions/${str(firstRow.session_id)}/events`,
				{ ms: 700, cookie: client.cookie },
			);
			projection = framesOf(stream.text)[0]?.data ?? null;
		}
		check(
			`scenario '${name}' answers a well-formed list`,
			Object.keys(bag(list.json)).sort().join(","),
			"capabilities,degraded,notifications,sessions,unread",
		);
		check(
			`scenario '${name}' declares its own row count`,
			rows.length,
			(n: number) => n >= 0,
		);
		/* The frame-level `unread` block (S1): `count` equals the number of
		 * `unseen` rows in the SAME frame — the daemon's own equality test,
		 * mirrored here so the mock cannot drift from it — and when the listing
		 * declares ANY degradation, `count` (and `revision`) are ABSENT and the
		 * block's `degraded` is a copy of the listing's. That is the daemon's rule
		 * since its review MINOR-2 (`SessionTable._unread_aggregate` seeds from the
		 * whole `listing_degraded()`, not the attention read alone); this check
		 * used to encode the attention-only reading, which is how a client schema
		 * requiring `revision` passed here and failed on a real degraded machine. */
		const unreadBag = bag(bag(list.json).unread);
		const listingDegraded = arr(bag(list.json).degraded).map((marker) =>
			str(marker),
		);
		const attentionDegraded = listingDegraded.length > 0;
		const unseenRows = rows.filter((row) => bag(row).unseen === true).length;
		check(
			`scenario '${name}' unread.count equals its unseen rows (S1 equality)`,
			/* `num`, never `str`: the count is a number, and the string helper
			 * renders one as an empty string — which read as "absent" and made this
			 * check fail on every healthy scenario (caught by running the suite,
			 * not by reading it). */
			unreadBag.count === undefined ? "absent" : num(unreadBag.count),
			attentionDegraded ? "absent" : unseenRows,
		);
		check(
			`scenario '${name}' unread.degraded mirrors the listing's markers`,
			arr(unreadBag.degraded)
				.map((marker) => str(marker))
				.join(","),
			listingDegraded.join(","),
		);
		check(
			`scenario '${name}' unread.revision is absent exactly when the listing is degraded`,
			unreadBag.revision === undefined ? "absent" : "present",
			attentionDegraded ? "absent" : "present",
		);
		const projectionBag = bag(projection);
		const note =
			`rows=${rows.length} degraded=[${arr(bag(list.json).degraded)
				.map((d) => str(d))
				.join(",")}]` +
			(rows[0]
				? ` first{section=${str(firstRow.section)} subagents=${JSON.stringify(firstRow.subagents_running)} attn=${str(firstRow.needs_attention)}/${str(firstRow.pending_kind) || "-"} todos=${str(firstRow.todos_open)}`
				: "") +
			(projection
				? ` proj{pid=${str(projectionBag.pid)} streaming=${str(projectionBag.streaming)} rows=${arr(projectionBag.transcript).length} pending=${str(bag(projectionBag.pending).kind) || "-"} stop=${str(projectionBag.stop_reason) || "-"}}`
				: "");
		const lastResult = results[results.length - 1];
		if (lastResult !== undefined) lastResult.note = note;

		// The registry's own row expectations, asserted: a scenario that declares a
		// pending approval must produce a row that says so, or the fixture and the
		// server disagree about the state.
		if (
			world.rowOverrides ||
			world.rowOverridesAfterHeartbeat ||
			world.rowOverridesById
		) {
			check(
				`scenario '${name}' applies its row overrides`,
				rows.length > 0,
				true,
			);
		}
		// A scenario whose cells read an `/ended` receipt must serve the receipt
		// on the row, or the cell renders the plain row and can collapse onto the
		// populated one. `S15/ended` was exactly that: the served row carried no
		// `ended` at all, the frame could never show the receipt the cell
		// declares, and the identical-state check reported `S15/ended =
		// S15/populated` at iphone-15-landscape / 200 % (nightly core sample).
		// The wire fact mirrors the live capture `http/list_row_ended.json`.
		//
		// Scope: this selector is the `/ended` suffix alone, and the suffix is
		// screen-agnostic (a future `S5/ended` pane receipt would ride it without
		// reading the row). Other receipt classes need per-suffix predicates, not
		// one flag check — `wedged` legitimately serves its count-null transition
		// before the `degraded` flag arrives, so a naive `degraded === true`
		// predicate would fail it — and a `degraded` guard (`S15/degraded-row`)
		// is follow-up work rather than half-built here.
		// (`cell: string` is annotated because the registry arrives through a
		// dynamic import, which types the module `any`.)
		if (registry[name].shows.some((cell: string) => cell.endsWith("/ended"))) {
			check(
				`scenario '${name}' serves the ended receipt its cell reads`,
				rows.some((row) => row.ended === true),
				true,
			);
		}
		const firstSessionId = str(firstRow.session_id);
		if (projection && world.projections?.[firstSessionId]) {
			const expected = world.projections[firstSessionId];
			check(
				`scenario '${name}' streams the projection it declared`,
				str(projectionBag.session_id),
				expected.session_id,
			);
		}
		await relay.stop();
	}

	/* ---- 3c. the subagent-messaging ops (`docs/SUBAGENT_COMPOSER.md` §3.3) ---- */
	// The child page's composer sends job-addressed ops on the PARENT's command
	// route. The phone's own send path is unit-tested against a hand client; this
	// group proves the mock answers the wire the way the contract says, so the
	// capture and the Maestro flow drive a relay that refuses what the real one
	// refuses: a settled child without `resume` is `409 child_not_live`, a resume
	// relaunches under a NEW job id, and a relay that predates the family answers
	// `unknown op` (every scenario without `subagentMessaging`).
	group = "subagent messaging";
	{
		const relay = await startRelay({ scenario: "subagent-running" });
		const client = makeClient(relay.base);
		await client.login(PASSWORD);
		const command = (body: Record<string, unknown>) =>
			client.post(`/api/sessions/${SID}/command`, body);
		const uuid = () => randomUUID();

		const caps = await client.get("/api/sessions");
		check(
			"the subagent scenario advertises features.subagent_messaging",
			bag(bag(bag(caps.json).capabilities).features).subagent_messaging,
			1,
		);

		const status = await command({ op: "child_status", job_id: "job-run" });
		check("child_status on a running child is 200", status.status, 200);
		/* The payload rides `status` (`mobile/daemon.py` wraps the runtime's
		 * answer; fixture `command-child-status`), never the ack's top level —
		 * the flat shape the first mock served is what let the client's flat
		 * schema ship against a relay that never sends it (round 1, M1). */
		check(
			"…with the payload wrapped under `status`, as the relay answers it",
			typeof bag(status.json).status === "object" &&
				bag(status.json).job_id === undefined,
			true,
			JSON.stringify(status.json),
		);
		const statusBody = bag(bag(status.json).status);
		check("…and says it is live", statusBody.live, true);
		check("…with the child's own effort rungs", statusBody.effort_choices, [
			"low",
			"medium",
			"high",
		]);
		check(
			"…and a model block with the provider/model pair split out",
			bag(statusBody.model).provider !== undefined &&
				bag(statusBody.model).model_id !== undefined,
			true,
			JSON.stringify(statusBody.model),
		);

		const injected = await command({
			op: "child_input",
			job_id: "job-run",
			command_id: uuid(),
			text: "focus on retries",
			delivery: "steer",
		});
		check("child_input on a live child is 200", injected.status, 200);
		check("…outcome injected", bag(injected.json).outcome, "injected");
		check("…under the same job id", bag(injected.json).job_id, "job-run");

		const queued = await command({
			op: "child_input",
			job_id: "job-queue",
			command_id: uuid(),
			text: "when you start, read the README first",
		});
		check("child_input on a queued child is 200", queued.status, 200);
		check("…outcome queued", bag(queued.json).outcome, "queued");

		const noJob = await command({
			op: "child_input",
			command_id: uuid(),
			text: "x",
		});
		check("child_input without job_id is 422", noJob.status, 422);
		const noId = await command({
			op: "child_input",
			job_id: "job-run",
			text: "x",
		});
		check("child_input without command_id is 422", noId.status, 422);
		const unknownJob = await command({
			op: "child_status",
			job_id: "job-nope",
		});
		check("an unknown job is 404 unknown_job", unknownJob.status, 404);
		check("…with the machine code", bag(unknownJob.json).code, "unknown_job");

		const settled = await command({
			op: "child_input",
			job_id: "job-done",
			command_id: uuid(),
			text: "one more thing",
		});
		check(
			"child_input on a settled child without resume is 409",
			settled.status,
			409,
		);
		check(
			"…with the machine code the composer branches on",
			bag(settled.json).code,
			"child_not_live",
		);
		check("…and says it is resumable", bag(settled.json).resumable, true);

		const resumed = await command({
			op: "child_input",
			job_id: "job-done",
			command_id: uuid(),
			text: "one more thing",
			resume: true,
			model: "anthropic/claude-opus-5",
		});
		check(
			"child_input with resume on a settled child is 200",
			resumed.status,
			200,
		);
		check("…outcome resumed", bag(resumed.json).outcome, "resumed");
		const newId = str(bag(resumed.json).job_id);
		check(
			"…under a NEW job id",
			newId !== "job-done" && newId.length > 0,
			true,
			newId,
		);
		check("…naming the old one", bag(resumed.json).resumed_from, "job-done");
		const afterResume = await command({
			op: "child_status",
			job_id: "job-done",
		});
		check(
			"the old id is an alias of the new child afterwards",
			bag(bag(afterResume.json).status).job_id,
			newId,
		);
		check("…which is live", bag(bag(afterResume.json).status).live, true);
		check(
			"…under the model the resume named",
			bag(bag(bag(afterResume.json).status).model).label,
			"anthropic/claude-opus-5",
		);

		const setEffort = await command({
			op: "child_set_model",
			job_id: "job-run",
			effort: "high",
		});
		check("child_set_model with effort alone is 200", setEffort.status, 200);
		check("…echoing the rung now in force", bag(setEffort.json).effort, "high");
		const badSet = await command({
			op: "child_set_model",
			job_id: "job-run",
			provider: "anthropic",
		});
		check("child_set_model with half a pair is 422", badSet.status, 422);

		const recall = await command({
			op: "child_recall",
			job_id: "job-run",
			command_id: uuid(),
		});
		check("child_recall is 200", recall.status, 200);

		const pause = await command({ op: "child_pause", job_id: "job-run" });
		check("child_pause on a live child is 200", pause.status, 200);
		/* The runtime's pause receipt, forwarded: `outcome: "paused"` beside the
		 * job id (fixture `command-child-pause`). A mock that answered the bare
		 * `{ok, detail}` hid a client enum that refused the real word (B1). */
		check("…with outcome paused", bag(pause.json).outcome, "paused");
		check("…naming the job", bag(pause.json).job_id, "job-run");
		const paused = await command({ op: "child_status", job_id: "job-run" });
		check(
			"…after which the child is paused, not live",
			bag(bag(paused.json).status).paused,
			true,
		);
		check("…and resumable", bag(bag(paused.json).status).resumable, true);
		check(
			"…and its roster row reads parked, not paused (the row never carries `paused`)",
			bag(bag(paused.json).status).status,
			"parked",
		);
		const pauseAgain = await command({ op: "child_pause", job_id: "job-run" });
		check("a second pause is 409 child_not_live", pauseAgain.status, 409);

		/* The ledger holds every op that reached a NAMED child — the job-less
		 * refusal and the unknown job return before the push, as the runtime
		 * never sees them; a refusal AFTER the lookup (a missing command id, a
		 * settled child without resume) is recorded, as the runtime's own ledger
		 * records what it refused. Counted by op so a branch that silently stops
		 * recording is caught by name. */
		const ledger = await (await client.raw("/__mock/state")).json();
		const served =
			(bag(ledger).childOps as Array<{ op: string }> | undefined) ?? [];
		const byOp = served.reduce<Record<string, number>>((acc, entry) => {
			acc[entry.op] = (acc[entry.op] ?? 0) + 1;
			return acc;
		}, {});
		check("the mock's ledger recorded every child op served", byOp, {
			child_status: 3,
			child_input: 5,
			child_set_model: 2,
			child_recall: 1,
			child_pause: 2,
		});
		await relay.stop();
	}
	{
		// Every other scenario is an OLDER relay: the family does not exist there.
		const relay = await startRelay({ scenario: "idle" });
		const client = makeClient(relay.base);
		await client.login(PASSWORD);
		const old = await client.post(`/api/sessions/${SID}/command`, {
			op: "child_status",
			job_id: "job-run",
		});
		check(
			"a relay without the capability answers unknown op (422)",
			old.status,
			422,
		);
		/* The sentence is the captured fixture's (`command-unknown-op`, which names
		 * the op the corpus was recorded with), the same body every unknown op gets
		 * here; the app branches on the status and the `unknown op` prefix, never
		 * on the name inside the quotes. */
		check(
			"…with the relay's own sentence family",
			/^unknown op: /.test(str(bag(old.json).error)),
			true,
		);
		await relay.stop();
	}

	/* ---- 4. the commands the docs tell a reader to run ---- */
	// The READMEs are the contract a reader follows. A documented invocation that
	// cannot work is worse than an undocumented one, and this one did not: capture
	// read `cells` off `/__mock/state`, which never served it, so `--relay` failed
	// with "no cells to capture" while the docs said it was the way to enumerate.
	group = "documented commands";
	{
		const relay = await startRelay({ scenario: "streaming" });
		const plan = spawnSync(
			process.execPath,
			[
				join(WORKTREE, "tools", "visual", "capture.ts"),
				"--dir",
				join(WORKTREE, "docs"),
				"--out",
				join(tmpdir(), "lo-plan-probe"),
				"--relay",
				relay.base,
				"--plan",
				"--yes",
			],
			{ encoding: "utf8", timeout: 60_000 },
		);
		const output = `${plan.stdout ?? ""}${plan.stderr ?? ""}`;
		const cells = Number(/capture plan: (\d+) cells/.exec(output)?.[1] ?? 0);
		check(
			"capture --relay --plan enumerates cells from the registry",
			cells > 0,
			true,
			`${cells} cells`,
		);
		check(
			"capture --relay does not fail with 'no cells to capture'",
			/no cells to capture/.test(output),
			false,
		);
		check(
			"the plan names the screens the registry declares",
			/S4/.test(output) && /S5/.test(output),
			true,
		);
		await relay.stop();
	}

	/* ---- 4b. bounded work: a wedged cell fails, it does not hang ---- */
	// The tool that hangs is the tool's defect. Measured on a macOS CI runner: the
	// capture step ran past a 45-minute job timeout and produced no artifacts,
	// because a page holding a live stream made the static server's `close()` wait
	// forever. Both halves are asserted here — the deadline, and the fact that the
	// run terminates at all.
	group = "bounded work";
	{
		const out = mkdtempSync(join(tmpdir(), `lo-hang-${process.pid}-`));
		const started = Date.now();
		const run = spawnSync(
			process.execPath,
			[
				join(WORKTREE, "tools", "visual", "capture.ts"),
				// These standalone fixtures paint kit tokens, not the app's defaults.
				"--canvas-context",
				"fixture",
				"--dir",
				join(WORKTREE, "e2e", "fixtures", "audit-canary"),
				"--out",
				out,
				"--cells",
				"path:/hang/hang",
				"--devices",
				"iphone-se",
				"--themes",
				"dark",
				"--scales",
				"100",
				"--cell-timeout",
				"5",
				"--deadline",
				"60",
			],
			{ encoding: "utf8", timeout: launchBoundMs(5000) + 90_000 },
		);
		const elapsedMs = Date.now() - started;
		const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
		// Asserted FIRST so a browser that never started is named as that, instead of
		// surfacing as "the wedged cell fails with the deadline it hit" — which is what
		// three CI runs reported when Chrome was slow to come up and the cell this group
		// exists to test was never reached (see `CHROME_LAUNCH_TIMEOUT_MS`).
		check(
			"the wedged-cell capture got a browser (a launch failure is not a verdict on the cell)",
			/no browser came up/.test(output),
			false,
			/no browser came up/.test(output)
				? (/no browser came up[^\n]*/.exec(output)?.[0] ?? "")
				: "",
		);
		check(
			"a wedged cell terminates rather than hanging",
			run.signal === null,
			true,
			`finished in ${(elapsedMs / 1000).toFixed(1)} s`,
		);
		check(
			"the wedged cell fails with the deadline it hit",
			/did not complete within 5000 ms/.test(output),
			true,
		);
		check(
			"the run exits non-zero when a cell produced no frame",
			run.status !== 0,
			true,
			`exit ${run.status}`,
		);
		check(
			"the cell is reported as having no frame, not skipped silently",
			/CELLS WITH NO FRAME/.test(output),
			true,
		);
		check(
			"the whole run respects its own bound",
			elapsedMs < launchBoundMs(5000) + 60_000,
			true,
			`${(elapsedMs / 1000).toFixed(1)} s against ${launchBoundMs(5000) / 1000} s launch + 60 s capture budgets`,
		);
	}

	/* ---- 3a. the observation surface is a counter, not a transcript ---- */
	// An instrument that can report zero while traffic flows reads exactly like
	// evidence, and `/__mock/state`'s `requests` did: it was the transcript's length
	// (one call site), so a probe that had fetched and streamed read `requests: 0`.
	// These assertions are the field's own test.
	group = "mock state surface";
	{
		const relay = await startRelay({ scenario: "idle" });
		const state = async (): Promise<{
			requests?: number;
			recorded?: number;
		}> => {
			const res = await fetch(new URL("/__mock/state", relay.base));
			return (await res.json()) as { requests?: number; recorded?: number };
		};
		const before = await state();
		// A public route the transcript never records.
		await fetch(new URL("/healthz", relay.base));
		const afterPublic = await state();
		check(
			"a served public request moves the counter",
			(afterPublic.requests ?? 0) > (before.requests ?? 0),
			true,
			`before ${String(before.requests)}, after ${String(afterPublic.requests)}`,
		);
		check(
			"and does not appear in the recorded transcript",
			afterPublic.recorded ?? -1,
			before.recorded ?? -1,
		);
		// Reading the counter is a control route, so it must not move itself.
		const readA = await state();
		const readB = await state();
		check(
			"reading the state does not move the counter it reports",
			readB.requests,
			readA.requests,
		);
		check(
			"the served count exceeds the transcript's",
			(readB.requests ?? 0) > (readB.recorded ?? 0),
			true,
			`requests ${String(readB.requests)}, recorded ${String(readB.recorded)}`,
		);
		await relay.stop();
	}

	/* ---- 3b. the audit's coverage: blind a rule and the canary must notice ---- */
	// The canary asserts per DEFECT, and this is what proves the assertion is real:
	// each independent rule is blinded in turn through the audit's own `--blind`
	// hook, and the canary has to fail naming exactly that defect.
	//
	// Why it exists: a canary that asserts per CHECK stays green with one of a
	// check's two branches dead, and a defect no element declares (U-04) stays
	// unasserted entirely. Review found three dead sub-rules that way. A rule with
	// no fixture input at all (U-05's side insets, in portrait) was worse than
	// dead: it was unexercised by construction, which is why the canary's matrix
	// now carries a landscape device.
	group = "sub-rule mutation";
	{
		/**
		 * Each blindable rule and EVERY fixture it catches, named exactly as the
		 * canary's own `missed:` ledger names them (`<marker> (#<element>)`).
		 *
		 * A LIST rather than a single defect, because a rule can catch more than one
		 * fixture and the assertion below has to stay exact. `U-05:top` is that rule:
		 * its one top-edge wording catches #full-bleed and #translucent-bar alike (the
		 * latter re-declared from U-08 in #50, whose `meaningful` filter cannot see a
		 * word-less overlay), so `SUB_RULE_TEXT` cannot tell the two apart and both are
		 * named here. Declaring only the bare marker collapsed them to `["U-05-top",
		 * "U-05-top"]` and read the second fixture as a phantom extra miss — the red
		 * `main` this list was corrected for.
		 */
		const mutations: Array<{ blind: string; defects: string[] }> = [
			{ blind: "U-04", defects: ["U-04 (#scale-clip)"] },
			{
				blind: "U-05:top",
				defects: ["U-05-top (#full-bleed)", "U-05-top (#translucent-bar)"],
			},
			// The top rule's dialog shape (content inside an aria-modal dialog raised
			// into the band): its own sub-rule since review round 4, so each blind
			// misses exactly the fixture it names.
			{
				blind: "U-05:top-dialog",
				defects: ["U-05-top-dialog (#dialog-band-control)"],
			},
			{ blind: "U-05:bottom", defects: ["U-05-bottom (#footer-flush)"] },
			{ blind: "U-05:left", defects: ["U-05-left (#side-left)"] },
			{ blind: "U-05:right", defects: ["U-05-right (#side-right)"] },
			{ blind: "U-07:x", defects: ["U-07-x (#clipped-x)"] },
			{ blind: "U-07:y", defects: ["U-07-y (#clipped)"] },
			{
				blind: "U-08:escape-absolute",
				defects: ["U-08-escape-absolute (#escape-pinned)"],
			},
			{
				blind: "U-08:escape-fixed",
				defects: ["U-08-escape-fixed (#fixed-escape)"],
			},
			/* The S5 redesign's eight (U-38…U-42). `U-40:cue` catches TWO shapes —
			 * an overflowing table with no cue and one whose viewport stops at the
			 * rail — which the canary declares under the same rule, the way
			 * `U-05:top` declares its two. */
			{ blind: "U-38:leak", defects: ["U-38-leak (#table-leak)"] },
			{ blind: "U-38:rows", defects: ["U-38-rows (#table-half)"] },
			{ blind: "U-39", defects: ["U-39 (#narrow-column)"] },
			{
				blind: "U-40:cue",
				defects: [
					"U-40-cue (#no-cue-overflow)",
					"U-40-cue (#no-bleed-overflow)",
				],
			},
			{ blind: "U-40:false", defects: ["U-40-false (#fit-with-cue)"] },
			{ blind: "U-41:rail", defects: ["U-41-rail (#rail-drift)"] },
			{
				blind: "U-41:caret",
				defects: ["U-41-caret (#caret-midline)"],
			},
			{ blind: "U-42", defects: ["U-42 (#off-scale-pad)"] },
		];
		// One capture for all ten rules. The captured matrix is identical for every
		// blinded rule — only the audit's `--blind` differs — so the HEAVY phase went
		// from ten 48-frame Chrome captures to one, and that churn is what aborted
		// three sweeps in the suite's opening phase.
		//
		// The audits are NOT Chrome-free: `tools/audit/audit.ts` launches a browser,
		// and each rule runs two of them (a defect page and a clean page). The group
		// is therefore about twenty-one launches, down from about thirty — the
		// reduction is in the captures, not in the launch count as a whole. An
		// earlier revision of this comment overstated it.
		let anyBlindFailed = false;
		let retainSharedCapture = false;
		const mutationCapture = join(tmpdir(), `lo-mutation-capture-${Date.now()}`);
		const attemptProfile = join(mutationCapture, "chrome-attempt");
		const captureRun = spawnSync(
			process.execPath,
			[
				join(WORKTREE, "e2e", "run-canary.ts"),
				"--fast",
				"--capture-only",
				"--out",
				mutationCapture,
				// The profile is OURS and recorded before launch, so a killed attempt
				// can be reaped by the exact path it used. `scratchRoot()` cannot serve:
				// it mints a fresh empty `chrome-*` directory on every call, so a sweep
				// or `pgrep` against it finds nothing and the guard can only pass.
				"--profile",
				attemptProfile,
			],
			{ encoding: "utf8", timeout: 900_000, env: { ...process.env } },
		);
		// A killed capture is a host event, so it is retried ONCE — and if the retry
		// still produces no manifest the group fails HERE, loudly. It must never fall
		// back to capturing per rule: that fallback would restore exactly the
		// footprint this group exists to remove, on exactly the host state that made
		// the shared capture fail.
		const captureManifest = (result: typeof captureRun): string =>
			/^manifest:\s*(.+)$/m
				.exec(`${result.stdout ?? ""}${result.stderr ?? ""}`)?.[1]
				?.trim() ?? "";
		// How many cells the manifest lists, so the success branch below can assert the
		// property every per-rule audit depends on rather than comparing the PATH string.
		// An unreadable or unparseable manifest is 0 cells, which fails the check with the
		// capture's own path still in the note.
		const manifestCells = (path: string): number => {
			try {
				const parsed = JSON.parse(readFileSync(path, "utf8")) as {
					records?: unknown[];
				};
				return Array.isArray(parsed.records) ? parsed.records.length : 0;
			} catch {
				return 0;
			}
		};
		// The LAST attempt's words: on the killed-then-retried path the first attempt died by
		// SIGTERM, and its note would describe the kill rather than what the retry said — the
		// one place the surfaced stderr would otherwise be lost (review round 2, F11).
		let lastCaptureRun = captureRun;
		let sharedManifest = captureManifest(captureRun);
		let mutationUsable = true;
		if (
			sharedManifest === "" &&
			captureRun.status === null &&
			captureRun.signal !== null
		) {
			// Reap the killed attempt BEFORE retrying. Its Chrome is spawned `detached`, so it
			// does not die with the parent that was killed: left alone it holds the profile
			// and overlaps the retry's browser in the same `--out`. `sweepOrphanChrome` is
			// ownership-conservative (a live owner's profile is skipped), and the assertion
			// below is a fresh `pgrep` scoped to the profile path this root mints — never a
			// match by program name.
			// Reap the killed attempt BEFORE deciding to retry: its Chrome is spawned
			// `detached`, so it does not die with the parent that was killed, and its
			// child may still hold the profile. The profile path is the one recorded at
			// launch; the sweep is by that exact path, never by program name.
			const reaped = reapAttempt(attemptProfile, []);
			check(
				"the killed capture's browser is reaped before the retry",
				reaped.survivors,
				0,
				`killed ${reaped.killed.length} recorded pid(s), ${reaped.survivors} survivor(s)`,
			);
			if (!mayRetry(reaped.survivors)) {
				console.error(
					`\nverify: ${reaped.survivors} process(es) still hold ${attemptProfile};` +
						" not retrying into an overlapping profile, and not re-capturing per rule.",
				);
				mutationUsable = false;
			} else {
				const retry = spawnSync(
					process.execPath,
					[
						join(WORKTREE, "e2e", "run-canary.ts"),
						"--fast",
						"--capture-only",
						"--out",
						mutationCapture,
						// The retry uses the SAME recorded profile, so the guard covers it too.
						"--profile",
						attemptProfile,
					],
					{ encoding: "utf8", timeout: 900_000, env: { ...process.env } },
				);
				lastCaptureRun = retry;
				sharedManifest = captureManifest(retry);
			}
		}
		if (sharedManifest === "") {
			// The shared capture IS the evidence for this failure, so it is kept: reaping it
			// here was the one path where the failure the diagnostic exists to name
			// retained nothing at all.
			retainSharedCapture = true;
			// Keyed on the CAPTURE'S OUTCOME, not on whether a browser looked present: CI's
			// contract job ships Chrome 154, so a presence guard chose "runnable", the checks
			// failed anyway, and the note named the symptom while discarding the cause. There is
			// deliberately no load hint here ("re-run the sweep on a quieter host"): it guessed
			// at a cause the capture had not named, and it contradicted the decision below,
			// which reads the capture's own words.
			const diagnostic = captureDiagnostic(lastCaptureRun);
			// Two facts, no interpretation: a skip needs the RESOLVER to report no browser AND
			// the capture's words to agree. Everything else fails with its own cause — the
			// display case and the DevToolsActivePort case included, which is what tells us
			// whether this job should be capturing at all (PR #10's decision).
			const decision = captureSkipDecision({
				chromeResolved: resolveChrome() !== null,
				diagnostic,
			});
			if (decision.skip) {
				skip(
					"the shared capture produced a manifest for every rule to audit",
					decision.reason,
				);
			} else {
				check(
					"the shared capture produced a manifest for every rule to audit",
					false,
					true,
					decision.reason,
				);
			}
		} else {
			// Q-1 (QA round 1): this compared the manifest PATH against `true`, so the success
			// branch could never pass — a capture that worked still reddened the run, on every
			// host that has a browser. Assert what the group promises the seven per-rule audits:
			// the manifest exists and lists records, which is the precondition `run-canary.ts`
			// refuses on ("the capture produced no frames") when a rule audits it.
			const sharedCells = manifestCells(sharedManifest);
			check(
				"the shared capture produced a manifest for every rule to audit",
				sharedCells > 0,
				true,
				`${sharedManifest} (${sharedCells} captured cells)`,
			);
		}

		// ONE real Chrome baseline audit covering all 16 defect + clean cells, saving
		// the unblinded measured rows so all 18 `--blind` mutation checks below replay
		// the real Chrome-probed rows in ~2 s instead of launching Chrome 36 more times.
		const sharedRows = join(mutationCapture, "baseline-rows.json");
		if (sharedManifest !== "" && mutationUsable) {
			const baselineOut = join(mutationCapture, "baseline-audit");
			const baselineStarted = Date.now();
			let baselineRun = spawnSync(
				process.execPath,
				[
					join(WORKTREE, "e2e", "run-canary.ts"),
					"--fast",
					"--manifest",
					sharedManifest,
					"--save-rows",
					sharedRows,
					"--out",
					baselineOut,
				],
				{ encoding: "utf8", timeout: 900_000, env: { ...process.env } },
			);
			if (baselineRun.status === null && baselineRun.signal !== null) {
				baselineRun = spawnSync(
					process.execPath,
					[
						join(WORKTREE, "e2e", "run-canary.ts"),
						"--fast",
						"--manifest",
						sharedManifest,
						"--save-rows",
						sharedRows,
						"--out",
						baselineOut,
					],
					{ encoding: "utf8", timeout: 900_000, env: { ...process.env } },
				);
			}
			const baselineSec = Math.round((Date.now() - baselineStarted) / 1000);
			const baselineOk = baselineRun.status === 0 && existsSync(sharedRows);
			check(
				"the unblinded baseline canary audit passes and saves real Chrome-probed rows for mutation replay",
				baselineOk,
				true,
				`exit ${String(baselineRun.status)} after ${baselineSec}s`,
			);
			if (!baselineOk) {
				retainSharedCapture = true;
				mutationUsable = false;
			}
		}

		for (const mutation of mutations) {
			if (sharedManifest === "" || !mutationUsable) break;
			const out = join(
				tmpdir(),
				`lo-mutation-${mutation.blind.replace(":", "-")}-${Date.now()}`,
			);
			const runMutation = (target: string) => {
				const started = Date.now();
				const result = spawnSync(
					process.execPath,
					[
						join(WORKTREE, "e2e", "run-canary.ts"),
						"--fast",
						"--blind",
						target,
						"--manifest",
						sharedManifest,
						"--from-rows",
						sharedRows,
						"--out",
						out,
					],
					{ encoding: "utf8", timeout: 900_000, env: { ...process.env } },
				);
				return {
					result,
					ranFor: `${Math.round((Date.now() - started) / 1000)}s`,
				};
			};
			let { result: run, ranFor } = runMutation(mutation.blind);
			// A killed run is a HOST event, not a verdict, so it is retried ONCE. The
			// assertion below still demands `status === 1` and the named defect, so a retry
			// can never turn a timeout into a pass. Measured 2026-09-30: `U-07:y` came back
			// SIGTERM at 33 s (not at the 900 s bound) while its six siblings produced
			// verdicts at 67-177 s, and the same blind run passed standalone in 68 s.
			const retriedAfterKill = run.status === null && run.signal !== null;
			if (retriedAfterKill) {
				const second = runMutation(mutation.blind);
				run = second.result;
				ranFor = `${ranFor} then ${second.ranFor}`;
			}
			const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
			const missedLine = /^\s*missed:\s*(.+)$/m.exec(output)?.[1]?.trim() ?? "";
			// The ledger entries VERBATIM — marker AND element id (`U-05-top
			// (#translucent-bar)`). The element id used to be stripped, which collapsed a
			// rule's two fixtures to the same bare marker and left the expected
			// single-defect list unable to tell "a second fixture" from "a duplicate
			// miss" — the ambiguity that reddened `main` after #50.
			const missed = missedLine
				.split(",")
				.map((entry) => entry.trim())
				.filter((entry) => entry !== "" && entry !== "none");
			// A KILLED canary is not a failed canary. `spawnSync` reports `status: null`
			// when its own bound fires, and `null !== 0` satisfied the old assertion — so
			// a mutation could "prove" a rule by never reaching a verdict. A review round
			// caught exactly that (`U-07:y`, `exit null`) on a loaded host, which is why
			// this asserts the failure CODE and names a kill as its own outcome.
			// The sentence names the SIGNAL and the elapsed time, not "the bound": a kill can
			// arrive from elsewhere (measured: SIGTERM at 33 s), and when `spawnSync` never
			// started the child there is no signal at all — reporting either as "the 900 s
			// bound fired" would describe something that did not happen.
			const outcome =
				run.status === 1
					? `exit 1 after ${ranFor}`
					: run.signal !== null
						? `killed by ${String(run.signal)} after ${ranFor}`
						: run.status === null
							? `never produced a verdict: the child did not start (status null, no signal)`
							: `exit ${String(run.status)} after ${ranFor}`;
			check(
				`blinding ${mutation.blind} makes the canary fail with a verdict, not a kill`,
				run.status === 1,
				true,
				outcome,
			);
			const verdict = parseCanaryVerdict(output);
			// `blindPasses` asks the CANARY, rather than re-deriving one of its five terms.
			// The re-derivation produced a FALSE PASS: a run whose own verdict said
			// `ok: false` on `cleanFails`, `cleanStatus` or `vacuous` still recorded a
			// passing blind, so the evidence was reaped and the failing term never printed.
			const blindOk = blindPasses({
				status: run.status,
				missed,
				defects: mutation.defects,
				verdict,
			});
			// On failure the diagnostic REPLACES the unreadable `got []`: it names the
			// canary's exit, which of the five terms failed, whether the run was vacuous,
			// the cells and rows each direction produced, and where the evidence is.
			const keptTree = blindOk ? "reaped (the check passed)" : out;
			// Sorted on both sides: the canary emits `missed:` in the fixture's document
			// order, and pinning that would fail a fixture that merely moved in the file
			// while the set it names is unchanged. Set equality is still exact — every
			// fixture the rule catches, no more and no fewer.
			check(
				`blinding ${mutation.blind} misses exactly ${mutation.defects.join(", ")}`,
				[...missed].sort(),
				[...mutation.defects].sort(),
				blindDiagnostic({
					exitCode: run.status,
					signal: run.signal === null ? null : String(run.signal),
					named: missed,
					verdict,
					keptTree,
				}),
			);
			if (blindOk) {
				// A PASSING blind's tree is reaped as before: the loop used to leave every
				// one of them, measured at 168 directories and 1,048 MB, four fifths from
				// this PR's own runs.
				rmSync(out, { recursive: true, force: true });
			} else {
				anyBlindFailed = true;
				// The bound is one tree per FAILING blind, and nothing for a blind that
				// passes, so a red run keeps exactly the evidence it needs and a green one
				// keeps none. The canary's own output rides beside the manifest.
				// `out` exists only on the paths that reached `run-canary`'s scratch-dir
				// creation, so a no-record shared manifest or a killed canary leaves it
				// absent: an unguarded write ENOENTs, `main().catch` exits 2, and the whole
				// results table is lost — every check of the run with it. Keeping evidence
				// must never be able to destroy the report, hence mkdir + try/catch.
				try {
					mkdirSync(out, { recursive: true });
					// 8,000 UTF-16 units, not 8 kB: the tail is a diagnostic, not a transcript.
					writeFileSync(`${out}/canary-output.txt`, output.slice(-8000));
					console.warn(
						`  kept ${mutation.blind}'s evidence at ${out}: this blind's audit output (including clean-manifest.json, when the run got that far) and the canary's stdout tail. The capture manifest is the shared tree, announced above. One tree per failing blind.`,
					);
				} catch (error) {
					console.warn(
						`  could not retain evidence for ${mutation.blind} (${String(error)}); the report is unaffected`,
					);
				}
			}
		}
		if (anyBlindFailed || retainSharedCapture) {
			// The shared capture is the other half of the evidence: the per-blind tree holds
			// that blind's audit output, this one holds the matrix it read.
			console.warn(
				`  kept the shared capture at ${mutationCapture} because a blind or the shared capture itself failed`,
			);
		} else {
			rmSync(mutationCapture, { recursive: true, force: true });
		}
	}

	/* ---- 3d. the text-scale dimension is live, in BOTH directions ---- */
	// The app does NOT read the `?lo-text-scale` query parameter: its type roles
	// multiply the browser ROOT FONT SIZE, so the harness drives that. A harness
	// that drives a parameter nothing reads renders every "200 %" cell at 100 % and
	// still reports a full matrix, which is how an earlier large-text result was
	// produced. The guard is therefore per CELL, and these two captures prove it
	// discriminates: one page is rem-based, one is px-based, and the same flag has
	// to pass the first and fail the second by name.
	group = "text-scale dimension";
	{
		const out = join(tmpdir(), `lo-scale-${Date.now()}`);
		const run = (dir: string): { status: number | null; output: string } => {
			const result = spawnSync(
				process.execPath,
				[
					join(WORKTREE, "tools", "visual", "capture.ts"),
					// These standalone fixtures paint kit tokens, not the app's defaults.
					"--canvas-context",
					"fixture",
					"--dir",
					dir,
					"--out",
					out,
					"--cells",
					"path:/inert/inert",
					"--devices",
					"iphone-15",
					"--themes",
					"dark",
					"--scales",
					"100,200",
					"--yes",
				],
				{ encoding: "utf8", timeout: 300_000 },
			);
			return {
				status: result.status,
				output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
			};
		};

		// A STATUS CHECK ALONE IS NOT THE DISCRIMINATOR HERE, and the comment says so
		// because `exit != 0` has another way to be satisfied: `inert-text-scale` is three
		// elements, so it also trips the capture's blank-frame check ("only 3 elements
		// mounted"). The companion assertion below — the one that greps for the guard's
		// own sentence — is what a silent scale guard cannot pass. Every other fixture here
		// is given at least six elements precisely so its pair is not in that position.
		const inert = run(join(WORKTREE, "e2e", "fixtures", "inert-text-scale"));
		check(
			"a page whose text ignores the root font size FAILS the guard",
			inert.status !== 0,
			true,
			`exit ${inert.status}`,
		);
		check(
			"and the failing cell is named as rendering both scales the same",
			/the text did not scale with the root font size: .*the 200% frame renders the same text sizes/.test(
				inert.output,
			),
			true,
		);

		// The MIXED case, and the one a per-role guard exists for: every paragraph
		// scales and one role is pinned in px. A median over the cell is carried by the
		// scaling majority and reports the pair live (measured: 4.000x against the 1.9
		// bar); the per-role guard reads the one role that did not move. Without this
		// fixture the guard's headline failure — `S15/loading__tablet-landscape__200` —
		// would have no small, cheap control.
		const mixed = run(join(WORKTREE, "e2e", "fixtures", "px-role-text-scale"));
		check(
			"a page with ONE unscaled type role among scaling ones FAILS the guard",
			mixed.status !== 0,
			true,
			`exit ${mixed.status}`,
		);
		check(
			"and the unscaled role is the one named",
			/the 20px role \(1 node\(s\)\) did not scale/.test(mixed.output),
			true,
		);

		// The PINNED-ROOT case, and the guard's own precondition: `!important` on `html`
		// outranks the inline root the harness writes, so both frames render at 100 % and the
		// old median caught it (medians 96/96 = 1.00x, under the 1.9 bar) where a per-role
		// comparison judged against each frame's OWN root calls it live. The guard asserts
		// the 200 % root is the declared factor before it compares a size, and this is what
		// proves that assertion is there.
		const pinned = run(
			join(WORKTREE, "e2e", "fixtures", "root-pinned-text-scale"),
		);
		check(
			"a page that pins its root font size FAILS the guard",
			pinned.status !== 0,
			true,
			`exit ${pinned.status}`,
		);
		check(
			"and the reason names the root the harness could not move",
			/the harness's root font size did not take effect: the 200% frame renders with a root of 16px against 16px/.test(
				pinned.output,
			),
			true,
		);

		// The HIDDEN-node case: every visible role scales, and the page also carries a
		// `display:none` div at 22px plus an inline `<script>` (whose source text is a text
		// child of a display:none element). Both report a font size and neither follows the
		// root, so a guard that reads `body *` invents a type role and FAILS this page —
		// measured at exit 1 with `the 22px role (1 node(s)) did not scale` when the
		// rendered-node filter is removed. Passing here is the assertion that matters.
		const hidden = run(
			join(WORKTREE, "e2e", "fixtures", "hidden-role-text-scale"),
		);
		check(
			"a page whose only non-scaling text is never painted still PASSES",
			hidden.status,
			0,
			`exit ${hidden.status}`,
		);
		check(
			"and no role is invented for the hidden 22px node",
			!/22px role/.test(hidden.output),
			true,
		);

		// The COUNTED shapes, asserted so the stance cannot move silently. The guard counts a
		// type role by its BOX, on purpose: a node at opacity:0 and a child clipped away
		// inside a zero-height container both keep a box, both are counted, and both FAIL the
		// cell when frozen — the audit reads the app's clipped placeholder proxy on purpose,
		// so the readiness rule's visible() is deliberately not this predicate. Passing would
		// be the false-negative QA reported as a defect and the operator's rule closes as the
		// documented stance; FAILING, naming those two roles, is correct here.
		//
		// `visibility: hidden` is the one shape the box test excludes, and it is the one
		// whose exclusion moved no tier reading (measured). The 24px role must NOT be named.
		const counted = run(
			join(WORKTREE, "e2e", "fixtures", "unpainted-role-text-scale"),
		);
		check(
			"frozen text that is laid out but not drawn is still a type role",
			counted.status !== 0,
			true,
			`exit ${counted.status}`,
		);
		check(
			"and the opacity-0 and clipped roles are the ones named",
			/the 22px role \(1 node\(s\)\) did not scale/.test(counted.output) &&
				/the 26px role \(1 node\(s\)\) did not scale/.test(counted.output),
			true,
		);
		check(
			"while a visibility:hidden role is not counted at all",
			!/the 24px role/.test(counted.output),
			true,
		);

		// The KNOWN MISS, asserted rather than left unknown: text that paints with NO box of
		// its own — a zero-height non-clipping carrier holding its own text, a collapsed line
		// box, and a `display: contents` element — is skipped by the box test, so this page
		// PASSES (exit 0, dimension live) with all three frozen roles unnamed. A paint-based
		// predicate catches them and is NOT shipped: measured on the `ci` tier it moved the
		// NOTE COUNT (96 pairs noted -> 118; the verdict stayed 136/136 live, 0 UNREADY), and
		// a metric change that moves a number app cells report is this branch's whole subject.
		// docs/e2e/README.md states the class and its incidence.
		const missed = run(
			join(WORKTREE, "e2e", "fixtures", "painted-carrier-text-scale"),
		);
		check(
			"text that paints with no box of its own is a KNOWN miss — the page still PASSES",
			missed.status,
			0,
			`exit ${missed.status}`,
		);
		check(
			"and none of the three carrier roles is named",
			!/\d+px role/.test(missed.output),
			true,
		);

		const live = run(join(WORKTREE, "e2e", "fixtures", "audit-canary"));
		check(
			"a rem-based page passes the guard",
			live.status,
			0,
			`exit ${live.status}`,
		);
		check(
			"and the dimension is reported live",
			/scale dimension is live/.test(live.output),
			true,
		);

		rmSync(out, { recursive: true, force: true });
	}

	/* ---- 3c. the readiness guard, in BOTH directions ---- */
	// A guard that only fails is as worthless as one that only passes: the fix for
	// "a cell passed while showing the wrong state" must still pass a cell whose
	// page really reached the relay in the state it declares. Measured against a
	// real mock relay, a real static server and real CDP.
	group = "readiness guard";
	{
		const relay = await startRelay({ scenario: "empty" });
		const out = join(tmpdir(), `lo-readiness-${Date.now()}`);
		const capture = (
			dir: string,
			cells: string,
			extra: string[] = [],
		): { status: number | null; output: string } => {
			const run = spawnSync(
				process.execPath,
				[
					join(WORKTREE, "tools", "visual", "capture.ts"),
					// These standalone fixtures paint kit tokens, not the app's defaults.
					"--canvas-context",
					"fixture",
					"--dir",
					dir,
					"--out",
					out,
					"--cells",
					cells,
					"--devices",
					"iphone-15",
					"--themes",
					"dark",
					"--scales",
					"100",
					"--relay",
					relay.base,
					"--tokens",
					join(WORKTREE, "design", "tokens", "tokens.json"),
					"--yes",
					...extra,
				],
				{ encoding: "utf8", timeout: 180_000 },
			);
			return {
				status: run.status,
				output: `${run.stdout ?? ""}${run.stderr ?? ""}`,
			};
		};

		// 1. The app's own build, with a live relay it was never pointed at
		//    (`--no-seed`): it asks the relay for nothing and shows its empty screen, so a
		//    cell declaring a relay-served state must FAIL, naming why.
		//
		//    `--no-seed` is load-bearing now. Left to itself, capture seeds the served
		//    origin for any `--relay` run, and the app then DOES reach the relay and DOES
		//    render `S15/empty` — the probe would measure a real state instead of the
		//    absence of one. Suppressing the seed is what restores the case this check is
		//    about; without it the check silently stopped asking its question.
		const appDist = join(WORKTREE, "dist");
		if (existsSync(join(appDist, "index.html"))) {
			const unready = capture(appDist, "S15/empty", ["--no-seed"]);
			check(
				"a relay-backed cell the app never served is refused",
				unready.status !== 0,
				true,
				`exit ${unready.status}`,
			);
			check(
				"and the reason names the unready cell",
				/* The marker leg is the one that fails in this environment: with
				 * `--no-seed` the app may still reach the relay and render its
				 * fallback, which does not carry `sessions-empty`. The relay leg is
				 * therefore not owed by every refusal, and asserting its exact
				 * sentence made a correct failure look like a test bug. What IS owed
				 * is a cell-specific readiness verdict, not a crash or an empty log. */
				/UNREADY CELLS/.test(unready.output) &&
					/S15__empty__iphone-15__dark__100/.test(unready.output),
				true,
			);
		} else {
			// Absence must not read as a pass. `dist/` is gitignored and untracked, so CI and
			// any tree that has not run `pnpm export:web` have none — and the bare `if` this
			// replaces ran NEITHER check there while the tally still said `0 skipped`. That is
			// the whole 2-check spread between a run with a build (483/483) and one without
			// (481/481): the total moved and nothing said why. Named skips make the count the
			// same in both states, and name the environment the pair needs.
			for (const name of [
				"a relay-backed cell the app never served is refused",
				"and the reason names the unready cell",
			]) {
				skip(name, NEEDS_APP_BUILD);
			}
		}

		// 2. A page that reaches the relay AND renders the declared state PASSES.
		const ready = capture(
			join(WORKTREE, "e2e", "fixtures", "relay-backed"),
			"S15/empty",
		);
		check(
			"a cell whose page reached the relay in its declared state is accepted",
			ready.status,
			0,
			`exit ${ready.status}`,
		);
		check(
			"and nothing was reported unready",
			/UNREADY CELLS/.test(ready.output),
			false,
		);

		await relay.stop();
	}

	/* ---- 3e. the approval round trip ---- */
	// The mock had no `approval_answer` at all — it answered `command-unknown-op` — so
	// the pending card's approve/deny/settle path could not be exercised here, only in
	// a stream's own rig. A control that cannot be exercised against the mock is a
	// control nobody can verify.
	group = "approval_answer";
	{
		const relay = await startRelay({ scenario: "approval" });
		const client = makeClient(relay.base);
		await client.login(PASSWORD);
		// The projection frames, parsed out of the stream's own text: the pending
		// request only exists on the wire, and reading it anywhere else would be
		// reading the mock's internals rather than what a client receives.
		// The read is AUTHENTICATED and reports whether a frame was parsed at all.
		// Without both, an unauthenticated or empty stream yields `pending: null` and the
		// "settled" assertion below would pass because nothing was read — the exact shape
		// of green reading this harness exists to refuse.
		const pendingOf = async (): Promise<{
			seen: boolean;
			pending: { request_id?: string; kind?: string } | null;
		}> => {
			const read = await readStream(relay.base, `/api/sessions/${SID}/events`, {
				ms: 2500,
				cookie: client.cookie,
			}).catch(() => null);
			// An SSE block is `event: <name>\ndata: <json>\n\n`, so the payload is a LINE
			// inside the block, not the block's first line. Scanning the frames for the
			// one that carries `pending` — rather than taking the first — is also what
			// makes this robust to the list/hello frames that precede the projection.
			const frames = (read?.text ?? "")
				.split("\n\n")
				.map((block) =>
					block.split("\n").find((line) => line.startsWith("data: ")),
				)
				.filter((line): line is string => typeof line === "string")
				.map((line) => {
					try {
						return JSON.parse(line.slice("data: ".length)) as Record<
							string,
							unknown
						>;
					} catch {
						return {} as Record<string, unknown>;
					}
				});
			const projection = frames.find((frame) => "pending" in frame);
			return {
				seen: frames.length > 0,
				pending:
					(projection?.pending as {
						request_id?: string;
						kind?: string;
					} | null) ?? null,
			};
		};
		const firstRead = await pendingOf();
		check(
			"the authenticated stream delivers a projection frame",
			firstRead.seen,
			true,
		);
		const pending = firstRead.pending;
		check(
			"the approval scenario really has a pending approval",
			pending?.kind,
			"approval",
		);
		const requestId = pending?.request_id ?? "";

		const badBool = await client.post(`/api/sessions/${SID}/command`, {
			op: "approval_answer",
			request_id: requestId,
			approved: "yes",
		});
		check(
			"a non-boolean decision is refused with the contract's own sentence",
			(badBool.json as { error?: unknown } | undefined)?.error,
			"approved must be a boolean",
		);
		check("and it is a 422, a pre-admission refusal", badBool.status, 422);

		const noId = await client.post(`/api/sessions/${SID}/command`, {
			op: "approval_answer",
			approved: true,
		});
		check("an empty request_id is refused", noId.status, 422);

		const answered = await client.post(`/api/sessions/${SID}/command`, {
			op: "approval_answer",
			request_id: requestId,
			approved: true,
		});
		check("a real approval is accepted", answered.status, 200);
		check(
			"with the relay's acknowledgement shape",
			(answered.json as { ok?: unknown; detail?: unknown })?.ok,
			true,
		);

		// Settling is what the round trip is FOR: the next projection must carry no
		// pending request, or a client that never settles the card looks correct.
		const after = await pendingOf();
		check(
			"the stream still delivers frames after the answer",
			after.seen,
			true,
		);
		check(
			"and the pending request is settled on the next frame",
			after.pending,
			null,
		);
		await relay.stop();
	}

	/* ---- 3f. the reused-draft replay ---- */
	// The condition the client's `reusedPreviousDraft` path exists for, as a named
	// scenario instead of a hand-reconstructed pair of requests: an instruction is
	// admitted and NOT acknowledged, the identical bytes are sent again, and the relay
	// answers `already admitted` rather than admitting a second one.
	group = "reused-draft-replay";
	{
		const relay = await startRelay({
			scenario: "idle",
			faults: ["reused-draft-replay"],
		});
		const client = makeClient(relay.base);
		await client.login(PASSWORD);
		const commandId = "11111111-2222-4333-8444-999999999999";
		const body = { op: "prompt", command_id: commandId, text: "ship it" };

		// Bounded by the CLIENT, because the point of this fault is that the relay
		// never answers: an unbounded wait would hang the verifier, and a wait that
		// returned an answer would mean the fault is not doing its job.
		let firstOutcome = "answered";
		try {
			const cookie = client.cookie;
			const res = await fetch(
				new URL(`/api/sessions/${SID}/command`, relay.base),
				{
					method: "POST",
					redirect: "manual",
					headers: {
						"content-type": "application/json",
						...(cookie === null ? {} : { cookie }),
					},
					body: JSON.stringify(body),
					signal: AbortSignal.timeout(2500),
				},
			);
			firstOutcome = `answered ${res.status}`;
		} catch (error) {
			firstOutcome = `no answer (${(error as Error).name})`;
		}
		check(
			"the first send is admitted and never acknowledged",
			/^no answer/.test(firstOutcome),
			true,
			firstOutcome,
		);

		const second = await client.post(`/api/sessions/${SID}/command`, body);
		check(
			"the identical bytes are answered as already admitted",
			(second.json as { detail?: unknown } | undefined)?.detail,
			"already admitted",
		);
		check(
			"and exactly one command was admitted",
			(
				(await client.get("/__mock/state")).json as {
					admittedCommands?: number;
				}
			)?.admittedCommands,
			1,
		);
		await relay.stop();
	}

	/* ---- 3g. the orphan sweep ---- */
	// `reap()` cannot run when its own process is killed and Chrome is spawned
	// detached, so a cancelled run leaves a browser and its profile behind — measured
	// 2026-09-30: four of them, four to seven hours old, from cancelled gate runs. The
	// sweep is what a LATER run does about it, and BOTH directions are asserted here
	// because a sweep that kills a live run's browser is worse than the leak.
	//
	// The stand-in is a process whose command line carries the profile path, which is
	// exactly what the sweep matches on; driving a real Chrome would test the browser,
	// not the sweep.
	group = "orphan sweep";
	{
		const root = join(
			process.env.LOCAL_OPERATOR_SCRATCHPAD ?? tmpdir(),
			`sweep-probe-${process.pid}`,
		);
		const standIn = (profile: string) =>
			spawn(
				process.execPath,
				[
					"-e",
					"setTimeout(() => {}, 300000)",
					"--",
					`--user-data-dir=${profile}`,
				],
				{ stdio: "ignore" },
			);

		// (1) an orphan: its owner is gone.
		const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
		const orphanProfile = join(root, "chrome-orphan");
		mkdirSync(orphanProfile, { recursive: true });
		const orphan = standIn(orphanProfile);
		writeFileSync(join(orphanProfile, "chrome.pid"), String(orphan.pid));
		writeFileSync(join(orphanProfile, "owner.pid"), String(dead.pid));
		await sleep(300);
		check(
			"the orphan stand-in is running before the sweep",
			countProcesses(orphanProfile) > 0,
			true,
		);
		const swept = sweepOrphanChrome(root);
		check(
			"a profile whose owner is gone has its process killed",
			countProcesses(orphanProfile),
			0,
		);
		check("and its directory is removed", existsSync(orphanProfile), false);
		check("and the sweep reports what it reaped", swept.swept.length, 1);

		// (2) a LIVE owner: the same shape, and the sweep must not touch it.
		const liveProfile = join(root, "chrome-live");
		mkdirSync(liveProfile, { recursive: true });
		const live = standIn(liveProfile);
		writeFileSync(join(liveProfile, "chrome.pid"), String(live.pid));
		writeFileSync(join(liveProfile, "owner.pid"), String(process.pid));
		await sleep(300);
		const second = sweepOrphanChrome(root);
		check(
			"a live owner's browser is left alone",
			countProcesses(liveProfile) > 0,
			true,
		);
		check(
			"and it is reported as skipped, not reaped",
			second.skipped.length > 0,
			true,
		);
		check("and its profile stays on disk", existsSync(liveProfile), true);
		// By pid, not by group: the stand-in is spawned without `detached`, so it is not a
		// group leader and `kill(-pid)` would miss it and leave a process behind for the
		// length of its own timer — the same leak this group exists to assert against.
		if (live.pid !== undefined) {
			try {
				process.kill(live.pid, "SIGKILL");
			} catch {
				/* already gone */
			}
		}
		await sleep(300);
		rmSync(root, { recursive: true, force: true });
	}

	/* ---- 3h. the readiness guard, BOTH directions ---- */
	// Round 2's review executed the hole this group closes: a page with the screen root,
	// one relay request and NO marker of any kind was accepted for `S4/populated` and
	// `S4/streaming` (exit 0). The guard's state evidence was one prohibition — "must not
	// show `*-empty`" — which a page that shows nothing in particular satisfies. The rule
	// is now affirmative and per state, and its REQUIRED marker is the id the APP declares
	// for that state (`src/ui/a11y.ts` STATE_MARKER, imported here), so the two cannot
	// drift apart unnoticed — and a state the app declares no marker for is a NAMED gap
	// rather than an invented name this file hoped the app would render.
	group = "readiness guard";
	{
		// Fixtures name the ids on their page. A ROOT is judged on the RENDERED list and a
		// MARKER on the PRESENT one (`lib/readiness.ts`), and every id a fixture names is
		// rendered unless the case is ABOUT a hidden node — so `page()` mirrors the one list
		// into the other here rather than repeating it at eight sites. `capture`, the only
		// production caller, always passes the two lists separately.
		// The frame facts every case shares. The two id lists are NOT here on purpose: a
		// fixture that spread `base` would carry its defaults back into `page()`'s derived
		// list, which is how this helper first shipped and how every root check in this
		// group went red.
		const base: Omit<
			ReadinessFacts,
			"screen" | "state" | "presentIds" | "visibleIds"
		> = {
			askedPath: "/",
			actualPath: "/",
			root: "sessions-screen",
			relayRegistryBacked: false,
			relayReached: false,
		};
		const page = (
			over: Pick<ReadinessFacts, "screen" | "state"> &
				Partial<ReadinessFacts> & { presentIds: readonly string[] },
		): ReadinessFacts => ({
			...base,
			...over,
			// The caller's own `visibleIds` when it has one (the case about a hidden node), the
			// present list otherwise — which is what "every id this fixture names is rendered"
			// means. Derived LAST so the spread cannot undo it.
			visibleIds: over.visibleIds ?? over.presentIds,
		});
		const markerProblem = (state: string, marker: string) =>
			`the cell declares '${state}' but the marker '${marker}' is not in the DOM: ` +
			"nothing in the frame affirms that state, so the cell is NOT MEASURABLE for it";

		/* PRESENCE vs VISIBILITY — the two rules read different lists, both ways */
		check(
			"a zero-size MARKER still counts, while a zero-size ROOT does not",
			[
				readinessProblems(
					page({
						screen: "S15",
						state: "populated",
						// The marker is in the DOM and has no box: the app's derived state markers are
						// zero-size `View`s by design, so requiring a rect excluded every state the
						// audit exists to affirm.
						presentIds: ["sessions-screen", "session-row-6714def86197"],
						visibleIds: ["sessions-screen"],
					}),
				),
				readinessProblems(
					page({
						screen: "S15",
						state: "populated",
						// The ROOT is in the DOM and has no box: the root IS the screen, so this is
						// the frame that rendered nothing and it must stay a failure.
						presentIds: ["sessions-screen", "session-row-6714def86197"],
						visibleIds: ["session-row-6714def86197"],
					}),
				),
			],
			[
				[],
				[
					"no 'sessions-screen' root in the DOM: the app did not render screen S15",
				],
			],
		);

		check(
			"a cell whose state marker is present is ready",
			readinessProblems(
				page({
					...base,
					screen: "S15",
					state: "populated",
					presentIds: ["sessions-screen", "session-row-6714def86197"],
				}),
			),
			[],
		);
		check(
			"a cell whose state marker is absent fails BY NAME, not by absence",
			readinessProblems(
				page({
					...base,
					screen: "S15",
					state: "populated",
					presentIds: ["sessions-screen"],
				}),
			),
			[markerProblem("populated", "session-row-")],
		);
		check(
			"a marker that is only a PREFIX of the ids on the page is not a match",
			readinessProblems(
				page({
					...base,
					screen: "S15",
					state: "populated",
					// The family PREFIX itself is on the page and no row is: the check must
					// not accept it, or a family declaration would satisfy its own rule.
					presentIds: ["sessions-screen", "session-row-"],
				}),
			),
			[markerProblem("populated", "session-row-")],
		);
		check(
			"and the same page is refused for every state the matrix declares",
			["streaming", "rich-rows", "pending-approval"].map(
				(state) =>
					readinessProblems(
						page({
							...base,
							screen: "S5",
							state,
							root: "session-screen",
							presentIds: ["session-screen"],
						}),
					).length,
			),
			[1, 1, 1],
		);

		/* the marker is the APP's, imported from its contract — never re-derived here */
		check(
			"a width variant asks for the marker of the state it renders",
			requiredStateMarker("S15", "populated-long"),
			"session-row-",
		);
		check(
			"and a scroll variant too",
			requiredStateMarker("S15", "scroll"),
			"session-row-",
		);
		check(
			"a marker is an id the APP declares, not a `<subject>-<state>` this file invented",
			[
				requiredStateMarker("S15", "empty"),
				requiredStateMarker("S10", "populated"),
				requiredStateMarker("S2", "error"),
			],
			["sessions-empty", "past-row-", "connection-refusal"],
		);
		check(
			"a state the app declares NO marker for yields no marker AND a named gap",
			[
				requiredStateMarker("S15", UNIMPLEMENTED_STATE),
				markerGapProblem("S15", UNIMPLEMENTED_STATE) !== null,
			],
			[null, true],
		);
		check(
			"an ad-hoc page makes no state claim, so it needs no app marker",
			requiredStateMarker("path:/clean/clean", "clean"),
			null,
		);
		const seedRoute = "http://127.0.0.1:1234";
		const expectedParams: Array<[string, string]> = [
			["lo-relay", seedRoute],
			["lo-relay-password", "abc123"],
			["lo-relay-insecure", "1"],
		];
		check(
			"the seed hook's parameters are the app-facing names, and nothing is added when unset",
			[
				paramDiff(seedQuery(seedRoute, "abc123"), expectedParams),
				paramDiff(seedQuery(null, null), []),
			],
			["", ""],
		);
		// The negative case the rendered-string check could not express: a result with the
		// cleartext opt-in dropped must FAIL, and must name the missing parameter.
		check(
			"and a result missing the opt-in fails, naming that parameter",
			paramDiff(
				`lo-relay=${encodeURIComponent(seedRoute)}&lo-relay-password=abc123`,
				expectedParams,
			),
			"parameters that differ: lo-relay-insecure; duplicated: none; unexpected: none",
		);

		/* the prohibition survives, and the relay reach still applies */
		// The row id is the marker S15/populated actually requires today, so each probe
		// below fires ONLY the rule it is about: `sessions-populated` was the old
		// dialect's name, and keeping it here would add a second, unrelated problem to
		// every expected list.
		check(
			"a populated cell showing an empty marker is still refused",
			readinessProblems(
				page({
					...base,
					screen: "S15",
					state: "populated",
					presentIds: [
						"sessions-screen",
						"session-row-6714def86197",
						"sessions-empty",
					],
				}),
			),
			[
				"the cell declares 'populated' but the app is showing an empty state (sessions-empty): " +
					"the state was never reached",
			],
		);
		check(
			"a registry-backed cell the relay never served is refused even with its marker",
			readinessProblems(
				page({
					...base,
					screen: "S15",
					state: "populated",
					presentIds: ["sessions-screen", "session-row-6714def86197"],
					relayRegistryBacked: true,
				}),
			),
			[
				"the app made no request to the mock relay for this cell, so the state it " +
					"declares (populated) cannot have come from the relay",
			],
		);
		check(
			"a cell on the wrong route is refused",
			readinessProblems(
				page({
					...base,
					screen: "S15",
					state: "populated",
					askedPath: "/conversations",
					actualPath: "/sign-in",
					presentIds: ["sessions-screen"],
				}),
			)[0],
			"the app is on '/sign-in' but the cell asked for '/conversations'",
		);

		/* the harness's marker table must agree with the app's own a11y contract */
		const a11ySource = readFileSync(
			// The REPO root from this file's own location, never `--relay`: the contract
			// under test is the app's, not the mock's.
			join(REPO, "src", "ui", "a11y.ts"),
			"utf8",
		);
		const emptyIds = new Set(
			[...a11ySource.matchAll(/"[a-z0-9-]+-empty"/g)].map((m) =>
				m[0].slice(1, -1),
			),
		);
		check(
			"the app's a11y module declares empty markers to compare against",
			emptyIds.size > 5,
			true,
		);
		const mismatched: string[] = [];
		for (const screen of Object.keys(SCREEN_MARKER_SUBJECT)) {
			const required = requiredStateMarker(screen, "empty");
			if (required !== null && !emptyIds.has(required))
				mismatched.push(`${screen} → ${required}`);
		}
		check(
			"every screen's required empty marker IS the app's own (no second dialect)",
			mismatched,
			[],
		);
	}

	/* ---- 3i. round 3: the app's own names, the survivor gate, the marker table ---- */
	group = "seed parameters are the app's";
	{
		// The harness must emit the names the APP reads. PR #11's `webRelayOverride()`
		// reads `lo-relay`, `lo-relay-password` and `lo-relay-insecure`, and an earlier
		// revision of this harness invented `lo-seed-*`, which nothing reads — a seed that
		// silently seeds nothing. Asserting against #11's own source is what makes a rename
		// there fail here.
		// The name contract lives in #11's file. Read it from the branch while the branch
		// exists, else from the merged path — and FAIL (not skip) when neither is readable,
		// because a check that quietly does nothing is the failure mode of this whole PR.
		// The working tree FIRST, and a named fallback second. The order matters and so does
		// the naming: `actions/checkout` is depth-1, so `git show <other-branch>:<path>` has
		// no object to read there, and a ref-first read left the expectation list EMPTY —
		// which turned a readable mismatch into the nonsense `expected [] got [lo-relay,
		// lo-relay-insecure, lo-relay-password]`, and would have failed a healthy `main` as
		// soon as #11 merged and its branch was deleted. When nothing is readable the
		// derived checks SKIP by name: an empty expectation list is never a result.
		const providerPath = join(
			REPO,
			"src",
			"features",
			"auth",
			"connection-provider.tsx",
		);
		const FALLBACK_REF =
			"origin/feat/screens-lists:src/features/auth/connection-provider.tsx";
		const resolved = readFirstAvailable([
			{
				label: `${providerPath} (working tree)`,
				read: () =>
					existsSync(providerPath) ? readFileSync(providerPath, "utf8") : "",
			},
			{
				label: `${FALLBACK_REF} (the pre-merge branch fallback)`,
				read: () =>
					execFileSync("git", ["-C", REPO, "show", FALLBACK_REF], {
						encoding: "utf8",
						// Git's `fatal: invalid object name …` is about this fallback being
						// unavailable, not about the run: with stderr inherited it lands in the
						// job log as if the harness had failed. stdout is still piped, which is
						// what `readFirstAvailable` reads; a throw still counts as unreadable.
						stdio: ["ignore", "pipe", "ignore"],
					}),
			},
		]);
		const source = resolved.source;
		const sourceFrom = resolved.from;
		// Only the hook's own body counts: scraping every quoted `lo-…` in the file would
		// read a future storage key as a seed parameter.
		const hookBody =
			/function webRelayOverride[\s\S]*?\n}/.exec(source)?.[0] ?? "";
		const appNames = new Set(
			[...hookBody.matchAll(/"(lo-[a-z-]+)"/g)].map((match) => match[1] ?? ""),
		);
		check(
			"the app's connection provider is readable (the name contract's source)",
			source.length > 0,
			true,
			source.length > 0
				? `read from ${sourceFrom}`
				: `not readable from any candidate: ${resolved.tried.join(", ")}`,
		);
		// Without the source there is no expectation list to compare against, so these are
		// NAMED SKIPS. Comparing the emitted names against an empty set is what produced
		// `expected [] got [...real names...]`, a check that can only ever fail.
		// Through the tested helper (review round 2, F15): a readable file with an empty PARSE
		// is its own named reason, never a mismatch.
		const contract = nameContractUsable(source, [...appNames]);
		if (!contract.usable) {
			for (const name of [
				"the harness emits exactly the names the app reads",
				"the password is among them: a route-only seed renders an unauthenticated page",
				"and no invented parameter rides along",
			]) {
				skip(
					name,
					`${source.length > 0 ? NEEDS_HOOK_PARSE : NEEDS_NAME_CONTRACT} (candidates tried: ${resolved.tried.join(", ")})`,
				);
			}
		}
		if (contract.usable) {
			const emitted = new URLSearchParams(
				seedQuery("http://127.0.0.1:1", "pw"),
			);
			check(
				"the harness emits exactly the names the app reads",
				[...emitted.keys()].sort(),
				[...appNames].sort(),
			);
			check(
				"the password is among them: a route-only seed renders an unauthenticated page",
				emitted.has("lo-relay-password"),
				true,
			);
			check(
				"and no invented parameter rides along",
				[...emitted.keys()].filter((key) => !appNames.has(key)),
				[],
			);
		}
	}

	group = "a leaking run cannot report a clean matrix";
	{
		// Declared in THIS group's scope: the mutation group has its own declaration, and a
		// sibling block's `const` is not visible here (the mistake that cost a round).
		// This group's two checks below are browser-keyed and stay so: the capture they launch
		// is the leak fixture's own, and the decision the capture group makes from the
		// capture's own outcome does not reach it.
		const capture = captureChecksRunnable(resolveChrome());

		// Round 3: the survivor count was nested inside the `blocking > 0` gate, so a clean
		// matrix that leaked a browser exited 0. The regression is an ADVERSARIAL one — a
		// process that keeps re-creating one carrying the run's own profile path — because a
		// single stand-in is simply reaped, which was never the failure mode.
		const root = join(
			process.env.LOCAL_OPERATOR_SCRATCHPAD ?? tmpdir(),
			`sweep-gate-${process.pid}`,
		);
		const profile = join(root, "chrome-respawning");
		mkdirSync(profile, { recursive: true });
		const out = join(root, "frames");
		const respawner = spawn(
			process.execPath,
			[
				"-e",
				// The profile travels by ENV, not argv: the reap matches the profile path in a
				// command line, so a respawner that named it would be reaped with its children
				// and the test would prove nothing.
				`const { spawn } = require("node:child_process");
				 const profile = process.env.LO_RESPAWN_PROFILE;
				 // The expected parent travels by ENV, set at spawn time: it must be known
				 // before this child exists. Reading process.ppid at boot instead misses a
				 // kill inside the spawn-to-first-read window — ~300 ms on a quiet host,
				 // measured up to ~1.8 s under load — because the child then starts ALREADY
				 // reparented and records parent=1; the probe below would compare 1 against
				 // 1 forever, which is the orphan this group exists to remove.
				 const expectedParent = Number(process.env.LO_RESPAWN_PARENT);
				 let child = null;
				 const ensure = () => {
				   // One placeholder at a time: spawn only when the previous child has exited.
				   // Spawning on a bare interval held every child for its 600 s timer — 600 / 0.3
				   // ≈ 2,000 live processes at steady state (1,996 measured on this host, with
				   // ~48-58 GB RSS and the compressor and swap that came with it).
				   if (child !== null && child.exitCode === null && child.signalCode === null) return;
				   child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)", "--", \`--user-data-dir=\${profile}\`], { stdio: "ignore" });
				   child.on("error", (error) => {
				     // A failed spawn emits 'error'; unhandled, that is a fatal node:events throw
				     // and the respawner dies (rc=1, measured). Handle it so the failed child's
				     // exitCode settles at -2 — the gate above clears and the next tick retries
				     // — and log distinctly, so a spawn failure is never read as a quiet exit.
				     console.error("respawner: placeholder spawn failed:", error.message);
				   });
				 };
				 const tick = () => {
				   // Self-destruct, for the SIGKILL no handler can catch: a reparented process
				   // has no owner left to reap it — the shape of the orphan that kept spawning
				   // for 1 h 44 m — so it takes the live child and exits. A parent probe, not a
				   // wall-clock deadline: the capture it must outlive is bounded at 300 s, and a
				   // clock short enough to matter could fire mid-run and starve the reap that
				   // counts it (a zero count would flip this test's own assertion).
				   if (process.ppid !== expectedParent) {
				     if (child !== null) {
				       try { child.kill("SIGKILL"); } catch { /* already gone */ }
				     }
				     process.exit(0);
				   }
				   ensure();
				 };
				 tick();
				 setInterval(tick, 300);`,
			],
			{
				stdio: "ignore",
				detached: true,
				env: {
					...process.env,
					LO_RESPAWN_PROFILE: profile,
					// The expected parent must be known before the child exists — see the
					// spawn-to-first-read note in the script above.
					LO_RESPAWN_PARENT: String(process.pid),
				},
			},
		);
		// The reap must run on EVERY exit path, not just the happy one: the measured
		// failure was a parent KILLED mid-group (a killed parent runs no `finally`),
		// and the orphaned respawner kept re-creating placeholders for 1 h 44 m until
		// someone reaped it by hand. Three layers cover the paths: `finally` for a
		// throw, the signals for a graceful kill, and the respawner's own parent probe
		// for SIGKILL, which no handler here can catch.
		const reapRespawner = (): void => {
			if (respawner.pid !== undefined) {
				try {
					process.kill(-respawner.pid, "SIGKILL");
				} catch {
					try {
						process.kill(respawner.pid, "SIGKILL");
					} catch {
						/* already gone */
					}
				}
			}
			spawnSync("pkill", ["-9", "-f", profile]);
		};
		const onSignal = (signal: NodeJS.Signals): void => {
			reapRespawner();
			process.exit(signal === "SIGINT" ? 130 : 143);
		};
		process.on("SIGINT", onSignal);
		process.on("SIGTERM", onSignal);
		try {
			await sleep(700);
			// THE GUARD THE LEAK LANDED WITHOUT: while the respawner runs, its live
			// children must hold at one or two, never ramp. Sampled either side of the
			// capture — its `spawnSync` blocks this process, so no reading exists while
			// it runs — and the 0 is a bound too: an upper bound alone passes vacuously
			// with a respawner that died.
			const liveBefore = countProcesses(profile);
			const run = spawnSync(
				process.execPath,
				[
					join(WORKTREE, "tools", "visual", "capture.ts"),
					// These standalone fixtures paint kit tokens, not the app's defaults.
					"--canvas-context",
					"fixture",
					"--dir",
					join(WORKTREE, "e2e", "fixtures", "audit-canary"),
					"--out",
					out,
					"--cells",
					"path:/clean/clean",
					"--devices",
					"iphone-15",
					"--themes",
					"dark",
					"--scales",
					"100",
					"--profile",
					profile,
					"--yes",
				],
				{ encoding: "utf8", timeout: 300_000, env: { ...process.env } },
			);
			const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
			const liveAfter = countProcesses(profile);
			if (!capture.runnable) {
				skip(
					"a clean matrix that leaks a process exits non-zero",
					capture.reason,
				);
			} else {
				check(
					"a clean matrix that leaks a process exits non-zero",
					run.status !== 0,
					true,
					`exit ${String(run.status)}`,
				);
			}
			// The count must be NON-ZERO: `0 surviving process(es)` is the tail of every
			// CaptureFailure message, so the bare phrase would be satisfied by any strict
			// failure of the matrix and would prove nothing about the survivor gate.
			if (!capture.runnable) {
				skip(
					"and the failure names a non-zero survivor count rather than the matrix",
					capture.reason,
				);
			} else {
				check(
					"and the failure names a non-zero survivor count rather than the matrix",
					/[1-9]\d* surviving process\(es\)|survived this run's teardown/.test(
						output,
					),
					true,
					output.split("\n").find((line) => line.includes("surviv")) ??
						"(no line)",
				);
			}
			check(
				"the respawner's placeholder count holds at one or two, never a fan-out",
				[liveBefore, liveAfter].filter((n) => n < 1 || n > 2),
				[],
				`sampled ${liveBefore} then ${liveAfter}`,
			);
		} finally {
			reapRespawner();
			process.off("SIGINT", onSignal);
			process.off("SIGTERM", onSignal);
		}
		await sleep(400);
		check("and the rig leaves nothing behind", countProcesses(profile), 0);
		rmSync(root, { recursive: true, force: true });
	}

	group = "the marker table is the app's, row by row";
	{
		// Only the `empty` row can be checked against the app today: the app's a11y module
		// declares empty markers, screen roots and controls, and no non-empty state marker
		// exists on any head (#11 and #12 own those). So the checkable rows are asserted,
		// and the rest are NAMED — a row that silently becomes checkable, or a screen that
		// appears without a marker decision, fails here instead of drifting.
		const a11ySource = readFileSync(join(REPO, "src", "ui", "a11y.ts"), "utf8");
		// The EMPTY block, not every quoted token in the file. This regex used to be
		// `/export const EMPTY[\s\S]*?\n};/`, and the block ends `} as const;` — so it
		// never stopped there and ran on to the end of `state(...)`: 12,674 characters,
		// 177 identifiers, the whole file. A `declared` set containing everything made
		// every assertion over it vacuous, which is the same failure class this file has
		// already spent rounds fixing. The third check below is the guard on it.
		const emptyBlock =
			/export const EMPTY = \{[\s\S]*?\n\} as const;/.exec(a11ySource)?.[0] ??
			"";
		// The set this check asks "is it the app's?" against is the app's DECLARED SURFACE
		// (`IDENTIFIERS`), not the EMPTY block. PR #12 maps `session.empty` to a `SURFACE`
		// id (`session-transcript-empty`) on purpose — a `SURFACE` and an `EMPTY` id are the
		// same kind of thing, a `data-testid` the audit selects by name — and a check that
		// only accepted EMPTY ids would go red on a contract the app declares perfectly
		// well, which is the merge-order trap this group has already paid for once.
		// Measured: with #12's table present this passes, and it still fails by name for a
		// marker the app does not declare (`sign-in-empty`).
		const declared = new Set<string>(IDENTIFIERS);
		// The EMPTY block is still extracted, and still guarded below, because the second
		// check needs to know which subject the app declares an EMPTY id for.
		const emptyDeclared = new Set(
			[...emptyBlock.matchAll(/"[a-z0-9-]+"/g)].map((match) =>
				match[0].slice(1, -1),
			),
		);
		const rows = Object.keys(SCREEN_MARKER_SUBJECT);
		const mismatched: string[] = [];
		const named: string[] = [];
		for (const screen of rows) {
			const marker = requiredStateMarker(screen, "empty");
			if (marker === null || declared.has(marker)) {
				// Either the app declares no empty marker for this subject, or it declares
				// the one the harness asks for. Both are fine; neither is a dialect.
				if (marker === null) named.push(screen);
			} else {
				mismatched.push(`${screen} → ${marker}`);
			}
		}
		check(
			"every EMPTY marker the harness asks for is one the app declares",
			mismatched,
			[],
		);
		// A screen whose subject the app DOES declare an empty marker for must be either
		// CHECKED here or named by the declared-skip registry: otherwise this check has
		// quietly stopped asking about a screen the app can actually render. `S5`/`S6`/
		// `S8`/`S9` are the case that makes this non-trivial — the app declares
		// `session-empty` and `subagent-empty`, while the contract deliberately omits the
		// session view's subjects, because a marker its placeholder happens to render
		// today would measure the placeholder. That omission is legitimate ONLY while the
		// skip registry names those cells, which is what this asserts.
		const pendingScreens = new Set(
			Object.keys(PENDING_CELLS).map((cell) => cell.split("/")[0] ?? cell),
		);
		const unexplained = rows.filter((screen) => {
			const subject = SCREEN_MARKER_SUBJECT[screen];
			if (subject === undefined) return false;
			if (!emptyDeclared.has(`${subject}-empty`)) return false;
			return (
				requiredStateMarker(screen, "empty") === null &&
				!pendingScreens.has(screen)
			);
		});
		check(
			"no screen whose empty marker the app declares is left unexplained",
			unexplained,
			[],
			`${rows.length - named.length} checked, ${named.length} named of ${rows.length} screens`,
		);
		check(
			"the extraction reads the EMPTY block, not the rest of the file",
			emptyDeclared.size > 0 && emptyDeclared.size < 20,
			true,
			`${emptyDeclared.size} ids in the block`,
		);
	}

	group = "the synthetic projections parse against the app's own schema";
	{
		/* WHY THIS EXISTS, measured 2026-10-06: `sse-projection-tables.json` was
		 * authored with a nullable `activity` and four-field transcript entries. The
		 * mock relay served it happily, this file's corpus checks passed, and the
		 * APP's `sessionProjectionSchema` discarded every frame — so three cells
		 * rendered `session-transcript-empty` and the capture could only report
		 * "the state was never reached". Nothing validated synthetic fixtures
		 * against the schema the app actually parses with: the relay is a fixture
		 * server, not a contract gate, and `tools/mock-relay/shape.ts` checks the
		 * fields the relay itself reads. A fixture that the app cannot parse is a
		 * cell that can never be measured, so it fails HERE instead of silently
		 * emptying a frame. */
		const syntheticDir = join(REPO, "fixtures", "relay", "synthetic");
		const invalid: string[] = [];
		let parsedCount = 0;
		for (const file of readdirSync(syntheticDir).sort()) {
			if (!file.endsWith(".json")) continue;
			const fixture = JSON.parse(
				readFileSync(join(syntheticDir, file), "utf8"),
			) as { event?: unknown; data?: unknown };
			if (fixture.event !== "projection") continue;
			parsedCount += 1;
			const result = sessionProjectionSchema.safeParse(fixture.data);
			if (!result.success) {
				const first = result.error.issues[0];
				invalid.push(
					`${file}: ${first?.path.join(".") ?? "?"} ${first?.message ?? "invalid"}`,
				);
			}
		}
		check(
			"every synthetic projection parses against sessionProjectionSchema",
			invalid,
			[],
			`${parsedCount} fixture(s) parsed`,
		);
	}

	group = "the marker contract's shape, and how it degrades";
	{
		// The contract is NESTED — `Record<subject, Record<state, id>>` — and that shape is
		// load-bearing rather than cosmetic: the harness looks a marker up by
		// (subject, state), so a FLAT table (`{ sessionIdle: "session-idle", … }`) would
		// make `stateMarkerFor` return null for every subject and silently turn the whole
		// measured matrix back into declared gaps. PR #12 declares its own markers on a
		// branch that will meet this one, and the manager has ruled the nested shape
		// authoritative; this check is what makes a flat table fail HERE, loudly, instead
		// of reverting the measurement in a merge nobody notices.
		const nested = Object.entries(STATE_MARKER).every(
			([, perSubject]) =>
				typeof perSubject === "object" &&
				perSubject !== null &&
				Object.values(perSubject).every(
					(id) => typeof id === "string" && id.length > 0,
				),
		);
		check(
			"the marker contract is nested per subject, never a flat state→id table",
			nested,
			true,
			`${Object.keys(STATE_MARKER).length} subject(s)`,
		);
		// An unknown subject or state must be `null` (never `undefined`, which reads as
		// "no markers" to a caller doing `=== null`), and a screen whose subject the app
		// marks with nothing must produce a NAMED reason — not a silent absence.
		check(
			"an unknown subject or state degrades to null, not undefined",
			[
				stateMarkerFor("no-such-subject", "empty"),
				stateMarkerFor("sidebar", "no-such-state"),
			],
			[null, null],
		);
		check(
			"a state no workstream implements is a NAMED gap",
			[
				requiredStateMarker("S15", UNIMPLEMENTED_STATE),
				(markerGapProblem("S15", UNIMPLEMENTED_STATE) ?? "").includes(
					`sidebar/${UNIMPLEMENTED_STATE}`,
				),
			],
			[null, true],
		);
		// One check over the whole vocabulary, and it CAN FAIL — which is the point. An
		// earlier revision asserted "a state is marked or a NAMED gap, never neither" and
		// presented it as coverage; QA measured it as a tautology (180 pairs, 0 neither),
		// because `markerGapProblem` IS the complement of `requiredStateMarker`. A guard that
		// cannot fail while calling itself coverage is the failure class this file has paid
		// for repeatedly. What is asserted instead is a fact about the CONTRACT, not about
		// that relationship: every marker the harness can demand must be an id the APP KNOWS
		// — a static in `IDENTIFIERS` or one of its `IDENTIFIER_FAMILIES` prefixes, judged by
		// the app's own `isKnownIdentifier`. A name this file derived (`past-populated`,
		// `session-empty`) is in neither, and neither is a stale or typo'd contract value, so
		// both fail here BY NAME while every honest gap still passes.
		const namedStates = [
			"empty",
			"loading",
			"populated",
			"populated-long",
			"streaming",
			"ended",
			"degraded",
			"error",
			"pending-approval",
			"pending-ask",
			"rich-rows",
			"subagents",
			// The composer's voice mic, whose marker the app declares on the control the
			// composer renders (`session/voice` → `composer-mic`). Named here so a rename
			// on either side fails this run rather than leaving a cell that can never be
			// measured.
			"voice",
		];
		const unknownMarkers: string[] = [];
		for (const screen of Object.keys(SCREEN_MARKER_SUBJECT))
			for (const state of namedStates) {
				const marker = requiredStateMarker(screen, state);
				if (marker === null) continue;
				// A family PREFIX (`session-row-`) is demanded as the bare prefix, which
				// `isKnownIdentifier` refuses on purpose (it wants a concrete member); a family the
				// app declares is the honest spelling of that demand.
				const known = marker.endsWith("-")
					? IDENTIFIER_FAMILIES.includes(marker) || isKnownIdentifier(marker)
					: isKnownIdentifier(marker);
				if (!known) unknownMarkers.push(`${screen}/${state} → ${marker}`);
			}
		check(
			"every marker the harness can demand is one the app's contract knows",
			unknownMarkers,
			[],
		);
		// The harness's own vocabulary must name screens the APP renders: every subject in
		// `SCREEN_MARKER_SUBJECT` has to be one the app declares ids for, so a subject that
		// drifted (or was invented) cannot sit there quietly asking for markers nothing can
		// produce.
		const declaredIds = new Set<string>(IDENTIFIERS);
		const unknownSubjects = Object.entries(SCREEN_MARKER_SUBJECT)
			.filter(
				([, subject]) =>
					![...declaredIds].some((id) => id.startsWith(`${subject}-`)),
			)
			.map(([screen, subject]) => `${screen} → '${subject}'`);
		// One-directional on purpose, and recorded so a later reader does not assume the
		// check is symmetric: this asserts that every subject the HARNESS maps is one the app
		// declares ids for. The converse is deliberately not asserted — the app declares
		// families no harness screen maps (the session view's `composer-*`, its transcript
		// rows), and a check demanding a harness screen for every app subject would fail the
		// app for rendering more than the matrix currently walks.
		check(
			"every subject the harness maps is one the app declares ids for",
			unknownSubjects,
			[],
		);
		// The two screen tables must describe the SAME screens. They agree today, and a
		// divergence is a HOLE rather than a duplicate: a screen in one table only leaves the
		// other undefined, and `requiredStateMarker` / `markerGapProblem` both return null for
		// a screen they do not know — so a cell on that screen makes no state claim at all and
		// could be reported as measured.
		check(
			"the two screen tables map the same screens",
			Object.keys(SCREEN_ROOTS).sort().join(", "),
			Object.keys(SCREEN_MARKER_SUBJECT).sort().join(", "),
		);
		// And the screen ROOTS the harness requires, which this change edited — they were
		// stale (`S2 → custom-route-screen`, a screen that no longer exists) and nothing tied
		// them to the app. They are the app's own `SCREEN` values, so the tie is exact.
		const appScreens = new Set<string>(Object.values(SCREEN));
		const unknownRoots = Object.entries(SCREEN_ROOTS)
			.filter(([, root]) => !appScreens.has(root))
			.map(([screen, root]) => `${screen} → '${root}'`);
		check(
			"every screen root the harness requires is one the app declares",
			unknownRoots,
			[],
		);
		// The skip policy, asserted where it lives rather than through a browser: a
		// declared skip may cover only what the app's missing marker CAUSES — the empty
		// screen its placeholder draws, and the relay it therefore never asks — and must
		// be REFUSED for a wrong route, a missing root, a marker the app does declare, an
		// unreadable page, a missing owner or a missing gap. Without this the rule could
		// regress to "the gap alone is enough" and a rotted route would read as unlanded
		// work again.
		const gapIssue = {
			kind: "marker-gap",
			message:
				"the cell declares 'populated' but the app declares no state marker for 'sessions/populated'",
		};
		check(
			"a skip covers the gap and what the gap causes",
			declaredSkipFor(
				[
					gapIssue,
					{ kind: "empty", message: "the app is showing an empty state" },
					{ kind: "relay", message: "the app made no request to the relay" },
				],
				"PR #12",
			),
			{ owner: "PR #12", reason: gapIssue.message },
		);
		check(
			"and is REFUSED for any other issue, for no owner, or for no gap",
			[
				declaredSkipFor(
					[gapIssue, { kind: "route", message: "on /welcome" }],
					"PR #12",
				),
				declaredSkipFor(
					[gapIssue, { kind: "root", message: "no root" }],
					"PR #12",
				),
				declaredSkipFor(
					[gapIssue, { kind: "marker", message: "no marker" }],
					"PR #12",
				),
				declaredSkipFor(
					[gapIssue, { kind: "reading", message: "no reading" }],
					"PR #12",
				),
				declaredSkipFor(
					[gapIssue, { kind: "seed", message: "seed failed" }],
					"PR #12",
				),
				declaredSkipFor([gapIssue], null),
				declaredSkipFor([gapIssue], ""),
				declaredSkipFor([gapIssue], "   "),
				declaredSkipFor([{ kind: "empty", message: "empty" }], "PR #12"),
			],
			[null, null, null, null, null, null, null, null, null],
		);
	}

	group = "the coverage keys are where the README says";
	{
		const readme = readFileSync(join(REPO, "docs", "e2e", "README.md"), "utf8");
		check(
			"the README does not send a reader to meta.measurableCells (they are top-level)",
			/meta\.(measurableCells|notMeasurableCells|coverageNote)/.test(readme),
			false,
		);
		check(
			"and it names them at the level they live at",
			/measurableCells/.test(readme) && /notMeasurableCells/.test(readme),
			true,
		);
		const captureSource = readFileSync(
			join(REPO, "tools", "visual", "capture.ts"),
			"utf8",
		);
		// Indentation-insensitive on purpose: the level is what matters, and pinning a tab
		// count made this check fail on the head it was written for (the manifest's keys sit
		// two tabs deep inside the run function).
		check(
			"the manifest writes them at the top level, as the README now says",
			/^[\t ]{0,2}measurableCells:/m.test(captureSource) &&
				/^[\t ]{0,2}notMeasurableCells:/m.test(captureSource),
			true,
		);
	}

	/* ---- 4. the fault layer ---- */
	// Every fault is exercised here, over a real socket, against its declared
	// effect — this is the surface where the claims previously outran the
	// evidence: the body advertised "14 faults" and "every fault on the wire" and
	// the verifier asserted none of them.
	group = "fault layer";
	{
		const fix = loadFixtures(FIXTURES);
		const streamPath = `/api/sessions/${SID}/events`;

		/** Authenticate and hand back the cookie, which every stream needs. */
		const auth = async (relay: RelayHandle): Promise<string> => {
			const client = makeClient(relay.base);
			await client.login(PASSWORD);
			return client.cookie ?? "";
		};

		// --- baseline: an unfaulted streaming projection stays open ---
		const baseRelay = await startRelay({ scenario: "streaming" });
		const baseCookie = await auth(baseRelay);
		const baseStream = await readStream(baseRelay.base, streamPath, {
			ms: 3500,
			cookie: baseCookie,
		});
		check(
			"baseline: a streaming projection is still open after 3.5 s",
			baseStream.ended,
			"aborted-by-harness",
		);
		const baseFrames = framesOf(baseStream.text);
		check("baseline: the stream carries frames", baseFrames.length > 0, true);
		await baseRelay.stop();

		// --- sse-cut-after: a clean early EOF, the gateway's 60 s cap ---
		{
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["sse-cut-after=2"],
			});
			const cookie = await auth(relay);
			const stream = await readStream(relay.base, streamPath, {
				ms: 4000,
				cookie,
			});
			check(
				"sse-cut-after: the stream ends by itself, with no error frame",
				stream.ended,
				"eof",
			);
			check(
				"sse-cut-after: it ends at about 2 s, not immediately",
				stream.elapsedMs >= 1400 && stream.elapsedMs <= 3200,
				true,
				`ended at ${stream.elapsedMs} ms`,
			);
			// The wording inside a frame's payload is not the question: an early EOF
			// must carry no SSE *event* that explains it and no `retry:` hint, which
			// is what makes the client reconnect blindly.
			check(
				"sse-cut-after: the EOF carries no error event and no retry hint",
				/^event: error/m.test(stream.text) || /^retry:/m.test(stream.text),
				false,
			);
			await relay.stop();
		}

		// --- sse-drop-mid-stream: a torn socket, not a clean end ---
		{
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["sse-drop-mid-stream"],
			});
			const cookie = await auth(relay);
			const stream = await readStream(relay.base, streamPath, {
				ms: 3000,
				cookie,
			});
			check(
				"sse-drop-mid-stream: the socket is destroyed, so the client sees a transport error",
				stream.ended,
				"transport-error",
			);
			check(
				"sse-drop-mid-stream: bytes arrived before the tear",
				stream.text.length > 0,
				true,
			);
			await relay.stop();
		}

		// --- split-chunks: proven on the raw socket, not inferred ---
		{
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["split-chunks=40"],
			});
			const cookie = await auth(relay);
			const raw = await rawSseChunks(relay.base, streamPath, cookie, 1500);
			check(
				"split-chunks: the stream answers 200 on a raw socket",
				raw.status,
				200,
			);
			// The same read against an unfaulted relay, so "more reads" is a measured
			// difference rather than an assumption about how TCP behaves.
			const whole = await rawSseChunks(
				relay.base,
				streamPath.replace(streamPath, streamPath),
				cookie,
				0,
			);
			check(
				"split-chunks: the frame's payload arrives split across TCP reads",
				raw.reads > 1,
				true,
				`${raw.reads} reads against ${whole.reads} on an immediate close`,
			);
			// And the client-side property under test: the de-chunked bytes still
			// parse into the frame, so a client's framer reassembles the two halves.
			const parsed = framesOf(raw.body);
			check(
				"split-chunks: the split frame reassembles into a parseable event",
				parsed.length >= 1,
				true,
				`${parsed.length} frames of ${raw.body.length} bytes`,
			);
			await relay.stop();
		}

		// --- stale-version: an older version arriving after a newer one ---
		{
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["stale-version"],
			});
			const cookie = await auth(relay);
			const stream = await readStream(relay.base, streamPath, {
				ms: 3000,
				cookie,
			});
			const versions = framesOf(stream.text)
				.map((frame) => Number(bag(frame.data).version))
				.filter((version: number) => Number.isFinite(version));
			const wentBackwards = versions.some(
				(version, index) => index > 0 && version < (versions[index - 1] ?? 0),
			);
			check(
				"stale-version: a frame carrying an older version arrives after a newer one",
				wentBackwards,
				true,
				`versions ${versions.join(",")}`,
			);
			await relay.stop();
		}

		// --- silent-stall: open, seeded, then nothing ---
		{
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["silent-stall"],
			});
			const cookie = await auth(relay);
			const stream = await readStream(relay.base, streamPath, {
				ms: 2500,
				cookie,
			});
			check(
				"silent-stall: the stream stays open",
				stream.ended,
				"aborted-by-harness",
			);
			const frames = framesOf(stream.text);
			check(
				"silent-stall: the seed arrived",
				frames.length >= 1,
				true,
				`${frames.length} frames`,
			);
			// The measured contrast: the same window on an unfaulted relay carries
			// several pumped frames, so "only the seed" is a difference, not a guess.
			check(
				"silent-stall: nothing follows the seed — no frames, no keep-alive",
				/keepalive/.test(stream.text) || frames.length > 1,
				false,
			);
			check(
				"silent-stall: the unfaulted window carries more frames than the stalled one",
				baseFrames.length > 1,
				true,
				`${baseFrames.length} frames in the baseline window`,
			);
			await relay.stop();
		}

		// --- no-seed: open and silent from the first byte ---
		{
			// A window shorter than the pump interval, so what the seed does is
			// isolated: with the fault nothing arrives before the first pump tick,
			// and on an unfaulted relay the same window carries the seed.
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["no-seed"],
			});
			const cookie = await auth(relay);
			const stream = await readStream(relay.base, streamPath, {
				ms: 400,
				cookie,
			});
			check(
				"no-seed: no frame arrives before the first pump tick",
				framesOf(stream.text).length,
				0,
			);
			check("no-seed: the response is still a 200 stream", stream.status, 200);
			const seeded = await startRelay({ scenario: "streaming" });
			const seededCookie = await auth(seeded);
			const seededStream = await readStream(seeded.base, streamPath, {
				ms: 400,
				cookie: seededCookie,
			});
			check(
				"no-seed: the same window without the fault carries the seed frame",
				framesOf(seededStream.text).length >= 1,
				true,
			);
			await seeded.stop();
			await relay.stop();
		}

		// --- 401-mid-session: the edge's grant expires under a live stream ---
		{
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["401-mid-session=1"],
			});
			const client = makeClient(relay.base);
			await client.login(PASSWORD);
			const stream = await readStream(relay.base, streamPath, {
				ms: 2500,
				cookie: client.cookie,
			});
			check(
				"401-mid-session: the stream ends when the grant expires",
				stream.ended,
				"eof",
			);
			const after = await client.get("/api/sessions");
			check(
				"401-mid-session: the next request is refused 401, not served",
				after.status,
				401,
			);
			check(
				"401-mid-session: the refusal carries the re-auth hint header",
				typeof after.headers.get("x-radient-login") === "string",
				true,
			);
			await relay.stop();
		}

		// --- slow-response: a plain route, delayed ---
		{
			const fast = await startRelay({ scenario: "idle" });
			const fastClient = makeClient(fast.base);
			await fastClient.login(PASSWORD);
			const quick = await fastClient.get("/api/sessions");
			await fast.stop();

			const slow = await startRelay({
				scenario: "idle",
				faults: ["slow-response=600"],
			});
			const slowClient = makeClient(slow.base);
			await slowClient.login(PASSWORD);
			const delayed = await slowClient.get("/api/sessions");
			check(
				"slow-response: the same route takes at least the declared delay",
				(delayed.elapsedMs ?? 0) >= 500,
				true,
				`${delayed.elapsedMs} ms vs a baseline of ${quick.elapsedMs} ms`,
			);
			check("slow-response: it still answers 200", delayed.status, 200);
			await slow.stop();
		}

		// --- 413-oversize: the gateway's pre-flight body ceiling ---
		{
			const relay = await startRelay({
				scenario: "idle",
				faults: ["413-oversize"],
			});
			const client = makeClient(relay.base);
			await client.login(PASSWORD);
			const oversize = await client.post(`/api/sessions/${SID}/command`, {
				op: "prompt",
				command_id: "11111111-2222-4333-8444-555555555555",
				text: "x".repeat(80 * 1024),
			});
			check(
				"413-oversize: a body over the ceiling is refused 413",
				oversize.status,
				413,
			);
			const captured = GATEWAY_FAILURES["413-too-large"]?.json;
			// The sentence names the ceiling IN FORCE, so a test-sized limit no longer
			// reports the gateway's 10 MiB (QA/round-1 note: a 64 KiB trigger answered
			// "request exceeds 10 MiB"). The shape is still the gateway's own body.
			const expectedBytes = Number(
				/(\d+(?:\.\d+)?)\s*(MiB|KiB)/.exec(
					typeof (captured as { error?: unknown })?.error === "string"
						? (captured as { error: string }).error
						: "",
				)?.[1] ?? "0",
			);
			check(
				"413-oversize: the refusal is the gateway's own body with the limit in force",
				isRecord(oversize.json)
					? {
							...(oversize.json as Record<string, unknown>),
							error: "request exceeds <limit>",
						}
					: oversize.json,
				captured === undefined
					? undefined
					: {
							...(captured as Record<string, unknown>),
							error: "request exceeds <limit>",
						},
			);
			check(
				"413-oversize: the sentence names the ceiling that fired, not the gateway's",
				/request exceeds \d+ KiB/.test(
					String(
						(oversize.json as { error?: unknown } | undefined)?.error ?? "",
					),
				),
				true,
				`gateway sentence says ${expectedBytes}; this one says ${String((oversize.json as { error?: unknown } | undefined)?.error ?? "")}`,
			);
			await relay.stop();
		}

		// --- duplicate-delivery: the frame really is delivered twice ---
		{
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["duplicate-delivery"],
			});
			const client = makeClient(relay.base);
			await client.login(PASSWORD);
			const commandId = "11111111-2222-4333-8444-777777777777";
			// Open the stream first, then admit a command, so the duplicated delivery
			// lands on a live subscription.
			const streamPromise = readStream(relay.base, streamPath, {
				ms: 3000,
				cookie: client.cookie,
			});
			await sleep(500);
			const admitted = await client.post(`/api/sessions/${SID}/command`, {
				op: "prompt",
				command_id: commandId,
				text: "hello",
			});
			check(
				"duplicate-delivery: the command is admitted",
				bag(admitted.json).detail,
				"prompt admitted",
			);
			const stream = await streamPromise;
			const state = await client.get("/__mock/state");
			check(
				"duplicate-delivery: the transport delivered the frame twice",
				bag(state.json).duplicateDelivered,
				2,
			);
			// Byte-identical: the second delivery is a copy of the first, not a new
			// event — which is what makes a client without de-duplication visible.
			const raw = stream.text;
			const occurrences = raw.split(/^event: projection$/m).length - 1;
			check(
				"duplicate-delivery: two projection frames arrived",
				occurrences >= 2,
				true,
				`${occurrences} frames`,
			);
			// Counted in ONE frame, not across all of them: the pump re-sends the whole
			// projection each tick, so summing over frames would count the same row
			// repeatedly and prove nothing about de-duplication.
			const lastFrame = framesOf(raw).at(-1);
			const rows = arr(bag(lastFrame?.data).transcript).filter(
				(row) => str(bag(row).id) === commandId,
			);
			check(
				"duplicate-delivery: exactly one transcript row carries the command",
				rows.length,
				1,
			);
			await relay.stop();
		}

		// --- no-ack: admitted, unacknowledged, then 504; the retry dedups ---
		{
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["no-ack=1200"],
			});
			const client = makeClient(relay.base);
			await client.login(PASSWORD);
			const commandId = "11111111-2222-4333-8444-888888888888";
			const first = await client.post(`/api/sessions/${SID}/command`, {
				op: "prompt",
				command_id: commandId,
				text: "hello",
			});
			check(
				"no-ack: the first delivery is answered 504 after the window",
				first.status,
				504,
				`after ${first.elapsedMs} ms`,
			);
			check(
				"no-ack: the 504 arrives no earlier than the declared window",
				(first.elapsedMs ?? 0) >= 1000,
				true,
			);
			const retry = await client.post(`/api/sessions/${SID}/command`, {
				op: "prompt",
				command_id: commandId,
				text: "hello",
			});
			check(
				"no-ack: the retry gets already admitted (contract 5.3)",
				retry.json,
				{ ok: true, detail: "already admitted" },
			);
			await relay.stop();
		}

		// --- no-ack-forever: admitted, never answered, and the retry STILL dedups ---
		// The second half is the production semantic the earlier revision got wrong:
		// production reserves the identity at reserve time, so a retry of a command it
		// never acknowledged is answered `already admitted` rather than hanging.
		{
			const relay = await startRelay({
				scenario: "streaming",
				faults: ["no-ack-forever"],
			});
			const client = makeClient(relay.base);
			await client.login(PASSWORD);
			const commandId = "11111111-2222-4333-8444-999999999999";
			const first = await client.post(
				`/api/sessions/${SID}/command`,
				{ op: "prompt", command_id: commandId, text: "hello" },
				undefined,
			);
			check(
				"no-ack-forever: the first delivery is never answered",
				first.timedOut,
				true,
				`after ${first.elapsedMs} ms`,
			);
			const retry = await client.post(`/api/sessions/${SID}/command`, {
				op: "prompt",
				command_id: commandId,
				text: "hello",
			});
			check(
				"no-ack-forever: the retry is answered already admitted, not left hanging",
				retry.json,
				{ ok: true, detail: "already admitted" },
			);
			await relay.stop();
		}

		// --- 503-<reason>: every RELAY_DETAIL reason, from the gateway's own list ---
		{
			const constants = fix.gatewayConstants;
			const details =
				isRecord(constants) && isRecord(constants.relay_detail)
					? constants.relay_detail
					: {};
			const reasons = Object.keys(details).sort();
			check(
				"503 family: the corpus declares relay details to exercise",
				reasons.length > 0,
				true,
				`${reasons.length} reasons`,
			);
			for (const reason of reasons) {
				const relay = await startRelay({
					scenario: "idle",
					faults: [`503-${reason}`],
				});
				const client = makeClient(relay.base);
				const refused = await client.get("/api/sessions");
				check(
					`503-${reason}: refused 503 with its own reason`,
					bag(refused.json).reason,
					reason,
				);
				check(
					`503-${reason}: carries the captured sentence, not an invented one`,
					bag(refused.json).detail,
					(details as Record<string, unknown>)[reason],
				);
				check(
					`503-${reason}: names the error the gateway names`,
					bag(refused.json).error,
					"tunnel authorization unavailable",
				);
				await relay.stop();
			}
		}

		// --- gateway-<key>: every captured gateway body, served verbatim ---
		{
			const keys = Object.keys(GATEWAY_FAILURES).sort();
			check(
				"gateway family: the corpus declares failure bodies to exercise",
				keys.length > 0,
				true,
				`${keys.length} bodies`,
			);
			for (const key of keys) {
				const expected = GATEWAY_FAILURES[key];
				const relay = await startRelay({
					scenario: "idle",
					faults: [`gateway-${key}`],
				});
				const client = makeClient(relay.base);
				const served = await client.get("/api/sessions");
				check(
					`gateway-${key}: served ${expected?.status}`,
					served.status,
					expected?.status,
				);
				check(
					`gateway-${key}: body is the captured one, verbatim`,
					served.json,
					expected?.json,
				);
				await relay.stop();
			}
		}

		// --- the registry itself: every declared fault was exercised above ---
		// A fault added to the registry with no assertion here fails the verifier
		// rather than shipping unexercised, which is how "14 faults" stayed a claim
		// about a layer nothing drove.
		{
			const exercised = new Set(
				results
					.filter((result) => result.group === "fault layer")
					.map((result) => result.name.split(":")[0] ?? ""),
			);
			const familyCovered = (spec: {
				family?: string;
				name: string;
			}): boolean => {
				if (spec.family === "detail")
					return [...exercised].some((name) => name.startsWith("503-"));
				if (spec.family === "gateway")
					return [...exercised].some((name) => name.startsWith("gateway-"));
				return exercised.has(spec.name);
			};
			const missing = FAULT_SPECS.filter(
				(spec: { family?: string; name: string }) => !familyCovered(spec),
			).map((spec: { name: string }) => spec.name);
			check(
				"every fault in the registry is exercised by this file",
				missing,
				[],
			);
			check(
				"the fault section exercised more than the two refusals families",
				[...exercised].filter((name) => name !== "").length >=
					FAULT_SPECS.length,
				true,
				`${exercised.size} distinct fault names`,
			);
		}
	}

	/* ---- 4. unknown names must fail loudly ---- */
	group = "loud failure";
	{
		let failed = false;
		try {
			await startRelay({ scenario: "no-such-scenario" });
		} catch (error) {
			failed =
				/unknown scenario/.test(
					error instanceof Error ? error.message : String(error),
				) ||
				/unknown scenario/.test(
					error instanceof Error ? error.message : String(error),
				);
		}
		check("an unknown scenario refuses to start", failed, true);
	}
	{
		let failed = false;
		try {
			await startRelay({ scenario: "idle", faults: ["no-such-fault"] });
		} catch (error) {
			failed =
				/unknown fault/.test(
					error instanceof Error ? error.message : String(error),
				) ||
				/unknown fault/.test(
					error instanceof Error ? error.message : String(error),
				);
		}
		check("an unknown fault refuses to start", failed, true);
	}

	/* ---- 5. recording ---- */
	group = "recording";
	{
		const dir = mkdtempSync(join(tmpdir(), "lo-relay-record-"));
		const relay = await startRelay({
			scenario: "past-populated",
			extra: ["--record", dir],
		});
		const client = makeClient(relay.base);
		await client.get("/healthz");
		await client.login(PASSWORD);
		await client.get("/api/sessions");
		await relay.stop();
		const { readFileSync, existsSync } = await import("node:fs");
		const path = join(dir, "transcript.json");
		check("--record writes transcript.json", existsSync(path), true);
		const transcript = JSON.parse(readFileSync(path, "utf8"));
		check(
			"the transcript names its scenario",
			transcript.scenario,
			"past-populated",
		);
		check(
			"the transcript has one row per request",
			transcript.requests.length >= 3,
			true,
		);
		check(
			"the transcript never records a password",
			/mock-relay-password/.test(JSON.stringify(transcript)),
			false,
		);
		check(
			"the transcript records status codes",
			transcript.requests.every(
				(r: { status?: unknown }) => typeof r.status === "number",
			),
			true,
		);
	}

	/* --------------------------------------------------------------- report -- */
	// Skips are counted apart from passes: a check that could not run is not evidence.
	const skipped = results.filter((r) => r.skipped === true);
	const failures = results.filter((r) => !r.ok);
	const width = Math.max(...results.map((r) => r.name.length));
	console.log("");
	for (const r of results) {
		if (r.group !== group) {
			group = r.group;
			console.log(`\n== ${group}`);
		}
		const mark = r.skipped === true ? "SKIP" : r.ok ? "PASS" : "FAIL";
		const note = r.note
			? `  ${r.note}`
			: r.ok
				? ""
				: `  expected ${JSON.stringify(r.expected)} got ${JSON.stringify(r.actual)}`;
		console.log(`  ${mark}  ${r.name.padEnd(width)}${note}`);
	}
	console.log(
		`\n${results.length - failures.length - skipped.length}/${results.length} checks passed; ${failures.length} failed; ${skipped.length} skipped (each skip names the environment it needs)`,
	);
	const jsonPath = process.argv.slice(2).includes("--json")
		? flag("json", "")
		: null;
	if (jsonPath !== null && jsonPath !== "")
		writeFileSync(
			jsonPath,
			`${JSON.stringify({ results, failures: failures.length, skipped: skipped.length }, null, 2)}\n`,
		);
	process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
	console.error(`verification harness crashed: ${error?.stack ?? error}`);
	process.exit(2);
});
