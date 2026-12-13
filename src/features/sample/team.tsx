import { Bell, Ellipsis } from "lucide-react-native";
import { useRef, useState } from "react";
import {
	Pressable,
	ScrollView,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BridgeComposerDock } from "@/features/team-bridge/composer-dock";
import { EmojiCapture } from "@/features/team-bridge/emoji-capture";
import { BridgeRow } from "@/features/team-bridge/list-screen";
import { buildMentionCandidates } from "@/features/team-bridge/mentions/candidates";
import {
	editDraft,
	type MentionDraft,
	mentionView,
	pickMention,
} from "@/features/team-bridge/mentions/mention-state";
import { MentionStrip } from "@/features/team-bridge/mentions/mention-strip";
import {
	MessageActionsSheet,
	quickReactionCells,
} from "@/features/team-bridge/message-actions-sheet";
import { ProfileDetails } from "@/features/team-bridge/profile-details";
import { ReactionPillsView } from "@/features/team-bridge/reaction-pills";
import { ReplyThreadChip } from "@/features/team-bridge/reply-thread-chip";
import {
	BridgeComposerField,
	BridgeThreadTitle,
} from "@/features/team-bridge/thread-chrome";
import { activeLocale, t } from "@/i18n";
import type { Message, Notify } from "@/team-bridge/contract";
import { messageTime } from "@/team-bridge/model";
import { profileCard } from "@/team-bridge/profile";
import { QUICK_EMOJI } from "@/team-bridge/reactions";
import { replyThreadSummary } from "@/team-bridge/reply-threads";
import {
	CONTROL,
	SURFACE,
	sampleActionsId,
	sampleNotificationOptionId,
	sampleProfileId,
	sampleRoomId,
	teamBridgeMessageId,
} from "@/ui/a11y";
import {
	Avatar,
	Button,
	Chip,
	IconButton,
	initialsOf,
	SectionHeader,
	Sheet,
} from "@/ui/components";
import { TOUCH_FLOOR } from "@/ui/layout";
import { OrganizationPicker, type SampleAccess } from "./access";
import {
	blankDraft,
	organizationName,
	people,
	post,
	type Room,
	react,
} from "./bridge";

export type ChatPage = { kind: "chat"; id: string; root?: string };

export function TeamDirectory({
	access,
	rooms,
	open,
}: {
	access: SampleAccess;
	rooms: Room[];
	open: (id: string) => void;
}) {
	return (
		<View className="gap-3">
			<Text className="text-title text-ink" accessibilityRole="header">
				{t("mobile.team_bridge.title")}
			</Text>
			<Text className="text-body-sm text-ink-muted">
				{t(
					access.account === "team"
						? "mobile.sample.bridge"
						: "mobile.sample.personal_limits",
				)}
			</Text>
			{access.account === "team" ? (
				<OrganizationPicker access={access} />
			) : null}
			{rooms.map(({ conversation }) => (
				<View key={conversation.id}>
					<SectionHeader
						label={t(
							conversation.kind === "channel"
								? "mobile.team_bridge.list.channels"
								: conversation.members[1]?.kind === "agent"
									? "mobile.chrome.drawer.agents"
									: "mobile.team_bridge.list.people",
						)}
					/>
					<BridgeRow
						conversation={conversation}
						label={conversation.name ?? conversation.id}
						onPress={() => open(conversation.id)}
						testID={sampleRoomId(conversation.id)}
					/>
				</View>
			))}
		</View>
	);
}

const notifyLabels = () => ({
	all: t("mobile.team_bridge.thread.notify_all"),
	mention: t("mobile.team_bridge.thread.notify_mentions"),
	mute: t("mobile.team_bridge.thread.notify_mute"),
});

/** Render the same directory, profile, message controls and keyboard dock, but
 * never mount account-scoped attachments, avatar fetches, markdown links, or
 * a store-backed action. Even link-shaped drafts stay plain text. */
