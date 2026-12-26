import { afterEach, describe, expect, it } from "vitest";

import {
	summaryFromToolArgs,
	taskSummaryParts,
} from "@/features/session/projection";
import {
	paneMetadataRuns,
	rosterSubtitleRuns,
	SEGMENT_SEPARATOR,
	separatedSegmentRuns,
	TASK_LABEL_MIN_WIDTH,
	taskSummaryRuns,
} from "@/features/session/summary-segments";
import { resetLocaleSource, setLocaleSource } from "@/i18n";

const segmentsOf = (runs: ReturnType<typeof separatedSegmentRuns>) =>
	runs.filter((r) => r.kind === "segment");
const separatorsOf = (runs: ReturnType<typeof separatedSegmentRuns>) =>
	runs.filter((r) => r.kind === "separator");

describe("separatedSegmentRuns", () => {
	it("emits separators only between non-empty parts — never leading, trailing or doubled", () => {
		const runs = separatedSegmentRuns([
			{ key: "role", text: "Coder", dir: "auto", shrink: false },
			{ key: "effort", text: "", dir: "ltr", shrink: false },
			{
				key: "model",
				text: "anthropic/claude-opus-5",
				dir: "ltr",
				shrink: true,
			},
		]);
		expect(segmentsOf(runs).map((s) => s.text)).toEqual([
			"Coder",
			"anthropic/claude-opus-5",
		]);
		expect(separatorsOf(runs).map((s) => s.text)).toEqual([" · "]);
		expect(
			runs.every((r) => r.text !== SEGMENT_SEPARATOR || r.kind === "separator"),
		).toBe(true);

		const allEmpty = separatedSegmentRuns([
			{ key: "role", text: "", dir: "auto", shrink: true },
		]);
		expect(allEmpty).toEqual([]);
	});

	it("gives every run a unique non-index key", () => {
		const runs = separatedSegmentRuns([
			{ key: "role", text: "R", dir: "auto", shrink: true },
			{ key: "effort", text: "high", dir: "ltr", shrink: false },
			{ key: "model", text: "m", dir: "ltr", shrink: true },
		]);
		const keys = runs.map((r) => r.key);
		expect(new Set(keys).size).toBe(runs.length);
	});
});

describe("paneMetadataRuns (D1)", () => {
	it("keeps role, effort and model in three separate runs with LTR effort/model and non-shrinking effort", () => {
		const runs = paneMetadataRuns({
			roleLabel: "مصمم TUI",
			effort: "high",
			modelLabel: "anthropic/claude-opus-5",
		});
		const segs = segmentsOf(runs);
		expect(segs.map((s) => s.text)).toEqual([
			"مصمم TUI",
			"high",
			"anthropic/claude-opus-5",
		]);
		// Never one joined string literal inside a single segment node.
		expect(segs.some((s) => s.text.includes(" · "))).toBe(false);
		expect(segs.map((s) => s.dir)).toEqual(["auto", "ltr", "ltr"]);
		expect(segs.map((s) => s.shrink)).toEqual([false, false, true]);
		expect(separatorsOf(runs)).toHaveLength(2);
	});

	it("omits missing effort or model cleanly and lets role yield when no model follows", () => {
		const noEffort = segmentsOf(
			paneMetadataRuns({
				roleLabel: "مراجع الشيفرة",
				effort: "",
				modelLabel: "m",
			}),
		);
		expect(noEffort.map((s) => s.text)).toEqual(["مراجع الشيفرة", "m"]);

		const noModelRuns = paneMetadataRuns({
			roleLabel: "مراجع الشيفرة",
			effort: "high",
			modelLabel: "",
		});
		const noModel = segmentsOf(noModelRuns);
		expect(noModel.map((s) => s.shrink)).toEqual([true, false]);
		expect(separatorsOf(noModelRuns)).toHaveLength(1);
	});
});

describe("rosterSubtitleRuns (D2/D3)", () => {
	it("separates role and effort and never dangles a separator on empty effort", () => {
		const withEffort = rosterSubtitleRuns({
			roleLabel: "مصمم TUI",
			effort: "high",
		});
		expect(
			segmentsOf(withEffort).map((s) => [s.text, s.dir, s.shrink]),
		).toEqual([
			["مصمم TUI", "auto", true],
			["high", "ltr", false],
		]);
		const noEffort = rosterSubtitleRuns({
			roleLabel: "my-custom-bot",
			effort: "",
		});
		expect(segmentsOf(noEffort).map((s) => s.text)).toEqual(["my-custom-bot"]);
		expect(separatorsOf(noEffort)).toEqual([]);
	});
});

