import type { Message } from "./contract";
import type {
	OrgData,
	ReplyThreadData,
	TeamBridgeState,
	ThreadData,
} from "./store";

export type BlockedPerson = { accountId: string; label: string };
export type BlockList = readonly BlockedPerson[];
export type BlockStorage = {
	read(viewer: string, tenant: string): Promise<BlockList>;
	change(
		viewer: string,
		tenant: string,
		person: BlockedPerson,
		block: boolean,
	): Promise<BlockList>;
};

// The sender and an agent they own share the same account ID. Display names
// can collide or change; neither labels nor endpoint IDs establish identity.
export const isBlocked = (list: BlockList | undefined, id: string) =>
	list?.some((person) => person.accountId === id) ?? false;

function visibleMessage(message: Message, ids: Set<string>): Message {
	// Reply previews have parallel identity + label arrays. Old hubs only
	// send labels; never infer identity from those, or from a reaction sample.
	const participants = message.reply_participant_ids?.flatMap(
		(participant, index) =>
			participant &&
			!ids.has(participant.account_id) &&
			message.reply_participants?.[index] !== undefined
				? [{ participant, label: message.reply_participants[index] }]
				: [],
	);
	if (
		!message.reply_participants &&
		!message.reply_participant_ids &&
		!message.reactions
	)
		return message;
	return {
		...message,
		reply_participants: participants?.map((entry) => entry.label),
		reply_participant_ids: participants?.map((entry) => entry.participant),
		reactions: message.reactions?.map((reaction) => ({
			...reaction,
			sample_labels: [],
		})),
	};
}

/** Project at the shared store boundary so the drawer, restored targets,
 * mentions, profiles and push landings see the same state. The store retains
 * its original page cursors and sequence numbers: hidden rows must not break
 * pagination, nor should an unblock require another network request. */
export function createBlockProjection() {
	// Reuse only an identical wire snapshot under an identical immutable
	// block list. An unrelated poll must not reset the timeline or its anchor.
	const timelines = new WeakMap<
		ThreadData,
		{ list: BlockList; value: ThreadData }
	>();
	const replies = new WeakMap<
		ReplyThreadData,
		{ list: BlockList; value: ReplyThreadData }
	>();
	const organizations = new WeakMap<
		OrgData,
		{ list: BlockList; value: OrgData }
	>();
	return (state: TeamBridgeState): TeamBridgeState => {
		if (![...state.blocked.values()].some((list) => list.length)) return state;
		const orgs = { ...state.orgs };
		const threads = { ...state.threads };
		const replyThreads = { ...state.replyThreads };
		const reactionPending = { ...state.reactionPending };
		for (const [tenant, list] of state.blocked) {
			if (!list.length) continue;
			const ids = new Set(list.map((person) => person.accountId));
			const org = state.orgs[tenant];
			if (org) {
				const cached = organizations.get(org);
				if (cached?.list === list) orgs[tenant] = cached.value;
				else {
					const hidden = new Map<string, BlockedPerson>();
					const conversations = org.conversations.flatMap((row) => {
						// Only confirmed membership can connect a cold link to a
						// locally saved name. Never keep the hidden DM itself.
						const blocked =
							row.kind === "dm" &&
							list.find((person) =>
								row.members.some(
									(member) => member.account_id === person.accountId,
								),
							);
						if (blocked) {
							hidden.set(row.id, blocked);
							return [];
						}
						return [
							{
								...row,
								members: row.members.filter(
									(member) => !ids.has(member.account_id),
								),
							},
						];
					});
					const value = {
						...org,
						conversations,
						hiddenDms: hidden,
						people: org.people.filter((person) => !ids.has(person.account_id)),
					};
					organizations.set(org, { list, value });
					orgs[tenant] = value;
				}
			}
			// Without metadata (a cold push) a conversation could be a hidden DM.
			const allowed = new Set(
				orgs[tenant]?.conversations.map((row) => encodeURIComponent(row.id)),
			);
			const prefix = `${encodeURIComponent(tenant)}/`;
			// Optimistic pills carry the old label samples outside the page.
			for (const [key, pending] of Object.entries(reactionPending)) {
				if (key.startsWith(prefix))
					reactionPending[key] = {
						...pending,
						rows: pending.rows.map((row) => ({ ...row, sample_labels: [] })),
					};
			}
			const visible = (messages: Message[]) =>
				messages
					.filter((m) => !ids.has(m.sender.account_id))
					.map((m) => visibleMessage(m, ids));
			for (const [key, page] of Object.entries(threads)) {
				if (!key.startsWith(prefix)) continue;
				if (!allowed.has(key.slice(prefix.length))) delete threads[key];
				else {
					const cached = timelines.get(page);
					const value =
						cached?.list === list
							? cached.value
							: {
									...page,
									historyStartSeq: page.messages[0]?.seq,
									messages: visible(page.messages),
								};
					timelines.set(page, { list, value });
					threads[key] = value;
				}
			}
			for (const [key, page] of Object.entries(replyThreads)) {
				if (!key.startsWith(prefix)) continue;
				if (!allowed.has(key.slice(prefix.length).split("/")[0] ?? "")) {
					delete replyThreads[key];
					continue;
				}
				const cached = replies.get(page);
				if (cached?.list === list) {
					replyThreads[key] = cached.value;
					continue;
				}
				if (page.root && ids.has(page.root.sender.account_id))
					replyThreads[key] = {
						...page,
						hiddenRoot: true,
						root: null,
						replies: [],
					};
				else
					replyThreads[key] = {
						...page,
						root: page.root && visibleMessage(page.root, ids),
						replies: visible(page.replies),
					};
				const value = replyThreads[key];
				if (value) replies.set(page, { list, value });
			}
		}
		return { ...state, orgs, threads, replyThreads, reactionPending };
	};
}
