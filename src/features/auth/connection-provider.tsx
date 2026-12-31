import { accountIdFromToken } from "@/connection/radient-identity";
import { supportsImageUploads } from "@/relay/image-upload";
/**
 * The connection layer, as the screens see it: one route at a time, one list
 * stream, one place that can start or end either.
 *
 * **Why a provider rather than a screen-local hook.** `docs/architecture.md`
 * § State management gives `connection-store` the rule that it is *the only place
 * that can start or end a route*. A store cannot hold a socket, so something has
 * to own the live objects — the `RelayEndpoints` client and the list stream —
 * and that something must outlive every screen, because the stream keeps the list
 * live while the reader is on Settings, Past sessions or a session view. This
 * module is that owner, and it is the only file in the app that builds a client.
 *
 * **What it does with credentials.** It persists them, through
 * `src/features/auth/tunnel-storage.ts` — the app's use of the keystore, with one
 * adapter per run and a stated web fallback — and it is the ONLY caller that may hold an
 * access token (`docs/architecture.md` principle 4). A Radient sign-in is stored when
 * the hand-off succeeds and restored at cold start, VERIFIED rather than trusted; those
 * decisions live in `./radient-restore.ts` as data, so every failure mode (a revoked
 * grant, a lapsed one, a tunnel that is gone) is a case a test can name and this file
 * only carries out. No token enters a store or a component, and the one thing that
 * still lives only for the life of the process is the route itself. Sign-out still
 * revokes with the control plane, because that is a consequence of the route ENDING
 * rather than of persistence (`docs/adr/0002`).
 *
 * Earlier revisions of this comment said flatly that nothing was persisted. That was
 * true when it was written and is the reason the app re-ran the whole browser hand-off
 * on every launch for a signed-in Radient reader (review round 3, R3-3) — a self-hosted
 * reader with a saved tunnel was dialled straight in while the RECOMMENDED path was the
 * worse one. The restore it now does is the fix, and its failure modes are the ones the
 * round names.
 *
 * **The `lo-*` query parameters are web-only and deliberate.** The web target is
 * the surface the audit harness drives (`docs/adr/0003`), and the deployment
 * shape for it is a relay serving the bundle itself. Reading the address, the
 * password and the cleartext opt-in from the query string is how that surface is
 * pointed at one specific relay for a capture — gated on `Platform.OS === "web"`
 * so a URL can never redirect the native app.
 */

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { AppState, Platform } from "react-native";
import { useStore } from "zustand";
import {
	clearStepUpRequired,
	createRelayClient,
	type DiscoveredComputer,
	type DiscoveryResult,
	discoverComputers,
	type RadientTokens,
	type RouteProfile,
	SecureStoreUnavailableError,
	submitTunnelStepUp,
	type TunnelSession,
	TunnelSessionError,
	TunnelSessionManager,
	type TunnelStepUpChallenge,
	TunnelStepUpError,
	type TunnelStepUpSecret,
	validateCustomBaseUrl,
	validateRadientHostname,
} from "@/connection";
import { randomState } from "@/connection/pkce";
import {
	accessTokenNeedsRefresh,
	mfaRequirementFromError,
	RadientAuthError,
	type RadientMfaRequirement,
} from "@/connection/radient-oauth";
import { createRadientRefresher } from "@/connection/radient-refresh";
import {
	proveRecoveryAuthority,
	recoveryAuthorityScope,
} from "@/connection/recovery-authority";
import {
	describeSecureStorageRefusal,
	isSecureStorageRefusal,
	type SecureStorageRefusal,
} from "@/connection/secure-storage-refusal";
import {
	registerStartupAuthorizationCleanup,
	startupAuthorizationLifecycle,
} from "@/connection/startup-authorization";
import type { SessionListFrame } from "@/contracts";
import { agentAvatarCache } from "@/features/agent-avatar/agent-avatar";
import * as tunnelStorage from "@/features/auth/tunnel-storage";
import {
	type ColdStartCredentials,
	clearStoredCredentials,
	clearStoredOauth,
	readSavedComputers,
	readSavedTunnel,
	readStoredOauth,
	readStoredTunnelSession,
	rememberLiveComputer,
	removeSavedTunnel,
	type SavedTunnel,
	writeSavedTunnel,
	writeStoredOauth,
	writeStoredTunnelSession,
} from "@/features/auth/tunnel-storage";
import { routeInvalidSentence } from "@/features/auth/tunnel-verdict";
import { clearCloudDelivery } from "@/features/cloud-session/cloud-storage";
import {
	noteStartTargetSupport,
	startTargetSupport,
} from "@/features/home/start-targets";
import { forgetAskDrafts } from "@/features/session/ask-drafts";
import { reconnectDelay } from "@/features/session/connection-view";
import { clearAuthorizationData } from "@/features/session/device-storage";
import {
	notifyDraftRecoveryReady,
	prepareDraftRecovery,
	prepareOrdinaryPrivateStorage,
} from "@/features/session/draft-recovery";
import { clearNativePickerCache } from "@/features/session/picker-cache";
import { pickerPrivacy } from "@/features/session/picker-privacy";
import {
	createResumeClock,
	heldTimer,
	OUTAGE_GRACE_MS,
	type ResumeClock,
} from "@/features/session/resume-hold";
import {
	catalogueRereadOnConfig,
	insideResumeWindow,
	STREAM_WAKE_SILENCE_MS,
	shouldWakeStream,
} from "@/features/session/resume-plan";
import { sessions } from "@/features/session/runtime";
import { listDeltaDeclared } from "@/features/session/steer-journal-order";
import { sessionStreamPool } from "@/features/session/stream-linger";
import { pushComputerHandles, warmCache } from "@/features/session/warm-store";
import { setLocaleSource, t } from "@/i18n";
import {
	loadNativeTrayPort,
	reconcileRelaySessionBanners,
} from "@/notifications/relay-session-reconcile";
import { registerBackgroundSessionReconcile } from "@/notifications/session-banner-reconcile";
import { sessionPushRouteKey } from "@/notifications/session-push-registration-state";
import {
	type ErrorSurface,
	type RelayEndpoints,
	RelayError,
	type RelayStream,
	STREAM_SILENCE_MS,
	type StreamStatus,
} from "@/relay";
import { createRefusalGrace, rearmableOnWake } from "@/relay/refusal-grace";
import {
	attachCatalogueConfigInvalidation,
	catalogueScopeKey,
	catalogueStore,
} from "@/state/catalogue-store";
import { type ConfigSnapshot, createConfigStore } from "@/state/config-store";
import {
	type ConnectionSnapshot,
	createConnectionStore,
	isUsable,
} from "@/state/connection-store";
import { createListStore, type ListSnapshot } from "@/state/list-store";
import type { WarmScope } from "@/state/warm-cache";
import { warmSync } from "@/state/warm-sync";
import { relayWarmSyncScope } from "@/state/warm-sync-relay";
import { retireTeamBridgeDevice } from "@/team-bridge/retirement";
import {
	customRouteAuthentication,
	nativeCredentialRetirement,
} from "./authentication-lifecycle";
import {
	autoOpenable,
	openUsualComputer,
	optimisticColdStartComputer,
} from "./cold-start-computer";
import { type ConfigStreamHandle, startConfigStream } from "./config-stream";
import { type CloudGrant, createRadientAccess } from "./radient-access";
import {
	adoptableSession,
	carryOutRestore,
	RESTORE_UNREACHABLE_MESSAGE,
} from "./radient-restore";
import { beginRadientSignIn, type SignInState } from "./radient-sign-in";
import {
	failureSubject,
	mfaRequirementFromRelayError,
	type RefusalCopy,
	type RefusalView,
	radientUnauthorizedSurface,
	radientUnreachableError,
	refusalFromError,
	stepUpFromRelayError,
	transientCopy,
	tunnelSessionRelayError,
} from "./refusal";
import {
	authenticateCustomRoute,
	type RouteAdmission,
	routeAdmission,
} from "./route-admission";
import {
	appendSignInDiagnostic,
	type SignInDiagnostic,
	SignInSupersededError,
	signInErrorClass,
} from "./sign-in-diagnostics";
import {
	reasonCodeOf,
	reasonForStatus,
	type StreamHealthReason,
} from "./stream-health-reason";
import { webRelayNameOverride } from "./web-relay-name";

/** Shared sign-in expiry copy used by discovery 401 and optimistic cold-start
 *  reconciliation so both surfaces present the exact same sentence. */
const RADIENT_SESSION_EXPIRED_MESSAGE = "Your Radient session expired.";

/**
 * The three stores, as process-wide singletons.
 *
 * Built here rather than inside the provider so a hook can read them without a
 * second context, and so a test can build its own instance from the exported
 * factories. The provider mounts once, in the root layout, so "process-wide" and
 * "screen-wide" are the same lifetime in this app.
 */
export const connectionStore = createConnectionStore();
export const listStore = createListStore();
export const configStore = createConfigStore();

// Registration outlives route/provider mounts, just like the credential store.
// Startup storage registers independently, avoiding an auth/coordinator cycle.
registerStartupAuthorizationCleanup(clearAuthorizationData);
/* An answer typed into the ask sheet is kept in memory for the app run (a-5712);
 *  at the same boundary as the warm cache it must go, or a signed-out session's
 *  typed text would outlive its account (review r1 F8). */
registerStartupAuthorizationCleanup(async () => forgetAskDrafts());

/* The warm cache's owner key for the route in force (`state/warm-cache.ts`): the
 * Radient account (null on a custom tunnel) plus the durable route key. Set when a
 * route begins, so the cached list and conversation can paint before any network
 * call; read by `use-session.ts` to hydrate and save a conversation. Module scope
 * for the same reason the stores above are: one route at a time per process. */
let warmScope: WarmScope | null = null;
export const currentWarmScope = (): WarmScope | null => warmScope;
type StartupRouteAdmission = RouteAdmission & {
	authorizationRevision: number;
	routeKey: string;
};

/* The i18n runtime reads the relay's RESOLVED language from this store and from
 * nowhere else (`src/i18n/locale.ts` explains why that is the only source). The
 * registration is a function rather than an import so the runtime stays free of
 * this file's `react-native` dependency and can be exercised in Node. */
setLocaleSource(() => configStore.getState().language);

export const useConnectionState = <T,>(
	selector: (state: ConnectionSnapshot) => T,
): T => useStore(connectionStore, selector);

export const useListState = <T,>(selector: (state: ListSnapshot) => T): T =>
	useStore(listStore, selector);

/**
 * Subscribe to the config stream's snapshot — today, the resolved LANGUAGE.
 *
 * WHY IT IS EXPORTED RATHER THAN READ THROUGH `getState()`. `t()` reads the
 * locale at CALL time, which is what keeps a copy module from freezing the
 * language it was first imported in — but it cannot make an already-painted
 * screen repaint. A screen that keeps its copy in a `useMemo` therefore needs
 * BOTH: a subscription that re-renders it when a frame changes the language, and
 * the language in the memo's dependency list so the memo re-runs. Home's composer
 * is the surface that needed this (review M3): its controls and chips are memoised
 * over pure copy readers, so a language change while mounted kept the old
 * sentences until some unrelated state moved. Every screen that memoises copy
 * (home, conversations pane, notifications, …) calls `useLocaleFrame()` and lists
 * the value in those memos' dependency arrays; nothing reads the config store directly.
 */
export const useLocaleFrame = (): string | null =>
	useStore(configStore, (state: ConfigSnapshot) => state.language);

/** How long the list stream waits before reopening after a transport failure.
 *  Long enough that a phone coming out of a tunnel does not hammer the relay,
 *  short enough that the list is live again before the reader notices. A clean
 *  end-of-body is NOT this path — the connection layer rotates on its own. */
const RESTART_MS = 2_000;

/** See `Connection.diagnosticError`. `error` is kept when the cause was a typed
 *  failure (the transient notice reads its reason/kind); a stalled stream's
 *  synthetic cause has only its summary. */
export type DiagnosticError = {
	summary: string;
	/** Epoch ms. */
	at: number;
	error: RelayError | null;
	/** Who wrote it. Only a `stream` record — the list stream retrying through a
	 *  blip, or stalling — is the stream's to clear on its next good frame. An
	 *  `action` record (a refusal raised by `noteError`, a failed manual
	 *  `refreshList`, the 401 hook, the cold start) outlives the stream's frames:
	 *  a refresh can fail while the stream keeps delivering, and clearing its
	 *  cause left Settings showing the refusal beside "Last error: None"
	 *  (PR #261 R2-2). */
	source: "stream" | "action";
};

/** A stalled stream's cause for Diagnostics, when `sse.ts` reported no error
 *  (an early EOF, or the 35 s silence watchdog's teardown): never "None"
 *  beside "Not answering" (PR #261 U3/Q4). Technical text, English by design. */
export function stalledSummary(status: StreamStatus): string {
	if (status.lastError) return status.lastError.summary;
	const open =
		status.lastOpenMs === undefined
			? ""
			: ` after ${Math.round(status.lastOpenMs / 1000)} s`;
	return status.lastEnd === "eof"
		? `stream ended early${open}`
		: `stream stalled: no data${open}`;
}

/** What the connection pill shows, derived from the stream's own status. */
export type StreamHealth =
	| "idle"
	| "connecting"
	| "live"
	| "degraded"
	| "offline";

export type ConnectCustomInput = {
	url: string;
	password: string;
	allowInsecure: boolean;
	/** The saved computer being reconnected, when the caller knows it (a tap on a
	 *  computer switcher row). Recording the live route by this id, not by address,
	 *  is what keeps two saved computers at one address apart (decision a-2a8b). */
	computerId?: string;
};

/**
 * How a `connectCustom` attempt ended, for the ONE caller that must react to it:
 * the own-tunnel screen's Save and connect, which navigated home unconditionally
 * and so dropped a refused reader on "Not connected / Not answering" with no
 * reason and no draft (diagnostic run 42855980853, PR #216).
 *
 * Read from the store at the end of the attempt rather than threaded through each
 * early return: every refusal path already records itself with `noteFailure`, so
 * the store's phase is the single truth and a new early return cannot forget to
 * report. `live` is ONLY a route that reached `markLive`; anything short of that
 * (still minting, a silent `false` from authentication) counts as refused, so the
 * screen never leaves the form for a route that is not answering.
 *
 * Every other caller (computer switcher, settings, cold start, the web override)
 * ignores the value and keeps its existing behaviour: the failure is still in the
 * store and still painted by the refusal surface exactly as before.
 */
export type ConnectCustomOutcome =
	| { status: "live" }
	/** A newer route action replaced this one; its own outcome is the one to show. */
	| { status: "superseded" }
	| {
			status: "refused";
			/** The store's sanitised sentence (`displayableMessage`), or null. */
			detail: string | null;
			/** Set when this device's secure storage was what refused. */
			storageRefusal: SecureStorageRefusal | null;
			/** The store's surface, so the screen can name a KNOWN cause (a relay
			 *  401 is `password`) in the reader's words instead of the relay's
			 *  fragment. `null` when the attempt never recorded a failure. */
			surface: ErrorSurface | null;
	  };

/** What `saveCustomRoute` could keep. `storageRefusal` is set when the keystore
 *  refused the write: the route still works for this run (see `writeSavedTunnel`),
 *  but the reader is told it will not survive a restart. */
export type SaveCustomRouteResult = {
	persistent: boolean;
	storageRefusal: SecureStorageRefusal | null;
};

export type Connection = {
	connectCustom: (input: ConnectCustomInput) => Promise<void>;
	/** `connectCustom`, reporting how the attempt ended. A separate member rather
	 *  than a changed return type so every existing caller (switcher, settings,
	 *  cold start) and every test double keeps its exact contract. */
	connectCustomOutcome: (
		input: ConnectCustomInput,
	) => Promise<ConnectCustomOutcome>;
	signInWithRadient: () => Promise<void>;
	refreshComputers: () => Promise<void>;
	/** What the console says about the account's billing, when discovery returned
	 *  it: `null` before any computer is known. The amount of a paid quote is NOT
	 *  here — the merged client surfaces eligibility and the console's own sentence
	 *  through discovery, so the create command carries a placeholder rather than a
	 *  number this app cannot verify. */
	billing: { eligible: boolean | null; message: string | null } | null;
	/** A discovery pass is in flight. Kept beside the store rather than in it: the
	 *  store's phases describe a ROUTE, and listing an account's computers happens
	 *  before any route exists. */
	discovering: boolean;
	/** The reader's own tunnel from secure storage, or `null`. */
	savedTunnel: SavedTunnel | null;
	/** True when this app accepted a RADIENT grant (interactive or restored) and
	 *  started discovery. The historical name is retained for existing consumers.
	 *
	 *  It exists because a restored sign-in is invisible to the store: no route exists
	 *  yet (the reader has not picked a computer), so `phase` is still `signed-out` and
	 *  a screen cannot tell "signed in, choosing a computer" from "first run". The
	 *  flows' first branch is `Launch →|credential cached| Computers`, and this is the
	 *  bit that lets the landing decide which of the two it is (R3-3). */
	restoredAccount: boolean;
	selectComputer: (computer: DiscoveredComputer) => Promise<void>;
	refreshList: () => Promise<void>;
	/** True while at least one manual `refreshList()` read is in flight on the
	 *  current route's client. Distinct from `busy`, which also covers sign-in,
	 *  sign-out and startup route admission (and is why `listRefreshing` had to
	 *  hide `busy` once a route was connected, leaving a pull-to-refresh on a live
	 *  route with no spinner at all). Drives the drawer's `Updating…` pill and
	 *  pull-to-refresh control. */
	refreshingList: boolean;
	/** False means remote sign-out was not confirmed: callers must not show a success toast. */
	signOut: () => Promise<boolean>;
	/** Persists the reader's own tunnel, so a self-hosted setup survives a
	 *  restart. Storage is written HERE rather than by a screen: two screens can
	 *  save a tunnel (setup, and Settings' edit), and the record has one owner. */
	saveCustomRoute: (
		input: ConnectCustomInput,
	) => Promise<SaveCustomRouteResult | null>;
	/** Forgets the saved own-tunnel. Deliberately not a sign-out: a reader
	 *  dropping a tunnel keeps their Radient login, and vice versa. */
	removeCustomRoute: () => Promise<void>;
	/** Whether the saved tunnel survives a restart on this runtime. Settings says
	 *  which it is instead of implying the keystore everywhere. */
	tunnelStoragePersistent: () => Promise<boolean>;
	/** Retries whatever failed last, through the same call that failed. */
	retry: () => Promise<void>;
	/** Whether a connection attempt is in flight. */
	busy: boolean;
	/** True once the cold start has finished deciding whether there is anything to
	 *  resume — the saved own-tunnel read, or a `?lo-relay` override.
	 *
	 *  A screen cannot tell "no credentials YET" from "no credentials" without it, and
	 *  that difference is a whole screen's honesty: the store's initial phase IS
	 *  `signed-out`, so the first render of a CONNECTED cold start looks identical to a
	 *  first run. A screen that routed to the welcome surface on `!route` alone bounced
	 *  a connected reader to `/welcome` on every launch (it did exactly that on the
	 *  capture harness's cells, which never reached the relay at all). */
	coldStartSettled: boolean;
	/** The live client, or `null` when there is no route. A screen uses it for the
	 *  read and command routes it owns, and never builds a path or a URL itself —
	 *  `src/relay/endpoints.ts` is the only module that knows the relay's shape. */
	relay: () => RelayEndpoints | null;
	/**
	 * A current Radient OAuth access token, or `null` when the reader is not signed
	 * in to Radient. For HUB calls only (Team Bridge, `src/team-bridge/client.ts`),
	 * which go to `api.radienthq.com` directly and need no computer or route.
	 *
	 * The ONE owner of token freshness stays this provider: an expired grant (or a
	 * `force` after a hub 401) is refreshed here with the rolling refresh token,
	 * single-flight, and the rotated grant is persisted. A refresh the server
	 * refuses (`invalid_grant`) answers `null`, so the caller's state is "sign in",
	 * never a loop. Without this seam a hub client would need its own copy of the
	 * refresh rule, which is how two surfaces disagree about whether the reader is
	 * signed in.
	 */
	radientAccessToken: (options?: { force?: boolean }) => Promise<string | null>;
	/** Sign-out-only bearer access: shares rotation without entering durable retirement. */
	radientRetirementAccessToken: (options?: {
		force?: boolean;
		accountId?: string;
	}) => Promise<string | null>;
	/** True while a Radient grant is held in memory (a sign-in or a restore). */
	radientSignedIn: boolean;
	/** Stable account owner; rotating the same account token does not change it. */
	radientAccountId: string | null;
	cloudGrant?: CloudGrant | null;
	streamHealth: StreamHealth;
	/** The route-level resume clock (the list/config streams' own). Screens
	 *  whose one-off reads re-run around a return hold a transient failure
	 *  inside its window, as the streams do (PR #246 QA: the home's folder and
	 *  model banners on a resume blip). Stable for the provider's life. */
	resumeClock: ResumeClock;
	/** The raw code behind `streamHealth` (`stream_stalled`, a gateway reason, a
	 *  relay code or a `RelayErrorKind`), or null while healthy. Diagnostics only:
	 *  see `stream-health-reason.ts` for why it is carried and never translated. */
	streamHealthReason: StreamHealthReason | null;
	signInState: SignInState;
	signInDiagnostics: readonly SignInDiagnostic[];
	/** The last TERMINAL typed failure: the one that raised the refusal on
	 *  screen. `use-session` reads it to decide a session is stopped, so a
	 *  failure the list stream is still retrying never lands here (PR #261 R1);
	 *  that one is `diagnosticError`. */
	lastError: RelayError | null;
	/** Diagnostics' "Last error": the latest cause of ANY kind — terminal, a
	 *  retrying stream's, a stalled stream's synthetic cause — with when it was
	 *  recorded. Read only by Diagnostics and Copy diagnostics, never by a
	 *  phase, so recording it cannot move a screen (R1). Cleared by the next
	 *  good frame and by a route start. */
	diagnosticError: DiagnosticError | null;
	/** A non-blocking notice for a failure the list stream is retrying and the
	 *  computer NAMED (`server_unavailable`, `wait_*`, `check_status`), with
	 *  that cause's sentence (PR #261 Q3). `null` while a refusal shows. */
	transient: RefusalCopy | null;
	/** The notice's Retry: reopen the list stream now instead of waiting out
	 *  its backoff. */
	retryTransient: () => void;
	/** The refusal to render, or null. Decided from the store's surface. */
	refusal: RefusalView | null;
	/** Account-level org-enforced MFA requirement (RFC §8.4), exposed so Team
	 *  Bridge surfaces (`BridgeGate`, `TeamBridgeDrawerPane`) can read it
	 *  alongside `signInWithRadient` even while a `custom` route stays live. */
	mfaRequirement: RadientMfaRequirement | null;
	/** Records or clears account-level org-MFA context without disturbing a live
	 *  route or grant (used when handing off from per-org Team Bridge MFA cards
	 *  to `/sign-in`). */
	setMfaRequirement: (mfa: RadientMfaRequirement | null) => void;
	/** The tunnel mint's `401 stepup_required` for the current computer, while
	 *  it is the refusal on screen; `open` is whether its sheet shows. */
	stepUp: StepUpPrompt | null;
	/** Confirms with one code, then re-runs the route ONCE. Rejects with a
	 *  `TunnelStepUpError` the sheet renders (wrong code, locked, network); a
	 *  `reauth` answer instead closes the sheet onto the normal sign-in. */
	submitStepUp: (secret: TunnelStepUpSecret) => Promise<void>;
	/** Hides the sheet; the refusal's "Confirm it's you" reopens it. */
	dismissStepUp: () => void;
};

