import { t } from "@/i18n";
import { ROW_STATUS_KEY } from "@/ui/components/list-row-status";
import { TYPE_STEPS } from "@/ui/tokens.gen";
import type { ListRowAttention } from "@/ui/variants";

/**
 * The session row's metadata line: which of its two fields is painted, and how
 * much of each.
 *
 * **Why the painted string is decided here, and not by `ellipsizeMode`.** The
 * line used to ask the platform to elide each field from the HEAD
 * (`ellipsizeMode="head"`) and trust the answer. React Native honours that on
 * iOS and Android. `react-native-web@0.21.3` does not read the prop at all — it
 * appears nowhere in its `Text` prop filter and nowhere in its bundle — so the
 * web build, which is the build the capture harness and every design round
 * looks at, elided from the TAIL instead: the model read `anthropic/claude-opu…`
 * (the vendor, identical on every row of that provider) and the path
 * `~/workspace/clients/m…` (the head, identical on every row of that folder).
 * The direction is decided by WHAT THE FIELD IS, and the two fields decide
 * differently on purpose (D26, review round 5, and R-3, 2026-10-03):
 *
 *  - **The model keeps its TAIL** — the name after the slash. `anthropic/`
 *    names a vendor, `…claude-opus-5` names a model (D26: "the PREFIX is the
 *    part that goes").
 *  - **The working directory keeps its HEAD** — R-3 reversed D26's original
 *    choice for the path on a rendered frame: the row showed the title with its
 *    head intact (`Refactor the payment reconciliation worker an…`) beside a
 *    path keeping its tail (`…pelines/nightly-reconciliation`), TWO different
 *    truncation directions inside one row, and the head of a path (`~/work/…`)
 *    is the part a reader scans for. Both text fields of the row now elide the
 *    TAIL; only the model, an identifier rather than prose, keeps its name-end.
 *    The FIT stays D26's: same floor, same min, same order of yielding — this
 *    is the direction of the painted string only.
 *
 * **The same arithmetic has a second consumer** (`tailFit`): the conversations
 * pane's switcher paints a route label — an identifier whose PREFIX is the same
 * on every loopback session and whose port is the part that differs — so it
 * keeps its tail too, and the fit is the model's minus the provider-prefix
 * step. Which characters paint is a string decision for the same reason: the
 * web build must not leave it to a prop react-native-web does not read.
 *
 * **Widths are summed per glyph, and a glyph the face cannot draw is not free.**
 * There is no cross-platform way to measure a text's own content width, so the
 * budget below is arithmetic — but arithmetic over the GLYPHS, not over the
 * string's length: `textWidthDp` charges every glyph what the shipped face
 * actually advances it, and charges a glyph the face has no coverage for what the
 * fallback face will spend on it (see `FALLBACK_ADVANCE_EM`). A line that
 * under-counts its own width is a line the web build clamps against the painted
 * string's own direction; the estimate is floored to whole glyphs so the arithmetic
 * errs inside the box rather than outside it.
 *
 * `numberOfLines={1}` and each field's `ellipsizeMode` (path `tail`, model `head`)
 * stay on the elements as the mop-up, and on iOS/Android each flag is the direction
 * its string already has.
 */

/** The advance of every glyph the mono face COVERS, in em.
 *
 *  JetBrains Mono advances 600/1000 em, and the shipped face measures exactly
 *  that: `anthropic/claude-opus-5`, 23 characters, is 165.61 dp at a 12 px size —
 *  7.2 dp each, or 0.600 em. This is the measured advance and NOT a margin; what
 *  keeps a painted string inside its box is that the budget is floored to whole
 *  glyphs and that `numberOfLines`/`ellipsizeMode` catch anything the estimate
 *  still gets wrong. */
const MONO_ADVANCE_EM = 0.6;

/** What a glyph the face CANNOT draw costs instead.
 *
 *  JetBrains Mono has no CJK coverage — `文`, `日` and `あ` all resolve to gid 0
 *  — so those glyphs are drawn from a fallback face at a full-width advance that
 *  a 600/1000 em monospace cannot express. Counting them at the Latin advance
 *  under-states such a line by 1.67x, and an under-stated line is one the web
 *  build clamps from its tail. One em is the honest figure for a full-width
 *  glyph, and it errs wide rather than narrow. */
