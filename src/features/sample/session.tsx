import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { SubagentRow } from "@/contracts";
import { effortLabel } from "@/features/home/picker-model";
import { Composer } from "@/features/session/components/composer";
import {
	EffortRungGroup,
	EffortRungRow,
	ModelOptionRow,
	RunSettingsSheet,
} from "@/features/session/components/model-sheet";
import { PendingCard } from "@/features/session/components/pending-card";
import { SubagentsPanel } from "@/features/session/components/subagents-panel";
import { TodosPanel } from "@/features/session/components/todos-panel";
import { TranscriptRow } from "@/features/session/components/transcript-row";
import { composerControls } from "@/features/session/composer";
import { TICK_MS } from "@/features/session/paced-reveal";
import { pendingView } from "@/features/session/pending";
import { projectSubagents, projectTodos } from "@/features/session/projection";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import {
	Button,
	Chip,
	Input,
	SectionHeader,
	useReducedMotion,
} from "@/ui/components";
import {
	decide,
	finish,
	models,
	type RunSettings,
	type SampleSession,
	send,
} from "./sessions";

export function SampleRunSettings({
	value,
	onChange,
	onClose,
}: {
	value: RunSettings;
	onChange: (next: RunSettings) => void;
	onClose: () => void;
}) {
	return (
		<RunSettingsSheet
			visible
			onClose={onClose}
			headings={{
				model: t("mobile.session.sheet_title.model"),
				effort: t("mobile.session.sheet_title.effort"),
			}}
			summary={t("mobile.sample.label")}
			modelTestID={SURFACE.sampleModels}
			effortTestID={SURFACE.sampleEfforts}
			model={models.map((model) => (
				<ModelOptionRow
					key={model.selector}
					model={model}
					selected={value.model.selector === model.selector}
					onPress={() => onChange({ ...value, model })}
				/>
			))}
			effort={
				<EffortRungGroup>
					{(["low", "medium", "high"] as const).map((effort) => (
						<EffortRungRow
							key={effort}
							rung={effort}
							label={effortLabel(effort)}
							compact
							selected={value.effort === effort}
							onPress={() => onChange({ ...value, effort })}
						/>
					))}
				</EffortRungGroup>
			}
		/>
	);
}

export function AgentResult({ agent }: { agent: SubagentRow }) {
	return (
		<View className="gap-3">
			<Text className="text-title text-ink">{agent.agent}</Text>
			<SectionHeader label={t("mobile.session.subagent.prompt_label")} />
			<Text className="text-body text-ink">{agent.prompt}</Text>
			<SectionHeader label={t("mobile.session.subagent.result_label")} />
			<View testID={SURFACE.sampleAgentResult}>
				{agent.transcript.map((entry) => (
					<TranscriptRow key={entry.id} entry={entry} />
				))}
			</View>
		</View>
	);
}

type Update = (change: (s: SampleSession) => SampleSession) => void;

/** Run the sample stream on the same clock as the transcript. Keep progress
 * local to the row; a tick doesn't re-render the field or navigate the stack. */
function SampleStream({
	session,
	update,
}: {
	session: SampleSession;
	update: Update;
}) {
	const reduced = useReducedMotion();
	const response = session.response ?? "";
	const [text, setText] = useState("");
	const length = session.entries.length;
	useEffect(() => {
		const end = () => update((current) => finish(current, length));
		if (reduced) {
			end();
			return;
		}
		const chars = Array.from(response);
		let cursor = 0;
		const timer = setInterval(() => {
			cursor++;
			if (cursor >= chars.length) {
				clearInterval(timer);
				end();
			} else setText(chars.slice(0, cursor).join(""));
		}, TICK_MS);
		return () => clearInterval(timer);
	}, [response, length, reduced, update]);
	return (
		<Text
			className="px-4 py-2 text-body-read text-ink"
			testID={SURFACE.sampleStream}
		>
			{text}
		</Text>
	);
}

