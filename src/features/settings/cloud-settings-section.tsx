/**
 * Settings `Radient Cloud` section (RFC §7.3 Settings, §7.4 L435–437, 3i/3j-settings).
 *
 * Rendered above `AccountRoutingSection` ONLY when canonical `cloudAvailable`
 * is true (signed-in Radient + server `capacity.enabled !== false`); hidden
 * otherwise so a non-allowlisted user never sees a control that 403s.
 *
 * All strings use the verified 3j-settings / 3i keys — zero inline literals.
 */

import { useRouter } from "expo-router";
import { Text, View } from "react-native";
import type {
	CLOUD_IDLE_TIMEOUTS,
	CloudComputeMode,
} from "@/connection/cloud-client";
import { rateLineParams } from "@/features/cloud-target/cloud-capacity";
import type { FallbackPolicy } from "@/features/cloud-target/cloud-target";
import { useCloudTargetStore } from "@/features/cloud-target/cloud-target-store";
import { useCloudCapacity } from "@/features/cloud-target/use-cloud-capacity";
import { SwitchRow } from "@/features/sessions/sidebar-view-controls";
import { t } from "@/i18n";
import { Button } from "@/ui/components/button";
import { SectionHeader } from "@/ui/components/section-header";
import { Segmented } from "@/ui/components/segmented";

const IDLE_MINUTES: ReadonlyArray<{
	seconds: (typeof CLOUD_IDLE_TIMEOUTS)[number];
	minutes: number;
}> = [
	{ seconds: 300, minutes: 5 },
	{ seconds: 600, minutes: 10 },
	{ seconds: 1800, minutes: 30 },
	{ seconds: 3600, minutes: 60 },
];

export function CloudSettingsSection() {
	const router = useRouter();
	const { cloudAvailable, capacity } = useCloudCapacity();
	const machine = useCloudTargetStore((s) => s.machine);
	const setPreferredComputeMode = useCloudTargetStore(
		(s) => s.setPreferredComputeMode,
	);
	const setIdleTimeoutSeconds = useCloudTargetStore(
		(s) => s.setIdleTimeoutSeconds,
	);
	const setPolicy = useCloudTargetStore((s) => s.setPolicy);
	const setSpotFallback = useCloudTargetStore((s) => s.setSpotFallback);

	if (!cloudAvailable) return null;

	const mode: CloudComputeMode = machine.computeDefault;
	const modeDesc =
		mode === "cheap"
			? t("mobile.cloud_session.tier.cheaper_desc")
			: t("mobile.cloud_session.tier.faster_desc");
	const rateParams = rateLineParams(capacity, mode);
	const rateLine =
		rateParams === null
			? null
			: mode === "cheap"
				? t("mobile.cloud_session.tier.cheaper_rate", { rate: rateParams.rate })
				: t("mobile.cloud_session.tier.faster_rate", { rate: rateParams.rate });

	const selectedIdleMinutes =
		IDLE_MINUTES.find((row) => row.seconds === machine.idleTimeoutSeconds)
			?.minutes ?? 30;
	const freeHours = capacity?.free_hours;
	const freeSeconds = Math.max(0, freeHours?.remaining_seconds ?? 0);

	return (
		<View className="gap-4" testID="settings-cloud-section">
			<SectionHeader label={t("mobile.cloud_session.name")} />

			{/* Compute speed */}
			<View className="gap-2">
				<Text aria-hidden className="text-label text-ink-muted">
					{t("mobile.cloud_session.settings.compute_label")}
				</Text>
				<Segmented<CloudComputeMode>
					testID="settings-cloud-compute-group"
					label={t("mobile.cloud_session.settings.compute_label")}
					value={mode}
					onChange={setPreferredComputeMode}
					options={[
						{
							value: "cheap",
							label: t("mobile.cloud_session.tier.cheaper_title"),
							testID: "settings-cloud-cheap",
						},
						{
							value: "fast",
							label: t("mobile.cloud_session.tier.faster_title"),
							testID: "settings-cloud-fast",
						},
					]}
				/>
				<Text className="text-body-sm text-ink-muted">{modeDesc}</Text>
				{rateLine !== null ? (
					<Text className="text-meta text-ink-dim">{rateLine}</Text>
				) : null}
				<Text className="text-meta text-ink-dim">
					{t("mobile.cloud_session.tier.billing_note")}
				</Text>
			</View>

			{/* Free compute hours — ONLY when server free_hours.enabled === true */}
			{freeHours?.enabled === true ? (
				<View className="gap-1" testID="settings-cloud-free-hours">
					<Text className="text-body-sm text-ink">
						{t("mobile.cloud_session.allowance.remaining", {
							hours: Math.floor(freeSeconds / 3600),
						})}
					</Text>
					<Text className="text-meta text-ink-dim">
						{t("mobile.cloud_session.allowance.model_note")}
					</Text>
				</View>
			) : null}

			{/* Idle sleep timeout */}
			<View className="gap-2">
				<Text aria-hidden className="text-label text-ink-muted">
					{t("mobile.cloud_session.settings.idle_label")}
				</Text>
				<Segmented<string>
					testID="settings-cloud-idle-group"
					label={t("mobile.cloud_session.settings.idle_label")}
					value={String(machine.idleTimeoutSeconds)}
					onChange={(v) => {
						const secs = Number(v);
						setIdleTimeoutSeconds(secs);
					}}
					options={IDLE_MINUTES.map((row) => ({
						value: String(row.seconds),
						label: t("mobile.cloud_session.settings.idle_option", {
							minutes: row.minutes,
						}),
						testID: `settings-cloud-idle-${row.minutes}`,
					}))}
				/>
				<Text className="text-body-sm text-ink-muted">
					{t("mobile.cloud_session.settings.idle_template", {
						minutes: selectedIdleMinutes,
					})}
				</Text>
			</View>

			{/* When my computer is unreachable — default Automatic */}
			<View className="gap-2">
				<Text aria-hidden className="text-label text-ink-muted">
					{t("mobile.cloud_session.settings.unreachable_label")}
				</Text>
				<Segmented<FallbackPolicy>
					testID="settings-cloud-unreachable-group"
					label={t("mobile.cloud_session.settings.unreachable_label")}
					value={machine.policy}
					onChange={setPolicy}
					options={[
						{
							value: "auto",
							label: t("mobile.cloud_session.settings.policy_auto"),
							testID: "settings-cloud-policy-auto",
						},
						{
							value: "ask",
							label: t("mobile.cloud_session.settings.policy_ask"),
							testID: "settings-cloud-policy-ask",
						},
						{
							value: "wait",
							label: t("mobile.cloud_session.fallback.wait_local"),
							testID: "settings-cloud-policy-wait",
						},
					]}
				/>
			</View>

			{/* Spot fallback toggle — default OFF ("Only if you turn this on.") */}
			<SwitchRow
				label={t("mobile.cloud_session.settings.spot_fallback_label")}
				hint={t("mobile.cloud_session.settings.spot_fallback_help")}
				value={machine.spotFallback}
				onChange={setSpotFallback}
				testID="settings-cloud-spot-fallback"
			/>

			{/* Permanent link to connect a local computer (RFC §7.3 L455) */}
			<View className="gap-2">
				<Text className="text-body-sm text-ink-muted">
					{t("mobile.cloud_session.onboarding.local_body")}
				</Text>
				<Button
					size="sm"
					variant="outline"
					label={t("mobile.cloud_session.onboarding.connect_cta")}
					onPress={() => router.push("/tunnels")}
					testID="settings-cloud-connect-computer"
				/>
			</View>
		</View>
	);
}
