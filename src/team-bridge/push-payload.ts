/**
 * The Team Bridge push payload, parsed into the one destination a tap opens.
 *
 * WHY A SECOND PAYLOAD TYPE, AND NOT THE RELAY ONE. ADR 0006 §3.2's payload is
 * versioned (`v`) and typed (`type`), and a new `type` is its additive path. The
 * relay's `completion` push names an opaque per-computer conversation handle that
 * only a live relay can resolve, so its tap waits for a computer. A Team Bridge
 * message lives on the Radient HUB: its tap needs no computer at all. It opens
 * `/team-bridge/<tenant>/<conversation>` directly, laptop closed or not.
 *
 * THE WIRE (agent-server push slice). The data object is `{v: 1, type:
 * "team_bridge_message", tenant_id, conversation_id, message_id, seq}`. It carries
 * ids only: the banner's sender/subtitle/preview are the OS alert, and nothing in
 * `data` names a person or carries a body. expo-notifications hands the app
 * `request.content.data` from the APNs top-level `body` object on iOS and from
 * the FCM `body` JSON string on Android (`dataString`, re-parsed by expo's JS
 * layer). Both arrive here as the same object.
 *
 * PURE, so every OS shape is a Node test: a missing `data`, a string where an
 * object belongs, an unknown version, an empty id. Each lands on `null`, never a
 * half-built route. An unknown future `v` is refused rather than guessed at.
 */

import { replyThreadPath } from "@/team-bridge/reply-threads";

export const TEAM_BRIDGE_PUSH_TYPE = "team_bridge_message";
export const TEAM_BRIDGE_APPROVAL_PUSH_TYPE = "team_bridge_approval_required";

export type TeamBridgeApprovalKind =
	| "outbound"
	| "inbound"
	| "crossing_request";

export interface TeamBridgeApprovalPushMeta {
	id: string;
	kind?: TeamBridgeApprovalKind;
}

export interface TeamBridgePush {
	tenantId: string;
	conversationId: string;
	messageId: string | null;
	seq: number | null;
	/** Hub hint for matching a delivered message to this installation/account. */
	readBinding?: string;
	/**
	 * Present only when the message is a REPLY: the root of its thread. The
	 * hub's push data gains `thread_root_id` in a companion agent-server
	 * change; until a hub sends it, a reply push opens the conversation as
	 * before. Absent (or not a valid id) leaves the key off entirely.
	 */
	threadRootId?: string;
	/**
	 * Present only on `team_bridge_approval_required` pushes (Team Bridge
	 * Crossing). Routes taps directly to `/team-bridge/approvals` with an
	 * optional approval highlight instead of a chat thread.
	 */
	approval?: TeamBridgeApprovalPushMeta;
}

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const DOTS = /^\.+$/;
const BINDING = /^[0-9a-f]{32}$/;

const idOf = (value: unknown): string | null =>
	typeof value === "string" && ID.test(value) && !DOTS.test(value)
		? value
		: null;

/** The payload object, from either shape expo can hand over. */
function dataObject(data: unknown): Record<string, unknown> | null {
	if (typeof data === "string") {
		try {
			return dataObject(JSON.parse(data));
		} catch {
			return null;
		}
	}
	if (data === null || typeof data !== "object" || Array.isArray(data))
		return null;
	return data as Record<string, unknown>;
}

const approvalKindOf = (value: unknown): TeamBridgeApprovalKind | null =>
	value === "outbound" || value === "inbound" || value === "crossing_request"
		? value
		: null;

