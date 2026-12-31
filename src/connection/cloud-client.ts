/**
 * Radient Cloud client: direct HTTPS + SSE to `api.radienthq.com/v1/remote-compute/cloud`.
 *
 * Account-scoped by construction: cloud sessions belong to the signed-in Radient
 * account, never to the computer the phone happens to hold a relay route for.
 * Every request presents the Radient OAuth access token (`aud=lop`) supplied by
 * the connection layer, refreshes ONCE on a `401` (except requests_v1) through that same layer (so
 * rotating refresh handles stay single-flight and persist in SecureStore), and
 * never logs tokens, request bodies, or raw server error prose.
 *
 * User-facing copy never comes from this module: refusals carry only HTTP status,
 * machine `code`, and `Retry-After` so screens map `code` to §7.4 keys.
 */

import { z } from "zod";
import { cloudRequestApi, parseRequestJson } from "./cloud-requests";

export const RADIENT_CLOUD_ORIGIN = "https://api.radienthq.com";
export const RADIENT_CLOUD_PATH = "/v1/remote-compute/cloud";

const TRAILING_SLASHES = /\/+$/;
const DELTA_SECONDS = /^\d+$/;

/**
 * Largest delay `setTimeout` honours on its signed 32-bit timer field: above
 * 2^31-1 ms (or `Infinity`), Node, browsers and Hermes fire after ~1 ms instead,
 * turning a long WAF `Retry-After` into an unthrottled hot loop (PR #178 M1).
 */
export const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

export const CLOUD_COMPUTE_MODES = ["cheap", "fast"] as const;
export type CloudComputeMode = (typeof CLOUD_COMPUTE_MODES)[number];

/** `SLEEPING` set on the server (RFC §5): wake/patch-compute targets only. */
export const CLOUD_SLEEPING_STATUSES = [
	"hibernated",
	"capacity_unavailable",
] as const;
export const CLOUD_IDLE_TIMEOUTS = [300, 600, 900, 1800, 3600] as const;

export const isCloudComputeMode = (value: unknown): value is CloudComputeMode =>
	value === "cheap" || value === "fast";

export const isCloudSleepingStatus = (status: string | undefined): boolean =>
	status !== undefined &&
	(CLOUD_SLEEPING_STATUSES as readonly string[]).includes(status);

export type CloudErrorKind =
	| "sign_in"
	| "insufficient_credits"
	| "billing_inactive"
	| "preview_not_enabled"
	| "capacity_unavailable"
	| "admission_unavailable"
	| "attestation_unavailable"
	| "not_configured"
	| "run_limit"
	| "session_running"
	| "session_deleting"
	| "session_terminal"
	| "cloud_images_unsupported"
	| "billing_exhausted_running"
	| "invalid"
	| "not_found"
	| "unreachable"
	| "transport"
	| "malformed"
	| "server";

/**
 * Typed cloud refusal. `message` is deliberately a constant developer string
 * (never server `msg`/`error`/`detail` and never any token), so no screen can
 * accidentally render raw server prose.
 */
export class CloudError extends Error {
	override readonly name = "CloudError";
	readonly kind: CloudErrorKind;
	readonly status: number | null;
	readonly code: string | null;
	readonly retryAfterMs: number | null;
	readonly limit: number | null;

	constructor(input: {
		kind: CloudErrorKind;
		status?: number | null;
		code?: string | null;
		retryAfterMs?: number | null;
		limit?: number | null;
	}) {
		super(`Radient Cloud request failed (${input.kind})`);
		this.kind = input.kind;
		this.status = input.status ?? null;
		this.code = input.code ?? null;
		this.retryAfterMs = input.retryAfterMs ?? null;
		this.limit = input.limit ?? null;
	}
}

export const isCloudError = (value: unknown): value is CloudError =>
	value instanceof CloudError;

export function cloudErrorKind(
	status: number | null,
	code: string | null,
): CloudErrorKind {
	switch (code) {
		case "insufficient_credits":
			return "insufficient_credits";
		case "billing_inactive":
			return "billing_inactive";
		case "billing_exhausted_running":
			return "billing_exhausted_running";
		case "preview_not_enabled":
			return "preview_not_enabled";
		case "capacity_unavailable":
			return "capacity_unavailable";
		case "admission_unavailable":
			return "admission_unavailable";
		case "attestation_unavailable":
			return "attestation_unavailable";
		case "not_configured":
			return "not_configured";
		case "run_limit":
			return "run_limit";
		case "session_running":
			return "session_running";
		case "session_deleting":
			return "session_deleting";
		case "session_terminal":
			return "session_terminal";
		case "cloud_images_unsupported":
			return "cloud_images_unsupported";
		case "invalid_compute_mode":
		case "invalid_size":
			return "invalid";
	}
	if (status === 401) return "sign_in";
	if (status === 402) return "insufficient_credits";
	if (status === 404) return "not_found";
	if (status === 400 || status === 422) return "invalid";
	if (status === 0 || status === null) return "transport";
	return status >= 500 ? "unreachable" : "server";
}

function retryAfterMsFromValue(
	rawValue: string | null | undefined,
): number | null {
	const raw = rawValue?.trim();
	if (!raw) return null;
	let ms: number;
	if (DELTA_SECONDS.test(raw)) {
		ms = Number(raw) * 1000;
	} else {
		const at = Date.parse(raw);
		if (!Number.isFinite(at)) return null;
		ms = at - Date.now();
	}
	// Clamp at parse time so CloudError.retryAfterMs and every timer/retryAt
	// consumer never receive NaN, a negative delay, or a timer-overflowing value.
	if (!Number.isFinite(ms)) return ms > 0 ? MAX_TIMER_DELAY_MS : null;
	if (ms <= 0) return 0;
	return Math.min(ms, MAX_TIMER_DELAY_MS);
}

function retryAfterMsFrom(headers: Headers | undefined): number | null {
	return retryAfterMsFromValue(headers?.get("retry-after"));
}

/** Extract machine `code`/`limit` from an error JSON body (never human prose). */
function errorBodyFields(body: unknown): {
	code: string | null;
	limit: number | null;
} {
	let code: string | null = null;
	let limit: number | null = null;
	if (body !== null && typeof body === "object") {
		const record = body as Record<string, unknown>;
		// House envelope or flat error body; never read human prose fields.
		const nested =
			record.error !== null && typeof record.error === "object"
				? (record.error as Record<string, unknown>)
				: null;
		const candidate =
			(typeof record.code === "string" && record.code) ||
			(typeof nested?.code === "string" && nested.code) ||
			null;
		code = candidate;
		const rawLimit = record.limit ?? nested?.limit;
		if (typeof rawLimit === "number" && Number.isFinite(rawLimit)) {
			limit = rawLimit;
		}
	}
	return { code, limit };
}

