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
	Pressable,
	RefreshControl,
	ScrollView,
	Text,
	View,
} from "react-native";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import { activeLocale, t } from "@/i18n";
import { isHubError } from "@/team-bridge/client";
import type {
	CrossingCandidateTenant,
	CrossingInboundApproval,
	CrossingOutboundApproval,
	CrossingRequest,
	DirectoryMember,
} from "@/team-bridge/contract";
import * as model from "@/team-bridge/model";
import { senderSubject } from "@/team-bridge/profile";
import { useTeamBridge, useTeamBridgeState } from "@/team-bridge/provider";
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
import { TOUCH_FLOOR, useCompactChrome } from "@/ui/layout";
import { cx } from "@/ui/variants";
import { BridgeBack, BridgeGate } from "./gate";
import { ProfileSubjectAvatar, UnknownSenderAvatar } from "./profile-card";
import { BridgeThreadTitle } from "./thread-chrome";

export const RADIENT_CONSOLE_TEAM_URL =
	"https://console.radienthq.com/dashboard/team";

const NO_PEOPLE: readonly DirectoryMember[] = [];

const single = (value: string | string[] | undefined): string | null =>
	typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** Parse highlight params from both camelCase and wire snake_case deep links. */
export function approvalsRouteParams(params: {
	approvalId?: string | string[];
	approval_id?: string | string[];
	approvalKind?: string | string[];
	approval_kind?: string | string[];
}): { approvalId: string | null; approvalKind: "outbound" | "inbound" | null } {
	const approvalId = single(params.approvalId) ?? single(params.approval_id);
	const rawKind = single(params.approvalKind) ?? single(params.approval_kind);
	const approvalKind =
		rawKind === "outbound" || rawKind === "inbound" ? rawKind : null;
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
	const agent =
		item.agent_name?.trim() || t("mobile.team_bridge.profile.badge_agent");
	const mcp = item.via_mcp_client?.trim();
	return mcp ? `${agent} · ${mcp}` : agent;
}

/** Entitled candidate organizations where the signed-in admin may accept a request. */
export function resolveEntitledTenants(
	candidates: readonly CrossingCandidateTenant[],
): CrossingCandidateTenant[] {
	return candidates.filter((candidate) => candidate.entitled);
}

/** Format a local channel heading with a single leading `# `. */
function channelHeading(name: string | undefined): string {
	const trimmed = name?.trim();
	if (!trimmed) return t("mobile.team_bridge.crossing.unknown_channel");
	return trimmed.startsWith("#") ? trimmed : `# ${trimmed}`;
}

