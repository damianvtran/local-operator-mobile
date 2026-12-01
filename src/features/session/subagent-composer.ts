import type {
	Capabilities,
	ChildStatus,
	ModelEntry,
	SubagentRow,
} from "@/contracts";
import { t } from "@/i18n";

/**
 * The pure half of messaging a subagent from its page
 * (`docs/SUBAGENT_COMPOSER.md` §3.1, §6): what the child's live state means
 * for the composer, which note it paints, and which model/effort rungs its
 * sheets offer. Everything here reads values the parent's SSE frame or a
 * `child_status` answer carried; nothing is guessed from the clock.
 */

/** The relay advertises subagent messaging as
 *  `capabilities.features.subagent_messaging` (`server/features.py`, republished
 *  by the relay's `_feature_flags()`). Same truth rule as every other feature
 *  gate in this app (`guardEnabled`): absent, `false`, `0` and `""` are all
 *  "this host does not offer it", so an older relay never gets a composer whose
 *  every send would answer `unknown op`. */
export function subagentMessagingEnabled(
	capabilities: Capabilities | null | undefined,
): boolean {
	const value = capabilities?.features?.subagent_messaging;
	if (value === undefined || value === null || value === false) return false;
	if (typeof value === "number") return value > 0;
	if (typeof value === "string") return value !== "" && value !== "0";
	return true;
}

/** The composer's state note, one per child state (§3.1's table, §4's copy
 *  keys): what pressing Send will DO, said before the press. */
export type ChildComposerNote =
	| "live"
	| "pending"
	| "paused"
	| "settled"
	| "unknown";

export interface ChildComposerState {
	/** Running (or queued) and accepting input without a resume. */
	live: boolean;
	/** Settled or paused: a send relaunches it under a new job id (`resume`). */
	resumable: boolean;
	paused: boolean;
	/** The child's model call is streaming — the composer's Stop/working state. */
	streaming: boolean;
	/** Steers waiting on the child's turn, for the composer's queued count. */
	queuedSteers: number;
	note: ChildComposerNote;
}

/**
 * The child's state as the composer needs it, from the parent's SSE row (the
 * §3.5 fields) with the on-demand `child_status` filling what the row lacks.
 *
 * `input_ready` is the relay's own verdict when it gives one; without it the
 * status word decides, which is the older relay's whole vocabulary. A `paused`
 * child is NOT live even though its status word may still read `running`: Stop
 * on a child pauses it, and the next send must carry `resume`, which is why the
 * flag outranks the word. A `null` row (the roster has not named this child yet)
 * is `unknown`: no note is painted and no send carries `resume`, because a
 * resume minted off a missing snapshot is the relaunch §8 warns about.
 */
export function childComposerState(
	row: SubagentRow | null,
	status: ChildStatus | null,
): ChildComposerState {
	if (row === null && status === null) {
		return {
			live: false,
			resumable: false,
			paused: false,
			streaming: false,
			queuedSteers: 0,
			note: "unknown",
		};
	}
	const paused = status?.paused ?? row?.paused ?? false;
	const word = row?.status ?? status?.status ?? "";
	const runningWord = word === "running" || word === "queued";
	const live = !paused && (status?.live ?? row?.input_ready ?? runningWord);
	const settledWord =
		word === "completed" ||
		word === "failed" ||
		word === "cancelled" ||
		word === "parked";
	const resumable = status?.resumable ?? (paused || settledWord);
	const note: ChildComposerNote = live
		? word === "queued"
			? "pending"
			: "live"
		: paused
			? "paused"
			: resumable
				? "settled"
				: "unknown";
	return {
		live,
		resumable,
		paused,
		streaming: status?.streaming ?? row?.streaming ?? false,
		queuedSteers: status?.queued_steers ?? row?.queued_steers ?? 0,
		note,
	};
}

/** The composer's placeholder for a child state (`mobile.session.subagent.
 *  composer.*`): the send's consequence, said where the reader types. */
export function childComposerPlaceholder(note: ChildComposerNote): string {
	switch (note) {
		case "live":
			return t("mobile.session.subagent_composer.placeholder_live");
		case "pending":
			return t("mobile.session.subagent_composer.placeholder_pending");
		case "paused":
		case "settled":
			return t("mobile.session.subagent_composer.placeholder_resume");
		default:
			return t("mobile.session.subagent_composer.placeholder_live");
	}
}

/** The one-line hint under a settled or paused child's composer (§3.1: the
 *  reader must see the relaunch coming), or `null` when a send is a plain
 *  steer. */
export function childResumeHint(note: ChildComposerNote): string | null {
	return note === "paused" || note === "settled"
		? t("mobile.session.subagent_composer.resume_hint")
		: null;
}

/**
 * A key that changes exactly when the child page must refetch
 * (`useSubagentRuntime`, §6): the row's journal cursor moved (a new durable row)
 * or its status word flipped (settled, paused, resumed). `null` when the relay
 * carries no `transcript_seq` — the page then keeps its poll, since nothing
 * else will tell it the child wrote a row.
 */
export function childRefreshKey(row: SubagentRow | null): string | null {
	if (row === null || row.transcript_seq === undefined) return null;
	return `${row.status}:${row.transcript_seq}:${row.paused === true ? "p" : ""}`;
}

/** The effort rungs the child's sheet offers: `child_status.effort_choices`
 *  (per-model, read on demand, §3.5), else the catalogue entry's own list for
 *  the child's model, else none. The parent's ladder is never used — the child
 *  may run a different model. */
export function childEffortRungs(
	status: ChildStatus | null,
	models: readonly ModelEntry[],
	modelLabel: string,
): string[] {
	if (status?.effort_choices !== undefined && status.effort_choices.length > 0)
		return [...status.effort_choices];
	const match = models.find(
		(model) =>
			model.selector === modelLabel ||
			`${model.provider}/${model.model_id}` === modelLabel,
	);
	return match?.efforts ? [...match.efforts] : [];
}

/** The child's model as a selector (`provider/model_id`), from `child_status`
 *  when it names the pair, else the row's label (which is usually that very
 *  string; `modelChipText` trims it for the chip). */
export function childModelSelector(
	status: ChildStatus | null,
	row: SubagentRow | null,
): string {
	const provider = status?.model?.provider;
	const modelId = status?.model?.model_id;
	if (provider && modelId) return `${provider}/${modelId}`;
	return status?.model?.label ?? row?.model_label ?? "";
}
