import { randomUUID } from "node:crypto";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ModelEntry,
	ProjectionDeltaPayload,
	SessionProjection,
	SlashCommand,
	TranscriptEntry,
} from "@/contracts";
import {
	formatSessionAge,
	SessionAgeLabel,
} from "@/features/session/components/session-age-label";
import { findDocs } from "@/features/session/find";
import {
	type DisplayTranscriptEntry,
	LIVE_INLINE_UI,
} from "@/features/session/live-inline-ui";
import { visibleTranscriptEntries } from "@/features/session/projection";
import { catalogueRereadOnConfig } from "@/features/session/resume-plan";
import { sessions } from "@/features/session/runtime";
import {
	SSE_LINGER_MAX,
	SSE_LINGER_MS,
	sessionStreamPool,
} from "@/features/session/stream-linger";
import { useSessionRuntime } from "@/features/session/use-session";
import {
	applyStoredModel,
	useStoredModel,
} from "@/features/session/use-stored-model";
import { RelayEndpoints } from "@/relay/endpoints";
import { RelayHttpClient } from "@/relay/http";
import { decodeFrame } from "@/relay/sse";
import {
	attachCatalogueConfigInvalidation,
	CATALOGUE_TTL_MS,
	catalogueStore,
	createCatalogueStore,
} from "@/state/catalogue-store";
import { createConfigStore } from "@/state/config-store";
import { createProjectionStore } from "@/state/projection-store";
import { createWarmCache, type WarmScope } from "@/state/warm-cache";
import { installDomShim } from "@/testing/dom-shim";
import { fixtureBody } from "@/testing/fixture-relay";

const admission = vi.hoisted(() => ({
	relay: () => null as RelayEndpoints | null,
}));
const connState = vi.hoisted(() => ({
	route: { mode: "lan" as const, baseUrl: "https://relay.invalid" } as {
		mode: "lan";
		baseUrl: string;
	} | null,
	phase: "live" as
		| "live"
		| "signed-out"
		| "refused"
		| "minting"
		| "discovering",
	surface: "live" as "live" | "sign-in",
	revision: 1,
	tunnelId: null as string | null,
}));
const warmScopeState = vi.hoisted(() => ({
	current: { accountId: "acct-a", routeKey: "computer-a" } as WarmScope | null,
}));
const listCapabilities = vi.hoisted(() => ({
	current: { seed_digest: { available: true } } as Record<string, unknown>,
	liveFrameAt: null as number | null,
}));
const configListeners = vi.hoisted(
	() =>
		new Set<
			(next: {
				frameCount: number;
				changedKeys: string[];
				resynced: boolean;
			}) => void
		>(),
);
const configSnapshot = vi.hoisted(() => ({
	frameCount: 0,
	changedKeys: [] as string[],
	resynced: false,
}));
const appState = vi.hoisted(() => ({
	currentState: "active",
	listeners: new Set<(state: string) => void>(),
}));

vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({
		...admission,
		coldStartSettled: true,
		lastError: null,
	}),
	useConnectionState: (selector?: (s: typeof connState) => unknown) =>
		selector ? selector(connState) : connState,
	configStore: {
		getState: () => configSnapshot,
		subscribe: (
			listener: (next: typeof configSnapshot) => void,
		): (() => void) => {
			configListeners.add(listener);
			return () => configListeners.delete(listener);
		},
	},
	listStore: {
		getState: () => ({
			liveFrameAt: listCapabilities.liveFrameAt,
			capabilities: listCapabilities.current,
		}),
	},
	currentWarmScope: () => warmScopeState.current,
	useLocaleFrame: () => null,
}));
vi.mock("react-native", () => ({
	AppState: {
		get currentState() {
			return appState.currentState;
		},
		addEventListener: (_type: string, listener: (state: string) => void) => {
			appState.listeners.add(listener);
			return { remove: () => appState.listeners.delete(listener) };
		},
	},
	Platform: { OS: "web" },
	Text: ({ children, testID }: { children?: unknown; testID?: string }) =>
		createElement("span", { "data-testid": testID }, children as string),
}));
vi.mock("@/state/warm-sync", () => ({ warmSync: { view: () => () => {} } }));
vi.mock("@/features/session/warm-store", () => ({
	warmCache: {
		loadSession: async () => null,
		saveSession: async () => {},
	},
}));
vi.mock("expo-crypto", async () => ({
	randomUUID: (await import("node:crypto")).randomUUID,
}));

const BASE_PROJECTION = fixtureBody(
	"sse/sse-projection-live-idle.json",
) as SessionProjection;

const MODEL_A: ModelEntry = {
	selector: "example/model-a",
	provider: "example",
	model_id: "model-a",
	name: "Model A",
	efforts: ["low", "medium", "high"],
	connected: true,
};
const MODEL_B: ModelEntry = {
	selector: "example/model-b",
	provider: "example",
	model_id: "model-b",
	name: "Model B",
	efforts: ["low", "high"],
	connected: true,
};
const CMD_HELP: SlashCommand = {
	name: "help",
	description: "Show help",
	aliases: [],
	arguments: "none",
};

const projectionEvent = (
	sessionId: string,
	overrides: Partial<SessionProjection> = {},
) =>
	`event: projection\ndata: ${JSON.stringify({
		...BASE_PROJECTION,
		session_id: sessionId,
		...overrides,
	})}\n\n`;

const unchangedEvent = (payload: {
	digest: string;
	version?: number;
	activity_started_s?: number | null;
}) => `event: unchanged\ndata: ${JSON.stringify(payload)}\n\n`;

const EVENTS_PATH_RE = /^\/api\/sessions\/([^/]+)\/events$/;
const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createMockTransport(options?: {
	models?: () => Promise<{ models: ModelEntry[] }>;
	commands?: () => Promise<{ commands: SlashCommand[] }>;
	command?: (body: Record<string, unknown>) => Promise<Response>;
	history?: (before: string | null) => Promise<{
		entries: SessionProjection["transcript"];
		has_more: boolean;
		unavailable?: boolean;
	}>;
}) {
	const requests: { path: string; search: string; body?: unknown }[] = [];
	const streams: {
		sid: string;
		have: string | null;
		hasHaveParam: boolean;
		signal: AbortSignal | null | undefined;
		send: (chunk: string) => void;
		fail: () => void;
		close: () => void;
	}[] = [];
	const encoder = new TextEncoder();
	const fetchImpl: typeof fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		requests.push({ path: url.pathname, search: url.search, body });
		const match = EVENTS_PATH_RE.exec(url.pathname);
		if (match) {
			const sid = decodeURIComponent(match[1] ?? "");
			return new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						streams.push({
							sid,
							have: url.searchParams.get("have"),
							hasHaveParam: url.searchParams.has("have"),
							signal: init?.signal,
							send: (chunk) => controller.enqueue(encoder.encode(chunk)),
							fail: () => controller.error(new TypeError("dropped")),
							close: () => controller.close(),
						});
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			);
		}
		if (url.pathname.endsWith("/history")) {
			return Response.json(
				options?.history
					? await options.history(url.searchParams.get("before"))
					: { entries: BASE_PROJECTION.transcript, has_more: false },
			);
		}
		if (url.pathname === "/api/commands") {
			return Response.json(
				options?.commands ? await options.commands() : { commands: [CMD_HELP] },
			);
		}
		if (url.pathname === "/api/models") {
			return Response.json(
				options?.models
					? await options.models()
					: { models: [MODEL_A, MODEL_B] },
			);
		}
		if (url.pathname === "/api/sessions/resume") {
			return Response.json({ ok: true, session_id: "s-ended", pid: 42 });
		}
		if (url.pathname.endsWith("/command")) {
			if (options?.command) {
				return await options.command(body as Record<string, unknown>);
			}
			return Response.json({ ok: true, detail: "queued" });
		}
		return Response.json({}, { status: 404 });
	};
	const client = new RelayEndpoints(
		new RelayHttpClient({
			fetchImpl,
			baseUrl: "https://relay.invalid",
			auth: () => ({
				cookie: null,
				origin: "https://relay.invalid",
				credentials: "omit",
			}),
		}),
	);
	admission.relay = () => client;
	return { client, requests, streams };
}

