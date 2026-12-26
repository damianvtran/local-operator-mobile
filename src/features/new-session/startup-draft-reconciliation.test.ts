import { createServer } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySecureStore, SecureStorage } from "@/connection/storage";
import type { RelayEndpoints } from "@/relay/endpoints";

// Only native bridge ports are replaced. Runtime/coordinator, vault leases,
// auth retirement, ordinary adapters and serialized handoff are production code.
const disk = vi.hoisted(() => ({
	families: new Map<string, Map<string, string>>(),
	failWrite: false,
	failRemove: false,
	removals: 0,
	failedWrites: 0,
	erased: 0,
	uuid: 0,
	beforeSet: null as ((family: string) => Promise<void>) | null,
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-crypto", () => ({
	randomUUID: () =>
		`00000000-0000-4000-8000-${String(++disk.uuid).padStart(12, "0")}`,
}));
vi.mock("expo-file-system", () => ({
	Paths: { document: "memory://documents" },
	File: class {},
	Directory: class {
		exists = false;
		delete() {}
	},
}));
vi.mock("@/features/session/picker-cache", () => ({
	clearNativePickerCache: async () => {},
}));
vi.mock("@/features/session/native-private-store", () => ({
	nativePrivateStore: (family: string) => {
		let bytes = disk.families.get(family);
		if (!bytes) {
			bytes = new Map();
			disk.families.set(family, bytes);
		}
		const store = bytes;
		return {
			get: async (key: string) => store.get(key) ?? null,
			set: async (key: string, value: string) => {
				if (disk.beforeSet) await disk.beforeSet(family);
				if (family === "recovery" && key !== "authority" && disk.failWrite) {
					disk.failedWrites++;
					throw new Error("synthetic vault write failed");
				}
				store.set(key, value);
			},
			remove: async (key: string) => {
				if (family === "recovery") {
					if (disk.failRemove)
						throw new Error("synthetic vault deletion failed");
					disk.removals++;
				}
				store.delete(key);
			},
			keys: async () => [...store.keys()],
			clear: async () => {
				store.clear();
			},
		};
	},
	eraseNativePrivateInstallation: async () => {
		disk.erased++;
		for (const family of disk.families.values()) family.clear();
	},
}));
const client = {
	startSession: async () => {
		throw new Error("a draft must not create a session");
	},
} as unknown as RelayEndpoints;
let storage: SecureStorage;
type ProcessModules = {
	auth: typeof import("@/connection/startup-authorization");
	runtime: typeof import("./startup-runtime");
	recovery: typeof import("@/features/session/draft-recovery");
	ordinary: typeof import("@/features/session/device-storage");
	admitted: { scope: string; revision: number };
};
let processModules: ProcessModules | null = null;
function current(): ProcessModules {
	if (!processModules) throw new Error("fixture has not booted");
	return processModules;
}
async function boot(proof: string | null): Promise<ProcessModules> {
	processModules?.auth.startupAuthorizationLifecycle.suspend();
	vi.resetModules();
	const auth = await import("@/connection/startup-authorization");
	auth.configureStartupAuthorizationStorage({
		read: () => storage.readStartupAuthorization(),
		write: (record) => storage.writeStartupAuthorization(record),
	});
	const runtime = await import("./startup-runtime");
	const recovery = await import("@/features/session/draft-recovery");
	const ordinary = await import("@/features/session/device-storage");
	auth.startupAuthorizationLifecycle.registerCleanup(
		ordinary.clearAuthorizationData,
	);
	const revision = auth.startupAuthorizationLifecycle.getRevision();
	const admitted = await auth.startupAuthorizationLifecycle.admit(
		"native-personal-route",
		revision,
		() =>
			recovery.prepareDraftRecovery(proof, () =>
				auth.startupAuthorizationLifecycle.isCurrent(revision),
			),
		proof,
	);
	if (!admitted) throw new Error("synthetic admission failed");
	return { auth, runtime, recovery, ordinary, admitted };
}
async function restart(proof: string | null) {
	processModules = await boot(proof);
	return processModules;
}
const sid = "synthetic-session";
async function edit(kind: "startup" | "legacy", text: string) {
	const p = current();
	if (kind === "legacy") await p.ordinary.writeDraft(sid, text);
	else {
		const owner = await p.runtime.openStartup(p.admitted, client);
		owner.edit(text, []);
		await owner.flush();
		await p.recovery.awaitDraftRecoveryWrites().catch(() => {});
		await owner.quiesce();
	}
}
async function shown(kind: "startup" | "legacy") {
	const p = current();
	if (kind === "startup")
		return (await p.runtime.openStartup(p.admitted, client)).snapshot().draft
			.text;
	const owner = await p.runtime.startupForSession(p.admitted, client, sid);
	return owner?.snapshot().draft.text ?? (await p.ordinary.readDraft(sid));
}
async function vaultText(kind: "startup" | "legacy") {
	const p = current();
	const raw = await p.recovery.readRecoveryDraft(
		kind === "startup" ? "startup:active" : p.ordinary.draftKey(sid),
		p.admitted.scope,
	);
	return raw === null
		? ""
		: kind === "startup"
			? (JSON.parse(raw) as { text: string }).text
			: raw;
}
beforeEach(() => {
	processModules?.auth.startupAuthorizationLifecycle.suspend();
	processModules = null;
	disk.families.clear();
	disk.failWrite = false;
	disk.failRemove = false;
	disk.removals = 0;
	disk.failedWrites = 0;
	disk.erased = 0;
	disk.beforeSet = null;
	storage = new SecureStorage(memorySecureStore());
});
it.each(["busy", "refused", "legacy", "unlink", "media404", "pending-unlink"])(
	"keeps a Library send addressable across visits (%s)",
	async (scenario) => {
		const p = await restart("owner-a");
		const { RelayEndpoints } = await import("@/relay/endpoints");
		const { RelayHttpClient } = await import("@/relay/http");
		const { OUTBOX_POLICY } = await import("@/features/session/outbox");
		const { noteStartTargetSupport } = await import(
			"@/features/home/start-targets"
		);
		const { readPromptImage } = await import(
			"@/features/library/library-model"
		);
		const { loadFixture } = await import("@/testing/fixtures");
		const asset = loadFixture<{
			body: { rows: import("@/contracts").LibraryAsset[] };
		}>("synthetic/library-listing.json").body.rows[0];
		if (!asset) throw new Error("missing image");
		const commands: string[] = [];
		const previous: string[] = [];
		const starts: string[] = [];
		const links: string[] = [];
		let reads = 0;
		const reading = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const server = createServer(async (req, res) => {
			let body = "";
			for await (const chunk of req) body += String(chunk);
			let answer: unknown = { ok: true, detail: "queued" };
			const path = req.url ?? "";
			if (path.endsWith("/content")) {
				reads++;
				if (scenario === "media404") {
					reading.resolve();
					await release.promise;
					res.writeHead(404, { "content-type": "application/json" });
					res.end(JSON.stringify({ error: "missing" }));
					return;
				}
				res.writeHead(200, { "content-type": "image/png" });
				res.end("original");
				return;
			}
			if (path === "/api/sessions/start") {
				starts.push(body);
				if (scenario === "legacy" && starts.length === 1) {
					res.statusCode = 400;
					answer = {
						error: "invalid_start_selection",
						code: "invalid_start_selection",
					};
				} else answer = { ok: true, pid: 1, session_id: sid };
			} else if (path === "/api/sessions/old/command") {
				previous.push(body);
				if (scenario === "pending-unlink" && previous.length === 1) {
					res.statusCode = 422;
					answer = { error: "refused" };
				}
			} else if (path === `/api/sessions/${sid}/command`) {
				commands.push(body);
				const failure =
					scenario === "busy"
						? [503]
						: scenario === "refused"
							? [504, 422]
							: [];
				const status = failure[commands.length - 1];
				if (status) {
					res.statusCode = status;
					answer = { error: "busy" };
				}
			} else if (path.endsWith("/chat")) {
				links.push(JSON.parse(body).session_id);
				answer = { chat: { session_id: sid } };
			} else res.statusCode = 404;
			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify(answer));
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		try {
			const address = server.address();
			if (!address || typeof address === "string")
				throw new Error("loopback bind");
			const relay = new RelayEndpoints(
				new RelayHttpClient({
					baseUrl: `http://127.0.0.1:${address.port}`,
					fetchImpl: globalThis.fetch,
					auth: () => ({ cookie: null, origin: null, credentials: "omit" }),
				}),
			);
			if (scenario !== "legacy")
				noteStartTargetSupport(relay, {
					team: false,
					agent: false,
					receipts: { effort: false },
				});
			const context = {
				sessionId: null,
				prepare: async (text: string) => {
					const image = await readPromptImage(
						asset,
						relay,
						OUTBOX_POLICY.attemptTimeoutMs,
					);
					return { text, images: image ? [image] : [] };
				},
				link: async (id: string) => {
					await relay.linkLibraryChat(asset.id, id);
				},
			};
			const open = () =>
				p.runtime.openContextualStartup(p.admitted, relay, asset.id, context);
			if (scenario === "media404") {
				const owner = await open();
				owner.edit("original", []);
				const sending = owner.enqueue();
				await reading.promise;
				owner.edit("newer", []);
				owner.detach();
				release.resolve();
				await sending;
				await owner.settled();
				const cold = await restart("owner-a");
				const restored = await cold.runtime.openContextualStartup(
					cold.admitted,
					relay,
					asset.id,
					context,
				);
				expect(restored.snapshot()).toMatchObject({
					contextCaption: "original",
					draft: { text: "newer" },
					queue: [],
				});
				expect([...starts, ...commands, ...previous, ...links]).toEqual([]);
				return;
			}
			if (scenario === "unlink" || scenario === "pending-unlink") {
				const first = await p.runtime.openContextualStartup(
					p.admitted,
					relay,
					asset.id,
					{ ...context, sessionId: "old" },
				);
				first.edit("first", []);
				await first.enqueue();
				await first.settled();
				first.detach();
				if (scenario === "pending-unlink") {
					expect(first.snapshot().contextRefused).toBe(true);
					const cold = await restart("owner-a");
					const pending = await cold.runtime.openContextualStartup(
						cold.admitted,
						relay,
						asset.id,
						context,
					);
					pending.resume();
					await pending.retry();
					await pending.settled();
					expect(previous).toHaveLength(2);
					expect(previous[1]).toBe(previous[0]);
					expect([...links, ...starts, ...commands]).toEqual([]);
					return;
				}
				expect(first.snapshot()).toMatchObject({
					queue: [],
					sessionId: null,
					deliveredSessionId: "old",
				});
				const next = await open();
				next.resume();
				next.edit("after unlink", []);
				await next.enqueue();
				await next.settled();
				expect(previous.map((body) => JSON.parse(body).text)).toEqual([
					"first",
				]);
				expect(starts).toHaveLength(1);
				expect(commands.map((body) => JSON.parse(body).text)).toEqual([
					"after unlink",
				]);
				expect(links).toEqual([sid]);
				expect(next.snapshot()).toMatchObject({
					queue: [],
					sessionId: null,
					deliveredSessionId: sid,
				});
				return;
			}
			const owner = await open();
			owner.edit("original", []);
			const first = owner.enqueue();
			owner.edit("newer", []);
			owner.detach();
			await first;
			await owner.settled();
			const head = owner.snapshot().queue[0];
			expect(head).toMatchObject({
				text: "original",
				images: [{ data_b64: Buffer.from("original").toString("base64") }],
			});
			expect(links).toEqual([]);
			expect(starts).toHaveLength(1);
			const next = await open();
			expect(next).toBe(owner);
			next.resume();
			await next.enqueue(); // a stale second Send cannot stack an identical instruction
			await next.retry();
			await next.settled();
			if (scenario === "refused") {
				expect(next.snapshot()).toMatchObject({
					phase: "blocked",
					queue: [head],
					draft: { text: "newer" },
				});
				expect(links).toHaveLength(0);
				const cold = await restart("owner-a");
				const restored = await cold.runtime.openContextualStartup(
					cold.admitted,
					relay,
					asset.id,
					context,
				);
				expect(restored.snapshot().queue).toEqual([head]);
				restored.resume();
				await restored.retry();
				await restored.settled();
				expect(restored.snapshot().queue).toHaveLength(0);
			} else expect(next.snapshot().queue).toHaveLength(0);
			expect(next.snapshot().draft.text).toBe("newer");
			expect(starts).toHaveLength(scenario === "legacy" ? 2 : 1);
			expect(reads).toBe(1);
			expect(new Set(commands).size).toBe(1);
			expect(JSON.parse(commands[0] ?? "{}").command_id).toBe(head?.command_id);
			expect(links).toEqual([sid]);
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	},
);

it("does not queue a stale ordinary acknowledgement for each fast vault reply", async () => {
	const p = await restart("owner-a");
	const owner = await p.runtime.openStartup(p.admitted, client);
	const blocked = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	let ordinary = 0;
	disk.beforeSet = async (family) => {
		if (family !== "startup") return;
		ordinary++;
		started.resolve();
		await blocked.promise;
	};
	const image = { mime_type: "image/png", data_b64: "YQ==" };
	owner.edit("", [image]);
	await started.promise;
	for (const text of ["a", "ab", "abc"]) {
		await p.recovery.awaitDraftRecoveryWrites();
		owner.edit(text, owner.snapshot().draft.images);
	}
	await p.recovery.awaitDraftRecoveryWrites();
	blocked.resolve();
	await owner.flush();
	await owner.quiesce();
	expect(ordinary).toBe(3); // First write, latest editor and its acknowledgement.
	expect(owner.snapshot().draft).toEqual({ text: "abc", images: [image] });
});

it("bounds photo checkpoints while both writers are busy and recovers the last edit", async () => {
	const p = await restart("owner-a");
	const owner = await p.runtime.openStartup(p.admitted, client);
	const image = {
		mime_type: "image/jpeg",
		data_b64: "/9j/".repeat(1024 * 1024),
	};
	const blocked = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const writes: string[] = [];
	disk.beforeSet = async (family) => {
		writes.push(family);
		if (writes.includes("startup") && writes.includes("recovery"))
			started.resolve();
		await blocked.promise;
	};
	owner.edit("", [image]);
	await started.promise;
	const images = owner.snapshot().draft.images;
	const text = "Look at this";
	for (let n = 1; n <= text.length; n++)
		owner.edit(text.slice(0, n), owner.snapshot().draft.images);
	blocked.resolve();
	await owner.flush();
	await p.recovery.awaitDraftRecoveryWrites();
	await owner.quiesce();
	// Each writer has just its in-flight photo and one latest value. Ordinary
	// storage also records the acknowledgement of that final vault write.
	expect(writes.filter((f) => f === "recovery")).toHaveLength(2);
	expect(writes.filter((f) => f === "startup")).toHaveLength(3);
	expect(owner.snapshot().draft.images === images).toBe(true);
	await p.auth.startupAuthorizationLifecycle.revoke();
	const fresh = await restart("owner-a");
	const restored = await fresh.runtime.openStartup(fresh.admitted, client);
	expect(restored.snapshot().draft).toEqual({ text, images: [image] });
});
for (const kind of ["startup", "legacy"] as const)
	describe(`${kind}: real vault across JS restart and actual auth retirement`, () => {
		it.each(["", "newer offline text"])(
			"reconciles durable offline edit/discard (%j) before any old vault import",
			async (text) => {
				await restart("owner-a");
				await edit(kind, "old proven text");
				expect(await vaultText(kind)).toBe("old proven text");
				const generation = current().admitted.scope;
				await restart(null);
				expect(current().admitted.scope).toBe(generation);
				expect(await shown(kind)).toBe("old proven text");
				await edit(kind, text);
				// The actual vault has no read/write lease offline; its old committed bytes
				// are genuinely still there, rather than a permissive mock deleting them.
				expect(
					[...(disk.families.get("recovery")?.values() ?? [])].some((value) =>
						value.includes("old proven text"),
					),
				).toBe(true);
				await restart("owner-a");
				expect(current().admitted.scope).toBe(generation);
				expect(await shown(kind)).toBe(text);
				expect(await vaultText(kind)).toBe(text);
				await current().auth.startupAuthorizationLifecycle.revoke();
				await restart("owner-a");
				expect(await shown(kind)).toBe(text);
			},
		);
		it.each(["", "current text before expiry"])(
			"hands pending offline intent (%j) through real revoke/purge into fresh same-owner recovery",
			async (text) => {
				await restart("owner-a");
				await edit(kind, "old proven text");
				await restart(null);
				await edit(kind, text);
				const oldGeneration = current().admitted.scope;
				await current().auth.startupAuthorizationLifecycle.revoke();
				expect(current().auth.getStartupAuthorization()).toBeNull();
				expect(current().recovery.isDraftRecoveryAdmitted()).toBe(false);
				// Checkpointing with cached comparison metadata did not grant read proof.
				expect(
					await current().recovery.readRecoveryDraft(
						"startup:active",
						oldGeneration,
					),
				).toBeNull();
				await restart("owner-a");
				expect(current().admitted.scope).not.toBe(oldGeneration);
				expect(await shown(kind)).toBe(text);
			},
		);
		it.each(["", "current text before explicit reauth"])(
			"hands pending intent (%j) through explicit reauthentication retirement before purge",
			async (text) => {
				await restart("owner-a");
				await edit(kind, "old proven text");
				await restart(null);
				await edit(kind, text);
				await current().auth.startupAuthorizationLifecycle.retire(
					false,
					undefined,
					"reauthenticate",
				);
				expect(current().auth.getStartupAuthorization()).toBeNull();
				expect(current().recovery.isDraftRecoveryAdmitted()).toBe(false);
				await restart("owner-a");
				expect(await shown(kind)).toBe(text);
			},
		);
		it("deletes stale recovery when replacement fails, rather than restoring the predecessor", async () => {
			await restart("owner-a");
			await edit(kind, "old proven text");
			await restart(null);
			await edit(kind, "current offline text");

			disk.failWrite = true;
			await current().auth.startupAuthorizationLifecycle.revoke();
			expect(disk.failedWrites).toBeGreaterThan(0);
			expect(disk.removals).toBeGreaterThan(0);
			disk.failWrite = false;
			await restart("owner-a");
			expect(await shown(kind)).toBe("");
		});
		it("does not purge the durable last copy if replacement AND stale deletion both fail", async () => {
			await restart("owner-a");
			await edit(kind, "old proven text");
			await restart(null);
			await edit(kind, "current offline text");
			disk.failWrite = true;
			disk.failRemove = true;
			await expect(
				current().auth.startupAuthorizationLifecycle.revoke(),
			).rejects.toThrow("deletion failed");
			expect((await storage.readStartupAuthorization())?.state).toBe("active");
			disk.failWrite = false;
			disk.failRemove = false;
			await restart("owner-a");
			expect(await shown(kind)).toBe("current offline text");
		});
		it("a generation without a proven comparison tuple deletes stale recovery instead of claiming its owner", async () => {
			await restart("owner-a");
			await edit(kind, "old proven text");
			await current().auth.startupAuthorizationLifecycle.revoke();
			await restart(null);
			await edit(kind, "unowned offline text");
			await current().auth.startupAuthorizationLifecycle.revoke();
			await restart("owner-a");
			expect(await shown(kind)).toBe("");
		});
		it("a different proven owner purges the prior handoff", async () => {
			await restart("owner-a");
			await edit(kind, "old proven text");
			await restart(null);
			await edit(kind, "current offline text");
			await current().auth.startupAuthorizationLifecycle.revoke();
			await restart("owner-b");
			expect(await shown(kind)).toBe("");
			expect(disk.erased).toBeGreaterThan(0);
		});
	});
