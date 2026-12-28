/**
 * Cloud workspace picker for Home cloud drafts (RFC §7.3 item 4 / P8 scope:
 * `[Cloud workspace]` chip opens `CloudWorkspacePicker` — empty workspace or
 * clone a public repository). Uses existing §7.4 `workspace.*` keys and never
 * touches local folder pickers or local paths.
 *
 * `repo_url` on P3 create must be HTTPS without embedded credentials
 * (`user:pass@` is refused 400): `normalizeCloudRepoUrl` converts bare
 * `owner/repo` to `https://github.com/owner/repo` and validates HTTPS + no userinfo.
 */

import { Check } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Button } from "@/ui/components/button";
import { Sheet } from "@/ui/components/sheet";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";
import { normalizeCloudRepoUrl } from "./cloud-capacity";

export { normalizeCloudRepoUrl };

export function CloudWorkspaceSheet({
	visible,
	onClose,
	repoUrl,
	onSelect,
}: {
	visible: boolean;
	onClose: () => void;
	repoUrl: string | null;
	onSelect: (next: { repoUrl: string | null }) => void;
}) {
	const accentInk = useTokenColor("accent");
	const mutedInk = useTokenColor("ink-muted");
	const [cloneOpen, setCloneOpen] = useState(repoUrl !== null);
	const [input, setInput] = useState(repoUrl ?? "");

	useEffect(() => {
		if (visible) {
			setCloneOpen(repoUrl !== null);
			setInput(repoUrl ?? "");
		}
	}, [visible, repoUrl]);

	const normalized = normalizeCloudRepoUrl(input);

	return (
		<Sheet
			visible={visible}
			onClose={onClose}
			title={t("mobile.cloud_session.workspace.label")}
		>
			<View className="gap-2 pb-4" testID={SURFACE.cloudWorkspaceSheet}>
				<Pressable
					accessibilityRole="radio"
					accessibilityState={{ checked: repoUrl === null && !cloneOpen }}
					onPress={() => {
						setCloneOpen(false);
						onSelect({ repoUrl: null });
						onClose();
					}}
					testID={CONTROL.cloudWorkspaceEmpty}
					style={{ minHeight: TOUCH_FLOOR }}
				>
					{({ pressed }) => (
						<View
							className={cx(
								"flex-row items-center justify-between gap-3 rounded-md px-3 py-3",
								repoUrl === null && !cloneOpen
									? "bg-row-selected"
									: pressed
										? "bg-row-hover"
										: "bg-transparent",
							)}
						>
							<Text className="min-w-0 flex-1 text-body font-medium text-ink">
								{t("mobile.cloud_session.workspace.empty")}
							</Text>
							{repoUrl === null && !cloneOpen ? (
								<Check size={20} color={accentInk} aria-hidden />
							) : null}
						</View>
					)}
				</Pressable>

				<Pressable
					accessibilityRole="button"
					accessibilityState={{ expanded: cloneOpen }}
					onPress={() => setCloneOpen((open) => !open)}
					testID={CONTROL.cloudWorkspaceClone}
					style={{ minHeight: TOUCH_FLOOR }}
				>
					{({ pressed }) => (
						<View
							className={cx(
								"flex-row items-center justify-between gap-3 rounded-md px-3 py-3",
								cloneOpen
									? "bg-row-selected"
									: pressed
										? "bg-row-hover"
										: "bg-transparent",
							)}
						>
							<Text className="min-w-0 flex-1 text-body font-medium text-ink">
								{t("mobile.cloud_session.workspace.clone")}
							</Text>
						</View>
					)}
				</Pressable>

				{cloneOpen ? (
					<View className="gap-2 px-3 pb-2 pt-1">
						<TextInput
							value={input}
							onChangeText={setInput}
							autoCapitalize="none"
							autoCorrect={false}
							keyboardType="url"
							accessibilityLabel={t("mobile.cloud_session.workspace.clone")}
							placeholder={t("mobile.cloud_session.workspace.repo_placeholder")}
							placeholderTextColor={mutedInk}
							className="rounded-md border border-border-control bg-surface px-3 py-2 text-body-sm text-ink"
							style={{ minHeight: TOUCH_FLOOR }}
							testID={CONTROL.cloudWorkspaceRepoInput}
						/>
						<View className="flex-row justify-end">
							<Button
								size="sm"
								variant="primary"
								disabled={normalized === null}
								label={t("mobile.common.save")}
								onPress={() => {
									if (normalized === null) return;
									onSelect({ repoUrl: normalized });
									onClose();
								}}
								testID={CONTROL.cloudWorkspaceSave}
							/>
						</View>
					</View>
				) : null}
			</View>
		</Sheet>
	);
}
