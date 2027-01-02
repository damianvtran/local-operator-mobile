/**
 * One typed function per relay route the app uses.
 *
 * This module is the protocol's vocabulary: nothing above it constructs a path,
 * a query string or a method, so a route cannot be called two ways from two
 * screens. It is deliberately UI-free and navigation-free (it imports
 * `src/contracts/` and `./http` and nothing else), which is what lets the whole
 * protocol be exercised in Node — including from `scripts/relay-smoke.mjs`
 * against a real relay.
 *
 * Three conventions, applied uniformly because they are the contract's own:
 *
 * - **A limit the caller did not supply is OMITTED; one they did is clamped.**
 *   The requested page size is the relay's policy to default (`daemon.py:3834-3838`)
 *   and every captured client request leaves the parameter off when it has no
 *   opinion (`search-empty.json`, `subagent-history-unknown.json`). Sending our own
 *   copy of the default would freeze a server-side value into every request, so a
 *   later change to the relay's default would be overridden by this client rather
 *   than applied. A supplied value is still clamped to the contract's range, so a
 *   caller cannot put a value the relay would have to interpret on the wire.
 * - **Mutations send the ADR's exact bodies.** `pin` carries the desired state
 *   rather than a toggle (so a retry cannot flip it back), `seen` carries the
 *   `completion_token` the projection named, and `command` carries an op from
 *   `commandOpSchema`.
 * - **Every response is schema-validated before it is returned**, so an endpoint
 *   returns a typed payload or throws a `RelayError`. There is no path here that
 *   hands a caller `any`.
 */

import { z } from "zod";
import {
	type ChecklistChange,
	type commandOpSchema,
	locationConsentSummarySchema,
	operatorChallengeSchema,
	type Payload,
	type PromptImage,
	pairAvailabilitySchema,
	pairClaimResponseSchema,
	pairingStatusSchema,
	type pairPlatformSchema,
	pairRecordSchema,
	pairRefusalSchema,
	pairRequestStatusSchema,
	pairWithdrawResponseSchema,
	parsePayload,
	safeParseJsonPayload,
} from "../contracts";
import {
	hasVerifiedDevicePair,
	locationCapabilityHeadersSnapshot,
	onLocationVerifiedPairAvailable,
	sanitizeLocationWireHeaders,
} from "../location/device-headers";
import {
	ensureLocationIdentityWarm,
	type LocationIdentityHttp,
	refreshLocationIdentityAfterUnverified,
	setDefaultLocationIdentityHttp,
} from "../location/identity-transport";
import {
	isLocationClosedCancelError,
	locationErrorCode,
} from "../location/location-error";
import {
	isRelayError,
	malformedFrameError,
	RelayError,
	START_RECEIPT_SID,
} from "./errors";
import type { RelayHttpClient, RelayStreamResponse } from "./http";
import {
	checkInlineImages,
	type PhotoDigest,
	uploadPhotoCommand,
} from "./image-upload";
import {
	type DecodedFrame,
	SseConnection,
	type SseConnectionOptions,
} from "./sse";

/** The command bodies the app sends. Derived from the schema, so a body this
 *  module accepts is one the relay's own shape validation will accept. */
export type CommandBody = z.input<typeof commandOpSchema>;

export type OperatorChallenge = Payload<"operatorChallenge">;
export type PairingStatus = Payload<"pairingStatus">;
export type PairAvailability = Payload<"pairAvailability">;
export type PairClaimResponse = z.infer<typeof pairClaimResponseSchema>;
export type PairRecord = z.infer<typeof pairRecordSchema>;
export type PairPlatform = z.infer<typeof pairPlatformSchema>;

export interface PairFilingInput {
	request_id: string;
	spki: string;
	commit: string;
	np: string;
	name: string;
	platform: PairPlatform;
}

export interface PairFilingRefusal {
	status: number;
	code?: string;
	sameKey?: boolean;
	requestId?: string;
	retryAfterS?: number;
	message?: string;
}

export type PairFileResult =
	| { ok: true; record: PairRecord }
	| { ok: false; refusal: PairFilingRefusal };

export type PairRequestStatus = z.infer<typeof pairRequestStatusSchema>;
export type LocationConsentSummary = z.infer<
	typeof locationConsentSummarySchema
>;

export type PairWithdrawResult =
	| { ok: true; state: string }
	| { ok: false; status: number; code?: string };

/**
 * LOP `places/http_api.py` `CANCEL_REASON_MAP` allowlist: any other `reason`
 * (`fix_failed`, `unsupported_capability`, …) is refused 422 `invalid_reason` by
 * `validate_cancel_body` BEFORE `location_cancel` runs, silently leaving the
 * broker request pending until TTL. Map non-wire internal tokens to neutral
 * `"cancelled"` — never `"declined"`, which writes a denial cooldown.
 */
const WIRE_LOCATION_CANCEL_REASONS = new Set([
	"cancelled",
	"user_cancelled",
	"declined",
	"user_declined",
	"os_denied",
]);

function wireLocationCancelReason(reason?: string): string {
	if (reason !== undefined && WIRE_LOCATION_CANCEL_REASONS.has(reason)) {
		return reason;
	}
	return "cancelled";
}

function parseLocationHttpJson(result: {
	status: number;
	text: string;
}): Record<string, unknown> {
	const body = looseJsonObject(result.text);
	if (result.status < 200 || result.status >= 300) {
		const code = typeof body?.code === "string" ? body.code : undefined;
		const serverError =
			typeof body?.error === "string" ? body.error : undefined;
		throw new RelayError(
			"rejected",
			serverError ?? code ?? "location request failed",
			{
				status: result.status,
				...(code !== undefined ? { code } : {}),
				...(serverError !== undefined ? { serverError } : {}),
			},
		);
	}
	if (body === null) {
		throw malformedFrameError(
			"location custody response",
			new Error("expected JSON object"),
			result.status,
		);
	}
	return body;
}

