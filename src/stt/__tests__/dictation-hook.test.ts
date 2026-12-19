import { describe, expect, it } from "vitest";

import {
	dictationChunkedFromHook,
	dictationFromHook,
	dictationSecondsFromHook,
	forcedLevels,
} from "@/stt/dictation-hook";
import { LEVEL_BARS } from "@/stt/levels";

describe("the lo-dictation capture hook", () => {
	it("names the state each accepted value forces", () => {
		expect(dictationFromHook("starting")).toEqual({
			phase: "starting",
			outcome: null,
			intent: "edit",
		});
		expect(dictationFromHook("recording")).toEqual({
			phase: "recording",
			outcome: null,
			intent: "edit",
		});
		expect(dictationFromHook("recording-chunked")).toEqual({
			phase: "recording",
			outcome: null,
			intent: "edit",
			chunksCompleted: 2,
			silenceSkippedSecs: 18,
		});
		expect(dictationFromHook("recording-chunked-hour")).toEqual({
			phase: "recording",
			outcome: null,
			intent: "edit",
			chunksCompleted: 120,
			silenceSkippedSecs: 84,
		});
		expect(dictationFromHook("recording-degraded")).toEqual({
			phase: "recording",
			outcome: null,
			intent: "edit",
			chunksCompleted: 1,
			degraded: true,
		});
		expect(dictationFromHook("paused")).toEqual({
			phase: "paused",
			outcome: null,
			intent: "edit",
		});
		expect(dictationFromHook("paused-silence")).toEqual({
			phase: "paused",
			outcome: null,
			intent: "edit",
			chunksCompleted: 4,
			silenceSkippedSecs: 18,
		});
		expect(dictationChunkedFromHook("recording")).toBe(false);
		expect(dictationChunkedFromHook("recording-chunked")).toBe(true);
		expect(dictationChunkedFromHook("recording-chunked-hour")).toBe(true);
		expect(dictationChunkedFromHook("paused")).toBe(true);
		expect(dictationChunkedFromHook("paused-silence")).toBe(true);
		expect(dictationSecondsFromHook("recording")).toBeNull();
		expect(dictationSecondsFromHook("recording-chunked")).toBe(142);
		expect(dictationSecondsFromHook("recording-chunked-hour")).toBe(3734);
		expect(dictationSecondsFromHook("recording", "3665")).toBe(3665);
		expect(dictationSecondsFromHook("recording", "-5")).toBeNull();
		expect(dictationFromHook("transcribing")).toEqual({
			phase: "transcribing",
			outcome: null,
			intent: "edit",
		});
		// The three outcome lines are a RESTING machine with something to say —
		// forcing them as their own phase would render a state the machine has.
		expect(dictationFromHook("added")).toEqual({
			phase: "idle",
			outcome: "added",
			intent: "edit",
		});
		expect(dictationFromHook("empty")).toEqual({
			phase: "idle",
			outcome: "empty",
			intent: "edit",
		});
		expect(dictationFromHook("discarded")).toEqual({
			phase: "idle",
			outcome: "discarded",
			intent: "edit",
		});
		expect(dictationFromHook("added-filtered")).toEqual({
			phase: "idle",
			outcome: "added-filtered",
			intent: "edit",
		});
		expect(dictationFromHook("added-degraded")).toEqual({
			phase: "idle",
			outcome: "added-degraded",
			intent: "edit",
		});
		expect(dictationFromHook("no-target-speech")).toEqual({
			phase: "idle",
			outcome: "no-target-speech",
			intent: "edit",
		});
		expect(dictationFromHook("insufficient-audio")).toEqual({
			phase: "idle",
			outcome: "insufficient-audio",
			intent: "edit",
		});
	});

	it("forces nothing for an absent or unknown value", () => {
		// A viewer, not a parser: a page asking for a state that does not exist
		// renders the ordinary composer rather than failing the capture.
		expect(dictationFromHook(null)).toBeNull();
		expect(dictationFromHook(undefined)).toBeNull();
		expect(dictationFromHook("")).toBeNull();
		expect(dictationFromHook("nonsense")).toBeNull();
	});
});

describe("the synthetic meter history", () => {
	it("fills exactly the meter's bar count, all within [0, 1]", () => {
		const levels = forcedLevels();
		expect(levels).toHaveLength(LEVEL_BARS);
		for (const level of levels) {
			expect(level).toBeGreaterThanOrEqual(0);
			expect(level).toBeLessThanOrEqual(1);
		}
	});

	it("is deterministic, so the same cell renders the same bytes twice", () => {
		expect(forcedLevels()).toEqual(forcedLevels());
	});
});