function isAlreadyDecidedError(error: unknown): boolean {
	return (
		isHubError(error) &&
		(error.kind === "conflict" || error.kind === "not_found")
	);
}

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
	highlightKind: "outbound" | "inbound" | null;
}) {
	const { hub, actions } = useTeamBridge();
	const gate = useTeamBridgeState((s) => s.gate);
	const crossingRevision = useTeamBridgeState((s) => s.crossingRevision);
	const orgs = useTeamBridgeState((s) => s.orgs);
	const compact = useCompactChrome();
	useLocaleFrame();
	const locale = activeLocale();
	const canUseOrgQueues = gate === "open";

	const [data, setData] = useState<ApprovalsData>(EMPTY_DATA);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busyIds, setBusyIds] = useState<Record<string, true>>({});
	const [channelNames, setChannelNames] = useState<Record<string, string>>({});
	const [selectedOrgs, setSelectedOrgs] = useState<Record<string, string>>({});
	const [editingOutbound, setEditingOutbound] = useState<
		Record<string, string>
	>({});
	const loadIdRef = useRef(0);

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

	const openConsoleTrial = useCallback(() => {
		setActionError(null);
		void WebBrowser.openBrowserAsync(RADIENT_CONSOLE_TEAM_URL).catch(() =>
			setActionError(t("mobile.team_bridge.gate.console_error")),
		);
	}, []);

	const acceptRequest = useCallback(
		async (request: CrossingRequest) => {
			const selectedId = selectedOrgs[request.id];
			const targetTenantId =
				entitledTenants.find((tenant) => tenant.tenant_id === selectedId)
					?.tenant_id ?? entitledTenants[0]?.tenant_id;
			if (!targetTenantId || busyIds[request.id]) return;
			markBusy(request.id, true);
			setActionError(null);
			try {
				const localName = channelNames[request.id]?.trim() || undefined;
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
					setData((prev) => ({
						...prev,
						requests: prev.requests.filter((r) => r.id !== request.id),
					}));
					setActionError(t("mobile.team_bridge.crossing.already_decided"));
					void refreshCounts();
				} else {
					setActionError(t("mobile.team_bridge.crossing.action_error"));
				}
			} finally {
				markBusy(request.id, false);
			}
		},
		[
			actions,
			busyIds,
			channelNames,
			entitledTenants,
			hub,
			markBusy,
			refreshCounts,
			selectedOrgs,
		],
	);

	const declineRequest = useCallback(
		async (request: CrossingRequest) => {
			if (busyIds[request.id]) return;
			markBusy(request.id, true);
			setActionError(null);
			try {
				await hub.declineCrossingRequest(request.id);
				setData((prev) => ({
					...prev,
					requests: prev.requests.filter((r) => r.id !== request.id),
				}));
				void refreshCounts();
			} catch (error) {
				if (isAlreadyDecidedError(error)) {
					setData((prev) => ({
						...prev,
						requests: prev.requests.filter((r) => r.id !== request.id),
					}));
					setActionError(t("mobile.team_bridge.crossing.already_decided"));
					void refreshCounts();
				} else {
					setActionError(t("mobile.team_bridge.crossing.action_error"));
				}
			} finally {
				markBusy(request.id, false);
			}
		},
		[busyIds, hub, markBusy, refreshCounts],
	);

	const approveOutbound = useCallback(
		async (item: CrossingOutboundApproval) => {
			if (busyIds[item.id]) return;
			const edited = editingOutbound[item.id];
			const bodyOverride =
				edited !== undefined && edited !== item.body ? edited : undefined;
			if (bodyOverride !== undefined && bodyOverride.trim() === "") return;
			markBusy(item.id, true);
			setActionError(null);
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
					setActionError(t("mobile.team_bridge.crossing.already_decided"));
					void refreshCounts();
				} else {
					setActionError(t("mobile.team_bridge.crossing.action_error"));
				}
			} finally {
				markBusy(item.id, false);
			}
		},
		[busyIds, editingOutbound, hub, markBusy, refreshCounts],
	);

	const rejectOutbound = useCallback(
		async (item: CrossingOutboundApproval) => {
			if (busyIds[item.id]) return;
			markBusy(item.id, true);
			setActionError(null);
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
					setActionError(t("mobile.team_bridge.crossing.already_decided"));
					void refreshCounts();
				} else {
					setActionError(t("mobile.team_bridge.crossing.action_error"));
				}
			} finally {
				markBusy(item.id, false);
			}
		},
		[busyIds, hub, markBusy, refreshCounts],
	);

	const releaseInbound = useCallback(
		async (item: CrossingInboundApproval) => {
			if (busyIds[item.id]) return;
			markBusy(item.id, true);
			setActionError(null);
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
					setActionError(t("mobile.team_bridge.crossing.already_decided"));
					void refreshCounts();
				} else {
					setActionError(t("mobile.team_bridge.crossing.action_error"));
				}
			} finally {
				markBusy(item.id, false);
			}
		},
		[busyIds, hub, markBusy, refreshCounts],
	);

	const discardInbound = useCallback(
		async (item: CrossingInboundApproval) => {
			if (busyIds[item.id]) return;
			markBusy(item.id, true);
			setActionError(null);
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
					setActionError(t("mobile.team_bridge.crossing.already_decided"));
					void refreshCounts();
				} else {
					setActionError(t("mobile.team_bridge.crossing.action_error"));
				}
			} finally {
				markBusy(item.id, false);
			}
		},
		[busyIds, hub, markBusy, refreshCounts],
	);

	const totalItems =
		data.requests.length + data.outbound.length + data.inbound.length;
	const showEmpty = !loading && !loadError && totalItems === 0;

	return (
		<Screen
			title={t("mobile.team_bridge.crossing.title")}
			titleNode={
				<BridgeThreadTitle title={t("mobile.team_bridge.crossing.title")} />
			}
			compact={compact}
			headerLeading={<BridgeBack fallback="/team-bridge" />}
			scroll={false}
			testID={SCREEN.teamBridgeApprovals}
		>
			<ScrollView
				className="flex-1"
				contentContainerClassName="gap-4 px-4 py-4 pb-8"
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
				{actionError ? (
					<Alert
						severity="error"
						testID={loadError ? undefined : SURFACE.teamBridgeApprovalsError}
					>
						{actionError}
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
							{data.requests.length === 0 ? (
								<Text className="text-body-sm text-ink-dim">
									{t("mobile.team_bridge.crossing.section_requests_empty")}
								</Text>
							) : (
								data.requests.map((request) => {
									const busy = Boolean(busyIds[request.id]);
									const invitingOrg =
										request.source_tenant_name?.trim() ||
										request.source_tenant_id;
									const initiator = request.initiator_label?.trim();
									const selectedId = selectedOrgs[request.id];
									const chosenOrgId =
										entitledTenants.find(
											(tenant) => tenant.tenant_id === selectedId,
										)?.tenant_id ?? entitledTenants[0]?.tenant_id;
									const existingOrgs = (
										request.existing_external_orgs ?? []
									).filter(Boolean);
									const highlighted = highlightId === request.id;
									return (
										<View
											key={request.id}
											className={cx(
												highlighted && "rounded-md border-s-4 border-accent",
											)}
										>
											<Card
												inList
												testID={teamBridgeCrossingRequestId(request.id)}
											>
												<View className="gap-3">
													<View className="flex-row flex-wrap items-center justify-between gap-2">
														<Text
															accessibilityRole="header"
															className="min-w-0 flex-1 text-label font-semibold text-ink"
														>
															{channelHeading(request.proposed_channel_name)}
														</Text>
														<Badge
															label={t(
																"mobile.team_bridge.crossing.external_badge",
															)}
															tone="info"
														/>
													</View>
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
													{entitledTenants.length === 0 ? (
														<View className="gap-2.5 rounded-sm border border-hairline bg-canvas p-3">
															<Text className="text-body-sm font-semibold text-ink">
																{t(
																	"mobile.team_bridge.crossing.trial_required_title",
																)}
															</Text>
															<Text className="text-body-sm text-ink-muted">
																{t(
																	"mobile.team_bridge.crossing.trial_required_body",
																)}
															</Text>
															<View className="flex-row flex-wrap gap-2">
																<Button
																	label={t(
																		"mobile.team_bridge.crossing.trial_console_cta",
																	)}
																	size="sm"
																	testID={
																		CONTROL.teamBridgeApprovalsTrialConsole
																	}
																	onPress={openConsoleTrial}
																/>
																<Button
																	label={t(
																		"mobile.team_bridge.crossing.decline",
																	)}
																	variant="outline"
																	size="sm"
																	disabled={busy}
																	testID={teamBridgeCrossingRequestId(
																		request.id,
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
															{entitledTenants.length > 1 ? (
																<View className="gap-1.5">
																	<Text className="text-meta text-ink-muted">
																		{t(
																			"mobile.team_bridge.crossing.target_org_label",
																		)}
																	</Text>
																	<View className="flex-row flex-wrap gap-2">
																		{entitledTenants.map((tenant) => {
																			const selected =
																				tenant.tenant_id === chosenOrgId;
																			return (
																				<Pressable
																					key={tenant.tenant_id}
																					accessibilityRole={ROLE.radio}
																					accessibilityState={{
																						selected,
																						checked: selected,
																					}}
																					testID={teamBridgeCrossingRequestId(
																						request.id,
																						`org-${tenant.tenant_id}`,
																					)}
																					onPress={() =>
																						setSelectedOrgs((prev) => ({
																							...prev,
																							[request.id]: tenant.tenant_id,
																						}))
																					}
																					style={{ minHeight: TOUCH_FLOOR }}
																					className={cx(
																						"justify-center rounded-sm border px-3 py-1.5",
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
															) : null}
															<Input
																label={t(
																	"mobile.team_bridge.crossing.local_name_label",
																)}
																value={channelNames[request.id] ?? ""}
																onChangeText={(text) =>
																	setChannelNames((prev) => ({
																		...prev,
																		[request.id]: text,
																	}))
																}
																placeholder={t(
																	"mobile.team_bridge.crossing.local_name_placeholder",
																	{ name: request.proposed_channel_name },
																)}
																disabled={busy}
																maxLength={128}
																testID={teamBridgeCrossingRequestId(
																	request.id,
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
																		request.id,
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
																		request.id,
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
								{data.outbound.length === 0 ? (
									<Text className="text-body-sm text-ink-dim">
										{t("mobile.team_bridge.crossing.section_outbound_empty")}
									</Text>
								) : (
									data.outbound.map((item) => {
										const busy = Boolean(busyIds[item.id]);
										const editing = editingOutbound[item.id] !== undefined;
										const draftBody = editingOutbound[item.id] ?? item.body;
										const expiry = formatApprovalExpiry(
											item.expires_at,
											locale,
										);
										const highlighted =
											highlightId === item.id &&
											(highlightKind === null || highlightKind === "outbound");
										return (
											<View
												key={item.id}
												className={cx(
													highlighted && "rounded-md border-s-4 border-accent",
												)}
											>
												<Card
													inList
													testID={teamBridgeCrossingOutboundId(item.id)}
												>
													<View className="gap-2.5">
														<View className="flex-row flex-wrap items-center justify-between gap-2">
															<Text
																accessibilityRole="header"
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
															<Textarea
																label={t(
																	"mobile.team_bridge.crossing.edit_label",
																)}
																value={draftBody}
																onChangeText={(text) =>
																	setEditingOutbound((prev) => ({
																		...prev,
																		[item.id]: text,
																	}))
																}
																disabled={busy}
																testID={teamBridgeCrossingOutboundId(
																	item.id,
																	"input",
																)}
															/>
														) : (
															<View className="rounded-sm bg-sunken px-3 py-2">
																<Text className="text-body-sm text-ink">
																	{item.body}
																</Text>
															</View>
														)}
														<View className="flex-row flex-wrap gap-2">
															<Button
																label={t(
																	"mobile.team_bridge.crossing.approve_send",
																)}
																size="sm"
																loading={busy}
																disabled={
																	busy ||
																	(editing && draftBody.trim().length === 0)
																}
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
										return (
											<View
												key={item.id}
												className={cx(
													highlighted && "rounded-md border-s-4 border-accent",
												)}
											>
												<Card
													inList
													testID={teamBridgeCrossingInboundId(item.id)}
												>
													<View className="gap-2.5">
														<Text
															accessibilityRole="header"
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
															<View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
																<Text className="text-body-sm font-semibold text-ink">
																	{senderName}
																</Text>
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
