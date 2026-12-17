import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("expo-constants", () => ({
	default: { expoConfig: { version: "0.0.0" } },
}));
vi.mock("@/notifications/install-id", () => ({
	ensureInstallRecord: async () => ({ v: 1, install_id: "inst-1" }),
}));

const native = vi.hoisted(() => ({
	getLastNotificationResponseAsync: vi.fn(),
	addNotificationResponseReceivedListener: vi.fn(),
}));
vi.mock("@/notifications/native", () => ({
	loadNotifications: async () => native,
}));

import {
	foregroundBehaviour,
	quietWhileWatching,
	subscribeTeamBridgeTaps,
} from "@/team-bridge/push";
import {
	TEAM_BRIDGE_APPROVAL_PUSH_TYPE,
	TEAM_BRIDGE_PUSH_TYPE,
	teamBridgeApprovalsPath,
	teamBridgePushFromData,
	teamBridgePushFromResponse,
	teamBridgeThreadPath,
} from "@/team-bridge/push-payload";

/** The exact `data` object the hub's composer sends (agent-server push slice). */
const wire = {
	v: 1,
	type: TEAM_BRIDGE_PUSH_TYPE,
	tenant_id: "ten_0123456789abcdef",
	conversation_id: "bcv_dm_ada",
	message_id: "bcm_7",
	seq: 7,
};

