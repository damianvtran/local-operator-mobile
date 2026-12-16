/**
 * The Team Bridge profile card, as pure rules: what the card says about a
 * person or their agent, and where its "Message" action goes.
 *
 * Mirrors the desktop's card (local-operator-ui v0.44.0,
 * `team-bridge-profile-card.tsx`), adapted to a phone: a tap opens a sheet
 * instead of a hover opening a popover. Kept free of React Native so every
 * rule is a Node unit test's subject (`vitest.config.ts`).
 *
 * WHAT IS NEVER SHOWN. Pronouns: the hub publishes them, and this app
 * deliberately shows them nowhere (a product decision). The contract schema
 * strips the key at parse time (`accountProfileSchema`), and this model has
 * no field to carry it, so no card can render it even from a hand-built row.
 */

import { activeLocale, t } from "@/i18n";
import {
	avatarVersionFromUrl,
	endpointAvatarVersionFromUrl,
} from "@/team-bridge/avatars";
import type {
	Conversation,
	DirectoryAgent,
	DirectoryMember,
	Message,
} from "@/team-bridge/contract";
import * as model from "@/team-bridge/model";

/** Wire-projected identity metadata for an external cross-tenant participant. */
export type ExternalProfileIdentity = {
	tenantId?: string;
	tenantName?: string;
	/** Server-composed display label (e.g. "Nova (Alex)") when no local directory row exists. */
	displayLabel?: string;
	/** Owner name parsed from "Agent (Owner)" when available; absent if not separable. */
	ownerName?: string;
};

/** Who the card is about: the person, or the person's chief of staff. */
export type ProfileSubject = {
	person: DirectoryMember;
	/** `true` for the person's agent (their directory `agent`). */
	agent: boolean;
	/** Present when synthesized from cross-tenant wire metadata rather than local directory. */
	external?: ExternalProfileIdentity;
};

export type ProfileCard = {
	/** The heading. A person's resolved label; an agent's "Aida (Ben)". */
	name: string;
	/**
	 * What the photo's initials are taken from: the agent's OWN name for an
	 * agent, since "Aida (Ben)" would give "A(" (the parenthesis is a word to
	 * `initialsOf`).
	 */
	markLabel: string;
	kind: "human" | "agent";
	/** The badge's word. */
	badge: string;
	/** For an agent, its role line ("Chief of staff"). `null` for a person. */
	owner: string | null;
	/**
	 * The heading over the title/description/local-time group on an AGENT card,
	 * where those details are the OWNER's (§7: an agent shows its owner's
	 * profile). Without it the owner's job title reads as the agent's. `null`
	 * for a person, whose details are their own.
	 */
	detailsLabel: string | null;
	title: string | null;
	description: string | null;
	/** The person's wall-clock time, or `null` when no usable zone is known. */
	localTime: string | null;
	/** Partner organization name for an external cross-tenant participant. */
	organization?: string;
};

/**
 * The person's local time in their own zone, or `null`.
 *
 * `null` rather than the reader's clock when the zone is missing OR invalid
 * (an IANA name this runtime's ICU does not know, or a hand-edited row):
 * showing the reader's own time under someone else's name would be a wrong
 * answer stated confidently.
 */
export function localTime(
	timezone: string | undefined | null,
	now: Date,
	locale?: string,
): string | null {
	const zone = timezone?.trim();
	if (!zone) return null;
	try {
		return new Intl.DateTimeFormat(locale, {
			timeZone: zone,
			hour: "numeric",
			minute: "2-digit",
		}).format(now);
	} catch {
		return null;
	}
}

const present = (value: string | undefined): string | null =>
	value?.trim() ? value.trim() : null;

/**
 * What a subject's initials are taken from: an agent's OWN name, a person's
 * resolved label. "Aida (Ben)" would give "A(", because `initialsOf` reads the
 * parenthesis as a word.
 */
export function subjectMarkLabel(subject: ProfileSubject): string {
	return subject.agent
		? subject.person.agent?.name.trim() || t("mobile.team_bridge.profile.chief")
		: model.personLabel(subject.person);
}

/**
 * What the card shows for one subject.
 *
 * The name is the directory's `display_label`, which the hub already resolved
 * (profile display name, then provider name, then email local-part:
 * agent-server `docs/ACCOUNT-PROFILE.md` §5), so the card and the row can
 * never disagree. An agent shows its own name with its owner's, and its
 * owner's details (§7: "Agents show the owner's profile plus their own
 * agent.name").
 */
