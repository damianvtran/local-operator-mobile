/**
 * Pure header model for the unified single-tier condensed tool-group bar.
 *
 * Keeps every active/settled tense decision, intent normalization, duration
 * formatting, and accessible name out of React so the rules are deterministic,
 * locale-aware through `t()`, and exhaustively unit-tested.
 *
 * Three-state tense contract (matching desktop & mobile relay):
 *   1. `segmentActive === true` (this bar is the live pulsing tail):
 *      live present-tense `entry.intent` (or `"Working"` / `"Thinking"` after
 *      the 400ms thinking-gap grace) + active shimmer + live elapsed timer
 *      once elapsed reaches `>= ACTIVE_ELAPSED_REVEAL_S` (10s).
 *   2. `segmentActive === false && turnActive === true` (an earlier settled
 *      tool group inside a STILL-RUNNING turn, e.g. before mid-turn prose or
 *      a pinned media card):
 *      dimmed (no shimmer, no live timer), keeps its present-tense latest
 *      intent until the turn finishes (unless it is a single peer receipt).
 *   3. `turnActive === false` (closing answer settled, turn ended/stopped, or
 *      any earlier historical turn):
 *      dimmed (no shimmer, no live timer), strictly past tense — NEVER leaving
 *      present-participle `-ing` intents on a finished bar:
 *        a. Single peer/bridge receipt → `Message from <name>`
 *        b. Known positive duration (`!partial && durationS >= 1`) → `Worked for <duration>`
 *        c. Unknown/sub-second duration + single action family → past-tense prose
 *           (`Explored N files`, `Ran N commands`, `Edited N files`,
 *            `Searched the web` / `Ran N web searches`, `Ran N searches`, `Ran N tasks`)
 *        d. Otherwise → `Worked · N steps` (`Worked · N+ steps` when partial)
 *
 * Operator ruling: NO status glyph (`✓`/`✗`/`⟳`) and NO failure tally on
 * collapsed tool-group headers; failures stay clearly marked on expanded rows.
 */

import { t } from "@/i18n";

/** Delay (seconds) before an active tool group reveals its live elapsed clock. */
export const ACTIVE_ELAPSED_REVEAL_S = 10;

const WHITESPACE_RUN = /\s+/g;
const TRAILING_PUNCTUATION = /[.…:]+$/;

export type SingleActionFamily =
	| "files"
	| "commands"
	| "edits"
	| "web"
	| "searches"
	| "tasks";

export interface ActiveToolFacts {
	/** Wire or display tool name (used to detect active `wait` calls). */
	toolName?: string;
	/** Model-supplied intent phrase for the executing/unsettled tool call, if any. */
	intent?: string | null;
	/** Display name fallback (kept for diagnostics; never rendered as raw laundry list). */
	displayName?: string;
	/** Compact summary of the active call. */
	summary?: string;
}

export interface ToolGroupHeaderInput {
	/** True when THIS bar is the live pulsing tail segment of an active turn. */
	segmentActive: boolean;
	/** True while the enclosing turn/task is still in-flight (even if this earlier
	 *  segment already settled before mid-turn prose, media, or a steer). */
	turnActive: boolean;
	/** Chronologically ordered normalized intents observed in this tool group. */
	intents?: readonly (string | null | undefined)[];
	/** Currently executing (or newest unsettled) tool while `segmentActive`. */
	activeTool?: ActiveToolFacts | null;
	/** Number of non-quiet foldable tool calls in this group. */
	steps: number;
	/** Known worked duration in seconds (summed tool elapsed), or null/0 when unknown. */
	durationS: number | null;
	/** True when earlier rows in the group were cut off by the capped tail window. */
	partial?: boolean;
	/** Present when every tool call in the group belongs to ONE clean action family. */
	singleFamily?: SingleActionFamily | null;
	/** Display name when the group represents a single peer/hub/bridge receipt. */
	receiptSender?: string | null;
	/** Optional receipt/group fallback label when `steps === 0` and no sender is known. */
	label?: string | null;
	/** True when the turn carried a mid-turn steer (prefixes `Steered · ` on settled bars). */
	steered?: boolean;
}

export type ToolGroupHeaderKind =
	| "active-intent"
	| "active-fallback"
	| "thinking-gap"
	| "turn-active-intent"
	| "settled-receipt"
	| "settled-summary";

