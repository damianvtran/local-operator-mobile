import type { StatusTrayFacts } from "@/features/session/components/status-tray";
import { t } from "@/i18n";

/** The portrait dock's glyph + number pairs, behind one status-sheet target. */
export type ActivityCount = {
	kind: "tasks" | "agents" | "queued";
	/** The visible reading beside the glyph: `3/5`, `1/6`, `2`. */
	text: string;
	/** The whole fact, for the accessible name — the glyph is not announced. */
	label: string;
};

export const activityCounts = (
	facts: Pick<StatusTrayFacts, "tasks" | "agents"> | null,
	queued: number,
): ActivityCount[] => {
	const counts: ActivityCount[] = [];
	const tasks = facts?.tasks ?? null;
	/* A zero TOTAL is "no list", and absent; a zero numerator is a fact. The
	 *  capsules made the same call. */
	if (tasks !== null && tasks.total > 0) {
		const done = tasks.total - tasks.open;
		counts.push({
			kind: "tasks",
			text: `${done}/${tasks.total}`,
			label: t("relay.chrome.session.tray.tasks", {
				done,
				total: tasks.total,
			}),
		});
	}
	const agents = facts?.agents ?? null;
	if (agents !== null && agents.total > 0)
		counts.push({
			kind: "agents",
			text: `${agents.running}/${agents.total}`,
			label: t("relay.chrome.session.tray.agents", {
				running: agents.running,
				total: agents.total,
			}),
		});
	if (queued > 0)
		counts.push({
			kind: "queued",
			text: String(queued),
			label: t("mobile.chrome.composer.queued", { count: queued }),
		});
	return counts;
};

/** One accessible name for the one target: every fact, in reading order. */
export const activityCountsLabel = (counts: readonly ActivityCount[]): string =>
	counts.map((count) => count.label).join(", ");

/** The glyph's box in points. */
export const ACTIVITY_GLYPH_PT = 14;
