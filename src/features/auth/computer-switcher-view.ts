import { Platform } from "react-native";
import type { DiscoveredComputer, RouteProfile } from "@/connection";
import type {
	SavedComputer,
	SavedCustomComputer,
} from "@/connection/saved-computers";
import { computersView } from "@/features/auth/computers-view";
import { renderFor, t } from "@/i18n";
import type { ErrorSurface } from "@/relay";
import type { ConnectionPhase } from "@/state/connection-store";

/**
 * What the computer switcher shows and what a tap on one of its rows does,
 * decided from state alone (docs: ux-flows F5).
 *
 * Why the switcher exists: the operator asked for an easy way to move between
 * every computer this phone knows, with Radient computers and own-address
 * (custom) computers as first-class equals. Before it, a custom computer was not
 * in any list — reaching it again meant re-typing it — and a Radient computer the
 * reader removed came back on the next refresh.
 *
 * A plain module for the same reason as `computers-view.ts`: the unit suite runs
 * in Node without a React Native host, so every decision that can be wrong —
 * which section a row lands in, what its health word says, the order, what a tap
 * starts — is asserted here and `computer-switcher-sheet.tsx` only paints it.
 *
 * Three rules the functions below keep, and why:
 *
 * - **Online means THIS phone's `/healthz` probe answered.** Never `status:
 *   active` from `/v1/tunnels`, which only says the cloud route is provisioned
 *   (`docs/relay/tunnel-edge.md` § 4): a phone learns a computer is down only by
 *   failing to reach it.
 * - **Identity is the registry's local id, never the address** (operator
 *   decision a-2a8b). A Radient row is matched to discovery by tunnel id, the
 *   key Radient issues; a custom row is the saved entry itself.
 * - **Only states that exist today.** "Waiting for approval" and "Not the same
 *   computer" need pairing, which is not built; the repository forbids describing
 *   a feature before it ships, so they have no member in `SwitcherHealth`.
 */

/** The probe's own answer for one origin, as the sheet holds it. */
export type ProbeState = "checking" | "answered" | "silent";

export type SwitcherHealth =
	| { kind: "online" }
	/** No answer from this phone's probe. `lastSeenAt` is the last time this phone
	 *  is known to have reached it (a live route, or a probe that answered), or
	 *  `null` when it never has — the word is then "Asleep" with no time. */
	| { kind: "asleep"; lastSeenAt: number | null }
	/** Radient refused the grant (the edge's or the control plane's 401). */
	| { kind: "sign-in" }
	/** Radient reports billing for this computer as not eligible. Only from an
	 *  explicit `false`: an absent field is unknown, never "paused". */
	| { kind: "paused" }
	| { kind: "checking" }
	| { kind: "protected" }
	| {
			kind: "refused";
			surface?: ErrorSurface | null;
			/** The cause of a wait the computer named while the list stream
			 *  retries (`Connection.transient`, PR #261 Q3), e.g.
			 *  `radient-unreachable` or `wait-network`. */
			transientCause?: string;
	  };

export type SwitcherTransport =
	| { kind: "radient"; tunnelId: string; hostname: string }
	| {
			kind: "custom";
			baseUrl: string;
			allowInsecure: boolean;
			/** The address's host, for the "Your address · host" tag. */
			host: string;
	  };

export type SwitcherRow = {
	/** Stable for the row's lifetime: the registry id when the computer is
	 *  saved, else `radient:<tunnelId>`. Never derived from an address. */
	key: string;
	/** The registry id, when the computer is saved on this phone. */
	savedId: string | null;
	name: string;
	transport: SwitcherTransport;
	/** The origin this phone probes for the health word. */
	origin: string;
	health: SwitcherHealth;
	/** The route in use reaches this computer. */
	active: boolean;
	/** A tap on this row is connecting to it right now. */
	connecting: boolean;
	/** The reader removed it from this phone; a tap brings it back. */
	hidden: boolean;
	/** Epoch ms; 0 for a computer this phone has never used. */
	lastUsedAt: number;
	/** The discovery record, when the account lists this computer. */
	discovered: DiscoveredComputer | null;
};

export type SwitcherSections = {
	/** "On this phone": every visible saved computer, of either transport. */
	onPhone: SwitcherRow[];
	/** "On your Radient account, not connected": listed by discovery and not
	 *  saved, or saved and removed (hidden) but still listed. */
	notConnected: SwitcherRow[];
};

