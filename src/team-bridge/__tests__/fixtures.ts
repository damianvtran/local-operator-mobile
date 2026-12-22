/**
 * Wire fixtures for the Team Bridge tests, shaped exactly as the hub's Go
 * structs serialize them (agent-server `internal/responses/bridge_conversation.go`,
 * `bridge.go`, origin/main 321a7be). Placeholder ids only, never a real account.
 */

import type {
	Conversation,
	DirectoryMember,
	Message,
	Status,
} from "../contract";

export const SELF = "acct_self_0001";
export const ADA = "acct_ada_0002";
export const BEN = "acct_ben_0003";
export const CY = "acct_cy_0004";
export const TENANT = "ten_0123456789abcdef";
export const OTHER_TENANT = "ten_fedcba9876543210";

export const status = (overrides: Partial<Status> = {}): Status => ({
	api_version: "1",
	available: true,
	tenants: [
		{
			tenant_id: TENANT,
			tenant_name: "Example Org",
			eligible: true,
			endpoint: { id: "bep_self", label: "Aida", state: "active" },
		},
	],
	...overrides,
});

export const conversation = (
	overrides: Partial<Conversation> = {},
): Conversation => ({
	id: "bcv_channel_general",
	tenant_id: TENANT,
	kind: "channel",
	name: "general",
	visibility: "tenant",
	agent_capable: true,
	status: "open",
	created_by: SELF,
	last_message_at: "2026-10-21T15:00:00Z",
	latest_seq: 4,
	members: [
		{
			account_id: SELF,
			kind: "human",
			display_label: "Sam",
			role: "owner",
			state: "active",
			notify: "all",
		},
		{
			account_id: ADA,
			kind: "human",
			display_label: "Ada",
			role: "member",
			state: "active",
		},
	],
	member_count: 2,
	member: true,
	discoverable: false,
	last_read_seq: 2,
	unread_count: 2,
	muted: false,
	notify: "all",
	...overrides,
});

export const dm = (
	other: string,
	label: string,
	overrides: Partial<Conversation> = {},
): Conversation =>
	conversation({
		id: `bcv_dm_${other}`,
		kind: "dm",
		name: undefined,
		visibility: "private",
		agent_capable: false,
		members: [
			{
				account_id: SELF,
				kind: "human",
				display_label: "Sam",
				role: "owner",
				state: "active",
			},
			{
				account_id: other,
				kind: "human",
				display_label: label,
				role: "member",
				state: "active",
			},
		],
		...overrides,
	});

export const agentDm = (
	owner: string,
	label: string,
	overrides: Partial<Conversation> = {},
): Conversation =>
	conversation({
		id: `bcv_dm_agent_${owner}`,
		kind: "dm",
		name: undefined,
		visibility: "private",
		agent_capable: true,
		members: [
			{
				account_id: SELF,
				kind: "human",
				display_label: "Sam",
				role: "owner",
				state: "active",
			},
			{
				account_id: owner,
				kind: "agent",
				display_label: label,
				role: "member",
				state: "active",
			},
		],
		...overrides,
	});

export const person = (
	accountId: string,
	label: string,
	overrides: Partial<DirectoryMember> = {},
): DirectoryMember => ({
	account_id: accountId,
	display_label: label,
	role: "member",
	bridge_enabled: true,
	bridge_state: "active",
	...overrides,
});

export const message = (
	seq: number,
	sender: string,
	createdAt: string,
	overrides: Partial<Message> = {},
): Message => ({
	id: `bcm_${seq}`,
	conversation_id: "bcv_channel_general",
	seq,
	sender: { account_id: sender, kind: "human", display_label: sender },
	body: `message ${seq}`,
	origin: "human",
	created_at: createdAt,
	...overrides,
});

/** The served consent pair (`responses.BridgeConsent`); the text is a placeholder, never the real legal copy. */
export const CONSENT_V2 = {
	version: "bridge_consent_v2",
	text: "Example consent text, line one.\nLine two: shown exactly as served.",
	accepted_versions: ["bridge_consent_v1", "bridge_consent_v2"],
};

/** `GET /settings` for an active endpoint, with the given consent provenance. */
export const settings = (
	via: string,
	overrides: {
		state?: string;
		version?: string;
		current?: boolean;
	} = {},
) => ({
	endpoint: {
		id: "bep_self",
		state: overrides.state ?? "active",
		consent: {
			version: overrides.version ?? "bridge_consent_v2",
			consented_via: via,
			current: overrides.current ?? true,
		},
	},
});
/** Synthetic Vault ids: the shape is real, the items are not. */
export const VAULT = "vlt_0123456789abcdef01234567";
export const vaultItemId = (n: number): string =>
	`vit_${n.toString(16).padStart(24, "0")}`;

