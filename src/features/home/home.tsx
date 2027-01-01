import { useFocusEffect, useIsFocused, useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Bell, BellDot, ChevronDown, Cloud, Gauge } from "lucide-react-native";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type { TextInput } from "react-native";
import {
	AccessibilityInfo,
	Keyboard,
	Platform,
	Pressable,
	ScrollView,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
	type CloudComputeMode,
	cloudRequestId,
	isCloudError,
} from "@/connection/cloud-client";
import { radientMfaCopy } from "@/connection/radient-mfa-copy";
import type { ModelEntry, SessionSummary } from "@/contracts";
import { HeaderComputerChip } from "@/features/auth/computer-entry-points";
import {
	listStore,
	useConnection,
	useConnectionState,
	useListState,
	useLocaleFrame,
} from "@/features/auth/connection-provider";
import {
	homeNamedRefusal,
	RADIENT_CONSOLE_BILLING_URL,
} from "@/features/auth/refusal";
import { SignInPanel } from "@/features/auth/sign-in-panel";
import { TransientNotice } from "@/features/auth/transient-notice";
import {
	ArcticCrest,
	ChatBackground,
} from "@/features/chat-background/background";
import {
	offerScene,
	type SceneClock,
} from "@/features/chat-background/handoff";
import { cloudSlot } from "@/features/cloud-session/cloud-delivery";
import { cloudRefusalCopy } from "@/features/cloud-session/cloud-refusal";
import {
	cloudSummaryToSessionSummary,
	isCloudListRow,
} from "@/features/cloud-session/cloud-row-model";
import {
	cloudSessionListStore,
	selectFencedCloudSummaries,
} from "@/features/cloud-session/cloud-session-list";
import { spotCapacityUnavailablePrompt } from "@/features/cloud-session/cloud-spot-notice";
import { rateLineParams } from "@/features/cloud-target/cloud-capacity";
import { CloudOnboardingCard } from "@/features/cloud-target/cloud-onboarding-card";
import { CloudSpeedSheet } from "@/features/cloud-target/cloud-speed-sheet";
import {
	resolveUnsentHomeSend,
	startCloudSessionFromPrompt,
} from "@/features/cloud-target/cloud-start";
import { CloudWorkspaceSheet } from "@/features/cloud-target/cloud-workspace-sheet";
import { FallbackBanner } from "@/features/cloud-target/fallback-banner";
import {
	useCloudCapacity,
	useCloudCapacitySlice,
} from "@/features/cloud-target/use-cloud-capacity";
import { useHomeCloudTarget } from "@/features/cloud-target/use-home-cloud-target";
import { NOTICE_STACK_STYLE } from "@/features/home/composer-stack";
import { NO_PRESS, pressAnswered } from "@/features/home/hero-focus";
import { homeCloudSendGates } from "@/features/home/home-cloud-gates";
import {
	connectDisabledReason,
	foldersReadFailed,
	foldersReadSignInRequired,
	modelsReadFailed,
	startupQueueState,
} from "@/features/home/home-copy";
import {
	type CatalogueRead,
	type ForComputer,
	foldersApplied,
	foldersFailure,
	foldersFrom,
	type HomeFolders,
	heldOn,
	holdReadFailure,
	homeStartSelection,
	isAuthFailure,
	restoredSupersede,
} from "@/features/home/home-defaults";
import { sendFromHome } from "@/features/home/home-dictation-send";
import { HomeStateMarkers } from "@/features/home/home-markers";
import { homeSendDisabled } from "@/features/home/home-model-command";
import {
	FolderPicker,
	IdentityPicker,
	RunSettingsPicker,
} from "@/features/home/home-pickers";
import { homeRecoveryKind } from "@/features/home/home-recovery";
import { homeRunSettings } from "@/features/home/home-run-settings";
import {
	activeHomeSessionHeaderFacts,
	type HomeHeaderFacts,
	type HomeHeaderFactsUpdate,
	homeSessionHeaderTitled,
	reduceHomeSessionHeaderFacts,
} from "@/features/home/home-session-header";
import { HomeRecovery, HomeSplash } from "@/features/home/home-splash";
import {
	type CatalogueDefault,
	defaultEffortFor,
	effortAfterModelChange,
	effortOffer,
	homeFolderControl,
} from "@/features/home/picker-model";
import { signedOutLanding } from "@/features/home/signed-out-landing";
import {
	noteStartTargetLabel,
	type StartTarget,
} from "@/features/home/start-targets";
import { useHomeDrawer } from "@/features/home/use-home-drawer";
import { useHomeModel } from "@/features/home/use-home-model";
import { useStartTarget } from "@/features/home/use-start-target";
import { workListSlot } from "@/features/home/work-list";
import type { StartupCoordinator } from "@/features/new-session/startup-coordinator";
import { startupEchoes } from "@/features/new-session/startup-echoes";
import {
	StartupPreview,
	type StartupSettingsProjectionUpdate,
	StartupTranscript,
} from "@/features/new-session/startup-transcript";
import { useStartup } from "@/features/new-session/use-startup";
import { notificationsEnabled } from "@/features/notifications/notifications-model";
import { useLiveInboxBadge } from "@/features/session/ask-watch-live";
import {
	readImagesFrom,
	readPastedImages,
	readWebImageFile,
} from "@/features/session/attach";
import { createAttachLatch } from "@/features/session/attach-latch";
import type { AttachSource, PasteVia } from "@/features/session/attach-rule";
import { Composer } from "@/features/session/components/composer";
import { useLiveTeamPicker } from "@/features/session/components/live-team-picker";
import { SessionHealthControl } from "@/features/session/components/session-health";
import type { ComposerControls } from "@/features/session/composer";
import {
	attachFailureLine,
	composerCopy,
	pasteNothingLine,
} from "@/features/session/composer";
import { runSettingsSummary } from "@/features/session/composer-controls";
import type { HealthInput } from "@/features/session/health";
import { headerSubtitle } from "@/features/session/health-copy";
import type { LiveSettingsProjection } from "@/features/session/live-settings";
import type { LiveTeamOwner } from "@/features/session/live-team";
import { OUTBOX_POLICY } from "@/features/session/outbox";
import { registerPendingEcho } from "@/features/session/pending-echo";
import { heldTimer } from "@/features/session/resume-hold";
import { deviceOnline } from "@/features/session/runtime";
import { useCameraVisit } from "@/features/session/use-camera-visit";
import { useComposerPrewarm } from "@/features/session/use-composer-prewarm";
import { useHomeDictation } from "@/features/session/use-dictation";
import { ConversationsPane } from "@/features/sessions/conversations-pane";
import { sessionTargetOf } from "@/features/sessions/session-navigation";
import { useOpenTopLevel } from "@/features/sessions/top-level-navigation";
import { useSidebarView } from "@/features/sessions/use-sidebar-view";
import { WorkspaceDrawerButton } from "@/features/sessions/workspace-drawer";
import { useWorkspaceDrawer } from "@/features/sessions/workspace-drawer-context";
import { t } from "@/i18n";
import { listLabel } from "@/lib/route-label";
import type { RelayError } from "@/relay/errors";
import { catalogueStore } from "@/state/catalogue-store";
import { drawerRows } from "@/state/drawer-reads";
import { useUiStore } from "@/state/ui-store";
import {
	CONTROL,
	LIVE_REGION,
	parkedQueueId,
	ROLE,
	SCREEN,
	SURFACE,
} from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { ReadableColumn, SplitView } from "@/ui/components/adaptive";
import { Alert } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { useChromeGlass } from "@/ui/components/chrome-surface";
import { RefusalSurface } from "@/ui/components/refusal-surface";
import { Screen } from "@/ui/components/screen";
import { Sheet } from "@/ui/components/sheet";
import { useComposedDir } from "@/ui/direction";
import { DrawerSwipeClaim } from "@/ui/drawer-swipe-claim";
import { TOUCH_FLOOR, useCompactChrome, useLayout } from "@/ui/layout";
import { headerStacks } from "@/ui/size-class";
import { useTextScale } from "@/ui/text-scale-provider";
import { cx } from "@/ui/variants";

/**
 * The composer home: `/` since the Part 2 slice, and the default destination
 * ADR 0006 § 6 records ("a new-chat composer, with conversations behind a
 * sidebar").
 *
 * What the screen is, in one sentence: a prompt field for a session that does
 * not exist yet, plus the two things a reader needs before pressing send —
 * where it will run (the folder chip) and with what (the model chip) — and the
 * conversations panel one tap away.
 *
 * The rules that carry it, each from the spec or the ADR:
 *
 *  - **The first send creates the session and delivers its first message**, in
 *    `/new`'s own order (`startSession` then a `prompt` command): the message
 *    is a second call precisely so a failed one never loses the session, and
 *    the home's draft is cleared ONLY when the text was genuinely delivered
 *    ("never both", P-4) — a failed start keeps the draft and says why.
 *  - **Navigation is a push** (`router.push`), so the back affordance returns
 *    to the composer home (the spec's § 5 contract; the § 3.5 table's
 *    `replace` predates it).
 *  - **The composer never moves.** It is the bottom sibling of the splash
 *    region; everything the splash gives up (the yield order) happens above it.
 *  - **The home persists its own draft** under `HOME_DRAFT_KEY`, the same
 *    lifetime rule as a session's (`device-storage.ts`).
 *  - **The panel is the temporary drawer on a phone and a docked pane on a
 *    tablet** (Material's own rule), and both render the SAME pane component.
 *
 * The cold-start bounce lives here because `/` is the landing: with no route
 * and no credentials the reader belongs on the welcome surface, not on a
 * composer that can never send (the old list's D3 lesson, moved verbatim).
 */
export type HomeProps = {
	newSession?: boolean;
	/** `/conversations` renders the home with the panel open — the programmatic
	 *  open ADR 0006 § 6.6 needs (a deep link the computer does not know lands on
	 *  the panel with one honest sentence). On a docked layout the list is always
	 *  visible and the flag is a no-op. */
	forcePanelOpen?: boolean;
	/** The one honest sentence, rendered by the pane (`SURFACE.sidebarNotice`). */
	notice?: string | null;
};

/** The bell glyph inside the header's composite notifications control. Its ink is
 *  the icon-only control's own role (`ink-muted`), read from the theme rather than
 *  inherited, because an SVG takes colour as a prop. */
function BellIcon({ waiting = false }: { waiting?: boolean }) {
	const color = useTokenColor("ink-muted");
	/* SHAPE, NOT COLOUR. Where the count pill yields (D24) a waiting inbox is
	 *  signalled by the icon set's own bell-with-dot, in the control's normal ink:
	 *  no separate painted node and no semantic colour, so the audit's U-03 rule
	 *  (status carried by colour alone) has nothing to flag — the previous 6 pt
	 *  dot was exactly that and failed 96 of 1212 cells. Size and ink are the
	 *  plain bell's, so it also scales with the type step like every other glyph. */
	const Glyph = waiting ? BellDot : Bell;
	return <Glyph color={color} size={20} />;
}

/** A parked queue is a local editor, not a synthetic sidebar session. Opening
 * it exposes the normal recovery controls; only Retry can authorize Resume. */
function ParkedEditor({
	owner,
	open,
}: {
	owner: StartupCoordinator;
	open: () => void;
}) {
	const snapshot = useSyncExternalStore(
		owner.subscribe,
		owner.snapshot,
		owner.snapshot,
	);
	if (snapshot.sessionId !== null) return null;
	const head = snapshot.queue[0] ?? snapshot.saving?.[0];
	const preview = head ?? snapshot.draft;
	if (!preview.text && !preview.images?.length) return null;
	return (
		<View className="px-4 py-1">
			<Text numberOfLines={1} className="text-body-sm text-ink">
				{preview.text ||
					t("mobile.session.pending_echo.images", {
						count: preview.images?.length ?? 0,
					})}
			</Text>
			<Button
				size="sm"
				variant="quiet"
				testID={parkedQueueId(head?.command_id ?? "draft")}
				label={t(head ? "mobile.home.queue.view" : "mobile.sidebar.menu.open")}
				onPress={open}
			/>
		</View>
	);
}

