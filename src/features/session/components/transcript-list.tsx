import {
	memo,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	AccessibilityInfo,
	FlatList,
	type LayoutChangeEvent,
	type NativeScrollEvent,
	type NativeSyntheticEvent,
	Platform,
	Text,
	View,
	type ViewStyle,
} from "react-native";
import { KeyboardGestureArea } from "react-native-keyboard-controller";

import type { TodoPhase, TranscriptEntry } from "@/contracts";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import type { AnchorReader } from "@/features/session/completion-ack";
import { anchorBottomVisible } from "@/features/session/completion-visibility";
import type { BridgeBodyLoader } from "@/features/session/components/bridge-card-body";
import { GroupGuides } from "@/features/session/components/group-guides";
import { ChartDataResizeContext } from "@/features/session/components/inline-ui-preview";
import { JumpToLatestChip } from "@/features/session/components/jump-to-latest-chip";
import { OlderHistoryEdge } from "@/features/session/components/older-history-edge";
import { QuietGroupBar } from "@/features/session/components/quiet-group-bar";
import {
	SupplementBlock,
	type SupplementClient,
} from "@/features/session/components/supplement-block";
import { InlineTodos } from "@/features/session/components/todos-panel";
import type { EntryDetailsLoader } from "@/features/session/components/tool-row";
import {
	GROUP_INSET_CLASS,
	GROUP_STEP_PT,
	GroupInsetContext,
	groupDepth,
	SPACING_TIER_CLASS,
	spacingTiersOf,
	type TranscriptSpacingTier,
	tailSpacingTier,
} from "@/features/session/components/trace-rail";
import {
	TranscriptEdgeFades,
	type TranscriptEdgeFadesHandle,
} from "@/features/session/components/transcript-edge-fades";
import { TranscriptRow } from "@/features/session/components/transcript-row";
import { LiveTurnBar, TurnBar } from "@/features/session/components/turn-bar";
import {
	type InlinePlan,
	useInlineTodos,
} from "@/features/session/components/use-inline-todos";
import type { ComposerCompaction } from "@/features/session/composer-compaction";
import { type RevealSubject, revealTarget } from "@/features/session/find";
import { groupContainment } from "@/features/session/group-containment";
import {
	anchoredScrollTop,
	historyTopReached,
} from "@/features/session/history-scroll";
import { inlineChartsContainerTouch } from "@/features/session/inline-chart-touch";
import { ReplyAnchorContext } from "@/features/session/inline-replies";
import {
	bottomArrival,
	contentArrival,
	JUMP_CUE_ARRIVED,
	JUMP_CUE_AT_TAIL,
	JUMP_CUE_AWAY,
	type JumpCue,
	jumpCueShown,
	NO_BOTTOM,
	NO_TAIL_CONTENT,
	nextBottomMark,
	type TailContent,
	withArrival,
	withAtTail,
} from "@/features/session/jump-cue";
import { keyboardDragPlan } from "@/features/session/keyboard-drag";
import type { LiveBarSpec } from "@/features/session/live-bar";
import {
	canonicalRowKey,
	projectTranscript,
} from "@/features/session/projection";
import {
	createReaderScrollHold,
	type ReaderScrollHold,
	restsAtTail,
} from "@/features/session/reader-scroll-hold";
import {
	isReplyQuoteOpen,
	type ReplyQuoteOpen,
} from "@/features/session/reply-quote-open";
import {
	reuseItems,
	reuseMap,
	reuseRows,
} from "@/features/session/row-identity";
import { scrollAnchorFromHook } from "@/features/session/scroll-hook";
import {
	createStreamArrivalSlot,
	StreamArrivalContext,
	useStreamArrival,
} from "@/features/session/stream-arrival";
import { beatLive, type SupplementBeat } from "@/features/session/supplements";
import {
	textSelectionContainerScroll,
	textSelectionContainerTouch,
	textSelectionContainerTouchCancel,
	textSelectionContainerTouchEnd,
} from "@/features/session/text-selection";

/* One list-level touch start serves both tap-outside rules: it may end a text
 *  selection (on lift) and it dismisses a chart's pinned mark when the touch
 *  began outside every chart (inline-chart.tsx, X7). Module scope keeps the
 *  FlatList prop stable. */
const onListTouchStart = () => {
	textSelectionContainerTouch();
	inlineChartsContainerTouch();
};

import type { HistoryGapNotice } from "@/features/session/history-window";
import {
	edgeFadeLevels,
	type ScrollPresence,
	TRANSCRIPT_FADE_PT,
} from "@/features/session/transcript-presence";
import {
	condensePlan,
	type FoldView,
	groupPlan,
	type LatchedTurn,
	parseExpandHook,
	type QuietGroup,
	syncSegmentStartAnchors,
	type TranscriptItem,
} from "@/features/session/turn-condensing";
import { useUnderflowFill } from "@/features/session/use-underflow-fill";
import {
	collapseScrollOffset,
	UserMessageCollapseContext,
} from "@/features/session/user-message-clamp";
import {
	nextAtTail,
	rowLayout,
	rowOffsets,
	TAIL_CLAMP_OFFSET_PT,
	tailStartIndex,
	windowPolicy,
} from "@/features/session/windowing";
import { t } from "@/i18n";
import {
	CONTROL,
	completionAnchorId,
	REGION,
	transcriptRowId,
} from "@/ui/a11y";
import { useReducedMotion } from "@/ui/appearance";
import { Button } from "@/ui/components/button";
import { cx } from "@/ui/variants";

/**
 * The transcript: virtualised, tail-following, and never blank.
 *
 * **Virtualised for the long case, not the common one.** The relay's own
 * `long-transcript` scenario is 520 rows and every row can change height while it
 * streams, so the list is a `FlatList` with a window derived from the viewport
 * (`windowing.ts`) rather than a plain scroller. `getItemLayout` answers from the
 * MEASURED height cache (`windowing.ts`'s layout facts): a row that has laid out
 * once keeps the height it laid out with, so the list can place itself and jump
 * to an index without the virtualiser guessing, and a row nobody has seen yet
 * falls back to the estimate.
 *
 * **The first frame is the tail.** The list OPENS at the last screenful
 * (`initialScrollIndex`, `tailStartIndex`) instead of rendering from the top and
 * being scrolled down afterwards by `onContentSizeChange`. That mattered because
 * the old path's first frame was the top of the conversation at estimated
 * heights, and every later frame was a correction the reader watched: the tail
 * pin is now a clamp to the content's end (`TAIL_CLAMP_OFFSET_PT`) that only
 * runs while the reader is already at the tail — the auto-follow below, not the
 * thing that decides where the list starts. `initialScrollIndex` is deliberately
 * NOT passed when this session has a saved offset to restore or a capture hook
 * asked for the top: those are the two cases where the reader is not going to
 * the tail, and opening there first would be a jump they see.
 *
 * **Auto-follow only at the tail.** The view follows new content while the reader
 * is already at the bottom, and stops the moment they scroll up — the web client
 * learned this the hard way (PR #1784's U27/U28): a repaint that yanks the reader
 * back to the bottom while they are reading is worse than missing the newest line,
 * because the thing they were reading moves. The band is measured in points rather
 * than pixels so it means the same thing on every density.
 *
 * **The last-good rows stay on screen through a connection loss** — that is the
 * projection store's `stale beats blank` rule, and this component inherits it by
 * simply rendering whatever rows it is given. It never clears on its own.
 *
 * **Completed turns condense; the active one never does.** Which turns collapse
 * into a summary bar, and what the bar says, is `turn-condensing.ts`'s decision
 * (pure, and pinned by its no-un-condense-jitter test). It is APPLIED here
 * because the list is where the rendered rows and their measured heights live:
 * the collapse and the anchor geometry must agree about what occupies the
 * screen, or one of them is lying.
 */
export type TranscriptListProps = {
	sessionId: string;
	/** Host cwd used only to match recorded Markdown image identities. */
	cwd?: string;
	/** Never restore or publish a hosted session's position in the account map. */
	ephemeral?: boolean;
	entries: TranscriptEntry[];
	/** Only a session owner can supply the current snapshot; older turns replay receipts. */
	todos?: TodoPhase[];
	todosBlocked?: boolean;
	loadOlder?: () => Promise<void>;
	/** Continues filling the newest disconnected gap (`HistoryWindow.heal`):
	 *  the quiet gap row's Load action. Never jumps or clears loaded pages. */
	healHistory?: () => Promise<void>;
	/** Repeats the history read that failed; see `historyErrorScope`. */
	retryHistory?: () => Promise<void>;
	/** Which read failed: a newest-page refresh retries as a refresh and says so;
	 *  an older page retries that page. */
	historyErrorScope?: "newest" | "older" | null;
	loadingOlder?: boolean;
	hasOlder?: boolean;
	/** `olderFillReady`: the list may page older on its own while its first
	 *  window is shorter than the viewport or shows no conversation row
	 *  (`underflow-fill.ts`, issue #322). Off unless the caller passes it. */
	olderFillReady?: boolean;
	historyGap?: HistoryGapNotice | null;
	/** Entry id of the first row after the newest hole; the gap marker sits there. */
	historyGapBefore?: string | null;
	historyError?: string | null;
	/** The row that carries `transcript-streaming`, or `null` when settled. */
	streamingRowId: string | null;
	streamArrivalEpoch?: number | null;
	streamArrivalTail?: TranscriptEntry | null;
	/** Whether a turn is running in this transcript right now. Decides whether
	 *  the NEWEST turn may condense: an idle session condenses its finished last
	 *  turn immediately (the relay's `!live` rule), a live one never touches it.
	 *  When omitted it is read off the props that already mean "a turn is
	 *  running" — a streaming row or an actionable turn interrupt. A caller that
	 *  knows the run state without those signals (a retained busy visit, a
	 *  subagent view, the startup transcript) passes it explicitly. */
	turnLive?: boolean;
	/** Resolves an attachment's bytes. */
	loadImage?: (entryId: string, index: number) => Promise<string | null>;
	loadFile?: (
		entryId: string,
		index: number,
	) => Promise<import("@/relay").ImageBytes>;
	loadInlineImage?: (src: string) => Promise<import("@/relay").ImageBytes>;
	/** Opens a subagent's own view. */
	onOpenAgent?: (jobId: string) => void;
	/** Opens the full-screen player for a video artifact a generation row
	 *  carries (threaded to the card; the screen owns the route push). */
	onOpenVideo?: (entryId: string, index: number) => void;
	/** Loads an inbound Team Bridge card's body; supplied only when the relay
	 *  serves the route (`bridgeCardBodyServed`), so an old relay's receipt
	 *  rows render exactly as before. */
	loadBridgeBody?: BridgeBodyLoader;
	/** Loads full tool details on expand for entries marked `details_lazy: true`. */
	loadEntryDetails?: EntryDetailsLoader;
	/** The turn interrupt, threaded to image-gen cards (the composer's Stop
	 *  path). `undefined` while no live turn can be acted on; resolves whether
	 *  the request reached the relay (review round 1, F2). */
	onCancelTurn?: () => Promise<boolean>;
	/** Rendered when there are no rows at all (a seeded but empty session). An
	 *  ELEMENT rather than arbitrary nodes, because `ListEmptyComponent` takes a
	 *  component or an element and not a node list. */
	empty?: React.ReactElement | null;
	/** Rendered above the rows, inside the scroller: the status strip. */
	header?: React.ReactNode;
	/** Complete status/recovery content after the actual rows. An element, not a
	 * component factory: changing notice props must not remount the list or input. */
	footer?: React.ReactElement | null;
	/** The pending rows for what the reader just sent (`pending-echo.ts`),
	 *  painted after the last real row and BEFORE the status footer: they are
	 *  the transcript's next rows, not a notice about it. Separate from `footer`
	 *  so the footer stays the notice alone, and outside `data` so a send leaves
	 *  every memoised row untouched. An element so the screen can memoise it. */
	pending?: React.ReactElement | null;
	/** Ask for the turn's ONE live indicator in the gap where no row carries it
	 *  (`LiveBarSpec`). `null`/absent where another surface owns the indicator
	 *  (short landscape keeps the working line in its status sheet) or no turn is
	 *  live. The list adds the bar only when the plan it just drew has no live
	 *  carrier, so it is never beside a shimmering turn bar or streaming answer
	 *  text. */
	liveBar?: LiveBarSpec | null;
	/** An ACCEPTED send's mark (`useComposer().sendMark`). When it changes the list
	 *  snaps to the end; typing does not move it. A send-only mark, not
	 *  `sending`: that flag is also true while Approve/Deny, an ask answer, a retry
	 *  or a slash TAP is in flight, and none of those is a message leaving this
	 *  composer (code review round 1, R2). The screen owns the composer, so this is
	 *  the screen's fact, not one the list can infer from its rows. */
	sendMark?: number;
	/** The entry id whose BOTTOM the ack gate watches — the completion
	 *  attention's `anchor_id` (ADR 0006 §3.1). `null` when nothing is being
	 *  watched. */
	anchorId?: string | null;
	/** Never send geometry for a decorative anchor without a receipt token. */
	anchorToken?: string | null;
	/** Read only at receipt time. The mounted marker owns this callback. */
	anchorReader?: RefObject<AnchorReader | null>;
	/** The landed find hit: its row wears the selection wash while it is the
	 *  current hit, and nothing otherwise. A colour wash alone is never the
	 *  only signal — the find bar's `n of m` and the results list's selected
	 *  row state the same fact in words. */
	highlightId?: string | null;
	/** A jump request from the find session: reveal this entry — open the
	 *  condensed turn that hides it (the desktop's expand-first walk), scroll
	 *  to it, and let the wash say where it is. `nonce` distinguishes two
	 *  landings on the same id (stepping wraps), so a repeat still re-runs. */
	reveal?: { id: string; nonce: number; key?: string } | null;
	/** Turn supplements (memo §2.4/§3.1 row 18): the projection's newest beat
	 *  per ANCHOR — `{anchor: beat}`, read once by the screen. The block renders
	 *  under the assistant row whose `id` the beat names; absent map (an older
	 *  relay) renders exactly today's transcript. */
	supplements?: Record<string, SupplementBeat>;
	/** The projection's own process identity, for the stale-row rule's
	 *  `job_live` (`beatLive`): 0 is a disk rebuild. */
	projectionPid?: number;
	/** The block's host calls (documents, callouts, the three ops) — threaded
	 *  from the screen; absent on a route-less screen, where a beat still
	 *  renders its files and lines but no frame can fetch. */
	supplementClient?: SupplementClient;
	/** The transcript's scroll signal, owned by the screen and shared with the
	 *  checkpoint rail (`transcript-presence.ts`). Optional: a host with no rail
	 *  to drive simply keeps its marks static. */
	presence?: ScrollPresence;
	/** The composer's scroll-compaction signal (`composer-compaction.ts`), owned
	 *  by the screen. The list reports the READER'S gestures into it — drag
	 *  begin/end with release velocity, momentum, offset and distance to the
	 *  tail — and asks it to grow on a jump/send. Optional: a host with no
	 *  composer to shrink passes none. */
	compaction?: ComposerCompaction;
	testID: string;
};

