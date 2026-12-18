import { useNavigationContainerRef, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useConnection } from "@/features/auth/connection-provider";
import type { StackRouteLike } from "@/features/sessions/top-level-navigation";
import { useWorkspaceDrawer } from "@/features/sessions/workspace-drawer-context";
import { matchesBridgeAccount } from "@/team-bridge/delivered-reads";
import { useTeamBridge, useTeamBridgeState } from "@/team-bridge/provider";
import { subscribeTeamBridgeTaps } from "@/team-bridge/push";
import {
	type TeamBridgePush,
	teamBridgeThreadPath,
} from "@/team-bridge/push-payload";
import type { TeamBridgeStore } from "@/team-bridge/store";

/** Above the stack, inside the drawer. Subscribe once, even before OAuth
 * restore, but do not navigate underneath a launch redirect, the drawer, or
 * an unmounted navigator. Only the last explicit tap is a destination. */
export function TeamBridgeTapRouting() {
	const navigation = useNavigationContainerRef();
	const router = useRouter();
	const drawer = useWorkspaceDrawer();
	const { coldStartSettled, radientAccountId } = useConnection();
	const bridge = useTeamBridge();
	const gate = useTeamBridgeState((s) => s.gate);
	const [ready, setReady] = useState(() => navigation.isReady());
	const [active, setActive] = useState(AppState.currentState === "active");
	const [pending, setPending] = useState<{
		push: TeamBridgePush;
		owner: TeamBridgeStore | null;
		verified?: boolean;
	} | null>(null);
	const serial = useRef(0);
	// A restore may replace the initial anonymous store. Bind a cold response
	// to the FIRST settled scope, never the account that happened to be live
	// when an asynchronous getLastNotificationResponse finally returned.
	const owner = useRef<TeamBridgeStore | null>(null);
	const first = useRef<TeamBridgeStore | null>(null);
	owner.current =
		coldStartSettled || radientAccountId || gate === "open" ? bridge : null;
	first.current ??= owner.current;
	useEffect(() => {
		const off = navigation.addListener("ready", () => setReady(true));
		setReady(navigation.isReady());
		const subscription = AppState.addEventListener("change", (state) =>
			setActive(state === "active"),
		);
		setActive(AppState.currentState === "active");
		return () => {
			off();
			subscription.remove();
		};
	}, [navigation]);
	useEffect(() => {
		let disposed = false;
		let teardown: (() => void) | undefined;
		void subscribeTeamBridgeTaps(
			(push, cold) => {
				setPending({ push, owner: cold ? first.current : owner.current });
			},
			() => !disposed,
			() => setPending(null),
		).then((stop) => {
			if (disposed) stop();
			else teardown = stop;
		});
		return () => {
			disposed = true;
			teardown?.();
		};
	}, []);
	useEffect(() => {
		if (!pending || !owner.current) return;
		const { push } = pending;
		if ((pending.owner ?? first.current) !== bridge || !bridge.isActive()) {
			setPending(null);
			return;
		}
		if (
			!ready ||
			!active ||
			!navigation.isReady() ||
			(!coldStartSettled && !!radientAccountId) ||
			gate === "checking" ||
			gate === "unavailable"
		)
			return;
		const state = bridge.store.getState();
		if (push.readBinding && !pending.verified) {
			// Navigation is still pending while secure storage resolves. A
			// different tap or account wins even when that lookup finishes late.
			void matchesBridgeAccount(push, state.selfAccountId).then((ok) => {
				setPending((latest) =>
					latest !== pending
						? latest
						: ok
							? { ...pending, verified: true }
							: null,
				);
			});
			return;
		}
		setPending(null);
		if (
			!state.selfAccountId ||
			(radientAccountId && state.selfAccountId !== radientAccountId)
		)
			return;
		if (push.approval) {
			// Crossing approvals can be available even on a personal plan.
			if (
				gate !== "open" &&
				!(gate === "plan_required" && state.crossingEnabled)
			)
				return;
			void bridge.actions.handleCrossingEvent("crossing_approval_changed");
		} else {
			if (
				gate !== "open" ||
				!state.organizations.some((org) => org.tenantId === push.tenantId)
			)
				return;
			if (state.selectedTenantId !== push.tenantId)
				bridge.actions.selectOrganization(push.tenantId);
			bridge.actions.messageArrived(push, true);
			void bridge.actions.refreshUnread(undefined, true);
		}
		if (drawer.visible) drawer.close();
		const current = navigation.getCurrentRoute() as StackRouteLike | undefined;
		const params = current?.params;
		const channel = "team-bridge/[tenantId]/[conversationId]";
		const reply = `${channel}/thread/[rootId]`;
		if (
			!push.approval &&
			current?.name === (push.threadRootId ? reply : channel) &&
			params?.tenantId === push.tenantId &&
			params.conversationId === push.conversationId &&
			params.rootId === push.threadRootId
		) {
			// Keep the native route key and live composer. Clear omitted params
			// from an earlier anchor and retire any remembered-open fallback.
			router.setParams({
				messageId: push.messageId ?? "",
				seq: push.seq?.toString() ?? "",
				restored: "0",
				tap: String(++serial.current),
			});
			return;
		}
		const path = teamBridgeThreadPath(push);
		// Only replace another top-level Bridge page (A7). A nested reply
		// owns an unsent draft and retry key until the reader leaves it.
		if (
			!push.approval &&
			!push.threadRootId &&
			(current?.name === "team-bridge" || current?.name === channel)
		)
			router.replace(path as never);
		else router.push(path as never);
	}, [
		pending,
		ready,
		active,
		gate,
		coldStartSettled,
		bridge,
		radientAccountId,
		drawer,
		navigation,
		router,
	]);
	return null;
}
