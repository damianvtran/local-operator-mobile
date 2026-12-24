import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The frecency ledger: pure arithmetic plus the read-modify-write over the
 * device store. The store is mocked at the module boundary (`./device-storage`)
 * so this suite runs in Node without react-native; the module itself reaches
 * storage through a dynamic import, which the mock intercepts all the same.
 */
const store = vi.hoisted(() => ({
	data: new Map<string, string>(),
	failGet: false,
	failSet: false,
	getCalls: 0,
}));

vi.mock("./device-storage", () => ({
	deviceStore: {
		get: async (key: string) => {
			store.getCalls += 1;
			if (store.failGet) throw new Error("storage read refused");
			return store.data.get(key) ?? null;
		},
		set: async (key: string, value: string) => {
			if (store.failSet) throw new Error("storage write refused");
			store.data.set(key, value);
		},
		remove: async (key: string) => {
			store.data.delete(key);
		},
		keys: async () => [...store.data.keys()],
	},
}));

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

const entry = (
	selector: string,
	count: number,
	lastUsedAt: number,
): { selector: string; count: number; lastUsedAt: number } => ({
	selector,
	count,
	lastUsedAt,
});

const load = async () => {
	vi.resetModules();
	return import("./model-recents");
};

beforeEach(() => {
	store.data.clear();
	store.failGet = false;
	store.failSet = false;
	store.getCalls = 0;
});

