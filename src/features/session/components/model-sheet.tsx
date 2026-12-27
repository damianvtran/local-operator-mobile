import {
	memo,
	type ReactElement,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	ActivityIndicator,
	Platform,
	Pressable,
	SectionList,
	type SectionListProps,
	Text,
	View,
} from "react-native";

import type { ModelEntry } from "@/contracts";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import { effortLabel } from "@/features/home/picker-model";
import { MODEL_SEARCH_THRESHOLD } from "@/features/home/picker-search-threshold";
import type {
	RunSettingLock,
	RunSettingSection,
} from "@/features/session/composer-controls";
import {
	buildModelSections,
	type ModelSection,
} from "@/features/session/model-picker-list";
import {
	rankRecentModels,
	rememberModelSelection,
	useModelRecents,
} from "@/features/session/model-recents";
import { t } from "@/i18n";
import { haptic } from "@/lib/haptics";
import {
	CONTROL,
	effortRungId,
	modelOptionId,
	ROLE,
	SURFACE,
	state,
} from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Sheet } from "@/ui/components";
import { Alert } from "@/ui/components/alert";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { Input } from "@/ui/components/input";
import { SectionHeader } from "@/ui/components/section-header";
import { useSheetBodyScroll } from "@/ui/components/sheet-body-scroll";
import { useComposedDir } from "@/ui/direction";
import { CONTROL_DISABLED_INK, cx } from "@/ui/variants";

/**
 * The run-settings sheet: the model list and the effort rungs, together
 * (`docs/ux/flows.md` F-6.7; issue #325).
 *
 * **The array's order IS the ranking** (`contract.md` §3.9): the daemon ranks the
 * catalogue, so this renders it as given and never re-sorts. Grouping by provider
 * is the one transformation applied, and it is stable — providers appear in the
 * order their first model did, and models keep their relative order inside a group.
 *
 * A disconnected model is shown, not hidden, and is not selectable: a model the
 * catalogue knows about but the provider is not signed in for is the answer to
 * "why is my model missing", and hiding it turns a diagnosable state into an
 * absence.
 */
interface ProviderGroup {
	provider: string;
	models: ModelEntry[];
}

/** Stable grouping: first-seen provider order, wire order within a group. */
export const groupByProvider = (models: ModelEntry[]): ProviderGroup[] => {
	const groups: ProviderGroup[] = [];
	const seen = new Map<string, ProviderGroup>();
	for (const model of models) {
		const existing = seen.get(model.provider);
		if (existing) {
			existing.models.push(model);
			continue;
		}
		const group: ProviderGroup = { provider: model.provider, models: [model] };
		seen.set(model.provider, group);
		groups.push(group);
	}
	return groups;
};

/** A model's identity as the projection spells it. */
export const selectorOf = (model: ModelEntry): string =>
	`${model.provider}/${model.model_id}`;

/** `ActivityIndicator size="small"`'s own layout box on iOS and web (RNW's
 *  `styles.small`), which is what an iOS paint scale has to divide by. */
const SPINNER_INTRINSIC_PT = 20;
/** The pending mark's painted diameter, pt: the ✓ glyph's visual weight in the
 *  row's trailing slot, so a pending row keeps a chosen-row affordance that
 *  reads as progress (never a static ellipsis) without widening the slot the
 *  ✓ + badge already asked for. */
const PENDING_SPINNER_PT = 14;

/** The platform's own spinner at the trailing slot's weight. Decorative: the
 *  row's spoken label carries the pending word and `busy` state, so the mark
 *  itself is hidden from assistive tech. iOS's view manager lays the wheel out
 *  at its intrinsic 20 pt whatever `size` is passed, so the paint is scaled
 *  there (the same rule as `list-row.tsx`'s `Spinner`). */
const PendingSpinner = ({ color }: { color: string }) =>
	Platform.OS === "ios" ? (
		<View
			style={{
				transform: [{ scale: PENDING_SPINNER_PT / SPINNER_INTRINSIC_PT }],
			}}
			aria-hidden
		>
			<ActivityIndicator
				size="small"
				color={color}
				accessibilityElementsHidden
				importantForAccessibility="no"
			/>
		</View>
	) : (
		<ActivityIndicator
			size={PENDING_SPINNER_PT}
			color={color}
			accessibilityElementsHidden
			importantForAccessibility="no"
		/>
	);

/**
 * One model row, shared by the session's model sheet and the home's model picker
 * so a model reads the same wherever it is chosen: `model.name` as the primary
 * (`contract.md` §3.9: `name` is the display string; `label` is the selector
 * parity string on resellers and paints raw `openrouter/...` ids), an optional
 * provider route subtitle when a heading does not already name the provider,
 * the words "not connected" on a row that cannot be picked, ✓ on the effective
 * model, and — home only — a trailing badge naming where the value comes from
 * ("Default" / "This chat", design spec §6).
 */
