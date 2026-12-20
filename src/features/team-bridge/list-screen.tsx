import { useGlobalSearchParams, usePathname, useRouter } from "expo-router";
import {
	AtSign,
	BellOff,
	ChevronRight,
	ChevronsUpDown,
	Globe,
	Hash,
	Lock,
	ShieldAlert,
	Users,
} from "lucide-react-native";
import {
	createContext,
	type ReactNode,
	type RefObject,
	useContext,
	useRef,
	useState,
} from "react";
import {
	Platform,
	Pressable,
	RefreshControl,
	ScrollView,
	Text,
	View,
} from "react-native";
import { communityEnabled } from "@/community/flag";
import { radientMfaCopy } from "@/connection/radient-mfa-copy";
import { CommunityOpening } from "@/features/community/opening";
import { countLabel } from "@/features/notifications/notifications-model";
import {
	createViewportSignal,
	type ViewportSignal,
} from "@/features/team-bridge/avatar-viewport";
import { AvatarViewportProvider } from "@/features/team-bridge/avatar-viewport-context";
import {
	conversationsStatus,
	peopleStatus,
} from "@/features/team-bridge/section-status";
import { t } from "@/i18n";
import { activeBridgeRoute } from "@/team-bridge/active-route";
import type { Conversation } from "@/team-bridge/contract";
import {
	directoryMark,
	recallTeamBridgeTarget,
} from "@/team-bridge/last-target";
import * as model from "@/team-bridge/model";
import { dmSubject, type ProfileSubject } from "@/team-bridge/profile";
import { useTeamBridge, useTeamBridgeState } from "@/team-bridge/provider";
import {
	state as a11yState,
	CONTROL,
	LIVE_REGION,
	ROLE,
	SCREEN,
	SURFACE,
	teamBridgeChiefId,
	teamBridgeConversationId,
	teamBridgePersonId,
	teamBridgeProfileOpenId,
} from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { initialsOf } from "@/ui/components/avatar";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { Screen } from "@/ui/components/screen";
import { SectionHeader } from "@/ui/components/section-header";
import { Skeleton } from "@/ui/components/skeleton";
import { TEXT_END_CLASS, useComposedDir } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { CONTROL_DISABLED_INK, cx } from "@/ui/variants";
import { ManageBlocks } from "./block-controls";
import { DefaultOnNoticeBanner } from "./default-on-notice-banner";
import { useEmbeddedBridge } from "./embedded";
import { BridgeBack, BridgeGate } from "./gate";
import { useRestoreLastTarget } from "./last-target-hooks";
import { OrgSwitcherSheet } from "./org-switcher-sheet";
import {
	PersonAvatar,
	ProfileAvatarButton,
	ProfileSheet,
	useOpenTarget,
} from "./profile-card";
import { BridgeThreadTitle } from "./thread-chrome";
import { useBridgeRefresh } from "./use-bridge-refresh";

/**
 * Leading glyph for a non-person conversation row, matching Desktop's
 * `ConversationRailRow` (`team-bridge-rail.tsx`): `#` (or `Lock` when private)
 * for channels, `Users` for groups, `AtSign` for unrepresented DMs.
 * Never a 44×44 uppercase-initial `PersonAvatar` circle (`"GE"`, `"HU"`).
 */
function ConversationKindGlyph({
	conversation,
	emphasized,
	disabled,
}: {
	conversation: Conversation;
	emphasized: boolean;
	disabled: boolean;
}) {
	const color = useTokenColor(
		disabled ? "ink-dim" : emphasized ? "accent" : "ink-muted",
	);
	const Icon =
		conversation.kind === "group"
			? Users
			: conversation.kind === "dm"
				? AtSign
				: model.isExternalConversation(conversation)
					? Globe
					: conversation.visibility === "private"
						? Lock
						: Hash;
	return (
		<View
			className="w-8 items-center justify-center"
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
			aria-hidden
		>
			<Icon size={18} color={color} />
		</View>
	);
}

/**
 * The surface the directory is drawn on. The route screen sits on the canvas;
 * the workspace drawer and the docked split pane sit on `bg-elevated`. The
 * pair matters because the row fills are measured AGAINST the ground: dark
 * `row-selected` (#372f24) and `row-hover` (#302d29) are ~1.0:1 on the
 * elevated #322d22, so on that ground a selected or pressed row painted
 * nothing at all (QA Q1-1). A context rather than a prop, because every
 * `BridgeRow` in a directory shares its ground and the rows are built several
 * helpers deep.
 */
