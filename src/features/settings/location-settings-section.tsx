import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Text, View } from "react-native";
import { useConnection } from "@/features/auth/connection-provider";
import { SwitchRow } from "@/features/sessions/sidebar-view-controls";
import { t } from "@/i18n";
import { locationConsentViewFromSummary } from "@/location/consent-model";
import { loadLocalIdentityFacts } from "@/location/local-identity";
import type { LocationPrecision } from "@/location/types";
import type { LocationConsentSummary, RelayEndpoints } from "@/relay";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { SectionHeader } from "@/ui/components/section-header";
import { Segmented } from "@/ui/components/segmented";

type LocationEndpoints = Pick<
	RelayEndpoints,
	"locationConsent" | "updateLocationConsent" | "revokeLocationConsent"
>;

/**
 * Settings → Location controls (D3/C1/C3/S-2):
 * - `ask|allow|deny` truth: `deny` shows explicit blocked state with Allow
 *   (`all_devices: true, block_all: false` → Phase A `revoke_all(block_all=False)`
 *   sets `location_access="ask"`), never misreporting as remembered/not-yet-asked;
 * - failed GET never paints `not_remembered` and offers a Retry button;
 * - failed writes name the failed action (`change_failed` / `revoke_failed`);
 * - `block_all: true` Block requests kill switch (S-2) + per-device Revoke;
 * - precision uses house `Segmented` radio group (D9).
 */
