import { describe, expect, it, vi } from "vitest";

import { t } from "@/i18n";
import { RelayError } from "@/relay";
import {
	ChunkedDictationCoordinator,
	type ChunkedDictationDeps,
	type ChunkedFallbackInfo,
	type ChunkedSessionStats,
	type TranscribeWireResult,
} from "@/stt/dictate";
import type { MicrophoneRecording } from "@/stt/recorder";
import { STT_COPY } from "@/stt/transcribe";

const SESSION_ID = "tsess_0192abcd-ef34-5678-90ab-cdef12345678";

function makeChunk(index: number, durationMs = 30_000): MicrophoneRecording {
	return {
		uri: `file:///cache/chunk-${index}.m4a`,
		mimeType: "audio/mp4",
		name: `chunk-${index}.m4a`,
		durationMs,
	};
}

function makeHarness(overrides?: Partial<ChunkedDictationDeps>) {
	const discarded: string[] = [];
	const uploaded: Array<{
		sessionId: string;
		uri: string;
		chunkIndex: number;
		idempotencyKey: string;
	}> = [];
	const cancelledSessions: string[] = [];
	let completedSessions = 0;

	const deps: ChunkedDictationDeps = {
		createSession: async () => ({
			status: 201,
			text: JSON.stringify({
				session_id: SESSION_ID,
				path: "provider_stt_radient",
			}),
		}),
		appendChunk: async (sessionId, chunk) => {
			uploaded.push({
				sessionId,
				uri: chunk.recording.uri,
				chunkIndex: chunk.chunkIndex,
				idempotencyKey: chunk.idempotencyKey,
			});
			return {
				status: 200,
				text: JSON.stringify({
					text: `segment ${chunk.chunkIndex}`,
					path: "provider_stt_radient",
				}),
			};
		},
		completeSession: async () => {
			completedSessions += 1;
			return {
				status: 200,
				text: JSON.stringify({ tail_text: "" }),
			};
		},
		cancelSession: async (sessionId) => {
			cancelledSessions.push(sessionId);
			return { status: 200, text: "{}" };
		},
		discard: async (recording) => {
			discarded.push(recording.uri);
		},
		...overrides,
	};

	return {
		deps,
		discarded,
		uploaded,
		cancelledSessions,
		get completedSessions() {
			return completedSessions;
		},
	};
}

