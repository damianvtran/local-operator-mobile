import { z } from "zod";
import {
	expoSecureStore,
	type SecureStoreAdapter,
	thisDeviceOnlyAccessibility,
} from "@/connection/storage";
import type { BlockStorage } from "./blocks";
import { keyPart } from "./notice-dismissals";

const people = z.array(
	z.object({ accountId: z.string().min(1), label: z.string() }),
);

/** A device preference, not a relay draft. Keep it across sign-out, in the
 * platform keystore, bound unambiguously to the hub viewer and organization.
 * Serialize reads with edits across provider replacement so a fast re-login
 * cannot race an accepted write. A corrupt/locked store is NOT an empty list. */
export function createBlockStorage(
	storage: () => Promise<
		Pick<SecureStoreAdapter, "getItemAsync" | "setItemAsync">
	>,
): BlockStorage {
	let pending = Promise.resolve();
	function serialize<T>(operation: () => Promise<T>) {
		const next = pending.then(operation);
		pending = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}
	const key = (viewer: string, tenant: string) =>
		`lo-mobile-tb-blocked.${keyPart(viewer)}.${keyPart(tenant)}`;
	async function read(name: string) {
		const value = await (await storage()).getItemAsync(name);
		return value === null ? [] : people.parse(JSON.parse(value));
	}
	return {
		read: (viewer, tenant) => serialize(() => read(key(viewer, tenant))),
		change: (viewer, tenant, person, block) =>
			serialize(async () => {
				const name = key(viewer, tenant);
				const next = (await read(name)).filter(
					(item) => item.accountId !== person.accountId,
				);
				if (block) next.push(person);
				await (await storage()).setItemAsync(name, JSON.stringify(next));
				return next;
			}),
	};
}

export const deviceBlocks = createBlockStorage(async () => {
	const secure = await expoSecureStore();
	const options = { keychainAccessible: await thisDeviceOnlyAccessibility() };
	return {
		getItemAsync: (name) => secure.getItemAsync(name, options),
		setItemAsync: (name, value) => secure.setItemAsync(name, value, options),
	};
});