export function SampleConversation({
	session,
	update,
	onAgent,
}: {
	session: SampleSession;
	update: Update;
	onAgent: (id: string) => void;
}) {
	const [settings, setSettings] = useState(false);
	const [tasks, setTasks] = useState(false);
	const [agents, setAgents] = useState(true);
	const [search, setSearch] = useState<string | null>(null);
	const scroll = useRef<ScrollView>(null);
	// Follow an explicit send through the native content-size event, not a
	// guessed animation frame. Never drag a reader back during search or scroll.
	const scrollOnAppend = useRef(false);
	const { height } = useWindowDimensions();
	const insets = useSafeAreaInsets();
	const { draft, entries, pending, response, ended, pinned } = session;
	const { model, effort } = session.settings;
	const controls = composerControls({
		streaming: !!response,
		hasDraft: !!draft.trim(),
		hasImages: false,
		sending: false,
		envelopePending: false,
		ended,
	});
	const visible = search
		? entries.filter((entry) =>
				`${entry.text} ${entry.summary}`
					.toLowerCase()
					.includes(search.toLowerCase()),
			)
		: entries;
	const sendDraft = () => {
		update(send);
		setSearch(null);
		scrollOnAppend.current = true;
	};
	const answer = (choice: string | boolean) => update((s) => decide(s, choice));
	return (
		<>
			<ScrollView
				className="flex-1"
				ref={scroll}
				onContentSizeChange={() => {
					if (scrollOnAppend.current)
						scroll.current?.scrollToEnd({ animated: false });
					if (!response) scrollOnAppend.current = false;
				}}
				onScrollBeginDrag={() => {
					scrollOnAppend.current = false;
				}}
				keyboardShouldPersistTaps="handled"
				contentContainerClassName="gap-2 pb-4"
				// Without a composer the last action belongs to the scroll view.
				style={pending || ended ? { marginBottom: insets.bottom } : undefined}
				testID={SURFACE.sampleTranscript}
			>
				<View className="gap-2 px-4">
					<Text
						className="text-title text-ink"
						numberOfLines={2}
						accessibilityRole="header"
					>
						{session.title}
					</Text>
					<View className="flex-row flex-wrap gap-2">
						<Chip
							label={t("mobile.session.sheet_title.search")}
							selected={search !== null}
							labelTypography="prose"
							onPress={() => setSearch(search === null ? "" : null)}
							testID={CONTROL.sampleFind}
						/>
						<Chip
							label={t(
								pinned
									? "mobile.sidebar.menu.unpin"
									: "mobile.sidebar.menu.pin",
							)}
							selected={pinned}
							labelTypography="prose"
							onPress={() => update((s) => ({ ...s, pinned: !s.pinned }))}
							testID={CONTROL.samplePin}
						/>
					</View>
					{search !== null ? (
						<Input
							label={t("mobile.session.find.label")}
							value={search}
							onChangeText={setSearch}
							testID={CONTROL.sampleFindInput}
						/>
					) : null}
				</View>
				{visible.map((entry) => (
					<TranscriptRow key={entry.id} entry={entry} />
				))}
				{!visible.length ? (
					<Text className="px-4 text-body text-ink-muted">
						{t(
							search ? "mobile.common.no_matches" : "mobile.session.empty.next",
						)}
					</Text>
				) : null}
				{response ? (
					<SampleStream
						key={entries.length}
						session={session}
						update={update}
					/>
				) : null}
				<TodosPanel
					compact
					todos={projectTodos(session.todos)}
					open={tasks}
					heldShut={false}
					onToggle={() => setTasks(!tasks)}
					testID={SURFACE.sampleTasks}
				/>
				<SubagentsPanel
					compact
					subagents={projectSubagents(session.agents)}
					open={agents}
					onToggle={() => setAgents(!agents)}
					onOpenAgent={onAgent}
					viewportHeight={height}
					testID={SURFACE.sampleAgents}
				/>
				{pending ? (
					<View className="px-4">
						<PendingCard
							key={pending.request_id}
							allowRemember={false}
							view={{
								...pendingView({
									pending,
									sessionKind: "mobile",
									ended,
									pendingCount: 1,
									computerLabel: t("mobile.sample.label"),
									cwd: "",
								}),
								// These requests have a question for a title, not a tool name.
								meta: t(
									pending.kind === "ask"
										? "mobile.sidebar.row_status.question"
										: "mobile.sidebar.row_status.approval",
								),
							}}
							onApprove={() => answer(true)}
							onDeny={() => answer(false)}
							onAnswer={answer}
						/>
					</View>
				) : null}
				{ended ? (
					<View className="px-4">
						<Button
							variant="outline"
							label={t("relay.chrome.session.resume")}
							onPress={() => update((s) => ({ ...s, ended: false }))}
							testID={CONTROL.sampleResume}
						/>
					</View>
				) : null}
			</ScrollView>
			{!ended && !pending ? (
				<Composer
					textOnly
					bottomInset={insets.bottom}
					controls={controls}
					draft={draft}
					onDraftChange={(draft) => update((s) => ({ ...s, draft }))}
					onClearDraft={() => update((s) => ({ ...s, draft: "" }))}
					onRestoreDraft={(draft) => update((s) => ({ ...s, draft }))}
					onSend={sendDraft}
					onStop={() => update((s) => finish(s, entries.length, true))}
					retainedMessage={null}
					notice={null}
					onRetry={sendDraft}
					error={null}
					queuedCount={0}
					modelChip={{
						kind: "value",
						text: model.name,
						accessibilityLabel: t("mobile.session.chip.model_label", {
							model: model.name,
						}),
					}}
					effortChip={{
						kind: "value",
						text: effortLabel(effort),
						accessibilityLabel: t("mobile.session.chip.effort_label", {
							effort: effortLabel(effort),
						}),
					}}
					onOpenRunSettings={() => setSettings(true)}
					contextLabel={t("mobile.session.tray.context", { percent: 12 })}
					costLabel={`${t("mobile.sample.label")} · $0.04`}
					testID={SURFACE.sampleComposer}
				/>
			) : null}
			{settings ? (
				<SampleRunSettings
					value={session.settings}
					onChange={(settings) => update((s) => ({ ...s, settings }))}
					onClose={() => setSettings(false)}
				/>
			) : null}
		</>
	);
}
