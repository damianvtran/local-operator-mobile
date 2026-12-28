import { useNavigationContainerRef } from "expo-router";
import {
	ArrowRightLeft,
	CalendarClock,
	ChevronRight,
	CircleStop,
	FolderKanban,
	Gauge,
	History,
	Inbox,
	Library,
	type LucideIcon,
	MessageSquare,
	MessageSquarePlus,
	Pencil,
	Pin,
	PinOff,
	RotateCcw,
	Search,
	Settings,
	SquarePen,
	Tag,
	Trash2,
	X,
	Zap,
} from "lucide-react-native";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	AppState,
	FlatList,
	Platform,
	Pressable,
	RefreshControl,
	Text,
	TextInput,
	type TextStyle,
	View,
} from "react-native";
import {
	type CloudComputeMode,
	createCloudClient,
} from "@/connection/cloud-client";
import type { SessionSummary } from "@/contracts";
import { avatarRefOf } from "@/features/agent-avatar/agent-avatar";
import { ROW_AVATAR_PT } from "@/features/agent-avatar/agent-avatar-view";
import {
	DrawerComputerRow,
	switcherFocusReturn,
} from "@/features/auth/computer-entry-points";
import { useComputerSwitcher } from "@/features/auth/computer-switcher-sheet";
import {
	listStore,
	useConnection,
	useConnectionState,
	useListState,
	useLocaleFrame,
} from "@/features/auth/connection-provider";
import {
	type CloudMenuActionKind,
	type CloudMenuItem,
	cloudMenuItems,
	executeCloudMenuItem,
} from "@/features/cloud-session/cloud-menu-model";
import {
	bareCloudSessionId,
	cloudSummaryToSessionSummary,
	isCloudListRow,
} from "@/features/cloud-session/cloud-row-model";
import {
	cloudSessionListStore,
	selectFencedCloudSummaries,
} from "@/features/cloud-session/cloud-session-list";
import { selectCloudNewChatTarget } from "@/features/cloud-target/cloud-target-store";
import { useCloudCapacity } from "@/features/cloud-target/use-cloud-capacity";
import { libraryEnabled } from "@/features/library/library-model";
import {
	countLabel,
	notificationsEnabled,
} from "@/features/notifications/notifications-model";
import { NotificationsOffRow } from "@/features/notifications/notifications-off-row";
import { useLiveInboxBadge } from "@/features/session/ask-watch-live";
import { listRefreshing } from "@/features/sessions/list-refreshing";
import { SessionMoveSheet } from "@/features/sessions/move-sheet";
import {
	PANE_LOADING_BARS,
	type PaneLoadingVariant,
	paneLoadingVariant,
} from "@/features/sessions/pane-loading";
import { drawerListPill } from "@/features/sessions/pill-state";
import { prewarmSessionFromWarmCache } from "@/features/sessions/prewarm-session";
import {
	type RowMenuActionKey,
	rowMenuActions,
} from "@/features/sessions/row-menu";
import {
	createSearchEscape,
	type KeyEventTarget,
} from "@/features/sessions/search-escape";
import { sectionHeaderIndentPt } from "@/features/sessions/section-indent";
import { sessionTargetOf } from "@/features/sessions/session-navigation";
import {
	degradedNote,
	degradedShortNote,
	isRemoteRow,
	staleNote,
	staleShortNote,
	visiblePeers,
} from "@/features/sessions/session-projection";
import { SessionRow } from "@/features/sessions/session-row";
import {
	arrangeSidebar,
	DEFAULT_SIDEBAR_VIEW,
	drawnGroupBy,
	hiddenSectionCount,
	isEmptiedByView,
	isSectionGroup,
	type SidebarGroup,
	type SidebarSectionKey,
} from "@/features/sessions/sidebar-view";
import { SIDEBAR_SECTION_LABEL } from "@/features/sessions/sidebar-view-controls";
import { SidebarViewButton } from "@/features/sessions/sidebar-view-sheet";
import { canAssignSessionTags } from "@/features/sessions/tags";
import { SessionTagsSheet } from "@/features/sessions/tags-sheet";
import {
	currentRouteKey,
	type TopLevelTarget,
	useOpenTopLevel,
} from "@/features/sessions/top-level-navigation";
import { useSidebarView } from "@/features/sessions/use-sidebar-view";
import { useOptionalWorkspaceDrawer } from "@/features/sessions/workspace-drawer-context";
import { WorkspaceModeBar } from "@/features/sessions/workspace-mode-bar";
import { t } from "@/i18n";
import { drawerRows } from "@/state/drawer-reads";
import { useUiStore } from "@/state/ui-store";
import { TeamBridgeEntry } from "@/team-bridge/navigation";
import {
	CONTROL,
	cloudMenuItemId,
	EMPTY,
	REGION,
	ROLE,
	STATE_MARKER,
	SURFACE,
} from "@/ui/a11y";
import { useKeyboardAppearance, useTokenColor } from "@/ui/appearance";
import { Badge } from "@/ui/components/badge";
import { Banner } from "@/ui/components/banner";
import { Button } from "@/ui/components/button";
import { ConnectionPill } from "@/ui/components/connection-pill";
import { EmptyState } from "@/ui/components/empty-state";
import { IconButton } from "@/ui/components/icon-button";
import { sansTextWidthDp } from "@/ui/components/list-row-meta";
import { SectionHeader } from "@/ui/components/section-header";
import { Sheet } from "@/ui/components/sheet";
import { Skeleton } from "@/ui/components/skeleton";
import { DRAWER_PILL_ROW_CLASS } from "@/ui/components/status-pill-layout";
import { useComposedDir } from "@/ui/direction";
import { sidebarFooterScrolls, TOUCH_FLOOR, useLayout } from "@/ui/layout";
import { LARGE_TEXT_SCALE } from "@/ui/text-scale";
import { useTextScale } from "@/ui/text-scale-provider";
import { cx } from "@/ui/variants";

/**
 * The conversations pane: the sessions list, where it lives now.
 *
 * The list did not change its job when it moved behind the sidebar — it changed
 * its WIDTH and its neighbours. What carries over from F-5, and each is a
 * failure the shipped web client had to learn:
 *
 *  1. **One state mark per row, by precedence** (`session-projection.ts`), so a
 *     row that is both streaming and blocked shows the block.
 *  2. **The empty state is not a dead end.** It names the action and offers the
 *     one that changes the situation (start one, connect a computer, clear a
 *     search) — all three reachable from this pane, because the pane is the
 *     only list left.
 *  3. **Stale is not blank.** While the stream reconnects, the last known list
 *     stays under a sentence carrying its age. `degraded: ["sessions"]` is a
 *     DIFFERENT fact: the relay could not walk the catalogue, so the list is
 *     incomplete rather than old.
 *  4. **Sections** are the desktop's vocabulary (Pinned · Unread · Running · Today · Yesterday ·
 *     This week · Older). The old app's Active/Previous split retired with the
 *     move: two vocabularies for one list is the drift this repo's contract
 *     checks exist to stop, and the section ids in `ui/a11y` moved with it.
 *
 * The pane is rendered in two homes, and it is the same element in both: the
 * phone's temporary drawer (over the home, `conversations-drawer.tsx`) and the
 * tablet's docked pane (inside `SplitView`, `home.tsx`). The only difference is
 * `onClose`, which exists only where there is something to close.
 *
 * **The loading state is distinguishable from the empty state — and says so.**
 * The old list rendered three skeletons while its first frame was in flight,
 * but on a 320 pt phone the loading frame and the empty frame came out
 * byte-identical (R-2, measured by the design lane): the skeleton block is
 * short enough to be hidden under the header at that size, and BOTH states
 * lacked a marker, so neither the frame nor the machine could tell them apart.
 * Here the skeletons carry `sidebar/loading` in the DOM (a zero-size sibling),
 * the empty state carries `EMPTY.sessions`, and the two cannot be confused
 * again: a reader who has conversations arriving sees rows coming, not "No
 * sessions yet."
 */
export type ConversationsPaneProps = {
	/** Closes the drawer. Only the phone drawer passes it: the docked pane has
	 *  nothing to close, and a control that cannot work is this repo's oldest
	 *  anti-pattern. */
	onClose?: () => void;
	currentSessionId?: string;
	/** Called before any navigation (row tap, New chat, the footer's routes). The
	 *  drawer closes first, so a selection never leaves the panel covering the
	 *  screen it just opened; the docked pane has nothing to close and passes
	 *  nothing. */
	onNavigate?: () => void;
	/** The home's staging slot, handed back: closes the panel and focuses the
	 *  composer (the home owns the field, so only it can). */
	onNewChat?: () => void;
	/** The one honest sentence a dead deep link lands with (ADR 0006 § 6.6,
	 *  rendered by `app/(app)/conversations.tsx`). */
	notice?: string | null;
	/** The relay's own home directory, for shortening row paths. Owned by the
	 *  home screen (`directories()` is one read, and two readers of one datum is
	 *  how two labels drift). */
	homeDirectory?: string | null;
	/**
	 * The surface these rows sit on, handed to `ListRow` so a selected agent's
	 * badge ring matches what is actually behind the row.
	 *
	 * The list does not own its background: the same component renders inside the
	 * screen (`bg-surface`-free, `bg-elevated`-free — the screen's `bg-canvas`) and
	 * inside the phone drawer's panel (`bg-elevated`). Only the caller knows which, so a
	 * hardcoded ring was right in exactly one placement (agent review round 2, R2-2).
	 * Undefined leaves `ListRow`'s own default (the screen canvas) in place.
	 */
	/**
	 * When true, the caller (`WorkspaceDrawerProvider`) already rendered the
	 * top mode bar and `CONTROL.sidebarClose`, so this pane omits a duplicate
	 * close button on its search row. Defaults to false so standalone drawer
	 * renders without a `bridgeAdapter` still carry `CONTROL.sidebarClose`.
	 */
	hideCloseButton?: boolean;
	surfaceClassName?: string;
};

