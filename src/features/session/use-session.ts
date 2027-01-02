import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { AppState } from "react-native";
import { useStore } from "zustand";
import {
	createCloudClient,
	RADIENT_CLOUD_ORIGIN,
} from "@/connection/cloud-client";
import { createCloudEndpoints } from "@/connection/cloud-endpoints";
import type {
	BridgeCardBody,
	HistoryResponse,
	ModelEntry,
	SlashCommand,
	SubagentDetail,
	TranscriptEntry,
	TranscriptEntryDetails,
} from "@/contracts";
import {
	configStore,
	connectionStore,
	currentWarmScope,
	listStore,
	useConnection,
	useConnectionState,
} from "@/features/auth/connection-provider";
import { CloudRequests } from "@/features/cloud-session/cloud-requests";
import { bareCloudSessionId } from "@/features/cloud-session/cloud-row-model";
import type { VisitMode } from "@/features/session/composer";
import {
	type ConnectionView,
	connectionView,
	isRouteRefused,
	KEEPALIVE_GRACE_S,
	RECONNECT_DEADLINE_MS,
	reconnectDelay,
	relaySentence,
} from "@/features/session/connection-view";
import {
	type HealthLink,
	headerHealth,
	healthLink,
} from "@/features/session/health";
import { markSessionOpenReceiptParsed } from "@/features/session/open-receipt";
import { turnRunning } from "@/features/session/projection";
import {
	relaySource,
	type SessionRelaySource,
} from "@/features/session/relay-source";
import {
	createResumeClock,
	heldTimer,
	OUTAGE_GRACE_MS,
	reconnectTimer,
} from "@/features/session/resume-hold";
import {
	deviceOnline,
	INITIAL_STREAM_FACTS,
	loadAttachments,
	loadVideoSource,
	type StreamFacts,
	sessions,
} from "@/features/session/runtime";
import {
	type SupplementBeat,
	supplementsFromWire,
} from "@/features/session/supplements";
import { publishSseLocationPrompt } from "@/location/location-store";
import type { ImageBytes, RelayError } from "@/relay";
import { createRefusalGrace, isSilentGatewayWait } from "@/relay/refusal-grace";
import { readEntry } from "@/state";
import {
	attachCatalogueConfigInvalidation,
	catalogueScopeKey,
	catalogueStore,
	readCatalogue,
} from "@/state/catalogue-store";
import { isUsable } from "@/state/connection-store";
import type { WarmScope } from "@/state/warm-cache";
import { warmSync } from "@/state/warm-sync";
import { type HistoryGapNotice, HistoryWindow } from "./history-window";
import { createResumeGate } from "./resume-gate";
import {
	catalogueRereadOnConfig,
	holdResumeRead,
	resumeHistoryRead,
	STREAM_WAKE_SILENCE_MS,
} from "./resume-plan";
import {
	type ProjectionOwner,
	sameProjectionOwner,
	sessionContent,
} from "./session-content";
import {
	lazyToolDetailsDeclared,
	projectionDeltaDeclared,
	steerJournalOrderDeclared,
} from "./steer-journal-order";
import {
	type LingerableStream,
	type SessionStreamSink,
	sessionStreamPool,
	setStreamPoolOccupancyHook,
} from "./stream-linger";
import { olderFillReady } from "./underflow-fill";
import { warmCache } from "./warm-store";

// Close any lingering background SSE streams immediately when the app leaves
// the foreground, even if no session screen is currently mounted (e.g. the user
// backed out to the chat list and locked their phone within the 10 s window).
let poolBackgroundSub: { remove: () => void } | null = null;
setStreamPoolOccupancyHook((nonEmpty) => {
	if (nonEmpty) {
		if (poolBackgroundSub !== null) return;
		poolBackgroundSub = AppState.addEventListener("change", (state) => {
			if (state === "background") {
				sessionStreamPool.clearAll();
			}
		});
		return;
	}
	poolBackgroundSub?.remove();
	poolBackgroundSub = null;
});

const NOOP_STREAM_SINK: SessionStreamSink = {
	onFrame: () => {},
	onState: () => {},
	onError: () => {},
};

interface HistoryWindowDelegate {
	fetchPage: (
		before?: string,
		signal?: AbortSignal,
	) => Promise<HistoryResponse>;
	changed: () => void;
}

interface RetainedHistoryEntry {
	owner: ProjectionOwner;
	window: HistoryWindow;
	delegate: HistoryWindowDelegate;
	poolEpoch: number;
}

const RETAINED_HISTORY_MAX = 12;
const retainedHistoryWindows = new Map<string, RetainedHistoryEntry>();
const historyDelegates = new WeakMap<HistoryWindow, HistoryWindowDelegate>();
const REJECT_DETACHED_HISTORY = (): Promise<HistoryResponse> =>
	Promise.reject(new Error("History is unavailable."));
const NOOP_HISTORY_CHANGED = () => {};

function retainedHistoryKey(owner: ProjectionOwner): string {
	return `${owner.revision}\0${owner.tunnelId ?? ""}\0${owner.sessionId}`;
}

function createHistoryDelegate(
	fetchPage: HistoryWindowDelegate["fetchPage"],
	changed: () => void,
): HistoryWindowDelegate {
	return { fetchPage, changed };
}

function registerHistoryDelegate(
	window: HistoryWindow,
	delegate: HistoryWindowDelegate,
): void {
	historyDelegates.set(window, delegate);
}

// Retain owner-matched `HistoryWindow` state across unmount/remount while its
// live projection remains valid in RAM so skipping unconditional `/history` on
// warm revisit never resets `read` back to `"unknown"` (which disables
// `flagDisjoint` gap detection and strands `olderState` / pinned openers).
function peekRetainedHistory(
	owner: ProjectionOwner,
): RetainedHistoryEntry | null {
	const key = retainedHistoryKey(owner);
	const retained = retainedHistoryWindows.get(key);
	if (!retained) return null;
	const held = sessions.getState().entries[owner.sessionId];
	if (
		retained.poolEpoch !== sessionStreamPool.epoch ||
		!sameProjectionOwner(retained.owner, owner) ||
		!held?.projection ||
		held.hydrated === true ||
		!sameProjectionOwner(held.owner ?? null, owner)
	) {
		retainedHistoryWindows.delete(key);
		return null;
	}
	return retained;
}

function parkRetainedHistory(key: string, entry: RetainedHistoryEntry): void {
	retainedHistoryWindows.delete(key);
	retainedHistoryWindows.set(key, entry);
	while (retainedHistoryWindows.size > RETAINED_HISTORY_MAX) {
		const oldest = retainedHistoryWindows.keys().next().value;
		if (oldest === undefined) break;
		retainedHistoryWindows.delete(oldest);
	}
}

function clearRetainedHistoryExceptRoute(
	revision: number,
	tunnelId: string | null,
): void {
	for (const [key, retained] of retainedHistoryWindows) {
		if (
			retained.owner.revision !== revision ||
			retained.owner.tunnelId !== tunnelId
		) {
			retainedHistoryWindows.delete(key);
		}
	}
}

sessions.subscribe((state) => {
	if (retainedHistoryWindows.size === 0) return;
	for (const [key, retained] of retainedHistoryWindows) {
		const held = state.entries[retained.owner.sessionId];
		if (
			!held?.projection ||
			held.hydrated === true ||
			!sameProjectionOwner(held.owner ?? null, retained.owner)
		) {
			retainedHistoryWindows.delete(key);
		}
	}
});

// Read the module `connectionStore` snapshot defensively: Vitest suites that
// replace `@/features/auth/connection-provider` with a minimal partial mock
// throw on accessing an omitted named export.
function readLiveConnectionState(): ReturnType<
	typeof connectionStore.getState
> | null {
	try {
		return typeof connectionStore?.getState === "function"
			? connectionStore.getState()
			: null;
	} catch {
		return null;
	}
}

// Check whether the real module `connectionStore` owns this screen's route so
// unit tests that mock `useConnectionState` without syncing `connectionStore`
// still exercise render-time refs and `sessionStreamPool.epoch` fencing.
function isBoundToLiveConnectionStore(owner: ProjectionOwner): boolean {
	const live = readLiveConnectionState();
	if (live === null) return false;
	return (
		live.revision === owner.revision &&
		live.tunnelId === owner.tunnelId &&
		isUsable(live)
	);
}

function isOwnerRouteLive(
	owner: ProjectionOwner,
	boundToLiveStore: boolean,
	fallbackIdentity: ProjectionOwner,
	fallbackUsable: boolean,
): boolean {
	if (
		owner.revision !== fallbackIdentity.revision ||
		owner.tunnelId !== fallbackIdentity.tunnelId ||
		!fallbackUsable
	) {
		return false;
	}
	if (boundToLiveStore) {
		const live = readLiveConnectionState();
		if (live !== null) {
			return (
				live.revision === owner.revision &&
				live.tunnelId === owner.tunnelId &&
				isUsable(live)
			);
		}
	}
	return true;
}

/**
 * Everything a session screen reads: the relay client, the projection stream, the
 * connection state, and the two catalogues the composer's sheets need.
 *
 * **`C2` is reported from evidence, not from a seed timer.** `C1` — the
 * gateway's 60-second lease ending — must be invisible. This hook reports `C2`
 * for a held drop, or for a RECONNECT whose headers do not arrive within
 * `RECONNECT_DEADLINE_MS` (a first load stays quiet). Once headers arrive, a
 * seed that is still being built is waited for (the transport's byte watchdog
 * bounds it); only a keepalive, a foreign or a malformed projection before the
 * seed proves it was skipped, and that retires the stream into the backoff.
 *
 * **The snapshot age ticks locally**, once a second, because `C3` is an absence:
 * nothing arrives to tell the screen that nothing arrived, so the screen has to
 * notice the silence itself.
 */
