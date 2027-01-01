/**
 * Accessibility identifiers, roles, and states — as constants, in one place.
 *
 * Two reasons this is a module rather than literals in each component.
 *
 * First, the identifiers ARE the E2E selectors (docs/adr/0003-e2e-and-audit-harness.md
 * § "Accessibility and large text"): Maestro pilots the app through the platform's
 * accessibility tree, so a control without an identifier cannot be tested at all.
 * Keeping them in one file makes a missing one visible in review, and makes a
 * rename a compile error rather than a silently-failing test.
 *
 * Second, a duplicated literal is a rename waiting to break: `"sessions-screen"`
 * spelled in two files is one file away from a suite that quietly tests nothing.
 *
 * Naming: `<area>-<thing>`, kebab-case, stable forever — these names are
 * referenced by test flows, not by the UI copy. Renaming one is a contract change
 * that the flow check (`a11y.e2e.test.ts`) turns into a failing test.
 */

/** The values React Native accepts for `accessibilityRole`. */
export const ROLE = {
	/* Accessibility roles this slice renders. `button` is in the ARIA set and
	 *  is what a Pressable that acts as one must announce. */
	button: "button",
	link: "link",
	header: "header",
	text: "text",
	image: "image",
	imagebutton: "imagebutton",
	alert: "alert",
	/* A polite live region. Spelled through the `role` prop, not `accessibilityRole`:
	 *  React Native's `AccessibilityRole` union has no `status` (its ARIA-shaped `Role`
	 *  type does), and react-native-web passes an unmapped role straight through to
	 *  the DOM. The composer's dictation states are announced from one, never only
	 *  shown (design §2.5 / round 1 D3). */
	status: "status",
	tab: "tab",
	tablist: "tablist",
	radiogroup: "radiogroup",
	/* A control with a size or a value the reader steps through (ARIA's
	 *  `adjustable`, RN's own role): the resizable sheet's grab bar is the one
	 *  this slice renders, and VoiceOver/TalkBack read its value and actions. */
	adjustable: "adjustable",
	radio: "radio",
	switch: "switch",
	checkbox: "checkbox",
	/* ARIA's modal surface. Spelled through the `role` prop (RN's
	 *  `AccessibilityRole` union has no `dialog`), the same reason `status` is:
	 *  a sheet must have an accessible name, and only a dialog role gives it one. */
	dialog: "dialog",
	progressbar: "progressbar",
	summary: "summary",
	none: "none",
} as const;

export type A11yRole = (typeof ROLE)[keyof typeof ROLE];

/**
 * Identify a screen root. Every screen carries one so a flow can assert it
 * arrived rather than inferring it from copy that the next design pass may
 * rewrite.
 */
export const SCREEN = {
	// Offline workspace. These never identify a relay route or a real account.
	sampleHome: "sample-home",
	sampleInbox: "sample-inbox",
	samplePast: "sample-past",
	sampleBridge: "sample-bridge",
	sampleProject: "sample-project",
	sampleLibrary: "sample-library",
	sampleDocument: "sample-document",
	sampleSchedules: "sample-schedules",
	sampleSettings: "sample-settings",
	sampleSession: "sample-session",
	sampleAgent: "sample-agent",
	sampleChat: "sample-chat",

	/** Team Bridge is hub-owned: these selectors remain stable without a relay connection. */
	teamBridgeList: "team-bridge-list",
	/* The public community client (RFC v2.4; dark behind EXPO_PUBLIC_COMMUNITY). */
	communityDirectory: "community-directory",
	communityHome: "community-home",
	communityConversation: "community-conversation",
	communityBrowse: "community-browse",
	communityRequests: "community-requests",
	teamBridgeThread: "team-bridge-thread",
	/** One message's reply thread (root + replies), not a conversation. */
	teamBridgeReplyThread: "team-bridge-reply-thread",
	/** Nested Team Bridge Crossing approvals screen (`/team-bridge/approvals`). */
	teamBridgeApprovals: "team-bridge-approvals",

	welcome: "welcome-screen",
	signIn: "sign-in-screen",
	computers: "computers-screen",
	sessions: "sessions-screen",
	session: "session-screen",
	/** `/` is the composer home (the ADR 0006 § 6 default destination). The
	 *  sessions list keeps `sessions` — it still renders as the conversations
	 *  panel's route/root, so the harness's S4 relabel does not orphan it. */
	home: "home-screen",
	subagent: "subagent-screen",
	/** The full-screen video player (`/session/[id]/video`), pushed from a
	 *  generation row's video frame. Its own root so a capture can tell the
	 *  player drew rather than the transcript behind it. */
	video: "video-screen",
	past: "past-sessions-screen",
	/** The projects list (S16) and its pushed detail. Two roots, because the detail
	 *  is a route of its own — the app pushes it — rather than a panel inside the
	 *  list, and a capture must be able to tell which of the two drew. */
	projects: "projects-screen",
	projectDetail: "project-detail-screen",
	/** The Schedules screen (S17): the machine-wide armed index — every
	 *  conversation carrying wakes and monitors, read from the derived indexes
	 *  with no runtime running. One root: the two families are sections of one
	 *  screen, and a capture must be able to tell it drew. */
	schedules: "schedules-screen",
	/** The Library: the catalogue list and its pushed detail. Two roots because
	 *  the detail is a route of its own; a capture must tell which one drew. */
	library: "library-screen",
	libraryDetail: "library-detail-screen",
	/** The notifications inbox and its pushed item detail. Two roots because the
	 *  detail is a route of its own; a capture must be able to tell which drew. */
	notifications: "notifications-screen",
	notificationDetail: "notification-detail-screen",
	newSession: "new-session-screen",
	settings: "settings-screen",
	/** Settings → Appearance → Theme: the mode, the caption, the two grids. */
	themePicker: "theme-picker-screen",
	notFound: "not-found-screen",
	ownTunnel: "own-tunnel-screen",
} as const;

/**
 * The empty state each screen renders while its real content does not exist yet.
 * One per screen and named after it, so a flow asserting "this screen is honestly
 * empty" cannot be satisfied by another screen's empty state.
 */
export const EMPTY = {
	sessions: "sessions-empty",
	session: "session-empty",
	subagent: "subagent-empty",
	past: "past-empty",
	/** The projects list with nothing in it. Its own id, so "this screen is
	 *  honestly empty" cannot be satisfied by another screen's empty state. */
	projects: "projects-empty",
	/** The schedules screen with NOTHING ARMED: both families read OK and are
	 *  empty. Rendered only under that conjunction (`schedulesEmpty`), so an
	 *  unreadable store can never produce it — the defect this surface exists
	 *  to avoid. */
	schedules: "schedules-empty",
	/** The catalogue with nothing in it (as opposed to no MATCHES, which is the
	 *  search-empty surface below). */
	library: "library-empty",
	librarySearch: "library-search-empty",
	/** The inbox with NOTHING in it — the relay answered, the pile is empty and
	 *  nothing is pinned ("All caught up"). Rendered only under those
	 *  conditions, so a failed read can never produce it. */
	notifications: "notifications-empty",
	/** The same empty ANSWER read on the All filter, which says "Nothing here
	 *  yet" rather than "All caught up": claiming the store is clear while it
	 *  holds read history would be a different lie. Two sentences, two ids, so a
	 *  capture can name which one it drew (`empty` marks the unread one — no cell
	 *  captures the All variant yet, and this id is how one would). */
	notificationsAll: "notifications-empty-all",
	/** The not-found route's blank. */
	notFound: "not-found-empty",
	/** Team Bridge Crossing Approvals with zero pending items across all three queues. */
	teamBridgeApprovals: "team-bridge-approvals-empty",
} as const;

/**
 * Interactive controls: one identifier per control a flow has to reach, named
 * `<screen-or-surface>-<what it does>`.
 *
 * There is deliberately NO generic entry (`button`, `input`, `list-row`). The
 * interactive primitives (`Button`, `IconButton`, `Input`, `Textarea`, `Chip`,
 * `ListRow`, `Segmented`, `Banner`) and an empty state's action take `testID` as a
 * REQUIRED prop, so a screen with two buttons cannot fall back to two identical
 * `"button"` identifiers — Maestro's `id:` matching would then pick one
 * arbitrarily, and the failure reads as a flaky flow rather than a naming mistake.
 * A control gets its name here in the same change that renders it; a control whose
 * identity is data (a row, a per-computer status) uses the `<role>-<id>` shape and
 * is declared as a family in `IDENTIFIER_FAMILIES` below.
 *
 * ONE vocabulary is shared by the app and the flows. The names the Maestro flows
 * in `e2e/maestro/**` press are declared here under their own comment, and
 * `a11y.e2e.test.ts` walks `app/**`, `src/ui/**` and `src/features/**` to check
 * both directions: every declared identifier is rendered by something, and no
 * identifier is typed as a literal where a constant exists.
 */
