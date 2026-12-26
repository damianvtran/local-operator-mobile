import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type LayoutChangeEvent,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Capabilities, SubagentDetail } from "@/contracts";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import { agentRoleLabel } from "@/features/session/agent-role-label";
import { composerChipLabels } from "@/features/session/chip-labels";
import { Composer } from "@/features/session/components/composer";
import { SessionRunSettingsSheet } from "@/features/session/components/model-sheet";
import { PendingEchoRows } from "@/features/session/components/pending-echo-row";
import { SegmentedTextRow } from "@/features/session/components/segmented-text-row";
import { TodosPanel } from "@/features/session/components/todos-panel";
import { TranscriptList } from "@/features/session/components/transcript-list";
import { UserMessageClamp } from "@/features/session/components/user-message-clamp";
import { sessionRunSettings } from "@/features/session/composer-controls";
import { useKeyboardFrame } from "@/features/session/keyboard-frame";
import { outbox } from "@/features/session/outbox";
import { usePendingEchoes } from "@/features/session/pending-echo";
import { projectTodos } from "@/features/session/projection";
import {
	childComposerPlaceholder,
	childRefreshKey,
	childResumeHint,
	subagentMessagingEnabled,
} from "@/features/session/subagent-composer";
import {
	subagentPromptLayout,
	subagentRegionLayout,
	subagentRegionRoom,
} from "@/features/session/subagent-prompt";
import { subagentBadge } from "@/features/session/subagent-status";
import { paneMetadataRuns } from "@/features/session/summary-segments";
import { useComposer } from "@/features/session/use-composer";
import type { SessionRuntime } from "@/features/session/use-session";
import { useSubagentRuntime } from "@/features/session/use-subagent-runtime";
import {
	type SubagentTranscriptSource,
	useSubagentTranscript,
} from "@/features/session/use-subagent-transcript";
import { t } from "@/i18n";
import { elapsedLabel } from "@/lib/format";
import { composerSlot } from "@/relay/retry-envelope";
import { CONTROL, EMPTY, SURFACE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Badge, Button, EmptyState, Skeleton } from "@/ui/components";
import { TOUCH_FLOOR } from "@/ui/layout";
import {
	COMPACT_COMPOSER_SHARE,
	type ComposerBox,
	heldComposerLimit,
	sameComposerBox,
} from "@/ui/size-class";
import { useTextScale } from "@/ui/text-scale-provider";

/**
 * A subagent's view with its own composer (`docs/ux/flows.md` F-7;
 * `docs/SUBAGENT_COMPOSER.md` §6). ONE component for two hosts: the pushed route
 * (`app/(app)/session/[id]/agent/[jobId].tsx`, a phone) and the tablet split's
 * detail pane (`app/(app)/session/[id].tsx` on `layout.split`), so the child
 * reads and messages the same way wherever it is shown.
 *
 * **The detail is FETCHED, not read off the roster.** The aggregate projection
 * strips every child's `prompt`, `result_text`, `transcript` and `todos` — they
 * are always empty there — so a screen that rendered the roster's row would draw
 * a plausible, empty child. `GET /api/sessions/{id}/agents/{job}` is what carries
 * them, and the assertion in the drill-down flow is on content only that route has.
 *
 * **The transcript is FETCHED too, and drawn by the main view's list.** A current
 * Core never inlines a child's rows on the detail (Core `mobile/projection.py`:
 * "transcript is intentionally left empty here"); they come from the
 * lineage-checked `GET …/agents/{job}/history`, paged and kept fresh by
 * `useSubagentTranscript` with the main view's own `HistoryWindow`, and drawn by
 * the same `TranscriptList` with the same paging props — so rows, grouping,
 * collapsing, markdown and tool traces are the conversation's, not a copy.
 * Drawing only `detail.transcript` left a 24-minute running child saying it had
 * "no transcript rows of its own" (TestFlight report).
 *
 * **The composer is the SESSION's `Composer`, under the child's slot.** Same
 * component, same mic (`/api/transcribe` is session-agnostic), same attach and
 * paste paths, same model/effort sheet; what differs is the hook's target
 * (`useComposer({child})`): every store keys on `${sessionId}#${jobId}`, a send is
 * `child_input` on the parent's route, Stop is `child_pause`, the sheet is
 * `child_set_model`. Without `capabilities.features.subagent_messaging` the page
 * is the read-only one it always was, with the unsupported sentence where the
 * composer would be — never a composer whose every send answers `unknown op`.
 *
 * **Resume re-keys.** A send to a settled child relaunches it under a NEW job id
 * (§3.5): `onReKey` hands the id up and the host remounts this pane on it, so
 * the page, the draft slot and the SSE watch all follow the live child.
 */
