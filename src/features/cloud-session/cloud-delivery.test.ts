import { randomUUID } from "node:crypto";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCloudClient } from "@/connection/cloud-client";
import { createCloudEndpoints } from "@/connection/cloud-endpoints";
import { StartupAuthorizationLifecycle } from "@/connection/startup-authorization";
import type { StartupAuthorizationRecord } from "@/connection/storage";
import type { CloudGrant } from "@/features/auth/radient-access";
import { useStartup } from "@/features/new-session/use-startup";
import { clearAuthorizationData } from "@/features/session/device-storage";
import { HistoryWindow } from "@/features/session/history-window";
import { outbox } from "@/features/session/outbox";
import {
	owedPendingEchoes,
	type PendingEcho,
	pendingEchoFor,
	registerPendingEcho,
} from "@/features/session/pending-echo";
import { reopenDispatch, withdrawDispatch } from "@/relay/command-lifecycle";
import { memoryEnvelopeStore } from "@/relay/retry-envelope";
import { installDomShim } from "@/testing/dom-shim";
import { cloudSlot, createCloudDelivery } from "./cloud-delivery";
import { cloudSessionListStore } from "./cloud-session-list";
import { clearCloudDelivery, cloudStorage } from "./cloud-storage";

vi.mock("expo-crypto", async () => ({
	randomUUID: (await import("node:crypto")).randomUUID,
}));
vi.mock("react-native", () => ({
	Platform: { OS: "web" },
	AppState: {
		currentState: "active",
		addEventListener: () => ({ remove() {} }),
	},
}));
vi.mock("expo-router", async () => ({
	useFocusEffect: (await import("react")).useEffect,
}));
vi.mock("@/features/new-session/startup-runtime", () => ({}));
vi.mock("@/features/session/draft-recovery", () => ({
	registerRetiringDraftCheckpoint: () => () => {},
	subscribeDraftRecovery: () => () => {},
	getDraftRecoveryRevision: () => 0,
}));
const owner = vi.hoisted(() => ({ account: "a" as string | null }));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({ relay: () => null, radientAccountId: owner.account }),
}));

function fixture(store = memoryEnvelopeStore()) {
	let valid = true;
	const grant: CloudGrant = {
		accountId: "a",
		generation: randomUUID(),
		current: () => valid,
		access: async () => (valid ? "synthetic" : null),
	};
	const calls: string[] = [];
	const posts: Array<{ request_id: string; text: string }> = [];
	let dropped = true;
	let billed = false;
	let projected = false;
	const client = createCloudClient({
		accessToken: grant.access,
		fetchImpl: async (url, init) => {
			const path = new URL(url instanceof Request ? url.url : url).pathname;
			calls.push(`${init?.method} ${path.split("/sessions/").at(-1)}`);
			if (path.endsWith("/history"))
				return Response.json({
					result: {
						entries: projected
							? [
									{
										id: posts[0]?.request_id ?? "runner",
										role: "user",
										text: "only on cloud",
									},
								]
							: [],
					},
				});
			if (path.endsWith("/stop"))
				return Response.json({ result: { status: "hibernating" } });
			if (path.endsWith("/one"))
				return Response.json({
					result: { session_id: "one", status: "hibernating" },
				});
			if (!path.endsWith("/steer")) throw new Error("unexpected destination");
			const body = JSON.parse(String(init?.body));
			posts.push(body);
			if (billed)
				return Response.json({ code: "insufficient_credits" }, { status: 402 });
			if (dropped) {
				dropped = false;
				throw new TypeError("network");
			}
			return Response.json({
				result: { accepted: true, command_id: body.request_id },
			});
		},
	});
	const relay = { command: vi.fn(), history: vi.fn(), agentHistory: vi.fn() };
	const slot = cloudSlot("one", grant.generation);
	const make = () => createCloudDelivery(grant, store, client);
	const delivery = make();
	const send = (op: "prompt" | "steer" = "steer") =>
		delivery.queue.deliver({
			sessionId: slot,
			client: createCloudEndpoints(client),
			envelopes: delivery.envelopes,
			op,
			text: "only on cloud",
		});
	return {
		delivery,
		client,
		grant,
		store,
		make,
		slot,
		relay,
		send,
		calls,
		posts,
		revoke: () => {
			valid = false;
		},
		bill: () => {
			billed = true;
		},
		project: () => {
			projected = true;
		},
	};
}
afterEach(() => {
	reopenDispatch();
	outbox.setClient(null);
});

