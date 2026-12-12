import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { BackHandler, Text, View } from "react-native";
import { t } from "@/i18n";
import { CONTROL, SCREEN, SURFACE, sampleSessionId } from "@/ui/a11y";
import {
	Button,
	Chip,
	Dialog,
	Input,
	ListRow,
	Screen,
	SectionHeader,
} from "@/ui/components";
import { BackButton } from "@/ui/components/back-button";
import { sampleRooms } from "./bridge";
import {
	SampleDocument,
	SampleInbox,
	SampleLibrary,
	SampleProject,
	SampleSchedule,
	SampleSettings,
	sampleAsset,
	sampleMilestones,
} from "./organize";
import { AgentResult, SampleConversation } from "./session";
import {
	blankSession,
	matchingSessions,
	models,
	type RunSettings,
	type SampleSession,
	sampleSessions,
} from "./sessions";
import { type ChatPage, SampleThread, TeamDirectory } from "./team";

const pageIds = {
	home: SCREEN.sampleHome,
	inbox: SCREEN.sampleInbox,
	past: SCREEN.samplePast,
	bridge: SCREEN.sampleBridge,
	project: SCREEN.sampleProject,
	library: SCREEN.sampleLibrary,
	document: SCREEN.sampleDocument,
	schedules: SCREEN.sampleSchedules,
	settings: SCREEN.sampleSettings,
	session: SCREEN.sampleSession,
	agent: SCREEN.sampleAgent,
	chat: SCREEN.sampleChat,
} as const;

type Page =
	| ChatPage
	| {
			kind:
				| "home"
				| "inbox"
				| "past"
				| "bridge"
				| "project"
				| "library"
				| "document"
				| "schedules"
				| "settings";
	  }
	| { kind: "session"; id: string }
	| { kind: "agent"; session: string; job: string };

/** This is intentionally not an Expo route. A notification, account switch or
 * URL must never resolve to a simulated conversation, nor the reverse. There
 * is no module singleton: reset and exit both dispose every draft and timer. */
export function SampleWorkspace({ onExit }: { onExit: () => void }) {
	const [generation, setGeneration] = useState(0);
	return (
		<Workspace
			key={generation}
			onExit={onExit}
			onReset={() => setGeneration((g) => g + 1)}
		/>
	);
}

