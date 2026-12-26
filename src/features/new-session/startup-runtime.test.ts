import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RelayEndpoints } from "@/relay/endpoints";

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
		get: async (key: string) => records.get(key) ?? null,
		set: async (key: string, value: string) => {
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
	writeRecoveryDraft: async (
		key: string,
		value: string | (() => string),
		scope: string,
	) => {
		if (authorization?.scope === scope)
			recoveryRecords.set(key, typeof value === "function" ? value() : value);
	},
}));
vi.mock("@/features/session/envelope-store", () => ({
	envelopeStoreFor: () => ({}),
}));
vi.mock("@/relay/send-command", () => ({
	sendPersistedCommand: async () => undefined,
}));

const { openStartup } = await import("./startup-runtime");
// The gate checks instanceof. Load its error class alongside this runtime,
// before the earlier restart cases reset the module registry.
const { RelayError } = await import("@/relay/errors");
/* Loaded with `openStartup`, so it is the SAME module instance the runtime's
 *  `gatedStart` reads its licence register from: tests below reset the module
 *  registry, and a later import would hand back a fresh, empty register. */
const { noteStartTargetSupport, startTargetSupport } = await import(
	"@/features/home/start-targets"
);

const auth = () => {
	if (authorization === null) throw new Error("missing authorization");
	return authorization;
};
const activeKey = (forScope: string) => JSON.stringify([forScope, "active"]);

/* A create that can never be confirmed: no RelayError, so the coordinator
 * classifies it `ambiguous` — the state UX U1 trapped Home in. */
