import { useCallback, useEffect, useState } from "react";
import { Linking, Text, View } from "react-native";
import { useConnection } from "@/features/auth/connection-provider";
import { SwitchRow } from "@/features/sessions/sidebar-view-controls";
import { t } from "@/i18n";
import { locationConsentViewFromSummary } from "@/location/consent-model";
import { loadLocalIdentityFacts } from "@/location/local-identity";
import { setLocationDeviceIdentity } from "@/location/location-store";
import type { LocationPrecision } from "@/location/types";
import type { LocationConsentSummary, RelayEndpoints } from "@/relay";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { SectionHeader } from "@/ui/components/section-header";

type LocationEndpoints = Pick<
	RelayEndpoints,
	"locationConsent" | "updateLocationConsent" | "revokeLocationConsent"
>;

/**
 * Settings → Location controls:
 * - remembers Layer-1 status on THIS device (`GET /api/location-consent`);
 * - per-device `Revoke on this device` (`block_all: false` — never a hard block);
 * - explicit opt-in `Allow approximate network location` switch (with cellular/VPN note);
 * - default precision selector (`Coarse` / `Balanced` / `Precise`);
 * - OS location settings link (`Linking.openSettings()`).
 */
export const LocationSettingsSection = ({
	endpoints: injectedEndpoints,
}: {
	endpoints?: LocationEndpoints | null;
}) => {
	const connection = useConnection();
	const endpoints =
		injectedEndpoints !== undefined ? injectedEndpoints : connection.relay();

	const [summary, setSummary] = useState<LocationConsentSummary | null>(null);
	const [localIds, setLocalIds] = useState<{
		installId: string | null;
		pushDeviceId: string | null;
		operatorDeviceId: string | null;
	}>({ installId: null, pushDeviceId: null, operatorDeviceId: null });
	const [headers, setHeaders] = useState<Record<string, string>>({});
	const [loaded, setLoaded] = useState(false);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const [revokedNotice, setRevokedNotice] = useState(false);

	const refresh = useCallback(
		async (activeHeaders: Record<string, string>) => {
			if (endpoints === null) {
				setLoaded(true);
				return;
			}
			try {
				const next = await endpoints.locationConsent({
					headers: activeHeaders,
				});
				setSummary(next);
				setFailed(false);
				if (next.this_device_id) {
					setLocationDeviceIdentity(next.this_device_id, [
						activeHeaders["X-Lop-Device"] ?? "",
					]);
				}
			} catch {
				setFailed(true);
			} finally {
				setLoaded(true);
			}
		},
		[endpoints],
	);

	useEffect(() => {
		let cancelled = false;
		void loadLocalIdentityFacts().then((bundle) => {
			if (cancelled) return;
			setHeaders(bundle.deviceHeaders);
			setLocalIds({
				installId: bundle.identity.installId ?? null,
				pushDeviceId: bundle.identity.pushDeviceId ?? null,
				operatorDeviceId: bundle.identity.operatorDeviceId ?? null,
			});
			void refresh(bundle.deviceHeaders);
		});
		return () => {
			cancelled = true;
		};
	}, [refresh]);

	const runMutation = (work: () => Promise<unknown>) => {
		if (busy || endpoints === null) return;
		setBusy(true);
		setFailed(false);
		void work()
			.then(() => refresh(headers))
			.catch(() => setFailed(true))
			.finally(() => setBusy(false));
	};

	const view = locationConsentViewFromSummary(summary, localIds);

	const onRevoke = () => {
		if (endpoints === null || busy) return;
		setBusy(true);
		setFailed(false);
		void endpoints
			.revokeLocationConsent({ headers })
			.then(async () => {
				setRevokedNotice(true);
				await refresh(headers);
			})
			.catch(() => setFailed(true))
			.finally(() => setBusy(false));
	};

	const onPrecision = (precision: LocationPrecision) => {
		setRevokedNotice(false);
		runMutation(
			() =>
				endpoints?.updateLocationConsent(
					{ action: "set_precision", precision },
					{ headers },
				) ?? Promise.resolve(),
		);
	};

	return (
		<View className="gap-2">
			<SectionHeader label={t("mobile.places.settings.title")} />
			<View testID={SURFACE.locationSettings} className="gap-2">
				{!loaded ? (
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.places.settings.loading")}
					</Text>
				) : (
					<Text className="text-body-sm text-ink-muted">
						{view.rememberedOnThisDevice
							? t("mobile.places.settings.remembered")
							: t("mobile.places.settings.not_remembered")}
					</Text>
				)}
				{revokedNotice ? (
					<Text className="text-body-sm text-success">
						{t("mobile.places.settings.revoked_done")}
					</Text>
				) : null}

				<Button
					testID={CONTROL.locationSettingsRevoke}
					label={t("mobile.places.settings.revoke")}
					variant="outline"
					size="md"
					disabled={busy || endpoints === null}
					onPress={onRevoke}
				/>

				<SwitchRow
					label={t("mobile.places.settings.network_approx")}
					hint={t("mobile.places.settings.network_approx_help")}
					value={view.networkApprox}
					disabled={busy || endpoints === null}
					testID={CONTROL.locationSettingsNetworkApprox}
					onChange={(next) => {
						setRevokedNotice(false);
						runMutation(
							() =>
								endpoints?.updateLocationConsent(
									{ action: "set_network_approx", enabled: next },
									{ headers },
								) ?? Promise.resolve(),
						);
					}}
				/>

				<Text className="text-body-sm font-semibold text-ink">
					{t("mobile.places.settings.precision")}
				</Text>
				<View className="flex-row flex-wrap gap-2">
					<Button
						testID={CONTROL.locationSettingsPrecisionCoarse}
						label={t("mobile.places.settings.precision_coarse")}
						variant={view.precision === "coarse" ? "primary" : "outline"}
						selected={view.precision === "coarse"}
						size="md"
						disabled={busy || endpoints === null}
						onPress={() => onPrecision("coarse")}
					/>
					<Button
						testID={CONTROL.locationSettingsPrecisionBalanced}
						label={t("mobile.places.settings.precision_balanced")}
						variant={view.precision === "balanced" ? "primary" : "outline"}
						selected={view.precision === "balanced"}
						size="md"
						disabled={busy || endpoints === null}
						onPress={() => onPrecision("balanced")}
					/>
					<Button
						testID={CONTROL.locationSettingsPrecisionPrecise}
						label={t("mobile.places.settings.precision_precise")}
						variant={view.precision === "precise" ? "primary" : "outline"}
						selected={view.precision === "precise"}
						size="md"
						disabled={busy || endpoints === null}
						onPress={() => onPrecision("precise")}
					/>
				</View>

				<Button
					testID={CONTROL.locationSettingsOsSettings}
					label={t("mobile.places.settings.os_settings")}
					variant="outline"
					size="md"
					onPress={() => void Linking.openSettings().catch(() => undefined)}
				/>
				<Text className="text-body-sm text-ink-muted">
					{t("mobile.places.settings.os_settings_help")}
				</Text>
				{failed ? (
					<Text className="text-body-sm text-danger">
						{t("mobile.places.settings.load_failed")}
					</Text>
				) : null}
			</View>
		</View>
	);
};
