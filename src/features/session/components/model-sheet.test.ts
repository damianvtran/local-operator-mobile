import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The model row's ink must follow the row's `disabled` state, and it must be the
 * kit's disabled-label ink.
 *
 * Both halves are load-bearing, and they are the two ways this row went wrong.
 *
 *  1. The ink and the `disabled` prop must be driven by the SAME predicate. This
 *     row wears `ink-disabled` only while it is genuinely inactive, so the state
 *     and the ink can silently drift apart: an ink switched by hand to a second
 *     condition paints an exempt, near-invisible role on a row a thumb CAN press,
 *     which is a conformance failure rather than a policy one. Review round 1 on
 *     #29 read the line as exactly that, and only the shared predicate refutes it.
 *  2. A disabled label takes `CONTROL_DISABLED_INK` (`ink-dim`), never the
 *     palette's exempt `ink-disabled`: a label NAMES the model, and the exempt ink
 *     measures 2.96:1 light / 1.99:1 dark against the sheet's own `elevated`
 *     surface (`ink-dim`: 6.14 / 5.25). SC 1.4.3 exempts an inactive control's
 *     text, so the exemption is real — it is the ROLE that was wrong, which is why
 *     the fix is a colour and the framing is not "a11y violation".
 *
 * Asserted over the SOURCE, because there is no render seam to read: the module
 * reaches `uniwind` through `@/ui/appearance`, which the Node test environment
 * cannot import (the same constraint that puts `Segmented`'s sibling coverage in
 * `variants.test.ts`). The predicate is read out of the JSX rather than hardcoded,
 * so a rename keeps passing while a divergence — the failure this exists for —
 * fails by name.
 */
const SOURCE = readFileSync(
	fileURLToPath(new URL("./model-sheet.tsx", import.meta.url)),
	"utf8",
);

/**
 * The model option row, as its own `<Pressable>` block.
 *
 * Scoped to the row rather than to the file, because the file also renders the
 * effort sheet, and a file-wide `disabled={<word>}` read would silently follow a
 * rename of the wrong control's predicate. The anchor is the model option's own
 * test id, so the guard reads the row whose label ink it is actually about.
 */
const modelRow = (): string => {
	const match = SOURCE.match(
		/<Pressable[\s\S]*?modelOptionId\(model\.model_id\)[\s\S]*?<\/Pressable>/,
	);
	expect(match, "the model option row must render a Pressable").not.toBeNull();
	return match?.[0] ?? "";
};

/** The predicate the model row hands to its own `Pressable`'s `disabled`. */
const disabledPredicate = (): string => {
	const match = modelRow().match(/disabled=\{(\w+)\}/);
	expect(
		match,
		"the model row must pass a `disabled` predicate",
	).not.toBeNull();
	return match?.[1] ?? "";
};

describe("model sheet disconnected row", () => {
	it("drives the row's label ink from the row's own disabled predicate", () => {
		const predicate = disabledPredicate();
		expect(predicate).not.toBe("");
		/* One predicate, two uses — the ink and the press gate cannot disagree. */
		expect(modelRow()).toContain(
			`${predicate} ? CONTROL_DISABLED_INK : "text-ink"`,
		);
	});

	it("paints a disabled label with the kit's role, never the exempt ink", () => {
		/* The kit's constant, not a literal class: a literal here is the second
		 * spelling of a decision that already lives in `src/ui/variants.ts`. */
		expect(modelRow()).toContain("CONTROL_DISABLED_INK");
		const exempt = SOURCE.match(/text-ink-disabled/g) ?? [];
		expect(
			exempt,
			"the row's label must not borrow the exempt state ink",
		).toEqual([]);
	});
});

/** The effort rung row, as its own `<Pressable>` block (anchored on its id). */
const rungRow = (): string => {
	const match = SOURCE.match(
		/<Pressable[\s\S]*?effortRungId\(rung\)[\s\S]*?<\/Pressable>/,
	);
	expect(match, "the effort rung row must render a Pressable").not.toBeNull();
	return match?.[0] ?? "";
};

