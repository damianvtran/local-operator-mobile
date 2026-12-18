import { describe, expect, it, vi } from "vitest";
import {
	attachmentCacheSize,
	clearAttachmentCache,
	loadAttachment,
} from "@/team-bridge/attachments";
import {
	createHubClient,
	type HubClient,
	HubError,
} from "@/team-bridge/client";
import {
	accountIdFromToken,
	createTeamBridgeStore,
	threadKey,
} from "@/team-bridge/store";

import {
	ADA,
	conversation,
	dm,
	message,
	person,
	SELF,
	status,
	TENANT,
} from "./fixtures";

/** A JWT-shaped token whose `sub` is the given account (signature irrelevant). */
const token = (sub: string) =>
	`h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;

function fakeHub(overrides: Partial<HubClient> = {}): HubClient {
	return {
		...createHubClient({
			accessToken: async () => token(SELF),
			fetchImpl: async () => {
				throw new Error("Unexpected transport");
			},
		}),
		status: vi.fn(async () => status()),
		listConversations: vi.fn(async () => ({
			conversations: [conversation(), dm(ADA, "Ada")],
			has_more: false,
		})),
		getConversation: vi.fn(),
		createConversation: vi.fn(),
		listMessages: vi.fn(async () => ({
			messages: [
				message(3, ADA, "2026-10-21T10:00:00Z"),
				message(4, ADA, "2026-10-21T10:01:00Z"),
			],
			has_more: true,
		})),
		send: vi.fn(),
		markRead: vi.fn(async (_t: string, id: string) => ({
			conversation_id: id,
			last_read_seq: 4,
			unread_count: 0,
			muted: false,
			notify: "all" as const,
		})),
		accountUnread: vi.fn(async () => ({
			total: 5,
			organizations: [
				{
					tenant_id: TENANT,
					tenant_name: "Example Org",
					unread: 5,
					eligible: true,
				},
			],
		})),
		directory: vi.fn(async () => ({
			members: [person(ADA, "Ada")],
			unavailable_count: 0,
		})),
		registerDevice: vi.fn(),
		unregisterDevice: vi.fn(),
		...overrides,
	};
}

describe("team bridge store", () => {
	it("terminal retirement closes every store entry point without consulting dependencies or clearing a successor cache", async () => {
		const hub = vi.fn(() => fakeHub());
		const accessToken = vi.fn(async () => token(SELF));
		const bridge = createTeamBridgeStore({ hub, accessToken });
		bridge.actions.retire();
		const retired = bridge.store.getState();
		await loadAttachment("successor-private", async () => "data:b");
		bridge.actions.retire();
		bridge.actions.reset();
		bridge.actions.selectOrganization(TENANT);
		bridge.actions.adopt(conversation());
		await bridge.actions.checkStatus();
		await bridge.actions.loadDefaultOnNotice(TENANT);
		await bridge.actions.dismissDefaultOnNotice();
		await bridge.actions.refreshUnread();
		await bridge.actions.loadOrganization(TENANT);
		await bridge.actions.loadThread(TENANT, "c1");
		await bridge.actions.loadOlder(TENANT, "c1");
		for (const command of [
			() => bridge.actions.turnOffDefaultOn(),
			() => bridge.actions.markRead(TENANT, "c1", 4),
			() => bridge.actions.uploadAttachment(TENANT, "c1", new Uint8Array([1])),
			() => bridge.actions.setNotify(TENANT, "c1", "all"),
			() => bridge.actions.send(TENANT, "c1", "body", "ref"),
		])
			await expect(command()).rejects.toMatchObject({ kind: "sign_in" });
		expect(bridge.isActive()).toBe(false);
		expect(bridge.store.getState()).toBe(retired);
		expect(hub).not.toHaveBeenCalled();
		expect(accessToken).not.toHaveBeenCalled();
		expect(attachmentCacheSize()).toBe(1);
		clearAttachmentCache();
	});

	it("a live RESET remains reusable and recovers through the normal status path", async () => {
		const hub = fakeHub();
		const bridge = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
		});
		await bridge.actions.checkStatus();
		expect(bridge.store.getState().gate).toBe("open");
		bridge.actions.reset();
		expect(bridge.isActive()).toBe(true);
		expect(bridge.store.getState().gate).toBe("checking");
		await bridge.actions.checkStatus();
		expect(bridge.store.getState().gate).toBe("open");
		expect(hub.status).toHaveBeenCalledTimes(2);
	});
	it("reads the caller's account id from the access token's subject", () => {
		expect(accountIdFromToken(token(SELF))).toBe(SELF);
		expect(accountIdFromToken("not-a-jwt")).toBeNull();
		expect(accountIdFromToken(null)).toBeNull();
	});

	it("signed out without a request when there is no token", async () => {
		const hub = fakeHub();
		const { store, actions } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => null,
		});
		await actions.checkStatus();
		expect(store.getState().gate).toBe("signed_out");
		expect(hub.status).not.toHaveBeenCalled();
	});

	it("opens on an eligible org, selects the remembered one, and learns the reader's id", async () => {
		const hub = fakeHub();
		const { store, actions } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
			recallOrg: () => TENANT,
		});
		await actions.checkStatus();
		expect(store.getState()).toMatchObject({
			gate: "open",
			selectedTenantId: TENANT,
			selfAccountId: SELF,
		});
	});

	it("gates on the plan when no org is eligible, and on the hub's 503", async () => {
		const plan = createTeamBridgeStore({
			hub: () =>
				fakeHub({
					status: vi.fn(async () =>
						status({
							available: false,
							tenants: [
								{ tenant_id: TENANT, tenant_name: "X", eligible: false },
							],
						}),
					),
				}),
			accessToken: async () => token(SELF),
		});
		await plan.actions.checkStatus();
		expect(plan.store.getState().gate).toBe("plan_required");

		const dark = createTeamBridgeStore({
			hub: () =>
				fakeHub({
					status: vi.fn(async () => {
						throw new HubError({
							kind: "unavailable",
							message: "x",
							status: 503,
							code: "messaging_unavailable",
						});
					}),
				}),
			accessToken: async () => token(SELF),
		});
		await dark.actions.checkStatus();
		expect(dark.store.getState().gate).toBe("unavailable");
	});

	it("a failed refresh after the surface opened keeps it open", async () => {
		let fail = false;
		const hub = fakeHub({
			status: vi.fn(async () => {
				if (fail) throw new HubError({ kind: "unreachable", message: "x" });
				return status();
			}),
		});
		const { store, actions } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
		});
		await actions.checkStatus();
		fail = true;
		await actions.checkStatus();
		expect(store.getState().gate).toBe("open");
		expect(store.getState().gateError?.kind).toBe("unreachable");
	});

	it("loads conversations and people in parallel; one failing half leaves the other", async () => {
		// A definitive failure: a transient one (5xx) is retried silently first
		// (rate-limit.test.ts, "transient failures with nothing held").
		const hub = fakeHub({
			directory: vi.fn(async () => {
				throw new HubError({ kind: "not_found", message: "x", status: 404 });
			}),
		});
		const { store, actions } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
		});
		await actions.loadOrganization(TENANT);
		const org = store.getState().orgs[TENANT];
		expect(org?.conversationsState).toBe("ready");
		expect(org?.conversations).toHaveLength(2);
		expect(org?.peopleState).toBe("error");
	});

	it("a plan refusal on the list read turns the surface into the plan gate", async () => {
		const hub = fakeHub({
			listConversations: vi.fn(async () => {
				throw new HubError({
					kind: "plan",
					message: "x",
					status: 403,
					code: "bridge_not_available",
				});
			}),
		});
		const { store, actions } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
		});
		await actions.loadOrganization(TENANT);
		expect(store.getState().gate).toBe("plan_required");
	});

	it("single-flights concurrent reads of the same org", async () => {
		const hub = fakeHub();
		const { actions } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
		});
		await Promise.all([
			actions.loadOrganization(TENANT),
			actions.loadOrganization(TENANT),
			actions.loadOrganization(TENANT),
		]);
		expect(hub.listConversations).toHaveBeenCalledTimes(1);
	});

	it("pages older history with an exclusive before_seq and stops when the hub says so", async () => {
		const listMessages = vi
			.fn()
			.mockResolvedValueOnce({
				messages: [
					message(3, ADA, "2026-10-21T10:00:00Z"),
					message(4, ADA, "2026-10-21T10:01:00Z"),
				],
				has_more: true,
			})
			.mockResolvedValueOnce({
				messages: [
					message(1, ADA, "2026-10-21T09:00:00Z"),
					message(2, ADA, "2026-10-21T09:01:00Z"),
				],
				has_more: false,
			});
		const hub = fakeHub({ listMessages });
		const { store, actions } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
		});
		await actions.loadThread(TENANT, "c1");
		await actions.loadOlder(TENANT, "c1");
		expect(listMessages).toHaveBeenLastCalledWith(TENANT, "c1", {
			beforeSeq: 3,
			limit: 50,
		});
		const thread = store.getState().threads[threadKey(TENANT, "c1")];
		expect(thread?.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
		expect(thread?.hasMore).toBe(false);
		await actions.loadOlder(TENANT, "c1");
		expect(listMessages).toHaveBeenCalledTimes(2);
	});

	it("a refresh of the tail never drops older pages already held", async () => {
		const listMessages = vi
			.fn()
			.mockResolvedValueOnce({
				messages: [message(3, ADA, "x"), message(4, ADA, "x")],
				has_more: true,
			})
			.mockResolvedValueOnce({
				messages: [message(1, ADA, "x"), message(2, ADA, "x")],
				has_more: false,
			})
			.mockResolvedValueOnce({
				messages: [message(4, ADA, "x"), message(5, ADA, "x")],
				has_more: true,
			});
		const { store, actions } = createTeamBridgeStore({
			hub: () => fakeHub({ listMessages }),
			accessToken: async () => token(SELF),
		});
		await actions.loadThread(TENANT, "c1");
		await actions.loadOlder(TENANT, "c1");
		await actions.loadThread(TENANT, "c1");
		const thread = store.getState().threads[threadKey(TENANT, "c1")];
		expect(thread?.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
		expect(thread?.hasMore).toBe(false);
	});

	/*
	 * Bridge thread flicker (operator report, build 1112/1130): the visible
	 * thread re-reads its newest page on a timer, and the hub answers an
	 * unchanged thread with equal content in NEW objects. Publishing that
	 * answer handed the screen a new `messages` array and a new object for
	 * every row, so the memoised rows, the FlatList's data and the viewport's
	 * admission recheck all ran for a poll that changed nothing.
	 */
	it("an unchanged poll publishes nothing and keeps every message object", async () => {
		const page = () => ({
			messages: [
				message(3, ADA, "2026-10-21T10:00:00Z"),
				message(4, ADA, "2026-10-21T10:01:00Z"),
			],
			has_more: true,
		});
		const listMessages = vi.fn(async () => page());
		const { store, actions } = createTeamBridgeStore({
			hub: () => fakeHub({ listMessages }),
			accessToken: async () => token(SELF),
		});
		await actions.loadThread(TENANT, "c1");
		const before = store.getState().threads[threadKey(TENANT, "c1")];
		const published = vi.fn();
		const stop = store.subscribe(published);
		for (let tick = 0; tick < 5; tick += 1)
			await actions.loadThread(TENANT, "c1");
		stop();
		expect(listMessages).toHaveBeenCalledTimes(6);
		expect(published).not.toHaveBeenCalled();
		const after = store.getState().threads[threadKey(TENANT, "c1")];
		expect(after).toBe(before);
		expect(after?.messages).toBe(before?.messages);
	});

	it("an unchanged poll of an EMPTY thread publishes nothing either (QA r1 Q3)", async () => {
		const listMessages = vi.fn(async () => ({ messages: [], has_more: false }));
		const { store, actions } = createTeamBridgeStore({
			hub: () => fakeHub({ listMessages }),
			accessToken: async () => token(SELF),
		});
		await actions.loadThread(TENANT, "c1");
		const before = store.getState().threads[threadKey(TENANT, "c1")];
		expect(before?.state).toBe("ready");
		const published = vi.fn();
		const stop = store.subscribe(published);
		for (let tick = 0; tick < 5; tick += 1)
			await actions.loadThread(TENANT, "c1");
		stop();
		expect(published).not.toHaveBeenCalled();
		expect(store.getState().threads[threadKey(TENANT, "c1")]).toBe(before);
	});

	it("a poll that changes one message replaces only that object, and appends a new one", async () => {
		const edited = message(4, ADA, "2026-10-21T10:01:00Z");
		const listMessages = vi
			.fn()
			.mockResolvedValueOnce({
				messages: [
					message(3, ADA, "2026-10-21T10:00:00Z"),
					message(4, ADA, "2026-10-21T10:01:00Z"),
				],
				has_more: true,
			})
			.mockResolvedValueOnce({
				messages: [
					message(3, ADA, "2026-10-21T10:00:00Z"),
					{ ...edited, body: `${edited.body} (edited)` },
					message(5, ADA, "2026-10-21T10:02:00Z"),
				],
				has_more: true,
			});
		const { store, actions } = createTeamBridgeStore({
			hub: () => fakeHub({ listMessages }),
			accessToken: async () => token(SELF),
		});
		await actions.loadThread(TENANT, "c1");
		const [three, four] =
			store.getState().threads[threadKey(TENANT, "c1")]?.messages ?? [];
		await actions.loadThread(TENANT, "c1");
		const next = store.getState().threads[threadKey(TENANT, "c1")]?.messages;
		expect(next?.map((m) => m.seq)).toEqual([3, 4, 5]);
		expect(next?.[0]).toBe(three);
		expect(next?.[1]).not.toBe(four);
		expect(next?.[1]?.body).toContain("(edited)");
	});

	it("marking read clears the row and the account badge optimistically", async () => {
		const hub = fakeHub();
		const { store, actions } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
		});
		await actions.checkStatus();
		// An open gate is not an unread receipt: the initial 0 is unknown.
		expect(store.getState().unreadKnown).toBe(false);
		await actions.refreshUnread();
		expect(store.getState().unreadKnown).toBe(true);
		await actions.loadOrganization(TENANT);
		expect(store.getState().totalUnread).toBe(5);
		await actions.markRead(TENANT, "bcv_channel_general", 4);
		const row = store
			.getState()
			.orgs[TENANT]?.conversations.find((c) => c.id === "bcv_channel_general");
		expect(row?.unread_count).toBe(0);
		expect(store.getState().totalUnread).toBe(3);
		expect(hub.markRead).toHaveBeenCalledWith(TENANT, "bcv_channel_general", {
			seq: 4,
		});
	});

	it("reset forgets everything of the previous account", async () => {
		const { store, actions } = createTeamBridgeStore({
			hub: () => fakeHub(),
			accessToken: async () => token(SELF),
		});
		await actions.checkStatus();
		await actions.loadOrganization(TENANT);
		actions.reset();
		expect(store.getState()).toMatchObject({
			gate: "checking",
			orgs: {},
			threads: {},
			selfAccountId: null,
		});
	});
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}
const setup = (hub: HubClient) =>
	createTeamBridgeStore({
		hub: () => hub,
		accessToken: async () => token(SELF),
	});
const receipt = (seq: number, unread = 0, muted = false) => ({
	conversation_id: "bcv_channel_general",
	last_read_seq: seq,
	unread_count: unread,
	muted,
});

describe("account ownership and concurrent reconciliation", () => {
	it("never consults the device tray for an isolated viewer, even with colliding ids", async () => {
		const dismiss = vi.fn(async () => undefined);
		const delivered = vi.fn(async () => [
			{
				tenantId: TENANT,
				conversationId: "bcv_channel_general",
				seq: 4,
				dismiss,
			},
		]);
		const hub = fakeHub({
			tenantUnread: vi.fn(async () => ({
				conversations: [{ ...receipt(4), latest_seq: 5 }],
			})),
		});
		const { actions, store } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
			isolatedViewer: { accountId: SELF, tenantId: TENANT },
			delivered,
		});
		await actions.checkStatus();
		await actions.refreshUnread();
		expect(store.getState().totalUnread).toBe(5);
		await actions.markRead(TENANT, "bcv_channel_general", 4);
		await actions.refreshUnread();
		actions.retire();
		expect(delivered).not.toHaveBeenCalled();
		expect(hub.tenantUnread).not.toHaveBeenCalled();
		expect(dismiss).not.toHaveBeenCalled();
	});
	it.each(["expired", "retired", "refused"])(
		"%s tenant read never removes a delivered message",
		async (reason) => {
			const dismiss = vi.fn(async () => undefined);
			const result = deferred<Awaited<ReturnType<HubClient["tenantUnread"]>>>();
			const started = deferred<void>();
			const hub = fakeHub({
				tenantUnread: async () => {
					started.resolve();
					return result.promise;
				},
			});
			const { actions } = createTeamBridgeStore({
				hub: () => hub,
				accessToken: async () => token(SELF),
				delivered: async () => [
					{
						tenantId: TENANT,
						conversationId: "bcv_channel_general",
						seq: 4,
						dismiss,
					},
				],
			});
			await actions.checkStatus();
			let current = true;
			const read = actions.refreshUnread(() => current);
			await started.promise;
			if (reason === "retired") actions.retire();
			if (reason === "expired") current = false;
			if (reason === "refused") result.reject(new Error("offline"));
			else
				result.resolve({ conversations: [{ ...receipt(4), latest_seq: 5 }] });
			await read;
			expect(dismiss).not.toHaveBeenCalled();
		},
	);

	it("a confirmed local read supersedes a pending snapshot; optimism alone never clears the tray", async () => {
		const pending = deferred<Awaited<ReturnType<HubClient["accountUnread"]>>>();
		const ack = deferred<Awaited<ReturnType<HubClient["markRead"]>>>();
		const hub = fakeHub({
			markRead: () => ack.promise,
			tenantUnread: async () => ({
				conversations: [{ ...receipt(4, 1), latest_seq: 5 }],
			}),
		});
		vi.mocked(hub.accountUnread).mockReturnValueOnce(pending.promise);
		const dismiss = vi.fn(async (_seq: number) => undefined);
		const { actions, store } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => token(SELF),
			delivered: async () =>
				[4, 5].map((seq) => ({
					tenantId: TENANT,
					conversationId: "bcv_channel_general",
					seq,
					dismiss: () => dismiss(seq),
				})),
		});
		await actions.checkStatus();
		actions.adopt(conversation());
		const old = actions.refreshUnread();
		const write = actions.markRead(TENANT, "bcv_channel_general", 4);
		expect(dismiss).not.toHaveBeenCalled();
		ack.resolve(receipt(4, 1));
		await write;
		await vi.waitFor(() => expect(dismiss).toHaveBeenCalledExactlyOnceWith(4));
		pending.resolve({ total: 0, organizations: [] });
		await old;
		expect(store.getState().totalUnread).toBe(5);
		expect(dismiss).toHaveBeenCalledTimes(1);
	});
	it("disowns pending status and preserves a newer status single-flight", async () => {
		const old = deferred<Awaited<ReturnType<HubClient["status"]>>>();
		const fresh = deferred<Awaited<ReturnType<HubClient["status"]>>>();
		const hub = fakeHub({
			status: vi
				.fn()
				.mockImplementationOnce(() => old.promise)
				.mockImplementationOnce(() => fresh.promise),
		});
		const { store, actions } = setup(hub);
		const first = actions.checkStatus();
		await Promise.resolve();
		actions.reset();
		const second = actions.checkStatus();
		await Promise.resolve();
		old.resolve(status());
		await first;
		expect(store.getState().gate).toBe("checking");
		expect(actions.checkStatus()).toBe(second);
		fresh.resolve(status());
		await second;
		expect(hub.status).toHaveBeenCalledTimes(2);
		expect(store.getState().gate).toBe("open");
	});

	it("disowns old org, directory, unread, thread, send, receipt and notification writes", async () => {
		const org = deferred<Awaited<ReturnType<HubClient["listConversations"]>>>();
		const directory = deferred<Awaited<ReturnType<HubClient["directory"]>>>();
		const unread = deferred<Awaited<ReturnType<HubClient["accountUnread"]>>>();
		const thread = deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
		const sent = deferred<Awaited<ReturnType<HubClient["send"]>>>();
		const read = deferred<Awaited<ReturnType<HubClient["markRead"]>>>();
		const hub = fakeHub({
			listConversations: () => org.promise,
			directory: () => directory.promise,
			accountUnread: () => unread.promise,
			listMessages: () => thread.promise,
			send: () => sent.promise,
			markRead: () => read.promise,
		});
		const { store, actions } = setup(hub);
		actions.adopt(conversation());
		const pending = [
			actions.loadOrganization(TENANT),
			actions.refreshUnread(),
			actions.loadThread(TENANT, "bcv_channel_general"),
			actions.markRead(TENANT, "bcv_channel_general", 4),
			actions.setNotify(TENANT, "bcv_channel_general", "mute"),
		];
		const sending = actions.send(TENANT, "bcv_channel_general", "Hi", "ref");
		const denied = expect(sending).rejects.toMatchObject({ kind: "sign_in" });
		actions.reset();
		actions.adopt(conversation({ name: "New account" }));
		const before = store.getState();
		org.resolve({ conversations: [conversation()], has_more: false });
		directory.resolve({ members: [person(ADA, "Ada")], unavailable_count: 0 });
		unread.resolve({ total: 99, organizations: [] });
		thread.resolve({ messages: [message(4, ADA, "x")], has_more: true });
		sent.resolve(message(5, SELF, "x"));
		read.resolve(receipt(4));
		await Promise.all([...pending, denied]);
		expect(store.getState()).toBe(before);
	});

	it("disowns late older history on reset", async () => {
		const page = deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
		const hub = fakeHub();
		const { store, actions } = setup(hub);
		await actions.loadThread(TENANT, "c1");
		hub.listMessages = () => page.promise;
		const older = actions.loadOlder(TENANT, "c1");
		actions.reset();
		page.resolve({ messages: [message(1, ADA, "x")], has_more: false });
		await older;
		expect(store.getState().threads).toEqual({});
	});

	it("a failed FIRST unread read is unavailable, not loading forever (R1-2)", async () => {
		const hub = fakeHub();
		const { store, actions } = setup(hub);
		await actions.checkStatus();
		vi.mocked(hub.accountUnread).mockRejectedValueOnce(
			new Error("synthetic offline"),
		);
		await actions.refreshUnread();
		expect(store.getState()).toMatchObject({
			gate: "open",
			unreadKnown: false,
			unreadFailed: true,
			totalUnread: 0,
		});
		// A later success clears it; a failure after that keeps the known count.
		await actions.refreshUnread();
		expect(store.getState()).toMatchObject({
			unreadKnown: true,
			unreadFailed: false,
			totalUnread: 5,
		});
		vi.mocked(hub.accountUnread).mockRejectedValueOnce(
			new Error("synthetic offline"),
		);
		await actions.refreshUnread();
		expect(store.getState()).toMatchObject({
			unreadKnown: true,
			unreadFailed: false,
			totalUnread: 5,
		});
	});

	it("a signed-out status clears identity, selected org and account total", async () => {
		const hub = fakeHub();
		const { store, actions } = setup(hub);
		await actions.checkStatus();
		await actions.refreshUnread();
		hub.status = async () => {
			throw new HubError({ kind: "sign_in", message: "Expired" });
		};
		await actions.checkStatus();
		expect(store.getState()).toMatchObject({
			gate: "signed_out",
			selfAccountId: null,
			selectedTenantId: null,
			totalUnread: 0,
			unreadKnown: false,
			unreadFailed: false,
			orgs: {},
			threads: {},
		});
	});

	it("coalesces a burst of wakes behind a stale in-flight tail without losing the new message", async () => {
		const old = deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
		const hub = fakeHub();
		const { actions, store } = setup(hub);
		vi.mocked(hub.listMessages).mockReturnValueOnce(old.promise);
		const poll = actions.loadThread(TENANT, "c1");
		const wakes = Array.from({ length: 5 }, () =>
			actions.loadThread(TENANT, "c1", { catchUp: true }),
		);
		expect(hub.listMessages).toHaveBeenCalledTimes(1);
		old.resolve({ messages: [message(3, ADA, "x")], has_more: true });
		await Promise.all([poll, ...wakes]);
		expect(hub.listMessages).toHaveBeenCalledTimes(2);
		expect(
			store.getState().threads[threadKey(TENANT, "c1")]?.messages.at(-1)?.seq,
		).toBe(4);
	});

	it.each(["blur", "retire", "retry-after"])(
		"suppresses trailing reads on %s",
		async (why) => {
			const old = deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
			const hub = fakeHub();
			const { actions } = setup(hub);
			vi.mocked(hub.listMessages).mockReturnValueOnce(old.promise);
			const poll = actions.loadThread(TENANT, "c1");
			let visible = true;
			const wake = actions.loadThread(TENANT, "c1", { catchUp: () => visible });
			if (why === "blur") visible = false;
			if (why === "retire") actions.retire();
			if (why === "retry-after")
				old.reject(
					new HubError({
						kind: "rate_limited",
						status: 429,
						retryAfterMs: 60000,
						message: "wait",
					}),
				);
			else old.resolve({ messages: [], has_more: false });
			await Promise.all([poll, wake]);
			expect(hub.listMessages).toHaveBeenCalledOnce();
		},
	);

	it("merges a tail response against concurrent send and older-page commits", async () => {
		const tail = deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
		const older = deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
		const hub = fakeHub({ send: async () => message(5, SELF, "x") });
		const { store, actions } = setup(hub);
		await actions.loadThread(TENANT, "c1");
		hub.listMessages = (_t, _c, options) =>
			options?.beforeSeq ? older.promise : tail.promise;
		const loading = actions.loadThread(TENANT, "c1");
		const paging = actions.loadOlder(TENANT, "c1");
		await actions.send(TENANT, "c1", "Hi", "ref");
		older.resolve({
			messages: [message(1, ADA, "x"), message(2, ADA, "x")],
			has_more: false,
		});
		await paging;
		tail.resolve({
			messages: [message(3, ADA, "x"), message(4, ADA, "x")],
			has_more: true,
		});
		await loading;
		expect(
			store
				.getState()
				.threads[threadKey(TENANT, "c1")]?.messages.map((m) => m.seq),
		).toEqual([1, 2, 3, 4, 5]);
		expect(store.getState().threads[threadKey(TENANT, "c1")]?.hasMore).toBe(
			false,
		);
	});

	it("does not optimistically clear later unseen messages and reconciles authoritative deltas", async () => {
		const answer = deferred<Awaited<ReturnType<HubClient["markRead"]>>>();
		const { store, actions } = setup(
			fakeHub({ markRead: () => answer.promise }),
		);
		await actions.checkStatus();
		await actions.refreshUnread();
		actions.adopt(conversation({ latest_seq: 10, unread_count: 8 }));
		const pending = actions.markRead(TENANT, "bcv_channel_general", 4);
		expect(store.getState().orgs[TENANT]?.conversations[0]?.unread_count).toBe(
			8,
		);
		expect(store.getState().totalUnread).toBe(5);
		answer.resolve(receipt(4, 6));
		await pending;
		expect(store.getState().orgs[TENANT]?.conversations[0]?.unread_count).toBe(
			6,
		);
		expect(store.getState().totalUnread).toBe(3);
		expect(store.getState().organizations[0]?.unread).toBe(3);
	});

	it("counts only the account-unread read's publication in unreadReads (R1-m1)", async () => {
		// The background task's scope tells "my read landed" from "a conversation
		// patch moved the counts" by this counter alone (`team-bridge/badge.ts`).
		const { store, actions } = setup(
			fakeHub({ markRead: async () => receipt(4, 6) }),
		);
		await actions.checkStatus();
		expect(store.getState().unreadReads).toBe(0);
		await actions.refreshUnread();
		expect(store.getState().unreadReads).toBe(1);
		actions.adopt(conversation({ latest_seq: 10, unread_count: 8 }));
		const organizations = store.getState().organizations;
		await actions.markRead(TENANT, "bcv_channel_general", 4);
		// The receipt patch replaced the array and moved the total…
		expect(store.getState().organizations).not.toBe(organizations);
		expect(store.getState().totalUnread).toBe(3);
		// …but it is not a read publication.
		expect(store.getState().unreadReads).toBe(1);
		actions.reset();
		expect(store.getState().unreadReads).toBe(0);
	});

	it("keeps newer receipt and unread badges when older answer arrives last", async () => {
		const first = deferred<Awaited<ReturnType<HubClient["markRead"]>>>();
		const second = deferred<Awaited<ReturnType<HubClient["markRead"]>>>();
		const { store, actions } = setup(
			fakeHub({
				markRead: vi
					.fn()
					.mockImplementationOnce(() => first.promise)
					.mockImplementationOnce(() => second.promise),
			}),
		);
		await actions.checkStatus();
		await actions.refreshUnread();
		actions.adopt(conversation({ latest_seq: 10, unread_count: 5 }));
		const a = actions.markRead(TENANT, "bcv_channel_general", 4);
		const b = actions.markRead(TENANT, "bcv_channel_general", 8);
		second.resolve(receipt(8, 2));
		await b;
		first.resolve(receipt(4, 4));
		await a;
		expect(store.getState().orgs[TENANT]?.conversations[0]).toMatchObject({
			last_read_seq: 8,
			unread_count: 2,
		});
		expect(store.getState().totalUnread).toBe(2);
	});

	it("restores failed optimistic values and retries the same sequence", async () => {
		const first = deferred<Awaited<ReturnType<HubClient["markRead"]>>>();
		const hub = fakeHub({
			markRead: vi
				.fn()
				.mockImplementationOnce(() => first.promise)
				.mockResolvedValueOnce(receipt(4)),
		});
		const { store, actions } = setup(hub);
		await actions.checkStatus();
		await actions.refreshUnread();
		actions.adopt(conversation());
		const pending = actions.markRead(TENANT, "bcv_channel_general", 4);
		expect(store.getState().totalUnread).toBe(3);
		first.reject(new Error("offline"));
		await pending;
		expect(store.getState().totalUnread).toBe(5);
		expect(store.getState().orgs[TENANT]?.conversations[0]).toMatchObject({
			last_read_seq: 2,
			unread_count: 2,
		});
		await actions.markRead(TENANT, "bcv_channel_general", 4);
		expect(hub.markRead).toHaveBeenCalledTimes(2);
		expect(store.getState().totalUnread).toBe(3);
	});

	it("does not subtract muted unread from account totals", async () => {
		const { store, actions } = setup(
			fakeHub({ markRead: async () => receipt(4, 0, true) }),
		);
		await actions.checkStatus();
		await actions.refreshUnread();
		actions.adopt(conversation({ muted: true }));
		await actions.markRead(TENANT, "bcv_channel_general", 4);
		expect(store.getState().totalUnread).toBe(5);
	});

	it("reports the pagination ceiling instead of publishing a truncated list as ready", async () => {
		const hub = fakeHub({
			listConversations: async () => ({
				conversations: [conversation()],
				has_more: true,
				next_cursor: "more",
			}),
		});
		const { store, actions } = setup(hub);
		await actions.loadOrganization(TENANT);
		expect(store.getState().orgs[TENANT]).toMatchObject({
			conversationsState: "error",
			conversations: [],
			conversationsError: { kind: "unavailable" },
		});
	});

	it("keeps cached people but exposes a later directory failure", async () => {
		const hub = fakeHub();
		const { store, actions } = setup(hub);
		await actions.loadOrganization(TENANT);
		hub.directory = async () => {
			throw new HubError({ kind: "unavailable", message: "Offline" });
		};
		// `force`: a pull/Retry. A plain re-open inside DIRECTORY_TTL_MS reuses
		// the held directory and would not ask (rate-limit.test.ts).
		await actions.loadOrganization(TENANT, { silent: true, force: true });
		expect(store.getState().orgs[TENANT]).toMatchObject({
			peopleState: "error",
			peopleError: { kind: "unavailable" },
			people: [person(ADA, "Ada")],
		});
	});
});

describe("status credential failures", () => {
	it("clears identity, selection, badges and disowns other reads on hub sign-out", async () => {
		const hub = fakeHub();
		const { store, actions } = setup(hub);
		await actions.checkStatus();
		await actions.refreshUnread();
		await actions.loadOrganization(TENANT);
		const pending = deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
		hub.listMessages = () => pending.promise;
		const thread = actions.loadThread(TENANT, "c1");
		hub.status = async () => {
			throw new HubError({ kind: "sign_in", message: "Expired" });
		};
		await actions.checkStatus();
		pending.resolve({ messages: [message(4, ADA, "x")], has_more: false });
		await thread;
		expect(store.getState()).toMatchObject({
			gate: "signed_out",
			selfAccountId: null,
			selectedTenantId: null,
			totalUnread: 0,
			organizations: [],
			orgs: {},
			threads: {},
		});
	});

	it("classifies transient accessor failure as retryable without requesting with stale credentials", async () => {
		const hub = fakeHub();
		let fail = true;
		const { store, actions } = createTeamBridgeStore({
			hub: () => hub,
			accessToken: async () => {
				if (fail) throw new Error("offline");
				return token(SELF);
			},
		});
		await actions.checkStatus();
		expect(store.getState()).toMatchObject({
			gate: "unavailable",
			gateError: { kind: "unreachable" },
		});
		expect(hub.status).not.toHaveBeenCalled();
		fail = false;
		await actions.checkStatus();
		expect(store.getState().gate).toBe("open");
		fail = true;
		await actions.checkStatus();
		expect(store.getState()).toMatchObject({
			gate: "open",
			gateError: { kind: "unreachable" },
		});
	});
});

describe("read rollback ownership", () => {
	it("refreshes authoritative values when another write replaced a failed optimistic row", async () => {
		const pending = deferred<Awaited<ReturnType<HubClient["markRead"]>>>();
		const hub = fakeHub({ markRead: () => pending.promise });
		const { store, actions } = setup(hub);
		await actions.checkStatus();
		await actions.refreshUnread();
		actions.adopt(conversation());
		const read = actions.markRead(TENANT, "bcv_channel_general", 4);
		actions.adopt(
			conversation({ name: "Updated while receipt pending", unread_count: 0 }),
		);
		pending.reject(new Error("offline"));
		await read;
		expect(hub.listConversations).toHaveBeenCalledTimes(1);
		expect(hub.accountUnread).toHaveBeenCalledTimes(2);
		expect(store.getState().orgs[TENANT]?.conversations[0]).toMatchObject({
			unread_count: 2,
			last_read_seq: 2,
		});
		expect(store.getState().totalUnread).toBe(5);
	});

	it("a list started before a successful receipt cannot regress that cursor", async () => {
		const pending =
			deferred<Awaited<ReturnType<HubClient["listConversations"]>>>();
		const hub = fakeHub({ listConversations: () => pending.promise });
		const { store, actions } = setup(hub);
		actions.adopt(conversation());
		const list = actions.loadOrganization(TENANT);
		await actions.markRead(TENANT, "bcv_channel_general", 4);
		pending.resolve({ conversations: [conversation()], has_more: false });
		await list;
		expect(store.getState().orgs[TENANT]?.conversations[0]).toMatchObject({
			unread_count: 0,
			last_read_seq: 4,
		});
	});
});

describe("tail refresh interval recovery", () => {
	const range = (start: number, end: number) =>
		Array.from({ length: end - start + 1 }, (_, offset) =>
			message(start + offset, ADA, "x"),
		);
	it("continues a synchronous anchor walk on the published before_seq, not the settling request", async () => {
		const listMessages = vi.fn<HubClient["listMessages"]>(
			async (_t, _c, options) => {
				const end = (options?.beforeSeq ?? 211) - 1;
				return {
					messages: range(Math.max(1, end - 49), end),
					has_more: end > 50,
				};
			},
		);
		const { store, actions } = setup(fakeHub({ listMessages }));
		await actions.loadThread(TENANT, "c1");
		const key = threadKey(TENANT, "c1");
		let next: Promise<void> | undefined;
		const stop = store.subscribe(({ threads }) => {
			const held = threads[key];
			if (held && !held.loadingOlder && held.messages[0]?.seq === 111)
				next = actions.loadOlder(TENANT, "c1");
		});
		await actions.loadOlder(TENANT, "c1");
		await next;
		stop();
		expect(listMessages.mock.calls.map((call) => call[2]?.beforeSeq)).toEqual([
			undefined,
			161,
			111,
		]);
		expect(store.getState().threads[key]?.messages[0]?.seq).toBe(61);
	});

	it.each([55, 155])(
		"a tail at %i cannot erase an overlapping older 429 or request a gap page during its wait",
		async (end) => {
			const pending =
				deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
			const listMessages = vi
				.fn<HubClient["listMessages"]>()
				.mockResolvedValueOnce({ messages: range(6, 55), has_more: true })
				.mockReturnValueOnce(pending.promise)
				.mockRejectedValueOnce(
					new HubError({
						kind: "rate_limited",
						status: 429,
						retryAfterMs: 60_000,
						message: "wait",
					}),
				)
				.mockResolvedValue({ messages: range(6, 55), has_more: true });
			let now = 0;
			const hub = fakeHub({ listMessages });
			const { actions } = createTeamBridgeStore({
				hub: () => hub,
				accessToken: async () => token(SELF),
				now: () => now,
			});
			const onFresh = vi.fn();
			await actions.loadThread(TENANT, "c1");
			const tail = actions.loadThread(TENANT, "c1", { onFresh });
			await actions.loadOlder(TENANT, "c1");
			pending.resolve({ messages: range(end - 49, end), has_more: true });
			await tail;
			await actions.loadThread(TENANT, "c1", { catchUp: true, onFresh });
			await actions.loadOlder(TENANT, "c1");
			expect(listMessages).toHaveBeenCalledTimes(3);
			expect(onFresh).not.toHaveBeenCalled();
			now = 60_000;
			await actions.loadThread(TENANT, "c1", { onFresh });
			expect(listMessages).toHaveBeenCalledTimes(4);
			expect(onFresh).toHaveBeenCalledOnce();
		},
	);

	it("reopens a contiguous pageable window after >10 missing pages and ignores a retired older cursor", async () => {
		const older = deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
		const listMessages = vi
			.fn<HubClient["listMessages"]>(async (_t, _c, options) => {
				const oldest = (options?.beforeSeq ?? 1001) - 50;
				return { messages: range(oldest, oldest + 49), has_more: true };
			})
			.mockResolvedValueOnce({ messages: range(51, 100), has_more: true })
			.mockReturnValueOnce(older.promise);
		const { store, actions } = setup(fakeHub({ listMessages }));
		const held = () => store.getState().threads[threadKey(TENANT, "c1")];
		await actions.loadThread(TENANT, "c1");
		const page = actions.loadOlder(TENANT, "c1");
		await actions.loadThread(TENANT, "c1", { catchUp: true });
		expect(held()).toMatchObject({
			state: "ready",
			loadingOlder: false,
			hasMore: true,
		});
		expect(held()?.messages[0]?.seq).toBe(451);
		older.resolve({ messages: range(1, 50), has_more: false });
		await page;
		await actions.loadOlder(TENANT, "c1");
		expect(held()?.messages.map((m) => m.seq)).toEqual(
			range(401, 1000).map((m) => m.seq),
		);
	});

	it("uses the server's new window when retention has removed every retained row", async () => {
		const listMessages = vi
			.fn<HubClient["listMessages"]>()
			.mockResolvedValueOnce({ messages: range(1, 5), has_more: false })
			.mockResolvedValueOnce({ messages: range(9, 15), has_more: false });
		const { store, actions } = setup(fakeHub({ listMessages }));
		await actions.loadThread(TENANT, "c1");
		await actions.loadThread(TENANT, "c1", { catchUp: true });
		const thread = store.getState().threads[threadKey(TENANT, "c1")];
		expect(thread).toMatchObject({ state: "ready", hasMore: false });
		expect(thread?.messages.map((m) => m.seq)).toEqual([
			9, 10, 11, 12, 13, 14, 15,
		]);
	});

	it("bridges a deferred tail jump backwards to overlap without losing concurrently held pages", async () => {
		const bridge = deferred<Awaited<ReturnType<HubClient["listMessages"]>>>();
		const listMessages = vi
			.fn<HubClient["listMessages"]>()
			.mockResolvedValueOnce({ messages: range(1, 50), has_more: false })
			.mockResolvedValueOnce({ messages: range(101, 150), has_more: true })
			.mockImplementationOnce(() => bridge.promise)
			.mockResolvedValueOnce({ messages: range(1, 50), has_more: false });
		const { store, actions } = setup(
			fakeHub({ listMessages, send: async () => message(151, SELF, "x") }),
		);
		await actions.loadThread(TENANT, "c1");
		const tail = actions.loadThread(TENANT, "c1");
		await Promise.resolve();
		expect(
			store.getState().threads[threadKey(TENANT, "c1")]?.messages,
		).toHaveLength(50);
		await actions.send(TENANT, "c1", "new", "ref");
		bridge.resolve({ messages: range(51, 100), has_more: true });
		await tail;
		expect(listMessages).toHaveBeenNthCalledWith(3, TENANT, "c1", {
			beforeSeq: 101,
			limit: 50,
		});
		expect(listMessages).toHaveBeenNthCalledWith(4, TENANT, "c1", {
			beforeSeq: 51,
			limit: 50,
		});
		const thread = store.getState().threads[threadKey(TENANT, "c1")];
		expect(thread?.messages.map((m) => m.seq)).toEqual(
			range(1, 151).map((m) => m.seq),
		);
		expect(thread?.hasMore).toBe(false);
	});

	it("accepts legitimate sequence gaps once a backward page overlaps", async () => {
		const listMessages = vi
			.fn<HubClient["listMessages"]>()
			.mockResolvedValueOnce({
				messages: [message(1, ADA, "x"), message(50, ADA, "x")],
				has_more: false,
			})
			.mockResolvedValueOnce({
				messages: [message(101, ADA, "x")],
				has_more: true,
			})
			.mockResolvedValueOnce({
				messages: [message(50, ADA, "x"), message(90, ADA, "x")],
				has_more: true,
			});
		const { store, actions } = setup(fakeHub({ listMessages }));
		await actions.loadThread(TENANT, "c1");
		await actions.loadThread(TENANT, "c1");
		expect(
			store
				.getState()
				.threads[threadKey(TENANT, "c1")]?.messages.map((m) => m.seq),
		).toEqual([1, 50, 90, 101]);
	});

	it("retains the connected interval and exposes a failed bridge instead of publishing a hole", async () => {
		const listMessages = vi
			.fn<HubClient["listMessages"]>()
			.mockResolvedValueOnce({ messages: range(1, 50), has_more: false })
			.mockResolvedValueOnce({ messages: range(101, 150), has_more: true })
			.mockResolvedValueOnce({ messages: [], has_more: false });
		const { store, actions } = setup(fakeHub({ listMessages }));
		await actions.loadThread(TENANT, "c1");
		await actions.loadThread(TENANT, "c1");
		expect(store.getState().threads[threadKey(TENANT, "c1")]).toMatchObject({
			state: "error",
			error: { kind: "malformed" },
			hasMore: false,
		});
		expect(
			store.getState().threads[threadKey(TENANT, "c1")]?.messages,
		).toHaveLength(50);
	});
});

describe("terminal authorization refusals", () => {
	it.each([
		"status",
		"thread",
		"older",
		"organization",
		"directory",
		"unread",
		"read",
		"notify",
		"send",
	] as const)(
		"gates an already open account after %s refuses its plan",
		async (operation) => {
			const hub = fakeHub();
			const { store, actions } = setup(hub);
			await actions.checkStatus();
			await actions.loadOrganization(TENANT);
			await actions.loadThread(TENANT, "c1");
			const denied = async () => {
				throw new HubError({
					kind: "plan",
					message: "Plan no longer eligible",
				});
			};
			if (operation === "status") {
				hub.status = denied;
				await actions.checkStatus();
			}
			if (operation === "thread") {
				hub.listMessages = denied;
				await actions.loadThread(TENANT, "c1");
			}
			if (operation === "older") {
				hub.listMessages = denied;
				await actions.loadOlder(TENANT, "c1");
			}
			if (operation === "organization") {
				hub.listConversations = denied;
				await actions.loadOrganization(TENANT);
			}
			if (operation === "directory") {
				hub.directory = denied;
				// Forced: the open account already holds a directory inside its TTL.
				await actions.loadOrganization(TENANT, { force: true });
			}
			if (operation === "unread") {
				hub.accountUnread = denied;
				await actions.refreshUnread();
			}
			if (operation === "read") {
				hub.markRead = denied;
				await actions.markRead(TENANT, "bcv_channel_general", 4);
			}
			if (operation === "notify") {
				hub.markRead = denied;
				await expect(
					actions.setNotify(TENANT, "bcv_channel_general", "mute"),
				).rejects.toMatchObject({ kind: "plan" });
			}
			if (operation === "send") {
				hub.send = denied;
				await expect(
					actions.send(TENANT, "c1", "hello", "ref"),
				).rejects.toMatchObject({ kind: "plan" });
			}
			expect(store.getState().gate).toBe("plan_required");
			const send = vi.fn<HubClient["send"]>();
			hub.send = send;
			await expect(
				actions.send(TENANT, "c1", "no longer allowed", "ref2"),
			).rejects.toMatchObject({ kind: "plan" });
			expect(send).not.toHaveBeenCalled();
		},
	);

	it.each(["thread", "older", "read", "send"] as const)(
		"signs out and forgets prior-account state when %s refuses authentication",
		async (operation) => {
			const hub = fakeHub();
			const { store, actions } = setup(hub);
			await actions.checkStatus();
			await actions.loadOrganization(TENANT);
			await actions.loadThread(TENANT, "c1");
			const denied = async () => {
				throw new HubError({ kind: "sign_in", message: "Grant refused" });
			};
			if (operation === "thread") {
				hub.listMessages = denied;
				await actions.loadThread(TENANT, "c1");
			}
			if (operation === "older") {
				hub.listMessages = denied;
				await actions.loadOlder(TENANT, "c1");
			}
			if (operation === "read") {
				hub.markRead = denied;
				await actions.markRead(TENANT, "bcv_channel_general", 4);
			}
			if (operation === "send") {
				hub.send = denied;
				await expect(
					actions.send(TENANT, "c1", "hello", "ref"),
				).rejects.toMatchObject({ kind: "sign_in" });
			}
			expect(store.getState()).toMatchObject({
				gate: "signed_out",
				selfAccountId: null,
				orgs: {},
				threads: {},
				totalUnread: 0,
			});
		},
	);

	describe("image attachments", () => {
		it("offers attachments only when status advertises them", async () => {
			const without = createTeamBridgeStore({
				hub: () => fakeHub(),
				accessToken: async () => token(SELF),
			});
			await without.actions.checkStatus();
			expect(without.store.getState().attachments).toBe(null);
			const hub = fakeHub({
				status: vi.fn(async () =>
					status({ attachments: { enabled: true, max_count: 4 } }),
				),
			});
			const withBlock = createTeamBridgeStore({
				hub: () => hub,
				accessToken: async () => token(SELF),
			});
			await withBlock.actions.checkStatus();
			expect(withBlock.store.getState().attachments).toEqual({ maxCount: 4 });
		});

		it("forwards attachment ids on send", async () => {
			const sent = { ...message(5, SELF, "2026-10-21T10:05:00Z"), body: "" };
			const hub = fakeHub({ send: vi.fn(async () => sent) });
			const { actions } = createTeamBridgeStore({
				hub: () => hub,
				accessToken: async () => token(SELF),
			});
			await actions.checkStatus();
			await actions.send(TENANT, "c1", "", "ref", ["batt_1"]);
			expect(hub.send).toHaveBeenCalledWith(TENANT, "c1", {
				clientRef: "ref",
				body: "",
				attachmentIds: ["batt_1"],
			});
		});

		it("forwards mentions on send only when there are some", async () => {
			const sent = message(5, SELF, "2026-10-21T10:05:00Z");
			const hub = fakeHub({ send: vi.fn(async () => sent) });
			const { actions } = createTeamBridgeStore({
				hub: () => hub,
				accessToken: async () => token(SELF),
			});
			await actions.checkStatus();
			const rows = [{ kind: "human" as const, account_id: "a_ben" }];
			await actions.send(TENANT, "c1", "@Ben Tran hi", "ref", [], rows);
			expect(hub.send).toHaveBeenLastCalledWith(TENANT, "c1", {
				clientRef: "ref",
				body: "@Ben Tran hi",
				attachmentIds: [],
				mentions: rows,
			});
			await actions.send(TENANT, "c1", "hi", "ref2", [], []);
			expect(hub.send).toHaveBeenLastCalledWith(TENANT, "c1", {
				clientRef: "ref2",
				body: "hi",
				attachmentIds: [],
			});
		});

		it("reset (sign-out/account change) clears the in-memory image cache", async () => {
			const { actions } = createTeamBridgeStore({
				hub: () => fakeHub(),
				accessToken: async () => token(SELF),
			});
			await loadAttachment("t/c/m/a", async () => "data:image/png;base64,AA==");
			expect(attachmentCacheSize()).toBe(1);
			actions.reset();
			expect(attachmentCacheSize()).toBe(0);
		});
	});
});

/* TestFlight 836: the thread reloads the instant the app returns, while the radio
 * is still waking, and one `unreachable` answer painted the refresh warning over a
 * thread the next attempt loaded. No answer is retried silently on the session
 * stream's budget (t≈0, 1, 3, 7 s); a refusal is not. */
describe("thread refresh after a return to the foreground", () => {
	const noAnswer = () => new HubError({ kind: "unreachable", message: "x" });
	const page = { messages: [message(1, ADA, "x")], has_more: false };
	const key = threadKey(TENANT, "c1");

	it("an unreachable first attempt then success never shows the warning", async () => {
		vi.useFakeTimers();
		try {
			const listMessages = vi
				.fn<HubClient["listMessages"]>()
				.mockResolvedValueOnce(page)
				.mockRejectedValueOnce(noAnswer())
				.mockRejectedValueOnce(noAnswer())
				.mockResolvedValueOnce({
					messages: [message(1, ADA, "x"), message(2, ADA, "y")],
					has_more: false,
				});
			const { store, actions } = setup(fakeHub({ listMessages }));
			await actions.loadThread(TENANT, "c1");
			const states: string[] = [];
			const unsubscribe = store.subscribe((s) => {
				const state = s.threads[key]?.state;
				if (state) states.push(state);
			});
			const resumed = actions.loadThread(TENANT, "c1");
			await vi.advanceTimersByTimeAsync(3_000);
			await resumed;
			unsubscribe();
			expect(states).not.toContain("error");
			expect(listMessages).toHaveBeenCalledTimes(4);
			expect(store.getState().threads[key]).toMatchObject({
				state: "ready",
				error: null,
			});
			expect(store.getState().threads[key]?.messages.map((m) => m.seq)).toEqual(
				[1, 2],
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("shows the warning once the budget is spent: 4 attempts, ~7 s", async () => {
		vi.useFakeTimers();
		try {
			const listMessages = vi
				.fn<HubClient["listMessages"]>()
				.mockResolvedValueOnce(page)
				.mockRejectedValue(noAnswer());
			const { store, actions } = setup(fakeHub({ listMessages }));
			await actions.loadThread(TENANT, "c1");
			const resumed = actions.loadThread(TENANT, "c1");
			await vi.advanceTimersByTimeAsync(6_999);
			expect(store.getState().threads[key]?.state).toBe("ready");
			await vi.advanceTimersByTimeAsync(1);
			await resumed;
			expect(listMessages).toHaveBeenCalledTimes(5);
			expect(store.getState().threads[key]).toMatchObject({
				state: "error",
				error: { kind: "unreachable" },
			});
			// The held thread is not lost while the warning shows.
			expect(store.getState().threads[key]?.messages).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("a sign-in refusal on return is not retried: the auth gate shows at once", async () => {
		const listMessages = vi
			.fn<HubClient["listMessages"]>()
			.mockResolvedValueOnce(page)
			.mockRejectedValueOnce(
				new HubError({ kind: "sign_in", message: "x", status: 401 }),
			);
		const { store, actions } = setup(fakeHub({ listMessages }));
		await actions.loadThread(TENANT, "c1");
		await actions.loadThread(TENANT, "c1");
		expect(listMessages).toHaveBeenCalledTimes(2);
		expect(store.getState().gate).toBe("signed_out");
	});
});

/*
 * The per-conversation notification control (thread screen → notify sheet →
 * `setNotify` → `POST /messaging/conversations/{id}/read {notify}`). The write is
 * server-confirmed, not optimistic: the sheet shows busy until the hub answers,
 * so a refusal needs no rollback — the stored policy never moved. Pinned here so
 * that stays true, and so the badge follows a mute (the hub total excludes it).
 */
describe("notification policy round trip", () => {
	const policy = (store: ReturnType<typeof setup>["store"]) =>
		store
			.getState()
			.orgs[TENANT]?.conversations.find((c) => c.id === "bcv_channel_general")
			?.notify;

	it("stores the hub's answer and re-reads the account unread total", async () => {
		const hub = fakeHub({
			markRead: vi.fn(async () => ({
				...receipt(4, 0, true),
				notify: "mute" as const,
			})),
			accountUnread: vi.fn(async () => ({ total: 1, organizations: [] })),
		});
		const { store, actions } = setup(hub);
		store.setState({ gate: "open", unreadKnown: true, totalUnread: 3 });
		actions.adopt(conversation({ notify: "all" }));
		await actions.setNotify(TENANT, "bcv_channel_general", "mute");
		expect(hub.markRead).toHaveBeenCalledWith(TENANT, "bcv_channel_general", {
			notify: "mute",
		});
		expect(policy(store)).toBe("mute");
		await vi.waitFor(() => expect(store.getState().totalUnread).toBe(1));
		expect(hub.accountUnread).toHaveBeenCalledTimes(1);
	});

	it("a refused write leaves the previous policy in place and throws for the sheet", async () => {
		const hub = fakeHub({
			markRead: vi.fn(async () => {
				throw new HubError({ kind: "unreachable", message: "x" });
			}),
		});
		const { store, actions } = setup(hub);
		store.setState({ gate: "open" });
		actions.adopt(conversation({ notify: "mention" }));
		await expect(
			actions.setNotify(TENANT, "bcv_channel_general", "mute"),
		).rejects.toMatchObject({ kind: "unreachable" });
		expect(policy(store)).toBe("mention");
		expect(hub.accountUnread).not.toHaveBeenCalled();
	});
});
