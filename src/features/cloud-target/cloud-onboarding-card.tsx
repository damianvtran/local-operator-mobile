/**
 * Gentle, dismissible optional card on zero-computer Radient Cloud Home
 * (RFC §7.3 item 4 L455, copy 3h).
 *
 * Shown ONLY on zero-paired-computer Home when cloud is available and the user
 * has not dismissed it. Non-blocking: never hides `HomeSplash`, composer or
 * cloud Send. `[×]` icon button and `Not now` both persist
 * `cloud.connectComputerCard.dismissed`; `[Connect a computer]` opens `/tunnels`.
 */

import { useRouter } from "expo-router";
import { X } from "lucide-react-native";
import { Text, View } from "react-native";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";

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
			className="mx-4 mb-3 gap-3 rounded-md border border-border-control bg-surface px-3 py-3"
			testID={SURFACE.cloudOnboardingCard}
		>
			<View className="flex-row items-center justify-between gap-2">
				<Text
					accessibilityRole="header"
					className="min-w-0 flex-1 text-body font-semibold text-ink"
				>
					{t("mobile.cloud_session.onboarding.local_title")}
				</Text>
				<IconButton
					size={20}
					accessibilityLabel={t(
						"mobile.cloud_session.onboarding.dismiss_label",
					)}
					icon={({ color, size }) => <X color={color} size={size} />}
					onPress={onDismiss}
					testID={CONTROL.cloudOnboardingDismissX}
				/>
			</View>
			<Text className="text-body-sm text-ink-muted">
				{t("mobile.cloud_session.onboarding.local_body")}
			</Text>
			<View className="flex-row flex-wrap items-center gap-3 pt-1">
				<Button
					size="sm"
					variant="outline"
					label={t("mobile.cloud_session.onboarding.connect_cta")}
					onPress={() => {
						router.push("/tunnels");
					}}
					testID={CONTROL.cloudOnboardingConnect}
				/>
				<Button
					size="sm"
					variant="quiet"
					label={t("mobile.cloud_session.onboarding.dismiss")}
					onPress={onDismiss}
					testID={CONTROL.cloudOnboardingDismiss}
				/>
			</View>
		</View>
	);
}
