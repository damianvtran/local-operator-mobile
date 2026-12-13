import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useState,
	useSyncExternalStore,
} from "react";
import { Pressable, Text, View } from "react-native";
import {
	checkLiveTeamSwitch,
	type LiveTeamOwner,
	liveTeamOwnerKey,
	liveTeamSwitchState,
	subscribeLiveTeamSwitch,
	switchLiveTeam,
	type TeamChoice,
	teamArgs,
} from "@/features/session/live-team";
import { t } from "@/i18n";
import { CONTROL, ROLE, state } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { Input } from "@/ui/components/input";
import { Sheet } from "@/ui/components/sheet";

export function useLiveTeamPicker(owner: LiveTeamOwner | null) {
	// The opening belongs to exactly this visit's client and owner scope.
	const [opened, setOpened] = useState<{
		owner: LiveTeamOwner;
		visible: boolean;
	} | null>(null);
	const key = owner && liveTeamOwnerKey(owner);
	const current =
		owner !== null &&
		opened !== null &&
		opened.owner.client === owner.client &&
		liveTeamOwnerKey(opened.owner) === key;
	// Read back on either surface even with the sheet closed or after reopening.
	const client = owner?.client;
	const subscribe = useCallback(
		(listener: () => void) =>
			client && key ? subscribeLiveTeamSwitch(client, key, listener) : () => {},
		[client, key],
	);
	const getChange = useCallback(
		() => (client && key ? liveTeamSwitchState(client, key) : null),
		[client, key],
	);
	const change = useSyncExternalStore(subscribe, getChange, getChange);
	useLayoutEffect(() => {
		if (owner && change?.kind === "waiting") checkLiveTeamSwitch(owner);
	}, [owner, change]);
	useLayoutEffect(() => {
		// A reconnect to the same owner is not a new user press.
		if (!current) setOpened(null);
	}, [current]);
	const title = t("mobile.session.live_team.title");
	return {
		visible: current && opened?.visible === true,
		row: !owner
			? null
			: {
					label: title,
					value: owner.frame.team || t("mobile.session.live_team.none"),
					disabled: false,
					onPress: () => {
						if (owner.read()) setOpened({ owner, visible: true });
					},
				},
		sheet:
			current && opened ? (
				<LiveTeamSheet
					key={key}
					owner={owner}
					change={change}
					visible={opened.visible}
					onClose={() =>
						setOpened((held) => held && { ...held, visible: false })
					}
				/>
			) : null,
	};
}

function LiveTeamSheet({
	owner,
	change,
	visible,
	onClose,
}: {
	owner: LiveTeamOwner;
	change: ReturnType<typeof liveTeamSwitchState>;
	visible: boolean;
	onClose: () => void;
}) {
	const [teams, setTeams] = useState<readonly TeamChoice[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [query, setQuery] = useState("");
	const client = owner.client;
	useEffect(() => {
		void attempt; // Retry is a new catalogue read, not a re-send.
		let current = true;
		setFailed(false);
		void client
			.startTargets()
			.then((roster) => {
				if (!current) return;
				if (roster.degraded) {
					setFailed(true);
					return;
				}
				setTeams(roster.teams.filter((team) => teamArgs(team.name) !== null));
			})
			.catch(() => {
				if (current) setFailed(true);
			});
		return () => {
			current = false;
		};
	}, [client, attempt]);

	const select = (choice: string | null) =>
		switchLiveTeam(owner, choice, teams ?? []);
	const selected = owner.frame.team;
	const waiting = change?.kind === "waiting";
	const sending = change?.kind === "sending";
	const filtered = (teams ?? []).filter((team) =>
		`${team.label ?? ""} ${team.name}`
			.toLocaleLowerCase()
			.includes(query.trim().toLocaleLowerCase()),
	);
	const row = (choice: string | null, label: string) => {
		const checked = (choice ?? "") === selected;
		/* Only this owner's own in-flight switch greys the rows — the desktop
		 *  header's parity. A running turn does not: the owner applies a team at
		 *  its next inference boundary (`live-team.ts`, `TeamFrame`). */
		const disabled = sending || waiting || checked;
		return (
			<Pressable
				key={choice ?? ""}
				accessibilityRole={ROLE.button}
				accessibilityLabel={label}
				accessibilityState={state({ selected: checked, disabled })}
				disabled={disabled}
				onPress={() => void select(choice)}
				className="min-h-12 flex-row items-center gap-3 px-3 py-1.5"
			>
				<Text
					className={
						disabled && !checked
							? "min-w-0 flex-1 text-body-sm text-ink-disabled"
							: "min-w-0 flex-1 text-body-sm text-ink"
					}
				>
					{label}
				</Text>
				{checked ? (
					<Text className="shrink-0 text-accent" aria-hidden>
						✓
					</Text>
				) : null}
			</Pressable>
		);
	};
	const retry = t("mobile.computers.retry");
	return (
		<Sheet
			visible={visible}
			onClose={onClose}
			title={t("mobile.session.live_team.title")}
			returnFocusTestID={CONTROL.composerContext}
			pinned={
				teams && teams.length > 0 ? (
					<View className="px-3 pb-2">
						<Input
							testID={CONTROL.liveTeamSearch}
							label={t("mobile.session.live_team.search")}
							value={query}
							onChangeText={setQuery}
							autoCapitalize="none"
						/>
					</View>
				) : undefined
			}
		>
			<View className="gap-2">
				{waiting ? (
					<View className="px-3">
						<Alert
							severity="info"
							action={{
								label: t("mobile.computers.setup.check_again"),
								testID: CONTROL.liveTeamCheckAgain,
								onPress: () => checkLiveTeamSwitch(owner, true),
							}}
						>
							{t("mobile.session.live_team.waiting")}
						</Alert>
					</View>
				) : sending ? (
					<Text
						className="px-3 text-meta text-ink-muted"
						accessibilityLiveRegion="polite"
					>
						{t("mobile.session.live_team.sending")}
					</Text>
				) : null}
				{change?.kind === "failed" ? (
					<View className="px-3">
						<Alert
							severity="warning"
							action={
								(change.choice ?? "") === selected
									? undefined
									: {
											label: retry,
											testID: CONTROL.liveTeamRetryChange,
											onPress: () => void select(change.choice),
										}
							}
						>
							{change.detail}
						</Alert>
					</View>
				) : null}
				{row(null, t("mobile.session.live_team.none"))}
				{selected && !(teams ?? []).some((team) => team.name === selected)
					? row(selected, selected)
					: null}
				{filtered.map(({ name, label }) => row(name, label || name))}
				{failed ? (
					<View className="px-3">
						<Alert
							severity="warning"
							action={{
								label: retry,
								testID: CONTROL.liveTeamRetryCatalogue,
								onPress: () => setAttempt((value) => value + 1),
							}}
						>
							{t("mobile.session.live_team.catalogue_failed")}
						</Alert>
					</View>
				) : null}
				{teams === null && !failed ? (
					<Text className="px-3 text-meta text-ink-muted">
						{t("mobile.home.picker.loading")}
					</Text>
				) : null}
				{teams !== null && filtered.length === 0 ? (
					<Text className="px-3 text-meta text-ink-muted">
						{t("mobile.session.live_team.no_matches")}
					</Text>
				) : null}
			</View>
		</Sheet>
	);
}