export const CONTROL = {
	// Offline workspace. These never identify a relay route or a real account.
	welcomeSample: "welcome-sample",
	sampleAddMilestone: "sample-add-milestone",
	sampleAssetChat: "sample-asset-chat",
	sampleAssetDescription: "sample-asset-description",
	sampleAssetEdit: "sample-asset-edit",
	sampleAssetName: "sample-asset-name",
	sampleAssetSave: "sample-asset-save",
	sampleBack: "sample-back",
	sampleDefaults: "sample-defaults",
	sampleExit: "sample-exit",
	sampleFind: "sample-find",
	sampleFindInput: "sample-find-input",
	sampleLibrarySearch: "sample-library-search",
	sampleMilestoneName: "sample-milestone-name",
	sampleMilestoneSave: "sample-milestone-save",
	sampleNew: "sample-new",
	sampleOpenBridge: "sample-open-bridge",
	sampleOpenInbox: "sample-open-inbox",
	sampleOpenLibrary: "sample-open-library",
	sampleOpenPast: "sample-open-past",
	sampleOpenProject: "sample-open-project",
	sampleOpenSchedules: "sample-open-schedules",
	sampleOpenSettings: "sample-open-settings",
	samplePin: "sample-pin",
	sampleProfileMessage: "sample-profile-message",
	sampleReset: "sample-reset",
	sampleResume: "sample-resume",
	sampleRoomNotifications: "sample-room-notifications",
	sampleScheduleChat: "sample-schedule-chat",
	sampleScheduleToggle: "sample-schedule-toggle",
	sampleSearch: "sample-search",
	sampleSettingsReset: "sample-settings-reset",
	sampleShowEnded: "sample-show-ended",
	sampleViewOptions: "sample-view-options",

	/** The remote-conversation admission gate's Back and Try again (PR #271). */
	remoteSessionBack: "remote-session-back",
	remoteSessionRetry: "remote-session-retry",
	/** Explicit paging remains reachable without native-only scroll gestures. */
	transcriptLoadEarlier: "transcript-load-earlier",
	/** Continue filling a disconnected gap the automatic fill did not close,
	 *  from the quiet row at the newest edge. Never jumps or clears pages. */
	transcriptGapLoadNewest: "transcript-gap-load-newest",
	/** The same action, on the row that sits at the hole itself (PR #207 U2). */
	transcriptGapLoad: "transcript-gap-load",
	/** Re-read the newest page after a failed refresh, at the newest edge. */
	transcriptRetryLatest: "transcript-retry-latest",
	/** The floating "Jump to latest" chip over the transcript: offered only to a
	 *  reader who left the end while new output arrived below them. */
	transcriptJumpToLatest: "transcript-jump-to-latest",
	/** Team Bridge is hub-owned: these selectors remain stable without a relay connection. */
	teamBridgeAttach: "team-bridge-attach",
	teamBridgeApprovalsBanner: "team-bridge-approvals-banner",
	teamBridgeApprovalsRetry: "team-bridge-approvals-retry",
	teamBridgeInactiveConsole: "team-bridge-inactive-console",
	teamBridgeVaultConsole: "team-bridge-vault-console",
	teamBridgeBack: "team-bridge-back",
	teamBridgeGateApprovals: "team-bridge-gate-approvals",
	teamBridgeReplyThreadRetry: "team-bridge-reply-thread-retry",
	/** Continues a reply thread past one load's page cap. */
	teamBridgeReplyThreadMore: "team-bridge-reply-thread-more",
	reportDraft: "safety-report-draft",
	reportDetails: "safety-report-details",
	reportCopy: "safety-report-copy",
	reportBlank: "safety-report-blank",
	reportBack: "safety-report-back",
	reportRetry: "safety-report-retry",
	reportPerson: "safety-report-person",
	blockPerson: "safety-block-person",
	blockConfirm: "safety-block-confirm",
	blockManage: "safety-block-manage",
	blockBack: "safety-block-back",
	blockLookupRetry: "safety-block-lookup-retry",
	/** A Bridge thread's leading workspace-drawer button (Team Bridge mode). */
	teamBridgeMenu: "team-bridge-menu",
	teamBridgeConversationsRetry: "team-bridge-conversations-retry",
	teamBridgeGateRetry: "team-bridge-gate-retry",
	communityNoPlanJoin: "community-no-plan-join",
	communitySwitcherBrowse: "community-switcher-browse",
	communityLoadRetry: "community-load-retry",
	communityJoinOpen: "community-join-open",
	communityJoinAgree: "community-join-agree",
	communityJoinSubmit: "community-join-submit",
	communityReaccept: "community-reaccept",
	communityBrowseOpen: "community-browse-open",
	communityRequestsOpen: "community-requests-open",
	communitySearch: "community-search",
	communityBrowseMode: "community-browse-mode",
	communityBrowseChannels: "community-browse-channels",
	communityBrowsePeople: "community-browse-people",
	communityRequestsMode: "community-requests-mode",
	communityRequestsDm: "community-requests-dm",
	communityRequestsApprovals: "community-requests-approvals",
	communityLoadOlder: "community-load-older",
	communityComposerInput: "community-composer-input",
	communitySend: "community-send",
	communityAttach: "community-attach",
	communityImagesNoteDismiss: "community-images-note-dismiss",
	communityHomeSwitcher: "community-home-switcher",
	communityReportConsent: "community-report-consent",
	communityChannelJoin: "community-channel-join",
	communityAttemptCancel: "community-attempt-cancel",
	communityAttemptRetry: "community-attempt-retry",
	communityAttemptDismiss: "community-attempt-dismiss",
	communityProfileMessage: "community-profile-message",
	communityProfileBlock: "community-profile-block",
	communityProfileReport: "community-profile-report",
	communityReportNote: "community-report-note",
	communityReportSubmit: "community-report-submit",
	teamBridgeJoin: "team-bridge-join",
	teamBridgeJumpNewest: "team-bridge-jump-newest",
	teamBridgeLoadOlder: "team-bridge-load-older",
	teamBridgeMessageInput: "team-bridge-message-input",
	teamBridgeMessagesRetry: "team-bridge-messages-retry",
	teamBridgeMetadataRetry: "team-bridge-metadata-retry",
	/** The workspace drawer Bridge pane's "Open Team Bridge" control, shown
	 *  while the hub is not open (checking, signed out, unavailable). */
	teamBridgeDrawerOpen: "team-bridge-drawer-open",
	teamBridgeNavigation: "team-bridge-navigation",
	teamBridgeNoticeDismiss: "team-bridge-notice-dismiss",
	teamBridgeNoticeRead: "team-bridge-notice-read",
	teamBridgeNoticeTurnOff: "team-bridge-notice-turn-off",
	teamBridgeNotifications: "team-bridge-notifications",
	teamBridgeOlderRetry: "team-bridge-older-retry",
	teamBridgeOrgSwitcher: "team-bridge-org-switcher",
	teamBridgeProfileMessage: "team-bridge-profile-message",
	teamBridgePeopleRetry: "team-bridge-people-retry",
	teamBridgeSend: "team-bridge-send",
	teamBridgeSignIn: "team-bridge-sign-in",
	teamBridgeThreadAccessRetry: "team-bridge-thread-access-retry",
	teamBridgeUpgrade: "team-bridge-upgrade",

	// Welcome: the shell route that renders an action.
	notFoundHome: "not-found-home",

	// The back affordance each pushed screen puts in its header. Named per screen
	// because two screens are on the navigation stack at once during a transition.
	sessionBack: "session-back",
	subagentBack: "subagent-back",
	/** The subagent screen's "Try again" when its first transcript read was
	 *  dropped and there is nothing to draw (`useSubagentTranscript` `failed`). */
	subagentRetry: "subagent-detail-retry",
	/* --- the subagent's OWN composer (`docs/SUBAGENT_COMPOSER.md` §6): the same
	 * component as the session's, under its own names, because in the tablet
	 * split both composers are on one screen and a flow must say which Send it
	 * means. `subagentSplitToggle` is the tablet-only control that opens the
	 * child beside the conversation (and closes that pane). --- */
	subagentComposerSend: "subagent-composer-send",
	subagentComposerStop: "subagent-composer-stop",
	subagentSplitToggle: "subagent-split-toggle",
	videoBack: "video-back",

	// Settings: the theme override, the one setting that needs no connection.

	// Overlays. Only one sheet, one dialog and one toast can be up at a time (the
	// z ladder allows no more), so their parts are unambiguous without a
	// discriminator; the surface itself is named by whichever screen opens it.
	sheetClose: "sheet-close",
	/** The resizable sheet's two-size control: a drag target AND a tap toggle. */
	sheetGrabBar: "sheet-grab-bar",
	sheetScrim: "sheet-scrim",
	dialogConfirm: "dialog-confirm",
	dialogCancel: "dialog-cancel",
	dialogScrim: "dialog-scrim",
	toast: "toast",

	/* --- added by the wave-2 screen slice (D1): the auth, tunnel and list
	 * controls it renders. Additive — main's names above are untouched, because the
	 * Maestro flows in `e2e/maestro/**` reference the ones below. --- */
	signInStart: "sign-in-start",

	// The identifiers `e2e/maestro/flows/**` presses. They are the contract with
	// the native flow set: a rename here without a rename there is a flow that
	// silently stops reaching its control.
	welcomeConnect: "welcome-connect",
	welcomeCustomUrl: "welcome-custom-url",
	welcomePrivacyPolicy: "welcome-privacy-policy",
	/** The two paths on the computer screen: Radient (recommended) and the
	 *  reader's own tunnel. Distinct identifiers because a flow that walks the
	 *  self-hosted path must not be able to pass by pressing the Radient one. */
	radientPath: "tunnel-path-radient",
	ownTunnelPath: "tunnel-path-own",
	ownTunnelPathAction: "tunnel-path-own-action",
	ownTunnelTest: "own-tunnel-test",
	settingsTunnelEdit: "settings-tunnel-edit",
	settingsTunnelTest: "settings-tunnel-test",
	settingsTunnelRemove: "settings-tunnel-remove",
	customUrlField: "custom-url-field",
	customPasswordField: "custom-password-field",
	customConnect: "custom-connect",
	/** Retry on the own-tunnel screen's inline refusal: Save and connect again with
	 *  the draft the reader typed, which the refusal deliberately leaves in place. */
	ownTunnelConnectRetry: "own-tunnel-connect-retry",
	/** Continue past the "connected, but not saved" notice to home. */
	ownTunnelUnsavedContinue: "own-tunnel-unsaved-continue",
	customInsecureOptIn: "custom-insecure-opt-in",
	/** The home header's computer chip (`● Mac mini ▾`), opening the switcher
	 *  sheet. The panel's one switcher is its footer row, `sidebarComputers`:
	 *  separate controls, separate ids. */
	computersButton: "computers-button",
	settingsButton: "settings-button",
	/** Set on the chosen computer row, so "which one is active" is asserted as a
	 *  state rather than inferred from a colour. */
	computerSelectedMarker: "computer-selected-marker",
	/** Set on the row being connected while its session is minted: the list stays
	 *  and the tapped row carries the pending state (PR #121, D1). */
	computerConnectingMarker: "computer-connecting-marker",

	settingsPrivacyPolicy: "settings-privacy-policy",
	settingsSignOut: "settings-sign-out",
	settingsThemeDark: "settings-theme-dark",
	settingsThemeLight: "settings-theme-light",
	settingsThemeSystem: "settings-theme-system",
	settingsTextScale100: "settings-text-scale-100",
	settingsTextScale150: "settings-text-scale-150",
	settingsTextScale200: "settings-text-scale-200",
	settingsTextScaleSystem: "settings-text-scale-system",
	settingsDeleteAccount: "settings-delete-account",

	/* --- the controls this slice's screens render, named one at a time: two
	 * controls on one screen must not share an identifier (Maestro's `id:` matching
	 * would pick arbitrarily), and `e2e/maestro/**` addresses the flow vocabulary
	 * declared above. --- */
	computersRetryAction: "computers-retry-action",
	settingsThemeGroup: "settings-theme-group",
	/** The Appearance row that opens the Theme picker; its value names the
	 *  active theme. */
	settingsThemeRow: "settings-theme-row",
	backgroundApply: "background-apply",
	backgroundTarget: "background-target",
	backgroundNew: "background-new",
	backgroundActive: "background-active",
	backgroundLess: "background-less",
	backgroundMore: "background-more",
	backgroundBoth: "background-both",
	backgroundTile: "background-tile",
	backgroundSchema: "background-schema",
	backgroundPick: "background-pick",
	backgroundReset: "background-reset",
	settingsChatBackgrounds: "settings-chat-backgrounds",
	themePickerBack: "theme-picker-back",
	/** The picker's own mode control. Distinct from `settingsTheme*`, which the
	 *  Settings screen keeps: both screens are mounted during the push, and an
	 *  id is declared once. */
	themePickerModeGroup: "theme-picker-mode-group",
	themePickerModeSystem: "theme-picker-mode-system",
	themePickerModeLight: "theme-picker-mode-light",
	themePickerModeDark: "theme-picker-mode-dark",
	themePickerSearch: "theme-picker-search",
	/** The pair caption under the mode control ("System uses … and …"). */
	themePickerCaption: "theme-picker-caption",
	/** The ✓ on the selected card. Not unique — one per side — so a flow
	 *  asserts it inside a card rather than by itself. */
	themePickerCheck: "theme-picker-check",
	computersBanner: "computers-banner",
	sessionsClearSearchAction: "sessions-clear-search-action",
	sessionsConnectAction: "sessions-connect-action",
	sessionsNewAction: "sessions-new-action",
	pastSearchClear: "past-search-clear",
	splitPaneStart: "split-pane-start",
	splitPaneEnd: "split-pane-end",
	splitBody: "split-body",
	/* --- the list, past-list and new-session controls the flows address. --- */
	newSessionCwd: "new-session-cwd",
	sessionsSplit: "sessions-split",
	sessionsNoRoute: "sessions-no-route",
	workspaceDrawerAgents: "workspace-drawer-agents",
	workspaceDrawerTeamBridge: "workspace-drawer-team-bridge",

	computersUseThisComputer: "computers-use-this-computer",
	computersStartAgain: "computers-start-again",
	computersBack: "computers-back",
	computersRefresh: "computers-refresh",
	/** The computer switcher's entry points in this slice (M2a): the Computers
	 *  header's Switch and Settings' "Switch computer". The Home chip and the
	 *  drawer row (M2b) will open the same sheet under their own names. */
	computersSwitch: "computers-switch",
	settingsSwitchComputer: "settings-switch-computer",
	/** The sheet's own footer action, routing to the own-address and set-up flows. */
	switcherAddComputer: "switcher-add-computer",
	ownTunnelBack: "own-tunnel-back",
	testWorkspace: "test-workspace",
	testCompanionPassword: "test-companion-password",
	testBridgePassword: "test-bridge-password",
	testWorkspaceConnect: "test-workspace-connect",
	testWorkspaceExit: "test-workspace-exit",
	testWorkspaceNew: "test-workspace-new",
	testWorkspaceQuestions: "test-workspace-questions",
	testWorkspaceRetry: "test-workspace-retry",
	setupCreateTunnel: "setup-create-tunnel",
	setupTunnelId: "setup-tunnel-id",
	signInTryAgain: "sign-in-try-again",
	signInDiagnostics: "sign-in-diagnostics-toggle",
	signInUseAddress: "sign-in-use-address",
	signInTryAnyway: "sign-in-try-anyway",
	signInBack: "sign-in-back",
	/** The provisional conversation's own controls. They live on the home and
	 *  `/new` (one shared editor), so they are named once here rather than typed
	 *  as literals at three call sites — the a11y contract rejects literals so a
	 *  capture cell cannot invent an id the contract never declared. */
	startupRetry: "startup-retry",
	startupViewQueue: "startup-view-queue",
	startupQueueSheet: "startup-queue-sheet",
	startupQueueRestore: "startup-queue-restore",
	startupQueueDiscard: "startup-queue-discard",
	startupOpenConversation: "startup-open-conversation",
	pastBack: "past-back",
	pastSearchField: "past-search-field",
	pastSearch: "past-search",
	pastRetry: "past-retry",
	pastBackToSessions: "past-back-to-sessions",
	sessionsDegradedBanner: "sessions-degraded-banner",
	sessionOpenCurrent: "session-open-current",
	sessionOpenPrevious: "session-open-previous",
	/* --- conversation tags (LOH-11 S3). The row's tag line and the header's are
	 *  separate families because a session screen and the pane can be mounted at
	 *  once (the drawer over the home); the action opens the sheet, whose one
	 *  mutation control is `Remove all`. */
	sessionTagsAction: "session-tags-action",
	sessionTagsRemoveAll: "session-tags-remove-all",
	sessionTagsRemoveAllDialog: "session-tags-remove-all-dialog",
	sessionTagsRetry: "session-tags-retry",
	/* --- the move/offload sheet (the sessions-and-delegation half, S15's mesh
	 *  states). `confirm` and `copy` are the two verbs of ONE destination
	 *  choice; `wait` is the same-id claim the busy/unconfirmed states offer;
	 *  `check` is the read that resolves every unconfirmed outcome. */
	sessionMoveOpen: "session-move-open",
	sessionMoveConfirm: "session-move-confirm",
	sessionMoveCopy: "session-move-copy",
	sessionMoveWait: "session-move-wait",
	sessionMoveCheck: "session-move-check",
	/* --- the queued-ask surfaces (E2, design §4/§5.0). The sheet's controls are
	 *  named one at a time like every other surface's.
	 *
	 *  No `asksOpen` yet: its only renderer was the old list screen this branch
	 *  deleted, and the panel's outstanding-ask indicator is the ask lane's to
	 *  wire (`spec-home-sidebar.md` §10 — "`SURFACE.sidebar` is where an
	 *  outstanding-ask count belongs (E2) … Not this PR"). Dropped rather than
	 *  kept as a rendererless selector, because the enumerating check in
	 *  `a11y.e2e.test.ts` refuses an identifier no route or primitive paints;
	 *  E2 re-declares it WITH its renderer when the indicator lands. --- */
	askRespond: "ask-respond",
	askDecline: "ask-decline",
	askDismiss: "ask-dismiss",
	/** Back out of the reasons a waiting ask's dismissal asks for. */
	askDismissCancel: "ask-dismiss-cancel",
	/** The `⋯` beside Send: opens Decline, Dismiss… and Skip (PR 2c). */
	askMore: "ask-more",
	/** "Skip" in that menu: sends no answer to the question being edited. */
	askMenuSkip: "ask-menu-skip",
	/** "Copy my answer" on a card whose draft was not sent. */
	askCopyAnswer: "ask-copy-answer",
	/** The eye beside a secret answer: show or hide what was typed. */
	askSecretToggle: "ask-secret-toggle",
	/** Re-run the asks sheet's failed read. */
	asksReadRetry: "asks-read-retry",
	askOpenConversation: "ask-open-conversation",
	/** The queue stepper's two arrows and its Step | List toggle (ask revamp). */
	askStepPrev: "ask-step-prev",
	askStepNext: "ask-step-next",
	askViewStep: "ask-view-step",
	askViewList: "ask-view-list",
	/** The track of that two-way toggle. */
	askViewToggle: "ask-view-toggle",
	/** "Show" on the strip that says new questions arrived under the open sheet. */
	askNewShow: "ask-new-show",
	/** "Pair this phone" button in the post-send uncounted outcome footer. */
	askProofPair: "ask-proof-pair",
	settingsTunnelCancel: "settings-tunnel-cancel",
	settingsBack: "settings-back",
	settingsUseComputer: "settings-use-computer",
	/** The signed-out account card: the whole card starts Radient sign-in. */
	settingsAccountSignIn: "settings-account-sign-in",
	/** The confirm before that sign-in ends a working direct route (R1 m1). */
	settingsAccountSignInConfirm: "settings-account-sign-in-confirm",
	/** The account card's name line (signed-in account or "Not signed in"). */
	settingsAccountTitle: "settings-account-title",
	/** Diagnostics › Reason: the raw degraded/health reason code. */
	settingsDiagnosticsReason: "settings-diagnostics-reason",
	settingsRefresh: "settings-refresh",
	settingsAddComputer: "settings-add-computer",
	settingsTextScaleGroup: "settings-text-scale-group",
	settingsNotificationsEnable: "settings-notifications-enable",
	/** Settings › Notifications preference switches (the master switch and the
	 *  three types; `notification-preferences.ts`). */
	settingsNotificationsMaster: "settings-notifications-master",
	settingsNotificationsCompletions: "settings-notifications-completions",
	settingsNotificationsErrors: "settings-notifications-errors",
	settingsNotificationsTeamBridge: "settings-notifications-team-bridge",
	/** The first-run notification primer (`permission-primer-sheet.tsx`): the
	 *  sheet, its "Turn on notifications" primary and its "Not now". */
	notificationPrimer: "notification-primer",
	notificationPrimerEnable: "notification-primer-enable",
	notificationPrimerNotNow: "notification-primer-not-now",
	/** The "Notifications are off" row atop the drawer's session list
	 *  (`notifications-off-row.tsx`): the row, its "Turn on" (opens the OS
	 *  settings) and its dismiss. */
	notificationsOffRow: "notifications-off-row",
	notificationsOffTurnOn: "notifications-off-turn-on",
	notificationsOffDismiss: "notifications-off-dismiss",
	/** Settings → Notifications' "Show conversation name and preview". */
	settingsNotificationsPreviews: "settings-notifications-previews",
	settingsNotificationsAskHaptic: "settings-notifications-ask-haptic",
	/** Settings → Notifications, denied: "Turn on notifications" opens this
	 *  app's page in the OS settings (PR #264 UX R1 U6). */
	settingsNotificationsOpenSettings: "settings-notifications-open-settings",
	/** Android only: opens the system page of the Team Bridge channel the
	 *  reader switched off there (ADR 0010 S4). */
	settingsNotificationsBridgeChannelSettings:
		"settings-notifications-bridge-channel-settings",
	settingsAccountRoutingGroup: "settings-account-routing-group",
	settingsAccountRoutingSave: "settings-account-routing-save",
	settingsAccountRoutingRetry: "settings-account-routing-retry",
	/** Radient Guard (RFC v0.9): the controls the member acts on. Ids are shared by
	 *  the Settings section and the inbox row because they are the same act on
	 *  the same host request. */
	guardReview: "guard-review",
	guardConsentDontShare: "guard-consent-dont-share",
	guardConsentLater: "guard-consent-later",
	guardConsentShare: "guard-consent-share",
	guardStop: "guard-stop",
	guardStopConfirm: "guard-stop-confirm",
	guardStopKeep: "guard-stop-keep",
	guardShareAgain: "guard-share-again",
	guardRetry: "guard-retry",
	guardNonTeamCta: "guard-non-team-cta",
	/** Voice Lock mobile phone-mic calibration controls (Settings → Voice Lock). */
	voiceLockAddMic: "voice-lock-add-mic",
	voiceLockRetry: "voice-lock-retry",
	voiceLockStartRecording: "voice-lock-start-recording",
	voiceLockStopAndSave: "voice-lock-stop-and-save",
	voiceLockCancel: "voice-lock-cancel",
	/** Diagnostics: copies the section as redacted plain text for a helper. */
	settingsCopyDiagnostics: "settings-copy-diagnostics",
	refusalSignIn: "refusal-sign-in",
	refusalDetailsToggle: "connection-details-toggle",
	refusalRetry: "refusal-retry",
	refusalAnotherAddress: "refusal-another-address",
	/** "Using a terminal?" — the ONE place a refusal shows a command. */
	refusalTerminalToggle: "refusal-terminal-toggle",
	/** The plain-copy actions (`RefusalCopy.actions`), one id each. */
	refusalHowTo: "refusal-how-to",
	refusalOpenBilling: "refusal-open-billing",
	refusalAddCredit: "refusal-add-credit",
	refusalRefreshList: "refusal-refresh-list",
	refusalActionRetry: "refusal-action-retry",
	/** "Confirm it's you" on a two-step confirmation refusal. */
	refusalConfirmIdentity: "refusal-confirm-identity",
	/** The two-step confirmation sheet's controls (`step-up-sheet.tsx`). */
	stepUpCode: "step-up-code",
	stepUpSubmit: "step-up-submit",
	stepUpToggleMethod: "step-up-toggle-method",
	/** The "How to turn it on" help sheet. */
	refusalHowToSheet: "refusal-how-to-sheet",
	/** Set-up screen: "Using a terminal?", which reveals the create/attach
	 *  commands that used to be the screen's first instruction. */
	setupTerminalToggle: "setup-terminal-toggle",
	/** "Check again" on the empty-account set-up path (PR #261 U2). */
	setupCheckAgain: "setup-check-again",
	/* --- the controls this slice's screens render, named one by one. A screen with
	 * two controls cannot share an identifier: Maestro's `id:` matching would pick one
	 * arbitrarily and the failure would read as a flaky flow. --- */

	/* --- the session view (stream D2), adopted into the shared vocabulary.
	 *
	 * Named and declared here so one file owns the contract: these are the names the
	 * session view's screens, composer, cards and panels render, and the names its
	 * Maestro flows select. Without them in the one vocabulary the two halves of the
	 * check in `a11y.e2e.test.ts` have nothing to agree about. --- */
	composerSend: "composer-send",
	composerStop: "composer-stop",
	composerAttach: "composer-attach",
	/** The camera-access notice's Open Settings action, inside the attach sheet:
	 *  the only way back after a refusal the OS will not re-ask. */
	attachCameraSettings: "attach-camera-settings",
	composerMic: "composer-mic",
	/** The recording bar's own cancel: DISCARDS the take and sends no request,
	 *  unlike the mic, which stops and transcribes. Two outcomes, two controls. */
	composerDictationCancel: "composer-dictation-cancel",
	composerDictationFinish: "composer-dictation-finish",
	composerDictationSendNow: "composer-dictation-send-now",
	composerDictationPause: "composer-dictation-pause",
	composerDictationResume: "composer-dictation-resume",
	composerLongTranscriptToggle: "composer-long-transcript-toggle",
	composerPasteImage: "composer-paste-image",
	composerResume: "composer-resume",
	composerResumeDismiss: "composer-resume-dismiss",
	composerInput: "composer-input",
	/** The scroll-made pill's tap target over its one-line field: a tap opens the
	 *  card with the field focused. Exists only while the pill stands. */
	composerPillField: "composer-pill-field",
	composerContext: "composer-context",
	liveTeamSearch: "live-team-search",
	liveTeamCheckAgain: "live-team-check-again",
	liveTeamRetryChange: "live-team-retry-change",
	liveTeamRetryCatalogue: "live-team-retry-catalogue",
	composerOpenQueue: "composer-open-queue",
	/** More's Model and Folder rows: present only while that control's icon is
	 *  not on the card's row (a short zone, or short landscape; issue #325). */
	composerContextModel: "composer-context-model",
	composerContextFolder: "composer-context-folder",
	/** More's Questions row: the door to the asks sheet that survives a queue
	 *  of only timed-out asks, which paints no ask bar (build 753). */
	composerContextQuestions: "composer-context-questions",
	composerContextSheet: "composer-context-sheet",
	/** The composer shell's painted edge, which is a CHILD of the shell rather than its
	 *  `borderWidth` (docs/design/components.md § 12). Not a control and never a hit
	 *  target, so no flow presses it: the id exists because the edge is a claim about a
	 *  frame, and a claim the renderer alone can name is one a flow can assert. */
	composerShellRing: "composer-shell-ring",
	composerDismissKeyboard: "composer-dismiss-keyboard",
	composerCompactDismiss: "composer-compact-dismiss",
	composerRetry: "composer-retry",
	/** Keep existing automation selectors stable when clearing only draft/presentation. */
	composerContextClear: "composer-context-clear",
	composerClearUndo: "composer-clear-undo",
	composerDismissError: "composer-dismiss-error",
	/** Hides the photo-limit line only. */
	composerDismissAttachNotice: "composer-dismiss-attach-notice",
	/** The run-settings (model and effort) icon control. The id the model chip
	 *  had, so a flow that pressed the model lever still finds it (issue #325). */
	composerModelChip: "composer-model-chip",
	/** The session view's folder icon control (read-only folder sheet). */
	composerFolder: "composer-folder",
	pendingApprove: "pending-approve",
	pendingPair: "pending-pair",
	pendingDeny: "pending-deny",
	settingsPairDevice: "settings-pair-device",
	pairStart: "operator-pair-start",
	pairRetry: "operator-pair-retry",
	pairCancel: "operator-pair-cancel",
	pairContinue: "operator-pair-continue",
	pairCancelEarlier: "operator-pair-cancel-earlier",
	pairCheckStatus: "operator-pair-check-status",
	pairBack: "operator-pair-back",
	pairDone: "operator-pair-done",
	pendingRemember: "pending-remember",
	pendingAskSubmit: "pending-ask-submit",
	todosDisclosure: "todos-disclosure",
	/** Short landscape only: closes the open panel once its own header has scrolled out
	 *  of the secondary region, so the reader is never left inside a panel with no way
	 *  back to the transcript. */
	sessionPanelClose: "session-panel-close",
	subagentsDisclosure: "subagents-disclosure",
	/** The session header's subagents lever, which OPENS the roster panel.
	 *  Deliberately not `subagentsDisclosure`: that one is the panel's own header
	 *  toggle and collapses what this one opened, so the two are different
	 *  controls on different surfaces and a flow reaching for one must not be able
	 *  to land on the other. */
	sessionSubagents: "session-subagents-chip",
	/** The compact status row: the one control that opens working/tasks/agents. */
	sessionStatusTray: "session-status-tray",
	/** Portrait dock: tasks, agents and queue share one status-sheet target. */
	sessionActivityCounts: "session-activity-counts",
	/** The ⋮ sheet's Tags row: the session's tags left the header (record §2.3,
	 *  D-S1) and are one row of the always-present overflow menu. */
	sessionMenuTags: "session-menu-tags",
	/* ABSENT in short landscape (`compactChromeFor`): the status strip moves into the
	 * secondary region and drops this chip, because the roster header carries the same
	 * lever. A flow reaching the roster there taps `subagentsDisclosure` — no flow
	 * references this id today (06-subagent-drilldown.yaml is still a SCENARIO stub). */
	connectionRetry: "connection-retry",
	connectionSignIn: "connection-sign-in",
	connectionConsole: "connection-console",
	codeBlockCopy: "code-block-copy",
	/* A drawn diagram: the figure opens the full-screen viewer; the header's own
	 * control copies the source (the `codeBlockCopy` gesture, moved off the
	 * picture so a tap on it can mean "look closer"). */
	diagramOpen: "diagram-open",
	diagramCopy: "diagram-copy",
	diagramViewerClose: "diagram-viewer-close",
	transcriptImageGalleryClose: "transcript-image-gallery-close",
	transcriptImageGalleryPrevious: "transcript-image-gallery-previous",
	transcriptImageGalleryNext: "transcript-image-gallery-next",
	/* --- the in-conversation find. One header lever, the sheet's own field, and
	 *  the navigate bar's three controls. `findEdit` is the bar's count segment,
	 *  which reopens the sheet with the query intact — deliberately NOT folded
	 *  into `sheetClose`: the sheet's close and the bar's edit both exist at
	 *  different times and do different things (close leaves find mode and keeps
	 *  the bar when a hit is active; edit goes back to the results). Two controls,
	 *  two names, so a flow cannot pass by pressing the wrong one. --- */
	sessionFind: "session-find",
	/** The bound agent's picture in the session header (agent-profile-picture
	 *  contract). A button: it answers with the "change it on the desktop" hint. */
	sessionAgentAvatar: "session-agent-avatar",
	/* --- the session header's status dot (#3008 port). The title block is ONE
	 *  control that opens the explanation sheet; Resume lives in that sheet and
	 *  in the header's overflow menu. The dot itself is decorative (`aria-hidden`)
	 *  — the control's accessible name carries the state word, so colour is never
	 *  the only signal. --- */
	sessionHealth: "session-health",
	/** The state line under the session title (dot + word) when not live. A
	 *  frame can assert the word is VISIBLE, not just in the accessible name
	 *  (UX round 1 U1 / design D3). */
	sessionHealthWord: "session-health-word",
	sessionHealthSheet: "session-health-sheet",
	sessionHealthResume: "session-health-resume",
	sessionMenu: "session-menu",
	/* The session HEADER's own overflow sheet — deliberately NOT the pane's
	 *  long-press menu (`SURFACE.sessionMenuSheet`, a different surface on a
	 *  different screen). Named for its owner so the two can never be confused
	 *  in a flow or a frame. */
	sessionHeaderMenuSheet: "session-header-menu-sheet",
	sessionMenuResume: "session-menu-resume",
	/** Inline session-mention details sheet actions: copy the full session id
	 *  and navigate to the mentioned conversation. */
	sessionMentionCopyId: "session-mention-copy-id",
	sessionMentionOpen: "session-mention-open",
	findField: "find-field",
	findEdit: "find-edit",
	findPrev: "find-prev",
	findNext: "find-next",
	findClose: "find-close",

	/* --- the turn-supplement block's controls (memo §2.8/D10, lane N): the
	 *  action pair, the two disclosures and the callout rows' preview lever.
	 *  On a phone there is no hover, so the pair is drawn together and each
	 *  control is a ≥ 44 pt target; none of these exists while the block has
	 *  no such thing to offer ("absent handler = absent control"). --- */
	/** `Adjust…` — opens the steer form on a preparing block. */
	supplementAdjust: "supplement-adjust",
	/** `Cancel` — `supplement_cancel` for the running job. */
	supplementCancel: "supplement-cancel",
	/** `Retry` — `supplement_restart` under the cancelled/failed/frame lines. */
	supplementRetry: "supplement-retry",
	/** The steer form's send, once `Adjust…` opened it and text is present. */
	supplementSteerSend: "supplement-steer-send",
	/** The steer form's field. */
	supplementAdjustField: "supplement-adjust-field",
	/** The `N more files` disclosure. */
	supplementMoreFiles: "supplement-more-files",
	/** The `Show all N graphics` disclosure (the aggregate frame budget). */
	supplementShowAll: "supplement-show-all",
	/** A callout row's preview lever (`Preview` for text/image; the row is a
	 *  text line for every other class). */
	supplementFileOpen: "supplement-file-open",
	/** A written video's play tile (highlights deliverables). */
	supplementVideoOpen: "supplement-video-open",
	/** One sound cell's play/pause control. */
	supplementSoundToggle: "supplement-sound-toggle",

	/* --- the composer home and the conversations panel (the Part 2 slice).
	 *
	 * Named here in the same change that renders them. Two deliberate pairs of
	 * near-neighbours, each split for the same reason — two controls can be on
	 * screen at once (the panel is an overlay over the home), and a shared id
	 * makes Maestro's `id:` matching pick arbitrarily:
	 *  - `computersButton` is the HOME header's switcher (the landing's, where a
	 *    flow meets it first); `sidebarComputers` is the panel's own row.
	 *  - `sidebarClose` is the panel's visible close. The scrim and Android back
	 *    close the panel too but carry no id: neither is a control a flow should
	 *    press by name while the panel's own close is present. --- */

	/** The home header's sidebar affordance: opens the conversations panel. */
	homeSidebar: "home-sidebar",
	/** The home's offline action "Connect a computer", in the suggestions' slot. */
	/** The home's folders-read failure and its remedy (review M2): the sentence
	 *  `/new` uses for the same failure, with the retry the home lacked. An auth
	 *  failure owes a different remedy than a retry (`relay-unauthorized` retries
	 *  `never`), so the sign-in handoff is its own control rather than a second
	 *  meaning for the retry's id (review R4). */
	homeFoldersBanner: "home-folders-banner",
	homeFoldersRetry: "home-folders-retry",
	homeFoldersSignIn: "home-folders-sign-in",
	/** Retry on the transient connection notice (PR #261 Q3). */
	transientRetry: "transient-retry",
	/** The home's model-list failure and its own retry: a read that failed used to be
	 *  swallowed into an empty catalogue, which read as "connected, no model". */
	homeModelsBanner: "home-models-banner",
	homeModelsRetry: "home-models-retry",
	/** The stored-session picker can recover its catalogue without waking a host. */
	sessionModelsRetry: "session-models-retry",
	/** The model picker's "back to what the computer would have used" row, shown
	 *  while the computer names no default model (reviews R5, #174 D1). With a named
	 *  default, that model's own row is the way back. */
	homeDefaultModel: "home-default-model",
	/** The effort picker's "this computer's level" row, offered when the model
	 *  that will run has no known default rung (UX U2). */
	homeDefaultEffort: "home-default-effort",
	/** The home's three pickers (folder, model, effort), each its own sheet in place
	 *  of the one overloaded options sheet — and the controls inside them: the
	 *  failed-read retries, the model search, and the folder picker's secondary
	 *  "Other path" field and its commit. */
	homeFolderPicker: "home-folder-picker",
	/** The folder sheet's header: the FULL path the conversation runs (or will
	 *  start) in, whole and selectable — the composer's folder control is an icon
	 *  and names only the folder's own name (issue #325). */
	homeFolderCurrent: "home-folder-current",
	homeFolderPickerRetry: "home-folder-picker-retry",
	homeFolderOther: "home-folder-other",
	homeFolderUsePath: "home-folder-use-path",
	homeModelPicker: "home-model-picker",
	homeModelPickerRetry: "home-model-picker-retry",
	homeModelSearch: "home-model-search",
	homeEffortPicker: "home-effort-picker",
	/** The "Start this chat with" sheet (agent or team) and its parts. */
	homeIdentityPicker: "home-identity-picker",
	homeIdentityPill: "home-identity-pill",
	homeIdentitySearch: "home-identity-search",
	homeIdentityDefault: "home-identity-default",
	homeIdentityRetry: "home-identity-retry",
	/** The composer More sheet's "Agent or team" row (home only). */
	composerContextIdentity: "composer-context-identity",
	/** The home composer's folder icon control (issue #325) — the id the
	 *  strip's folder chip had, so a flow that pressed it still finds it. */
	homeFolderChip: "home-folder-chip",
	sidebarNewChat: "sidebar-new-chat",
	sidebarSearch: "sidebar-search",
	sidebarSearchField: "sidebar-search-field",
	/** The `×` inside the search pill; present only while the field has text. */
	sidebarSearchClear: "sidebar-search-clear",
	sidebarClose: "sidebar-close",
	/** The drawer's quiet "View options" icon (TestFlight 906) and the compact
	 *  sheet's controls. The Settings section's twins are `settingsSidebar*`:
	 *  a docked drawer and Settings can share a screen, and an id is declared once. */
	sidebarViewOptions: "sidebar-view-options",
	sidebarViewOrder: "sidebar-view-order",
	sidebarViewOrderActiveFirst: "sidebar-view-order-active-first",
	sidebarViewOrderRecent: "sidebar-view-order-recent",
	sidebarViewGroup: "sidebar-view-group",
	sidebarViewGroupSection: "sidebar-view-group-section",
	sidebarViewGroupFlat: "sidebar-view-group-flat",
	sidebarViewGroupTag: "sidebar-view-group-tag",
	sidebarViewShowEnded: "sidebar-view-show-ended",
	sidebarViewShowTags: "sidebar-view-show-tags",
	sidebarViewMore: "sidebar-view-more",
	settingsSidebarOrder: "settings-sidebar-order",
	settingsSidebarOrderActiveFirst: "settings-sidebar-order-active-first",
	settingsSidebarOrderRecent: "settings-sidebar-order-recent",
	settingsSidebarGroup: "settings-sidebar-group",
	settingsSidebarGroupSection: "settings-sidebar-group-section",
	settingsSidebarGroupFlat: "settings-sidebar-group-flat",
	settingsSidebarGroupTag: "settings-sidebar-group-tag",
	settingsSidebarBasis: "settings-sidebar-basis",
	settingsSidebarBasisActive: "settings-sidebar-basis-active",
	settingsSidebarBasisCreated: "settings-sidebar-basis-created",
	settingsSidebarShowEnded: "settings-sidebar-show-ended",
	settingsSidebarShowTags: "settings-sidebar-show-tags",
	sidebarPast: "sidebar-past",
	/** At >= 200 % text the destinations strip collapses to ONE "More" row that
	 *  opens a sheet with the same destinations (record §3) — labels are never
	 *  dropped silently. */
	sidebarMore: "sidebar-more",
	sidebarDestinationsSheet: "sidebar-destinations-sheet",
	/** The drawer footer's workspace row: the computer in use, opening the
	 *  switcher sheet (M2b; ux-flows F5). Same id as the route button it replaced,
	 *  so a flow addressing "the footer's computer control" still finds it. */
	sidebarComputers: "sidebar-computers",
	/** The footer's third route (S16's entry point): `docs/ux/flows.md` draws the
	 *  projects surface as a peer of `past` off the conversations panel, so it
	 *  lives in the same footer rather than behind a settings row. */
	sidebarProjects: "sidebar-projects",
	/** The footer's next route (S17's entry point): the machine-wide armed
	 *  index. The desktop sidebar carries Schedules as a top-level destination
	 *  beside Projects, and the pane footer is this app's phone-sized rendering
	 *  of that sidebar — the same place a reader looks for `past`, `projects`
	 *  and `computers` already. */
	sidebarSchedules: "sidebar-schedules",
	/** The Schedules screen's own controls (S17): back, and the retry on a
	 *  failed read (the desktop's own "Try again", kept because a roll of the
	 *  dice is the one remedy a read failure has). */
	schedulesBack: "schedules-back",
	/* --- the notifications inbox (the relay inbox slice). The entry point the
	 *  home header draws (`homeNotifications`) is separate from the panel's own
	 *  footer row (`sidebarNotifications`) for the same reason the computer
	 *  switcher's two are: two controls, two ids, so a flow can press one and
	 *  prove which it reached. */
	homeNotifications: "home-notifications",
	sidebarNotifications: "sidebar-notifications",
	sidebarNotificationsCount: "sidebar-notifications-count",
	inboxBack: "notifications-back",
	inboxList: "notifications-list",
	inboxLoadMore: "notifications-load-more",
	inboxLoadMoreRetry: "notifications-load-more-retry",
	inboxRetry: "notifications-retry",
	inboxFilterUnread: "notifications-filter-unread",
	inboxFilterAll: "notifications-filter-all",
	inboxMarkAll: "notifications-mark-all",
	inboxSelect: "notifications-select",
	inboxSelectionDone: "notifications-selection-done",
	inboxMarkRead: "notifications-mark-read",
	inboxMarkUnread: "notifications-mark-unread",
	inboxDismiss: "notifications-dismiss",
	inboxDetailBack: "notification-back",
	inboxDetailRetry: "notification-detail-retry",
	inboxDetailOpen: "notification-open-conversation",
	/** "Dismiss all n from <conversation>" — the detail's From card door, its
	 *  confirmation and the receipt's Undo. */
	inboxDismissAll: "notification-dismiss-all",
	inboxDismissAllDialog: "notification-dismiss-all-dialog",
	inboxDismissAllUndo: "notification-dismiss-all-undo",
	/** The item detail's ask card reuses the session screen's answer surface, so
	 *  this id names the SECTION that holds it rather than a second answer form. */
	inboxDetailAsks: "notification-detail-asks",
	schedulesRetry: "schedules-retry",
	/* --- the Library (the catalogue slice). The footer entry is `sidebarLibrary`;
	 *  the list's search/filter/sort controls and the detail's metadata and chat
	 *  controls are named here once, and rendered once. */
	sidebarLibrary: "sidebar-library",
	libraryBack: "library-back",
	librarySearchField: "library-search-field",
	libraryFilters: "library-filters",
	librarySort: "library-sort",
	libraryMore: "library-more",
	libraryRetry: "library-retry",
	libraryLoadMore: "library-load-more",
	libraryClearFilters: "library-clear-filters",
	libraryDetailBack: "library-detail-back",
	libraryDetailRetry: "library-detail-retry",
	libraryEdit: "library-edit",
	libraryOpenChat: "library-open-chat",
	libraryFavorite: "library-favorite",
	libraryLock: "library-lock",
	libraryEditSave: "library-edit-save",
	libraryNewTag: "library-new-tag",
	libraryCloseEditor: "library-close-editor",
	libraryDiscardDialog: "library-discard-dialog",
	libraryComposeSend: "library-compose-send",
	libraryComposeDiscard: "library-compose-discard",
	libraryComposeRestore: "library-compose-restore",
	libraryComposeField: "library-compose-field",
	libraryAudioPlay: "library-audio-play",
	libraryEditName: "library-edit-name",
	libraryEditDescription: "library-edit-description",
	libraryNewTagAdd: "library-new-tag-add",
	libraryFilterTagAny: "library-filter-tag-any",
	libraryFiltersDone: "library-filters-done",
	librarySortDone: "library-sort-done",
	libraryMoreDone: "library-more-done",
	/** The projects list's own controls (S16). The list and the pushed detail have
	 *  a retry and a back; the listing's one write is the create route's entry
	 *  point, and the detail's are named below. */
	projectsBack: "projects-back",
	projectsRetry: "projects-retry",
	projectDetailBack: "project-detail-back",
	projectDetailRetry: "project-detail-retry",
	/* --- the lifecycle writes (S16, the write slice). Named one at a time: two
	 *  controls on one screen must not share an identifier (`e2e/maestro/**`
	 *  addresses this vocabulary), and the per-ROW controls are families below
	 *  because their identity is data. --- */
	/**
	 * The listing's one write: the create SHEET's entry point in the header.
	 *
	 *  A sheet rather than a pushed route, and the reason is the harness's: a
	 *  state is reachable only by URL, so a form on the listing's own route is a
	 *  state a capture can render, while `/projects/new` would be a screen whose
	 *  cells never reach the relay at all (the readiness rule BLOCKS a
	 *  relay-declared cell the app never asked the relay for anything on). The
	 *  read path's "screen, not sheet" decision was about the list and one
	 *  project's detail — two routes a reader moves between. A form is not a
	 *  destination.
	 */
	projectsNew: "projects-new",
	projectCreateName: "project-create-name",
	projectCreateDescription: "project-create-description",
	/** The tags field. A text field rather than a chip editor: the store's tag
	 *  grammar is what refuses a value, and a second parser here would drift from
	 *  it a release later. */
	projectCreateTags: "project-create-tags",
	/** The create action. It carries the in-flight state (`loading`), which is this
	 *  app's whole answer to "what happens between the tap and the answer" — see
	 *  `features/projects/project-create.tsx` for why there is no optimistic row. */
	projectCreateSubmit: "project-create-submit",
	/** The detail's delete control. It opens a `Dialog` and sends NOTHING: the
	 *  deletion is not undoable, so the first tap can only ask. */
	projectDelete: "project-delete",
	projectDeleteDialog: "project-delete-dialog",
	/** The detail's add-milestone control, opening the editor sheet on an empty
	 *  name. Tapping a milestone ROW opens the same sheet on that milestone. */
	projectAddMilestone: "project-add-milestone",
	projectMilestoneName: "project-milestone-name",
	projectMilestoneDate: "project-milestone-date",
	projectMilestoneSubmit: "project-milestone-submit",
	/** Removal, inside the editor sheet, behind its own confirm: the milestone is
	 *  gone for good, and it is not a neighbour of Save (a mis-tap in that row
	 *  destroyed a milestone in the web client before its design round moved it). */
	projectMilestoneRemove: "project-milestone-remove",
	projectMilestoneRemoveDialog: "project-milestone-remove-dialog",
	placesDirections: "places-directions",
	placesViewOnMaps: "places-view-on-maps",
	placesTerms: "places-terms",
	placesProviderLink: "places-provider-link",
	placesCancelPending: "places-cancel-pending",
	placesRefreshStub: "places-refresh-stub",
	locationBannerOpenSettings: "location-banner-open-settings",
	locationBannerPair: "location-banner-pair",
	locationBannerCancel: "location-banner-cancel",
	locationBannerRetry: "location-banner-retry",
	placesLazyExpand: "places-lazy-expand",
	locationSettingsRevoke: "location-settings-revoke",
	locationSettingsNetworkApprox: "location-settings-network-approx",
	locationSettingsPrecisionCoarse: "location-settings-precision-coarse",
	locationSettingsPrecisionBalanced: "location-settings-precision-balanced",
	locationSettingsPrecisionPrecise: "location-settings-precision-precise",
	locationSettingsOsSettings: "location-settings-os-settings",
	locationSettingsBlockRequests: "location-settings-block-requests",
	locationSettingsAllowRequests: "location-settings-allow-requests",
	locationSettingsRetry: "location-settings-retry",
	locationSettingsPrecisionGroup: "location-settings-precision-group",
	/* Radient Cloud P8 controls (Home chips/refusal, banners, settings, switcher,
	 * workspace picker, session remedies). All referenced by their renderers. */
	cloudOnboardingDismissX: "cloud-onboarding-dismiss-x",
	cloudOnboardingConnect: "cloud-onboarding-connect",
	cloudOnboardingDismiss: "cloud-onboarding-dismiss",
	cloudFallbackUseNow: "cloud-fallback-use-now",
	cloudFallbackAskUseNow: "cloud-fallback-ask-use-now",
	cloudFallbackWaitLocal: "cloud-fallback-wait-local",
	cloudFallbackSwitchBack: "cloud-fallback-switch-back",
	cloudFallbackKeepUseNow: "cloud-fallback-keep-use-now",
	cloudHomeRemedyAction: "cloud-home-remedy-action",
	cloudHomeRefusalCheckAgain: "cloud-home-refusal-check-again",
	cloudHomeSwitchFast: "cloud-home-switch-fast",
	cloudHomeWorkspaceChip: "cloud-home-workspace-chip",
	cloudHomeSpeedChip: "cloud-home-speed-chip",
	cloudWorkspaceEmpty: "cloud-workspace-empty",
	cloudWorkspaceClone: "cloud-workspace-clone",
	cloudWorkspaceSave: "cloud-workspace-save",
	cloudWorkspaceRepoInput: "cloud-workspace-repo-input",
	cloudSessionWakeRetry: "cloud-session-wake-retry",
	cloudSessionAddCredits: "cloud-session-add-credits",
	cloudSessionSwitchFast: "cloud-session-switch-fast",
	cloudSessionSpotSwitchedDismiss: "cloud-session-spot-switched-dismiss",
	cloudSessionCheckAgain: "cloud-session-check-again",
	cloudRequests: "cloud-requests",
	cloudRefresh: "cloud-refresh",
	cloudDetail: "cloud-detail",
	cloudSkip: "cloud-skip",
	cloudMoot: "cloud-moot",
	cloudAnsweredInChat: "cloud-answered-in-chat",
	cloudCancel: "cloud-cancel",
	cloudSubmit: "cloud-submit",
	cloudDeny: "cloud-deny",
	cloudDecline: "cloud-decline",
	cloudDismiss: "cloud-dismiss",
	switcherCloudRow: "switcher-cloud-row",
	settingsCloudComputeGroup: "settings-cloud-compute-group",
	settingsCloudCheap: "settings-cloud-cheap",
	settingsCloudFast: "settings-cloud-fast",
	settingsCloudIdleGroup: "settings-cloud-idle-group",
	settingsCloudUnreachableGroup: "settings-cloud-unreachable-group",
	settingsCloudPolicyAuto: "settings-cloud-policy-auto",
	settingsCloudPolicyAsk: "settings-cloud-policy-ask",
	settingsCloudPolicyWait: "settings-cloud-policy-wait",
	settingsCloudSpotFallback: "settings-cloud-spot-fallback",
	settingsCloudConnectComputer: "settings-cloud-connect-computer",
	rowMenuCancel: "row-menu-cancel",
	cloudMenuRenameInput: "cloud-menu-rename-input",
} as const;

