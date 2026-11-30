import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRelayClient } from "@/connection/client-factory";
import { TunnelSessionError } from "@/connection/tunnel-session";
import { tunnelSessionRelayError } from "@/features/auth/refusal";
import * as startTargets from "@/features/home/start-targets";
import {
	deviceStore,
	readDraft,
	writeDraft,
} from "@/features/session/device-storage";
import { OUTBOX_POLICY } from "@/features/session/outbox";
import {
	RelayEndpoints,
	START_ATTEMPT_TIMEOUT_MS,
	type StartSessionRequest,
	type StartupRequest,
} from "@/relay/endpoints";
import { RelayHttpClient } from "@/relay/http";
import {
	memoryEnvelopeStore,
	RetryEnvelopeStore,
} from "@/relay/retry-envelope";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import type { StartupRecord } from "./startup-coordinator";
import { STARTUP_PREFIX, startupDeviceStore } from "./startup-device-store";
import { startupForSession } from "./startup-runtime";
import { useStartup } from "./use-startup";

// Mount the production hook with the real startup adapter and ordinary writer.
// Navigation, auth, and the storage/relay host primitives are fixture seams.
let scope = "";
let generation = 0;
let sequence = 0;
let auth: { scope: string; revision: number } | null = null;
let focus = true;
let appState = "active";
const platform = vi.hoisted(() => ({ os: "web" as "web" | "ios" }));
let nativeStage: ((key: string) => Promise<void>) | undefined;
const focuses = new Set<() => void>();
const states = new Set<(state: string) => void>();
const authorizations = new Set<() => void>();
const bytes = new Map<string, string>();
const start = vi.fn(
	async (_request: StartupRequest, beforeFetch?: () => void) => {
		beforeFetch?.();
		throw new Error("response not observed");
	},
);
const send = vi.fn(async () => undefined);
const legacy = { startSession: start } as unknown as RelayEndpoints;
let client: RelayEndpoints = legacy;
let sendPort:
	| typeof import("@/relay/send-command").sendPersistedCommand
	| null = null;
let envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
const folder = { cwd: "/fixture" };
const sid = "aa1122334455";
const localId = "00000000-0000-4000-8000-000000000900";
const image = { mime_type: "image/png" as const, data_b64: "iVBORw0KGgo=" };
const message = {
	op: "prompt" as const,
	command_id: "00000000-0000-4000-8000-000000000901",
	text: "held text",
	images: [image],
};
const keyFor = (...parts: string[]) => JSON.stringify([scope, ...parts]);
const stored = (key: string) => bytes.get(STARTUP_PREFIX + key);

