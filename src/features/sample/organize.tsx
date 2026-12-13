import { useState } from "react";
import { Text, View } from "react-native";
import type {
	LibraryAsset,
	NotificationItem,
	ProjectMilestone,
	ScheduleWakeRow,
} from "@/contracts";
import { LibraryTileView } from "@/features/library/library-screen";
import { InboxRow } from "@/features/notifications/notifications";
import { MilestoneRow } from "@/features/projects/project-detail";
import { WakeEntry } from "@/features/schedules/schedules";
import {
	wakeCountClause,
	wakeLineView,
} from "@/features/schedules/schedules-copy";
import { activeLocale, t } from "@/i18n";
import { CONTROL, SURFACE, sampleProjectSessionId } from "@/ui/a11y";
import {
	Button,
	Chip,
	Input,
	ListRow,
	SectionHeader,
	Sheet,
} from "@/ui/components";
import { type SampleAccess, SampleAccessSettings } from "./access";
import type { Room } from "./bridge";
import { SampleRunSettings } from "./session";
import type { RunSettings, SampleSession } from "./sessions";

export const sampleInboxTitle = (count: number) =>
	`${t("mobile.chrome.destination.inbox")} · ${count.toLocaleString(activeLocale())}`;

export function SampleInbox({
	sessions,
	now,
	onOpen,
	onChange,
}: {
	sessions: SampleSession[];
	now: number;
	onOpen: (id: string) => void;
	onChange: (
		id: string,
		patch: Partial<Pick<SampleSession, "dismissed" | "read">>,
	) => void;
}) {
	return (
		<View className="gap-3">
			{/* Count notices, not decisions: a dismissed approval can still be pending. */}
			<Text
				className="text-title text-ink"
				accessibilityRole="header"
				testID={sessions.length === 0 ? SURFACE.sampleCaughtUp : undefined}
			>
				{sampleInboxTitle(sessions.length)}
			</Text>
			{sessions.map((s) => {
				const p = s.pending;
				if (!p) return null;
				const ask = p.kind === "ask";
				const item: NotificationItem = {
					id: p.request_id,
					source: p.kind,
					title: p.title,
					excerpt: p.detail,
					priority: "normal",
					created_at: now,
					updated_at: now,
					seq: 1,
					revision: 1,
					read: s.read,
					read_via: null,
					dismissed: false,
					repeat_count: 1,
					session: { id: s.id, title: s.title, agent_id: "", live: true },
					projects: [],
					ask: ask
						? {
								status: "pending",
								deadline_at: 0,
								question_count: 1,
								dismissible: false,
							}
						: null,
					actions: { dismiss: !ask, answer: ask, read: true },
				};
				const open = () => {
					onChange(s.id, { read: true });
					onOpen(s.id);
				};
				// Dismissing a notification is NOT approving or denying the request.
				const dismiss = () => onChange(s.id, { dismissed: true });
				return (
					<InboxRow
						key={item.id}
						item={item}
						nowMs={Date.now()}
						selecting={false}
						selected={false}
						onPress={open}
						onAnswer={open}
						onDismiss={dismiss}
						onDismissConversation={dismiss}
						onWrite={(op) => onChange(s.id, { read: op === "read" })}
					/>
				);
			})}
		</View>
	);
}

export function sampleMilestones(): ProjectMilestone[] {
	return [t("mobile.sample.check"), t("mobile.sample.print")].map((name) => ({
		name,
		status: "upcoming",
		target_date: null,
		completed_at: null,
	}));
}

