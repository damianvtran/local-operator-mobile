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
 * - **A failed take can be sent again, from memory.** The recording file is read
 *   and deleted as soon as it is stopped (`readTake`); only the BYTES of a take
 *   whose failure a re-send can fix (`TranscribeOutcome.retryable`) stay, in a
 *   ref, never React state and never disk. RFC `docs/design/mobile-stt.md` §1
 *   ("no audio kept after the request") is narrowed to exactly that, and
 *   the machine says when the bytes go (`reduceDictation`'s `release-take`, which
 *   `dispatch` obeys): a success, a cancel, a send, a new take, a dismissal, a 401,
 *   unmount and `HELD_TAKE_TTL_MS`. One take at most.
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
import { micVisible as micGate, micSetupNeeded } from "@/stt/capability";
import { dictate, readTake, type Take, takeUploadPart } from "@/stt/dictate";
import { joinDraft, MAX_RECORDING_MS } from "@/stt/dictation";
import { forcedDictation, forcedLevels } from "@/stt/dictation-hook";
import {
	type DictationEvent,
	type DictationIntent,
	type DictationOutcome,
	type DictationPhase,
	type DictationSnapshot,
	dictationStatusLine,
	dictationWarningLine,
	HELD_TAKE_TTL_MS,
	IDLE_DICTATION,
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
	readRecordingBytes,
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
	/** The last take failed in a way a re-send can fix and its audio is held in
	 *  memory: the error line may offer Retry. False the moment the hold ends. */
	retryAvailable: boolean;
	/** The failure sentence the held take left on the error line, or `null`. A
	 *  host shows Retry only while that line is still on screen, so a different
	 *  error that replaced it never grows a Retry for a take it is not about. */
	retrySentence: string | null;
	/** Send the SAME held take again (no new recording, no file read). The words
	 *  land as an edit, never an auto-send. Does nothing unless `retryAvailable`. */
	retry: () => void;
	/** The reader dismissed the failure line: let the held take go. */
	releaseTake: () => void;
	/** The reader's own discard: stop and delete, send NO request, say nothing. */
	cancel: () => void;
	/** A send/steer took the composer: abort, discard, and SAY SO (U2). */
	cancelForSend: () => void;
	/** The reader edited the draft: end a resting line, leave a live take alone
	 *  (issue #323). Called from the FIELD's change handler only — never from the
	 *  transcript append, whose `added` line it would hide. */
	clearOutcome: () => void;
}

