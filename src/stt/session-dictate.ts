/**
 * Pure, zero-React coordinator for session-backed long voice dictation
 * (`POST /api/transcribe/sessions*` on the paired mobile relay).
 *
 * Design invariants this module guarantees:
 *
 * 1. **Zero leaked audio files on device.** Every `MicrophoneRecording` passed
 *    to `enqueueChunk` is guaranteed to pass through `deps.discard(recording)`
 *    exactly once once its upload settles — on success, pure-silence skip,
 *    terminal failure, graceful `501`/`404` fallback, explicit `cancel()`, or
 *    re-thrown `401` (`clear-all`).
 * 2. **Strict sequential chunk ordering with deterministic idempotency.**
 *    Chunks upload one at a time (`chunkIndex = 0, 1, 2, ...`) with
 *    `idempotencyKey = "${takeId}-${chunkIndex}"` and up to 2 transient retries
 *    on `502`/`503`/`429`/network errors (never retrying `401` or fail-closed
 *    Voice Lock refusals).
 * 3. **Progressive non-auto-send output.** Voiced chunks emit via `onChunkText`
 *    as they settle (for incremental draft append only — intermediate chunks
 *    never auto-send), while pure-silence chunks are skipped cleanly and
 *    accumulate `silenceSkippedSecs`.
 * 4. **Seamless backward-compatible fallback.** A `501`
 *    (`transcription_sessions_disabled`) or `404` from session creation signals
 *    graceful fallback to single-shot `POST /api/transcribe` (and if chunk 0 was
 *    already queued during that race, uploads it via optional
 *    `deps.fallbackTranscribe` with zero lost audio).
 * 5. **No Radient credentials or direct upstream calls.** All transport goes
 *    exclusively through injected paired Mobile Relay endpoint delegates.
 *
 * No React, no React Native, no filesystem imports.
 */

import { isRelayError } from "@/relay";
import type { CreateTranscriptionSessionRequest } from "@/relay/endpoints";
import { isValidTranscriptionSessionId } from "@/relay/endpoints";
import { dictate, type TranscribeWireResult } from "@/stt/dictate";
import { joinDraft } from "@/stt/dictation";
import type { MicrophoneRecording } from "@/stt/recorder";
import {
	type FilteredEmptyReason,
	STT_COPY,
	transcribeOutcome,
	type VoiceLockErrorCode,
} from "@/stt/transcribe";

/** Maximum retries on transient chunk/complete transport or 429/502/503 errors. */
export const CHUNK_MAX_TRANSIENT_RETRIES = 2;

const DEFAULT_RETRY_BASE_MS = 250;

export interface ChunkedSessionStats {
	chunksCompleted: number;
	silenceSkippedSecs: number;
	backgroundWordsFiltered: number;
	degradedWarning?: string;
}

export interface ChunkedFallbackInfo {
	status: number;
	reason: "disabled" | "not_found";
}

export type ChunkedStartResult =
	| { kind: "ready"; sessionId: string }
	| ({ kind: "fallback" } & ChunkedFallbackInfo)
	| { kind: "cancelled" }
	| { kind: "failed"; sentence: string; code?: VoiceLockErrorCode };

export type ChunkedFinishResult =
	| {
			kind: "completed";
			totalText: string;
			lastPath: string;
			chunksCompleted: number;
			silenceSkippedSecs: number;
			backgroundWordsFiltered: number;
			degradedWarning?: string;
	  }
	| {
			kind: "empty";
			chunksCompleted: number;
			silenceSkippedSecs: number;
	  }
	| {
			kind: "filtered_empty";
			reason: FilteredEmptyReason;
			sentence: string;
			backgroundWordsFiltered: number;
			chunksCompleted: number;
			silenceSkippedSecs: number;
	  }
	| ({ kind: "fallback" } & ChunkedFallbackInfo)
	| { kind: "cancelled" }
	| {
			kind: "failed";
			sentence: string;
			code?: VoiceLockErrorCode;
			/** True when earlier chunks already landed text in the user's draft. */
			hadPartialText: boolean;
	  };

export interface ChunkedDictationDeps {
	createSession: (
		body?: CreateTranscriptionSessionRequest,
		options?: { signal?: AbortSignal },
	) => Promise<TranscribeWireResult>;
	appendChunk: (
		sessionId: string,
		chunk: {
			recording: MicrophoneRecording;
			chunkIndex: number;
			idempotencyKey: string;
		},
		options?: { signal?: AbortSignal },
	) => Promise<TranscribeWireResult>;
	completeSession: (
		sessionId: string,
		options?: { signal?: AbortSignal },
	) => Promise<TranscribeWireResult>;
	cancelSession: (
		sessionId: string,
		options?: { signal?: AbortSignal },
	) => Promise<TranscribeWireResult>;
	/** Deletes one local `.m4a` file. Called exactly once per enqueued recording. */
	discard: (recording: MicrophoneRecording) => Promise<void>;
	/** Optional single-shot `POST /api/transcribe` delegate used if chunk 0 was
	 *  already queued when session creation answered `501`/`404` fallback. */
	fallbackTranscribe?: (
		recording: MicrophoneRecording,
		options?: { signal?: AbortSignal },
	) => Promise<TranscribeWireResult>;
}

