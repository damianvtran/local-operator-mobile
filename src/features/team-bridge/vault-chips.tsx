/**
 * Radient Vault references under a Team Bridge message.
 *
 * The desktop shows a pill whose hover card names the item and whose click opens
 * Console. Touch has no hover, so here the chip opens a small sheet with what
 * this viewer may know (name, type, expiry, availability) and one action, "Open
 * in Radient Console". Nothing in this app can reveal a value: the Console does
 * that, behind its own checks.
 *
 * WHERE IT IS SILENT. Outside one organization no lookup is made at all: the
 * chips are replaced by the desktop's "no longer available" line, and while the
 * conversation is still loading (scope unknown) by an inert generic chip. The
 * reading half lives in `ScopedVaultChip`, so no code path reaches the request
 * without an `internal` scope and a known viewer.
 */
import * as WebBrowser from "expo-web-browser";
import {
	Ban,
	CreditCard,
	FileText,
	KeyRound,
	Lock,
	type LucideIcon,
} from "lucide-react-native";
import { useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { SelectTextAccessibility } from "@/features/session/components/selectable-message";
import { t } from "@/i18n";
import type { HubClient } from "@/team-bridge/client";
import type { VaultItemRef } from "@/team-bridge/contract";
import type { VaultScope } from "@/team-bridge/model";
import {
	type VaultChipState,
	type VaultChipView,
	vaultChipLabel,
	vaultChipView,
	vaultExpiryLabel,
	vaultItemName,
} from "@/team-bridge/vault";
import { CONTROL, ROLE, SURFACE, teamBridgeVaultChipId } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Button } from "@/ui/components/button";
import { Sheet } from "@/ui/components/sheet";
import { useComposedDir } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { useVaultItemStatus } from "./vault-status";

/** The states whose name, type and expiry the server disclosed to this viewer. */
const DISCLOSED: ReadonlySet<VaultChipState> = new Set([
	"available",
	"expired",
	"card_frozen",
	"card_canceled",
]);

/** An ended trial and a lapsed plan. The Console page for either offers to buy
 *  or restore a plan, and the store builds never link to one
 *  (docs/team-bridge.md, "Plan guidance and store policy"). */
const PLAN_STATES: ReadonlySet<VaultChipState> = new Set(["paused", "frozen"]);

function iconFor(view: VaultChipView): LucideIcon {
	if (!DISCLOSED.has(view.state)) return view.state === "loading" ? Lock : Ban;
	if (view.kind === "payment_card") return CreditCard;
	if (view.kind === "api_key" || view.kind === "token") return KeyRound;
	return view.kind === "note" ? FileText : Lock;
}

/** The painted chip: the reaction pills' 28 pt face, which the pressable around
 *  it extends to the touch floor. A status sentence wraps, never truncates. */
function ChipFace({
	Icon,
	label,
	usable,
	oneLine,
	ownName = false,
	inert = false,
}: {
	Icon: LucideIcon;
	label: string;
	usable: boolean;
	oneLine: boolean;
	/** The label is a name a person typed, which keeps its own direction. Every
	 *  other label is catalogue text and follows the page: the Urdu ones can open
	 *  with a Latin word ("Vault"), which would otherwise turn the line around. */
	ownName?: boolean;
	/** Nothing to open: no fill and a quieter edge, so it does not read as a
	 *  control beside chips that are. */
	inert?: boolean;
}) {
	const accent = useTokenColor("accent");
	const muted = useTokenColor("ink-muted");
	const composedDir = useComposedDir();
	return (
		<View
			className={`max-w-full flex-row items-center gap-1.5 rounded-md border px-2.5 py-1 ${inert ? "border-hairline" : "border-border-control bg-elevated"}`}
			style={{ minHeight: 28 }}
		>
			{/* Its own box: the web SVG shrinks before a long label wraps. */}
			<View className="shrink-0">
				<Icon size={14} color={usable ? accent : muted} aria-hidden />
			</View>
			<Text
				className={`shrink text-body-sm ${usable ? "text-ink" : "text-ink-muted"}`}
				numberOfLines={oneLine ? 1 : undefined}
				{...(ownName ? undefined : composedDir)}
			>
				{label}
			</Text>
		</View>
	);
}

function Fact({ label, value }: { label: string; value: string }) {
	// A Latin item name still lines up under its label on an Urdu page.
	const composedDir = useComposedDir();
	return (
		<View className="gap-0.5">
			<Text className="text-meta text-ink-muted">{label}</Text>
			<Text className="text-body text-ink" {...composedDir}>
				{value}
			</Text>
		</View>
	);
}

