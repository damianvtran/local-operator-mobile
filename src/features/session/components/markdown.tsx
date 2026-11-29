// biome-ignore-all lint/suspicious/noArrayIndexKey: every list in this file is regenerated from the same source on each render (a parsed string, a diff, a todo phase), so position IS the identity — the case React's own key docs exempt. A content-derived key would be recomputed every frame to produce the same value.
import * as Clipboard from "expo-clipboard";
import {
	createContext,
	memo,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	AppState,
	Linking,
	Platform,
	ScrollView,
	Text,
	type TextStyle,
	useWindowDimensions,
	View,
} from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { askIdSegments } from "@/features/session/ask-chip";
import { askChipsDrawn } from "@/features/session/ask-chip-host";
import { AskIdChip } from "@/features/session/components/ask-id";
import { DiagramBlock } from "@/features/session/components/diagram-block";
import {
	type InlineUiData,
	InlineUiPreview,
	inlineUiData,
	inlineUiPlainText,
} from "@/features/session/components/inline-ui-preview";
import {
	type HostSelection,
	SelectableMessage,
	useTextSelection,
} from "@/features/session/components/selectable-message";
import {
	CODE_CARD_INITIAL_OPACITY,
	STREAM_INITIAL_OPACITY,
	StreamBlock,
	useWebStreamFade,
} from "@/features/session/components/stream-fade";
import { GroupInsetContext } from "@/features/session/components/trace-rail";
import { isDiagramBlock } from "@/features/session/diagram-source";
import type { AssistantPart } from "@/features/session/inline-ui-parts";
import {
	type Block,
	blocksPlainText,
	type InlineSpan,
	parseInline,
	parseMarkdown,
	TABLE_BORDER_PT,
	tableColumnWidths,
	tableFadeGeometry,
	tablePricing,
} from "@/features/session/markdown";
import {
	openMarkdownLink,
	safeMarkdownHref,
} from "@/features/session/markdown-links";
import { NATIVE_MONO_FAMILY } from "@/features/session/mono-face";
import { colorWithAlpha } from "@/features/session/paced-reveal";
import type { StreamArrival } from "@/features/session/stream-arrival";
import {
	type MarkdownFrame,
	parseMarkdownFrame,
} from "@/features/session/streaming-markdown";
import { forcedTableScroll } from "@/features/session/table-scroll-hook";
import {
	activeTextSelection,
	subscribeTextSelection,
} from "@/features/session/text-selection";
import { CONTROL, ROLE, SURFACE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { estimatedColumnWidth } from "@/ui/column";
import { LTR_TEXT, useIsRTL } from "@/ui/direction";
import { HORIZONTAL_SCROLL_PROPS } from "@/ui/horizontal-scroll";
import { TOUCH_FLOOR } from "@/ui/layout";
import { ScrollSafePressable } from "@/ui/scroll-safe-pressable";
import { useTextScale } from "@/ui/text-scale-provider";
import { DURATIONS } from "@/ui/tokens.gen";
import { cx } from "@/ui/variants";

/**
 * Assistant markdown, rendered without a markdown library.
 *
 * The dependency rule for this app is that the design system is the only styling
 * layer and every value comes from the token system; a general markdown renderer
 * brings its own HTML-ish view tree and its own type sizes, which is a second
 * styling layer beside the kit. So the subset the transcript actually receives is
 * parsed in `markdown.ts` (fenced code, ATX headings, list items, blockquotes,
 * tables, paragraphs, and inline code/bold/italic) and everything else is passed
 * through as text — the grammar lives beside this file rather than in it so the
 * state marker and the parser's own tests can read it without a React Native host.
 *
 * Passing unknown syntax through VERBATIM is the important half. A renderer that
 * drops what it does not understand silently shortens the model's answer, and the
 * reader has no way to know a line is missing. So an unrecognised construct
 * becomes a paragraph of its own source, which is ugly and honest.
 *
 * The assistant's turn has **no bubble** (`docs/design/components.md` § 14): a
 * bubble separates a thing from other things, and the answer is the page.
 */

/** The message body's role: `body-read` 14 pt / 1.55, the relay's own
 *  `--text-body` step and reading leading (0.875rem at a 16 px root — design
 *  item 11). It used to be `body-lg` 17 beside a 14 pt tool-trace headline:
 *  17/14 = 1.21x, where the relay is 14/13 = 1.08x. The operator's report — "the
 *  normal message text feels a bit large relative to the text from the tool
 *  traces" — is that ratio; with the trace on `trace` 13 (`tool-row.tsx`) it is
 *  now the relay's 1.08x (review round 1, m1). */
const MESSAGE_BODY_CLASS = "text-body-read text-ink";
/* Leaf selectability comes from `useTextSelection().leafSelectable`: the
 *  platform policy (`text-selection.ts` has the why), except a host-driven
 *  Bridge message on Android, selectable only while in the mode. */

/* The mono face's native family name lives in `mono-face.ts` (the diagram block
 * needs it too); the reason web differs is recorded there. */
/* `no-contextual` turns off JetBrains Mono's `calt` ligatures natively (design
 * D4): with the real face now resolving, `!=` would otherwise draw as `≠` in a
 * listing the reader is meant to copy. Web keeps the theme's ligature setting
 * (pre-existing there, and shared with the relay). */
const nativeMono = (): TextStyle | undefined =>
	Platform.OS === "web"
		? undefined
		: { fontFamily: NATIVE_MONO_FAMILY, fontVariant: ["no-contextual"] };
/** A fenced block's body: its own LTR direction plus, natively, the bundled
 *  mono face (the class's stack does not resolve there — see above). */
const codeBodyStyle = (): TextStyle => ({ ...LTR_TEXT, ...nativeMono() });

/** Inline code: the relay's chip (`rounded-xs px-0.5 font-mono text-mono-sm`,
 *  local-operator `mobile/web/src/components/markdown.tsx`) — the mono step on
 *  a wash so a command reads as a command mid-sentence.
 *
 *  NO HORIZONTAL PADDING, on any platform (CI run 42948464285): the relay's
 *  `px-0.5` is 2pt, off `space.scale`, so U-42 failed every chip; and it is
 *  unpriced width — `tablePricing` prices a code token at exactly
 *  `TABLE_MONO_ADVANCE_PT` per glyph, so 4pt of chip padding broke a 64-char
 *  sha256 in its own column by one glyph (U-39). The wash alone marks the
 *  span, which is what native already drew.
 *
 *  WHY `elevated`, NOT `sunken` (PR #224 design D1 / review m2): `sunken` sits
 *  at 1.035–1.165:1 against `canvas` across the shipped palettes, which reads
 *  as no chip in a still, and it IS the table header's fill — so a backticked
 *  header cell lost the chip entirely (1.000:1). `elevated` clears both: ≥1.124
 *  on canvas and ≥1.164 on the sunken header across every palette, the same
 *  move the relay made for its tiles. A nested `Text` cannot take padding or a
 *  radius on native, so `rounded-xs` applies on web only; natively the chip
 *  is the wash alone, still on the line's baseline (same line box). */
const INLINE_CODE_CLASS =
	"font-mono text-mono-sm bg-elevated text-ink web:rounded-xs";

const spanClass = (span: InlineSpan): string =>
	cx(
		span.code && INLINE_CODE_CLASS,
		span.bold && "font-medium",
		span.italic && "italic",
		span.strike && "line-through",
		span.href && safeMarkdownHref(span.href) && "text-info underline",
	);

// Splitting a word can break shaping/ligatures; a combining mark after even
// a space can join it. Han and kana also have safe boundaries without spaces.
// Check just the two sides of that seam; native Hermes need not segment the
// accumulated paragraph (nor support Intl.Segmenter).
const SUFFIX_BOUNDARY = /[ \t\n\r]/;
// Script extensions include shared kana characters, e.g. the long vowel ー.
const CJK_START =
	/^(?:\p{Script_Extensions=Han}|\p{Script_Extensions=Hiragana}|\p{Script_Extensions=Katakana})/u;
const CJK_END =
	/(?:\p{Script_Extensions=Han}|\p{Script_Extensions=Hiragana}|\p{Script_Extensions=Katakana})$/u;
const JOINING_START = /^(?:\p{M}|\p{Emoji_Modifier}|\u200c|\u200d)/u;
const NATIVE_GRAPHEME_EXTEND = /^\p{Grapheme_Extend}/u;
const OPEN_CLUSTER_END = /(?:\p{Surrogate}|\u200d)$/u;
const SAME_STYLE = (a: InlineSpan, b: InlineSpan): boolean =>
	a.code === b.code &&
	a.bold === b.bold &&
	a.italic === b.italic &&
	a.href === b.href &&
	a.strike === b.strike;

function InlineSuffix({
	value,
	nodeRef,
	animate,
}: {
	value: string;
	nodeRef: RefObject<Text | null>;
	animate: boolean;
}) {
	useWebStreamFade(nodeRef, animate ? value : null);
	return <Text ref={nodeRef}>{value}</Text>;
}

type InkRole = "ink" | "ink-muted";

const canFadeInk = () =>
	(AppState.currentState ?? "active") === "active" &&
	activeTextSelection() === null;

// The newest suffix wins across the entire row, not just within one Inline.
// Retire the old leaf to full ink in place: a paragraph already on screen
// need not change its text nodes when a newer paragraph starts streaming.
function createNativeInkClock() {
	let current: { motion: object; settle: () => void } | null = null;
	return {
		retireUnless(motion: object | null) {
			if (current && current.motion !== motion) current.settle();
		},
		start(motion: object, setAlpha: (alpha: number) => void) {
			current?.settle();
			if (!canFadeInk()) {
				setAlpha(1);
				return;
			}
			const started = performance.now();
			let frame: number | null = null;
			const stop = () => {
				if (current !== active) return;
				current = null;
				if (frame !== null) cancelAnimationFrame(frame);
				appState.remove();
				unsubscribe();
			};
			const settle = () => {
				if (current !== active) return;
				stop();
				setAlpha(1);
			};
			const active = { motion, settle };
			const appState = AppState.addEventListener("change", (state) => {
				if (state !== "active") settle();
			});
			const unsubscribe = subscribeTextSelection(() => {
				if (activeTextSelection() !== null) settle();
			});
			const paint = () => {
				if (current !== active) return; // A canceled callback can no longer paint.
				frame = null;
				const progress = (performance.now() - started) / DURATIONS.fast;
				if (progress >= 1) {
					settle();
					return;
				}
				// Ease out like the block fade. Inherits normal ink again at rest.
				setAlpha(1 - (1 - STREAM_INITIAL_OPACITY) * (1 - progress) ** 4);
				frame = requestAnimationFrame(paint);
			};
			current = active;
			frame = requestAnimationFrame(paint);
			return stop;
		},
	};
}

const NativeInkClockContext = createContext<ReturnType<
	typeof createNativeInkClock
> | null>(null);

/* Native nested Text is a virtual run, not an opacity-animatable view. Only
 * the active leaf receives alpha updates, never the paragraph, parser or list. */
function NativeInkTail({
	value,
	role,
	motion,
}: {
	value: string;
	role: InkRole;
	motion: object | null;
}) {
	const ink = useTokenColor(role);
	const clock = useContext(NativeInkClockContext);
	const [allowed] = useState(
		() => clock !== null && motion !== null && canFadeInk(),
	);
	const [alpha, setAlpha] = useState(allowed ? STREAM_INITIAL_OPACITY : 1);
	useLayoutEffect(() => {
		if (allowed && motion !== null) return clock?.start(motion, setAlpha);
	}, [allowed, clock, motion]);
	return (
		<Text style={alpha < 1 ? { color: colorWithAlpha(ink, alpha) } : undefined}>
			{value}
		</Text>
	);
}

type SuffixSplit = {
	span: number;
	start: number;
	end: number;
	value: string;
	motion: object | null;
};

/**
 * One span's text, with any ask id in it drawn as a chip (`ask-id.tsx`).
 *
 * A RENDER FUNCTION, NOT A COMPONENT, because the string has to stay a
 * STRING: a `<Text>`'s children are read as text by the platform (and by the
 * tests that mount this renderer), and an element wrapper around an ordinary
 * run turns a link's label into an object. Only a run that actually carries an
 * id is sliced, and its plain parts stay plain strings.
 *
 * A CHIP IS ONLY DRAWN WHERE A SURFACE SAYS IT CAN ANSWER FOR THE ID
 * (`AskChipDrawnContext`): every other surface that renders through this
 * renderer — a notification body, a Bridge message — keeps the agent's id as
 * ordinary text rather than a control that opens nothing.
 *
 * The animated suffix uses offsets inside a rendered span, not raw Markdown
 * offsets. Native leaves with actionable IDs use the normal chip path instead
 * of temporarily replacing those controls with paint runs.
 */
const spanBody = ({
	span,
	chips,
	split,
	nodeRef,
	animate,
	ink,
}: {
	span: InlineSpan;
	chips: boolean;
	split: SuffixSplit | null;
	nodeRef: RefObject<Text | null>;
	animate: boolean;
	ink: InkRole | null;
}): ReactNode => {
	if (split !== null) {
		return (
			<>
				{span.text.slice(0, split.start)}
				{ink === null ? (
					<InlineSuffix
						key={split.end}
						value={split.value}
						nodeRef={nodeRef}
						animate={animate}
					/>
				) : (
					<NativeInkTail
						key={split.end}
						value={split.value}
						role={ink}
						motion={split.motion}
					/>
				)}
				{span.text.slice(split.end)}
			</>
		);
	}
	if (!chips || span.href !== undefined) return span.text;
	const segments = askIdSegments(span.text);
	/* No id in this run: hand back the run itself, so an ordinary paragraph —
	 *  and every link's label — is the string it always was. */
	if (segments.every((segment) => segment.kind === "text")) return span.text;
	return (
		<>
			{segments.map((segment, index) =>
				segment.kind === "ask" ? (
					<AskIdChip key={index} id={segment.id} />
				) : (
					segment.text
				),
			)}
		</>
	);
};

function selectionIntersects(node: Node | null): boolean {
	if (!node?.isConnected) return false;
	const selection = node.ownerDocument?.getSelection();
	if (!selection || selection.isCollapsed) return false;
	for (let index = 0; index < selection.rangeCount; index += 1) {
		if (selection.getRangeAt(index).intersectsNode(node)) return true;
	}
	return false;
}

const Inline = memo(function Inline({
	text,
	base,
	appendFrom,
	motion = null,
}: {
	text: string;
	base?: string;
	appendFrom?: string;
	motion?: object | null;
}) {
	/* PARSED ONCE PER STRING (design pass item E, cause 2). The parse used to run
	 *  in the render body, so a panel re-render or a row re-render re-tokenised the
	 *  same text: on a long answer that is the frame budget spent on work whose
	 *  input did not change. */
	const spans = useMemo(() => parseInline(text), [text]);
	const chips = askChipsDrawn();
	const previous = useRef<{
		text: string;
		spans: InlineSpan[];
		split: SuffixSplit | null;
		chips: boolean;
	} | null>(null);
	const nodeRef = useRef<Text>(null);
	const splitSpan =
		(nodeRef.current as unknown as Node | null)?.parentNode ?? null;
	const [, releaseSelection] = useState(false);
	const old = previous.current;
	const web = Platform.OS === "web";
	const ink: InkRole | null = web
		? null
		: base?.includes("text-ink-muted")
			? "ink-muted"
			: "ink";
	let fresh: SuffixSplit | null = null;
	const last = spans.at(-1);
	const oldLast = old?.spans.at(-1);
	if (
		appendFrom !== undefined &&
		(web || (motion !== null && canFadeInk())) &&
		old?.text === appendFrom &&
		oldLast &&
		last &&
		!last.href &&
		!last.code &&
		old.spans.length === spans.length &&
		SAME_STYLE(oldLast, last) &&
		last.text.startsWith(oldLast.text) &&
		old.spans.every((before, index) => {
			if (index === spans.length - 1) return true;
			const after = spans[index];
			return (
				after !== undefined &&
				before.text === after.text &&
				SAME_STYLE(before, after)
			);
		})
	) {
		const next = last.text.slice(oldLast.text.length);
		// Paint through a partial word immediately. If it joins the previous
		// word, keep the joined cluster at full ink and fade from the next space.
		const offset =
			SUFFIX_BOUNDARY.test(oldLast.text.slice(-1)) ||
			SUFFIX_BOUNDARY.test(next[0] ?? "") ||
			(!web && CJK_END.test(oldLast.text.slice(-2)) && CJK_START.test(next))
				? 0
				: web
					? -1
					: next.search(SUFFIX_BOUNDARY);
		const value = offset < 0 ? "" : next.slice(offset);
		if (
			value.length > 0 &&
			!JOINING_START.test(value) &&
			(web || !NATIVE_GRAPHEME_EXTEND.test(value)) &&
			!OPEN_CLUSTER_END.test(value) &&
			(web
				? typeof document === "undefined" ||
					document.getSelection?.()?.isCollapsed !== false
				: value.trim().length > 0 &&
					(!chips ||
						!askIdSegments(last.text).some((part) => part.kind === "ask")))
		) {
			fresh = {
				span: spans.length - 1,
				start: oldLast.text.length + offset,
				end: last.text.length,
				value,
				motion,
			};
		}
	}
	// Flattening replaces the unanimated prefix text node too. A Range anywhere
	// in the split's parent span owns its identity, independently of paint.
	// Hold only the affected split, and only until the selection leaves.
	const priorSplit = old?.split;
	const priorSpan = priorSplit ? old?.spans[priorSplit.span] : undefined;
	const sameSpan = priorSplit ? spans[priorSplit.span] : undefined;
	const held =
		web &&
		!fresh &&
		priorSplit &&
		priorSpan &&
		sameSpan &&
		SAME_STYLE(priorSpan, sameSpan) &&
		sameSpan.text.startsWith(priorSpan.text.slice(0, priorSplit.end)) &&
		selectionIntersects(splitSpan)
			? priorSplit
			: null;
	// Keep the same native Text nodes on an unchanged projection, even when
	// the clock stops; retaining a split never grants another animation.
	const nativeHeld =
		!web && old?.text === text && old.chips === chips ? priorSplit : null;
	const split = fresh ?? nativeHeld ?? held;
	useLayoutEffect(() => {
		previous.current = { text, spans, split, chips };
	}, [chips, spans, split, text]);
	useLayoutEffect(() => {
		const doc = splitSpan?.ownerDocument;
		if (!held || !doc) return;
		const release = () => {
			if (!selectionIntersects(splitSpan)) releaseSelection((value) => !value);
		};
		doc.addEventListener("selectionchange", release);
		return () => doc.removeEventListener("selectionchange", release);
	}, [held, splitSpan]);
	const { selectionColor, accessibility, leafSelectable } = useTextSelection();
	return (
		<Text
			selectable={leafSelectable}
			selectionColor={selectionColor}
			{...accessibility}
			className={cx(base ?? MESSAGE_BODY_CLASS)}
			style={INLINE_WRAP}
		>
			{spans.map((span, index) => (
				<Text
					// Index keys are correct here: the spans are regenerated from the same
					// string on every frame, so position IS the identity.
					key={index}
					className={spanClass(span)}
					style={inlineSpanStyle(span)}
					{...(Platform.OS === "web" && span.href && safeMarkdownHref(span.href)
						? {
								href: span.href,
								hrefAttrs: { target: "_blank", rel: "noopener noreferrer" },
							}
						: {})}
					accessibilityRole={
						span.href && safeMarkdownHref(span.href) ? "link" : undefined
					}
					onPress={
						span.href && safeMarkdownHref(span.href)
							? (event) => {
									// A link tap must not also trigger the transcript row's actions.
									event.stopPropagation();
									event.preventDefault();
									void openMarkdownLink(span.href ?? "", Linking.openURL);
								}
							: undefined
					}
				>
					{spanBody({
						span,
						chips,
						split: split?.span === index ? split : null,
						nodeRef,
						animate: fresh !== null,
						ink,
					})}
				</Text>
			))}
		</Text>
	);
});

/** React Native has no `<i>`; the text style is the only italic it has, and it is
 *  declared once so the inline parser's `italic` is not a silent no-op. */
const ITALIC: TextStyle = { fontStyle: "italic" };
const inlineSpanStyle = (span: InlineSpan): TextStyle | undefined => {
	const mono = span.code ? nativeMono() : undefined;
	if (mono && span.italic) return { ...mono, ...ITALIC };
	return mono ?? (span.italic ? ITALIC : undefined);
};
// Native Text wraps long runs itself. Web needs anywhere to prevent a URL from
// widening the column; do not insert zero-width characters into copied text.
const INLINE_WRAP: TextStyle =
	Platform.OS === "web" ? ({ overflowWrap: "anywhere" } as TextStyle) : {};

/* ------------------------------------------------------------------- tables */

/**
 * The markdown table (`docs/ux` § the table block; design pass
 * `fix/hero-tables-strips` §1.3–§1.6).
 *
 * React Native has neither CSS auto table layout nor min-content, so the column
 * widths are PRICED from the parsed strings (`tablePricing`, one constant pinned
 * by a test) rather than measured, then resolved ONCE per table into one
 * fixed width per column (`tableColumnWidths`) that every row — header
 * included — receives: a table that fits stretches to the column and
 * distributes its slack by share, and one that does not scrolls rather than
 * squeezing any column below its longest word. Per-row flex sizing is gone on
 * purpose: each row was its own flex container, and on iOS the rows settled on
 * different column boundaries (operator report, build 773).
 */

/** The rail every band in the session column sits on (`space.gutters.phone`), in
 *  pt. The table's scroll viewport bleeds PAST it by exactly this much — to the
 *  screen's right edge — so an overflowing table is cut mid-cell at the edge,
 *  which is the primary "this continues" cue (`§1.6`). */
const TABLE_RAIL_PT = 16;

/** The static fade band's width, in pt (`§1.6`): transparent at the content
 *  side, `canvas` at the edge. A cue, not a mask. */
const TABLE_FADE_PT = 24;

/**
 * Gradient ids must be unique per instance: two tables can share one document,
 * and `url(#…)` resolves to the first id in it. A module counter (not a value
 * derived from content) because the id must be stable across the re-renders a
 * streaming frame causes — a recomputed id would drop the fill mid-scroll.
 */
let fadeSeq = 0;

const TableFade = ({
	edge,
	colour,
}: {
	/** The READING edge the cue sits on: `end` is where the next column would be,
	 *  `start` is the one the reader has already scrolled past. */
	edge: "start" | "end";
	colour: string;
}) => {
	const rtl = useIsRTL();
	/* The gradient below runs `x1 0% -> x2 100%` (physical, left to right), so the
	 *  reading edge is resolved to a physical side once, in a pure function that a
	 *  test pins for both directions. */
	const { side, nearOpacity, farOpacity } = tableFadeGeometry(edge, rtl);
	const id = useRef("");
	if (id.current === "") {
		fadeSeq += 1;
		id.current = `md-table-fade-${fadeSeq}`;
	}
	return (
		<View
			// The cue is machine-readable (U-40 addresses it by name) but must not
			// eat the gesture: a drag that starts on the fade still scrolls the table.
			pointerEvents="none"
			aria-hidden
			testID={SURFACE.mdTableScrollCue}
			style={{
				position: "absolute",
				top: 0,
				bottom: 0,
				width: TABLE_FADE_PT,
				right: side === "right" ? 0 : undefined,
				left: side === "left" ? 0 : undefined,
			}}
		>
			<Svg width="100%" height="100%">
				<Defs>
					{/* Drawn to the `canvas` ROLE, in both themes, because that is the
					    ground the table sits on: a constant gradient, unaffected by
					    reduced motion and costing nothing per frame. */}
					<LinearGradient id={id.current} x1="0%" y1="0%" x2="100%" y2="0%">
						{[
							<Stop
								key="near"
								offset="0"
								stopColor={colour}
								stopOpacity={nearOpacity}
							/>,
							<Stop
								key="far"
								offset="1"
								stopColor={colour}
								stopOpacity={farOpacity}
							/>,
						]}
					</LinearGradient>
				</Defs>
				<Rect width="100%" height="100%" fill={`url(#${id.current})`} />
			</Svg>
		</View>
	);
};

const Table = memo(
	TableView,
	/* A streaming answer re-parses its whole text every token, which hands an
	 *  already-finished table NEW arrays with the same cells. Comparing the cells
	 *  keeps that table's pricing, widths and subtree untouched until a cell it
	 *  owns actually changes — only the growing table pays per token. */
	(before, after) =>
		sameCells(before.header, after.header) &&
		before.rows.length === after.rows.length &&
		before.rows.every((row, index) => sameCells(row, after.rows[index] ?? [])),
);

function sameCells(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((cell, index) => cell === b[index]);
}

function TableView({ header, rows }: { header: string[]; rows: string[][] }) {
	const { effectiveScale } = useTextScale();
	const canvas = useTokenColor("canvas");
	/* Priced from the parsed strings — no measurement, no layout pass: this
	 * renderer is on the streaming path and re-runs on every frame. */
	const pricing = useMemo(
		() => tablePricing(header, rows, effectiveScale),
		[header, rows, effectiveScale],
	);

	/**
	 * Two derivations, one measured input.
	 *
	 * `columnWidth` is the markdown column's own width, read from a wrapper
	 * that never moves — and that is the whole point. The first version of this
	 * measured the ScrollView's viewport and the priced row against each other
	 * AND let the viewport depend on the measurement (the row bleeds 16pt past
	 * the rail only while it overflows). Measured 2026-10-06 on the shipped web
	 * build: the pair oscillated — the row at the un-bleeded 356pt measured
	 * "fits", then the first paint's zero-width viewport classified it as
	 * overflowing after all, the bleed widened the viewport to 372pt, and the
	 * rendered frames alternated between a cued and an uncued state at the same
	 * scale (the two U-40 failures of the second after-audit). A width that
	 * cannot move is the fix: the column is the same number whether or not the
	 * bleed applies, so the classification is a pure function of it.
	 */
	const viewport = useWindowDimensions();
	/* `measured` is the wrapper's onLayout width (0 until it reports); before
	 *  that the column is SEEDED from the window (`estimatedColumnWidth`, `column.ts`) so the
	 *  first frame is the settled one (review m1 / design D2). Same single input
	 *  downstream either way, so the no-feedback property above still holds. */
	/* Inside an opened group the list indents the row (`GroupInsetContext`,
	 *  24 pt a level), so the window-derived seed must lose that inset too, or
	 *  a table there seeds too wide and the first frame is not the settled one
	 *  (PR #234 R1-4; `tool-row.tsx` subtracts the same inset). */
	const groupInsetPt = useContext(GroupInsetContext);
	const [measured, setColumnWidth] = useState(0);
	const columnWidth =
		measured > 0
			? measured
			: Math.max(0, estimatedColumnWidth(viewport) - groupInsetPt);
	const [scrollX, setScrollX] = useState(0);
	const [atEnd, setAtEnd] = useState(false);
	const scrollRef = useRef<ScrollView>(null);
	/** The `lo-md-scroll=end` viewer has run for this table (it runs once). */
	const scrolledToEnd = useRef(false);
	/** The `lo-md-scroll=bring` viewer has run for this table (it runs once). */
	const broughtIntoView = useRef(false);

	/* The two booleans §1.6 names, stated in READING order: `moreAhead` is the cue
	 *  at the reading end, `moreBehind` the one at the reading start. Both are
	 *  computed from PHYSICAL scroll metrics (`contentOffset.x` is offset from the
	 *  physical left edge, which is what RN normalizes to), and in an `ltr` layout
	 *  the two are the identities `showRight = !atEnd` and `showLeft = x > 0` the
	 *  frames were designed against. Under `rtl` the browser moves the scroll
	 *  origin, so the pair is a READING-ORDER mapping rather than a measured one —
	 *  flagged in `docs/i18n.md` as the one table behaviour `ur` must re-measure.
	 *  `bleeds`: the priced row is wider than the
	 * column, so the viewport runs to the screen's right edge (the cut edge).
	 * `scrolls`: it is ALSO wider than the bleeded viewport, i.e. there is
	 * content the reader cannot reach without scrolling — only then is the fade
	 * a true statement, and only then does the DOM's own `scrollWidth` exceed
	 * its `clientWidth` (the pair U-40 reads). A table in between (wider than
	 * the column, narrower than the bleeded edge) gets the extra width and no
	 * cue: nothing is cut and nothing scrolls. A table that fits the column
	 * gets neither — a cue on a table that does not scroll is the false
	 * affordance the anti-pattern exists to prevent, inverted. */
	const bleeds = columnWidth > 0 && pricing.naturalWidth > columnWidth + 0.5;

	/* The row fills the scroll viewport's CONTENT width: the frame's two 1pt
	 *  borders sit outside the ScrollView, and the viewport bleeds to the screen
	 *  edge exactly when `bleeds`. Derived from `columnWidth` alone — the one
	 *  measurement that cannot feed back (see above) — so no second measure
	 *  pass, and a streaming token that changes no cell changes no width. */
	const available =
		columnWidth > 0
			? columnWidth + (bleeds ? TABLE_RAIL_PT : 0) - 2 * TABLE_BORDER_PT
			: 0;
	const widths = useMemo(
		() => tableColumnWidths(pricing, available),
		[pricing, available],
	);
	const rowWidth = widths.reduce((sum, width) => sum + width, 0);
	/* `scrolls` is read off the SAME geometry the row is laid out at (the row
	 *  against the viewport's content width), not re-derived from
	 *  `naturalWidth`: the two disagreed by the frame's 2pt of border once the
	 *  row stopped carrying it, and the `- 0.5` tolerance then pointed the wrong
	 *  way — a row exactly as wide as its viewport (302pt in 302pt, S5
	 *  rich-rows on iphone-se at 100 %) drew the cue with nothing to scroll
	 *  (CI run 42948464285, U-40). The tolerance now sits on the overflow side:
	 *  sub-point float residue never manufactures a cue. */
	const scrolls = bleeds && rowWidth > available + 0.5;
	const forced = useMemo(() => forcedTableScroll(), []);

	const onColumnLayout = useCallback(
		(event: import("react-native").LayoutChangeEvent) => {
			setColumnWidth(event.nativeEvent.layout.width);
		},
		[],
	);
	const onScroll = useCallback(
		(
			event: import("react-native").NativeSyntheticEvent<
				import("react-native").NativeScrollEvent
			>,
		) => {
			const { contentOffset, contentSize, layoutMeasurement } =
				event.nativeEvent;
			const x = contentOffset.x;
			// The scroll path runs at frame rate; only a real move reaches state.
			setScrollX((current) => (Math.abs(current - x) < 0.5 ? current : x));
			// "End" comes from the event's own metrics rather than from states
			// that a re-render can move under it: at the end the offset plus the
			// viewport covers the content.
			setAtEnd(
				contentOffset.x + layoutMeasurement.width >= contentSize.width - 1,
			);
		},
		[],
	);

	/* The web-only viewer (`table-scroll-hook.ts`): a capture cell that asks for
	 * the table's END, which no wire action can produce. It waits for the measured
	 * overflow because scrolling a table that fits is a no-op with a cue bug
	 * attached — nothing to scroll, and the mirror fade would be a lie. */
	useEffect(() => {
		if (forced !== "end" || scrolledToEnd.current || !scrolls) return;
		scrolledToEnd.current = true;
		scrollRef.current?.scrollToEnd({ animated: false });
	}, [forced, scrolls]);

	/* The `bring` half of the viewer: the transcript list's own scroll target is
	 * not reachable from this component, so the assertion walks the DOM to the
	 * table's own scrollable ancestor and sets its scrollTop to its maximum —
	 * the bottom the list itself rests at, so the two cannot fight. It
	 * RE-ASSERTS on an interval rather than firing once, and the first capture
	 * is what proved the need: the transcript list runs its own initial
	 * scroll-to-end when its content lays out, which lands AFTER a single
	 * early call and puts the frame back at the bottom (measured — the
	 * one-shot version's 200 % frames were byte-identical to the un-hooked
	 * cell's). The interval runs for twenty seconds and the last assertion
	 * before the capture's settle wins — the 8 s settle plus a cold-profile
	 * boot can otherwise outlast a shorter window. It lives for this
	 * component's MOUNTED window: a table that unmounts and remounts re-arms
	 * it, and a page whose table never mounts gets no assertion at all. Each
	 * table in a message asserts; every assertion targets the last table (the
	 * wide one with the cue), so that is what a `bring` frame shows. */
	useEffect(() => {
		if (forced !== "bring" || broughtIntoView.current) return;
		broughtIntoView.current = true;
		if (typeof document === "undefined") return;
		/* The HOST NODE, read from the DOM rather than through a React ref: a
		 * `View` ref in this tree is not the host element (measured — the scroll
		 * never happened and the frame stayed on the chrome). Every table's
		 * effect targets the LAST table, so the assertion is idempotent and the
		 * wide one (the one with the cue) is what a `bring` frame shows. */
		const assert = () => {
			const nodes = document.querySelectorAll('[data-testid="md-table"]');
			const target = nodes[nodes.length - 1];
			if (!target) return;
			/* Scroll the TRANSCRIPT to its own bottom rather than scrolling this
			 * table into view: the transcript ENDS with the tables, so the bottom
			 * is the same target the list's own scroll-to-end wants — the two
			 * cannot fight — and the last band of the viewport is the tail of the
			 * last table. Measured in the capture's cold-profile context, where
			 * `scrollIntoView` lost the race with the list and the settled frame
			 * kept showing chrome. */
			let node: HTMLElement | null = target.parentElement;
			while (node) {
				const style = getComputedStyle(node);
				if (style.overflowY === "auto" || style.overflowY === "scroll") {
					node.scrollTop = node.scrollHeight;
					break;
				}
				node = node.parentElement;
			}
		};
		/* 150 ms, and measured rather than guessed: the transcript list's own
		 * initial scroll-to-end lands around boot, and a later assertion has to
		 * outlast it — at 400 ms the capture's 3 s settle could photograph the
		 * state before the first assertion that the list did not override. */
		const timer = setInterval(assert, 150);
		/* Twenty seconds, not six: the capture's cold profile boots the session
		 * several seconds in, and at 6 s the interval could retire before the
		 * list's last content update on a loaded machine. The assertion is
		 * idempotent; an early fire is a no-op. */
		const stop = setTimeout(() => clearInterval(timer), 20000);
		return () => {
			clearInterval(timer);
			clearTimeout(stop);
		};
	}, [forced]);

	const showRight = scrolls && !atEnd;
	const showLeft = scrolls && scrollX > 0.5;
	const moreAhead = showRight;
	const moreBehind = showLeft;

	const cellStyle = (column: number) => ({
		// ONE fixed border-box width per column, identical in every row (header
		// included): the cell carries its padding and separator inside it, and
		// no row-local flex pass may grow or shrink it (`tableColumnWidths`).
		width: widths[column] ?? 0,
		flexGrow: 0,
		flexShrink: 0,
	});
	const renderCell = (cell: string, column: number, head: boolean) => (
		<View
			key={column}
			testID={SURFACE.mdTableCell}
			style={cellStyle(column)}
			className={cx("px-3 py-2", column > 0 && "border-s border-hairline")}
		>
			<Inline
				text={cell}
				base={
					head ? "text-body-sm font-medium text-ink" : "text-body-sm text-ink"
				}
			/>
		</View>
	);

	return (
		// The measuring wrapper: never styled with the bleed, so its width is the
		// markdown column's own and the classification below cannot feed back
		// into the thing it classifies.
		<View onLayout={onColumnLayout}>
			<View
				testID={SURFACE.mdTable}
				style={bleeds ? { marginEnd: -TABLE_RAIL_PT } : undefined}
			>
				{/* The frame: 1pt `border-border-control` (the `control` colour role's utility), because on a phone the grid is what
			    makes a row-and-column read as rows and columns, and a hairline is
			    measured as a wash (1.25:1), not an edge. */}
				<View className="overflow-hidden rounded-sm border border-border-control">
					<ScrollView
						ref={scrollRef}
						testID={SURFACE.mdTableScroll}
						horizontal
						// The cue is the fade, so the platform's own transient indicator
						// has nothing to add; the Android glow would compete with it.
						showsHorizontalScrollIndicator={false}
						overScrollMode="never"
						// Android: the outer container is a FlatList, and without this the
						// table does not pan. `HORIZONTAL_SCROLL_PROPS` keeps an iOS drag on
						// one axis; the scroller's own pan is what keeps the drawer's page
						// swipe off a table that starts at its left end (a device row —
						// nothing in Node can arbitrate two native recognisers).
						nestedScrollEnabled
						{...HORIZONTAL_SCROLL_PROPS}
						onScroll={onScroll}
						scrollEventThrottle={16}
						contentContainerStyle={{ minWidth: "100%" }}
					>
						{/* An EXPLICIT width, the sum of the shared column widths: the
				    horizontal ScrollView's content container is a ROW flex box, and a
				    child sized only by `minWidth` shrank to its min-content on web
				    (measured 2026-10-06: 216pt in a 356pt viewport, header cells
				    wrapping — U-39). With the slack already distributed into the
				    columns, the row is exactly the viewport when it fits and the priced
				    width when it scrolls; no flex pass can move a column. */}
						<View style={{ width: rowWidth }}>
							<View
								testID={SURFACE.mdTableHead}
								className="flex-row border-b border-border-control bg-sunken"
							>
								{header.map((cell, column) => renderCell(cell, column, true))}
							</View>
							{rows.map((row, rowIndex) => (
								<View
									key={rowIndex}
									testID={SURFACE.mdTableRow}
									className={cx(
										"flex-row",
										rowIndex > 0 && "border-t border-hairline",
									)}
								>
									{row.map((cell, column) => renderCell(cell, column, false))}
								</View>
							))}
						</View>
					</ScrollView>
				</View>
				{moreAhead ? <TableFade edge="end" colour={canvas} /> : null}
				{moreBehind ? <TableFade edge="start" colour={canvas} /> : null}
			</View>
		</View>
	);
}

/* --------------------------------------------------------------- the component */

/* Memoised on the listing's CONTENT for the same reason as `Table`: a streamed
 *  answer re-parses into new `lines` arrays every token, and a closed fence
 *  above the growing tail should not re-render with it. */
const CodeBlock = memo(
	CodeBlockView,
	(before, after) =>
		before.language === after.language && sameCells(before.lines, after.lines),
);

function CodeBlockView({
	lines,
	language,
}: {
	lines: string[];
	language: string;
}) {
	const [copied, setCopied] = useState(false);
	const { enter, selectionColor, leafSelectable } = useTextSelection();
	const body = lines.join("\n");
	return (
		<ScrollSafePressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={`Copy ${language || "code"} block`}
			// The visual is the block itself, whose height follows its content — a
			// one-line block measures 27 pt (QA round 1, Q4), under the 44 pt floor.
			// The kit's rule is "a visually smaller control gets slop, not a smaller
			// target", and slop is what `Button` uses — but react-native-web's
			// `Pressable` does NOT implement `hitSlop` (only the legacy `Touchable`
			// does; measured in `react-native-web/dist/exports/Pressable`), so on the
			// build this app ships today the slop would be inert and the target would
			// stay 27 pt where it can be measured. The spec's other remedy is to pad the
			// box, so the floor is met by the box on both platforms: one rule, no
			// platform branch.
			style={{ minHeight: TOUCH_FLOOR }}
			testID={CONTROL.codeBlockCopy}
			onPress={() => {
				// Copy on tap (`components.md` § 14). The confirmation is local and
				// transient, because a toast for a copy would replace a real message.
				void Clipboard.setStringAsync(body).then(() => setCopied(true));
			}}
			// This is the deepest touch reader under a long-press on code, so
			// it must forward the hold to the message's selection mode (iOS). On
			// Android `enter` is a no-op whose presence still stops the long hold
			// that selected text natively from also firing the copy-on-tap.
			onLongPress={enter}
		>
			<View className="overflow-hidden rounded-sm border border-hairline bg-sunken">
				{language.length > 0 ? (
					<Text className="border-b border-hairline px-2 py-1 text-meta text-ink-dim">
						{copied ? `${language} · copied` : language}
					</Text>
				) : null}
				{/* Horizontally scrollable, and NOT wrapped: a code line broken mid-token
				    reads as different code. The block itself is what scrolls, so the
				    column never widens (the transcript's own overflow guard). */}
				<ScrollView
					horizontal
					showsHorizontalScrollIndicator={false}
					{...HORIZONTAL_SCROLL_PROPS}
				>
					<Text
						selectable={leafSelectable}
						selectionColor={selectionColor}
						className="px-2 py-1 font-mono text-mono-sm text-ink-muted"
						/* Code keeps its own direction inside an Urdu transcript: the block
						 *  is the canonical mixed-content case — a bidi algorithm given no
						 *  hint reorders the punctuation of `git commit -m "…"` and the
						 *  listing stops being the code the reader must copy. */
						style={codeBodyStyle()}
					>
						{copied && language.length === 0 ? "copied\n" : ""}
						{body}
					</Text>
				</ScrollView>
			</View>
		</ScrollSafePressable>
	);
}

/** Monotonic, and deliberately BELOW the screen's own `display` title: a heading
 *  inside a message must not outrank the chrome that says which session this is. */
const HEADING_CLASS: Record<number, string> = {
	1: "text-title text-ink",
	2: "text-heading text-ink",
	3: "text-body-lg font-medium text-ink",
};

type MessageBlock = Block | { kind: "inline-ui"; data: InlineUiData };
type InlineAppend = { from: string; item?: number };

function inlineAppend(
	prior: Block | undefined,
	block: Block,
): InlineAppend | undefined {
	if (prior?.kind !== block.kind) return;
	if (
		"text" in prior &&
		"text" in block &&
		block.text !== prior.text &&
		block.text.startsWith(prior.text)
	) {
		return { from: prior.text };
	}
	if (Platform.OS === "web" || prior.kind !== "list" || block.kind !== "list")
		return;
	// A raw append can only extend the previous last item, even if the same
	// delivery also starts the next item. Don't infer a suffix from a new item
	// or from a row that no longer keeps the same marker and indent.
	const item = prior.items.length - 1;
	const from = prior.items[item];
	const next = block.items[item];
	if (
		from !== undefined &&
		next !== undefined &&
		next !== from &&
		next.startsWith(from) &&
		(prior.indents?.[item] ?? 0) === (block.indents?.[item] ?? 0) &&
		listMarker(prior, item) === listMarker(block, item)
	)
		return { from, item };
}

const listMarker = (block: Extract<Block, { kind: "list" }>, item: number) =>
	block.markers?.[item] ?? (block.ordered ? `${item + 1}.` : "•");

export const Markdown = memo(function Markdown({
	text,
	host,
	assistantParts,
	streaming = false,
	arrival = null,
	motion = null,
}: {
	text: string;
	assistantParts?: readonly AssistantPart[];
	/** A host that owns the long-press (Team Bridge's actions sheet); see
	 *  `HostSelection`. Pass a memoised object: this component is `memo`. */
	host?: HostSelection;
	streaming?: boolean;
	arrival?: StreamArrival | null;
	motion?: object | null;
}) {
	// The sidecar's prose and widget positions belong to a different source
	// from the legacy `text` that arrival tracks. Never use its offsets or
	// opacity wrappers for widgets: a stream settle must leave the figure,
	// disclosure focus and selected text mounted in place.
	const rich = useMemo(
		() =>
			assistantParts?.flatMap<MessageBlock>((part) =>
				part.kind === "markdown"
					? parseMarkdown(part.text)
					: [{ kind: "inline-ui", data: inlineUiData(part.value) }],
			),
		[assistantParts],
	);
	// Render the entire projection in its own commit. Arrival describes a
	// paint cue, never permission to hold back a word or change row height on
	// a later clock; scroll anchoring stays driven by the delivered projection.
	const previous = useRef<MarkdownFrame | null>(null);
	const old = previous.current;
	const source = useMemo(
		() => rich ?? parseMarkdownFrame(text, streaming, previous.current),
		[rich, streaming, text],
	);
	const frame = Array.isArray(source) ? null : source;
	useLayoutEffect(() => {
		previous.current = frame;
	}, [frame]);
	const blocks = Array.isArray(source) ? source : source.blocks;
	const activeMotion = frame && streaming ? motion : null;
	const [inkClock] = useState(() =>
		Platform.OS === "web" ? null : createNativeInkClock(),
	);
	useLayoutEffect(() => {
		// A final or reduced-motion commit stops paint, not the existing Text
		// nodes. Background/selection can stop the same clock without a render.
		inkClock?.retireUnless(activeMotion);
	}, [activeMotion, inkClock]);
	const from =
		activeMotion !== null && arrival && !arrival.sealed
			? arrival.previousText
			: null;
	const oldBlocks = from !== null && old?.text === from ? old.blocks : null;
	// A single update can grow prose and insert a card. Its raw source start,
	// not equality of the preceding rendered block, decides whether it is new.
	// A delimiter that adopts older source is not a birth.
	const boundary = from === "" || oldBlocks ? from?.length : undefined;
	const plainText = useCallback(
		() =>
			!Array.isArray(source)
				? blocksPlainText(source.blocks)
				: source
						.map((block) =>
							block.kind === "inline-ui"
								? inlineUiPlainText(block.data)
								: blocksPlainText([block]),
						)
						.join("\n\n"),
		[source],
	);
	return (
		/* The whole answer is ONE selection surface, so a drag can run across
		 *  paragraphs, lists and code (iOS mode; `selectable-message.tsx`). */
		<SelectableMessage
			text={plainText}
			textClassName={MESSAGE_BODY_CLASS}
			host={host}
		>
			<NativeInkClockContext.Provider value={inkClock}>
				{/* ONE gap container, and every block carries no outer margin of its own
				 * (`components.md` §22, "the container owns the gap"). Before this an
				 * answer's only separation was each block's own line-box leading: a code
				 * well met the next paragraph with ≈6 pt of half-leading and two
				 * paragraphs met at 0 pt, so nine different separations were all the same
				 * value. The gap is the `between-components` tier, desktop parity. */}
				<View className="gap-3">
					{blocks.map((block, index) => {
						if (block.kind === "inline-ui")
							return <InlineUiPreview key={index} data={block.data} />;
						const prior = oldBlocks?.[index];
						const start = frame?.starts[index];
						const born =
							boundary !== undefined &&
							start !== undefined &&
							start >= boundary;
						const append = born ? undefined : inlineAppend(prior, block);
						return (
							<MarkdownBlock
								key={index}
								block={block}
								append={append}
								birth={born ? arrival : null}
								motion={activeMotion}
							/>
						);
					})}
				</View>
			</NativeInkClockContext.Provider>
		</SelectableMessage>
	);
});

const MarkdownBlock = memo(function MarkdownBlock({
	block,
	append,
	birth,
	motion,
}: {
	block: Block;
	append: InlineAppend | undefined;
	birth: StreamArrival | null;
	motion: object | null;
}) {
	return (
		<StreamBlock
			birth={birth}
			motion={motion}
			initialOpacity={
				block.kind === "code" ? CODE_CARD_INITIAL_OPACITY : undefined
			}
		>
			<BlockBody block={block} append={append} motion={motion} />
		</StreamBlock>
	);
});

const BlockBody = memo(function BlockBody({
	block,
	append,
	motion,
}: {
	block: Block;
	append: InlineAppend | undefined;
	motion: object | null;
}) {
	const appendFrom = append?.from;
	switch (block.kind) {
		case "code": {
			const listing = (
				<CodeBlock lines={block.lines} language={block.language} />
			);
			// A closed ```mermaid fence draws as a diagram; the listing is
			// what it falls back to (still loading, or Pele refused it).
			return isDiagramBlock(block) ? (
				<DiagramBlock
					source={block.lines.join("\n")}
					language={block.language}
					fallback={listing}
				/>
			) : (
				listing
			);
		}
		case "heading":
			return (
				<Inline
					text={block.text}
					appendFrom={appendFrom}
					motion={motion}
					base={HEADING_CLASS[block.level] ?? "text-body-lg text-ink"}
				/>
			);
		case "list":
			return (
				<View className="gap-1">
					{block.items.map((item, itemIndex) => (
						<View
							key={itemIndex}
							className="flex-row gap-2"
							style={{
								paddingStart: (block.indents?.[itemIndex] ?? 0) * 8,
							}}
						>
							<Text className="text-body-read text-ink-dim" aria-hidden>
								{listMarker(block, itemIndex)}
							</Text>
							<View className="min-w-0 flex-1">
								<Inline
									text={item}
									appendFrom={
										append?.item === itemIndex ? appendFrom : undefined
									}
									motion={append?.item === itemIndex ? motion : null}
								/>
							</View>
						</View>
					))}
				</View>
			);
		case "quote":
			return (
				<View className="border-s-2 border-hairline ps-2">
					<Inline
						text={block.text}
						appendFrom={appendFrom}
						motion={motion}
						base="text-body-sm text-ink-muted"
					/>
				</View>
			);
		case "table":
			return <Table header={block.header} rows={block.rows} />;
		default:
			return (
				<Inline text={block.text} appendFrom={appendFrom} motion={motion} />
			);
	}
});
