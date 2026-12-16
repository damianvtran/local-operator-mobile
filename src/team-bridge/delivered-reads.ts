import { loadNotifications } from "@/notifications/native";
import { pushDataObject } from "@/notifications/payload";
import { teamBridgePushFromData } from "@/team-bridge/push-payload";

const BINDING = /^[0-9a-f]{32}$/;

export interface DeliveredBridgeMessage {
	tenantId: string;
	conversationId: string;
	seq: number;
	threadRootId?: string;
	dismiss(): Promise<void>;
}

/**
 * Snapshot before reading cursors. APNs posts one item per message (no
 * collapse id); FCM tags include both conversation and message. Never rescan
 * and apply a stale snapshot to a newer arrival, or cancel a whole group.
 */
export async function deliveredBridgeMessages(
	accountId: string,
	tenants: ReadonlyMap<string, number>,
): Promise<DeliveredBridgeMessage[]> {
	const native = await loadNotifications();
	if (!native) return [];
	const presented = await native.getPresentedNotificationsAsync();
	const result: DeliveredBridgeMessage[] = [];
	let installId: string | undefined;
	for (const { request } of presented) {
		const data = pushDataObject(request.content.data);
		const push = teamBridgePushFromData(data);
		if (push?.approval) continue;
		if (
			!data ||
			!push?.messageId ||
			!tenants.has(push.tenantId) ||
			!push.seq ||
			!Number.isSafeInteger(push.seq) ||
			(data.thread_root_id !== undefined && !push.threadRootId) ||
			typeof data.read_binding !== "string" ||
			!BINDING.test(data.read_binding)
		)
			continue;

		// Two accounts on this phone can share the same room and message. This
		// per-message hint disambiguates them; it never authorizes a read. A
		// locked install record or an old unbound banner stays untouched.
		if (!installId) {
			const { readInstallRecord } = await import("@/notifications/install-id");
			installId = (await readInstallRecord())?.install_id;
			if (!installId) return [];
		}
		const { digestStringAsync, CryptoDigestAlgorithm } = await import(
			"expo-crypto"
		);
		const digest = await digestStringAsync(
			CryptoDigestAlgorithm.SHA256,
			`tb-read-v1\n${installId}\n${accountId}\n${push.messageId}`,
		);
		if (digest.slice(0, 32) !== data.read_binding) continue;
		result.push({
			tenantId: push.tenantId,
			conversationId: push.conversationId,
			seq: push.seq,
			...(push.threadRootId ? { threadRootId: push.threadRootId } : {}),
			dismiss: () => native.dismissNotificationAsync(request.identifier),
		});
	}
	return result;
}
