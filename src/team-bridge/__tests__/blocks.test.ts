import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createHubClient, type HubClient } from "../client";
import { createBlockStorage } from "../device-blocks";
import { replyThreadKey } from "../reply-threads";
import { createTeamBridgeStore, threadKey } from "../store";
import {
	ADA,
	agentDm,
	BEN,
	conversation,
	dm,
	message,
	OTHER_TENANT,
	person,
	SELF,
	status,
	TENANT,
} from "./fixtures";

const target = { accountId: ADA, label: "Same name" };
const channel = conversation();
const direct = dm(ADA, target.label);
const now = "2026-11-18T09:00:00Z";
const root = message(1, BEN, now, {
	reply_count: 2,
	reply_participants: ["Renamed", "Same name"],
	reply_participant_ids: [
		{ account_id: ADA, kind: "human" },
		{ account_id: BEN, kind: "human" },
	],
	reactions: [
		{ emoji: "👍", count: 1, reacted_by_me: false, sample_labels: ["Renamed"] },
	],
});
const hidden = message(2, ADA, now, { body: "Private content" });
const reply = { tenantId: TENANT, conversationId: channel.id, rootId: root.id };

function setup() {
	const records = new Map<string, string>();
	const adapter = {
		getItemAsync: vi.fn(async (key: string) => records.get(key) ?? null),
		setItemAsync: vi.fn(async (key: string, value: string) => {
			records.set(key, value);
		}),
	};
	const storage = createBlockStorage(async () => adapter);
	const hub: HubClient = {
		...createHubClient({
			accessToken: async () => null,
			fetchImpl: async () => {
				throw new Error("Unexpected transport");
			},
		}),
		status: async () =>
			status({
				tenants: [
					...status().tenants,
					...status().tenants.map((row) => ({
						...row,
						tenant_id: OTHER_TENANT,
					})),
				],
			}),
		listConversations: async (tenant) => ({
			conversations: [
				channel,
				direct,
				dm(BEN, target.label),
				agentDm(ADA, "Aida"),
			].map((row) => ({ ...row, tenant_id: tenant })),
			has_more: false,
		}),
		directory: async () => ({
			members: [person(ADA, "Renamed"), person(BEN, target.label)],
			unavailable_count: 0,
		}),
		listMessages: async (_, id) => ({
			messages: [root, hidden].map((row) => ({ ...row, conversation_id: id })),
			has_more: false,
		}),
		listReplies: async (_, __, id) => ({
			root: id === root.id ? root : hidden,
			replies: [
				message(3, ADA, now, { thread_root_id: id }),
				message(4, BEN, now, { thread_root_id: id }),
			],
			has_more: false,
		}),
		send: vi.fn(async () => message(5, SELF, now)),
		markRead: vi.fn(),
	};
	function session(viewer = SELF) {
		return createTeamBridgeStore({
			hub: () => hub,
			blocks: storage,
			accessToken: async () =>
				`h.${Buffer.from(JSON.stringify({ sub: viewer })).toString("base64url")}.s`,
		});
	}
	return { session, storage, adapter, records, hub };
}

