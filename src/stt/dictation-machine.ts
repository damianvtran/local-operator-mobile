/**
 * The composer's dictation lifecycle, as a pure machine.
 *
 * The same division the rest of `stt/` follows: this module owns the RULES — which
 * event is admissible in which state, what the polite status row says, and what a
 * send does to a dictation in flight — and `features/session/use-dictation.ts` owns
 * the React state, the timers, the native handle and the request. Written this way
 * because the rules were previously enforced inside the hook, where the Node test
 * runner cannot reach them (no renderer is installed, deliberately — see
 * `vitest.config.ts`), so the four behaviours this PR exists for had no test that
 * could fail.
 *
 * Two of the rules are why the module is worth its own file rather than a few lines
 * in the hook:
 *
 * - **A send CANCELS a dictation, and says so.** A transcript that lands after the
 *   message it would join has left the composer belongs to the NEXT message, so it
 *   is discarded — never appended to a draft it did not record into. That is design
 *   §2.5/U2, and the line is shown because speech the reader just gave must not
 *   vanish silently. An EXPLICIT cancel is not the same event: it is the reader's
 *   own discard, so it sends no request and says nothing.
 * - **A send in flight does NOT gate the mic.** The next message's transcript is
 *   independent of the one on the wire, so `mayStartDictation` reads `sending` and
 *   deliberately ignores it. The parameter is present so the rule is stated where a
 *   reader looks for it and so a test can pin it, rather than living as a silent
 *   omission in one call site.
 *
 * No React, no React Native, no network.
 */

/** The mic's four resting/active phases. `starting` exists for the measured start
 *  lag: the press is acknowledged in the SAME frame, before the permission prompt
 *  and the native recorder are awaited, so a hold that has not yet opened the
 *  microphone is not silent (see `use-dictation.ts`'s note on the press path). */
import { t } from "@/i18n";
import { formatDuration } from "@/stt/dictation";

export type DictationPhase =
	| "idle"
	| "starting"
	| "recording"
	| "paused"
	| "transcribing";

/** The one-line outcome the polite status row announces once a dictation has
 *  ended. `null` is "nothing to say" — a TRANSCRIPTION failure carries its own
 *  sentence on the composer's error line and must not also be announced here.
 *
 *  `blocked` (the OS refused the microphone) and `mic-failed` (the recorder did
 *  not start) live HERE rather than on the error line, beside `unavailable`: the
 *  error line counts as the card's own reason to be open, which put the controls
 *  row back to `[attach][mic] … [send]` and slid a disabled Send under the finger
 *  the sentence had just told to "try again" (design D6 / UX U6 / QA Q4). On the
 *  dictation row the card stays open only for dictation, so the mic holds the
 *  trailing slot and the retry lands on it. */
export type DictationOutcome =
	| "added"
	| "added-filtered"
	| "added-degraded"
	| "empty"
	| "no-target-speech"
	| "insufficient-audio"
	| "discarded"
	| "unavailable"
	| "blocked"
	| "mic-failed";

/** What happens to the words once they land: `edit` appends them to the draft
 *  (✓), `send` appends them and sends the draft as ONE message (↑). Only a take
 *  that is recording or transcribing can be `send`; every other state is `edit`,
 *  so a stale intent never outlives the take that chose it. */
export type DictationIntent = "edit" | "send";

export interface DictationSnapshot {
	phase: DictationPhase;
	/** The resting sentence, once the machine is idle again. */
	outcome: DictationOutcome | null;
	intent: DictationIntent;
	/** Reason-specific notice copy for `added-degraded` (or live degraded
	 *  chunked sessions, e.g. short clip vs. profile not ready vs. verifier
	 *  unavailable). Omitted for every other state; falls back to the localized
	 *  `degraded_unverified` notice. */
	degradedWarning?: string;
	/** Optional cumulative seconds of silence skipped by server-side VAD during a
	 *  chunked session. Absent on single-shot takes and resting snapshots. */
	silenceSkippedSecs?: number;
	/** Optional count of chunk uploads settled during a chunked session. */
	chunksCompleted?: number;
	/** True once any settled chunk in a live take triggered Voice Lock attended
	 *  `degraded_passthrough`, so the visible warning banner surfaces immediately
	 *  while still live (`recording`/`paused`) and survives cancel/failure after
	 *  unfiltered text already landed in the draft (RFC §10.1). */
	degraded?: boolean;
}

export const IDLE_DICTATION: DictationSnapshot = {
	phase: "idle",
	outcome: null,
	intent: "edit",
};

