import { describe, expect, it } from "vitest";

import { resetLocaleSource, setLocaleSource, t } from "@/i18n";
import {
	DICTATION_OUTCOME_COPY,
	type DictationEvent,
	type DictationSnapshot,
	dictationSilenceSavedLine,
	dictationStatusLine,
	dictationWarningLine,
	IDLE_DICTATION,
	isLivePhase,
	MIC_HINT,
	mayStartDictation,
	micLabel,
	OUTCOME_LINE,
	outcomeLineVisible,
	pressRoute,
	reduceDictation,
} from "@/stt/dictation-machine";

/** Run one event and return the transition, asserting nothing jumped a state the
 *  machine does not allow. */
const step = (state: DictationSnapshot, event: DictationEvent) =>
	reduceDictation(state, event);

const recording: DictationSnapshot = {
	phase: "recording",
	outcome: null,
	intent: "edit",
};
const transcribing: DictationSnapshot = {
	phase: "transcribing",
	outcome: null,
	intent: "edit",
};
const starting: DictationSnapshot = {
	phase: "starting",
	outcome: null,
	intent: "edit",
};

describe("the dictation machine's phases", () => {
	it("acknowledges a press in the same transition that asks for the microphone", () => {
		// The start-lag fix: the machine leaves `idle` on the press, not on the
		// microphone opening, so the composer can render and announce the state while
		// the permission prompt and the audio session are still pending.
		const { state, effects } = step(IDLE_DICTATION, {
			type: "press",
			sending: false,
		});
		expect(state.phase).toBe("starting");
		expect(effects).toEqual(["open-mic"]);
	});

	it("ignores a second press while the microphone is opening", () => {
		// Otherwise a double tap on the mic opens two recorders and leaks one.
		const { state, effects } = step(starting, {
			type: "press",
			sending: false,
		});
		expect(state.phase).toBe("starting");
		expect(effects).toEqual([]);
	});

	it("only accepts a stop from a live recording", () => {
		expect(step(recording, { type: "stop" }).effects).toEqual([
			"stop-and-transcribe",
		]);
		// A stop from idle or from the open-microphone phase is a no-op; there is
		// nothing to stop and no clip to upload.
		expect(step(IDLE_DICTATION, { type: "stop" }).effects).toEqual([]);
		expect(step(starting, { type: "stop" }).effects).toEqual([]);
	});

	it("only settles a running transcription", () => {
		expect(
			step(transcribing, { type: "settle", outcome: "added" }).state,
		).toEqual({ phase: "idle", outcome: "added", intent: "edit" });
		// A settle that arrives after a cancel has nothing to say: the machine is
		// already resting and must not resurrect the outcome.
		expect(
			step(IDLE_DICTATION, { type: "settle", outcome: "added" }).state,
		).toEqual(IDLE_DICTATION);
	});
});

describe("recording while a message is sending (defect 4)", () => {
	it("does NOT gate the mic on a send in flight", () => {
		// The rule this PR exists for. `sending` is an explicit input so the rule has
		// somewhere to live and a test that can fail; the answer must not depend on it.
		const base = {
			phase: "idle" as const,
			micVisible: true,
			hasEndpoints: true,
		};
		expect(mayStartDictation({ ...base, sending: true })).toBe(true);
		expect(mayStartDictation({ ...base, sending: false })).toBe(true);
	});

	it("still refuses a start the mic genuinely cannot make", () => {
		const base = { phase: "idle" as const, sending: true };
		expect(
			mayStartDictation({ ...base, micVisible: false, hasEndpoints: true }),
		).toBe(false);
		expect(
			mayStartDictation({ ...base, micVisible: true, hasEndpoints: false }),
		).toBe(false);
		expect(
			mayStartDictation({
				phase: "recording",
				micVisible: true,
				hasEndpoints: true,
				sending: false,
			}),
		).toBe(false);
	});
});

