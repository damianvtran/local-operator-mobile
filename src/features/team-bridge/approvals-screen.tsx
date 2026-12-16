/**
 * Team Bridge Crossing approvals screen (`/team-bridge/approvals`).
 *
 * Three intentionally separated queues (never batch-approved together):
 *   1. Shared channel requests (incoming invites; also reachable by signed-in
 *      free/Personal accounts so they see the Radient Console 30-day no-card
 *      trial & Legal Terms CTA).
 *   2. Outbound shared channel approvals (agent/MCP drafts awaiting owner
 *      approval, with optional body edit before send).
 *   3. Inbound held messages (incoming external messages held under manual
 *      release before delivery to local agents).
 */

import { useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	Platform,
	Pressable,
	RefreshControl,
	ScrollView,
	Text,
	View,
} from "react-native";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import { useKeyboardFrame } from "@/features/session/keyboard-frame";
import { activeLocale, t } from "@/i18n";
import { isHubError } from "@/team-bridge/client";
import type {
	CrossingCandidateTenant,
	CrossingEscalatedOrg,
	CrossingInboundApproval,
	CrossingOutboundApproval,
	CrossingRequest,
	DirectoryMember,
} from "@/team-bridge/contract";
import * as model from "@/team-bridge/model";
import { senderSubject } from "@/team-bridge/profile";
import { useTeamBridge, useTeamBridgeState } from "@/team-bridge/provider";
import type { TeamBridgeApprovalKind } from "@/team-bridge/push-payload";
import {
	CONTROL,
	EMPTY,
	ROLE,
	SCREEN,
	SURFACE,
	teamBridgeCrossingInboundId,
	teamBridgeCrossingOutboundId,
	teamBridgeCrossingRequestId,
} from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { Card } from "@/ui/components/card";
import { Input } from "@/ui/components/input";
import { Screen } from "@/ui/components/screen";
import { SectionHeader } from "@/ui/components/section-header";
import { Skeleton } from "@/ui/components/skeleton";
import { Textarea } from "@/ui/components/textarea";
import { useComposedDir } from "@/ui/direction";
import { TOUCH_FLOOR, useCompactChrome } from "@/ui/layout";
import { LARGE_TEXT_SCALE } from "@/ui/text-scale";
import { useTextScale } from "@/ui/text-scale-provider";
import { cx } from "@/ui/variants";
import { BridgeBack, BridgeGate, RADIENT_CONSOLE_TEAM_URL } from "./gate";
import { ProfileSubjectAvatar, UnknownSenderAvatar } from "./profile-card";
import { BridgeThreadTitle } from "./thread-chrome";

export { RADIENT_CONSOLE_TEAM_URL };

const NO_PEOPLE: readonly DirectoryMember[] = [];
const LEADING_HASH = /^#+\s*/;

const TERMINAL_CONFLICT_CODES = new Set([
	"request_already_decided",
	"request_expired",
	"request_withdrawn",
	"request_revoked",
	"approval_already_decided",
	"approval_expired",
]);

const single = (value: string | string[] | undefined): string | null =>
	typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** Parse highlight params from both camelCase and wire snake_case deep links. */
export function approvalsRouteParams(params: {
	approvalId?: string | string[];
	approval_id?: string | string[];
	approvalKind?: string | string[];
	approval_kind?: string | string[];
}): { approvalId: string | null; approvalKind: TeamBridgeApprovalKind | null } {
	const approvalId = single(params.approvalId) ?? single(params.approval_id);
	const rawKind = single(params.approvalKind) ?? single(params.approval_kind);
	const approvalKind: TeamBridgeApprovalKind | null =
		rawKind === "outbound" ||
		rawKind === "inbound" ||
		rawKind === "crossing_request"
			? rawKind
			: null;
	return { approvalId, approvalKind };
}