export const ModelOptionRow = ({
	model,
	selected: isSelected,
	onPress,
	badge = null,
	disabled: lockedOut = false,
	pending = false,
	showRoute = false,
}: {
	model: ModelEntry;
	selected: boolean;
	onPress: () => void;
	badge?: string | null;
	/** A live switch to this row is staged and awaiting the runtime's verdict:
	 *  the optimistic selection already sits here, so the ✓ is drawn as a
	 *  pending mark and the row reports `busy` until it confirms or reverts. */
	pending?: boolean;
	/** The whole picker is read-only (a started conversation's options are
	 *  fixed). Separate from `disconnected`: that one changes the label's ink and
	 *  words, this one only the press. */
	disabled?: boolean;
	/** Paint the raw provider slug under the name (Recents and flat search rows,
	 *  where no provider heading carries the route). Default `false`. */
	showRoute?: boolean;
}) => {
	/* t() and effortLabel() read the live catalogue without subscribing:
	 * this row self-subscribes so memoised ModelListRow parents cannot pin it. */
	useLocaleFrame();
	const disconnected = model.connected === false;
	/* ONE predicate for the press gate and the label's ink (the guard in
	 *  `model-sheet.test.ts`): a row that cannot be pressed — not connected, or the
	 *  whole picker read-only — wears the kit's disabled-label ink, and only then. */
	const inert = disconnected || lockedOut;
	const notConnected = t("mobile.home.picker.not_connected");
	/* The pending word is both spoken (the label below) and the reason the ✓
	 *  slot shows a spinner: a pending row must not read as an overflow glyph
	 *  or as a plain selected row (design D2/D4). */
	const switching = t("mobile.chrome.composer.run_settings_switching");
	const accentInk = useTokenColor("accent");
	/* Shared by the visible line and the accessible name so the spoken name opens
	 *  with the exact words on screen (WCAG 2.5.3 Label in Name). */
	const primary = model.name || model.model_id;
	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={`${primary}${showRoute ? `, ${model.provider}` : ""}${disconnected ? `, ${notConnected}` : ""}${badge !== null ? `, ${badge}` : ""}${pending ? `, ${switching}` : ""}`}
			accessibilityState={state({
				selected: isSelected,
				disabled: inert,
				busy: pending,
			})}
			/* react-native-web ignores accessibilityState (the module comment at
			 *  EffortRungRow records this): aria-busy is what the web build reads. */
			aria-busy={pending}
			disabled={inert}
			onPress={onPress}
			testID={modelOptionId(model.model_id)}
		>
			<View className="min-h-11 flex-row items-center gap-2 px-3 py-1.5">
				<View className="min-w-0 flex-1 gap-0.5">
					<Text
						/* A disconnected row is genuinely inactive: `disconnected` is the same
						 *  predicate as the `disabled` on the Pressable above, so SC 1.4.3
						 *  exempts this text and `ink-disabled` would conform. It is still the
						 *  wrong ink: the label NAMES the model, and the kit's disabled-label
						 *  ink is `CONTROL_DISABLED_INK` (`ink-dim`) — the rule Button, Chip and
						 *  the disabled field already follow. `ink-disabled` measured 2.96:1
						 *  light / 1.99:1 dark on the sheet's own `elevated` surface, and
						 *  `ink-dim` measures 6.14 / 5.25 there.
						 *
						 *  The unavailability does not rest on the ink: the row also renders the
						 *  words "not connected" beside it, so nothing is lost by lifting the
						 *  label to a readable role. */
						className={cx(
							"text-body-sm",
							inert ? CONTROL_DISABLED_INK : "text-ink",
						)}
						numberOfLines={1}
					>
						{primary}
					</Text>
					{showRoute ? (
						<Text className="text-meta text-ink-dim" numberOfLines={1}>
							{model.provider}
						</Text>
					) : null}
				</View>
				{disconnected ? (
					<Text className="shrink-0 text-meta text-ink-dim">
						{notConnected}
					</Text>
				) : null}
				{/* `center`: the row is `items-center`, and the badge's default
				 *  `self-start` would pin it to the row's top edge (design D1). */}
				{badge !== null ? <Badge label={badge} align="center" /> : null}
				{pending ? (
					/* The ✓ slot becomes an accent spinner: the row keeps its chosen
					 *  affordance and the motion reads as progress, not truncation (D2). */
					<View className="shrink-0" aria-hidden>
						<PendingSpinner color={accentInk} />
					</View>
				) : isSelected ? (
					<Text className="shrink-0 text-accent" aria-hidden>
						✓
					</Text>
				) : null}
			</View>
		</Pressable>
	);
};

/**
 * One effort rung: a radio dot and the rung's name. Shared by the session's effort
 * sheet (which shows the daemon's word, `label === rung`) and the home's effort
 * picker (which shows the translated name and a "Default"/"This chat" badge), so
 * the two read as one control.
 */
export const EffortRungRow = ({
	rung,
	label,
	selected,
	onPress,
	badge = null,
	disabled = false,
	pending = false,
	compact = false,
	testID,
}: {
	rung: string;
	label: string;
	selected: boolean;
	onPress: () => void;
	/** The rung a staged effort switch is waiting on: optimistic dot + busy. */
	pending?: boolean;
	/** Defaults to the rung's own id; the home's "this computer's level" row is
	 *  not a rung and names itself. */
	testID?: string;
	badge?: string | null;
	disabled?: boolean;
	/** Hug the label instead of filling the row, so the rungs wrap side by side
	 *  in `EffortRungGroup` (design round 1, D1). The 44 pt touch floor stays. */
	compact?: boolean;
}) => {
	const switching = t("mobile.chrome.composer.run_settings_switching");
	const accentInk = useTokenColor("accent");
	return (
		<Pressable
			accessibilityRole={ROLE.radio}
			accessibilityLabel={
				badge !== null
					? `${label}, ${badge}${pending ? `, ${switching}` : ""}`
					: `${label}${pending ? `, ${switching}` : ""}`
			}
			/* `checked` as well as `selected`: a radio's native state is `checked`.
			 *  react-native-web does not read `accessibilityState` at all, so neither
			 *  reaches the web build — there the rung the reader is on went unannounced
			 *  (UX U9, QA Q3). `aria-checked` is the ARIA state for role=radio; native
			 *  ignores it in favour of the state above, so the two are written together,
			 *  as `segmented.tsx` does. */
			accessibilityState={{
				...state({ selected, disabled, busy: pending }),
				checked: selected,
			}}
			aria-checked={selected}
			aria-busy={pending}
			disabled={disabled}
			onPress={onPress}
			testID={testID ?? effortRungId(rung)}
			/* A compact rung is capped at the line and may shrink: RN's default
			 *  `flexShrink: 0` let `Среднее · По умолчанию` run to x=358 in a 303 pt
			 *  group at 320 pt / 200 % and clip its badge, the #325 failure again
			 *  (round 2 F1/Q5). Its label and badge then wrap inside the rung. */
			className={compact ? "max-w-full shrink" : undefined}
		>
			<View
				className={cx(
					"min-h-11 flex-row items-center gap-2 px-3",
					compact ? "flex-wrap" : null,
				)}
			>
				{/* Only the selected rung paints its dot; the others keep the 8 pt slot
				 *  so labels do not shift. An unselected `bg-hairline` dot measured
				 *  1.23:1 dark / 1.44:1 light on `elevated` — under the 3:1 non-text
				 *  floor, and read as an indent rather than a state (design D5, the
				 *  relay's model sheet dropped it for the same reason). The selected
				 *  state does not rest on the dot alone: the row is announced checked. */}
				<View
					className={cx(
						"h-2 w-2 rounded-full",
						selected ? "bg-accent" : "bg-transparent",
					)}
				/>
				<Text
					className={cx(
						compact
							? "shrink font-mono text-mono"
							: "min-w-0 flex-1 font-mono text-mono",
						disabled ? CONTROL_DISABLED_INK : "text-ink",
					)}
				>
					{label}
				</Text>
				{badge !== null ? <Badge label={badge} align="center" /> : null}
				{pending ? (
					/* Motion, not a static ellipsis: the selected dot already paints the
					 *  optimistic value, and the accent spinner says it is still being
					 *  confirmed (design D2). Decorative — the label carries the word. */
					<View className="shrink-0" aria-hidden>
						<PendingSpinner color={accentInk} />
					</View>
				) : null}
			</View>
		</Pressable>
	);
};

