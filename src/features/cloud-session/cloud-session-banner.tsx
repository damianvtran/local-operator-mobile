/**
 * Lifecycle & billing remedy banner for an open Radient Cloud conversation.
 *
 * Mounted on `session/[id].tsx` above the composer for cloud routes.
 * - `provisioning`: polite status card `starting.title` + `starting.body` +
 *   server estimate (`starting.estimate` / `starting.overdue` when server
 *   `expected_start_seconds` is published) + `Cancel start` (`starting.cancel`).
 * - `capacity_unavailable`: `spot.fallback_prompt` (with server `fast` rate) or
 *   `refusal.capacity_unavailable` + primary `Switch to Faster`
 *   (`PATCH compute_mode=fast` then `/wake`, explicit tap only) and `Try again`
 *   (`/wake` unchanged), honoring `Retry-After`.
 * - `billing_exhausted_running` / 402 / `billing_inactive`: calm non-error card
 *   (`accessibilityLiveRegion="polite"`), primary `Button` with exact
 *   `cloudRefusalCopy.remedyLabel` (`Add credits` / `Open Radient billing`)
 *   opening `RADIENT_CONSOLE_BILLING_URL` via `WebBrowser.openBrowserAsync` on
 *   user tap only, plus quiet `Check again` (`mobile.computers.setup.check_again`)
 *   that re-reads capacity + session and only wakes once on explicit tap.
 * - `hibernated` (`SLEEPING`, non-billing): quiet `sleeping.label` line.
 * - Live session `steer`/`command` refusals published by `cloud-endpoints.ts` to
 *   `cloudSessionListStore.actionError` surface here so `402` never dead-ends on
 *   a composer error line without its `Add credits` remedy.
 */

import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import {
	CloudError,
	type CloudErrorKind,
	createCloudClient,
} from "@/connection/cloud-client";
import { normalizeCloudStatus } from "@/connection/cloud-endpoints";
import { useConnection } from "@/features/auth/connection-provider";
import { RADIENT_CONSOLE_BILLING_URL } from "@/features/auth/refusal";
import { rateLineParams } from "@/features/cloud-target/cloud-capacity";
import { useCloudCapacity } from "@/features/cloud-target/use-cloud-capacity";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { cloudRefusalCopy } from "./cloud-refusal";
import {
	cloudSessionListStore,
	selectFencedCloudActionError,
} from "./cloud-session-list";
import {
	markExplicitFasterSwitch,
	spotCapacityUnavailablePrompt,
} from "./cloud-spot-notice";

export {
	markExplicitFasterSwitch,
	resolveSpotSwitchedNoticeRate,
} from "./cloud-spot-notice";

export function CloudSpotSwitchNotice({
	rate,
	onDismiss,
}: {
	rate: string | null;
	onDismiss: () => void;
}) {
	if (rate === null) return null;
	return (
		<View
			accessibilityLiveRegion="polite"
			className="flex-row items-center justify-between gap-2 rounded-md border border-border-control bg-surface px-3 py-2"
			testID={SURFACE.cloudSpotSwitchedNotice}
		>
			<Text className="min-w-0 flex-1 text-body-sm text-ink">
				{t("mobile.cloud_session.spot.switched_notice", { rate })}
			</Text>
			<IconButton
				size={20}
				accessibilityLabel={t("mobile.common.close")}
				icon={({ color, size }) => <X color={color} size={size} />}
				onPress={onDismiss}
				testID={CONTROL.cloudSessionSpotSwitchedDismiss}
			/>
		</View>
	);
}

const epochMs = (raw: unknown, fallback: number): number => {
	if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
		return raw < 1e12 ? raw * 1000 : raw;
	}
	if (typeof raw === "string") {
		const parsed = Date.parse(raw);
		if (Number.isFinite(parsed)) return parsed;
	}
	return fallback;
};