/**
 * The inbox count pill, on the Inbox destination's icon and on the "More" row.
 * One component so the two places cannot paint the count two ways; its text
 * scale is passed through because at 300 % the digits outgrow the fixed 16 pt
 * line box (D25).
 */
const RailCount = ({ count }: { count: number }) => {
	const { effectiveScale } = useTextScale();
	return (
		<View testID={CONTROL.sidebarNotificationsCount}>
			<Badge
				/* The app's one cap, as the home bell uses (R7-02/D21). */
				label={countLabel(count)}
				scale={effectiveScale}
				tone="warning"
				emphasis
				mono
				/* The destination's own name carries the count for assistive tech
				 *  ("Inbox, 3 unread"), so the pill is not announced a second time. */
				hidden={false}
			/>
		</View>
	);
};

/**
 * Shared workspace footer (computer switcher, Settings, Inbox/Past/Projects/
 * Schedules/Library rail + large-text "More" sheet). Extracted so both `Agents`
 * and `Team Bridge` drawer modes keep consistent workspace navigation at the
 * bottom of the panel, matching Desktop's `SidebarFoot` (`team-bridge-route-column.tsx`).
 */
export const WorkspaceSidebarFooter = ({
	onNavigate,
	hasModeHeader = false,
}: {
	onNavigate?: () => void;
	/** True when a labelled `WorkspaceModeBar` already sits at the top of this
	 *  panel (either the phone drawer with a `bridgeAdapter` or the docked
	 *  split pane with one), so the compact footer icon is not rendered a second time. */
	hasModeHeader?: boolean;
}) => {
	const openTopLevel = useOpenTopLevel();
	const capabilities = useListState((state) => state.capabilities);
	const inboxBlock = useListState((state) => state.notifications);
	const inboxCount = useLiveInboxBadge(inboxBlock);
	const go = (target: TopLevelTarget) => {
		onNavigate?.();
		openTopLevel(target);
	};

	return (
		<WorkspaceFooterView
			hasInbox={notificationsEnabled(capabilities)}
			hasLibrary={libraryEnabled(capabilities)}
			inboxCount={inboxCount}
			onSelect={(key) =>
				go({ name: key === "inbox" ? "notifications/index" : key })
			}
		>
			<View className="min-w-0 flex-1">
				<DrawerComputerRow
					testID={CONTROL.sidebarComputers}
					onNavigate={onNavigate}
				/>
			</View>
			{/* Team Bridge: a hub destination, never a relay capability, so it is
			 *  not capability-gated. Shown as a compact icon control ONLY when no
			 *  labelled `WorkspaceModeBar` sits at the top of the panel; inside
			 *  the drawer or split pane with `bridgeAdapter`, the mode bar owns
			 *  the labelled Agents / Team Bridge switch so we never duplicate an
			 *  unlabelled icon in the footer. */}
			{hasModeHeader ? null : (
				<TeamBridgeEntry variant="compact" onNavigate={onNavigate} />
			)}
			<IconButton
				accessibilityLabel={t("relay.chrome.drawer.settings")}
				onPress={() => go({ name: "settings" })}
				icon={({ color, size }) => <Settings color={color} size={size} />}
				testID={CONTROL.settingsButton}
			/>
		</WorkspaceFooterView>
	);
};

export type WorkspaceDestination =
	| "inbox"
	| "past"
	| "projects"
	| "schedules"
	| "library";

/** The computer switcher and navigation belong to the caller. A local workspace
 * can share the rail and its More sheet without subscribing to a live account. */
export function WorkspaceFooterView({
	children,
	hasInbox,
	hasLibrary,
	inboxCount,
	inboxLabel,
	onSelect,
	testIDs,
	width,
}: {
	children: ReactNode;
	hasInbox: boolean;
	hasLibrary: boolean;
	inboxCount: number | null;
	inboxLabel?: string;
	onSelect: (key: WorkspaceDestination) => void;
	testIDs?: Record<WorkspaceDestination, string>;
	/** A full-width screen knows its safe content width before first paint. */
	width?: number;
}) {
	const hasInboxCount = inboxCount !== null && inboxCount > 0;
	const [destinationsOpen, setDestinationsOpen] = useState(false);
	const destinationInk = useTokenColor("ink-muted");
	const { effectiveScale } = useTextScale();

	const destinations = [
		...(hasInbox
			? [
					{
						key: "inbox" as const,
						label: t("mobile.chrome.destination.inbox"),
						accessibilityLabel:
							inboxLabel ??
							(hasInboxCount
								? t("mobile.chrome.destination.inbox_count", {
										count: inboxCount ?? 0,
									})
								: t("mobile.chrome.destination.inbox")),
						Icon: Inbox,
						count: hasInboxCount ? inboxCount : null,
						testID: testIDs?.inbox ?? CONTROL.sidebarNotifications,
					},
				]
			: []),
		{
			key: "past",
			label: t("mobile.chrome.destination.past"),
			accessibilityLabel: t("relay.chrome.drawer.past"),
			Icon: History,
			count: null,
			testID: testIDs?.past ?? CONTROL.sidebarPast,
		},
		{
			key: "projects",
			label: t("relay.chrome.drawer.projects"),
			accessibilityLabel: t("relay.chrome.drawer.projects"),
			Icon: FolderKanban,
			count: null,
			testID: testIDs?.projects ?? CONTROL.sidebarProjects,
		},
		{
			key: "schedules",
			label: t("mobile.chrome.destination.schedules"),
			accessibilityLabel: t("mobile.chrome.destination.schedules"),
			Icon: CalendarClock,
			count: null,
			testID: testIDs?.schedules ?? CONTROL.sidebarSchedules,
		},
		...(hasLibrary
			? [
					{
						key: "library" as const,
						label: t("relay.chrome.drawer.library"),
						accessibilityLabel: t("relay.chrome.drawer.library"),
						Icon: Library,
						count: null,
						testID: testIDs?.library ?? CONTROL.sidebarLibrary,
					},
				]
			: []),
	] as const;
	// The rail's px-2 leaves 16 dp less than the safe column. Give a long
	// translation the same full rows as large text instead of clipping it.
	const slot =
		width === undefined ? undefined : (width - 16) / destinations.length;
	const largeText =
		effectiveScale > LARGE_TEXT_SCALE ||
		(slot !== undefined &&
			(slot < TOUCH_FLOOR ||
				destinations.some(
					(item) => sansTextWidthDp(item.label, effectiveScale) > slot,
				)));

	return (
		<>
			<View
				className="gap-2 border-t border-hairline px-2 pt-1 pb-2"
				testID={REGION.sidebarFooter}
			>
				{/* The workspace row sits ABOVE the destinations (design spec 2026-11-06
				 *  § 4): the destinations are the panel's bottom bar, at the edge the thumb
				 *  rests on, and the computer chip reads as the context the list above
				 *  belongs to rather than as a sixth destination.
				 *
				 *  `gap-2` (8 pt), not `gap-1`: the Inbox count rides 6 pt ABOVE its icon
				 *  (`top: -6` below), out of flow, and the slot's content grows to fill
				 *  it as text scales, so at worst the icon sits flush with the slot's top.
				 *  With a 4 pt gap the badge crossed the computer chip's outline (0.4 pt
				 *  at 100 % on iOS, 2 pt at 135 %; design round 1 D1); 8 pt keeps it
				 *  clear at every scale. `sidebar-footer.test.ts` pins the arithmetic. */}
				<View className="flex-row items-center gap-1">{children}</View>
				{largeText ? (
					/* Large type or a narrow column: one row instead of five clipped labels. */
					<Pressable
						accessibilityRole={ROLE.button}
						accessibilityLabel={t("relay.chrome.row.more")}
						accessibilityHint={t("mobile.chrome.destinations")}
						onPress={() => setDestinationsOpen(true)}
						testID={CONTROL.sidebarMore}
						className="flex-row items-center gap-3 px-2"
						style={{ minHeight: TOUCH_FLOOR }}
					>
						<Text
							className="min-w-0 flex-1 text-body-sm text-ink"
							numberOfLines={1}
						>
							{t("relay.chrome.row.more")}
						</Text>
						{hasInboxCount ? <RailCount count={inboxCount} /> : null}
						<ChevronRight size={18} color={destinationInk} aria-hidden />
					</Pressable>
				) : (
					<View className="flex-row" accessibilityRole="toolbar">
						{destinations.map((item) => (
							/* `gap-1`: the icon-to-label step is the scale's 4 pt, not
							 *  `gap-0.5`'s off-scale 2 pt (U-42); the touch-floor slot absorbs it. */
							<Pressable
								key={item.key}
								accessibilityRole={ROLE.button}
								accessibilityLabel={item.accessibilityLabel}
								onPress={() => onSelect(item.key)}
								testID={item.testID}
								className="min-w-0 flex-1 items-center justify-center gap-1"
								style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
							>
								<View>
									<item.Icon size={20} color={destinationInk} aria-hidden />
									{item.count !== null ? (
										/* The count on the ICON's corner (record §3): out of
										 *  flow, so it never shifts the label off the slot's
										 *  centre — the asymmetry D19–D23 spent four rounds on. */
										<View
											pointerEvents="none"
											className="absolute"
											style={{ top: -6, start: 12 }}
										>
											<RailCount count={item.count} />
										</View>
									) : null}
								</View>
								{/* `meta` (12 pt sans), not the mono label: the mono step's wide
								 *  advance cut "Projects"/"Schedules" to "Projec…" in a 65 pt slot
								 *  on the first web capture. */}
								<Text className="text-meta text-ink-muted" numberOfLines={1}>
									{item.label}
								</Text>
							</Pressable>
						))}
					</View>
				)}
			</View>

			{/* "More" at large text: the same destinations as the strip, as full
			 *  rows a 200 % label fits in. Closes before navigating, like every row
			 *  sheet here, so no sheet is left stacked under the next screen. */}
			<Sheet
				visible={destinationsOpen}
				onClose={() => setDestinationsOpen(false)}
				title={t("mobile.chrome.destinations")}
				testID={CONTROL.sidebarDestinationsSheet}
			>
				<View className="pb-4">
					{destinations.map((item) => (
						<Pressable
							key={item.key}
							testID={largeText ? testIDs?.[item.key] : undefined}
							accessibilityRole={ROLE.button}
							accessibilityLabel={item.accessibilityLabel}
							onPress={() => {
								setDestinationsOpen(false);
								onSelect(item.key);
							}}
							className="flex-row items-center gap-3 px-4"
							style={{ minHeight: TOUCH_FLOOR }}
						>
							<item.Icon size={20} color={destinationInk} aria-hidden />
							<Text className="min-w-0 flex-1 text-body text-ink">
								{item.accessibilityLabel === item.label
									? item.label
									: item.key === "inbox"
										? item.label
										: item.accessibilityLabel}
							</Text>
							{item.count !== null ? <RailCount count={item.count} /> : null}
						</Pressable>
					))}
				</View>
			</Sheet>
		</>
	);
}