describe("taskSummaryRuns (D4)", () => {
	it("separates localized role and natural-direction label with shared narrow-slot shrink", () => {
		const runs = taskSummaryRuns({
			role: "متن ریویور",
			label: "Audit billing copy",
		});
		const segs = segmentsOf(runs);
		expect(segs.map((s) => s.text)).toEqual([
			"متن ریویور",
			"Audit billing copy",
		]);
		expect(segs[1]).toMatchObject({
			dir: "auto",
			shrink: true,
			shrinkWeight: 2,
			minWidth: TASK_LABEL_MIN_WIDTH,
		});
		// Role also yields (`shrink: true`) on narrow slots so it never crowds the
		// separator or label out of the summary clip.
		expect(segs[0]).toMatchObject({ shrink: true, dir: "auto" });
		expect(segs[0]?.minWidth).toBeUndefined();
		expect(separatorsOf(runs)).toHaveLength(1);
	});

	it.each(["ar", "ur"])(
		"gives Arabic task labels dir=auto (not ltr) and keeps label text intact in %s",
		(lang) => {
			try {
				setLocaleSource(() => lang);
				const parts = taskSummaryParts("task", {
					agent: "ux-reviewer",
					label: "مراجعة تجربة المستخدم",
				});
				expect(parts).not.toBeNull();
				if (!parts) return;
				expect(parts.label).toBe("مراجعة تجربة المستخدم");
				const runs = taskSummaryRuns(parts);
				const labelSeg = segmentsOf(runs).find((s) => s.key === "label");
				expect(labelSeg).toBeDefined();
				expect(labelSeg?.dir).toBe("auto");
				expect(labelSeg?.dir).not.toBe("ltr");
				expect(labelSeg?.shrink).toBe(true);
				expect(segmentsOf(runs)).toHaveLength(2);
				expect(separatorsOf(runs)).toHaveLength(1);
			} finally {
				resetLocaleSource();
			}
		},
	);

	it("keeps taskSummaryParts label strings and summaryFromToolArgs plain strings unchanged", () => {
		const args = { agent: "copy-reviewer", label: "Audit billing copy" };
		const parts = taskSummaryParts("task", args);
		expect(parts?.label).toBe("Audit billing copy");
		expect(summaryFromToolArgs("task", args)).toBe(
			`${parts?.role} · Audit billing copy`,
		);
		const arabic = { agent: "ux-reviewer", label: "مراجعة تجربة المستخدم" };
		expect(summaryFromToolArgs("task", arabic)).toContain(
			" · مراجعة تجربة المستخدم",
		);
		expect(
			taskSummaryRuns({ role: "r", label: "Audit billing copy" })[2],
		).toMatchObject({
			key: "label",
			dir: "auto",
		});
	});

	it("keeps paneMetadataRuns and rosterSubtitleRuns shrink/minWidth defaults unchanged", () => {
		const pane = segmentsOf(
			paneMetadataRuns({
				roleLabel: "مصمم TUI",
				effort: "high",
				modelLabel: "anthropic/claude-opus-5",
			}),
		);
		expect(pane.map((s) => s.shrink)).toEqual([false, false, true]);
		expect(pane.every((s) => s.minWidth === undefined)).toBe(true);
		const roster = segmentsOf(
			rosterSubtitleRuns({ roleLabel: "مصمم TUI", effort: "high" }),
		);
		expect(roster.map((s) => s.shrink)).toEqual([true, false]);
		expect(roster.every((s) => s.minWidth === undefined)).toBe(true);
	});

	afterEach(() => {
		resetLocaleSource();
	});

	it("never splits a custom task label that itself contains ' · '", () => {
		const runs = taskSummaryRuns({
			role: "مراجع الشيفرة",
			label: "Audit A · part B",
		});
		expect(segmentsOf(runs).map((s) => s.text)).toEqual([
			"مراجع الشيفرة",
			"Audit A · part B",
		]);
		expect(separatorsOf(runs)).toHaveLength(1);
	});

	it("renders a deduped role alone with no separator", () => {
		const runs = taskSummaryRuns({ role: "مراجع الشيفرة", label: "" });
		expect(segmentsOf(runs).map((s) => s.text)).toEqual(["مراجع الشيفرة"]);
		expect(separatorsOf(runs)).toEqual([]);
	});
});