export interface SessionRuntime {
	source: SessionRelaySource;
	/** Ephemeral: unlike the transcript, request bindings must never be warmed. */
	cloudRequests?: CloudRequests;
	content: ReturnType<typeof sessionContent>;
	projection: ReturnType<typeof readEntry>["projection"];
	entries: TranscriptEntry[];
	loadOlder: () => Promise<void>;
	reloadHistory: () => Promise<void>;
	/** Repeats the history request that failed (newest refresh or older page). */
	retryHistory: () => Promise<void>;
	/** Continues filling the newest disconnected gap with a fresh budget
	 *  (`HistoryWindow.heal`); the quiet gap row's Load action. */
	healHistory: () => Promise<void>;
	loadingOlder: boolean;
	historyError: string | null;
	hasOlder: boolean;
	/** The list may page older on its own to fill a short first window
	 *  (`olderFillReady`, issue #322). */
	olderFillReady: boolean;
	/** A visible gap's Load, progress or retry state. Automatic fills stay quiet. */
	historyGap: HistoryGapNotice | null;
	/** Entry id of the first row after the newest hole, where the list marks it. */
	historyGapBefore: string | null;
	/** Which read `historyError` belongs to; decides retry target and copy. */
	historyErrorScope: "newest" | "older" | null;
	streaming: boolean;
	streamingRowId: string | null;
	/** Retained paint is usable for reading, but not authority for turn actions. */
	turnActionsReady: boolean;
	/** True only when retained paint is waiting on this visit's projection. */
	awaitingVisit: boolean;
	/** Opaque editor identity, not permission to dispatch a turn. */
	attachmentVisit: object | null;
	/** Fences captured presses across blur. Only a new submission without any
	 * projection may opt out of the seed requirement (ordinary cold open). */
	canActOnVisit: (mode?: VisitMode) => boolean;
	/** Motion can only be attributed to arrivals on this accepted wire stream. */
	streamArrivalEpoch: number | null;
	/** The wire tail, not a row introduced by history paging or gap healing. */
	streamArrivalTail: TranscriptEntry | null;
	/** True while the frame on screen came from the warm cache and no live frame
	 *  has arrived yet: the conversation is shown as it was when saved, not live. */
	hydrated: boolean;
	/** Stable wall-clock ms of the last confirmed frame (or warm cache save), or
	 *  `null` before the first frame / while resuming from background. Passed to
	 *  the isolated `<SessionAgeLabel />` leaf so relative age does not re-render
	 *  the entire session screen at 1 Hz. */
	lastFrameAt: number | null;
	/** Route/computer scope key backing the shared commands/models catalogue cache. */
	catalogueScope: string;
	connection: ConnectionView;
	/** The session stream's own liveness (the store's flag). */
	connected: boolean;
	/** The phone's link as the header's status dot reads it (`healthLink`):
	 *  `retrying` the moment a link that was up drops, `stopped` once the
	 *  client has given up — fed by the same facts as the connection banner. */
	link: HealthLink;
	commands: SlashCommand[];
	models: ModelEntry[];
	loading: boolean;
	/** Whether the conversation provably runs deeper than the rows this device
	 *  holds — `olderThanLoaded`, which fires unless a successful page read
	 *  backs the silence: a failed or unsettled read, a page row the window no
	 *  longer carries, `has_more` with nothing held past the page, or an
	 *  observed slide. The find sheet's caveat line is its one reader. */
	olderThanLoaded: boolean;
	error: RelayError | null;
	/** Loads one attachment's bytes as a data URI, or `null` when the relay no
	 *  longer has them. */
	loadImage: (entryId: string, index: number) => Promise<string | null>;
	loadFile: (entryId: string, index: number) => Promise<ImageBytes>;
	/** Raw bytes for one `image_grid` tile, fetched with session cookie/tunnel auth. */
	loadInlineImage: (src: string) => Promise<ImageBytes>;
	/** Loads one video artifact as a playable source URI (a cache file on
	 *  native, a Blob object URL on web), or `null` when the relay no longer
	 *  has the bytes. The caller revokes a web object URL when done with it
	 *  (`loadVideoSource`'s contract). */
	loadVideo: (entryId: string, index: number) => Promise<string | null>;
	/** Loads the admitted body (or the relay's stated outcome) behind one
	 *  inbound Team Bridge card, or `null` when the read failed. Never cached:
	 *  each call is a fresh read, so revocation stays live. The screen offers it
	 *  to rows only when the relay advertises `team_bridge_card_body`. */
	loadBridgeBody: (entryId: string) => Promise<BridgeCardBody | null>;
	/** Loads full tool details on expand for entries marked `details_lazy: true`.
	 *  Backed by a bounded per-session side-map so `projection.digest` never drifts. */
	loadEntryDetails: (entryId: string) => Promise<TranscriptEntryDetails | null>;
	/** Loads a child's full detail, which the aggregate roster strips. */
	loadAgent: (jobId: string) => Promise<SubagentDetail | null>;
	/** One page of a child's OWN transcript (`GET …/agents/{job}/history`,
	 *  lineage-checked by the relay; same `{entries, has_more}` paging as the
	 *  root `/history`). The detail route never carries those rows from a
	 *  current Core, so this is the subagent screen's only source of them.
	 *  REJECTS on failure (unlike `loadAgent`) so the caller can tell a 404 —
	 *  no route, or no transcript to serve — from a dropped link. `null` until
	 *  the relay endpoints exist, so nothing reads (or fails) before a link. */
	loadAgentHistory:
		| ((
				jobId: string,
				before?: string,
				signal?: AbortSignal,
		  ) => Promise<HistoryResponse>)
		| null;
	/** Turn supplements (memo §2.4/§3.1 row 18): the projection's newest beat
	 *  per anchor, read through `supplementsFromWire` — absent on an older relay
	 *  and empty when no anchor carries one. */
	supplements: Record<string, SupplementBeat>;
	/** The projection's own process identity, for `beatLive` (0 is a disk
	 *  rebuild). */
	projectionPid: number;
	/** One supplement component's assembled document, `{html}`. */
	loadSupplementDocument: (digest: string) => Promise<string>;
	/** One recorded callout's bytes, by the row's own index. */
	loadSupplementFile: (job: string, index: number) => Promise<ImageBytes>;
	/** One supplement sound's bytes, by its `sounds[].attachment` digest. */
	loadSupplementSound: (
		digest: string,
		signal?: AbortSignal,
	) => Promise<ImageBytes>;
	/** `supplement_cancel|restart|steer` over the session command route — the
	 *  same route every other mutation uses. */
	supplementCommand: (
		op: "cancel" | "restart" | "steer",
		anchor: string,
		job: string,
		text?: string,
	) => Promise<void>;
	/** Re-runs the requests a refusal interrupted. */
	reload: () => void;
}

/** Whether a stream failure is one to reconnect through rather than surface.
 *
 * Keyed on the KIND, not on the `retry` directive: a typed gateway refusal
 * carries the server's own sentence and a remedy, so it must be shown (`C6`),
 * and reconnecting through it would both hide that sentence and fight a relay
 * that is refusing on purpose. `after-backoff` is true for a plain transport
 * drop AND for `authorization_deferred`; only the first is silent. */

const isTransient = (error: RelayError): boolean => {
	/* Explicit non-retry directives and silent/diagnostic surfaces never
	 * reconnect — e.g. Radient Cloud `preview_not_enabled` (403) / `not_found`
	 * (404) kill-switch refusals, which would otherwise loop forever against
	 * `/stream` while the screen is open. Local relay retryable errors all carry
	 * `same-id`/`after-backoff` and a non-`none` surface, so they are unaffected. */
	if (
		error.surface !== "retry" &&
		!isSilentGatewayWait(error) &&
		(error.code === "preview_not_enabled" ||
			((error.status === 403 || error.status === 404) &&
				error.kind === "rejected" &&
				error.retry === "never"))
	) {
		return false;
	}
	return (
		error.kind === "transport" ||
		error.kind === "ambiguous-delivery" ||
		/* The tunnel grant could not be renewed for a reason that clears by itself
		 * (a control-plane 5xx/408, no answer, a rate limit): `refusal.ts` types it
		 * `rejected` with the `retry` surface (`after-backoff`). Terminal renewal
		 * failures (401/402/403/404) map to other surfaces and still stop. */
		(error.kind === "rejected" && error.surface === "retry") ||
		/* The computer kept serving on its last good check and Radient gave no
		 * definitive answer (`authorization_unavailable`), or an older computer's
		 * `authorization_refused` on a stream that was serving moments ago
		 * (`refusal-grace.ts`): both clear by themselves, so reconnect silently. */
		isSilentGatewayWait(error)
	);
};

/** Whether a session id names anything.
 *
 *  `""` is NOT an id: it builds `/api/sessions//events` and `//history`, which the
 *  relay answers 404 and the browser logs as two failed loads on every mount. The
 *  inbox and its detail read the runtime for a conversation they may not have yet
 *  (no answer sheet open, an item whose source conversation is unknown), so they
 *  pass `""` — QA round 5, Q10. Every reader below skips an unnamed session rather
 *  than asking the relay about nothing. */
export const hasSessionId = (sessionId: string): boolean =>
	sessionId.trim() !== "";