async function errorFromResponse(response: Response): Promise<CloudError> {
	let fields = { code: null as string | null, limit: null as number | null };
	try {
		fields = errorBodyFields(await response.json());
	} catch {
		// Non-JSON edge/WAF body: classify by HTTP status alone.
	}
	return new CloudError({
		kind: cloudErrorKind(response.status, fields.code),
		status: response.status,
		code: fields.code,
		retryAfterMs: retryAfterMsFrom(response.headers),
		limit: fields.limit,
	});
}

/* -------------------------------------------------- origin & upload guards */

const STRICT_BASE64_RE =
	/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const DRIVE_LETTER_RE = /^[A-Za-z]:/;

/** Matches P7's picker cap (stricter subset of the 25 MiB server hard cap). */
export const CLOUD_UPLOAD_MAX_BASE64_CHARS = 6_000_000;
export const CLOUD_UPLOAD_MAX_DECODED_BYTES = 25 * 1024 * 1024;

/**
 * Bearer tokens may ONLY be attached to `https:` requests on the canonical
 * Radient Cloud origin (`RADIENT_CLOUD_ORIGIN`), or on an origin explicitly
 * supplied through `allowedOrigin` by a caller/test. Arbitrary `baseUrl` or
 * absolute `path` values never widen this boundary on their own.
 */
export function allowedCloudOrigin(
	deps: Pick<CloudClientDeps, "allowedOrigin"> = {},
): { origin: string; allowHttp: boolean } {
	if (
		typeof deps.allowedOrigin === "string" &&
		deps.allowedOrigin.trim() !== ""
	) {
		try {
			const u = new URL(deps.allowedOrigin);
			return { origin: u.origin, allowHttp: u.protocol === "http:" };
		} catch {
			throw new CloudError({ kind: "transport", status: null });
		}
	}
	const canonical = new URL(RADIENT_CLOUD_ORIGIN);
	return { origin: canonical.origin, allowHttp: false };
}

export function assertAllowedCloudUrl(
	rawUrl: string,
	deps: Pick<CloudClientDeps, "allowedOrigin"> = {},
): URL {
	const allowed = allowedCloudOrigin(deps);
	let u: URL;
	try {
		u = new URL(rawUrl);
	} catch {
		throw new CloudError({ kind: "transport", status: null });
	}
	const schemeOk =
		u.protocol === "https:" || (allowed.allowHttp && u.protocol === "http:");
	if (!schemeOk || u.origin !== allowed.origin) {
		throw new CloudError({ kind: "transport", status: null });
	}
	return u;
}

function isRedirectResponse(response: Response): boolean {
	return (
		response.type === "opaqueredirect" ||
		(response.status >= 300 && response.status < 400)
	);
}

/**
 * Pre-network upload validation per cross-lane contract §5.1:
 * bare `foo.txt` and `uploads/foo.txt` both normalize to `uploads/foo.txt`;
 * rejects absolute paths, backslashes, drive letters, `.`/`..`/empty segments,
 * >4 total segments, leaf >200 chars and NUL/control characters, plus strict
 * base64 alphabet/padding and the 6,000,000-char client / 25 MiB decoded bounds.
 */
export function validateCloudUpload(input: {
	path: string;
	content_base64: string;
}): { path: string; content_base64: string } {
	const fail = (): never => {
		throw new CloudError({
			kind: "invalid",
			status: 400,
			code: "invalid_request",
		});
	};
	const path = input?.path;
	const b64 = input?.content_base64;
	if (typeof path !== "string" || path.length === 0) return fail();
	if (path.startsWith("/") || path.includes("\\")) return fail();
	if (DRIVE_LETTER_RE.test(path)) return fail();
	for (let i = 0; i < path.length; i += 1) {
		const code = path.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return fail();
	}
	const full = path.startsWith("uploads/") ? path : `uploads/${path}`;
	const segments = full.split("/");
	if (segments[0] !== "uploads" || segments.length < 2 || segments.length > 4) {
		return fail();
	}
	for (const seg of segments) {
		if (seg === "" || seg === "." || seg === "..") return fail();
	}
	const leaf = segments[segments.length - 1];
	if (leaf === undefined || leaf.length === 0 || leaf.length > 200)
		return fail();
	if (typeof b64 !== "string" || b64.length === 0) return fail();
	if (
		b64.length > CLOUD_UPLOAD_MAX_BASE64_CHARS ||
		b64.length % 4 !== 0 ||
		!STRICT_BASE64_RE.test(b64)
	) {
		return fail();
	}
	const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
	const decodedBytes = (b64.length / 4) * 3 - padding;
	if (decodedBytes > CLOUD_UPLOAD_MAX_DECODED_BYTES) return fail();
	return { path: full, content_base64: b64 };
}

/** Strip optional `cloud:` row prefix so path builders never emit `cloud%3A…`. */
export function bareCloudPathId(sessionId: string): string {
	const bare = sessionId.startsWith("cloud:") ? sessionId.slice(6) : sessionId;
	return bare.replace(/^\/+|\/+$/g, "");
}

function sessionSegment(sessionId: string): string {
	return encodeURIComponent(bareCloudPathId(sessionId));
}

/* ------------------------------------------------------------------ schemas */

const nullableString = z.string().nullish();

const computeModeRateSchema = z.looseObject({
	id: z.enum(["cheap", "fast"]),
	label_key: nullableString,
	pool: z.enum(["spot", "on_demand"]).optional(),
	ready: z.boolean().optional(),
	// Exact decimal strings from the server; never float-format locally.
	price_usd_per_hour: z.string().nullish(),
	upstream_usd_per_hour: z.string().nullish(),
	display_price: z.string().nullish(),
	idle_timeout_seconds: z.number().optional(),
	expected_start_seconds: z.number().optional(),
});
export type CloudComputeModeRate = z.infer<typeof computeModeRateSchema>;

export const cloudCapacitySchema = z.looseObject({
	enabled: z.boolean().default(false),
	eligible: z.boolean().default(false),
	reason_code: nullableString,
	open_to_all: z.boolean().optional(),
	compute_modes: z.array(computeModeRateSchema).default([]),
	size: z.string().optional(),
	free_hours: z
		.looseObject({
			enabled: z.boolean().default(false),
			included_seconds: z.number().optional(),
			remaining_seconds: z.number().default(0),
			month_utc: z.string().optional(),
		})
		.nullish(),
	funded: z.boolean().default(false),
	balance_usd: z.number().nullish(),
	supported_command_ops: z.array(z.string()).optional(),
});
export type CloudCapacity = z.infer<typeof cloudCapacitySchema>;

