// biome-ignore-all lint/style/noNonNullAssertion: the round-trip assertion requires one stored value.
import { describe, expect, it } from "vitest";
import type { SecureStoreAdapter } from "@/connection/storage";
import { createPairingStorage, parsePairingRecord } from "../storage";
import { readyRecord } from "./vectors";

function memoryAdapter() {
	const values = new Map<string, string>();
	const adapter: SecureStoreAdapter = {
		async getItemAsync(key) {
			return values.get(key) ?? null;
		},
		async setItemAsync(key, value) {
			values.set(key, value);
		},
		async deleteItemAsync(key) {
			values.delete(key);
		},
	};
	return { adapter, values };
}

describe("public pairing metadata storage", () => {
	it("round-trips only public metadata and clears it explicitly", async () => {
		const { adapter, values } = memoryAdapter();
		const storage = createPairingStorage(adapter);
		await storage.write(readyRecord());
		expect(await storage.read()).toEqual(readyRecord());
		const raw = [...values.values()][0]!;
		expect(raw).not.toContain("private");
		expect(raw).not.toContain("secret");
		await storage.clear();
		expect(await storage.read()).toBeNull();
	});

	it("fails closed on corrupt or key-mismatched records", () => {
		expect(parsePairingRecord("not json")).toBeNull();
		expect(
			parsePairingRecord(
				JSON.stringify(readyRecord({ deviceId: "0".repeat(32) })),
			),
		).toBeNull();
	});

	it("honors the secure-store value size bound", async () => {
		const { adapter } = memoryAdapter();
		const storage = createPairingStorage(adapter);
		await expect(
			storage.write(readyRecord({ name: "x".repeat(2048) })),
		).rejects.toThrow("size bound");
	});
});