export interface ChunkedDictationCallbacks {
	/** Called progressively when a voiced chunk or completion tail yields text.
	 *  Callers MUST append as an edit and NEVER auto-send intermediate chunks. */
	onChunkText?: (
		text: string,
		path: string,
		stats: ChunkedSessionStats,
	) => void;
	/** Called when chunk count or skipped-silence seconds advance. */
	onMetrics?: (stats: ChunkedSessionStats) => void;
	/** Called when session creation answers `501` or `404` so the live recorder
	 *  can drop back to single-shot (120 s cap) without losing ongoing audio. */
	onFallback?: (info: ChunkedFallbackInfo) => void;
	/** Called on a terminal non-401 error during background chunk upload. */
	onError?: (sentence: string, code?: VoiceLockErrorCode) => void;
	/** Called immediately when any session/chunk request raises `401` (`clear-all`). */
	onUnauthorized?: (cause: unknown) => void;
}

export interface ChunkedDictationOptions {
	takeId: string;
	deps: ChunkedDictationDeps;
	callbacks?: ChunkedDictationCallbacks;
	createBody?: Omit<CreateTranscriptionSessionRequest, "idempotency_key">;
	maxTransientRetries?: number;
	retryDelayMs?: (attempt: number) => number;
}

interface QueuedChunk {
	recording: MicrophoneRecording;
	chunkIndex: number;
	idempotencyKey: string;
	discarded: boolean;
	discardOnce: () => Promise<void>;
}

function parseJsonObject(bodyText: string): Record<string, unknown> | null {
	if (bodyText.trim() === "") return null;
	try {
		const parsed: unknown = JSON.parse(bodyText);
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed)
		) {
			return null;
		}
		return parsed as Record<string, unknown>;
	} catch {
		return null;
	}
}

function nonEmptyString(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function nonNegativeNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: null;
}

function extractErrorCode(
	record: Record<string, unknown> | null,
): string | null {
	if (record === null) return null;
	const direct =
		nonEmptyString(record.code) ?? nonEmptyString(record.error_code);
	if (direct !== null) return direct;
	for (const key of ["detail", "error"] as const) {
		const nested = record[key];
		if (
			typeof nested === "object" &&
			nested !== null &&
			!Array.isArray(nested)
		) {
			const nestedRec = nested as Record<string, unknown>;
			const code =
				nonEmptyString(nestedRec.code) ?? nonEmptyString(nestedRec.error_code);
			if (code !== null) return code;
		}
	}
	return null;
}

function extractSessionId(
	record: Record<string, unknown> | null,
): string | null {
	if (record === null) return null;
	const candidates: unknown[] = [
		record.session_id,
		record.transcription_session_id,
		record.id,
	];
	const nested = record.session;
	if (typeof nested === "object" && nested !== null && !Array.isArray(nested)) {
		const nestedRec = nested as Record<string, unknown>;
		candidates.push(nestedRec.session_id, nestedRec.id);
	}
	for (const candidate of candidates) {
		const str = nonEmptyString(candidate);
		if (str !== null && isValidTranscriptionSessionId(str)) return str;
	}
	return null;
}

interface ParsedSilenceInfo {
	deltaSecs: number | null;
	totalSecs: number | null;
	isSilenceSkipped: boolean;
}

function extractSilenceInfo(
	record: Record<string, unknown>,
	recordingDurationMs: number,
): ParsedSilenceInfo {
	const vad =
		typeof record.vad === "object" &&
		record.vad !== null &&
		!Array.isArray(record.vad)
			? (record.vad as Record<string, unknown>)
			: null;
	const stats =
		typeof record.stats === "object" &&
		record.stats !== null &&
		!Array.isArray(record.stats)
			? (record.stats as Record<string, unknown>)
			: null;

	const totalSecs =
		nonNegativeNumber(record.silence_skipped_secs_total) ??
		nonNegativeNumber(record.total_silence_skipped_s) ??
		nonNegativeNumber(record.total_silence_skipped_secs) ??
		nonNegativeNumber(record.total_silence_skipped_seconds) ??
		nonNegativeNumber(vad?.silence_skipped_secs_total) ??
		nonNegativeNumber(vad?.total_silence_skipped_s) ??
		nonNegativeNumber(stats?.silence_skipped_secs_total) ??
		nonNegativeNumber(stats?.total_silence_skipped_s) ??
		null;

	let deltaSecs =
		nonNegativeNumber(record.silence_skipped_s) ??
		nonNegativeNumber(record.silence_skipped_secs) ??
		nonNegativeNumber(record.silence_skipped_seconds) ??
		nonNegativeNumber(record.silence_duration_s) ??
		nonNegativeNumber(vad?.silence_skipped_s) ??
		nonNegativeNumber(vad?.silence_duration_s) ??
		nonNegativeNumber(stats?.silence_skipped_s) ??
		null;

	if (deltaSecs === null) {
		const ms =
			nonNegativeNumber(record.silence_skipped_ms) ??
			nonNegativeNumber(record.silence_ms) ??
			nonNegativeNumber(vad?.silence_skipped_ms) ??
			nonNegativeNumber(vad?.silence_ms) ??
			null;
		if (ms !== null) deltaSecs = ms / 1000;
	}

	const isSilenceSkipped =
		record.skipped_silence === true ||
		vad?.skipped_silence === true ||
		record.skipped === true ||
		record.silence_only === true ||
		record.voiced === false ||
		vad?.voiced === false ||
		vad?.skipped === true ||
		record.status === "skipped_silence";

	if (deltaSecs === null && isSilenceSkipped && recordingDurationMs > 0) {
		deltaSecs = recordingDurationMs / 1000;
	}

	return { deltaSecs, totalSecs, isSilenceSkipped };
}