/** How close to the bottom still counts as "at the tail", in points. A finger
 *  leaves the viewport within a few points of the end; demanding exact equality
 *  would silently stop following on almost every device. */
const TAIL_BAND_PT = 48;

/** Shared empty fold array for `groupContainment` (single-tier condensing emits
 *  no nested `FoldBar`s inside expanded tool groups). */
const NO_FOLDS: readonly FoldView[] = [];

/** No turns open — a shared empty so a session-switch reset bails out of a
 *  render instead of committing an equal-but-new set. */
const NO_TURNS: ReadonlySet<string> = new Set();
type RowDisclosure = { open?: boolean; quotes?: ReplyQuoteOpen };
/** No row overrides: every row shows its own default (closed, or open for a
 *  bang-mode `user_run` tool row — see `ToolRow`). */
const NO_ROW_OVERRIDES: ReadonlyMap<string, RowDisclosure> = new Map();
const REVEALED_ROW: RowDisclosure = {
	open: true,
	quotes: { defaultOpen: true },
};

/** The list's key function, hoisted: an inline arrow is a NEW prop on every
 *  render, which is a fresh reason for the virtualiser to re-run its cells. */
const keyOfItem = (item: TranscriptItem): string => item.id;

/** The transcript's own bottom breathing room: the 16 pt between-sections floor
 *  PLUS the fade band, so no row's chevron — a collapsed row's, or the last
 *  row's own disclosure — ever rests inside the bottom fade at rest (design item
 *  8's acceptance rule). Hoisted for the same reason as the key function: an
 *  object literal in the JSX is a new style on every render. */
const CONTENT_CONTAINER_STYLE: ViewStyle = {
	paddingBottom: TRANSCRIPT_FADE_PT + 16,
};

/** Resolved once: the platform does not change under a running app. */
const KEYBOARD_DRAG = keyboardDragPlan(Platform.OS, Platform.Version);
/** The gesture area is a layout participant: the list's column contract
 *  (`flex-1 min-h-0`) must pass through it unchanged. */
const GESTURE_AREA_STYLE: ViewStyle = { flex: 1, minHeight: 0 };

/**
 * The capture hook's turn keys: `lo-expand` on the page's query string names
 * turn keys to render expanded. `parseExpandHook` owns the parse (and why a
 * harness page may ask at all — the audit rig drives no taps); this reads it
 * off `globalThis`, guarded the way `src/stt/recorder.ts` reads `lo-recorder`, so
 * the module stays importable off-web.
 */
const expandHookKeys = (): ReadonlySet<string> => {
	const locationLike = (globalThis as { location?: { search?: string } })
		.location;
	if (locationLike?.search === undefined) return NO_TURNS;
	return parseExpandHook(
		new URLSearchParams(locationLike.search).get("lo-expand"),
	);
};

/**
 * Where the reader left each conversation, for the life of the process: the
 * offset they were at, and whether they were close enough to the end to call it
 * the tail.
 *
 * WHY THE TAIL IS A FLAG AND NOT A NUMBER (review round 1 MINOR-1; QA round 1 Q2).
 * An absolute `contentOffset.y` means "this far down the CONTENT", and the list
 * the reader comes back to is not the list they left: the first paint merges the
 * relay's page with the live frame and holds both, so the merged list carries
 * rows theirs did not, and the remembered offset points at a different row —
 * thousands of points above the newest message (QA measured S2/S4/S5 at
 * 7 722 / 2 404 / 4 387 px off on the ordinary "go back into the conversation I
 * was reading" path). For a reader who was following the end, the end itself is
 * the exact answer and needs no number at all.
 *
 * The two ways of making the ELSEWHERE case survive the merge were both tried and
 * both measured worse than the plain offset here: a row anchor (the top row's id
 * plus how far above the edge it sat) double-counts the estimate for the rows
 * nobody has measured — QA's S2 Back scenario landed 2 209 px past the position
 * it saved — and a distance-from-the-end reserve lands +438 px off on the same
 * scenario, because the unmeasured mass above the reader is estimated at 44 pt
 * when they return and was measured when they left. That residual is the estimate
 * error MAJOR-1/Q1 names; it closes when the relay can state real heights (audit
 * C1), not with a better guess here. The offset is clamped to the content that
 * exists, so a list that shrank cannot leave the reader past its end.
 *
 * In memory rather than in device storage on purpose: this is a navigational
 * convenience, and making it durable would put a write on the scroll path — the
 * one path on this screen that runs at frame rate.
 */
interface ScrollPlace {
	/** The offset they were scrolled to, as the platform reported it. */
	offset: number;
	/** Within the follow band of the end: reopen at the tail, not at a position. */
	atTail: boolean;
}

const accountScrollPlaces = new Map<string, ScrollPlace>();

/** A mounted row converts the offset table into content coordinates: its DOM
 *  position already includes the list header, so nothing has to measure that
 *  header separately (see `anchoredScrollTop`). Null when no row is mounted. */
const mountedReference = (
	rows: ReadonlyMap<string, View>,
	table: { index: ReadonlyMap<string, number>; offsets: readonly number[] },
	scroll: HTMLElement,
): { contentTop: number; offset: number } | null => {
	const scrollerTop = scroll.getBoundingClientRect().top;
	for (const [id, mounted] of rows) {
		const element = mounted as unknown as HTMLElement;
		const index = table.index.get(id);
		if (index === undefined || !element.isConnected) continue;
		return {
			contentTop:
				element.getBoundingClientRect().top - scrollerTop + scroll.scrollTop,
			offset: table.offsets[index] ?? 0,
		};
	}
	return null;
};
const HISTORY_ANCHOR = { minIndexForVisible: 1 };

interface MeasuredTranscriptItemProps {
	sessionId: string;
	cwd: string | undefined;
	item: TranscriptItem;
	todo?: InlinePlan;
	depth: number;
	spacingTier: TranscriptSpacingTier;
	beat: SupplementBeat | undefined;
	gapItemId: string | null;
	gapMarker: React.ReactElement | null;
	isHighlighted: boolean;
	isStreaming: boolean;
	anchorRef?: (node: View | null) => void;
	rowDisclosure: RowDisclosure | undefined;
	activeStartedAtMs: number | undefined;
	projectionPid: number;
	supplementClient: SupplementClient | undefined;
	registerWebRow: (id: string, node: View | null) => void;
	measureRow: (id: string, height: number) => void;
	toggleExpansion: (key: string, open: boolean) => void;
	toggleRowOpen: (id: string, open: boolean) => void;
	toggleReplyQuote: (id: string, offset: number, open: boolean) => void;
	markChartResize: () => void;
	loadImage?: (entryId: string, index: number) => Promise<string | null>;
	loadFile?: (
		entryId: string,
		index: number,
	) => Promise<import("@/relay").ImageBytes>;
	loadInlineImage?: (src: string) => Promise<import("@/relay").ImageBytes>;
	onOpenAgent?: (jobId: string) => void;
	onOpenVideo?: (entryId: string, index: number) => void;
	loadBridgeBody?: BridgeBodyLoader;
	loadEntryDetails?: EntryDetailsLoader;
	onCancelTurn?: () => Promise<boolean>;
}

/**
 * Memoised per-row measuring wrapper for `FlatList`.
 *
 * Isolating per-item state (`isStreaming`, `isHighlighted`, `rowDisclosure`,
 * `anchorRef`) and binding `ref` / `onLayout` inside this component ensures that
 * toggling one disclosure, moving a find highlight, or streaming tokens on the
 * tail row only reconciles the affected row instead of every visible cell.
 */
const MeasuredTranscriptItem = memo(function MeasuredTranscriptItem({
	sessionId,
	cwd,
	item,
	todo,
	depth,
	spacingTier,
	beat,
	gapItemId,
	gapMarker,
	isHighlighted,
	isStreaming,
	anchorRef,
	rowDisclosure,
	activeStartedAtMs,
	projectionPid,
	supplementClient,
	registerWebRow,
	measureRow,
	toggleExpansion,
	toggleRowOpen,
	toggleReplyQuote,
	markChartResize,
	loadImage,
	loadFile,
	loadInlineImage,
	onOpenAgent,
	onOpenVideo,
	loadBridgeBody,
	loadEntryDetails,
	onCancelTurn,
}: MeasuredTranscriptItemProps) {
	/* QuietGroupBar reads t() in its own render under this memo boundary: the
	 * locale frame lets its group phrases repaint without row prop changes. */
	useLocaleFrame();
	const itemId = item.id;
	const handleRef = useCallback(
		(node: View | null) => {
			registerWebRow(itemId, node);
		},
		[itemId, registerWebRow],
	);
	const handleLayout = useCallback(
		(event: LayoutChangeEvent) => {
			measureRow(itemId, event.nativeEvent.layout.height);
		},
		[itemId, measureRow],
	);
	const barKey =
		item.kind === "bar"
			? item.turnKey
			: item.kind === "group"
				? item.groupKey
				: "";
	const handleToggleExpansion = useCallback(
		(open: boolean) => {
			toggleExpansion(barKey, open);
		},
		[barKey, toggleExpansion],
	);

	if (item.kind === "fold") return null;

	const gap = cx(SPACING_TIER_CLASS[spacingTier], GROUP_INSET_CLASS[depth]);
	const guides = depth > 0 ? <GroupGuides depth={depth} /> : null;

	if (item.kind === "bar") {
		const work = (
			<TurnBar
				barId={item.id}
				turnKey={item.turnKey}
				facts={item.facts}
				headline={item.headline}
				segmentActive={item.segmentActive}
				turnActive={item.turnActive}
				activeStartedAtMs={activeStartedAtMs}
				loadImage={loadImage}
				open={item.expanded}
				onToggle={handleToggleExpansion}
			/>
		);
		return (
			<View ref={handleRef} onLayout={handleLayout} className={cx(gap)}>
				{item.id === gapItemId ? gapMarker : null}
				{guides}
				{todo ? (
					<InlineTodos key={todo.owner} plan={todo}>
						{work}
					</InlineTodos>
				) : (
					work
				)}
			</View>
		);
	}

	if (item.kind === "group") {
		const group = (
			<QuietGroupBar
				groupKey={item.groupKey}
				group={item.group}
				open={item.expanded}
				onToggle={handleToggleExpansion}
			/>
		);
		return (
			<View ref={handleRef} onLayout={handleLayout} className={cx(gap)}>
				{item.id === gapItemId ? gapMarker : null}
				{guides}
				{todo ? (
					<InlineTodos key={todo.owner} plan={todo}>
						{group}
					</InlineTodos>
				) : (
					group
				)}
			</View>
		);
	}

	return (
		<View
			ref={handleRef}
			onLayout={handleLayout}
			className={cx(gap, isHighlighted ? "bg-row-selected" : undefined)}
		>
			{item.id === gapItemId ? gapMarker : null}
			{guides}
			{isHighlighted ? (
				<View
					className="absolute bottom-0 start-0 top-0 w-0.5 bg-accent"
					aria-hidden
				/>
			) : null}
			<GroupInsetContext.Provider value={depth * GROUP_STEP_PT}>
				<ChartDataResizeContext.Provider value={markChartResize}>
					<TranscriptRow
						sessionId={sessionId}
						cwd={cwd}
						beat={beat}
						supplementClient={supplementClient}
						todo={todo ? <InlineTodos key={todo.owner} plan={todo} /> : null}
						entry={item.entry}
						condensed={item.condensed === true}
						streaming={isStreaming}
						reportable={Platform.OS === "android"}
						loadImage={loadImage}
						loadFile={loadFile}
						loadInlineImage={loadInlineImage}
						onOpenAgent={onOpenAgent}
						onOpenVideo={onOpenVideo}
						loadBridgeBody={loadBridgeBody}
						loadEntryDetails={loadEntryDetails}
						onCancelTurn={onCancelTurn}
						open={rowDisclosure?.open}
						onToggleOpen={toggleRowOpen}
						replyQuoteOpen={rowDisclosure?.quotes}
						onToggleReplyQuote={toggleReplyQuote}
					/>
				</ChartDataResizeContext.Provider>
			</GroupInsetContext.Provider>
			{anchorRef ? (
				<View
					ref={anchorRef}
					testID={completionAnchorId(item.id)}
					aria-hidden
				/>
			) : null}
			{beat !== undefined && supplementClient !== undefined ? (
				<View className="px-4">
					<SupplementBlock
						beat={beat}
						jobLive={beatLive(beat, projectionPid)}
						client={supplementClient}
					/>
				</View>
			) : null}
		</View>
	);
});

/** Both markers reflect the same read and keep their action mounted through
 * progress and failure, so tapping with a keyboard or screen reader keeps focus. */
function GapNotice({
	status,
	newest = false,
	onLoad,
}: {
	status: HistoryGapNotice;
	newest?: boolean;
	onLoad?: () => void;
}) {
	/* t() reads the live catalogue but does not subscribe: the locale frame
	 * repaints this marker even when the header element is unchanged. */
	useLocaleFrame();
	const loading = status === "loading";
	const failed = status === "failed";
	return (
		<View
			className={cx("flex-row items-center gap-2", !newest && "px-4 py-1")}
			testID={newest ? undefined : REGION.transcriptGap}
		>
			<Text
				accessibilityLiveRegion={newest ? "polite" : undefined}
				className="flex-1 text-body-sm text-ink-muted"
			>
				{t(
					loading
						? "mobile.session.history.loading"
						: failed
							? "mobile.session.history.failed"
							: newest
								? "mobile.session.history.gap_newest"
								: "mobile.session.history.gap",
				)}
			</Text>
			{onLoad ? (
				<Button
					label={t(
						failed
							? "mobile.common.try_again"
							: "mobile.session.history.gap_load",
					)}
					accessibilityHint={t("mobile.session.history.gap_load_hint")}
					loading={loading}
					onPress={onLoad}
					variant="quiet"
					size="sm"
					testID={
						newest ? CONTROL.transcriptGapLoadNewest : CONTROL.transcriptGapLoad
					}
				/>
			) : null}
		</View>
	);
}