/** The search field and its keyboard handling are shared. Its caller supplies
 * the actions: the live view options sheet owns a router and saved preferences. */
export function WorkspaceSearchRow({
	query,
	setQuery,
	fieldTestID,
	children,
}: {
	query: string;
	setQuery: (query: string) => void;
	fieldTestID: string;
	children: ReactNode;
}) {
	const destinationInk = useTokenColor("ink-muted");
	/* The header pill's field, focused by a tap anywhere on the capsule. */
	const searchField = useRef<TextInput | null>(null);
	const searchPlaceholderInk = useTokenColor("ink-dim");
	const keyboardAppearance = useKeyboardAppearance();
	const composedDir = useComposedDir();
	/* Escape: clear, then blur, then the drawer's (QA round 1, Q1). The
	 *  drawer's react-native-web `Modal` closes on a document keyup Escape, so
	 *  the keyup of an Escape the field already acted on is stopped by a
	 *  window capture listener (`search-escape.ts`). Read through a ref so the
	 *  handler and its listener stay one identity for the pane's life. */
	const queryRef = useRef(query);
	queryRef.current = query;
	const searchEscape = useMemo(
		() =>
			createSearchEscape({
				query: () => queryRef.current,
				clear: () => setQuery(""),
				blur: () => searchField.current?.blur(),
			}),
		[setQuery],
	);
	useEffect(() => {
		// Native has no document keyup; Android back stays the Modal's own.
		if (Platform.OS !== "web" || typeof window === "undefined") return;
		return searchEscape.guard(window as unknown as KeyEventTarget);
	}, [searchEscape]);
	return (
		<View className="flex-row items-center gap-1 px-2 py-1">
			{/* THE PILL IS THE FIELD (operator, TestFlight 906: "The typing in the
			 *  search is not in the part of the UI that is already the search bar,
			 *  it creates a second uglier looking bar"). It used to be a button that
			 *  toggled a second, labelled `Input` under the header. Now the text
			 *  input lives inside the pill — same `sunken` capsule, same touch-floor
			 *  height, same glyph and the same "Search" words as its placeholder —
			 *  so the reader types where they tapped and nothing appears below.
			 *
			 *  - The whole capsule focuses the field (`onPress`), so a tap on the
			 *    glyph or the padding still lands the caret; the outer Pressable is
			 *    not itself accessible, so a screen reader meets ONE control, the
			 *    field, named by `relay.chrome.list.search_label`.
			 *  - `×` appears only with text, clears it and keeps focus (the reader
			 *    is mid-search). Escape (web/hardware keyboard) clears first, then
			 *    blurs, and only an Escape on an empty, unfocused field closes the
			 *    drawer (`search-escape.ts`, Q1). Blurring KEEPS the query: the
			 *    filtered list is what they were looking for, and `×` or the empty
			 *    state's Clear search action undoes it.
			 *  - The empty field states the page's direction (`useComposedDir`) so
			 *    an RTL locale's placeholder sits on the right, as `Input` does. */}
			<Pressable
				accessible={false}
				onPress={() => searchField.current?.focus()}
				testID={CONTROL.sidebarSearch}
				/* `sunken`, the mode track's ground: `elevated` on the `elevated` panel
				 *  measured 1.00:1, so "Search" floated as bare text (design D10). */
				className="min-w-0 flex-1 flex-row items-center gap-2 rounded-full bg-sunken ps-3"
				style={{ minHeight: TOUCH_FLOOR }}
			>
				<Search size={18} color={destinationInk} aria-hidden />
				<TextInput
					ref={searchField}
					value={query}
					onChangeText={setQuery}
					placeholder={t("relay.chrome.list.search_open")}
					placeholderTextColor={searchPlaceholderInk}
					{...(query === "" ? composedDir : {})}
					accessibilityLabel={t("relay.chrome.list.search_label")}
					keyboardAppearance={keyboardAppearance}
					autoCapitalize="none"
					autoCorrect={false}
					returnKeyType="search"
					onKeyPress={(event) => {
						searchEscape.keyDown(event.nativeEvent.key);
					}}
					/* The pill's own box is the height; the field fills it so the
					 *  whole capsule is the caret target. No vertical padding: the
					 *  platform default would push the pill past the touch floor.
					 *  `web:outline-none` as `fieldClasses` does: the browser's square
					 *  focus ring drew a second box inside the capsule, and `px-1` keeps
					 *  the glyphs off the field's edge (design round 1, D3). */
					className="min-w-0 flex-1 px-1 text-body-sm text-ink web:outline-none"
					style={SEARCH_FIELD_STYLE}
					testID={fieldTestID}
				/>
				{query === "" ? (
					/* Keeps the trailing edge of the empty pill where it was (`px-3`). */
					<View className="w-3" />
				) : (
					<IconButton
						accessibilityLabel={t("mobile.chrome.clear_search")}
						onPress={() => {
							setQuery("");
							searchField.current?.focus();
						}}
						icon={({ color, size }) => <X color={color} size={size} />}
						size={16}
						testID={CONTROL.sidebarSearchClear}
					/>
				)}
			</Pressable>
			{children}
		</View>
	);
}