describe("the shared picker rows (pickers round 1)", () => {
	it("centres their trailing badges on the row instead of its top edge (D1)", () => {
		expect(modelRow()).toContain('<Badge label={badge} align="center" />');
		expect(rungRow()).toContain('<Badge label={badge} align="center" />');
		const home = readFileSync(
			fileURLToPath(new URL("../../home/home-pickers.tsx", import.meta.url)),
			"utf8",
		);
		expect(home).toContain('<Badge label={kind} align="center" />');
		expect(home).not.toMatch(/<Badge label=\{\w+\} \/>/);
	});

	it("paints only the selected rung's dot, keeping the slot (D5)", () => {
		// `bg-hairline` measured 1.23:1 dark / 1.44:1 light on `elevated`.
		expect(rungRow()).toContain('selected ? "bg-accent" : "bg-transparent"');
		expect(rungRow()).not.toContain('"bg-hairline"');
		expect(rungRow()).toContain("h-2 w-2 rounded-full");
	});

	it("caps a compact rung at the line and wraps its label and badge inside it (round 2 F1/Q5)", () => {
		/* A hugging rung kept RN's default `flexShrink: 0`, so `Среднее · По
		 *  умолчанию` at 320 pt / 200 % ran to x=358 in a 303 pt group and the
		 *  badge was clipped — the #325 failure again. */
		expect(rungRow()).toContain(
			'className={compact ? "max-w-full shrink" : undefined}',
		);
		expect(rungRow()).toContain('compact ? "flex-wrap" : null');
		expect(SOURCE).toContain('className="flex-row flex-wrap py-1"');
	});

	it("announces the rung as checked, not only selected (U9)", () => {
		expect(rungRow()).toContain("checked: selected");
		// The native state never reaches react-native-web; the web build reads
		// only the ARIA attribute (QA Q3).
		expect(rungRow()).toContain("aria-checked={selected}");
	});
});

describe("picks reach the frecency ledger", () => {
	it("records the session sheet's pick and the home/new-session picker's by model.selector", () => {
		const sessionSheet = SOURCE.slice(
			SOURCE.indexOf("export const SessionRunSettingsSheet"),
		);
		/* The ledger lookup keys on `ModelEntry.selector` (`model-picker-list`),
		 *  so recording a re-derived `provider/model_id` could make a pick vanish
		 *  from Recents (review round 1). Both hosts record `entry.selector`. */
		expect(sessionSheet).toContain(
			"void rememberModelSelection(entry.selector)",
		);
		expect(sessionSheet).not.toContain("rememberModelSelection(selectorOf(");
		const home = readFileSync(
			fileURLToPath(new URL("../../home/home-pickers.tsx", import.meta.url)),
			"utf8",
		);
		const picker = home.slice(home.indexOf("export const RunSettingsPicker"));
		expect(picker).toContain("void rememberModelSelection(entry.selector)");
		expect(picker).not.toContain("rememberModelSelection(selectorOf(");
		/* Both hosts share the ONE virtualised list sheet. */
		expect(sessionSheet).toContain("<ModelSheet");
		expect(picker).toContain("<ModelSheet");
	});
});

describe("the model list is the one scroller (review round 1 D1/D2)", () => {
	it("puts the fixed siblings in the SectionList header and drops the scroll-reveal search", () => {
		expect(SOURCE).toContain("ListHeaderComponent={header}");
		expect(SOURCE).toContain("ListFooterComponent={footer}");
		expect(SOURCE).toContain("flexGrow: 1, flexShrink: 1, minHeight: 0");
		/* #335's scroll-reveal path and its Sheet callback are retired: the
		 *  search is pinned from the first frame by the Sheet's `pinned` slot. */
		expect(SOURCE).not.toContain("modelSearchReached");
		expect(SOURCE).not.toContain("onBodyScroll");
	});

	it("enables sticky section headers on the SectionList", () => {
		expect(SOURCE).toContain("stickySectionHeadersEnabled={true}");
		expect(SOURCE).not.toContain("stickySectionHeadersEnabled={false}");
	});
});

const SHOW_ROUTE_SUBTITLE_RE = /\{showRoute \? \(/;
const RENDER_ITEM_ROUTE_RE =
	/section\.kind === "recents" \|\|\s*section\.kind === "results"/;
const HEADING_VIEW_CLASS_RE = /<View[\s\S]*?className="([^"]+)"/;
const PT_CLASS_RE = /(?:^|\s)pt-([\d.]+)/;
const PB_CLASS_RE = /(?:^|\s)pb-([\d.]+)/;
const SYMMETRIC_PAD_RE = /(?:^|\s)py-/;
const HEADING_MARGIN_RE = /(?:^|\s)(?:m|mt|my|mb|ml|me|mr|ms)-/;
const GAP_MARGIN_RE = /(?:^|\s)(?:m|mt|my)-/;
const MODEL_LEAD_GATE_RE = /!searching \|\| failed\s*\?\s*modelLead/;
const UNMUTED_SUMMARY_RE = /text-mono text-ink(?!-muted)/;