const FALLBACK_ADVANCE_EM = 1;

/** The scripts the shipped face has no coverage for, plus emoji, which is drawn
 *  from a colour font and is never one Latin advance wide. */
const WIDE_GLYPH =
	/[\u1100-\u115F\u2E80-\u303F\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE10-\uFE1F\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]|\p{Extended_Pictographic}/u;

/** `gap-2` in the shipped spacing layer, in dp.
 *
 *  `theme.css` registers `--spacing: 4px` and `metro.config.js` fixes native's
 *  rem at 16, so this unit is a flat 4 px and does NOT follow the reader's text
 *  size: `gap-2` is 8 dp at 100 % and at 200 %, on both platforms. Reserving
 *  `8 x scale` here over-reserved 8 dp at 200 % — one glyph of the model's room —
 *  which is enough to keep a model that should fit (review round 2, R2-2). */
const META_GAP_DP = 8;

/**
 * How much of the line the working directory is GUARANTEED, in characters.
 *
 * Ten characters of `text-mono-sm` is a folder name — `~/workspace` is eleven —
 * which is the shortest fragment that still names where the session is. It is
 * expressed in characters rather than dp because that is the unit the reader
 * reads in: the same 72 dp holds half as many of them at 200 %.
 */
export const META_PATH_FLOOR_CHARS = 10;

/**
 * How short a painted model label may become before it stops naming anything: an
 * ellipsis plus six characters, `…opus-5`.
 *
 * It applies to a label that had to be ELIDED. A name that fits its box whole is
 * painted whatever its length — `o3` and `gpt-4` are complete names, and a
 * length gate over the painted label dropped them at every width and scale
 * (review round 2, R2-1).
 */
export const MODEL_MIN_CHARS = 7;

/** The ellipsis is ONE code point (U+2026), so it costs exactly one glyph. */
const ELLIPSIS = "…";

/** One glyph of `text-mono-sm`, in dp, at the reader's own text scale. */
export const charWidthDp = (scale: number): number =>
	TYPE_STEPS["mono-sm"].size * scale * MONO_ADVANCE_EM;

/**
 * The dp the cwd is GUARANTEED on the meta line: the floor above, in the units the
 * flex box needs.
 *
 * Exported so the boilerplate the row puts on the field and the budget this module
 * fits its string into are the SAME number: two definitions of the floor is how a
 * painted string and its box drift apart.
 */
export const metaPathFloorDp = (scale: number): number =>
	META_PATH_FLOOR_CHARS * charWidthDp(scale);

/** The inline cwd's shrink factor: small, so the model yields first (see
 *  `metaPathBox`, PR #252 agent review R1-2). */
export const META_PATH_INLINE_SHRINK = 0.01;