export const ConversationsPane = ({
	onClose,
	currentSessionId,
	onNavigate,
	onNewChat,
	notice,
	homeDirectory,
	hideCloseButton = false,
	surfaceClassName,
}: ConversationsPaneProps) => {
	const openTopLevel = useOpenTopLevel();
	const { refreshList, refreshingList, relay, busy, streamHealth, lastError } =
		useConnection();
	const showToast = useUiStore((state) => state.showToast);
	/* The New chat row's glyph, in the same ink as every other quiet control in
	 *  the panel — the icon ramp's `ink-muted`, not a decorative accent. */

	const navigation = useNavigationContainerRef();
	const generation = useListState((state) => state.connectionGeneration);
	const rawSessions = useListState((state) => state.sessions);
	const reads = useListState((state) => state.drawerReads);
	const localSessions = useMemo(
		() => drawerRows(rawSessions, reads),
		[rawSessions, reads],
	);
	const { radientAccountId, radientSignedIn, radientAccessToken } =
		useConnection();
	// Never bucket into a shared "radient-account" sentinel (Reviewer M4).
	const cloudAccountId =
		radientSignedIn && radientAccountId !== null ? radientAccountId : null;
	const cloudClient = useMemo(() => {
		const access = radientAccessToken;
		return createCloudClient({ accessToken: (opts) => access(opts) });
	}, [radientAccessToken]);
	const { cloudAvailable } = useCloudCapacity();
	const cloudSummaries = cloudSessionListStore((state) =>
		selectFencedCloudSummaries(state, {
			cloudAvailable,
			radientSignedIn,
			cloudAccountId,
		}),
	);
	/* Cloud rows belong to the Radient account, never to one tunnel's listStore.
	 * Merging before `arrangeSidebar` draws them in canonical sections (Pinned,
	 * Running, Today, Yesterday) alongside local and mesh rows. Selector fence
	 * above guarantees account B never renders account A rows on first commit.
	 * Poll only while app is active (MINOR 5) and back off on persistent 401. */
	useEffect(() => {
		if (!radientSignedIn) {
			cloudSessionListStore.getState().reset();
			return;
		}
	}, [radientSignedIn]);
	useEffect(() => {
		if (!cloudAvailable || !radientSignedIn || cloudAccountId === null) return;
		cloudSessionListStore.getState().setAccount(cloudAccountId);
		void cloudSessionListStore.getState().refresh(cloudClient, cloudAccountId);
		const appSub = AppState.addEventListener("change", (nextState) => {
			if (
				nextState === "active" &&
				!cloudSessionListStore.getState().authFailed
			) {
				void cloudSessionListStore
					.getState()
					.refresh(cloudClient, cloudAccountId);
			}
		});
		const timer = setInterval(() => {
			if (
				AppState.currentState === "background" ||
				cloudSessionListStore.getState().authFailed
			) {
				return;
			}
			void cloudSessionListStore
				.getState()
				.refresh(cloudClient, cloudAccountId);
		}, 20_000);
		return () => {
			appSub.remove();
			clearInterval(timer);
		};
	}, [cloudAvailable, radientSignedIn, cloudAccountId, cloudClient]);
	const sessions = useMemo(() => {
		const local = localSessions.filter((row) => !isCloudListRow(row));
		if (!cloudAvailable) return local;
		return [
			...local,
			...cloudSummaries.map((summary) => cloudSummaryToSessionSummary(summary)),
		];
	}, [localSessions, cloudSummaries, cloudAvailable]);
	const degraded = useListState((state) => state.degraded);
	/* NARROW SUBSCRIPTIONS (perf audit P11). `frameCount` and `lastFrameAt`
	 *  change on EVERY list frame, and subscribing to them re-rendered this
	 *  whole pane — header, footer, sheets and list shell — per frame for two
	 *  facts that almost never change: "has any frame arrived" and "how old is
	 *  the frame we are showing while STALE" (a fresh frame clears `stale`, and
	 *  `staleNote` answers null without it, so the timestamp is only read while
	 *  the flag is up). The selectors return exactly those, so zustand's
	 *  identity check skips the pane on an ordinary frame. */
	const anyFrame = useListState((state) => state.frameCount > 0);
	const stale = useListState((state) => state.stale);
	const lastFrameAt = useListState((state) =>
		state.stale ? state.lastFrameAt : null,
	);
	/* Boolean selector, never `liveFrameAt` itself (P11): the timestamp moves on
	 *  every live frame, while "has ANY live frame landed yet" flips at most once
	 *  per route. The drawer uses it to tell a cached paint that is still awaiting
	 *  its first live seed apart from a confirmed-live list. */
	const hasLiveFrame = useListState((state) => state.liveFrameAt !== null);
	const capabilities = useListState((state) => state.capabilities);
	const route = useConnectionState((state) => state.route);
	/* The resolved language, subscribed so a config frame re-renders this pane;
	 *  see the `items` memo below for why it is also a dependency there. */
	const language = useLocaleFrame();
	const destinationInk = useTokenColor("ink-muted");
	const workspaceDrawer = useOptionalWorkspaceDrawer();
	const dockedBridgeAdapter = !onClose
		? workspaceDrawer?.bridgeAdapter
		: undefined;
	const dockedMode = dockedBridgeAdapter
		? (workspaceDrawer?.mode ?? "agents")
		: "agents";

	const [query, setQuery] = useState("");
	const [menuTarget, setMenuTarget] = useState<SessionSummary | null>(null);
	/* The move/offload sheet's subject. A REMOTE row's tap opens it directly
	 *  (that IS its detail affordance — there is no local session screen for
	 *  another device's conversation); a local row reaches it through the
	 *  long-press menu. */
	const [moveTarget, setMoveTarget] = useState<SessionSummary | null>(null);
	/* The tags sheet's subject. The row is kept FRESH from the list frames below:
	 *  its `tags`/`primary` are the authoritative assignment, and a snapshot taken
	 *  at open time would keep painting the pre-write state after the relay spoke. */
	const [tagTarget, setTagTarget] = useState<SessionSummary | null>(null);
	useEffect(() => {
		if (tagTarget === null) return;
		const fresh = sessions.find(
			(session) => session.session_id === tagTarget.session_id,
		);
		if (fresh !== undefined && fresh !== tagTarget) setTagTarget(fresh);
	}, [sessions, tagTarget]);

	/* The tag routes are optional on the wire: absence is an older relay, never
	 *  "available". The one comparison lives in `canAssignSessionTags`. */
	const tagsAssignable = canAssignSessionTags(capabilities);

	/* The devices the LOADED LIST reveals — the whole destination catalogue the
	 *  phone has today (`visiblePeers` states the gap). Computed from the
	 *  UNFILTERED list: a search that hides a row must not hide a destination.
	 *  `language` is a TRIGGER: an unnamed peer's label is a translated fallback
	 *  (`remoteDeviceLabel`), so a language frame must rebuild it. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: the peers' fallback labels read the locale live (see above)
	const peers = useMemo(() => visiblePeers(sessions), [sessions, language]);

	const routed = route !== null;

	/* The clock the relative times are read against, ticking once a minute: the
	 * pane's finest unit is a minute ("59 min"), so a faster tick repaints
	 * nothing and a slower one lets "now" sit on a row for two minutes. The
	 * desktop's own cadence. */
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const tick = () => setNow(Date.now());
		const timer = setInterval(tick, 60_000);
		// Suspended screens can cross midnight or change time zones entirely.
		const listener = AppState.addEventListener("change", (state) => {
			if (state === "active") tick();
		});
		return () => {
			clearInterval(timer);
			listener.remove();
		};
	}, []);

	const { effectiveScale } = useTextScale();
	const largeText = effectiveScale > LARGE_TEXT_SCALE;
	/* Large text counts here because the routes grow with it: at 200 % on a
	 *  320 × 568 pane the pinned footer left the list 60 pt and the first session
	 *  row — the only thing that tells `ended` from `populated` — was entirely
	 *  below the fold (`S15` refused the capture on 2026-10-27). The number of
	 *  destinations comes from the relay's own flags, so an older relay with fewer
	 *  routes keeps the pinned footer it has always had (R7-01). */
	/* The footer is two compact rows now (record §3), whatever the relay
	 *  advertises; at large text the strip is ONE "More" row. The floor helper
	 *  counts destination ROWS, so the pinned footer is charged as the rows it is.
	 *  Team Bridge adds a third, always-shown row above the strip: a hub
	 *  destination, not a relay capability, so it is charged unconditionally and its
	 *  caption (which wraps) is never hidden by a relay that advertises less.
	 *  Two and three both sit under the helper's five-route threshold, so this
	 *  documents the merged footer without moving the floor main measured. */
	const pinnedRoutes = 3;
	const layout = useLayout();
	const scrollFooter = sidebarFooterScrolls(layout, {
		largeText,
		routes: pinnedRoutes,
	});

	const { open: openComputerSwitcher } = useComputerSwitcher();

	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (needle.length === 0) return sessions;
		return sessions.filter(
			(session) =>
				session.conversation_name.toLowerCase().includes(needle) ||
				session.cwd.toLowerCase().includes(needle) ||
				session.session_id.toLowerCase().includes(needle),
		);
	}, [query, sessions]);

	/* The desktop's arrangement (TestFlight 906): the reader's order, grouping and
	 *  clock, applied to the search's result — `sidebar-view.ts` owns every rule. */
	const { view: sidebarView, setView: setSidebarView } = useSidebarView();
	/* The tag grouping's group order is the registry's own (`GET /api/tags`), so
	 *  the pane reads the catalogue while that grouping is on screen — the same
	 *  read the tags sheet makes, keyed the same way on the connection's
	 *  identity so an incidental render does not re-fetch it. Nothing WAITS on
	 *  this read: `arrangeSidebar` falls back to first-seen order while it is in
	 *  flight or failed, and a tag it never names still gets a group. */
	const drawnGrouping = drawnGroupBy(sidebarView, tagsAssignable);
	const [tagOrder, setTagOrder] = useState<readonly string[] | undefined>(
		undefined,
	);
	const connectionIdentity = useConnectionState(
		(state) => `${state.phase}:${state.revision}`,
	);
	const relayRef = useRef(relay);
	relayRef.current = relay;
	useEffect(() => {
		/* `connectionIdentity` is a TRIGGER, not a value this body reads: a new
		 *  route or a phase change is "a new relay, re-read its catalogue". */
		void connectionIdentity;
		if (drawnGrouping !== "tag") return;
		const client = relayRef.current();
		if (client === null) return;
		let cancelled = false;
		client
			.tags()
			.then((answer) => {
				if (cancelled) return;
				setTagOrder(
					[...answer.tags]
						.sort((a, b) => a.order - b.order)
						.map((tag) => tag.id),
				);
			})
			.catch(() => {
				// First-seen order is the fallback; the list never blocks on this.
				if (!cancelled) setTagOrder(undefined);
			});
		return () => {
			cancelled = true;
		};
	}, [drawnGrouping, connectionIdentity]);
	const groups = useMemo(
		() =>
			arrangeSidebar(filtered, sidebarView, now, {
				tagsAvailable: tagsAssignable,
				tagOrder,
			}),
		[filtered, sidebarView, now, tagsAssignable, tagOrder],
	);
	/* `language` is a dependency because these items hold RENDERED COPY: each
	 *  section header's label is a `t()` reading taken inside `buildItems`, at call
	 *  time. The subscription re-renders the pane on a language frame, and the
	 *  dependency makes the memo re-run; without both, the headers kept the old
	 *  language until the minute tick moved `groups` (PR #302 design D2). biome
	 *  cannot see the link — the body never mentions `language` — so it is a
	 *  TRIGGER, silenced with this reason as `home.tsx` does. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: the header labels read the locale live, so it must re-run the memo (see above)
	const items = useMemo(() => buildItems(groups), [groups, language]);
	/* The view's own explanations (PR #255 review round 1). `emptiedByView`: rows
	 *  exist but the view draws none, which must not read "No sessions yet" (M1).
	 *  `hiddenSections`: the desktop's quiet "N sections hidden" line, so a
	 *  section switched off in Settings does not just vanish (D2). Both read the
	 *  search's result, so a search that matched nothing keeps its own state. */
	const emptiedByView = isEmptiedByView(filtered, groups);
	const hiddenSections = hiddenSectionCount(sidebarView, tagsAssignable);
	/* Does any row in THIS list draw a picture? Then every row reserves the picture's
	 *  width for its title, so the list's titles share one left edge instead of
	 *  stepping in and out between pictured and plain rows (design review round 1,
	 *  D4 / agent review round 1, R2). Decided from the WIRE (`avatar_sha256`), not
	 *  from which pictures resolved: a row whose digest the relay 404s still reserves,
	 *  so the column does not move when a picture loads, fails or is removed. */
	const anyRowPictured = useMemo(
		() =>
			items.some(
				(item) => item.kind === "row" && avatarRefOf(item.session) !== null,
			),
		[items],
	);

	const degradedMessage = degradedNote(degraded);
	const staleMessage = staleNote({ stale, lastFrameAt });
	const staleShortMessage = staleShortNote({ stale, lastFrameAt });
	/* One pill decision for the row and the in-list line below it (`pill-state.ts`):
	 *  active fetching (manual `refreshList`, or connecting / awaiting the list
	 *  seed with an unconfirmed list) shows a spinner + `Updating…`; a stalled
	 *  stale stream keeps its static age sentence; a stopped loop's `offline`
	 *  still outranks `stale` (PR #301 D1/D2). */
	const listPill = drawerListPill({
		routed,
		health: streamHealth,
		stale,
		hasLiveFrame,
		stopped: lastError !== null,
		refreshing: refreshingList,
		largeText,
		hasStaleMessage: staleMessage !== null,
	});
	const inListStale = listPill.inListStale;
	// `t()` reads the locale live; `language` above keeps this render subscribed.
	const pillMessage =
		listPill.message === "updating"
			? t("mobile.sidebar.updating")
			: listPill.message === "stale"
				? (staleMessage ?? undefined)
				: undefined;
	const waiting = !anyFrame && !loadFailed(streamHealth);
	const hasRoute = sessions.length > 0 || anyFrame;
	/* The header's New chat row yields while the empty state owns the screen
	 * (design D6): two "New chat" actions inside one 264 pt panel, and the CTA
	 * at the point of need — the empty state's own action, the one the flows
	 * press (`sessions-new-action`) — is the one that stays. All three terms are
	 * load-bearing (`sessions.length === 0` included — without it the row left a
	 * POPULATED list, caught on a rendered frame). Loading, search-empty and
	 * no-route keep it (their CTAs are different actions, not duplicates). */
	const noSessionsYet =
		!waiting && query.trim().length === 0 && hasRoute && sessions.length === 0;

	const onRefresh = useMemo(
		() => () => {
			void refreshList();
		},
		[refreshList],
	);

	const togglePin = async (session: SessionSummary) => {
		if (isCloudListRow(session)) {
			if (cloudAccountId === null) return;
			const sid = bareCloudSessionId(session.session_id);
			try {
				const result = await cloudClient.patchSession(sid, {
					pinned: !session.pinned,
				});
				cloudSessionListStore.getState().upsertRow(cloudAccountId, result);
				showToast(
					result.pinned
						? t("mobile.sidebar.pin_toast_pinned")
						: t("mobile.sidebar.pin_toast_unpinned"),
				);
			} catch {
				showToast(t("mobile.sidebar.pin_error"), "danger");
			}
			return;
		}
		const client = relay();
		if (!client) return;
		try {
			/* The relay answers with the state it READ BACK, not the state asked
			 * for, so the toast reports the relay's answer. */
			const result = await client.pin(session.session_id, !session.pinned);
			showToast(
				result.pinned
					? t("mobile.sidebar.pin_toast_pinned")
					: t("mobile.sidebar.pin_toast_unpinned"),
			);
			await refreshList();
		} catch {
			showToast(t("mobile.sidebar.pin_error"), "danger");
		}
	};

	const openSession = (session: SessionSummary) => {
		// Selecting the current chat is a dismissal, not a duplicate route that
		// remounts its input. Other selections switch directly, without Home.
		const rowRouteId = isCloudListRow(session)
			? bareCloudSessionId(session.session_id)
			: session.session_id;
		const routeKey =
			rowRouteId === currentSessionId
				? currentRouteKey(navigation)
				: openTopLevel(sessionTargetOf(session));
		if (!isCloudListRow(session)) {
			listStore.getState().beginDrawerVisit(session, routeKey, generation);
		}
		onNavigate?.();
	};

	/* Viewing does not transfer ownership. Both kinds use the ordinary relay
	 * conversation route; remote recall stays an explicit long-press action. */
	const activate = (session: SessionSummary) => {
		openSession(session);
	};

	/* STABLE ROW CALLBACKS (perf audit P11). `activate` closes over the router,
	 *  the current session and `onNavigate`, so it is a new function every
	 *  render; handed to a row it would defeat `memo(SessionRow)`. The ref holds
	 *  the latest pair and the two callbacks the rows receive never change
	 *  identity. Written in an effect-free assignment on purpose: the handlers
	 *  only run from a press, long after this render committed. */
	const rowHandlers = useRef({ activate, setMenuTarget, setMoveTarget });
	rowHandlers.current = { activate, setMenuTarget, setMoveTarget };
	const onRowActivate = useCallback(
		(session: SessionSummary) => rowHandlers.current.activate(session),
		[],
	);
	const onRowPressIn = useCallback((session: SessionSummary) => {
		if (isCloudListRow(session)) return;
		prewarmSessionFromWarmCache(session.session_id);
	}, []);
	const onRowLongPress = useCallback((session: SessionSummary) => {
		if (isRemoteRow(session)) rowHandlers.current.setMoveTarget(session);
		else rowHandlers.current.setMenuTarget(session);
	}, []);
	/* Hoisted so the list's cells keep ONE `renderItem` across pane renders;
	 *  its dependencies are the row props that are not per-session. */
	const renderItem = useCallback(
		({ item }: { item: Item }) =>
			item.kind === "header" ? (
				/* The ROW owns the gutter (design D8): the list has no padding of its
				 *  own, so a header carries the same 16 pt the rows' `px-4` does —
				 *  and then the rows' indicator slot, so the heading starts on the
				 *  title column and the dots hang in the gutter beside it. */
				<View className="px-4">
					<View
						style={{
							paddingStart: sectionHeaderIndentPt(
								anyRowPictured ? ROW_AVATAR_PT : undefined,
							),
						}}
					>
						{item.composed === true ? (
							<TagGroupHeader
								label={item.label}
								accessibilityLabel={item.accessibilityLabel ?? item.label}
							/>
						) : (
							<SectionHeader
								label={item.label}
								testID={item.testID}
								accessibilityLabel={item.accessibilityLabel}
							/>
						)}
					</View>
				</View>
			) : item.kind === "divider" ? (
				/* A hairline inside the row gutter, not a heading: `In one list` stays one
				 *  list, the reader just sees where the pins end (design D1). Decorative —
				 *  each row already announces itself. */
				<View
					className="mx-4 my-1 h-px bg-hairline"
					aria-hidden
					testID={REGION.sidebarPinnedDivider}
				/>
			) : (
				<SessionRow
					session={item.session}
					section={item.section}
					selected={
						(isCloudListRow(item.session)
							? bareCloudSessionId(item.session.session_id)
							: item.session.session_id) === currentSessionId
					}
					now={now}
					basis={sidebarView.basis}
					reserveLeading={anyRowPictured}
					surfaceClassName={surfaceClassName}
					homeDirectory={homeDirectory}
					tagsAssignable={tagsAssignable}
					showTags={sidebarView.showTags}
					onActivate={onRowActivate}
					onPressIn={onRowPressIn}
					onLongPress={onRowLongPress}
				/>
			),
		[
			anyRowPictured,
			currentSessionId,
			homeDirectory,
			now,
			onRowActivate,
			onRowPressIn,
			onRowLongPress,
			sidebarView.basis,
			sidebarView.showTags,
			surfaceClassName,
			tagsAssignable,
		],
	);

	/* THE FOOTER (record §3): conversations first, everything else in two compact
	 *  rows. It was five full-width centred buttons plus the computer row — 328 pt
	 *  of an 874 pt panel, leaving ~4.5 conversation rows (D-B1, TestFlight 365).
	 *
	 *  The DESTINATIONS STRIP (the touch floor, 44/48 pt; was 52): equal slots, each a
	 *  20 pt icon over a 12 pt label (≈ 41 pt of content, so the floor holds it) — Inbox (with its count on the icon), Past, Projects,
	 *  Schedules, Library. Capability-gated slots disappear and the strip re-flows.
	 *  At large text the labels cannot fit five across, so the strip becomes ONE
	 *  "More" row that opens a sheet listing the same destinations — a label is
	 *  never dropped silently.
	 *
	 *  The WORKSPACE ROW (44 pt), ABOVE the strip: the computer in use (the ONE
	 *  switcher — the header's duplicate is gone, D-B2) and the Settings gear, moved
	 *  from the home header. Total ≈ 44 + 44 + 4 + 12 = 104 pt on iOS, so the strip
	 *  is a bottom bar rather than a stack of large buttons ("a bunch of large
	 *  buttons taking up space", the operator, build 453).
	 *
	 *  Short landscape still scrolls the footer WITH the list (`scrollFooter`). It
	 *  used to carry a -16 margin there to cancel the list's `px-4`; the list has
	 *  no padding since design D8, so it needs none. */
	const hasModeHeader = Boolean(onClose || dockedBridgeAdapter);
	const footer = (
		<WorkspaceSidebarFooter
			onNavigate={onNavigate}
			hasModeHeader={hasModeHeader}
		/>
	);

	if (dockedBridgeAdapter && dockedMode === "team-bridge") {
		return (
			<View className="flex-1" style={{ paddingTop: 0 }}>
				<WorkspaceModeBar
					mode={dockedMode}
					onSelectMode={(next) => workspaceDrawer?.selectMode(next)}
					bridgeBadge={dockedBridgeAdapter.bridgeBadge}
				/>
				{dockedBridgeAdapter.bridgePane({
					onNavigate: onNavigate ?? (() => undefined),
				})}
				{/* The workspace footer (computer switcher, Settings, Inbox/Past/
				 *  Projects/Schedules/Library) belongs to the PANEL, not to the
				 *  Agents mode: dropping it here left a docked split view in Team
				 *  Bridge mode with no way to Settings or the destinations short of
				 *  switching modes first (review R1-1). The bridge pane owns its own
				 *  scroll, so the footer always pins below it — without the
				 *  short-landscape negative margin, which only cancels the
				 *  conversation list's px-4 and has no list to cancel here. */}
				<WorkspaceSidebarFooter
					onNavigate={onNavigate}
					hasModeHeader={hasModeHeader}
				/>
			</View>
		);
	}

	return (
		<View className="flex-1" style={{ paddingTop: 0 }}>
			{dockedBridgeAdapter ? (
				<WorkspaceModeBar
					mode={dockedMode}
					onSelectMode={(next) => workspaceDrawer?.selectMode(next)}
					bridgeBadge={dockedBridgeAdapter.bridgeBadge}
				/>
			) : null}
			{/* ---- the header row (record §2.5): search pill · new chat · close ----
			 *  The touch floor plus `py-1` (52/56 pt; was a fixed 60): its children are
			 *  all touch-floor controls, so the extra 8 pt of a fixed 60 was air the
			 *  list could use (spec 2026-11-06 § 4, "better use of vertical space"). The computer switcher that sat here was the panel's SECOND
			 *  switcher (D-B2) — the footer's workspace row is the one — and the 56 pt
			 *  full-bleed "New chat" row below it is now the square-pen button, so the
			 *  list starts ~112 pt higher. The brand mark left too: the panel is for
			 *  conversations, and the home already carries the identity. */}
			<WorkspaceSearchRow
				query={query}
				setQuery={setQuery}
				fieldTestID={CONTROL.sidebarSearchField}
			>
				{/* Hidden while the empty state's own "New chat" is on screen — the
				 *  same no-duplicate rule the old full-bleed row followed
				 *  (`noSessionsYet`). */}
				{noSessionsYet ? null : (
					<IconButton
						accessibilityLabel={t("mobile.chrome.new_chat")}
						onPress={() => {
							onNavigate?.();
							onNewChat?.();
						}}
						icon={({ color, size }) => <SquarePen color={color} size={size} />}
						size={22}
						testID={CONTROL.sidebarNewChat}
					/>
				)}
				<SidebarViewButton onNavigate={onNavigate} />
				{onClose && !hideCloseButton ? (
					<IconButton
						accessibilityLabel={t("mobile.chrome.close_conversations")}
						onPress={onClose}
						icon={({ color, size }) => <X color={color} size={size} />}
						testID={CONTROL.sidebarClose}
					/>
				) : null}
			</WorkspaceSearchRow>

			{notice ? (
				<View className="px-4 pb-1">
					<Text
						className="text-body-sm text-ink-muted"
						testID={SURFACE.sidebarNotice}
					>
						{notice}
					</Text>
				</View>
			) : null}

			{/* The connection pill belongs ABOVE the list, not inside it: inside,
			 *  it was a scrolling header whose box ended up under the footer at
			 *  200 % on a 320 pt phone (U-08, measured 8 pt into the New session
			 *  button). As a sibling of the list and the footer the three cannot
			 *  overlap by construction. It appears only when it has something to
			 *  say: a permanent "Connected" dot is furniture the eye skips. */}
			{listPill.state !== null ? (
				/* `min-w-0` + `singleLine`: on an iPhone the pill ran past the drawer's
				 *  right edge ("Not answering", Sherman's report via Aida). One
				 *  tail-truncated line, capped at this line by the pill's own
				 *  `maxWidth: 100%`, keeps it inside the pane at any text size; the
				 *  whole message stays the accessible name. `drawerPillFit` is the
				 *  rule, `status-pill-layout.test.ts` checks it at 320 pt / 200 %. */
				<View className={DRAWER_PILL_ROW_CLASS}>
					<ConnectionPill
						state={listPill.state}
						message={pillMessage}
						spinner={listPill.spinner}
						singleLine
					/>
				</View>
			) : null}

			{degradedMessage ? (
				<View className="px-4 pt-2">
					<Banner
						tone="warning"
						/* A listing the relay could not walk is the state where the reader
						 *  most needs rows on screen. The long sentences run 73–80
						 *  characters; at large text the SHORT sentence renders instead —
						 *  complete in itself (so a screen reader loses nothing) and the
						 *  D29 fix: a warning naming neither cause nor consequence at the
						 *  one text size where it most needs spelling out. NO `maxLines`:
						 *  the 2-line cap was sized for the full-width 320 pt list, and in
						 *  the 264 pt drawer at 200 % the message column fits ~10
						 *  characters a line, so the cap cut "Some rows may be missing." to
						 *  "Some rows may be …" — the consequence word, gone (U-04/U-07
						 *  measured: content 122 px in the 81 px two-line box; PR #34
						 *  review round 2). The short sentence, painted whole, is the
						 *  bound now: 3 lines at 264 pt / 200 %, against the 260 pt band
						 *  the long copy once ate (Q4-2). */
						message={largeText ? degradedShortNote(degraded) : degradedMessage}
						testID={CONTROL.sessionsDegradedBanner}
					/>
				</View>
			) : null}

			{/* A denied notification permission's nudge (self-contained; renders
			 *  nothing unless due — `notifications/denied-nudge.ts`). */}
			<NotificationsOffRow />

			<FlatList
				className="flex-1"
				accessibilityRole="none"
				testID={REGION.sidebarList}
				/* A focused search field (the header pill) can keep a native keyboard open. The footer now
				 * shares this scroller: handled taps must reach its navigation buttons
				 * instead of being consumed solely to dismiss that keyboard. */
				keyboardShouldPersistTaps="handled"
				/* No horizontal padding: each row's own `px-4` is the gutter, so its
				 *  pressed and selected fills run to the panel edges (the iOS list
				 *  idiom). With the list ALSO padded `px-4` the gutter was doubled —
				 *  headers at x 17, titles at 57 and the time 33 pt from the trailing
				 *  edge on Ola's 430 pt drawer (TestFlight 883, design D8); now 16, 40
				 *  and 16. Headers, the stale line and the empty state pad themselves. */
				contentContainerClassName="grow"
				ListFooterComponent={scrollFooter ? footer : null}
				data={items}
				keyExtractor={itemKey}
				refreshControl={
					<RefreshControl
						/* Not `busy` alone: a live route can still be awaiting startup
						 *  admission (`list-refreshing.ts`, PR #327 review m1). `refreshingList`
						 *  adds the case `busy && !connected` hides: a manual refresh on an
						 *  already-connected route must still turn the pull spinner. */
						refreshing={
							listRefreshing({
								busy,
								connected: routed && relay() !== null,
							}) || refreshingList
						}
						onRefresh={onRefresh}
					/>
				}
				ListHeaderComponent={
					inListStale || (hiddenSections > 0 && !emptiedByView) ? (
						<View className="gap-1 px-4 pt-2">
							{inListStale ? (
								<Text
									className="text-body-sm text-ink-dim"
									numberOfLines={largeText ? 1 : undefined}
									testID={STATE_MARKER.sidebar.stale}
								>
									{largeText ? staleShortMessage : staleMessage}
								</Text>
							) : null}
							{/* A sentence, not a badge (the desktop's reasoning in
							 *  `chat-sidebar-view-menu.tsx`): the count is not a thing to act
							 *  on, it is the reason the list looks short. Withheld when the
							 *  view emptied the list — that state says it, with a reset. */}
							{hiddenSections > 0 && !emptiedByView ? (
								<Text
									className="text-body-sm text-ink-dim"
									testID={REGION.sidebarHiddenSections}
								>
									{t("mobile.sidebar.hidden_sections", {
										count: hiddenSections,
									})}
								</Text>
							) : null}
						</View>
					) : null
				}
				renderItem={renderItem}
				ListEmptyComponent={
					/* `flex-1` only while the empty state FITS. The pane's list owns its
					 *  own box (header, pill, New chat and footer are siblings), and when
					 *  the empty content is taller than the remainder a flexbox
					 *  `justify-center` overflows BOTH directions, riding up over the
					 *  header it sits under — the measured U-08 at 320 pt. At large text
					 *  the wrapper stops growing and the content flows naturally. */
					<View className={largeText ? "flex-none px-4" : "flex-1 px-4"}>
						<PaneEmpty
							cloudAvailable={cloudAvailable}
							emptiedByView={emptiedByView}
							onResetView={() => setSidebarView(DEFAULT_SIDEBAR_VIEW)}
							waiting={routed && waiting}
							loadingVariant={paneLoadingVariant(layout, {
								largeText,
								routes: pinnedRoutes,
							})}
							hasRoute={hasRoute}
							query={query}
							onClearSearch={() => setQuery("")}
							onNew={() => {
								onNavigate?.();
								onNewChat?.();
							}}
							onConnect={() => {
								onNavigate?.();
								// Both name controls choose a computer; management remains in Settings.
								openComputerSwitcher({
									returnFocusTestID: switcherFocusReturn(
										layout.split,
										CONTROL.sessionsConnectAction,
									),
								});
							}}
						/>
					</View>
				}
			/>

			{scrollFooter ? null : footer}

			{/* Long-press rather than a swipe: the same action, a gesture a reader
			 *  discovers by trying it, and a sheet that names what it is about to
			 *  do. Rendered by the PANE, not the drawer, so it is present in the
			 *  docked pane too; the Sheet is its own Modal, so it stacks over the
			 *  drawer's — the platform's own ordering, no z-index arithmetic. */}
			<Sheet
				visible={menuTarget !== null}
				onClose={() => setMenuTarget(null)}
				title={menuTarget?.conversation_name.trim() || "untitled"}
				/* The id is the STATE's marker, not decoration: a held press is the only
				 *  way to reach this sheet, and `S15/menu-open` asserts it from a frame
				 *  (round 3, R14). */
				testID={SURFACE.sessionMenuSheet}
			>
				{menuTarget !== null && isCloudListRow(menuTarget) ? (
					<CloudMenuBody
						row={menuTarget}
						accountId={cloudAccountId}
						ink={destinationInk}
						onClose={() => setMenuTarget(null)}
						onOpen={() => openSession(menuTarget)}
						onNewDraft={(mode) => {
							selectCloudNewChatTarget(mode);
							openTopLevel({ name: "index" });
						}}
						onToast={(msg, kind) => showToast(msg, kind)}
						onRefresh={() =>
							cloudAccountId === null
								? Promise.resolve()
								: cloudSessionListStore
										.getState()
										.refresh(cloudClient, cloudAccountId)
						}
						client={cloudClient}
					/>
				) : (
					<View className="pb-4">
						{/*
						 * RECORDED, NOT FIXED (review round 4, U4): this sheet is the only route
						 * to `Pin to the top`, and a held press is the only way to reach the
						 * sheet — the row itself is a focusable button whose Enter opens the
						 * session, and nothing advertises the hold. So the action has no
						 * non-touch route today, for a keyboard or switch-control reader. The
						 * follow-up is an accessibility action on the row (or a visible affordance
						 * beside the timestamp), which is a pane-wide change rather than a fix to
						 * this sheet; recorded here because the alternative is that the next
						 * reader re-derives it from the frames.
						 *
						 * An ACTION LIST, not a button stack (`row-menu.ts`): `Open` was the
						 * sheet's green primary although tapping the row already opens it, so
						 * the loudest control was the one action the reader did not hold the
						 * row for. Every entry is one quiet row now, and `Open` comes last,
						 * after a hairline that separates the row's own actions from leaving.
						 *
						 * Move is the OTHER half of what a conversation's row can do: a local
						 * row can only reach the move sheet from here, and a remote row opens
						 * that sheet on a TAP and never sees this menu (pinning refuses an id
						 * with no local folder, so a menu that offered it for a peer row would
						 * offer a dead control).
						 */}
						{rowMenuActions({
							pinned: menuTarget?.pinned === true,
							tagsAssignable,
						}).map((action) => (
							<View key={action.key}>
								{action.key === "open" ? (
									<View className="mx-3 my-1 h-px bg-hairline" aria-hidden />
								) : null}
								<RowMenuItem
									label={action.label}
									testID={action.testID}
									Icon={
										action.key === "pin"
											? menuTarget?.pinned
												? PinOff
												: Pin
											: ROW_MENU_ICON[action.key]
									}
									ink={destinationInk}
									onPress={() => {
										const target = menuTarget;
										setMenuTarget(null);
										if (!target) return;
										if (action.key === "pin") void togglePin(target);
										else if (action.key === "move") setMoveTarget(target);
										else if (action.key === "tags") setTagTarget(target);
										else openSession(target);
									}}
								/>
							</View>
						))}
					</View>
				)}
			</Sheet>

			{/* The move/offload sheet, for whichever row asked for it — a remote row's
			 *  tap or a local row's menu. It renders its own states (pick, in flight,
			 *  receipt, refusal) and refreshes the list after every settled outcome;
			 *  its subject is `moveTarget`, which is null while closed. */}
			<SessionMoveSheet
				visible={moveTarget !== null}
				session={moveTarget}
				peers={peers}
				onClose={() => setMoveTarget(null)}
			/>

			{/* The assignment sheet, for a LOCAL row only (the menu never opens for a
			 *  remote one). Its subject is kept fresh from the list frames above, so
			 *  the next authoritative row retires the local draft. */}
			<SessionTagsSheet
				visible={tagTarget !== null}
				sessionId={tagTarget?.session_id ?? ""}
				tags={tagTarget?.tags ?? []}
				primary={tagTarget?.primary ?? null}
				onClose={() => setTagTarget(null)}
			/>
		</View>
	);
};

