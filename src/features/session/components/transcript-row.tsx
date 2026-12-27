import { GitFork } from "lucide-react-native";
import {
	memo,
	type RefObject,
	useContext,
	useMemo,
	useRef,
	useSyncExternalStore,
} from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import { ReportResponse } from "@/features/safety/report-response";
import { AskResponseRow } from "@/features/session/components/ask-response-row";
import {
	type BridgeBodyLoader,
	BridgeCardBodyRegion,
} from "@/features/session/components/bridge-card-body";
import { CalmReceiptDisclosure } from "@/features/session/components/calm-receipt-disclosure";
import {
	CollapsedRow,
	firstLine,
	shouldFold,
} from "@/features/session/components/collapsed-row";
import { ImageGenCard } from "@/features/session/components/imagegen-card";
import {
	Markdown,
	type MarkdownImageGridContext,
} from "@/features/session/components/markdown";
import type { MarkdownImageContext } from "@/features/session/components/markdown-image";
import { PlacesCard } from "@/features/session/components/places-card";
import {
	SelectableLeafText,
	SelectableMessage,
} from "@/features/session/components/selectable-message";
import type { SupplementClient } from "@/features/session/components/supplement-block";
import {
	type EntryDetailsLoader,
	ToolRow,
} from "@/features/session/components/tool-row";
import {
	GroupInsetContext,
	isBlankAssistantEntry,
	TRACE_COLUMN_GAP_CLASS,
	TRACE_GLYPH_BOX_CLASS,
	TRACE_ROW_OUTER_CLASS,
} from "@/features/session/components/trace-rail";
import { TranscriptImage } from "@/features/session/components/transcript-image";
import { UserMessageClamp } from "@/features/session/components/user-message-clamp";
import { imageGenView } from "@/features/session/imagegen";
import {
	type DisplayTranscriptEntry,
	LIVE_INLINE_UI,
} from "@/features/session/live-inline-ui";
import { shouldRenderPlacesCard } from "@/features/session/places-card-model";
import {
	bridgeReceiptLabel,
	bridgeReceiptMeta,
	bridgeSenderName,
	canonicalRowKey,
	classifyEntry,
	hubLabel,
	isBridgeReceipt,
	isCalmAskTool,
	isCalmJobResultNotice,
	isCalmWakeNotice,
	isFailedJobResultNotice,
	isHeldJobResultNotice,
	isHubReceipt,
	isLiveBridgeEcho,
	isOperatorReceipt,
	jobResultLabel,
	jobResultStaysOpen,
	peerLabel,
	peerSenderMeta,
	peerSenderName,
	toolDetailBlocks,
	toolRowSummary,
	transcriptRowTestID,
} from "@/features/session/projection";
import type { ReplyQuoteOpen } from "@/features/session/reply-quote-open";
import { SessionChipDrawnContext } from "@/features/session/session-chip-host";
import { StreamArrivalContext } from "@/features/session/stream-arrival";
import type { SupplementBeat } from "@/features/session/supplements";
import {
	USER_BUBBLE_FRAME_CLASS,
	userBubbleFill,
} from "@/features/session/user-bubble";
import { t } from "@/i18n";
import {
	bridgeCardBodyId,
	ROLE,
	SURFACE,
	toolRowToggleId,
	transcriptImageId,
	userMessageMoreId,
} from "@/ui/a11y";
import { useTheme, useTokenColor } from "@/ui/appearance";
import { useComposedDir, useIsRTL } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";
import { ReplyContext, splitReplyContext } from "./reply-context";
import { TranscriptFiles } from "./transcript-files";

/**
 * One transcript row, dispatched by kind (`docs/design/components.md` § 14).
 *
 * The treatments are not interchangeable, and the two that look most similar are
 * the two most worth separating:
 *
 *   - **The reader's own turn is a bubble**: right-aligned, capped at 85 % of the
 *     column, filled with `user-bubble` (a solved step off the page; no border
 *     and no accent edge) — it is something to be told apart from the answer.
 *   - **The assistant's turn has NO bubble**: a plain full-width column. The
 *     answer is the page, and wrapping it in a container says it is one more item
 *     among several when it is the thing being read.
 *
 * A `steer` IS the reader's turn and takes the same bubble. It used to render
 * as a quiet unfilled block ("a side note to a turn already in flight"), but on
 * a phone that read as bare indented text the operator could not recognise as
 * his own message (operator report on the iOS build, 2026-11-11). The desktop
 * paints a steer as an ordinary user row (the durable wire does not even mark
 * one), so the bubble with no extra marker is the reference behaviour.
 *
 * An unknown kind renders as a labelled generic row rather than vanishing: the
 * wire's `EntryKind` is open, and a row that silently disappeared would shorten the
 * conversation with no trace.
 *
 * **MEMOISED, AND THAT IS A CORRECTNESS REQUIREMENT, NOT AN OPTIMISATION.**
 * React Native's cell renderer is a `PureComponent`, so a row's identity is its
 * only bail-out: without `memo` every mounted row re-renders on every relay
 * frame (a 60-row window, ten frames a second). The list hands this component a
 * STABLE `entry` object for a row whose content did not change
 * (`transcript-list.tsx`'s `reuseRows`), so a shallow compare is enough. Its
 * props are all either that entry, a boolean, or a callback the screen keeps
 * stable.
 */
