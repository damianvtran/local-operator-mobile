import type { ModelEntry } from "@/contracts";

/**
 * The model picker's sections, as pure data: an optional Recents group first,
 * then provider groups in first-seen order with the daemon's wire order kept
 * inside each (`contract.md` §3.9: the array's order IS the ranking).
 *
 * A model never appears twice: a model listed in Recents is removed from its
 * provider group for this build. Filtering is a case-insensitive substring
 * over the friendly label (or name), the provider and the model id; a trimmed
 * empty query keeps the whole catalogue.
 */

/** The title `buildModelSections` gives the recents group. The UI translates
 *  it; provider titles are their own names. */
export const RECENTS_SECTION_TITLE = "Recents";

export type ModelSection = {
	title: string;
	data: ModelEntry[];
};

const matchesQuery = (model: ModelEntry, query: string): boolean => {
	if (query === "") return true;
	const label = (model.label ?? model.name).toLowerCase();
	return (
		label.includes(query) ||
		model.provider.toLowerCase().includes(query) ||
		model.model_id.toLowerCase().includes(query)
	);
};

export const buildModelSections = (
	models: readonly ModelEntry[],
	recentSelectors: readonly string[],
	query: string,
): ModelSection[] => {
	const needle = query.trim().toLowerCase();
	const bySelector = new Map<string, ModelEntry>();
	for (const model of models) bySelector.set(model.selector, model);

	const recentModels: ModelEntry[] = [];
	const recentPicked = new Set<string>();
	for (const selector of recentSelectors) {
		if (recentPicked.has(selector)) continue;
		const model = bySelector.get(selector);
		if (model === undefined) continue;
		if (!matchesQuery(model, needle)) continue;
		recentPicked.add(selector);
		recentModels.push(model);
	}

	const sections: ModelSection[] = [];
	if (recentModels.length > 0) {
		sections.push({ title: RECENTS_SECTION_TITLE, data: recentModels });
	}

	const groups: ModelSection[] = [];
	const seen = new Map<string, ModelSection>();
	for (const model of models) {
		if (recentPicked.has(model.selector)) continue;
		if (!matchesQuery(model, needle)) continue;
		const existing = seen.get(model.provider);
		if (existing) {
			existing.data.push(model);
			continue;
		}
		const group: ModelSection = { title: model.provider, data: [model] };
		seen.set(model.provider, group);
		groups.push(group);
	}
	return [...sections, ...groups];
};