/**
 * The effort rungs as ONE compact radio group: each rung hugs its label and the
 * group wraps, so five rungs take two 44 pt lines at 390 pt instead of five
 * full rows, and the group sits near the top of the run-settings sheet (design
 * round 1, D1). Each rung keeps its row's dot, `aria-checked` and badge.
 */
export const EffortRungGroup = ({ children }: { children: ReactNode }) => (
	<View
		accessibilityRole={ROLE.radiogroup}
		className="flex-row flex-wrap py-1"
		testID={SURFACE.effortRungs}
	>
		{children}
	</View>
);

/**
 * The static-row run-settings sheet (issue #325). The PRODUCT hosts — the home /
 * new-session picker and the session's `SessionRunSettingsSheet` — no longer
 * render this: both share `ModelSheet` below (Recents, pinned search, virtualised
 * SectionList). This remains the plain stacked form for callers that hand in
 * ready-made rows, such as the sample gallery (`src/features/sample/session.tsx`).
 *
 * WHY ONE SHEET. The relay accepts exactly two run parameters besides the
 * folder — the model and the effort (`provider`/`model_id`/`effort` at start,
 * `set_model`/`set_effort` in a session) — and the effort's ladder is the
 * MODEL's, so they are one question answered in two parts. The two chips that
 * opened two sheets were cut to `Claude` on iOS.
 *
 * WHAT IS ABOVE THE FOLD (design round 1, D1). The current values ("Opus 5 ·
 * High") lead, then the effort rungs as one compact wrapping group, then the
 * model list. Effort first because it is short and frequent; a model picked
 * below visibly changes the rungs above. A refused change shows here, above
 * both sections, while the sheet stays open (round 1 R2/D2).
 *
 * A pick COMMITS in one press. The PRODUCT hosts (home/new-session picker and
 * the session's `SessionRunSettingsSheet`) render their rows through
 * `ModelSheet` below, whose `pick` closes the sheet synchronously and paints the
 * switch's pending state on the composer (spinner on the run-settings control)
 * until the runtime confirms it; a host that passes ready-made rows here keeps
 * the sheet open after its own `onPress`, so a model and its effort can be set
 * in one visit. Each section keeps the old sheet's id (`modelTestID`,
 * `effortTestID`), so a flow that asked for the model sheet finds the list.
 */
export const RunSettingsSheet = ({
	visible,
	onClose,
	headings,
	summary = null,
	error = null,
	preface = null,
	model,
	effort,
	modelTestID,
	effortTestID,
}: {
	visible: boolean;
	onClose: () => void;
	/** The two section headings, in the host's own catalogue words. */
	headings: { model: string; effort: string };
	/** The current model and effort, as the chips named them (`runSettingsSummary`). */
	summary?: string | null;
	/** A refused change, in the kit's own words. */
	error?: string | null;
	/** A line that applies to both sections (the home's "options are fixed"). */
	preface?: ReactNode;
	model: ReactNode;
	/** `null` draws no effort section at all (`{ kind: "hidden" }`). */
	effort: ReactNode;
	modelTestID: string;
	effortTestID: string;
}) => {
	/* The summary leads with the model's Latin name, so on an RTL page its base
	 *  would follow that letter and sit on the left under right-aligned
	 *  headings (design round 4, D2). */
	// t() below reads the live catalogue but does not subscribe.
	useLocaleFrame();
	const composedDir = useComposedDir();
	return (
		<Sheet
			visible={visible}
			onClose={onClose}
			title={t("mobile.chrome.composer.run_settings_title")}
			/* Two lines, not an ellipsis, at 320 pt and 200 % text (the sidebar
			 *  view sheet's rule, QA round 1 Q2). */
			titleLines={2}
			testID={SURFACE.runSettingsSheet}
		>
			{summary !== null ? (
				<View className="px-3 pb-2" testID={SURFACE.runSettingsSummary}>
					<Text
						/* No caller style prop may join this element: the spread IS the
						 *  native style (`@/ui/direction`). */
						{...composedDir}
						className="font-mono text-mono text-ink"
					>
						{summary}
					</Text>
				</View>
			) : null}
			{error !== null ? (
				<View className="px-3 pb-2">
					<Alert severity="error">{error}</Alert>
				</View>
			) : null}
			{preface}
			{effort === null ? null : (
				<View testID={effortTestID}>
					{/* On the rows' own 12 pt inset, so a heading and its rows share one
					 *  leading edge. */}
					<View className="px-3">
						<SectionHeader label={headings.effort} />
					</View>
					{effort}
				</View>
			)}
			<View testID={modelTestID}>
				<View className="px-3">
					<SectionHeader label={headings.model} />
				</View>
				{model}
			</View>
		</Sheet>
	);
};