describe("send cancels an in-flight dictation, and says so (design §2.5/U2)", () => {
	it("discards a live recording and announces the loss", () => {
		const { state, effects } = step(recording, { type: "send" });
		expect(state).toEqual({
			phase: "idle",
			outcome: "discarded",
			intent: "edit",
		});
		expect(effects).toEqual(["discard-recording"]);
	});

	it("aborts a transcription already on the wire", () => {
		const { state, effects } = step(transcribing, { type: "send" });
		expect(state).toEqual({
			phase: "idle",
			outcome: "discarded",
			intent: "edit",
		});
		expect(effects).toEqual(["abort-request"]);
	});

	it("says nothing when there was no dictation to lose", () => {
		// Every send runs this path; a line claiming a discard that never happened
		// would be a lie on the common case.
		const { state, effects } = step(IDLE_DICTATION, { type: "send" });
		expect(state).toEqual(IDLE_DICTATION);
		expect(effects).toEqual([]);
	});
});

describe("an explicit cancel sends NO request (design §2.5/U5)", () => {
	it("discards a recording without ever transcribing it", () => {
		const { state, effects } = step(recording, { type: "cancel" });
		expect(effects).toEqual(["discard-recording"]);
		// The load-bearing negative: the cancel path must not also ask for a stop
		// that uploads. This is the defect the assertion exists for.
		expect(effects).not.toContain("stop-and-transcribe");
		expect(state.outcome).toBeNull();
	});

	it("aborts a transcription rather than awaiting it, and stays silent", () => {
		const { state, effects } = step(transcribing, { type: "cancel" });
		expect(effects).toEqual(["abort-request"]);
		expect(effects).not.toContain("stop-and-transcribe");
		// The reader's own discard is not a loss to announce.
		expect(state.outcome).toBeNull();
	});

	it("is a no-op at rest", () => {
		expect(step(IDLE_DICTATION, { type: "cancel" })).toEqual({
			state: IDLE_DICTATION,
			effects: [],
		});
	});

	it("cancels a microphone that is still opening", () => {
		expect(step(starting, { type: "cancel" }).effects).toEqual([
			"discard-recording",
		]);
	});
});

describe("the polite status row's line (design §2.5)", () => {
	it("names every live state", () => {
		expect(dictationStatusLine(starting)).toBe("Starting voice input");
		expect(dictationStatusLine(recording)).toBe("Recording");
		expect(dictationStatusLine(transcribing)).toBe("Transcribing");
	});

	it("carries the three outcome lines verbatim", () => {
		expect(
			dictationStatusLine({ phase: "idle", outcome: "added", intent: "edit" }),
		).toBe(DICTATION_OUTCOME_COPY.added);
		expect(
			dictationStatusLine({ phase: "idle", outcome: "empty", intent: "edit" }),
		).toBe(DICTATION_OUTCOME_COPY.empty);
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "discarded",
				intent: "edit",
			}),
		).toBe(DICTATION_OUTCOME_COPY.discarded);
	});

	it("spells the sentences the design names, exactly", () => {
		// Pinned as literals, not through the constants: a rename inside the copy
		// table would otherwise keep both sides agreeing on the wrong sentence.
		expect(DICTATION_OUTCOME_COPY.added).toBe("Transcript added");
		expect(DICTATION_OUTCOME_COPY.empty).toBe("Didn't catch that — try again.");
		expect(DICTATION_OUTCOME_COPY.discarded).toBe("Voice input discarded.");
	});

	it("is silent only at rest with no outcome", () => {
		expect(dictationStatusLine(IDLE_DICTATION)).toBe("");
	});
});

describe("the mic's own vocabulary", () => {
	it("names what the control will do in every phase", () => {
		expect(micLabel("idle")).toBe("Start voice input");
		expect(micLabel("starting")).toBe("Starting voice input");
		expect(micLabel("recording")).toBe("Finish and transcribe");
		expect(micLabel("transcribing")).toBe("Transcribing");
	});

	it("has a hint for every state that can act, and none for the waiting one", () => {
		expect(MIC_HINT.idle).toBeTruthy();
		expect(MIC_HINT.recording).toBeTruthy();
		expect(MIC_HINT.transcribing).toBeUndefined();
	});
});

