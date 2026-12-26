/**
 * Text direction, resolved in ONE place so the later RTL pass has one thing to
 * read.
 *
 * WHAT CONSUMES THE ANSWER. `app/_layout.tsx` reads it once, per config frame,
 * and puts it on the root view (`direction` is a Yoga style, so it is live) and —
 * through `src/ui/direction.tsx` — on the document for the web build. The same
 * module gives components the two things a CSS direction cannot express: the
 * mirrored back icon (`src/ui/components/back-icon.tsx`) and the mixed-content
 * isolation used by code blocks and command blocks. `directionFor` stays a pure
 * function of a tag so a test can pin the resolver without a store.
 *
 * `I18nManager.forceRTL` is NOT the mechanism and must not become one: it needs
 * an app RESTART, and this language arrives live from the relay's config frame —
 * a reader whose computer switched to Urdu would see the copy change and the
 * layout stay English until they quit the app.
 *
 * OUT OF SCOPE, deliberately, and recorded in `docs/i18n.md`: the conversations
 * drawer's physical slide, the table's physical scroll metrics, and native
 * iOS/Android layout, which this host cannot run.
 *
 * `ur` AND `ar` ARE THE RTL CLAIMS. Urdu and Arabic are the programme's
 * right-to-left targets, so `directionFor` answers `rtl` for their primary
 * subtags and `ltr` for Hebrew, Persian or any other language this build has
 * not claimed, including the LTR targets `ko`, `pt` and `uk` (pending or
 * shipped). The alias set is the one the core's `locale_direction`
 * normalizes (`ur_PK`, `ur_IN` → `ur`, `ar_EG` → `ar-EG`), which
 * `normalizeLocaleTag` already handles, so the check is on the primary subtag.
 *
 * An unknown or absent tag is `ltr`: direction is never the place to fail a
 * render, and every non-RTL locale is left-to-right.
 */

import { activeLocale, normalizeLocaleTag } from "./locale";

export type TextDirection = "rtl" | "ltr";

/**
 * Primary subtags this build can lay out right-to-left once their catalogue is
 * active. `activeDirection` binds to `activeLocale()` (a shipped catalogue
 * locale), so an unshipped `ar` preference still renders English and stays
 * `ltr` until `ar` ships.
 */
const RTL_LANGUAGES: ReadonlySet<string> = new Set(["ur", "ar"]);

/**
 * `rtl` for Urdu or Arabic (any region or script), `ltr` for everything else —
 * including an absent tag, which is the pre-connection state.
 */
export function directionFor(tag: string | null | undefined): TextDirection {
	const normalized = normalizeLocaleTag(tag);
	if (normalized === null) return "ltr";
	const primary = normalized.split("-")[0];
	return primary !== undefined && RTL_LANGUAGES.has(primary) ? "rtl" : "ltr";
}

/**
 * The direction of the copy that will actually render.
 *
 * Bound to the ACTIVE catalogue, not the raw preference: a preference this
 * build cannot render yet (such as `ar` while Arabic is still pending) lands on
 * English source, and laying English out RTL would be worse than not mirroring
 * at all. This answers `rtl` when the active catalogue is `ur` or `ar` and `ltr`
 * otherwise (including `ko`, `pt` and `uk`, which are LTR both while pending
 * and once shipped) — so the day `ar` joins `SHIPPED_LOCALES` and its
 * catalogue lands, an Arabic preference flips to `rtl` here with no call-site
 * change, which is the whole point of keeping the resolver in one place.
 */
export function activeDirection(): TextDirection {
	return directionFor(activeLocale());
}