function ScopedVaultChip({
	messageId,
	item,
	hub,
	viewerId,
	disambiguate,
	onLongPress,
	accessibility,
}: {
	messageId: string;
	item: VaultItemRef;
	hub: HubClient;
	viewerId: string;
	disambiguate: boolean;
	onLongPress?: () => void;
	accessibility?: SelectTextAccessibility;
}) {
	const { outcome, refresh } = useVaultItemStatus(hub, viewerId, item);
	const [open, setOpen] = useState(false);
	// Urdu sentences here can open with a Latin name or "Radient Console".
	const composedDir = useComposedDir();
	const [consoleError, setConsoleError] = useState(false);
	const view = vaultChipView(item, outcome);
	const label = vaultChipLabel(view, item.item_id, disambiguate);
	const disclosed = DISCLOSED.has(view.state);
	const testID = teamBridgeVaultChipId(messageId, item.item_id);
	const face = (
		<ChipFace
			Icon={iconFor(view)}
			label={label}
			usable={view.state === "available"}
			oneLine={disclosed && view.state !== "expired"}
			ownName={view.name !== null && view.state !== "expired"}
			inert={!view.href}
		/>
	);
	const expiry = vaultExpiryLabel(view.expiresAt);
	const href =
		PLAN_STATES.has(view.state) && Platform.OS !== "web" ? null : view.href;
	return (
		<>
			{view.href ? (
				<Pressable
					accessibilityRole={ROLE.button}
					accessibilityLabel={
						disclosed && view.state !== "expired" && view.name
							? t("mobile.team_bridge.vault.chip_label", { name: label })
							: label
					}
					accessibilityHint={t("mobile.team_bridge.vault.chip_hint")}
					testID={testID}
					onPress={() => {
						setConsoleError(false);
						setOpen(true);
						// The one re-read: what the sheet says is current.
						refresh();
					}}
					onLongPress={onLongPress}
					className="max-w-full justify-center py-1"
					style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
					{...accessibility}
				>
					{face}
				</Pressable>
			) : (
				<View
					accessible
					testID={testID}
					className="max-w-full py-2"
					{...accessibility}
				>
					{face}
				</View>
			)}
			<Sheet
				visible={open}
				onClose={() => setOpen(false)}
				title={t("mobile.team_bridge.vault.fallback_name")}
				titleLines={2}
				titleDir={composedDir}
				returnFocusTestID={testID}
				testID={SURFACE.teamBridgeVaultSheet}
			>
				<View className="gap-4 pb-4">
					{disclosed ? (
						<>
							<Fact
								label={t("mobile.team_bridge.vault.name_label")}
								value={vaultItemName(view, item.item_id, disambiguate)}
							/>
							<Fact
								label={t("mobile.team_bridge.vault.type_label")}
								value={t("mobile.team_bridge.vault.kind", {
									kind: view.kind ?? "other",
								})}
							/>
							{expiry ? (
								<Fact
									label={t("mobile.team_bridge.vault.expiry_label")}
									value={expiry}
								/>
							) : null}
							<Fact
								label={t("mobile.team_bridge.vault.availability_label")}
								value={t("mobile.team_bridge.vault.availability", {
									state: view.state,
								})}
							/>
						</>
					) : (
						<Text className="text-body text-ink" {...composedDir}>
							{label}
						</Text>
					)}
					{view.state === "unreadable" || view.state === "no_access" ? (
						<Text className="text-body-sm text-ink-muted" {...composedDir}>
							{t(`mobile.team_bridge.vault.${view.state}_hint`)}
						</Text>
					) : null}
					{view.state === "available" ? (
						<Text className="text-body-sm text-ink-muted" {...composedDir}>
							{t("mobile.team_bridge.vault.reveal_hint")}
						</Text>
					) : null}
					{consoleError ? (
						<Text
							accessibilityRole="alert"
							className="text-body-sm text-danger"
							{...composedDir}
						>
							{t("mobile.team_bridge.gate.console_error")}
						</Text>
					) : null}
					{href ? (
						<Button
							label={t("mobile.team_bridge.vault.open_console")}
							labelDir={composedDir}
							testID={CONTROL.teamBridgeVaultConsole}
							onPress={() => {
								setConsoleError(false);
								void WebBrowser.openBrowserAsync(href).catch(() =>
									setConsoleError(true),
								);
							}}
						/>
					) : null}
				</View>
			</Sheet>
		</>
	);
}

export function VaultChips({
	messageId,
	items,
	hub,
	scope,
	viewerId,
	onLongPress,
	accessibility,
}: {
	messageId: string;
	items: readonly VaultItemRef[];
	hub: HubClient;
	scope: VaultScope;
	viewerId: string | null;
	/** The row's actions sheet: without it a hold on the chip would press it. */
	onLongPress?: () => void;
	/** The message's screen-reader actions, when it has no text to carry them. */
	accessibility?: SelectTextAccessibility;
}) {
	if (scope === "external")
		return (
			<Text className="mt-1 text-meta text-ink-muted" {...accessibility}>
				{t("mobile.team_bridge.vault.not_found")}
			</Text>
		);
	return (
		<View
			role="list"
			aria-label={t("mobile.team_bridge.vault.list_label")}
			testID={SURFACE.teamBridgeVaultItems}
			className="flex-row flex-wrap items-center gap-x-1.5"
		>
			{items.map((item) => (
				<View
					key={`${item.vault_id}:${item.item_id}`}
					role="listitem"
					className="max-w-full"
				>
					{scope === "internal" && viewerId ? (
						<ScopedVaultChip
							messageId={messageId}
							item={item}
							hub={hub}
							viewerId={viewerId}
							disambiguate={items.length > 1}
							onLongPress={onLongPress}
							accessibility={accessibility}
						/>
					) : (
						<View accessible className="py-2" {...accessibility}>
							<ChipFace
								Icon={Lock}
								label={t("mobile.team_bridge.vault.fallback_name")}
								usable={false}
								oneLine
								inert
							/>
						</View>
					)}
				</View>
			))}
		</View>
	);
}
