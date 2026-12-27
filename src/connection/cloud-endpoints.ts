/**
 * `RelayEndpoints` implementation over Radient Cloud control-plane routes
 * (`https://api.radienthq.com/v1/remote-compute/cloud`, RFC §5 / §5.1).
 *
 * Why an adapter at this boundary: `useSessionRuntime`, `useComposer`,
 * `HistoryWindow`, `Outbox` and `sendCommand` all consume the `RelayEndpoints`
 * seam. Implementing that seam here gives cloud conversations the EXACT same
 * durable outbox, optimistic echo, SSE reconnect fence and history window as
 * local conversations — no parallel transcript runtime, and no local daemon
 * origin or cookie ever touched.
 *
 * Wire mapping (RFC §5, §5.1):
 * - `command` `prompt`/`steer` → `POST /cloud/sessions/:sid/steer` with
 *   `{text, request_id: command_id}` (the one queue of truth `cloud_session_commands`
 *   starts idle turns and queues busy steers FIFO; images rejected locally with
 *   typed `cloud_images_unsupported` before network).
 * - `command` `abort`/`cancel` → `POST /cloud/sessions/:sid/stop`
 *   `{mode: "interrupt"}` (RFC §5: `/interrupt` route does not exist).
 * - `sessionStream` → `GET /cloud/sessions/:sid/stream` with Bearer OAuth token,
 *   incremental chunks (XHR `readyState === 3` on Hermes, fetch body otherwise)
 *   fed into the EXACT `SseFrameReader` from `src/relay/sse.ts`. Supports both
 *   §5.1 gateway `{type:"snapshot"|..., epoch, version}` frames AND raw runner
 *   daemon SSE `event: projection` / `projection_delta` frames (L277 proxy).
 * - Never touches `relayHeaders` or daemon cookies; `photoUploadAvailable` is
 *   `false` so attachments are disabled on cloud targets.
 */

import { parsePayload, safeParsePayload } from "@/contracts/parse";
import type { Payload } from "@/contracts/schemas";
import { t } from "@/i18n";
import type {
	CommandBody,
	HistoryPage,
	RelayEndpoints,
	RelayStream,
} from "@/relay/endpoints";
import { isRelayError, RelayError } from "@/relay/errors";
import {
	decodeFrame,
	type SseConnection,
	type SseFrame,
	SseFrameReader,
	type StreamStatus,
} from "@/relay/sse";
import type { CloudClientDeps } from "./cloud-client";
import {
	type CloudClient,
	type CloudComputeMode,
	CloudError,
	type CloudSessionSummary,
	isCloudError,
	openCloudByteStream,
	RADIENT_CLOUD_ORIGIN,
	RADIENT_CLOUD_PATH,
} from "./cloud-client";

type StreamOptions = Parameters<RelayEndpoints["sessionStream"]>[1];
type TranscriptEntry = Payload<"history">["entries"][number];

const TOOL_STATES = new Set([
	"composing",
	"queued",
	"running",
	"done",
	"failed",
	"interrupted",
]);

/** Lowercase status normalisation (`SLEEPING` prose == `hibernated` wire). */
export function normalizeCloudStatus(status: string): string {
	const s = status.trim().toLowerCase();
	if (s === "sleeping" || s === "hibernated") return "hibernated";
	return s;
}

export const isCloudSleepingRow = (status: string): boolean => {
	const s = normalizeCloudStatus(status);
	return s === "hibernated" || s === "capacity_unavailable";
};

