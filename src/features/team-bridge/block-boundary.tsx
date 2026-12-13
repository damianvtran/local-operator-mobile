import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Platform, Text, View } from "react-native";
import { t } from "@/i18n";
import { isBlocked } from "@/team-bridge/blocks";
import { forgetTeamBridgeTarget } from "@/team-bridge/last-target";
import { useTeamBridge, useTeamBridgeState } from "@/team-bridge/provider";
import { replyThreadKey } from "@/team-bridge/reply-threads";
import { CONTROL } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { Screen } from "@/ui/components/screen";
import { ManageBlocks } from "./block-controls";
import { useEmbeddedBridge } from "./embedded";
import { BridgeBack } from "./gate";

/** Cold pushes and manually composed links bypass the directory. Resolve
 * membership before mounting either composer, even the one under a reply.
 * The route's label is never evidence that a conversation is safe. */
export function BlockBoundary({
	tenantId,
	conversationId,
	recipient,
	rootId,
	children,
}: {
	tenantId: string;
	conversationId: string | null;
	recipient?: string;
	rootId?: string;
	children: ReactNode;
}) {
	const { actions, hub } = useTeamBridge();
	const viewer = useTeamBridgeState((s) => s.selfAccountId);
	const embedded = useEmbeddedBridge();
	const list = useTeamBridgeState((s) =>
		s.organizations.some((org) => org.tenantId === tenantId)
			? s.blocked.get(tenantId)
			: undefined,
	);
	const org = useTeamBridgeState((s) => s.orgs[tenantId]);
	const hiddenRoot = useTeamBridgeState(
		(s) =>
			!!(
				conversationId &&
				rootId &&
				s.replyThreads[replyThreadKey({ tenantId, conversationId, rootId })]
					?.hiddenRoot
			),
	);
	const hiddenDm = !!conversationId && org?.hiddenDms?.has(conversationId);
	const hidden =
		hiddenDm || hiddenRoot || (!!recipient && isBlocked(list, recipient));
	const lookup =
		!!list?.length &&
		!!conversationId &&
		!hidden &&
		!org?.conversations.some((row) => row.id === conversationId);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (!embedded && hiddenDm && conversationId)
			forgetTeamBridgeTarget(viewer, tenantId, conversationId);
		if (!lookup || !conversationId || failed) return;
		let current = true;
		void hub.getConversation(tenantId, conversationId).then(
			(answer) => {
				if (!current) return;
				if (answer.tenant_id !== tenantId || answer.id !== conversationId)
					setFailed(true);
				else actions.adopt(answer);
			},
			() => {
				if (current) setFailed(true);
			},
		);
		return () => {
			current = false;
		};
	}, [
		actions,
		hub,
		viewer,
		tenantId,
		conversationId,
		hiddenDm,
		embedded,
		lookup,
		failed,
	]);
	if (Platform.OS !== "android" || (list && !hidden && !lookup))
		return children;
	return (
		<Screen
			title={t("mobile.team_bridge.title")}
			headerLeading={<BridgeBack />}
		>
			<View className="gap-3 px-4 py-6">
				{hidden ? (
					<>
						<Text className="text-body text-ink">
							{t("mobile.safety.block.scope")}
						</Text>
						<ManageBlocks tenantId={tenantId} />
					</>
				) : failed || !list ? (
					<>
						<Text accessibilityRole="alert" className="text-body text-ink">
							{t("mobile.team_bridge.thread.metadata_error")}
						</Text>
						{list && (
							<Button
								testID={CONTROL.blockLookupRetry}
								label={t("mobile.team_bridge.retry")}
								onPress={() => setFailed(false)}
							/>
						)}
					</>
				) : (
					<ActivityIndicator />
				)}
			</View>
		</Screen>
	);
}
