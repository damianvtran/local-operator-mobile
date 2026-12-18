import { describe, expect, it } from "vitest";
import { MAX_RECORDING_MS } from "@/stt/dictation";
import {
	DICTATION_OUTCOME_COPY,
	type DictationEvent,
	type DictationSnapshot,
	dictationStatusLine,
	dictationWarningLine,
	HELD_TAKE_TTL_MS,
	IDLE_DICTATION,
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
	held: false,
};
const transcribing: DictationSnapshot = {
	phase: "transcribing",
	outcome: null,
	intent: "edit",
	held: false,
};
const starting: DictationSnapshot = {
	phase: "starting",
	outcome: null,
	intent: "edit",
	held: false,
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
		).toEqual({ phase: "idle", outcome: "added", intent: "edit", held: false });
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
			held: false,
		});
		expect(effects).toEqual(["discard-recording"]);
	});

	it("aborts a transcription already on the wire", () => {
		const { state, effects } = step(transcribing, { type: "send" });
		expect(state).toEqual({
			phase: "idle",
			outcome: "discarded",
			intent: "edit",
			held: false,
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
			dictationStatusLine({
				phase: "idle",
				outcome: "added",
				intent: "edit",
				held: false,
			}),
		).toBe(DICTATION_OUTCOME_COPY.added);
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "empty",
				intent: "edit",
				held: false,
			}),
		).toBe(DICTATION_OUTCOME_COPY.empty);
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "discarded",
				intent: "edit",
				held: false,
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
			held: false,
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
			held: false,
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
			held: false,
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
			held: false,
		});
		expect(dictationStatusLine(state)).toBe(
			"Couldn’t start recording. Check your microphone and try again.",
		);
	});

	it("clears on the retry press and is not mistaken for the set-up line", () => {
		const failed = step(starting, { type: "mic-refused", blocked: true }).state;
		expect(step(failed, { type: "available" }).state).toBe(failed);
		expect(step(failed, { type: "press", sending: false })).toEqual({
			state: { phase: "starting", outcome: null, intent: "edit", held: false },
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
).map((outcome) => ({
	phase: "idle",
	outcome,
	intent: "edit",
	held: false,
}));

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
				held: false,
			}),
		).toBe("Only background speech detected");
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "insufficient-audio",
				intent: "edit",
				held: false,
			}),
		).toBe("Speech too short to verify voice");
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "added-filtered",
				intent: "edit",
				held: false,
			}),
		).toBe("Transcript added · Ignored background speech");
		expect(
			dictationStatusLine({
				phase: "idle",
				outcome: "added-degraded",
				intent: "edit",
				held: false,
			}),
		).toBe("Voice Lock unavailable — unfiltered dictation");
	});

	it("surfaces dictationWarningLine ONLY on idle added-degraded", () => {
		expect(
			dictationWarningLine({
				phase: "idle",
				outcome: "added-degraded",
				intent: "edit",
				held: false,
			}),
		).toBe("Voice Lock unavailable — unfiltered dictation");
		for (const state of [
			IDLE_DICTATION,
			starting,
			recording,
			transcribing,
			{
				phase: "idle",
				outcome: "added",
				intent: "edit",
				held: false,
			} as DictationSnapshot,
			{
				phase: "idle",
				outcome: "added-filtered",
				intent: "edit",
				held: false,
			} as DictationSnapshot,
			{
				phase: "idle",
				outcome: "no-target-speech",
				intent: "edit",
				held: false,
			} as DictationSnapshot,
			{
				phase: "idle",
				outcome: "insufficient-audio",
				intent: "edit",
				held: false,
			} as DictationSnapshot,
		]) {
			expect(dictationWarningLine(state)).toBeNull();
		}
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
			held: false,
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

/* ---- Retry from the held take (RFC `docs/design/mobile-stt.md` §1, narrowed) ---- */

/** The machine as a failed, retryable take leaves it. */
const held: DictationSnapshot = {
	phase: "idle",
	outcome: null,
	intent: "edit",
	held: true,
};
const retrying: DictationSnapshot = { ...held, phase: "transcribing" };

describe("a failed take is held for a retry", () => {
	it("holds only when the settle says the failure is retryable", () => {
		expect(
			step(transcribing, { type: "settle", outcome: null, hold: true }).state,
		).toEqual(held);
		expect(step(transcribing, { type: "settle", outcome: null }).state).toEqual(
			{
				...held,
				held: false,
			},
		);
		expect(
			step(transcribing, { type: "settle", outcome: "added" }).state.held,
		).toBe(false);
	});

	it("keeps the HELD_TAKE_TTL_MS at the longest take the app can record", () => {
		expect(HELD_TAKE_TTL_MS).toBe(MAX_RECORDING_MS);
	});

	it("retry re-sends from memory: transcribing again, intent edit, one effect, no mic", () => {
		const out = step({ ...held, intent: "send" }, { type: "retry" });
		expect(out.state).toEqual(retrying);
		expect(out.state.intent).toBe("edit");
		expect(out.effects).toEqual(["retry-transcribe"]);
		expect(out.effects).not.toContain("open-mic");
		expect(out.effects).not.toContain("stop-and-transcribe");
	});

	it("retry is ignored with nothing held, and while anything is live", () => {
		for (const state of [
			IDLE_DICTATION,
			starting,
			recording,
			transcribing,
			retrying,
		]) {
			const out = step(state, { type: "retry" });
			expect(out.state).toBe(state);
			expect(out.effects).toEqual([]);
		}
	});

	it("a retry that fails again holds again (no release), and its settle clears when not retryable", () => {
		const again = step(retrying, { type: "settle", outcome: null, hold: true });
		expect(again.state).toEqual(held);
		expect(again.effects).toEqual([]);
		const refused = step(retrying, { type: "settle", outcome: null });
		expect(refused.state.held).toBe(false);
		expect(refused.effects).toEqual(["release-take"]);
	});
});

describe("every end of a hold releases the take", () => {
	const releases = (state: DictationSnapshot, event: DictationEvent) => {
		const out = step(state, event);
		expect(out.state.held).toBe(false);
		expect(out.effects).toContain("release-take");
		return out;
	};

	it("success of the retry", () => {
		releases(retrying, { type: "settle", outcome: "added" });
		releases(retrying, { type: "settle", outcome: "empty" });
		releases(retrying, { type: "settle", outcome: "no-target-speech" });
	});
	it("an explicit cancel, at rest and during the retry (which also aborts)", () => {
		expect(releases(held, { type: "cancel" }).effects).toEqual([
			"release-take",
		]);
		expect(releases(retrying, { type: "cancel" }).effects).toEqual([
			"abort-request",
			"release-take",
		]);
	});
	it("a send, at rest and during the retry", () => {
		releases(held, { type: "send" });
		expect(releases(retrying, { type: "send" }).effects).toEqual([
			"abort-request",
			"release-take",
		]);
	});
	it("a new take (press) — so only one take is ever held", () => {
		const out = releases(held, { type: "press", sending: false });
		expect(out.state.phase).toBe("starting");
		expect(out.effects).toEqual(["open-mic", "release-take"]);
	});
	it("the reader dismissing the line", () => {
		releases(held, { type: "release" });
	});
	it("the TTL", () => {
		releases(held, { type: "hold-expired" });
	});
	it("the set-up press (`unavailable`)", () => {
		releases(held, { type: "unavailable" });
	});

	it("neither a dismissal nor the TTL touches a retry on the wire", () => {
		for (const type of ["release", "hold-expired"] as const) {
			const out = step(retrying, { type });
			expect(out.state).toBe(retrying);
			expect(out.effects).toEqual([]);
		}
	});

	it("typing and the outcome timer leave the hold alone", () => {
		const typed = step(held, { type: "edit" });
		expect(typed.state).toEqual(held);
		expect(typed.effects).toEqual([]);
		expect(step(held, { type: "expire" }).state).toBe(held);
		expect(step(held, { type: "available" }).state).toBe(held);
	});

	it("no effect list releases a take that was not held", () => {
		for (const event of [
			{ type: "cancel" },
			{ type: "send" },
			{ type: "press", sending: false },
		] as const)
			expect(step(IDLE_DICTATION, event).effects).not.toContain("release-take");
	});
});
