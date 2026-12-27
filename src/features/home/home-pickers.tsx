import { Bot, Folder, Users } from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { ModelEntry } from "@/contracts";
import {
	AgentAvatarImage,
	useAgentAvatarUri,
} from "@/features/agent-avatar/agent-avatar-view";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import type { HomeFolders, HomeModelRow } from "@/features/home/home-defaults";
import {
	type EffortOffer,
	effortLabel,
	type FolderRow,
	folderName,
	folderRows,
	typedFolder,
} from "@/features/home/picker-model";
import {
	type IdentityRoster,
	type IdentityRow,
	identitySheet,
	type StartTarget,
} from "@/features/home/start-targets";
import {
	EffortRungGroup,
	EffortRungRow,
	type ModelRowState,
	ModelSheet,
} from "@/features/session/components/model-sheet";
import { HEADER_AVATAR_PT } from "@/features/session/header";
import { rememberModelSelection } from "@/features/session/model-recents";
import { t } from "@/i18n";
import {
	CONTROL,
	homeFolderRowId,
	homeIdentityRowId,
	ROLE,
	state,
} from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Alert } from "@/ui/components/alert";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { Input } from "@/ui/components/input";
import { Sheet } from "@/ui/components/sheet";
import { cx } from "@/ui/variants";

/**
 * The home's three pickers — Folder, Model, Effort — each its own sheet with its
 * own title and Close, each reached from its own chip in the composer strip.
 *
 * They replace one "Conversation options" sheet that held a free-text path field,
 * a flat list of every model as full-width buttons (the selected one a solid accent
 * block) and an Apply button. The operator: "The conversation options and model
 * picker visual looks terrible … the mobile relay handles that much better", and
 * "There should probably be a separate dialog to handle directory vs model vs
 * effort selection instead of having one overloaded popup". So each picker answers
 * ONE question and commits on the tap that answers it — there is no Apply step to
 * forget — and every row borrows the session sheets' row language
 * (`ModelOptionRow`, `EffortRungRow`) so a model reads the same wherever it is
 * picked. What each picker offers is decided in `picker-model.ts`, where it is
 * tested; this file only lays it out.
 */

/** The line under a picker's title that says where its value comes from, in the
 *  same words as the chip's spoken label (design spec §6), so the strip and the
 *  picker cannot disagree. */
const SourceLine = ({ chosen }: { chosen: boolean }) => (
	<Text className="px-3 pb-2 text-body-sm text-ink-muted">
		{chosen
			? t("mobile.home.picker.source_chosen")
			: t("mobile.home.picker.source_default")}
	</Text>
);

/** Why every row is inert once the conversation has started. */
const FixedLine = () => (
	<Text className="px-3 pb-2 text-body-sm text-ink-muted">
		{t("mobile.home.options.fixed")}
	</Text>
);

/**
 * The folder sheet's header: the FULL path, whole and selectable (issue #325).
 *
 * The composer's folder control is an icon whose spoken name is the folder's own
 * name, so this is the one place the reader sees where a conversation runs — the
 * old chip cut it to `loc`. The path wraps rather than ellipsizes: the end of a
 * path is what tells two folders apart, and a head-ellipsis is ignored on web
 * (the rows' D6). One accessible element, so a screen reader hears the label
 * and the path together.
 */
const CurrentFolder = ({ path }: { path: string }) => (
	<View
		accessible
		accessibilityLabel={t("mobile.home.picker.folder_current_label", { path })}
		className="gap-1 px-3 pb-3"
		testID={CONTROL.homeFolderCurrent}
	>
		<Text className="text-meta text-ink-dim">
			{t("mobile.home.picker.folder_current")}
		</Text>
		<Text selectable className="font-mono text-mono text-ink">
			{path}
		</Text>
	</View>
);

/** The kit's text line for a list still on its way (spec §5 "loading"). */
const LoadingLine = () => (
	<Text className="px-3 py-2 text-body-sm text-ink-dim">
		{t("mobile.home.picker.loading")}
	</Text>
);

export type FolderPickerProps = {
	visible: boolean;
	onClose: () => void;
	/** The computer's folder answer, `null` while the read is pending or failed. */
	folders: HomeFolders | null;
	/** The folder the next start names. */
	current: string | null;
	/** The folder read failed: its sentence, shown with Retry inside the sheet. */
	failure: string | null;
	onRetry: () => void;
	retrying: boolean;
	editable: boolean;
	onPick: (path: string) => void;
};