/** The menu's glyphs, by action. Pin's glyph follows the row's state, so it is
 *  chosen at the call site. */
const ROW_MENU_ICON: Record<Exclude<RowMenuActionKey, "pin">, LucideIcon> = {
	move: ArrowRightLeft,
	tags: Tag,
	open: MessageSquare,
};

/** One entry of the row's long-press menu: the sheet-row idiom the computer
 *  switcher's rows use (glyph, label, the platform touch floor, a colour step
 *  when pressed), so the menu reads as a list of choices rather than a form. */
export const RowMenuItem = ({
	label,
	testID,
	Icon,
	ink,
	onPress,
}: {
	label: string;
	testID: string;
	Icon: LucideIcon;
	ink: string;
	onPress: () => void;
}) => (
	<Pressable
		accessibilityRole={ROLE.button}
		accessibilityLabel={label}
		testID={testID}
		onPress={onPress}
	>
		{({ pressed }) => (
			<View
				className={cx(
					"flex-row items-center gap-3 rounded-md px-3",
					pressed ? "bg-row-hover" : "bg-transparent",
				)}
				style={{ minHeight: TOUCH_FLOOR }}
			>
				<Icon size={20} color={ink} aria-hidden />
				<Text className="min-w-0 flex-1 text-body text-ink">{label}</Text>
			</View>
		)}
	</Pressable>
);