const emitAppState = (state: string) =>
	act(async () => {
		appState.currentState = state;
		for (const listener of [...appState.listeners]) listener(state);
	});

const emitConfig = (changedKeys: string[], resynced = false) =>
	act(async () => {
		configSnapshot.frameCount += 1;
		configSnapshot.changedKeys = changedKeys;
		configSnapshot.resynced = resynced;
		for (const listener of [...configListeners]) listener(configSnapshot);
	});

afterEach(() => {
	sessionStreamPool.clearAll();
	sessions.getState().reset();
	catalogueStore.getState().reset();
	connState.route = { mode: "lan", baseUrl: "https://relay.invalid" };
	connState.phase = "live";
	connState.surface = "live";
	connState.revision = 1;
	connState.tunnelId = null;
	warmScopeState.current = { accountId: "acct-a", routeKey: "computer-a" };
	listCapabilities.current = { seed_digest: { available: true } };
	listCapabilities.liveFrameAt = null;
	configSnapshot.changedKeys = [];
	configSnapshot.resynced = false;
	appState.currentState = "active";
	appState.listeners.clear();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const noticeTypes = [
	"session_model_switch",
	"team_rederivation_notice",
	"job_result",
];
it.each(noticeTypes)("hides %s metadata in all reader paths", async (type) => {
	const sid = "internal-notice-visibility";
	const held = type === "job_result";
	const text = held
		? "[session warning] held when it arrived — no turn ran for it at that point"
		: "An operator can quote internal notice text.";
	const template = BASE_PROJECTION.transcript[0];
	if (!template) throw new Error("Expected a transcript row in the fixture");
	const quote: TranscriptEntry = {
		...template,
		id: "quote",
		kind: "user",
		text,
	};
	const legacy: TranscriptEntry = {
		...quote,
		id: "legacy-notice",
		kind: "notice",
		details: { custom_kind: type, ...(held && { severity: "warning" }) },
	};
	const live: TranscriptEntry = {
		...legacy,
		id: "live-notice",
		custom_type: type,
		details: held ? { severity: "warning", job_held: true } : {},
	};
	const audit: TranscriptEntry = {
		...quote,
		id: "audit",
		kind: "peer_message",
		text: "Model changed by a peer operator.",
		details: { sender: { conversation_name: "Operator" } },
	};
	const warm: SessionProjection = {
		...BASE_PROJECTION,
		session_id: sid,
		model_label: "Model A",
		digest: "warm-notice-digest",
		transcript: [legacy, quote],
	};
	sessions.getState().hydrate(sid, warm, {
		revision: 1,
		tunnelId: null,
		sessionId: sid,
	});
	listCapabilities.current = {
		seed_digest: { available: true },
		steer_journal_order: { available: true },
		projection_delta: { available: true },
	};
	listCapabilities.liveFrameAt = Date.now();
	const history = vi.fn(async () => ({
		entries: [{ ...live, id: "paged-notice" }, audit],
		has_more: false,
	}));
	const { streams, requests } = createMockTransport({ history });
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	let runtime!: ReturnType<typeof useSessionRuntime>;
	function Screen() {
		runtime = useSessionRuntime(sid, true);
		return null;
	}
	const rowIds = () =>
		visibleTranscriptEntries(runtime.entries).map(({ id }) => id);
	try {
		await act(async () => root.render(createElement(Screen)));
		expect(runtime.hydrated).toBe(true);
		expect(runtime.entries.map(({ id }) => id)).toEqual([legacy.id, quote.id]);
		expect(rowIds()).toEqual([quote.id]);
		expect(streams[0]?.have).toBe(warm.digest);
		expect(
			requests.find(({ path }) => path.endsWith("/events"))?.search,
		).toContain("delta=1");

		await act(async () =>
			streams[0]?.send(
				projectionEvent(sid, {
					transcript: [legacy, quote],
					transcript_has_older: true,
					version: 1,
				}),
			),
		);
		const delta: ProjectionDeltaPayload = {
			session_id: sid,
			base_version: 1,
			version: 2,
			digest: "live-notice-digest",
			meta: { model_label: "Model B" },
			transcript_ops: [{ op: "upsert", row: live }],
		};
		await act(async () =>
			streams[0]?.send(
				`event: projection_delta\ndata: ${JSON.stringify(delta)}\n\n`,
			),
		);
		expect(runtime.hydrated).toBe(false);
		expect(runtime.projection?.model_label).toBe("Model B");
		expect(runtime.entries).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: live.id })]),
		);
		expect(rowIds()).toEqual([quote.id]);

		await act(async () => runtime.loadOlder());
		// The relay's cursor may itself be hidden from the transcript.
		expect(history).toHaveBeenCalledExactlyOnceWith(legacy.id);
		expect(runtime.entries).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: "paged-notice" })]),
		);
		expect(rowIds()).toEqual([audit.id, quote.id]);
		expect(findDocs(runtime.entries).map(({ id }) => id)).toEqual([
			audit.id,
			quote.id,
		]);
		expect(runtime.projection?.digest).toBe(delta.digest);
	} finally {
		await act(async () => root.unmount());
		dom.dispose();
	}
});

it("canActOnVisit('ended-prompt') is false on a warm-cache frame and true once a live frame arrives (#549)", async () => {
	/* The invariant behind an ended session sending without its snapshot: a
	 * hydrated (cached) frame's "ended" can be minutes old, so it never unlocks a
	 * send; only a live frame does. */
	const sid = "ended-prompt-gate";
	sessions
		.getState()
		.hydrate(
			sid,
			{ ...BASE_PROJECTION, session_id: sid, digest: "warm-ended-digest" },
			{ revision: 1, tunnelId: null, sessionId: sid },
		);
	listCapabilities.current = { seed_digest: { available: true } };
	listCapabilities.liveFrameAt = Date.now();
	const { streams } = createMockTransport();
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	let runtime!: ReturnType<typeof useSessionRuntime>;
	function Screen() {
		runtime = useSessionRuntime(sid, true);
		return null;
	}
	try {
		await act(async () => root.render(createElement(Screen)));
		expect(runtime.hydrated).toBe(true);
		expect(runtime.awaitingVisit).toBe(true);
		expect(runtime.canActOnVisit("ended-prompt")).toBe(false);
		expect(runtime.canActOnVisit(true)).toBe(false);
		await act(async () =>
			streams[0]?.send(projectionEvent(sid, { version: 1 })),
		);
		expect(runtime.hydrated).toBe(false);
		expect(runtime.canActOnVisit("ended-prompt")).toBe(true);
	} finally {
		await act(async () => root.unmount());
		dom.dispose();
	}
});

