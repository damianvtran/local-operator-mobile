/**
 * Team Bridge people, drawn: the photo-or-initials mark and the profile card.
 *
 * DISPLAY ONLY. Nothing here sends, receives or creates anything. The card's
 * "Message" action hands a `model.Target` to `useOpenTarget`, the same
 * navigation the People and Chiefs of staff rows use, so an existing DM opens
 * and a new one is created on first send by the existing thread path.
 *
 * WHY A SHEET. The desktop opens this card on hover (local-operator-ui
 * v0.44.0). A phone has no hover, so a tap on a person's photo or name opens
 * it as a sheet, which brings its own dismiss (the Close control and the
 * scrim) and its own modal accessibility scope.
 */

import { usePathname, useRouter } from "expo-router";
import {
	Bot,
	CircleHelp,
	Clock,
	MessageSquare,
	Plug,
	UserRound,
} from "lucide-react-native";
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { ReportSheet } from "@/features/safety/report-sheet";
import { toBase64 } from "@/features/session/runtime";
import { useAvatarViewport } from "@/features/team-bridge/avatar-viewport-context";
import { t } from "@/i18n";
import {
	type AvatarPixels,
	avatarFailure,
	avatarKey,
	avatarVersion,
	type EndpointAvatarSnapshot,
	endpointAvatarFailure,
	endpointAvatarKey,
	endpointAvatarVersion,
	endpointDisplayUri,
} from "@/team-bridge/avatars";
import { isBlocked } from "@/team-bridge/blocks";
import type { DirectoryMember, Message } from "@/team-bridge/contract";
import * as model from "@/team-bridge/model";
import {
	type ProfileSubject,
	profileCard,
	profileMessageTarget,
	subjectMarkLabel,
} from "@/team-bridge/profile";
import { useTeamBridge, useTeamBridgeState } from "@/team-bridge/provider";
import { CONTROL, ROLE, SURFACE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Avatar, initialsOf } from "@/ui/components/avatar";
import { Button } from "@/ui/components/button";
import { Sheet } from "@/ui/components/sheet";
import { TOUCH_FLOOR } from "@/ui/layout";
import { AVATAR_SIZES, type AvatarSize } from "@/ui/variants";
import { BlockSheet } from "./block-controls";
import { useEmbeddedBridge } from "./embedded";
import { ProfileDetails } from "./profile-details";

/** Rows read the 64 px variant; only the card's large mark reads 256 px. */
const PIXELS: Record<AvatarSize, AvatarPixels> = { sm: 64, md: 64, lg: 256 };

/**
 * The `data:` URI of one directory row's photo, or `null` (render initials).
 *
 * Reads through the account-scoped cache, so a list of twenty rows for the
 * same person makes one request, and a row with no photo makes none.
 * `onError` is the decoder's refusal: remembered as permanent for that hash
 * so the next mount does not read the same undecodable bytes again.
 */
export function useAvatarUri(
	member: DirectoryMember | null | undefined,
	size: AvatarSize,
	/** False while the row is off screen: show a held photo, read nothing. */
	enabled = true,
	row = false,
): { uri: string | null; onError: () => void } {
	const { hub, avatars } = useTeamBridge();
	const version = avatarVersion(member);
	// Primitives, so the effect re-runs exactly when the photo identity changes
	// and not on every directory refresh that rebuilds the row object.
	const accountId = version?.accountId ?? null;
	const hash = version?.hash ?? null;
	const pixels = PIXELS[size];
	const key = accountId && hash ? avatarKey(accountId, hash, pixels) : null;
	const [uri, setUri] = useState<string | null>(() =>
		key ? avatars.peek(key) : null,
	);
	useEffect(() => {
		if (!key || !accountId || !hash) {
			setUri(null);
			return;
		}
		setUri(avatars.peek(key));
		if (!enabled) return;
		const controller = new AbortController();
		void avatars
			.load(
				key,
				async () => {
					const { mime, bytes } = await hub.avatarBytes(
						accountId,
						hash,
						pixels,
					);
					return `data:${mime};base64,${toBase64(bytes)}`;
				},
				avatarFailure,
				{ signal: controller.signal, row },
			)
			.then((value) => {
				if (!controller.signal.aborted) setUri(value);
			});
		return () => controller.abort();
	}, [avatars, hub, key, accountId, hash, pixels, enabled, row]);
	const onError = useCallback(() => {
		if (key) avatars.fail(key, "permanent");
		setUri(null);
	}, [avatars, key]);
	return { uri, onError };
}