/**
 * Surfaces a flow asserts rather than presses.
 *
 * A `CONTROL` is something a reader acts on; a `SURFACE` is something a flow must
 * see EXIST — the transcript region, the composer's receipt, the one banner that
 * says which connection state the app is in. Keeping them apart is what stops the
 * vocabulary from filling with names nobody can press, and it lets the flows assert
 * a state ("the certificate was rejected") without inventing a control for it.
 */
export const SURFACE = {
	backgroundEditor: "background-editor",
	// Offline workspace. These never identify a relay route or a real account.
	sampleAgentResult: "sample-agent-result",
	sampleStream: "sample-stream",
	sampleTranscript: "sample-transcript",
	sampleTasks: "sample-tasks",
	sampleAgents: "sample-agents",
	sampleComposer: "sample-composer",
	sampleResetConfirm: "sample-reset-confirm",
	sampleMessages: "sample-messages",
	sampleBridgeComposer: "sample-bridge-composer",
	sampleNotifySheet: "sample-notify-sheet",
	sampleProfile: "sample-profile",
	sampleCaughtUp: "sample-caught-up",
	sampleViewSheet: "sample-view-sheet",
	sampleMilestoneEditor: "sample-milestone-editor",
	sampleDocumentBody: "sample-document-body",
	sampleAssetEditor: "sample-asset-editor",
	sampleModels: "sample-models",
	sampleEfforts: "sample-efforts",

	/** Radient Guard: the consent card's sheet, the stop-sharing confirm, the
	 *  non-Team card, a write's result line and the inbox's pinned row. */
	guardConsentSheet: "guard-consent-sheet",
	guardRevokeSheet: "guard-revoke-sheet",
	guardNonTeamCard: "guard-non-team-card",
	guardOutcome: "guard-outcome",
	guardInboxRow: "guard-inbox-row",
	guardUnsupported: "guard-unsupported",
	/** Voice Lock mobile calibration surfaces: profile summary, confirmation,
	 *  calibration sheet, spoken phrase card, live meter, and inline error. */
	voiceLockProfile: "voice-lock-profile",
	voiceLockSuccess: "voice-lock-success",
	voiceLockSheet: "voice-lock-sheet",
	voiceLockPhrase: "voice-lock-phrase",
	voiceLockMeter: "voice-lock-meter",
	voiceLockSheetError: "voice-lock-sheet-error",
	/** The remote-conversation admission gate, shown before readers mount (PR #271). */
	remoteSessionUnavailable: "remote-session-unavailable",
	/** The remote transcript's "previews not available here" footer (PR #271). */
	remoteRetainedOnlyNotice: "remote-retained-only-notice",
	/** The drawer's compact View options sheet (TestFlight 906). */
	sidebarViewSheet: "sidebar-view-sheet",
	/** Team Bridge is hub-owned: these selectors remain stable without a relay connection. */
	teamBridgeAttachSheet: "team-bridge-attach-sheet",
	/** The long-press message-actions sheet (Reply in thread, Copy, Select). */
	teamBridgeMessageActionsSheet: "team-bridge-message-actions-sheet",
	blockSheet: "safety-block-sheet",
	reportSheet: "safety-report-sheet",
	/** The two-step confirmation sheet for a tunnel mint (`step-up-sheet.tsx`). */
	stepUpSheet: "step-up-sheet",
	reportForm: "safety-report-form",
	/** The selected tint a row holds while its actions sheet is open. */
	teamBridgeMessageActionsTint: "team-bridge-message-actions-tint",
	/** The quick-reaction row at the top of the message-actions sheet. */
	teamBridgeQuickReactions: "team-bridge-quick-reactions",
	/** The row of reaction pills under a message, and its trailing "+". */
	teamBridgeReactionPills: "team-bridge-reaction-pills",
	teamBridgeReactionWrap: "team-bridge-reaction-wrap",
	teamBridgeReactionsExpand: "team-bridge-reactions-expand",
	teamBridgeReactionDetails: "team-bridge-reaction-details",
	teamBridgeVaultItems: "team-bridge-vault-items",
	teamBridgeVaultSheet: "team-bridge-vault-sheet",
	teamBridgeReactionAdd: "team-bridge-reaction-add",
	/** The "Reaction couldn't be saved" line under a refused toggle. */
	teamBridgeReactionError: "team-bridge-reaction-error",
	/** The hidden field that raises the system emoji keyboard (`+`). */
	teamBridgeEmojiCapture: "team-bridge-emoji-capture",
	teamBridgeReplyThreadList: "team-bridge-reply-thread-list",
	teamBridgeReplyThreadLoading: "team-bridge-reply-thread-loading",
	teamBridgeReplyThreadError: "team-bridge-reply-thread-error",
	teamBridgeReplyComposer: "team-bridge-reply-composer",
	teamBridgeImageViewer: "team-bridge-image-viewer",
	/** The full-screen diagram viewer (pan and, on iOS, pinch-zoom). */
	diagramViewer: "diagram-viewer",
	transcriptImageGallery: "transcript-image-gallery",
	teamBridgeChannelPreview: "team-bridge-channel-preview",
	teamBridgeComposer: "team-bridge-composer",
	/** The @-mention suggestion strip docked above the composer field. */
	teamBridgeMentionStrip: "team-bridge-mention-strip",
	/** The "won't be notified" line under the field after a non-member pick. */
	teamBridgeMentionNotice: "team-bridge-mention-notice",
	/** The composer's rounded shell, so its resting geometry is assertable. */
	teamBridgeComposerShell: "team-bridge-composer-shell",
	/** The shell's layout-free edge ring (clear at rest, focused edge), so
	 *  its rest and focus colours are assertable apart from the shell box. */
	teamBridgeComposerRing: "team-bridge-composer-ring",
	teamBridgeConversationsLoading: "team-bridge-conversations-loading",
	/** Calm "Catching up…" status after a 429 outlived its Retry-After. */
	teamBridgeConversationsCatchingUp: "team-bridge-conversations-catching-up",
	teamBridgePeopleCatchingUp: "team-bridge-people-catching-up",
	teamBridgeDayDivider: "team-bridge-day-divider",
	teamBridgeDefaultOnNotice: "team-bridge-default-on-notice",
	teamBridgeGateSkeleton: "team-bridge-gate-skeleton",
	teamBridgeMessages: "team-bridge-messages",
	teamBridgeAlertCard: "team-bridge-alert-card",
	teamBridgeNoticeError: "team-bridge-notice-error",
	teamBridgeNoticeText: "team-bridge-notice-text",
	teamBridgeDeliveryHelpSheet: "team-bridge-delivery-help-sheet",
	teamBridgeNotifySheet: "team-bridge-notify-sheet",
	teamBridgeOrganizations: "team-bridge-organizations",
	communitySwitcherGroup: "community-switcher-group",
	communityNoPlanCard: "community-no-plan-card",
	communityJoinSheet: "community-join-sheet",
	communityProfileSheet: "community-profile-sheet",
	communityReportSheet: "community-report-sheet",
	communityAttempt: "community-attempt",
	communityHistory: "community-history",
	communityImagesNote: "community-images-note",
	communityReacceptBanner: "community-reaccept-banner",
	/** The Team Bridge pane inside the workspace drawer. */
	teamBridgeDrawerPane: "team-bridge-drawer-pane",
	teamBridgeProfile: "team-bridge-profile",
	teamBridgeProfileName: "team-bridge-profile-name",
	teamBridgeProfileOrg: "team-bridge-profile-org",
	teamBridgePlanConsole: "team-bridge-plan-console",
	teamBridgeSections: "team-bridge-sections",
	teamBridgeSendError: "team-bridge-send-error",
	teamBridgeThreadEmpty: "team-bridge-thread-empty",
	teamBridgeThreadLoading: "team-bridge-thread-loading",
	/** Team Bridge Crossing surfaces: external channel cues and approvals screen sections. */
	teamBridgeExternalBanner: "team-bridge-external-banner",
	teamBridgeInactiveNotice: "team-bridge-inactive-notice",
	teamBridgeApprovalsLoading: "team-bridge-approvals-loading",
	teamBridgeApprovalsError: "team-bridge-approvals-error",
	teamBridgeApprovalsRequests: "team-bridge-approvals-requests",
	teamBridgeApprovalsOutbound: "team-bridge-approvals-outbound",
	teamBridgeApprovalsInbound: "team-bridge-approvals-inbound",
	/** The anchored landing's highlight layer (fill + accent edge). */
	teamBridgeAnchorHighlight: "team-bridge-anchor-highlight",
	/** The loading block shown while an anchored open locates its message. */
	teamBridgeAnchorLoading: "team-bridge-anchor-loading",

	/** The provisional conversation's own surfaces: its queued-count line and the
	 *  transcript it adopts once the relay has returned a real session. */
	/** The sheet the compact status row opens. */
	sessionStatusSheet: "session-status-sheet",
	startupPending: "startup-pending",
	startupTranscript: "startup-transcript",
	/** The one-line "needs your answer" row above a just-started conversation;
	 *  present only while the projection is pending (idle shows no row). */
	startupNeedsAnswer: "startup-needs-answer",
	/** The optimistic rows under a just-sent first message. */
	startupPendingTail: "startup-pending-tail",
	/** The pre-session scroller that holds that tail before the start returns. */
	startupPreview: "startup-preview",
	/** The turn's one live bar (`LiveTurnBar`) while no row of the turn carries
	 *  it: shimmering label + clock, no chevron. The startup transcript, its
	 *  pre-session preview and the session screen's portrait transcript all use
	 *  it, so a flow addresses one id wherever the turn is. */
	liveTurnBar: "live-turn-bar",
	/** The Schedules screen's loading skeleton (S17). Its own id because the
	 *  loading state must be distinguishable from the empty state — and on a
	 *  320 pt phone the two frames once came out byte-identical on the
	 *  conversations pane (R-2), which is why every loading state carries a
	 *  marker of its own. */
	schedulesLoading: "schedules-loading",
	/* --- the inbox's own surfaces: its loading skeleton, the multi-select bar
	 * that floats above the list, and the refusals line. Each is a state a
	 * capture has to be able to name, so each carries its own id. */
	inboxLoading: "notifications-loading",
	inboxSelectionBar: "notifications-selection-bar",
	inboxSkipped: "notifications-skipped",
	inboxLoadMoreFailed: "notifications-load-more-failed",
	inboxError: "notifications-error",
	inboxDetailLoading: "notification-detail-loading",
	inboxDetailVanished: "notification-detail-vanished",
	inboxDetailFrom: "notification-detail-from",
	inboxDismissAllReceipt: "notification-dismiss-all-receipt",
	/** The supervisor strip: present ONLY when nothing on this machine would
	 *  actually fire a cold wake (`supervisorLead` returns "" otherwise). The
	 *  index alone cannot answer "will these fire" — the strip is that answer,
	 *  and its presence is what a frame asserts. */
	schedulesSupervisor: "schedules-supervisor",
	/** The wake listing was capped: "Showing N of M" — the sentence that keeps
	 *  a bounded page from implying the store holds only what it sent. */
	schedulesWakesTruncated: "schedules-wakes-truncated",
	/* --- the Library's own surfaces. Loading is a skeleton; `building` is the
	 *  scan's incremental state and is NOT an error; `error` is the retry strip.
	 *  The unsupported preview names a designed absence rather than a blank pane. */
	libraryLoading: "library-loading",
	libraryBuilding: "library-building",
	libraryError: "library-error",
	libraryComposer: "library-composer",
	libraryUnsupported: "library-unsupported-preview",
	libraryDetailLoading: "library-detail-loading",
	libraryDetailPopulated: "library-detail-populated",
	libraryFilterSheet: "library-filter-sheet",
	/** The computer switcher sheet (ux-flows F5). Its rows are the
	 *  `switcher-row-` family and its two sections are regions below. */
	computerSwitcherSheet: "computer-switcher-sheet",
	librarySortSheet: "library-sort-sheet",
	libraryMoreSheet: "library-more-sheet",
	libraryEditorSheet: "library-editor-sheet",
	/** The wake index could NOT be read. A first-class state, never an empty
	 *  list: "no wakes" and "this process could not read the store" are
	 *  different claims, and this id is how a frame proves the distinction. */
	schedulesWakesUnreadable: "schedules-wakes-unreadable",
	/** The monitor listing was capped (the twin of the wakes strip). */
	schedulesMonitorsTruncated: "schedules-monitors-truncated",
	/** The monitor index could not be read (the twin of the wakes strip). */
	schedulesMonitorsUnreadable: "schedules-monitors-unreadable",
	projectsLoading: "projects-loading",
	/** The list's unknown-status section. Its own id because the state it proves
	 *  is the ABSENCE of a status from `PROJECT_STATUS_ORDER` — a section that
	 *  only exists because a newer relay invented a status this build does not
	 *  know, and which must be visible rather than silently dropped. */
	projectsUnknownStatus: "projects-unknown-status",
	projectDetailLoading: "project-detail-loading",
	/** The composed detail's linked-session list — the region a flow asserts
	 *  rather than a control it presses, the same shape as `sidebarList`. */
	projectLinks: "project-links",
	/** The daemon's own refusal sentence on a project read, in an `Alert`.
	 *  Deliberately NOT a `RefusalSurface`: that component's taxonomy is the
	 *  CONNECTION's (`src/relay/errors.ts` `ErrorSurface`), and a `404
	 *  project_not_found` is a definitive answer from a reachable relay rather
	 *  than a connection that could not be made. Copy that claimed "that project
	 *  is not answering" for a project the daemon says does not exist would send
	 *  the reader to check a machine that is working. */
	projectRefusal: "project-refusal",
	/** The same refusal on the pushed DETAIL — a second id rather than the list's,
	 *  because the marker table may MAP a state onto a declared id but must not
	 *  name one id twice (`src/ui/a11y.test.ts`): two states claiming one frame is
	 *  how "the refusal is on screen" stops meaning which surface it is on. */
	projectDetailRefusal: "project-detail-refusal",
	/** A failed WRITE on the pushed detail, when the surface that failed is the
	 *  screen itself (the delete's confirm). A failure INSIDE the editor sheet
	 *  renders through its own id below: a Modal covers the screen, so the two are
	 *  different places on a frame and must be different ids. */
	projectWriteRefusal: "project-write-refusal",
	/** The milestone editor's own refusal, rendered inside the sheet. */
	projectMilestoneRefusal: "project-milestone-refusal",
	/** The create sheet's refusal — the relay's own sentence for a taken name
	 *  (`409 project_name_exists`) or a value the store's grammar refuses
	 *  (`422 project_invalid`), rendered verbatim. Its own id, not the listing's:
	 *  "which surface refused" is what a frame has to answer. */
	projectCreateRefusal: "project-create-refusal",
	/** The create SHEET's own surface, so "the form is open" is asserted from the
	 *  frame rather than inferred from a control the screen behind it also has. */
	projectCreateSheet: "project-create-sheet",
	/** The in-flight marker of a create write: a zero-size probe present only while
	 *  the write has not answered. It is a marker rather than an inference because
	 *  "the control is showing in-flight feedback" has to be measurable from a
	 *  frame (`docs/ux/audit-rubric.md` U-15) — and it is a named constant rather
	 *  than a literal in the marker table because that table is what the a11y test
	 *  folds back into itself, so a literal there is a convention nothing checks. */
	projectCreateBusy: "project-create-busy",
	/** The create sheet's kept-draft line: shown only when the sheet reopens onto
	 *  work the reader left behind, so a frame can tell "the form came back with your
	 *  draft" from "the form kept the text silently". */
	projectCreateDraftNote: "project-create-draft-note",
	/** The milestone editor's kept-draft line, the other half of the same rule. */
	projectMilestoneDraftNote: "project-milestone-draft-note",
	/** The milestone family's own in-flight probe, for the same reason
	 *  `projectCreateBusy` is one. */
	projectMilestoneBusy: "project-milestone-busy",
	/** The milestone editor sheet's own surface: the region a flow asserts when
	 *  the sheet is up, so "the editor is open" is measurable rather than inferred
	 *  from a button that could equally be on the screen behind it. */
	projectMilestoneSheet: "project-milestone-sheet",
	/** The slash refusal, said where the name is typed. It is an EXPLANATION
	 *  rather than a control, which is why it is a surface: nothing here can be
	 *  pressed, because the route that would carry it cannot address the name. */
	projectMilestoneSlashNote: "project-milestone-slash-note",
	sessionTranscript: "session-transcript",
	sessionComposer: "session-composer",
	homeRecovery: "home-recovery",
	/** The non-blocking notice for a wait the computer named (PR #261 Q3). */
	transientNotice: "transient-notice",
	homeRecoveryAction: "home-recovery-action",
	homeRecoveryDetails: "home-recovery-details",
	/** The panels + working line, bounded and internally scrolling in short landscape
	 *  (`compactChromeFor`); absent elsewhere, where they are plain siblings. */
	sessionSecondaryChrome: "session-secondary-chrome",
	/** The confirm dialog's body, a bounded scroller so a long body never pushes the
	 *  actions off a short screen. */
	dialogBody: "dialog-body",
	/** The cue under the compact secondary region ("<what is below> · scroll ↓", or the
	 *  neutral "more below · scroll ↓"), present only while the region overflows and is not
	 *  scrolled to its end. It never carries a count. */
	sessionSecondaryMore: "session-secondary-more",
	/** The composer's attach sheet (one entry point, the sources each build kind
	 *  actually has). Its rows are the `attach-option-` family below — the rows
	 *  differ per build kind, the sheet does not. */
	attachSheet: "attach-sheet",
	/** The attach sheet's camera notice: access refused (with Open Settings) or
	 *  no camera on this device. Present only after a press on Camera. */
	attachCameraNotice: "attach-camera-notice",
	sessionColumn: "session-column",
	sessionContext: "session-context",
	sessionLoading: "session-loading",
	sessionTranscriptEmpty: "session-transcript-empty",
	sessionWorkingLine: "session-working-line",
	/** The checkpoint rail's overlay column over the transcript (the whole
	 *  column, marks included). Present whenever the rail draws anything —
	 *  ticks, the liveness mark or the failure mark — and absent when the
	 *  manifest is genuinely empty or nothing answered, so a flow can assert
	 *  "the rail drew" without claiming which state drew it. DISTINCT from the
	 *  state markers below on purpose: this id is on screen in several states,
	 *  and a marker must be present in only the state it names. */
	checkpointRail: "session-checkpoint-rail",
	/** The running tool's live indicator (`LiveGlyph`, the trace's 16 pt glyph
	 *  column on a tool row and on a closed fold over an executing call). Two
	 *  drawings of one state, so two names: the relay-matched `lo-pulse` wrapper,
	 *  and the static accent rail tick drawn instead under Reduce Motion. A flow
	 *  (and `live-glyph.test.tsx`) asserts WHICH one drew, which is the whole
	 *  contract — so neither may be a second spelling outside this file. Both
	 *  are aria-hidden and carry no text; present only while a call executes. */
	traceLivePulse: "trace-live-pulse",
	traceLiveTick: "trace-live-tick",
	/* --- the markdown table (design pass `fix/hero-tables-strips` §1.4–§1.6).
	 *  The wrapper, its scrolling viewport and the fade are what U-38/U-40
	 *  address by name; the two row ids and the cell id are what let U-38 count
	 *  a table's rows and U-39 measure each cell's tokens. These are surfaces,
	 *  not markers: they are present in every frame that draws a table, which is
	 *  exactly what makes them anchorable. --- */
	mdTable: "md-table",
	mdTableScroll: "md-table-scroll",
	mdTableScrollCue: "md-table-scroll-cue",
	mdTableHead: "md-table-head",
	mdTableRow: "md-table-row",
	mdTableCell: "md-table-cell",
	composerNotice: "composer-notice",
	composerDictationTimer: "composer-dictation-timer",
	composerDictationStatus: "composer-dictation-status",
	/** Visible warning banner shown above the field for Voice Lock degraded passthrough. */
	composerDictationWarning: "composer-dictation-warning",
	/** The composer-spanning recording bar, and the level meter inside it. */
	composerDictationBar: "composer-dictation-bar",
	composerDictationMeter: "composer-dictation-meter",
	/** Subtle silence-skipped status line during session-backed long dictation. */
	composerDictationSilenceSaved: "composer-dictation-silence-saved",
	/** Collapsible summary card shown above the composer input for >2,000 char dictated drafts. */
	composerLongTranscriptCard: "composer-long-transcript-card",
	composerError: "composer-error",
	/** The photo-limit line of a trimmed or refused library pick: information,
	 *  not a failure, so it is not `composerError`. */
	composerAttachNotice: "composer-attach-notice",
	composerRetained: "composer-retained",
	/** The composer's single failure notice (visual audit D6): the block that
	 *  holds the retained-instruction sentence, the error line and their text
	 *  actions. One id for the block so a capture can frame the whole notice. */
	composerFailureNotice: "composer-failure-notice",
	composerReceipt: "composer-receipt",
	/** The composer's controls row (attach, mic, stop, send) and its meta line
	 *  (queued, folder, model, effort, context, cost) — the record's rows 2 and 3,
	 *  addressed by the layout capture that measures their centres and line count. */
	composerControls: "composer-controls",
	composerMeta: "composer-meta",
	composerDisabledReason: "composer-disabled-reason",
	queuedMessageChip: "queued-message-chip",
	connectionBanner: "connection-banner",
	connectionWaiting: "connection-waiting",
	connectionClearsByItself: "connection-clears-by-itself",
	connectionCertificateRejected: "connection-certificate-rejected",
	connectionHostUnresolved: "connection-host-unresolved",
	connectionComputerOffline: "connection-computer-offline",
	connectionMachineRemedy: "connection-machine-remedy",
	connectionRelayNotInstalled: "connection-relay-not-installed",
	connectionTunnelUnavailable: "connection-tunnel-unavailable",
	/** The ONE run-settings sheet the composer's model-and-effort control opens
	 *  (issue #325). `modelSheet` and `effortSheet` now name its two sections, so
	 *  a flow that asked for "the model sheet" still finds the model list. */
	runSettingsSheet: "run-settings-sheet",
	/** The virtualised model list that IS the run-settings sheet's body. */
	modelList: "run-settings-model-list",
	/** The sheet's current-value line ("Opus 5 · High") and the compact rung
	 *  group: both lead the sheet, so effort is visible when it opens (design
	 *  round 1, D1). */
	runSettingsSummary: "run-settings-summary",
	/** The quiet pending line under the summary (spinner + `Switching…`) shown
	 *  while a staged live switch the summary already paints has not been
	 *  confirmed or refused yet (design D5). */
	runSettingsPending: "run-settings-pending",
	/** The scrolling header block inside the list body (summary, error, preface,
	 *  effort section and model heading): padded below the pinned search hairline
	 *  and scrolled with the rows. */
	runSettingsHeader: "run-settings-header",
	effortRungs: "effort-rungs",
	modelSheet: "model-sheet",
	effortSheet: "effort-sheet",
	/** Hoisted details sheet and web hover popover for inline session mentions. */
	sessionMentionSheet: "session-mention-sheet",
	sessionMentionPopover: "session-mention-popover",
	/** The `$skill` list docked above the session composer's field. */
	skillTray: "skill-tray",
	todosPanel: "todos-panel",
	todosBody: "todos-body",
	subagentsPanel: "subagents-panel",
	subagentsBody: "subagents-body",
	subagentRunning: "subagent-running",
	subagentPaneMetadata: "subagent-pane-metadata",
	toolRowTaskSummary: "tool-row-task-summary",
	pendingCard: "pending-card",
	pendingCardBody: "pending-card-body",
	/** Full destination in the scroll body; the pinned marker is only a bounded preview. */
	pendingCardDestination: "pending-card-destination",
	/** Compact only: the line between the bounded body and the actions that names what the
	 *  body hides ("more below ↓", "choices below ↓"), on the meta line. */
	pendingCardMore: "pending-card-more",
	pendingCardDetail: "pending-card-detail",
	pendingCardDestructiveMarker: "pending-card-destructive-marker",
	pendingCardAnswer: "pending-card-answer",
	pendingCardError: "pending-card-error",
	pairScreen: "operator-pair-screen",
	pairStatus: "operator-pair-status",
	pairLive: "operator-pair-live",
	pairSas: "operator-pair-sas",
	pairError: "operator-pair-error",
	askCard: "ask-card",
	/* --- the queued-ask surfaces: the minimized bar, the sheet's states, and the
	 *  two transcript cards a settled ask leaves behind. --- */
	askBar: "ask-bar",
	askArrivalBanner: "ask-arrival-banner",
	askArrivalClose: "ask-arrival-close",
	askBarPulse: "ask-bar-pulse",
	askConnectionPill: "ask-connection-pill",
	askArrivalAnswer: "ask-arrival-answer",
	asksSheet: "asks-sheet",
	asksSheetBody: "asks-sheet-body",
	asksSheetLoading: "asks-sheet-loading",
	asksSheetEmpty: "asks-sheet-empty",
	asksSheetError: "asks-sheet-error",
	/** The sheet's green line after a send ("Sent · 1 of 2 done", then "Next: ..."). */
	asksSheetAfter: "asks-sheet-after",
	/** "N new questions arrived": a question raised while the sheet is open. */
	asksSheetArrived: "asks-sheet-arrived",
	/** "Your answer was not sent. It is kept below." on a card the ask left. */
	asksSheetKept: "asks-sheet-kept",
	/** "You can still send your answer" on a timed-out card. */
	asksSheetLate: "asks-sheet-late",
	/** The question being edited, pinned under the header while the keyboard is up. */
	asksSheetSticky: "asks-sheet-sticky",
	/** The refused-answer line above the Send bar. */
	asksSheetRefusal: "asks-sheet-refusal",
	/** "It won't count as approval to delete or move files", directly above Send. */
	asksSheetApprovalNotice: "asks-sheet-approval-notice",
	/** The single non-counted delivery outcome note in the bottom footer. */
	asksSheetProofOutcome: "asks-sheet-proof-outcome",
	/** "1 of 2" between the stepper's arrows. */
	asksSheetPosition: "asks-sheet-position",
	askResponseCard: "ask-response-card",
	askTimeoutCard: "ask-timeout-card",
	transcriptStreaming: "transcript-streaming",
	/** The transcript's two cut-edge fades (design item 8): the 24 pt band of
	 *  `canvas` over each edge of the scroller, transparent toward the content.
	 *  Named separately from each other because the acceptance rule is
	 *  asymmetric — the top band is absent at offset 0 and the bottom one at the
	 *  end — so a frame has to be able to measure each edge on its own. */
	transcriptFadeTop: "transcript-fade-top",
	transcriptFadeBottom: "transcript-fade-bottom",
	/* --- the in-conversation find's surfaces: the sheet, the navigate bar, its
	 *  count line, the settled-empty state, and the scope line that states what
	 *  the search could and could not cover. --- */
	findSheet: "find-sheet",
	findBar: "find-bar",
	findCount: "find-count",
	findEmpty: "find-empty",
	findScope: "find-scope",
	/** The Sheet kit's cut-edge fade: the band of surface colour over the bottom
	 *  of a sheet's scrolling body while there is content below the fold (design
	 *  D63-1 — the boundary cue a sheet with a pinned footer owes the reader).
	 *  Present only while it is telling the truth (the body overflows and is not
	 *  scrolled to its end), so a frame can measure the cue its own state earns. */
	sheetBodyFade: "sheet-body-fade",
	/** Its mirror under a sheet's `pinned` region: present only while the body
	 *  has scrolled rows up under the pinned field (design D1, PR #343). */
	sheetPinnedFade: "sheet-pinned-fade",
	/** The Sheet kit's scrolling body, its `pinned` region (above the body, never
	 *  scrolls — a search field over its results), and the spacer that lifts the
	 *  surface onto the software keyboard's top on native (TestFlight 1295). */
	sheetBody: "sheet-body",
	sheetPinned: "sheet-pinned",
	sheetKeyboardSpacer: "sheet-keyboard-spacer",

	/* --- the turn-supplement block ("Highlights", memo §2.8, lane N): the
	 *  pieces under a final answer. Named in full because the capture cells
	 *  and the E2E flows address them individually, and the block itself
	 *  renders NO header — these are the block's only names, not chrome. --- */
	supplementBlock: "supplement-block",
	supplementFiles: "supplement-files",
	supplementFilesSummary: "supplement-files-summary",
	supplementStateLine: "supplement-state-line",
	supplementAdjustForm: "supplement-adjust-form",
	supplementOpError: "supplement-op-error",
	/** One component's reserved box (its height is the write-time hint, then
	 *  the frame's own rendered height). Per component; the family is
	 *  `supplement-frame-` for anything that must address one frame. */
	supplementFrame: "supplement-frame",
	/** The frame-level fallback line (`Couldn't render this graphic`), shown in
	 *  place of a frame that died, hung or could not be fetched. */
	supplementFrameFallback: "supplement-frame-fallback",
	/** The one caption the host renders: `Source: …`, once per component. */
	supplementSource: "supplement-source",
	/** The expanded preview of one callout's bytes. */
	supplementPreview: "supplement-preview",
	/** The components half of a settled block (the frames' container). */
	supplementComponents: "supplement-components",
	/** The sounds grid, outside every disclosure. */
	supplementSounds: "supplement-sounds",
	/** The quiet "N files not shown: …" notice. */
	supplementWithheld: "supplement-withheld",

	/* --- the subagent detail route (stream D2), adopted with the session view's
	 * vocabulary above. The drill-down flow asserts these by name
	 * (`e2e/maestro/flows/06-subagent-drilldown.yaml`), so without them in the one
	 * contract the flow's steps would have nothing to be checked against. --- */
	subagentCrumb: "subagent-detail-crumb",
	subagentError: "subagent-detail-error",
	subagentLoading: "subagent-detail-loading",
	subagentPrompt: "subagent-detail-prompt",
	subagentTodos: "subagent-detail-todos",
	subagentTranscript: "subagent-detail-transcript",
	/** The detail route's status badge. Named here in the same change that renders
	 *  it: the badge used to carry a literal, and the running state it used to
	 *  switch to is `subagentRunning` below. */
	subagentStatus: "subagent-detail-status",
	/** The child's composer root, and its model/effort sheets: the session's
	 *  twins under their own names (see `CONTROL.subagentComposerSend`). The
	 *  unsupported sentence that replaces the composer on an older relay shares
	 *  the composer's root id — one name for "where the composer goes". */
	subagentComposer: "subagent-composer",
	/** The settled child's "your message restarts it" line: the transcript's
	 *  closing note (the list footer), not composer chrome (PR #417, D1). */
	subagentResumeHint: "subagent-resume-hint",
	subagentModelSheet: "subagent-model-sheet",
	subagentEffortSheet: "subagent-effort-sheet",

	/* --- the video player route (the surfaces programme's native playback item).
	 *  Three states, three markers, each its own id because the loading frame
	 *  and the missing frame must be tellable apart from the ready one — and
	 *  from each other — in a capture. --- */
	videoPlayer: "video-player",
	videoPlayerLoading: "video-player-loading",
	videoPlayerMissing: "video-player-missing",
	/** The bytes arrived but cannot be decoded (UX round 1, U3). It renders the
	 *  SAME sentence as `videoPlayerMissing` — one copy for the readings the
	 *  reader cannot act on differently — but keeps its own id so a probe can
	 *  tell which reading it measured. */
	videoPlayerUnplayable: "video-player-unplayable",

	/* The three surfaces whose components carry a DEFAULT identifier rather than
	 * taking one from a caller: a literal default is a second spelling of an id the
	 * flows select, which is exactly what the contract exists to prevent. */
	connectionPill: "connection-pill",
	refusalSurface: "connection-refusal",
	signInPanel: "sign-in-panel",

	/* --- the composer home (ADR 0006 § 6) and the conversations panel. The
	 * splash's pieces each carry an id because the design round captures them
	 * separately and a state marker must be present in ONLY the state it names
	 * (`homeStarting` IS the sending marker — see STATE_MARKER.home). --- */
	homeComposer: "home-composer",
	homeSplash: "home-splash",
	/** The scroll cap around the notices above the composer (QA Q-R2-1). */
	homeNoticeStack: "home-notice-stack",
	homeGreeting: "home-greeting",
	/** The work list above the composer (needs you · running · recent, or the
	 *  brand-new account's TRY rows): an id so a capture can measure it against
	 *  the hero and the composer's top. */
	homeWorkList: "home-work-list",
	/** One TRY row or the "All conversations" footer inside the work list. The
	 *  session rows keep the drawer's own `sessionRowId`. */
	homeWorkRow: "home-work-row",
	homeWorkAll: "home-work-all",
	homeStarting: "home-starting",
	/** The decorative brand mark beside the header's computer chip: an id so a
	 *  capture can measure its alignment and its yield at large text. */
	homeBrandMark: "home-brand-mark",
	/** The brand mark CENTRED above the splash greeting (operator, TestFlight
	 *  578): an id so a capture can measure the stack's centre line. */
	homeHeroMark: "home-hero-mark",
	/** The composer strip's trailing More slot, which takes the free width as
	 *  an auto margin (TestFlight 578): an id so a capture can prove the chips
	 *  pack left of it. */
	composerStripTrailing: "composer-strip-trailing",
	sidebar: "conversations-sidebar",
	/** The deep-link failure's one honest sentence (ADR 0006 § 6.6): the
	 *  `/conversations` route reads it from a `notice` param and hands it to the
	 *  pane, which renders it under the panel's header — that route is the
	 *  deep-link-to-nothing destination's landing. */
	sidebarNotice: "sidebar-notice",
	/**
	 * The conversations pane's long-press menu — the `Sheet` a held row raises.
	 *
	 * It carries an id because a HELD press is a state nothing else can reach: the
	 * menu is the app's only long-press surface, and the cell that exercises it
	 * (`S15/menu-open`) is what makes the gesture observable to the harness at all
	 * (round 3's BLOCKER — a modal raised inside the drawer's own `Modal` — was
	 * invisible to every gate because no action could hold a press).
	 */
	sessionMenuSheet: "session-menu-sheet",
	/* --- the conversation-tags sheet (LOH-11 S3). One marker per state, because
	 *  a frame asserting "the catalogue is empty" must not also satisfy "the
	 *  catalogue is loading" or "the write was refused". */
	sessionTagsSheet: "session-tags-sheet",
	sessionTagsLoading: "session-tags-loading",
	sessionTagsEmpty: "session-tags-empty",
	sessionTagsError: "session-tags-error",
	/** A write the relay refused, in the sheet's body: the relay's OWN sentence
	 *  (`error` body), never a status code re-worded here. */
	sessionTagsRefusal: "session-tags-refusal",
	/** A read-back has been painted (`handleSettled` accepted it). Zero-size: it is
	 *  the affirmative marker for the toggled cell, which is otherwise visually
	 *  identical to the sheet's populated state. */
	sessionTagsReadBack: "session-tags-read-back",
	/* --- the move/offload sheet's states. Each is painted ONLY in its own state,
	 *  because a frame asserting "the move is in progress" must not also satisfy
	 *  "the receipt is up" — and the sheet is a state a person reaches by an
	 *  ACTION (a tap on a remote row, or the menu's move item), so its markers are
	 *  what makes those states measurable at all. */
	sessionMoveSheet: "session-move-sheet",
	sessionMoveProgress: "session-move-progress",
	sessionMoveReceipt: "session-move-receipt",
	sessionMoveBusy: "session-move-busy",
	sessionMoveUnconfirmed: "session-move-unconfirmed",
	sessionMoveRefused: "session-move-refused",
	/** A remote row the mesh cannot reach — the word and gloss on the row
	 *  itself, painted only while `reachable` is false. */
	sessionRemoteUnreachable: "session-remote-unreachable",
	/** On the rendered receipt word, not the row's input flags: attention can
	 * outrank a receipt, and a hidden receipt must not affirm that state. */
	sessionEnded: "session-receipt-ended",
	sessionDegraded: "session-not-answering",
	placesCard: "places-card",
	placesWarning: "places-warning",
	placesStubNotice: "places-stub-notice",
	placesAttribution: "places-attribution",
	locationConsentSummary: "location-consent-summary",
	locationBanner: "location-banner",
	locationSettings: "location-settings",
	/* Radient Cloud P8 surfaces/banners. */
	cloudOnboardingCard: "cloud-onboarding-card",
	cloudFallbackWaiting: "cloud-fallback-waiting",
	cloudFallbackAsking: "cloud-fallback-asking",
	cloudFallbackActive: "cloud-fallback-active",
	cloudFallbackAlert: "cloud-fallback-alert",
	cloudFallbackKeepWaiting: "cloud-fallback-keep-waiting",
	cloudHomeRefusal: "cloud-home-refusal",
	cloudSessionBanner: "cloud-session-banner",
	cloudSpotSwitchedNotice: "cloud-spot-switched-notice",
	cloudSessionStarting: "cloud-session-starting",
	cloudSessionSleeping: "cloud-session-sleeping",
	cloudSessionWaiting: "cloud-session-waiting",
	cloudRequestSheet: "cloud-request-sheet",
	cloudRequestResult: "cloud-request-result",
	settingsCloudSection: "settings-cloud-section",
	settingsCloudFreeHours: "settings-cloud-free-hours",
	switcherCloudSection: "switcher-cloud-section",
	cloudWorkspaceSheet: "cloud-workspace-sheet",
	cloudHomeControls: "cloud-home-controls",
} as const;

