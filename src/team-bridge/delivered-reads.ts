import { loadNotifications } from "@/notifications/native";
import { pushDataObject } from "@/notifications/payload";
import {
	type TeamBridgePush,
	teamBridgePushFromData,
} from "@/team-bridge/push-payload";

/** A binding is a negative account fence, never authorization. Old pushes
 * without one still go through normal membership and history admission. */
export async function matchesBridgeAccount(
	push: TeamBridgePush,
	accountId: string | null,
	installId?: string,
): Promise<boolean> {
	if (!push.readBinding) return true;
	if (!accountId || !push.messageId) return false;
	try {
		if (!installId) {
			const { readInstallRecord } = await import("@/notifications/install-id");
			installId = (await readInstallRecord())?.install_id;
		}
		if (!installId) return false;
		const { digestStringAsync, CryptoDigestAlgorithm } = await import(
			"expo-crypto"
		);
		const digest = await digestStringAsync(
			CryptoDigestAlgorithm.SHA256,
			`tb-read-v1\n${installId}\n${accountId}\n${push.messageId}`,
		);
		return digest.slice(0, 32) === push.readBinding;
	} catch {
		return false;
	}
}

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
			!push.readBinding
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
		if (!(await matchesBridgeAccount(push, accountId, installId))) continue;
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