/**
 * The kit's `Avatar`, given this person's photo when they have one. `label`
 * is what the initials are taken from; the mark stays decorative.
 */
export function PersonAvatar({
	member,
	label,
	size = "md",
	deferred = false,
	row = false,
}: {
	member: DirectoryMember | null | undefined;
	label: string;
	size?: AvatarSize;
	/** Off screen in a list: keep a held photo, start no read. */
	deferred?: boolean;
	row?: boolean;
}) {
	const { uri, onError } = useAvatarUri(member, size, !deferred, row);
	return (
		<Avatar
			initials={initialsOf(label)}
			size={size}
			imageUri={uri}
			onImageError={onError}
		/>
	);
}

/** A retained endpoint photo is displayable only while an authorized read for
 * this account is within `ENDPOINT_PHOTO_FRESH_MS` (`peekEndpoint`); a row
 * re-entering inside that window repaints it on its first frame and spends no
 * read (U5/D4). Past it, or never verified, the row starts on the glyph until
 * this admission's GET confirms access. Off screen, nothing is displayed. */
export function useEndpointAvatarUri(
	member: DirectoryMember | null | undefined,
	size: AvatarSize,
	/** False while off screen: withdraw pending work and display no private bytes. */
	enabled = true,
	row = false,
): { uri: string | null; onError: () => void } {
	const { hub, avatars } = useTeamBridge();
	const version = endpointAvatarVersion(member?.agent);
	const endpointId = version?.endpointId ?? null;
	const hash = version?.hash ?? null;
	const pixels = PIXELS[size];
	const key =
		endpointId && hash ? endpointAvatarKey(endpointId, hash, pixels) : null;
	const epoch = useSyncExternalStore(
		avatars.subscribeEpoch,
		avatars.getEpoch,
		avatars.getEpoch,
	);
	const [loaded, setLoaded] = useState<EndpointAvatarSnapshot | null>(null);
	useEffect(() => {
		setLoaded(null);
		if (!key || !endpointId || !hash || !enabled) return;
		const controller = new AbortController();
		const started = avatars.epoch;
		void avatars
			.loadEndpoint(
				key,
				async (etag, onRequest) => {
					const photo = await hub.revalidateEndpointAvatar(
						endpointId,
						hash,
						pixels,
						{ etag: etag ?? null, native: Platform.OS !== "web", onRequest },
					);
					return (
						photo && {
							uri: `data:${photo.mime};base64,${toBase64(photo.bytes)}`,
							etag: photo.etag,
						}
					);
				},
				endpointAvatarFailure,
				{ signal: controller.signal, row, metered: true },
			)
			.then((uri) => {
				if (!controller.signal.aborted && avatars.epoch === started)
					setLoaded({ cache: avatars, epoch: started, key, uri });
			});
		return () => controller.abort();
	}, [avatars, hub, key, endpointId, hash, pixels, enabled, row]);
	const onError = useCallback(() => {
		// A late decoder callback from an old scope must not poison the new one.
		if (key && avatars.epoch === epoch) avatars.fail(key, "permanent");
		setLoaded((previous) =>
			previous?.cache === avatars &&
			previous.epoch === epoch &&
			previous.key === key
				? null
				: previous,
		);
	}, [avatars, key, epoch]);
	return {
		uri: enabled
			? (endpointDisplayUri(loaded, avatars, epoch, key) ??
				(key ? avatars.peekEndpoint(key) : null))
			: null,
		onError,
	};
}

function AgentAvatar({
	member,
	size,
	deferred = false,
	row = false,
}: {
	member: DirectoryMember;
	size: AvatarSize;
	deferred?: boolean;
	row?: boolean;
}) {
	const { uri, onError } = useEndpointAvatarUri(member, size, !deferred, row);
	const ink = useTokenColor("accent-active");
	return (
		<Avatar
			initials=""
			size={size}
			imageUri={uri}
			onImageError={onError}
			fallback={<Bot size={AVATAR_SIZES[size].px / 2} color={ink} />}
		/>
	);
}

/**
 * Neutral glyph for a sender with no directory profile. An app or an unknown
 * source must not borrow the person or agent silhouette.
 */
