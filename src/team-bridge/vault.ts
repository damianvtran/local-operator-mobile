/**
 * Radient Vault references on a Team Bridge message: the pure model behind the
 * inline chip and its details sheet. The desktop's `vault-pill-model.ts` is the
 * reference for meaning and wording (local-operator-ui origin/main, read
 * 2026-12-22).
 *
 * WHERE THE DATA COMES FROM. The hub projects `vault_items` on every message a
 * human member can read (agent-server `internal/responses/bridge_conversation.go`
 * `BridgeVaultItemPill`): two opaque ids and nothing else. A chip is built ONLY
 * from that array, never from ids that happen to appear in a message's text.
 * What the item is called, its type and its expiry come from a second read that
 * the server authorizes for THIS viewer (`client.vaultItemStatus`).
 *
 * METADATA ONLY. The status schema keeps the few fields the chip draws and
 * drops everything else at the parse boundary, so a value or a username could
 * not reach app state even if a server sent one by mistake.
 */
import { t } from "@/i18n/runtime";
import {
	VAULT_ID_RE,
	VAULT_ITEM_ID_RE,
	type VaultItemRef,
	type VaultItemStatus,
} from "@/team-bridge/contract";

export const RADIENT_CONSOLE_VAULTS_URL =
	"https://console.radienthq.com/dashboard/vaults";
const RADIENT_CONSOLE_VAULT_CARDS_URL =
	"https://console.radienthq.com/dashboard/vault-cards";

/** One settled read: what the server said, or its stable refusal code. */
export type VaultItemOutcome =
	| { status: VaultItemStatus }
	| { errorCode: string | null };

const VAULT_ITEM_KINDS = [
	"login",
	"api_key",
	"token",
	"note",
	"payment_card",
	"other",
] as const;
export type VaultItemKind = (typeof VAULT_ITEM_KINDS)[number];

export type VaultChipState =
	| "loading"
	| "available"
	| "expired"
	| "card_frozen"
	| "card_canceled"
	| "no_access"
	| "paused"
	| "frozen"
	| "not_found"
	| "conversation_disabled"
	/** The read itself failed (offline, a server error, a session that lapsed).
	 *  Its own state, because "no longer available" would be a false claim. */
	| "unreadable";

export type VaultChipView = {
	state: VaultChipState;
	name: string | null;
	kind: VaultItemKind | null;
	/** An ISO time, `null` for "does not expire", `undefined` when not told. */
	expiresAt: string | null | undefined;
	/** The Console page for this item; `null` where there is nothing to open. */
	href: string | null;
};

/** Both ids are checked HERE as well as at the parse boundary: the link is what
 *  leaves the app, so it never depends on a caller having validated. */
export function vaultItemConsoleUrl(
	vaultId: string,
	itemId: string,
	card = false,
): string | null {
	if (!VAULT_ID_RE.test(vaultId) || !VAULT_ITEM_ID_RE.test(itemId)) return null;
	return card
		? `${RADIENT_CONSOLE_VAULT_CARDS_URL}/${vaultId}/${itemId}`
		: `${RADIENT_CONSOLE_VAULTS_URL}/${vaultId}/items/${itemId}`;
}

const bare = (state: VaultChipState, href: string | null): VaultChipView => ({
	state,
	name: null,
	kind: null,
	expiresAt: undefined,
	href,
});

/**
 * The one mapping from a settled read to what is drawn. Evaluated at render, so
 * an item whose time passes while the thread is open reads as expired without a
 * timer or another request.
 *
 * Refusal states (`no_access`, `frozen`, …) carry no name, type or expiry even
 * if the server sent them, matching the desktop.
 */