/** The read-only form of a section: the reason, then the value, never a list of
 * rows that are all disabled. */
const LockedSetting = ({ lock }: { lock: RunSettingLock }) => (
	<View className="gap-1 px-3 pb-2">
		<Text className="text-body-sm text-ink-muted">{lock.reason}</Text>
		{lock.value !== null ? (
			<Text className="text-body text-ink">{lock.value}</Text>
		) : null}
	</View>
);

/** One model row's state when the host decorates rows (the home's badges and
 *  read-only state); the session varies only the selected row. */
export type ModelRowState = {
	selected: boolean;
	badge: string | null;
	disabled: boolean;
	/** A live switch to this row is staged and not yet confirmed. */
	pending?: boolean;
};

/**
 * A model row inside the virtualised list. Memoised on primitives so a parent
 * re-render (a streaming session, a draft keystroke) never repaints rows whose
 * state did not move; the list mounts only the visible window to begin with.
 */
const ModelListRow = memo(function ModelListRow({
	model,
	selected,
	badge,
	disabled,
	pending = false,
	pick,
	showRoute = false,
}: {
	model: ModelEntry;
	selected: boolean;
	badge: string | null;
	disabled: boolean;
	pending?: boolean;
	pick: (model: ModelEntry) => void;
	showRoute?: boolean;
}) {
	const onPress = useCallback(() => pick(model), [pick, model]);
	return (
		<ModelOptionRow
			model={model}
			selected={selected}
			badge={badge}
			disabled={disabled}
			pending={pending}
			onPress={onPress}
			showRoute={showRoute}
		/>
	);
});

/** The list's sticky section heading: the translated Recents title (by section
 *  kind, not by comparing titles — a provider may be named "Recents"), or the
 *  provider's raw slug, with a quiet row count on the trailing edge. Identical
 *  chrome for Recents and providers (Recents stands out by position, not by a
 *  second style). Flat search results carry `kind: "results"` and draw NO
 *  heading. The ground MUST be the sheet's opaque `bg-elevated` so rows scrolling
 *  beneath a stuck header never bleed through it, and `min-h-8` keeps it compact.
 *  The asymmetric `pt-3 pb-0` puts the label's clear space ABOVE (16.5 dp inside
 *  the bar) at >2× below (6 dp) so the heading binds to the group that follows it
 *  (design review round 1 D1). No `mt-*` margin here: an iOS sticky cell includes
 *  its margins, which opens a transparent strip above the stuck bar. */
const ModelSectionHeading = ({ section }: { section: ModelSection }) => {
	/* ModelSheet's header callback is []-memoised; self-subscribe so the
	 * translated Recents heading still repaints. */
	useLocaleFrame();
	if (section.kind === "results") return null;
	return (
		<View
			accessibilityRole={ROLE.header}
			className="min-h-8 flex-row items-center justify-between gap-2 bg-elevated px-3 pt-3 pb-0"
		>
			<Text
				className="min-w-0 flex-1 text-meta font-medium text-ink-muted"
				numberOfLines={1}
			>
				{section.kind === "recents"
					? t("mobile.home.picker.recents")
					: section.title}
			</Text>
			<Text className="shrink-0 text-meta tabular-nums text-ink-dim">
				{String(section.data.length)}
			</Text>
		</View>
	);
};

/** The opaque inter-section spacer drawn after each browse group but the last.
 *  It goes through `renderSectionFooter`, NOT `SectionSeparatorComponent`: RN's
 *  `VirtualizedSectionList` renders the global `SectionSeparatorComponent` as the
 *  LEADING separator of every section's first row (`_renderItem`:
 *  `LeadingSeparatorComponent={infoIndex === 0 ? this.props.SectionSeparatorComponent : undefined}`)
 *  as well as the trailing one (`_getSeparatorComponent`), which would wedge a gap
 *  between a sticky header and its own rows. A section footer is its own
 *  non-sticky cell — only header indices are pushed into `stickyHeaderIndices` —
 *  so it scrolls away and the stuck bar stays flush at the scroller top with no
 *  transparent strip above it. `h-5` (20 dp) is the measured gap: with the
 *  heading's `pt-3 pb-0` it keeps clear space above the next label at ≥2× the
 *  space below it on both 1-line and 2-line rows (design round 1 D1). */
const SectionGap = () => <View className="h-5 bg-elevated" />;

/** The virtualised list that IS the list-mode sheet body. It sits INSIDE the
 *  Sheet's body so it can read the body context: it fills the capped height
 *  (flexGrow from a zero min-height), reports its scroll facts to the Sheet
 *  (callers that pin their own sticky headers pass `pinnedTopFade={false}` so
 *  the fade is not drawn; cue reporting still runs harmlessly), and carries the
 *  bottom gutter in its content container so the last row can scroll clear of
 *  the home indicator. */
type ModelListBodyProps = Pick<
	SectionListProps<ModelEntry, ModelSection>,
	"keyExtractor" | "renderItem" | "renderSectionHeader"
> & {
	sections: ModelSection[];
	header: ReactElement;
	footer: ReactElement | null;
	/** Draw the opaque inter-section gap between browse groups (`renderSectionFooter`).
	 *  False while searching so the flat result list keeps its prior spacing. */
	sectionGap?: boolean;
};