/**
 * Families of parameterised identifiers, declared as their literal prefix
 * (`"session-row-"` for `session-row-<id>`).
 *
 * A family is added in the same change as the control that carries it, and the
 * session view's ten arrived with its vocabulary above — so this list is no longer
 * the shell's two or three, and a name that appears here without a builder or a
 * renderer is the drift the families exist to prevent.
 */
export const IDENTIFIER_FAMILIES: readonly string[] = [
	"sample-session-",
	"sample-project-",
	"sample-room-",
	"sample-actions-",
	"sample-profile-",
	"sample-notify-",

	// One show/hide switch per drawer section, keyed by the section's own key.
	"settings-sidebar-section-",
	// Hub identities, never list indices, keep directory and thread selectors stable across refreshes.
	"team-bridge-gate-",
	"team-bridge-conversation-",
	"team-bridge-person-",
	// One @-mention suggestion row, keyed `kind:account_id` (a person and
	// their agent share an account id, so the kind keeps them apart).
	"team-bridge-mention-",
	"team-bridge-chief-",
	"team-bridge-org-",
	"team-bridge-message-",
	"team-bridge-reply-thread-open-",
	"team-bridge-unblock-",
	// Community rows are keyed by server ids (community, channel, public profile, request, approval, message).
	"community-row-",
	"community-featured-",
	"community-channel-row-",
	"community-dm-row-",
	"community-person-",
	"community-message-",
	"community-author-",
	"community-request-",
	"community-approval-",
	"community-report-category-",
	"team-bridge-notify-",
	/* Image attachments: one composer chip per staged image (its remove/retry
	 *  controls derive from it), one rendered image per message attachment, and
	 *  the attach sheet's source rows. Keyed by position/attachment id, never by
	 *  anything about the image itself. */
	"team-bridge-attachment-chip-",
	"team-bridge-attachment-",
	"team-bridge-attach-source-",
	/* The full-screen image viewer's controls (close, previous, next). */
	"team-bridge-viewer-",
	// One "view profile" control per row or message author, keyed by the row's
	// own hub id (account, endpoint or message) so it is stable across refreshes.
	"team-bridge-profile-open-",
	/* Team Bridge Crossing approvals cards and controls, keyed by server id. */
	"team-bridge-crossing-request-",
	"team-bridge-crossing-outbound-",
	"team-bridge-crossing-inbound-",
	/* The wave-2 slice's parameterised identifiers: one row per session or
	 * computer, one copy action per command block. Declared in the same change as
	 * the controls that carry them, which is what this list's own note asks for. */
	"session-row-",
	"past-row-",
	/* Conversation tags (LOH-11 S3): one tag line per list row, one per session
	 *  header, one per past row, and one selectable option per catalogue tag. */
	"session-tags-line-",
	"past-tags-line-",
	"session-tags-option-",
	"computer-row-",
	"computer-row-status-",
	"computer-row-reachability-",
	/* The computer switcher: one row per computer, and its health word, keyed by
	 *  the row's stable key (a registry id, or `radient-<tunnelId>`) — never by an
	 *  address, which is not a computer's identity (decision a-2a8b). */
	"switcher-row-",
	"switcher-row-health-",
	"tunnel-copy-",
	"session-empty-",
	"command-",
	/* The session view's own parameterised identifiers, adopted with its block above. */
	"transcript-row-",
	/* The pending row for a sent instruction, keyed by its envelope's
	 *  command_id (`features/session/pending-echo.ts`). */
	"pending-echo-",
	"turn-bar-",
	"fold-bar-",
	"quiet-group-",
	"completion-anchor-",
	"transcript-image-",
	"transcript-video-",
	"imagegen-cancel-",
	/* One tool row's disclosure, keyed by the entry: the press a capture cell
	 *  makes to show a row's expansion (the bridge row's markdown body), since
	 *  the row's own `transcript-row-` id sits on the wrapper, not the control. */
	"tool-row-toggle-",
	"attach-option-",
	/* The Library's parameterised identifiers: one tile per asset, one tag chip
	 *  per catalogue tag (and one per assigned tag in the editor). */
	"library-tile-",
	"library-kind-",
	"library-more-",
	"library-origin-",
	"library-status-",
	"library-sort-",
	"library-source-",
	"library-tag-",
	"library-detail-tag-",
	"model-option-",
	"effort-rung-",
	"slash-command-",
	"composer-attachment-",
	"subagent-chip-",
	"todos-row-",
	"ask-question-",
	"ask-option-",
	/* The queued-ask surfaces' parameterised identifiers (E2): one row per ask,
	 *  one count chip per session row, one field per question, and the `Other`
	 *  door plus its input (design §5.0's free-text door). */
	"ask-row-",
	"asks-badge-",
	"ask-field-",
	"cloud-review-",
	"ask-other-",
	/* The id a reader can MATCH: one chip per ask id quoted in prose, and the
	 *  copy affordance at the foot of an ask row or receipt. Keyed by the ask id,
	 *  so a flow reaches the chip of the id the transcript carries. */
	"ask-chip-",
	"ask-id-copy-",
	/* Inline session mentions (`[Title](session://<id>)`) rendered inside prose. */
	"session-mention-chip-",
	/* The find sheet's result rows: one per hit, keyed by the message the row
	 *  will land on, so a flow (or the capture's press) reaches a specific hit
	 *  without counting rows. */
	"find-result-",
	/* The remote (another device's) session rows: keyed by the peer session id, so
	 *  a flow or capture reaches one without counting rows — and so "the list drew
	 *  a REMOTE row" is a marker distinct from `session-row-`, whose length clause
	 *  would otherwise let the local half satisfy a mesh cell. */
	"session-remote-",
	/* The move sheet's destination options: one per device, keyed by the device id
	 *  (`local` for this computer), so a capture picks a destination without
	 *  counting options. */
	"session-move-dest-",
	/* The projects listing's own row family (S16): one row per project, keyed by
	 *  the project's id, so a flow reaches a row without counting rows. */
	"project-row-",
	/* The Schedules surface's row families (S17): one row per carrying
	 *  conversation per family, keyed by session id — two families rather than
	 *  one because a conversation can carry wakes AND monitors, and the two
	 *  entries sit in different sections with different facts (one shows fire
	 *  instants, the other watch health). `schedule-more-` is the per-entry
	 *  disclosure that puts a capped conversation's hidden rows back. */
	"notification-row-",
	"notification-select-",
	"notification-answer-",
	"notification-dismiss-",
	"schedule-wake-row-",
	"schedule-monitor-row-",
	"schedule-more-",
	/* The milestone rows (S16 detail): one TOGGLE control and one EDIT control per
	 *  milestone, keyed by the milestone's name (the store's own key for it within
	 *  one project). Two families rather than one because they are two controls
	 *  with two verbs, and a flow that means "check this off" must not be able to
	 *  land on "open the editor". */
	"project-milestone-toggle-",
	"project-milestone-edit-",
	/* The create sheet's status options, one per status the contract ranks. */
	"project-create-status-",
	/* One callout row per recorded file, addressed by its index within the row
	 *  (`supplement-file-<i>`) — the one stable name a flow has for a callout,
	 *  because the path is data. */
	"supplement-file-",
	/* One identifier per account-routing choice, built by
	 *  `accountRoutingChoiceId` and keyed by the choice VALUE
	 *  (`settings-account-routing-group:<value>`). COLON-separated rather than
	 *  dash-terminated because the value IS the backend's own enum member, so a
	 *  dash would make `reset-soonest` ambiguous with the family's own text. The
	 *  family is rendered: the settings section builds each option's id with the
	 *  builder above, and the Android proof flow addresses a concrete member. */
	"settings-account-routing-group:",
	/* One card per shipped theme in the Theme picker, keyed by the theme id
	 *  (`theme-card-dracula`) — the id is generated data, so the screen cannot
	 *  spell the family inline. */
	"theme-card-",
	/* The home folder picker's rows, keyed by their index in `folderRows` (review
	 *  R8): the paths are data, so an index is the stable name a flow can address. */
	"home-folder-row-",
	"startup-view-queue-",
];