export const TranscriptList = ({
	sessionId,
	cwd,
	ephemeral = false,
	entries,
	todos,
	todosBlocked = false,
	loadOlder,
	healHistory,
	retryHistory,
	historyErrorScope = null,
	loadingOlder = false,
	hasOlder,
	olderFillReady = false,
	historyGap = null,
	historyGapBefore = null,
	historyError = null,
	streamingRowId,
	streamArrivalEpoch = null,
	streamArrivalTail = null,
	turnLive,
	loadImage,
	loadFile,
	loadInlineImage,
	onOpenAgent,
	onOpenVideo,
	loadBridgeBody,
	loadEntryDetails,
	onCancelTurn,
	supplements,
	projectionPid = 0,
	supplementClient,
	empty,
	header,
	footer,
	pending,
	liveBar = null,
	sendMark = 0,
	anchorId = null,
	anchorToken = null,
	anchorReader,
	highlightId = null,
	reveal = null,
	presence,
	compaction,
	testID,
}: TranscriptListProps) => {
	/* t() reads the live catalogue but does not subscribe: the locale frame is
	 * what re-renders this list's memoised edge copy on a language change. */
	const language = useLocaleFrame();
	const scrollPlaces = useMemo(
		() => (ephemeral ? new Map<string, ScrollPlace>() : accountScrollPlaces),
		[ephemeral],
	);
	// This reveal is optional; don't start one before the OS preference arrives.
	const reduceMotion = useReducedMotion(true);
	const { arrival, motion } = useStreamArrival(
		sessionId,
		streamArrivalEpoch,
		streamArrivalTail,
		streamingRowId,
		entries,
		reduceMotion,
	);
	/* Delivered through one stable slot, never through `renderItem` (see
	 * `StreamArrivalSlot`): a per-frame `arrival` in the dependency list made
	 * every mounted cell re-run on every streamed frame. Written in render, like
	 * the latches below, so the streaming row that renders later in this same pass
	 * reads the value that belongs to this frame. */
	const [arrivalSlot] = useState(createStreamArrivalSlot);
	arrivalSlot.write({ arrival, motion });
	const announcedMotion = useRef<object | null>(null);
	useLayoutEffect(() => {
		// Only a change of the motion TOKEN needs an announcement: the arrival
		// itself changes with the streaming row's own text, which re-renders it.
		if (announcedMotion.current === motion) return;
		announcedMotion.current = motion;
		arrivalSlot.notify();
	}, [arrivalSlot, motion]);
	const listRef = useRef<FlatList<TranscriptItem>>(null);
	const webRows = useRef(new Map<string, View>());
	/* The row the reader was looking at when an older page was requested, held
	 * by ITEM ID rather than DOM node: react-native-web unmounts that node on the
	 * prepend (see `anchoredScrollTop`), and a held node then answered
	 * `isConnected === false` forever, so `scrollTop` never moved (PR #207 Q5/Q6).
	 * `offset` is the scrollTop this code last set, so `onScroll` can tell its
	 * own correction from a reader's scroll, which releases the anchor. */
	const webAnchor = useRef<{
		id: string;
		distance: number;
		scroll: HTMLElement;
		offset: number;
	} | null>(null);
	/** See its assignment below the offset table. */
	const captureWebAnchor = useRef<(scroll: HTMLElement) => void>(() => {});
	/* Native ScrollView preserves its visible child. RN-web lacks that prop:
	 * keep the actual mounted node's screen position, never estimated heights
	 * or total content growth (which also includes concurrent tail appends).
	 * Used by every read that inserts rows ABOVE the reader: an older page, and
	 * the gap row's Load, whose rows land between the islands (PR #217 R1-2). */
	const holdWebAnchor = useCallback(() => {
		if (Platform.OS !== "web") return;
		const scroll =
			listRef.current?.getNativeScrollRef() as unknown as HTMLElement | null;
		if (!scroll?.getBoundingClientRect) return;
		// Two anchoring mechanisms on one scroller fight: the browser's own
		// (`overflow-anchor: auto`) moves scrollTop as rows above mount, and its
		// scroll event reads as a reader's scroll in `onScroll`, which releases
		// this anchor mid-settle. While this list holds an anchor it owns
		// anchoring; releaseWebAnchor hands it back.
		scroll.style.overflowAnchor = "none";
		captureWebAnchor.current(scroll);
	}, []);
	/* The reader moved: the list's anchor is spent. Hand anchoring back to the
	 * browser rather than leaving it off for the rest of the session, so rows
	 * the automatic gap fill inserts above the viewport (no list anchor is
	 * held for those) do not push the reader down on web (PR #217 R1-2). */
	const releaseWebAnchor = useCallback(() => {
		const anchor = webAnchor.current;
		if (!anchor) return;
		anchor.scroll.style.overflowAnchor = "";
		webAnchor.current = null;
	}, []);
	/** The capture hook's anchor: `top` starts the list unfollowed so a still can
	 *  show the conversation's shape (see `scroll-hook.ts` for why the app exposes
	 *  one position and what `away` adds). Read once — it is a statement about the
	 *  page. */
	const [scrollAnchor] = useState(scrollAnchorFromHook);
	const atTail = useRef(scrollAnchor === null);
	/* The "Jump to latest" chip's memory; the rules — show iff the reader left the
	 *  end AND content arrived below them — are `jump-cue.ts`'s. It is React state
	 *  only because the chip is rendered: `atTail` itself stays a ref so the
	 *  frame-rate scroll path never re-renders the list. `applyCue` hands React the
	 *  SAME object for an unchanged state, so `onScroll` cannot schedule a render
	 *  per event. The capture hook may open with the chip's state directly
	 *  (`lo-scroll=away`): a scroll position plus a later arrival are two events a
	 *  URL cannot produce, and a still of the chip is what the design round reads. */
	const [jumpCue, setJumpCue] = useState<JumpCue>(() =>
		scrollAnchor === "away" ? JUMP_CUE_ARRIVED : JUMP_CUE_AT_TAIL,
	);
	const jumpCueRef = useRef(jumpCue);
	const applyCue = useCallback((next: JumpCue) => {
		if (next === jumpCueRef.current) return;
		jumpCueRef.current = next;
		setJumpCue(next);
	}, []);
	/* What the list last knew about its bottom row (`jump-cue.ts`): the arrival
	 *  test that distinguishes new output from an older page inserted above. */
	const bottomMark = useRef(NO_BOTTOM);
	const lastItemId = useRef<string | null>(null);
	/** The same question read off the WIRE (last id + its text length), for a
	 *  reader far enough up that the streaming row is unmounted and produces no
	 *  layout at all (QA round 1, Q1). Carries the session it was read from, so a
	 *  switch is not an arrival whichever effect runs first. */
	const tailContent = useRef<{ session: string; content: TailContent }>({
		session: "",
		content: NO_TAIL_CONTENT,
	});
	/** A jump to the end is in flight: content that arrives mid-glide must not
	 *  raise the chip on the way down. Cleared on landing or when the reader
	 *  takes the list back (`onScrollBeginDrag`). */
	const snapArriving = useRef(false);
	/** Announce an arrival the list just observed — from a height or from the wire.
	 *  Both paths call this, so the rules (never while following, never mid-jump)
	 *  live in one place and a doubled observation is harmless: `withArrival` hands
	 *  back the SAME cue for an arrival already marked. */
	const noteArrival = useCallback(() => {
		if (atTail.current || snapArriving.current) return;
		applyCue(withArrival(jumpCueRef.current));
	}, [applyCue]);
	/** Every place that answers "is this reader following the end?" writes through
	 *  here, so the ref and the chip cannot disagree about it. Leaving the end also
	 *  ends any jump still in flight: a programmatic move the reader has overridden
	 *  must not keep suppressing the next announcement. */
	const markAtTail = useCallback(
		(value: boolean) => {
			atTail.current = value;
			if (!value) snapArriving.current = false;
			applyCue(withAtTail(jumpCueRef.current, value));
		},
		[applyCue],
	);
	const requestOlder = useCallback(() => {
		if (!loadOlder || loadingOlder || !hasOlder) return;
		holdWebAnchor();
		markAtTail(false);
		void loadOlder();
	}, [loadOlder, loadingOlder, hasOlder, holdWebAnchor, markAtTail]);
	/* "Try again" repeats the read that FAILED (PR #207 R2). A failed newest-page
	 * refresh (foreground return, Check again) is re-read as the newest page: it
	 * is not an older-page failure, and fetching an older page instead would
	 * neither recover it nor act at all once the beginning is reached. The button
	 * is shown only when this callback will issue a request. */
	const newestFailed = historyError !== null && historyErrorScope === "newest";
	const canRetry =
		historyError !== null && (newestFailed ? !!retryHistory : !!hasOlder);
	/** The header retries only older pages; a newest failure is retried from
	 *  the newest edge, where the reader is (PR #207 D1). */
	const olderRetry = canRetry && !newestFailed;
	const requestRetry = useCallback(() => {
		if (loadingOlder) return;
		if (newestFailed && retryHistory) {
			void retryHistory();
			return;
		}
		requestOlder();
	}, [loadingOlder, newestFailed, retryHistory, requestOlder]);
	/* THE READER'S SCROLL IS NEVER FOUGHT (TestFlight 1139). `nextAtTail` keeps
	 *  `atTail` true anywhere inside its 48 pt band, so without this every
	 *  streamed row or layout commit clamped a drag's first points back to the
	 *  end. While the hold is active `pinTail` does nothing. At rest the tail is
	 *  decided from the CURRENT offset, viewport and content height
	 *  (`restRef` below, PR #289 Q1-2): only a rest at the end (within 1 pt)
	 *  resumes following, and nothing is written at rest (TestFlight 1157).
	 *  Web holds too (M3): the operator reads agent sessions over the web
	 *  relay as well. */
	const restRef = useRef<() => void>(() => {});
	const [initialHold] = useState(() =>
		createReaderScrollHold({
			web: Platform.OS === "web",
			onRest: () => restRef.current(),
		}),
	);
	const scrollHold = useRef<ReaderScrollHold>(initialHold);
	useEffect(() => () => scrollHold.current.dispose(), []);
	/** Whether THIS MOUNT opens somewhere other than the tail — a saved offset to
	 *  restore (`F-6.11` — Back preserves scroll) or the capture hook's `top`.
	 *  `initialScrollIndex` is read once by the list, so the statement it feeds is
	 *  unavoidably made at mount; the conversation on screen can change afterwards
	 *  (see `openElsewhere` below). */
	const [openElsewhereAtMount] = useState(
		() =>
			scrollAnchor !== null || scrollPlaces.get(sessionId)?.atTail === false,
	);
	/** The same question, asked again for whichever conversation is open NOW.
	 *
	 * A switch does not always remount this screen: the deep-link path is a
	 * `router.navigate`, which reuses the mounted list and swaps its props, so a
	 * mount-latched answer would speak for a conversation that is gone — the new
	 * conversation would get no `initialScrollIndex` (unavoidable) and, worse, no
	 * layout clamp either, resting at the top until the reader scrolled (review
	 * round 1, MINOR-1). The switch effect below re-answers it, and `atTail` with
	 * it: the tail is the default for a conversation this device has nowhere else
	 * to open. */
	const [openElsewhere, setOpenElsewhere] = useState(openElsewhereAtMount);
	/** Which session's offset has already been restored, held as a ref rather than
	 *  in an effect keyed on `sessionId`: the restore has to run when the list first
	 *  has content, which is an event the list emits, not a render this hook sees. */
	const restoredFor = useRef<string | null>(null);
	const [viewportPt, setViewportPt] = useState(0);

	/* ------------------------------------------------------------ row identity --
	 *
	 * A frame that did not change a row must not re-render it. The relay re-sends
	 * the whole window on every frame, so every layer between the wire and here
	 * rebuilds its objects, and `TranscriptRow`'s memo (its only bail-out inside
	 * the cell renderer) sees a fresh `entry` for a row that did not change.
	 * `reuseRows` gives the unchanged rows their previous objects back, and the
	 * whole ARRAY back when nothing changed at all — which is what lets the
	 * condense plan, the group plan and the window policy below keep their
	 * memoised results on a frame that only re-sent the same window.
	 *
	 * The previous list is held WITH the session it belongs to: a switch can reuse
	 * this mounted component (`router.navigate`), and a new conversation's rows are
	 * not the old one's however coincidentally their ids collide. */
	const previousRows = useRef<{
		session: string;
		rows: readonly TranscriptEntry[];
	} | null>(null);
	const {
		entries: stableEntries,
		pendingInvocationStart,
		gapIndex,
	} = useMemo(() => {
		const previous =
			previousRows.current?.session === sessionId
				? previousRows.current.rows
				: null;
		const display = projectTranscript(entries, historyGapBefore);
		const rows = reuseRows(previous, display.entries);
		previousRows.current = { session: sessionId, rows };
		return { ...display, entries: rows };
	}, [entries, historyGapBefore, sessionId]);
	const gapBefore = stableEntries[gapIndex]?.id ?? null;

	/* ---------------------------------------------------------------- condense --
	 *
	 * The plan over the current entries, plus the two facts that are NOT derivable
	 * from the current frame:
	 *
	 *  - `latchRef` is the transcript's memory that a turn has condensed, and the
	 *    bar facts it froze with (`turn-condensing.ts`'s invariant 2: a later
	 *    frame may regress a row it already summarised, and must not be able to
	 *    re-open a bar the reader has seen). It is written during render — the
	 *    same pattern the anchor refs below use — because an effect would lag by a
	 *    frame, and the lag is visible as a bar that arrives late.
	 *  - `readerExpanded` is the reader's own open/close state; the session-switch
	 *    effect below resets it (another conversation's turns are not this one's).
	 *
	 * The capture hook joins the reader's set so a harness page can render the
	 * open state as a still. */
	const [hookExpanded] = useState(expandHookKeys);
	const [readerExpanded, setReaderExpanded] =
		useState<ReadonlySet<string>>(NO_TURNS);
	const latchRef = useRef<{
		session: string;
		latch: ReadonlyMap<string, LatchedTurn>;
	}>({ session: sessionId, latch: new Map() });
	if (latchRef.current.session !== sessionId) {
		// A session switch starts the memory over — the `heightsRef` own rule.
		latchRef.current = { session: sessionId, latch: new Map() };
	}
	const expanded = useMemo(() => {
		if (hookExpanded.size === 0) return readerExpanded;
		return new Set([...readerExpanded, ...hookExpanded]);
	}, [readerExpanded, hookExpanded]);
	const live =
		turnLive ?? (streamingRowId !== null || onCancelTurn !== undefined);
	/* Single-tier condensing: condenses from tool #1 across both active and
	 * settled turns without a nested `FoldBar` tier. Once a bar settles and is
	 * structurally closed it latches so transport-cap regressions and sliding
	 * windows cannot un-condense or rewrite it. */
	const plan = useMemo(
		() =>
			condensePlan({
				entries: stableEntries,
				pendingInvocationStart,
				gapIndex,
				expanded,
				latch: latchRef.current.latch,
				live,
				sessionId,
			}),
		[
			stableEntries,
			pendingInvocationStart,
			gapIndex,
			expanded,
			live,
			sessionId,
		],
	);
	/* Idempotent for a given `entries` (the latch only grows), so a
	 * double-invoked render computes the same plan. */
	latchRef.current.latch = plan.latch;
	/*
	 * The group fold, over the planned items (design §5): consecutive
	 * `peer_message`/wake/hub/bridge receipts and certified `peer_cycle` runs
	 * become one `QuietGroupBar` wherever `condensePlan` yielded them.
	 */
	const groupLatchRef = useRef<{
		session: string;
		latch: ReadonlyMap<string, QuietGroup>;
	}>({ session: sessionId, latch: new Map() });
	if (groupLatchRef.current.session !== sessionId) {
		// A session switch starts this memory over too — the `latchRef` rule.
		groupLatchRef.current = { session: sessionId, latch: new Map() };
	}
	const grouped = useMemo(
		() =>
			groupPlan({
				items: plan.items,
				gapIndex: plan.gapItemIndex,
				expanded,
				latch: groupLatchRef.current.latch,
				// R1-2: without it `certifiedPeerCycleGroups` returns nothing, so the
				// core's `details.peer_cycle` stamp never grouped on device. The stamp
				// carries the session that ran the cycle; a subagent view's composite
				// `<parent>:<child>` id never matches it, and must not — that view
				// does not own the parent's cycles.
				sessionId,
			}),
		[plan, expanded, sessionId],
	);
	/* Idempotent like the turn plan: the latch only grows. */
	groupLatchRef.current.latch = grouped.latch;
	/* Monotonic start-instant anchors for active tool-group bars (`>= 10s` live
	 * elapsed timer): anchored once per active segment key so consecutive tools
	 * in the same group never reset the clock, and reused via `reuseMap` so an
	 * unchanged anchor set keeps `renderItem`'s identity stable across frames. */
	const segmentAnchorsRef = useRef<{
		session: string;
		anchors: ReadonlyMap<string, number>;
	}>({ session: sessionId, anchors: new Map() });
	if (segmentAnchorsRef.current.session !== sessionId) {
		segmentAnchorsRef.current = { session: sessionId, anchors: new Map() };
	}
	const segmentAnchors = useMemo(() => {
		const next = reuseMap(
			segmentAnchorsRef.current.anchors,
			syncSegmentStartAnchors(
				segmentAnchorsRef.current.anchors,
				grouped.items,
				Date.now(),
			),
		);
		segmentAnchorsRef.current = { session: sessionId, anchors: next };
		return next;
	}, [grouped.items, sessionId]);
	/* The plan's bottom row, read by the content-size handler to tell a new
	 * message (id changed) from an older page or a settle (id unchanged). It is
	 * the PLAN's last item rather than the mounted one, so a reader several
	 * screens up — where the bottom is virtualised away — still gets the chip
	 * for a message that arrived below them. */
	lastItemId.current =
		grouped.items.length === 0
			? null
			: (grouped.items[grouped.items.length - 1]?.id ?? null);
	/* The vertical rhythm, one tier per rendered item (`trace-rail.ts`): 16 pt
	 * before a new exchange, 8 pt at a register change (bubble ↔ trace ↔ prose),
	 * nothing between trace lines that already carry the touch floor. Applied as
	 * padding INSIDE each row's measured wrapper, so the measured heights the
	 * offset table and the ack gate read already include it. */
	const spacingTiersRef = useRef<ReadonlyMap<
		string,
		TranscriptSpacingTier
	> | null>(null);
	/* `reuseMap`: an unchanged lookup keeps its identity, so `renderItem` (which
	 * lists it) keeps its own and the cells stay put on a streamed frame. */
	const spacingTiers = useMemo(() => {
		const next = reuseMap(
			spacingTiersRef.current,
			spacingTiersOf(grouped.items),
		);
		spacingTiersRef.current = next;
		return next;
	}, [grouped.items]);
	/* Which rows sit inside an opened tool-group bar (`group-containment.ts`).
	 * Same lifetime as the tiers above: a function of the plan, never of scroll,
	 * so it costs nothing per frame and a closed bar leaves every row's wrapper
	 * byte-identical to before. */
	const containmentRef = useRef<ReadonlyMap<string, number> | null>(null);
	const containment = useMemo(() => {
		const next = reuseMap(
			containmentRef.current,
			groupContainment(grouped.items, plan.turns, NO_FOLDS, plan.bars),
		);
		containmentRef.current = next;
		return next;
	}, [grouped.items, plan.turns, plan.bars]);
	/* The list's data: unchanged rows keep their item object (`reuseItems`). */
	const listItemsRef = useRef<{
		session: string;
		items: readonly TranscriptItem[];
	} | null>(null);
	const listItems = useMemo(() => {
		const held = listItemsRef.current;
		const items = reuseItems(
			held?.session === sessionId ? held.items : null,
			grouped.items,
		);
		listItemsRef.current = { session: sessionId, items };
		return items;
	}, [grouped.items, sessionId]);
	const toggleExpansion = useCallback((key: string, open: boolean) => {
		setReaderExpanded((current) => {
			const next = new Set(current);
			if (open) next.add(key);
			else next.delete(key);
			return next;
		});
	}, []);

	/*
	 * ONE ROW'S FOLD (`collapsed-row.tsx`), OWNED HERE AND KEYED BY ROW ID.
	 *
	 * Kept apart from `readerExpanded` on purpose: that set feeds the condense
	 * and group plans, and a row fold changes neither — re-planning the whole
	 * transcript to open one peer message would be the per-frame cost this file
	 * exists to avoid. Held at list scope rather than in the row because
	 * windowing unmounts rows: a fold kept in the row's own state came back
	 * closed after a few screens of scrolling, and the row's height changed under
	 * the anchors (review round 1, Q5 / U6 / m4). Reset on a session switch with
	 * the turn folds.
	 */
	/* Row and quote overrides stay separate. Absent `open` leaves the row's own
	 * default intact (in particular, `user_run` tools default open). */
	const [rowOpen, setRowOpen] = useState(NO_ROW_OVERRIDES);
	/* Set by a reader's own expand or collapse, consumed by the content-size
	 *  change that toggle causes: see `onContentSizeChange`. */
	const foldResizeRef = useRef(false);
	const chartResizeAt = useRef<typeof previousRows.current>(null);
	const markChartResize = useCallback(() => {
		chartResizeAt.current = previousRows.current;
	}, []);
	// A task expansion has the same anchor contract as chart data, even if
	// the task fits on one line and produces no content-size notification.
	const { current: activePlan, receipts } = useInlineTodos({
		sessionId,
		entries: stableEntries,
		todos,
		gapIndex,
		hasHistoryStart: hasOlder === false,
		bars: plan.bars,
		groups: grouped.groups,
		live: plan.newestTurn.active && !pendingInvocationStart && pending == null,
		blocked: todosBlocked,
		markResize: markChartResize,
		reduceMotion,
	});
	/* The resize mark is set ONLY when the open state really changes (round 2,
	 *  U10 / Q9 / m-r2-1). A press that asks for the state the row already has
	 *  produces no content-size change to consume it, so the mark would sit armed
	 *  until the next streamed growth — which it would then misread as the
	 *  reader's own resize and unpin the tail for. It is set inside the updater
	 *  because that is the only place the CURRENT set is known; the updater may
	 *  run twice under StrictMode, which is harmless for an idempotent flag. */
	const toggleRowOpen = useCallback((id: string, open: boolean) => {
		setRowOpen((current) => {
			// Callers request the flip of the row's EFFECTIVE state (`ToolRow`
			// toggles `!open`, `override ?? user_run`), so only a repeat of the
			// same explicit override is a no-op here.
			const row = current.get(id);
			if (row?.open === open) return current;
			foldResizeRef.current = true;
			const next = new Map(current);
			next.set(id, { ...row, open });
			return next;
		});
	}, []);
	const toggleReplyQuote = useCallback(
		(id: string, offset: number, open: boolean) => {
			setRowOpen((current) => {
				const row = current.get(id);
				const quotes = row?.quotes;
				if (isReplyQuoteOpen(quotes, offset) === open) return current;
				// A press and selection entry both resize via the clamp's toggle.
				foldResizeRef.current = true;
				const defaultOpen = quotes?.defaultOpen ?? false;
				const overrides = new Map(quotes?.overrides);
				if (open === defaultOpen) overrides.delete(offset);
				else overrides.set(offset, open);
				const next = new Map(current);
				next.set(id, { ...row, quotes: { defaultOpen, overrides } });
				return next;
			});
		},
		[],
	);

	const policy = useMemo(
		// The window's unit is what the FlatList MOUNTS, so it counts the plan's
		// items: a condensed tool group mounts its bar, not the work behind it.
		() => windowPolicy(viewportPt > 0 ? viewportPt : 844, grouped.items.length),
		[viewportPt, grouped.items.length],
	);

	/* The marker sits at the answer's actual end, before any supplement.
	 * Padding, a variable footer and virtual spacers make tail arithmetic
	 * unreliable. Sample the two host rects only when the gate checks, not
	 * during every scroll/layout. Detaching a virtualized marker clears the
	 * reader synchronously, even in the same commit that uncovers the list. */
	const registerAnchor = useCallback(
		(node: View | null) => {
			if (!anchorReader) return;
			if (!node || !anchorId || !anchorToken) {
				anchorReader.current = null;
				return;
			}
			anchorReader.current = () => {
				const viewport = listRef.current?.getNativeScrollRef?.();
				if (!viewport || !("getBoundingClientRect" in viewport)) return null;
				return anchorBottomVisible(
					node.getBoundingClientRect?.(),
					viewport.getBoundingClientRect?.(),
				)
					? { sessionId, anchorId, token: anchorToken }
					: null;
			};
		},
		[anchorReader, sessionId, anchorId, anchorToken],
	);
	/** Scroll facts, updated in place on every scroll/content event. */
	const factsRef = useRef({ contentPt: 0, offsetY: 0 });
	/** Measured row heights, keyed by entry id. Persisted across repaints so an
	 *  unmounted-then-remounted row keeps the height it laid out with. */
	const heightsRef = useRef(new Map<string, number>());
	/** Bumped by every measurement, to invalidate the cached offset table that
	 *  `getItemLayout` answers from (review round 1, NIT-2): `heightsRef` is
	 *  mutated in place and cannot be a dependency, so a version is. */
	const heightsVersionRef = useRef(0);
	/** The offset table `getItemLayout` answers from, rebuilt when the row list
	 *  changes identity or a row has been measured since it was built. The web
	 *  scroll anchor shares the same offsets and id→index map. */
	const layoutTable = useRef<{
		rows: unknown;
		version: number;
		offsets: number[];
		index: Map<string, number>;
	}>({
		rows: null,
		version: -1,
		offsets: [],
		index: new Map(),
	});
	/**
	 * One walk, shared: `getItemLayout` calls this for every row of a batch and
	 * gets the cache back, and the offset table is invalidated by the measurement
	 * version (`heightsRef` is mutated in place, so it cannot be a dependency).
	 */
	const geometryFor = useCallback(
		(rows: ArrayLike<TranscriptItem> | null | undefined) => {
			const cache = layoutTable.current;
			if (cache.rows !== rows || cache.version !== heightsVersionRef.current) {
				const count = rows?.length ?? 0;
				cache.rows = rows;
				cache.version = heightsVersionRef.current;
				cache.offsets = rowOffsets(
					count,
					(at) => rows?.[at]?.id,
					heightsRef.current,
				);
				const index = new Map<string, number>();
				for (let at = 0; at < count; at += 1) {
					const id = rows?.[at]?.id;
					if (id !== undefined && !index.has(id)) index.set(id, at);
				}
				cache.index = index;
			}
			return cache;
		},
		[],
	);

	/* The web scroll anchor and reveal jumps follow the rendered plan, not the raw entries. */
	const itemsRef = useRef<readonly TranscriptItem[]>(grouped.items);
	itemsRef.current = grouped.items;
	/* Which row the reader is looking at, captured before an older page is
	 * requested. Only rows that INTERSECT the viewport count: right after a jump
	 * to the top (a focus or click scrolling the Load earlier control into view)
	 * react-native-web has not re-rendered its window yet, the viewport sits over
	 * a spacer, and the nearest mounted row can be thousands of points below
	 * (rendered check: the anchor was taken 5893 pt down). In that state the row
	 * at the viewport's top is located from the offset table instead. Assigned
	 * every render (it reads this render's table); called through the ref by
	 * `requestOlder`, which is declared before the table exists. */
	captureWebAnchor.current = (scroll: HTMLElement) => {
		const box = scroll.getBoundingClientRect();
		let first: { id: string; top: number } | null = null;
		for (const [id, mounted] of webRows.current) {
			const element = mounted as unknown as HTMLElement;
			if (!element.isConnected) continue;
			const rect = element.getBoundingClientRect();
			if (rect.bottom <= box.top || rect.top >= box.bottom) continue;
			if (first === null || rect.top < first.top) first = { id, top: rect.top };
		}
		if (first === null) {
			const items = itemsRef.current;
			const table = geometryFor(items);
			const reference = mountedReference(webRows.current, table, scroll);
			if (reference === null) return;
			for (let at = 0; at < items.length; at += 1) {
				const contentTop =
					reference.contentTop + (table.offsets[at] ?? 0) - reference.offset;
				const height = (table.offsets[at + 1] ?? 0) - (table.offsets[at] ?? 0);
				const item = items[at];
				if (item && contentTop + height > scroll.scrollTop) {
					first = { id: item.id, top: box.top + contentTop - scroll.scrollTop };
					break;
				}
			}
		}
		if (first)
			webAnchor.current = {
				id: first.id,
				distance: first.top - box.top,
				scroll,
				offset: scroll.scrollTop,
			};
	};
	const restoreWebAnchor = useCallback(() => {
		const anchor = webAnchor.current;
		if (!anchor) return;
		const { scroll } = anchor;
		const scrollerTop = scroll.getBoundingClientRect().top;
		const node = webRows.current.get(anchor.id) as unknown as
			| HTMLElement
			| undefined;
		let next: number | null = null;
		if (node?.isConnected) {
			next = anchoredScrollTop({
				kind: "mounted",
				scrollTop: scroll.scrollTop,
				rowTop: node.getBoundingClientRect().top,
				desiredTop: scrollerTop + anchor.distance,
			});
		} else {
			const table = geometryFor(itemsRef.current);
			const at = table.index.get(anchor.id);
			if (at === undefined) return;
			next = anchoredScrollTop({
				kind: "table",
				anchorOffset: table.offsets[at] ?? 0,
				reference: mountedReference(webRows.current, table, scroll),
				distance: anchor.distance,
			});
		}
		if (Math.abs(next - scroll.scrollTop) >= 1) scroll.scrollTop = next;
		anchor.offset = scroll.scrollTop;
	}, [geometryFor]);
	const viewportRef = useRef(0);
	// Event snapshots must not be overwritten by onLayout before onScroll gets them.
	const previousScrollGeometry = useRef({ viewport: 0, content: 0 });
	viewportRef.current = viewportPt;

	/** One row's laid-out height arrived. Heights change while text streams, so
	 *  a re-measure overwrites — the latest layout is the truth. The height is
	 *  written SYNCHRONOUSLY, because the layout cache `getItemLayout` answers from
	 *  must be current before the next scroll request is computed. */
	const measureRow = useCallback(
		(id: string, height: number) => {
			heightsRef.current.set(id, height);
			// Invalidates the cached offset table (`getItemLayout`'s, review NIT-2).
			heightsVersionRef.current += 1;
			/* THE MARK IS REFRESHED WHERE THE HEIGHT LANDS (QA round 1, Q2). A streamed
			 *  row's new height reaches `heightsRef` through ITS own `onLayout`, which
			 *  can run AFTER the content-size event that carried the same growth. The
			 *  content-size path then read the previous height, and the next content
			 *  change of any kind — an older page inserted above the reader — read as
			 *  bottom growth and raised the chip (measured 2/2 runs). Recording here as
			 *  well means the mark is current whichever event arrives first, so only
			 *  growth nothing has seen yet announces. */
			if (id === lastItemId.current) {
				const next = nextBottomMark(bottomMark.current, id, height);
				if (bottomArrival(bottomMark.current, next)) noteArrival();
				bottomMark.current = next;
			}
			restoreWebAnchor();
		},
		[noteArrival, restoreWebAnchor],
	);

	/* A session switch starts the geometry over: heights belong to the rows that
	 *  laid out, and the previous conversation's are not this one's; the reader's
	 *  open turns belong to the conversation that was open too, and so does the
	 *  answer to "does this conversation open at the tail" — a switch can reuse
	 *  this mounted screen (`router.navigate`), so both of those are re-answered
	 *  here rather than latched at mount (review MINOR-1, QA Q2). `sessionId` is
	 *  the trigger that matters: without it a switch would recompute against the
	 *  previous conversation's heights (the working-line precedent: `activity`'s
	 *  own note). */
	useEffect(() => {
		heightsRef.current.clear();
		heightsVersionRef.current += 1;
		setReaderExpanded(NO_TURNS);
		const elsewhere =
			scrollAnchor !== null || scrollPlaces.get(sessionId)?.atTail === false;
		setOpenElsewhere(elsewhere);
		atTail.current = !elsewhere;
		/* A switch is not an arrival: the new conversation's own content is what
		 *  the reader is looking at, not something that landed under them. The one
		 *  exception is the capture hook's `away`, which names the chip's state and
		 *  would otherwise be cleared by this effect on the mount it was asked for. */
		applyCue(
			elsewhere
				? scrollAnchor === "away"
					? JUMP_CUE_ARRIVED
					: JUMP_CUE_AWAY
				: JUMP_CUE_AT_TAIL,
		);
		bottomMark.current = NO_BOTTOM;
	}, [sessionId, scrollAnchor, applyCue, scrollPlaces]);

	/* A FIND LANDING OPENS THE ROW IT LANDS ON (UX round 1, U2): a hit on line 3
	 *  of a folded peer message landed on a one-line summary without the word.
	 *  The landing is RECORDED in the open map, and the map is the only thing
	 *  the row's disclosures read. Round 1 also OR-ed `id === highlightId` into
	 *  the render, which made the current hit impossible to close: the reader's tap
	 *  changed nothing they could see, and — worse — armed the fold-resize mark
	 *  with no resize to consume it, so the next streamed growth unpinned the
	 *  tail (round 2, U10 / Q9 / m-r2-1).
	 *
	 *  A LAYOUT effect, so the state update re-renders before the browser
	 *  paints: the hit is open on its first painted frame, as the render-time OR
	 *  used to guarantee. The session reset is a layout effect for the same
	 *  reason and is declared FIRST: layout effects run in declaration order,
	 *  and a landing that arrives with the mount must be recorded after the
	 *  clear, not wiped by it (the passive session effect above runs after every
	 *  layout effect, so it must not clear this map). */
	const appliedLanding = useRef<{
		sessionId: string;
		id: string;
		nonce: number;
	} | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `sessionId` is the TRIGGER for the reset, not a read.
	useLayoutEffect(() => {
		appliedLanding.current = null;
		setRowOpen(NO_ROW_OVERRIDES);
	}, [sessionId]);
	/* KEYED ON THE LANDING, NOT THE HIGHLIGHT (round 3, U14 / m-r3-1). A
	 *  landing is `reveal`'s id AND nonce: the find session bumps the nonce on
	 *  every landing, including a re-landing on the hit already current. Keyed
	 *  on `highlightId` alone, a reader who closed the current hit and stepped
	 *  back onto it (one hit: Next wraps to itself) landed on a closed fold,
	 *  because the id never changed and the effect never re-ran. The two
	 *  primitives, not the object: `use-find.ts` re-memoises `reveal` whenever
	 *  `activeHit` is re-derived from a new frame, and an object key would
	 *  re-open a fold the reader closed on every streamed frame (U10). */
	const landingId = reveal?.id ?? null;
	const landingNonce = reveal?.nonce ?? null;
	useLayoutEffect(() => {
		if (landingId === null || landingNonce === null) return;
		const previous = appliedLanding.current;
		// A new search answer can temporarily omit the active id; recovering
		// that hit with the same nonce is not an instruction to reopen it.
		if (
			previous?.sessionId === sessionId &&
			previous.id === landingId &&
			previous.nonce === landingNonce
		)
			return;
		appliedLanding.current = { sessionId, id: landingId, nonce: landingNonce };
		setRowOpen((current) => {
			// Find lands on the raw entry, not a block: a soft hit may span the
			// body and multiple excerpts. Reveal the whole entry as before the
			// quote split, without making the highlight own any disclosure.
			if (current.get(landingId) === REVEALED_ROW) return current;
			const next = new Map(current);
			next.set(landingId, REVEALED_ROW);
			return next;
		});
	}, [sessionId, landingId, landingNonce]);

	/* ------------------------------------------------------------ the find jump --
	 *
	 * A reveal is TWO steps when the target is inside a condensed turn: open
	 * the turn, then scroll once the plan re-emits the row. Opening changes the
	 * plan, and scrolling before that would aim at an index that is about to
	 * move — the same reason the desktop's reveal opens the collapse on the way
	 * to a hit. The pending id is a ref because it is consumed by the plan
	 * effect, not rendered.
	 *
	 * `nonce` is the caller's key, not the id: stepping wraps onto the SAME
	 * message when there is one hit, and a repeat must still re-run — the
	 * screen bumps the nonce on every landing.
	 */
	type Landing = NonNullable<TranscriptListProps["reveal"]>;
	const pendingRevealRef = useRef<Landing | null>(null);
	const revealNonceRef = useRef(0);
	const lastCardRequest = useRef<Landing | null>(null);
	const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const anchors = useRef(new Map<string, { node: View; title: string }>());
	const waitingForCard = useRef<Landing | null>(null);
	const [webLanding, setWebLanding] = useState<{
		request: Landing;
		title: string;
	} | null>(null);
	const cancelReveal = useCallback(() => {
		pendingRevealRef.current = null;
		waitingForCard.current = null;
		if (revealTimerRef.current !== null) {
			clearTimeout(revealTimerRef.current);
			revealTimerRef.current = null;
		}
	}, []);
	// A row may contain several screens of prose between two reply cards. Use
	// the scroll content itself as the coordinate space, not the row estimate
	// or an onScroll offset that can lag the initial virtualized jump.
	const landOnCard = useCallback(() => {
		const target = waitingForCard.current;
		if (!target?.key) return false;
		const key = target.key;
		const anchor = anchors.current.get(key);
		const list = listRef.current;
		const scroll = list?.getNativeScrollRef?.() as {
			getInnerViewRef?: () => View | null;
		} | null;
		const content = scroll?.getInnerViewRef?.();
		if (!anchor || !list || !content) return false;
		anchor.node.measureLayout(content, (_x, top) => {
			// An asynchronous measurement must not undo Next, a drag or a route change.
			if (
				target !== waitingForCard.current ||
				anchors.current.get(key) !== anchor
			)
				return;
			cancelReveal();
			releaseWebAnchor();
			markAtTail(false);
			list.scrollToOffset({
				offset: Math.max(0, top - TRANSCRIPT_FADE_PT),
				animated: false,
			});
			if (Platform.OS === "web")
				setWebLanding({ request: target, title: anchor.title });
			else AccessibilityInfo.announceForAccessibility(anchor.title);
		});
		return true;
	}, [cancelReveal, markAtTail, releaseWebAnchor]);
	const registerCard = useCallback(
		(key: string, node: View | null, title: string) => {
			if (!node) anchors.current.delete(key);
			else {
				anchors.current.set(key, { node, title });
				if (waitingForCard.current?.key === key) landOnCard();
			}
		},
		[landOnCard],
	);
	/* What a reveal reads: the rendered items, and every fold's hidden rows —
	 * single-tier tool-group bars and quiet-group bars alike (`find.ts`'s `RevealSubject`). */
	const revealSubject: RevealSubject = {
		items: grouped.items,
		turns: plan.turns,
		bars: plan.bars,
		groups: grouped.groups,
	};
	const planRef = useRef<RevealSubject>(revealSubject);
	planRef.current = revealSubject;

	/**
	 * Where one RENDERED item sits, for the virtualiser's placement and jumps.
	 *
	 * It answers from the measured height cache, falling back to the estimate for
	 * rows nobody has laid out yet (`windowing.ts` owns both numbers and why the
	 * estimate errs small). Stable across renders on purpose: the list holds this
	 * function for the lifetime of the mount, and the data it answers about arrives
	 * as `data`/the item ref rather than as a dependency, so a frame that re-emits
	 * the same rows does not hand the virtualiser a different metric source.
	 *
	 * THE OFFSET TABLE IS CACHED (review round 1, NIT-2): `getItemLayout` is called
	 * once per row per batch, so answering each call by walking the rows above it
	 * would be quadratic in the plan's length. The table is rebuilt when the row
	 * list changes identity or when a row has been measured since it was built —
	 * `heightsRef` is mutated in place, by rows laying out, so it cannot be a
	 * dependency and `heightsVersionRef` is what makes the invalidation exact.
	 * Measurements land in the layout phase, before the next batch of calls, so a
	 * batch is one walk.
	 */
	const getItemLayout = useCallback(
		(data: ArrayLike<TranscriptItem> | null | undefined, index: number) => {
			const offsets = geometryFor(data).offsets;
			// Past the table: the estimate alone, which is what a row beyond the
			// rendered plan has. `rowLayout` keeps one arithmetic for both answers.
			if (index >= offsets.length - 1)
				return rowLayout(index, (at) => data?.[at]?.id, heightsRef.current);
			return {
				length: (offsets[index + 1] ?? 0) - (offsets[index] ?? 0),
				offset: offsets[index] ?? 0,
				index,
			};
		},
		[geometryFor],
	);

	const revealToIndex = useCallback(
		(index: number) => {
			// A jump is the reader leaving the tail: following the next frame would
			// yank them off the message they just landed on.
			markAtTail(false);
			listRef.current?.scrollToIndex({
				index,
				viewPosition: 0.3,
				animated: false,
			});
			/* THE DEEP JUMP'S SECOND HALF, now armed here.
			 *
			 * With `getItemLayout` present the list never reports
			 * `onScrollToIndexFailed` — it trusts the metrics it was handed — so the
			 * recovery that used to arrive from that callback has to be armed on this
			 * side: a row nobody has measured is placed by the ESTIMATE, and the row's
			 * real height differs, so the landing is approximate. Re-issuing the same
			 * index after the rows around it have mounted and measured lands it
			 * exactly. 75 ms is the delay the old callback used, kept because it was
			 * measured against this list's mount batching. */
			const id = itemsRef.current[index]?.id;
			if (id === undefined || heightsRef.current.has(id)) return;
			if (revealTimerRef.current !== null) {
				clearTimeout(revealTimerRef.current);
			}
			revealTimerRef.current = setTimeout(() => {
				revealTimerRef.current = null;
				listRef.current?.scrollToIndex({
					index,
					viewPosition: 0.3,
					animated: false,
				});
			}, 75);
		},
		[markAtTail],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new route or landing revokes outstanding measurements, not ordinary frame updates.
	useLayoutEffect(
		() => cancelReveal,
		[cancelReveal, sessionId, landingId, landingNonce],
	);

	/**
	 * One step of the expand-first walk: land on the row when the list renders
	 * it, otherwise open the fold that CURRENTLY hides it — one layer per pass,
	 * so a row behind two layers (a latched quiet group inside a condensed
	 * turn) resolves layer by layer instead of stalling on an open gate
	 * (review round 1, MAJOR-1; the desktop walk loops the same way). Each
	 * pass either lands, opens exactly one fold (and waits for the re-plan),
	 * or gives up when the frame does not carry the row at all. It converges
	 * because `revealTarget` skips folds that are already open.
	 */
	const resolveRevealWalk = useCallback(() => {
		const request = pendingRevealRef.current;
		if (!request) return;
		const target = revealTarget(planRef.current, expanded, request.id);
		if (target === null) {
			// A frame slid between the search and the press: no fold leads to
			// the row, so the walk ends here rather than waiting forever.
			pendingRevealRef.current = null;
			return;
		}
		if (target.kind === "item") {
			pendingRevealRef.current = null;
			if (request.key) {
				waitingForCard.current = request;
				// Outside the window, bring in the row first. Its expanded card's
				// ref completes the jump and retires the approximate row retry.
				if (landOnCard()) return;
			}
			revealToIndex(target.index);
			return;
		}
		const key =
			target.kind === "turn"
				? target.turnKey
				: target.kind === "group"
					? target.groupKey
					: target.foldKey;
		setReaderExpanded((current) => {
			if (current.has(key)) return current;
			const next = new Set(current);
			next.add(key);
			return next;
		});
	}, [expanded, landOnCard, revealToIndex]);

	useEffect(() => {
		if (reveal === null) return;
		// Unlike Find, the dock holds one request object per press. Returning
		// from Find must not replay it, nor may a prior owner's nonce hide a new press.
		if (reveal.key) {
			if (reveal === lastCardRequest.current) return;
			lastCardRequest.current = reveal;
		} else {
			if (reveal.nonce === revealNonceRef.current) return;
			revealNonceRef.current = reveal.nonce;
		}
		pendingRevealRef.current = reveal;
		resolveRevealWalk();
	}, [reveal, resolveRevealWalk]);

	/* The walk's other half: every fold it opens re-plans the items, and a new
	 * frame can move the plan under a pending request — both are EVENTS that
	 * must re-ask the walk, while the body reads the plan through the ref. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: grouped is the re-plan event; the body reads the plan through planRef
	useEffect(() => {
		resolveRevealWalk();
	}, [grouped, resolveRevealWalk]);

	const fadesRef = useRef<TranscriptEdgeFadesHandle>(null);
	/** Aim the two edge fades from the facts just recorded — called on every path
	 *  that moves an edge, and O(1) on each: the levels are three subtractions and
	 *  the component drops a target that has not changed. */
	const driveFades = useCallback(() => {
		const facts = factsRef.current;
		fadesRef.current?.setLevels(
			edgeFadeLevels({
				offsetY: facts.offsetY,
				contentPt: facts.contentPt,
				viewportPt: viewportRef.current,
			}),
		);
	}, []);

	const onScroll = useCallback(
		(event: NativeSyntheticEvent<NativeScrollEvent>) => {
			const { contentOffset, contentSize, layoutMeasurement } =
				event.nativeEvent;
			const previousOffset = factsRef.current.offsetY;
			// Web: a held scroll restarts the hold's idle clock.
			scrollHold.current.scrolled();
			if (webAnchor.current && contentOffset.y !== webAnchor.current.offset)
				releaseWebAnchor();
			// An actual transition to the top, not mount/layout/onStartReached.
			// One edge loads one page; remaining at the top cannot drain history.
			if (
				historyTopReached(
					previousOffset,
					contentOffset.y,
					frozenInitialIndexRef.current?.session === sessionId,
					historyError !== null,
				)
			)
				requestOlder();
			const distance =
				contentSize.height - contentOffset.y - layoutMeasurement.height;
			const atEnd = nextAtTail({
				wasAtTail: atTail.current,
				distanceToEnd: distance,
				bandPt: TAIL_BAND_PT,
				offsetY: contentOffset.y,
				previousOffsetY: factsRef.current.offsetY,
				viewportPt: layoutMeasurement.height,
				previousViewportPt: previousScrollGeometry.current.viewport,
				contentPt: contentSize.height,
				previousContentPt: previousScrollGeometry.current.content,
			});
			previousScrollGeometry.current = {
				viewport: layoutMeasurement.height,
				content: contentSize.height,
			};
			atTail.current = atEnd;
			/* Not `markAtTail`: this path must NOT clear `snapArriving` on the way
			 *  down (an intermediate scroll is not a landing), and the cue update
			 *  itself is all this frame needs. */
			applyCue(withAtTail(jumpCueRef.current, atEnd));
			if (atEnd) snapArriving.current = false;
			scrollPlaces.set(sessionId, {
				offset: contentOffset.y,
				atTail: atEnd,
			});
			factsRef.current = {
				contentPt: contentSize.height,
				offsetY: contentOffset.y,
			};
			/* The transient rail: this handler is the only place that knows the
			 *  offset moved, and the presence object is what the rail subscribes to
			 *  (`transcript-presence.ts`) — no state, so no re-render of this list or
			 *  the screen it lives in. Every offset is reported, the tail pin's
			 *  included; the presence itself discards the ones no reader gesture
			 *  made. */
			presence?.noteMovement(contentOffset.y);
			/* Every offset, the tail pin's included: the signal itself shrinks only
			 *  inside a reader's drag and records the rest as a distance. */
			compaction?.noteOffset(
				contentOffset.y,
				distance,
				layoutMeasurement.height,
			);
			driveFades();
		},
		[
			driveFades,
			presence,
			compaction,
			sessionId,
			scrollPlaces,
			requestOlder,
			historyError,
			releaseWebAnchor,
			applyCue,
		],
	);

	/* A HELD THUMB KEEPS THE RAIL UP however long the reader holds still — the
	 *  pointer analogue of a desktop scrollbar's thumb staying under the cursor,
	 *  and the "or something like that" half of the operator's request. */
	const onScrollBeginDrag = useCallback(() => {
		// A scroll KEEPS an iOS drag-to-select mode: the reader scrolls to reach
		// a long message's far handle (`text-selection.ts`, design R1 D3). It
		// only marks the touch as not-a-tap.
		textSelectionContainerScroll();
		cancelReveal();
		releaseWebAnchor();
		// A reader who takes over a jump in flight owns the list now; the jump's
		// arrival suppression must not outlive the gesture that interrupted it.
		snapArriving.current = false;
		scrollHold.current.beginDrag();
		presence?.setHeld(true);
		/* The compaction's net distance is measured from where the finger went
		 *  down: the offset the last scroll event reported, which is the one the
		 *  finger is holding. */
		compaction?.beginDrag(factsRef.current.offsetY);
	}, [presence, compaction, releaseWebAnchor, cancelReveal]);
	/* The rest offset from the drag/momentum END event (TestFlight 1157):
	 *  scroll events can lag a glide, and the end events carry the offset the
	 *  list actually stopped at. Content height keeps its own, newer source. */
	const observeRest = useCallback(
		(event?: NativeSyntheticEvent<NativeScrollEvent>) => {
			const y = event?.nativeEvent?.contentOffset?.y;
			if (typeof y === "number")
				factsRef.current = { ...factsRef.current, offsetY: y };
		},
		[],
	);
	const onScrollEndDrag = useCallback(
		(event?: NativeSyntheticEvent<NativeScrollEvent>) => {
			observeRest(event);
			scrollHold.current.endDrag();
			presence?.setHeld(false);
			/* `velocity` is points per MILLISECOND on both platforms (Android's is
			 *  converted to dp in `ScrollEvent.kt`); the policy reads points/s. Its
			 *  SIGN is platform-dependent (iOS: the offset's rate; Android: the
			 *  finger's, so opposite) and is not used: the policy takes the
			 *  direction from the drag's own offset motion. */
			compaction?.endDrag((event?.nativeEvent?.velocity?.y ?? 0) * 1000);
		},
		[presence, compaction, observeRest],
	);
	/* The glide after a flick is still the reader's gesture: the presence counts
	 *  movement only inside a drag or its momentum, which is what keeps the tail
	 *  pin's own scrolls from raising the rail (round 1, U3). */
	const onMomentumScrollBegin = useCallback(() => {
		scrollHold.current.beginMomentum();
		presence?.setCoasting(true);
		compaction?.setCoasting(true);
	}, [presence, compaction]);
	const onMomentumScrollEnd = useCallback(
		(event?: NativeSyntheticEvent<NativeScrollEvent>) => {
			observeRest(event);
			scrollHold.current.endMomentum();
			presence?.setCoasting(false);
			compaction?.setCoasting(false);
		},
		[presence, compaction, observeRest],
	);

	/**
	 * Pin the list to its end, before the frame is painted.
	 *
	 * WHY A LAYOUT EFFECT AND NOT ONLY THE CONTENT-SIZE EVENT. The list's rows
	 * arrive in a commit, and on the web the browser can paint that commit before
	 * the content-size callback arrives (a resize observer callback is delivered
	 * after the mutation, and this was MEASURED: the first frame carrying rows had
	 * `scrollTop` 0 while the mounted window was already the tail, so the reader got
	 * a blank frame before the jump to the end). A layout effect runs after the DOM
	 * is committed and before paint, so the clamp lands in the same frame as the
	 * rows — the first frame that carries content is already the tail. The
	 * content-size clamp below stays for what the rows' own later layout does (a
	 * streaming answer growing its row, an image arriving), where the commit that
	 * changes the height is not a commit of this component's at all.
	 */
	const pinTail = useCallback(() => {
		if (!atTail.current || scrollHold.current.active) return;
		listRef.current?.scrollToOffset({
			offset: TAIL_CLAMP_OFFSET_PT,
			animated: false,
		});
	}, []);
	/**
	 * The reader's way to the end, shared by the chip and a send: mark the tail
	 * FIRST (so the growth this move may cause cannot raise the chip on the way
	 * down), then clamp — the same impossible offset `pinTail` uses, which every
	 * platform resolves to the true end without trusting an estimated height.
	 *
	 * It does not animate, for the same reason the tail pin does not: the jump is
	 * a clamp to a known place, and motion across an unknown distance is exactly
	 * what reduced-motion readers asked not to get.
	 */
	const snapToTail = useCallback(() => {
		cancelReveal();
		/* A HELD WEB ANCHOR IS DROPPED (UX round 1, U1). The anchor belongs to an
		 *  older-page insert that is keeping the reader's row still; a deliberate move
		 *  to the end supersedes it. Left held, `restoreWebAnchor` recomputed on every
		 *  commit (and on every row measure) wrote the anchored row's position back
		 *  over the snap — measured on the web target, 320×568: snap to 103, then
		 *  `scrollTop = -28` (browser-clamped to 0) 18 ms later, the sent row below
		 *  the fold and no chip, because the cue believed the reader was at the tail.
		 *  The anchor's own scroll event, which would have released it, arrives after
		 *  that write. */
		releaseWebAnchor();
		/* Suppress arrivals only when there is a glide to protect: a snap from an
		 *  already-following list may raise no scroll event at all, and a flag left
		 *  set would silence every future announcement. */
		snapArriving.current = !atTail.current;
		markAtTail(true);
		listRef.current?.scrollToOffset({
			offset: TAIL_CLAMP_OFFSET_PT,
			animated: false,
		});
	}, [markAtTail, releaseWebAnchor, cancelReveal]);
	/* SENDING IS A SNAP (operator, 2026-11-21): the reader who just pressed send
	 *  is done reading where they were. Typing never moves the list. The mark
	 *  changes only when the composer admits a message (a prompt, or a typed slash
	 *  op), never for an approval/ask answer, a retry or a slash TAP — those set
	 *  `sending` too (code review round 1, R2), and none of them is a message
	 *  leaving. */
	const sentMark = useRef(sendMark);
	useEffect(() => {
		if (sendMark === sentMark.current) return;
		sentMark.current = sendMark;
		snapToTail();
		/* Only a send hands the composer back. Jump-to-latest shares the snap and
		 *  must not: the dock grows on a tap on it, never on the scroll's account
		 *  (operator, 2026-12-18). */
		compaction?.grow();
	}, [sendMark, snapToTail, compaction]);
	restRef.current = () => {
		const facts = factsRef.current;
		const atEnd = restsAtTail({
			offsetY: facts.offsetY,
			viewportPt: viewportRef.current,
			contentPt: facts.contentPt,
			bandPt: TAIL_BAND_PT,
		});
		markAtTail(atEnd);
		scrollPlaces.set(sessionId, { offset: facts.offsetY, atTail: atEnd });
		// No write at rest (TestFlight 1157): a reader at the end is already
		// there, and one short of it stays where they stopped. The next growth
		// pins a follower through the content-size path as usual.
	};
	/* `Show less` on a message whose top has scrolled above the list (design
	 *  follow-up to PR #235, D2): bring that top back to just under the list's
	 *  edge, or leave the list alone when it is already on screen
	 *  (`collapseScrollOffset` carries the rule and why). Reached through
	 *  context by every clamp in the list — settled rows and the pending echoes
	 *  in the footer alike — so no row prop changes and no memoised row
	 *  re-renders.
	 *
	 *  Measured at the press, BEFORE the collapse commits: the bubble's top in
	 *  content terms is the same before and after (only content below it
	 *  shrinks), and the offset and the window position are read in one pass so
	 *  they agree. The move is the reader's own, so it takes them off the tail
	 *  first — otherwise the content-size change the collapse causes could still
	 *  find the list "pinned" and clamp it back to the end, undoing the move. */
	const keepCollapsedTopInView = useCallback(
		(anchor: View) => {
			const scroller = listRef.current;
			const viewport =
				(scroller?.getNativeScrollRef?.() as View | null | undefined) ?? null;
			if (!scroller || !viewport?.measureInWindow) return;
			anchor.measureInWindow((_x, bubbleTop) => {
				viewport.measureInWindow((_vx, viewportTop) => {
					const offset = collapseScrollOffset({
						bubbleTop,
						viewportTop,
						offsetY: factsRef.current.offsetY,
					});
					if (offset === null) return;
					markAtTail(false);
					scrollPlaces.set(sessionId, { offset, atTail: false });
					scroller.scrollToOffset({ offset, animated: false });
				});
			});
		},
		[sessionId, markAtTail, scrollPlaces],
	);
	/* The gap row's Load continues the fill where the automatic one stopped.
	 *  Unlike the reload it replaced, it keeps every loaded page and the
	 *  reader's anchor: the missing rows land between the two islands, where
	 *  native maintainVisibleContentPosition and the tail pin already hold the
	 *  viewport still; on web the list holds the row the reader sees. */
	const requestHeal = useCallback(() => {
		if (!healHistory) return;
		if (!atTail.current) holdWebAnchor();
		void healHistory();
	}, [healHistory, holdWebAnchor]);
	/* The viewport's own height changing is a reason to re-pin, but ONLY while the reader
	 *  is at the tail. The composer growing (a 7-line draft in short landscape took the
	 *  transcript from 118 to 66 pt) shrinks this viewport without any content change, and
	 *  neither the item-count nor the content-size trigger fires, so the newest row's last
	 *  38 pt slid below the fold (design D13, measured `gapToTail` 0.5 -> 38). A reader who
	 *  has scrolled up is not at the tail (`atTail` is false), so their place is kept. */
	const onLayout = useCallback(
		(event: LayoutChangeEvent) => {
			const height = event.nativeEvent.layout.height;
			const changed = Math.abs(height - viewportRef.current) > 0.5;
			setViewportPt(height);
			viewportRef.current = height;
			// The viewport is one of the two facts a fade level is made of.
			driveFades();
			if (changed && viewportRef.current > 0) pinTail();
		},
		[driveFades, pinTail],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `grouped.items.length` is the trigger (a commit that brought rows); the body reads refs by design.
	useLayoutEffect(() => {
		if (openElsewhere) return;
		pinTail();
	}, [openElsewhere, pinTail, grouped.items.length]);

	/* THE INITIAL JUMP IS SPENT ONCE, AND ONLY ONCE (QA round 3, Q-RF1).
	 *
	 * Both VirtualizedLists — react-native-web's vendored copy and
	 * `@react-native/virtualized-lists` on native, the same guard in each — jump
	 * to `initialScrollIndex` on the first content-size change that sees it
	 * `> 0`, and latch only THEN. An index that was `0` at the first layout (a
	 * conversation that fitted the 844 pt pre-layout estimate's first screenful)
	 * leaves the latch open; the viewport's real height then shrinks
	 * `initialNumToRender`, `tailStartIndex` turns positive with no content
	 * change to consume it, and the NEXT content change — the reader's first
	 * fold expand, or a streamed row — replays a `scrollToIndex` to the first
	 * row of the last screenful: on web the offset fell 625 → 496 and the row
	 * the reader had just tapped slid under the composer, before the
	 * fold-resize handling below could keep their place. Native has the same
	 * latent jump; only the trigger's timing differs.
	 *
	 * So the index handed to the list is FROZEN at the value it had when the
	 * list first laid out rows. A frozen `> 0` was consumed by that same event
	 * (the list latched); a frozen `0` can never become a jump. Frozen rather
	 * than dropped, because the index also decides which rows the list keeps
	 * mounted: an index `> 0` drops VirtualizedList's "scroll-to-top" region,
	 * so a 520-row transcript opened at its tail never holds a screenful of
	 * its top. A frozen `0` does NOT buy that — `_createRenderMask` keeps the
	 * top screenful whenever the index is `<= 0`, exactly as an absent index
	 * would — so a conversation that froze at `0` (it fitted the pre-layout
	 * estimate) keeps its first `initialNumToRender` rows mounted for the life
	 * of the mount. That is the accepted cost: those conversations were short
	 * at first layout, so the retained rows are the ones that were the whole
	 * conversation then, and the alternative is the replayed jump above.
	 *
	 * FROZEN PER SESSION, NOT PER MOUNT (review round 4, M-r4-1). A switch
	 * reuses this mounted list (`router.navigate`), and the index is a fact
	 * about the conversation it was measured on. Carried across, a long
	 * conversation's ~250 lands on a short one's first commit: react-native-web
	 * then starts the window at its last row (`_initialRenderRegion` clamps the
	 * index to the item count) and, with the index `> 0` at offset 0, refuses to
	 * recompute the cells around the viewport — the short conversation's first
	 * rows never mount. So the frozen value is keyed on the session it was
	 * frozen for and reads as unfrozen for any other: each conversation
	 * computes, and freezes, its own. The list's own one-time jump latch is
	 * per mount and not ours to reset: this key changes which rows the list
	 * renders, not whether it jumps again. Refs, because the value is
	 * consumed by the list's next commit, never rendered for its own sake —
	 * every content change that could replay the jump is caused by a render,
	 * and that render reads the frozen value. */
	const frozenInitialIndexRef = useRef<{
		session: string;
		index: number;
	} | null>(null);
	const liveInitialIndex = tailStartIndex(
		grouped.items.length,
		policy.initialNumToRender,
	);
	const frozenInitial = frozenInitialIndexRef.current;
	const initialIndex =
		frozenInitial?.session === sessionId
			? frozenInitial.index
			: liveInitialIndex;
	/* What THIS commit hands the list, for `onContentSizeChange` to freeze —
	 *  with the session it was computed for, so a freeze records the pair. */
	const passedInitialIndexRef = useRef({
		session: sessionId,
		index: 0,
		items: 0,
	});
	passedInitialIndexRef.current = {
		session: sessionId,
		index: initialIndex,
		items: grouped.items.length,
	};

	const underflowMeasured = useUnderflowFill({
		sessionId,
		items: grouped.items,
		olderReady: olderFillReady,
		hasError: historyError !== null,
		loadOlder,
		positioned: () => frozenInitialIndexRef.current?.session === sessionId,
		viewportPt: () => viewportRef.current,
	});

	/* The offset is restored once, after the first content change: before that there
	 * is nothing to scroll, and a restore that ran into an empty list would silently
	 * lose the position (F-6.11 — Back preserves scroll). Keyed on the session so a
	 * session switch restores ITS offset rather than the previous one's. */ const onContentSizeChange =
		useCallback(
			(width: number, height: number) => {
				/* The list's one-time initial jump has now been decided for this
				 *  event — VirtualizedList runs its guard BEFORE calling this prop,
				 *  with the same width/height test — so the index it was handed is
				 *  frozen from here on (see `frozenInitialIndexRef`). Only once rows
				 *  exist: an empty list's first layout must not spend the tail open on
				 *  a conversation whose history has not arrived yet. */
				const passed = passedInitialIndexRef.current;
				if (
					frozenInitialIndexRef.current?.session !== passed.session &&
					width > 0 &&
					height > 0 &&
					passed.items > 0
				) {
					frozenInitialIndexRef.current = {
						session: passed.session,
						index: passed.index,
					};
				}
				factsRef.current = { ...factsRef.current, contentPt: height };
				// Content is the other fact: a list that grew past its viewport has
				// edges to fade, and one that shrank under it has none.
				driveFades();
				underflowMeasured(height);
				if (restoredFor.current !== sessionId) {
					restoredFor.current = sessionId;
					const saved = scrollPlaces.get(sessionId);
					// The capture hook's anchor outranks a saved position: a page
					// that asked for `top` or `away` asked for that view.
					if (scrollAnchor === null && saved !== undefined) {
						if (saved.atTail) {
							/* They were following the end when they left, so the END is what
							 * to restore — not a number and not a row. This is the reopen
							 * path QA failed: a saved offset resolved against a taller
							 * merged list parked the reader thousands of points above the
							 * newest message. */
							pinTail();
							return;
						}
						/* Elsewhere: their offset, clamped to the content that exists now —
						 * the merge can only have made the list taller, but a reader who
						 * left near the end of a list that then shrank must not be left past
						 * it (see `ScrollPlace` for why the offset is kept for this case). */
						listRef.current?.scrollToOffset({
							offset: Math.min(
								saved.offset,
								Math.max(0, height - viewportRef.current),
							),
							animated: false,
						});
						return;
					}
				}
				// A small disclosure may not change total content height. Scope its
				// mark to the rows the reader acted on so it cannot handle the next
				// incoming message in place of a resize that never fired.
				const chartResize = chartResizeAt.current;
				chartResizeAt.current = null;
				if (
					foldResizeRef.current ||
					(chartResize !== null &&
						chartResize.session === sessionId &&
						chartResize.rows === previousRows.current?.rows)
				) {
					/* A READER'S EXPAND IS NOT CONTENT ARRIVING (review round 1, m4 /
					 *  U4). Opening a fold at the tail grew the content, the tail pin
					 *  below followed it, and the header the reader just tapped slid
					 *  up out of view. So the resize a toggle causes keeps the
					 *  reader's offset: they stay pinned only if they were pinned AND
					 *  the end is still inside the tail band (a short body), otherwise
					 *  they have left the tail and streaming no longer drags them. A
					 *  toggle can only ever take a reader OFF the tail, never on. */
					foldResizeRef.current = false;
					const distance =
						height - factsRef.current.offsetY - viewportRef.current;
					const stillAtTail = atTail.current && distance <= TAIL_BAND_PT;
					markAtTail(stillAtTail);
					scrollPlaces.set(sessionId, {
						offset: factsRef.current.offsetY,
						atTail: stillAtTail,
					});
					if (stillAtTail) pinTail();
					return;
				}
				/* NEW OUTPUT, NOT OLDER HISTORY. Content height grew for SOME reason;
				 *  only the bottom row can say whether the growth was a message
				 *  arriving or a streamed answer getting taller (the chip), or an older
				 *  page inserted above the reader (not the chip — operator's spec,
				 *  `jump-cue.ts`). The bottom row is tracked even while the reader
				 *  follows, so the mark is current at the moment they leave. A jump in
				 *  flight suppresses the announcement: the reader is already going. */
				const bottomId = lastItemId.current;
				const nextBottom = nextBottomMark(
					bottomMark.current,
					bottomId,
					bottomId === null ? null : (heightsRef.current.get(bottomId) ?? null),
				);
				if (bottomArrival(bottomMark.current, nextBottom)) {
					noteArrival();
				}
				bottomMark.current = nextBottom;
				if (atTail.current) {
					/* The tail pin, and why it is a CLAMP rather than `scrollToEnd`.
					 *
					 * `scrollToEnd` computes its destination from the row metrics, and rows
					 * nobody has measured are ESTIMATED (`windowing.ts`), so on a long
					 * conversation it stops short of the true end and the newest row sits
					 * just off screen. An offset past the content's end is clamped by every
					 * platform to the content's end, which is exactly the answer wanted and
					 * needs no height to be right. It runs ONLY while the reader is already
					 * at the tail (the auto-follow rule above): it is the correction that
					 * keeps a growing row from pushing the newest line away, not the thing
					 * that decides where the list starts — that is `initialScrollIndex`. */
					pinTail();
				}
			},
			[
				driveFades,
				underflowMeasured,
				sessionId,
				scrollPlaces,
				scrollAnchor,
				pinTail,
				markAtTail,
				noteArrival,
			],
		);

	/* NEW OUTPUT SEEN FROM THE DATA, NOT THE LAYOUT (QA round 1, Q1).
	 *
	 * A reader several screens up unmounts the streaming row: the list measures
	 * nothing there and the content height does not move (measured: the answer
	 * went `pass 2` → `pass 77` while `scrollH` stayed 2354, and no chip ever
	 * appeared). The projection still grows, so the last item's id and its text
	 * length are what announce an arrival for that reader. It runs on every
	 * commit and always records, so the mark is current the moment the reader
	 * leaves; only a change against a KNOWN session's mark can announce. */
	useEffect(() => {
		const last = grouped.items[grouped.items.length - 1];
		const next: TailContent =
			last === undefined
				? NO_TAIL_CONTENT
				: {
						id: last.id,
						size: last.kind === "entry" ? last.entry.text.length : 0,
					};
		const previous = tailContent.current;
		tailContent.current = { session: sessionId, content: next };
		/* A session switch and a fold the reader opened are not arrivals; the
		 *  mark is still advanced above so the next real change is measured
		 *  against it. */
		if (previous.session !== sessionId || foldResizeRef.current) return;
		if (contentArrival(previous.content, next)) noteArrival();
	});

	useLayoutEffect(() => {
		restoreWebAnchor();
	});

	/* WHERE THE HOLE IS (PR #207 U2). After a disjoint reconnect the held rows and
	 * the new tail sit on either side of rows nobody holds; the marker renders
	 * INSIDE the measured wrapper of the item that shows the first row after the
	 * hole (so the offset table includes it), whichever fold currently hides
	 * that row. It carries the same Reload action as the newest-edge notice. */
	const showGap = historyGap !== null;
	const gapItemId = useMemo(() => {
		if (!showGap || !gapBefore) return null;
		// planRef carries THIS render's plan (assigned above); grouped is its trigger.
		const target = revealTarget(planRef.current, expanded, gapBefore);
		if (target === null) return null;
		const item =
			target.kind === "item"
				? grouped.items[target.index]
				: grouped.items.find((candidate) =>
						target.kind === "turn"
							? candidate.kind === "bar" && candidate.turnKey === target.turnKey
							: target.kind === "group"
								? candidate.kind === "group" &&
									candidate.groupKey === target.groupKey
								: candidate.kind === "fold" &&
									candidate.foldKey === target.foldKey,
					);
		return item?.id ?? null;
	}, [showGap, gapBefore, grouped, expanded]);
	const gapMarker = useMemo(
		() =>
			gapItemId === null || historyGap === null ? null : (
				<GapNotice
					status={historyGap}
					onLoad={healHistory ? requestHeal : undefined}
				/>
			),
		[gapItemId, historyGap, healHistory, requestHeal],
	);

	const registerWebRow = useCallback((id: string, node: View | null) => {
		if (node) webRows.current.set(id, node);
		else webRows.current.delete(id);
	}, []);

	const renderItem = useCallback(
		({ item }: { item: TranscriptItem }) => {
			if (item.kind === "fold") return null;
			const beat =
				item.kind === "entry" && item.entry.kind === "assistant"
					? supplements?.[item.id]
					: undefined;
			const depth = groupDepth(containment.get(item.id));
			const spacingTier = spacingTiers.get(item.id) ?? "first";
			const isGapItem = item.id === gapItemId;
			const isHighlighted = item.kind === "entry" && item.id === highlightId;
			const isStreaming =
				item.kind === "entry" &&
				streamingRowId !== null &&
				item.id === streamingRowId;
			const isAnchor = item.kind === "entry" && item.id === anchorId;
			const rowDisclosure =
				item.kind === "entry"
					? rowOpen.get(canonicalRowKey(item.entry))
					: undefined;
			const activeStartedAtMs =
				item.kind === "bar" ? segmentAnchors.get(item.turnKey) : undefined;
			return (
				<MeasuredTranscriptItem
					sessionId={sessionId}
					cwd={cwd}
					todo={receipts.get(item.id)}
					item={item}
					depth={depth}
					spacingTier={spacingTier}
					beat={beat}
					gapItemId={gapItemId}
					gapMarker={isGapItem ? gapMarker : null}
					isHighlighted={isHighlighted}
					isStreaming={isStreaming}
					anchorRef={isAnchor ? registerAnchor : undefined}
					rowDisclosure={rowDisclosure}
					activeStartedAtMs={activeStartedAtMs}
					projectionPid={projectionPid}
					supplementClient={supplementClient}
					registerWebRow={registerWebRow}
					measureRow={measureRow}
					toggleExpansion={toggleExpansion}
					toggleRowOpen={toggleRowOpen}
					toggleReplyQuote={toggleReplyQuote}
					markChartResize={markChartResize}
					loadImage={loadImage}
					loadFile={loadFile}
					loadInlineImage={loadInlineImage}
					onOpenAgent={onOpenAgent}
					onOpenVideo={onOpenVideo}
					loadBridgeBody={loadBridgeBody}
					loadEntryDetails={loadEntryDetails}
					onCancelTurn={onCancelTurn}
				/>
			);
		},
		[
			sessionId,
			cwd,
			toggleExpansion,
			rowOpen,
			toggleRowOpen,
			toggleReplyQuote,
			streamingRowId,
			loadImage,
			loadFile,
			loadInlineImage,
			onOpenAgent,
			onOpenVideo,
			loadBridgeBody,
			loadEntryDetails,
			onCancelTurn,
			anchorId,
			registerAnchor,
			measureRow,
			registerWebRow,
			highlightId,
			supplements,
			projectionPid,
			supplementClient,
			gapItemId,
			gapMarker,
			spacingTiers,
			containment,
			receipts,
			segmentAnchors,
			markChartResize,
		],
	);

	/* Hoisted for the same reason as the key function: `ListHeaderComponent` and
	 *  `ListFooterComponent` are compared by identity, so an inline element (or a
	 *  fresh fragment) tells the virtualiser its header and footer changed on every
	 *  streaming frame. */
	/* THE NEWEST EDGE, where a reader of a live conversation actually is (PR #207
	 * D1/U2): a failed newest-page refresh, and a quiet pointer to a gap above
	 * that the automatic fill could not close, with the same Load action as the
	 * row at the hole. Rendered above the
	 * pending echoes in the footer so it sits directly under the newest rows. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `t()` reads the locale live, so the memo must re-run
	const newestEdgeNotice = useMemo(
		() =>
			loadOlder && (newestFailed || historyGap) ? (
				<View className="px-4 py-2 gap-2" testID={REGION.transcriptNewestEdge}>
					{newestFailed ? (
						<>
							<Text
								accessibilityLiveRegion="polite"
								className="text-body-sm text-ink-muted"
							>
								{t("mobile.session.history.refresh_failed")}
							</Text>
							{canRetry ? (
								<Button
									label={t("mobile.common.try_again")}
									onPress={requestRetry}
									variant="outline"
									testID={CONTROL.transcriptRetryLatest}
								/>
							) : null}
						</>
					) : null}
					{historyGap ? (
						<GapNotice
							newest
							status={historyGap}
							onLoad={healHistory ? requestHeal : undefined}
						/>
					) : null}
				</View>
			) : null,
		[
			loadOlder,
			newestFailed,
			historyGap,
			canRetry,
			requestRetry,
			healHistory,
			requestHeal,
			language,
		],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `t()` reads the locale live, so the memo must re-run
	const listHeader = useMemo(
		() => (
			<>
				{/* A session-keyed anchor for the row list itself.
				 *
				 * `08-connection-loss-recovery` addresses the transcript by
				 * `transcript-row-<SESSION_ID>` while it samples across a stream cut, to prove
				 * the rows survived it — an assertion whose whole point is that a row IS still
				 * mounted, so it needs a name that is stable across the cut. Individual rows
				 * are keyed by their own entry id (`transcript-row-<entry.id>`, which is what
				 * the per-row flows address), so the session-keyed id belongs to the list
				 * that survives: it is the row CONTAINER, named by the thing that identifies
				 * the conversation.
				 *
				 * Zero-size and hidden from the accessibility tree: it is an anchor, and a
				 * screen reader should not announce it. */}
				<View testID={transcriptRowId(sessionId)} aria-hidden />
				{loadOlder ? (
					/* The OLDER edge only: load, loading, an older-page failure, and the
					 * beginning. A newest-page refresh and the disconnected gap are
					 * reported where the reader is — the newest edge and the hole itself
					 * (`gapNotice`, `historyGapBefore`; PR #207 D1/U2). */
					<View className="px-4 py-2 gap-2" testID={REGION.transcriptHistory}>
						{historyError && !newestFailed ? (
							<Text
								accessibilityLiveRegion="polite"
								/* Centred over the centred edge below, so the sentence and
								 *  its "Try again" read as one unit (design round 1, D1); a
								 *  start-aligned sentence over a centred control read as two
								 *  unrelated items. With no edge, it stays start-aligned. */
								className={cx(
									"text-body-sm text-ink-muted",
									(hasOlder || olderRetry) && "text-center",
								)}
							>
								{t(
									historyError === "stalled"
										? "mobile.session.history.stalled"
										: "mobile.session.history.failed",
								)}
							</Text>
						) : null}
						{hasOlder || olderRetry ? (
							/* The quiet older edge: pages load as the reader scrolls up
							 * (`historyTopReached`); this is the spinner, the
							 * screen-reader action and the visible retry, never a
							 * bordered button (`older-history-edge.tsx`). One control,
							 * never natively disabled (PR #207 U1). */
							<OlderHistoryEdge
								loading={loadingOlder}
								retry={olderRetry}
								onPress={olderRetry ? requestRetry : requestOlder}
								testID={CONTROL.transcriptLoadEarlier}
							/>
						) : historyGapBefore ? null : (
							<Text className="text-body-sm text-ink-muted">
								{t(
									entries.length === 0
										? "mobile.session.history.empty"
										: "mobile.session.history.beginning",
								)}
							</Text>
						)}
					</View>
				) : null}
				{header}
			</>
		),
		[
			header,
			sessionId,
			loadOlder,
			hasOlder,
			historyError,
			historyGapBefore,
			loadingOlder,
			requestOlder,
			olderRetry,
			newestFailed,
			requestRetry,
			entries.length,
			language,
		],
	);
	/* THE TURN'S ONE LIVE INDICATOR, in the gap no row carries it: the first-token
	 * wait, and prose that finished but declares calls the relay has not sent yet.
	 * Everywhere else the turn bar (shimmer + clock, `segmentActive`) or the
	 * streaming answer text already says it, and a second line would be the
	 * duplicate this replaces. Decided from the plan this render drew
	 * (`CondensePlan.newestTurn`), so the predicate cannot drift from what is on
	 * screen; spaced by the tier the real bar will take in this slot, so the
	 * hand-over moves nothing. */
	const liveBarLabel = liveBar?.label ?? null;
	const liveBarElapsedS = liveBar?.elapsedS ?? 0;
	const liveBarTestID = liveBar?.testID;
	const liveBarWanted =
		liveBar !== null &&
		!plan.newestTurn.carried &&
		(plan.newestTurn.active || liveBar.unanswered === true);
	const liveTail = useMemo(
		() =>
			liveBarWanted ? (
				<LiveTurnBar
					label={liveBarLabel}
					elapsedS={liveBarElapsedS}
					testID={liveBarTestID}
					tier={tailSpacingTier(grouped.items, pending != null)}
				/>
			) : null,
		[
			liveBarWanted,
			liveBarLabel,
			liveBarElapsedS,
			liveBarTestID,
			grouped.items,
			pending,
		],
	);
	/* One shape whether or not anything is pending, so the notice keeps its
	 *  child index and is never remounted when the first echo appears. */
	const listFooter = useMemo(
		() => (
			<View>
				{newestEdgeNotice}
				{activePlan ? (
					<InlineTodos
						key={`${sessionId}:${activePlan.owner}`}
						plan={activePlan}
					/>
				) : null}
				{pending ?? null}
				{liveTail}
				{footer}
			</View>
		),
		[newestEdgeNotice, sessionId, activePlan, pending, liveTail, footer],
	);

	const body = (
		<View className="flex-1 min-h-0">
			{/* The way back that is not a yank (operator, 2026-11-21). An
			 *  overlay above the fades, so it adds no layout and its press
			 *  cannot reach anything but itself. Declared BEFORE the list so the
			 *  reading (and Tab) order reaches it first instead of after every
			 *  mounted row (UX round 1, U2); `zIndex` keeps it painted above them.
			 *  It is handed this viewport's height and hides itself when that is
			 *  too short to hold it above the fade (design round 1, D1). */}
			{jumpCueShown(jumpCue) ? (
				<JumpToLatestChip onPress={snapToTail} viewportPt={viewportPt} />
			) : null}
			{Platform.OS === "web" ? (
				<Text
					aria-live="polite"
					style={{
						position: "absolute",
						width: 1,
						height: 1,
						overflow: "hidden",
						opacity: 0,
					}}
				>
					{webLanding && webLanding.request === reveal ? (
						<Text key={webLanding.request.nonce}>{webLanding.title}</Text>
					) : null}
				</Text>
			) : null}
			<FlatList
				ref={listRef}
				testID={testID}
				data={listItems}
				keyExtractor={keyOfItem}
				renderItem={renderItem}
				onLayout={onLayout}
				maintainVisibleContentPosition={loadOlder ? HISTORY_ANCHOR : undefined}
				onScroll={onScroll}
				onScrollBeginDrag={onScrollBeginDrag}
				// A TAP outside the selecting message ends the select mode; a
				// drag that scrolls does not (start/end/cancel, `text-selection.ts`).
				// A touch outside a chart also dismisses its pinned mark.
				onTouchStart={onListTouchStart}
				onTouchEnd={textSelectionContainerTouchEnd}
				onTouchCancel={textSelectionContainerTouchCancel}
				onScrollEndDrag={onScrollEndDrag}
				onMomentumScrollBegin={onMomentumScrollBegin}
				onMomentumScrollEnd={onMomentumScrollEnd}
				// Web: wheel, pointer (incl. touch) and scroll keys hold the
				// list until idle (TestFlight 1139); empty on native.
				{...scrollHold.current.webHandlers}
				scrollEventThrottle={16}
				onContentSizeChange={onContentSizeChange}
				/* The two props that make the FIRST frame the one the reader came for.
				 *
				 * `initialScrollIndex` mounts the LAST screenful, and `getItemLayout`
				 * tells the list where that screenful sits — so the open renders its
				 * final rows and the tail `onContentSizeChange` clamp is a correction
				 * rather than the mechanism that gets there. Frozen once rows have laid
				 * out (`frozenInitialIndexRef`, Q-RF1). Omitted when this mount is
				 * headed somewhere else (`openElsewhere`): a restored offset or the
				 * capture hook's top. There is deliberately no
				 * `onScrollToIndexFailed` beside them — the list never reports a failed
				 * jump when it has metrics, so the deep-jump recovery lives in
				 * `revealToIndex`, which is the only place that knows a target is
				 * unmeasured. */
				initialScrollIndex={openElsewhereAtMount ? undefined : initialIndex}
				getItemLayout={getItemLayout}
				// Keyboard stays open while scrolling: the reader is scrolling to read the
				// answer to what they just typed.
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode={KEYBOARD_DRAG.dismissMode}
				ListHeaderComponent={listHeader}
				// A permanent footer host lets recovery grow inside this scroller. It is
				// not a transcript row/completion anchor; existing tail-vs-away policy
				// receives the content-size change without forcing a non-tail reader down.
				ListFooterComponent={listFooter}
				ListEmptyComponent={empty ?? undefined}
				// `removeClippedSubviews` is left OFF deliberately: it detaches rows that
				// scroll out of view, and a detached row loses the open/closed state of its
				// tool-row disclosure — so a reader who expands a diff, scrolls away and
				// comes back finds it shut. The window already bounds what is mounted.
				initialNumToRender={policy.initialNumToRender}
				maxToRenderPerBatch={policy.maxToRenderPerBatch}
				windowSize={policy.windowSize}
				updateCellsBatchingPeriod={40}
				// 16 pt: the `between-sections` floor. 8 pt was the last prose row's bottom
				// padding with nothing on the other side of it, so the transcript met the
				// todos strip with an unmeasured gap — every other band in the column starts
				// from a 16 pt rail (§3.2 of the design pass).
				contentContainerStyle={CONTENT_CONTAINER_STYLE}
			/>
			{/* The two edge fades: a picture of the cut edge, never a control. */}
			<TranscriptEdgeFades ref={fadesRef} />
		</View>
	);
	return (
		<StreamArrivalContext.Provider value={arrivalSlot}>
			<UserMessageCollapseContext.Provider value={keepCollapsedTopInView}>
				<ReplyAnchorContext.Provider value={registerCard}>
					{KEYBOARD_DRAG.gestureArea ? (
						<KeyboardGestureArea interpolator="ios" style={GESTURE_AREA_STYLE}>
							{body}
						</KeyboardGestureArea>
					) : (
						body
					)}
				</ReplyAnchorContext.Provider>
			</UserMessageCollapseContext.Provider>
		</StreamArrivalContext.Provider>
	);
};