function isTransientStatus(status: number, bodyText: string): boolean {
	if (status === 429 || status === 502) return true;
	if (status === 503) {
		/* Fail-closed Voice Lock refusals (`isolation_unavailable`) are terminal,
		 * never retried silently. Ordinary 503 outages ARE transient. */
		const code = extractErrorCode(parseJsonObject(bodyText));
		return code !== "isolation_unavailable";
	}
	return false;
}

function isClearAllAuthError(cause: unknown): boolean {
	return isRelayError(cause) && cause.envelope === "clear-all";
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
	if (ms <= 0 || signal.aborted) return Promise.resolve();
	return new Promise((resolve) => {
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * Coordinates one long-dictation take across `/api/transcribe/sessions*`.
 *
 * Lifecycle:
 * 1. Construct per take with a fresh `takeId`.
 * 2. Call `start()` immediately when recording begins.
 * 3. Call `enqueueChunk(recording)` each time a segment rotates or pauses.
 * 4. Call `finish()` when the reader stops/confirms, OR `cancel()` on discard/send.
 */
export class ChunkedDictationCoordinator {
	private readonly takeId: string;
	private readonly deps: ChunkedDictationDeps;
	private readonly callbacks: ChunkedDictationCallbacks;
	private readonly createBody?: Omit<
		CreateTranscriptionSessionRequest,
		"idempotency_key"
	>;
	private readonly maxTransientRetries: number;
	private readonly retryDelayMs: (attempt: number) => number;

	private readonly controller = new AbortController();
	private readonly queue: QueuedChunk[] = [];
	private drainPromise: Promise<void> | null = null;
	private startPromise: Promise<ChunkedStartResult> | null = null;

	private sessionId: string | null = null;
	private nextChunkIndex = 0;
	private cancelled = false;
	private finished = false;
	private fallbackInfo: ChunkedFallbackInfo | null = null;
	private fallbackCompletedSingleShot = false;
	private terminalFailure: {
		sentence: string;
		code?: VoiceLockErrorCode;
	} | null = null;
	private unauthorizedError: unknown = null;

	private emittedText = "";
	private readonly appendedChunkIndices = new Set<number>();
	private lastPath = "";
	private chunksCompleted = 0;
	private silenceSkippedSecs = 0;
	private backgroundWordsFiltered = 0;
	private degradedWarning: string | undefined = undefined;
	private filteredEmpty: {
		reason: FilteredEmptyReason;
		sentence: string;
	} | null = null;

	constructor(options: ChunkedDictationOptions) {
		this.takeId = options.takeId;
		this.deps = options.deps;
		this.callbacks = options.callbacks ?? {};
		this.createBody = options.createBody;
		this.maxTransientRetries =
			options.maxTransientRetries ?? CHUNK_MAX_TRANSIENT_RETRIES;
		this.retryDelayMs =
			options.retryDelayMs ??
			((attempt) => DEFAULT_RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1));
	}

	/** Current server-issued session id (`tsess_...`), once created. */
	get activeSessionId(): string | null {
		return this.sessionId;
	}

	/** Snapshot of current session metrics. */
	getStats(): ChunkedSessionStats {
		return {
			chunksCompleted: this.chunksCompleted,
			silenceSkippedSecs: this.silenceSkippedSecs,
			backgroundWordsFiltered: this.backgroundWordsFiltered,
			...(this.degradedWarning !== undefined
				? { degradedWarning: this.degradedWarning }
				: null),
		};
	}

	private makeQueuedChunk(recording: MicrophoneRecording): QueuedChunk {
		const chunkIndex = this.nextChunkIndex++;
		const idempotencyKey = `${this.takeId}-${chunkIndex}`;
		const item: QueuedChunk = {
			recording,
			chunkIndex,
			idempotencyKey,
			discarded: false,
			discardOnce: async () => {
				if (item.discarded) return;
				item.discarded = true;
				try {
					await this.deps.discard(recording);
				} catch {
					/* Cleanup never fails the transcription result. */
				}
			},
		};
		return item;
	}

	private async discardRemainingQueue(): Promise<void> {
		const pending = this.queue.splice(0);
		await Promise.all(pending.map((item) => item.discardOnce()));
	}

	private recordUnauthorized(cause: unknown): void {
		if (this.unauthorizedError === null) {
			this.unauthorizedError = cause;
			this.callbacks.onUnauthorized?.(cause);
		}
	}

	private recordTerminalFailure(
		sentence: string,
		code?: VoiceLockErrorCode,
	): void {
		if (this.terminalFailure === null) {
			this.terminalFailure = { sentence, code };
			this.callbacks.onError?.(sentence, code);
		}
	}

	/**
	 * Opens the remote transcription session on the paired mobile relay.
	 * Idempotent — repeated calls share the same promise.
	 */
	start(): Promise<ChunkedStartResult> {
		if (this.startPromise !== null) return this.startPromise;
		this.startPromise = this.runStart();
		return this.startPromise;
	}

	private async runStart(): Promise<ChunkedStartResult> {
		if (this.cancelled) return { kind: "cancelled" };
		let wire: TranscribeWireResult;
		try {
			wire = await this.deps.createSession(
				{
					...(this.createBody ?? {}),
					idempotency_key: this.takeId,
				},
				{ signal: this.controller.signal },
			);
		} catch (cause) {
			if (isClearAllAuthError(cause)) {
				this.recordUnauthorized(cause);
				await this.discardRemainingQueue();
				throw cause;
			}
			if (this.cancelled || this.controller.signal.aborted) {
				return { kind: "cancelled" };
			}
			this.recordTerminalFailure(STT_COPY.retry);
			return { kind: "failed", sentence: STT_COPY.retry };
		}

		const parsed = parseJsonObject(wire.text);
		const errorCode = extractErrorCode(parsed);

		if (
			wire.status === 404 ||
			wire.status === 501 ||
			errorCode === "transcription_sessions_disabled"
		) {
			const info: ChunkedFallbackInfo = {
				status: wire.status,
				reason: wire.status === 404 ? "not_found" : "disabled",
			};
			this.fallbackInfo = info;
			if (!this.cancelled) {
				this.callbacks.onFallback?.(info);
			}
			return { kind: "fallback", ...info };
		}

		if (wire.status === 200 || wire.status === 201) {
			const id = extractSessionId(parsed);
			if (id === null) {
				this.recordTerminalFailure(STT_COPY.malformed);
				return { kind: "failed", sentence: STT_COPY.malformed };
			}
			this.sessionId = id;
			const initialPath = nonEmptyString(parsed?.path);
			if (initialPath !== null) this.lastPath = initialPath;

			/* If cancel() raced ahead of createSession returning the id, clean up
			 * the newly created server session immediately so it never orphans. */
			if (this.cancelled) {
				void this.bestEffortCancelRemote(id);
				return { kind: "cancelled" };
			}
			return { kind: "ready", sessionId: id };
		}

		const outcome = transcribeOutcome(wire.status, wire.text);
		const sentence =
			outcome.kind === "failed" ? outcome.sentence : STT_COPY.retry;
		const code = outcome.kind === "failed" ? outcome.code : undefined;
		this.recordTerminalFailure(sentence, code);
		return { kind: "failed", sentence, code };
	}

	/**
	 * Enqueues one rotated `.m4a` recording segment for sequential upload.
	 * Guarantees `deps.discard(recording)` is called exactly once in every arm.
	 */
	enqueueChunk(recording: MicrophoneRecording): void {
		const item = this.makeQueuedChunk(recording);
		if (
			this.cancelled ||
			this.finished ||
			this.unauthorizedError !== null ||
			this.terminalFailure !== null ||
			(this.fallbackInfo !== null &&
				(this.deps.fallbackTranscribe === undefined ||
					this.fallbackCompletedSingleShot))
		) {
			void item.discardOnce();
			return;
		}
		this.queue.push(item);
		this.ensureDraining();
	}

	private ensureDraining(): void {
		if (this.drainPromise !== null) return;
		this.drainPromise = this.drainQueue().finally(() => {
			this.drainPromise = null;
			if (this.queue.length > 0 && !this.cancelled) {
				this.ensureDraining();
			}
		});
	}

	private async drainQueue(): Promise<void> {
		let startResult: ChunkedStartResult;
		try {
			startResult = await this.start();
		} catch (cause) {
			if (isClearAllAuthError(cause)) {
				this.recordUnauthorized(cause);
			}
			await this.discardRemainingQueue();
			return;
		}

		if (
			this.cancelled ||
			startResult.kind === "cancelled" ||
			startResult.kind === "failed"
		) {
			await this.discardRemainingQueue();
			return;
		}

		if (startResult.kind === "fallback") {
			await this.drainFallbackQueue();
			return;
		}

		const sessionId = startResult.sessionId;
		while (this.queue.length > 0) {
			if (
				this.cancelled ||
				this.unauthorizedError !== null ||
				this.terminalFailure !== null
			) {
				await this.discardRemainingQueue();
				return;
			}
			const item = this.queue.shift();
			if (item === undefined) break;
			await this.processChunk(sessionId, item);
		}
	}

	/** If chunk 0 was already queued before `createSession` answered `501`/`404`,
	 *  upload it through single-shot `dictate()` when `fallbackTranscribe` is wired
	 *  so zero audio is lost, while still guaranteeing every `.m4a` is discarded. */
	private async drainFallbackQueue(): Promise<void> {
		const fallbackTranscribe = this.deps.fallbackTranscribe;
		if (fallbackTranscribe === undefined || this.fallbackCompletedSingleShot) {
			await this.discardRemainingQueue();
			return;
		}
		const first = this.queue.shift();
		await this.discardRemainingQueue();
		if (first === undefined) return;
		this.fallbackCompletedSingleShot = true;
		try {
			const outcome = await dictate(
				first.recording,
				{
					transcribe: fallbackTranscribe,
					discard: async () => first.discardOnce(),
				},
				{ signal: this.controller.signal },
			);
			if (this.cancelled) return;
			this.chunksCompleted += 1;
			if (outcome.kind === "transcript") {
				if (outcome.path) this.lastPath = outcome.path;
				if (outcome.speakerIsolation !== undefined) {
					this.backgroundWordsFiltered +=
						outcome.speakerIsolation.backgroundWordsFiltered;
				}
				if (outcome.degradedWarning !== undefined) {
					this.degradedWarning = outcome.degradedWarning;
				}
				this.emitTextChunk(outcome.text, outcome.path || this.lastPath);
			} else if (outcome.kind === "filtered_empty") {
				this.backgroundWordsFiltered += outcome.backgroundWordsFiltered;
				this.filteredEmpty = {
					reason: outcome.reason,
					sentence: outcome.sentence,
				};
				this.callbacks.onMetrics?.(this.getStats());
			} else if (outcome.kind === "failed") {
				this.recordTerminalFailure(outcome.sentence, outcome.code);
			} else {
				this.callbacks.onMetrics?.(this.getStats());
			}
		} catch (cause) {
			await first.discardOnce();
			if (isClearAllAuthError(cause)) {
				this.recordUnauthorized(cause);
				return;
			}
			if (!this.cancelled && !this.controller.signal.aborted) {
				this.recordTerminalFailure(STT_COPY.retry);
			}
		}
	}

	private async processChunk(
		sessionId: string,
		item: QueuedChunk,
	): Promise<void> {
		let wire: TranscribeWireResult | null = null;
		let caughtError: unknown = null;

		try {
			for (let attempt = 0; attempt <= this.maxTransientRetries; attempt++) {
				if (this.cancelled || this.controller.signal.aborted) return;
				wire = null;
				caughtError = null;
				try {
					wire = await this.deps.appendChunk(
						sessionId,
						{
							recording: item.recording,
							chunkIndex: item.chunkIndex,
							idempotencyKey: item.idempotencyKey,
						},
						{ signal: this.controller.signal },
					);
				} catch (cause) {
					if (isClearAllAuthError(cause)) {
						this.recordUnauthorized(cause);
						return;
					}
					if (this.cancelled || this.controller.signal.aborted) return;
					caughtError = cause;
					if (attempt < this.maxTransientRetries) {
						await sleepAbortable(
							this.retryDelayMs(attempt + 1),
							this.controller.signal,
						);
						continue;
					}
					break;
				}

				if (wire.status === 200 || wire.status === 201) {
					break;
				}
				if (
					isTransientStatus(wire.status, wire.text) &&
					attempt < this.maxTransientRetries
				) {
					await sleepAbortable(
						this.retryDelayMs(attempt + 1),
						this.controller.signal,
					);
					continue;
				}
				break;
			}
		} finally {
			/* Hard local-audio cleanup rule: the local `.m4a` file MUST be deleted
			 * once this chunk settles, whatever it settled to (including 401/cancel). */
			await item.discardOnce();
		}

		if (this.unauthorizedError !== null) {
			await this.discardRemainingQueue();
			return;
		}
		if (this.cancelled || this.controller.signal.aborted) return;

		if (caughtError !== null || wire === null) {
			this.recordTerminalFailure(STT_COPY.retry);
			await this.discardRemainingQueue();
			return;
		}

		if (wire.status === 200 || wire.status === 201) {
			this.handleChunkSuccess(
				wire.text,
				item.recording.durationMs,
				item.chunkIndex,
			);
			return;
		}

		const outcome = transcribeOutcome(wire.status, wire.text);
		const sentence =
			outcome.kind === "failed" ? outcome.sentence : STT_COPY.retry;
		const code = outcome.kind === "failed" ? outcome.code : undefined;
		this.recordTerminalFailure(sentence, code);
		await this.discardRemainingQueue();
	}

	private applySilenceMetrics(
		record: Record<string, unknown>,
		recordingDurationMs: number,
	): ParsedSilenceInfo {
		const silence = extractSilenceInfo(record, recordingDurationMs);
		if (silence.totalSecs !== null) {
			this.silenceSkippedSecs = Math.max(
				this.silenceSkippedSecs,
				silence.totalSecs,
			);
		} else if (silence.deltaSecs !== null) {
			this.silenceSkippedSecs += silence.deltaSecs;
		}
		return silence;
	}

	private emitTextChunk(rawText: string, path: string): void {
		const cleaned = rawText.trim();
		if (cleaned === "") {
			this.callbacks.onMetrics?.(this.getStats());
			return;
		}
		this.emittedText = joinDraft(this.emittedText, cleaned);
		if (path !== "") this.lastPath = path;
		this.callbacks.onChunkText?.(cleaned, this.lastPath, this.getStats());
	}

	private handleChunkSuccess(
		bodyText: string,
		recordingDurationMs: number,
		chunkIndex: number,
	): void {
		const record = parseJsonObject(bodyText);
		if (record === null) {
			this.recordTerminalFailure(STT_COPY.malformed);
			return;
		}
		this.chunksCompleted += 1;
		this.appendedChunkIndices.add(chunkIndex);
		if (
			typeof record.chunk_index === "number" &&
			Number.isInteger(record.chunk_index) &&
			record.chunk_index >= 0
		) {
			this.appendedChunkIndices.add(record.chunk_index);
		}
		const silence = this.applySilenceMetrics(record, recordingDurationMs);

		const responsePath = nonEmptyString(record.path);
		if (responsePath !== null) this.lastPath = responsePath;

		const vad =
			typeof record.vad === "object" &&
			record.vad !== null &&
			!Array.isArray(record.vad)
				? (record.vad as Record<string, unknown>)
				: null;
		if (record.skipped_silence === true || vad?.skipped_silence === true) {
			/* Server-side VAD marked the whole chunk as skipped silence: never emit
			 * text, even if placeholder/status strings accompanied the response. */
			this.callbacks.onMetrics?.(this.getStats());
			return;
		}

		/* Pure silence or VAD-buffered chunks may omit `text` or return `""`. */
		const text = typeof record.text === "string" ? record.text : "";
		const hasSpeakerIsolation =
			record.speaker_isolation !== undefined &&
			record.speaker_isolation !== null;

		if (hasSpeakerIsolation) {
			const normalizedBody =
				typeof record.text === "string"
					? bodyText
					: JSON.stringify({ ...record, text: "" });
			const outcome = transcribeOutcome(200, normalizedBody);
			if (outcome.kind === "failed") {
				this.recordTerminalFailure(outcome.sentence, outcome.code);
				return;
			}
			if (outcome.kind === "filtered_empty") {
				this.backgroundWordsFiltered += outcome.backgroundWordsFiltered;
				this.filteredEmpty = {
					reason: outcome.reason,
					sentence: outcome.sentence,
				};
				this.callbacks.onMetrics?.(this.getStats());
				return;
			}
			if (outcome.kind === "transcript") {
				if (outcome.speakerIsolation !== undefined) {
					this.backgroundWordsFiltered +=
						outcome.speakerIsolation.backgroundWordsFiltered;
				}
				if (outcome.degradedWarning !== undefined) {
					this.degradedWarning = outcome.degradedWarning;
				}
				this.emitTextChunk(outcome.text, outcome.path || this.lastPath);
				return;
			}
			this.callbacks.onMetrics?.(this.getStats());
			return;
		}

		if (silence.isSilenceSkipped || text.trim() === "") {
			/* Pure-silence or empty chunk: skip cleanly without emitting text. */
			this.callbacks.onMetrics?.(this.getStats());
			return;
		}

		this.emitTextChunk(text, this.lastPath);
	}

	/**
	 * Drains all queued chunks, calls `POST /api/transcribe/sessions/{id}/complete`,
	 * emits any final tail-flush text, and returns the settled session outcome.
	 *
	 * Re-throws `401` (`envelope: "clear-all"`) after ensuring all chunks are discarded.
	 */
	async finish(): Promise<ChunkedFinishResult> {
		this.finished = true;

		let startResult: ChunkedStartResult;
		try {
			startResult = await this.start();
		} catch (cause) {
			await this.discardRemainingQueue();
			if (isClearAllAuthError(cause)) throw cause;
			return {
				kind: "failed",
				sentence: STT_COPY.retry,
				hadPartialText: this.emittedText !== "",
			};
		}

		/* Drain any queued chunks (including chunks pushed just before finish()). */
		while (this.drainPromise !== null || this.queue.length > 0) {
			if (this.drainPromise === null) this.ensureDraining();
			await this.drainPromise;
		}

		if (this.unauthorizedError !== null) {
			throw this.unauthorizedError;
		}
		if (this.cancelled || startResult.kind === "cancelled") {
			return { kind: "cancelled" };
		}

		if (startResult.kind === "fallback") {
			if (this.fallbackCompletedSingleShot) {
				if (this.terminalFailure !== null) {
					return {
						kind: "failed",
						sentence: this.terminalFailure.sentence,
						code: this.terminalFailure.code,
						hadPartialText: this.emittedText !== "",
					};
				}
				return this.buildCompletedOutcome();
			}
			return {
				kind: "fallback",
				status: startResult.status,
				reason: startResult.reason,
			};
		}

		if (this.terminalFailure !== null) {
			return {
				kind: "failed",
				sentence: this.terminalFailure.sentence,
				code: this.terminalFailure.code,
				hadPartialText: this.emittedText !== "",
			};
		}
		if (startResult.kind === "failed") {
			return {
				kind: "failed",
				sentence: startResult.sentence,
				code: startResult.code,
				hadPartialText: this.emittedText !== "",
			};
		}

		const sessionId = startResult.sessionId;
		let wire: TranscribeWireResult | null = null;
		let caughtError: unknown = null;

		for (let attempt = 0; attempt <= this.maxTransientRetries; attempt++) {
			if (this.cancelled || this.controller.signal.aborted) {
				return { kind: "cancelled" };
			}
			wire = null;
			caughtError = null;
			try {
				wire = await this.deps.completeSession(sessionId, {
					signal: this.controller.signal,
				});
			} catch (cause) {
				if (isClearAllAuthError(cause)) {
					this.recordUnauthorized(cause);
					throw cause;
				}
				if (this.cancelled || this.controller.signal.aborted) {
					return { kind: "cancelled" };
				}
				caughtError = cause;
				if (attempt < this.maxTransientRetries) {
					await sleepAbortable(
						this.retryDelayMs(attempt + 1),
						this.controller.signal,
					);
					continue;
				}
				break;
			}
			if (wire.status === 200 || wire.status === 201) break;
			if (
				isTransientStatus(wire.status, wire.text) &&
				attempt < this.maxTransientRetries
			) {
				await sleepAbortable(
					this.retryDelayMs(attempt + 1),
					this.controller.signal,
				);
				continue;
			}
			break;
		}

		if (this.cancelled || this.controller.signal.aborted) {
			return { kind: "cancelled" };
		}
		if (caughtError !== null || wire === null) {
			return {
				kind: "failed",
				sentence: STT_COPY.retry,
				hadPartialText: this.emittedText !== "",
			};
		}
		if (wire.status !== 200 && wire.status !== 201) {
			const outcome = transcribeOutcome(wire.status, wire.text);
			return {
				kind: "failed",
				sentence: outcome.kind === "failed" ? outcome.sentence : STT_COPY.retry,
				code: outcome.kind === "failed" ? outcome.code : undefined,
				hadPartialText: this.emittedText !== "",
			};
		}

		this.handleCompleteSuccess(wire.text);
		const completionFailure = this.getTerminalFailure();
		if (completionFailure !== null) {
			return {
				kind: "failed",
				sentence: completionFailure.sentence,
				code: completionFailure.code,
				hadPartialText: this.emittedText !== "",
			};
		}
		return this.buildCompletedOutcome();
	}

	private getTerminalFailure(): {
		sentence: string;
		code?: VoiceLockErrorCode;
	} | null {
		return this.terminalFailure;
	}

	private handleCompleteSuccess(bodyText: string): void {
		const record = parseJsonObject(bodyText);
		if (record === null) return;
		this.applySilenceMetrics(record, 0);

		const responsePath = nonEmptyString(record.path);
		if (responsePath !== null) this.lastPath = responsePath;

		const hasSpeakerIsolation =
			record.speaker_isolation !== undefined &&
			record.speaker_isolation !== null;

		/* Compute tail flush delta without EVER duplicating already-appended chunks.
		 * In `radient-ml/agent-server` PR #782, `POST .../complete` returns
		 * `TranscriptionSessionDetailResponse`, where top-level `text` is the FULL
		 * assembled transcript across all committed chunks while the trailing flush
		 * delta sits inside `chunks[]` with `is_flush: true`. */
		const explicitTail =
			typeof record.tail_text === "string"
				? record.tail_text
				: typeof record.delta_text === "string"
					? record.delta_text
					: typeof record.flushed_text === "string"
						? record.flushed_text
						: null;

		const rawChunks = Array.isArray(record.chunks) ? record.chunks : null;
		let tailToEmit = "";

		if (explicitTail !== null) {
			tailToEmit = explicitTail.trim();
		} else if (rawChunks !== null && rawChunks.length > 0) {
			/* Extract ONLY flush chunks (`is_flush === true`) or chunks whose
			 * `chunk_index` has not yet been appended during live chunk uploads. */
			let assembledDelta = "";
			for (const rawEntry of rawChunks) {
				if (
					typeof rawEntry !== "object" ||
					rawEntry === null ||
					Array.isArray(rawEntry)
				) {
					continue;
				}
				const entry = rawEntry as Record<string, unknown>;
				const chunkIdx =
					typeof entry.chunk_index === "number" &&
					Number.isInteger(entry.chunk_index) &&
					entry.chunk_index >= 0
						? entry.chunk_index
						: null;
				const isFlush = entry.is_flush === true;
				const isUnseen =
					chunkIdx !== null && !this.appendedChunkIndices.has(chunkIdx);
				if (!isFlush && !isUnseen) continue;
				if (chunkIdx !== null) this.appendedChunkIndices.add(chunkIdx);
				if (entry.skipped_silence === true || entry.skipped === true) continue;

				const entryText =
					typeof entry.text === "string" ? entry.text.trim() : "";
				if (
					entry.speaker_isolation !== undefined &&
					entry.speaker_isolation !== null
				) {
					const chunkOutcome = transcribeOutcome(
						200,
						JSON.stringify({ ...entry, text: entryText }),
					);
					if (chunkOutcome.kind === "failed") {
						this.recordTerminalFailure(
							chunkOutcome.sentence,
							chunkOutcome.code,
						);
						return;
					}
					if (chunkOutcome.kind === "filtered_empty") {
						this.backgroundWordsFiltered +=
							chunkOutcome.backgroundWordsFiltered;
						if (this.emittedText === "" && assembledDelta === "") {
							this.filteredEmpty = {
								reason: chunkOutcome.reason,
								sentence: chunkOutcome.sentence,
							};
						}
						continue;
					}
					if (chunkOutcome.kind === "transcript") {
						if (chunkOutcome.speakerIsolation !== undefined) {
							this.backgroundWordsFiltered +=
								chunkOutcome.speakerIsolation.backgroundWordsFiltered;
						}
						if (chunkOutcome.degradedWarning !== undefined) {
							this.degradedWarning = chunkOutcome.degradedWarning;
						}
						assembledDelta = joinDraft(assembledDelta, chunkOutcome.text);
					}
					continue;
				}
				if (entryText !== "") {
					assembledDelta = joinDraft(assembledDelta, entryText);
				}
			}
			tailToEmit = assembledDelta;
		} else if (typeof record.text === "string") {
			/* Fallback ONLY when `chunks` is absent/empty: emit full text if zero
			 * prior chunk text was emitted, or strictly the non-overlapping suffix
			 * when `record.text` starts with `this.emittedText`. NEVER blindly
			 * append a reformatted full transcript on top of already-emitted text. */
			const trimmed = record.text.trim();
			if (trimmed !== "") {
				if (this.emittedText === "") {
					tailToEmit = trimmed;
				} else if (trimmed === this.emittedText) {
					tailToEmit = "";
				} else if (trimmed.startsWith(this.emittedText)) {
					tailToEmit = trimmed.slice(this.emittedText.length).trim();
				}
			}
		}

		if (hasSpeakerIsolation) {
			const outcome = transcribeOutcome(
				200,
				JSON.stringify({ ...record, text: tailToEmit || this.emittedText }),
			);
			if (outcome.kind === "failed") {
				this.recordTerminalFailure(outcome.sentence, outcome.code);
				return;
			}
			if (outcome.kind === "filtered_empty" && this.emittedText === "") {
				this.backgroundWordsFiltered = Math.max(
					this.backgroundWordsFiltered,
					outcome.backgroundWordsFiltered,
				);
				this.filteredEmpty = {
					reason: outcome.reason,
					sentence: outcome.sentence,
				};
				this.callbacks.onMetrics?.(this.getStats());
				return;
			}
			if (outcome.kind === "transcript") {
				if (outcome.speakerIsolation !== undefined) {
					this.backgroundWordsFiltered = Math.max(
						this.backgroundWordsFiltered,
						outcome.speakerIsolation.backgroundWordsFiltered,
					);
				}
				if (outcome.degradedWarning !== undefined) {
					this.degradedWarning = outcome.degradedWarning;
				}
			}
		}

		if (tailToEmit !== "") {
			this.emitTextChunk(tailToEmit, this.lastPath);
		} else {
			this.callbacks.onMetrics?.(this.getStats());
		}
	}

	private buildCompletedOutcome(): ChunkedFinishResult {
		if (this.emittedText !== "") {
			return {
				kind: "completed",
				totalText: this.emittedText,
				lastPath: this.lastPath,
				chunksCompleted: this.chunksCompleted,
				silenceSkippedSecs: this.silenceSkippedSecs,
				backgroundWordsFiltered: this.backgroundWordsFiltered,
				...(this.degradedWarning !== undefined
					? { degradedWarning: this.degradedWarning }
					: null),
			};
		}
		if (this.filteredEmpty !== null) {
			return {
				kind: "filtered_empty",
				reason: this.filteredEmpty.reason,
				sentence: this.filteredEmpty.sentence,
				backgroundWordsFiltered: this.backgroundWordsFiltered,
				chunksCompleted: this.chunksCompleted,
				silenceSkippedSecs: this.silenceSkippedSecs,
			};
		}
		return {
			kind: "empty",
			chunksCompleted: this.chunksCompleted,
			silenceSkippedSecs: this.silenceSkippedSecs,
		};
	}

	/**
	 * Aborts all in-flight uploads, discards every queued `.m4a` file immediately,
	 * and issues a best-effort `DELETE /api/transcribe/sessions/{id}` if created.
	 */
	async cancel(): Promise<void> {
		if (this.cancelled) return;
		this.cancelled = true;
		this.controller.abort();
		await this.discardRemainingQueue();
		if (this.sessionId !== null) {
			await this.bestEffortCancelRemote(this.sessionId);
		}
	}

	private async bestEffortCancelRemote(sessionId: string): Promise<void> {
		try {
			await this.deps.cancelSession(sessionId);
		} catch {
			/* Best-effort remote cleanup; never surfaces an error on user cancel. */
		}
	}
}
