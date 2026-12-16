import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { buildMentionCandidates } from "@/features/team-bridge/mentions/candidates";
import { crossingRefreshEventFromData } from "@/notifications/payload";
import {
	avatarVersion,
	avatarVersionFromUrl,
	endpointAvatarVersion,
	endpointAvatarVersionFromUrl,
} from "@/team-bridge/avatars";
import { teamBridgeBadge } from "@/team-bridge/badge";
import { createHubClient, HubError, hubErrorKind } from "@/team-bridge/client";
import {
	accountUnreadSchema,
	conversationSchema,
	crossingAcceptResponseSchema,
	crossingInboundApprovalsResponseSchema,
	crossingOutboundApprovalsResponseSchema,
	crossingRequestsResponseSchema,
	crossingSummarySchema,
	type DirectoryMember,
	messageSchema,
	participantSchema,
	statusSchema,
	tenantUnreadSchema,
} from "@/team-bridge/contract";
import * as model from "@/team-bridge/model";
import {
	profileCard,
	profileMessageTarget,
	senderSubject,
} from "@/team-bridge/profile";
import { createTeamBridgeStore } from "@/team-bridge/store";
import { conversation as makeConversation } from "./fixtures";

const makePerson = (
	overrides: Partial<DirectoryMember> & { account_id: string },
): DirectoryMember => ({
	display_label: "Example",
	role: "member",
	bridge_enabled: true,
	bridge_state: "active",
	...overrides,
});