export type TranscriptRowProps = {
	/** Fallback for a work receipt that did not condense into a bar. */
	todo?: React.ReactNode;
	entry: DisplayTranscriptEntry;
	/** Only production transcripts may open network-backed reporting. Reused offline preview rows must stay local. */
	reportable?: boolean;
	/** The anchor `transcript-streaming` belongs on this row. */
	streaming?: boolean;
	/** Resolves an attachment's bytes; threaded from the screen. */
	loadImage?: (entryId: string, index: number) => Promise<string | null>;
	loadFile?: (
		entryId: string,
		index: number,
	) => Promise<import("@/relay").ImageBytes>;
	/** Authenticated raw-byte loader for `image_grid` tiles in this session. */
	loadInlineImage?: (src: string) => Promise<import("@/relay").ImageBytes>;
	/** Recorded-image authority for the session assistant row only. */
	sessionId?: string;
	cwd?: string;
	beat?: SupplementBeat;
	supplementClient?: SupplementClient;
	/** Opens a subagent's own view, for a `subagent_message` row. */
	onOpenAgent?: (jobId: string) => void;
	/** Opens the full-screen player for a video artifact a generation row
	 *  carries — threaded from the screen so the route push (and its
	 *  session-scoped params) stays the screen's business. */
	onOpenVideo?: (entryId: string, index: number) => void;
	/** Loads an inbound Team Bridge card's body. Absent on a relay without
	 *  `team_bridge_card_body` (or a remote conversation, whose relay cannot
	 *  resolve it): the receipt row then renders exactly as it always has. */
	loadBridgeBody?: BridgeBodyLoader;
	/** On-demand tool details loader for entries stripped under `?details=lazy`. */
	loadEntryDetails?: EntryDetailsLoader;
	/** The turn interrupt, threaded to the image-gen card's Cancel. The screen
	 *  requires an actionable composer Stop, not just a reserved slot during
	 *  a retained visit. Resolves whether the request reached the relay. */
	onCancelTurn?: () => Promise<boolean>;
	/** Whether this row's fold is open, when the list owns that state (it keeps
	 *  a set keyed by row id, so the answer survives windowing and a find
	 *  landing can open the row — review round 1, Q5 / U6 / U2). Omitted, a
	 *  folded row keeps its own state. */
	open?: boolean;
	/** Asks the owner to open or close this row's fold. Must be stable across
	 *  frames: it is a prop of a memoised row. */
	onToggleOpen?: (id: string, open: boolean) => void;
	/** Reply excerpts have independent disclosures, separate from the row fold. */
	replyQuoteOpen?: ReplyQuoteOpen;
	onToggleReplyQuote?: (id: string, offset: number, open: boolean) => void;
	/** This row opens a turn the list currently shows CONDENSED behind its
	 *  `TurnBar`. Its image strip waits for the bar to open; its text keeps the
	 *  same eight-line `Show more` clamp as every prompt (`UserMessageClamp`)
	 *  rather than one unexpandable line, so the reader can always read what
	 *  was asked. Only meaningful on a `user` row. */
	condensed?: boolean;
};

const SEVERITY_CLASS: Record<string, string> = {
	info: "text-info",
	warning: "text-warning",
	error: "text-danger",
};

/** The one-glyph label each labelled block carries. A glyph plus a word, never
 *  colour alone: colour-only status is an audit failure (`U-03`). */
const BLOCK_LABEL: Record<string, string> = {
	parent: "parent",
	subagent: "subagent",
	peer: "peer",
	generic: "entry",
};

/** Selectable mono ink for expanded standalone `ask` tool args/output wells
 *  (matching `ToolRow`'s sunken wells, pinned by `selectable-wiring.test.ts`). */
const CALM_ASK_MONO_CLASS =
	"whitespace-pre-wrap font-mono text-mono-sm text-ink-muted";

/**
 * The box of the reader's own turn — a prompt and a steer alike (see the module
 * comment: a steer is no longer an unfilled block).
 *
 * A prompt is a BORDERLESS FILL, the relay's own bubble box (its
 * `transcript.tsx`: `rounded-md bg-surface px-3 py-1.5`; visual audit D3). It
 * carried a hairline on all sides plus a 2 px accent start rule: the hairline
 * measured 1.25:1 on the light canvas — an edge with no separation — and the
 * rule put a green-edged box on every exchange. The fill and the right
 * alignment say whose turn it is.
 *
 * THE FILL IS `user-bubble`, NOT `surface` (`USER_BUBBLE_BOX_CLASS`). With the
 * edges gone the fill is the bubble's only signal, and `surface` sits
 * 1.06-1.14:1 off `canvas` in every shipped theme (`surface`/`canvas` across
 * all 59 palettes in `tokens.gen.ts`): on a phone the reader's turn rendered as
 * bare indented text, indistinguishable from the assistant's prose (operator
 * report on the iOS build, 2026-11-09). Do not swap it back for a panel ground.
 *
 * The fill ALSO rides `style` (`userBubbleFill`), read from the active palette
 * rather than through uniwind's variable: on that build the box's padding
 * applied and its fill did not (design round 1, D1; the module comment in
 * `user-bubble.ts` records what was ruled out). A separate component so the
 * theme hook runs only for the reader's own rows, never for every row kind.
 */
const UserBox = ({
	children,
}: {
	/** Handed the bubble's own node, so the clamp inside can keep the BUBBLE's
	 *  top in view on `Show less` (D2) — a render function because the ref has
	 *  to be created here: the row component returns early per kind, so it
	 *  cannot hold a hook only the user arm needs. */
	children: (bubble: RefObject<View | null>) => React.ReactNode;
}) => {
	const { active } = useTheme();
	const bubble = useRef<View | null>(null);
	return (
		<View
			ref={bubble}
			className={USER_BUBBLE_FRAME_CLASS}
			style={userBubbleFill(active)}
		>
			{children(bubble)}
		</View>
	);
};

/** Part of the prompt's cell, not its selectable bubble or a separate row:
 * windowing and condensing must keep this landmark with its message. */
function ForkPoint() {
	const ink = useTokenColor("ink-muted");
	const isRtl = useIsRTL();
	return (
		<View className="flex-row items-center gap-2 self-stretch pb-3">
			<View className="h-px min-w-3 flex-1 bg-hairline" aria-hidden />
			<View className="min-w-0 shrink flex-row items-center gap-1">
				<View className="shrink-0" aria-hidden>
					<GitFork size={14} strokeWidth={1.75} color={ink} />
				</View>
				<Text
					className={cx(
						"min-w-0 shrink text-center text-meta text-ink-muted",
						isRtl && "py-2",
					)}
				>
					{t("mobile.fork_point.label")}
				</Text>
			</View>
			<View className="h-px min-w-3 flex-1 bg-hairline" aria-hidden />
		</View>
	);
}

/**
 * The answer body, and the ONLY reader of the list's stream-arrival slot.
 *
 * Arrival and motion used to be props of every row (and so of `renderItem`'s
 * dependency list); see `StreamArrivalSlot` for why they are read here instead.
 * A row that is not the streaming one never looks at the slot, so a frame costs
 * it nothing. The subscription is for `motion` alone (reduce-motion toggled, the
 * stream settling); arrival itself changes only with this row's own text.
 */
function AssistantMarkdown({
	messageId,
	text,
	assistantParts,
	streaming,
	imageContext,
	imageGridContext,
}: {
	messageId?: string;
	text: string;
	assistantParts: React.ComponentProps<typeof Markdown>["assistantParts"];
	streaming: boolean;
	imageContext?: MarkdownImageContext;
	imageGridContext?: MarkdownImageGridContext;
}) {
	const slot = useContext(StreamArrivalContext);
	const motion = () => (streaming ? (slot?.read().motion ?? null) : null);
	// The third argument is REQUIRED by React's server renderer: the row's
	// blank-row tests render with `react-dom/server` and a missing
	// `getServerSnapshot` throws there. The server value is the client's own
	// (the slot is a per-list store with no separate server state).
	useSyncExternalStore(slot?.subscribe ?? NO_SUBSCRIBE, motion, motion);
	const live = streaming ? slot?.read() : undefined;
	return (
		<SessionChipDrawnContext.Provider value>
			<Markdown
				text={text}
				messageId={messageId}
				assistantParts={assistantParts}
				streaming={streaming}
				arrival={live?.arrival ?? null}
				motion={live?.motion ?? null}
				imageContext={imageContext}
				imageGridContext={imageGridContext}
			/>
		</SessionChipDrawnContext.Provider>
	);
}
const NO_SUBSCRIBE = () => () => {};

