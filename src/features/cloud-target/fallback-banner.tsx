/**
 * Inline fallback banner on Home's UNSENT draft (RFC §7.3 items 3–4, copy 3g).
 *
 * - waiting / asking / keep_waiting: inset polite live-region status surfaces
 *   (`accessibilityRole="alert"`, `accessibilityLiveRegion="polite"`) so screen
 *   readers hear transitions instead of a silent vanished Send tap.
 * - fallback_active: shown ONLY after start is accepted/in-flight truthfully —
 *   `suppressedByRefusal` hides it while a refusal card is up (never claims
 *   "Running on Radient Cloud" beside "Nothing was started or charged"), and
 *   `startingInFlight` shows `starting.title` while create is still in flight.
 *   Never borrows `onboarding.card_body` (onboarding copy on a failed Mac).
 */

import { Text, View } from "react-native";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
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
	suppressedByRefusal = false,
	startingInFlight = false,
}: {
	prompt: FallbackPromptState;
	canUseNow: boolean;
	onUseNow: () => void;
	onWaitLocal: () => void;
	onSwitchToComputer: () => void;
	computerName?: string | null;
	modeLabel: string;
	suppressedByRefusal?: boolean;
	startingInFlight?: boolean;
}) {
	// The header's CTA ("Connect a computer") isn't a machine name. A
	// discovery result awaiting selection says what to do rather than claiming
	// a connection attempt timed out.
	const destination = computerName?.trim() || prompt.computerName?.trim();
	const name = destination || t("mobile.cloud_session.fallback.your_computer");
	const waiting = destination
		? t("mobile.cloud_session.fallback.connecting", { computer: name })
		: t("mobile.home.connect_disabled_reason");

	if (prompt.phase === "waiting") {
		return (
			<View
				accessibilityRole="alert"
				accessibilityLiveRegion="polite"
				className="gap-2 rounded-md border border-border-control bg-surface px-3 py-2"
				testID={SURFACE.cloudFallbackWaiting}
			>
				<Text className="text-body-sm text-ink">{waiting}</Text>
				<View className="flex-row flex-wrap gap-2">
					<Button
						size="sm"
						variant="outline"
						label={t("mobile.cloud_session.fallback.use_now")}
						disabled={!canUseNow}
						onPress={onUseNow}
						testID={CONTROL.cloudFallbackUseNow}
					/>
				</View>
			</View>
		);
	}

	if (prompt.phase === "asking") {
		return (
			<View
				accessibilityRole="alert"
				accessibilityLiveRegion="polite"
				className="gap-2 rounded-md border border-border-control bg-surface px-3 py-2"
				testID={SURFACE.cloudFallbackAsking}
			>
				<Text className="text-body-sm text-ink">
					{!destination
						? waiting
						: t("mobile.cloud_session.fallback.ask_body", {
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
						testID={CONTROL.cloudFallbackAskUseNow}
					/>
					<Button
						size="sm"
						variant="quiet"
						label={t("mobile.cloud_session.fallback.wait_local")}
						onPress={onWaitLocal}
						testID={CONTROL.cloudFallbackWaitLocal}
					/>
				</View>
			</View>
		);
	}

	if (prompt.phase === "fallback_active") {
		if (suppressedByRefusal) return null;
		if (startingInFlight) {
			return (
				<View
					accessibilityRole="alert"
					accessibilityLiveRegion="polite"
					className="gap-2"
					testID={SURFACE.cloudFallbackActive}
				>
					<Alert
						severity="info"
						title={t("mobile.cloud_session.starting.title")}
						testID={SURFACE.cloudFallbackAlert}
					>
						{t("mobile.cloud_session.starting.body")}
					</Alert>
				</View>
			);
		}
		return (
			<View className="gap-2" testID={SURFACE.cloudFallbackActive}>
				<Alert
					severity="info"
					title={t("mobile.cloud_session.fallback.title")}
					action={{
						label: t("mobile.cloud_session.fallback.switch", {
							computer: name,
						}),
						onPress: onSwitchToComputer,
						testID: CONTROL.cloudFallbackSwitchBack,
					}}
					testID={SURFACE.cloudFallbackAlert}
				>
					{t("mobile.cloud_session.fallback.body", { computer: name })}
				</Alert>
			</View>
		);
	}

	// `keep_waiting` (Keep waiting policy or 8 s cap with non-ready cloud):
	// never auto-switches, still offers explicit manual `Use Radient Cloud now`.
	return (
		<View
			accessibilityRole="alert"
			accessibilityLiveRegion="polite"
			className="gap-2 rounded-md border border-border-control bg-surface px-3 py-2"
			testID={SURFACE.cloudFallbackKeepWaiting}
		>
			<Text className="text-body-sm text-ink">{waiting}</Text>
			<View className="flex-row flex-wrap gap-2">
				<Button
					size="sm"
					variant="outline"
					label={t("mobile.cloud_session.fallback.use_now")}
					disabled={!canUseNow}
					onPress={onUseNow}
					testID={CONTROL.cloudFallbackKeepUseNow}
				/>
			</View>
		</View>
	);
}