export function SampleThread({
	room,
	root,
	update,
	open,
}: {
	room: Room;
	root?: string;
	update: (change: (room: Room) => Room) => void;
	open: (page: ChatPage) => void;
}) {
	const { width } = useWindowDimensions();
	const insets = useSafeAreaInsets();
	const locale = activeLocale();
	const scroll = useRef<ScrollView>(null);
	const scrollOnSend = useRef(false);
	const [target, setTarget] = useState<Message | null>(null);
	const [emojiTarget, setEmojiTarget] = useState<string | null>(null);
	const [notify, setNotify] = useState(false);
	const [profile, setProfile] = useState(false);
	const { conversation, messages, drafts } = room;
	const key = root ?? "main";
	const draft = drafts[key] ?? blankDraft();
	const items = messages.filter(
		(m) => m.thread_root_id === root || m.id === root,
	);
	const setDraft = (next: MentionDraft) =>
		update((current) => ({
			...current,
			drafts: { ...current.drafts, [key]: next },
		}));
	const candidates = buildMentionCandidates({
		conversation,
		people: [],
		selfAccountId: "sample-me",
	});
	const mentions = mentionView(draft, candidates);
	const directory = people(conversation.tenant_id);
	const person = directory[0];
	const reply = (id: string) =>
		open({ kind: "chat", id: conversation.id, root: id });
	const toggle = (id: string, emoji: string) => {
		update((current) => react(current, id, emoji));
		setTarget(null);
		setEmojiTarget(null);
	};
	const send = () => {
		const now = new Date().toISOString();
		scrollOnSend.current = true;
		update((current) => post(current, root, now));
	};
	const labels = notifyLabels();
	return (
		<>
			<View className="flex-row items-center gap-2 px-4">
				<BridgeThreadTitle
					title={
						root
							? t("mobile.team_bridge.reply_thread.title")
							: (conversation.name ?? "")
					}
					subtitle={
						root ? conversation.name : organizationName(conversation.tenant_id)
					}
				/>
				<IconButton
					testID={CONTROL.sampleRoomNotifications}
					accessibilityLabel={t("mobile.team_bridge.thread.notifications")}
					active={conversation.muted}
					icon={(props) => <Bell {...props} />}
					onPress={() => setNotify(true)}
				/>
			</View>
			<ScrollView
				ref={scroll}
				onContentSizeChange={() => {
					if (scrollOnSend.current)
						scroll.current?.scrollToEnd({ animated: false });
					scrollOnSend.current = false;
				}}
				keyboardShouldPersistTaps="handled"
				className="flex-1"
				contentContainerClassName="gap-2 px-4 py-2"
				testID={SURFACE.sampleMessages}
			>
				{items.map((m) => {
					const summary = !root && replyThreadSummary(m);
					const sender = m.sender.display_label;
					const name = (
						<Text className="text-body-read font-semibold text-ink">
							{sender}
						</Text>
					);
					return (
						<View key={m.id} testID={teamBridgeMessageId(m.id)}>
							<View className="flex-row items-center gap-2">
								<Avatar initials={initialsOf(sender)} size="sm" />
								<View
									className="flex-1 items-start"
									style={{ minWidth: TOUCH_FLOOR }}
								>
									{m.sender.account_id === person?.account_id ? (
										<Pressable
											accessibilityRole="button"
											accessibilityLabel={sender}
											accessibilityHint={t(
												"mobile.team_bridge.profile.opens_hint",
											)}
											className="max-w-full items-start justify-center rounded-xs active:bg-row-hover web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent"
											style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
											onPress={() => setProfile(true)}
											testID={sampleProfileId(m.id)}
										>
											{name}
										</Pressable>
									) : (
										name
									)}
								</View>
								<Text className="shrink text-meta text-ink-muted">
									{messageTime(m.created_at, locale)}
								</Text>
								<IconButton
									accessibilityLabel={t("mobile.team_bridge.actions.title")}
									icon={(props) => <Ellipsis {...props} />}
									onPress={() => setTarget(m)}
									testID={sampleActionsId(m.id)}
								/>
							</View>
							<View className="ps-10">
								<Text
									className="text-body-read text-ink"
									onLongPress={() => setTarget(m)}
								>
									{m.body}
								</Text>
								<ReactionPillsView
									rows={m.reactions ?? []}
									locale={locale}
									canReact
									onToggle={(emoji) => toggle(m.id, emoji)}
									onAdd={() => setTarget(m)}
								/>
								{summary ? (
									<ReplyThreadChip
										rootId={m.id}
										summary={summary}
										people={directory}
										locale={locale}
										onOpen={reply}
									/>
								) : null}
							</View>
						</View>
					);
				})}
			</ScrollView>
			<BridgeComposerDock
				bottomInset={insets.bottom}
				testID={SURFACE.sampleBridgeComposer}
			>
				{mentions ? (
					<MentionStrip
						view={mentions}
						directoryMissing={false}
						onPick={(candidate) =>
							setDraft(pickMention(draft, mentions.query, candidate, false))
						}
					/>
				) : null}
				<BridgeComposerField
					label={t("mobile.team_bridge.thread.message")}
					placeholder={t(
						root
							? "mobile.team_bridge.reply_thread.reply"
							: "mobile.team_bridge.thread.message",
					)}
					draft={draft.text}
					onDraftChange={(text) => setDraft(editDraft(draft, text))}
					sending={false}
					sendLabel={t("mobile.team_bridge.thread.send")}
					sendDisabled={!draft.text.trim()}
					onSend={send}
				/>
			</BridgeComposerDock>
			{notify ? (
				<Sheet
					visible
					title={t("mobile.team_bridge.thread.notify_sheet")}
					onClose={() => setNotify(false)}
					testID={SURFACE.sampleNotifySheet}
				>
					<View className="gap-2">
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.sample.limits")}
						</Text>
						{(Object.keys(labels) as Notify[]).map((option) => (
							<Chip
								key={option}
								label={labels[option]}
								labelTypography="prose"
								selected={(conversation.notify ?? "all") === option}
								onPress={() => {
									update((current) => ({
										...current,
										conversation: {
											...current.conversation,
											notify: option,
											muted: option === "mute",
										},
									}));
									setNotify(false);
								}}
								testID={sampleNotificationOptionId(option)}
							/>
						))}
					</View>
				</Sheet>
			) : null}
			{profile && person ? (
				<Sheet
					visible
					title={t("mobile.team_bridge.profile.title")}
					onClose={() => setProfile(false)}
					testID={SURFACE.sampleProfile}
				>
					<ProfileDetails
						card={profileCard({ person, agent: false }, new Date(), locale)}
						photo={
							<Avatar initials={initialsOf(person.display_label)} size="lg" />
						}
					/>
					<Button
						label={t("mobile.team_bridge.profile.message")}
						onPress={() => {
							setProfile(false);
							if (root || conversation.id !== person.account_id)
								open({ kind: "chat", id: person.account_id });
						}}
						testID={CONTROL.sampleProfileMessage}
					/>
				</Sheet>
			) : null}
			{target ? (
				<MessageActionsSheet
					visible
					actions={root ? [] : ["reply_in_thread"]}
					onClose={() => setTarget(null)}
					onChoose={() => {
						setTarget(null);
						reply(target.id);
					}}
					quick={{
						emoji: QUICK_EMOJI.slice(0, quickReactionCells(width) - 1),
						mine: new Set(
							target.reactions
								?.filter((r) => r.reacted_by_me)
								.map((r) => r.emoji),
						),
						onPick: (emoji) => toggle(target.id, emoji),
						onMore: () => {
							setEmojiTarget(target.id);
							setTarget(null);
						},
					}}
				/>
			) : null}
			{emojiTarget ? (
				<EmojiCapture
					active
					onPick={(emoji) => toggle(emojiTarget, emoji)}
					onCancel={() => setEmojiTarget(null)}
				/>
			) : null}
		</>
	);
}