export interface ToolGroupHeaderResult {
	/** Primary single-line header label rendered inside `IntentShimmer`. */
	label: string;
	/** Semantic kind; `"thinking-gap"` arms `IntentShimmer`'s 400ms continuity grace. */
	kind: ToolGroupHeaderKind;
	/** True iff the active sweep/pulse shimmer should animate. */
	showShimmer: boolean;
	/** True iff the live 1Hz elapsed clock may appear once `>= ACTIVE_ELAPSED_REVEAL_S`. */
	allowLiveElapsed: boolean;
}

/**
 * Normalize a model intent phrase without altering tense or breaking locales:
 * collapses internal whitespace, trims, and strips trailing `.`, `…`, or `:`.
 */
export function normalizeIntent(raw: string | null | undefined): string | null {
	if (typeof raw !== "string") return null;
	const collapsed = raw.replace(WHITESPACE_RUN, " ").trim();
	if (!collapsed) return null;
	const stripped = collapsed.replace(TRAILING_PUNCTUATION, "").trim();
	return stripped.length > 0 ? stripped : null;
}

/**
 * Chronologically ordered, case-insensitively deduplicated normalized intents.
 */
export function dedupeIntents(
	rawIntents: readonly (string | null | undefined)[],
): string[] {
	const seen = new Set<string>();
	const unique: string[] = [];
	for (const raw of rawIntents) {
		const normalized = normalizeIntent(raw);
		if (!normalized) continue;
		const folded = normalized.toLowerCase();
		if (seen.has(folded)) continue;
		seen.add(folded);
		unique.push(normalized);
	}
	return unique;
}

/**
 * Compact localized duration for tool-group headers and the `>= 10s` active timer:
 * `10s`, `45s`, `2m`, `1m 9s`, `1h`, `1h 5m` via `mobile.time.short.*`.
 */
export function formatToolGroupDuration(totalSeconds: number): string {
	const seconds = Math.max(0, Math.floor(totalSeconds));
	if (seconds < 60) {
		return t("mobile.time.short.seconds", { count: seconds });
	}
	const totalMinutes = Math.floor(seconds / 60);
	const remSeconds = seconds % 60;
	if (totalMinutes < 60) {
		if (remSeconds === 0) {
			return t("mobile.time.short.minutes", { count: totalMinutes });
		}
		return t("mobile.time.short.minutes_seconds", {
			minutes: totalMinutes,
			seconds: String(remSeconds),
		});
	}
	const hours = Math.floor(totalMinutes / 60);
	const remMinutes = totalMinutes % 60;
	if (remMinutes === 0) {
		return t("mobile.time.short.hours", { count: hours });
	}
	return t("mobile.time.short.hours_minutes", {
		hours,
		minutes: String(remMinutes),
	});
}

function pastSingleFamilyPhrase(
	family: SingleActionFamily,
	count: number,
): string {
	switch (family) {
		case "files":
			return t("relay.transcript.tool_group.past_files", { count });
		case "commands":
			return t("relay.transcript.tool_group.past_commands", { count });
		case "edits":
			return t("relay.transcript.tool_group.past_edits", { count });
		case "web":
			return t("relay.transcript.tool_group.past_web", { count });
		case "searches":
			return t("relay.transcript.tool_group.past_searches", { count });
		case "tasks":
			return t("relay.transcript.tool_group.past_tasks", { count });
	}
}

function withSteeredPrefix(phrase: string, steered: boolean): string {
	return steered
		? `${t("relay.transcript.label.steered")} · ${phrase}`
		: phrase;
}

/**
 * Compute the primary header label and active-animation flags for one tool-group bar.
 */