function looseJsonObject(text: string): Record<string, unknown> | null {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

/** Validate a route's accepted JSON against its contract schema. */
function parseRouteJson<S extends z.ZodType>(
	schema: S,
	text: string,
	what: string,
	status: number,
	headerNames?: readonly string[],
): z.infer<S> {
	try {
		return schema.parse(JSON.parse(text)) as z.infer<S>;
	} catch (cause) {
		throw malformedFrameError(what, cause, status, headerNames);
	}
}

export interface HistoryPage {
	/** The id of the oldest entry the caller already holds, so the page is the
	 *  entries immediately older than it. Omitted means the tail. */
	before?: string;
	limit?: number;
	/** Viewer capability; command reconciliation does not need overlays. */
	inlineUi?: boolean;
	signal?: AbortSignal;
}

export interface SearchRequest {
	query: string;
	limit?: number;
}

/**
 * The `POST /api/sessions/{id}/transfer` body.
 *
 * EXACTLY the route's accepted keys, because the route refuses extras
 * (`parse_transfer_body`) and a misspelt key here would be a silently dropped
 * intent — `keeep: true` must not move a conversation the user asked to copy.
 * `to` is a mesh device id or `"local"`; `wait_s` is a ceiling in 0..300; and
 * `request_id` is the at-most-once key (`transfer.ts` mints it and owns the
 * re-issue rules). The per-request deadline deliberately lives OUTSIDE this
 * body (`transfer()`'s options): it is a transport concern, not a wire field
 * the relay would refuse.
 */
export interface TransferRequest {
	to: string;
	keep?: boolean;
	wait_s?: number;
	request_id?: string;
}

/** A creation key is transport identity, never an editable picker field. */
export type StartupRequest = StartSessionRequest & {
	create_request_id?: string;
	accept_starting?: true;
};
export interface StartSessionRequest {
	cwd?: string;
	provider?: string;
	model_id?: string;
	/** A birth reasoning level from the daemon's vocabulary. Sent ONLY when the
	 *  reader chose one AND the relay advertises `capabilities.session_start.effort`
	 *  (an older relay refuses it on a keyed start, drops it on an unkeyed one).
	 *  Absent means the computer's configured default. */
	effort?: string;
	/** Bind the new chat to this agent profile (local-operator #4367). Mutually
	 *  exclusive with `team` — the relay refuses both (`invalid_start_target`).
	 *  Sent ONLY when the reader chose one AND the relay advertises
	 *  `capabilities.session_start.agent`: an older relay's unkeyed start drops
	 *  the field and would start an UNBOUND chat while the pill named the agent.
	 *  The relay writes the session's `attachment.json` before the child spawns,
	 *  so the first turn already runs as the agent. Never changes the model. */
	agent?: string;
	/** Bind the new chat to this team: the session becomes the team's manager
	 *  with its brief and roster. Same exclusivity and capability rule as
	 *  `agent` (`capabilities.session_start.team`). */
	team?: string;
}

/**
 * The create body (`POST /api/projects`), as the relay's `ProjectCreate`
 * declares it: a name, and three optional keys. Dates, the estimate and
 * milestones are set afterwards — the relay's create body deliberately carries
 * none of them, so this client does not offer them at creation either.
 *
 * `undefined` means "no opinion" and the key is left off the wire; the store's
 * own defaults then apply (`status` becomes `active`).
 */
export interface CreateProjectRequest {
	name: string;
	description?: string;
	status?: string;
	tags?: string[];
}

/**
 * The milestone body (`POST /api/projects/{key}/milestones`), as the relay's
 * `MilestoneMutation` declares it. `target_date: ""` clears the date and an
 * absent key leaves it alone; `completed` is the completion toggle.
 */
export interface SetProjectMilestoneRequest {
	name: string;
	target_date?: string;
	completed?: boolean;
}

/**
 * The `audio` part for a native recording, as bytes.
 *
 * Exists because React Native's `{ uri, name, type }` descriptor is NOT
 * uploadable here: SDK 57's global `fetch` is `expo/fetch`, whose multipart
 * encoder reads a string, a `Blob`, or anything with `bytes()`, and throws
 * `Unsupported FormDataPart implementation` for the descriptor before a request
 * is sent. `stt/recorder.ts` reads the file and builds this.
 */
export interface TranscribeAudioBytesPart {
	/** The multipart part's filename. */
	name: string;
	/** The container type, from the recording's extension. */
	type: string;
	/** Read lazily — the encoder calls this once, on the upload's own turn, so
	 *  building a part never touches the file. */
	bytes: () => Promise<Uint8Array>;
}

/**
 * One audio recording for `POST /api/transcribe`.
 *
 * Three shapes, because the runtime's `FormData` and the browser's are different
 * at the file part: React Native's own `fetch` reads a `{ uri, name, type }`
 * descriptor, the web/Node targets append a `Blob` with a filename, and
 * `expo/fetch` reads `TranscribeAudioBytesPart`. `audio` is unioned so ONE
 * endpoint call serves all of them, decided at the call site by the recorder
 * (see `stt/recorder.ts`).
 *
 * `language`, `prompt` and `model` are forward-compat passthroughs (contract
 * §4.10 lists them as optional); nothing in this app sets them yet.
 */
export interface TranscribeUpload {
	audio:
		| Blob
		| { uri: string; name: string; type: string }
		| TranscribeAudioBytesPart;
	/** The multipart filename, for the Blob arm. Ignored for the other arms,
	 *  which carry their own `name`. */
	filename?: string;
	language?: string;
	prompt?: string;
	model?: string;
}

/** The raw answer from `POST /api/transcribe`, before it is read into a
 *  sentence. The endpoint returns the STATUS rather than throwing on a refusal,
 *  because every non-401 refusal has a body sentence the UI must show. */
export interface TranscribeResponse {
	status: number;
	text: string;
}

/** The statuses `POST /api/transcribe` can answer with that carry a sentence the
 *  app reads rather than a transport failure — including Voice Lock's terminal
 *  fail-closed refusals (400 duration/provider/model, 403 personal_auth_required,
 *  404 voice_profile_not_found, 409 voice_profile_recalibration_required,
 *  429 rate_limited, 503 isolation_unavailable). `401` is deliberately absent:
 *  it is the shared reload rule, and the transport's own taxonomy must raise it. */
const TRANSCRIBE_READ_STATUSES = [
	400, 402, 403, 404, 409, 413, 422, 429, 500, 502, 503,
] as const;

/** Wire format of a server-issued transcription session id (`tsess_<hex/uuid>`).
 *  Validated before interpolating into `/api/transcribe/sessions/{sessionId}*`
 *  so a malformed or hostile id can never alter the path. */
export const TRANSCRIPTION_SESSION_ID_PATTERN = /^tsess_[0-9a-fA-F-]+$/;

export function isValidTranscriptionSessionId(sessionId: string): boolean {
	return TRANSCRIPTION_SESSION_ID_PATTERN.test(sessionId);
}

function assertTranscriptionSessionId(sessionId: string): string {
	if (!isValidTranscriptionSessionId(sessionId)) {
		throw new Error(
			`Invalid transcription session id: expected ${TRANSCRIPTION_SESSION_ID_PATTERN.source}`,
		);
	}
	return sessionId;
}

/** Refusal statuses `/api/transcribe/sessions*` returns as data (including `410`
 *  `session_expired`, `500`, `501` `transcription_sessions_disabled`, and `404`
 *  for seamless fallback to single-shot `/api/transcribe`). `401` is deliberately
 *  excluded so the shared `clear-all` reload rule runs once at the transport
 *  boundary. */
const TRANSCRIBE_SESSION_READ_STATUSES = [
	400, 402, 403, 404, 409, 410, 413, 422, 429, 500, 501, 502, 503,
] as const;

/** Request body for `POST /api/transcribe/sessions`. */
export interface CreateTranscriptionSessionRequest {
	provider?: string;
	model?: string;
	language?: string;
	vad_mode?: string;
	idempotency_key?: string;
	session_id?: string;
}

/** One rotated audio chunk upload for `POST /api/transcribe/sessions/{id}/chunks`. */
export interface TranscriptionSessionChunkUpload extends TranscribeUpload {
	/** 0-based monotone chunk sequence index (`0, 1, 2, ...`). */
	chunkIndex: number;
	/** Deterministic per-chunk idempotency key (`"${takeId}-${chunkIndex}"`). */
	idempotencyKey: string;
	/** Optional Local Operator conversation session id associated with this take. */
	session_id?: string;
}

/** Multipart audio upload for `POST /api/voice-profiles/{profile_id}/samples`.
 *  Uses the exact same `audio` file-part union as `/api/transcribe` so Web,
 *  React Native, and Expo SDK 57 (`TranscribeAudioBytesPart`) share one path. */
export type VoiceProfileSampleUpload = Pick<
	TranscribeUpload,
	"audio" | "filename"
>;

/** Refusal statuses `GET /api/voice-profiles` returns as structured `{error, code}`
 *  data instead of throwing a generic transport failure. `401` is deliberately
 *  excluded so the shared reload rule runs once at the transport boundary. */
const VOICE_PROFILES_READ_STATUSES = [
	400, 403, 404, 429, 500, 502, 503,
] as const;

/** Refusal statuses `POST /api/voice-profiles/{profile_id}/samples` returns as
 *  structured `{error, code}` data so inline calibration coaching can distinguish
 *  quality reasons (`enrollment_too_short`, `enrollment_low_snr`, `enrollment_clipped`,
 *  `enrollment_multi_speaker_detected`), `sample_limit_reached`, and auth/outage
 *  states. `401` is deliberately absent to preserve the shared reload rule. */
const VOICE_PROFILE_SAMPLE_STATUSES = [
	400, 403, 404, 409, 413, 422, 429, 500, 502, 503,
] as const;

export interface VoiceProfileErrorResponse {
	status: number;
	error: string | null;
	code: string | null;
	text: string;
}

export type VoiceProfilesResult =
	| { ok: true; status: number; data: Payload<"voiceProfiles"> }
	| ({ ok: false } & VoiceProfileErrorResponse);

export type VoiceProfileSampleResult =
	| {
			ok: true;
			status: number;
			profile: Payload<"voiceProfileSample">["profile"];
	  }
	| ({ ok: false } & VoiceProfileErrorResponse);

function nonEmptyStringField(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** Pulls `{ error, code }` off a non-2xx Voice Lock route body without ever
 *  throwing on non-JSON or HTML proxy payloads. Supports both flat `{ error, code }`
 *  (the mobile relay's contract) and nested `{ detail: { code, text } }`. */
function parseVoiceProfileError(
	status: number,
	text: string,
): VoiceProfileErrorResponse {
	try {
		const parsed: unknown = JSON.parse(text);
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed)
		) {
			return { status, error: null, code: null, text };
		}
		const record = parsed as Record<string, unknown>;
		let error = nonEmptyStringField(record.error);
		let code =
			nonEmptyStringField(record.code) ??
			nonEmptyStringField(record.error_code);
		const detail = record.detail;
		if (
			typeof detail === "object" &&
			detail !== null &&
			!Array.isArray(detail)
		) {
			const detailRecord = detail as Record<string, unknown>;
			if (error === null) {
				error =
					nonEmptyStringField(detailRecord.text) ??
					nonEmptyStringField(detailRecord.error);
			}
			if (code === null) {
				code =
					nonEmptyStringField(detailRecord.code) ??
					nonEmptyStringField(detailRecord.error_code);
			}
		}
		return { status, error, code, text };
	} catch {
		return { status, error: null, code: null, text };
	}
}

/** True for a `Blob`, the one arm that wants a filename argument. A `Blob`
 *  answers `arrayBuffer`; the RN descriptor and the bytes part do not — that is
 *  the whole discrimination, and it is why this is not a `typeof` check on a
 *  class name that the runtimes spell differently. */
function isBlobPart(audio: TranscribeUpload["audio"]): audio is Blob {
	return typeof (audio as Blob).arrayBuffer === "function";
}

/** Builds the multipart body. The file part's FIELD NAME must be `audio` — the
 *  daemon's required field (contract §4.10), and the reason a wrong name is a
 *  `422 audio file is required` rather than a silent success. */
export function transcribeForm(upload: TranscribeUpload): FormData {
	const form = new FormData();
	if (isBlobPart(upload.audio)) {
		form.append("audio", upload.audio, upload.filename ?? "recording.bin");
	} else {
		/* Appended as given: the runtime's `FormData` keeps the part, and its own
		 * encoder decides how to read it. RN's `fetch` reads the `{ uri }` descriptor;
		 * `expo/fetch` reads `{ name, type, bytes() }` and cannot read a `{ uri }` one
		 * (see `TranscribeAudioBytesPart`). */
		form.append("audio", upload.audio as unknown as Blob);
	}
	if (upload.language !== undefined) form.append("language", upload.language);
	if (upload.prompt !== undefined) form.append("prompt", upload.prompt);
	if (upload.model !== undefined) form.append("model", upload.model);
	return form;
}

/** Builds the multipart body for `POST /api/transcribe/sessions/{id}/chunks`.
 *  Uses the exact same `audio` file-part union as `transcribeForm` so Web,
 *  React Native, and Expo SDK 57 (`TranscribeAudioBytesPart`) share one encoder,
 *  and tags every chunk with `chunk_index`, `idempotency_key`, and `client="mobile"`. */
export function transcribeSessionChunkForm(
	upload: TranscriptionSessionChunkUpload,
): FormData {
	if (!Number.isInteger(upload.chunkIndex) || upload.chunkIndex < 0) {
		throw new Error(
			`Invalid transcription chunk index: ${String(upload.chunkIndex)}`,
		);
	}
	const form = transcribeForm(upload);
	form.append("chunk_index", String(upload.chunkIndex));
	form.append("idempotency_key", upload.idempotencyKey);
	form.append("client", "mobile");
	if (upload.session_id !== undefined) {
		form.append("session_id", upload.session_id);
	}
	return form;
}

/** The `POST /api/push/register` body (ADR 0006 §3.1). `platform` and
 *  `environment` are the enums the core validates against (`push_devices`
 *  `PLATFORMS`/`ENVIRONMENTS`); `install_id` is the app's persisted UUID and is
 *  the device's identity — a re-register with the same id upserts the row. */
export interface RegisterDeviceRequest {
	platform: "ios" | "android";
	token: string;
	environment: "sandbox" | "production";
	app_version: string;
	install_id: string;
	/** Which session pushes this phone wants (core PR C). Sent ONLY to a daemon
	 *  whose `capabilities` advertise `push_preferences`: an older daemon
	 *  refuses unknown fields with 422 and the whole registration fails.
	 *  Omitted means everything on. See `notifications/notification-preferences.ts`. */
	preferences?: RegisterPushPreferences;
}

/** The daemon's `preferences` shape: these three booleans, plus `previews`
 *  only for a daemon that advertises `push_previews` — it refuses unknown
 *  keys, and reads an absent `previews` as true. */
export interface RegisterPushPreferences {
	enabled: boolean;
	completions: boolean;
	errors: boolean;
	previews?: boolean;
}

/**
 * What `POST /login` establishes, on both transports.
 *
 * On native and in Node the relay's own status answers this (`303` signed in,
 * `401` refused). A browser with `redirect: 'manual'` returns an opaque redirect
 * instead — `status` 0, no body — so the answer is derived from a follow-up read
 * of a gated route and `verified` says so. A caller that reports the mechanism to
 * a user (a diagnostics screen) reads `verified`; a caller that only branches on
 * `signedIn` does not have to care which transport it is on. */
export interface LoginOutcome {
	/** What the TRANSPORT reported: `303` signed in, `401` refused, `0` when it
	 *  showed no status at all (a browser's opaque redirect). It is never
	 *  synthesised — a number the relay did not send would look authoritative to
	 *  anything that logs or displays it — so read the verdict from `signedIn` and
	 *  `verified`, never from this field. */
	status: number;
	signedIn: boolean;
	/** True when the outcome came from verifying admission rather than from a
	 *  status the platform showed this client. */
	verified: boolean;
	/** The taxonomy's sentence for a refusal, when it has one — the relay's own
	 *  words, not a status number. */
	detail?: string;
}

export interface ImageBytes {
	bytes: Uint8Array;
	/** The relay's stored mime type; `null` when the response carried none. */
	mimeType: string | null;
}

/** The relay's own defaults and clamps (`daemon.py:3746-3750`, `:4254-4258`). */
export const HISTORY_LIMIT = { default: 80, min: 1, max: 200 } as const;
export const SEARCH_LIMIT = { default: 40, min: 1, max: 200 } as const;

/** The Library route's own page bound (`limit=1..200`). */
export const LIBRARY_LIMIT = { default: 24, min: 1, max: 200 } as const;

/**
 * A page size for the wire, or `undefined` to leave the parameter off.
 *
 * **A limit the caller did not supply is OMITTED, not filled in with the
 * default.** The default is the server's (`daemon.py:3834-3838`), it applies to an
 * absent parameter, and every capture in the corpus shows a client that omits it
 * when it has none to pass (`search-empty.json` is `?q=hello`,
 * `subagent-history-unknown.json` is `/history` with no query) — while the ones
 * that do pass one show it (`history-ok.json` is `?limit=5`). Sending the default
 * ourselves would put a value on the wire that the contract says the relay owns,
 * and would make this client's request differ from the captured client's for no
 * gain. A limit that IS supplied is still clamped to the documented bounds, so a
 * caller cannot send garbage the relay would have to interpret.
 */
export function wireLimit(
	value: number | undefined,
	bounds: { default: number; min: number; max: number },
): number | undefined {
	if (value === undefined || !Number.isFinite(value)) return undefined;
	return Math.min(bounds.max, Math.max(bounds.min, Math.trunc(value)));
}

function query(params: Record<string, string | number | undefined>): string {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined) continue;
		search.set(key, String(value));
	}
	const text = search.toString();
	return text.length > 0 ? `?${text}` : "";
}

/** A stream handle plus the connection driving it. Returning both means a caller
 *  never has to reach into the connection to stop it, and a diagnostic page can
 *  read the state without owning the lifecycle. */
export interface RelayStream {
	connection: SseConnection;
	/** Closes the stream and aborts the in-flight request. Idempotent. */
	stop: () => void;
}

/**
 * The relay client. One instance per active route: the base URL and the
 * credential policy are the route (see `src/connection/client-factory.ts`), so a
 * route switch builds a new client rather than reconfiguring this one.
 */

/**
 * The Library listing's filters (`GET /api/library/assets`).
 *
 * The names are the desktop route's own query keys — the relay projection keeps
 * the semantics — so an option added here must exist there first. `q` is the
 * server's search (name, description, tag names, derived name, display path and
 * source titles); the client never re-implements it.
 *
 * A limit the caller did not supply is omitted, like every other paged route in
 * this file: the relay's default is its policy, not a value this build freezes.
 */
export interface LibraryListRequest {
	q?: string;
	category?: string;
	kind?: string;
	origin_group?: string;
	tag?: string;
	tag_mode?: "all" | "any";
	highlighted?: boolean;
	organized?: boolean;
	favorite?: boolean;
	session?: string;
	sort?: string;
	order?: "asc" | "desc";
	limit?: number;
	cursor?: string;
}

/** The metadata fields the PATCH route accepts. Every field is optional because
 *  an absent key means "leave it alone" — the route is a patch, not a replace. */
export interface LibraryAssetPatch {
	name?: string;
	description?: string;
	favorite?: boolean;
	locked?: boolean;
	archived?: boolean;
}

/** The notification routes' own page bound (`limit=1..100`, default 50). */
export const NOTIFICATIONS_LIMIT = { default: 50, min: 1, max: 100 } as const;

/** The list filter's closed vocabulary (`state=unread|all|dismissed`). `unread`
 *  is the relay's default, and the phone reads it first for the same reason the
 *  badge counts it: they are the same question. */
export type NotificationState = "unread" | "all" | "dismissed";

/** One id at one revision — the token every notification write names.
 *
 *  A write that named only the id could clear an update published after the row
 *  was rendered, which is the R10 failure applied to items: the operator would
 *  lose a message they never saw. The relay answers a stale token in `skipped`
 *  and the screen reports it instead of claiming the clear. */
export interface NotificationTarget {
	id: string;
	revision: number;
}

/**
 * `PATCH /api/notifications` — the explicit acts (contract §5.2, relay §5.4).
 *
 * EXACTLY ONE target is legal, and the three shapes are the route's own: a
 * selection (`ids`), one conversation through a seq (`session_id` +
 * `through_seq`), or everything loaded (`all` + `through_seq`). The seq is what
 * makes a bulk clear token-bound: a sweep can only reach rows at or below the
 * `high_water` the rendered list carried, so a row that arrived while the screen
 * was open survives its mark-all. `all` is spelled `true` rather than a boolean
 * so a false cannot be sent as a silent no-op.
 */
export interface NotificationPatchRequest {
	op: "read" | "unread" | "dismiss" | "undismiss";
	ids?: NotificationTarget[];
	session_id?: string;
	through_seq?: number;
	all?: true;
	/** The tokens the screen OBSERVED — required by a bulk target (a by-session or
	 *  `all` write): the live route refuses one without them, and they are what
	 *  bounds the sweep to the events this client actually held. A selection
	 *  (`ids`) must NOT carry them. */
	observed?: NotificationTarget[];
}

/**
 * `POST /api/notifications/seen` — an in-view receipt's evidence (contract §6.4,
 * decisions D8).
 *
 * This is a CLAIM ABOUT THE READER, not a convenience: it says "this exact item,
 * at this exact revision, was on screen in a focused foreground app and the
 * operator touched the screen afterwards". Everything the phone cannot prove it
 * must leave out rather than approximate, because a receipt that fires on a
 * mount alone marks unread work as seen and the operator never learns it
 * existed. `input_at_ms` is the fresh interaction's own timestamp (ms, like the
 * desktop evidence), and `visible_since_ms` is when the row settled on screen.
 */
export interface NotificationSeenRequest {
	items: NotificationTarget[];
	evidence: {
		surface: "native";
		/** The conversation the receipt is scoped to, when the rows share one. */
		session_id?: string;
		/** The trusted gesture kind, from the platform's own event stream. */
		input_kind: "touch" | "press" | "scroll" | "focus";
		input_at_ms: number;
		visible_since_ms: number;
	};
}

/** Full content digest supplied by the paired notification-sound projection. */
const SOUND_SHA256_RE = /^[a-f0-9]{64}$/;

/** Deadline for `POST /api/sessions/{id}/operator/challenge`: core's
 *  `docs/mobile.md` ("Signed ask answers", step 3) says a stopped session is
 *  woken first and to allow 30 s for the call; 30 s + 15 s margin keeps the
 *  transport's 20 s default from aborting a cold wake. */
export const OPERATOR_CHALLENGE_TIMEOUT_MS = 45_000;

/** The bounded body of one relay conversation-open receipt
 * (`POST /api/interactions/receipt`). Both relay clients (browser and native)
 * send this exact shape and NEVER a `surface` key (`extra="forbid"`): the relay
 * derives the surface from the authenticated request. */
export interface OpenReceiptBody {
	stream_id: string;
	session_id: string;
	click_ms: number;
	routed_ms: number;
	parsed_ms: number;
	painted_ms: number;
}