const ModelListBody = ({
	sections,
	keyExtractor,
	renderItem,
	renderSectionHeader,
	header,
	footer,
	sectionGap = false,
}: ModelListBodyProps) => {
	const bodyScroll = useSheetBodyScroll();
	/* ONE gap after each browse group but the last; never for flat results, and
	 *  never between the rows inside a group (a section footer is a separate list
	 *  cell, not an item separator). */
	const renderSectionFooter = useCallback(
		({ section }: { section: ModelSection }) =>
			!sectionGap ||
			section.kind === "results" ||
			section === sections[sections.length - 1] ? null : (
				<SectionGap />
			),
		[sectionGap, sections],
	);
	return (
		<SectionList<ModelEntry, ModelSection>
			testID={SURFACE.modelList}
			sections={sections}
			keyExtractor={keyExtractor}
			renderItem={renderItem}
			renderSectionHeader={renderSectionHeader}
			renderSectionFooter={sectionGap ? renderSectionFooter : undefined}
			ListHeaderComponent={header}
			ListFooterComponent={footer}
			stickySectionHeadersEnabled={true}
			keyboardShouldPersistTaps="handled"
			initialNumToRender={12}
			maxToRenderPerBatch={12}
			windowSize={9}
			scrollEventThrottle={16}
			style={LIST_FILL}
			contentContainerStyle={{
				paddingBottom: bodyScroll?.contentBottomPadding ?? 24,
			}}
			onLayout={(event) =>
				bodyScroll?.reportBodyScroll({
					viewport: event.nativeEvent.layout.height,
				})
			}
			onContentSizeChange={(_width, height) =>
				bodyScroll?.reportBodyScroll({ content: height })
			}
			onScroll={(event) =>
				bodyScroll?.reportBodyScroll({
					y: event.nativeEvent.contentOffset.y,
				})
			}
		/>
	);
};

/** The list fills the sheet's capped body: flexGrow grows it inside the
 *  definite pinned height, flexShrink clamps a long content to the maxHeight
 *  when no pinned slot holds the cap, and minHeight: 0 lets it shrink. */
const LIST_FILL = { flexGrow: 1, flexShrink: 1, minHeight: 0 };

type ModelSheetProps = {
	visible: boolean;
	onClose: () => void;
	title: string;
	summary?: string | null;
	error?: string | null;
	preface?: ReactNode;
	/** The two section headings, in the host's own catalogue words. */
	headings: { model: string; effort: string };
	/** The effort section's content, or null to draw no effort section. */
	effort?: ReactNode;
	effortTestID: string;
	modelTestID: string;
	/** Drawn above the model list (the home's source line, catalogue-read
	 *  failure Alert + Retry, and "Default model" row). Hidden while searching
	 *  UNLESS `failed` is true: Home's failure Alert and its only in-sheet Retry
	 *  live here and must stay reachable while a stale catalogue is searched. */
	modelLead?: ReactNode;
	/** Drawn INSTEAD of the list (a locked / read-only model section). */
	modelLocked?: ReactNode;
	models: readonly ModelEntry[];
	/** Row states keyed by selector for hosts with badges / read-only rows. */
	rowStates?: ReadonlyMap<string, ModelRowState>;
	/** The selected selector for hosts without `rowStates` (the session). */
	selectedModel?: string;
	/** The selector whose live switch is pending confirmation (same meaning as
	 *  `ModelRowState.pending`, for hosts without `rowStates`). */
	pendingSelector?: string;
	/** Draw the quiet pending line under the summary (spinner + `Switching…`) while
	 *  a live switch the summary already shows optimistically awaits the runtime's
	 *  verdict. Cleared by the host on confirm/revert (design D5). */
	summaryPending?: boolean;
	onPickModel: (model: ModelEntry) => void;
	loading?: boolean;
	failed?: boolean;
	/** A host-specific status block under the list (the session's stored
	 *  catalogue read failure with its Retry). */
	status?: ReactNode;
};

/**
 * The ONE virtualised model-and-effort sheet, shared by the session and the
 * home/new-session pickers.
 *
 * WHAT CHANGED AND WHY. A real catalogue is ~962 models; mounting every row in
 * a ScrollView made opening the sheet and every parent re-render while it was
 * open rebuild thousands of elements. Now:
 *   - the WHOLE body is ONE virtualised `SectionList` inside `Sheet
 *     scroll={false}`: the summary, error, preface, effort rungs and model
 *     heading live in its `ListHeaderComponent`, so they scroll with the rows
 *     while the list keeps the full capped body height (fixed siblings above a
 *     `flexShrink: 1` list squeezed it to nothing at 320×568 — review round 1);
 *   - only the visible window is mounted (`ModelListRow` is memoised, sections
 *     are memoised);
 *   - a closed sheet builds NO rows and mounts only the closed shell (the list
 *     stays mounted through the exit animation via `onHidden`, so the
 *     open/close animation is unchanged);
 *   - browsing shows Recents first (frecency ledger, `model-recents.ts`,
 *     switchable rows only), then provider groups in first-seen catalogue order
 *     with the wire order kept under sticky provider headers; the recents ORDER
 *     is frozen for the visit so a pick does not move rows under the reader's
 *     finger (it applies on the next open);
 *   - a search field is pinned ABOVE the body from the first frame once the
 *     catalogue is long enough to earn one (`MODEL_SEARCH_THRESHOLD`); typing
 *     swaps the header rungs/groups for ONE flat server-ordered match list
 *     (`filterModels`) so matches sit immediately under the field, each showing
 *     its provider route subtitle.
 *
 * SEARCH PINNING SUPERSEDES #335's SCROLL-REVEAL. #335 (maintainer ruling
 * 2026-11-24) pinned the search only once the reader scrolled to the models,
 * because the one ScrollView carried the field off screen under the keyboard.
 * Here the list scrolls inside the capped body and the search lives in the
 * Sheet's `pinned` slot: it can never scroll away, so it is pinned from the
 * first frame for the whole visit and the scroll-reveal rule is retired.
 */