export type SwitcherInput = {
	saved: readonly SavedComputer[];
	/** Discovery's last answer BEFORE the removed-set filter
	 *  (`discoveredComputers` in the store). */
	discovered: readonly DiscoveredComputer[];
	/** Probe answers, keyed by origin (`SwitcherRow.origin`). */
	probes: Readonly<Record<string, ProbeState>>;
	/** When this phone last saw each origin answer during this app run. */
	answeredAt?: Readonly<Record<string, number>>;
	route: { phase: ConnectionPhase; tunnelId: string | null };
	/** The transient notice's cause, when one shows (`Connection.transient`). */
	transientCause?: string | null;
	/** The configured route also names an own-address attempt before it has ever
	 * gone live. A unique registry match is a fallback, never an identity merge. */
	routeProfile?: RouteProfile | null;
	surface?: ErrorSurface | null;
	/** The registry id of the computer the live route reaches (store
	 *  `computerId`), or `null` before the provider has recorded it. */
	activeComputerId: string | null;
	/** The tunnel id of a pending Radient pick, or the registry id of a pending
	 *  custom reconnect — whichever row the reader tapped. */
	pendingKey: string | null;
	/** Radient refused this phone's grant: the `sign-in` refusal is up. */
	radientSignedOut: boolean;
	/** The Radient account this phone is signed in to (`account_id`, the OAuth
	 *  `id_token`'s `sub`), or `null` when unknown. Scopes saved Radient computers:
	 *  see `radientEntryBelongs`. Optional so a caller with no account reads as
	 *  "unknown", the conservative case. */
	radientAccount?: string | null;
};

const USABLE: readonly ConnectionPhase[] = ["live", "degraded", "re-minting"];

/**
 * Whether a saved Radient computer may be listed for the account signed in now.
 *
 * Only sign-out clears the registry, so a "Sign in again" into a different Radient
 * account would otherwise list the first account's computers — their names and
 * hostnames — as this phone's, probe them, and offer a mint the new account cannot
 * authorise (PR #122 review round 1, M2). The rule, first match wins:
 *
 * 1. The current account's own discovery lists the tunnel: Radient says it is
 *    theirs, whatever the entry recorded.
 * 2. No account is known right now (signed out of Radient, a revoked grant, or a
 *    sign-in whose token response carried no account id): there is no other
 *    account to leak to, and the row is how the reader signs back in ("Sign in
 *    again"), so it is listed.
 * 3. Otherwise only an entry stamped with this same account id is listed. An entry
 *    with NO stamp — written before the stamp existed — is NOT listed to a known
 *    account it cannot be shown to belong to; discovery (rule 1) brings it back,
 *    and its next live use stamps it. Only pre-release builds of this switcher
 *    wrote visible Radient entries, so this hides nothing a released phone showed.
 */
export function radientEntryBelongs(
	entry: { account: string | null },
	account: string | null,
	listed: boolean,
): boolean {
	if (listed) return true;
	if (account === null) return true;
	return entry.account === account;
}

export function radientOrigin(hostname: string): string {
	return `https://${hostname}`;
}

function hostOf(baseUrl: string): string {
	try {
		return new URL(baseUrl).host || baseUrl;
	} catch {
		return baseUrl;
	}
}

/** The health word's decision, in precedence order. A Radient refusal and a
 *  billing pause come first because no probe answer can make those computers
 *  usable; "Online" only ever comes from the probe. */
export function switcherHealth(input: {
	transport: SwitcherTransport["kind"];
	probe: ProbeState | undefined;
	radientSignedOut: boolean;
	billingEligible: boolean | null;
	lastSeenAt: number | null;
}): SwitcherHealth {
	if (input.transport === "radient" && input.radientSignedOut)
		return { kind: "sign-in" };
	if (input.transport === "radient" && input.billingEligible === false)
		return { kind: "paused" };
	if (input.probe === "answered") return { kind: "online" };
	// A Radient edge requires a grant even on /healthz. No unauthenticated
	// answer can establish connector presence, or justify calling it asleep.
	if (input.transport === "radient") return { kind: "protected" };
	if (input.probe === "silent")
		return { kind: "asleep", lastSeenAt: input.lastSeenAt };
	return { kind: "checking" };
}