/**
 * The working directory's flex box. The cwd takes the remainder of its line and,
 * on its OWN line, never gives up a dp of its floor (design round 5, D26): the
 * floor is the basis and `flexShrink: 0`, so a shortfall falls on the model,
 * which `metaLineFor` has already fitted to what the floor leaves.
 *
 * SHARING LINE 2 WITH THE MARKS (`inline`, TestFlight 883 D6) the floor can no
 * longer be guaranteed: the marks are `shrink-0` and come first, so above 100 %
 * text (inline runs up to `LARGE_TEXT_SCALE`, 1.4) a row with approval + agents +
 * todos takes ~250 pt of a 320 pt drawer's ~264 pt line, and a floor of
 * `metaPathFloorDp(1.4)` = 100.8 pt pushed the cwd past the pane edge (PR #245
 * agent review R1-R1, design round 1 D13). So inline, the cwd SHRINKS
 * (`flexShrink` > 0, weighed below): it is the lowest-priority text on the row, and its painted
 * string is already fitted to the measured line by `metaLineFor` (which drops
 * the model first and, below one glyph, paints nothing), so the box can only
 * clip what was going to be elided anyway. The basis stays the floor, so a line
 * with room for it lays out exactly as before.
 *
 * HOW MUCH it shrinks (PR #252 agent review R1-2). Yoga splits a deficit by
 * `flexShrink × basis`, so at `flexShrink: 1` a model whose width the advance
 * table under-counted (the drawer measured a 14 % miss on hostnames) would share
 * the overflow with the cwd by basis, when the model is the item that yields
 * first. At `META_PATH_INLINE_SHRINK` (0.01) the cwd weighs ~1 dp against the
 * model's whole basis, so the model absorbs a mis-estimate almost entirely.
 * A cwd ALONE on the line still takes all of its deficit: Yoga sizes a shrinking
 * child as `basis + deficit × (its weight / the line's total weight)`, and its
 * "floor the total to 1" clamp never fires for shrink because the total is
 * accumulated negated (`FlexLine.cpp`, `totalFlexShrinkScaledFactors`). On web,
 * where CSS scales a deficit by a factor sum below 1, RN-web caps a
 * `numberOfLines` Text at `max-width: 100%`, so the lone case has no deficit.
 *
 * **What it costs, measured.** On a 320 pt phone at 100 % the line is 232 dp, so
 * the model's room is 232 - 8 (gap) - 72 = 152 dp: enough for 21 characters of
 * `text-mono-sm`, which is not enough for the 23-character
 * `anthropic/claude-opus-5`. It paints `…claude-opus-5` instead — the provider
 * prefix, the part every row of that provider shares, is what yields — and the
 * cwd keeps 123 dp of the line. Every wider case fits both whole: 390 pt at
 * 100 % leaves the model 238 dp and a split pane 207 dp.
 *
 * It is the BASIS this box is built from, not a `minWidth`, because of how
 * flexbox distributes a deficit: `flex-shrink` is weighted by the base size, so
 * a floor expressed as the basis with `flexShrink: 0` makes the cwd the one item
 * that does NOT pay for a shortfall. The model pays all of it, which is the
 * priority the design round asked for — and `flexGrow: 1` gives the cwd every
 * spare dp when there is no shortfall at all, so the model stays flush right.
 */
export const metaPathBox = (
	scale: number,
	inline: boolean,
): {
	flexBasis: number;
	flexGrow: 1;
	flexShrink: typeof META_PATH_INLINE_SHRINK | 0;
	minWidth: 0;
} => ({
	flexBasis: metaPathFloorDp(scale),
	flexGrow: 1,
	flexShrink: inline ? META_PATH_INLINE_SHRINK : 0,
	minWidth: 0,
});

/** One glyph, in dp: the Latin advance, or the fallback's for a wide script. */
const glyphDp = (glyph: string, scale: number): number =>
	charWidthDp(scale) *
	(WIDE_GLYPH.test(glyph) ? FALLBACK_ADVANCE_EM / MONO_ADVANCE_EM : 1);

/** `text` in dp — the sum of its glyphs, not its length. */
export const textWidthDp = (text: string, scale: number): number =>
	[...text].reduce((dp, glyph) => dp + glyphDp(glyph, scale), 0);

/**
 * The shipped SANS face's advances, in em, for printable ASCII (U+0020–U+007E).
 *
 * WHY THIS TABLE EXISTS. A `Badge` is sans (`text-meta`, Figtree Medium), and
 *  the row's tag line originally fitted its labels through `textWidthDp`, which
 *  charges every glyph the MONO face's 0.600 em. Figtree's prose advances are
 *  far narrower (0.219 em for `.`, 0.516 for `a`), so the fit believed a label
 *  was wider than it is and elided it early — measured on the review's frame:
 *  `Resear…` with 43.7 dp of its badge still empty. Charging a sans label the
 *  mono advance is not a conservative estimate; it is the wrong face.
 *
 * THE NUMBERS ARE MEASURED FROM THE SHIPPED FILE, not chosen: they were read
 *  from `design/fonts/Figtree-Medium.ttf` (weight 500, HHEA advances, 1000
 *  units per em) on 2026-10-19, one entry per code point from 32 to 126. A
 *  single AVERAGE advance would be cheaper and wrong in both directions — a
 *  run of `W` (0.967 em) would overflow while `llll` would over-elide — so the
 *  table stays per glyph. The one glyph outside ASCII that the fit itself
 *  appends, the ellipsis, is stated beside it.
 *
 * A glyph the table does not cover is charged the fallback: 1 em for the wide
 *  scripts `WIDE_GLYPH` names, and 0.7 em otherwise — near the face's widest
 *  lowercase rather than its average, because an under-counted line is the one
 *  the platform clamps, and `numberOfLines` is the mop-up rather than the plan.
 */
