// biome-ignore-all lint/style/noNonNullAssertion: the round-trip assertion requires one stored value.
import { describe, expect, it } from "vitest";
import type { SecureStoreAdapter } from "@/connection/storage";
import {
	createPairingStorage,
	createPendingPairStorage,
	parsePairingRecord,
	parsePendingPair,
} from "../storage";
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

describe("pending pairing request storage", () => {
	const pending = {
		version: 1 as const,
		requestId: "req_aaaaaaaaaaaaa",
		deviceId: "698bea63dc44a344663ff1429aea1084",
		approvalId: "appr_test",
		np: "js63R1QrLI3sByQEgbj0d38_g1Cj2vVCxHoDP_TThGQ",
		nd: "zwGNQ0FvfX5T-DpqaylXZQGSXwelFz9NT4-3zdAgSRw",
		computerPub:
			"BFY94YFdRexHIFm27sXgemWjr8I5DdPaaU-qLd81qH4l_E8CpL4zKH285hSVGt2B60axSMR2kv_0RcgL5E4c-y4",
		mode: "confirm" as const,
		expiresAt: 1_800_000_300,
	};

	it("round-trips a pending request and clears it explicitly", async () => {
		const { adapter } = memoryAdapter();
		const storage = createPendingPairStorage(adapter);
		await storage.write(pending);
		expect(await storage.read()).toEqual(pending);
		await storage.clear();
		expect(await storage.read()).toBeNull();
	});

	it("fails closed on malformed pending records", () => {
		expect(parsePendingPair("not json")).toBeNull();
		expect(
			parsePendingPair(JSON.stringify({ ...pending, requestId: "not-req" })),
		).toBeNull();
		expect(
			parsePendingPair(JSON.stringify({ ...pending, np: "AAAA" })),
		).toBeNull();
		expect(
			parsePendingPair(JSON.stringify({ ...pending, computerPub: "AAAA" })),
		).toBeNull();
	});
});