describe("team bridge push payload", () => {
	it("observes a warm tap while the cold read is pending and never overwrites it with the stale response", async () => {
		const response = (seq: number) => ({
			notification: {
				request: {
					identifier: `id-${seq}`,
					content: { data: { ...wire, seq, message_id: `bcm_${seq}` } },
				},
			},
		});
		const onTap = vi.fn();
		const remove = vi.fn();
		native.addNotificationResponseReceivedListener.mockReturnValue({ remove });
		native.getLastNotificationResponseAsync.mockImplementation(async () => {
			native.addNotificationResponseReceivedListener.mock.calls.at(-1)?.[0](
				response(9),
			);
			return response(7);
		});
		const stop = await subscribeTeamBridgeTaps(onTap);
		expect(onTap.mock.calls.map(([tap]) => tap.seq)).toEqual([9]);
		stop();
		expect(remove).toHaveBeenCalledOnce();
	});

	it("consumes a cold response once across a duplicate listener event and remount; a distinct tap still routes", async () => {
		const response = (identifier: string) => ({
			notification: { request: { identifier, content: { data: wire } } },
		});
		const onTap = vi.fn();
		native.addNotificationResponseReceivedListener.mockReturnValue({
			remove: vi.fn(),
		});
		native.getLastNotificationResponseAsync.mockResolvedValue(response("one"));
		const stop = await subscribeTeamBridgeTaps(onTap);
		native.addNotificationResponseReceivedListener.mock.calls.at(-1)?.[0](
			response("one"),
		);
		stop();
		const teardown = await subscribeTeamBridgeTaps(onTap);
		expect(onTap).toHaveBeenCalledOnce();
		native.addNotificationResponseReceivedListener.mock.calls.at(-1)?.[0](
			response("two"),
		);
		expect(onTap).toHaveBeenCalledTimes(2);
		teardown();
	});

	it("accepts unmapped Expo/APNs/FCM data envelopes but never banner text or typed relay/invalid payloads", () => {
		const body = JSON.stringify(wire);
		for (const request of [
			{ content: { dataString: body } },
			{ content: { data: { body } } },
			{ content: {}, trigger: { payload: { body: wire } } },
			{ content: {}, trigger: { remoteMessage: { data: { body } } } },
		])
			expect(
				teamBridgePushFromResponse({ notification: { request } })?.messageId,
			).toBe("bcm_7");
		for (const content of [
			{ body },
			{ data: { type: "completion", body } },
			{ data: { ...wire, v: 2, body } },
			{ data: { ...wire, read_binding: "bad" } },
		])
			expect(teamBridgePushFromResponse({ request: { content } })).toBeNull();
	});

	it("parses the hub's data object into a destination", () => {
		expect(teamBridgePushFromData(wire)).toEqual({
			tenantId: wire.tenant_id,
			conversationId: wire.conversation_id,
			messageId: "bcm_7",
			seq: 7,
		});
	});

	it("parses the Android form: expo re-parses the FCM `body` JSON string, or hands the string through", () => {
		expect(teamBridgePushFromData(JSON.stringify(wire))?.conversationId).toBe(
			"bcv_dm_ada",
		);
		expect(teamBridgePushFromData({ ...wire, v: "1", seq: "7" })?.seq).toBe(7);
	});

	it("reads it out of a full expo response, the cold-start shape", () => {
		const response = { notification: { request: { content: { data: wire } } } };
		expect(teamBridgePushFromResponse(response)?.tenantId).toBe(wire.tenant_id);
	});

	it("refuses every other push type and every malformed shape", () => {
		expect(teamBridgePushFromData({ ...wire, type: "completion" })).toBeNull();
		expect(teamBridgePushFromData({ ...wire, v: 2 })).toBeNull();
		expect(teamBridgePushFromData({ ...wire, conversation_id: "" })).toBeNull();
		expect(
			teamBridgePushFromData({ ...wire, conversation_id: ".." }),
		).toBeNull();
		expect(
			teamBridgePushFromData({ ...wire, tenant_id: "../../etc" }),
		).toBeNull();
		expect(teamBridgePushFromData("not json")).toBeNull();
		expect(teamBridgePushFromData(null)).toBeNull();
		expect(teamBridgePushFromData([wire])).toBeNull();
		expect(
			teamBridgePushFromResponse({ notification: { request: {} } }),
		).toBeNull();
	});

	it("an odd seq is dropped, not fatal: the tap still opens the thread", () => {
		expect(teamBridgePushFromData({ ...wire, seq: -1 })).toMatchObject({
			seq: null,
			conversationId: "bcv_dm_ada",
		});
	});

	it("routes a tap to the thread, encoding the ids", () => {
		expect(
			teamBridgeThreadPath({ tenantId: "t 1", conversationId: "c/2" }),
		).toBe("/team-bridge/t%201/c%2F2");
	});

	it("parses team_bridge_approval_required (iOS + Android) and routes directly to /team-bridge/approvals", () => {
		const approvalWire = {
			v: 1,
			type: TEAM_BRIDGE_APPROVAL_PUSH_TYPE,
			tenant_id: "ten_0123456789abcdef",
			conversation_id: "bcv_shared_1",
			message_id: "",
			seq: 0,
			approval_kind: "outbound",
			approval_id: "boa_abc123",
		};
		const parsed = teamBridgePushFromData(approvalWire);
		expect(parsed).toEqual({
			tenantId: approvalWire.tenant_id,
			conversationId: approvalWire.conversation_id,
			messageId: null,
			seq: 0,
			approval: { id: "boa_abc123", kind: "outbound" },
		});
		if (!parsed) throw new Error("expected parsed approval push");
		expect(teamBridgeThreadPath(parsed)).toBe(
			"/team-bridge/approvals?approvalId=boa_abc123&approvalKind=outbound",
		);
		// Android FCM JSON string form for inbound held message.
		const inboundParsed = teamBridgePushFromData(
			JSON.stringify({
				...approvalWire,
				v: "1",
				approval_kind: "inbound",
				approval_id: "bia_xyz",
			}),
		);
		if (!inboundParsed) throw new Error("expected parsed inbound push");
		expect(teamBridgeThreadPath(inboundParsed)).toBe(
			"/team-bridge/approvals?approvalId=bia_xyz&approvalKind=inbound",
		);
		// Admin escalation push (`approval_kind: "crossing_request"`) with `bcr_*` id.
		const crossingReqParsed = teamBridgePushFromData({
			v: 1,
			type: TEAM_BRIDGE_APPROVAL_PUSH_TYPE,
			tenant_id: "tnt_escalated",
			conversation_id: "bcr_esc_42",
			message_id: "",
			seq: 0,
			approval_kind: "crossing_request",
			approval_id: "bcr_esc_42",
		});
		expect(crossingReqParsed).toEqual({
			tenantId: "tnt_escalated",
			conversationId: "bcr_esc_42",
			messageId: null,
			seq: 0,
			approval: { id: "bcr_esc_42", kind: "crossing_request" },
		});
		if (!crossingReqParsed)
			throw new Error("expected parsed crossing_request push");
		expect(teamBridgeThreadPath(crossingReqParsed)).toBe(
			"/team-bridge/approvals?approvalId=bcr_esc_42&approvalKind=crossing_request",
		);
		// Android FCM JSON string form for crossing_request with existing channel conversation_id.
		const crossingReqAndroid = teamBridgePushFromData(
			JSON.stringify({
				v: "1",
				type: TEAM_BRIDGE_APPROVAL_PUSH_TYPE,
				tenant_id: "tnt_escalated",
				conversation_id: "bcv_existing_9",
				message_id: "",
				seq: "0",
				approval_kind: "crossing_request",
				approval_id: "bcr_esc_99",
			}),
		);
		if (!crossingReqAndroid)
			throw new Error("expected parsed Android crossing_request push");
		expect(teamBridgeThreadPath(crossingReqAndroid)).toBe(
			"/team-bridge/approvals?approvalId=bcr_esc_99&approvalKind=crossing_request",
		);
		// Unknown approval_kind degrades to omitting the kind query parameter.
		const futureKind = teamBridgePushFromData({
			...approvalWire,
			approval_kind: "future_kind",
		});
		if (!futureKind) throw new Error("expected parsed futureKind push");
		expect(teamBridgeThreadPath(futureKind)).toBe(
			"/team-bridge/approvals?approvalId=boa_abc123",
		);
		expect(teamBridgeApprovalsPath()).toBe("/team-bridge/approvals");
		// Missing or malformed approval_id fails closed.
		expect(
			teamBridgePushFromData({ ...approvalWire, approval_id: "" }),
		).toBeNull();
		expect(
			teamBridgePushFromData({ ...approvalWire, approval_id: ".." }),
		).toBeNull();
	});
});

