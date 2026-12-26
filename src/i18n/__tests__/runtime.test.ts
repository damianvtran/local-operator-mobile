import { afterEach, describe, expect, it } from "vitest";

import {
	activeDirection,
	activeLocale,
	catalogueLocaleFor,
	directionFor,
	NOT_YET_SHIPPED_LOCALES,
	normalizeLocaleTag,
	preferredLocale,
	renderFor,
	resetLocaleSource,
	SHIPPED_LOCALES,
	SUPPORTED_LOCALES,
	setLocaleSource,
	t,
} from "@/i18n";

/** A rendered value that still looks like a key is a missing translation. */
const KEY_SHAPE = /^mobile\./;

afterEach(() => {
	resetLocaleSource();
});

describe("the locale source", () => {
	it("is English before any config frame, so a cold start renders source", () => {
		expect(preferredLocale()).toBeNull();
		expect(activeLocale()).toBe("en");
		expect(t("mobile.home.greeting")).toBe("What can I help you with today?");
	});

	it("reads the relay's resolved tag through the registered source", () => {
		setLocaleSource(() => "en-GB");
		expect(preferredLocale()).toBe("en-GB");
		expect(activeLocale()).toBe("en");
	});

	it("normalizes the shapes a relay or an alias may send", () => {
		expect(normalizeLocaleTag("en_us")).toBe("en-US");
		expect(normalizeLocaleTag("EN")).toBe("en");
		expect(normalizeLocaleTag(" ur_pk ")).toBe("ur-PK");
		expect(normalizeLocaleTag("zh_hans")).toBe("zh-Hans");
		expect(normalizeLocaleTag("pt_BR")).toBe("pt-BR");
		expect(normalizeLocaleTag("ar_EG")).toBe("ar-EG");
		expect(normalizeLocaleTag("ko_KR")).toBe("ko-KR");
		expect(normalizeLocaleTag("uk_UA")).toBe("uk-UA");
		expect(normalizeLocaleTag("UK")).toBe("uk");
		expect(normalizeLocaleTag("")).toBeNull();
		expect(normalizeLocaleTag("123")).toBeNull();
		expect(normalizeLocaleTag(null)).toBeNull();
		expect(normalizeLocaleTag(undefined)).toBeNull();
	});

	it("keeps recognition separate from shipping", () => {
		/* Recognition and shipping are different questions: recognition is "is
		 * this a language in the programme manifest" (`SUPPORTED_LOCALES`) and
		 * "does it normalize as a tag" (`normalizeLocaleTag`), while shipping is
		 * "does this build render copy for it" (`SHIPPED_LOCALES` /
		 * `catalogueLocaleFor`). `pt`, `ar`, `ko` and `uk` are now SUPPORTED and
		 * SHIPPED, so they normalize and resolve to their own catalogues below
		 * (regional tags such as `pt-BR` and `ar-SA` resolve via their primary
		 * subtag); `de` (German) is genuinely UNSUPPORTED — never in the
		 * programme — and normalizes as a tag while also answering null for a
		 * catalogue. */
		expect(SUPPORTED_LOCALES).toEqual([
			"en",
			"fr",
			"es",
			"zh-CN",
			"ru",
			"vi",
			"ur",
			"hi",
			"ar",
			"ko",
			"pt",
			"uk",
		]);
		expect(SUPPORTED_LOCALES).toContain("pt");
		expect(SUPPORTED_LOCALES).toContain("ar");
		expect(SUPPORTED_LOCALES).toContain("ko");
		expect(SUPPORTED_LOCALES).toContain("uk");
		expect(NOT_YET_SHIPPED_LOCALES).toEqual([]);
		expect(catalogueLocaleFor("de")).toBeNull();
		/* `pt_BR` normalizes to `pt-BR` by shape; with `pt` shipped,
		 * primary-subtag fallback resolves `pt-BR`/`pt-PT` to `pt`. */
		expect(catalogueLocaleFor("pt")).toBe("pt");
		expect(catalogueLocaleFor("pt-BR")).toBe("pt");
		expect(catalogueLocaleFor("pt-PT")).toBe("pt");
		expect(catalogueLocaleFor("ar")).toBe("ar");
		expect(catalogueLocaleFor("ar-SA")).toBe("ar");
		expect(catalogueLocaleFor("ko")).toBe("ko");
		expect(catalogueLocaleFor("ko-KR")).toBe("ko");
		/* `uk_UA` normalizes to `uk-UA` by shape; both `uk` and `uk-UA`
		 * resolve to the canonical `uk` catalogue via primary subtag. */
		expect(catalogueLocaleFor("uk")).toBe("uk");
		expect(catalogueLocaleFor("uk-UA")).toBe("uk");
		expect(catalogueLocaleFor("ur")).toBe("ur");
		expect(catalogueLocaleFor("fr")).toBe("fr");
		expect(catalogueLocaleFor("fr-FR")).toBe("fr");
		/* `es` now SHIPS: it answers with its own catalogue, and a regional tag
		 * resolves to it. This is the assertion whose absence let the flip rest on
		 * the audit rather than on the runtime. */
		expect(catalogueLocaleFor("es")).toBe("es");
		expect(catalogueLocaleFor("es-419")).toBe("es");
		expect(catalogueLocaleFor("zh-CN")).toBe("zh-CN");
		/* `ru` now SHIPS too — the fourth flip, on the same assertion. */
		expect(catalogueLocaleFor("ru")).toBe("ru");
		/* `vi`, the fifth flip: asserted on the path a relay tag actually takes,
		 * including a regional tag, rather than inferred from the list. */
		expect(catalogueLocaleFor("vi")).toBe("vi");
		expect(catalogueLocaleFor("vi-VN")).toBe("vi");
		expect(catalogueLocaleFor("hi")).toBe("hi");
		/* `zh-Hans` is NOT aliased to `zh-CN` today — asserted as the honest
		 * current behaviour rather than assumed: a script subtag is not a region.
		 */
		expect(catalogueLocaleFor("zh-Hans")).toBeNull();
		expect(catalogueLocaleFor("en-US")).toBe("en");
		expect(SHIPPED_LOCALES).toEqual([
			"en",
			"fr",
			"es",
			"zh-CN",
			"ru",
			"vi",
			"hi",
			"ur",
			"ar",
			"ko",
			"pt",
			"uk",
		]);
	});
});