/** True when the stream failed before any frame arrived: skeletons would be a
 *  promise, and an empty list would be a wrong answer. */
function loadFailed(
	health: ReturnType<typeof useConnection>["streamHealth"],
): boolean {
	return health === "offline";
}

type Item =
	| {
			kind: "header";
			key: string;
			label: string;
			testID?: string;
			/** A longer spoken name when the painted label is composed (a tag
			 *  group's `{name} · {count}`), so the heading is a sentence to a
			 *  screen reader rather than a dot and a bare number. */
			accessibilityLabel?: string;
			/** The label splices the reader's tag name to a count, so its
			 *  paragraph base must come from the page (`SectionHeader.labelDir`). */
			composed?: boolean;
	  }
	| { kind: "divider"; key: string }
	| { kind: "row"; key: string; session: SessionSummary; section: string };

/**
 * A tag group's heading: the reader's tag name and the group's count, spliced.
 *
 * A COMPONENT so it can own `useComposedDir()` and the pane's hoisted
 * `renderItem` keeps one identity across pane renders (perf audit P11); the
 * composed label's base comes from the page, as `SectionHeader` requires, and
 * the spoken name says "conversations" rather than reading a dot.
 */
const TagGroupHeader = ({
	label,
	accessibilityLabel,
}: {
	label: string;
	accessibilityLabel: string;
}) => {
	const composedDir = useComposedDir();
	return (
		<SectionHeader
			label={label}
			labelDir={composedDir}
			accessibilityLabel={accessibilityLabel}
		/>
	);
};