/**
 * What the machine asks its caller to do. The caller owns the microphone, the
 * timers and the request, so the machine returns these rather than performing them
 * — which is what makes "an explicit cancel sends NO request" an assertion on a
 * returned value instead of a claim about a side effect nobody watched.
 */
export type DictationEffect =
	/** Ask for the microphone and start a native recording. */
	| "open-mic"
	/** Pause an active chunked recording (flushing the current segment). */
	| "pause-recording"
	/** Resume a paused chunked recording with a fresh native segment. */
	| "resume-recording"
	/** Stop the recorder and upload it. */
	| "stop-and-transcribe"
	/** Stop the recorder and delete the file, sending nothing. */
	| "discard-recording"
	/** Abort a transcription already on the wire; its result is dropped. */
	| "abort-request";

export type DictationEvent =
	/** The reader pressed the mic. `sending` is read and ignored (see the header). */
	| { type: "press"; sending: boolean }
	/** The microphone opened: permission granted and the recorder running. */
	| { type: "mic-opened" }
	/** The microphone did not open. `blocked` is the OS permission answering "no";
	 *  otherwise the permission could not be asked or the recorder did not start —
	 *  a different sentence, because only the first is fixed in Settings. */
	| { type: "mic-refused"; blocked: boolean }
	/** Pause a live chunked recording without finishing the session. */
	| { type: "pause" }
	/** Resume a paused chunked recording. */
	| { type: "resume" }
	/** Update live session metrics (silence skipped, chunks completed, degraded warning). */
	| {
			type: "session-metrics";
			silenceSkippedSecs?: number;
			chunksCompleted?: number;
			degraded?: boolean;
			degradedWarning?: string;
	  }
	/** Stop the recording and transcribe it — the button, or the 120 s cap. `send`
	 *  is ↑: transcribe, then send the draft with the words as one message. */
	| { type: "stop"; send?: boolean }
	/** ↑ pressed while the take is already being transcribed (or, for a caller that
	 *  stops by another route, recording): the words will be sent when they land.
	 *  Ignored in every other phase. */
	| { type: "send-intent" }
	/** A resting outcome line has been up for its time (`OUTCOME_LINE`): clear it.
	 *  The degraded-passthrough banner is the one outcome that stays until an edit
	 *  or a send. Ignored while a take is live. */
	| { type: "expire" }
	/** A transcription ended. `outcome` is what the status row should rest on;
	 *  `null` for a failure, which the error line states in its own words.
	 *  `degradedWarning` carries the reason-specific notice for `added-degraded`. */
	| {
			type: "settle";
			outcome: DictationOutcome | null;
			degradedWarning?: string;
	  }
	/** The reader's own discard: no request, and no line (their action, not a loss). */
	| { type: "cancel" }
	/** A send/steer took the composer: abort, discard, and SAY SO. At rest it ends
	 *  any resting line instead: that line answered the last mic action, and the
	 *  message it sat beside has left (issue #323). */
	| { type: "send" }
	/** The reader's OWN edit of the draft (typing, a paste, a deletion). Ends a
	 *  resting line and touches no live take. The transcript append is not this
	 *  event — it is what `added` announces, so it must not also clear it. */
	| { type: "edit" }
	/* The mic was pressed on a computer with no speech-to-text configured
	 * (`stt/capability.ts` `micSetupNeeded`). Not a phase: nothing records and
	 * nothing is sent; the press is answered with the set-up line instead. */
	| { type: "unavailable" }
	/* The computer now advertises speech-to-text (the mic became usable). Clears a
	 * resting set-up line, which otherwise sat beside a working mic until the next
	 * press (agent review round 1, M2). Touches no other outcome and no live take. */
	| { type: "available" };

export interface DictationTransition {
	state: DictationSnapshot;
	effects: DictationEffect[];
}

/** The states in which a dictation is live and can therefore be cancelled.
 *  `paused` IS live: a send cancels a paused dictation and announces the loss,
 *  and the dock stays pinned in its dictation slots while paused. */
export const isLivePhase = (phase: DictationPhase): boolean => phase !== "idle";

const live = isLivePhase;

/**
 * Whether a mic press may START a recording.
 *
 * `sending` is part of the input and deliberately NOT read: a message on the wire
 * says nothing about whether the next message may be dictated (the defect this
 * fixes — the follow-up flow read as broken because the send was believed to gate
 * the mic). It is a parameter rather than an omission so the rule lives where a
 * reader looks for it AND a test can pin it.
 */
export const mayStartDictation = (input: {
	phase: DictationPhase;
	micVisible: boolean;
	hasEndpoints: boolean;
	sending: boolean;
}): boolean => input.phase === "idle" && input.micVisible && input.hasEndpoints;