describe("a press on a computer with no speech-to-text (TestFlight 578)", () => {
	it("records nothing and rests on the set-up line", () => {
		const { state, effects } = step(IDLE_DICTATION, { type: "unavailable" });
		expect(effects).toEqual([]);
		expect(state).toEqual({
			phase: "idle",
			outcome: "unavailable",
			intent: "edit",
		});
		expect(dictationStatusLine(state)).toBe(
			"Set up speech-to-text on your computer.",
		);
	});

	it("cannot interrupt a live take", () => {
		expect(step(recording, { type: "unavailable" }).state).toBe(recording);
		expect(step(transcribing, { type: "unavailable" }).state).toBe(
			transcribing,
		);
	});
});

describe("a press while speech-to-text is not set up (agent review round 1, M1/M2)", () => {
	it("still finishes a live take when speech-to-text drops mid-recording (M1)", () => {
		// The set-up check used to run first, so ✓ dispatched an `unavailable` the
		// reducer ignores outside idle: a stuck control whose only exit was ✕.
		expect(pressRoute({ phase: "recording", micSetup: true })).toBe("finish");
		expect(pressRoute({ phase: "recording", micSetup: false })).toBe("finish");
	});

	it("answers only a resting press with the set-up line", () => {
		expect(pressRoute({ phase: "idle", micSetup: true })).toBe("setup");
		expect(pressRoute({ phase: "idle", micSetup: false })).toBe("start");
		// Not idle and not recording: the start gate (`mayStartDictation`) refuses.
		expect(pressRoute({ phase: "starting", micSetup: true })).toBe("start");
		expect(pressRoute({ phase: "transcribing", micSetup: true })).toBe("start");
		expect(
			mayStartDictation({
				phase: "transcribing",
				micVisible: false,
				hasEndpoints: true,
				sending: false,
			}),
		).toBe(false);
	});

	it("clears the set-up line once the mic becomes usable (M2)", () => {
		const setup = step(IDLE_DICTATION, { type: "unavailable" }).state;
		const { state, effects } = step(setup, { type: "available" });
		expect(effects).toEqual([]);
		expect(state).toEqual(IDLE_DICTATION);
		expect(dictationStatusLine(state)).toBe("");
	});

	it("leaves every other outcome and any live take alone", () => {
		const added: DictationSnapshot = {
			phase: "idle",
			outcome: "added",
			intent: "edit",
		};
		expect(step(added, { type: "available" }).state).toBe(added);
		expect(step(recording, { type: "available" }).state).toBe(recording);
		expect(step(transcribing, { type: "available" }).state).toBe(transcribing);
	});
});

describe("a start that fails rests on the dictation row (design D6 / UX U6 / QA Q4)", () => {
	// On the composer's error line the card counted as open for its own reasons,
	// so the mic left the trailing slot and a disabled Send took the retry tap.
	it("says the permission refusal on the status row, not the error line", () => {
		const { state, effects } = step(starting, {
			type: "mic-refused",
			blocked: true,
		});
		expect(effects).toEqual([]);
		expect(state).toEqual({
			phase: "idle",
			outcome: "blocked",
			intent: "edit",
		});
		expect(dictationStatusLine(state)).toBe(
			"Microphone access is blocked. Allow it in Settings and try again.",
		);
	});

	it("says a recorder that did not start in its own sentence", () => {
		const { state } = step(starting, { type: "mic-refused", blocked: false });
		expect(state).toEqual({
			phase: "idle",
			outcome: "mic-failed",
			intent: "edit",
		});
		expect(dictationStatusLine(state)).toBe(
			"Couldn’t start recording. Check your microphone and try again.",
		);
	});

	it("clears on the retry press and is not mistaken for the set-up line", () => {
		const failed = step(starting, { type: "mic-refused", blocked: true }).state;
		expect(step(failed, { type: "available" }).state).toBe(failed);
		expect(step(failed, { type: "press", sending: false })).toEqual({
			state: { phase: "starting", outcome: null, intent: "edit" },
			effects: ["open-mic"],
		});
	});

	it("is ignored outside `starting` (a cancel already ended the take)", () => {
		expect(
			step(IDLE_DICTATION, { type: "mic-refused", blocked: true }).state,
		).toBe(IDLE_DICTATION);
		expect(step(recording, { type: "mic-refused", blocked: false }).state).toBe(
			recording,
		);
	});
});