const SANS_ADVANCES_EM: readonly number[] = [
	0.244, 0.302, 0.345, 0.629, 0.561, 0.793, 0.645, 0.212, 0.36, 0.36, 0.483,
	0.626, 0.235, 0.414, 0.219, 0.401, 0.643, 0.416, 0.564, 0.547, 0.624, 0.576,
	0.569, 0.542, 0.614, 0.569, 0.266, 0.271, 0.626, 0.626, 0.626, 0.506, 0.99,
	0.687, 0.611, 0.722, 0.691, 0.591, 0.546, 0.756, 0.751, 0.276, 0.525, 0.625,
	0.524, 0.849, 0.774, 0.779, 0.586, 0.782, 0.631, 0.612, 0.561, 0.706, 0.701,
	0.967, 0.632, 0.616, 0.638, 0.329, 0.401, 0.329, 0.559, 0.437, 0.233, 0.516,
	0.589, 0.542, 0.588, 0.548, 0.376, 0.591, 0.561, 0.24, 0.275, 0.5, 0.227,
	0.857, 0.561, 0.58, 0.594, 0.581, 0.349, 0.466, 0.384, 0.561, 0.53, 0.798,
	0.492, 0.54, 0.488, 0.388, 0.257, 0.388, 0.595,
];

/** U+2026, in the same face — the ellipsis `headFit` appends. */
const SANS_ELLIPSIS_EM = 0.64;

/** A glyph with no table entry: the face's widest lowercase advance, not its
 *  average (see the table's comment). */
const SANS_UNKNOWN_ADVANCE_EM = 0.7;

/** `text` in dp, measured against the SANS face's advances rather than the mono
 *  line's: the badge label's own face. Same per-glyph rule as `textWidthDp`. */
export const sansTextWidthDp = (text: string, scale: number): number => {
	const size = TYPE_STEPS.meta.size * scale;
	return [...text].reduce((dp, glyph) => {
		const code = glyph.codePointAt(0) ?? 0;
		const em =
			code >= 32 && code <= 126
				? (SANS_ADVANCES_EM[code - 32] ?? SANS_UNKNOWN_ADVANCE_EM)
				: code === 0x2026
					? SANS_ELLIPSIS_EM
					: WIDE_GLYPH.test(glyph)
						? FALLBACK_ADVANCE_EM
						: SANS_UNKNOWN_ADVANCE_EM;
		return dp + size * em;
	}, 0);
};

/** What the line should paint: `null` for a field the row has none of. */
export type MetaLine = {
	cwd: string | null;
	model: string | null;
};

/** A field's candidate string, and whether it had to lose anything to fit. */
type Painted = { text: string; elided: boolean };

/** The model's own name, with the provider prefix dropped: `anthropic/x` → `x`. */
const tokenOf = (id: string): string => {
	const slash = id.indexOf("/");
	return slash === -1 ? id : id.slice(slash + 1);
};

const fitsWhole = (text: string, budgetDp: number, scale: number): boolean =>
	textWidthDp(text, scale) <= budgetDp;

/**
 * The longest TAIL of `text` that fits `budgetDp` once the ellipsis is counted,
 * by CODE POINT — the MODEL's direction (see `labelFor`).
 *
 * By code point and not by `slice`: a UTF-16 slice can cut a surrogate pair in
 * half, and the lone surrogate it leaves behind paints as U+FFFD — measured on
 * `~/a🙂b/c`, which lost the emoji to `…\ude42b/c` at a 40 dp budget (review
 * round 2, R2-4).
 */
const tailFitting = (text: string, budgetDp: number, scale: number): string => {
	const room = budgetDp - charWidthDp(scale);
	if (room <= 0) return "";
	const glyphs = [...text];
	let spent = 0;
	let taken = 0;
	for (let index = glyphs.length - 1; index >= 0; index -= 1) {
		const width = glyphDp(glyphs[index] ?? "", scale);
		if (spent + width > room) break;
		spent += width;
		taken += 1;
	}
	return taken === 0 ? "" : glyphs.slice(glyphs.length - taken).join("");
};