export function CloudSessionBanner({
	sessionId,
	visible,
	onSpotFallbackTap,
}: {
	sessionId: string;
	visible: boolean;
	onSpotFallbackTap?: () => void;
}) {
	const router = useRouter();
	const { radientAccessToken, radientAccountId, radientSignedIn } =
		useConnection();
	const accessFnRef = useRef(radientAccessToken);
	accessFnRef.current = radientAccessToken;
	const client = useMemo(
		() =>
			createCloudClient({ accessToken: (opts) => accessFnRef.current(opts) }),
		[],
	);
	const accountId = radientAccountId;
	const { capacity, refresh: refreshCloudCapacity } = useCloudCapacity();

	const cloudRow = cloudSessionListStore((s) =>
		accountId !== null &&
		accountId !== "" &&
		s.accountId !== null &&
		s.accountId === accountId
			? s.sessions.find((r) => r.session_id === sessionId)
			: undefined,
	);
	const actionError = cloudSessionListStore((s) =>
		selectFencedCloudActionError(s, accountId, sessionId),
	);

	const [busyAction, setBusyAction] = useState<
		"wake" | "fast" | "cancel" | "check"
	>();
	const [localRefusal, setLocalRefusal] =
		useState<ReturnType<typeof cloudRefusalCopy>>();
	const [retryAt, setRetryAt] = useState(0);
	const [now, setNow] = useState(() => Date.now());
	const mountedAtRef = useRef(Date.now());

	const status = normalizeCloudStatus(cloudRow?.status ?? "");
	const reason = cloudRow?.reason_code ?? "";
	const exhausted =
		reason === "billing_exhausted_running" ||
		(cloudRow !== undefined &&
			"billing_exhausted" in cloudRow &&
			(cloudRow as Record<string, unknown>).billing_exhausted === true);

	const storeRefusal = useMemo(() => {
		if (actionError === undefined) return undefined;
		return cloudRefusalCopy(
			new CloudError({
				kind: actionError.kind as CloudErrorKind,
				status: actionError.status ?? undefined,
				code: actionError.code ?? undefined,
				retryAfterMs: actionError.retryAfterMs ?? undefined,
			}),
		);
	}, [actionError]);

	const applyStatusError = useCallback((cause: unknown) => {
		const c = cloudRefusalCopy(cause);
		setLocalRefusal(c);
		if (c.retryAfterMs !== null && c.retryAfterMs > 0) {
			setRetryAt(Date.now() + c.retryAfterMs);
		}
	}, []);

	const clearBannerRefusal = useCallback(() => {
		setLocalRefusal(undefined);
		cloudSessionListStore.getState().clearActionError(sessionId, accountId);
		setRetryAt(0);
	}, [sessionId, accountId]);

	const refreshSummary = useCallback(async () => {
		const summary = await client.getSession(sessionId);
		if (accountId !== null && accountId !== "") {
			cloudSessionListStore.getState().upsertRow(accountId, summary);
		}
		return summary;
	}, [client, accountId, sessionId]);

	// Hydrate on cold deep-link mount so sidebar and banner agree.
	useEffect(() => {
		if (!visible || !radientSignedIn || accountId === null || accountId === "")
			return;
		let cancelled = false;
		cloudSessionListStore.getState().setAccount(accountId);
		void client
			.getSession(sessionId)
			.then((summary) => {
				if (cancelled) return;
				if (cloudSessionListStore.getState().accountId === accountId) {
					cloudSessionListStore.getState().upsertRow(accountId, summary);
				}
			})
			.catch((cause: unknown) => {
				if (cancelled) return;
				if (cause instanceof CloudError && cause.kind === "not_found") return;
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

	// Foreground re-read after returning from billing browser sheet.
	useEffect(() => {
		if (!visible || !radientSignedIn) return;
		const sub = AppState.addEventListener("change", (next) => {
			if (next !== "active") return;
			void refreshSummary().catch(() => undefined);
			void refreshCloudCapacity(true);
		});
		return () => sub.remove();
	}, [visible, radientSignedIn, refreshSummary, refreshCloudCapacity]);

	// 1 s tick ONLY while provisioning (estimate / overdue elapsed text).
	useEffect(() => {
		if (!visible || status !== "provisioning") return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [visible, status]);

	// Re-enable retry after Retry-After window elapses.
	useEffect(() => {
		if (retryAt <= Date.now()) return;
		const timer = setTimeout(
			() => setNow(Date.now()),
			retryAt - Date.now() + 25,
		);
		return () => clearTimeout(timer);
	}, [retryAt]);

	const retryBlocked = retryAt > now;

	const wake = async () => {
		if (busyAction !== undefined || retryBlocked) return;
		setBusyAction("wake");
		try {
			await client.wake(sessionId);
			clearBannerRefusal();
			await refreshSummary();
			void refreshCloudCapacity(true);
		} catch (cause) {
			applyStatusError(cause);
		} finally {
			setBusyAction(undefined);
		}
	};

	const switchFast = async () => {
		if (busyAction !== undefined || retryBlocked) return;
		markExplicitFasterSwitch(sessionId);
		onSpotFallbackTap?.();
		setBusyAction("fast");
		try {
			await client.switchToFasterAndWake(sessionId);
			clearBannerRefusal();
			await refreshSummary();
			void refreshCloudCapacity(true);
		} catch (cause) {
			applyStatusError(cause);
		} finally {
			setBusyAction(undefined);
		}
	};

	const cancelStart = async () => {
		if (busyAction !== undefined) return;
		setBusyAction("cancel");
		try {
			await client.stop(sessionId, "hibernate");
			clearBannerRefusal();
			await refreshSummary();
		} catch (cause) {
			applyStatusError(cause);
		} finally {
			setBusyAction(undefined);
		}
	};

	const checkAgainCredits = async () => {
		if (busyAction !== undefined) return;
		setBusyAction("check");
		try {
			await refreshCloudCapacity(true);
			const summary = await refreshSummary();
			const s = normalizeCloudStatus(summary.status);
			if (s === "hibernated" || s === "capacity_unavailable") {
				// Explicit user tap after topping up: one explicit /wake attempt;
				// server enforces balance and any refusal re-renders politely.
				await client.wake(sessionId);
			}
			clearBannerRefusal();
		} catch (cause) {
			applyStatusError(cause);
		} finally {
			setBusyAction(undefined);
		}
	};

	if (!visible || !radientSignedIn || accountId === null || accountId === "")
		return null;

	const activeRefusal =
		localRefusal !== undefined && !localRefusal.silent
			? localRefusal
			: storeRefusal !== undefined && !storeRefusal.silent
				? storeRefusal
				: undefined;

	const openBilling = () => {
		// Constant verified console URL — never a server-supplied remedy URL.
		void WebBrowser.openBrowserAsync(RADIENT_CONSOLE_BILLING_URL);
	};

	const cardClass =
		"gap-2 rounded-md border border-border-control bg-surface px-3 py-2";

	// 1. Explicit refusal / live action error takes precedence (single card).
	if (activeRefusal !== undefined && activeRefusal.message !== "") {
		const rem = activeRefusal.remedy;
		if (rem === "sign_in") {
			return (
				<View
					accessibilityRole="alert"
					accessibilityLiveRegion="polite"
					className={cardClass}
					testID={SURFACE.cloudSessionBanner}
				>
					<Text className="text-body-sm text-ink">{activeRefusal.message}</Text>
					<View className="flex-row flex-wrap gap-2">
						<Button
							size="sm"
							variant="primary"
							label={activeRefusal.remedyLabel ?? t("mobile.signin.start")}
							onPress={() => router.push("/welcome")}
							testID={CONTROL.cloudSessionCheckAgain}
						/>
					</View>
				</View>
			);
		}
		if (rem === "add_credits" || rem === "open_billing") {
			return (
				<View
					accessibilityRole="alert"
					accessibilityLiveRegion="polite"
					className={cardClass}
					testID={SURFACE.cloudSessionBanner}
				>
					<Text className="text-body-sm text-ink">{activeRefusal.message}</Text>
					<View className="flex-row flex-wrap items-center gap-2">
						<Button
							size="sm"
							variant="primary"
							label={
								activeRefusal.remedyLabel ??
								t("mobile.cloud_session.remedy.add_credits")
							}
							onPress={openBilling}
							testID={CONTROL.cloudSessionAddCredits}
						/>
						<Button
							size="sm"
							variant="quiet"
							label={t("mobile.computers.setup.check_again")}
							loading={busyAction === "check"}
							disabled={busyAction !== undefined}
							onPress={() => {
								void checkAgainCredits();
							}}
							testID={CONTROL.cloudSessionCheckAgain}
						/>
					</View>
				</View>
			);
		}
		if (rem === "try_again") {
			const isSpotFull =
				activeRefusal.message ===
				t("mobile.cloud_session.refusal.capacity_unavailable");
			const fastRate = rateLineParams(capacity, "fast");
			const prompt = isSpotFull
				? spotCapacityUnavailablePrompt(fastRate, activeRefusal.message)
				: { body: activeRefusal.message, showSwitchFast: false };
			const body = prompt.body;
			return (
				<View
					accessibilityRole="alert"
					accessibilityLiveRegion="polite"
					className={cardClass}
					testID={SURFACE.cloudSessionBanner}
				>
					<Text className="text-body-sm text-ink">{body}</Text>
					<View className="flex-row flex-wrap gap-2">
						{isSpotFull && prompt.showSwitchFast ? (
							<Button
								size="sm"
								variant="primary"
								label={t("mobile.cloud_session.spot.switch_fast")}
								loading={busyAction === "fast"}
								disabled={busyAction !== undefined || retryBlocked}
								onPress={() => {
									void switchFast();
								}}
								testID={CONTROL.cloudSessionSwitchFast}
							/>
						) : null}
						<Button
							size="sm"
							variant={prompt.showSwitchFast ? "outline" : "primary"}
							label={t("mobile.cloud_session.remedy.try_again")}
							loading={busyAction === "wake"}
							disabled={busyAction !== undefined || retryBlocked}
							onPress={() => {
								void wake();
							}}
							testID={CONTROL.cloudSessionWakeRetry}
						/>
					</View>
				</View>
			);
		}
		// `remedy === "none"`: non-silent informational message (e.g. budget_scope,
		// preview_not_enabled) renders calmly with no misleading CTA.
		return (
			<View
				accessibilityLiveRegion="polite"
				className={cardClass}
				testID={SURFACE.cloudSessionBanner}
			>
				<Text className="text-body-sm text-ink">{activeRefusal.message}</Text>
			</View>
		);
	}

	// 2. Server-reported statuses.
	if (status === "capacity_unavailable") {
		const fastRate = rateLineParams(capacity, "fast");
		return (
			<View
				accessibilityRole="alert"
				accessibilityLiveRegion="polite"
				className={cardClass}
				testID={SURFACE.cloudSessionBanner}
			>
				<Text className="text-body-sm text-ink">
					{
						spotCapacityUnavailablePrompt(
							fastRate,
							t("mobile.cloud_session.refusal.capacity_unavailable"),
						).body
					}
				</Text>
				<View className="flex-row flex-wrap gap-2">
					{fastRate !== null ? (
						<Button
							size="sm"
							variant="primary"
							label={t("mobile.cloud_session.spot.switch_fast")}
							loading={busyAction === "fast"}
							disabled={busyAction !== undefined || retryBlocked}
							onPress={() => {
								void switchFast();
							}}
							testID={CONTROL.cloudSessionSwitchFast}
						/>
					) : null}
					<Button
						size="sm"
						variant={fastRate !== null ? "outline" : "primary"}
						label={t("mobile.cloud_session.remedy.try_again")}
						loading={busyAction === "wake"}
						disabled={busyAction !== undefined || retryBlocked}
						onPress={() => {
							void wake();
						}}
						testID={CONTROL.cloudSessionWakeRetry}
					/>
				</View>
			</View>
		);
	}

	if (exhausted) {
		return (
			<View
				accessibilityRole="alert"
				accessibilityLiveRegion="polite"
				className={cardClass}
				testID={SURFACE.cloudSessionBanner}
			>
				<Text className="text-body-sm text-ink">
					{t("mobile.cloud_session.refusal.billing_exhausted_running")}
				</Text>
				<View className="flex-row flex-wrap items-center gap-2">
					<Button
						size="sm"
						variant="primary"
						label={t("mobile.cloud_session.remedy.add_credits")}
						onPress={openBilling}
						testID={CONTROL.cloudSessionAddCredits}
					/>
					<Button
						size="sm"
						variant="quiet"
						label={t("mobile.computers.setup.check_again")}
						loading={busyAction === "check"}
						disabled={busyAction !== undefined}
						onPress={() => {
							void checkAgainCredits();
						}}
						testID={CONTROL.cloudSessionCheckAgain}
					/>
				</View>
			</View>
		);
	}

	if (status === "provisioning") {
		const sessionMode = cloudRow?.compute_mode;
		const estimateSec =
			(
				capacity?.compute_modes?.find(
					(m) =>
						m.id === sessionMode &&
						typeof m.expected_start_seconds === "number" &&
						m.expected_start_seconds > 0,
				) ??
				capacity?.compute_modes?.find(
					(m) =>
						typeof m.expected_start_seconds === "number" &&
						m.expected_start_seconds > 0,
				)
			)?.expected_start_seconds ?? undefined;
		const startedAt = epochMs(cloudRow?.created_at, mountedAtRef.current);
		const elapsedSec = Math.max(0, Math.floor((now - startedAt) / 1000));
		return (
			<View
				accessibilityLiveRegion="polite"
				className={cardClass}
				testID={SURFACE.cloudSessionStarting}
			>
				<Text className="text-body font-medium text-ink">
					{t("mobile.cloud_session.starting.title")}
				</Text>
				<Text className="text-body-sm text-ink-muted">
					{t("mobile.cloud_session.starting.body")}
				</Text>
				{estimateSec !== undefined ? (
					<Text className="text-body-sm text-ink-muted">
						{elapsedSec > estimateSec * 2
							? t("mobile.cloud_session.starting.overdue", {
									seconds: elapsedSec,
								})
							: t("mobile.cloud_session.starting.estimate", {
									seconds: estimateSec,
								})}
					</Text>
				) : null}
				<View className="flex-row flex-wrap gap-2">
					<Button
						size="sm"
						variant="outline"
						label={t("mobile.cloud_session.starting.cancel")}
						loading={busyAction === "cancel"}
						disabled={busyAction !== undefined}
						onPress={() => {
							void cancelStart();
						}}
						testID={CONTROL.cloudSessionCancelStart}
					/>
				</View>
			</View>
		);
	}

	if (status === "hibernated" || status === "hibernating") {
		return (
			<View
				accessibilityLiveRegion="polite"
				className="px-3 py-1"
				testID={SURFACE.cloudSessionSleeping}
			>
				<Text className="text-body-sm text-ink-muted">
					{t("mobile.cloud_session.sleeping.label")}
				</Text>
			</View>
		);
	}

	return null;
}