/** The spoken name of a tag group: "Research, 4 conversations". */
const tagGroupAnnouncement = (name: string, count: number): string =>
	t("mobile.sidebar.tag_group.announcement", { name, count });

/** Module-level so the list never sees a new extractor (perf audit P11). */
/** The pill's field: fills the capsule's height (the capsule owns the touch
 *  floor) with the platform's vertical padding removed, so typing in place
 *  cannot grow the header. */
const SEARCH_FIELD_STYLE: TextStyle = {
	alignSelf: "stretch",
	paddingVertical: 0,
};

const itemKey = (item: Item): string => item.key;

/**
 * The flat list the pane renders: section and tag headings and rows, in the
 * order `arrangeSidebar` decided (this function never re-sorts). An empty group
 * contributes no heading; the flat grouping is one list with no heading at all.
 */
const SECTION_TEST_ID: Record<SidebarSectionKey, string> = {
	needs_you: REGION.sidebarSectionNeedsYou,
	pinned: REGION.sidebarSectionPinned,
	unread: REGION.sidebarSectionUnread,
	running: REGION.sidebarSectionRunning,
	today: REGION.sidebarSectionToday,
	yesterday: REGION.sidebarSectionYesterday,
	week: REGION.sidebarSectionWeek,
	older: REGION.sidebarSectionOlder,
};

function buildItems(groups: readonly SidebarGroup[]): Item[] {
	const items: Item[] = [];
	for (const group of groups) {
		if (group.tag !== undefined) {
			/* A tag group: "{name} · {count}", spoken as "{name}, N conversations". */
			items.push({
				kind: "header",
				key: `h-${group.key}`,
				label: `${group.tag.name} · ${group.tag.count}`,
				accessibilityLabel: tagGroupAnnouncement(
					group.tag.name,
					group.tag.count,
				),
				composed: true,
			});
		} else if (group.key === "untagged") {
			/* Untagged is a catalogue word, never composed on its own; it is spoken
			 *  with the group's count like the tag headings beside it. */
			const label = t("mobile.sidebar.section.untagged");
			items.push({
				kind: "header",
				key: `h-${group.key}`,
				label,
				accessibilityLabel: tagGroupAnnouncement(label, group.rows.length),
			});
		} else if (isSectionGroup(group)) {
			items.push({
				kind: "header",
				key: `h-${group.key}`,
				label: t(SIDEBAR_SECTION_LABEL[group.key]),
				testID: SECTION_TEST_ID[group.key],
			});
		}
		group.rows.forEach((session, index) => {
			/* After the flat list's pinned run, and only between two runs: a divider
			 *  above or below nothing would mark nothing (design D1). */
			if (
				group.pinnedLead !== undefined &&
				group.pinnedLead > 0 &&
				index === group.pinnedLead
			)
				items.push({ kind: "divider", key: "d-pinned" });
			items.push({
				kind: "row",
				key: session.session_id,
				session,
				/* A flat row still carries its own Running-ness: `SessionRow` paints no
				 *  time on a running row whatever the grouping. */
				section: group.key,
			});
		});
	}
	return items;
}

/**
 * The three pane states that are not a list: loading, no route, and no sessions
 * — plus a search with no matches, which is its own state and says so.
 *
 * `waiting` renders the skeleton rows and carries the `sidebar/loading`
 * marker, so the state is distinguishable from empty BY MACHINE as well as by
 * eye (R-2: the two frames were byte-identical, both markerless, and nothing
 * could tell them apart). Three rows, or ONE on a short pane at large text
 * (`pane-loading.ts`), where three and the scrolling footer did not both fit.
 */
/** Stable keys for the loading rows; the variant takes a prefix. */
const LOADING_ROW_KEYS = ["loading-0", "loading-1", "loading-2"] as const;

