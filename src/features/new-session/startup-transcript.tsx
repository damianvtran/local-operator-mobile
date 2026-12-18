import { useIsFocused, useRouter } from "expo-router";
import { memo, useEffect, useMemo } from "react";
import { ScrollView, Text, View, type ViewStyle } from "react-native";
import type { TranscriptEntry } from "@/contracts";
import { startupLiveBarLabel } from "@/features/home/start-targets";
import { useReportAdoptedTitle } from "@/features/new-session/adopted-title";
import {
	ChecklistContext,
	useSessionChecklist,
} from "@/features/session/checklist";
import { PendingEchoRows } from "@/features/session/components/pending-echo-row";
import type { SupplementClient } from "@/features/session/components/supplement-block";
import { tailSpacingTier } from "@/features/session/components/trace-rail";
import { TranscriptList } from "@/features/session/components/transcript-list";
import { LiveTurnBar } from "@/features/session/components/turn-bar";
import type { ImageLoader } from "@/features/session/image-cache";
import type { LiveBarSpec } from "@/features/session/live-bar";
import {
	type LiveTeamOwner,
	useLiveTeamOwner,
} from "@/features/session/live-team";
import {
	owedPendingEchoes,
	type PendingEcho,
	projectedCommandIds,
} from "@/features/session/pending-echo";
import { turnRunning } from "@/features/session/projection";
import { TRANSCRIPT_FADE_PT } from "@/features/session/transcript-presence";
import { useSessionRuntime } from "@/features/session/use-session";
import {
	sessionTarget,
	useOpenTopLevel,
} from "@/features/sessions/top-level-navigation";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";

/**
 * The reader's optimistic rows (`startup-echoes.ts`) under a just-sent first
 * message: the pending footer of the adopted transcript.
 *
 * It paints ECHOES ONLY. The turn's live bar is not here: it is `TranscriptList`'s
 * (`liveBar`), the one mechanism the session screen shares, so the bar sits
 * after the echo, takes the spacing the real bar will take, and is withheld
 * whenever the plan already paints a live carrier (a shimmering turn bar or
 * streaming answer text). Before a session exists there is no list, and
 * `StartupPreview` paints the same bar itself.
 */
export const StartupPendingTail = memo(function StartupPendingTail({
	echoes,
	running,
	onPutBack,
	loadImage,
}: {
	echoes: readonly PendingEcho[];
	/** The projection says a turn is alive (names the failed row's caption). */
	running: boolean;
	onPutBack?: (commandId: string) => void;
	loadImage?: ImageLoader;
}) {
	if (echoes.length === 0) return null;
	return (
		<View testID={SURFACE.startupPendingTail}>
			<PendingEchoRows
				echoes={echoes}
				streaming={running}
				onPutBack={onPutBack}
				loadImage={loadImage}
				surface="startup"
			/>
		</View>
	);
});

/**
 * THE LIVE BAR SHOWS FROM THE SEND, not from the stream's first frame
 * (operator, TestFlight 906: "the thinking state, etc are resolved immediately
 * so that things feel responsive"). While any row is still live (no failure)
 * the turn is, for the reader, already underway; a failed row is the honest
 * state instead, so the bar is withheld beside it rather than shimmering over a
 * message that did not go.
 *
 * ONE INDICATOR PER TURN (operator: "just one element, like desktop"): the bar
 * is the list's own (`LiveTurnBar`: shimmer, clock, geometry). It is asked for
 * while an echo is unanswered or the turn runs; the list decides whether the plan
 * already carries liveness and then adds nothing.
 */
const startupLiveBar = (
	echoes: readonly PendingEcho[],
	running: boolean,
	startedS: number | null,
	startingAs: string | null,
): LiveBarSpec | null => {
	const unanswered = echoes.some((echo) => echo.failure === undefined);
	if (!unanswered && !running) return null;
	return {
		label: startupLiveBarLabel(running, startingAs),
		elapsedS: running ? (startedS ?? 0) : 0,
		testID: SURFACE.liveTurnBar,
		unanswered,
	};
};