export function profileCard(
	subject: ProfileSubject,
	now: Date,
	locale?: string,
): ProfileCard {
	const { person, external } = subject;
	const personName = external?.ownerName ?? model.personLabel(person);
	const profile = person.profile;
	const agentName = subject.agent
		? person.agent?.name.trim() || t("mobile.team_bridge.profile.chief")
		: null;
	const name = external?.displayLabel
		? external.displayLabel
		: agentName
			? external && !external.ownerName
				? agentName
				: t("mobile.team_bridge.profile.name_with_owner", {
						agent: agentName,
						owner: personName,
					})
			: personName;
	const detailsLabel = agentName
		? !external || external.ownerName
			? t("mobile.team_bridge.profile.about_owner", { owner: personName })
			: null
		: null;
	const organization = present(external?.tenantName);
	return {
		name,
		markLabel: subjectMarkLabel(subject),
		kind: agentName ? "agent" : "human",
		badge: agentName
			? t("mobile.team_bridge.profile.badge_agent")
			: t("mobile.team_bridge.profile.badge_person"),
		/* Just the role: the heading already reads "Agent (Owner)" and the
		 * details sit under "About {owner}", so naming the owner a third time
		 * pushed their details below the fold for long names (design D8). */
		owner: agentName ? t("mobile.team_bridge.profile.chief") : null,
		detailsLabel,
		title: present(profile?.title),
		description: present(profile?.description),
		// Format in the catalogue's resolved language, not a different device
		// locale; explicit test/caller locale still takes precedence.
		localTime: localTime(profile?.timezone, now, locale ?? activeLocale()),
		...(organization ? { organization } : {}),
	};
}

/**
 * Where the card's "Message" action goes, or `null` when it offers none.
 *
 * Exactly the rule the People and Chiefs of staff rows already apply: an
 * existing DM opens, otherwise a DRAFT target opens the thread empty and the
 * DM is created on first send by the existing path. Nothing here creates a
 * conversation. No action for yourself, a person whose bridge is off, or an
 * agent that is disabled or absent.
 */
export function profileMessageTarget(
	subject: ProfileSubject,
	conversations: readonly Conversation[],
	selfAccountId: string | null,
	tenantId: string,
): model.Target | null {
	// Cross-tenant participants communicate inside shared channels, not single-org DMs.
	if (subject.external) return null;
	const { person } = subject;
	if (subject.agent) {
		const chief = model.chiefsOfStaff([person], selfAccountId)[0];
		if (!chief) return null;
		const dm = model.dmWithAgent(conversations, person.account_id);
		return dm
			? { kind: "conversation", tenantId: dm.tenant_id, conversationId: dm.id }
			: {
					kind: "agent",
					tenantId,
					ownerAccountId: person.account_id,
					endpointId: chief.endpointId,
					label: chief.label,
				};
	}
	const state = model.personRowState(person, selfAccountId);
	if (state !== "openable" && state !== "paused") return null;
	const dm = model.dmWithPerson(
		conversations,
		person.account_id,
		selfAccountId,
	);
	return dm
		? { kind: "conversation", tenantId: dm.tenant_id, conversationId: dm.id }
		: {
				kind: "person",
				tenantId,
				accountId: person.account_id,
				label: model.personLabel(person),
			};
}

/**
 * Who a DM row is with, for its photo and card: the other party's directory
 * row (an agent party is matched on its owner's account, the same rule as
 * `dmWithAgent`). `null` for channels, groups, and a party the directory does
 * not know, which keep their initials.
 */
export function dmSubject(
	conversation: Conversation,
	people: readonly DirectoryMember[],
	selfAccountId: string | null,
): ProfileSubject | null {
	if (conversation.kind !== "dm") return null;
	const other = conversation.members.find(
		(member) =>
			member.state !== "removed" &&
			!(member.kind === "human" && member.account_id === selfAccountId),
	);
	return other ? senderSubject(other, people, conversation.tenant_id) : null;
}

/**
 * Extract an owner name when the server's `agentMemberLabel` formatted
 * `display_label` as `"<agentName> (<owner>)"`.
 */
function parseAgentOwnerLabel(
	displayLabel: string,
	agentName: string,
): string | undefined {
	const label = displayLabel.trim();
	const prefix = `${agentName} (`;
	if (label.startsWith(prefix) && label.endsWith(")")) {
		const inner = label.slice(prefix.length, -1).trim();
		if (inner) return inner;
	}
	return undefined;
}

const TRAILING_PARENTHETICAL = /^(.*?)\s*\([^()]+\)\s*$/;