export default function Home({
	forcePanelOpen = false,
	newSession = false,
	notice = null,
}: HomeProps) {
	const router = useRouter();
	const openTopLevel = useOpenTopLevel();
	const focused = useIsFocused();
	const layout = useLayout();
	const split = layout.split;
	const compactChrome = useCompactChrome();
	const composedDir = useComposedDir();

	const {
		relay,
		refusal,
		refreshComputers,
		signInWithRadient,
		signInState,
		signInDiagnostics,
		mfaRequirement,
		transient,
		retry,
		busy,
		coldStartSettled,
		savedTunnel,
		restoredAccount,
		resumeClock,
	} = useConnection();
	const computers = useConnectionState((state) => state.computers);
	const tunnelId = useConnectionState((state) => state.tunnelId);
	const route = useConnectionState((state) => state.route);
	const phase = useConnectionState((state) => state.phase);
	const inbox = useListState((state) => state.notifications);
	/* The resolved language, subscribed so a config frame re-renders this screen.
	 * It is not read here as a string — `t()` resolves the locale itself — but it is
	 * a DEPENDENCY of every memo below that caches rendered copy (review M3): a memo
	 * whose list omits it keeps the previous language's sentences for as long as the
	 * language is the only thing that changed. */
	const language = useLocaleFrame();
	const capabilities = useListState((state) => state.capabilities);
	const inboxEnabled = notificationsEnabled(capabilities);
	/** The relay accepts `effort` on a start (local-operator v0.101.9). The ONLY
	 *  licence to send one: an older relay refuses it on a keyed start and drops it
	 *  on an unkeyed one, so without it the effort picker explains and offers
	 *  nothing. */
	const effortSupported = capabilities?.session_start?.effort === true;
	const liveFrameAt = useListState((state) => state.liveFrameAt);
	const listStale = useListState((state) => state.stale);
	const generation = useListState((state) => state.connectionGeneration);
	/* This computer's conversations, off the frame the drawer paints from — no
	 *  request of the home's own. Overlay confirmed drawer reads here too so a
	 *  visit from either Home or the drawer clears urgent/unread state on both
	 *  surfaces immediately while the stream catches up. `workListSlot` decides
	 *  whether they show. */
	const rawSessions = useListState((state) => state.sessions);
	const drawerReads = useListState((state) => state.drawerReads);
	const sessions = useMemo(
		() => drawerRows(rawSessions, drawerReads),
		[rawSessions, drawerReads],
	);
	const { view: sidebarView } = useSidebarView();
	const _showToast = useUiStore((state) => state.showToast);

	const workspaceDrawer = useWorkspaceDrawer();
	const { close: closeDrawer, newChatRequest } = workspaceDrawer;
	useHomeDrawer(forcePanelOpen, split);
	/** Which picker is open — the folder sheet or the "Start this chat with"
	 *  sheet (agent or team) — one at a time. The run-settings sheet (model and
	 *  effort, issue #325) is `modelSwitch`'s, so its icon and `/model` open the
	 *  same one and it stays with its chat. */
	const [picker, setPicker] = useState<"folder" | "identity" | null>(null);
	const [queueOpen, setQueueOpen] = useState(false);
	const [running, setRunning] = useState(false);
	const [headerFacts, setHeaderFacts] = useState<HomeHeaderFacts | null>(null);
	/* The adopted session's live settings projection, reported by
	 *  `StartupTranscript`'s ONE runtime (primitives only; fenced by session AND
	 *  computer in the handler and again at this render). Feeds the adopted
	 *  composer's chips and the deferred-settings contract of its model sheet. */
	const [settingsProjectionFacts, setSettingsProjectionFacts] = useState<{
		sessionId: string;
		computerId: string | null;
		projection: LiveSettingsProjection | null;
	} | null>(null);
	const [headerHealthSheetOpen, setHeaderHealthSheetOpen] = useState(false);
	const headerHealthControlRef = useRef<View | null>(null);
	const [models, setModels] = useState<ModelEntry[]>([]);
	/** `GET /api/models` → `default`: what a start naming no model runs here.
	 *  `undefined` until a read answers, and for an older computer that never
	 *  publishes it; `null` when the computer resolved none. */
	const [catalogueDefault, setCatalogueDefault] =
		useState<CatalogueDefault>(undefined);
	const [attaching, setAttaching] = useState(false);
	/* Busy from a pick's start until it settles; only a pick the attach
	 *  handoff's fallback launched can be released early (`attach-latch.ts`). */
	const attachLatch = useRef(createAttachLatch(setAttaching)).current;
	const [editing, setEditing] = useState(false);
	const [composerError, setComposerError] = useState<string | null>(null);
	/* A trimmed or refused library pick is not a failure (the photos that fit are
	 *  attached), so it stays off `composerError`'s danger-ink, assertive line. */
	const [attachNotice, setAttachNotice] = useState<string | null>(null);
	/** The folder the next start names: the reader's pick in the sheet, else the
	 *  computer's OWN default. `null` until a read resolves one — nothing here
	 *  invents a directory to start in. */
	const [heldDirectory, setHeldDirectory] =
		useState<ForComputer<string> | null>(null);
	/** The computer's answer to "where do I start", with the folders it offers. */
	const [heldFolders, setHeldFolders] =
		useState<ForComputer<HomeFolders> | null>(null);
	/** The computer the reader last pressed Apply on, `null` before any Apply in
	 *  this mount: it is what tells a restored record from a choice (R2-2). */
	const [appliedOn, setAppliedOn] = useState<ForComputer<true> | null>(null);
	/* All three are TAGGED with the computer they belong to and read through
	 * `heldOn` (review round 2, R2-1): the header chip switches computers without
	 * leaving Home, and an untagged folder from computer A went into B's start body.
	 * Read this way, A's values are `null` on B in the switch's own render. */
	const homeDirectory = heldOn(heldDirectory, tunnelId);
	const setAgentsPresentation = workspaceDrawer.setAgentsPresentation;
	useEffect(() => {
		setAgentsPresentation({ notice, homeDirectory });
	}, [setAgentsPresentation, notice, homeDirectory]);
	const folders = heldOn(heldFolders, tunnelId);
	const readerApplied = heldOn(appliedOn, tunnelId) !== null;
	/** The folders read's failure, KIND KEPT: the banner names the cause it really
	 *  was, and an auth kind is owed one automatic re-ask once the route is live. */
	const [directoriesError, setDirectoriesError] = useState<RelayError | null>(
		null,
	);
	const [directoriesAttempt, setDirectoriesAttempt] = useState(0);
	const directoryRead = useRef<{
		client: ReturnType<typeof relay>;
		result: Promise<HomeFolders>;
	} | null>(null);
	/** The attempt whose folders read last SETTLED: the models read's rule
	 *  (below), so the folder Retry shows its own `loading` too (UX U3). Side
	 *  by side in one stack, one spinning Retry and one inert one read as two
	 *  different kinds of control. */
	const [directoriesSettled, setDirectoriesSettled] = useState(0);
	/** The ATTEMPT a Retry the reader pressed created, per read (`NO_PRESS` when
	 *  none), so that attempt's success can move focus to the hero (UX U5): the
	 *  alert holding focus unmounts on success, and focus otherwise falls back to
	 *  the document's top. An attempt number, not a flag (review m2): the
	 *  automatic re-ask and the re-read on reconnect are other attempts or other
	 *  runs, so nothing the reader did not press can claim the move. */
	const foldersPressed = useRef(NO_PRESS);
	const modelsPressed = useRef(NO_PRESS);
	/** Bumped to ask the splash to take focus; 0 never asks. */
	const [heroFocus, setHeroFocus] = useState(0);
	const [modelsAttempt, setModelsAttempt] = useState(0);
	/** The attempt whose models read last SETTLED. While it trails `modelsAttempt` a
	 *  Retry is in flight, and the banner's action shows its own `loading` (UX U2):
	 *  `modelsRead` deliberately stays "failed" during a retry — flipping it to
	 *  "loading" would unmount the banner and skeleton the chip — so without this a
	 *  second failure looked exactly like a tap that did nothing. */
	const [modelsSettled, setModelsSettled] = useState(0);
	const [modelsRead, setModelsRead] = useState<CatalogueRead>("loading");
	/** The model the reader picked in the sheet, and NOTHING ELSE. `null` is the
	 *  default state rather than a gap to fill: with nothing chosen the start body
	 *  names no model and the computer applies its own configured default. */
	const [chosenModel, setChosenModel] = useState<ModelEntry | null>(null);
	/** The level the reader picked in the effort picker, and nothing else: `null`
	 *  sends no effort and the computer applies its configured one. */
	const [chosenEffort, setChosenEffort] = useState<string | null>(null);
	/* The agent or team the chat starts as (local-operator #4367): licence,
	 *  pick, roster and recents (`use-start-target.ts`). The roster is read only
	 *  once the sheet opens. */
	const target = useStartTarget({
		computer: tunnelId,
		client: relay(),
		capabilities,
		liveFrameAt,
		sheetOpen: picker === "identity",
	});
	const selection = useMemo(
		() =>
			homeStartSelection({
				cwd: homeDirectory,
				chosenModel,
				chosenEffort,
				effortSupported,
				target: target.picked ?? null,
			}),
		[homeDirectory, chosenModel, chosenEffort, effortSupported, target.picked],
	);
	/** What the effort picker may offer, for the model that will run. Memoised
	 *  because it is a dependency of the chips' memo below. */
	const offer = useMemo(
		() =>
			effortOffer({
				supported: effortSupported,
				chosenModel,
				models,
				catalogueDefault,
			}),
		[effortSupported, chosenModel, models, catalogueDefault],
	);
	const defaultEffort = defaultEffortFor(chosenModel, catalogueDefault);
	const startup = useStartup(selection);
	/* The start record still owns the startup/echo copy. The adopted More row
	 * reads the live owner's team instead; neither path edits the other. */
	const adopted = startup.snapshot.sessionId !== null;
	/* Named adopted sessions borrow the resumed conversation's header using
	 *  `StartupTranscript`'s ONE runtime (never a second `useSessionRuntime` here,
	 *  which would open a second history window and SSE stream). Facts are fenced
	 *  by `sessionId` AND `computerId` (`tunnelId`) in BOTH the reducer and this
	 *  render's selector, so New chat / computer switch / adoption end revert to
	 *  `HeaderComputerChip` synchronously, before any cleanup effect runs. */
	const headerScope = {
		sessionId: startup.snapshot.sessionId,
		computerId: tunnelId,
	};
	/* Latest scope behind a ref so `onHeaderFacts` keeps ONE identity for the
	 *  life of Home (child effects never re-run on callback churn) while still
	 *  fencing against the current session and computer. */
	const headerScopeRef = useRef(headerScope);
	headerScopeRef.current = headerScope;
	const onHeaderFacts = useCallback((update: HomeHeaderFactsUpdate) => {
		setHeaderFacts((prev) =>
			reduceHomeSessionHeaderFacts(prev, update, headerScopeRef.current),
		);
	}, []);
	/* Stable identity (scope read through the ref) so the transcript's report
	 *  effect never re-runs on Home's render churn. */
	const onSettingsProjection = useCallback(
		(update: StartupSettingsProjectionUpdate) => {
			const scope = headerScopeRef.current;
			if (
				update.sessionId !== scope.sessionId ||
				update.computerId !== scope.computerId
			)
				return;
			setSettingsProjectionFacts((prev) => {
				if (update.projection === null)
					return prev !== null &&
						prev.sessionId === update.sessionId &&
						prev.computerId === update.computerId
						? null
						: prev;
				if (
					prev !== null &&
					prev.sessionId === update.sessionId &&
					prev.computerId === update.computerId &&
					prev.projection === update.projection
				)
					return prev;
				return {
					sessionId: update.sessionId,
					computerId: update.computerId,
					projection: update.projection,
				};
			});
		},
		[],
	);
	const adoptedSettingsProjection =
		settingsProjectionFacts !== null &&
		settingsProjectionFacts.sessionId === startup.snapshot.sessionId &&
		settingsProjectionFacts.computerId === tunnelId
			? settingsProjectionFacts.projection
			: null;
	const activeHeaderFacts = activeHomeSessionHeaderFacts(
		headerFacts,
		headerScope,
	);
	const titledHeader = homeSessionHeaderTitled(activeHeaderFacts, split);
	/* Never leave the health sheet flagged open across a title revert or session
	 *  change, or a later named chat would mount with the previous sheet open.
	 *  Render-time scope reset (React's derived-state pattern) clears the flag
	 *  in the SAME commit that changes scope, before `SessionHealthControl`
	 *  could ever mount with `sheetOpen` true from the previous chat. */
	const headerSheetScopeKey = `${titledHeader}:${startup.snapshot.sessionId}:${tunnelId}`;
	const [sheetScopeKey, setSheetScopeKey] = useState(headerSheetScopeKey);
	if (sheetScopeKey !== headerSheetScopeKey) {
		setSheetScopeKey(headerSheetScopeKey);
		setHeaderHealthSheetOpen(false);
	}
	const [teamOwner, setTeamOwner] = useState<LiveTeamOwner | null>(null);
	const identity = target.resolve(startup.snapshot.selection, adopted);
	/* Held by VALUE: `resolve` builds a fresh object each render, and this is a
	 *  dependency of the supersede effect below — an identity that changed every
	 *  render would re-run that write on every render. */
	const resolvedKind = identity.chosen?.kind ?? null;
	const resolvedName = identity.chosen?.name ?? null;
	const resolvedLabel = identity.chosen?.label ?? null;
	const chosenTarget = useMemo<StartTarget | null>(
		() =>
			resolvedKind === null || resolvedName === null
				? null
				: {
						kind: resolvedKind,
						name: resolvedName,
						label: resolvedLabel ?? resolvedName,
					},
		[resolvedKind, resolvedName, resolvedLabel],
	);

	/* A record written by a build that invented a model still names it, and the
	 * coordinator deliberately KEEPS a restored selection rather than replacing it —
	 * so the invented model would keep reaching the start body. The app cannot tell an
	 * invented model from a chosen one on disk, so the record is no evidence of
	 * choice: it is corrected in place (`restoredSupersede` holds the rules, and why
	 * the folder read must not gate them). The comparison returns `null` when the
	 * record already agrees, so an agreeing record is left alone and an uneditable
	 * phase answers the write with a no-op rather than a loop. */
	useEffect(() => {
		const next = restoredSupersede({
			stored: startup.snapshot.selection,
			folders,
			chosenModel,
			chosenEffort,
			effortSupported,
			readerApplied,
			target: chosenTarget,
		});
		if (next === null) return;
		void startup.configure(next);
	}, [
		startup,
		startup.snapshot.selection,
		folders,
		chosenModel,
		chosenEffort,
		effortSupported,
		readerApplied,
		chosenTarget,
	]);
	const draft = startup.snapshot.draft.text;
	const images = startup.snapshot.draft.images;
	const setDraft = startup.setText;
	const setImages = startup.setImages;
	const modelSwitch = useHomeModel({
		coordinator: startup.coordinator,
		route: JSON.stringify([generation, tunnelId]),
		sessionId: startup.snapshot.sessionId,
		client: relay(),
		focused,
		draft,
		setDraft,
		unavailable: t("mobile.session.chip.model_change_failed"),
		announce: (text) => AccessibilityInfo.announceForAccessibility(text),
		projection: adoptedSettingsProjection,
	});
	const liveTeamPicker = useLiveTeamPicker(
		teamOwner?.scope.sessionId === startup.snapshot.sessionId
			? teamOwner
			: null,
		{
			onSwitchStart: () => {
				// Home ranks `modelSwitch.error` first on its shared line: clear a
				// stale model refusal at team switch start so a failed team switch
				// is shown once it lands (and Dismiss then leaves no hidden error).
				if (modelSwitch.error !== null) modelSwitch.clear();
			},
		},
	);
	/* Latest draft images for `readImagesFrom`, which reads them again after the
	 * picker closes. */
	const imagesRef = useRef(images);
	imagesRef.current = images;
	const starting = startup.snapshot.phase === "starting";
	/* D-S18: the NEXT draft starts at the default — reset when the home leaves
	 *  an adopted conversation for a fresh draft, by whichever path. Not on
	 *  adoption itself: the conversation still on screen is bound to the target,
	 *  and resetting then made the More row say "Default agent" for a team chat
	 *  (PR #358 U1/D1). New chat also resets directly (`newChat`). */
	const resetTarget = target.reset;
	const wasAdopted = useRef(adopted);
	useEffect(() => {
		if (wasAdopted.current && !adopted) resetTarget();
		wasAdopted.current = adopted;
	}, [adopted, resetTarget]);
	/* The refusal sentence names what the pill names, not the wire slug
	 *  (U4/D3); `gatedStart` reads it from this register. */
	const startClient = relay();
	useEffect(() => {
		if (startClient !== null) noteStartTargetLabel(startClient, chosenTarget);
	}, [startClient, chosenTarget]);
	/* D-S20: a refused start KEEPS the draft and the selection, and the roster
	 *  is re-read on the next open — the refused name may have been removed. */
	const invalidateRoster = target.invalidate;
	const refusedWithTarget =
		startup.snapshot.phase === "refused" && chosenTarget !== null;
	useEffect(() => {
		if (refusedWithTarget) invalidateRoster();
	}, [refusedWithTarget, invalidateRoster]);
	/* The reader's sent-but-not-yet-transcribed messages, as rows on screen from
	 *  the tap, before the outbox holds them (`startup-echoes.ts`). Memoised on the
	 *  coordinator fields it reads, which change only on a real transition,
	 *  so the memoised rows do not re-render per keystroke. */
	const echoes = useMemo(
		() =>
			startupEchoes({
				phase: startup.snapshot.phase,
				queue: startup.snapshot.queue,
				saving: startup.snapshot.saving,
				delivered: startup.snapshot.delivered,
			}),
		[
			startup.snapshot.phase,
			startup.snapshot.queue,
			startup.snapshot.saving,
			startup.snapshot.delivered,
		],
	);
	/* A refused create's row puts the queue back in the editor — the queue
	 *  sheet's existing "Put back in draft" (`restoreQueueToDraft`), reached
	 *  from the row the caption points at. Stable for the memoised rows. */
	const restoreQueueRef = useRef(startup.restoreQueueToDraft);
	restoreQueueRef.current = startup.restoreQueueToDraft;
	const putBackStartup = useCallback(() => {
		void restoreQueueRef.current();
	}, []);
	/* STABLE for the work list's memoised `SessionRow`s (session-row.tsx):
	 *  Home re-renders on every keystroke and stream tick, and an inline closure
	 *  would re-render every row each time. `openTopLevel` and `generation` are
	 *  read through a ref so the callback identity stays constant while still
	 *  recording the explicit visit (matching `conversations-pane.tsx`). */
	const openWorkListRef = useRef({ openTopLevel, generation });
	openWorkListRef.current = { openTopLevel, generation };
	const openWorkListSession = useCallback((session: SessionSummary) => {
		const routeKey = openWorkListRef.current.openTopLevel(
			sessionTargetOf(session),
		);
		if (!isCloudListRow(session)) {
			listStore
				.getState()
				.beginDrawerVisit(
					session,
					routeKey,
					openWorkListRef.current.generation,
				);
		}
	}, []);
	const witnessRef = useRef(startup.witness);
	witnessRef.current = startup.witness;
	const witnessStartup = useCallback((ids: ReadonlySet<string>) => {
		witnessRef.current(ids);
	}, []);
	// The pending row is the normal send receipt. Only a stalled queue
	// needs recovery controls above the composer.
	const needsRecovery = ["refused", "blocked", "unconfirmed"].includes(
		startup.snapshot.phase,
	);
	const unconfirmed = startup.snapshot.phase === "unconfirmed";
	const heldQueue = startup.snapshot.queue.length > 0;
	const legacyStart = unconfirmed && !startup.snapshot.createRequestId;
	const resumeStart = unconfirmed && !!startup.snapshot.recoverySessionId;
	const retryStart =
		(unconfirmed && (heldQueue || draft.trim() !== "" || images.length > 0)) ||
		(startup.snapshot.phase === "refused" && heldQueue);
	const queueLine = startupQueueState(
		startup.snapshot.phase,
		startup.snapshot.sessionId,
	);
	const { effectiveScale } = useTextScale();
	/* The composer owns the bottom edge and pays this inset itself (record §2.2);
	 *  `Screen` therefore pays none here (`bottomInset="child"`, its default for a
	 *  non-scrolling screen). */
	const insets = useSafeAreaInsets();
	/* ONE fill decision for the home's chrome (design spec §12): the composer
	 *  shell and its strip chips draw Liquid Glass together on iOS 26 with
	 *  Reduce Transparency off, and solid everywhere else — the session screen's
	 *  rule, so a capsule never reads as glass beside a solid shell. */
	const chromeGlass = useChromeGlass();
	/* The folder/model/options controls are the reader's while the request is still
	 * theirs to change. A `refused` create never happened, so it belongs in that set
	 * with `draft` — the copy already asks them to check the folder, and QA found the
	 * controls disabled at exactly that moment (a dead end: retry re-posted the same
	 * invalid selection). */
	const selectionEditable =
		startup.snapshot.phase === "draft" || startup.snapshot.phase === "refused";
	const [problem, _setProblem] = useState<string | null>(null);
	/** The composer's field, for the New chat affordance: only the home can
	 *  focus it, and only after the drawer is gone. */
	const fieldRef = useRef<TextInput | null>(null);
	const ownsKeyboard = useRef(false);
	useFocusEffect(
		useCallback(() => {
			ownsKeyboard.current = true;
			return () => {
				ownsKeyboard.current = false;
			};
		}, []),
	);

	const client = relay();
	const routed = route !== null;
	const connected = routed && client !== null;
	const offline = deviceOnline() === false;
	const {
		cloudAvailable,
		capacity: cloudCapacity,
		client: cloudClient,
		refresh: refreshCloudCapacity,
	} = useCloudCapacity();
	const { radientAccountId, radientSignedIn, cloudGrant } = useConnection();
	const hasPairedComputer =
		computers.length > 0 || savedTunnel !== null || route !== null;
	// A saved/discovered computer is not necessarily the selected route. Keep
	// waiting during restoration, and never convert a refusal into offline proof.
	const awaitingDevice =
		busy || !coldStartSettled || refusal !== null || mfaRequirement !== null;
	const selectedComputer = computers.find(
		(computer) => computer.tunnelId === tunnelId,
	);
	const computerName =
		selectedComputer?.name ??
		(route?.mode === "custom" ? listLabel(computers, tunnelId, route) : null);
	const billingBlocked =
		selectedComputer?.status === "suspended" ||
		selectedComputer?.billing?.eligible === false ||
		selectedComputer?.billing?.active === false;
	const unsent =
		startup.snapshot.sessionId === null &&
		selectionEditable &&
		!heldQueue &&
		!startup.snapshot.saving?.length;
	const cloudDraftKey = "home-new-draft";
	const [cloudStarting, setCloudStarting] = useState(false);
	// router.push enqueues a navigation; the send can settle before the
	// destination takes focus. Don't flash the bright welcome in that gap.
	const [cloudHandoff, setCloudHandoff] = useState(false);
	const sceneClock = useRef<SceneClock | null>(null);
	useEffect(() => {
		if (!focused) setCloudHandoff(false);
	}, [focused]);
	const cloudTarget = useHomeCloudTarget(
		cloudDraftKey,
		hasPairedComputer || awaitingDevice,
		focused && unsent && !cloudStarting && !offline,
		!awaitingDevice && !billingBlocked,
	);
	const cloudTargetIsCloud =
		unsent && cloudTarget.isCloudTarget && cloudAvailable;
	const localForSend = connected && (!unsent || !cloudTarget.localUnreachable);
	const {
		cloudTargetReadyLocal,
		localFallbackAtSend,
		authBlocked,
		canCloudStart,
	} = homeCloudSendGates({
		cloudTargetIsCloud,
		cloudAvailable:
			unsent &&
			cloudAvailable &&
			!!radientAccountId &&
			!!cloudGrant &&
			!mfaRequirement,
		connected: localForSend,
		offline,
		refusalKind: refusal?.kind ?? null,
		imageCount: images.length,
	});
	const [cloudSpeedOpen, setCloudSpeedOpen] = useState(false);
	const [cloudRefusal, setCloudRefusal] = useState<ReturnType<
		typeof cloudRefusalCopy
	> | null>(null);
	const [cloudWorkspaceOpen, setCloudWorkspaceOpen] = useState(false);
	const [cloudRepoUrl, setCloudRepoUrl] = useState("");
	const [cloudPick, setCloudPick] = useState<ModelEntry | null>(null);
	const [cloudModels, setCloudModels] = useState<ModelEntry[]>([]);
	const [cloudModelsRead, setCloudModelsRead] =
		useState<CatalogueRead>("loading");
	const [cloudRefusalKind, setCloudRefusalKind] = useState("");
	const [cloudRetryBusy, setCloudRetryBusy] = useState(false);
	const [cloudRetryAt, setCloudRetryAt] = useState(0);
	const [cloudRetryNow, setCloudRetryNow] = useState(() => Date.now());
	const homeFastRate = rateLineParams(cloudCapacity, "fast");
	const cloudChipInk = useTokenColor("ink");
	const runCloudNowAction = cloudTarget.useCloudNow;
	const cloudClientRef = useRef(cloudClient);
	cloudClientRef.current = cloudClient;
	// One creation key owns an immutable payload *and* the original editor
	// revision. A retry must not adopt subsequent keystrokes or picker changes.
	type CloudAttempt = {
		request: Parameters<typeof startCloudSessionFromPrompt>[0] & {
			clientRequestId: string;
		};
		clearSubmitted: () => boolean;
		onAccepted: (() => void) | undefined;
	};
	const cloudAttemptRef = useRef<CloudAttempt | null>(null);
	// React's disabled state is not a mutex: two native presses can share a render.
	const cloudFlight = useRef<object | null>(null);

	const [cloudModelsAttempt, retryCloudModels] = useState(0);
	const sendScope = useMemo(
		() => ({ accountId: radientAccountId, generation, cloudGrant }),
		[radientAccountId, generation, cloudGrant],
	);
	const activeScope = useRef<typeof sendScope | null>(sendScope);
	useEffect(() => {
		activeScope.current = sendScope;
		setCloudStarting(false);
		setCloudRetryBusy(false);
		return () => {
			cloudFlight.current = null;
			activeScope.current = null;
		};
	}, [sendScope]);
	useEffect(() => {
		if (cloudGrant || radientAccountId !== null) setCloudPick(null);
		setCloudRepoUrl("");
		cloudAttemptRef.current = null;
		setCloudRefusal(null);
		setCloudStarting(false);
	}, [radientAccountId, cloudGrant]);
	// Radient Pass `/v1/models` for cloud Home model chip + picker (B1, M2).
	useEffect(() => {
		void cloudModelsAttempt; // A retry re-reads only the account catalogue.
		// Lazy on cloud drafts only: fetching `/v1/models` on local Home would fire
		// an async setState later that breaks Home's zero-rerender-on-stream invariant.
		if (
			!cloudTargetIsCloud ||
			!radientSignedIn ||
			!radientAccountId ||
			!cloudAvailable
		) {
			setCloudModels((prev) => (prev.length === 0 ? prev : []));
			setCloudModelsRead((prev) => (prev === "loading" ? prev : "loading"));
			return;
		}
		let cancelled = false;
		setCloudModelsRead((prev) => (prev === "loading" ? prev : "loading"));
		setCloudModels([]);
		void cloudClientRef.current.listModels().then(
			(rows) => {
				if (cancelled) return;
				const mapped: ModelEntry[] = rows.map((m) => {
					const slash = m.selector.indexOf("/");
					const provider = slash > 0 ? m.selector.slice(0, slash) : "radient";
					const modelId = slash > 0 ? m.selector.slice(slash + 1) : m.selector;
					return {
						selector: m.selector,
						provider,
						model_id: modelId,
						name: m.label || m.selector,
						label: m.label || m.selector,
					};
				});
				setCloudModels(mapped);
				setCloudModelsRead(mapped.length > 0 ? "ready" : "failed");
			},
			() => {
				if (!cancelled) setCloudModelsRead("failed");
			},
		);
		return () => {
			cancelled = true;
		};
	}, [
		cloudTargetIsCloud,
		radientSignedIn,
		radientAccountId,
		cloudAvailable,
		cloudModelsAttempt,
	]);

	// Fenced account cloud summaries on Home's work list (M8, M4).
	const homeCloudAccountId =
		radientSignedIn && radientAccountId !== null ? radientAccountId : null;
	const homeCloudSummaries = cloudSessionListStore((s) =>
		selectFencedCloudSummaries(s, {
			cloudAvailable,
			radientSignedIn,
			cloudAccountId: homeCloudAccountId,
		}),
	);
	const homeCloudWorkRows = useMemo(
		() => homeCloudSummaries.map(cloudSummaryToSessionSummary),
		[homeCloudSummaries],
	);

	// Retry-After countdown ticker only while a retry window is still open.
	useEffect(() => {
		if (cloudRetryAt <= Date.now()) return;
		const id = setInterval(() => {
			const tNow = Date.now();
			setCloudRetryNow(tNow);
			if (tNow >= cloudRetryAt) clearInterval(id);
		}, 500);
		return () => clearInterval(id);
	}, [cloudRetryAt]);
	const viewport = useWindowDimensions();
	/* Derived from the live route, not from `busy` alone: an attempt can publish
	 *  the route and still be awaiting startup admission (`home-recovery.ts`). */
	const homeRecovery = homeRecoveryKind({
		busy,
		coldStartSettled,
		connected,
		offline,
		refusal,
		suppressConnectingForCloud: cloudTargetReadyLocal,
	});
	const namedRefusal = homeNamedRefusal(homeRecovery, refusal);
	const signInPending = signInState.kind !== "idle";
	const homeMfaCopy = mfaRequirement ? radientMfaCopy(mfaRequirement) : null;
	/* The work list above the composer. `recovery` is the refusal and recovery
	 *  states together: they render INSTEAD of the splash below, and the decision
	 *  refuses them again by itself so the list can never be drawn behind one
	 *  (phone access off is a refusal — `refusal.ts`). */
	const workListSlotNow = useMemo(
		() =>
			workListSlot({
				connected,
				recovery: homeRecovery !== null || namedRefusal !== null,
				draft,
				editing,
				starting,
				frameLive: liveFrameAt !== null,
				stale: listStale,
				sessions,
				cloudSessions: homeCloudWorkRows,
				scale: effectiveScale,
				basis: sidebarView.basis,
			}),
		[
			connected,
			homeRecovery,
			namedRefusal,
			draft,
			editing,
			starting,
			liveFrameAt,
			listStale,
			sessions,
			homeCloudWorkRows,
			effectiveScale,
			sidebarView.basis,
		],
	);

	/* The computer's two reads, each kept as the state it really is.
	 *
	 * THE FOLDER READ names where the next start goes. The computer resolves `default`
	 * from the same function its start route uses — the first recent directory its
	 * spawn gate admits — so a start that names nothing else lands where the reader
	 * has actually been working; `home` is the fallback only for a computer old enough
	 * not to publish `default`, and it is the one path the gate always admits. A
	 * failure keeps its KIND (never a bare flag) so the banner can say whether the
	 * credential moved or the read failed, and so the auth case can be re-asked.
	 *
	 * THE MODEL READ BUILDS A MENU, NOT A DEFAULT. This screen used to take the
	 * catalogue's FIRST entry as "the default model" and put it in every start body,
	 * which overrode the operator's configured model with whatever sorted first. The
	 * catalogue decides what the SHEET offers and nothing else; a reader who chooses
	 * nothing sends no model at all. A failed read stays a FAILURE — not an empty
	 * catalogue reported as connected — so the chip can say the list was unread and
	 * the banner can offer the retry the read never had.
	 *
	 * ONE EFFECT PER READ (review R2). Both reads used to share one effect keyed on
	 * both attempt counters, so the model banner's Retry re-read the FOLDERS as well
	 * and its success path put the computer's default back over a folder the reader
	 * had applied in the sheet — silently, and in the state this screen creates
	 * whenever the model list fails. Each read now re-runs only its own retry.
	 *
	 * `directoriesAttempt` and `modelsAttempt` are RE-RUN TRIGGERS (the two
	 * retries): without them a failed read would never be re-asked. Each effect
	 * also reads its own counter, to record which attempt settled for its
	 * Retry's `loading`. */
	useEffect(() => {
		const active = relay();
		if (!active) {
			/* A press with no relay is never served; the re-read on reconnect is
			 *  automatic and must not inherit its focus move (review m2). */
			if (foldersPressed.current === directoriesAttempt)
				foldersPressed.current = NO_PRESS;
			return;
		}
		/* The read is answered FOR the computer it was asked of (R2-1), and a
		 *  computer change re-asks: `tunnelId` is a dependency for that reason. */
		const computer = tunnelId;
		let live = true;
		let heldReask: (() => void) | null = null;
		const result = active
			.directories(OUTBOX_POLICY.attemptTimeoutMs)
			.then(foldersFrom);
		directoryRead.current = { client: active, result };
		void result
			.then((read) => {
				if (!live) return;
				setHeldFolders({ computer, value: read });
				/* THE READER'S FOLDER WINS over a later read (review R2): the success path
				 *  fills the default only into a slot nobody has filled, so a folder applied
				 *  in the sheet survives a re-read of any kind — this read's own retry
				 *  included. */
				setHeldDirectory((held) => foldersApplied(held, computer, read));
				setDirectoriesError(null);
				setDirectoriesSettled(directoriesAttempt);
				if (pressAnswered(foldersPressed.current, directoriesAttempt)) {
					foldersPressed.current = NO_PRESS;
					setHeroFocus((request) => request + 1);
				}
			})
			.catch((cause: unknown) => {
				if (!live) return;
				const failure = foldersFailure(cause);
				/* A resume blip is held and re-asked once at the window's end; the
				 *  last good folders (or the loading state) stay meanwhile. */
				if (holdReadFailure(failure, resumeClock)) {
					heldReask = heldTimer(resumeClock, 0, () => {
						heldReask = null;
						if (live) setDirectoriesAttempt((attempt) => attempt + 1);
					});
					return;
				}
				setDirectoriesError(failure);
				setDirectoriesSettled(directoriesAttempt);
				if (foldersPressed.current === directoriesAttempt)
					foldersPressed.current = NO_PRESS;
			});
		return () => {
			live = false;
			heldReask?.();
		};
	}, [relay, tunnelId, directoriesAttempt, resumeClock]);

	/* `modelsAttempt` is the re-run trigger (see above), and is now read too: the
	 *  settle records WHICH attempt answered, for the Retry's `loading`. Routed
	 *  through the shared route-scoped `catalogueStore` so Home and Session share
	 *  one single-flight `/api/models` fetch and `default` descriptor. */
	useEffect(() => {
		const active = relay();
		if (!active) {
			/* As the folders read: an unserved press does not ride the reconnect. */
			if (modelsPressed.current === modelsAttempt)
				modelsPressed.current = NO_PRESS;
			return;
		}
		let live = true;
		let heldReask: (() => void) | null = null;
		const scope = catalogueStore.getState().scopeForClient(active);
		void catalogueStore
			.getState()
			.fetchModels(scope, active, { force: modelsAttempt > 0 })
			.then((items) => {
				if (!live) return;
				const slice = catalogueStore.getState().scopes[scope]?.models;
				if (items !== null) {
					setModels(items);
					setCatalogueDefault(slice?.defaultModel);
					setModelsRead("ready");
					setModelsSettled(modelsAttempt);
					if (pressAnswered(modelsPressed.current, modelsAttempt)) {
						modelsPressed.current = NO_PRESS;
						setHeroFocus((request) => request + 1);
					}
					return;
				}
				const cause = slice?.lastError;
				// As the folders read: a resume blip is re-asked, not shown.
				if (
					cause != null &&
					holdReadFailure(foldersFailure(cause), resumeClock)
				) {
					heldReask = heldTimer(resumeClock, 0, () => {
						heldReask = null;
						if (live) setModelsAttempt((attempt) => attempt + 1);
					});
					return;
				}
				setModelsRead("failed");
				setModelsSettled(modelsAttempt);
				if (modelsPressed.current === modelsAttempt)
					modelsPressed.current = NO_PRESS;
			});
		return () => {
			live = false;
			heldReask?.();
		};
	}, [relay, modelsAttempt, resumeClock]);

	/* The next attempt is computed from the render's value, not inside the
	 *  updater: an updater must stay pure (StrictMode calls it twice). */
	const retryDirectories = useCallback(() => {
		const next = directoriesAttempt + 1;
		foldersPressed.current = next;
		setDirectoriesAttempt(next);
	}, [directoriesAttempt]);

	const retryModels = useCallback(() => {
		const next = modelsAttempt + 1;
		modelsPressed.current = next;
		setModelsAttempt(next);
	}, [modelsAttempt]);

	/* ONE automatic re-ask after a credential failure, and only once the route is
	 * live again: the first read of a mount can race the token renewal the connection
	 * layer performs behind the reader. Once per mount, never a loop — a failure that
	 * survives a live route is an ANSWER, and re-asking it would only repeat it. */
	const autoRetried = useRef(false);
	useEffect(() => {
		if (autoRetried.current) return;
		if (!isAuthFailure(directoriesError)) return;
		if (phase !== "live") return;
		autoRetried.current = true;
		setDirectoriesAttempt((attempt) => attempt + 1);
	}, [directoriesError, phase]);

	/* A cold start with no route belongs on the welcome surface — the list's own
	 * effect, moved with the landing. Every term is a measured case in the old
	 * screen's comment (store docs + the harness's cells); the refusal clause is
	 * what keeps a revoked credential's surface on the screen that renders it. */
	useEffect(() => {
		/* Only while Home is the route on screen: see `signed-out-landing.ts`
		 * (a cold Team Bridge tap's thread sits on top of Home). */
		const landing = signedOutLanding({
			focused,
			coldStartSettled,
			busy,
			routed,
			refusal,
			savedTunnel,
			phase,
			restoredAccount,
			signInPending,
			cloudAvailable,
		});
		if (landing !== null) router.replace(landing);
	}, [
		busy,
		coldStartSettled,
		focused,
		phase,
		refusal,
		restoredAccount,
		router,
		routed,
		savedTunnel,
		signInPending,
		cloudAvailable,
	]);

	/* The inbox's own number, from the same frame (contract §5.4). Same absence
	 * rule: `null` draws no numeral, never a 0 the machine did not send. */
	const inboxCount = useLiveInboxBadge(inbox);

	// Home can start a new conversation or switch computers without unmounting.
	const ownsCamera = useCameraVisit(focused, startup.coordinator, tunnelId);
	const attach = useCallback(
		(source: AttachSource, via: PasteVia = "sheet") => {
			const stale = () => source === "camera" && !ownsCamera();
			if (stale()) return;
			if (cloudTargetIsCloud || localFallbackAtSend) {
				setComposerError(t("mobile.cloud_session.images.unsupported"));
				return;
			}
			void (async () => {
				const endAttach = attachLatch.begin();
				setComposerError(null);
				setAttachNotice(null);
				try {
					/* The latest images, by ref: a closure over this render could miss a
					 * photo added since, and the library's limit is "what is in the draft". */
					const { images: added, notice } = await readImagesFrom(
						source,
						() => imagesRef.current,
					);
					/* Abandoned by an Attach press, or superseded by a newer pick
					 *  (`attach-latch.ts`, R1): the reader has moved on. */
					if (!endAttach.current() || stale()) return;
					if (added.length > 0) {
						setImages((current) => [...current, ...added]);
						if (notice !== null) setAttachNotice(notice);
					} else if (notice !== null) {
						setAttachNotice(notice);
					} else if (source === "paste") {
						/* A press with no outcome reads as a broken control — the same rule
						 *  `attachError` follows in the other direction. */
						setComposerError(pasteNothingLine(via, Platform.OS));
					}
				} catch (failure) {
					if (!endAttach.current() || stale()) return;
					/* Said, never swallowed — the composer's own error line. */
					setComposerError(attachFailureLine(source, failure));
				} finally {
					endAttach();
				}
			})();
		},
		[
			attachLatch,
			ownsCamera,
			setImages,
			cloudTargetIsCloud,
			localFallbackAtSend,
		],
	);

	/** Images pasted into the message field on a phone (`paste-image-field.tsx`):
	 *  the same latch, strip and failure line as the sheet's rows
	 *  (`use-composer.ts`'s `pasteImages` is the session view's copy). */
	const pasteImages = useCallback(
		(uris: string[]) => {
			void (async () => {
				const endAttach = attachLatch.begin();
				setComposerError(null);
				try {
					const pasted = await readPastedImages(uris);
					if (!endAttach.current()) return;
					setImages((current) => [...current, ...pasted]);
				} catch {
					if (!endAttach.current()) return;
					setComposerError(composerCopy().attachError);
				} finally {
					endAttach();
				}
			})();
		},
		[attachLatch, setImages],
	);

	/** The web paste event's image file: same strip, same failure line as the
	 *  sheet's own rows (`use-composer.ts`'s `pasteFile` is the session view's
	 *  copy of this handler). */
	const pasteFile = useCallback(
		(file: File) => {
			void (async () => {
				setAttaching(true);
				setComposerError(null);
				try {
					const image = await readWebImageFile(file);
					setImages((current) => [...current, image]);
				} catch {
					setComposerError(composerCopy().attachError);
				} finally {
					setAttaching(false);
				}
			})();
		},
		[setImages],
	);

	/** The folder the next start names: the live selection's, else the held one.
	 *  One expression for the chip's text, its spoken label and the sheet's ✓. */
	const startFolder = startup.snapshot.selection?.cwd ?? homeDirectory;

	/* `language` is a dependency here because this memo holds RENDERED COPY: the
	 * disabled sentence is a `t()` reading, resolved at call time. Without it a
	 * language frame repaints this screen and the memo hands back the sentence of
	 * the locale it was last computed in (review M3).
	 *
	 * The lint rule cannot see that link: `t()` reads the preference from the
	 * module-level source in `src/i18n/locale.ts`, so the body never MENTIONS
	 * `language` and biome calls the dependency unnecessary. It is a TRIGGER — the
	 * same shape as `use-refusal-reveal.ts`'s `owed` — so the rule is silenced with
	 * the reason here rather than satisfied by deleting a dependency that matters. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: the copy readers read the locale live, so it must re-run the memo (see above)
	const controls: ComposerControls = useMemo(
		() => ({
			primary: {
				kind: "send",
				/* Same morph as a session's: `…` while a send is in flight, `↑`
				 * otherwise, and the word lives in the accessible label. */
				label: "↑",
				op: "prompt",
				disabled:
					cloudStarting ||
					homeSendDisabled({
						unconfirmed,
						heldQueue,
						draft,
						imageCount: images.length,
						connected: connected && !authBlocked && !offline,
						canCloudStart,
					}),
				accessibilityLabel: starting ? "Queue message" : "Send message",
			},
			stopVisible: running,
			sending: cloudStarting,
			/* The home's start is not a send ↑ could finish. */
			sendReady: false,
			clearBlocked: false,
			/* The one sentence the composer says when it cannot send: with nothing
			 * connected there is nothing to send to. An empty draft is disabled for
			 * the self-evident reason and says nothing. */
			disabledReason:
				images.length > 0 && (cloudTargetIsCloud || localFallbackAtSend)
					? t("mobile.cloud_session.images.unsupported")
					: (connected || canCloudStart) && !authBlocked && !offline
						? null
						: connectDisabledReason(),
			/* Home starts a session; there is no earlier send to queue behind. */
			arm: false,
			armed: false,
			/* The home has no session and no health dot, so it can never be ended:
			 *  the placeholder never switches to the reopen hint here. */
			ended: false,
		}),
		/* See the trigger note above: `t()` reads the locale live, so the rendered
		 * sentence must be recomputed when `language` changes. */
		[
			connected,
			draft,
			images.length,
			starting,
			running,
			language,
			unconfirmed,
			heldQueue,
			canCloudStart,
			authBlocked,
			offline,
			cloudTargetIsCloud,
			localFallbackAtSend,
			cloudStarting,
		],
	);

	/* `language` IS a dependency now: the two "nothing chosen" states show a catalogue
	 * word (the computer's default is in effect, or the list could not be read), so a
	 * language frame must repaint this memo — the note that used to sit here said this
	 * list gains `language` the day those labels were keyed. The reading is DERIVED
	 * (`homeModelReading`) rather than an expression, so "nothing chosen" and "the
	 * catalogue could not be read" cannot collapse into the one `n/a` that reported a
	 * silent failure as a connected session. */
	// On a cloud draft the model chip and sheet read Radient Pass `/v1/models`
	// (falling back to server default cleanly while loading), never local daemon
	// defaults; effort is withheld on cloud (not in `CreateCloudSessionRequest`).
	const cloudDefaultModel = cloudModels[0] ?? null;
	const verifiedCloudPick =
		cloudModels.find((m) => m.selector === cloudPick?.selector) ?? null;
	const runModels = cloudTargetIsCloud ? cloudModels : models;
	const runModelsRead: CatalogueRead = cloudTargetIsCloud
		? cloudModelsRead
		: modelsRead;
	const runCatalogueDefault = useMemo(() => {
		if (!cloudTargetIsCloud) return catalogueDefault;
		if (cloudDefaultModel === null) return null;
		return {
			selector: cloudDefaultModel.selector,
			provider: cloudDefaultModel.provider,
			model_id: cloudDefaultModel.model_id,
			effort: null,
		};
	}, [cloudTargetIsCloud, cloudDefaultModel, catalogueDefault]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: t() reads locale live
	const runSettings = useMemo(
		() =>
			homeRunSettings({
				sessionId: startup.snapshot.sessionId,
				sessions: rawSessions,
				connected: cloudTargetIsCloud ? cloudAvailable : connected,
				modelsRead: runModelsRead,
				chosenModel: cloudTargetIsCloud ? verifiedCloudPick : chosenModel,
				chosenEffort: cloudTargetIsCloud ? null : chosenEffort,
				models: runModels,
				catalogueDefault: runCatalogueDefault,
				offer: cloudTargetIsCloud ? { kind: "none" } : offer,
				defaultEffort: cloudTargetIsCloud ? null : defaultEffort,
				projection: adoptedSettingsProjection,
				optimistic: {
					model: cloudTargetIsCloud ? null : modelSwitch.optimisticModel,
					effort: null,
				},
			}),
		[
			modelSwitch.optimisticModel,
			adoptedSettingsProjection,
			chosenModel,
			chosenEffort,
			verifiedCloudPick,
			runModelsRead,
			cloudTargetIsCloud,
			cloudAvailable,
			connected,
			runModels,
			runCatalogueDefault,
			offer,
			defaultEffort,
			startup.snapshot.sessionId,
			rawSessions,
			language,
		],
	);
	const { chips } = runSettings;

	/* The one error line the Home composer paints (a `/model` refusal leads; then
	 * a failed team switch; then the startup / send error). A model switch never
	 * paints a green success notice — the model chip and ✓ carry the result. */
	const homeErrorLine =
		modelSwitch.error ??
		liveTeamPicker.error ??
		(unconfirmed ? composerError : (startup.snapshot.error ?? composerError));

	/* One commit path for all three pickers: the picker's own state moves, and the
	 *  coordinator's record is rewritten through `homeStartSelection` — the SAME
	 *  writer as the live body, so the record cannot hold a field (an uncapable
	 *  effort, an invented model) the live body would not. Each picker commits on
	 *  its own tap; there is no Apply step left to forget. */
	const commit = (next: {
		cwd?: string;
		model?: ModelEntry | null;
		effort?: string | null;
		/** The agent/team sheet's pick; `null` is "Default agent". */
		target?: StartTarget | null;
	}) => {
		const cwd = next.cwd ?? startup.snapshot.selection?.cwd ?? homeDirectory;
		const model = next.model !== undefined ? next.model : chosenModel;
		const effort = next.effort !== undefined ? next.effort : chosenEffort;
		if (next.cwd !== undefined) {
			setHeldDirectory({ computer: tunnelId, value: next.cwd });
			setAppliedOn({ computer: tunnelId, value: true });
		}
		setChosenModel(model);
		setChosenEffort(effort);
		const nextTarget = next.target !== undefined ? next.target : chosenTarget;
		if (next.target !== undefined) target.choose(next.target);
		const body = homeStartSelection({
			cwd,
			chosenModel: model,
			chosenEffort: effort,
			effortSupported,
			target: nextTarget,
		});
		if (body !== null) void startup.configure(body, true);
	};

	// The coordinator freezes the submitted bytes; later typing stays editable.
	// `onAccepted` runs on admission only (a resting mic line ends there; see
	// `home-dictation-send.ts`).
	const executeCloudStart = async (
		text: string,
		computeMode: CloudComputeMode,
		clearSubmitted: () => boolean,
		onAccepted?: () => void,
		retry?: CloudAttempt,
	) => {
		if (
			cloudFlight.current ||
			(retry && cloudAttemptRef.current !== retry) ||
			!canCloudStart ||
			!cloudGrant?.current() ||
			!radientAccountId ||
			activeScope.current !== sendScope
		)
			return;
		cloudFlight.current = sendScope;
		setCloudStarting(true);
		try {
			if (retry) {
				setCloudRetryBusy(true);
				await refreshCloudCapacity(true);
				const fresh = useCloudCapacitySlice.getState();
				if (
					activeScope.current !== sendScope ||
					!cloudGrant.current() ||
					cloudAttemptRef.current !== retry ||
					!liveHomeSendStateRef.current.cloudAvailable ||
					fresh.accountId !== radientAccountId ||
					(fresh.capacity && fresh.capacity.enabled !== true)
				)
					return;
			}
			setCloudRefusal(null);
			setCloudRefusalKind("");
			setComposerError(null);
			const tryAttempt = async (
				mode: CloudComputeMode,
				allowSpotSwitch: boolean,
				spotSwitchedByClient = false,
			): Promise<void> => {
				const prev = cloudAttemptRef.current;
				const resolvedModel =
					verifiedCloudPick?.selector ?? cloudDefaultModel?.selector;
				const attempt: CloudAttempt =
					prev &&
					prev.request.text === text &&
					prev.request.computeMode === mode
						? prev
						: {
								request: {
									client: cloudClient,
									text,
									computeMode: mode,
									idleTimeoutSeconds: cloudTarget.idleTimeoutSeconds,
									allowOnDemandFallback: cloudTarget.spotFallback,
									...(resolvedModel ? { model: resolvedModel } : {}),
									...(cloudRepoUrl !== "" ? { repoUrl: cloudRepoUrl } : {}),
									clientRequestId: cloudRequestId(),
								},
								clearSubmitted,
								onAccepted,
							};
				cloudAttemptRef.current = attempt;
				const { clientRequestId } = attempt.request;
				try {
					const created = await startCloudSessionFromPrompt(attempt.request);
					if (activeScope.current !== sendScope || !cloudGrant.current())
						return;
					registerPendingEcho(
						cloudSlot(created.sessionId, cloudGrant.generation),
						{
							commandId: clientRequestId,
							text,
							imageCount: 0,
							op: "prompt",
							accepted: true,
							cloudStart: true,
						},
					);
					cloudAttemptRef.current = null;
					cloudTarget.markConversationStarted({
						kind: "cloud",
						computeMode: mode,
					});
					if (attempt.clearSubmitted()) {
						attempt.onAccepted?.();
						modelSwitch.clear();
						setComposerError(null);
						setAttachNotice(null);
					}
					if (radientAccountId !== null) {
						cloudSessionListStore.getState().upsertRow(radientAccountId, {
							session_id: created.sessionId,
							title: text.trim().slice(0, 80) || t("mobile.cloud_session.name"),
							status: created.status,
							compute_mode: created.computeMode,
							created_at: Math.floor(Date.now() / 1000),
							updated_at: Math.floor(Date.now() / 1000),
						} as never);
					}
					if (ownsKeyboard.current) {
						fieldRef.current?.blur();
						Keyboard.dismiss();
					}
					// D4 explicit billing notice travels to the destination session
					// screen (`spot.switched_notice`), never a Home-only imperative
					// prompt unmounted by navigation (C16). Only a verified server
					// rate is forwarded — null rate never fabricates a price.
					const switchedToFast =
						spotSwitchedByClient ||
						(mode === "cheap" && created.computeMode === "fast");
					const verifiedFastRate = rateLineParams(
						useCloudCapacitySlice.getState().capacity ?? cloudCapacity,
						"fast",
					)?.rate;
					setCloudHandoff(true);
					offerScene(
						cloudSlot(created.sessionId, cloudGrant.generation),
						sceneClock.current,
					);
					router.push({
						pathname: "/session/[id]",
						params: {
							id: created.sessionId,
							cloud: "1",
							requestedMode: computeMode,
							...(switchedToFast
								? {
										spotSwitched: "1",
										...(verifiedFastRate !== undefined
											? { spotFallbackRate: verifiedFastRate }
											: {}),
									}
								: {}),
						},
					});
				} catch (cause) {
					if (activeScope.current !== sendScope || !cloudGrant.current())
						return;
					if (
						allowSpotSwitch &&
						attempt.request.allowOnDemandFallback &&
						mode === "cheap" &&
						isCloudError(cause) &&
						(cause.kind === "capacity_unavailable" ||
							cause.code === "capacity_unavailable" ||
							cause.code === "spot_unavailable")
					) {
						// Explicit Settings opt-in (`Use Faster capacity if spot is full`):
						// ONE bounded switch to Faster; destination session screen
						// renders the past-tense `spot.switched_notice` once started.
						cloudTarget.selectCloudForDraft("fast");
						await tryAttempt("fast", false, true);
						return;
					}
					const refusalCopy = cloudRefusalCopy(cause);
					if (!refusalCopy.silent) {
						setCloudRefusal(refusalCopy);
						setCloudRefusalKind(isCloudError(cause) ? cause.kind : "");
						setCloudRetryAt(
							refusalCopy.retryAfterMs !== null && refusalCopy.retryAfterMs > 0
								? Date.now() + refusalCopy.retryAfterMs
								: 0,
						);
					}
				}
			};
			await tryAttempt(computeMode, true);
		} finally {
			if (cloudFlight.current === sendScope) {
				cloudFlight.current = null;
				setCloudRetryBusy(false);
				setCloudStarting(false);
			}
		}
	};
	const executeCloudStartRef = useRef(executeCloudStart);
	executeCloudStartRef.current = executeCloudStart;
	const liveHomeSendStateRef = useRef({
		localConnected: localForSend,
		cloudAvailable: canCloudStart,
	});
	liveHomeSendStateRef.current = {
		localConnected: localForSend,
		cloudAvailable: canCloudStart,
	};

	const send = (onAccepted?: () => void) => {
		if (
			cloudStarting ||
			cloudFlight.current ||
			activeScope.current !== sendScope
		)
			return;
		if (modelSwitch.send(images.length > 0)) return;
		// Off-switch: cloud start requires `cloudAvailable` right now; when cloud
		// is disabled/unavailable a connected computer handles Send locally and
		// `executeCloudStart` is NEVER called (Reviewer M5).
		if ((cloudTargetIsCloud && cloudAvailable) || localFallbackAtSend) {
			if (images.length > 0) {
				setComposerError(t("mobile.cloud_session.images.unsupported"));
				return;
			}
			const text = draft;
			if (text.trim() === "") return;
			const clearSubmitted = startup.captureDraft();
			if (cloudTargetIsCloud && cloudAvailable) {
				void executeCloudStart(
					text,
					cloudTarget.computeMode,
					clearSubmitted,
					onAccepted,
				);
				return;
			}
			cloudFlight.current = sendScope;
			void (async () => {
				setCloudStarting(true);
				setComposerError(null);
				setCloudRefusal(null);
				try {
					const decision = await resolveUnsentHomeSend({
						draftKey: cloudDraftKey,
						computerName,
						localConnected: localForSend,
						cloudAvailable,
						isLocalConnected: () => liveHomeSendStateRef.current.localConnected,
						isCloudAvailable: () => liveHomeSendStateRef.current.cloudAvailable,
					});
					if (activeScope.current !== sendScope) return;
					if (decision.kind === "local") {
						startup.send(() => onAccepted?.());
						return;
					}
					if (decision.kind === "ask" || decision.kind === "keep_waiting") {
						return;
					}
					// Transfer the same press synchronously from routing to creation.
					cloudFlight.current = null;
					await executeCloudStartRef.current(
						text,
						decision.computeMode,
						clearSubmitted,
						onAccepted,
					);
				} finally {
					if (cloudFlight.current === sendScope) {
						cloudFlight.current = null;
						setCloudStarting(false);
					}
				}
			})();
			return;
		}
		const firstSend =
			startup.snapshot.sessionId === null &&
			startup.snapshot.queue.length === 0 &&
			!startup.snapshot.saving?.length;
		startup.send(() => {
			onAccepted?.();
			modelSwitch.clear();
			// A photo-limit notice describes the draft that just left; the session
			// composer clears it at its own send (`use-composer.ts`). Admission is
			// where the draft is emptied, so a refused tap keeps notice and draft.
			setComposerError(null);
			setAttachNotice(null);
			if (!firstSend) return;
			// Only durable admission yields the keyboard. Rejected taps retain the
			// focused draft; no timer or animation await delays dispatch. The same
			// mounted input becomes the conversation composer without autofocus.
			if (!ownsKeyboard.current) return;
			fieldRef.current?.blur();
			Keyboard.dismiss();
		});
		// Send can beat the directory read. Give that same in-flight answer
		// directly to the submitted owner even if Home unmounts or New rotates
		// it. Neither a stale tap nor a different computer may supply defaults.
		const pending = directoryRead.current;
		const owner = startup.coordinator;
		if (
			firstSend &&
			!selection &&
			!startup.snapshot.selection &&
			owner?.snapshot().saving?.length &&
			pending?.client === client &&
			client
		) {
			void pending.result.then(
				({ default: cwd }) => {
					if (relay() !== client) return;
					const body = homeStartSelection({
						cwd,
						chosenModel,
						chosenEffort,
						effortSupported,
						target: chosenTarget,
					});
					if (body) void owner.configure(body);
				},
				() => {},
			); // The folder read already owns its visible failure and retry.
		}
	};

	/* The home's mic (TestFlight 578): the same dictation machine as a session's,
	 *  landing the transcript in this draft. Transcription is the computer's own
	 *  STT, so it needs only the active relay, not a session. */
	const voice = useHomeDictation({
		endpoints: client,
		capabilities,
		draft,
		setDraft,
		onError: setComposerError,
	});
	useComposerPrewarm({
		client,
		capabilities,
		eligible:
			focused &&
			!workspaceDrawer.visible &&
			phase === "live" &&
			liveFrameAt !== null &&
			!listStale &&
			!offline &&
			!adopted &&
			selectionEditable &&
			!heldQueue &&
			!startup.snapshot.saving?.length,
		editor: startup.coordinator,
		draftEdited: startup.coordinator?.hasDraftEdits() === true,
		draft,
		imageCount: images.length,
		voicePhase: voice.phase,
	});
	/* The reader's OWN draft writes — typing and a suggestion pick — end a resting
	 *  mic line (#323). A pick fills exactly the empty draft a failed start leaves,
	 *  so it must not keep the line under the text (round 3). The transcript
	 *  append stays on the bare `setDraft` above: it is what "Transcript added"
	 *  announces. */
	const editDraft = (text: string) => {
		voice.clearOutcome();
		setDraft(text);
	};

	/* Keep the latest coordinator behind a stable callback: a pending drawer
	 * dismissal must not focus an old draft after Home re-renders. The provider
	 * consumes each New-chat intent once, including across route remounts. */
	const newConversationRef = useRef(startup.newConversation);
	newConversationRef.current = startup.newConversation;
	/* A team is a heavyweight target, so a New chat starts at the default
	 *  (D-S18); held in a ref so the memoised callback keeps its one dep. */
	const resetTargetRef = useRef(target.reset);
	resetTargetRef.current = target.reset;
	const newChat = useCallback(() => {
		closeDrawer();
		resetTargetRef.current();
		void newConversationRef
			.current()
			.then((stillHere) =>
				requestAnimationFrame(() => {
					if (stillHere?.()) fieldRef.current?.focus();
				}),
			)
			.catch(() => setComposerError("Could not open a new draft safely."));
	}, [closeDrawer]);

	const consumeNewChatRequest = workspaceDrawer.consumeNewChatRequest;
	useFocusEffect(
		useCallback(() => {
			if (consumeNewChatRequest(newChatRequest)) newChat();
		}, [newChatRequest, consumeNewChatRequest, newChat]),
	);

	const pane = (
		<ConversationsPane
			onClose={split ? undefined : closeDrawer}
			onNavigate={split ? undefined : closeDrawer}
			onNewChat={newChat}
			notice={notice}
			homeDirectory={homeDirectory}
		/>
	);

	// Echoes include the optimistic saving frame. Do not wait for the
	// server ID, or briefly brighten again when that ID replaces the echo.
	const backdrop = {
		target:
			adopted || echoes.length > 0 || cloudStarting || cloudHandoff
				? ("chat" as const)
				: ("newChat" as const),
		focused:
			focused &&
			homeRecovery === null &&
			(startup.snapshot.loaded ||
				cloudTargetIsCloud ||
				(!hasPairedComputer && !awaitingDevice)),
		paused: workspaceDrawer.visible,
	};
	const crest = <ArcticCrest {...backdrop} />;
	const composerColumn = (
		<ReadableColumn
			/* The readable measure: on a phone the SCREEN's cap already owns it (a
			 *  second cap would be margins inside margins), and on a split the cap
			 *  belongs HERE — a composer 1,000 pt wide under a 720 pt transcript reads
			 *  as a different surface (the old list screen's QA Q10, applied to the
			 *  home). `null` leaves it off, `undefined` takes `layout.measure`. */
			measure={split ? undefined : null}
		>
			<ChatBackground {...backdrop} clock={sceneClock} />
			{/* One exclusive recovery story; a cached transcript is not an empty home.
			 * Restoring is not evidence of expiry. No token/provider decisions here. */}
			<View className="flex-1">
				{signInPending && !connected ? (
					/* Keep in-flight handoff, `?error=access_denied` cancel, and failure
					 * feedback visible on Home beside preserved org-MFA context instead of
					 * dropping into generic `"restoring"` or `"no-host"` (D1). */
					<View className="gap-3 px-4" testID={SURFACE.homeRecovery}>
						{homeMfaCopy ? (
							<View
								className="gap-1.5 rounded-md border border-hairline bg-surface p-4"
								accessibilityRole={ROLE.alert}
								accessibilityLiveRegion={LIVE_REGION.polite}
							>
								<Text
									{...composedDir}
									className="text-heading text-ink"
									accessibilityRole={ROLE.header}
								>
									{homeMfaCopy.title}
								</Text>
								<Text
									{...composedDir}
									className="text-body-sm text-ink-muted"
									accessibilityRole={ROLE.text}
								>
									{homeMfaCopy.body}
								</Text>
							</View>
						) : null}
						<SignInPanel
							state={signInState}
							diagnostics={signInDiagnostics}
							onStart={() => void signInWithRadient()}
							onUseAddress={() => undefined}
						/>
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.chrome.home.saved_draft")}
						</Text>
					</View>
				) : namedRefusal ? (
					/* A cause the taxonomy named gets its own words and buttons here
					 *  too, not "couldn't connect" + Retry (PR #261 Q2,
					 *  `homeNamedRefusal`). The draft line stays: it is Home's. */
					<View className="px-4" testID={SURFACE.homeRecovery}>
						<RefusalSurface
							kind={namedRefusal.kind}
							subject={namedRefusal.subject}
							detail={namedRefusal.detail}
							remedy={namedRefusal.remedy}
							copy={namedRefusal.copy}
							retryAfterMs={namedRefusal.retryAfterMs}
							onRetry={() => void retry()}
							onRefreshList={() => void refreshComputers()}
							onSignIn={() => void signInWithRadient()}
						/>
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.chrome.home.saved_draft")}
						</Text>
					</View>
				) : homeRecovery ? (
					<HomeRecovery
						kind={homeRecovery}
						host={listLabel(computers, tunnelId, route)}
						detail={refusal?.detail ?? undefined}
						onRetry={() => void retry()}
						onSignIn={() => router.push("/welcome")}
						onConnect={() => router.push("/tunnels")}
					/>
				) : null}
				<CloudOnboardingCard
					visible={
						homeRecovery === null &&
						startup.snapshot.sessionId === null &&
						!hasPairedComputer &&
						cloudTargetIsCloud &&
						!cloudTarget.connectComputerCardDismissed
					}
					onDismiss={cloudTarget.dismissConnectComputerCard}
				/>
				{startup.snapshot.sessionId ? (
					<StartupTranscript
						sessionId={startup.snapshot.sessionId}
						onStreaming={setRunning}
						onLiveTeam={setTeamOwner}
						onHeaderFacts={onHeaderFacts}
						onSettingsProjection={onSettingsProjection}
						headerComputerId={tunnelId}
						echoes={echoes}
						onWitness={witnessStartup}
						onPutBack={putBackStartup}
						startingAs={chosenTarget?.label ?? null}
					/>
				) : echoes.length > 0 && homeRecovery === null ? (
					/* Before the start has answered there is no session to adopt, but
					 *  the reader has sent: show what they sent, not the splash
					 *  (operator, TestFlight 906). */
					<StartupPreview
						echoes={echoes}
						onPutBack={putBackStartup}
						startingAs={chosenTarget?.label ?? null}
					/>
				) : homeRecovery === null ? (
					<HomeSplash
						draft={draft}
						editing={editing}
						workList={workListSlotNow}
						onPick={editDraft}
						onOpenSession={openWorkListSession}
						homeDirectory={homeDirectory}
						basis={sidebarView.basis}
						starting={starting}
						focusRequest={heroFocus}
						identity={
							!cloudTargetIsCloud && target.offered
								? {
										label: identity.label,
										kind: chosenTarget?.kind ?? "default",
										agentId: identity.avatar?.agentId ?? null,
										avatarSha256: identity.avatar?.avatarSha256 ?? null,
										chosen: chosenTarget !== null,
										/* D-S10: not connected, or the start is in flight or done. */
										disabled: !connected || !selectionEditable,
										onPress: () => setPicker("identity"),
									}
								: null
						}
					/>
				) : null}
			</View>

			{/* THE NOTICE STACK'S CAP (QA Q-R2-1, `composer-stack.ts`). Everything
			 *  between the hero and the composer lives in this one ScrollView. It
			 *  may shrink but never grow, so it is as tall as its notices until
			 *  they outgrow the room above the composer. Then it stops at the
			 *  composer's resting top and scrolls, instead of pushing the composer
			 *  off the screen. */}
			<ScrollView
				style={NOTICE_STACK_STYLE}
				keyboardShouldPersistTaps="handled"
				testID={SURFACE.homeNoticeStack}
			>
				{cloudTarget.fallbackPrompt !== null &&
				cloudAvailable &&
				!(
					cloudRefusal !== null &&
					cloudTarget.fallbackPrompt.phase === "fallback_active"
				) ? (
					<View className="px-4 pt-2">
						<FallbackBanner
							prompt={cloudTarget.fallbackPrompt}
							canUseNow={cloudTarget.canUseNow && cloudAvailable}
							onUseNow={() => {
								// Unified `Use Radient Cloud now`: starts the current draft
								// immediately on explicit tap (no hidden ref race, M6).
								if (
									draft.trim() !== "" &&
									!cloudStarting &&
									images.length === 0
								) {
									void executeCloudStart(draft, "fast", startup.captureDraft());
									return;
								}
								runCloudNowAction();
							}}
							onWaitLocal={() => {
								cloudTarget.keepWaitingLocal();
							}}
							onSwitchToComputer={() => {
								cloudTarget.switchDraftToLocal();
							}}
							computerName={computerName}
							modeLabel={t("mobile.cloud_session.tier.faster_title")}
							suppressedByRefusal={cloudRefusal !== null}
							startingInFlight={cloudStarting}
						/>
					</View>
				) : null}
				{cloudRefusal !== null &&
				!cloudRefusal.silent &&
				cloudRefusal.message !== "" ? (
					<View
						accessibilityLiveRegion="polite"
						className="mx-4 mt-2 gap-3 rounded-md border border-border-control bg-surface px-3 py-3"
						testID={SURFACE.cloudHomeRefusal}
					>
						<Text className="text-body-sm text-ink">
							{cloudRefusalKind === "capacity_unavailable"
								? spotCapacityUnavailablePrompt(
										homeFastRate,
										cloudRefusal.message,
									).body
								: cloudRefusal.message}
						</Text>
						<View className="flex-row flex-wrap items-center gap-2">
							{cloudRefusal.remedy === "add_credits" ||
							cloudRefusal.remedy === "open_billing" ? (
								<>
									<Button
										size="sm"
										variant="primary"
										label={
											cloudRefusal.remedyLabel ??
											t("mobile.cloud_session.remedy.add_credits")
										}
										onPress={() => {
											void WebBrowser.openBrowserAsync(
												RADIENT_CONSOLE_BILLING_URL,
											);
										}}
										testID={CONTROL.cloudHomeRemedyAction}
									/>
									<Button
										size="sm"
										variant="quiet"
										label={t("mobile.computers.setup.check_again")}
										loading={cloudRetryBusy}
										disabled={cloudRetryBusy}
										onPress={() => {
											if (cloudRetryBusy) return;
											void (async () => {
												setCloudRetryBusy(true);
												try {
													await refreshCloudCapacity(true);
													const freshCap =
														useCloudCapacitySlice.getState().capacity;
													// Never blind-resend while still unfunded: keep draft
													// and card until capacity says funded (M10, MINOR 4).
													if (freshCap?.funded === true) {
														setCloudRefusal(null);
													}
												} finally {
													setCloudRetryBusy(false);
												}
											})();
										}}
										testID={CONTROL.cloudHomeRefusalCheckAgain}
									/>
								</>
							) : cloudRefusal.remedy === "sign_in" ? (
								<Button
									size="sm"
									variant="primary"
									label={cloudRefusal.remedyLabel ?? t("mobile.signin.start")}
									onPress={() => {
										setCloudRefusal(null);
										router.push("/welcome");
									}}
									testID={CONTROL.cloudHomeRemedyAction}
								/>
							) : cloudRefusal.remedy === "try_again" ? (
								<Button
									size="sm"
									variant={
										cloudRefusalKind === "capacity_unavailable" &&
										homeFastRate === null
											? "primary"
											: "outline"
									}
									label={
										cloudRefusal.remedyLabel ??
										t("mobile.cloud_session.remedy.try_again")
									}
									loading={cloudRetryBusy}
									disabled={cloudRetryBusy || cloudRetryAt > cloudRetryNow}
									onPress={() => {
										const attempt = cloudAttemptRef.current;
										if (!attempt || cloudRetryBusy || Date.now() < cloudRetryAt)
											return;
										void executeCloudStart(
											attempt.request.text,
											attempt.request.computeMode,
											attempt.clearSubmitted,
											attempt.onAccepted,
											attempt,
										);
									}}
									testID={CONTROL.cloudHomeRefusalCheckAgain}
								/>
							) : null}
							{cloudRefusalKind === "capacity_unavailable" &&
							homeFastRate !== null ? (
								<Button
									size="sm"
									variant="primary"
									label={t("mobile.cloud_session.spot.switch_fast")}
									disabled={cloudStarting}
									onPress={() => {
										cloudTarget.selectCloudForDraft("fast");
										setCloudRefusal(null);
										if (
											draft.trim() !== "" &&
											cloudAvailable &&
											!cloudStarting
										) {
											void executeCloudStart(
												draft,
												"fast",
												startup.captureDraft(),
											);
										}
									}}
									testID={CONTROL.cloudHomeSwitchFast}
								/>
							) : null}
						</View>
					</View>
				) : null}
				{startup.parked.map((owner) => (
					<ParkedEditor
						key={owner.snapshot().scope}
						owner={owner}
						open={() => {
							void startup
								.newConversation(owner)
								.catch(() =>
									setComposerError(t("mobile.home.startup_queue.check_start")),
								);
						}}
					/>
				))}
				{needsRecovery ? (
					<View className="px-4 py-2" testID={SURFACE.startupPending}>
						{queueLine !== null ? (
							<Text
								accessibilityLiveRegion="polite"
								className="text-body-sm text-ink-muted"
							>
								{unconfirmed
									? (startup.snapshot.error ?? queueLine)
									: queueLine}
							</Text>
						) : null}
						<View className="flex-row flex-wrap items-center gap-x-2">
							{retryStart ? (
								<Button
									label={
										resumeStart
											? t("mobile.home.startup_queue.resume_send")
											: legacyStart
												? t("mobile.home.startup_queue.send_new")
												: t("mobile.session.outbox.retry")
									}
									variant="outline"
									size="sm"
									testID={CONTROL.startupRetry}
									disabled={!connected || !startup.coordinator}
									onPress={
										!heldQueue
											? () => sendFromHome(voice, send)
											: legacyStart
												? startup.sendInNewChat
												: startup.retry
									}
								/>
							) : null}
							{heldQueue ? (
								<Button
									label={t("mobile.home.queue.view")}
									variant="quiet"
									size="sm"
									testID={CONTROL.startupViewQueue}
									onPress={() => setQueueOpen(true)}
								/>
							) : null}
						</View>
					</View>
				) : null}

				{/* THE COMPOSER STACK. Every notice about the composer's own inputs
				 *  lives HERE, inset, above the composer — never as a page Banner
				 *  (design spec §3, operator build 453: "maybe improve the warning style
				 *  accordingly"). The Banner drew a full-bleed wash and a full-width
				 *  rule across the screen's edges right on top of the strip, which read
				 *  as the composer itself deforming. Inset at 16 pt, radius 10, no
				 *  `border-b`, it is the same notice language as "Could not start"
				 *  below, one per screen.
				 *
				 *  THE COMPOSER INVARIANT: these are SIBLINGS stacked above the
				 *  composer, and none of them is an input to it, so the notice grows
				 *  upward into the free band (the hero re-centres in what is left) and
				 *  the composer's box is the same with or without it. When the notices
				 *  outgrow the whole band, the stack's cap (above) stops them at the
				 *  composer's top and they scroll. Asserted in
				 *  `home-composer-invariant.test.ts` and `composer-stack.test.ts`. */}
				{/* The folders read failed. The KIND decides the sentence AND the remedy — a
				 *  credential refusal is not a transient read failure, and offering Retry for it
				 *  pointed the reader at a button that would be refused again: `relay-unauthorized`
				 *  retries `never` and its surface is a password (review R4). The auth branch
				 *  therefore offers the sign-in handoff the splash already uses; every other kind
				 *  keeps the retry, which is a real answer for a read that only raced something.
				 *  A successful read clears the row; a retry that fails again keeps it, which is
				 *  the honest state. */}
				{/* A wait the computer named while the list stream retries (PR #261
				 *  Q3): Home is where the reader is, and it showed a green check.
				 *  Inset in this stack like the folder notice below, so it never
				 *  moves the composer. */}
				{transient ? (
					<View className="px-4 pb-2">
						<TransientNotice />
					</View>
				) : null}
				{!cloudTargetIsCloud && directoriesError !== null ? (
					<View className="px-4 pb-2">
						<Alert
							severity="warning"
							action={
								isAuthFailure(directoriesError)
									? {
											label: t("mobile.chrome.home.sign_in"),
											onPress: () => router.push("/welcome"),
											testID: CONTROL.homeFoldersSignIn,
										}
									: {
											label: t("mobile.computers.retry"),
											onPress: retryDirectories,
											loading: directoriesSettled !== directoriesAttempt,
											testID: CONTROL.homeFoldersRetry,
										}
							}
							testID={CONTROL.homeFoldersBanner}
						>
							{isAuthFailure(directoriesError)
								? foldersReadSignInRequired()
								: foldersReadFailed()}
						</Alert>
					</View>
				) : null}

				{/* The model list could not be read: its own failure, with the retry the
				 *  read never had. This banner is the ONLY place that failure is told: the
				 *  chip keeps saying "Default" because the computer's default still runs (a
				 *  failed read loses the menu, not the model — design D2 / UX U1). */}
				{!cloudTargetIsCloud && modelsRead === "failed" ? (
					<View className="px-4 pb-2">
						<Alert
							severity="warning"
							action={{
								label: t("mobile.computers.retry"),
								onPress: retryModels,
								loading: modelsSettled !== modelsAttempt,
								testID: CONTROL.homeModelsRetry,
							}}
							testID={CONTROL.homeModelsBanner}
						>
							{modelsReadFailed()}
						</Alert>
					</View>
				) : null}

				{problem !== null ? (
					<View className="px-4 pb-2">
						<Alert severity="warning" title="Could not start">
							{problem}
						</Alert>
					</View>
				) : null}
			</ScrollView>
			{cloudTargetIsCloud ? (
				<View
					className="flex-row flex-wrap items-center gap-2 px-4 pb-2"
					testID={SURFACE.cloudHomeControls}
				>
					<Pressable
						accessibilityRole={ROLE.button}
						accessibilityLabel={
							cloudRepoUrl !== ""
								? t("mobile.sidebar.row_label.join", {
										first: t("mobile.cloud_session.workspace.label"),
										second: cloudRepoUrl.split("/").slice(-2).join("/"),
									})
								: t("mobile.cloud_session.workspace.label")
						}
						onPress={() => setCloudWorkspaceOpen(true)}
						testID={CONTROL.cloudHomeWorkspaceChip}
						style={{ minHeight: TOUCH_FLOOR }}
						className="flex-row items-center gap-1.5 rounded-md border border-border-control px-3 py-1"
					>
						<Cloud size={16} color={cloudChipInk} aria-hidden />
						<Text className="text-body-sm text-ink">
							{t("mobile.cloud_session.workspace.label")}
						</Text>
						<ChevronDown size={14} color={cloudChipInk} aria-hidden />
					</Pressable>
					<Pressable
						accessibilityRole={ROLE.button}
						accessibilityLabel={
							cloudTarget.computeMode === "cheap"
								? t("mobile.cloud_session.tier.cheaper_title")
								: t("mobile.cloud_session.tier.faster_title")
						}
						onPress={() => setCloudSpeedOpen(true)}
						testID={CONTROL.cloudHomeSpeedChip}
						style={{ minHeight: TOUCH_FLOOR }}
						className="flex-row items-center gap-1.5 rounded-md border border-border-control px-3 py-1"
					>
						<Gauge size={16} color={cloudChipInk} aria-hidden />
						<Text className="text-body-sm text-ink">
							{cloudTarget.computeMode === "cheap"
								? t("mobile.cloud_session.tier.cheaper_title")
								: t("mobile.cloud_session.tier.faster_title")}
						</Text>
						<ChevronDown size={14} color={cloudChipInk} aria-hidden />
					</Pressable>
				</View>
			) : null}
			<DrawerSwipeClaim>
				<Composer
					crest={crest}
					testID={SURFACE.homeComposer}
					glass={chromeGlass}
					onEditingChange={setEditing}
					onOpenQueue={() => setQueueOpen(true)}
					suppressDisabledHint={homeRecovery !== null}
					controls={controls}
					draft={draft}
					onDraftChange={editDraft}
					images={images}
					onRemoveImage={(index) => {
						setImages((current) => current.filter((_, at) => at !== index));
						setAttachNotice(null);
					}}
					attachNotice={attachNotice}
					onDismissAttachNotice={() => setAttachNotice(null)}
					onAttach={attach}
					onPasteFile={pasteFile}
					onPasteImages={pasteImages}
					attaching={attaching}
					onAttachOpen={attachLatch.abandon}
					/* A send takes the composer: a take still live is dropped and said at
					 *  the tap (design §2.5/U2); a resting mic line ends only once the
					 *  message is admitted (#323, round 1 m1). */
					onSend={() => sendFromHome(voice, send)}
					voice={voice}
					onStop={() => {
						const sid = startup.snapshot.sessionId;
						const active = relay();
						if (sid && active)
							void active
								.command(sid, { op: "abort" })
								.catch(() => setComposerError("Could not stop the turn."));
					}}
					retainedMessage={
						startup.snapshot.phase === "blocked"
							? "Your queued message is retained."
							: null
					}
					notice={null}
					onRetry={startup.retry}
					/* A `/model` refusal answers the reader's latest act, so it leads; its
					 *  Dismiss uncovers whatever it stood over. */
					error={homeErrorLine}
					/* The attach/paste line is the reader's to dismiss, as on the session
					 *  view. Offered only while it is the line SHOWN: a startup error
					 *  outranks it above, and a Dismiss that cleared the hidden line
					 *  would be a control that visibly does nothing. */
					onDismissError={
						modelSwitch.error !== null
							? modelSwitch.clear
							: liveTeamPicker.error !== null
								? liveTeamPicker.dismissError
								: (unconfirmed || startup.snapshot.error == null) &&
										composerError !== null
									? () => setComposerError(null)
									: undefined
					}
					queuedCount={startup.snapshot.queue.length}
					/* The folder is data, not an element: the composer's row decides
					 *  whether its icon fits or it waits in More (issue #325). Its
					 *  sheet shows the full path, and the choices while they apply. */
					folder={
						cloudTargetIsCloud || startFolder === null
							? null
							: {
									...homeFolderControl(startFolder, folders),
									editable: selectionEditable,
									onPress: () => setPicker("folder"),
									testID: CONTROL.homeFolderChip,
								}
					}
					bottomInset={insets.bottom}
					modelChip={chips.model}
					effortChip={cloudTargetIsCloud ? null : chips.effort}
					onOpenRunSettings={modelSwitch.openPicker}
					runSettingsCustom={runSettings.custom}
					/* A live model switch awaiting its verdict: the run-settings control
					 * becomes a spinner and reports busy (design D1). */
					runSettingsPending={modelSwitch.modelPending}
					identityRow={
						cloudTargetIsCloud
							? null
							: adopted
								? liveTeamPicker.row
								: target.moreRow
									? {
											value: identity.label,
											accessibilityLabel: t("mobile.home.identity.pill_label", {
												target: identity.label,
											}),
											disabled: !connected,
											onPress: () => setPicker("identity"),
										}
									: null
					}
					/* No `skills` here on purpose: `$skill` autocomplete asks
					 *  `GET /api/skills?session_id=`, and a new chat has no session id yet
					 *  (discovery is per conversation directory). The session composer
					 *  has it; extending it to the home needs the relay to answer for a
					 *  folder, which it does not today. */
					fieldRef={fieldRef}
				/>
			</DrawerSwipeClaim>
		</ReadableColumn>
	);

	const headerCompact = titledHeader && compactChrome;
	const headerStacked =
		titledHeader &&
		!headerCompact &&
		headerStacks(effectiveScale, viewport.width);
	/* `SessionHealthControl` reads only `projection.degraded` for its sheet copy
	 *  (`healthDetailKey`); a memoised `HealthInput` built from the primitive flag
	 *  keeps its prop reference stable without shipping `projection` to Home. */
	const headerHealthProjection = useMemo<HealthInput | null>(
		() =>
			activeHeaderFacts === null
				? null
				: { degraded: activeHeaderFacts.degraded },
		[activeHeaderFacts],
	);
	/* Resolved during render (Home already re-renders on `language`), so the
	 *  subtitle never caches a previous locale's words. */
	const headerStatusLine =
		activeHeaderFacts === null || activeHeaderFacts.health === null
			? undefined
			: headerSubtitle({
					health: activeHeaderFacts.health,
					/* `running` is `StartupTranscript`'s `onStreaming(runtime.streaming)`.
					 *  In `useSessionRuntime` `streaming` IS `!hydrated && turnRunning` —
					 *  the exact `runtime.streaming` (`[id].tsx:2354`) the resumed header
					 *  passes as `working` — so reusing Home's existing channel matches
					 *  the resumed header and adds no second streaming report channel. */
					working: running,
					waiting: activeHeaderFacts.waiting,
				});

	return (
		<>
			<Screen
				testID={newSession ? SCREEN.newSession : SCREEN.home}
				scroll={false}
				/* Pre-name and split keep Home's own `px-2 gap-1` chip row unchanged;
				 *  once named, omitting `headerDensity` gives the session screen's
				 *  `px-4 gap-2` row (and compact `min-h-12` short-landscape row) so a
				 *  named Home header and a resumed session header share geometry. */
				headerDensity={titledHeader ? undefined : "home"}
				title={
					titledHeader && activeHeaderFacts !== null
						? activeHeaderFacts.title
						: undefined
				}
				compact={titledHeader && headerCompact}
				stackedActionsBeside={titledHeader}
				/* The cap comes off only when the split is real — the list pane then
				 *  owns its own width and the measure belongs to the composer column
				 *  (the old list screen's rule, kept: a cap on the whole screen squeezed
				 *  a tablet into a phone layout stretched). */
				capColumn={!split}
				headerLeading={split ? undefined : <WorkspaceDrawerButton />}
				titleNode={
					titledHeader && activeHeaderFacts !== null ? (
						<SessionHealthControl
							health={activeHeaderFacts.health}
							projection={headerHealthProjection}
							title={activeHeaderFacts.title}
							compact={headerCompact}
							stacked={headerStacked}
							subtitle={headerStatusLine}
							sheetOpen={headerHealthSheetOpen}
							onSheetOpenChange={setHeaderHealthSheetOpen}
							controlRef={headerHealthControlRef}
						/>
					) : undefined
				}
				headerAction={
					<View
						className={
							titledHeader
								? /* Titled: shrink-wrap the bell so it never competes with the
									 *  title's `min-w-0 flex-1` for header width. */
									"flex-row items-center"
								: /* `ms-2` (`HEADER_SELECTOR_LEAD_PT`): clear leading room
									 *  between the ☰ and the selector (TestFlight 578). */ cx(
										"min-w-0 flex-1 flex-row items-center gap-1",
										!split && "ms-2",
										/* With no chip to fill the row (split, D12) the bell keeps
										 *  its trailing edge instead of sliding to the leading one. */
										split && "justify-end",
									)
						}
					>
						{/* ONE SWITCHER PER SCREEN (visual audit D12). In the split
						 *  layout the conversations pane is always on screen and its
						 *  footer already carries the computer switcher, so this chip
						 *  was the same control a second time, stretched across both
						 *  panes. The unnamed phone keeps it; once the adopted session
						 *  is named the header shows the conversation instead and
						 *  computer switching stays in the ☰ drawer's DrawerComputerRow. */}
						{titledHeader || split ? null : (
							<HeaderComputerChip
								testID={CONTROL.computersButton}
								/* THE BRAND MARK rides INSIDE the chip as its leading glyph
								 *  (operator, build 453: "add the local operator logo to the
								 *  left of the local operator title"; UX U2 / design D3): as a
								 *  sibling it was a dead 20 pt strip 4 pt from both the ☰ and
								 *  the chip. It is DECORATION, so it yields first and on the
								 *  bell's own gate: below 360 pt or at large text the chip
								 *  needs every point to keep its floor and its name (D-H1, D24). */
								brandMark={viewport.width >= 360 && effectiveScale < 1.5}
							/>
						)}
						{/* THE COUNT BELONGS TO THE BELL, and it is INSIDE the control.
						 *  As a sibling chip it measured 25.3 × 22 pt, 8 pt from the
						 *  button's box — an inert fifth control the reader tries to tap
						 *  (design review round 2 D10). An absolutely-positioned badge
						 *  fixed the distance but OVERLAPPED the pressable's own box by
						 *  94 pt² (audit U-08 on S4/idle), so the count is a trailing
						 *  accessory INSIDE one pressable: a single 44 pt target, no
						 *  overlap, and the number reads as part of the bell. */}
						{inboxEnabled && viewport.width >= 360 && effectiveScale < 1.5 ? (
							<Pressable
								accessibilityRole={ROLE.button}
								accessibilityLabel={
									inboxCount === null || inboxCount === 0
										? "Notifications"
										: t("mobile.chrome.destination.bell_count", {
												count: inboxCount,
											})
								}
								onPress={() => router.push("/notifications")}
								testID={CONTROL.homeNotifications}
								style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
								className="items-center justify-center"
							>
								<BellIcon waiting={inboxCount !== null && inboxCount > 0} />
							</Pressable>
						) : null}
					</View>
				}
			>
				{split ? (
					<SplitView
						testID={CONTROL.sessionsSplit}
						list={pane}
						detail={composerColumn}
						emptyDetail={null}
					/>
				) : (
					composerColumn
				)}
			</Screen>
			<CloudSpeedSheet
				visible={cloudSpeedOpen}
				onClose={() => setCloudSpeedOpen(false)}
				value={cloudTarget.computeMode}
				onSelect={(mode) => cloudTarget.selectCloudForDraft(mode)}
				capacity={cloudCapacity}
			/>
			<CloudWorkspaceSheet
				visible={cloudWorkspaceOpen}
				onClose={() => setCloudWorkspaceOpen(false)}
				repoUrl={cloudRepoUrl === "" ? null : cloudRepoUrl}
				onSelect={({ repoUrl }) => setCloudRepoUrl(repoUrl ?? "")}
			/>

			{/* The folder sheet and the run-settings sheet (issue #325: the folder,
			 *  then the model and effort together — the relay's two kinds of run
			 *  parameter). Each opens on what will actually be sent — the folder the
			 *  start names, the model and effort THE READER chose (`null` when they
			 *  chose none, so nothing is marked as theirs on their behalf). */}
			<FolderPicker
				visible={picker === "folder"}
				onClose={() => setPicker(null)}
				folders={folders}
				current={startFolder}
				failure={
					directoriesError === null
						? null
						: isAuthFailure(directoriesError)
							? foldersReadSignInRequired()
							: foldersReadFailed()
				}
				onRetry={retryDirectories}
				retrying={directoriesSettled !== directoriesAttempt}
				editable={selectionEditable}
				onPick={(cwd) => commit({ cwd })}
			/>
			<RunSettingsPicker
				visible={modelSwitch.pickerOpen}
				onClose={modelSwitch.closePicker}
				editable={selectionEditable || adopted}
				error={modelSwitch.error}
				effortEditable={selectionEditable}
				language={language}
				summary={runSettingsSummary(
					chips.model,
					cloudTargetIsCloud ? null : (chips.effort ?? null),
				)}
				model={{
					models: runModels,
					rows: runSettings.rows,
					pendingSelector: cloudTargetIsCloud
						? null
						: (modelSwitch.optimisticModel?.selector ?? null),
					chosen:
						!adopted &&
						(cloudTargetIsCloud ? verifiedCloudPick : chosenModel) !== null,
					pickDefaultAsModel: adopted,
					loading: runModelsRead === "loading",
					failure: runModelsRead === "failed" ? modelsReadFailed() : null,
					onRetry: cloudTargetIsCloud
						? () => retryCloudModels((n) => n + 1)
						: retryModels,
					retrying: cloudTargetIsCloud
						? cloudModelsRead === "loading"
						: modelsSettled !== modelsAttempt,
					onPick: (model) => {
						if (cloudTargetIsCloud) {
							setCloudPick(model);
							return;
						}
						if (adopted) {
							if (model !== null) modelSwitch.pick(model);
							return;
						}
						commit({
							model,
							/* A new model keeps the reader's effort only while its ladder
							 *  still offers it; otherwise the start names none and the
							 *  computer applies its configured level, clamped (spec item 5). */
							effort: effortAfterModelChange(
								chosenEffort,
								effortOffer({
									supported: effortSupported,
									chosenModel: model,
									models,
									catalogueDefault,
								}),
							),
						});
					},
				}}
				effort={
					cloudTargetIsCloud
						? null
						: runSettings.effort && {
								...runSettings.effort,
								onPick: (effort) => commit({ effort }),
							}
				}
			/>
			{liveTeamPicker.sheet}
			<IdentityPicker
				visible={!adopted && picker === "identity"}
				onClose={() => setPicker(null)}
				supported={target.offered}
				roster={target.roster}
				loading={target.loading}
				failure={target.failure}
				onRetry={target.retry}
				retrying={target.retrying}
				recents={target.recents}
				chosen={chosenTarget}
				editable={selectionEditable}
				/* Back to the door that opened it (U5): the pill's focus is restored
				 *  by the platform, but the More door's row unmounts with its sheet,
				 *  so focus fell to the page — the More button takes it, else the
				 *  pill. Only acts when nothing else holds focus (`Sheet`). */
				returnFocusTestID={[CONTROL.composerContext, CONTROL.homeIdentityPill]}
				onPick={(next) => {
					commit({ target: next });
					/* The sheet closes and the changed pill is not focused, so say what
					 *  changed (D-S22). */
					AccessibilityInfo.announceForAccessibility(
						t("mobile.home.identity.announce_picked", {
							name: next?.label ?? t("mobile.home.identity.default_agent"),
						}),
					);
				}}
			/>

			<Sheet
				visible={queueOpen}
				onClose={() => setQueueOpen(false)}
				title={t("mobile.home.queue.sheet_title")}
				testID={CONTROL.startupQueueSheet}
			>
				<View className="gap-4 py-2">
					{startup.snapshot.queue.map((message, index) => (
						<View key={message.command_id} className="gap-1">
							<Text className="text-meta text-ink-muted">
								Queued message {index + 1}
							</Text>
							<Text selectable className="text-body text-ink">
								{message.text}
							</Text>
							{message.images?.length ? (
								<Text className="text-body-sm text-ink-muted">
									{message.images.length} image attachments retained
								</Text>
							) : null}
						</View>
					))}
					{/* UX U1: a queue that cannot drain must not be a dead end. These are
					    the reader's own bytes — they can go back to the editor, or go
					    away on an explicit word, and neither happens behind their back. */}
					<View className="gap-2">
						<Button
							label={t("mobile.home.queue.restore")}
							variant="quiet"
							testID={CONTROL.startupQueueRestore}
							onPress={() => {
								void startup.restoreQueueToDraft().then((done) => {
									if (done) setQueueOpen(false);
								});
							}}
						/>
						<Button
							label={t("mobile.home.queue.discard")}
							variant="quiet"
							testID={CONTROL.startupQueueDiscard}
							onPress={() => {
								void startup.discardQueue().then((done) => {
									if (done) setQueueOpen(false);
								});
							}}
						/>
					</View>
				</View>
			</Sheet>

			<HomeStateMarkers draft={draft} offline={offline || !connected} />
		</>
	);
}
