import { useCallback, useEffect, useMemo, useState } from "react";
import {
	type LayoutChangeEvent,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Capabilities, SubagentDetail } from "@/contracts";
import { composerChipLabels } from "@/features/session/chip-labels";
import { Composer } from "@/features/session/components/composer";
import { SessionRunSettingsSheet } from "@/features/session/components/model-sheet";
import { PendingEchoRows } from "@/features/session/components/pending-echo-row";
import { TodosPanel } from "@/features/session/components/todos-panel";
import { TranscriptList } from "@/features/session/components/transcript-list";
import { UserMessageClamp } from "@/features/session/components/user-message-clamp";
import { sessionRunSettings } from "@/features/session/composer-controls";
import { outbox } from "@/features/session/outbox";
import { usePendingEchoes } from "@/features/session/pending-echo";
import { projectTodos } from "@/features/session/projection";
import {
	childComposerPlaceholder,
	childRefreshKey,
	childResumeHint,
	subagentMessagingEnabled,
} from "@/features/session/subagent-composer";
import { subagentPromptLayout } from "@/features/session/subagent-prompt";
import { subagentBadge } from "@/features/session/subagent-status";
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
	onOpenAgent,
	onReKey,
	onDetail,
}: {
	sessionId: string;
	jobId: string;
	/** The PARENT's runtime: the SSE frame this pane piggybacks on. */
	runtime: SessionRuntime;
	capabilities: Capabilities | null | undefined;
	onOpenAgent: (jobId: string) => void;
	/** A `resumed` ack minted a new id for this child: the host re-points. */
	onReKey: (jobId: string, resumedFrom: string | null) => void;
	/** The fetched detail, for a host that titles itself off it (the route's
	 *  header is the detail's label, which the roster also carries but later). */
	onDetail?: (detail: SubagentDetail | null) => void;
}) => {
	const canvas = useTokenColor("canvas");
	const { height: windowHeight } = useWindowDimensions();
	const { effectiveScale } = useTextScale();
	const insets = useSafeAreaInsets();
	/** The height the pinned prompt and the transcript share, measured, so the
	 *  open prompt can be bounded to leave the transcript its share of the
	 *  window (`subagent-prompt.ts`, D1). Null until the first layout. */
	const [regionHeight, setRegionHeight] = useState<number | null>(null);
	const onRegionLayout = useCallback((event: LayoutChangeEvent) => {
		setRegionHeight(event.nativeEvent.layout.height);
	}, []);
	const promptLayout = subagentPromptLayout({
		windowHeight,
		regionHeight,
		scale: effectiveScale,
		touchFloor: TOUCH_FLOOR,
	});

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
						loadPage: (before) => loadAgentHistory(jobId, before),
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
	const composer = useComposer({
		sessionId,
		child: messaging
			? {
					jobId,
					live: child.state.live,
					resumable: child.state.resumable,
					delivery: CHILD_DELIVERY,
					onResumed: onReKey,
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
	 *  row's `model_label`/`effort`) with `child_status` refining the selector. */
	const modelLabel = child.modelSelector || detail?.model_label || "";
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
		[modelLabel, detail],
	);
	const runSettings = useMemo(
		() =>
			sessionRunSettings({
				chips,
				ladder: child.effortRungs,
				ended: false,
			}),
		[chips, child.effortRungs],
	);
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
		[resultText, resultAtEnd],
	);

	const resumeHint = childResumeHint(child.state.note);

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
						<Text
							className="min-w-0 flex-1 text-meta text-ink-dim"
							numberOfLines={1}
						>
							{[detail.agent, detail.effort, detail.model_label]
								.filter((part) => part.length > 0)
								.join(" · ")}
						</Text>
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
			<View className="min-h-0 flex-1" onLayout={onRegionLayout}>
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
						<Text className="pb-1 text-meta text-ink-dim">
							{t("mobile.session.subagent.prompt_label")}
						</Text>
						<UserMessageClamp
							fadeColor={canvas}
							lines={promptLayout.collapsedLines}
							expandedMaxHeight={promptLayout.expandedMaxHeight}
						>
							<Text className="text-body-sm text-ink-muted">
								{detail.prompt}
							</Text>
						</UserMessageClamp>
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
						footer={resultAtEnd ? result : null}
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
					{resumeHint !== null ? (
						<Text
							className="px-4 pt-2 text-meta text-ink-dim"
							accessibilityLiveRegion="polite"
						>
							{resumeHint}
						</Text>
					) : null}
					<Composer
						testID={SURFACE.subagentComposer}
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
						onSend={composer.send}
						onClearDraft={() => {
							composer.clearUnsentDraft();
							child.clearError();
						}}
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
						onRetry={composer.retry}
						showResume={false}
						onResume={composer.send}
						error={composer.error ?? child.settingsError}
						queuedCount={child.state.queuedSteers}
						bottomInset={insets.bottom}
						modelChip={chips.model}
						effortChip={chips.effort}
						onOpenRunSettings={() => setRunSettingsOpen(true)}
						/* No slash commands on a child: the relay's slash route is the
						 *  parent's (`use-composer.ts`), so no sheet opens here. */
						slashQuery={null}
						slashSheet={null}
					/>
					<SessionRunSettingsSheet
						visible={runSettingsOpen}
						onClose={() => setRunSettingsOpen(false)}
						models={runtime.models}
						selectedModel={child.modelSelector}
						selectedEffort={child.status?.effort ?? detail?.effort ?? ""}
						{...runSettings}
						error={child.settingsError}
						modelTestID={SURFACE.subagentModelSheet}
						effortTestID={SURFACE.subagentEffortSheet}
						onPickModel={(model) => {
							if (child.busy || composer.sending) return;
							void child.setModel(model);
						}}
						onPickEffort={(effort) => {
							if (child.busy || composer.sending) return;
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
