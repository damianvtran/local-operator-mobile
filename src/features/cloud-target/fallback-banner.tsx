/**
 * Inline fallback banner on Home's UNSENT draft (RFC §7.3 items 3–4, copy 3g).
 *
 * - waiting: `Connecting to {computer}…` + `Use Radient Cloud now` (enabled after
 *   2 s) — composer text entry is never disabled.
 * - asking (`Ask me first`): `{computer} did not answer. Run this chat on Radient
 *   Cloud ({mode})?` + primary `Use Radient Cloud now` + secondary `Keep waiting`.
 * - fallback_active: persistent non-blocking notice `Running on Radient Cloud
 *   (Faster)` / `{computer} did not answer, so this chat runs on Radient Cloud.`
 *   + one-tap `Switch to {computer}` undo (unsent draft only; preserves typed
 *   text; never touches `route`), plus a dismissible one-time explainer line.
 */

import { Text, View } from "react-native";
import { t } from "@/i18n";
import { Alert } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import type { FallbackPromptState } from "./cloud-target";

export function FallbackBanner({
	prompt,
	canUseNow,
	onUseNow,
	onWaitLocal,
	onSwitchToComputer,
	computerName,
	modeLabel,
	explainerDismissed = true,
	onDismissExplainer,
}: {
	prompt: FallbackPromptState;
	canUseNow: boolean;
	onUseNow: () => void;
	onWaitLocal: () => void;
	onSwitchToComputer: () => void;
	computerName: string | null;
	modeLabel: string;
	explainerDismissed?: boolean;
	onDismissExplainer?: () => void;
}) {
	const name =
		computerName?.trim() ||
		prompt.computerName?.trim() ||
		t("mobile.cloud_session.fallback.your_computer");

	if (prompt.phase === "waiting") {
		return (
			<View
				className="gap-2 rounded-md border border-border-control bg-surface px-3 py-2"
				testID="cloud-fallback-waiting"
			>
				<Text className="text-body-sm text-ink" numberOfLines={2}>
					{t("mobile.cloud_session.fallback.connecting", { computer: name })}
				</Text>
				<View className="flex-row flex-wrap gap-2">
					<Button
						size="sm"
						variant="outline"
						label={t("mobile.cloud_session.fallback.use_now")}
						disabled={!canUseNow}
						onPress={onUseNow}
						testID="cloud-fallback-use-now"
					/>
				</View>
			</View>
		);
	}

	if (prompt.phase === "asking") {
		return (
			<View
				className="gap-2 rounded-md border border-border-control bg-surface px-3 py-2"
				testID="cloud-fallback-asking"
			>
				<Text className="text-body-sm text-ink">
					{t("mobile.cloud_session.fallback.ask_body", {
						computer: name,
						mode: modeLabel,
					})}
				</Text>
				<View className="flex-row flex-wrap gap-2">
					<Button
						size="sm"
						variant="primary"
						label={t("mobile.cloud_session.fallback.use_now")}
						onPress={onUseNow}
						testID="cloud-fallback-ask-use-now"
					/>
					<Button
						size="sm"
						variant="quiet"
						label={t("mobile.cloud_session.fallback.wait_local")}
						onPress={onWaitLocal}
						testID="cloud-fallback-wait-local"
					/>
				</View>
			</View>
		);
	}

	if (prompt.phase === "fallback_active") {
		return (
			<View className="gap-2" testID="cloud-fallback-active">
				<Alert
					severity="info"
					title={t("mobile.cloud_session.fallback.title")}
					action={{
						label: t("mobile.cloud_session.fallback.switch", {
							computer: name,
						}),
						onPress: onSwitchToComputer,
						testID: "cloud-fallback-switch-back",
					}}
					testID="cloud-fallback-alert"
				>
					{t("mobile.cloud_session.fallback.body", { computer: name })}
				</Alert>
				{!explainerDismissed ? (
					<View className="flex-row items-center justify-between gap-2 px-1">
						<Text className="min-w-0 flex-1 text-meta text-ink-muted">
							{t("mobile.cloud_session.onboarding.card_body")}
						</Text>
						<Button
							size="sm"
							variant="quiet"
							label={t("mobile.composer_input.notice_dismiss")}
							onPress={() => onDismissExplainer?.()}
							testID="cloud-fallback-explainer-dismiss"
						/>
					</View>
				) : null}
			</View>
		);
	}

	// `keep_waiting` (Keep waiting policy or 8 s cap with non-ready cloud):
	// never auto-switches, still offers explicit manual `Use Radient Cloud now`.
	return (
		<View
			className="gap-2 rounded-md border border-border-control bg-surface px-3 py-2"
			testID="cloud-fallback-keep-waiting"
		>
			<Text className="text-body-sm text-ink" numberOfLines={2}>
				{t("mobile.cloud_session.fallback.connecting", { computer: name })}
			</Text>
			<View className="flex-row flex-wrap gap-2">
				<Button
					size="sm"
					variant="outline"
					label={t("mobile.cloud_session.fallback.use_now")}
					disabled={!canUseNow}
					onPress={onUseNow}
					testID="cloud-fallback-keep-use-now"
				/>
			</View>
		</View>
	);
}