/** "2 h ago", for "Asleep · 2 h ago". Rounded coarse on purpose: a last-seen
 *  time is a hint, not a timestamp.
 *
 *  WHY ENGLISH, EXPLICITLY. Its only caller is `healthLabel`'s "Asleep · …",
 *  whose "Asleep" is still unkeyed English until slice O3-b keys the health
 *  words. A localized age after an English word read as mixed-script,
 *  mixed-direction text in `ur`, so the age is pinned to the English catalogue
 *  and the label stays wholly English, exactly as before O3-a. */
export function relativeAgo(then: number, now: number): string {
	const minutes = Math.round((now - then) / 60_000);
	if (minutes < 1) return renderFor("mobile.time.relative.just_now", {}, "en");
	if (minutes < 60)
		return renderFor(
			"mobile.time.relative.minutes_ago",
			{ count: minutes },
			"en",
		);
	const hours = Math.round(minutes / 60);
	if (hours < 24)
		return renderFor("mobile.time.relative.hours_ago", { count: hours }, "en");
	return renderFor(
		"mobile.time.relative.days_ago",
		{ count: Math.round(hours / 24) },
		"en",
	);
}

/** The health word a row shows. Never colour alone: the dot beside it is
 *  decoration and this is the content. */
// Settings already uses this word for a refused route. The unauthenticated
// /healthz probe cannot override the phone's failed authentication.
export const REFUSED_WORD = "Not connected";

export function healthLabel(health: SwitcherHealth, now: number): string {
	switch (health.kind) {
		case "online":
			return "Online";
		case "asleep":
			return health.lastSeenAt === null
				? "Asleep"
				: `Asleep · ${relativeAgo(health.lastSeenAt, now)}`;
		case "sign-in":
			return "Sign in again";
		case "paused":
			return "Paused";
		case "checking":
			return "Checking…";
		case "protected":
			return t("mobile.computers.protected");
		case "refused":
			return REFUSED_WORD;
	}
}

function latest(...values: Array<number | null | undefined>): number | null {
	const known = values.filter(
		(value): value is number => typeof value === "number" && value > 0,
	);
	return known.length === 0 ? null : Math.max(...known);
}

/**
 * Sorts every computer into the two sections.
 *
 * - A visible saved computer is "On this phone", Radient or custom alike —
 *   including a Radient one discovery has not listed (yet, or any more): the
 *   phone used it, and only a tap can tell whether it still answers.
 * - A hidden saved Radient computer the account still lists drops to "not
 *   connected" instead of vanishing (audit §e: Remove used to come back as if
 *   still in use). Hidden and not listed: nowhere, because nothing could connect.
 * - A discovered computer not saved is "not connected". One without the Local
 *   Operator harness is left out: there is nothing on it this app can switch to.
 */