describe("ChunkedDictationCoordinator", () => {
	it("uploads >2 min multi-chunk sequence sequentially with deterministic idempotency keys, progressive text, tail flush, and zero leaked .m4a files", async () => {
		const emitted: Array<{
			text: string;
			path: string;
			stats: ChunkedSessionStats;
		}> = [];
		const inFlightOrder: string[] = [];

		const h = makeHarness({
			appendChunk: async (sessionId, chunk) => {
				inFlightOrder.push(`start-${chunk.chunkIndex}`);
				await Promise.resolve();
				inFlightOrder.push(`end-${chunk.chunkIndex}`);
				h.uploaded.push({
					sessionId,
					uri: chunk.recording.uri,
					chunkIndex: chunk.chunkIndex,
					idempotencyKey: chunk.idempotencyKey,
				});
				return {
					status: 200,
					text: JSON.stringify({
						text: `chunk ${chunk.chunkIndex} speech`,
						path: "provider_stt_radient",
						silence_skipped_s: chunk.chunkIndex === 2 ? 6.5 : 0,
					}),
				};
			},
			completeSession: async () => ({
				status: 200,
				text: JSON.stringify({
					tail_text: "closing words.",
					path: "provider_stt_radient",
				}),
			}),
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-meeting-1",
			deps: h.deps,
			retryDelayMs: () => 0,
			callbacks: {
				onChunkText: (text, path, stats) => {
					emitted.push({ text, path, stats });
				},
			},
		});

		expect(await coordinator.start()).toEqual({
			kind: "ready",
			sessionId: SESSION_ID,
		});

		// 5 x 30s = 2m30s (>2 min single-shot limit).
		const chunks = [0, 1, 2, 3, 4].map((i) => makeChunk(i, 30_000));
		for (const rec of chunks) {
			coordinator.enqueueChunk(rec);
		}

		const result = await coordinator.finish();
		expect(result).toEqual({
			kind: "completed",
			totalText:
				"chunk 0 speech chunk 1 speech chunk 2 speech chunk 3 speech chunk 4 speech closing words.",
			lastPath: "provider_stt_radient",
			chunksCompleted: 5,
			silenceSkippedSecs: 6.5,
			backgroundWordsFiltered: 0,
			draftOnly: false,
		});

		// Strictly sequential: each chunk finishes before the next starts.
		expect(inFlightOrder).toEqual([
			"start-0",
			"end-0",
			"start-1",
			"end-1",
			"start-2",
			"end-2",
			"start-3",
			"end-3",
			"start-4",
			"end-4",
		]);

		// Deterministic per-chunk idempotency keys.
		expect(h.uploaded.map((u) => [u.chunkIndex, u.idempotencyKey])).toEqual([
			[0, "take-meeting-1-0"],
			[1, "take-meeting-1-1"],
			[2, "take-meeting-1-2"],
			[3, "take-meeting-1-3"],
			[4, "take-meeting-1-4"],
		]);

		// Progressive emissions: 5 chunks + 1 tail flush.
		expect(emitted.map((e) => e.text)).toEqual([
			"chunk 0 speech",
			"chunk 1 speech",
			"chunk 2 speech",
			"chunk 3 speech",
			"chunk 4 speech",
			"closing words.",
		]);

		// Every single .m4a chunk was discarded exactly once.
		expect(h.discarded).toEqual(chunks.map((c) => c.uri));
	});

	it("deduplicates full transcript returned by completeSession without repeating already-emitted chunks", async () => {
		const emitted: string[] = [];
		const h = makeHarness({
			appendChunk: async (_sid, chunk) => ({
				status: 200,
				text: JSON.stringify({
					text: chunk.chunkIndex === 0 ? "Hello team" : "let us review",
				}),
			}),
			completeSession: async () => ({
				status: 200,
				text: JSON.stringify({
					text: "Hello team let us review the roadmap.",
				}),
			}),
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-dedup",
			deps: h.deps,
			retryDelayMs: () => 0,
			callbacks: { onChunkText: (text) => emitted.push(text) },
		});
		coordinator.enqueueChunk(makeChunk(0));
		coordinator.enqueueChunk(makeChunk(1));
		const result = await coordinator.finish();

		expect(emitted).toEqual(["Hello team", "let us review", "the roadmap."]);
		expect(result.kind).toBe("completed");
		if (result.kind === "completed") {
			expect(result.totalText).toBe("Hello team let us review the roadmap.");
		}
	});

	it("skips pure-silence chunks cleanly while accumulating silenceSkippedSecs and discarding .m4a files", async () => {
		const emitted: string[] = [];
		const metrics: ChunkedSessionStats[] = [];
		const h = makeHarness({
			appendChunk: async (_sid, chunk) => {
				if (chunk.chunkIndex === 0) {
					return {
						status: 200,
						text: JSON.stringify({
							text: "",
							skipped: true,
							silence_skipped_s: 30,
						}),
					};
				}
				if (chunk.chunkIndex === 1) {
					return {
						status: 200,
						text: JSON.stringify({
							text: "   ",
							vad: { voiced: false },
						}),
					};
				}
				return {
					status: 200,
					text: JSON.stringify({
						text: "real words",
						silence_skipped_s: 5,
					}),
				};
			},
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-silence",
			deps: h.deps,
			retryDelayMs: () => 0,
			callbacks: {
				onChunkText: (text) => emitted.push(text),
				onMetrics: (s) => metrics.push(s),
			},
		});

		const c0 = makeChunk(0, 30_000);
		const c1 = makeChunk(1, 15_000);
		const c2 = makeChunk(2, 30_000);
		coordinator.enqueueChunk(c0);
		coordinator.enqueueChunk(c1);
		coordinator.enqueueChunk(c2);

		const result = await coordinator.finish();
		expect(emitted).toEqual(["real words"]);
		expect(result).toEqual({
			kind: "completed",
			totalText: "real words",
			lastPath: "provider_stt_radient",
			chunksCompleted: 3,
			silenceSkippedSecs: 50, // 30 + 15 (from durationMs on voiced:false) + 5
			backgroundWordsFiltered: 0,
			draftOnly: false,
		});
		expect(metrics.length).toBeGreaterThanOrEqual(2);
		expect(h.discarded).toEqual([c0.uri, c1.uri, c2.uri]);
	});

	it("retries up to 2 times on 502/503/429/network errors with the same idempotencyKey and succeeds on retry 2", async () => {
		const attemptsByChunk: Record<number, string[]> = { 0: [], 1: [], 2: [] };
		const h = makeHarness({
			appendChunk: async (_sid, chunk) => {
				const list = attemptsByChunk[chunk.chunkIndex] ?? [];
				attemptsByChunk[chunk.chunkIndex] = list;
				list.push(chunk.idempotencyKey);
				if (chunk.chunkIndex === 0 && list.length <= 2) {
					return { status: list.length === 1 ? 502 : 503, text: "{}" };
				}
				if (chunk.chunkIndex === 1 && list.length === 1) {
					return { status: 429, text: JSON.stringify({ error: "slow down" }) };
				}
				if (chunk.chunkIndex === 2 && list.length <= 2) {
					throw new Error("socket reset");
				}
				return {
					status: 200,
					text: JSON.stringify({ text: `ok-${chunk.chunkIndex}` }),
				};
			},
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-retry",
			deps: h.deps,
			retryDelayMs: () => 0,
		});
		const chunks = [makeChunk(0), makeChunk(1), makeChunk(2)];
		for (const c of chunks) coordinator.enqueueChunk(c);

		const result = await coordinator.finish();
		expect(result.kind).toBe("completed");
		if (result.kind === "completed") {
			expect(result.totalText).toBe("ok-0 ok-1 ok-2");
		}
		expect(attemptsByChunk[0]).toEqual([
			"take-retry-0",
			"take-retry-0",
			"take-retry-0",
		]);
		expect(attemptsByChunk[1]).toEqual(["take-retry-1", "take-retry-1"]);
		expect(attemptsByChunk[2]).toEqual([
			"take-retry-2",
			"take-retry-2",
			"take-retry-2",
		]);
		expect(h.discarded).toEqual(chunks.map((c) => c.uri));
	});

	it("discards failed AND remaining queued chunks on terminal refusal and never retries Voice Lock 503 isolation_unavailable", async () => {
		let attempts = 0;
		const h = makeHarness({
			appendChunk: async () => {
				attempts += 1;
				return {
					status: 503,
					text: JSON.stringify({ code: "isolation_unavailable" }),
				};
			},
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-voicelock-fail",
			deps: h.deps,
			retryDelayMs: () => 0,
		});
		const c0 = makeChunk(0);
		const c1 = makeChunk(1);
		coordinator.enqueueChunk(c0);
		coordinator.enqueueChunk(c1);

		const result = await coordinator.finish();
		expect(attempts).toBe(1); // Fail-closed Voice Lock refusal is NOT retried.
		expect(result).toEqual({
			kind: "failed",
			code: "isolation_unavailable",
			sentence: STT_COPY.isolationUnavailable,
			hadPartialText: false,
		});
		expect(h.discarded).toEqual([c0.uri, c1.uri]);
	});

	it("aborts in-flight uploads, discards every queued .m4a file immediately, and cancels remote session on cancel()", async () => {
		let releaseFirst: (() => void) | null = null;
		let sawAbort = false;
		const h = makeHarness({
			appendChunk: async (_sid, _chunk, options) => {
				return new Promise<TranscribeWireResult>((_resolve, reject) => {
					options?.signal?.addEventListener("abort", () => {
						sawAbort = true;
						reject(new Error("aborted"));
					});
					releaseFirst = () => reject(new Error("aborted"));
				});
			},
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-cancel",
			deps: h.deps,
			retryDelayMs: () => 0,
		});
		await coordinator.start();

		const c0 = makeChunk(0);
		const c1 = makeChunk(1);
		const c2 = makeChunk(2);
		coordinator.enqueueChunk(c0);
		coordinator.enqueueChunk(c1);
		coordinator.enqueueChunk(c2);

		// Yield one tick so chunk 0 is actively in flight and chunks 1 & 2 are queued.
		await Promise.resolve();
		await Promise.resolve();

		await coordinator.cancel();
		const finishResult = await coordinator.finish();

		expect(sawAbort).toBe(true);
		expect(releaseFirst).not.toBeNull();
		expect(finishResult).toEqual({ kind: "cancelled" });
		expect(h.cancelledSessions).toEqual([SESSION_ID]);
		// All 3 .m4a files (in-flight + 2 queued) discarded exactly once!
		expect([...h.discarded].sort()).toEqual([c0.uri, c1.uri, c2.uri].sort());
	});

	it("re-throws 401 clear-all while STILL discarding every local .m4a file", async () => {
		const unauthorized = new RelayError("relay-unauthorized", "expired", {
			status: 401,
		});
		expect(unauthorized.envelope).toBe("clear-all");
		const onUnauthorized = vi.fn();

		const h = makeHarness({
			appendChunk: async () => {
				throw unauthorized;
			},
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-401",
			deps: h.deps,
			retryDelayMs: () => 0,
			callbacks: { onUnauthorized },
		});
		const c0 = makeChunk(0);
		const c1 = makeChunk(1);
		coordinator.enqueueChunk(c0);
		coordinator.enqueueChunk(c1);

		await expect(coordinator.finish()).rejects.toBe(unauthorized);
		expect(onUnauthorized).toHaveBeenCalledWith(unauthorized);
		expect(h.discarded).toEqual([c0.uri, c1.uri]);
	});

	it("signals graceful fallback on 501 transcription_sessions_disabled and 404, and preserves audio via fallbackTranscribe", async () => {
		for (const [status, body, expectedReason] of [
			[
				501,
				JSON.stringify({
					code: "transcription_sessions_disabled",
					error: "disabled",
				}),
				"disabled",
			],
			[404, JSON.stringify({ error: "not found" }), "not_found"],
		] as const) {
			const fallbacks: ChunkedFallbackInfo[] = [];
			const emitted: string[] = [];
			const h = makeHarness({
				createSession: async () => ({ status, text: body }),
				fallbackTranscribe: async () => ({
					status: 200,
					text: JSON.stringify({
						text: "single shot rescued",
						path: "provider_stt_radient",
					}),
				}),
			});

			const coordinator = new ChunkedDictationCoordinator({
				takeId: `take-fallback-${status}`,
				deps: h.deps,
				retryDelayMs: () => 0,
				callbacks: {
					onFallback: (info) => fallbacks.push(info),
					onChunkText: (text) => emitted.push(text),
				},
			});

			const c0 = makeChunk(0, 12_000);
			coordinator.enqueueChunk(c0);
			const result = await coordinator.finish();

			expect(fallbacks).toEqual([{ status, reason: expectedReason }]);
			expect(emitted).toEqual(["single shot rescued"]);
			expect(result.kind).toBe("completed");
			expect(h.discarded).toEqual([c0.uri]);
		}

		// Without fallbackTranscribe, start() and finish() return the fallback signal cleanly and still discard queued audio.
		const hNoFallback = makeHarness({
			createSession: async () => ({
				status: 501,
				text: JSON.stringify({ code: "transcription_sessions_disabled" }),
			}),
		});
		const bare = new ChunkedDictationCoordinator({
			takeId: "take-fallback-bare",
			deps: hNoFallback.deps,
			retryDelayMs: () => 0,
		});
		const c0 = makeChunk(0);
		bare.enqueueChunk(c0);
		expect(await bare.finish()).toEqual({
			kind: "fallback",
			status: 501,
			reason: "disabled",
		});
		expect(hNoFallback.discarded).toEqual([c0.uri]);
	});

	const short = {
		applied: false,
		mode: "voiceprint",
		outcome: "degraded_passthrough",
		degraded: true,
		degraded_reason: "insufficient_audio",
		background_words_filtered: 2,
	};

	it.each([
		"fallback",
		"retry",
		"recovered",
		"flush",
		"aggregate",
		"repeated",
		"explicit tail",
	])("keeps a quiet short transcript draft-only through %s", async (source) => {
		const clip = { text: "Do it.", speaker_isolation: short };
		const wire = (body: unknown) => ({
			status: 200,
			text: JSON.stringify(body),
		});
		const h = makeHarness();
		let attempts = 0;
		if (source === "fallback") {
			h.deps.createSession = async () => ({ status: 404, text: "{}" });
			h.deps.fallbackTranscribe = async () => wire(clip);
		} else if (source === "retry") {
			h.deps.appendChunk = async () =>
				++attempts === 1 ? { status: 502, text: "{}" } : wire(clip);
		} else if (source === "aggregate" || source === "repeated") {
			// /complete can supply the first isolation verdict for text already delivered.
			h.deps.appendChunk = async () => wire({ text: clip.text });
			h.deps.completeSession = async () =>
				wire(
					source === "aggregate"
						? clip
						: { chunks: [{ ...clip, chunk_index: 0 }] },
				);
		} else {
			h.deps.appendChunk = async () => wire({ text: "" });
			h.deps.completeSession = async () =>
				wire({
					tail_text: source === "explicit tail" ? clip.text : undefined,
					chunks: [
						{ ...clip, chunk_index: 1, is_flush: source !== "recovered" },
					],
				});
		}
		const emitted: ChunkedSessionStats[] = [];
		const coordinator = new ChunkedDictationCoordinator({
			takeId: `short-${source}`,
			deps: h.deps,
			retryDelayMs: () => 0,
			callbacks: { onChunkText: (_, _path, stats) => emitted.push(stats) },
		});
		coordinator.enqueueChunk(makeChunk(0));
		const result = await coordinator.finish();
		expect(result).toMatchObject({
			kind: "completed",
			totalText: clip.text,
			draftOnly: true,
			backgroundWordsFiltered: 2,
		});
		expect(result).not.toHaveProperty("degradedWarning");
		expect(emitted.map((stats) => stats.draftOnly)).toEqual([
			source !== "aggregate" && source !== "repeated",
		]);
		expect(emitted[0]?.degradedWarning).toBeUndefined();
		if (source === "retry") expect(attempts).toBe(2);
		expect(h.discarded).toEqual([makeChunk(0).uri]);
	});

	it("propagates Voice Lock degraded_passthrough warning across chunked completion", async () => {
		const emittedStats: ChunkedSessionStats[] = [];
		const h = makeHarness({
			appendChunk: async () => ({
				status: 200,
				text: JSON.stringify({
					text: "unfiltered meeting note",
					path: "provider_stt_radient",
					speaker_isolation: {
						applied: false,
						mode: "voiceprint",
						outcome: "degraded_passthrough",
						degraded: true,
						background_words_filtered: 0,
					},
				}),
			}),
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-degraded",
			deps: h.deps,
			retryDelayMs: () => 0,
			callbacks: {
				onChunkText: (_text, _path, stats) => emittedStats.push(stats),
			},
		});
		coordinator.enqueueChunk(makeChunk(0));
		const result = await coordinator.finish();

		expect(emittedStats[0]?.draftOnly).toBe(true);
		expect(emittedStats[0]?.degradedWarning).toBe(
			t("mobile.composer_input.voice.degraded_unverified"),
		);
		expect(result.kind).toBe("completed");
		if (result.kind === "completed") {
			expect(result.draftOnly).toBe(true);
			expect(result.degradedWarning).toBe(
				t("mobile.composer_input.voice.degraded_unverified"),
			);
		}
	});

	it("extracts ONLY is_flush chunks from PR #782 /complete TranscriptionSessionDetailResponse without duplicating top-level text and reads silence_skipped_secs_total (M4)", async () => {
		const emitted: string[] = [];
		const h = makeHarness({
			appendChunk: async (_sid, chunk) => ({
				status: 200,
				text: JSON.stringify({
					chunk_index: chunk.chunkIndex,
					text: chunk.chunkIndex === 0 ? "Hello team" : "let us review",
					skipped_silence: false,
				}),
			}),
			completeSession: async () => ({
				status: 200,
				text: JSON.stringify({
					session_id: SESSION_ID,
					status: "completed",
					// Top-level `text` is the FULL assembled (even re-punctuated) transcript!
					text: "Hello, team. Let us review the Q4 roadmap.",
					silence_skipped_secs_total: 22.5,
					chunks: [
						{ chunk_index: 0, text: "Hello team", is_flush: false },
						{ chunk_index: 1, text: "let us review", is_flush: false },
						{ chunk_index: 2, text: "the Q4 roadmap.", is_flush: true },
					],
				}),
			}),
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-pr782-flush",
			deps: h.deps,
			retryDelayMs: () => 0,
			callbacks: { onChunkText: (text) => emitted.push(text) },
		});
		coordinator.enqueueChunk(makeChunk(0));
		coordinator.enqueueChunk(makeChunk(1));
		const result = await coordinator.finish();

		expect(emitted).toEqual(["Hello team", "let us review", "the Q4 roadmap."]);
		expect(result).toEqual({
			kind: "completed",
			totalText: "Hello team let us review the Q4 roadmap.",
			lastPath: "provider_stt_radient",
			chunksCompleted: 2,
			silenceSkippedSecs: 22.5,
			backgroundWordsFiltered: 0,
			draftOnly: false,
		});
	});

	it("never duplicates already-appended chunks when /complete returns full reformatted text with no flush chunk or absent chunks array (M4)", async () => {
		// Case 1: chunks[] present with zero is_flush chunks and reformatted top-level text.
		const emittedWithChunks: string[] = [];
		const h1 = makeHarness({
			appendChunk: async () => ({
				status: 200,
				text: JSON.stringify({ chunk_index: 0, text: "hello team" }),
			}),
			completeSession: async () => ({
				status: 200,
				text: JSON.stringify({
					text: "Hello, team.",
					chunks: [{ chunk_index: 0, text: "hello team", is_flush: false }],
				}),
			}),
		});
		const c1 = new ChunkedDictationCoordinator({
			takeId: "take-pr782-no-flush",
			deps: h1.deps,
			retryDelayMs: () => 0,
			callbacks: { onChunkText: (text) => emittedWithChunks.push(text) },
		});
		c1.enqueueChunk(makeChunk(0));
		const r1 = await c1.finish();
		expect(emittedWithChunks).toEqual(["hello team"]);
		expect(r1.kind === "completed" && r1.totalText).toBe("hello team");

		// Case 2: chunks[] absent and reformatted top-level text doesn't start with emittedText.
		const emittedNoChunks: string[] = [];
		const h2 = makeHarness({
			appendChunk: async () => ({
				status: 200,
				text: JSON.stringify({ text: "hello team" }),
			}),
			completeSession: async () => ({
				status: 200,
				text: JSON.stringify({ text: "Hello, team." }),
			}),
		});
		const c2 = new ChunkedDictationCoordinator({
			takeId: "take-no-chunks-reformatted",
			deps: h2.deps,
			retryDelayMs: () => 0,
			callbacks: { onChunkText: (text) => emittedNoChunks.push(text) },
		});
		c2.enqueueChunk(makeChunk(0));
		const r2 = await c2.finish();
		expect(emittedNoChunks).toEqual(["hello team"]);
		expect(r2.kind === "completed" && r2.totalText).toBe("hello team");

		// Case 3: chunks[] empty AND zero prior chunk text emitted -> falls back to top-level text.
		const emittedFallback: string[] = [];
		const h3 = makeHarness({
			appendChunk: async () => ({
				status: 200,
				text: JSON.stringify({ text: "", skipped_silence: false }),
			}),
			completeSession: async () => ({
				status: 200,
				text: JSON.stringify({ text: "buffered trailing phrase", chunks: [] }),
			}),
		});
		const c3 = new ChunkedDictationCoordinator({
			takeId: "take-zero-prior",
			deps: h3.deps,
			retryDelayMs: () => 0,
			callbacks: { onChunkText: (text) => emittedFallback.push(text) },
		});
		c3.enqueueChunk(makeChunk(0));
		const r3 = await c3.finish();
		expect(emittedFallback).toEqual(["buffered trailing phrase"]);
		expect(r3.kind === "completed" && r3.totalText).toBe(
			"buffered trailing phrase",
		);
	});

	it("treats skipped_silence: true (top-level or nested in vad) as empty/skipped and accumulates silenceSkippedSecs (M4)", async () => {
		const emitted: string[] = [];
		const h = makeHarness({
			appendChunk: async (_sid, chunk) => {
				if (chunk.chunkIndex === 0) {
					return {
						status: 200,
						text: JSON.stringify({
							text: "[silence]",
							skipped_silence: true,
						}),
					};
				}
				if (chunk.chunkIndex === 1) {
					return {
						status: 200,
						text: JSON.stringify({
							text: "",
							vad: { skipped_silence: true },
						}),
					};
				}
				return {
					status: 200,
					text: JSON.stringify({ text: "voiced chunk" }),
				};
			},
		});

		const coordinator = new ChunkedDictationCoordinator({
			takeId: "take-skipped-silence-flag",
			deps: h.deps,
			retryDelayMs: () => 0,
			callbacks: { onChunkText: (text) => emitted.push(text) },
		});
		const c0 = makeChunk(0, 20_000);
		const c1 = makeChunk(1, 10_000);
		const c2 = makeChunk(2, 15_000);
		coordinator.enqueueChunk(c0);
		coordinator.enqueueChunk(c1);
		coordinator.enqueueChunk(c2);

		const result = await coordinator.finish();
		expect(emitted).toEqual(["voiced chunk"]);
		expect(result).toEqual({
			kind: "completed",
			totalText: "voiced chunk",
			lastPath: "provider_stt_radient",
			chunksCompleted: 3,
			silenceSkippedSecs: 30, // 20s + 10s inferred from durationMs
			backgroundWordsFiltered: 0,
			draftOnly: false,
		});
		expect(h.discarded).toEqual([c0.uri, c1.uri, c2.uri]);
	});

	it("treats HTTP 410 session_expired and 500 as terminal non-retryable errors and discards all queued audio (M4/m1)", async () => {
		let chunkAttempts = 0;
		const onError = vi.fn();
		const h410 = makeHarness({
			appendChunk: async (_sid, chunk) => {
				chunkAttempts += 1;
				if (chunk.chunkIndex === 0) {
					return {
						status: 200,
						text: JSON.stringify({ text: "partial draft" }),
					};
				}
				return {
					status: 410,
					text: JSON.stringify({
						code: "session_expired",
						error: "Transcription session expired.",
					}),
				};
			},
		});
		const coord410 = new ChunkedDictationCoordinator({
			takeId: "take-410",
			deps: h410.deps,
			retryDelayMs: () => 0,
			callbacks: { onError },
		});
		const c0 = makeChunk(0);
		const c1 = makeChunk(1);
		const c2 = makeChunk(2);
		coord410.enqueueChunk(c0);
		coord410.enqueueChunk(c1);
		coord410.enqueueChunk(c2);

		const res410 = await coord410.finish();
		expect(chunkAttempts).toBe(2); // chunk 0 + 1 attempt for chunk 1 (0 retries on 410!)
		expect(res410).toEqual({
			kind: "failed",
			sentence: "Transcription session expired.",
			code: undefined,
			hadPartialText: true,
		});
		expect(onError).toHaveBeenCalledWith(
			"Transcription session expired.",
			undefined,
		);
		expect(h410.discarded).toEqual([c0.uri, c1.uri, c2.uri]);

		// Also verify 410 on /complete is non-retryable and falls back to STT_COPY.sessionExpired.
		let completeAttempts = 0;
		const hComplete410 = makeHarness({
			completeSession: async () => {
				completeAttempts += 1;
				return {
					status: 410,
					text: JSON.stringify({ code: "session_expired" }),
				};
			},
		});
		const coordComplete410 = new ChunkedDictationCoordinator({
			takeId: "take-complete-410",
			deps: hComplete410.deps,
			retryDelayMs: () => 0,
		});
		coordComplete410.enqueueChunk(makeChunk(0));
		const resComplete410 = await coordComplete410.finish();
		expect(completeAttempts).toBe(1);
		expect(resComplete410).toEqual({
			kind: "failed",
			sentence: STT_COPY.sessionExpired,
			code: undefined,
			hadPartialText: true,
		});

		// Verify HTTP 500 is non-retryable and surfaces daemon error sentence.
		let attempts500 = 0;
		const h500 = makeHarness({
			appendChunk: async () => {
				attempts500 += 1;
				return {
					status: 500,
					text: JSON.stringify({ error: "Worker crashed" }),
				};
			},
		});
		const coord500 = new ChunkedDictationCoordinator({
			takeId: "take-500",
			deps: h500.deps,
			retryDelayMs: () => 0,
		});
		coord500.enqueueChunk(makeChunk(0));
		const res500 = await coord500.finish();
		expect(attempts500).toBe(1);
		expect(res500).toEqual({
			kind: "failed",
			sentence: "Worker crashed",
			code: undefined,
			hadPartialText: false,
		});
	});
});
