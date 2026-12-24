import type { ModelEntry } from "@/contracts";
import { filterModels } from "@/features/home/picker-model";

/**
 * The model picker's sections, as pure data: an optional Recents group first,
 * then provider groups in first-seen order with the daemon's wire order kept
 * inside each (`contract.md` §3.9: the array's order IS the ranking).
 *
 * A model never appears twice: a model listed in Recents is removed from its
 * provider group for this build. Matching is `filterModels`' token predicate
 * over selector, name, label and provider — every whitespace-separated token of
 * the query must appear, so "anthropic opus" and "pro" find rows a single
 * substring over `provider/model_id` would miss. A trimmed empty query keeps
 * the whole catalogue.
 *
 * Provider order is derived from the FULL catalogue before recent rows are
 * dropped: a provider whose first model happens to be recent keeps its place
 * instead of jumping to the end. Empty groups (every model recent or filtered
 * out) are omitted.
 */

/** The title the recents group carries in data; the UI renders it via
 *  `t("mobile.home.picker.recents")` for `kind: "recents"`, never by
 *  comparing titles — a provider may legitimately be named "Recents". */
export const RECENTS_SECTION_TITLE = "Recents";

export type ModelSection = {
	kind: "recents" | "provider";
	title: string;
	data: ModelEntry[];
};

export const buildModelSections = (
	models: readonly ModelEntry[],
	recentSelectors: readonly string[],
	query: string,
): ModelSection[] => {
	const matching = new Set(
		filterModels(models, query).map((model) => model.selector),
	);
	const bySelector = new Map<string, ModelEntry>();
	for (const model of models) bySelector.set(model.selector, model);

	const recentModels: ModelEntry[] = [];
	const recentPicked = new Set<string>();
	for (const selector of recentSelectors) {
		if (recentPicked.has(selector)) continue;
		const model = bySelector.get(selector);
		if (model === undefined) continue;
		if (!matching.has(selector)) continue;
		recentPicked.add(selector);
		recentModels.push(model);
	}

	const sections: ModelSection[] = [];
	if (recentModels.length > 0) {
		sections.push({
			kind: "recents",
			title: RECENTS_SECTION_TITLE,
			data: recentModels,
		});
	}

	/* Create every group in full-catalogue order first, then fill only the
	 *  allowed rows; empty groups are dropped after. */
	const order: string[] = [];
	const groups = new Map<string, ModelSection>();
	for (const model of models) {
		let group = groups.get(model.provider);
		if (group === undefined) {
			order.push(model.provider);
			group = { kind: "provider", title: model.provider, data: [] };
			groups.set(model.provider, group);
		}
		if (recentPicked.has(model.selector)) continue;
		if (!matching.has(model.selector)) continue;
		group.data.push(model);
	}
	for (const provider of order) {
		const group = groups.get(provider);
		if (group !== undefined && group.data.length > 0) sections.push(group);
	}
	return sections;
};
