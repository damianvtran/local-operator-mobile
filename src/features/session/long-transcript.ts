/**
 * Pure presentation logic for the Long Transcript Collapsible Card shown above
 * the composer input when a dictated draft exceeds
 * `LONG_TRANSCRIPT_COLLAPSE_CHARS` (2,000 chars).
 *
 * Kept React-free so unit tests verify the threshold, word count, preview
 * truncation, and non-dictated exclusion directly in Node.
 */

import {
	countTranscriptWords,
	isLongDictatedDraft,
	LONG_TRANSCRIPT_COLLAPSE_CHARS,
} from "@/stt/dictation";

/** Maximum visible characters in the single-line collapsed preview snippet. */
export const LONG_TRANSCRIPT_PREVIEW_CHARS = 110;

const WHITESPACE_RUN = /\s+/g;

export interface LongTranscriptSummary {
	/** Whether the collapsible summary card should appear above the input. */
	visible: boolean;
	/** Word count of the draft (0 when not visible). */
	wordCount: number;
	/** Character length of the draft. */
	charCount: number;
	/** Single-line collapsed preview snippet (empty when not visible). */
	preview: string;
}

export function longTranscriptPreview(
	draft: string,
	maxChars: number = LONG_TRANSCRIPT_PREVIEW_CHARS,
): string {
	const singleLine = draft.trim().replace(WHITESPACE_RUN, " ");
	if (singleLine.length <= maxChars) return singleLine;
	return `${singleLine.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function longTranscriptSummary(input: {
	draft: string;
	hasDictatedText: boolean;
}): LongTranscriptSummary {
	const visible = isLongDictatedDraft(input.draft, input.hasDictatedText);
	if (!visible) {
		return {
			visible: false,
			wordCount: 0,
			charCount: input.draft.length,
			preview: "",
		};
	}
	return {
		visible: true,
		wordCount: countTranscriptWords(input.draft),
		charCount: input.draft.length,
		preview: longTranscriptPreview(input.draft),
	};
}

export { LONG_TRANSCRIPT_COLLAPSE_CHARS };
