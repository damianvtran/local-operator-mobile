import {
	memo,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import { Pressable, Text, View } from "react-native";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import {
	checkLiveTeamSwitch,
	dismissLiveTeamFailure,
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
	/* t() reads the live catalogue but does not subscribe: the locale frame is
	 * what re-renders this hook when the copy behind the title/pill changes. */
	const language = useLocaleFrame();
	const title = t("mobile.session.live_team.title");
	/* These handlers are identity-stable for as long as their owner is: the row
	 * and the sheet element below are the memo boundary that keeps a session
	 * frame from re-rendering every team row. */
	const open = useCallback(() => {
		if (owner?.read()) setOpened({ owner, visible: true });
	}, [owner]);
	const close = useCallback(() => {
		setOpened((held) => held && { ...held, visible: false });
	}, []);
	/* Outside the closed sheet a refused switch must not be silent: surface its
	 *  detail on the host's composer error line (suppressed while the sheet draws
	 *  its own Alert). */
	const error =
		opened?.visible === true
			? null
			: change?.kind === "failed"
				? change.detail
				: null;
	const dismissError = useCallback(() => {
		if (owner) dismissLiveTeamFailure(owner);
	}, [owner]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `t()` reads the locale live, so a language frame must re-run the memo (it is not referenced in the callback)
	const row = useMemo(
		() =>
			!owner
				? null
				: {
						label: title,
						value: owner.frame.team || t("mobile.session.live_team.none"),
						disabled: false,
						onPress: open,
					},
		[owner, title, open, language],
	);
	/* The ELEMENT is memoised, not just the component: a screen frame recreates
	 * `<LiveTeamSheet>` every render, and React only skips the subtree when the
	 * element it receives is the same object. */
	const sheet = useMemo(
		() =>
			current && opened ? (
				<LiveTeamSheet
					key={key}
					owner={owner}
					change={change}
					visible={opened.visible}
					onClose={close}
				/>
			) : null,
		[current, opened, owner, key, change, close],
	);
	return {
		visible: current && opened?.visible === true,
		row,
		sheet,
		error,
		dismissError,
	};
}

type SelectTeam = (choice: string | null) => void;

/**
 * One team row. Memoised on the four facts it draws: a query keystroke that
 * keeps a row in the list does not reconcile its Pressable/Text hosts.
 * `onSelect` is the sheet's ONE useCallback — a per-render arrow here would
 * defeat the boundary again.
 */
const LiveTeamRow = memo(function LiveTeamRow({
	choice,
	label,
	checked,
	sending,
	waiting,
	onSelect,
}: {
	choice: string | null;
	label: string;
	checked: boolean;
	sending: boolean;
	waiting: boolean;
	onSelect: SelectTeam;
}) {
	/* Only this owner's own in-flight switch greys the rows — the desktop
	 *  header's parity. A running turn does not: the owner applies a team at
	 *  its next inference boundary (`live-team.ts`, `TeamFrame`). */
	const disabled = sending || waiting || checked;
	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={label}
			accessibilityState={state({ selected: checked, disabled })}
			disabled={disabled}
			onPress={() => onSelect(choice)}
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
});

const LiveTeamSheet = memo(function LiveTeamSheet({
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
	/* t() below reads the live catalogue but does not subscribe: this is the
	 * locale frame that must still repaint the sheet under its memo boundary. */
	useLocaleFrame();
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

	/* Close on select without waiting for relay ACK or SSE projection. The
	 *  module-scope `sending`/`waiting` latch in `live-team.ts` still guards
	 *  double-submit, and `useLiveTeamPicker`'s store subscription keeps tracking
	 *  and confirming the switch with the sheet closed. */
	const select = useCallback<SelectTeam>(
		(choice) => {
			onClose();
			void switchLiveTeam(owner, choice, teams ?? []);
		},
		[onClose, owner, teams],
	);
	const checkAgain = useCallback(
		() => checkLiveTeamSwitch(owner, true),
		[owner],
	);
	const retryCatalogue = useCallback(
		() => setAttempt((value) => value + 1),
		[],
	);
	const selected = owner.frame.team;
	const waiting = change?.kind === "waiting";
	const sending = change?.kind === "sending";
	const filtered = useMemo(() => {
		const needle = query.trim().toLocaleLowerCase();
		return (teams ?? []).filter((team) =>
			`${team.label ?? ""} ${team.name}`.toLocaleLowerCase().includes(needle),
		);
	}, [teams, query]);
	const row = (choice: string | null, label: string) => (
		<LiveTeamRow
			key={choice ?? ""}
			choice={choice}
			label={label}
			checked={(choice ?? "") === selected}
			sending={sending}
			waiting={waiting}
			onSelect={select}
		/>
	);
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
								onPress: checkAgain,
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
								onPress: retryCatalogue,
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
});
