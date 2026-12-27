/**
 * Gentle, dismissible optional card on zero-computer Radient Cloud Home
 * (RFC §7.3 zero-device onboarding, copy 3h).
 *
 * Shown ONLY on zero-paired-computer Home when cloud is available and the user
 * has not dismissed it. Non-blocking: never hides `HomeSplash`, composer or
 * cloud Send. `[×]` and `Not now` both persist `cloud.connectComputerCard.dismissed`;
 * `[Connect a computer]` opens the `/tunnels` flow.
 */

import { useRouter } from "expo-router";
import { Text, View } from "react-native";
import { t } from "@/i18n";
import { Button } from "@/ui/components/button";

export function CloudOnboardingCard({
	visible,
	onDismiss,
}: {
	visible: boolean;
	onDismiss: () => void;
}) {
	const router = useRouter();
	if (!visible) return null;
	return (
		<View
			className="mx-4 mb-3 gap-2 rounded-md border border-border-control bg-surface px-3 py-3"
			testID="cloud-onboarding-card"
		>
			<View className="flex-row items-start justify-between gap-2">
				<Text
					accessibilityRole="header"
					className="flex-1 text-body font-semibold text-ink"
				>
					{t("mobile.cloud_session.onboarding.local_title")}
				</Text>
				<Button
					size="sm"
					variant="quiet"
					label={t("mobile.cloud_session.onboarding.dismiss_label")}
					onPress={onDismiss}
					testID="cloud-onboarding-dismiss-x"
				/>
			</View>
			<Text className="text-body-sm text-ink-muted">
				{t("mobile.cloud_session.onboarding.local_body")}
			</Text>
			<View className="flex-row flex-wrap items-center gap-2 pt-1">
				<Button
					size="sm"
					variant="outline"
					label={t("mobile.cloud_session.onboarding.connect_cta")}
					onPress={() => {
						router.push("/tunnels");
					}}
					testID="cloud-onboarding-connect"
				/>
				<Button
					size="sm"
					variant="quiet"
					label={t("mobile.cloud_session.onboarding.dismiss")}
					onPress={onDismiss}
					testID="cloud-onboarding-dismiss"
				/>
			</View>
		</View>
	);
}