/**
 * Strip a trailing ` (Owner)` suffix when no separate `agent_name` was sent so
 * avatar initials come from the agent's own name, never from a parenthesis.
 */
function stripTrailingParenthetical(label: string): string {
	const match = TRAILING_PARENTHETICAL.exec(label.trim());
	return match?.[1]?.trim() || label.trim();
}

const SYNTHETIC_AVATAR_UPDATED_AT = "1970-01-01T00:00:00Z";

type WireSenderIdentity = Pick<Message["sender"], "account_id" | "kind"> &
	Partial<
		Pick<
			Message["sender"],
			| "display_label"
			| "tenant_id"
			| "tenant_name"
			| "avatar_url"
			| "endpoint_id"
			| "agent_name"
		>
	>;

/**
 * The directory row a message sender is, and whether the card is about their
 * agent. Falls back cleanly to additive cross-tenant wire metadata
 * (`tenant_id`, `tenant_name`, `avatar_url`, `endpoint_id`, `agent_name`) when
 * the sender is outside this organization's directory so external profile pics,
 * agent avatars, agent names, and partner org tags resolve without N+1 fetches.
 * A bare former same-org member (no directory row and no cross-tenant metadata),
 * app, or unknown source still returns `null`.
 */
export function senderSubject(
	sender: WireSenderIdentity,
	people: readonly DirectoryMember[],
	localTenantId?: string | null,
): ProfileSubject | null {
	if (sender.kind !== "human" && sender.kind !== "agent") return null;
	const isDifferentTenant = Boolean(
		localTenantId && sender.tenant_id && sender.tenant_id !== localTenantId,
	);
	const person = isDifferentTenant
		? undefined
		: people.find((row) => row.account_id === sender.account_id);
	if (person) return { person, agent: sender.kind === "agent" };
	const hasCrossTenantMeta = Boolean(
		sender.tenant_id ||
			sender.tenant_name ||
			sender.avatar_url ||
			sender.endpoint_id ||
			sender.agent_name,
	);
	if (!hasCrossTenantMeta) return null;
	const rawLabel = sender.display_label?.trim() ?? "";
	const tenantName = sender.tenant_name?.trim() || undefined;
	const externalOrg =
		localTenantId && sender.tenant_id && sender.tenant_id === localTenantId
			? undefined
			: tenantName;
	if (sender.kind === "agent") {
		const endpointAvatar = endpointAvatarVersionFromUrl(
			sender.endpoint_id,
			sender.avatar_url,
		);
		const endpointId =
			sender.endpoint_id?.trim() || endpointAvatar?.endpointId || "";
		const agentName =
			sender.agent_name?.trim() || stripTrailingParenthetical(rawLabel);
		const ownerName = agentName
			? parseAgentOwnerLabel(rawLabel, agentName)
			: undefined;
		const canonicalAvatarUrl = endpointAvatar
			? `/v1/messaging/endpoints/${endpointAvatar.endpointId}/avatar?v=${endpointAvatar.hash}`
			: undefined;
		const agent: DirectoryAgent | undefined =
			endpointId || agentName || endpointAvatar
				? {
						endpoint_id: endpointId || `ext_${sender.account_id}`,
						name: agentName,
						state: "active",
						...(endpointAvatar
							? {
									avatar: {
										hash: endpointAvatar.hash,
										updated_at: SYNTHETIC_AVATAR_UPDATED_AT,
									},
									avatar_url: canonicalAvatarUrl,
								}
							: {}),
					}
				: undefined;
		return {
			person: {
				account_id: sender.account_id,
				display_label: ownerName ?? rawLabel,
				role: "member",
				bridge_enabled: false,
				bridge_state: "none",
				...(agent ? { agent } : {}),
			},
			agent: true,
			external: {
				tenantId: sender.tenant_id,
				tenantName: externalOrg,
				...(rawLabel ? { displayLabel: rawLabel } : {}),
				...(ownerName ? { ownerName } : {}),
			},
		};
	}
	const humanAvatar = avatarVersionFromUrl(
		sender.account_id,
		sender.avatar_url,
	);
	return {
		person: {
			account_id: sender.account_id,
			display_label: rawLabel,
			role: "member",
			bridge_enabled: false,
			bridge_state: "none",
			...(humanAvatar
				? {
						avatar_url: `/v1/accounts/${humanAvatar.accountId}/avatar?v=${humanAvatar.hash}`,
					}
				: {}),
		},
		agent: false,
		external: {
			tenantId: sender.tenant_id,
			tenantName: externalOrg,
			...(rawLabel ? { displayLabel: rawLabel } : {}),
		},
	};
}
