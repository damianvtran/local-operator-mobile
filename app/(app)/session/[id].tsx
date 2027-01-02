import {
	useIsFocused,
	useLocalSearchParams,
	useRoute,
	useRouter,
} from "expo-router";
import { Search, X } from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	Pressable,
	ScrollView,
	Text,
	type TextInput,
	useWindowDimensions,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { normalizeCloudStatus } from "@/connection/cloud-endpoints";
import { cloudWaitKind } from "@/connection/cloud-wait";
import type { PendingAsk, PromptImage, SessionSummary } from "@/contracts";
import { avatarRefOf } from "@/features/agent-avatar/agent-avatar";
import { HeaderAgentAvatar } from "@/features/agent-avatar/agent-avatar-view";
import {
	listStore,
	useConnection,
	useListState,
	useLocaleFrame,
} from "@/features/auth/connection-provider";
import {
	ArcticCrest,
	ChatBackground,
} from "@/features/chat-background/background";
import {
	cloudSlot,
	deliveryFor,
} from "@/features/cloud-session/cloud-delivery";
import { CloudRequestSheet } from "@/features/cloud-session/cloud-request-sheet";
import {
	bareCloudSessionId,
	isCloudListRow,
} from "@/features/cloud-session/cloud-row-model";
import {
	CloudSessionBanner,
	CloudSpotSwitchNotice,
	CloudWaitNotice,
} from "@/features/cloud-session/cloud-session-banner";
import { cloudSessionListStore } from "@/features/cloud-session/cloud-session-list";
import { resolveSpotSwitchedNoticeRate } from "@/features/cloud-session/cloud-spot-notice";
import { useCloudSessionSettings } from "@/features/cloud-session/use-cloud-session-settings";
import { rateLineParams } from "@/features/cloud-target/cloud-capacity";
import { useCloudCapacity } from "@/features/cloud-target/use-cloud-capacity";
import { FolderPicker } from "@/features/home/home-pickers";
import {
	effortLabel,
	homeEffortChip,
	modelLabel,
} from "@/features/home/picker-model";
import { useStartup } from "@/features/new-session/use-startup";
import { activityCounts } from "@/features/session/activity-counts";
import { useAskBarStale } from "@/features/session/ask-bar-stale";
import { askChipFacts } from "@/features/session/ask-chip";
import {
	AskChipDrawnContext,
	AskChipHostContext,
	useAskChipHostValue,
} from "@/features/session/ask-chip-host";
import { askBarAsks } from "@/features/session/ask-live";
import {
	ASK_OPEN_PRESS_WAIT_MS,
	requestAskOpen,
} from "@/features/session/ask-open-request";
import {
	askWatch,
	useAskPillReading,
	useAskPulse,
	useWatchedSessionAsks,
} from "@/features/session/ask-watch-live";
import {
	askMoreRowLabel,
	blockingPending,
	outstandingAsks,
} from "@/features/session/asks";
import { bridgeCardBodyServed } from "@/features/session/bridge-card-body";
import {
	ChecklistContext,
	useSessionChecklist,
} from "@/features/session/checklist";
import type { ComposerChip } from "@/features/session/chip-labels";
import {
	type AnchorReader,
	attentionRecord,
	completionForView,
	overlaysBlocked,
} from "@/features/session/completion-ack";
import { ActivityCounts } from "@/features/session/components/activity-counts";
import { AskBar } from "@/features/session/components/ask-bar";
import { AskConnectionPill } from "@/features/session/components/ask-connection-pill";
import {
	AsksSheet,
	type AsksSheetProps,
} from "@/features/session/components/asks-sheet";
import { CheckpointRail } from "@/features/session/components/checkpoint-rail";
import { Composer } from "@/features/session/components/composer";
import { ConnectionBanner } from "@/features/session/components/connection-banner";
import { FindBar } from "@/features/session/components/find-bar";
import { FindSheet } from "@/features/session/components/find-sheet";
import {
	InlineReplyBar,
	InlineReplyHost,
} from "@/features/session/components/inline-reply-card";
import { useLiveTeamPicker } from "@/features/session/components/live-team-picker";
import { LocationStatusBanner } from "@/features/session/components/location-status-banner";
import { SessionRunSettingsSheet } from "@/features/session/components/model-sheet";
import { PendingCard } from "@/features/session/components/pending-card";
import { PendingEchoRows } from "@/features/session/components/pending-echo-row";
import { RemoteFeatureNotice } from "@/features/session/components/remote-feature-notice";
import {
	HealthAnnouncer,
	ResumeBlock,
	SessionHeaderActions,
	SessionHealthControl,
	useResume,
} from "@/features/session/components/session-health";
import { SessionMentionHost } from "@/features/session/components/session-mention-host";
import {
	FindStateMarkers,
	SessionStateMarkers,
} from "@/features/session/components/state-markers";
import {
	StatusTray,
	type StatusTrayFacts,
} from "@/features/session/components/status-tray";
import { SubagentPane } from "@/features/session/components/subagent-pane";
import { SubagentsPanel } from "@/features/session/components/subagents-panel";
import type { SupplementClient } from "@/features/session/components/supplement-block";
import { TodosPanel } from "@/features/session/components/todos-panel";
import { TranscriptList as RawTranscriptList } from "@/features/session/components/transcript-list";
import { WorkingLine } from "@/features/session/components/working-line";
import { createComposerCompaction } from "@/features/session/composer-compaction";
import {
	sessionComposerErrorLine,
	sessionFolderControl,
	sessionRunSettings,
} from "@/features/session/composer-controls";
import { isRouteRefused } from "@/features/session/connection-view";
import { headerHealth, healthDetailKey } from "@/features/session/health";
import {
	headerSubtitle,
	remoteHealthDetail,
} from "@/features/session/health-copy";
import { useInlineReplies } from "@/features/session/inline-replies";
import { useKeyboardFrame } from "@/features/session/keyboard-frame";
import {
	initialLiveBarBridge,
	nextLiveBarBridge,
	sessionLiveBar,
	sessionWorkingRegion,
} from "@/features/session/live-bar";
import { useLiveTeamOwner } from "@/features/session/live-team";
import { outbox as relayOutbox } from "@/features/session/outbox";
import { rosterNeedsAttention } from "@/features/session/panels";
import { type PendingView, pendingView } from "@/features/session/pending";
import { usePendingEchoes } from "@/features/session/pending-echo";
import { collapsePendingTranscript } from "@/features/session/pending-layout";
import {
	projectSubagents,
	projectTodos,
	workingLine,
} from "@/features/session/projection";
import {
	type RecoveryFacts,
	recoveryBudget,
} from "@/features/session/recovery-budget";
import {
	remoteChip,
	remoteOwnerOnlyCopy,
	remotePendingView,
	sessionControlPolicy,
} from "@/features/session/remote-controls";
import { RemoteSessionGate } from "@/features/session/remote-session-gate";
import { sessionSupplementsAvailable } from "@/features/session/remote-supplements";
import { sessionChipLabels } from "@/features/session/session-chips";
import { useSkills } from "@/features/session/skills/use-skills";
import { parseSlashDraft, withModelCommand } from "@/features/session/slash";
import { sessionFactsFrom } from "@/features/session/state-marker";
import {
	openAgentTarget,
	splitChildFromHook,
} from "@/features/session/subagent-split-hook";
import { createScrollPresence } from "@/features/session/transcript-presence";
import { useAsksSheet } from "@/features/session/use-asks-sheet";
import { useCheckpoints } from "@/features/session/use-checkpoints";
import { useCompletionAck } from "@/features/session/use-completion-ack";
import { useComposer } from "@/features/session/use-composer";
import {
	coldComposer,
	useComposerPrewarm,
} from "@/features/session/use-composer-prewarm";
import { useFind } from "@/features/session/use-find";
import { useInterruptedRetry } from "@/features/session/use-interrupted-retry";
import { useSessionOpenReceipt } from "@/features/session/use-open-receipt";
import { useSessionRuntime } from "@/features/session/use-session";
import { useSessionNotificationsRead } from "@/features/session/use-session-notifications-read";
import {
	storedEfforts,
	useStoredModel,
} from "@/features/session/use-stored-model";
import {
	remoteConversationOf,
	sessionCapabilities,
	sessionSupplementClient,
} from "@/features/sessions/session-navigation";
import {
	isRemoteRow,
	remoteDeviceLabel,
} from "@/features/sessions/session-projection";
import { canAssignSessionTags } from "@/features/sessions/tags";
import { SessionTagsSheet } from "@/features/sessions/tags-sheet";
import {
	sessionTarget,
	useOpenTopLevel,
} from "@/features/sessions/top-level-navigation";
import { WorkspaceDrawerButton } from "@/features/sessions/workspace-drawer";
import { useWorkspaceDrawer } from "@/features/sessions/workspace-drawer-context";
import { t } from "@/i18n";
import { LOCATION_CONSENT_GATE } from "@/location/consent-model";
import { CONTROL, EMPTY, ROLE, SCREEN, STATE_MARKER, SURFACE } from "@/ui/a11y";
import {
	Chip,
	EmptyState,
	IconButton,
	Screen,
	Skeleton,
} from "@/ui/components";
import { PaneHeader, SplitView } from "@/ui/components/adaptive";
import { useChromeGlass } from "@/ui/components/chrome-surface";
import { Sheet } from "@/ui/components/sheet";
import { DrawerSwipeClaim } from "@/ui/drawer-swipe-claim";
import { useCompactChrome, useLayout } from "@/ui/layout";
import {
	COMPACT_COMPOSER_SHARE,
	COMPACT_OPEN_PANEL_SHARE,
	COMPACT_PENDING_SHARE,
	type ComposerBox,
	compactChromeShare,
	composerChromeKey,
	headerStacks,
	heldComposerLimit,
	type RegionKey,
	regionOrder,
	sameComposerBox,
	sessionStatusLayout,
	snapRegion,
	statusTrayVisible,
} from "@/ui/size-class";
import { useTextScale } from "@/ui/text-scale-provider";

/** Memoized transcript list at the session screen boundary so sibling screen
 *  updates (sheet toggles, header chrome, composer edits) do not re-run the
 *  transcript tree when its own props are unchanged, while direct callers and
 *  windowing test harnesses keep calling the un-memoized `RawTranscriptList`. */
const TranscriptList = memo(RawTranscriptList);

/** A chip's tap where the asks sheet cannot open. Stable at module scope so the
 *  host's identity memo (`useAskChipHostValue`) is not broken by a new function
 *  on every render. */
const NO_ASK_CHIP_OPEN = () => {};

/** The context-window fact, keyed as whole strings. The old inline version
 *  stitched `%` + "ctx"/"context" + "(est.)" onto a number, which no other
 *  language can order. `narrow` is the under-340 pt form (design round 2, D17:
 *  the full word wraps the activity band to two lines there). */
function contextFact(
	percent: number,
	narrow: boolean,
	estimate: boolean,
): string {
	if (narrow) {
		return estimate
			? t("mobile.session.tray.context_short_estimate", { percent })
			: t("mobile.session.tray.context_short", { percent });
	}
	return estimate
		? t("mobile.session.tray.context_estimate", { percent })
		: t("mobile.session.tray.context", { percent });
}

/**
 * The session view (`docs/ux/flows.md` F-6): the product's core screen.
 *
 * The column, top to bottom, is the spec's composition — header · status strip ·
 * transcript · todos · subagents · pending card · composer — and the ORDER is
 * load-bearing rather than incidental:
 *
 *  - The transcript takes the remaining space (`flex-1`) and the panels take what
 *    they need, because the transcript is the thing being read and a panel that
 *    grew would push it off screen.
 *  - The pending card sits directly above the composer and below the panels: it is
 *    the most prominent object on the screen because a question for the reader is
 *    the only thing that needs a decision, and it must be adjacent to the control
 *    that sends an answer.
 *  - The working line sits between the panels and the card, which is where the
 *    spec puts it ("a working line above the composer") and where it is legible
 *    whether or not the panels are open.
 *
 * **At most one panel is expanded**, held by one piece of state rather than by two
 * booleans: the v1 rule is that an expanded todos list AND an expanded subagent
 * roster together push the conversation off a phone screen, and two booleans can
 * express a state the rule forbids.
 */
export default function SessionRoute() {
	const { id, remote, owner, cloud } = useLocalSearchParams<{
		id: string;
		remote?: string;
		owner?: string;
		cloud?: string;
	}>();
	const row = useListState((state) =>
		state.sessions.find((session) => session.session_id === id),
	);
	const generation = useListState((state) => state.connectionGeneration);
	const { cloudGrant } = useConnection();
	const sawLiveList = useListState((state) => state.liveFrameAt !== null);
	// Keep a remote URL hint until the relay has supplied a list. Cached
	// locality cannot admit a recalled conversation through the remote gate.
	const isCloudRoute =
		(cloud as string | undefined) === "1" ||
		(typeof id === "string" && id.startsWith("cloud:")) ||
		(row !== undefined && isCloudListRow(row));
	const remoteRoute =
		(remote === "1" && !sawLiveList) || remoteConversationOf(row, remote);
	return (
		<RemoteSessionGate
			key={`${isCloudRoute ? `cloud:${cloudGrant?.generation ?? ""}` : generation}:${id}:${owner ?? ""}`}
			remote={remoteRoute && !isCloudRoute}
		>
			<Session isCloudRoute={isCloudRoute} />
		</RemoteSessionGate>
	);
}