describe("model-recents pure arithmetic", () => {
	it("halves the score every half-life and never ages a future timestamp", async () => {
		const { modelRecentScore, MODEL_RECENTS_HALF_LIFE_MS } = await load();
		const base = entry("a/b", 4, NOW);
		expect(modelRecentScore(base, NOW)).toBe(4);
		expect(
			modelRecentScore(base, NOW + MODEL_RECENTS_HALF_LIFE_MS),
		).toBeCloseTo(2, 10);
		expect(
			modelRecentScore(base, NOW + 2 * MODEL_RECENTS_HALF_LIFE_MS),
		).toBeCloseTo(1, 10);
		expect(modelRecentScore(base, NOW - 5 * DAY)).toBe(4);
		expect(modelRecentScore(base, NOW + 28 * DAY)).toBeCloseTo(1, 10);
	});

	it("records a use: dedupes, increments the count, bumps the timestamp", async () => {
		const { recordModelUse } = await load();
		const before = [entry("a/b", 2, NOW - DAY), entry("c/d", 1, NOW - DAY)];
		const after = recordModelUse(before, "a/b", NOW);
		expect(after).toEqual([entry("a/b", 3, NOW), entry("c/d", 1, NOW - DAY)]);
		/* An untrimmed selector in the input coalesces on the trimmed key. */
		expect(recordModelUse([entry(" a/b ", 2, NOW - DAY)], "a/b", NOW)).toEqual([
			entry("a/b", 3, NOW),
		]);
		/* The input is not mutated. */
		expect(before[0]).toEqual(entry("a/b", 2, NOW - DAY));
		/* A new selector starts at count 1. */
		expect(
			recordModelUse(after, "e/f", NOW + 1).find((e) => e.selector === "e/f"),
		).toEqual(entry("e/f", 1, NOW + 1));
	});

	it("ranks by score, then most recent, then selector", async () => {
		const { recordModelUse } = await load();
		/* Equal scores (1 pick, same instant) break by selector ascending. */
		const tied = recordModelUse(
			[entry("z/z", 1, NOW), entry("a/a", 1, NOW)],
			"m/m",
			NOW,
		);
		expect(tied.map((e) => e.selector)).toEqual(["a/a", "m/m", "z/z"]);
		/* A frequent old pick can lose to one fresh pick (frecency). */
		const ranked = recordModelUse(
			[
				entry("old/frequent", 10, NOW - 90 * DAY),
				entry("fresh/once", 1, NOW - 1000),
			],
			"fresh/once",
			NOW,
		);
		expect(ranked[0]?.selector).toBe("fresh/once");
		expect(ranked[1]?.selector).toBe("old/frequent");
	});

	it("trims the stored ledger to MODEL_RECENTS_STORED", async () => {
		const { recordModelUse, MODEL_RECENTS_STORED } = await load();
		let entries = [] as ReturnType<typeof entry>[];
		for (let i = 0; i < MODEL_RECENTS_STORED + 10; i += 1)
			entries = recordModelUse(entries, `p/m-${i}`, NOW + i);
		expect(entries).toHaveLength(MODEL_RECENTS_STORED);
		/* The freshest (newest) entries survived. */
		expect(entries[0]?.selector).toBe(`p/m-${MODEL_RECENTS_STORED + 9}`);
	});

	it("ranks recents with the shown limit and the requested limit", async () => {
		const { rankRecentModels, MODEL_RECENTS_SHOWN } = await load();
		const entries = Array.from({ length: 9 }, (_, i) =>
			entry(`p/m-${i}`, 1, NOW - i * DAY),
		);
		/* m-0 is freshest => highest score. */
		expect(rankRecentModels(entries, NOW).map((e) => e.selector)).toHaveLength(
			MODEL_RECENTS_SHOWN,
		);
		expect(rankRecentModels(entries, NOW)[0]?.selector).toBe("p/m-0");
		expect(rankRecentModels(entries, NOW, 2)).toHaveLength(2);
		expect(rankRecentModels(entries, NOW, 0)).toEqual([]);
		expect(rankRecentModels([], NOW)).toEqual([]);
	});

	it("strictly sanitizes stored data", async () => {
		const { parseModelRecents, MODEL_RECENTS_STORED } = await load();
		expect(parseModelRecents(null)).toEqual([]);
		expect(parseModelRecents("garbage")).toEqual([]);
		expect(parseModelRecents({ list: [] })).toEqual([]);
		expect(parseModelRecents([null, 3, "x", []])).toEqual([]);
		expect(
			parseModelRecents([
				{ selector: "", count: 1, lastUsedAt: NOW },
				{ selector: "   ", count: 1, lastUsedAt: NOW },
				{ selector: 12, count: 1, lastUsedAt: NOW },
				{ selector: "a/b", count: 0, lastUsedAt: NOW },
				{ selector: "a/b", count: -2, lastUsedAt: NOW },
				{ selector: "a/b", count: Number.NaN, lastUsedAt: NOW },
				{ selector: "a/b", count: Number.POSITIVE_INFINITY, lastUsedAt: NOW },
				{ selector: "a/b", count: "2", lastUsedAt: NOW },
				{ selector: "a/b", count: 1, lastUsedAt: 0 },
				{ selector: "a/b", count: 1, lastUsedAt: -5 },
				{ selector: "a/b", count: 1, lastUsedAt: Number.NaN },
				{ selector: "a/b", count: 1, lastUsedAt: Number.POSITIVE_INFINITY },
				{ selector: "a/b", count: 1, lastUsedAt: "now" },
			]),
		).toEqual([]);
		const kept = parseModelRecents([
			entry("a/b", 2, NOW),
			entry("a/b", 9, NOW + 1),
			{ selector: "c/d", count: 1, lastUsedAt: NOW },
		]);
		expect(kept).toEqual([entry("a/b", 2, NOW), entry("c/d", 1, NOW)]);
		/* Selectors are trimmed on parse and deduped on the trimmed key, so a
		 *  stored " a/b" and "a/b" are one model (review round 1). */
		expect(
			parseModelRecents([
				{ selector: "  a/b  ", count: 2, lastUsedAt: NOW },
				{ selector: "a/b", count: 9, lastUsedAt: NOW + 1 },
			]),
		).toEqual([entry("a/b", 2, NOW)]);
		const many = Array.from({ length: MODEL_RECENTS_STORED + 5 }, (_, i) =>
			entry(`p/m-${i}`, 1, NOW + i),
		);
		expect(parseModelRecents(many)).toHaveLength(MODEL_RECENTS_STORED);
	});
});