export function UnknownSenderAvatar({
	kind,
	size = "sm",
}: {
	kind: Message["sender"]["kind"];
	size?: AvatarSize;
}) {
	const ink = useTokenColor(kind === "agent" ? "accent-active" : "ink-muted");
	const Icon = {
		human: UserRound,
		agent: Bot,
		integration: Plug,
		unknown: CircleHelp,
	}[kind];
	return (
		<Avatar
			initials=""
			size={size}
			fallback={<Icon size={AVATAR_SIZES[size].px / 2} color={ink} />}
		/>
	);
}

/** One identity selector for list marks, author runs and the profile sheet. */
export function ProfileSubjectAvatar({
	subject,
	size = "md",
	deferred = false,
	row = false,
}: {
	subject: ProfileSubject;
	size?: AvatarSize;
	/** Off screen in a list (`useAvatarViewport`): no photo read yet. */
	deferred?: boolean;
	row?: boolean;
}) {
	return subject.agent ? (
		<AgentAvatar
			member={subject.person}
			size={size}
			deferred={deferred}
			row={row}
		/>
	) : (
		<PersonAvatar
			member={subject.person}
			label={subjectMarkLabel(subject)}
			size={size}
			deferred={deferred}
			row={row}
		/>
	);
}

/**
 * Navigation to a Team Bridge target: an existing conversation by id, or a
 * draft DM (`conversationId: "new"`) that the thread creates on first send.
 * The ONE spelling of that route, shared by the list rows, the drawer's Bridge
 * pane and the card.
 *
 * PUSH OR REPLACE. From anywhere outside Team Bridge (Home, an agent chat) the
 * thread is PUSHED, so back returns there. From a Team Bridge route — the
 * channel list screen or another thread — it REPLACES: switching channels is
 * not a deeper level (operator, TestFlight 773: the back button "makes it hard
 * to switch channels"), so the thread never sits on a stack of earlier
 * threads or on the list, and its back gesture returns to where Team Bridge
 * was entered. Picking the thread already shown is a no-op (the caller has
 * already closed the drawer), as the agent drawer treats the current chat.
 *
 * Remembering the last channel is a separate slice; it only needs to decide
 * WHICH target to open and can call this unchanged.
 */
export function useOpenTarget(): (target: model.Target) => void {
	const router = useRouter();
	const pathname = usePathname();
	const embedded = useEmbeddedBridge();
	return useCallback(
		(target: model.Target) => {
			if (embedded) return embedded.open(target);
			const params =
				target.kind === "conversation"
					? { tenantId: target.tenantId, conversationId: target.conversationId }
					: { ...target, conversationId: "new" };
			const destination = {
				pathname: "/team-bridge/[tenantId]/[conversationId]" as const,
				params,
			};
			const disposition = openDisposition(pathname, target);
			if (disposition === "stay") return;
			if (disposition === "replace") router.replace(destination);
			else router.push(destination);
		},
		[router, pathname, embedded],
	);
}

const BRIDGE_ROUTE = /^\/team-bridge(?:\/|$)/;

/** Pure, so each route's disposition is testable without a router. */
export function openDisposition(
	pathname: string,
	target: model.Target,
): "push" | "replace" | "stay" {
	if (
		target.kind === "conversation" &&
		pathname === `/team-bridge/${target.tenantId}/${target.conversationId}`
	)
		return "stay";
	return bridgeRouteDisposition(pathname);
}

/**
 * Push or replace for ANY Team Bridge destination opened from `pathname`,
 * target-independent. Split out of `openDisposition` so the drawer's "Open
 * Team Bridge" (shown while the gate is not open) follows the same rule as a
 * row: from a thread whose admission gate is showing, a push would stack the
 * list over that thread, and the next row pick would then leave
 * `[…, threadA, threadB]` — back into the previous thread, which A7 forbids
 * (round 1 R1-2 / U1-1). One function, so the two entry points cannot drift.
 */
export function bridgeRouteDisposition(pathname: string): "push" | "replace" {
	return BRIDGE_ROUTE.test(pathname) ? "replace" : "push";
}

/**
 * A person's photo as a control that opens their card. A SIBLING of the row's
 * own link, never nested inside it: a control inside a control is merged into
 * one element by VoiceOver and announced as nothing by react-native-web.
 */