describe("the English floor", () => {
	it("renders English source for an unsupported preference with no catalogue", () => {
		/* German (`de`) is never in the programme: it exercises the fallback
		 * path permanently rather than only until a pending wave ships. The
		 * reader gets the English sentence, not a key and not an empty string. */
		setLocaleSource(() => "de");
		expect(activeLocale()).toBe("en");
		expect(t("mobile.home.greeting")).toBe("What can I help you with today?");
		expect(t("mobile.schedules.count.wakes", { count: 2 })).toBe("2 wakes");
	});

	it("renders shipped ar, ko, pt and uk catalogues for primary and regional tags", () => {
		/* All four are now in `SHIPPED_LOCALES`: regional tags resolve to their
		 * primary-subtag catalogue and render audited copy rather than English. */
		const expectations: ReadonlyArray<readonly [string, string, string]> = [
			["ar", "ar", "ar"],
			["ar-EG", "ar", "ar"],
			["ko", "ko", "ko"],
			["ko-KR", "ko", "ko"],
			["pt", "pt", "pt"],
			["pt-BR", "pt", "pt"],
			["uk", "uk", "uk"],
			["uk-UA", "uk", "uk"],
			["uk_UA", "uk", "uk"],
		];
		for (const [tag, locale] of expectations) {
			setLocaleSource(() => tag);
			expect(activeLocale()).toBe(locale);
			const rendered = t("mobile.home.greeting");
			expect(rendered).not.toBe("What can I help you with today?");
			expect(rendered.length).toBeGreaterThan(0);
			expect(KEY_SHAPE.test(rendered)).toBe(false);
		}
		/* Portuguese plural rules select `one` at 0, not English `other`. */
		const ptZero = renderFor(
			"mobile.schedules.count.wakes",
			{ count: 0 },
			"pt",
		);
		expect(ptZero).not.toBe("0 wakes");
		expect(ptZero.length).toBeGreaterThan(0);
	});

	it("formats an English fallback with ENGLISH plural rules", () => {
		/* Any tag the shipped set does not resolve reaches the English floor,
		 * and `renderFor` formats that English source with ENGLISH plural rules
		 * (never the preference's). `de` is permanently unsupported so this
		 * assertion stays valid after `pt` ships; the French plural tests below
		 * prove the selector itself is live for a shipped non-English catalogue. */
		setLocaleSource(() => "de");
		expect(activeLocale()).toBe("en");
		expect(renderFor("mobile.schedules.count.wakes", { count: 0 }, "de")).toBe(
			"0 wakes",
		);
		/* And through `t()`, on the path a relay tag actually takes: the same
		 * unsupported tag renders English TEXT with English rules. */
		expect(t("mobile.schedules.count.wakes", { count: 21 })).toBe("21 wakes");
		expect(t("mobile.projects.sessions.count", { count: 1 })).toBe("1 session");
	});

	it("renders the shipped Spanish catalogue, not English source", () => {
		setLocaleSource(() => "es");
		expect(activeLocale()).toBe("es");
		expect(t("mobile.home.greeting")).toBe("¿En qué te puedo ayudar hoy?");
		expect(t("mobile.projects.stale_badge")).toBe("progreso obsoleto");
	});

	it("never renders a key name or an empty string for a real key", () => {
		for (const rendered of [
			t("mobile.home.greeting"),
			t("mobile.projects.stale_badge"),
			t("mobile.schedules.empty.title"),
			t("mobile.account_routing.save"),
		]) {
			expect(rendered).not.toMatch(KEY_SHAPE);
			expect(rendered.trim().length).toBeGreaterThan(0);
		}
	});
});