/**
 * Whether a selector names something the app can render: a static identifier, or
 * a member of a declared family. A flow writes a family member either as a
 * template (`session-row-${SESSION_ID}`) or as a concrete instance
 * (`session-row-6714def86197`); both resolve through the literal text before the
 * first `${`.
 */
export const isKnownIdentifier = (
	selector: string,
	families: readonly string[] = IDENTIFIER_FAMILIES,
	statics: readonly string[] = IDENTIFIERS,
): boolean => {
	if (statics.includes(selector)) return true;
	const literal = selector.split("${")[0] ?? selector;
	return families.some(
		(family) => literal.startsWith(family) && selector.length > family.length,
	);
};

/** Regions whose content changes on its own, and how it should be announced. */
export const LIVE_REGION = {
	/** Streaming text and status: announce the state change, never every token. */
	polite: "polite",
	/** An error the reader must know about now. */
	assertive: "assertive",
	none: "none",
} as const;

/**
 * Announce a busy/disabled state consistently.
 *
 * `disabled` here is the accessibility state, not the visual one: a control that
 * looks disabled but is not marked so is invisible to a screen reader, and the
 * design kit's rule that disabled changes colour rather than opacity
 * (docs/design/components.md § 0) makes the two easy to disconnect.
 */
export const state = (options: {
	disabled?: boolean;
	busy?: boolean;
	selected?: boolean;
	expanded?: boolean;
	/** A checkbox's own state (a multi-select option): `selected` is what a radio
	 *  or a list row reports, `checked` is what ARIA's checkbox role reads. */
	checked?: boolean;
}): {
	disabled?: boolean;
	busy?: boolean;
	selected?: boolean;
	expanded?: boolean;
	checked?: boolean;
} => {
	const out: {
		disabled?: boolean;
		busy?: boolean;
		selected?: boolean;
		expanded?: boolean;
		checked?: boolean;
	} = {};
	if (options.disabled !== undefined) out.disabled = options.disabled;
	if (options.busy !== undefined) out.busy = options.busy;
	if (options.selected !== undefined) out.selected = options.selected;
	if (options.expanded !== undefined) out.expanded = options.expanded;
	if (options.checked !== undefined) out.checked = options.checked;
	return out;
};

