// biome-ignore-all lint/suspicious/noArrayIndexKey: every list in this file is regenerated from the same source on each render (a parsed string, a diff, a todo phase), so position IS the identity — the case React's own key docs exempt. A content-derived key would be recomputed every frame to produce the same value.
import * as Clipboard from "expo-clipboard";
import {
	lazy,
	memo,
	type ReactNode,
	type RefObject,
	Suspense,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	Linking,
	Platform,
	Pressable,
	ScrollView,
	Text,
	type TextStyle,
	useWindowDimensions,
	View,
} from "react-native";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import { askIdSegments } from "@/features/session/ask-chip";
import { askChipsDrawn } from "@/features/session/ask-chip-host";
import { useChecklistItem } from "@/features/session/checklist";
import {
	type ChecklistMarker,
	checklistMarkers,
} from "@/features/session/checklist-markers";
import { AskIdChip } from "@/features/session/components/ask-id";
import { DiagramBlock } from "@/features/session/components/diagram-block";
import type { InlineImageGridLoader } from "@/features/session/components/inline-image-grid";
import { InlineReplyCard } from "@/features/session/components/inline-reply-card";
import {
	type InlineUiData,
	InlineUiPreview,
	inlineUiData,
	inlineUiPlainText,
} from "@/features/session/components/inline-ui-preview";
import type { MarkdownImageContext } from "@/features/session/components/markdown-image";
import {
	type HostSelection,
	SelectableMessage,
	useTextSelection,
} from "@/features/session/components/selectable-message";
import { SessionMentionChip } from "@/features/session/components/session-mention-chip";
import {
	CODE_CARD_INITIAL_OPACITY,
	StreamBlock,
	useWebStreamFade,
} from "@/features/session/components/stream-fade";
import { GroupInsetContext } from "@/features/session/components/trace-rail";
import { isDiagramBlock } from "@/features/session/diagram-source";
import { inlineChipLineHeight } from "@/features/session/inline-line-box";
import type { AssistantPart } from "@/features/session/inline-ui-parts";
import {
	type Block,
	blocksPlainText,
	type ImageBlockAdmission,
	type InlineSpan,
	parseInline,
	parseMarkdown,
	TABLE_BORDER_PT,
	tableColumnWidths,
	tableFadeGeometry,
	tablePricing,
} from "@/features/session/markdown";
import { resolveMarkdownImage } from "@/features/session/markdown-images";
import {
	isSessionScheme,
	openMarkdownLink,
	parseSessionHref,
	safeMarkdownHref,
} from "@/features/session/markdown-links";
import { NATIVE_MONO_FAMILY } from "@/features/session/mono-face";
import {
	colorWithAlpha,
	type FadePart,
	type FadeRun,
	splitFade,
} from "@/features/session/paced-reveal";
import {
	sessionChipsDrawn,
	useSessionChipHost,
} from "@/features/session/session-chip-host";
import type { StreamArrival } from "@/features/session/stream-arrival";
import {
	type MarkdownFrame,
	parseMarkdownFrame,
} from "@/features/session/streaming-markdown";
import { forcedTableScroll } from "@/features/session/table-scroll-hook";
import { usePacedText } from "@/features/session/use-paced-text";
import { t } from "@/i18n";
import { CONTROL, ROLE, SURFACE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { estimatedColumnWidth } from "@/ui/column";
import { LTR_TEXT, TEXT_END_CLASS, useIsRTL } from "@/ui/direction";
import { HORIZONTAL_SCROLL_PROPS } from "@/ui/horizontal-scroll";
import { TOUCH_FLOOR } from "@/ui/layout";
import { ScrollSafePressable } from "@/ui/scroll-safe-pressable";
import { useTextScale } from "@/ui/text-scale-provider";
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
// Keep the native image adapter out of Markdown hosts that never opt into
// recorded images; the leaf loads only when an image block actually renders.
const MarkdownImage = lazy(async () => {
	const { MarkdownImage: Component } = await import(
		"@/features/session/components/markdown-image"
	);
	return { default: Component };
});
// Same leaf rule as MarkdownImage: keep expo-image and the gallery out of
// Markdown hosts that never carry an image_grid sidecar.
const InlineImageGridView = lazy(async () => {
	const { InlineImageGrid: Component } = await import(
		"@/features/session/components/inline-image-grid"
	);
	return { default: Component };
});
const CARRIAGE_RETURN = /\r\n?/g;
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
		span.href &&
			!isSessionScheme(span.href) &&
			safeMarkdownHref(span.href) &&
			"text-info underline",
	);