export function SampleProject({
	milestones,
	onChange,
	sessions,
	onOpen,
}: {
	milestones: ProjectMilestone[];
	onChange: (value: ProjectMilestone[]) => void;
	sessions: SampleSession[];
	onOpen: (id: string) => void;
}) {
	const [editor, setEditor] = useState<{ index: number; name: string } | null>(
		null,
	);
	const name = editor?.name.trim() ?? "";
	const unique = !milestones.some(
		(m, i) => m.name === name && i !== editor?.index,
	);
	const update = (index: number, patch: Partial<ProjectMilestone>) =>
		onChange(milestones.map((m, i) => (i === index ? { ...m, ...patch } : m)));
	return (
		<View className="gap-3">
			<SectionHeader label={t("mobile.projects.title")} />
			<Text className="text-title text-ink" accessibilityRole="header">
				{t("mobile.sample.guide")}
			</Text>
			<SectionHeader label={t("mobile.projects.section.milestones")} />
			{milestones.map((milestone, index) => (
				<MilestoneRow
					key={milestone.name}
					milestone={milestone}
					busy={false}
					onToggle={() =>
						update(
							index,
							milestone.completed_at
								? { completed_at: null, status: "upcoming" }
								: {
										completed_at: new Date().toISOString().split("T")[0],
										status: "completed",
									},
						)
					}
					onEdit={() => setEditor({ index, name: milestone.name })}
				/>
			))}
			<Button
				label={t("mobile.projects.milestone.add")}
				variant="outline"
				onPress={() => setEditor({ index: milestones.length, name: "" })}
				testID={CONTROL.sampleAddMilestone}
			/>
			<SectionHeader label={t("mobile.projects.section.linked_sessions")} />
			{sessions
				.filter((s) => s.id === "guide" || s.id === "print" || s.id === "map")
				.map((s) => (
					<ListRow
						key={s.id}
						title={s.title}
						onPress={() => onOpen(s.id)}
						testID={sampleProjectSessionId(s.id)}
					/>
				))}
			{editor ? (
				<Sheet
					visible
					title={t(
						editor.index === milestones.length
							? "mobile.projects.milestone.add"
							: "mobile.projects.milestone.edit_title",
					)}
					onClose={() => setEditor(null)}
					testID={SURFACE.sampleMilestoneEditor}
				>
					<View className="gap-3">
						<Input
							label={t("mobile.projects.milestone.name")}
							value={editor.name}
							onChangeText={(name) => setEditor({ ...editor, name })}
							invalid={!unique}
							testID={CONTROL.sampleMilestoneName}
						/>
						<Button
							label={t("mobile.common.save")}
							disabled={!name || !unique}
							testID={CONTROL.sampleMilestoneSave}
							onPress={() => {
								if (editor.index === milestones.length)
									onChange([
										...milestones,
										{
											name,
											status: "upcoming",
											completed_at: null,
											target_date: null,
										},
									]);
								else update(editor.index, { name });
								setEditor(null);
							}}
						/>
					</View>
				</Sheet>
			) : null}
		</View>
	);
}

export function sampleAsset(now: number): LibraryAsset {
	return {
		id: "sample-guide",
		name: t("mobile.sample.guide"),
		ref: {
			type: "artifact",
			display_path: "field-guide.md",
			digest: null,
			content_type: "text/markdown",
		},
		derived_name: "field-guide.md",
		description: t("mobile.sample.prompt"),
		kind: "markdown",
		category: "document",
		origin: "created",
		origin_group: "created",
		origins: ["created"],
		tags: [],
		primary_tag: null,
		size_bytes: null,
		width: null,
		height: null,
		duration_s: null,
		created_at: now,
		modified_at: now,
		last_seen_at: now,
		exists: true,
		highlighted: false,
		highlight_why: null,
		occurrences: [],
		session_count: 1,
		chat: null,
		preview: { state: "ready", mime_type: "text/markdown", pages: null },
		organized: null,
		locked: false,
		favorite: false,
		archived: false,
	};
}

export function SampleLibrary({
	asset,
	onOpen,
}: {
	asset: LibraryAsset;
	onOpen: () => void;
}) {
	const [query, setQuery] = useState("");
	const matches = `${asset.name} ${asset.description}`
		.toLowerCase()
		.includes(query.toLowerCase().trim());
	return (
		<View className="gap-3">
			<Text className="text-title text-ink" accessibilityRole="header">
				{t("mobile.library.title")}
			</Text>
			<Input
				label={t("mobile.library.browse.search_label")}
				value={query}
				onChangeText={setQuery}
				testID={CONTROL.sampleLibrarySearch}
			/>
			{matches ? (
				<View className="flex-row">
					<LibraryTileView asset={asset} thumb={null} onPress={onOpen} />
				</View>
			) : (
				<Text className="text-body text-ink-muted">
					{t("mobile.common.no_matches")}
				</Text>
			)}
		</View>
	);
}

