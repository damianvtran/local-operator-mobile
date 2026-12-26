/**
 * Atomic segment runs for composed one-line labels (subagent metadata, roster
 * subtitles, `task` tool summaries) whose pieces come from different scripts:
 * a localized role label (Arabic/Urdu `مصمم TUI` — Arabic noun plus Latin acronym),
 * a Latin effort token (`high`) and a Latin model or custom label identifier.
 *
 * WHY SEGMENTS INSTEAD OF ONE JOINED STRING. Inside a single text node, UAX#9
 * merges adjacent Latin runs across the neutral ` · ` separator whenever the
 * paragraph base is RTL: `TUI` (inside `مصمم TUI`) merges with `high` and
 * `anthropic/…`, tearing the role name in half across the screen and pushing
 * `high` past the clipped edge. Rendered as separate flex-item `<Text>` boxes
 * under one direction-controlled row, each run is an atomic bidi box with its
 * own paragraph base and its own `text-overflow: ellipsis` end.
 *
 * Separators are emitted ONLY between non-empty parts, never in a leading,
 * trailing or doubled position. Pure and React-free so the exact run contract is
 * unit-testable in Node (`vitest` runs in `environment: "node"`).
 */

export const SEGMENT_SEPARATOR = " · ";

export type SegmentTextDirection = "auto" | "ltr";

export type SegmentInput = {
	/** Stable semantic key (`role`, `effort`, `model`, `label`) — never an index. */
	readonly key: string;
	readonly text: string;
	/** `auto` for role labels (first strong char picks script base inside the
	 *  role's own box); `ltr` for effort, model and custom task labels. */
	readonly dir: SegmentTextDirection;
	/** Whether this run yields width and tail-ellipsizes before neighbors do. */
	readonly shrink: boolean;
};

export type SegmentRun =
	| ({
			readonly kind: "segment";
	  } & SegmentInput)
	| {
			readonly kind: "separator";
			readonly key: string;
			readonly text: string;
	  };

/** Non-empty parts in order, with one `" · "` separator between each pair. */
export function separatedSegmentRuns(
	parts: readonly SegmentInput[],
): SegmentRun[] {
	const present = parts.filter((part) => part.text.length > 0);
	const runs: SegmentRun[] = [];
	present.forEach((part, index) => {
		if (index > 0) {
			runs.push({
				kind: "separator",
				key: `sep:${present[index - 1]?.key ?? String(index)}`,
				text: SEGMENT_SEPARATOR,
			});
		}
		runs.push({ kind: "segment", ...part });
	});
	return runs;
}

/**
 * `SubagentPane` metadata runs: `role · effort · model`.
 * Role and `high` never yield while a model identifier follows (`shrink: false`
 * on role and effort): the model run takes the remaining width and tail-ellipsizes
 * inside its own LTR box, keeping `high` 100% inside the clip box. Without a model
 * the role yields instead so effort stays whole. Custom/Latin role labels (`Aida`,
 * `my-custom-bot`) keep `dir: "auto"` inside their own box while the outer row's
 * direction stays the page's (`useComposedDir`), so they share the leading edge
 * of Arabic rows rather than jumping away from the clock.
 */
export function paneMetadataRuns(input: {
	readonly roleLabel: string;
	readonly effort?: string | null;
	readonly modelLabel?: string | null;
}): SegmentRun[] {
	const effort = input.effort ?? "";
	const model = input.modelLabel ?? "";
	const hasModel = model.length > 0;
	return separatedSegmentRuns([
		{ key: "role", text: input.roleLabel, dir: "auto", shrink: !hasModel },
		{ key: "effort", text: effort, dir: "ltr", shrink: false },
		{ key: "model", text: model, dir: "ltr", shrink: true },
	]);
}

/** `SubagentsPanel` subtitle runs: `role · effort` (role yields, effort never). */
export function rosterSubtitleRuns(input: {
	readonly roleLabel: string;
	readonly effort?: string | null;
}): SegmentRun[] {
	return separatedSegmentRuns([
		{ key: "role", text: input.roleLabel, dir: "auto", shrink: true },
		{ key: "effort", text: input.effort ?? "", dir: "ltr", shrink: false },
	]);
}

/**
 * `task`/`delegate` tool headline runs from structured projection parts.
 * `label` is never split on `" · "` — a custom task label that itself contains
 * `" · "` stays inside its own single run. An empty `label` (including the
 * `label === agent` dedup case) renders the role run alone.
 */
export function taskSummaryRuns(parts: {
	readonly role: string;
	readonly label: string;
}): SegmentRun[] {
	return separatedSegmentRuns([
		{
			key: "role",
			text: parts.role,
			dir: "auto",
			shrink: parts.label.length === 0,
		},
		{ key: "label", text: parts.label, dir: "ltr", shrink: true },
	]);
}