export function switcherSections(input: SwitcherInput): SwitcherSections {
	const byTunnel = new Map(
		input.discovered.map((computer) => [computer.tunnelId, computer]),
	);
	const savedTunnels = new Set<string>();
	const phaseUsable =
		USABLE.includes(input.route.phase) ||
		input.route.phase === "refused" ||
		input.route.phase === "signed-out";
	const customRoute =
		input.routeProfile?.mode === "custom" ? input.routeProfile : null;
	const matching = customRoute
		? input.saved.filter(
				(entry) =>
					entry.transport === "custom" &&
					sameAddress(entry.baseUrl, customRoute.baseUrl),
			)
		: [];
	const customId =
		input.activeComputerId ?? (matching.length === 1 ? matching[0]?.id : null);
	const onPhone: SwitcherRow[] = [];
	const notConnected: SwitcherRow[] = [];

	for (const entry of input.saved) {
		if (entry.transport === "radient") {
			const discovered = byTunnel.get(entry.tunnelId) ?? null;
			if (
				!radientEntryBelongs(
					entry,
					input.radientAccount ?? null,
					discovered !== null,
				)
			)
				continue;
			savedTunnels.add(entry.tunnelId);
			if (entry.hidden && !discovered) continue;
			/* Discovery's hostname wins when it has one: Radient may re-issue the
			 *  origin, and the tunnel id is what makes it the same computer. */
			const hostname = discovered?.hostname ?? entry.hostname;
			const origin = radientOrigin(hostname);
			const row: SwitcherRow = {
				key: entry.id,
				savedId: entry.id,
				name: entry.name,
				transport: { kind: "radient", tunnelId: entry.tunnelId, hostname },
				origin,
				health: switcherHealth({
					transport: "radient",
					probe: input.probes[origin],
					radientSignedOut: input.radientSignedOut,
					billingEligible: discovered?.billing.eligible ?? null,
					lastSeenAt: latest(entry.lastUsedAt, input.answeredAt?.[origin]),
				}),
				active: phaseUsable && input.route.tunnelId === entry.tunnelId,
				connecting: radientConnecting(input, entry.tunnelId),
				hidden: entry.hidden,
				lastUsedAt: entry.lastUsedAt,
				discovered,
			};
			(entry.hidden ? notConnected : onPhone).push(row);
			continue;
		}
		/* A hidden custom computer has no way back in this slice (nothing hides
		 *  one yet) and no account to list it, so it stays out of both sections. */
		if (entry.hidden) continue;
		const origin = entry.baseUrl;
		onPhone.push({
			key: entry.id,
			savedId: entry.id,
			name: entry.name,
			transport: {
				kind: "custom",
				baseUrl: entry.baseUrl,
				allowInsecure: entry.allowInsecure,
				host: hostOf(entry.baseUrl),
			},
			origin,
			health: switcherHealth({
				transport: "custom",
				probe: input.probes[origin],
				radientSignedOut: input.radientSignedOut,
				billingEligible: null,
				lastSeenAt: latest(entry.lastUsedAt, input.answeredAt?.[origin]),
			}),
			active: phaseUsable && customId === entry.id,
			connecting:
				input.pendingKey === entry.id &&
				input.route.phase === "minting" &&
				input.route.tunnelId === null,
			hidden: false,
			lastUsedAt: entry.lastUsedAt,
			discovered: null,
		});
	}

	for (const computer of input.discovered) {
		if (savedTunnels.has(computer.tunnelId)) continue;
		if (!computer.supportsLocalOperator) continue;
		const origin = radientOrigin(computer.hostname);
		notConnected.push({
			key: `radient:${computer.tunnelId}`,
			savedId: null,
			name: computer.name,
			transport: {
				kind: "radient",
				tunnelId: computer.tunnelId,
				hostname: computer.hostname,
			},
			origin,
			health: switcherHealth({
				transport: "radient",
				probe: input.probes[origin],
				radientSignedOut: input.radientSignedOut,
				billingEligible: computer.billing.eligible,
				lastSeenAt: latest(input.answeredAt?.[origin]),
			}),
			active: phaseUsable && input.route.tunnelId === computer.tunnelId,
			connecting: radientConnecting(input, computer.tunnelId),
			hidden: false,
			lastUsedAt: 0,
			discovered: computer,
		});
	}

	// The in-use route is stronger evidence than an unauthenticated health probe:
	// a healthy relay with a refused password is not a usable connection.
	if (input.surface !== undefined) {
		for (const row of [...onPhone, ...notConnected]) {
			if (row.active)
				row.health = activeHealth({
					phase: input.route.phase,
					surface: input.surface,
					billingEligible: row.discovered?.billing.eligible ?? null,
					radient: row.transport.kind === "radient",
					transientCause: input.transientCause ?? null,
				});
		}
	}
	return { onPhone: sortRows(onPhone), notConnected: sortRows(notConnected) };
}

/** A Radient row is connecting only while its pick is MINTING — the custom rule's
 *  shape. "Not usable yet" was the old test, and `refused`/`signed-out` are not
 *  usable either: a failed pick kept its spinner and its disabled row, so the retry
 *  and the "Sign in again" tap were both blocked (PR #122 review round 1, M1). */
function radientConnecting(input: SwitcherInput, tunnelId: string): boolean {
	return (
		input.pendingKey === tunnelId &&
		input.route.phase === "minting" &&
		input.route.tunnelId === tunnelId
	);
}

/** Active first, then online, then most recently used; the name breaks a tie so
 *  two never-used computers do not swap between renders. */
