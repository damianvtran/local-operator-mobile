import { randomUUID } from "expo-crypto";
import { type CloudClient, createCloudClient } from "@/connection/cloud-client";
import { createCloudEndpoints } from "@/connection/cloud-endpoints";
import type { CloudGrant } from "@/features/auth/radient-access";
import { Outbox } from "@/features/session/outbox";
import { clearPendingEchoScope } from "@/features/session/pending-echo";
import { DispatchClosedError } from "@/relay/command-lifecycle";
import {
	ENVELOPE_KEY_PREFIX,
	type EnvelopeStore,
	RetryEnvelopeStore,
} from "@/relay/retry-envelope";
import { cloudRowSessionId } from "./cloud-row-model";
import { cloudSessionListStore } from "./cloud-session-list";
import { cloudStorage, pending } from "./cloud-storage";

const active = new WeakMap<CloudGrant, CloudDelivery>();

export function cloudSlot(sessionId: string, generation: string): string {
	// wireSessionOf removes the private suffix. Only the Cloud adapter unwraps
	// the row prefix; neither bare relay IDs nor child jobs share these echoes.
	return `${cloudRowSessionId(sessionId)}#cloud:${generation}`;
}

export function createCloudDelivery(
	grant: CloudGrant,
	storage: EnvelopeStore,
	client: CloudClient,
) {
	const suffix = `#cloud:${grant.generation}`;
	const current = grant.current;
	const run = <T>(operation: () => Promise<T>): Promise<T> => {
		if (!current()) return Promise.reject(new DispatchClosedError());
		const task = operation();
		pending.add(task);
		const done = () => pending.delete(task);
		task.then(done, done);
		return task;
	};
	const store: EnvelopeStore = {
		async get(key) {
			if (!current() || !key.endsWith(suffix)) return null;
			const value = await storage.get(key);
			return current() ? value : null;
		},
		set: (key, value) =>
			run(async () => {
				if (!key.endsWith(suffix)) throw new DispatchClosedError();
				await storage.set(key, value);
			}),
		remove: (key) =>
			run(async () => {
				if (!key.endsWith(suffix)) throw new DispatchClosedError();
				await storage.remove(key);
			}),
		async keys() {
			if (!current()) return [];
			const keys = await storage.keys();
			return current() ? keys.filter((key) => key.endsWith(suffix)) : [];
		},
	};
	const envelopes = new RetryEnvelopeStore({ store, randomUuid: randomUUID });
	const queue = new Outbox({
		bound: {
			client: createCloudEndpoints(client),
			admission: { current, run },
		},
	});
	return {
		grant,
		queue,
		envelopes,
		async cancelStart(sessionId: string) {
			if (!current()) throw new DispatchClosedError();
			await client.stop(sessionId, "hibernate");
			if (!current()) return;
			const summary = await client.getSession(sessionId);
			if (current())
				cloudSessionListStore.getState().upsertRow(grant.accountId, summary);
		},
		readDraft: async (slot: string) => (await store.get(`draft:${slot}`)) ?? "",
		writeDraft: (slot: string, text: string) =>
			text ? store.set(`draft:${slot}`, text) : store.remove(`draft:${slot}`),
		async resume() {
			// Every envelope in this family belongs exclusively to this queue;
			// there is no startup coordinator or separate relay ownership index.
			const keys = await store.keys();
			if (!current()) return;
			await queue.resume(
				keys
					.filter((key) => key.startsWith(`${ENVELOPE_KEY_PREFIX}cloud:`))
					.map((key) => ({
						sessionId: key.slice(ENVELOPE_KEY_PREFIX.length),
						envelopes,
					})),
			);
		},
		close() {
			queue.abandonAll();
			clearPendingEchoScope(suffix);
		},
	};
}
export type CloudDelivery = ReturnType<typeof createCloudDelivery>;

export function deliveryFor(grant: CloudGrant): CloudDelivery {
	const held = active.get(grant);
	if (held) return held;
	const next = createCloudDelivery(
		grant,
		cloudStorage(),
		createCloudClient({ accessToken: grant.access }),
	);
	active.set(grant, next);
	return next;
}
