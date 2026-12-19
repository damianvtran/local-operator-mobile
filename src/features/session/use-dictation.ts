/**
 * The composer's voice mic, as a hook.
 *
 * The state machine the design describes is `stt/dictation-machine.ts`'s — the
 * phases, what a send does to a dictation in flight, and every sentence the polite
 * status row can say. This file owns only what a pure module cannot: the React
 * state, the timers, the meter, the native recorder handle and the request. The
 * same division the rest of `stt/` follows (`stt/capability.ts` and
 * `stt/transcribe.ts` are the other two halves), and the reason the four behaviours
 * this PR fixes are testable at all: the Node runner has no renderer, so a rule
 * enforced here and nowhere else has no test that can fail.
 *
 * Three properties it deliberately holds:
 *
 * - **The press is acknowledged in the same frame it happens.** `press` moves the
 *   machine to `starting` BEFORE the microphone is asked for, so a press that is
 *   still paying for the permission prompt and the audio session is visible and
 *   announced rather than silent. That is the first half of the start-lag fix; the
 *   second is `warmRecorder()` below, which takes the cold `expo-audio` import off
 *   the press path.
 * - **A send cancels a dictation, and says so** (design §2.5/U2). `cancelForSend`
 *   is the hook's own entry point for that, called by the composer's send path
 *   before the message leaves.
 * - **A send in flight does NOT gate the mic** (defect 4). `press` consults
 *   `mayStartDictation`, which reads `sending` and ignores it by design.
 *
 * Two behaviours it leaves to its caller: joining the transcript into the draft and
 * recording the provenance — both need the draft's current bytes, which only the
 * composer has. `onTranscript` is handed the text and the returned `path`; the caller
 * appends (never focuses) and notes the span.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Capabilities } from "@/contracts";
import { haptic } from "@/lib/haptics";
import type { RelayEndpoints } from "@/relay";
import {
	micVisible as micGate,
	micSetupNeeded,
	sttSessionChunkRotationMs,
	sttSessionsAvailable,
} from "@/stt/capability";
import { ChunkedDictationCoordinator, dictate } from "@/stt/dictate";
import {
	joinDraft,
	MAX_RECORDING_MS,
	MAX_SESSION_RECORDING_MS,
} from "@/stt/dictation";
import {
	forcedDictation,
	forcedDictationChunked,
	forcedDictationSeconds,
	forcedLevels,
} from "@/stt/dictation-hook";
import {
	DICTATION_OUTCOME_COPY,
	type DictationEvent,
	type DictationIntent,
	type DictationOutcome,
	type DictationPhase,
	type DictationSnapshot,
	dictationStatusLine,
	dictationWarningLine,
	IDLE_DICTATION,
	isLivePhase,
	mayStartDictation,
	OUTCOME_LINE,
	outcomeLineVisible,
	pressRoute,
	reduceDictation,
} from "@/stt/dictation-machine";
import {
	createMeterStore,
	METER_SAMPLE_MS,
	type MeterStore,
} from "@/stt/levels";
import {
	type ActiveRecording,
	discardRecording,
	readMicPermission,
	recordingUploadPart,
	requestMicPermission,
	startRecording,
	warmRecorder,
} from "@/stt/recorder";
import { STT_COPY } from "@/stt/transcribe";

export type { DictationPhase };

/** How often the meter samples the recorder's level — `stt/levels.ts` owns the
 *  number, because the waveform rolls each new bar in over exactly this interval. */
const METER_INTERVAL_MS = METER_SAMPLE_MS;

export interface DictationState {
	/** Whether to render the mic at all: the relay says voice can run here AND this
	 *  build can record (see `stt/capability.ts`). */
	micVisible: boolean;
	/** Render the mic in its SET-UP state: this build can record but the computer
	 *  has no speech-to-text configured (`stt/capability.ts` `micSetupNeeded`). A
	 *  press says where to fix it instead of recording. Separate from `micVisible`
	 *  because that flag is also the session state marker's claim that voice can
	 *  RUN here, which the set-up mic must not make. */
	micSetup: boolean;
	phase: DictationPhase;
	/** Whole seconds since the recording started, for the status row. */
	seconds: number;
	/** The polite `role="status"` row's line, for every state (design §2.5). `""` is
	 *  the only "nothing to say" and is reserved for a resting machine with no
	 *  outcome. */
	status: string;
	/** Visible warning banner copy for Voice Lock `degraded_passthrough`, or `null`
	 *  for every verified/non-degraded state (RFC §10.1). Rendered above the draft
	 *  field and cleared on the next edit, send, or press. */
	warning: string | null;
	/** The recording meter's live history, oldest first, each a `[0, 1]` bar height.
	 *  Read by the meter component alone (through `useSyncExternalStore`), never by
	 *  React state, so a level change does not re-render the field. */
	meter: MeterStore;
	/** The one control: start when idle, stop-and-transcribe when recording. */
	press: () => void;
	/** ↑: stop, transcribe, and send the draft with the words as ONE message. A take
	 *  that is already being transcribed is upgraded to send. Does nothing unless
	 *  `canFinishAndSend`, and sends nothing when no words land (empty, filtered,
	 *  failed, ✕, or Voice Lock's degraded passthrough, which is never auto-sent). */
	finishAndSend: () => void;
	/** Whether this owner sends the words it is handed (the session composer
	 *  does; the home's draft has no send of its own). Drives ↑'s enabled state. */
	canFinishAndSend: boolean;
	/** The resting line is one the dock draws and that pins the card
	 *  (`OUTCOME_LINE`); a landing line is only announced. */
	outcomeVisible: boolean;
	/** Whether the live take will send when its words land. */
	intent: DictationIntent;
	/** How many takes have put words into the draft: a change is the cue for the
	 *  composer's flash and haptic, and only a landing in the draft counts (a
	 *  send-now take never lands as an edit). */
	landedCount: number;
	/** The reader's own discard: stop and delete, send NO request, say nothing. */
	cancel: () => void;
	/** A send/steer took the composer: abort, discard, and SAY SO (U2). */
	cancelForSend: () => void;
	/** The reader edited the draft: end a resting line, leave a live take alone
	 *  (issue #323). Called from the FIELD's change handler only — never from the
	 *  transcript append, whose `added` line it would hide. */
	clearOutcome: () => void;
	/** Pause an active chunked long-dictation recording without finishing the session. */
	pause: () => void;
	/** Resume a paused chunked long-dictation recording into the same session. */
	resume: () => void;
	/** Cumulative seconds of silence skipped by server-side VAD during the active take. */
	silenceSkippedSecs: number;
	/** Count of rotated chunks settled during the active session take. */
	chunksCompleted: number;
	/** True when session-backed chunked long dictation is active (or available at rest). */
	chunkedMode: boolean;
}

