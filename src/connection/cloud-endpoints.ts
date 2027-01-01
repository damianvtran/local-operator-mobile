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
import { sessionProjectionSchema } from "@/contracts/schemas";
import { cloudRefusalCopy } from "@/features/cloud-session/cloud-refusal";
import type { CloudRequests } from "@/features/cloud-session/cloud-requests";
import { bareCloudSessionId } from "@/features/cloud-session/cloud-row-model";
import { cloudSessionListStore } from "@/features/cloud-session/cloud-session-list";
import { t } from "@/i18n";
import type {
	CommandBody,
	HistoryPage,
	RelayEndpoints,
	RelayStream,
} from "@/relay/endpoints";
import { isRelayError, RelayError } from "@/relay/errors";
import {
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
	MAX_TIMER_DELAY_MS,
	openCloudByteStream,
	RADIENT_CLOUD_ORIGIN,
	RADIENT_CLOUD_PATH,
	retainCloudSummary,
} from "./cloud-client";
import { parseRequestJson } from "./cloud-requests";
import { CloudWait, cloudWaitKind } from "./cloud-wait";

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

/**
 * Map a `CloudError` (or unknown failure) to the shared relay error taxonomy.
 *
 * Every arm takes its localized sentence from `cloudRefusalCopy` (RFC §7.4 L570
 * one mapping for Home and live session) and passes it as `detail` as well as
 * `message` so `displayableMessage` never falls back to `TRANSPORT_SENTENCE`.
 * Cloud transport failures deliberately use kind `gateway-refused` (never
 * `transport`, which overrides `displayableMessage` with "The relay could not
 * be reached.") so a phone talking to `api.radienthq.com` never hears `relay`.
 */