type DirectoryGround = "canvas" | "raised";
const DirectoryGroundContext = createContext<DirectoryGround>("canvas");

/**
 * Selection fill: the accent wash, on either ground. It stays distinct where
 * `row-selected` vanished (dark #16281d on #322d22, light #e7f1e8 on #fefdfa),
 * and it is never the only channel — the label also turns accent + semibold
 * and the kind glyph turns accent (`variants.ts` row rule: "selection is
 * never colour alone").
 */
const ROW_SELECTED_FILL = "bg-accent-wash";
/** Pressed fill per ground: `row-hover` reads on the canvas, but on the dark
 *  elevated panel it is a 1.045:1 step, so there the press sinks instead. */
const rowPressedFill = (ground: DirectoryGround) =>
	ground === "raised" ? "bg-row-hover dark:bg-sunken" : "bg-row-hover";
/** Selected label ink: the segmented/chip selected pair (`variants.ts`). */
const ROW_SELECTED_INK = "text-accent-active dark:text-accent-hover";

export function BridgeRow({
	label,
	detail,
	badge,
	conversation,
	selected = false,
	current = selected,
	disabled,
	onPress,
	testID,
	profile,
}: {
	label: string;
	detail?: string | null;
	badge?: string | null;
	conversation?: Conversation | null;
	selected?: boolean;
	/** Announce `aria-current="page"` / `selected`: the row IS the open page.
	 *  Defaults to `selected`; a remembered-only row passes false. */
	current?: boolean;
	disabled?: boolean;
	onPress: () => void;
	testID: string;
	/**
	 * The person this row is about. Their photo replaces the initials, and the
	 * photo becomes its own "view profile" control BESIDE the row's link (a
	 * control nested in a link is one merged element to a screen reader). It
	 * stays pressable on a dimmed row: who someone is does not depend on
	 * whether they turned Team Bridge on.
	 */
	profile?: {
		subject: ProfileSubject;
		onOpen: (subject: ProfileSubject) => void;
		testID: string;
	};
}) {
	const unread = conversation ? model.rowUnread(conversation) : null;
	const muted = conversation && model.showsMutedGlyph(conversation);
	const mutedColor = useTokenColor(disabled ? "ink-dim" : "ink-muted");
	const emphasized = Boolean(!disabled && (selected || unread?.loud));
	if (profile)
		return (
			/* Semantic disabled ink (`CONTROL_DISABLED_INK` on the text), never
			 * `opacity-50` (`docs/design/components.md` §31: opacity fades the
			 * ground and breaks contrast). `ProfileAvatarButton` owns its own
			 * `TOUCH_FLOOR` box beside the row's link. */
			<View
				className={cx(
					"mx-2 flex-row items-center gap-1 rounded-sm ps-1 pe-3",
					selected && !disabled && ROW_SELECTED_FILL,
				)}
				style={{ minHeight: TOUCH_FLOOR }}
			>
				<ProfileAvatarButton
					subject={profile.subject}
					label={label}
					size="sm"
					onOpen={profile.onOpen}
					testID={profile.testID}
				/>
				<BridgeRowLink
					label={label}
					detail={detail}
					unread={unread}
					muted={!!muted}
					mutedColor={mutedColor}
					selected={selected}
					current={current}
					disabled={disabled}
					onPress={onPress}
					testID={testID}
					baseClassName="min-w-0 flex-1 flex-row items-center gap-2.5 rounded-sm ps-1 py-1.5"
					/* On RN web a `Pressable` sizes to its content unless the flex
					 *  share is on the Pressable itself (`segmented.tsx`): with it only
					 *  on the inner View, People/Chiefs rows shrank to their label,
					 *  clipped long names past the panel edge and left the unread pill
					 *  floating mid-row (design D1-1). */
					pressableClassName="min-w-0 flex-1"
					allowHoverFill={!selected}
				/>
			</View>
		);
	return (
		<BridgeRowLink
			label={label}
			detail={detail}
			badge={badge}
			unread={unread}
			muted={!!muted}
			mutedColor={mutedColor}
			selected={selected}
			current={current}
			disabled={disabled}
			onPress={onPress}
			testID={testID}
			baseClassName="mx-2 flex-row items-center gap-2.5 rounded-sm px-2.5 py-1.5"
			allowHoverFill
			leading={
				conversation ? (
					<ConversationKindGlyph
						conversation={conversation}
						emphasized={emphasized}
						disabled={!!disabled}
					/>
				) : (
					<PersonAvatar member={null} label={label} size="sm" />
				)
			}
		/>
	);
}

