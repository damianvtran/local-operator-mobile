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
import type { BridgeAlertView } from "./alert-model";

const BODY = "text-body-read text-ink";
const WRAP =
	Platform.OS === "web"
		? ({ overflowWrap: "anywhere" } as TextStyle)
		: undefined;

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
	// The shared neutral badge carries the brand accent. Here only recovery gets
	// green; low severity, recovered severity and Test stay unfilled metadata.
	const shell =
		tone === "neutral"
			? "self-start rounded-sm border border-hairline px-2 py-0.5"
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

function AlertProse({ card }: { card: BridgeAlertView }) {
	const { accessibility, leafSelectable, selectionColor } = useTextSelection();
	return (
		<View className="gap-1">
			{card.title ? (
				<Text
					{...accessibility}
					accessibilityRole={ROLE.header}
					selectable={leafSelectable}
					selectionColor={selectionColor}
					className={cx(BODY, "font-semibold")}
					style={WRAP}
				>
					{card.title}
				</Text>
			) : null}
			{card.summary.length ? (
				<Text
					{...accessibility}
					selectable={leafSelectable}
					selectionColor={selectionColor}
					className={BODY}
					style={WRAP}
				>
					{card.summary.map((run, index) => (
						<Text
							// This is an immutable body; positions identify runs even when text repeats.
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
	const host = isolateRuns ? `\u2066${link.host}\u2069` : link.host;
	if (!link.label) return t("mobile.team_bridge.alert.open_on", { host });
	const label = isolateRuns ? `\u2068${link.label}\u2069` : link.label;
	return t("mobile.team_bridge.alert.open_labelled", { label, host });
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
	const { scale } = useTextScale();
	const { style: directionStyle, ...directionProps } = useComposedDir();
	const rtl =
		directionProps.dir === "rtl" || directionStyle?.writingDirection === "rtl";
	const resolved = card.status === "resolved";
	const count = card.group
		? t("mobile.team_bridge.alert.group_count", {
				total: card.group.total,
				resolved: new Intl.NumberFormat(locale).format(card.group.resolved),
			})
		: card.fireCount
			? t("mobile.team_bridge.alert.fire_count", { count: card.fireCount })
			: null;
	const time = card.clock ? messageTime(card.clock, locale) : "";
	const clock =
		time &&
		(resolved
			? t("mobile.team_bridge.alert.resolved_at", { time })
			: t("mobile.team_bridge.alert.last_fired", { time }));
	const claim = claimText(card.claim, card.status);
	return (
		<View
			testID={SURFACE.teamBridgeAlertCard}
			className="min-w-0 gap-2 rounded-md border border-hairline bg-sunken p-3"
		>
			<View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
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
					label={t("mobile.team_bridge.alert.status", { status: card.status })}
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
			</View>
			<SelectableMessage
				text={() =>
					[card.title, card.summary.map((run) => run.text).join("")]
						.filter(Boolean)
						.join("\n")
				}
				textClassName={BODY}
				host={host}
			>
				<AlertProse card={card} />
			</SelectableMessage>
			{count || clock || claim || card.labels.length ? (
				<View className="gap-1">
					{count || clock ? (
						<Text className="text-meta text-ink-muted">
							{[count, clock].filter(Boolean).join(" · ")}
						</Text>
					) : null}
					{claim ? (
						<Text className="text-meta text-ink-muted" style={WRAP}>
							{claim}
						</Text>
					) : null}
					{card.labels.length ? (
						<Text className="text-meta text-ink-muted" style={WRAP}>
							{card.labels.join(" · ")}
						</Text>
					) : null}
				</View>
			) : null}
			{card.links.length ? (
				<View className="border-t border-hairline">
					{card.links.map((link) => {
						const label = alertLinkLabel(link);
						return (
							<Pressable
								key={link.url}
								className="justify-center rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent"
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
									className="text-body-read text-accent underline"
									{...directionProps}
									style={[WRAP, directionStyle]}
								>
									{rtl ? alertLinkLabel(link, true) : label}
								</Text>
							</Pressable>
						);
					})}
				</View>
			) : null}
		</View>
	);
}