export const ModelSheet = memo(function ModelSheet({
	visible,
	onClose,
	title,
	summary = null,
	error = null,
	preface = null,
	headings,
	effort = null,
	effortTestID,
	modelTestID,
	modelLead = null,
	modelLocked = null,
	models,
	rowStates,
	selectedModel = "",
	pendingSelector,
	summaryPending = false,
	onPickModel,
	loading = false,
	failed = false,
	status = null,
}: ModelSheetProps) {
	/* Footer and search labels read t() at render inside this memo boundary. */
	useLocaleFrame();
	const accentInk = useTokenColor("accent");
	const [query, setQuery] = useState("");
	/* Body mounts on the first open and stays through the exit animation
	 *  (`onHidden`), so closing animates the list out and reopening animates it
	 *  in — while a sheet that was never opened renders no rows at all. */
	const [bodyMounted, setBodyMounted] = useState(visible);
	/* Whether the last exit reached `onHidden`. A reopen before that cancels the
	 * exit (useModalExit never calls it), so the opening edge also clears. */
	const hiddenByExit = useRef(false);
	useEffect(() => {
		if (!visible) return;
		setBodyMounted(true);
		if (!hiddenByExit.current) setQuery("");
		hiddenByExit.current = false;
	}, [visible]);
	const composedDir = useComposedDir();

	const recents = useModelRecents();
	const rankedRecents = useMemo(
		() => rankRecentModels(recents, Date.now()).map((entry) => entry.selector),
		[recents],
	);
	/* Freeze the recents rows for the visit: a pick writes the ledger and
	 *  re-ranks it, which would move Recents under the finger (the picked row
	 *  jumps to the front) while the sheet is still open. Snapshot on open and
	 *  apply the new order on the next open. */
	const [visitRecents, setVisitRecents] = useState<string[]>(rankedRecents);
	const [visitOpen, setVisitOpen] = useState(visible);
	if (visible !== visitOpen) {
		setVisitOpen(visible);
		if (visible) setVisitRecents(rankedRecents);
	}
	const recentSelectors = visitRecents;
	const showBody = visible || bodyMounted;
	const sections = useMemo(
		() =>
			showBody && modelLocked === null
				? buildModelSections(models, recentSelectors, query)
				: [],
		[showBody, modelLocked, models, recentSelectors, query],
	);
	const searchable =
		modelLocked === null && models.length > MODEL_SEARCH_THRESHOLD;

	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const close = useCallback(() => {
		onCloseRef.current();
	}, []);
	const onPickRef = useRef(onPickModel);
	onPickRef.current = onPickModel;
	/* Close and commit in ONE press (one batched commit): the sheet never floats
	 *  open waiting on a relay switch; `close` is `[]`-memoised so row callbacks
	 *  stay stable. Refusals reach the host's composer error line. */
	const pick = useCallback(
		(model: ModelEntry) => {
			/* Touch feedback belongs to the press itself, not to a banner after
			 * the relay answers. Every model row in the app renders through this
			 * `ModelSheet` (Home/new-chat, session and subagent), so one selection
			 * tick covers them all. Disconnected rows are inert (`disabled` on the
			 * Pressable); the guard keeps a synthetic call from ticking for one. */
			if (model.connected !== false) haptic("selection");
			close();
			onPickRef.current(model);
		},
		[close],
	);
	/* The search clears after the exit, not in the close commit: doing it while
	 * the virtualised list is still on screen rebuilt it unfiltered (all rows
	 * beneath a closing surface) for the one frame the reader can still see. */
	const hideBody = useCallback(() => {
		setBodyMounted(false);
		setQuery("");
		hiddenByExit.current = true;
	}, []);

	const keyExtractor = useCallback((item: ModelEntry) => item.selector, []);
	const renderSectionHeader = useCallback(
		({ section }: { section: ModelSection }) => (
			<ModelSectionHeading section={section} />
		),
		[],
	);
	const renderItem = useCallback(
		({ item, section }: { item: ModelEntry; section: ModelSection }) => {
			const rowState = rowStates?.get(item.selector);
			const selected = rowStates
				? (rowState?.selected ?? false)
				: selectorOf(item) === selectedModel;
			const badge = rowStates ? (rowState?.badge ?? null) : null;
			const disabled = rowStates ? (rowState?.disabled ?? false) : false;
			const pending = rowStates
				? (rowState?.pending ?? false)
				: item.selector === pendingSelector;
			return (
				<ModelListRow
					model={item}
					selected={selected}
					badge={badge}
					disabled={disabled}
					pending={pending}
					pick={pick}
					showRoute={section.kind === "recents" || section.kind === "results"}
				/>
			);
		},
		[rowStates, selectedModel, pendingSelector, pick],
	);

	if (!visible && !bodyMounted) {
		return (
			<Sheet
				visible={false}
				onClose={close}
				title={title}
				titleLines={2}
				testID={SURFACE.runSettingsSheet}
				scroll={false}
			>
				{null}
			</Sheet>
		);
	}

	const searching = query.trim() !== "";
	const noMatches = searching && sections.length === 0;

	/* The scrolling header inside the list body: summary, refused change,
	 *  preface, effort section and the model lead. A 12 pt top pad when the
	 *  pinned search sits above the body keeps it off the search hairline; a
	 *  16 pt bottom pad in browse lifts the FIRST section heading off this block
	 *  with the same ≥2:1 top-heavy binding as the gap-separated groups below
	 *  (design review round 1 D1). While searching, everything except a
	 *  refused-change Alert steps aside so matches appear right under the pinned
	 *  field — except `modelLead` when `failed` is true, so Home's catalogue-read
	 *  failure Alert and its only in-sheet Retry stay over the stale rows (code
	 *  round 1 R1-M1). `modelTestID` stays mounted because flows and tests key
	 *  on it to know the model region exists. No `headings.model` eyebrow here:
	 *  the sticky Recents/provider headings below name each group themselves. */
	const header = (
		<View
			testID={SURFACE.runSettingsHeader}
			className={!searchable ? undefined : searching ? "pt-3" : "pt-3 pb-4"}
		>
			{!searching && summary !== null ? (
				<View className="gap-1 px-3 pb-2" testID={SURFACE.runSettingsSummary}>
					<Text
						{...composedDir}
						className="font-mono text-mono text-ink-muted"
						numberOfLines={1}
					>
						{summary}
					</Text>
					{summaryPending ? (
						/* The summary paints the optimistic value the chips already name;
						 *  without this line it read as settled while the switch was still
						 *  pending (design D5). The spinner + word clear with the state. */
						<View
							className="flex-row items-center gap-1.5"
							role={ROLE.status}
							accessibilityLiveRegion="polite"
							testID={SURFACE.runSettingsPending}
						>
							<PendingSpinner color={accentInk} />
							<Text className="text-meta text-ink-muted">
								{t("mobile.chrome.composer.run_settings_switching")}
							</Text>
						</View>
					) : null}
				</View>
			) : null}
			{error !== null ? (
				<View className="px-3 pb-2">
					<Alert severity="error">{error}</Alert>
				</View>
			) : null}
			{!searching ? preface : null}
			{!searching && effort !== null ? (
				<View testID={effortTestID}>
					{/* On the rows' own 12 pt inset, so a heading and its rows share one
					 *  leading edge. */}
					<View className="px-3">
						<SectionHeader label={headings.effort} />
					</View>
					{effort}
				</View>
			) : null}
			<View testID={modelTestID}>
				{modelLocked !== null
					? modelLocked
					: !searching || failed
						? modelLead
						: null}
			</View>
		</View>
	);

	/* While a locked / read-only model section is shown, `modelLocked` already
	 *  names the state; the `loading` and `model_empty` branches would repeat it
	 *  as a second `Loading…` / `No models available` under the lock (design
	 *  round 1 D3). The session's `status` (read-failure copy + Retry) and the
	 *  refused-change `error` Alert keep their prior behaviour. */
	const footer =
		modelLocked !== null ? (
			status !== null ? (
				<View>{status}</View>
			) : null
		) : loading ? (
			<Text className="px-3 py-2 text-body-sm text-ink-dim">
				{t("mobile.home.picker.loading")}
			</Text>
		) : status !== null ? (
			<View>{status}</View>
		) : !failed && models.length === 0 ? (
			<Text className="px-3 py-2 text-body-sm text-ink-dim">
				{t("mobile.home.picker.model_empty")}
			</Text>
		) : noMatches ? (
			<Text className="px-3 py-2 text-body-sm text-ink-dim">
				{t("mobile.home.picker.model_no_match")}
			</Text>
		) : null;

	return (
		<Sheet
			visible={visible}
			onClose={close}
			onHidden={hideBody}
			title={title}
			titleLines={2}
			testID={SURFACE.runSettingsSheet}
			/* The body IS the virtualised SectionList below; the sheet must not
			 *  wrap it in its own ScrollView (that breaks windowing). */
			scroll={false}
			/* Sticky section headers sit flush under the pinned search hairline; a
			 *  24 px top gradient would wash them out. Opaque headers + hairline replace it. */
			pinnedTopFade={false}
			pinned={
				searchable ? (
					<View className="px-3 pb-2">
						<Input
							label={t("mobile.home.picker.model_search")}
							hideLabel
							placeholder={t("mobile.home.picker.model_search")}
							value={query}
							onChangeText={setQuery}
							autoCapitalize="none"
							testID={CONTROL.homeModelSearch}
						/>
					</View>
				) : undefined
			}
		>
			<ModelListBody
				sections={sections}
				keyExtractor={keyExtractor}
				renderItem={renderItem}
				renderSectionHeader={renderSectionHeader}
				header={header}
				footer={footer}
				sectionGap={!searching}
			/>
		</Sheet>
	);
});