describe("model-recents persistence", () => {
	it("reads the stored ledger, sanitizes it, and caches the read", async () => {
		const mod = await load();
		store.data.set(
			mod.MODEL_RECENTS_KEY,
			JSON.stringify([entry("a/b", 2, NOW), { selector: "bad" }]),
		);
		expect(await mod.readModelRecents()).toEqual([entry("a/b", 2, NOW)]);
		expect(mod.modelRecentsSnapshot()).toEqual([entry("a/b", 2, NOW)]);
		expect(store.getCalls).toBe(1);
		expect(await mod.readModelRecents()).toEqual([entry("a/b", 2, NOW)]);
		expect(store.getCalls).toBe(1);
	});

	it("degrades to an empty ledger for missing, corrupt or unreadable storage", async () => {
		let mod = await load();
		expect(await mod.readModelRecents()).toEqual([]);

		store.data.set(mod.MODEL_RECENTS_KEY, "{not json");
		mod = await load();
		expect(await mod.readModelRecents()).toEqual([]);

		store.failGet = true;
		mod = await load();
		expect(await mod.readModelRecents()).toEqual([]);
	});

	it("remembers a selection: updates the snapshot and persists the entry", async () => {
		const mod = await load();
		store.data.set(
			mod.MODEL_RECENTS_KEY,
			JSON.stringify([entry("a/b", 2, NOW - DAY)]),
		);
		await mod.rememberModelSelection("a/b", NOW);
		const expected = [entry("a/b", 3, NOW)];
		expect(mod.modelRecentsSnapshot()).toEqual(expected);
		expect(JSON.parse(store.data.get(mod.MODEL_RECENTS_KEY) ?? "null")).toEqual(
			expected,
		);
	});

	it("serializes concurrent selections so no count is lost", async () => {
		const mod = await load();
		await Promise.all([
			mod.rememberModelSelection("a/b", NOW),
			mod.rememberModelSelection("c/d", NOW),
			mod.rememberModelSelection("a/b", NOW),
		]);
		const stored = JSON.parse(
			store.data.get(mod.MODEL_RECENTS_KEY) ?? "null",
		) as { selector: string; count: number }[];
		const bySelector = new Map(stored.map((e) => [e.selector, e.count]));
		expect(bySelector.get("a/b")).toBe(2);
		expect(bySelector.get("c/d")).toBe(1);
		expect(mod.modelRecentsSnapshot()).toHaveLength(2);
	});

	it("keeps the in-memory ledger when storage refuses a write", async () => {
		const mod = await load();
		store.failSet = true;
		await expect(
			mod.rememberModelSelection("a/b", NOW),
		).resolves.toBeUndefined();
		expect(mod.modelRecentsSnapshot()).toEqual([entry("a/b", 1, NOW)]);
		expect(store.data.has(mod.MODEL_RECENTS_KEY)).toBe(false);
	});

	it("ignores an empty selector and notifies subscribers on change", async () => {
		const mod = await load();
		const seen: number[] = [];
		const unsubscribe = mod.subscribeModelRecents(() =>
			seen.push(mod.modelRecentsSnapshot().length),
		);
		await mod.rememberModelSelection("   ", NOW);
		expect(store.data.has(mod.MODEL_RECENTS_KEY)).toBe(false);
		expect(seen).toEqual([]);
		/* The first read settles the cache (0), then the write fails the
		 *  ledger change (1). */
		await mod.rememberModelSelection("a/b", NOW);
		expect(seen).toEqual([0, 1]);
		unsubscribe();
		await mod.rememberModelSelection("c/d", NOW);
		expect(seen).toEqual([0, 1]);
	});
});
