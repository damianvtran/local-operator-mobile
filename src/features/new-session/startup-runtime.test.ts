import { beforeEach, describe, expect, it, vi } from "vitest";
import { RelayEndpoints } from "@/relay/endpoints";
import { RelayError } from "@/relay/errors";
import { RelayHttpClient } from "@/relay/http";
import {
	memoryEnvelopeStore,
	RetryEnvelopeStore,
} from "@/relay/retry-envelope";
import type { SendCommandInput } from "@/relay/send-command";
import type { StartupRecord } from "./startup-coordinator";

/* The real runtime module owns module-level maps and platform storage, so the
 * only seams replaced here are the ones it cannot run without in Node: the
 * device store, the authorization owner, UUID minting and the relay's persisted
 * command path. The coordinator itself is the production class. */

const records = new Map<string, string>();
const recoveryRecords = new Map<string, string>();
let authorization: { scope: string; revision: number } | null = null;
let recoveryAuthority: string | null = "owner-a";
const legacyRace = { enabled: false, calls: 0 };
let counter = 0;
let beforeRecordSave: ((record: StartupRecord) => void | Promise<void>) | null =
	null;
let interruptedIndex: string | null = null;
let refusedWrite: string | null = null;
let beforeStoreRead: ((key: string) => void | Promise<void>) | null = null;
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
		keys: async () => [...records.keys()],
		get: async (key: string) => {
			const barrier = beforeStoreRead?.(key);
			if (barrier) await barrier;
			return records.get(key) ?? null;
		},
		set: async (key: string, value: string) => {
			if (key === refusedWrite) throw new Error("storage write refused");
			// Power loss before the index commits: this write never reaches the
			// durable map, including when the test imports a fresh JS runtime.
			if (key === interruptedIndex) await new Promise<void>(() => {});
			if (beforeRecordSave && value.startsWith("{")) {
				const barrier = beforeRecordSave(JSON.parse(value));
				if (barrier) await barrier;
			}
			records.set(key, value);
		},
		clear: async () => {
			records.clear();
		},
	},
}));
vi.mock("@/connection/startup-authorization", () => ({
	getStartupAuthorization: () => authorization,
	registerStartupAuthorizationCleanup: () => () => undefined,
}));
vi.mock("@/features/session/device-storage", () => ({
	hasOrdinarySessionDraft: async () =>
		legacyRace.enabled && ++legacyRace.calls > 1,
	draftKey: (sid: string) => `lo-mobile-draft:${sid}`,
}));
vi.mock("@/features/session/draft-recovery", () => ({
	registerRetiringDraftCheckpoint: () => () => {},
	getDraftRecoveryAuthority: () => recoveryAuthority,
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

const { openStartup } = await import("./startup-runtime");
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

	it.each(["SID committed", "SID interrupted", "New journal refused"] as const)(
		"R4-1: a cold exact lookup after the Resume witness (%s)",
		async (outcome) => {
			const sid = "confirmed-resume";
			const adopted = outcome !== "SID interrupted";
			const rotated = outcome !== "New journal refused";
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
			const indexKey = JSON.stringify([scope, "session", sid]);
			interruptedIndex = indexKey;
			if (!rotated) refusedWrite = JSON.stringify([scope, "late-adoptions"]);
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
				await Promise.race([
					writing.promise,
					resuming.then(() => {
						throw new Error("Resume settled before the witnessed SID write");
					}),
				]);
				expect(stop).toHaveBeenCalledOnce();
				expect(resumeSession).toHaveBeenCalledExactlyOnceWith(sid);
				if (rotated) {
					const fresh = await openStartup(auth(), relay, true);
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
				refusedWrite = null;
				// Release only the SID record in the committed cases. A crashed
				// runtime's interrupted writes never complete in the restarted one.
				if (adopted) {
					release.resolve();
					await resuming;
				}
				interruptedIndex = null;
			}
			expect(sendPersistedCommand).not.toHaveBeenCalled();
			expect(startSession).toHaveBeenCalledOnce();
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

			// No vault reconciliation or active-pointer swap can explain this lookup.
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
				// The journal's SID hint is not a committed adoption or send authority.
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
								"lookup returned before reading the journaled record",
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