/**
 * The longest HEAD of `text` that fits `budgetDp` once the ellipsis is counted,
 * by code point — the PATH's direction (R-3: a path is read from its start).
 *
 * The same glyph arithmetic as `tailFitting`, walked from the other end; kept as
 * two functions rather than one with a direction flag because the two call sites
 * have different reasons, and a shared `reverse`-style helper would make the
 * next reader re-derive which end each field keeps.
 */
const headFitting = (text: string, budgetDp: number, scale: number): string => {
	const room = budgetDp - charWidthDp(scale);
	if (room <= 0) return "";
	const glyphs = [...text];
	let spent = 0;
	let taken = 0;
	for (let index = 0; index < glyphs.length; index += 1) {
		const width = glyphDp(glyphs[index] ?? "", scale);
		if (spent + width > room) break;
		spent += width;
		taken += 1;
	}
	return taken === 0 ? "" : glyphs.slice(0, taken).join("");
};

/** `text` as painted into `budgetDp`: whole when it fits, else its marked HEAD
 *  (the cwd's rule — see the module comment; the model has its own, `labelFor`). */
const elidedTo = (text: string, budgetDp: number, scale: number): Painted => {
	if (fitsWhole(text, budgetDp, scale)) return { text, elided: false };
	const head = headFitting(text, budgetDp, scale);
	return { text: head === "" ? "" : `${head}${ELLIPSIS}`, elided: true };
};

/**
 * `text` as painted for a surface that must keep its TAIL: whole when it fits,
 * else an ellipsis and the longest tail that does.
 *
 * The conversations pane's switcher is the consumer: a route label like
 * `127.0.0.1:51078` is an identifier, and the identifier rule is that the
 * prefix is the part that goes (D26) — the port is the only part that differs
 * per session, so it is the part that stays. The round recorded the direction
 * as arguable for a mixed host:port string and did not prescribe one; this is
 * the identifier reading, taken where the box runs out (the home header's
 * wider box still paints the same ladder whole).
 */
export const tailFit = (
	text: string,
	budgetDp: number,
	scale: number,
): string => {
	if (fitsWhole(text, budgetDp, scale)) return text;
	const tail = tailFitting(text, budgetDp, scale);
	return tail === "" ? ELLIPSIS : `${ELLIPSIS}${tail}`;
};

/**
 * The model label as painted.
 *
 * Whole when it fits. Otherwise the provider prefix goes FIRST — it is the one
 * part that is the same on every row of that provider, so it is the part that
 * costs the least to lose — and only if the model's own name still does not fit
 * is its head trimmed.
 */
const labelFor = (id: string, budgetDp: number, scale: number): Painted => {
	if (fitsWhole(id, budgetDp, scale)) return { text: id, elided: false };
	const token = tokenOf(id);
	if (fitsWhole(token, budgetDp - charWidthDp(scale), scale)) {
		return { text: `${ELLIPSIS}${token}`, elided: true };
	}
	const tail = tailFitting(token, budgetDp, scale);
	return { text: tail === "" ? "" : `${ELLIPSIS}${tail}`, elided: true };
};

/**
 * Whether a painted label is worth painting: always, unless it was elided down
 * below `MODEL_MIN_CHARS` — a name that fits is a name, however short it is.
 */
const legible = (painted: Painted): boolean =>
	!painted.elided || [...painted.text].length >= MODEL_MIN_CHARS;

/**
 * The line as it should be painted, given the width the layout actually gave it.
 *
 * `widthDp` is the measured width of the meta line itself (`onLayout`), which is
 * what makes this a measurement rather than a second copy of the flex rules: the
 * cwd's floor is the only constant, and the model takes what the floor leaves.
 * It agrees with the boxes the flex hands out because the cwd's basis IS the
 * floor with `flexGrow: 1` and the model's basis is its own content — so a
 * painted string short enough for the room the floor leaves is also short enough
 * for the box the flex gives it.
 */