/**
 * The folder picker.
 *
 * The computer's own folders are the primary surface — its default first (marked
 * "Default"), then the recent folders it has worked in, then home and its temp
 * folder — every one a folder the start route admits, so no row is a dead tap.
 *
 * THE RELAY HAS NO DIRECTORY LISTING ROUTE (its one folder read is
 * `GET /api/directories`), so there is no browsing into subfolders yet: the app
 * shows only what the computer vouches for rather than guessing at a tree. A path
 * no row names goes through "Other path…", a secondary row that reveals a field
 * checked against the start route's own gate before it can be used — free typing
 * is the escape hatch, never the first thing the reader sees ("just free type … is
 * a big no-no in UX").
 */
export const FolderPicker = ({
	visible,
	onClose,
	folders,
	current,
	failure,
	onRetry,
	retrying,
	editable,
	onPick,
}: FolderPickerProps) => {
	const [typing, setTyping] = useState(false);
	const [typed, setTyped] = useState("");
	const close = () => {
		setTyping(false);
		setTyped("");
		onClose();
	};
	return (
		<Sheet
			visible={visible}
			onClose={close}
			title={t("mobile.home.picker.folder_title")}
			detent="half"
			testID={CONTROL.homeFolderPicker}
		>
			{current !== null ? <CurrentFolder path={current} /> : null}
			{/* READ-ONLY once the conversation has started: the relay takes a folder
			 *  only at start (`StartSessionRequest.cwd`) and has no in-session op to
			 *  change it, so the sheet is the path and why — not a list of rows that
			 *  are all disabled (issue #325). */}
			{!editable ? (
				<Text className="px-3 pb-2 text-body-sm text-ink-muted">
					{t("mobile.home.picker.folder_fixed")}
				</Text>
			) : (
				<FolderChoices
					folders={folders}
					current={current}
					failure={failure}
					onRetry={onRetry}
					retrying={retrying}
					onPick={(path) => {
						onPick(path);
						close();
					}}
					typing={typing}
					onType={() => setTyping(true)}
					typed={typed}
					onTyped={setTyped}
				/>
			)}
		</Sheet>
	);
};

/** The folder sheet's choices, while the folder can still change: the read's
 *  failure or loading line, the computer's folders, and the typed path. */