export class RelayEndpoints {
	private readonly http: RelayHttpClient;
	private readonly standby?: RelayHttpClient;
	private readonly digestPhoto: PhotoDigest;
	private readonly locationIdentityHttp: LocationIdentityHttp;
	private readonly startedHere = new Set<string>();
	private canUpload: (sessionId: string, started: boolean) => boolean = () =>
		false;

	/** The authenticated provider owns the live list generation. Read on
	 * every request, not just when the command was originally captured. */
	bindImageUploads(allowed: (sessionId: string, started: boolean) => boolean) {
		this.canUpload = allowed;
	}

	photoUploadAvailable(sessionId: string) {
		return this.canUpload(sessionId, this.startedHere.has(sessionId));
	}

	constructor(
		http: RelayHttpClient,
		digestPhoto: PhotoDigest = (bytes) =>
			globalThis.crypto.subtle.digest("SHA-256", bytes),
		standby?: RelayHttpClient,
	) {
		this.http = http;
		this.standby = standby;
		this.digestPhoto = digestPhoto;
		// Bind custody/capabilities HTTP calls to THIS endpoints instance's
		// authenticated `http` client (right tunnel/cookie) — never a global URL.
		this.locationIdentityHttp = {
			getJson: async (routePath) =>
				parseLocationHttpJson(
					await this.http.raw({
						method: "GET",
						path: routePath,
						etag: false,
						coalesce: false,
					}),
				),
			postJson: async (routePath, body) =>
				parseLocationHttpJson(
					await this.http.raw({
						method: "POST",
						path: routePath,
						body,
					}),
				),
		};
		setDefaultLocationIdentityHttp(this.locationIdentityHttp);
		// Warm `X-Lop-Device` + `X-Lop-Device-Key` pair + `location_sensor_v1` as
		// soon as a relay client exists so cold-start session SSE connects can
		// advertise a verified phone sensor (M1). Errors resolve pair-less, never throw.
		void ensureLocationIdentityWarm(this.locationIdentityHttp);
	}

	/** Merges warmed pair-only location headers with caller headers; fresh
	 *  custody snapshot pair always wins over a stale caller pair. */
	private async locationWireHeaders(
		explicitHeaders?: Record<string, string>,
	): Promise<Record<string, string>> {
		await ensureLocationIdentityWarm(this.locationIdentityHttp);
		return sanitizeLocationWireHeaders({
			...(explicitHeaders ?? {}),
			...locationCapabilityHeadersSnapshot(),
		});
	}

	/**
	 * Runs one location HTTP operation with warmed pair-only headers. On a 403
	 * `device_identity_unverified` (e.g. key rotated by push registration or
	 * another surface), re-enrolls ONCE under the shared serialized lock and
	 * retries the request ONCE at most — never an infinite retry loop.
	 */
	private async withLocationIdentity<T>(
		explicitHeaders: Record<string, string> | undefined,
		run: (headers: Record<string, string>) => Promise<T>,
	): Promise<T> {
		const firstHeaders = await this.locationWireHeaders(explicitHeaders);
		try {
			return await run(firstHeaders);
		} catch (failure) {
			if (
				isRelayError(failure) &&
				failure.status === 403 &&
				locationErrorCode(failure) === "device_identity_unverified"
			) {
				await refreshLocationIdentityAfterUnverified(this.locationIdentityHttp);
				const retryHeaders = sanitizeLocationWireHeaders({
					...(explicitHeaders ?? {}),
					...locationCapabilityHeadersSnapshot(),
				});
				return await run(retryHeaders);
			}
			throw failure;
		}
	}

	/** The selected computer's canonical non-security setting projection.
	 * No arbitrary key/path or local policy enum is accepted by this client. */
	async accountRouting(): Promise<Payload<"accountRouting">> {
		return this.http.json("accountRouting", {
			method: "GET",
			path: "/api/settings/account-routing",
		});
	}

	async setAccountRouting(value: string): Promise<Payload<"accountRouting">> {
		return this.http.json("accountRouting", {
			method: "PATCH",
			path: "/api/settings/account-routing",
			body: { value },
		});
	}

	/* ------------------------------------------------------------ Radient Guard
	 * The phone reaches Guard ONLY through the relay's `/api/guard*` twin of the
	 * desktop plane (`/v1/desktop/guard`); no function here, or anywhere in the
	 * app, names a `/v1/guard/*` path — that is Radient's server, spoken to by the
	 * HOST alone, with the host's install key. The phone sends the member's
	 * answer to the host over this paired channel and the host decides, signs and
	 * sends. There is deliberately NO "grant" method: `answerGuardConsent` carries
	 * the digests the host re-checks, and the host refuses anything it did not
	 * queue. See `docs/guard.md`. */

	/** Local facts only on the host: zero network, for every account. */
	async guardStatus(): Promise<Payload<"guardStatus">> {
		return this.http.json("guardStatus", { method: "GET", path: "/api/guard" });
	}

	/** The non-Team card's trial length (the host's one network read, and it is
	 *  the team-trial eligibility, never a Guard route). */
	async guardNonTeamCard(): Promise<Payload<"guardNonTeamCard">> {
		return this.http.json("guardNonTeamCard", {
			method: "GET",
			path: "/api/guard/non-team-card",
		});
	}

	async guardRevoke(tenant: string): Promise<Payload<"guardRevoke">> {
		return this.http.json("guardRevoke", {
			method: "POST",
			path: `/api/guard/orgs/${encodeURIComponent(tenant)}/revoke`,
		});
	}

	async guardShareAgain(tenant: string): Promise<Payload<"guardShareAgain">> {
		return this.http.json("guardShareAgain", {
			method: "POST",
			path: `/api/guard/orgs/${encodeURIComponent(tenant)}/share-again`,
		});
	}

	/** The queued consent card, as the host would sign it. */
	async guardConsentCard(
		approvalId: string,
	): Promise<Payload<"guardConsentCard">> {
		return this.http.json("guardConsentCard", {
			method: "GET",
			path: `/api/guard/consents/${encodeURIComponent(approvalId)}`,
		});
	}

	/** "Share" / "Share the new items": the member's yes, relayed. The body is
	 *  the two digests the card was drawn from and NOTHING else — no scope, no
	 *  tenant, no signature — so it cannot narrow, widen or forge what the host
	 *  queued (RFC §5.2.2). The host signs; the phone cannot. */
	async acceptGuardConsent(
		approvalId: string,
		digests: { request_digest: string; disclosure_digest: string },
	): Promise<Payload<"guardConsentAnswer">> {
		return this.http.json("guardConsentAnswer", {
			method: "POST",
			path: `/api/guard/consents/${encodeURIComponent(approvalId)}/accept`,
			body: {
				request_digest: digests.request_digest,
				disclosure_digest: digests.disclosure_digest,
			},
		});
	}

	/** "Don't share" / "Keep current": the safe direction, no digests. */
	async declineGuardConsent(
		approvalId: string,
	): Promise<Payload<"guardConsentAnswer">> {
		return this.http.json("guardConsentAnswer", {
			method: "POST",
			path: `/api/guard/consents/${encodeURIComponent(approvalId)}/decline`,
		});
	}

	/** The reachability probe. Public, no cookie, and `dist: false` is not a
	 *  health problem — the native client never needs the web bundle. */
	async healthz(): Promise<Payload<"healthz">> {
		return this.http.json("healthz", { method: "GET", path: "/healthz" });
	}

	/**
	 * The session list. The phone's home screen reads the SSE form of the same
	 * payload; this exists for the cold-start render and for diagnostics.
	 *
	 * `includePeers` appends the sessions OTHER devices hold — the relay's
	 * federated rows (`docs/mobile.md` §"The peers' rows"). It is asked for on
	 * BOTH list transports or not at all: a repaint that drops the flag drops
	 * the remote rows (`connection-provider` is the one caller, and it passes
	 * the flag to the GET and to `sessionsStream` together). Omitted — the
	 * default — the request is byte-identical to what every older build asked
	 * for, which is why it is `undefined` rather than `false`.
	 */
	async sessions(
		options: { includePeers?: boolean; signal?: AbortSignal } = {},
	): Promise<Payload<"sessionListFrame">> {
		return this.http.json("sessionListFrame", {
			method: "GET",
			path: `/api/sessions${query({
				include_peers: options.includePeers ? "true" : undefined,
			})}`,
			// The background push refresh (`state/warm-sync.ts` `attention`) must
			// be able to cut this read at the task's 25 s budget.
			signal: options.signal,
		});
	}