const sameLock = (
	left: RunSettingLock | undefined,
	right: RunSettingLock | undefined,
): boolean => left?.reason === right?.reason && left?.value === right?.value;

const sameRunSettingSection = (
	left: RunSettingSection,
	right: RunSettingSection,
): boolean => {
	if (left.kind !== right.kind) return false;
	if (left.kind === "locked" && right.kind === "locked")
		return sameLock(left.lock, right.lock);
	if (left.kind === "ladder" && right.kind === "ladder")
		return (
			left.rungs === right.rungs ||
			(left.rungs.length === right.rungs.length &&
				left.rungs.every((rung, index) => rung === right.rungs[index]))
		);
	return true;
};

type SessionRunSettingsSheetProps = {
	visible: boolean;
	onClose: () => void;
	models: ModelEntry[];
	/** The projection's `model_selector` (`provider/model_id`). */
	selectedModel: string;
	selectedEffort: string;
	/** The selector / rung a staged live switch is waiting on: drawn optimistically
	 *  selected with a pending mark until confirmed or refused. */
	pendingModel?: string | null;
	pendingEffort?: string | null;
	loading?: boolean;
	/** The stored catalogue could not be read (an ended chat, PR #350). */
	failed?: boolean;
	onRetry?: () => void;
	model: RunSettingSection;
	effort: RunSettingSection;
	summary: string | null;
	error: string | null;
	onPickModel: (model: ModelEntry) => void;
	onPickEffort: (effort: string) => void;
	/** The sheets' ids when this is a SUBAGENT's run settings
	 *  (`SURFACE.subagentModelSheet`/`subagentEffortSheet`): the parent's sheet
	 *  can be on the same screen in the tablet split. */
	modelTestID?: string;
	effortTestID?: string;
	/** The locale frame: a TRIGGER so copy inside the memoised sheet follows a
	 *  language change (`useLocaleFrame`). */
	language?: string | null;
};

/** Props compare for the memoised session sheet: the callbacks are read through
 *  refs inside, so their identities (inline arrows on every session-screen
 *  render, including each streaming delta) never invalidate the sheet. */