export function vaultChipView(
	ref: Pick<VaultItemRef, "vault_id" | "item_id">,
	outcome: VaultItemOutcome | undefined,
	nowMs: number = Date.now(),
): VaultChipView {
	const href = vaultItemConsoleUrl(ref.vault_id, ref.item_id);
	if (!href) return bare("not_found", null);
	if (!outcome) return bare("loading", href);
	if ("errorCode" in outcome) {
		switch (outcome.errorCode) {
			case "vault_no_access":
				return bare("no_access", href);
			case "vault_frozen":
				return bare("frozen", href);
			case "team_trial_ended":
				return bare("paused", RADIENT_CONSOLE_VAULTS_URL);
			case "conversation_vaults_disabled":
				return bare("conversation_disabled", null);
			case "vault_not_found":
				return bare("not_found", null);
			default:
				return bare("unreadable", href);
		}
	}
	const { status } = outcome;
	switch (status.state) {
		case "available":
		case "expired": {
			const kind =
				VAULT_ITEM_KINDS.find((known) => known === status.kind) ?? "other";
			const at = status.expires_at ? Date.parse(status.expires_at) : Number.NaN;
			const card =
				kind === "payment_card"
					? status.payment_card?.card_status.trim().toLowerCase()
					: undefined;
			if (card === "aborted") return bare("not_found", null);
			return {
				state:
					card === "canceled"
						? "card_canceled"
						: card === "frozen"
							? "card_frozen"
							: status.state === "expired" || at <= nowMs
								? "expired"
								: "available",
				name: status.name?.trim() || null,
				kind,
				// An unreadable time is "not told", never "does not expire".
				expiresAt: status.expires_at
					? Number.isNaN(at)
						? undefined
						: status.expires_at
					: status.expires_at,
				href: vaultItemConsoleUrl(
					ref.vault_id,
					ref.item_id,
					kind === "payment_card",
				),
			};
		}
		case "no_access":
			return bare("no_access", href);
		case "paused":
			// The item page has no paused verdict; Console's Vaults index does.
			return bare("paused", RADIENT_CONSOLE_VAULTS_URL);
		case "frozen":
		case "vault_frozen":
			return bare("frozen", href);
		default:
			// `not_found`, and any state this build does not know.
			return bare("not_found", null);
	}
}

/** The item's name, or the generic label. Two unnamed items in one message get
 *  the end of their (non-secret) id so they can be told apart. */
export function vaultItemName(
	view: Pick<VaultChipView, "name">,
	itemId: string,
	disambiguate = false,
): string {
	if (view.name) return view.name;
	const fallback = t("mobile.team_bridge.vault.fallback_name");
	return disambiguate && VAULT_ITEM_ID_RE.test(itemId)
		? `${fallback} · vit_…${itemId.slice(-4)}`
		: fallback;
}

/** The chip's text, and the sheet's one-line verdict for the same state. */
export function vaultChipLabel(
	view: VaultChipView,
	itemId: string,
	disambiguate = false,
): string {
	switch (view.state) {
		case "available":
		case "card_frozen":
		case "card_canceled":
			return vaultItemName(view, itemId, disambiguate);
		case "expired":
			return view.name
				? t("mobile.team_bridge.vault.expired", { name: view.name })
				: t("mobile.team_bridge.vault.expired_unnamed");
		default:
			return t(`mobile.team_bridge.vault.${view.state}`);
	}
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Expires in 3 days" / "Does not expire"; `null` when the time is unknown or
 *  already past (the availability line says "Expired" then). */
export function vaultExpiryLabel(
	expiresAt: string | null | undefined,
	nowMs: number = Date.now(),
): string | null {
	if (expiresAt === undefined) return null;
	if (expiresAt === null) return t("mobile.team_bridge.vault.does_not_expire");
	const seconds = Math.floor((Date.parse(expiresAt) - nowMs) / 1000);
	if (Number.isNaN(seconds) || seconds <= 0) return null;
	if (seconds < MINUTE) return t("mobile.team_bridge.vault.expires_soon");
	if (seconds < HOUR)
		return t("mobile.team_bridge.vault.expires_minutes", {
			count: Math.round(seconds / MINUTE),
		});
	if (seconds < DAY)
		return t("mobile.team_bridge.vault.expires_hours", {
			count: Math.round(seconds / HOUR),
		});
	return t("mobile.team_bridge.vault.expires_days", {
		count: Math.round(seconds / DAY),
	});
}
