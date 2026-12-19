import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
	LONG_TRANSCRIPT_COLLAPSE_CHARS,
	LONG_TRANSCRIPT_PREVIEW_CHARS,
	longTranscriptPreview,
	longTranscriptSummary,
} from "@/features/session/long-transcript";

const COMPOSER = readFileSync(
	new URL("./components/composer.tsx", import.meta.url),
	"utf8",
);
const SESSION_SCREEN = readFileSync(
	new URL("../../../app/(app)/session/[id].tsx", import.meta.url),
	"utf8",
);

describe("longTranscriptSummary (Long Transcript Collapsible Card)", () => {
	it("stays hidden at or below 2,000 characters, or when the draft has no dictated text", () => {
		const exactLimit = "word ".repeat(400); // 2,000 chars exactly
		expect(exactLimit.length).toBe(LONG_TRANSCRIPT_COLLAPSE_CHARS);

		expect(
			longTranscriptSummary({ draft: exactLimit, hasDictatedText: true }),
		).toEqual({
			visible: false,
			wordCount: 0,
			charCount: LONG_TRANSCRIPT_COLLAPSE_CHARS,
			preview: "",
		});

		const longTyped = "word ".repeat(500); // 2,500 chars, typed/pasted only
		expect(
			longTranscriptSummary({ draft: longTyped, hasDictatedText: false })
				.visible,
		).toBe(false);
	});

	it("shows word count and single-line preview when a dictated draft exceeds 2,000 chars", () => {
		const sentence = "Quarterly engineering roadmap review notes for Q4. ";
		const meetingDraft = sentence.repeat(60); // > 3,000 chars
		expect(meetingDraft.length).toBeGreaterThan(LONG_TRANSCRIPT_COLLAPSE_CHARS);

		const summary = longTranscriptSummary({
			draft: meetingDraft,
			hasDictatedText: true,
		});
		expect(summary.visible).toBe(true);
		expect(summary.wordCount).toBe(420); // 7 words x 60
		expect(summary.charCount).toBe(meetingDraft.length);
		expect(summary.preview.length).toBeLessThanOrEqual(
			LONG_TRANSCRIPT_PREVIEW_CHARS,
		);
		expect(summary.preview.endsWith("…")).toBe(true);
		expect(summary.preview).not.toContain("\n");
	});

	it("reports accurate multi-word counts for long CJK transcripts without spaces (D9)", () => {
		const cjkDraft = "今天我们开会讨论季度产品路线图和工程排期安排。".repeat(
			100,
		);
		expect(cjkDraft.length).toBeGreaterThan(LONG_TRANSCRIPT_COLLAPSE_CHARS);
		const summary = longTranscriptSummary({
			draft: cjkDraft,
			hasDictatedText: true,
		});
		expect(summary.visible).toBe(true);
		expect(summary.wordCount).toBeGreaterThan(500);
	});

	it("collapses newlines and repeated whitespace cleanly in preview snippets", () => {
		expect(longTranscriptPreview("  first line\n\nsecond\t\tline  ", 80)).toBe(
			"first line second line",
		);
		expect(longTranscriptPreview("a".repeat(200), 20)).toBe(
			`${"a".repeat(19)}…`,
		);
	});

	it("wires collapsible card, Pause/Resume a11y/layout, 3-bucket clock, and silence-saved co-location into composer.tsx (D1–D6, D10, M3, m3)", () => {
		expect(COMPOSER).toContain("longTranscriptSummary({");
		expect(COMPOSER).toContain("SURFACE.composerLongTranscriptCard");
		expect(COMPOSER).toContain("CONTROL.composerLongTranscriptToggle");
		expect(COMPOSER).toContain(
			"mobile.composer_input.voice.long_transcript_summary",
		);
		expect(COMPOSER).toContain(
			"mobile.composer_input.voice.long_transcript_expand",
		);
		expect(COMPOSER).toContain(
			"mobile.composer_input.voice.long_transcript_collapse",
		);
		expect(COMPOSER).toContain("CONTROL.composerDictationPause");
		expect(COMPOSER).toContain("CONTROL.composerDictationResume");
		expect(COMPOSER).toContain("SURFACE.composerDictationSilenceSaved");

		// D1: 3-bucket clock (<600s: 34, 600..3599s: 40, >=3600s: 54) + tabular-nums.
		expect(COMPOSER).toContain(
			"voice.seconds >= 3600 ? 54 : voice.seconds >= 600 ? 40 : 34",
		);
		expect(COMPOSER).toContain('fontVariant: ["tabular-nums"]');

		// D2 / M3: dictationPauseResume is NEVER rendered inside an `accessible` View.
		const middleBlock = COMPOSER.slice(
			COMPOSER.indexOf("const dictationMiddle ="),
			COMPOSER.indexOf("const transcriptCollapsed ="),
		);
		const stackedBranch = middleBlock.slice(0, middleBlock.indexOf(") : ("));
		expect(stackedBranch).toContain("{dictationPauseResume}");
		expect(stackedBranch).not.toContain("accessible");

		// D3: paused uses text-ink-muted (not text-danger), no duplicate Paused in dictationControls,
		// and dictationDiscard leads before dictationPauseResume/dictationFinish.
		const statusBlock = COMPOSER.slice(
			COMPOSER.indexOf("const dictationStatus ="),
			COMPOSER.indexOf("const dictationStatusHidden ="),
		);
		expect(statusBlock).toContain(
			'rowIsLive(voice.phase) && voice.phase !== "paused"',
		);
		const controlsBlock = COMPOSER.slice(
			COMPOSER.indexOf("const dictationControls ="),
			COMPOSER.indexOf("const [receiptHeight"),
		);
		expect(controlsBlock).not.toContain("mobile.composer_input.voice.paused");
		expect(controlsBlock.indexOf("{dictationDiscard}")).toBeLessThan(
			controlsBlock.indexOf("{dictationPauseResume}"),
		);

		// D4 / D5 / D10 / m3: outer field row collapses to minHeight 0, blur on collapse,
		// `!focused` prevents auto-collapse while editing, whole-card Pressable,
		// bg-surface + border-hairline, px-2 (no off-scale px-1.5), flex-wrap header,
		// and session screen forwards composer.hasDictatedText.
		expect(COMPOSER).toContain(
			"minHeight: transcriptCollapsed\n\t\t\t\t\t\t? 0",
		);
		expect(COMPOSER).toContain("!focused &&");
		expect(COMPOSER).toContain("inputRef.current?.blur()");
		const cardBlock = COMPOSER.slice(
			COMPOSER.indexOf("{longTranscript.visible && presentation.expanded ? ("),
			COMPOSER.indexOf("{notice !== null ? ("),
		);
		expect(cardBlock).toContain("bg-surface");
		expect(cardBlock).toContain("border-hairline");
		expect(cardBlock).not.toContain("bg-sunken");
		expect(cardBlock).not.toContain("px-1.5");
		expect(cardBlock).toContain("px-2");
		expect(cardBlock).toContain("flex-wrap");
		expect(cardBlock).toContain("minWidth: TOUCH_FLOOR");
		// D6: silence-saved feedback is co-located inside dictationLiveStrip/dictationRow,
		// never detached in extras between dictationWarning and longTranscriptCard.
		const extrasBetweenWarningAndCard = COMPOSER.slice(
			COMPOSER.indexOf("SURFACE.composerDictationWarning"),
			COMPOSER.indexOf("{longTranscript.visible && presentation.expanded ? ("),
		);
		expect(extrasBetweenWarningAndCard).not.toContain(
			"SURFACE.composerDictationSilenceSaved",
		);
		expect(SESSION_SCREEN).toContain(
			"hasDictatedText={composer.hasDictatedText}",
		);
	});
});