export function teamBridgePushFromData(data: unknown): TeamBridgePush | null {
	const record = dataObject(data);
	if (record === null) return null;
	const isMessage = record.type === TEAM_BRIDGE_PUSH_TYPE;
	const isApproval = record.type === TEAM_BRIDGE_APPROVAL_PUSH_TYPE;
	if (!isMessage && !isApproval) return null;
	const version = typeof record.v === "string" ? Number(record.v) : record.v;
	if (version !== 1) return null;
	const tenantId = idOf(record.tenant_id);
	const conversationId = idOf(record.conversation_id);
	if (tenantId === null || conversationId === null) return null;
	const seqRaw =
		typeof record.seq === "string" ? Number(record.seq) : record.seq;
	const seq =
		typeof seqRaw === "number" && Number.isSafeInteger(seqRaw) && seqRaw >= 0
			? seqRaw
			: null;
	if (isApproval) {
		const approvalId = idOf(record.approval_id);
		if (approvalId === null) return null;
		const kind = approvalKindOf(record.approval_kind);
		return {
			tenantId,
			conversationId,
			messageId: idOf(record.message_id),
			seq,
			approval: {
				id: approvalId,
				...(kind === null ? {} : { kind }),
			},
		};
	}
	const threadRootId = idOf(record.thread_root_id);
	if (
		record.read_binding !== undefined &&
		(typeof record.read_binding !== "string" ||
			!BINDING.test(record.read_binding))
	)
		return null;
	return {
		...(record.read_binding === undefined
			? {}
			: { readBinding: record.read_binding }),
		...(threadRootId === null ? {} : { threadRootId }),
		tenantId,
		conversationId,
		messageId: idOf(record.message_id),
		seq,
	};
}

export const isTeamBridgeApprovalPush = (
	push: TeamBridgePush | null | undefined,
): boolean => Boolean(push?.approval);

/** The same read from a full expo-notifications response (or a received notification). */
export function teamBridgePushFromResponse(
	response: unknown,
): TeamBridgePush | null {
	const notification =
		response !== null && typeof response === "object"
			? ((response as Record<string, unknown>).notification ?? response)
			: null;
	if (notification === null || typeof notification !== "object") return null;
	const request = dataObject((notification as Record<string, unknown>).request);
	const content = dataObject(request?.content);
	if (!content) return null;
	// Expo normally maps Android's dataString and APNs userInfo.body to
	// content.data. A direct FCM envelope or an unmapped cold response may
	// still carry the JSON under body. Never parse the human banner text,
	// or fall through a typed (including unsupported/relay) payload.
	const data = dataObject(content.data ?? content.dataString);
	if (data && ("type" in data || "v" in data))
		return teamBridgePushFromData(data);
	if (data && "body" in data) return teamBridgePushFromData(data.body);
	const trigger = dataObject(request?.trigger);
	const remote = dataObject(trigger?.remoteMessage);
	return teamBridgePushFromData(
		dataObject(trigger?.payload)?.body ?? dataObject(remote?.data)?.body,
	);
}

/** Route to the nested Team Bridge Crossing Approvals screen. */
export const teamBridgeApprovalsPath = (
	options: {
		approvalId?: string | null;
		approvalKind?: TeamBridgeApprovalKind | null;
	} = {},
): string => {
	const approvalId = idOf(options.approvalId);
	const approvalKind = approvalKindOf(options.approvalKind);
	const query = [
		approvalId ? `approvalId=${encodeURIComponent(approvalId)}` : null,
		approvalKind ? `approvalKind=${encodeURIComponent(approvalKind)}` : null,
	].filter(Boolean);
	return query.length
		? `/team-bridge/approvals?${query.join("&")}`
		: "/team-bridge/approvals";
};

/**
 * The route a tap opens. Approval pushes open `/team-bridge/approvals` with an
 * optional `approvalId` / `approvalKind` highlight. Message pushes ride along
 * as the thread route's `messageId`/`seq` anchor (the same params a deep link
 * uses, `thread-anchor.ts`), so the tap lands ON that message rather than at
 * the newest edge. Both are already validated ids/integers; absent ones are
 * left off so an anchor-less tap keeps #208's open-at-newest.
 */
export const teamBridgeThreadPath = (push: {
	tenantId: string;
	conversationId: string;
	messageId?: string | null;
	seq?: number | null;
	threadRootId?: string;
	approval?: TeamBridgeApprovalPushMeta;
}): string => {
	if (push.approval) {
		return teamBridgeApprovalsPath({
			approvalId: push.approval.id,
			approvalKind: push.approval.kind,
		});
	}
	// Replies live only in their thread, which can be many pages long.
	const base = push.threadRootId
		? replyThreadPath({
				tenantId: push.tenantId,
				conversationId: push.conversationId,
				rootId: push.threadRootId,
			})
		: `/team-bridge/${encodeURIComponent(push.tenantId)}/${encodeURIComponent(push.conversationId)}`;
	const query = [
		push.messageId ? `messageId=${encodeURIComponent(push.messageId)}` : null,
		typeof push.seq === "number" ? `seq=${push.seq}` : null,
	].filter(Boolean);
	return query.length ? `${base}?${query.join("&")}` : base;
};