export function metaLineFor({
	cwd = "",
	model = "",
	widthDp,
	scale,
}: {
	cwd?: string;
	model?: string;
	/** The meta line's measured width; 0 before the first layout. */
	widthDp: number;
	scale: number;
}): MetaLine {
	/* Before the first layout there is no width to fit against, so both fields are
	 *  painted whole. The common row needs no trim at all, which keeps the settled
	 *  frame identical to the first one; a row that does trim settles within a
	 *  frame rather than flashing a field that is about to appear. */
	if (widthDp <= 0) {
		return { cwd: cwd === "" ? null : cwd, model: model === "" ? null : model };
	}

	/* No cwd: the model has the line to itself. */
	if (cwd === "") {
		if (model === "") return { cwd: null, model: null };
		const alone = labelFor(model, widthDp, scale);
		return { cwd: null, model: legible(alone) ? alone.text : null };
	}

	/* The model may take what is left of the line after the cwd's floor. */
	const room = widthDp - META_GAP_DP - metaPathFloorDp(scale);
	const painted =
		model === "" || room <= 0
			? { text: "", elided: true }
			: labelFor(model, room, scale);

	if (!legible(painted)) {
		/* No legible prefix of the model survives, so the line carries the cwd
		 *  alone and the cwd gets the whole width rather than two fragments. */
		return { cwd: elidedTo(cwd, widthDp, scale).text, model: null };
	}

	return {
		cwd: elidedTo(
			cwd,
			widthDp - META_GAP_DP - textWidthDp(painted.text, scale),
			scale,
		).text,
		model: painted.text,
	};
}

/** What a list row announces, in words.
 *
 *  It lives in this pure module (not beside `ListRow`) so the label can be
 *  asserted in Node: the row is ONE accessible element, and its label is where
 *  every fact a sighted reader gets from the painted row has to arrive —
 *  including the tag line, which is a child node and would otherwise be silent
 *  (review round 1, D4/Q2). The caller passes the already-formatted tag
 *  announcement, because `ui/components` may not import the contract layer.
 */
export const rowAccessibilityLabel = (options: {
	title: string;
	attention: ListRowAttention;
	attentionWord: "approval" | "question";
	unread?: boolean;
	unreadError?: boolean;
	highPriorityNotice?: boolean;
	elevatedPin?: boolean;
	askCount?: number;
	queuedQuestion?: boolean;
	selected: boolean;
	ended?: boolean;
	degraded?: boolean;
	/** The owning device, for a remote row: the visible line reads "On X",
	 *  and a reader who cannot see it deserves the same fact. */
	remoteDevice?: string;
	remoteUnreachable?: boolean;
	/** `tagAnnouncement(tags)` — "Tags: Work, Research". Undefined when the
	 *  row has no tags, so an untagged row's label is unchanged. */
	tagAnnouncement?: string;
}): string => {
	/* Every fragment is keyed (O3-c): the label is what a screen reader speaks,
	 *  so an English fragment here was English copy in a translated app. The
	 *  waiting fragment is ONE select message rather than "<word> waiting"
	 *  composed from the status word, because word order and agreement differ by
	 *  language and a translator can only fix a phrase they can see whole. */
	const parts = [options.title];
	if (options.attention === "pending") {
		parts.push(
			t("mobile.sidebar.row_label.waiting", { kind: options.attentionWord }),
		);
	} else if (options.attention === "streaming") {
		parts.push(t("mobile.sidebar.row_label.working"));
	}
	// The row, not its decorative children, is the one spoken control. Work
	// or a decision may own the leading slot without making the reply read.
	if (options.unread || options.attention === "unread")
		parts.push(t("mobile.sidebar.row.new"));
	if (options.highPriorityNotice || options.attention === "urgent")
		parts.push(t("mobile.sidebar.row_label.urgent"));
	if (options.unreadError || options.attention === "error")
		parts.push(t("mobile.sidebar.row_label.error"));
	const asks =
		options.askCount && options.askCount > 0
			? t("mobile.sidebar.row.asks", { count: options.askCount })
			: options.queuedQuestion
				? t(ROW_STATUS_KEY.question)
				: null;
	if (asks) parts.push(t("mobile.sidebar.row.asks_not_blocker", { asks }));
	if (options.elevatedPin) parts.push(t("mobile.sidebar.row_label.pinned"));
	/* Read in the same voice as the visible word — the SAME keys `ListRow` paints:
	 * a reader who cannot see the muted receipt still hears that this session
	 * ended or stopped answering. */
	if (options.ended) parts.push(t(ROW_STATUS_KEY.ended));
	else if (options.degraded) parts.push(t(ROW_STATUS_KEY.not_answering));
	/* EVERY assigned tag, including the ones the compact line hid behind `+N`:
	 * the line caps its paint at two, and a label built from the painted badges
	 * would lose the rest. */
	if (options.tagAnnouncement !== undefined)
		parts.push(options.tagAnnouncement);
	if (options.remoteDevice !== undefined) {
		parts.push(
			t("mobile.sidebar.row_label.on_device", {
				device: options.remoteDevice,
			}),
		);
		if (options.remoteUnreachable === true)
			parts.push(t(ROW_STATUS_KEY.not_reachable));
	}
	if (options.selected) parts.push(t("mobile.sidebar.row_label.open"));
	/* The separator is keyed too: `", "` is English's list comma, and a zh-CN
	 *  or ur reader's screen reader should hear the label punctuated as their
	 *  own language punctuates a list (`，`, `، `). Folded pairwise, the same
	 *  shape as `mobile.session.highlights.withheld_reasons_join`, so the
	 *  catalogue holds one separator rather than one message per label length;
	 *  `parts` always holds the title, so the seed is never empty. */
	return parts
		.slice(1)
		.reduce(
			(first, second) => t("mobile.sidebar.row_label.join", { first, second }),
			parts[0] ?? "",
		);
};