function Session({ isCloudRoute }: { isCloudRoute: boolean }) {
	const { id, remote, owner, spotFallbackRate, spotSwitched, requestedMode } =
		useLocalSearchParams<{
			id: string;
			remote?: string;
			owner?: string;
			cloud?: string;
			spotFallbackRate?: string;
			spotSwitched?: string;
			requestedMode?: string;
		}>();
	/* Called for the SUBSCRIPTION only (as in move-sheet.tsx): this screen renders
	 *  `t()` copy and `remoteDeviceLabel`'s translated fallback at render time, and
	 *  nothing else re-renders it on a language frame — `DirectionRoot` above
	 *  re-renders, but its `children` element is unchanged, so React bails out. */
	const language = useLocaleFrame();
	const sessionId = typeof id === "string" ? bareCloudSessionId(id) : "";
	/* The header's tags come from the LIST frame, not the projection: the tag pair
	 *  is the listing's own field (`SessionSummary.tags`), and the projection
	 *  contract does not repeat it. The list stream carries it for every row the
	 *  relay knows, so a deep link settles as soon as its first frame arrives. */
	const listRow = useListState((state) =>
		isCloudRoute
			? undefined
			: state.sessions.find((row) => row.session_id === sessionId),
	);
	/* The agent picture's reference, off the same list row: the row is the
	 *  one place the contract publishes `agent_id` + `avatar_sha256`, so the
	 *  header needs no request of its own to know whether a picture exists. */
	const headerAvatarRef = listRow === undefined ? null : avatarRefOf(listRow);
	const router = useRouter();
	const openTopLevel = useOpenTopLevel();
	/* The header's tag line is a DISCLOSURE when this conversation is the local
	 *  one and the relay offers the routes: it opens the same sheet the list
	 *  row's menu does, fed by this same list frame. A remote row keeps the line
	 *  read-only — its store is another device's, and this phone has no route to
	 *  write it. One sheet, one write path; the alternative was a second state to
	 *  reconcile against the same SSE frame. */
	const [tagsOpen, setTagsOpen] = useState(false);

	const focused = useIsFocused();
	const { radientAccountId, cloudGrant } = useConnection();
	const delivery =
		isCloudRoute && cloudGrant?.current() ? deliveryFor(cloudGrant) : null;
	const slot = isCloudRoute
		? cloudSlot(sessionId, cloudGrant?.generation ?? "")
		: sessionId;
	const outbox = isCloudRoute ? delivery?.queue : relayOutbox;
	const { capacity: cloudCap, client: cloudClient } = useCloudCapacity();
	const bareId = sessionId;
	const runtime = useSessionRuntime(sessionId, focused, {
		cloud: isCloudRoute,
	});
	const spotNoticeScope = `${bareId}|${
		Array.isArray(spotFallbackRate)
			? (spotFallbackRate[0] ?? "")
			: (spotFallbackRate ?? "")
	}|${Array.isArray(spotSwitched) ? (spotSwitched[0] ?? "") : (spotSwitched ?? "")}`;
	const [dismissedSpotScope, setDismissedSpotScope] = useState<string | null>(
		null,
	);
	const spotNoticeDismissed = dismissedSpotScope === spotNoticeScope;
	const spotSessionRow = cloudSessionListStore((s) =>
		radientAccountId !== null && s.accountId === radientAccountId
			? s.sessions.find((r) => r.session_id === bareId)
			: undefined,
	);
	const spotSwitchRate = resolveSpotSwitchedNoticeRate({
		sessionId: bareId,
		requestedComputeMode: Array.isArray(requestedMode)
			? requestedMode[0]
			: requestedMode,
		spotSwitchedParam:
			(Array.isArray(spotSwitched) ? spotSwitched[0] : spotSwitched) === "1",
		spotFallbackRateParam: Array.isArray(spotFallbackRate)
			? spotFallbackRate[0]
			: spotFallbackRate,
		sessionComputeMode: spotSessionRow?.compute_mode,
		capacityFastRate: rateLineParams(cloudCap, "fast")?.rate ?? null,
		summaryPriceUsdPerHour:
			typeof spotSessionRow?.price_usd_per_hour === "string"
				? spotSessionRow.price_usd_per_hour
				: null,
	});
	const cloudPhase = isCloudRoute
		? normalizeCloudStatus(spotSessionRow?.status ?? "")
		: "";
	// A pending Cloud turn can still be interrupted. It is not executing
	// a tool, and must never enter the paired computer's approval workflow.
	const cloudWait =
		delivery && runtime.projection ? cloudWaitKind(runtime.projection) : null;
	const blockedOnCloud = cloudWait === "approval" || cloudWait === "response";
	const inlineStart = !blockedOnCloud && cloudPhase === "provisioning";
	// Every control and VoiceOver announcement reads the same verdict.
	const health = headerHealth(runtime.projection, runtime.link, isCloudRoute);
	const ended = health === "ended";
	const provisional = useStartup(null, sessionId, isCloudRoute);
	const provisionalEditor =
		provisional.coordinator === null
			? undefined
			: {
					draft: provisional.snapshot.draft.text,
					images: provisional.snapshot.draft.images,
					setDraft: (text: string) => provisional.setText(text),
					setImages: (
						next: PromptImage[] | ((current: PromptImage[]) => PromptImage[]),
					) => provisional.setImages(next),
				};
	/* The relay's capability block, off the same list frame the screen already reads
	 * below. Declared before the composer because the composer's mic gate needs it. */
	const relayCapabilities = useListState((state) => state.capabilities);
	/* Native open receipt (`features/session/open-receipt.ts`): mounting this
	 * route is the open's `routed` stamp (consuming the list row's click stamp).
	 * Parsed and painted are stamped from the stream and the transcript list;
	 * delivery is capability-gated and reads the admitted endpoints live, so a
	 * route admitted after mount still posts. Cloud routes are another backend
	 * and post nothing. */
	const openReceiptEndpoints = useRef(runtime.source.endpoints);
	openReceiptEndpoints.current = runtime.source.endpoints;
	useSessionOpenReceipt({
		sessionId: isCloudRoute || sessionId.length === 0 ? null : sessionId,
		capabilities: relayCapabilities,
		getEndpoints: () => openReceiptEndpoints.current,
	});
	const liveList = useListState(
		(state) => !state.stale && state.liveFrameAt !== null,
	);
	/* The live row wins over the route's `remote=1` once it exists, so a
	 *  conversation recalled to this computer while open stops being treated as
	 *  remote without a re-navigation (review round 1, R1-6). */
	const remoteConversation =
		!isCloudRoute && remoteConversationOf(listRow, remote);
	const checklist = useSessionChecklist(
		sessionId,
		runtime.source,
		focused && !remoteConversation && !isCloudRoute,
	);
	const localTeamOwner = useLiveTeamOwner(sessionId, runtime, "listed");
	const cloudSettings = useCloudSessionSettings(
		cloudClient,
		delivery ? radientAccountId : null,
		sessionId,
		runtime,
	);
	const teamOwner = isCloudRoute ? cloudSettings.teamOwner : localTeamOwner;
	const capabilities = useMemo(
		() =>
			sessionCapabilities(
				relayCapabilities,
				remoteConversation || isCloudRoute,
			),
		[relayCapabilities, remoteConversation, isCloudRoute],
	);
	/* Which controls this conversation may offer: everything for a local one; for
	 *  a remote one only the ops the relay forwards (`remote-controls.ts`, review
	 *  round 1 R1-1/U2). Read from the RAW relay block — `sessionCapabilities`
	 *  only strips STT. */
	const cloudCommandOps = cloudCap?.supported_command_ops;
	const controlPolicy = useMemo(
		() =>
			sessionControlPolicy(
				relayCapabilities,
				remoteConversation && !isCloudRoute,
				isCloudRoute,
				cloudCommandOps,
			),
		[relayCapabilities, remoteConversation, isCloudRoute, cloudCommandOps],
	);
	/* DISPLAY-ONLY owner name for the header and the honest boundary copy. It is
	 *  never passed to a transport; every request stays on the session-id route the
	 *  relay resolves and authorizes (review round 1, D1/U1). */
	// Cloud origin is never a mesh device owner: keep mesh `remoteChip` /
	// `owner_only` hints off cloud routes (M3, C8).
	const ownerLabel =
		!isCloudRoute && remoteConversation
			? remoteDeviceLabel(listRow ?? { owner_device: owner })
			: null;
	const cloudOwnerLabel = t("mobile.cloud_session.name");
	/* Whether the header may offer the assignment sheet at all: a LOCAL
	 *  conversation whose relay advertises the routes. It is computed once so the
	 *  header's presence and its press cannot disagree (review round 2, U8). The
	 *  capability test is the tested helper, never a second comparison; a remote
	 *  row stays read-only even when the relay offers the routes. */
	const tagsAssignable =
		listRow !== undefined &&
		!isRemoteRow(listRow) &&
		!isCloudRoute &&
		canAssignSessionTags(capabilities);
	const storedModel = useStoredModel({
		client: runtime.source.endpoints,
		sessionId,
		scopeKey: runtime.catalogueScope,
		projection: runtime.projection,
		ownership: isCloudRoute
			? `cloud:${radientAccountId ?? "account"}`
			: remoteConversation
				? `remote:${listRow?.owner_device ?? owner ?? "unknown"}`
				: "local",
		// Resume has no remote form: never route a cold remote choice through
		// the connected computer even if it advertises live model switching.
		enabled: !isCloudRoute && ended && ownerLabel === null,
		ended,
	});
	const liveTeamPicker = useLiveTeamPicker(teamOwner, {
		onSwitchStart: () => {
			// A new team attempt owns the composer error line: retire a stale
			// model/effort refusal (`chipError` derives from `settingsError`)
			// so a team failure is never hidden behind it (design D3).
			storedModel.clearSettingsError();
		},
	});
	/* The `$skill` licence for THIS conversation: the relay's top-level
	 *  `capabilities.skill_invocation` (absent = an older relay = no `$`), already
	 *  withheld for a remote conversation by `sessionCapabilities`. One value feeds
	 *  the tray, the catalogue fetch and the `expand_skills` flag, so they cannot
	 *  disagree. */
	const skillsAvailable = capabilities.skill_invocation?.available === true;
	// A real decision always owns the surface, including a minimized Ask
	// (and its free-form Other answer). Cards have no answer/approval API.
	const replies = useInlineReplies(
		JSON.stringify([
			sessionId,
			runtime.catalogueScope,
			remoteConversation,
			listRow?.owner_device ?? owner,
		]),
		runtime.entries,
		cloudWait !== null ||
			blockingPending(runtime.projection?.pending, runtime.projection?.asks) !==
				null ||
			outstandingAsks(runtime.projection?.asks).length > 0,
	);
	const reply = replies.editor;
	const runSettingsVisit = useRef({ sessionId, token: {} });
	if (runSettingsVisit.current.sessionId !== sessionId)
		runSettingsVisit.current = { sessionId, token: {} };
	const runSettingsToken = runSettingsVisit.current.token;
	const [runSettingsOwner, setRunSettingsOwner] = useState<object | null>(null);
	const openRunSettings = () => {
		if (runSettingsVisit.current.token === runSettingsToken)
			setRunSettingsOwner(runSettingsToken);
	};
	const runSettingsOpen = runSettingsOwner === runSettingsToken;
	const composer = useComposer({
		cloud: isCloudRoute ? { delivery, slot, starting: inlineStart } : undefined,
		onOpenModel: openRunSettings,
		reply,
		restoreReply: replies.restore,
		expandSkills: skillsAvailable,
		/* Only a `/word` the relay's catalogue names runs as a command; anything
		 * else leading with `/` is ordinary text (see `use-composer.ts`). */
		commands: runtime.commands,
		beforeSend: storedModel.prepare,
		/* A refused reopen disarms the stored-model hand-off (PR #466 MAJOR-1). */
		onSendFailed: storedModel.sendFailed,
		sessionId,
		source: runtime.source,
		streaming: runtime.streaming || blockedOnCloud,
		focused,
		/* A warm-cache frame is a picture, not a conversation: no send until the
		 *  first live frame replaces it (PR #246 R1). */
		cached: runtime.hydrated,
		awaitingVisit: runtime.awaitingVisit,
		attachmentVisit: runtime.attachmentVisit,
		canActOnVisit: runtime.canActOnVisit,
		/* The ended verdict comes FROM THE DOT (`headerHealth`), not
		 *  `projection.ended` alone: a history-only conversation (pid 0) is ended
		 *  too, and a send to either REOPENS it. */
		ended,
		capabilities,
		editor: provisionalEditor,
		/* A typed `/command` in a remote conversation whose relay does not forward
		 *  `slash` is refused here with the honest sentence instead of being sent
		 *  for a guaranteed `409 remote_unsupported`. */
		slashRefusal:
			ownerLabel !== null && !controlPolicy.allows("slash")
				? remoteOwnerOnlyCopy(ownerLabel)
				: null,
	});
	/* The `$skill` tray: catalogue fetched once per session, caret read from the
	 *  field, a pick rewrites only the token. A leading `/word` naming a held
	 *  command lists commands in the same tray; anything else falls through to
	 *  the `$skill` list (one caret, one list). */
	const replyBusy =
		!focused ||
		!runtime.turnActionsReady ||
		!composer.draftReady ||
		composer.sending ||
		composer.attaching ||
		composer.voice.phase !== "idle" ||
		!!composer.retained;
	const skills = useSkills({
		sessionId,
		endpoints: runtime.source.endpoints,
		available: !reply && skillsAvailable,
		text: composer.draft,
		setText: composer.setDraft,
		/* A leading `/word` lists the relay's commands in the same tray: gated by
		 * the conversation's own control policy, so a remote chat with no `slash`
		 * op lists nothing — and closed while an image is attached, because a
		 * `/word` caption with an image sends as a prompt, not a command. */
		commands:
			!reply && controlPolicy.allows("slash") && composer.images.length === 0
				? withModelCommand(runtime.commands)
				: [],
	});
	/* Retain the busy layout, not its authority: replacing the Stop branch
	 * moves the composer's menu under Stop. Only
	 * the accepted visit can send a session-scoped abort; warm-cache frames
	 * do not count as streaming and cannot reserve a Stop slot. */
	const abortSupported = controlPolicy.allows("abort");
	const stopAllowed = runtime.turnActionsReady && abortSupported;
	const stopInert =
		runtime.awaitingVisit && runtime.streaming && abortSupported;
	const stopMounted = stopAllowed || stopInert;
	const composerControls = useMemo(
		() =>
			stopMounted
				? composer.controls
				: { ...composer.controls, stopVisible: false },
		[composer.controls, stopMounted],
	);
	const asksAnswerable =
		runtime.turnActionsReady && controlPolicy.allows("ask_respond");
	/* What the reader just sent and the transcript does not carry yet, resolved by
	 *  command id against the rows (`pending-echo.ts`). */
	const pendingEchoes = usePendingEchoes(slot, runtime.entries);

	const supplementsAvailable = sessionSupplementsAvailable(
		capabilities,
		remoteConversation,
	);
	const sessionSupplements = useMemo(
		() => (supplementsAvailable ? runtime.supplements : {}),
		[supplementsAvailable, runtime.supplements],
	);

	/* The supplement block's host calls: one session-scoped client, built here
	 *  from the runtime so the list and the block never hold a relay client.
	 *  The ops are the relay's own command route (see `supplementCommand`). */
	const supplementClient = useMemo<SupplementClient>(
		() => ({
			loadDocument: runtime.loadSupplementDocument,
			loadFile: runtime.loadSupplementFile,
			loadSound: runtime.loadSupplementSound,
			command: runtime.supplementCommand,
			allowsCommand: (op) => controlPolicy.allows(`supplement_${op}`),
		}),
		[
			runtime.loadSupplementDocument,
			runtime.loadSupplementFile,
			runtime.loadSupplementSound,
			runtime.supplementCommand,
			controlPolicy,
		],
	);

	/** `null`, `"todos"` or `"subagents"`: one open panel at most. */
	const [openPanel, setOpenPanel] = useState<null | "todos" | "subagents">(
		null,
	);
	/** The compact status sheet. The tray's one row opens it; on a wide column
	 *  the panels stay inline, so this is never true there. */
	const [statusSheetOpen, setStatusSheetOpen] = useState(false);

	/** The run-settings sheet (model and effort, one sheet since issue #325)
	 *  and the read-only folder sheet behind the composer's two icons. */
	const [folderOpen, setFolderOpen] = useState(false);
	/* A refused `set_model`/`set_effort` (409 on a session that ended under the
	 *  sheet, a dropped route) was a silent `void` (review round 1, m1): the
	 *  chip kept its old value and nothing said why. It rides the composer's
	 *  own error line, as home's refused abort does; the next pick clears it. */
	/* Owned by `useStoredModel` (PR #350 U2) so it retires when the settings it
	 * names are applied; the screen only words it. */
	const chipError = isCloudRoute
		? cloudSettings.error
		: storedModel.settingsError === "model"
			? (storedModel.settingsErrorText ??
				t("mobile.session.chip.model_change_failed"))
			: storedModel.settingsError === "effort"
				? (storedModel.settingsErrorText ??
					t("mobile.session.chip.effort_change_failed"))
				: null;
	/** The composer's field, handed to the More sheet. */
	const composerFieldRef = useRef<TextInput | null>(null);
	/** The asks sheet's visibility. Opened only by the reader: the bar, a chip, the
	 *  More sheet's Questions row, or the arrival banner's Answer / a tapped ask
	 *  push (`ask-open-request.ts`). It never opens because a conversation was
	 *  entered or a question arrived (operator ruling 2026-12-17). A remote relay
	 *  that forwards no ask op must not open a sheet of answer controls (R1-1/U2). */
	const asksSheet = useAsksSheet({ sessionId, answerable: asksAnswerable });
	/* Stable so the memoised asks sheet is not re-rendered by a screen frame
	 * whose props did not otherwise change (the session route re-renders while
	 * the turn streams). */
	const openAskConversation = useCallback(
		(target: string) => {
			asksSheet.leave();
			openTopLevel(sessionTarget(target));
		},
		[asksSheet.leave, openTopLevel],
	);
	/* Close the sheet before pushing `/pair`: the asks sheet is a native modal,
	 * so a route pushed underneath it would stay hidden until dismissed. */
	const openPairPhone = useCallback(() => {
		asksSheet.close();
		router.push("/pair");
	}, [asksSheet.close, router]);
	const askPulse = useAskPulse(sessionId);
	/* "May be out of date" only after a real not-live grace (not on every cold
	 *  mount / hydrated frame), and the bar is pressable either way: a press while
	 *  the conversation is not live refreshes the asks and HOLDS the open until it
	 *  is (`ask-open-request`, 30 s), instead of doing nothing. */
	const askBarStale = useAskBarStale(focused && !runtime.turnActionsReady);
	/* The list stream's pill (spec §6) marks the bar too: a stream that is down, or
	 *  has stalled and not been refreshed, is the bar's "may be out of date". */
	const askPill = useAskPillReading();
	const askPillStale = useAskBarStale(askPill.kind !== "none");
	/* A cold mount (no projection yet) is not "old": the same grace as the others,
	 *  so the bar says nothing until the missing frame has lasted. */
	const askBarNoFrame = useAskBarStale(runtime.projection === null);
	const watchedAsks = useWatchedSessionAsks(sessionId);
	const refreshAsks = useCallback(() => askWatch.refresh(), []);
	const openAsksFromBar = useCallback(() => {
		if (asksAnswerable) {
			asksSheet.open();
			return;
		}
		void askWatch.refresh();
		requestAskOpen(sessionId, null, Date.now(), ASK_OPEN_PRESS_WAIT_MS);
	}, [asksAnswerable, asksSheet.open, sessionId]);
	const asksOpen = asksSheet.visible && asksAnswerable;

	/** The asks the sheet last READ (`GET /api/asks`). Kept for the ask-id chips
	 *  in the agent's prose: a WITHDRAWN ask leaves the frame when it settles and
	 *  the transcript draws no row for it, so this sheet's read is the only place
	 *  the app can learn its state (design: ask ids you can match). */
	const [sheetAskRows, setSheetAskRows] = useState<readonly PendingAsk[]>([]);

	/* The in-conversation find: its own session of state (which mode, query,
	 *  landed hit), over the frames this device holds. Declared here because the
	 *  header lever, the sheet, the bar, the transcript's wash/reveal and the
	 *  ack gate all read it. */
	const find = useFind({ sessionId, entries: runtime.entries });

	/* The transcript's checkpoint rail: one manifest read per conversation
	 *  (`GET /api/sessions/{id}/checkpoints`), polled while the relay says
	 *  `building`. The rail's marks come from the journal-derived manifest —
	 *  NEVER from `runtime.entries`, whose projection is a bounded tail window
	 *  and would silently mark only the tail. `loadedIds` is the one thing the
	 *  rail reads from the frames: it is how a frame can prove a mark is for a
	 *  row this device does NOT hold (`rail-deep`). */
	const checkpoints = useCheckpoints({
		sessionId,
		endpoints: isCloudRoute ? null : runtime.source.endpoints,
	});
	const loadedIds = useMemo(
		() => new Set(runtime.entries.map((entry) => entry.id)),
		[runtime.entries],
	);

	/**
	 * The transcript's scroll signal, owned HERE because its two consumers are
	 * siblings: the list reports into it and the checkpoint rail subscribes
	 * (`transcript-presence.ts` explains why it is not a state value — a flip here
	 * would re-render this whole screen, composer and panels included, twice per
	 * gesture). Created once per mounted screen and disposed with it, so a
	 * half-finished linger leaves no timer behind.
	 */
	const scrollPresence = useMemo(() => createScrollPresence(), []);
	useEffect(() => () => scrollPresence.dispose(), [scrollPresence]);
	/* The composer's scroll compaction: the transcript reports the reader's
	 *  gestures here and the Composer subscribes to the one boolean it yields
	 *  (`composer-compaction.ts`) — never React state at scroll rate. */
	const composerCompaction = useMemo(() => createComposerCompaction(), []);
	useEffect(() => () => composerCompaction.dispose(), [composerCompaction]);

	// Read the mounted marker at dispatch: React state can still hold the
	// preceding window's measurement when a sheet closes and a row unmounts.
	const anchorReader = useRef<AnchorReader | null>(null);
	const drawer = useWorkspaceDrawer();
	const completion = completionForView(attentionRecord(runtime.projection));

	const projection = runtime.projection;

	/* The ids THIS conversation can answer for, in the precedence the chips
	 *  document (`askChipFacts`): the live frame, then the transcript's own
	 *  receipts, then the sheet's read. Recomputed per frame because the frame is
	 *  the live reading; the CONTEXT it feeds is keyed by a signature instead, so
	 *  a frame that changes no id's state re-renders no chip. */
	const chipFacts = useMemo(
		() =>
			askChipFacts(
				{
					frame: projection?.asks,
					transcript: runtime.entries,
					settled: sheetAskRows,
				},
				sessionId,
			),
		[projection?.asks, runtime.entries, sheetAskRows, sessionId],
	);
	/* A chip's tap is a door only where the sheet can open (review round 1, m4a): a
	 *  relay that forwards no `ask_respond` has no answerable sheet (`asksOpen`),
	 *  so opening the controller would do nothing now and pop a sheet later if the
	 *  capability flipped. The chip still RESOLVES — its state word is true and
	 *  useful — it just does not act. */
	const chipHost = useAskChipHostValue(
		chipFacts,
		asksAnswerable ? asksSheet.openAt : NO_ASK_CHIP_OPEN,
	);

	/* The effort ladder, read once: the chip's availability and the sheet's rows are
	 * the same fact, and an empty ladder means the selected model has no effort
	 * control — a sheet with no rows and nothing to press is the dead-end modal the
	 * QA round found (Q3). */
	const storedPicker = !isCloudRoute && ended && ownerLabel === null;
	const pickerModels = isCloudRoute
		? cloudSettings.models
		: storedPicker
			? storedModel.models
			: runtime.models;
	const selectedModel =
		storedModel.pending?.model ??
		storedModel.optimisticModel ??
		pickerModels.find(
			(model) =>
				model.selector ===
					(projection?.model_selector || listRow?.model_label) ||
				`${model.provider}/${model.model_id}` ===
					(projection?.model_selector || listRow?.model_label) ||
				model.model_id === listRow?.model_label,
		) ??
		null;
	const effortLadder = isCloudRoute
		? cloudSettings.efforts
		: storedPicker
			? selectedModel === null
				? []
				: storedEfforts(selectedModel)
			: storedModel.optimisticModel !== null
				? storedEfforts(storedModel.optimisticModel)
				: (projection?.effort_ladder ?? []);

	const todos = useMemo(
		() => projectTodos(projection?.todos ?? []),
		[projection?.todos],
	);
	const subagents = useMemo(
		() => projectSubagents(projection?.subagents ?? []),
		[projection?.subagents],
	);
	// `null` in, `null` out: the working line exists only while the runtime names an
	// activity, and a placeholder projection would be this screen inventing one.
	const working = projection === null ? null : workingLine(projection);

	/* What the composer's chips can say, and whether they are still waiting.
	 *
	 * `connected` is deliberately first: a projection that HAS arrived is the truth
	 * about the session even if the stream later drops (stale beats blank), so a
	 * value is never replaced by `n/a` because the route failed afterwards. Only
	 * with nothing to show does the connection state decide, and `refused` means
	 * nothing is coming — a route with no origin, or a stream that never opened
	 * (review round 4, R8: the chips used to pulse "loading" for the life of the
	 * screen beside an empty state that said the session was not connected). */
	const chipConnection =
		projection !== null
			? ("connected" as const)
			: isRouteRefused({
						noRoute: runtime.source.reason === "no-route",
						error: runtime.error,
					})
				? ("unreachable" as const)
				: ("loading" as const);
	/* The projection first, the sessions-list row second: an ended or
	 *  never-started conversation is served a durable fold with no model or
	 *  effort, while the row still names what it last ran (TestFlight 578;
	 *  `session-chips.ts` carries the whole rule, including why an ended
	 *  session's chips defer their changes until Resume/Send). */
	const sessionChips = sessionChipLabels({
		projection,
		row: listRow ?? null,
		models: pickerModels,
		connection: chipConnection,
		ended,
	});
	const activeModelOverride =
		storedModel.pending?.model ?? storedModel.optimisticModel;
	if (activeModelOverride !== null) {
		const name = modelLabel(activeModelOverride);
		sessionChips.model = {
			kind: "value",
			text: name,
			accessibilityLabel: t("mobile.session.chip.model_label", { model: name }),
		};
	}
	if (storedPicker) {
		sessionChips.effort =
			effortLadder.length === 0
				? null
				: homeEffortChip({
						offer: {
							kind: "ladder",
							rungs: effortLadder,
							exact: selectedModel?.efforts !== undefined,
						},
						chosenEffort:
							storedModel.pending !== null
								? storedModel.pending.effort
								: effortLadder.includes(
											projection?.effort || listRow?.effort || "",
										)
									? projection?.effort || listRow?.effort || null
									: null,
						defaultEffort: null,
						catalogueLoading: storedModel.loading,
						connection: chipConnection,
					});
	} else if (storedModel.optimisticEffort !== null) {
		const effortText = effortLabel(storedModel.optimisticEffort);
		sessionChips.effort = {
			kind: "value",
			text: effortText,
			accessibilityLabel: t("mobile.session.chip.effort_label", {
				effort: effortText,
			}),
		};
	}
	/* A remote conversation keeps its model/effort VALUE visible but disabled
	 *  when the relay does not forward `set_model`/`set_effort` (R1-1/U2). */
	const chipLabels: { model: ComposerChip; effort: ComposerChip | null } =
		isCloudRoute
			? {
					model: remoteChip(
						sessionChips.model,
						cloudSettings.models.length > 0,
						cloudOwnerLabel,
					),
					effort:
						sessionChips.effort &&
						remoteChip(
							sessionChips.effort,
							cloudSettings.efforts.length > 0,
							cloudOwnerLabel,
						),
				}
			: ownerLabel === null
				? sessionChips
				: {
						model: remoteChip(
							sessionChips.model,
							!ended && controlPolicy.allows("set_model"),
							ownerLabel,
						),
						effort:
							sessionChips.effort === null
								? null
								: remoteChip(
										sessionChips.effort,
										!ended && controlPolicy.allows("set_effort"),
										ownerLabel,
									),
					};

	/* The folder this conversation runs in, for the composer's read-only folder
	 *  control: the projection's, else the list row's (a durable fold carries an
	 *  empty one — TestFlight 578, as the pending card's risk line reads it). */
	const sessionFolder = sessionFolderControl(
		projection?.cwd || listRow?.cwd || "",
	);
	/* What the run-settings sheet shows, from the same chips the composer's
	 *  control is named from (round 1 R1/R3; pure and tested). */
	const runSettings = sessionRunSettings({
		chips: chipLabels,
		ladder: effortLadder,
		ended,
		stored: storedPicker
			? {
					loading: storedModel.loading,
					failed: storedModel.failed,
					modelKnown: selectedModel !== null,
				}
			: null,
	});

	/* The strip exists when it has something true to say: a context read, or a
	 * roster. Not before — an empty band on every session is noise, and a band
	 * showing `—` for an unknown number is worse than the noise. */
	const hasStatus =
		(projection?.context_tokens != null &&
			projection?.context_window != null &&
			projection.context_window > 0) ||
		subagents.total > 0;

	/* The legacy ask-mirror rule (design §4, client rule N3): once `asks` is
	 *  present, a `pending` card of `kind == "ask"` is one of those rows mirrored
	 *  for old clients and must be IGNORED here — rendering both would draw the
	 *  same ask twice and collect a second answer. Approvals are unaffected. */
	/* A saved or retained approval may already be answered on the desktop.
	 * Wait for this visit's accepted projection before offering a decision. */
	const pending =
		!isCloudRoute && runtime.turnActionsReady
			? blockingPending(projection?.pending ?? null, projection?.asks)
			: null;

	/* The one error line the composer paints (a blocking ask suppresses it; then
	 * the composer's own error, a failed team switch, a refused model/effort
	 * pick). A composer notice yields to it — never a green wash over a red
	 * line (design D3). A model switch never paints a success line: touch
	 * feedback on the tap and the confirmed model chip are its acknowledgement. */
	const composerErrorLine = sessionComposerErrorLine({
		pending,
		composerError: composer.error,
		chipError,
		teamError: liveTeamPicker.error,
	});
	const composerNotice = composerErrorLine !== null ? null : composer.notice;

	/* The header dot's sheet + the session menu, held here (not in the control) so
	 *  the acceptance line survives the sheet closing, and so the `S5/health-sheet`
	 *  marker and the sheet it claims cannot disagree. */
	const [healthSheetOpen, setHealthSheetOpen] = useState(false);
	const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
	/* Focus goes back to the header control when its sheet closes (UX U10). */
	const healthControlRef = useRef<View | null>(null);

	const routeKey = useRoute().key;
	const listGeneration = useListState((state) => state.connectionGeneration);
	const drawerVisit = useListState((state) =>
		state.drawerVisit?.routeKey === routeKey &&
		state.drawerVisit.sessionId === sessionId
			? state.drawerVisit
			: null,
	);
	/* Passive reads require a visible end. An explicit selection is scoped
	 *  to this exact route and reply; both need a live, uncovered visit.
	 *  A sheet (models, effort, asks, slash) or either panel counts as
	 *  `blocked`, exactly like the web's gate list — a completion behind an
	 *  overlay has not been read. The marker measures bounds, not occlusion, so this set
	 *  is its ONLY occlusion channel; it lives in `overlaysBlocked`, and a test
	 *  walks it (review round 2, R2-2). */
	const sessionViewBlocked =
		!runtime.turnActionsReady ||
		runtime.content === "loading" ||
		runtime.content === "disconnected" ||
		remoteConversation ||
		drawer.visible ||
		healthSheetOpen ||
		sessionMenuOpen ||
		statusSheetOpen ||
		tagsOpen ||
		liveTeamPicker.visible ||
		overlaysBlocked({
			runSettings: runSettingsOpen,
			folder: folderOpen,
			panel: openPanel !== null,
			asks: asksOpen,
			find: find.sheetOpen,
			findBar: find.barVisible,
		});
	useCompletionAck({
		sessionId,
		drawer: {
			list: listStore,
			generation: listGeneration,
			routeKey,
			visit: drawerVisit,
		},
		endpoints: runtime.source.endpoints,
		projection: runtime.projection,
		entries: runtime.entries,
		anchorReader,
		// A cached projection, another device or a covered screen is not a view.
		blocked: sessionViewBlocked,
	});
	/* Passive notice items (`notifications.db`) also converge on view, with
	 * revision tokens under a frozen boundary — separate from the evidence-
	 * gated `attention.db` completion receipt above, and never touching asks. */
	useSessionNotificationsRead({
		sessionId,
		endpoints: runtime.source.endpoints,
		generation: listGeneration,
		routeKey,
		agentUnreadAtMs: listRow?.agent_unread_at_ms,
		agentUrgentAtMs: listRow?.agent_urgent_at_ms,
		blocked: sessionViewBlocked,
		list: listStore,
	});

	/* The state markers the design audit reads, from the same facts the screen renders
	 *  from — a marker is a claim about the state the reader is in, so it may only be
	 *  emitted for a fact that is TRUE. Memoised because this is the route a reader
	 *  types into: the facts walk the transcript to find a fenced row, and re-walking
	 *  it on every keystroke is work the composer's re-render would pay for. */
	const stateFacts = useMemo(
		() =>
			sessionFactsFrom({
				projection,
				streaming: runtime.streaming,
				error: runtime.error !== null,
				entries: runtime.entries,
				subagents: subagents.total,
				/* The composer's own gate, not a second reading of
				 * `capabilities.stt`: a marker may only claim what the control
				 * actually rendered, so both must come from one decision. */
				micVisible: composer.voice.micVisible,
				/* The supplement facts the markers affirm (`S5/supplement-*` cells):
				 * the same reader the list renders from, so a marker can never claim a
				 * state the visible block does not show. */
				supplements: sessionSupplements,
				supplementPid: runtime.projectionPid,
				/* The dot's verdict, from the same call the dot renders — so the
				 * `S5/health-quiet` marker cannot claim a yellow the header is not
				 * showing. */
				health,
				healthSheetOpen,
			}),
		[
			projection,
			runtime.streaming,
			runtime.error,
			runtime.entries,
			sessionSupplements,
			runtime.projectionPid,
			subagents.total,
			composer.voice.micVisible,
			health,
			healthSheetOpen,
		],
	);
	/* One definition of `aborted`, used by the marker and by the resume affordance.
	 *  Two copies of this predicate is how the copy a reader sees and the copy a cell
	 *  is measured by drift apart (`state-marker.ts` § `sessionFactsFrom`). */
	const interruptedRetry = useInterruptedRetry(
		projection,
		runtime.turnActionsReady,
		stateFacts.aborted,
	);

	// An idle but live process needs no standby. Only a local waking prompt
	// can claim one; the same visit fence as Send excludes cache-only frames.
	useComposerPrewarm({
		client: runtime.source.endpoints,
		capabilities,
		eligible:
			liveList &&
			coldComposer(ended, listRow) &&
			focused &&
			!drawer.visible &&
			!remoteConversation &&
			!reply &&
			!runtime.streaming &&
			!composer.sending &&
			runtime.canActOnVisit("ended-prompt"),
		editor: composer.draftReady
			? (provisional.coordinator ?? runSettingsToken)
			: null,
		// The private editor becomes ready with its restored baseline. A shared
		// coordinator can still receive optional recovery after that point.
		draftEdited:
			provisional.coordinator?.hasDraftEdits() ?? composer.draftReady,
		draft: composer.draft,
		imageCount: composer.images.length,
		voicePhase: composer.voice.phase,
	});
	const resume = useResume(sessionId, ended, storedModel.resume);
	/* Resume is a connected-computer route with no remote form in v1; offered only
	 *  when the relay advertises it for this conversation (always, for local). */
	const resumeOffered = ended && controlPolicy.allows("resume");
	/* A remote approval/ask whose answer op is not forwarded keeps its card but
	 *  loses its controls, with one sentence naming where to answer (R1-1/U2). */
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `remotePendingView` reads t() live into boundarySentence, so the callback and `pendingViewProps` memo must re-run
	const remotePendingViewFor = useCallback(
		(view: PendingView) =>
			ownerLabel === null
				? view
				: remotePendingView(view, controlPolicy, ownerLabel),
		[controlPolicy, ownerLabel, language],
	);

	const pendingViewProps = useMemo(
		() =>
			pending === null
				? null
				: remotePendingViewFor(
						pendingView({
							pending,
							sessionKind: projection?.kind ?? "",
							ended: projection?.ended === true,
							pendingCount: projection?.pending_count ?? 1,
							// The computer's name is not known on this route (the route profile is
							// the connection layer's, and a hostname is not a name a reader uses), so
							// the risk sentence falls back to the working directory, which is the
							// more useful of the two for "where will this run".
							computerLabel: "",
							/* The row's cwd backs a durable fold's empty one (TestFlight
							 *  578: the drawer named the folder the screen did not). */
							cwd: projection?.cwd || listRow?.cwd || "",
						}),
					),
		[
			remotePendingViewFor,
			pending,
			projection?.kind,
			projection?.ended,
			projection?.pending_count,
			projection?.cwd,
			listRow?.cwd,
		],
	);

	/* THE CHILD BESIDE THE CONVERSATION (`docs/SUBAGENT_COMPOSER.md` §6). On a
	 *  screen with room for two panes (`layout.split`: width AND height) a tapped
	 *  child opens in a half-width pane next to the parent's transcript and
	 *  composer — the operator's "equal size composer, same details, in the
	 *  separate trajectory but split in the view" — and the "panels stack inside
	 *  the measure" decision above is revisited here on purpose: it predates a
	 *  second composer. A phone keeps the push. The selected child is this
	 *  screen's state, not a route: closing the pane is a tap, not a Back. A
	 *  `resumed` ack re-keys it to the child's new canonical id (§3.5). */
	const layout = useLayout();
	const [splitChild, setSplitChild] = useState<string | null>(
		// The capture's hook (`lo-subagent`), else nothing selected.
		splitChildFromHook,
	);
	const splitOpen = layout.split && splitChild !== null;
	const openAgent = useCallback(
		(jobId: string) => {
			const target = openAgentTarget(layout.split, sessionId, jobId);
			if (target.kind === "split") setSplitChild(target.jobId);
			else router.push(target.href);
		},
		[router, sessionId, layout.split],
	);
	const closeSplitChild = useCallback(() => setSplitChild(null), []);
	/* The row's MEASURED width, not the window's: the split halves what this
	 *  screen actually has (a drawer overlap or a wider chrome is not ours to
	 *  halve). `null` until the first layout, when the window stands in. */
	const [splitRowWidth, setSplitRowWidth] = useState<number | null>(null);
	const reKeySplitChild = useCallback(
		(next: string) => setSplitChild(next),
		[],
	);

	/* The video player is a PUSHED ROUTE, never an inline player: the
	 * transcript recycles rows (FlatList) and playback must outlive a recycle —
	 * the design's own flow, "receipt row → tap → player screen". The route
	 * takes the entry id and the artifact's video index; the bytes resolve
	 * there, so a recycled row costs nothing and no loop lives in the list. */
	const openVideo = useCallback(
		(entryId: string, index: number) => {
			router.push({
				pathname: "/session/[id]/video",
				params: { id: sessionId, entry: entryId, i: String(index) },
			});
		},
		[router, sessionId],
	);

	const title =
		projection?.conversation_name ||
		(isCloudRoute ? spotSessionRow?.title : "") ||
		"";
	const { width: viewportWidth, height: viewportHeight } =
		useWindowDimensions();
	/* Short landscape only, and decided from the SCREEN's orientation so a keyboard-
	 *  shortened portrait window never takes this branch (`compactChromeFor`). */
	const compact = useCompactChrome();
	/* ONE decision, three consumers (tray, sheet, inline region), so the surfaces
	 * cannot disagree — see `sessionStatusLayout`. `phone` is a WIDTH question, not
	 * `compact`: gating on `compact` left the old task/subagent bands on portrait
	 * phones, which is exactly what D2 fixed. */
	const { tray, inlineSecondary, statusSheet } = sessionStatusLayout(
		viewportWidth,
		compact,
	);
	const { effectiveScale } = useTextScale();
	/* The composer and the chips above it share one fill decision (glass on iOS 26,
	 *  solid otherwise), so a capsule never reads as glass beside a solid shell. */
	const chromeGlass = useChromeGlass();
	/* The composer pays the bottom inset itself (record §2.2); `Screen` pays none
	 *  on this non-scrolling screen. */
	const insets = useSafeAreaInsets();
	/* The secondary region's own scroller, and what it needs to behave: each child's
	 *  measured height and offset (so the closed region can be cut on a ROW boundary and
	 *  an opened panel can be scrolled to its header). `null` heights mean "not measured
	 *  yet", and the region then uses its plain cap for one frame. */
	const regionRef = useRef<ScrollView | null>(null);
	/* The composer's top in WINDOW coordinates, for `composerLimit`: portrait has no
	 *  short-landscape budget, and this is the only honest ceiling for a long draft at
	 *  large text (design recheck D-c). The COMPOSER measures itself — wrapping it
	 *  would reparent the field, which the footer contract forbids. */
	const [composerBox, setComposerBoxState] = useState<ComposerBox | null>(null);
	/* The keyboard frame the composer lifts by, from the SAME store
	 *  (`keyboard-frame.ts`). The ceiling is measured against the visible height
	 *  `window - overlap`: `useWindowDimensions()` keeps the full window while the
	 *  iOS (and edge-to-edge Android) keyboard is up, so capping against it let the
	 *  composer's controls row run under the keyboard (TestFlight 753). */
	const keyboardOverlap = useKeyboardFrame().overlap;
	/* The transcript's measured height: room a composer bound by a stale top
	 *  may still take (TestFlight 836, see `heldComposerLimit`). */
	const [transcriptSlack, setTranscriptSlack] = useState(0);
	/* THE SLACK HELD THROUGH A LIFT (PR #230 review round 2, M2). While the
	 *  composer lifts it does not publish, so `composerBox.top` is frozen at the
	 *  last settled layout; the transcript's `onLayout` keeps firing on every
	 *  pass of the animated margin, and its height depends on the composer's
	 *  own painted height. Pairing that fresh slack with the frozen top made the
	 *  ceiling an output of itself (a capped composer alternated by up to
	 *  ~240 pt, e.g. the paste prompt's hide and re-show). So the slack is
	 *  frozen at the value it had when the lift began, and released when the
	 *  composer publishes the settled box (`onLift(false)`), which brings a top
	 *  and a slack from the same layout back together. No threshold: the
	 *  composer says when the pair is out of step. */
	const transcriptSlackRef = useRef(0);
	const [liftSlack, setLiftSlack] = useState<number | null>(null);
	const onComposerLift = useCallback((lifting: boolean) => {
		setLiftSlack((held) =>
			lifting ? (held ?? transcriptSlackRef.current) : null,
		);
	}, []);
	/* An unchanged measurement is not a new state (perf audit P15). The composer
	 *  publishes a FRESH `{top, height, capped}` on every layout pass and every
	 *  measure-key change, and a fresh object re-rendered this whole screen even
	 *  when all three numbers were the ones it already held. The guard is the
	 *  comparison only: what is measured and when is the composer's and
	 *  unchanged, so `composerLimit`'s input still never depends on its output. */
	/* The box is tagged with the window it was measured in, and the callback is
	 *  keyed on that window: a resize (rotation, the Android resizing keyboard, a
	 *  browser window) makes the held box a measurement of a window that is gone,
	 *  which `heldComposerLimit` ignores, and the new callback identity makes the
	 *  composer measure again in this one (UX #211 U1: a stale `top` collapsed the
	 *  composer to one control and a failed send then showed nothing). A late
	 *  native `measureInWindow` answer from before the resize carries the old
	 *  window in its closure and is discarded the same way. */
	const setComposerBox = useCallback(
		(measured: {
			top: number;
			height: number;
			capped: boolean;
			keyboardOverlap: number;
		}) => {
			const next: ComposerBox = { ...measured, viewportWidth, viewportHeight };
			setComposerBoxState((previous) =>
				sameComposerBox(previous, next) ? previous : next,
			);
		},
		[viewportWidth, viewportHeight],
	);
	const regionLayout = useRef<
		Partial<Record<RegionKey, { y: number; h: number }>>
	>({});
	/* Whether the region is scrolled to its end: the cue below it says there is MORE
	 *  and must go away once there is not. */
	/* The cue's own height, reserved out of the closed cap. Its slot and the Close bar
	 * stay constant while open, so the strict bottom test is safe: neither showing nor
	 * hiding a cue changes the viewport we are comparing to the content. */
	const cueReserve = Math.round(19 * effectiveScale);
	const [regionAtBottom, setRegionAtBottom] = useState(false);
	const [recoveryFacts, setRecoveryFacts] = useState<RecoveryFacts>({});
	const measureRecovery = useCallback(
		(key: keyof RecoveryFacts, value: number) => {
			if (!Number.isFinite(value) || value < 0) return;
			setRecoveryFacts((previous) =>
				previous[key] === value ? previous : { ...previous, [key]: value },
			);
		},
		[],
	);
	const pendingRecovery =
		pendingViewProps !== null && runtime.connection.id !== null;
	const recoveryAllocation = recoveryBudget(recoveryFacts);
	const [pendingAvailableHeight, setPendingAvailableHeight] =
		useState<number>();
	/* The region's last scroll offset and viewport, kept in refs so a CONTENT change
	 *  (a row appears, a roster changes) can re-derive "at the bottom" without waiting
	 *  for a scroll that never comes (reviewer m3: the flag went stale and hid the cue
	 *  while rows were below). */
	const regionScrollRef = useRef({ y: 0, viewport: 0 });
	const [regionHeights, setRegionHeights] = useState<
		Partial<Record<RegionKey, number>>
	>({});
	/* The same predicate `Screen` stacks on (it passes no `stackBelowWidth`
	 *  here), so the title's line clamp agrees with the row it is drawn in:
	 *  stacked, the control draws two lines (review M1). Compact never stacks. */
	const headerStacked = !compact && headerStacks(effectiveScale, viewportWidth);
	/* The agent picture is a mark of the TITLE's line, not of the chrome. Inline it
	 *  is the last item of the leading cluster and the title follows it; stacked, the
	 *  leading cluster moves to its own row above the title, so leaving it there
	 *  stranded a 28 pt disc between the back control and search while the health dot
	 *  — the state marker it belongs beside — sat at the far left of the title line
	 *  (design review round 1, D1). It renders in exactly ONE of the two places: two
	 *  mounts would be two elements under one test id and two hooks racing to paint
	 *  the same picture. Which one is `Screen`'s own stacking decision, so the two
	 *  cannot disagree. */
	const agentAvatar = (
		<HeaderAgentAvatar
			avatarRef={headerAvatarRef}
			testID={CONTROL.sessionAgentAvatar}
		/>
	);
	/* The name goes to the header whole: since #210 the header measures by layout
	 *  (a tail ellipsis on the line it actually has), and the character budgets
	 *  that used to middle-truncate it here are identities kept only for callers
	 *  not yet migrated (`features/session/header.ts`). */
	const headerTitle =
		title.length > 0 ? title : t("mobile.session.fallback_name");

	/* The panels, in one place: they sit between the transcript and the composer.
	 * One panel at a time, because a phone's column has room for one and a tablet's is
	 * still one column (`src/ui/column.ts`). */
	const todosPanel = (
		<TodosPanel
			testID={SURFACE.todosPanel}
			todos={todos}
			open={statusSheet ? statusSheetOpen : openPanel === "todos"}
			onToggle={() =>
				statusSheet || openPanel !== "todos" ? undefined : setOpenPanel(null)
			}
			heldShut={pending !== null}
			compact={compact}
		/>
	);
	const subagentsPanel = (
		<SubagentsPanel
			testID={SURFACE.subagentsPanel}
			subagents={subagents}
			viewportHeight={viewportHeight}
			compact={compact}
			open={statusSheet ? statusSheetOpen : openPanel === "subagents"}
			onToggle={() =>
				statusSheet || openPanel !== "subagents"
					? undefined
					: setOpenPanel(null)
			}
			onOpenAgent={openAgent}
		/>
	);
	const workingLineView =
		working !== null ? (
			<WorkingLine
				activity={working.activity}
				startedS={working.startedS}
				compact={compact}
				testID={SURFACE.sessionWorkingLine}
			/>
		) : null;

	const onBannerAction = useCallback(
		(action: { kind: string }) => {
			if (action.kind === "retry") runtime.reload();
			// A sign-in and a console link are the route screens' work; this
			// screen has nowhere to put a credential field, so it sends the
			// reader to the screen that owns it rather than failing silently.
			if (action.kind === "sign-in") router.push("/welcome");
			if (action.kind === "console") router.push("/tunnels");
		},
		[runtime.reload, router],
	);
	const connectionBanner = useMemo(
		() => (
			<ConnectionBanner
				view={runtime.connection}
				lastFrameAt={runtime.lastFrameAt}
				onAction={onBannerAction}
			/>
		),
		[runtime.connection, runtime.lastFrameAt, onBannerAction],
	);

	// One notice owner: pending bodies already have a readable floor, whereas
	// another list viewport cannot fit beside the pinned decision/composer.
	// Provisioning is progress for the submitted prompt, not a pinned alert.
	// Only actionable refusals and billing controls belong in the dock.
	const cloudStatus = useMemo(
		() =>
			isCloudRoute ? (
				<CloudSessionBanner
					sessionId={bareId}
					visible={isCloudRoute}
					onSpotFallbackTap={() => setDismissedSpotScope(spotNoticeScope)}
				/>
			) : null,
		[bareId, isCloudRoute, spotNoticeScope],
	);
	const transcriptNotice = useMemo(
		() =>
			pendingRecovery ? undefined : (
				<>
					{connectionBanner}
					<RemoteFeatureNotice
						remote={remoteConversation && !supplementsAvailable}
					/>
				</>
			),
		[
			pendingRecovery,
			connectionBanner,
			remoteConversation,
			supplementsAvailable,
		],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a re-render trigger for `t()`.
	const transcriptEmpty = useMemo(
		() =>
			pendingEchoes.length > 0 || inlineStart ? null : (
				<EmptyState
					headline={t("mobile.session.empty.headline")}
					next={t("mobile.session.empty.next")}
					testID={SURFACE.sessionTranscriptEmpty}
				/>
			),
		[pendingEchoes.length, inlineStart, language],
	);
	const resolvedSupplementClient = useMemo(
		() =>
			sessionSupplementClient(
				remoteConversation || isCloudRoute,
				supplementClient,
				capabilities,
			),
		[remoteConversation, isCloudRoute, supplementClient, capabilities],
	);
	/* The pending rows sit after the last real row, inside the scroller: at the
	 *  transcript's edge, under the bottom fade like any row, with nothing below
	 *  them but the pinned working line and the dock. Memoised so the list's
	 *  footer memo changes only when an echo does, never per streamed frame
	 *  (`usePendingEchoes` keeps the array stable across frames). */
	/* The outbox owns at most one send per session, so its actions are keyed by
	 *  the session; the row's command id is not needed to address it. */
	const outboxRetry = useCallback(() => outbox?.retryNow(slot), [outbox, slot]);
	const outboxDiscard = useCallback(() => {
		void outbox?.discard(slot);
	}, [outbox, slot]);
	/* THE TURN'S ONE LIVE INDICATOR on a phone or a tablet. The phone's working line
	 *  is gone from the column (#425: a second spinner beside the turn bar was the
	 *  duplicate) and the tablet's inline one yields while this asks (`regionNodes`
	 *  below), so the transcript's own turn bar is the carrier, and the list adds the
	 *  same `LiveTurnBar` in the gaps no row carries it (the first-token wait, prose
	 *  that declared calls not yet sent, and the send-to-stream gap — waking an ended
	 *  session included — which wears plain "Thinking" with no label swap, operator
	 *  2026-12-25). Who asks, and when, is `sessionLiveBar`. */
	const liveBarStartedS = working?.startedS ?? null;
	const noDecisionPending = pendingViewProps === null && !blockedOnCloud;
	/* Bridge the send's healthy echo to its projected user row until `streaming`
	 * carries the turn. React's render-time state adjustment (never an effect)
	 * applies it before paint, so `LiveTurnBar` never unmounts for a frame; the
	 * transition returns `prev` by reference when unchanged, so it cannot loop.
	 * `sawWake` lets an ended session's first wake stay `ended` on the header dot
	 * (even past ACK + user row) without dropping `Thinking`, while `sawWake &&
	 * ended` disarms only on an ended-AGAIN transition; `sawStreaming` hands over
	 * to the stream permanently for that send. The composer's raw `sending` flag
	 * is NOT used: it also lights for non-turn slash commands (`/help`, `/model`). */
	const [bridgeState, setBridgeState] = useState(() =>
		initialLiveBarBridge(sessionId, projection?.stop_reason ?? "", ended),
	);
	const nextBridge = nextLiveBarBridge(bridgeState, {
		sessionId,
		echoes: pendingEchoes,
		streaming: runtime.streaming,
		stopReason: projection?.stop_reason ?? "",
		ended,
		error: composer.error !== null,
		entries: runtime.entries,
	});
	if (nextBridge !== bridgeState) setBridgeState(nextBridge);
	// The create request ID and the runner's opening row ID can differ.
	// Keep the same normal turn bar through that handoff, not a setup card.
	const bridgeUnanswered = nextBridge.active;
	const cloudWaiting =
		isCloudRoute &&
		!runtime.streaming &&
		(cloudPhase === "running" || !cloudPhase) &&
		!projection?.stop_reason &&
		!composer.error &&
		(bridgeUnanswered ||
			(requestedMode && runtime.entries.at(-1)?.kind === "user"));
	const preRunLabel = inlineStart
		? t("mobile.cloud_session.starting.title").replace(/(?:…|\.{3})$/u, "")
		: cloudWaiting
			? t("mobile.asks.state.open")
			: null;
	const liveBar = useMemo(
		() =>
			preRunLabel && noDecisionPending
				? {
						label: preRunLabel,
						suppressElapsed: true,
						unanswered: true,
						testID: inlineStart
							? SURFACE.cloudSessionStarting
							: SURFACE.liveTurnBar,
					}
				: sessionLiveBar({
						compact,
						streaming: runtime.streaming,
						unanswered: !isCloudRoute && bridgeUnanswered,
						decisionPending: !noDecisionPending,
						startedS: liveBarStartedS,
						testID: SURFACE.liveTurnBar,
					}),
		[
			compact,
			isCloudRoute,
			inlineStart,
			preRunLabel,
			runtime.streaming,
			bridgeUnanswered,
			noDecisionPending,
			liveBarStartedS,
		],
	);
	const pendingRows = useMemo(
		() =>
			pendingEchoes.length === 0 ? null : (
				<PendingEchoRows
					echoes={pendingEchoes}
					streaming={runtime.streaming}
					onPutBack={composer.putBack}
					onOutboxRetry={outboxRetry}
					onOutboxDiscard={outboxDiscard}
					/* The echo's own images are seeded under this loader so the
					 *  settled row paints them on its first frame (TestFlight 906). */
					loadImage={runtime.loadImage}
				/>
			),
		[
			pendingEchoes,
			runtime.streaming,
			composer.putBack,
			runtime.loadImage,
			outboxRetry,
			outboxDiscard,
		],
	);
	const transcript =
		runtime.content === "disconnected" ? (
			<ScrollView
				className="flex-1 min-h-0"
				contentContainerStyle={{ flexGrow: 1 }}
			>
				<EmptyState
					headline={t("mobile.session.not_connected.headline")}
					next={t("mobile.session.not_connected.next")}
					testID={EMPTY.session}
				/>
				{transcriptNotice}
			</ScrollView>
		) : runtime.content === "recovery" ? (
			// With no owned frame, recovery is the content, not a fake empty chat.
			// Its entire notice and action scroll together at enlarged text sizes;
			// the pinned composer cannot paint over required recovery guidance.
			<ScrollView
				className="flex-1 min-h-0"
				contentContainerStyle={{ flexGrow: 1 }}
			>
				{transcriptNotice}
			</ScrollView>
		) : runtime.content === "loading" &&
			!(isCloudRoute && pendingEchoes.length > 0) ? (
			// Loading is a skeleton, never a spinner over a blank column: the three bars
			// reserve the shape the transcript will take. `flex-1` is load-bearing and not
			// cosmetic (design round D18): the transcript branch is a `FlatList`, which
			// fills the column, and a plain wrapper let the column's surplus land BELOW the
			// loading bars — measured at 200 % text, the composer's content ended 39 % of
			// the way down the screen here against 99 % in `empty`/`populated`. A composer
			// floating mid-screen is the first thing a reader notices.
			runtime.connection.id === null ? (
				<View className="flex-1 px-4 pt-3">
					<Skeleton lines={3} testID={SURFACE.sessionLoading} />
				</View>
			) : (
				<ScrollView
					className="flex-1 min-h-0"
					contentContainerStyle={{ flexGrow: 1 }}
				>
					<View className="px-4 pt-3">
						<Skeleton lines={3} testID={SURFACE.sessionLoading} />
					</View>
					{transcriptNotice}
				</ScrollView>
			)
		) : (
			/* The rail overlays the transcript's own area — its `flex-1` wrapper
			 *  is what bounds the column to the transcript (the parent spans the
			 *  panels and composer too), and the rail itself is ABSOLUTE, so it
			 *  takes no layout width from the rows (the defect the web client's
			 *  two-pane rail once was). */
			<View
				className="flex-1 min-h-0"
				// Keep the list mounted (and its historical offset), but do not show a 17 pt
				// message sliver above an ask. The decision owns this short window (D22).
				// During recovery the one notice is in PendingCard's existing body,
				// so this list can yield in every orientation without hiding recovery.
				style={
					collapsePendingTranscript(
						compact || pendingRecovery,
						pendingViewProps !== null,
						pendingRecovery ? null : runtime.connection.id,
					)
						? { height: 0, flex: 0, overflow: "hidden" }
						: undefined
				}
			>
				<InlineReplyHost.Provider value={{ replies, busy: replyBusy }}>
					<ChecklistContext.Provider value={checklist}>
						<AskChipDrawnContext.Provider value>
							<AskChipHostContext.Provider value={chipHost}>
								<SessionMentionHost currentSessionId={sessionId}>
									<TranscriptList
										testID={SURFACE.sessionTranscript}
										sessionId={sessionId}
										cwd={projection?.cwd || listRow?.cwd || ""}
										entries={runtime.entries}
										loadOlder={runtime.loadOlder}
										healHistory={runtime.healHistory}
										retryHistory={runtime.retryHistory}
										historyErrorScope={runtime.historyErrorScope}
										loadingOlder={runtime.loadingOlder}
										hasOlder={runtime.hasOlder}
										olderFillReady={runtime.olderFillReady}
										historyError={runtime.historyError}
										historyGap={runtime.historyGap}
										historyGapBefore={runtime.historyGapBefore}
										footer={transcriptNotice}
										pending={pendingRows}
										liveBar={liveBar}
										sendMark={composer.sendMark}
										streamingRowId={runtime.streamingRowId}
										// If there is no streaming row yet, the list must not infer idle
										// from the image Cancel callback being withheld on a busy visit.
										turnLive={runtime.streaming}
										todos={projection?.todos}
										todosBlocked={pending !== null}
										streamArrivalEpoch={runtime.streamArrivalEpoch}
										streamArrivalTail={runtime.streamArrivalTail}
										loadImage={runtime.loadImage}
										loadInlineImage={runtime.loadInlineImage}
										loadFile={runtime.loadFile}
										onOpenAgent={openAgent}
										supplements={sessionSupplements}
										projectionPid={runtime.projectionPid}
										supplementClient={resolvedSupplementClient}
										onOpenVideo={openVideo}
										/* Inbound Team Bridge bodies: only where the relay serves the
					   route AND can resolve this conversation — the route answers
					   durable sessions on its own machine, so a remote conversation
					   keeps today's receipt row rather than a guaranteed failure. */
										loadBridgeBody={
											!remoteConversation && bridgeCardBodyServed(capabilities)
												? runtime.loadBridgeBody
												: undefined
										}
										loadEntryDetails={
											!remoteConversation && !isCloudRoute
												? runtime.loadEntryDetails
												: undefined
										}
										/* Image Cancel is another route to the same abort, not part of
					   the retained Stop layout. Never infer its authority from the
					   reserved composer slot. */
										onCancelTurn={
											stopAllowed && composerControls.stopVisible
												? composer.stop
												: undefined
										}
										anchorId={completion?.anchorId ?? null}
										anchorToken={completion?.token ?? null}
										anchorReader={anchorReader}
										// The scroll signal the edge fades and the transient rail both read
										// (design items 8 and 10).
										presence={scrollPresence}
										compaction={composerCompaction}
										// The find session's two outputs into the list: the wash on the current
										// hit, and the jump to reveal it (opening a condensed turn on the way
										// when one hides it).
										highlightId={find.activeHit?.id ?? null}
										reveal={find.reveal ?? replies.reveal}
										/* A first message in flight is not "nothing here": its pending row
										 *  is in the footer, and the empty state beside it would contradict
										 *  it (the relay hides its empty state on the same rule). */
										empty={transcriptEmpty}
									/>
								</SessionMentionHost>
							</AskChipHostContext.Provider>
						</AskChipDrawnContext.Provider>
					</ChecklistContext.Provider>
				</InlineReplyHost.Provider>
				<CheckpointRail
					manifest={checkpoints.manifest}
					readFailed={checkpoints.readFailed}
					loadedIds={loadedIds}
					// Draws only while the transcript is moving (or held): the
					// permanent tick column was the operator's "remove the line ticks
					// along the side".
					presence={scrollPresence}
				/>
			</View>
		);

	/* The status strip: every number the reader needs while reading, in one
			    band. Only rendered when the wire reports something — a strip that showed
			    `—` for unknown would be a row of noise on every session. `min-h-11` is
			    the chip's own touch floor, so moving the chip in here costs no target
			    size and the band is one row instead of two.

			    deferred — the chip's own breathing room (design round 2 D15): the chip is
			    44 pt in a 44 pt band, so its edges touch the header and the hairline.
			    Padding the band costs 8 pt of a phone's height at exactly the moment the
			    composer is being pushed off a 568 pt screen (D11), and a 36 pt visual pill
			    inside a 44 pt target changes `Chip`'s shape for every chip in the app — a
			    kit decision, recorded here for the kit rather than taken in this screen. */
	/* COMPACT: the context read and the cost stay (they are information, not a
	 *  control), on a one-line band; the subagents CHIP is dropped because the roster
	 *  panel directly below carries the same lever and the same counts in its own
	 *  header, so nothing becomes unreachable — it is one control, not two. */
	const showChip = !compact && subagents.total > 0;
	/* The compact tray's facts, taken from the SAME projections the panels read:
	 *  a row that counted its own way would be able to disagree with the sheet it
	 *  opens. `null` means "nothing to say", never zero. */
	const trayFacts: StatusTrayFacts = {
		working: working === null ? null : working.activity,
		tasks: todos.empty
			? null
			: { open: todos.total - todos.done, total: todos.total },
		agents:
			subagents.total > 0
				? { running: subagents.running, total: subagents.total }
				: null,
		context:
			projection?.context_tokens != null && projection?.context_window != null
				? contextFact(
						Math.round(
							(projection.context_tokens / projection.context_window) * 100,
						),
						viewportWidth < 340,
						projection.context_is_estimate === true,
					)
				: null,
	};
	/* Keep the count props stable across streamed frames. A pending decision
	 *  takes priority over tasks/agents, but the queue has no other portrait home. */
	const tasksOpen = trayFacts.tasks?.open ?? null;
	const tasksTotal = trayFacts.tasks?.total ?? null;
	const agentsRunning = trayFacts.agents?.running ?? null;
	const agentsTotal = trayFacts.agents?.total ?? null;
	const queuedCount = projection?.queued_count ?? 0;
	const pendingShowing = pendingViewProps !== null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `activityCounts` reads t() live, so the memo must re-run
	const lineCounts = useMemo(
		() =>
			activityCounts(
				pendingShowing
					? null
					: {
							tasks:
								tasksOpen === null || tasksTotal === null
									? null
									: { open: tasksOpen, total: tasksTotal },
							agents:
								agentsRunning === null || agentsTotal === null
									? null
									: { running: agentsRunning, total: agentsTotal },
						},
				queuedCount,
			),
		[
			pendingShowing,
			tasksOpen,
			tasksTotal,
			agentsRunning,
			agentsTotal,
			queuedCount,
			language,
		],
	);
	const openStatusSheet = useCallback(() => setStatusSheetOpen(true), []);
	/* One owner for the queue count: the portrait dock or the composer card.
	 *  Short landscape keeps its status tray and tablets their inline panels. */
	const dockCountsHost = tray && !compact;

	const statusStrip =
		hasStatus && (!compact || projection?.context_tokens != null) ? (
			<View
				className={
					compact
						? "min-h-8 flex-row flex-wrap items-center gap-2 border-b border-hairline px-4 py-1"
						: "min-h-11 flex-row flex-wrap items-center gap-2 border-b border-hairline px-4"
				}
			>
				{projection?.context_tokens != null &&
				projection?.context_window != null ? (
					<>
						<Text
							className="text-mono-sm text-ink-dim"
							testID={SURFACE.sessionContext}
						>
							{contextFact(
								Math.round(
									(projection.context_tokens / projection.context_window) * 100,
								),
								viewportWidth < 340,
								projection.context_is_estimate === true,
							)}
							{/* `ctx` under 340 pt: `21% context (est.)` beside the cost and the
						    subagents chip wraps to two lines inside the band, and the cost
						    then floats between them (design round 2, D17). The abbreviation
						    is the standard one and loses nothing; above 340 pt the word
						    stays whole. */}
						</Text>
						{projection.cumulative_parent_cost != null ? (
							<Text className="text-mono-sm text-ink-dim">
								${projection.cumulative_parent_cost.toFixed(2)}
							</Text>
						) : null}
					</>
				) : null}
				<View className="flex-1" />
				{showChip ? (
					<Chip
						// Names the unit it counts, in the panel's own words, so the chip
						// and the panel header cannot disagree: "1/6 agents" read as a
						// fraction of something the reader could not see.
						label={`${subagents.running} of ${subagents.total} running`}
						onPress={() =>
							setOpenPanel(openPanel === "subagents" ? null : "subagents")
						}
						accessibilityHint={t("mobile.session.subagents_hint")}
						// The panel lever. Its id is the contract's
						// (`CONTROL.sessionSubagents`), like every other anchor on this
						// screen: the drill-down flow addresses them by name, so a name
						// that lives in the contract cannot drift from the flow.
						testID={CONTROL.sessionSubagents}
					/>
				) : null}
			</View>
		) : null;

	/* THE SECONDARY REGION, derived once. Order is urgency-first in compact (a roster
	 *  with a failed or parked child leads). Heights come from `onLayout`, so the closed
	 *  cap lands BETWEEN rows (`snapRegion`); while a panel is open the cap is lifted to
	 *  `COMPACT_OPEN_PANEL_SHARE` so the opened rows are actually on screen — the
	 *  transcript yields because the reader chose the panel, and closing it restores the
	 *  reading. The cap is a share of the window and falls with text size
	 *  (`compactChromeShare`), because the fixed chrome grows with it. */
	const regionNodes: Record<RegionKey, React.ReactNode> = {
		/* The tablet's inline working line yields to the transcript's live turn bar
		 *  while that bar is asked for: both painted from the first reasoning frame
		 *  was the duplicate (measured at 834x1194). `regionItems` filters a `null`
		 *  node out, so no empty row or gap is left where the line was. A pending
		 *  decision asks for no bar, so the line stays then, as before. */
		working: sessionWorkingRegion(liveBar, workingLineView),
		subagents: subagentsPanel,
		todos: todosPanel,
		strip: compact ? statusStrip : null,
	};
	/* Compact: the tray is the whole of the secondary status, so the clipped stack
	 *  (and the cue that explained the cut) is not rendered at all. Wide keeps the
	 *  inline panels — a tablet column has the room, and a reader there can see the
	 *  list and the roster at once. */
	const regionItems = !inlineSecondary
		? []
		: regionOrder(compact, rosterNeedsAttention(subagents.clauses))
				.map((key) => ({ key, node: regionNodes[key] }))
				.filter((item) => item.node !== null);
	const panelOpen = openPanel !== null;
	const regionCap = compact
		? Math.round(
				viewportHeight *
					(panelOpen
						? COMPACT_OPEN_PANEL_SHARE
						: compactChromeShare(effectiveScale)),
			)
		: 0;
	const regionSnap = compact
		? snapRegion(
				regionItems.map((item) => regionHeights[item.key] ?? 0),
				regionCap,
				// The cue is a meta-size line that grows with the reader's text (measured 37.6 pt
				// at 200 %), so its reserve scales: 19 pt per unit of scale.
				panelOpen ? 0 : cueReserve,
			)
		: { height: 0, hidden: 0 };
	// Wide: pinned to its content (`flexGrow/flexShrink: 0`) so the always-rendered
	// ScrollView stays exactly the plain siblings this column has always been; the
	// web default (`flexShrink: 1`) would let it shrink below its content.
	/* Content taller than the region's cap, by the measured row heights: true both
	 *  when the closed cut hides whole rows and when an opened panel is taller than the
	 *  lifted cap. */
	const regionContent = regionItems.reduce(
		(sum, item) => sum + (regionHeights[item.key] ?? 0),
		0,
	);
	const regionOverflows =
		compact &&
		// A region snapRegion dropped (too short for a line plus its cue) has no cue either.
		(panelOpen || regionSnap.height > 0) &&
		regionContent > (panelOpen ? regionCap : regionSnap.height) + 1;
	/* What the closed cut hides, by name. The shown rows are the longest prefix whose
	 *  measured heights fit `regionSnap.height`. */
	const REGION_LABEL: Record<RegionKey, string> = {
		working: t("mobile.session.region.label_working"),
		subagents: t("mobile.session.region.label_subagents"),
		todos: t("mobile.session.region.label_todos"),
		strip: t("mobile.session.region.label_strip"),
	};
	const hiddenRegionLabels = (() => {
		if (!compact || panelOpen) return [];
		let used = 0;
		const hidden: string[] = [];
		for (const item of regionItems) {
			const h = regionHeights[item.key] ?? 0;
			if (hidden.length === 0 && used + h <= regionSnap.height + 1) used += h;
			else hidden.push(REGION_LABEL[item.key]);
		}
		return hidden;
	})();
	const regionStyle = compact
		? {
				// Before the first measure every height is 0 and snapRegion reports height 0
				// with nothing hidden: the region must stay laid out then (`|| regionCap`) or
				// it would never measure its rows and never appear.
				maxHeight: panelOpen ? regionCap : regionSnap.height || regionCap,
				// Hidden ONLY when rows are measured and the cap cannot hold a readable line
				// (snapRegion: height 0 with rows hidden). The scroller is kept in the tree so
				// rotating or a keyboard going away does not unmount the panels.
				// ALSO hidden while a pending approval/ask owns the screen (UX U12): the card,
				// the composer and the header already fill a 390 pt window, so flex shrank the
				// region to a 17 pt strip cut through the middle of its text, with no cue and no
				// conversation above it. A whole region or none: the roster comes back the moment
				// the decision is made, and the header's roster lever is still there.
				display: ((!panelOpen &&
					regionSnap.height === 0 &&
					regionSnap.hidden > 0) ||
				pendingViewProps !== null
					? "none"
					: "flex") as "none" | "flex",
			}
		: ({
				flexGrow: 0,
				flexShrink: 0,
				/* A portrait phone shows the tray instead, so the old stack keeps its place in
				 *  the tree (rotation must not remount the panels) but is not painted. */
				...(inlineSecondary ? {} : { display: "none" as const }),
			} as const);

	/* Opening a panel scrolls the region to that panel's header, so the rows the
	 *  reader asked for are the thing on screen — before this, the roster opened below
	 *  the fold and the only change was the caret glyph (design D1, UX U2). */
	// biome-ignore lint/correctness/useExhaustiveDependencies: a change of panel or mode is the trigger
	useEffect(() => {
		setRegionAtBottom(false);
	}, [compact, openPanel]);

	useEffect(() => {
		if (!compact || openPanel === null) return;
		const key: RegionKey = openPanel === "todos" ? "todos" : "subagents";
		const at = regionLayout.current[key];
		if (at !== undefined)
			regionRef.current?.scrollTo({ y: Math.max(0, at.y), animated: false });
	}, [compact, openPanel]);

	/* The parent's column — transcript, panels, composer — built once so the
	 *  split can host it as the `list` pane. Opening or closing the pane moves
	 *  it in the tree, which remounts the column's VIEWS; the state that matters
	 *  (the composer's draft and in-flight send, the runtime's reader) lives in
	 *  this component's hooks, which keep their identity across that move. */
	const crest = (
		<ArcticCrest target="chat" focused={focused} paused={drawer.visible} />
	);
	const parentColumn = (
		<View className="flex-1 min-h-0">
			<View
				className="flex-1 min-h-0"
				/* Short landscape: a pending decision collapses the transcript and hides the
				 * secondary region, so the column's remaining children no longer fill it.
				 * Anchor that cluster to the BOTTOM rather than letting the slack fall
				 * below the composer: otherwise the composer jumps up when a decision
				 * arrives and drops back after it is answered (the floating-composer
				 * defect design D18 fixed for the loading state). Portrait and tablet
				 * keep the normal column flow. */
				style={
					compact && pendingViewProps !== null
						? { justifyContent: "flex-end" as const }
						: undefined
				}
				testID={SURFACE.sessionColumn}
				onLayout={(event) =>
					measureRecovery("column", event.nativeEvent.layout.height)
				}
			>
				{/* Measured for the composer's ceiling (`heldComposerLimit`'s
				    `transcriptSlack`): the transcript is the one thing above the
				    composer that yields, so its height is room a capped composer
				    may still take. The wrapper is `flex-1 min-h-0` like every
				    transcript branch inside it, so the column lays out as before. */}
				<View
					className="flex-1 min-h-0"
					onLayout={(event) => {
						const height = Math.round(event.nativeEvent.layout.height);
						transcriptSlackRef.current = height;
						setTranscriptSlack(height);
					}}
				>
					{transcript}
				</View>
				{/* SECONDARY CHROME. Wide: the panels and the working line are plain
				    siblings, exactly the column this screen has always had. Short
				    landscape: the SAME children go into ONE scroller — the status strip,
				    the roster and the tasks panel, the working line — cut on a ROW
				    boundary (never through a line of text) with a `+N more` cue when
				    something is below, ordered urgent-first, and lifted while a panel is
				    open so the reader sees what they opened. This is the only scroller in
				    the region (the panels' bodies stop scrolling themselves in compact),
				    so a thumb never has to pick between two. The ScrollView is rendered
				    in BOTH modes with only its style and `scrollEnabled` changing, so
				    rotating does not unmount the panels or the composer below. */}
				<ScrollView
					ref={regionRef}
					style={regionStyle}
					scrollEnabled={compact}
					scrollEventThrottle={64}
					onScroll={(event) => {
						const { contentOffset, contentSize, layoutMeasurement } =
							event.nativeEvent;
						regionScrollRef.current = {
							y: contentOffset.y,
							viewport: layoutMeasurement.height,
						};
						setRegionAtBottom(
							contentOffset.y + layoutMeasurement.height >=
								contentSize.height - 2,
						);
					}}
					onContentSizeChange={(_width, height) => {
						const { y, viewport } = regionScrollRef.current;
						setRegionAtBottom(viewport > 0 && y + viewport >= height - 2);
					}}
					nestedScrollEnabled
					testID={compact ? SURFACE.sessionSecondaryChrome : undefined}
				>
					{regionItems.map(({ key, node }) => (
						<View
							key={key}
							onLayout={(event) => {
								const { y, height } = event.nativeEvent.layout;
								/* A row laid out inside a `display: none` region reports 0. Taking
								 *  that as its height would flip the region back on, re-measure it
								 *  and hide it again: a loop. The last real measurement stands. */
								if (height <= 0) return;
								regionLayout.current[key] = { y, h: height };
								setRegionHeights((prev) =>
									prev[key] === Math.round(height)
										? prev
										: { ...prev, [key]: Math.round(height) },
								);
							}}
						>
							{node}
						</View>
					))}
				</ScrollView>
				{/* THE CUE, honest about what it is. It is not a tally (`hidden` counts the
				    region's ROWS, which a reader cannot map to "agents": a number read as
				    a miscount) — it NAMES what the cut hides ("tasks · status below"),
				    because with the working line, context/cost and Tasks all behind it a
				    bare "more below" told a reader nothing about whether to scroll (UX U5).
				    A hairline above it separates it from a row the cut stops beside (design
				    D3). The slot is PERMANENT while the region overflows and only its text changes
				    at the end ("end · scroll ↑"): a cue that appeared and disappeared changed how
				    much room the flex column gave the region, so the end moved as the reader
				    reached it and the cue oscillated (max scroll 572 → 611). A constant slot
				    needs no tolerance, so the true last row is always reachable. While a panel is
				    open the cap may land inside an opened row, and the cue is then the
				    truthful signal that the cut is not the end. */}
				{compact && regionOverflows && pendingViewProps === null ? (
					<Text
						className="border-t border-hairline px-4 pt-1 text-meta text-ink-dim"
						testID={SURFACE.sessionSecondaryMore}
					>
						{regionAtBottom
							? t("mobile.session.region.end")
							: hiddenRegionLabels.length > 0
								? t("mobile.session.region.below_labels", {
										labels: hiddenRegionLabels.join(" · "),
									})
								: t("mobile.session.region.more_below")}
					</Text>
				) : null}
				{/* A way to CLOSE the open panel that is always on screen (UX U4). The panel's own
				    header scrolls out of the region with its rows, and with it the only toggle.
				    The bar is a CONSTANT slot while a panel is open, not one that appears once the
				    header has scrolled away: appearing took its 48 pt from the region, so the end
				    of the scroll moved by 48 as the reader reached it and the "end" was never
				    reached (measured gap 48.5 at the supposed end). A bar that is always there
				    costs the same 48 pt but keeps the geometry still. */}
				{compact && openPanel !== null ? (
					<Pressable
						accessibilityRole={ROLE.button}
						accessibilityLabel={`Close ${openPanel === "todos" ? "tasks" : "subagents"}`}
						onPress={() => setOpenPanel(null)}
						testID={CONTROL.sessionPanelClose}
					>
						<View className="min-h-12 justify-center border-t border-hairline px-4">
							<Text className="text-meta text-ink-muted">
								{`Close ${openPanel === "todos" ? "tasks" : "subagents"} ▴`}
							</Text>
						</View>
					</Pressable>
				) : null}
				{/* The find navigate bar. It sits directly above the composer's stack
				    (thumb reach, U-31) and BELOW the panels — and above the pending
				    card, which must stay adjacent to the control that answers it. */}
				{find.barVisible ? (
					<FindBar
						active={find.active}
						count={find.hits.length}
						onEdit={find.reopen}
						onStep={find.step}
						onExit={find.exit}
					/>
				) : null}
				{pendingViewProps !== null ? (
					<View
						className="px-4 pb-1"
						// shrinkable in compact so the card can yield to the composer below
						style={
							compact || pendingRecovery
								? { flexShrink: 1, minHeight: 0 }
								: undefined
						}
						onLayout={(event) => {
							measureRecovery("before", event.nativeEvent.layout.y);
							setPendingAvailableHeight(
								Math.max(0, event.nativeEvent.layout.height - 4),
							);
						}}
					>
						{pendingViewProps.title === LOCATION_CONSENT_GATE ? (
							<Text
								className="mb-2 rounded-sm bg-surface px-2.5 py-2 text-body-sm text-ink"
								testID={SURFACE.locationConsentSummary}
							>
								{t("mobile.places.consent_mobile_summary")}
							</Text>
						) : null}
						<PendingCard
							view={pendingViewProps}
							/* D4: broker ignores `remember` and remembers Allow on this
							 *  phone until revoked — never show a checkbox implying a
							 *  one-time choice. Full verbatim server notice stays in card body. */
							allowRemember={pendingViewProps.title !== LOCATION_CONSENT_GATE}
							maxHeight={
								pendingRecovery
									? recoveryAllocation.card
									: compact
										? pendingAvailableHeight
										: undefined
							}
							bodyNotice={pendingRecovery ? connectionBanner : null}
							onPinnedLayout={(region, height) =>
								measureRecovery(region, height)
							}
							bodyMaxHeight={
								pendingRecovery
									? recoveryAllocation.body
									: compact
										? Math.max(
												72,
												Math.round(viewportHeight * COMPACT_PENDING_SHARE),
											)
										: undefined
							}
							/* A withheld remote answer (`terminalOnly` via
							 *  `remotePendingView`) also disables the ask options, so no
							 *  radio looks selectable with no Submit beneath it. */
							busy={
								composer.sending ||
								(remoteConversation && pendingViewProps.terminalOnly)
							}
							error={composer.error}
							authorityRequired={
								composer.authorityRequestId === pendingViewProps.requestId
							}
							onPair={() =>
								router.push({
									pathname: "/pair",
									params: { origin: "approval" },
								})
							}
							onApprove={(remember) =>
								composer.answerApproval(
									pendingViewProps.requestId,
									true,
									remember,
								)
							}
							onDeny={(remember) =>
								composer.answerApproval(
									pendingViewProps.requestId,
									false,
									remember,
								)
							}
							onAnswer={(value) =>
								composer.answerAsk(
									pendingViewProps.requestId,
									value,
									projection?.pending?.question_index ?? 0,
								)
							}
						/>
					</View>
				) : null}
				{/* The banner and the composer live INSIDE the measure, not across the
				    full width: on a tablet a composer 1366 pt wide sits under a 720 pt
				    transcript and reads as a different surface (QA round 2, Q10). On a
				    phone the measure is the screen, so nothing moves. */}
				{/* The notice now occupies the transcript's permanent scroll footer,
				    not scarce fixed chrome. Keep this empty sibling slot: Composer,
				    FindBar, PendingCard and AskBar never change parents/positions on
				    expiry. Reparenting TextInput would discard native IME state. */}
				<View />

				{/* The ask bar: the MINIMIZED affordance (§5.0), directly above the
				    composer and BELOW the connection banner — when the relay is
				    unreachable the bar's data is stale and saying so matters more.
				    It renders itself away at zero outstanding, so its presence is
				    the statement. */}
				{/* THE ABOVE-COMPOSER STACK (record §2.2): the Tasks/Agents chips, then
				    the ask bar, in ONE slot — `px-2` so their edges align with the
				    composer's 8 pt margin, `gap-2` between them. The chips ride the ask
				    bar's existing wrapper rather than a new sibling: the column's
				    sibling slots are pinned so the composer is never re-parented
				    (`transcript-footer.test.ts`), and this wrapper is already measured
				    as the recovery budget's "after" band, so the chips are charged.
				    Phone portrait only (short landscape keeps its tray, a tablet its
				    inline panels); a pending card owns this slot while it is up, the
				    same yield the tray made (UX U12). */}
				<View
					className="gap-2 px-2 pb-1"
					onLayout={(event) =>
						measureRecovery("after", event.nativeEvent.layout.height)
					}
				>
					{isCloudRoute ? (
						<>
							<CloudSpotSwitchNotice
								rate={spotNoticeDismissed ? null : spotSwitchRate}
								onDismiss={() => setDismissedSpotScope(spotNoticeScope)}
							/>
							{runtime.cloudRequests ? (
								<CloudRequestSheet
									requests={runtime.cloudRequests}
									fallback={
										cloudWait ? <CloudWaitNotice kind={cloudWait} /> : null
									}
								/>
							) : cloudWait ? (
								<CloudWaitNotice kind={cloudWait} />
							) : null}
							{cloudStatus}
						</>
					) : null}
					{/* Intent belongs to the live transcript turn; the composer keeps
					    Stop. Counts need no extra wrapper when there is nothing to show. */}
					{dockCountsHost ? (
						<ActivityCounts counts={lineCounts} onOpen={openStatusSheet} />
					) : null}
					<AskBar
						/* Withheld when the relay forwards no ask op: the bar's only
						 *  act is opening a sheet of answer controls (R1-1/U2). */
						asks={askBarAsks({
							allowed: controlPolicy.allows("ask_respond"),
							projectionPresent: projection !== null,
							frameAsks: projection?.asks,
							watched: watchedAsks,
							sessionId,
						})}
						onOpen={openAsksFromBar}
						pulse={askPulse}
						/* Kept, not hidden, while the conversation is not live: a waiting
						 *  question must not vanish because the phone lost signal. */
						stale={askBarStale || askPillStale || askBarNoFrame}
					/>
					{!find.barVisible || reply ? (
						<InlineReplyBar replies={replies} busy={replyBusy} />
					) : null}
					{/* Live location status rides the measured `after` band: charged to
					    recoveryBudget, outside DrawerSwipeClaim's horizontal-pan claim,
					    and adds zero sessionColumn siblings (Composer stays slot 8). */}
					<LocationStatusBanner
						sessionId={sessionId}
						projectionPrompt={projection?.location_prompt ?? null}
					/>
				</View>

				<DrawerSwipeClaim>
					<Composer
						crest={crest}
						compaction={composerCompaction}
						glass={chromeGlass}
						onLayout={(event) =>
							measureRecovery("composer", event.nativeEvent.layout.height)
						}
						limit={heldComposerLimit(composerBox, {
							width: viewportWidth,
							height: viewportHeight,
							keyboardOverlap,
							transcriptSlack: liftSlack ?? transcriptSlack,
						})}
						onMeasure={setComposerBox}
						onLift={onComposerLift}
						/* The measured heights above the composer close the key
						 *  (`composerChromeKey`): the activity band, a header that
						 *  stacks (seen as the column's height) or a panel row can
						 *  settle after a resize without the composer's own size
						 *  changing, and a composer that is only pushed must still
						 *  re-read its top (QA #211 round 3 Q5, code round 4 m1).
						 *  Named field by field so `recoveryFacts.composer`, the
						 *  composer's own height, can never ride along. */
						measureKey={`${find.barVisible}|${openPanel}|${statusSheetOpen}|${pendingViewProps ? "pending" : ""}|${compact ? "compact" : "tall"}|${composerChromeKey({ column: recoveryFacts.column, before: recoveryFacts.before, after: recoveryFacts.after, regions: regionContent })}`}
						compact={
							compact
								? {
										maxHeight: Math.round(
											viewportHeight * COMPACT_COMPOSER_SHARE,
										),
									}
								: null
						}
						testID={SURFACE.sessionComposer}
						controls={composerControls}
						draft={composer.draft}
						replyMode={reply ? (reply.review ? "field" : "review") : undefined}
						placeholder={reply?.placeholder}
						onDraftChange={reply ? composer.setDraft : skills.onChangeText}
						skills={{
							rows: skills.rows,
							onPick: (name) => {
								if (runSettingsVisit.current.token !== runSettingsToken) return;
								if (
									skills.kind === "slash" &&
									name.toLowerCase() === "model" &&
									parseSlashDraft(composer.draft)?.args.trim() === ""
								) {
									composer.setDraft("");
									openRunSettings();
								} else skills.pick(name);
							},
							onHold: skills.hold,
							onRelease: skills.release,
							onSelectionChange: skills.onSelectionChange,
							selection: skills.selection,
							onFocus: skills.onFocus,
							onBlur: skills.onBlur,
						}}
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
							storedModel.clearSettingsError();
						}}
						onRestoreDraft={composer.restoreDraft}
						onDismissError={() => {
							composer.dismissError();
							storedModel.clearSettingsError();
							liveTeamPicker.dismissError();
						}}
						onStop={composer.stop}
						stopInert={stopInert}
						stopAccessibilityLabel={
							inlineStart
								? t("mobile.cloud_session.starting.cancel")
								: undefined
						}
						stopping={composer.stopping}
						retainedMessage={
							composer.retained !== null
								? t("mobile.session.composer.retained_instruction")
								: null
						}
						notice={composerNotice}
						attachNotice={composer.attachNotice}
						onDismissAttachNotice={composer.dismissAttachNotice}
						onRetry={composer.retry}
						interruptedRetry={
							!reply && interruptedRetry.visible
								? {
										onRetry: composer.send,
										onDismiss: interruptedRetry.dismiss,
									}
								: null
						}
						ended={ended}
						error={composerErrorLine}
						queuedCount={queuedCount}
						queueOnCard={!dockCountsHost}
						/* The context % and spend ride the meta line on a phone (D-S3);
						 *  a tablet keeps its inline status strip, which already shows them. */
						contextLabel={tray && !compact ? trayFacts.context : null}
						costLabel={
							tray && !compact && projection?.cumulative_parent_cost != null
								? `$${projection.cumulative_parent_cost.toFixed(2)}`
								: null
						}
						bottomInset={insets.bottom}
						modelChip={chipLabels.model}
						effortChip={chipLabels.effort}
						onOpenRunSettings={openRunSettings}
						/* A live model/effort switch awaiting its verdict: the run-settings
						 * control becomes a spinner and reports busy (design D1). */
						runSettingsPending={
							cloudSettings.pending ||
							storedModel.optimisticModel !== null ||
							storedModel.optimisticEffort !== null
						}
						identityRow={liveTeamPicker.row}
						/* The folder a running conversation is in, read-only: the
						 *  relay takes a folder only at start (issue #325). The
						 *  row's cwd backs a durable fold's empty one, as above. */
						folder={
							isCloudRoute || sessionFolder === null
								? null
								: {
										...sessionFolder,
										onPress: () => setFolderOpen(true),
										testID: CONTROL.composerFolder,
									}
						}
						/* Any ask, waiting or timed out: a lapsed-only queue paints no
						 *  ask bar (build 753), so this row is its door to Dismiss. */
						questions={(() => {
							if (!asksAnswerable) return null;
							const label = askMoreRowLabel(
								projection?.asks,
								t("mobile.asks.title_fallback"),
							);
							return label === null
								? null
								: { value: label, onOpen: asksSheet.open };
						})()}
						fieldRef={composerFieldRef}
					/>
				</DrawerSwipeClaim>
			</View>
		</View>
	);

	return (
		<Screen
			title={headerTitle}
			compact={compact}
			// The transcript owns its own scrolling, so the screen must not add a
			// second scroller around it.
			scroll={false}
			/* Two panes need the whole row: at an even split each half is already
			 *  a readable measure (683 pt on a 1366 pt tablet; the child
			 *  pane is a conversation column of its own). */
			capColumn={!splitOpen}
			testID={SCREEN.session}
			headerLeading={
				<View className="flex-row items-center gap-1">
					<WorkspaceDrawerButton testID={CONTROL.sessionBack} />
					{/* The brand mark LEFT the session header (record §2.3, D-S2): with
					 *  back, the mark and the avatar there were three leading items in
					 *  front of a 28 pt title, and the operator called it crunched. The bound
					 *  agent's picture, LEFT of the conversation name
					 *  (agent-profile-picture contract) — inline. Stacked it leads the title
					 *  row instead (`stackedTitleLeading` below), so the picture is a mark of
					 *  the title's line at every width. Renders nothing without a picture.
					 *  Not inside the title control: that is one button opening the health
					 *  sheet, and a second pressable nested in it could not have its own
					 *  press. */}
					{headerStacked ? null : agentAvatar}
				</View>
			}
			/* The title block is a CONTROL inside the h1: the conversation name
			 *  plus the status dot (and, when not live, the state word), a tap on
			 *  which opens the health sheet. Before the first frame `health` is
			 *  null and the title renders bare. The action cluster goes through
			 *  `headerAction` like every other screen's, so a tag line under the
			 *  title cannot pull it into the title column (review M2), and stacked
			 *  it sits on the back row rather than a third one (QA Q2, design D8). */
			titleNode={
				<SessionHealthControl
					health={health}
					projection={projection}
					title={headerTitle}
					compact={compact}
					stacked={headerStacked}
					/* No clock here (visual audit D2: the timer is shown once, on the
					 *  pinned working line), so the header no longer ticks: the
					 *  subtitle is a plain string of the health state. */
					subtitle={
						isCloudRoute
							? (cloudOwnerLabel ?? undefined)
							: health === null
								? undefined
								: headerSubtitle({
										health,
										/* The composer's own reading (`turnRunning`), so the
										 *  header never says Working while a send mints a prompt. */
										working: runtime.streaming,
										waiting: pending !== null,
										/* A remote conversation names its owner beside the state
										 *  (D1/U1): a deep link or notification otherwise gives no
										 *  hint that a steer runs on another computer. */
										owner: ownerLabel,
									})
					}
					/* The sheet's "where is this running" sentence must name the
					 *  owner for a remote conversation, never "your computer" (U1). */
					detail={
						isCloudRoute
							? cloudOwnerLabel
							: health === null || ownerLabel === null
								? undefined
								: remoteHealthDetail(
										healthDetailKey(health, projection),
										ownerLabel,
									)
					}
					sheetOpen={healthSheetOpen}
					onSheetOpenChange={setHealthSheetOpen}
					controlRef={healthControlRef}
				>
					{resumeOffered ? <ResumeBlock resume={resume} /> : null}
				</SessionHealthControl>
			}
			stackedActionsBeside
			/* Stacked, the picture leads the TITLE row instead of the chrome row
			 *  (design review round 1, D1) — and the title budget charges it there
			 *  (`header.ts`'s stacked branch). */
			stackedTitleLeading={headerStacked ? agentAvatar : undefined}
			headerAction={
				<SessionHeaderActions
					findInMenu={viewportWidth < FIND_FOLD_WIDTH}
					onFind={find.open}
					onTags={tagsAssignable ? () => setTagsOpen(true) : undefined}
					ended={resumeOffered}
					menuOpen={sessionMenuOpen}
					onMenuOpenChange={setSessionMenuOpen}
					resumeBusy={resume.busy}
					resumeGone={resume.gone}
					onResume={() => {
						setSessionMenuOpen(false);
						setHealthSheetOpen(true);
						void resume.resume();
					}}
					findAction={
						/* The find lever. It is the kit's own header control (`IconButton`) —
						   48 pt on the web/audit build, 44 on iOS — and it IS header chrome:
						   `header.ts` counts it and its gap in the title budget. */
						<IconButton
							accessibilityLabel={t("mobile.session.find.label")}
							accessibilityHint={t("mobile.session.find.hint")}
							size={22}
							testID={CONTROL.sessionFind}
							onPress={find.open}
							icon={({ color, size }) => <Search color={color} size={size} />}
						/>
					}
				/>
			}
			/* The conversation's tags LEFT the header (record §2.3, D-S1): the tag
			 *  line was laid out under a title block whose `flex-1` collapsed it to
			 *  ~0 height, so "Tags ⌄" painted over the title on TestFlight 365. They
			 *  are a row in the ⋮ menu now (`onTags` above), and stay on the
			 *  sidebar rows; no `headerDetail` is passed. */
		>
			<ChatBackground
				target="chat"
				focused={focused}
				paused={drawer.visible}
				slot={isCloudRoute ? slot : undefined}
			/>
			<SessionStateMarkers facts={stateFacts} />
			<HealthAnnouncer health={health} />
			{/* The find states, asserted by the capture cells that declare them
			    (`S5/find-results`, `S5/find-empty`, `S5/find-hit`, `S5/find-caveat`):
			    each marker is present ONLY in the state it names, so a frame that
			    stops showing one fails that cell by name. */}
			<FindStateMarkers
				sheetOpen={find.sheetOpen}
				settled={find.query.trim().length > 0}
				hits={find.hits.length}
				soft={find.hits.some((hit) => hit.tier === "soft")}
				barVisible={find.barVisible}
				caveat={runtime.olderThanLoaded}
			/>
			{/* PORTRAIT PHONE: no under-header row. Its facts moved where the relay
			    puts them (record §2.2, D-S3): the state into the header subtitle, the
			    task and agent counts above the composer (`ActivityCounts`), and the
			    context % into the composer's More
			    sheet. Short landscape keeps the
			    one-line tray — its own budgeted layout, outside this pass. */}
			{/* The connection pill (spec §6): the list stream is down or stalled. It is
			    a row under the header, so it never covers the transcript. */}
			{!isCloudRoute ? <AskConnectionPill onRefresh={refreshAsks} /> : null}
			{tray ? (
				/* Short landscape: a pending decision owns the column, so the tray's 48 pt
				 *  row yields (`statusTrayVisible`) — otherwise the pinned Approve/Deny sit
				 *  under the composer at 135-200 % text. */
				compact &&
				statusTrayVisible(tray, compact, pendingViewProps !== null) ? (
					<StatusTray
						facts={trayFacts}
						onOpen={() => setStatusSheetOpen(true)}
					/>
				) : null
			) : (
				statusStrip
			)}

			{/* The transcript, the panels and the composer, in one measure-capped
			    column. `Screen` applies the cap (`src/ui/column.ts`): a 1366 pt tablet
			    showing a paragraph 1366 px wide is unreadable, and the fix is a
			    constrained measure rather than a stretched one. The panels therefore
			    STACK inside the measure instead of taking a rail beside it — at 640 pt
			    a rail would leave ~280 pt of transcript, which is the squeezed column
			    the cap exists to prevent. */}
			{splitOpen && splitChild !== null ? (
				<View
					className="flex-1"
					onLayout={(event) =>
						setSplitRowWidth(Math.round(event.nativeEvent.layout.width))
					}
				>
					<SplitView
						/* The split's own state marker (`S5/subagent-split`): the row exists
						 *  ONLY while a child is open beside the conversation, so the root
						 *  carries the marker itself. */
						testID={STATE_MARKER.session["subagent-split"]}
						list={parentColumn}
						/* Half the row, as the operator asked ("equal size composer"):
						 *  the pane is the LIST side so its width is the fixed one and
						 *  the child takes the rest, which at an even split is the same. */
						paneWidth={Math.floor((splitRowWidth ?? viewportWidth) / 2)}
						emptyDetail={null}
						detail={
							<View className="flex-1">
								<PaneHeader>
									<Text
										className="min-w-0 flex-1 text-body font-medium text-ink"
										numberOfLines={1}
									>
										{projection?.subagents.find(
											(row) => row.job_id === splitChild,
										)?.label ?? t("mobile.session.subagent.screen_title")}
									</Text>
									<IconButton
										accessibilityLabel={t(
											"mobile.session.subagent_split.close",
										)}
										testID={CONTROL.subagentSplitToggle}
										onPress={closeSplitChild}
										icon={({ color, size }) => <X color={color} size={size} />}
									/>
								</PaneHeader>
								<SubagentPane
									key={`${sessionId}:${splitChild}`}
									sessionId={sessionId}
									jobId={splitChild}
									runtime={runtime}
									capabilities={capabilities}
									compact={compact}
									onOpenAgent={openAgent}
									onReKey={reKeySplitChild}
								/>
							</View>
						}
					/>
				</View>
			) : (
				parentColumn
			)}

			{/* One row in the column, the same panels one tap away. The panels keep
			    their own testIDs and their own content; only the clip is gone, because
			    inside a sheet the list can be as tall as it is. */}
			<Sheet
				visible={statusSheetOpen}
				onClose={() => setStatusSheetOpen(false)}
				title={t("mobile.session.sheet_title.status")}
				testID={SURFACE.sessionStatusSheet}
			>
				<View className="gap-2 pb-2">
					{/* Only in short landscape, the one layout whose live indicator is
					    this line (R1-3): everywhere else the transcript's turn bar is
					    the one indicator (or the tablet's inline line, while a decision
					    is pending), and a second spinner would be the two-indicators
					    defect (components.md § 14). */}
					{compact ? workingLineView : null}
					{subagents.total > 0 ? subagentsPanel : null}
					{todos.empty ? null : todosPanel}
					{/* The queue's count in words: the activity line shows it as a glyph
					    and a number, and this sheet is what that count opens. */}
					{queuedCount > 0 ? (
						<Text className="px-4 text-body-sm text-ink-muted">
							{t("mobile.chrome.composer.queued", { count: queuedCount })}
						</Text>
					) : null}
					{projection?.context_tokens != null ? (
						<Text className="px-4 text-mono-sm text-ink-dim">
							{trayFacts.context}
							{projection.cumulative_parent_cost != null
								? ` · $${projection.cumulative_parent_cost.toFixed(2)}`
								: ""}
						</Text>
					) : null}
				</View>
			</Sheet>

			{liveTeamPicker.sheet}
			<SessionRunSettingsSheet
				visible={runSettingsOpen}
				onClose={() => setRunSettingsOwner(null)}
				language={language}
				/* Main's stored-model lane (PR #350/#353): an ended local chat
				 *  chooses from the stored catalogue before it reopens, and a pending
				 *  choice leads the projection until Resume/Send applies it. */
				models={pickerModels}
				selectedModel={
					storedModel.pending?.model.selector ??
					storedModel.optimisticModel?.selector ??
					projection?.model_selector ??
					""
				}
				selectedEffort={
					storedModel.pending?.effort ??
					storedModel.optimisticEffort ??
					projection?.effort ??
					""
				}
				pendingModel={storedModel.optimisticModel?.selector ?? null}
				pendingEffort={storedModel.optimisticEffort}
				loading={storedPicker && storedModel.loading}
				failed={storedPicker && storedModel.failed}
				onRetry={storedPicker ? storedModel.retry : undefined}
				/* Locked, ladder, none or hidden — decided once in `sessionRunSettings`
				 *  (an ended session's recorded effort is shown, round 1 R1). */
				{...runSettings}
				/* Picks close the sheet at once; a refusal lands on the composer's
				 *  error line via `chipError` (`error` still supported when passed). */
				error={chipError}
				/* No in-flight gate (operator report: "can't change the model/effort
				 *  after I send the message"). The old `composer.sending ||
				 *  resume.busy` early return DROPPED the press with no feedback for
				 *  as long as a send was in flight — on a reopened chat the whole
				 *  cold boot, since the relay holds a cold prompt until the runtime
				 *  admits it. A live pick is a `defer_ok` switch the runtime orders
				 *  on its own switch lane and applies at the next provider call; a
				 *  stored-lane pick is serialized by `prepare` or handed off once the
				 *  reopen lands (`use-stored-model.ts`, `reopening`). */
				onPickModel={(model) => {
					if (isCloudRoute) {
						cloudSettings.selectModel(model);
						return;
					}
					// The hook records the failure as `settingsError`; the rejection
					// is only kept from going unhandled here.
					void storedModel.selectModel(model).catch(() => {});
					// A new model attempt retires a stale team failure that would
					// otherwise rank ahead of `chipError` on the composer line.
					liveTeamPicker.dismissError();
				}}
				onPickEffort={(effort) => {
					if (isCloudRoute) {
						cloudSettings.selectEffort(effort);
						return;
					}
					// The hook records the failure as `settingsError`; the rejection
					// is only kept from going unhandled here.
					void storedModel.selectEffort(effort, selectedModel).catch(() => {});
					liveTeamPicker.dismissError();
				}}
			/>

			<FolderPicker
				visible={folderOpen && !isCloudRoute}
				onClose={() => setFolderOpen(false)}
				folders={null}
				current={sessionFolder?.path ?? null}
				failure={null}
				onRetry={() => undefined}
				retrying={false}
				editable={sessionFolder?.editable ?? false}
				onPick={() => undefined}
			/>

			<FindSheet
				visible={find.sheetOpen}
				onClose={find.closeSheet}
				query={find.query}
				onQueryChange={find.setQuery}
				hits={find.hits}
				truncated={find.truncated}
				active={find.active}
				onActivate={find.activate}
				messages={find.messages}
				older={runtime.olderThanLoaded}
			/>

			{/* The header's disclosure target: the SAME sheet the list row's menu
			    opens, fed by the same list frame. One write path. */}
			<SessionTagsSheet
				visible={tagsOpen}
				sessionId={sessionId}
				tags={listRow?.tags ?? []}
				primary={listRow?.primary ?? null}
				onClose={() => setTagsOpen(false)}
			/>

			{/* The walked queue (§5.3): the aggregate route, so a sitting can clear
			    asks from several conversations. Names come from the list frame;
			    its own rows carry `session_id` + `cwd` for the foreign ones. */}
			<SessionAsksSheet
				visible={asksOpen}
				onClose={asksSheet.close}
				canSettle={runtime.canActOnVisit}
				initialOpenAsk={asksSheet.initialOpenAsk}
				frameRows={asksAnswerable ? asksSheet.frameRows : null}
				projectionAskProof={projection?.ask_proof}
				/* The queue's own read, back to the screen: the ask-id chips in the
				   prose resolve an id against what this sheet can show — the one
				   place a WITHDRAWN ask is named at all. */
				onRows={setSheetAskRows}
				client={runtime.source.endpoints}
				currentSessionId={sessionId}
				onOpenConversation={openAskConversation}
				onPairPhone={openPairPhone}
			/>
		</Screen>
	);
}

const EMPTY_LIST_SESSIONS: readonly SessionSummary[] = [];

/** Isolates the `listStore.sessions` subscription from `<Session>` so background
 *  list updates for unrelated conversations never re-render the active transcript;
 *  subscribes to live rows only while the asks sheet is actually open. */
function SessionAsksSheet(props: Omit<AsksSheetProps, "sessions">) {
	const sessions = useListState((state) =>
		props.visible ? state.sessions : EMPTY_LIST_SESSIONS,
	);
	return <AsksSheet {...props} sessions={sessions} />;
}

/** Below this width the header's find button folds into ⋮ (record §2.3): the
 *  narrowest phones (320 pt) need its 52 pt for the title. */
const FIND_FOLD_WIDTH = 360;