/**
 * What one press of the mic (or the recording row's ✓) does.
 *
 * A live take is answered FIRST, before the set-up check: capabilities can flip
 * to "no speech-to-text" mid-take (a relay frame, a reconfigured computer), and
 * checking set-up first turned ✓ into an `unavailable` the reducer ignores
 * outside `idle` — a stuck control whose only exit was ✕, which throws the take
 * away (agent review round 1, M1). The set-up line only ever answers a press
 * that would otherwise START a take.
 */
export const pressRoute = (input: {
	phase: DictationPhase;
	micSetup: boolean;
}): "finish" | "setup" | "start" =>
	input.phase === "recording" || input.phase === "paused"
		? "finish"
		: input.phase === "idle" && input.micSetup
			? "setup"
			: "start";

/**
 * Advance the machine by one event.
 *
 * Every arm that can leave a recorder hot or a request out names the effect that
 * settles it, so no transition can strand either: `cancel` and `send` both discard
 * the recording, and `send` (or a cancel during `transcribing`) aborts a request
 * already on the wire.
 */
export function reduceDictation(
	state: DictationSnapshot,
	event: DictationEvent,
): DictationTransition {
	const { phase } = state;
	switch (event.type) {
		case "press":
			/* A press is ignored unless the machine is resting. While `starting` a
			 * second press must not open a second microphone; while `recording` the
			 * control morphs to stop and does not come through here at all. */
			return phase === "idle"
				? {
						state: { phase: "starting", outcome: null, intent: "edit" },
						effects: ["open-mic"],
					}
				: { state, effects: [] };

		case "mic-opened":
			return phase === "starting"
				? {
						state: { phase: "recording", outcome: null, intent: "edit" },
						effects: [],
					}
				: { state, effects: [] };

		case "mic-refused":
			return phase === "starting"
				? {
						state: {
							phase: "idle",
							outcome: event.blocked ? "blocked" : "mic-failed",
							intent: "edit",
						},
						effects: [],
					}
				: { state, effects: [] };

		case "pause":
			return phase === "recording"
				? {
						state: { ...state, phase: "paused" },
						effects: ["pause-recording"],
					}
				: { state, effects: [] };

		case "resume":
			return phase === "paused"
				? {
						state: { ...state, phase: "recording" },
						effects: ["resume-recording"],
					}
				: { state, effects: [] };

		case "session-metrics": {
			if (!live(phase)) return { state, effects: [] };
			const next: DictationSnapshot = { ...state };
			if (event.silenceSkippedSecs !== undefined) {
				next.silenceSkippedSecs = event.silenceSkippedSecs;
			}
			if (event.chunksCompleted !== undefined) {
				next.chunksCompleted = event.chunksCompleted;
			}
			if (event.degraded === true) {
				next.degraded = true;
				if (
					event.degradedWarning !== undefined &&
					event.degradedWarning.trim() !== ""
				) {
					next.degradedWarning = event.degradedWarning;
				}
			}
			return { state: next, effects: [] };
		}

		case "stop":
			return phase === "recording" || phase === "paused"
				? {
						state: {
							...state,
							phase: "transcribing",
							outcome: null,
							intent: event.send === true ? "send" : "edit",
						},
						effects: ["stop-and-transcribe"],
					}
				: { state, effects: [] };

		case "send-intent":
			return phase === "recording" ||
				phase === "paused" ||
				phase === "transcribing"
				? { state: { ...state, intent: "send" }, effects: [] }
				: { state, effects: [] };

		case "expire":
			/* `added-degraded` is a warning the reader must see until they edit or
			 * send; every other line is information that times out. */
			return phase === "idle" &&
				state.outcome !== null &&
				state.outcome !== "added-degraded"
				? { state: IDLE_DICTATION, effects: [] }
				: { state, effects: [] };

		case "settle": {
			if (phase !== "transcribing") return { state, effects: [] };
			const outcome =
				event.outcome === null && state.degraded
					? "added-degraded"
					: event.outcome;
			const warning =
				outcome === "added-degraded"
					? event.degradedWarning !== undefined &&
						event.degradedWarning.trim() !== ""
						? event.degradedWarning
						: state.degradedWarning !== undefined &&
								state.degradedWarning.trim() !== ""
							? state.degradedWarning
							: undefined
					: undefined;
			return {
				state: {
					phase: "idle",
					outcome,
					intent: "edit",
					...(warning !== undefined ? { degradedWarning: warning } : {}),
				},
				effects: [],
			};
		}

		case "cancel": {
			if (!live(phase)) return { state: IDLE_DICTATION, effects: [] };
			/* No request on this path, ever: a recording is discarded, and a
			 * transcription already on the wire is aborted rather than awaited. The
			 * cancelled outcome is normally `null` (the reader's own discard needs
			 * no announcement), EXCEPT when unfiltered `degraded_passthrough` text
			 * already landed in the draft during an earlier chunk — the warning
			 * banner must stay visible until the reader edits or sends (RFC §10.1). */
			const warning =
				state.degraded &&
				state.degradedWarning !== undefined &&
				state.degradedWarning.trim() !== ""
					? state.degradedWarning
					: undefined;
			return {
				state: state.degraded
					? {
							phase: "idle",
							outcome: "added-degraded",
							intent: "edit",
							...(warning !== undefined ? { degradedWarning: warning } : {}),
						}
					: IDLE_DICTATION,
				effects:
					phase === "transcribing" ? ["abort-request"] : ["discard-recording"],
			};
		}

		case "unavailable":
			return phase === "idle"
				? {
						state: { phase: "idle", outcome: "unavailable", intent: "edit" },
						effects: [],
					}
				: { state, effects: [] };

		case "available":
			return phase === "idle" && state.outcome === "unavailable"
				? { state: IDLE_DICTATION, effects: [] }
				: { state, effects: [] };

		case "edit":
			/* Issue #323: a resting line ("Couldn’t start recording…") otherwise
			 * stayed until the next press, holding the dictation row open under a
			 * reader who had moved on to typing. Every outcome clears, `added`
			 * included: it was announced when the append landed, and the reader's
			 * next keystroke is them working on the result. */
			return phase === "idle"
				? { state: IDLE_DICTATION, effects: [] }
				: { state, effects: [] };

		case "send": {
			/* At rest there is nothing to discard, and the resting line belonged to
			 * the message that just left (issue #323), so it ends with it. */
			if (!live(phase)) return { state: IDLE_DICTATION, effects: [] };
			/* U2: the send is not a deliberate cancel, so the drop is SAID. */
			return {
				state: { phase: "idle", outcome: "discarded", intent: "edit" },
				effects:
					phase === "transcribing" ? ["abort-request"] : ["discard-recording"],
			};
		}
	}
}

