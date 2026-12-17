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
	shortFingerprint,
} from "./alert-model";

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

function isolateLtr(value: string): string {
	return `\u2066${value}\u2069`;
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

function AlertProse({
	card,
	expanded,
	resolved,
}: {
	card: BridgeAlertView;
	expanded: boolean;
	resolved: boolean;
}) {
	const { accessibility, leafSelectable, selectionColor } = useTextSelection();
	return (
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
			{card.conciseSummary.length > 0 ? (
				<AlertRunsText
					runs={card.conciseSummary}
					className={BODY_MUTED}
					numberOfLines={expanded ? undefined : resolved ? 2 : 3}
				/>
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

function disclosureLabel(card: BridgeAlertView, expanded: boolean): string {
	if (expanded) return t("mobile.team_bridge.alert.details_hide");
	if (card.hasHiddenBody && card.labels.length > 0) {
		return t("mobile.team_bridge.alert.details_show_all", {
			count: card.labels.length,
		});
	}
	if (card.labels.length > 0) {
		return t("mobile.team_bridge.alert.details_show_labels", {
			count: card.labels.length,
		});
	}
	if (card.hasHiddenBody) {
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
	const { scale } = useTextScale();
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
		: card.batchCount
			? t("mobile.team_bridge.alert.batch_count", { count: card.batchCount })
			: card.fireCount
				? t("mobile.team_bridge.alert.fire_count", { count: card.fireCount })
				: null;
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
	const hasDetails = Boolean(
		card.hasHiddenBody || card.labels.length > 0 || card.fingerprint,
	);
	const showExpandedProse = card.hasHiddenBody && card.fullSummary.length > 0;
	const hasWellContentAboveId = showExpandedProse || card.labels.length > 0;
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
						scale={scale}
					/>
					<AlertBadge
						label={t("mobile.team_bridge.alert.status", {
							status: card.status,
						})}
						tone={resolved ? "success" : "neutral"}
						scale={scale}
						status
					/>
					{card.isTest ? (
						<AlertBadge
							label={t("mobile.team_bridge.alert.test_badge")}
							scale={scale}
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
										badgeLineClass(scale),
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
						{secondaryScope.length > 0 ? (
							<Text
								className="font-mono text-mono-sm text-ink-muted"
								{...directionProps}
								style={[WRAP, directionStyle]}
							>
								{secondaryScope
									.map((segment) => (rtl ? isolateLtr(segment) : segment))
									.join(" · ")}
							</Text>
						) : null}
					</View>
				) : null}

				{/* Zone 3: Clean Headline & Concise Symptom */}
				{card.headline ||
				card.ruleSubtitle ||
				card.conciseSummary.length > 0 ? (
					<SelectableMessage
						text={() =>
							[
								card.headline,
								card.ruleSubtitle,
								(expanded ? card.fullSummaryText : card.conciseSummaryText) ||
									card.fullSummaryText,
							]
								.filter(Boolean)
								.join("\n")
						}
						textClassName={BODY}
						host={host}
					>
						<AlertProse card={card} expanded={expanded} resolved={resolved} />
					</SelectableMessage>
				) : null}

				{/* Zone 4: Progressive Disclosure Bar + Expanded Inline Well */}
				{hasDetails ? (
					<View className="min-w-0 gap-1.5">
						<View className="min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-1">
							<Pressable
								accessibilityRole={ROLE.button}
								accessibilityState={{ expanded }}
								aria-expanded={expanded}
								onPress={() => setExpanded((prev) => !prev)}
								onLongPress={host?.onLongPress}
								className="min-w-0 flex-row items-center gap-1.5 rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent"
								style={{ minHeight: TOUCH_FLOOR }}
							>
								{expanded ? (
									<ChevronDown size={14} color={chevronColor} aria-hidden />
								) : rtl ? (
									<ChevronLeft size={14} color={chevronColor} aria-hidden />
								) : (
									<ChevronRight size={14} color={chevronColor} aria-hidden />
								)}
								<Text
									className="min-w-0 shrink text-meta font-medium text-ink-muted"
									style={WRAP}
								>
									{disclosureLabel(card, expanded)}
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
						{expanded ? (
							<View className="min-w-0 gap-2.5 rounded-sm border border-hairline bg-sunken p-2.5">
								{showExpandedProse ? (
									<SelectableMessage
										text={() => card.fullSummaryText}
										textClassName={BODY}
										host={host}
									>
										<AlertRunsText runs={card.fullSummary} className={BODY} />
									</SelectableMessage>
								) : null}
								{card.labels.length > 0 ? (
									<View className="min-w-0 gap-1">
										{card.labels.map((label) => (
											<View
												key={`${label.key}=${label.value}`}
												className="min-w-0 flex-row flex-wrap items-baseline gap-x-2"
											>
												<Text
													className="font-mono text-mono-sm text-ink-dim"
													{...directionProps}
													style={[WRAP, directionStyle]}
												>
													{rtl ? isolateLtr(label.key) : label.key}
												</Text>
												<Text
													selectable
													className="min-w-0 flex-1 font-mono text-mono-sm text-ink"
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
											selectable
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
					<View className="min-w-0 flex-row flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline pt-1">
						{card.links.map((link) => {
							const label = alertLinkLabel(link);
							return (
								<Pressable
									key={link.url}
									className="max-w-full flex-row items-center gap-1 rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent"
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