export type StepUpPrompt = {
	challenge: TunnelStepUpChallenge;
	open: boolean;
};

const ConnectionContext = createContext<Connection | null>(null);

/** Web-only: the relay a capture run pointed this build at. */
function webRelayOverride(): ConnectCustomInput | null {
	if (Platform.OS !== "web" || typeof location === "undefined") return null;
	const params = new URLSearchParams(location.search);
	const url = params.get("lo-relay");
	if (!url) return null;
	return {
		url,
		password: params.get("lo-relay-password") ?? "",
		allowInsecure: params.get("lo-relay-insecure") === "1",
	};
}

function healthFrom(status: StreamStatus): StreamHealth {
	switch (status.state) {
		case "open":
		// `rotating` is live on purpose: the gateway ends every stream at 60 s,
		// so a client that painted reconnecting on the boundary would flash once a
		// minute forever (`docs/ux/flows.md` § 9, `C1`).
		case "rotating":
			return "live";
		case "connecting":
			return "connecting";
		case "stalled":
			return "degraded";
		case "closed":
			return "offline";
		case "idle":
			return "idle";
	}
}

/** Builds the profile for a discovered computer, through the validator so the
 *  hostname form is checked in one place rather than trusted here. */
function routeForComputer(computer: DiscoveredComputer): RouteProfile | null {
	const result = validateRadientHostname(computer.hostname, computer.tunnelId);
	return result.ok ? result.route : null;
}

/**
 * Remembers the computer a route just reached, for the computer switcher: once the
 * route is LIVE, never on a pick, because a computer that refused or never answered
 * is not one this phone has used. Fire-and-forget: the registry is a keystore
 * write, and a route must not wait on it or fail with it. The id lands in the store
 * only while the same route is still current, so a slow write cannot label the
 * next one. Module scope for the same reason as `verifiedRetirement`.
 */
const rememberLiveRoute = (
	admission: RouteAdmission,
	computerId: string | undefined,
	radientAccount: string | null,
): void => {
	const state = connectionStore.getState();
	const route = state.route;
	if (!route || !admission.isCurrent()) return;
	/* Discovery's name when it has one; otherwise NONE, so the registry keeps the
	 *  name it already holds. A custom route clears discovery, so switching back to a
	 *  Radient computer from one passed `undefined` here and the hostname overwrote
	 *  the reader's name for it (PR #122 QA round 1, Q2; review m2). */
	const name =
		route.mode === "radient"
			? state.discoveredComputers.find(
					(computer) => computer.tunnelId === route.tunnelId,
				)?.name
			: webRelayNameOverride();
	void rememberLiveComputer(route, {
		name,
		computerId,
		/* The account the route was minted under, so the switcher lists this computer
		 *  for that account only (review M2). Omitted when unknown, which keeps a key
		 *  the entry already has instead of erasing it. */
		...(route.mode === "radient" && radientAccount !== null
			? { account: radientAccount }
			: {}),
		/* Re-checked INSIDE the registry's serialised write: a sign-out that cleared
		 *  the registry while this write was queued ended the route, so the write is
		 *  dropped instead of putting a hostname back into a wiped list (review m3). */
		onlyIf: admission.isCurrent,
	}).then((entry) => {
		if (entry && admission.isCurrent())
			connectionStore.getState().noteComputer(entry.id);
	});
};

/** A Radient pick with no stored grant at all: the sign-in surface's sentence. */
const RADIENT_PICK_SIGNED_OUT = "Sign in with Radient to use this computer.";

/** Turns an unverified purge into the typed refusal the surfaces already know,
 *  so a sign-out reports `false` rather than pretending the device is clean.
 *  Module scope on purpose: it reads no component state, so it never becomes a
 *  hook dependency that changes on every render. */
const verifiedRetirement = (
	retirement: Promise<SecureStorageRefusal | null>,
): Promise<void> =>
	retirement.then((refusal) => {
		if (refusal === null) return;
		/* The sanitised cause rides on `cause` (plain data, no platform message) so
		 *  `noteError` can put it in the store and the screens can say the DEVICE
		 *  refused, with its code. It used to be dropped here, leaving only a bare
		 *  diagnostic surface (PR #216 evidence). */
		throw new RelayError(
			"rejected",
			"Cannot confirm those local drafts were removed",
			{
				surface: "diagnostic",
				detail: "",
				cause: refusal,
				diagnostic: `secure-storage ${refusal.step} ${refusal.kind}${refusal.code ? ` ${refusal.code}` : ""}`,
			},
		);
	});

/** The keystore refusal a typed failure carries, if any. */
const storageRefusalOf = (error: RelayError): SecureStorageRefusal | null =>
	isSecureStorageRefusal(error.cause) ? error.cause : null;

/** A credential renewal's failure, as the ACCOUNT-level outcome the Computers banner
 * already renders. Nothing here deletes a credential: only a confirmed refusal from
 * the resource itself (the `unauthorized` arm) does, because a refresh the server
 * refused says the grant was not accepted, not that the login ended.
 *
 * A throw here is not an option: `refreshComputers` is fired as `void` from Settings,
 * the Computers header and the banner's Try now, and awaited inside the connector
 * poll — an escaping rejection stopped that poll's next tick and reported a local
 * condition as a transport failure (review round 1, Q2/R1-M5). */
function grantFailureOutcome(error: unknown): DiscoveryResult {
	if (error instanceof RadientAuthError) {
		if (error.failure === "invalid_grant") {
			const mfa = mfaRequirementFromError(error);
			return mfa ? { kind: "unauthorized", mfa } : { kind: "unauthorized" };
		}
		// The copy is `discovery.ts`'s own, not a new sentence: the same refusal one
		// layer earlier must read the same way.
		if (error.failure === "rejected" && error.status !== undefined)
			return {
				kind: "rejected",
				message: `Radient refused the request (HTTP ${error.status}).`,
				status: error.status,
			};
	}
	// `network`, an unreadable answer, and anything unexpected: nothing was learned
	// about the grant, so the credential stays and the banner offers Try now.
	return {
		kind: "unreachable",
		message: "Radient could not be reached. Check this device's connection.",
	};
}