describe("a shipped translation", () => {
	it("renders the French catalogue for a French preference", () => {
		setLocaleSource(() => "fr");
		expect(activeLocale()).toBe("fr");
		/* The French catalogue's own line, U+202F before the question mark
		 * included — the typography is part of the translation, not a nicety
		 * applied later. */
		expect(t("mobile.home.greeting")).toBe(
			"Comment puis-je vous aider aujourd’hui\u202f?",
		);
		expect(t("mobile.schedules.count.wakes", { count: 2 })).toBe("2 réveils");
		/* A `fr-FR` relay tag resolves to the same catalogue as `fr`. */
		setLocaleSource(() => "fr-FR");
		expect(activeLocale()).toBe("fr");
	});

	it("formats a French plural with FRENCH categories", () => {
		setLocaleSource(() => "fr");
		/* The categories the French style guide fixes: `one` covers 0 and 1, `many`
		 * is the exact-multiple-of-10^6 case, `other` is everything else. English has
		 * no `many` arm, so a message formatted with English rules would render the
		 * `other` text for a million — this asserts the SOURCE locale is used, not
		 * the reader's. `#` renders through `String(n)` (see `messages.ts`), so the
		 * million has no grouping separator. */
		expect(t("mobile.schedules.count.wakes", { count: 0 })).toBe("0 réveil");
		expect(t("mobile.schedules.count.wakes", { count: 1 })).toBe("1 réveil");
		expect(t("mobile.schedules.count.wakes", { count: 2 })).toBe("2 réveils");
		expect(t("mobile.schedules.count.wakes", { count: 1_000_000 })).toBe(
			"1000000 de réveils",
		);
		/* A message with no plural still comes from the French catalogue. */
		expect(t("mobile.schedules.state.waiting")).toBe("en attente");
	});

	it("agrees each count with the number its French sentence is about", () => {
		setLocaleSource(() => "fr");
		/* TWO SENTENCES, ONE RULE. French noun agreement follows the number the
		 * sentence STARTS with, not the total after "sur": « 1 jalon sur 3 », not
		 * « 1 jalons sur 3 ». Both of these shipped ungrammatical at 1 and 0 —
		 * milestones.count had no plural machinery at all, and truncated pluralized
		 * nothing while printing the bare noun — so each now pluralizes the count it
		 * actually agrees with, with French `one`/`many`/`other` (0 and 1 are `one`
		 * in French CLDR, 10^6 is `many`). Every parameter survives the change. */
		expect(
			t("mobile.projects.milestones.count", { completed: 0, total: 3 }),
		).toBe("0 jalon sur 3");
		expect(
			t("mobile.projects.milestones.count", { completed: 1, total: 3 }),
		).toBe("1 jalon sur 3");
		expect(
			t("mobile.projects.milestones.count", { completed: 2, total: 3 }),
		).toBe("2 jalons sur 3");
		expect(
			t("mobile.projects.milestones.count", {
				completed: 1_000_000,
				total: 3,
			}),
		).toBe("1000000 de jalons sur 3");
		expect(
			t("mobile.schedules.truncated", {
				shown: 1,
				total: 3,
				family: "wakes",
			}),
		).toBe("Affichage de 1 conversation sur 3 avec des réveils.");
		expect(
			t("mobile.schedules.truncated", {
				shown: 2,
				total: 3,
				family: "monitors",
			}),
		).toBe("Affichage de 2 conversations sur 3 avec des surveillances.");
	});

	it("leaves the English source byte-identical for the same keys", () => {
		/* The per-locale work must not touch English. Compared through `renderFor`
		 *  with a null preference, so the assertion cannot drift with the active
		 *  locale of whatever test ran before it. */
		expect(
			renderFor(
				"mobile.projects.milestones.count",
				{ completed: 1, total: 3 },
				null,
			),
		).toBe("1 of 3 milestones");
		expect(
			renderFor(
				"mobile.projects.milestones.count",
				{ completed: 2, total: 3 },
				null,
			),
		).toBe("2 of 3 milestones");
		expect(
			renderFor(
				"mobile.schedules.truncated",
				{ shown: 1, total: 3, family: "wakes" },
				null,
			),
		).toBe("Showing 1 of 3 conversations with wakes.");
		expect(
			renderFor("mobile.schedules.count.monitors", { count: 2 }, null),
		).toBe("2 monitors");
	});
});