/** The copy the outcome lines own. The first three sentences are design §2.5's,
 *  verbatim; the two refusals are the error line's former copy, verbatim; the
 *  Voice Lock sentences mirror RFC §10.1 verbatim. */
export const DICTATION_OUTCOME_COPY = {
	/** U3: a landed transcript. Focus is deliberately NOT returned to the field. */
	added: "Transcript added",
	/** Voice Lock matched transcript where background speaker words were stripped. */
	"added-filtered": "Transcript added · Ignored background speech",
	/** D2: a landed but blank transcript (or a stop that captured nothing). */
	empty: "Didn't catch that — try again.",
	/** Voice Lock verified empty clip: bystander speech only (never an error). */
	"no-target-speech": "Only background speech detected",
	/** Voice Lock verified abstention: clip too short (< 0.4s) to verify voice. */
	"insufficient-audio": "Speech too short to verify voice",
	/** U2: speech dropped because a send took the composer. */
	discarded: "Voice input discarded.",
	/** The OS microphone permission is denied: only Settings can undo it. Moved
	 *  verbatim from the composer's error line (D6/U6/Q4), so not new copy. */
	blocked: "Microphone access is blocked. Allow it in Settings and try again.",
	/** The permission could not be asked, or the recorder did not start. Moved
	 *  verbatim from the composer's error line (D6/U6/Q4). */
	"mic-failed":
		"Couldn’t start recording. Check your microphone and try again.",
} as const;

/**
 * How each resting outcome is shown and for how long (design: "nothing
 * lingering"). `visible` is whether the dock draws the sentence at all (and pins
 * the card for it); an invisible outcome is still announced, through the hidden
 * polite live region, so a screen reader hears the same words. `ttlMs` is how
 * long it rests before the hook sends `expire`; `null` rests until an edit or a
 * send (the degraded banner, which has a banner of its own).
 */
export const OUTCOME_LINE: Record<
	DictationOutcome,
	{ visible: boolean; ttlMs: number | null }
