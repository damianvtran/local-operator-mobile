import {
	InputAccessoryView,
	Keyboard,
	Pressable,
	Text,
	View,
} from "react-native";

import { t } from "@/i18n";
import { ROLE } from "@/ui/a11y";
import { TOUCH_FLOOR } from "@/ui/layout";

import { DONE_BAR_ID } from "./keyboard-done-bar-id";

/** A toolbar above the iOS keyboard with Done, because the Return key of the
 *  multi-line `Other` field adds a new line (spec §4) and the keyboard needs
 *  another way away. */
export const KeyboardDoneBar = () => (
	<InputAccessoryView nativeID={DONE_BAR_ID}>
		<View className="flex-row justify-end border-t border-hairline bg-surface px-2">
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={t("mobile.common.done")}
				onPress={() => Keyboard.dismiss()}
				style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
				className="items-center justify-center px-3"
			>
				<Text className="text-body font-medium text-accent">
					{t("mobile.common.done")}
				</Text>
			</Pressable>
		</View>
	</InputAccessoryView>
);