const cloudCostFields = {
	basis: z.string().optional(),
	amount_usd: z.number().optional(),
	allowance_discount_usd: z.number().optional(),
	uncollected_usd: z.number().optional(),
	pool: z.string().optional(),
};
const looseCostSchema = z.looseObject(cloudCostFields).nullish();

/**
 * Server timestamps are accepted as epoch seconds/ms numbers or RFC3339 strings
 * so a store serialization detail never drops the whole sidebar list.
 */
const timestampLike = z.union([z.number(), z.string()]).nullish();

export const cloudSessionSummarySchema = z.looseObject({
	session_id: z.string().min(1),
	title: z.string().default(""),
	compute_mode: z.enum(["cheap", "fast"]).default("fast"),
	observed_pool: z.string().nullish(),
	pool: z.string().nullish(),
	status: z.string().default("provisioning"),
	restore_state: z.string().optional(),
	reason_code: z.string().nullish(),
	created_at: timestampLike,
	updated_at: timestampLike,
	last_activity_at: timestampLike,
	pinned: z.boolean().default(false),
	repo_label: z.string().nullish(),
	repo_url: z.string().nullish(),
	model: z.unknown().optional(),
	cost: looseCostSchema,
	idle_timeout_seconds: z.number().optional(),
	supported_command_ops: z.array(z.string()).optional(),
	streaming: z.boolean().optional(),
	running: z.boolean().optional(),
	turn_running: z.boolean().optional(),
	busy: z.boolean().optional(),
	needs_attention: z.boolean().optional(),
	pending: z.string().nullable().optional(),
});
export type CloudSessionSummary = z.infer<typeof cloudSessionSummarySchema>;

// GET detail, stream snapshots and status patches are open wire objects. A
// sidebar row is not: retain display/lifecycle data only, including inside
// model and cost, and never retain a request, challenge or decision proof.
const retainedSummary = z.object({
	...cloudSessionSummarySchema.omit({ pending: true }).shape,
	model: z
		.union([
			z.string(),
			z.object({
				name: z.string().optional(),
				id: z.string().optional(),
				selector: z.string().optional(),
			}),
		])
		.nullish()
		.catch(undefined),
	cost: z.object(cloudCostFields).nullish().catch(undefined),
	effort: z.string().optional().catch(undefined),
	active_generation: z.number().optional().catch(undefined),
	price_usd_per_hour: z.string().nullish().catch(undefined),
});
export function retainCloudSummary(
	row: CloudSessionSummary,
): CloudSessionSummary {
	const parsed = retainedSummary.safeParse(row);
	if (parsed.success) return parsed.data;
	// Partial SSE rows may have ill-typed optional fields. Never fall back to
	// copying the raw object or refusing the whole projection.
	return {
		session_id: row.session_id,
		title: row.title,
		compute_mode: row.compute_mode,
		status: row.status,
		pinned: row.pinned,
	};
}

/** Converts server timestamps to epoch SECONDS (the mobile list's unit). */
export function cloudEpochSeconds(value: unknown): number {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		// Values past 1e11 are epoch ms; seconds today are ~1.7e9.
		return value >= 1e11 ? Math.floor(value / 1000) : value;
	}
	if (typeof value === "string" && value.trim() !== "") {
		const numeric = Number(value);
		if (Number.isFinite(numeric) && numeric > 0) {
			return numeric >= 1e11 ? Math.floor(numeric / 1000) : numeric;
		}
		const ms = Date.parse(value);
		if (!Number.isNaN(ms)) return Math.floor(ms / 1000);
	}
	return 0;
}

const capacityListResultSchema = z.looseObject({
	sessions: z.array(cloudSessionSummarySchema).default([]),
	next_cursor: z.string().nullish(),
});

// The runner catalogue, not the paired computer's model/roster cache, is
// authority for a live switch. Missing efforts and [] are distinct readings.
const cloudSettingsSchema = z.object({
	models: z
		.array(
			z
				.object({
					provider: z.string().min(1),
					model_id: z.string().min(1),
					selector: z.string().min(1),
					name: z.string().default(""),
					label: z.string().optional(),
					connected: z.boolean().optional(),
					efforts: z.array(z.string().min(1)).optional(),
				})
				.refine((row) => row.selector === `${row.provider}/${row.model_id}`),
		)
		.nullish(),
	teams: z
		.array(z.object({ name: z.string().min(1), label: z.string().optional() }))
		.nullish(),
	degraded: z.boolean(),
});
export type CloudSessionSettings = z.infer<typeof cloudSettingsSchema>;
const cloudSettingChange = z.union([
	z.strictObject({ provider: z.string().min(1), model_id: z.string().min(1) }),
	z.strictObject({ effort: z.string().min(1) }),
	z.strictObject({ team: z.string() }),
]);
export type CloudSettingChange = z.infer<typeof cloudSettingChange>;

export interface CloudSessionListPage {
	sessions: CloudSessionSummary[];
	next_cursor: string | null;
}

export interface CreateCloudSessionInput {
	client_request_id: string;
	prompt?: string;
	images?: readonly unknown[];
	model?: string;
	compute_mode: CloudComputeMode;
	repo_url?: string;
	repo_sha?: string;
	budget_usd?: number;
	allow_on_demand_fallback?: boolean;
	idle_timeout_seconds?: number;
}

export interface CreateCloudSessionResult {
	session_id: string;
	status: string;
	compute_mode: CloudComputeMode;
	pool?: string;
	stream_url?: string;
}

export interface CloudSteerResult {
	accepted: boolean;
	queued: boolean;
	status: string;
	command_id: string;
}

/* ------------------------------------------------------------- UUID helper */

/** UUIDv4 for `request_id` / `Idempotency-Key` (dedup keys, never secrets). */
export function cloudRequestId(): string {
	const cryptoObj = globalThis.crypto as Crypto | undefined;
	if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
		return cryptoObj.randomUUID();
	}
	const bytes = new Uint8Array(16);
	if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
		cryptoObj.getRandomValues(bytes);
	} else {
		for (let i = 0; i < bytes.length; i += 1) {
			bytes[i] = Math.floor(Math.random() * 256);
		}
	}
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
	return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex
		.slice(6, 8)
		.join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

/* ------------------------------------------------------------ byte streams */

export interface CloudByteStream {
	reader: ReadableStreamDefaultReader<Uint8Array>;
	release: () => Promise<void>;
}