const PaneEmpty = ({
	cloudAvailable = false,
	emptiedByView,
	onResetView,
	waiting,
	loadingVariant,
	hasRoute,
	query,
	onClearSearch,
	onNew,
	onConnect,
}: {
	cloudAvailable?: boolean;
	emptiedByView: boolean;
	onResetView: () => void;
	waiting: boolean;
	loadingVariant: PaneLoadingVariant;
	hasRoute: boolean;
	query: string;
	onClearSearch: () => void;
	onNew: () => void;
	onConnect: () => void;
}) => {
	if (waiting) {
		return (
			<View
				className="gap-3 py-3"
				aria-hidden
				testID={STATE_MARKER.sidebar.loading}
			>
				{LOADING_ROW_KEYS.slice(0, PANE_LOADING_BARS[loadingVariant]).map(
					(key) => (
						<Skeleton key={key} lines={1} ground="raised" />
					),
				)}
			</View>
		);
	}
	/* Before the search branch: `emptiedByView` is computed over the search's
	 *  RESULT, so it is true only when the search matched rows and the view hid
	 *  them all — "Nothing matches that" would be false then. A search that
	 *  matched nothing leaves it false and keeps its own state. The no-route and
	 *  no-sessions branches below are false whenever this holds: the catalogue
	 *  has rows, the reader's view withholds all of them (agent review M1). */
	if (emptiedByView) {
		return (
			<EmptyState
				headline={t("mobile.sidebar.empty_by_view.headline")}
				next={t("mobile.sidebar.empty_by_view.next")}
				action={{
					label: t("mobile.sidebar.empty_by_view.reset"),
					onPress: onResetView,
					testID: REGION.sidebarResetView,
				}}
				testID={REGION.sidebarEmptyByView}
			/>
		);
	}
	if (query.trim().length > 0) {
		return (
			<EmptyState
				headline={t("mobile.common.no_matches")}
				next={t("mobile.sidebar.empty.search_next")}
				action={{
					label: t("mobile.chrome.clear_search"),
					/* A control that renders and does nothing when pressed is the defect this
					 *  replaces: this shipped as `onPress: () => undefined`. The predicate is
					 *  the one this branch renders on, passed through so the button's enabled
					 *  state cannot disagree with there being something to clear. */
					onPress: onClearSearch,
					disabled: query.trim().length === 0,
					testID: CONTROL.sessionsClearSearchAction,
				}}
				testID={STATE_MARKER.sidebar["empty-search"]}
			/>
		);
	}
	if (!hasRoute) {
		// Cloud empty copy ONLY when canonical `cloudAvailable` is true; signed-out
		// or non-cloud users keep `no_route_headline`/`no_route_next` unchanged.
		if (cloudAvailable) {
			return (
				<EmptyState
					headline={t("mobile.sidebar.empty.no_route_cloud_headline")}
					next={t("mobile.sidebar.empty.no_route_cloud_next")}
					action={{
						label: t("mobile.chrome.new_chat"),
						onPress: onNew,
						testID: CONTROL.sessionsNewAction,
					}}
					testID={CONTROL.sessionsNoRoute}
				/>
			);
		}
		return (
			<EmptyState
				headline={t("mobile.sidebar.empty.no_route_headline")}
				next={t("mobile.sidebar.empty.no_route_next")}
				action={{
					label: t("mobile.chrome.home.connect"),
					onPress: onConnect,
					testID: CONTROL.sessionsConnectAction,
				}}
				testID={CONTROL.sessionsNoRoute}
			/>
		);
	}
	return (
		<EmptyState
			headline={t("mobile.sidebar.empty.none_headline")}
			next={t("mobile.sidebar.empty.none_next")}
			action={{
				label: t("mobile.chrome.new_chat"),
				onPress: onNew,
				testID: CONTROL.sessionsNewAction,
			}}
			testID={EMPTY.sessions}
		/>
	);
};

const cloudMenuIcon = (
	item: CloudMenuItem,
	row: SessionSummary,
): LucideIcon => {
	switch (item.key) {
		case "pin":
			return row.pinned === true ? PinOff : Pin;
		case "try_again":
			return RotateCcw;
		case "switch_fast":
			return Zap;
		case "next_wake_cheap":
		case "next_wake_fast":
			return Gauge;
		case "new_chat_cheap":
		case "new_chat_fast":
			return MessageSquarePlus;
		case "rename":
			return Pencil;
		case "stop_turn":
		case "cancel_start":
			return CircleStop;
		case "delete":
			return Trash2;
		case "open":
			return MessageSquare;
		default:
			return SquarePen;
	}
};

/** Long-press sheet body for a cloud row: no Move/Tags/Recall, exact cloud ops,
 *  inline Rename + confirmed Delete, semantic icons, hairline before Open. */
const CloudMenuBody = ({
	row,
	accountId,
	ink,
	onClose,
	onOpen,
	onNewDraft,
	onToast,
	onRefresh,
	client,
}: {
	row: SessionSummary;
	accountId: string | null;
	ink: string;
	onClose: () => void;
	onOpen: () => void;
	onNewDraft: (mode: CloudComputeMode) => void;
	onToast: (msg: string, kind?: "danger") => void;
	onRefresh: () => Promise<unknown>;
	client: ReturnType<typeof createCloudClient>;
}) => {
	const items = cloudMenuItems(row);
	const [busyKey, setBusyKey] = useState<string | null>(null);
	const [renameOpen, setRenameOpen] = useState(false);
	const [titleInput, setTitleInput] = useState(row.conversation_name);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const placeholderColor = useTokenColor("ink-muted");
	const sid = bareCloudSessionId(row.session_id);
	const storeAccountId = accountId ?? "";

	const runItem = async (
		key: CloudMenuActionKind,
		opts: { renameTitle?: string } = {},
	) => {
		if (busyKey !== null || accountId === "") return;
		setBusyKey(key);
		try {
			const outcome = await executeCloudMenuItem(
				sid,
				row.pinned === true,
				key,
				{
					client,
					accountId: storeAccountId,
					renameTitle: opts.renameTitle,
					refreshList: onRefresh,
					onSummaryChanged: () => {
						void onRefresh();
					},
					onRefetchRow: async () => {
						const summary = await client.getSession(sid);
						if (accountId !== null) {
							cloudSessionListStore.getState().upsertRow(accountId, summary);
						}
						return summary;
					},
				},
			);
			if (outcome.kind === "open_new_draft") {
				onClose();
				onNewDraft(outcome.computeMode);
				return;
			}
			if (outcome.kind === "done") {
				if (outcome.error === true) {
					onToast(
						outcome.toast ?? t("mobile.cloud_session.refusal.generic"),
						"danger",
					);
					return;
				}
				if (outcome.toast) onToast(outcome.toast);
				onClose();
			}
		} finally {
			setBusyKey(null);
		}
	};

	if (confirmDelete) {
		return (
			<View className="gap-3 px-3 py-3" testID={SURFACE.sessionMenuSheet}>
				<Text className="text-body text-ink">
					{t("mobile.cloud_session.delete_confirm.body")}
				</Text>
				<View className="flex-row flex-wrap gap-2">
					<Button
						size="sm"
						variant="danger"
						label={t("mobile.projects.detail.delete_confirm")}
						loading={busyKey === "delete"}
						disabled={busyKey !== null}
						onPress={() => {
							void runItem("delete");
						}}
						testID={cloudMenuItemId("delete")}
					/>
					<Button
						size="sm"
						variant="quiet"
						label={t("mobile.common.cancel")}
						disabled={busyKey !== null}
						onPress={() => setConfirmDelete(false)}
						testID={CONTROL.rowMenuCancel}
					/>
				</View>
			</View>
		);
	}

	if (renameOpen) {
		return (
			<View className="gap-3 px-3 py-3" testID={SURFACE.sessionMenuSheet}>
				<TextInput
					value={titleInput}
					onChangeText={setTitleInput}
					accessibilityLabel={t("mobile.projects.milestone.edit_title")}
					placeholderTextColor={placeholderColor}
					className="rounded-md border border-border-control bg-surface px-3 py-2 text-body text-ink"
					style={{ minHeight: TOUCH_FLOOR }}
					testID={CONTROL.cloudMenuRenameInput}
				/>
				<View className="flex-row flex-wrap gap-2">
					<Button
						size="sm"
						variant="primary"
						label={t("mobile.common.save")}
						loading={busyKey === "rename"}
						disabled={busyKey !== null || titleInput.trim() === ""}
						onPress={() => {
							void runItem("rename", {
								renameTitle: titleInput.trim(),
							});
						}}
						testID={cloudMenuItemId("rename")}
					/>
					<Button
						size="sm"
						variant="quiet"
						label={t("mobile.common.cancel")}
						disabled={busyKey !== null}
						onPress={() => setRenameOpen(false)}
						testID={CONTROL.rowMenuCancel}
					/>
				</View>
			</View>
		);
	}

	return (
		<View className="pb-4">
			{items.map((item, index) => {
				const prev = index > 0 ? items[index - 1] : undefined;
				const showGroup =
					item.groupLabel !== undefined && item.groupLabel !== prev?.groupLabel;
				const showDividerBeforeGroup =
					item.groupLabel !== undefined &&
					prev !== undefined &&
					prev.groupLabel !== item.groupLabel &&
					prev.groupLabel !== undefined;
				const icon = cloudMenuIcon(item, row);
				return (
					<View key={item.key}>
						{item.key === "open" || showDividerBeforeGroup ? (
							<View className="mx-3 my-1 h-px bg-hairline" aria-hidden />
						) : null}
						{showGroup ? (
							<View className="px-3 pt-2 pb-1">
								<Text className="text-label font-medium text-ink-muted">
									{item.groupLabel}
								</Text>
							</View>
						) : null}
						{item.groupLabel !== undefined ? (
							<View className="rounded-md">
								<RowMenuItem
									label={item.label}
									testID={cloudMenuItemId(item.key)}
									Icon={icon}
									ink={ink}
									onPress={() => {
										if (busyKey !== null) return;
										void runItem(item.key);
									}}
								/>
							</View>
						) : (
							<RowMenuItem
								label={item.label}
								testID={cloudMenuItemId(item.key)}
								Icon={icon}
								ink={ink}
								onPress={() => {
									if (busyKey !== null) return;
									if (item.key === "open") {
										onClose();
										onOpen();
										return;
									}
									if (item.key === "rename") {
										setTitleInput(row.conversation_name);
										setRenameOpen(true);
										return;
									}
									if (item.key === "delete") {
										setConfirmDelete(true);
										return;
									}
									void runItem(item.key);
								}}
							/>
						)}
					</View>
				);
			})}
		</View>
	);
};
