import * as WebBrowser from "expo-web-browser";
import { Pressable, Text } from "react-native";

import { t } from "@/i18n";
import { useUiStore } from "@/state/ui-store";
import { ROLE } from "@/ui/a11y";
import { TOUCH_FLOOR } from "@/ui/layout";

// Use the published store-listing URL. It is public and needs neither a
// Radient account nor a configured relay, even when opened from Welcome.
const PRIVACY_POLICY_URL = "https://radienthq.com/privacy-policy";

export function PrivacyPolicyLink({ testID }: { testID: string }) {
	const label = t("mobile.common.privacy_policy");
	const showToast = useUiStore((state) => state.showToast);

	return (
		<Pressable
			accessibilityRole={ROLE.link}
			accessibilityLabel={label}
			className="max-w-full justify-center"
			style={{ minHeight: TOUCH_FLOOR }}
			testID={testID}
			onPress={() => {
				// The platform browser keeps the reader's place in the app. Dismissing
				// it is normal; surface a retry only if the hand-off failed to open.
				void WebBrowser.openBrowserAsync(PRIVACY_POLICY_URL).catch(() =>
					showToast(t("mobile.common.try_again"), "danger"),
				);
			}}
		>
			<Text className="text-body-sm text-ink-muted underline">{label}</Text>
		</Pressable>
	);
}