function sameSessionSheetProps(
	prev: SessionRunSettingsSheetProps,
	next: SessionRunSettingsSheetProps,
): boolean {
	return (
		prev.visible === next.visible &&
		prev.models === next.models &&
		prev.selectedModel === next.selectedModel &&
		prev.selectedEffort === next.selectedEffort &&
		prev.pendingModel === next.pendingModel &&
		prev.pendingEffort === next.pendingEffort &&
		prev.loading === next.loading &&
		prev.failed === next.failed &&
		(prev.onRetry === undefined) === (next.onRetry === undefined) &&
		prev.summary === next.summary &&
		prev.error === next.error &&
		sameRunSettingSection(prev.model, next.model) &&
		sameRunSettingSection(prev.effort, next.effort) &&
		prev.modelTestID === next.modelTestID &&
		prev.effortTestID === next.effortTestID &&
		prev.language === next.language
	);
}

/**
 * The SESSION's run-settings sheet: the projection's model and ladder, applied
 * with `set_model` / `set_effort`. What each section shows is decided once, in
 * `sessionRunSettings` (pure, tested); this only draws it.
 *
 * **The array's order IS the ranking** (`contract.md` §3.9): models render as
 * given, grouped by provider in first-seen order (recents first, frecency-ranked).
 * Discrete rungs from the projection's own ladder, not a slider: a slider would
 * invent values between two rungs no provider accepts. The ✓ and the dot follow
 * the PROJECTION — the value the relay applied — so a refused tap never moves
 * them.
 */
export const SessionRunSettingsSheet = memo(function SessionRunSettingsSheet({
	visible,
	onClose,
	models,
	selectedModel,
	selectedEffort,
	pendingModel = null,
	pendingEffort = null,
	loading = false,
	failed = false,
	onRetry,
	model,
	effort,
	summary,
	error,
	onPickModel,
	onPickEffort,
	modelTestID = SURFACE.modelSheet,
	effortTestID = SURFACE.effortSheet,
}: SessionRunSettingsSheetProps) {
	/* t() and effortLabel() read the live catalogue without subscribing:
	 * self-subscribe so sameSessionSheetProps cannot pin stale sheet copy. */
	useLocaleFrame();
	/* Callbacks live in refs so the memo comparator can ignore their identity
	 *  (the session screen passes inline arrows that change on every streaming
	 *  render; the wiring test pins those arrows in its source). */
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const stableClose = useCallback(() => onCloseRef.current(), []);
	const onPickModelRef = useRef(onPickModel);
	onPickModelRef.current = onPickModel;
	const onRetryRef = useRef(onRetry);
	onRetryRef.current = onRetry;
	const stableRetry = useCallback(() => onRetryRef.current?.(), []);
	const pickModel = useCallback((entry: ModelEntry) => {
		/* The frecency ledger lives here so EVERY host of the session sheet
		 *  (the session screen, a subagent pane) records the pick once. Record the
		 *  model's own `selector`: the Recents lookup matches `ModelEntry.selector`,
		 *  so re-deriving `provider/model_id` here could silently drop a row. */
		void rememberModelSelection(entry.selector);
		onPickModelRef.current(entry);
	}, []);
	const onPickEffortRef = useRef(onPickEffort);
	onPickEffortRef.current = onPickEffort;
	const pickEffort = useCallback((rung: string) => {
		/* Close in the same press as the pick, like `ModelSheet`'s model rows. */
		onCloseRef.current();
		onPickEffortRef.current(rung);
	}, []);
	/* Freeze the drawn rung selection through exit, like `ModelSheet`'s roster
	 * freeze: `visible` is already false on the close commit, so the ref keeps
	 * the pre-pick rung while `selectedEffort` moves under the closing sheet;
	 * reopening refreshes it on the `visible === true` render. */
	const frozenEffortRef = useRef(selectedEffort);
	if (visible) frozenEffortRef.current = selectedEffort;
	const drawnEffort = visible ? selectedEffort : frozenEffortRef.current;

	const effortNode =
		effort.kind === "hidden" ? null : effort.kind === "locked" ? (
			<LockedSetting lock={effort.lock} />
		) : effort.kind === "ladder" ? (
			<EffortRungGroup>
				{effort.rungs.map((rung) => (
					<EffortRungRow
						key={rung}
						rung={rung}
						/* The summary's words (`effortLabel`), not the
						 *  daemon's `xhigh` (design round 2, D2). */
						label={effortLabel(rung)}
						compact
						selected={rung === drawnEffort}
						pending={pendingEffort === rung}
						onPress={() => pickEffort(rung)}
					/>
				))}
			</EffortRungGroup>
		) : (
			<Text className="px-3 pb-2 text-body-sm text-ink-muted">
				{t("mobile.home.picker.effort_none")}
			</Text>
		);

	const status = failed ? (
		<View className="px-3 py-2 gap-2">
			<Text className="text-body-sm text-ink-dim">
				{t("mobile.home.models_read_failed")}
			</Text>
			{onRetry ? (
				<Button
					label={t("mobile.computers.retry")}
					variant="outline"
					onPress={stableRetry}
					testID={CONTROL.sessionModelsRetry}
				/>
			) : null}
		</View>
	) : null;

	return (
		<ModelSheet
			visible={visible}
			onClose={stableClose}
			title={t("mobile.chrome.composer.run_settings_title")}
			summary={summary}
			error={error}
			headings={{
				model: t("mobile.session.sheet_title.model"),
				effort: t("mobile.session.sheet_title.effort"),
			}}
			effort={effortNode}
			effortTestID={effortTestID}
			modelTestID={modelTestID}
			modelLocked={
				model.kind === "locked" ? <LockedSetting lock={model.lock} /> : null
			}
			models={models}
			selectedModel={selectedModel}
			pendingSelector={pendingModel ?? undefined}
			summaryPending={pendingModel !== null || pendingEffort !== null}
			onPickModel={pickModel}
			loading={loading}
			failed={failed}
			status={status}
		/>
	);
}, sameSessionSheetProps);