export const LocationSettingsSection = ({
	endpoints: injectedEndpoints,
}: {
	endpoints?: LocationEndpoints | null;
} = {}) => {
	const connection = useConnection();
	const endpoints =
		injectedEndpoints !== undefined ? injectedEndpoints : connection.relay();
	const [summary, setSummary] = useState<LocationConsentSummary | null>(null);
	const [identity, setIdentity] = useState<{
		installId?: string | null;
		pushDeviceId?: string | null;
		operatorDeviceId?: string | null;
	}>({});
	const headersRef = useRef<Record<string, string>>({});
	const [loadFailed, setLoadFailed] = useState(false);
	// C3: ONE failure-kind slot makes failure messages mutually exclusive by
	// construction and names the action actually tapped (`block` for Block/Allow
	// on all devices, `revoke` for per-device Revoke, `change` for precision/IP).
	const [failureKind, setFailureKind] = useState<
		"revoke" | "change" | "block" | null
	>(null);
	const [revokedDone, setRevokedDone] = useState(false);
	const [busy, setBusy] = useState(false);
	// S-4/N4 guard: synchronous ref lock prevents sub-frame double taps while busy.
	const busyRef = useRef(false);

	const refresh = useCallback(async (): Promise<boolean> => {
		if (endpoints === null) return false;
		try {
			const next = await endpoints.locationConsent({
				headers: headersRef.current,
			});
			setSummary(next);
			setLoadFailed(false);
			return true;
		} catch {
			setLoadFailed(true);
			return false;
		}
	}, [endpoints]);

	useEffect(() => {
		let cancelled = false;
		void loadLocalIdentityFacts().then((facts) => {
			if (cancelled) return;
			headersRef.current = facts.deviceHeaders;
			// S-4: identity stays component-local; never write shared locationStore.localIds.
			setIdentity(facts.identity);
			void refresh();
		});
		return () => {
			cancelled = true;
		};
	}, [refresh]);

	const runMutation = async (
		fn: (
			ep: LocationEndpoints,
			opts: { headers: Record<string, string> },
		) => Promise<unknown>,
		kind: "revoke" | "change" | "block",
	) => {
		if (endpoints === null || busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		// Clear EVERY outcome flag on entry AND on failure so a previous
		// `revokedDone` never paints alongside a later failure (C3-c).
		setFailureKind(null);
		setRevokedDone(false);
		try {
			const next = await fn(endpoints, { headers: headersRef.current });
			// Apply mutation's returned fresh summary immediately so switches and
			// receipts never revert if the follow-up GET fails (SEC-W2-3 / D3).
			if (next !== null && typeof next === "object") {
				setSummary(next as LocationConsentSummary);
			}
			// Confirmation is committed in the same batch as summary; only a
			// successful per-device Revoke sets `revokedDone`.
			setRevokedDone(kind === "revoke");
			await refresh();
		} catch {
			setRevokedDone(false);
			setFailureKind(kind);
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	const view = locationConsentViewFromSummary(summary, identity);
	const onRevokeDevice = () =>
		void runMutation(
			(ep, opts) =>
				ep.revokeLocationConsent({
					...opts,
					allDevices: false,
					blockAll: false,
				}),
			"revoke",
		);
	const onBlockAll = () =>
		void runMutation(
			(ep, opts) =>
				ep.revokeLocationConsent({
					...opts,
					allDevices: true,
					blockAll: true,
				}),
			"block",
		);
	const onAllowRequests = () =>
		void runMutation(
			(ep, opts) =>
				ep.revokeLocationConsent({
					...opts,
					allDevices: true,
					blockAll: false,
				}),
			"block",
		);

	const controlsDisabled = busy || endpoints === null || summary === null;

	return (
		<View className="gap-2" testID={SURFACE.locationSettings}>
			<SectionHeader label={t("mobile.places.settings.title")} />
			<View className="gap-3">
				{/* Status + C1 deny/remembered/not-asked + C3/D3 honest failure states. */}
				<View className="gap-1">
					{endpoints === null ? (
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.places.settings.settings_unavailable")}
						</Text>
					) : summary === null && loadFailed ? (
						<>
							<Text
								accessibilityLiveRegion="polite"
								className="text-body-sm text-danger"
							>
								{t("mobile.places.settings.load_failed")}
							</Text>
							<View className="flex-row">
								<Button
									testID={CONTROL.locationSettingsRetry}
									label={t("mobile.places.retry")}
									variant="outline"
									size="sm"
									onPress={() => void refresh()}
								/>
							</View>
						</>
					) : summary === null ? (
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.places.settings.loading")}
						</Text>
					) : view.privacyAccess === "deny" ? (
						<Text className="text-body-sm text-warning">
							{t("mobile.places.settings.blocked")}
						</Text>
					) : revokedDone ? (
						<Text className="text-body-sm text-success">
							{t("mobile.places.settings.revoked_done")}
						</Text>
					) : view.rememberedOnThisDevice ? (
						<Text className="text-body-sm text-ink">
							{t("mobile.places.settings.remembered")}
						</Text>
					) : (
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.places.settings.not_remembered")}
						</Text>
					)}
					{failureKind === "revoke" ? (
						<Text
							accessibilityLiveRegion="polite"
							className="text-body-sm text-danger"
						>
							{t("mobile.places.settings.revoke_failed")}
						</Text>
					) : null}
					{failureKind === "block" ? (
						<Text
							accessibilityLiveRegion="polite"
							className="text-body-sm text-danger"
						>
							{t("mobile.places.settings.block_failed")}
						</Text>
					) : null}
					{loadFailed && summary !== null ? (
						<Text
							accessibilityLiveRegion="polite"
							className="text-body-sm text-danger"
						>
							{t("mobile.places.settings.load_failed")}
						</Text>
					) : null}
					<Text className="text-meta text-ink-muted">
						{t("mobile.places.settings.revoke_help")}
					</Text>
				</View>

				{/* Per-device revoke + hard block/allow (S-2). */}
				<View className="gap-1.5">
					<View className="flex-row flex-wrap gap-2">
						<Button
							testID={CONTROL.locationSettingsRevoke}
							label={t("mobile.places.settings.revoke")}
							variant="outline"
							size="md"
							disabled={controlsDisabled}
							onPress={onRevokeDevice}
						/>
						{view.privacyAccess === "deny" ? (
							<Button
								testID={CONTROL.locationSettingsAllowRequests}
								label={t("mobile.places.settings.allow_requests")}
								variant="primary"
								size="md"
								disabled={controlsDisabled}
								onPress={onAllowRequests}
							/>
						) : (
							<Button
								testID={CONTROL.locationSettingsBlockRequests}
								label={t("mobile.places.settings.block_requests")}
								variant="danger"
								size="md"
								disabled={controlsDisabled}
								onPress={onBlockAll}
							/>
						)}
					</View>
					{/* N6: `block_help` warns that Allow clears remembered approvals
					 *  on all devices — show it in `deny` where Allow is displayed! */}
					<Text className="text-meta text-ink-muted">
						{t("mobile.places.settings.block_help")}
					</Text>
				</View>

				{/* Per-device approximate network switch (C4/C5). */}
				<View className="gap-1">
					<SwitchRow
						testID={CONTROL.locationSettingsNetworkApprox}
						label={t("mobile.places.settings.network_approx")}
						hint={t("mobile.places.settings.network_approx_help")}
						value={summary !== null && view.networkApprox}
						disabled={controlsDisabled}
						onChange={(next) =>
							void runMutation(
								(ep, opts) =>
									ep.updateLocationConsent(
										{ action: "set_network_approx", enabled: next },
										opts,
									),
								"change",
							)
						}
					/>
				</View>

				{/* Precision house Segmented radio group (D9) with tight helper binding (N3). */}
				<View className="gap-1.5">
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.places.settings.precision")}
					</Text>
					<Segmented<LocationPrecision>
						label={t("mobile.places.settings.precision")}
						testID={CONTROL.locationSettingsPrecisionGroup}
						value={view.precision}
						disabled={controlsDisabled}
						options={[
							{
								value: "coarse",
								label: t("mobile.places.settings.precision_coarse"),
								testID: CONTROL.locationSettingsPrecisionCoarse,
							},
							{
								value: "balanced",
								label: t("mobile.places.settings.precision_balanced"),
								testID: CONTROL.locationSettingsPrecisionBalanced,
							},
							{
								value: "precise",
								label: t("mobile.places.settings.precision_precise"),
								testID: CONTROL.locationSettingsPrecisionPrecise,
							},
						]}
						onChange={(next) => {
							if (next === view.precision) return;
							void runMutation(
								(ep, opts) =>
									ep.updateLocationConsent(
										{ action: "set_precision", precision: next },
										opts,
									),
								"change",
							);
						}}
					/>
					<Text className="text-meta text-ink-muted">
						{t("mobile.places.settings.precision_help")}
					</Text>
				</View>

				{failureKind === "change" ? (
					<Text
						accessibilityLiveRegion="polite"
						className="text-body-sm text-danger"
					>
						{t("mobile.places.settings.change_failed")}
					</Text>
				) : null}

				{/* OS app settings button + helper tightly bound below (N3/C10). */}
				<View className="mt-1 gap-1">
					<Button
						testID={CONTROL.locationSettingsOsSettings}
						label={t("mobile.places.settings.os_settings")}
						variant="outline"
						size="md"
						onPress={() => {
							void Linking.openSettings().catch(() => undefined);
						}}
					/>
					<Text className="text-meta text-ink-muted">
						{t("mobile.places.settings.os_settings_help")}
					</Text>
				</View>
			</View>
		</View>
	);
};