export interface XhrLike {
	open(method: string, url: string): void;
	setRequestHeader(name: string, value: string): void;
	send(body?: string | null): void;
	abort(): void;
	getResponseHeader?(name: string): string | null;
	readonly responseURL?: string;
	readonly readyState: number;
	readonly status: number;
	readonly responseText: string;
	onreadystatechange: (() => void) | null;
	onerror: (() => void) | null;
	ontimeout: (() => void) | null;
	onabort: (() => void) | null;
}

export interface CloudClientDeps {
	/** Required for requests_v1. Other Cloud clients (e.g. the outbox) cannot dispatch decisions. */
	ownsRequestGrant?: () => boolean;
	accessToken: (options?: { force?: boolean }) => Promise<string | null>;
	fetchImpl?: typeof globalThis.fetch;
	baseUrl?: string;
	/**
	 * Explicit test/harness origin override. Without this flag, Bearer tokens
	 * are bound strictly to `https://api.radienthq.com` — `baseUrl` alone never
	 * authorizes sending credentials to another origin or cleartext http.
	 */
	allowedOrigin?: string;
	/** Per-JSON-request total deadline. Streams bound only header-open. */
	timeoutMs?: number;
	streamOpenTimeoutMs?: number;
	/** Injected in tests; defaults to global XMLHttpRequest when present. */
	xhrFactory?: () => XhrLike;
}

const DEFAULT_JSON_TIMEOUT_MS = 20_000;
const DEFAULT_STREAM_OPEN_TIMEOUT_MS = 15_000;

function queryString(
	query?: Record<string, string | number | boolean | undefined>,
): string {
	if (!query) return "";
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(query)) {
		if (value === undefined) continue;
		params.set(key, String(value));
	}
	const text = params.toString();
	return text ? `?${text}` : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** House `{msg, result}` envelope unwrap (bare object tolerated defensively). */
function unwrapResult(body: unknown): unknown {
	const record = asRecord(body);
	if (record && "result" in record) return record.result;
	return body;
}

function parseWith<T>(schema: z.ZodType<T>, value: unknown): T {
	const parsed = schema.safeParse(value);
	if (!parsed.success) {
		throw new CloudError({ kind: "malformed" });
	}
	return parsed.data;
}

function resolveXhrFactory(deps: CloudClientDeps): (() => XhrLike) | undefined {
	if (deps.xhrFactory) return deps.xhrFactory;
	const ctor = (globalThis as { XMLHttpRequest?: new () => XhrLike })
		.XMLHttpRequest;
	if (typeof ctor === "function") return () => new ctor();
	return undefined;
}

/**
 * Incremental `XMLHttpRequest` `readyState === 3` transport adapted to a
 * `ReadableStream<Uint8Array>` so Hermes builds whose `fetch` buffers SSE bodies
 * still feed `SseFrameReader` chunk by chunk (RFC §12 item 5 fallback).
 */
export function openXhrByteStream(
	factory: () => XhrLike,
	url: string,
	token: string,
	signal: AbortSignal | undefined,
	openTimeoutMs: number,
	allowedOrigin?: string,
): Promise<CloudByteStream> {
	// Validate before constructing/opening XHR so a hostile URL never sees a token.
	const expectedOrigin = (
		allowedOrigin !== undefined
			? assertAllowedCloudUrl(url, { allowedOrigin })
			: assertAllowedCloudUrl(url)
	).origin;
	return new Promise<CloudByteStream>((resolve, reject) => {
		const xhr = factory();
		let settled = false;
		let released = false;
		let lastIndex = 0;
		let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
			null;
		let stream: ReadableStream<Uint8Array> | null = null;
		const encoder = new TextEncoder();

		const responseOriginMatches = (): boolean => {
			const finalUrl = xhr.responseURL;
			if (typeof finalUrl !== "string" || finalUrl === "") return true;
			try {
				return new URL(finalUrl).origin === expectedOrigin;
			} catch {
				return false;
			}
		};

		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener("abort", onAbort);
			signal?.removeEventListener("abort", onEarlyAbort);
			try {
				xhr.abort();
			} catch {
				// Already torn down.
			}
			reject(new CloudError({ kind: "transport" }));
		}, openTimeoutMs);

		const release = async () => {
			if (released) return;
			released = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			signal?.removeEventListener("abort", onEarlyAbort);
			try {
				xhr.abort();
			} catch {
				// Safe to call on an aborted handle.
			}
			try {
				controllerRef?.close();
			} catch {
				// Stream already closed or errored.
			}
		};

		function onAbort() {
			void release();
		}

		// Before headers arrive there is no stream reader to close: an external
		// abort must tear down the socket and reject immediately rather than sit
		// pending until headers or openTimeoutMs (and `release` alone never rejects).
		function onEarlyAbort() {
			if (settled || released) return;
			settled = true;
			released = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onEarlyAbort);
			try {
				xhr.abort();
			} catch {
				// Already torn down.
			}
			reject(new CloudError({ kind: "transport" }));
		}

		stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controllerRef = controller;
			},
			cancel() {
				void release();
			},
		});

		const pump = () => {
			if (released || controllerRef === null) return;
			if (!responseOriginMatches()) {
				failStream("transport", xhr.status);
				return;
			}
			const text = xhr.responseText ?? "";
			if (text.length > lastIndex) {
				const delta = text.slice(lastIndex);
				lastIndex = text.length;
				controllerRef.enqueue(encoder.encode(delta));
			}
		};

		function failStream(kind: CloudErrorKind, status?: number | null) {
			if (released) return;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			signal?.removeEventListener("abort", onEarlyAbort);
			const error = new CloudError({ kind, status });
			if (!settled) {
				settled = true;
				released = true;
				try {
					xhr.abort();
				} catch {
					// Already torn down.
				}
				reject(error);
				return;
			}
			released = true;
			try {
				controllerRef?.error(error);
			} catch {
				// Already closed.
			}
		}

		xhr.onreadystatechange = () => {
			if (released) return;
			if (xhr.readyState >= 2 && !settled) {
				clearTimeout(timer);
				signal?.removeEventListener("abort", onEarlyAbort);
				if (!responseOriginMatches()) {
					settled = true;
					released = true;
					try {
						xhr.abort();
					} catch {
						// Ignore abort failure on a redirected request.
					}
					reject(
						new CloudError({ kind: "transport", status: xhr.status || null }),
					);
					return;
				}
				if (xhr.status < 200 || xhr.status >= 300) {
					settled = true;
					let fields: { code: string | null; limit: number | null } = {
						code: null,
						limit: null,
					};
					try {
						fields = errorBodyFields(JSON.parse(xhr.responseText || "null"));
					} catch {
						// Non-JSON body: classify by HTTP status alone.
					}
					let retryAfterRaw: string | null = null;
					try {
						retryAfterRaw = xhr.getResponseHeader?.("retry-after") ?? null;
					} catch {
						retryAfterRaw = null;
					}
					const error = new CloudError({
						kind: cloudErrorKind(xhr.status, fields.code),
						status: xhr.status,
						code: fields.code,
						retryAfterMs: retryAfterMsFromValue(retryAfterRaw),
						limit: fields.limit,
					});
					try {
						xhr.abort();
					} catch {
						// Ignore abort failure on an already refused request.
					}
					released = true;
					reject(error);
					return;
				}
				if (signal?.aborted) {
					settled = true;
					released = true;
					try {
						xhr.abort();
					} catch {
						// Already aborted.
					}
					reject(new CloudError({ kind: "transport" }));
					return;
				}
				settled = true;
				signal?.addEventListener("abort", onAbort, { once: true });
				if (signal?.aborted) {
					void release();
					return;
				}
				if (stream === null) {
					void release();
					reject(new CloudError({ kind: "transport" }));
					return;
				}
				resolve({ reader: stream.getReader(), release });
			}
			if (xhr.readyState >= 3) pump();
			if (xhr.readyState === 4 && !released) {
				pump();
				const controller = controllerRef;
				released = true;
				signal?.removeEventListener("abort", onAbort);
				try {
					controller?.close();
				} catch {
					// Already closed.
				}
			}
		};
		xhr.onerror = () => failStream("transport");
		xhr.ontimeout = () => failStream("transport");
		xhr.onabort = () => {
			if (!released) failStream("transport");
		};

		if (signal?.aborted) {
			clearTimeout(timer);
			settled = true;
			released = true;
			signal?.removeEventListener("abort", onAbort);
			reject(new CloudError({ kind: "transport" }));
			return;
		}
		signal?.addEventListener("abort", onEarlyAbort, { once: true });
		if (signal?.aborted) {
			onEarlyAbort();
			return;
		}
		try {
			xhr.open("GET", url);
			xhr.setRequestHeader("Accept", "text/event-stream");
			xhr.setRequestHeader("Cache-Control", "no-cache");
			xhr.setRequestHeader("Authorization", `Bearer ${token}`);
			xhr.send();
		} catch {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onEarlyAbort);
			settled = true;
			released = true;
			reject(new CloudError({ kind: "transport" }));
		}
	});
}