describe("Slice 3A — owner-tagged ProjectionStore & instant remount", () => {
	it("renders cached live rows on frame 0 on same-owner remount and hides them on cross-account/computer switch", async () => {
		vi.useFakeTimers();
		const { streams } = createMockTransport();
		const sid = "owner-s1";
		const dom = installDomShim();
		let root = createRoot(dom.container as Element);
		let firstRender: {
			entries: number;
			content: string;
			loading: boolean;
		} | null = null;
		function Screen() {
			const rt = useSessionRuntime(sid, true);
			if (firstRender === null) {
				firstRender = {
					entries: rt.entries.length,
					content: rt.content,
					loading: rt.loading,
				};
			}
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			await act(async () =>
				streams[0]?.send(projectionEvent(sid, { digest: "aaa111" })),
			);
			expect(sessions.getState().entries[sid]?.owner).toEqual({
				revision: 1,
				tunnelId: null,
				sessionId: sid,
			});

			// Unmount and expire linger so ProjectionStore RAM ownership is tested alone.
			await act(async () => root.unmount());
			await act(async () => {
				await vi.advanceTimersByTimeAsync(SSE_LINGER_MS + 100);
			});

			// Same owner remount: non-blank transcript on frame 0 before SSE responds.
			firstRender = null;
			root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen)));
			expect(firstRender).toEqual({
				entries: BASE_PROJECTION.transcript.length,
				content: "transcript",
				loading: false,
			});

			// Cross-account switch (revision bump without store reset): hidden immediately!
			await act(async () => root.unmount());
			connState.revision = 2;
			firstRender = null;
			root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen)));
			expect(firstRender).toEqual({
				entries: 0,
				content: "loading",
				loading: true,
			});

			// Cross-computer switch (tunnelId change): also hidden immediately!
			await act(async () => root.unmount());
			connState.revision = 1;
			connState.tunnelId = "other-computer";
			firstRender = null;
			root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen)));
			expect(firstRender).toEqual({
				entries: 0,
				content: "loading",
				loading: true,
			});
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("hydrates over a foreign owner's stale frame and validates owner + digest on confirmUnchanged", () => {
		const store = createProjectionStore();
		const ownerA = { revision: 1, tunnelId: "mac-a", sessionId: "s1" };
		const ownerB = { revision: 2, tunnelId: "mac-b", sessionId: "s1" };
		const projA: SessionProjection = {
			...BASE_PROJECTION,
			session_id: "s1",
			version: 5,
			digest: "digest-a",
		};
		const projB: SessionProjection = {
			...BASE_PROJECTION,
			session_id: "s1",
			version: 1,
			digest: "digest-b",
		};

		store.getState().applyFrame("s1", projA, true, ownerA);
		// Same owner refuses to overwrite live RAM frame with warm cache.
		expect(store.getState().hydrate("s1", projB, ownerA, 1000)).toBe(false);
		// Foreign owner rejects confirmUnchanged.
		expect(
			store
				.getState()
				.confirmUnchanged(
					"s1",
					{ digest: "digest-a", version: 6 },
					true,
					ownerB,
				),
		).toBe(false);
		// Mismatched digest rejects confirmUnchanged.
		expect(
			store
				.getState()
				.confirmUnchanged("s1", { digest: "wrong", version: 6 }, true, ownerA),
		).toBe(false);
		// Matching owner + digest on a LIVE entry patches clock/version fields.
		expect(
			store
				.getState()
				.confirmUnchanged(
					"s1",
					{ digest: "digest-a", version: 9, activity_started_s: 42 },
					false,
					ownerA,
				),
		).toBe(true);
		expect(store.getState().entries.s1?.connected).toBe(true);
		expect(store.getState().entries.s1?.awaitingSnapshot).toBe(false);
		expect(store.getState().entries.s1?.projection?.version).toBe(9);
		expect(store.getState().entries.s1?.projection?.activity_started_s).toBe(
			42,
		);

		// Foreign owner CAN hydrate its own warm cache over ownerA's stale entry.
		expect(store.getState().hydrate("s1", projB, ownerB, 1234)).toBe(true);
		expect(store.getState().entries.s1?.owner).toEqual(ownerB);
		expect(store.getState().entries.s1?.hydrated).toBe(true);
		expect(store.getState().entries.s1?.lastFrameAt).toBe(1234);

		// Same-owner hydrated warm-cache entries WITH a matching digest promote
		// cleanly to live (`hydrated: false`) on `confirmUnchanged` (preserving
		// inline_ui + skipping full transcript download), while foreign owners
		// and mismatched digests are still rejected.
		expect(
			store
				.getState()
				.confirmUnchanged(
					"s1",
					{ digest: "digest-b", version: 9, activity_started_s: 42 },
					true,
					ownerA,
				),
		).toBe(false);
		expect(store.getState().entries.s1?.hydrated).toBe(true);
		expect(
			store
				.getState()
				.confirmUnchanged(
					"s1",
					{ digest: "digest-b", version: 9, activity_started_s: 42 },
					true,
					ownerB,
				),
		).toBe(true);
		expect(store.getState().entries.s1?.hydrated).toBe(false);
		expect(store.getState().entries.s1?.projection?.version).toBe(9);
		expect(store.getState().entries.s1?.projection?.activity_started_s).toBe(
			42,
		);
	});
});