> = {
	added: { visible: false, ttlMs: 5000 },
	"added-filtered": { visible: false, ttlMs: 5000 },
	"added-degraded": { visible: false, ttlMs: null },
	empty: { visible: true, ttlMs: 5000 },
	"no-target-speech": { visible: true, ttlMs: 5000 },
	"insufficient-audio": { visible: true, ttlMs: 5000 },
	discarded: { visible: true, ttlMs: 5000 },
	/* Problems the reader has to act on get longer to be read. */
	unavailable: { visible: true, ttlMs: 8000 },
	blocked: { visible: true, ttlMs: 8000 },
	"mic-failed": { visible: true, ttlMs: 8000 },
};

/** The composer's own error line for a failed transcription clears itself after
 *  this long, if nothing else has replaced it. */
export const TRANSCRIBE_ERROR_TTL_MS = 8000;

/** Whether the resting outcome is drawn as a visible line. */
export const outcomeLineVisible = (state: DictationSnapshot): boolean =>
	state.phase === "idle" &&
	state.outcome !== null &&
	OUTCOME_LINE[state.outcome].visible;

const resolvedDegradedWarning = (state: DictationSnapshot): string =>
	state.degradedWarning !== undefined && state.degradedWarning.trim() !== ""
		? state.degradedWarning
		: t("mobile.composer_input.voice.degraded_unverified");

/**
 * The visible warning banner line for a degraded Voice Lock passthrough, or
 * `null` for every other state. Rendered above the composer draft field so an
 * unfiltered dictation never blends in with verified transcripts (RFC §10.1).
 */
export const dictationWarningLine = (
	state: DictationSnapshot,
): string | null =>
	(state.phase === "idle" && state.outcome === "added-degraded") ||
	(live(state.phase) && state.degraded === true)
		? resolvedDegradedWarning(state)
		: null;

/**
 * The polite status row's line, for every state the machine can be in.
 *
 * One function rather than a per-phase ternary at the call site because the row is
 * `role="status"` (design §2.5): what it says IS the announcement a screen reader
 * gets, so a phase that renders but says nothing is a state a blind reader cannot
 * perceive. The empty string is the only "nothing" and it is reserved for a resting
 * machine with no outcome.
 */
/** Subtle silence-skipped status copy when server-side VAD has skipped at least
 *  5 seconds of silence, else `null`. */
export const SILENCE_SAVED_THRESHOLD_SECS = 5;

export const dictationSilenceSavedLine = (
	silenceSkippedSecs: number | undefined,
): string | null => {
	if (
		silenceSkippedSecs === undefined ||
		!Number.isFinite(silenceSkippedSecs) ||
		silenceSkippedSecs < SILENCE_SAVED_THRESHOLD_SECS
	) {
		return null;
	}
	return t("mobile.composer_input.voice.silence_saved", {
		duration: formatDuration(silenceSkippedSecs),
	});
};

/** Discrete phase and outcome announcements for the polite `role="status"`
 *  live region. Incremental `silenceSkippedSecs` ticks are deliberately excluded
 *  so screen readers are never interrupted every 30 s while the microphone is
 *  live; visible silence-saved feedback renders separately via
 *  `dictationSilenceSavedLine`. */
export const dictationStatusLine = (state: DictationSnapshot): string => {
	switch (state.phase) {
		case "starting":
			return "Starting voice input";
		case "recording":
			return t("mobile.composer_input.voice.recording");
		case "paused":
			return t("mobile.composer_input.voice.paused");
		case "transcribing":
			return "Transcribing";
		case "idle":
			if (state.outcome === null) return "";
			if (state.outcome === "added-degraded") {
				return resolvedDegradedWarning(state);
			}
			/* The set-up line is catalogue copy (it is new, and new copy ships in
			 * every locale); the three design §2.5 lines above predate the runtime
			 * and are pinned verbatim by their own test. */
			return state.outcome === "unavailable"
				? t("mobile.composer_input.voice.setup_needed")
				: DICTATION_OUTCOME_COPY[state.outcome];
	}
};

/** The mic's accessible name per state. The control MORPHS, so a label that named
 *  only "record" would lie once it is the control that stops. */
export const micLabel = (phase: DictationPhase): string =>
	phase === "recording" || phase === "paused"
		? "Finish and transcribe"
		: phase === "transcribing"
			? "Transcribing"
			: phase === "starting"
				? "Starting voice input"
				: "Start voice input";

/** The mic's accessibility hint per state. `undefined` is "nothing further to say". */
export const MIC_HINT: Record<DictationPhase, string | undefined> = {
	idle: "Record a voice message to append to the draft",
	starting: "Waiting for the microphone",
	recording: "Stops the recording and transcribes it",
	get paused() {
		return t("mobile.composer_input.voice.finish");
	},
	transcribing: undefined,
};
