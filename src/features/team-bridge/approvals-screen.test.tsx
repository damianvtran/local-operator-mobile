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
		if (testID) host.testIDs.add(testID);
		return children ?? null;
	},
	Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		if (testID) host.testIDs.add(testID);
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
		if (testID) host.testIDs.add(testID);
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
		if (testID) host.testIDs.add(testID);
		return children ?? null;
	},
}));
vi.mock("@/ui/components/badge", () => ({
	Badge: ({ label, testID }: { label: string; testID?: string }) => {
		if (testID) host.testIDs.add(testID);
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
		children,
		testID,
		action,
	}: {
		children?: ReactNode;
		testID?: string;
		action?: { label: string; testID: string; onPress: () => void };
	}) => {
		if (testID) host.testIDs.add(testID);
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
	approvalsRouteParams,
	crossingActionErrorMessage,
	isAlreadyDecidedError,
	outboundActorLabel,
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
	host.presses.clear();
	host.inputs.clear();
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
		expect(host.texts).toContain("Shared channel requests");
		expect(host.texts).toContain("Outbound shared channel approvals");
		expect(host.texts).toContain("Inbound held messages");
		expect(host.texts).toContain("Partner Co");
		expect(host.texts).toContain("Aida · claude-code");

		// 1. Rename local channel and accept shared channel request.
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

		// Web: exposes per-request Radient Console 30-day no-card trial button.
		host.platformOs = "web";
		await act(async () => root.unmount());
		root = createRoot(dom.container as Element);
		await mountScreen();
		expect(
			host.testIDs.has(teamBridgeCrossingRequestId("bcr_1", "trial")),
		).toBe(true);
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
			"You are already in this shared channel through another organization.",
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
});
