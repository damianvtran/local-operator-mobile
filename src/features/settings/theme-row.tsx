import { useRouter } from "expo-router";
import { ChevronLeft, ChevronRight } from "lucide-react-native";
import { Pressable, Text, View } from "react-native";

import { t } from "@/i18n";
import { CONTROL, ROLE } from "@/ui/a11y";
import { useTheme, useTokenColor } from "@/ui/appearance";
import { useIsRTL } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";

/**
 * Settings → Appearance's entry to the Theme picker: `Theme   Dracula ›`, with
 * a swatch of the palette that is painting now (decision record
 * `mobile-design-direction.md` § 5, "Entry").
 *
 * A separate module so the shared Settings screen gains one line rather than a
 * component: that file is edited by several streams at once.
 */
export const ThemeRow = () => {
	const router = useRouter();
	const { active } = useTheme();
	const chevron = useTokenColor("ink-dim");
	const rtl = useIsRTL();
	return (
		<Pressable
			testID={CONTROL.settingsThemeRow}
			accessibilityRole={ROLE.button}
			accessibilityLabel={t("mobile.settings.theme.row_label", {
				name: active.name,
			})}
			onPress={() => router.push("/theme")}
			className="flex-row flex-wrap content-center items-center gap-x-3 gap-y-1 rounded-sm border border-border-control bg-surface px-3 py-1.5"
			style={{ minHeight: TOUCH_FLOOR }}
		>
			{/* Keep both flex bases intrinsic: flex-1 made the title measure as zero,
			 *  so even a one-letter column looked like a fit. Wrap the value as a
			 *  unit first; only a name wider than its own line needs to break. */}
			<Text className="min-w-0 shrink text-label text-ink">
				{t("mobile.settings.theme.title")}
			</Text>
			<View className="ms-auto min-w-0 shrink flex-row items-center gap-3">
				<View
					className="h-5 w-5 shrink-0 items-center justify-center rounded-full border border-hairline"
					style={{ backgroundColor: active.colors.canvas }}
				>
					<View
						className="h-2.5 w-2.5 rounded-full"
						style={{ backgroundColor: active.colors.accent }}
					/>
				</View>
				<Text className="min-w-0 shrink text-body-sm text-ink-muted">
					{active.name}
				</Text>
				<View className="shrink-0">
					{rtl ? (
						<ChevronLeft size={18} color={chevron} />
					) : (
						<ChevronRight size={18} color={chevron} />
					)}
				</View>
			</View>
		</Pressable>
	);
};
