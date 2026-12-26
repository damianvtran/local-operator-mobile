import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { NOT_YET_SHIPPED_LOCALES } from "../locale";

/**
 * docs/i18n.md bans manual bidi control characters in catalogue values: an
 * invisible `U+202B` is unreviewable and breaks searching, and direction belongs
 * to layout. ONE recorded exception exists (programme manager ruling, M3 S2a):
 * in the RTL locales (`ur` and `ar`), four own-tunnel keys wrap the literal
 * `http://` / `https://` scheme in LRI…PDI (`U+2066`/`U+2069`). Without the
 * isolate CoreText's RTL paragraph reorders the token to `//:http` (confirmed by
 * the ur round-2 audit; Arabic reorders Latin schemes the same way), and mobile
 * `src/i18n` has no whole-string isolate wrap that could fix it at the layout
 * layer instead.
 *
 * This file is the enforcement the doc points at: it keeps the exception from
 * spreading. For every covered RTL locale, any bidi control in any value outside
 * the four keys fails, and inside them the only permitted controls are an LRI
 * immediately before `http://` / `https://` and a PDI immediately after it.
 * `ur` is swept on disk now; `ar` is included in the rule and its pure negative
 * controls now, and its on-disk catalogue sweep is bound to `ar` leaving
 * `NOT_YET_SHIPPED_LOCALES` (non-vacuously: the `else` branch registers the full
 * directory checks with no skip/return the moment integration activates `ar`).
 * The mutated-copy cases below run for BOTH locales right now and are permanent
 * negative controls proving the checker sees violations. `own_tunnel.insecure_hint`
 * names `http` too but is deliberately NOT a fifth key: its bare `http` has no
 * `://` to reorder, so a copy change that gives it `http://` must add it here
 * (with its isolate).
 */

/** LRM, RLM, LRE/RLE/PDF/LRO/RLO, LRI/RLI/FSI/PDI, ALM. */
const BIDI_CONTROL = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\u061C]/u;

/** The four keys the exception covers; everything else stays control-free. */
const SCHEME_ISOLATE_KEYS = new Set([
	"mobile.computers.own_tunnel.insecure_allow",
	"mobile.computers.own_tunnel.insecure_allowed",
	"mobile.computers.own_tunnel.insecure_off_help",
	"mobile.computers.own_tunnel.unencrypted_body",
]);

/** The exact permitted wrap: LRI, the scheme, PDI. */
const SCHEME_ISOLATE = /\u2066https?:\/\/\u2069/gu;

type Catalogue = Record<string, string>;

/** Keys (with the offending value) that break the rule; empty means clean. */
export const bidiViolations = (catalogue: Catalogue): string[] =>
	Object.entries(catalogue)
		.filter(([key, value]) => {
			const rest = SCHEME_ISOLATE_KEYS.has(key)
				? value.replace(SCHEME_ISOLATE, "")
				: value;
			return BIDI_CONTROL.test(rest);
		})
		.map(([key, value]) => `${key}: ${JSON.stringify(value)}`);

/** Every value file of `locale` (`.context.json` sidecars carry notes, not copy). */
const catalogueFor = (locale: string): Catalogue => {
	const dir = new URL(`../catalogues/${locale}/`, import.meta.url);
	const merged: Catalogue = {};
	for (const file of readdirSync(dir)) {
		if (!file.endsWith(".json") || file.endsWith(".context.json")) continue;
		Object.assign(
			merged,
			JSON.parse(readFileSync(new URL(file, dir), "utf8")) as Catalogue,
		);
	}
	return merged;
};

const en = catalogueFor("en");
const NON_EXCEPTION_KEY = "mobile.computers.own_tunnel.password_for";
const EXCEPTION_KEY = "mobile.computers.own_tunnel.insecure_allow";

for (const locale of ["ur", "ar"] as const) {
	const pending = (NOT_YET_SHIPPED_LOCALES as readonly string[]).includes(
		locale,
	);

	describe(`bidi controls for ${locale} (docs/i18n.md exception)`, () => {
		/* Pure negative controls run for BOTH locales now, against English base
		 * strings, so `ar`'s checker is proven before its catalogue exists. */
		it(`${locale} negative control: a control in a non-exception value is caught`, () => {
			const base = en[NON_EXCEPTION_KEY];
			expect(base).toBeDefined();
			const wrapped = `\u2066${base}\u2069`;
			expect(bidiViolations({ [NON_EXCEPTION_KEY]: wrapped })).toEqual([
				`${NON_EXCEPTION_KEY}: ${JSON.stringify(wrapped)}`,
			]);
			expect(bidiViolations({ x: "\u200Fabc" })).toHaveLength(1);
			expect(bidiViolations({ x: "abc\u061C" })).toHaveLength(1);
		});

		it(`${locale} negative control: inside an exception key, only LRI + scheme + PDI passes`, () => {
			const at = (value: string) => bidiViolations({ [EXCEPTION_KEY]: value });
			expect(at("a \u2066http://\u2069 b \u2066https://\u2069")).toEqual([]);
			// Wrapping more than the scheme.
			expect(at("a \u2066http://example\u2069 b")).toHaveLength(1);
			// A different isolate (FSI) or an embedding.
			expect(at("a \u2068http://\u2069 b")).toHaveLength(1);
			expect(at("a \u202Ahttp://\u202C b")).toHaveLength(1);
			// An unpaired LRI, or a stray mark elsewhere in the value.
			expect(at("a \u2066http:// b")).toHaveLength(1);
			expect(at("\u200Fa \u2066http://\u2069 b")).toHaveLength(1);
		});

		if (pending) {
			it(`${locale} has no catalogue directory while still listed in NOT_YET_SHIPPED_LOCALES`, () => {
				// Guards phase-1 state: a drafted `ar/` directory must ship through
				// the activation change (leaving NOT_YET_SHIPPED_LOCALES), which then
				// registers the full sweep below on that very run.
				expect(
					existsSync(new URL(`../catalogues/${locale}/`, import.meta.url)),
				).toBe(false);
			});
		} else {
			const catalogue = catalogueFor(locale);

			it(`no ${locale} value carries a bidi control outside the scheme-isolate exception`, () => {
				expect(bidiViolations(catalogue)).toEqual([]);
			});

			it(`the ${locale} premise: each exception key really isolates its scheme (the exception is in use)`, () => {
				for (const key of SCHEME_ISOLATE_KEYS) {
					expect(catalogue[key], key).toMatch(SCHEME_ISOLATE);
				}
			});

			it(`negative control on ${locale} copy: a control in another ${locale} value is caught`, () => {
				expect(catalogue[NON_EXCEPTION_KEY]).toBeDefined();
				const wrapped = `\u2066${catalogue[NON_EXCEPTION_KEY]}\u2069`;
				expect(
					bidiViolations({
						...catalogue,
						[NON_EXCEPTION_KEY]: wrapped,
					}),
				).toEqual([`${NON_EXCEPTION_KEY}: ${JSON.stringify(wrapped)}`]);
			});
		}
	});
}