/** The busy-delivery chord a child send carries (`child_input.delivery`,
 *  §3.1). The phone's composer has no steer/queue chord — its primary is Steer
 *  whenever the target is mid-turn, which a live child always is — so the chord
 *  is the parent composer's own default. A queue control is a separate slice. */
const CHILD_DELIVERY = "steer" as const;

export const SubagentPane = ({
	sessionId,
	jobId,
	runtime,
	capabilities,
	compact = false,
	onOpenAgent,
	onReKey,
	onDetail,
}: {
	sessionId: string;
	jobId: string;
	/** The PARENT's runtime: the SSE frame this pane piggybacks on. */
	runtime: SessionRuntime;
	capabilities: Capabilities | null | undefined;
	/** Short landscape (`useCompactChrome`), decided by the HOST screen as the
	 *  session screen decides it for its own composer, so the child's composer
	 *  takes the same compact form in the same window (design round 1, D2). */
	compact?: boolean;
	onOpenAgent: (jobId: string) => void;
	/** A `resumed` ack minted a new id for this child: the host re-points. */
	onReKey: (jobId: string, resumedFrom: string | null) => void;
	/** The fetched detail, for a host that titles itself off it (the route's
	 *  header is the detail's label, which the roster also carries but later). */
	onDetail?: (detail: SubagentDetail | null) => void;
}) => {
	/* t() and chip/settings helpers read the live catalogue without
	 * subscribing: the locale frame re-renders this pane and its copy memos. */
	const language = useLocaleFrame();
	const canvas = useTokenColor("canvas");
	const { width: windowWidth, height: windowHeight } = useWindowDimensions();
	const { effectiveScale } = useTextScale();
	const insets = useSafeAreaInsets();
	/** The height the pinned prompt and the transcript share, measured, so the
	 *  open prompt can be bounded to leave the transcript its share of the
	 *  window (`subagent-prompt.ts`, D1). Null until the first layout. */
	const [regionHeight, setRegionHeight] = useState<number | null>(null);

	/* THE COMPOSER'S OVERFLOW (PR #417 design round 2, D7): how far the
	 * composer's footprint — its carrier, which holds the dock, its gap and the
	 * inset it pays — runs past the window, read in the SAME layout pass as the
	 * region's height so the two always describe one column (`subagentRegionRoom`
	 * pairs them; a pair from two layouts would lower the floor twice and bounce
	 * it back). Read the way the composer reads its own box: the DOM rect on the
	 * web, where `measureInWindow` answers from a cache, and `measureInWindow` on
	 * native, synchronous on Fabric. The carrier's `onLayout` fires when the
	 * composer changes size, the region's when the column moves it; either way
	 * the snapshot is of the layout that just settled. */
	const composerCarrierRef = useRef<View>(null);
	const [composerOverflow, setComposerOverflow] = useState<number | null>(null);
	const measureComposerOverflow = useCallback(() => {
		const report = (bottom: number) =>
			setComposerOverflow(Math.max(0, Math.round(bottom) - windowHeight));
		const node = composerCarrierRef.current as unknown as {
			getBoundingClientRect?: () => DOMRect;
		} | null;
		const rect = node?.getBoundingClientRect?.();
		if (rect) {
			report(rect.bottom);
			return;
		}
		composerCarrierRef.current?.measureInWindow((_x, y, _w, h) =>
			report(y + h),
		);
	}, [windowHeight]);
	const onRegionLayout = useCallback(
		(event: LayoutChangeEvent) => {
			setRegionHeight(event.nativeEvent.layout.height);
			measureComposerOverflow();
		},
		[measureComposerOverflow],
	);
	const promptLayout = subagentPromptLayout({
		windowHeight,
		regionHeight,
		scale: effectiveScale,
		touchFloor: TOUCH_FLOOR,
	});

	/* THE COMPOSER'S BUDGET (PR #417 design round 1, D1/D2), the session screen's
	 * own mechanism (`app/(app)/session/[id].tsx`, `heldComposerLimit`): the
	 * composer measures its box in window coordinates and is bounded to the
	 * window minus the room the region above it will yield. Without it a settled
	 * child at 320x568 / 200 % had the resume hint painted over the pinned
	 * prompt and the controls row past the window bottom. The slack is the
	 * region's height ABOVE its floor (`subagentRegionFloor`, also its
	 * `minHeight`), so the composer stops growing where the pinned chrome would
	 * start to be covered. The keyboard's overlap and the through-the-lift slack
	 * hold are the session screen's, for the same reasons (PR #230 R2 M2). */
	const keyboardOverlap = useKeyboardFrame().overlap;
	const [composerBox, setComposerBoxState] = useState<ComposerBox | null>(null);
	const setComposerBox = useCallback(
		(measured: {
			top: number;
			height: number;
			capped: boolean;
			keyboardOverlap: number;
		}) => {
			const next: ComposerBox = {
				...measured,
				viewportWidth: windowWidth,
				viewportHeight: windowHeight,
			};
			setComposerBoxState((previous) =>
				sameComposerBox(previous, next) ? previous : next,
			);
		},
		[windowWidth, windowHeight],
	);
	const slackRef = useRef(0);
	const [liftSlack, setLiftSlack] = useState<number | null>(null);
	const onComposerLift = useCallback((lifting: boolean) => {
		setLiftSlack((held) => (lifting ? (held ?? slackRef.current) : null));
	}, []);

	const messaging = subagentMessagingEnabled(capabilities);

	const { loadAgent, loadAgentHistory } = runtime;
	/** `null` until the relay endpoints exist (`loadAgentHistory`'s contract), so
	 *  nothing is read — or declared missing — before there is a link. */
	const source = useMemo<SubagentTranscriptSource | null>(
		() =>
			loadAgentHistory === null
				? null
				: {
						loadDetail: () => loadAgent(jobId),
						loadPage: (before, signal) =>
							loadAgentHistory(jobId, before, signal),
					},
		[loadAgent, loadAgentHistory, jobId],
	);
	/* The refetch key comes off the PARENT's SSE row alone (`childRefreshKey`),
	 * read here before the transcript hook so the reader sees the frame that
	 * moved it in the same render; the runtime below reads the same row and
	 * takes the fetched detail as its stand-in for a child the roster has not
	 * named yet (or no longer names: a trimmed roster drops settled children
	 * while their detail route still answers). */
	const subagents = runtime.projection?.subagents;
	const rosterRow = useMemo(
		() => subagents?.find((candidate) => candidate.job_id === jobId) ?? null,
		[subagents, jobId],
	);
	const view = useSubagentTranscript(
		`${sessionId}:${jobId}`,
		source,
		undefined,
		// The parent's SSE word on this child: refetch on it, poll without it.
		childRefreshKey(rosterRow),
	);
	const { detail, missing } = view;
	const child = useSubagentRuntime(
		sessionId,
		jobId,
		runtime,
		messaging,
		detail,
	);
	useEffect(() => {
		onDetail?.(detail);
	}, [detail, onDetail]);

	/* ------------------------------------------------------------ the composer */

	const [runSettingsOpen, setRunSettingsOpen] = useState(false);
	/* THE MODEL PICKED FOR A RESUME (agent review round 1, M3). A settled or
	 * paused child has no `child_set_model` path — the real relay answers
	 * `409 child_not_live` — so the contract's path is "pick on the resume"
	 * (§3.1, §7: `model` on `child_input`). The pick is held HERE, shown on the
	 * chip, carried as `resumeModel` to the send, and let go when the child is
	 * live again (the resume re-keys the pane, and a child that woke on its
	 * own takes `child_set_model` as before). Effort has no wire path on a
	 * settled child at all, so its rows lock under the hint instead. */
	const resumeState = !child.state.live && child.state.resumable;
	const [resumeModel, setResumeModel] = useState<string | null>(null);
	useEffect(() => {
		if (child.state.live) setResumeModel(null);
	}, [child.state.live]);
	const onResumed = useCallback(
		(next: string, resumedFrom: string | null) => {
			setResumeModel(null);
			onReKey(next, resumedFrom);
		},
		[onReKey],
	);
	const composer = useComposer({
		sessionId,
		child: messaging
			? {
					jobId,
					live: child.state.live,
					resumable: child.state.resumable,
					delivery: CHILD_DELIVERY,
					resumeModel: resumeState ? resumeModel : null,
					onResumed,
				}
			: null,
		source: runtime.source,
		/* A live child reads as "running" to the controls: Stop shows (it
		 *  pauses), the primary says Steer; settled, the primary says Send and a
		 *  send resumes. */
		streaming: child.state.live,
		ended: false,
		cached: runtime.hydrated,
		awaitingVisit: runtime.awaitingVisit,
		attachmentVisit: runtime.attachmentVisit,
		canActOnVisit: runtime.canActOnVisit,
		capabilities,
	});
	/* The child's own slot (`composerSlot`): the pending rows the reader just
	 *  sent to THIS child, resolved against the child's rows. */
	const slot = composerSlot(sessionId, jobId);
	const pendingEchoes = usePendingEchoes(slot, view.entries);
	const pendingRows = useMemo(
		() =>
			pendingEchoes.length === 0 ? null : (
				<PendingEchoRows
					echoes={pendingEchoes}
					streaming={child.state.live}
					onPutBack={composer.putBack}
					onOutboxRetry={composer.retry}
					/* The outbox owns at most one send per SLOT; the child's is
					 *  addressed by its slot, as the parent's is by its id. */
					onOutboxDiscard={() => {
						void outbox.discard(slot);
					}}
					loadImage={runtime.loadImage}
				/>
			),
		[
			pendingEchoes,
			child.state.live,
			composer.putBack,
			composer.retry,
			runtime.loadImage,
			slot,
		],
	);
	/* The chips name the CHILD's model and rung, off the detail (the roster
	 *  row's `model_label`/`effort`) with `child_status` refining the selector —
	 *  or the model the reader picked for the resume, which is what the next
	 *  send will relaunch under (M3). */
	const modelLabel =
		(resumeState ? resumeModel : null) ??
		(child.modelSelector || detail?.model_label || "");
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `composerChipLabels` reads the locale live, so the memo must re-run
	const chips = useMemo(
		() =>
			composerChipLabels({
				model:
					modelLabel.length > 0
						? { kind: "selector", selector: modelLabel }
						: detail === null
							? { kind: "loading" }
							: { kind: "absent" },
				effort: detail === null ? null : detail.effort || null,
				connection: "connected",
			}),
		[modelLabel, detail, language],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `t()` and `sessionRunSettings` read the locale live
	const runSettings = useMemo(() => {
		const settings = sessionRunSettings({
			chips,
			ladder: child.effortRungs,
			ended: false,
		});
		if (!resumeState) return settings;
		/* No wire path for effort on a settled child (`child_input` carries
		 *  `model` only): the rows read as a locked value with the reason, never
		 *  as a pick that answers 409. */
		return {
			...settings,
			effort: {
				kind: "locked" as const,
				lock: {
					reason: t("mobile.session.subagent_composer.effort_locked_resume"),
					value: detail?.effort || null,
				},
			},
		};
	}, [chips, child.effortRungs, resumeState, detail?.effort, language]);
	const todos = useMemo(
		() => projectTodos(detail?.todos ?? []),
		[detail?.todos],
	);

	/** The child's state, as a word AND a tone (`subagent-status.ts`): the badge
	 *  says `unavailable` when the body does, never `loading` (audit D6). */
	const badge = subagentBadge(detail, missing);

	/* What the list shows with no rows. Only a SUCCESSFUL empty read may say the
	   child has no rows; a 404 with nothing inline says the transcript is not
	   kept; a dropped link offers a retry; a read in flight is a skeleton. A
	   QUEUED child still waiting on its rows says it has not started instead: it
	   can wait for minutes, and a skeleton that long reads as "something is slow"
	   when the truth is "nothing has run yet" (D2). */
	const queuedWait =
		detail?.status === "queued" &&
		(view.state === "loading" || view.state === "unavailable");
	const empty = queuedWait ? (
		<View className="px-4 py-3">
			<Text className="text-body-sm text-ink-dim">
				{t("mobile.session.subagent.queued_next")}
			</Text>
		</View>
	) : view.state === "empty" ? (
		<View className="px-4 py-3">
			<Text className="text-body-sm text-ink-dim">
				{t("mobile.session.subagent.no_rows")}
			</Text>
		</View>
	) : view.state === "unavailable" ? (
		<View className="px-4 py-3">
			<Text className="text-body-sm text-ink-dim">
				{t("mobile.session.subagent.not_kept")}
			</Text>
		</View>
	) : view.state === "failed" ? (
		<View className="gap-2 px-4 py-3">
			<Text
				accessibilityLiveRegion="polite"
				className="text-body-sm text-ink-muted"
			>
				{t("mobile.session.subagent.load_failed")}
			</Text>
			<Button
				label={t("mobile.common.try_again")}
				onPress={view.retry}
				variant="outline"
				testID={CONTROL.subagentRetry}
			/>
		</View>
	) : (
		<View className="px-4 py-3">
			<Skeleton lines={3} testID={SURFACE.subagentLoading} />
		</View>
	);

	/* The child's final answer. At the END of a settled transcript, after the
	   newest row, as in the main view (D3): a reader lands at the newest edge,
	   and as the list's header the answer sat above the OLDEST row, reachable
	   only by paging through everything. It stays the header while there are no
	   rows (not kept, retry), where it is the only thing to read, and while the
	   child still runs. Memoised: the list compares header and footer by
	   identity (`transcript-list.tsx`), so a fresh element per poll would tell
	   it they changed on every tick. */
	const resultText = detail?.result_text ?? "";
	const resultAtEnd = view.state === "rows" && !view.live;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `t()` reads the locale live, so the memo must re-run
	const result = useMemo(
		() =>
			resultText.length > 0 ? (
				<View
					className={
						resultAtEnd ? "border-t border-hairline px-4 py-2" : "px-4 py-2"
					}
				>
					<Text className="pb-1 text-meta text-ink-dim">
						{t("mobile.session.subagent.result_label")}
					</Text>
					<Text className="text-body-sm text-ink">{resultText}</Text>
				</View>
			) : null,
		[resultText, resultAtEnd, language],
	);

	const resumeHint = childResumeHint(child.state.note);
	/* THE RESUME HINT IS THE TRANSCRIPT'S CLOSING NOTE, not a fixed block above
	 * the composer (PR #417 design round 1, D1/D3). Fixed, it was the one thing
	 * in the column that could neither scroll nor shrink: at 320x568 / 200 %
	 * text the header, the floored region, its four lines and the composer sum
	 * past the window, so either it painted over the pinned prompt or the
	 * controls row left the screen. As the list footer — the slot documented
	 * for "status/recovery content after the actual rows", where the final
	 * result already sits — it follows the child's last row, scrolls with the
	 * transcript, and the composer stays pinned whatever the text size. The
	 * placeholder ("Sending will resume this subagent") still speaks at the
	 * input, so the hint is read at most once and never lost. */
	const listFooter = useMemo(
		() =>
			resultAtEnd || resumeHint !== null ? (
				<>
					{resultAtEnd ? result : null}
					{resumeHint !== null ? (
						<Text
							className="px-4 pt-2 pb-3 text-meta text-ink-dim"
							accessibilityLiveRegion="polite"
							testID={SURFACE.subagentResumeHint}
						>
							{resumeHint}
						</Text>
					) : null}
				</>
			) : null,
		[resultAtEnd, result, resumeHint],
	);

	/* The region's floor and the slack above it (D1/D3): what the composer may
	 * still take is the region's height past the pinned prompt's one-line form
	 * and one transcript line — never the whole region. The floor itself yields
	 * to the composer's footprint (D7, `subagentRegionLayout`): a column the
	 * design floor would overflow lowers the floor by the overflow and collapses
	 * the prompt's chrome into it, so the controls row never leaves the window. */
	const region = subagentRegionLayout({
		scale: effectiveScale,
		touchFloor: TOUCH_FLOOR,
		hasPrompt: detail !== null && detail.prompt.length > 0,
		room: subagentRegionRoom({ regionHeight, composerOverflow }),
	});
	const regionFloor = region.floor;
	const transcriptSlack = Math.max(0, (regionHeight ?? 0) - regionFloor);
	slackRef.current = transcriptSlack;
	const composerLimit = heldComposerLimit(composerBox, {
		width: windowWidth,
		height: windowHeight,
		keyboardOverlap,
		transcriptSlack: liftSlack ?? transcriptSlack,
	});

	return (
		<View className="flex-1">
			{/* The status strip under the header (it carried the crumb before the
			    crumb moved into the header's subtitle; the id stays with the
			    strip so the flows that address it still find the child's facts). */}
			<View
				className="border-b border-hairline px-4 pb-1"
				testID={SURFACE.subagentCrumb}
			>
				<View className="flex-row items-center gap-2 pb-1">
					<Badge
						label={badge.label}
						tone={badge.tone}
						testID={SURFACE.subagentStatus}
					/>
					{/* The running marker is a SIBLING of the badge, not the badge's own id, so
					    "this child is running" has ONE name (`SURFACE.subagentRunning`) wherever
					    it is shown — the roster renders it the same way (`subagents-panel.tsx`). */}
					{detail?.status === "running" ? (
						<View testID={SURFACE.subagentRunning} aria-hidden />
					) : null}
					{detail?.elapsed_s !== null && detail?.elapsed_s !== undefined ? (
						<Text className="shrink-0 text-mono-sm text-ink-dim tabular-nums">
							{elapsedLabel(detail.elapsed_s)}
						</Text>
					) : null}
					{/* The child's own metadata: which agent it is, at which effort, on
					    which model. A roster row can only carry the first two. */}
					{detail !== null ? (
						<SegmentedTextRow
							runs={paneMetadataRuns({
								roleLabel: agentRoleLabel(detail.agent),
								effort: detail.effort,
								modelLabel: detail.model_label,
							})}
							className="min-w-0 flex-1 text-meta text-ink-dim"
							textClassName="text-meta text-ink-dim"
							testID={SURFACE.subagentPaneMetadata}
						/>
					) : null}
				</View>
			</View>

			{/* Failure is stated above the transcript, not only in the parent's count
			    (F-7): a reader who drilled into a failed child must not have to go back
			    to learn why it failed. */}
			{detail?.error_text ? (
				<View
					className="border-b border-hairline px-4 py-2"
					testID={SURFACE.subagentError}
				>
					<Text className="text-body-sm text-danger">{detail.error_text}</Text>
				</View>
			) : null}

			{/* The prompt and the transcript share this region; measuring it is
			    what lets the open prompt leave the transcript its share (D1). */}
			{/* `overflow-hidden`: a floor lowered under the prompt's bare line
			    (D7) must clip that line, never paint it under the composer. */}
			<View
				className="min-h-0 flex-1 overflow-hidden"
				style={{ minHeight: regionFloor }}
				onLayout={onRegionLayout}
			>
				{/* The child's prompt, which the roster strips. Clamped with the
				    transcript's own Show more / Show less (`UserMessageClamp`), but
				    to three lines and, open, inside a bounded scroller with Show less
				    below it: pinned chrome on a screen that does not scroll, so a
				    long brief must never push the transcript off it
				    (`subagent-prompt.ts`, D1). */}
				{detail !== null && detail.prompt.length > 0 ? (
					<View
						className="border-b border-hairline px-4 py-2"
						testID={SURFACE.subagentPrompt}
					>
						{/* The chrome yields in order when the column is short (D7):
						    the label first, then Show more; the body's line and the
						    transcript's line are what the lowered floor keeps. */}
						{region.form === "full" ? (
							<Text className="pb-1 text-meta text-ink-dim">
								{t("mobile.session.subagent.prompt_label")}
							</Text>
						) : null}
						{region.form === "bare" ? (
							<Text className="text-body-sm text-ink-muted" numberOfLines={1}>
								{detail.prompt}
							</Text>
						) : (
							<UserMessageClamp
								fadeColor={canvas}
								lines={region.form === "full" ? promptLayout.collapsedLines : 1}
								expandedMaxHeight={promptLayout.expandedMaxHeight}
							>
								<Text className="text-body-sm text-ink-muted">
									{detail.prompt}
								</Text>
							</UserMessageClamp>
						)}
					</View>
				) : null}

				{missing && detail === null ? (
					<EmptyState
						headline={t("mobile.session.subagent.unavailable_headline")}
						next={t("mobile.session.subagent.unavailable_next")}
						testID={EMPTY.subagent}
					/>
				) : detail === null ? (
					<View className="px-4 py-3">
						<Skeleton lines={3} testID={SURFACE.subagentLoading} />
					</View>
				) : (
					<TranscriptList
						sessionId={`${sessionId}:${jobId}`}
						entries={view.entries}
						// The main view's paging props, from the main view's reader
						// (`HistoryWindow`): older pages load on scroll to the top, and a
						// failed newest refresh is retried at the newest edge. Absent while
						// the rows are an older Core's inline fallback, which has no
						// journal behind it to page.
						loadOlder={view.paging?.loadOlder}
						hasOlder={view.paging?.hasOlder}
						loadingOlder={view.paging?.loadingOlder}
						historyError={view.paging?.historyError ?? null}
						historyErrorScope={view.paging?.historyErrorScope ?? null}
						retryHistory={view.paging?.retryHistory}
						healHistory={view.paging?.healHistory}
						historyGap={view.paging?.historyGap}
						historyGapBefore={view.paging?.historyGapBefore ?? null}
						streamingRowId={null}
						onOpenAgent={onOpenAgent}
						// A child's run state is its status, not a stream: a running or
						// queued child keeps its turn open; a settled one condenses.
						turnLive={view.live}
						testID={SURFACE.subagentTranscript}
						header={resultAtEnd ? null : result}
						footer={listFooter}
						pending={pendingRows}
						sendMark={composer.sendMark}
						empty={empty}
					/>
				)}
			</View>

			<TodosPanel
				todos={todos}
				// Expanded by default HERE, unlike on the parent: this screen exists to
				// show one child's work, and there is no conversation beneath it to
				// protect from a list that opens.
				open
				onToggle={() => undefined}
				heldShut={false}
				testID={SURFACE.subagentTodos}
			/>

			{/* THE COMPOSER, or the sentence that replaces it. Gated on the relay's
			    capability, never on the child's state: a settled child still takes
			    a message (it resumes), only an old relay takes none. */}
			{missing && detail === null ? null : messaging ? (
				<>
					{/* The carrier the overflow is read from (D7): the composer's
					    root pays the inset and the dock's gap inside it, so this box's
					    bottom is the footprint's. */}
					<View ref={composerCarrierRef} onLayout={measureComposerOverflow}>
						<Composer
							testID={SURFACE.subagentComposer}
							limit={composerLimit}
							onMeasure={setComposerBox}
							onLift={onComposerLift}
							/* What sits above the composer and can change height without
							 *  the composer's own box moving: the todos, an error line, the
							 *  chrome form (QA #211 round 3 Q5's lesson). The resume hint is
							 *  the list's footer, inside the region, so it is not one. */
							measureKey={`${compact ? "compact" : "tall"}|${todos.total}|${detail?.error_text ? "error" : ""}`}
							compact={
								compact
									? {
											maxHeight: Math.round(
												windowHeight * COMPACT_COMPOSER_SHARE,
											),
										}
									: null
							}
							controlTestIDs={{
								send: CONTROL.subagentComposerSend,
								stop: CONTROL.subagentComposerStop,
							}}
							stopAccessibilityLabel={t(
								"mobile.session.subagent_composer.stop_label",
							)}
							placeholder={childComposerPlaceholder(child.state.note)}
							controls={composer.controls}
							draft={composer.draft}
							onDraftChange={composer.setDraft}
							images={composer.images}
							onRemoveImage={composer.removeImage}
							onAttach={composer.attach}
							onPasteFile={composer.pasteFile}
							onPasteImages={composer.pasteImages}
							attaching={composer.attaching}
							onAttachOpen={composer.abandonAttach}
							voice={composer.voice}
							hasDictatedText={composer.hasDictatedText}
							onSend={composer.send}
							onClearDraft={() => {
								composer.clearUnsentDraft();
								child.clearError();
							}}
							onRestoreDraft={composer.restoreDraft}
							onDismissError={() => {
								composer.dismissError();
								child.clearError();
							}}
							onStop={composer.stop}
							stopping={composer.stopping}
							retainedMessage={
								composer.retained !== null
									? t("mobile.session.composer.retained_instruction")
									: null
							}
							notice={composer.notice}
							attachNotice={composer.attachNotice}
							onDismissAttachNotice={composer.dismissAttachNotice}
							onRetry={composer.retry}
							error={composer.error ?? child.settingsError}
							queuedCount={child.state.queuedSteers}
							bottomInset={insets.bottom}
							modelChip={chips.model}
							effortChip={chips.effort}
							onOpenRunSettings={() => setRunSettingsOpen(true)}
						/>
					</View>
					<SessionRunSettingsSheet
						visible={runSettingsOpen}
						onClose={() => setRunSettingsOpen(false)}
						models={runtime.models}
						selectedModel={
							(resumeState ? resumeModel : null) ?? child.modelSelector
						}
						selectedEffort={child.status?.effort ?? detail?.effort ?? ""}
						{...runSettings}
						error={child.settingsError}
						modelTestID={SURFACE.subagentModelSheet}
						effortTestID={SURFACE.subagentEffortSheet}
						onPickModel={(model) => {
							if (child.busy || composer.sending) return;
							/* Settled: the pick rides the resume (M3), nothing is sent now. */
							if (resumeState) {
								setResumeModel(`${model.provider}/${model.model_id}`);
								return;
							}
							void child.setModel(model);
						}}
						onPickEffort={(effort) => {
							if (child.busy || composer.sending || resumeState) return;
							void child.setEffort(effort);
						}}
					/>
				</>
			) : (
				<View
					className="border-t border-hairline px-4 py-3"
					testID={SURFACE.subagentComposer}
				>
					<Text className="text-body-sm text-ink-dim">
						{t("mobile.session.subagent_composer.unsupported")}
					</Text>
				</View>
			)}
		</View>
	);
};