describe("direction", () => {
	it("is rtl for Urdu and Arabic in every spelling the relay may send", () => {
		expect(directionFor("ur")).toBe("rtl");
		expect(directionFor("ur-PK")).toBe("rtl");
		expect(directionFor("ur_IN")).toBe("rtl");
		expect(directionFor("UR")).toBe("rtl");
		expect(directionFor("ar")).toBe("rtl");
		expect(directionFor("ar-SA")).toBe("rtl");
		expect(directionFor("ar_EG")).toBe("rtl");
		expect(directionFor("AR")).toBe("rtl");
	});

	it("is ltr for LTR locales, unclaimed RTL tags and an absent tag", () => {
		expect(directionFor("en")).toBe("ltr");
		expect(directionFor("fr")).toBe("ltr");
		expect(directionFor("en-GB")).toBe("ltr");
		expect(directionFor(null)).toBe("ltr");
		expect(directionFor("")).toBe("ltr");
		/* Korean, Portuguese and Ukrainian are LTR targets (pending or shipped). */
		expect(directionFor("ko")).toBe("ltr");
		expect(directionFor("ko-KR")).toBe("ltr");
		expect(directionFor("pt")).toBe("ltr");
		expect(directionFor("pt-BR")).toBe("ltr");
		expect(directionFor("uk")).toBe("ltr");
		expect(directionFor("uk-UA")).toBe("ltr");
		expect(directionFor("uk_UA")).toBe("ltr");
		/* Unclaimed RTL scripts (Hebrew, Persian) stay `ltr`: not in RTL_LANGUAGES. */
		expect(directionFor("he")).toBe("ltr");
		expect(directionFor("fa")).toBe("ltr");
	});

	it("follows the ACTIVE catalogue: shipped Urdu and Arabic are rtl, LTR tags are ltr", () => {
		expect(activeDirection()).toBe("ltr");
		setLocaleSource(() => "ur");
		expect(directionFor("ur")).toBe("rtl");
		expect(activeDirection()).toBe("rtl");
		/* Shipped Arabic renders its own catalogue and activates RTL layout. */
		setLocaleSource(() => "ar");
		expect(activeLocale()).toBe("ar");
		expect(directionFor("ar")).toBe("rtl");
		expect(activeDirection()).toBe("rtl");
		/* `pt`, `uk` and `de` are LTR either way (`pt`/`uk` stay `ltr` once shipped). */
		setLocaleSource(() => "pt");
		expect(directionFor("pt")).toBe("ltr");
		expect(activeDirection()).toBe("ltr");
		setLocaleSource(() => "uk_UA");
		expect(preferredLocale()).toBe("uk-UA");
		expect(activeLocale()).toBe("uk");
		expect(directionFor("uk")).toBe("ltr");
		expect(activeDirection()).toBe("ltr");
		setLocaleSource(() => "de");
		expect(activeDirection()).toBe("ltr");
	});
});
