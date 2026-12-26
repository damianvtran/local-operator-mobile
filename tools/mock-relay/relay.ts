/**
 * The deterministic mock relay.
 *
 * Implements the relay's documented routes (`docs/relay/contract.md`) and the
 * tunnel edge/gateway refusals (`docs/relay/tunnel-edge.md`) with:
 *
 *   --scenario <name>   pin any state without a real agent (see scenarios.ts)
 *   --language <tag>    the language the config stream serves (default en)
 *   --fault <name>      inject a real adversity deterministically (faults.ts)
 *   --record <dir>      write every request+response for assertions
 *
 * Three properties it is built to keep, because a harness without them is worse
 * than no harness:
 *
 * 1. **It answers what the real relay answers.** Bodies come from the captured
 *    corpus, not from shapes re-typed here; the auth gate, the cookie format and
 *    the SSE framing are the relay's own (wire.ts). So the *client's* header,
 *    cookie and error paths are exercised rather than bypassed.
 * 2. **A typo fails loudly.** An unknown scenario or fault is an error, never a
 *    silent fallback to a default state — otherwise a harness run "passes"
 *    having tested nothing.
 * 3. **Nothing is random.** The same scenario and fault list produce the same
 *    bytes in the same order. Timing that must vary is a parameter
 *    (`--fault sse-cut-after=8`).
 *
 * Loopback only, like the relay it stands in for (`service.py:88-96`). It never
 * touches the operator's daemon: it binds its own port and its password is its
 * own, so a `lop mobile` on 4098 keeps running untouched.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type {
	CompletionAttention,
	SessionListFrame,
	SessionProjection,
	SessionSummary,
} from "../../docs/relay/types.ts";
/* The ONE source of the supported set: `POST /__mock/config` refuses anything
 * outside it. `locale.ts` has no imports, so this pulls no app code into the
 * relay process. */
import { SUPPORTED_LOCALES } from "../../src/i18n/locale.ts";
import type { FlagValue } from "../lib/args.ts";
import { bool, list, num, parseArgs, str } from "../lib/args.ts";
import type { Json } from "../lib/json.ts";
import { asString, isRecord } from "../lib/json.ts";
import {
	createCanonicalPolicyFixture,
	type PolicyFixtureMode,
} from "./account-routing.ts";
import { createAvatarCapture } from "./avatar-capture.ts";
import type { FaultSet } from "./faults.ts";
import { FAULT_NAMES, parseFaults, summariseFaults } from "./faults.ts";
import type { FixtureResponseOverride } from "./fixtures.ts";
import { defaultFixturesDir, loadFixtures, textOf } from "./fixtures.ts";
import { createGuardStore, type GuardStore } from "./guard.ts";
import { createLibraryStore } from "./library.ts";
import {
	createNotificationsStore,
	type NotificationsStore,
} from "./notifications.ts";
import { createProjectsStore, isProjectsRefusal } from "./projects.ts";
import type {
	FixtureOverride,
	ScenarioWorld,
	StreamSpec,
	TransferScript,
} from "./scenarios.ts";
import {
	buildScenarios,
	capabilityBlock,
	resolveScenarioName,
	rowFrom,
	scenarioNames,
} from "./scenarios.ts";
import { createStartupEvidence } from "./startup.ts";
import { declaredLengthOf, transcribeResponse } from "./transcribe.ts";
import {
	authVerdict,
	COOKIE_NAME,
	EDGE_REFUSALS,
	errorBody,
	GATEWAY_FAILURES,
	gatewayUnavailable,
	issueCookie,
	originVerdict,
	readCookie,
	SSE_HEADERS,
	SSE_KEEPALIVE,
	SSE_KEEPALIVE_S,
	setCookieHeader,
	sseFrame,
	startEffortAdmitted,
	startTargetRefusal,
	syntheticSessionId,
	verifyCookie,
} from "./wire.ts";

/**
 * The op vocabulary the contract lists (`docs/relay/contract.md` §4.2), used ONLY for the
 * live-session fall-through at the end of `handleCommand`: an op the mock has no branch for
 * is answered `command-unknown-op` there, which is where the relay's registrant answers it
 * too. It is deliberately NOT used as a shape gate — see `shapeRefusal`.
 */
const KNOWN_OPS = new Set([
	"prompt",
	"steer",
	"approval_answer",
	"ask_answer",
	"snapshot",
	"ping",
	"recall_steer",
	"peer_message",
	"peer_set_model",
	"variables",
	"credential",
	"register_secret_redaction",
	"complete_aside",
	"adopt_aside",
	"stop",
	"retire_if_pristine",
	"slash",
	"slash_result",
	"cancel",
	"abort",
	"set_effort",
	"set_model",
	"new_conversation",
	"resume_session",
	/* The subagent-messaging family (`docs/SUBAGENT_COMPOSER.md` §3.3). Known to
	 * the vocabulary so a run can tell "the op does not exist" from "this relay
	 * predates it": the branch answers only when the scenario advertises
	 * `features.subagent_messaging`; otherwise it falls through to the same
	 * `command-unknown-op` an old runtime gives, which is the state the child
	 * page's unsupported sentence is photographed against. */
	"child_input",
	"child_set_model",
	"child_recall",
	"child_pause",
	"child_status",
]);

/** The job ids a `resumed` ack mints: `<old>-r<n>`, so a frame can be traced to
 *  the child it relaunched and two resumes of one child are two ids. */
let resumeCounter = 0;

export const DEFAULT_PASSWORD = "mock-relay-password";

/** The agent-profile-picture route's path (`/v1/agents/{id}/avatar`). */
const AGENT_AVATAR_PATH = /^\/v1\/agents\/([^/]+)\/avatar$/;

/** A real 1×1 PNG, so `<Image>` has something decodable to render for `/image`. */
const TINY_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
	"base64",
);

/** A real 2.5 s MP4 (64×36, dark, ~1.8 KB): the bytes behind
 *  `/attachment?kind=video`, so a `<video>` in a captured frame has something
 *  decodable AND long enough to observe playing. The single-frame 0.05 s
 *  original could not answer "did autoplay start" — it ends before any read
 *  (UX round 1, U2's remediation). The video sibling of `TINY_PNG`, and here
 *  for the same reason: a route that answers nothing renders a player state
 *  the capture could not tell apart from a broken one. Generated once with
 *  ffmpeg and inlined so the mock stays self-contained (no binary fixture file
 *  to keep in sync). */
const TINY_MP4 = Buffer.from(
	"AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAOObW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAACcQAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAArh0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAACcQAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAGAAAAA2AAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAnEAAAgAAABAAAAAAIwbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAoABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAAB221pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAZtzdGJsAAAAw3N0c2QAAAAAAAAAAQAAALNhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAGAANgBIAAAASAAAAAAAAAABFUxhdmM2Mi4yOC4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAOWF2Y0MBZAAK/+EAG2dkAAqscgRGJ+bARAAAAwAEAAADACA8SJYRgAEAB2joQ4GUsiz9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAACoAAAAAAAAAAGHN0dHMAAAAAAAAAAQAAAAoAABAAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAAA4Y3R0cwAAAAAAAAAFAAAAAQAAIAAAAAABAACgAAAAAAEAAEAAAAAAAwAAAAAAAAAEAAAQAAAAABxzdHNjAAAAAAAAAAEAAAABAAAACgAAAAEAAAA8c3RzegAAAAAAAAAAAAAACgAAAtMAAAANAAAADQAAAA0AAAANAAAADQAAAA0AAAANAAAADQAAAA0AAAAUc3RjbwAAAAAAAAABAAADvgAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjIuMTIuMTAyAAAACGZyZWUAAANQbWRhdAAAAq8GBf//q9xF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjUgcjMyMjIgYjM1NjA1YSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjUgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0xNiBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTMzIG1lPXVtaCBzdWJtZT0xMCBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTI0IGNocm9tYV9tZT0xIHRyZWxsaXM9MiA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTIgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz04IGJfcHlyYW1pZD0yIGJfYWRhcHQ9MiBiX2JpYXM9MCBkaXJlY3Q9MyB3ZWlnaHRiPTEgb3Blbl9nb3A9MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTQgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD02MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTUxLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAAcZYiBAAKf/Qecyuc5ov61+o7MP1NLxC1HZMOdrQAAAAlBmgktiCH/DYgAAAAJQZ4QhxBP/0lBAAAACQGeGCaIIf9XwAAAAAkBnhhGiCH/V8EAAAAJAZ4YZogh/1fBAAAACQGeGK1IIf9XwQAAAAkBnhjNSCH/V8EAAAAJAZ4Y7Ugh/1fAAAAACQGeGQ1IIf9XwA==",
	"base64",
);

/** 2 KB that is NOT a media file: what a corrupt artifact's route hands a
 *  player, for the undecodable-bytes reading the player owes a message for
 *  (UX round 1, U3 — the QA round's own repro shape: 2 KB of garbage through
 *  the same route). Served only for the `tc-vid-broken` fixture row. */
const UNDECODABLE_MEDIA = Buffer.from("z".repeat(2048));

/* ---------------------------------------------------------------------------
 * Turn supplements (memo §2.7): the relay's two read routes
 * ------------------------------------------------------------------------- */

/**
 * The assembled document the document route serves: the C0 contract fixture
 * (`fixtures/supplements/documents/populated.html`, vendored byte-exact — see
 * that directory's README). Read lazily so a checkout without it still boots
 * the mock for every other cell, and cached because it is the same bytes for
 * every digest.
 */
/** Eight seconds of a quiet 440 Hz tone, 8 kHz mono 16-bit PCM: built, not
 *  vendored, so the mock carries no binary asset for its `/sound` route. Eight,
 *  not one: a one-second clip ended before a capture could observe a playing
 *  cell or a second press pausing the first (design round 1, D2's note). */
const MOCK_WAV: Buffer = (() => {
	const rate = 8000;
	const samples = rate * 8;
	const data = Buffer.alloc(samples * 2);
	for (let i = 0; i < samples; i += 1) {
		data.writeInt16LE(
			Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 3000),
			i * 2,
		);
	}
	const header = Buffer.alloc(44);
	header.write("RIFF", 0);
	header.writeUInt32LE(36 + data.length, 4);
	header.write("WAVEfmt ", 8);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(rate, 24);
	header.writeUInt32LE(rate * 2, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36);
	header.writeUInt32LE(data.length, 40);
	return Buffer.concat([header, data]);
})();

let supplementDocumentCache: string | null = null;
const supplementDocumentHtml = (): string => {
	if (supplementDocumentCache === null) {
		supplementDocumentCache = readFileSync(
			join(
				defaultFixturesDir,
				"..",
				"supplements",
				"documents",
				"populated.html",
			),
			"utf8",
		);
	}
	return supplementDocumentCache;
};

/** The stand-in bytes a callout preview fetches: short prose the frame host
 *  renders as text. The real route serves the recorded file's own bytes; this
 *  mock has no journal to read them from, and the CLIENT's contract (fetch the
 *  row's index, render the response in-app) is what the cells pin. */
const SUPPLEMENT_TEXT = Buffer.from(
	"# Latency by region\n\n" +
		"| region | p50 | p95 |\n" +
		"| --- | --- | --- |\n" +
		"| eu-west | 41 ms | 96 ms |\n" +
		"| us-east | 38 ms | 88 ms |\n" +
		"| ap-south | 74 ms | 163 ms |\n",
	"utf8",
);

/** The suffix allowlist's classes, as the real route resolves them. */
const SUPPLEMENT_FILE_MIME: Record<string, string> = {
	".md": "text/markdown",
	".markdown": "text/markdown",
	".txt": "text/plain",
	".log": "text/plain",
	".csv": "text/csv",
	".tsv": "text/tab-separated-values",
	".json": "application/json",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".mp4": "video/mp4",
};

/** The contract's attachment digest (`contract.DIGEST_PATTERN`). */
const DIGEST_RE = /^[a-f0-9]{32}$/;

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `provider/model_id` into its two halves, as the runtime's `child_status`
 *  builds its `model` block from the row's label (`label.partition("/")`): a
 *  label with no slash is all provider and an empty model id, like there. */
const splitModelLabel = (label: string): [string, string] => {
	const slash = label.indexOf("/");
	return slash < 0
		? [label, ""]
		: [label.slice(0, slash), label.slice(slash + 1)];
};

/* ----------------------------------------------------- the transfer route --
 *
 * The mock's reads for `POST /api/sessions/{id}/transfer` (#2083 at
 * `f5071030df`), mirroring the relay's own field rules and sentences
 * (`local_operator/mobile/mesh.py:parse_transfer_body`,
 * `server/models/desktop_mesh.TransferSession`): strict rather than coercing,
 * because on this route an under-validated field is a conversation moved when
 * a copy was asked for. */

/** A mesh device id or `"local"` — the relay's `MESH_ID_PATTERN`, PATH-SAFE so
 *  the value can reach the move op without carrying `/`, `.` or `%`. */
const MESH_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** `LOWERCASE` hex, as the relay's `REQUEST_ID_PATTERN` is: a UUID a client
 *  mints through `randomUUID()` must be lowercased or the route refuses it,
 *  and mirroring the case here is what would catch that on a wire proof. (The
 *  older `UUID_RE` above is case-insensitive because the command ids that use
 *  it are.) */
const TRANSFER_REQUEST_ID_RE =
	/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

/** The body keys the route accepts, mirroring the relay's `_TRANSFER_KEYS`:
 *  it REFUSES extras, so a misspelt key is a refused request rather than a
 *  silently dropped intent. */
const TRANSFER_KEYS = new Set(["to", "keep", "wait_s", "request_id"]);

export interface TransferFields {
	to: string;
	keep: boolean;
	wait_s: number;
	request_id: string | null;
}

/** `{ fields, refusal: null }` or `{ refusal: the sentence }` — the relay's
 *  checks in the relay's order, with the relay's own sentences. */
export function parseTransferBody(body: unknown): {
	fields?: TransferFields;
	refusal: string | null;
} {
	if (!isRecord(body))
		return { refusal: "a JSON object with 'to' is required" };
	const unknown = Object.keys(body).filter((key) => !TRANSFER_KEYS.has(key));
	if (unknown.length > 0) {
		return {
			refusal:
				`unknown field${unknown.length === 1 ? "" : "s"} ` +
				unknown.map((key) => `'${key}'`).join(", ") +
				" — this route takes to, keep, wait_s, request_id",
		};
	}
	const to = body.to;
	if (typeof to !== "string" || !MESH_ID_RE.test(to))
		return { refusal: "'to' must name a device id or 'local'" };
	const keep = body.keep ?? false;
	if (typeof keep !== "boolean")
		return { refusal: "'keep' must be true or false" };
	const waitS = body.wait_s ?? 0.0;
	// `bool` is excluded explicitly: `typeof true === "boolean"`, and a
	// `wait_s: true` is not a duration anybody meant.
	if (typeof waitS === "boolean" || typeof waitS !== "number")
		return {
			refusal: "'wait_s' must be a number of seconds between 0 and 300",
		};
	if (!(waitS >= 0 && waitS <= 300))
		return { refusal: "'wait_s' must be between 0 and 300 seconds" };
	const requestId = body.request_id;
	if (
		requestId !== undefined &&
		(typeof requestId !== "string" || !TRANSFER_REQUEST_ID_RE.test(requestId))
	)
		return { refusal: "'request_id' must be a UUID" };
	return {
		fields: {
			to,
			keep,
			wait_s: waitS,
			request_id: typeof requestId === "string" ? requestId : null,
		},
		refusal: null,
	};
}

/** The receipt this mock returns: composed from the request's own `to`/`keep`,
 *  the way `server/utils/desktop_mesh.transfer_receipt` composes it — a `keep`
 *  has mode `keep`, a FRESH `new_session_id` (the fork at the destination), and
 *  a source that is never retired.
 *
 *  `Record<string, Json>`, not `Record<string, unknown>`: the transfer journal
 *  STORES this answer beside the unconfirmed refusals so a replay can return it,
 *  and a stored payload must round-trip JSON — the type is what keeps the
 *  journal's `payload: Json` honest instead of a cast (round 1, Q69-1). */
export function transferReceiptFrom(
	sessionId: string,
	fields: Pick<TransferFields, "to" | "keep">,
	overrides: Partial<Record<string, Json>> = {},
): Record<string, Json> {
	const local = fields.to === "local";
	return {
		phases: [
			{ phase: "prepared", peer: fields.to, progress: 0.25 },
			{ phase: "handing_off", peer: fields.to, progress: 0.5 },
			{ phase: "committed", peer: fields.to, progress: 0.75 },
			{ phase: "done", peer: fields.to, progress: 1 },
		],
		locality: local ? "local" : "remote",
		owner_device: local ? "" : fields.to,
		source_retired: !fields.keep,
		session_id: sessionId,
		// A keep's fork id, fixed because a mock needs no CSPRNG: the client
		// renders the receipt's own fields, and the value only has to be a
		// non-empty id distinct from the source.
		new_session_id: fields.keep ? "f0f0c0de0001" : sessionId,
		mode: fields.keep ? "keep" : "move",
		replayed: false,
		...overrides,
	};
}

/**
 * The refusal codes the transfer JOURNAL remembers, beside the settled receipts
 * it always remembers.
 *
 * These are the relay's own recorded family (verified against
 * `local_operator/mobile/transfer_receipts.py` and
 * `local_operator/server/routes/desktop_mesh.py` at `f5071030df`): an
 * UNCONFIRMED move (`relay_unavailable` / `deadline_exceeded` /
 * `peer_unreachable` — the request may be in flight, or was never answered)
 * and a control reply the build cannot read (`frame_unreadable` /
 * `frame_too_large` — the relay answered, so whether the move ran is unknown).
 * Every other refusal left nothing behind and RELEASES the id, which is what
 * lets the busy remedy re-issue the same request id to actually run the move
 * (`desktop_mesh.py`: "NOTHING WAS MOVED, so the id stays usable" —
 * `raise Unclaimed(document)` for everything outside its unconfirmed set;
 * an unconfirmed outcome is RETURNed so the journal records it).
 */
const RECORDED_REFUSAL_CODES: ReadonlySet<string> = new Set([
	"relay_unavailable",
	"deadline_exceeded",
	"peer_unreachable",
	"frame_unreadable",
	"frame_too_large",
]);

/** One event the stream writes: the SSE event name and its payload. */
export interface StreamFrame {
	event: string;
	data: unknown;
}

/**
 * One request the mock served, as `--record` writes it and `/__mock/record`
 * returns. The index signature is deliberate: the record keeps whatever each
 * route decided was worth asserting on, so the shape is open at the edges while
 * the fields every row carries are named.
 */
export interface RecordedRequest {
	seq: number;
	at: string;
	[key: string]: Json | undefined;
}

const ACCOUNT_POLICY_ROUTE = /^\/api\/settings\/account-routing$/;
const MOCK_BARRIER_RELEASE_ROUTE = /^\/__mock\/barriers\/[^/]+\/release$/;

/** Everything `createRelay` accepts. */
export interface RelayOptions {
	/** Optional pinned-core, private policy adapter. Existing mock defaults stay
	 * unchanged; fixture mode requires a per-run host/cookie namespace. */
	accountRouting?: import("./account-routing.ts").CanonicalPolicyFixture;
	fixturesDir?: string;
	password?: string;
	maxBodyBytes?: number;
	/** `false`, or a directory to write the request transcript into on shutdown. */
	record?: false | { dir: string };
	scenario?: string;
	/**
	 * The RESOLVED language `/api/config/events` serves, as a BCP-47 tag. Defaults
	 * to `en`, which is what every capture taken before the route existed assumed;
	 * `--language fr` is the CLI's spelling and `POST /__mock/scenario` can set it
	 * mid-run.
	 */
	language?: string;
	faults?: string[];
	quiet?: boolean;
	/**
	 * Extra origins a mutation may come from, on top of the relay's own origin
	 * (which `listen` always adds, because the contract makes its own origin
	 * same-origin).
	 *
	 * This is the option the harness needs and could not set: `RelayState` carried
	 * the field, but `createRelay` accepted no way to fill it, so an in-process
	 * relay — a test, or a rig serving its page from one loopback port and proxying
	 * to the relay on another — was refused on every mutation and on `POST /login`
	 * with no way to opt out. The `--allow-origin` flag is the CLI's spelling of it.
	 */
	allowedOrigins?: string[];
	/** Isolated Android-emulator CI only: admit its host-loopback alias at the
	 *  actual listening port. Off by default; no wildcard or app policy change. */
	allowAndroidEmulatorOrigin?: boolean;
}

/** A listening socket, closable and counted for teardown. */
export interface RelayListener {
	port: number;
	close: (done: () => void) => void;
	connections: () => void;
}

/**
 * What `openStream` needs to open a stream.
 *
 * `frames` is called once per tick and returns the next event, `"end"` for a
 * clean end-of-body, or null when there is nothing more to send. `duplicate` is
 * the fault layer's hook: it produces the frame a duplicated delivery repeats,
 * and is only called while `state.duplicateFramePending` is set.
 */
interface StreamOptions {
	kind: string;
	frames: (tick: number) => StreamFrame | "end" | null;
	seed: StreamFrame | null;
	/** Called once the stream is up, with the handles a caller needs to drive it. */
	onTick?: (handles: {
		cleanup: () => void;
		write: (chunk: string) => void;
	}) => void;
	duplicate?: () => StreamFrame | null;
}

/** Deterministic 16-hex content digest matching the relay contract (excludes
 *  per-connection `version`, `activity_started_s`, and `digest` itself). */
function mockContentDigest(value: unknown): string {
	const clone = isRecord(value)
		? Object.fromEntries(
				Object.entries(value).filter(
					([key]) =>
						key !== "version" &&
						key !== "activity_started_s" &&
						key !== "digest",
				),
			)
		: value;
	return createHash("sha256")
		.update(JSON.stringify(clone))
		.digest("hex")
		.slice(0, 16);
}