/** Every outcome the row can rest on, as the resting machine that says it. */
const RESTING: DictationSnapshot[] = (
	[
		"added",
		"added-filtered",
		"added-degraded",
		"empty",
		"no-target-speech",
		"insufficient-audio",
		"discarded",
		"unavailable",
		"blocked",
		"mic-failed",
	] as const
).map((outcome) => ({ phase: "idle", outcome, intent: "edit" }));

describe("a resting line ends when the reader moves on (issue #323)", () => {
	// The defect: "Couldn’t start recording…" stayed on the dictation row after
	// the reader typed, sent, and even reached the next screen's turn, because
	// only a new press, a cancel or (for the set-up line) `available` left it.
	it("clears every resting outcome on a send, with nothing to discard", () => {
		for (const resting of RESTING) {
			const { state, effects } = step(resting, { type: "send" });
			expect(state).toEqual(IDLE_DICTATION);
			expect(effects).toEqual([]);
			expect(dictationStatusLine(state)).toBe("");
		}
	});

	it("clears every resting outcome on the reader's own edit", () => {
		// `added` included: the append that EARNED it does not dispatch `edit` (the
		// composer's transcript setter is not the field's change handler), so the
		// notice is announced, and it ends on the reader's next keystroke.
		for (const resting of RESTING) {
			const { state, effects } = step(resting, { type: "edit" });
			expect(state).toEqual(IDLE_DICTATION);
			expect(effects).toEqual([]);
		}
	});

	it("never touches a live take on an edit", () => {
		// Typing while recording is allowed and must not end, discard or relabel it.
		for (const live of [starting, recording, transcribing]) {
			expect(step(live, { type: "edit" })).toEqual({
				state: live,
				effects: [],
			});
		}
	});

	it("is a no-op on an idle machine with nothing to say", () => {
		expect(step(IDLE_DICTATION, { type: "edit" })).toEqual({
			state: IDLE_DICTATION,
			effects: [],
		});
	});
});