export function SampleDocument({
	asset,
	onChange,
	onChat,
}: {
	asset: LibraryAsset;
	onChange: (asset: LibraryAsset) => void;
	onChat: () => void;
}) {
	const [draft, setDraft] = useState<LibraryAsset | null>(null);
	return (
		<View className="gap-3">
			<Text className="text-title text-ink" accessibilityRole="header">
				{asset.name}
			</Text>
			<Text className="text-body-sm text-ink-muted">{asset.description}</Text>
			<SectionHeader label={t("mobile.sample.check")} />
			<Text
				className="text-body-read text-ink"
				testID={SURFACE.sampleDocumentBody}
			>
				{t("mobile.sample.map_result")}
			</Text>
			<SectionHeader label={t("mobile.sample.kit")} />
			<Text className="text-body-read text-ink">
				{t("mobile.sample.kit_result")}
			</Text>
			<Button
				label={t("mobile.library.action.edit")}
				variant="outline"
				onPress={() => setDraft(asset)}
				testID={CONTROL.sampleAssetEdit}
			/>
			<Button
				label={t("mobile.library.action.open_chat")}
				onPress={onChat}
				testID={CONTROL.sampleAssetChat}
			/>
			{draft ? (
				<Sheet
					visible
					title={t("mobile.library.editor.title")}
					onClose={() => setDraft(null)}
					testID={SURFACE.sampleAssetEditor}
				>
					<View className="gap-3">
						<Input
							label={t("mobile.library.editor.name")}
							value={draft.name}
							onChangeText={(name) => setDraft({ ...draft, name })}
							testID={CONTROL.sampleAssetName}
						/>
						<Input
							label={t("mobile.library.editor.description")}
							value={draft.description}
							onChangeText={(description) =>
								setDraft({ ...draft, description })
							}
							testID={CONTROL.sampleAssetDescription}
						/>
						<Button
							label={t("mobile.common.save")}
							disabled={!draft.name.trim()}
							testID={CONTROL.sampleAssetSave}
							onPress={() => {
								onChange({ ...draft, name: draft.name.trim() });
								setDraft(null);
							}}
						/>
					</View>
				</Sheet>
			) : null}
		</View>
	);
}

export function SampleSchedule({
	enabled,
	onChange,
	onChat,
}: {
	enabled: boolean;
	onChange: (enabled: boolean) => void;
	onChat: () => void;
}) {
	const now = new Date();
	const friday = new Date(now);
	friday.setDate(now.getDate() + ((5 - now.getDay() + 7) % 7 || 7));
	const row: ScheduleWakeRow = {
		id: "sample-friday",
		message: t("mobile.sample.schedule"),
		next_due_at: friday.getTime(),
		every_ms: 604800000,
		until_at: null,
		limit: null,
		fired_count: 0,
		overdue_s: 0,
		stale: false,
		last_fired_at: null,
		last_attempt_at: null,
	};
	return (
		<View className="gap-3">
			<Text className="text-title text-ink" accessibilityRole="header">
				{t("mobile.chrome.destination.schedules")}
			</Text>
			<WakeEntry
				expanded
				onToggle={() => onChange(!enabled)}
				entry={{
					sessionId: "guide",
					name: t("mobile.sample.guide"),
					cwd: "",
					clause: wakeCountClause(1),
					ghost: false,
					parked: !enabled,
					hidden: 0,
					rows: [wakeLineView(row, now.getTime(), !enabled)],
				}}
			/>
			<Chip
				label={t(
					enabled
						? "mobile.schedules.state.waiting"
						: "mobile.schedules.state.disabled",
				)}
				labelTypography="prose"
				selected={enabled}
				onPress={() => onChange(!enabled)}
				testID={CONTROL.sampleScheduleToggle}
			/>
			<Button
				label={t("mobile.library.action.open_chat")}
				variant="outline"
				onPress={onChat}
				testID={CONTROL.sampleScheduleChat}
			/>
		</View>
	);
}

export function SampleSettings({
	access,
	rooms,
	settings,
	onChange,
	showEnded,
	onEnded,
	onReset,
}: {
	access: SampleAccess;
	rooms: Room[];
	settings: RunSettings;
	onChange: (settings: RunSettings) => void;
	showEnded: boolean;
	onEnded: (show: boolean) => void;
	onReset: () => void;
}) {
	const [picker, setPicker] = useState(false);
	return (
		<View className="gap-3">
			<Text className="text-title text-ink" accessibilityRole="header">
				{t("mobile.settings.screen_title")}
			</Text>
			<SectionHeader label={t("mobile.chrome.new_chat")} />
			<Button
				label={`${t("mobile.chrome.composer.run_settings_title")} · ${settings.model.name}`}
				variant="outline"
				onPress={() => setPicker(true)}
				testID={CONTROL.sampleDefaults}
			/>
			<SectionHeader label={t("mobile.sidebar.settings_heading")} />
			<Chip
				label={t("mobile.sidebar.show_ended")}
				labelTypography="prose"
				selected={showEnded}
				onPress={() => onEnded(!showEnded)}
				testID={CONTROL.sampleShowEnded}
			/>
			<SampleAccessSettings access={access} rooms={rooms} />
			<SectionHeader label={t("mobile.settings.section.about")} />
			<Text className="text-body-sm text-ink-muted">
				{t("mobile.sample.limits")}
			</Text>
			<Button
				label={t("mobile.sample.reset")}
				variant="outline"
				onPress={onReset}
				testID={CONTROL.sampleSettingsReset}
			/>
			{picker ? (
				<SampleRunSettings
					value={settings}
					onChange={onChange}
					onClose={() => setPicker(false)}
				/>
			) : null}
		</View>
	);
}