const LAZY_EXEMPT_TOOLS = new Set([
	"generate_image",
	"generate_video",
	"generate_voiceover",
	"generate_sound_effect",
	"ask",
]);
const PYTHON_REPR_ARG_PATTERN = /[A-Za-z_]\w*=['"]/;

/** Lazy tool-detail stripping mirroring `local_operator/mobile/projection.py`
 *  so mock-relay `?details=lazy` preserves collapsed ToolRow parity 100%. */
function stripLazyToolDetails(
	entries: SessionProjection["transcript"],
): SessionProjection["transcript"] {
	return entries.map((entry) => {
		if (entry.kind !== "tool") return entry;
		if (
			entry.tool_state !== "done" &&
			entry.tool_state !== "failed" &&
			entry.tool_state !== "interrupted"
		) {
			return entry;
		}
		const details = entry.details;
		if (!details || typeof details !== "object") return entry;
		const detailsObj = details as Record<string, unknown>;
		if (detailsObj.user_run === true) return entry;
		const toolNameNorm = entry.tool_name.trim().toLowerCase();
		if (LAZY_EXEMPT_TOOLS.has(toolNameNorm)) return entry;
		const keys = Object.keys(detailsObj);
		if (keys.length === 0) return entry;

		const nextDetails: Record<string, unknown> = {};
		let strippedSomething = false;

		for (const [key, value] of Object.entries(detailsObj)) {
			if (
				key === "user_run" ||
				key === "delivery" ||
				key === "bridge_row" ||
				key === "bridge_copy"
			) {
				nextDetails[key] = value;
				continue;
			}
			if (key === "output" || key === "diff" || key === "partial") {
				const nonEmpty =
					value !== undefined &&
					value !== null &&
					value !== "" &&
					!(Array.isArray(value) && value.length === 0);
				if (nonEmpty) strippedSomething = true;
				continue;
			}
			if (key === "args") {
				const argsJson =
					value !== undefined && value !== null ? JSON.stringify(value) : "";
				const summaryTrimmed =
					typeof entry.summary === "string" ? entry.summary.trim() : "";
				const keepArgs =
					argsJson.length <= 256 ||
					summaryTrimmed.length === 0 ||
					summaryTrimmed.toLowerCase() === toolNameNorm ||
					PYTHON_REPR_ARG_PATTERN.test(summaryTrimmed);
				if (keepArgs) {
					nextDetails.args = value;
				} else if (
					(toolNameNorm === "todo" || toolNameNorm === "jobs") &&
					isRecord(value) &&
					"op" in value
				) {
					nextDetails.args = { op: value.op };
					strippedSomething = true;
				} else if (value !== undefined && value !== null) {
					strippedSomething = true;
				}
				continue;
			}
			nextDetails[key] = value;
		}
		if (!strippedSomething) return entry;
		return {
			...entry,
			details: nextDetails,
			details_lazy: true,
		} as unknown as SessionProjection["transcript"][number];
	});
}

/** A peer address on this machine (IPv4, IPv6, or IPv4-mapped IPv6 loopback). */
function isLoopbackAddress(address: string | undefined): boolean {
	if (address === undefined) return false;
	const bare = address.replace(/^::ffff:/, "");
	return bare === "::1" || /^127\./.test(bare);
}

/** An `Origin` header naming a loopback host (any port). */
function isLoopbackOrigin(origin: string): boolean {
	try {
		const { hostname } = new URL(origin);
		return (
			hostname === "localhost" ||
			hostname === "[::1]" ||
			/^127\./.test(hostname)
		);
	} catch {
		return false;
	}
}

/**
 * The language a harness asked for, canonicalized the way the relay canonicalizes
 * its own (`en_us` → `en-US`, `FR` → `fr`).
 *
 * An unparseable tag falls back to `en` rather than failing the run: this is a
 * capture harness, and a typo in a flag must not look like a broken app. The
 * value is served VERBATIM in the frame otherwise — the mock does not filter it
 * through the app's shipped set, because the client does that filtering itself
 * (`src/i18n/locale.ts`) and a rig may want to prove that path.
 */
function resolveHarnessLanguage(tag: string): string {
	const parts = tag.trim().replace(/_/g, "-").split("-").filter(Boolean);
	const language = parts[0];
	if (language === undefined || !/^[A-Za-z]{2,3}$/.test(language)) return "en";
	const normalized = [language.toLowerCase()];
	for (const part of parts.slice(1)) {
		if (/^[A-Za-z]{2}$/.test(part)) normalized.push(part.toUpperCase());
		else if (/^[A-Za-z]{4}$/.test(part))
			normalized.push(
				part.charAt(0).toUpperCase() + part.slice(1).toLowerCase(),
			);
		else normalized.push(part.toLowerCase());
	}
	return normalized.join("-");
}

/** The mock's mutable state: everything a request handler reads. */
export interface RelayState {
	scenario: string;
	/**
	 * The RESOLVED language the config stream serves (`/api/config/events`).
	 *
	 * A browser run of a translated screen is impossible without it: the app
	 * renders whatever this frame says, so a mock that answered `404` here left
	 * every capture English no matter what catalogue shipped. It is deliberately
	 * RUN-level state rather than scenario state — a rig sets the language once
	 * and then switches scenarios — and it defaults to `en` so every capture taken
	 * before this route existed is byte-identical. Set it through
	 * `POST /__mock/scenario` (`{scenario, language}`) or the `--language` flag.
	 */
	language: string;
	/**
	 * Which harness client pinned the current scenario, and when it last spoke.
	 *
	 * WHY THIS EXISTS (review round 3, Q7). The scenario pin reloads the world, so
	 * two harness PROCESSES sharing one relay interleave their worlds: a cell
	 * re-driven while another rig's world is pinned sees its refusal never arrive.
	 * Measured by QA at 1/10 contended against 0/10 isolated — and it silently
	 * invalidates any local write-cell number taken while a second rig drives the
	 * same relay, which is exactly what a remediation round does. Namespacing the
	 * whole world per client is a much larger change than this defect justifies, so
	 * the second half of the remedy is taken: a pin from a DIFFERENT client while
	 * the owner is still talking is refused, loudly, with the fix in the message.
	 * A client that has gone quiet for `SCENARIO_CONTENTION_MS` is treated as gone,
	 * so a sequential run of separate rigs is unaffected.
	 */
	pinnedBy: string | null;
	pinnedAt: number;
	world: ScenarioWorld;
	faults: FaultSet;
	startedAt: number;
	seq: number;
	/** The rows `--record` would write, i.e. the routes the mock records. */
	recorded: RecordedRequest[];
	/**
	 * Every request the relay SERVED, including the public ones.
	 *
	 * This is a counter of traffic, and it is exposed as `requests` because that is
	 * what a reader expects that name to mean. It used to be the TRANSCRIPT's
	 * length — the number of rows the mock records, with exactly one call site — so
	 * a probe that had fetched, streamed and screenshotted could read `requests: 0`
	 * and "prove" a recovery that never happened. A zero from a dead instrument
	 * reads exactly like evidence, and this field was one.
	 *
	 * Control routes (`/__mock/…`) are excluded: counting the reader would make the
	 * before/after comparison the capture harness makes a tautology.
	 */
	requestsServed: number;
	/** Approvals settled through `approval_answer`, so a run can assert the round trip. */
	approvalsAnswered: number;
	/** Command ids that have been admitted: what `already admitted` is about. */
	admitted: Map<string, { op: string; at: number }>;
	/**
	 * The turn-supplement ops served, with their anchor+job pair (memo §2.7).
	 * A LIST rather than a map keyed by command id: these frames carry no
	 * `command_id` (the runtime scopes them by the anchor+job pair), so there is
	 * nothing to dedupe on and a run's whole history is the useful record.
	 */
	supplementOps: Array<{ op: string; anchor: string; job: string; at: number }>;
	/**
	 * The subagent-messaging ops served (`docs/SUBAGENT_COMPOSER.md` §3.3), with
	 * the body the phone sent, so a run can prove a child send carried
	 * `child_input` + `job_id` and never a bare `steer` to the root. Beside it
	 * the per-scenario child state the ops mutate: `pausedChildren` (Stop on a
	 * child pauses it), `childAliases` (a resume's old id → new id, §3.5) and
	 * `childQueued` (steers waiting on a child, for `queued_steers`).
	 */
	childOps: Array<{
		op: string;
		jobId: string;
		body: Record<string, unknown>;
		at: number;
	}>;
	pausedChildren: Set<string>;
	childAliases: Map<string, string>;
	childQueued: Map<string, number>;
	seenTokens: Set<string>;
	/**
	 * Conversation-tag assignments written through this mock (LOH-11 S3), keyed by
	 * session id. Part of the WORLD's mutable state, cleared on every pin: a cell
	 * that toggles a tag must not leave it behind for the next cell's scenario,
	 * the same rule the project and Library stores follow above.
	 */
	tagAssignments: Map<
		string,
		{ tags: string[]; primary: SessionSummary["primary"] }
	>;
	pins: Map<string, boolean>;
	/**
	 * The mesh half's own observations, on the mock's control surface.
	 *
	 * `transferDials` counts transfers actually DIALED (a replayed request id
	 * dials nothing — the at-most-once property a wire proof asserts), and
	 * `transferJournal` is the per-key store the relay's own
	 * `mobile/transfer_receipts.py` keeps: a same-id/same-body request replays
	 * the recorded answer, a same-id/different-body request is a `409
	 * receipt_conflict`.
	 */
	transferDials: number;
	transferJournal: Map<string, { body: string; status: number; payload: Json }>;
	/** How many of the NEXT list page reads to refuse, route-scoped. A COUNT and
	 * not a boolean because a proof has to be able to fail a retry as well as the
	 * read before it — with a one-shot latch the Try again could only ever
	 * succeed. Unlike the persistent gateway fault it cannot poison the next
	 * fixture or control call. */
	failNotificationListReads: number;
	/** All public requests held in memory, so a return proof can count actual
	 * GETs. Off until a proof arms it: a full matrix must not grow this array. */
	journalAll: boolean;
	/** Origins a mutation may come from; unset means the same-origin rule is off. */
	allowedOrigins?: string[];
	submittedAt: number | null;
	/** Frames the transport delivered twice, as an observation the control surface reports. */
	duplicateDelivered: number;
	/** Set when a command was admitted under `duplicate-delivery`; cleared by the stream. */
	duplicateFramePending: boolean;
	/** True once an edge 401 has been injected mid-session, so every later request is refused. */
	expired: boolean;
	/**
	 * Which world this state describes, incremented on every pin.
	 *
	 * A timer that touches global state belongs to the world it was armed IN, not to
	 * whichever world happens to be pinned when it fires: `expireAfterS` arms its timer
	 * when a stream opens and latches `expired` seconds later, so a pin in between left
	 * the latch cleared and then re-latched by a timer nobody was waiting for — under a
	 * scenario that declares no fault at all. Comparing this counter is how a stale timer
	 * knows it is stale. It is a counter rather than the scenario NAME because a run can
	 * pin A, then B, then A again, and the third pin's timer must not be taken for the
	 * first one's.
	 */
	generation: number;
	/**
	 * The faults the INVOCATION asked for (`--fault`), kept apart from a scenario's own.
	 *
	 * The two are not the same thing and conflating them is a defect in both directions:
	 * a scenario's faults must not outlive the scenario (they model that state and no
	 * other), and `--fault` must not be cleared by a scenario that declares none — which
	 * is how every fault check in `verify.ts` starts its relay. So `state.faults` is
	 * recomputed on every pin as `baseFaults + the scenario's own`, and this field is
	 * what survives the pin. */
	baseFaults: string[];
	scenarioStartedAt: number;
	servers: RelayListener[];
	record: false | { dir: string };
}

/**
 * Build a mock relay without listening. `start()` returns the handle, so a test
 * can drive it in-process as well as over a socket.
 */
export function createRelay(options: RelayOptions = {}) {
	const fixturesDir = options.fixturesDir ?? defaultFixturesDir;
	const fix = loadFixtures(fixturesDir);

	/**
	 * Session ids the corpus captured a *live generation* for. The image endpoint
	 * requires one (`contract.md` §3.6) and it is independent of what a client is
	 * subscribed to, so this cannot be read off `world.projections`: a scenario
	 * may legitimately hold no projection for a session whose runtime is live.
	 * The image captures are the corpus's own statement of which ids those are.
	 */
	const capturedImage = (() => {
		const fixture = fix.http.get("image-ok");
		// `request` is a JSON field of the capture, so it is narrowed rather than
		// assumed; the failing alternative is a silently empty image route.
		const request = isRecord(fixture?.request) ? fixture.request : undefined;
		const requestPath = typeof request?.path === "string" ? request.path : "";
		const match =
			/^\/api\/sessions\/([0-9a-f]{12})\/image\?entry=([^&]+)&i=(\d+)$/.exec(
				requestPath,
			);
		return match
			? {
					sessionId: match[1] ?? "",
					entry: match[2] ?? "",
					index: Number(match[3] ?? 0),
					fixture,
				}
			: null;
	})();
	/**
	 * Handle → session id, read off the corpus's own resolve capture
	 * (`push-conversation-ok.json`): its recorded REQUEST names the handle and
	 * its body names the session, so the mock's mapping cannot drift from the
	 * wire the app tests against. Every other handle is the clean 404.
	 */
	const defaultPushHandles = (() => {
		const map = new Map<string, string>();
		const fixture = fix.http.get("push-conversation-ok");
		const request = isRecord(fixture?.request) ? fixture.request : undefined;
		const requestPath = typeof request?.path === "string" ? request.path : "";
		const match = /^\/api\/push\/conversation\/([^/?#]+)$/.exec(requestPath);
		const body = isRecord(fixture?.json) ? fixture.json : undefined;
		const sessionId = asString(body?.session_id) ?? "";
		if (match?.[1] !== undefined && sessionId !== "")
			map.set(decodeURIComponent(match[1]), sessionId);
		return map;
	})();
	const scenarios = buildScenarios(fix);
	/**
	 * The project store the WRITE routes mutate (see `projects.ts`). Seeded from
	 * the captured corpus, so every read it answers is byte-identical to the
	 * fixture the read path was captured against, and RESET with the world — a
	 * create in one cell's scenario must not appear in the next one's.
	 */
	const projects = createProjectsStore(fix);
	/** The inbox store (see `notifications.ts`): seeded from the synthetic
	 *  `notifications-populated` corpus and mutated by the same writes the real
	 *  routes perform, so a dismiss really removes the row a later read returns.
	 *  Reset with the world, so one cell's dismiss cannot leak into the next. */
	/**
	 * One inbox fixture's BODY, without its provenance marker.
	 *
	 * The corpus files carry `provenance` as the authority on their own origin
	 * (`fixtures/relay/README.md`), and the routes must not serve that field to a
	 * client: it is a statement about the file, not about the relay's answer.
	 * `payload` is the accessor that resolves a name across all three corpora.
	 */
	const inboxFixture = (name: string): Json => {
		const value = fix.payload(name);
		if (typeof value !== "object" || value === null) return {};
		const record = { ...(value as Record<string, Json>) };
		delete record.provenance;
		return record;
	};

	const notifications = (world: ScenarioWorld): NotificationsStore =>
		createNotificationsStore({
			seed:
				world.notifications !== undefined &&
				!isFixtureOverride(world.notifications)
					? world.notifications
					: inboxFixture("notifications-populated"),
			details: {
				n_audit: inboxFixture("notifications-detail"),
			},
		});
	let notificationsStore: NotificationsStore;
	/* Radient Guard's host-twin store, rebuilt whenever the scenario world changes
	 * (like the inbox store above), so a "Share" taken in one capture never leaks
	 * into the next scenario. */
	let guardScanned: ScenarioWorld | null = null;
	let guardStore: GuardStore | null = null;
	const guardStoreFor = (world: ScenarioWorld): GuardStore | null => {
		if (world !== guardScanned) {
			guardScanned = world;
			guardStore =
				world.guard === undefined ? null : createGuardStore(world.guard);
		}
		return guardStore;
	};
	/** The Library store (see `library.ts`): seeded from the hand-authored
	 *  `library-listing` fixture and mutated by the same writes the metadata store
	 *  performs. Reset with the world so a tag/patch in one cell cannot leak into
	 *  the next. */
	const library = createLibraryStore(fix);
	const startup = createStartupEvidence();
	const avatarCapture = createAvatarCapture();
	let avatarFixtureSessions = new Set<string>();
	// Never reuse a created identity across scenario resets: a stale client must
	// not accidentally address the next world's new conversation.
	let createdSequence = 0;
	/* The push device registry (push/ack-sync S4, ADR 0006 §3.1). The corpus
	 * holds no captures of these routes — they shipped after the last drain — so
	 * the mock models them from the core's own source (`push_devices.py`: the
	 * register upsert on `install_id`, the revoke tombstone, the state
	 * precedence) and this comment is their provenance. Rows live for the life
	 * of the process: a register upserts, a DELETE tombstones, and a list
	 * renders the state the tombstones imply. No field is invented — the shapes
	 * are the ADR's (`register` → device_id + device_key + registered_at;
	 * `list_devices` → the six base fields plus the optional name and credential
	 * facts this mock never has a reason to write). */
	const pushDevices = new Map<
		string,
		{
			device_id: string;
			platform: string;
			app_version: string;
			registered_at: number;
			last_seen_at: number;
			revoked_at?: number;
		}
	>();
	let pushDeviceSeq = 0;
	const password = options.password ?? DEFAULT_PASSWORD;
	const policyFixture = options.accountRouting;
	const cookieName = policyFixture?.cookieName ?? COOKIE_NAME;
	// Bind synthetic sessions to this run/computer even when the login password
	// is shared by the fixture cohort. Never trust a production-name cookie here.
	const sessionKey = policyFixture?.sessionKey(password) ?? password;
	/**
	 * The bare relay has NO body ceiling: the 10 MiB cap belongs to the gateway and
	 * the edge (`docs/relay/tunnel-edge.md`), and the real relay answers an 11 MiB
	 * command body with `409 session not connected` rather than a refusal. A mock
	 * that enforced it anyway rejected requests production accepts.
	 *
	 * `--max-body-bytes` opts in for a test that wants a ceiling on this process,
	 * and the `413-oversize` fault sets one to model the gateway.
	 */
	const maxBodyBytes =
		options.maxBodyBytes !== undefined && options.maxBodyBytes > 0
			? options.maxBodyBytes
			: null;
	const record = options.record ?? false;

	// A scenario or fault the registry does not know is a hard error: silently
	// substituting a default would make every downstream assertion meaningless.

	const state: RelayState = {
		scenario: options.scenario ?? "idle",
		language: resolveHarnessLanguage(options.language ?? "en"),
		pinnedBy: null,
		pinnedAt: 0,
		world: {},
		// The registries refuse an unknown name; this refuses an unknown *reason*,
		// which is the one typo that used to survive startup.
		faults: (() => {
			const parsed = parseFaults(options.faults ?? []);
			assertCapturedFaultsExist(options.faults ?? []);
			return parsed;
		})(),
		baseFaults: options.faults ?? [],
		startedAt: Date.now(),
		seq: 0,
		recorded: [],
		journalAll: false,
		failNotificationListReads: 0,
		requestsServed: 0,
		approvalsAnswered: 0,
		admitted: new Map(),
		supplementOps: [],
		childOps: [],
		pausedChildren: new Set(),
		childAliases: new Map(),
		childQueued: new Map(),
		seenTokens: new Set(),
		tagAssignments: new Map(),
		pins: new Map(),
		transferDials: 0,
		transferJournal: new Map(),
		// Wired from the options, which it must be: this field decides whether the
		// same-origin rule can *ever* allow an origin. It was declared on
		// `RelayOptions` and never copied here, so `createRelay({ allowedOrigins })`
		// silently did nothing and every caller that configured an allowlist got a
		// relay that refused it — the option read as a setting and behaved as a no-op.
		// `listen` adds the relay's own origin to whatever arrives here.
		allowedOrigins: options.allowedOrigins,
		submittedAt: null,
		duplicateDelivered: 0,
		duplicateFramePending: false,
		expired: false,
		generation: 0,
		scenarioStartedAt: Date.now(),
		servers: [],
		record: false,
	};
	const resetWorld = (): void => {
		startup.reset();
		avatarCapture.reset();
		state.world = scenarios[state.scenario]?.world() ?? {};
		// A retry may read the inbox before the sessions list. Reseed here rather
		// than making reset correctness depend on which route it reads first.
		notificationsStore = notifications(state.world);
		// Freeze fixture admission before /start can append runtime sessions.
		// Capture metadata is not a general-purpose session editing capability.
		avatarFixtureSessions = new Set(Object.keys(state.world.projections ?? {}));
		/* The store is part of the WORLD, not of the process: a cell that creates
		 *  or deletes a row must not leave it behind for the next cell's own
		 *  scenario, which is the same reasoning the faults and the expired latch
		 *  below carry. */
		projects.reset();
		library.reset();
		state.tagAssignments = new Map();
		state.scenarioStartedAt = Date.now();
		/* A state's own faults are applied WITH it: `S5/error` is reachable only when the
		 * stream comes up and THEN fails, so the scenario that models it carries the fault
		 * rather than depending on the runner having passed `--fault` (review round 8).
		 *
		 * AND A STATE THAT DECLARES NO FAULTS CLEARS THE PREVIOUS STATE'S. This branch used
		 * to leave `state.faults` untouched when the incoming world declared none, so the
		 * one fault-carrying scenario in the registry (`mid-session-401`, `401-mid-session`)
		 * outlived its own cell and stayed applied to every scenario after it. Measured on
		 * 2026-10-03: with the harness pinning scenarios per cell, the `S5/error` cell
		 * poisoned `S5/pending-ask` and the twelve cells after it — their session stream
		 * was answered 401 by a fault belonging to a scenario they never named, and the app
		 * rendered its "session expired" banner with an empty transcript in place of the
		 * state each cell declares. A fault that outlives its scenario is the mock lying
		 * about the state it is serving, which is the one thing this relay must never do. */
		const declaredFaults = state.world.faults ?? [];
		if (declaredFaults.length > 0) {
			const declared = declaredFaults.map((name) => name.split("=")[0] ?? "");
			const unknown = declared.filter(
				(name) =>
					!FAULT_NAMES.some((known) =>
						known.includes("<")
							? name.startsWith(known.slice(0, known.indexOf("<")))
							: known === name,
					),
			);
			// A typo here would be a state that quietly never happens, which is the
			// failure this whole round is about; `parseFaults` drops what it cannot name.
			if (unknown.length > 0)
				throw new Error(
					`scenario '${state.scenario}' declares an unknown fault: ${unknown.join(", ")}`,
				);
		}
		state.faults = parseFaults([...state.baseFaults, ...declaredFaults]);
		/* The mid-stream 401 latch belongs to the scenario that models it, and it must
		 * clear with it for the same reason the faults do. `401-mid-session` ends the
		 * session stream after `expireAfterS` and then refuses EVERY non-public route
		 * (`state.expired`), which is the right model inside that cell and a poisoned
		 * relay outside it: measured on 2026-10-03, when the latch outlived its cell the
		 * rest of the run rendered the app's "session expired" banner instead of the
		 * state each cell declares. Clearing it here also makes the job DETERMINISTIC —
		 * whether the latch tripped at all depended on whether that one cell's stream
		 * happened to live past its own two-second grant, so the same commit could run
		 * green or red. */
		state.expired = false;
		/* The world's own identity, so a timer armed in the previous one can see that it is
		 * stale. `expireAfterS` fires seconds after a stream opens, and the pin has already
		 * cleared the latch by then: measured 2026-10-03, pinning `mid-session-401`, opening
		 * its stream and pinning `idle` 0.4 s later read `faults: []` and 200, and the SAME
		 * request read 401 three seconds later — the W3 symptom one pin later, under a
		 * scenario that declares no fault. See `state.generation`. */
		state.generation += 1;
		// Per-scenario ledgers reset with the scenario, so a duplicate-detection
		// test cannot inherit an id admitted by the previous scenario.
		state.admitted = new Map();
		state.supplementOps = [];
		state.childOps = [];
		state.pausedChildren = new Set();
		state.childAliases = new Map();
		state.childQueued = new Map();
		state.seenTokens = new Set();
		state.pins = new Map();
		state.duplicateFramePending = false;
		state.duplicateDelivered = 0;
	};

	if (options.scenario !== undefined) {
		// Resolve through the alias table first and fail loudly on an unknown name:
		// `--scenario relay-down` is what a person types, and silently substituting
		// the default would make every downstream assertion meaningless.
		state.scenario = resolveScenarioName(options.scenario, scenarios);
		if (!scenarios[state.scenario]) {
			throw new Error(
				`unknown scenario: '${options.scenario}'.\nKnown scenarios:\n  ` +
					scenarioNames(scenarios).join("\n  "),
			);
		}
	}
	resetWorld();

	// Diagnostics go to stderr, never stdout: stdout is reserved for
	// machine-readable output (`--print-port`), and a run that mixes the two
	// reads a log line as a port number.
	const log: (...args: unknown[]) => void = options.quiet
		? () => {}
		: (...args: unknown[]) => console.error(...args);

	/**
	 * A `RELAY_DETAIL` sentence from the captured gateway constants.
	 *
	 * The constants file is a JSON capture, so its `relay_detail` map is narrowed
	 * here once rather than indexed as if it were typed; a missing reason is a
	 * hard error, since the alternative is a 503 whose body says `undefined`.
	 */
	/**
	 * Fault names that name a captured body, validated at STARTUP.
	 *
	 * `--fault 503-<typo>` used to be accepted and then answer `500 no such gateway
	 * reason` on the first request — the same class of typo the scenario and fault
	 * registries refuse outright. A mock that starts and then fails per request
	 * turns a typo into a confusing client-side failure.
	 */
	// A function DECLARATION, not a const arrow: it is called while the `state`
	// object is built, which is above where the gateway helpers are defined, and a
	// const would be in its temporal dead zone at that point.
	function assertCapturedFaultsExist(faults: string[]): void {
		for (const fault of faults) {
			// The captured-body faults carry their key in the NAME (`503-<reason>`,
			// `gateway-<key>`), not after an `=`: only the timed faults (`sse-cut-after=6`)
			// use `=`.
			const name = (fault.split("=")[0] ?? "").trim();
			if (name.startsWith("503-")) {
				const value = name.slice("503-".length);
				// `gatewayReasons()` is the captured constants' own key list, so the
				// check cannot drift from the corpus.
				const reasons = fix.gatewayReasons();
				if (!reasons.includes(value)) {
					throw new Error(
						`unknown 503 reason: '${value}'. Known reasons: ${reasons.join(", ")}`,
					);
				}
				continue;
			}
			if (name.startsWith("gateway-")) {
				const value = name.slice("gateway-".length);
				if (GATEWAY_FAILURES[value] === undefined) {
					throw new Error(
						`unknown gateway failure body: '${value}'. Known keys: ${Object.keys(
							GATEWAY_FAILURES,
						)
							.sort()
							.join(", ")}`,
					);
				}
			}
		}
	}

	const gatewayBody = (key: string): Json => {
		const body = GATEWAY_FAILURES[key];
		if (body === undefined)
			throw new Error(`no such gateway failure body: ${key}`);
		return body.json;
	};

	const gatewayDetail = (reason: string): string => fix.gatewayDetail(reason);

	/**
	 * The gateway's own refusal for a scenario's or fault's failure key, or `null`
	 * when the key is not a refusal at all.
	 *
	 * ONE definition for three callers: the blanket refusal that fronts every route,
	 * the mid-session fault, and the `refused` stream mode that fails the session's
	 * event channel ALONE. A second spelling would let the same key answer different
	 * bodies depending on which path reached it, which is the divergence this file
	 * already has a note about (`503-` keys sharing a prefix across two spaces).
	 *
	 * `tag` is the label fragment the caller finishes the request with: the reason for
	 * a `<prefix>-<reason>` key, the key itself for a named body.
	 */
	const gatewayRefusalFor = (
		key: string,
	): {
		status: number;
		json: Json;
		headers?: Record<string, string>;
		tag: string;
	} | null => {
		const body = GATEWAY_FAILURES[key];
		if (body !== undefined) {
			return { status: body.status, json: body.json, tag: key };
		}
		if (!key.startsWith("503-")) return null;
		const reason = key.slice(4);
		const refusal = gatewayUnavailable(gatewayDetail(reason), reason);
		return {
			status: 503,
			json: refusal.json,
			headers: refusal.headers,
			tag: reason,
		};
	};

	/* --------------------------------------------------------------- helpers -- */

	/**
	 * Append the user's row to a projection, as the runtime does on admission.
	 *
	 * Both halves matter to the duplicate-delivery fault. The row is what the
	 * client must fold (two deliveries, one row); the version bump is what makes
	 * the frame admissible at all, since a frame whose version is not newer than
	 * the client's current one is discarded as stale — and then "one row" would be
	 * true for the wrong reason.
	 */
	const appendUserRow = (
		projection: SessionProjection,
		commandId: string,
		text: unknown,
		images: SessionProjection["transcript"][number]["images"],
	): void => {
		projection.version =
			(typeof projection.version === "number" ? projection.version : 1) + 1;
		projection.transcript = [
			...(projection.transcript ?? []),
			{
				// The bare command id, as the daemon writes it (`tui_handle.py` hands
				// `message_id=command_id` to the session): the phone's pending row
				// reconciles on exactly that id, so a `user-` prefix here left every
				// sent message on screen twice against this mock (PR #191, Q2/U5).
				id: commandId,
				kind: "user",
				text: typeof text === "string" ? text : "",
				tool_call_id: "",
				tool_name: "",
				tool_state: "interrupted",
				summary: "",
				intent: "",
				diff_added: 0,
				diff_removed: 0,
				elapsed_s: 0,
				error: "",
				details: {},
				images,
				final: true,
				text_complete: true,
			},
		];
	};

	const nowIso = (): string => new Date().toISOString();

	const sendJson = (
		res: ServerResponse,
		status: number,
		body: unknown,
		headers: Record<string, string> = {},
	): void => {
		const payload = JSON.stringify(body);
		// The relay gzips per-route when the client asks and the body is ≥ 1024
		// bytes — never as middleware, because middleware would buffer the SSE
		// stream. Reproducing it here means a client that forgets to decode is
		// caught locally instead of on a phone.
		const wantsGzip = /gzip/.test(
			String(res.req?.headers["accept-encoding"] ?? ""),
		);
		const useGzip = wantsGzip && Buffer.byteLength(payload) >= 1024;
		const out = useGzip ? gzipSync(payload) : Buffer.from(payload);
		const finalHeaders = {
			"content-type": "application/json",
			...(useGzip ? { "content-encoding": "gzip" } : {}),
			...headers,
		};
		res.writeHead(status, { ...finalHeaders, "content-length": out.length });
		res.end(out);
	};

	const sendText = (
		res: ServerResponse,
		status: number,
		text: string,
		headers: Record<string, string> = {},
	): void => {
		const out = Buffer.from(text, "utf8");
		res.writeHead(status, {
			"content-type": "text/plain; charset=utf-8",
			...headers,
			"content-length": out.length,
		});
		res.end(out);
	};

	/** Send a fixture's recorded response verbatim (status, headers, body). */
	const sendFixture = (
		res: ServerResponse,
		name: string,
		overrides: FixtureResponseOverride = {},
	): void => {
		const response = { ...fix.response(name), ...overrides };
		const headers = { ...response.headers, ...(overrides.headers ?? {}) };
		if (response.json !== undefined) {
			sendJson(res, response.status, response.json, headers);
			return;
		}
		if (
			typeof response.text === "string" &&
			headers["content-type"]?.includes("html")
		) {
			const out = Buffer.from(response.text, "utf8");
			res.writeHead(response.status, {
				...headers,
				"content-length": out.length,
			});
			res.end(out);
			return;
		}
		sendText(res, response.status, response.text ?? "", headers);
		return;
	};

	/**
	 * A scenario's projects override, which may be a bare BODY or a whole RECORDED
	 * RESPONSE.
	 *
	 * The two are told apart the way `world.past` is (a value, or an override): a
	 * recorded response always carries a numeric `status`, and a wire body for these
	 * two routes never does — `{"projects": [...]}` and `{"project": …, "links": […]}`
	 * are the only shapes either one has. Returning a bare body is the common case
	 * (an empty listing); the recorded form exists so a refusal cell can drive a real
	 * status AND a real body.
	 */
	const sendRecordedOrBody = (
		res: ServerResponse,
		value: Json | FixtureResponseOverride,
	): void => {
		if (isRecord(value) && typeof value.status === "number") {
			// `value.status` is narrowed to `number` by the guard, and it has to be
			// read back off `value` rather than destructured through the
			// `FixtureResponseOverride` cast: that type declares `status?: number`,
			// so destructuring re-widens it to `number | undefined` and the two
			// `send*` calls below stop compiling. This is the file the HARNESS
			// config (`tools/tsconfig.json`, what `pnpm e2e:typecheck` runs) gates
			// on, and it is not the same config as the root `tsconfig.tools.json`:
			// a run of the root one alone misses this error entirely.
			const { headers, json, text } = value as FixtureResponseOverride;
			if (json !== undefined) {
				sendJson(res, value.status, json, headers ?? {});
				return;
			}
			sendText(res, value.status, text ?? "", headers ?? {});
			return;
		}
		sendJson(res, 200, value as Json);
	};

	/** The session rows for the listing, in the relay's own rank order. */
	const rowsFor = (): SessionSummary[] => {
		const world = state.world;
		const overrides = world.rowOverrides ?? {};
		/* Per-session overrides win over the blanket ones: `unseen` is a fact about
		 * ONE conversation, and the §1.4 equality cell needs a mix. */
		const perSession = world.rowOverridesById ?? {};
		const rows = Object.values(world.projections ?? {}).map((projection) => {
			const row = rowFrom(projection, overrides);
			const specific = perSession[projection.session_id];
			if (specific !== undefined) Object.assign(row, specific);
			/* A tag write through this mock OUTLIVES the scenario's seed overrides,
			 *  the same way a pin or a seen receipt does: the next list frame (and
			 *  the sheet's read-back) must paint the assignment the route accepted, or
			 *  the harness would show an optimistic toggle that never settles. */
			const assigned = state.tagAssignments.get(projection.session_id);
			if (assigned !== undefined) {
				const names = new Map(
					(world.sessionTags?.catalogue ?? []).map((tag) => [tag.id, tag.name]),
				);
				row.tags = assigned.tags.map((id) => ({
					id,
					name: names.get(id) ?? id,
				}));
				row.primary = assigned.primary ?? null;
			}
			return row;
		});
		// The heartbeat flip is a *time* signal, not a flag: before
		// HEARTBEAT_TIMEOUT_S the registration is vouched for, after it the
		// counts go null while the section stays active. Reproducing the
		// transition (not just its end state) is what lets a client's two-sample
		// comparison be tested at all.
		if (world.rowOverridesAfterHeartbeat) {
			const elapsed = (Date.now() - state.scenarioStartedAt) / 1000;
			if (elapsed >= (world.heartbeatTimeoutS ?? 45)) {
				for (const row of rows)
					Object.assign(row, world.rowOverridesAfterHeartbeat);
			}
		}
		const rank = (row: SessionSummary): number =>
			row.pinned ? 0 : row.section === "active" ? 1 : 2;
		return rows.sort((a, b) => rank(a) - rank(b) || b.mtime - a.mtime);
	};

	/** The peer rows a client asked for — WIRE rows, served verbatim.
	 *
	 * Partial BY DESIGN: a remote row carries no `cwd`/`model_label` and none of
	 * the local live fields (`ScenarioWorld.peerRows` states the split). The one
	 * cast here is the type system meeting the wire: `SessionSummary` describes
	 * the phone row, while these are the relay's raw federated rows, and the
	 * frame's `sessions` array is the WIRE's shape rather than this mock's object
	 * model. Nothing is filled in — a client that needs a default reads it at its
	 * own boundary. */
	const peerRowsFor = (): SessionSummary[] =>
		(state.world.peerRows ?? []) as unknown as SessionSummary[];

	const listBody = (includePeers: boolean): SessionListFrame => {
		const world = state.world;
		const degraded = world.listOverrides?.degraded ?? [];
		/* The peers' rows are appended BELOW the local ones — the relay's own order
		 * (`mobile/mesh.py` pages the local rows first, then the ranked extras) —
		 * and ONLY when the request asked for them: a client that asks on one
		 * transport and not the other watches the rows vanish on the next repaint,
		 * which is the flap the relay's contract warns about and the wire proof
		 * asserts against. */
		const rows = includePeers ? [...rowsFor(), ...peerRowsFor()] : rowsFor();
		/* The frame-level `unread` block (S1, ADR 0006 §1.1): `count` is computed
		 * from the SAME rows this frame carries, so the equality the daemon
		 * guarantees (count == unseen rows) cannot drift here either. A degraded
		 * listing is not an empty pile: `count` is ABSENT, never 0.
		 *
		 * The daemon's DEGRADED SHAPE (`SessionTable._unread_aggregate`): ANY
		 * listing degradation answers `{"degraded": [...]}` alone — no `count`, no
		 * `revision` — and only a healthy listing carries the pair. The mock used to
		 * send a revision on the degraded shape too, which is how a client schema
		 * that required it passed here and failed against the real daemon. */
		const unread =
			degraded.length > 0
				? { degraded: [...degraded] }
				: {
						count: rows.filter((row) => row.unseen === true).length,
						revision: [rows.length, state.seenTokens.size, 0] as [
							number,
							number,
							number,
						],
						degraded: [],
					};
		return {
			sessions: rows,
			degraded,
			/* The capability block rides BOTH transports off this one builder, so the
			 * REST read and the SSE frame cannot describe the mic differently — and the
			 * scenario's own `voice` override is applied here rather than to a copy of
			 * the frame, which is what lets `voice` advertise a path and
			 * `voice-absent` omit the key entirely.
			 *
			 * The tags block is the same rule: present only when the scenario serves
			 * the tag routes. Absence is an older relay, and the app must render no
			 * tag UI against one — so the mock cannot default it on. */
			capabilities: (() => {
				const capabilities = capabilityBlock(
					fix.list("sessions-empty").capabilities,
					world.voice,
				);
				if (world.sessionTags !== undefined) {
					capabilities.session_tags = { available: true };
				}
				/* Radient Guard's twin: advertised ONLY when the scenario serves it, so
				 *  every other scenario stays an older relay and the phone's calm
				 *  "unavailable" state is photographed against a real absence. */
				if (world.guard !== undefined) {
					capabilities.features = {
						...(capabilities.features ?? {}),
						guard: 1,
					};
				}
				/* The `$skill` licence, a TOP-LEVEL key (never `remote_sessions.
				 *  skill_invocation`, which stays false). Present only when the
				 *  scenario serves the picker: absence is an older relay. */
				if (world.skills !== undefined) {
					capabilities.skill_invocation = { available: true };
				}
				/* `agent`/`team` license the start fields AND the roster route
				 *  (local-operator #4367); advertised only when the scenario serves
				 *  a roster, so every other scenario stays an older relay. */
				if (world.startTargets !== undefined) {
					capabilities.session_start = {
						...(capabilities.session_start ?? {}),
						agent: true,
						team: true,
					};
				}
				/* Subagent messaging (`docs/SUBAGENT_COMPOSER.md` §3.7): the relay
				 *  republishes `server/features.py`'s `subagent_messaging: 1`. Only
				 *  when the scenario serves the child ops, so every other scenario is
				 *  the older relay the child page's read-only state is captured on. */
				if (world.subagentMessaging === true) {
					capabilities.features = {
						...(capabilities.features ?? {}),
						subagent_messaging: 1,
					};
				}
				if (world.remoteSessions === true) {
					capabilities.remote_sessions = {
						available: true,
						version: 1,
						view: true,
						history: true,
						media: true,
						supported_command_ops: ["prompt", "steer"],
						supported_media_kinds: ["image", "video", "file"],
						file_sources: ["retained_document"],
						audio_upload: false,
						skill_invocation: false,
						supplements: world.remoteSupplements === true,
						...(world.remoteSupplements
							? { supplement_kinds: ["document", "file", "sound"] }
							: {}),
						document_upload: false,
					};
				}
				return capabilities;
			})(),
			unread,
			/* THE INBOX COUNTS RIDE THE LIST FRAME (contract §5.4). Both new entry
			 * points read the badge from here, and the mock answered only
			 * `sessions`/`degraded`/`capabilities`/`unread` — so the count the design
			 * puts on the home bell and the conversations rail had never rendered in
			 * a frame: a designed state nobody had seen (design review D3). */
			notifications: (() => {
				const counts = notificationsStore.page("all", 1) as unknown as {
					unread_count?: number;
					waiting_count?: number;
					waiting_unread_count?: number;
					high_water?: number;
				};
				return {
					unread_count: Number(counts.unread_count ?? 0),
					waiting_count: Number(counts.waiting_count ?? 0),
					waiting_unread_count: Number(counts.waiting_unread_count ?? 0),
					high_water: Number(counts.high_water ?? 0),
				};
			})(),
		};
	};

	/** Find a projection by session id, or by the captured id for `{id}`-less routes. */
	const projectionFor = (id: string): SessionProjection | undefined =>
		state.world.projections?.[id];

	/* -------------------------------------------------------------- recording -- */

	/** Never record a credential: the login form's password and the cookie value. */
	const redactBody = (raw: string): string =>
		typeof raw === "string"
			? raw.replace(/(^|&)password=[^&]*/gi, "$1password=<redacted>")
			: raw;

	const recordRequest = (
		entry: Record<string, Json | undefined>,
	): RecordedRequest => {
		state.seq += 1;
		const row: RecordedRequest = { seq: state.seq, at: nowIso(), ...entry };
		state.recorded.push(row);
		return row;
	};

	/* ------------------------------------------------------------------- SSE -- */

	/**
	 * Open a stream, send frames, and honour the fault layer.
	 * `frames()` yields `{event, data}` synchronously or as a promise of one.
	 */
	const openStream = async (
		req: IncomingMessage,
		res: ServerResponse,
		{ kind, frames, seed, onTick, duplicate }: StreamOptions,
	): Promise<void> => {
		res.writeHead(200, SSE_HEADERS);
		res.flushHeaders?.();
		const faults = state.faults.sse;
		let closed = false;
		let tick = 0;
		let lastWrite = Date.now();
		const timers: Array<ReturnType<typeof setTimeout>> = [];
		const write = (chunk: string): void => {
			if (closed || res.writableEnded) return;
			if (faults.splitChunks) {
				// A frame split across TCP chunks is what an SSE framer must
				// survive; writing half of `data:` then the rest is the real shape.
				const mid = Math.max(1, Math.floor(chunk.length / 2));
				res.write(chunk.slice(0, mid));
				const t = setTimeout(() => {
					if (!closed) res.write(chunk.slice(mid));
				}, faults.chunkGapMs);
				timers.push(t);
			} else res.write(chunk);
			lastWrite = Date.now();
		};
		const cleanup = () => {
			closed = true;
			for (const t of timers) clearTimeout(t);
			clearInterval(keepalive);
			clearInterval(pump);
			if (cutTimer) clearTimeout(cutTimer);
			if (expireTimer) clearTimeout(expireTimer);
		};
		res.on("close", cleanup);

		// The seed frame: a reconnecting client renders without waiting for a
		// change, which is why a snapshot protocol can afford reconnect-on-EOF.
		if (seed && !faults.noSeed) write(sseFrame(seed.event, seed.data));

		// Two faults need a *second* write to exist at all, and a scenario with no
		// stream mode would otherwise never reach the code that produces one. They
		// are scheduled here, off the seed, so they fire in every scenario.
		if (seed && faults.dropMidFrame) {
			// A torn frame: half of one frame, then the socket dies. The client's
			// framer holds an incomplete event with no blank-line terminator — the
			// case that must not render as a permanently stuck row.
			const torn = sseFrame(seed.event, seed.data);
			const half = Math.max(1, Math.floor(torn.length / 2));
			const t = setTimeout(() => {
				if (closed) return;
				res.write(torn.slice(0, half));
				const t2 = setTimeout(
					() => {
						if (!closed) res.destroy();
					},
					Math.max(5, faults.chunkGapMs),
				);
				timers.push(t2);
			}, 250);
			timers.push(t);
		}

		if (seed && faults.staleVersion) {
			// An older `version` arriving after a newer one: `contract.md` §6.5 says a
			// client drops `incoming.version < current.version`, and that the seed
			// after a reconnect is authoritative regardless. Both halves need this
			// frame to be tested at all.
			const t = setTimeout(() => {
				if (closed) return;
				const source = isRecord(seed.data) ? seed.data : {};
				const older: Record<string, unknown> = { ...structuredClone(source) };
				older.version = Math.max(1, Number(source.version ?? 1) - 5);
				write(sseFrame(seed.event, older));
			}, 600);
			timers.push(t);
		}

		// Keep-alive is an SSE *comment*, sent after 25 s of quiet, with no event
		// name. `silentAfterSeed` removes it: a stream that stalls without
		// keep-alives is the case a client must detect by itself.
		const keepalive = setInterval(() => {
			if (closed) return;
			if (faults.silentAfterSeed) return;
			if (Date.now() - lastWrite >= SSE_KEEPALIVE_S * 1000)
				write(SSE_KEEPALIVE);
		}, 1000);

		const intervalMs = state.world.stream?.intervalMs ?? 700;
		const pump = setInterval(() => {
			if (closed) return;
			// `silent-stall` is a stream that opens, seeds, and then says nothing —
			// no frames, no keep-alives. The keep-alive interval honours this too;
			// without the guard here the fault still pumped turn frames and the
			// declared adversity did not exist.
			if (faults.silentAfterSeed) return;
			// A duplicated *transport* delivery, injected at the stream rather than at
			// the command endpoint: the fault has to be visible on the wire, because a
			// client without de-duplication is what it exists to fail. Both copies are
			// one byte string written twice — anything else (a bump between them, a
			// different event) would be a new event rather than a duplicate of one.
			if (state.duplicateFramePending) {
				const copy = duplicate?.() ?? null;
				if (copy) {
					const bytes = sseFrame(copy.event, copy.data);
					write(bytes);
					write(bytes);
					state.duplicateDelivered += 2;
				}
				state.duplicateFramePending = false;
			}
			const next = frames(tick);
			tick += 1;
			if (!next) return;
			if (next === "end") {
				// A clean end-of-body, no error frame and no status change: this is
				// exactly how the gateway's 60 s cap ends a stream, and an early EOF
				// carries no information about why it ended.
				cleanup();
				res.end();
				return;
			}
			write(sseFrame(next.event, next.data));
		}, intervalMs);
		timers.push(pump);

		// A 401 mid-stream: the edge's session grant expired. The stream ends and
		// the *next* request is refused with the re-auth hint header.
		let expireTimer: ReturnType<typeof setTimeout> | undefined;
		if (faults.expireAfterS !== undefined) {
			// The grant belongs to the world this stream was opened in. A pin re-arms the relay
			// for another scenario, and this stream's deadline must not latch a 401 onto a world
			// that never declared one — so a stale timer ends its own (now meaningless) stream
			// and stops there. See `state.generation`.
			const armedIn = state.generation;
			expireTimer = setTimeout(() => {
				if (state.generation !== armedIn) {
					cleanup();
					res.end();
					return;
				}
				state.expired = true;
				cleanup();
				res.end();
			}, faults.expireAfterS * 1000);
			timers.push(expireTimer);
		}

		let cutTimer: ReturnType<typeof setTimeout> | undefined;
		if (faults.cutAfterS !== undefined) {
			// A *clean* end-of-body: no error frame, no sentinel, no status change —
			// exactly how the gateway's `MAX_STREAM_SECONDS` cap ends a stream, which
			// is why an early EOF carries no information about why it ended.
			cutTimer = setTimeout(() => {
				cleanup();
				res.end();
			}, faults.cutAfterS * 1000);
			timers.push(cutTimer);
		}
		if (onTick) onTick({ cleanup, write });
		log(`  stream open  ${kind}`);
	};

	/**
	 * The session stream's frames for one projection: a growing assistant row,
	 * then a settle. Deterministic by tick, so "streaming then settled" is
	 * reproducible rather than flaky.
	 */
	/**
	 * The S5 streaming-tables growth: a table that arrives a piece at a time.
	 *
	 * Deterministic by tick, and the ORDER matters: the divider and the first row
	 * land in the SAME tick, because a divider alone is a legal 0-row table (the
	 * parser's own "grows rows one frame at a time" contract) and U-38's structure
	 * rule reads a 0-body-row frame as the half-recognised-table defect. The first
	 * tick — header only — is deliberately NOT a table (the divider rule), which
	 * is the honest source frame a mid-stream reader sees.
	 */
	const tableArrival = (tick: number, settled: boolean): string => {
		const header = "| shard | state |";
		const divider = "| --- | --- |";
		const rows = ["| 1 | ok |", "| 2 | ok |", "| 3 | ok |", "| 4 | ok |"];
		const body =
			tick === 0
				? ""
				: [divider, ...rows.slice(0, Math.min(tick, rows.length))].join("\n");
		const text = `Reconciling the shards:\n\n${header}${body === "" ? "" : `\n${body}`}`;
		return settled ? `${text}\n\n214 shards scanned, 0 failed.` : text;
	};

	const sessionFrames = (
		projection: SessionProjection,
		serialize: (frame: SessionProjection) => SessionProjection,
	): ((tick: number) => StreamFrame | "end" | null) => {
		const stream = state.world.stream ?? { mode: "idle" };
		if (stream.mode === "idle") {
			/* An idle runtime still answers an admission with a frame: the real
			 * relay pushes the projection that carries the new user row. Without
			 * it, an idle world never showed a sent message until a reconnect, and
			 * the phone's pending row never handed over (PR #191, Q2). Only a
			 * version NEWER than the last one this stream sent is pushed, so a
			 * quiet session stays quiet. */
			let sent = projection.version ?? 1;
			return () => {
				const current = projection.version ?? 1;
				if (current <= sent) return null;
				sent = current;
				return { event: "projection", data: serialize(projection) };
			};
		}
		if (stream.mode !== "streaming") return () => null;
		const settleAfter = stream.settleAfterTurns ?? 6;
		const growth = stream.growth === "table" ? tableArrival : null;
		let version = projection.version ?? 1;
		let text = "";
		return (tick) => {
			if (tick > settleAfter) return null;
			version += 1;
			const settled = tick === settleAfter;
			if (growth !== null) {
				text = growth(tick, settled);
			} else {
				text = settled
					? `${text}\n\nReconciliation finished: 214 files scanned, 3 edits applied.`
					: `${text}${" ".repeat(0)}${tick === 0 ? "" : "\n"}pass ${tick}: scanning shard ${tick}…`;
			}
			const frame = { ...projection };
			frame.version = version;
			frame.streaming = !settled;
			frame.activity = settled ? "" : "responding";
			frame.activity_started_s = settled ? null : tick * 0.7;
			if (settled) {
				frame.stop_reason = stream.settleStopReason ?? "completed";
				frame.cut_off = stream.settleCutOff ?? false;
				// The captured `attention` block is the corpus's own `CompletionAttention`
				// (fixtures/relay/sse/sse-attention-complete.json), replayed rather than
				// re-typed; only `kind` is derived, from the stop reason this scenario
				// declared. The cast is the corpus-admission seam described in shape.ts.
				const attention = fix.frame("sse-attention-complete").data;
				if (isRecord(attention)) {
					frame.attention = {
						...structuredClone(attention),
						kind: frame.stop_reason === "aborted" ? "interrupted" : "complete",
					} as CompletionAttention;
				}
			}
			frame.transcript = [
				...projection.transcript,
				{
					id: "streaming-assistant-row",
					kind: "assistant",
					text,
					tool_call_id: "",
					tool_name: "",
					tool_state: "interrupted",
					summary: "",
					intent: "Responding",
					diff_added: 0,
					diff_removed: 0,
					elapsed_s: settled ? tick * 0.7 : 0,
					error: "",
					details: {},
					images: [],
					final: settled,
					text_complete: settled,
				},
			];
			// An out-of-order version *after* a newer one is the fencing case:
			// the client must drop `incoming.version < current.version`.
			if (state.faults.sse.staleVersion && tick === settleAfter - 1)
				frame.version = Math.max(1, version - 5);
			return { event: "projection", data: serialize(frame) };
		};
	};

	/** A byte count as the relay's own sentence spells it (`10 MiB`, `64 KiB`). */
	const formatBytes = (bytes: number): string => {
		const mib = bytes / (1024 * 1024);
		if (mib >= 1) return `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MiB`;
		const kib = bytes / 1024;
		return `${Number.isInteger(kib) ? kib : kib.toFixed(1)} KiB`;
	};

	/* --------------------------------------------------------------- routing -- */

	/** Read the whole body as BYTES, refusing anything above the ceiling. */
	const readBodyBuffer = (req: IncomingMessage): Promise<Buffer> =>
		new Promise((resolvePromise, reject) => {
			const chunks: Buffer[] = [];
			let size = 0;
			req.on("data", (chunk: Buffer) => {
				size += chunk.length;
				const bodyCeiling = state.faults.http.oversizeLimit ?? maxBodyBytes;
				if (bodyCeiling !== null && size > bodyCeiling) {
					// Stop *reading* but never destroy the socket: destroying it here
					// closes the connection before the 413 can be written, and the
					// client then sees a transport error instead of the gateway's own
					// refusal — the one response a 413 check exists to observe.
					// `resume()` drains what the client is still sending so the
					// response can reach it.
					reject(
						Object.assign(new Error("request body exceeds the ceiling"), {
							tooLarge: true,
						}),
					);
					req.resume();
					return;
				}
				chunks.push(chunk);
			});
			req.on("end", () => resolvePromise(Buffer.concat(chunks)));
			req.on("error", reject);
		});

	/**
	 * The whole body as text — every route's read but the voice upload's.
	 *
	 * `/api/transcribe` reads BYTES (`readBodyBuffer`): its body is the recording
	 * itself, and a `utf8` round trip would both corrupt the part and lose the
	 * byte count the size cap is measured in. Every other route parses JSON or a
	 * form, where the string view is what the relay's own reader hands its parser.
	 */
	const readBody = async (req: IncomingMessage): Promise<string> =>
		(await readBodyBuffer(req)).toString("utf8");

	/**
	 * A request body parsed as JSON, or `undefined` when it is not JSON at all.
	 *
	 * `undefined` is deliberate and is not an error: the real relay reads
	 * `await request.json()` inside a `try`, and a body it cannot parse — empty,
	 * truncated, or not JSON — arrives at the project routes as `None` and is
	 * answered `400 {"error": "request body must be an object"}` (MEASURED: a
	 * `DELETE` with no body at all answers exactly that, and so does a JSON array).
	 * The store is what turns this into that refusal, so the mapping lives in one
	 * place rather than at each route.
	 */
	const parseJsonBody = (raw: string): unknown => {
		if (raw.trim() === "") return undefined;
		try {
			return JSON.parse(raw) as unknown;
		} catch {
			return undefined;
		}
	};

	/**
	 * A pathname with its percent-escapes resolved, or the raw value when it is
	 * malformed — which is what aiohttp routes against.
	 *
	 * THIS IS THE MILESTONE-REMOVE ROUTE'S OWN SHAPE, and the reason the phone
	 * carries a slash guard: `{name:str}` is `[^/]+` over the DECODED path, so a
	 * milestone named `ship/v2` decodes to two segments and reaches NO route at
	 * all (MEASURED: `DELETE …/milestones/ship%2Fv2` and the raw form both answer
	 * the server's own plain-text `404 Not Found`, with no JSON body). Matching the
	 * raw pathname here would route it happily and hand the store a name no other
	 * surface could ever address — a mock more capable than the relay, which is
	 * the one direction this file must not lean.
	 */
	const decodedPathname = (value: string): string => {
		try {
			return decodeURIComponent(value);
		} catch {
			return value;
		}
	};

	const handleCommand = async (
		req: IncomingMessage,
		res: ServerResponse,
		sessionId: string,
		body: Record<string, unknown>,
		rawBody: string,
	): Promise<void> => {
		const world = state.world;
		if (world.commandOverride) {
			sendFixture(res, world.commandOverride);
			return;
		}

		if (
			body === undefined ||
			typeof body !== "object" ||
			Array.isArray(body) ||
			body === null
		) {
			sendFixture(res, "command-body-not-object");
			return;
		}
		// Machine-held proof material is dropped rather than refused, so a client
		// learns nothing about its shape — the relay's own rule.
		const op = body.op;
		if (typeof op !== "string" || op === "") {
			sendFixture(res, "command-invalid-op-missing");
			return;
		}

		// The liveness check comes FIRST, and `contract.md` §4.3 is explicit that the
		// handler order is the contract: the real relay answers an unknown session
		// with `409 {"error":"session not connected"}` before it ever looks at the op.
		// The mock used to refuse the op first, so a client could read its 422 and
		// never see the 409 production sends.
		// The relay's order, and it differs by op: `prompt` checks liveness first, every
		// other op is VALIDATED first (`validate_control_frame` sits between the lookup and
		// the 409). A round-3 QA pass proved the difference live against an isolated
		// daemon: a malformed `approval_answer` or `steer` on an unknown session is `422`,
		// not `409`. An earlier revision of this block had liveness first for every op —
		// faithful for `prompt`, lenient for the rest.
		if (op !== "prompt") {
			const refusal = shapeRefusal(op, body);
			if (refusal !== null) {
				sendJson(res, refusal.status, refusal.body);
				return;
			}
		}
		if (!projectionFor(sessionId)) {
			sendFixture(res, "command-unknown-session");
			return;
		}

		// Ordering matters here and a review round caught it: the relay resolves the
		// SESSION before it looks at the op (`_entry_for_session` → `except KeyError:
		// 409`), so a live-but-unknown id is `409 session not connected` for every op.
		// With this block above the check, the mock answered
		// `200 {"ok":true,"detail":"no approval was pending"}` for the same request —
		// lenient exactly where the divergence table promises fidelity.
		// The approval round trip. Without this op the mock answered
		// `command-unknown-op`, so the pending card's approve/deny/settle path could not
		// be exercised against the mock at all — only in a stream's own rig.
		//
		// Validation is the contract's (§4.3): `request_id` a non-empty string,
		// `approved` a bool, `remember` a bool when present. The SUCCESS detail is the
		// runtime's own sentence passed through by the relay (`daemon.py:4041` returns
		// the runtime's reply), so this sentence is the mock's — the shape, not the
		// wording, is what the contract pins.
		if (op === "approval_answer") {
			// Shape was already refused above, for this op and every other non-`prompt` one:
			// one validation, one place, so the two orders cannot drift apart.
			const requestId = String(body.request_id);
			// Settling is what makes the round trip observable: the stream's next frame
			// carries the projection without the pending request, so a client that never
			// settles the card is caught by a later frame rather than by a poll.
			const live = world.projections?.[sessionId];
			const pending = live?.pending;
			if (live === undefined || pending === undefined || pending === null) {
				sendJson(res, 200, { ok: true, detail: "no approval was pending" });
				return;
			}
			if (pending.request_id !== requestId) {
				sendJson(res, 200, {
					ok: true,
					detail: "no approval was pending for that request id",
				});
				return;
			}
			// The web client also sends `question_index` for asks; the relay ignores
			// unknown fields, so they are ignored here rather than refused.
			live.pending = null;
			if ("pending_count" in live) live.pending_count = 0;
			state.approvalsAnswered += 1;
			sendJson(res, 200, { ok: true, detail: "approval recorded" });
			return;
		}

		// Two ops the client may type but the relay refuses: a native app must not
		// build UI on them.
		if (op === "new_conversation") {
			sendFixture(res, "op-new-conversation");
			return;
		}
		if (op === "resume_session") {
			sendFixture(res, "op-resume-session");
			return;
		}

		if (op === "prompt" || op === "steer") {
			if (!("command_id" in body)) {
				sendFixture(res, "command-missing-command-id");
				return;
			}
			if (!UUID_RE.test(String(body.command_id))) {
				sendFixture(res, "command-invalid-uuid");
				return;
			}
			// `prompt` reaches its text rule HERE (its liveness check comes first, so
			// `shapeRefusal` never sees it), and `steer` reaches it twice — once above for the
			// unknown-session order and once here for the live one. Same helper, same sentence.
			if (op === "prompt") {
				const textRefusal = textOrImageRefusal(body);
				if (textRefusal !== null) {
					sendJson(res, 422, errorBody(textRefusal));
					return;
				}
				// The images shape check follows the text rule, exactly as it does in
				// `validate_control_frame` — and it is asked HERE for `prompt` only, because
				// `steer` already passed it through `shapeRefusal` above.
				const imagesShape = imagesRefusal(body);
				if (imagesShape !== null) {
					sendJson(res, 422, errorBody(imagesShape));
					return;
				}
			}
			/* `expand_skills` is the relay's own flag: only a literal `true` expands,
			 *  and a relay that does not serve the picker drops it silently (which on
			 *  the wire looks exactly like a skill that did not fire). The receipt's
			 *  `skills` block is present whenever expansion ran, even with both lists
			 *  empty. The mock does not rewrite the text: what it can prove is the
			 *  body the phone sent and the receipt it reads back. */
			let skillsReceipt: { attached: string[]; skipped: string[] } | undefined;
			if (body.expand_skills === true && world.skills !== undefined) {
				if (world.skills.tooLarge === true) {
					sendJson(res, 422, {
						error: "the selected skills are too large to send together",
						code: "skills_too_large",
					});
					return;
				}
				const mentioned = new Set(
					[...String(body.text).matchAll(/(?:^|\s)\$([^\s$]+)/gu)].map(
						(match) => match[1],
					),
				);
				const known = world.skills.catalogue.filter((row) =>
					mentioned.has(row.name),
				);
				const skipped = new Set(world.skills.skipped ?? []);
				skillsReceipt = {
					attached: known
						.map((row) => row.name)
						.filter((name) => !skipped.has(name)),
					skipped: known
						.map((row) => row.name)
						.filter((name) => skipped.has(name)),
				};
			}
			// Bound once, narrowed once: every later use (the ledger, the duplicate
			// row) has to agree on which identity was admitted.
			const commandId = String(body.command_id);
			const faults = state.faults.command;
			const previous = state.admitted.get(commandId);
			if (previous) {
				// A refused command is fully released, so a retry of the same id
				// really does admit it — "already admitted" means durably in the
				// transcript or live in the pending map.
				sendFixture(res, "command-prompt-duplicate");
				return;
			}
			// Admission is the effect, not the HTTP acknowledgment. Every ack-loss
			// path must leave the same immutable evidence and exactly one user row.
			if (!startup.admit(sessionId, commandId, body, rawBody)) {
				sendJson(
					res,
					507,
					errorBody(
						"mock admission evidence capacity reached; reset the scenario",
					),
				);
				return;
			}
			state.admitted.set(commandId, { op, at: Date.now() });
			startup.trackReply(res);
			const projection = projectionFor(sessionId);
			if (projection)
				appendUserRow(
					projection,
					commandId,
					body.text,
					startup.imageRefs(commandId),
				);
			if (faults.duplicateDelivery) state.duplicateFramePending = true;
			if (
				!(await startup.wait(
					"command-ack",
					{ path: `/api/sessions/${sessionId}/command`, sessionId, commandId },
					res,
				))
			)
				return;
			if (faults.noAckForever) return;
			// A command to a runtime that is up but not answering (the `degraded`
			// scenario): the relay holds the request for its own reply window and then
			// answers the same 504 the timed fault does. Without this the scenario
			// declared a behaviour the mock did not have, and a client that waited
			// forever would have passed.
			const commandWindowMs = world.hold?.commands;
			if (typeof commandWindowMs === "number") {
				startup.trackReply(res, commandWindowMs, () => {
					sendJson(res, 504, errorBody("session did not answer"));
				});
				return;
			}
			if (faults.noAck) {
				startup.trackReply(res, faults.noAckAfterMs, () => {
					sendJson(res, 504, errorBody("session did not answer"));
				});
				return;
			}
			const ackFixture =
				op === "steer" ? "command-steer-queued" : "command-prompt-ok";
			if (skillsReceipt !== undefined) {
				const base = fix.response(ackFixture);
				sendFixture(res, ackFixture, {
					json: {
						...(base.json as Record<string, unknown>),
						skills: skillsReceipt,
					},
				});
				return;
			}
			sendFixture(res, ackFixture);
			return;
		}

		/* THE SUBAGENT-MESSAGING FAMILY (`docs/SUBAGENT_COMPOSER.md` §3.1, §3.3,
		 * §7's wire fixture). Served only when the scenario advertises the
		 * capability; without it the ops fall through to `command-unknown-op`
		 * below, exactly as an old runtime answers (§3.3: "an old runtime answers
		 * `error: unknown op`"). The target is resolved against the session's OWN
		 * roster: an id no row carries is `404 unknown_job`; a settled or parked
		 * row answers `409 child_not_live (resumable: true)` unless the frame
		 * carries `resume: true`, which relaunches it under a NEW id — the alias
		 * is recorded so the old id keeps resolving (§3.5). The receipts are the
		 * contract's own words; the mock keeps no child transcript to inject
		 * into, so what it proves is the body the phone sent and the ack it reads. */
		if (world.subagentMessaging === true && op.startsWith("child_")) {
			const jobId = body.job_id;
			if (typeof jobId !== "string" || jobId === "") {
				sendJson(res, 422, errorBody("job_id must be a non-empty string"));
				return;
			}
			const projection = projectionFor(sessionId);
			const roster = projection?.subagents ?? [];
			const canonical = state.childAliases.get(jobId) ?? jobId;
			const row = roster.find((candidate) => candidate.job_id === canonical);
			if (row === undefined) {
				sendJson(res, 404, {
					error: "no such subagent in this session",
					code: "unknown_job",
				});
				return;
			}
			const live = row.status === "running" || row.status === "queued";
			const paused = state.pausedChildren.has(canonical);
			const inputReady = live && !paused;
			state.childOps.push({ op, jobId: canonical, body, at: Date.now() });
			if (op === "child_status") {
				/* WRAPPED under `status`, as the relay answers it (`mobile/daemon.py`:
				 * `{"ok": True, "status": reply.get("data")}`; fixture
				 * `command-child-status`). The first mock spread the payload into the
				 * ack and the client read that flat shape, so every REAL answer was
				 * a parse failure and no sheet ever saw a rung (agent review round
				 * 1, M1). The fields are the runtime's `child_status` set, including
				 * the two the contract's list omits (`input_ready`, `label`) and a
				 * `model` with every key present as the runtime builds it. */
				const [provider, modelId] = splitModelLabel(row.model_label);
				sendJson(res, 200, {
					ok: true,
					status: {
						job_id: canonical,
						status: row.status,
						live: inputReady,
						paused,
						resumable: !inputReady,
						streaming: inputReady,
						queued_steers: state.childQueued.get(canonical) ?? 0,
						input_ready: inputReady,
						model: {
							provider,
							model_id: modelId,
							label: row.model_label,
							requested_label: "",
						},
						effort: row.effort,
						/* The rungs the child's model has: a FIXED ladder, not the
						 *  parent's, which is the whole point of reading them per child. */
						effort_choices: ["low", "medium", "high"],
						audio_capable: false,
						session_id: sessionId,
						label: row.label,
					},
				});
				return;
			}
			if (op === "child_input") {
				if (!("command_id" in body)) {
					sendFixture(res, "command-missing-command-id");
					return;
				}
				if (!UUID_RE.test(String(body.command_id))) {
					sendFixture(res, "command-invalid-uuid");
					return;
				}
				const textRefusal = textOrImageRefusal(body);
				if (textRefusal !== null) {
					sendJson(res, 422, errorBody(textRefusal));
					return;
				}
				const imagesShape = imagesRefusal(body);
				if (imagesShape !== null) {
					sendJson(res, 422, errorBody(imagesShape));
					return;
				}
				const commandId = String(body.command_id);
				if (state.admitted.has(commandId)) {
					sendFixture(res, "command-prompt-duplicate");
					return;
				}
				if (!inputReady) {
					if (body.resume !== true) {
						sendJson(res, 409, {
							error:
								"that subagent is not running; send with resume to relaunch it",
							code: "child_not_live",
							resumable: true,
						});
						return;
					}
					resumeCounter += 1;
					const next = `${canonical}-r${resumeCounter}`;
					state.childAliases.set(canonical, next);
					state.childAliases.set(jobId, next);
					state.pausedChildren.delete(canonical);
					/* The relaunched child is a running row under the new id, under the
					 *  model the resume named when it did (observed live: `model_label:
					 *  test/resume-model`); the old row stays, as `cancelled`, so a
					 *  stale page still reads a child and reads it retired. */
					if (projection) {
						row.status = "cancelled";
						row.input_ready = false;
						projection.subagents = [
							...roster,
							{
								...row,
								job_id: next,
								status: "running",
								model_label:
									typeof body.model === "string" && body.model.length > 0
										? body.model
										: row.model_label,
								paused: false,
								input_ready: true,
								transcript_seq: 1,
								transcript: [],
							},
						];
					}
					state.admitted.set(commandId, { op: "steer", at: Date.now() });
					sendJson(res, 200, {
						ok: true,
						detail: "subagent resumed",
						job_id: next,
						outcome: "resumed",
						resumed_from: canonical,
					});
					return;
				}
				state.admitted.set(commandId, { op: "steer", at: Date.now() });
				const queued = row.status === "queued";
				if (queued || body.delivery === "queue")
					state.childQueued.set(
						canonical,
						(state.childQueued.get(canonical) ?? 0) + 1,
					);
				sendJson(res, 200, {
					ok: true,
					detail: queued
						? "queued until the subagent starts"
						: "steer injected",
					job_id: canonical,
					outcome: queued ? "queued" : "injected",
				});
				return;
			}
			if (op === "child_set_model") {
				const pair =
					typeof body.provider === "string" &&
					typeof body.model_id === "string";
				const effort = typeof body.effort === "string";
				if (!pair && !effort) {
					sendJson(
						res,
						422,
						errorBody(
							"child_set_model needs provider and model_id together, or effort alone",
						),
					);
					return;
				}
				if (!inputReady) {
					sendJson(res, 409, {
						error:
							"that subagent is not running; pick the model on the resume instead",
						code: "child_not_live",
						resumable: true,
					});
					return;
				}
				const label = pair
					? `${String(body.provider)}/${String(body.model_id)}`
					: row.model_label;
				const rung = effort ? String(body.effort) : row.effort;
				row.model_label = label;
				row.effort = rung;
				sendJson(res, 200, {
					ok: true,
					detail: "model change takes effect at the next model call",
					model_label: label,
					effort: rung,
				});
				return;
			}
			if (op === "child_recall") {
				if (!UUID_RE.test(String(body.command_id))) {
					sendFixture(res, "command-invalid-uuid");
					return;
				}
				const count = state.childQueued.get(canonical) ?? 0;
				if (count > 0) state.childQueued.set(canonical, count - 1);
				sendJson(res, 200, { ok: true, detail: "steering recalled" });
				return;
			}
			if (op === "child_pause") {
				if (!inputReady) {
					sendJson(res, 409, {
						error: "that subagent is not running",
						code: "child_not_live",
						resumable: true,
					});
					return;
				}
				state.pausedChildren.add(canonical);
				/* The ROW after a pause, as the relay's SSE shows it: `status:
				 * "parked"` with `input_ready: false` (observed live, round 1 m5);
				 * the roster never carries `paused: true` — `child_status` does. */
				row.status = "parked";
				row.input_ready = false;
				/* The ACK is the runtime's pause receipt forwarded (`comms.py
				 * operator_pause`): `job_id` and `outcome: "paused"` beside the
				 * detail. The first mock answered `{ok, detail}` alone, which is how a
				 * client enum without `paused` shipped (B1); fixture
				 * `command-child-pause`. */
				sendJson(res, 200, {
					ok: true,
					detail: "paused",
					job_id: canonical,
					outcome: "paused",
				});
				return;
			}
		}

		if (
			world.liveTeamSwitch &&
			op === "slash_result" &&
			body.command === "team"
		) {
			const live = projectionFor(sessionId);
			if (!live?.effective_identity) {
				sendJson(res, 422, errorBody("no live identity on this owner"));
				return;
			}
			const args = body.args;
			const team =
				args === "=lopdev" ? "lopdev" : args === "=support" ? "support" : "";
			if (!team && args !== "clear") {
				sendJson(res, 200, {
					ok: true,
					tone: "neutral",
					refused: true,
					detail: "The owner declined this team change.",
				});
				return;
			}
			live.effective_identity = {
				speaker:
					team === "lopdev" ? "manager" : team === "support" ? "triage" : "",
				team,
				role_of_speaker: team ? "manager" : "",
			};
			live.version += 1;
			sendJson(res, 200, {
				ok: true,
				tone: "success",
				refused: false,
				detail: "Team selection accepted.",
			});
			return;
		}

		const byOp: Record<string, string> = {
			abort: "command-abort",
			cancel: "op-cancel",
			ping: "op-ping",
			snapshot: "op-snapshot",
			slash_result: "op-slash-result-goal",
			slash: "op-slash-help",
			set_effort: "op-set-effort-rung",
			recall_steer: "op-recall-steer-unknown",
		};
		const fixture = byOp[op];
		if (fixture) {
			sendFixture(res, fixture);
			return;
		}
		/* The turn-supplement family (memo §2.7): three typed frames on this same
		 * route, scoped by the anchor+job pair. No captured fixture exists for them
		 * — the phone lane's cells drive the WIRE, and the receipt words are minted
		 * in the runtime (`session/runtime/supplements.py`: `cancel_job` →
		 * `cancelled`, `steer_job` → `steering`, `restart_job` → `restarting`, or
		 * the neutral `already finished` when the named job is no longer the running
		 * one) — so the mock answers them inline and records the command like any
		 * other. The SHAPE refusals are the runtime's own sentences
		 * (`session/runtime/server.py:7180-7196`); the refusals that depend on the
		 * runtime's state (409 `session not connected`, 422 old owner, 504 no
		 * answer) stay the world's, exactly as for every other op. */
		const supplementReceipt: Record<string, string> = {
			supplement_cancel: "cancelled",
			supplement_steer: "steering",
			supplement_restart: "restarting",
		};
		const receipt = supplementReceipt[op];
		if (receipt !== undefined) {
			const anchor = body?.anchor;
			if (typeof anchor !== "string" || anchor === "") {
				sendJson(res, 422, errorBody(`${op} needs the answer's anchor`));
				return;
			}
			const job = body?.job;
			if (typeof job !== "string" || job === "") {
				sendJson(res, 422, errorBody(`${op} needs the job id`));
				return;
			}
			if (op === "supplement_steer") {
				const text = body?.text;
				if (typeof text !== "string" || text.trim() === "") {
					sendJson(
						res,
						422,
						errorBody("supplement_steer needs a non-empty instruction"),
					);
					return;
				}
			}
			/* Recorded with the pair the run actually sent, which is what makes a
			 * frame's claim ("cancel for THIS anchor and job") checkable from outside
			 * the app. */
			state.supplementOps.push({ op, anchor, job, at: Date.now() });
			sendJson(res, 200, { ok: true, detail: receipt });
			return;
		}
		sendFixture(res, "command-unknown-op");
		return;
	};

	/**
	 * `prompt`/`steer` text rule: `text` must be a non-empty string, and only then does a
	 * non-blank image rescue it (`types.py:208-424`, in that order — an image with a
	 * missing `text` key is refused, not accepted). The sentence is the pinned source's.
	 */
	function textOrImageRefusal(body: Record<string, unknown>): string | null {
		const text = body.text;
		// `isinstance(text, str)` comes FIRST in the relay: a body with images but no `text`
		// key is refused, and only a PRESENT-but-blank text can be rescued by an image. A
		// "text OR image" reading would accept the first case, which the relay does not.
		if (typeof text !== "string") return "text must be a non-empty string";
		if (text.trim() !== "") return null;
		const images = Array.isArray(body.images) ? body.images : [];
		const usable = images.some((image) => {
			const entry = (image ?? {}) as Record<string, unknown>;
			const data = entry.data_b64 ?? entry.data;
			return typeof data === "string" && data.trim() !== "";
		});
		return usable ? null : "text must be a non-empty string";
	}

	/**
	 * `prompt`/`steer` images rule — the frame validator's SECOND check, the one
	 * that runs only after the text rule has passed (`types.py`, pinned ref
	 * `fc851a94e`): `images` must be a list whose every item is an object, or the
	 * frame is refused `images must be a list of objects`. The sentence is the live
	 * capture `op-prompt-images-not-list.json`'s own, and the check shape matches
	 * the pinned `frame.get("images", [])` exactly: an ABSENT key is `[]` (pass), a
	 * present non-list — `null` included — is refused.
	 *
	 * This closes QA round 1's Q58-2: the mock used to accept a non-list `images`
	 * on `prompt` (`200 prompt admitted`) where the relay refuses 422, so a client
	 * regression the mock cannot see would pass here and fail live. `verify.ts`
	 * asserts the refusal; `docs/e2e/README.md` D11 moves this rule into the
	 * replicated list.
	 */
	function imagesRefusal(body: Record<string, unknown>): string | null {
		const images = "images" in body ? body.images : [];
		if (!Array.isArray(images) || !images.every((item) => isRecord(item))) {
			return "images must be a list of objects";
		}
		return null;
	}

	/**
	 * What the relay's frame validation refuses, for the op it is about.
	 *
	 * The contract makes the order part of the contract (`docs/relay/contract.md` §4.3,
	 * `types.validate_control_frame`): the frame is validated BETWEEN the session lookup
	 * and the `entry is None → 409`, so a MALFORMED non-`prompt` op on an unknown session
	 * is `422` and a well-formed one is `409`. `prompt` is the exception — liveness first,
	 * then admission — which is why this is asked only for the other ops. Checked against
	 * the pinned ref `fc851a94e`; QA verified the same order live against an isolated
	 * daemon at `d27e4716a`.
	 *
	 * This is a SUBSET of that chain, deliberately and by name: it covers `prompt`/`steer`
	 * (text-or-image, in the relay's order and with its sentence, plus the
	 * `images must be a list of objects` shape check that follows the text rule),
	 * `approval_answer` (`request_id`, `approved`, `remember`) and `ask_answer`
	 * (`request_id`, `value`).
	 * It does NOT replicate the checks for `cancel`'s `mode`, `slash`'s `command`/`args`,
	 * `recall_steer`'s `command_id`, `credential`, `variables`, `register_secret_redaction`,
	 * `adopt_aside`, `peer_message`/`peer_set_model`, `input_mode` membership or
	 * `input_path`'s length bound — for those ops a MALFORMED request on an unknown session
	 * is 409 here where the relay gives 422. That gap is recorded as D11 in
	 * `docs/e2e/README.md` rather than left implicit.
	 */
	function shapeRefusal(
		op: string,
		body: Record<string, unknown>,
	): { status: number; body: Record<string, unknown> } | null {
		// An UNKNOWN OP is not a shape refusal here: `validate_control_frame` is an if/elif
		// chain with no `else`, so an op it does not know passes validation and reaches the
		// liveness answer (409) — the `422 unknown op` comes later, from the registrant, and
		// only on a LIVE session (`daemon.py:3890-4015`: validation, then `entry is None` →
		// 409, then `daemon.request`). Putting an op allowlist here re-introduced, for this
		// one case, the inversion round 2 removed.
		if (op === "approval_answer" || op === "ask_answer") {
			const requestId = body.request_id;
			if (typeof requestId !== "string" || requestId.trim() === "") {
				return { status: 422, body: { error: "request_id is required" } };
			}
		}
		if (op === "approval_answer") {
			if (typeof body.approved !== "boolean") {
				// Verbatim from the captured `command-approval-bad-shape.json`.
				return { status: 422, body: { error: "approved must be a boolean" } };
			}
			if (body.remember !== undefined && typeof body.remember !== "boolean") {
				return { status: 422, body: { error: "remember must be a boolean" } };
			}
		}
		if (op === "ask_answer" && typeof body.value !== "string") {
			return { status: 422, body: { error: "value must be a string" } };
		}
		if (op === "steer") {
			// The relay's rule, in the relay's ORDER (`types.py:208-424`): `text` must be a
			// string first (`text must be a non-empty string`), and only then does a non-blank
			// image rescue it — an image with a missing `text` key is 422, not accepted. The
			// sentence is the pinned source's, not one this mock invented.
			const refusal = textOrImageRefusal(body);
			if (refusal !== null) return { status: 422, body: { error: refusal } };
			// ... and the images SHAPE check follows the text rule in the same validator
			// (`images must be a list of objects`), before anything downstream reads them.
			const imagesShape = imagesRefusal(body);
			if (imagesShape !== null)
				return { status: 422, body: { error: imagesShape } };
		}
		return null;
	}

	/** Every non-control route, in the relay's own order of checks. */
	const route = async (
		req: IncomingMessage,
		res: ServerResponse,
		pathname: string,
		url: URL,
	): Promise<unknown> => {
		const method = (req.method ?? "GET").toUpperCase();
		const world = state.world;
		const mutation = method !== "GET" && method !== "HEAD";

		// 1. The gateway's body ceiling, before anything is routed.
		let rawBody: string | undefined;
		let rawBytes: Buffer | undefined;
		try {
			if (mutation) {
				/* The voice upload is the ONE route whose body is not text: the `audio`
				 * part IS the recording, and decoding it through `utf8` would corrupt
				 * the bytes the mime and size checks read. */
				if (pathname === "/api/transcribe")
					rawBytes = await readBodyBuffer(req);
				else rawBody = await readBody(req);
			}
		} catch (error) {
			// The ceiling is signalled by a marker on the thrown error, so the marker
			// is read off the caught value rather than assumed present.
			const tooLarge = isRecord(error) && error.tooLarge === true;
			if (tooLarge) {
				// The captured gateway body names 10 MiB, which is the gateway's own
				// ceiling — correct when that ceiling is what fired, and a lie when a
				// test set a smaller one, so the sentence follows the limit in force.
				const limit = state.faults.http.oversizeLimit ?? maxBodyBytes;
				const body = gatewayBody("413-too-large");
				sendJson(
					res,
					413,
					isRecord(body) && typeof limit === "number"
						? { ...body, error: `request exceeds ${formatBytes(limit)}` }
						: body,
				);
				return;
			}
			throw error;
		}

		const publicRoute =
			pathname === "/healthz" ||
			pathname === "/login" ||
			pathname === "/logout" ||
			pathname === "/mark.png" ||
			pathname === "/" ||
			pathname.startsWith("/assets/") ||
			pathname === "/robots.txt";

		// 2. An edge 401 mid-session: once the grant expired, nothing else answers.
		if (state.expired && !publicRoute) {
			const refusal = EDGE_REFUSALS["401-login-required"];
			if (!refusal)
				throw new Error("the edge 401 fixture is missing from the corpus");
			sendText(res, refusal.status, refusal.text, refusal.headers ?? {});
			return;
		}

		// 3. The auth gate, with the relay's audience split.
		if (!publicRoute) {
			const cookie = readCookie(req.headers.cookie, cookieName);
			const authenticated =
				verifyCookie(cookie, sessionKey) &&
				(!policyFixture || policyFixture.cookieUnambiguous(req.headers.cookie));
			const verdict = authVerdict(pathname, { authenticated });
			if (verdict.kind !== "allow") {
				return verdict.json !== undefined
					? sendJson(res, verdict.status, verdict.json)
					: sendText(
							res,
							verdict.status,
							verdict.body ?? "",
							verdict.headers ?? {},
						);
			}
			// 4. Same-origin on mutations: a foreign Origin is refused, an absent
			//    one is allowed (which is how a native client and curl mutate).
			if (mutation) {
				const origin = originVerdict(req, state.allowedOrigins ?? []);
				if (origin.kind !== "allow") {
					sendJson(res, origin.status, origin.json);
					return;
				}
			}
		}

		let body: Record<string, unknown> | undefined;
		// `/login` is the one route whose body is a form, not JSON (`contract.md`
		// §1.1 rule 2): `password=<password>` url-encoded. Parsing it as JSON here
		// would answer the login form's own POST with `400 invalid JSON`.
		if (mutation && rawBody && pathname !== "/login") {
			try {
				body = JSON.parse(rawBody);
			} catch {
				// An unparseable body on the command route has its own sentence;
				// elsewhere a bad body is a plain 400.
				if (pathname.endsWith("/command")) {
					sendFixture(res, "command-bad-json");
					return;
				}
				sendJson(res, 400, errorBody("invalid JSON"));
				return;
			}
		}

		if (pathname === "/api/settings/account-routing" && policyFixture) {
			const reply = await policyFixture.respond(method, body);
			if (reply.drop) return res.destroy();
			res.writeHead(reply.status, {
				"content-type": "application/json; charset=utf-8",
			});
			return res.end(JSON.stringify(reply.body));
		}
		if (
			pathname === "/api/settings/account-routing" &&
			world.accountRouting &&
			method === "GET"
		) {
			return sendJson(res, 200, world.accountRouting);
		}

		// Selective configuration holds run AFTER the actual auth/origin gates.
		// The control namespace must never turn an unauthenticated API into a hang.
		if (
			method === "GET" &&
			(pathname === "/api/models" || pathname === "/api/directories")
		) {
			if (!(await startup.wait("config", { path: pathname }, res))) return;
		}

		/* ------------------------------------------------------------- public -- */

		if (pathname === "/healthz") {
			const fixture = fix.record("healthz");
			return sendJson(res, 200, {
				...fixture,
				sessions: Object.keys(world.projections ?? {}).length,
			});
		}

		if (pathname === "/login") {
			if (method === "GET") {
				const cookie = readCookie(req.headers.cookie, cookieName);
				if (
					verifyCookie(cookie, sessionKey) &&
					(!policyFixture ||
						policyFixture.cookieUnambiguous(req.headers.cookie))
				) {
					res.writeHead(303, { location: "/" });
					return res.end();
				}
				// The real server-rendered page, captured in the corpus: same form,
				// same field name, same action. Status 200 here, 401 on a bad
				// password — the fixture's own status is the 401 case.
				const page = fix.response("login-wrong-password");
				const out = Buffer.from(textOf(page), "utf8");
				res.writeHead(200, { ...page.headers, "content-length": out.length });
				return res.end(out);
			}
			// A foreign Origin on the login form is refused before the password is
			// even looked at.
			if (
				req.headers.origin &&
				!(state.allowedOrigins ?? []).includes(req.headers.origin)
			) {
				sendFixture(res, "login-cross-origin");
				return;
			}
			const params = new URLSearchParams(rawBody ?? "");
			const supplied = params.get("password") ?? "";
			if (supplied !== password) {
				sendFixture(res, "login-wrong-password");
				return;
			}
			const { value } = issueCookie(sessionKey);
			// `Secure` only when the request arrived over TLS: a plain-loopback
			// first run must still be able to set the cookie.
			const overTls = req.headers["x-forwarded-proto"] === "https";
			res.writeHead(303, {
				location: "/",
				"set-cookie": setCookieHeader(value, { secure: overTls }).replace(
					`${COOKIE_NAME}=`,
					`${cookieName}=`,
				),
			});
			return res.end();
		}

		// A known path with the wrong method is a 405, checked BEFORE any handler
		// runs: doing it at the fall-through let `POST /logout` be answered by the
		// logout handler itself, so the relay's own refusal never happened.
		if (methodNotAllowed(pathname, method, res)) return;

		if (pathname === "/logout") {
			// The real relay answers this on GET only: `POST /logout` is a 405 with
			// `Allow: GET, HEAD` (contract §3.11 and the route table). The mock used
			// to accept the POST, which let a client ship a logout the relay refuses.
			//
			// `expires` is sent alongside `Max-Age=0`, as the relay does: some clients
			// read one and ignore the other, and the pair is what makes a cleared
			// cookie unambiguous.
			res.writeHead(303, {
				location: "/login",
				"set-cookie": `${cookieName}=""; Max-Age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; SameSite=lax`,
				// A shared-profile fixture may expire ONLY its own host-only cookie;
				// it must not clear browser storage/cookies for the operator.
				...(policyFixture ? {} : { "clear-site-data": '"storage"' }),
			});
			return res.end();
		}

		if (pathname === "/mark.png") {
			res.writeHead(200, {
				"content-type": "image/png",
				"cache-control": "no-store",
			});
			return res.end(TINY_PNG);
		}

		if (pathname === "/") {
			const cookie = readCookie(req.headers.cookie, cookieName);
			if (
				!verifyCookie(cookie, sessionKey) ||
				(policyFixture && !policyFixture.cookieUnambiguous(req.headers.cookie))
			) {
				res.writeHead(303, { location: "/login" });
				return res.end();
			}
			// The captured no-bundle answer: the fastest way to tell "the daemon is
			// up but has no web bundle" apart from "the daemon is down".
			sendFixture(res, "index-authed-no-dist");
			return;
		}

		if (pathname.startsWith("/assets/")) {
			sendText(res, 404, "not found", { "cache-control": "no-store" });
			return;
		}

		/* ----------------------------------------------------------- api: list -- */

		/* The agent-profile-picture route, as the contract states it: the bytes
		 *  with `ETag: "<sha256>"`, `304` on a matching `If-None-Match`, and the
		 *  relay's own JSON `404` when the agent has no picture. `v` is the
		 *  client's cache-buster and is not used for lookup — the stored picture
		 *  is the authority, so a stale `v` still gets the current bytes. It sits
		 *  after the auth gate above like every application route. */
		const avatarMatch = AGENT_AVATAR_PATH.exec(pathname);
		if (avatarMatch && method === "GET") {
			const agentId = decodeURIComponent(avatarMatch[1] ?? "");
			const requested = url.searchParams.get("v");
			// Selection happens after ordinary authentication, before the await and
			// before writing headers. Later metadata edits cannot replace this copy.
			const selected = avatarCapture.select(
				agentId,
				requested,
				req.headers["if-none-match"],
			);
			await avatarCapture.serve(agentId, requested, selected, res);
			return;
		}

		if (pathname === "/api/sessions" && method === "GET") {
			const gzipped = sendJson(
				res,
				200,
				listBody(url.searchParams.get("include_peers") === "true"),
			);
			return gzipped;
		}

		if (pathname === "/api/sessions/events" && method === "GET") {
			const stream: StreamSpec = world.stream ?? { mode: "idle" };
			const includePeers = url.searchParams.get("include_peers") === "true";
			const have = url.searchParams.get("have");
			const deltaRequested = url.searchParams.get("delta") === "1";
			const wantDigest = have !== null || deltaRequested;
			const buildList = () => {
				const body = listBody(includePeers);
				const digest = mockContentDigest(body);
				return {
					digest,
					body: wantDigest ? { ...body, digest } : body,
				};
			};
			const initial = buildList();
			let lastDigest = initial.digest;
			let lastSessions = initial.body.sessions;
			const seed =
				stream.mode === "keepalive-only"
					? null
					: have !== null && have === initial.digest
						? {
								event: "unchanged",
								data: { digest: initial.digest },
							}
						: {
								event: "sessions",
								data: initial.body,
							};
			let ids = Object.keys(world.projections ?? {}).join(",");
			const nextListFrame = (): StreamFrame => {
				const next = buildList();
				if (deltaRequested) {
					const prevById = new Map(
						lastSessions.map((row) => [row.session_id, JSON.stringify(row)]),
					);
					const nextById = new Map(
						next.body.sessions.map((row) => [row.session_id, row]),
					);
					const upserted = next.body.sessions.filter(
						(row) => prevById.get(row.session_id) !== JSON.stringify(row),
					);
					const removed = lastSessions
						.filter((row) => !nextById.has(row.session_id))
						.map((row) => row.session_id);
					const frame: StreamFrame = {
						event: "sessions_delta",
						data: {
							base_digest: lastDigest,
							digest: next.digest,
							upsert: upserted,
							remove: removed,
							order: next.body.sessions.map((row) => row.session_id),
						},
					};
					lastDigest = next.digest;
					lastSessions = next.body.sessions;
					return frame;
				}
				lastDigest = next.digest;
				lastSessions = next.body.sessions;
				return {
					event: "sessions",
					data: next.body,
				};
			};
			return openStream(req, res, {
				kind: "sessions",
				seed,
				frames: () => {
					if (!world.liveTeamSwitch) return null;
					const next = Object.keys(world.projections ?? {}).join(",");
					if (next === ids) return null;
					ids = next;
					return nextListFrame();
				},
				onTick: ({ write }) =>
					avatarCapture.subscribe(res, () => {
						const frame = nextListFrame();
						write(sseFrame(frame.event, frame.data));
					}),
			});
		}

		/* `GET /api/config/events` — the resolved language, live (`docs/relay/
		 * contract.md` §10). A translated screen cannot be captured without it: the
		 * app renders whatever the baseline frame says, so a `404` here means every
		 * browser run renders English.
		 *
		 * The baseline (`changed_keys: []`, never a replay) at connect, then one
		 * `changed_keys: ["language"]` frame per CHANGE made through
		 * `POST /__mock/config` while this response is open — the mounted-switch
		 * case, where a screen already rendered in one language must re-render in
		 * another without a reload. Each stream remembers the language it last
		 * SENT and the existing pump compares on every tick, so: no new subscriber
		 * list or timer, cleanup is the pump's own, a closed stream is never
		 * written to, and a write of the value already served publishes nothing.
		 * Changes coalesce at the pump interval (700 ms by default): two switches
		 * inside one tick publish only the last — fine for an awaited switch, not
		 * an event-history fidelity claim. `--language` and `POST /__mock/scenario`
		 * still set the language for the NEXT connect, as before. */
		if (pathname === "/api/config/events" && method === "GET") {
			let sentLanguage = state.language;
			return openStream(req, res, {
				kind: "config",
				seed: {
					event: "config",
					data: { changed_keys: [], language: sentLanguage },
				},
				frames: () => {
					if (state.language === sentLanguage) return null;
					sentLanguage = state.language;
					return {
						event: "config",
						data: { changed_keys: ["language"], language: sentLanguage },
					};
				},
			});
		}

		if (pathname === "/api/tags" && method === "GET") {
			/* LOH-11 S3: the catalogue exists only when the scenario says so —
			 *  absence is an older relay, whose app renders no tag UI at all. */
			const tagRoutes = world.sessionTags;
			if (tagRoutes === undefined) {
				sendJson(res, 404, errorBody("not found"));
				return;
			}
			/* The read that never answers: the sheet's skeleton cell. No body is
			 *  written on purpose — the client's own timeout is the only bound. */
			if (tagRoutes.holdCatalogue === true) return;
			if (tagRoutes.failCatalogue !== undefined) {
				sendJson(res, tagRoutes.failCatalogue.status, {
					error: tagRoutes.failCatalogue.error,
				});
				return;
			}
			sendJson(res, 200, { tags: tagRoutes.catalogue });
			return;
		}

		if (pathname === "/api/sessions/past" && method === "GET") {
			if (Array.isArray(world.past)) {
				sendJson(res, 200, { sessions: world.past, degraded: [] });
				return;
			}
			sendFixture(res, "past-empty");
			return;
		}

		if (pathname === "/api/sessions/search" && method === "GET") {
			if (world.search) {
				const { status, headers, json, text } = world.search;
				return json !== undefined
					? sendJson(res, status, json, headers ?? {})
					: sendText(res, status, text ?? "", headers ?? {});
			}
			const body = fix.record("search-empty");
			body.query = url.searchParams.get("q") ?? "";
			sendJson(res, 200, body);
			return;
		}

		if (pathname === "/api/sessions/start" && method === "POST") {
			// The real relay parses this body as JSON and refuses an empty one with
			// `400 {"error":"invalid JSON"}`. The mock used to fabricate a start from an
			// empty body, which made it more lenient than the relay — a client that
			// sent nothing would look healthy here and fail in production.
			if (!isRecord(body)) {
				sendJson(res, 400, errorBody("invalid JSON"));
				return;
			}
			/* `effort` (local-operator v0.101.9): a level from the daemon's vocabulary,
			 *  case-insensitive; `null` or blank means the configured default, exactly
			 *  as omitting it. Anything else is refused BEFORE the directory is read,
			 *  in the relay's order and with its body (`start_effort` in
			 *  `mobile/start_receipts.py`, the code doubling as the sentence) — a mock
			 *  that accepted any word would hide a client sending one the relay
			 *  rejects. */
			if (!startEffortAdmitted(body.effort)) {
				sendJson(
					res,
					400,
					errorBody("invalid_start_effort", "invalid_start_effort"),
				);
				return;
			}
			/* `agent`/`team` (local-operator #4367), in the relay's order: shape and
			 *  mutual exclusion first (`start_target`), then whether the name
			 *  resolves (`_resolve_start_target` → 404 `unknown_start_target`),
			 *  both before anything is created. A scenario with no roster is an
			 *  OLDER relay, whose unkeyed start reads fields with `body.get` and
			 *  silently drops these — mirrored, so a phone that skipped its
			 *  capability gate would look "fine" here exactly as it would there. */
			if (world.startTargets !== undefined) {
				const refusal = startTargetRefusal(body, world.startTargets);
				if (refusal !== null) {
					sendJson(res, refusal.status, errorBody(refusal.code, refusal.code));
					return;
				}
			}
			if (typeof body.cwd === "string" && body.cwd.startsWith("/etc")) {
				sendFixture(res, "start-bad-cwd");
				return;
			}
			if (!(await startup.wait("start", { path: pathname }, res))) return;
			// Legacy create is deliberately NOT idempotent. A static fixture hid
			// duplicate POSTs by returning an already-existing session both times.
			const id = syntheticSessionId(`mock-start-${++createdSequence}`);
			if (!startup.create(id, body, rawBody ?? "")) {
				sendJson(
					res,
					507,
					errorBody(
						"mock creation evidence capacity reached; reset the scenario",
					),
				);
				return;
			}
			const projection = fix.projection("sse-projection-live-idle");
			Object.assign(projection, {
				session_id: id,
				conversation_name: "",
				transcript: [],
				todos: [],
				subagents: [],
				pending: null,
				pending_count: 0,
				asks: [],
				asks_open: 0,
				streaming: false,
				activity: "",
				activity_started_s: null,
				stop_reason: "",
				cut_off: false,
				queued_count: 0,
				ended: false,
				degraded: false,
				version: 1,
				...(typeof body.cwd === "string" ? { cwd: body.cwd } : {}),
				...(typeof body.model === "string"
					? { model_selector: body.model, model_label: body.model }
					: {}),
			});
			if (world.liveTeamSwitch) {
				const team = typeof body.team === "string" ? body.team : "";
				projection.conversation_name = "Live team demo";
				projection.effective_identity = {
					speaker: team
						? "manager"
						: typeof body.agent === "string"
							? body.agent
							: "",
					team,
					role_of_speaker: team ? "manager" : "",
				};
			}
			world.projections ??= {};
			world.projections[id] = projection;
			if (
				!(await startup.wait(
					"start-ack",
					{ path: pathname, sessionId: id },
					res,
				))
			)
				return;
			sendJson(res, 200, { ...fix.record("start-session"), session_id: id });
			return;
		}

		if (pathname === "/api/sessions/resume" && method === "POST") {
			if (!body || body.session_id === undefined) {
				sendFixture(res, "resume-no-id");
				return;
			}
			const known = (Array.isArray(world.past) ? world.past : []).some(
				(row) => row.id === body.session_id,
			);
			if (!known) {
				sendFixture(res, "resume-unknown");
				return;
			}
			sendFixture(res, "start-session");
			return;
		}

		/* ------------------------------------------------------- api: transfer --
		 *
		 * `POST /api/sessions/{id}/transfer` (#2083 at `f5071030df`): the body's
		 * checks are the relay's own (`parseTransferBody` above — strict, no
		 * coercion), and the answer is the scenario's script. The request-id
		 * journal below is the relay's at-most-once behaviour in miniature: same
		 * id/same body REPLAYS the recorded outcome (a receipt comes back with
		 * `replayed: true`), same id/different body is `409 receipt_conflict`, and
		 * a replay dials nothing — which is what `transferDials` counts and the
		 * wire proof asserts. WHAT THE ID REMEMBERS is narrower than "any answer":
		 * settled receipts and the unconfirmed family only
		 * (`RECORDED_REFUSAL_CODES`); a plain refusal releases the id so a retry
		 * runs, and that release is the opposite half of at-most-once — asserting
		 * it needs a refusal the journal did NOT keep, not a second replay. */
		const transferMatch = /^\/api\/sessions\/([^/]+)\/transfer$/.exec(pathname);
		if (transferMatch && method === "POST") {
			const sessionId = transferMatch[1] ?? "";
			const parsed = parseTransferBody(parseJsonBody(rawBody ?? ""));
			if (parsed.fields === undefined) {
				sendJson(
					res,
					422,
					errorBody(parsed.refusal ?? "a JSON object with 'to' is required"),
				);
				return;
			}
			const fields = parsed.fields;
			const script: TransferScript = world.transfer ?? { kind: "receipt" };
			const key =
				fields.request_id === null
					? null
					: `transfer:${sessionId}:${fields.request_id}`;
			// The fingerprint is the BODY the journal keys on: `wait_s` is part of
			// it because the relay's own fingerprint is the parsed request, and a
			// claim that raised the wait is the SAME intent only under the same
			// id — a same-id request that changed `to`/`keep` is the conflict.
			const fingerprint = JSON.stringify({
				to: fields.to,
				keep: fields.keep,
				wait_s: fields.wait_s,
				request_id: fields.request_id,
			});
			if (key !== null) {
				const recorded = state.transferJournal.get(key);
				if (recorded !== undefined) {
					if (recorded.body !== fingerprint) {
						sendJson(
							res,
							409,
							errorBody(
								"Request ID was already used with different input",
								"receipt_conflict",
							),
						);
						return;
					}
					const payload = recorded.payload;
					sendJson(
						res,
						recorded.status,
						recorded.status === 200 && isRecord(payload)
							? { ...payload, replayed: true }
							: payload,
					);
					return;
				}
			}
			if (script.delayMs !== undefined && script.delayMs > 0) {
				// The move-in-progress state: hold the answer, unref'd so the process
				// can still exit while a rig is mid-cell.
				await new Promise((resolve) => {
					const timer = setTimeout(resolve, script.delayMs);
					timer.unref?.();
				});
			}
			state.transferDials += 1;
			const status = script.kind === "refused" ? script.status : 200;
			const payload =
				script.kind === "refused"
					? errorBody(script.message, script.code)
					: transferReceiptFrom(sessionId, fields, script.receipt ?? {});
			const remembers =
				status === 200 ||
				(script.kind === "refused" && RECORDED_REFUSAL_CODES.has(script.code));
			if (key !== null && remembers) {
				state.transferJournal.set(key, { body: fingerprint, status, payload });
			}
			sendJson(res, status, payload);
			return;
		}

		if (pathname === "/api/commands" && method === "GET") {
			sendFixture(res, "commands");
			return;
		}
		if (pathname === "/api/skills" && method === "GET") {
			/* Absence is an older relay: the route does not exist. */
			const skillRoutes = world.skills;
			if (skillRoutes === undefined) {
				sendJson(res, 404, errorBody("not found"));
				return;
			}
			const id = url.searchParams.get("session_id") ?? "";
			/* `unknown session` is a 404 with a code, not an empty list: the real
			 *  relay tells "no such conversation" from "no skills" (daemon.py
			 *  `api_skills`). */
			if (!projectionFor(id)) {
				sendJson(res, 404, {
					error: "unknown session",
					code: "unknown_session",
				});
				return;
			}
			if (skillRoutes.failCatalogue !== undefined) {
				sendJson(res, skillRoutes.failCatalogue.status, {
					error: skillRoutes.failCatalogue.error,
				});
				return;
			}
			sendJson(res, 200, { skills: skillRoutes.catalogue });
			return;
		}
		if (pathname === "/api/directories" && method === "GET") {
			/* A scenario's own folder answer, else the corpus capture. */
			if (world.directories !== undefined) {
				sendJson(res, 200, world.directories);
				return;
			}
			sendFixture(res, "directories");
			return;
		}
		if (pathname === "/api/start-targets" && method === "GET") {
			/* Absent from an older relay: its route table has no such path, so
			 *  the phone must never read a 404 here as "no agents". */
			if (world.startTargets === undefined) {
				sendJson(res, 404, errorBody("not found"));
				return;
			}
			sendJson(res, 200, world.startTargets);
			return;
		}
		if (pathname === "/api/models" && method === "GET") {
			if (Array.isArray(world.models)) {
				sendJson(res, 200, {
					models: world.models,
					/* Omitted unless the scenario names one, exactly as an older daemon
					 *  omits it: absence and `null` are different readings. */
					...(world.modelDefault !== undefined
						? { default: world.modelDefault }
						: {}),
				});
				return;
			}
			sendFixture(res, "models");
			return;
		}

		/* The push tap's handle → session id (S2, ADR 0006 §3.1/§6.7). The mapping
		 * is the corpus capture's own pair; a handle this mock cannot resolve is
		 * the daemon's clean 404 sentence, never a 500. */
		const pushMatch = /^\/api\/push\/conversation\/([^/]+)$/.exec(pathname);
		if (pushMatch && method === "GET") {
			const handle = decodeURIComponent(pushMatch[1] ?? "");
			const sessionId = defaultPushHandles.get(handle) ?? null;
			if (sessionId === null) {
				sendFixture(res, "push-conversation-unknown");
				return;
			}
			sendJson(res, 200, { session_id: sessionId });
			return;
		}

		/* The push device registry routes (ADR 0006 §3.1). Shapes and semantics
		 * from the core's `push_devices.py`; see the registry declaration's
		 * provenance note. */
		if (pathname === "/api/push/register" && method === "POST") {
			const record = isRecord(body) ? body : {};
			const platform = record.platform;
			const environment = record.environment;
			const token = record.token;
			const appVersion = record.app_version;
			const installId = record.install_id;
			if (
				(platform !== "ios" && platform !== "android") ||
				(environment !== "sandbox" && environment !== "production") ||
				typeof token !== "string" ||
				token === "" ||
				typeof appVersion !== "string" ||
				appVersion === "" ||
				typeof installId !== "string" ||
				installId === ""
			) {
				sendJson(res, 422, errorBody("invalid registration body"));
				return;
			}
			const existing = pushDevices.get(installId);
			/* A tombstoned row refuses before anything is written — the register
			 * route's own rule (a revoked device must not re-register itself). */
			if (existing?.revoked_at !== undefined) {
				sendJson(res, 403, {
					code: "device_revoked",
					error: "this device was revoked on this computer",
				});
				return;
			}
			const now = Date.now();
			const row = existing ?? {
				device_id: `dev-${(++pushDeviceSeq).toString(16).padStart(4, "0")}`,
				platform,
				app_version: appVersion,
				registered_at: now,
				last_seen_at: now,
			};
			row.platform = platform;
			row.app_version = appVersion;
			row.last_seen_at = now;
			pushDevices.set(installId, row);
			/* `device_key` is minted per accepted register and returned in this
			 * response only (the real route rotates it the same way). */
			sendJson(res, 200, {
				ok: true,
				device_id: row.device_id,
				device_key: `devkey-${(pushDeviceSeq * 2654435761).toString(16)}`,
				registered_at: row.registered_at,
				// Core #4050: the authenticated cloud binding's opaque push computer.
				// This mock has one synthetic binding, never a saved-computer id.
				computer_handle: "mock-computer-handle",
			});
			return;
		}

		if (pathname === "/api/push/devices" && method === "GET") {
			const devices = [...pushDevices.values()].map((row) => ({
				device_id: row.device_id,
				platform: row.platform,
				app_version: row.app_version,
				registered_at: row.registered_at,
				last_seen_at: row.last_seen_at,
				state: row.revoked_at === undefined ? "live" : "revoked",
			}));
			sendJson(res, 200, {
				devices,
				/* The core's own precedence string, rendered there from the table
				 * the state resolver walks (`push_devices.PRECEDENCE`). */
				precedence: "revoked > unpaired > expired",
			});
			return;
		}

		const pushDelete = /^\/api\/push\/devices\/([^/]+)$/.exec(pathname);
		if (pushDelete && method === "DELETE") {
			const deviceId = decodeURIComponent(pushDelete[1] ?? "");
			for (const row of pushDevices.values()) {
				if (row.device_id === deviceId && row.revoked_at === undefined) {
					row.revoked_at = Date.now();
				}
			}
			/* Idempotent in both directions: an id the registry does not hold is
			 * still `{"ok": true}` — the app retries this on sign-out. */
			sendJson(res, 200, { ok: true });
			return;
		}

		/* ------------------------------------------------------------ library -- */

		if (pathname === "/api/library/assets" && method === "GET") {
			const numberParam = (key: string): number | null => {
				const raw = url.searchParams.get(key);
				if (raw === null) return null;
				const value = Number(raw);
				return Number.isFinite(value) ? value : null;
			};
			/* Absent is "no opinion" (null), not "false": a false here would filter
			 *  every organized/favorite/highlighted asset out of a plain listing. */
			const flagParam = (key: string): boolean | null => {
				const value = numberParam(key);
				return value === null ? null : value === 1;
			};
			sendJson(
				res,
				200,
				library.list({
					q: url.searchParams.get("q") ?? "",
					category: url.searchParams.get("category"),
					kind: url.searchParams.get("kind"),
					origin_group: url.searchParams.get("origin_group"),
					tag: url.searchParams.get("tag"),
					tag_mode: url.searchParams.get("tag_mode") === "any" ? "any" : "all",
					highlighted: flagParam("highlighted"),
					organized: flagParam("organized"),
					favorite: flagParam("favorite"),
					session_id: url.searchParams.get("session_id"),
					sort: url.searchParams.get("sort") ?? "recent",
					order: url.searchParams.get("order") === "asc" ? "asc" : null,
					limit: numberParam("limit") ?? 24,
					cursor: url.searchParams.get("cursor"),
				}),
			);
			return;
		}

		if (pathname === "/api/library/tags" && method === "GET") {
			sendJson(res, 200, { tags: library.tags() });
			return;
		}

		if (pathname === "/api/library/tags" && method === "POST") {
			const body = parseJsonBody(rawBody ?? "");
			if (!isRecord(body)) {
				sendJson(res, 400, errorBody("request body must be an object"));
				return;
			}
			const name = asString(body.name);
			if (name === undefined || !/^[a-z0-9][a-z0-9_-]{0,23}$/.test(name)) {
				sendJson(
					res,
					422,
					errorBody("tag names use lowercase letters, digits, '-' and '_'"),
				);
				return;
			}
			const category = asString(body.category) ?? "custom";
			sendJson(res, 200, { tag: library.createTag(name, category) });
			return;
		}

		const tagMerge = /^\/api\/library\/tags\/([^/]+)\/merge$/.exec(pathname);
		if (tagMerge && method === "POST") {
			const body = parseJsonBody(rawBody ?? "");
			const into = isRecord(body) ? asString(body.into) : undefined;
			const merged = library.mergeTag(
				decodeURIComponent(tagMerge[1] ?? ""),
				into ?? "",
			);
			if (merged === null) {
				sendJson(res, 404, errorBody("library tag not found"));
				return;
			}
			sendJson(res, 200, { tag: merged });
			return;
		}

		const tagPatch = /^\/api\/library\/tags\/([^/]+)$/.exec(pathname);
		if (tagPatch && method === "PATCH") {
			const body = parseJsonBody(rawBody ?? "");
			if (!isRecord(body)) {
				sendJson(res, 400, errorBody("request body must be an object"));
				return;
			}
			const renamed = library.renameTag(decodeURIComponent(tagPatch[1] ?? ""), {
				name: asString(body.name),
				category: asString(body.category),
			});
			if (renamed === null) {
				sendJson(res, 404, errorBody("library tag not found"));
				return;
			}
			sendJson(res, 200, { tag: renamed });
			return;
		}

		const assetTags = /^\/api\/library\/assets\/([^/]+)\/tags$/.exec(pathname);
		if (assetTags && method === "PUT") {
			const body = parseJsonBody(rawBody ?? "");
			if (!isRecord(body) || !Array.isArray(body.tags)) {
				sendJson(res, 422, errorBody("tags must be a list of tag ids"));
				return;
			}
			const tagIds = body.tags.filter(
				(value): value is string => typeof value === "string",
			);
			const row = library.setTags(
				decodeURIComponent(assetTags[1] ?? ""),
				tagIds,
				asString(body.primary) ?? null,
			);
			if (row === null) {
				sendJson(res, 404, errorBody("library asset not found"));
				return;
			}
			sendJson(res, 200, row);
			return;
		}

		const assetChat = /^\/api\/library\/assets\/([^/]+)\/chat$/.exec(pathname);
		if (assetChat && (method === "PUT" || method === "DELETE")) {
			const assetId = decodeURIComponent(assetChat[1] ?? "");
			if (method === "DELETE") {
				const outcome = library.unlinkChat(assetId);
				if (outcome.row === null) {
					sendJson(res, 404, errorBody("library asset not found"));
					return;
				}
				/* #2624's phone plane, deliberately: a clear answers `{ok, cleared}`
				 *  and carries no chat key, which is the shape the client's schema must
				 *  read as `chat: null`. */
				sendJson(res, 200, { ok: true, cleared: outcome.cleared });
				return;
			}
			const body = parseJsonBody(rawBody ?? "");
			const sessionId = isRecord(body) ? asString(body.session_id) : undefined;
			/* The real route verifies the session directory exists; the mock holds
			 *  no such directory, so it enforces the shape the route enforces first
			 *  (`^[a-f0-9]{12}$`) rather than accepting an id a phone invented. */
			if (sessionId === undefined || !/^[a-f0-9]{12}$/.test(sessionId)) {
				sendJson(res, 422, errorBody("session id is not valid"));
				return;
			}
			const row = library.linkChat(assetId, sessionId);
			if (row === null) {
				sendJson(res, 404, errorBody("library asset not found"));
				return;
			}
			sendJson(res, 200, { chat: row.chat });
			return;
		}

		const assetContent = /^\/api\/library\/assets\/([^/]+)\/content$/.exec(
			pathname,
		);
		if (assetContent && method === "GET") {
			const content = library.content(
				decodeURIComponent(assetContent[1] ?? ""),
			);
			if (content === null) {
				sendJson(res, 404, errorBody("library asset not found"));
				return;
			}
			res.writeHead(200, {
				"content-type": content.mimeType,
				"content-length": content.bytes.length,
				"cache-control": "private, max-age=60",
				"x-content-type-options": "nosniff",
			});
			res.end(content.bytes);
			return;
		}

		const assetThumb = /^\/api\/library\/assets\/([^/]+)\/thumbnail$/.exec(
			pathname,
		);
		if (assetThumb && method === "GET") {
			const thumb = library.thumbnail(decodeURIComponent(assetThumb[1] ?? ""));
			if (thumb === null) {
				sendJson(res, 404, errorBody("no thumbnail for this asset"));
				return;
			}
			res.writeHead(200, {
				"content-type": thumb.mimeType,
				"content-length": thumb.bytes.length,
				"cache-control": "private, max-age=60",
			});
			res.end(thumb.bytes);
			return;
		}

		const assetDetail = /^\/api\/library\/assets\/([^/]+)$/.exec(pathname);
		if (assetDetail && (method === "GET" || method === "PATCH")) {
			const assetId = decodeURIComponent(assetDetail[1] ?? "");
			if (method === "GET") {
				const row = library.detail(assetId);
				if (row === null) {
					sendJson(res, 404, errorBody("library asset not found"));
					return;
				}
				sendJson(res, 200, row);
				return;
			}
			const body = parseJsonBody(rawBody ?? "");
			if (!isRecord(body)) {
				sendJson(res, 400, errorBody("request body must be an object"));
				return;
			}
			const row = library.patch(assetId, body);
			if (row === null) {
				sendJson(res, 404, errorBody("library asset not found"));
				return;
			}
			sendJson(res, 200, row);
			return;
		}

		if (pathname === "/api/projects" && method === "GET") {
			/* The listing, from the mock's own STORE — which is seeded from the
			 *  captured fixture and byte-identical to it until a write moves it (proved
			 *  by `tools/mock-relay/projects.parity.test.ts`). A state that needs a
			 *  different listing (empty, or a status this build does not know) still
			 *  overrides `world.projects.list`. */
			const list = world.projects?.list;
			if (list !== undefined) {
				sendRecordedOrBody(res, list);
				return;
			}
			sendJson(res, 200, projects.list());
			return;
		}

		if (pathname === "/api/projects" && method === "POST") {
			/* `POST /api/projects` — the create the listing's sheet calls. The body is
			 *  read and the STORE mutates, because a mock that answered a canned row
			 *  would make every carrier of that answer (the receipt, and the listing the
			 *  screen re-reads) a claim about a store that never changed. */
			const outcome = projects.create(parseJsonBody(rawBody ?? ""));
			if (isProjectsRefusal(outcome)) {
				sendJson(res, outcome.refuse.status, outcome.refuse.json);
				return;
			}
			sendJson(res, outcome.answer.status, outcome.answer.json);
			return;
		}

		const milestoneAdd = /^\/api\/projects\/([^/]+)\/milestones$/.exec(
			pathname,
		);
		if (milestoneAdd && method === "POST") {
			const outcome = projects.setMilestone(
				decodeURIComponent(milestoneAdd[1] ?? ""),
				parseJsonBody(rawBody ?? ""),
			);
			if (isProjectsRefusal(outcome)) {
				sendJson(res, outcome.refuse.status, outcome.refuse.json);
				return;
			}
			sendJson(res, outcome.answer.status, outcome.answer.json);
			return;
		}

		/* Decoded, for the reason `decodedPathname` states: this is the route whose
		 *  `[^/]+` boundary is the whole subject of the phone's slash guard. */
		const milestoneRemove =
			/^\/api\/projects\/([^/]+)\/milestones\/([^/]+)$/.exec(
				decodedPathname(pathname),
			);
		if (milestoneRemove && method === "DELETE") {
			/* A name carrying a slash never reaches here: the route's `{name:str}` is
			 *  `[^/]+` on the real relay too, so `ship%2Fv2` falls through to the
			 *  server's own `404` — the shape that makes a slash-named milestone
			 *  unremovable, and the reason the phone refuses one while it is typed. */
			/* The captures are ALREADY decoded (the match ran on the decoded path),
			 *  so decoding them again would turn a name holding a literal `%20`
			 *  into a space the caller never sent. */
			const outcome = projects.removeMilestone(
				milestoneRemove[1] ?? "",
				milestoneRemove[2] ?? "",
			);
			if (isProjectsRefusal(outcome)) {
				sendJson(res, outcome.refuse.status, outcome.refuse.json);
				return;
			}
			sendJson(res, outcome.answer.status, outcome.answer.json);
			return;
		}

		const projectDetail = /^\/api\/projects\/([^/]+)$/.exec(pathname);
		if (projectDetail && method === "DELETE") {
			const outcome = projects.remove(
				decodeURIComponent(projectDetail[1] ?? ""),
				parseJsonBody(rawBody ?? ""),
			);
			if (isProjectsRefusal(outcome)) {
				sendJson(res, outcome.refuse.status, outcome.refuse.json);
				return;
			}
			sendJson(res, outcome.answer.status, outcome.answer.json);
			return;
		}

		if (projectDetail && method === "GET") {
			const detail = world.projects?.detail;
			if (detail !== undefined) {
				sendRecordedOrBody(res, detail);
				return;
			}
			/* The relay's own addressing rule: an exact id, then a case-insensitive
			 *  name — and the store holds every row the capture held, so the ONE row
			 *  whose detail was captured answers byte-identically and every other key
			 *  answers the captured `404 project_not_found`, whose sentence names the
			 *  near-miss. */
			const outcome = projects.detail(
				decodeURIComponent(projectDetail[1] ?? ""),
			);
			if (isProjectsRefusal(outcome)) {
				sendJson(res, outcome.refuse.status, outcome.refuse.json);
				return;
			}
			sendJson(res, outcome.answer.status, outcome.answer.json);
			return;
		}

		/* ---------------------------------------------------------------- guard -- */

		if (pathname === "/api/guard" || pathname.startsWith("/api/guard/")) {
			/* A scenario without `guard` is an older relay: the route does not exist. */
			const guard = guardStoreFor(world);
			const reply = guard?.handle(method, pathname, body as Json | undefined);
			if (reply === null || reply === undefined) {
				sendJson(res, 404, errorBody("not found"));
				return;
			}
			sendJson(res, reply.status, reply.body);
			return;
		}

		/* ------------------------------------------------------- notifications -- */

		if (pathname === "/api/notifications" && method === "GET") {
			/* THE ARMED RETURN-PROOF REFUSAL, checked before this branch's own
			 * `filterState` shadow, so it reads the relay's state and not the query.
			 *
			 * SCOPED TO THE LIST'S OWN PAGE READ — no `session_id`, no `cursor`. The
			 * detail's conversation count walks this same route with `session_id`, and a
			 * refusal that ignored that would be consumed by the detail while the cell
			 * under test (the RETURN's re-read) was never refused at all. */
			if (
				state.failNotificationListReads > 0 &&
				!url.searchParams.has("session_id") &&
				!url.searchParams.has("cursor")
			) {
				state.failNotificationListReads -= 1;
				sendJson(res, 503, errorBody("synthetic inbox return read failure"));
				return;
			}
			/* The inbox read. A scenario may pin the whole body (a bare body or a
			 * recorded answer); otherwise the STORE answers, so a dismiss or a read
			 * taken earlier in the same capture is visible here — a canned body
			 * would make "the row disappeared" a claim about a constant. */
			const pinned = world.notifications;
			if (isFixtureOverride(pinned)) {
				sendJson(res, pinned.status, pinned.json ?? {}, pinned.headers);
				return;
			}
			/* `filterState`, not `state`: `state` is the relay's own mutable state, and a
			 *  same-named local for the query parameter put the route's earlier reads of
			 *  the relay state behind this declaration's temporal dead zone. */
			const filterState = url.searchParams.get("state") ?? "unread";
			const rawLimit = Number(url.searchParams.get("limit") ?? "");
			const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50;
			/* The live route's narrowing parameters, passed through so a client
			 * that walks a conversation's pages under one boundary is exercised
			 * against paging rather than against one answer that held everything. */
			const rawThrough = url.searchParams.get("through_seq");
			const through = rawThrough === null ? Number.NaN : Number(rawThrough);
			sendJson(
				res,
				200,
				notificationsStore.page(filterState, limit, {
					sessionId: url.searchParams.get("session_id") ?? undefined,
					throughSeq: Number.isFinite(through) ? through : undefined,
					cursor: url.searchParams.get("cursor") ?? undefined,
				}),
			);
			return;
		}

		if (pathname === "/api/asks" && method === "GET") {
			/* THE ANSWER SURFACE'S READ, which the mock did not serve at all: every
			 *  mock-built pass therefore rendered "the relay is too old" instead of
			 *  the picker, and a real picker ask could not be exercised on a mock at
			 *  all (QA round 3, Q9's second half). The fixture is the CORE
			 *  PRODUCER's shape — options as `{label, description?}` mappings, one of
			 *  them without a description — so the sheet is exercised against what
			 *  `asks/queue.py::_question_shape` actually emits. */
			sendJson(res, 200, inboxFixture("asks-populated"));
			return;
		}

		if (pathname === "/api/notifications" && method === "PATCH") {
			const outcome = notificationsStore.patch(body);
			sendJson(res, outcome.ok ? 200 : outcome.status, outcome.body);
			return;
		}

		if (pathname === "/api/notifications/seen" && method === "POST") {
			/* THE PHONE'S OWN RECEIPT DOOR, as the real relay now serves it
			 *  (local-operator `mobile/daemon.py:api_notifications_seen` at
			 *  `3cacd0cad01`): `surface` is pinned to `native`, every item is
			 *  re-checked against the store, and anything that fails is `skipped`
			 *  with its reason. A non-native surface is refused with its own code,
			 *  so a client can tell "wrong door" from "bad evidence". The mock
			 *  keeps the same two answers because a mock that accepted anything
			 *  would let a bare-assertion receipt pass a suite the production
			 *  surface rejects. */
			const record =
				typeof body === "object" && body !== null
					? (body as Record<string, unknown>)
					: {};
			const claim = record.evidence;
			const evidence =
				typeof claim === "object" && claim !== null
					? (claim as Record<string, unknown>)
					: {};
			if (evidence.surface !== "native") {
				sendJson(res, 422, {
					error:
						"read receipts on the relay are for the native surface, which reports touch, press or scroll edges",
					code: "relay_surface_mismatch",
				});
				return;
			}
			const outcome = notificationsStore.seen(body);
			sendJson(res, outcome.ok ? 200 : outcome.status, outcome.body);
			return;
		}

		const notificationDetail = /^\/api\/notifications\/([^/]+)$/.exec(pathname);
		if (notificationDetail && method === "GET") {
			const id = decodeURIComponent(notificationDetail[1] ?? "");
			const outcome = notificationsStore.detail(id);
			sendJson(res, outcome.ok ? 200 : outcome.status, outcome.body);
			return;
		}

		if (pathname === "/api/schedules" && method === "GET") {
			/* The armed index (S17): the scenario's whole body when it declares
			 *  one (a bare body or a recorded response), else the captured EMPTY
			 *  listing — the answer a machine with nothing armed gives, and what
			 *  a scenario silent about schedules means. The route is read-only:
			 *  arm, edit and cancel stay on the desktop/terminal plane, and a
			 *  non-GET on this path is the table's 405, not an invented write. */
			const schedules = world.schedules;
			if (schedules !== undefined) {
				sendRecordedOrBody(res, schedules);
				return;
			}
			sendFixture(res, "schedules-empty");
			return;
		}

		if (pathname === "/api/pair" && method === "POST") {
			sendFixture(res, "pair-no-code");
			return;
		}

		if (pathname === "/api/transcribe" && method === "POST") {
			/* The contract's whole table, in the daemon's own order. `transcribe.ts`
			 * owns the mapping, so this route is only the wire: read the declared
			 * length, the bytes and the media type off the request, hand them the
			 * ONE availability read the pinned world advertises, and serve the
			 * captured fixture when the answer has one (the corpus is the source of
			 * a sentence) or the built body otherwise. */
			const result = transcribeResponse({
				declaredLength: declaredLengthOf(req.headers["content-length"]),
				body: rawBytes ?? Buffer.alloc(0),
				contentType: String(req.headers["content-type"] ?? ""),
				available: world.voice?.capability?.available === true,
				answer: world.voice?.answer,
			});
			if (result.fixture !== undefined) sendFixture(res, result.fixture);
			else sendJson(res, result.status, result.body);
			return;
		}

		/* --------------------------------------------------- api: session-scoped -- */

		const sessionMatch = /^\/api\/sessions\/([^/]+)(\/.*)?$/.exec(pathname);
		if (sessionMatch) {
			const sessionId = decodeURIComponent(sessionMatch[1] ?? "");
			const rest = sessionMatch[2] ?? "";
			const projection = projectionFor(sessionId);
			const chartMessages =
				url.searchParams.get("inline_ui") === "1" &&
				world.inlineUi?.sessionId === sessionId
					? world.inlineUi.messages
					: undefined;
			// `image_grid` sidecars require their own opt-in on top of `inline_ui=1`:
			// without `inline_ui_image_grid=1` no image_grid placement is emitted and
			// the row's `text` still carries core's fallback Markdown `F`.
			const gridMessages =
				url.searchParams.get("inline_ui") === "1" &&
				url.searchParams.get("inline_ui_image_grid") === "1" &&
				world.inlineGridUi?.sessionId === sessionId
					? world.inlineGridUi.messages
					: undefined;
			const withChartMessages = <T extends { id: string }>(
				entries: readonly T[],
			) => {
				if (!chartMessages && !gridMessages) return {};
				const messages = Object.fromEntries(
					entries.flatMap(({ id }) => {
						const entry: Record<string, unknown> = {};
						if (chartMessages && Object.hasOwn(chartMessages, id))
							Object.assign(
								entry,
								chartMessages[id] as Record<string, unknown>,
							);
						if (gridMessages && Object.hasOwn(gridMessages, id)) {
							const gridMsg = gridMessages[id] as {
								text: string;
								widgets: unknown[];
							};
							Object.assign(entry, {
								version: 1,
								text: gridMsg.text,
								widgets: [
									...(Array.isArray(entry.widgets) ? entry.widgets : []),
									...gridMsg.widgets,
								],
							});
						}
						return Object.keys(entry).length ? [[id, entry]] : [];
					}),
				);
				return Object.keys(messages).length
					? { inline_ui: { version: 1, messages } }
					: {};
			};

			if (rest === "/events" && method === "GET") {
				const stream: StreamSpec = world.stream ?? { mode: "idle" };
				if (stream.mode === "refused") {
					/* The session's OWN channel fails while the catalogue and the health
					 * route answer: the client holds a projection and its stream is refused,
					 * which is the only shape the session view's error state is reached from
					 * (`S5/error`). A blanket `failure` refuses `/api/sessions` too, so no
					 * projection ever arrives and `session-error` is not rendered however
					 * true the failure is — measured, and the reason this mode exists. */
					const key = stream.refusalKey ?? "[redacted]";
					const refusal = gatewayRefusalFor(key);
					if (refusal === null)
						throw new Error(`no such gateway refusal: ${key}`);
					if (state.record || state.journalAll)
						recordRequest({
							method,
							path: pathname + (url.search || ""),
							status: refusal.status,
							note: `stream:gateway:${refusal.tag}`,
						});
					return sendJson(res, refusal.status, refusal.json, refusal.headers);
				}
				if (!projection) {
					// The real relay does NOT refuse an unknown session here: it opens a
					// 200 event stream that stays open and sends no frame (measured on a
					// live relay: 12 s, zero frames, no terminator). A client written
					// against a 404 would special-case the mock and hang in production,
					// so the refusal the mock used to invent is gone.
					// An empty frame SOURCE, not an empty array: `frames` is the pump's
					// callback, and passing the wrong shape here crashed the relay the
					// moment a client opened this stream.
					return openStream(req, res, {
						kind: "projection",
						seed: null,
						frames: () => null,
					});
				}
				// As on the real relay, negotiation applies at serialization of
				// every outgoing snapshot, not just the stream's initial seed.
				const have = url.searchParams.get("have");
				const deltaRequested = url.searchParams.get("delta") === "1";
				const tailRaw = url.searchParams.get("tail");
				const tailCount =
					tailRaw !== null && /^\d+$/.test(tailRaw)
						? Math.min(200, Math.max(1, Number(tailRaw)))
						: null;
				const lazyDetails = url.searchParams.get("details") === "lazy";
				const wantDigest = have !== null || deltaRequested;
				const snapshot = (frame: SessionProjection) => {
					const cloned = structuredClone(frame);
					if (tailCount !== null && cloned.transcript.length > tailCount) {
						cloned.transcript = cloned.transcript.slice(-tailCount);
						cloned.transcript_has_older = true;
						delete (cloned as { transcript_head_pinned?: boolean })
							.transcript_head_pinned;
					}
					if (lazyDetails) {
						cloned.transcript = stripLazyToolDetails(cloned.transcript);
					}
					const out = {
						...cloned,
						...withChartMessages(cloned.transcript),
					};
					if (wantDigest) {
						const digest = mockContentDigest(out);
						return Object.assign({}, out, { digest }) as SessionProjection;
					}
					return out;
				};
				const seedProjection = snapshot(projection);
				const seedDigest =
					(seedProjection as { digest?: string }).digest ??
					mockContentDigest(seedProjection);
				const baseFrames = sessionFrames(projection, snapshot);
				let prevFrame = seedProjection;
				const frames = deltaRequested
					? (tick: number): StreamFrame | "end" | null => {
							const next = baseFrames(tick);
							if (
								next === null ||
								next === "end" ||
								next.event !== "projection"
							)
								return next;
							const nextProj = next.data as SessionProjection & {
								digest?: string;
							};
							const prevRows = prevFrame.transcript;
							const nextRows = nextProj.transcript;
							const ops: unknown[] = [];
							const prevById = new Map(prevRows.map((r) => [r.id, r]));
							for (const row of nextRows) {
								const prev = prevById.get(row.id);
								if (
									prev &&
									prev.kind === row.kind &&
									typeof prev.text === "string" &&
									typeof row.text === "string" &&
									row.text.startsWith(prev.text) &&
									row.text.length > prev.text.length
								) {
									ops.push({
										op: "append_text",
										id: row.id,
										delta: row.text.slice(prev.text.length),
									});
								} else if (
									!prev ||
									JSON.stringify(prev) !== JSON.stringify(row)
								) {
									ops.push({ op: "upsert", row });
								}
							}
							const deltaData: Record<string, unknown> = {
								session_id: nextProj.session_id,
								base_version: prevFrame.version,
								version: nextProj.version,
								digest: nextProj.digest ?? mockContentDigest(nextProj),
								meta: {
									streaming: nextProj.streaming,
									activity: nextProj.activity,
									activity_started_s: nextProj.activity_started_s ?? null,
									stop_reason: nextProj.stop_reason,
									cut_off: nextProj.cut_off,
									...(nextProj.attention !== undefined
										? { attention: nextProj.attention }
										: {}),
								},
								transcript_ops: ops,
							};
							prevFrame = nextProj;
							return { event: "projection_delta", data: deltaData };
						}
					: baseFrames;
				return openStream(req, res, {
					kind: "projection",
					seed:
						stream.mode === "keepalive-only"
							? null
							: have !== null && have === seedDigest
								? {
										event: "unchanged",
										data: {
											digest: seedDigest,
											version: seedProjection.version,
											activity_started_s:
												seedProjection.activity_started_s ?? null,
										},
									}
								: { event: "projection", data: seedProjection },
					frames,
					// The duplicate provider reads the live projection, so the second copy
					// carries the admitted command's row and the version that announces it.
					duplicate: () => ({
						event: "projection",
						data: snapshot(projection),
					}),
				});
			}

			const entryDetailsMatch = /^\/entries\/([^/]+)\/details$/.exec(rest);
			if (entryDetailsMatch && method === "GET") {
				if (!projection) {
					sendJson(res, 404, errorBody("unknown session"));
					return;
				}
				const entryId = decodeURIComponent(entryDetailsMatch[1] ?? "");
				const allEntries = world.history ?? projection.transcript ?? [];
				const found = allEntries.find((entry) => entry.id === entryId);
				if (!found) {
					sendJson(res, 404, errorBody("unknown entry"));
					return;
				}
				sendJson(res, 200, {
					entry_id: found.id,
					details: (found.details ?? {}) as Json,
				});
				return;
			}

			if (rest === "/history" && method === "GET") {
				if (!projection) {
					sendFixture(res, "history-unknown");
					return;
				}
				const limitRaw = url.searchParams.get("limit");
				const limit =
					limitRaw === null || !/^\d+$/.test(limitRaw)
						? 80
						: Math.min(200, Math.max(1, Number(limitRaw)));
				// `before` is the id of the oldest entry the client already holds;
				// the page is the entries immediately older than it.
				//
				// THE SOURCE IS THE WORLD'S `history` WHEN IT DECLARES ONE: a scenario
				// models a conversation whose JOURNAL runs deeper than the session's own
				// frame (a device holding one incomplete page — the find scope line's
				// caveat state), which a slice of the projection cannot express because
				// the page could never extend past it. Absent, the route keeps slicing
				// the projection's transcript, exactly as before.
				const all = world.history ?? projection.transcript ?? [];
				const before = url.searchParams.get("before");
				const end = before
					? all.findIndex((entry) => entry.id === before)
					: all.length;
				// `before` naming the OLDEST row is the protocol's terminal page:
				// nothing is older, so the answer is empty and `has_more: false`.
				// This used to fall through with the unknown-cursor case and re-serve
				// the NEWEST page, which a cursor pager (PR #207) reads as older rows
				// and prepends above the conversation it already holds. An unknown
				// cursor keeps the newest-page answer it always had.
				if (before && end === 0) {
					sendJson(res, 200, { entries: [], has_more: false });
					return;
				}
				const sliceEnd = end < 0 ? all.length : end;
				const entries = all.slice(Math.max(0, sliceEnd - limit), sliceEnd);
				sendJson(res, 200, {
					entries,
					has_more: sliceEnd - limit > 0,
					...withChartMessages(entries),
				});
				return;
			}

			if (rest === "/checkpoints" && method === "GET") {
				/* One conversation's rail manifest (local-operator `ae6c9eb6`):
				 *  journal-derived, whole-conversation, read-only. The scenario's whole
				 *  body when it declares one, else `ready` + `[]` — a conversation with
				 *  nothing written yet, which is what a scenario silent about
				 *  checkpoints means. */
				const checkpoints = world.checkpoints;
				if (checkpoints !== undefined) {
					sendRecordedOrBody(res, checkpoints);
					return;
				}
				sendJson(res, 200, {
					session_id: sessionId,
					index: { state: "ready", built_at: null },
					checkpoints: [],
				});
				return;
			}

			if (rest === "/inline-image" && method === "GET") {
				if (!projection) {
					sendJson(res, 404, errorBody("unknown session"));
					return;
				}
				const src = url.searchParams.get("path");
				if (!src) {
					sendJson(res, 400, errorBody("path query parameter is required"));
					return;
				}
				if (src.includes("..") || src.includes("\0")) {
					sendJson(res, 400, errorBody("refused inline image path"));
					return;
				}
				const bytes = world.inlineImages?.[src];
				if (!bytes) {
					sendJson(res, 404, errorBody("no such inline image"));
					return;
				}
				res.writeHead(200, {
					"content-type": "image/png",
					"x-content-type-options": "nosniff",
					etag: `"${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}"`,
					"cache-control": "no-store",
					"content-length": bytes.length,
				});
				res.end(bytes);
				return;
			}

			if (rest === "/image" && method === "GET") {
				// The session is resolved FIRST, as the real relay does: an unknown
				// session is `404 unknown session` even with the parameter missing, and
				// the mock's opposite order answered `400 entry id is required`.
				//
				// "Resolved" here means the session is one this world can serve at all —
				// a live projection, or the session the fixture corpus captured an image
				// for. A live projection alone was too narrow: the captured triple is
				// served from the corpus, so requiring a projection turned the corpus's
				// own image into a 404 that no client would ever see.
				const imageSessionKnown =
					projection !== undefined || sessionId === capturedImage?.sessionId;
				if (!imageSessionKnown) {
					sendJson(res, 404, errorBody("unknown session"));
					return;
				}
				const entry = url.searchParams.get("entry");
				if (!entry) {
					sendFixture(res, "image-missing-entry-param");
					return;
				}
				const index = url.searchParams.get("i");
				// A non-numeric index is a *400* (`contract.md` §3.6, `bad image
				// index`); an out-of-range one is a 404 that resolves to the same
				// shape as an unknown entry. Collapsing both into one answer would
				// hide the client bug the 400 exists to surface.
				if (index !== null && !/^\d+$/.test(index)) {
					sendJson(res, 400, errorBody("bad image index"));
					return;
				}
				const admittedImage = startup.image(
					sessionId,
					entry,
					Number(index ?? 0),
				);
				if (admittedImage === null) {
					sendFixture(res, "image-unknown-entry");
					return;
				}
				if (admittedImage) {
					res.writeHead(200, {
						"content-type": admittedImage.mimeType,
						"content-length": admittedImage.data.length,
						"cache-control": "no-store",
					});
					return res.end(admittedImage.data);
				}
				// The captured (session, entry, index) triple is served from the
				// corpus, which is what makes the capture's own URL resolve. Anything
				// else needs a live generation for this session.
				const capturedHit =
					capturedImage &&
					sessionId === capturedImage.sessionId &&
					entry === capturedImage.entry &&
					(index === null || Number(index) === capturedImage.index);
				if (capturedHit && capturedImage.fixture !== undefined) {
					res.writeHead(200, {
						...capturedImage.fixture.headers,
						"content-length": TINY_PNG.length,
					});
					return res.end(TINY_PNG);
				}
				if (!projection) {
					sendJson(res, 404, errorBody("unknown session"));
					return;
				}
				const known = (projection.transcript ?? []).some(
					(row) => row.id === entry && (row.images ?? []).length > 0,
				);
				if (!known) {
					sendFixture(res, "image-unknown-entry");
					return;
				}
				// The relay's own cache header — which the tunnel gateway then
				// forces to no-store, so the client must cache images itself.
				res.writeHead(200, {
					"content-type": "image/png",
					"cache-control": "public, max-age=31536000, immutable",
					"content-length": TINY_PNG.length,
				});
				return res.end(TINY_PNG);
			}

			if (rest === "/attachment" && method === "GET") {
				/* The video phase's byte route, as the surfaces design names it for
				 * the phone (§3.2: `GET /api/sessions/{id}/attachment` with the
				 * shared entry id, the video-block index and `kind=video`). The relay
				 * lane that serves it for real is that phase's producer side; the mock
				 * models it here so the native player's captured states are exercised
				 * end to end (fetch → cache file / object URL → `<video>`), never
				 * against a stand-in that cannot answer.
				 *
				 * Session resolution FIRST, as `/image` does: an unknown session is
				 * `404 unknown session` even with a parameter missing. */
				if (projection === undefined) {
					sendJson(res, 404, errorBody("unknown session"));
					return;
				}
				const entry = url.searchParams.get("entry");
				if (!entry) {
					sendJson(res, 400, errorBody("entry id is required"));
					return;
				}
				const kind = url.searchParams.get("kind");
				if (kind === "file") {
					const rawIndex = url.searchParams.get("i");
					const row = projection.transcript.find(
						(candidate) => candidate.id === entry,
					);
					const ref =
						rawIndex !== null &&
						/^\d+$/.test(rawIndex) &&
						row?.files?.find((file) => file.index === Number(rawIndex));
					if (!ref) {
						sendJson(res, 404, errorBody("no such attachment"));
						return;
					}
					const body = Buffer.from("Retained synthetic file bytes.\n");
					res.writeHead(200, {
						"content-type": ref.mime_type,
						"content-disposition": "attachment",
						"cache-control": "no-store",
						"content-length": body.length,
					});
					return res.end(body);
				}
				if (kind !== "video") {
					/* v1 serves one kind; anything else is a client bug the mock
					 * surfaces loudly rather than hiding as "missing". */
					sendJson(res, 400, errorBody("unsupported attachment kind"));
					return;
				}
				const index = url.searchParams.get("i");
				if (index !== null && !/^\d+$/.test(index)) {
					sendJson(res, 400, errorBody("bad attachment index"));
					return;
				}
				const row = (projection.transcript ?? []).find(
					(candidate) => candidate.id === entry,
				);
				const refs = row?.videos ?? [];
				const known =
					refs.length > 0 && (index === null || Number(index) < refs.length);
				if (!known) {
					/* The relay's "the bytes are gone" answer — what the player
					 * renders as "Video no longer available." (design §3.4/§4, V7) —
					 * and the honest answer for a transcript whose artifact the
					 * store no longer holds. */
					sendJson(res, 404, errorBody("no such attachment"));
					return;
				}
				/* One fixture row deliberately serves bytes that are not decodable
				 * media: the corrupt-artifact reading the player owes a message for
				 * (UX round 1, U3 — the only reproducible source of that state). */
				const body = entry === "tc-vid-broken" ? UNDECODABLE_MEDIA : TINY_MP4;
				res.writeHead(200, {
					"content-type": "video/mp4",
					"cache-control": "public, max-age=31536000, immutable",
					"content-length": body.length,
				});
				return res.end(body);
			}

			/* ---- the turn-supplement read routes (memo §2.7) ----
			 *
			 * `/supplements/{digest}/document` serves one stored component
			 * assembled to a document, as `{html}` — never `text/html`, so no
			 * browsing context is ever navigated to this route; the frame hosts
			 * mount the bytes in a sandboxed frame. `/supplements/{job}/file?i=N`
			 * serves one callout's bytes, addressed by the ROW's own index (there
			 * is no path parameter and there never may be). Both are scoped to the
			 * session's own projection: a digest no beat references and an index no
			 * row carries are the route's own refusals. */
			/* `/sound?digest=` — one supplement sound's bytes, scoped like the
			 * real route: a digest no beat's `sounds[]` references is a 404, so a
			 * client cannot use it to read an arbitrary attachment. The bytes are
			 * one generated second of a quiet tone (`MOCK_WAV`). */
			if (rest === "/sound" && method === "GET") {
				const digest = url.searchParams.get("digest") ?? "";
				if (!DIGEST_RE.test(digest)) {
					sendJson(res, 400, errorBody("bad digest"));
					return;
				}
				const referenced = Object.values(projection?.supplements ?? {}).some(
					(beat) =>
						isRecord(beat) &&
						(Array.isArray(beat.sounds) ? beat.sounds : []).some(
							(sound) => isRecord(sound) && sound.attachment === digest,
						),
				);
				if (!referenced) {
					sendJson(res, 404, errorBody("no such sound"));
					return;
				}
				res.writeHead(200, {
					"content-type": "audio/wav",
					"cache-control": "no-store",
					"content-length": MOCK_WAV.length,
				});
				return res.end(MOCK_WAV);
			}

			if (rest.startsWith("/supplements/") && method === "GET") {
				if (!projection) {
					sendJson(res, 404, errorBody("unknown session"));
					return;
				}
				const parts = rest.split("/").filter((part) => part !== "");
				const identifier = parts[1] ?? "";
				const kind = parts[2] ?? "";
				const beats: Record<string, unknown>[] = Object.values(
					projection.supplements ?? {},
				);
				if (kind === "document") {
					const referenced = beats.some((beat) =>
						(Array.isArray(beat.components) ? beat.components : []).some(
							(component) =>
								isRecord(component) && component.attachment === identifier,
						),
					);
					if (!referenced) {
						sendJson(res, 404, errorBody("no such supplement"));
						return;
					}
					sendJson(res, 200, { html: supplementDocumentHtml() });
					return;
				}
				if (kind === "file") {
					const indexRaw = url.searchParams.get("i") ?? "";
					if (!/^\d+$/.test(indexRaw)) {
						// The real route's own 400; an out-of-range index resolves to
						// nothing, the same 404 a missing file gets.
						sendJson(res, 400, errorBody("bad file index"));
						return;
					}
					const beat = beats.find((entry) => entry.job === identifier);
					const files = Array.isArray(beat?.files) ? beat.files : [];
					const entry = files.find((_candidate, at) => String(at) === indexRaw);
					const path = isRecord(entry) ? (asString(entry.path) ?? "") : "";
					const dot = path.lastIndexOf(".");
					const mime =
						dot >= 0
							? SUPPLEMENT_FILE_MIME[path.slice(dot).toLowerCase()]
							: undefined;
					if (mime === undefined) {
						sendJson(res, 404, errorBody("no such file"));
						return;
					}
					// Images ride the real PNG; the text classes ride the stand-in
					// prose. `no-store` is the one cache header the tunnel preserves.
					const bytes = mime.startsWith("image/")
						? TINY_PNG
						: mime.startsWith("video/")
							? TINY_MP4
							: SUPPLEMENT_TEXT;
					res.writeHead(200, {
						"content-type": mime,
						"cache-control": "no-store",
						"content-length": bytes.length,
					});
					return res.end(bytes);
				}
				sendJson(res, 404, errorBody("not found"));
				return;
			}

			if (rest === "/tags" && method === "PUT") {
				/* LOH-11 S3's write: EXACTLY `{tags, primary}`, both always read.
				 *  A desired state, never a delta — the client sends the full set, so a
				 *  retry is idempotent. Ids are checked against the catalogue and the
				 *  primary against the requested set, because the real route's 422
				 *  sentences are what the sheet renders. */
				const tagRoutes = state.world.sessionTags;
				if (tagRoutes === undefined) {
					sendJson(res, 404, errorBody("not found"));
					return;
				}
				if (!projection) {
					sendJson(res, 404, errorBody("unknown session"));
					return;
				}
				const requested = Array.isArray(body?.tags) ? body.tags : null;
				const primaryRaw = body?.primary;
				if (
					requested === null ||
					!(primaryRaw === null || typeof primaryRaw === "string")
				) {
					sendJson(res, 422, errorBody("tags and primary are required"));
					return;
				}
				if (!requested.every((id): id is string => typeof id === "string")) {
					sendJson(res, 422, errorBody("Unknown category id"));
					return;
				}
				/* The real store's cap and identity rule: more than eight, or the same
				 * category twice, is the same 422 sentence. Without it the mock accepted
				 * a duplicate the store refuses and the flow could not tell the two
				 * cap paths apart. Both are checked before the id lookup, as the store
				 * validates the whole body first. */
				if (
					requested.length > 8 ||
					new Set(requested).size !== requested.length
				) {
					sendJson(res, 422, errorBody("At most 8 distinct tags are allowed"));
					return;
				}
				const byId = new Map(tagRoutes.catalogue.map((tag) => [tag.id, tag]));
				if (requested.some((id) => !byId.has(id))) {
					sendJson(res, 422, errorBody("Unknown category id"));
					return;
				}
				/* The scenario's own refusal: a real answer from the route, after the
				 *  request is valid, so the sheet's refusal path is driven by the wire
				 *  rather than by a staged client state (`tags-sheet-refused`). */
				if (tagRoutes.failWrite !== undefined) {
					sendJson(res, tagRoutes.failWrite.status, {
						error: tagRoutes.failWrite.error,
					});
					return;
				}
				if (primaryRaw !== null && !requested.includes(primaryRaw)) {
					sendJson(res, 422, errorBody("primary must be one of tags"));
					return;
				}
				state.tagAssignments.set(sessionId, {
					tags: requested,
					primary: primaryRaw,
				});
				sendJson(res, 200, {
					session_id: sessionId,
					tags: requested.map((id) => ({
						id,
						name: byId.get(id)?.name ?? id,
					})),
					primary: primaryRaw,
				});
				return;
			}

			if (rest === "/seen" && method === "POST") {
				if (!projection) {
					sendFixture(res, "seen-unknown-session");
					return;
				}
				if (
					!body ||
					typeof body !== "object" ||
					body.completion_token === undefined
				) {
					sendFixture(res, "seen-missing-token");
					return;
				}
				const posted = String(body.completion_token);
				/* A REAL token a newer completion replaced is refused `409` with the
				 * machine code; the app's remedy is to re-read the projection and try
				 * the token it now names (contract §4.6, ADR Q11). The mock refuses
				 * exactly the discrimination the app exercises: token ≠ the session's
				 * CURRENT one. (The success capture is the corpus's own response for
				 * session 6714def86197's token — replayed verbatim, like every other
				 * route here.) */
				const current = projection.attention?.completion_token ?? null;
				if (
					typeof current === "string" &&
					current.length > 0 &&
					posted !== current
				) {
					sendFixture(res, "seen-superseded");
					return;
				}
				state.seenTokens.add(posted);
				/* The receipt landed: the daemon invalidates its cache and wakes the
				 * list so the next paint already shows the cleared mark. The mock
				 * mutates its copy of the projection the same way — a later
				 * `GET /api/sessions` (and the next list frame) carries `unseen: false`
				 * and a decremented count. The per-session row override is the second
				 * place a scenario can keep the SAME fact (a mixed unread/read list
				 * cannot be said with the blanket overrides), and the wake clears it
				 * where it is, so the repaint means one thing. */
				if (projection.attention) projection.attention.unseen = false;
				const rowFact = state.world.rowOverridesById?.[sessionId];
				if (rowFact !== undefined) rowFact.unseen = false;
				sendFixture(res, "seen-real-token");
				return;
			}

			if (rest === "/pin" && method === "POST") {
				if (!projection) {
					sendFixture(res, "pin-unknown");
					return;
				}
				if (typeof body?.pinned !== "boolean") {
					sendFixture(res, "pin-not-bool");
					return;
				}
				state.pins.set(sessionId, body.pinned);
				sendFixture(res, "pin-true");
				return;
			}

			if (rest === "/operator/challenge" && method === "POST") {
				if (!projection) {
					sendFixture(res, "operator-challenge-unknown-session");
					return;
				}
				const action = String(body?.action ?? "");
				if (action !== "approve" && action !== "loosen") {
					sendFixture(res, "operator-challenge-bad-action");
					return;
				}
				/* Match daemon.py's echoed binding and 32-byte hex challenge. A
					 synthetic value here would let the mock accept proof framing that
					 the real runtime refuses. */
				return sendJson(res, 200, {
					challenge: "ab".repeat(32),
					expires_s: 60,
					session_id: sessionId,
					action,
					request_id: String(body?.request_id ?? ""),
				});
			}

			if (rest === "/command" && method === "POST")
				return handleCommand(req, res, sessionId, body ?? {}, rawBody ?? "");

			const agentMatch = /^\/agents\/([^/]+)(\/history)?$/.exec(rest);
			if (agentMatch && method === "GET") {
				if (!projection) {
					sendJson(res, 404, errorBody("unknown session"));
					return;
				}
				const jobId = decodeURIComponent(agentMatch[1] ?? "");
				const row = (projection?.subagents ?? []).find(
					(candidate) => candidate.job_id === jobId,
				);
				if (!row) {
					return agentMatch[2]
						? sendFixture(res, "subagent-history-unknown")
						: sendFixture(res, "subagent-unknown");
				}
				// The detail route re-materialises what the projection strips: the
				// full prompt, result, error, transcript and todos.
				if (agentMatch[2]) {
					return sendJson(res, 200, {
						entries: row.transcript ?? [],
						has_more: false,
					});
				}
				return sendJson(res, 200, {
					...row,
					prompt:
						row.prompt ||
						"Sweep the reconciliation pipeline for retry defects.",
					result_text:
						row.result_text || "Scanned 214 files; three edits applied.",
					transcript: row.transcript ?? [],
					todos: row.todos ?? [],
					launch_message_id: row.launch_message_id || "launch-mock-1",
					version: projection.version ?? 1,
				});
			}
		}

		const pairMatch = /^\/api\/pair\/(.+)$/.exec(pathname);
		if (pairMatch && method === "GET") {
			const device = decodeURIComponent(pairMatch[1] ?? "");
			return /^[0-9a-f]{16}$/i.test(device)
				? sendFixture(res, "pair-status-unknown-device")
				: sendFixture(res, "pair-status-bad-id");
		}

		// A route the relay does not have: the real relay answers `404 text/plain
		// "Not Found"`, not JSON. A client that parsed `{error}` off this path works
		// against the mock and gets plain text in production, which is a divergence
		// that can only hide a bug.
		sendText(res, 404, "Not Found", {
			"content-type": "text/plain; charset=utf-8",
		});
		return;
	};

	/**
	 * The methods each route answers, so a wrong one is a 405 rather than a 404.
	 *
	 * The real relay emits `405 text/plain "Method Not Allowed"` with an `Allow`
	 * header (measured: `GET /command`, `DELETE /api/sessions`, `POST /logout`),
	 * and the mock previously never produced a 405 at all — so a client that
	 * mishandled a method mistmatch could not be caught here.
	 */
	const ALLOWED_METHODS: Array<{ match: RegExp; methods: string[] }> = [
		...(policyFixture
			? [
					{
						match: ACCOUNT_POLICY_ROUTE,
						methods: ["GET", "PATCH"],
					},
				]
			: []),
		// Session sub-routes first: `/command` is a POST-only path, so a GET on it
		// is a 405 and not the generic 404 a coarser table produced.
		{ match: /^\/api\/sessions\/[^/]+\/command$/, methods: ["POST"] },
		{ match: /^\/api\/sessions\/(start|resume)$/, methods: ["POST"] },
		{
			match: /^\/api\/sessions\/[^/]+\/entries\/[^/]+\/details$/,
			methods: ["GET", "HEAD"],
		},
		{
			match: /^\/api\/sessions\/[^/]+\/(events|image|history|attachment)$/,
			methods: ["GET", "HEAD"],
		},
		{
			match: /^\/api\/sessions\/[^/]+\/supplements\/[^/]+\/(document|file)$/,
			methods: ["GET", "HEAD"],
		},
		{
			match: /^\/api\/sessions\/[^/]+\/(pin|seen|transcribe|pair)$/,
			methods: ["POST"],
		},
		{
			match: /^\/api\/sessions\/[^/]+\/operator\/challenge$/,
			methods: ["POST"],
		},
		/* The rail manifest (S5) is read-only, like the relay's own route. */
		{
			match: /^\/api\/sessions\/[^/]+\/checkpoints$/,
			methods: ["GET", "HEAD"],
		},
		{ match: /^\/api\/sessions\/[^/]+$/, methods: ["GET", "HEAD"] },
		{ match: /^\/api\/sessions$/, methods: ["GET", "HEAD"] },
		{ match: /^\/api\/commands$/, methods: ["GET", "HEAD"] },
		{ match: /^\/api\/skills$/, methods: ["GET", "HEAD"] },
		{ match: /^\/api\/directories$/, methods: ["GET", "HEAD"] },
		{ match: /^\/api\/models$/, methods: ["GET", "HEAD"] },
		{ match: /^\/api\/projects$/, methods: ["GET", "HEAD", "POST"] },
		/* The milestone routes come BEFORE the key-scoped one: `.find` takes the
		 *  first match, and `{key}` would otherwise swallow both. The sets are the
		 *  real relay's own, measured: `PUT`/`OPTIONS` on the collection answer `405`
		 *  with `Allow: GET, HEAD`, and `GET`/`PUT` on a project's milestones answer
		 *  `405` with `Allow: POST`. The mock's collection entry lists all three of
		 *  its methods where the relay splits the POST route out, so a `DELETE` on
		 *  the collection carries a wider `Allow` here — named in `divergences.ts`
		 *  rather than left for a reader to find. */
		{
			match: /^\/api\/projects\/[^/]+\/milestones\/[^/]+$/,
			methods: ["DELETE"],
		},
		{ match: /^\/api\/projects\/[^/]+\/milestones$/, methods: ["POST"] },
		{ match: /^\/api\/projects\/[^/]+$/, methods: ["GET", "HEAD", "DELETE"] },
		/* The armed index (S17) is read-only, like the relay's own route. */
		{ match: /^\/api\/schedules$/, methods: ["GET", "HEAD"] },
		/* The Library's two families. The sub-routes come before the row and the
		 *  collection so a coarser pattern cannot swallow them. */
		{
			match: /^\/api\/library\/assets\/[^/]+\/(content|thumbnail)$/,
			methods: ["GET", "HEAD"],
		},
		{
			match: /^\/api\/library\/assets\/[^/]+\/(tags|chat)$/,
			methods: ["PUT", "DELETE"],
		},
		{
			match: /^\/api\/library\/tags\/[^/]+\/merge$/,
			methods: ["POST"],
		},
		{
			match: /^\/api\/library\/tags\/[^/]+$/,
			methods: ["PATCH"],
		},
		{
			match: /^\/api\/library\/tags$/,
			methods: ["GET", "HEAD", "POST"],
		},
		{
			match: /^\/api\/library\/assets\/[^/]+$/,
			methods: ["GET", "HEAD", "PATCH"],
		},
		{ match: /^\/api\/library\/assets$/, methods: ["GET", "HEAD"] },
		{ match: /^\/api\/pair$/, methods: ["POST"] },
		{ match: /^\/healthz$/, methods: ["GET", "HEAD"] },
		{ match: /^\/login$/, methods: ["GET", "POST"] },
		{ match: /^\/logout$/, methods: ["GET", "HEAD"] },
		{ match: /^\/mark\.png$/, methods: ["GET", "HEAD"] },
		{ match: /^\/$/, methods: ["GET", "HEAD"] },
		{ match: /^\/assets\/.+$/, methods: ["GET", "HEAD"] },
	];

	/** `405` with the relay's own text and `Allow` header, or null to continue. */
	const methodNotAllowed = (
		pathname: string,
		method: string,
		res: ServerResponse,
	): boolean => {
		if (method === "HEAD") return false;
		const route = ALLOWED_METHODS.find((entry) => entry.match.test(pathname));
		if (route === undefined || route.methods.includes(method)) return false;
		sendText(res, 405, "Method Not Allowed", {
			"content-type": "text/plain; charset=utf-8",
			allow: route.methods.join(", "),
		});
		return true;
	};

	/**
	 * How long a pin's owner may stay silent before another client may take the
	 * relay over. The harness talks to the relay every few seconds per cell, so a
	 * live rig is never quiet this long; a finished one is, immediately.
	 */
	const SCENARIO_CONTENTION_MS = 60_000;

	/* ------------------------------------------------------------ the server -- */

	const server = createServer(async (req, res) => {
		if (policyFixture)
			res.once("finish", () => policyFixture.observeWire(req, res.statusCode));
		if (policyFixture && !policyFixture.acceptHost(req)) {
			return sendJson(res, 403, { error: "fixture hostname boundary refused" });
		}
		if (!(req.url ?? "/").startsWith("/__mock")) state.requestsServed += 1;
		const url = new URL(
			req.url ?? "/",
			`http://${req.headers.host ?? "127.0.0.1"}`,
		);
		const pathname = url.pathname;
		const method = (req.method ?? "GET").toUpperCase();
		const started = Date.now();
		res.req = req;
		/* One header identifies a harness PROCESS (see `tools/lib/relay.ts`), and a
		 *  request from the pin's owner is what keeps its ownership alive. */
		const client = req.headers["x-lo-harness"];
		const clientId = typeof client === "string" ? client : "";
		if (clientId !== "" && clientId === state.pinnedBy)
			state.pinnedAt = started;

		const finish = (status: number, note = ""): void => {
			if (state.record || state.journalAll) {
				recordRequest({
					method,
					path: pathname + (url.search || ""),
					status,
					note,
					cookie: req.headers.cookie?.includes(COOKIE_NAME)
						? "present"
						: "absent",
					origin: req.headers.origin ?? null,
					ms: Date.now() - started,
				});
			}
		};

		// The mock's own control surface. Loopback-only, never part of the relay
		// contract, and namespaced so it can never shadow a real route. It is how
		// the visual harness switches scenario between frames and how a test
		// asserts what the run did.
		if (pathname.startsWith("/__mock")) {
			try {
				if (pathname === "/__mock/avatar-capture" && method === "GET") {
					return sendJson(res, 200, avatarCapture.snapshot());
				}
				const avatarRelease =
					/^\/__mock\/avatar-capture\/barriers\/([a-zA-Z0-9_-]{1,48})\/release$/.exec(
						pathname,
					);
				if (
					method === "POST" &&
					(pathname === "/__mock/avatar-capture/barriers" ||
						pathname === "/__mock/avatar-capture/metadata" ||
						avatarRelease)
				) {
					try {
						const generation = state.generation;
						const input: unknown = JSON.parse(await readBody(req));
						// A slowly delivered control must not mutate a successor world.
						if (generation !== state.generation)
							throw new Error("stale capture control");
						if (pathname === "/__mock/avatar-capture/barriers") {
							return sendJson(res, 201, avatarCapture.arm(input));
						}
						if (avatarRelease)
							return sendJson(
								res,
								200,
								avatarCapture.release(avatarRelease[1] ?? "", input),
							);
						const rows = rowsFor().filter((row) =>
							avatarFixtureSessions.has(row.session_id),
						);
						const result = avatarCapture.metadata(
							input,
							rows,
							(ids, agentId, sha256) => {
								state.world.rowOverridesById ??= {};
								const overrides = state.world.rowOverridesById;
								for (const id of ids)
									overrides[id] = {
										...overrides[id],
										agent_id: agentId,
										avatar_sha256: sha256,
									};
							},
						);
						return sendJson(res, 200, result);
					} catch {
						// Never echo malformed control input into a recorder or response.
						return sendJson(res, 400, {
							error: "invalid avatar capture control",
						});
					}
				}
				if (pathname === "/__mock/startup" && method === "GET") {
					return sendJson(res, 200, startup.snapshot());
				}
				if (
					method === "POST" &&
					(pathname === "/__mock/barriers" ||
						MOCK_BARRIER_RELEASE_ROUTE.test(pathname))
				) {
					try {
						const input: unknown = JSON.parse(await readBody(req));
						if (!isRecord(input))
							throw new Error("barrier body must be an object");
						const result =
							pathname === "/__mock/barriers"
								? startup.arm(input)
								: startup.release(pathname.split("/")[3] ?? "", input.outcome);
						return sendJson(
							res,
							pathname === "/__mock/barriers" ? 201 : 200,
							result,
						);
					} catch (error) {
						return sendJson(res, 400, errorBody(String(error)));
					}
				}
				if (pathname === "/__mock/state" && method === "GET") {
					/* THE INBOX STORE'S OWN COUNTS, on the control surface. A proof that
					 * asserts the bell/rail badge has to compare it against what the store
					 * holds, not against a literal in the flow: an expectation written into
					 * the driver proves only that the driver agrees with itself. This is the
					 * same store `GET /api/notifications` answers from, read the same way. */
					const inboxCounts = notificationsStore.page("all", 1) as unknown as {
						unread_count?: number;
						waiting_unread_count?: number;
						high_water?: number;
					};
					return sendJson(res, 200, {
						scenario: state.scenario,
						// The language the config stream SERVES, so a rig can assert the
						// screen it captured was the locale it asked for.
						language: state.language,
						faults: state.faults.applied,
						inbox: {
							unread_count: Number(inboxCounts.unread_count ?? 0),
							waiting_unread_count: Number(
								inboxCounts.waiting_unread_count ?? 0,
							),
							high_water: Number(inboxCounts.high_water ?? 0),
						},
						sessions: Object.keys(state.world.projections ?? {}).length,
						admittedCommands: state.admitted.size,
						supplementOps: state.supplementOps,
						childOps: state.childOps,
						duplicateDelivered: state.duplicateDelivered,
						duplicateFramePending: state.duplicateFramePending,
						// The mesh half's own counter: transfers actually DIALED. A wire
						// proof reads it before and after a same-id retry to show the
						// replay dialled nothing.
						transferDials: state.transferDials,
						// `requests` is traffic served; `recorded` is the transcript's own
						// length, named so the two can never be confused again.
						requests: state.requestsServed,
						recorded: state.recorded.length,
						approvalsAnswered: state.approvalsAnswered,
						uptimeS: Math.round((Date.now() - state.startedAt) / 1000),
					});
				}
				if (pathname === "/__mock/scenarios" && method === "GET") {
					return sendJson(res, 200, {
						scenarios: Object.values(scenarios).map(
							({ name, description, shows }) => ({
								name,
								description,
								shows,
							}),
						),
						faults: FAULT_NAMES,
					});
				}
				/* Radient Guard's own request ledger (the twin store logs every call it
				 * serves), so a capture can say what the phone sent without turning the
				 * whole relay's `--record` on. */
				if (pathname === "/__mock/guard-log" && method === "GET") {
					sendJson(res, 200, {
						requests: guardStoreFor(state.world)?.log ?? [],
					});
					return;
				}
				if (pathname === "/__mock/record" && method === "GET") {
					sendJson(res, 200, { requests: state.recorded });
					return;
				}
				if (pathname === "/__mock/inbox-return" && method === "POST") {
					/* ARMS THE RETURN PROOF: N refusals for the next list page reads
					 * (default 1), and the request ledger the proof counts. Both are off
					 * in an ordinary matrix run, where neither a scoped refusal nor a
					 * per-request array belongs. `failures` exists so a proof can refuse
					 * the retry too and measure what a FAILED retry shows — the state a
					 * one-shot latch can never reach. */
					const raw = await readBody(req);
					const asked = Number(JSON.parse(raw || "{}").failures ?? 1);
					const failures =
						Number.isFinite(asked) && asked > 0 ? Math.floor(asked) : 1;
					state.failNotificationListReads = failures;
					state.journalAll = true;
					sendJson(res, 200, { failNotificationListReads: failures });
					return;
				}
				if (pathname === "/__mock/scenario" && method === "POST") {
					const raw = await readBody(req);
					const body = JSON.parse(raw || "{}");
					/* VALIDATE EVERY FIELD BEFORE ANY STATE MOVES (review m8). The language
					 *  check used to sit AFTER the world was pinned, so `{scenario:"idle",
					 *  language: 42}` answered 400 having already applied the scenario and taken
					 *  the pin — a rejected request that changed two pieces of state, which the
					 *  rig that sent it would then have to undo by hand. A request either applies
					 *  whole or changes nothing. */
					const next = body.scenario;
					if (!next || !scenarios[next]) {
						sendJson(res, 400, errorBody(`unknown scenario: '${next}'`));
						return;
					}
					if (
						body.language !== undefined &&
						typeof body.language !== "string"
					) {
						sendJson(res, 400, errorBody("language must be a string tag"));
						return;
					}
					const quietFor = Date.now() - state.pinnedAt;
					if (
						state.pinnedBy !== null &&
						state.pinnedBy !== clientId &&
						quietFor < SCENARIO_CONTENTION_MS
					) {
						/* TWO RIGS, ONE WORLD (review round 3, Q7). A silent takeover is
						 *  what makes the other rig's cells flaky in a way that looks like
						 *  an app defect, so it is refused with the remedy in the message. */
						sendJson(
							res,
							409,
							errorBody(
								`another harness process is driving this relay: client ` +
									`'${state.pinnedBy}' pinned a scenario ${quietFor} ms ago and the ` +
									"world is shared, so a second pin would interleave the two " +
									"rigs' states (measured: 1/10 contended cells come back " +
									"`state-not-reproduced` against 0/10 in isolation). " +
									"Start your own relay (`node tools/mock-relay/relay.ts " +
									"--port 0`), or wait until this one is quiet.",
							),
						);
						return;
					}
					state.scenario = next;
					state.pinnedBy = clientId;
					state.pinnedAt = Date.now();
					/* The language rides the SAME call (and survives the world reset,
					 * because it is run-level): a rig sets both before it loads the app,
					 * so one request describes the whole frame it is about to capture. */
					if (body.language !== undefined) {
						state.language = resolveHarnessLanguage(body.language);
					}
					resetWorld();
					sendJson(res, 200, { scenario: next, language: state.language });
					return;
				}
				if (pathname === "/__mock/config" && method === "POST") {
					/* THE LIVE LANGUAGE CONTROL (mounted-switch evidence; see the
					 *  `/api/config/events` route and `config-language.test.ts`).
					 *
					 *  Stricter than `/__mock/scenario`'s `language`, on purpose: that one
					 *  forgives a typo as `en` so a capture never looks like a broken app,
					 *  but a SWITCH that silently landed `en` would be captured as a real
					 *  switch to the wrong language. So the body must be exactly
					 *  `{language: <string>}` naming a supported locale after the relay's
					 *  own canonicalization, and every check runs before anything moves.
					 *
					 *  It moves ONLY `state.language`: no world reset, no scenario change,
					 *  no cookie rotation, no reconnect — open config streams publish the
					 *  change themselves. It honours the scenario pin (two rigs, one
					 *  world), and refuses a non-loopback peer or a foreign Origin: the
					 *  relay can be bound wider with `--host`, and a page on another site
					 *  could otherwise POST a simple-request body here. */
					if (!isLoopbackAddress(req.socket.remoteAddress)) {
						sendJson(res, 403, errorBody("loopback callers only"));
						return;
					}
					const origin = req.headers.origin;
					if (origin !== undefined && !isLoopbackOrigin(origin)) {
						sendJson(res, 403, errorBody("foreign origin refused"));
						return;
					}
					const raw = await readBody(req);
					let body: unknown;
					try {
						body = JSON.parse(raw);
					} catch {
						sendJson(res, 400, errorBody("body must be JSON"));
						return;
					}
					if (
						!isRecord(body) ||
						Array.isArray(body) ||
						Object.keys(body).length !== 1 ||
						typeof body.language !== "string"
					) {
						sendJson(
							res,
							400,
							errorBody('body must be exactly {"language": "<tag>"}'),
						);
						return;
					}
					const tag = body.language;
					const resolved = resolveHarnessLanguage(tag);
					/* `resolveHarnessLanguage` falls back to `en` for an unparseable tag;
					 *  only a tag that canonicalizes to ITSELF (modulo case and `_`) is a
					 *  real request, so `!!` cannot become a switch to English. */
					const sameTag =
						resolved.toLowerCase() ===
						tag.trim().replace(/_/g, "-").toLowerCase();
					if (
						!sameTag ||
						!(SUPPORTED_LOCALES as readonly string[]).includes(resolved)
					) {
						sendJson(
							res,
							400,
							errorBody(
								`unsupported language '${tag}'; one of ${SUPPORTED_LOCALES.join(", ")}`,
							),
						);
						return;
					}
					if (
						state.pinnedBy !== null &&
						state.pinnedBy !== clientId &&
						Date.now() - state.pinnedAt < SCENARIO_CONTENTION_MS
					) {
						sendJson(
							res,
							409,
							errorBody(
								`another harness process ('${state.pinnedBy}') holds this ` +
									"relay's scenario pin; the language is part of the world it " +
									"is capturing. Use your own relay or wait for its release.",
							),
						);
						return;
					}
					const changed = state.language !== resolved;
					state.language = resolved;
					sendJson(res, 200, { language: resolved, changed });
					return;
				}
				if (pathname === "/__mock/fault" && method === "POST") {
					const raw = await readBody(req);
					const names: string[] = JSON.parse(raw || "{}").faults ?? [];
					/* A control-surface set REPLACES the invocation's own, and then behaves like
					 * it: it is the baseline a scenario's faults are added to, so it survives a
					 * pin for the same reason `--fault` does. Setting `state.faults` alone (the
					 * old shape) would have been undone by the very next scenario switch. */
					state.baseFaults = names;
					state.faults = parseFaults([...names, ...(state.world.faults ?? [])]);
					sendJson(res, 200, { faults: state.faults.applied });
					return;
				}
				if (pathname === "/__mock/release" && method === "POST") {
					/* A RIG SAYS WHEN IT IS DONE, which is what makes the contention rule
					 *  survivable (review round 3, Q7): sequential harness PROCESSES are the
					 *  normal way to work, and a claim that only expired on a timer would
					 *  refuse the next child of the same shell. Released here, the rule
					 *  catches exactly the case it is for — two rigs alive at once — and a
					 *  crashed one still ages out after `SCENARIO_CONTENTION_MS`. */
					if (state.pinnedBy !== null && state.pinnedBy === clientId) {
						state.pinnedBy = null;
						state.pinnedAt = 0;
					}
					sendJson(res, 200, { released: true });
					return;
				}
				if (pathname === "/__mock/reset" && method === "POST") {
					state.recorded = [];
					state.admitted = new Map();
					state.duplicateDelivered = 0;
					state.duplicateFramePending = false;
					state.expired = false;
					resetWorld();
					sendJson(res, 200, { ok: true });
					return;
				}
				if (pathname === "/__mock/shutdown" && method === "POST") {
					sendJson(res, 200, { ok: true });
					setTimeout(() => shutdown(), 50);
					return undefined;
				}
			} catch (error) {
				const message =
					isRecord(error) && typeof error.message === "string"
						? error.message
						: String(error);
				sendJson(res, 500, errorBody(message));
				return;
			}
			sendJson(res, 404, errorBody("unknown control route"));
			return;
		}

		try {
			// The edge/gateway sits in front of the relay: when a scenario models a
			// refused path, *every* route answers the refusal, which is what a phone
			// actually sees.
			if (state.world.failure) {
				const { surface, key } = state.world.failure;
				if (surface === "edge") {
					const refusal = EDGE_REFUSALS[key];
					if (!refusal) throw new Error(`no such edge refusal: ${key}`);
					finish(refusal.status, `edge:${key}`);
					return sendText(
						res,
						refusal.status,
						refusal.text,
						refusal.headers ?? {},
					);
				}
				// The key space is shared (`503-<RELAY_DETAIL reason>` is the refusal while
				// `503-relay-not-installed` is a gateway body), and `gatewayRefusalFor`
				// holds that ordering once for every caller.
				const refusal = gatewayRefusalFor(key);
				if (refusal === null)
					throw new Error(`no such gateway failure: ${key}`);
				finish(refusal.status, `gateway:${refusal.tag}`);
				sendJson(res, refusal.status, refusal.json, refusal.headers);
				return;
			}

			// A mid-session gateway refusal, from `--fault 503-<reason>`.
			if (state.faults.http.refuseWith) {
				const key = state.faults.http.refuseWith;
				// Same definition as the scenario path above.
				const refusal = gatewayRefusalFor(key);
				if (refusal === null)
					throw new Error(`no such gateway failure: ${key}`);
				finish(refusal.status, `fault:gateway:${refusal.tag}`);
				sendJson(res, refusal.status, refusal.json, refusal.headers);
				return;
			}

			// `--scenario loading` holds the API open: there is no "loading" body
			// in the contract, so the only honest way to produce that state is to
			// answer nothing, exactly as a slow relay does.
			if (
				state.world.hold?.api === "forever" &&
				pathname.startsWith("/api/") &&
				!pathname.endsWith("/events")
			) {
				finish(0, "held open (scenario loading)");
				return undefined;
			}

			/* The WRITE-side hold: the same honesty one verb over. `hold.mutations`
			 *  answers a non-read route with nothing at all, which is the only way to
			 *  photograph an in-flight write — a cell that declares "the create is
			 *  waiting" needs a create that really is waiting, not a state the app was
			 *  asked to pretend (when the relay holds, the button's own in-flight state
			 *  is what the frame shows, and the store is never touched). */
			if (
				state.world.hold?.mutations === "forever" &&
				method !== "GET" &&
				method !== "HEAD" &&
				pathname.startsWith("/api/")
			) {
				finish(0, "held open (scenario mutations)");
				return undefined;
			}

			if (state.faults.http.delayMs > 0) {
				await new Promise((resolvePromise) =>
					setTimeout(resolvePromise, state.faults.http.delayMs),
				);
			}

			res.on("finish", () => finish(res.statusCode));
			return await route(req, res, pathname, url);
		} catch (error) {
			const message =
				isRecord(error) && typeof error.message === "string"
					? error.message
					: String(error);
			const stack =
				isRecord(error) && typeof error.stack === "string"
					? error.stack
					: message;
			if (isRecord(error) && error.tooLarge === true) {
				finish(413, "oversize");
				sendJson(res, 413, gatewayBody("413-too-large"));
				return;
			}
			finish(500, message);
			log(`  error ${method} ${pathname}: ${stack}`);
			sendJson(res, 500, errorBody(message));
			return;
		}
	});

	// One field, read by both the request path and `shutdown`. Two names for it
	// (`recordMode` for the handler, `record` for the writer) is exactly how the
	// transcript came back empty: the writer read a field nobody had set.
	state.record = record || false;

	const shutdown = async (): Promise<void> => {
		startup.reset();
		avatarCapture.reset();
		// The record goes first. `server.close()` only calls back once every
		// connection has ended, and a client holding a keep-alive connection would
		// keep this function parked past the caller's own SIGTERM deadline — which
		// lost the transcript of the very run that was being recorded.
		if (record !== false && state.record !== false)
			writeRecord(state.record.dir);
		for (const open of state.servers) {
			open.connections?.();
			await new Promise<void>((done) => {
				const timer = setTimeout(() => done(), 2000);
				open.close(() => {
					clearTimeout(timer);
					done();
				});
			});
		}
	};

	const writeRecord = (dir: string): void => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "transcript.json"),
			`${JSON.stringify(
				{
					scenario: state.scenario,
					faults: state.faults.applied,
					startedAt: new Date(state.startedAt).toISOString(),
					requests: state.recorded,
					admittedCommands: [...state.admitted.keys()],
					seenTokens: [...state.seenTokens],
					duplicateDelivered: state.duplicateDelivered,
				},
				null,
				2,
			)}\n`,
		);
	};

	return {
		state,
		fixtures: fix,
		scenarios,
		shutdown,
		writeRecord,
		handler: server,
		/** Listen on `host:port` (port 0 picks a free one) and resolve the handle. */
		async listen({ host = "127.0.0.1", port = 0 } = {}) {
			if (policyFixture && !["127.0.0.1", "::1", "localhost"].includes(host))
				throw new Error("canonical policy fixture must bind loopback only");
			/* Browsers talk to this server directly (the web target and both harnesses),
			 * and they reuse an idle socket on their own schedule — minutes for Chrome —
			 * while Node drops one after `keepAliveTimeout` (5 s by default). In the
			 * overlap the client writes into a socket the server just closed: a request
			 * with a body is never retried and pends, and the relay never sees it.
			 * Raised past any client's reuse so the kill stays on the client's side;
			 * `headersTimeout` must exceed `keepAliveTimeout`. */
			server.keepAliveTimeout = 65_000;
			server.headersTimeout = 66_000;
			await new Promise<void>((resolvePromise, reject) => {
				server.once("error", reject);
				server.listen(port, host, () => resolvePromise());
			});
			const address = server.address();
			const actual =
				typeof address === "object" && address !== null ? address.port : 0;
			/* The fixture's emulator allowance is scoped to the port this run ACTUALLY
			 * bound, so it is armed here — after the kernel chose, before ready is
			 * published. Without this call the branch admits nothing, which is what an
			 * unbound fixture should do. */
			policyFixture?.setBoundPort(actual);
			// The relay's OWN origin is same-origin by the contract's own rule
			// (`docs/relay/contract.md` §1.2) — "a foreign Origin is refused; a
			// same-origin Origin is allowed" — and the mock has to know it to apply
			// that rule honestly. `--port 0` picks the port here and nowhere else, so
			// this is the only place it is knowable. Without it the allowlist is empty
			// for every CLI-started relay, and the harness's own proxied page — served
			// at a loopback origin, forwarded to the relay at a different one — is
			// refused on every mutation and on `POST /login`, so the app never
			// authenticates and a relay-backed cell renders the degraded screen.
			// Loopback aliases are included because the mock binds loopback only, and
			// a foreign (non-loopback) origin still has no way in.
			const ownHosts = new Set(
				(policyFixture
					? [policyFixture.hostname]
					: [host, "127.0.0.1", "localhost"]
				).filter((candidate) => candidate !== "0.0.0.0" && candidate !== "::"),
			);
			state.allowedOrigins = [
				...(state.allowedOrigins ?? []),
				...[...ownHosts].map((own) => `http://${own}:${actual}`),
				// Native custom routes send their own Origin. The emulator reaches
				// this socket through 10.0.2.2, not localhost. Assemble the exact
				// alias AFTER the kernel chooses port 0 and BEFORE publishing ready:
				// predicting/releasing a free port before bind would race other jobs.
				...(options.allowAndroidEmulatorOrigin
					? [`http://10.0.2.2:${actual}`]
					: []),
			];
			state.servers.push({
				port: actual,
				close: (done) => server.close(done),
				// Dropping live connections is what lets `close` call back when a
				// client is sitting on a keep-alive socket; without it a shutdown can
				// wait forever on a request that will never be made again.
				connections: () => server.closeAllConnections?.(),
			});
			log(
				`mock-relay listening http://${policyFixture?.hostname ?? host}:${actual}` +
					` scenario=${state.scenario} faults=${summariseFaults(state.faults)}` +
					` fixtures=${fixturesDir}`,
			);
			return {
				host,
				port: actual,
				url: `http://${policyFixture?.hostname ?? host}:${actual}`,
			};
		},
	};
}