const FolderChoices = ({
	folders,
	current,
	failure,
	onRetry,
	retrying,
	onPick,
	typing,
	onType,
	typed,
	onTyped,
}: {
	folders: HomeFolders | null;
	current: string | null;
	failure: string | null;
	onRetry: () => void;
	retrying: boolean;
	/** Commits the folder and closes the sheet. */
	onPick: (path: string) => void;
	typing: boolean;
	onType: () => void;
	typed: string;
	onTyped: (text: string) => void;
}) => {
	const glyph = useTokenColor("ink-dim");
	const rows = useMemo(
		() => (folders === null ? [] : folderRows(folders)),
		[folders],
	);
	const check = folders === null ? null : typedFolder(typed, folders);
	/* The reason is shown only once there is something to judge: an empty field
	 *  disables the button for the self-evident reason and says nothing. */
	const reason =
		check === null || check.ok || check.reason === "empty"
			? null
			: check.reason === "outside"
				? t("mobile.home.picker.folder_outside")
				: t("mobile.home.picker.folder_too_long");
	const kindLabel = (row: FolderRow): string | null =>
		row.kind === "default"
			? t("mobile.home.picker.badge_default")
			: row.kind === "home"
				? t("mobile.home.picker.folder_home")
				: row.kind === "tmp"
					? t("mobile.home.picker.folder_tmp")
					: null;
	return (
		<>
			{failure !== null ? (
				<View className="px-3 pb-2">
					<Alert
						severity="warning"
						action={{
							label: t("mobile.computers.retry"),
							onPress: onRetry,
							loading: retrying,
							testID: CONTROL.homeFolderPickerRetry,
						}}
					>
						{failure}
					</Alert>
				</View>
			) : folders === null ? (
				<LoadingLine />
			) : null}
			{rows.map((row, index) => {
				const selected = row.path === current;
				const kind = kindLabel(row);
				const { name, parent, short } = folderName(
					row.path,
					folders?.home ?? null,
				);
				return (
					<Pressable
						key={row.path}
						accessibilityRole={ROLE.button}
						accessibilityLabel={kind !== null ? `${short}, ${kind}` : short}
						accessibilityState={state({ selected })}
						onPress={() => onPick(row.path)}
						testID={homeFolderRowId(index)}
					>
						{/* 48 pt rows: glyph · name · parent · kind badge · ✓ (spec §5).
						 *  The folder's own name leads and stays whole; only the dim
						 *  parent yields (`flex-1` with no basis, so it gives way
						 *  first). A head-ellipsized whole path lost the distinguishing
						 *  end on web, which ignores `ellipsizeMode="head"` (D6). */}
						<View className="min-h-12 flex-row items-center gap-3 px-3">
							<Folder color={glyph} size={20} aria-hidden />
							<View className="min-w-0 flex-1 flex-row items-baseline gap-2">
								<Text
									className="min-w-0 shrink text-body text-ink"
									numberOfLines={1}
								>
									{name}
								</Text>
								{parent !== null ? (
									<Text
										className="min-w-0 flex-1 text-body-sm text-ink-dim"
										numberOfLines={1}
									>
										{parent}
									</Text>
								) : null}
							</View>
							{kind !== null ? <Badge label={kind} align="center" /> : null}
							{selected ? (
								<Text className="shrink-0 text-accent" aria-hidden>
									✓
								</Text>
							) : null}
						</View>
					</Pressable>
				);
			})}
			{folders !== null ? (
				typing ? (
					<View className="gap-2 px-3 pt-2">
						<Input
							label={t("mobile.home.options.folder")}
							value={typed}
							onChangeText={onTyped}
							autoCapitalize="none"
							autoFocus
							invalid={reason !== null}
							maxLength={4096}
							/* Return answers the field the way "Use this path" does, and
							 *  only when that button would: a phone keyboard's Done key
							 *  otherwise left a valid path sitting in an open sheet (U3). */
							returnKeyType="done"
							onSubmitEditing={() => {
								if (check === null || !check.ok) return;
								onPick(check.path);
							}}
							testID={CONTROL.newSessionCwd}
						/>
						{reason !== null ? (
							<Text className="text-body-sm text-ink-muted">{reason}</Text>
						) : null}
						<Button
							label={t("mobile.home.picker.folder_use_path")}
							disabled={check === null || !check.ok}
							onPress={() => {
								if (check === null || !check.ok) return;
								onPick(check.path);
							}}
							testID={CONTROL.homeFolderUsePath}
						/>
					</View>
				) : (
					<View className="px-3 pt-2">
						<Button
							label={t("mobile.home.picker.folder_other")}
							variant="quiet"
							onPress={onType}
							testID={CONTROL.homeFolderOther}
						/>
					</View>
				)
			) : null}
		</>
	);
};

export type ModelChoicesProps = {
	models: readonly ModelEntry[];
	/** From `homeModelRows`: the row set and the one selected row. */
	rows: readonly HomeModelRow[];
	/** Selector of the row whose live switch is still pending confirmation: the
	 *  row keeps its ✓ position but shows a pending mark (and `busy` state)
	 *  until the runtime confirms or refuses it. */
	pendingSelector?: string | null;
	/** The reader picked a model in this conversation (vs the computer's default). */
	chosen: boolean;
	/** The rows switch a live chat: the default's row picks its concrete model
	 *  rather than clearing start intent, and nothing says where the model came
	 *  from, which the chat does not report. */
	pickDefaultAsModel?: boolean;
	loading: boolean;
	failure: string | null;
	onRetry: () => void;
	retrying: boolean;
	/** `null` is "use the computer's default": the start then names no model. */
	onPick: (model: ModelEntry | null) => void;
};

export type EffortChoicesProps = {
	offer: EffortOffer;
	/** The reader's level, `null` when they chose none. */
	chosen: string | null;
	/** The level the computer applies with nothing chosen, when known. */
	defaultEffort: string | null;
	/** `null` is "use the computer's level": the start then names no effort. */
	onPick: (effort: string | null) => void;
};

/**
 * The run-settings sheet's effort section: the model's own ladder as radio rows — never a slider, which
 * would invent levels between two rungs that no provider accepts.
 *
 * Every state says why it is what it is: a relay too old to accept an effort
 * explains and offers nothing (sending one would be refused or silently dropped);
 * a model without an effort setting says so; a model whose ladder the computer does
 * not know offers the whole vocabulary and says the computer will use the nearest
 * level it supports. The rung the computer applies by default is marked
 * "Default", and tapping it means "use the default" — like the model picker's
 * default row, so the start names no effort and the configured level, not a
 * pinned copy of it, is what runs.
 */