	/**
	 * `POST /api/sessions/{id}/transfer` — move (or copy) one conversation.
	 *
	 * THE BODY'S `request_id` IS THE AT-MOST-ONCE KEY, and the caller owns it:
	 * one id per move INTENT, reused on every re-issue, or a retry can run a
	 * second move for one user action. `features/sessions/transfer.ts` is the
	 * only caller that mints one and states the re-issue rules.
	 *
	 * A receipt answers a `2xx`; every refusal — `409` refused, `503`
	/**
	 * `POST /api/sessions/{id}/transfer` — move (or copy) one conversation.
	 *
	 * THE BODY'S `request_id` IS THE AT-MOST-ONCE KEY, and the caller owns it:
	 * one id per move INTENT, reused on every re-issue, or a retry can run a
	 * second move for one user action. `features/sessions/transfer.ts` is the
	 * only caller that mints one and states the re-issue rules.
	 *
	 * A receipt answers a `2xx`; every refusal — `409` refused, `503`
	 * unconfirmed, `422`/`507` — arrives as the plane's `{error, code}` body and
	 * is classified by the error taxonomy, which is what carries the STATUS the
	 * move surface branches on. `options.timeoutMs` is the caller's per-request
	 * deadline override: the first attempt keeps the transport default on
	 * purpose, and only the user-asked CLAIM extends it (`transfer.ts` states
	 * why) — so the deadline lives here, beside the route, not in the wire body
	 * the relay validates.
	 */
	async transfer(
		sessionId: string,
		request: TransferRequest,
		options: { timeoutMs?: number } = {},
	): Promise<Payload<"transferReceipt">> {
		return this.http.json("transferReceipt", {
			method: "POST",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/transfer`,
			body: request,
			timeoutMs: options.timeoutMs,
		});
	}

	/** Every outstanding/recent queued ask, across conversations (design §4).
	 *  Index-backed: an ask outlives the runtime that queued it, so this answers
	 *  with no session open — which is why the asks sheet reads this route rather
	 *  than stitching per-session frames together, whose rows would be missing the
	 *  `session_id`/`cwd` a foreign ask's row needs. `signal` bounds the read: the
	 *  sheet treats a hung read as itself the failure (`READ_TIMEOUT_MS`). */
	async asks(signal?: AbortSignal): Promise<Payload<"asks">> {
		return this.http.json("asks", {
			method: "GET",
			path: "/api/asks",
			signal,
		});
	}

	/**
	 * The inbox (`GET /api/notifications`, notifications contract §5.4).
	 *
	 * ONE read for the whole screen: `waiting` (the open asks, unpaged and pinned)
	 * and `items` (the updates) arrive together with the badge's own counts, so the
	 * badge and the list cannot disagree about the same moment. `state` selects the
	 * pile (`unread` — the relay's default — or `all`, which is where a row the
	 * operator has already read stays readable); `cursor` is opaque and only the
	 * relay can mint one.
	 *
	 * A limit the caller did not supply is omitted, like every other paged route
	 * here: the page size is the relay's policy to default.
	 */
	async notifications(
		options?: {
			state?: NotificationState;
			cursor?: string;
			limit?: number;
			/** One conversation's rows only (the relay's 12-hex session id). */
			session_id?: string;
			/** The boundary a multi-page walk freezes: rows stamped after it are
			 *  not served, and the answer's `high_water` is capped to it. */
			through_seq?: number;
		},
		signal?: AbortSignal,
	): Promise<Payload<"notifications">> {
		return this.http.json("notifications", {
			method: "GET",
			path: `/api/notifications${query({
				state: options?.state,
				cursor: options?.cursor,
				limit: wireLimit(options?.limit, NOTIFICATIONS_LIMIT),
				session_id: options?.session_id,
				through_seq: options?.through_seq,
			})}`,
			signal,
		});
	}

	/**
	 * One item's detail (`GET /api/notifications/{id}`): the revision history, the
	 * source conversation, the anchor's excerpt and that conversation's asks.
	 *
	 * The id is escaped because an ask row's id is `ask:<session>:<ask_id>` — a
	 * composite the relay builds, not a token this client may assume is URL-safe.
	 * An id the relay cannot resolve is its own `404`, whose sentence the screen
	 * shows instead of re-wording a vanished item.
	 */
	async notification(
		id: string,
		signal?: AbortSignal,
	): Promise<Payload<"notificationDetail">> {
		return this.http.json("notificationDetail", {
			method: "GET",
			path: `/api/notifications/${encodeURIComponent(id)}`,
			signal,
		});
	}

	/**
	 * The explicit acts: read/unread, dismiss/undismiss (`PATCH /api/notifications`).
	 *
	 * The body carries revision tokens, never bare ids for a token-bound act, and
	 * the answer reports what MOVED — `changed` and `skipped` — because a screen
	 * that assumed its whole selection landed would report a write the relay
	 * refused (a row that moved under the gesture, an open ask that cannot be
	 * dismissed at all).
	 */
	async patchNotifications(
		body: NotificationPatchRequest,
		signal?: AbortSignal,
	): Promise<Payload<"notificationWrite">> {
		return this.http.json("notificationWrite", {
			method: "PATCH",
			path: "/api/notifications",
			body,
			signal,
		});
	}

	/**
	 * The in-view receipt (`POST /api/notifications/seen`, contract §6.4 / D8).
	 *
	 * Deliberately a separate route from `patchNotifications`: this one asserts the
	 * reader SAW the rows, which is a claim the server re-checks against each row's
	 * current revision and the evidence's freshness. A read that is not evidenced
	 * stays explicit (`patchNotifications` with `op: "read"`), and no automatic
	 * path ever sends a session-wide receipt.
	 */
	async markNotificationsSeen(
		body: NotificationSeenRequest,
		signal?: AbortSignal,
	): Promise<Payload<"notificationWrite">> {
		return this.http.json("notificationWrite", {
			method: "POST",
			path: "/api/notifications/seen",
			body,
			signal,
		});
	}

	/**
	 * Every conversation on this machine carrying wakes and monitors, in one
	 * answer (`GET /api/schedules`; the Schedules screen's one read).
	 *
	 * Index-backed like `asks` and for the same reason: a schedule outlives the
	 * runtime it was armed from, so this answers with nothing running. The two
	 * families share the route because they share every surface they are drawn
	 * on, so the screen makes ONE call. `signal` bounds the read — a hung read is
	 * itself a failure the screen must show rather than a blank list
	 * (`READ_TIMEOUT_MS`).
	 */
	async schedules(signal?: AbortSignal): Promise<Payload<"schedules">> {
		return this.http.json("schedules", {
			method: "GET",
			path: "/api/schedules",
			signal,
		});
	}

	/** Past conversations. **Cannot be paged**: the route takes no `limit`, and a
	 *  client must not promise "load more" (`contract.md` §3.3). */
	async pastSessions(): Promise<Payload<"pastSessions">> {
		return this.http.json("pastSessions", {
			method: "GET",
			path: "/api/sessions/past",
		});
	}

	/**
	 * `GET /api/tags` — the shared tag catalogue, READ-ONLY on the phone
	 * (`local-operator` PR #2625, v0.82.3).
	 *
	 * There is deliberately no `PUT /api/tags`: category identity (create/rename)
	 * lives in the desktop and agent surfaces, and a second implementation here is
	 * how two surfaces start disagreeing. `order` is the registry's own order and
	 * `conversations` its count of distinct existing session directories — neither
	 * is recomputed on this side.
	 */
	async tags(): Promise<Payload<"tags">> {
		return this.http.json("tags", { method: "GET", path: "/api/tags" });
	}

	/** The projects listing (`GET /api/projects`), in the relay's own board order —
	 *  the sections are the relay's `STATUS_RANK`, not a client sort.
	 *
	 *  A refusal carries the relay's own sentence (`RelayError.displayableMessage`)
	 *  — the 5xx arm of this route is `503 project_store_busy`, retryable rather
	 *  than malformed — so a screen shows that sentence instead of re-wording it. */
	async projects(signal?: AbortSignal): Promise<Payload<"projects">> {
		return this.http.json("projects", {
			method: "GET",
			path: "/api/projects",
			signal,
		});
	}

	/** One project's composed detail (`GET /api/projects/{key}`), with the linked
	 *  sessions the relay resolved for it.
	 *
	 *  `key` is the relay's own addressing rule — an exact id first, then a
	 *  case-insensitive name — so a caller may pass either and must encode it: a
	 *  name is grammar-limited but not URL-safe. An unknown key is the relay's
	 *  `404 project_not_found`, whose body sentence names up to two prefix-matched
	 *  near-misses; that sentence is what a screen shows. */
	async project(
		key: string,
		signal?: AbortSignal,
	): Promise<Payload<"projectDetail">> {
		return this.http.json("projectDetail", {
			method: "GET",
			path: `/api/projects/${encodeURIComponent(key)}`,
			signal,
		});
	}

	/**
	 * Creates one project (`POST /api/projects`) from the create body's four keys.
	 *
	 *  The body is the relay's `ProjectCreate` vocabulary and nothing else: an
	 *  unknown key is a `422 project_invalid` (`"unknown field(s): …"`, measured
	 *  against an isolated daemon), so this method sends only what the route
	 *  declares — a body invented here would be refused by the store rather than
	 *  by a schema. `status` and `tags` are omitted when the caller has no opinion,
	 *  which is the relay's own default arm (`status` defaults to `active`).
	 *
	 *  A taken name (case-insensitive) is the relay's `409 project_name_exists`,
	 *  and a name or tag the store's grammar refuses is a `422 project_invalid`;
	 *  both sentences are the relay's and a caller renders them verbatim.
	 */
	async createProject(
		request: CreateProjectRequest,
	): Promise<Payload<"projectWrite">> {
		return this.http.json("projectWrite", {
			method: "POST",
			path: "/api/projects",
			body: {
				name: request.name,
				...(request.description !== undefined
					? { description: request.description }
					: {}),
				...(request.status !== undefined ? { status: request.status } : {}),
				...(request.tags !== undefined ? { tags: request.tags } : {}),
			},
		});
	}

	/**
	 * Deletes one project (`DELETE /api/projects/{key}`).
	 *
	 *  `confirm` must repeat the row's NAME — the relay compares it to `name`,
	 *  case-insensitively, and refuses anything else as `422
	 *  project_confirm_mismatch` (an ID is a mismatch: the route says so in its own
	 *  sentence). `key` may be either the id or the name, which is the route's own
	 *  addressing rule. This call is the one that actually destroys the row, so the
	 *  caller owns the confirmation that precedes it.
	 */
	async deleteProject(
		key: string,
		confirm: string,
	): Promise<Payload<"projectDelete">> {
		return this.http.json("projectDelete", {
			method: "DELETE",
			path: `/api/projects/${encodeURIComponent(key)}`,
			body: { confirm },
		});
	}

	/**
	 * Adds or updates ONE milestone (`POST /api/projects/{key}/milestones`).
	 *
	 *  Add-or-update is keyed by `name`, case-insensitively — the route is not a
	 *  "create" — so the same call both adds a milestone and edits the two fields
	 *  the phone owns. The tri-state is the relay's and is carried here rather than
	 *  guessed: a key that is ABSENT is left untouched, `target_date: ""` CLEARS
	 *  the date, and `completed: true`/`false` stamps today / clears it.
	 */
	async setProjectMilestone(
		key: string,
		request: SetProjectMilestoneRequest,
	): Promise<Payload<"projectMilestone">> {
		return this.http.json("projectMilestone", {
			method: "POST",
			path: `/api/projects/${encodeURIComponent(key)}/milestones`,
			body: {
				name: request.name,
				...(request.target_date !== undefined
					? { target_date: request.target_date }
					: {}),
				...(request.completed !== undefined
					? { completed: request.completed }
					: {}),
			},
		});
	}

	/**
	 * Removes ONE milestone by name (`DELETE /api/projects/{key}/milestones/{name}`).
	 *
	 *  THE NAME TRAVELS IN THE PATH, and that is the whole reason the phone carries
	 *  a slash guard: the route's `{name:str}` is `[^/]+` upstream, so a milestone
	 *  named `ship/v2` is CREATABLE (the add route carries its name in the body)
	 *  and unremovable — a percent-encoded `%2F` does not reach the route and the
	 *  relay answers a bare `404 Not Found` with no JSON body at all (measured
	 *  against an isolated daemon, both `ship/v3` and `ship%2Fv3`). Encoding is
	 *  still applied here, because it is right for every name that can be removed.
	 */
	async removeProjectMilestone(
		key: string,
		name: string,
	): Promise<Payload<"projectMilestone">> {
		return this.http.json("projectMilestone", {
			method: "DELETE",
			path: `/api/projects/${encodeURIComponent(key)}/milestones/${encodeURIComponent(name)}`,
		});
	}

	/** Full-text search over past conversations. `query` is echoed by the relay so
	 *  a late answer can be matched to its request. */

	/* ------------------------------------------------------------------ library */

	/** The Library listing (`GET /api/library/assets`), one cursor page at a time.
	 *
	 *  `cursor_reset` is a fact the caller must honour: the relay mints cursors
	 *  against a catalog revision, and a scan that moved restarts the walk at the
	 *  top rather than skipping rows. `applyLibraryPage` in the feature layer is
	 *  the one reader of that rule.
	 *
	 *  A refusal is the relay's own sentence (the route answers `{error}`), so the
	 *  screen shows it verbatim rather than inventing a second wording. */
	async libraryList(
		request: LibraryListRequest = {},
		signal?: AbortSignal,
	): Promise<Payload<"libraryList">> {
		return this.http.json("libraryList", {
			method: "GET",
			path: `/api/library/assets${query({
				q: request.q,
				category: request.category,
				kind: request.kind,
				origin_group: request.origin_group,
				tag: request.tag,
				tag_mode: request.tag_mode,
				highlighted:
					request.highlighted === undefined
						? undefined
						: request.highlighted
							? "1"
							: "0",
				organized:
					request.organized === undefined
						? undefined
						: request.organized
							? "1"
							: "0",
				favorite:
					request.favorite === undefined
						? undefined
						: request.favorite
							? "1"
							: "0",
				session: request.session,
				sort: request.sort,
				order: request.order,
				limit: wireLimit(request.limit, LIBRARY_LIMIT),
				cursor: request.cursor,
			})}`,
			signal,
		});
	}

	/** One asset, by its opaque `la_…` id. Never a path: the id is the only
	 *  addressing this client may use, which is what keeps `ref.path` off a phone. */
	async libraryAsset(
		assetId: string,
		signal?: AbortSignal,
	): Promise<Payload<"libraryAsset">> {
		return this.http.json("libraryAsset", {
			method: "GET",
			path: `/api/library/assets/${encodeURIComponent(assetId)}`,
			signal,
		});
	}

	/** The metadata PATCH. The answer is the row the relay READ BACK — not the
	 *  patch echoed — so a screen can replace its copy instead of re-fetching. */
	async patchLibraryAsset(
		assetId: string,
		patch: LibraryAssetPatch,
	): Promise<Payload<"libraryAsset">> {
		return this.http.json("libraryAsset", {
			method: "PATCH",
			path: `/api/library/assets/${encodeURIComponent(assetId)}`,
			body: {
				...(patch.name !== undefined ? { name: patch.name } : {}),
				...(patch.description !== undefined
					? { description: patch.description }
					: {}),
				...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
				...(patch.locked !== undefined ? { locked: patch.locked } : {}),
				...(patch.archived !== undefined ? { archived: patch.archived } : {}),
			},
		});
	}

	/** Replaces an asset's whole tag assignment (`PUT`, not a delta): the caller
	 *  sends the set it wants, which makes a retry idempotent. At most 12 tags;
	 *  `primary` must be one of them when present. */
	async setLibraryAssetTags(
		assetId: string,
		tagIds: string[],
		primary?: string,
	): Promise<Payload<"libraryAsset">> {
		return this.http.json("libraryAsset", {
			method: "PUT",
			path: `/api/library/assets/${encodeURIComponent(assetId)}/tags`,
			body: {
				tags: tagIds,
				...(primary !== undefined ? { primary } : {}),
			},
		});
	}

	/** The Library's own tag vocabulary, with the asset count each tag carries.
	 *  Separate from conversation tags by design (the contract's §2.4). */
	async libraryTags(signal?: AbortSignal): Promise<Payload<"libraryTags">> {
		return this.http.json("libraryTags", {
			method: "GET",
			path: "/api/library/tags",
			signal,
		});
	}

	async createLibraryTag(
		name: string,
		category?: string,
	): Promise<Payload<"libraryTag">> {
		return this.http.json("libraryTag", {
			method: "POST",
			path: "/api/library/tags",
			body: { name, ...(category !== undefined ? { category } : {}) },
		});
	}

	async renameLibraryTag(
		tagId: string,
		patch: { name?: string; category?: string },
	): Promise<Payload<"libraryTag">> {
		return this.http.json("libraryTag", {
			method: "PATCH",
			path: `/api/library/tags/${encodeURIComponent(tagId)}`,
			body: {
				...(patch.name !== undefined ? { name: patch.name } : {}),
				...(patch.category !== undefined ? { category: patch.category } : {}),
			},
		});
	}

	/** Merges one tag into another. The answer is the SURVIVING tag row — the
	 *  desktop route's own shape — so a caller re-reads the catalogue when it
	 *  needs the moved counts rather than reading them off this answer. */
	async mergeLibraryTag(
		tagId: string,
		into: string,
	): Promise<Payload<"libraryTag">> {
		return this.http.json("libraryTag", {
			method: "POST",
			path: `/api/library/tags/${encodeURIComponent(tagId)}/merge`,
			body: { into },
		});
	}

	/** Records the session created/resumed for this asset (`PUT .../chat`). The
	 *  caller owns the real session creation; this route only keeps the link. */
	async linkLibraryChat(
		assetId: string,
		sessionId: string,
	): Promise<Payload<"libraryChat">> {
		return this.http.json("libraryChat", {
			method: "PUT",
			path: `/api/library/assets/${encodeURIComponent(assetId)}/chat`,
			body: { session_id: sessionId },
		});
	}

	async unlinkLibraryChat(assetId: string): Promise<Payload<"libraryChat">> {
		return this.http.json("libraryChat", {
			method: "DELETE",
			path: `/api/library/assets/${encodeURIComponent(assetId)}/chat`,
		});
	}

	/** The asset's bytes. Always resolved from the opaque id; the relay re-checks
	 *  a path asset against its denylist and the indexed set on every read. */
	async libraryContent(
		assetId: string,
		timeoutMs?: number,
	): Promise<{ status: number; mimeType: string | null; bytes: Uint8Array }> {
		return this.http.bytes({
			method: "GET",
			path: `/api/library/assets/${encodeURIComponent(assetId)}/content`,
			timeoutMs,
		});
	}

	/** A best-effort, image-only thumbnail (`?w=`, relay-capped at 480). A kind
	 *  with no thumbnail answers the route's own refusal; the grid draws its kind
	 *  icon in that case rather than retrying. */
	async libraryThumbnail(
		assetId: string,
		width = 480,
	): Promise<{ status: number; mimeType: string | null; bytes: Uint8Array }> {
		return this.http.bytes({
			method: "GET",
			path: `/api/library/assets/${encodeURIComponent(assetId)}/thumbnail${query(
				{
					w: Math.min(480, Math.max(1, Math.trunc(width))),
				},
			)}`,
		});
	}

	async searchSessions(
		request: SearchRequest,
	): Promise<Payload<"searchSessions">> {
		return this.http.json("searchSessions", {
			method: "GET",
			path: `/api/sessions/search${query({ q: request.query, limit: wireLimit(request.limit, SEARCH_LIMIT) })}`,
		});
	}

	/** One page of a session's transcript, older than `before`. */
	async history(
		sessionId: string,
		page: HistoryPage = {},
	): Promise<Payload<"history">> {
		return this.http.json("history", {
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/history${query({
				before: page.before,
				limit: wireLimit(page.limit, HISTORY_LIMIT),
				inline_ui: page.inlineUi ? 1 : undefined,
				inline_ui_image_grid: page.inlineUi ? 1 : undefined,
			})}`,
			signal: page.signal,
		});
	}

