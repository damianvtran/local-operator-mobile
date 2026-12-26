import { describe, expect, it } from "vitest";

import type { ModelEntry } from "@/contracts";
import { filterModels } from "@/features/home/picker-model";
import { buildModelSections, RECENTS_SECTION_TITLE } from "./model-picker-list";

const model = (
	provider: string,
	id: string,
	over: Partial<ModelEntry> = {},
): ModelEntry => ({
	selector: `${provider}/${id}`,
	provider,
	model_id: id,
	name: id,
	...over,
});

const MODELS: ModelEntry[] = [
	model("anthropic", "claude-opus-5", { label: "Opus 5" }),
	model("anthropic", "claude-haiku-4-5", { label: "Haiku 4.5" }),
	model("openai", "gpt-5", { label: "GPT-5" }),
	model("google", "gemini-3", { label: "Gemini 3", name: "gemini-3-pro" }),
];

describe("buildModelSections", () => {
	it("returns provider groups in first-seen order with wire order kept", () => {
		const sections = buildModelSections(MODELS, [], "");
		expect(sections.map((s) => s.title)).toEqual([
			"anthropic",
			"openai",
			"google",
		]);
		expect(sections.every((s) => s.kind === "provider")).toBe(true);
		expect(sections[0]?.data.map((m) => m.model_id)).toEqual([
			"claude-opus-5",
			"claude-haiku-4-5",
		]);
		expect(sections[1]?.data.map((m) => m.model_id)).toEqual(["gpt-5"]);
	});

	it("puts Recents first and removes those models from their provider group", () => {
		const sections = buildModelSections(
			MODELS,
			["openai/gpt-5", "anthropic/claude-haiku-4-5"],
			"",
		);
		expect(sections[0]).toEqual({
			kind: "recents",
			title: RECENTS_SECTION_TITLE,
			data: [MODELS[2], MODELS[1]],
		});
		expect(sections.map((s) => s.title)).toEqual([
			RECENTS_SECTION_TITLE,
			"anthropic",
			"google",
		]);
		expect(sections[1]?.data.map((m) => m.model_id)).toEqual(["claude-opus-5"]);
		/* Both recent models appeared once, in Recents only (the openai group
		 *  has no models left and is omitted). */
		const all = sections.flatMap((s) => s.data.map((m) => m.selector));
		expect(new Set(all).size).toBe(all.length);
		expect(all.filter((s) => s === "openai/gpt-5")).toHaveLength(1);
	});

	it("derives provider order from the full catalogue before dropping recent rows (design D3)", () => {
		/* Anthropic's FIRST model is recent: the provider must keep its place
		 *  ahead of openai instead of jumping behind it. */
		const catalogue = [
			model("anthropic", "opus", { label: "Opus" }),
			model("openai", "gpt", { label: "GPT" }),
			model("anthropic", "haiku", { label: "Haiku" }),
		];
		const sections = buildModelSections(catalogue, ["anthropic/opus"], "");
		expect(sections.map((s) => s.title)).toEqual([
			RECENTS_SECTION_TITLE,
			"anthropic",
			"openai",
		]);
		expect(sections[1]?.data.map((m) => m.model_id)).toEqual(["haiku"]);
	});

	it("ignores recent selectors that are not in the catalogue and dedupes them", () => {
		const sections = buildModelSections(
			MODELS,
			["missing/model", "openai/gpt-5", "openai/gpt-5"],
			"",
		);
		expect(sections[0]?.title).toBe(RECENTS_SECTION_TITLE);
		expect(sections[0]?.data).toEqual([MODELS[2]]);
	});

	it("omits the Recents section when none of the recent models are present", () => {
		const sections = buildModelSections(MODELS, ["missing/model"], "");
		expect(sections.map((s) => s.title)).toEqual([
			"anthropic",
			"openai",
			"google",
		]);
	});

	it("matches every whitespace-separated token over selector, name, label and provider in one flat results section", () => {
		/* The shipped `filterModels` predicate (review round 1): a single
		 *  substring over `provider/model_id` missed both of these. */
		expect(
			buildModelSections(MODELS, [], "anthropic opus")[0]?.data.map(
				(m) => m.model_id,
			),
		).toEqual(["claude-opus-5"]);
		expect(
			buildModelSections(MODELS, [], "opus anthropic")[0]?.data.map(
				(m) => m.model_id,
			),
		).toEqual(["claude-opus-5"]);
		/* "pro" is only in gemini-3's `name`, not its label "Gemini 3". */
		expect(buildModelSections(MODELS, [], "pro")[0]?.data).toEqual([MODELS[3]]);
		expect(
			buildModelSections(MODELS, [], "  OPUS  ")[0]?.data.map(
				(m) => m.model_id,
			),
		).toEqual(["claude-opus-5"]);
		/* name is used when label is absent. */
		const unlabelled = [
			model("mistral", "mixtral-8x22b", { name: "Mixtral 8x22B" }),
		];
		expect(buildModelSections(unlabelled, [], "8x22b")[0]?.data).toEqual(
			unlabelled,
		);
		/* Search is ONE flat `results` section (`title: ""`, headerless in the UI),
		 *  never provider groups: rows carry their own `provider` for the subtitle. */
		for (const [query, providers] of [
			["openai", ["openai"]],
			["claude", ["anthropic", "anthropic"]],
			["HAIKU", ["anthropic"]],
		] as const) {
			const sections = buildModelSections(MODELS, [], query);
			expect(sections).toHaveLength(1);
			expect(sections[0]?.kind).toBe("results");
			expect(sections[0]?.title).toBe("");
			expect(sections[0]?.data.map((m) => m.provider)).toEqual(providers);
			expect(sections[0]?.data).toEqual(filterModels(MODELS, query));
		}
		/* A token that matches no model yields no sections at all. */
		expect(buildModelSections(MODELS, [], "anthropic gpt")).toEqual([]);
	});

	it("treats an empty or whitespace-only query as the full catalogue", () => {
		expect(buildModelSections(MODELS, [], "   ")).toEqual(
			buildModelSections(MODELS, [], ""),
		);
		expect(
			buildModelSections(MODELS, [], "").flatMap((s) => s.data),
		).toHaveLength(MODELS.length);
		/* Whitespace-only is still BROWSE: Recents leads and provider groups stay. */
		const browseRecents = ["openai/gpt-5"];
		expect(buildModelSections(MODELS, browseRecents, "  \t ")).toEqual(
			buildModelSections(MODELS, browseRecents, ""),
		);
		expect(buildModelSections(MODELS, browseRecents, "  ")[0]?.kind).toBe(
			"recents",
		);
	});

	it("returns one flat results section on search, never Recents, in filterModels server order", () => {
		const recents = ["google/gemini-3", "openai/gpt-5"];
		/* "5" matches both anthropic wire rows (opus, haiku) and the recent
		 *  gpt-5: server wire/rank order wins, so gpt-5 stays at its wire
		 *  position and appears ONCE rather than being promoted above anthropic. */
		const sections = buildModelSections(MODELS, recents, "5");
		const expected = filterModels(MODELS, "5");
		expect(expected.map((m) => m.selector)).toEqual([
			"anthropic/claude-opus-5",
			"anthropic/claude-haiku-4-5",
			"openai/gpt-5",
		]);
		expect(sections).toEqual([{ kind: "results", title: "", data: expected }]);
		expect(sections[0]?.data.map((m) => m.selector)).toEqual(
			expected.map((m) => m.selector),
		);
		expect(
			sections[0]?.data.filter((m) => m.selector === "openai/gpt-5"),
		).toHaveLength(1);
		/* A recent matching its own label also sits in `results`, not a Recents group. */
		const gemini = buildModelSections(MODELS, recents, "gemini");
		expect(gemini).toEqual([{ kind: "results", title: "", data: [MODELS[3]] }]);
	});

	it("skips disconnected rows from Recents in browse but keeps them in their provider group", () => {
		const catalogue: ModelEntry[] = [
			model("xai", "grok-4", { connected: false, label: "grok-4" }),
			model("anthropic", "opus", { connected: true, label: "Opus" }),
			model("openai", "gpt", { connected: true, label: "GPT" }),
		];
		const sections = buildModelSections(
			catalogue,
			["xai/grok-4", "anthropic/opus"],
			"",
		);
		expect(sections[0]?.kind).toBe("recents");
		expect(sections[0]?.data.map((m) => m.selector)).toEqual([
			"anthropic/opus",
		]);
		/* The disconnected model is still visible in its own provider group, once. */
		const all = sections.flatMap((s) => s.data.map((m) => m.selector));
		expect(all.filter((s) => s === "xai/grok-4")).toHaveLength(1);
		expect(
			sections.find((s) => s.kind === "provider" && s.title === "xai")?.data,
		).toEqual([catalogue[0]]);

		/* When every recent is disconnected or missing, no Recents section is drawn. */
		const noneEligible = buildModelSections(
			catalogue,
			["xai/grok-4", "missing/model"],
			"",
		);
		expect(noneEligible.every((s) => s.kind === "provider")).toBe(true);
		expect(noneEligible.map((s) => s.title)).toEqual([
			"xai",
			"anthropic",
			"openai",
		]);
	});

	it("returns no sections when nothing matches", () => {
		expect(buildModelSections(MODELS, ["openai/gpt-5"], "zzz")).toEqual([]);
		expect(buildModelSections([], ["a/b"], "")).toEqual([]);
	});

	it("distinguishes a provider named Recents from the recents section (review NIT)", () => {
		const catalogue = [
			model("Recents", "m-1", { label: "M1" }),
			model("openai", "gpt-5", { label: "GPT-5" }),
		];
		const sections = buildModelSections(catalogue, ["openai/gpt-5"], "");
		expect(sections.map((s) => [s.kind, s.title])).toEqual([
			["recents", RECENTS_SECTION_TITLE],
			["provider", "Recents"],
		]);
		expect(sections[1]?.data.map((m) => m.model_id)).toEqual(["m-1"]);
	});
});