function Workspace({
	onExit,
	onReset,
}: {
	onExit: () => void;
	onReset: () => void;
}) {
	const [history, setHistory] = useState<Page[]>([{ kind: "home" }]);
	const page = history[history.length - 1] ?? { kind: "home" as const };
	const [settings, setSettings] = useState<RunSettings>({
		model: models[0],
		effort: "medium",
	});
	const [now] = useState(Date.now);
	const [rooms, setRooms] = useState(() => sampleRooms(new Date(now)));
	const [milestones, setMilestones] = useState(sampleMilestones);
	const [asset, setAsset] = useState(() => sampleAsset(now));
	const [showEnded, setShowEnded] = useState(true);
	const [scheduled, setScheduled] = useState(true);
	const [sessions, setSessions] = useState(() => sampleSessions(settings));
	const [confirm, setConfirm] = useState(false);
	const [query, setQuery] = useState("");
	const open = (next: Page) => setHistory((stack) => [...stack, next]);
	const back = useCallback(() => {
		if (history.length === 1) onExit();
		else setHistory((stack) => stack.slice(0, -1));
	}, [history.length, onExit]);
	useFocusEffect(
		useCallback(() => {
			const subscription = BackHandler.addEventListener(
				"hardwareBackPress",
				() => {
					back();
					return true;
				},
			);
			return () => subscription.remove();
		}, [back]),
	);
	const current =
		page.kind === "session"
			? page.id
			: page.kind === "agent"
				? page.session
				: null;
	const selected = sessions.find((s) => s.id === current);
	const update = useCallback(
		(change: (session: SampleSession) => SampleSession) => {
			setSessions((all) => all.map((s) => (s.id === current ? change(s) : s)));
		},
		[current],
	);
	const agent =
		page.kind === "agent"
			? selected?.agents.find((row) => row.job_id === page.job)
			: null;
	const pending = sessions.filter((s) => s.pending && !s.dismissed);
	const openSession = (id: string) => open({ kind: "session", id });
	const openGuide = () => openSession("guide");
	const chat =
		page.kind === "chat"
			? rooms.find((r) => r.conversation.id === page.id)
			: null;
	const openChat = (next: ChatPage) => {
		setRooms((all) =>
			all.map((r) =>
				r.conversation.id === next.id
					? {
							...r,
							conversation: {
								...r.conversation,
								last_read_seq: r.conversation.latest_seq,
								unread_count: 0,
							},
						}
					: r,
			),
		);
		open(next);
	};
	const home = page.kind === "home";
	const listed =
		page.kind === "past"
			? sessions.filter((s) => s.ended)
			: matchingSessions(
					sessions.filter((s) => showEnded || !s.ended || s.pinned),
					query,
				);
	const start = () => {
		const session = blankSession(`chat-${sessions.length}`, settings);
		setSessions((all) => [session, ...all]);
		setQuery("");
		open({ kind: "session", id: session.id });
	};
	const heading = t(
		page.kind === "past"
			? "relay.chrome.drawer.past"
			: "mobile.home.work.all_conversations",
	);
	function content() {
		switch (page.kind) {
			case "bridge":
				return (
					<TeamDirectory
						rooms={rooms}
						open={(id) => openChat({ kind: "chat", id })}
					/>
				);
			case "chat":
				return chat ? (
					<SampleThread
						room={chat}
						root={page.root}
						update={(change) =>
							setRooms((all) =>
								all.map((r) => (r.conversation.id === page.id ? change(r) : r)),
							)
						}
						open={openChat}
					/>
				) : null;
			case "project":
				return (
					<SampleProject
						milestones={milestones}
						onChange={setMilestones}
						sessions={sessions}
						onOpen={openSession}
					/>
				);
			case "library":
				return (
					<SampleLibrary
						asset={asset}
						onOpen={() => open({ kind: "document" })}
					/>
				);
			case "document":
				return (
					<SampleDocument
						asset={asset}
						onChange={setAsset}
						onChat={openGuide}
					/>
				);
			case "schedules":
				return (
					<SampleSchedule
						enabled={scheduled}
						onChange={setScheduled}
						onChat={openGuide}
					/>
				);
			case "settings":
				return (
					<SampleSettings
						settings={settings}
						onChange={setSettings}
						showEnded={showEnded}
						onEnded={setShowEnded}
						onReset={() => setConfirm(true)}
					/>
				);
			case "inbox":
				return (
					<SampleInbox
						sessions={pending}
						now={now}
						onOpen={openSession}
						onChange={(id, patch) =>
							setSessions((all) =>
								all.map((s) => (s.id === id ? { ...s, ...patch } : s)),
							)
						}
					/>
				);
			case "agent":
				return agent ? <AgentResult agent={agent} /> : null;
			case "session":
				return selected ? (
					<SampleConversation
						session={selected}
						update={update}
						onAgent={(job) =>
							open({ kind: "agent", session: selected.id, job })
						}
					/>
				) : null;
			case "home":
			case "past":
				return list();
		}
	}
	function list() {
		return (
			<View className="gap-3">
				{home ? (
					<>
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.sample.intro")}
						</Text>
						<View className="flex-row flex-wrap items-center gap-2">
							<Button
								label={t("mobile.chrome.new_chat")}
								onPress={start}
								size="sm"
								testID={CONTROL.sampleNew}
							/>
							<Chip
								label={`${t("mobile.chrome.destination.inbox")} · ${pending.length}`}
								labelTypography="prose"
								onPress={() => open({ kind: "inbox" })}
								testID={CONTROL.sampleOpenInbox}
							/>
							<Chip
								label={t("mobile.team_bridge.title")}
								labelTypography="prose"
								onPress={() => open({ kind: "bridge" })}
								testID={CONTROL.sampleOpenBridge}
							/>
							<Chip
								label={t("mobile.chrome.destination.past")}
								labelTypography="prose"
								onPress={() => open({ kind: "past" })}
								testID={CONTROL.sampleOpenPast}
							/>
						</View>
						<Input
							label={t("relay.chrome.list.search_label")}
							value={query}
							onChangeText={setQuery}
							testID={CONTROL.sampleSearch}
						/>
					</>
				) : null}
				<SectionHeader label={heading} />
				<View>
					{listed.map((s) => (
						<ListRow
							key={s.id}
							title={s.title}
							titleLines={2}
							model={s.settings.model.name}
							cwd={
								s.pinned ? t("mobile.sidebar.section.pinned") : s.pending?.title
							}
							pending={!!s.pending}
							attentionWord={
								s.pending?.kind === "ask" ? "question" : "approval"
							}
							streaming={!!s.response}
							ended={s.ended}
							onPress={() => open({ kind: "session", id: s.id })}
							testID={sampleSessionId(s.id)}
						/>
					))}
					{!listed.length ? (
						<Text className="text-body text-ink-muted">
							{t("mobile.common.no_matches")}
						</Text>
					) : null}
				</View>
				{home ? (
					<>
						<View className="flex-row flex-wrap gap-2">
							<Chip
								label={t("mobile.projects.title")}
								labelTypography="prose"
								onPress={() => open({ kind: "project" })}
								testID={CONTROL.sampleOpenProject}
							/>
							<Chip
								label={t("mobile.library.title")}
								labelTypography="prose"
								onPress={() => open({ kind: "library" })}
								testID={CONTROL.sampleOpenLibrary}
							/>
							<Chip
								label={t("mobile.chrome.destination.schedules")}
								labelTypography="prose"
								onPress={() => open({ kind: "schedules" })}
								testID={CONTROL.sampleOpenSchedules}
							/>
							<Chip
								label={t("mobile.settings.screen_title")}
								labelTypography="prose"
								onPress={() => open({ kind: "settings" })}
								testID={CONTROL.sampleOpenSettings}
							/>
						</View>
						<Button
							label={t("mobile.sample.reset")}
							onPress={() => setConfirm(true)}
							variant="quiet"
							testID={CONTROL.sampleReset}
						/>
					</>
				) : null}
			</View>
		);
	}
	return (
		<Screen
			key={history.length}
			compact
			title={t("mobile.sample.label")}
			// The simulation label is not a navigational title: clipping it at
			// one line could hide the only qualifier above the composer.
			titleNode={
				<Text
					className="min-w-0 flex-1 py-2 text-body-sm font-semibold text-ink"
					accessibilityRole="header"
				>
					{t("mobile.sample.label")}
				</Text>
			}
			testID={pageIds[page.kind]}
			scroll={page.kind !== "session" && page.kind !== "chat"}
			headerLeading={
				home ? undefined : (
					<BackButton onPress={back} testID={CONTROL.sampleBack} />
				)
			}
			headerAction={
				<View className="max-w-[45%]">
					<Button
						label={t("mobile.sample.exit")}
						onPress={onExit}
						variant="quiet"
						size="sm"
						testID={CONTROL.sampleExit}
					/>
				</View>
			}
		>
			{content()}
			{confirm ? (
				<Dialog
					visible
					title={t("mobile.sample.reset")}
					body={t("mobile.sample.reset_confirm")}
					confirmLabel={t("mobile.sample.reset")}
					onConfirm={onReset}
					onCancel={() => setConfirm(false)}
					destructive
					testID={SURFACE.sampleResetConfirm}
				/>
			) : null}
		</Screen>
	);
}