export const useSessionRuntime = (
	sessionId: string,
	focused: boolean,
	options?: { cloud?: boolean },
): SessionRuntime => {
	// Expo retains a separate mounted screen for each dynamic path in the
	// stack. The foreground reader, not the mounted screen, owns the live
	// body: otherwise each visit leaves a subscriber (and its retries) behind.
	// Keep the reader and its rows mounted for native Back and draft continuity.
	const focusedRef = useRef(focused);
	focusedRef.current = focused;
	const providerConnection = useConnection();
	const cloudMode = options?.cloud === true;
	const snapshot = useConnectionState((state) => state);
	const route = snapshot.route;
	const client = isUsable(snapshot) ? providerConnection.relay() : null;
	const pending =
		!providerConnection.coldStartSettled ||
		snapshot.phase === "minting" ||
		snapshot.phase === "discovering";
	/* A cloud conversation's transport is `api.radienthq.com` bound to the Radient
	 *  OAuth token — never the computer's relay route, cookie or admission state.
	 *  A rotation retains this accessor; a replacement grant invalidates it. */
	const { cloudGrant } = providerConnection;
	const cloudAccountId = providerConnection.radientAccountId;
	const cloudGeneration = cloudGrant?.generation;
	const access =
		providerConnection.radientSignedIn &&
		cloudGrant?.current() &&
		cloudGrant.accountId === cloudAccountId
			? cloudGrant.access
			: null;
	// access is stable through refresh but unique to a login incarnation.
	// Read the live grant even between a render and stream cleanup. Reopening
	// the same account cannot carry an old gesture into a replacement grant.
	const grantRef = useRef(cloudGrant);
	// The grant can outlive this screen. Retire dispatch in layout cleanup,
	// before a retained callback can run or the passive SSE cleanup fires.
	const liveCloudVisit = useRef(false);
	grantRef.current = cloudGrant;
	const cloud = useMemo(() => {
		if (!cloudMode || !access || !cloudAccountId || !cloudGeneration)
			return null;
		const ownsGrant = () => {
			const held = grantRef.current;
			return (
				liveCloudVisit.current &&
				focusedRef.current &&
				AppState.currentState !== "background" &&
				!!held &&
				held.accountId === cloudAccountId &&
				held.generation === cloudGeneration &&
				held.access === access &&
				held.current()
			);
		};
		const client = createCloudClient({
			accessToken: access,
			ownsRequestGrant: ownsGrant,
		});
		const requests = new CloudRequests(
			bareCloudSessionId(sessionId),
			client.requests,
			ownsGrant,
		);
		return { requests, endpoints: createCloudEndpoints(client, { requests }) };
	}, [access, cloudAccountId, cloudMode, cloudGeneration, sessionId]);
	const cloudEndpoints = cloud?.endpoints ?? null;
	const source = useMemo(
		() =>
			cloudMode
				? {
						endpoints: cloudEndpoints,
						baseUrl: cloudEndpoints !== null ? RADIENT_CLOUD_ORIGIN : null,
						fromOrigin: false,
						reason: (cloudEndpoints !== null
							? "ok"
							: providerConnection.coldStartSettled
								? "refused"
								: "pending") as "ok" | "refused" | "pending",
					}
				: relaySource(route, client, pending),
		[
			cloudMode,
			cloudEndpoints,
			route,
			client,
			pending,
			providerConnection.coldStartSettled,
		],
	);
	const endpoints = source.endpoints;

	const cachedEntry = useStore(sessions, () =>
		readEntry(sessions.getState(), sessionId),
	);

	// One identity scopes every reader value, not merely the transcript branch.
	const identity = useMemo<ProjectionOwner>(
		() =>
			cloudMode
				? {
						revision: -1,
						tunnelId: cloudGeneration ?? cloudAccountId ?? "radient-cloud",
						sessionId,
					}
				: {
						revision: snapshot.revision,
						tunnelId: snapshot.tunnelId,
						sessionId,
					},
		[
			cloudMode,
			cloudAccountId,
			cloudGeneration,
			snapshot.revision,
			snapshot.tunnelId,
			sessionId,
		],
	);

	// A visit is narrower than a projection owner. The same mounted screen can
	// come Back to its own rows, but the desktop may have started a new turn.
	// Invalidate captured presses at the focus commit, before passive SSE setup.
	const visit = useMemo(
		() => ({ focused, identity, endpoints, reason: source.reason }),
		[focused, identity, endpoints, source.reason],
	);
	const currentVisit = useRef<typeof visit | null>(null);
	const acceptedVisitRef = useRef<typeof visit | null>(null);
	const [acceptedVisit, setAcceptedVisit] = useState<typeof visit | null>(null);
	useLayoutEffect(() => {
		currentVisit.current = visit.focused ? visit : null;
		liveCloudVisit.current = visit.focused;
		return () => {
			liveCloudVisit.current = false;
			currentVisit.current = null;
			cloud?.requests.disconnect();
		};
	}, [visit, cloud]);

	const [facts, setFacts] = useSessionValue<StreamFacts>(
		identity,
		INITIAL_STREAM_FACTS,
	);
	/* OUTAGE HYSTERESIS, the relay's own rule (`store.ts` at 24d328a1:
	 * `OUTAGE_GRACE_MS = 2500`, with `STABLE_STREAM_MS = 2000` before it calls a
	 * reconnect recovered). Without it the dot flipped Live ↔ Reconnecting every
	 * 300–700 ms on a flapping link and re-announced each flip, moving the header
	 * every time (review round 2 m-a, design D11).
	 *
	 * Applied to the DROP SIGNAL, not to the health verdict, so the dot, the
	 * connection banner and the state markers cannot disagree about whether there
	 * is an outage. A drop arms a 2.5 s grace; only a drop still standing when it
	 * fires is reported. An accepted frame clears it immediately — recovery is
	 * immediate, as the relay's `healthy()` is. */
	const [droppedGrace, setDroppedGrace] = useSessionValue<boolean>(
		identity,
		false,
	);
	/* The resume hold (`resume-hold.ts`, TestFlight 836): a drop seen while
	 * backgrounded, or inside RESUME_GRACE_MS of a return, is held silent while
	 * the stream retries, and a timer that slept through a suspension does not
	 * count the time the phone was locked. Both report timers below go through it;
	 * typed refusals never do (they reach `setError` directly). */
	const resumeClock = useRef(createResumeClock());
	const dropGraceTimer = useRef<(() => void) | null>(null);
	useEffect(() => {
		if (!focused || !facts.droppedSinceFrame) {
			// Recovery: cancel any pending report and clear at once.
			dropGraceTimer.current?.();
			dropGraceTimer.current = null;
			setDroppedGrace(false);
			return;
		}
		if (dropGraceTimer.current !== null) return; // already armed
		dropGraceTimer.current = heldTimer(
			resumeClock.current,
			OUTAGE_GRACE_MS,
			() => {
				dropGraceTimer.current = null;
				if (focusedRef.current) setDroppedGrace(true);
			},
		);
		return () => {
			dropGraceTimer.current?.();
			dropGraceTimer.current = null;
		};
	}, [focused, facts.droppedSinceFrame, setDroppedGrace]);
	const [, historyChanged] = useState(0);
	// Endpoint and owner changes allocate a new reader synchronously, so an old
	// account/session's cached rows cannot paint before effect cleanup runs.
	const historyWindow = useMemo(() => {
		const owner = identity;
		const retained = endpoints !== null ? peekRetainedHistory(owner) : null;
		if (retained !== null) return retained.window;
		const delegate = createHistoryDelegate(
			(before, signal) => {
				if (!endpoints || !sameProjectionOwner(owner, currentIdentity.current))
					return Promise.reject(new Error("History is unavailable."));
				return endpoints.history(sessionId, { before, inlineUi: true, signal });
			},
			() => historyChanged((revision) => revision + 1),
		);
		const reader = new HistoryWindow(
			(before, signal) => delegate.fetchPage(before, signal),
			() => delegate.changed(),
			// A hole left by a background, a network change or a stream reconnect
			// is filled from the relay without the reader acting (the TestFlight
			// "Reload from latest messages" report); only a fill that runs out of
			// budget surfaces, as a quiet notice.
			{ autoHeal: true, allowEmptyNewest: cloudMode },
		);
		registerHistoryDelegate(reader, delegate);
		return reader;
	}, [cloudMode, endpoints, identity, sessionId]);
	useEffect(() => {
		historyWindow.activate();
		return () => historyWindow.retire();
	}, [historyWindow]);
	useEffect(() => {
		const owner = identity;
		const key = retainedHistoryKey(owner);
		const delegate = historyDelegates.get(historyWindow);
		if (delegate) {
			delegate.fetchPage = (before, signal) => {
				if (!endpoints || !sameProjectionOwner(owner, currentIdentity.current))
					return Promise.reject(new Error("History is unavailable."));
				return endpoints.history(sessionId, { before, inlineUi: true, signal });
			};
			delegate.changed = () => historyChanged((revision) => revision + 1);
		}
		if (endpoints === null) {
			retainedHistoryWindows.delete(key);
		} else {
			clearRetainedHistoryExceptRoute(owner.revision, owner.tunnelId);
			if (retainedHistoryWindows.get(key)?.window === historyWindow) {
				retainedHistoryWindows.delete(key);
			}
		}
		const historyPoolEpoch = sessionStreamPool.epoch;
		const boundToLiveStore = isBoundToLiveConnectionStore(owner);
		// If a disjoint frame arrived while lingering and was accepted during the
		// initial render before `activate()` ran, start auto-heal now.
		if (historyWindow.hasGap && historyWindow.healState === "idle") {
			void historyWindow.heal();
		}
		return () => {
			if (delegate) {
				delegate.fetchPage = REJECT_DETACHED_HISTORY;
				delegate.changed = NOOP_HISTORY_CHANGED;
			}
			const held = sessions.getState().entries[sessionId];
			const canRetain =
				delegate !== undefined &&
				endpoints !== null &&
				historyWindow.read === "ok" &&
				held?.projection != null &&
				held.hydrated !== true &&
				sameProjectionOwner(held.owner ?? null, owner) &&
				sessionStreamPool.epoch === historyPoolEpoch &&
				isOwnerRouteLive(
					owner,
					boundToLiveStore,
					currentIdentity.current,
					currentUsableRef.current,
				);
			if (canRetain) {
				parkRetainedHistory(key, {
					owner,
					window: historyWindow,
					delegate,
					poolEpoch: historyPoolEpoch,
				});
			} else if (retainedHistoryWindows.get(key)?.window === historyWindow) {
				retainedHistoryWindows.delete(key);
			}
		};
	}, [endpoints, historyWindow, identity, sessionId]);
	/** The stream effect does not re-run per reader; it reaches the current one
	 *  through this ref. */
	const historyRef = useRef(historyWindow);
	historyRef.current = historyWindow;
	const loadOlder = useCallback(() => historyWindow.load(), [historyWindow]);
	const reloadHistory = useCallback(
		() => historyWindow.reload(),
		[historyWindow],
	);
	const retryHistory = useCallback(
		() => historyWindow.retry(),
		[historyWindow],
	);
	const healHistory = useCallback(
		() => historyWindow.retryGap(),
		[historyWindow],
	);
	const warmScope = cloudMode ? null : currentWarmScope();
	const warmAccountId = warmScope?.accountId ?? null;
	const warmRouteKey = warmScope?.routeKey ?? null;
	const catalogueScope = useMemo(
		() =>
			catalogueScopeKey({
				revision: identity.revision,
				tunnelId: identity.tunnelId,
				warmScope:
					warmRouteKey !== null
						? { accountId: warmAccountId, routeKey: warmRouteKey }
						: null,
			}),
		[identity.revision, identity.tunnelId, warmAccountId, warmRouteKey],
	);
	// Bind synchronously so sibling hooks on the same route (e.g. `useStoredModel`)
	// join the exact same single-flight bucket on render 0.
	if (endpoints !== null) {
		catalogueStore.getState().bindClientScope(endpoints, catalogueScope);
	}
	const catalogue = useStore(catalogueStore, (state) =>
		readCatalogue(state, endpoints !== null ? catalogueScope : null),
	);
	const [error, setError] = useSessionValue<RelayError | null>(identity, null);
	const [loading, setLoading] = useSessionValue(identity, true);
	/** True between AppState `"active"` return and its replacement seed so
	 *  `lastFrameAt` reads `null` during wakeup without ticking a 1 Hz interval. */
	const [ageClearedOnResume, setAgeClearedOnResume] = useSessionValue(
		identity,
		false,
	);

	/* `reload` is an ACT rather than a value in a dependency array.
	 *
	 * A `reloadToken` state counter is the obvious spelling and it is worse in two
	 * ways: the effects it re-runs have to list a value they never read (so the
	 * dependency is a lie the lint is right to flag), and bumping it re-runs them
	 * through a render pass rather than when the reader asked. Holding the two
	 * entry points in refs means `reload` calls exactly the work it means to redo.
	 */
	const reconnectRef = useRef<() => void>(() => undefined);
	/** `history: false` re-reads commands and models only: the resume gate
	 * dedupes the history read, never the rest of a return (PR #217 R1-4). */
	const rereadRef = useRef<
		(options?: {
			history?: boolean;
			forceCatalogue?: boolean;
			forceHistory?: boolean;
		}) => void
	>(() => undefined);
	/** One gate for every resume signal (foreground, stream recovery). */
	const resumeGate = useRef(createResumeGate());
	/** Set when the stream reported a drop or stall; the next frame is the
	 *  reconnect, and the moment to re-read the newest durable page. */
	const recovering = useRef(false);
	/** A pending reconnect after a transient drop; cleared whenever the stream is. */
	const lastFrameAt = useRef<number | null>(null);
	/** Which session the current `lastFrameAt` reading belongs to, so a reconnect for
	 *  the SAME session keeps it and a session change does not inherit it. */
	const ageOwner = useRef<ProjectionOwner | null>(null);

	const currentIdentity = useRef(identity);
	currentIdentity.current = identity;
	const currentUsableRef = useRef(false);
	currentUsableRef.current = cloudMode
		? endpoints !== null &&
			providerConnection.coldStartSettled &&
			providerConnection.radientSignedIn
		: isUsable(snapshot) &&
			endpoints !== null &&
			source.reason === "ok" &&
			(providerConnection.lastError ?? null) === null;
	/** Set by a return to the foreground to the resume gate's verdict; the first
	 *  frame after it decides whether the newest history page is read at all
	 *  (`resumeHistoryRead`: only when that frame does not overlap what is held).
	 *  `null` when no return is pending. */
	const resumePending = useRef<boolean | null>(null);
	/** Whether the last commands/models read answered both. */
	const catalogueLoaded = useRef(false);
	/** Saves this conversation's live frame to the warm cache; replaced per
	 *  render so the AppState handler always reaches the current owner. */
	const saveWarmRef = useRef<(immediate?: boolean) => void>(() => undefined);
	// Claim before the stream effect below: a screen supersedes any seed take,
	// while a same-session reconnect keeps its onscreen token continuously held.
	useEffect(() => {
		if (cloudMode || !focused || !hasSessionId(sessionId) || endpoints === null)
			return;
		// Blur and background both give up the onscreen warm-sync claim.
		// Reclaim on resume BEFORE reopening the live stream,
		// so a push can seed the last-viewed session but never race its screen.
		let release =
			AppState.currentState === "background" ? null : warmSync.view(sessionId);
		const subscription = AppState.addEventListener("change", (state) => {
			if (state === "background") {
				release?.();
				release = null;
			} else if (state === "active" && focusedRef.current && !release)
				release = warmSync.view(sessionId);
		});
		return () => {
			release?.();
			subscription.remove();
		};
	}, [cloudMode, focused, sessionId, endpoints]);
	/** Cancels a held resume history read (`holdResumeRead`) on unmount. */
	const heldHistoryRead = useRef<(() => void) | null>(null);
	const [historyErrorHeld, setHistoryErrorHeld] = useSessionValue<boolean>(
		identity,
		false,
	);

	/* ------------------------------------------------------------- the stream */
	useEffect(() => {
		const { identity: owner, focused, endpoints, reason } = visit;
		// Evict any lingering stream left over from a previous account or computer.
		sessionStreamPool.clearExceptRoute(owner.revision, owner.tunnelId);
		const endOwnedStream = () => {
			const held = sessions.getState().entries[sessionId];
			if (
				held &&
				(held.owner == null || sameProjectionOwner(held.owner, owner))
			) {
				sessions.getState().endStream(sessionId);
			}
		};
		// When the route stops being usable (auth expiry, refusal, sign-out), drop
		// any already-parked stream immediately even if this screen is blurred.
		if (endpoints === null) {
			sessionStreamPool.evict(owner);
			endOwnedStream();
		}
		// A hidden or unnamed screen has no stream to open (Q10).
		if (!focused || !hasSessionId(sessionId)) return;
		// Refocus is a new visit, not evidence that the old leg dropped. Retain
		// its transcript and age, but don't carry its retry debt or banner over.
		recovering.current = false;
		retries.current = 0;
		resumePending.current = null;
		setFacts(INITIAL_STREAM_FACTS);
		setDroppedGrace(false);
		setHistoryErrorHeld(false);
		if (AppState.currentState === "background")
			resumeClock.current.background();
		else if (resumeClock.current.backgrounded()) resumeClock.current.resume();
		let active = true;
		let sawFrameThisVisit = false;
		let acceptedProjection = false;
		let terminalError = false;
		let activeHandle: LingerableStream | null = null;
		let activeAwaitingSeed = false;
		let activePoolEpoch = sessionStreamPool.epoch;
		let boundToLiveStore = isBoundToLiveConnectionStore(owner);
		/* A gateway refusal on a stream that was serving moments ago is a
		 * reconnect for two minutes, not a terminal block (`refusal-grace.ts`;
		 * field report 2026-11-17: "login may have expired, or billing may be
		 * inactive" over a rate-limit blip, with both fine). One per stream
		 * effect: a new owner starts with no health to vouch for it. */
		const grace = createRefusalGrace();
		let retireStream: (() => void) | null = null;
		let cancelRetry: (() => void) | null = null;
		let cancelSeedGrace: (() => void) | null = null;
		const clearSeedGrace = () => {
			cancelSeedGrace?.();
			cancelSeedGrace = null;
		};
		const scheduleRetry = (
			missedProjection: boolean,
			retryAfterMs?: number,
		) => {
			recovering.current = true;
			setFacts((current) => ({
				...current,
				state: "connecting",
				lastEnd: missedProjection ? undefined : "error",
				droppedSinceFrame: current.droppedSinceFrame || !missedProjection,
			}));
			if (missedProjection && cancelSeedGrace === null) {
				cancelSeedGrace = heldTimer(
					resumeClock.current,
					OUTAGE_GRACE_MS,
					() => {
						cancelSeedGrace = null;
						if (
							focusedRef.current &&
							active &&
							sameProjectionOwner(owner, currentIdentity.current)
						)
							setFacts((current) => ({ ...current, overdue: true }));
					},
				);
			}
			const delay = reconnectDelay(retries.current, retryAfterMs);
			retries.current += 1;
			cancelRetry?.();
			cancelRetry = reconnectTimer(resumeClock.current, delay, () => {
				cancelRetry = null;
				connect({ bypassLinger: true });
			});
		};
		const connect = (options?: {
			bypassLinger?: boolean;
			omitHave?: boolean;
		}) => {
			if (
				!focusedRef.current ||
				!active ||
				currentVisit.current !== visit ||
				!sameProjectionOwner(owner, currentIdentity.current)
			)
				return;
			if (endpoints === null) {
				sessionStreamPool.evict(owner);
				endOwnedStream();
				setLoading(reason === "pending");
				return;
			}
			cancelRetry?.();
			cancelRetry = null;
			retireStream?.();
			retireStream = null;
			terminalError = false;
			// Pool adoption swaps the transcript sink only. A Cloud stream also
			// closes over a visit-bound request controller, and cannot be adopted.
			if (cloudMode || options?.bypassLinger) {
				sessionStreamPool.evict(owner);
			}
			const adopted =
				cloudMode || options?.bypassLinger === true
					? null
					: sessionStreamPool.take(owner);
			activePoolEpoch = sessionStreamPool.epoch;
			boundToLiveStore = isBoundToLiveConnectionStore(owner);
			if (!sameProjectionOwner(ageOwner.current, owner)) {
				ageOwner.current = owner;
				const held = sessions.getState().entries[sessionId];
				lastFrameAt.current =
					held?.projection && sameProjectionOwner(held.owner ?? null, owner)
						? (held.lastFrameAt ?? null)
						: null;
				recovering.current = false;
			}
			let pendingAttemptSeed = adopted === null;
			let retired = false;
			let cancelDeadline: (() => void) | null = null;
			let awaitingSeed = false;
			activeAwaitingSeed = false;
			setError(null);
			const isCurrent = () =>
				focusedRef.current &&
				!retired &&
				active &&
				currentVisit.current === visit &&
				sameProjectionOwner(owner, currentIdentity.current);
			const missedSeed = () => {
				if (!isCurrent() || !awaitingSeed) return;
				retireStream?.();
				retireStream = null;
				endOwnedStream();
				scheduleRetry(true);
			};
			let handle!: LingerableStream;
			const markFrameConfirmed = (timestamp: number) => {
				cancelDeadline?.();
				cancelDeadline = null;
				clearSeedGrace();
				awaitingSeed = false;
				activeAwaitingSeed = false;
				sawFrameThisVisit = true;
				lastFrameAt.current = timestamp;
				handle.lastFrameAt = timestamp;
				setAgeClearedOnResume(false);
				grace.healthy(timestamp);
				retries.current = 0;
			};
			const liveSink: SessionStreamSink = {
				onFrame: (frame) => {
					if (!isCurrent()) return;
					if (frame.kind === "location_prompt") {
						if (frame.sessionId === null || frame.sessionId === sessionId) {
							publishSseLocationPrompt(sessionId, frame.data);
						}
						return;
					}
					if (frame.kind === "unchanged") {
						const confirmed = sessions
							.getState()
							.confirmUnchanged(
								sessionId,
								frame.data,
								pendingAttemptSeed,
								owner,
							);
						if (!confirmed) {
							// Held digest diverged or was dropped mid-handshake: reopen
							// immediately without `?have=` so the daemon sends a full seed.
							connect({ bypassLinger: true, omitHave: true });
							return;
						}
						markFrameConfirmed(Date.now());
						pendingAttemptSeed = false;
						if (!acceptedProjection) {
							acceptedProjection = true;
							acceptedVisitRef.current = visit;
							setAcceptedVisit(visit);
							// Native open receipt: the first accepted snapshot of this open.
							markSessionOpenReceiptParsed(sessionId);
						}
						if (
							historyRef.current.read === "unknown" &&
							steerJournalOrderDeclared(listStore.getState())
						) {
							historyRef.current.seedFromProjection(
								sessions.getState().entries[sessionId]?.projection ?? null,
							);
						}
						// Server confirmed our held projection is byte-identical: no gap.
						resumePending.current = null;
						recovering.current = false;
						setLoading(false);
						setFacts((current) => ({
							...current,
							overdue: false,
							lastEnd:
								current.lastEnd === "error" ? undefined : current.lastEnd,
							droppedSinceFrame: false,
						}));
						return;
					}
					if (frame.kind === "projection_delta") {
						if (frame.data.session_id !== sessionId) return;
						const deltaResult = sessions
							.getState()
							.applyDelta(sessionId, frame.data, owner);
						if (!deltaResult.applied) {
							// Version/owner/op fence mismatch: force a clean full seed immediately.
							connect({ bypassLinger: true, omitHave: true });
							return;
						}
						markFrameConfirmed(Date.now());
						pendingAttemptSeed = false;
						if (!acceptedProjection) {
							acceptedProjection = true;
							acceptedVisitRef.current = visit;
							setAcceptedVisit(visit);
							// Native open receipt: the first accepted snapshot of this open.
							markSessionOpenReceiptParsed(sessionId);
						}
						setLoading(false);
						setFacts((current) => ({
							...current,
							overdue: false,
							lastEnd:
								current.lastEnd === "error" ? undefined : current.lastEnd,
							droppedSinceFrame: false,
						}));
						return;
					}
					if (
						frame.kind !== "projection" ||
						frame.data.session_id !== sessionId
					) {
						// Unknown events stay ignorable: the streams are additive.
						if (
							frame.kind === "malformed" &&
							frame.event === "projection_delta" &&
							acceptedProjection
						) {
							connect({ bypassLinger: true, omitHave: true });
							return;
						}
						if (
							(frame.kind === "ignorable" && frame.reason === "keepalive") ||
							(frame.kind === "malformed" &&
								(frame.event === "projection" ||
									frame.event === "projection_delta" ||
									frame.event === "unchanged")) ||
							frame.kind === "projection"
						)
							missedSeed();
						return;
					}
					markFrameConfirmed(Date.now());
					/* The first frame after a return. Decided BEFORE the frame is
					 * applied, against what the reader holds: a frame that reaches back
					 * to the newest held row proves there is no hole, and the newest
					 * page it would re-download is the same rows (`resume-plan.ts`). */
					const resumeGateOpen = resumePending.current;
					resumePending.current = null;
					const readOnResume =
						resumeGateOpen !== null &&
						resumeHistoryRead({
							gateOpen: resumeGateOpen,
							frameOverlapsHeld: historyRef.current.overlapsHeld(frame.data),
						});
					const decision = sessions
						.getState()
						.applyFrame(sessionId, frame.data, pendingAttemptSeed, owner);
					if (decision !== "dropped-older") {
						pendingAttemptSeed = false;
						if (!acceptedProjection) {
							acceptedProjection = true;
							acceptedVisitRef.current = visit;
							setAcceptedVisit(visit);
							// Native open receipt: the first accepted snapshot of this open.
							markSessionOpenReceiptParsed(sessionId);
						}
						if (
							historyRef.current.read === "unknown" &&
							steerJournalOrderDeclared(listStore.getState())
						) {
							historyRef.current.seedFromProjection(frame.data);
						}
					}
					if (readOnResume) {
						const reader = historyRef.current;
						heldHistoryRead.current?.();
						heldHistoryRead.current = holdResumeRead({
							clock: resumeClock.current,
							read: () => reader.load(true),
							retry: () => reader.retry(),
							failed: () =>
								reader.error !== null && reader.errorScope === "newest",
							setHeld: setHistoryErrorHeld,
						});
					}
					if (recovering.current) {
						recovering.current = false;
						if (resumeGate.current()) void historyRef.current.load(true);
					}
					setLoading(false);
					setFacts((current) => ({
						...current,
						overdue: false,
						lastEnd: current.lastEnd === "error" ? undefined : current.lastEnd,
						droppedSinceFrame: false,
					}));
				},
				onState: (status) => {
					if (!isCurrent()) return;
					if (status.state === "open") pendingAttemptSeed = true;
					cancelDeadline?.();
					cancelDeadline = null;
					awaitingSeed = status.state === "open";
					activeAwaitingSeed = awaitingSeed;
					const reconnecting =
						recovering.current ||
						(sawFrameThisVisit && lastFrameAt.current !== null);
					if (status.state === "connecting" && reconnecting) {
						cancelDeadline = heldTimer(
							resumeClock.current,
							RECONNECT_DEADLINE_MS,
							() => {
								if (isCurrent())
									setFacts((current) => ({ ...current, overdue: true }));
							},
						);
					}
					if (status.lastEnd === "error" || status.state === "stalled")
						recovering.current = true;
					setFacts((current) => ({
						...current,
						state: status.state,
						lastEnd: status.lastEnd,
						droppedSinceFrame:
							current.droppedSinceFrame || status.lastEnd === "error",
						overdue: status.state === "rotating" ? false : current.overdue,
					}));
				},
				onError: (rawError) => {
					if (!isCurrent()) return;
					const streamError = grace.decide(rawError);
					// When SSE failed before any live seed arrived on a modern relay
					// where eager `/history` was skipped, fall back to durable `/history`
					// once so the user can still inspect retained messages.
					if (
						!acceptedProjection &&
						historyRef.current.read === "unknown" &&
						!historyRef.current.loading
					) {
						void historyRef.current.load(true);
					}
					if (isTransient(streamError)) {
						activeHandle = null;
						scheduleRetry(false, streamError.retryAfterMs);
						return;
					}
					sessions.getState().endStream(sessionId);
					setError(streamError);
					terminalError = true;
					activeHandle = null;
					clearSeedGrace();
					setFacts((current) => ({
						...current,
						state: "closed",
						overdue: false,
					}));
				},
			};
			if (adopted !== null) {
				handle = adopted;
				handle.sink = liveSink;
				activeHandle = handle;
				const held = sessions.getState().entries[sessionId];
				const restoredAt =
					handle.lastFrameAt ?? held?.lastFrameAt ?? Date.now();
				sawFrameThisVisit = true;
				acceptedProjection = true;
				acceptedVisitRef.current = visit;
				setAcceptedVisit(visit);
				lastFrameAt.current = restoredAt;
				handle.lastFrameAt = restoredAt;
				setAgeClearedOnResume(false);
				grace.healthy(restoredAt);
				setLoading(false);
				setFacts({
					state: "open",
					lastEnd: undefined,
					overdue: false,
					droppedSinceFrame: false,
				});
				retireStream = () => {
					retired = true;
					cancelDeadline?.();
					cancelDeadline = null;
					awaitingSeed = false;
					activeAwaitingSeed = false;
					handle.sink = NOOP_STREAM_SINK;
					handle.stream.stop();
					if (activeHandle === handle) activeHandle = null;
				};
				return;
			}
			sessions.getState().beginStream(sessionId, owner);
			const have = options?.omitHave
				? undefined
				: () => {
						const held = sessions.getState().entries[sessionId];
						if (
							held?.projection &&
							sameProjectionOwner(held.owner ?? null, owner) &&
							typeof held.projection.digest === "string" &&
							held.projection.digest.length > 0
						) {
							return held.projection.digest;
						}
						const listState = listStore.getState();
						const caps = listState.capabilities as
							| { seed_digest?: { available?: boolean } }
							| undefined;
						return caps?.seed_digest?.available === true ||
							projectionDeltaDeclared(listState) ||
							lazyToolDetailsDeclared(listState)
							? ""
							: undefined;
					};
			const liveListState = listStore.getState();
			const useDelta = projectionDeltaDeclared(liveListState);
			const isRemoteSession =
				liveListState?.sessions?.find((row) => row.session_id === sessionId)
					?.locality === "remote";
			const useLazyDetails =
				lazyToolDetailsDeclared(liveListState) && !isRemoteSession;
			const stream = endpoints.sessionStream(sessionId, {
				inlineUi: true,
				steerJournalOrder: steerJournalOrderDeclared(liveListState),
				have,
				delta: useDelta,
				tail: useDelta || useLazyDetails ? 40 : undefined,
				details: useLazyDetails ? "lazy" : undefined,
				onFrame: (frame) => handle.sink.onFrame(frame),
				onState: (status) => handle.sink.onState(status),
				onError: (rawError) => handle.sink.onError(rawError),
			});
			handle = {
				stream,
				sink: liveSink,
				lastFrameAt: lastFrameAt.current,
			};
			activeHandle = handle;
			retireStream = () => {
				retired = true;
				cancelDeadline?.();
				cancelDeadline = null;
				awaitingSeed = false;
				activeAwaitingSeed = false;
				handle.sink = NOOP_STREAM_SINK;
				handle.stream.stop();
				if (activeHandle === handle) activeHandle = null;
			};
			stream.connection.start();
		};
		reconnectRef.current = () => connect({ bypassLinger: true });
		connect();
		return () => {
			active = false;
			cancelRetry?.();
			clearSeedGrace();
			// Check both the pool's clear epoch (catches `beginRoute` / `noteError`
			// clearing the pool before an unmounted child re-renders) and live
			// route usability so refused/signed-out/old-route sockets never linger.
			const routeLiveForLinger =
				sessionStreamPool.epoch === activePoolEpoch &&
				isOwnerRouteLive(
					owner,
					boundToLiveStore,
					currentIdentity.current,
					currentUsableRef.current,
				);
			const held = sessions.getState().entries[sessionId];
			const hasLiveOwnedProjection =
				held?.projection != null &&
				held.hydrated !== true &&
				sameProjectionOwner(held.owner ?? null, owner);
			const canLinger =
				!cloudMode &&
				activeHandle !== null &&
				sawFrameThisVisit &&
				!activeAwaitingSeed &&
				!terminalError &&
				!recovering.current &&
				routeLiveForLinger &&
				hasLiveOwnedProjection &&
				AppState.currentState !== "background";
			if (canLinger && activeHandle !== null) {
				const parkedHandle = activeHandle;
				activeHandle = null;
				retireStream = null;
				const parkedBoundToLiveStore = boundToLiveStore;
				sessionStreamPool.park({
					owner,
					handle: parkedHandle,
					onParkedFrame: (frame) => {
						if (parkedBoundToLiveStore) {
							const live = readLiveConnectionState();
							if (
								live !== null &&
								(live.revision !== owner.revision ||
									live.tunnelId !== owner.tunnelId ||
									!isUsable(live))
							) {
								return false;
							}
						}
						if (frame.kind === "location_prompt") {
							if (frame.sessionId === null || frame.sessionId === sessionId) {
								publishSseLocationPrompt(sessionId, frame.data);
							}
							return true;
						}
						if (frame.kind === "projection") {
							if (frame.data.session_id !== sessionId) return false;
							sessions
								.getState()
								.applyFrame(sessionId, frame.data, false, owner);
							parkedHandle.lastFrameAt = Date.now();
							return true;
						}
						if (frame.kind === "projection_delta") {
							if (frame.data.session_id !== sessionId) return false;
							const applied = sessions
								.getState()
								.applyDelta(sessionId, frame.data, owner);
							if (applied.applied) parkedHandle.lastFrameAt = Date.now();
							return applied.applied;
						}
						if (frame.kind === "unchanged") {
							const ok = sessions
								.getState()
								.confirmUnchanged(sessionId, frame.data, false, owner);
							if (ok) parkedHandle.lastFrameAt = Date.now();
							return ok;
						}
						if (
							frame.kind === "malformed" &&
							(frame.event === "projection" ||
								frame.event === "projection_delta" ||
								frame.event === "unchanged")
						) {
							return false;
						}
						return true;
					},
					onEvict: endOwnedStream,
				});
				return;
			}
			if (retireStream !== null) {
				retireStream();
				endOwnedStream();
			}
		};
	}, [
		sessionId,
		cloudMode,
		visit,
		setLoading,
		setError,
		setFacts,
		setDroppedGrace,
		setHistoryErrorHeld,
		setAgeClearedOnResume,
	]);

	/** Consecutive failed reconnects, for the backoff. Reset by any delivered frame,
	 *  so one blip does not leave the next one waiting fifteen seconds. */
	const retries = useRef(0);

	/* A screen that was backgrounded (or held inactive past STREAM_WAKE_SILENCE_MS)
	 * has a stale age and a possibly dead stream: `beginStream` on return makes the
	 * next frame authoritative. Brief `inactive → active` interruptions (Face ID,
	 * Control Center, Share Sheet) keep the live socket open without churning SSE. */
	useEffect(() => {
		if (!focused) return;
		let previousState = AppState.currentState;
		let inactiveAt: number | null = null;
		const subscription = AppState.addEventListener("change", (state) => {
			if (!focusedRef.current) return;
			if (state === "inactive" && previousState === "active") {
				inactiveAt = Date.now();
			}
			previousState = state;
			// Only "background" means the process may be suspended; "inactive" is
			// also a system sheet over a running app, which must not hide a drop.
			if (state === "background") {
				inactiveAt = null;
				resumeClock.current.background();
				// Drop any lingering background session streams immediately on suspend.
				sessionStreamPool.clearAll();
				// The moment that matters for the warm cache: the JS thread still
				// runs now, and iOS may end the process without another word.
				saveWarmRef.current(true);
				return;
			}
			if (state !== "active") return;
			const now = Date.now();
			const wasBackgrounded = resumeClock.current.backgrounded();
			const cameFromBriefInactive =
				!wasBackgrounded &&
				inactiveAt !== null &&
				now - inactiveAt < STREAM_WAKE_SILENCE_MS;
			inactiveAt = null;
			if (cameFromBriefInactive) return;
			resumeClock.current.resume();
			retries.current = 0;
			const readHistory = resumeGate.current();
			recovering.current = false;
			lastFrameAt.current = null;
			setAgeClearedOnResume(true);
			setFacts((current) => ({
				...current,
				droppedSinceFrame: false,
				overdue: false,
			}));
			resumePending.current = readHistory;
			reconnectRef.current();
			if (!catalogueLoaded.current) rereadRef.current({ history: false });
		});
		return () => subscription.remove();
		// The reload refs are current, but the setter also has an identity lease.
		// Re-register on identity changes rather than using a retired setter.
	}, [focused, setFacts, setAgeClearedOnResume]);

	/* ------------------------------------------------- the one-off read requests */
	/* Shared scoped catalogue store (`catalogue-store.ts`) deduplicates
	 * `/api/commands` and `/api/models` across session opens and sibling hooks
	 * (`useStoredModel`). Unconditional `/history` on mount is skipped when an
	 * owner-matched cached projection already holds transcript tail rows. */
	useEffect(() => {
		const owner = identity;
		const scope = catalogueScope;
		const read = (options?: {
			history?: boolean;
			forceCatalogue?: boolean;
			forceHistory?: boolean;
		}) => {
			if (!hasSessionId(sessionId)) return;
			if (
				endpoints === null ||
				!sameProjectionOwner(owner, currentIdentity.current)
			)
				return;
			let cancelled = false;
			const forceHistory = options?.forceHistory === true;
			const forceCatalogue = options?.forceCatalogue === true;
			// On relays advertising live `steer_journal_order`, the session SSE seed
			// already delivers the journal-ordered tail — skip the duplicate eager
			// `GET /api/sessions/{id}/history?inline_ui=1` on cold mount and seed
			// `HistoryWindow` from the first live SSE frame instead.
			const skipInitialHistory =
				!forceHistory &&
				historyWindow.read === "unknown" &&
				steerJournalOrderDeclared(listStore.getState());
			const wantHistory = options?.history !== false && !skipInitialHistory;
			const held = sessions.getState().entries[sessionId];
			const hasCachedTail =
				held?.projection != null &&
				held.hydrated !== true &&
				sameProjectionOwner(held.owner ?? null, owner) &&
				held.projection.transcript.length > 0 &&
				historyWindow.read === "ok" &&
				!historyWindow.hasGap;
			const shouldReadHistory = wantHistory && (forceHistory || !hasCachedTail);
			if (!hasCachedTail) setLoading(true);
			const readHistory = shouldReadHistory
				? historyWindow.load(true)
				: Promise.resolve();
			const store = catalogueStore.getState();
			Promise.all([
				readHistory,
				store.fetchCommands(scope, endpoints, { force: forceCatalogue }),
				store.fetchModels(scope, endpoints, { force: forceCatalogue }),
			])
				.then(([, commandList, modelList]) => {
					if (cancelled) return;
					catalogueLoaded.current = commandList !== null && modelList !== null;
				})
				.finally(() => {
					if (!cancelled) setLoading(false);
				});
			return () => {
				cancelled = true;
			};
		};
		rereadRef.current = (options) => {
			void read(options);
		};
		const cancel = read();
		return cancel;
	}, [
		endpoints,
		sessionId,
		identity,
		catalogueScope,
		setLoading,
		historyWindow,
	]);

	/* ---------------------------------------------------------- the warm cache */
	useEffect(() => {
		// A computer cache is neither a source nor a destination for Cloud data.
		if (cloudMode || !hasSessionId(sessionId)) return;
		const scope = currentWarmScope();
		const existing = sessions.getState().entries[sessionId];
		if (
			scope === null ||
			(existing?.projection &&
				sameProjectionOwner(existing.owner ?? null, identity))
		)
			return;
		const owner = identity;
		let active = true;
		void warmCache.loadSession(scope, sessionId).then((cached) => {
			const latest = sessions.getState().entries[sessionId];
			if (
				!active ||
				cached === null ||
				currentWarmScope() !== scope ||
				!sameProjectionOwner(owner, currentIdentity.current) ||
				(latest?.projection && sameProjectionOwner(latest.owner ?? null, owner))
			)
				return;
			if (
				!sessions
					.getState()
					.hydrate(sessionId, cached.projection, owner, cached.savedAt)
			)
				return;
			ageOwner.current = owner;
			lastFrameAt.current = cached.savedAt;
			setAgeClearedOnResume(false);
		});
		return () => {
			active = false;
		};
	}, [cloudMode, identity, sessionId, setAgeClearedOnResume]);

	/* SAVE, on three moments and never per frame (frames arrive at up to 10/s and
	 * a save is one sealed write of up to 700 KB): going to the background, a
	 * turn ending (below, after the derivations), and leaving the conversation.
	 * Only a LIVE frame of this owner is saved — re-saving a hydrated one would
	 * stamp an old frame with a new `savedAt`. */
	const saveWarmFor = useCallback(
		(
			sid: string,
			owner: ProjectionOwner,
			scope: WarmScope | null = currentWarmScope(),
			immediate = false,
		) => {
			const held = sessions.getState().entries[sid];
			if (
				scope === null ||
				!held?.projection ||
				held.hydrated === true ||
				!sameProjectionOwner(held.owner ?? null, owner)
			)
				return;
			if (immediate) {
				void warmCache.saveSession(scope, sid, held.projection);
			} else if (typeof warmCache.scheduleSaveSession === "function") {
				warmCache.scheduleSaveSession(scope, sid, held.projection);
			} else {
				void warmCache.saveSession(scope, sid, held.projection);
			}
		},
		[],
	);
	saveWarmRef.current = (immediate = false) => {
		if (cloudMode) return;
		saveWarmFor(sessionId, identity, currentWarmScope(), immediate);
		if (immediate && typeof warmCache.flush === "function") {
			void warmCache.flush();
		}
	};
	useEffect(() => {
		if (!focused) return;
		const sid = sessionId;
		const owner = identity;
		/* The scope is captured HERE, with the owner, not read at cleanup (PR #246
		 * R5): on a route switch `beginRoute` publishes the new route's scope
		 * before this cleanup runs, so a cleanup-time read wrote the old route's
		 * transcript under the new route's key — breaking "only ever read back
		 * under the account and computer that wrote it". */
		const scope = cloudMode ? null : currentWarmScope();
		return () => {
			heldHistoryRead.current?.();
			heldHistoryRead.current = null;
			if (hasSessionId(sid)) saveWarmFor(sid, owner, scope, true);
		};
	}, [cloudMode, focused, sessionId, identity, saveWarmFor]);

	/* CATALOGUES FOLLOW THE CONFIG STREAM, not the AppState. A config frame
	 * that names any changed key re-reads commands and models; the seed frame
	 * every (re)connect sends names none and costs nothing
	 * (`catalogueRereadOnConfig`). */
	useEffect(() => {
		// Ensure config-stream invalidation stays attached across session unmounts
		// even when the provider root is mocked in isolation; deduplicated per store.
		attachCatalogueConfigInvalidation(configStore, catalogueRereadOnConfig);
		let seen = configStore.getState().frameCount;
		return configStore.subscribe((next) => {
			if (next.frameCount === seen) return;
			seen = next.frameCount;
			if (catalogueRereadOnConfig(next.changedKeys, next.resynced)) {
				catalogueStore.getState().invalidate(catalogueScope);
				rereadRef.current({ history: false, forceCatalogue: true });
			}
		});
	}, [catalogueScope]);

	/* ------------------------------------------------------------- derivations */
	// Ownership lives inside each `ProjectionStore` entry so remounting the same
	// `(revision, tunnelId, sessionId)` paints cached rows on frame 0 while a
	// different account/computer remains strictly hidden.
	const ownsProjection =
		(cloudMode ? cloudEndpoints !== null : route !== null) &&
		cachedEntry.projection !== null &&
		sameProjectionOwner(cachedEntry.owner ?? null, identity);
	const entry = ownsProjection
		? cachedEntry
		: readEntry({ entries: {} }, sessionId);
	const projection = entry.projection;
	/** The frame on screen is the warm cache's, not a live one. */
	const hydrated = entry.hydrated === true;
	const effectiveLastFrameAt =
		ownsProjection && !ageClearedOnResume ? (entry.lastFrameAt ?? null) : null;
	// Keep turn actions ready across focus return when the same-owner live
	// projection stayed continuously fed by an active lingering SSE stream.
	// Cold mounts, hydrated disk frames, expired/evicted streams, disconnects,
	// refused/signed-out routes, and owner switches remain gated.
	const routeLive = cloudMode
		? endpoints !== null && (error ?? null) == null
		: endpoints !== null &&
			source.reason === "ok" &&
			(error ?? providerConnection.lastError) == null;
	const turnActionsReady =
		focused &&
		routeLive &&
		ownsProjection &&
		!hydrated &&
		entry.connected &&
		!entry.awaitingSnapshot &&
		(acceptedVisit === visit ||
			acceptedVisitRef.current === visit ||
			sessionStreamPool.has(identity));
	const hasProjection = projection !== null;
	const canActOnVisit = useCallback(
		(mode: VisitMode = true) =>
			currentVisit.current === visit &&
			(turnActionsReady ||
				(mode === false && !hasProjection) ||
				/* An ended conversation's waking prompt needs a LIVE frame on a usable
				 * route for this screen's own projection, not the snapshot: `hydrated`
				 * (the warm cache) never qualifies, so a stale cached "ended" cannot
				 * misroute a send (`endedPromptSendable`). This deliberately drops
				 * `entry.connected` / `!awaitingSnapshot` (what `turnActionsReady`
				 * demands): a live-but-retained "ended" may be stale, and that is safe
				 * because the relay answers a prompt to a resumed turn with 422
				 * "already streaming", which `reconciledOp` replays as a steer under
				 * the SAME command id. */
				(mode === "ended-prompt" &&
					focused &&
					routeLive &&
					ownsProjection &&
					!hydrated)),
		[
			hasProjection,
			turnActionsReady,
			visit,
			focused,
			routeLive,
			ownsProjection,
			hydrated,
		],
	);
	if (ownsProjection) {
		if (hydrated) historyWindow.seedFromCache(projection);
		else historyWindow.accept(projection);
	}
	/* Turn end is a save moment: the conversation's shape just settled. A
	 * hydrated frame never counts as running, so it can neither trigger this nor
	 * offer the composer a "steer" for a turn that may long be over. */
	const running = !hydrated && projection !== null && turnRunning(projection);
	const wasRunning = useRef(false);
	useEffect(() => {
		if (wasRunning.current && !running) saveWarmRef.current();
		wasRunning.current = running;
	}, [running]);
	const entries = ownsProjection ? historyWindow.visibleRows : EMPTY_HISTORY;
	const olderRowClaim =
		historyWindow.read !== "ok" ||
		historyWindow.hasMore ||
		historyWindow.hasGap;

	/* The phone's link as the header dot reads it — computed once, here, so the
	 *  dot and the connection banner read the same facts (`healthLink`). */
	const link = healthLink({
		entryConnected: entry.connected,
		/* Set by any transport drop (`sse.ts`'s `stalled`/`closed` with
		 *  `lastEnd: "error"`, and the transient arm above), cleared only by the
		 *  next accepted frame — the relay's "outage until a fresh frame" rule.
		 *  A clean EOF (the lease rotation, C1) never sets it. */
		droppedSinceFrame: droppedGrace,
		reopenOverdue: facts.overdue,
		online: deviceOnline(),
		/* The SAME terminal error the banner reads (`error ?? providerConnection.
		 * lastError` below), not just this hook's own. A 401 or a gateway
		 * `authorization_refused` is recorded by the PROVIDER, so reading only
		 * `error` left the dot saying "Reconnecting — keeps trying" beside a
		 * banner naming the remedy, after the phone had stopped retrying (UX
		 * round 2, U4). */
		stoppedOnError:
			(cloudMode ? error : (error ?? providerConnection.lastError)) !== null,
		/* The loop's own end, so a terminal failure the provider never saw still
		 *  reads as stopped (QA round 3, Q10). */
		streamClosed: facts.state === "closed",
		/* The route's own refusal, which outlives the effect teardown that drops
		 *  the stream's terminal report (review round 4, N1). */
		routeRefused: !cloudMode && source.reason === "refused",
	});

	const connection = useMemo((): ConnectionView => {
		const healthDot = headerHealth(projection, link);
		const healthDotShown = healthDot !== null;
		const factsForView = {
			// Authentication failures belong to the provider even though this screen
			// correctly sent no request of its own. Pending admission is not refusal.
			phase: isRouteRefused({
				noRoute: cloudMode ? endpoints === null : source.reason === "no-route",
				error: cloudMode ? error : (error ?? providerConnection.lastError),
			})
				? ("refused" as const)
				: ("live" as const),
			stream: facts.state,
			lastEnd: facts.lastEnd,
			/* The graced drop — the dot's own input, so the two cannot disagree. */
			droppedSinceFrame: droppedGrace,
			reconnectExpired: facts.overdue,
			online: deviceOnline(),
			error: cloudMode ? error : (error ?? providerConnection.lastError),
			entry,
			/* The DOT's ended verdict (pid 0 included), not `projection.ended`
			 *  alone: a history rebuild is ended too, and a band saying "Not
			 *  answering" over it contradicted the grey dot (UX round 1, U6). */
			ended: healthDot === "ended",
			healthDotShown,
			stale: entry.connected && projection?.degraded === true,
			ageS:
				healthDotShown || effectiveLastFrameAt === null
					? null
					: Math.min(
							Math.max(
								0,
								Math.round((Date.now() - effectiveLastFrameAt) / 1000),
							),
							3600,
						),
			computerLabel:
				route?.mode === "radient" ? route.hostname : "this computer",
			computerLastSeenS: null,
			// The relay's own sentence only, never the runtime's prose: see
			// `relaySentence`, which is the one place that decides what a failure is
			// allowed to say.
			phaseDetail:
				(cloudMode ? null : snapshot.detail) ??
				(error === null ? null : (relaySentence(error) ?? null)),
			phaseSurface:
				(cloudMode ? null : snapshot.surface) ??
				(error === null ? null : error.surface),
		};
		return connectionView(factsForView);
	}, [
		error,
		source.reason,
		facts,
		entry,
		projection,
		link,
		/* The graced drop the banner's C2 now reads — without it the memo would
		 *  keep painting the previous outage state (QA round 3, Q11). */
		droppedGrace,
		effectiveLastFrameAt,
		route,
		providerConnection.lastError,
		snapshot.detail,
		snapshot.surface,
		cloudMode,
		endpoints,
	]);

	const loadFile = useCallback(
		(entryId: string, index: number) => {
			if (endpoints === null)
				return Promise.reject(new Error("Retained file source unavailable"));
			return endpoints.file(sessionId, entryId, index);
		},
		[endpoints, sessionId],
	);
	const loadImage = useCallback(
		async (entryId: string, index: number): Promise<string | null> => {
			if (endpoints === null) return null;
			return loadAttachments(endpoints, sessionId, entryId, index);
		},
		[endpoints, sessionId],
	);

	const loadInlineImage = useCallback(
		(src: string): Promise<ImageBytes> => {
			if (endpoints === null)
				return Promise.reject(new Error("no relay route"));
			return endpoints.inlineImage(sessionId, src);
		},
		[endpoints, sessionId],
	);

	const loadVideo = useCallback(
		async (entryId: string, index: number): Promise<string | null> => {
			if (endpoints === null) return null;
			return loadVideoSource(endpoints, sessionId, entryId, index);
		},
		[endpoints, sessionId],
	);

	const loadBridgeBody = useCallback(
		async (entryId: string): Promise<BridgeCardBody | null> => {
			if (endpoints === null) return null;
			try {
				return await endpoints.bridgeCardBody(sessionId, entryId);
			} catch {
				return null;
			}
		},
		[endpoints, sessionId],
	);

	// Bounded per-session side-map for lazily fetched tool details. Keeping
	// resolved details outside `projection-store` guarantees `projection.digest`
	// stays identical to the server's lazy-stripped frame across 60 s rotations.
	const entryDetailsCacheRef = useRef<{
		owner: ProjectionOwner;
		values: Map<string, TranscriptEntryDetails>;
		inFlight: Map<string, Promise<TranscriptEntryDetails | null>>;
	}>({
		owner: identity,
		values: new Map(),
		inFlight: new Map(),
	});
	if (!sameProjectionOwner(entryDetailsCacheRef.current.owner, identity)) {
		entryDetailsCacheRef.current = {
			owner: identity,
			values: new Map(),
			inFlight: new Map(),
		};
	}

	const loadEntryDetails = useCallback(
		async (entryId: string): Promise<TranscriptEntryDetails | null> => {
			const bucket = entryDetailsCacheRef.current;
			const cached = bucket.values.get(entryId);
			if (cached !== undefined) return cached;
			const pending = bucket.inFlight.get(entryId);
			if (pending !== undefined) return pending;
			if (endpoints === null) return null;
			const owner = identity;
			const work = endpoints
				.entryDetails(sessionId, entryId)
				.then((response) => {
					if (sameProjectionOwner(entryDetailsCacheRef.current.owner, owner)) {
						// Bound memory per session to 64 expanded entries (FIFO eviction).
						if (bucket.values.size >= 64) {
							const oldest = bucket.values.keys().next().value;
							if (oldest !== undefined) bucket.values.delete(oldest);
						}
						bucket.values.set(entryId, response.details);
					}
					return response.details;
				})
				.catch(() => null)
				.finally(() => {
					if (bucket.inFlight.get(entryId) === work) {
						bucket.inFlight.delete(entryId);
					}
				});
			bucket.inFlight.set(entryId, work);
			return work;
		},
		[endpoints, sessionId, identity],
	);

	const loadAgent = useCallback(
		async (jobId: string): Promise<SubagentDetail | null> => {
			if (endpoints === null) return null;
			try {
				return await endpoints.agentDetail(sessionId, jobId);
			} catch {
				return null;
			}
		},
		[endpoints, sessionId],
	);

	const loadAgentHistory = useMemo(
		() =>
			endpoints === null
				? null
				: (jobId: string, before?: string, signal?: AbortSignal) =>
						endpoints.agentHistory(sessionId, jobId, { before, signal }),
		[endpoints, sessionId],
	);

	/* ------------------------------------------------------- turn supplements */
	/* The projection's sibling map, re-read through its ONE reader at this trust
	 * boundary (the store keeps the frame as parsed; a beat whose anchor/state
	 * does not parse is dropped rather than rendered from a guess). ABSENT stays
	 * absent: the daemon emits the key only when it carries beats. */
	const supplements = useMemo(
		() => supplementsFromWire(projection?.supplements),
		[projection?.supplements],
	);

	const loadSupplementDocument = useCallback(
		async (digest: string): Promise<string> => {
			if (endpoints === null) throw new Error("no relay route");
			const { html } = await endpoints.supplementDocument(sessionId, digest);
			return html;
		},
		[endpoints, sessionId],
	);

	const loadSupplementFile = useCallback(
		(job: string, index: number): Promise<ImageBytes> => {
			if (endpoints === null) {
				return Promise.reject(new Error("no relay route"));
			}
			return endpoints.supplementFile(sessionId, job, index);
		},
		[endpoints, sessionId],
	);

	const loadSupplementSound = useCallback(
		(digest: string, signal?: AbortSignal): Promise<ImageBytes> => {
			if (endpoints === null) {
				return Promise.reject(new Error("no relay route"));
			}
			return endpoints.supplementSound(sessionId, digest, signal);
		},
		[endpoints, sessionId],
	);

	const supplementCommand = useCallback(
		async (
			op: "cancel" | "restart" | "steer",
			anchor: string,
			job: string,
			text?: string,
		): Promise<void> => {
			if (endpoints === null) throw new Error("no relay route");
			if (op === "cancel") {
				await endpoints.command(sessionId, {
					op: "supplement_cancel",
					anchor,
					job,
				});
				return;
			}
			if (op === "restart") {
				await endpoints.command(sessionId, {
					op: "supplement_restart",
					anchor,
					job,
				});
				return;
			}
			await endpoints.command(sessionId, {
				op: "supplement_steer",
				anchor,
				job,
				text: text ?? "",
			});
		},
		[endpoints, sessionId],
	);

	const reload = useCallback(() => {
		reconnectRef.current();
		rereadRef.current({
			history: true,
			forceHistory: true,
			forceCatalogue: true,
		});
	}, []);

	const streamingRowId = useMemo(() => {
		if (hydrated || projection?.streaming !== true) return null;
		const tail = entries[entries.length - 1];
		return tail ? tail.id : null;
	}, [hydrated, projection?.streaming, entries]);

	return {
		source,
		cloudRequests: cloud?.requests,
		content: sessionContent(
			source.reason,
			ownsProjection,
			error !== null || (!cloudMode && providerConnection.lastError !== null),
		),
		projection,
		entries,
		/* `turnRunning`, not the raw flag: the composer's op and the header's
		 *  "Working" must be one reading (see the predicate). `streamingRowId`
		 *  above stays on the raw flag — it marks where streamed TEXT lands. */
		streaming: running,
		streamingRowId,
		turnActionsReady,
		awaitingVisit: hasProjection && !turnActionsReady,
		attachmentVisit: focused ? visit : null,
		canActOnVisit,
		streamArrivalEpoch:
			ownsProjection && entry.connected && !entry.awaitingSnapshot
				? (entry.streamEpoch ?? null)
				: null,
		streamArrivalTail: projection?.transcript.at(-1) ?? null,
		hydrated,
		lastFrameAt: effectiveLastFrameAt,
		catalogueScope,
		connection,
		/** The session stream's own liveness, for the header's status dot
		 *  (`sessionHealth`: a down link reads "reconnecting", and every frame
		 *  reading below it is stale). `entry.connected`, not the route's phase —
		 *  a stale frame kept on screen still counts as a reading. */
		connected: entry.connected,
		link,
		commands: ownsProjection ? catalogue.commands.items : [],
		models: ownsProjection ? catalogue.models.items : [],
		loading: ownsProjection ? false : loading,
		olderThanLoaded: olderRowClaim,
		loadOlder,
		reloadHistory,
		retryHistory,
		// Only an older-page read is "loading earlier": a foreground refresh
		// re-reads the newest page and must not claim that (PR #207 D1).
		loadingOlder:
			historyWindow.loading && historyWindow.loadingScope === "older",
		/* A newest-page failure inside the resume window is held (one silent
		 * retry at the window's end, `holdResumeRead`); only what is left after
		 * that retry is shown. */
		historyError:
			historyErrorHeld && historyWindow.errorScope === "newest"
				? null
				: historyWindow.error,
		hasOlder: historyWindow.hasMore,
		olderFillReady: olderFillReady({
			read: historyWindow.read,
			loading: historyWindow.loading,
			hasMore: historyWindow.hasMore,
			olderState: historyWindow.olderState,
			frameRows: projection?.transcript.length ?? 0,
			frameHeadPinned: projection?.transcript_head_pinned,
			// Fill evidence only: the reader's cursor seeding keeps reading the
			// pin alone, so a compaction marker at row 0 is never detached.
			frameHasOlder: projection?.transcript_has_older,
		}),
		historyGap: historyWindow.gapNotice,
		healHistory,
		historyGapBefore: historyWindow.gapBefore,
		historyErrorScope: historyWindow.errorScope,
		// The shared route can be refused by its catalogue stream before this
		// session's stream reports an error. Publish the same typed failure the
		// banner already uses, so screen/composer facts cannot claim a healthy
		// session while authenticated readiness has correctly been withdrawn.
		error: cloudMode ? error : (error ?? providerConnection.lastError),
		loadImage,
		loadInlineImage,
		loadFile,
		loadVideo,
		loadBridgeBody,
		loadEntryDetails,
		loadAgent,
		loadAgentHistory,
		supplements,
		projectionPid: projection?.pid ?? 0,
		loadSupplementDocument,
		loadSupplementFile,
		loadSupplementSound,
		supplementCommand,
		reload,
	};
};