export function cloudErrorToRelayError(cause: unknown): RelayError {
	if (isRelayError(cause)) return cause;
	if (cause instanceof Error && cause.name === "AbortError") {
		return new RelayError("transport", cause.message, { envelope: "keep" });
	}
	if (cause instanceof CloudError || isCloudError(cause)) {
		const err = cause as CloudError;
		const refusal = cloudRefusalCopy(err);
		const message =
			err.kind === "session_running"
				? t("mobile.cloud_session.refusal.try_again_later")
				: refusal.message || t("mobile.cloud_session.refusal.generic");
		const status = err.status ?? undefined;
		if (err.kind === "sign_in" || refusal.remedy === "sign_in") {
			return new RelayError("relay-unauthorized", message, {
				status: 401,
				code: err.code ?? "unauthorized",
				detail: message,
				envelope: "clear",
				retry: "re-mint",
				surface: "sign-in",
			});
		}
		if (refusal.silent) {
			return new RelayError("rejected", message, {
				status,
				code: err.code ?? err.kind,
				detail: message,
				envelope: "clear",
				surface: "none",
				retry: "never",
				retryable: false,
			});
		}
		if (refusal.remedy === "add_credits" || refusal.remedy === "open_billing") {
			return new RelayError("rejected", message, {
				status: status ?? 402,
				code: err.code ?? err.kind,
				detail: message,
				envelope: "clear",
				surface: "console",
				retry: "never",
				retryable: false,
			});
		}
		if (
			err.kind === "preview_not_enabled" ||
			err.kind === "not_found" ||
			err.kind === "not_configured" ||
			(status !== undefined &&
				status >= 400 &&
				status < 500 &&
				status !== 408 &&
				status !== 409 &&
				status !== 429)
		) {
			// Non-retryable cloud refusals (kill-switch 403, unknown route/session
			// 404, billing 402, invalid 400) must NEVER surface `surface:"retry"`,
			// which `useSessionRuntime` would treat as a transient stream drop.
			return new RelayError("rejected", message, {
				status,
				code: err.code ?? err.kind,
				detail: message,
				envelope: "clear",
				retry: "never",
				retryable: false,
				surface: "none",
			});
		}
		if (
			err.kind === "capacity_unavailable" ||
			err.kind === "admission_unavailable" ||
			err.status === 429
		) {
			return new RelayError(
				err.status === 429 ? "rate-limited" : "gateway-refused",
				message,
				{
					status: status ?? (err.status === 429 ? 429 : 503),
					code: err.code ?? err.kind,
					detail: message,
					envelope: "keep",
					retry: "after-backoff",
					retryAfterMs: err.retryAfterMs ?? undefined,
					surface: "retry",
				},
			);
		}
		if (err.kind === "transport" || err.kind === "unreachable") {
			return new RelayError("gateway-refused", message, {
				status,
				code: err.code ?? err.kind,
				detail: message,
				envelope: "keep",
				retry: err.retryAfterMs != null ? "after-backoff" : "same-id",
				retryAfterMs: err.retryAfterMs ?? undefined,
				surface: "retry",
			});
		}
		const retryDirective =
			err.kind === "session_running" || refusal.remedy === "try_again"
				? "after-backoff"
				: "never";
		return new RelayError("rejected", message, {
			status,
			code: err.code ?? err.kind,
			detail: message,
			envelope: "clear",
			retry: retryDirective,
			surface: retryDirective === "never" ? "none" : "retry",
		});
	}
	const fallback = cloudRefusalCopy(cause);
	const message =
		fallback.silent || fallback.message === ""
			? t("mobile.cloud_session.refusal.generic")
			: fallback.message;
	return new RelayError("gateway-refused", message, {
		status:
			cause !== null && typeof cause === "object" && "status" in cause
				? ((cause as { status?: number }).status ?? undefined)
				: undefined,
		detail: message,
		envelope: "keep",
		retry: "same-id",
		surface: "retry",
	});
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

const CLOUD_REQUEST_FIELDS = new Set([
	"pending",
	"pending_count",
	"asks",
	"asks_open",
	"asks_truncated",
	"ask_proof",
	"location_prompt",
]);
const MESSAGE_ROLES = new Set(["user", "assistant", "system", "tool"]);

/** Convert one server mirror row into a valid `transcriptEntry`, or `null`. */
export function toTranscriptEntry(
	raw: Record<string, unknown>,
	sessionId: string,
	index: number,
): TranscriptEntry | null {
	const idRaw = raw.id ?? raw.entry_id ?? raw.message_id ?? raw.command_id;
	const id =
		typeof idRaw === "string" && idRaw.length > 0
			? idRaw
			: `${sessionId}-entry-${index}`;
	const roleStr = typeof raw.role === "string" ? raw.role : "";
	const kindStr = typeof raw.kind === "string" ? raw.kind : "";
	const typeStr = typeof raw.type === "string" ? raw.type : "";
	// Normalized `{id, role, text}` rows carry `role`; daemon transcript entries
	// carry `kind`. Never surface envelope types (`mirror_delta`, `runner_error`)
	// as a transcript kind — fall back to `assistant`.
	let kind = "assistant";
	if (MESSAGE_ROLES.has(roleStr) || roleStr === "prompt") {
		kind = roleStr === "prompt" ? "user" : roleStr;
	} else if (
		kindStr !== "" &&
		kindStr !== "mirror_delta" &&
		kindStr !== "runner_error"
	) {
		kind = kindStr === "prompt" ? "user" : kindStr;
	} else if (
		typeStr !== "" &&
		typeStr !== "mirror_delta" &&
		typeStr !== "runner_error" &&
		typeStr !== "message"
	) {
		kind = typeStr === "prompt" ? "user" : typeStr;
	}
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

/**
 * Flatten P3 `CloudSessionEvent` envelopes (`{type:"mirror_delta", data:{...}}`)
 * into their transcript items so `events` fallback pages never parse as role
 * `mirror_delta`, and dedupe normalized rows by message `id`.
 */
function flattenHistoryRecords(
	rawEntries: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
	const out: Record<string, unknown>[] = [];
	for (const raw of rawEntries) {
		const data = asRecord(raw.data);
		const isEnvelope =
			raw.type === "mirror_delta" ||
			(data !== null &&
				("messages_tail" in data ||
					"events" in data ||
					"pending_queue" in data));
		if (isEnvelope) {
			if (raw.type === "runner_error") continue;
			if (data) {
				if (Array.isArray(data.messages_tail)) {
					for (const item of data.messages_tail) {
						const rec = asRecord(item);
						if (rec) out.push(rec);
					}
				}
				if (Array.isArray(data.events)) {
					for (const item of data.events) {
						const rec = asRecord(item);
						if (
							rec &&
							("role" in rec ||
								"text" in rec ||
								"content" in rec ||
								"kind" in rec)
						) {
							out.push(rec);
						}
					}
				}
			}
			continue;
		}
		if (raw.type === "runner_error") continue;
		out.push(raw);
	}
	return out;
}

export function normalizeCloudHistory(
	rawEntries: readonly Record<string, unknown>[],
	sessionId: string,
): TranscriptEntry[] {
	const byId = new Map<string, TranscriptEntry>();
	flattenHistoryRecords(rawEntries).forEach((raw, index) => {
		const entry = toTranscriptEntry(raw, sessionId, index);
		if (entry) {
			const prev = byId.get(entry.id);
			byId.set(entry.id, prev ? { ...prev, ...entry } : entry);
		}
	});
	return [...byId.values()];
}

/** Upsert message/entry rows by `id` (later rows win fields, no duplicates). */
function upsertTranscriptEntries(
	base: readonly TranscriptEntry[],
	incoming: readonly TranscriptEntry[],
): TranscriptEntry[] {
	const order: string[] = [];
	const byId = new Map<string, TranscriptEntry>();
	for (const entry of [...base, ...incoming]) {
		if (!byId.has(entry.id)) order.push(entry.id);
		const prev = byId.get(entry.id);
		byId.set(entry.id, prev ? { ...prev, ...entry } : entry);
	}
	return order
		.map((id) => byId.get(id))
		.filter((entry): entry is TranscriptEntry => entry !== undefined);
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
	/** Known mirror pagination state; defaults to true so a live SSE seed never
	 * tells `HistoryWindow.seedFromProjection` that history is exhausted. */
	transcriptHasOlder?: boolean;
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
		effort: typeof summary?.effort === "string" ? summary.effort : "",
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
		transcript_has_older: input.transcriptHasOlder ?? true,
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
	deps?: Pick<CloudClientDeps, "fetchImpl" | "xhrFactory" | "baseUrl"> & {
		requests?: CloudRequests;
	},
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
	// A foreground reopen may rebuild the stream. Retain only waiting counts on
	// this grant-bound adapter; never put a request or proof in shared state.
	const waits = new Map<string, CloudWait>();
	const rememberSummary = (summary: CloudSessionSummary | null | undefined) => {
		if (summary?.session_id) lastSummary.set(summary.session_id, summary);
	};

	/* P3 `ListEventsPage` pages `cloud_session_events` by event `_id` cursor
	 * (strictly older than cursor `_id`), while `HistoryWindow` passes the oldest
	 * visible transcript message `id` (`msg_…`, or fallback `ev_…:idx`) as `before`.
	 * Keep a bounded per-session map from both event ids and message ids back to
	 * an event `_id` (boundary row -> authoritative `res.next_cursor`) so `?cursor=`
	 * always names a real event `_id` and never skips or repeats a page. Bounded
	 * FIFO caps prevent unbounded growth without dropping active pagination on
	 * stream stops/rotations. */
	const CURSOR_MAP_MAX_SESSIONS = 64;
	const CURSOR_MAP_MAX_ENTRIES = 4_096;
	const cursorMaps = new Map<string, Map<string, string>>();
	const touchCursorMap = (key: string): Map<string, string> => {
		const existing = cursorMaps.get(key);
		if (existing) {
			cursorMaps.delete(key);
			cursorMaps.set(key, existing);
			return existing;
		}
		const created = new Map<string, string>();
		cursorMaps.set(key, created);
		while (cursorMaps.size > CURSOR_MAP_MAX_SESSIONS) {
			const oldest = cursorMaps.keys().next().value;
			if (oldest === undefined) break;
			cursorMaps.delete(oldest);
		}
		return created;
	};
	const setBounded = (map: Map<string, string>, key: string, value: string) => {
		if (map.has(key)) map.delete(key);
		map.set(key, value);
		while (map.size > CURSOR_MAP_MAX_ENTRIES) {
			const oldest = map.keys().next().value;
			if (oldest === undefined) break;
			map.delete(oldest);
		}
	};

	/** Mirror P3 `buildCloudHistoryMessages` item enumeration for fallback ids. */
	const recordHistoryCursorPage = (
		bareKey: string,
		events: readonly Record<string, unknown>[],
		nextCursor: string | null,
		normalizedEntries: readonly TranscriptEntry[],
	) => {
		const map = touchCursorMap(bareKey);
		let mappedAnyMessage = false;
		for (const ev of events) {
			const evId = typeof ev.id === "string" ? ev.id : "";
			if (evId === "") continue;
			setBounded(map, evId, evId);
			const data = asRecord(ev.data);
			if (ev.type === "mirror_delta" && data) {
				const items: Record<string, unknown>[] = [];
				if (Array.isArray(data.messages_tail)) {
					for (const m of data.messages_tail) {
						const rec = asRecord(m);
						if (rec) items.push(rec);
					}
				}
				if (Array.isArray(data.events)) {
					for (const m of data.events) {
						const rec = asRecord(m);
						if (rec && ("role" in rec || "text" in rec || "content" in rec)) {
							items.push(rec);
						}
					}
				}
				items.forEach((m, idx) => {
					const rawId = m.id;
					const msgId =
						typeof rawId === "string" && rawId.trim() !== ""
							? rawId
							: `${evId}:${idx}`;
					setBounded(map, msgId, evId);
					mappedAnyMessage = true;
				});
			}
		}
		// Boundary anchor -> `res.next_cursor` (oldest event `_id` of this page).
		if (nextCursor !== null && nextCursor !== "") {
			const oldest = normalizedEntries[0]?.id;
			if (oldest) setBounded(map, oldest, nextCursor);
			// Fallback when server omitted `events`: authoritative next cursor
			// (oldest event of this page) never overlaps or skips this page.
			if (!mappedAnyMessage) {
				for (const entry of normalizedEntries) {
					setBounded(map, entry.id, nextCursor);
				}
			}
		}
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

	const scheduleSidebarUpsert = (
		summary: CloudSessionSummary,
		owningAccountId: string | null,
		isStopped: () => boolean,
	) => {
		// Cross-account fence: a stream opened under account A must never write
		// into B's list slot after an account switch (pass owningAccountId, never
		// the mutable current `state.accountId`, to `upsertRow`).
		if (isStopped() || owningAccountId == null || owningAccountId === "")
			return;
		const state = cloudSessionListStore.getState();
		if (state.accountId !== owningAccountId) return;
		state.upsertRow(owningAccountId, summary);
	};

	const streamSession = (
		sessionId: string,
		options: StreamOptions,
	): RelayStream => {
		let stopped = false;
		const wait = waits.get(sessionId) ?? new CloudWait();
		waits.set(sessionId, wait);
		let liveFrames = 0;
		let currentEpoch: string | null = null;
		let lastEventVersion = 0;
		let sessionSummary: CloudSessionSummary | null =
			lastSummary.get(sessionId) ?? null;
		let entries: TranscriptEntry[] = [];
		let streaming: boolean | undefined;
		let activity: string | undefined;
		// The gateway interleaves full runner projections with sparse status,
		// transcript and history frames. None of the latter is a usage receipt.
		// Keep only validated runner facts, scoped to this stream and generation.
		let facts: Partial<Payload<"sessionProjection">> = {};
		let generation: number | undefined;
		const observeRunner = (row: Record<string, unknown>) => {
			const next = row.active_generation;
			if (
				(typeof next === "number" &&
					generation !== undefined &&
					next !== generation) ||
				(typeof row.status === "string" &&
					normalizeCloudStatus(row.status) !== "running") ||
				(typeof row.pid === "number" &&
					facts.pid !== undefined &&
					facts.pid !== row.pid)
			) {
				facts = {};
				activity = undefined;
				streaming = undefined;
			}
			if (typeof next === "number") generation = next;
		};
		let resyncTimer: ReturnType<typeof setTimeout> | null = null;
		let resyncRunning = false;
		let transcriptHasOlder: boolean | undefined;
		const owningAccountId = cloudSessionListStore.getState().accountId;
		const bareSessionKey = bareCloudSessionId(sessionId);
		const requests =
			deps?.requests?.sid === bareSessionKey ? deps.requests : undefined;
		const resyncController = new AbortController();
		const abortInitial = new AbortController();

		const buildProjection = (
			nextEntries: readonly TranscriptEntry[],
			extras?: Record<string, unknown> | null,
		): Payload<"sessionProjection"> => {
			const base = cloudProjectionFor({
				sessionId,
				summary: sessionSummary,
				entries: nextEntries,
				version: nextProjectionVersion(sessionId),
				streamingOverride: streaming,
				activity,
				transcriptHasOlder,
			});
			if (!extras) return { ...base, ...facts };
			// A loose relay schema is not authority to forward arbitrary request fields
			// (including secret questions and signing challenges) to the phone UI.
			const display: Record<string, unknown> = {};
			for (const key of Object.keys(sessionProjectionSchema.shape)) {
				if (Object.hasOwn(extras, key) && !CLOUD_REQUEST_FIELDS.has(key))
					display[key] = extras[key];
			}
			// Unwrap daemon projection onto the known-good baseline so partial
			// gateway projections (messages-only) and full runner projections
			// both validate, and `session_id` always names the cloud session.
			const candidate = safeParsePayload("sessionProjection", {
				...base,
				...facts,
				...display,
				session_id: sessionId,
				version: base.version,
				transcript: [...nextEntries],
				streaming: streaming ?? base.streaming,
			});
			if (!candidate.ok) return { ...base, ...facts };
			// Copy the entire last receipt, including zero and explicit null;
			// never derive inference cost from the compute summary's billing.
			for (const key of [
				"pid",
				"effective_identity",
				"conversation_name",
				"model_label",
				"model_selector",
				"effort",
				"effort_ladder",
				"activity_started_s",
				"stop_reason",
				"cut_off",
				"usage",
				"context_tokens",
				"context_window",
				"context_is_estimate",
				"cumulative_parent_cost",
				"child_costs",
				"subagent_cost",
				"subagent_cost_knowledge",
				"cost_knowledge",
			] as const) {
				if (Object.hasOwn(extras, key))
					Object.assign(facts, { [key]: candidate.data[key] });
			}
			return candidate.data;
		};

		// An earlier empty set cannot cancel a newer legacy-only wait. Preserve
		// it through sparse frames until an explicit clear or replacement set.
		let legacySignal = false;
		const emitProjection = (extras?: Record<string, unknown> | null) => {
			if (stopped) return;
			const projection = buildProjection(entries, extras);
			const counts =
				legacySignal && cloudWaitKind(wait.counts)
					? wait.counts
					: (requests?.counts ?? wait.counts);
			const kind = cloudWaitKind(counts);
			const paused = kind === "approval" || kind === "response";
			// A sparse clear must not resurrect a pre-decision tool and its clock.
			if (paused) {
				activity = undefined;
				delete facts.activity_started_s;
			}
			options.onFrame({
				kind: "projection",
				data: {
					...projection,
					...counts,
					...(paused
						? { activity: "", activity_started_s: null, streaming: false }
						: {}),
				},
			});
		};

		// Summary reads race live frames, including unversioned ones. A sparse
		// snapshot supersedes runner metadata, not a decision that it omitted.
		// Set/detail reconciliation can change a blocking wait without another
		// transcript event. SSE already emits its own projection synchronously.
		let handlingFrame = false;
		const unsubscribe = requests?.subscribe(() => {
			if (stopped) return;
			if (requests.requiresAuthentication) {
				// A 401 retires this viewer; even a buffered frame cannot restore
				// eligibility. Only a newly authenticated owner stream can resume.
				stop();
				options.onError?.(
					cloudErrorToRelayError(
						new CloudError({ kind: "sign_in", status: 401 }),
					),
				);
				return;
			}
			if (!handlingFrame) emitProjection();
		});
		let latestRead = 0;
		const beginSummaryRead = () => {
			const atFrame = liveFrames;
			const order = wait.reserveRead();
			latestRead = order;
			return (result: PromiseSettledResult<CloudSessionSummary>) => {
				if (
					result.status !== "fulfilled" ||
					result.value.session_id !== bareSessionKey
				)
					return;
				const row = result.value;
				wait.observe(row, order);
				if (atFrame !== liveFrames || order !== latestRead) return;
				requests?.observeSummary(row);
				observeRunner(row);
				sessionSummary = retainCloudSummary(row);
				lastSummary.set(sessionId, sessionSummary);
			};
		};
		const runResync = async () => {
			if (stopped || resyncRunning) return;
			const applySummary = beginSummaryRead();
			resyncRunning = true;
			try {
				const [summaryRes, historyRes] = await Promise.allSettled([
					client.getSession(bareSessionKey, {
						signal: resyncController.signal,
					}),
					client.history(bareSessionKey, {
						limit: options.tail ?? 100,
						signal: resyncController.signal,
					}),
				]);
				if (stopped) return;
				applySummary(summaryRes);
				if (historyRes.status === "fulfilled") {
					const fetched = normalizeCloudHistory(
						historyRes.value.entries,
						sessionId,
					);
					if (fetched.length > 0) {
						entries = upsertTranscriptEntries(fetched, entries);
					}
				}
				emitProjection();
			} finally {
				resyncRunning = false;
			}
		};

		const scheduleResync = () => {
			if (stopped) return;
			if (resyncTimer !== null) clearTimeout(resyncTimer);
			// Coalesce bursts of deltas/gaps into one summary+history reconcile.
			resyncTimer = setTimeout(() => {
				resyncTimer = null;
				void runResync();
			}, 250);
		};

		const mergeRawMessages = (
			rawLists: readonly unknown[],
			base: readonly TranscriptEntry[],
		): TranscriptEntry[] => {
			let out = [...base];
			for (const list of rawLists) {
				if (!Array.isArray(list)) continue;
				const rows = list
					.map(asRecord)
					.filter((item): item is Record<string, unknown> => item !== null);
				out = upsertTranscriptEntries(
					out,
					normalizeCloudHistory(rows, sessionId),
				);
			}
			return out;
		};

		const applyProjectionBody = (body: Record<string, unknown>) => {
			const dataRec = asRecord(body.data);
			const payload =
				asRecord(body.projection) ??
				(dataRec &&
				(dataRec.kind === "session" || Array.isArray(dataRec.transcript))
					? dataRec
					: null) ??
				body;
			observeRunner(payload);
			wait.observe(payload);
			entries = mergeRawMessages(
				[
					payload.transcript,
					body.messages,
					body.messages_tail,
					payload.messages,
					payload.messages_tail,
				],
				entries,
			);
			const streamFlag =
				typeof payload.streaming === "boolean"
					? payload.streaming
					: typeof payload.turn_running === "boolean"
						? payload.turn_running
						: typeof body.turn_running === "boolean"
							? body.turn_running
							: typeof body.streaming === "boolean"
								? body.streaming
								: undefined;
			if (streamFlag !== undefined) {
				streaming = streamFlag;
				if (sessionSummary) {
					sessionSummary = {
						...sessionSummary,
						turn_running: streamFlag,
						busy: streamFlag,
					};
				}
			}
			if (typeof payload.activity === "string") activity = payload.activity;
			emitProjection(payload);
		};

		const observeRequests = (
			body: Record<string, unknown>,
			kind: string,
			gap: boolean,
		) => {
			if (!requests) return;
			const session = asRecord(body.session);
			const payload = asRecord(body.projection) ?? asRecord(body.data);
			const meta = asRecord(payload?.meta) ?? asRecord(body.meta);
			// Turn/billing/status words (notably idle) are not runner lifecycle.
			const status =
				session?.status ??
				(kind === "snapshot" || kind === "session_status"
					? body.status
					: undefined);
			const g =
				session?.active_generation ??
				body.active_generation ??
				payload?.active_generation ??
				meta?.active_generation;
			const pid = payload?.pid ?? meta?.pid;
			const removed = payload?.remove_meta ?? body.remove_meta;
			const value =
				kind === "snapshot" || kind === "projection"
					? body.requests_v1
					: undefined;
			const explicitLegacy =
				value === undefined &&
				(kind === "approval_request" ||
					[body, payload, meta, session].some(
						(row) =>
							row &&
							[
								"pending",
								"pending_kind",
								"pending_count",
								"asks",
								"asks_open",
							].some((key) => Object.hasOwn(row, key)),
					));
			if (value !== undefined) legacySignal = false;
			else if (explicitLegacy) legacySignal = true;
			const badScope =
				value !== undefined &&
				(body.session_id !== bareSessionKey ||
					!Number.isSafeInteger(body.version) ||
					typeof body.epoch !== "string" ||
					!body.epoch);
			requests.observe({
				requests: value,
				snapshot: kind === "snapshot",
				gap:
					badScope ||
					(requests.negotiated &&
						(gap ||
							explicitLegacy ||
							(Array.isArray(removed) && removed.includes("requests_v1")) ||
							(typeof pid === "number" &&
								facts.pid !== undefined &&
								pid !== facts.pid))),
				generation:
					typeof g === "number" && Number.isSafeInteger(g) && g > 0
						? g
						: undefined,
				running:
					payload?.ended === true || body.ended === true
						? false
						: typeof status === "string"
							? normalizeCloudStatus(status) === "running"
							: undefined,
			});
		};
		const handleRawFrame = (raw: SseFrame) => {
			if (stopped) return;
			// Ignore ONLY true keepalive/comment frames (empty or whitespace data).
			// Data-only frames without an `event:` line carry live projections when
			// a proxy strips `event:` — dropping them black-holes the transcript.
			if (!raw.data?.trim()) return;

			let body: Record<string, unknown> | null = null;
			try {
				body = asRecord(JSON.parse(raw.data));
				if (requests && body && Object.hasOwn(body, "requests_v1"))
					body = asRecord(parseRequestJson(raw.data));
			} catch {
				if (requests?.negotiated) requests.observe({ gap: true });
				body = null;
			}
			if (
				!body ||
				(typeof body.session_id === "string" &&
					body.session_id !== bareSessionKey)
			)
				return;

			const bodyType =
				typeof body.type === "string" && body.type.trim() !== ""
					? body.type
					: "";
			const eventName =
				typeof raw.event === "string" && raw.event.trim() !== ""
					? raw.event
					: "";
			const dataRec = asRecord(body.data);
			const kind =
				bodyType ||
				eventName ||
				(body.kind === "session" ||
				Array.isArray(body.messages) ||
				Array.isArray(body.messages_tail) ||
				Array.isArray(body.transcript) ||
				body.projection !== undefined ||
				dataRec?.kind === "session"
					? "projection"
					: "");
			if (!kind || kind === "heartbeat") return;
			for (const nested of [body.session, body.projection, body.data]) {
				const id = asRecord(nested)?.session_id;
				if (typeof id === "string" && id !== bareSessionKey) return;
			}

			if (kind === "snapshot") {
				if (
					currentEpoch !== null &&
					body.epoch === currentEpoch &&
					typeof body.version === "number" &&
					body.version <= lastEventVersion
				)
					return;
				liveFrames++;
				observeRequests(
					body,
					kind,
					currentEpoch !== null && currentEpoch !== body.epoch,
				);
				// New stream epochs have no proof of runner continuity until a
				// fresh projection arrives. Never reuse the previous runner's facts.
				if (currentEpoch !== null && currentEpoch !== body.epoch) {
					facts = {};
					activity = undefined;
					streaming = undefined;
					generation = undefined;
				}
				// Snapshot is connection ground truth for epoch, version and tail.
				currentEpoch =
					typeof body.epoch === "string" && body.epoch.trim() !== ""
						? body.epoch
						: null;
				lastEventVersion =
					typeof body.version === "number" && Number.isInteger(body.version)
						? body.version
						: 1;
				const sum = asRecord(body.session);
				wait.observe({ ...sum, ...body, ...asRecord(body.projection) });
				if (sum) {
					observeRunner(sum);
					sessionSummary = normalizeSummaryLoose(
						{ ...sum, session_id: sessionId },
						sessionId,
					);
					rememberSummary(sessionSummary);
					if (typeof sum.status === "string")
						scheduleSidebarUpsert(
							sessionSummary,
							owningAccountId,
							() => stopped,
						);
					if (typeof sum.turn_running === "boolean")
						streaming = sum.turn_running;
				}
				if (Array.isArray(body.messages_tail) || Array.isArray(body.messages)) {
					entries = mergeRawMessages([body.messages_tail, body.messages], []);
				}
				emitProjection();
				return;
			}

			const epoch =
				typeof body.epoch === "string" && body.epoch.trim() !== ""
					? body.epoch
					: null;
			if (epoch !== null && currentEpoch !== null && epoch !== currentEpoch) {
				// Frame from a previous/foreign gateway connection epoch.
				return;
			}

			const eventVersion =
				typeof body.version === "number" && Number.isInteger(body.version)
					? body.version
					: null;
			let gap = false;
			if (eventVersion !== null) {
				if (eventVersion <= lastEventVersion) {
					// Duplicate/replay inside the same epoch: never double-append text.
					return;
				}
				gap = eventVersion > lastEventVersion + 1;
				lastEventVersion = eventVersion;
			}

			liveFrames++;
			if (
				requests &&
				kind === "projection" &&
				body.requests_v1 !== undefined &&
				currentEpoch === null
			)
				currentEpoch = epoch;
			observeRequests(body, kind, gap);
			switch (kind) {
				case "approval_request":
					// Some stream producers send only this signal, not a full projection.
					// No request body or request id is needed to display the wait.
					wait.observe({ ...body, pending: "approval" });
					emitProjection();
					break;
				case "projection": {
					applyProjectionBody(body);
					if (gap) scheduleResync();
					break;
				}
				case "projection_delta": {
					// Apply embedded messages immediately when present, and always
					// reconcile via coalesced summary+history refetch (never dropped).
					const payload = asRecord(body.projection) ?? body;
					wait.observe({ ...payload, ...asRecord(payload.meta) });
					entries = mergeRawMessages(
						[
							payload.messages,
							payload.messages_tail,
							body.messages,
							body.messages_tail,
						],
						entries,
					);
					if (
						typeof body.streaming === "boolean" ||
						typeof payload.streaming === "boolean"
					) {
						streaming =
							typeof payload.streaming === "boolean"
								? payload.streaming
								: (body.streaming as boolean);
					}
					emitProjection();
					scheduleResync();
					break;
				}
				case "message_delta": {
					const msg = asRecord(body.message);
					const appendRaw =
						body.text ??
						body.delta ??
						body.delta_text ??
						(msg ? msg.text : undefined);
					const append = typeof appendRaw === "string" ? appendRaw : null;
					if (append !== null && append !== "") {
						const rawId = body.message_id ?? body.id ?? msg?.id;
						const id =
							typeof rawId === "string" && rawId.trim() !== ""
								? rawId
								: `${sessionId}-live-${lastEventVersion || Date.now()}`;
						const existingIdx = entries.findIndex((e) => e.id === id);
						if (existingIdx >= 0) {
							entries = entries.map((entry, i) =>
								i === existingIdx
									? { ...entry, text: `${entry.text}${append}` }
									: entry,
							);
						} else {
							const created = toTranscriptEntry(
								{
									id,
									role: typeof body.role === "string" ? body.role : "assistant",
									text: append,
								},
								sessionId,
								entries.length,
							);
							if (created) entries = [...entries, created];
						}
						if (typeof body.streaming === "boolean") streaming = body.streaming;
						emitProjection();
					}
					if (gap) scheduleResync();
					break;
				}
				case "turn_status": {
					wait.observe(body);
					if (typeof body.streaming === "boolean") streaming = body.streaming;
					else if (typeof body.turn_running === "boolean")
						streaming = body.turn_running;
					else if (typeof body.running === "boolean") streaming = body.running;
					else {
						const st = asRecord(body.turn);
						if (st && typeof st.streaming === "boolean")
							streaming = st.streaming;
					}
					if (sessionSummary && typeof streaming === "boolean") {
						sessionSummary = {
							...sessionSummary,
							turn_running: streaming,
							busy: streaming,
						};
					}
					if (typeof body.activity === "string") activity = body.activity;
					emitProjection();
					break;
				}
				case "session_status": {
					const sum = asRecord(body.session);
					wait.observe({ ...sum, ...body });
					const patch: Record<string, unknown> = { ...(sessionSummary ?? {}) };
					if (sum) Object.assign(patch, sum);
					for (const field of [
						"status",
						"reason_code",
						"restore_state",
						"compute_mode",
						"observed_pool",
						"turn_running",
						"busy",
					] as const) {
						if (body[field] !== undefined) patch[field] = body[field];
					}
					patch.session_id = sessionId;
					observeRunner(patch);
					sessionSummary = normalizeSummaryLoose(patch, sessionId);
					if (typeof patch.turn_running === "boolean") {
						streaming = patch.turn_running;
						sessionSummary = {
							...sessionSummary,
							turn_running: patch.turn_running,
							busy: patch.turn_running,
						};
					}
					rememberSummary(sessionSummary);
					if (!stopped) {
						scheduleSidebarUpsert(
							sessionSummary,
							owningAccountId,
							() => stopped,
						);
					}
					emitProjection();
					if (gap) scheduleResync();
					break;
				}
				default:
					// billing_warning / queue_changed / restore_status
					// are non-fatal to the transcript projection.
					break;
			}
		};

		const connectionImpl = new CloudSseConnection(
			async (signal) => {
				// Every opener represents a new gateway lease. The snapshot lacks
				// runner generation, so invalidate before it can enable controls.
				if (
					currentEpoch !== null ||
					Object.keys(facts).length > 0 ||
					streaming !== undefined ||
					activity !== undefined
				) {
					facts = {};
					activity = undefined;
					streaming = undefined;
					generation = undefined;
					// The previous summary can itself carry model/effort/turn flags.
					sessionSummary = null;
					lastSummary.delete(sessionId);
					emitProjection();
				}
				currentEpoch = null;
				lastEventVersion = 0;
				try {
					return await client.openStream(bareSessionKey, { signal });
				} catch (cause) {
					throw cloudErrorToRelayError(cause);
				}
			},
			(frame) => {
				if (!stopped) {
					handlingFrame = true;
					try {
						handleRawFrame(frame);
					} finally {
						handlingFrame = false;
					}
				}
			},
			(status) => {
				if (!stopped) {
					if (status.state === "open") requests?.authenticated();
					else if (requests?.negotiated)
						requests.disconnect(status.lastError?.status === 401);
					options.onState?.(status);
				}
			},
			(error) => {
				if (!stopped) options.onError?.(error);
			},
		);

		function stop() {
			if (stopped) return;
			stopped = true;
			if (resyncTimer !== null) {
				clearTimeout(resyncTimer);
				resyncTimer = null;
			}
			unsubscribe?.();
			requests?.disconnect();
			resyncController.abort();
			abortInitial.abort();
			connectionImpl.stop();
			options.signal?.removeEventListener("abort", onExternalAbort);
		}

		function onExternalAbort() {
			stop();
		}

		const lazyConnection: SseConnection = {
			start: () => {
				if (!stopped) connectionImpl.start();
			},
			stop: () => stop(),
			reconnect: () => {
				if (!stopped) {
					requests?.disconnect();
					connectionImpl.reconnect();
				}
			},
			get isRunning() {
				return !stopped && connectionImpl.isRunning;
			},
		} as unknown as SseConnection;

		// Lazy start (`RelayEndpoints` contract): `useSessionRuntime` binds its
		// `handle` closure AFTER `sessionStream` returns and then calls
		// `stream.connection.start()`. Never start `connectionImpl` eagerly here.
		if (options.signal?.aborted) {
			stop();
			return {
				connection: {
					start: () => undefined,
					stop: () => undefined,
					reconnect: () => undefined,
					isRunning: false,
				} as unknown as SseConnection,
				stop,
			};
		}

		options.signal?.addEventListener("abort", onExternalAbort, { once: true });
		if (options.signal?.aborted) {
			stop();
		}

		// Also read initial summary + history so the transcript paints immediately
		// even before the gateway snapshot arrives (or when proxying deltas only).
		void (async () => {
			const applySummary = beginSummaryRead();
			const [summaryRes, historyRes] = await Promise.allSettled([
				client.getSession(bareSessionKey, { signal: abortInitial.signal }),
				client.history(bareSessionKey, {
					limit: options.tail ?? 100,
					signal: abortInitial.signal,
				}),
			]);
			if (stopped) return;
			applySummary(summaryRes);
			if (historyRes.status === "fulfilled") {
				transcriptHasOlder = historyRes.value.has_more;
				recordHistoryCursorPage(
					bareSessionKey,
					historyRes.value.events ?? [],
					historyRes.value.next_cursor,
					normalizeCloudHistory(historyRes.value.entries, sessionId),
				);
				if (historyRes.value.entries.length > 0) {
					const fetched = normalizeCloudHistory(
						historyRes.value.entries,
						sessionId,
					);
					entries =
						entries.length === 0
							? fetched
							: upsertTranscriptEntries(fetched, entries);
				}
			}
			emitProjection();
		})().catch(() => undefined);

		return {
			connection: lazyConnection,
			stop,
		};
	};

	const impl = {
		history: async (
			sessionId: string,
			page: HistoryPage = {},
		): Promise<Payload<"history">> => {
			try {
				const bareKey = bareCloudSessionId(sessionId);
				const before =
					typeof page.before === "string" && page.before !== ""
						? page.before
						: undefined;
				const mapped =
					before !== undefined
						? cursorMaps.get(bareKey)?.get(before)
						: undefined;
				const cursor = mapped !== undefined && mapped !== "" ? mapped : before;
				const pendingError = cloudSessionListStore.getState().actionError;
				const res = await client.history(bareKey, {
					cursor,
					limit: page.limit,
					signal: page.signal,
				});
				const entries = normalizeCloudHistory(res.entries, sessionId);
				// A lost steer response may already be committed. Settle only this
				// request: an unrelated history row or a later refusal must survive.
				if (
					pendingError?.commandId &&
					pendingError.sessionId === bareKey &&
					pendingError === cloudSessionListStore.getState().actionError &&
					entries.some(
						(entry) =>
							entry.id === pendingError.commandId &&
							(entry.kind === "user" ||
								entry.kind === "steer" ||
								entry.kind === "parent_message"),
					)
				) {
					cloudSessionListStore
						.getState()
						.clearActionError(bareKey, pendingError.accountId);
				}
				recordHistoryCursorPage(
					bareKey,
					res.events ?? [],
					res.next_cursor,
					entries,
				);
				return parsePayload("history", {
					entries,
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
			const bareSid = bareCloudSessionId(sessionId);
			const owningAccountId = cloudSessionListStore.getState().accountId;
			const ownsStoreSlot = () =>
				owningAccountId !== null &&
				cloudSessionListStore.getState().accountId === owningAccountId;
			const noteCommandSuccess = () => {
				if (ownsStoreSlot()) {
					cloudSessionListStore
						.getState()
						.clearActionError(bareSid, owningAccountId);
				}
			};
			try {
				if (body.op === "prompt" || body.op === "steer") {
					const result = await client.steer(
						bareSid,
						{
							text: body.text,
							request_id: body.command_id,
						},
						{ signal: options.signal },
					);
					noteCommandSuccess();
					return parsePayload("commandAck", {
						ok: true,
						detail: "",
						command_id: result.command_id,
						refused: result.accepted === false,
					});
				}
				if (body.op === "abort" || body.op === "cancel") {
					const afterInterrupt =
						deps?.requests?.sid === bareSid
							? deps.requests.interrupt()
							: undefined;
					try {
						await client.stop(bareSid, "interrupt", { signal: options.signal });
					} finally {
						afterInterrupt?.();
					}
					noteCommandSuccess();
					return parsePayload("commandAck", { ok: true, detail: "" });
				}
				return await unsupported();
			} catch (cause) {
				if (isCloudError(cause) && ownsStoreSlot()) {
					const c = cloudRefusalCopy(cause);
					if (c.silent) {
						cloudSessionListStore
							.getState()
							.clearActionError(bareSid, owningAccountId);
					} else {
						cloudSessionListStore.getState().setActionError({
							sessionId: bareSid,
							accountId: owningAccountId,
							...(body.op === "prompt" || body.op === "steer"
								? { commandId: body.command_id }
								: {}),
							kind: cause.kind,
							code: cause.code,
							status: cause.status,
							retryAfterMs: cause.retryAfterMs,
						});
					}
				}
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
	return retainCloudSummary({
		...obj,
		session_id:
			typeof obj.session_id === "string" ? obj.session_id : fallbackId,
		title: typeof obj.title === "string" ? obj.title : "",
		compute_mode: obj.compute_mode === "cheap" ? "cheap" : "fast",
		status: typeof obj.status === "string" ? obj.status : "provisioning",
		pinned: obj.pinned === true,
	} as CloudSessionSummary);
}

/** Direct byte-stream helper re-exported for incremental-header tests. */
export const openCloudStreamWithDeps = (
	deps: CloudClientDeps,
	sessionId: string,
	signal?: AbortSignal,
) => {
	const base = (deps.baseUrl ?? RADIENT_CLOUD_ORIGIN).replace(/\/+$/, "");
	const bare = bareCloudSessionId(sessionId);
	return openCloudByteStream(
		deps,
		`${base}${RADIENT_CLOUD_PATH}/sessions/${encodeURIComponent(bare)}/stream`,
		{ signal },
	);
};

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
	private wakeTimer: (() => void) | null = null;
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
		void this.loop(gen).catch((cause: unknown) => {
			// Unexpected internal fault (e.g. callback throw) must never become an
			// unhandled rejection or leave `running` stuck true.
			if (this.generation !== gen) return;
			this.running = false;
			const err = isRelayError(cause) ? cause : cloudErrorToRelayError(cause);
			try {
				this.emit({
					state: "closed",
					attempt: this.attempt,
					lastEnd: "error",
					lastError: err,
				});
			} catch {
				// State callback threw; still deliver error below safely.
			}
			try {
				this.onErrorCb(err);
			} catch {
				// Error callback threw; stream is already stopped.
			}
		});
	}

	reconnect(): void {
		if (!this.running) return;
		this.reconnectNow = true;
		this.clearBackoffTimer();
		const reader = this.reader;
		this.reader = null;
		if (reader) void reader.cancel().catch(() => undefined);
		this.controller?.abort();
	}

	stop(): void {
		if (!this.running) return;
		this.running = false;
		this.generation += 1;
		this.clearBackoffTimer();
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

	// Cancel both the timer handle and the promise `loop` awaits: clearing only
	// the handle stranded `loop` forever on an unresolved sleep promise.
	private clearBackoffTimer(): void {
		const wake = this.wakeTimer;
		if (wake) {
			wake();
			return;
		}
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
	}

	private isCurrent(gen: number): boolean {
		return this.running && gen === this.generation;
	}

	private emit(s: StreamStatus): void {
		this.lastStatus = s;
		this.onStateCb(s);
	}

	private async loop(gen: number): Promise<void> {
		let retryAfterMs: number | null = null;
		try {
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
						const status = err.status ?? null;
						// Non-retryable 4xx refusals (401, 402 insufficient_credits, 403
						// preview_not_enabled, 404 not_found, invalid 400) and any
						// `retry:"never"` error stop permanently. 429 is NEVER a permanent
						// stop — it retries after Retry-After below.
						const isRateLimited = status === 429 || err.kind === "rate-limited";
						const nonRetryable =
							!isRateLimited &&
							(err.retry === "never" ||
								(status !== null &&
									status >= 400 &&
									status < 500 &&
									status !== 408 &&
									status !== 409));
						if (nonRetryable) {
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
						retryAfterMs = err.retryAfterMs ?? null;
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
				const baseBackoff = isRotation
					? 250
					: Math.min(500 * this.attempt, 5_000);
				// Defense-in-depth timer clamp even if a RelayError was constructed
				// without going through `retryAfterMsFromValue`: an unclamped delay above
				// 2^31-1 ms (or Infinity/NaN) fires at ~1 ms and hot-loops 429s.
				const retryDelay =
					retryAfterMs !== null &&
					Number.isFinite(retryAfterMs) &&
					retryAfterMs > 0
						? Math.min(retryAfterMs, MAX_TIMER_DELAY_MS)
						: 0;
				const delay = Math.max(baseBackoff, retryDelay);
				retryAfterMs = null;
				await new Promise<void>((resolve) => {
					let settled = false;
					const finish = () => {
						if (settled) return;
						settled = true;
						if (this.timer !== null) {
							clearTimeout(this.timer);
							this.timer = null;
						}
						this.wakeTimer = null;
						resolve();
					};
					this.wakeTimer = finish;
					this.timer = setTimeout(finish, delay);
				});
				if (!this.isCurrent(gen)) return;
			}
		} finally {
			if (this.generation === gen) this.running = false;
		}
	}
}
