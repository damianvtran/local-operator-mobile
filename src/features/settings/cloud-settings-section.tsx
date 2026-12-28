/**
 * Settings `Radient Cloud` section (RFC §7.3 item 2 L435–437, §7.4 3i/3j-settings).
 *
 * Rendered above `AccountRoutingSection` ONLY when canonical `cloudAvailable`
 * is true. Every control writes the persisted `cloud-target` machine fields:
 * - `computeDefault` (`Faster` default on mobile)
 * - `idleTimeoutSeconds` → `idle_timeout_seconds` on `createSession`
 * - `spotFallback` → `allow_on_demand_fallback` on `createSession` (server-side
 *   spot→on-demand opt-in, D5 Option A)
 * Free compute hours render ONLY when `capacity.free_hours.enabled === true`,
 * beside the `Cheaper` rate line (never under the standalone `Faster` rate line,
 * since D3 free hours apply only to spot segments), and never round a non-zero
 * sub-hour remainder down to `0 free compute hours left`.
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
import { CONTROL, cloudSettingsIdleId, SURFACE } from "@/ui/a11y";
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
	const cheapRate = rateLineParams(capacity, "cheap");
	const fastRate = rateLineParams(capacity, "fast");
	const selectedRate = mode === "cheap" ? cheapRate : fastRate;
	const rateLine =
		selectedRate === null
			? null
			: mode === "cheap"
				? t("mobile.cloud_session.tier.cheaper_rate", {
						rate: selectedRate.rate,
					})
				: t("mobile.cloud_session.tier.faster_rate", {
						rate: selectedRate.rate,
					});

	const selectedIdleMinutes =
		IDLE_MINUTES.find((row) => row.seconds === machine.idleTimeoutSeconds)
			?.minutes ?? Math.max(1, Math.round(machine.idleTimeoutSeconds / 60));
	const freeHours = capacity?.free_hours;
	const freeSeconds = Math.max(0, freeHours?.remaining_seconds ?? 0);

	const allowanceText = (() => {
		if (freeSeconds === 0) {
			return cheapRate === null
				? null
				: t("mobile.cloud_session.allowance.exhausted", {
						rate: cheapRate.rate,
					});
		}
		if (freeSeconds < 3600) {
			// Sub-hour remainder (C7): render `allowance.mixed` with the whole-hour
			// floor and the exact spot rate so copy never claims an hour remains
			// when only minutes do; when server pricing is null omit the rate line.
			return cheapRate !== null
				? t("mobile.cloud_session.allowance.mixed", {
						hours: Math.floor(freeSeconds / 3600),
						rate: cheapRate.rate,
					})
				: null;
		}
		return t("mobile.cloud_session.allowance.remaining", {
			hours: Math.floor(freeSeconds / 3600),
		});
	})();

	return (
		<View className="gap-4" testID={SURFACE.settingsCloudSection}>
			<SectionHeader label={t("mobile.cloud_session.name")} />

			{/* Compute speed */}
			<View className="gap-2">
				<Text aria-hidden className="text-label text-ink-muted">
					{t("mobile.cloud_session.settings.compute_label")}
				</Text>
				<Segmented<CloudComputeMode>
					testID={CONTROL.settingsCloudComputeGroup}
					label={t("mobile.cloud_session.settings.compute_label")}
					value={mode}
					onChange={setPreferredComputeMode}
					options={[
						{
							value: "cheap",
							label: t("mobile.cloud_session.tier.cheaper_title"),
							testID: CONTROL.settingsCloudCheap,
						},
						{
							value: "fast",
							label: t("mobile.cloud_session.tier.faster_title"),
							testID: CONTROL.settingsCloudFast,
						},
					]}
				/>
				<Text className="text-body-sm text-ink-muted">{modeDesc}</Text>
				{rateLine !== null ? (
					<Text className="text-body-sm text-ink">{rateLine}</Text>
				) : null}
				<Text className="text-body-sm text-ink-muted">
					{t("mobile.cloud_session.tier.billing_note")}
				</Text>
			</View>

			{/* Free compute hours — ONLY when server free_hours.enabled === true,
			    grouped with the Cheaper (spot) rate line so it never implies Faster
			    on-demand hours are free (RFC D3). */}
			{freeHours?.enabled === true ? (
				<View className="gap-1" testID={SURFACE.settingsCloudFreeHours}>
					{cheapRate !== null ? (
						<Text className="text-body-sm font-medium text-ink">
							{t("mobile.cloud_session.tier.cheaper_rate", {
								rate: cheapRate.rate,
							})}
						</Text>
					) : null}
					{allowanceText !== null ? (
						<Text className="text-body-sm text-ink">{allowanceText}</Text>
					) : null}
					<Text className="text-body-sm text-ink-muted">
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
					testID={CONTROL.settingsCloudIdleGroup}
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
						testID: cloudSettingsIdleId(row.minutes),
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
					testID={CONTROL.settingsCloudUnreachableGroup}
					label={t("mobile.cloud_session.settings.unreachable_label")}
					value={machine.policy}
					onChange={setPolicy}
					options={[
						{
							value: "auto",
							label: t("mobile.cloud_session.settings.policy_auto"),
							testID: CONTROL.settingsCloudPolicyAuto,
						},
						{
							value: "ask",
							label: t("mobile.cloud_session.settings.policy_ask"),
							testID: CONTROL.settingsCloudPolicyAsk,
						},
						{
							value: "wait",
							label: t("mobile.cloud_session.fallback.wait_local"),
							testID: CONTROL.settingsCloudPolicyWait,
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
				testID={CONTROL.settingsCloudSpotFallback}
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
					testID={CONTROL.settingsCloudConnectComputer}
				/>
			</View>
		</View>
	);
}