/**` asserts, and every
 * one of them is a place the flows and this file must agree.
 */
export const REGION = {
	/** The two-step confirmation sheet's recovery-code warning and refusal. */
	stepUpRecoveryWarning: "step-up-recovery-warning",
	stepUpError: "step-up-error",
	settingsGuard: "settings-section-guard",
	settingsVoiceLock: "settings-section-voice-lock",
	transcriptHistory: "transcript-history",
	/** The marker at a disconnected gap's actual position in the transcript. */
	transcriptGap: "transcript-gap",
	/** Gap and newest-refresh status at the newest edge, where the reader is. */
	transcriptNewestEdge: "transcript-newest-edge",
	/** The Library listing's grid and its origin tab strip: regions a flow
	 *  asserts rather than controls it presses. */
	libraryGrid: "library-grid",
	libraryOrigins: "library-origins",
	/** The conversations panel's list and its sections. `session-section-active`
	 *  and `session-section-previous` retired WITH the list's move into the panel:
	 *  the panel's vocabulary is the desktop's (Pinned · Unread · Running ·
	 *  Today · Yesterday · This week · Older), and the two spellings cannot both be true of one list.
	 *  `e2e/maestro/**` and this contract moved together — a rename here without
	 *  the flows is a flow that silently stops reaching its control. */
	sidebarList: "conversations-list",
	/** The panel's footer (record §3): the destinations strip and the workspace
	 *  row. The layout capture measures it against the ≤ 104 pt + inset rule. */
	sidebarFooter: "sidebar-footer",
	sidebarSectionNeedsYou: "sidebar-section-needs-you",
	sidebarSectionPinned: "sidebar-section-pinned",
	sidebarSectionUnread: "sidebar-section-unread",
	sidebarSectionRunning: "sidebar-section-running",
	sidebarSectionToday: "sidebar-section-today",
	sidebarSectionYesterday: "sidebar-section-yesterday",
	sidebarSectionWeek: "sidebar-section-week",
	sidebarSectionOlder: "sidebar-section-older",
	/** The hairline after the pinned run in the `In one list` drawer (PR #255
	 *  design D1): the flat list has no Pinned heading, so this is the cue. */
	sidebarPinnedDivider: "sidebar-pinned-divider",
	/** The drawer's quiet "N sections hidden" line (PR #255 design D2). */
	sidebarHiddenSections: "sidebar-hidden-sections",
	/** The drawer's empty state when the VIEW withholds every row (PR #255 M1). */
	sidebarEmptyByView: "sidebar-empty-by-view",
	/** That state's "Reset view" action. */
	sidebarResetView: "sidebar-reset-view",
	/** Marks a search hit that matched the conversation's BODY rather than its
	 *  title: `docs/relay/contract.md` §3.3, and the reason a result can be a
	 *  legitimate match with a title that does not contain the query. */
	searchBodyMatch: "search-result-body-match-marker",

	computersList: "computers-list",
	/** The switcher's two sections: "On this phone" and "On your Radient account,
	 *  not connected". */
	switcherOnPhone: "switcher-on-phone",
	switcherNotConnected: "switcher-not-connected",

	/** The system-browser hand-off, asserted instead of the browser itself:
	 *  Maestro cannot drive a system browser (`docs/adr/0003` §"What the harness
	 *  is not"), so the flow asserts the app HANDED OFF rather than that the user
	 *  signed in. */
	signInHandoff: "sign-in-browser-handoff",
	signInDiagnostics: "sign-in-diagnostics",
	welcomeHeadline: "welcome-headline",

	settingsConnection: "settings-section-connection",
	settingsAbout: "settings-section-about",
	/** The Settings Refresh's failure line: discovery failures are account state,
	 *  not a route refusal (PR #121, D2). */
	settingsDiscoveryFailure: "settings-discovery-failure",
	settingsAppearance: "settings-section-appearance",
	/** The Settings section holding every drawer view option (TestFlight 906). */
	settingsSidebar: "settings-section-sidebar",
	/** The Theme picker's two grids and their empty-search line. */
	themePickerDark: "theme-picker-section-dark",
	themePickerLight: "theme-picker-section-light",
	themePickerEmpty: "theme-picker-empty",
	settingsDiagnostics: "settings-section-diagnostics",
	/** Notifications: the permission state and the honest machine line
	 *  (ADR 0006 §2.4, §5). The marker is the section's own region id so the
	 *  capture can assert the section rendered. */
	settingsNotifications: "settings-section-notifications",
	/** This phone's session-push registration with the ROUTED computer, the
	 *  one sentence `session-push-status.ts` renders (absent when it adds no
	 *  fact), so a capture can assert which state the screen is in. */
	settingsNotificationsRegistration: "settings-notifications-registration",
	settingsNotificationsPreferences: "settings-notifications-preferences",
	/** The one note under the preference switches: the update note, or the
	 *  "your computer keeps sending" line that replaces it (PR #264 D1/U1). */
	settingsNotificationsCapabilityNote: "settings-notifications-capability-note",
	settingsAccountRouting: "settings-section-account-routing",

	/** The refusal surfaces (`docs/ux/flows.md` § 9, C5/C6/C7). Each id names a
	 *  CAUSE the flow asserts by name, so a control or a sentence that goes missing
	 *  is caught rather than diffed by eye — and so a surface cannot quietly start
	 *  offering "sign in again" for a machine-side problem. */
	connectionErrorComputerOffline: "connection-error-computer-offline",
	connectionErrorMachineRemedy: "connection-error-machine-remedy",
	connectionErrorTunnelUnavailable: "connection-error-tunnel-unavailable",
	connectionErrorConsoleLink: "connection-error-console-link",
	connectionErrorSignIn: "connection-error-sign-in",
	connectionErrorWaiting: "connection-error-waiting",
	connectionDetails: "connection-details",
	/** The own-tunnel screen's inline "Couldn't connect" alert, carrying the reason. */
	ownTunnelConnectRefused: "own-tunnel-connect-refused",
	/** The own-tunnel screen's notice that the keystore refused to keep the route. */
	ownTunnelUnsaved: "own-tunnel-unsaved",
	connectionErrorClearsByItself: "connection-error-clears-by-itself",
	connectionErrorRelayNotInstalled: "connection-error-relay-not-installed",
	connectionErrorCertificate: "connection-error-certificate",
	connectionErrorHostUnresolved: "connection-error-host-unresolved",
	connectionErrorRetryProminent: "connection-error-retry-prominent",
} as const;

/**
 * The id the app renders when a surface is in a NAMED state, keyed
 * `<subject>` → `<state>` → id.
 *
 * Why this lives here rather than in the audit harness: deciding whether a captured
 * frame is EVIDENCE for the state it declares means knowing which id the app leaves
 * behind in that state, and a table of those names kept in `tools/` is a second
 * vocabulary beside the app's. The harness IMPORTS this table (`stateMarkerFor` and
 * `markerMatches` below are its only readers, in `tools/lib/readiness.ts` and the
 * mock relay's own verify) and keeps the cell vocabulary — `S5` is the matrix's
 * language, never the app's.
 *
 * **The key is `(subject, state)`, not the state alone.** Two screens can be in a
 * state of the same name — `populated` on the list and `populated` on the session —
 * and a flat table cannot tell them apart, which is how a marker for one screen
 * satisfies a cell on another. The subjects are the app's own screens and surfaces
 * (`sessions`, `past`, `computers`, `session`, `composer`; the harness's
 * `SCREEN_MARKER_SUBJECT` maps each cell onto one of them).
 *
 * Two rules for an entry, and both are load-bearing:
 *
 *  - a marker must be present in ONLY the state it names. A screen root, a
 *    container or a header control is on screen in every state, so declaring one
 *    makes the affirmative check vacuous. Every value below was read out of the
 *    rendered DOM of the state it names AND of its neighbours.
 *  - a value that ends in `-` is a FAMILY PREFIX: it is satisfied by any id that
 *    starts with it (`session-row-` is "the list has at least one row", which is
 *    exactly the claim `populated` makes).
 *
 * A state with NO entry is a DECLARED GAP, not a name to invent: the app paints
 * nothing that affirms it, and the harness reports the cell as not measurable by name
 * rather than accepting a frame that could not say.
 *
 * `session.loading` and `session.empty` are declared, and neither id is spelled the way
 * a reader would guess (QA round 6, Q1). A CONNECTED session that has not answered yet
 * paints the skeleton (`session-loading`) and one that has answered with no rows paints
 * the transcript's own empty state (`session-transcript-empty`) — `EMPTY.session`
 * (`session-empty`) is the NOT-connected branch and is never what a relay-backed cell
 * shows. So the cell's marker is the id a connected frame really carries, which is the
 * whole point of the table being the app's: `S5/empty` declaring `session-empty` would
 * have blamed the app's DOM for a name the harness picked.
 *
 * **`session/empty` is the weakest claim in this table, and that is recorded rather
 * than implied** (review round 7, R7-3): a REFUSED session also renders an empty
 * transcript, so a frame the relay refused carries `session-transcript-empty` too —
 * measured on this branch, where an unauthenticated capture of `S5/error` carried
 * exactly that id. The cell is therefore satisfied by a frame that is empty for the
 * wrong reason. Strengthening it needs a SECOND, connection-scoped id that only a
 * connected-empty session paints — which is a session-view change, not a table entry:
 * the table can only name one id per state, and the two states share this one.
 *
 * `composer-*` makes nothing measurable today: no harness cell maps to a `composer`
 * subject (`SCREEN_MARKER_SUBJECT` maps S5/S8/S9 to `session`). It is declared because
 * the composer's state has to be named somewhere and this file is where ids live; the
 * session-level rendering of the one that DOES have a cell is `session/queued`.
 *
 * `session/idle` and `session/ended` are the same case one subject over: both are real
 * states of the screen and both are rendered, and NO cell in PR #25's matrix declares
 * either, so neither makes anything measurable today (checked against its
 * `PENDING_CELLS` list: the session cells are loading, populated, populated-long,
 * scroll, empty, streaming, aborted, queued, pending-approval, pending-ask, rich-rows,
 * subagents, degraded, error). They stay declared because a missing state name is how
 * the next cell acquires a second dialect.
 */
/* `as const satisfies` rather than a wide annotation: the app's own reads
 * (`STATE_MARKER.session.populated` in `state-markers.tsx`) then cannot be
 * `undefined`, which is what `noUncheckedIndexedAccess` reports for a table declared
 * `Record<string, …>`. The harness still looks a cell's subject up by an arbitrary
 * string, so `stateMarkerFor` is the one place that widens it. */