export function sortRows(rows: readonly SwitcherRow[]): SwitcherRow[] {
	return [...rows].sort(
		(a, b) =>
			Number(b.active) - Number(a.active) ||
			Number(b.health.kind === "online") - Number(a.health.kind === "online") ||
			b.lastUsedAt - a.lastUsedAt ||
			a.name.localeCompare(b.name),
	);
}

/**
 * Holds the order the sheet opened with. Probes answer one by one while the sheet
 * is up, and re-sorting on each answer would move a row from under the finger
 * about to tap it — so the order is frozen at open (`frozen`, the keys in the
 * order first shown) and only rows that did not exist then are placed, after the
 * frozen ones, by the normal rule. Call with `frozen = null` to take a fresh order.
 */
export function stableSections(
	sections: SwitcherSections,
	frozen: readonly string[] | null,
): { sections: SwitcherSections; order: string[] } {
	if (frozen === null) {
		return {
			sections,
			order: [...sections.onPhone, ...sections.notConnected].map((r) => r.key),
		};
	}
	const rank = new Map(frozen.map((key, index) => [key, index]));
	const hold = (rows: SwitcherRow[]): SwitcherRow[] => {
		const known = rows
			.filter((row) => rank.has(row.key))
			.sort((a, b) => (rank.get(a.key) ?? 0) - (rank.get(b.key) ?? 0));
		const fresh = rows.filter((row) => !rank.has(row.key));
		return [...known, ...fresh];
	};
	const held = {
		onPhone: hold(sections.onPhone),
		notConnected: hold(sections.notConnected),
	};
	const order = [...frozen];
	for (const row of [...held.onPhone, ...held.notConnected])
		if (!rank.has(row.key)) order.push(row.key);
	return { sections: held, order };
}

/** What the phone holds for the single custom password slot (`lop.mobile.custom`).
 *  Only one exists until per-phone keys arrive with pairing. */
export type CustomSlot = {
	baseUrl: string;
	password: string | null;
	allowInsecure: boolean;
} | null;

export type SwitcherTap =
	/** Already in use: the sheet just closes. */
	| { kind: "close" }
	| { kind: "settings" }
	/** In use AND removed from this phone: brought back, then the sheet closes. The
	 *  row promises "Tap to bring it back", and a bare close left it removed (PR
	 *  #122 QA round 1, Q4). */
	| { kind: "unhide"; target: { savedId: string | null; tunnelId: string } }
	| { kind: "sign-in" }
	/** Billing is paused: the fix is in the Radient console, not here. */
	| { kind: "open-console" }
	| {
			kind: "select-radient";
			computer: DiscoveredComputer;
			/** Set when the computer was removed: brought back before connecting. */
			unhide: { savedId: string | null; tunnelId: string } | null;
	  }
	| {
			kind: "connect-custom";
			input: {
				url: string;
				password: string;
				allowInsecure: boolean;
				computerId: string;
			};
	  }
	/** No password stored for this address: the own-address entry, pre-filled from
	 *  the registry entry `computerId` names (never from a URL the link carried). */
	| { kind: "enter-password"; computerId: string };

const TRAILING_SLASHES = /\/+$/;
/**
 * Whether two addresses name the same computer: trimmed, and with trailing
 * slashes ignored.
 *
 * EXPORTED because the entry points matched a saved custom row with a stricter
 * rule of their own (exact string), so `https://host/` in the route named the row
 * in the sheet while the header chip painted the raw address during connect
 * (review round 2, m5). One address rule, one place: a caller that needs it
 * imports this rather than restating it.
 */
export const sameAddress = (a: string, b: string) =>
	a.trim().replace(TRAILING_SLASHES, "") ===
	b.trim().replace(TRAILING_SLASHES, "");

/**
 * What a tap starts. A custom row reconnects through the SAME `connectCustom` path
 * the own-address screen uses, with the password read from the one slot when that
 * slot belongs to this row's address — the slot is the only password store today,
 * and inventing per-computer passwords would put a secret in the registry, which
 * holds metadata only. Any other custom row opens the own-address entry with its
 * address filled in.
 */