/** Localized expiry stamp for an approval card, or `null` if invalid. */
export function formatApprovalExpiry(
	iso: string,
	locale?: string,
): string | null {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return null;
	return date.toLocaleString(locale, {
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

/** Label naming the agent and optional MCP client behind a staged outbound draft. */
export function outboundActorLabel(
	item: Pick<
		CrossingOutboundApproval,
		"agent_name" | "via_mcp_client" | "sender_kind"
	>,
): string {
	const mcp = item.via_mcp_client?.trim();
	const agentName = item.agent_name?.trim();
	if (agentName) return mcp ? `${agentName} · ${mcp}` : agentName;
	if (item.sender_kind === "human") {
		return mcp || t("mobile.team_bridge.crossing.mcp_sender");
	}
	const fallback = t("mobile.team_bridge.profile.badge_agent");
	return mcp ? `${fallback} · ${mcp}` : fallback;
}

/** Entitled candidate organizations where the signed-in admin may accept a request. */
export function resolveEntitledTenants(
	candidates: readonly CrossingCandidateTenant[],
): CrossingCandidateTenant[] {
	return candidates.filter((candidate) => candidate.entitled);
}

/**
 * Stable per-card key for incoming requests. An org admin who administers two
 * escalated organizations for the same request can receive one row per org, so
 * local UI state (channel name, busy state, inline error) must scope to the
 * escalated org rather than colliding on `request.id`.
 */
export function crossingRequestRowKey(
	request: Pick<CrossingRequest, "id" | "review_role" | "escalated_tenant_id">,
): string {
	const escalatedId = request.escalated_tenant_id?.trim();
	return request.review_role === "org_admin" && escalatedId
		? `${request.id}:${escalatedId}`
		: request.id;
}

/** Escalated organizations still waiting on admin approval for this request. */
export function pendingEscalatedOrgs(
	request: Pick<CrossingRequest, "escalated_orgs">,
): CrossingEscalatedOrg[] {
	return (request.escalated_orgs ?? []).filter(
		(org) => org.status === "pending",
	);
}

/** Deduplicated display names for pending escalated organizations. */
export function pendingEscalatedOrgNames(
	request: Pick<CrossingRequest, "escalated_orgs">,
): string[] {
	const seen = new Set<string>();
	const names: string[] = [];
	for (const org of pendingEscalatedOrgs(request)) {
		const label = org.tenant_name.trim() || org.tenant_id;
		if (!seen.has(label)) {
			seen.add(label);
			names.push(label);
		}
	}
	return names;
}

/**
 * Entitled target organizations permitted for Accept on a specific request.
 *
 * When reviewing as an `org_admin`, Accept is locked strictly to the escalated
 * organization (`escalated_tenant_id`, or pending `escalated_orgs` if the
 * single-org field is absent). It must NEVER fall back to an unrelated
 * entitled organization the admin happens to own.
 */
export function resolveRequestTargetTenants(
	request: Pick<
		CrossingRequest,
		"review_role" | "escalated_tenant_id" | "escalated_orgs"
	>,
	entitledTenants: readonly CrossingCandidateTenant[],
): CrossingCandidateTenant[] {
	if (request.review_role !== "org_admin") return [...entitledTenants];
	const escalatedId = request.escalated_tenant_id?.trim();
	const allowedIds = escalatedId
		? new Set([escalatedId])
		: new Set(pendingEscalatedOrgs(request).map((org) => org.tenant_id));
	if (allowedIds.size === 0) return [];
	return entitledTenants.filter((tenant) => allowedIds.has(tenant.tenant_id));
}

/**
 * Optional `tenant_id` body sent on Decline. Only `org_admin` rows decline for
 * a specific escalated organization; recipients decline their own request
 * without scoping to a single org.
 */
export function resolveDeclineTenantId(
	request: Pick<
		CrossingRequest,
		"review_role" | "escalated_tenant_id" | "escalated_orgs"
	>,
	chosenOrgId?: string,
): string | undefined {
	if (request.review_role !== "org_admin") return undefined;
	const escalatedId = request.escalated_tenant_id?.trim();
	if (escalatedId) return escalatedId;
	const pending = pendingEscalatedOrgs(request);
	const selected = chosenOrgId?.trim();
	// Fail closed: an explicit selection must belong to this request's pending
	// escalated orgs so exported callers cannot decline an unrelated org.
	if (selected && pending.some((org) => org.tenant_id === selected)) {
		return selected;
	}
	return pending[0]?.tenant_id;
}

/**
 * Reconcile a partial `org_admin` decline on a multi-org escalated row.
 *
 * When an admin administers ≥2 pending escalated orgs for the same request,
 * declining one org leaves the request `status: "pending"` for the remaining
 * org(s), while `agent-server` echoes the just-declined org in
 * `declined.escalated_tenant_id`. Returns the updated in-place request when
 * pending escalated orgs remain, or `null` when the row should be removed.
 */
export function reconcilePartialOrgAdminDecline(
	request: CrossingRequest,
	declined: CrossingRequest | undefined,
	declineTenantId: string | undefined,
): CrossingRequest | null {
	if (!declineTenantId || request.review_role !== "org_admin") return null;
	if (declined && declined.status !== "pending") return null;
	const sourceOrgs =
		declined?.escalated_orgs !== undefined
			? declined.escalated_orgs
			: (request.escalated_orgs ?? []);
	const remainingPending = sourceOrgs.filter(
		(org) => org.status === "pending" && org.tenant_id !== declineTenantId,
	);
	if (remainingPending.length === 0) return null;
	const sole = remainingPending.length === 1 ? remainingPending[0] : undefined;
	const updatedOrgs = sourceOrgs.map((org) =>
		org.tenant_id === declineTenantId ? { ...org, status: "declined" } : org,
	);
	return {
		...request,
		...(declined ?? {}),
		status: "pending",
		review_role: "org_admin",
		escalated_orgs: updatedOrgs,
		// Do not retain `declined.escalated_tenant_id` (server echoes the declined
		// org there): lock to the sole remaining pending org or clear for picker.
		escalated_tenant_id: sole?.tenant_id,
		escalated_tenant_name: sole?.tenant_name,
	};
}

/** Compact single-line context showing who and which org an admin is reviewing for. */
export function adminReviewContext(
	request: Pick<
		CrossingRequest,
		| "review_role"
		| "escalated_tenant_id"
		| "escalated_tenant_name"
		| "escalated_for_recipient_label"
		| "escalated_for_recipient_email"
		| "target_email"
		| "escalated_orgs"
	>,
	candidateTenants: readonly CrossingCandidateTenant[],
	chosenOrgId?: string,
): string | null {
	if (request.review_role !== "org_admin") return null;
	const recipient =
		request.escalated_for_recipient_label?.trim() ||
		request.escalated_for_recipient_email?.trim() ||
		request.target_email?.trim() ||
		"";
	const escalatedId = request.escalated_tenant_id?.trim();
	const pending = pendingEscalatedOrgs(request);
	const selectedId = chosenOrgId?.trim();
	const activePendingId =
		!escalatedId &&
		selectedId &&
		pending.some((org) => org.tenant_id === selectedId)
			? selectedId
			: undefined;
	const orgName = escalatedId
		? request.escalated_tenant_name?.trim() ||
			candidateTenants
				.find((tenant) => tenant.tenant_id === escalatedId)
				?.tenant_name.trim() ||
			request.escalated_orgs
				?.find((org) => org.tenant_id === escalatedId)
				?.tenant_name.trim() ||
			escalatedId
		: activePendingId
			? candidateTenants
					.find((tenant) => tenant.tenant_id === activePendingId)
					?.tenant_name.trim() ||
				pending
					.find((org) => org.tenant_id === activePendingId)
					?.tenant_name.trim() ||
				activePendingId
			: pending[0]?.tenant_name.trim() || pending[0]?.tenant_id || "";
	if (recipient && orgName) {
		return t("mobile.team_bridge.crossing.admin_review_for", {
			recipient,
			org: orgName,
		});
	}
	if (orgName) {
		return t("mobile.team_bridge.crossing.admin_review_org", { org: orgName });
	}
	return null;
}

/** Format a local channel heading with a single leading `# `. */
function channelHeading(name: string | undefined): string {
	const trimmed = name?.trim();
	if (!trimmed) return t("mobile.team_bridge.crossing.unknown_channel");
	return trimmed.startsWith("#") ? trimmed : `# ${trimmed}`;
}

/** Screen-reader heading label without the leading `#` symbol (D8). */
function channelAccessibleName(name: string | undefined): string {
	const trimmed = name?.trim();
	if (!trimmed) return t("mobile.team_bridge.crossing.unknown_channel");
	return trimmed.replace(LEADING_HASH, "") || trimmed;
}

/**
 * Only `404 not_found` and terminal-state `409` conflicts mean the item is no
 * longer pending and should be removed from the queue. Recoverable `409`
 * conflicts (e.g. `conversation_name_taken`, `member_in_other_connected_org`,
 * `max_tenants_reached`) keep the pending card visible with an inline error.
 */
export function isAlreadyDecidedError(error: unknown): boolean {
	if (!isHubError(error)) return false;
	if (error.kind === "not_found") return true;
	if (error.kind !== "conflict") return false;
	if (error.code && TERMINAL_CONFLICT_CODES.has(error.code)) return true;
	if (error.code === "invalid_transition" && error.rule === "not_pending")
		return true;
	return false;
}

/** Actionable localized message for a recoverable Crossing decision failure. */
export function crossingActionErrorMessage(error: unknown): string {
	if (isHubError(error)) {
		if (error.code === "conversation_name_taken") {
			return t("mobile.team_bridge.crossing.name_taken");
		}
		if (error.code === "member_in_other_connected_org") {
			return t("mobile.team_bridge.crossing.member_conflict");
		}
	}
	return t("mobile.team_bridge.crossing.action_error");
}

type ApprovalsSection = "requests" | "outbound" | "inbound";

type ApprovalsData = {
	requests: CrossingRequest[];
	candidateTenants: CrossingCandidateTenant[];
	outbound: CrossingOutboundApproval[];
	inbound: CrossingInboundApproval[];
};

const EMPTY_DATA: ApprovalsData = {
	requests: [],
	candidateTenants: [],
	outbound: [],
	inbound: [],
};

function ApprovalsContent({
	highlightId,
	highlightKind,
}: {
	highlightId: string | null;
	highlightKind: TeamBridgeApprovalKind | null;
}) {
	const { hub, actions } = useTeamBridge();
	const gate = useTeamBridgeState((s) => s.gate);
	const crossingRevision = useTeamBridgeState((s) => s.crossingRevision);
	const orgs = useTeamBridgeState((s) => s.orgs);
	const compact = useCompactChrome();
	const keyboardOverlap = useKeyboardFrame().overlap;
	const { effectiveScale } = useTextScale();
	const composedDir = useComposedDir();
	useLocaleFrame();
	const locale = activeLocale();
	const canUseOrgQueues = gate === "open";

	const [data, setData] = useState<ApprovalsData>(EMPTY_DATA);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
	const [sectionNotices, setSectionNotices] = useState<
		Partial<Record<ApprovalsSection, string>>
	>({});
	const [busyIds, setBusyIds] = useState<Record<string, true>>({});
	const [channelNames, setChannelNames] = useState<Record<string, string>>({});
	const [selectedOrgs, setSelectedOrgs] = useState<Record<string, string>>({});
	const [editingOutbound, setEditingOutbound] = useState<
		Record<string, string>
	>({});
	const loadIdRef = useRef(0);

	const setItemError = useCallback((id: string, message: string | null) => {
		setItemErrors((prev) => {
			if (message === null) {
				if (!(id in prev)) return prev;
				const { [id]: _removed, ...rest } = prev;
				return rest;
			}
			return { ...prev, [id]: message };
		});
	}, []);

	const setSectionNotice = useCallback(
		(section: ApprovalsSection, message: string | null) => {
			setSectionNotices((prev) => {
				if (message === null) {
					if (!(section in prev)) return prev;
					const { [section]: _removed, ...rest } = prev;
					return rest;
				}
				return { ...prev, [section]: message };
			});
		},
		[],
	);

	const loadAll = useCallback(
		async (mode: "initial" | "refresh" | "silent" = "initial") => {
			const ticket = ++loadIdRef.current;
			if (mode === "initial") setLoading(true);
			if (mode === "refresh") setRefreshing(true);
			setLoadError(null);
			try {
				const requestPromise = hub.listCrossingRequests({
					direction: "incoming",
					status: "pending",
				});
				const outboundPromise = canUseOrgQueues
					? hub.listCrossingOutboundApprovals({ status: "pending" })
					: Promise.resolve({ approvals: [] });
				const inboundPromise = canUseOrgQueues
					? hub.listCrossingInboundApprovals({ status: "pending" })
					: Promise.resolve({ approvals: [] });

				const [reqResult, outResult, inResult] = await Promise.allSettled([
					requestPromise,
					outboundPromise,
					inboundPromise,
				]);
				if (ticket !== loadIdRef.current) return;

				let failed = false;
				setData((prev) => {
					const next = { ...prev };
					if (reqResult.status === "fulfilled") {
						next.requests = reqResult.value.requests.filter(
							(r) => r.status === "pending",
						);
						next.candidateTenants = reqResult.value.candidate_tenants;
					} else {
						failed = true;
					}
					if (outResult.status === "fulfilled") {
						next.outbound = outResult.value.approvals.filter(
							(a) => a.status === "pending",
						);
					} else {
						failed = true;
					}
					if (inResult.status === "fulfilled") {
						next.inbound = inResult.value.approvals.filter(
							(a) => a.status === "pending",
						);
					} else {
						failed = true;
					}
					return next;
				});
				if (failed) {
					setLoadError(t("mobile.team_bridge.crossing.load_error"));
				}
			} finally {
				if (ticket === loadIdRef.current) {
					setLoading(false);
					setRefreshing(false);
				}
			}
		},
		[hub, canUseOrgQueues],
	);

	useEffect(() => {
		void loadAll(crossingRevision === 0 ? "initial" : "silent");
	}, [loadAll, crossingRevision]);

	const refreshCounts = useCallback(async () => {
		const tasks: Promise<void>[] = [actions.refreshCrossingSummary()];
		if (canUseOrgQueues) tasks.push(actions.refreshUnread());
		await Promise.all(tasks);
	}, [actions, canUseOrgQueues]);

	const onPullRefresh = useCallback(() => {
		const tasks: Promise<void>[] = [loadAll("refresh"), refreshCounts()];
		if (gate === "plan_required") tasks.push(actions.checkStatus());
		void Promise.all(tasks);
	}, [actions, gate, loadAll, refreshCounts]);

	const markBusy = useCallback((id: string, busy: boolean) => {
		setBusyIds((prev) => {
			if (busy) return { ...prev, [id]: true };
			const { [id]: _removed, ...rest } = prev;
			return rest;
		});
	}, []);

	const entitledTenants = useMemo(
		() => resolveEntitledTenants(data.candidateTenants),
		[data.candidateTenants],
	);

	const duplicateRequestIds = useMemo(() => {
		const seen = new Set<string>();
		const duplicates = new Set<string>();
		for (const request of data.requests) {
			if (seen.has(request.id)) duplicates.add(request.id);
			else seen.add(request.id);
		}
		return duplicates;
	}, [data.requests]);

	const openConsoleTrial = useCallback(
		(requestId: string) => {
			setItemError(requestId, null);
			void WebBrowser.openBrowserAsync(RADIENT_CONSOLE_TEAM_URL).catch(() =>
				setItemError(requestId, t("mobile.team_bridge.gate.console_error")),
			);
		},
		[setItemError],
	);

	const acceptRequest = useCallback(
		async (request: CrossingRequest) => {
			const rowKey = crossingRequestRowKey(request);
			const targetTenants = resolveRequestTargetTenants(
				request,
				entitledTenants,
			);
			const selectedId = selectedOrgs[rowKey];
			const targetTenantId =
				targetTenants.find((tenant) => tenant.tenant_id === selectedId)
					?.tenant_id ?? targetTenants[0]?.tenant_id;
			if (!targetTenantId || busyIds[rowKey]) return;
			markBusy(rowKey, true);
			setItemError(rowKey, null);
			setSectionNotice("requests", null);
			try {
				const localName = channelNames[rowKey]?.trim() || undefined;
				const accepted = await hub.acceptCrossingRequest(request.id, {
					tenantId: targetTenantId,
					...(localName ? { channelName: localName } : {}),
				});
				actions.adopt(accepted.conversation);
				setData((prev) => ({
					...prev,
					requests: prev.requests.filter((r) => r.id !== request.id),
				}));
				void Promise.all([
					refreshCounts(),
					actions.loadOrganization(targetTenantId, {
						force: true,
						silent: true,
					}),
				]);
			} catch (error) {
				if (isAlreadyDecidedError(error)) {
					const hasMultiOrgEscalation =
						request.review_role === "org_admin" &&
						pendingEscalatedOrgs(request).length > 1;
					setData((prev) => ({
						...prev,
						requests: prev.requests.filter((r) => r.id !== request.id),
					}));
					setSectionNotice(
						"requests",
						t("mobile.team_bridge.crossing.already_decided"),
					);
					if (hasMultiOrgEscalation) {
						void Promise.all([refreshCounts(), loadAll("silent")]);
					} else {
						void refreshCounts();
					}
				} else {
					setItemError(rowKey, crossingActionErrorMessage(error));
				}
			} finally {
				markBusy(rowKey, false);
			}
		},
		[
			actions,
			busyIds,
			channelNames,
			entitledTenants,
			hub,
			loadAll,
			markBusy,
			refreshCounts,
			selectedOrgs,
			setItemError,
			setSectionNotice,
		],
	);

	const declineRequest = useCallback(
		async (request: CrossingRequest) => {
			const rowKey = crossingRequestRowKey(request);
			if (busyIds[rowKey]) return;
			const targetTenants = resolveRequestTargetTenants(
				request,
				entitledTenants,
			);
			const selectedId = selectedOrgs[rowKey];
			const chosenOrgId =
				targetTenants.find((tenant) => tenant.tenant_id === selectedId)
					?.tenant_id ?? targetTenants[0]?.tenant_id;
			const declineTenantId = resolveDeclineTenantId(request, chosenOrgId);
			markBusy(rowKey, true);
			setItemError(rowKey, null);
			setSectionNotice("requests", null);
			try {
				const declined = declineTenantId
					? await hub.declineCrossingRequest(request.id, {
							tenantId: declineTenantId,
						})
					: await hub.declineCrossingRequest(request.id);
				const updated = reconcilePartialOrgAdminDecline(
					request,
					declined,
					declineTenantId,
				);
				if (updated) {
					setData((prev) => ({
						...prev,
						requests: prev.requests.map((r) =>
							crossingRequestRowKey(r) === rowKey ? updated : r,
						),
					}));
					setSelectedOrgs((prev) => {
						if (!(rowKey in prev)) return prev;
						const { [rowKey]: _cleared, ...rest } = prev;
						return rest;
					});
					void Promise.all([refreshCounts(), loadAll("silent")]);
				} else {
					setData((prev) => ({
						...prev,
						requests: prev.requests.filter((r) =>
							declineTenantId
								? crossingRequestRowKey(r) !== rowKey
								: r.id !== request.id,
						),
					}));
					void refreshCounts();
				}
			} catch (error) {
				if (isAlreadyDecidedError(error)) {
					const updated =
						request.review_role === "org_admin" &&
						pendingEscalatedOrgs(request).length > 1
							? reconcilePartialOrgAdminDecline(
									request,
									undefined,
									declineTenantId,
								)
							: null;
					if (updated) {
						setData((prev) => ({
							...prev,
							requests: prev.requests.map((r) =>
								crossingRequestRowKey(r) === rowKey ? updated : r,
							),
						}));
						setSelectedOrgs((prev) => {
							if (!(rowKey in prev)) return prev;
							const { [rowKey]: _cleared, ...rest } = prev;
							return rest;
						});
						setSectionNotice(
							"requests",
							t("mobile.team_bridge.crossing.already_decided"),
						);
						void Promise.all([refreshCounts(), loadAll("silent")]);
					} else {
						setData((prev) => ({
							...prev,
							requests: prev.requests.filter((r) =>
								declineTenantId
									? crossingRequestRowKey(r) !== rowKey
									: r.id !== request.id,
							),
						}));
						setSectionNotice(
							"requests",
							t("mobile.team_bridge.crossing.already_decided"),
						);
						void refreshCounts();
					}
				} else {
					setItemError(rowKey, crossingActionErrorMessage(error));
				}
			} finally {
				markBusy(rowKey, false);
			}
		},
		[
			busyIds,
			entitledTenants,
			hub,
			loadAll,
			markBusy,
			refreshCounts,
			selectedOrgs,
			setItemError,
			setSectionNotice,
		],
	);

	const approveOutbound = useCallback(
		async (item: CrossingOutboundApproval) => {
			if (busyIds[item.id]) return;
			const edited = editingOutbound[item.id];
			const bodyOverride =
				edited !== undefined && edited !== item.body ? edited : undefined;
			if (bodyOverride !== undefined && bodyOverride.trim() === "") return;
			markBusy(item.id, true);
			setItemError(item.id, null);
			setSectionNotice("outbound", null);
			try {
				await hub.approveCrossingOutbound(
					item.id,
					bodyOverride !== undefined ? { body: bodyOverride } : undefined,
				);
				setData((prev) => ({
					...prev,
					outbound: prev.outbound.filter((a) => a.id !== item.id),
				}));
				setEditingOutbound((prev) => {
					const { [item.id]: _cleared, ...rest } = prev;
					return rest;
				});
				void refreshCounts();
			} catch (error) {
				if (isAlreadyDecidedError(error)) {
					setData((prev) => ({
						...prev,
						outbound: prev.outbound.filter((a) => a.id !== item.id),
					}));
					setSectionNotice(
						"outbound",
						t("mobile.team_bridge.crossing.already_decided"),
					);
					void refreshCounts();
				} else {
					setItemError(item.id, crossingActionErrorMessage(error));
				}
			} finally {
				markBusy(item.id, false);
			}
		},
		[
			busyIds,
			editingOutbound,
			hub,
			markBusy,
			refreshCounts,
			setItemError,
			setSectionNotice,
		],
	);

	const rejectOutbound = useCallback(
		async (item: CrossingOutboundApproval) => {
			if (busyIds[item.id]) return;
			markBusy(item.id, true);
			setItemError(item.id, null);
			setSectionNotice("outbound", null);
			try {
				await hub.rejectCrossingOutbound(item.id);
				setData((prev) => ({
					...prev,
					outbound: prev.outbound.filter((a) => a.id !== item.id),
				}));
				void refreshCounts();
			} catch (error) {
				if (isAlreadyDecidedError(error)) {
					setData((prev) => ({
						...prev,
						outbound: prev.outbound.filter((a) => a.id !== item.id),
					}));
					setSectionNotice(
						"outbound",
						t("mobile.team_bridge.crossing.already_decided"),
					);
					void refreshCounts();
				} else {
					setItemError(item.id, crossingActionErrorMessage(error));
				}
			} finally {
				markBusy(item.id, false);
			}
		},
		[busyIds, hub, markBusy, refreshCounts, setItemError, setSectionNotice],
	);

	const releaseInbound = useCallback(
		async (item: CrossingInboundApproval) => {
			if (busyIds[item.id]) return;
			markBusy(item.id, true);
			setItemError(item.id, null);
			setSectionNotice("inbound", null);
			try {
				await hub.releaseCrossingInbound(item.id);
				setData((prev) => ({
					...prev,
					inbound: prev.inbound.filter((a) => a.id !== item.id),
				}));
				void refreshCounts();
			} catch (error) {
				if (isAlreadyDecidedError(error)) {
					setData((prev) => ({
						...prev,
						inbound: prev.inbound.filter((a) => a.id !== item.id),
					}));
					setSectionNotice(
						"inbound",
						t("mobile.team_bridge.crossing.already_decided"),
					);
					void refreshCounts();
				} else {
					setItemError(item.id, crossingActionErrorMessage(error));
				}
			} finally {
				markBusy(item.id, false);
			}
		},
		[busyIds, hub, markBusy, refreshCounts, setItemError, setSectionNotice],
	);

	const discardInbound = useCallback(
		async (item: CrossingInboundApproval) => {
			if (busyIds[item.id]) return;
			markBusy(item.id, true);
			setItemError(item.id, null);
			setSectionNotice("inbound", null);
			try {
				await hub.discardCrossingInbound(item.id);
				setData((prev) => ({
					...prev,
					inbound: prev.inbound.filter((a) => a.id !== item.id),
				}));
				void refreshCounts();
			} catch (error) {
				if (isAlreadyDecidedError(error)) {
					setData((prev) => ({
						...prev,
						inbound: prev.inbound.filter((a) => a.id !== item.id),
					}));
					setSectionNotice(
						"inbound",
						t("mobile.team_bridge.crossing.already_decided"),
					);
					void refreshCounts();
				} else {
					setItemError(item.id, crossingActionErrorMessage(error));
				}
			} finally {
				markBusy(item.id, false);
			}
		},
		[busyIds, hub, markBusy, refreshCounts, setItemError, setSectionNotice],
	);

	const totalItems =
		data.requests.length + data.outbound.length + data.inbound.length;
	const hasSectionNotice = Object.keys(sectionNotices).length > 0;
	const showEmpty =
		!loading && !loadError && totalItems === 0 && !hasSectionNotice;

	return (
		<Screen
			title={t("mobile.team_bridge.crossing.title")}
			titleNode={
				<BridgeThreadTitle title={t("mobile.team_bridge.crossing.title")} />
			}
			compact={compact}
			headerLeading={<BridgeBack fallback="/team-bridge" />}
			scroll={false}
			bottomInset="screen"
			testID={SCREEN.teamBridgeApprovals}
		>
			<ScrollView
				className="flex-1"
				contentContainerClassName="gap-4 px-4 py-4"
				contentContainerStyle={{
					paddingBottom: keyboardOverlap > 0 ? keyboardOverlap + 32 : 32,
				}}
				keyboardShouldPersistTaps="handled"
				refreshControl={
					<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} />
				}
			>
				{loadError ? (
					<Alert
						severity="warning"
						testID={SURFACE.teamBridgeApprovalsError}
						action={{
							label: t("mobile.team_bridge.retry"),
							testID: CONTROL.teamBridgeApprovalsRetry,
							onPress: () => {
								void loadAll("initial");
							},
						}}
					>
						{loadError}
					</Alert>
				) : null}
				{loading ? (
					<View
						accessible
						className="gap-3 py-2"
						accessibilityLabel={t("mobile.team_bridge.crossing.loading")}
						testID={SURFACE.teamBridgeApprovalsLoading}
					>
						<Skeleton lines={4} />
						<Text className="text-body-sm text-ink-dim">
							{t("mobile.team_bridge.crossing.loading")}
						</Text>
					</View>
				) : showEmpty ? (
					<View
						className="items-center gap-2 px-4 py-10"
						testID={EMPTY.teamBridgeApprovals}
					>
						<Text
							accessibilityRole="header"
							className="text-center text-label font-semibold text-ink"
						>
							{t("mobile.team_bridge.crossing.empty_title")}
						</Text>
						<Text className="text-center text-body-sm text-ink-muted">
							{t("mobile.team_bridge.crossing.empty_body")}
						</Text>
					</View>
				) : (
					<>
						{/* Section 1: Shared channel requests */}
						<View
							className="gap-3"
							testID={SURFACE.teamBridgeApprovalsRequests}
						>
							<SectionHeader
								label={t("mobile.team_bridge.crossing.section_requests")}
							/>
							{sectionNotices.requests ? (
								<Alert severity="info">{sectionNotices.requests}</Alert>
							) : null}
							{data.requests.length === 0 ? (
								<Text className="text-body-sm text-ink-dim">
									{t("mobile.team_bridge.crossing.section_requests_empty")}
								</Text>
							) : (
								data.requests.map((request) => {
									const rowKey = crossingRequestRowKey(request);
									const testIdScope =
										duplicateRequestIds.has(request.id) && rowKey !== request.id
											? rowKey
											: request.id;
									const busy = Boolean(busyIds[rowKey]);
									const isAdminReview = request.review_role === "org_admin";
									const stackHeader =
										isAdminReview || effectiveScale >= LARGE_TEXT_SCALE;
									const invitingOrg =
										request.source_tenant_name?.trim() ||
										request.source_tenant_id;
									const initiator = request.initiator_label?.trim();
									const targetTenants = resolveRequestTargetTenants(
										request,
										entitledTenants,
									);
									const selectedId = selectedOrgs[rowKey];
									const chosenOrgId =
										targetTenants.find(
											(tenant) => tenant.tenant_id === selectedId,
										)?.tenant_id ?? targetTenants[0]?.tenant_id;
									const adminContextLine = adminReviewContext(
										request,
										data.candidateTenants,
										chosenOrgId,
									);
									const waitingOrgNames = !isAdminReview
										? pendingEscalatedOrgNames(request)
										: [];
									const existingOrgs = (
										request.existing_external_orgs ?? []
									).filter(Boolean);
									const highlighted =
										highlightId === request.id &&
										(highlightKind === null ||
											highlightKind === "crossing_request");
									const cardError = itemErrors[rowKey];
									return (
										<View
											key={rowKey}
											className="relative overflow-hidden rounded-md"
										>
											<Card
												inList
												testID={teamBridgeCrossingRequestId(testIdScope)}
											>
												<View className="gap-3">
													<View
														className={
															stackHeader
																? "gap-2"
																: "flex-row flex-wrap items-center justify-between gap-2"
														}
													>
														<Text
															accessibilityRole="header"
															accessibilityLabel={channelAccessibleName(
																request.proposed_channel_name,
															)}
															className={
																stackHeader
																	? "text-label font-semibold text-ink"
																	: "min-w-0 flex-1 text-label font-semibold text-ink"
															}
														>
															{channelHeading(request.proposed_channel_name)}
														</Text>
														<View
															className="max-w-full flex-row flex-wrap items-center gap-1.5"
															style={{ maxWidth: "100%" }}
														>
															{isAdminReview ? (
																<Badge
																	label={t(
																		"mobile.team_bridge.crossing.admin_review_badge",
																	)}
																	tone="warning"
																	scale={effectiveScale}
																	wrap
																	testID={teamBridgeCrossingRequestId(
																		testIdScope,
																		"admin",
																	)}
																/>
															) : null}
															<Badge
																label={t(
																	"mobile.team_bridge.crossing.external_badge",
																)}
																tone="info"
																scale={effectiveScale}
																wrap
															/>
														</View>
													</View>
													{adminContextLine ? (
														<Text
															className="text-body-sm font-medium text-ink"
															testID={teamBridgeCrossingRequestId(
																testIdScope,
																"context",
															)}
															{...composedDir}
														>
															{adminContextLine}
														</Text>
													) : null}
													<Text className="text-body-sm text-ink-muted">
														{initiator
															? t("mobile.team_bridge.crossing.invited_by", {
																	initiator,
																	org: invitingOrg,
																})
															: t("mobile.team_bridge.crossing.from_org", {
																	org: invitingOrg,
																})}
													</Text>
													{request.note?.trim() ? (
														<View className="rounded-sm bg-sunken px-3 py-2">
															<Text className="text-body-sm text-ink">
																{request.note.trim()}
															</Text>
														</View>
													) : null}
													{existingOrgs.length > 0 ? (
														<Text className="text-meta text-ink-muted">
															{t("mobile.team_bridge.crossing.existing_orgs", {
																orgs: existingOrgs.join(", "),
															})}
														</Text>
													) : null}
													{waitingOrgNames.length > 0 ? (
														<Alert
															severity="info"
															title={t(
																"mobile.team_bridge.crossing.waiting_admin_title",
																{ orgs: waitingOrgNames.join(", ") },
															)}
															titleDir={composedDir}
															bodyDir={composedDir}
															testID={teamBridgeCrossingRequestId(
																testIdScope,
																"waiting",
															)}
														>
															{t(
																"mobile.team_bridge.crossing.waiting_admin_body",
															)}
														</Alert>
													) : null}
													{cardError ? (
														<Alert severity="error">{cardError}</Alert>
													) : null}
													{targetTenants.length === 0 &&
													waitingOrgNames.length > 0 ? (
														<View className="flex-row flex-wrap gap-2 border-t border-hairline pt-3">
															<Button
																label={t("mobile.team_bridge.crossing.decline")}
																variant="outline"
																size="sm"
																disabled={busy}
																testID={teamBridgeCrossingRequestId(
																	testIdScope,
																	"decline",
																)}
																onPress={() => {
																	void declineRequest(request);
																}}
															/>
														</View>
													) : targetTenants.length === 0 ? (
														<View className="gap-3 border-t border-hairline pt-3">
															<View className="gap-1">
																<Text className="text-body-sm font-semibold text-ink">
																	{t(
																		Platform.OS === "web"
																			? "mobile.team_bridge.crossing.trial_required_title"
																			: "mobile.team_bridge.crossing.plan_required_native_title",
																	)}
																</Text>
																<Text className="text-body-sm text-ink-muted">
																	{t(
																		Platform.OS === "web"
																			? "mobile.team_bridge.crossing.trial_required_body"
																			: "mobile.team_bridge.crossing.plan_required_native_body",
																	)}
																</Text>
															</View>
															<View className="flex-row flex-wrap gap-2">
																{/* Store companion-app rules (docs/team-bridge.md): external
																 *  /dashboard/team links are web-only; native stays neutral. */}
																{Platform.OS === "web" ? (
																	<Button
																		label={t(
																			"mobile.team_bridge.crossing.trial_console_cta",
																		)}
																		size="sm"
																		testID={teamBridgeCrossingRequestId(
																			testIdScope,
																			"trial",
																		)}
																		onPress={() => openConsoleTrial(rowKey)}
																	/>
																) : null}
																<Button
																	label={t(
																		"mobile.team_bridge.crossing.decline",
																	)}
																	variant="outline"
																	size="sm"
																	disabled={busy}
																	testID={teamBridgeCrossingRequestId(
																		testIdScope,
																		"decline",
																	)}
																	onPress={() => {
																		void declineRequest(request);
																	}}
																/>
															</View>
														</View>
													) : (
														<View className="gap-3">
															{targetTenants.length > 1 ? (
																<View className="gap-2">
																	<Text className="text-meta text-ink-muted">
																		{t(
																			"mobile.team_bridge.crossing.target_org_label",
																		)}
																	</Text>
																	<View
																		accessibilityRole={ROLE.radiogroup}
																		accessibilityLabel={t(
																			"mobile.team_bridge.crossing.target_org_label",
																		)}
																		className="flex-row flex-wrap gap-2"
																	>
																		{targetTenants.map((tenant) => {
																			const selected =
																				tenant.tenant_id === chosenOrgId;
																			return (
																				<Pressable
																					key={tenant.tenant_id}
																					accessibilityRole={ROLE.radio}
																					accessibilityLabel={
																						tenant.tenant_name
																					}
																					accessibilityState={{
																						checked: selected,
																					}}
																					testID={teamBridgeCrossingRequestId(
																						testIdScope,
																						`org-${tenant.tenant_id}`,
																					)}
																					onPress={() => {
																						setItemError(rowKey, null);
																						setSelectedOrgs((prev) => ({
																							...prev,
																							[rowKey]: tenant.tenant_id,
																						}));
																					}}
																					style={{ minHeight: TOUCH_FLOOR }}
																					className={cx(
																						"justify-center rounded-sm border px-3 py-2",
																						selected
																							? "border-accent bg-accent-wash"
																							: "border-border-control bg-canvas",
																					)}
																				>
																					<Text
																						className={cx(
																							"text-body-sm",
																							selected
																								? "font-semibold text-accent-active dark:text-accent-hover"
																								: "text-ink",
																						)}
																					>
																						{tenant.tenant_name}
																					</Text>
																				</Pressable>
																			);
																		})}
																	</View>
																</View>
															) : waitingOrgNames.length > 0 &&
																targetTenants[0] ? (
																<View
																	className="gap-1"
																	testID={teamBridgeCrossingRequestId(
																		testIdScope,
																		"target",
																	)}
																>
																	<Text className="text-meta text-ink-muted">
																		{t(
																			"mobile.team_bridge.crossing.target_org_label",
																		)}
																	</Text>
																	<Text className="text-body-sm font-semibold text-ink">
																		{targetTenants[0].tenant_name}
																	</Text>
																</View>
															) : null}
															<Input
																label={t(
																	"mobile.team_bridge.crossing.local_name_label",
																)}
																value={channelNames[rowKey] ?? ""}
																onChangeText={(text) => {
																	setItemError(rowKey, null);
																	setChannelNames((prev) => ({
																		...prev,
																		[rowKey]: text,
																	}));
																}}
																placeholder={t(
																	"mobile.team_bridge.crossing.local_name_placeholder",
																	{ name: request.proposed_channel_name },
																)}
																disabled={busy}
																maxLength={128}
																testID={teamBridgeCrossingRequestId(
																	testIdScope,
																	"name",
																)}
															/>
															<View className="flex-row flex-wrap gap-2">
																<Button
																	label={t(
																		"mobile.team_bridge.crossing.accept",
																	)}
																	size="sm"
																	loading={busy}
																	disabled={busy || !chosenOrgId}
																	testID={teamBridgeCrossingRequestId(
																		testIdScope,
																		"accept",
																	)}
																	onPress={() => {
																		void acceptRequest(request);
																	}}
																/>
																<Button
																	label={t(
																		"mobile.team_bridge.crossing.decline",
																	)}
																	variant="outline"
																	size="sm"
																	disabled={busy}
																	testID={teamBridgeCrossingRequestId(
																		testIdScope,
																		"decline",
																	)}
																	onPress={() => {
																		void declineRequest(request);
																	}}
																/>
															</View>
														</View>
													)}
												</View>
											</Card>
											{highlighted ? (
												<View
													pointerEvents="none"
													aria-hidden
													testID={teamBridgeCrossingRequestId(
														testIdScope,
														"highlight",
													)}
													className="absolute inset-y-0 start-0 w-1 bg-accent"
												/>
											) : null}
										</View>
									);
								})
							)}
						</View>

						{/* Section 2: Outbound shared channel approvals */}
						{canUseOrgQueues ? (
							<View
								className="gap-3"
								testID={SURFACE.teamBridgeApprovalsOutbound}
							>
								<SectionHeader
									label={t("mobile.team_bridge.crossing.section_outbound")}
								/>
								{sectionNotices.outbound ? (
									<Alert severity="info">{sectionNotices.outbound}</Alert>
								) : null}
								{data.outbound.length === 0 ? (
									<Text className="text-body-sm text-ink-dim">
										{t("mobile.team_bridge.crossing.section_outbound_empty")}
									</Text>
								) : (
									data.outbound.map((item) => {
										const busy = Boolean(busyIds[item.id]);
										const editing = editingOutbound[item.id] !== undefined;
										const draftBody = editingOutbound[item.id] ?? item.body;
										const draftEmpty = editing && draftBody.trim().length === 0;
										const expiry = formatApprovalExpiry(
											item.expires_at,
											locale,
										);
										const highlighted =
											highlightId === item.id &&
											(highlightKind === null || highlightKind === "outbound");
										const cardError = itemErrors[item.id];
										return (
											<View
												key={item.id}
												className="relative overflow-hidden rounded-md"
											>
												<Card
													inList
													testID={teamBridgeCrossingOutboundId(item.id)}
												>
													<View className="gap-3">
														<View className="flex-row flex-wrap items-center justify-between gap-2">
															<Text
																accessibilityRole="header"
																accessibilityLabel={channelAccessibleName(
																	item.channel_name,
																)}
																className="min-w-0 flex-1 text-label font-semibold text-ink"
															>
																{channelHeading(item.channel_name)}
															</Text>
															<Badge
																label={outboundActorLabel(item)}
																tone="neutral"
															/>
														</View>
														{expiry ? (
															<Text className="text-meta text-ink-dim">
																{t("mobile.team_bridge.crossing.expires", {
																	time: expiry,
																})}
															</Text>
														) : null}
														{editing ? (
															<View className="gap-1">
																<Textarea
																	label={t(
																		"mobile.team_bridge.crossing.edit_label",
																	)}
																	value={draftBody}
																	invalid={draftEmpty}
																	onChangeText={(text) => {
																		setItemError(item.id, null);
																		setEditingOutbound((prev) => ({
																			...prev,
																			[item.id]: text,
																		}));
																	}}
																	disabled={busy}
																	testID={teamBridgeCrossingOutboundId(
																		item.id,
																		"input",
																	)}
																/>
																{draftEmpty ? (
																	<Text
																		accessibilityRole="alert"
																		className="text-meta text-danger"
																	>
																		{t(
																			"mobile.team_bridge.crossing.empty_body_error",
																		)}
																	</Text>
																) : null}
															</View>
														) : (
															<View className="rounded-sm bg-sunken px-3 py-2">
																<Text className="text-body-sm text-ink">
																	{item.body}
																</Text>
															</View>
														)}
														{cardError ? (
															<Alert severity="error">{cardError}</Alert>
														) : null}
														<View className="flex-row flex-wrap gap-2">
															<Button
																label={t(
																	"mobile.team_bridge.crossing.approve_send",
																)}
																size="sm"
																loading={busy}
																disabled={busy || draftEmpty}
																testID={teamBridgeCrossingOutboundId(
																	item.id,
																	"approve",
																)}
																onPress={() => {
																	void approveOutbound(item);
																}}
															/>
															<Button
																label={t("mobile.team_bridge.crossing.reject")}
																variant="outline"
																size="sm"
																disabled={busy}
																testID={teamBridgeCrossingOutboundId(
																	item.id,
																	"reject",
																)}
																onPress={() => {
																	void rejectOutbound(item);
																}}
															/>
															<Button
																label={t(
																	editing
																		? "mobile.team_bridge.crossing.cancel_edit"
																		: "mobile.team_bridge.crossing.edit_message",
																)}
																variant="quiet"
																size="sm"
																disabled={busy}
																testID={teamBridgeCrossingOutboundId(
																	item.id,
																	"edit",
																)}
																onPress={() => {
																	setEditingOutbound((prev) => {
																		if (prev[item.id] !== undefined) {
																			const { [item.id]: _dropped, ...rest } =
																				prev;
																			return rest;
																		}
																		return { ...prev, [item.id]: item.body };
																	});
																}}
															/>
														</View>
													</View>
												</Card>
												{highlighted ? (
													<View
														pointerEvents="none"
														aria-hidden
														className="absolute inset-y-0 start-0 w-1 bg-accent"
													/>
												) : null}
											</View>
										);
									})
								)}
							</View>
						) : null}

						{/* Section 3: Inbound held messages */}
						{canUseOrgQueues ? (
							<View
								className="gap-3"
								testID={SURFACE.teamBridgeApprovalsInbound}
							>
								<SectionHeader
									label={t("mobile.team_bridge.crossing.section_inbound")}
								/>
								{sectionNotices.inbound ? (
									<Alert severity="info">{sectionNotices.inbound}</Alert>
								) : null}
								{data.inbound.length === 0 ? (
									<Text className="text-body-sm text-ink-dim">
										{t("mobile.team_bridge.crossing.section_inbound_empty")}
									</Text>
								) : (
									data.inbound.map((item) => {
										const busy = Boolean(busyIds[item.id]);
										const people = orgs[item.tenant_id]?.people ?? NO_PEOPLE;
										const sender = item.sender ?? null;
										const subject = sender
											? senderSubject(sender, people, item.tenant_id)
											: null;
										const senderName = sender
											? model.senderLabel(sender, people, item.tenant_id)
											: t("mobile.team_bridge.profile.unknown_sender");
										const externalOrg = sender
											? model.senderExternalOrg(sender, item.tenant_id)
											: null;
										const preview =
											item.body_preview?.trim() || item.body?.trim() || "";
										const highlighted =
											highlightId === item.id &&
											(highlightKind === null || highlightKind === "inbound");
										const cardError = itemErrors[item.id];
										return (
											<View
												key={item.id}
												className="relative overflow-hidden rounded-md"
											>
												<Card
													inList
													testID={teamBridgeCrossingInboundId(item.id)}
												>
													<View className="gap-3">
														<Text
															accessibilityRole="header"
															accessibilityLabel={channelAccessibleName(
																item.channel_name,
															)}
															className="text-label font-semibold text-ink"
														>
															{channelHeading(item.channel_name)}
														</Text>
														<View className="flex-row items-center gap-2">
															{subject ? (
																<ProfileSubjectAvatar
																	subject={subject}
																	size="sm"
																/>
															) : (
																<UnknownSenderAvatar
																	kind={sender?.kind ?? "unknown"}
																	size="sm"
																/>
															)}
															<View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
																<Text className="text-body-sm font-semibold text-ink">
																	{senderName}
																</Text>
																{sender?.kind === "agent" ? (
																	<Badge
																		label={t(
																			"mobile.team_bridge.profile.badge_agent",
																		)}
																		tone="neutral"
																	/>
																) : null}
																{externalOrg ? (
																	<Badge
																		label={externalOrg}
																		tone="info"
																		accessibilityLabel={t(
																			"mobile.team_bridge.crossing.external_org_label",
																			{ org: externalOrg },
																		)}
																	/>
																) : null}
															</View>
														</View>
														{preview ? (
															<View className="rounded-sm bg-sunken px-3 py-2">
																<Text className="text-body-sm text-ink">
																	{preview}
																</Text>
															</View>
														) : null}
														{cardError ? (
															<Alert severity="error">{cardError}</Alert>
														) : null}
														<View className="flex-row flex-wrap gap-2">
															<Button
																label={t("mobile.team_bridge.crossing.release")}
																size="sm"
																loading={busy}
																disabled={busy}
																testID={teamBridgeCrossingInboundId(
																	item.id,
																	"release",
																)}
																onPress={() => {
																	void releaseInbound(item);
																}}
															/>
															<Button
																label={t("mobile.team_bridge.crossing.discard")}
																variant="outline"
																size="sm"
																disabled={busy}
																testID={teamBridgeCrossingInboundId(
																	item.id,
																	"discard",
																)}
																onPress={() => {
																	void discardInbound(item);
																}}
															/>
														</View>
													</View>
												</Card>
												{highlighted ? (
													<View
														pointerEvents="none"
														aria-hidden
														className="absolute inset-y-0 start-0 w-1 bg-accent"
													/>
												) : null}
											</View>
										);
									})
								)}
							</View>
						) : null}
					</>
				)}
			</ScrollView>
		</Screen>
	);
}

export default function TeamBridgeApprovalsScreen() {
	const gate = useTeamBridgeState((s) => s.gate);
	const rawParams = useLocalSearchParams<{
		approvalId?: string;
		approval_id?: string;
		approvalKind?: string;
		approval_kind?: string;
	}>();
	const { approvalId, approvalKind } = approvalsRouteParams(rawParams);
	// Signed-in free/Personal accounts (`plan_required`) can still review incoming
	// Team Bridge Crossing requests and open Radient Console for the 30-day no-card trial.
	if (gate !== "open" && gate !== "plan_required") {
		return (
			<BridgeGate headerLeading={<BridgeBack fallback="/team-bridge" />}>
				{null}
			</BridgeGate>
		);
	}
	return (
		<ApprovalsContent highlightId={approvalId} highlightKind={approvalKind} />
	);
}
