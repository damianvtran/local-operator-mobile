import { useRouter } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Platform, Text, View } from "react-native";
import { t } from "@/i18n";
import { forgetTeamBridgeTarget } from "@/team-bridge/last-target";
import { useTeamBridge, useTeamBridgeState } from "@/team-bridge/provider";
import { replyThreadKey } from "@/team-bridge/reply-threads";
import { CONTROL } from "@/ui/a11y";
import { BackButton } from "@/ui/components/back-button";
import { Button } from "@/ui/components/button";
import { Screen } from "@/ui/components/screen";
import { ManageBlocks } from "./block-controls";
import { useEmbeddedBridge } from "./embedded";
import { BridgeBack } from "./gate";
import { TEAM_BRIDGE_DIRECTORY } from "./last-target-hooks";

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
	const router = useRouter();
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
	const hiddenDm = conversationId
		? org?.hiddenDms?.get(conversationId)
		: undefined;
	// A recipient parameter identifies only a NEW draft. On an existing
	// conversation, never trust a link to name the person who was blocked.
	const person = conversationId
		? hiddenDm
		: list?.find((item) => item.accountId === recipient);
	const hidden = !!person || hiddenRoot;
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
	// History can lead back to the hidden DM. Only the blocked state
	// replaces it with the directory; lookup and error keep normal Back.
	const showBlocked = hidden && !!list;
	return (
		<Screen
			title={t("mobile.team_bridge.title")}
			headerLeading={
				showBlocked ? (
					<BackButton
						testID={CONTROL.blockBack}
						accessibilityLabel={t("mobile.safety.block.back")}
						onPress={
							embedded?.directory ??
							(() => router.replace(TEAM_BRIDGE_DIRECTORY))
						}
					/>
				) : (
					<BridgeBack fallback={TEAM_BRIDGE_DIRECTORY} />
				)
			}
		>
			<View className="gap-3 px-4 py-6">
				{showBlocked ? (
					<>
						<Text accessibilityRole="header" className="text-heading text-ink">
							{t("mobile.safety.block.hidden")}
						</Text>
						<Text className="text-body text-ink">
							{person?.label
								? t("mobile.safety.block.reason", { person: person.label })
								: t("mobile.safety.block.reason_unknown")}
						</Text>
						<ManageBlocks tenantId={tenantId} primary />
						<Text className="text-body text-ink">
							{t("mobile.safety.block.scope")}
						</Text>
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