export function switcherTap(row: SwitcherRow, slot: CustomSlot): SwitcherTap {
	if (row.active && row.hidden && row.transport.kind === "radient")
		return {
			kind: "unhide",
			target: { savedId: row.savedId, tunnelId: row.transport.tunnelId },
		};
	// Refused in-use rows must lead to a remedy, not close back onto the same error.
	if (row.active && row.health.kind === "refused")
		return row.health.surface === "password" &&
			row.transport.kind === "custom" &&
			row.savedId !== null
			? { kind: "enter-password", computerId: row.savedId }
			: { kind: "settings" };
	if (
		row.active &&
		row.health.kind !== "sign-in" &&
		row.health.kind !== "paused" &&
		row.health.kind !== "asleep"
	)
		return { kind: "close" };
	if (row.health.kind === "sign-in") return { kind: "sign-in" };
	if (row.health.kind === "paused" && Platform.OS !== "android")
		return { kind: "open-console" };
	if (row.transport.kind === "custom") {
		const transport = row.transport;
		if (row.savedId === null) return { kind: "close" };
		if (
			slot !== null &&
			slot.password !== null &&
			sameAddress(slot.baseUrl, transport.baseUrl)
		)
			return {
				kind: "connect-custom",
				input: {
					url: transport.baseUrl,
					password: slot.password,
					allowInsecure: transport.allowInsecure,
					computerId: row.savedId,
				},
			};
		return { kind: "enter-password", computerId: row.savedId };
	}
	return {
		kind: "select-radient",
		computer: row.discovered ?? radientStandIn(row),
		unhide: row.hidden
			? { savedId: row.savedId, tunnelId: row.transport.tunnelId }
			: null,
	};
}

/** The pending key a tap sets: a Radient pick is tracked by tunnel id (the store's
 *  `tunnelId` is how its route names it), a custom reconnect by registry id. Taps
 *  that start no route set none. */
export function pendingKeyFor(tap: SwitcherTap): string | null {
	if (tap.kind === "select-radient") return tap.computer.tunnelId;
	if (tap.kind === "connect-custom") return tap.input.computerId;
	return null;
}

/** Whether the computer the reader tapped is now the one in use, so the sheet can
 *  close. Matched the way `pendingKeyFor` keyed it, because a Radient row's key
 *  changes when the live route saves it (`radient:<id>` → a registry id). */
export function pendingLanded(
	sections: SwitcherSections,
	pendingKey: string | null,
): boolean {
	if (pendingKey === null) return false;
	return [...sections.onPhone, ...sections.notConnected].some(
		(row) =>
			row.active &&
			row.health.kind !== "refused" &&
			(row.transport.kind === "radient"
				? row.transport.tunnelId === pendingKey
				: row.savedId === pendingKey),
	);
}

/** A saved Radient computer discovery has not listed this run. A pick needs only
 *  the tunnel id and hostname (the mint and the route are built from those), so
 *  the rest is the honest "unknown" rather than a guess. */
function radientStandIn(row: SwitcherRow): DiscoveredComputer {
	const transport = row.transport as Extract<
		SwitcherTransport,
		{ kind: "radient" }
	>;
	return {
		tunnelId: transport.tunnelId,
		name: row.name,
		deviceId: "",
		hostname: transport.hostname,
		status: "unknown",
		rawStatus: "",
		supportsLocalOperator: true,
		billing: { eligible: null, message: null },
		updatedAt: 0,
	};
}

/** The connection calls a tap may make, injected so a test drives the real
 *  provider through the same function the sheet calls. */
export type SwitcherDeps = {
	selectComputer: (computer: DiscoveredComputer) => Promise<void>;
	connectCustom: (input: {
		url: string;
		password: string;
		allowInsecure: boolean;
		computerId?: string;
	}) => Promise<void>;
	signInWithRadient: () => Promise<void>;
	unhide: (target: { savedId: string | null; tunnelId: string }) => void;
	enterPassword: (computerId: string) => void;
	openSettings: () => void;
	openConsole: () => void;
	close: () => void;
};

/** Carries a tap out. The un-hide goes first so the computer is back in every
 *  list before its route starts, and a pick that fails still leaves it visible. */