describe("Slice 3A — ?have=<digest> seed elision & skip duplicate /history", () => {
	it("decodes event: unchanged and uses ?have=<digest> on reconnect, skipping duplicate /history", async () => {
		vi.useFakeTimers();
		const decoded = decodeFrame({
			event: "unchanged",
			data: JSON.stringify({ digest: "abc123", version: 7 }),
			receivedAt: 0,
		});
		expect(decoded).toEqual({
			kind: "unchanged",
			data: { digest: "abc123", version: 7 },
		});

		const { requests, streams } = createMockTransport();
		const sid = "have-s1";
		const dom = installDomShim();
		let root = createRoot(dom.container as Element);
		let latest!: ReturnType<typeof useSessionRuntime>;
		function Screen() {
			latest = useSessionRuntime(sid, true);
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			// Cold open opts into digest-stamped frames when seed_digest is advertised.
			expect(streams[0]?.hasHaveParam).toBe(true);
			expect(streams[0]?.have).toBe("");
			await act(async () =>
				streams[0]?.send(
					projectionEvent(sid, { digest: "0123456789abcdef", version: 3 }),
				),
			);
			const initialHistoryCount = requests.filter((r) =>
				r.path.endsWith("/history"),
			).length;
			expect(initialHistoryCount).toBe(1);

			// Unmount and let linger expire so revisit opens a fresh SSE stream.
			await act(async () => root.unmount());
			await act(async () => {
				await vi.advanceTimersByTimeAsync(SSE_LINGER_MS);
			});

			const beforeRevisit = requests.length;
			root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen)));
			const revisitReqs = requests.slice(beforeRevisit);
			// Only 1 request on post-linger revisit: SSE with ?have=<digest> (no /history, /models, /commands)!
			expect(revisitReqs).toHaveLength(1);
			expect(revisitReqs[0]?.path).toBe(`/api/sessions/${sid}/events`);
			expect(streams[1]?.have).toBe("0123456789abcdef");

			// Before unchanged arrives, turnActionsReady is false (stream was expired).
			expect(latest.turnActionsReady).toBe(false);
			await act(async () =>
				streams[1]?.send(
					unchangedEvent({ digest: "0123456789abcdef", version: 4 }),
				),
			);
			expect(latest.turnActionsReady).toBe(true);
			expect(latest.projection?.version).toBe(4);
			expect(latest.connection.id).toBeNull();

			// Keepalive after unchanged does NOT trigger missedSeed().
			await act(async () => streams[1]?.send(": keepalive\n\n"));
			expect(streams[1]?.signal?.aborted).toBe(false);

			// Explicit reload() forces /history + catalogue refresh and bypasses linger.
			const beforeReload = requests.length;
			await act(async () => latest.reload());
			const reloadPaths = requests.slice(beforeReload).map((r) => r.path);
			expect(reloadPaths).toContain(`/api/sessions/${sid}/history`);
			expect(reloadPaths).toContain("/api/commands");
			expect(reloadPaths).toContain("/api/models");
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("reopens without ?have= when event: unchanged digest mismatches local projection", async () => {
		vi.useFakeTimers();
		const { streams } = createMockTransport();
		const sid = "have-mismatch";
		const dom = installDomShim();
		let root = createRoot(dom.container as Element);
		let latest!: ReturnType<typeof useSessionRuntime>;
		function Screen() {
			latest = useSessionRuntime(sid, true);
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			await act(async () =>
				streams[0]?.send(projectionEvent(sid, { digest: "digest-old" })),
			);
			await act(async () => root.unmount());
			await act(async () => {
				await vi.advanceTimersByTimeAsync(SSE_LINGER_MS);
			});

			root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen)));
			expect(streams[1]?.have).toBe("digest-old");

			// Server responds with a different digest -> client immediately falls back without `have`.
			await act(async () =>
				streams[1]?.send(unchangedEvent({ digest: "digest-unexpected" })),
			);
			expect(streams[1]?.signal?.aborted).toBe(true);
			expect(streams).toHaveLength(3);
			expect(streams[2]?.hasHaveParam).toBe(false);
			await act(async () =>
				streams[2]?.send(
					projectionEvent(sid, { digest: "digest-fresh", activity: "synced" }),
				),
			);
			expect(latest.projection?.activity).toBe("synced");
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("omits ?have= on cold open for legacy daemons without seed_digest and still loads /history for empty tail", async () => {
		vi.useFakeTimers();
		listCapabilities.current = {};
		const { requests, streams } = createMockTransport();
		const sid = "legacy-empty";
		const dom = installDomShim();
		let root = createRoot(dom.container as Element);
		function Screen() {
			useSessionRuntime(sid, true);
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			expect(streams[0]?.hasHaveParam).toBe(false);
			// Empty transcript projection (reopened session shape).
			await act(async () =>
				streams[0]?.send(projectionEvent(sid, { transcript: [] })),
			);
			await act(async () => root.unmount());
			const before = requests.length;
			root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen)));
			expect(
				requests.slice(before).some((r) => r.path.endsWith("/history")),
			).toBe(true);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});
});

describe("Slice 3A — 10 s SSE blur linger, LRU cap 2 & warm turnActionsReady", () => {
	it("adopts a lingering stream within 10 s with 0 SSE handshakes, preserves turnActionsReady, and fences stale closures", async () => {
		vi.useFakeTimers();
		const { requests, streams } = createMockTransport();
		const sid = "linger-adopt";
		const dom = installDomShim();
		let root = createRoot(dom.container as Element);
		let latest!: ReturnType<typeof useSessionRuntime>;
		let frame0Ready = false;
		let capturedFrame0 = false;
		function Screen() {
			const rt = useSessionRuntime(sid, true);
			latest = rt;
			if (!capturedFrame0) {
				capturedFrame0 = true;
				frame0Ready = rt.turnActionsReady;
			}
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			await act(async () =>
				streams[0]?.send(projectionEvent(sid, { activity: "first" })),
			);
			expect(latest.turnActionsReady).toBe(true);
			const staleCanAct = latest.canActOnVisit;

			// Leave the screen (unmount). Stream stays open and applies live updates.
			await act(async () => root.unmount());
			expect(streams[0]?.signal?.aborted).toBe(false);
			expect(sessionStreamPool.size).toBe(1);
			await act(async () =>
				streams[0]?.send(
					projectionEvent(sid, {
						version: BASE_PROJECTION.version + 1,
						activity: "updated-while-parked",
					}),
				),
			);

			// Re-enter after 4 s (within 10 s linger window).
			await act(async () => {
				await vi.advanceTimersByTimeAsync(4_000);
			});
			const before = requests.length;
			capturedFrame0 = false;
			root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen)));

			expect(requests.slice(before)).toHaveLength(0);
			expect(streams).toHaveLength(1);
			expect(frame0Ready).toBe(true);
			expect(latest.turnActionsReady).toBe(true);
			expect(latest.projection?.activity).toBe("updated-while-parked");
			// Prior visit's captured callback stays fenced even though new visit is ready.
			expect(staleCanAct()).toBe(false);
			expect(latest.canActOnVisit()).toBe(true);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("evicts the oldest lingering stream once LRU cap (2) is exceeded and closes all on background/logout", async () => {
		vi.useFakeTimers();
		expect(SSE_LINGER_MAX).toBe(2);
		const { streams } = createMockTransport();
		const dom = installDomShim();
		function Screen({ sid }: { sid: string }) {
			useSessionRuntime(sid, true);
			return null;
		}
		const openAndLeave = async (sid: string, idx: number) => {
			const root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen, { sid })));
			await act(async () => streams[idx]?.send(projectionEvent(sid)));
			await act(async () => root.unmount());
		};
		try {
			await openAndLeave("lru-1", 0);
			await openAndLeave("lru-2", 1);
			expect(sessionStreamPool.size).toBe(2);
			expect(streams[0]?.signal?.aborted).toBe(false);
			expect(streams[1]?.signal?.aborted).toBe(false);

			// 3rd lingering stream evicts lru-1 (oldest).
			await openAndLeave("lru-3", 2);
			expect(sessionStreamPool.size).toBe(2);
			expect(streams[0]?.signal?.aborted).toBe(true);
			expect(streams[1]?.signal?.aborted).toBe(false);
			expect(streams[2]?.signal?.aborted).toBe(false);
			expect(sessions.getState().entries["lru-1"]?.connected).toBe(false);

			// App backgrounding closes remaining parked streams EVEN WITH NO SCREEN MOUNTED!
			await emitAppState("background");
			expect(sessionStreamPool.size).toBe(0);
			expect(streams[1]?.signal?.aborted).toBe(true);
			expect(streams[2]?.signal?.aborted).toBe(true);

			// Re-park one stream and verify logout/clearAll closes it immediately.
			appState.currentState = "active";
			await openAndLeave("lru-4", 3);
			expect(sessionStreamPool.size).toBe(1);
			sessionStreamPool.clearAll();
			expect(sessionStreamPool.size).toBe(0);
			expect(streams[3]?.signal?.aborted).toBe(true);
		} finally {
			dom.dispose();
		}
	});
});