/**
 * The identity string as painted when its BOX is narrower than the string: head,
 * one ellipsis, tail — with the port kept whole.
 *
 * Two earlier attempts are why this exists. A tail fit kept `…0.0.1:49869`, a
 * fragment several machines share; a two-line middle ellipsis let react-native-web
 * break at the string's own break opportunities, so `127.0.0.1:49892` split into
 * `127.0.0.1:49` / `892` at 320 pt and 200 % (design D3). A host is ONE token: it
 * must not wrap, and the part that identifies it is both ends.
 *
 * Pure and measured with the kit's own glyph widths, so the caller can pin the
 * result to a single line with `numberOfLines={1}` and never rely on the platform's
 * ellipsis behaviour.
 */
export const middleFit = (
	text: string,
	budgetDp: number,
	scale: number,
	// A sans label must pay its own face's advances, not the mono header's.
	// Default preserves every existing mono caller's arithmetic.
	measure: (text: string, scale: number) => number = textWidthDp,
): string => {
	if (measure(text, scale) <= budgetDp) return text;
	const room = budgetDp - measure("…", scale);
	if (room <= 0) return ELLIPSIS;
	const glyphs = [...text];
	/* The tail starts at the last colon when there is one: that keeps `:49892` — the
	 * port, which is the half that changes between two tunnels on one machine. */
	const colon = text.lastIndexOf(":");
	const tailStart =
		colon > 0
			? colon
			: Math.max(0, glyphs.length - Math.ceil(room / measure("…", scale)));
	/* The port is the priority: reserve ONE head glyph so the machine still has a
	 * face, and give the port everything else. Reserving a share for the head first
	 * starved `:51078` at 140 dp / 200 % and painted a bare ellipsis — the identity
	 * was gone entirely, which is worse than a short head. */
	const oneGlyph = measure("…", scale);
	let tail = "";
	let tailSpent = 0;
	const tailLimit = Math.max(oneGlyph, room - oneGlyph);
	for (let index = glyphs.length - 1; index >= tailStart; index -= 1) {
		const tailChar = glyphs[index] ?? "";
		const width = measure(tailChar, scale);
		if (tailSpent + width > tailLimit) break;
		tailSpent += width;
		tail = tailChar + tail;
	}
	let head = "";
	let headSpent = 0;
	const headLimit = room - tailSpent;
	for (let index = 0; index < glyphs.length - [...tail].length; index += 1) {
		const width = measure(glyphs[index] ?? "", scale);
		if (headSpent + width > headLimit) break;
		headSpent += width;
		head += glyphs[index] ?? "";
	}
	return `${head}${ELLIPSIS}${tail}`;
};