const EffortChoices = ({
	offer,
	chosen,
	defaultEffort,
	editable,
	onPick,
}: EffortChoicesProps & { editable: boolean }) => {
	const selected = chosen ?? defaultEffort;
	return (
		<>
			{offer.kind === "unsupported" ? (
				<Text className="px-3 pb-2 text-body-sm text-ink-muted">
					{t("mobile.home.picker.effort_unsupported")}
				</Text>
			) : offer.kind === "none" ? (
				<Text className="px-3 pb-2 text-body-sm text-ink-muted">
					{t("mobile.home.picker.effort_none")}
				</Text>
			) : (
				<>
					{editable ? <SourceLine chosen={chosen !== null} /> : null}
					{!offer.exact ? (
						<Text className="px-3 pb-2 text-body-sm text-ink-muted">
							{t("mobile.home.picker.effort_unknown")}
						</Text>
					) : null}
					<EffortRungGroup>
						{/* No rung is the computer's KNOWN default for this model
						 *  (`default.effort` describes the default model only), so no
						 *  rung maps a tap back to "send no effort". Without this row a
						 *  picked level could only move to another level — the way back
						 *  was a round trip through the default model (UX U2 / R1, the
						 *  effort twin of the model picker's default row). */}
						{defaultEffort === null ? (
							<EffortRungRow
								rung=""
								label={t("mobile.home.picker.effort_use_default")}
								compact
								selected={chosen === null}
								disabled={!editable}
								onPress={() => onPick(null)}
								testID={CONTROL.homeDefaultEffort}
							/>
						) : null}
						{offer.rungs.map((rung) => {
							const isDefault = rung === defaultEffort;
							return (
								<EffortRungRow
									key={rung}
									rung={rung}
									label={effortLabel(rung)}
									compact
									selected={rung === selected}
									disabled={!editable}
									/* Only the default's badge, which never moves. A
									 *  "This conversation" badge added on a pick made the
									 *  compact group wrap again under the thumb, so a second
									 *  tap at the same point hit another rung (design round
									 *  2 D1, QA Q4). The source line above already says
									 *  "Chosen for this conversation". */
									badge={
										isDefault ? t("mobile.home.picker.badge_default") : null
									}
									onPress={() => onPick(isDefault ? null : rung)}
								/>
							);
						})}
					</EffortRungGroup>
				</>
			)}
		</>
	);
};

/**
 * The home's run-settings sheet: the model and the effort the next start names,
 * in ONE sheet behind the composer's model-and-effort control (issue #325).
 *
 * It replaces the separate model and effort pickers, each behind its own chip,
 * that iOS cut to `Claude` with no ellipsis. Both sections render through the
 * shared virtualised `ModelSheet` (Recents + search + SectionList) that the
 * session sheet uses, with the home's own row decoration (Default / This chat
 * badges, read-only rows) and its "Default model" row. A pick commits AND
 * closes in the same press (model rows via `ModelSheet`, effort and Default
 * model here); a refused switch is reported on the host's composer error line.
 */
