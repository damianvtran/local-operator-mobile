import { useState } from "react";
import { Text, View } from "react-native";
import { SwitchRow } from "@/features/sessions/sidebar-view-controls";
import { t } from "@/i18n";
import type { NotificationPreferences } from "@/notifications/notification-preferences";
import {
	accountRoutingChoiceId,
	CONTROL,
	REGION,
	switcherRowIds,
	teamBridgeOrganizationId,
} from "@/ui/a11y";
import { Button, SectionHeader, Segmented } from "@/ui/components";
import { useComposedDir } from "@/ui/direction";
import { organizationName, type Room, type SampleOrganization } from "./bridge";
import { SampleGuard, sampleGuard, type TeamComputer } from "./guard";

type Computer = TeamComputer | "home";
type Policy = "reset-soonest" | "headroom" | "fair";

export function useSampleAccess() {
	const [account, setAccount] = useState<"team" | "personal">("team");
	const [teamComputer, setComputer] = useState<TeamComputer>("laptop");
	const computer: Computer = account === "team" ? teamComputer : "home";
	const [tenant, setTenant] = useState<SampleOrganization>("sample-club");
	const [guard] = useState(sampleGuard);
	const [policies, setPolicies] = useState<Record<Computer, Policy>>({
		laptop: "reset-soonest",
		desktop: "reset-soonest",
		home: "reset-soonest",
	});
	// Like the phone's preferences, these follow the installation rather than
	// a server. Import only their shape: the real module owns persistent state.
	const [preferences, setPreferences] = useState<NotificationPreferences>({
		enabled: true,
		completions: true,
		askHaptic: true,
		errors: true,
		previews: true,
		teamBridge: true,
	});
	return {
		account,
		setAccount,
		computer,
		setComputer,
		tenant,
		setTenant,
		guard,
		policy: policies[computer],
		savePolicy: (policy: Policy) =>
			setPolicies((all) => ({ ...all, [computer]: policy })),
		preferences,
		setPreferences,
	};
}

export type SampleAccess = ReturnType<typeof useSampleAccess>;

export function OrganizationPicker({ access }: { access: SampleAccess }) {
	const label = t("mobile.team_bridge.list.organization");
	return (
		<View className="gap-2">
			<SectionHeader label={label} />
			<Segmented
				label={label}
				testID={CONTROL.teamBridgeOrgSwitcher}
				value={access.tenant}
				onChange={access.setTenant}
				options={(["sample-club", "sample-studio"] as const).map((value) => ({
					value,
					label: organizationName(value),
					testID: teamBridgeOrganizationId(value),
				}))}
			/>
		</View>
	);
}

function SampleRouting({ access }: { access: SampleAccess }) {
	// The real choices come from the selected host, not this phone. Mirror the
	// three example policies, not its credentials, quotas or dispatch logic.
	const [draft, setDraft] = useState(access.policy);
	const [saved, setSaved] = useState(false);
	const dirty = draft !== access.policy;
	const label = t("mobile.account_routing.title");
	return (
		<View className="gap-2">
			<SectionHeader label={label} />
			<Text className="text-body-sm text-ink-muted">
				{t("mobile.sample.routing.help", {
					computer: t(`mobile.sample.${access.computer}`),
				})}
			</Text>
			<Segmented<Policy>
				label={label}
				testID={CONTROL.settingsAccountRoutingGroup}
				value={draft}
				onChange={(choice) => {
					setDraft(choice);
					setSaved(false);
				}}
				options={[
					{
						value: "reset-soonest",
						label: t("mobile.sample.routing.reset"),
						testID: accountRoutingChoiceId("reset-soonest"),
					},
					{
						value: "headroom",
						label: t("mobile.sample.routing.headroom"),
						testID: accountRoutingChoiceId("headroom"),
					},
					{
						value: "fair",
						label: t("mobile.sample.routing.fair"),
						testID: accountRoutingChoiceId("fair"),
					},
				]}
			/>
			<Button
				label={t("mobile.account_routing.save")}
				disabled={!dirty}
				variant="outline"
				testID={CONTROL.settingsAccountRoutingSave}
				onPress={() => {
					access.savePolicy(draft);
					setSaved(true);
				}}
			/>
			{dirty || saved ? (
				<Text
					className="text-body-sm text-ink-muted"
					accessibilityLiveRegion="polite"
				>
					{t(
						dirty
							? "mobile.account_routing.unsaved"
							: "mobile.sample.routing.saved",
					)}
				</Text>
			) : null}
		</View>
	);
}