/** Exposed for the connection-state test: the window the `C3` rule is derived
 *  from, re-exported so a screen cannot quietly use a different one. */
export { KEEPALIVE_GRACE_S };

const EMPTY_HISTORY: TranscriptEntry[] = [];

/** A route switch must withdraw accepted state in the very next render, before
 * effects run. Tagging values also rejects late async completions (including a
 * prior reload's history/catalogue callbacks); clearing state in an effect would
 * briefly expose old rows and cannot stop a late promise from putting them back.
 * Keeping the same owner preserves useful history/drafts through auth expiry. */
function useSessionValue<T>(
	owner: ProjectionOwner,
	initial: T,
): [T, (action: T | ((previous: T) => T)) => void] {
	const seed = useRef(initial);
	const currentOwner = useRef(owner);
	currentOwner.current = owner;
	const [stored, setStored] = useState({ owner, value: initial });
	const setValue = useCallback(
		(action: T | ((previous: T) => T)) => {
			if (!sameProjectionOwner(owner, currentOwner.current)) return;
			setStored((previous) => {
				if (!sameProjectionOwner(owner, currentOwner.current)) return previous;
				const value = sameProjectionOwner(previous.owner, owner)
					? previous.value
					: seed.current;
				const next =
					typeof action === "function"
						? (action as (previous: T) => T)(value)
						: action;
				// Preserve React's normal no-op update bailout for this owner.
				if (
					sameProjectionOwner(previous.owner, owner) &&
					Object.is(previous.value, next)
				)
					return previous;
				return { owner, value: next };
			});
		},
		[owner],
	);
	return [
		sameProjectionOwner(stored.owner, owner) ? stored.value : seed.current,
		setValue,
	];
}