describe("Cloud delivery is not a relay route", () => {
	it.each(["prompt", "steer"] as const)(
		"admits %s without a route and retries only through the same Cloud grant",
		async (op) => {
			withdrawDispatch();
			const f = fixture();
			try {
				const result = await f.send(op);
				expect(result.kind).toBe("background");
				expect(f.posts).toHaveLength(1);
				const held = await f.delivery.envelopes.peek(f.slot);
				expect(held?.command_id).toBe(f.posts[0]?.request_id);
				outbox.setClient(f.relay);
				f.delivery.queue.setClient(f.relay);
				f.delivery.queue.retryNow(f.slot);
				await vi.waitFor(() =>
					expect(f.delivery.queue.owns(f.slot)).toBe(false),
				);
				expect(f.calls).toEqual([
					"POST one/steer",
					"GET one/history",
					"POST one/steer",
				]);
				expect(f.posts[1]).toEqual(f.posts[0]);
				expect(f.relay.history).not.toHaveBeenCalled();
				expect(f.relay.command).not.toHaveBeenCalled();
				expect(await f.delivery.envelopes.peek(f.slot)).toBeNull();
			} finally {
				f.delivery.close();
			}
		},
	);
	it("relay cleanup retains a dropped steer, draft and echo until grant retirement; history clears its error", async () => {
		const f = fixture(cloudStorage());
		let record: StartupAuthorizationRecord | null = null;
		const relay = new StartupAuthorizationLifecycle(
			{
				read: async () => record,
				write: async (value) => {
					record = value;
				},
			},
			async () => randomUUID(),
		);
		relay.registerCleanup(clearAuthorizationData);
		const removeItem = vi.fn();
		vi.stubGlobal("localStorage", {
			length: 1,
			key: () => "lo-mobile-command:relay",
			removeItem,
		});
		cloudSessionListStore.getState().setAccount("a");
		try {
			await relay.admit("first", relay.getRevision());
			await f.delivery.writeDraft(f.slot, "next draft");
			await f.send();
			const commandId = f.posts[0]?.request_id ?? "";
			expect(commandId).not.toBe("");
			const echo: PendingEcho = {
				commandId,
				text: "only on cloud",
				imageCount: 0,
				op: "steer",
				accepted: false,
			};
			registerPendingEcho(f.slot, echo);
			registerPendingEcho("relay", echo);
			expect(cloudSessionListStore.getState().actionError?.commandId).toBe(
				commandId,
			);
			await relay.admit("second", relay.suspend());
			expect(removeItem).toHaveBeenCalledWith("lo-mobile-command:relay");
			expect(pendingEchoFor("relay", commandId)).toBeUndefined();
			expect(pendingEchoFor(f.slot, commandId)).toBeDefined();
			expect(await f.delivery.readDraft(f.slot)).toBe("next draft");
			expect((await f.delivery.envelopes.peek(f.slot))?.command_id).toBe(
				commandId,
			);
			await createCloudEndpoints(f.client).history("one");
			expect(cloudSessionListStore.getState().actionError?.commandId).toBe(
				commandId,
			);
			f.project();
			f.delivery.queue.retryNow(f.slot);
			await vi.waitFor(() => expect(f.delivery.queue.owns(f.slot)).toBe(false));
			expect(f.calls).toEqual([
				"POST one/steer",
				"GET one/history",
				"GET one/history",
			]);
			expect(cloudSessionListStore.getState().actionError).toBeNull();
			f.revoke();
			await clearCloudDelivery();
			expect(await f.store.keys()).toEqual([]);
			expect(pendingEchoFor(f.slot, commandId)).toBeUndefined();
		} finally {
			f.delivery.close();
			cloudSessionListStore.getState().setAccount(null);
			vi.unstubAllGlobals();
			await clearCloudDelivery();
		}
	});
	it("reconciles a confirmed command after restart, never importing another grant's envelope or draft", async () => {
		const f = fixture();
		await f.delivery.writeDraft(f.slot, "later");
		await f.send();
		f.delivery.close();
		const other = createCloudDelivery(
			{ ...f.grant, generation: "other" },
			f.store,
			f.client,
		);
		await other.resume();
		expect(other.queue.entries().size).toBe(0);
		expect(await other.readDraft(f.slot)).toBe("");
		f.project();
		const restored = f.make();
		try {
			await restored.resume();
			await vi.waitFor(() => expect(restored.queue.owns(f.slot)).toBe(false));
			expect(f.calls).toEqual(["POST one/steer", "GET one/history"]);
			expect(await restored.readDraft(f.slot)).toBe("later");
		} finally {
			restored.close();
			other.close();
		}
	});
	it("refuses late sends, unpaid commands and unsafe storage without a relay fallback", async () => {
		const f = fixture();
		try {
			f.bill();
			await expect(f.send()).rejects.toMatchObject({ status: 402 });
			expect(f.delivery.queue.owns(f.slot)).toBe(false);
			f.store.set = async () => {
				throw new Error("disk full");
			};
			await expect(f.send()).rejects.toThrow();
			f.revoke();
			await expect(f.send()).rejects.toMatchObject({ code: "dispatch-closed" });
			expect(f.calls).toEqual(["POST one/steer"]);
		} finally {
			f.delivery.close();
		}
	});
	it("keeps the create echo through an empty mirror; the runner's own first row supersedes it", async () => {
		const f = fixture();
		const ep = createCloudEndpoints(f.client);
		const read = () => ep.history("one");
		const mirror = new HistoryWindow(read, () => {}, {
			allowEmptyNewest: true,
		});
		const relay = new HistoryWindow(read, () => {});
		const start: PendingEcho = {
			cloudStart: true,
			accepted: true,
			commandId: "create",
			text: "first",
			op: "prompt",
			imageCount: 0,
		};
		await mirror.load();
		await relay.load();
		expect(mirror.error).toBeNull();
		expect(relay.error).toBe("failed");
		expect(owedPendingEchoes([start], mirror.rows)).toEqual([start]);
		f.project();
		await mirror.load(true);
		expect(mirror.rows).toHaveLength(1);
		expect(
			owedPendingEchoes([start, { ...start, cloudStart: false }], mirror.rows),
		).toEqual([{ ...start, cloudStart: false }]);
		await f.delivery.cancelStart("one");
		expect(f.calls.slice(-2)).toEqual(["POST one/stop", "GET one"]);
	});
});

it("isolates the mounted no-device editor and ignores a late ACK after another edit, including identical text", async () => {
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	let editor!: ReturnType<typeof useStartup>;
	const renders: string[] = [];
	const Probe = () => {
		editor = useStartup(null);
		renders.push(editor.snapshot.draft.text);
		return null;
	};
	const mount = async () => act(async () => root.render(createElement(Probe)));
	try {
		owner.account = "a";
		await mount();
		await act(async () => editor.setText("private"));
		const stale = editor;
		const ack = editor.captureDraft();
		await act(async () => editor.setText("new"));
		expect(ack()).toBe(false);
		expect(editor.snapshot.draft.text).toBe("new");
		const repeat = editor.captureDraft();
		await act(async () => editor.setText("new"));
		expect(repeat()).toBe(false);
		renders.length = 0;
		owner.account = null;
		await mount();
		owner.account = "b";
		await mount();
		await act(async () => stale.setText("private"));
		expect(renders.every((text) => text === "")).toBe(true);
		await act(async () => editor.setText("mine"));
		await act(async () => {
			expect(editor.captureDraft()()).toBe(true);
		});
		expect(editor.snapshot.draft.text).toBe("");
	} finally {
		await act(async () => root.unmount());
		dom.dispose();
	}
});