describe("Slice 3A — shared commands/models catalogue store", () => {
	it("deduplicates concurrent /api/models between useSessionRuntime and useStoredModel and invalidates on config change", async () => {
		let modelFetches = 0;
		let commandFetches = 0;
		let version = 1;
		const { client } = createMockTransport({
			models: async () => {
				modelFetches += 1;
				return { models: version === 1 ? [MODEL_A] : [MODEL_A, MODEL_B] };
			},
			commands: async () => {
				commandFetches += 1;
				return { commands: [CMD_HELP] };
			},
		});
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		let storedModels: ModelEntry[] = [];
		function Screen() {
			const rt = useSessionRuntime("cat-s1", true);
			const sm = useStoredModel({
				client,
				sessionId: "cat-s1",
				scopeKey: rt.catalogueScope,
				enabled: true,
				ended: true,
			});
			storedModels = sm.models;
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			expect(modelFetches).toBe(1);
			expect(commandFetches).toBe(1);
			expect(storedModels).toEqual([MODEL_A]);

			// Config stream frame carrying a changed key triggers invalidation & fresh read.
			version = 2;
			await emitConfig(["model"]);
			expect(modelFetches).toBe(2);
			expect(commandFetches).toBe(2);
			expect(storedModels).toEqual([MODEL_A, MODEL_B]);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("enforces TTL expiry, scope isolation, and separate command/model force-reload generations", async () => {
		let clock = 1_000;
		const store = createCatalogueStore(() => clock);
		let slowModelsResolve!: (v: { models: ModelEntry[] }) => void;
		let cmdCalls = 0;
		let modelCalls = 0;
		const clientA = {
			commands: async () => {
				cmdCalls += 1;
				return { commands: [CMD_HELP] };
			},
			models: async () => {
				modelCalls += 1;
				return { models: [MODEL_A] };
			},
		};
		const [c1, m1] = await Promise.all([
			store.getState().fetchCommands("acct-a:c1", clientA, { force: true }),
			store.getState().fetchModels("acct-a:c1", clientA, { force: true }),
		]);
		expect(c1).toEqual([CMD_HELP]);
		expect(m1).toEqual([MODEL_A]);
		expect(cmdCalls).toBe(1);
		expect(modelCalls).toBe(1);

		// Within TTL: served from cache (0 fetches).
		clock += CATALOGUE_TTL_MS - 1;
		await store.getState().fetchModels("acct-a:c1", clientA);
		expect(modelCalls).toBe(1);

		// Past TTL: refetched.
		clock += 2;
		await store.getState().fetchModels("acct-a:c1", clientA);
		expect(modelCalls).toBe(2);

		// Late response from before invalidation is fenced and discarded.
		const slowClient = {
			models: () =>
				new Promise<{ models: ModelEntry[] }>((resolve) => {
					slowModelsResolve = resolve;
				}),
		};
		const stalePromise = store
			.getState()
			.fetchModels("acct-b:c2", slowClient, { force: true });
		store.getState().invalidate("acct-b:c2");
		slowModelsResolve({ models: [MODEL_B] });
		expect(await stalePromise).toBeNull();
		expect(store.getState().scopes["acct-b:c2"]?.models.items ?? []).toEqual(
			[],
		);
	});
});

describe("Slice 3A — defer_ok, combined set_model+effort & optimistic chip rollback", () => {
	it("sends defer_ok: true, updates optimistic chips immediately, reconciles on projection, and rolls back on RPC error", async () => {
		const deferred: {
			resolve: (r: Response) => void;
			body: Record<string, unknown>;
		}[] = [];
		const { client, requests } = createMockTransport({
			command: (body) =>
				new Promise<Response>((resolve) => {
					deferred.push({ resolve, body });
				}),
		});
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		let projection: SessionProjection = {
			...BASE_PROJECTION,
			session_id: "opt-1",
			version: 1,
			streaming: true,
			model_selector: MODEL_A.selector,
			model_label: MODEL_A.name,
			effort: "low",
		};
		let sm!: ReturnType<typeof useStoredModel>;
		function Screen({ proj }: { proj: SessionProjection }) {
			sm = useStoredModel({
				client,
				sessionId: "opt-1",
				enabled: false,
				ended: false,
				projection: proj,
			});
			return null;
		}
		try {
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);

			// 1. Optimistic model update before RPC settles + error rollback.
			let pFail!: Promise<void>;
			await act(async () => {
				pFail = sm.selectModel(MODEL_B).catch(() => {});
				await Promise.resolve();
			});
			expect(sm.optimisticModel).toEqual(MODEL_B);
			expect(requests.at(-1)?.body).toEqual({
				op: "set_model",
				provider: MODEL_B.provider,
				model_id: MODEL_B.model_id,
				defer_ok: true,
				request_id: expect.any(String),
			});
			await act(async () => {
				deferred
					.shift()
					?.resolve(Response.json({ error: "refused" }, { status: 409 }));
				await pFail;
			});
			expect(sm.optimisticModel).toBeNull();
			expect(sm.settingsError).toBe("model");

			// 2. Optimistic effort update + survives unrelated streaming frame + clears on match.
			let pEffort!: Promise<void>;
			await act(async () => {
				pEffort = sm.selectEffort("high", MODEL_A);
				await Promise.resolve();
			});
			expect(sm.optimisticEffort).toBe("high");
			expect(requests.at(-1)?.body).toEqual({
				op: "set_effort",
				effort: "high",
				defer_ok: true,
				request_id: expect.any(String),
			});
			await act(async () => {
				deferred
					.shift()
					?.resolve(Response.json({ ok: true, detail: "queued" }));
				await pEffort;
			});
			// Unrelated streaming token delta must NOT flicker optimistic chip away.
			projection = { ...projection, version: 2, streaming: true };
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);
			expect(sm.optimisticEffort).toBe("high");
			// Reconciling frame clears optimistic overlay cleanly.
			projection = {
				...projection,
				version: 3,
				streaming: false,
				effort: "high",
			};
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);
			expect(sm.optimisticEffort).toBeNull();

			// 3. Token fence: late failure of model request #1 does NOT revert newer request #2.
			let p1!: Promise<void>;
			let p2!: Promise<void>;
			await act(async () => {
				p1 = sm.selectModel(MODEL_B).catch(() => {});
				p2 = sm.selectModel(MODEL_A);
				await Promise.resolve();
			});
			expect(sm.optimisticModel).toEqual(MODEL_A);
			await act(async () => {
				deferred
					.shift()
					?.resolve(Response.json({ error: "stale error" }, { status: 409 }));
				await p1;
			});
			expect(sm.optimisticModel).toEqual(MODEL_A);
			await act(async () => {
				deferred
					.shift()
					?.resolve(Response.json({ ok: true, detail: "queued" }));
				await p2;
			});

			/* 4. Send's `beforeSend` (`prepare`) after a confirmed live switch must run
			 *  clean with no leftover notice state to clear, and issue no extra command. */
			projection = {
				...projection,
				version: 4,
				model_selector: MODEL_A.selector,
				model_label: MODEL_A.name,
			};
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);
			expect("settingsNotice" in sm).toBe(false);
			expect("clearSettingsNotice" in sm).toBe(false);
			const beforePrepareCount = requests.length;
			await act(async () => {
				await sm.prepare();
			});
			expect(requests.length).toBe(beforePrepareCount);
			expect(sm.settingsError).toBeNull();
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("collapses ended-session send with stored model+effort from 4 RTTs to 3", async () => {
		const { client, requests } = createMockTransport();
		await applyStoredModel(
			client,
			"s-ended",
			{ model: MODEL_A, effort: "high" },
			true,
		);
		await client.command("s-ended", {
			op: "prompt",
			command_id: randomUUID(),
			text: "go",
		});
		expect(requests).toHaveLength(3);
		expect(requests[0]?.path).toBe("/api/sessions/resume");
		expect(requests[1]?.body).toEqual({
			op: "set_model",
			provider: "example",
			model_id: "model-a",
			effort: "high",
		});
		expect((requests[2]?.body as { op?: string })?.op).toBe("prompt");
	});
});

describe("Slice 3A — isolated 1 Hz age ticker (zero idle screen re-renders)", () => {
	it("produces 0 useSessionRuntime host re-renders over 5 s while idle, while SessionAgeLabel ticks alone", async () => {
		vi.useFakeTimers();
		const start = 1_700_000_000_000;
		vi.setSystemTime(start);
		const { streams } = createMockTransport();
		const sid = "idle-zero-renders";
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		let parentRenders = 0;
		let latestLastFrameAt: number | null = null;
		let leafRenders = 0;
		let leafText = "";
		function Screen() {
			parentRenders += 1;
			const rt = useSessionRuntime(sid, true);
			latestLastFrameAt = rt.lastFrameAt;
			return createElement(SessionAgeLabel, {
				lastFrameAt: rt.lastFrameAt,
				testID: "age-leaf",
				formatText: (age) => {
					leafRenders += 1;
					leafText = age;
					return age;
				},
			});
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			await act(async () => streams[0]?.send(projectionEvent(sid)));
			expect(latestLastFrameAt).toBe(start);
			const settledParentRenders = parentRenders;
			const settledLeafRenders = leafRenders;

			for (let second = 1; second <= 5; second += 1) {
				await act(async () => {
					await vi.advanceTimersByTimeAsync(1_000);
				});
			}
			// Parent screen never re-rendered over 5 idle seconds!
			expect(parentRenders - settledParentRenders).toBe(0);
			// Isolated leaf ticked cleanly on its own 1 Hz interval!
			expect(leafRenders - settledLeafRenders).toBe(5);
			expect(leafText).toBe("5s");
			expect(formatSessionAge(start, start + 5_000)).toBe("5s");
			expect(formatSessionAge(start, start + 125_000)).toBe("2m");
			expect(formatSessionAge(start, start + 7_200_000)).toBe("1h");
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});
});

describe("Slice 3A — Wave 1 review regressions (B1, B2, M1–M4)", () => {
	it("B1: auth expiry / signed-out transition aborts live SSE without parking and flips turnActionsReady false", async () => {
		vi.useFakeTimers();
		const { streams } = createMockTransport();
		const sid = "b1-auth-expiry";
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		let latest!: ReturnType<typeof useSessionRuntime>;
		function Screen({ focused = true }: { focused?: boolean }) {
			latest = useSessionRuntime(sid, focused);
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			await act(async () =>
				streams[0]?.send(projectionEvent(sid, { activity: "before-expiry" })),
			);
			expect(latest.turnActionsReady).toBe(true);
			expect(sessions.getState().entries[sid]?.connected).toBe(true);

			// Phase flips to signed-out on the SAME revision + tunnelId (endpoints -> null).
			connState.phase = "signed-out";
			connState.surface = "sign-in";
			await act(async () => root.render(createElement(Screen)));

			expect(sessionStreamPool.size).toBe(0);
			expect(streams[0]?.signal?.aborted).toBe(true);
			expect(sessions.getState().entries[sid]?.connected).toBe(false);
			expect(latest.turnActionsReady).toBe(false);

			// Also verify a blurred parked stream is evicted when route becomes unusable.
			connState.phase = "live";
			connState.surface = "live";
			await act(async () =>
				root.render(createElement(Screen, { focused: true })),
			);
			await act(async () =>
				streams[1]?.send(
					projectionEvent(sid, {
						version: BASE_PROJECTION.version + 1,
						activity: "reconnected",
					}),
				),
			);
			await act(async () =>
				root.render(createElement(Screen, { focused: false })),
			);
			expect(sessionStreamPool.size).toBe(1);
			connState.phase = "refused";
			await act(async () =>
				root.render(createElement(Screen, { focused: false })),
			);
			expect(sessionStreamPool.size).toBe(0);
			expect(streams[1]?.signal?.aborted).toBe(true);
			expect(sessions.getState().entries[sid]?.connected).toBe(false);
			expect(latest.turnActionsReady).toBe(false);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("M1: beginRoute clearAll followed by parent unmount without re-rendering does not re-park the old route stream", async () => {
		vi.useFakeTimers();
		const { streams } = createMockTransport();
		const sid = "m1-route-switch";
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		function Child() {
			useSessionRuntime(sid, true);
			return null;
		}
		function Parent({ show }: { show: boolean }) {
			return show ? createElement(Child) : null;
		}
		try {
			await act(async () => root.render(createElement(Parent, { show: true })));
			await act(async () => streams[0]?.send(projectionEvent(sid)));
			expect(streams[0]?.signal?.aborted).toBe(false);

			// Simulate beginRoute(): clears pool & updates route state, then parent
			// immediately unmounts Child without ever re-rendering Child first.
			connState.revision = 2;
			connState.tunnelId = "computer-b";
			sessionStreamPool.clearAll();
			await act(async () =>
				root.render(createElement(Parent, { show: false })),
			);

			expect(sessionStreamPool.size).toBe(0);
			expect(streams[0]?.signal?.aborted).toBe(true);
			expect(sessions.getState().entries[sid]?.connected).toBe(false);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("keeps a frame's image_grid overlay across a projection_delta that removes inline_ui meta, then clears when the row text changes", async () => {
		const sid = "inline-ui-delta-retention";
		const template = BASE_PROJECTION.transcript.find(
			(entry) => entry.kind === "assistant",
		);
		if (!template) throw new Error("Expected an assistant row in the fixture");
		const answer: TranscriptEntry = {
			...template,
			id: "answer",
			kind: "assistant",
			text: "Fallback markdown",
		};
		const payload = {
			type: "image_grid",
			title: "Screenshots",
			images: [{ src: "/tmp/before.png", label: "Before" }],
		};
		const grid = { ...payload, columns: 2 };
		const card = { version: 1, text: "", widgets: [{ offset: 0, payload }] };
		const owner = { revision: 1, tunnelId: null, sessionId: sid };
		sessions.getState().hydrate(
			sid,
			{
				...BASE_PROJECTION,
				session_id: sid,
				digest: "inline-delta-digest",
				transcript: [answer],
			},
			owner,
		);
		listCapabilities.current = {
			seed_digest: { available: true },
			steer_journal_order: { available: true },
			projection_delta: { available: true },
		};
		listCapabilities.liveFrameAt = Date.now();
		const { streams } = createMockTransport();
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		let runtime!: ReturnType<typeof useSessionRuntime>;
		function Screen() {
			runtime = useSessionRuntime(sid, true);
			return null;
		}
		const overlay = () =>
			(
				runtime.entries.find((entry) => entry.id === "answer") as
					| DisplayTranscriptEntry
					| undefined
			)?.[LIVE_INLINE_UI];
		try {
			await act(async () => root.render(createElement(Screen)));
			await act(async () =>
				streams[0]?.send(
					projectionEvent(sid, {
						version: 1,
						transcript: [answer],
						inline_ui: { version: 1, messages: { answer: card } },
					}),
				),
			);
			expect(overlay()).toEqual([{ kind: "ui", value: grid }]);
			const removed: ProjectionDeltaPayload = {
				session_id: sid,
				base_version: 1,
				version: 2,
				remove_meta: ["inline_ui"],
			};
			await act(async () =>
				streams[0]?.send(
					`event: projection_delta\ndata: ${JSON.stringify(removed)}\n\n`,
				),
			);
			expect(overlay()).toEqual([{ kind: "ui", value: grid }]);
			const changed: ProjectionDeltaPayload = {
				session_id: sid,
				base_version: 2,
				version: 3,
				transcript_ops: [
					{ op: "upsert", row: { ...answer, text: "Edited by delta" } },
				],
			};
			await act(async () =>
				streams[0]?.send(
					`event: projection_delta\ndata: ${JSON.stringify(changed)}\n\n`,
				),
			);
			expect(runtime.entries.find((entry) => entry.id === "answer")?.text).toBe(
				"Edited by delta",
			);
			expect(overlay()).toBeUndefined();
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("M2: warmCache preserves digest + inline_ui (stripping version), hydrated frame sends ?have=, and confirmUnchanged rejects missing digest & older versions", async () => {
		const bag = new Map<string, string>();
		const cache = createWarmCache(
			{
				get: async (k) => bag.get(k) ?? null,
				set: async (k, v) => {
					bag.set(k, v);
				},
				remove: async (k) => {
					bag.delete(k);
				},
				keys: async () => [...bag.keys()],
			},
			{ now: () => 10_000 },
		);
		const scope: WarmScope = { accountId: "acct-a", routeKey: "computer-a" };
		const savedProj: SessionProjection = {
			...BASE_PROJECTION,
			session_id: "m2-warm",
			version: 12,
			digest: "digest-with-inline-ui",
			inline_ui: {
				"row-1": [{ id: "card-1", kind: "status", text: "ok" } as never],
			},
		};
		await cache.saveSession(scope, "m2-warm", savedProj);
		const reloaded = await cache.loadSession(scope, "m2-warm");
		expect(reloaded).not.toBeNull();
		expect(reloaded?.projection.inline_ui).toEqual(savedProj.inline_ui);
		expect(reloaded?.projection.digest).toBe("digest-with-inline-ui");
		expect(reloaded?.projection.version).toBe(0);

		// A same-owner hydrated entry carrying its preserved digest sends
		// `?have=<digest>` so an unchanged reopen promotes via `event: unchanged`
		// without re-downloading the full transcript.
		const owner = { revision: 1, tunnelId: null, sessionId: "m2-hydrated" };
		sessions.getState().hydrate(
			"m2-hydrated",
			{
				...BASE_PROJECTION,
				session_id: "m2-hydrated",
				digest: "warm-disk-digest",
			},
			owner,
			9_000,
		);
		const { requests, streams } = createMockTransport();
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		function Screen() {
			useSessionRuntime("m2-hydrated", true);
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			expect(streams[0]?.have).toBe("warm-disk-digest");
			expect(requests.some((r) => r.path.endsWith("/history"))).toBe(true);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}

		// confirmUnchanged rejects missing local digest AND older versions (dropped-older).
		const store = createProjectionStore();
		const projNoDigest: SessionProjection = {
			...BASE_PROJECTION,
			session_id: "s-no-digest",
			version: 10,
		};
		delete projNoDigest.digest;
		store.getState().applyFrame("s-no-digest", projNoDigest, true, {
			revision: 1,
			tunnelId: null,
			sessionId: "s-no-digest",
		});
		expect(
			store
				.getState()
				.confirmUnchanged(
					"s-no-digest",
					{ digest: "any-digest", version: 11 },
					false,
					{ revision: 1, tunnelId: null, sessionId: "s-no-digest" },
				),
		).toBe(false);

		const projLive: SessionProjection = {
			...BASE_PROJECTION,
			session_id: "s-ver",
			version: 50,
			digest: "same-digest",
		};
		const verOwner = { revision: 1, tunnelId: null, sessionId: "s-ver" };
		store.getState().applyFrame("s-ver", projLive, true, verOwner);
		expect(
			store
				.getState()
				.confirmUnchanged(
					"s-ver",
					{ digest: "same-digest", version: 40, activity_started_s: 1 },
					false,
					verOwner,
				),
		).toBe(false);
		expect(store.getState().entries["s-ver"]?.projection?.version).toBe(50);
		expect(store.getState().entries["s-ver"]?.droppedFrames).toBe(1);
	});

	it("B2: queued defer_ok keeps optimistic chip across unrelated idle repaints and reconciles via settings_results[kind]", async () => {
		const deferred: {
			resolve: (r: Response) => void;
			body: Record<string, unknown>;
		}[] = [];
		const { client } = createMockTransport({
			command: (body) =>
				new Promise<Response>((resolve) => {
					deferred.push({ resolve, body });
				}),
		});
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		let projection: SessionProjection = {
			...BASE_PROJECTION,
			session_id: "b2-defer",
			version: 1,
			streaming: true,
			model_selector: MODEL_A.selector,
			model_label: MODEL_A.name,
			effort: "low",
		};
		let sm!: ReturnType<typeof useStoredModel>;
		function Screen({ proj }: { proj: SessionProjection }) {
			sm = useStoredModel({
				client,
				sessionId: "b2-defer",
				enabled: false,
				ended: false,
				projection: proj,
			});
			return null;
		}
		try {
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);

			// 1. Queued model switch rejected later via settings_results.model.ok === false.
			let pModel!: Promise<void>;
			await act(async () => {
				pModel = sm.selectModel(MODEL_B);
				await Promise.resolve();
			});
			const req1 = deferred.shift();
			const modelReqId = req1?.body.request_id as string;
			expect(modelReqId).toMatch(UUID_RE);
			expect(req1?.body.defer_ok).toBe(true);
			await act(async () => {
				req1?.resolve(Response.json({ ok: true, detail: "queued" }));
				await pModel;
			});

			// Unrelated idle repaint before deferred execution must NOT revert chip!
			projection = { ...projection, version: 2, streaming: false };
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);
			expect(sm.optimisticModel).toEqual(MODEL_B);
			expect(sm.settingsError).toBeNull();

			// Foreign request_id in settings_results is ignored.
			projection = {
				...projection,
				version: 3,
				settings_results: {
					model: {
						request_id: "00000000-0000-0000-0000-000000000000",
						ok: false,
						code: "stale",
						message: "Stale failure",
					},
				},
			};
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);
			expect(sm.optimisticModel).toEqual(MODEL_B);
			expect(sm.settingsError).toBeNull();

			// Matching request_id failure rolls back chip AND surfaces settingsError.
			projection = {
				...projection,
				version: 4,
				settings_results: {
					model: {
						request_id: modelReqId,
						ok: false,
						code: "model_unavailable",
						message: "Provider offline",
					},
				},
			};
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);
			expect(sm.optimisticModel).toBeNull();
			expect(sm.settingsError).toBe("model");

			// 2. Matching request_id ok: true clears effort chip cleanly without error.
			let pEffort!: Promise<void>;
			await act(async () => {
				pEffort = sm.selectEffort("high", MODEL_A);
				await Promise.resolve();
			});
			const req2 = deferred.shift();
			const effortReqId = req2?.body.request_id as string;
			expect(effortReqId).toEqual(expect.any(String));
			await act(async () => {
				req2?.resolve(Response.json({ ok: true, detail: "queued" }));
				await pEffort;
			});
			projection = {
				...projection,
				version: 5,
				effort: "high",
				settings_results: {
					effort: { request_id: effortReqId, ok: true },
				},
			};
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);
			expect(sm.optimisticEffort).toBeNull();
			expect(sm.settingsError).toBeNull();

			// 3. Legacy synchronous 200 ack (detail !== "queued"): an idle version
			// bump that leaves the effort where it was proves NOTHING, so the
			// pending pick stays until the projection shows the requested effort
			// (or the confirmation window runs out) — never an early clear.
			let pLegacy!: Promise<void>;
			await act(async () => {
				pLegacy = sm.selectEffort("medium", MODEL_A);
				await Promise.resolve();
			});
			await act(async () => {
				deferred
					.shift()
					?.resolve(Response.json({ ok: true, detail: "accepted" }));
				await pLegacy;
			});
			expect(sm.optimisticEffort).toBe("medium");
			projection = {
				...projection,
				version: 6,
				streaming: false,
				effort: "high",
			};
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);
			expect(sm.optimisticEffort).toBe("medium");
			expect(sm.settingsError).toBeNull();
			// The projection now shows the picked rung: confirmed, cleared.
			projection = { ...projection, version: 7, effort: "medium" };
			await act(async () =>
				root.render(createElement(Screen, { proj: projection })),
			);
			expect(sm.optimisticEffort).toBeNull();
			expect(sm.settingsError).toBeNull();
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});

	it("M4: config frame while no session is mounted invalidates catalogueStore, and invalidate resets in-flight loading flag", async () => {
		// Part A: real ConfigStore invalidates catalogueStore even with 0 sessions mounted.
		const realConfig = createConfigStore();
		const detach = attachCatalogueConfigInvalidation(
			realConfig,
			catalogueRereadOnConfig,
		);
		let modelFetches = 0;
		const { client } = createMockTransport({
			models: async () => {
				modelFetches += 1;
				return { models: modelFetches === 1 ? [MODEL_A] : [MODEL_A, MODEL_B] };
			},
		});
		try {
			await catalogueStore.getState().fetchModels("scope-a", client);
			expect(modelFetches).toBe(1);
			realConfig.getState().applyFrame({
				changed_keys: ["models"],
				language: "en",
			} as never);
			await catalogueStore.getState().fetchModels("scope-a", client);
			expect(modelFetches).toBe(2);
		} finally {
			detach();
		}

		// Part B: unmount session, emit config frame while unmounted, reopen -> refetches.
		const dom = installDomShim();
		let root = createRoot(dom.container as Element);
		function Screen() {
			useSessionRuntime("m4-unmounted", true);
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			const countAfterFirstMount = modelFetches;
			await act(async () => root.unmount());
			await emitConfig(["models"]);
			root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen)));
			expect(modelFetches).toBe(countAfterFirstMount + 1);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}

		// Part C: invalidate(scope) during in-flight fetch resets loading to false immediately
		// and keeps it false when the fenced promise settles.
		const store = createCatalogueStore();
		let resolveCmds!: (v: { commands: SlashCommand[] }) => void;
		const pending = store.getState().fetchCommands(
			"scope-b",
			{
				commands: () =>
					new Promise<{ commands: SlashCommand[] }>((resolve) => {
						resolveCmds = resolve;
					}),
			},
			{ force: true },
		);
		expect(store.getState().scopes["scope-b"]?.commands.loading).toBe(true);
		store.getState().invalidate("scope-b");
		expect(store.getState().scopes["scope-b"]?.commands.loading).toBe(false);
		resolveCmds({ commands: [CMD_HELP] });
		expect(await pending).toBeNull();
		expect(store.getState().scopes["scope-b"]?.commands.loading).toBe(false);
	});

	it("M3: post-linger remount retains HistoryWindow (read=ok, older state, 0 /history) and detects disjoint gap + auto-heals", async () => {
		vi.useFakeTimers();
		const historyCalls: (string | null)[] = [];
		const baseUser = BASE_PROJECTION.transcript.find((r) => r.kind === "user");
		const baseAssistant = BASE_PROJECTION.transcript.find(
			(r) => r.kind === "assistant",
		);
		if (!baseUser || !baseAssistant) {
			throw new Error("Fixture transcript missing user/assistant rows");
		}
		const initialRows: SessionProjection["transcript"] = [
			{ ...baseUser, id: "old-msg-1" },
			{ ...baseAssistant, id: "old-msg-2" },
		];
		const disjointRows: SessionProjection["transcript"] = [
			{ ...baseUser, id: "new-msg-101" },
			{ ...baseAssistant, id: "new-msg-102" },
		];
		const { streams } = createMockTransport({
			history: async (before) => {
				historyCalls.push(before);
				if (before === null) {
					return { entries: initialRows, has_more: true };
				}
				if (before === "old-msg-1") {
					return { entries: [], has_more: false };
				}
				// Unbridgeable history response so the gap notice remains surfaced.
				return { entries: [], has_more: false, unavailable: true };
			},
		});
		const sid = "m3-disjoint";
		const dom = installDomShim();
		let root = createRoot(dom.container as Element);
		let latest!: ReturnType<typeof useSessionRuntime>;
		function Screen() {
			latest = useSessionRuntime(sid, true);
			return null;
		}
		try {
			await act(async () => root.render(createElement(Screen)));
			await act(async () =>
				streams[0]?.send(
					projectionEvent(sid, {
						version: 10,
						digest: "d-old",
						transcript: initialRows,
						transcript_has_older: false,
						transcript_head_pinned: false,
					}),
				),
			);
			expect(historyCalls).toEqual([null]);
			await act(async () => {
				await latest.loadOlder();
			});
			expect(historyCalls).toEqual([null, "old-msg-1"]);
			expect(latest.hasOlder).toBe(false);
			const initialOlderClaim = latest.olderThanLoaded;

			// Unmount and let 10 s linger expire.
			await act(async () => root.unmount());
			await act(async () => {
				await vi.advanceTimersByTimeAsync(SSE_LINGER_MS + 100);
			});

			// Remount: retained HistoryWindow preserves hasOlder/olderThanLoaded with 0 /history calls.
			root = createRoot(dom.container as Element);
			await act(async () => root.render(createElement(Screen)));
			expect(historyCalls).toEqual([null, "old-msg-1"]);
			expect(latest.hasOlder).toBe(false);
			expect(latest.olderThanLoaded).toBe(initialOlderClaim);

			// Disjoint newer v200 projection triggers flagDisjoint -> auto-heal before=new-msg-101.
			await act(async () => {
				streams[1]?.send(
					projectionEvent(sid, {
						version: 200,
						digest: "d-new",
						transcript: disjointRows,
					}),
				);
				await Promise.resolve();
				await Promise.resolve();
			});
			expect(historyCalls).toContain("new-msg-101");
			expect(latest.historyGap).toBe("ready");
			expect(latest.historyGapBefore).toBe("new-msg-101");
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});
});