/* -------------------------------------------------------------------- CLI -- */

// `import.meta.main` (Node 24+), not the basename heuristic this file used to use:
// `import.meta.url.endsWith(process.argv[1]?.split("/").pop() ?? "")` is TRUE for
// ANY url when `process.argv[1]` is absent — every string ends with "" — and `node
// -e` leaves it absent. So the documented way to read the relay's password,
//
//   PW=$(node -e "import('./tools/mock-relay/relay.ts').then(m => m.DEFAULT_PASSWORD)")
//
// did print the password and then STARTED A LISTENING RELAY, keeping the event loop
// alive forever: the command substitution never completed and the capture sat on it.
// Importing a module must have no side effects; only the entry point runs the CLI.
/** The canonical pinned-core policy fixture, built only when a CI job asks for it.
 *
 * WHY IT LIVES HERE AND NOT INSIDE `if (import.meta.main)`: the construction is the
 * part worth testing, so it is exported and the CLI is a thin caller. The fixture
 * needs a bootstrapped core checkout (scripts/ci/account-routing-bootstrap.py) and
 * an owned scratch root; both come from the environment/flags, and a missing one
 * fails loudly rather than serving a policy the app would wrongly trust.
 *
 * Source identity is asserted by `createCanonicalPolicyFixture` itself (the pinned
 * CORE_HEAD + facade blob), never restated here: one pin, one place to update.
 */