describe("Voice Lock resting outcomes and degraded warning line (RFC §10.1)", () => {
	it("announces each Voice Lock resting outcome with exact RFC copy", () => {
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "no-target-speech",
				intent: "edit",
			}),
		).toBe("Only background speech detected");
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "insufficient-audio",
				intent: "edit",
			}),
		).toBe("Speech too short to verify voice");
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "added-filtered",
				intent: "edit",
			}),
		).toBe("Transcript added · Ignored background speech");
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "added-degraded",
				intent: "edit",
			}),
		).toBe("Voice Lock couldn’t verify — inserted without filtering");
	});

	it("surfaces dictationWarningLine on idle added-degraded AND live degraded takes and respects reason-specific copy (M2)", () => {
		expect(
			dictationWarningLine({
				phase: "idle",
				outcome: "added-degraded",
				intent: "edit",
			}),
		).toBe("Voice Lock couldn’t verify — inserted without filtering");
		const shortClip = step(transcribing, {
			type: "settle",
			outcome: "added-degraded",
			degradedWarning: "Short clip — inserted without Voice Lock",
		}).state;
		expect(dictationWarningLine(shortClip)).toBe(
			"Short clip — inserted without Voice Lock",
		);
		expect(dictationStatusLine(shortClip)).toBe(
			"Short clip — inserted without Voice Lock",
		);
		expect(step(shortClip, { type: "expire" }).state).toBe(shortClip);
		expect(step(shortClip, { type: "edit" }).state).toEqual(IDLE_DICTATION);
		expect(step(shortClip, { type: "send" }).state).toEqual(IDLE_DICTATION);
		// Blank or non-degraded warning strings never override or leak.
		const blankWarning = step(transcribing, {
			type: "settle",
			outcome: "added-degraded",
			degradedWarning: "   ",
		}).state;
		expect(dictationWarningLine(blankWarning)).toBe(
			"Voice Lock couldn’t verify — inserted without filtering",
		);
		expect(dictationStatusLine(blankWarning)).toBe(
			"Voice Lock couldn’t verify — inserted without filtering",
		);
		// Even a directly constructed snapshot with a blank warning falls back.
		for (const blank of ["", "   \t\n  "]) {
			const direct: DictationSnapshot = {
				phase: "idle",
				outcome: "added-degraded",
				intent: "edit",
				degradedWarning: blank,
			};
			expect(dictationWarningLine(direct)).toBe(
				"Voice Lock couldn’t verify — inserted without filtering",
			);
			expect(dictationStatusLine(direct)).toBe(
				"Voice Lock couldn’t verify — inserted without filtering",
			);
		}
		// Fallback notice resolves from the active locale at call time.
		setLocaleSource(() => "fr");
		try {
			const unverified: DictationSnapshot = {
				phase: "idle",
				outcome: "added-degraded",
				intent: "edit",
			};
			expect(dictationWarningLine(unverified)).toBe(
				t("mobile.composer_input.voice.degraded_unverified"),
			);
			expect(dictationStatusLine(unverified)).toBe(
				t("mobile.composer_input.voice.degraded_unverified"),
			);
			expect(dictationWarningLine(unverified)).toContain("inséré sans");
		} finally {
			resetLocaleSource();
		}
		const nonDegraded = step(transcribing, {
			type: "settle",
			outcome: "added",
			degradedWarning: "should not attach",
		}).state;
		expect(dictationWarningLine(nonDegraded)).toBeNull();
		expect("degradedWarning" in nonDegraded).toBe(false);
		// M2: live degraded passthrough surfaces immediately while recording/paused/transcribing.
		for (const phase of ["recording", "paused", "transcribing"] as const) {
			expect(
				dictationWarningLine({
					phase,
					outcome: null,
					intent: "edit",
					degraded: true,
				}),
			).toBe("Voice Lock couldn’t verify — inserted without filtering");
			expect(
				dictationWarningLine({
					phase,
					outcome: null,
					intent: "edit",
					degraded: true,
					degradedWarning: "Short clip — inserted without Voice Lock",
				}),
			).toBe("Short clip — inserted without Voice Lock");
		}
		for (const state of [
			IDLE_DICTATION,
			starting,
			recording,
			transcribing,
			{ phase: "idle", outcome: "added", intent: "edit" } as DictationSnapshot,
			{
				phase: "idle",
				outcome: "added-filtered",
				intent: "edit",
			} as DictationSnapshot,
			{
				phase: "idle",
				outcome: "no-target-speech",
				intent: "edit",
			} as DictationSnapshot,
			{
				phase: "idle",
				outcome: "insufficient-audio",
				intent: "edit",
			} as DictationSnapshot,
		]) {
			expect(dictationWarningLine(state)).toBeNull();
		}
	});

	it("preserves degraded warning through pause/resume and settles to added-degraded on cancel or failure (M2)", () => {
		const liveDegraded = step(recording, {
			type: "session-metrics",
			chunksCompleted: 1,
			degraded: true,
		}).state;
		expect(liveDegraded.degraded).toBe(true);
		expect(dictationWarningLine(liveDegraded)).toBe(
			"Voice Lock couldn’t verify — inserted without filtering",
		);

		const pausedDegraded = step(liveDegraded, { type: "pause" }).state;
		expect(pausedDegraded.degraded).toBe(true);
		expect(dictationWarningLine(pausedDegraded)).toBe(
			"Voice Lock couldn’t verify — inserted without filtering",
		);

		// Cancelling after degraded text already landed settles to added-degraded.
		const cancelled = step(pausedDegraded, { type: "cancel" });
		expect(cancelled.effects).toEqual(["discard-recording"]);
		expect(cancelled.state).toEqual({
			phase: "idle",
			outcome: "added-degraded",
			intent: "edit",
		});
		expect(dictationWarningLine(cancelled.state)).toBe(
			"Voice Lock couldn’t verify — inserted without filtering",
		);

		// Settling with null (e.g. failure on /complete) also preserves added-degraded.
		const transcribingDegraded = step(liveDegraded, { type: "stop" }).state;
		const failedAfterDegraded = step(transcribingDegraded, {
			type: "settle",
			outcome: null,
		}).state;
		expect(failedAfterDegraded).toEqual({
			phase: "idle",
			outcome: "added-degraded",
			intent: "edit",
		});

		// Reason-specific live degradedWarning survives pause, cancel, and null-settle.
		const liveReason = step(recording, {
			type: "session-metrics",
			chunksCompleted: 1,
			degraded: true,
			degradedWarning: "Voice Lock isn’t ready — inserted without filtering",
		}).state;
		expect(dictationWarningLine(liveReason)).toBe(
			"Voice Lock isn’t ready — inserted without filtering",
		);
		const cancelledReason = step(step(liveReason, { type: "pause" }).state, {
			type: "cancel",
		}).state;
		expect(cancelledReason).toEqual({
			phase: "idle",
			outcome: "added-degraded",
			intent: "edit",
			degradedWarning: "Voice Lock isn’t ready — inserted without filtering",
		});
		const failedReason = step(step(liveReason, { type: "stop" }).state, {
			type: "settle",
			outcome: null,
		}).state;
		expect(failedReason).toEqual({
			phase: "idle",
			outcome: "added-degraded",
			intent: "edit",
			degradedWarning: "Voice Lock isn’t ready — inserted without filtering",
		});
	});
});