export interface DictationInput {
	endpoints: RelayEndpoints | null;
	capabilities: Capabilities | null | undefined;
	/** Optional conversation session id tagged on chunked transcription requests. */
	sessionId?: string;
	/** A message is on the wire. Read by `mayStartDictation` and deliberately not
	 *  allowed to gate the mic (defect 4). */
	sending: boolean;
	/** The transcript landed: append it (never focus) and note the span. `intent`
	 *  is `send` only when the reader pressed ↑ and `sendsOnTranscript` is set:
	 *  the owner then sends the joined draft as one message. */
	onTranscript: (text: string, path: string, intent: DictationIntent) => void;
	/** The owner acts on `intent: "send"`. Absent, ↑ is not offered. */
	sendsOnTranscript?: boolean;
	/** A sentence to show on the composer's error line. Empty and Voice Lock
	 *  filtered-empty transcripts are the machine's own outcome line, not errors. */
	onError: (sentence: string) => void;
	/** Invoked BEFORE `onTranscript` when Voice Lock returns attended
	 *  `degraded_passthrough` so callers can observe/announce the warning before
	 *  unfiltered text lands in the draft (RFC §10.1). */
	onDegradedWarning?: (sentence: string) => void;
	/** A `401` was raised by the transport: the shared reload rule is the caller's. */
	onUnauthorized?: (error: unknown) => void;
}

