import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversation as makeConversation } from "@/team-bridge/__tests__/fixtures";
import { HubError } from "@/team-bridge/client";
import type {
	CrossingInboundApproval,
	CrossingOutboundApproval,
	CrossingRequest,
} from "@/team-bridge/contract";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	CONTROL,
	EMPTY,
	SURFACE,
	teamBridgeCrossingInboundId,
	teamBridgeCrossingOutboundId,
	teamBridgeCrossingRequestId,
} from "@/ui/a11y";

const host = vi.hoisted(() => ({
	platformOs: "ios" as "ios" | "android" | "web",
	effectiveScale: 1,
	composedDir: {} as Record<string, unknown>,
	keyboardOverlap: 0,
	screenBottomInset: undefined as string | undefined,
	scrollKeyboardPersist: undefined as string | undefined,
	scrollPaddingBottom: undefined as number | undefined,
	invalidTextareas: new Set<string>(),
	gate: "open" as "open" | "plan_required" | "signed_out",
	crossingRevision: 0,
	params: {} as Record<string, string | undefined>,
	presses: new Map<string, () => void>(),
	inputs: new Map<string, (value: string) => void>(),
	testIDs: new Set<string>(),
	testIDCounts: new Map<string, number>(),
	badges: [] as Array<{
		label: string;
		testID?: string;
		scale?: number;
		wrap?: boolean;
	}>,
	alerts: [] as Array<{
		severity: string;
		title?: string;
		titleDir?: Record<string, unknown>;
		bodyDir?: Record<string, unknown>;
		testID?: string;
	}>,
	textDirs: new Map<string, unknown>(),
	texts: [] as string[],
	openBrowserAsync: vi.fn(async () => ({ type: "opened" })),
	hub: {
		listCrossingRequests: vi.fn(),
		acceptCrossingRequest: vi.fn(),
		declineCrossingRequest: vi.fn(),
		listCrossingOutboundApprovals: vi.fn(),
		approveCrossingOutbound: vi.fn(),
		rejectCrossingOutbound: vi.fn(),
		listCrossingInboundApprovals: vi.fn(),
		releaseCrossingInbound: vi.fn(),
		discardCrossingInbound: vi.fn(),
	},
	actions: {
		adopt: vi.fn(),
		refreshCrossingSummary: vi.fn(async () => undefined),
		refreshUnread: vi.fn(async () => undefined),
		loadOrganization: vi.fn(async () => undefined),
		checkStatus: vi.fn(async () => undefined),
	},
}));

