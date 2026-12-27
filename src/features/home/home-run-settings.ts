import type { ModelEntry, SessionSummary } from "@/contracts";
import {
	type CatalogueRead,
	type HomeModelRow,
	homeModelRows,
} from "@/features/home/home-defaults";
import {
	type CatalogueDefault,
	type EffortOffer,
	homeChips,
	homeRunSettingsCustom,
} from "@/features/home/picker-model";
import type { ComposerChip } from "@/features/session/chip-labels";
import { sessionChipLabels } from "@/features/session/session-chips";

/** What Home's run-settings control and sheet show: one reading for the label,
 *  the dot, the tick and the effort, so no two of them can name different models. */
export type HomeRunSettings = Readonly<{
	chips: Readonly<{ model: ComposerChip; effort: ComposerChip | null }>;
	/** The control's non-default dot. */
	custom: boolean;
	rows: readonly HomeModelRow[];
	/** `null` leaves the section out: the chat reported no effort, and the phone
	 *  cannot say whether its model has one. */
	effort: Readonly<{
		offer: EffortOffer;
		chosen: string | null;
		defaultEffort: string | null;
	}> | null;
}>;

export type HomeRunSettingsInput = {
	/** The chat on screen, `null` before it exists. */
	sessionId: string | null;
	sessions: readonly Pick<
		SessionSummary,
		"session_id" | "model_label" | "effort"
	>[];
	connected: boolean;
	modelsRead: CatalogueRead;
	models: readonly ModelEntry[];
	catalogueDefault: CatalogueDefault;
	/** The reader's picks for the NEXT start; they say nothing about a chat that
	 *  already runs, and outlive it. */
	chosenModel: ModelEntry | null;
	chosenEffort: string | null;
	offer: EffortOffer;
	defaultEffort: string | null;
	/** The adopted chat's live settings projection, when the runtime reported
	 *  it. Fresher than the sessions-list row (which only moves on the next
	 *  list refresh) and the runtime's own record of what a switch landed. */
	projection?: {
		readonly model_selector: string;
		readonly model_label: string;
		readonly effort: string;
	} | null;
	/** The optimistic live switch shown ahead of the projection until the
	 *  runtime confirms or refuses it — the chips and the picked row move on
	 *  the press, never only after the next list/projection frame. */
	optimistic?: {
		readonly model: ModelEntry | null;
		readonly effort: string | null;
	} | null;
};

/** The catalogue row a running model's `provider/model_id` names. A bare id is
 *  matched only when the label has no provider: another provider's row of the
 *  same id is not the model that runs. */
const runningEntry = (
	label: string,
	models: readonly ModelEntry[],
): ModelEntry | null =>
	models.find(
		(model) =>
			model.selector === label ||
			`${model.provider}/${model.model_id}` === label,
	) ??
	(label.includes("/")
		? null
		: (models.find((model) => model.model_id === label) ?? null));

/**
 * Before the chat exists, the reader's picks for the start (or the computer's
 * defaults). Once it exists, what the CHAT reports in its own list row: a pending
 * or refused switch leaves that row alone, and a confirmed one moves it, so
 * nothing here gets ahead of the chat. Until the row says a model none is named;
 * the start's pick would be a guess, and it survives into the next chat.
 */
export const homeRunSettings = (
	input: HomeRunSettingsInput,
): HomeRunSettings => {
	const { sessionId, models, catalogueDefault } = input;
	const rows = homeModelRows({
		models,
		optionModel: input.chosenModel,
		defaultSelector: catalogueDefault?.selector ?? null,
	});
	if (sessionId === null)
		return {
			chips: homeChips(input),
			custom: homeRunSettingsCustom(input),
			rows,
			effort: {
				offer: input.offer,
				chosen: input.chosenEffort,
				defaultEffort: input.defaultEffort,
			},
		};

	const chat = input.sessions.find((row) => row.session_id === sessionId);
	const rowLabel = chat?.model_label ?? "";
	const rowEffort = chat?.effort ?? "";
	const optimisticModel = input.optimistic?.model ?? null;
	const optimisticEffort = input.optimistic?.effort ?? null;
	const live = input.projection
		? {
				model_selector: input.projection.model_selector ?? "",
				model_label: input.projection.model_label ?? "",
				effort: input.projection.effort ?? "",
			}
		: null;
	/* The optimistic pick leads (the press moves the chips at once), then the
	 * live projection, then the list row — a registry copy that only moves when
	 * the list refreshes, and a pending or refused switch leaves it alone. */
	const label =
		optimisticModel !== null
			? optimisticModel.selector
			: live !== null
				? live.model_selector || live.model_label || rowLabel
				: rowLabel;
	const effort = optimisticEffort ?? (live !== null ? live.effort : rowEffort);
	const running = optimisticModel ?? runningEntry(label, models);
	const known = label !== "" && !!catalogueDefault;
	const runsDefault =
		known && (running?.selector ?? label) === catalogueDefault.selector;
	const defaultEffort = runsDefault ? (catalogueDefault.effort ?? null) : null;
	return {
		chips: sessionChipLabels({
			projection:
				optimisticModel !== null
					? {
							model_label: optimisticModel.selector,
							model_selector: optimisticModel.selector,
							effort,
						}
					: live !== null
						? {
								model_label: live.model_label,
								model_selector: live.model_selector,
								effort,
							}
						: chat === undefined
							? null
							: { model_label: rowLabel, model_selector: rowLabel, effort },
			row: null,
			models,
			connection: !input.connected
				? "unreachable"
				: chat === undefined || input.modelsRead === "loading"
					? "loading"
					: "connected",
			ended: false,
		}),
		custom:
			known &&
			(!runsDefault ||
				(effort !== "" && defaultEffort !== null && effort !== defaultEffort)),
		// "Use the computer's default" is a start's choice; a chat runs one model.
		rows: rows.flatMap((row) =>
			row.kind === "model"
				? [{ ...row, selected: row.model.selector === running?.selector }]
				: [],
		),
		effort:
			effort === ""
				? null
				: {
						offer: {
							kind: "ladder",
							rungs: running?.efforts?.includes(effort)
								? running.efforts
								: [effort],
							exact: true,
						},
						chosen: effort,
						defaultEffort,
					},
	};
};