/** What the fixture hub answers for each synthetic item, in the server's own
 *  shape (agent-server docs/VAULT.md §6.3). A number is a failed read. */
export function vaultFixtureStatus(
	itemId: string,
	now = Date.now(),
): Record<string, unknown> | number {
	const later = new Date(now + 3 * 86_400_000).toISOString();
	const earlier = new Date(now - 86_400_000).toISOString();
	const answers: Record<string, Record<string, unknown> | number> = {
		[vaultItemId(1)]: {
			state: "available",
			name: "Staging database password",
			kind: "login",
			expires_at: later,
			scope: "manual",
		},
		[vaultItemId(2)]: {
			state: "available",
			name: null,
			kind: "api_key",
			expires_at: null,
		},
		[vaultItemId(3)]: {
			state: "available",
			name: "A very long credential name that has to end in an ellipsis on a phone",
			kind: "note",
			expires_at: null,
		},
		[vaultItemId(4)]: {
			state: "expired",
			name: "Old deploy token",
			kind: "token",
			expires_at: earlier,
		},
		[vaultItemId(5)]: { state: "no_access" },
		[vaultItemId(6)]: 503,
	};
	return answers[itemId] ?? { state: "not_found" };
}

export function vaultFixtureHistory(
	variant: string,
	conversationId: string,
): Message[] | undefined {
	if (variant !== "vault" && variant !== "vault_external") return undefined;
	const at = (minute: number) => `2026-12-02T09:0${minute}:00Z`;
	const refs = (...ns: number[]): Message["vault_items"] =>
		ns.map((n) => ({
			kind: "vault_item",
			vault_id: VAULT,
			item_id: vaultItemId(n),
		}));
	const row = (
		seq: number,
		sender: string,
		body: string,
		vault_items: Message["vault_items"],
	) =>
		message(seq, sender, at(seq), {
			conversation_id: conversationId,
			sender: {
				account_id: sender,
				kind: "human",
				display_label: sender === SELF ? "Sam" : "Ada",
			},
			body,
			vault_items,
		});
	return [
		row(1, ADA, "Here is the staging login for the migration.", refs(1)),
		row(2, SELF, "", refs(2, 3)),
		row(3, ADA, "The old one, for reference:", refs(4)),
		row(4, SELF, "And the finance items.", refs(5, 6, 7)),
	];
}

/** Known HUMAN projections, not a local authorization engine. The hub already
 * chose disclosure; agent origin must not select a different client-side ACL. */
export function deliveryFixtureHistory(
	variant: string,
	conversationId: string,
): Message[] | undefined {
	if (
		![
			"delivery-owner",
			"delivery-sender",
			"delivery-agent-owner",
			"delivery-sending-agent",
			"delivery-legacy",
			"delivery-delivered",
		].includes(variant)
	)
		return undefined;
	const agentOrigin =
		variant === "delivery-agent-owner" || variant === "delivery-sending-agent";
	const owner =
		variant === "delivery-owner" || variant === "delivery-agent-owner";
	const generic = variant === "delivery-sending-agent";
	const delivery_states: NonNullable<Message["delivery_states"]> = [
		{
			endpoint_id: "bep_nova",
			recipient_label: "Nova",
			recipient_owner_label: owner ? "Sam" : "Ada",
			state: "delivered",
		},
		{
			endpoint_id: "bep_aida",
			recipient_label: "Aida — catalogue research assistant",
			recipient_owner_label: owner ? "Sam" : "Ben",
			state: "held",
			...(owner ? { hold_class: "awaiting_review" as const } : {}),
		},
		{
			endpoint_id: "bep_atlas",
			recipient_label: "Atlas",
			recipient_owner_label: owner ? "Sam" : "Cy",
			state: "refused",
			...(!generic ? { refusal_class: "unsafe_content" as const } : {}),
		},
	];
	const first = message(1, SELF, "2026-11-02T09:00:00Z", {
		conversation_id: conversationId,
		sender: {
			account_id: SELF,
			kind: agentOrigin ? "agent" : "human",
			display_label: agentOrigin ? "Fixture agent" : "Sam",
		},
		origin: agentOrigin ? "agent" : "human",
		body: "Please review the **catalogue update** with the team.",
		...(variant === "delivery-legacy"
			? {}
			: {
					delivery_states:
						variant === "delivery-delivered"
							? delivery_states.map((entry) => ({
									endpoint_id: entry.endpoint_id,
									recipient_label: entry.recipient_label,
									recipient_owner_label: entry.recipient_owner_label,
									state: "delivered" as const,
								}))
							: delivery_states,
				}),
	});
	return [
		first,
		{
			...first,
			id: "bcm_2",
			seq: 2,
			created_at: "2026-11-02T09:01:00Z",
			body: owner
				? null
				: "A second message keeps the existing continuation indentation.",
		},
	];
}