export async function performSwitcherTap(
	tap: SwitcherTap,
	deps: SwitcherDeps,
): Promise<void> {
	switch (tap.kind) {
		case "settings":
			deps.close();
			deps.openSettings();
			return;
		case "close":
			deps.close();
			return;
		case "unhide":
			deps.unhide(tap.target);
			deps.close();
			return;
		case "sign-in":
			deps.close();
			await deps.signInWithRadient();
			return;
		case "open-console":
			deps.openConsole();
			return;
		case "enter-password":
			deps.close();
			deps.enterPassword(tap.computerId);
			return;
		case "select-radient":
			if (tap.unhide) deps.unhide(tap.unhide);
			await deps.selectComputer(tap.computer);
			return;
		case "connect-custom":
			await deps.connectCustom(tap.input);
			return;
	}
}

/**
 * Whether a pick the sheet started has FAILED, read once the pick's promise has
 * settled. A refused or signed-out route is the screen's to explain: its refusal
 * surface (and "Sign in again") is painted behind the scrim, so the sheet closes
 * rather than holding a row on "Connecting…" over a reason nobody can read (PR #122
 * review round 1, M1; UX round 1, U2).
 */
export function pickFailed(phase: ConnectionPhase): boolean {
	return phase === "refused" || phase === "signed-out";
}

/**
 * The line under a row's name and tag, or `null` for none. One decision so every
 * line says what a tap on that row actually does:
 *
 * - none while it connects — "Tap to connect" under "Connecting…" asked for the tap
 *   already made (design round 1, D7);
 * - a removed computer says how to bring it back, and the tap does (`unhide`);
 * - a paused one says where the fix is — the tap opens the Radient console, so "Tap
 *   to connect" promised a connection it never starts (design D3, UX U7);
 * - only the account's not-connected rows say "Tap to connect".
 */
export function rowHint(
	row: SwitcherRow,
	section: "on-phone" | "not-connected",
): string | null {
	if (row.connecting) return null;
	if (row.health.kind === "refused")
		return row.health.surface === "password" && row.transport.kind === "custom"
			? "Enter the password again"
			: row.health.surface === "retry" &&
					row.transport.kind === "radient" &&
					(row.health.transientCause === undefined ||
						row.health.transientCause === "radient-unreachable")
				? t("mobile.computers.hint.radient_unreachable")
				: "Open Settings to fix the connection";
	if (row.hidden) return "Removed from this phone. Tap to bring it back.";
	if (row.health.kind === "paused")
		return Platform.OS === "android"
			? t("mobile.safety.connection.unavailable")
			: "Add credit in Radient";
	return section === "not-connected" ? "Tap to connect" : null;
}

/**
 * What the sheet's "Add a computer" does: push the set-up paths, or just close
 * because the screen behind already shows them.
 *
 * The Computers route shows the set-up paths for an account Radient said is empty
 * and in its add mode (`ADD_COMPUTER_HREF`); there, pushing again stacked an
 * identical screen and the tap looked dead (UX round 1, U6). Over a POPULATED list
 * a bare close left the reader on rows with no add path (UX round 2, U12), so that
 * case — and every other screen — pushes the add mode.
 *
 * "Already shows them" is decided by `computersView` itself, from the SAME input
 * the screen behind renders from, never a second rule beside it: a bare
 * `computers.length === 0` closed over an empty list that was still loading or had
 * failed, where the screen shows a skeleton or a banner and no add path (PR #122
 * review round 3, R3-n1).
 */
export function addComputerTarget(input: {
	pathname: string;
	view: Parameters<typeof computersView>[0];
}): "push" | "close" {
	if (input.pathname !== "/tunnels") return "push";
	return computersView(input.view).setup ? "close" : "push";
}

/**
 * The sentence under "Enter the password for <name>", from what the phone's ONE
 * password slot holds. The switcher reaches this screen both when the slot belongs
 * to another address and when there is no slot at all (the own tunnel removed in
 * Settings, a cold start with the password not saved); the first sentence said
 * "it belongs to another address" in both, which was false in the second (review
 * round 2 n1, UX U15). Saving costs the other computer's password only when there
 * is one, so only that case says so, once (design round 2, D11).
 */
export function passwordEntryExplanation(
	slotBaseUrl: string | null,
	url: string,
): string {
	const slot =
		slotBaseUrl === null
			? "empty"
			: sameAddress(slotBaseUrl, url)
				? "this-address"
				: "another-address";
	switch (slot) {
		case "another-address":
			return t("mobile.computers.own_tunnel.password_slot_other");
		case "empty":
			return t("mobile.computers.own_tunnel.password_slot_empty");
		case "this-address":
			return t("mobile.computers.own_tunnel.password_slot_this");
	}
}