export function buildAccountRoutingFixture(
	flags: Record<string, FlagValue>,
	options: { admitEmulatorHost?: boolean } = {},
): import("./account-routing.ts").CanonicalPolicyFixture {
	const coreRoot = str(flags, "account-routing-core-root");
	const python = str(flags, "account-routing-python");
	if (!coreRoot || !python)
		throw new Error(
			"--account-routing-fixture needs --account-routing-core-root and --account-routing-python",
		);
	const profile = str(flags, "account-routing-profile", "a");
	if (profile !== "a" && profile !== "b")
		throw new Error("--account-routing-profile must be a or b");
	const mode = str(
		flags,
		"account-routing-mode",
		"normal",
	) as PolicyFixtureMode;
	const scratch =
		process.env.LOCAL_OPERATOR_SCRATCHPAD ??
		(process.env.GITHUB_ACTIONS === "true"
			? process.env.RUNNER_TEMP
			: undefined);
	if (!scratch)
		throw new Error(
			"the account-routing fixture needs an owned scratch root: set LOCAL_OPERATOR_SCRATCHPAD (CI: RUNNER_TEMP)",
		);
	const fixture = createCanonicalPolicyFixture({
		python,
		coreRoot,
		privateRoot: join(scratch, `account-routing-fixture-${randomUUID()}`),
		profile,
		admitEmulatorHost: options.admitEmulatorHost === true,
	});
	fixture.controls.mode = mode;
	return fixture;
}