// Split only at a space (without isolating bidi runs). Splitting a word can
// break shaping/ligatures; a combining mark after even a space can join it.
const SUFFIX_BOUNDARY = /[ \t\n\r]/;
const JOINING_START = /^(?:\p{M}|\p{Emoji_Modifier}|\u200c|\u200d)/u;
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

/**
 * The newest revealed words of a streaming paragraph (native).
 *
 * A native nested `Text` cannot animate opacity (`stream-fade.tsx`), and a
 * Reanimated prop on one is unsupported, so the fade is the one thing a nested
 * run CAN carry: its colour. Each piece is the paragraph's own ink at a lower
 * alpha, and it brightens as the pacing ticks (`use-paced-text.ts`) re-render
 * this paragraph: the fade costs no render of its own. Resolved here, in a
 * component that exists only while a tail is fading, so the token lookup is not
 * paid by every paragraph in the transcript.
 */
function FadedTail({
	parts,
	role,
}: {
	parts: readonly FadePart[];
	role: "ink" | "ink-muted";
}) {
	const ink = useTokenColor(role);
	return (
		<>
			{parts.map((part, index) => (
				<Text key={index} style={{ color: colorWithAlpha(ink, part.alpha) }}>
					{part.text}
				</Text>
			))}
		</>
	);
}

type SuffixSplit = { span: number; start: number; end: number; value: string };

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
 * THE ANIMATED TAIL IS NOT SPLIT. The streaming suffix is inserted at a byte
 * offset inside its span, and slicing that span into segments first would leave
 * the suffix's own text to be re-derived from a different string; a live id is
 * plain for the last frame of a stream and becomes a chip when the stream
 * settles, which is exactly when the reader could press it.
 */
