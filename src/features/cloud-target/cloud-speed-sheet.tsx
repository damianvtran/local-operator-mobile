/**
 * Commit-on-tap Radient Cloud speed sheet (`Cheaper` / `Faster`) with server-rate
 * sublines and minimum-billing note (RFC §7.3 item 5 / copy 3i/3j).
 *
 * Reused for: Home `[Faster ▾]` speed chip, session speed menu and `Start new chat
 * with {speed}`. Selecting a row commits immediately and closes the sheet — no
 * Apply button. Rate lines render ONLY when server `price_usd_per_hour` is present
 * (never `$0.00/hr` placeholder).
 */

import { Text, View } from "react-native";
import type { CloudComputeMode } from "@/connection/cloud-client";
import { t } from "@/i18n";
import { Button } from "@/ui/components/button";
import { Sheet } from "@/ui/components/sheet";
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
	const options: Array<{
		id: CloudComputeMode;
		title: string;
		desc: string;
		rate: string | null;
	}> = [
		{
			id: "cheap",
			title: t("mobile.cloud_session.tier.cheaper_title"),
			desc: t("mobile.cloud_session.tier.cheaper_desc"),
			rate: (() => {
				const p = rateLineParams(capacity, "cheap");
				return p === null
					? null
					: t("mobile.cloud_session.tier.cheaper_rate", { rate: p.rate });
			})(),
		},
		{
			id: "fast",
			title: t("mobile.cloud_session.tier.faster_title"),
			desc: t("mobile.cloud_session.tier.faster_desc"),
			rate: (() => {
				const p = rateLineParams(capacity, "fast");
				return p === null
					? null
					: t("mobile.cloud_session.tier.faster_rate", { rate: p.rate });
			})(),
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
					return (
						<View
							key={option.id}
							className="gap-1 rounded-md border border-border-control px-3 py-2"
						>
							<Button
								variant={selected ? "primary" : "outline"}
								label={option.title}
								onPress={() => {
									onSelect(option.id);
									onClose();
								}}
								testID={`cloud-speed-${option.id}`}
							/>
							<Text className="text-body-sm text-ink-muted">{option.desc}</Text>
							{option.rate !== null ? (
								<Text className="text-meta text-ink-dim">{option.rate}</Text>
							) : null}
						</View>
					);
				})}
				<Text className="pt-1 text-meta text-ink-dim">
					{t("mobile.cloud_session.tier.billing_note")}
				</Text>
			</View>
		</Sheet>
	);
}