describe("model picker redesign (contract §3.9 name, route subtitles, sticky headers)", () => {
	it("paints `model.name` (not the reseller parity `label`) as primary and shares it with the accessible name", () => {
		expect(SOURCE).toContain("const primary = model.name || model.model_id;");
		const row = modelRow();
		expect(row).toContain("{primary}");
		expect(row).toContain("accessibilityLabel={");
		expect(row).not.toContain("model.label");
		expect(row).toContain("text-body-sm");
		/* 44 pt touch floor preserved even with a two-line row. */
		expect(row).toContain(
			'className="min-h-11 flex-row items-center gap-2 px-3 py-1.5"',
		);
	});

	it("shows the provider route subtitle only when showRoute is set and threads it through the memo row", () => {
		const row = modelRow();
		expect(row).toMatch(SHOW_ROUTE_SUBTITLE_RE);
		expect(row).toContain("{model.provider}");
		const listRow = SOURCE.slice(
			SOURCE.indexOf("const ModelListRow = memo("),
			SOURCE.indexOf("const ModelSectionHeading ="),
		);
		expect(listRow).toContain("showRoute = false");
		expect(listRow).toContain("showRoute={showRoute}");
		const renderItem = SOURCE.slice(
			SOURCE.indexOf("const renderItem = useCallback("),
			SOURCE.indexOf("if (!visible && !bodyMounted)"),
		);
		expect(renderItem).toMatch(RENDER_ITEM_ROUTE_RE);
	});

	it("draws grounded sticky headings on bg-elevated and NO heading for flat results", () => {
		const heading = SOURCE.slice(
			SOURCE.indexOf("const ModelSectionHeading ="),
			SOURCE.indexOf("const SectionGap ="),
		);
		expect(heading).toContain('section.kind === "results"');
		expect(heading).toContain("return null;");
		expect(heading).toContain("bg-elevated");
		expect(heading).toContain("accessibilityRole={ROLE.header}");
		expect(heading).toContain("String(section.data.length)");
		expect(heading).toContain('t("mobile.home.picker.recents")');
		/* Never the uppercase mono `SectionHeader` eyebrow style, and no physical edges. */
		expect(heading).not.toContain("SECTION_HEADER_LABEL_CLASS");
		expect(heading).not.toContain("uppercase");
		expect(heading).not.toContain("SectionHeader");
	});

	it("binds each sticky heading to its group with top-heavy padding and never a sticky margin", () => {
		/* Design round 1 D1: clear space above the label must exceed 2× the space
		 *  below it, and an `mt-*` on a sticky cell would open a transparent strip
		 *  above the stuck bar on iOS. */
		const heading = SOURCE.slice(
			SOURCE.indexOf("const ModelSectionHeading ="),
			SOURCE.indexOf("const SectionGap ="),
		);
		const classes = heading.match(HEADING_VIEW_CLASS_RE)?.[1] ?? "";
		const pt = Number(classes.match(PT_CLASS_RE)?.[1] ?? "0");
		const pb = Number(classes.match(PB_CLASS_RE)?.[1] ?? "0");
		expect(classes).toContain("min-h-8");
		expect(classes).toContain("bg-elevated");
		expect(classes).toContain("pt-3");
		expect(classes).toContain("pb-0");
		expect(pt).toBeGreaterThan(0);
		expect(pt).toBeGreaterThanOrEqual(2 * pb);
		/* No symmetric `py-*` shorthand, and no margin on the sticky bar. */
		expect(classes).not.toMatch(SYMMETRIC_PAD_RE);
		expect(classes).not.toMatch(HEADING_MARGIN_RE);
	});

	it("separates browse groups with a non-sticky section footer gap, never a leading separator or item separator", () => {
		const gap = SOURCE.slice(
			SOURCE.indexOf("const SectionGap ="),
			SOURCE.indexOf("type ModelListBodyProps"),
		);
		expect(gap).toContain('<View className="h-5 bg-elevated" />');
		expect(gap).not.toMatch(GAP_MARGIN_RE);
		const body = SOURCE.slice(
			SOURCE.indexOf("const ModelListBody ="),
			SOURCE.indexOf("type ModelSheetProps"),
		);
		/* Browse-only: `sectionGap={!searching}` keeps flat search spacing unchanged. */
		expect(body).toContain(
			"renderSectionFooter={sectionGap ? renderSectionFooter : undefined}",
		);
		expect(body).toContain('section.kind === "results"');
		expect(body).toContain("section === sections[sections.length - 1]");
		expect(body).not.toContain("ItemSeparatorComponent");
		/* RN also renders a global `SectionSeparatorComponent` as the LEADING
		 *  separator above each section's first row — between a sticky header and
		 *  its own group — so it is deliberately not used. */
		expect(body).not.toContain("SectionSeparatorComponent=");
		const sheet = SOURCE.slice(
			SOURCE.indexOf("export const ModelSheet ="),
			SOURCE.indexOf("const sameLock ="),
		);
		expect(sheet).toContain("<ModelListBody");
		expect(sheet).toContain("sectionGap={!searching}");
	});

	it("turns off Sheet's top fade over sticky headers and keeps the search box compact with its AT name", () => {
		const modelSheet = SOURCE.slice(
			SOURCE.indexOf("export const ModelSheet ="),
			SOURCE.indexOf("const sameLock ="),
		);
		expect(modelSheet).toContain("pinnedTopFade={false}");
		/* Duplicate `MODEL` eyebrow removed from ModelSheet's header; effort keeps its heading. */
		expect(modelSheet).not.toContain("label={headings.model}");
		expect(modelSheet).toContain("label={headings.effort}");
		expect(modelSheet).toContain("<View testID={modelTestID}>");
		const inputAt = modelSheet.lastIndexOf("<Input");
		const inputProps = modelSheet.slice(
			inputAt,
			modelSheet.indexOf("/>", inputAt),
		);
		expect(inputProps).toContain(
			'label={t("mobile.home.picker.model_search")}',
		);
		expect(inputProps).toContain("hideLabel");
		expect(inputProps).toContain(
			'placeholder={t("mobile.home.picker.model_search")}',
		);
		expect(inputProps).toContain("testID={CONTROL.homeModelSearch}");
	});

	it("steps summary, preface, effort and model lead aside while searching, keeps error visible, and keeps model lead when failed (R1-M1)", () => {
		const modelSheet = SOURCE.slice(
			SOURCE.indexOf("export const ModelSheet ="),
			SOURCE.indexOf("const sameLock ="),
		);
		expect(modelSheet).toContain('const searching = query.trim() !== "";');
		expect(modelSheet).toContain("!searching && summary !== null ?");
		expect(modelSheet).toContain("{!searching ? preface : null}");
		expect(modelSheet).toContain("!searching && effort !== null ?");
		/* Home's catalogue-read failure Alert + Retry live in `modelLead`; `failed`
		 *  keeps them mounted over stale rows while searching (code review R1-M1). */
		expect(modelSheet).toMatch(MODEL_LEAD_GATE_RE);
		/* The refused-change Alert is NOT gated on `!searching`. */
		const headerBlock = modelSheet.slice(
			modelSheet.indexOf("const header = ("),
			modelSheet.indexOf("const footer ="),
		);
		expect(headerBlock).toContain("{error !== null ? (");
		expect(headerBlock).not.toContain("!searching && error");
	});

	it("softens the summary to muted ink on one line and pads the header block above the first heading (design D1/D2)", () => {
		const modelSheet = SOURCE.slice(
			SOURCE.indexOf("export const ModelSheet ="),
			SOURCE.indexOf("const sameLock ="),
		);
		expect(modelSheet).toContain(
			'className={!searchable ? undefined : searching ? "pt-3" : "pt-3 pb-4"}',
		);
		const summary = modelSheet.slice(
			modelSheet.indexOf("!searching && summary !== null ?"),
			modelSheet.indexOf("{error !== null ? ("),
		);
		expect(summary).toContain('className="font-mono text-mono text-ink-muted"');
		expect(summary).toContain("numberOfLines={1}");
		expect(summary).not.toMatch(UNMUTED_SUMMARY_RE);
	});
});
