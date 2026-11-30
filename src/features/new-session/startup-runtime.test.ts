import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RelayEndpoints } from "@/relay/endpoints";
import { RelayError } from "@/relay/errors";
import { RelayHttpClient } from "@/relay/http";
import {
	memoryEnvelopeStore,
	RetryEnvelopeStore,
} from "@/relay/retry-envelope";
import type { SendCommandInput } from "@/relay/send-command";
import { installDomShim } from "@/testing/dom-shim";
import type { StartupRecord } from "./startup-coordinator";

/* The real runtime module owns module-level maps and platform storage, so the
 * only seams replaced here are the ones it cannot run without in Node: the
 * device store, the authorization owner, UUID minting and the relay's persisted
 * command path. The coordinator itself is the production class. */

const records = new Map<string, string>();
const writes = new Map<string, Promise<void>>();
const commits: { key: string; value: string }[] = [];
const foreground = {
	focused: true,
	appState: "active",
	focusListeners: new Set<() => void>(),
	listeners: new Set<(state: string) => void>(),
};
const authorizationListeners = new Set<() => void>();
let mountedRelay: RelayEndpoints | null = null;

vi.mock("expo-router", () => ({
	useFocusEffect: (effect: () => (() => void) | undefined) => {
		useEffect(() => {
			let cleanup: (() => void) | undefined;
			const focusChanged = () => {
				cleanup?.();
				cleanup = foreground.focused ? effect() : undefined;
			};
			foreground.focusListeners.add(focusChanged);
			focusChanged();
			return () => {
				foreground.focusListeners.delete(focusChanged);
				cleanup?.();
			};
		}, [effect]);
	},
}));
vi.mock("react-native", async (importOriginal) => ({
	...(await importOriginal<typeof import("react-native")>()),
	AppState: {
		get currentState() {
			return foreground.appState;
		},
		addEventListener: (_event: string, listener: (state: string) => void) => {
			foreground.listeners.add(listener);
			return { remove: () => foreground.listeners.delete(listener) };
		},
	},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({ relay: () => mountedRelay }),
}));
const recoveryRecords = new Map<string, string>();
let authorization: { scope: string; revision: number } | null = null;
let recoveryAuthority: string | null = "owner-a";
const legacyRace = { enabled: false, calls: 0 };
let counter = 0;
let beforeRecordSave: ((record: StartupRecord) => void | Promise<void>) | null =
	null;
let refusedWrite: string | null = null;
let beforeStoreRead: ((key: string) => void | Promise<void>) | null = null;
let beforeStoreWrite:
	| ((key: string, value: string) => void | Promise<void>)
	| null = null;
const sendPersistedCommand = vi.hoisted(() =>
	vi.fn(async (_input: SendCommandInput): Promise<void> => undefined),
);
let scopeCounter = 0;
let scope = "scope-u1-0";

