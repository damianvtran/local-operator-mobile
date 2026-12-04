import type { TranscriptEntry } from "@/contracts";
import {
	isBlankAssistantEntry,
	transcriptTurns,
} from "@/features/session/turn-condensing";

/**
 * Whether the NEWEST turn already paints a row of its own that carries "the turn
 * is live": a tool call (it is, or is about to be, the condensed tool-group bar
 * with its shimmer and clock), the model's reasoning, or streamed answer text.
 *
 * The startup transcript adds its own live bar (`LiveTurnBar`) ONLY when this is
 * false. That is the whole invariant: one live indicator per turn, never a bar
 * beside the row that already says the same thing (the duplicate the operator
 * reported was a spinner row under a real `Thinking 18s ›` bar).
 *
 * Rows that do NOT carry liveness: the opening user row itself, notices
 * (a session warning is not "the model is working"), compaction, steers and the
 * ask receipts, and a blank assistant placeholder (`isBlankAssistantEntry` — the
 * relay appends one per tool batch and the list paints it as a zero-size box).
 */
const NON_CARRIER_KINDS: ReadonlySet<TranscriptEntry["kind"]> = new Set([
	"user",
	"notice",
	"compaction",
	"steer",
	"ask_response",
	"ask_timeout",
]);

export const newestTurnCarriesLiveness = (
	entries: readonly TranscriptEntry[],
): boolean => {
	const turns = transcriptTurns(entries);
	const newest = turns[turns.length - 1];
	if (newest === undefined) return false;
	for (let at = newest.start; at <= newest.end; at += 1) {
		const entry = entries[at];
		if (entry === undefined) continue;
		if (NON_CARRIER_KINDS.has(entry.kind)) continue;
		if (isBlankAssistantEntry(entry)) continue;
		return true;
	}
	return false;
};