/**
 * What the own-address screen fills in when the switcher hands it a saved computer
 * with no stored password.
 *
 * The hand-off carries the registry id ONLY, and everything else is read from the
 * registry: a `?url=` and `?insecure=1` the screen trusted could be set by any link
 * that opens it, pre-filling a stranger's address with the plain-http opt-in
 * already on (PR #122 review round 1, m1). The id also carries through to
 * `connectCustom({computerId})`, so the reconnect is recorded against this entry
 * rather than forking a second one by address. The one password slot is offered
 * only when it IS this address — never another computer's password.
 */
export function ownTunnelPrefill(
	entries: readonly SavedComputer[],
	computerId: string,
	slot: CustomSlot,
): {
	computerId: string;
	name: string;
	url: string;
	allowInsecure: boolean;
	password: string;
} | null {
	const entry = entries.find(
		(candidate): candidate is SavedCustomComputer =>
			candidate.id === computerId && candidate.transport === "custom",
	);
	if (!entry) return null;
	const sameSlot = slot !== null && sameAddress(slot.baseUrl, entry.baseUrl);
	return {
		computerId: entry.id,
		name: entry.name,
		url: entry.baseUrl,
		allowInsecure: entry.allowInsecure,
		password: sameSlot ? (slot?.password ?? "") : "",
	};
}

/** The phases in which the route in use has answered this phone. The switcher's
 *  "Online" means its own `/healthz` probe answered; a live route is the same
 *  fact, observed by the requests the app already made. */
const ANSWERED: readonly ConnectionPhase[] = ["live", "re-minting"];

/** Refusals that mean "the computer did not answer", which the switcher calls
 *  Asleep; every other refusal is about the route, not the machine.
 *
 *  `retry` is NOT one of them any more: it is a mint 5xx, a network failure or
 *  a 429 — Radient (or this phone's network) not answering, while the computer
 *  may be perfectly healthy. Calling that "Asleep" sent a teammate to wake a Mac
 *  that was awake; it now reads "Not connected", with "Can't reach Radient right
 *  now" as the row's hint (`rowHint`). */
const SILENT_SURFACES: readonly ErrorSurface[] = [
	"computer-offline",
	"relay-stopped",
];

/** The active computer's health, from the route's state. `null` input never
 *  reaches here: no route, or a Radient account with nothing picked, is "none". */
export function activeHealth(input: {
	phase: ConnectionPhase;
	surface: ErrorSurface | null;
	billingEligible: boolean | null;
	radient: boolean;
	/** `Connection.transient`'s cause: the computer named a wait while the
	 *  list stream retries. */
	transientCause?: string | null;
}): SwitcherHealth {
	if (input.radient && input.surface === "sign-in") return { kind: "sign-in" };
	if (input.radient && input.billingEligible === false)
		return { kind: "paused" };
	/* A live route whose stream is retrying through a wait the computer NAMED
	 *  is not "Online" (PR #261 Q3): the phase stays `live` for the whole
	 *  backoff, and the green word sat beside a computer saying "I can't reach
	 *  Radient". "Not connected", with the cause's hint. */
	if (input.transientCause)
		return {
			kind: "refused",
			surface: "retry",
			transientCause: input.transientCause,
		};
	if (ANSWERED.includes(input.phase)) return { kind: "online" };
	/* Degraded: live, but the relay stopped answering — the switcher's probe would
	 *  call that silence Asleep, so the entry points do too. */
	if (input.phase === "degraded") return { kind: "asleep", lastSeenAt: null };
	if (input.phase === "refused")
		return input.surface !== null && SILENT_SURFACES.includes(input.surface)
			? { kind: "asleep", lastSeenAt: null }
			: { kind: "refused", surface: input.surface };
	return { kind: "checking" };
}

/**
 * Cloud switcher subtitle (`Ready · {speed}`, RFC §7.3 L434): `capacity.funded`
 * is server `EffectiveFunded()` (card funding, NOT balance > 0) and never
 * turns the subtitle into a false "balance has run out" claim (C17).
 */
export function cloudSwitcherReadySubtitle(speedLabel: string): string {
	return t("mobile.cloud_session.switcher.ready_subtitle", {
		speed: speedLabel,
	});
}