vi.mock("expo-router", () => ({
	useLocalSearchParams: () => host.params,
	useRouter: () => ({
		canGoBack: () => true,
		back: vi.fn(),
		replace: vi.fn(),
		push: vi.fn(),
	}),
}));
vi.mock("expo-web-browser", () => ({
	openBrowserAsync: host.openBrowserAsync,
}));
vi.mock("react-native", () => ({
	Platform: {
		get OS() {
			return host.platformOs;
		},
	},
	RefreshControl: () => null,
	ScrollView: ({
		children,
		keyboardShouldPersistTaps,
		contentContainerStyle,
	}: {
		children?: ReactNode;
		keyboardShouldPersistTaps?: string;
		contentContainerStyle?: { paddingBottom?: number };
	}) => {
		host.scrollKeyboardPersist = keyboardShouldPersistTaps;
		host.scrollPaddingBottom = contentContainerStyle?.paddingBottom;
		return children ?? null;
	},
	View: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		if (testID) {
			host.testIDs.add(testID);
			host.testIDCounts.set(testID, (host.testIDCounts.get(testID) ?? 0) + 1);
		}
		return children ?? null;
	},
	Text: ({
		children,
		testID,
		dir,
	}: {
		children?: ReactNode;
		testID?: string;
		dir?: string;
	}) => {
		if (testID) {
			host.testIDs.add(testID);
			host.testIDCounts.set(testID, (host.testIDCounts.get(testID) ?? 0) + 1);
			if (dir !== undefined) host.textDirs.set(testID, dir);
		}
		if (typeof children === "string") host.texts.push(children);
		return children ?? null;
	},
	Pressable: ({
		children,
		testID,
		onPress,
	}: {
		children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
		testID?: string;
		onPress?: () => void;
	}) => {
		if (testID) {
			host.testIDs.add(testID);
			host.testIDCounts.set(testID, (host.testIDCounts.get(testID) ?? 0) + 1);
		}
		if (testID && onPress) host.presses.set(testID, onPress);
		return typeof children === "function"
			? children({ pressed: false })
			: (children ?? null);
	},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useLocaleFrame: () => "en",
	useConnection: () => ({}),
}));
vi.mock("@/features/session/keyboard-frame", () => ({
	useKeyboardFrame: () => ({
		overlap: host.keyboardOverlap,
		height: host.keyboardOverlap,
		visible: host.keyboardOverlap > 0,
	}),
}));
vi.mock("@/team-bridge/provider", () => ({
	useTeamBridge: () => ({ hub: host.hub, actions: host.actions }),
	useTeamBridgeState: <T,>(selector: (state: Record<string, unknown>) => T) =>
		selector({
			gate: host.gate,
			crossingRevision: host.crossingRevision,
			orgs: {},
		}),
}));
vi.mock("@/ui/layout", () => ({
	TOUCH_FLOOR: 44,
	useCompactChrome: () => false,
}));
vi.mock("@/ui/direction", () => ({
	useComposedDir: () => host.composedDir,
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({
		scale: host.effectiveScale,
		effectiveScale: host.effectiveScale,
		preference: "system",
		setPreference: vi.fn(),
		platformScale: host.effectiveScale,
		variables: {},
	}),
}));
vi.mock("@/ui/components/screen", () => ({
	Screen: ({
		children,
		testID,
		bottomInset,
	}: {
		children?: ReactNode;
		testID?: string;
		bottomInset?: string;
	}) => {
		if (testID) host.testIDs.add(testID);
		host.screenBottomInset = bottomInset;
		return children ?? null;
	},
}));
vi.mock("@/ui/components/card", () => ({
	Card: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		if (testID) {
			host.testIDs.add(testID);
			host.testIDCounts.set(testID, (host.testIDCounts.get(testID) ?? 0) + 1);
		}
		return children ?? null;
	},
}));
vi.mock("@/ui/components/badge", () => ({
	Badge: ({
		label,
		testID,
		scale,
		wrap,
	}: {
		label: string;
		testID?: string;
		scale?: number;
		wrap?: boolean;
	}) => {
		if (testID) {
			host.testIDs.add(testID);
			host.testIDCounts.set(testID, (host.testIDCounts.get(testID) ?? 0) + 1);
		}
		host.badges.push({ label, testID, scale, wrap });
		host.texts.push(label);
		return label;
	},
}));
vi.mock("@/ui/components/section-header", () => ({
	SectionHeader: ({ label }: { label: string }) => {
		host.texts.push(label);
		return label;
	},
}));
vi.mock("@/ui/components/skeleton", () => ({ Skeleton: () => null }));
vi.mock("@/ui/components/alert", () => ({
	Alert: ({
		severity,
		title,
		titleDir,
		bodyDir,
		children,
		testID,
		action,
	}: {
		severity: string;
		title?: string;
		titleDir?: Record<string, unknown>;
		bodyDir?: Record<string, unknown>;
		children?: ReactNode;
		testID?: string;
		action?: { label: string; testID: string; onPress: () => void };
	}) => {
		if (testID) {
			host.testIDs.add(testID);
			host.testIDCounts.set(testID, (host.testIDCounts.get(testID) ?? 0) + 1);
		}
		host.alerts.push({ severity, title, titleDir, bodyDir, testID });
		if (typeof title === "string") host.texts.push(title);
		if (typeof children === "string") host.texts.push(children);
		if (action) {
			host.testIDs.add(action.testID);
			host.presses.set(action.testID, action.onPress);
		}
		return children ?? null;
	},
}));
vi.mock("@/ui/components/button", () => ({
	Button: ({
		label,
		testID,
		onPress,
	}: {
		label: string;
		testID: string;
		onPress: () => void;
	}) => {
		host.testIDs.add(testID);
		host.testIDCounts.set(testID, (host.testIDCounts.get(testID) ?? 0) + 1);
		host.presses.set(testID, onPress);
		host.texts.push(label);
		return null;
	},
}));
vi.mock("@/ui/components/input", () => ({
	Input: ({
		testID,
		onChangeText,
	}: {
		testID: string;
		onChangeText: (value: string) => void;
	}) => {
		host.testIDs.add(testID);
		host.testIDCounts.set(testID, (host.testIDCounts.get(testID) ?? 0) + 1);
		host.inputs.set(testID, onChangeText);
		return null;
	},
}));
vi.mock("@/ui/components/textarea", () => ({
	Textarea: ({
		testID,
		invalid,
		onChangeText,
	}: {
		testID: string;
		invalid?: boolean;
		onChangeText: (value: string) => void;
	}) => {
		host.testIDs.add(testID);
		host.inputs.set(testID, onChangeText);
		if (invalid) host.invalidTextareas.add(testID);
		else host.invalidTextareas.delete(testID);
		return null;
	},
}));
vi.mock("./gate", () => ({
	RADIENT_CONSOLE_TEAM_URL: "https://console.radienthq.com/dashboard/team",
	BridgeBack: () => null,
	BridgeGate: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("./profile-card", () => ({
	ProfileSubjectAvatar: () => null,
	UnknownSenderAvatar: () => null,
}));
vi.mock("./thread-chrome", () => ({ BridgeThreadTitle: () => null }));

const {
	default: TeamBridgeApprovalsScreen,
	RADIENT_CONSOLE_TEAM_URL,
	adminReviewContext,
	approvalsRouteParams,
	crossingActionErrorMessage,
	isAlreadyDecidedError,
	outboundActorLabel,
	reconcilePartialOrgAdminDecline,
	resolveDeclineTenantId,
	resolveRequestTargetTenants,
} = await import("./approvals-screen");

const sampleRequest: CrossingRequest = {
	id: "bcr_1",
	direction: "incoming",
	mode: "new_channel",
	source_tenant_id: "tnt_partner",
	source_tenant_name: "Partner Co",
	source_account_id: "acct_partner",
	initiator_label: "Sam Patel",
	proposed_channel_name: "launch-sync",
	note: "Coordinate joint launch",
	status: "pending",
	last_sent_at: "2026-12-16T10:00:00Z",
	created_at: "2026-12-16T10:00:00Z",
	updated_at: "2026-12-16T10:00:00Z",
	expires_at: "2026-12-23T10:00:00Z",
};

const sampleOutbound: CrossingOutboundApproval = {
	id: "boa_1",
	tenant_id: "tnt_a",
	conversation_id: "bcv_ext",
	channel_name: "launch-sync",
	owner_account_id: "acct_me",
	sender_kind: "agent",
	agent_name: "Aida",
	via_mcp_client: "claude-code",
	body: "Proposed update to Partner Co.",
	body_hash: "h1",
	status: "pending",
	created_at: "2026-12-16T10:00:00Z",
	expires_at: "2026-12-16T12:00:00Z",
};

const sampleInbound: CrossingInboundApproval = {
	id: "bia_1",
	tenant_id: "tnt_a",
	conversation_id: "bcv_ext",
	channel_name: "launch-sync",
	message_id: "bcm_44",
	seq: 44,
	owner_account_id: "acct_me",
	sender: {
		account_id: "acct_partner",
		kind: "human",
		display_label: "Sam Patel",
		tenant_id: "tnt_partner",
		tenant_name: "Partner Co",
	},
	body_preview: "Can your agent inspect the rollout?",
	status: "pending",
	created_at: "2026-12-16T10:05:00Z",
	expires_at: "2026-12-16T13:05:00Z",
};

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

async function mountScreen() {
	host.testIDs.clear();
	host.testIDCounts.clear();
	host.presses.clear();
	host.inputs.clear();
	host.badges = [];
	host.alerts = [];
	host.textDirs.clear();
	host.texts = [];
	await act(async () => {
		root.render(<TeamBridgeApprovalsScreen />);
	});
	// Flush settled loadAll promises.
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	host.platformOs = "ios";
	host.effectiveScale = 1;
	host.composedDir = {};
	host.keyboardOverlap = 0;
	host.screenBottomInset = undefined;
	host.scrollKeyboardPersist = undefined;
	host.scrollPaddingBottom = undefined;
	host.invalidTextareas.clear();
	host.gate = "open";
	host.crossingRevision = 0;
	host.params = {};
	host.hub.listCrossingRequests.mockResolvedValue({
		requests: [sampleRequest],
		candidate_tenants: [
			{
				tenant_id: "tnt_a",
				tenant_name: "Acme",
				role: "owner",
				entitled: true,
				trial_eligible: false,
			},
		],
	});
	host.hub.listCrossingOutboundApprovals.mockResolvedValue({
		approvals: [sampleOutbound],
	});
	host.hub.listCrossingInboundApprovals.mockResolvedValue({
		approvals: [sampleInbound],
	});
	host.hub.acceptCrossingRequest.mockResolvedValue({
		request: { ...sampleRequest, status: "accepted" },
		conversation: makeConversation({
			id: "bcv_new",
			tenant_id: "tnt_a",
			name: "my-launch",
		}),
	});
	host.hub.declineCrossingRequest.mockResolvedValue({
		...sampleRequest,
		status: "declined",
	});
	host.hub.approveCrossingOutbound.mockResolvedValue({
		approval: { ...sampleOutbound, status: "approved" },
		message: {
			id: "bcm_out",
			conversation_id: "bcv_ext",
			seq: 45,
			sender: { account_id: "acct_me", kind: "agent", display_label: "Aida" },
			body: "Edited update",
			origin: "agent",
			created_at: "2026-12-16T10:10:00Z",
		},
	});
	host.hub.rejectCrossingOutbound.mockResolvedValue({
		...sampleOutbound,
		status: "rejected",
	});
	host.hub.releaseCrossingInbound.mockResolvedValue({
		...sampleInbound,
		status: "released",
	});
	host.hub.discardCrossingInbound.mockResolvedValue({
		...sampleInbound,
		status: "discarded",
	});
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("TeamBridgeApprovalsScreen", () => {
	it("renders all three separated queues and handles Accept (with custom channel name), Edit+Approve, and Release", async () => {
		await mountScreen();

		expect(host.testIDs.has(SURFACE.teamBridgeApprovalsRequests)).toBe(true);
		expect(host.testIDs.has(SURFACE.teamBridgeApprovalsOutbound)).toBe(true);
		expect(host.testIDs.has(SURFACE.teamBridgeApprovalsInbound)).toBe(true);
		expect(host.texts).toContain("External channel requests");
		expect(host.texts).toContain("Outbound external channel approvals");
		expect(host.texts).toContain("Inbound held messages");
		expect(host.texts).toContain("Partner Co");
		expect(host.texts).toContain("Aida · claude-code");

		// 1. Rename local channel and accept external channel request.
		await act(async () => {
			host.inputs.get(teamBridgeCrossingRequestId("bcr_1", "name"))?.(
				"my-launch",
			);
		});
		await act(async () => {
			host.presses.get(teamBridgeCrossingRequestId("bcr_1", "accept"))?.();
		});
		expect(host.hub.acceptCrossingRequest).toHaveBeenCalledWith("bcr_1", {
			tenantId: "tnt_a",
			channelName: "my-launch",
		});
		expect(host.actions.adopt).toHaveBeenCalledWith(
			expect.objectContaining({ id: "bcv_new" }),
		);

		// 2. Edit outbound draft before approving and sending.
		await act(async () => {
			host.presses.get(teamBridgeCrossingOutboundId("boa_1", "edit"))?.();
		});
		await act(async () => {
			host.inputs.get(teamBridgeCrossingOutboundId("boa_1", "input"))?.(
				"Edited update",
			);
		});
		await act(async () => {
			host.presses.get(teamBridgeCrossingOutboundId("boa_1", "approve"))?.();
		});
		expect(host.hub.approveCrossingOutbound).toHaveBeenCalledWith("boa_1", {
			body: "Edited update",
		});

		// 3. Release inbound held message to local agents.
		await act(async () => {
			host.presses.get(teamBridgeCrossingInboundId("bia_1", "release"))?.();
		});
		expect(host.hub.releaseCrossingInbound).toHaveBeenCalledWith("bia_1");
		expect(host.actions.refreshCrossingSummary).toHaveBeenCalled();
	});

	it("keeps native iOS/Android plan_required requests store-compliant and shows Radient Console trial CTA on web (D4)", async () => {
		host.gate = "plan_required";
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [sampleRequest],
			candidate_tenants: [],
		});

		// Native iOS: neutral companion copy, NO clickable external trial/purchase CTA.
		host.platformOs = "ios";
		await mountScreen();
		expect(host.hub.listCrossingOutboundApprovals).not.toHaveBeenCalled();
		expect(host.hub.listCrossingInboundApprovals).not.toHaveBeenCalled();
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_1", "trial")),
		).toBe(false);
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_1", "accept")),
		).toBe(false);
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_1", "decline")),
		).toBe(true);
		expect(host.texts).toContain("Eligible organization required to accept");

		// Web: exposes per-request Radient Console 30-day no-card trial button and clean external channel terms copy.
		host.platformOs = "web";
		await act(async () => root.unmount());
		root = createRoot(dom.container as Element);
		await mountScreen();
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_1", "trial")),
		).toBe(true);
		expect(host.texts).toContain(
			"Start your 30-day free trial (no card required) and accept the external channel terms in Radient Console, then return here to accept this request.",
		);
		await act(async () => {
			host.presses.get(teamBridgeCrossingRequestId("bcr_1", "trial"))?.();
		});
		expect(host.openBrowserAsync).toHaveBeenCalledWith(
			RADIENT_CONSOLE_TEAM_URL,
		);
	});

	it("wires bottomInset='screen', keyboardShouldPersistTaps='handled', keyboard padding, and empty-draft validation (D1 & D5)", async () => {
		host.keyboardOverlap = 260;
		await mountScreen();
		expect(host.screenBottomInset).toBe("screen");
		expect(host.scrollKeyboardPersist).toBe("handled");
		expect(host.scrollPaddingBottom).toBe(292);

		// Clearing an edited outbound draft marks Textarea invalid and renders inline validation copy.
		await act(async () => {
			host.presses.get(teamBridgeCrossingOutboundId("boa_1", "edit"))?.();
		});
		host.texts.length = 0;
		await act(async () => {
			host.inputs.get(teamBridgeCrossingOutboundId("boa_1", "input"))?.("   ");
		});
		expect(
			host.invalidTextareas.has(teamBridgeCrossingOutboundId("boa_1", "input")),
		).toBe(true);
		expect(host.texts).toContain("Message text cannot be empty.");
	});

	it("keeps pending request card intact with inline error on recoverable 409 conflicts (MAJOR-2)", async () => {
		host.hub.acceptCrossingRequest.mockRejectedValueOnce(
			new HubError({
				kind: "conflict",
				status: 409,
				code: "conversation_name_taken",
				message: "name taken",
			}),
		);
		await mountScreen();
		host.testIDs.clear();
		host.texts.length = 0;
		await act(async () => {
			host.presses.get(teamBridgeCrossingRequestId("bcr_1", "accept"))?.();
		});
		expect(host.testIDs.has(teamBridgeCrossingRequestId("bcr_1"))).toBe(true);
		expect(host.texts).toContain(
			"That channel name is already in use. Choose a different name.",
		);
		expect(host.texts).not.toContain(
			"This item was already decided or expired.",
		);

		// Unit matrix for terminal vs recoverable conflicts.
		expect(
			isAlreadyDecidedError(
				new HubError({
					kind: "conflict",
					status: 409,
					code: "conversation_name_taken",
					message: "taken",
				}),
			),
		).toBe(false);
		expect(
			isAlreadyDecidedError(
				new HubError({
					kind: "conflict",
					status: 409,
					code: "member_in_other_connected_org",
					message: "conflict",
				}),
			),
		).toBe(false);
		expect(
			crossingActionErrorMessage(
				new HubError({
					kind: "conflict",
					status: 409,
					code: "member_in_other_connected_org",
					message: "conflict",
				}),
			),
		).toBe(
			"You are already in this external channel through another organization.",
		);
		expect(
			isAlreadyDecidedError(
				new HubError({
					kind: "conflict",
					status: 409,
					code: "invalid_transition",
					rule: "max_tenants_reached",
					message: "max tenants",
				}),
			),
		).toBe(false);
		expect(
			isAlreadyDecidedError(
				new HubError({
					kind: "conflict",
					status: 409,
					code: "invalid_transition",
					rule: "not_pending",
					message: "already decided",
				}),
			),
		).toBe(true);
		expect(
			isAlreadyDecidedError(
				new HubError({
					kind: "not_found",
					status: 404,
					message: "not found",
				}),
			),
		).toBe(true);
	});

	it("renders empty state when all queues are empty", async () => {
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [],
			candidate_tenants: [],
		});
		host.hub.listCrossingOutboundApprovals.mockResolvedValue({ approvals: [] });
		host.hub.listCrossingInboundApprovals.mockResolvedValue({ approvals: [] });
		await mountScreen();
		expect(host.testIDs.has(EMPTY.teamBridgeApprovals)).toBe(true);
	});

	it("surfaces load errors with an accessible Retry action that re-fetches", async () => {
		host.hub.listCrossingRequests.mockRejectedValueOnce(
			new HubError({ kind: "unreachable", message: "offline" }),
		);
		await mountScreen();
		expect(host.testIDs.has(SURFACE.teamBridgeApprovalsError)).toBe(true);
		expect(host.testIDs.has(CONTROL.teamBridgeApprovalsRetry)).toBe(true);

		// Pressing Retry re-fetches and clears the error banner.
		const retry = host.presses.get(CONTROL.teamBridgeApprovalsRetry);
		host.testIDs.clear();
		host.texts.length = 0;
		await act(async () => {
			retry?.();
		});
		expect(host.hub.listCrossingRequests).toHaveBeenCalledTimes(2);
		expect(host.testIDs.has(SURFACE.teamBridgeApprovalsError)).toBe(false);
		expect(host.testIDs.has(SURFACE.teamBridgeApprovalsRequests)).toBe(true);
	});

	it("removes card and surfaces an already-decided notice on terminal 409 conflict", async () => {
		host.hub.declineCrossingRequest.mockRejectedValueOnce(
			new HubError({
				kind: "conflict",
				status: 409,
				code: "invalid_transition",
				rule: "not_pending",
				message: "already decided",
			}),
		);
		await mountScreen();
		host.testIDs.clear();
		host.texts.length = 0;
		await act(async () => {
			host.presses.get(teamBridgeCrossingRequestId("bcr_1", "decline"))?.();
		});
		expect(host.testIDs.has(teamBridgeCrossingRequestId("bcr_1"))).toBe(false);
		expect(host.texts).toContain("This item was already decided or expired.");
	});

	it("parses both camelCase and snake_case highlight route params and formats outbound actor labels", () => {
		expect(
			approvalsRouteParams({
				approval_id: "boa_7",
				approval_kind: "outbound",
			}),
		).toEqual({ approvalId: "boa_7", approvalKind: "outbound" });
		expect(
			approvalsRouteParams({
				approvalId: "bia_9",
				approvalKind: "inbound",
			}),
		).toEqual({ approvalId: "bia_9", approvalKind: "inbound" });
		expect(
			approvalsRouteParams({
				approvalId: "bcr_42",
				approvalKind: "crossing_request",
			}),
		).toEqual({ approvalId: "bcr_42", approvalKind: "crossing_request" });
		expect(
			approvalsRouteParams({
				approval_id: "bcr_43",
				approval_kind: "crossing_request",
			}),
		).toEqual({ approvalId: "bcr_43", approvalKind: "crossing_request" });
		expect(
			approvalsRouteParams({ approvalId: "bia_9", approvalKind: "other" }),
		).toEqual({ approvalId: "bia_9", approvalKind: null });
		expect(
			outboundActorLabel({
				agent_name: "Nova",
				via_mcp_client: "cursor",
				sender_kind: "agent",
			}),
		).toBe("Nova · cursor");
		expect(
			outboundActorLabel({
				via_mcp_client: "claude-desktop",
				sender_kind: "human",
			}),
		).toBe("claude-desktop");
		expect(outboundActorLabel({ sender_kind: "human" })).toBe("MCP client");
	});

	it("highlights the matching crossing request card only for crossing_request or untyped highlights", async () => {
		const secondRequest: CrossingRequest = {
			...sampleRequest,
			id: "bcr_2",
			proposed_channel_name: "other-channel",
		};
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [sampleRequest, secondRequest],
			candidate_tenants: [
				{
					tenant_id: "tnt_a",
					tenant_name: "Acme",
					role: "owner",
					entitled: true,
					trial_eligible: false,
				},
			],
		});
		host.params = {
			approvalId: "bcr_1",
			approvalKind: "crossing_request",
		};
		await mountScreen();
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_1", "highlight")),
		).toBe(true);
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_2", "highlight")),
		).toBe(false);

		// Mismatched approvalKind ("outbound") must not highlight a crossing request card.
		host.params = { approvalId: "bcr_1", approvalKind: "outbound" };
		await act(async () => root.unmount());
		root = createRoot(dom.container as Element);
		await mountScreen();
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_1", "highlight")),
		).toBe(false);
	});

	it("renders org_admin escalated requests with Admin review context, locks Accept to escalated_tenant_id, and forwards tenantId on Decline", async () => {
		const escalatedRequest: CrossingRequest = {
			...sampleRequest,
			id: "bcr_admin_1",
			review_role: "org_admin",
			escalated_tenant_id: "tnt_acme",
			escalated_tenant_name: "Acme",
			escalated_for_recipient_label: "Alex Rivera",
			escalated_for_recipient_email: "alex@acme.example",
		};
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [escalatedRequest],
			candidate_tenants: [
				{
					tenant_id: "tnt_other",
					tenant_name: "Other Org",
					role: "owner",
					entitled: true,
					trial_eligible: false,
				},
				{
					tenant_id: "tnt_acme",
					tenant_name: "Acme",
					role: "admin",
					entitled: true,
					trial_eligible: false,
				},
			],
		});
		host.hub.acceptCrossingRequest.mockResolvedValue({
			request: { ...escalatedRequest, status: "accepted" },
			conversation: makeConversation({
				id: "bcv_escalated",
				tenant_id: "tnt_acme",
				name: "launch-sync",
			}),
		});

		await mountScreen();

		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_admin_1", "admin")),
		).toBe(true);
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_admin_1", "context")),
		).toBe(true);
		expect(host.texts).toContain("Admin review");
		expect(host.texts).toContain("For Alex Rivera · Acme");
		// Unrelated entitled org must NEVER be offered as an Accept target.
		expect(
			host.testIDs.has(
				teamBridgeCrossingRequestId("bcr_admin_1", "org-tnt_other"),
			),
		).toBe(false);
		expect(
			host.testIDs.has(
				teamBridgeCrossingRequestId("bcr_admin_1", "org-tnt_acme"),
			),
		).toBe(false);

		// Accept strictly uses escalated_tenant_id ("tnt_acme"), never "tnt_other".
		await act(async () => {
			host.presses.get(
				teamBridgeCrossingRequestId("bcr_admin_1", "accept"),
			)?.();
		});
		expect(host.hub.acceptCrossingRequest).toHaveBeenCalledWith("bcr_admin_1", {
			tenantId: "tnt_acme",
		});

		// Remount to verify Decline forwards `{ tenantId: "tnt_acme" }`.
		await act(async () => root.unmount());
		root = createRoot(dom.container as Element);
		await mountScreen();
		await act(async () => {
			host.presses.get(
				teamBridgeCrossingRequestId("bcr_admin_1", "decline"),
			)?.();
		});
		expect(host.hub.declineCrossingRequest).toHaveBeenCalledWith(
			"bcr_admin_1",
			{ tenantId: "tnt_acme" },
		);
	});

	it("fails closed with store-safe native copy when an org_admin escalated org is not entitled", async () => {
		const unentitledEscalation: CrossingRequest = {
			...sampleRequest,
			id: "bcr_admin_unentitled",
			review_role: "org_admin",
			escalated_tenant_id: "tnt_unentitled",
			escalated_tenant_name: "Starter Org",
			escalated_for_recipient_email: "member@starter.example",
		};
		host.platformOs = "ios";
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [unentitledEscalation],
			candidate_tenants: [
				{
					tenant_id: "tnt_unrelated",
					tenant_name: "Unrelated Team Org",
					role: "owner",
					entitled: true,
					trial_eligible: false,
				},
				{
					tenant_id: "tnt_unentitled",
					tenant_name: "Starter Org",
					role: "admin",
					entitled: false,
					trial_eligible: true,
				},
			],
		});

		await mountScreen();

		expect(host.texts).toContain("Admin review");
		expect(host.texts).toContain("For member@starter.example · Starter Org");
		// Never accepts into the unrelated entitled org; native stays store-safe with no external trial CTA.
		expect(
			host.testIDs.has(
				teamBridgeCrossingRequestId("bcr_admin_unentitled", "accept"),
			),
		).toBe(false);
		expect(
			host.testIDs.has(
				teamBridgeCrossingRequestId("bcr_admin_unentitled", "trial"),
			),
		).toBe(false);
		expect(host.texts).toContain("Eligible organization required to accept");

		// Decline still scopes strictly to the escalated tenant id.
		await act(async () => {
			host.presses.get(
				teamBridgeCrossingRequestId("bcr_admin_unentitled", "decline"),
			)?.();
		});
		expect(host.hub.declineCrossingRequest).toHaveBeenCalledWith(
			"bcr_admin_unentitled",
			{ tenantId: "tnt_unentitled" },
		);
	});

	it("renders waiting-for-admin status for non-admin recipients without a broken Accept CTA while keeping Decline", async () => {
		const waitingRequest: CrossingRequest = {
			...sampleRequest,
			id: "bcr_wait_1",
			review_role: "recipient",
			escalated_orgs: [
				{ tenant_id: "tnt_acme", tenant_name: "Acme", status: "pending" },
				{ tenant_id: "tnt_globex", tenant_name: "Globex", status: "pending" },
				{
					tenant_id: "tnt_declined",
					tenant_name: "Declined Org",
					status: "declined",
				},
			],
		};
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [waitingRequest],
			candidate_tenants: [],
		});

		await mountScreen();

		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_wait_1", "waiting")),
		).toBe(true);
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_wait_1", "admin")),
		).toBe(false);
		expect(host.texts).toContain("Waiting for Acme, Globex admin approval");
		expect(host.texts).toContain(
			"Organization admins have been notified to approve or decline this request.",
		);
		expect(host.texts.join(" ")).not.toContain("Declined Org");
		// No broken direct-Accept CTA and no misleading plan/trial CTA.
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_wait_1", "accept")),
		).toBe(false);
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_wait_1", "trial")),
		).toBe(false);
		expect(host.texts).not.toContain(
			"Eligible organization required to accept",
		);
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_wait_1", "decline")),
		).toBe(true);

		// Recipient Decline does not scope to a single escalated tenant_id.
		await act(async () => {
			host.presses.get(
				teamBridgeCrossingRequestId("bcr_wait_1", "decline"),
			)?.();
		});
		expect(host.hub.declineCrossingRequest).toHaveBeenCalledWith("bcr_wait_1");
	});

	it("handles dual-hat recipient escalations and pure admin-escalation helpers", async () => {
		const dualHatRequest: CrossingRequest = {
			...sampleRequest,
			id: "bcr_dual",
			review_role: "recipient",
			escalated_orgs: [
				{ tenant_id: "tnt_alpha", tenant_name: "Alpha", status: "pending" },
			],
		};
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [dualHatRequest],
			candidate_tenants: [
				{
					tenant_id: "tnt_beta",
					tenant_name: "Beta",
					role: "owner",
					entitled: true,
					trial_eligible: false,
				},
			],
		});

		await mountScreen();

		// D4: waiting status renders as an info Alert (distinct from sunken note).
		expect(
			host.alerts.find(
				(alert) =>
					alert.testID === teamBridgeCrossingRequestId("bcr_dual", "waiting"),
			),
		).toMatchObject({
			severity: "info",
			title: "Waiting for Alpha admin approval",
		});
		// D3: dual-hat card explicitly names the target org ("Beta") above Accept.
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_dual", "target")),
		).toBe(true);
		expect(host.texts).toContain("Accept into organization");
		expect(host.texts).toContain("Beta");
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_dual", "accept")),
		).toBe(true);
		await act(async () => {
			host.presses.get(teamBridgeCrossingRequestId("bcr_dual", "accept"))?.();
		});
		expect(host.hub.acceptCrossingRequest).toHaveBeenCalledWith("bcr_dual", {
			tenantId: "tnt_beta",
		});

		// Pure helper matrix: fallback to pending escalated_orgs when escalated_tenant_id is omitted.
		const entitled = [
			{
				tenant_id: "tnt_1",
				tenant_name: "Org One",
				role: "admin",
				entitled: true,
				trial_eligible: false,
			},
			{
				tenant_id: "tnt_2",
				tenant_name: "Org Two",
				role: "owner",
				entitled: true,
				trial_eligible: false,
			},
		];
		expect(
			resolveRequestTargetTenants(
				{
					review_role: "org_admin",
					escalated_orgs: [
						{ tenant_id: "tnt_2", tenant_name: "Org Two", status: "pending" },
						{ tenant_id: "tnt_1", tenant_name: "Org One", status: "declined" },
					],
				},
				entitled,
			).map((tenant) => tenant.tenant_id),
		).toEqual(["tnt_2"]);
		expect(
			resolveRequestTargetTenants({ review_role: "org_admin" }, entitled),
		).toEqual([]);
		expect(
			resolveDeclineTenantId({
				review_role: "org_admin",
				escalated_orgs: [
					{ tenant_id: "tnt_2", tenant_name: "Org Two", status: "pending" },
				],
			}),
		).toBe("tnt_2");
		// m1: resolveDeclineTenantId fails closed on an unrelated chosenOrgId.
		expect(
			resolveDeclineTenantId(
				{
					review_role: "org_admin",
					escalated_orgs: [
						{ tenant_id: "tnt_2", tenant_name: "Org Two", status: "pending" },
					],
				},
				"tnt_unrelated",
			),
		).toBe("tnt_2");
		expect(
			resolveDeclineTenantId({ review_role: "org_admin" }, "tnt_unrelated"),
		).toBeUndefined();
		expect(
			resolveDeclineTenantId({ review_role: "recipient" }),
		).toBeUndefined();
		expect(
			adminReviewContext(
				{
					review_role: "org_admin",
					escalated_tenant_id: "tnt_1",
				},
				entitled,
			),
		).toBe("For Org One");
		// M1: adminReviewContext follows chosenOrgId on multi-org rows and ignores unrelated ids.
		expect(
			adminReviewContext(
				{
					review_role: "org_admin",
					escalated_for_recipient_label: "Alex Rivera",
					escalated_orgs: [
						{
							tenant_id: "tnt_starter",
							tenant_name: "Starter Org",
							status: "pending",
						},
						{ tenant_id: "tnt_2", tenant_name: "Org Two", status: "pending" },
					],
				},
				entitled,
				"tnt_2",
			),
		).toBe("For Alex Rivera · Org Two");
		expect(
			adminReviewContext(
				{
					review_role: "org_admin",
					escalated_for_recipient_label: "Alex Rivera",
					escalated_orgs: [
						{
							tenant_id: "tnt_starter",
							tenant_name: "Starter Org",
							status: "pending",
						},
					],
				},
				entitled,
				"tnt_unrelated",
			),
		).toBe("For Alex Rivera · Starter Org");
	});

	it("keeps adminReviewContext synchronized with chosenOrgId across mixed-entitlement and multi-entitled org_admin rows (M1)", async () => {
		// Case 1: mixed entitlement (Starter Org unentitled, Acme Team entitled) -> context names Acme Team.
		const mixedRequest: CrossingRequest = {
			...sampleRequest,
			id: "bcr_mixed",
			review_role: "org_admin",
			escalated_for_recipient_label: "Alex Rivera",
			escalated_orgs: [
				{
					tenant_id: "tnt_starter",
					tenant_name: "Starter Org",
					status: "pending",
				},
				{ tenant_id: "tnt_acme", tenant_name: "Acme Team", status: "pending" },
			],
		};
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [mixedRequest],
			candidate_tenants: [
				{
					tenant_id: "tnt_starter",
					tenant_name: "Starter Org",
					role: "admin",
					entitled: false,
					trial_eligible: true,
				},
				{
					tenant_id: "tnt_acme",
					tenant_name: "Acme Team",
					role: "admin",
					entitled: true,
					trial_eligible: false,
				},
			],
		});
		await mountScreen();
		expect(host.texts).toContain("For Alex Rivera · Acme Team");
		expect(host.texts).not.toContain("For Alex Rivera · Starter Org");

		// Case 2: multiple entitled escalated orgs -> switching radio updates context line live.
		const multiEntitledRequest: CrossingRequest = {
			...sampleRequest,
			id: "bcr_multi_pick",
			review_role: "org_admin",
			escalated_for_recipient_label: "Alex Rivera",
			escalated_orgs: [
				{ tenant_id: "tnt_a", tenant_name: "Org A", status: "pending" },
				{ tenant_id: "tnt_b", tenant_name: "Org B", status: "pending" },
			],
		};
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [multiEntitledRequest],
			candidate_tenants: [
				{
					tenant_id: "tnt_a",
					tenant_name: "Org A",
					role: "admin",
					entitled: true,
					trial_eligible: false,
				},
				{
					tenant_id: "tnt_b",
					tenant_name: "Org B",
					role: "admin",
					entitled: true,
					trial_eligible: false,
				},
			],
		});
		await act(async () => root.unmount());
		root = createRoot(dom.container as Element);
		await mountScreen();
		expect(host.texts).toContain("For Alex Rivera · Org A");

		host.texts.length = 0;
		await act(async () => {
			host.presses.get(
				teamBridgeCrossingRequestId("bcr_multi_pick", "org-tnt_b"),
			)?.();
		});
		expect(host.texts).toContain("For Alex Rivera · Org B");
		expect(host.texts).not.toContain("For Alex Rivera · Org A");
	});

	it("preserves remaining pending orgs in place and reconciles silently on partial org_admin Decline (M2)", async () => {
		const multiOrgRequest: CrossingRequest = {
			...sampleRequest,
			id: "bcr_multi_decline",
			review_role: "org_admin",
			escalated_for_recipient_label: "Alex Rivera",
			escalated_orgs: [
				{ tenant_id: "tnt_a", tenant_name: "Org A", status: "pending" },
				{ tenant_id: "tnt_b", tenant_name: "Org B", status: "pending" },
			],
		};
		const candidates = [
			{
				tenant_id: "tnt_a",
				tenant_name: "Org A",
				role: "admin",
				entitled: true,
				trial_eligible: false,
			},
			{
				tenant_id: "tnt_b",
				tenant_name: "Org B",
				role: "admin",
				entitled: true,
				trial_eligible: false,
			},
		];
		const remainingAfterDecline: CrossingRequest = {
			...multiOrgRequest,
			status: "pending",
			escalated_tenant_id: "tnt_a",
			escalated_tenant_name: "Org A",
			escalated_orgs: [
				{ tenant_id: "tnt_a", tenant_name: "Org A", status: "pending" },
				{ tenant_id: "tnt_b", tenant_name: "Org B", status: "declined" },
			],
		};
		host.hub.listCrossingRequests
			.mockResolvedValueOnce({
				requests: [multiOrgRequest],
				candidate_tenants: candidates,
			})
			.mockResolvedValueOnce({
				requests: [remainingAfterDecline],
				candidate_tenants: candidates,
			});
		// Server echoes the just-declined org (`tnt_b`) in `escalated_tenant_id` while keeping `status: "pending"`.
		host.hub.declineCrossingRequest.mockResolvedValueOnce({
			...multiOrgRequest,
			status: "pending",
			escalated_tenant_id: "tnt_b",
			escalated_tenant_name: "Org B",
			escalated_orgs: [
				{ tenant_id: "tnt_a", tenant_name: "Org A", status: "pending" },
				{ tenant_id: "tnt_b", tenant_name: "Org B", status: "declined" },
			],
		});

		await mountScreen();
		// Select Org B, then Decline Org B.
		await act(async () => {
			host.presses.get(
				teamBridgeCrossingRequestId("bcr_multi_decline", "org-tnt_b"),
			)?.();
		});
		host.testIDs.clear();
		host.texts.length = 0;
		await act(async () => {
			host.presses.get(
				teamBridgeCrossingRequestId("bcr_multi_decline", "decline"),
			)?.();
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(host.hub.declineCrossingRequest).toHaveBeenCalledWith(
			"bcr_multi_decline",
			{ tenantId: "tnt_b" },
		);
		// Card stays visible with Org A still actionable and silent reload reconciled.
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_multi_decline")),
		).toBe(true);
		expect(host.texts).toContain("For Alex Rivera · Org A");
		expect(host.texts).not.toContain("For Alex Rivera · Org B");
		expect(host.hub.listCrossingRequests).toHaveBeenCalledTimes(2);

		// Unit check: reconcilePartialOrgAdminDecline drops echoed declined tenant_id and handles 3->2 orgs.
		const threeOrgs: CrossingRequest = {
			...multiOrgRequest,
			escalated_orgs: [
				{ tenant_id: "tnt_a", tenant_name: "Org A", status: "pending" },
				{ tenant_id: "tnt_b", tenant_name: "Org B", status: "pending" },
				{ tenant_id: "tnt_c", tenant_name: "Org C", status: "pending" },
			],
		};
		const reconciledTwo = reconcilePartialOrgAdminDecline(
			threeOrgs,
			{
				...threeOrgs,
				escalated_tenant_id: "tnt_b",
				escalated_orgs: [
					{ tenant_id: "tnt_a", tenant_name: "Org A", status: "pending" },
					{ tenant_id: "tnt_b", tenant_name: "Org B", status: "declined" },
					{ tenant_id: "tnt_c", tenant_name: "Org C", status: "pending" },
				],
			},
			"tnt_b",
		);
		expect(reconciledTwo?.escalated_tenant_id).toBeUndefined();
		expect(
			reconciledTwo?.escalated_orgs?.filter((o) => o.status === "pending"),
		).toHaveLength(2);

		// Already-decided conflict on multi-org org_admin triggers silent reload so other pending orgs stay visible.
		host.hub.listCrossingRequests
			.mockResolvedValueOnce({
				requests: [multiOrgRequest],
				candidate_tenants: candidates,
			})
			.mockResolvedValueOnce({
				requests: [remainingAfterDecline],
				candidate_tenants: candidates,
			});
		host.hub.declineCrossingRequest.mockRejectedValueOnce(
			new HubError({
				kind: "conflict",
				status: 409,
				code: "invalid_transition",
				rule: "not_pending",
				message: "already decided",
			}),
		);
		await act(async () => root.unmount());
		root = createRoot(dom.container as Element);
		await mountScreen();
		await act(async () => {
			host.presses.get(
				teamBridgeCrossingRequestId("bcr_multi_decline", "decline"),
			)?.();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(host.hub.listCrossingRequests).toHaveBeenCalledTimes(4);
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_multi_decline")),
		).toBe(true);
	});

	it("wires wrapping badges at scaled text, composedDir on RTL-sensitive lines, and unique testIDs on duplicate request rows (D1, D2, D5)", async () => {
		host.effectiveScale = 2;
		host.composedDir = { dir: "rtl" };
		const dupRowA: CrossingRequest = {
			...sampleRequest,
			id: "bcr_dup",
			review_role: "org_admin",
			escalated_tenant_id: "tnt_a",
			escalated_tenant_name: "Acme",
			escalated_for_recipient_label: "Alex Rivera",
		};
		const dupRowB: CrossingRequest = {
			...sampleRequest,
			id: "bcr_dup",
			review_role: "org_admin",
			escalated_tenant_id: "tnt_b",
			escalated_tenant_name: "Globex",
			escalated_for_recipient_label: "Alex Rivera",
		};
		const waitingRow: CrossingRequest = {
			...sampleRequest,
			id: "bcr_rtl_wait",
			review_role: "recipient",
			escalated_orgs: [
				{ tenant_id: "tnt_a", tenant_name: "Acme", status: "pending" },
			],
		};
		host.hub.listCrossingRequests.mockResolvedValue({
			requests: [dupRowA, dupRowB, waitingRow],
			candidate_tenants: [
				{
					tenant_id: "tnt_a",
					tenant_name: "Acme",
					role: "admin",
					entitled: true,
					trial_eligible: false,
				},
				{
					tenant_id: "tnt_b",
					tenant_name: "Globex",
					role: "admin",
					entitled: true,
					trial_eligible: false,
				},
			],
		});

		await mountScreen();

		// D1: badges on Crossing request cards pass `wrap` and `scale={effectiveScale}`.
		const requestBadges = host.badges.filter(
			(b) => b.label === "Admin review" || b.label === "External",
		);
		expect(requestBadges.length).toBeGreaterThanOrEqual(4);
		for (const badge of requestBadges) {
			expect(badge.wrap).toBe(true);
			expect(badge.scale).toBe(2);
		}

		// D2: composedDir propagates to adminContextLine and waiting Alert title/body.
		expect(
			host.textDirs.get(
				teamBridgeCrossingRequestId("bcr_dup:tnt_a", "context"),
			),
		).toBe("rtl");
		const waitingAlert = host.alerts.find(
			(a) =>
				a.testID === teamBridgeCrossingRequestId("bcr_rtl_wait", "waiting"),
		);
		expect(waitingAlert?.titleDir).toEqual({ dir: "rtl" });
		expect(waitingAlert?.bodyDir).toEqual({ dir: "rtl" });

		// D5: duplicate request.id rows get unique rowKey-scoped testIDs (no duplicates).
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_dup:tnt_a", "accept")),
		).toBe(true);
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_dup:tnt_b", "accept")),
		).toBe(true);
		for (const [id, count] of host.testIDCounts.entries()) {
			if (id.startsWith("team-bridge-crossing-request-bcr_dup")) {
				expect(count, `duplicate testID ${id}`).toBe(1);
			}
		}
	});
});