export const useDictation = (
	input: DictationInput,
): DictationState & { isLive: () => boolean } => {
	const {
		endpoints,
		capabilities,
		sessionId,
		sending,
		onTranscript,
		sendsOnTranscript = false,
		onError,
		onDegradedWarning,
		onUnauthorized,
	} = input;

	const sessionCapable = useMemo(
		() => sttSessionsAvailable(capabilities),
		[capabilities],
	);
	const rotationMs = useMemo(
		() => sttSessionChunkRotationMs(capabilities),
		[capabilities],
	);
	const capabilitiesRef = useRef(capabilities);
	capabilitiesRef.current = capabilities;
	const rotationMsRef = useRef(rotationMs);
	rotationMsRef.current = rotationMs;
	const sessionIdRef = useRef(sessionId);
	sessionIdRef.current = sessionId;

	const micVisible = useMemo(
		/* The gate's own default is `stt/recorder.ts`'s `canRecord()` — the
		 * platform fact, or the web capture hook a harness page carries — so this
		 * reader does not spell the platform check a second time. */
		() => micGate(capabilities),
		[capabilities],
	);

	const micSetup = useMemo(
		() => !micVisible && micSetupNeeded(capabilities),
		[capabilities, micVisible],
	);

	/* The first-press lag's second half: resolve the audio module while the mic is
	 * merely VISIBLE, so the press that opens the microphone does not pay for a cold
	 * `import("expo-audio")`. Deduplicated by the recorder's own cached promise. */
	useEffect(() => {
		if (micVisible) warmRecorder();
	}, [micVisible]);

	const [snapshot, setSnapshot] = useState<DictationSnapshot>(IDLE_DICTATION);
	/* The machine's current state, read synchronously by the callbacks below: a
	 * second press in the same tick must see the first one's transition, and React
	 * state does not update within the tick. */
	const snapshotRef = useRef<DictationSnapshot>(IDLE_DICTATION);
	const [seconds, setSeconds] = useState(0);
	const secondsRef = useRef(0);
	const [silenceSkippedSecs, setSilenceSkippedSecs] = useState(0);
	const [chunksCompleted, setChunksCompleted] = useState(0);
	const [chunkedActive, setChunkedActive] = useState(false);
	const meter = useMemo(() => createMeterStore(), []);

	/* The harness page may FORCE a dictation state so the design round can review a
	 * frame of it (`stt/dictation-hook.ts`; the web target cannot record, so these
	 * states have no other rendering). A forced snapshot is what this hook REPORTS;
	 * the machine underneath stays idle, so a capture cannot open a microphone. */
	const forced = useMemo(() => forcedDictation(), []);
	const forcedChunked = useMemo(() => forcedDictationChunked(), []);
	const forcedSeconds = useMemo(() => forcedDictationSeconds(), []);
	useEffect(() => {
		if (forced?.phase === "recording") meter.set(forcedLevels());
	}, [forced, meter]);

	/* The live recording and its timers. Refs, not state: they are read inside
	 * callbacks that must see the CURRENT handle, and a re-render is not what makes
	 * them valid. */
	const activeRef = useRef<ActiveRecording | null>(null);
	/* Cancellation cannot interrupt a native prepare/stop already in flight. A
	 * rapid retry must wait for that handle to be released, NOT for an upload. */
	const pendingMic = useRef<Promise<unknown> | null>(null);
	const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const meterTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const capRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const rotateRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	/* The in-flight transcription, so a cancel (or a send) aborts the request for
	 * REAL rather than only hiding the wait (design §2.5/U5). */
	const abortRef = useRef<AbortController | null>(null);
	/* Active chunked long-dictation coordinator, when session mode is running. */
	const coordinatorRef = useRef<ChunkedDictationCoordinator | null>(null);
	const chunkedActiveRef = useRef(false);
	const takeStartedAtRef = useRef(0);
	const takeEpochRef = useRef(0);
	const takeSeqRef = useRef(0);
	const takeSawDegradedRef = useRef(false);
	const takeUnauthorizedHandledRef = useRef(false);
	/* Bumped by every cancel/send and by every new attempt. An async continuation
	 * that finds its run superseded drops its result — the guard that makes "the
	 * result is discarded" true rather than hoped for. */
	const runIdRef = useRef(0);

	const clearTimers = useCallback(() => {
		if (tickRef.current !== null) {
			clearInterval(tickRef.current);
			tickRef.current = null;
		}
		if (meterTimerRef.current !== null) {
			clearInterval(meterTimerRef.current);
			meterTimerRef.current = null;
		}
		if (capRef.current !== null) {
			clearTimeout(capRef.current);
			capRef.current = null;
		}
		if (rotateRef.current !== null) {
			clearTimeout(rotateRef.current);
			rotateRef.current = null;
		}
	}, []);

	/* Callbacks live in refs so the async chain below never reads a stale closure
	 * and the hook's identity does not churn on every render. */
	const onTranscriptRef = useRef(onTranscript);
	onTranscriptRef.current = onTranscript;
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;
	const onDegradedWarningRef = useRef(onDegradedWarning);
	onDegradedWarningRef.current = onDegradedWarning;
	const onUnauthorizedRef = useRef(onUnauthorized);
	onUnauthorizedRef.current = onUnauthorized;

	/** Feed one event to the machine and publish the result. Returns the transition
	 *  so a caller can read the effects it still has to perform. */
	const dispatch = useCallback((event: DictationEvent) => {
		const transition = reduceDictation(snapshotRef.current, event);
		snapshotRef.current = transition.state;
		setSnapshot(transition.state);
		return transition;
	}, []);

	/* The mic became usable (speech-to-text was set up on the computer): drop a
	 * resting "Set up speech-to-text…" line so it does not sit beside a working mic
	 * until the next press (agent review round 1, M2). The reducer leaves every
	 * other outcome and any live take alone. */
	useEffect(() => {
		if (micVisible) dispatch({ type: "available" });
	}, [micVisible, dispatch]);

	const [landedCount, setLanded] = useState(0);
	const sendsRef = useRef(sendsOnTranscript);
	sendsRef.current = sendsOnTranscript;

	/* A resting line rests for its time and goes (`OUTCOME_LINE`): nothing lingers
	 * under the field. Keyed on the snapshot, so a new take or an edit, which
	 * replace it, also cancel the timer. */
	useEffect(() => {
		const ttl =
			snapshot.phase === "idle" && snapshot.outcome !== null
				? OUTCOME_LINE[snapshot.outcome].ttlMs
				: null;
		if (ttl === null) return;
		const timer = setTimeout(() => dispatch({ type: "expire" }), ttl);
		return () => clearTimeout(timer);
	}, [snapshot, dispatch]);

	const stopAndTranscribeRef = useRef<(send?: boolean) => Promise<void>>(
		async () => undefined,
	);

	const startLiveIntervals = useCallback(
		(active: ActiveRecording, epoch: number) => {
			if (tickRef.current !== null) clearInterval(tickRef.current);
			if (meterTimerRef.current !== null) clearInterval(meterTimerRef.current);
			tickRef.current = setInterval(() => {
				if (
					epoch !== takeEpochRef.current ||
					snapshotRef.current.phase !== "recording"
				) {
					return;
				}
				secondsRef.current += 1;
				setSeconds(secondsRef.current);
			}, 1000);
			meterTimerRef.current = setInterval(() => {
				if (epoch !== takeEpochRef.current) return;
				const level = active.level();
				if (level !== null) meter.push(level);
			}, METER_INTERVAL_MS);
		},
		[meter],
	);

	const scheduleRotationRef = useRef<(epoch: number) => void>(() => {});

	const rotateSegment = useCallback(
		async (epoch: number) => {
			if (
				epoch !== takeEpochRef.current ||
				snapshotRef.current.phase !== "recording" ||
				!chunkedActiveRef.current
			) {
				return;
			}
			const current = activeRef.current;
			if (current === null) return;
			/* Capture coordinator BEFORE awaiting `stop()`: if `501`/`404` fallback
			 * races `stop()`, chunk 0 still reaches the coordinator's single-shot
			 * fallback queue (or is explicitly discarded) with zero `.m4a` leak. */
			const coordinator = coordinatorRef.current;
			activeRef.current = null;
			let recording = null;
			try {
				recording = await current.stop();
			} catch {
				recording = null;
			}
			if (epoch !== takeEpochRef.current) {
				if (recording !== null) await discardRecording(recording);
				return;
			}
			if (recording !== null) {
				if (coordinator !== null) {
					coordinator.enqueueChunk(recording);
				} else {
					await discardRecording(recording);
				}
			}
			/* A Pause, Stop, or fallback may have changed state while `stop()` settled:
			 * keep the flushed chunk, but do NOT open another native recorder. */
			if (
				snapshotRef.current.phase !== "recording" ||
				!chunkedActiveRef.current
			) {
				return;
			}
			const segmentMaxDurationSeconds =
				Math.ceil(rotationMsRef.current / 1000) + 15;
			const next = await startRecording({
				permission: "granted",
				isCurrent: () =>
					epoch === takeEpochRef.current &&
					snapshotRef.current.phase === "recording" &&
					chunkedActiveRef.current,
				maxDurationSeconds: segmentMaxDurationSeconds,
			});
			if (
				epoch !== takeEpochRef.current ||
				snapshotRef.current.phase !== "recording" ||
				!chunkedActiveRef.current
			) {
				if (next !== null) await next.cancel();
				return;
			}
			if (next === null) {
				void stopAndTranscribeRef.current(false);
				return;
			}
			activeRef.current = next;
			startLiveIntervals(next, epoch);
			scheduleRotationRef.current(epoch);
		},
		[startLiveIntervals],
	);

	const scheduleRotation = useCallback(
		(epoch: number) => {
			if (rotateRef.current !== null) {
				clearTimeout(rotateRef.current);
				rotateRef.current = null;
			}
			if (!chunkedActiveRef.current) return;
			rotateRef.current = setTimeout(() => {
				rotateRef.current = null;
				if (
					epoch !== takeEpochRef.current ||
					snapshotRef.current.phase !== "recording" ||
					!chunkedActiveRef.current
				) {
					return;
				}
				const prev = pendingMic.current ?? Promise.resolve();
				const nextOp = prev
					.catch(() => undefined)
					.then(() => rotateSegment(epoch));
				pendingMic.current = nextOp.then(
					() => undefined,
					() => undefined,
				);
			}, rotationMsRef.current);
		},
		[rotateSegment],
	);
	scheduleRotationRef.current = scheduleRotation;

	const stopAndTranscribe = useCallback(
		async (send = false) => {
			const phase = snapshotRef.current.phase;
			if (phase !== "recording" && phase !== "paused") return;

			/* Session-backed chunked long-dictation path. */
			if (chunkedActiveRef.current && coordinatorRef.current !== null) {
				const coordinator = coordinatorRef.current;
				const epoch = takeEpochRef.current;
				clearTimers();
				dispatch({ type: "stop", send });
				if (pendingMic.current !== null) {
					await pendingMic.current.catch(() => undefined);
					if (epoch !== takeEpochRef.current) return;
				}
				const active = activeRef.current;
				activeRef.current = null;
				if (active !== null) {
					let recording = null;
					try {
						const stopping = active.stop();
						pendingMic.current = stopping.then(
							() => undefined,
							() => undefined,
						);
						recording = await stopping;
					} catch {
						recording = null;
					}
					if (epoch !== takeEpochRef.current) {
						if (recording !== null) await discardRecording(recording);
						return;
					}
					if (recording !== null) {
						coordinator.enqueueChunk(recording);
					}
				}
				try {
					const result = await coordinator.finish();
					if (epoch !== takeEpochRef.current) return;
					coordinatorRef.current = null;
					chunkedActiveRef.current = false;
					setChunkedActive(false);
					const wantsSend =
						snapshotRef.current.intent === "send" && sendsRef.current;
					if (result.kind === "completed") {
						setSilenceSkippedSecs(result.silenceSkippedSecs);
						setChunksCompleted(result.chunksCompleted);
						if (
							result.degradedWarning !== undefined ||
							takeSawDegradedRef.current
						) {
							/* RFC §10.1: unfiltered degraded text is NEVER auto-sent. */
							dispatch({
								type: "settle",
								outcome: "added-degraded",
								degradedWarning: result.degradedWarning,
							});
							if (
								result.degradedWarning !== undefined &&
								!takeSawDegradedRef.current
							) {
								onDegradedWarningRef.current?.(result.degradedWarning);
							}
							haptic("light");
						} else if (wantsSend) {
							dispatch({ type: "settle", outcome: null });
							onTranscriptRef.current("", result.lastPath, "send");
						} else {
							haptic("light");
							const settled: DictationOutcome =
								result.backgroundWordsFiltered > 0 ? "added-filtered" : "added";
							dispatch({ type: "settle", outcome: settled });
						}
					} else if (result.kind === "filtered_empty") {
						dispatch({
							type: "settle",
							outcome:
								result.reason === "insufficient_audio"
									? "insufficient-audio"
									: "no-target-speech",
						});
					} else if (result.kind === "empty") {
						dispatch({ type: "settle", outcome: "empty" });
					} else if (result.kind === "failed") {
						dispatch({ type: "settle", outcome: null });
						onErrorRef.current(result.sentence);
					} else if (result.kind === "fallback") {
						dispatch({ type: "settle", outcome: "empty" });
					}
				} catch (cause) {
					if (epoch !== takeEpochRef.current) return;
					coordinatorRef.current = null;
					chunkedActiveRef.current = false;
					setChunkedActive(false);
					dispatch({ type: "settle", outcome: null });
					if (!takeUnauthorizedHandledRef.current) {
						takeUnauthorizedHandledRef.current = true;
						onUnauthorizedRef.current?.(cause);
					}
				}
				return;
			}

			/* Single-shot legacy / fallback path (`POST /api/transcribe`). */
			const active = activeRef.current;
			if (active === null) return;
			const run = ++runIdRef.current;
			clearTimers();
			dispatch({ type: "stop", send });
			activeRef.current = null;
			let recording = null;
			try {
				const stopping = active.stop();
				// Keep only the release barrier, never the file descriptor it resolves to.
				pendingMic.current = stopping.then(
					() => undefined,
					() => undefined,
				);
				recording = await stopping;
			} catch {
				recording = null;
			}
			if (run !== runIdRef.current) {
				if (recording !== null) await discardRecording(recording);
				return;
			}
			if (recording === null) {
				/* Nothing was captured — a stop that produced no file is the same reader
				 * outcome as an empty transcript (D2's sentence). */
				dispatch({ type: "settle", outcome: "empty" });
				return;
			}
			const controller = new AbortController();
			abortRef.current = controller;
			try {
				const outcome = await dictate(
					recording,
					{
						transcribe: async (rec, options) => {
							if (endpoints === null) throw new Error("no relay route");
							/* The recording goes up as bytes: SDK 57's global `fetch` is `expo/fetch`,
							 * which cannot encode React Native's `{ uri }` descriptor (see
							 * `transcribeForm` and `recordingUploadPart`). The file is read inside
							 * this call, not when the part is built. */
							return endpoints.transcribe(
								{ audio: await recordingUploadPart(rec) },
								options,
							);
						},
						discard: discardRecording,
					},
					{ signal: controller.signal },
				);
				/* A cancel or a send superseded this run: the result is dropped, and its
				 * own line (if any) has already been set. */
				if (run !== runIdRef.current) return;
				/* Read AFTER the await: ↑ may have been pressed while it was in flight. */
				const wantsSend =
					snapshotRef.current.intent === "send" && sendsRef.current;
				if (outcome.kind === "transcript") {
					if (outcome.degradedWarning !== undefined) {
						/* RFC §10.1: surface the visible warning banner BEFORE inserting
						 * unfiltered degraded text into the composer draft. Never sent
						 * unseen: the reader reviews it, whatever button they pressed. */
						dispatch({
							type: "settle",
							outcome: "added-degraded",
							degradedWarning: outcome.degradedWarning,
						});
						onDegradedWarningRef.current?.(outcome.degradedWarning);
						onTranscriptRef.current(outcome.text, outcome.path, "edit");
						setLanded((n) => n + 1);
						haptic("light");
					} else if (wantsSend) {
						/* Settled to idle BEFORE the handler: the owner's send discards a
						 * live take (`cancelForSend`), and a take still `transcribing`
						 * here would be thrown away by the very send it asked for. No
						 * line either: the message leaving is the answer. */
						dispatch({ type: "settle", outcome: null });
						onTranscriptRef.current(outcome.text, outcome.path, "send");
					} else {
						onTranscriptRef.current(outcome.text, outcome.path, "edit");
						setLanded((n) => n + 1);
						haptic("light");
						/* U3: the completion announcement. When Voice Lock filtered out
						 * background speaker words, note that subtly on the same polite
						 * row. */
						const settled: DictationOutcome =
							(outcome.speakerIsolation?.backgroundWordsFiltered ?? 0) > 0
								? "added-filtered"
								: "added";
						dispatch({ type: "settle", outcome: settled });
					}
				} else if (outcome.kind === "filtered_empty") {
					/* Verified Voice Lock terminal empty (`no_target_speech` or
					 * `insufficient_audio`): never an error, never inserts text. */
					dispatch({
						type: "settle",
						outcome:
							outcome.reason === "insufficient_audio"
								? "insufficient-audio"
								: "no-target-speech",
					});
				} else if (outcome.kind === "empty") {
					dispatch({ type: "settle", outcome: "empty" });
				} else {
					dispatch({ type: "settle", outcome: null });
					onErrorRef.current(outcome.sentence);
				}
			} catch (cause) {
				if (run !== runIdRef.current) return;
				dispatch({ type: "settle", outcome: null });
				/* Only the `clear-all` (401) arm reaches here; `dictate` turns every other
				 * failure into a sentence. The caller's own handler owns the reload rule. */
				onUnauthorizedRef.current?.(cause);
			} finally {
				if (abortRef.current === controller) abortRef.current = null;
			}
		},
		[clearTimers, dispatch, endpoints],
	);
	stopAndTranscribeRef.current = stopAndTranscribe;

	const openMic = useCallback(async () => {
		// Phase alone is ambiguous: cancel then retry returns to `starting`.
		const run = ++runIdRef.current;
		const epoch = ++takeEpochRef.current;
		const isCurrent = () =>
			run === runIdRef.current && epoch === takeEpochRef.current;
		if (pendingMic.current) {
			await pendingMic.current.catch(() => undefined);
			if (!isCurrent()) return;
		}
		const permission = await requestMicPermission(isCurrent);
		if (!isCurrent()) return;
		if (permission !== "granted") {
			/* The refusal is the dictation row's outcome line, not the composer's
			 * error line (D6/U6/Q4, see `DictationOutcome`). `undetermined` is "we
			 * could not ask", which is a different sentence from "you said no". */
			dispatch({ type: "mic-refused", blocked: permission === "denied" });
			return;
		}
		const useSession =
			sttSessionsAvailable(capabilitiesRef.current) && endpoints !== null;
		/* Keep the default 120 s native bound on segment 0: if `createSession`
		 * answers `501`/`404` and downgrades to single-shot, the native recorder
		 * still holds the full 120 s single-shot safety cap with zero lost audio. */
		/* `permission` is passed so the recorder does not read it from the OS a second
		 * time — one of the awaited round-trips between the press and `record()`. */
		const active = await startRecording({ permission, isCurrent });
		if (!isCurrent()) {
			if (active !== null) await active.cancel();
			return;
		}
		if (active === null) {
			dispatch({ type: "mic-refused", blocked: false });
			return;
		}
		activeRef.current = active;
		takeStartedAtRef.current = Date.now();
		takeSawDegradedRef.current = false;
		takeUnauthorizedHandledRef.current = false;
		secondsRef.current = 0;
		setSeconds(0);
		setSilenceSkippedSecs(0);
		setChunksCompleted(0);
		meter.set([]);
		dispatch({ type: "mic-opened" });
		startLiveIntervals(active, epoch);

		if (useSession && endpoints !== null) {
			const takeId = `take-${Date.now().toString(36)}-${(++takeSeqRef.current).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
			const coordinator = new ChunkedDictationCoordinator({
				takeId,
				createBody:
					sessionIdRef.current !== undefined
						? { session_id: sessionIdRef.current }
						: undefined,
				deps: {
					createSession: (body, options) =>
						endpoints.createTranscriptionSession(body, options),
					appendChunk: async (remoteSessionId, chunk, options) =>
						endpoints.appendTranscriptionSessionChunk(
							remoteSessionId,
							{
								audio: await recordingUploadPart(chunk.recording),
								chunkIndex: chunk.chunkIndex,
								idempotencyKey: chunk.idempotencyKey,
								...(sessionIdRef.current !== undefined
									? { session_id: sessionIdRef.current }
									: null),
							},
							options,
						),
					completeSession: (remoteSessionId, options) =>
						endpoints.completeTranscriptionSession(remoteSessionId, options),
					cancelSession: (remoteSessionId, options) =>
						endpoints.cancelTranscriptionSession(remoteSessionId, options),
					fallbackTranscribe: async (rec, options) =>
						endpoints.transcribe(
							{ audio: await recordingUploadPart(rec) },
							options,
						),
					discard: discardRecording,
				},
				callbacks: {
					onChunkText: (text, path, stats) => {
						if (epoch !== takeEpochRef.current) return;
						setSilenceSkippedSecs(stats.silenceSkippedSecs);
						setChunksCompleted(stats.chunksCompleted);
						const isDegraded = stats.degradedWarning !== undefined;
						/* Dispatch degraded state AND notify observers BEFORE appending
						 * unfiltered text to the draft so the live warning banner appears
						 * immediately and survives cancel/failure (RFC §10.1, M2). */
						dispatch({
							type: "session-metrics",
							silenceSkippedSecs: stats.silenceSkippedSecs,
							chunksCompleted: stats.chunksCompleted,
							...(isDegraded
								? { degraded: true, degradedWarning: stats.degradedWarning }
								: null),
						});
						if (stats.degradedWarning !== undefined) {
							if (!takeSawDegradedRef.current) {
								takeSawDegradedRef.current = true;
								onDegradedWarningRef.current?.(stats.degradedWarning);
							}
						}
						/* Intermediate chunks NEVER auto-send — always land as edit! */
						onTranscriptRef.current(text, path, "edit");
						setLanded((n) => n + 1);
					},
					onMetrics: (stats) => {
						if (epoch !== takeEpochRef.current) return;
						setSilenceSkippedSecs(stats.silenceSkippedSecs);
						setChunksCompleted(stats.chunksCompleted);
						dispatch({
							type: "session-metrics",
							silenceSkippedSecs: stats.silenceSkippedSecs,
							chunksCompleted: stats.chunksCompleted,
						});
					},
					onFallback: () => {
						if (epoch !== takeEpochRef.current) return;
						if (rotateRef.current !== null) {
							clearTimeout(rotateRef.current);
							rotateRef.current = null;
						}
						const phase = snapshotRef.current.phase;
						if (
							phase === "paused" ||
							(phase === "recording" && activeRef.current === null)
						) {
							/* Segment 0 was already stopped/handed off (rotation or pause),
							 * so settle immediately via the coordinator's single-shot
							 * fallback queue instead of clearing `coordinatorRef` and
							 * wedging in `recording`/`paused` (B1/M1). */
							void stopAndTranscribeRef.current(false);
							return;
						}
						/* Seamless downgrade to single-shot `POST /api/transcribe` with the
						 * 120 s safety cap, without disturbing the active recording! */
						if (phase === "recording") {
							chunkedActiveRef.current = false;
							setChunkedActive(false);
							coordinatorRef.current = null;
							if (capRef.current !== null) {
								clearTimeout(capRef.current);
								capRef.current = null;
							}
							const elapsedMs = Date.now() - takeStartedAtRef.current;
							const remainingMs = Math.max(0, MAX_RECORDING_MS - elapsedMs);
							if (remainingMs <= 0) {
								void stopAndTranscribeRef.current(false);
							} else {
								capRef.current = setTimeout(() => {
									if (epoch !== takeEpochRef.current) return;
									void stopAndTranscribeRef.current(false);
								}, remainingMs);
							}
						}
					},
					onError: (sentence) => {
						if (epoch !== takeEpochRef.current) return;
						const wasPhase = snapshotRef.current.phase;
						clearTimers();
						runIdRef.current += 1;
						takeEpochRef.current += 1;
						const liveActive = activeRef.current;
						activeRef.current = null;
						if (liveActive !== null) pendingMic.current = liveActive.cancel();
						const liveCoordinator = coordinatorRef.current;
						coordinatorRef.current = null;
						chunkedActiveRef.current = false;
						setChunkedActive(false);
						setSilenceSkippedSecs(0);
						setChunksCompleted(0);
						meter.set([]);
						secondsRef.current = 0;
						setSeconds(0);
						if (wasPhase !== "transcribing" && liveCoordinator !== null) {
							void liveCoordinator.cancel();
						}
						/* Settles any live phase to `idle` (`outcome: null`, preserving
						 * `added-degraded` if unfiltered text already landed) while
						 * keeping already-appended draft text intact (B2). */
						dispatch({ type: "cancel" });
						onErrorRef.current(sentence);
					},
					onUnauthorized: (cause) => {
						if (epoch !== takeEpochRef.current) return;
						if (takeUnauthorizedHandledRef.current) return;
						takeUnauthorizedHandledRef.current = true;
						clearTimers();
						runIdRef.current += 1;
						takeEpochRef.current += 1;
						const liveActive = activeRef.current;
						activeRef.current = null;
						if (liveActive !== null) pendingMic.current = liveActive.cancel();
						coordinatorRef.current = null;
						chunkedActiveRef.current = false;
						setChunkedActive(false);
						setSilenceSkippedSecs(0);
						setChunksCompleted(0);
						meter.set([]);
						secondsRef.current = 0;
						setSeconds(0);
						dispatch({ type: "cancel" });
						onUnauthorizedRef.current?.(cause);
					},
				},
			});
			coordinatorRef.current = coordinator;
			chunkedActiveRef.current = true;
			setChunkedActive(true);
			/* Kick off session creation immediately; unhandled rejection prevented because
			 * `onUnauthorized` handles live 401 and `finish()` re-throws if awaited. */
			void coordinator.start().catch(() => undefined);
			scheduleRotation(epoch);
			if (capRef.current !== null) clearTimeout(capRef.current);
			capRef.current = setTimeout(() => {
				if (epoch !== takeEpochRef.current) return;
				void stopAndTranscribeRef.current(false);
			}, MAX_SESSION_RECORDING_MS);
			return;
		}

		chunkedActiveRef.current = false;
		setChunkedActive(false);
		coordinatorRef.current = null;
		/* The cap STOPS and TRANSCRIBES; it is a bound on the recording, not a
		 * discard. The recorder is also given the same bound natively
		 * (`startRecording`), which is what holds while the app is backgrounded. */
		if (capRef.current !== null) clearTimeout(capRef.current);
		capRef.current = setTimeout(() => {
			if (epoch !== takeEpochRef.current) return;
			void stopAndTranscribeRef.current(false);
		}, MAX_RECORDING_MS);
	}, [
		clearTimers,
		dispatch,
		endpoints,
		meter,
		scheduleRotation,
		startLiveIntervals,
	]);

	const pause = useCallback(() => {
		if (
			snapshotRef.current.phase !== "recording" ||
			!chunkedActiveRef.current
		) {
			return;
		}
		const epoch = takeEpochRef.current;
		const { effects } = dispatch({ type: "pause" });
		if (!effects.includes("pause-recording")) return;
		clearTimers();
		meter.set([]);
		const prev = pendingMic.current ?? Promise.resolve();
		const pauseOp = prev
			.catch(() => undefined)
			.then(async () => {
				if (epoch !== takeEpochRef.current) return;
				const active = activeRef.current;
				activeRef.current = null;
				if (active === null) return;
				let recording = null;
				try {
					recording = await active.stop();
				} catch {
					recording = null;
				}
				if (epoch !== takeEpochRef.current) {
					if (recording !== null) await discardRecording(recording);
					return;
				}
				if (recording !== null) {
					if (coordinatorRef.current !== null) {
						coordinatorRef.current.enqueueChunk(recording);
					} else {
						await discardRecording(recording);
					}
				}
			});
		pendingMic.current = pauseOp.then(
			() => undefined,
			() => undefined,
		);
	}, [clearTimers, dispatch, meter]);

	const resume = useCallback(() => {
		if (snapshotRef.current.phase !== "paused" || !chunkedActiveRef.current) {
			return;
		}
		const epoch = takeEpochRef.current;
		const { effects } = dispatch({ type: "resume" });
		if (!effects.includes("resume-recording")) return;
		const prev = pendingMic.current ?? Promise.resolve();
		const resumeOp = prev
			.catch(() => undefined)
			.then(async () => {
				if (
					epoch !== takeEpochRef.current ||
					snapshotRef.current.phase !== "recording" ||
					!chunkedActiveRef.current
				) {
					return;
				}
				const segmentMaxDurationSeconds =
					Math.ceil(rotationMsRef.current / 1000) + 15;
				const next = await startRecording({
					permission: "granted",
					isCurrent: () =>
						epoch === takeEpochRef.current &&
						snapshotRef.current.phase === "recording" &&
						chunkedActiveRef.current,
					maxDurationSeconds: segmentMaxDurationSeconds,
				});
				if (
					epoch !== takeEpochRef.current ||
					snapshotRef.current.phase !== "recording" ||
					!chunkedActiveRef.current
				) {
					if (next !== null) await next.cancel();
					return;
				}
				if (next === null) {
					/* Return cleanly to paused so already-captured chunks stay intact. */
					dispatch({ type: "pause" });
					onErrorRef.current(DICTATION_OUTCOME_COPY["mic-failed"]);
					return;
				}
				activeRef.current = next;
				startLiveIntervals(next, epoch);
				scheduleRotation(epoch);
				const remainingMs = Math.max(
					1000,
					MAX_SESSION_RECORDING_MS - secondsRef.current * 1000,
				);
				if (capRef.current !== null) {
					clearTimeout(capRef.current);
					capRef.current = null;
				}
				capRef.current = setTimeout(() => {
					if (epoch !== takeEpochRef.current) return;
					void stopAndTranscribeRef.current(false);
				}, remainingMs);
			});
		pendingMic.current = resumeOp.then(
			() => undefined,
			() => undefined,
		);
	}, [dispatch, scheduleRotation, startLiveIntervals]);

	/** Tear down whatever is live. Shared by the two ways a dictation ends without
	 *  a transcript: the reader's own cancel, and a send taking the composer. */
	const discardLive = useCallback(() => {
		clearTimers();
		/* Supersede any in-flight run BEFORE aborting, so its continuation sees the
		 * bump and drops its result even if the abort itself races. */
		runIdRef.current += 1;
		takeEpochRef.current += 1;
		abortRef.current?.abort();
		abortRef.current = null;
		const coordinator = coordinatorRef.current;
		coordinatorRef.current = null;
		chunkedActiveRef.current = false;
		setChunkedActive(false);
		setSilenceSkippedSecs(0);
		setChunksCompleted(0);
		if (coordinator !== null) void coordinator.cancel();
		const active = activeRef.current;
		activeRef.current = null;
		if (active !== null) pendingMic.current = active.cancel();
		meter.set([]);
		secondsRef.current = 0;
		setSeconds(0);
	}, [clearTimers, meter]);

	const press = useCallback(() => {
		const phase = snapshotRef.current.phase;
		/* `pressRoute` owns the order: a live take always finishes, and only a
		 * resting press on a computer that cannot transcribe is answered with the
		 * set-up line (and records nothing). */
		const route = pressRoute({ phase, micSetup });
		if (route === "setup") {
			dispatch({ type: "unavailable" });
			return;
		}
		if (route === "finish") {
			void stopAndTranscribe();
			return;
		}
		if (
			!mayStartDictation({
				phase,
				micVisible,
				hasEndpoints: endpoints !== null,
				sending,
			})
		)
			return;
		const { effects } = dispatch({ type: "press", sending });
		if (effects.includes("open-mic")) pendingMic.current = openMic();
	}, [
		dispatch,
		endpoints,
		micSetup,
		micVisible,
		openMic,
		sending,
		stopAndTranscribe,
	]);

	const finishAndSend = useCallback(() => {
		if (!sendsRef.current) return;
		const phase = snapshotRef.current.phase;
		if (phase === "recording" || phase === "paused")
			void stopAndTranscribe(true);
		else if (phase === "transcribing") dispatch({ type: "send-intent" });
	}, [dispatch, stopAndTranscribe]);

	const cancel = useCallback(() => {
		const { effects } = dispatch({ type: "cancel" });
		if (
			!effects.includes("abort-request") &&
			!effects.includes("discard-recording")
		)
			return;
		discardLive();
	}, [discardLive, dispatch]);

	const cancelForSend = useCallback(() => {
		/* `sending` is passed through and ignored by the machine: this is the SEND
		 * path, not a second gate on the mic. */
		const { effects } = dispatch({ type: "send" });
		if (
			!effects.includes("abort-request") &&
			!effects.includes("discard-recording")
		)
			return;
		discardLive();
	}, [discardLive, dispatch]);

	/* No effects to perform: `edit` never touches a live take. */
	const clearOutcome = useCallback(() => {
		dispatch({ type: "edit" });
	}, [dispatch]);

	/* Navigating away must not leave the microphone hot: a recording in flight is
	 * stopped and its file discarded, and a transcription on the wire is aborted
	 * (its result would have nowhere to land). */
	useEffect(
		() => () => {
			/* Supersede any in-flight run BEFORE aborting, exactly as `discardLive` does:
			 * without the bump a late abort rejection (or a result that raced the abort)
			 * still passed the epoch check and ran the "live failure" arm — `setError`
			 * through the parent's handler — against an unmounted tree. With it, the
			 * continuation sees the bump and drops its result (agent review round 1). */
			runIdRef.current += 1;
			takeEpochRef.current += 1;
			clearTimers();
			abortRef.current?.abort();
			abortRef.current = null;
			const coordinator = coordinatorRef.current;
			coordinatorRef.current = null;
			chunkedActiveRef.current = false;
			if (coordinator !== null) void coordinator.cancel();
			const active = activeRef.current;
			activeRef.current = null;
			if (active !== null) void active.cancel();
		},
		[clearTimers],
	);

	// Send and an earlier acknowledgement can race a mic press before React
	// paints its first recording frame. Consult the machine, not that frame.
	const isLive = useCallback(
		() => isLivePhase((forced ?? snapshotRef.current).phase),
		[forced],
	);
	const activeSnapshot = forced ?? snapshot;
	const effectiveChunkedMode = isLivePhase(activeSnapshot.phase)
		? chunkedActive || forcedChunked || activeSnapshot.phase === "paused"
		: sessionCapable;
	return {
		isLive,
		micVisible,
		micSetup,
		phase: activeSnapshot.phase,
		seconds:
			forced !== null && forcedSeconds !== null ? forcedSeconds : seconds,
		status: dictationStatusLine(activeSnapshot),
		warning: dictationWarningLine(activeSnapshot),
		meter,
		press,
		finishAndSend,
		canFinishAndSend: sendsOnTranscript,
		intent: activeSnapshot.intent,
		outcomeVisible: outcomeLineVisible(activeSnapshot),
		landedCount,
		cancel,
		cancelForSend,
		clearOutcome,
		pause,
		resume,
		silenceSkippedSecs: activeSnapshot.silenceSkippedSecs ?? silenceSkippedSecs,
		chunksCompleted: activeSnapshot.chunksCompleted ?? chunksCompleted,
		chunkedMode: effectiveChunkedMode,
	};
};

/**
 * Dictation for the HOME composer (the new-conversation page).
 *
 * The operator found no mic there (TestFlight 578): the home passed no `voice`
 * at all, on the theory that its mic "belonged with the new-chat flow". But
 * `/api/transcribe` is not session-bound — the computer transcribes with its
 * own STT configuration and returns text — so the home can run the very same
 * machine and land the transcript in its draft.
 *
 * What differs from the session composer, and why: the session's
 * `use-composer.ts` records the dictated span so its `prompt` can carry
 * `input_mode`/`input_path`; the home's start coordinator sends its first prompt
 * without either field today, so the transcript is appended and nothing else is
 * noted (an unannotated prompt reads as typed — the pre-existing home behaviour,
 * not a new claim). The draft is read through a
 * ref so a transcript landing after more typing joins the CURRENT text, never a
 * stale render's.
 */
export const useHomeDictation = (input: {
	endpoints: RelayEndpoints | null;
	capabilities: Capabilities | null | undefined;
	draft: string;
	setDraft: (text: string) => void;
	onError: (sentence: string) => void;
	onDegradedWarning?: (sentence: string) => void;
}): DictationState => {
	const draftRef = useRef(input.draft);
	draftRef.current = input.draft;
	const setDraftRef = useRef(input.setDraft);
	setDraftRef.current = input.setDraft;
	return useDictation({
		endpoints: input.endpoints,
		capabilities: input.capabilities,
		/* The home's send is a start that hands off to the session; it never
		 * holds the composer "sending", and the machine ignores this anyway. */
		sending: false,
		onTranscript: (text) => {
			const previous = draftRef.current;
			const joined = joinDraft(previous, text);
			if (text.trim() === "" || joined === previous) return;
			draftRef.current = joined;
			setDraftRef.current(joined);
		},
		onError: input.onError,
		onDegradedWarning: input.onDegradedWarning,
	});
};

/** Re-exported so a caller (or a test) can read the seed state without the live
 *  recorder: the permission this build would report before any prompt. */
export const initialMicPermission = readMicPermission;

export { STT_COPY };