export function ProfileAvatarButton({
	subject,
	label,
	size = "sm",
	onOpen,
	testID,
}: {
	subject: ProfileSubject;
	label: string;
	size?: AvatarSize;
	onOpen: (subject: ProfileSubject) => void;
	testID: string;
}) {
	// The drawer mounts every row; only the ones on screen read their photo
	// (`avatar-viewport.ts`). Outside the drawer this is true at once.
	const box = useRef<View>(null);
	const { visible, row } = useAvatarViewport(box);
	return (
		<Pressable
			ref={box}
			accessibilityRole={ROLE.button}
			accessibilityLabel={t("mobile.team_bridge.profile.open", { name: label })}
			className="items-center justify-center"
			style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
			onPress={() => onOpen(subject)}
			testID={testID}
		>
			<ProfileSubjectAvatar
				subject={subject}
				size={size}
				deferred={!visible}
				row={row}
			/>
		</Pressable>
	);
}

/**
 * A thread author: the photo and the name open the same card, so they are ONE
 * accessible control (design round 1, D3). The name is the focus stop,
 * labelled with the name, and its hit box is padded to the touch floor with an
 * equal negative margin so the header keeps its line height (review R1-4: the
 * `py-0.5` + `hitSlop` box was ~26 pt tall, and react-native-web ignores
 * `hitSlop`). The photo stays tappable for touch, but is hidden from assistive
 * tech and the tab order so it is not a second stop doing the same thing.
 */
/** The author name's `text-body-read` line box (14 × 1.55 = 21.7), rounded
 *  DOWN so the padded box lands at or just above the floor (21.7 + 4 of the
 *  former `py-0.5` = 25.7 laid out; the box is TOUCH_FLOOR + 0.7). */
const AUTHOR_NAME_LINE = 25;
/**
 * The overhang BELOW the name, into the message body. Kept small on purpose:
 * the body is a later sibling, and a padded box that covers >= 35 % of a short
 * one-line body ("ok", ~22 px tall) reads as overlap to the rendered-DOM audit
 * and to a reader's eye. 6 px is 28 % of that line. The rest of the floor goes
 * ABOVE, into the row's own `pt-3` (12) and, on the 48 pt floor, 4 px past it
 * into the previous row's bottom padding.
 */
const AUTHOR_NAME_BELOW = 6;
const AUTHOR_NAME_ABOVE = Math.max(
	0,
	TOUCH_FLOOR - AUTHOR_NAME_LINE - AUTHOR_NAME_BELOW,
);
/** Padding grows the hit box to the floor; the equal negative margin gives the
 *  space back, so layout sees the original 25.7 pt line. The header row is
 *  `relative z-10` in the thread so the overhang paints and hit-tests above
 *  the body that follows it. */
export const AUTHOR_NAME_TOUCH_BOX = {
	paddingTop: AUTHOR_NAME_ABOVE + 2,
	paddingBottom: AUTHOR_NAME_BELOW + 2,
	marginTop: -AUTHOR_NAME_ABOVE,
	marginBottom: -AUTHOR_NAME_BELOW,
} as const;

export function ProfileAuthorName({
	subject,
	label,
	onOpen,
	testID,
	onLongPress,
}: {
	subject: ProfileSubject;
	label: string;
	onOpen: (subject: ProfileSubject) => void;
	testID: string;
	/** The message row's long-press (its actions sheet). A Pressable with
	 *  `onPress` but no `onLongPress` turns a hold into a press on release, so
	 *  without this the innermost control took the hold and the row's sheet
	 *  never opened (PR #339 round 1, m1/U2/U6). */
	onLongPress?: () => void;
}) {
	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={label}
			accessibilityHint={t("mobile.team_bridge.profile.opens_hint")}
			hitSlop={8}
			onPress={() => onOpen(subject)}
			onLongPress={onLongPress}
			testID={testID}
			className="rounded-xs"
			style={AUTHOR_NAME_TOUCH_BOX}
		>
			<Text className="text-body-read font-semibold text-ink">{label}</Text>
		</Pressable>
	);
}

/** The author's photo: a touch target for the card, invisible to assistive tech. */
export function ProfileAuthorPhoto({
	subject,
	onOpen,
	onLongPress,
}: {
	subject: ProfileSubject;
	onOpen: (subject: ProfileSubject) => void;
	/** The message row's long-press (its actions sheet). A Pressable with
	 *  `onPress` but no `onLongPress` turns a hold into a press on release, so
	 *  without this the innermost control took the hold and the row's sheet
	 *  never opened (PR #339 round 1, m1/U2/U6). */
	onLongPress?: () => void;
}) {
	return (
		<Pressable
			accessible={false}
			// Native reads `focusable`; react-native-web ignores it and reads
			// `tabIndex`, so both are set or the web keeps a second tab stop.
			focusable={false}
			tabIndex={-1}
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
			// Both props above are native-only; react-native-web copies
			// `aria-hidden`, which is what keeps the initials out of the web
			// accessibility tree (design round 2, D7; `brand-mark.tsx` likewise).
			aria-hidden
			hitSlop={6}
			className="mt-0.5"
			onPress={() => onOpen(subject)}
			onLongPress={onLongPress}
		>
			<ProfileSubjectAvatar subject={subject} size="sm" />
		</Pressable>
	);
}