	/**
	 * One conversation's checkpoint manifest — the transcript rail's ticks
	 * (`GET /api/sessions/{id}/checkpoints`; local-operator `ae6c9eb6`).
	 *
	 * Derived from the JOURNAL, so it covers every turn of the conversation,
	 * loaded or not — the whole reason the rail reads this rather than folding
	 * the frames the phone happens to hold (its projection is a bounded tail
	 * window). One request per conversation; the caller polls while
	 * `index.state === "building"` (a cold cache's first answer IS `building`).
	 * `signal` bounds the read — a hung read is itself a failure the rail must
	 * degrade through, never a hang.
	 */
	async checkpoints(
		sessionId: string,
		signal?: AbortSignal,
	): Promise<Payload<"checkpoints">> {
		return this.http.json("checkpoints", {
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`,
			signal,
		});
	}

	/**
	 * An image block's bytes.
	 *
	 * Requires a LIVE generation (`daemon.py:3782-3784`): a previous conversation's
	 * attachment answers `404 no such image`, so the caller must degrade a previous
	 * transcript's images to a placeholder rather than showing a broken image.
	 */
	async image(
		sessionId: string,
		entryId: string,
		index: number,
	): Promise<ImageBytes> {
		const result = await this.http.bytes({
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/image${query({ entry: entryId, i: index })}`,
		});
		return { bytes: result.bytes, mimeType: result.mimeType };
	}

	/**
	 * Bytes for one `image_grid` tile, resolved by the relay against its own
	 * allowed roots from the `src` string in `path`. Fetched through the same
	 * authenticated client as every other read — `expo-image` only ever opens
	 * the local file or Blob URL derived from these bytes, never a relay URL.
	 */
	async inlineImage(sessionId: string, src: string): Promise<ImageBytes> {
		const result = await this.http.bytes({
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/inline-image${query({ path: src })}`,
		});
		return { bytes: result.bytes, mimeType: result.mimeType };
	}

	/**
	 * A video artifact's bytes — the video sibling of `image()`, on the route
	 * the video phase names for the phone (`GET /api/sessions/{id}/attachment`
	 * with the shared entry id, the video-block index and `kind=video`;
	 * surfaces design §3.2: "a digest-keyed attachment route generalizing
	 * `api_session_image`").
	 *
	 * The relay lane that serves this route is the producer side of the video
	 * phase and may not be deployed yet: an unmounted route answers the edge's
	 * `404`, which `isRelayMissing` refuses to read as "the bytes are gone"
	 * unless it is the RELAY's own 404 — the same classification the image
	 * route's caller applies, so an unreachable host is never painted as a
	 * missing artifact.
	 */
	/** Retained DocumentContent bytes, local or remote. The owner binds entry and
	 * sparse index; a filename is display metadata, never a requested path. */
	async file(
		sessionId: string,
		entryId: string,
		index: number,
	): Promise<ImageBytes> {
		const result = await this.http.bytes({
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/attachment${query({ kind: "file", entry: entryId, i: index })}`,
		});
		return { bytes: result.bytes, mimeType: result.mimeType };
	}

	async video(
		sessionId: string,
		entryId: string,
		index: number,
	): Promise<ImageBytes> {
		const result = await this.http.bytes({
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/attachment${query({
				entry: entryId,
				i: index,
				kind: "video",
			})}`,
		});
		return { bytes: result.bytes, mimeType: result.mimeType };
	}

	/**
	 * One turn-supplement component's assembled document, as `{html}` (memo §2.7).
	 *
	 * The bytes are JSON, never a navigable document: no host may navigate a
	 * browsing context to this route, so the frame host fetches the document and
	 * mounts it in a sandboxed frame (round-1 security S-R6).
	 */
	async supplementDocument(
		sessionId: string,
		digest: string,
	): Promise<Payload<"supplementDocument">> {
		return this.http.json("supplementDocument", {
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/supplements/${encodeURIComponent(digest)}/document`,
		});
	}

	/**
	 * The admitted bodies behind one inbound Team Bridge card (local-operator
	 * #4238, design §4), keyed by the transcript ROW the phone already reads —
	 * never by a message id, so this cannot probe arbitrary messages.
	 *
	 * Only call it when the relay advertises `features.team_bridge_card_body`
	 * (`bridgeCardBodyServed`): an older relay has no route. The answer is
	 * `private, no-store` and the caller must not cache it either, so a revoked
	 * or deleted message disappears on the next read.
	 */
	async bridgeCardBody(
		sessionId: string,
		entryId: string,
	): Promise<Payload<"bridgeCardBody">> {
		return this.http.json("bridgeCardBody", {
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/bridge-cards/${encodeURIComponent(entryId)}/body`,
		});
	}

	/**
	 * One recorded file callout's bytes, addressed by the ROW's own index (§2.7).
	 *
	 * There is deliberately no path parameter: the only addressable file is the
	 * one the row recorded, so these bytes render in-app (a text preview or an
	 * image) and nothing ever navigates a browsing context to this route. The
	 * route re-applies the sensitive-path denylist and a size cap and refuses
	 * with sentences, so a caller should render its refusal like any other.
	 */
	async supplementFile(
		sessionId: string,
		job: string,
		index: number,
	): Promise<ImageBytes> {
		const result = await this.http.bytes({
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/supplements/${encodeURIComponent(job)}/file${query({ i: index })}`,
		});
		return { bytes: result.bytes, mimeType: result.mimeType };
	}

	/**
	 * One supplement sound's bytes, keyed by the row's own `sounds[].attachment`
	 * digest — the relay web's `soundUrl` route (`GET /api/sessions/{id}/sound
	 * ?digest=`). A separate route from `attachment` on purpose: a turn's sound
	 * (generated, or a file the turn wrote) has no message block to index, so
	 * `(entry, kind, i)` cannot address it. Fetched as bytes through the same
	 * authenticated client as every other read, because the player cannot carry
	 * this client's cookie on a bare URL.
	 */
	async supplementSound(
		sessionId: string,
		digest: string,
		signal?: AbortSignal,
	): Promise<ImageBytes> {
		const result = await this.http.bytes({
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/sound${query({ digest })}`,
			signal,
		});
		return { bytes: result.bytes, mimeType: result.mimeType };
	}

	/** A subagent's full cached detail, including the transcript and todos the
	 *  aggregate roster strips. */
	async agentDetail(
		sessionId: string,
		jobId: string,
	): Promise<Payload<"subagentDetail">> {
		return this.http.json("subagentDetail", {
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(jobId)}`,
		});
	}

	/**
	 * An agent's profile picture bytes (`GET /v1/agents/{id}/avatar?v=<sha>`).
	 *
	 * The path is the agent-profile-picture contract's own, served by the relay
	 * behind the same authentication as every `/api` route. `v` is the digest the
	 * session row named (`avatar_sha256`): the route ignores it for lookup, but
	 * it makes the URL content-addressed, so any cache between here and the
	 * relay can never hand back the PREVIOUS picture under the same address.
	 * A relay without the route, or an agent whose picture was removed, answers
	 * 404 — the caller reads the relay's own 404 as "draw the glyph".
	 *
	 * `size` (64/128/256) asks for the relay's downscaled square variant instead
	 * of the 512 px original. Send it ONLY when the relay advertises
	 * `features.agent_avatar_sizes` (`avatarSizesServed`): the caller picks it
	 * with `avatarVariant` from the rendered dp x `PixelRatio`, so the picture is
	 * sharp without shipping ~10x the bytes over the tunnel. Omitted, the request
	 * is byte-for-byte the one an older relay already understands.
	 */
	async agentAvatar(
		agentId: string,
		sha256: string,
		size?: number,
	): Promise<ImageBytes> {
		const result = await this.http.bytes({
			method: "GET",
			path: `/v1/agents/${encodeURIComponent(agentId)}/avatar${query({ v: sha256, size })}`,
		});
		return { bytes: result.bytes, mimeType: result.mimeType };
	}