const spanBody = ({
	span,
	chips,
	split,
	nodeRef,
	animate,
	faded = null,
	lineHeight,
}: {
	span: InlineSpan;
	chips: boolean;
	split: SuffixSplit | null;
	nodeRef: RefObject<Text | null>;
	animate: boolean;
	faded?: { runs: readonly FadeRun[]; role: "ink" | "ink-muted" } | null;
	/** The paragraph's own line box, for an ask chip nested in it (native). */
	lineHeight?: number;
}): ReactNode => {
	if (faded !== null) {
		/* The paced tail (native). Like the web suffix above, the animated tail is
		 * NOT chip-split: an ask id that is still fading is plain text, and
		 * becomes the chip when the stream settles, which is when it can be
		 * pressed. The settled head keeps its chips. */
		const { head, parts } = splitFade(span.text, faded.runs);
		return (
			<>
				{head.length > 0
					? spanBody({
							span: { ...span, text: head },
							chips,
							split: null,
							nodeRef,
							animate: false,
							lineHeight,
						})
					: null}
				<FadedTail parts={parts} role={faded.role} />
			</>
		);
	}
	if (split !== null) {
		return (
			<>
				{span.text.slice(0, split.start)}
				<InlineSuffix
					key={split.end}
					value={split.value}
					nodeRef={nodeRef}
					animate={animate}
				/>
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
					<AskIdChip key={index} id={segment.id} lineHeight={lineHeight} />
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
	fade = null,
}: {
	text: string;
	base?: string;
	appendFrom?: string;
	/** The paced tail of a streaming answer (native), on its LAST paragraph only. */
	fade?: readonly FadeRun[] | null;
}) {
	/* PARSED ONCE PER STRING (design pass item E, cause 2). The parse used to run
	 *  in the render body, so a panel re-render or a row re-render re-tokenised the
	 *  same text: on a long answer that is the frame budget spent on work whose
	 *  input did not change. */
	const spans = useMemo(() => parseInline(text), [text]);
	const chips = askChipsDrawn();
	const sessionHost = useSessionChipHost();
	const sessionChips = sessionChipsDrawn() && sessionHost !== null;
	const previous = useRef<{
		text: string;
		spans: InlineSpan[];
		split: SuffixSplit | null;
	} | null>(null);
	const nodeRef = useRef<Text>(null);
	const splitSpan =
		(nodeRef.current as unknown as Node | null)?.parentNode ?? null;
	const [, releaseSelection] = useState(false);
	const old = previous.current;
	let fresh: SuffixSplit | null = null;
	const last = spans.at(-1);
	const oldLast = old?.spans.at(-1);
	if (
		Platform.OS === "web" &&
		appendFrom !== undefined &&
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
		if (
			next.length > 0 &&
			!JOINING_START.test(next) &&
			!OPEN_CLUSTER_END.test(next) &&
			(typeof document === "undefined" ||
				document.getSelection?.()?.isCollapsed !== false) &&
			(SUFFIX_BOUNDARY.test(oldLast.text.slice(-1)) ||
				SUFFIX_BOUNDARY.test(next[0] ?? ""))
		) {
			fresh = {
				span: spans.length - 1,
				start: oldLast.text.length,
				end: last.text.length,
				value: next,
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
		!fresh &&
		priorSplit &&
		priorSpan &&
		sameSpan &&
		SAME_STYLE(priorSpan, sameSpan) &&
		sameSpan.text.startsWith(priorSpan.text.slice(0, priorSplit.end)) &&
		selectionIntersects(splitSpan)
			? priorSplit
			: null;
	const split = fresh ?? held;
	useLayoutEffect(() => {
		previous.current = { text, spans, split };
	}, [spans, split, text]);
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
	/* The chips' line box is the PREFERENCE's scale, not `effectiveScale`: RN
	 *  applies the platform's font scale to a `lineHeight` itself. */
	const { scale } = useTextScale();
	const chipLineHeight =
		Platform.OS === "web"
			? undefined
			: inlineChipLineHeight(base ?? MESSAGE_BODY_CLASS, scale);
	const renderedSpans: ReactNode[] = [];
	for (let index = 0; index < spans.length; index += 1) {
		const span = spans[index];
		if (!span) continue;
		if (span.href !== undefined && isSessionScheme(span.href)) {
			const sessionId = parseSessionHref(span.href);
			if (sessionChips && sessionId !== null) {
				// Coalesce formatted child spans (e.g. `[Fix **auth**](session://<id>)`)
				// sharing the same session href into one inline mention chip.
				let label = span.text;
				const href = span.href;
				while (index + 1 < spans.length && spans[index + 1]?.href === href) {
					index += 1;
					label += spans[index]?.text ?? "";
				}
				renderedSpans.push(
					<SessionMentionChip
						key={index}
						sessionId={sessionId}
						fallbackLabel={label}
						lineHeight={chipLineHeight}
					/>,
				);
			} else {
				// Untrusted surface or malformed `session:` destination: render as
				// inert inline text and never hand to `safeMarkdownHref` / `Linking`.
				renderedSpans.push(
					<Text
						key={index}
						className={spanClass(span)}
						style={inlineSpanStyle(span, chipLineHeight)}
					>
						{span.text}
					</Text>,
				);
			}
			continue;
		}
		const publicHref =
			span.href !== undefined ? safeMarkdownHref(span.href) : null;
		renderedSpans.push(
			<Text
				// Index keys are correct here: the spans are regenerated from the same
				// string on every frame, so position IS the identity.
				key={index}
				className={spanClass(span)}
				style={inlineSpanStyle(span, chipLineHeight)}
				{...(Platform.OS === "web" && publicHref !== null
					? {
							href: publicHref,
							hrefAttrs: { target: "_blank", rel: "noopener noreferrer" },
						}
					: {})}
				accessibilityRole={publicHref !== null ? "link" : undefined}
				onPress={
					publicHref !== null
						? (event) => {
								// A link tap must not also trigger the transcript row's actions.
								event.stopPropagation();
								event.preventDefault();
								// React Native's openURL is an instance method; keep Linking as its
								// receiver rather than passing a detached function to the wrapper.
								void openMarkdownLink(span.href ?? "", (url) =>
									Linking.openURL(url),
								);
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
					lineHeight: chipLineHeight,
					// Only a plain last span carries the tail: a link or a code chip
					// keeps its own colour, and the next frame's words are plain.
					faded:
						fade !== null &&
						index === spans.length - 1 &&
						!span.code &&
						span.href === undefined
							? {
									runs: fade,
									role: base?.includes("text-ink-muted") ? "ink-muted" : "ink",
								}
							: null,
				})}
			</Text>,
		);
	}
	return (
		<Text
			selectable={leafSelectable}
			selectionColor={selectionColor}
			{...accessibility}
			className={cx(base ?? MESSAGE_BODY_CLASS)}
			style={INLINE_WRAP}
		>
			{renderedSpans}
		</Text>
	);
});

/** React Native has no `<i>`; the text style is the only italic it has, and it is
 *  declared once so the inline parser's `italic` is not a silent no-op. */
const ITALIC: TextStyle = { fontStyle: "italic" };
const inlineSpanStyle = (
	span: InlineSpan,
	lineHeight?: number,
): TextStyle | undefined => {
	const mono = span.code ? nativeMono() : undefined;
	/* A code chip takes its paragraph's line box (`inline-line-box.ts`: iOS sets
	 *  the whole paragraph from its first character, so a code-first paragraph was
	 *  drawn at the chip's own, tighter line height). Native only: `nativeMono()`
	 *  is `undefined` on web, which keeps web byte-identical. */
	const chip =
		mono && lineHeight !== undefined ? { ...mono, lineHeight } : mono;
	if (chip && span.italic) return { ...chip, ...ITALIC };
	return chip ?? (span.italic ? ITALIC : undefined);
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

type MessageBlock =
	| Block
	| { kind: "inline-ui"; data: InlineUiData; partIndex: number };

/** Session authority for `image_grid` byte loads. Only the session transcript
 *  supplies it; Library, Bridge and notification Markdown hosts leave it off so
 *  a grid there renders labelled unavailable slots and never fetches. */
export type MarkdownImageGridContext = {
	sessionId: string;
	messageId: string;
	loadInlineImage?: InlineImageGridLoader;
};

export const Markdown = memo(function Markdown({
	messageId,
	text,
	host,
	assistantParts,
	streaming = false,
	arrival = null,
	motion = null,
	imageContext,
	imageGridContext,
}: {
	messageId?: string;
	text: string;
	assistantParts?: readonly AssistantPart[];
	/** A host that owns the long-press (Team Bridge's actions sheet); see
	 *  `HostSelection`. Pass a memoised object: this component is `memo`. */
	host?: HostSelection;
	streaming?: boolean;
	arrival?: StreamArrival | null;
	motion?: object | null;
	/** Only the session assistant row supplies this; other Markdown hosts keep
	 *  the legacy inline reading of standalone image syntax. */
	imageContext?: MarkdownImageContext;
	imageGridContext?: MarkdownImageGridContext;
}) {
	const imageBlocks = useMemo<ImageBlockAdmission>(() => {
		if (imageContext === undefined) return false;
		const { beat, client, cwd, messageId } = imageContext;
		if (beat === undefined || client === undefined) return false;
		// The row memo replaces this function whenever its anchor, files, version,
		// or capability changes; streaming frame reuse therefore shares that identity.
		return (src) => resolveMarkdownImage(src, beat, cwd, messageId) !== null;
	}, [imageContext]);
	// The sidecar's prose and widget positions belong to a different source
	// from the legacy `text` that arrival tracks. Never use its offsets or
	// opacity wrappers for widgets: a stream settle must leave the figure,
	// disclosure focus and selected text mounted in place.
	const rich = useMemo(() => {
		const prose =
			assistantParts
				?.map((part) => (part.kind === "markdown" ? part.text : ""))
				.join("") ?? text;
		const markers =
			messageId && !streaming ? checklistMarkers(messageId, prose) : undefined;
		if (!assistantParts && !markers?.size) return undefined;
		// A widget splits rendering, not identity. Bind candidate positions
		// against all prose in the authenticated envelope, not the fallback.
		let nextLine = 0;
		const parse = (source: string) => {
			if (!markers?.size)
				return parseMarkdown(
					source,
					undefined,
					undefined,
					undefined,
					imageBlocks,
				);
			// Normalize only after slicing the wire projection at its UTF-16
			// widget offsets. The parser and marker index count the same lines.
			const normalized = source.replace(CARRIAGE_RETURN, "\n");
			const first = nextLine;
			nextLine += normalized.split("\n").length - 1;
			return parseMarkdown(
				normalized,
				undefined,
				undefined,
				(i) => markers.get(first + i),
				imageBlocks,
			);
		};
		return (
			assistantParts?.flatMap<MessageBlock>((part, partIndex) =>
				part.kind === "markdown"
					? parse(part.text)
					: [{ kind: "inline-ui", data: inlineUiData(part.value), partIndex }],
			) ?? parse(text)
		);
	}, [assistantParts, imageBlocks, messageId, streaming, text]);
	/* PACED REVEAL (native, legacy `text` only). The answer is held back and
	 * released a word at a time (`use-paced-text.ts`), here, inside the one
	 * message that is streaming. Off for the sidecar's rich parts (their blocks
	 * come from a different source and a widget must not be cut mid-figure), on
	 * web (which has its own word fade), and whenever `motion` is null: not
	 * live, reduced motion, or the OS has not yet said motion is allowed. */
	const pacing =
		streaming &&
		motion !== null &&
		assistantParts === undefined &&
		Platform.OS !== "web";
	const pace = usePacedText(
		text,
		pacing,
		// A row that appears WITH its stream is paced from its first word; a
		// cell mounted later (virtualiser) shows what exists and paces the rest.
		arrival !== null && !arrival.sealed && arrival.previousText === "",
	);
	const shownText = pacing ? pace.text : text;
	const previous = useRef<MarkdownFrame | null>(null);
	const old = previous.current;
	const source = useMemo(
		() =>
			rich ??
			parseMarkdownFrame(shownText, streaming, previous.current, imageBlocks),
		[imageBlocks, rich, streaming, shownText],
	);
	const frame = Array.isArray(source) ? null : source;
	useLayoutEffect(() => {
		previous.current = frame;
	}, [frame]);
	const blocks = Array.isArray(source) ? source : source.blocks;
	/* Where this commit's new source begins. Unpaced: the arrival's own previous
	 * text (one commit per frame). Paced: commits are ticks, which the arrival
	 * does not describe, so the boundary is what THIS message last drew; only the
	 * mount commit consults the arrival, to tell a new row from a late mount. */
	const from =
		!frame || motion === null
			? null
			: pacing
				? old !== null
					? shownText.startsWith(old.text)
						? old.text
						: null
					: arrival && !arrival.sealed
						? arrival.previousText
						: null
				: !arrival || arrival.sealed
					? null
					: arrival.previousText;
	const oldBlocks = from !== null && old?.text === from ? old.blocks : null;
	// A single update can grow prose and insert a card. Its raw source start,
	// not equality of the preceding rendered block, decides whether it is new.
	// A delimiter that adopts older source is not a birth.
	const boundary = from === "" || oldBlocks ? from?.length : undefined;
	const plainText = useCallback(
		() =>
			!Array.isArray(source)
				? // Copy and select-all read what the stream DELIVERED, not the
					// ≤300 ms of it still being paced in.
					blocksPlainText(
						shownText === text
							? source.blocks
							: parseMarkdown(
									text,
									undefined,
									undefined,
									undefined,
									imageBlocks,
								),
					)
				: source
						.map((block) =>
							block.kind === "inline-ui"
								? inlineUiPlainText(block.data)
								: blocksPlainText([block]),
						)
						.join("\n\n"),
		[imageBlocks, source, shownText, text],
	);
	return (
		/* The whole answer is ONE selection surface, so a drag can run across
		 *  paragraphs, lists and code (iOS mode; `selectable-message.tsx`). */
		<SelectableMessage
			text={plainText}
			textClassName={MESSAGE_BODY_CLASS}
			host={host}
		>
			{/* ONE gap container, and every block carries no outer margin of its own
			 * (`components.md` §22, "the container owns the gap"). Before this an
			 * answer's only separation was each block's own line-box leading: a code
			 * well met the next paragraph with ≈6 pt of half-leading and two
			 * paragraphs met at 0 pt, so nine different separations were all the same
			 * value. The gap is the `between-components` tier, desktop parity. */}
			<View className="gap-3">
				{blocks.map((block, index) => {
					if (block.kind === "inline-ui") {
						if (block.data.imageGrid)
							return (
								<Suspense
									key={index}
									fallback={<Inline text={block.data.imageGrid.title} />}
								>
									<InlineImageGridView
										value={block.data.imageGrid}
										sessionId={imageGridContext?.sessionId ?? ""}
										messageId={imageGridContext?.messageId ?? messageId ?? ""}
										partIndex={block.partIndex}
										loadInlineImage={imageGridContext?.loadInlineImage}
									/>
								</Suspense>
							);
						return block.data.reply ? (
							<InlineReplyCard
								key={index}
								messageId={streaming ? undefined : messageId}
								index={block.partIndex}
								card={block.data.reply}
								fallback={inlineUiPlainText(block.data)}
							/>
						) : (
							<InlineUiPreview key={index} data={block.data} />
						);
					}
					const prior = oldBlocks?.[index];
					const start = frame?.starts[index];
					const born =
						boundary !== undefined && start !== undefined && start >= boundary;
					const appendFrom =
						!born &&
						prior?.kind === block.kind &&
						"text" in prior &&
						"text" in block &&
						block.text !== prior.text &&
						block.text.startsWith(prior.text)
							? prior.text
							: undefined;
					return (
						<MarkdownBlock
							key={index}
							block={block}
							appendFrom={appendFrom}
							birth={born ? motion : null}
							motion={frame ? motion : null}
							// Only the LAST block can hold the newest words.
							fade={index === blocks.length - 1 ? pace.fade : null}
							imageContext={imageContext}
							blockIndex={index}
						/>
					);
				})}
			</View>
		</SelectableMessage>
	);
});

const MarkdownBlock = memo(function MarkdownBlock({
	block,
	appendFrom,
	birth,
	motion,
	fade,
	imageContext,
	blockIndex,
}: {
	block: Block;
	appendFrom: string | undefined;
	birth: object | null;
	motion: object | null;
	fade: readonly FadeRun[] | null;
	imageContext: MarkdownImageContext | undefined;
	blockIndex: number;
}) {
	return (
		<StreamBlock
			birth={birth}
			motion={motion}
			initialOpacity={
				block.kind === "code" ? CODE_CARD_INITIAL_OPACITY : undefined
			}
		>
			<BlockBody
				block={block}
				appendFrom={appendFrom}
				fade={fade}
				imageContext={imageContext}
				blockIndex={blockIndex}
			/>
		</StreamBlock>
	);
});

// A full touch target for the mark. Two Markdown spaces step a nested
// list by one circle and its gap; wrap lines stay in the label column.
const TASK_COLUMN = 48;
const TASK_INDENT = 16;

function TaskItem({
	task,
	text,
	indent,
}: {
	task: ChecklistMarker;
	text: string;
	indent: number;
}) {
	/* Checklist status words below come from t(): subscribe here rather than
	 * invalidating Markdown's parsed-block memos or BlockBody's row memo. */
	useLocaleFrame();
	const { checked, toggle, failed, retrying } = useChecklistItem(task);
	const { enter } = useTextSelection();
	const [focused, setFocused] = useState(false);
	const [hovered, setHovered] = useState(false);
	const ink = useTokenColor("on-accent");
	const label = text.slice(3).trimStart();
	// The mark follows the first line, not the height of a wrapped label. A
	// View does not receive the platform's font multiplier like a Text does.
	const { effectiveScale } = useTextScale();
	const firstLine = inlineChipLineHeight(MESSAGE_BODY_CLASS, effectiveScale);
	const diameter = 20;
	const vertical = Math.max(4, (TOUCH_FLOOR - firstLine) / 2);
	const press = {
		onPress: toggle,
		onLongPress: enter,
		onHoverIn: () => setHovered(true),
		onHoverOut: () => setHovered(false),
	};
	return (
		<View style={{ paddingStart: indent * TASK_INDENT }}>
			<View className="flex-row" style={{ minHeight: TOUCH_FLOOR }}>
				<Pressable
					{...press}
					aria-checked={checked}
					accessibilityRole={ROLE.checkbox}
					accessibilityState={{ checked, disabled: !toggle }}
					accessibilityLabel={parseInline(label)
						.map((span) => span.text)
						.join("")}
					onFocus={() => setFocused(true)}
					onBlur={() => setFocused(false)}
					style={{ width: TASK_COLUMN, paddingVertical: vertical }}
					className="shrink-0 items-start ps-4"
				>
					<View
						aria-hidden
						style={{
							width: diameter,
							height: diameter,
							marginTop: Math.max(0, (firstLine - diameter) / 2),
						}}
						className={cx(
							"items-center justify-center rounded-full border",
							checked
								? "border-accent bg-accent"
								: hovered || focused
									? "border-accent"
									: "border-border-control",
							focused && "outline outline-2 outline-offset-2 outline-accent",
						)}
					>
						{checked ? (
							<Svg width={16} height={16} viewBox="0 0 16 16">
								<Path
									d="m3 8 3.2 3.2L13 4.5"
									stroke={ink}
									strokeWidth={2}
									strokeLinecap="round"
									strokeLinejoin="round"
									fill="none"
								/>
							</Svg>
						) : null}
					</View>
				</Pressable>
				{/* An accessible iOS container hides its descendants. Keep the link
			    and Select text leaf beside the checkbox, not inside it. */}
				<Pressable
					{...press}
					accessible={false}
					focusable={false}
					className="min-w-0 flex-1"
					style={{ paddingVertical: vertical }}
				>
					<Inline
						text={label}
						base={
							checked
								? "text-body-read text-ink-muted line-through"
								: MESSAGE_BODY_CLASS
						}
					/>
				</Pressable>
			</View>
			{retrying ? (
				<Text
					accessibilityLiveRegion="polite"
					style={{ paddingStart: TASK_COLUMN }}
					className="text-meta text-ink-muted"
				>
					{t("relay.health.reconnecting")}
				</Text>
			) : null}
			{failed ? (
				<Text
					accessibilityRole="alert"
					style={{ paddingStart: TASK_COLUMN }}
					className="text-meta text-danger"
				>
					{t("relay.transcript.checklist_failed")}
				</Text>
			) : null}
		</View>
	);
}

const BlockBody = memo(function BlockBody({
	block,
	appendFrom,
	fade,
	imageContext,
	blockIndex,
}: {
	block: Block;
	appendFrom: string | undefined;
	fade: readonly FadeRun[] | null;
	imageContext: MarkdownImageContext | undefined;
	blockIndex: number;
}) {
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
					base={HEADING_CLASS[block.level] ?? "text-body-lg text-ink"}
					fade={fade}
				/>
			);
		case "list": {
			const mixed = block.tasks?.some(Boolean);
			return (
				<View className="gap-1">
					{block.items.map((item, itemIndex) => {
						const task = block.tasks?.[itemIndex];
						if (task)
							return (
								<TaskItem
									key={itemIndex}
									task={task}
									text={item}
									indent={block.indents?.[itemIndex] ?? 0}
								/>
							);
						return (
							<View
								key={itemIndex}
								className="flex-row gap-2"
								style={{
									paddingStart:
										(block.indents?.[itemIndex] ?? 0) *
										(mixed ? TASK_INDENT : 8),
								}}
							>
								<Text
									className={cx(
										"text-body-read text-ink-dim",
										mixed && TEXT_END_CLASS,
									)}
									style={mixed ? { minWidth: TASK_COLUMN - 8 } : undefined}
									aria-hidden
								>
									{block.markers?.[itemIndex] ??
										(block.ordered ? `${itemIndex + 1}.` : "•")}
								</Text>
								<View className="min-w-0 flex-1">
									<Inline
										text={item}
										fade={itemIndex === block.items.length - 1 ? fade : null}
									/>
								</View>
							</View>
						);
					})}
				</View>
			);
		}
		case "quote":
			return (
				<View className="border-s-2 border-hairline ps-2">
					<Inline
						text={block.text}
						appendFrom={appendFrom}
						base="text-body-sm text-ink-muted"
						fade={fade}
					/>
				</View>
			);
		case "table":
			return <Table header={block.header} rows={block.rows} />;
		case "image":
			return imageContext ? (
				<Suspense
					fallback={
						<Inline text={block.alt} appendFrom={appendFrom} fade={fade} />
					}
				>
					<MarkdownImage
						block={block}
						context={imageContext}
						index={blockIndex}
					/>
				</Suspense>
			) : (
				<Inline text={block.alt} appendFrom={appendFrom} fade={fade} />
			);
		default:
			return <Inline text={block.text} appendFrom={appendFrom} fade={fade} />;
	}
});