/**
 * `fetch` streaming with automatic fallback to incremental XHR when `fetch`
 * resolves headers without a readable byte body (Hermes buffered-body shape).
 * Retries ONCE after `accessToken({force: true})` on an initial `401` only.
 */
export async function openCloudByteStream(
	deps: CloudClientDeps,
	path: string,
	options: { signal?: AbortSignal } = {},
): Promise<CloudByteStream> {
	const base = (deps.baseUrl ?? RADIENT_CLOUD_ORIGIN).replace(
		TRAILING_SLASHES,
		"",
	);
	const rawUrl =
		path.startsWith("http://") || path.startsWith("https://")
			? path
			: `${base}${path.startsWith("/") ? "" : "/"}${path}`;
	// Enforce https + allowed origin BEFORE any token fetch or network open.
	const url = assertAllowedCloudUrl(rawUrl, deps).toString();
	const openTimeoutMs =
		deps.streamOpenTimeoutMs ?? DEFAULT_STREAM_OPEN_TIMEOUT_MS;
	const fetchImpl = deps.fetchImpl ?? globalThis.fetch?.bind(globalThis);

	const openOnce = async (
		token: string,
	): Promise<{
		stream?: CloudByteStream;
		status: number;
		response?: Response;
	}> => {
		if (!fetchImpl) return { status: 0 };
		const controller = new AbortController();
		let timedOut = false;
		let handedOff = false;
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, openTimeoutMs);
		const forward = () => controller.abort();
		if (options.signal?.aborted) controller.abort();
		else options.signal?.addEventListener("abort", forward, { once: true });
		try {
			const response = await fetchImpl(url, {
				method: "GET",
				headers: {
					accept: "text/event-stream",
					"cache-control": "no-cache",
					authorization: `Bearer ${token}`,
				},
				credentials: "omit",
				redirect: "manual",
				signal: controller.signal,
			});
			clearTimeout(timer);
			if (isRedirectResponse(response)) {
				throw new CloudError({
					kind: "transport",
					status: response.status || null,
				});
			}
			if (response.status >= 200 && response.status < 300) {
				const body = response.body;
				if (body && typeof body.getReader === "function") {
					let cancelled = false;
					const reader = body.getReader();
					handedOff = true;
					return {
						status: response.status,
						stream: {
							reader,
							release: async () => {
								if (cancelled) return;
								cancelled = true;
								options.signal?.removeEventListener("abort", forward);
								try {
									await reader.cancel();
								} catch {
									// Already ended.
								}
								try {
									controller.abort();
								} catch {
									// Already aborted.
								}
								try {
									reader.releaseLock();
								} catch {
									// Already released.
								}
							},
						},
					};
				}
				// Headers arrived but no byte stream: release and use XHR fallback.
				await response.body?.cancel().catch(() => undefined);
				return { status: response.status, response };
			}
			return { status: response.status, response };
		} catch (cause) {
			clearTimeout(timer);
			if (isCloudError(cause)) throw cause;
			if (options.signal?.aborted) {
				throw new CloudError({ kind: "transport", status: null });
			}
			// Transport failure before headers: try XHR when configured (Hermes).
			void cause;
			return { status: timedOut ? 0 : -1 };
		} finally {
			if (!handedOff) {
				options.signal?.removeEventListener("abort", forward);
			}
		}
	};

	let token = await deps.accessToken();
	if (!token) throw new CloudError({ kind: "sign_in", status: 401 });

	let attempt = await openOnce(token);
	if (attempt.status === 401) {
		token = (await deps.accessToken({ force: true })) ?? "";
		if (!token) throw new CloudError({ kind: "sign_in", status: 401 });
		attempt = await openOnce(token);
		if (attempt.status === 401) {
			throw new CloudError({ kind: "sign_in", status: 401 });
		}
	}

	if (attempt.stream) return attempt.stream;
	if (
		(attempt.status >= 200 && attempt.status < 300) ||
		attempt.status === -1 ||
		attempt.status === 0
	) {
		const xhrFactory = resolveXhrFactory(deps);
		if (xhrFactory) {
			try {
				return await openXhrByteStream(
					xhrFactory,
					url,
					token,
					options.signal,
					openTimeoutMs,
					deps.allowedOrigin,
				);
			} catch (cause) {
				if (
					isCloudError(cause) &&
					cause.status !== null &&
					cause.kind !== "transport"
				) {
					if (cause.status === 401) {
						// One XHR-level 401 refresh only if fetch never got a 401 answer.
						const fresh = await deps.accessToken({ force: true });
						if (fresh) {
							return openXhrByteStream(
								xhrFactory,
								url,
								fresh,
								options.signal,
								openTimeoutMs,
								deps.allowedOrigin,
							);
						}
					}
				}
				throw cause;
			}
		}
	}
	if (attempt.response) throw await errorFromResponse(attempt.response);
	throw new CloudError({ kind: "unreachable", status: attempt.status || null });
}

