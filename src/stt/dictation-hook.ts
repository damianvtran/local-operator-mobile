/**
 * The web-target harness hook for the DICTATION STATES — the `lo-dictation` query
 * value a capture cell may set.
 *
 * Same convention as `lo-recorder`/`lo-relay`/`lo-notifications`
 * (`stt/recorder.ts`, `features/auth/connection-provider.tsx`,
 * `notifications/permission.ts`): a URL can steer the harness's PAGE and never the
 * installed app, and it says nothing the app can act on beyond what it draws.
 *
 * WHY IT EXISTS. `lo-recorder=supported` makes the mic APPEAR on a harness page,
 * but the web target cannot record (there is no native recorder, by design), so
 * every dictation state past `idle` — `starting`, `recording`, `transcribing` and
 * the three outcome lines — has no rendering a reviewer can look at. The design
 * round reviews web frames; a state that cannot be captured is a state that ships
 * unreviewed. So the page may FORCE one, and nothing else: the phase, its outcome
 * line, and a deterministic level history for the meter.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: it never touches the real state machine, the
 * microphone or the wire. A forced snapshot is what the composer RENDERS; the
 * machine underneath stays `idle`, so a capture cannot leave a recorder open, and
 * an installed app — where `location` is not a web page — reads `null`.
 *
 * No React, and no React Native beyond the ONE platform read the hook convention
 * uses (`recorder.ts`'s `Platform.OS !== "web"` guard). The synthetic level history
 * is deterministic (no randomness, no clock), so the same cell renders the same
 * bytes twice. Resting "inert in an installed build" on `location` being undefined
 * alone would be an implicit rule where its siblings state an explicit one
 * (agent review round 1).
 */

import { Platform } from "react-native";

import type {
	DictationOutcome,
	DictationPhase,
	DictationSnapshot,
} from "@/stt/dictation-machine";
import { LEVEL_BARS } from "@/stt/levels";

/** The values the hook accepts, and the state each one forces. */
const FORCED: Record<string, DictationSnapshot> = {
	starting: { phase: "starting", outcome: null, intent: "edit" },
	recording: { phase: "recording", outcome: null, intent: "edit" },
	"recording-chunked": {
		phase: "recording",
		outcome: null,
		intent: "edit",
		chunksCompleted: 2,
		silenceSkippedSecs: 18,
	},
	"recording-chunked-hour": {
		phase: "recording",
		outcome: null,
		intent: "edit",
		chunksCompleted: 120,
		silenceSkippedSecs: 84,
	},
	"recording-degraded": {
		phase: "recording",
		outcome: null,
		intent: "edit",
		chunksCompleted: 1,
		degraded: true,
	},
	paused: { phase: "paused", outcome: null, intent: "edit" },
	"paused-silence": {
		phase: "paused",
		outcome: null,
		intent: "edit",
		chunksCompleted: 4,
		silenceSkippedSecs: 18,
	},
	transcribing: { phase: "transcribing", outcome: null, intent: "edit" },
	added: { phase: "idle", outcome: "added", intent: "edit" },
	"added-filtered": {
		phase: "idle",
		outcome: "added-filtered",
		intent: "edit",
	},
	"added-degraded": {
		phase: "idle",
		outcome: "added-degraded",
		intent: "edit",
	},
	empty: { phase: "idle", outcome: "empty", intent: "edit" },
	"no-target-speech": {
		phase: "idle",
		outcome: "no-target-speech",
		intent: "edit",
	},
	"insufficient-audio": {
		phase: "idle",
		outcome: "insufficient-audio",
		intent: "edit",
	},
	discarded: { phase: "idle", outcome: "discarded", intent: "edit" },
	unavailable: { phase: "idle", outcome: "unavailable", intent: "edit" },
};

const CHUNKED_HOOK_STATES = new Set([
	"recording-chunked",
	"recording-chunked-hour",
	"recording-degraded",
	"paused",
	"paused-silence",
]);

const DEFAULT_HOOK_SECONDS: Record<string, number> = {
	"recording-chunked": 142,
	"recording-chunked-hour": 3734,
	"recording-degraded": 75,
	"paused-silence": 642,
};

const NON_NEGATIVE_INT = /^\d+$/;

/**
 * The state a `lo-dictation` value names, or `null` for an absent/unknown value.
 *
 * An unknown value is `null` rather than an error: this is a viewer, and a page
 * asking to see a state that does not exist should render the ordinary composer
 * rather than crash the capture.
 */
export function dictationFromHook(
	value: string | null | undefined,
): DictationSnapshot | null {
	if (value === null || value === undefined) return null;
	return FORCED[value] ?? null;
}

/** Whether a `lo-dictation` hook value forces session-backed chunked controls. */
export function dictationChunkedFromHook(
	value: string | null | undefined,
): boolean {
	return (
		value !== null && value !== undefined && CHUNKED_HOOK_STATES.has(value)
	);
}

/** Deterministic elapsed seconds for a forced capture state (or explicit
 *  `lo-dictation-seconds=<int>` override so 3-bucket clocks like `1:02:14` can
 *  be captured directly in web frames). */
export function dictationSecondsFromHook(
	value: string | null | undefined,
	secondsOverride?: string | null,
): number | null {
	if (secondsOverride !== null && secondsOverride !== undefined) {
		const trimmed = secondsOverride.trim();
		if (NON_NEGATIVE_INT.test(trimmed)) {
			const parsed = Number.parseInt(trimmed, 10);
			if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
		}
	}
	if (value === null || value === undefined) return null;
	return DEFAULT_HOOK_SECONDS[value] ?? null;
}

/** The `lo-dictation` value this page carries, or `null` when it is not a web page. */
const hookValue = (): string | null => {
	if (Platform.OS !== "web" || typeof location === "undefined") return null;
	return new URLSearchParams(location.search).get("lo-dictation");
};

const hookSecondsValue = (): string | null => {
	if (Platform.OS !== "web" || typeof location === "undefined") return null;
	return new URLSearchParams(location.search).get("lo-dictation-seconds");
};

/** The state this page forces, or `null` when it forces none. */
export const forcedDictation = (): DictationSnapshot | null =>
	dictationFromHook(hookValue());

/** Whether the forced capture state enables chunked Pause/Resume controls. */
export const forcedDictationChunked = (): boolean =>
	dictationChunkedFromHook(hookValue());

/** Forced elapsed seconds for web captures, or `null` when live timer governs. */
export const forcedDictationSeconds = (): number | null =>
	dictationSecondsFromHook(hookValue(), hookSecondsValue());

/**
 * A deterministic level history for the meter, so a `recording` frame shows PEAKS
 * rather than a flat row.
 *
 * Deliberately synthetic and shaped like speech (a swell and a decay rather than a
 * sawtooth) so the frame reads as a meter at work; it is a viewer, and the real
 * levels come from the recorder's own metering on a device.
 */
export function forcedLevels(bars: number = LEVEL_BARS): number[] {
	return Array.from({ length: bars }, (_, index) => {
		const phase = (index / bars) * Math.PI * 2;
		return Math.max(0.08, 0.55 + 0.42 * Math.sin(phase * 1.5));
	});
}

export type { DictationOutcome, DictationPhase };