describe("Android Team Bridge device blocks", () => {
	it("applies a persisted block on an authenticated cold HTTP read before a row can publish; no write reaches the hub", async () => {
		const { storage } = setup();
		await storage.change(SELF, TENANT, target, true);
		const identity = `h.${Buffer.from(JSON.stringify({ sub: SELF })).toString("base64url")}.s`;
		const writes: string[] = [];
		const server = createServer((req, res) => {
			const { pathname, searchParams } = new URL(
				req.url ?? "/",
				"http://fixture.invalid",
			);
			res.setHeader("content-type", "application/json");
			if (req.method !== "GET") writes.push(pathname);
			if (req.headers.authorization !== `Bearer ${identity}`)
				return void res.writeHead(401).end("{}");
			if (
				!pathname.endsWith("/status") &&
				searchParams.get("tenant_id") !== TENANT
			)
				return void res.writeHead(403).end("{}");
			const routes = new Map<string, unknown>([
				["/v1/messaging/status", status()],
				["/v1/messaging/conversations", { conversations: [channel, direct] }],
				[
					"/v1/messaging/directory",
					{ members: [person(ADA, "New name"), person(BEN, "Same name")] },
				],
				[
					`/v1/messaging/conversations/${channel.id}/messages`,
					{ messages: [root, hidden] },
				],
			]);
			if (!routes.has(pathname)) return void res.writeHead(404).end("{}");
			res.end(JSON.stringify({ msg: "ok", result: routes.get(pathname) }));
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		try {
			const address = server.address();
			if (!address || typeof address === "string")
				throw new Error("Fixture listener missing");
			const baseUrl = `http://127.0.0.1:${address.port}`;
			const accessToken = async () => identity;
			const hub = createHubClient({ baseUrl, accessToken });
			const { store, actions } = createTeamBridgeStore({
				hub: () => hub,
				accessToken,
				blocks: storage,
			});
			let flashed = false;
			store.subscribe((state) => {
				if (
					state.orgs[TENANT]?.conversations.some(
						(row) => row.id === direct.id,
					) ||
					state.threads[threadKey(TENANT, channel.id)]?.messages.some(
						(m) => m.id === hidden.id,
					)
				)
					flashed = true;
			});
			await actions.checkStatus();
			await actions.loadOrganization(TENANT);
			await actions.loadThread(TENANT, channel.id);
			expect(
				store.getState().orgs[TENANT]?.people.map((row) => row.account_id),
			).toEqual([BEN]);
			expect(
				store
					.getState()
					.threads[threadKey(TENANT, channel.id)]?.messages.map((m) => m.id),
			).toEqual([root.id]);
			expect(flashed).toBe(false);
			await expect(
				actions.send(TENANT, direct.id, "not sent", "fixture"),
			).rejects.toMatchObject({ kind: "refused" });
			expect(writes).toEqual([]);
			await expect(hub.directory(OTHER_TENANT)).rejects.toMatchObject({
				status: 403,
			});
			await expect(
				createHubClient({
					baseUrl,
					accessToken: async () => "denied",
				}).status(),
			).rejects.toMatchObject({ status: 401 });
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve())),
			);
		}
	});
	it("filters every page, mention source and DM, including an agent owned by the same account; permits a namesake", async () => {
		const { session, hub } = setup();
		const { actions, store } = session();
		await actions.checkStatus();
		for (const tenant of [TENANT, OTHER_TENANT]) {
			await actions.loadOrganization(tenant);
			await actions.loadThread(tenant, channel.id);
			await actions.loadThread(tenant, direct.id);
		}
		const hiddenThread = { ...reply, rootId: hidden.id };
		await actions.loadReplyThread(reply);
		await actions.loadReplyThread(hiddenThread);
		await actions.setBlocked(SELF, TENANT, target, true);
		const state = store.getState();
		expect(state.orgs[TENANT]?.people.map((row) => row.account_id)).toEqual([
			BEN,
		]);
		expect(state.orgs[TENANT]?.conversations.map((row) => row.id)).toEqual(
			expect.arrayContaining([channel.id, dm(BEN, target.label).id]),
		);
		expect(state.orgs[TENANT]?.hiddenDms).toEqual(
			new Map([
				[direct.id, target],
				[agentDm(ADA, "Aida").id, target],
			]),
		);
		expect(
			state.orgs[TENANT]?.conversations.flatMap((row) =>
				row.members.map((m) => m.account_id),
			),
		).not.toContain(ADA);
		expect(state.threads[threadKey(TENANT, direct.id)]).toBeUndefined();
		expect(
			state.threads[threadKey(OTHER_TENANT, direct.id)]?.messages,
		).toHaveLength(2);
		expect(
			state.threads[threadKey(TENANT, channel.id)]?.messages,
		).toMatchObject([
			{
				id: root.id,
				reply_participants: ["Same name"],
				reactions: [{ sample_labels: [] }],
			},
		]);
		expect(
			state.replyThreads[replyThreadKey(reply)]?.replies.map(
				(row) => row.sender.account_id,
			),
		).toEqual([BEN]);
		expect(state.replyThreads[replyThreadKey(hiddenThread)]).toMatchObject({
			hiddenRoot: true,
			root: null,
			replies: [],
		});
		// Even a retained callback cannot use an old conversation, root or mention.
		await expect(
			actions.send(TENANT, direct.id, "x", "1"),
		).rejects.toMatchObject({ kind: "refused" });
		await expect(
			actions.send(
				TENANT,
				channel.id,
				"x",
				"2",
				[],
				[{ kind: "human", account_id: ADA }],
			),
		).rejects.toMatchObject({ kind: "refused" });
		await expect(
			actions.sendReply(hiddenThread, "x", "3"),
		).rejects.toMatchObject({ kind: "refused" });
		expect(
			await actions.toggleReaction({ ...reply, messageId: hidden.id }, "👍"),
		).toBe("ignored");
		await actions.markRead(TENANT, direct.id, 4);
		expect(hub.markRead).not.toHaveBeenCalled();
		expect(hub.send).not.toHaveBeenCalled();
		await actions.send(TENANT, channel.id, "hello", "4");
		expect(hub.send).toHaveBeenCalledTimes(1);
		await actions.loadOrganization(TENANT, { force: true });
		await actions.loadThread(TENANT, direct.id);
		expect(
			store.getState().threads[threadKey(TENANT, direct.id)],
		).toBeUndefined();
		await actions.setBlocked(SELF, TENANT, target, false);
		expect(store.getState().orgs[TENANT]?.people).toHaveLength(2);
		expect(
			store.getState().threads[threadKey(TENANT, direct.id)]?.messages,
		).toHaveLength(2);
	});
	it("persists only under this viewer and org, through retirement, cold start, write failure and unblock", async () => {
		const { session, adapter, records } = setup();
		const first = session();
		await first.actions.checkStatus();
		for (const [viewer, tenant, id] of [
			[SELF, TENANT, SELF],
			[BEN, TENANT, ADA],
			[SELF, "missing", ADA],
			[SELF, TENANT, ""],
		] as const)
			await expect(
				first.actions.setBlocked(
					viewer,
					tenant,
					{ accountId: id, label: "" },
					true,
				),
			).rejects.toMatchObject({ kind: "refused" });
		expect(records.size).toBe(0);
		await first.actions.setBlocked(SELF, TENANT, target, true);
		first.actions.retire();
		expect(Array.from(records.values())).toEqual([JSON.stringify([target])]);
		const other = session(BEN);
		await other.actions.checkStatus();
		expect(other.store.getState().blocked.get(TENANT)).toEqual([]);
		const second = session();
		const opened: unknown[] = [];
		second.store.subscribe((state) => {
			if (state.gate === "open") opened.push(state.blocked.get(TENANT));
		});
		await second.actions.checkStatus();
		expect(opened).toEqual([[target]]);
		expect(second.store.getState().blocked.get(OTHER_TENANT)).toEqual([]);
		adapter.setItemAsync.mockRejectedValueOnce(new Error("Locked"));
		await expect(
			second.actions.setBlocked(SELF, TENANT, target, false),
		).rejects.toThrow("Locked");
		expect(second.store.getState().blocked.get(TENANT)).toEqual([target]);
		await second.actions.setBlocked(SELF, TENANT, target, false);
		const third = session();
		await third.actions.checkStatus();
		expect(third.store.getState().blocked.get(TENANT)).toEqual([]);
	});
	it("does not treat unreadable policy as permission; can retry from the gate", async () => {
		const { session, adapter } = setup();
		const { store, actions } = session();
		adapter.getItemAsync.mockResolvedValueOnce("not JSON");
		await actions.checkStatus();
		expect(store.getState()).toMatchObject({
			gate: "unavailable",
			blockLoadFailed: true,
		});
		await expect(
			actions.send(TENANT, direct.id, "x", "5"),
		).rejects.toMatchObject({ kind: "refused" });
		await actions.checkStatus();
		expect(store.getState()).toMatchObject({
			gate: "open",
			blockLoadFailed: false,
		});
	});
	it("serializes concurrent edits and distinguishes punctuated scopes", async () => {
		const { storage } = setup();
		await Promise.all([
			storage.change("a.b", "c", target, true),
			storage.change("a.b", "c", { accountId: BEN, label: "Ada" }, true),
		]);
		expect(await storage.read("a", "b.c")).toEqual([]);
		expect(await storage.read("a.b", "c")).toHaveLength(2);
		expect(threadKey("a/b", "c")).not.toEqual(threadKey("a", "b/c"));
	});
});