/** Map a `CloudError` (or unknown failure) to the shared relay error taxonomy. */
export function cloudErrorToRelayError(cause: unknown): RelayError {
	if (isRelayError(cause)) return cause;
	if (cause instanceof CloudError || isCloudError(cause)) {
		const err = cause as CloudError;
		const message = t("mobile.cloud_session.refusal.generic");
		switch (err.kind) {
			case "sign_in":
				return new RelayError("relay-unauthorized", message, {
					status: 401,
					code: err.code ?? "unauthorized",
					detail: message,
					envelope: "clear",
					retry: "re-mint",
					surface: "sign-in",
				});
			case "insufficient_credits":
			case "billing_inactive":
			case "billing_exhausted_running":
				return new RelayError("rejected", message, {
					status: 402,
					code: err.code ?? err.kind,
					detail: message,
					envelope: "clear",
					retry: "never",
					retryable: false,
				});
			case "preview_not_enabled":
				return new RelayError("rejected", message, {
					status: 403,
					code: "preview_not_enabled",
					envelope: "clear",
					retry: "never",
					retryable: false,
				});
			case "capacity_unavailable":
			case "admission_unavailable":
				return new RelayError("gateway-refused", message, {
					status: err.status ?? 503,
					code: err.code ?? err.kind,
					envelope: "keep",
					retry: "after-backoff",
					retryAfterMs: err.retryAfterMs ?? undefined,
				});
			case "cloud_images_unsupported":
				return new RelayError(
					"rejected",
					t("mobile.cloud_session.images.unsupported"),
					{
						status: 400,
						code: "cloud_images_unsupported",
						detail: t("mobile.cloud_session.images.unsupported"),
						envelope: "clear",
						retry: "never",
						retryable: false,
					},
				);
			default:
				break;
		}
		if (err.status === 429) {
			return new RelayError("rate-limited", message, {
				status: 429,
				code: err.code ?? "rate_limited",
				envelope: "keep",
				retry: "after-backoff",
				retryAfterMs: err.retryAfterMs ?? undefined,
			});
		}
		if (err.kind === "transport" || err.kind === "unreachable") {
			return new RelayError("transport", message, {
				status: err.status ?? undefined,
				code: err.code ?? undefined,
				envelope: "keep",
				retry: "same-id",
			});
		}
		return new RelayError("rejected", message, {
			status: err.status ?? undefined,
			code: err.code ?? err.kind,
			envelope: "clear",
			retry: "never",
		});
	}
	if (cause instanceof Error && cause.name === "AbortError") {
		return new RelayError("transport", cause.message, { envelope: "keep" });
	}
	return new RelayError(
		"transport",
		t("mobile.cloud_session.refusal.generic"),
		{
			envelope: "keep",
		},
	);
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function entryText(raw: Record<string, unknown>): string {
	if (typeof raw.text === "string") return raw.text;
	if (typeof raw.content === "string") return raw.content;
	if (Array.isArray(raw.content)) {
		return raw.content
			.map((part) => {
				const p = asRecord(part);
				return p && typeof p.text === "string" ? p.text : "";
			})
			.join("");
	}
	return "";
}

/** Convert one server mirror row into a valid `transcriptEntry`, or `null`. */
function toTranscriptEntry(
	raw: Record<string, unknown>,
	sessionId: string,
	index: number,
): TranscriptEntry | null {
	const idRaw = raw.id ?? raw.entry_id ?? raw.message_id ?? raw.command_id;
	const id =
		typeof idRaw === "string" && idRaw.length > 0
			? idRaw
			: `${sessionId}-entry-${index}`;
	const roleRaw =
		typeof raw.kind === "string" && raw.kind
			? raw.kind
			: typeof raw.role === "string"
				? raw.role
				: typeof raw.type === "string"
					? raw.type
					: "assistant";
	const kind = roleRaw === "prompt" ? "user" : roleRaw;
	const toolStateRaw =
		typeof raw.tool_state === "string" ? raw.tool_state : "done";
	const candidate = {
		id,
		kind,
		text: entryText(raw),
		tool_call_id: typeof raw.tool_call_id === "string" ? raw.tool_call_id : "",
		tool_name: typeof raw.tool_name === "string" ? raw.tool_name : "",
		tool_state: TOOL_STATES.has(toolStateRaw) ? toolStateRaw : "done",
		summary: typeof raw.summary === "string" ? raw.summary : "",
		intent: typeof raw.intent === "string" ? raw.intent : "",
		diff_added: typeof raw.diff_added === "number" ? raw.diff_added : 0,
		diff_removed: typeof raw.diff_removed === "number" ? raw.diff_removed : 0,
		elapsed_s: typeof raw.elapsed_s === "number" ? raw.elapsed_s : 0,
		error: typeof raw.error === "string" ? raw.error : "",
		details: asRecord(raw.details) ?? {},
		images: Array.isArray(raw.images) ? raw.images : [],
		files: Array.isArray(raw.files) ? raw.files : [],
		videos: Array.isArray(raw.videos) ? raw.videos : [],
		final: raw.final !== false,
		text_complete: raw.text_complete !== false,
	};
	const parsed = safeParsePayload("history", {
		entries: [candidate],
		has_more: false,
	});
	return parsed.ok ? (parsed.data.entries[0] ?? null) : null;
}

export function normalizeCloudHistory(
	rawEntries: readonly Record<string, unknown>[],
	sessionId: string,
): TranscriptEntry[] {
	const out: TranscriptEntry[] = [];
	rawEntries.forEach((raw, index) => {
		const entry = toTranscriptEntry(raw, sessionId, index);
		if (entry) out.push(entry);
	});
	return out;
}

/** Build a schema-valid `sessionProjection` from summary + transcript rows. */
export function cloudProjectionFor(input: {
	sessionId: string;
	summary: CloudSessionSummary | null;
	entries: readonly TranscriptEntry[];
	version: number;
	streamingOverride?: boolean;
	activity?: string;
	modelSelector?: string;
}): Payload<"sessionProjection"> {
	const summary = input.summary;
	const status = summary ? normalizeCloudStatus(summary.status) : "running";
	const streaming =
		input.streamingOverride ??
		(status === "running" &&
			(summary?.turn_running === true ||
				summary?.streaming === true ||
				summary?.running === true));
	const modelSelector =
		input.modelSelector ??
		(typeof summary?.model === "string"
			? summary.model
			: summary?.model && typeof summary.model === "object"
				? String(
						(summary.model as Record<string, unknown>).selector ??
							(summary.model as Record<string, unknown>).id ??
							"",
					)
				: "");
	return parsePayload("sessionProjection", {
		session_id: input.sessionId,
		pid: 0,
		kind: "session",
		conversation_name: summary?.title ?? "",
		cwd: summary?.repo_label ?? "",
		model_label: modelSelector,
		model_selector: modelSelector,
		effort: "",
		effort_ladder: [],
		streaming,
		activity:
			input.activity ?? (status === "provisioning" ? "provisioning" : ""),
		activity_started_s: null,
		stop_reason: "",
		cut_off: false,
		queued_count: 0,
		ended: false,
		degraded: status === "failed",
		transcript: [...input.entries],
		todos: [],
		subagents: [],
		pending: null,
		pending_count: 0,
		usage: {},
		cumulative_parent_cost: null,
		child_costs: {},
		subagent_cost: null,
		subagent_cost_knowledge: null,
		cost_knowledge: "unavailable",
		context_tokens: null,
		context_window: null,
		context_is_estimate: null,
		version: input.version,
		attention: {},
	});
}

/** Parse `sessionStream` options into frames from raw `SseFrame`s. */
export function createCloudEndpoints(
	client: CloudClient,
	_deps?: Pick<CloudClientDeps, "fetchImpl" | "xhrFactory" | "baseUrl">,
): RelayEndpoints {
	// Per-session monotonic projection sequence so `ProjectionFence` accepts our
	// snapshots/deltas across reconnects within one `CloudEndpoints` lifetime.
	const projectionSeq = new Map<string, number>();
	const nextProjectionVersion = (sessionId: string): number => {
		const next = (projectionSeq.get(sessionId) ?? 0) + 1;
		projectionSeq.set(sessionId, next);
		return next;
	};

	const lastSummary = new Map<string, CloudSessionSummary>();
	const rememberSummary = (summary: CloudSessionSummary | null | undefined) => {
		if (summary?.session_id) lastSummary.set(summary.session_id, summary);
	};

	const unsupported = (): Promise<never> =>
		Promise.reject(
			new RelayError("rejected", t("mobile.cloud_session.refusal.generic"), {
				status: 400,
				code: "unsupported_on_cloud",
				envelope: "clear",
				retry: "never",
			}),
		);

	const streamSession = (
		sessionId: string,
		options: StreamOptions,
	): RelayStream => {
		let stopped = false;
		let currentEpoch: string | null = null;
		let lastEventVersion = 0;
		let sessionSummary: CloudSessionSummary | null =
			lastSummary.get(sessionId) ?? null;
		let entries: TranscriptEntry[] = [];
		let streaming: boolean | undefined;
		let activity = "";
		let connection: CloudSseConnection | null = null;

		const emitProjection = () => {
			if (stopped) return;
			const valid = safeParsePayload("sessionProjection", {
				...cloudProjectionFor({
					sessionId,
					summary: sessionSummary,
					entries,
					version: nextProjectionVersion(sessionId),
					streamingOverride: streaming,
					activity,
				}),
			});
			if (valid.ok) {
				options.onFrame({ kind: "projection", data: valid.data });
			}
		};

		const handleRawFrame = (raw: SseFrame) => {
			if (stopped) return;
			if (raw.event === "") return; // keepalive comment (15 s cloud heartbeat)

			// Raw daemon projection frame proxied by the gateway (RFC §5 L277).
			if (raw.event === "projection") {
				const decoded = decodeFrame(raw);
				if (decoded.kind === "projection") {
					const candidate = {
						...(decoded.data as Record<string, unknown>),
						session_id: sessionId,
						version: nextProjectionVersion(sessionId),
					};
					const valid = safeParsePayload("sessionProjection", candidate);
					if (valid.ok)
						options.onFrame({ kind: "projection", data: valid.data });
				}
				return;
			}
			// Ignore malformed/other daemon frames rather than tear down the stream.
			if (
				raw.event === "projection_delta" ||
				raw.event === "unchanged" ||
				raw.event === "location_prompt"
			) {
				return;
			}

			// §5.1 gateway envelope: `{type, epoch, version, ...}` in JSON data.
			let body: Record<string, unknown> | null = null;
			try {
				body = asRecord(JSON.parse(raw.data));
			} catch {
				body = null;
			}
			if (!body) return;
			const type = typeof body.type === "string" ? body.type : "";
			if (!type || type === "heartbeat") return;
			const epoch = typeof body.epoch === "string" ? body.epoch : null;
			const eventVersion =
				typeof body.version === "number" ? body.version : null;

			if (type === "snapshot") {
				currentEpoch = epoch;
				lastEventVersion = eventVersion ?? 1;
				const sum = asRecord(body.session);
				if (sum) {
					sessionSummary = normalizeSummaryLoose(sum, sessionId);
					rememberSummary(sessionSummary);
				}
				const tail = Array.isArray(body.messages_tail)
					? (body.messages_tail as Record<string, unknown>[])
					: [];
				entries = normalizeCloudHistory(tail, sessionId);
				streaming = undefined;
				activity = "";
				emitProjection();
				return;
			}

			// Deltas before first snapshot or from another epoch are ignored.
			if (currentEpoch === null) return;
			if (epoch !== null && epoch !== currentEpoch) return;
			if (eventVersion !== null && eventVersion !== lastEventVersion + 1) {
				// Version gap: reconnect for a fresh authoritative snapshot (§5.1).
				connection?.reconnect();
				return;
			}
			if (eventVersion !== null) lastEventVersion = eventVersion;

			switch (type) {
				case "message_delta": {
					const msg = asRecord(body.message) ?? body;
					const next = toTranscriptEntry(msg, sessionId, entries.length);
					if (next) {
						const idx = entries.findIndex((e) => e.id === next.id);
						if (idx >= 0) {
							const prev = entries[idx];
							const append =
								typeof body.delta_text === "string"
									? body.delta_text
									: typeof body.delta === "string"
										? body.delta
										: null;
							const text =
								append !== null ? `${prev?.text ?? ""}${append}` : next.text;
							entries = entries.map((e, i) =>
								i === idx ? { ...next, text } : e,
							);
						} else {
							entries = [...entries, next];
						}
					}
					emitProjection();
					break;
				}
				case "turn_status": {
					if (typeof body.streaming === "boolean") streaming = body.streaming;
					else if (typeof body.running === "boolean") streaming = body.running;
					else {
						const st = asRecord(body.turn);
						if (st && typeof st.streaming === "boolean")
							streaming = st.streaming;
					}
					if (typeof body.activity === "string") activity = body.activity;
					emitProjection();
					break;
				}
				case "session_status": {
					if (sessionSummary && typeof body.status === "string") {
						sessionSummary = { ...sessionSummary, status: body.status };
					}
					emitProjection();
					break;
				}
				default:
					// billing_warning / approval_request / queue_changed / restore_status
					// are non-fatal to the transcript projection.
					break;
			}
		};

		const connectionImpl = new CloudSseConnection(
			async (signal) => {
				currentEpoch = null;
				lastEventVersion = 0;
				try {
					return await client.openStream(sessionId, { signal });
				} catch (cause) {
					throw cloudErrorToRelayError(cause);
				}
			},
			handleRawFrame,
			(status) => options.onState?.(status),
			(error) => options.onError?.(error),
		);
		connection = connectionImpl;
		connectionImpl.start();

		// Also read initial summary + history so the transcript paints immediately
		// even before the gateway snapshot arrives (or when proxying deltas only).
		const abortInitial = new AbortController();
		options.signal?.addEventListener(
			"abort",
			() => {
				connectionImpl.stop();
			},
			{ once: true },
		);
		void (async () => {
			const [summaryRes, historyRes] = await Promise.allSettled([
				client.getSession(sessionId, { signal: abortInitial.signal }),
				client.history(sessionId, {
					limit: options.tail ?? 100,
					signal: abortInitial.signal,
				}),
			]);
			if (stopped) return;
			if (summaryRes.status === "fulfilled") {
				lastSummary.set(sessionId, summaryRes.value);
				if (!sessionSummary) sessionSummary = summaryRes.value;
			}
			if (
				historyRes.status === "fulfilled" &&
				entries.length === 0 &&
				historyRes.value.entries.length > 0
			) {
				entries = normalizeCloudHistory(historyRes.value.entries, sessionId);
			}
			emitProjection();
		})();

		return {
			// Only `.start()` on `connection` and `.stop()` on the handle are used
			// by `use-session` / `stream-linger`; both are implemented above.
			connection: connectionImpl as unknown as SseConnection,
			stop: () => {
				stopped = true;
				abortInitial.abort();
				connectionImpl.stop();
			},
		};
	};

	const impl = {
		history: async (
			sessionId: string,
			page: HistoryPage = {},
		): Promise<Payload<"history">> => {
			try {
				const res = await client.history(sessionId, {
					cursor: page.before,
					limit: page.limit,
					signal: page.signal,
				});
				return parsePayload("history", {
					entries: normalizeCloudHistory(res.entries, sessionId),
					has_more: res.has_more,
					inline_ui: page.inlineUi ? true : undefined,
				});
			} catch (cause) {
				throw cloudErrorToRelayError(cause);
			}
		},

		sessionStream: (sessionId: string, options: StreamOptions): RelayStream =>
			streamSession(sessionId, options),

		command: async (
			sessionId: string,
			body: CommandBody,
			options: {
				timeoutMs?: number;
				signal?: AbortSignal;
				beforeDispatch?: () => void;
			} = {},
		): Promise<Payload<"commandAck">> => {
			if (body.op === "prompt" || body.op === "steer") {
				// v1 cloud runs text only: refuse image/file/video attachments before
				// network or beforeDispatch so nothing is silently dropped on a runner.
				const raw = body as unknown as Record<string, unknown>;
				const hasMedia = ["images", "files", "videos"].some((k) => {
					const v = raw[k];
					return Array.isArray(v) && v.length > 0;
				});
				if (hasMedia) {
					throw new RelayError(
						"rejected",
						t("mobile.cloud_session.images.unsupported"),
						{
							status: 400,
							code: "cloud_images_unsupported",
							detail: t("mobile.cloud_session.images.unsupported"),
							envelope: "clear",
							retry: "never",
							retryable: false,
						},
					);
				}
			}
			options.beforeDispatch?.();
			try {
				if (body.op === "prompt" || body.op === "steer") {
					const result = await client.steer(
						sessionId,
						{
							text: body.text,
							request_id: body.command_id,
						},
						{ signal: options.signal },
					);
					return parsePayload("commandAck", {
						ok: true,
						detail: "",
						command_id: result.command_id,
						refused: result.accepted === false,
					});
				}
				if (body.op === "abort" || body.op === "cancel") {
					await client.stop(sessionId, "interrupt", {
						signal: options.signal,
					});
					return parsePayload("commandAck", { ok: true, detail: "" });
				}
				return await unsupported();
			} catch (cause) {
				throw cloudErrorToRelayError(cause);
			}
		},

		models: async (
			options: { signal?: AbortSignal } = {},
		): Promise<Payload<"models">> => {
			try {
				const raw = await client.listModels({ signal: options.signal });
				const models = raw
					.map((item) => {
						const r = asRecord(item);
						if (!r) return null;
						const selector =
							(typeof r.selector === "string" && r.selector) ||
							(typeof r.id === "string" && r.id) ||
							"";
						if (!selector) return null;
						const id =
							(typeof r.model_id === "string" && r.model_id) ||
							selector.split("/").pop() ||
							selector;
						return {
							selector,
							provider:
								(typeof r.provider === "string" && r.provider) ||
								selector.split("/")[0] ||
								"radient",
							model_id: id,
							name:
								(typeof r.name === "string" && r.name) ||
								(typeof r.label === "string" && r.label) ||
								id,
							connected: true,
						};
					})
					.filter((m): m is NonNullable<typeof m> => m !== null);
				return parsePayload("models", { models });
			} catch (cause) {
				throw cloudErrorToRelayError(cause);
			}
		},

		commands: async (): Promise<Payload<"commands">> =>
			parsePayload("commands", { commands: [] }),

		checkpoints: async (sessionId: string) =>
			parsePayload("checkpoints", {
				session_id: sessionId,
				index: { state: "unsupported", built_at: null },
				checkpoints: [],
			}),

		pin: async (
			sessionId: string,
			pinned: boolean,
		): Promise<Payload<"pin">> => {
			try {
				await client.patchSession(sessionId, { pinned });
				return parsePayload("pin", { ok: true, pinned });
			} catch (cause) {
				throw cloudErrorToRelayError(cause);
			}
		},

		sessionChecklist: async (): Promise<Payload<"sessionChecklist">> =>
			parsePayload("sessionChecklist", { revision: 0, items: {} }),

		healthz: async () => ({ ok: true }),

		photoUploadAvailable: () => false,
		bindImageUploads: () => undefined,
	} as unknown as RelayEndpoints;

	// Wrap remaining absent methods with a clean refusal so accidental calls on
	// unsupported local-only paths (move, transfer, location, bridge cards) fail
	// with a typed `RelayError` instead of `undefined is not a function`.
	return new Proxy(impl, {
		get(target, prop, receiver) {
			const existing = Reflect.get(target, prop, receiver);
			if (existing !== undefined) return existing;
			if (typeof prop !== "string") return existing;
			// Methods that are synchronous non-promise lookups on RelayEndpoints.
			if (prop === "photoUploadAvailable") return () => false;
			return (...args: unknown[]) => {
				void args;
				return unsupported();
			};
		},
	});
}

function normalizeSummaryLoose(
	raw: Record<string, unknown> | null,
	fallbackId: string,
): CloudSessionSummary {
	const obj = raw ?? {};
	return {
		...obj,
		session_id:
			typeof obj.session_id === "string" ? obj.session_id : fallbackId,
		title: typeof obj.title === "string" ? obj.title : "",
		compute_mode: obj.compute_mode === "cheap" ? "cheap" : "fast",
		status: typeof obj.status === "string" ? obj.status : "provisioning",
		pinned: obj.pinned === true,
	} as CloudSessionSummary;
}

/** Direct byte-stream helper re-exported for incremental-header tests. */
export const openCloudStreamWithDeps = (
	deps: CloudClientDeps,
	sessionId: string,
	signal?: AbortSignal,
) =>
	openCloudByteStream(
		deps,
		`${RADIENT_CLOUD_ORIGIN}${RADIENT_CLOUD_PATH}/sessions/${encodeURIComponent(sessionId)}/stream`,
		{ signal },
	);

export type { CloudComputeMode };

/**
 * Minimal SSE connection loop over `SseFrameReader` for Radient Cloud streams.
 *
 * Why not `SseConnection` here: `SseConnection` passes every raw event through
 * `decodeFrame`, which intentionally maps unknown event names (e.g. `snapshot`,
 * `message_delta`) to `{kind:"ignorable"}` and DROPS their `data`. Cloud §5.1
 * needs raw `SseFrame.data` to apply its `epoch`/`version` fence, so this loop
 * feeds raw `SseFrame` objects into `handleRawFrame` (which still uses `decodeFrame`
 * for standard daemon `projection` frames) and reuses `sse.ts`'s UTF-8-safe
 * incremental `SseFrameReader` verbatim. Only `.start()` is called on
 * `connection` by `use-session` (`.stop()` on the handle); `reconnect()` is
 * exposed for §5.1 sequence-gap resync.
 */
export class CloudSseConnection {
	private running = false;
	private generation = 0;
	private attempt = 0;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
	private controller: AbortController | null = null;
	private reconnectNow = false;
	private lastStatus: StreamStatus = { state: "idle", attempt: 0 };

	constructor(
		private readonly openFn: (signal: AbortSignal) => Promise<{
			reader: ReadableStreamDefaultReader<Uint8Array>;
			release: () => Promise<void>;
		}>,
		private readonly onRaw: (frame: SseFrame) => void,
		private readonly onStateCb: (s: StreamStatus) => void,
		private readonly onErrorCb: (e: RelayError) => void,
	) {}

	get isRunning(): boolean {
		return this.running;
	}

	get status(): StreamStatus {
		return this.lastStatus;
	}

	start(): void {
		if (this.running) return;
		this.running = true;
		const gen = ++this.generation;
		void this.loop(gen);
	}

	reconnect(): void {
		if (!this.running) return;
		this.reconnectNow = true;
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		const reader = this.reader;
		this.reader = null;
		if (reader) void reader.cancel().catch(() => undefined);
		this.controller?.abort();
	}

	stop(): void {
		if (!this.running) return;
		this.running = false;
		this.generation += 1;
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		const reader = this.reader;
		this.reader = null;
		if (reader) void reader.cancel().catch(() => undefined);
		this.controller?.abort();
		this.controller = null;
		this.emit({
			state: "closed",
			attempt: this.attempt,
			lastEnd: "stopped",
		});
	}

	private isCurrent(gen: number): boolean {
		return this.running && gen === this.generation;
	}

	private emit(s: StreamStatus): void {
		this.lastStatus = s;
		this.onStateCb(s);
	}

	private async loop(gen: number): Promise<void> {
		while (this.isCurrent(gen)) {
			this.attempt += 1;
			this.reconnectNow = false;
			this.emit({ state: "connecting", attempt: this.attempt });
			const controller = new AbortController();
			this.controller = controller;
			const openedAt = Date.now();
			let release: (() => Promise<void>) | null = null;
			let endedCleanly = true;
			try {
				const opened = await this.openFn(controller.signal);
				if (!this.isCurrent(gen)) {
					await opened.release().catch(() => undefined);
					return;
				}
				this.reader = opened.reader;
				release = opened.release;
				this.emit({ state: "open", attempt: this.attempt });
				const sse = new SseFrameReader(() => Date.now());
				for (;;) {
					const step = await opened.reader.read();
					if (!this.isCurrent(gen)) break;
					if (step.done) break;
					if (step.value && step.value.byteLength > 0) {
						const frames = sse.push(step.value);
						for (const f of frames) {
							if (!this.isCurrent(gen)) break;
							this.onRaw(f);
						}
					}
				}
			} catch (cause) {
				if (!this.isCurrent(gen)) return;
				if (controller.signal.aborted) {
					endedCleanly = true;
				} else {
					endedCleanly = false;
					const err = cloudErrorToRelayError(cause);
					// Auth/permission/tenant refusals must not loop forever.
					if (err.status === 401 || err.status === 403 || err.status === 404) {
						this.running = false;
						this.emit({
							state: "closed",
							attempt: this.attempt,
							lastEnd: "error",
							lastError: err,
						});
						this.onErrorCb(err);
						return;
					}
				}
			} finally {
				this.reader = null;
				if (release) await release().catch(() => undefined);
			}
			if (!this.isCurrent(gen)) return;
			if (this.reconnectNow) {
				this.reconnectNow = false;
				continue;
			}
			const openMs = Date.now() - openedAt;
			const isRotation = openMs >= 10_000 && endedCleanly;
			this.emit({
				state: isRotation ? "rotating" : "stalled",
				attempt: this.attempt,
				lastOpenMs: openMs,
				lastEnd: endedCleanly ? "eof" : "error",
			});
			const delay = isRotation ? 250 : Math.min(500 * this.attempt, 5_000);
			await new Promise<void>((resolve) => {
				this.timer = setTimeout(() => {
					this.timer = null;
					resolve();
				}, delay);
			});
			if (!this.isCurrent(gen)) return;
		}
	}
}