describe("send-now intent (↑ = ✓ then Send)", () => {
	it("starts every take as edit, and a plain stop stays edit", () => {
		expect(IDLE_DICTATION.intent).toBe("edit");
		expect(
			step(IDLE_DICTATION, { type: "press", sending: false }).state.intent,
		).toBe("edit");
		expect(step(recording, { type: "stop" }).state.intent).toBe("edit");
	});

	it("`stop {send: true}` transcribes with intent send", () => {
		const out = step(recording, { type: "stop", send: true });
		expect(out.state).toEqual({
			phase: "transcribing",
			outcome: null,
			intent: "send",
		});
		expect(out.effects).toEqual(["stop-and-transcribe"]);
	});

	it("`send-intent` upgrades a take that is recording or transcribing, and nothing else", () => {
		expect(step(transcribing, { type: "send-intent" }).state.intent).toBe(
			"send",
		);
		expect(step(recording, { type: "send-intent" }).state.intent).toBe("send");
		expect(step(recording, { type: "send-intent" }).effects).toEqual([]);
		for (const state of [IDLE_DICTATION, starting, ...RESTING])
			expect(step(state, { type: "send-intent" }).state).toBe(state);
	});

	it("every other transition resets the intent to edit", () => {
		const sending = { ...transcribing, intent: "send" as const };
		for (const event of [
			{ type: "settle", outcome: null },
			{ type: "settle", outcome: "empty" },
			{ type: "cancel" },
			{ type: "send" },
		] as const)
			expect(step(sending, event).state.intent, event.type).toBe("edit");
	});
});

describe("how long each resting line lives (nothing lingers)", () => {
	it("hides the landing lines and shows the problems", () => {
		for (const outcome of [
			"added",
			"added-filtered",
			"added-degraded",
		] as const)
			expect(OUTCOME_LINE[outcome].visible, outcome).toBe(false);
		for (const outcome of [
			"empty",
			"no-target-speech",
			"insufficient-audio",
			"discarded",
			"unavailable",
			"blocked",
			"mic-failed",
		] as const)
			expect(OUTCOME_LINE[outcome].visible, outcome).toBe(true);
	});

	it("gives information 5 s, things to fix 8 s, and the degraded banner no timer", () => {
		for (const outcome of [
			"empty",
			"no-target-speech",
			"insufficient-audio",
			"discarded",
		] as const)
			expect(OUTCOME_LINE[outcome].ttlMs, outcome).toBe(5000);
		for (const outcome of ["unavailable", "blocked", "mic-failed"] as const)
			expect(OUTCOME_LINE[outcome].ttlMs, outcome).toBe(8000);
		expect(OUTCOME_LINE["added-degraded"].ttlMs).toBeNull();
	});

	it("`expire` clears every outcome but the degraded banner, and never a live take", () => {
		for (const resting of RESTING) {
			const { state } = step(resting, { type: "expire" });
			if (resting.outcome === "added-degraded") expect(state).toBe(resting);
			else expect(state).toEqual(IDLE_DICTATION);
		}
		for (const live of [starting, recording, transcribing])
			expect(step(live, { type: "expire" }).state).toBe(live);
	});

	it("reports a line as visible only at rest", () => {
		expect(outcomeLineVisible({ ...IDLE_DICTATION, outcome: "empty" })).toBe(
			true,
		);
		expect(outcomeLineVisible({ ...IDLE_DICTATION, outcome: "added" })).toBe(
			false,
		);
		expect(outcomeLineVisible(recording)).toBe(false);
	});
});