/** The row's one link: label, reason, quiet glyph and unread count. */
function BridgeRowLink({
	label,
	detail,
	badge,
	unread,
	muted,
	mutedColor,
	selected,
	current,
	disabled,
	onPress,
	testID,
	baseClassName,
	pressableClassName,
	allowHoverFill,
	leading,
}: {
	label: string;
	detail?: string | null;
	badge?: string | null;
	unread: ReturnType<typeof model.rowUnread> | null;
	muted: boolean;
	mutedColor: string;
	selected: boolean;
	current: boolean;
	disabled?: boolean;
	onPress: () => void;
	testID: string;
	baseClassName: string;
	/** Flex share for the Pressable itself, when the row sits beside another
	 *  control (the profile avatar) and must fill the remaining width. */
	pressableClassName?: string;
	allowHoverFill: boolean;
	leading?: ReactNode;
}) {
	const ground = useContext(DirectoryGroundContext);
	/* `unread.loud` (not `unread.count`): a muted conversation keeps a quiet
	 * count pill without bolding its row label (`model.rowUnread`). */
	const bold = Boolean(!disabled && (selected || unread?.loud));
	return (
		<Pressable
			accessibilityRole="link"
			accessibilityLabel={[
				label,
				badge,
				detail,
				unread?.count
					? t("mobile.team_bridge.unread", { count: unread.count })
					: null,
				muted ? t("mobile.team_bridge.list.quiet") : null,
			]
				.filter(Boolean)
				.join(", ")}
			accessibilityState={a11yState({
				disabled: !!disabled,
				selected: current || undefined,
			})}
			aria-current={current ? "page" : undefined}
			disabled={disabled}
			onPress={onPress}
			testID={testID}
			className={pressableClassName}
			style={{ minHeight: TOUCH_FLOOR }}
		>
			{({ pressed }) => (
				<View
					className={cx(
						"flex-1",
						baseClassName,
						allowHoverFill &&
							!disabled &&
							(selected
								? ROW_SELECTED_FILL
								: pressed
									? rowPressedFill(ground)
									: "bg-transparent"),
						!allowHoverFill && !disabled && pressed && rowPressedFill(ground),
					)}
				>
					{leading}
					<View className="min-w-0 flex-1 justify-center">
						<View className="flex-row items-center gap-2">
							<Text
								className={cx(
									"min-w-0 shrink text-body-sm",
									disabled
										? CONTROL_DISABLED_INK
										: selected
											? ROW_SELECTED_INK
											: "text-ink",
									bold ? "font-semibold" : "font-normal",
								)}
								numberOfLines={1}
							>
								{label}
							</Text>
							{badge ? (
								<Badge label={badge} tone="info" align="center" />
							) : null}
						</View>
						{detail ? (
							<Text
								className={cx(
									"text-meta",
									disabled ? CONTROL_DISABLED_INK : "text-ink-dim",
								)}
								numberOfLines={1}
							>
								{detail}
							</Text>
						) : null}
					</View>
					{muted && (
						<View
							accessibilityElementsHidden
							importantForAccessibility="no-hide-descendants"
						>
							<BellOff size={15} color={mutedColor} />
						</View>
					)}
					{!!unread?.count && (
						<View
							className={cx(
								"rounded-full px-2 py-0.5",
								unread.loud ? "bg-accent" : "bg-sunken",
							)}
						>
							<Text
								className={cx(
									"text-mono-label tabular-nums",
									unread.loud ? "text-on-accent" : "text-ink-muted",
								)}
							>
								{countLabel(unread.count)}
							</Text>
						</View>
					)}
				</View>
			)}
		</Pressable>
	);
}

/**
 * The organization directory (org switcher, sections, profile and org sheets)
 * WITHOUT a screen around it, so the route screen and the workspace drawer's
 * Team Bridge pane render the one list rather than two that drift (Bridge UI
 * brief §2: reuse the list content, never nest the full route Screen in the
 * drawer's modal). Reads the live Team Bridge store directly; there is no
 * drawer-side copy of it.
 *
 * `onBeforeOpen` runs before a row routes to a thread. The drawer passes its
 * `onNavigate`, which dismisses the panel first so the thread is not opened
 * underneath a still-covering drawer; the route screen passes nothing.
 */
/** The directory's two contexts: its ground, and the photo viewport signal
 *  its rows gate their reads on (`avatar-viewport.ts`). */