vi.mock("expo-crypto", () => ({
	randomUUID: () =>
		`00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
}));
vi.mock("./startup-device-store", () => ({
	STARTUP_PREFIX: "test-startup:",
	startupDeviceStore: {
		keys: async () => {
			await Promise.allSettled([...writes.values()]);
			return [...records.keys()];
		},
		get: async (key: string) => {
			// Like the device adapter, reading this key joins its pending write,
			// including rejection, but never joins another key's transaction.
			await writes.get(key);
			const barrier = beforeStoreRead?.(key);
			if (barrier) await barrier;
			return records.get(key) ?? null;
		},
		set: async (key: string, value: string) => {
			const write = (writes.get(key) ?? Promise.resolve())
				.catch(() => undefined)
				.then(async () => {
					const gate = beforeStoreWrite?.(key, value);
					if (gate) await gate;
					if (key === refusedWrite) throw new Error("storage write refused");
					if (beforeRecordSave && value.startsWith("{")) {
						const barrier = beforeRecordSave(JSON.parse(value));
						if (barrier) await barrier;
					}
					records.set(key, value);
					commits.push({ key, value });
				});
			writes.set(key, write);
			try {
				await write;
			} finally {
				if (writes.get(key) === write) writes.delete(key);
			}
		},
		clear: async () => {
			records.clear();
		},
	},
}));
vi.mock("@/connection/startup-authorization", () => ({
	getStartupAuthorization: () => authorization,
	subscribeStartupAuthorization: (listener: () => void) => {
		authorizationListeners.add(listener);
		return () => authorizationListeners.delete(listener);
	},
	registerStartupAuthorizationCleanup: () => () => undefined,
}));
vi.mock("@/features/session/device-storage", () => ({
	hasOrdinarySessionDraft: async () =>
		legacyRace.enabled && ++legacyRace.calls > 1,
	draftKey: (sid: string) => `lo-mobile-draft:${sid}`,
	reconcileOrdinarySessionDraft: async () => undefined,
}));
vi.mock("@/features/session/draft-recovery", () => ({
	registerRetiringDraftCheckpoint: () => () => {},
	getDraftRecoveryAuthority: () => recoveryAuthority,
	getDraftRecoveryRevision: () => 0,
	subscribeDraftRecovery: () => () => undefined,
	discardRecoveryDraft: async (key: string, scope: string) => {
		if (authorization?.scope === scope) recoveryRecords.delete(key);
	},
	readRecoveryDraft: async (key: string, scope: string) =>
		authorization?.scope === scope && recoveryAuthority !== null
			? (recoveryRecords.get(key) ?? null)
			: null,
	writeRecoveryDraft: async (key: string, value: string, scope: string) => {
		if (authorization?.scope === scope) recoveryRecords.set(key, value);
	},
}));
vi.mock("@/features/session/envelope-store", () => ({
	envelopeStoreFor: () => ({}),
}));
vi.mock("@/relay/send-command", () => ({
	sendPersistedCommand,
}));

const { openStartup, startupForSession } = await import("./startup-runtime");
const { useStartup } = await import("./use-startup");
/* Loaded with `openStartup`, so it is the SAME module instance the runtime's
 *  `gatedStart` reads its licence register from: tests below reset the module
 *  registry, and a later import would hand back a fresh, empty register. */
const { noteDurableStart, noteStartTargetSupport } = await import(
	"@/features/home/start-targets"
);

const auth = () => {
	if (authorization === null) throw new Error("missing authorization");
	return authorization;
};
const activeKey = (forScope: string) => JSON.stringify([forScope, "active"]);
const adoptedKey = (sid: string) => JSON.stringify([scope, "adopted", sid]);
const indexKeyFor = (sid: string) => JSON.stringify([scope, "session", sid]);
const keyedCapabilities = {
	session_start: {
		version: 1,
		durable_idempotency: true,
		receipt_capacity: 4096,
	},
};

/* A create that can never be confirmed: no RelayError, so the coordinator
 * classifies it `ambiguous` — the state UX U1 trapped Home in. */
const client = {
	sessions: async () => ({ capabilities: {} }),
	startSession: async () => {
		throw new Error("network unreachable");
	},
} as unknown as RelayEndpoints;

describe("an unconfirmed start does not own the next draft", () => {
	beforeEach(() => {
		records.clear();
		writes.clear();
		commits.length = 0;
		recoveryRecords.clear();
		recoveryAuthority = "owner-a";
		legacyRace.enabled = false;
		legacyRace.calls = 0;
		/* The runtime's maps and this file's storage both outlive a test, so the
		 * scope must not repeat: a second `scope-u1-1` would hand test two the
		 * first test's coordinator, which is how this fixture itself went wrong. */
		scope = `scope-u1-${++scopeCounter}`;
		authorization = { scope, revision: 1 };
	});

	it("pauses and unregisters an imported coordinator when a racing legacy editor wins", async () => {
		const runtime = await import("./startup-runtime");
		const { StartupCoordinator } = await import("./startup-coordinator");
		const pause = vi.spyOn(StartupCoordinator.prototype, "pause");
		recoveryRecords.set(
			"startup:session:synthetic-sid",
			JSON.stringify({ text: "recoverable", images: [] }),
		);
		legacyRace.enabled = true;
		try {
			expect(
				await runtime.startupForSession(auth(), client, "synthetic-sid"),
			).toBeNull();
			expect(pause).toHaveBeenCalledOnce();
			const orphan = pause.mock.instances[0];
			legacyRace.enabled = false;
			const reopened = await runtime.startupForSession(
				auth(),
				client,
				"synthetic-sid",
			);
			expect(reopened).not.toBeNull();
			expect(reopened).not.toBe(orphan);
		} finally {
			legacyRace.enabled = false;
			pause.mockRestore();
		}
	});
	it("keeps ordinary native-policy draft and ambiguous outbox on a same-generation offline restart", async () => {
		recoveryAuthority = null;
		const first = await openStartup(auth(), client);
		first.edit("submitted", []);
		await first.enqueue();
		await first.configure({ cwd: "/home/fixture" });
		first.edit("ordinary next draft", []);
		await first.quiesce();
		const queue = first.snapshot().queue.map((item) => item.command_id);
		vi.resetModules();
		const restarted = await import("./startup-runtime");
		const offline = await restarted.openStartup(auth(), client);
		expect(offline.snapshot().draft.text).toBe("ordinary next draft");
		expect(offline.snapshot().queue.map((item) => item.command_id)).toEqual(
			queue,
		);
		recoveryAuthority = "owner-a";
		expect(await restarted.openStartup(auth(), client)).toBe(offline);
		expect(offline.snapshot().draft.text).toBe("ordinary next draft");
		expect(offline.snapshot().queue.map((item) => item.command_id)).toEqual(
			queue,
		);
	});
	it("never exposes a sealed-origin ordinary record without fresh proof, but restores it later without generation rotation", async () => {
		recoveryRecords.set(
			"startup:active",
			JSON.stringify({
				text: "sealed owner-a draft",
				images: [{ mime_type: "image/png", data_b64: "c3ludGhldGlj" }],
			}),
		);
		const first = await openStartup(auth(), client);
		await first.configure({ cwd: "/home/fixture" });
		expect(
			[...records.values()].some((value) =>
				value.includes('"draftRecoveryAuthority":"owner-a"'),
			),
		).toBe(true);
		recoveryAuthority = null;
		vi.resetModules();
		const restarted = await import("./startup-runtime");
		const offline = await restarted.openStartup(auth(), client);
		expect(offline.snapshot().draft).toEqual({ text: "", images: [] });
		await offline.configure({ cwd: "/home/fixture/other" });
		expect(
			[...records.values()].some((value) =>
				value.includes("sealed owner-a draft"),
			),
		).toBe(true);
		recoveryAuthority = "owner-a";
		const online = await restarted.openStartup(auth(), client);
		expect(online).toBe(offline);
		expect(online.snapshot().draft.text).toBe("sealed owner-a draft");
		expect(online.snapshot().draft.images).toHaveLength(1);
		recoveryAuthority = "owner-b";
		vi.resetModules();
		const mismatched = await import("./startup-runtime");
		const hidden = await mismatched.openStartup(auth(), client);
		expect(hidden.snapshot().draft).toEqual({ text: "", images: [] });
	});
	it.each(["new ordinary typing", ""])(
		"late proof preserves new typing/discard (%j) instead of the cached import",
		async (edited) => {
			recoveryRecords.set(
				"startup:active",
				JSON.stringify({ text: "sealed old draft", images: [] }),
			);
			const first = await openStartup(auth(), client);
			await first.configure({ cwd: "/home/fixture" });
			recoveryAuthority = null;
			vi.resetModules();
			const restarted = await import("./startup-runtime");
			const offline = await restarted.openStartup(auth(), client);
			offline.edit(edited, []);
			await offline.quiesce();
			recoveryAuthority = "owner-a";
			await restarted.openStartup(auth(), client);
			expect(offline.snapshot().draft.text).toBe(edited);
			if (edited === "")
				expect(recoveryRecords.has("startup:active")).toBe(false);
			else
				expect(
					JSON.parse(recoveryRecords.get("startup:active") ?? "null").text,
				).toBe(edited);
		},
	);
	it("New opens a fresh editor and keeps the old record and queue private", async () => {
		const first = await openStartup(auth(), client);
		first.resume();
		first.edit("held message", []);
		await first.enqueue();
		await first.configure({ cwd: "/home/fixture" });
		await first.quiesce();

		// RED on the old runtime: openStartup(fresh) only rotated when a session id
		// existed, so this state kept the same coordinator and New did nothing.
		expect(first.snapshot().phase).toBe("unconfirmed");
		expect(first.snapshot().queue).toHaveLength(1);

		const oldKey = records.get(activeKey(scope));
		expect(oldKey).not.toBeNull();

		const next = await openStartup(auth(), client, true);

		expect(next).not.toBe(first);
		expect(next.snapshot()).toMatchObject({
			phase: "draft",
			sessionId: null,
			queue: [],
			draft: { text: "", images: [] },
		});

		// The old work is not lost, moved, or faked: still in memory and on disk
		// under its own provisional identity, with no invented session id.
		const old = first.snapshot();
		expect(old.phase).toBe("unconfirmed");
		expect(old.sessionId).toBeNull();
		expect(old.queue).toHaveLength(1);
		const stored = records.get(JSON.stringify([scope, oldKey ?? ""]));
		if (stored === null || stored === undefined)
			throw new Error("old record vanished");
		const parsed = JSON.parse(stored) as {
			phase: string;
			sessionId: string | null;
			queue: unknown[];
		};
		expect(parsed.phase).toBe("unconfirmed");
		expect(parsed.sessionId).toBeNull();
		expect(parsed.queue).toHaveLength(1);

		// The active pointer moved to a different local identity.
		expect(records.get(activeKey(scope))).not.toBe(oldKey);
	});

	it("checkpoints the editor before delayed persistence and recovers no dispatch rights", async () => {
		const first = await openStartup(auth(), client);
		const image = { mime_type: "image/png", data_b64: "aW1hZ2U=" };
		first.edit("unsent private text", [image]);
		// Synchronous checkpoint acceptance matters: auth can withdraw before the
		// ordinary coordinator persistence tail gets its next turn.
		expect(JSON.parse(recoveryRecords.get("startup:active") ?? "null")).toEqual(
			{ text: "unsent private text", images: [image] },
		);
		await first.flush();
		authorization = null;
		first.revoke();
		records.clear();
		authorization = { scope: `scope-recovered-${++scopeCounter}`, revision: 2 };
		const start = vi.fn(async () => ({
			ok: true as const,
			pid: 1,
			session_id: "never-created",
		}));
		const restored = await openStartup(auth(), {
			startSession: start,
		} as unknown as RelayEndpoints);
		restored.resume();
		await restored.quiesce();
		expect(restored.snapshot()).toMatchObject({
			phase: "draft",
			sessionId: null,
			selection: null,
			queue: [],
			draft: { text: "unsent private text", images: [image] },
		});
		expect(start).not.toHaveBeenCalled();
	});

	it("does not reintroduce a discarded editor from a sealed checkpoint", async () => {
		const first = await openStartup(auth(), client);
		first.edit("discard me", []);
		await first.flush();
		first.edit("", []);
		await first.flush();
		authorization = null;
		first.revoke();
		records.clear();
		authorization = { scope: `scope-discarded-${++scopeCounter}`, revision: 2 };
		const restored = await openStartup(auth(), client);
		expect(restored.snapshot().draft).toEqual({ text: "", images: [] });
	});

	it.each([
		"pointer",
		"blank",
		"blur",
		"background",
		"auth",
		"known SID index",
		"pointer committed after blur",
		"overlap refused",
		"overlap committed",
	] as const)(
		"a refused New respects the still-mounted owner (%s)",
		async (ending) => {
			const sid = "resume-observing";
			const observing = Promise.withResolvers<void>();
			const known = ending === "known SID index";
			const stop = vi.fn();
			const start = vi.fn(async () => {
				if (known) return { ok: true, session_id: sid, pid: 17 };
				throw new RelayError("rejected", "Live owner not yet confirmed", {
					status: 409,
					code: "create_indeterminate",
					sessionId: sid,
				});
			});
			const resume = vi.fn(async () => ({
				session_id: sid,
				pid: 17,
				starting: true,
			}));
			const image = { mime_type: "image/png" as const, data_b64: "YWJj" };
			mountedRelay = {
				startSession: start,
				resumeSession: resume,
				sessionStream: () => ({
					stop,
					connection: { start: observing.resolve },
				}),
			} as unknown as RelayEndpoints;
			noteDurableStart(mountedRelay, keyedCapabilities);
			sendPersistedCommand.mockClear();
			if (known)
				sendPersistedCommand.mockRejectedValueOnce(
					new Error("command uncertain"),
				);
			const dom = installDomShim();
			const root = createRoot(dom.container as Element);
			let mounted: ReturnType<typeof useStartup> | undefined;
			function Probe() {
				mounted = useStartup(null);
				return null;
			}
			const api = () => {
				if (!mounted?.coordinator) throw new Error("no mounted startup editor");
				return { ...mounted, coordinator: mounted.coordinator };
			};
			try {
				await act(async () => root.render(createElement(Probe)));
				const owner = api().coordinator;
				await act(async () => {
					await owner.configure({ cwd: "/home/fixture" });
					api().setText("held text");
					api().setImages([image]);
					api().send();
					await owner.quiesce();
				});
				const { queue } = owner.snapshot();
				expect(queue).toHaveLength(1);
				expect(owner.snapshot().phase).toBe(known ? "blocked" : "recover");
				if (!known)
					await act(async () => {
						api().resumeHeld();
						await observing.promise;
					});
				const pointer = records.get(activeKey(scope));
				const heldKey = JSON.stringify([scope, pointer]);
				const heldBytes = records.get(heldKey);
				const pending = Promise.withResolvers<void>();
				const release = Promise.withResolvers<void>();
				let pointerAttempts = 0;
				beforeStoreWrite = async (key) => {
					if (ending === "blank" && key !== activeKey(scope) && key !== heldKey)
						throw new Error("blank write refused");
					if (known && key === indexKeyFor(sid))
						throw new Error("storage write refused");
					if (key !== activeKey(scope)) return;
					if (++pointerAttempts === 1) {
						pending.resolve();
						await release.promise;
						if (ending === "pointer committed after blur") return;
						throw new Error("storage write refused");
					}
					if (ending !== "overlap committed")
						throw new Error("storage write refused");
				};
				await act(async () => {
					const newConversation = api().newConversation;
					const rotating = newConversation();
					const first =
						ending === "pointer committed after blur"
							? rotating
							: expect(rotating).rejects.toThrow(
									ending === "blank"
										? "new startup draft was not saved"
										: "storage write refused",
								);
					if (ending !== "blank" && !known) await pending.promise;
					if (ending === "blur" || ending === "pointer committed after blur") {
						foreground.focused = false;
						for (const listener of foreground.focusListeners) listener();
					} else if (ending === "background") {
						for (const state of ["background", "active"]) {
							foreground.appState = state;
							for (const listener of foreground.listeners) listener(state);
						}
					} else if (ending === "auth") {
						authorization = { ...auth(), revision: auth().revision + 1 };
						for (const listener of authorizationListeners) listener();
					}
					const second =
						ending === "overlap refused"
							? expect(newConversation()).rejects.toThrow(
									"storage write refused",
								)
							: ending === "overlap committed"
								? newConversation()
								: undefined;
					release.resolve();
					await Promise.all([first, second, owner.quiesce()]);
				});
				beforeStoreWrite = null;
				const currentView = mounted;
				expect(currentView).toBeDefined();
				expect(stop).toHaveBeenCalledTimes(known ? 0 : 1);
				expect(records.get(heldKey)).toBe(heldBytes);
				if (ending === "pointer committed after blur") {
					expect(records.get(activeKey(scope))).not.toBe(pointer);
					expect(await owner.discardQueue()).toBe(false);
				} else if (ending === "overlap committed") {
					expect(records.get(activeKey(scope))).not.toBe(pointer);
					expect(currentView?.coordinator).not.toBe(owner);
					expect(currentView?.snapshot.queue).toEqual([]);
					expect(await owner.discardQueue()).toBe(false);
				} else {
					expect(records.get(activeKey(scope))).toBe(pointer);
					if (ending !== "auth") {
						expect(currentView?.coordinator).toBe(owner);
						expect(currentView?.snapshot.queue).toEqual(queue);
					}
					const allow =
						ending === "pointer" ||
						ending === "blank" ||
						ending === "overlap refused" ||
						known;
					await act(async () => {
						expect(await currentView?.restoreQueueToDraft()).toBe(allow);
					});
					if (allow) {
						expect(api().snapshot.draft).toEqual({
							text: "held text",
							images: [image],
						});
						expect(api().snapshot.queue).toEqual([]);
					} else {
						expect(await owner.discardQueue()).toBe(false);
						expect(records.get(heldKey)).toBe(heldBytes);
					}
				}
				expect(start).toHaveBeenCalledOnce();
				if (!known)
					expect(resume).toHaveBeenCalledExactlyOnceWith(
						sid,
						expect.any(Function),
					);
				else expect(resume).not.toHaveBeenCalled();
				expect(sendPersistedCommand).toHaveBeenCalledTimes(known ? 1 : 0);
			} finally {
				beforeStoreWrite = null;
				sendPersistedCommand.mockReset();
				foreground.focused = true;
				foreground.appState = "active";
				await act(async () => root.unmount());
				dom.dispose();
				mountedRelay = null;
			}
		},
	);

	it.each(["commits", "rejects"] as const)(
		"exact B opens before unrelated late A's write %s",
		async (ending) => {
			const a = "late-a";
			const b = "indexed-b";
			const started = Promise.withResolvers<void>();
			const ack = Promise.withResolvers<{
				ok: true;
				pid: number;
				session_id: string;
			}>();
			const writingA = Promise.withResolvers<void>();
			const releaseA = Promise.withResolvers<void>();
			const startSession = vi.fn(() => {
				started.resolve();
				return ack.promise;
			});
			const relay = { startSession } as unknown as RelayEndpoints;
			noteDurableStart(relay, keyedCapabilities);
			sendPersistedCommand.mockClear();
			const original = await openStartup(auth(), relay);
			await original.configure({ cwd: "/home/fixture" });
			original.edit("A's queued text", []);
			await original.enqueue();
			await started.promise;
			const prePost = commits.slice();
			const oldKey = JSON.stringify([scope, records.get(activeKey(scope))]);
			expect(prePost[0]?.key).toBe(activeKey(scope));
			expect(prePost.slice(1).every(({ key }) => key === oldKey)).toBe(true);
			// The separate draft mirror may enqueue its own metadata writes. Turn
			// off optional proof only for the post-ACK allocation measurement.
			recoveryAuthority = null;
			const fresh = await openStartup(auth(), relay, true);
			expect(fresh.snapshot().queue).toEqual([]);
			const keyB = JSON.stringify([
				scope,
				"00000000-0000-4000-8000-000000500001",
			]);
			const queueB = [
				{
					op: "prompt",
					command_id: "00000000-0000-4000-8000-000000500002",
					text: "B's queued text",
				},
			];
			records.set(JSON.stringify([scope, "session", b]), keyB);
			records.set(
				keyB,
				JSON.stringify({
					version: 1,
					scope: keyB,
					sessionId: b,
					phase: "ready",
					selection: null,
					queue: queueB,
					draft: { text: "", images: [] },
				}),
			);
			beforeRecordSave = (record) => {
				if (record.sessionId !== a) return;
				writingA.resolve();
				return releaseA.promise;
			};
			const allocatedAtAck = commits.length;
			ack.resolve({ ok: true, pid: 11, session_id: a });
			await Promise.race([
				writingA.promise,
				original.quiesce().then(() => {
					throw new Error("A settled before the SID write");
				}),
			]);
			expect(commits.slice(allocatedAtAck)).toEqual([
				{ key: adoptedKey(a), value: oldKey },
			]);
			let result: unknown;
			const lookup = startupForSession(auth(), relay, b).then(
				(owner) => {
					result = owner?.snapshot();
				},
				(error: unknown) => {
					result = error;
				},
			);
			// All unblocked storage operations are microtasks. Observe before
			// releasing A (no test timeout as a proxy for isolation).
			await new Promise<void>((resolve) => setImmediate(resolve));
			const beforeA = result;
			try {
				if (ending === "rejects")
					releaseA.reject(new Error("A's write refused"));
				else releaseA.resolve();
				await Promise.all([lookup, original.quiesce()]);
			} finally {
				beforeRecordSave = null;
			}
			expect(sendPersistedCommand).not.toHaveBeenCalled();
			if (ending === "rejects")
				expect(result).toMatchObject({ sessionId: b, queue: queueB });
			expect(beforeA).toMatchObject({ sessionId: b, queue: queueB });
			expect(commits.slice(allocatedAtAck).map(({ key }) => key)).toEqual(
				ending === "commits" ? [adoptedKey(a), oldKey] : [adoptedKey(a)],
			);
			if (ending === "commits")
				console.info(
					`START ACK: 0 locator writes before POST (${prePost.length} existing startup writes); 1 locator after ACK (${oldKey.length} characters), then SID record`,
				);
			const reads: string[] = [];
			beforeStoreRead = (key) => {
				reads.push(key);
			};
			try {
				await expect(
					startupForSession(auth(), relay, "missing"),
				).resolves.toBeNull();
				expect(reads).toEqual([adoptedKey("missing"), indexKeyFor("missing")]);
			} finally {
				beforeStoreRead = null;
			}
		},
	);

	it.each([
		"SID committed after pointer",
		"SID committed before pointer",
		"SID interrupted",
		"locator refused",
		"New pointer refused",
	] as const)(
		"R4-1: a cold exact lookup after the Resume witness (%s)",
		async (outcome) => {
			const sid = "confirmed-resume";
			const adopted =
				outcome !== "SID interrupted" && outcome !== "locator refused";
			const rotated = outcome !== "New pointer refused";
			const images = [{ mime_type: "image/png" as const, data_b64: "YWJj" }];
			const startSession = vi.fn(async () => {
				throw new RelayError("rejected", "Live owner not yet confirmed", {
					status: 409,
					code: "create_indeterminate",
					sessionId: sid,
				});
			});
			const resumeSession = vi.fn(async () => ({
				session_id: sid,
				pid: 17,
				starting: true,
			}));
			const stop = vi.fn();
			const relay = {
				startSession,
				resumeSession,
				sessionStream: (
					_sid: string,
					handlers: Parameters<RelayEndpoints["sessionStream"]>[1],
				) => ({
					stop,
					connection: {
						start: () =>
							handlers.onFrame({
								kind: "projection",
								data: { session_id: sid, pid: 17, heartbeat_stale: false },
							} as Parameters<typeof handlers.onFrame>[0]),
					},
				}),
			} as unknown as RelayEndpoints;
			noteDurableStart(relay, keyedCapabilities);
			sendPersistedCommand.mockClear();
			const original = await openStartup(auth(), relay);
			await original.configure({ cwd: "/home/fixture" });
			original.edit("original text", images);
			await original.enqueue();
			await original.settled();
			const queue = original.snapshot().queue;
			expect(queue).toEqual([
				expect.objectContaining({
					command_id: expect.any(String),
					text: "original text",
					images,
				}),
			]);
			expect(original.snapshot()).toMatchObject({
				phase: "recover",
				sessionId: null,
			});
			const originalId = records.get(activeKey(scope));
			const originalKey = JSON.stringify([scope, originalId]);
			const indexKey = indexKeyFor(sid);
			// Isolate post-witness startup commits from optional editor mirroring.
			recoveryAuthority = null;
			if (outcome === "locator refused") refusedWrite = adoptedKey(sid);
			if (!rotated) refusedWrite = activeKey(scope);
			const allocatedAtWitness = commits.length;
			const atPointer = Promise.withResolvers<void>();
			const finishPointer = Promise.withResolvers<void>();
			if (outcome === "SID committed before pointer")
				beforeStoreWrite = (key) => {
					if (key !== activeKey(scope)) return;
					atPointer.resolve();
					return finishPointer.promise;
				};
			const writing = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			beforeRecordSave = (record) => {
				if (record.sessionId !== sid) return;
				writing.resolve();
				return release.promise;
			};
			const resuming = original.resumeHeld();
			try {
				// The storage barrier is after the matching live frame, not after the ACK.
				if (outcome === "locator refused") await resuming;
				else
					await Promise.race([
						writing.promise,
						resuming.then(() => {
							throw new Error("Resume settled before the witnessed SID write");
						}),
					]);
				expect(stop).toHaveBeenCalledOnce();
				expect(resumeSession).toHaveBeenCalledExactlyOnceWith(
					sid,
					expect.any(Function),
				);
				if (rotated) {
					const opening = openStartup(auth(), relay, true);
					if (outcome === "SID committed before pointer") {
						await Promise.race([
							atPointer.promise,
							opening.then(() => {
								throw new Error("New bypassed the pointer fence");
							}),
						]);
						release.resolve();
						await resuming;
						expect(records.get(activeKey(scope))).toBe(originalId);
						finishPointer.resolve();
					}
					const fresh = await opening;
					expect(fresh).not.toBe(original);
					expect(fresh.snapshot()).toMatchObject({
						sessionId: null,
						queue: [],
						draft: { text: "", images: [] },
					});
				} else {
					await expect(openStartup(auth(), relay, true)).rejects.toThrow(
						"storage write refused",
					);
				}
			} finally {
				beforeRecordSave = null;
				beforeStoreWrite = null;
				refusedWrite = null;
				finishPointer.resolve();
				// Release only the SID record in the committed cases. A crashed
				// runtime's interrupted writes never complete in the restarted one.
				if (adopted) {
					release.resolve();
					await resuming;
				}
			}
			expect(sendPersistedCommand).not.toHaveBeenCalled();
			expect(startSession).toHaveBeenCalledOnce();
			const adoptionWrites = commits
				.slice(allocatedAtWitness)
				.filter(({ key }) => key === originalKey || key === adoptedKey(sid));
			expect(adoptionWrites.map(({ key }) => key)).toEqual(
				outcome === "locator refused"
					? []
					: adopted
						? [adoptedKey(sid), originalKey]
						: [adoptedKey(sid)],
			);
			if (adopted)
				console.info(
					`EXACT RESUME: ${adoptionWrites.length} committed startup writes, ${adoptionWrites[0]?.value.length} locator characters; locator then SID record`,
				);
			const saved = JSON.parse(
				records.get(originalKey) ?? "null",
			) as StartupRecord | null;
			expect(saved).toMatchObject({
				phase: adopted ? "ready" : "recover",
				sessionId: adopted ? sid : null,
				queue,
			});
			expect(saved?.recoverySessionId).toBe(adopted ? undefined : sid);
			expect(records.has(indexKey)).toBe(false);
			expect(records.get(activeKey(scope)) !== originalId).toBe(rotated);

			// New JS loses pending adapter writes, not durable bytes. No vault
			// reconciliation or active-pointer swap can explain this lookup.
			writes.clear();
			recoveryAuthority = null;
			vi.resetModules();
			const restarted = await import("./startup-runtime");
			const committed = [...records];
			const reopened = await restarted.startupForSession(auth(), relay, sid);
			expect([...records]).toEqual(committed);
			if (adopted) {
				expect(reopened).not.toBe(original);
				expect(reopened?.snapshot()).toMatchObject({ sessionId: sid, queue });
			} else {
				// The locator alone is not a committed adoption or send authority.
				expect(reopened).toBeNull();
			}
			const active = await restarted.openStartup(auth(), relay);
			if (rotated) {
				expect(active).not.toBe(reopened);
				expect(active.snapshot()).toMatchObject({
					sessionId: null,
					queue: [],
					draft: { text: "", images: [] },
				});
			} else {
				expect(active).toBe(reopened);
				const retryNew = await restarted.openStartup(auth(), relay, true);
				expect(retryNew.snapshot()).toMatchObject({
					sessionId: null,
					queue: [],
				});
				expect(records.get(indexKey)).toBe(originalKey);
			}
			const retiredAuth = auth();
			authorization = { ...retiredAuth, revision: 2 };
			expect(
				await restarted.startupForSession(retiredAuth, relay, sid),
			).toBeNull();
			authorization = { scope: "foreign-for-same-sid", revision: 3 };
			expect(await restarted.startupForSession(auth(), relay, sid)).toBeNull();

			if (rotated && adopted) {
				const surrogate = JSON.stringify([
					scope,
					"00000000-0000-4000-8000-000000500006",
				]);
				records.set(indexKey, surrogate);
				records.set(
					surrogate,
					JSON.stringify({ ...saved, scope: surrogate, queue: [] }),
				);
				authorization = retiredAuth;
				// Even a warmed draft-only owner loses to a validated adoption.
				records.delete(adoptedKey(sid));
				const draftOnly = await restarted.startupForSession(
					retiredAuth,
					relay,
					sid,
				);
				expect(draftOnly?.snapshot().queue).toEqual([]);
				records.set(adoptedKey(sid), originalKey);
				expect(
					(
						await restarted.startupForSession(retiredAuth, relay, sid)
					)?.snapshot().queue,
				).toEqual(queue);
				legacyRace.enabled = true;
				legacyRace.calls = 1;
				try {
					await expect(
						restarted.startupForSession(retiredAuth, relay, sid),
					).resolves.toBeNull();
				} finally {
					legacyRace.enabled = false;
				}
				vi.resetModules();
				const cold = await import("./startup-runtime");
				authorization = retiredAuth;
				const reading = Promise.withResolvers<void>();
				const unblock = Promise.withResolvers<void>();
				beforeStoreRead = (key) => {
					if (key !== originalKey) return;
					reading.resolve();
					return unblock.promise;
				};
				const lookup = cold.startupForSession(retiredAuth, relay, sid);
				try {
					await Promise.race([
						reading.promise,
						lookup.then(() => {
							throw new Error(
								"lookup returned before reading the adopted record",
							);
						}),
					]);
					authorization = { ...retiredAuth, revision: 2 };
				} finally {
					beforeStoreRead = null;
					unblock.resolve();
				}
				await expect(lookup).resolves.toBeNull();
			}
			expect(sendPersistedCommand).not.toHaveBeenCalled();
		},
	);

	it.each(["foreign key", "corrupt record", "wrong SID"] as const)(
		"an adopted locator does not give malformed or mismatched records authority (%s)",
		async (kind) => {
			const sid = "unowned-exact";
			const key = JSON.stringify([
				kind === "foreign key" ? "foreign" : scope,
				"00000000-0000-4000-8000-000000500011",
			]);
			records.set(adoptedKey(sid), key);
			records.set(
				key,
				kind === "corrupt record"
					? "not json"
					: JSON.stringify({
							version: 1,
							scope: key,
							phase: "ready",
							sessionId: "wrong-sid",
							selection: null,
							queue: [],
							draft: { text: "not yours", images: [] },
						}),
			);
			const { StartupCoordinator } = await import("./startup-coordinator");
			const runtime = await import("./startup-runtime");
			const bind = vi.spyOn(StartupCoordinator.prototype, "bind");
			try {
				await expect(
					runtime.startupForSession(auth(), client, sid),
				).resolves.toBeNull();
				expect(bind).not.toHaveBeenCalled();
				const released = JSON.stringify([
					scope,
					"00000000-0000-4000-8000-000000500012",
				]);
				records.set(indexKeyFor(sid), released);
				records.set(
					released,
					JSON.stringify({
						version: 1,
						scope: released,
						phase: "ready",
						sessionId: sid,
						selection: null,
						queue: [],
						draft: { text: "released draft", images: [] },
					}),
				);
				expect(
					(await runtime.startupForSession(auth(), client, sid))?.snapshot(),
				).toMatchObject({
					sessionId: sid,
					queue: [],
					draft: { text: "released draft", images: [] },
				});
			} finally {
				bind.mockRestore();
			}
		},
	);

	it("New on an untouched empty draft reuses the same owner instead of leaking ids", async () => {
		const first = await openStartup(auth(), client);
		first.resume();
		const pointer = records.get(activeKey(scope));

		const again = await openStartup(auth(), client, true);

		expect(again).toBe(first);
		expect(records.get(activeKey(scope))).toBe(pointer);
	});
});

describe("the runtime's start dependency is the agent/team gate (PR #358 F3)", () => {
	beforeEach(() => {
		records.clear();
		writes.clear();
		commits.length = 0;
		recoveryRecords.clear();
		recoveryAuthority = "owner-a";
		scope = `scope-gate-${++scopeCounter}`;
		authorization = { scope, revision: 1 };
	});

	it("sends nothing for a team until the relay's live frame licensed it, then sends it", async () => {
		/* Through `openStartup`'s own `dependencies().start` — where the bytes
		 *  leave, and the path a RESTORED record replays by before the home has
		 *  rendered. RED if `startup-runtime.ts` went back to
		 *  `client.startSession(selection)`: the team would be posted unlicensed. */
		const sent: unknown[] = [];
		const relay = {
			sessions: async () => ({ capabilities: {} }),
			startSession: async (request: unknown) => {
				sent.push(request);
				return { ok: true as const, pid: 1, session_id: "gated-session" };
			},
		} as unknown as RelayEndpoints;
		const startup = await openStartup(auth(), relay);
		startup.resume();
		await startup.configure({ cwd: "/home/fixture", team: "lopdev" });
		startup.edit("hello team", []);
		await startup.enqueue();
		await startup.quiesce();
		expect(sent).toStrictEqual([]);
		expect(startup.snapshot().phase).toBe("refused");

		noteStartTargetSupport(relay, { agent: true, team: true });
		await startup.retry();
		await startup.quiesce();
		expect(sent).toStrictEqual([{ cwd: "/home/fixture", team: "lopdev" }]);
	});

	it.each(["command", "resume"] as const)(
		"New retires a startup %s before delayed credentials reach fetch",
		async (effect) => {
			const sid = "exact-foreground";
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			let authCalls = 0;
			const paths: string[] = [];
			const heldImage = { mime_type: "image/png" as const, data_b64: "YWJj" };
			// Earlier cold fixtures reset modules. Keep the sender's typed veto,
			// transport, capability proof and coordinator in one JS generation.
			const runtime = await import("./startup-runtime");
			const { RelayEndpoints } = await import("@/relay/endpoints");
			const { RelayHttpClient } = await import("@/relay/http");
			const { noteDurableStart } = await import(
				"@/features/home/start-targets"
			);
			const relay = new RelayEndpoints(
				new RelayHttpClient({
					baseUrl: "http://fixture.invalid",
					auth: async () => {
						if (++authCalls === 2) {
							entered.resolve();
							await release.promise;
						}
						return { cookie: null, origin: null, credentials: "omit" };
					},
					fetchImpl: async (input) => {
						const path = new URL(String(input)).pathname;
						paths.push(path);
						if (path !== "/api/sessions/start")
							return Response.json(
								effect === "resume"
									? { session_id: sid, pid: 17 }
									: { ok: true, detail: "prompt admitted" },
							);
						return effect === "resume"
							? Response.json(
									{
										error: "unconfirmed",
										code: "create_indeterminate",
										session_id: sid,
									},
									{ status: 409 },
								)
							: Response.json({ ok: true, pid: 17, session_id: sid });
					},
				}),
			);
			noteDurableStart(relay, keyedCapabilities);
			const real = await vi.importActual<typeof import("@/relay/send-command")>(
				"@/relay/send-command",
			);
			const envelopes = new RetryEnvelopeStore({
				store: memoryEnvelopeStore(),
			});
			sendPersistedCommand.mockImplementation(async (input) => {
				await real.sendPersistedCommand({ ...input, envelopes });
			});
			const original = await runtime.openStartup(auth(), relay);
			await original.configure({ cwd: "/synthetic" });
			original.edit("original foreground text", [heldImage]);
			await original.enqueue();
			if (effect === "resume") await original.settled();
			const operation =
				effect === "resume" ? original.resumeHeld() : original.quiesce();
			try {
				await Promise.race([
					entered.promise,
					operation.then(() => {
						throw new Error("startup effect missed the credential barrier");
					}),
				]);
				const queue = original.snapshot().queue;
				expect(queue).toHaveLength(1);
				const next = await runtime.openStartup(auth(), relay, true);
				expect(next.snapshot().queue).toEqual([]);
				release.resolve();
				await operation;
				expect(paths).toEqual(["/api/sessions/start"]);
				expect(original.snapshot().queue).toEqual(queue);
				if (effect === "command") {
					const current = await runtime.startupForSession(auth(), relay, sid);
					expect(current?.snapshot()).toMatchObject({ phase: "ready", queue });
					expect(await envelopes.peek(sid)).toBeNull();
					current?.resume();
					await current?.settled();
					expect(paths).toEqual([
						"/api/sessions/start",
						`/api/sessions/${sid}/command`,
					]);
					expect(current?.snapshot().queue).toEqual([]);
				} else expect(original.snapshot().sessionId).toBeNull();
			} finally {
				release.resolve();
				await operation;
				sendPersistedCommand.mockReset();
			}
		},
	);

	it.each([
		"keyed generation",
		"REST to keyed",
		"keyed to legacy",
		"legacy to keyed",
		"legacy generation replaced by legacy",
		"current legacy",
		"proof withdrawn",
		"foreground retired at the replacement fence",
		"authorization retired",
		"remote refusal with the same code",
	] as const)(
		"R4-2: only a saved keyed body can replace a stale pre-fetch proof (%s)",
		async (scenario) => {
			const cold = scenario === "REST to keyed";
			const succeeds =
				cold ||
				scenario === "keyed generation" ||
				scenario === "current legacy";
			const legacy =
				scenario === "legacy to keyed" ||
				scenario === "legacy generation replaced by legacy" ||
				scenario === "current legacy";
			const remote = scenario === "remote refusal with the same code";
			const rotate = () => {
				noteDurableStart(relay, null);
				noteDurableStart(relay, keyedCapabilities);
			};
			const requests: { path: string; method?: string; body: unknown }[] = [];
			let retireForeground = () => {};
			let authorizations = 0;
			const relay = new RelayEndpoints(
				new RelayHttpClient({
					baseUrl: "http://fixture.invalid",
					auth: async () => {
						++authorizations;
						// Both the old and replacement proofs must survive the credential await.
						if (cold && authorizations === 2) rotate();
						if (
							scenario === "foreground retired at the replacement fence" &&
							authorizations === 1
						)
							retireForeground();
						if (scenario === "authorization retired" && authorizations === 1) {
							rotate();
							authorization = null;
						}
						return { cookie: null, origin: null, credentials: "omit" };
					},
					fetchImpl: async (input, init) => {
						const path = new URL(String(input)).pathname;
						requests.push({
							path,
							method: init?.method,
							body:
								typeof init?.body === "string" ? JSON.parse(init.body) : null,
						});
						if (path === "/api/sessions")
							return Response.json({
								sessions: [],
								degraded: [],
								capabilities: keyedCapabilities,
							});
						if (path === "/api/sessions/start") {
							if (remote) {
								rotate(); // A positive current proof exists, but the first POST left.
								return Response.json(
									{
										error: "capability changed",
										code: "create_capability_unconfirmed",
									},
									{ status: 409 },
								);
							}
							return Response.json({ ok: true, pid: 1, session_id: "correct" });
						}
						if (path === "/api/sessions/correct/command")
							return Response.json({ ok: true, detail: "prompt admitted" });
						throw new Error(`unexpected fixture request ${path}`);
					},
				}),
			);
			if (!cold) noteDurableStart(relay, legacy ? {} : keyedCapabilities);
			const startup = await openStartup(auth(), relay);
			retireForeground = () => startup.pause();
			await startup.configure({ cwd: "/home/fixture" });
			startup.edit("saved prompt", []);
			const committed: StartupRecord[] = [];
			beforeRecordSave = (record) => {
				if (record.phase !== "starting") return;
				committed.push(record);
				switch (scenario) {
					case "keyed generation":
					case "foreground retired at the replacement fence":
						rotate();
						break;
					case "keyed to legacy":
						noteDurableStart(relay, {});
						break;
					case "legacy to keyed":
						noteDurableStart(relay, keyedCapabilities);
						break;
					case "legacy generation replaced by legacy":
						noteDurableStart(relay, null);
						noteDurableStart(relay, {});
						break;
					case "proof withdrawn":
						noteDurableStart(relay, null);
						break;
				}
			};
			// The production sender and HTTP client count actual fetches, not attempted
			// calls to startSession that the post-credential fence might still veto.
			const real = await vi.importActual<typeof import("@/relay/send-command")>(
				"@/relay/send-command",
			);
			const envelopes = new RetryEnvelopeStore({
				store: memoryEnvelopeStore(),
			});
			sendPersistedCommand.mockClear().mockImplementation(async (input) => {
				await real.sendPersistedCommand({ ...input, envelopes });
			});
			try {
				await startup.enqueue();
				await startup.settled();
				expect(committed).toHaveLength(1);
				const [saved] = committed;
				if (!saved) throw new Error("no persisted start body");
				if (legacy) expect(saved.createRequestId).toBeUndefined();
				else expect(saved.createRequestId).toEqual(expect.any(String));
				expect(requests).toEqual([
					...(cold
						? [{ path: "/api/sessions", method: "GET", body: null }]
						: []),
					...(succeeds || remote
						? [
								{
									path: "/api/sessions/start",
									method: "POST",
									body: legacy
										? saved.selection
										: {
												...saved.selection,
												create_request_id: saved.createRequestId,
											},
								},
							]
						: []),
					...(succeeds
						? [
								{
									path: "/api/sessions/correct/command",
									method: "POST",
									body: expect.objectContaining({
										text: "saved prompt",
										command_id: saved.queue[0]?.command_id,
									}),
								},
							]
						: []),
				]);
				expect(sendPersistedCommand).toHaveBeenCalledTimes(succeeds ? 1 : 0);
				if (succeeds) {
					expect(startup.snapshot()).toMatchObject({
						phase: "ready",
						sessionId: "correct",
						queue: [],
					});
				} else if (scenario !== "authorization retired") {
					expect(startup.snapshot()).toMatchObject({
						phase: "unconfirmed",
						startHold: "capability",
						queue: saved.queue,
					});
				} else {
					expect(startup.snapshot().sessionId).toBeNull();
				}
				if (scenario === "foreground retired at the replacement fence")
					expect(authorizations).toBe(1);
			} finally {
				beforeRecordSave = null;
				sendPersistedCommand.mockReset();
			}
		},
	);
});