const TranscriptRowBody = ({
	entry,
	streaming = false,
	reportable = false,
	loadImage,
	loadInlineImage,
	sessionId,
	cwd,
	beat,
	supplementClient,
	onOpenAgent,
	onOpenVideo,
	loadBridgeBody,
	loadEntryDetails,
	onCancelTurn,
	open,
	onToggleOpen,
	replyQuoteOpen,
	onToggleReplyQuote,
	condensed = false,
}: TranscriptRowProps) => {
	/* t() and label helpers below read the live catalogue without subscribing:
	 * the locale frame repaints row copy (and ForkPoint) inside memo(TranscriptRow). */
	useLocaleFrame();
	const kind = classifyEntry(entry);
	const imageContext = useMemo<MarkdownImageContext | undefined>(() => {
		if (kind !== "assistant" || sessionId === undefined || cwd === undefined)
			return undefined;
		return {
			sessionId,
			messageId: entry.id,
			cwd,
			beat,
			client: supplementClient,
		};
	}, [beat, cwd, entry.id, kind, sessionId, supplementClient]);
	const imageGridContext = useMemo<MarkdownImageGridContext | undefined>(() => {
		if (kind !== "assistant" || sessionId === undefined) return undefined;
		return { sessionId, messageId: entry.id, loadInlineImage };
	}, [entry.id, kind, loadInlineImage, sessionId]);
	const testID = transcriptRowTestID(entry);
	/* `GroupInsetContext` is `0` for top-level standalone rows and `> 0` when
	 *  expanded inside a `TurnBar` or `QuietGroupBar`: standalone peer, hub,
	 *  Bridge, and non-error job receipts render as calm glyph-free disclosures
	 *  matching `<TurnBar>`, while expanded group members keep the technical
	 *  `<CollapsedRow>` / glyph-rail style without remounting. */
	const insideGroup = useContext(GroupInsetContext) > 0;
	const composedDir = useComposedDir();
	const isRtl = useIsRTL();
	/* The image-gen arm: a tool row in the detection set renders as the progress
	 *  card instead of the generic tool row (`imagegen.ts` owns the set and the
	 *  view-model; this file only chooses which treatment to hand it to). */
	const imageGen = kind === "tool" ? imageGenView(entry) : null;
	/* The fold's open state, owned by the list when it supplies both halves.
	 *  Keyed by the CANONICAL row key (`call:<tool_call_id>` for a tool), so a
	 *  disclosure the reader opened on a live `tc-<call>` row is still open on
	 *  the durable `<msg>:<call>` row that replaces it. Non-tool rows key by id. */
	const rowKey = canonicalRowKey(entry);
	const fold =
		onToggleOpen !== undefined
			? {
					open: open === true,
					onToggle: (next: boolean) => onToggleOpen(rowKey, next),
				}
			: {};
	/* The streaming anchor is an EXTRA id on the row it belongs to, so a flow can
	 * wait for it to appear and then for it to disappear (`04-session-view-steer`).
	 * It is on a zero-size sibling rather than on the row itself because an element
	 * can only carry one `testID`. */
	const anchors = (
		<>
			{streaming ? (
				<View testID={SURFACE.transcriptStreaming} aria-hidden />
			) : null}
		</>
	);

	/* A relay that serves `team_bridge_card_body` gets the body region in
	 *  place of the receipt text: that text is the relay's
	 *  `<sender> · <conversation>` line (`bridge_delivery_receipt_line`),
	 *  which the caption already says, so painting both would repeat it.
	 *  Without the loader (old relay, remote conversation) nothing below
	 *  changes. Both live shapes take this arm too (`isLiveBridgeEcho`): the
	 *  `peer_message` echo used to paint as a generic peer row until reopen. */
	if (
		loadBridgeBody !== undefined &&
		(isBridgeReceipt(entry) || isLiveBridgeEcho(entry))
	) {
		const sender = bridgeReceiptLabel(entry);
		const where = bridgeReceiptMeta(entry);
		return (
			<View
				className={cx(
					"flex-row items-start py-3",
					TRACE_ROW_OUTER_CLASS,
					TRACE_COLUMN_GAP_CLASS,
				)}
				testID={testID}
			>
				<Text className={cx(TRACE_GLYPH_BOX_CLASS, "text-accent")} aria-hidden>
					↔
				</Text>
				<View className="min-w-0 flex-1">
					<Text className="text-meta text-ink-dim">
						{where ? `${sender} · ${where}` : sender}
					</Text>
					<BridgeCardBodyRegion
						entryId={entry.id}
						load={loadBridgeBody}
						testID={bridgeCardBodyId(testID)}
					/>
				</View>
				{anchors}
			</View>
		);
	}

	if (kind === "tool") {
		/* Standalone non-error `ask` tool calls render via the calm glyph-free
		 *  disclosure matching `<TurnBar>`, expanding directly to tool details;
		 *  when no details exist yet, render a non-interactive dimmed text line
		 *  with no chevron so tapping never opens an empty well (MAJOR-3 / D4).
		 *  Inside an expanded group (`insideGroup`) or when failed/error-bearing,
		 *  they keep the technical `<ToolRow>` rail unchanged. */
		if (
			!insideGroup &&
			imageGen === null &&
			!shouldRenderPlacesCard(entry) &&
			isCalmAskTool(entry)
		) {
			const askSummary = toolRowSummary(entry);
			const calmLabel = askSummary
				? `${t("relay.transcript.label.ask")} · ${askSummary}`
				: t("relay.transcript.label.ask");
			const blocks = toolDetailBlocks(entry);
			const showIntent =
				entry.intent.trim().length > 0 && entry.intent.trim() !== askSummary;
			const hasArgs = blocks.showArgs && blocks.args.length > 0;
			const hasDiff = blocks.diff.length > 0;
			const hasOutput = blocks.output.length > 0;
			const hasImages = entry.images.length > 0 && loadImage !== undefined;
			const hasDetails =
				showIntent || hasArgs || hasDiff || hasOutput || hasImages;
			if (!hasDetails) {
				return (
					<View testID={testID}>
						<View
							className={cx(
								"w-full justify-center px-4",
								isRtl ? "py-1" : "py-2",
							)}
							style={{ minHeight: TOUCH_FLOOR }}
						>
							<Text
								numberOfLines={1}
								ellipsizeMode="tail"
								className={cx(
									"min-w-0 text-trace text-ink-muted",
									isRtl && "py-2",
								)}
								{...composedDir}
							>
								{calmLabel}
							</Text>
						</View>
						{anchors}
					</View>
				);
			}
			const argsText = hasArgs ? blocks.args.join("\n") : "";
			const diffText = hasDiff ? blocks.diff.join("\n") : "";
			const outputText = hasOutput ? blocks.output.join("\n") : "";
			return (
				<View testID={testID}>
					<CalmReceiptDisclosure
						testID={toolRowToggleId(entry.id)}
						label={calmLabel}
						{...fold}
					>
						{showIntent ? (
							<Text className="text-body-sm text-ink-muted">
								{entry.intent}
							</Text>
						) : null}
						{hasArgs ? (
							<View className="max-h-48 overflow-hidden rounded-sm bg-sunken p-2">
								<ScrollView>
									<SelectableMessage
										text={argsText}
										textClassName={CALM_ASK_MONO_CLASS}
									>
										<SelectableLeafText className={CALM_ASK_MONO_CLASS}>
											{argsText}
										</SelectableLeafText>
									</SelectableMessage>
								</ScrollView>
							</View>
						) : null}
						{hasDiff ? (
							<View className="max-h-64 overflow-hidden rounded-sm bg-sunken p-2">
								<ScrollView>
									<SelectableMessage
										text={diffText}
										textClassName={CALM_ASK_MONO_CLASS}
									>
										<SelectableLeafText className={CALM_ASK_MONO_CLASS}>
											{diffText}
										</SelectableLeafText>
									</SelectableMessage>
								</ScrollView>
							</View>
						) : null}
						{hasOutput ? (
							<View className="max-h-48 overflow-hidden rounded-sm bg-sunken p-2">
								<ScrollView>
									<SelectableMessage
										text={outputText}
										textClassName={CALM_ASK_MONO_CLASS}
									>
										<SelectableLeafText className={CALM_ASK_MONO_CLASS}>
											{outputText}
										</SelectableLeafText>
									</SelectableMessage>
								</ScrollView>
							</View>
						) : null}
						{hasImages ? (
							<View className="flex-row flex-wrap gap-2 pt-2">
								{entry.images.map((image) => (
									<TranscriptImage
										key={image.index}
										entryId={entry.id}
										index={image.index}
										mimeType={image.mime_type}
										group={entry.images}
										load={loadImage}
										testID={transcriptImageId(entry.id, image.index)}
									/>
								))}
							</View>
						) : null}
					</CalmReceiptDisclosure>
					{anchors}
				</View>
			);
		}
		return (
			<View className="px-4">
				{shouldRenderPlacesCard(entry) ? (
					<PlacesCard
						entry={entry}
						sessionId={sessionId}
						loadImage={loadImage}
						loadEntryDetails={loadEntryDetails}
						testID={testID}
					/>
				) : imageGen !== null ? (
					<>
						<ImageGenCard
							view={imageGen}
							entryId={entry.id}
							loadImage={loadImage}
							onCancelTurn={onCancelTurn}
							onOpenVideo={onOpenVideo}
							testID={testID}
						/>
						{reportable && imageGen.phase === "done" && (
							<ReportResponse key={testID} rowId={testID} text="" />
						)}
					</>
				) : (
					<>
						<ToolRow
							entry={entry}
							testID={testID}
							loadEntryDetails={loadEntryDetails}
							{...(onToggleOpen !== undefined
								? {
										// Pass-through, not `=== true`: `undefined` is "untouched",
										// which lets a bang-mode (`user_run`) row open itself (R1-1).
										...(open !== undefined ? { open } : {}),
										onToggleOpen: (next: boolean) => onToggleOpen(rowKey, next),
									}
								: {})}
						/>
						{entry.images.length > 0 && loadImage ? (
							<View className="flex-row flex-wrap gap-2 ps-6 pt-2">
								{entry.images.map((image) => (
									<TranscriptImage
										key={image.index}
										entryId={entry.id}
										index={image.index}
										mimeType={image.mime_type}
										group={entry.images}
										load={loadImage}
										testID={transcriptImageId(entry.id, image.index)}
									/>
								))}
							</View>
						) : null}
					</>
				)}
				{anchors}
			</View>
		);
	}

	if (kind === "ask") {
		return (
			<View
				className={cx("px-4", entry.kind === "ask_timeout" && "py-1")}
				testID={testID}
			>
				{/* The card carries the kind's own id (`ask-response-card` /
				 *  `ask-timeout-card`) UNDER the row's standard anchor, because the
				 *  transcript row keeps one addressable name per row while the audit
				 *  cells need the state — the same split the streaming anchor uses. */}
				<AskResponseRow
					entry={entry}
					testID={
						entry.kind === "ask_timeout"
							? SURFACE.askTimeoutCard
							: SURFACE.askResponseCard
					}
					{...fold}
				/>
				{anchors}
			</View>
		);
	}

	if (kind === "assistant" && isBlankAssistantEntry(entry)) {
		/* A tool-only model message's live row (`isBlankAssistantEntry`,
		 *  `trace-rail.ts`): zero size, so it no longer opens a 24 pt hole between
		 *  two tool rows, but still present for its testID and anchors. */
		return <View testID={testID}>{anchors}</View>;
	}

	if (kind === "assistant") {
		/* NEVER COLLAPSIBLE (design item 9). The answer is the page, not an event:
		 *  folding it would hide the thing the reader came for, which is worse than
		 *  the bug the fold exists to fix. Same rule as an `ask` below. */
		return (
			<View className="px-4 py-1" testID={testID}>
				<AssistantMarkdown
					messageId={
						entry.final && entry.text_complete !== false ? entry.id : undefined
					}
					text={entry.text}
					assistantParts={entry[LIVE_INLINE_UI]}
					streaming={streaming}
					imageContext={imageContext}
					imageGridContext={imageGridContext}
				/>
				{/* An answer can carry inline images (a pasted chart, a returned
				 *  screenshot) exactly as a prompt can; without this strip they were
				 *  on the wire and nowhere on screen. Same strip as the user row's,
				 *  minus the bubble ground. */}
				{entry.images.length > 0 && loadImage ? (
					<View className="flex-row flex-wrap gap-2 pt-2">
						{entry.images.map((image) => (
							<TranscriptImage
								key={image.index}
								entryId={entry.id}
								index={image.index}
								mimeType={image.mime_type}
								group={entry.images}
								load={loadImage}
								testID={transcriptImageId(entry.id, image.index)}
							/>
						))}
					</View>
				) : null}
				{reportable && !streaming && (
					<ReportResponse key={testID} rowId={testID} text={entry.text} />
				)}
				{anchors}
			</View>
		);
	}

	if (kind === "user" || kind === "steer") {
		const isSteer = kind === "steer";
		/* A condensed turn's image strip waits for its bar to open, so a
		 *  screenshot cannot undo the condensing the turn's bar stands for. The
		 *  TEXT no longer clamps to one line there: that `numberOfLines={1}`
		 *  left the operator unable to read what he had asked (iOS build 836).
		 *  Every prompt, condensed or live, takes the desktop's eight-line clamp
		 *  with `Show more` instead (`UserMessageClamp`). A steer takes the same
		 *  bubble, so it takes the same clamp too: the only reason it stayed
		 *  unclamped was that it had no bubble fill for the fade to match. */
		const holdImages = condensed && !isSteer;
		// `body-read` 14 / 1.55: the relay's own `--text-body` step and its
		// reading leading (design item 11, round 1 type parity). It was `body`
		// 16, one step above the reference.
		const userTextClass = "text-body-read text-ink";
		const { body, quotes } = splitReplyContext(entry.text);
		/* The reader's own prompt is as copyable as the answer: long-press
		 *  selects on iOS, native `selectable` on Android (#233). It sits INSIDE
		 *  the Show-more clamp (#235), which wraps this element untouched — the
		 *  clamp clips a full-height view rather than setting `numberOfLines`,
		 *  so a selection can always reach the whole prompt. With the old
		 *  one-line preview gone there is no unreadable state left to disable
		 *  the mode for, so it is always on (integration of #233 with #235). */
		/* A render function: the clamp hands it `expand`, so a long-press on a
		 *  closed clamp opens it before the iOS selection view appears — that
		 *  view grows to the full text, and clipped at eight lines its end
		 *  handle was out of reach (PR #237 review, R1-m1; steers too, #240). */
		const text = (expand: () => void) => (
			<SelectableMessage
				text={body}
				textClassName={userTextClass}
				onEnter={expand}
			>
				<SelectableLeafText className={userTextClass}>
					{body}
				</SelectableLeafText>
			</SelectableMessage>
		);
		/* NEVER COLLAPSIBLE, AT ANY LENGTH (review round 1, R1-2 / U1 / D2). The
		 *  reader's own prompt is the turn's landmark: the relay and the desktop
		 *  both keep it open, and folding it hid what was asked while the answer
		 *  stayed in full. The operator's complaint was OTHER participants'
		 *  messages eating the screen; only an outbound send TO a recipient (a hub
		 *  or peer receipt, below) folds. A steer is the same reader's voice. */
		return (
			<View className="items-end px-4 py-1" testID={testID}>
				{entry.kind === "user" && entry.fork_point === true ? (
					<ForkPoint />
				) : null}
				<UserBox>
					{(bubble) => (
						<>
							{quotes.length > 0 ? (
								<ReplyContext
									quotes={quotes}
									hasBody={body.length > 0}
									open={replyQuoteOpen}
									onToggle={
										onToggleReplyQuote &&
										((offset, next) => onToggleReplyQuote(rowKey, offset, next))
									}
								/>
							) : null}
							{body.length === 0 ? null : (
								<UserMessageClamp
									anchorRef={bubble}
									// The list's row-open map, as the folds use: survives
									// windowing, and a find landing on this row opens it.
									expanded={fold.open}
									onToggle={fold.onToggle}
									testID={userMessageMoreId(testID)}
								>
									{text}
								</UserMessageClamp>
							)}
							{!holdImages && entry.images.length > 0 && loadImage ? (
								<View className="flex-row flex-wrap gap-1.5 pt-1.5">
									{entry.images.map((image) => (
										<TranscriptImage
											key={image.index}
											entryId={entry.id}
											index={image.index}
											mimeType={image.mime_type}
											group={entry.images}
											load={loadImage}
											onBubble
											testID={transcriptImageId(entry.id, image.index)}
										/>
									))}
								</View>
							) : null}
						</>
					)}
				</UserBox>
				{anchors}
			</View>
		);
	}

	// Reasoning is a first-class producer row, not an unknown participant
	// named "entry". Preserve the text behind the same disclosure as traces;
	// it must not compete with the pinned line's in-progress animation.
	if (kind === "reasoning") {
		return (
			<View className="px-4" testID={testID}>
				<CollapsedRow
					glyph="◇"
					glyphClass="text-ink-dim"
					label={t("mobile.session.reasoning_disclosure")}
					// Even the preview is reasoning content: none is painted or
					// announced until the reader explicitly opens this trace.
					summary=""
					accessibilityLabel={t("mobile.session.reasoning_disclosure")}
					{...fold}
				>
					{/* A sunken well, not bare body text: opened reasoning is the
					 *  model's scratch, and on the page's own ground it read as part of
					 *  the answer beneath it. Muted small type for the same reason. */}
					<View className="rounded-sm bg-sunken px-3 py-2">
						<Text className="text-body-sm text-ink-muted">{entry.text}</Text>
					</View>
				</CollapsedRow>
				{anchors}
			</View>
		);
	}

	if (kind === "notice" || kind === "compaction") {
		const failedJob = isFailedJobResultNotice(entry);
		const severity = failedJob ? "error" : (entry.details.severity ?? "info");
		const glyph =
			kind === "compaction" ? "≡" : severity === "error" ? "✗" : "•";
		const ink = SEVERITY_CLASS[severity] ?? "text-info";
		const woken = entry.details.notice_kind === "wake";
		/* A Team Bridge receipt is a message FROM someone, not a status line: it
		 *  leads with the sender (receiver-projected display name, sanitized in
		 *  `bridgeReceiptLabel`) and the channel/DM + attachment facts, on the
		 *  same rail as a peer message, rather than a bare `•` notice. */
		if (isBridgeReceipt(entry)) {
			const where = bridgeReceiptMeta(entry);
			if (!insideGroup) {
				const bridgeSender = bridgeSenderName(entry);
				const calmLabel = bridgeSender
					? t("relay.transcript.tool_group.message_from", {
							name: bridgeSender,
						})
					: t("relay.transcript.label.peer");
				return (
					<View testID={testID}>
						<CalmReceiptDisclosure label={calmLabel} {...fold}>
							{where ? (
								<Text className="text-meta text-ink-dim" {...composedDir}>
									{where}
								</Text>
							) : null}
							{entry.text ? (
								<Text className="text-body-read text-ink">{entry.text}</Text>
							) : null}
							{entry.images.length > 0 && loadImage ? (
								<View className="flex-row flex-wrap gap-2 pt-2">
									{entry.images.map((image) => (
										<TranscriptImage
											key={image.index}
											entryId={entry.id}
											index={image.index}
											mimeType={image.mime_type}
											group={entry.images}
											testID={transcriptImageId(entry.id, image.index)}
											load={loadImage}
										/>
									))}
								</View>
							) : null}
						</CalmReceiptDisclosure>
						{anchors}
					</View>
				);
			}
			const sender = bridgeReceiptLabel(entry);
			const summary = firstLine(entry.text);
			if (shouldFold(entry.text)) {
				return (
					<View className={TRACE_ROW_OUTER_CLASS} testID={testID}>
						<CollapsedRow
							glyph="↔"
							glyphClass="text-accent"
							label={sender}
							labelClass="text-ink-dim"
							summary={summary}
							meta={where}
							accessibilityLabel={[`${sender}: ${summary}`, where]
								.filter(Boolean)
								.join(", ")}
							{...fold}
						>
							<Text className="text-body-sm text-ink">{entry.text}</Text>
						</CollapsedRow>
						{anchors}
					</View>
				);
			}
			return (
				<View
					className={cx(
						"flex-row items-start py-3",
						TRACE_ROW_OUTER_CLASS,
						TRACE_COLUMN_GAP_CLASS,
					)}
					testID={testID}
				>
					<Text
						className={cx(TRACE_GLYPH_BOX_CLASS, "text-accent")}
						aria-hidden
					>
						↔
					</Text>
					{/* Caption line, then the body on its own line — both on the 40 pt
					 *  text rail (D2). Running the 12 pt caption into the 14 pt body
					 *  started the body mid-line (x = 254 at 390 pt) and wrapped it
					 *  back to 40; the folded Hub receipt beside it reads label-then-
					 *  words on the same rail, so the two coordination rows match. */}
					<View className="min-w-0 flex-1">
						<Text className="text-meta text-ink-dim">
							{where ? `${sender} · ${where}` : sender}
						</Text>
						{entry.text ? (
							<Text className="text-body-sm text-ink">{entry.text}</Text>
						) : null}
					</View>
					{anchors}
				</View>
			);
		}
		/* Standalone non-error, non-warning wake notices use the same calm
		 *  disclosure as standalone peer/hub/job receipts (or a non-interactive
		 *  dimmed text line when no body/images exist so tapping never opens an
		 *  empty hairline well; MAJOR-3 / D4). Inside an expanded group
		 *  (`insideGroup`) they fall through to the technical rail below. */
		if (!insideGroup && isCalmWakeNotice(entry)) {
			const wakeLabel = t("relay.transcript.label.wake");
			const hasWakeBody =
				entry.text.trim().length > 0 ||
				(entry.images.length > 0 && loadImage !== undefined);
			if (!hasWakeBody) {
				return (
					<View testID={testID}>
						<View
							className={cx(
								"w-full justify-center px-4",
								isRtl ? "py-1" : "py-2",
							)}
							style={{ minHeight: TOUCH_FLOOR }}
						>
							<Text
								numberOfLines={1}
								ellipsizeMode="tail"
								className={cx(
									"min-w-0 text-trace text-ink-muted",
									isRtl && "py-2",
								)}
								{...composedDir}
							>
								{wakeLabel}
							</Text>
						</View>
						{anchors}
					</View>
				);
			}
			return (
				<View testID={testID}>
					<CalmReceiptDisclosure label={wakeLabel} {...fold}>
						{entry.text.trim().length > 0 ? (
							<Text className="text-body-read text-ink">{entry.text}</Text>
						) : null}
						{entry.images.length > 0 && loadImage ? (
							<View className="flex-row flex-wrap gap-2 pt-2">
								{entry.images.map((image) => (
									<TranscriptImage
										key={image.index}
										entryId={entry.id}
										index={image.index}
										mimeType={image.mime_type}
										group={entry.images}
										testID={transcriptImageId(entry.id, image.index)}
										load={loadImage}
									/>
								))}
							</View>
						) : null}
					</CalmReceiptDisclosure>
					{anchors}
				</View>
			);
		}
		/* Standalone job receipts use the peer/hub chevron. A held completion
		 * remains visibly held without forcing its whole report onto the rail. */
		if (!insideGroup && isCalmJobResultNotice(entry)) {
			const jobName = jobResultLabel(entry);
			const jobLabel = jobName
				? t("relay.transcript.tool_group.message_from", { name: jobName })
				: t("relay.transcript.label.job");
			const outcomeLabel = failedJob
				? t("mobile.session.job_receipt.failed", { label: jobLabel })
				: jobLabel;
			const calmLabel = isHeldJobResultNotice(entry)
				? t("mobile.session.job_receipt.held", { label: outcomeLabel })
				: outcomeLabel;
			return (
				<View testID={testID}>
					<CalmReceiptDisclosure label={calmLabel} {...fold}>
						{entry.text ? (
							<Text className="text-body-read text-ink">{entry.text}</Text>
						) : null}
						{entry.images.length > 0 && loadImage ? (
							<View className="flex-row flex-wrap gap-2 pt-2">
								{entry.images.map((image) => (
									<TranscriptImage
										key={image.index}
										entryId={entry.id}
										index={image.index}
										mimeType={image.mime_type}
										group={entry.images}
										testID={transcriptImageId(entry.id, image.index)}
										load={loadImage}
									/>
								))}
							</View>
						) : null}
					</CalmReceiptDisclosure>
					{anchors}
				</View>
			);
		}
		/* A LONG NOTICE FOLDS; AN ERROR NEVER DOES (review round 1, R1-2: the relay
		 *  and the desktop both leave an error open — it is the fact the reader
		 *  most needs, and a fold would cost exactly that). A folded wake notice
		 *  keeps its cause on the bar (`woken` as meta, round 1 m5 / Q6), because
		 *  the summary line is ellipsised and a cause at its end would be the
		 *  first thing lost. */
		if (
			severity !== "error" &&
			!jobResultStaysOpen(entry) &&
			shouldFold(entry.text)
		) {
			const summary = firstLine(entry.text);
			return (
				/* No `py-1`: the fold's touch-floor box is already the line's
				 *  vertical space, and adding the notice row's padding on top
				 *  spread a run of folded lines wider than the notices beside
				 *  them (design round 3, D4). */
				<View className="px-4" testID={testID}>
					<CollapsedRow
						glyph={glyph}
						glyphClass={ink}
						summary={summary}
						meta={woken ? "woken" : undefined}
						accessibilityLabel={woken ? `${summary}, woken` : summary}
						{...fold}
					>
						<Text className="text-body-sm text-ink">{entry.text}</Text>
					</CollapsedRow>
					{anchors}
				</View>
			);
		}
		return (
			/* `py-3` puts a one-line notice (20 pt line + 24 pt) on the 44 pt
			 *  trace rhythm the folded rows and tool rows keep, so a run of short
			 *  notices beside folded ones no longer alternates 28 pt and 44 pt. */
			<View
				className={cx(
					"flex-row items-start py-3",
					TRACE_ROW_OUTER_CLASS,
					TRACE_COLUMN_GAP_CLASS,
				)}
				testID={testID}
			>
				{/* A FIXED 16 pt mono box: the glyph-column recipe the tool row
				 *  and the folded row already use (`w-4 … font-mono text-mono-sm`)
				 *  and the relay's own notice recipe (visual audit D9). Sized to
				 *  its own advance in the proportional face, `•`, `✗` and `≡`
				 *  each started the notice's text on a different x (31 pt
				 *  measured), so a run of notices had no text edge. With the box,
				 *  this row is `px-4` + 16 + `gap-2` — glyph at 16, text at 40 —
				 *  which is exactly `CollapsedRow`'s rail, so an open notice and
				 *  a folded one beside it now share both columns. LEFT-aligned
				 *  for the reason the tool glyph is: the glyph is the rail. */}
				<Text className={cx(TRACE_GLYPH_BOX_CLASS, ink)} aria-hidden>
					{glyph}
				</Text>
				<Text className="min-w-0 flex-1 text-body-sm text-ink">
					{entry.text}
					{/* A wake notice is the one notice whose CAUSE the reader must see: it
					    explains why a session they thought was idle is answering. */}
					{woken ? <Text className="text-ink-muted"> · woken</Text> : null}
				</Text>
				{anchors}
			</View>
		);
	}

	/* A message from another participant — the parent, a child, a peer session.
	 * A glyph and a label attribute it at a glance; no edge rule and no card
	 * inside the column (visual audit D9). */
	// Forward-compatible events keep their actual wire type instead of the
	// meaningless "entry" caption; unknown data must stay visible and attributable.
	const label = kind === "generic" ? entry.kind : (BLOCK_LABEL[kind] ?? kind);
	const sender = entry.details.sender;
	const hub = isHubReceipt(entry);
	const who =
		kind === "peer" ? peerLabel(sender) : hub ? hubLabel(entry) : label;
	const body =
		hub && typeof entry.details.body === "string"
			? entry.details.body
			: entry.text;
	/* The operator's own row carries `steer: true` on the wire (every
	 * `child_input` is a steer to the child), but "You · Steered" describes the
	 * mechanism, not the message: the contract gives the human's words a label
	 * only (§3.2; agent review round 1, M2). Agent-to-agent receipts keep theirs. */
	const intent =
		hub && !isOperatorReceipt(entry)
			? [
					entry.details.expects_reply === true ? "Reply requested" : "",
					entry.details.steer === true ? "Steered" : "",
				].filter(Boolean)
			: [];
	/* Already-provided refs retain the message's own ID/index. No producer
	 *  upload support or synthetic media endpoint is implied. */
	const images =
		(kind === "parent" || kind === "subagent" || kind === "peer") &&
		entry.images.length > 0 &&
		loadImage ? (
			<View className="flex-row flex-wrap gap-2 pt-2">
				{entry.images.map((image) => (
					<TranscriptImage
						key={image.index}
						entryId={entry.id}
						index={image.index}
						mimeType={image.mime_type}
						group={entry.images}
						testID={transcriptImageId(entry.id, image.index)}
						load={loadImage}
					/>
				))}
			</View>
		) : null;
	/* A MESSAGE FROM ANOTHER PARTICIPANT FOLDS TO ONE EXPANDABLE LINE (design
	 *  item 9 — and the operator's own report: "some things like peer messages
	 *  are not properly condensed into an expandable line… make sure that these
	 *  are properly collapsed").
	 *
	 *  This is where the two references disagree and the design pass settles it:
	 *  the relay leaves a peer body OPEN, the desktop collapses it unless detail
	 *  is asked for. Long bodies follow the DESKTOP (`shouldFold`: more than one
	 *  non-empty line, or more than 80 characters), because the operator's
	 *  complaint is precisely that a peer message ate the screen. A body under
	 *  that budget keeps today's treatment and grows no chevron — a fold that
	 *  hides nothing is chrome that lies about there being more. */
	/* The two lines the unfolded row carries beside its body, built once so a
	 *  fold can never drop one (review round 1, R1-3): the agent route — a
	 *  supplied job ID owns it; a sender session ID is not that coordinate and
	 *  must never stand in for one — and a hub receipt's direction / Job line. */
	/*  A real button (round 2, D10 / U12): a bare `Text onPress` announced as
	 *  text, said only "open", and was a ~17 pt target beside the fold's own
	 *  48 pt one. It is named for the agent it opens (`hubLabel`: the label,
	 *  else the job ID — the identity the row already uses) and carries a
	 *  TOUCH_FLOOR box of REAL geometry, not `hitSlop`: react-native-web drops
	 *  Pressable hitSlop (`ask-bar.tsx`), and a slop reaching into the fold's
	 *  pressable would steal the fold's taps. On the folded bar the box is a
	 *  sibling of the fold's pressable, so the two targets never overlap.
	 *
	 *  The floor applies to the FOLDED bar only (`floored`), whose 48 pt
	 *  height already holds it. The unfolded row's header is a one-line meta
	 *  strip; flooring the control there would grow that strip to 48 pt, an
	 *  unreviewed layout change outside round 2's scope (D10 / U12 name the
	 *  folded row). It still gets the button role and the agent's name. */
	const openAgentControl = (floored: boolean) =>
		onOpenAgent && kind === "subagent" && entry.details.job_id ? (
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={t("mobile.session.subagent_open", {
					agent: hubLabel(entry),
				})}
				onPress={() => onOpenAgent(entry.details.job_id ?? "")}
				className={cx(
					"rounded-sm active:bg-row-hover web:hover:bg-row-hover web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent",
					floored && "items-center justify-center px-2",
				)}
				style={
					floored
						? { minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }
						: undefined
				}
			>
				<Text className="text-meta text-accent">
					{t("mobile.session.subagent_open_short")}
				</Text>
			</Pressable>
		) : null;
	/* The route line names the job only. The raw `to_child` / `to_parent`
	 *  direction is a wire token: printed above 14 pt prose it read as the
	 *  message's first words. The direction is already in the glyph and the
	 *  `Hub · From …` label. */
	const route =
		hub && entry.details.job_id && entry.details.label ? (
			<Text className="text-meta text-ink-muted" {...composedDir}>
				{`Job ${entry.details.job_id}`}
			</Text>
		) : null;
	/* Standalone peer messages and non-operator hub receipts render as calm
	 *  glyph-free disclosures matching `<TurnBar>` (`Message from <name> >`),
	 *  never leading with monospace glyphs or body snippets. Operator receipts
	 *  (`isOperatorReceipt`) and unstamped child launch prompts stay untouched;
	 *  rows expanded inside a group (`insideGroup`) keep the technical rail. */
	if (!insideGroup && kind === "peer") {
		// When `loadBridgeBody` is absent (remote sessions or older relays), live
		// Team Bridge echoes fall here: resolve sender and room/DM metadata via
		// the bridge helpers so they match `isBridgeReceipt` and `singleReceiptSenderOf`.
		const liveBridge = isLiveBridgeEcho(entry);
		const peerWho = liveBridge
			? bridgeSenderName(entry)
			: peerSenderName(sender);
		const peerMeta = liveBridge
			? bridgeReceiptMeta(entry)
			: peerSenderMeta(sender, peerWho);
		const calmLabel = peerWho
			? t("relay.transcript.tool_group.message_from", { name: peerWho })
			: t("relay.transcript.label.peer");
		return (
			<View testID={testID}>
				<CalmReceiptDisclosure label={calmLabel} {...fold}>
					{peerMeta ? (
						<Text className="text-meta text-ink-dim" {...composedDir}>
							{peerMeta}
						</Text>
					) : null}
					{body ? (
						<Text className="text-body-read text-ink">{body}</Text>
					) : null}
					{images}
				</CalmReceiptDisclosure>
				{anchors}
			</View>
		);
	}
	if (!insideGroup && hub && !isOperatorReceipt(entry)) {
		const intentLine = intent.join(" · ");
		const openControl = openAgentControl(true);
		const hasTextMeta = route !== null || intentLine.length > 0;
		return (
			<View testID={testID}>
				<CalmReceiptDisclosure
					label={t("relay.transcript.tool_group.message_from", { name: who })}
					{...fold}
				>
					{hasTextMeta ? (
						<View className="flex-row items-center justify-between gap-2">
							<View className="min-w-0 flex-1 gap-1">
								{route}
								{intentLine.length > 0 ? (
									<Text className="text-meta text-ink-dim" {...composedDir}>
										{intentLine}
									</Text>
								) : null}
							</View>
							{openControl}
						</View>
					) : null}
					{body ? (
						<Text className="text-body-read text-ink">{body}</Text>
					) : null}
					{images}
					{!hasTextMeta && openControl !== null ? (
						<View className="items-start">{openControl}</View>
					) : null}
				</CalmReceiptDisclosure>
				{anchors}
			</View>
		);
	}
	/* EVERY HUB RECEIPT FOLDS, AT ANY LENGTH. A hub message is delegation
	 *  traffic — a brief to a child, a report back — and it sits between the
	 *  reader's prompt and the answer they are waiting for; a short one left
	 *  open still interleaved an attribution strip and a prose block into the
	 *  trace. One line (`Hub · From <label>` + its first line) on the trace rail
	 *  is the relay's receipt treatment; the body is one tap away. */
	if (hub || shouldFold(body)) {
		const summary = firstLine(body);
		/* Named by kind and sender and the summary, not the whole body (UX round
		 *  1, U7): a screen reader reading every paragraph of a folded row gets
		 *  nothing from the fold. The body is read from the expanded children. */
		const named = hub
			? `Hub, from ${who}`
			: who === label
				? label
				: `${label} ${who}`;
		const spoken = [`${named}: ${summary}`, ...intent].join(", ");
		return (
			/* No `py-1`: the fold's touch-floor box is the line's vertical space
			 *  (design round 3, D4 — see the folded notice above). */
			<View className={TRACE_ROW_OUTER_CLASS} testID={testID}>
				<CollapsedRow
					glyph={kind === "peer" ? "↔" : "↳"}
					glyphClass={kind === "subagent" ? "text-ink-dim" : "text-accent"}
					label={hub ? `Hub · From ${who}` : who}
					summary={summary}
					meta={intent.join(" · ")}
					accessibilityLabel={spoken}
					action={openAgentControl(true)}
					{...fold}
				>
					{route}
					<Text className="text-body-read text-ink">{body}</Text>
					{images}
				</CollapsedRow>
				{anchors}
			</View>
		);
	}
	return (
		/* NO START RULE (visual audit D9). The block carried a 2 px accent edge
		 *  (`border-s-2 ps-2`), which put its label at x 26 — a fifth left edge
		 *  on a screen that already had the glyph rail and the text rail — and
		 *  repeated the green rule the reader's own bubble has just lost (D3).
		 *  Attribution is the glyph and the label, as in the folded form above;
		 *  the glyph sits in the same fixed 16 pt mono box and `gap-2` as every
		 *  other row, so `↔` / `↳` stand on the glyph rail (x 16) and the sender
		 *  on the text rail (x 40), and the body starts on the page's own edge
		 *  like the answer it sits between. */
		<View className={cx(TRACE_ROW_OUTER_CLASS, "py-1")} testID={testID}>
			<View className={cx("flex-row items-center", TRACE_COLUMN_GAP_CLASS)}>
				<Text
					className={cx(
						TRACE_GLYPH_BOX_CLASS,
						// The folded bar's inks, so a message does not change colour
						// when it grows past the fold threshold.
						kind === "subagent" ? "text-ink-dim" : "text-accent",
					)}
					aria-hidden
				>
					{kind === "peer" ? "↔" : "↳"}
				</Text>
				<Text
					className="min-w-0 shrink text-meta text-ink-dim"
					numberOfLines={1}
				>
					{who}
					{intent.length ? ` · ${intent.join(" · ")}` : ""}
				</Text>
				{openAgentControl(false)}
			</View>
			{route}
			<Text className="text-body-read text-ink">{body}</Text>
			{images}
			{anchors}
		</View>
	);
};

/** File-only wrapping leaves every historical row without file refs on its
 * existing layout. Sparse indices are preserved by the file component. */
const TranscriptRowImpl = (props: TranscriptRowProps) => {
	const row = <TranscriptRowBody {...props} />;
	const body = props.todo ? (
		<>
			{row}
			{props.todo}
		</>
	) : (
		row
	);
	return props.entry.files?.length && props.loadFile ? (
		<View>
			{body}
			<TranscriptFiles
				entryId={props.entry.id}
				files={props.entry.files}
				load={props.loadFile}
			/>
		</View>
	) : (
		body
	);
};

/** Memoised at the module boundary: see the header's note — identity is this
 *  row's only bail-out inside React Native's cell renderer. */
export const TranscriptRow = memo(TranscriptRowImpl);
TranscriptRow.displayName = "TranscriptRow";
