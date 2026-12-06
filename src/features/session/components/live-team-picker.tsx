import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { relaySentence } from "@/features/session/connection-view";
import {
	type LiveTeamOwner,
	liveTeamCommand,
	type TeamChoice,
	teamArgs,
	teamReceiptAccepted,
} from "@/features/session/live-team";
import { t } from "@/i18n";
import { RelayError } from "@/relay";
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
	const current =
		owner !== null &&
		opened?.owner.scope === owner.scope &&
		opened.owner.client === owner.client;
	useLayoutEffect(() => {
		// A reconnect to the same owner is not a new user press.
		if (!current) setOpened(null);
	}, [current]);
	const title = t("mobile.session.live_team.title");
	return {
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
					key={JSON.stringify(owner.scope)}
					owner={owner}
					visible={opened.visible}
					onClose={() =>
						setOpened((held) => held && { ...held, visible: false })
					}
				/>
			) : null,
	};
}

type Switch =
	| { kind: "sending" | "waiting"; choice: string | null }
	| { kind: "failed"; choice: string | null; detail: string };

function LiveTeamSheet({
	owner,
	visible,
	onClose,
}: {
	owner: LiveTeamOwner;
	visible: boolean;
	onClose: () => void;
}) {
	const [teams, setTeams] = useState<readonly TeamChoice[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [query, setQuery] = useState("");
	const [change, setChange] = useState<Switch | null>(null);
	const intent = useRef<Switch | null>(null);
	const update = (next: Switch | null) => {
		intent.current = next;
		setChange(next);
	};
	const mounted = useRef(true);
	useLayoutEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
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

	const select = async (choice: string | null) => {
		const previous = intent.current;
		if (previous?.kind === "sending" || previous?.kind === "waiting") return;
		const request = liveTeamCommand(owner, choice, teams ?? []);
		if (request === null) return;
		update({ kind: "sending", choice });
		const fallback = t("mobile.session.live_team.failed");
		try {
			const ack = await request;
			if (!mounted.current) return;
			update(
				teamReceiptAccepted(ack)
					? { kind: "waiting", choice }
					: { kind: "failed", choice, detail: ack.detail || fallback },
			);
		} catch (error) {
			if (mounted.current)
				update({
					kind: "failed",
					choice,
					detail:
						(error instanceof RelayError ? relaySentence(error) : undefined) ??
						fallback,
				});
		}
	};

	const selected = owner.frame.team;
	const waiting =
		change?.kind === "waiting" && (change.choice ?? "") !== selected;
	const sending = change?.kind === "sending";
	useLayoutEffect(() => {
		if (
			change !== intent.current ||
			change?.kind !== "waiting" ||
			(change.choice ?? "") !== selected
		)
			return;
		intent.current = null;
		setChange(null);
	}, [selected, change]);
	const checkAgain = () => {
		const held = intent.current;
		const currentFrame = owner.read();
		if (held?.kind !== "waiting" || currentFrame === null) return;
		// A missing readback must not latch the picker forever. Check the same
		// live owner, then let the reader deliberately retry, never auto-resend.
		update(
			currentFrame.team === (held.choice ?? "")
				? null
				: {
						kind: "failed",
						choice: held.choice,
						detail: t("mobile.session.live_team.waiting"),
					},
		);
	};
	const filtered = (teams ?? []).filter((team) =>
		`${team.label ?? ""} ${team.name}`
			.toLocaleLowerCase()
			.includes(query.trim().toLocaleLowerCase()),
	);
	const row = (choice: string | null, label: string) => {
		const checked = (choice ?? "") === selected;
		const disabled = owner.frame.busy || sending || waiting || checked;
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
								onPress: checkAgain,
							}}
						>
							{t("mobile.session.live_team.waiting")}
						</Alert>
					</View>
				) : owner.frame.busy || sending ? (
					<Text
						className="px-3 text-meta text-ink-muted"
						accessibilityLiveRegion="polite"
					>
						{sending
							? t("mobile.session.live_team.sending")
							: t("mobile.session.live_team.busy")}
					</Text>
				) : null}
				{change?.kind === "failed" ? (
					<View className="px-3">
						<Alert
							severity="warning"
							action={
								owner.frame.busy || (change.choice ?? "") === selected
									? undefined
									: {
											label: retry,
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