/** The transcript list's own bottom padding (`transcript-list.tsx`'s
 *  `CONTENT_CONTAINER_STYLE`: fade + 16 pt), so the pre-session rows sit
 *  exactly where the adopted transcript's footer will put them. */
const PREVIEW_CONTENT_STYLE: ViewStyle = {
	paddingBottom: TRANSCRIPT_FADE_PT + 16,
};

/**
 * The conversation before it has an id: the reader's message and the working
 * line, painted from the coordinator's outbox while `POST /api/sessions/start`
 * is still out. Same rows, same order and the same top edge as the adopted
 * transcript's footer (an empty `TranscriptList` has a zero-height header), so
 * the swap to `StartupTranscript` moves nothing on screen.
 */
export function StartupPreview({
	echoes,
	onPutBack,
	startingAs = null,
}: {
	echoes: readonly PendingEcho[];
	onPutBack?: (commandId: string) => void;
	startingAs?: string | null;
}) {
	const bar = startupLiveBar(echoes, false, null, startingAs);
	return (
		<ScrollView
			className="min-h-0 flex-1"
			contentContainerStyle={PREVIEW_CONTENT_STYLE}
			keyboardShouldPersistTaps="handled"
			testID={SURFACE.startupPreview}
		>
			<StartupPendingTail
				echoes={echoes}
				running={false}
				onPutBack={onPutBack}
			/>
			{/* No list yet, so the bar is painted here — the same `LiveTurnBar` in the
			 *  same slot, at the tier the list gives it under a pending message
			 *  (`tailSpacingTier(_, true)`: a user row above), so the swap to
			 *  `StartupTranscript` moves it by nothing. */}
			{bar !== null ? (
				<LiveTurnBar
					label={bar.label}
					elapsedS={bar.elapsedS}
					testID={bar.testID}
					tier={tailSpacingTier([], true)}
				/>
			) : null}
		</ScrollView>
	);
}

const NO_ECHOES: readonly PendingEcho[] = [];

/** Adopt the actual session above the existing editor, not in place of it.
 * The same transcript renderer retains tool condensing and supplement semantics.
 * Full session controls are a named destination; urgent pending input is explicit
 * here rather than hidden in a generic overflow icon. */