export const ConnectionProvider = ({
	children,
}: {
	children: React.ReactNode;
}) => {
	const [busy, setBusy] = useState(false);
	const [refreshingList, setRefreshingList] = useState(false);
	/* Tokens of the manual `refreshList()` calls currently in flight. A Set, never
	 *  a counter: a route reset CLEARS this Set in place (same reference, so an old
	 *  call's `finally` still deletes from the shared Set), and `Set.delete` is
	 *  idempotent — an old route's late settle can never drive a count negative or
	 *  clear a NEW route's token that started after the reset. */
	const listRefreshTokensRef = useRef<Set<symbol>>(new Set());
	const [discovering, setDiscovering] = useState(false);
	/* The latest discovery pass, so only it lowers `discovering` (R2-m1). */
	const discoveryPassRef = useRef(0);
	/* See `Connection.coldStartSettled`. */
	const [coldStartSettled, setColdStartSettled] = useState(false);
	const cancelledRef = useRef(false);
	const [savedTunnel, setSavedTunnel] = useState<SavedTunnel | null>(null);
	/* See `Connection.restoredAccount`. */
	const [restoredAccount, setRestoredAccount] = useState(false);
	const [streamHealth, setStreamHealth] = useState<StreamHealth>("idle");
	const [streamHealthReason, setStreamHealthReason] =
		useState<StreamHealthReason | null>(null);
	const [signInState, setSignInState] = useState<SignInState>({ kind: "idle" });
	const [signInDiagnostics, setSignInDiagnostics] = useState<
		SignInDiagnostic[]
	>([]);
	const [lastError, setLastError] = useState<RelayError | null>(null);
	/* The step-up prompt, with what confirming it needs that the sheet must not
	 *  hold: the host the confirmation is for and the route's retry. */
	const [stepUp, setStepUpState] = useState<StepUpPrompt | null>(null);
	const stepUpRef = useRef<{
		hostname: string;
		retry: (() => Promise<void>) | null;
	} | null>(null);
	const setStepUp = useCallback(
		(
			next: {
				hostname: string;
				challenge: TunnelStepUpChallenge;
				retry: (() => Promise<void>) | null;
			} | null,
		) => {
			stepUpRef.current = next
				? { hostname: next.hostname, retry: next.retry }
				: null;
			setStepUpState(next ? { challenge: next.challenge, open: true } : null);
		},
		[],
	);
	const [diagnosticError, setDiagnosticError] =
		useState<DiagnosticError | null>(null);
	/** Records Diagnostics' cause; see `Connection.diagnosticError`. */
	const recordDiagnostic = useCallback(
		(
			cause: RelayError | string,
			source: DiagnosticError["source"] = "action",
		) => {
			if (!mountedRef.current) return;
			const next: DiagnosticError = {
				summary: typeof cause === "string" ? cause : cause.summary,
				at: Date.now(),
				error: typeof cause === "string" ? null : cause,
				source,
			};
			/* A stream blip never overwrites an `action` record: that one names the
			 *  refusal on screen, which stays until the route restarts
			 *  (`beginRoute`), and a stall recorded over it was then cleared by the
			 *  reopen's first frame — Last error "None" beside a refusal (R2-2). */
			setDiagnosticError((current) =>
				source === "stream" && current?.source === "action" ? current : next,
			);
		},
		[],
	);
	/** Reopens the list stream now (`retryTransient`); set by `startStream`. */
	const streamKickRef = useRef<(() => void) | null>(null);

	const clientRef = useRef<ReturnType<typeof createRelayClient> | null>(null);
	const unregisterWarmSync = useRef<(() => void) | null>(null);
	const streamRef = useRef<RelayStream | null>(null);
	const configRef = useRef<ConfigStreamHandle | null>(null);
	/** The list loop in force: `wake` is the resume owner's handle on it and
	 *  `cancel` retires it (including a queued backoff restart) when a new loop
	 *  starts, so two loops can never share the list. */
	const listLoopRef = useRef<{
		cancel: () => void;
		wake: (now?: number, options?: { force?: boolean }) => boolean;
		lastFrame: () => SessionListFrame | null;
	} | null>(null);
	/** The admission `goLive` published, for the resume owner's reopen. */
	const liveAdmissionRef = useRef<RouteAdmission | null>(null);
	/** One resume clock for the route-level streams (`resume-hold.ts`, the same
	 *  clock type `use-session.ts` holds for the conversation stream). */
	const resumeClockRef = useRef(createResumeClock());
	/* The cold-start stale mark on a warm-cache list paint, deferred (PR #246
	 * D1/R8). Marking it at once flashed "Last updated…" (pill plus caption) on
	 * every warm open and then jumped the list 67 px when the seed landed, a
	 * frame later on loopback and hundreds of ms over a tunnel — the "catching
	 * up" the operator asked to be rid of. The rows still paint at once; the
	 * stale mark waits out `OUTAGE_GRACE_MS` and the first live list frame
	 * cancels it, so a seed that is genuinely late still says so. */
	const coldStaleRef = useRef<(() => void) | null>(null);
	const cancelColdStale = useCallback(() => {
		coldStaleRef.current?.();
		coldStaleRef.current = null;
	}, []);
	/* The in-memory grant every request path reads. Written ONLY through the
	 *  accessor's `publish`, so the ref and the rendered `radientSignedIn` cannot
	 *  disagree. */
	const tokensRef = useRef<RadientTokens | null>(null);
	const refreshAccountTokens = useRef(createRadientRefresher()).current;
	const pendingOauthWrite = useRef<RadientTokens | null>(null);
	/** Serialises durable OAuth writes so an older rotation cannot land after a
	 *  newer one and persist a handle the newer rotation already spent. */
	const oauthWriteChain = useRef<Promise<void>>(Promise.resolve());
	/* Mirrors `tokensRef !== null` for RENDERING. The ref stays the source the
	 *  request paths read; this only lets a screen (the Team Bridge gate) re-render
	 *  when a sign-in or a sign-out changes the answer. */
	const [radientSignedIn, setRadientSignedIn] = useState(false);
	const [radientAccountId, setRadientAccountId] = useState<string | null>(null);
	const [cloudGrant, setCloudGrant] = useState<CloudGrant | null>(null);
	const [radientAccessToken, setRadientAccessToken] = useState<
		Connection["radientAccessToken"]
	>(() => async () => null);
	const radientAccessRef = useRef<ReturnType<
		typeof createRadientAccess
	> | null>(null);
	if (radientAccessRef.current === null) {
		radientAccessRef.current = createRadientAccess({
			current: () => tokensRef.current,
			publish: (tokens) => {
				tokensRef.current = tokens;
				if (
					tokens !== null &&
					connectionStore.getState().mfaRequirement !== null
				) {
					connectionStore.getState().setMfaRequirement(null);
				}
				if (mountedRef.current) {
					setRadientSignedIn(tokens !== null);
					setRadientAccountId(accountIdFromToken(tokens?.access ?? null));
					const current = radientAccessRef.current;
					if (current) {
						setRadientAccessToken(() => current.access);
						setCloudGrant(current.cloudGrant());
					}
				}
			},
			/* Main's per-mount deduping refresher, NOT the raw `refreshRadientTokens`
			 *  call the branch threaded through its old ref plumbing: OAuth refresh may
			 *  rotate a single-use handle, and only this owner joins a rotation already in
			 *  flight (main's `usableOauth` shares it). `revokeAuthorization` clears its
			 *  completed-rotation cache at every session end. */
			refresh: refreshAccountTokens,
			write: writeStoredOauth,
			clear: clearStoredOauth,
			invalidGrant: (error) =>
				error instanceof RadientAuthError && error.failure === "invalid_grant",
			onInvalidGrant: (error) => {
				const mfa = mfaRequirementFromError(error);
				if (!mfa) return;
				const store = connectionStore.getState();
				/* A live `custom` own-tunnel route does not depend on the Radient
				 * grant: record only the account-level MFA metadata so Team Bridge
				 * and SignIn show the org-MFA prompt without flipping Home from
				 * `live` to `signed-out`. */
				if (store.route?.mode === "custom") {
					store.setMfaRequirement(mfa);
					return;
				}
				store.noteFailure({
					surface: "sign-in",
					displayableMessage: RADIENT_SESSION_EXPIRED_MESSAGE,
					mfaRequirement: mfa,
				});
			},
			serialize: (operation) =>
				nativeCredentialRetirement.retire(null, operation),
		});
	}

	const managerRef = useRef<TunnelSessionManager | null>(null);
	const retryRef = useRef<(() => Promise<void>) | null>(null);
	/* Re-establishes the CURRENT route from the top: a Radient pick re-mints and
	 *  reconnects, a custom route re-authenticates. Set by whatever began the
	 *  route (`selectComputer`, `connectCustom`), cleared by `beginRoute`. It is
	 *  the retry for a refusal the LIVE list stream raises (PR #261 Q7/U1): the
	 *  stream has stopped and will not come back by itself, so `refreshList`
	 *  (one `GET /api/sessions`) neither reopened it nor cleared the surface, and
	 *  "then tap Retry" did nothing for billing, console, suspended, the Radient
	 *  401 and `relay_stopped`. Re-running the route is what the mint path's
	 *  Retry already did for the same causes. */
	const routeRetryRef = useRef<(() => Promise<void>) | null>(null);
	// Readiness is withdrawn before remote revocation. Keep the unresolved
	// operation independently so ordinary Sign out and diagnostic retry share
	// the same origin even though the selected route has already become null.
	const pendingSignOutRef = useRef<(() => Promise<boolean>) | null>(null);
	// Keep completion identity even after remote success clears the pending
	// callback: an outer durable-clear await must still detect a newer route.
	const revocationOwnerRef = useRef<symbol | null>(null);
	/** The latest revision of the cold-start restore, so the retry a network failure
	 *  offers can re-run the very function that offered it — see `restoreRadient`. */
	const restoreRef = useRef<() => Promise<{ deferred: boolean }>>(async () => ({
		deferred: false,
	}));
	/** The latest `selectComputer`, for the cold start's computer restore. Read
	 *  through a ref so the cold-start effect does not list it as a dependency: a
	 *  new revision of the pick must never re-run the whole cold start. */
	const selectRef = useRef<
		(
			computer: DiscoveredComputer,
			options?: { preAdoptedSession?: TunnelSession | null },
		) => Promise<void>
	>(async () => undefined);
	const mountedRef = useRef(true);
	const signInAbortRef = useRef<AbortController | null>(null);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			/* All three, all synchronous: the attempt's abort goes first so a browser
			 *  hand-off that lands after this unmount cannot publish (main's `ownsUI`
			 *  fence); the lifecycle gate then closes (main) and the in-memory grant's
			 *  request epochs end (Team Bridge), so neither a late scope write nor a late
			 *  hub refresh can publish into the next mount. */
			signInAbortRef.current?.abort();
			startupAuthorizationLifecycle.suspend();
			radientAccessRef.current?.replace(null);
			pendingSignOutRef.current = null;
			revocationOwnerRef.current = null;
			agentAvatarCache.clear();
			streamRef.current?.stop();
			configRef.current?.stop();
			unregisterWarmSync.current?.();
			unregisterWarmSync.current = null;
			clientRef.current?.clearCache();
			clientRef.current = null;
			void nativeCredentialRetirement.retire(
				managerRef.current,
				undefined,
				false,
			);
			managerRef.current = null;
			connectionStore.getState().endRoute();
		};
	}, []);

	/**
	 * The one write of the in-memory Radient grant. Every path that gains or loses
	 * a grant (sign-in, cold-start restore, sign-out, or a discovery 401) goes
	 * through this accessor, so the rendered `radientSignedIn` and
	 * the ref the request paths read can never disagree.
	 */
	const holdRadientTokens = useCallback((tokens: RadientTokens | null) => {
		radientAccessRef.current?.replace(tokens);
	}, []);

	const radientRetirementAccessToken = useCallback(
		(options?: { force?: boolean; accountId?: string }) =>
			radientAccessRef.current?.retirementAccess(options) ??
			Promise.resolve(null),
		[],
	);

	/** Authentication ended without proof — a `401`, a lapsed grant, a cancelled
	 *  login. The gate closes now and the persisted generation is invalidated, but
	 *  NO draft is deleted: the reader's unfinished sentence survives a token blip
	 *  (`docs/ux/flows.md` § C5) and is simply unreachable from the next generation.
	 *  `afterCleanup` is for the credential that is genuinely dead (an expired
	 *  grant), never for private content. */
	const revokeAuthorization = useCallback(
		(afterRevoke?: () => Promise<void>): Promise<boolean> => {
			sessionStreamPool.clearAll();
			agentAvatarCache.clear();
			/* A rotation cached for the session that just ended must never be handed
			 * to the next one (review round 1, R1-n2). */
			refreshAccountTokens.clear();
			/* A recorded `stepup_required` belongs to the sign-in being revoked. */
			clearStepUpRequired();
			return startupAuthorizationLifecycle.revoke(afterRevoke).then(
				() => true,
				() => {
					if (mountedRef.current) {
						setBusy(false);
						connectionStore
							.getState()
							.noteFailure({ surface: "diagnostic", displayableMessage: "" });
					}
					return false;
				},
			);
		},
		/* The refresher instance is stable for the provider's life (created once in a
		 *  ref), and only its cache-clear is reached here. */
		[refreshAccountTokens],
	);

	/** The synchronous half revokes dispatch; the resolved value reports whether
	 * every deletion was VERIFIED. The rejection itself stays on the lifecycle's
	 * own tail, so admission stays closed after a failure even though this
	 * caller-facing promise resolves — no unhandled rejection from a 401 handler,
	 * and no false success either. */
	/** The ONE way a refused Radient grant is withdrawn (discovery 401, a restore
	 *  the server refused). Two fences, in this order, both synchronous: the
	 *  accessor's epoch ends (`holdRadientTokens(null)` — in-flight hub refreshes
	 *  can no longer publish or persist), then `revoke` closes the lifecycle gate.
	 *  The stored-OAuth clear runs INSIDE the lifecycle's revoke step and on the
	 *  native credential queue, so it is ordered after any write already in
	 *  platform storage and before any later sign-in's write (which queues behind
	 *  this step). It deliberately calls the queue directly rather than the
	 *  accessor's `retire()`: that would re-run `replace(null)` when the step
	 *  finally executes, and could end the epoch of a grant held in between. */
	const revokeRadientGrant = useCallback((): Promise<boolean> => {
		holdRadientTokens(null);
		return revokeAuthorization(() =>
			nativeCredentialRetirement.retire(null, clearStoredOauth),
		);
	}, [holdRadientTokens, revokeAuthorization]);

	const retireAuthorization = useCallback(
		(
			preserveUnscoped = false,
			afterCleanup?: () => Promise<void>,
			policy: "retire" | "reauthenticate" = "retire",
		): Promise<SecureStorageRefusal | null> => {
			agentAvatarCache.clear();
			/* Resolves `null` when every deletion was verified, else the SANITISED reason
			 *  (step + platform code). The rejection reason used to be discarded here, so
			 *  a Keychain refusal reached the reader as an unexplained "Not connected".
			 *  `clear` is the fallback step: everything `retire()` does not tag itself is
			 *  part of the purge. */
			return startupAuthorizationLifecycle
				.retire(preserveUnscoped, afterCleanup, policy)
				.then(
					() => null,
					(reason: unknown) => {
						const storageRefusal = describeSecureStorageRefusal(
							reason,
							"clear",
						);
						if (mountedRef.current) {
							setBusy(false);
							connectionStore.getState().noteFailure({
								surface: "diagnostic",
								displayableMessage: "",
								storageRefusal,
							});
						}
						return storageRefusal;
					},
				);
		},
		[],
	);

	/** Records a typed failure: the store owns the surface, and the retry closure
	 *  is what the refusal surface's button re-runs. */
	const noteError = useCallback(
		(error: RelayError, retry?: () => Promise<void>) => {
			/* A `password` refusal on a RADIENT route is the relay behind the tunnel
			 *  refusing this phone (a 401 without `X-Radient-Login`), and the
			 *  response hook already decided not to revoke for it: revoking here
			 *  undid that and threw away a working Radient sign-in (PR #261 U4). Only
			 *  a custom route's password refusal, and every sign-in refusal, revoke. */
			const radientRoute = connectionStore.getState().route?.mode === "radient";
			if (
				error.surface === "sign-in" ||
				(error.surface === "password" && !radientRoute)
			)
				void revokeAuthorization();
			setLastError(error);
			recordDiagnostic(error);
			retryRef.current = retry ?? null;
			/* Any refusal replaces the prompt: it exists only while the mint's
			 *  `stepup_required` is the cause on screen, and opens in place over
			 *  whichever screen raised it, so no draft or navigation is lost. */
			const challenge = stepUpFromRelayError(error);
			const route = connectionStore.getState().route;
			setStepUp(
				challenge && route?.mode === "radient"
					? { hostname: route.hostname, challenge, retry: retry ?? null }
					: null,
			);
			connectionStore.getState().noteFailure({
				surface: error.surface,
				/* `displayableMessage`, NOT `error.detail`.
				 *
				 *  The store's field is named for the taxonomy's sanitised accessor and this
				 *  call site used to bypass it, feeding the RAW `.detail` in its place. That
				 *  put a tunnel edge's or a proxy's body — `<html><body>502 Bad Gateway
				 *  </body></html>` is the one a driven repro produced — into the field the
				 *  store documents as the only way in, from where `refusal.ts` re-read it and
				 *  `RefusalSurface` rendered it verbatim. The accessor is the one thing that
				 *  refuses a `transport` failure's runtime words, an empty body and markup,
				 *  so reading it here is what makes the store's guarantee true rather than
				 *  merely stated. */
				displayableMessage: error.displayableMessage,
				retryAfterMs: error.retryAfterMs ?? null,
				storageRefusal: storageRefusalOf(error),
				mfaRequirement: mfaRequirementFromRelayError(error),
			});
			// Clear any lingering session SSE streams as soon as the route stops
			// being usable (e.g. 401 session expiry / gateway refusal).
			if (!isUsable(connectionStore.getState())) {
				sessionStreamPool.clearAll();
			}
		},
		[recordDiagnostic, revokeAuthorization, setStepUp],
	);

	/** Drops every in-flight manual refresh token on route retirement so a new
	 *  route never inherits the old route's spinner (and the old read's late
	 *  `finally` cannot re-raise it: its token is already gone from the Set). */
	const resetListRefresh = useCallback(() => {
		listRefreshTokensRef.current.clear();
		if (mountedRef.current) setRefreshingList(false);
	}, []);

	const stopStream = useCallback(() => {
		listLoopRef.current?.cancel();
		listLoopRef.current = null;
		streamRef.current?.stop();
		streamRef.current = null;
	}, []);

	/** Stops the config stream. Same lifecycle as the list's — it belongs to the
	 *  route — and silent by design: this stream paints nothing, and its failure
	 *  policy lives in `config-stream.ts`. */
	const stopConfig = useCallback(() => {
		configRef.current?.stop();
		configRef.current = null;
	}, []);

	/**
	 * Opens the list stream, and reopens it when the loop stops on an error.
	 *
	 * The restart lives here rather than in the connection layer for the reason
	 * that layer documents: it never retries a failure it does not understand, and
	 * only the app knows whether a given failure is a "wait and it clears" or a
	 * "the reader must act". Transient failures mark the list stale and keep it on
	 * screen — the cold-start rule, and the difference between stale and blank.
	 */
	const startStream = useCallback(
		(
			client: ReturnType<typeof createRelayClient>,
			admission: RouteAdmission,
		) => {
			stopStream();
			/* A new stream is a new route (or a reader's retry): the previous
			 *  stream's reason describes a failure this stream has not had, and
			 *  `reasonForStatus` keeps a reason through `connecting`, so without this
			 *  the first attempt on computer B would show computer A's code. A typed
			 *  refusal still reaches Diagnostics through `lastError`. */
			if (mountedRef.current) setStreamHealthReason(null);
			// Capture before asynchronous delivery: a reset changes the inbox's
			// watermark domain, even when a reconnect reuses the client object.
			const listGeneration = listStore.getState().connectionGeneration;
			let stopped = false;
			let _attempt = 0;
			/* Resume bookkeeping (the wake rule, `resume-plan.ts`). `runSeq` tags each
			 * `run()`'s stream so the one a wake stops cannot report its own `closed`
			 * as news; `backoff` is the queued restart a wake may cut short. */
			let runSeq = 0;
			// Only an accepted list is progress. Open sockets, keepalives and schema
			// failures cannot make a stale cached list fresh on the next foreground.
			let seenAt: number | null = null;
			let attemptStartedAt = Date.now();
			let awaitingSeed = true;
			let terminal = false;
			/* The refusal that ended this loop, kept so a foreground can re-arm a
			 * GATEWAY refusal (`rearmableOnWake`) and so the first frame after that
			 * clears the refusal it raised, without a tap. */
			let terminalError: RelayError | null = null;
			/* A refusal on a route that served moments ago is retried silently for
			 * two minutes before it is shown (`refusal-grace.ts`; field report
			 * 2026-11-17: "Offline" for 26 minutes over a rate-limit blip). */
			const grace = createRefusalGrace();
			/* Set by a foreground that re-armed this loop after a gateway refusal:
			 * the refusal the first good frame retires. */
			let rearmedFrom: RelayError | null = null;
			let seedTimer: ReturnType<typeof setTimeout> | undefined;
			let progressBackoff = false;
			let recoveryNeeded = false;
			let backoff: ReturnType<typeof setTimeout> | undefined;
			const clearSeedTimer = () => {
				if (seedTimer !== undefined) clearTimeout(seedTimer);
				seedTimer = undefined;
			};
			let lastFrame: SessionListFrame | null = null;
			/* A stale/degraded paint held while the resume window is open; the next
			 * frame cancels it (the #232 pattern, `use-session.ts`'s drop grace). */
			let heldPaint: (() => void) | null = null;
			/* The health the held paint will publish when it fires: the LATEST
			 * held state, so a stall that becomes a failed reopen inside one window
			 * reports what is actually standing at its end. */
			let heldHealth: StreamHealth = "degraded";
			/* A transient stream ERROR is among the held reports: when the paint
			 * fires it is the stale mark plus `degraded`, exactly what the error
			 * paints outside the window, whichever callback armed the timer. */
			let heldStale = false;
			/* The raw reason behind the held report (main's `streamHealthReason`,
			 * PR #258). It is held WITH the health and published with it: the
			 * Diagnostics row reads the reason, so publishing it at once would
			 * leak the very resume blip the window holds back (a `stream_stalled`
			 * beside a "Connected" pill), and a frame that cancels the hold must
			 * cancel its reason too. Typed refusals still publish theirs at once. */
			let heldReason: StreamHealthReason | null = null;
			/* The Diagnostics cause behind the held report (main's `diagnosticError`,
			 * PR #261). Held for the same reason as `heldReason`: Diagnostics'
			 * "Last error" and the transient notice both read it, so recording a
			 * resume blip at once would surface the very blip the window holds
			 * back. Published by `firePaint` with the health; dropped by
			 * `cancelHeld` when a frame lands first. */
			let heldDiagnostic: RelayError | string | null = null;
			/* A resume reopen's `connecting`, held for `OUTAGE_GRACE_MS` (PR #246
			 * Q1-3): every return after ≥ 20 s away reopens, and its RTT painted
			 * "Reconnecting…" each time. The pill appears only if the reopen has not
			 * landed within the grace; any later state cancels it. */
			let heldConnecting: ReturnType<typeof setTimeout> | null = null;
			const cancelHeldConnecting = () => {
				if (heldConnecting !== null) clearTimeout(heldConnecting);
				heldConnecting = null;
			};
			const cancelHeld = () => {
				heldPaint?.();
				heldPaint = null;
				heldStale = false;
				heldReason = null;
				heldDiagnostic = null;
				cancelHeldConnecting();
			};
			/* The retryable error branch never reaches `noteError` (a blip must not
			 * raise a refusal surface), so this is where its raw reason reaches
			 * Diagnostics (PR #258) — at once outside the resume window, or when the
			 * held paint fires inside it. */
			const paintDegraded = (reason: StreamHealthReason | null) => {
				listStore.getState().markStale();
				if (!mountedRef.current) return;
				setStreamHealth("degraded");
				setStreamHealthReason(reason);
			};
			/* The held report, published once the window closes with it still
			 * standing (see `heldHealth` / `heldStale`). Loop-level, not per-run:
			 * the backoff restart that follows a held failure is a new run, and a
			 * per-run check dropped the report the window was holding. */
			const firePaint = () => {
				heldPaint = null;
				if (stopped || !admission.isCurrent()) return;
				const reason = heldReason;
				heldReason = null;
				const diagnostic = heldDiagnostic;
				heldDiagnostic = null;
				if (diagnostic !== null) recordDiagnostic(diagnostic, "stream");
				if (heldStale) {
					heldStale = false;
					paintDegraded(reason);
				} else if (mountedRef.current) {
					setStreamHealth(heldHealth);
					setStreamHealthReason(reason);
				}
			};
			/* The cold-start REST read is now a FALLBACK. It used to run beside the
			 * stream on every route start, so the list loaded twice (the read and the
			 * stream's seed carry the same frame). The first paint is the warm cache
			 * (`beginRoute`) or the seed; the REST read runs once only if the stream
			 * fails before its first frame — the case it existed for. */
			let restFallback = false;
			const readListOnce = () => {
				if (restFallback || lastFrame !== null) return;
				restFallback = true;
				void client
					.sessions({ includePeers: true })
					.then((frame) => {
						if (stopped || !admission.isCurrent() || lastFrame !== null) return;
						listStore.getState().applyFrame(
							{
								sessions: frame.sessions,
								degraded: frame.degraded,
								capabilities: frame.capabilities,
								notifications: frame.notifications,
								unread: frame.unread,
							},
							undefined,
							listGeneration,
						);
					})
					.catch((error: unknown) => {
						if (!admission.isCurrent()) return;
						console.warn(
							"[sessions] the fallback list read could not be applied; the stream keeps retrying",
							error,
						);
						listStore.getState().markStale();
					});
			};

			/* The daemon promises a seed, NOT periodic snapshots: api_list_events
			 * suppresses identical lists and sends comment keepalives while idle.
			 * Reuse the transport's existing silence budget only for the required
			 * seed; after one valid list a quiet healthy stream has NO deadline.
			 * Explicit unreadable lists use the same deduplicated exponential retry
			 * as transport errors, never a byte-driven reconnect hot loop. */
			const recoverList = (error: RelayError) => {
				if (stopped || terminal || !admission.isCurrent()) return;
				clearSeedTimer();
				recoveryNeeded = true;
				listStore.getState().markStale();
				recordDiagnostic(error, "stream");
				if (backoff !== undefined || resumeClockRef.current.backgrounded())
					return;
				progressBackoff = true;
				_attempt += 1;
				backoff = setTimeout(
					() => {
						backoff = undefined;
						progressBackoff = false;
						if (resumeClockRef.current.backgrounded()) return;
						if (stopped || terminal || !admission.isCurrent()) return;
						runSeq += 1;
						streamRef.current?.stop();
						run();
					},
					reconnectDelay(_attempt, undefined),
				);
			};

			const markListStreamHealthy = () => {
				seenAt = Date.now();
				grace.healthy(seenAt);
				/* A loop a foreground re-armed after a gateway refusal is
				 *  serving again: retire the refusal it raised (the same reset
				 *  a Retry tap performs), so the drawer leaves "Offline". */
				if (rearmedFrom !== null) {
					const cleared = rearmedFrom;
					rearmedFrom = null;
					if (mountedRef.current) {
						setLastError((current) => (current === cleared ? null : current));
						if (connectionStore.getState().phase === "refused")
							connectionStore.getState().markLive();
					}
				}
				awaitingSeed = false;
				recoveryNeeded = false;
				clearSeedTimer();
				if (progressBackoff && backoff !== undefined) {
					clearTimeout(backoff);
					backoff = undefined;
					progressBackoff = false;
				}
				_attempt = 0;
				cancelHeld();
				cancelColdStale();
				/* A good frame ends whatever the stream was retrying through:
				 *  Diagnostics stops showing it and the transient notice
				 *  goes (PR #261 R1). Only the stream's OWN record: a
				 *  refusal or a failed manual refresh is not this loop's to
				 *  clear (R2-2, `DiagnosticError.source`). */
				if (mountedRef.current)
					setDiagnosticError((current) =>
						current === null || current.source !== "stream" ? current : null,
					);
			};

			const run = (omitHave = false) => {
				if (stopped || terminal || !admission.isCurrent()) return;
				clearSeedTimer();
				recoveryNeeded = false;
				awaitingSeed = true;
				attemptStartedAt = Date.now();
				backoff = undefined;
				progressBackoff = false;
				const seq = ++runSeq;
				const mine = () => !stopped && seq === runSeq && admission.isCurrent();
				const stream = client.sessionsStream({
					/* The flag goes to the STREAM as well as the REST read below, together:
					 * the relay reads it once at connection open, so a repaint from a
					 * stream that did not ask would drop the remote rows the cold-start
					 * GET painted — the flap the relay's contract warns about. */
					includePeers: true,
					/* Always pass `have=` (empty string on cold start or forced resync)
					 * so daemons matching `daemon.py:9370` stamp `"digest"` on the
					 * initial `event: sessions` seed instead of omitting it. */
					have: omitHave ? "" : () => listStore.getState().lastDigest ?? "",
					delta: () => listDeltaDeclared(listStore.getState()),
					onFrame: (frame) => {
						if (!mine()) return;
						if (frame.kind === "malformed") {
							if (
								frame.event === "sessions_delta" ||
								frame.event === "unchanged"
							) {
								// Delta/unchanged frame unreadable: reopen without `?have=`
								// so the daemon sends a full `sessions` seed immediately.
								runSeq += 1;
								streamRef.current?.stop();
								run(true);
								return;
							}
							/* NOT SILENT (round 1, R1-1). This handler used to fall through for a
							 *  frame the schema refused, so a relay answer this build cannot read
							 *  left the list frozen on its last snapshot with nothing said — the
							 *  shape measured when an `ask` gate failed the whole `sessions`
							 *  frame. The frame is still dropped (the last good list stays), but
							 *  the drop is REPORTED: a line for the diagnosis, and the stale mark
							 *  (`Last updated …`) so the reader can see the list is no longer
							 *  being kept current. The next readable frame clears it. */
							if (frame.event === "sessions")
								recoverList(
									// Do not retain a decoder error: it can contain session data.
									new RelayError(
										"malformed-frame",
										"Unreadable sessions list",
										{
											diagnostic: "sessions_seed_invalid",
											envelope: "keep",
										},
									),
								);
							return;
						}
						if (frame.kind === "unchanged") {
							const confirmed = listStore
								.getState()
								.confirmUnchanged(
									frame.data.digest,
									Date.now(),
									listGeneration,
								);
							if (!confirmed) {
								// Held digest diverged or was dropped: force full seed.
								runSeq += 1;
								streamRef.current?.stop();
								run(true);
								return;
							}
							markListStreamHealthy();
							return;
						}
						if (frame.kind === "sessions_delta") {
							const applied = listStore
								.getState()
								.applyDelta(frame.data, Date.now(), listGeneration);
							if (!applied) {
								// Base digest fence failed: force full seed immediately.
								runSeq += 1;
								streamRef.current?.stop();
								run(true);
								return;
							}
							markListStreamHealthy();
							const snapshot = listStore.getState();
							lastFrame = {
								sessions: snapshot.sessions,
								degraded: snapshot.degraded,
								capabilities: snapshot.capabilities,
								...(snapshot.unread !== null
									? { unread: snapshot.unread }
									: {}),
								...(snapshot.notifications !== null
									? { notifications: snapshot.notifications }
									: {}),
								...(snapshot.lastDigest !== null
									? { digest: snapshot.lastDigest }
									: {}),
							};
							return;
						}
						if (frame.kind === "sessions") {
							markListStreamHealthy();
							const first = lastFrame === null;
							lastFrame = frame.data;
							/* The first frame of a route is saved at once, so a relaunch
							 * after an OS kill paints a list even if the app never saw a
							 * `background`; later frames are saved on `background` only. */
							if (first && warmScope !== null)
								void warmCache.saveList(warmScope, frame.data);
							listStore.getState().applyFrame(
								{
									sessions: frame.data.sessions,
									degraded: frame.data.degraded,
									capabilities: frame.data.capabilities,
									/* THE INBOX COUNTS RIDE THIS SAME FRAME (contract §5.4) and
									 * were dropped at all three application sites, so the badge on
									 * the home bell and the conversations rail could never render
									 * on any relay — the count the design leans on was always
									 * null (design review D3; the mock relay was the other half). */
									notifications: frame.data.notifications,
									unread: frame.data.unread,
									digest: frame.data.digest,
								},
								undefined,
								listGeneration,
							);
						}
					},
					onState: (status) => {
						if (!mine()) return;
						if (status.state === "open") {
							clearSeedTimer();
							attemptStartedAt = Date.now();
							awaitingSeed = true;
							seedTimer = setTimeout(() => {
								if (!mine() || !awaitingSeed) return;
								recoverList(
									new RelayError(
										"transport",
										"Sessions list seed did not arrive",
										{
											diagnostic: "sessions_seed_timeout",
										},
									),
								);
							}, STREAM_SILENCE_MS);
						}
						const health = healthFrom(status);
						const resuming = insideResumeWindow(resumeClockRef.current);
						/* A stall, OR a reopen that failed at transport level (`closed` →
						 * `offline`, PR #246 Q1-2), inside the resume window is the
						 * suspension's own socket dying or the radio still waking, not
						 * news: hold the paint until the window closes (or a frame lands
						 * first and cancels it). Before, only `degraded` was held, so a
						 * woken reopen whose first attempt failed painted the red
						 * "Offline. Messages will send when you're back." pill for ~2 s.
						 * Typed refusals (401, revoked device) never come through here as
						 * news: `onError` below publishes `offline` and the refusal at once. */
						if ((health === "degraded" || health === "offline") && resuming) {
							if (lastFrame === null) readListOnce();
							cancelHeldConnecting();
							heldHealth = health;
							heldReason = reasonForStatus(status.state, heldReason);
							/* The stall's Diagnostics cause rides the hold too (see
							 * `heldDiagnostic`); an `offline` reopen failure records
							 * nothing here, as outside the window. */
							if (status.state === "stalled")
								heldDiagnostic = status.lastError ?? stalledSummary(status);
							if (heldPaint === null)
								heldPaint = heldTimer(resumeClockRef.current, 0, firePaint);
							return;
						}
						if (health === "connecting" && resuming) {
							if (heldConnecting === null && heldPaint === null)
								heldConnecting = setTimeout(() => {
									heldConnecting = null;
									if (mine() && mountedRef.current)
										setStreamHealth("connecting");
								}, OUTAGE_GRACE_MS);
							return;
						}
						if (health === "degraded" && lastFrame === null) readListOnce();
						if (health !== "degraded") cancelHeld();
						if (!mountedRef.current) return;
						setStreamHealth(health);
						setStreamHealthReason((previous) =>
							reasonForStatus(status.state, previous),
						);
						/* `stalled` reaches the pill as "Not answering" WITHOUT an
						 *  `onError` (a mid-body failure under the retry cap, an early
						 *  EOF, the silence watchdog): record its cause so Diagnostics
						 *  never pairs "Not answering" with "None" (U3, Q4). */
						if (status.state === "stalled")
							recordDiagnostic(
								status.lastError ?? stalledSummary(status),
								"stream",
							);
					},
					onError: (raw) => {
						if (!mine()) return;
						clearSeedTimer();
						const error = grace.decide(raw);
						/* A surface the reader must act on ends the loop: retrying a
						 * 401 or a revoked tunnel in a tight cycle is how a phone
						 * burns a battery to annoy a gateway. */
						if (
							error.surface &&
							error.surface !== "none" &&
							error.surface !== "retry" &&
							error.surface !== "computer-offline"
						) {
							/* The stream is over and it is NOT coming back on its own, so the health
							 *  must stop reporting a live stream. This branch used to return with
							 *  `streamHealth` untouched, which left the status pill — and, after the
							 *  D12 fix, the Settings row that reads it — saying "Connected" for a
							 *  route the reader has to re-establish. Measured on a driven kill: the
							 *  pill still read a healthy state 30 s after the relay went away (design
							 *  round 2, D12 rider). The refusal surface below the row carried the
							 *  cause; the health was simply never told. */
							terminal = true;
							terminalError = error;
							if (backoff !== undefined) clearTimeout(backoff);
							backoff = undefined;
							cancelHeld();
							if (mountedRef.current) {
								setStreamHealth("offline");
								setStreamHealthReason(reasonCodeOf(error));
							}
							noteError(error, routeRetryRef.current ?? undefined);
							return;
						}
						/* Inside the resume window the stale mark and the degraded pill are
						 * held (`heldTimer`, the #232 pattern): the failure is the
						 * suspension's, and the restart below usually lands a frame — which
						 * cancels the paint — before the window closes. Typed refusals never
						 * reach this line; they surfaced above, at once. */
						if (insideResumeWindow(resumeClockRef.current)) {
							heldStale = true;
							heldReason = reasonCodeOf(error);
							heldDiagnostic = error;
							if (heldPaint === null)
								heldPaint = heldTimer(
									resumeClockRef.current,
									OUTAGE_GRACE_MS,
									firePaint,
								);
						} else {
							paintDegraded(reasonCodeOf(error));
							/* Record the cause WITHOUT moving the phase: this branch retries by
							 *  itself, so it must not raise a refusal, but Diagnostics' "Last
							 *  error" read "None" while the pill said "Not answering" (a field
							 *  report: a healthy Mac, an "Asleep" phone and nothing to say why).
							 *  NOT `setLastError`: `use-session` reads that one as "stopped",
							 *  and a blip turned the open session into a refusal that never
							 *  cleared (PR #261 R1). The diagnostics-only record also feeds the
							 *  transient notice when the computer named the wait (Q3). */
							recordDiagnostic(error, "stream");
						}
						readListOnce();
						_attempt += 1;
						/* The conversation stream's policy (`reconnectDelay`), so the two
						 * streams of one route back off alike: 2 s, doubling to a 15 s
						 * ceiling, and a server Retry-After only ever lengthens a step. A
						 * flat 2 s turned a Radient outage into a renewal POST every 2 s
						 * per phone once a 5xx stopped being terminal (PR #178 R1-2/Q1). */
						if (backoff !== undefined) clearTimeout(backoff);
						progressBackoff = false;
						backoff = setTimeout(
							run,
							reconnectDelay(_attempt, error.retryAfterMs ?? undefined),
						);
					},
				});
				streamRef.current = stream;
				/*
				 * START IT. `SseConnection` is inert until `start()` — the
				 * constructor only stores its options — and this stream was built
				 * and parked for as long as the provider has existed: the list
				 * repainted only on the cold-start REST read and a pull-to-refresh,
				 * never on a wire frame. MEASURED (2026-10-09, the mesh half's
				 * capture): four app loads against the mock relay recorded four
				 * `GET /api/sessions` and ZERO `/api/sessions/events`, and the mock
				 * serves the stream route correctly — the request was simply never
				 * made. The socket is a route property (see this file's header), so
				 * it is started HERE, where the route is decided, and re-started on
				 * every `run()` — the retry path builds a new stream, and a stream
				 * that is not started is the same defect with a fresh object.
				 *
				 * The slice that found this is the one that needs it most: remote
				 * rows arrive on BOTH transports, and a stream that never opens is a
				 * list that never learns a peer's row changed.
				 */
				stream.connection.start();
			};

			/* The transient notice's Retry (main's `retryTransient`, PR #261 Q3):
			 *  drop the queued backoff and reopen now. It shares the ONE restart
			 *  timer with the wake rule (`backoff`), so a Retry and a resume wake
			 *  can never leave two loops, and it retires the old stream's
			 *  callbacks first (`runSeq`) exactly as `wake` does, so the stopped
			 *  socket's own `closed` is not painted as news. A no-op once this
			 *  loop is stopped or superseded. */
			const kick = () => {
				if (stopped || terminal || !admission.isCurrent()) return;
				if (backoff !== undefined) clearTimeout(backoff);
				backoff = undefined;
				runSeq += 1;
				streamRef.current?.stop();
				run();
			};
			streamKickRef.current = kick;
			const cancel = () => {
				stopped = true;
				clearSeedTimer();
				cancelHeld();
				if (backoff !== undefined) clearTimeout(backoff);
				backoff = undefined;
				/* The identity check keeps a newer loop's kick in place. */
				if (streamKickRef.current === kick) streamKickRef.current = null;
			};
			listLoopRef.current = {
				cancel,
				lastFrame: () => lastFrame,
				/* The wake rule (`shouldWakeStream`): silent ≥ 20 s, waiting out a
				 * backoff, or forced on a real `background → active` transition
				 * (`force: true` bypasses the 20 s blind spot while `?have=<digest>`
				 * keeps an unchanged wake to ~100 bytes). */
				wake: (now = Date.now(), options?: { force?: boolean }) => {
					if (stopped || !admission.isCurrent()) return false;
					if (terminal) {
						/* One fresh attempt per foreground for a loop a GATEWAY refusal
						 * ended: the computer's answer changes without the phone changing,
						 * and before this the loop stayed dead until a tap (08:57 → 09:23 in
						 * the field report). A 401 or a sign-in refusal stays stopped. The
						 * refusal stays on screen until a frame proves the route is back. */
						if (!rearmableOnWake(terminalError)) return false;
						rearmedFrom = terminalError;
						terminal = false;
						terminalError = null;
						if (backoff !== undefined) clearTimeout(backoff);
						backoff = undefined;
						_attempt = 0;
						runSeq += 1;
						streamRef.current?.stop();
						run();
						return true;
					}
					// Join a recent seed request rather than duplicate it on foreground.
					if (
						awaitingSeed &&
						!recoveryNeeded &&
						backoff === undefined &&
						now - attemptStartedAt < STREAM_SILENCE_MS
					)
						return false;
					if (
						!options?.force &&
						!recoveryNeeded &&
						!shouldWakeStream({
							silentMs: seenAt === null ? null : now - seenAt,
							inBackoff: backoff !== undefined,
						})
					)
						return false;
					if (backoff !== undefined) clearTimeout(backoff);
					backoff = undefined;
					_attempt = 0;
					runSeq += 1; // retire the old stream's callbacks before it stops
					streamRef.current?.stop();
					run();
					return true;
				},
			};
			run();
			// A queued restart is inert once admission's revision has been revoked.
			return cancel;
		},
		[noteError, recordDiagnostic, stopStream, cancelColdStale],
	);

	/**
	 * Opens the config stream beside the list stream: the relay's resolved
	 * language (wave-5 slice D). Its rules live in `config-stream.ts`, and one
	 * differs from the list's on purpose — a relay-own `404` means an older
	 * daemon's route is absent and is never retried.
	 */
	const startConfig = useCallback(
		(client: ReturnType<typeof createRelayClient>) => {
			stopConfig();
			configRef.current = startConfigStream(client, configStore, {
				restartMs: RESTART_MS,
			});
		},
		[stopConfig],
	);

	// Keep the shared commands/models catalogue store invalidated on
	// `/api/config/events` changes/resyncs even when no `<Session />` screen is
	// mounted (e.g. while browsing the conversation list).
	useEffect(
		() =>
			attachCatalogueConfigInvalidation(configStore, catalogueRereadOnConfig),
		[],
	);

	/**
	 * THE RESUME OWNER for the route-level streams (the list and the config
	 * stream). Before this, neither had any AppState handling: the OS killed
	 * their sockets on suspension and they came back only when an error backoff
	 * (up to 15 s) happened to fire, painting "Last updated…" and a degraded pill
	 * on the way. The conversation stream has had the same rule since #232
	 * (`use-session.ts`); this is its route-level twin, sharing the clock type.
	 *
	 * - `background`: start the clock's hold and save the list to the warm cache
	 *   while the JS thread still runs — the moment that matters, since iOS may
	 *   kill the process without another word.
	 * - `active` after `background` or a sustained `inactive`: open the resume
	 *   window, overlap a single-flight grant check with waking both streams.
	 *   The loops still decide whether they need to reopen (`shouldWakeStream`).
	 *
	 * No timers, no polling: everything here runs on an OS transition.
	 *
	 * A BACKGROUND LAUNCH (PR #246 review R5-M1) has no `background` transition
	 * to observe: `UIBackgroundModes: remote-notification` (#244) lets iOS start
	 * the process already in the background for a silent push, and on an
	 * unlocked phone the restore succeeds and both streams open there. iOS then
	 * suspends the process and those sockets die silently. Without seeding, the
	 * clock still believed the app was in the foreground, so the user's first
	 * `active` hit the `!clock.backgrounded()` early return — no grant kick, no
	 * wake — and the streams came back only on the error backoff (up to 15 s):
	 * the slow sync on open the operator reported. So the clock starts from the
	 * launch's real state.
	 *
	 * `=== "background"`, not `!== "active"` (unlike `launchedInactive` in the
	 * cold start, whose false positive is a harmless no-op): React Native reads
	 * `initialAppState` while iOS is still finishing the launch, so a FOREGROUND
	 * cold launch can report `inactive` (or `unknown`) here and `active` a moment
	 * later. Seeding on that would open an 8 s resume window over every cold
	 * start and hold its real failures silent. Only an `inactive` observed
	 * after `active` can qualify as a return.
	 *
	 * The warm-cache save `background` does is NOT replayed here: no frame
	 * exists yet at mount, and the list loop already saves a route's FIRST
	 * frame at once (see `onFrame`), which is exactly the frame a background
	 * launch receives before any kill. Later frames are saved on the next real
	 * `background`, as on any launch.
	 */
	useEffect(() => {
		let previous = AppState.currentState;
		let inactiveAt: number | null = null;
		if (previous === "background") resumeClockRef.current.background();
		const subscription = AppState.addEventListener("change", (state) => {
			if (state === "inactive" && previous === "active")
				inactiveAt = Date.now();
			previous = state;
			const clock = resumeClockRef.current;
			if (state === "background") {
				inactiveAt = null;
				clock.background();
				const frame = listLoopRef.current?.lastFrame() ?? null;
				if (frame !== null && warmScope !== null)
					void warmCache.saveList(warmScope, frame);
				// Flush any debounced session warm-cache writes synchronously before OS suspension.
				if (typeof warmCache.flush === "function") void warmCache.flush();
				return;
			}
			if (state !== "active") return;
			const now = Date.now();
			const wasBackgrounded = clock.backgrounded();
			// An inactive-only gap can leave the list just as stale as a suspension.
			// Reuse the wake silence budget so a quick system sheet is not a resume,
			// even when a quiet stream's last list happens to be old.
			const longInactive =
				inactiveAt !== null && now - inactiveAt >= STREAM_WAKE_SILENCE_MS;
			inactiveAt = null;
			if (!wasBackgrounded && !longInactive) return;
			clock.resume();
			const admission = liveAdmissionRef.current;
			if (admission === null || !admission.isCurrent()) return;
			void managerRef.current?.usableSession().catch(() => {
				/* The streams' own grant reads surface a real refusal through their
				 * typed error path; this kick is only a head start. */
			});
			// On a real `background → active` return, bypass the 20 s silence blind
			// spot (`force: true`); paired with `?have=<digest>`, an unchanged list
			// costs only ~100 bytes while a 5 s missed change reflects in 1 RTT.
			listLoopRef.current?.wake(now, { force: wasBackgrounded });
			configRef.current?.wake(now);
		});
		return () => subscription.remove();
	}, []);

	/** Full route teardown shared by optimistic cold-start reconciliation
	 *  (401 revocation or missing/unready/hostname-changed tunnel). Clears
	 *  every transport handle, RAM store, warm scope, retry ref, and retires
	 *  the tunnel manager cleanly without leaving leaked streams or caches. */
	const teardownOptimisticRoute = useCallback(
		(options: { suspendAuth: boolean; revokeManager: boolean }) => {
			cancelColdStale();
			liveAdmissionRef.current = null;
			warmScope = null;
			if (options.suspendAuth) startupAuthorizationLifecycle.suspend();
			agentAvatarCache.clear();
			stopStream();
			stopConfig();
			unregisterWarmSync.current?.();
			unregisterWarmSync.current = null;
			clientRef.current?.clearCache();
			clientRef.current = null;
			const manager = managerRef.current;
			managerRef.current = null;
			void nativeCredentialRetirement.retire(
				manager,
				undefined,
				options.revokeManager,
			);
			retryRef.current = null;
			routeRetryRef.current = null;
			setLastError(null);
			setDiagnosticError(null);
			setStreamHealth("idle");
			setStreamHealthReason(null);
			sessionStreamPool.clearAll();
			sessions.getState().reset();
			catalogueStore.getState().reset();
			listStore.getState().reset();
			resetListRefresh();
			configStore.getState().reset();
			connectionStore.getState().endRoute();
			// Bump linger epoch after advancing `revision` so an unmounting
			// `<Session />` cannot re-park the torn-down route's socket.
			sessionStreamPool.clearAll();
		},
		[cancelColdStale, resetListRefresh, stopConfig, stopStream],
	);

	/** Retire the old client before publishing a provisional route. Its address
	 * is useful for loading/refusal UI, but must not carry protected requests. */
	const beginRoute = useCallback(
		(route: RouteProfile): StartupRouteAdmission => {
			// Route changes include account/computer switches. Retire image bytes
			// before the next credential can address the same agent id and hash.
			agentAvatarCache.clear();
			/* A route that supersedes an in-flight browser sign-in takes its UI too.
			 * The abandoned attempt can no longer publish (`ownsUI()` is false once
			 * the ref is cleared), so its last state — "Waiting for your browser" or
			 * "Signing you in…" — was left on every screen that reads `signInState`
			 * with no way to end it. Settle it here, where ownership moves. */
			if (signInAbortRef.current) {
				signInAbortRef.current.abort();
				setSignInState({ kind: "idle" });
			}
			signInAbortRef.current = null;
			/* Not in `stopStream`: `goLive` restarts the stream right after the
			 * cached paint, which must not cancel that paint's deferred mark. A
			 * superseded route's timer is also fenced by its own scope check. */
			cancelColdStale();
			const authorizationRevision = startupAuthorizationLifecycle.suspend();
			pendingSignOutRef.current = null;
			revocationOwnerRef.current = null;
			stopStream();
			stopConfig();
			unregisterWarmSync.current?.();
			unregisterWarmSync.current = null;
			clientRef.current?.clearCache();
			clientRef.current = null;
			void nativeCredentialRetirement.retire(
				managerRef.current,
				undefined,
				false,
			);
			managerRef.current = null;
			sessionStreamPool.clearAll();
			catalogueStore.getState().reset();
			listStore.getState().reset();
			resetListRefresh();
			configStore.getState().reset();
			setLastError(null);
			setDiagnosticError(null);
			setStepUp(null);
			retryRef.current = null;
			routeRetryRef.current = null;
			connectionStore.getState().startRoute(route);
			// Bump the linger pool epoch after advancing `revision` so an unmounting
			// `<Session />` that did not re-render cannot re-park the prior route's socket.
			sessionStreamPool.clearAll();
			// Keep route ownership independent from the dispatch generation: a 401
			// closes dispatch immediately, but its typed onError must still reach
			// this route's refusal surface rather than disappear as a stale event.
			const admission = routeAdmission(
				connectionStore,
				() => mountedRef.current,
				/* The Radient grant owns the signed-in identity; read it through the ref
				 *  at publish time so a sign-in or refresh that lands after this route
				 *  began still names the account. A custom route has none. */
				route.mode === "radient"
					? () => tokensRef.current?.account_label ?? null
					: undefined,
			);
			liveAdmissionRef.current = null;
			const routeKey = JSON.stringify(route);
			/* The warm cache's owner for this route. The account is the one whose
			 * token is in force NOW; a custom route has none. A cached list is only
			 * ever read back under this exact pair, so a route or account switch
			 * cannot paint another computer's rows. */
			const scope: WarmScope = {
				accountId:
					route.mode === "radient"
						? (tokensRef.current?.account_id ?? null)
						: null,
				routeKey,
			};
			warmScope = scope;
			/* Paint the last-known list before any network call (the cold-start
			 * rule, `docs/architecture.md` "rendered from cache, marked stale"). The
			 * read is async and races the stream's seed: it applies only while the
			 * list is still empty for this route's generation, so it can never
			 * overwrite a live frame, and the stale mark says what it is. */
			const listGeneration = listStore.getState().connectionGeneration;
			void warmCache.loadList(scope).then((cached) => {
				if (
					!cached ||
					warmScope !== scope ||
					!admission.isCurrent() ||
					listStore.getState().frameCount > 0
				)
					return;
				listStore
					.getState()
					/* "cache": the paint is not the computer's answer, so it leaves
					 * `liveFrameAt` null and push registration keeps waiting for the
					 * real first frame (merge of #246 into #264, M1). */
					.applyFrame(cached.frame, cached.savedAt, listGeneration, "cache");
				cancelColdStale();
				coldStaleRef.current = heldTimer(
					resumeClockRef.current,
					OUTAGE_GRACE_MS,
					() => {
						coldStaleRef.current = null;
						if (warmScope === scope && admission.isCurrent())
							listStore.getState().markStale();
					},
				);
			});
			return {
				...admission,
				authorizationRevision,
				routeKey,
			};
		},
		[stopStream, stopConfig, cancelColdStale, resetListRefresh, setStepUp],
	);

	/** Everything a route needs once its credentials are valid. */
	const goLive = useCallback(
		async (
			client: ReturnType<typeof createRelayClient>,
			admission: StartupRouteAdmission,
			computerId?: string,
		): Promise<void> => {
			if (
				!admission.isCurrent() ||
				!startupAuthorizationLifecycle.isCurrent(
					admission.authorizationRevision,
				)
			)
				return;
			if (
				!admission.publish(() => {
					clientRef.current = client;
				})
			)
				return;
			const generation = listStore.getState().connectionGeneration;
			// A submitted first send can outlive Home. Re-read the same live
			// generation at dispatch, including after credential renewal.
			noteStartTargetSupport(client, () => {
				const list = listStore.getState();
				return clientRef.current === client &&
					admission.isCurrent() &&
					generation === list.connectionGeneration &&
					list.liveFrameAt !== null
					? startTargetSupport(list.capabilities)
					: null;
			});
			client.bindImageUploads((id, started) => {
				const list = listStore.getState();
				if (
					clientRef.current !== client ||
					!admission.isCurrent() ||
					generation !== list.connectionGeneration ||
					list.liveFrameAt === null ||
					!supportsImageUploads(list.capabilities.image_uploads)
				)
					return false;
				const row = list.sessions.find((item) => item.session_id === id);
				return row ? row.locality !== "remote" : started;
			});
			const liveSnap = connectionStore.getState();
			catalogueStore.getState().bindClientScope(
				client,
				catalogueScopeKey({
					revision: liveSnap.revision,
					tunnelId: liveSnap.tunnelId,
					warmScope,
				}),
			);
			rememberLiveRoute(
				admission,
				computerId,
				tokensRef.current?.account_id ?? null,
			);
			liveAdmissionRef.current = admission;
			unregisterWarmSync.current?.();
			const cacheScope = warmScope;
			const accountId = tokensRef.current?.account_id ?? null;
			const isRouteLive = () =>
				admission.isCurrent() &&
				startupAuthorizationLifecycle.isCurrent(
					admission.authorizationRevision,
				) &&
				clientRef.current === client &&
				warmScope === cacheScope &&
				(tokensRef.current?.account_id ?? null) === accountId;
			// Computer `attention` wakes reconcile delivered banners against THIS
			// route's fresh state using the already-admitted `client` — never a
			// keystore/credential read of its own, and never gated on Team Bridge's
			// scope. Guarded by the push `computer` handle binding FIRST so another
			// computer's wake (or an unknown binding on a locked device) costs zero
			// relay requests. Shares `unregisterWarmSync` so every route/sign-out
			// teardown unregisters both, and the unregister only clears its own entry.
			const unregisterSessionReconcile = registerBackgroundSessionReconcile(
				async (push, signal) => {
					if (signal.aborted || !isRouteLive()) return false;
					const route = connectionStore.getState().route;
					if (!route) return false;
					let expectedComputer: string | null = null;
					try {
						expectedComputer = await pushComputerHandles.lookup({
							accountId,
							routeKey: sessionPushRouteKey(route),
						});
					} catch {
						return false;
					}
					if (
						expectedComputer === null ||
						expectedComputer !== push.computer ||
						signal.aborted ||
						!isRouteLive()
					) {
						return false;
					}
					const tray = await loadNativeTrayPort();
					if (tray === null || signal.aborted || !isRouteLive()) return false;
					// Read-only reconcile: verdicts read this pass's single `client.sessions`
					// snapshot locally. Never apply it to `listStore` — a digest-less REST
					// frame would wipe SSE `lastDigest` (breaking `sessions_delta` fences)
					// and overwrite newer SSE rows/counts in the background.
					const result = await reconcileRelaySessionBanners(
						client,
						{
							tray,
							isCurrent: () => !signal.aborted && isRouteLive(),
						},
						{ signal, expectedComputer },
					);
					return result.dismissed.length > 0;
				},
			);
			// Only an admitted route can prefetch. The authenticated handle resolver
			// proves the selected relay owns the conversation; an opaque push computer
			// handle is NOT a registry id. Route retirement aborts every prefetch.
			let unregisterWarm: (() => void) | null = null;
			if (cacheScope) {
				unregisterWarm = warmSync.register(
					relayWarmSyncScope({
						client,
						scope: cacheScope,
						cache: warmCache,
						onSeeded: (sessionId, projection) => {
							const snap = connectionStore.getState();
							const owner = {
								revision: snap.revision,
								tunnelId: snap.tunnelId,
								sessionId,
							};
							sessions
								.getState()
								.hydrate(sessionId, projection, owner, Date.now());
						},
						background: {
							key: JSON.stringify([cacheScope.accountId, cacheScope.routeKey]),
							matches: async (computer) => {
								const route = connectionStore.getState().route;
								if (!route) return false;
								return (
									computer ===
									(await pushComputerHandles.lookup({
										accountId: cacheScope.accountId,
										routeKey: sessionPushRouteKey(route),
									}))
								);
							},
						},
						isActive: isRouteLive,
					}),
				);
			}
			unregisterWarmSync.current = () => {
				unregisterWarm?.();
				unregisterSessionReconcile();
			};
			startStream(client, admission);
			startConfig(client);
			/* Startup authorization is admitted by the AUTHENTICATED ROUTE, not by the
			 * list read (review R1-1). Gating it on a frame meant one transient 503 on
			 * `GET /sessions` left a healthy, stream-populated route permanently unable
			 * to start a conversation — the stream's seed frame does not admit, and
			 * neither did a later refresh. The retry covers a storage write that failed
			 * once; `null` means a newer attempt superseded this one and must not retry. */
			const accessToken = tokensRef.current?.access;
			const route = connectionStore.getState().route;
			const recoveryProof =
				Platform.OS !== "web" && route?.mode === "radient" && accessToken
					? proveRecoveryAuthority(accessToken, {
							isCurrent: () =>
								admission.isCurrent() &&
								startupAuthorizationLifecycle.isCurrent(
									admission.authorizationRevision,
								) &&
								tokensRef.current?.access === accessToken,
						})
					: Promise.resolve(null);
			const admitStartup = async (): Promise<void> => {
				for (let attempt = 0; attempt < 2; attempt += 1) {
					if (!isAdmissionActive()) return;
					try {
						await startupAuthorizationLifecycle.admit(
							admission.routeKey,
							admission.authorizationRevision,
							prepareOrdinaryPrivateStorage,
							Platform.OS === "web" ? undefined : null,
						);
						return;
					} catch {
						if (!isAdmissionActive()) return;
					}
				}
				if (isAdmissionActive())
					connectionStore
						.getState()
						.noteFailure({ surface: "diagnostic", displayableMessage: "" });
			};
			const isAdmissionActive = () => admission.isCurrent();
			await admitStartup();
			// Recovery is optional: ordinary generation-backed editors/outboxes do
			// not wait for the control plane. A late proof can import only an untouched
			// empty editor; restored bytes retain separate proof provenance on disk.
			void recoveryProof
				.then(async (owner) => {
					if (!owner || !route || !isAdmissionActive()) return;
					const scope = recoveryAuthorityScope(owner, route);
					if (scope === null) return;
					const admitted = await startupAuthorizationLifecycle.admit(
						admission.routeKey,
						admission.authorizationRevision,
						() =>
							prepareDraftRecovery(
								scope,
								() =>
									admission.isCurrent() &&
									startupAuthorizationLifecycle.isCurrent(
										admission.authorizationRevision,
									),
							),
						scope,
					);
					if (admitted && isAdmissionActive()) notifyDraftRecoveryReady();
				})
				.catch(() => {
					if (
						isAdmissionActive() &&
						startupAuthorizationLifecycle.get() === null
					)
						connectionStore
							.getState()
							.noteFailure({ surface: "diagnostic", displayableMessage: "" });
				});
			/* NO REST LIST READ HERE ANY MORE. It ran beside the stream's seed on
			 * every route start, so a cold start loaded the list twice. The first
			 * paint is now the warm cache (`beginRoute`), then the seed; the REST
			 * read survives as `startStream`'s once-only fallback for a stream that
			 * fails before its first frame — the case the read existed for. */
		},
		[startStream, startConfig],
	);

	const connectCustom = useCallback(
		async (
			{ url, password, allowInsecure, computerId }: ConnectCustomInput,
			restoring = false,
		): Promise<ConnectCustomOutcome> => {
			setBusy(true);
			let admission: StartupRouteAdmission | null = null;
			/* The outcome is read from the store, never assembled per return path; see
			 *  `ConnectCustomOutcome`. */
			const outcome = (): ConnectCustomOutcome => {
				if (admission && !admission.isCurrent())
					return { status: "superseded" };
				const state = connectionStore.getState();
				if (
					state.phase === "live" ||
					state.phase === "degraded" ||
					state.phase === "re-minting"
				)
					return { status: "live" };
				return {
					status: "refused",
					detail: state.detail,
					storageRefusal: state.storageRefusal,
					surface: state.surface,
				};
			};
			try {
				const validated = validateCustomBaseUrl(url, { allowInsecure });
				if (!validated.ok) {
					/* A shape the validator refuses is not a transport failure: it never
					 * reaches the network, and the screen states the reason beside the
					 * field rather than in a refusal surface. */
					setLastError(null);
					connectionStore.getState().noteFailure({
						surface: "none",
						displayableMessage: routeInvalidSentence(validated.code),
					});
					retryRef.current = null;
					return outcome();
				}
				const route = validated.route;
				const privacy = restoring
					? Promise.resolve()
					: verifiedRetirement(retireAuthorization(true));
				admission = beginRoute(route);
				/* The live stream's refusal re-runs this connect, as this
				 *  function's own catch below does (`routeRetryRef`, Q7). */
				routeRetryRef.current = async () => {
					await connectCustom({ url, password, allowInsecure, computerId });
				};
				await privacy;
				await nativeCredentialRetirement.settled();
				if (!admission.isCurrent()) return outcome();
				if (!(await authenticateCustomRoute(route, password, admission)))
					return outcome();
				const client = createRelayClient({
					route,
					onResponse: (facts) => {
						if (admission?.isCurrent() && facts.status === 401) {
							void revokeAuthorization();
							setBusy(false);
							connectionStore.getState().noteFailure({
								surface: "password",
								displayableMessage: "",
							});
						}
					},
				});

				await goLive(client, admission, computerId);
				return outcome();
			} catch (error) {
				if (admission && !admission.isCurrent()) return outcome();
				if (error instanceof RelayError) {
					noteError(error, async () => {
						await connectCustom({ url, password, allowInsecure, computerId });
					});
					return outcome();
				}
				throw error;
			} finally {
				if (mountedRef.current && (!admission || admission.isCurrent()))
					setBusy(false);
			}
		},
		[beginRoute, goLive, noteError, retireAuthorization, revokeAuthorization],
	);

	// Account access and the five-minute tunnel grant have independent lives.
	// Renew in place: retiring authorization here would quarantine drafts and end
	// a perfectly valid route. Only a confirmed terminal refresh refusal may do so.
	const usableOauth = useCallback(
		async (
			force = false,
			rejectedAccess?: string,
		): Promise<RadientTokens | null> => {
			const initial = tokensRef.current;
			if (!initial) return null;
			let current = initial;
			if (
				(force && (!rejectedAccess || initial.access === rejectedAccess)) ||
				accessTokenNeedsRefresh(initial)
			) {
				const renewed = await refreshAccountTokens(initial);
				if (tokensRef.current !== initial && tokensRef.current !== renewed)
					throw new SignInSupersededError();
				if (
					initial.account_id &&
					renewed.account_id &&
					initial.account_id !== renewed.account_id
				)
					throw new SignInSupersededError();
				tokensRef.current = renewed;
				pendingOauthWrite.current = renewed;
				current = renewed;
			}
			if (pendingOauthWrite.current === current) {
				const revision = startupAuthorizationLifecycle.getRevision();
				// Persisting the rotation is BEST-EFFORT, exactly as in `radient-restore`:
				// a keystore write that fails says this DEVICE could not record the
				// grant, not that the grant is bad. Keep the rotated token in memory and
				// leave the retry armed, so the next consumer retries THIS write rather
				// than spending the old handle a second time.
				/* Serialised, and re-checked INSIDE the queue: a rotation that arrived
				 * while an earlier write was still in flight owns the durable record, and
				 * letting this older one land afterwards would persist a handle the newer
				 * rotation has already spent — a sign-out on the next launch (review
				 * round 1, R1-M3). */
				const queued = oauthWriteChain.current.then(() =>
					startupAuthorizationLifecycle.runIfCurrent(revision, async () => {
						if (pendingOauthWrite.current !== current) return;
						await writeStoredOauth(current);
						if (pendingOauthWrite.current === current)
							pendingOauthWrite.current = null;
					}),
				);
				oauthWriteChain.current = queued.then(
					() => undefined,
					() => undefined,
				);
				try {
					await oauthWriteChain.current;
				} catch {
					/* The rotated token still works for this run. */
				}
			}
			// A newer rotation, sign-in or route ended this one: stop rather than
			// publish rows for an account this route no longer owns.
			if (tokensRef.current !== current) throw new SignInSupersededError();
			return current;
		},
		[refreshAccountTokens],
	);

	const refreshComputers = useCallback(async () => {
		const ownsGrant = radientAccessRef.current?.capture();
		/* Discovery answers an ACCOUNT question before a tunnel exists. The store's
		 * phases describe a route, so the in-flight flag lives beside it instead of
		 * inventing a route to hang a phase on. */
		const pass = ++discoveryPassRef.current;
		setDiscovering(true);
		const revision = startupAuthorizationLifecycle.getRevision();
		const isCurrent = () =>
			mountedRef.current && startupAuthorizationLifecycle.isCurrent(revision);
		/* ONE latch closer for the whole pass. Every early exit below — a superseded
		 * pass, a superseded rotation, a refusal — used to bypass the inner `finally`
		 * and leave `discovering` raised, which disables Refresh, the banner's Try now
		 * and Settings' Refresh until some later pass happened to finish (review round
		 * 1, R1-M1; the shape PR #121 R2-m1 fixed, re-entered through the new exits). */
		try {
			if (!isCurrent() || !ownsGrant?.()) return;
			let result: DiscoveryResult;
			try {
				const tokens = await usableOauth();
				if (!isCurrent()) return;
				result = await discoverComputers({
					accessToken: async () => tokens?.access ?? null,
				});
				// A resource 401 is not a revocation verdict: the server's clock or a
				// server-side invalidation can outrun our own expiry. Judge it by a
				// refresh before deleting anything — unless a `403 org_mfa_*` already
				// proved an interactive MFA sign-in is required (a refresh cannot
				// satisfy org MFA, RFC INV-09).
				if (
					result.kind === "unauthorized" &&
					!result.mfa &&
					tokens?.refresh &&
					isCurrent()
				) {
					const renewed = await usableOauth(true, tokens.access);
					if (!isCurrent()) return;
					result = await discoverComputers({
						accessToken: async () => renewed?.access ?? null,
					});
				}
			} catch (error) {
				if (!isCurrent() || error instanceof SignInSupersededError) return;
				result = grantFailureOutcome(error);
			}
			if (!isCurrent()) return;
			switch (result.kind) {
				case "computers":
					connectionStore.getState().setComputers(result.computers);
					return;
				case "none":
					/* An account with no tunnels is a SCREEN, not a failure: it is the set-up
					 * path (F-2). An empty array is how the picker knows to show it. */
					connectionStore.getState().setComputers([]);
					return;
				case "unauthorized": {
					/* The credential is gone SERVER-SIDE — revoked, or past its refresh window.
					 *  Deleted here rather than left for the next launch to retry, so "sign in
					 *  again" is a state the reader passes through once and not a loop. The other
					 *  failure arms deliberately KEEP the credential: an unreachable API, an
					 *  unreadable answer or a refused refresh says nothing about whether the
					 *  grant is still good. A per-org `403 org_mfa_*` (`preserveGrant`) also
					 *  keeps the stored grant intact for unaffected orgs/workspaces (RFC INV-01). */
					if (!result.preserveGrant) {
						void revokeRadientGrant();
					}
					setDiscovering(false);
					/* The rows go with the grant. A revoked account's list left in the store
					 *  stayed rendered in Settings beside "Not signed in with Radient" (PR #121
					 *  review round 1, R1-m1), now that the list outlives a route start. */
					connectionStore.getState().setComputers([]);
					/* The landing latch goes with the credential (review round 5, r5-n1). This
					 *  is the SECOND place a session ends — `signOut` is the other — and a latch
					 *  left set here would route a signed-out reader to `/tunnels` the moment
					 *  this refusal cleared, which is exactly the M2 defect from the other
					 *  direction. */
					if (!result.preserveGrant && mountedRef.current)
						setRestoredAccount(false);
					connectionStore.getState().noteFailure({
						surface: "sign-in",
						displayableMessage: RADIENT_SESSION_EXPIRED_MESSAGE,
						mfaRequirement: result.mfa ?? null,
					});
					return;
				}
				/* The failures that say nothing about the grant are ACCOUNT-level, not a
				 *  route refusal. Routed through `noteFailure` they flipped a live route to
				 *  `refused`, hid the rows they failed to refresh, named the first computer
				 *  as the thing "not ready yet", and offered a Try now that re-ran a route
				 *  action instead of this one (PR #121 design round 1, D2/D3). The Computers
				 *  screen renders this as a banner whose action calls `refreshComputers`. */
				case "unreachable":
				case "rejected":
					connectionStore.getState().noteDiscoveryFailure(result.kind);
					return;
			}
		} finally {
			/* Keyed on the PASS, not on `isCurrent()`. A pick or a route start during an
			 *  in-flight Refresh suspends the authorization revision, so this pass stops
			 *  being current and its result is rightly dropped — but the flag it raised
			 *  must still come down, or the banner's Try now and the header Refresh stay
			 *  spinning (and inert) and an empty list paints the skeleton forever (PR
			 *  #121 review round 2, R2-m1). Only the latest pass may lower it, so an
			 *  older pass finishing late cannot hide a newer one still running. */
			if (mountedRef.current && pass === discoveryPassRef.current)
				setDiscovering(false);
		}
	}, [revokeRadientGrant, usableOauth]);

	const signInWithRadient = useCallback(async () => {
		signInAbortRef.current?.abort();
		const attempt = new AbortController();
		signInAbortRef.current = attempt;
		const ownsUI = () =>
			mountedRef.current && signInAbortRef.current === attempt;
		setSignInDiagnostics([]);
		const trace = (stage: string, errorClass?: string) => {
			if (ownsUI())
				setSignInDiagnostics((trail) =>
					appendSignInDiagnostic(trail, stage, errorClass),
				);
		};
		trace("retiring");
		// Checkpoint before ordinary purge; the sealed vault stays quarantined.
		// UI ownership, callback cancellation and the auth epoch fence this attempt.
		const privacy = retireAuthorization(true, undefined, "reauthenticate");
		// retire() revokes synchronously; capture AFTER it, not before cleanup.
		const revision = startupAuthorizationLifecycle.getRevision();
		const isCurrent = () =>
			ownsUI() &&
			!attempt.signal.aborted &&
			startupAuthorizationLifecycle.isCurrent(revision);
		const requireCurrent = () => {
			if (!isCurrent()) throw new SignInSupersededError();
		};
		cancelledRef.current = true;
		stopStream();
		stopConfig();
		unregisterWarmSync.current?.();
		unregisterWarmSync.current = null;
		clientRef.current?.clearCache();
		clientRef.current = null;
		resetListRefresh();
		/* Through the accessor, not the ref: the epoch must end with the grant so an
		 *  in-flight hub refresh cannot republish it, and `radientSignedIn` re-renders. */
		const priorMfa = connectionStore.getState().mfaRequirement;
		holdRadientTokens(null);
		const retired = nativeCredentialRetirement.retire(managerRef.current);
		managerRef.current = null;
		connectionStore.getState().endRoute();
		/* Keep org-MFA context visible through browser handoff, `?error=access_denied`,
		 * and transient sign-in failures; cleared once a fresh Radient grant is
		 * published (`publish(tokens)`) or on explicit `signOut()`. */
		if (priorMfa !== null) {
			connectionStore.getState().setMfaRequirement(priorMfa);
		}
		setBusy(true);
		setSignInState({ kind: "starting" });
		try {
			await Promise.all([verifiedRetirement(privacy), retired]);
			requireCurrent();
			const result = await beginRadientSignIn({
				signal: attempt.signal,
				onState: (state) => {
					if (isCurrent()) {
						setSignInState(state);
						trace(
							state.kind,
							state.kind === "failed" ? state.errorClass : undefined,
						);
					}
				},
			});
			requireCurrent();
			if (!result.ok) {
				setSignInState(result.state);
				return;
			}
			trace("persisting");
			// Publish admission only after durable persistence completes. A newer
			// route/attempt cannot receive this grant, nor be overwritten by it.
			// Namespace private Cloud storage with the OAuth grant, never a
			// route, decoded label or bearer token. A fresh proof starts empty.
			// No relay may ever have been admitted: retiring its data alone
			// cannot retire an earlier Cloud-only login. Serialize with admission.
			await startupAuthorizationLifecycle.runIfCurrent(
				revision,
				clearCloudDelivery,
			);
			requireCurrent();
			result.tokens.cloud_generation = await randomState({}, 16);
			requireCurrent();
			holdRadientTokens(result.tokens);
			const ownsGrant = radientAccessRef.current?.capture();
			/* Persisted BEFORE discovery, and before any route exists: the credential is
			 *  what makes the NEXT launch a computers screen instead of a second browser
			 *  hand-off, and a discovery that then fails (an unreachable API, an empty
			 *  account) must not throw a valid grant away. A runtime that cannot store it
			 *  still gets a working session this run — `writeStoredOauth` reports which. */
			/* Both fences: the lifecycle revision (a sign-out after this sign-in
			 *  began wins) and the accessor epoch on the native credential queue (a
			 *  replacement grant is never overwritten by this one). */
			/* A fresh browser proof may replace a pending sign-out's retained grant,
			 * but only a verified durable write makes it eligible for next-launch
			 * restore. A newer sign-out wins even if it arrived during that write. */
			const stored =
				await startupAuthorizationLifecycle.replaceCredentialsIfCurrent(
					revision,
					() =>
						radientAccessRef.current?.persist(result.tokens, ownsGrant) ??
						Promise.resolve(false),
				);
			requireCurrent();
			// Web's documented memory-only session is intentional. A native
			// keystore failure is not: expose Retry instead of claiming persistence.
			/* `stored` is the accessor's own durable verdict, read through main's fence:
			 *  `replaceCredentialsIfCurrent` answers false for a superseded revision (which
			 *  `requireCurrent()` above has already turned into `SignInSupersededError`) and
			 *  for a write the platform did not persist. A redundant `{persistent}` object
			 *  would only re-encode the same boolean. */
			if (Platform.OS !== "web" && !stored) throw new Error();
			tokensRef.current = result.tokens;
			setRestoredAccount(true);
			trace("discovering");
			await refreshComputers();
			// Discovery's 401 revokes this revision itself. That is a server
			// refusal, not a competing attempt, and must use the general failure.
			if (ownsUI() && connectionStore.getState().surface === "sign-in")
				throw new Error();
			requireCurrent();
			/* Open the reader's computer by the cold start's own rule (the only one;
			 *  else the last one used; else stay for the picker), BEFORE the state
			 *  returns to idle: the screen that started the sign-in reads the route
			 *  when it leaves (`signInPresentation`), so it lands on Home with a
			 *  computer opening, not on Computers (TestFlight 883). A failed connect
			 *  is the connection's own refusal on Home, exactly as on a cold start. */
			await openUsualComputer({
				signedIn: () => tokensRef.current !== null,
				routed: () => connectionStore.getState().route !== null,
				refused: () => connectionStore.getState().surface !== null,
				ownTunnelPending: () => false,
				computers: () => connectionStore.getState().computers,
				readSaved: readSavedComputers,
				select: (computer) => selectRef.current(computer),
				isCancelled: () => !isCurrent(),
			});
			requireCurrent();
			trace("signed-in");
			setSignInState({ kind: "idle" });
		} catch (error) {
			// A replacement attempt/route owns its own UI. Otherwise even a
			// revoked revision must produce a visible terminal result, not vanish.
			if (ownsUI()) {
				trace("failed", signInErrorClass(error));
				setSignInState({
					kind: "failed",
					detail: t(
						error instanceof SignInSupersededError
							? "mobile.signin.superseded"
							: "mobile.signin.failed",
					),
					errorClass: signInErrorClass(error),
				});
			}
		} finally {
			if (ownsUI()) setBusy(false);
		}
	}, [
		refreshComputers,
		resetListRefresh,
		retireAuthorization,
		stopStream,
		stopConfig,
		holdRadientTokens,
	]);

	/**
	 * The stored Radient grant for a pick that has none in memory — `carryOutRestore`
	 * with no discovery, because the pick already knows its computer. Accepted
	 * tokens land in `tokensRef` only while the pick's route is still current. A
	 * refusal is returned in the restore's own shape (`sign-in` for a grant that is
	 * gone, `retry` for an unreachable Radient, which must NOT discard it).
	 */
	const loadStoredRadient = useCallback(
		async (
			admission: StartupRouteAdmission,
		): Promise<{
			tokens: RadientTokens | null;
			refusal: {
				surface: "sign-in" | "retry";
				displayableMessage: string;
				mfaRequirement?: RadientMfaRequirement | null;
			} | null;
		}> => {
			const outcome = await carryOutRestore({
				readOauth: readStoredOauth,
				writeOauth: async (tokens) => {
					if (admission.isCurrent())
						await startupAuthorizationLifecycle.runIfCurrent(
							admission.authorizationRevision,
							async () => {
								await radientAccessRef.current?.persist(tokens);
							},
						);
				},
				clearOauth: async () => {
					if (admission.isCurrent()) await revokeRadientGrant();
				},
				refresh: (tokens) => refreshAccountTokens(tokens),
				discover: async (tokens) => {
					if (admission.isCurrent()) holdRadientTokens(tokens);
				},
				isCancelled: () => !admission.isCurrent(),
			});
			/* A pick happens in the foreground, so a keystore that cannot answer here
			 *  is not the lock screen's to wait out: offer the retry, keep the grant. */
			if (outcome.deferred)
				return {
					tokens: null,
					refusal: {
						surface: "retry",
						displayableMessage: RESTORE_UNREACHABLE_MESSAGE,
					},
				};
			return {
				tokens: outcome.tokens,
				refusal: outcome.refusal
					? {
							surface: outcome.refusal.surface,
							displayableMessage: outcome.refusal.message,
							mfaRequirement: outcome.refusal.mfa ?? null,
						}
					: null,
			};
		},
		[revokeRadientGrant, holdRadientTokens, refreshAccountTokens],
	);

	const selectComputer = useCallback(
		async (
			computer: DiscoveredComputer,
			options?: { preAdoptedSession?: TunnelSession | null },
		) => {
			setBusy(true);
			let admission: StartupRouteAdmission | null = null;
			try {
				const route = routeForComputer(computer);
				if (!route) {
					connectionStore.getState().noteFailure({
						surface: "diagnostic",
						displayableMessage:
							"That computer's address is not one this build can reach.",
					});
					return;
				}
				admission = beginRoute(route);
				/* A refusal the live stream raises later (billing, console,
				 *  suspended, the Radient 401, `relay_stopped`) re-runs this pick:
				 *  a fresh mint and a new stream, the same Retry this function's
				 *  catch offers for a mint refusal (`routeRetryRef`, Q7/U1). */
				routeRetryRef.current = () => selectComputer(computer);
				connectionStore.getState().selectComputer(computer);
				await nativeCredentialRetirement.settled();
				if (!admission.isCurrent()) return;
				/* A cold start on the reader's own address dials that address and never
				 *  loads the Radient grant (the cold start's order, below), so a pick made
				 *  from the computer switcher afterwards minted with no token and ended on
				 *  "needs attention in Radient… sign in with Radient again" (PR #122 UX
				 *  round 1, U3). The stored grant is loaded here, through the same restore
				 *  the cold start uses, so an expired one is refreshed and a refused one is
				 *  discarded by the same rules. */
				if (tokensRef.current === null) {
					const loaded = await loadStoredRadient(admission);
					if (!admission.isCurrent()) return;
					if (loaded.refusal || loaded.tokens === null) {
						connectionStore.getState().noteFailure(
							loaded.refusal ?? {
								surface: "sign-in",
								displayableMessage: RADIENT_PICK_SIGNED_OUT,
							},
						);
						return;
					}
				}
				const adopted =
					options?.preAdoptedSession !== undefined
						? adoptableSession(options.preAdoptedSession, computer)
						: adoptableSession(await readStoredTunnelSession(), computer);
				if (!admission.isCurrent()) return;
				const manager = new TunnelSessionManager({
					oauthAccessToken: async () => {
						if (!admission?.isCurrent())
							throw new TunnelSessionError(
								"rejected",
								"Connection route ended",
							);
						try {
							const tokens = await usableOauth();
							if (!admission.isCurrent())
								throw new TunnelSessionError(
									"rejected",
									"Connection route ended",
								);
							return tokens?.access ?? null;
						} catch (error) {
							if (
								!admission.isCurrent() ||
								error instanceof SignInSupersededError
							)
								throw new TunnelSessionError(
									"rejected",
									"Connection route ended",
								);
							// A network failure and a refused grant are different facts: the
							// first keeps the credential, the second is what sends the reader
							// to sign-in. Anything else is reported as a transport fault, not
							// silently labelled a rejected grant (review round 1, R1-n1).
							const mfa = mfaRequirementFromError(error);
							throw new TunnelSessionError(
								error instanceof RadientAuthError &&
									error.failure === "invalid_grant"
									? "oauth"
									: "network",
								"Radient credentials could not be renewed",
								error instanceof RadientAuthError ? error.status : undefined,
								undefined,
								mfa ?? undefined,
							);
						}
					},
					initial: adopted,
					/* Every mutation of the session is written through, so a crash mid-flow
					 *  cannot leave the store behind the manager. */
					// The existing writer tolerates locked-keychain failures. The
					// manager keeps the refreshed session in memory for this warm wake.
					persist: (session) => writeStoredTunnelSession(session),
					/* The day-25 re-mint met a confirmation while the handle still
					 *  works: ask in place without a refusal, keep the live route, and
					 *  on success re-mint in place rather than re-running the route.
					 *  An open or dismissed prompt for this host is left as it is, so
					 *  per-request renewals cannot reopen a sheet the reader closed. */
					onStepUpRequired: (error) => {
						if (!admission?.isCurrent()) return;
						if (stepUpRef.current?.hostname === computer.hostname) return;
						setStepUp({
							hostname: computer.hostname,
							challenge: error.stepUp ?? { maxAgeSeconds: null, methods: [] },
							retry: async () => {
								if (!admission?.isCurrent()) return;
								await manager.remint().catch(() => {
									/* A failure here is the next request's to raise, through
									 *  the ordinary renewal path and its refusal surfaces. */
								});
							},
						});
					},
				});
				managerRef.current = manager;
				if (adopted) {
					/* Not a mint: a fresh GRANT for a session that already exists. The manager
					 *  re-mints or refreshes as the handle's age requires. */
					await manager.usableSession();
				} else {
					await manager.mint({
						tunnelId: computer.tunnelId,
						hostname: computer.hostname,
					});
				}
				if (!admission.isCurrent()) return;
				const client = createRelayClient({
					route,
					currentTunnelSession: () => manager.current,
					tunnelSession: async (signal) => {
						if (!admission?.isCurrent())
							throw new RelayError("rejected", "Connection route ended");
						try {
							// The request's own signal travels with the renewal: the request
							// deadline (armed before auth) and a route switch both cancel a
							// mint/refresh nobody is waiting for any more.
							const session = await manager.usableSession(signal);
							if (!admission.isCurrent())
								throw new RelayError("rejected", "Connection route ended");
							return session;
						} catch (error) {
							if (error instanceof TunnelSessionError)
								throw tunnelSessionRelayError(error);
							throw error;
						}
					},
					refreshTunnelSession: async (signal) => {
						if (!admission?.isCurrent())
							throw new RelayError("rejected", "Connection route ended");
						try {
							await manager.refresh(signal);
						} catch (error) {
							if (error instanceof TunnelSessionError)
								throw tunnelSessionRelayError(error);
							throw error;
						}
					},
					assertCurrent: () => {
						if (!admission?.isCurrent())
							throw new RelayError("rejected", "Connection route ended");
					},
					onResponse: (facts) => {
						/* The edge's own 401 (with `X-Radient-Login`) is the re-auth
						 * signal; the connection layer types it as `sign-in`, and this
						 * only records it so the surface is decided once. */
						if (admission?.isCurrent() && facts.status === 401) {
							/* Only the EDGE's 401 carries `X-Radient-Login`, and only it means
							 *  this phone's Radient grant is gone. A 401 without it is the relay
							 *  behind the tunnel refusing the request: signing in again on the
							 *  phone cannot fix that, and revoking the grant would throw away a
							 *  working sign-in, so it is the relay/password surface instead
							 *  (`radientUnauthorizedSurface`). */
							const surface = radientUnauthorizedSurface(facts);
							if (surface === "sign-in") void revokeAuthorization();
							/* Diagnostics' cause from the first moment the surface shows,
							 *  not only once the thrown error reaches `noteError` (PR #261
							 *  U3): the same kinds `relayErrorFromResponse` gives a 401. */
							recordDiagnostic(
								new RelayError(
									surface === "sign-in"
										? "radiant-login-required"
										: "relay-unauthorized",
									"unauthorized",
									{ status: 401, surface },
								),
							);
							setBusy(false);
							connectionStore.getState().noteFailure({
								surface,
								displayableMessage: "",
							});
						}
					},
				});
				await goLive(client, admission);
			} catch (error) {
				if (admission && !admission.isCurrent()) return;
				if (
					error instanceof RelayError ||
					error instanceof TunnelSessionError
				) {
					noteError(
						error instanceof RelayError
							? error
							: /* Typed, network failures included (PR #261 Q6): wrapping
								 * a mint `network` failure in a plain RelayError left
								 * `refusal.ts`'s `failure === "network"` branch dead, so a
								 * pick made offline read "{computer} is not ready yet" —
								 * blaming the computer — instead of "Radient isn't
								 * responding". The typed error keeps the `retry` surface
								 * whose button re-runs this pick (U5/D11). */
								tunnelSessionRelayError(error),
						() => selectComputer(computer),
					);
					return;
				}
				throw error;
			} finally {
				if (mountedRef.current && (!admission || admission.isCurrent()))
					setBusy(false);
			}
		},
		[
			beginRoute,
			goLive,
			loadStoredRadient,
			noteError,
			recordDiagnostic,
			revokeAuthorization,
			setStepUp,
			usableOauth,
		],
	);

	const refreshList = useCallback(async () => {
		const client = clientRef.current;
		if (!client) return;
		const tokens = listRefreshTokensRef.current;
		const token = Symbol("list-refresh");
		tokens.add(token);
		if (mountedRef.current) setRefreshingList(true);
		const listGeneration = listStore.getState().connectionGeneration;
		// A refresh can outlive a computer/account switch. Fence errors and busy
		// ownership as well as list bytes: an old 401 must not refuse the NEW route.
		const admission = liveAdmissionRef.current;
		const ownsRefresh = () =>
			mountedRef.current &&
			clientRef.current === client &&
			admission?.isCurrent() &&
			listStore.getState().connectionGeneration === listGeneration;
		setBusy(true);
		try {
			const frame = await client.sessions({ includePeers: true });
			if (!ownsRefresh()) return;
			listStore.getState().applyFrame(
				{
					sessions: frame.sessions,
					degraded: frame.degraded,
					capabilities: frame.capabilities,
					notifications: frame.notifications,
					unread: frame.unread,
				},
				undefined,
				listGeneration,
			);
		} catch (error) {
			if (!ownsRefresh()) return;
			if (error instanceof RelayError) {
				/* Keep the ROUTE retry when the route has one (PR #261 U3-1). A
				 *  refresh fails for the same cause the live list stream refuses on
				 *  (the Radient 401, billing, console, `relay_stopped`), and its 401
				 *  can land AFTER the stream's `onError` set `routeRetryRef` as the
				 *  surface's retry. Passing `refreshList` here replaced that closure:
				 *  the stream had stopped and nothing re-set it, so every later Retry
				 *  was one `GET /api/sessions` that never reopened the stream nor
				 *  cleared the refusal, even once the cause was fixed. That is the
				 *  early-tap order on a slow network: the 401 hook raises the surface
				 *  with no retry set, Retry falls back to this refresh, and the
				 *  stream's refusal lands while it is in flight.
				 *
				 *  Fixed here rather than in the 401 hook because this catch is the
				 *  site that overwrites: setting the retry from the hook would still
				 *  lose it to any refresh failing later (Retry's own fallback, a
				 *  pull-to-refresh while refused). Re-running the route is also what
				 *  the stream's refusal and the pick's own catch already offer, so
				 *  every Retry on a route converges on the one action that reopens
				 *  the stream and clears the surface on success. It is still one
				 *  attempt per tap, so no loop. With no route (nothing to re-run),
				 *  the refresh remains the retry. */
				noteError(error, routeRetryRef.current ?? refreshList);
				return;
			}
			throw error;
		} finally {
			// Unconditional (not fenced by `ownsRefresh`): ownership is about list
			// bytes and error surfaces, whereas a settled call must always release
			// its own spinner token. If the route reset cleared the Set meanwhile,
			// `delete` is a no-op and `size > 0` only reflects newer refreshes.
			tokens.delete(token);
			if (mountedRef.current) setRefreshingList(tokens.size > 0);
			if (ownsRefresh()) setBusy(false);
		}
	}, [noteError]);

	/** One owner for both explicit logout callers. A null selected route says
	 * nothing about whether a prior remote cleanup succeeded. Retain this
	 * operation until confirmation or replacement by a genuinely new route. */
	const confirmRevocation = useCallback(
		(
			activeRoute: RouteProfile | null,
			revision: number,
			retired: Promise<void>,
		): Promise<boolean> => {
			const owner = Symbol("revocation");
			revocationOwnerRef.current = owner;
			let inFlight: Promise<boolean> | null = null;
			const isCurrent = () =>
				mountedRef.current &&
				revocationOwnerRef.current === owner &&
				connectionStore.getState().revision === revision;
			const attempt = (): Promise<boolean> => {
				if (!isCurrent()) return Promise.resolve(false);
				if (inFlight) return inFlight;
				setBusy(true);
				const loggedOut =
					activeRoute?.mode === "custom"
						? customRouteAuthentication.signOut(activeRoute)
						: Promise.resolve();
				const work = (async (): Promise<boolean> => {
					try {
						await Promise.all([retired, loggedOut]);
						if (!isCurrent()) return false;
						setStreamHealth("idle");
						setStreamHealthReason(null);
						setLastError(null);
						setDiagnosticError(null);
						setSignInState({ kind: "idle" });
						retryRef.current = null;
						if (pendingSignOutRef.current === attempt)
							pendingSignOutRef.current = null;
						setBusy(false);
						if (connectionStore.getState().surface !== null)
							connectionStore.getState().endRoute();
						return true;
					} catch (error) {
						if (!isCurrent()) return false;
						if (!(error instanceof RelayError)) throw error;
						noteError(error, async () => {
							await attempt();
						});
						return false;
					} finally {
						if (isCurrent()) setBusy(false);
					}
				})();
				inFlight = work;
				// Coalesce concurrent confirmations, but a later explicit action may
				// make one new attempt after a failure. No timer/automatic retry exists.
				void work.then(
					() => {
						inFlight = null;
					},
					() => {
						inFlight = null;
					},
				);
				return work;
			};
			pendingSignOutRef.current = attempt;
			return attempt();
		},
		[noteError],
	);

	const signOut = useCallback(async () => {
		/*
		 * SIGN-OUT ORDERING — the merge of two invariants that each held alone:
		 *
		 *  (A) startup lifecycle (main): the admission gate closes SYNCHRONOUSLY at
		 *      entry, and the tombstone, the private-family purge and the credential
		 *      wipe are ONE joined, retryable step on the lifecycle tail whose failure
		 *      is reported (`verifiedRetirement`) rather than passed off as success.
		 *  (B) Team Bridge (#105): push-device deregistration authenticates with the
		 *      Radient grant, so the in-memory grant and the stored OAuth must outlive
		 *      it; and every OAuth clear runs on the native credential queue, behind
		 *      any accessor `persist` already in platform storage.
		 *
		 * Neither side's order satisfies the other: (B) alone wiped credentials
		 * outside the lifecycle step (no tombstone join, no verified failure); (A)
		 * alone cleared the stored grant with no wait for deregistration. The order
		 * that satisfies both:
		 *
		 *  1. sync  — device retirement starts (it reads the in-memory grant through
		 *             `radientRetirementAccessToken`, which deliberately joins neither
		 *             queue, so nothing below can deadlock it), then `retire` closes
		 *             the lifecycle gate and enqueues its durable step. The native
		 *             route logout is also reserved synchronously below, so it sits
		 *             AHEAD of the credential slot on the native queue.
		 *  2. step  — tombstone write ∥ private-family purge ∥ native credential slot:
		 *             await device retirement (bounded at 35 s by its owner) → drop the
		 *             in-memory grant → clear the credential store.
		 *  3. join  — any failure keeps admission closed and sign-out reports false.
		 *
		 * Why a later sign-in cannot be wiped: `signInWithRadient` retires on the same
		 * lifecycle tail before it holds or persists a grant, so its tokens exist only
		 * after this step settles. The ownership guard below is defence for any other
		 * grant holder; an unmount (in-memory grant withdrawn, `tokensRef` null) must
		 * NOT cancel an already requested durable sign-out. Cost, accepted: with the
		 * push registry unreachable, the lifecycle tail (and so a sign-in right after
		 * sign-out) waits up to that 35 s bound — fail-closed rather than half-open.
		 */
		const ownsGrant = radientAccessRef.current?.capture();
		// Cloud dispatch closes before the asynchronous push retirement.
		radientAccessRef.current?.withdrawCloud();
		setCloudGrant(null);
		const deviceRetired = retireTeamBridgeDevice();
		const clearCredentials = async () => {
			await deviceRetired;
			if (!ownsGrant?.() && tokensRef.current !== null) return;
			holdRadientTokens(null);
			// Drain grant-bound writers before deleting the installation key. A
			// failed file purge must not prevent credential withdrawal.
			try {
				await clearCloudDelivery();
			} finally {
				await clearStoredCredentials();
			}
		};
		const privacy = verifiedRetirement(
			retireAuthorization(false, () =>
				nativeCredentialRetirement.retire(null, clearCredentials),
			),
		);
		if (pendingSignOutRef.current) {
			connectionStore.getState().setMfaRequirement(null);
			const owner = revocationOwnerRef.current;
			// The retained operation may originate from forgetting one custom route,
			// which deliberately preserves OAuth. Ordinary Sign out still wipes all
			// owned credentials, serialized before any newer native admission.
			const clear = nativeCredentialRetirement.settled();
			const [, confirmed] = await Promise.all([
				Promise.all([clear, privacy]),
				pendingSignOutRef.current(),
			]);
			// Remote success may precede the additional clear. Validate ownership
			// after BOTH complete; the store revision alone is not a stable token
			// because successful refusal cleanup legitimately bumps it itself.
			return (
				confirmed &&
				mountedRef.current &&
				owner !== null &&
				revocationOwnerRef.current === owner
			);
		}
		const activeRoute = connectionStore.getState().route;
		const manager = managerRef.current;
		cancelledRef.current = true;
		setColdStartSettled(true);
		setBusy(true);
		stopStream();
		stopConfig();
		unregisterWarmSync.current?.();
		unregisterWarmSync.current = null;
		clientRef.current = null;
		connectionStore.getState().endRoute();
		managerRef.current = null;
		retryRef.current = null;
		/* The landing latch goes with the session. It is a one-way latch otherwise:
		 *  written where a stored credential is accepted and never cleared, so the
		 *  NEXT arrival at `/` in this process (a back gesture, a `router.push`)
		 *  would still route a signed-out reader to `/tunnels` ("Set up a
		 *  computer") instead of the first-run surface (review round 4, M2). */
		if (mountedRef.current) setRestoredAccount(false);
		sessionStreamPool.clearAll();
		sessions.getState().reset();
		catalogueStore.getState().reset();
		listStore.getState().reset();
		resetListRefresh();
		configStore.getState().reset();
		/* A recorded `stepup_required` belongs to the signed-out sign-in; the
		 *  next one starts with a clean answer from the server. */
		setStepUp(null);
		clearStepUpRequired();
		const revision = connectionStore.getState().revision;
		// Enqueue both side effects before yielding. A new native selection waits
		// for the clear; a new same-origin login queues behind the final logout.
		const retired = nativeCredentialRetirement.retire(manager);
		return await confirmRevocation(
			activeRoute,
			revision,
			Promise.all([retired, privacy]).then(() => undefined),
		);
	}, [
		confirmRevocation,
		stopStream,
		stopConfig,
		resetListRefresh,
		retireAuthorization,
		setStepUp,
		holdRadientTokens,
	]);

	const submitStepUp = useCallback(
		async (secret: TunnelStepUpSecret): Promise<void> => {
			const prompt = stepUpRef.current;
			if (!prompt) return;
			let access: string | null;
			try {
				access = (await usableOauth())?.access ?? null;
			} catch (error) {
				if (
					error instanceof RadientAuthError &&
					error.failure === "invalid_grant"
				)
					access = null;
				else
					throw new TunnelStepUpError(
						"network",
						"Radient credentials could not be renewed",
					);
			}
			if (stepUpRef.current !== prompt) return;
			try {
				if (access === null)
					throw new TunnelStepUpError("reauth", "no Radient sign-in");
				await submitTunnelStepUp({
					hostname: prompt.hostname,
					oauthAccessToken: access,
					secret,
				});
			} catch (error) {
				if (
					error instanceof TunnelStepUpError &&
					error.failure === "reauth" &&
					stepUpRef.current === prompt
				) {
					/* No `sid` on this sign-in (or no sign-in): only a full Radient
					 *  sign-in can be confirmed, so this is the ordinary sign-in
					 *  refusal, with the route's own retry kept. */
					noteError(
						tunnelSessionRelayError(
							new TunnelSessionError(
								"oauth",
								"sign in with Radient again",
								error.status,
							),
						),
						prompt.retry ?? undefined,
					);
					return;
				}
				throw error;
			}
			/* Confirmed: the stamp is on the SIGN-IN, so it answers whichever
			 *  prompt is current now — a refusal raised while this request was
			 *  in flight (a redial, a route switch) must close and retry too,
			 *  not stay open over a confirmed sign-in. */
			const current = stepUpRef.current;
			if (!current) return;
			setStepUp(null);
			/* The ONE retry the contract allows: the route re-mints with the
			 *  freshly stamped sign-in. If it is refused again, that refusal is
			 *  raised like any other and nothing loops. */
			await current.retry?.();
		},
		[noteError, setStepUp, usableOauth],
	);

	const dismissStepUp = useCallback(() => {
		setStepUpState((current) =>
			current ? { ...current, open: false } : current,
		);
	}, []);

	const retry = useCallback(async () => {
		// A response hook can raise a refusal without a stream error ever
		// installing retryRef (for example while SSE remains healthy). A list
		// read cannot clear that refusal or renew the route's credentials; use
		// the existing admission action, fenced by beginRoute, once per tap.
		const pending =
			retryRef.current ??
			(connectionStore.getState().surface === "password"
				? routeRetryRef.current
				: null);
		if (pending) {
			await pending();
			return;
		}
		await refreshList();
	}, [refreshList]);

	const saveCustomRoute = useCallback(async (input: ConnectCustomInput) => {
		const validated = validateCustomBaseUrl(input.url, {
			allowInsecure: input.allowInsecure,
		});
		if (!validated.ok) return null;
		const tunnel: SavedTunnel = {
			baseUrl: validated.route.baseUrl,
			/* An empty field means "not remembered", which is a state the record
			 *  already has a shape for (`password: string | null`). */
			password: input.password.length > 0 ? input.password : null,
			allowInsecure: input.allowInsecure,
		};
		const written = await writeSavedTunnel(tunnel);
		setSavedTunnel(tunnel);
		return {
			persistent: written.persistent,
			storageRefusal: written.storageRefusal ?? null,
		};
	}, []);

	const removeCustomRoute = useCallback(async () => {
		const active = connectionStore.getState().route;
		/* Removing the tunnel also ENDS it, when it is the live one.
		 *
		 * Clearing storage alone left Settings saying "Connected directly to
		 * <the address you just removed>" until the reader navigated away — the screen
		 * reads the live route, and the live route was still in the store (QA round 1).
		 * Admission is withdrawn first, just as in `signOut`; revocation uses the
		 * captured route so a slow response cannot leave requests enabled. */
		if (active?.mode === "custom") {
			const privacy = verifiedRetirement(retireAuthorization());
			unregisterWarmSync.current?.();
			unregisterWarmSync.current = null;
			clientRef.current?.clearCache();
			clientRef.current = null;
			connectionStore.getState().endRoute();
			stopStream();
			stopConfig();
			retryRef.current = null;
			sessionStreamPool.clearAll();
			sessions.getState().reset();
			catalogueStore.getState().reset();
			listStore.getState().reset();
			resetListRefresh();
			configStore.getState().reset();
			await confirmRevocation(
				active,
				connectionStore.getState().revision,
				Promise.all([nativeCredentialRetirement.settled(), privacy]).then(
					() => undefined,
				),
			);
		}
		await removeSavedTunnel();
		setSavedTunnel(null);
	}, [
		confirmRevocation,
		resetListRefresh,
		stopStream,
		stopConfig,
		retireAuthorization,
	]);

	const tunnelStoragePersistent = useCallback(
		async () => Platform.OS !== "web",
		[],
	);

	/**
	 * Resumes a stored Radient sign-in on a cold start — `docs/ux/flows.md` § 0's
	 * "Launch →|credential cached| Computers".
	 *
	 * The credential is VERIFIED, never trusted: a grant past its `expires_at` is
	 * refreshed with the rolling refresh token first, and one the server refuses is
	 * deleted rather than retried, so the next launch is a first run instead of a loop.
	 * Every dead end lands on the sign-in surface with the store's `sign-in` surface
	 * set, so a reader whose session lapsed is TOLD that — never quietly shown a
	 * first-run screen as though they had never signed in.
	 */
	const restoreRadient = useCallback(
		async (preloaded?: {
			creds: ColdStartCredentials;
			ownTunnelPending: boolean;
			awaitPickerSweep?: () => Promise<void>;
		}): Promise<{
			/** The keystore could not be read (a locked phone): the cold start must
			 *  retry on the next `active`, whatever state the launch reported. */
			deferred: boolean;
		}> => {
			let ownsGrant = radientAccessRef.current?.capture();
			const revision = connectionStore.getState().revision;
			const authorizationRevision = startupAuthorizationLifecycle.getRevision();
			let expectedRevision = revision;
			let expectedAuthRevision = authorizationRevision;
			const isCurrent = () =>
				mountedRef.current &&
				!cancelledRef.current &&
				connectionStore.getState().revision === expectedRevision &&
				startupAuthorizationLifecycle.isCurrent(expectedAuthRevision);
			/* The decision is `planRestore` and the carrying-out is `carryOutRestore`,
			 *  both data/injectable and therefore testable; this wires them to the
			 *  live storage, the live refresh and the list's own discovery. See that
			 *  module for why the two failure arms must not be collapsed — the bare
			 *  `catch` that used to live here deleted a valid credential on an offline
			 *  cold start (review round 4, M1). */
			const outcome = await carryOutRestore({
				readOauth: preloaded
					? async () => {
							if (preloaded.creds.oauthUnavailable) {
								throw new SecureStoreUnavailableError(
									"Keychain unavailable on cold start",
									"lop.mobile.oauth",
								);
							}
							return preloaded.creds.tombstone ? null : preloaded.creds.oauth;
						}
					: readStoredOauth,
				writeOauth: async (tokens) => {
					if (isCurrent() && ownsGrant?.())
						await startupAuthorizationLifecycle.runIfCurrent(
							authorizationRevision,
							async () => {
								await radientAccessRef.current?.persist(tokens, ownsGrant);
							},
						);
				},
				clearOauth: async () => {
					if (isCurrent() && ownsGrant?.()) {
						const revoked = revokeRadientGrant();
						ownsGrant = radientAccessRef.current?.capture();
						await revoked;
					}
				},
				refresh: (tokens) => refreshAccountTokens(tokens),
				discover: async (tokens) => {
					if (!isCurrent() || !ownsGrant?.()) return;
					// Upgrade an old installation without adopting any relay envelopes.
					if (!tokens.cloud_generation && accountIdFromToken(tokens.access)) {
						tokens.cloud_generation = await randomState({}, 16);
						if (!isCurrent() || !ownsGrant?.()) return;
						await startupAuthorizationLifecycle.runIfCurrent(
							authorizationRevision,
							async () => {
								await radientAccessRef.current?.persist(tokens, ownsGrant);
							},
						);
						if (!isCurrent() || !ownsGrant?.()) return;
					}
					holdRadientTokens(tokens);
					ownsGrant = radientAccessRef.current?.capture();
					if (mountedRef.current) setRestoredAccount(true);
					const optimistic =
						preloaded &&
						!preloaded.ownTunnelPending &&
						!preloaded.creds.tombstone &&
						connectionStore.getState().route === null &&
						connectionStore.getState().surface === null
							? optimisticColdStartComputer({
									oauth: tokens,
									saved: preloaded.creds.savedComputers,
									tunnelSession: preloaded.creds.tunnelSession,
								})
							: null;
					if (optimistic !== null) {
						if (preloaded?.awaitPickerSweep) {
							await preloaded.awaitPickerSweep();
						}
						if (!isCurrent() || !ownsGrant?.()) return;
						// Launch optimistic computer restore ONE synchronous tick BEFORE
						// `refreshComputers()` so `beginRoute()` bumps `connectionStore.revision`
						// and `startupAuthorizationLifecycle` first; pin BOTH revisions so any
						// manual route switch or sign-out during discovery supersedes us cleanly.
						const optimisticTunnelId = optimistic.computer.tunnelId;
						const selectPromise = selectRef.current(optimistic.computer, {
							preAdoptedSession: optimistic.adopted,
						});
						const optimisticRevision = connectionStore.getState().revision;
						expectedRevision = optimisticRevision;
						expectedAuthRevision = startupAuthorizationLifecycle.getRevision();
						const discoveryPromise = refreshComputers();
						await Promise.all([selectPromise, discoveryPromise]);
						if (!mountedRef.current || cancelledRef.current) return;
						const currentState = connectionStore.getState();
						const stillOnOptimistic =
							currentState.revision === optimisticRevision &&
							currentState.route?.mode === "radient" &&
							currentState.tunnelId === optimisticTunnelId;
						// Case 1: discovery proved the OAuth grant is revoked (401).
						// Immediately tear down the optimistic route if it was not superseded.
						if (tokensRef.current === null) {
							if (stillOnOptimistic) {
								const priorMfa = connectionStore.getState().mfaRequirement;
								teardownOptimisticRoute({
									suspendAuth: false,
									revokeManager: true,
								});
								setRestoredAccount(false);
								connectionStore.getState().noteFailure({
									surface: "sign-in",
									displayableMessage: RADIENT_SESSION_EXPIRED_MESSAGE,
									mfaRequirement: priorMfa,
								});
							}
							return;
						}
						// Case 2: discovery succeeded under the SAME grant and optimistic
						// revision — verify the tunnel is still listed, auto-openable, and
						// still bound to the exact same hostname.
						if (
							ownsGrant?.() &&
							currentState.discoveryFailure === null &&
							stillOnOptimistic
						) {
							const discovered = currentState.computers.find(
								(c) => c.tunnelId === optimisticTunnelId,
							);
							const hostnameMatches =
								discovered !== undefined &&
								currentState.route?.mode === "radient" &&
								discovered.hostname === currentState.route.hostname;
							if (
								!discovered ||
								!autoOpenable(discovered) ||
								!hostnameMatches
							) {
								const freshComputers = currentState.computers;
								teardownOptimisticRoute({
									suspendAuth: true,
									revokeManager: false,
								});
								// Preserve freshly discovered computers for the picker screen.
								connectionStore.getState().setComputers(freshComputers);
							}
						}
						return;
					}
					/* Discovery is what turns a credential into a computers screen, and
					 *  its own `unauthorized` arm deletes a grant the server has refused
					 *  since. */
					await refreshComputers();
				},
				isCancelled: () => !isCurrent() || !ownsGrant?.(),
			});
			if (!isCurrent() || !ownsGrant?.()) return { deferred: false };
			if (outcome.deferred) return { deferred: true };
			/* One-way latch no more: any restore that does not end accepted clears it, so a
			 *  later arrival at `/` cannot inherit a stale "signed in" landing. */
			if (!outcome.restored && mountedRef.current) setRestoredAccount(false);
			if (outcome.refusal === null) return { deferred: false };
			/* Radient unreachable on a cold start is a typed failure (PR #261 U9): the
			 *  same "Radient isn't responding" copy the mint path shows for the same
			 *  cause, and a Last error instead of "None". Recorded with
			 *  `setLastError`, not `noteError`: there is no route or session yet, and
			 *  `noteError` would also replace the retry closure set below. */
			if (outcome.refusal.surface === "retry" && mountedRef.current) {
				const unreachable = radientUnreachableError(outcome.refusal.message);
				setLastError(unreachable);
				recordDiagnostic(unreachable);
			}
			connectionStore.getState().noteFailure({
				surface: outcome.refusal.surface,
				displayableMessage: outcome.refusal.message,
				mfaRequirement: outcome.refusal.mfa ?? null,
			});
			/* The retry a network failure offers re-runs the restore it interrupted —
			 *  `restoreRef` holds the latest revision of this function, because the
			 *  function is what offers the retry. */
			if (outcome.refusal.surface === "retry") {
				retryRef.current = async () => {
					await restoreRef.current();
				};
			}
			return { deferred: false };
		},
		[
			refreshComputers,
			revokeRadientGrant,
			holdRadientTokens,
			refreshAccountTokens,
			recordDiagnostic,
			teardownOptimisticRoute,
		],
	);

	/* The restore function is stable (its only dependency is `refreshComputers`), but
	 *  the retry it publishes must call the latest one, and the two would otherwise
	 *  have to reference each other. */
	useEffect(() => {
		restoreRef.current = restoreRadient;
	}, [restoreRadient]);

	useEffect(() => {
		selectRef.current = selectComputer;
	}, [selectComputer]);

	/** The relay-served web bundle may already hold a cookie. Verify it once as
	 * admission, not in each screen; this path never runs again after sign-out. */
	const restorePageRoute = useCallback(async () => {
		const origin =
			Platform.OS === "web" &&
			typeof globalThis.location?.origin === "string" &&
			(globalThis.location.protocol === "http:" ||
				globalThis.location.protocol === "https:")
				? globalThis.location.origin
				: null;
		if (
			!origin ||
			connectionStore.getState().route ||
			connectionStore.getState().surface
		)
			return;
		const validated = validateCustomBaseUrl(origin, { allowInsecure: true });
		if (!validated.ok) return;
		const route = validated.route;
		const admission = beginRoute(route);
		const client = createRelayClient({
			route,
			onResponse: (facts) => {
				if (admission.isCurrent() && facts.status === 401) {
					void revokeAuthorization();
					setBusy(false);
					connectionStore
						.getState()
						.noteFailure({ surface: "password", displayableMessage: "" });
				}
			},
		});
		try {
			await customRouteAuthentication.settled(route);
			if (!admission.isCurrent()) return;
			await client.sessions();
			await goLive(client, admission);
		} catch (error) {
			if (admission.isCurrent() && error instanceof RelayError)
				noteError(error);
		}
	}, [beginRoute, goLive, noteError, revokeAuthorization]);

	/* The cold start. On web an explicit `lo-relay` override wins; otherwise the saved
	 * CUSTOM tunnel is resumed, and failing that a stored RADIENT credential is
	 * restored.
	 *
	 * That order is deliberate. A custom route needs no control-plane round trip, so it
	 * is the cheaper resume, and a reader who saved one explicitly chose the technical
	 * path — re-typing an address and password every launch is the worse outcome. A
	 * tunnel saved WITHOUT a remembered password is loaded but not dialled: the screen
	 * asks for the password, which is the only honest thing it can do — and the Radient
	 * credential is still tried behind it, because a reader may hold both. */
	useEffect(() => {
		const override = webRelayOverride();
		if (override) {
			void connectCustom(override).finally(() => {
				if (!cancelledRef.current) setColdStartSettled(true);
			});
			return;
		}
		let cancelled = false;
		const revision = connectionStore.getState().revision;
		const interrupted = () =>
			cancelled || connectionStore.getState().revision !== revision;
		cancelledRef.current = false;
		/* WHY THE LAUNCH STATE IS READ HERE (review R1-M2). `UIBackgroundModes:
		 * remote-notification` lets iOS launch a terminated app in the BACKGROUND
		 * for the silent attention push, typically while the phone is locked. The
		 * stored grant is a `WHEN_UNLOCKED_THIS_DEVICE_ONLY` keychain item
		 * (`connection/storage.ts`), so a locked read throws, `readStoredOauth`
		 * reports `null`, and this cold start ends signed out. Nothing deletes the
		 * grant, but iOS RESUMES that same process when the user opens the app, so
		 * without a second attempt they would stay signed out until the app is
		 * killed. A launch that was not `active` and restored nothing therefore
		 * re-runs the Radient restore ONCE, on the first transition to `active`
		 * (when the device is necessarily unlocked).
		 *
		 * Since 2026-11-16 the owner chose AFTER_FIRST_UNLOCK for these items
		 * (`backgroundReadableAccessibility`), so a locked read now fails only
		 * before the first unlock after a reboot, or on the first background launch
		 * after updating from a build that wrote them WHEN_UNLOCKED (the TestFlight
		 * case the operator reported). Such a read no longer reports `null`: the
		 * restore comes back `deferred`, and a deferred restore arms this retry
		 * whatever `AppState` the launch reported, re-arming if the retry is
		 * deferred again. Only the Radient restore is retried; an own-tunnel
		 * password read the lock refused is not (the screen still asks for it, as
		 * on any launch without one). */
		const launchedInactive = AppState.currentState !== "active";
		let restoreDeferred = false;
		let resumeRetry: { remove: () => void } | null = null;
		const retryRestoreOnFirstActive = () => {
			/* `interrupted()`: the reader already acted during the cold start. */
			if ((!launchedInactive && !restoreDeferred) || interrupted()) return;
			/* Restored something (a Radient grant, or a dialled own tunnel): there
			 *  is nothing to retry. */
			if (
				tokensRef.current !== null ||
				connectionStore.getState().route !== null
			)
				return;
			const settledRevision = connectionStore.getState().revision;
			resumeRetry = AppState.addEventListener("change", (state) => {
				if (state !== "active") return;
				resumeRetry?.remove();
				resumeRetry = null;
				/* The reader acted in the meantime (signed in, picked a route, signed
				 *  out): their action wins over a replayed restore. */
				if (
					cancelled ||
					tokensRef.current !== null ||
					connectionStore.getState().revision !== settledRevision
				)
					return;
				void restoreRef.current().then((outcome) => {
					if (!outcome.deferred || cancelled) return;
					restoreDeferred = true;
					retryRestoreOnFirstActive();
				});
			});
		};
		void (async () => {
			try {
				let pickerSweep: Promise<void> | null = null;
				if (Platform.OS !== "web") {
					pickerPrivacy.withdraw();
					pickerSweep = clearNativePickerCache();
				}
				const awaitPickerSweep = async () => {
					if (pickerSweep !== null) {
						await pickerSweep;
						pickerSweep = null;
					}
				};
				// Single-authorization-check composite Keychain batch in production;
				// falls back cleanly when isolated unit tests mock only the legacy readers.
				const loadColdStart = async (): Promise<ColdStartCredentials> => {
					let batchReader:
						| typeof tunnelStorage.readColdStartCredentials
						| null = null;
					try {
						if (typeof tunnelStorage.readColdStartCredentials === "function") {
							batchReader = tunnelStorage.readColdStartCredentials;
						}
					} catch {
						// Partial Vitest mocks of `@/features/auth/tunnel-storage` may omit
						// `readColdStartCredentials` and throw a Proxy error on property access.
					}
					if (batchReader !== null) {
						return batchReader();
					}
					const savedTunnel = await readSavedTunnel();
					if (savedTunnel?.password != null) {
						return {
							tombstone: false,
							savedTunnel,
							oauth: null,
							tunnelSession: null,
							savedComputers: [],
							oauthUnavailable: false,
						};
					}
					const oauthResult = await readStoredOauth().then(
						(tokens) => ({ tokens, unavailable: false }),
						(error: unknown) => ({
							tokens: null,
							unavailable: error instanceof SecureStoreUnavailableError,
						}),
					);
					if (oauthResult.tokens === null) {
						return {
							tombstone: false,
							savedTunnel,
							oauth: null,
							tunnelSession: null,
							savedComputers: [],
							oauthUnavailable: oauthResult.unavailable,
						};
					}
					const [tunnelSession, savedComputers] = await Promise.all([
						readStoredTunnelSession(),
						readSavedComputers(),
					]);
					return {
						tombstone: false,
						savedTunnel,
						oauth: oauthResult.tokens,
						tunnelSession,
						savedComputers,
						oauthUnavailable: false,
					};
				};
				const creds = await loadColdStart();
				if (interrupted()) return;
				const stored = creds.savedTunnel;
				if (stored) {
					setSavedTunnel(stored);
					if (stored.password != null) {
						await awaitPickerSweep();
						if (interrupted()) return;
						await connectCustom(
							{
								url: stored.baseUrl,
								password: stored.password,
								allowInsecure: stored.allowInsecure,
							},
							true,
						);
						return;
					}
				}
				/* Nothing of the reader's own to dial: the RECOMMENDED path's turn. */
				if (!interrupted()) {
					restoreDeferred = (
						await restoreRadient({
							creds,
							ownTunnelPending: stored !== null,
							awaitPickerSweep,
						})
					).deferred;
				}
				await awaitPickerSweep();
				if (!interrupted()) await restorePageRoute();
				/* Last: open the computer the reader was on (or their only one) instead
				 *  of parking a restored account on the picker every launch. Awaited
				 *  inside the cold start so `coldStartSettled` stays false meanwhile and
				 *  Home keeps its restoring splash — no flash of the picker. Every guard
				 *  and branch is in `./cold-start-computer`. */
				if (!interrupted())
					await openUsualComputer({
						signedIn: () => tokensRef.current !== null,
						routed: () => connectionStore.getState().route !== null,
						refused: () => connectionStore.getState().surface !== null,
						/* A saved own-tunnel without its password is the screen asking for
						 *  it; dialling a Radient computer over that would take the
						 *  reader's chosen path away from them. */
						ownTunnelPending: () => stored !== null,
						computers: () => connectionStore.getState().computers,
						readSaved: async () => creds.savedComputers,
						select: (computer) =>
							selectRef.current(computer, {
								preAdoptedSession: creds.tunnelSession,
							}),
						isCancelled: interrupted,
					});
			} catch {
				/* The cold start is the APP's own setup, so a throw here is a bug in the app
				 *  and not a fact about the reader's tunnel — which is exactly what the
				 *  `diagnostic` surface is for, and it is recorded rather than swallowed: an
				 *  empty "no computer" screen would be a silent lie about a start that failed.
				 *
				 *  What the reader sees is the SURFACE's own copy, not the sentence below:
				 *  `connection-store.ts` deliberately nulls `displayableMessage` for this
				 *  surface (a client bug has no runtime detail to show and the answer is a
				 *  retry affordance), so the refusal renders "This request was built
				 *  incorrectly." over "Nothing on this screen can fix it; this is a bug in the
				 *  app." The string below is carried because the action requires one and it
				 *  documents intent; it is not what is painted.
				 *
				 *  This used to be the landing place for a rejected credential WRITE, which
				 *  arrived here as an unhandled rejection — the shape review round 6, M-C
				 *  named. That rejection is now caught where it happens, in `carryOutRestore`,
				 *  because it is survivable; this catches what is left, so no path out of the
				 *  cold start can escape unhandled whatever a future caller adds. */
				connectionStore.getState().noteFailure({
					surface: "diagnostic",
					displayableMessage: "The start-up check could not be completed.",
				});
			} finally {
				/* Settled either way: "nothing saved" is a decision, not a pending read. */
				if (!cancelled) {
					setColdStartSettled(true);
					retryRestoreOnFirstActive();
				}
			}
		})();
		return () => {
			cancelled = true;
			cancelledRef.current = true;
			resumeRetry?.remove();
			resumeRetry = null;
		};
	}, [connectCustom, restoreRadient, restorePageRoute]);

	const surface = useConnectionState((state) => state.surface);
	const detail = useConnectionState((state) => state.detail);
	const retryAfterMs = useConnectionState((state) => state.retryAfterMs);
	const storageRefusal = useConnectionState((state) => state.storageRefusal);
	const mfaRequirement = useConnectionState((state) => state.mfaRequirement);
	const computers = useConnectionState((state) => state.computers);
	const route = useConnectionState((state) => state.route);
	const tunnelId = useConnectionState((state) => state.tunnelId);
	/* The refusal memo below resolves catalogue copy (the "Your computer" subject,
	 *  and `refusalFromError`'s billing/remedy lines), so it needs the rule
	 *  `useLocaleFrame` documents: a subscription so a language frame re-renders
	 *  this provider, and the language in the memo's dependencies so the memo
	 *  re-runs. Without it a mid-failure language switch kept the old subject
	 *  inside a re-rendered headline (PR #260 design review D2). */
	const language = useLocaleFrame();

	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `t()` reads the locale live, so it must re-run the memo (see above)
	const refusal = useMemo<RefusalView | null>(() => {
		if (!surface || surface === "none") return null;
		/* What the refusal's sentence calls the thing that failed: `failureSubject`
		 *  (refusal.ts) carries the rules, shared with the transient notice below. */
		/* The computer is the CHOSEN one, matched by tunnel id — never `computers[0]`.
		 *  The list now outlives a route start, so the first row is just whichever
		 *  computer Radient listed first: a refusal for the second computer named the
		 *  first (PR #121 review round 1, R1-m2). */
		const chosen = computers.find((computer) => computer.tunnelId === tunnelId);
		const webName =
			route?.mode === "custom" ? webRelayNameOverride() : undefined;
		/* No route at all means the refusal came from the ACCOUNT side — a cold-start
		 *  restore that could not reach Radient, or a grant Radient refused — since a
		 *  custom route always exists before it can fail. "That address" named an
		 *  address the reader never typed (design round 1, D3). */
		const subject = failureSubject({
			computer: chosen ?? (webName ? { name: webName } : undefined),
			route,
			noRoute: "Radient",
		});
		return refusalFromError({
			error: lastError,
			surface,
			detail,
			retryAfterMs,
			subject,
			storageRefusal,
			/* The row's live billing/status split a tunnel 403 into a cause the
			 *  reader can fix (`tunnelRefusalCopy`); a custom route has no row. */
			computer: chosen ?? null,
			radientRoute: route?.mode === "radient",
			mfaRequirement,
		});
	}, [
		computers,
		detail,
		lastError,
		mfaRequirement,
		retryAfterMs,
		route,
		storageRefusal,
		surface,
		tunnelId,
		// Read by no line above: it is the re-run trigger for the `t()` calls.
		language,
	]);

	/* The transient notice (Q3): only while no refusal shows — a refusal is the
	 *  louder, terminal fact — and only for a cause the computer named. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: `language` is a TRIGGER: `t()` reads the locale live (the subject's catalogue fallback and `transientCopy`'s sentences), so it must re-run the memo
	const transient = useMemo<RefusalCopy | null>(() => {
		if (surface && surface !== "none") return null;
		if (!diagnosticError?.error) return null;
		const chosen = computers.find((computer) => computer.tunnelId === tunnelId);
		const webName =
			route?.mode === "custom" ? webRelayNameOverride() : undefined;
		/* The catalogue's fallback name, not an English literal: the notice's
		 *  sentence is translated, and the old literal read "Your computer पर …" in
		 *  every locale (M3 S3; PR #265 auditors ur-GAP-C2, ru X1, hi X1, es).
		 *  `failureSubject`'s no-route subject deliberately differs from the refusal
		 *  memo's: a refusal with no route came from the ACCOUNT side, so "Radient"
		 *  is what failed; a transient notice only exists because the computer
		 *  itself named a cause (reconnecting, busy), so with no route it still
		 *  names the reader's computer — translated — never the account. */
		const subject = failureSubject({
			computer: chosen ?? (webName ? { name: webName } : undefined),
			route,
			noRoute: t("mobile.computers.your_computer"),
		});
		return transientCopy(diagnosticError.error, subject);
	}, [
		computers,
		diagnosticError,
		route,
		surface,
		tunnelId,
		// Read by no line above: it is the re-run trigger for the `t()` calls.
		language,
	]);
	const retryTransient = useCallback(() => streamKickRef.current?.(), []);

	const connectCustomQuiet = useCallback(
		async (input: ConnectCustomInput): Promise<void> => {
			await connectCustom(input);
		},
		[connectCustom],
	);
	const connectCustomOutcome = useCallback(
		(input: ConnectCustomInput) => connectCustom(input),
		[connectCustom],
	);

	// Stabilize `relay` across unrelated ConnectionProvider state updates (busy,
	// discovering, savedTunnel, computers, etc.), changing identity ONLY when
	// route usability or route revision changes (`null -> rev` on goLive,
	// `rev -> null -> rev+1` on computer/route switch).
	const routeReady = useStore(connectionStore, (state) =>
		isUsable(state) ? state.revision : null,
	);
	const relay = useCallback(() => {
		void routeReady;
		return isUsable(connectionStore.getState()) ? clientRef.current : null;
	}, [routeReady]);

	const setMfaRequirement = useCallback((mfa: RadientMfaRequirement | null) => {
		connectionStore.getState().setMfaRequirement(mfa);
	}, []);

	const value = useMemo<Connection>(
		() => ({
			connectCustom: connectCustomQuiet,
			connectCustomOutcome,
			signInWithRadient,
			refreshComputers,
			billing: computers[0]?.billing ?? null,
			discovering,
			savedTunnel,
			restoredAccount,
			selectComputer,
			refreshList,
			refreshingList,
			signOut,
			saveCustomRoute,
			removeCustomRoute,
			tunnelStoragePersistent,
			retry,
			relay,
			radientAccessToken,
			radientRetirementAccessToken,
			radientSignedIn,
			radientAccountId,
			cloudGrant,
			busy,
			coldStartSettled,
			streamHealth,
			resumeClock: resumeClockRef.current,
			streamHealthReason,
			signInState,
			signInDiagnostics,
			lastError,
			diagnosticError,
			transient,
			retryTransient,
			refusal,
			mfaRequirement,
			setMfaRequirement,
			stepUp,
			submitStepUp,
			dismissStepUp,
		}),
		[
			connectCustomQuiet,
			connectCustomOutcome,
			signInWithRadient,
			refreshComputers,
			computers,
			discovering,
			savedTunnel,
			restoredAccount,
			selectComputer,
			refreshList,
			refreshingList,
			signOut,
			saveCustomRoute,
			removeCustomRoute,
			tunnelStoragePersistent,
			retry,
			relay,
			radientAccessToken,
			radientRetirementAccessToken,
			radientSignedIn,
			radientAccountId,
			cloudGrant,
			busy,
			coldStartSettled,
			streamHealth,
			streamHealthReason,
			signInState,
			signInDiagnostics,
			lastError,
			diagnosticError,
			transient,
			retryTransient,
			refusal,
			mfaRequirement,
			setMfaRequirement,
			stepUp,
			submitStepUp,
			dismissStepUp,
		],
	);

	return (
		<ConnectionContext.Provider value={value}>
			{children}
		</ConnectionContext.Provider>
	);
};

export function useConnection(): Connection {
	const value = useContext(ConnectionContext);
	if (!value) {
		throw new Error(
			"useConnection needs the ConnectionProvider: it owns the live route, and a screen that built its own would be a second connection",
		);
	}
	return value;
}