vi.mock("react-native", () => ({
	Platform: {
		get OS() {
			return platform.os;
		},
	},
	AppState: {
		get currentState() {
			return appState;
		},
		addEventListener: (_event: string, listener: (state: string) => void) => {
			states.add(listener);
			return { remove: () => states.delete(listener) };
		},
	},
}));
vi.mock("expo-router", () => ({
	useFocusEffect: (effect: () => (() => void) | undefined) => {
		useEffect(() => {
			let cleanup: (() => void) | undefined;
			const update = () => {
				cleanup?.();
				cleanup = focus ? effect() : undefined;
			};
			focuses.add(update);
			update();
			return () => {
				focuses.delete(update);
				cleanup?.();
			};
		}, [effect]);
	},
}));
vi.mock("expo-crypto", () => ({
	randomUUID: () =>
		`00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
}));
vi.mock("@/connection/startup-authorization", () => ({
	getStartupAuthorization: () => auth,
	registerStartupAuthorizationCleanup: () => () => undefined,
	subscribeStartupAuthorization: (fn: () => void) => {
		authorizations.add(fn);
		return () => authorizations.delete(fn);
	},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({ relay: () => client }),
}));
vi.mock("@/features/session/native-private-store", () => ({
	nativePrivateStore: (family: string) => ({
		get: async (key: string) => bytes.get(`${family}/${key}`) ?? null,
		set: async (key: string, value: string) => {
			if (family === "startup") await nativeStage?.(key);
			bytes.set(`${family}/${key}`, value);
		},
	}),
}));
vi.mock("@/features/session/draft-recovery", () => ({
	registerRetiringDraftCheckpoint: () => () => undefined,
	subscribeDraftRecovery: () => () => undefined,
	getDraftRecoveryRevision: () => 0,
	getDraftRecoveryAuthority: () => null,
	readRecoveryDraft: async () => null,
	discardRecoveryDraft: async () => undefined,
	writeRecoveryDraft: async () => undefined,
}));
vi.mock("@/features/session/envelope-store", () => ({
	envelopeStoreFor: () => envelopes,
}));
vi.mock("@/relay/send-command", async (actual) => ({
	...(await actual<typeof import("@/relay/send-command")>()),
	sendPersistedCommand: (input: Parameters<NonNullable<typeof sendPort>>[0]) =>
		sendPort ? sendPort(input) : send(),
}));

let root: ReturnType<typeof createRoot>;
let latest: ReturnType<typeof useStartup>;
let dom: DomShim;
function Mounted({
	selection,
	sessionId,
}: {
	selection: StartSessionRequest | null;
	sessionId?: string;
}) {
	latest = useStartup(selection, sessionId);
	return null;
}
async function render(
	selection: StartSessionRequest | null,
	sessionId?: string,
) {
	await act(async () =>
		root.render(createElement(Mounted, { selection, sessionId })),
	);
}
function setFocus(next: boolean) {
	focus = next;
	for (const fn of focuses) fn();
}
function setState(next: string) {
	appState = next;
	for (const fn of states) fn(next);
}
function heldRead(key: string) {
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const read = startupDeviceStore.get.bind(startupDeviceStore);
	vi.spyOn(startupDeviceStore, "get").mockImplementation(async (id) => {
		if (id === key) {
			entered.resolve();
			await release.promise;
		}
		return read(id);
	});
	return { entered: entered.promise, release: () => release.resolve() };
}
async function seedExact(
	index: "session" | "adopted" | "active",
	phase: "ready" | "blocked" = "ready",
) {
	const key = keyFor(localId);
	const record: StartupRecord = {
		version: 1,
		scope: key,
		phase,
		sessionId: sid,
		selection: folder,
		draft: { text: "next draft", images: [image] },
		queue: [message],
	};
	const original = JSON.stringify(record);
	await startupDeviceStore.set(key, original);
	await (index === "active"
		? startupDeviceStore.set(keyFor("active"), localId)
		: startupDeviceStore.set(keyFor(index, sid), key));
	return { key, original };
}

beforeEach(() => {
	scope = `visit-${++generation}`;
	auth = { scope, revision: 1 };
	focus = true;
	appState = "active";
	platform.os = "web";
	nativeStage = undefined;
	bytes.clear();
	start.mockClear();
	send.mockClear();
	client = legacy;
	sendPort = null;
	envelopes = new RetryEnvelopeStore({ store: memoryEnvelopeStore() });
	// A live legacy capability frame, not an unverified connection. Shipped
	// main predates the capability register; both runs use the same legacy relay.
	if (
		"noteDurableStart" in startTargets &&
		typeof startTargets.noteDurableStart === "function"
	)
		startTargets.noteDurableStart(client, {});
	dom = installDomShim();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => bytes.get(key) ?? null,
		setItem: (key: string, value: string) => bytes.set(key, value),
		removeItem: (key: string) => bytes.delete(key),
	});
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	dom.dispose();
});

describe("startup visit authority", () => {
	it.each(["app state", "focus"])(
		"R6-1: a refused New allows fresh Restore after a %s round trip",
		async (lifecycle) => {
			await render(folder);
			const owner = latest.coordinator;
			expect(owner).not.toBeNull();
			await act(async () => {
				latest.setText(message.text);
				latest.setImages([image]);
				latest.send();
				await owner?.quiesce();
			});
			expect(start).toHaveBeenCalledOnce();
			const pointer = stored(keyFor("active")) ?? "";
			const checkpoint = stored(keyFor(pointer));
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const set = startupDeviceStore.set.bind(startupDeviceStore);
			vi.spyOn(startupDeviceStore, "set").mockImplementation(
				async (key, value) => {
					if (key === keyFor("active") && value !== pointer) {
						entered.resolve();
						await release.promise;
						throw new Error("pointer refused");
					}
					return set(key, value);
				},
			);
			await act(async () => {
				const rejected = expect(latest.newConversation()).rejects.toThrow(
					"pointer refused",
				);
				await entered.promise;
				if (lifecycle === "focus") {
					setFocus(false);
					setFocus(true);
				} else {
					setState("background");
					setState("active");
				}
				release.resolve();
				await rejected;
			});
			expect(stored(keyFor("active"))).toBe(pointer);
			expect(stored(keyFor(pointer))).toBe(checkpoint);
			expect(latest.coordinator).toBe(owner);
			await act(async () =>
				expect(await latest.restoreQueueToDraft()).toBe(true),
			);
			expect(latest.snapshot.draft).toEqual({
				text: message.text,
				images: [image],
			});
			expect(start).toHaveBeenCalledOnce();
			expect(send).not.toHaveBeenCalled();
		},
	);

	it("R6-1: a later refused New cannot roll back an earlier pointer commit", async () => {
		await render(folder);
		const original = latest.coordinator;
		expect(original).not.toBeNull();
		await act(async () => {
			latest.setText(message.text);
			latest.setImages([image]);
			latest.send();
		});
		await act(async () => original?.quiesce());
		const pointer = stored(keyFor("active")) ?? "";
		const checkpoint = stored(keyFor(pointer));
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const set = startupDeviceStore.set.bind(startupDeviceStore);
		let committed: string | undefined;
		vi.spyOn(startupDeviceStore, "set").mockImplementation(
			async (key, value) => {
				if (key !== keyFor("active")) return set(key, value);
				entered.resolve();
				await release.promise;
				await set(key, value);
				committed = value;
			},
		);
		const get = startupDeviceStore.get.bind(startupDeviceStore);
		let failNextRead = false;
		vi.spyOn(startupDeviceStore, "get").mockImplementation(async (key) => {
			if (key === keyFor("active") && failNextRead && committed !== undefined) {
				failNextRead = false;
				throw new Error("second New refused");
			}
			return get(key);
		});
		await act(async () => {
			const requestNew = latest.newConversation;
			const first = requestNew();
			await entered.promise;
			failNextRead = true;
			const second = expect(requestNew()).rejects.toThrow("second New refused");
			release.resolve();
			await Promise.all([first, second]);
		});
		expect(committed).toBeDefined();
		expect(committed).not.toBe(pointer);
		expect(stored(keyFor("active"))).toBe(committed);
		expect(stored(keyFor(pointer))).toBe(checkpoint);
		expect(latest.snapshot.scope).toBe(keyFor(committed ?? ""));
		expect(latest.snapshot.queue).toEqual([]);
		expect(start).toHaveBeenCalledOnce();
		const current = latest.coordinator;
		await act(async () => {
			latest.setText("only the selected editor can send");
			latest.send();
		});
		await act(async () => current?.quiesce());
		expect(start).toHaveBeenCalledTimes(2);
	});

	it("R6-2: a detached Home lookup cannot kick the durable FIFO when a folder arrives", async () => {
		await render(null);
		const owner = latest.coordinator;
		expect(owner).not.toBeNull();
		await act(async () => {
			latest.setText(message.text);
			latest.setImages([image]);
			latest.send();
			await owner?.quiesce();
			setFocus(false);
		});
		expect(latest.snapshot.queue).toMatchObject([
			{ text: message.text, images: [image] },
		]);
		const gate = heldRead(keyFor("active"));
		await act(async () => {
			setFocus(true);
			await gate.entered;
			setFocus(false);
			gate.release();
		});
		await render(folder);
		await act(async () => owner?.quiesce());
		expect(start).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
		await act(async () => setFocus(true));
		await act(async () => owner?.quiesce());
		expect(start).toHaveBeenCalledOnce();
	});

	it("R6-3: cold exact open finds the released active-only v1 SID without changing its bytes", async () => {
		const { key, original } = await seedExact("active");
		const exact = await startupForSession({ scope, revision: 1 }, client, sid);
		expect(exact?.snapshot()).toMatchObject({
			sessionId: sid,
			queue: [message],
			draft: { text: "next draft", images: [image] },
		});
		expect(stored(key)).toBe(original);
		expect(stored(keyFor("active"))).toBe(localId);
		expect(start).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it("R1-4: the released active-only SID can open while its own native edit is saving", async () => {
		platform.os = "ios";
		// A blocked v1 FIFO requires an explicit retry: foreground Home should
		// not empty it before the test can navigate to the exact editor.
		const { key } = await seedExact("active", "blocked");
		await render(folder);
		const owner = latest.coordinator;
		expect(owner).not.toBeNull();
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		nativeStage = async (id) => {
			if (id !== key) return;
			entered.resolve();
			await release.promise;
		};
		try {
			await act(async () => {
				latest.setText("still mine after reopen");
				await entered.promise;
			});
			await render(null, sid);
			expect(latest.coordinator).toBe(owner);
			expect(latest.snapshot.queue).toEqual([message]);
		} finally {
			await act(async () => {
				release.resolve();
				await owner?.quiesce();
			});
		}
		expect(latest.coordinator).toBe(owner);
		expect(latest.snapshot.queue).toEqual([message]);
		expect(latest.snapshot.draft).toEqual({
			text: "still mine after reopen",
			images: [image],
		});
		expect(await startupDeviceStore.get(keyFor("active"))).toBe(localId);
		expect(start).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it("R1-5: drawer New on inactive Home rotates once on foreground without sending", async () => {
		await render(folder);
		const owner = latest.coordinator;
		await act(async () => {
			latest.setText(message.text);
			latest.setImages([image]);
			latest.send();
			await owner?.quiesce();
		});
		const held = owner?.snapshot().queue;
		const pointer = stored(keyFor("active")) ?? "";
		const checkpoint = stored(keyFor(pointer));
		let opening: Promise<void> | undefined;
		await act(async () => {
			setState("inactive");
			opening = latest.newConversation();
			latest.retry();
		});
		expect(stored(keyFor("active"))).toBe(pointer);
		expect(start).toHaveBeenCalledOnce();
		await act(async () => {
			setState("active");
			await opening;
		});
		expect(stored(keyFor("active"))).not.toBe(pointer);
		expect(latest.coordinator).not.toBe(owner);
		expect(latest.snapshot.queue).toEqual([]);
		expect(owner?.snapshot().queue).toEqual(held);
		expect(stored(keyFor(pointer))).toBe(checkpoint);
		expect(start).toHaveBeenCalledOnce();
		expect(send).not.toHaveBeenCalled();
	});

	it("R6-3: a locator without an exact owning record cannot activate a FIFO", async () => {
		const { key } = await seedExact("adopted");
		const prior = JSON.parse(stored(key) ?? "null") as StartupRecord;
		const unrelatedBytes = JSON.stringify({
			...prior,
			sessionId: "aa0000000000",
		});
		await startupDeviceStore.set(key, unrelatedBytes);
		await render(null, sid);
		await act(async () => latest.coordinator?.quiesce());
		expect(latest.coordinator).toBeNull();
		expect(stored(key)).toBe(unrelatedBytes);
		expect(start).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it("R5: indexed B never joins a pending or refused active A lookup", async () => {
		const { key, original } = await seedExact("session");
		const unrelatedId = "00000000-0000-4000-8000-000000000902";
		await startupDeviceStore.set(keyFor("active"), unrelatedId);
		const pointer = keyFor("active");
		const refusal = "A's pending commit refused";
		const result = async () => {
			const b = await startupForSession({ scope, revision: 1 }, client, sid);
			expect(b?.snapshot().queue).toEqual([message]);
			expect(stored(key)).toBe(original);
		};
		platform.os = "ios";
		await startupDeviceStore.set(pointer, unrelatedId);
		await startupDeviceStore.set(key, original);
		await startupDeviceStore.set(keyFor("session", sid), key);
		for (const a of [pointer, keyFor(unrelatedId)]) {
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			nativeStage = async (id) => {
				if (id !== a) return;
				entered.resolve();
				await release.promise;
				throw new Error(refusal);
			};
			const refused = expect(
				startupDeviceStore.set(a, "refusing bytes"),
			).rejects.toThrow(refusal);
			try {
				await entered.promise;
				await result();
				expect(
					await startupForSession(
						{ scope, revision: 1 },
						client,
						"aa0000000000",
					),
				).toBeNull();
			} finally {
				release.resolve();
				await refused;
			}
		}
		nativeStage = undefined;
		const foreign = "scope-other-account";
		await startupDeviceStore.set(
			keyFor("adopted", sid),
			JSON.stringify([foreign, localId]),
		);
		await startupDeviceStore.set(
			keyFor("session", sid),
			JSON.stringify([foreign, localId]),
		);
		const stale = { scope, revision: 1 };
		auth = { scope: foreign, revision: 2 };
		expect(await startupForSession(stale, client, sid)).toBeNull();
		expect(await startupForSession(auth, client, sid)).toBeNull();
		expect(start).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it.each(["typing", "empty discard"])(
		"R6-4: a late ordinary Web %s wins over exact lookup",
		async (choice) => {
			const { key, original } = await seedExact("session");
			await startupDeviceStore.set(keyFor("adopted", sid), key);
			const gate = heldRead(key);
			await render(null, sid);
			await gate.entered;
			const text = choice === "typing" ? "new ordinary bytes" : "";
			const commit = Promise.withResolvers<void>();
			const set = deviceStore.set.bind(deviceStore);
			vi.spyOn(deviceStore, "set").mockImplementation(async (key, value) => {
				await commit.promise;
				return set(key, value);
			});
			// Both keystrokes and the ordinary composer's explicit × use writeDraft.
			// Let discovery finish before the write commits: rereading bytes alone
			// cannot settle which editor owns the handoff.
			const editing = writeDraft(sid, text);
			try {
				await act(async () => gate.release());
				await act(async () => latest.coordinator?.quiesce());
			} finally {
				commit.resolve();
				await editing;
			}
			expect(latest.coordinator === null).toBe(true);
			expect(await readDraft(sid)).toBe(text);
			expect(stored(key)).toBe(original);
			expect(start).not.toHaveBeenCalled();
			expect(send).not.toHaveBeenCalled();
		},
	);
});

const receipt = { session_start: { version: 1, durable_idempotency: true } };
const uuidShape = /^[0-9a-f-]{36}$/;
const json = (body: object, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
const ack = { ok: true, pid: 44, session_id: sid };
const continuationAck = () => json({ ok: true, detail: "prompt admitted" });
const requestPath = (url: string | URL | Request) =>
	new URL(String(url)).pathname;
async function realClient(
	fetchImpl: typeof fetch,
	credentials?: () => void | Promise<void>,
) {
	sendPort = (
		await vi.importActual<typeof import("@/relay/send-command")>(
			"@/relay/send-command",
		)
	).sendPersistedCommand;
	client = new RelayEndpoints(
		new RelayHttpClient({
			baseUrl: "https://fixture.invalid",
			fetchImpl,
			auth: async () => {
				await credentials?.();
				return { cookie: null, origin: null, credentials: "omit" };
			},
		}),
	);
	startTargets.noteDurableStart(client, receipt);
}
async function submit(selection: StartSessionRequest = folder) {
	await render(selection);
	const owner = latest.coordinator;
	if (!owner) throw new Error("fixture Home did not attach");
	await act(async () => {
		latest.setText(message.text);
		latest.setImages([image]);
		latest.send();
	});
	return owner;
}

describe("current startup HTTP dispatch", () => {
	it.each(["start", "command", "current", "resume"])(
		"R1-1: the actual Radient renewal fetch rechecks %s authority",
		async (mode) => {
			const renewing = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const bodies: string[] = [];
			let grant = "synthetic-expired";
			let forwarded = 0;
			const hostname = `${"0".repeat(32)}-lop.radienthq.com`;
			await realClient(async () => {
				throw new Error("wrong client");
			});
			client = createRelayClient({
				route: { mode: "radient", hostname, tunnelId: "fixture" },
				tunnelSession: () => ({
					grant,
					grantExpiresAt: 1,
					refreshHandle: "synthetic-handle",
					refreshExpiresAt: 1,
					hostname,
					tunnelId: "fixture",
					mintedAt: 0,
				}),
				refreshTunnelSession: async () => {
					renewing.resolve();
					await release.promise;
					grant = "synthetic-fresh";
				},
				fetchImpl: async (url, init) => {
					const path = requestPath(url);
					if (mode === "resume" && path === "/api/sessions/start")
						return json({ code: "create_indeterminate", session_id: sid }, 409);
					if (mode === "command" && path === "/api/sessions/start")
						return json(ack);
					if (mode === "current" && path !== "/api/sessions/start")
						return continuationAck();
					bodies.push(String(init?.body));
					if (bodies.length === 1)
						return new Response("refused before forwarding", {
							status: 401,
							headers: { "x-radient-login": "required" },
						});
					init?.signal?.throwIfAborted();
					forwarded++;
					return mode === "command" ? continuationAck() : json(ack);
				},
			});
			startTargets.noteDurableStart(client, receipt);
			const owner = await submit();
			if (mode === "resume") {
				await act(async () => owner.quiesce());
				await act(async () => latest.retry());
			}
			await renewing.promise;
			const held = owner.snapshot().queue;
			try {
				await act(async () => {
					if (mode !== "current") await latest.newConversation();
				});
			} finally {
				await act(async () => {
					release.resolve();
					await owner.quiesce();
				});
			}
			expect(bodies).toEqual(
				mode === "current" ? [bodies[0], bodies[0]] : [bodies[0]],
			);
			expect(forwarded).toBe(mode === "current" ? 1 : 0);
			expect(owner.snapshot().queue).toEqual(mode === "current" ? [] : held);
		},
	);

	it.each([500, 403])(
		"R1-2: first generic %i retains its exact key on focus and Retry",
		async (status) => {
			const posts: string[] = [];
			await realClient(async (_url, init) => {
				posts.push(String(init?.body));
				return json({ error: "origin answer unknown" }, status);
			});
			const owner = await submit();
			await act(async () => owner.quiesce());
			const held = owner.snapshot().queue;
			await act(async () => {
				setFocus(false);
				setFocus(true);
			});
			await act(async () => owner.quiesce());
			expect(posts).toHaveLength(1);
			await act(async () => {
				await latest.configure({ cwd: "/different" });
				latest.retry();
				await owner.quiesce();
			});
			expect(posts).toEqual([posts[0], posts[0]]);
			expect(owner.snapshot()).toMatchObject({
				phase: "unconfirmed",
				startRequest: JSON.parse(posts[0] ?? "null"),
				queue: held,
			});
		},
	);

	it.each(["credentials", "discovery", "directory", "model"])(
		"R1-3: %s refusal known not admitted needs an explicit fresh attempt",
		async (source) => {
			const waiting = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const posts: object[] = [];
			const commands: object[] = [];
			let available = false;
			const onWireRefusal = source === "directory" || source === "model";
			const refusalCode =
				source === "model"
					? "invalid_start_selection"
					: "invalid_start_directory";
			const selection =
				source === "model"
					? { ...folder, provider: "fixture", model_id: "unavailable" }
					: folder;
			await realClient(
				async (url, init) => {
					const path = requestPath(url);
					if (path === "/api/sessions")
						return available
							? json({ sessions: [], degraded: [] })
							: new Response(
									JSON.stringify({ reason: "authorization_refused" }),
									{
										status: 503,
										headers: {
											"content-type": "application/json",
											"x-lop-gateway": "1",
										},
									},
								);
					if (path !== "/api/sessions/start") {
						commands.push(JSON.parse(String(init?.body)));
						return continuationAck();
					}
					posts.push(JSON.parse(String(init?.body)));
					return available
						? json(ack)
						: json({ error: refusalCode, code: refusalCode }, 400);
				},
				async () => {
					if (source !== "credentials" || available) return;
					waiting.resolve();
					await release.promise;
				},
			);
			startTargets.noteDurableStart(
				client,
				source === "discovery" ? null : onWireRefusal ? receipt : {},
			);
			const owner = await submit(selection);
			if (source === "credentials") {
				await waiting.promise;
				await act(async () => {
					setState("background");
					available = true;
					release.resolve();
					await owner.quiesce();
					setState("active");
				});
			} else {
				await act(async () => owner.quiesce());
				available = true;
				await act(async () => {
					setFocus(false);
					setFocus(true);
				});
			}
			await act(async () => owner.quiesce());
			const held = owner.snapshot().queue[0];
			expect(posts).toHaveLength(onWireRefusal ? 1 : 0);
			if (onWireRefusal) expect(posts[0]).toMatchObject(selection);
			expect(commands).toEqual([]);
			expect(owner.snapshot()).toMatchObject({
				phase: "refused",
				startRequest: undefined,
			});
			const corrected =
				source === "model"
					? { ...selection, model_id: "available" }
					: { cwd: "/corrected" };
			await act(async () => {
				await latest.configure(corrected);
				await owner.quiesce();
			});
			expect(posts).toHaveLength(onWireRefusal ? 1 : 0);
			await act(async () => {
				latest.retry();
				await owner.quiesce();
			});
			expect(posts).toHaveLength(onWireRefusal ? 2 : 1);
			expect(posts.at(-1)).toMatchObject(corrected);
			if (onWireRefusal) {
				expect(posts[0]).toHaveProperty(
					"create_request_id",
					expect.stringMatching(uuidShape),
				);
				expect(posts[1]).toHaveProperty(
					"create_request_id",
					expect.stringMatching(uuidShape),
				);
				expect(
					(posts[0] as { create_request_id: string }).create_request_id,
				).not.toBe(
					(posts[1] as { create_request_id: string }).create_request_id,
				);
			}
			expect(commands).toEqual([{ ...held, inline_ui: true }]);
			expect(owner.snapshot().queue).toEqual([]);
		},
	);
	it.each([false, true])(
		"R1-3a: a zero-POST licence veto cannot send on refocus (checkpoint refused=%s)",
		async (checkpointRefused) => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			if (checkpointRefused) {
				const set = startupDeviceStore.set.bind(startupDeviceStore);
				vi.spyOn(startupDeviceStore, "set").mockImplementation(
					async (key, value) => {
						if (value.startsWith("{") && JSON.parse(value).phase === "refused")
							throw new Error("fixture refused the preflight checkpoint");
						return set(key, value);
					},
				);
			}
			const credentialEntered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const posts: string[] = [];
			await realClient(
				async (url, init) => {
					posts.push(String(init?.body));
					return requestPath(url) === "/api/sessions/start"
						? json(ack)
						: continuationAck();
				},
				async () => {
					credentialEntered.resolve();
					await release.promise;
				},
			);
			const owner = await submit();
			await credentialEntered.promise;
			const original = owner.snapshot().queue[0];
			await act(async () => {
				startTargets.noteDurableStart(client, null);
				release.resolve();
				// Run the veto, not its old retry timer, before retiring this visit.
				await vi.advanceTimersByTimeAsync(0);
				expect(posts).toEqual([]);
				setFocus(false);
				await owner.quiesce();
			});
			startTargets.noteDurableStart(client, receipt);
			await act(async () => setFocus(true));
			await act(async () => owner.quiesce());
			expect(posts).toEqual([]);
			expect(owner.snapshot()).toMatchObject(
				checkpointRefused
					? {
							phase: "starting",
							startRequest: {
								create_request_id: expect.stringMatching(uuidShape),
							},
							queue: [original],
							error: expect.stringContaining("Could not save"),
						}
					: { phase: "refused", startRequest: undefined, queue: [original] },
			);
			await act(async () => {
				latest.retry();
				await owner.quiesce();
			});
			expect(posts).toHaveLength(2);
			expect(JSON.parse(posts[0] ?? "{}")?.create_request_id).toMatch(
				uuidShape,
			);
			expect(JSON.parse(posts[1] ?? "{}")).toEqual({
				...original,
				inline_ui: true,
			});
		},
	);

	it("R1-3b: a transient credential failure before a legacy POST stays explicitly retryable", async () => {
		const posts: object[] = [];
		let credentialsGood = false;
		await realClient(
			async (url, init) => {
				posts.push(JSON.parse(String(init?.body)));
				return requestPath(url) === "/api/sessions/start"
					? json(ack)
					: continuationAck();
			},
			() => {
				if (!credentialsGood)
					throw tunnelSessionRelayError(
						new TunnelSessionError("network", "fixture grant network failure"),
					);
			},
		);
		startTargets.noteDurableStart(client, {});
		const owner = await submit();
		await act(async () => owner.quiesce());
		const original = owner.snapshot().queue[0];
		credentialsGood = true;
		await act(async () => {
			setFocus(false);
			setFocus(true);
		});
		await act(async () => owner.quiesce());
		expect(posts).toEqual([]);
		expect(owner.snapshot()).toMatchObject({
			phase: "refused",
			startRequest: undefined,
			queue: [original],
		});
		await act(async () => {
			latest.retry();
			await owner.quiesce();
		});
		expect(posts).toEqual([folder, { ...original, inline_ui: true }]);
	});

	it("retries one admitted body and keeps the exact PNG paintable before the first Start answer", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const bodies: string[] = [];
		const commands: Record<string, unknown>[] = [];
		const initial = Promise.withResolvers<void>();
		const relayAck = Promise.withResolvers<Response>();
		const created = new Map<string, string>();
		await realClient(async (url, init) => {
			if (requestPath(url) === "/api/sessions/start") {
				const body = String(init?.body);
				bodies.push(body);
				const key =
					JSON.parse(body).create_request_id ?? `legacy-${bodies.length}`;
				if (!created.has(key)) created.set(key, sid);
				if (bodies.length === 1) {
					initial.resolve();
					return relayAck.promise;
				}
				return json(ack);
			}
			commands.push(JSON.parse(String(init?.body)));
			return continuationAck();
		});
		const owner = await submit();
		await initial.promise;
		const original = owner.snapshot().queue[0];
		expect(original).toMatchObject({ text: message.text, images: [image] });
		const pointer = stored(keyFor("active")) ?? "";
		const checkpoint = JSON.parse(
			stored(keyFor(pointer)) ?? "null",
		) as StartupRecord;
		expect(checkpoint.startRequest).toEqual(JSON.parse(bodies[0] ?? "null"));
		expect(checkpoint.startRequest?.create_request_id).toMatch(uuidShape);
		expect(stored(keyFor("adopted", sid))).toBeUndefined();
		expect(commands).toEqual([]);
		await act(async () => {
			relayAck.reject(new Error("lost response after relay admission"));
			await vi.advanceTimersByTimeAsync(OUTBOX_POLICY.firstRetryMs);
			await owner.quiesce();
		});
		expect(START_ATTEMPT_TIMEOUT_MS).toBe(OUTBOX_POLICY.attemptTimeoutMs);
		expect(bodies).toEqual([bodies[0], bodies[0]]);
		expect(created.size).toBe(1);
		expect(commands).toEqual([{ ...original, inline_ui: true }]);
		expect(owner.snapshot()).toMatchObject({ sessionId: sid, queue: [] });
		expect(stored(keyFor("adopted", sid))).toBe(keyFor(pointer));
		console.log(
			"keyed fixture: identical POST bodies=2, created=1, accepted commands=1",
		);
	});

	it.each([403, 400])(
		"a later %i refusal cannot replace an ambiguous creation's key or selection",
		async (status) => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			const startEntered = Promise.withResolvers<void>();
			const drop = Promise.withResolvers<Response>();
			const requests: string[] = [];
			await realClient(async (_url, init) => {
				requests.push(String(init?.body));
				if (requests.length === 1) {
					startEntered.resolve();
					return drop.promise;
				}
				return status === 400
					? json(
							{
								error: "invalid_start_selection",
								code: "invalid_start_selection",
							},
							400,
						)
					: json({ error: "origin refused on replay" }, 403);
			});
			const owner = await submit();
			await startEntered.promise;
			const held = owner.snapshot().queue[0];
			await act(async () => {
				drop.reject(new Error("admitted but response lost"));
				await vi.advanceTimersByTimeAsync(OUTBOX_POLICY.firstRetryMs);
				await owner.quiesce();
				await latest.configure({ cwd: "/different" });
				latest.retry();
				await owner.quiesce();
			});
			expect(requests).toEqual([requests[0], requests[0], requests[0]]);
			expect(owner.snapshot()).toMatchObject({
				phase: "unconfirmed",
				selection: folder,
				queue: [held],
				startRequest: JSON.parse(requests[0] ?? "null"),
			});
		},
	);

	it("vetoes a pending command at fetch after New; current exact entry sends the original bytes", async () => {
		const credentialEntered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const commands: unknown[] = [];
		let credentials = 0;
		await realClient(
			async (url, init) => {
				if (requestPath(url) === "/api/sessions/start") return json(ack);
				commands.push(JSON.parse(String(init?.body)));
				return continuationAck();
			},
			async () => {
				if (++credentials === 2) {
					credentialEntered.resolve();
					await release.promise;
				}
			},
		);
		const retired = await submit();
		await credentialEntered.promise;
		const original = retired.snapshot().queue[0];
		await act(async () => {
			await latest.newConversation();
			release.resolve();
			await retired.quiesce();
		});
		expect(commands).toEqual([]);
		expect(retired.snapshot().queue).toEqual([original]);
		await render(null, sid);
		await act(async () => retired.quiesce());
		expect(commands).toEqual([{ ...original, inline_ui: true }]);
		expect(retired.snapshot().queue).toEqual([]);
	});

	it.each(["rotated proof", "downgrade", "revoked auth"])(
		"checks the live receipt and visit after credentials: %s",
		async (transition) => {
			const waiting = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const posts: string[] = [];
			await realClient(
				async (url, init) => {
					posts.push(String(init?.body));
					return requestPath(url) === "/api/sessions/start"
						? json(ack)
						: continuationAck();
				},
				async () => {
					waiting.resolve();
					await release.promise;
				},
			);
			const owner = await submit();
			await waiting.promise;
			const original = owner.snapshot().queue[0];
			await act(async () => {
				startTargets.noteDurableStart(client, null);
				startTargets.noteDurableStart(
					client,
					transition === "rotated proof" ? receipt : {},
				);
				if (transition === "revoked auth") {
					auth = null;
					for (const notify of authorizations) notify();
				}
				release.resolve();
				await owner.quiesce();
			});
			if (transition === "rotated proof") {
				expect(posts).toHaveLength(2);
				expect(JSON.parse(posts[0] ?? "{}").create_request_id).toMatch(
					uuidShape,
				);
				expect(JSON.parse(posts[1] ?? "{}")).toEqual({
					...original,
					inline_ui: true,
				});
			} else {
				expect(posts).toEqual([]);
				expect(owner.snapshot().queue).toEqual([original]);
				if (transition === "downgrade") {
					expect(owner.snapshot()).toMatchObject({
						phase: "refused",
						startRequest: undefined,
					});
					await act(async () => {
						latest.retry();
						await owner.quiesce();
					});
					expect(posts.map((body) => JSON.parse(body))).toEqual([
						folder,
						{ ...original, inline_ui: true },
					]);
				}
			}
		},
	);

	it("licensed legacy starts once and never reposts after a lost reply", async () => {
		const posts: object[] = [];
		await realClient(async (_url, init) => {
			posts.push(JSON.parse(String(init?.body)));
			throw new Error("legacy reply lost");
		});
		startTargets.noteDurableStart(client, {});
		const owner = await submit();
		await act(async () => owner.quiesce());
		await act(async () => {
			setFocus(false);
			setFocus(true);
		});
		await act(async () => {
			latest.retry();
			await owner.quiesce();
		});
		expect(posts).toEqual([folder]);
		expect(owner.snapshot().phase).toBe("unconfirmed");
		expect(owner.snapshot().queue).toMatchObject([
			{ text: message.text, images: [image] },
		]);
	});

	it.each([false, true])(
		"exact live Resume only and late adoption remains reopenable (rotate=%s)",
		async (rotate) => {
			const requests: string[] = [];
			const commands: unknown[] = [];
			const observed = Promise.withResolvers<void>();
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			let fenceResume = false;
			await realClient(
				async (url, init) => {
					const path = requestPath(url);
					requests.push(path);
					if (path === "/api/sessions/start")
						return json(
							{
								code: "create_indeterminate",
								error: "exact receipt is not live",
								session_id: sid,
							},
							409,
						);
					if (path === "/api/sessions/resume") return json(ack);
					commands.push(JSON.parse(String(init?.body)));
					return continuationAck();
				},
				async () => {
					if (!fenceResume) return;
					entered.resolve();
					await release.promise;
				},
			);
			let frame: ((value: unknown) => void) | undefined;
			const stopped = vi.fn();
			vi.spyOn(client, "sessionStream").mockImplementation(
				(_sid, callbacks) => {
					frame = callbacks.onFrame as (value: unknown) => void;
					return {
						connection: { start: () => observed.resolve() },
						stop: stopped,
					} as unknown as ReturnType<RelayEndpoints["sessionStream"]>;
				},
			);
			const owner = await submit();
			await act(async () => owner.quiesce());
			const original = owner.snapshot().queue[0];
			expect(owner.snapshot()).toMatchObject({
				phase: "unconfirmed",
				sessionId: null,
				recoverySessionId: sid,
			});
			expect(requests).toEqual(["/api/sessions/start"]);
			fenceResume = true;
			await act(async () => latest.retry());
			await entered.promise;
			await act(async () => {
				setState("background");
				fenceResume = false;
				release.resolve();
				await owner.quiesce();
				setState("active");
			});
			expect(requests).toEqual(["/api/sessions/start"]);
			await act(async () => latest.retry());
			await observed.promise;
			const projection = (extra: object) =>
				frame?.({
					kind: "projection",
					data: {
						session_id: sid,
						pid: 44,
						ended: false,
						degraded: false,
						heartbeat_stale: false,
						...extra,
					},
				});
			await act(async () => {
				projection({ pid: 0, ended: true });
				projection({ session_id: "wrong-sid" });
				projection({ pid: 45 });
				projection({ heartbeat_stale: true });
			});
			expect(commands).toEqual([]);
			expect(stored(keyFor("adopted", sid))).toBeUndefined();
			await act(async () => {
				projection({});
				if (rotate) await latest.newConversation();
				await owner.quiesce();
			});
			if (rotate) {
				expect(commands).toEqual([]);
				expect(stored(keyFor("adopted", sid))).toBe(owner.snapshot().scope);
				expect(owner.snapshot().queue).toEqual([original]);
				expect(stored(keyFor("session", sid))).toBeUndefined();
				// Fresh JS maps: only device bytes and signed-in scope survive.
				vi.resetModules();
				const cold = await import("./startup-runtime");
				const authority = { scope, revision: 1 };
				const exact = await cold.startupForSession(authority, client, sid);
				if (!exact || exact === owner)
					throw new Error("no independent cold owner");
				expect(exact.snapshot().queue).toEqual([original]);
				const lease = cold.attachStartup(
					exact,
					authority,
					client,
					() => true,
					sid,
				);
				expect(lease).not.toBeNull();
				exact.resume(true);
				await exact.quiesce();
				lease?.release();
				expect(exact.snapshot()).toMatchObject({ sessionId: sid, queue: [] });
			}
			await act(async () => owner.quiesce());
			expect(stopped).toHaveBeenCalledOnce();
			expect(commands).toEqual([{ ...original, inline_ui: true }]);
			expect(requests).toEqual([
				"/api/sessions/start",
				"/api/sessions/resume",
				`/api/sessions/${sid}/command`,
			]);
			if (!rotate)
				expect(owner.snapshot()).toMatchObject({ sessionId: sid, queue: [] });
		},
	);
});