describe("paused phase and live session metrics for long dictation", () => {
	const paused: DictationSnapshot = {
		phase: "paused",
		outcome: null,
		intent: "edit",
	};

	it("treats paused as a live phase", () => {
		expect(isLivePhase("idle")).toBe(false);
		expect(isLivePhase("starting")).toBe(true);
		expect(isLivePhase("recording")).toBe(true);
		expect(isLivePhase("paused")).toBe(true);
		expect(isLivePhase("transcribing")).toBe(true);
	});

	it("transitions cleanly between recording and paused, ignoring invalid pause/resume events", () => {
		const p = step(recording, { type: "pause" });
		expect(p).toEqual({ state: paused, effects: ["pause-recording"] });

		const r = step(paused, { type: "resume" });
		expect(r).toEqual({ state: recording, effects: ["resume-recording"] });

		// Invalid phases are no-ops.
		expect(step(IDLE_DICTATION, { type: "pause" }).effects).toEqual([]);
		expect(step(paused, { type: "pause" }).effects).toEqual([]);
		expect(step(recording, { type: "resume" }).effects).toEqual([]);
		expect(step(transcribing, { type: "resume" }).effects).toEqual([]);
	});

	it("accepts stop (edit or send), cancel, and send-override cleanly while paused", () => {
		expect(step(paused, { type: "stop" })).toEqual({
			state: { phase: "transcribing", outcome: null, intent: "edit" },
			effects: ["stop-and-transcribe"],
		});
		expect(step(paused, { type: "stop", send: true })).toEqual({
			state: { phase: "transcribing", outcome: null, intent: "send" },
			effects: ["stop-and-transcribe"],
		});
		expect(step(paused, { type: "cancel" })).toEqual({
			state: IDLE_DICTATION,
			effects: ["discard-recording"],
		});
		expect(step(paused, { type: "send" })).toEqual({
			state: { phase: "idle", outcome: "discarded", intent: "edit" },
			effects: ["discard-recording"],
		});
		expect(pressRoute({ phase: "paused", micSetup: true })).toBe("finish");
		expect(micLabel("paused")).toBe("Finish and transcribe");
		expect(MIC_HINT.paused).toBeTruthy();
	});

	it("tracks optional session metrics on live states and formats silence-saved feedback at >= 5s", () => {
		const updated = step(recording, {
			type: "session-metrics",
			silenceSkippedSecs: 14,
			chunksCompleted: 3,
		}).state;
		expect(updated.silenceSkippedSecs).toBe(14);
		expect(updated.chunksCompleted).toBe(3);

		// Preserved across pause/resume, dropped cleanly when returning to idle.
		// Live-region announcements (`dictationStatusLine`) stay strictly scoped
		// to discrete phase transitions and NEVER re-announce incremental
		// `silenceSkippedSecs` ticks while the mic is live (D6).
		const pausedWithMetrics = step(updated, { type: "pause" }).state;
		expect(pausedWithMetrics.silenceSkippedSecs).toBe(14);
		expect(dictationStatusLine(pausedWithMetrics)).toBe("Paused");
		expect(dictationStatusLine(updated)).toBe("Recording");
		expect(dictationStatusLine(paused)).toBe("Paused");
		expect(dictationSilenceSavedLine(4.9)).toBeNull();
		expect(dictationSilenceSavedLine(5)).toBe("0:05 silence skipped");
		expect(dictationSilenceSavedLine(65)).toBe("1:05 silence skipped");
		expect(MIC_HINT.paused).toBe("Finish and transcribe");

		// Settling to idle clears live metrics and keeps exact resting shape.
		const settled = step(step(updated, { type: "stop" }).state, {
			type: "settle",
			outcome: "added",
		}).state;
		expect(settled).toEqual({
			phase: "idle",
			outcome: "added",
			intent: "edit",
		});
	});
});
