/**
 * Lifecycle & billing remedy banner for an open Radient Cloud conversation.
 *
 * Mounted on `session/[id].tsx` only when the conversation is a cloud session.
 * - Hydrates `cloudSessionListStore` on cold deep-link mount (`getSession`) so
 *   sidebar and banner agree even before the list SSE/local list has the row.
 * - `capacity_unavailable` (`spot_unavailable`): `refusal.capacity_unavailable`
 *   + `Try again` (`remedy.try_again`) → `POST /wake` (never raw server prose).
 * - `billing_exhausted_running` / mid-run exhaustion: `refusal.billing_exhausted_running`
 *   + `Add credits` (`remedy.add_credits`) opening Radient billing URL.
 * - `hibernated` (`SLEEPING`): quiet state line with wake-on-send handled by
 *   `/steer` (no raw refusal banner).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Linking, Text, View } from "react-native";
import {
	CloudError,
	createCloudClient,
	isCloudError,
} from "@/connection/cloud-client";
import { normalizeCloudStatus } from "@/connection/cloud-endpoints";
import { useConnection } from "@/features/auth/connection-provider";
import { t } from "@/i18n";
import { Button } from "@/ui/components/button";
import { cloudRefusalCopy } from "./cloud-refusal";
import { cloudSessionListStore } from "./cloud-session-list";

export function CloudSessionBanner({
	sessionId,
	visible,
}: {
	sessionId: string;
	visible: boolean;
}) {
	const { radientAccessToken, radientAccountId, radientSignedIn } =
		useConnection();
	const accessFnRef = useRef(radientAccessToken);
	accessFnRef.current = radientAccessToken;
	const client = useMemo(
		() =>
			createCloudClient({ accessToken: (opts) => accessFnRef.current(opts) }),
		[],
	);
	const accountId = radientAccountId ?? "radient-account";

	const cloudRow = cloudSessionListStore((s) =>
		s.accountId === accountId || s.accountId === null
			? s.sessions.find((r) => r.session_id === sessionId)
			: undefined,
	);

	const [busyAction, setBusyAction] = useState(false);
	const [refusalMessage, setRefusalMessage] = useState<string | null>(null);
	const [showCreditsCta, setShowCreditsCta] = useState(false);
	const [showTryAgainCta, setShowTryAgainCta] = useState(false);

	const applyStatusError = useCallback((cause: unknown) => {
		const c = cloudRefusalCopy(cause);
		setRefusalMessage(c.silent ? null : c.message);
		setShowCreditsCta(
			c.remedy === "add_credits" || c.remedy === "open_billing",
		);
		setShowTryAgainCta(c.remedy === "try_again");
	}, []);

	useEffect(() => {
		if (!visible || !radientSignedIn) return;
		let cancelled = false;
		cloudSessionListStore.getState().setAccount(accountId);
		void client
			.getSession(sessionId)
			.then((summary) => {
				if (cancelled) return;
				cloudSessionListStore.getState().upsertRow(accountId, summary);
			})
			.catch((cause: unknown) => {
				if (cancelled) return;
				if (isCloudError(cause) && cause.kind === "not_found") return;
				applyStatusError(cause);
			});
		return () => {
			cancelled = true;
		};
	}, [
		visible,
		radientSignedIn,
		sessionId,
		accountId,
		client,
		applyStatusError,
	]);

	const status = normalizeCloudStatus(cloudRow?.status ?? "");
	const reason = cloudRow?.reason_code ?? "";
	const exhausted =
		reason === "billing_exhausted_running" ||
		(cloudRow !== undefined &&
			"billing_exhausted" in cloudRow &&
			(cloudRow as Record<string, unknown>).billing_exhausted === true);

	const wake = async () => {
		if (busyAction) return;
		setBusyAction(true);
		setRefusalMessage(null);
		try {
			await client.wake(sessionId);
			await cloudSessionListStore.getState().refresh(client, accountId);
		} catch (cause) {
			applyStatusError(cause);
		} finally {
			setBusyAction(false);
		}
	};

	const openCredits = () => {
		void Linking.openURL(
			cloudRefusalCopy(
				new CloudError({ kind: "insufficient_credits", status: 402 }),
			).remedyUrl ?? "https://console.radienthq.com/dashboard/billing",
		);
	};

	if (!visible) return null;

	let body: string | null = refusalMessage;
	let primaryKind: "wake" | "credits" | null = showCreditsCta
		? "credits"
		: showTryAgainCta
			? "wake"
			: null;

	if (body === null) {
		if (status === "capacity_unavailable") {
			body = t("mobile.cloud_session.refusal.capacity_unavailable");
			primaryKind = "wake";
		} else if (exhausted) {
			body = t("mobile.cloud_session.refusal.billing_exhausted_running");
			primaryKind = "credits";
		}
	}

	if (body === null) return null;

	return (
		<View
			className="mx-4 mt-2 gap-2 rounded-md border border-border-control bg-surface px-3 py-2"
			testID="cloud-session-banner"
		>
			<Text className="text-body-sm text-ink">{body}</Text>
			<View className="flex-row flex-wrap gap-2">
				{primaryKind === "wake" ? (
					<Button
						size="sm"
						variant="outline"
						disabled={busyAction}
						label={t("mobile.cloud_session.remedy.try_again")}
						onPress={() => {
							void wake();
						}}
						testID="cloud-session-wake-retry"
					/>
				) : null}
				{primaryKind === "credits" ? (
					<Button
						size="sm"
						variant="primary"
						label={t("mobile.cloud_session.remedy.add_credits")}
						onPress={openCredits}
						testID="cloud-session-add-credits"
					/>
				) : null}
			</View>
		</View>
	);
}
