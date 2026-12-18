import {
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ExternalLink,
} from "lucide-react-native";
import { useState } from "react";
import {
	Linking,
	Platform,
	Pressable,
	Text,
	type TextStyle,
	View,
} from "react-native";
import {
	type HostSelection,
	SelectableMessage,
	useTextSelection,
} from "@/features/session/components/selectable-message";
import { t } from "@/i18n";
import { messageTime } from "@/team-bridge/model";
import { ROLE, SURFACE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { useComposedDir } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { LARGE_TEXT_SCALE } from "@/ui/text-scale";
import { useTextScale } from "@/ui/text-scale-provider";
import {
	badgeClasses,
	badgeInkClasses,
	badgeLineClass,
	cx,
	type SemanticTone,
} from "@/ui/variants";
import {
	type AlertTextRun,
	type BridgeAlertRailTone,
	type BridgeAlertView,
	formatAlertVisualPlainSummary,
	shortFingerprint,
	type TeamBridgeVisual,
} from "./alert-model";
import { BridgeVisualList } from "./bridge-visual";

const BODY = "text-body-read text-ink";
const BODY_MUTED = "text-body-read text-ink-muted";
const WRAP =
	Platform.OS === "web"
		? ({ overflowWrap: "anywhere" } as TextStyle)
		: undefined;

const RAIL: Record<BridgeAlertRailTone, string> = {
	danger: "bg-danger",
	warning: "bg-warning",
	info: "bg-info",
	dim: "bg-ink-dim",
	success: "bg-success",
};

const CLAIM_GROUND = {
	unclaimed: "bg-sunken",
	claimed: "bg-sunken",
	waiting: "bg-warning-wash",
	escalated: "bg-danger-wash",
} as const;

const CLAIM_DOT = {
	unclaimed: "bg-ink-dim",
	claimed: "bg-success",
	waiting: "bg-warning",
	escalated: "bg-danger",
} as const;

// Phone-width single-paragraph thresholds for offering a "Show full alert"
// clamp: short alerts stay unclamped so nothing is silently truncated behind
// an ellipsis with no button, while multi-line walls fold cleanly behind Zone 4.
const RESOLVED_SUMMARY_CLAMP_CHARS = 110;
const FIRING_SUMMARY_CLAMP_CHARS = 160;

function isolateLtr(value: string): string {
	return `\u2066${value}\u2069`;
}

function isLongSummary(text: string, resolved: boolean): boolean {
	if (!text) return false;
	const charLimit = resolved
		? RESOLVED_SUMMARY_CLAMP_CHARS
		: FIRING_SUMMARY_CLAMP_CHARS;
	if (text.length > charLimit) return true;
	const maxNewlines = resolved ? 1 : 2;
	let newlines = 0;
	for (let i = 0; i < text.length; i += 1) {
		if (text.charCodeAt(i) === 10) {
			newlines += 1;
			if (newlines > maxNewlines) return true;
		}
	}
	return false;
}

function AlertBadge({
	label,
	scale,
	tone = "neutral",
	status = false,
}: {
	label: string;
	scale: number;
	tone?: SemanticTone;
	status?: boolean;
}) {
	// The shared neutral badge carries the brand accent. Here resolved/low/unknown
	// severity and Test stay neutral sunken pills, while active status badges use
	// an unfilled outline with a 3:1 control border so colour stays on SEV + rail.
	const shell =
		tone === "neutral"
			? status
				? "self-start rounded-sm border border-border-control bg-transparent px-2 py-0.5"
				: "self-start rounded-sm border border-hairline bg-sunken px-2 py-0.5"
			: badgeClasses(tone);
	const ink =
		tone === "neutral"
			? status
				? "text-ink"
				: "text-ink-muted"
			: tone === "info"
				? "text-info"
				: badgeInkClasses(tone);
	return (
		<View className={shell}>
			<Text
				className={cx(
					badgeLineClass(scale),
					"text-meta",
					ink,
					status && "font-semibold",
				)}
			>
				{label}
			</Text>
		</View>
	);
}

function AlertRunsText({
	runs,
	className,
	numberOfLines,
}: {
	runs: readonly AlertTextRun[];
	className: string;
	numberOfLines?: number;
}) {
	const { accessibility, leafSelectable, selectionColor } = useTextSelection();
	return (
		<Text
			{...accessibility}
			selectable={leafSelectable}
			selectionColor={selectionColor}
			numberOfLines={numberOfLines}
			className={className}
			style={WRAP}
		>
			{runs.map((run, index) => (
				<Text
					// Immutable alert prose; positions identify runs even when text repeats.
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					key={index}
					className={
						run.style === "strong"
							? "font-semibold"
							: run.style === "code"
								? "font-mono text-mono-sm"
								: undefined
					}
				>
					{run.text}
				</Text>
			))}
		</Text>
	);
}

function AlertSelectableBody({
	card,
	inlineVisuals,
	foldedVisuals,
	locale,
	expanded,
	resolved,
	rtl,
	hasDetails,
	hasExpandableBody,
	showExpandedProseInWell,
	hasWellContent,
	hasWellContentAboveId,
	chevronColor,
	directionProps,
	directionStyle,
	host,
	onToggleExpanded,
}: {
	card: BridgeAlertView;
	inlineVisuals: readonly TeamBridgeVisual[];
	foldedVisuals: readonly TeamBridgeVisual[];
	locale: string;
	expanded: boolean;
	resolved: boolean;
	rtl: boolean;
	hasDetails: boolean;
	hasExpandableBody: boolean;
	showExpandedProseInWell: boolean;
	hasWellContent: boolean;
	hasWellContentAboveId: boolean;
	chevronColor: string;
	directionProps: { dir?: "rtl" | "ltr" };
	directionStyle: TextStyle | undefined;
	host?: HostSelection;
	onToggleExpanded: () => void;
}) {
	const { accessibility, leafSelectable, selectionColor } = useTextSelection();
	// When expanded with distinct multi-paragraph/full prose in Zone 4's well,
	// omit the concise preview in Zone 3 so paragraph 1 never appears twice.
	// Also omit Zone 3's concise preview when it merely restates a rule-only B2
	// threshold strip shown immediately below in Zone 3.5.
	const showConciseSummary =
		card.conciseSummary.length > 0 &&
		!card.suppressDuplicateConciseSummary &&
		!(expanded && showExpandedProseInWell);
	// Never clamp with numberOfLines unless an expand button that reveals the
	// full alert is actually rendered.
	const conciseNumberOfLines =
		!expanded && hasExpandableBody ? (resolved ? 2 : 3) : undefined;
	const showZone3 = Boolean(
		card.headline || card.ruleSubtitle || showConciseSummary,
	);
	const showAboveZone4 = showZone3 || inlineVisuals.length > 0;

	return (
		<View className="min-w-0 gap-2">
			{/* Zone 3: Clean Headline & Concise Symptom */}
			{showZone3 ? (
				<View className="min-w-0 gap-1">
					{card.headline ? (
						<Text
							{...accessibility}
							accessibilityRole={ROLE.header}
							selectable={leafSelectable}
							selectionColor={selectionColor}
							className={cx(BODY, "font-semibold")}
							style={WRAP}
						>
							{card.headline}
						</Text>
					) : null}
					{card.ruleSubtitle ? (
						<Text
							{...accessibility}
							selectable={leafSelectable}
							selectionColor={selectionColor}
							className="font-mono text-mono-sm text-ink-dim"
							style={WRAP}
						>
							{card.ruleSubtitle}
						</Text>
					) : null}
					{showConciseSummary ? (
						<AlertRunsText
							runs={card.conciseSummary}
							className={BODY_MUTED}
							numberOfLines={conciseNumberOfLines}
						/>
					) : null}
				</View>
			) : null}

			{/* Zone 3.5: Structured Metric & Threshold Visuals (up to 2 inline on surface) */}
			{inlineVisuals.length > 0 ? (
				<BridgeVisualList
					visuals={inlineVisuals}
					locale={locale}
					resolved={resolved}
					onLongPress={host?.onLongPress}
				/>
			) : null}

			{/* Zone 4: Progressive Disclosure Bar + Expanded Inline Well */}
			{hasDetails ? (
				<View className={cx("min-w-0 gap-0", showAboveZone4 && "-mt-1.5")}>
					<View className="relative z-10 min-w-0 flex-row flex-wrap items-center gap-x-3 gap-y-1">
						<Pressable
							accessibilityRole={ROLE.button}
							accessibilityState={{ expanded }}
							aria-expanded={expanded}
							onPress={onToggleExpanded}
							onLongPress={host?.onLongPress}
							className="-mx-1.5 max-w-full min-w-0 shrink flex-row items-center gap-1.5 rounded-sm px-1.5 py-2 focus-visible:outline-2 focus-visible:outline-accent"
							style={{ minHeight: TOUCH_FLOOR }}
						>
							<View className="shrink-0">
								{expanded ? (
									<ChevronDown size={14} color={chevronColor} aria-hidden />
								) : rtl ? (
									<ChevronLeft size={14} color={chevronColor} aria-hidden />
								) : (
									<ChevronRight size={14} color={chevronColor} aria-hidden />
								)}
							</View>
							<Text
								className="min-w-0 shrink text-meta font-medium text-ink-muted"
								{...directionProps}
								style={[WRAP, directionStyle]}
							>
								{disclosureLabel(
									card,
									expanded,
									hasExpandableBody,
									foldedVisuals.length,
								)}
							</Text>
						</Pressable>
						{card.fingerprint ? (
							<Text
								className="ms-auto font-mono text-mono-sm text-ink-dim"
								{...directionProps}
								style={[WRAP, directionStyle]}
							>
								{rtl
									? isolateLtr(shortFingerprint(card.fingerprint))
									: shortFingerprint(card.fingerprint)}
							</Text>
						) : null}
					</View>
					{expanded && hasWellContent ? (
						<View className="-mt-1 min-w-0 gap-2.5 rounded-sm border border-hairline bg-sunken p-2.5">
							{showExpandedProseInWell ? (
								<AlertRunsText runs={card.fullSummary} className={BODY} />
							) : null}
							{foldedVisuals.length > 0 ? (
								<BridgeVisualList
									visuals={foldedVisuals}
									locale={locale}
									resolved={resolved}
									inSunkenWell
									onLongPress={host?.onLongPress}
								/>
							) : null}
							{card.labels.length > 0 ? (
								<View className="min-w-0 gap-1.5">
									{card.labels.map((label) => (
										<View
											key={`${label.key}\0${label.value}`}
											className="min-w-0 gap-0.5"
										>
											<Text
												className="font-mono text-mono-sm text-ink-dim"
												{...directionProps}
												style={[WRAP, directionStyle]}
											>
												{rtl ? isolateLtr(label.key) : label.key}
											</Text>
											<Text
												{...accessibility}
												selectable={leafSelectable}
												selectionColor={selectionColor}
												className="font-mono text-mono-sm text-ink"
												{...directionProps}
												style={[WRAP, directionStyle]}
											>
												{rtl ? isolateLtr(label.value) : label.value}
											</Text>
										</View>
									))}
								</View>
							) : null}
							{card.fingerprint ? (
								<View
									className={cx(
										"min-w-0 gap-0.5",
										hasWellContentAboveId && "border-t border-hairline pt-2",
									)}
								>
									<Text
										className="text-meta text-ink-dim"
										{...directionProps}
										style={directionStyle}
									>
										{t("mobile.team_bridge.alert.incident_id_label")}
									</Text>
									<Text
										{...accessibility}
										selectable={leafSelectable}
										selectionColor={selectionColor}
										className="font-mono text-mono-sm text-ink"
										{...directionProps}
										style={[WRAP, directionStyle]}
									>
										{rtl ? isolateLtr(card.fingerprint) : card.fingerprint}
									</Text>
								</View>
							) : null}
						</View>
					) : null}
				</View>
			) : null}
		</View>
	);
}

function claimText(
	claim: BridgeAlertView["claim"],
	status: BridgeAlertView["status"],
) {
	if (!claim) return null;
	if (claim.kind === "unclaimed") {
		return status === "resolved"
			? t("mobile.team_bridge.alert.resolved_unclaimed")
			: t("mobile.team_bridge.alert.unclaimed");
	}
	const who = claim.holder
		? claim.owner
			? t("mobile.team_bridge.alert.holder_for_owner", {
					holder: claim.holder,
					owner: claim.owner,
				})
			: claim.holder
		: t("mobile.team_bridge.alert.holder_unknown");
	return t("mobile.team_bridge.alert.taken_by", { state: claim.kind, who });
}

function alertLinkLabel(
	link: BridgeAlertView["links"][number],
	isolateRuns = false,
) {
	// The verified host is LTR; the sanitized vendor label can use either script.
	// Isolates are presentation only: the accessible name and URL stay unchanged.
	const host = isolateRuns ? isolateLtr(link.host) : link.host;
	if (!link.label) return t("mobile.team_bridge.alert.open_on", { host });
	const label = isolateRuns ? `\u2068${link.label}\u2069` : link.label;
	return t("mobile.team_bridge.alert.open_labelled", { label, host });
}

function disclosureLabel(
	card: BridgeAlertView,
	expanded: boolean,
	hasExpandableBody: boolean,
	foldedVisualCount: number,
): string {
	if (expanded) return t("mobile.team_bridge.alert.details_hide");
	if (foldedVisualCount > 0) {
		const combined = card.labels.length + foldedVisualCount;
		if (hasExpandableBody && card.labels.length > 0) {
			return t("mobile.team_bridge.alert.details_show_all_details", {
				count: combined,
			});
		}
		if (card.labels.length > 0) {
			return t("mobile.team_bridge.alert.details_show_details", {
				count: combined,
			});
		}
		if (hasExpandableBody) {
			return t("mobile.team_bridge.alert.details_show_body_and_visuals", {
				count: foldedVisualCount,
			});
		}
		return t("mobile.team_bridge.alert.details_show_visuals", {
			count: foldedVisualCount,
		});
	}
	if (hasExpandableBody && card.labels.length > 0) {
		return t("mobile.team_bridge.alert.details_show_all", {
			count: card.labels.length,
		});
	}
	if (card.labels.length > 0) {
		return t("mobile.team_bridge.alert.details_show_labels", {
			count: card.labels.length,
		});
	}
	if (hasExpandableBody) {
		return t("mobile.team_bridge.alert.details_show_body");
	}
	return t("mobile.team_bridge.alert.details_show");
}

function scopeSecondarySegments(context: BridgeAlertView["context"]): string[] {
	const segments: string[] = [];
	const location = [context.cluster, context.namespace]
		.filter(Boolean)
		.join(" / ");
	if (location) segments.push(location);
	if (context.region) segments.push(context.region);
	if (context.resource) {
		segments.push(
			context.resourceKind
				? `${context.resourceKind}: ${context.resource}`
				: context.resource,
		);
	} else {
		if (context.feature) segments.push(context.feature);
		if (context.team) segments.push(context.team);
	}
	return segments;
}

export function AlertCard({
	card,
	host,
	locale,
}: {
	card: BridgeAlertView;
	host?: HostSelection;
	locale: string;
}) {
	const [expanded, setExpanded] = useState(false);
	const { effectiveScale } = useTextScale();
	const chevronColor = useTokenColor("ink-muted");
	const accentColor = useTokenColor("accent");
	const { style: directionStyle, ...directionProps } = useComposedDir();
	const rtl =
		directionProps.dir === "rtl" || directionStyle?.writingDirection === "rtl";
	const resolved = card.status === "resolved";

	const count = card.group
		? t("mobile.team_bridge.alert.group_count", {
				total: card.group.total,
				resolved: new Intl.NumberFormat(locale).format(card.group.resolved),
			})
		: [
				card.batchCount
					? t("mobile.team_bridge.alert.batch_count", {
							count: card.batchCount,
						})
					: null,
				card.fireCount
					? t("mobile.team_bridge.alert.fire_count", { count: card.fireCount })
					: null,
			]
				.filter(Boolean)
				.join(" · ") || null;
	const time = card.clock ? messageTime(card.clock, locale) : "";
	const clock =
		time &&
		(resolved
			? t("mobile.team_bridge.alert.resolved_at", { time })
			: t("mobile.team_bridge.alert.last_fired", { time }));

	const secondaryScope = scopeSecondarySegments(card.context);
	const hasScope = Boolean(
		card.context.service ||
			card.context.environment ||
			secondaryScope.length > 0,
	);
	const inlineVisuals = card.visuals.slice(0, 2);
	const foldedVisuals = card.visuals.slice(2);
	const hasExpandableBody = Boolean(
		card.hasHiddenBody || isLongSummary(card.conciseSummaryText, resolved),
	);
	const hasDetails = Boolean(
		hasExpandableBody ||
			card.labels.length > 0 ||
			foldedVisuals.length > 0 ||
			card.fingerprint,
	);
	const showExpandedProseInWell =
		card.hasDistinctFullSummary && card.fullSummary.length > 0;
	const hasWellContentAboveId =
		showExpandedProseInWell ||
		foldedVisuals.length > 0 ||
		card.labels.length > 0;
	const hasWellContent = hasWellContentAboveId || Boolean(card.fingerprint);
	const hasSelectableBody = Boolean(
		card.headline ||
			card.ruleSubtitle ||
			card.conciseSummary.length > 0 ||
			card.fullSummary.length > 0 ||
			inlineVisuals.length > 0 ||
			hasDetails,
	);
	// `text-mono-sm` is not in CHROME_STEPS, so at 200% Dynamic Type it reaches
	// 24px — drop fixed 16px `leading-4` once `effectiveScale >= LARGE_TEXT_SCALE`
	// so ascenders/descenders never collide with the environment pill borders.
	const envPillLineClass =
		effectiveScale >= LARGE_TEXT_SCALE
			? undefined
			: badgeLineClass(effectiveScale);
	const claim = claimText(card.claim, card.status);

	return (
		<View
			testID={SURFACE.teamBridgeAlertCard}
			className="min-w-0 flex-row overflow-hidden rounded-md border border-hairline bg-surface"
		>
			<View
				aria-hidden
				className={cx("w-[3px] shrink-0", RAIL[card.railTone])}
			/>
			<View className="min-w-0 flex-1 gap-2 px-3 py-2.5">
				{/* Zone 1: Triage Status Bar */}
				<View className="min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-1">
					<AlertBadge
						label={
							card.level
								? t("mobile.team_bridge.alert.severity", {
										level: card.level,
										worst: card.group ? "yes" : "no",
									})
								: t("mobile.team_bridge.alert.severity_unknown")
						}
						tone={resolved ? "neutral" : card.tone}
						scale={effectiveScale}
					/>
					<AlertBadge
						label={t("mobile.team_bridge.alert.status", {
							status: card.status,
						})}
						tone={resolved ? "success" : "neutral"}
						scale={effectiveScale}
						status
					/>
					{card.isTest ? (
						<AlertBadge
							label={t("mobile.team_bridge.alert.test_badge")}
							scale={effectiveScale}
						/>
					) : null}
					{count ? (
						<Text
							className="text-meta text-ink-muted"
							{...directionProps}
							style={[WRAP, directionStyle]}
						>
							{count}
						</Text>
					) : null}
					{clock ? (
						<Text
							className="ms-auto text-meta text-ink-muted"
							{...directionProps}
							style={directionStyle}
						>
							{clock}
						</Text>
					) : null}
				</View>

				{/* Zone 2: Impact Identity Strip */}
				{hasScope ? (
					<View className="min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline pb-2">
						{card.context.service ? (
							<Text
								className="font-mono text-mono-sm font-semibold text-ink"
								{...directionProps}
								style={[WRAP, directionStyle]}
							>
								{rtl ? isolateLtr(card.context.service) : card.context.service}
							</Text>
						) : null}
						{card.context.environment ? (
							<View
								className={cx(
									"self-start rounded-xs border px-1.5 py-0.5",
									card.isProd
										? "border-border-control bg-sunken"
										: "border-hairline bg-transparent",
								)}
							>
								<Text
									className={cx(
										envPillLineClass,
										"font-mono text-mono-sm",
										card.isProd ? "font-medium text-ink" : "text-ink-muted",
									)}
									{...directionProps}
									style={[WRAP, directionStyle]}
								>
									{rtl
										? isolateLtr(card.context.environment)
										: card.context.environment}
								</Text>
							</View>
						) : null}
						{secondaryScope.map((segment, index) => (
							<Text
								// Ordered machine-scope segments; index disambiguates identical feature/team values.
								// biome-ignore lint/suspicious/noArrayIndexKey: see above
								key={`${index}\0${segment}`}
								className="font-mono text-mono-sm text-ink-muted"
								{...directionProps}
								style={[WRAP, directionStyle]}
							>
								{rtl ? isolateLtr(segment) : segment}
							</Text>
						))}
					</View>
				) : null}

				{/* Zones 3, 3.5 & 4 share ONE SelectableMessage so hostEntries never
				    clobbers or unregisters host.id across expand/collapse. */}
				{hasSelectableBody ? (
					<SelectableMessage
						text={() =>
							[
								card.headline,
								card.ruleSubtitle,
								card.fullSummaryText || card.conciseSummaryText,
								...card.visuals.map(formatAlertVisualPlainSummary),
							]
								.filter(Boolean)
								.join("\n") ||
							card.labels
								.map((label) => `${label.key}=${label.value}`)
								.join("\n") ||
							card.fingerprint ||
							""
						}
						textClassName={BODY}
						host={host}
					>
						<AlertSelectableBody
							card={card}
							inlineVisuals={inlineVisuals}
							foldedVisuals={foldedVisuals}
							locale={locale}
							expanded={expanded}
							resolved={resolved}
							rtl={rtl}
							hasDetails={hasDetails}
							hasExpandableBody={hasExpandableBody}
							showExpandedProseInWell={showExpandedProseInWell}
							hasWellContent={hasWellContent}
							hasWellContentAboveId={hasWellContentAboveId}
							chevronColor={chevronColor}
							directionProps={directionProps}
							directionStyle={directionStyle}
							host={host}
							onToggleExpanded={() => setExpanded((prev) => !prev)}
						/>
					</SelectableMessage>
				) : null}

				{/* Zone 5: Claim / Responder Strip */}
				{card.claim && claim ? (
					<View
						className={cx(
							"min-h-9 min-w-0 flex-row items-center gap-2 rounded-sm px-2.5 py-2",
							CLAIM_GROUND[card.claim.kind],
						)}
					>
						<View
							aria-hidden
							className={cx(
								"h-2 w-2 shrink-0 rounded-full",
								CLAIM_DOT[card.claim.kind],
							)}
						/>
						<Text
							className="min-w-0 flex-1 text-meta text-ink"
							{...directionProps}
							style={[WRAP, directionStyle]}
						>
							{claim}
						</Text>
					</View>
				) : null}

				{/* Zone 6: Verified Action Footer */}
				{card.links.length > 0 ? (
					<View className="min-w-0 flex-row flex-wrap items-center gap-x-4 gap-y-0 border-t border-hairline pt-1">
						{card.links.map((link) => {
							const label = alertLinkLabel(link);
							return (
								<Pressable
									key={link.url}
									className="-mx-1.5 max-w-full flex-row items-center gap-1 rounded-sm px-1.5 py-2 focus-visible:outline-2 focus-visible:outline-accent"
									style={{ minHeight: TOUCH_FLOOR }}
									accessibilityRole={ROLE.link}
									accessibilityLabel={label}
									onLongPress={host?.onLongPress}
									{...(Platform.OS === "web"
										? {
												href: link.url,
												hrefAttrs: {
													target: "_blank",
													rel: "noopener noreferrer",
												},
											}
										: {
												onPress: (event: { stopPropagation: () => void }) => {
													event.stopPropagation();
													void Linking.openURL(link.url).catch(() => {});
												},
											})}
								>
									<Text
										className="min-w-0 shrink text-meta font-medium text-accent underline"
										{...directionProps}
										style={[WRAP, directionStyle]}
									>
										{rtl ? alertLinkLabel(link, true) : label}
									</Text>
									<View className="shrink-0">
										<ExternalLink size={12} color={accentColor} aria-hidden />
									</View>
								</Pressable>
							);
						})}
					</View>
				) : null}
			</View>
		</View>
	);
}