function SampleNotifications({
	access,
	rooms,
}: {
	access: SampleAccess;
	rooms: Room[];
}) {
	const { preferences: prefs, setPreferences } = access;
	const team = access.account === "team";
	const row = (
		key: keyof NotificationPreferences,
		label: string,
		testID: string,
	) => (
		<SwitchRow
			label={label}
			testID={testID}
			value={prefs[key]}
			onChange={(value) =>
				setPreferences((prev) => ({ ...prev, [key]: value }))
			}
		/>
	);
	// A plain message (not a mention) demonstrates how the global switch
	// combines with the current organization's per-conversation bell choices.
	const room = rooms.find(
		({ conversation }) => (conversation.notify ?? "all") === "all",
	);
	const examples: string[] = [];
	if (prefs.enabled) {
		if (prefs.completions)
			examples.push(
				prefs.previews
					? `${t("mobile.notifications.preferences.completions")} · ${t("mobile.sample.kit")}`
					: t("mobile.notifications.preferences.completions"),
			);
		if (prefs.errors)
			examples.push(
				prefs.previews
					? `${t("mobile.notifications.preferences.errors")} · ${t("mobile.sample.check")}`
					: t("mobile.notifications.preferences.errors"),
			);
		if (team && prefs.teamBridge && room)
			examples.push(
				`${t("mobile.team_bridge.title")} · ${room.conversation.name}`,
			);
	}
	return (
		<View className="gap-2">
			<SectionHeader label={t("mobile.settings.section.notifications")} />
			<Text className="text-body-sm text-ink-muted">
				{t("mobile.sample.notifications")}
			</Text>
			<View>
				{row(
					"enabled",
					t("mobile.notifications.preferences.master"),
					CONTROL.settingsNotificationsMaster,
				)}
				{prefs.enabled ? (
					<>
						<SectionHeader
							label={t("mobile.notifications.preferences.agent_heading")}
						/>
						{row(
							"completions",
							t("mobile.notifications.preferences.completions"),
							CONTROL.settingsNotificationsCompletions,
						)}
						{row(
							"errors",
							t("mobile.notifications.preferences.errors"),
							CONTROL.settingsNotificationsErrors,
						)}
						{row(
							"previews",
							t("mobile.notifications.preferences.previews"),
							CONTROL.settingsNotificationsPreviews,
						)}
						{team ? (
							<View className="mt-4 gap-1">
								<SectionHeader
									label={t("mobile.notifications.preferences.bridge_heading")}
								/>
								{row(
									"teamBridge",
									t("mobile.notifications.preferences.team_bridge"),
									CONTROL.settingsNotificationsTeamBridge,
								)}
							</View>
						) : null}
					</>
				) : null}
			</View>
			<Text
				className="rounded-md bg-elevated p-3 text-body-sm text-ink"
				accessibilityLiveRegion="polite"
			>
				{examples.join("\n") || t("mobile.sample.no_notifications")}
			</Text>
		</View>
	);
}

export function SampleAccessSettings({
	access,
	rooms,
}: {
	access: SampleAccess;
	rooms: Room[];
}) {
	const { account, computer, tenant } = access;
	const dir = useComposedDir();
	return (
		<View className="gap-4">
			<View className="gap-2">
				<SectionHeader label={t("mobile.sample.account")} />
				<Segmented<"team" | "personal">
					label={t("mobile.sample.account")}
					testID={CONTROL.settingsAccountTitle}
					value={account}
					onChange={access.setAccount}
					options={[
						{
							value: "team",
							label: t("mobile.sample.team"),
							testID: switcherRowIds("sample-team").row,
						},
						{
							value: "personal",
							label: t("mobile.sample.personal"),
							testID: switcherRowIds("sample-personal").row,
						},
					]}
				/>
			</View>
			<View className="gap-2">
				<SectionHeader label={t("mobile.settings.connection.computers")} />
				{computer === "home" ? (
					<Text className="text-body text-ink">{t("mobile.sample.home")}</Text>
				) : (
					<Segmented<TeamComputer>
						label={t("mobile.settings.connection.computers")}
						testID={REGION.computersList}
						value={computer}
						onChange={access.setComputer}
						options={(["laptop", "desktop"] as const).map((value) => ({
							value,
							label: t(`mobile.sample.${value}`),
							testID: switcherRowIds(`sample-${value}`).row,
						}))}
					/>
				)}
			</View>
			{account === "team" ? <OrganizationPicker access={access} /> : null}
			<View className="gap-2">
				<SectionHeader label={t("mobile.guard.screen_title")} labelDir={dir} />
				{computer === "home" ? (
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.sample.personal_limits")}
					</Text>
				) : (
					<SampleGuard
						key={`${computer}-${tenant}`}
						computer={computer}
						tenant={tenant}
						guard={access.guard}
					/>
				)}
			</View>
			<SampleRouting key={computer} access={access} />
			<SampleNotifications access={access} rooms={rooms} />
		</View>
	);
}