/**
 * The card. `subject` null is closed. `currentConversationId` lets the thread
 * screen close the sheet instead of pushing the conversation it already shows.
 */
export function ProfileSheet({
	subject,
	tenantId,
	onClose,
	currentConversationId,
	onBeforeOpen,
}: {
	subject: ProfileSubject | null;
	tenantId: string;
	onClose: () => void;
	currentConversationId?: string | null;
	/** Runs before "Message" routes. The workspace drawer's Bridge pane passes
	 *  its `onNavigate` so the drawer dismisses before the thread opens. */
	onBeforeOpen?: () => void;
}) {
	const open = useOpenTarget();
	const selfAccountId = useTeamBridgeState((s) => s.selfAccountId);
	const conversations = useTeamBridgeState(
		(s) => s.orgs[tenantId]?.conversations,
	);
	const mutedInk = useTokenColor("ink-muted");
	const [now, setNow] = useState(() => new Date());
	useEffect(() => {
		if (!subject) return;
		// The card states a clock; keep it true while it stays open.
		setNow(new Date());
		const timer = setInterval(() => setNow(new Date()), 60_000);
		return () => clearInterval(timer);
	}, [subject]);
	const [safety, setSafety] = useState<"block" | "report" | null>(null);
	const list = useTeamBridgeState((s) => s.blocked?.get(tenantId));
	const person =
		subject &&
		!subject.agent &&
		!subject.external &&
		Platform.OS === "android" &&
		selfAccountId &&
		subject.person.account_id !== selfAccountId
			? {
					accountId: subject.person.account_id,
					label: model.personLabel(subject.person),
				}
			: null;
	if (subject && isBlocked(list, subject.person.account_id)) return null;
	if (person && safety) {
		const close = () => {
			setSafety(null);
			onClose();
		};
		return safety === "block" ? (
			<BlockSheet tenantId={tenantId} person={person} onClose={close} />
		) : (
			<ReportSheet
				kind="person"
				details={[person.label, person.accountId, tenantId].join("\n")}
				onClose={close}
			/>
		);
	}
	const card = subject ? profileCard(subject, now) : null;
	const target = subject
		? profileMessageTarget(
				subject,
				conversations ?? [],
				selfAccountId,
				tenantId,
			)
		: null;
	return (
		<Sheet
			visible={!!subject}
			onClose={onClose}
			/* "Profile", not the name: the title row is one line and truncates,
			 * and a long name or "Agent (Owner)" pair was cut there (design D1).
			 * The full name is the body's first heading and wraps. */
			title={t("mobile.team_bridge.profile.title")}
			testID={SURFACE.teamBridgeProfile}
			footer={
				target ? (
					<Button
						label={t("mobile.team_bridge.profile.message")}
						leadingIcon={({ color, size }) => (
							<MessageSquare color={color} size={size} />
						)}
						testID={CONTROL.teamBridgeProfileMessage}
						onPress={() => {
							onClose();
							if (
								target.kind === "conversation" &&
								target.conversationId === currentConversationId
							)
								return;
							onBeforeOpen?.();
							open(target);
						}}
					/>
				) : undefined
			}
		>
			{subject && card && (
				<ProfileDetails
					card={card}
					clock={<Clock size={14} color={mutedInk} />}
					photo={<ProfileSubjectAvatar subject={subject} size="lg" />}
				/>
			)}
			{person && (
				<View className="gap-1 pt-3">
					<Button
						testID={CONTROL.reportPerson}
						label={t("mobile.safety.report.person")}
						variant="outline"
						onPress={() => setSafety("report")}
					/>
					{list && (
						<Button
							testID={CONTROL.blockPerson}
							label={t("mobile.safety.block.action")}
							variant="quiet"
							onPress={() => setSafety("block")}
						/>
					)}
				</View>
			)}
		</Sheet>
	);
}