function jsonResponse(result: unknown, status = 200): Response {
	return new Response(JSON.stringify({ msg: "ok", result }), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function errorResponse(
	status: number,
	code: string,
	error = "refused",
): Response {
	return new Response(JSON.stringify({ code, error }), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function fakeJwt(sub: string): string {
	const encode = (obj: object) =>
		Buffer.from(JSON.stringify(obj)).toString("base64url");
	return `${encode({ alg: "none" })}.${encode({ sub })}.sig`;
}

describe("Team Bridge Crossing wire contracts", () => {
	it("parses additive Crossing fields on status, unread, conversation, participant, and message sender", () => {
		const status = statusSchema.parse({
			api_version: "1",
			available: true,
			crossing_enabled: true,
			tenants: [{ tenant_id: "tnt_a", tenant_name: "Acme", eligible: true }],
		});
		expect(status.crossing_enabled).toBe(true);

		const accountUnread = accountUnreadSchema.parse({
			total: 5,
			pending_crossing_requests: 2,
			pending_crossing_outbound_approvals: 1,
			pending_crossing_inbound_approvals: 3,
		});
		expect(accountUnread.pending_crossing_requests).toBe(2);
		expect(accountUnread.pending_crossing_outbound_approvals).toBe(1);
		expect(accountUnread.pending_crossing_inbound_approvals).toBe(3);

		const tenantUnread = tenantUnreadSchema.parse({
			conversations: [],
			pending_crossing_requests: 1,
			pending_crossing_outbound_approvals: 2,
			pending_crossing_inbound_approvals: 0,
		});
		expect(tenantUnread.pending_crossing_outbound_approvals).toBe(2);

		const conv = conversationSchema.parse({
			...makeConversation({
				id: "bcv_ext",
				tenant_id: "tnt_a",
				name: "partner-ops",
			}),
			external: true,
			tenant_access_state: "inactive",
			tenant_can_post: false,
			agent_outbound_policy: "approval_required",
			agent_inbound_policy: "approval_required",
			connected_tenants: [
				{
					tenant_id: "tnt_a",
					tenant_name: "Acme",
					role: "host",
					status: "active",
					is_self: true,
				},
				{
					tenant_id: "tnt_b",
					tenant_name: "Partner Co",
					role: "member",
					status: "active",
					is_self: false,
				},
			],
		});
		expect(conv.external).toBe(true);
		expect(conv.tenant_access_state).toBe("inactive");
		expect(conv.tenant_can_post).toBe(false);
		expect(conv.agent_outbound_policy).toBe("approval_required");
		expect(conv.agent_inbound_policy).toBe("approval_required");
		expect(conv.connected_tenants).toHaveLength(2);

		const participant = participantSchema.parse({
			account_id: "acct_ext",
			kind: "agent",
			display_label: "Nova (Alex)",
			role: "member",
			state: "active",
			tenant_id: "tnt_b",
			tenant_name: "Partner Co",
			endpoint_id: "bep_nova",
			agent_name: "Nova",
			avatar_url: "/v1/messaging/endpoints/bep_nova/avatar?v=0123456789abcdef",
		});
		expect(participant.tenant_name).toBe("Partner Co");
		expect(participant.endpoint_id).toBe("bep_nova");
		expect(participant.agent_name).toBe("Nova");
		expect(participant.avatar_url).toBe(
			"/v1/messaging/endpoints/bep_nova/avatar?v=0123456789abcdef",
		);

		// Third-party or malformed avatar_url fails closed to undefined without failing the message.
		const msg = messageSchema.parse({
			id: "bcm_1",
			conversation_id: "bcv_ext",
			seq: 1,
			sender: {
				account_id: "acct_ext",
				kind: "human",
				display_label: "Sam",
				tenant_id: "tnt_b",
				tenant_name: "Partner Co",
				avatar_url: "https://evil.example/avatar.png",
			},
			body: "Hello",
			origin: "human",
			created_at: "2026-12-16T10:00:00Z",
		});
		expect(msg.sender.avatar_url).toBeUndefined();
		expect(msg.sender.tenant_name).toBe("Partner Co");
	});

	it("parses Crossing summary, requests, accept, outbound, and inbound DTOs including Go null slices", () => {
		expect(
			crossingSummarySchema.parse({
				pending_incoming_count: 1,
				pending_outbound_approvals: 2,
				pending_inbound_approvals: 3,
			}),
		).toEqual({
			pending_incoming_count: 1,
			pending_outbound_approvals: 2,
			pending_inbound_approvals: 3,
		});

		const requests = crossingRequestsResponseSchema.parse({
			requests: null,
			candidate_tenants: null,
		});
		expect(requests).toEqual({ requests: [], candidate_tenants: [] });

		const outbound = crossingOutboundApprovalsResponseSchema.parse({
			approvals: null,
		});
		expect(outbound).toEqual({ approvals: [] });

		const inbound = crossingInboundApprovalsResponseSchema.parse({
			approvals: null,
		});
		expect(inbound).toEqual({ approvals: [] });

		const accepted = crossingAcceptResponseSchema.parse({
			request: {
				id: "bcr_1",
				mode: "new_channel",
				source_tenant_id: "tnt_b",
				source_tenant_name: "Partner Co",
				source_account_id: "acct_ext",
				proposed_channel_name: "shared-launch",
				status: "accepted",
				last_sent_at: "2026-12-16T10:00:00Z",
				created_at: "2026-12-16T10:00:00Z",
				updated_at: "2026-12-16T10:01:00Z",
				expires_at: "2026-12-23T10:00:00Z",
			},
			conversation: makeConversation({
				id: "bcv_shared",
				tenant_id: "tnt_a",
				name: "shared-launch",
			}),
		});
		expect(accepted.conversation.id).toBe("bcv_shared");

		// Additive admin-escalation fields on incoming requests (org_admin, recipient, null slice, unknown role).
		const escalatedParsed = crossingRequestsResponseSchema.parse({
			requests: [
				{
					id: "bcr_admin",
					direction: "incoming",
					mode: "new_channel",
					source_tenant_id: "tnt_partner",
					source_tenant_name: "Partner Co",
					source_account_id: "acct_partner",
					proposed_channel_name: "launch-sync",
					status: "pending",
					review_role: "org_admin",
					escalated_tenant_id: "tnt_acme",
					escalated_tenant_name: "Acme",
					escalated_for_recipient_label: "Alex Rivera",
					escalated_for_recipient_email: "alex@acme.example",
					escalated_orgs: null,
					last_sent_at: "2026-12-16T10:00:00Z",
					created_at: "2026-12-16T10:00:00Z",
					updated_at: "2026-12-16T10:00:00Z",
					expires_at: "2026-12-23T10:00:00Z",
				},
				{
					id: "bcr_recipient",
					direction: "incoming",
					mode: "new_channel",
					source_tenant_id: "tnt_partner",
					source_account_id: "acct_partner",
					proposed_channel_name: "launch-sync",
					status: "pending",
					review_role: "recipient",
					escalated_orgs: [
						{ tenant_id: "tnt_acme", tenant_name: "Acme", status: "pending" },
					],
					last_sent_at: "2026-12-16T10:00:00Z",
					created_at: "2026-12-16T10:00:00Z",
					updated_at: "2026-12-16T10:00:00Z",
					expires_at: "2026-12-23T10:00:00Z",
				},
				{
					id: "bcr_future_role",
					direction: "incoming",
					mode: "new_channel",
					source_tenant_id: "tnt_partner",
					source_account_id: "acct_partner",
					proposed_channel_name: "future",
					status: "pending",
					review_role: "future_role",
					escalated_tenant_id: "",
					last_sent_at: "2026-12-16T10:00:00Z",
					created_at: "2026-12-16T10:00:00Z",
					updated_at: "2026-12-16T10:00:00Z",
					expires_at: "2026-12-23T10:00:00Z",
				},
			],
			candidate_tenants: [],
		});
		expect(escalatedParsed.requests[0]).toMatchObject({
			review_role: "org_admin",
			escalated_tenant_id: "tnt_acme",
			escalated_tenant_name: "Acme",
			escalated_for_recipient_label: "Alex Rivera",
			escalated_for_recipient_email: "alex@acme.example",
			escalated_orgs: [],
		});
		expect(escalatedParsed.requests[1]).toMatchObject({
			review_role: "recipient",
			escalated_orgs: [
				{ tenant_id: "tnt_acme", tenant_name: "Acme", status: "pending" },
			],
		});
		expect(escalatedParsed.requests[2]?.review_role).toBeUndefined();
		expect(escalatedParsed.requests[2]?.escalated_tenant_id).toBeUndefined();
	});
});

describe("HubClient Crossing endpoints", () => {
	it("calls every /v1/messaging/crossing/* route with exact methods, query params, and bodies", async () => {
		const calls: Array<{ method: string; url: string; body: unknown }> = [];
		const fetchImpl = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				const body =
					typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
				calls.push({ method, url, body });
				if (url.endsWith("/crossing/summary")) {
					return jsonResponse({
						pending_incoming_count: 1,
						pending_outbound_approvals: 2,
						pending_inbound_approvals: 1,
					});
				}
				if (url.includes("/crossing/requests/bcr_1/accept")) {
					return jsonResponse({
						request: {
							id: "bcr_1",
							mode: "new_channel",
							source_tenant_id: "tnt_b",
							source_account_id: "acct_b",
							proposed_channel_name: "ops",
							status: "accepted",
							last_sent_at: "2026-12-16T10:00:00Z",
							created_at: "2026-12-16T10:00:00Z",
							updated_at: "2026-12-16T10:00:00Z",
							expires_at: "2026-12-23T10:00:00Z",
						},
						conversation: makeConversation({ id: "bcv_1", tenant_id: "tnt_a" }),
					});
				}
				if (
					url.includes("/crossing/requests/bcr_1/decline") ||
					(method === "DELETE" && url.includes("/crossing/requests/bcr_2"))
				) {
					return jsonResponse({
						id: "bcr_1",
						mode: "new_channel",
						source_tenant_id: "tnt_b",
						source_account_id: "acct_b",
						proposed_channel_name: "ops",
						status: "declined",
						last_sent_at: "2026-12-16T10:00:00Z",
						created_at: "2026-12-16T10:00:00Z",
						updated_at: "2026-12-16T10:00:00Z",
						expires_at: "2026-12-23T10:00:00Z",
					});
				}
				if (url.includes("/crossing/requests")) {
					return jsonResponse({ requests: [], candidate_tenants: [] });
				}
				if (url.includes("/crossing/outbound-approvals/boa_1/approve")) {
					return jsonResponse({
						approval: {
							id: "boa_1",
							tenant_id: "tnt_a",
							conversation_id: "bcv_1",
							owner_account_id: "acct_me",
							sender_kind: "agent",
							body: "edited",
							body_hash: "abc",
							status: "approved",
							created_at: "2026-12-16T10:00:00Z",
							expires_at: "2026-12-16T11:00:00Z",
						},
						message: {
							id: "bcm_9",
							conversation_id: "bcv_1",
							seq: 9,
							sender: {
								account_id: "acct_me",
								kind: "agent",
								display_label: "Aida (Me)",
							},
							body: "edited",
							origin: "agent",
							created_at: "2026-12-16T10:01:00Z",
						},
					});
				}
				if (url.includes("/crossing/outbound-approvals/boa_2/reject")) {
					return jsonResponse({
						id: "boa_2",
						tenant_id: "tnt_a",
						conversation_id: "bcv_1",
						owner_account_id: "acct_me",
						sender_kind: "agent",
						body: "nope",
						body_hash: "def",
						status: "rejected",
						created_at: "2026-12-16T10:00:00Z",
						expires_at: "2026-12-16T11:00:00Z",
					});
				}
				if (url.includes("/crossing/outbound-approvals")) {
					return jsonResponse({ approvals: [] });
				}
				if (
					url.includes("/crossing/inbound-approvals/bia_1/release") ||
					url.includes("/crossing/inbound-approvals/bia_2/discard")
				) {
					return jsonResponse({
						id: "bia_1",
						tenant_id: "tnt_a",
						conversation_id: "bcv_1",
						message_id: "bcm_2",
						seq: 2,
						owner_account_id: "acct_me",
						status: "released",
						created_at: "2026-12-16T10:00:00Z",
						expires_at: "2026-12-16T11:00:00Z",
					});
				}
				if (url.includes("/crossing/inbound-approvals")) {
					return jsonResponse({ approvals: [] });
				}
				return errorResponse(404, "not_found");
			},
		);

		const client = createHubClient({
			baseUrl: "https://api.example.test",
			accessToken: async () => "tok",
			fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
		});

		await client.getCrossingSummary();
		await client.listCrossingRequests({
			direction: "incoming",
			status: "pending",
			limit: 20,
		});
		await client.acceptCrossingRequest("bcr_1", {
			tenantId: "tnt_a",
			channelName: "local-ops",
		});
		await client.declineCrossingRequest("bcr_1");
		await client.declineCrossingRequest("bcr_1", { tenantId: "tnt_a" });
		await client.withdrawCrossingRequest("bcr_2", "tnt_a");
		await client.listCrossingOutboundApprovals({
			tenantId: "tnt_a",
			status: "pending",
		});
		await client.approveCrossingOutbound("boa_1", { body: "edited" });
		await client.rejectCrossingOutbound("boa_2");
		await client.listCrossingInboundApprovals({
			conversationId: "bcv_1",
			status: "pending",
		});
		await client.releaseCrossingInbound("bia_1");
		await client.discardCrossingInbound("bia_2");

		expect(calls).toEqual([
			{
				method: "GET",
				url: "https://api.example.test/v1/messaging/crossing/summary",
				body: undefined,
			},
			{
				method: "GET",
				url: "https://api.example.test/v1/messaging/crossing/requests?direction=incoming&status=pending&limit=20",
				body: undefined,
			},
			{
				method: "POST",
				url: "https://api.example.test/v1/messaging/crossing/requests/bcr_1/accept",
				body: { tenant_id: "tnt_a", channel_name: "local-ops" },
			},
			{
				method: "POST",
				url: "https://api.example.test/v1/messaging/crossing/requests/bcr_1/decline",
				body: undefined,
			},
			{
				method: "POST",
				url: "https://api.example.test/v1/messaging/crossing/requests/bcr_1/decline",
				body: { tenant_id: "tnt_a" },
			},
			{
				method: "DELETE",
				url: "https://api.example.test/v1/messaging/crossing/requests/bcr_2?tenant_id=tnt_a",
				body: undefined,
			},
			{
				method: "GET",
				url: "https://api.example.test/v1/messaging/crossing/outbound-approvals?tenant_id=tnt_a&status=pending",
				body: undefined,
			},
			{
				method: "POST",
				url: "https://api.example.test/v1/messaging/crossing/outbound-approvals/boa_1/approve",
				body: { body: "edited" },
			},
			{
				method: "POST",
				url: "https://api.example.test/v1/messaging/crossing/outbound-approvals/boa_2/reject",
				body: undefined,
			},
			{
				method: "GET",
				url: "https://api.example.test/v1/messaging/crossing/inbound-approvals?conversation_id=bcv_1&status=pending",
				body: undefined,
			},
			{
				method: "POST",
				url: "https://api.example.test/v1/messaging/crossing/inbound-approvals/bia_1/release",
				body: undefined,
			},
			{
				method: "POST",
				url: "https://api.example.test/v1/messaging/crossing/inbound-approvals/bia_2/discard",
				body: undefined,
			},
		]);
		expect(hubErrorKind(503, "bridge_crossing_unavailable")).toBe(
			"unavailable",
		);
	});
});

describe("Cross-tenant avatars, agent names, and external cues", () => {
	it("validates wire avatar URLs strictly and never lets an agent borrow an owner account photo", () => {
		expect(
			avatarVersionFromUrl(
				"acct_ext",
				"/v1/accounts/acct_ext/avatar?v=0123456789abcdef",
			),
		).toEqual({ accountId: "acct_ext", hash: "0123456789abcdef" });
		// Mismatched account id or endpoint URL is refused.
		expect(
			avatarVersionFromUrl(
				"acct_ext",
				"/v1/accounts/acct_other/avatar?v=0123456789abcdef",
			),
		).toBeNull();
		expect(
			avatarVersionFromUrl(
				"acct_ext",
				"/v1/messaging/endpoints/bep_1/avatar?v=0123456789abcdef",
			),
		).toBeNull();

		expect(
			endpointAvatarVersionFromUrl(
				"bep_nova",
				"/v1/messaging/endpoints/bep_nova/avatar?v=fedcba9876543210",
			),
		).toEqual({ endpointId: "bep_nova", hash: "fedcba9876543210" });
		// Agent path refuses account avatar URLs and mismatched endpoint IDs.
		expect(
			endpointAvatarVersionFromUrl(
				"bep_nova",
				"/v1/accounts/acct_ext/avatar?v=fedcba9876543210",
			),
		).toBeNull();
		expect(
			endpointAvatarVersionFromUrl(
				"bep_nova",
				"/v1/messaging/endpoints/bep_other/avatar?v=fedcba9876543210",
			),
		).toBeNull();
	});

	it("resolves external human & agent senders into cache-ready ProfileSubjects without N+1 directory fetches", () => {
		const localPeople = [
			makePerson({
				account_id: "acct_local",
				display_label: "Local Colleague",
			}),
		];

		// External human participant outside single-org directory.
		const humanSubject = senderSubject(
			{
				account_id: "acct_partner",
				kind: "human",
				display_label: "Sam Patel",
				tenant_id: "tnt_partner",
				tenant_name: "Partner Co",
				avatar_url: "/v1/accounts/acct_partner/avatar?v=0123456789abcdef",
			},
			localPeople,
			"tnt_local",
		);
		if (!humanSubject) throw new Error("expected humanSubject");
		expect(avatarVersion(humanSubject.person)).toEqual({
			accountId: "acct_partner",
			hash: "0123456789abcdef",
		});
		expect(profileCard(humanSubject, new Date())).toMatchObject({
			name: "Sam Patel",
			kind: "human",
			organization: "Partner Co",
		});
		// No single-org DM action for an external cross-tenant participant.
		expect(
			profileMessageTarget(humanSubject, [], "acct_me", "tnt_local"),
		).toBeNull();

		// External agent participant with server-composed "Nova (Alex)" + endpoint avatar.
		const agentSubject = senderSubject(
			{
				account_id: "acct_partner_owner",
				kind: "agent",
				display_label: "Nova (Alex)",
				tenant_id: "tnt_partner",
				tenant_name: "Partner Co",
				endpoint_id: "bep_nova",
				agent_name: "Nova",
				avatar_url:
					"/v1/messaging/endpoints/bep_nova/avatar?v=fedcba9876543210",
			},
			localPeople,
			"tnt_local",
		);
		if (!agentSubject) throw new Error("expected agentSubject");
		expect(endpointAvatarVersion(agentSubject.person.agent)).toEqual({
			endpointId: "bep_nova",
			hash: "fedcba9876543210",
		});
		const card = profileCard(agentSubject, new Date());
		expect(card.name).toBe("Nova (Alex)");
		expect(card.markLabel).toBe("Nova");
		expect(card.organization).toBe("Partner Co");
		expect(card.detailsLabel).toBe("About Alex");

		// Same account belonging to BOTH orgs uses partner identity when posting from partner org.
		const dualOrgSender = {
			account_id: "acct_local",
			kind: "agent" as const,
			display_label: "PartnerBot (Local Colleague)",
			tenant_id: "tnt_partner",
			tenant_name: "Partner Co",
			endpoint_id: "bep_dual",
			agent_name: "PartnerBot",
		};
		expect(model.senderLabel(dualOrgSender, localPeople, "tnt_local")).toBe(
			"PartnerBot (Local Colleague)",
		);
		expect(model.senderExternalOrg(dualOrgSender, "tnt_local")).toBe(
			"Partner Co",
		);
		expect(
			model.senderExternalOrg(
				{ tenant_id: "tnt_local", tenant_name: "My Org" },
				"tnt_local",
			),
		).toBeNull();
		expect(model.externalParticipantLabel("Sam Patel", "Partner Co")).toBe(
			"Sam Patel · Partner Co",
		);

		// Regression: bare departed same-org member still returns null.
		expect(
			senderSubject(
				{ account_id: "acct_gone", kind: "human", display_label: "" },
				localPeople,
				"tnt_local",
			),
		).toBeNull();
	});

	it("evaluates external channel cues, partner org list, and Strict Lock posting restrictions", () => {
		const externalActive = makeConversation({
			id: "bcv_ext",
			tenant_id: "tnt_a",
			external: true,
			tenant_access_state: "active",
			tenant_can_post: true,
			connected_tenants: [
				{
					tenant_id: "tnt_a",
					tenant_name: "Acme",
					role: "host",
					status: "active",
					is_self: true,
				},
				{
					tenant_id: "tnt_b",
					tenant_name: "Partner Co",
					role: "member",
					status: "active",
					is_self: false,
				},
				{
					tenant_id: "tnt_c",
					tenant_name: "Left Org",
					role: "member",
					status: "disconnected",
					is_self: false,
				},
			],
		});
		expect(model.isExternalConversation(externalActive)).toBe(true);
		expect(model.partnerTenantNames(externalActive, "tnt_a")).toEqual([
			"Partner Co",
		]);
		expect(
			model.canPostToConversation(externalActive, { readOnly: false }),
		).toBe(true);

		const strictLock = makeConversation({
			...externalActive,
			tenant_access_state: "inactive_plan_required",
			tenant_can_post: false,
		});
		expect(model.isInactiveExternalConversation(strictLock)).toBe(true);
		expect(model.canPostToConversation(strictLock, { readOnly: false })).toBe(
			false,
		);
		// Exact `agent-server` PR #745 `inactive_plan_required` payload must fail closed even when `tenant_can_post` is omitted.
		const strictLockOmittedPost = makeConversation({
			...externalActive,
			tenant_access_state: "inactive_plan_required",
			tenant_can_post: undefined,
		});
		expect(model.isInactiveExternalConversation(strictLockOmittedPost)).toBe(
			true,
		);
		expect(
			model.canPostToConversation(strictLockOmittedPost, { readOnly: false }),
		).toBe(false);

		// Legacy/counterparty `"inactive"` value also stays locked.
		const legacyInactive = makeConversation({
			...externalActive,
			tenant_access_state: "inactive",
		});
		expect(model.isInactiveExternalConversation(legacyInactive)).toBe(true);
		expect(
			model.canPostToConversation(legacyInactive, { readOnly: false }),
		).toBe(false);
	});

	it("attaches synthesized cross-tenant ProfileSubject on external @-mention candidates (D10)", () => {
		const conv = makeConversation({
			id: "bcv_ext",
			tenant_id: "tnt_local",
			external: true,
			members: [
				{
					account_id: "acct_partner_agent",
					kind: "agent",
					display_label: "Nova (Alex)",
					role: "member",
					state: "active",
					tenant_id: "tnt_partner",
					tenant_name: "Partner Co",
					endpoint_id: "ep_partner_9",
					agent_name: "Nova",
					avatar_url:
						"/v1/messaging/endpoints/ep_partner_9/avatar?v=0123456789abcdef",
				},
			],
		});
		const rows = buildMentionCandidates({
			conversation: conv,
			people: [],
			selfAccountId: "acct_me",
		});
		expect(rows).toHaveLength(1);
		expect(rows[0]?.endpointId).toBe("ep_partner_9");
		expect(rows[0]?.subject).toBeDefined();
		expect(rows[0]?.subject?.agent).toBe(true);
		expect(rows[0]?.subject?.external?.tenantName).toBe("Partner Co");
		expect(rows[0]?.subject?.person.agent?.endpoint_id).toBe("ep_partner_9");
		expect(rows[0]?.subject?.person.agent?.avatar_url).toBe(
			"/v1/messaging/endpoints/ep_partner_9/avatar?v=0123456789abcdef",
		);
	});
});

describe("Store Crossing counts, events, and badge aggregation", () => {
	it("aggregates pending Crossing items into state and teamBridgeBadge, including free/Personal accounts", async () => {
		const summaryCalls = vi.fn(async () => ({
			pending_incoming_count: 2,
			pending_outbound_approvals: 1,
			pending_inbound_approvals: 3,
		}));
		const unreadCalls = vi.fn(async () => ({
			total: 4,
			organizations: [
				{ tenant_id: "tnt_a", tenant_name: "Acme", unread: 4, eligible: true },
			],
			pending_crossing_requests: 1,
			pending_crossing_outbound_approvals: 2,
			pending_crossing_inbound_approvals: 0,
		}));
		const statusCalls = vi.fn(async () => ({
			api_version: "1",
			available: true,
			crossing_enabled: true,
			tenants: [{ tenant_id: "tnt_a", tenant_name: "Acme", eligible: true }],
		}));
		const hub = {
			status: statusCalls,
			accountUnread: unreadCalls,
			getCrossingSummary: summaryCalls,
		};
		const scoped = createTeamBridgeStore({
			hub: () => hub as never,
			accessToken: async () => fakeJwt("acct_me"),
		});

		await scoped.actions.checkStatus();
		expect(scoped.store.getState().crossingEnabled).toBe(true);

		await scoped.actions.refreshUnread();
		expect(scoped.store.getState().crossingPendingCount).toBe(3);
		expect(teamBridgeBadge(scoped.store.getState())).toBe(7); // 4 unread + 3 crossing

		// MAJOR-1 regression: Go `omitempty` omits all 3 `pending_crossing_*` keys when 0.
		// Refreshing unread while `crossingEnabled === true` must clear stale counts to 0.
		unreadCalls.mockResolvedValueOnce({
			total: 0,
			organizations: [
				{ tenant_id: "tnt_a", tenant_name: "Acme", unread: 0, eligible: true },
			],
		} as never);
		await scoped.actions.refreshUnread();
		expect(scoped.store.getState().pendingCrossingRequests).toBe(0);
		expect(scoped.store.getState().pendingCrossingOutboundApprovals).toBe(0);
		expect(scoped.store.getState().pendingCrossingInboundApprovals).toBe(0);
		expect(scoped.store.getState().crossingPendingCount).toBe(0);
		expect(scoped.store.getState().crossingSummaryKnown).toBe(true);
		expect(teamBridgeBadge(scoped.store.getState())).toBe(0);

		// Flipping `crossing_enabled` back to false on status also clears any stale counts.
		await scoped.actions.refreshUnread();
		expect(scoped.store.getState().crossingPendingCount).toBe(3);
		statusCalls.mockResolvedValueOnce({
			api_version: "1",
			available: true,
			crossing_enabled: false,
			tenants: [{ tenant_id: "tnt_a", tenant_name: "Acme", eligible: true }],
		});
		await scoped.actions.checkStatus();
		expect(scoped.store.getState().crossingEnabled).toBe(false);
		expect(scoped.store.getState().crossingPendingCount).toBe(0);
		expect(scoped.store.getState().crossingSummaryKnown).toBe(false);

		const beforeRev = scoped.store.getState().crossingRevision;
		await scoped.actions.handleCrossingEvent("crossing_approval_changed");
		expect(scoped.store.getState().crossingRevision).toBe(beforeRev + 1);
		expect(summaryCalls).toHaveBeenCalledTimes(1);

		// Free/Personal account (`plan_required`) with incoming Crossing request still badges.
		const freeStore = createTeamBridgeStore({
			hub: () =>
				({
					status: async () => ({
						api_version: "1",
						available: true,
						crossing_enabled: true,
						tenants: [],
					}),
					getCrossingSummary: async () => ({
						pending_incoming_count: 2,
						pending_outbound_approvals: 0,
						pending_inbound_approvals: 0,
					}),
				}) as never,
			accessToken: async () => fakeJwt("acct_free"),
		});
		await freeStore.actions.checkStatus();
		expect(freeStore.store.getState().gate).toBe("plan_required");
		expect(freeStore.store.getState().crossingEnabled).toBe(true);
		expect(teamBridgeBadge(freeStore.store.getState())).toBe("clear");

		await freeStore.actions.refreshCrossingSummary();
		expect(freeStore.store.getState().crossingPendingCount).toBe(2);
		expect(teamBridgeBadge(freeStore.store.getState())).toBe(2);

		// 503 crossing unavailable never breaks the Team Bridge gate.
		const failStore = createTeamBridgeStore({
			hub: () =>
				({
					status: statusCalls,
					getCrossingSummary: async () => {
						throw new HubError({
							kind: "unavailable",
							status: 503,
							code: "bridge_crossing_unavailable",
							message: "unavailable",
						});
					},
				}) as never,
			accessToken: async () => fakeJwt("acct_me"),
		});
		await failStore.actions.checkStatus();
		await failStore.actions.refreshCrossingSummary();
		expect(failStore.store.getState().gate).toBe("open");
	});

	it("parses crossing_request_changed and crossing_approval_changed refresh events", () => {
		expect(
			crossingRefreshEventFromData({
				v: 1,
				type: "crossing_request_changed",
			}),
		).toBe("crossing_request_changed");
		expect(
			crossingRefreshEventFromData(
				JSON.stringify({ v: "1", type: "crossing_approval_changed" }),
			),
		).toBe("crossing_approval_changed");
		expect(
			crossingRefreshEventFromData({ v: 2, type: "crossing_request_changed" }),
		).toBeNull();
		expect(
			crossingRefreshEventFromData({ v: 1, type: "team_bridge_message" }),
		).toBeNull();
	});
});
