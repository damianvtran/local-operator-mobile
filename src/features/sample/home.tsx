import { Settings, SlidersHorizontal, SquarePen } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
	type WorkspaceDestination,
	WorkspaceFooterView,
	WorkspaceSearchRow,
} from "@/features/sessions/conversations-pane";
import { SwitchRow } from "@/features/sessions/sidebar-view-controls";
import { WorkspaceModeBar } from "@/features/sessions/workspace-mode-bar";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Button, IconButton, Sheet } from "@/ui/components";
import { sidebarFooterScrolls, useLayout } from "@/ui/layout";
import { LARGE_TEXT_SCALE } from "@/ui/text-scale";
import { useTextScale } from "@/ui/text-scale-provider";
import { sampleInboxTitle } from "./organize";

/** Both modes share the real drawer controls, but only the sample stack can
 * change screens. Reset takes the computer switcher's place in this workspace. */
export function SampleHome({
	bridge,
	onSwitch,
	unread,
	inboxCount,
	onOpen,
	onReset,
	children,
}: {
	bridge: boolean;
	onSwitch: () => void;
	unread: number;
	inboxCount: number;
	onOpen: (key: WorkspaceDestination | "settings") => void;
	onReset: () => void;
	children: ReactNode;
}) {
	const layout = useLayout();
	const insets = useSafeAreaInsets();
	const { effectiveScale } = useTextScale();
	const width = Math.min(
		layout.width - insets.left - insets.right,
		layout.measure ?? layout.width,
	);
	const scrollFooter = sidebarFooterScrolls(layout, {
		largeText: effectiveScale > LARGE_TEXT_SCALE,
		routes: 2,
	});
	const footer = (
		<WorkspaceFooterView
			hasInbox
			hasLibrary
			width={width}
			inboxCount={inboxCount}
			inboxLabel={inboxCount ? sampleInboxTitle(inboxCount) : undefined}
			onSelect={onOpen}
			testIDs={{
				inbox: CONTROL.sampleOpenInbox,
				past: CONTROL.sampleOpenPast,
				projects: CONTROL.sampleOpenProject,
				schedules: CONTROL.sampleOpenSchedules,
				library: CONTROL.sampleOpenLibrary,
			}}
		>
			<View className="min-w-0 flex-1 items-start">
				<Button
					label={t("mobile.sample.reset")}
					onPress={onReset}
					variant="quiet"
					testID={CONTROL.sampleReset}
				/>
			</View>
			<IconButton
				accessibilityLabel={t("relay.chrome.drawer.settings")}
				onPress={() => onOpen("settings")}
				icon={(props) => <Settings {...props} />}
				testID={CONTROL.sampleOpenSettings}
			/>
		</WorkspaceFooterView>
	);
	const mode = bridge ? "team-bridge" : "agents";
	return (
		<>
			<ScrollView className="flex-1" keyboardShouldPersistTaps="handled">
				<WorkspaceModeBar
					mode={mode}
					onSelectMode={(next) => {
						if (next !== mode) onSwitch();
					}}
					bridgeBadge={{
						count: unread,
						state: "ready",
						a11yLabel: t("mobile.team_bridge.navigation.entry", {
							count: unread,
						}),
					}}
					bridgeTestID={CONTROL.sampleOpenBridge}
					rememberFit={false}
				/>
				{children}
				{scrollFooter ? footer : null}
			</ScrollView>
			{scrollFooter ? null : footer}
		</>
	);
}

export function SampleSearch({
	query,
	setQuery,
	onNew,
	showEnded,
	onEnded,
}: {
	query: string;
	setQuery: (query: string) => void;
	onNew: () => void;
	showEnded: boolean;
	onEnded: (value: boolean) => void;
}) {
	const [options, setOptions] = useState(false);
	return (
		<>
			<WorkspaceSearchRow
				query={query}
				setQuery={setQuery}
				fieldTestID={CONTROL.sampleSearch}
			>
				<IconButton
					accessibilityLabel={t("mobile.chrome.new_chat")}
					onPress={onNew}
					icon={(props) => <SquarePen {...props} />}
					size={22}
					testID={CONTROL.sampleNew}
				/>
				<IconButton
					accessibilityLabel={t("mobile.sidebar.view_options")}
					onPress={() => setOptions(true)}
					icon={(props) => <SlidersHorizontal {...props} />}
					active={!showEnded}
					testID={CONTROL.sampleViewOptions}
				/>
			</WorkspaceSearchRow>
			<Text className="px-4 text-body-sm text-ink-muted">
				{t("mobile.sample.intro")}
			</Text>
			<Sheet
				visible={options}
				onClose={() => setOptions(false)}
				title={t("mobile.sidebar.view_options")}
				titleLines={2}
				returnFocusTestID={CONTROL.sampleViewOptions}
				testID={SURFACE.sampleViewSheet}
			>
				<SwitchRow
					label={t("mobile.sidebar.show_ended")}
					hint={t("mobile.sidebar.show_ended_hint")}
					value={showEnded}
					onChange={onEnded}
					testID={CONTROL.sampleShowEnded}
				/>
			</Sheet>
		</>
	);
}
