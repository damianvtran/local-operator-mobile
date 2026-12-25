import type { ModelEntry } from "@/contracts";
import { filterModels } from "@/features/home/picker-model";

/**
 * The model picker's sections, as pure data.
 *
 * Browse (`query.trim() === ""`): an optional Recents group first (switchable
 * rows only — a disconnected model cannot be switched to and must not float
 * under Recents — in `recentSelectors` order, deduped), then provider groups
 * in first-seen full-catalogue order with the daemon's wire order kept inside
 * each (`contract.md` §3.9: the array's order IS the ranking). A recent model
 * is removed from its provider group, so a model never appears twice.
 *
 * Search (`query.trim() !== ""`): ONE flat `results` section (`title: ""`,
 * rendered headerless by the caller) of `filterModels(models, query)` in server
 * rank order — no Recents promotion, no provider headers, each match once, so
 * `item.selector` stays unique. Returns `[]` when nothing matches so the
 * caller's no-match footer still keys off `sections.length === 0`.
 * `filterModels` matches every whitespace-separated token over selector, name,
 * label and provider, so "anthropic opus" and "pro" find rows a single
 * substring over `provider/model_id` would miss.
 *
 * Provider order is derived from the FULL catalogue before recent rows are
 * dropped: a provider whose first model happens to be recent keeps its place
 * instead of jumping to the end. Empty groups are omitted.
 */

/** The title the recents group carries in data; the UI renders it via
 *  `t("mobile.home.picker.recents")` for `kind: "recents"`, never by
 *  comparing titles — a provider may legitimately be named "Recents". */
export const RECENTS_SECTION_TITLE = "Recents";

export type ModelSection = {
	kind: "recents" | "provider" | "results";
	title: string;
	data: ModelEntry[];
};

export const buildModelSections = (
	models: readonly ModelEntry[],
	recentSelectors: readonly string[],
	query: string,
): ModelSection[] => {
	if (query.trim() !== "") {
		const matches = filterModels(models, query) as ModelEntry[];
		return matches.length > 0
			? [{ kind: "results", title: "", data: matches }]
			: [];
	}

	const bySelector = new Map<string, ModelEntry>();
	for (const model of models) bySelector.set(model.selector, model);

	const recentModels: ModelEntry[] = [];
	const recentPicked = new Set<string>();
	for (const selector of recentSelectors) {
		if (recentPicked.has(selector)) continue;
		const model = bySelector.get(selector);
		/* A disconnected row cannot be switched to: keep it in its provider group
		 *  (where it wears "not connected") rather than under Recents. */
		if (model === undefined || model.connected === false) continue;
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
		group.data.push(model);
	}
	for (const provider of order) {
		const group = groups.get(provider);
		if (group !== undefined && group.data.length > 0) sections.push(group);
	}
	return sections;
};