/* --------------------------------------------------------------- API surface */

export function createCloudClient(deps: CloudClientDeps) {
	const rawBase = (deps.baseUrl ?? RADIENT_CLOUD_ORIGIN).replace(
		TRAILING_SLASHES,
		"",
	);
	const validatedBase = assertAllowedCloudUrl(rawBase, deps);
	const base = `${validatedBase.origin}${validatedBase.pathname.replace(
		TRAILING_SLASHES,
		"",
	)}`;
	const timeoutMs = deps.timeoutMs ?? DEFAULT_JSON_TIMEOUT_MS;

	async function request(
		method: string,
		path: string,
		options: {
			body?: unknown;
			/** Request decisions have bare receipts and are never replayable. */
			cloudRequest?: true;
			currentOffer?: () => boolean;
			query?: Record<string, string | number | boolean | undefined>;
			headers?: Record<string, string>;
			signal?: AbortSignal;
		} = {},
	): Promise<{ result: unknown; status: number }> {
		const url = `${base}${RADIENT_CLOUD_PATH}${path}${queryString(options.query)}`;
		assertAllowedCloudUrl(url, deps);

		let receipt: unknown;
		const once = async (token: string): Promise<Response> => {
			if (options.cloudRequest && !deps.ownsRequestGrant?.())
				throw new CloudError({ kind: "sign_in", status: 401 });
			// Token acquisition may outlive a capability, a single offer or Stop.
			if (
				options.cloudRequest &&
				(options.signal?.aborted ||
					(method === "POST" && !options.currentOffer?.()))
			)
				throw new CloudError({ kind: "transport" });
			const fetchImpl = deps.fetchImpl ?? globalThis.fetch?.bind(globalThis);
			if (!fetchImpl) throw new CloudError({ kind: "transport" });
			const controller = new AbortController();
			let timedOut = false;
			const timer = setTimeout(() => {
				timedOut = true;
				controller.abort();
			}, timeoutMs);
			const forward = () => controller.abort();
			if (options.signal?.aborted) controller.abort();
			else options.signal?.addEventListener("abort", forward, { once: true });
			try {
				const response = await fetchImpl(url, {
					method,
					headers: {
						accept: "application/json",
						authorization: `Bearer ${token}`,
						...(options.body !== undefined
							? { "content-type": "application/json" }
							: {}),
						...(options.cloudRequest ? { "cache-control": "no-store" } : {}),
						...(options.headers ?? {}),
					},
					...(options.body !== undefined
						? { body: JSON.stringify(options.body) }
						: {}),
					credentials: "omit",
					redirect: options.cloudRequest ? "error" : "manual",
					...(options.cloudRequest ? { cache: "no-store" as const } : {}),
					signal: controller.signal,
				});
				if (
					isRedirectResponse(response) ||
					(options.cloudRequest &&
						(response.redirected || (response.url && response.url !== url)))
				) {
					throw new CloudError({
						kind: "transport",
						status: response.status || null,
					});
				}
				// Keep the abort + deadline through the receipt body, not just headers.
				if (options.cloudRequest && !response.ok)
					throw new CloudError({
						kind: cloudErrorKind(response.status, null),
						status: response.status,
					});
				if (options.cloudRequest && response.ok) {
					const data = await response.arrayBuffer();
					if (!deps.ownsRequestGrant?.())
						throw new CloudError({ kind: "sign_in", status: 401 });
					if (controller.signal.aborted)
						throw new CloudError({ kind: "transport" });
					try {
						receipt = parseRequestJson(
							new TextDecoder("utf-8", { fatal: true }).decode(data),
						);
					} catch {
						throw new CloudError({
							kind: "malformed",
							status: response.status,
						});
					}
				}
				return response;
			} catch (fetchCause) {
				if (isCloudError(fetchCause)) throw fetchCause;
				if (options.signal?.aborted) {
					throw new CloudError({ kind: "transport" });
				}
				throw new CloudError({
					kind: timedOut ? "unreachable" : "transport",
					status: 0,
				});
			} finally {
				clearTimeout(timer);
				options.signal?.removeEventListener("abort", forward);
			}
		};

		const token = await deps.accessToken();
		if (!token) throw new CloudError({ kind: "sign_in", status: 401 });
		let response: Response;
		try {
			response = await once(token);
		} catch (cause) {
			if (isCloudError(cause)) throw cause;
			throw new CloudError({ kind: "transport", status: 0 });
		}
		if (!options.cloudRequest && response.status === 401) {
			// ONE refresh after a 401; a second 401 is sign-in state, never a loop.
			const fresh = await deps.accessToken({ force: true });
			if (!fresh) throw new CloudError({ kind: "sign_in", status: 401 });
			response = await once(fresh);
		}
		if (response.status < 200 || response.status >= 300) {
			throw await errorFromResponse(response);
		}
		if (options.cloudRequest)
			return { result: receipt, status: response.status };
		if (response.status === 204)
			return { result: null, status: response.status };
		let body: unknown;
		try {
			body = await response.json();
		} catch {
			throw new CloudError({ kind: "malformed", status: response.status });
		}
		return { result: unwrapResult(body), status: response.status };
	}

	return {
		requests: cloudRequestApi(request),
		capacity: async (
			options: { signal?: AbortSignal } = {},
		): Promise<CloudCapacity> => {
			const { result } = await request("GET", "/capacity", {
				signal: options.signal,
			});
			return parseWith(cloudCapacitySchema, result);
		},

		listSessions: async (
			options: {
				cursor?: string;
				limit?: number;
				include_archived?: boolean;
				signal?: AbortSignal;
			} = {},
		): Promise<CloudSessionListPage> => {
			const { result } = await request("GET", "/sessions", {
				query: {
					cursor: options.cursor,
					limit: options.limit,
					include_archived: options.include_archived,
				},
				signal: options.signal,
			});
			const parsed = parseWith(capacityListResultSchema, result);
			return {
				sessions: parsed.sessions,
				next_cursor: parsed.next_cursor ?? null,
			};
		},

		sessionSettings: async (sessionId: string, signal?: AbortSignal) => {
			const { result } = await request(
				"GET",
				`/sessions/${sessionSegment(sessionId)}/settings`,
				{ signal },
			);
			return parseWith(cloudSettingsSchema, result);
		},

		changeSessionSetting: async (
			sessionId: string,
			change: CloudSettingChange,
			signal?: AbortSignal,
		) => {
			// One typed operation only. No definition imports, slash, wake, or
			// automatic resubmission on an uncertain acknowledgement.
			const requestId = cloudRequestId();
			const { result } = await request(
				"PATCH",
				`/sessions/${sessionSegment(sessionId)}/settings`,
				{
					body: {
						...parseWith(cloudSettingChange, change),
						request_id: requestId,
					},
					signal,
				},
			);
			return parseWith(
				z.object({ ok: z.literal(true), request_id: z.literal(requestId) }),
				result,
			);
		},

		getSession: async (
			sessionId: string,
			options: { signal?: AbortSignal } = {},
		): Promise<CloudSessionSummary> => {
			const { result } = await request(
				"GET",
				`/sessions/${sessionSegment(sessionId)}`,
				{ signal: options.signal },
			);
			const record = asRecord(result);
			const row = record && "session" in record ? record.session : result;
			const summary = parseWith(cloudSessionSummarySchema, row);
			if (summary.session_id !== bareCloudPathId(sessionId))
				throw new CloudError({ kind: "malformed" });
			return summary;
		},

		/**
		 * Transcript mirror read. Returns the raw normalized entry records plus
		 * `has_more`/`next_cursor`; `cloud-endpoints.ts` maps entries onto the
		 * mobile `TranscriptEntry` wire schema.
		 */
		history: async (
			sessionId: string,
			options: { cursor?: string; limit?: number; signal?: AbortSignal } = {},
		): Promise<{
			entries: Record<string, unknown>[];
			has_more: boolean;
			next_cursor: string | null;
			events: Record<string, unknown>[];
		}> => {
			const { result } = await request(
				"GET",
				`/sessions/${sessionSegment(sessionId)}/history`,
				{
					query: {
						// Server contract names page cursor `cursor`; mobile passes `before`.
						// Never send cursor="" back: P3 treats "" as page 1, so a last-page
						// cursor normalised to null must not be re-queried at all.
						cursor:
							typeof options.cursor === "string" && options.cursor.trim() !== ""
								? options.cursor
								: undefined,
						limit: options.limit,
					},
					signal: options.signal,
				},
			);
			const record = asRecord(result) ?? {};
			const rawEntries =
				(Array.isArray(record.entries) && record.entries) ||
				(Array.isArray(record.messages) && record.messages) ||
				(Array.isArray(record.messages_tail) && record.messages_tail) ||
				(Array.isArray(record.events) && record.events) ||
				(Array.isArray(result) && result) ||
				[];
			const entries = rawEntries
				.map(asRecord)
				.filter((item): item is Record<string, unknown> => item !== null);
			const rawCursor =
				typeof record.next_cursor === "string"
					? record.next_cursor
					: typeof record.cursor === "string"
						? record.cursor
						: null;
			const nextCursor =
				rawCursor !== null && rawCursor.trim() !== "" ? rawCursor : null;
			// Server invariant: has_more IFF next_cursor != "". Keeping client
			// has_more tied to a non-empty cursor prevents an endless page-1 loop
			// even if an older server echoes has_more:true alongside "".
			const hasMore = nextCursor !== null;
			const events = (Array.isArray(record.events) ? record.events : [])
				.map(asRecord)
				.filter((item): item is Record<string, unknown> => item !== null);
			return {
				entries,
				has_more: hasMore,
				next_cursor: nextCursor,
				events,
			};
		},

		createSession: async (
			input: CreateCloudSessionInput,
			options: { signal?: AbortSignal } = {},
		): Promise<CreateCloudSessionResult> => {
			if (input.images && input.images.length > 0) {
				// Match server pre-insert refusal without spending a round-trip.
				throw new CloudError({
					kind: "cloud_images_unsupported",
					status: 400,
					code: "cloud_images_unsupported",
				});
			}
			// P3 decodes create with DisallowUnknownFields: only its exact JSON
			// tags may appear here (cross-lane contract §1). `prompt` is omitted
			// when empty (draft prewarm, or first prompt sent via /steer after
			// uploads), and `model` only when a concrete non-empty id is known
			// (server defaults concrete model when omitted/empty).
			const clientRequestId = input.client_request_id.trim().toLowerCase();
			const body: Record<string, unknown> = {
				client_request_id: clientRequestId,
				compute_mode: input.compute_mode,
			};
			if (typeof input.prompt === "string" && input.prompt.trim() !== "") {
				body.prompt = input.prompt;
			}
			if (typeof input.model === "string" && input.model.trim() !== "") {
				body.model = input.model.trim();
			}
			if (input.repo_url !== undefined) body.repo_url = input.repo_url;
			if (input.repo_sha !== undefined) body.repo_sha = input.repo_sha;
			if (input.budget_usd !== undefined) body.budget_usd = input.budget_usd;
			if (input.allow_on_demand_fallback !== undefined) {
				body.allow_on_demand_fallback = input.allow_on_demand_fallback;
			}
			if (
				input.idle_timeout_seconds !== undefined &&
				Number.isFinite(input.idle_timeout_seconds)
			) {
				body.idle_timeout_seconds = input.idle_timeout_seconds;
			}
			const { result } = await request("POST", "/sessions", {
				body,
				headers: { "Idempotency-Key": clientRequestId },
				signal: options.signal,
			});
			const parsed = parseWith(
				z.looseObject({
					session_id: z.string().min(1),
					status: z.string(),
					compute_mode: z.enum(["cheap", "fast"]),
					pool: z.string().optional(),
					stream_url: z.string().optional(),
				}),
				result,
			);
			return parsed;
		},

		prepare: async (
			input: { compute_mode: CloudComputeMode; client_request_id?: string },
			options: { signal?: AbortSignal } = {},
		): Promise<{
			session_id: string;
			status: string;
			compute_mode: CloudComputeMode;
		}> => {
			const { result } = await request("POST", "/prepare", {
				body: input,
				signal: options.signal,
			});
			return parseWith(
				z.looseObject({
					session_id: z.string().min(1),
					status: z.string(),
					compute_mode: z.enum(["cheap", "fast"]),
				}),
				result,
			);
		},

		steer: async (
			sessionId: string,
			input: { text: string; request_id: string; images?: readonly unknown[] },
			options: { signal?: AbortSignal } = {},
		): Promise<CloudSteerResult> => {
			if (input.images && input.images.length > 0) {
				throw new CloudError({
					kind: "cloud_images_unsupported",
					status: 400,
					code: "cloud_images_unsupported",
				});
			}
			const { result } = await request(
				"POST",
				`/sessions/${sessionSegment(sessionId)}/steer`,
				{
					body: { text: input.text, request_id: input.request_id },
					signal: options.signal,
				},
			);
			return parseWith(
				z.looseObject({
					accepted: z.boolean(),
					queued: z.boolean().default(false),
					status: z.string().default("running"),
					command_id: z.string().default(input.request_id),
				}),
				result,
			);
		},

		wake: async (
			sessionId: string,
			options: { signal?: AbortSignal } = {},
		): Promise<{ status: string }> => {
			const { result } = await request(
				"POST",
				`/sessions/${sessionSegment(sessionId)}/wake`,
				{ body: {}, signal: options.signal },
			);
			const record = asRecord(result);
			return {
				status:
					typeof record?.status === "string" ? record.status : "provisioning",
			};
		},

		stop: async (
			sessionId: string,
			mode: "interrupt" | "hibernate",
			options: { signal?: AbortSignal } = {},
		): Promise<{ status: string }> => {
			const { result } = await request(
				"POST",
				`/sessions/${sessionSegment(sessionId)}/stop`,
				{ body: { mode }, signal: options.signal },
			);
			const record = asRecord(result);
			return {
				status: typeof record?.status === "string" ? record.status : "running",
			};
		},

		patchSession: async (
			sessionId: string,
			patch: {
				pinned?: boolean;
				title?: string;
				compute_mode?: CloudComputeMode;
				idle_timeout_seconds?: number;
			},
			options: { signal?: AbortSignal } = {},
		): Promise<CloudSessionSummary> => {
			const { result } = await request(
				"PATCH",
				`/sessions/${sessionSegment(sessionId)}`,
				{ body: patch, signal: options.signal },
			);
			const record = asRecord(result);
			const row = record && "session" in record ? record.session : result;
			return parseWith(cloudSessionSummarySchema, row);
		},

		/**
		 * `Switch to Faster` on a SLEEPING row: PATCH compute_mode first (must
		 * return 200 from SLEEPING), then explicit `/wake` so the new segment
		 * launches on on-demand `fast` capacity. Never wakes if PATCH refused.
		 */
		switchToFasterAndWake: async (
			sessionId: string,
			options: { signal?: AbortSignal } = {},
		): Promise<{ status: string }> => {
			await request("PATCH", `/sessions/${sessionSegment(sessionId)}`, {
				body: { compute_mode: "fast" },
				signal: options.signal,
			});
			const { result } = await request(
				"POST",
				`/sessions/${sessionSegment(sessionId)}/wake`,
				{ body: {}, signal: options.signal },
			);
			const record = asRecord(result);
			return {
				status:
					typeof record?.status === "string" ? record.status : "provisioning",
			};
		},

		uploadFile: async (
			sessionId: string,
			input: { path: string; content_base64: string },
			options: { signal?: AbortSignal } = {},
		): Promise<{
			ok: boolean;
			path?: string;
			size?: number;
			sha256?: string;
		}> => {
			const normalized = validateCloudUpload(input);
			const { result } = await request(
				"POST",
				`/sessions/${sessionSegment(sessionId)}/files/upload`,
				{
					body: normalized,
					signal: options.signal,
				},
			);
			return parseWith(
				z.looseObject({
					ok: z.boolean(),
					path: z.string().optional(),
					size: z.number().optional(),
					sha256: z.string().optional(),
				}),
				result,
			);
		},

		deleteSession: async (
			sessionId: string,
			options: { signal?: AbortSignal } = {},
		): Promise<{ deleted: boolean }> => {
			const { result } = await request(
				"DELETE",
				`/sessions/${sessionSegment(sessionId)}`,
				{ signal: options.signal },
			);
			const record = asRecord(result);
			return { deleted: record?.deleted !== false };
		},

		/** Radient Pass model list on `api.radienthq.com/v1/models` (not `/cloud/*`). */
		listModels: async (
			options: { signal?: AbortSignal } = {},
		): Promise<{ selector: string; label: string }[]> => {
			const fetchImpl = deps.fetchImpl ?? globalThis.fetch?.bind(globalThis);
			if (!fetchImpl) return [];
			const modelsUrl = assertAllowedCloudUrl(
				`${base}/v1/models`,
				deps,
			).toString();
			const run = async (token: string) =>
				fetchImpl(modelsUrl, {
					method: "GET",
					headers: {
						accept: "application/json",
						authorization: `Bearer ${token}`,
					},
					credentials: "omit",
					redirect: "manual",
					signal: options.signal,
				}).then((res) => {
					if (isRedirectResponse(res)) {
						throw new CloudError({
							kind: "transport",
							status: res.status || null,
						});
					}
					return res;
				});
			const token = await deps.accessToken();
			if (!token) return [];
			let response = await run(token);
			if (response.status === 401) {
				const fresh = await deps.accessToken({ force: true });
				if (!fresh) return [];
				response = await run(fresh);
			}
			if (!response.ok) return [];
			const body: unknown = await response.json();
			const record = asRecord(body);
			const unwrapped = unwrapResult(body);
			const unwrappedRecord = asRecord(unwrapped);
			const list =
				(Array.isArray(unwrappedRecord?.data) && unwrappedRecord.data) ||
				(Array.isArray(unwrappedRecord?.models) && unwrappedRecord.models) ||
				(Array.isArray(record?.data) && record.data) ||
				(Array.isArray(unwrapped) && unwrapped) ||
				[];
			const out: { selector: string; label: string }[] = [];
			for (const item of list) {
				const r = asRecord(item);
				if (!r) continue;
				const id =
					(typeof r.id === "string" && r.id) ||
					(typeof r.selector === "string" && r.selector) ||
					null;
				if (!id) continue;
				const label =
					(typeof r.label === "string" && r.label) ||
					(typeof r.name === "string" && r.name) ||
					id;
				out.push({ selector: id, label });
			}
			return out;
		},

		openStream: (
			sessionId: string,
			options: { signal?: AbortSignal } = {},
		): Promise<CloudByteStream> =>
			openCloudByteStream(
				deps,
				`${RADIENT_CLOUD_PATH}/sessions/${sessionSegment(sessionId)}/stream`,
				options,
			),
	};
}

export type CloudClient = ReturnType<typeof createCloudClient>;