	/** One page of a child's own transcript. */
	async agentHistory(
		sessionId: string,
		jobId: string,
		page: HistoryPage = {},
	): Promise<Payload<"history">> {
		return this.http.json("history", {
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(jobId)}/history${query(
				{
					before: page.before,
					limit: wireLimit(page.limit, HISTORY_LIMIT),
				},
			)}`,
			signal: page.signal,
		});
	}

	/** The off-terminal slash vocabulary, TUI chrome excluded. */
	async commands(): Promise<Payload<"commands">> {
		return this.http.json("commands", { method: "GET", path: "/api/commands" });
	}

	/**
	 * `GET /api/skills?session_id=` — the `$name` vocabulary for ONE conversation
	 * (discovery walks up from the session's own directory, so it is never
	 * relay-wide). Sorted by name by the relay; **render it in the order given**.
	 * Only meaningful when `capabilities.skill_invocation.available`; an unknown
	 * id is a `404 unknown_session`, which the caller reads as "no tray".
	 */
	async skills(
		sessionId: string,
		options: { signal?: AbortSignal } = {},
	): Promise<Payload<"skills">> {
		return this.http.json("skills", {
			method: "GET",
			path: `/api/skills${query({ session_id: sessionId })}`,
			signal: options.signal,
		});
	}

	/** `GET /api/sessions/{id}/entries/{entry_id}/details`: on-demand full tool
	 *  details for a row stripped under `?details=lazy`. Cached in memory by
	 *  `RelayHttpClient`'s per-instance ETag/304 cache. */
	async entryDetails(
		sessionId: string,
		entryId: string,
		options: { signal?: AbortSignal } = {},
	): Promise<Payload<"entryDetails">> {
		return this.http.json("entryDetails", {
			method: "GET",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}/details`,
			signal: options.signal,
		});
	}

	/** Clears per-client in-memory HTTP caches (ETag/304) on route switch or disposal. */
	clearCache(): void {
		this.http.clearCache();
	}

	/** The model catalogue. **The array order is the ranking** — render it as
	 *  given; re-sorting it client-side throws away the server's answer. */
	async models(): Promise<Payload<"models">> {
		return this.http.json("models", { method: "GET", path: "/api/models" });
	}

	/**
	 * `POST /api/transcribe` — voice input (contract §4.10, design §2.3).
	 *
	 * Returns the raw status and body rather than a parsed payload: every refusal
	 * this route can produce (413/422/402/503) carries a sentence the composer must
	 * show, and `502` must be routed to the app's OWN retry sentence rather than the
	 * upstream text. The reading of those into an outcome is `stt/transcribe.ts`'s
	 * job, deliberately kept out of this transport layer.
	 *
	 * `401` is NOT in the accepted set, so the transport's own taxonomy raises it as
	 * `relay-unauthorized` (envelope `clear-all`) — the shared reload rule, applied
	 * once, by the same handler every other 401 goes through.
	 */
	async transcribe(
		upload: TranscribeUpload,
		options?: { signal?: AbortSignal },
	): Promise<TranscribeResponse> {
		const { status, text } = await this.http.raw({
			method: "POST",
			path: "/api/transcribe",
			multipart: transcribeForm(upload),
			accept: TRANSCRIBE_READ_STATUSES,
			signal: options?.signal,
		});
		return { status, text };
	}

	/**
	 * `POST /api/transcribe/sessions` — open a server-side chunked transcription
	 * session on the paired mobile relay (backed by Radient's session API +
	 * server-side Silero VAD; the phone never receives Radient credentials).
	 *
	 * Refusals including `501` (`transcription_sessions_disabled`) and `404` return
	 * as data so callers fall back seamlessly to single-shot `POST /api/transcribe`;
	 * `401` stays excluded so the shared `clear-all` reload rule runs once.
	 */
	async createTranscriptionSession(
		body?: CreateTranscriptionSessionRequest,
		options?: { signal?: AbortSignal },
	): Promise<TranscribeResponse> {
		const { status, text } = await this.http.raw({
			method: "POST",
			path: "/api/transcribe/sessions",
			body: body ?? {},
			accept: TRANSCRIBE_SESSION_READ_STATUSES,
			signal: options?.signal,
		});
		return { status, text };
	}

	/**
	 * `POST /api/transcribe/sessions/{sessionId}/chunks` — upload one rotated
	 * `.m4a` audio chunk with deterministic `chunk_index` and `idempotency_key`.
	 */
	async appendTranscriptionSessionChunk(
		sessionId: string,
		upload: TranscriptionSessionChunkUpload,
		options?: { signal?: AbortSignal },
	): Promise<TranscribeResponse> {
		const validatedId = assertTranscriptionSessionId(sessionId);
		const { status, text } = await this.http.raw({
			method: "POST",
			path: `/api/transcribe/sessions/${validatedId}/chunks`,
			multipart: transcribeSessionChunkForm(upload),
			accept: TRANSCRIBE_SESSION_READ_STATUSES,
			signal: options?.signal,
		});
		return { status, text };
	}

	/**
	 * `POST /api/transcribe/sessions/{sessionId}/complete` — flush any remaining
	 * VAD/decoder tail and close the transcription session.
	 */
	async completeTranscriptionSession(
		sessionId: string,
		options?: { signal?: AbortSignal },
	): Promise<TranscribeResponse> {
		const validatedId = assertTranscriptionSessionId(sessionId);
		const { status, text } = await this.http.raw({
			method: "POST",
			path: `/api/transcribe/sessions/${validatedId}/complete`,
			body: {},
			accept: TRANSCRIBE_SESSION_READ_STATUSES,
			signal: options?.signal,
		});
		return { status, text };
	}

	/**
	 * `GET /api/transcribe/sessions/{sessionId}` — inspect a live transcription
	 * session's status/metrics without ETag caching or coalescing.
	 */
	async getTranscriptionSession(
		sessionId: string,
		options?: { signal?: AbortSignal },
	): Promise<TranscribeResponse> {
		const validatedId = assertTranscriptionSessionId(sessionId);
		const { status, text } = await this.http.raw({
			method: "GET",
			path: `/api/transcribe/sessions/${validatedId}`,
			etag: false,
			coalesce: false,
			accept: TRANSCRIBE_SESSION_READ_STATUSES,
			signal: options?.signal,
		});
		return { status, text };
	}

	/**
	 * `DELETE /api/transcribe/sessions/{sessionId}` — abort and discard a server
	 * transcription session on explicit cancel or send-override.
	 */
	async cancelTranscriptionSession(
		sessionId: string,
		options?: { signal?: AbortSignal },
	): Promise<TranscribeResponse> {
		const validatedId = assertTranscriptionSessionId(sessionId);
		const { status, text } = await this.http.raw({
			method: "DELETE",
			path: `/api/transcribe/sessions/${validatedId}`,
			accept: TRANSCRIBE_SESSION_READ_STATUSES,
			signal: options?.signal,
		});
		return { status, text };
	}

	/**
	 * `GET /api/voice-profiles` — enrolled Voice Lock profiles and active mode.
	 *
	 * Callers MUST gate on `capabilities.voice_profiles` before invoking this so
	 * older relays never receive a 404 probe. Refusal statuses (such as `403
	 * personal_auth_required` and `503 isolation_unavailable`) return structured
	 * `{ ok: false, status, error, code }` data so Settings renders calm guidance;
	 * `401` stays excluded so the shared reload rule fires at the transport layer.
	 */
	async voiceProfiles(options?: {
		signal?: AbortSignal;
	}): Promise<VoiceProfilesResult> {
		const { status, text, headers } = await this.http.raw({
			method: "GET",
			path: "/api/voice-profiles",
			accept: VOICE_PROFILES_READ_STATUSES,
			etag: false,
			signal: options?.signal,
		});
		if (status === 200) {
			const parsed = safeParseJsonPayload("voiceProfiles", text);
			if (parsed.ok) return { ok: true, status, data: parsed.data };
			throw malformedFrameError(
				"GET /api/voice-profiles",
				parsed.error,
				status,
				headers.headerNames,
			);
		}
		return { ok: false, ...parseVoiceProfileError(status, text) };
	}

	/**
	 * `POST /api/voice-profiles/{profile_id}/samples` — append one phone-mic
	 * calibration clip to an enrolled Voice Lock profile.
	 *
	 * Uses the same multipart `audio` upload shape as `POST /api/transcribe`.
	 * Refusal statuses (`400/403/404/409/413/422/429/500/502/503`) return typed
	 * `{ ok: false, status, error, code }` data for inline coaching; `401` is NOT
	 * accepted so the shared reload rule fires once at the transport boundary.
	 */
	async addVoiceProfileSample(
		profileId: string,
		upload: VoiceProfileSampleUpload,
		options?: { signal?: AbortSignal },
	): Promise<VoiceProfileSampleResult> {
		const path = `/api/voice-profiles/${encodeURIComponent(profileId)}/samples`;
		const { status, text, headers } = await this.http.raw({
			method: "POST",
			path,
			multipart: transcribeForm({
				audio: upload.audio,
				filename: upload.filename,
			}),
			accept: VOICE_PROFILE_SAMPLE_STATUSES,
			signal: options?.signal,
		});
		if (status === 200 || status === 201) {
			const parsed = safeParseJsonPayload("voiceProfileSample", text);
			if (parsed.ok) {
				return { ok: true, status, profile: parsed.data.profile };
			}
			throw malformedFrameError(
				`POST ${path}`,
				parsed.error,
				status,
				headers.headerNames,
			);
		}
		return { ok: false, ...parseVoiceProfileError(status, text) };
	}

	/** The new-chat target picker's roster: the agents and teams a start may
	 *  name (local-operator #4367). Licensed by `capabilities.session_start.agent`
	 *  / `.team`; a relay without them has no such route, so callers check the
	 *  capability first rather than reading a 404 as "none". */
	async startTargets(): Promise<Payload<"startTargets">> {
		return this.http.json("startTargets", {
			method: "GET",
			path: "/api/start-targets",
		});
	}

	/** The new-session directory picker's data. `tmp` is the RESOLVED temp dir the
	 *  start gate also compares against. */
	async directories(timeoutMs?: number): Promise<Payload<"directories">> {
		return this.http.json("directories", {
			method: "GET",
			path: "/api/directories",
			timeoutMs,
		});
	}

	/** Optional generic standby only. No draft, session, selection or receipt
	 * crosses this boundary; even a successful response grants no authority. */
	async warmSession(
		signal: AbortSignal,
		beforeDispatch: () => void,
	): Promise<void> {
		// Never fall back to a transport that might initiate interactive auth.
		await this.standby?.raw({
			method: "POST",
			path: "/api/sessions/warm",
			body: {},
			signal,
			beforeDispatch,
			timeoutMs: 3_000,
		});
	}

	/** Starts a supervised session. `cwd` must be under the owner's home or the
	 *  resolved temp dir; anything else is a `400` the caller should surface as a
	 *  validation error rather than a transport failure. */
	async startSession(
		request: StartupRequest,
		options?: { beforeDispatch?: () => void; timeoutMs?: number },
	): Promise<Payload<"startSession">> {
		const created = await this.http.json("startSession", {
			method: "POST",
			path: "/api/sessions/start",
			body: request,
			beforeDispatch: options?.beforeDispatch,
			timeoutMs: options?.timeoutMs,
		});
		if (
			created.starting &&
			(!request.create_request_id ||
				!request.accept_starting ||
				!START_RECEIPT_SID.test(created.session_id))
		)
			throw malformedFrameError("unsolicited starting receipt", null);
		// The first photo can precede the list frame for this local session.
		this.startedHere.add(created.session_id);
		return created;
	}

	/** Resumes a past conversation. **Does NOT restore its cwd** — the runtime
	 *  starts at the account home (`daemon.py:4230-4231`), so the caller must not
	 *  promise otherwise. */
	async resumeSession(
		sessionId: string,
		options?: { beforeDispatch: () => void; timeoutMs: number },
	): Promise<Payload<"resumeSession">> {
		return this.http.json("resumeSession", {
			method: "POST",
			path: "/api/sessions/resume",
			body: { session_id: sessionId },
			...options,
		});
	}

	/** Acknowledges one completion's `completion_token`. A superseded token is a
	 *  `409` whose remedy is to re-read the projection and retry with the token it
	 *  now names. */
	async seen(
		sessionId: string,
		completionToken: string,
		target?: "human_unread",
	): Promise<Payload<"seen">> {
		return this.http.json("seen", {
			method: "POST",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/seen`,
			body: {
				completion_token: completionToken,
				...(target ? { target } : {}),
			},
		});
	}

	/**
	 * Resolves a push tap's opaque conversation handle to its session id (ADR 0006
	 * §3.1/§6.7). A push carries only the handle — no raw session id — so a cold
	 * tap lands through here; a handle this machine cannot mint for a conversation
	 * it still offers is a clean `404` the caller renders as one honest sentence.
	 */
	async resolveConversation(
		handle: string,
		options: { signal?: AbortSignal } = {},
	): Promise<Payload<"pushConversation">> {
		return this.http.json("pushConversation", {
			method: "GET",
			path: `/api/push/conversation/${encodeURIComponent(handle)}`,
			signal: options.signal,
		});
	}

	/**
	 * Records this device with the computer (ADR 0006 §3.1), idempotent on
	 * `install_id`. The response's `device_key` is minted once and must be stored
	 * before it is used again; refusals (a revoked or unpaired row) arrive as the
	 * relay's own typed error bodies.
	 *
	 * CALLED by `notifications/session-push-registration.ts` for the routed
	 * computer (cold start, route change, foreground, token rotation). It was
	 * held back until the daemon's cloud forward (S7, `_forward_registration`)
	 * existed — the 2026-10-03 "DON'T register pre-cloud" decision — and that
	 * forward has shipped since, so leaving this uncalled meant the daemon never
	 * created its device store and no session push ever fired. The body is the
	 * daemon's `_REGISTER_FIELDS` exactly (an unknown key is a 422); the
	 * response is validated by `pushRegisterResponseSchema`, and
	 * `push-register-contract.test.ts` pins both against the daemon's bytes.
	 */
	async registerDevice(
		request: RegisterDeviceRequest,
	): Promise<Payload<"pushRegister">> {
		return this.http.json("pushRegister", {
			method: "POST",
			path: "/api/push/register",
			body: request,
		});
	}

	/** Paired-cookie sound projection; never desktop bearer endpoints. A missing
	 * route is an older daemon, not permission to build a second preference. */
	async notificationSounds() {
		const { text } = await this.http.raw({
			method: "GET",
			path: "/api/notification-sounds",
		});
		return z
			.object({
				selected: z.string(),
				enabled: z.boolean(),
				sounds: z
					.array(
						z.object({
							id: z.string(),
							builtin: z.boolean(),
							sha256: z.string().regex(SOUND_SHA256_RE).nullable(),
							push_name: z.string().nullable(),
							size_bytes: z.number().int().nonnegative().nullable(),
						}),
					)
					.max(256),
			})
			.parse(JSON.parse(text));
	}

	async notificationSoundAudio(id: string, sha: string): Promise<Uint8Array> {
		const result = await this.http.bytes(
			{
				method: "GET",
				path: `/api/notification-sounds/${encodeURIComponent(id)}/audio?sha=${encodeURIComponent(sha)}`,
			},
			2 * 1024 * 1024,
		);
		if (result.mimeType?.split(";")[0] !== "audio/wav")
			throw new Error("Unexpected sound content type");
		return result.bytes;
	}

	/** The install id identifies the row; the secret proves custody of THAT
	 * row. Both stay in headers, never query strings or diagnostic payloads. */
	async noteNotificationSoundCache(
		installId: string,
		deviceKey: string,
		stems: string[],
	): Promise<void> {
		await this.http.raw({
			method: "PUT",
			path: "/api/notification-sounds/cached",
			deviceCredential: true,
			headers: { "X-Lop-Device": installId, "X-Lop-Device-Key": deviceKey },
			body: { shas: stems },
		});
	}

	/**
	 * One bounded, metadata-only conversation-open receipt
	 * (`POST /api/interactions/receipt`), fired once per open by the session
	 * screen (fire-and-forget: the caller swallows every failure and never
	 * retries).
	 *
	 * The relay derives `surface: "native"` from the verified device-custody
	 * credential this request carries — the same `X-Lop-Device` +
	 * `X-Lop-Device-Key` pair the location routes send, warmed by the existing
	 * custody coordinator. When no verified pair is available (unpaired or
	 * unenrolled device) NOTHING is sent and false is returned: a credential-less
	 * open must never be recorded as `relay-web`. The body is the web client's
	 * exact shape; `surface` is never sent (`extra="forbid"`), and there is no
	 * retry here beyond the single request.
	 */
	async openReceipt(body: OpenReceiptBody): Promise<boolean> {
		const headers = await this.locationWireHeaders();
		if (!hasVerifiedDevicePair(headers)) return false;
		await this.http.raw({
			method: "POST",
			path: "/api/interactions/receipt",
			body,
			headers,
			etag: false,
		});
		return true;
	}

	/** This computer's registered devices (`GET /api/push/devices`), the
	 *  Settings list. Read-only: opening Settings bumps nothing. */
	async pushDevices(): Promise<Payload<"pushDevices">> {
		return this.http.json("pushDevices", {
			method: "GET",
			path: "/api/push/devices",
		});
	}

	/** REVOKES one device (`DELETE /api/push/devices/{device_id}`, ADR §4 rule 1,
	 *  local-operator `push_devices.revoke`). A tombstone, not a row removal, and
	 *  idempotent in both directions: an id the registry does not hold still
	 *  answers `{"ok": true}` — the app retries this on sign-out and a retry must
	 *  not read as a failure. */
	async revokePushDevice(
		deviceId: string,
	): Promise<Payload<"pushDeviceDelete">> {
		return this.http.json("pushDeviceDelete", {
			method: "DELETE",
			path: `/api/push/devices/${encodeURIComponent(deviceId)}`,
		});
	}

	/** Sets a session's pin to a DESIRED state. The answer is the state the store
	 *  read back, so the optimist must render that rather than what it asked for. */
	async pin(sessionId: string, pinned: boolean): Promise<Payload<"pin">> {
		return this.http.json("pin", {
			method: "POST",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/pin`,
			body: { pinned },
		});
	}

	/**
	 * `PUT /api/sessions/{id}/tags` — set ONE conversation's tags to a DESIRED
	 * state (`local-operator` PR #2625, v0.82.3).
	 *
	 * EXACTLY two keys, both always sent: `tags` (the ids in the order the caller
	 * wants them recorded) and `primary` (`null` or an id in `tags`). The route
	 * refuses an absent `primary` and any extra key with a 422 rather than
	 * defaulting — a defaulted primary silently re-primaries the conversation —
	 * and a dropped response can be retried to the same state. The answer is the
	 * CANONICAL read-back (names resolved after the write, orphans pruned, settled
	 * primary), so callers render it instead of re-deriving the assignment.
	 */
	async setSessionTags(
		sessionId: string,
		tags: string[],
		primary: string | null,
	): Promise<Payload<"sessionTags">> {
		return this.http.json("sessionTags", {
			method: "PUT",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/tags`,
			body: { tags, primary },
		});
	}

	/** Presentation state uses the same authenticated route for saved and
	 * live sessions. It must never submit a command or start a turn. */
	async sessionChecklist(
		sessionId: string,
		change?: ChecklistChange,
	): Promise<Payload<"sessionChecklist">> {
		return this.http.json("sessionChecklist", {
			path: `/api/sessions/${encodeURIComponent(sessionId)}/checklist`,
			...(change
				? { method: "PUT" as const, body: change }
				: { method: "GET" as const }),
		});
	}

	/** Mint a single-use signature challenge on the session's existing runtime
	 * connection. The echoed binding is checked here so a response for another
	 * action, session or approval can never be signed by the caller.
	 * `options.timeoutMs` overrides `OPERATOR_CHALLENGE_TIMEOUT_MS` (45 s:
	 * 30 s documented cold wake + 15 s margin) when a caller knows better. */
	async operatorChallenge(
		sessionId: string,
		input: {
			action: "approve" | "loosen" | "location" | "answer";
			request_id: string;
		},
		options: { timeoutMs?: number } = {},
	): Promise<OperatorChallenge> {
		const path = `/api/sessions/${encodeURIComponent(sessionId)}/operator/challenge`;
		const result = await this.http.raw({
			method: "POST",
			path,
			body: input,
			/* docs/mobile.md ("Signed ask answers", step 3) documents a 30 s wake
			 * for a stopped session before `operator_challenge` is even sent (and
			 * the transport's default deadline is 20 s, which would abort a cold
			 * wake at two thirds). 45 s = 30 s wake + 15 s margin. */
			timeoutMs: options.timeoutMs ?? OPERATOR_CHALLENGE_TIMEOUT_MS,
		});
		const answer = parseRouteJson(
			operatorChallengeSchema,
			result.text,
			`POST ${path}`,
			result.status,
			result.headers.headerNames,
		);
		if (
			answer.session_id !== sessionId ||
			answer.action !== input.action ||
			answer.request_id !== input.request_id
		) {
			throw malformedFrameError(
				`POST ${path}`,
				new Error("challenge response does not match its requested binding"),
				result.status,
				result.headers.headerNames,
			);
		}
		return answer;
	}

	/** Whether this computer can take a phone pairing request right now. A 404
	 * is a daemon from before terminal-free pairing: do not offer the flow. */
	async pairAvailability(): Promise<PairAvailability> {
		const result = await this.http.raw({
			method: "GET",
			path: "/api/pair/availability",
			etag: false,
			coalesce: false,
			accept: [404],
		});
		if (result.status === 404)
			return { available: false, reason: "unsupported" };
		return parseRouteJson(
			pairAvailabilitySchema,
			result.text,
			"GET /api/pair/availability",
			result.status,
			result.headers.headerNames,
		);
	}

	/** Step 1 (claim): the phone's public point plus `commit = sha256(np)`. The
	 * computer answers with ITS nonce before the phone reveals its own. */
	async pairRequestClaim(input: {
		spki: string;
		commit: string;
	}): Promise<PairClaimResponse> {
		const result = await this.http.raw({
			method: "POST",
			path: "/api/pair/request",
			body: input,
		});
		return parseRouteJson(
			pairClaimResponseSchema,
			result.text,
			"POST /api/pair/request (claim)",
			result.status,
			result.headers.headerNames,
		);
	}

	/** Step 2 (reveal + file). Refusals the flow acts on (pending, rate limit,
	 * revoked, unavailable) are accepted statuses whose extras are parsed here;
	 * every other failure stays a classified RelayError from the transport. */
	async pairRequestFile(input: PairFilingInput): Promise<PairFileResult> {
		const result = await this.http.raw({
			method: "POST",
			path: "/api/pair/request",
			body: input,
			accept: [409, 422, 429],
		});
		if (result.status >= 400) {
			const parsed = pairRefusalSchema.safeParse(looseJsonObject(result.text));
			const body = parsed.success ? parsed.data : {};
			const refusal: PairFilingRefusal = { status: result.status };
			if (body.code !== undefined) refusal.code = body.code;
			if (body.same_key !== undefined) refusal.sameKey = body.same_key;
			if (body.request_id !== undefined) refusal.requestId = body.request_id;
			if (body.retry_after_s !== undefined)
				refusal.retryAfterS = body.retry_after_s;
			if (body.error !== undefined) refusal.message = body.error;
			return { ok: false, refusal };
		}
		return {
			ok: true,
			record: parseRouteJson(
				pairRecordSchema,
				result.text,
				"POST /api/pair/request (file)",
				result.status,
				result.headers.headerNames,
			),
		};
	}

	/** Poll the filed request. A 404 is a request the computer no longer holds:
	 * the phone reads it as expired, like the PWA's `pollStatus`. */
	async pairRequestStatus(requestId: string): Promise<PairRequestStatus> {
		const path = `/api/pair/request/${encodeURIComponent(requestId)}`;
		const result = await this.http.raw({
			method: "GET",
			path,
			etag: false,
			coalesce: false,
			accept: [404],
		});
		if (result.status === 404) return { state: "expired", reason: "expired" };
		return parseRouteJson(
			pairRequestStatusSchema,
			result.text,
			`GET ${path}`,
			result.status,
			result.headers.headerNames,
		);
	}

	/** Cancel the phone's own request; `sig` is hex DER over
	 * `"lop-pair-withdraw-v1" ‖ request_id` signed by the device key. */
	async pairWithdraw(
		requestId: string,
		sig: string,
	): Promise<PairWithdrawResult> {
		const path = `/api/pair/request/${encodeURIComponent(requestId)}/withdraw`;
		const result = await this.http.raw({
			method: "POST",
			path,
			body: { sig },
			accept: [404, 409],
		});
		if (result.status >= 400) {
			const parsed = pairRefusalSchema.safeParse(looseJsonObject(result.text));
			const code = parsed.success ? parsed.data.code : undefined;
			return code === undefined
				? { ok: false, status: result.status }
				: { ok: false, status: result.status, code };
		}
		return {
			ok: true,
			state: parseRouteJson(
				pairWithdrawResponseSchema,
				result.text,
				`POST ${path}`,
				result.status,
				result.headers.headerNames,
			).state,
		};
	}

	/** Read pairing state without ETag reuse: authority readiness and certificate
	 * issuance can change while the phone is polling this exact route. */
	async pairingStatus(deviceId: string): Promise<PairingStatus> {
		const path = `/api/pair/${encodeURIComponent(deviceId)}`;
		const result = await this.http.raw({
			method: "GET",
			path,
			etag: false,
			coalesce: false,
		});
		return parseRouteJson(
			pairingStatusSchema,
			result.text,
			`GET ${path}`,
			result.status,
			result.headers.headerNames,
		);
	}

	/**
	 * The single command route every mutation travels through.
	 *
	 * `body` is validated against the op union before it is sent, so an op with a
	 * missing field fails here rather than as a `422` the UI has to explain. For
	 * `prompt`/`steer` the caller is responsible for reusing the SAME
	 * `command_id` on a retry — that is `retry-envelope.ts`'s job, and this
	 * function deliberately does not mint one.
	 */
	async command(
		sessionId: string,
		body: CommandBody,
		/* A per-request deadline override, as `transfer` takes one. Only the
		 * durable outbox passes it: a prompt that wakes a cold conversation can be
		 * held by the relay for longer than the transport's 20 s default (see
		 * `OUTBOX_POLICY.attemptTimeoutMs` in `features/session/outbox.ts`). */
		options: {
			timeoutMs?: number;
			stagedPhotos?: boolean;
			beforeDispatch?: () => void;
			headers?: Record<string, string>;
		} = {},
	): Promise<Payload<"commandAck">> {
		/* Validated before it is sent: the relay's own `validate_control_frame` would
		 * refuse a malformed op with a prose `422`, and a client that can produce one
		 * has a bug it should hear about at the call site rather than in a toast. */
		const validated = parsePayload("commandOp", body);
		// Renderer capability, not a command option or a stored draft field.
		// Inject at the common send boundary so cold starts, queued retries and
		// steers all advertise the same viewer without changing command identity.
		const payload =
			validated.op === "prompt" || validated.op === "steer"
				? { ...validated, inline_ui: true }
				: validated;
		const path = `/api/sessions/${encodeURIComponent(sessionId)}`;
		if (
			(payload.op === "prompt" || payload.op === "steer") &&
			payload.images?.length
		) {
			const allowed = () => this.photoUploadAvailable(sessionId);
			// A staged replay must pass the same live guard as every subsequent
			// chunk. Never downgrade it to inline just because the flag vanished.
			if (options.stagedPhotos ?? allowed())
				return uploadPhotoCommand(
					this.http,
					path,
					payload,
					allowed,
					this.digestPhoto,
					options.timeoutMs,
					options.beforeDispatch,
				);
			checkInlineImages(payload);
		} else if (payload.op === "child_input") checkInlineImages(payload);
		const isLocationOp =
			payload.op === "location_provide" || payload.op === "location_cancel";
		if (isLocationOp) {
			return this.withLocationIdentity(options.headers, (mergedHeaders) =>
				this.http.json("commandAck", {
					method: "POST",
					path: `${path}/command`,
					body: payload,
					timeoutMs: options.timeoutMs,
					beforeDispatch: options.beforeDispatch,
					headers: mergedHeaders,
				}),
			);
		}
		return this.http.json("commandAck", {
			method: "POST",
			path: `${path}/command`,
			body: payload,
			timeoutMs: options.timeoutMs,
			beforeDispatch: options.beforeDispatch,
			...(options.headers ? { headers: options.headers } : {}),
		});
	}

	/** Redacted per-device location consent summary (`GET /api/location-consent`). */
	async locationConsent(
		options: { headers?: Record<string, string> } = {},
	): Promise<LocationConsentSummary> {
		return this.withLocationIdentity(options.headers, async (headers) => {
			const result = await this.http.raw({
				method: "GET",
				path: "/api/location-consent",
				etag: false,
				coalesce: false,
				headers,
			});
			return parseRouteJson(
				locationConsentSummarySchema,
				result.text,
				"GET /api/location-consent",
				result.status,
				result.headers.headerNames,
			);
		});
	}

	async updateLocationConsent(
		body:
			| { action: "set_network_approx"; enabled: boolean }
			| {
					action: "set_precision";
					precision: "coarse" | "balanced" | "precise";
			  },
		options: { headers?: Record<string, string> } = {},
	): Promise<LocationConsentSummary> {
		return this.withLocationIdentity(options.headers, async (headers) => {
			const result = await this.http.raw({
				method: "POST",
				path: "/api/location-consent",
				body,
				headers,
			});
			return parseRouteJson(
				locationConsentSummarySchema,
				result.text,
				"POST /api/location-consent",
				result.status,
				result.headers.headerNames,
			);
		});
	}

	/** Revokes ONLY this device's remembered consent (`block_all: false`), leaving
	 *  `privacy.location_access` non-deny so the next ask can prompt again cleanly. */
	async revokeLocationConsent(
		options: {
			headers?: Record<string, string>;
			allDevices?: boolean;
			blockAll?: boolean;
		} = {},
	): Promise<LocationConsentSummary> {
		return this.withLocationIdentity(options.headers, async (headers) => {
			const result = await this.http.raw({
				method: "POST",
				path: "/api/location-consent/revoke",
				body: {
					all_devices: options.allDevices ?? false,
					block_all: options.blockAll ?? false,
				},
				headers,
			});
			return parseRouteJson(
				locationConsentSummarySchema,
				result.text,
				"POST /api/location-consent/revoke",
				result.status,
				result.headers.headerNames,
			);
		});
	}

	/** Hard privacy kill switch (`S-2`): `{all_devices: true, block_all: true}` runs
	 *  Phase A `revoke_all(block_all=True)` — revokes every device's receipts, sets
	 *  `privacy.location_access = "deny"` and cancels all in-flight requests. */
	async blockLocationRequests(
		options: { headers?: Record<string, string> } = {},
	): Promise<LocationConsentSummary> {
		return this.withLocationIdentity(options.headers, async (headers) => {
			const result = await this.http.raw({
				method: "POST",
				path: "/api/location-consent/revoke",
				body: { all_devices: true, block_all: true },
				headers,
			});
			return parseRouteJson(
				locationConsentSummarySchema,
				result.text,
				"POST /api/location-consent/revoke (block_all)",
				result.status,
				result.headers.headerNames,
			);
		});
	}

	/** Reversible counterpart to `blockLocationRequests` (`S-2` un-block path):
	 *  Phase A `daemon_post_consent` has no `set_location_access` action and per-device
	 *  `revoke_device` deliberately preserves `deny`, so `{all_devices: true,
	 *  block_all: false}` → `revoke_all(block_all=False)` is the daemon route that
	 *  resets `privacy.location_access` back to `"ask"` (verified `consent.py:527`),
	 *  clearing remembered receipts so each device asks fresh again. */
	async allowLocationRequests(
		options: { headers?: Record<string, string> } = {},
	): Promise<LocationConsentSummary> {
		return this.withLocationIdentity(options.headers, async (headers) => {
			const result = await this.http.raw({
				method: "POST",
				path: "/api/location-consent/revoke",
				body: { all_devices: true, block_all: false },
				headers,
			});
			return parseRouteJson(
				locationConsentSummarySchema,
				result.text,
				"POST /api/location-consent/revoke (unblock)",
				result.status,
				result.headers.headerNames,
			);
		});
	}

	/** Cookie-authenticated daemon fallback fix route (`POST /api/location-provide`)
	 *  for phones without a ready P-256 operator pairing (P6 §15.6). No `op` field. */
	async locationProvideHttp(
		body: {
			session_id: string;
			request_id: string;
			nonce: string;
			lat: number;
			lng: number;
			accuracy_m: number;
			recorded_at_ms: number;
			source: string;
			os_reduced_accuracy?: boolean;
		},
		options: { headers?: Record<string, string> } = {},
	): Promise<void> {
		await this.withLocationIdentity(options.headers, async (headers) => {
			await this.http.raw({
				method: "POST",
				path: "/api/location-provide",
				body,
				headers,
			});
		});
	}

	/** Idempotent daemon cancellation (`POST /api/location-cancel`). Returns the
	 *  parsed `{ok, status}` so callers can distinguish `cancelled` from `ignored`. */
	async locationCancelHttp(
		body: { session_id: string; request_id: string; reason?: string },
		options: { headers?: Record<string, string> } = {},
	): Promise<{
		ok: boolean;
		status: string;
		reason?: string;
		state?: string;
	}> {
		return this.withLocationIdentity(options.headers, async (headers) => {
			try {
				const result = await this.http.raw({
					method: "POST",
					path: "/api/location-cancel",
					body: {
						session_id: body.session_id,
						request_id: body.request_id,
						reason: wireLocationCancelReason(body.reason),
					},
					headers,
				});
				const obj = parseLocationHttpJson(result);
				if (obj.status === "already_settled" || obj.already_settled === true) {
					return { ok: true, status: "already_settled" };
				}
				return {
					ok: obj.ok !== false,
					status: typeof obj.status === "string" ? obj.status : "cancelled",
					...(typeof obj.reason === "string" ? { reason: obj.reason } : {}),
					...(typeof obj.state === "string" ? { state: obj.state } : {}),
				};
			} catch (failure) {
				// `http.raw` throws `RelayError` on non-2xx before parseLocationHttpJson
				// runs — catch around BOTH so 404/409 closed answers confirm cancel.
				if (isLocationClosedCancelError(failure)) {
					return { ok: true, status: "already_settled" };
				}
				throw failure;
			}
		});
	}

	/** Server-side Radient proxy for stub-card refresh (`POST /api/maps/details`).
	 *  Never writes to transcript or model context; returns upstream JSON. */
	async mapsPlaceDetails(input: {
		place_id: string;
		detail?: "pro" | "rich" | "address";
	}): Promise<Record<string, unknown>> {
		const result = await this.http.raw({
			method: "POST",
			path: "/api/maps/details",
			body: { place_id: input.place_id, detail: input.detail ?? "pro" },
		});
		const parsed = looseJsonObject(result.text);
		if (parsed === null) {
			throw malformedFrameError(
				"POST /api/maps/details",
				new Error("expected a JSON object"),
				result.status,
				result.headers.headerNames,
			);
		}
		return parsed;
	}

	/**
	 * `child_status` on the command route (`docs/SUBAGENT_COMPOSER.md` §3.3,
	 * §3.5): a CHILD's live state and its model's effort rungs, answered as a
	 * payload rather than a one-line receipt. Read on demand — when the child page
	 * opens and after a `child_set_model` ack — so the rungs are the child's
	 * model's, never folded into every projection frame. Separate from `command`
	 * because the answer's shape is `childStatus`, not `commandAck`.
	 *
	 * THE WIRE WRAPS IT (agent review round 1, M1): `mobile/daemon.py` answers
	 * `{ok: true, status: {…}}` — the runtime's payload under `status`, not
	 * spread into the ack — and reading the flat shape made every real answer a
	 * parse failure, so the sheets never saw a rung. The envelope is parsed here
	 * (`childStatusAck`) and callers keep receiving the payload.
	 */
	async childStatus(
		sessionId: string,
		jobId: string,
	): Promise<Payload<"childStatus">> {
		const body = parsePayload("commandOp", {
			op: "child_status",
			job_id: jobId,
		});
		const answer = await this.http.json("childStatusAck", {
			method: "POST",
			path: `/api/sessions/${encodeURIComponent(sessionId)}/command`,
			body,
		});
		return answer.status;
	}

	/** Pings a session's runtime. Answered `{"ok":true,"detail":"pong"}`. */
	async ping(sessionId: string): Promise<Payload<"commandAck">> {
		return this.command(sessionId, { op: "ping" });
	}

	/**
	 * `GET /login`: the relay's server-rendered password form, or a `303` to `/`
	 * when the cookie is still valid.
	 *
	 * The status is returned rather than the body: the form is HTML the native
	 * client never renders, and the two facts it needs are "does this relay take a
	 * password form" and "am I already signed in".
	 */
	async loginPage(): Promise<{
		/** The transport's own report; `0` when it hid the redirect. Never synthesised. */
		status: number;
		isForm: boolean;
		/** Whether this client is already signed in. On a browser the `303` is
		 *  hidden, so it comes from the same verification read `login()` uses. */
		signedIn: boolean;
	}> {
		const { status, text, redirectHidden } = await this.http.raw({
			method: "GET",
			path: "/login",
			/* `303` means already signed in, which is a state this probe reports rather
			 * than an error. `401` cannot happen here (the page is public) but is
			 * tolerated so a proxy's refusal still reaches the caller as a status. */
			accept: [303, 401],
		});
		if (redirectHidden) {
			/* The browser hid the `303 → /`. This probe's whole job is to report that
			 * state, so it is verified rather than assumed. */
			const admission = await this.admission();
			return { status: 0, isForm: false, signedIn: admission.admitted };
		}
		return {
			status,
			isForm: status === 200 && text.includes("<form"),
			signedIn: status === 303,
		};
	}

	/**
	 * `POST /login`: the custom route's only credential path.
	 *
	 * `application/x-www-form-urlencoded` and `redirect: 'manual'`, because the
	 * relay answers `303 → /` on success and `401` with an HTML page on failure.
	 * Following the redirect would be pointless (there is no HTML to render) and
	 * on the tunnel route a 303 to `/_radient/login` is a diagnostic.
	 *
	 * `credentials: 'include'` is the ROUTE's policy, supplied by the caller's
	 * `RequestAuth`; this function only shapes the body.
	 *
	 * On a browser this route's status is unreadable: `redirect: 'manual'` there
	 * returns an opaque redirect, so a successful sign-in would otherwise be reported
	 * as a failure with an empty message (measured in Chrome; Node, native and the
	 * smoke script all see the real `303`, which is why no Node-side test caught it).
	 * `admission()` is how the outcome is established instead.
	 */
	async login(password: string): Promise<LoginOutcome> {
		const { status, redirectHidden } = await this.http.raw({
			method: "POST",
			path: "/login",
			form: { password },
			/* The two statuses this route's login has: 303 success, 401 refusal. Both
			 * are outcomes to read, not exceptions to throw. */
			accept: [303, 401],
		});
		if (!redirectHidden) {
			/* 303 is success. 200 would mean the daemon answered the form again (it
			 * renders the page with an inline error on a wrong password, as a 401), so
			 * anything other than 303 is not a signed-in session. */
			return { status, signedIn: status === 303, verified: false };
		}
		/* A browser hid the redirect. The route has exactly two answers — `303 → /`
		 * and `401` with the form — so a redirect that happened is the success SHAPE,
		 * but "a redirect happened" is not proof the cookie was accepted, and this is
		 * the one route where that difference decides whether the user is let in or
		 * told their password is wrong. Verify, then report. */
		const admission = await this.admission();
		if (admission.admitted) {
			/* `status: 0` is the transport's own report, left as it arrived: the
			 * verdict is `signedIn` + `verified`, which is what a caller acts on. */
			return { status: 0, signedIn: true, verified: true };
		}
		/* The refusal's sentence comes from the taxonomy's ONE copy accessor, which is the
		 * place a status becomes copy — and the only one that refuses a runtime
		 * diagnostic, an empty body and markup. */
		const detail = admission.refusal?.displayableMessage;
		return {
			status: 0,
			signedIn: false,
			verified: true,
			...(detail ? { detail } : {}),
		};
	}

	/**
	 * Asks a route only an admitted session can answer whether this client is
	 * admitted, for the one case the transport will not say: a browser with
	 * `redirect: 'manual'` returns an opaque redirect instead of a status, so "did
	 * that password work?" has to be asked again in a way the platform cannot hide.
	 *
	 * `GET /api/models` is that route, and it is chosen for what it costs: the
	 * relay gates it like every other `/api` route, and it answers `{"models":[...]}`
	 * — 13 bytes against the sessions list's 902 on an isolated 0.64.9 daemon
	 * (measured, both `401` without the cookie). Admission is a yes/no question
	 * asked on a control plane the relay rate-limits per IP, so the cheapest gated
	 * route is the right one.
	 *
	 * A failure to ASK — offline, a `503`, a body the schema rejects — is
	 * deliberately not a refusal: telling a user their password was wrong when the
	 * network was down is a worse lie than the status-0 reading this replaces, so it
	 * propagates.
	 */
	private async admission(): Promise<{
		admitted: boolean;
		refusal?: RelayError;
	}> {
		try {
			await this.http.json("models", {
				method: "GET",
				path: "/api/models",
			});
			return { admitted: true };
		} catch (cause) {
			const error = isRelayError(cause) ? cause : undefined;
			if (
				error &&
				(error.kind === "relay-unauthorized" ||
					error.kind === "radiant-login-required")
			) {
				return { admitted: false, refusal: error };
			}
			throw cause;
		}
	}

	/** `GET /logout`: clears the relay's cookie. Not auth-gated, and it does not
	 *  check CSRF — a client calling it must expect to be signed out. The local
	 *  private state is this app's own job to clear; native has no
	 *  `Clear-Site-Data`. */
	async logout(): Promise<{
		/** The transport's own report; `0` when it showed none. Never synthesised. */
		status: number;
		signedOut: boolean;
		verified: boolean;
	}> {
		const { status, redirectHidden } = await this.http.raw({
			method: "GET",
			path: "/logout",
			accept: [303, 401],
		});
		if (!redirectHidden) {
			return { status, signedOut: status === 303, verified: false };
		}
		/* The same blind spot as `login`, inverted: verify that the session is GONE.
		 * A read that still succeeds means the sign-out did not take. The caller's own
		 * clearing happens either way (`signOutOfCustomRoute`), but it must not also
		 * claim a success the relay never confirmed — and a caller that reports to the
		 * user needs to know which happened, which is what `signedOut` is for. */
		const admission = await this.admission();
		return {
			status: 0,
			signedOut: !admission.admitted,
			verified: true,
		};
	}

	/** `GET /api/sessions/events`: the list stream. Frames are the same payload as
	 *  `sessions()`, repainted wholesale.
	 *
	 *  `includePeers` is the same flag as `sessions()`'s, and it must be passed
	 *  here whenever it is passed there: the relay reads the flag ONCE at
	 *  connection open and every frame on that connection carries it — a stream
	 *  that asked without it would drop the remote rows the initial GET painted
	 *  on its next repaint (the flap the relay's contract warns about). */
	sessionsStream(
		options: Omit<SseConnectionOptions, "open"> & {
			signal?: AbortSignal;
			includePeers?: boolean;
			/** Optional seed-elision digest (`?have=<digest>`). Pass a thunk so 60 s
			 *  rotations send the newest held list digest. */
			have?: string | (() => string | undefined);
			/** Opt into incremental `event: sessions_delta` updates (`?delta=1`).
			 *  Pass ONLY when live `capabilities.list_delta.available === true`. */
			delta?: boolean | (() => boolean);
		},
	): RelayStream {
		const { includePeers, have, delta, ...connection } = options;
		return this.stream(() => {
			const digest = typeof have === "function" ? have() : have;
			const useDelta = typeof delta === "function" ? delta() : delta;
			return `/api/sessions/events${query({
				include_peers: includePeers ? "true" : undefined,
				have: digest,
				delta: useDelta ? "1" : undefined,
			})}`;
		}, connection);
	}

	/** `GET /api/sessions/{id}/events`: one session's projection stream. The relay
	 *  sends the current projection as the seed frame, which is what makes
	 *  reconnect-and-resync work without a replay protocol.
	 *
	 *  `steerJournalOrder` declares `?steer_journal_order=1` (local-operator
	 *  #4395): the relay then moves a delivered phone steer from its send-time
	 *  slot to its journal slot, so the live order matches `/history`. The relay
	 *  reads it once per connection, so it is a per-stream flag like
	 *  `include_peers`. Pass it ONLY when the live capabilities advertise
	 *  `steer_journal_order.available` — left off, the URL is byte-for-byte what
	 *  every older build asked an older relay for. */
	sessionStream(
		sessionId: string,
		options: Omit<SseConnectionOptions, "open"> & {
			signal?: AbortSignal;
			steerJournalOrder?: boolean;
			inlineUi?: boolean;
			/** Optional seed-elision digest (`?have=<digest>`, or `""` to opt into
			 *  digest-stamped frames). Pass a thunk so 60 s lease rotations send the
			 *  newest held digest rather than the digest captured at stream creation.
			 *  `undefined` omits the query parameter for byte-identical legacy URLs. */
			have?: string | (() => string | undefined);
			/** Opt into incremental `event: projection_delta` updates (`?delta=1`).
			 *  Pass ONLY when live `capabilities.projection_delta.available === true`. */
			delta?: boolean;
			/** Compact initial tail limit (`?tail=<N>`). Pass ONLY when supported by
			 *  the live relay so legacy relays keep identical URLs. */
			tail?: number;
			/** Opt into lazy collapsed tool details (`?details=lazy`). Pass ONLY when
			 *  live `capabilities.lazy_tool_details.available === true` on local sessions. */
			details?: "lazy";
		},
	): RelayStream {
		const {
			steerJournalOrder,
			inlineUi,
			have,
			delta,
			tail,
			details,
			...connection
		} = options;
		const basePath = `/api/sessions/${encodeURIComponent(sessionId)}/events`;
		return this.stream(
			() => {
				const digest = typeof have === "function" ? have() : have;
				return `${basePath}${query({
					steer_journal_order: steerJournalOrder ? "1" : undefined,
					inline_ui: inlineUi ? 1 : undefined,
					inline_ui_image_grid: inlineUi ? 1 : undefined,
					have: digest,
					delta: delta ? "1" : undefined,
					tail: tail !== undefined ? tail : undefined,
					details,
				})}`;
			},
			connection,
			true,
		);
	}

	/** `GET /api/config/events`: the relay's RESOLVED language, live (wave-5
	 *  slice D). The stream opens with the current value as its baseline frame
	 *  (`changed_keys: []`, never a replay) and then publishes one frame per real
	 *  change. An older relay that does not serve this route answers `404` —
	 *  callers read that as the stream being ABSENT rather than broken; the rule
	 *  lives in `src/features/auth/config-stream.ts`. */
	configStream(
		options: Omit<SseConnectionOptions, "open"> & { signal?: AbortSignal },
	): RelayStream {
		return this.stream("/api/config/events", options);
	}

	private stream(
		path: string | (() => string),
		options: Omit<SseConnectionOptions, "open"> & {
			signal?: AbortSignal;
			headers?: Record<string, string>;
		},
		locationSensorStream = false,
	): RelayStream {
		const { signal, headers, ...connectionOptions } = options;
		let unsubscribePair: (() => void) | null = null;
		const cleanupPairListener = () => {
			unsubscribePair?.();
			unsubscribePair = null;
		};
		const connection = new SseConnection({
			...connectionOptions,
			...(locationSensorStream
				? {
						onState: (
							status: Parameters<
								NonNullable<SseConnectionOptions["onState"]>
							>[0],
						) => {
							if (status.state === "closed") cleanupPairListener();
							connectionOptions.onState?.(status);
						},
						onError: (error: RelayError) => {
							cleanupPairListener();
							connectionOptions.onError?.(error);
						},
					}
				: {}),
			/* The stream's body is the gateway's lease, so the HTTP layer's deadline bounds
			 * only the RESPONSE here — `http.ts` clears it when the headers arrive and the
			 * watchdog is what then detects a dead socket (`sse.ts`). It is not disabled
			 * outright: a connector that never answers at all has to fail rather than leave
			 * the connect phase pending for ever, and the watchdog cannot see that phase. */
			open: async (abortSignal) => {
				// Location sensor SSE (`sessionStream`) awaits shared custody warm
				// (NO timer race that dropped headers on a slow keystore) so LOP's
				// `api_session_events` registers this verified `install_id` sensor.
				// Non-location list streams (`sessionsStream`) must NOT block their
				// optimistic parallel open on location warm (cold-start timing).
				if (locationSensorStream) {
					await ensureLocationIdentityWarm(this.locationIdentityHttp);
				}
				const mergedHeaders = sanitizeLocationWireHeaders({
					...(headers ?? {}),
					...locationCapabilityHeadersSnapshot(),
				});
				const response: RelayStreamResponse = await this.http.stream({
					method: "GET",
					path: typeof path === "function" ? path() : path,
					streaming: true,
					signal: signal ?? abortSignal,
					...(Object.keys(mergedHeaders).length > 0
						? { headers: mergedHeaders }
						: {}),
				});
				return { reader: response.reader, release: response.release };
			},
		});
		if (locationSensorStream) {
			// Re-open once when custody enrollment transitions verified pair
			// absent -> present so LOP `_all_capable_phones()` learns this phone
			// under canonical install_id without flapping on renders/key refresh.
			unsubscribePair = onLocationVerifiedPairAvailable(() => {
				if (connection.isRunning) connection.reconnect();
			});
		}
		return {
			connection,
			stop: () => {
				cleanupPairListener();
				connection.stop();
			},
		};
	}
}

/** Decodes a frame without caring which stream it came from. Exported for the
 *  state layer, which switches on `kind`. */
export type { DecodedFrame };

/** A convenience wrapper for a caller that has both streams live and needs to
 *  know which one a frame arrived on. */
export interface StreamHandlers {
	onSessions: (frame: Extract<DecodedFrame, { kind: "sessions" }>) => void;
	onProjection: (frame: Extract<DecodedFrame, { kind: "projection" }>) => void;
}

/** A single-file re-export of the pieces a caller imports most often, so
 *  `endpoints.ts` can stay the one name in `src/relay/index.ts`. */
export type { PromptImage };