export const RunSettingsPicker = ({
	visible,
	onClose,
	editable,
	effortEditable = editable,
	summary,
	error = null,
	model,
	effort,
	language = null,
}: {
	visible: boolean;
	onClose: () => void;
	editable: boolean;
	effortEditable?: boolean;
	/** The current model and effort, as the chips name them
	 *  (`runSettingsSummary`), so both are visible when the sheet opens. */
	summary: string | null;
	/** A refused switch of the running chat's model. */
	error?: string | null;
	model: ModelChoicesProps;
	/** `null` leaves the section out: a running chat that reported no effort. */
	effort: EffortChoicesProps | null;
	/** A TRIGGER for rendered badge copy: `t()` reads the locale live, so a
	 *  language frame must rebuild the row states' strings. */
	language?: string | null;
}) => {
	const bySelector = useMemo(() => {
		const map = new Map<string, Extract<HomeModelRow, { kind: "model" }>>();
		for (const row of model.rows)
			if (row.kind === "model") map.set(row.model.selector, row);
		return map;
	}, [model.rows]);
	const fallbackRow = useMemo(
		() =>
			model.rows.find(
				(row): row is Extract<HomeModelRow, { kind: "default" }> =>
					row.kind === "default",
			) ?? null,
		[model.rows],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER (rendered copy follows the locale)
	const rowStates = useMemo(() => {
		const states = new Map<string, ModelRowState>();
		for (const row of model.rows) {
			if (row.kind !== "model") continue;
			const badge = row.isDefault
				? t("mobile.home.picker.badge_default")
				: model.chosen && row.selected
					? t("mobile.home.picker.badge_this_chat")
					: null;
			states.set(row.model.selector, {
				selected: row.selected,
				badge,
				disabled: !editable,
				pending: model.pendingSelector === row.model.selector,
			});
		}
		return states;
	}, [model.rows, model.chosen, model.pendingSelector, editable, language]);
	/* Callbacks go through a ref so the memoised rows keep one stable handler
	 *  while a home re-render hands in fresh inline closures. */
	const latest = useRef({ ...model, bySelector });
	latest.current = { ...model, bySelector };
	const pickModel = useCallback((entry: ModelEntry) => {
		const current = latest.current;
		const row = current.bySelector.get(entry.selector);
		/* The default's own row means "use the default", so the start keeps
		 *  naming no model (see `homeModelRows`); only a concrete pick is a recent. */
		const useDefault = row?.isDefault && !(current.pickDefaultAsModel ?? false);
		/* Record the model's own `selector` (the ledger lookup key), never a
		 *  re-derived `provider/model_id` that could disagree with it. */
		if (!useDefault) void rememberModelSelection(entry.selector);
		current.onPick(useDefault ? null : entry);
	}, []);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const pickDefault = useCallback(() => {
		onCloseRef.current();
		latest.current.onPick(null);
	}, []);
	const effortPickRef = useRef(effort?.onPick);
	effortPickRef.current = effort?.onPick;
	const pickEffortChoice = useCallback((rung: string | null) => {
		onCloseRef.current();
		effortPickRef.current?.(rung);
	}, []);
	/* Freeze the drawn chosen level through exit so the dot and source line do
	 * not jump under the closing sheet; `visible` is false on the close commit,
	 * and reopening refreshes the ref on the open render. */
	const frozenEffortChosen = useRef(effort?.chosen ?? null);
	if (visible) frozenEffortChosen.current = effort?.chosen ?? null;

	const modelLead = (
		<>
			{editable && !(model.pickDefaultAsModel ?? false) ? (
				<SourceLine chosen={model.chosen} />
			) : null}
			{model.failure !== null ? (
				<View className="px-3 pb-2">
					<Alert
						severity="warning"
						action={{
							label: t("mobile.computers.retry"),
							onPress: model.onRetry,
							loading: model.retrying,
							testID: CONTROL.homeModelPickerRetry,
						}}
					>
						{model.failure}
					</Alert>
				</View>
			) : null}
			{/* No default named (an older daemon, or none resolved): the explicit
			 *  "use this computer's default" row is the way back to sending no model
			 *  (#174, D1). With a named default its own row carries that meaning. */}
			{fallbackRow !== null ? (
				<Pressable
					accessibilityRole={ROLE.button}
					accessibilityLabel={t("mobile.home.options.default_model")}
					accessibilityState={state({
						selected: fallbackRow.selected,
						disabled: !editable,
					})}
					disabled={!editable}
					onPress={pickDefault}
					testID={CONTROL.homeDefaultModel}
				>
					<View className="min-h-11 flex-row items-center gap-2 px-3">
						<Text className="min-w-0 flex-1 text-body-sm text-ink">
							{t("mobile.home.options.default_model")}
						</Text>
						{fallbackRow.selected ? (
							<Text className="shrink-0 text-accent" aria-hidden>
								✓
							</Text>
						) : null}
					</View>
				</Pressable>
			) : null}
		</>
	);

	return (
		<ModelSheet
			visible={visible}
			onClose={onClose}
			title={t("mobile.chrome.composer.run_settings_title")}
			summary={summary}
			error={error}
			preface={editable ? null : <FixedLine />}
			headings={{
				model: t("mobile.home.picker.model_title"),
				effort: t("mobile.home.picker.effort_title"),
			}}
			effort={
				effort && (
					<EffortChoices
						{...effort}
						chosen={visible ? effort.chosen : frozenEffortChosen.current}
						onPick={pickEffortChoice}
						editable={effortEditable}
					/>
				)
			}
			effortTestID={CONTROL.homeEffortPicker}
			modelTestID={CONTROL.homeModelPicker}
			modelLead={modelLead}
			models={model.models}
			rowStates={rowStates}
			summaryPending={model.pendingSelector != null}
			onPickModel={pickModel}
			loading={model.loading}
			failed={model.failure !== null}
		/>
	);
};

/**
 * The 28 pt leading mark of an identity row (D-S14): the agent's picture
 * through the existing `/v1/agents/{id}/avatar` path when the relay names one,
 * else a `Bot` (agent) or `Users` (team) glyph on a `surface` disc. Decorative:
 * the row's spoken label already names the kind and the name.
 */
export const IdentityMark = ({
	kind,
	agentId,
	avatarSha256,
	size = HEADER_AVATAR_PT,
}: {
	kind: "agent" | "team" | "default";
	agentId?: string | null;
	avatarSha256?: string | null;
	size?: number;
}) => {
	const glyph = useTokenColor("ink-muted");
	const uri = useAgentAvatarUri(
		kind === "agent" && agentId && avatarSha256
			? { agentId, sha256: avatarSha256 }
			: null,
		size,
	);
	if (uri !== null) return <AgentAvatarImage uri={uri} size={size} />;
	const Glyph = kind === "team" ? Users : Bot;
	return (
		<View
			accessible={false}
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
			className="items-center justify-center rounded-full bg-surface"
			style={{ width: size, height: size }}
		>
			<Glyph size={Math.round(size * 0.57)} color={glyph} />
		</View>
	);
};

/** A team row's second line: "Led by {manager} · N members", dropping any
 *  part the relay did not send (D-S14). */
const teamSubtitle = (row: IdentityRow): string | null => {
	if (row.manager !== null && row.memberCount !== null)
		return t("mobile.home.identity.team_subtitle", {
			manager: row.manager,
			count: row.memberCount,
		});
	if (row.manager !== null)
		return t("mobile.home.identity.team_led_by", { manager: row.manager });
	if (row.memberCount !== null)
		return t("mobile.home.identity.team_members", { count: row.memberCount });
	return null;
};

/** What a row says to a screen reader (D-S22): name, kind, then the subtitle. */
const rowSpoken = (row: IdentityRow): string =>
	row.kind === "team"
		? row.manager !== null
			? t("mobile.home.identity.row_team_led", {
					name: row.label,
					manager: row.manager,
				})
			: t("mobile.home.identity.row_team", { name: row.label })
		: row.description !== ""
			? t("mobile.home.identity.row_agent_described", {
					name: row.label,
					description: row.description,
				})
			: t("mobile.home.identity.row_agent", { name: row.label });

type IdentityOptionRowProps = {
	row: IdentityRow;
	band: "recent" | "main";
	disabled: boolean;
	/** The resolved language. `t()` reads the locale at CALL time, and this row
	 * is memoised with a custom comparator, so the value has to be one of the
	 * compared props: without it a language switch leaves the old subtitle and
	 * accessibility label on screen. */
	locale: string | null;
	/** Stable for the sheet's life: the row calls it with its own `row`. */
	onPick: (row: IdentityRow) => void;
};

/**
 * One identity row — memoised on the fields it DRAWS, not on the row object.
 * `identitySheet` builds fresh row objects for every match on a query change
 * (and the roster's own rows are rebuilt by the resolver), so an identity
 * comparison would never hold. The comparator is what keeps a keystroke that
 * leaves a row untouched from reconciling its Pressable, avatar hooks and Text
 * hosts.
 */
const IdentityOptionRow = memo(
	function IdentityOptionRow({
		row,
		band,
		disabled,
		locale: _locale,
		onPick,
	}: IdentityOptionRowProps) {
		const subtitle =
			row.kind === "team"
				? teamSubtitle(row)
				: row.description !== ""
					? row.description
					: null;
		return (
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={rowSpoken(row)}
				accessibilityState={state({ selected: row.selected, disabled })}
				disabled={disabled}
				onPress={() => onPick(row)}
				testID={homeIdentityRowId(row.kind, row.name, band)}
			>
				{/* `min-h-14` with a subtitle, the kit's `min-h-11` single line without
				 *  one (D-S14), so a row never pads out an empty second line. */}
				<View
					className={cx(
						"flex-row items-center gap-3 px-3 py-1.5",
						subtitle !== null ? "min-h-14" : "min-h-11",
					)}
				>
					<IdentityMark
						kind={row.kind}
						agentId={row.agentId}
						avatarSha256={row.avatarSha256}
					/>
					<View className="min-w-0 flex-1">
						<Text
							className={cx(
								"text-body-sm",
								disabled ? "text-ink-disabled" : "text-ink",
							)}
							numberOfLines={2}
						>
							{row.label}
						</Text>
						{subtitle !== null ? (
							/* Steps down with the title when the row is inert (D10), and one
							 *  line so rows keep one rhythm (D9); the title keeps two, which is
							 *  what tells two long names with one prefix apart. */
							<Text
								className={cx(
									"text-meta",
									disabled ? "text-ink-disabled" : "text-ink-muted",
								)}
								numberOfLines={1}
							>
								{subtitle}
							</Text>
						) : null}
					</View>
					{row.selected ? (
						<Text className="shrink-0 text-accent" aria-hidden>
							✓
						</Text>
					) : null}
				</View>
			</Pressable>
		);
	},
	(a, b) =>
		a.band === b.band &&
		a.disabled === b.disabled &&
		a.locale === b.locale &&
		a.onPick === b.onPick &&
		a.row.kind === b.row.kind &&
		a.row.name === b.row.name &&
		a.row.label === b.row.label &&
		a.row.description === b.row.description &&
		a.row.manager === b.row.manager &&
		a.row.memberCount === b.row.memberCount &&
		a.row.agentId === b.row.agentId &&
		a.row.avatarSha256 === b.row.avatarSha256 &&
		a.row.selected === b.row.selected,
);

const BandHeading = ({ label }: { label: string }) => (
	<Text
		accessibilityRole={ROLE.header}
		className="px-3 pt-2 pb-1 text-meta text-ink-dim"
	>
		{label}
	</Text>
);

export type IdentityPickerProps = {
	visible: boolean;
	onClose: () => void;
	/** The relay licenses `agent`/`team` starts. `false` (an older Local
	 *  Operator) shows ONLY the explanation (D-S15). */
	supported: boolean;
	/** The roster read, `null` while it is pending or after it failed. */
	roster: IdentityRoster | null;
	loading: boolean;
	/** The read failed (transport or `degraded`): its sentence, with Retry. */
	failure: string | null;
	onRetry: () => void;
	retrying: boolean;
	recents: readonly StartTarget[];
	chosen: StartTarget | null;
	/** `false` once the start is in flight or done: rows go inert (D-S20). */
	editable: boolean;
	/** `null` is "Default agent": the start then names no target. */
	onPick: (target: StartTarget | null) => void;
	/** The control that opened the sheet, which takes focus back on close; a
	 *  list is a fallback order (`Sheet`). */
	returnFocusTestID?: string | readonly string[];
};

/**
 * "Start this chat with" — one sheet, one list, commit on tap (D-S11): Default
 * agent, Recent, Teams, Agents. What it offers and in which order is
 * `identitySheet`'s decision (tested in `start-targets.test.ts`); this lays it
 * out with the model picker's language — pinned search above
 * `START_TARGET_SEARCH_THRESHOLD`, the same loading line, the same Alert+Retry.
 */
export const IdentityPicker = ({
	visible,
	onClose,
	supported,
	roster,
	loading,
	failure,
	onRetry,
	retrying,
	recents,
	chosen,
	editable,
	onPick,
	returnFocusTestID,
}: IdentityPickerProps) => {
	/* The picker is a memo boundary's parent: its own copy is read through the
	 * call-time `t()`, so subscribe here and pass the value to the memoised row
	 * comparator below. */
	const locale = useLocaleFrame();
	const [query, setQuery] = useState("");
	/* A reopen before the exit lands cancels `onHidden` (useModalExit never calls
	 * it), so the search would otherwise come back with the old query and view. */
	useEffect(() => {
		if (visible) setQuery("");
	}, [visible]);
	/* A pick changes `chosen` and the recents band while the closing Sheet is
	 * still on screen for its exit. Snapshot the inputs only while visible true:
	 * otherwise the click rebuilt the whole unfiltered roster (82 Pressables for
	 * one team pick) under the finger. The next open reads the fresh values. */
	const liveView = useMemo(
		() => ({ roster, query, recents, chosen }),
		[roster, query, recents, chosen],
	);
	const closingView = useRef(liveView);
	if (visible) closingView.current = liveView;
	const shownView = closingView.current;
	const sheet = useMemo(() => identitySheet(shownView), [shownView]);
	/* The search is cleared once the Sheet is really hidden, not in the close
	 * commit: clearing it then would repaint the exit with the unfiltered list. */
	const onHidden = useCallback(() => setQuery(""), []);
	const close = () => {
		onClose();
	};
	const pick = (target: StartTarget | null) => {
		onPick(target);
		close();
	};
	/* A row's handler has to be the SAME function for its whole life or the memo
	 * comparator never holds. `pick` closes over fresh `onPick`/`close` closures
	 * each render, so the row calls the latest one through a ref instead. */
	const latestPick = useRef(pick);
	latestPick.current = pick;
	const pickRow = useCallback((row: IdentityRow) => {
		latestPick.current({ kind: row.kind, name: row.name, label: row.label });
	}, []);
	const searchable = supported && sheet.searchable;
	const defaultRow = (selected: boolean) => (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={t("mobile.home.identity.default_agent")}
			accessibilityState={state({
				selected: selected,
				disabled: !editable,
			})}
			disabled={!editable}
			onPress={() => pick(null)}
			testID={CONTROL.homeIdentityDefault}
		>
			<View className="min-h-11 flex-row items-center gap-3 px-3 py-1.5">
				<IdentityMark kind="default" />
				<Text
					className={cx(
						"min-w-0 flex-1 text-body-sm",
						editable ? "text-ink" : "text-ink-disabled",
					)}
				>
					{t("mobile.home.identity.default_agent")}
				</Text>
				{selected ? (
					<Text className="shrink-0 text-accent" aria-hidden>
						✓
					</Text>
				) : null}
			</View>
		</Pressable>
	);
	const lead = (
		<>
			{!editable ? <FixedLine /> : null}
			{failure !== null ? (
				<View className="px-3 pb-2">
					<Alert
						severity="warning"
						action={{
							label: t("mobile.computers.retry"),
							onPress: onRetry,
							loading: retrying,
							testID: CONTROL.homeIdentityRetry,
						}}
					>
						{failure}
					</Alert>
				</View>
			) : null}
			{searchable ? (
				<View className="px-3 pb-2">
					<Input
						label={t("mobile.home.identity.search")}
						value={query}
						onChangeText={setQuery}
						autoCapitalize="none"
						testID={CONTROL.homeIdentitySearch}
					/>
				</View>
			) : null}
		</>
	);
	return (
		<Sheet
			visible={visible}
			onClose={close}
			onHidden={onHidden}
			title={t("mobile.home.identity.sheet_title")}
			testID={CONTROL.homeIdentityPicker}
			pinned={searchable ? lead : undefined}
			returnFocusTestID={returnFocusTestID}
		>
			{!supported ? (
				<>
					<Text className="px-3 pb-2 text-body-sm text-ink-muted">
						{t("mobile.home.identity.unsupported")}
					</Text>
					{/* A pick held from before the relay stopped licensing it (an older
					 *  build restarted mid-draft, a restored record) is refused at Send
					 *  with "choose the default agent" — so this sheet must offer that
					 *  way out (PR #358 U2). With no pick there is nothing to clear. */}
					{chosen !== null ? defaultRow(false) : null}
				</>
			) : (
				<>
					{searchable ? null : lead}
					{sheet.defaultRow !== null
						? defaultRow(sheet.defaultRow.selected)
						: null}
					{sheet.recent.length > 0 ? (
						<View>
							<BandHeading label={t("mobile.home.identity.band_recent")} />
							{sheet.recent.map((row) => (
								<IdentityOptionRow
									key={`recent-${row.kind}-${row.name}`}
									row={row}
									band="recent"
									disabled={!editable}
									locale={locale}
									onPick={pickRow}
								/>
							))}
						</View>
					) : null}
					{sheet.bands.map((band) => (
						<View key={band.kind}>
							{sheet.showHeadings || sheet.recent.length > 0 ? (
								<BandHeading
									label={
										band.kind === "teams"
											? t("mobile.home.identity.band_teams")
											: t("mobile.home.identity.band_agents")
									}
								/>
							) : null}
							{band.rows.map((row) => (
								<IdentityOptionRow
									key={`${row.kind}-${row.name}`}
									row={row}
									band="main"
									disabled={!editable}
									locale={locale}
									onPick={pickRow}
								/>
							))}
						</View>
					))}
					{loading ? (
						<LoadingLine />
					) : sheet.empty ? (
						<Text className="px-3 py-2 text-body-sm text-ink-dim">
							{t("mobile.home.identity.empty")}
						</Text>
					) : sheet.noMatches ? (
						<Text className="px-3 py-2 text-body-sm text-ink-dim">
							{t("mobile.home.identity.no_matches", { query: query.trim() })}
						</Text>
					) : null}
				</>
			)}
		</Sheet>
	);
};
