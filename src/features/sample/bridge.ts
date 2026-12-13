import type { MentionDraft } from "@/features/team-bridge/mentions/mention-state";
import { t } from "@/i18n";
import type {
	Conversation,
	DirectoryMember,
	Message,
	Participant,
} from "@/team-bridge/contract";
import { toggleReaction } from "@/team-bridge/reactions";

export type SampleOrganization = "sample-club" | "sample-studio";
export const organizationName = (id: string) =>
	t(id === "sample-club" ? "mobile.sample.channel" : "mobile.sample.studio");

export interface Room {
	conversation: Conversation;
	messages: Message[];
	drafts: Record<string, MentionDraft>;
}

export const blankDraft = (): MentionDraft => ({
	text: "",
	caret: 0,
	tokens: [],
	queryEnabled: false,
	dismissedAt: null,
});

function member(
	id: string,
	label: string,
	kind: Participant["kind"] = "human",
): Participant {
	return {
		account_id: id,
		display_label: label,
		kind,
		role: "member",
		state: "active",
	};
}

export const people = (tenant: string): DirectoryMember[] => [
	{
		account_id: "sample-mina",
		display_label: "Mina",
		role: "member",
		bridge_enabled: true,
		bridge_state: "active",
		profile: {
			title: organizationName(tenant),
			description: t("mobile.sample.prompt"),
		},
	},
];

function message(
	room: string,
	seq: number,
	author: Participant,
	body: string,
	at: string,
	root?: string,
): Message {
	return {
		id: `${room}-${seq}`,
		conversation_id: room,
		seq,
		sender: author,
		body,
		origin: author.kind,
		created_at: at,
		thread_root_id: root,
	};
}

export function sampleRooms(now: Date, tenant: SampleOrganization): Room[] {
	const at = now.toISOString();
	const me = member("sample-me", t("mobile.session.hub_label.you"));
	const observer = member("sample-mina", "Mina");
	const agent = member("sample-vega", "Vega", "agent");
	function room(
		id: string,
		name: string,
		peer: Participant,
		channel = false,
	): Room {
		const root = message(
			id,
			1,
			peer,
			peer.kind === "agent"
				? t("mobile.sample.map_result")
				: t("mobile.sample.chat"),
			at,
		);
		const messages = [root];
		if (channel) {
			root.reactions = [
				{
					emoji: "👍",
					count: 1,
					reacted_by_me: false,
					sample_labels: [peer.display_label],
				},
			];
			root.reply_count = 1;
			root.last_reply_at = at;
			root.reply_participants = [agent.display_label];
			messages.push(
				message(id, 2, agent, t("mobile.sample.kit_result"), at, root.id),
			);
		}
		return {
			conversation: {
				id,
				name,
				tenant_id: tenant,
				kind: channel ? "channel" : "dm",
				visibility: channel ? "tenant" : "private",
				agent_capable: true,
				status: "open",
				created_by: peer.account_id,
				last_message_at: at,
				latest_seq: messages.length,
				members: channel ? [me, peer, agent] : [me, peer],
				last_read_seq: 0,
				unread_count: 1,
				muted: false,
			},
			messages,
			drafts: {},
		};
	}
	return [
		room(
			tenant === "sample-club" ? "sample-sky" : "sample-map",
			t(
				tenant === "sample-club"
					? "mobile.sample.guide"
					: "mobile.sample.check",
			),
			observer,
			true,
		),
		room("sample-mina", observer.display_label, observer),
		room("sample-vega", agent.display_label, agent),
	];
}

/** A single local state transition both appends the draft and supplies the
 * clearly labelled reply. No dispatch, retry envelope, access grant or clock
 * from the live account can enter here. Thread counts follow the same pair. */
export function post(room: Room, root: string | undefined, at: string): Room {
	const draft = room.drafts[root ?? "main"];
	const { id, members } = room.conversation;
	const [me, peer] = members;
	if (!draft?.text.trim() || !me || !peer) return room;
	if (root && !room.messages.some((m) => m.id === root && !m.thread_root_id))
		return room;
	const messages = room.messages.map((m) =>
		m.id !== root
			? m
			: {
					...m,
					reply_count: (m.reply_count ?? 0) + 2,
					last_reply_at: at,
					reply_participants: [
						...new Set([
							...(m.reply_participants ?? []),
							me.display_label,
							peer.display_label,
						]),
					],
				},
	);
	messages.push(message(id, messages.length + 1, me, draft.text, at, root));
	messages.push(
		message(
			id,
			messages.length + 1,
			peer,
			t("mobile.sample.chat_reply"),
			at,
			root,
		),
	);
	return {
		...room,
		conversation: {
			...room.conversation,
			latest_seq: messages.length,
			last_message_at: at,
			last_read_seq: messages.length,
			unread_count: 0,
		},
		messages,
		drafts: { ...room.drafts, [root ?? "main"]: blankDraft() },
	};
}

export function react(room: Room, id: string, emoji: string): Room {
	return {
		...room,
		messages: room.messages.map((m) =>
			m.id === id
				? { ...m, reactions: toggleReaction(m.reactions ?? [], emoji) }
				: m,
		),
	};
}