function DirectoryProviders({
	ground,
	viewport,
	clip,
	children,
}: {
	ground: DirectoryGround;
	viewport: ViewportSignal;
	clip: RefObject<ScrollView | null>;
	children: ReactNode;
}) {
	return (
		<DirectoryGroundContext.Provider value={ground}>
			<AvatarViewportProvider signal={viewport} clip={clip}>
				{children}
			</AvatarViewportProvider>
		</DirectoryGroundContext.Provider>
	);
}

export function BridgeDirectory({
	onBeforeOpen,
	ground = "canvas",
}: {
	onBeforeOpen?: () => void;
	/** The surface the directory is drawn on: `raised` in the drawer and the
	 *  docked pane (`bg-elevated`), `canvas` on the route screen. Drives the
	 *  skeleton pair and the row fills, which are both measured against it. */
	ground?: DirectoryGround;
} = {}) {
	const { actions, signInWithRadient, recordMfaRequirement } = useTeamBridge();
	const composedDir = useComposedDir();
	const state = useTeamBridgeState((s) => s);
	const router = useRouter();
	const pathname = usePathname();
	const embedded = useEmbeddedBridge();
	const searchParams = useGlobalSearchParams<{
		kind?: string;
		accountId?: string;
		endpointId?: string;
	}>();
	/* The marked row: the open thread, else — from Home or an agent chat —
	 *  the conversation a target-less entry would reopen (`last-target.ts`),
	 *  so the drawer shows where "Team Bridge" will land. */
	const openRoute = embedded ? null : activeBridgeRoute(pathname, searchParams);
	const remembered =
		embedded || openRoute
			? null
			: recallTeamBridgeTarget(state.selfAccountId, state.selectedTenantId);
	const mark = directoryMark(openRoute, remembered, state.selectedTenantId);
	/* Only a row naming the OPEN thread is the current page (`directoryMark`);
	 *  the remembered preview keeps the visual marker without the a11y state. */
	const markCurrent = mark.current;
	const activeRoute: ReturnType<typeof activeBridgeRoute> =
		openRoute ?? mark.route;
	const chevronColor = useTokenColor("ink-dim");
	const accentInk = useTokenColor("accent-active");
	const openTarget = useOpenTarget();
	const open = (target: Parameters<typeof openTarget>[0]) => {
		onBeforeOpen?.();
		openTarget(target);
	};
	const [switching, setSwitching] = useState(false);
	const tenantId = state.selectedTenantId;
	const scope = JSON.stringify([state.selfAccountId, tenantId]);
	const [selectedProfile, selectProfile] = useState<{
		scope: string;
		subject: ProfileSubject;
	} | null>(null);
	const setProfile = (subject: ProfileSubject | null) =>
		selectProfile(subject && { scope, subject });
	const org = tenantId ? state.orgs[tenantId] : undefined;
	const selected = state.organizations.find((o) => o.tenantId === tenantId);
	useBridgeRefresh({
		tenantId: state.gate === "open" && selected ? tenantId : null,
	});
	const conversations = org?.conversations ?? [];
	const people = org?.people ?? [];
	const sections = model.sections(conversations);
	const chiefs = model.chiefsOfStaff(people, state.selfAccountId);
	const represented = new Set<string>();
	for (const person of people) {
		const dm = model.dmWithPerson(
			conversations,
			person.account_id,
			state.selfAccountId,
		);
		if (dm) represented.add(dm.id);
	}
	for (const chief of chiefs) {
		const dm = model.dmWithAgent(conversations, chief.person.account_id);
		if (dm) represented.add(dm.id);
	}
	const existing = (conversation: Conversation) =>
		open({
			kind: "conversation",
			tenantId: conversation.tenant_id,
			conversationId: conversation.id,
		});
	/* Translate presentation here, not protocol/model values. Whole organization
	 * labels and unread counts let each locale own order and plural grammar. */
	const conversationRows = (rows: Conversation[], empty: string) =>
		rows.length ? (
			rows.map((c) => {
				const subject = dmSubject(c, people, state.selfAccountId);
				const rowSelected =
					activeRoute?.tenantId === c.tenant_id &&
					activeRoute.conversationId === c.id;
				const isExternal = model.isExternalConversation(c);
				const isInactive = model.isInactiveExternalConversation(c);
				const partners = isExternal
					? model.partnerTenantNames(c, c.tenant_id)
					: [];
				const rowDetail = isInactive
					? t(
							Platform.OS === "web"
								? "mobile.team_bridge.crossing.inactive_badge"
								: "mobile.team_bridge.crossing.inactive_badge_native",
						)
					: model.isPreview(c)
						? t("mobile.team_bridge.list.preview")
						: partners.length > 0
							? t("mobile.team_bridge.crossing.external_orgs", {
									orgs: partners.join(", "),
								})
							: null;
				return (
					<BridgeRow
						key={c.id}
						label={
							model.conversationTitle(c, state.selfAccountId) ??
							t("mobile.team_bridge.conversation")
						}
						badge={
							isExternal
								? t("mobile.team_bridge.crossing.external_badge")
								: null
						}
						conversation={c}
						selected={rowSelected}
						current={rowSelected && markCurrent}
						detail={rowDetail}
						onPress={() => existing(c)}
						testID={teamBridgeConversationId(c.id)}
						profile={
							subject
								? {
										subject,
										onOpen: setProfile,
										testID: teamBridgeProfileOpenId(c.id),
									}
								: undefined
						}
					/>
				);
			})
		) : empty ? (
			<Text className="px-4 py-1.5 text-body-sm text-ink-dim">{empty}</Text>
		) : null;
	/* `status` is the section's "Catching up…" (a 429 that outlived its
	 * Retry-After): calm copy, not an alert and no button, because the store is
	 * already retrying on the hub's schedule. It rides the TRAILING side of the
	 * heading row instead of a line of its own, so it appears and goes without
	 * moving a single held row (design D1: a line in the flow shifted every row
	 * 32 px twice). It uses the heading's own `mono-label` metrics under the same
	 * `pb-1`, so the row is exactly the heading's height at every font scale, and
	 * `flex-row` puts it on the end edge in RTL too. One line, truncating, so a
	 * long translation at large text cannot grow the row either. */
	const heading = (
		text: string,
		status?: { show: boolean | undefined; testID: string },
	) => (
		<View className="flex-row items-end gap-3 px-4">
			<View className="shrink-0">
				<SectionHeader label={text} />
			</View>
			{status?.show ? (
				<Text
					accessibilityLiveRegion="polite"
					className={`min-w-0 flex-1 pb-1 ${TEXT_END_CLASS} text-mono-label text-ink-dim`}
					numberOfLines={1}
					testID={status.testID}
				>
					{t("mobile.team_bridge.list.catching_up")}
				</Text>
			) : null}
		</View>
	);
	/* The pull spinner follows the reader's own pull, not the store's load
	 * state: a cold 429 now holds "loading" for the whole wait (up to 5 min),
	 * which kept the spinner up beside "Catching up…" (review m3). The pull's
	 * promise settles as soon as its reads do, or at once when both halves are
	 * inside a wait and nothing is sent. */
	const [pulling, setPulling] = useState(false);
	// The list re-announces the clipping geometry on layout, growth and scroll.
	const [viewport] = useState(createViewportSignal);
	const clip = useRef<ScrollView>(null);
	const retry = () => {
		// The reader asked: bypass freshness and TTL (never an active 429 wait).
		if (tenantId) void actions.loadOrganization(tenantId, { force: true });
	};
	const pull = () => {
		if (!tenantId) return;
		setPulling(true);
		void actions
			.loadOrganization(tenantId, { force: true })
			.finally(() => setPulling(false));
	};
	const orgName = selected?.name ?? t("mobile.team_bridge.list.choose");
	// Pure, so `rate-limit.test.ts` can pin them against the real store.
	const conversationsSection = conversationsStatus(org);
	const peopleSection = peopleStatus(org);
	const conversationsLoading = conversationsSection.skeleton;
	const peopleLoading = peopleSection.skeleton;
	const orgMfa = org?.conversationsError?.mfa ?? org?.peopleError?.mfa ?? null;
	const orgMfaCopy = orgMfa ? radientMfaCopy(orgMfa) : null;
	/* While an org-MFA refusal blocks an uncached directory, suppress empty
	 * Channels / Groups / People / Chiefs headers below the MFA card so the
	 * gate stays calm and focused; keep cached rows and the org switcher. */
	const hideConversationsSections = Boolean(
		orgMfaCopy && conversations.length === 0,
	);
	const hidePeopleSections = Boolean(orgMfaCopy && people.length === 0);
	const multiOrg = state.organizations.length > 1;
	return (
		<DirectoryProviders ground={ground} viewport={viewport} clip={clip}>
			<View className="px-2 py-1">
				<Pressable
					accessibilityRole={ROLE.button}
					accessibilityLabel={t(
						"mobile.team_bridge.list.organization_selected",
						{
							name: orgName,
							readOnly: selected?.readOnly ? "yes" : "no",
						},
					)}
					testID={CONTROL.teamBridgeOrgSwitcher}
					disabled={!!embedded}
					onPress={() => setSwitching(true)}
					style={{ minHeight: TOUCH_FLOOR }}
				>
					{({ pressed }) => (
						<View
							className={cx(
								"flex-1 flex-row items-center gap-2.5 rounded-sm px-2 py-1.5",
								pressed ? "bg-row-hover" : "bg-transparent",
							)}
						>
							<View
								className="h-6 w-6 items-center justify-center rounded-sm bg-accent-muted"
								aria-hidden
								accessibilityElementsHidden
								importantForAccessibility="no-hide-descendants"
							>
								<Text className="text-mono-label font-semibold text-accent-active dark:text-accent-hover">
									{initialsOf(orgName).slice(0, 1)}
								</Text>
							</View>
							<Text
								className="min-w-0 flex-1 text-label font-semibold text-ink"
								numberOfLines={1}
							>
								{t("mobile.team_bridge.list.organization_selected", {
									name: orgName,
									readOnly: selected?.readOnly ? "yes" : "no",
								})}
							</Text>
							{/* With communities on, the sheet always has a second group to offer. */}
							{!embedded && (multiOrg || communityEnabled()) ? (
								<ChevronsUpDown size={15} color={chevronColor} aria-hidden />
							) : null}
						</View>
					)}
				</Pressable>
			</View>
			<ScrollView
				ref={clip}
				testID={SURFACE.teamBridgeSections}
				contentContainerClassName="pb-6"
				onLayout={viewport.emit}
				onContentSizeChange={viewport.emit}
				onScroll={viewport.emit}
				scrollEventThrottle={100}
				refreshControl={
					<RefreshControl refreshing={pulling} onRefresh={pull} />
				}
			>
				{!embedded && state.crossingPendingCount > 0 ? (
					<View className="px-3 pt-2 pb-1">
						<Pressable
							accessibilityRole={ROLE.button}
							accessibilityLabel={t("mobile.team_bridge.crossing.banner_open", {
								summary: t("mobile.team_bridge.crossing.banner_label", {
									count: state.crossingPendingCount,
								}),
								action: t("mobile.team_bridge.crossing.banner_action"),
							})}
							testID={CONTROL.teamBridgeApprovalsBanner}
							onPress={() => {
								onBeforeOpen?.();
								router.push("/team-bridge/approvals" as never);
							}}
							style={{ minHeight: TOUCH_FLOOR }}
						>
							{({ pressed }) => (
								<View
									className={cx(
										"flex-row items-center gap-3 rounded-md border border-border-control px-3 py-3",
										pressed ? "bg-row-hover" : "bg-accent-wash",
									)}
								>
									<ShieldAlert size={18} color={accentInk} aria-hidden />
									<View className="min-w-0 flex-1 gap-1">
										<Text
											className="text-body-sm font-semibold text-ink"
											numberOfLines={2}
										>
											{t("mobile.team_bridge.crossing.banner_label", {
												count: state.crossingPendingCount,
											})}
										</Text>
										<Text className="text-meta text-accent-active dark:text-accent-hover">
											{t("mobile.team_bridge.crossing.banner_action")}
										</Text>
									</View>
									<Badge
										label={countLabel(state.crossingPendingCount)}
										emphasis
										mono
									/>
									<ChevronRight size={16} color={chevronColor} aria-hidden />
								</View>
							)}
						</Pressable>
					</View>
				) : null}
				<DefaultOnNoticeBanner tenantId={tenantId} />
				{!tenantId && (
					<Text className="px-4 py-4 text-body-sm text-ink-dim">
						{t("mobile.team_bridge.list.organizations_empty")}
					</Text>
				)}
				{tenantId && (
					<>
						{orgMfaCopy && (
							<View
								className="gap-3 px-4 py-4"
								accessibilityRole={ROLE.alert}
								accessibilityLiveRegion={LIVE_REGION.polite}
							>
								<Text
									{...composedDir}
									accessibilityRole={ROLE.header}
									className="text-heading text-ink"
								>
									{orgMfaCopy.title}
								</Text>
								<Text
									{...composedDir}
									accessibilityRole={ROLE.text}
									className="text-body-sm text-ink-muted"
								>
									{orgMfaCopy.body}
								</Text>
								<View className="self-start">
									<Button
										label={t("mobile.signin.start")}
										labelDir={composedDir}
										size="sm"
										testID={CONTROL.teamBridgeSignIn}
										onPress={() => {
											onBeforeOpen?.();
											if (orgMfa && !embedded) {
												recordMfaRequirement?.(orgMfa);
												router.push("/sign-in" as never);
											} else if (signInWithRadient) {
												void signInWithRadient();
											} else {
												retry();
											}
										}}
									/>
								</View>
							</View>
						)}
						{conversationsSection.alert &&
							org &&
							!org.conversationsError?.mfa && (
								<View className="gap-2 px-4 py-2">
									<Text
										accessibilityRole="alert"
										className="text-body-sm text-danger"
									>
										{org.conversationsError?.message ??
											t("mobile.team_bridge.list.conversations_error")}
									</Text>
									<View className="self-start">
										<Button
											label={t("mobile.team_bridge.list.conversations_retry")}
											variant="outline"
											size="sm"
											testID={CONTROL.teamBridgeConversationsRetry}
											onPress={retry}
										/>
									</View>
								</View>
							)}
						{!hideConversationsSections && (
							<>
								{heading(t("mobile.team_bridge.list.channels"), {
									show: conversationsSection.catchingUp,
									testID: SURFACE.teamBridgeConversationsCatchingUp,
								})}
								{/* The loading placeholder sits UNDER the first section it
								 *  stands in for, and the Groups header waits for data: a
								 *  skeleton floating above two empty headers read as content
								 *  belonging to neither (UX U1-5). `accessible` makes the
								 *  wrapper one element so its label is what a screen reader
								 *  hears, not three unlabeled bars (R1-6). */}
								{conversationsLoading ? (
									<View
										accessible
										className="px-4 py-3"
										testID={SURFACE.teamBridgeConversationsLoading}
										accessibilityLabel={t(
											"mobile.team_bridge.list.conversations_loading",
										)}
									>
										<Skeleton lines={3} ground={ground} />
									</View>
								) : (
									<>
										{conversationRows(
											sections.channels,
											org?.conversationsState === "ready"
												? t("mobile.team_bridge.list.channels_empty")
												: "",
										)}
										{sections.externalChannels.length > 0 && (
											<>
												{heading(
													t("mobile.team_bridge.crossing.section_external"),
												)}
												{conversationRows(sections.externalChannels, "")}
											</>
										)}
										{heading(t("mobile.team_bridge.list.groups"))}
										{conversationRows(
											sections.groups,
											org?.conversationsState === "ready"
												? t("mobile.team_bridge.list.groups_empty")
												: "",
										)}
									</>
								)}
							</>
						)}
						{!hidePeopleSections &&
							heading(t("mobile.team_bridge.list.people"), {
								show: peopleSection.catchingUp,
								testID: SURFACE.teamBridgePeopleCatchingUp,
							})}
						{!hidePeopleSections && peopleLoading && (
							<View
								accessible
								className="px-4 py-2"
								accessibilityLabel={t("mobile.team_bridge.list.people_loading")}
							>
								<Skeleton lines={2} ground={ground} />
							</View>
						)}
						{peopleSection.alert && !org?.peopleError?.mfa && (
							<View className="gap-2 px-4 py-2">
								<Text
									accessibilityRole="alert"
									className="text-body-sm text-danger"
								>
									{t("mobile.team_bridge.list.people_error")}
								</Text>
								<View className="self-start">
									<Button
										label={t("mobile.team_bridge.list.people_retry")}
										variant="outline"
										size="sm"
										testID={CONTROL.teamBridgePeopleRetry}
										onPress={retry}
									/>
								</View>
							</View>
						)}
						{!hidePeopleSections && (
							<>
								{!people.length && org?.peopleState === "ready" && (
									<Text className="px-4 py-1.5 text-body-sm text-ink-dim">
										{t("mobile.team_bridge.list.people_empty")}
									</Text>
								)}
								{people.map((person) => {
									const rowState = model.personRowState(
										person,
										state.selfAccountId,
									);
									const dm = model.dmWithPerson(
										conversations,
										person.account_id,
										state.selfAccountId,
									);
									const label = model.personLabel(person);
									const personSelected = Boolean(
										activeRoute?.tenantId === tenantId &&
											((dm && activeRoute.conversationId === dm.id) ||
												(activeRoute.conversationId === "new" &&
													activeRoute.kind === "person" &&
													activeRoute.accountId === person.account_id)),
									);
									return (
										<BridgeRow
											key={person.account_id}
											label={label}
											detail={
												rowState === "self"
													? t("mobile.team_bridge.list.self")
													: rowState === "unavailable"
														? t("mobile.team_bridge.list.person_unavailable")
														: rowState === "paused"
															? t("mobile.team_bridge.list.paused")
															: null
											}
											conversation={dm}
											selected={personSelected}
											current={personSelected && markCurrent}
											disabled={
												rowState === "unavailable" || rowState === "self"
											}
											testID={teamBridgePersonId(person.account_id)}
											profile={{
												subject: { person, agent: false },
												onOpen: setProfile,
												testID: teamBridgeProfileOpenId(person.account_id),
											}}
											onPress={() =>
												dm
													? existing(dm)
													: open({
															kind: "person",
															tenantId,
															accountId: person.account_id,
															label,
														})
											}
										/>
									);
								})}
								{org?.peopleIncomplete && (
									<Text className="px-4 py-1.5 text-body-sm text-ink-dim">
										{t("mobile.team_bridge.list.directory_incomplete")}
									</Text>
								)}
								{heading(t("mobile.team_bridge.list.chiefs"))}
								{!chiefs.length && org?.peopleState === "ready" && (
									<Text className="px-4 py-1.5 text-body-sm text-ink-dim">
										{t("mobile.team_bridge.list.chiefs_empty")}
									</Text>
								)}
								{chiefs.map((chief) => {
									const dm = model.dmWithAgent(
										conversations,
										chief.person.account_id,
									);
									const chiefSelected = Boolean(
										activeRoute?.tenantId === tenantId &&
											((dm && activeRoute.conversationId === dm.id) ||
												(activeRoute.conversationId === "new" &&
													activeRoute.kind === "agent" &&
													activeRoute.endpointId === chief.endpointId)),
									);
									return (
										<BridgeRow
											key={chief.endpointId}
											label={chief.label}
											detail={
												chief.paused
													? t("mobile.team_bridge.list.paused")
													: t("mobile.team_bridge.list.chief_role")
											}
											conversation={dm}
											selected={chiefSelected}
											current={chiefSelected && markCurrent}
											testID={teamBridgeChiefId(chief.endpointId)}
											profile={{
												subject: { person: chief.person, agent: true },
												onOpen: setProfile,
												testID: teamBridgeProfileOpenId(chief.endpointId),
											}}
											onPress={() =>
												dm
													? existing(dm)
													: open({
															kind: "agent",
															tenantId,
															ownerAccountId: chief.person.account_id,
															endpointId: chief.endpointId,
															label: chief.label,
														})
											}
										/>
									);
								})}
							</>
						)}
						{sections.directs.some((c) => !represented.has(c.id)) && (
							<>
								{heading(t("mobile.team_bridge.list.other_direct"))}
								{conversationRows(
									sections.directs.filter((c) => !represented.has(c.id)),
									"",
								)}
							</>
						)}
					</>
				)}
				{tenantId && state.blocked?.has(tenantId) && (
					<ManageBlocks key={scope} tenantId={tenantId} />
				)}
			</ScrollView>
			{tenantId && (
				<ProfileSheet
					key={scope}
					subject={
						selectedProfile?.scope === scope ? selectedProfile.subject : null
					}
					tenantId={tenantId}
					onClose={() => setProfile(null)}
					onBeforeOpen={onBeforeOpen}
				/>
			)}
			{!embedded && (
				<OrgSwitcherSheet
					visible={switching}
					onClose={() => setSwitching(false)}
				/>
			)}
		</DirectoryProviders>
	);
}

function ListContent() {
	useRestoreLastTarget();
	return (
		<Screen
			title={t("mobile.team_bridge.title")}
			titleNode={<BridgeThreadTitle title={t("mobile.team_bridge.title")} />}
			headerLeading={<BridgeBack />}
			scroll={false}
			testID={SCREEN.teamBridgeList}
		>
			<BridgeDirectory />
		</Screen>
	);
}

export default function TeamBridgeListScreen() {
	const embedded = useEmbeddedBridge();
	return (
		<>
			{/* Outside the gate: rule 7 (no private org) must act while the
			 *  no-plan gate is what would otherwise paint. */}
			{!embedded && <CommunityOpening />}
			<BridgeGate>
				<ListContent />
			</BridgeGate>
		</>
	);
}