describe("foreground presentation", () => {
	const push = teamBridgePushFromData(wire);
	const here = {
		tenantId: wire.tenant_id,
		conversationId: wire.conversation_id,
	};

	it("stays quiet only for the thread on screen", () => {
		expect(quietWhileWatching(push, here)).toBe(true);
		expect(quietWhileWatching(push, { ...here, conversationId: "other" })).toBe(
			false,
		);
		expect(quietWhileWatching(push, null)).toBe(false);
	});

	it("shows a teammate's message on another thread, never sets the icon badge", () => {
		expect(foregroundBehaviour(push, null)).toEqual({
			shouldShowBanner: true,
			shouldShowList: true,
			shouldPlaySound: true,
			shouldSetBadge: false,
		});
		expect(foregroundBehaviour(push, here).shouldShowBanner).toBe(false);
	});

	it("keeps expo's no-handler default (nothing shown) for every push that is not Team Bridge", () => {
		expect(foregroundBehaviour(null, null)).toEqual({
			shouldShowBanner: false,
			shouldShowList: false,
			shouldPlaySound: false,
			shouldSetBadge: false,
		});
	});

	it("never silences an approval push while watching that conversation's chat transcript", () => {
		const approvalPush = teamBridgePushFromData({
			v: 1,
			type: TEAM_BRIDGE_APPROVAL_PUSH_TYPE,
			tenant_id: wire.tenant_id,
			conversation_id: wire.conversation_id,
			message_id: "",
			seq: 0,
			approval_kind: "outbound",
			approval_id: "boa_live_1",
		});
		expect(quietWhileWatching(approvalPush, here)).toBe(false);
		expect(foregroundBehaviour(approvalPush, here).shouldShowBanner).toBe(true);

		const crossingReqPush = teamBridgePushFromData({
			v: 1,
			type: TEAM_BRIDGE_APPROVAL_PUSH_TYPE,
			tenant_id: wire.tenant_id,
			conversation_id: wire.conversation_id,
			message_id: "",
			seq: 0,
			approval_kind: "crossing_request",
			approval_id: "bcr_live_1",
		});
		expect(quietWhileWatching(crossingReqPush, here)).toBe(false);
		expect(foregroundBehaviour(crossingReqPush, here).shouldShowBanner).toBe(
			true,
		);
	});
});