export function buildToolGroupHeader(
	input: ToolGroupHeaderInput,
): ToolGroupHeaderResult {
	const partial = input.partial === true;
	const steered = input.steered === true;
	const uniqueIntents = dedupeIntents(input.intents ?? []);
	const latestIntent =
		uniqueIntents.length > 0
			? (uniqueIntents[uniqueIntents.length - 1] ?? null)
			: null;

	// State 1: Live pulsing tail segment (`segmentActive === true`).
	if (input.segmentActive) {
		const activeTool = input.activeTool ?? null;
		if (activeTool !== null) {
			const activeIntent = normalizeIntent(activeTool.intent);
			if (activeIntent !== null) {
				return {
					label: activeIntent,
					kind: "active-intent",
					showShimmer: true,
					allowLiveElapsed: true,
				};
			}
			// An active `wait` tool with no backend intent must say "Waiting for jobs",
			// never falling back to a stale prior intent, "Working", or bare "Thinking".
			if (
				(activeTool.toolName ?? activeTool.displayName ?? "")
					.trim()
					.toLowerCase() === "wait"
			) {
				return {
					label: t("relay.transcript.tool_group.waiting_for_jobs"),
					kind: "active-fallback",
					showShimmer: true,
					allowLiveElapsed: true,
				};
			}
			if (latestIntent !== null) {
				return {
					label: latestIntent,
					kind: "active-intent",
					showShimmer: true,
					allowLiveElapsed: true,
				};
			}
			return {
				label: t("relay.transcript.tool_group.working"),
				kind: "active-fallback",
				showShimmer: true,
				allowLiveElapsed: true,
			};
		}
		if (input.steps > 0) {
			return {
				label: t("relay.transcript.tool_group.thinking"),
				kind: "thinking-gap",
				showShimmer: true,
				allowLiveElapsed: true,
			};
		}
		if (input.receiptSender) {
			return {
				label: t("relay.transcript.tool_group.message_from", {
					name: input.receiptSender,
				}),
				kind: "settled-receipt",
				showShimmer: true,
				allowLiveElapsed: true,
			};
		}
		return {
			label: input.label ?? t("relay.transcript.tool_group.thinking"),
			kind: "thinking-gap",
			showShimmer: true,
			allowLiveElapsed: true,
		};
	}

	// State 2: Earlier settled segment inside a STILL-RUNNING turn (`turnActive === true`).
	// Dimmed (no shimmer, no live timer), keeps its present-tense latestIntent until
	// the turn finishes — except single peer receipts which keep `Message from <name>`.
	if (input.turnActive && input.steps > 0 && latestIntent !== null) {
		return {
			label: latestIntent,
			kind: "turn-active-intent",
			showShimmer: false,
			allowLiveElapsed: false,
		};
	}

	// State 3: Finished turn (`turnActive === false`) or turn-active without intent.
	// Strictly past tense — never lingering present-participle `-ing`.
	if (input.steps === 0) {
		if (input.receiptSender) {
			return {
				label: t("relay.transcript.tool_group.message_from", {
					name: input.receiptSender,
				}),
				kind: "settled-receipt",
				showShimmer: false,
				allowLiveElapsed: false,
			};
		}
		if (input.label) {
			return {
				label: input.label,
				kind: "settled-receipt",
				showShimmer: false,
				allowLiveElapsed: false,
			};
		}
	}

	const durationS = input.durationS;
	if (!partial && durationS !== null && durationS >= 1) {
		const worked = t("relay.transcript.tool_group.worked_for", {
			duration: formatToolGroupDuration(Math.round(durationS)),
		});
		return {
			label: withSteeredPrefix(worked, steered),
			kind: "settled-summary",
			showShimmer: false,
			allowLiveElapsed: false,
		};
	}

	if (!partial && input.steps > 0 && input.singleFamily != null) {
		const prose = pastSingleFamilyPhrase(input.singleFamily, input.steps);
		return {
			label: withSteeredPrefix(prose, steered),
			kind: "settled-summary",
			showShimmer: false,
			allowLiveElapsed: false,
		};
	}

	if (input.steps > 0) {
		const stepsLabel = partial
			? t("relay.transcript.tool_group.worked_steps_partial", {
					count: input.steps,
				})
			: t("relay.transcript.tool_group.worked_steps", { count: input.steps });
		return {
			label: withSteeredPrefix(stepsLabel, steered),
			kind: "settled-summary",
			showShimmer: false,
			allowLiveElapsed: false,
		};
	}

	return {
		label: steered
			? t("relay.transcript.label.steered")
			: t("relay.transcript.turn.condensed"),
		kind: "settled-summary",
		showShimmer: false,
		allowLiveElapsed: false,
	};
}

/**
 * Accessible name for a collapsed/expanded tool-group bar.
 * Names the visible header phrase, optional live elapsed time, and (when known)
 * the opening user prompt headline so screen readers landing directly on a bar
 * know which turn it belongs to. Open/closed rides `accessibilityState`.
 * Deliberately omits failure counts from the collapsed bar announcement to match
 * the collapsed-bar design (individual failed rows announce their own status when opened).
 */
export function toolGroupAccessibleName(options: {
	label: string;
	headline?: string;
	liveElapsedText?: string | null;
}): string {
	const parts: string[] = [options.label];
	if (options.liveElapsedText) {
		parts.push(options.liveElapsedText);
	}
	const body = parts.join(", ");
	const headline = options.headline?.trim() ?? "";
	return headline.length > 0 ? `${headline}: ${body}` : body;
}