export function StartupTranscript({
	sessionId,
	onStreaming,
	onLiveTeam,
	onTitle,
	echoes = NO_ECHOES,
	onWitness,
	onPutBack,
	startingAs = null,
}: {
	sessionId: string;
	onStreaming: (running: boolean) => void;
	onLiveTeam?: (owner: LiveTeamOwner | null) => void;
	/** The live projection's name, tagged with its session for Home's header. */
	onTitle?: (sessionId: string, title: string) => void;
	/** The optimistic rows (`startupEchoes`); filtered here against the
	 *  transcript so a row and its real entry are never both on screen. */
	echoes?: readonly PendingEcho[];
	/** Reports the command ids the transcript now carries, so the coordinator
	 *  can drop the delivered stand-ins (`StartupCoordinator.witness`). */
	onWitness?: (ids: ReadonlySet<string>) => void;
	onPutBack?: (commandId: string) => void;
	/** See `StartupPendingTail`. */
	startingAs?: string | null;
}) {
	const focused = useIsFocused();
	const runtime = useSessionRuntime(sessionId, focused);
	useReportAdoptedTitle(
		sessionId,
		(runtime.projection?.conversation_name ?? "").trim(),
		onTitle,
	);
	const checklist = useSessionChecklist(sessionId, runtime.source, focused);
	const liveTeam = useLiveTeamOwner(sessionId, runtime, "adopted");
	useEffect(() => {
		onLiveTeam?.(liveTeam);
	}, [liveTeam, onLiveTeam]);
	useEffect(() => () => onLiveTeam?.(null), [onLiveTeam]);
	const router = useRouter();
	const openTopLevel = useOpenTopLevel();
	const entries: readonly TranscriptEntry[] = runtime.entries;
	/* Filtered in the SAME render that receives the entries, so the frame that
	 *  first carries the real row never also carries its echo (the session
	 *  screen's `usePendingEchoes` rule). */
	const owed = useMemo(
		() => owedPendingEchoes(echoes, entries),
		[echoes, entries],
	);
	useEffect(() => {
		onWitness?.(projectedCommandIds(entries));
	}, [entries, onWitness]);
	const running =
		runtime.projection !== null && turnRunning(runtime.projection);
	const startedS = runtime.projection?.activity_started_s ?? null;
	const liveBar = useMemo(
		() => startupLiveBar(owed, running, startedS, startingAs),
		[owed, running, startedS, startingAs],
	);
	const pending =
		owed.length === 0 ? null : (
			<StartupPendingTail
				echoes={owed}
				running={running}
				onPutBack={onPutBack}
				loadImage={runtime.loadImage}
			/>
		);
	useEffect(() => {
		onStreaming(runtime.streaming);
		return () => onStreaming(false);
	}, [runtime.streaming, onStreaming]);
	const supplementClient = useMemo<SupplementClient>(
		() => ({
			loadDocument: runtime.loadSupplementDocument,
			loadFile: runtime.loadSupplementFile,
			loadSound: runtime.loadSupplementSound,
			command: runtime.supplementCommand,
		}),
		[
			runtime.loadSupplementDocument,
			runtime.loadSupplementFile,
			runtime.loadSupplementSound,
			runtime.supplementCommand,
		],
	);
	return (
		<View className="min-h-0 flex-1">
			{/* ONLY THE URGENT CASE GETS A ROW (operator, TestFlight 906: the idle
			 *  "Conversation started" + "Conversation details" row "doesn't make a
			 *  lot of sense and takes a lot of space"). The idle row said nothing the
			 *  transcript below does not already show, and the full session screen
			 *  stays one tap away from the drawer's conversation row. A pending
			 *  question is different: the answer surface (the decision card) lives
			 *  on the session screen, not here, so without this line the reader
			 *  would see a stalled turn and no way to unblock it. Kept to one
			 *  compact line (`py-1`, small button). The action is an `outline`
			 *  button, not `quiet`: quiet drew it in the label's own ink and size,
			 *  so the one row that asks the reader to act read as passive chrome
			 *  (design round 1, D2). */}
			{runtime.projection?.pending ? (
				<View
					className="flex-row items-center justify-between gap-2 px-4 py-1"
					testID={SURFACE.startupNeedsAnswer}
				>
					<Text
						className="min-w-0 shrink text-body-sm text-ink-muted"
						numberOfLines={1}
						accessibilityLiveRegion="polite"
					>
						{t("mobile.home.transcript.needs_answer")}
					</Text>
					<Button
						label={t("mobile.notifications.detail.answer_in_conversation")}
						variant="outline"
						size="sm"
						testID={CONTROL.startupOpenConversation}
						onPress={() => openTopLevel(sessionTarget(sessionId))}
					/>
				</View>
			) : null}
			<ChecklistContext.Provider value={checklist}>
				<TranscriptList
					sessionId={sessionId}
					entries={runtime.entries}
					streamingRowId={runtime.streamingRowId}
					streamArrivalEpoch={runtime.streamArrivalEpoch}
					streamArrivalTail={runtime.streamArrivalTail}
					// This screen threads no turn interrupt, so the list cannot read
					// "running" off `onCancelTurn`: between streamed rows a first turn
					// would look idle and condense mid-run. The projection says.
					turnLive={
						runtime.projection === null ? true : turnRunning(runtime.projection)
					}
					loadImage={runtime.loadImage}
					onOpenAgent={(jobId) =>
						router.push(`/session/${sessionId}/agent/${jobId}`)
					}
					supplements={runtime.supplements}
					projectionPid={runtime.projectionPid}
					supplementClient={supplementClient}
					testID={SURFACE.startupTranscript}
					pending={pending}
					liveBar={liveBar}
					/* The waiting line stands for "nothing yet"; with the reader's own
					 *  message or the live bar on screen it would sit ABOVE them and say
					 *  something false. */
					empty={
						owed.length > 0 || liveBar !== null ? null : (
							<Text className="px-4 py-3 text-body-sm text-ink-muted">
								{t("mobile.home.transcript.waiting")}
							</Text>
						)
					}
				/>
			</ChecklistContext.Provider>
		</View>
	);
}