export const STATE_MARKER = {
	/* The old `sessions` subject retired with the list's move into the panel: its
	 * three entries (`EMPTY.sessions`, `"session-row-"`, the degraded banner) are
	 * now the `sidebar` subject's, and keeping both spellings of the same id would
	 * trip the marker table's own uniqueness rule (`a11y.test.ts`: an id named
	 * twice makes two states claim one frame). `sessionRowId` and the
	 * `session-row-` family are unchanged — one list, one family. */
	past: {
		empty: EMPTY.past,
		populated: "past-row-",
		/* The read-only tag line (LOH-11 S3): past rows carry the same pair, and
		 *  this family is the frame's affirmative claim that one drew. */
		tags: "past-tags-line-",
	},
	/* The projects list and its pushed detail (S16). `populated` is the row family
	 *  (`projectRowId`), which is what "the list drew rows" means. `refused` is the
	 *  daemon's own refusal sentence — the state the mock relay drives with a real
	 *  404 — and `unknown-status` is the trailing section a status this build does
	 *  not know lands in; the cell exists so "an unrecognised status is not dropped"
	 *  is measured rather than asserted. */
	projects: {
		loading: SURFACE.projectsLoading,
		empty: EMPTY.projects,
		populated: "project-row-",
		refused: SURFACE.projectRefusal,
		"unknown-status": SURFACE.projectsUnknownStatus,
		/* The create sheet, over the listing. `create` is the sheet OPEN;
		 *  `create-filled` is a rendering of the same state and takes its alias in
		 *  `STATE_MARKER_ALIASES` below rather than a second marker name (two names
		 *  for one state is what the withdrawn `S4/narrow` cell was). `create-refused`
		 *  is the relay's own sentence after a real submit, and `create-busy` is a
		 *  write IN FLIGHT: a zero-size marker present only while one is, which is
		 *  what makes "the control is showing in-flight feedback" measurable from a
		 *  frame instead of trusted. */
		create: SURFACE.projectCreateSheet,
		"create-refused": SURFACE.projectCreateRefusal,
		"create-busy": SURFACE.projectCreateBusy,
	},
	/* The pushed detail's own subject. The KEY is the id PREFIX, not a camelCase
	 *  spelling of it: `tools/mock-relay/verify.ts` requires every subject the
	 *  harness maps to be one the app declares ids for — i.e. some declared id must
	 *  start with `<subject>-` — and this surface's ids are `project-detail-*`. A
	 *  subject that answered `projectDetail` would pass the table lookup and fail
	 *  that check, which is exactly the drift it exists to catch. */
	"project-detail": {
		loading: SURFACE.projectDetailLoading,
		populated: SURFACE.projectLinks,
		refused: SURFACE.projectDetailRefusal,
		/* The lifecycle's own states, each with a marker that is present ONLY in
		 *  it: the editor sheet, the two confirms (they are `Dialog`s, whose own
		 *  surface id is what a frame carries), the slash explanation, and the
		 *  in-flight one. */
		"milestone-editor": SURFACE.projectMilestoneSheet,
		"milestone-remove": CONTROL.projectMilestoneRemoveDialog,
		slash: SURFACE.projectMilestoneSlashNote,
		busy: SURFACE.projectMilestoneBusy,
		"delete-confirm": CONTROL.projectDeleteDialog,
	},
	/* The Schedules screen (S17). `populated` is the WAKE row family (a screen
	 *  can draw wakes, monitors, or both; the wake family is the anchor, and
	 *  the monitors-only state is not a cell because the route serves one
	 *  answer — a scenario that emptied the wakes but kept monitors would pin
	 *  a shape the wire cannot send). `read-error` and `truncated` are the two
	 *  honest-answer strips, each rendered in ITS state only — and the empty
	 *  state is `EMPTY.schedules`, unreachable while either family errored. */
	/* The notifications inbox (S18): the piled list, the pinned rows and the
	 *  states that must never be confused with one another. `populated` is the row
	 *  family; `multi-select` is the bar that only exists while a selection is
	 *  active; `error` is the refusal strip, rendered INSTEAD of a list so a
	 *  failed read can never look like an empty inbox. */
	notifications: {
		loading: SURFACE.inboxLoading,
		empty: EMPTY.notifications,
		/* The All filter's empty answer is a different sentence under a different
		 * id; no cell captures it yet, and this entry is how one would (code review
		 * m5: one marker could not tell the two apart). */
		"empty-all": EMPTY.notificationsAll,
		populated: "notification-row-",
		error: SURFACE.inboxError,
		"multi-select": SURFACE.inboxSelectionBar,
	},
	/* The pushed detail, whose subject is the id prefix `notification-detail-`. */
	"notification-detail": {
		loading: SURFACE.inboxDetailLoading,
		populated: CONTROL.inboxDetailOpen,
		vanished: SURFACE.inboxDetailVanished,
	},
	schedules: {
		loading: SURFACE.schedulesLoading,
		empty: EMPTY.schedules,
		populated: "schedule-wake-row-",
		truncated: SURFACE.schedulesWakesTruncated,
		"read-error": SURFACE.schedulesWakesUnreadable,
	},
	/* The subagent detail route (S6). `populated` is the loaded transcript, rendered
	 *  only once the child's detail resolved — never while loading and never on the
	 *  "no longer available" empty, which is its own marker. */
	subagent: {
		populated: SURFACE.subagentTranscript,
		empty: EMPTY.subagent,
	},
	/* The Library list. `populated` is the tile family, `building` the scan's own
	 *  banner — a state the grid renders UNDER, not instead of, so a frame can
	 *  carry both. `empty` and `search-empty` are separate ids because "the
	 *  catalogue holds nothing" and "this filter matched nothing" are different
	 *  answers with different remedies. */
	library: {
		loading: SURFACE.libraryLoading,
		empty: EMPTY.library,
		"search-empty": EMPTY.librarySearch,
		populated: "library-tile-",
		building: SURFACE.libraryBuilding,
		error: SURFACE.libraryError,
	},
	"library-detail": {
		loading: SURFACE.libraryDetailLoading,
		populated: SURFACE.libraryDetailPopulated,
		unsupported: SURFACE.libraryUnsupported,
		composer: SURFACE.libraryComposer,
	},
	computers: {
		/** The refusal surface, which the set-up path does not render: the one
		 *  state of this screen the relay can drive — the computer LIST comes from
		 *  Radient's account API (`src/connection/discovery.ts`), which the mock
		 *  relay does not serve, so the other cells are declared gaps. */
		error: SURFACE.refusalSurface,
	},
	session: {
		idle: "session-idle",
		loading: SURFACE.sessionLoading,
		populated: "session-populated",
		empty: SURFACE.sessionTranscriptEmpty,
		streaming: "session-streaming",
		ended: "session-ended",
		aborted: "session-aborted",
		error: "session-error",
		degraded: "session-degraded",
		queued: "session-queued",
		/* The header dot's YELLOW "quiet" reading (local-operator #3008 port):
		 *  present only when `heartbeat_stale` is the cause that won, so the
		 *  `S5/health-quiet` cell can never be satisfied by the degraded look. */
		"health-quiet": "session-health-quiet",
		/* The dot's sheet OPEN (S5/health-sheet): the surface itself is the marker,
		 *  the way the status sheet and the session menu are. */
		"health-sheet": CONTROL.sessionHealthSheet,
		/* The dot's YELLOW "Reconnecting" reading: the phone's link dropped AFTER
		 *  a frame (the `health-drop` world). Present only in that verdict, so a
		 *  frame cannot pass on a green dot beside a banner (UX round 1, U4). */
		"health-reconnecting": "session-health-reconnecting",
		/* The in-conversation find (this slice): one marker per state a cell
		 *  declares. `find-results` — the sheet open with a query typed and at
		 *  least one match; `find-related` — the same sheet whose matches include
		 *  the soft tier (a refinement of `find-results`, the way `rich-rows` is
		 *  one of `populated`, so a related frame carries both); `find-empty` —
		 *  the sheet open, a query typed, nothing matched; `find-hit` — the reader
		 *  has LANDED on a message (the navigate bar is up); `find-caveat` — the
		 *  sheet open over a conversation that provably runs deeper than the rows
		 *  this device holds (the scope line's caveat shows). Each is present only
		 *  in its state, so a frame that stops showing one fails that cell by name
		 *  rather than passing on its neighbours' evidence. */
		"find-results": "session-find-results",
		"find-related": "session-find-related",
		"find-empty": "session-find-empty",
		"find-hit": "session-find-hit",
		"find-caveat": "session-find-caveat",
		/* The checkpoint rail (this slice): one marker per state a cell
		 *  declares. `rail` — the manifest is `ready` and the rail draws at
		 *  least one tick; `rail-deep` — a refinement of `rail` (a frame may
		 *  carry both, the `find-related` rule): at least one mark is for a row
		 *  this device does NOT hold, so the whole-conversation claim is a fact
		 *  in the DOM rather than a sentence in a test; `rail-building` — the
		 *  manifest is `building`/`stale`; `rail-error` — the relay answered
		 *  its own `error` state (a failed refresh, never an empty rail);
		 *  `rail-empty` — `ready` with genuinely no ticks (a zero-size marker:
		 *  the empty rail draws nothing VISIBLE, and the marker's job is to
		 *  keep "empty" from being confused with "nothing answered"). Its id
		 *  deliberately does NOT end `-empty`: the readiness sweep reads every
		 *  id with that suffix as a screen-level empty state, and for an ad-hoc
		 *  `path:` cell it reads them all (`tools/lib/readiness.ts`,
		 *  `EMPTY_MARKER_SUFFIX`) — an empty rail is not an empty screen. Named
		 *  `…-rail-empty`, it failed all 24 `long-transcript` path cells on the
		 *  ci tier (run 37903228591); the id must stay out of the suffix. */
		rail: "session-checkpoint-rail-ready",
		"rail-deep": "session-checkpoint-rail-deep",
		"rail-building": "session-checkpoint-rail-building",
		"rail-error": "session-checkpoint-rail-error",
		"rail-empty": "session-checkpoint-rail-no-ticks",
		"rich-rows": "session-rich-rows",
		/* A transcript that carries a markdown table — the rows U-38's check
		 * exists for. Derived from the same parser the renderer uses
		 * (`hasTableBlock`), so the marker can never affirm a table the reader
		 * would not be looking at. */
		tables: "session-tables",
		/* The `send` tool's settled delivery states, in the transcript (the
		 * desktop tool row's four-state arm mirrored — local-operator-ui #719).
		 * The cell `S5/send-delivery` affirms it: at least one row carries a
		 * `details.delivery.state`. */
		"send-delivery": "session-send-delivery",
		"pending-approval": "session-pending-approval",
		"pending-ask": "session-pending-ask",
		subagents: "session-subagents",
		/* The tablet's two-pane session (`docs/SUBAGENT_COMPOSER.md` §6): a child
		 *  open BESIDE the conversation. The marker is the split row's own root,
		 *  which exists only in this state; the cell `S5/subagent-split` reaches
		 *  it through the `lo-subagent` hook (`subagent-split-hook.ts`). */
		"subagent-split": "session-subagent-split",
		/* The turn-supplement block's own states (memo §2.8, lane N). ONE state
		 *  per capture cell: the cell `S5/supplement-<state>` affirms the marker
		 *  `session-supplement-<state>`, and each is rendered only while its own
		 *  disposition holds for the newest beat on some anchor — so a frame that
		 *  shows the preparing line cannot also be evidence for the settled block.
		 *  `supplement-empty` is the `done` row with nothing to show: the
		 *  disposition is `nothing`, the block paints nothing, and the marker is
		 *  the only thing in the DOM that says the beat ARRIVED. */
		"supplement-preparing": "session-supplement-preparing",
		"supplement-populated": "session-supplement-populated",
		"supplement-files": "session-supplement-files",
		"supplement-failed": "session-supplement-failed",
		"supplement-empty": "session-supplement-empty",
		/* The composer's voice mic. Present in ONLY this state: the composer renders
		 * the control iff `capabilities.stt.available` AND the build can record
		 * (`stt/capability.ts`), so a session frame either carries `composer-mic` or
		 * does not — which is exactly the claim the cell `S5/voice` makes. The id is
		 * CONTROL's own (a control a flow may also press), named here rather than
		 * re-declared: the marker table MAPS a state onto a declared id, which is
		 * the one way this table is allowed to reuse one. */
		voice: CONTROL.composerMic,
	},
	composer: {
		idle: "composer-idle",
		steering: "composer-steering",
		sending: "composer-sending",
		ended: "composer-ended",
	},
	/* The composer home (`/`). `idle` and `draft` differ only by the composer's
	 * content, so the marker SWAPS between them — one id present in both states
	 * would make the affirmative check vacuous. `sending` aliases the `Starting…`
	 * line's surface id: that line IS the state. */
	home: {
		idle: "home-idle",
		draft: "home-draft",
		sending: SURFACE.homeStarting,
		offline: "home-offline",
	},
	/* The conversations panel, subject `sidebar`. `populated` keeps the ONE row
	 * family (`STATE_MARKER.sessions.populated` is the same prefix — one list,
	 * one family, so `sessionRowId` serves both subjects). */
	sidebar: {
		open: SURFACE.sidebar,
		/* The pane's long-press menu, OPEN. `open` above is the panel itself, so this
		 *  is the one marker that distinguishes "the list is up" from "a row's menu
		 *  is" — and it is produced by a HELD press, which is the point. */
		"menu-open": SURFACE.sessionMenuSheet,
		loading: "sidebar-loading",
		empty: EMPTY.sessions,
		populated: "session-row-",
		ended: SURFACE.sessionEnded,
		"degraded-row": SURFACE.sessionDegraded,
		"empty-search": "sidebar-empty-search",
		degraded: CONTROL.sessionsDegradedBanner,
		stale: "sidebar-stale",
		/* The sessions-and-delegation half (S15's mesh cells). `mesh-remote` is
		 *  the remote-row family — present only when at least one row belongs to
		 *  another device — and `mesh-unreachable` is the unreachable word on such
		 *  a row. The sheet's four states are each their own marker (see
		 *  `SURFACE.sessionMove*`). */
		/* A busy inbox, on the rail row itself. The pane is already `open`, so the
		 *  affirmative claim this cell needs is the COUNT's pill: it exists only when
		 *  the relay reported unread items, and its two placements (symmetric, or the
		 *  grouped pair when a mirror on each side would push the label under it) are
		 *  the states `S15/notifications-busy` is photographed for. The spacer that
		 *  mirrors it is a DIFFERENT id for the same reason: a frame must not satisfy
		 *  this state with the invisible stand-in. */
		"notifications-busy": CONTROL.sidebarNotificationsCount,
		"mesh-remote": "session-remote-",
		"mesh-unreachable": SURFACE.sessionRemoteUnreachable,
		"move-pick": SURFACE.sessionMoveSheet,
		"move-progress": SURFACE.sessionMoveProgress,
		"move-receipt": SURFACE.sessionMoveReceipt,
		"move-busy": SURFACE.sessionMoveBusy,
		"move-unconfirmed": SURFACE.sessionMoveUnconfirmed,
		"move-refused": SURFACE.sessionMoveRefused,
		/* Conversation tags (LOH-11 S3). `tags` is the row family, present only
		 *  when at least one row carries a tag line; the sheet's four states are
		 *  each their own marker so an empty catalogue cannot satisfy a loading or
		 *  refused frame. */
		tags: "session-tags-line-",
		"tags-sheet": SURFACE.sessionTagsSheet,
		"tags-sheet-empty": SURFACE.sessionTagsEmpty,
		"tags-sheet-loading": SURFACE.sessionTagsLoading,
		"tags-sheet-error": SURFACE.sessionTagsError,
		/* The write states (round-1 remediation): a toggle whose read-back was
		 *  painted, and a toggle the relay refused. Each has its own marker, so a
		 *  refusal frame cannot satisfy the settled one. */
		"tags-sheet-toggled": SURFACE.sessionTagsReadBack,
		"tags-sheet-refused": SURFACE.sessionTagsRefusal,
		/* The long-press menu from the TAGS world: the Tags… entry is painted only
		 *  inside that menu, so its control id is the affirmative claim ("the held
		 *  press opened the menu and offered the tag action"). Reusing the sheet's
		 *  own id would collide with `menu-open` and make the zero-duplicate check
		 *  vacuous. */
		"tags-menu": CONTROL.sessionTagsAction,
	},
	/* The queued-ask surfaces (E2). `bar` is the one state a session screen
	 *  carries while anything is outstanding — the marker must NOT paint in an
	 *  empty queue, so it lives on the bar itself, which renders nothing at zero.
	 *  The sheet's states are the read's states (loading / empty / error) and its
	 *  populated state is the row family; `timed-out` is its own row family so the
	 *  audit's `timed-out-mixed` cell can prove the state from the DOM. */
	asks: {
		bar: SURFACE.askBar,
		loading: SURFACE.asksSheetLoading,
		empty: SURFACE.asksSheetEmpty,
		error: SURFACE.asksSheetError,
		populated: "ask-row-",
		"timed-out": "ask-row-timed-out-",
	},
} as const satisfies Record<string, Record<string, string>>;

/** The marker the app declares for `<subject>/<state>`, or `null` for a gap. */
export const stateMarkerFor = (subject: string, state: string): string | null =>
	(STATE_MARKER as Record<string, Record<string, string> | undefined>)[
		subject
	]?.[state] ?? null;

/**
 * Whether an id satisfies a marker: an exact match, or — for a family prefix
 * (one that ends in `-`) — an id that starts with it AND is longer than the prefix
 * itself. The length clause is the whole check: `"session-row-"` starts with
 * `"session-row-"`, so without it the family's own declaration would satisfy the
 * rule and an empty list would pass as a populated one. It is the same rule
 * `isKnownIdentifier` applies to a family member above.
 */
export const markerMatches = (
	marker: string,
	ids: readonly string[],
): boolean =>
	marker.endsWith("-")
		? ids.some((id) => id.startsWith(marker) && id.length > marker.length)
		: ids.includes(marker);

/**
 * Every static identifier the app can render, flat, as a Node script reads it.
 *
 * This file is the single source of truth for the identifier contract, and it is
 * plain TypeScript with NO imports on purpose: `node src/ui/a11y.ts` can load it
 * through type stripping without React Native, the path alias or a bundler. The
 * end-to-end flows (`e2e/maestro/**`) are YAML that must follow these names, never
 * the reverse, and the check that they do lives in `a11y.e2e.test.ts`.
 *
 * `REGION` is in the set because a region a flow WAITS ON is a selector exactly as a
 * control it presses is: the flows assert the panel's `sidebar-section-*` regions, the
 * refusal surfaces and `settings-section-*` by name, and leaving them out let a flow name an
 * id this contract could not see — the flow check then read a surface assertion as an
 * unknown selector. Declared last because `Object.values` needs the binding
 * initialised, and each one is rendered (`a11y.e2e.test.ts` proves it), so the set
 * stays honest rather than aspirational.
 *
 * `STATE_MARKER` joins them for the same reason `REGION` did: a state marker is a
 * `data-testid` in the DOM that the audit selects by name, so it is a selector in
 * every way that matters, and leaving it out would let the harness and the flows name
 * a marker this contract could not see.
 *
 * It joins as a SET because the marker table is a MAPPING, not a second declaration:
 * `session/empty` is `SURFACE.sessionTranscriptEmpty`, an id `SURFACE` already
 * declares, and the table exists precisely to say which declared id a state leaves
 * behind. The rule this list serves — an id is declared once (`a11y.test.ts`) — is
 * about the groups, and deduping here is what lets a state name another group's id
 * without looking like a collision.
 */
export const IDENTIFIERS: readonly string[] = [
	...new Set([
		...Object.values(SCREEN),
		...Object.values(EMPTY),
		...Object.values(CONTROL),
		...Object.values(SURFACE),
		...Object.values(REGION),
		...Object.values(STATE_MARKER).flatMap((states) => Object.values(states)),
	]),
];

/** A settings choice's identifier, keyed by the choice VALUE so a capture or a flow
 *  can address one option without the screen spelling the family inline.
 *
 * It lives here because this file is the contract's single home: the a11y check
 * rejects a `testID` written as a string or template literal in a rendering file,
 * so a value-dependent id must be BUILT by the contract and CALLED by the renderer
 * (the same shape `sessionRowId` and its siblings already use). */
export const accountRoutingChoiceId = (value: string): string =>
	`${CONTROL.settingsAccountRoutingGroup}:${value}`;

/** A Theme picker card's identifier, keyed by the generated theme id. */
export const backgroundChoiceId = (source: string) => `background-${source}`;
export const chatBackgroundId = (source: string) => `chat-background-${source}`;
export const themeCardId = (themeId: string): string => `theme-card-${themeId}`;

/** A row's identifier, derived from the id it carries so a flow can address one
 *  row without the screen inventing a second naming scheme. */
export const sessionRowId = (sessionId: string): string =>
	`session-row-${sessionId}`;

export const parkedQueueId = (id: string): string => `startup-view-queue-${id}`;

export const sampleSessionId = (id: string): string => `sample-session-${id}`;
export const sampleProjectSessionId = (id: string): string =>
	`sample-project-${id}`;
export const sampleRoomId = (id: string): string => `sample-room-${id}`;
export const sampleActionsId = (id: string): string => `sample-actions-${id}`;
export const sampleProfileId = (id: string): string => `sample-profile-${id}`;
export const sampleNotificationOptionId = (id: string): string =>
	`sample-notify-${id}`;

/** Settings → Sidebar's show/hide switch for one drawer section, keyed by the
 *  section's own key (`pinned`, `running`, …). Family `settings-sidebar-section-`. */
export const sidebarSectionSwitchId = (section: string): string =>
	`settings-sidebar-section-${section.replaceAll("_", "-")}`;

/** One conversation row's tag line (LOH-11 S3). The row's identity is the
 *  session's, so a capture or flow addresses the line by the row it belongs to
 *  rather than by position. */
export const sessionTagLineId = (sessionId: string): string =>
	`session-tags-line-${sessionId}`;

/** One conversation row's agent picture (agent-profile-picture contract), so
 *  a frame can assert a row drew the picture rather than the plain slot. */
export const sessionRowAvatarId = (sessionId: string): string =>
	`session-row-avatar-${sessionId}`;

/** One past row's read-only tag line. Past rows have no assignment controls,
 *  so this family is a region rather than a control — still addressed by the
 *  row it annotates. */
export const pastTagLineId = (sessionId: string): string =>
	`past-tags-line-${sessionId}`;

/** One catalogue tag's checkbox in the tags sheet, keyed by the store's tag id
 *  (registry identity, not its name or registry order). */
export const sessionTagOptionId = (tagId: string): string =>
	`session-tags-option-${tagId}`;

/**
 * A REMOTE (another device's) row's identifier — a second family beside
 * `sessionRowId`, on purpose.
 *
 * The row itself still carries `sessionRowId` (one list, one row family, and
 * the press targets stay the same); this id rides the row's remote indicator.
 * The separation is what lets a marker say "the list drew a row from ANOTHER
 * device": `session-row-` is satisfied by the local half alone, and a mesh cell
 * that passed on local rows would be measuring nothing.
 */
export const remoteSessionRowId = (sessionId: string): string =>
	`session-remote-${sessionId}`;

/** A retained document card in the transcript, keyed by its row and its
 *  CONTENT-BLOCK index (sparse), never the array position (PR #271). */
export const transcriptFileId = (entryId: string, index: number): string =>
	`transcript-file-${entryId}-${index}`;
export const transcriptFileSaveId = (entryId: string, index: number): string =>
	`transcript-file-save-${entryId}-${index}`;

/** A move-sheet destination option's identifier, keyed by the DESTINATION
 *  (a device id, or `local` for this computer) so a capture selects one without
 *  counting options. */
export const sessionMoveDestId = (to: string): string =>
	`session-move-dest-${to}`;

/**
 * The two facts a computer row states separately, on purpose.
 *
 * `status` is what the control plane thinks (the tunnel is provisioned) and
 * `reachability` is what the phone measured (the host answered). `active` means
 * the cloud route exists, never that the machine is awake, so a screen that
 * shows one as the other is the defect the split exists to prevent.
 */
/**
 * The copy action for one command block, named by the step's label.
 *
 * A function rather than a fixed list because the steps are data
 * (`features/auth/tunnel-commands.ts`): adding a provider is adding a row, and
 * an identifier per row keeps "copy the Cloudflare command" assertable without
 * counting blocks on the screen.
 */
/** The row identifier for one project, so the prefix lives in the contract and
 *  not at each call site (the `pastRowId` shape). */
export const projectRowId = (projectId: string): string =>
	`project-row-${projectId}`;

/** One Library tile, by the asset's opaque id. The id is already URL-safe and
 *  never a path, so it is the row's identity on the wire AND in the tree. */
export const libraryTileId = (assetId: string): string =>
	`library-tile-${assetId}`;

/* The Library's option identifiers are BUILT from the filter's own value rather
 *  than declared one constant per option: the screen renders the option tables
 *  directly, and a hand-kept parallel list would be the drift this file exists to
 *  stop. The families are declared above so the flow check can see them. */
export const libraryKindOptionId = (value: string): string =>
	`library-kind-${value}`;
export const libraryMoreOptionId = (value: string): string =>
	`library-more-${value}`;
export const libraryOriginOptionId = (value: string): string =>
	`library-origin-${value}`;
export const libraryStatusOptionId = (value: string): string =>
	`library-status-${value}`;
export const librarySortOptionId = (value: string): string =>
	`library-sort-${value}`;
export const libraryTagId = (tagId: string): string => `library-tag-${tagId}`;
export const libraryDetailTagId = (tagId: string): string =>
	`library-detail-tag-${tagId}`;
export const librarySourceId = (sessionId: string): string =>
	`library-source-${sessionId}`;

/**
 * The Schedules surface's row builders (S17), one per section — the same shape
 * (`<family>-<key>` in the contract, never a template literal at the call
 * site). Two families rather than one because a conversation can carry wakes
 * AND monitors, and its two entries sit in different sections: a single
 * `schedule-row-<id>` would address two elements.
 */
/** One inbox row, keyed by the relay's item id (an update's `n_…` or an ask's
 *  `ask:<session>:<ask_id>`). The id can carry a colon, which is legal in a DOM
 *  id and in Maestro's `id:` matching, so it is used verbatim rather than
 *  slugged — two items differing only in punctuation must not share a selector. */
export const notificationRowId = (itemId: string): string =>
	`notification-row-${itemId}`;

/** The per-row "Answer" action on an open ask: it opens the item detail, where
 *  the ask card is. Distinct from `notificationRowId` so a flow presses the verb
 *  rather than the row. */
/** The priority chip on an inbox row (a `High` badge: the reader's cue that this
 *  one is not routine). A cue rather than a control, but a flow that proves the
 *  badge renders has to reach it, so it gets a stable id like the rest of the row. */
export const notificationPriorityId = (itemId: string): string =>
	`notification-priority-${itemId}`;

/** The `×n` repeat count on a row the agent raised more than once. */
export const notificationRepeatId = (itemId: string): string =>
	`notification-repeat-${itemId}`;

/** One of a notification's outbound links in the detail, keyed by the href the
 *  relay sent (core normalises links to http/https). */
export const notificationLinkId = (url: string): string =>
	`notification-link-${url}`;

/** The detail's door to the project the source conversation belongs to. */
export const notificationProjectId = (projectId: string): string =>
	`notification-project-${projectId}`;

export const notificationAnswerId = (itemId: string): string =>
	`notification-answer-${itemId}`;

/** The per-row one-click dismiss. Present only on rows the relay admits. */
export const notificationDismissId = (itemId: string): string =>
	`notification-dismiss-${itemId}`;

/** The selection checkbox on that row. Its own id, so a flow selects a row
 *  without pressing through to the detail. */