export interface DictationInput {
	endpoints: RelayEndpoints | null;
	capabilities: Capabilities | null | undefined;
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
	 *  filtered-empty transcripts are the machine's own outcome line, not errors.
	 *  `retryable` is a take held for Retry: the line must then stay until
	 *  `onRetryEnded`, not clear itself on a timer. */
	onError: (sentence: string, options?: { retryable: boolean }) => void;
	/** The held take's line is over (Retry pressed, or the hold released): clear
	 *  it if it still reads `sentence`. */
	onRetryEnded?: (sentence: string) => void;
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
		sending,
		onTranscript,
		sendsOnTranscript = false,
		onError,
		onRetryEnded,
		onDegradedWarning,
		onUnauthorized,
	} = input;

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
	const meter = useMemo(() => createMeterStore(), []);

	/* The harness page may FORCE a dictation state so the design round can review a
	 * frame of it (`stt/dictation-hook.ts`; the web target cannot record, so these
	 * states have no other rendering). A forced snapshot is what this hook REPORTS;
	 * the machine underneath stays idle, so a capture cannot open a microphone. */
	const forced = useMemo(() => forcedDictation(), []);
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
	/* The in-flight transcription, so a cancel (or a send) aborts the request for
	 * REAL rather than only hiding the wait (design §2.5/U5). */
	const abortRef = useRef<AbortController | null>(null);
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
	}, []);

	/* Callbacks live in refs so the async chain below never reads a stale closure
	 * and the hook's identity does not churn on every render. */
	const onTranscriptRef = useRef(onTranscript);
	onTranscriptRef.current = onTranscript;
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;
	const onRetryEndedRef = useRef(onRetryEnded);
	onRetryEndedRef.current = onRetryEnded;
	const onDegradedWarningRef = useRef(onDegradedWarning);
	onDegradedWarningRef.current = onDegradedWarning;
	const onUnauthorizedRef = useRef(onUnauthorized);
	onUnauthorizedRef.current = onUnauthorized;

	/* The ONE held take (RFC §1 narrowing; see the header): the bytes in a ref so
	 * they are never React state, and the sentence it left on the error line. */
	const heldRef = useRef<{ take: Take; sentence: string } | null>(null);
	const [heldSentence, setHeldSentence] = useState<string | null>(null);

	/** Feed one event to the machine and publish the result. Returns the transition
	 *  so a caller can read the effects it still has to perform. */
	const dispatch = useCallback((event: DictationEvent) => {
		const transition = reduceDictation(snapshotRef.current, event);
		snapshotRef.current = transition.state;
		setSnapshot(transition.state);
		/* The machine, not each call site, says when a hold ends: the bytes are
		 * dropped here, so no release point can forget to. */
		if (transition.effects.includes("release-take")) {
			const released = heldRef.current;
			heldRef.current = null;
			setHeldSentence(null);
			if (released !== null) onRetryEndedRef.current?.(released.sentence);
		}
		return transition;
	}, []);

	/* The hold's clock: `HELD_TAKE_TTL_MS`, from the failure settling. It runs only
	 * while resting, so a retry on the wire is never cut off and a second failure
	 * restarts it (the phase leaves and re-enters `idle`). */
	useEffect(() => {
		if (!snapshot.held || snapshot.phase !== "idle") return;
		const timer = setTimeout(
			() => dispatch({ type: "hold-expired" }),
			HELD_TAKE_TTL_MS,
		);
		return () => clearTimeout(timer);
	}, [snapshot.held, snapshot.phase, dispatch]);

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

	/** Upload one in-memory take and settle the machine. Shared by the first send
	 *  and by Retry: the take is the SAME bytes in both, and neither reads a file. */
	const uploadTake = useCallback(
		async (run: number, take: Take) => {
			const controller = new AbortController();
			abortRef.current = controller;
			try {
				const outcome = await dictate(
					take,
					{
						transcribe: async (held, options) => {
							if (endpoints === null) throw new Error("no relay route");
							/* The take goes up as bytes: SDK 57's global `fetch` is `expo/fetch`,
							 * which cannot encode React Native's `{ uri }` descriptor (see
							 * `transcribeForm` and `takeUploadPart`). */
							return endpoints.transcribe(
								{ audio: takeUploadPart(held) },
								options,
							);
						},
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
						dispatch({ type: "settle", outcome: "added-degraded" });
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
					/* Keep the take for a Retry only when a re-send can fix this. It is
					 * stored BEFORE the settle: the machine's `held` and this ref must
					 * never disagree for a render. */
					if (outcome.retryable) {
						heldRef.current = { take, sentence: outcome.sentence };
						setHeldSentence(outcome.sentence);
					}
					dispatch({
						type: "settle",
						outcome: null,
						hold: outcome.retryable,
					});
					onErrorRef.current(outcome.sentence, {
						retryable: outcome.retryable,
					});
				}
			} catch (cause) {
				if (run !== runIdRef.current) return;
				/* A 401 releases any held take (the machine's `release-take`) and
				 * offers no retry: the identity that owned this take is gone. */
				dispatch({ type: "settle", outcome: null });
				/* Only the `clear-all` (401) arm reaches here; `dictate` turns every other
				 * failure into a sentence. The caller's own handler owns the reload rule. */
				onUnauthorizedRef.current?.(cause);
			} finally {
				if (abortRef.current === controller) abortRef.current = null;
			}
		},
		[dispatch, endpoints],
	);

	const stopAndTranscribe = useCallback(
		async (send = false) => {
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
			/* The file is read into memory and DELETED here, before any upload: from
			 * this line on the only copy of the take is in memory (RFC §1; see
			 * `readTake`). */
			const take = await readTake(recording, {
				read: readRecordingBytes,
				discard: discardRecording,
			});
			/* Superseded while reading: the file is already gone and the bytes are
			 * dropped, never held. */
			if (run !== runIdRef.current) return;
			if (take === null) {
				/* An unreadable file: nothing to upload and nothing to retry. Said as
				 * the retry sentence, as a failed upload always was. */
				dispatch({ type: "settle", outcome: null });
				onErrorRef.current(STT_COPY.retry, { retryable: false });
				return;
			}
			await uploadTake(run, take);
		},
		[clearTimers, dispatch, uploadTake],
	);

	const openMic = useCallback(async () => {
		// Phase alone is ambiguous: cancel then retry returns to `starting`.
		const run = ++runIdRef.current;
		const isCurrent = () => run === runIdRef.current;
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
		dispatch({ type: "mic-opened" });
		setSeconds(0);
		meter.set([]);
		tickRef.current = setInterval(() => setSeconds((s) => s + 1), 1000);
		meterTimerRef.current = setInterval(() => {
			if (run !== runIdRef.current) return;
			const level = active.level();
			if (level !== null) meter.push(level);
		}, METER_INTERVAL_MS);
		/* The cap STOPS and TRANSCRIBES; it is a bound on the recording, not a
		 * discard. The recorder is also given the same bound natively
		 * (`startRecording`), which is what holds while the app is backgrounded. */
		capRef.current = setTimeout(() => {
			void stopAndTranscribe();
		}, MAX_RECORDING_MS);
	}, [dispatch, meter, stopAndTranscribe]);

	/** Tear down whatever is live. Shared by the two ways a dictation ends without
	 *  a transcript: the reader's own cancel, and a send taking the composer. */
	const discardLive = useCallback(() => {
		clearTimers();
		/* Supersede any in-flight run BEFORE aborting, so its continuation sees the
		 * bump and drops its result even if the abort itself races. */
		runIdRef.current += 1;
		abortRef.current?.abort();
		abortRef.current = null;
		const active = activeRef.current;
		activeRef.current = null;
		if (active !== null) pendingMic.current = active.cancel();
		meter.set([]);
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
		if (phase === "recording") void stopAndTranscribe(true);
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

	/** Send the held take again. The same bytes, the same upload path; no recorder
	 *  and no file are involved, which is what lets the file be gone already. */
	const retry = useCallback(() => {
		const held = heldRef.current;
		if (held === null) return;
		const { effects } = dispatch({ type: "retry" });
		if (!effects.includes("retry-transcribe")) return;
		const run = ++runIdRef.current;
		/* The failure line gives way to "Transcribing". */
		onRetryEndedRef.current?.(held.sentence);
		void uploadTake(run, held.take);
	}, [dispatch, uploadTake]);

	const releaseTake = useCallback(() => {
		dispatch({ type: "release" });
	}, [dispatch]);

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
			clearTimers();
			abortRef.current?.abort();
			abortRef.current = null;
			/* A held take does not outlive the screen that offered its Retry. */
			heldRef.current = null;
			const active = activeRef.current;
			activeRef.current = null;
			if (active !== null) void active.cancel();
		},
		[clearTimers],
	);

	// Send and an earlier acknowledgement can race a mic press before React
	// paints its first recording frame. Consult the machine, not that frame.
	const isLive = useCallback(
		() => (forced ?? snapshotRef.current).phase !== "idle",
		[forced],
	);
	const activeSnapshot = forced ?? snapshot;
	return {
		isLive,
		micVisible,
		micSetup,
		phase: activeSnapshot.phase,
		seconds,
		status: dictationStatusLine(activeSnapshot),
		warning: dictationWarningLine(activeSnapshot),
		meter,
		press,
		finishAndSend,
		canFinishAndSend: sendsOnTranscript,
		intent: activeSnapshot.intent,
		outcomeVisible: outcomeLineVisible(activeSnapshot),
		landedCount,
		retryAvailable: activeSnapshot.held && activeSnapshot.phase === "idle",
		retrySentence: heldSentence,
		retry,
		releaseTake,
		cancel,
		cancelForSend,
		clearOutcome,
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
	onError: (sentence: string, options?: { retryable: boolean }) => void;
	onRetryEnded?: (sentence: string) => void;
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
			setDraftRef.current(joined);
		},
		onError: input.onError,
		onRetryEnded: input.onRetryEnded,
		onDegradedWarning: input.onDegradedWarning,
	});
};

/**
 * A held take lives only as long as the Retry that offers it. Any path that hides
 * the failure line (attach, paste, a send, a new draft) would otherwise leave
 * bytes in memory with no button, until the TTL; so a host passes the error it
 * SHOWS and the hold goes the moment that is no longer the take's own sentence.
 * `releaseTake` is the machine's `release`, which ignores a retry on the wire (the
 * line is cleared on purpose then and the take is still needed if it fails again).
 */
export const useReleaseOrphanedTake = (
	voice: Pick<DictationState, "retrySentence" | "releaseTake">,
	shownError: string | null,
): void => {
	const { retrySentence, releaseTake } = voice;
	useEffect(() => {
		if (retrySentence !== null && shownError !== retrySentence) releaseTake();
	}, [retrySentence, shownError, releaseTake]);
};

/** Re-exported so a caller (or a test) can read the seed state without the live
 *  recorder: the permission this build would report before any prompt. */
export const initialMicPermission = readMicPermission;

export { STT_COPY };