if (import.meta.main) {
	const { flags } = parseArgs(process.argv.slice(2));
	if (bool(flags, "help")) {
		console.log(
			[
				"usage: node tools/mock-relay/relay.ts [options]",
				"",
				"  --port <n>            listen port (default 0: the OS picks; never 4098)",
				"  --host <addr>         bind address (default 127.0.0.1)",
				"  --scenario <name>     initial scenario (default idle) — see --list",
				"  --language <tag>      the RESOLVED language the config stream serves",
				"                        (default en); `POST /__mock/scenario` can change it",
				"                        before connect; `POST /__mock/config` switches it live",
				"  --fault <name>        inject a fault; repeatable",
				"  --record <dir>        write a request/response transcript on shutdown",
				"  --fixtures <dir>      fixture corpus root (default <repo>/fixtures/relay)",
				"  --password <value>    relay password for the login form",
				"  --max-body-bytes <n>  override the gateway's 10 MiB ceiling, for 413 tests",
				"  --allow-origin <o>    also allow this Origin on mutations; repeatable. The",
				"                        relay's own origin is always allowed once listening.",
				"  --allow-android-emulator-origin  admit http://10.0.2.2 at the actual bound port",
				"                        isolated native CI only; off by default (no wildcard).",
				"  --account-routing-fixture  serve the canonical pinned-core account-routing",
				"                        policy facade. OFF by default, so every other job's",
				"                        behaviour (nightly included) is byte-identical.",
				"  --account-routing-core-root <dir>  the pinned core checkout the fixture",
				"                        adapts (required with the flag).",
				"  --account-routing-python <path>    that checkout's interpreter (required).",
				"  --account-routing-profile <a|b>    private computer profile (default a).",
				"  --account-routing-mode <name>      fixture mode (default normal).",
				"  --print-port          print the chosen port alone on stdout",
				"  --print-password      print the relay password alone on stdout and exit",
				"  --list                print every scenario and exit",
				"  --quiet               suppress the ready line",
				"",
				`faults: ${FAULT_NAMES.join(", ")}`,
			].join("\n"),
		);
		process.exit(0);
	}

	const fixturesDir = str(flags, "fixtures", defaultFixturesDir);
	if (bool(flags, "list")) {
		const scenarios = buildScenarios(loadFixtures(fixturesDir));
		for (const scenario of Object.values(scenarios)) {
			console.log(
				`${scenario.name}\n    ${scenario.description}\n    cells: ${scenario.shows.join(", ")}`,
			);
		}
		process.exit(0);
	}

	// A supported way to read the password, which is what the docs needed and did
	// not have: the only alternative anyone reached for was importing the module
	// from `node -e`, which used to start a relay and never return (see the note
	// on `import.meta.main` above). Nothing here holds the loop open: it exits.
	if (bool(flags, "print-password")) {
		process.stdout.write(`${DEFAULT_PASSWORD}\n`);
		process.exit(0);
	}

	const recordDir = str(flags, "record", undefined);
	// The canonical account-routing facade, OFF unless a job asks for it. Default
	// behaviour stays byte-identical for every existing caller (the nightly relay
	// serves no /api/settings/account-routing and must keep 404ing), so this is
	// opt-in rather than a second default: the fixture adapts a PINNED core checkout
	// in a fresh process, and a job that has not bootstrapped one cannot serve it.
	const accountRouting = bool(flags, "account-routing-fixture")
		? buildAccountRoutingFixture(flags, {
				// BOTH flags are required. The fixture flag alone serves policy to a
				// hostname-scoped caller; only a job that has also opted into the
				// emulator ORIGIN path gets the host allowance, so the two live and
				// die together and neither is silently implied by the other.
				admitEmulatorHost: bool(flags, "allow-android-emulator-origin"),
			})
		: undefined;
	const relay = createRelay({
		accountRouting,
		fixturesDir,
		scenario: str(flags, "scenario", "idle"),
		// The language the config stream serves. Default `en`: a run that does not
		// ask for a translation must capture exactly what it captured before the
		// route existed.
		language: str(flags, "language", "en"),
		faults: list(flags, "fault"),
		password: str(flags, "password", DEFAULT_PASSWORD) ?? DEFAULT_PASSWORD,
		// 0 means "no ceiling on this process", which is the bare relay's real
		// behaviour; the gateway's cap is modelled by the `413-oversize` fault.
		maxBodyBytes: num(flags, "max-body-bytes", 0),
		allowedOrigins: list(flags, "allow-origin"),
		allowAndroidEmulatorOrigin: bool(flags, "allow-android-emulator-origin"),
		quiet: bool(flags, "quiet"),
		record: recordDir ? { dir: recordDir } : false,
	});
	const handle = await relay.listen({
		host: str(flags, "host", "127.0.0.1") ?? "127.0.0.1",
		port: num(flags, "port", 0),
	});
	if (bool(flags, "print-port")) process.stdout.write(`${handle.port}\n`);

	const stop = async () => {
		await relay.shutdown();
		process.exit(0);
	};
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
}

/** Whether a scenario pinned a whole RESPONSE for a route rather than a body.
 *  The two are different claims: a recorded answer means "the relay said this",
 *  so the store must not be consulted at all. */
function isFixtureOverride(value: unknown): value is FixtureOverride {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	return (
		typeof record.status === "number" && typeof record.headers === "object"
	);
}
