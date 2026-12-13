import { useState } from "react";
import { Text, View } from "react-native";
import { t } from "@/i18n";
import type { BlockedPerson } from "@/team-bridge/blocks";
import { useTeamBridge, useTeamBridgeState } from "@/team-bridge/provider";
import { CONTROL, SURFACE, teamBridgeUnblockId } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { Sheet } from "@/ui/components/sheet";
import { useComposedDir } from "@/ui/direction";

export function BlockSheet({
	tenantId,
	person,
	onClose,
}: {
	tenantId: string;
	person?: BlockedPerson;
	onClose: () => void;
}) {
	const { actions } = useTeamBridge();
	const direction = useComposedDir();
	const viewer = useTeamBridgeState((s) => s.selfAccountId);
	const blocked = useTeamBridgeState((s) => s.blocked.get(tenantId));
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState(false);
	if (!viewer || !blocked) return null;
	const change = async (target: BlockedPerson, block: boolean) => {
		setBusy(target.accountId);
		setError(false);
		try {
			await actions.setBlocked(viewer, tenantId, target, block);
			if (block) onClose();
		} catch {
			setError(true);
		} finally {
			setBusy(null);
		}
	};
	return (
		<Sheet
			visible
			onClose={onClose}
			testID={SURFACE.blockSheet}
			titleDir={direction}
			title={
				person
					? t("mobile.safety.block.confirm", { person: person.label })
					: t("mobile.safety.block.manage")
			}
		>
			<View className="gap-3">
				<Text className="text-body text-ink">
					{t("mobile.safety.block.scope")}
				</Text>
				{error && (
					<Text accessibilityRole="alert" className="text-body-sm text-danger">
						{t("mobile.safety.block.error")}
					</Text>
				)}
				{person ? (
					<Button
						testID={CONTROL.blockConfirm}
						labelDir={direction}
						variant="outline"
						label={t("mobile.safety.block.confirm_action", {
							person: person.label,
						})}
						disabled={!!busy}
						loading={!!busy}
						onPress={() => void change(person, true)}
					/>
				) : blocked.length ? (
					blocked.map((item, index) => (
						<View
							key={item.accountId}
							className="gap-2 rounded-md bg-sunken p-3"
						>
							<Text className="text-label text-ink">{item.label}</Text>
							{/* Display names aren't unique, even within one organization. */}
							<Text selectable className="text-body-sm text-ink-muted">
								{item.accountId}
							</Text>
							<Button
								variant="outline"
								testID={teamBridgeUnblockId(index)}
								label={t("mobile.safety.block.unblock")}
								accessibilityLabel={`${t("mobile.safety.block.unblock")} · ${item.label}`}
								disabled={!!busy}
								loading={busy === item.accountId}
								onPress={() => void change(item, false)}
							/>
						</View>
					))
				) : (
					<Text className="text-body text-ink">
						{t("mobile.safety.block.empty")}
					</Text>
				)}
			</View>
		</Sheet>
	);
}

export function ManageBlocks({
	tenantId,
	primary = false,
}: {
	tenantId: string;
	primary?: boolean;
}) {
	const [open, setOpen] = useState(false);
	return (
		<View className={primary ? undefined : "px-4 py-2"}>
			<Button
				variant={primary ? "primary" : "quiet"}
				testID={CONTROL.blockManage}
				label={t("mobile.safety.block.manage")}
				onPress={() => setOpen(true)}
			/>
			{open && (
				<BlockSheet tenantId={tenantId} onClose={() => setOpen(false)} />
			)}
		</View>
	);
}