export const notificationSelectId = (itemId: string): string =>
	`notification-select-${itemId}`;

export const scheduleWakeRowId = (sessionId: string): string =>
	`schedule-wake-row-${sessionId}`;

export const scheduleMonitorRowId = (sessionId: string): string =>
	`schedule-monitor-row-${sessionId}`;

/** One entry's `Show N more` disclosure, keyed by the conversation — the
 *  control that puts a capped conversation's hidden rows back. */
export const scheduleMoreId = (sessionId: string): string =>
	`schedule-more-${sessionId}`;

/**
 * The identifying half of a milestone name, for the two per-row controls.
 *
 * Slugged the way `commandCopyId` slugs a label, and with the same recorded
 * caveat: two names differing only in punctuation (or in case) share a selector.
 * The store keys a milestone by its name case-INSENSITIVELY, so such a pair
 * cannot coexist in one project — which is what makes the slug safe here and is
 * the reason it is stated rather than assumed.
 */
export const milestoneSlug = (name: string): string =>
	name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** One milestone's completion toggle (the row's own control). */
export const projectMilestoneToggleId = (name: string): string =>
	`project-milestone-toggle-${milestoneSlug(name)}`;

/** One milestone's editor opener (the row's trailing control). */
export const projectMilestoneEditId = (name: string): string =>
	`project-milestone-edit-${milestoneSlug(name)}`;

/** One status option in the create sheet. */
export const projectCreateStatusId = (status: string): string =>
	`project-create-status-${status}`;

/** The row identifier for one past session, so the prefix lives in the contract
 *  rather than in a template literal at the call site (the e2e check reads this
 *  file for every name a flow may use). */
export const pastRowId = (sessionId: string): string => `past-row-${sessionId}`;

/** The copy action, and the command text, for one command block — declared here so
 *  the builder lives with the vocabulary rather than being spelled at the call site
 *  (`command-block.tsx` had `` `command-${label}` `` inline, a second copy of an
 *  identifier the flows select).
 *
 *  Keyed by the block's STABLE id, never by its label (M3 S2b-1): the label is
 *  translated, and a slug of `[a-z0-9]` turns a zh-CN, ru, ur or hi label into
 *  `tunnel-copy--`, so every block on a screen would share one ID. The ids the
 *  callers pass are the slugs of the English labels the screens shipped with, so
 *  the English IDs are byte-identical to the label-derived ones; the slug is
 *  still applied so a caller cannot smuggle a character a flow cannot type. */
export const commandCopyId = (id: string): string =>
	`command-${id.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

export const tunnelCommandCopyId = (id: string): string =>
	`tunnel-copy-${id.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

/** A switcher row and its health word. The key is the row's stable key
 *  (`SwitcherRow.key`); `:` is not in the id alphabet a flow can type, so a
 *  discovery-only key is spelled with a dash. */
export const switcherRowIds = (
	key: string,
): { row: string; health: string } => {
	const safe = key.replace(/[^A-Za-z0-9_-]/g, "-");
	return { row: `switcher-row-${safe}`, health: `switcher-row-health-${safe}` };
};

export const computerRowIds = (
	hostname: string,
): { row: string; status: string; reachability: string } => ({
	row: `computer-row-${hostname}`,
	status: `computer-row-status-${hostname}`,
	reachability: `computer-row-reachability-${hostname}`,
});

/* --- the session view's builders (stream D2), adopted with its vocabulary above.
 *
 * Each one is here for the reason `sessionRowId` is: a `testID` whose value is a
 * template is read as a literal by the identifier check, so a prefix spelled at the
 * call site would drift from `IDENTIFIER_FAMILIES` the moment nobody looked. The
 * row ids are data (a projection's entry id, a job id), which is why they cannot be
 * a fixed list.
 */

/** One transcript row. The row's own id is the projection's entry id. */
export const transcriptRowId = (rowId: string): string =>
	`transcript-row-${rowId}`;

/** One condensed turn's summary bar. The key is the turn's OPENING row id
 *  (`turn-condensing.ts`), so a bar is addressable by the message that started
 *  the turn — the same identity the reader's expansion and the latch use. */
export const turnBarId = (turnKey: string): string => `turn-bar-${turnKey}`;

/** One tool/receipt fold bar (`FoldBar`, Tier A run folding). Keyed by the
 *  run's canonical `fold:<first canonical row key>` so an open fold survives
 *  live-to-durable row replacement. */
export const foldBarId = (foldKey: string): string => `fold-bar-${foldKey}`;

/** One containment guide beside a row inside an opened turn or fold
 *  (`GroupGuides`, `transcript-list.tsx`). Keyed by nesting level (1 =
 *  directly under a bar), so a capture probe can read a member's depth. */
export const groupGuideId = (level: number): string => `group-guide-${level}`;

/** The pending row for an in-flight instruction, keyed by the retry envelope's
 *  `command_id` — the same id the session's real row will carry, so a flow can
 *  assert the hand-over from `pending-echo-<id>` to `transcript-row-<id>`. */
export const pendingEchoId = (commandId: string): string =>
	`pending-echo-${commandId}`;

/** The outbox's Retry / Discard on a pending row (`PendingEchoRow`), derived
 *  from the row's own id like `-more`, so they stay inside its family. */
export const pendingEchoRetryId = (commandId: string): string =>
	`${pendingEchoId(commandId)}-retry`;
export const pendingEchoDiscardId = (commandId: string): string =>
	`${pendingEchoId(commandId)}-discard`;

/** A prompt's `Show more` / `Show less` toggle (`UserMessageClamp`, #235),
 *  addressed as its row's own id plus `-more` — `transcript-row-<id>-more` on
 *  a settled prompt, `pending-echo-<id>-more` on its in-flight echo. Deriving
 *  it from the row id (rather than a family of its own) keeps the toggle
 *  inside the row's declared family and carries the echo→row hand-over over
 *  to the control: a flow that pressed `pending-echo-<id>-more` finds the same
 *  control at `transcript-row-<id>-more` once the real row lands. It is built
 *  here, not spelled at the call site, because a template `testID` is a second
 *  spelling the identifier check cannot follow. */
export const userMessageMoreId = (rowTestID: string): string =>
	`${rowTestID}-more`;

/** One quiet group's bar. The key is the group's own `qg:<first row id>`
 *  (`turn-condensing.ts`), so a group is addressable by the receipt that
 *  started it — the same identity the latch and the reader's expansion use. */
export const quietGroupId = (groupKey: string): string =>
	`quiet-group-${groupKey}`;

/** One hit of the find sheet's results, keyed by the message it will land on.
 *  The KEY is the message's own id — not its rank — so a flow (and the
 *  capture rig's press) addresses "the hit on this message" however the ranking
 *  reorders around it. */
export const findResultId = (entryId: string): string =>
	`find-result-${entryId}`;

/** The completion attention's anchor row (ADR 0006 §3.1): the row a read
 *  receipt is ABOUT. It sits on a zero-size sibling at the row's bottom edge,
 *  because the ack gate's whole subject is "the END of this completion is on
 *  screen" — the anchor marks where the end is. */
export const completionAnchorId = (anchorId: string): string =>
	`completion-anchor-${anchorId}`;

/** An inbound Team Bridge card's body region, under its row's own id: a flow
 *  that found the row finds the body beside it. Built here rather than as a
 *  template `testID` at the call site, which the identifier check cannot
 *  follow (`a11y.e2e.test.ts`, "never types an identifier as a literal"). */
export const bridgeCardBodyId = (rowTestID: string): string =>
	`${rowTestID}-bridge-body`;

/** The Show more / Show less toggle of one body inside that region, by the
 *  item's index in the relay's answer. */
export const bridgeCardBodyMoreId = (
	regionTestID: string,
	index: number,
): string => `${regionTestID}-more-${index}`;

/** One image inside a transcript row, disambiguated by its index within the row. */
export const transcriptImageId = (entryId: string, index: number): string =>
	`transcript-image-${entryId}-${index}`;

/** One generation row's video frame, keyed by the entry and the video-index it
 *  belongs to — the video sibling of `transcriptImageId`, addressed the same
 *  way for the same reason (a transcript can carry several generation rows). */
export const transcriptVideoId = (entryId: string, index: number): string =>
	`transcript-video-${entryId}-${index}`;

/** One image-gen card's cancel control, keyed by the entry it belongs to. A
 *  transcript can carry several generation rows (a turn may generate more than
 *  one image), so the control is addressed by its row rather than as a static —
 *  Maestro's `id:` matching would otherwise pick one arbitrarily. */
export const imagegenCancelId = (entryId: string): string =>
	`imagegen-cancel-${entryId}`;

/** One tool row's disclosure control, keyed by the entry it belongs to. */
export const toolRowToggleId = (entryId: string): string =>
	`tool-row-toggle-${entryId}`;

/** One roster row's subtitle, keyed by the row's `subagent-chip-*` testID. The
 *  produced id stays inside the existing `subagent-chip-` family prefix. */
export const subagentRowSubtitleId = (rowTestId: string): string =>
	`${rowTestId}-subtitle`;

/** One model in the model sheet. */
export const modelOptionId = (modelId: string): string =>
	`model-option-${modelId}`;

/** One rung of the effort ladder. */
export const effortRungId = (rung: string): string => `effort-rung-${rung}`;

/** One command in the slash sheet. */
export const slashCommandId = (name: string): string => `slash-command-${name}`;

/** One row of the `$skill` tray, by skill name. */
export const skillTrayRowId = (name: string): string => `skill-tray-${name}`;

/** One attached image in the composer, by its position. */
export const composerAttachmentId = (index: number): string =>
	`composer-attachment-${index}`;

/** One row of the composer's attach sheet, keyed by its source (`library`,
 *  `files`, `paste`). A builder rather than three statics because the row set is
 *  platform-shaped (`attachActions`) — a static per source would declare rows a
 *  build kind does not render. */
export const attachOptionId = (source: string): string =>
	`attach-option-${source}`;

/** One row of the subagents panel, keyed by the job it reports on. */
export const subagentChipId = (jobId: string): string =>
	`subagent-chip-${jobId}`;

/** One ask's row in the asks sheet, keyed by the ask's own id. */
export const askRowId = (askId: string): string => `ask-row-${askId}`;

/** An ask id quoted in an agent's prose: the chip that names its state and opens
 *  the ask. Keyed by the id the agent wrote (ids are unique per session only). */
export const askIdChipId = (askId: string): string => `ask-chip-${askId}`;

/** The copy affordance at the foot of an ask card, row or transcript receipt —
 *  the same id, where it can be pressed as a real box rather than as prose. */
export const askIdCopyId = (askId: string): string => `ask-id-copy-${askId}`;

/** An inline session mention (`[Title](session://<id>)`) inside assistant or
 *  notification prose, keyed by the validated target session id. */
export const sessionMentionChipId = (sessionId: string): string =>
	`session-mention-chip-${sessionId}`;

/** One file-callout row of a supplement block: its index within the row's
 *  featured `files` list (the recorded order, newest job version first). */
export const supplementFileId = (index: number): string =>
	`supplement-file-${index}`;

/**
 * The anchor that marks one ask row as TIMED OUT — an EXTRA id on the row it
 * belongs to, on a zero-size sibling (the `transcript-streaming` shape), because
 * the row's own id must stay stable as an ask changes hands with time while the
 * audit's `timed-out-mixed` cell still needs the state to be provable from the
 * DOM. Same family as `askRowId` by construction (`ask-row-` prefix), so a flow
 * that addresses any row through the row family also reaches this one.
 */
export const timedOutAskRowId = (askId: string): string =>
	`ask-row-timed-out-${askId}`;

/** One session row's outstanding-ask count chip. */
export const asksBadgeId = (sessionId: string): string =>
	`asks-badge-${sessionId}`;

/** Public Cloud item id, never a runtime id or binding. */
export const cloudReviewId = (id: string): string => `cloud-review-${id}`;

/** One question's field inside an ask's answer form, keyed by the QUESTION id so
 *  a flow can reach a question without counting controls. */
export const askFieldId = (questionId: string): string =>
	`ask-field-${questionId}`;

/** The trailing `Other` row of one question's answer form — the explicit
 *  free-text door (design §5.0, `docs/design/ask-nonblocking.md`: "the explicit
 *  free-text door is the trailing `Other` row on every non-secret question, with
 *  its own input"). Keyed by the question id like `askFieldId`, so a flow
 *  reaches the door of a named question rather than counting rows. */
export const askOtherId = (questionId: string): string =>
	`ask-other-${questionId}`;

/** The one-line chip that stands for an answered question while the keyboard is
 *  up on a multi-question ask; pressing it reopens that question. */
export const askSummaryChipId = (questionId: string): string =>
	`ask-summary-chip-${questionId}`;

/** The input the `Other` row opens. `ask-other-field-<qid>` sits inside the
 *  `ask-other-` family by construction, so a flow that addresses the door
 *  family also reaches its field. */
export const askOtherFieldId = (questionId: string): string =>
	`ask-other-field-${questionId}`;

/** The field of a question that has no options (the free-text door). Its own
 *  family beside `ask-other-field-`, because a flow that focuses "the second
 *  field of a multi-question ask" must reach it without guessing a coordinate. */
export const askAnswerFieldId = (questionId: string): string =>
	`ask-answer-field-${questionId}`;

/** One row of the todos panel, by its position in the list. */
export const todosRowId = (index: number): string => `todos-row-${index}`;

/** One row of the home's folder picker, by its position (default, recent, home,
 *  temp — `folderRows`). The rows are data (paths the daemon's spawn gate admits),
 *  so the screen cannot spell a stable id — the index is the one name a flow has. */
export const homeFolderRowId = (index: number): string =>
	`home-folder-row-${index}`;

/** One agent or team row of the identity picker. Names are the relay's slugs
 *  (`[a-z0-9-_]`), and an agent and a team may share one, so the kind is part of
 *  the id. A Recent repeat gets its own band prefix so one frame never names an
 *  id twice. */
export const homeIdentityRowId = (
	kind: "agent" | "team",
	name: string,
	band: "recent" | "main" = "main",
): string =>
	`home-identity-${band === "recent" ? "recent-" : ""}${kind}-${name}`;

/** One reason row of a waiting ask's dismissal (`moot` | `answered_in_chat`),
 *  keyed by the reason the wire carries so a flow picks one without counting
 *  rows. */
export const askDismissReasonId = (reason: string): string =>
	`ask-dismiss-reason-${reason}`;

/** One question of a multi-question ask: `ask-question-<n>-of-<total>`. */
export const askQuestionId = (index: number, total: number): string =>
	`ask-question-${index}-of-${total}`;

/** One answer option of an ask, by its position among the offered options. */
export const askOptionId = (index: number): string => `ask-option-${index}`;

/** The rendering modules call these builders rather than spelling a second copy
 * of the registered family prefix. Recipient identities survive sorting/paging;
 * gate and notification choices are keyed by their stable protocol values. */
export const teamBridgeGateId = (value: string): string =>
	`team-bridge-gate-${value}`;
export const teamBridgeConversationId = (value: string): string =>
	`team-bridge-conversation-${value}`;
export const teamBridgePersonId = (value: string): string =>
	`team-bridge-person-${value}`;
export const teamBridgeMentionId = (value: string): string =>
	`team-bridge-mention-${value}`;
export const teamBridgeChiefId = (value: string): string =>
	`team-bridge-chief-${value}`;
export const teamBridgeOrganizationId = (value: string): string =>
	`team-bridge-org-${value}`;
export const teamBridgeMessageId = (value: string): string =>
	`team-bridge-message-${value}`;
/** A root row's reply-thread control, keyed by the ROOT message id. */
export const teamBridgeReplyThreadOpenId = (value: string): string =>
	`team-bridge-reply-thread-open-${value}`;
/** The unread badge on that control (present only while the hub reports unread). */
export const teamBridgeReplyThreadUnreadId = (value: string): string =>
	`team-bridge-reply-thread-unread-${value}`;
/** Stable identity across recipient label, locale and state changes. */
export const teamBridgeDeliveryId = (
	message: string,
	endpoint: string,
): string =>
	`team-bridge-delivery-${encodeURIComponent(JSON.stringify([message, endpoint]))}`;
/** One labelled explanation action per message, not per recipient. */
export const teamBridgeDeliveryHelpId = (message: string): string =>
	`team-bridge-delivery-help-${encodeURIComponent(message)}`;
export const teamBridgeNotifyId = (value: string): string =>
	`team-bridge-notify-${value}`;
export const teamBridgeAttachmentChipId = (value: string): string =>
	`team-bridge-attachment-chip-${value}`;
export const teamBridgeAttachmentId = (value: string): string =>
	`team-bridge-attachment-${value}`;
export const teamBridgeAttachSourceId = (value: string): string =>
	`team-bridge-attach-source-${value}`;
/** Reuse the visible transcript row identity, never its response text. */
export const transcriptReportId = (rowId: string): string => `${rowId}-report`;
/** Position, not a private account ID, identifies the unblock control. */
export const teamBridgeUnblockId = (index: number): string =>
	`team-bridge-unblock-${index}`;
/** One row of the message-actions sheet, keyed by its action name. */
export const teamBridgeMessageActionId = (value: string): string =>
	`team-bridge-message-action-${value}`;
/** One Vault reference under a message. Keyed by message as well as item: the
 *  same item can be shared twice, and closing its sheet returns focus here. */
export const teamBridgeVaultChipId = (
	messageId: string,
	itemId: string,
): string => `team-bridge-vault-${messageId}-${itemId}`;
/* Emoji are keyed by their code points, so the id is plain ASCII that any
 *  test driver can type ("1f44d" for 👍). */
const emojiKey = (emoji: string): string =>
	Array.from(emoji, (c) => (c.codePointAt(0) ?? 0).toString(16)).join("-");
/** One reaction pill under a message. */
export const teamBridgeReactionPillId = (emoji: string): string =>
	`team-bridge-reaction-pill-${emojiKey(emoji)}`;
/** The painted face stays addressable separately from its larger touch box. */
export const teamBridgeReactionVisualId = (emoji: string): string =>
	`${teamBridgeReactionPillId(emoji)}-visual`;
/** Inert layout probes use the same code-point encoding as visible pills: raw
 * emoji in selectors are fragile for variation selectors, skin tones and ZWJ. */
export const teamBridgeReactionMeasureId = (emoji: string): string =>
	`team-bridge-reaction-measure-${emojiKey(emoji)}`;
/** One emoji cell of the sheet's quick-reaction row. */
export const teamBridgeQuickReactionId = (emoji: string): string =>
	`team-bridge-quick-reaction-${emojiKey(emoji)}`;
export const teamBridgeViewerId = (value: string): string =>
	`team-bridge-viewer-${value}`;
export const teamBridgeProfileOpenId = (value: string): string =>
	`team-bridge-profile-open-${value}`;
export const teamBridgeCrossingRequestId = (
	requestId: string,
	part?: string,
): string =>
	part
		? `team-bridge-crossing-request-${requestId}-${part}`
		: `team-bridge-crossing-request-${requestId}`;
export const teamBridgeCrossingOutboundId = (
	approvalId: string,
	part?: string,
): string =>
	part
		? `team-bridge-crossing-outbound-${approvalId}-${part}`
		: `team-bridge-crossing-outbound-${approvalId}`;
export const teamBridgeCrossingInboundId = (
	approvalId: string,
	part?: string,
): string =>
	part
		? `team-bridge-crossing-inbound-${approvalId}-${part}`
		: `team-bridge-crossing-inbound-${approvalId}`;

/* The community client's id-keyed rows (families above). Server ids only:
 * never a display name, so a selector survives a rename. */
export const communityRowId = (communityId: string): string =>
	`community-row-${communityId}`;
export const communityFeaturedId = (communityId: string): string =>
	`community-featured-${communityId}`;
export const communityChannelRowId = (channelId: string): string =>
	`community-channel-row-${channelId}`;
export const communityDmRowId = (conversationId: string): string =>
	`community-dm-row-${conversationId}`;
export const communityPersonId = (publicId: string): string =>
	`community-person-${publicId}`;
export const communityMessageId = (messageId: string): string =>
	`community-message-${messageId}`;
/** The author avatar of one message: the profile tap target (design D1/D5). */
export const communityAuthorId = (messageId: string): string =>
	`community-author-${messageId}`;
export const communityRequestId = (requestId: string, action: string): string =>
	`community-request-${requestId}-${action}`;
export const communityApprovalId = (
	approvalId: string,
	action: string,
): string => `community-approval-${approvalId}-${action}`;
export const communityReportCategoryId = (category: string): string =>
	`community-report-category-${category}`;

/* Radient Cloud dynamic row/option builders (call in JSX: testID={cloudSpeedOptionId(id)}). */
export const cloudSpeedOptionId = (mode: string): string =>
	`cloud-speed-${mode}`;
export const cloudMenuItemId = (key: string): string => `cloud-menu-${key}`;
export const cloudSettingsIdleId = (minutes: number): string =>
	`settings-cloud-idle-${minutes}`;