const client = {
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

	it.each(["start_target_registry_unavailable", "start_target_unsaved"])(
		"keeps a definite 503 %s correctable",
		async (code) => {
			for (const keyed of [false, true]) {
				const relay = {
					startSession: async (request: { team?: string }) => {
						if (request.team)
							throw new RelayError("computer-offline", code, {
								status: 503,
								code,
							});
						return { session_id: "corrected" };
					},
				} as unknown as RelayEndpoints;
				noteStartTargetSupport(relay, {
					agent: true,
					team: true,
					receipts: keyed ? { effort: true } : undefined,
				});
				scope = `scope-gate-${++scopeCounter}`;
				authorization = { scope, revision: 1 };
				const owner = await openStartup(auth(), relay);
				await owner.configure({ cwd: "/fixture", team: "fixture" });
				owner.edit("held", []);
				await owner.enqueue();
				await owner.settled();
				expect(owner.snapshot().phase).toBe("refused");
				expect(owner.snapshot().queue[0]?.text).toBe("held");
				await owner.configure({ cwd: "/fixture" }, true);
				await owner.settled();
				expect(owner.snapshot().sessionId).toBe("corrected");
				expect(owner.snapshot().queue).toEqual([]);
			}
		},
	);
	it.each([400, 409])(
		"reopens the exact parked FIFO after New and Start %s, without auto-resume",
		async (status) => {
			const runtime = await import("./startup-runtime");
			const { RelayError } = await import("@/relay/errors");
			const gate = await import("@/features/home/start-targets");
			const sid = "abc123abc123";
			const held = Promise.withResolvers<{ session_id: string }>();
			const relay = {
				startSession: vi
					.fn()
					.mockReturnValueOnce(held.promise)
					.mockResolvedValue({ session_id: sid }),
				resumeSession: vi.fn(async () => ({ session_id: sid })),
			} as unknown as RelayEndpoints;
			gate.noteStartTargetSupport(relay, {
				agent: false,
				team: false,
				receipts: { effort: false },
			});
			const prior = await runtime.openStartup(auth(), relay);
			await prior.configure({ cwd: "/fixture" });
			prior.edit("original", [{ mime_type: "image/png", data_b64: "YQ==" }]);
			const admission = prior.enqueue();
			const fresh = await runtime.openStartup(auth(), relay, true);
			fresh.edit("newer", []);
			await admission;
			await fresh.flush();
			const head = prior.snapshot().queue[0];
			held.reject(
				new RelayError("rejected", "refusal", {
					status,
					startReceiptSessionId: status === 409 ? sid : undefined,
				}),
			);
			await prior.settled();
			expect(prior.snapshot().phase).toBe(
				status === 409 ? "unconfirmed" : "refused",
			);
			expect(await runtime.parkedStartups(auth(), relay, fresh)).toEqual([
				prior,
			]);
			vi.resetModules();
			const cold = await import("./startup-runtime");
			const coldGate = await import("@/features/home/start-targets");
			coldGate.noteStartTargetSupport(relay, {
				agent: false,
				team: false,
				receipts: { effort: false },
			});
			const active = await cold.openStartup(auth(), relay);
			const [parked] = await cold.parkedStartups(auth(), relay, active);
			if (!parked) throw new Error("lost queue");
			const reopened = await cold.openStartup(auth(), relay, parked);
			reopened.resume();
			await reopened.settled();
			expect(reopened.snapshot().queue).toEqual([head]);
			expect(reopened.snapshot().sessionId).toBeNull();
			expect(relay.resumeSession).not.toHaveBeenCalled();
			expect(relay.startSession).toHaveBeenCalledOnce();
			await reopened.retry();
			await reopened.settled();
			expect(reopened.snapshot().delivered).toEqual([head]);
			expect(relay.resumeSession).toHaveBeenCalledTimes(status === 409 ? 1 : 0);
			expect(active.snapshot().draft.text).toBe("newer");
			expect(await cold.parkedStartups(auth(), relay, reopened)).toContain(
				active,
			);
		},
	);
	it("keeps the exact first send while probing another SID, refocusing and opening New", async () => {
		const entered = Promise.withResolvers<void>();
		const start = Promise.withResolvers<{ session_id: string }>();
		const relay = {
			startSession: vi.fn(() => {
				entered.resolve();
				return start.promise;
			}),
		} as unknown as RelayEndpoints;
		const runtime = await import("./startup-runtime");
		const owner = await runtime.openStartup(auth(), relay);
		await owner.configure({ cwd: "/fixture" });
		const image = { mime_type: "image/png", data_b64: "Yg==" };
		owner.edit("first", [image]);
		await owner.enqueue();
		await entered.promise;
		const queued = owner.snapshot().queue[0];
		owner.detach();
		expect(
			await runtime.startupForSession(auth(), relay, "different"),
		).toBeNull();
		expect(await runtime.openStartup(auth(), relay)).toBe(owner);
		owner.resume();
		const fresh = await runtime.openStartup(auth(), relay, true);
		fresh.edit("next", []);
		start.resolve({ session_id: "exact" });
		await owner.settled();
		expect(relay.startSession).toHaveBeenCalledOnce();
		expect(owner.snapshot().delivered).toEqual([queued]);
		expect(queued).toMatchObject({ text: "first", images: [image] });
		expect(fresh.snapshot()).toMatchObject({
			sessionId: null,
			draft: { text: "next" },
		});
		expect(await runtime.startupForSession(auth(), relay, "exact")).toBe(owner);
	});
	it.each(["route", "support", "auth"])(
		"withdraws %s while start credentials resolve, before physical fetch",
		async (reason) => {
			const { RelayEndpoints } = await import("@/relay/endpoints");
			const { RelayHttpClient } = await import("@/relay/http");
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }));
			const relay = new RelayEndpoints(
				new RelayHttpClient({
					baseUrl: "http://127.0.0.1:1",
					fetchImpl,
					auth: async () => {
						entered.resolve();
						await release.promise;
						return { credentials: "omit", origin: null, cookie: null };
					},
				}),
			);
			noteStartTargetSupport(relay, {
				agent: false,
				team: false,
				receipts: { effort: false },
			});
			const startup = await openStartup(auth(), relay);
			await startup.configure({ cwd: "/fixture" });
			startup.edit("keep", []);
			await startup.enqueue();
			await entered.promise;
			if (reason === "support") noteStartTargetSupport(relay, null);
			if (reason === "route") startup.pause();
			if (reason === "auth") authorization = null;
			release.resolve();
			await startup.settled();
			expect(fetchImpl).not.toHaveBeenCalled();
			expect(startup.snapshot().queue[0]?.text).toBe("keep");
		},
	);
	it("retries a legacy pre-fetch credential fault only on an explicit gesture", async () => {
		const { RelayEndpoints } = await import("@/relay/endpoints");
		const { RelayHttpClient } = await import("@/relay/http");
		const runtime = await import("./startup-runtime");
		let first = true;
		const fetchImpl = vi.fn(async () =>
			Response.json({ ok: true, pid: 1, session_id: "exact" }),
		);
		const relay = new RelayEndpoints(
			new RelayHttpClient({
				baseUrl: "http://127.0.0.1:1",
				fetchImpl,
				auth: async () => {
					if (first) {
						first = false;
						throw new Error("no credential");
					}
					return { credentials: "omit", origin: null, cookie: null };
				},
			}),
		);
		const owner = await runtime.openStartup(auth(), relay);
		await owner.configure({ cwd: "/fixture" });
		owner.edit("keep", []);
		await owner.enqueue();
		await owner.settled();
		expect(owner.snapshot().phase).toBe("refused");
		owner.detach();
		owner.resume();
		await owner.settled();
		expect(fetchImpl).not.toHaveBeenCalled();
		await owner.retry();
		await owner.settled();
		expect(fetchImpl).toHaveBeenCalledOnce();
		expect(owner.snapshot().delivered).toHaveLength(1);
	});
	it("uses only a live v1 receipt, with the original body after a transient lost response", async () => {
		const bodies: unknown[] = [];
		const relay = {
			startSession: async (request: unknown) => {
				bodies.push(request);
				if (bodies.length === 1) throw new Error("response lost");
				return { ok: true, pid: 1, session_id: "original" };
			},
		} as unknown as RelayEndpoints;
		noteStartTargetSupport(
			relay,
			startTargetSupport({
				session_start: { version: 1, durable_idempotency: true },
			} as import("@/contracts").Capabilities),
		);
		const startup = await openStartup(auth(), relay);
		await startup.configure({ cwd: "/fixture" });
		startup.edit("first", []);
		await startup.enqueue();
		await startup.settled();
		expect(bodies[0]).toMatchObject({ create_request_id: expect.any(String) });
		await startup.retry();
		await startup.settled();
		expect(bodies).toEqual([bodies[0], bodies[0]]);
		expect(startup.snapshot().sessionId).toBe("original");
	});
	it("sends nothing for a team until the relay's live frame licensed it, then sends it", async () => {
		/* Through `openStartup`'s own `dependencies().start` — where the bytes
		 *  leave, and the path a RESTORED record replays by before the home has
		 *  rendered. RED if `startup-runtime.ts` went back to
		 *  `client.startSession(selection)`: the team would be posted unlicensed. */
		const sent: unknown[] = [];
		const relay = {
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
});
