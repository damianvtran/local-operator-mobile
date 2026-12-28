/**
 * Commit-on-tap Radient Cloud speed sheet (`Cheaper` / `Faster`) with server-rate
 * sublines and minimum-billing note (RFC §7.3 item 2, §7.4 3b/3j-mobile).
 *
 * Reused for: Home `[Faster ▾]` speed chip, session speed menu and `Start new chat
 * with {speed}`. Selecting ANY part of a row commits immediately and closes the
 * sheet — no Apply button, no card-in-card button nesting. One radio row per
 * option (`accessibilityRole="radio"`, `accessibilityState.checked`, trailing
 * `Check` shape cue). Rate lines render ONLY when server `price_usd_per_hour` is
 * present (never `$0.00/hr` placeholder), at readable `text-body-sm`.
 */

import { Check } from "lucide-react-native";
import { Pressable, Text, View } from "react-native";
import type { CloudComputeMode } from "@/connection/cloud-client";
import { t } from "@/i18n";
import { cloudSpeedOptionId } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Sheet } from "@/ui/components/sheet";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";
import { type CloudCapacityFacts, rateLineParams } from "./cloud-capacity";

export function CloudSpeedSheet({
	visible,
	onClose,
	value,
	onSelect,
	capacity,
	title,
}: {
	visible: boolean;
	onClose: () => void;
	value: CloudComputeMode;
	onSelect: (mode: CloudComputeMode) => void;
	capacity: CloudCapacityFacts | null;
	title?: string;
}) {
	const accentInk = useTokenColor("accent");
	const cheapRateParams = rateLineParams(capacity, "cheap");
	const fastRateParams = rateLineParams(capacity, "fast");
	const options: Array<{
		id: CloudComputeMode;
		title: string;
		desc: string;
		rate?: string;
	}> = [
		{
			id: "cheap",
			title: t("mobile.cloud_session.tier.cheaper_title"),
			desc: t("mobile.cloud_session.tier.cheaper_desc"),
			rate:
				cheapRateParams === null
					? undefined
					: t("mobile.cloud_session.tier.cheaper_rate", {
							rate: cheapRateParams.rate,
						}),
		},
		{
			id: "fast",
			title: t("mobile.cloud_session.tier.faster_title"),
			desc: t("mobile.cloud_session.tier.faster_desc"),
			rate:
				fastRateParams === null
					? undefined
					: t("mobile.cloud_session.tier.faster_rate", {
							rate: fastRateParams.rate,
						}),
		},
	];

	return (
		<Sheet
			visible={visible}
			onClose={onClose}
			title={title ?? t("mobile.cloud_session.settings.compute_label")}
		>
			<View className="gap-2 pb-4">
				{options.map((option) => {
					const selected = value === option.id;
					const label =
						option.rate !== undefined
							? t("mobile.sidebar.row_label.join", {
									first: option.title,
									second: option.rate,
								})
							: option.title;
					return (
						<Pressable
							key={option.id}
							accessibilityRole="radio"
							accessibilityState={{ checked: selected }}
							accessibilityLabel={label}
							onPress={() => {
								onSelect(option.id);
								onClose();
							}}
							testID={cloudSpeedOptionId(option.id)}
							style={{ minHeight: TOUCH_FLOOR }}
						>
							{({ pressed }) => (
								<View
									className={cx(
										"flex-row items-start gap-3 rounded-md px-3 py-3",
										selected
											? "bg-row-selected"
											: pressed
												? "bg-row-hover"
												: "bg-transparent",
									)}
								>
									<View className="min-w-0 flex-1 gap-1">
										<Text className="text-body font-medium text-ink">
											{option.title}
										</Text>
										<Text className="text-body-sm text-ink-muted">
											{option.desc}
										</Text>
										{option.rate !== undefined ? (
											<Text className="text-body-sm font-medium text-ink">
												{option.rate}
											</Text>
										) : null}
									</View>
									<View
										className="w-6 items-center justify-center self-center"
										aria-hidden
									>
										{selected ? (
											<Check size={20} color={accentInk} strokeWidth={2.25} />
										) : null}
									</View>
								</View>
							)}
						</Pressable>
					);
				})}
				<Text className="px-3 pt-1 text-body-sm text-ink-muted">
					{t("mobile.cloud_session.tier.billing_note")}
				</Text>
			</View>
		</Sheet>
	);
}
