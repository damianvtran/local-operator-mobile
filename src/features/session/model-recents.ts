import { useEffect, useSyncExternalStore } from "react";

/**
 * Recently picked models, ranked by FRECENCY: how often a model was chosen,
 * decayed by how long ago it was last chosen (`modelRecentScore`). A model
 * picked twice last week loses to one picked once this morning, and a single
 * old pick fades out of the way instead of pinning a row forever.
 *
 * Pure arithmetic at the top, persistence at the bottom. The module has no
 * react-native import: persistence reaches the device store through a dynamic
 * import so the ledger stays coverable by the Node test runner.
 */
export type ModelRecent = {
	selector: string;
	count: number;
	lastUsedAt: number;
};

/** How many recents the picker shows above the provider groups. */
export const MODEL_RECENTS_SHOWN = 5;
/** Hard cap on the stored ledger so it never grows without bound. */
export const MODEL_RECENTS_STORED = 24;
/** Two weeks: one half-life halves a model's weight. */
export const MODEL_RECENTS_HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000;

/** The entry's weight at `now`: count decayed exponentially with an age of
 *  `MODEL_RECENTS_HALF_LIFE_MS`. A future timestamp counts as age 0. */
export const modelRecentScore = (entry: ModelRecent, now: number): number =>
	entry.count *
	0.5 ** (Math.max(0, now - entry.lastUsedAt) / MODEL_RECENTS_HALF_LIFE_MS);

const compareRecent =
	(now: number) =>
	(left: ModelRecent, right: ModelRecent): number => {
		const score = modelRecentScore(right, now) - modelRecentScore(left, now);
		if (score !== 0) return score;
		if (right.lastUsedAt !== left.lastUsedAt)
			return right.lastUsedAt - left.lastUsedAt;
		return left.selector < right.selector
			? -1
			: left.selector > right.selector
				? 1
				: 0;
	};

/** Record one pick at `now`: bump the entry's count and timestamp (deduping
 *  by selector), re-rank, and trim to the stored cap. Returns a new array. */
export const recordModelUse = (
	entries: readonly ModelRecent[],
	selector: string,
	now: number,
): ModelRecent[] => {
	const key = selector.trim();
	const next = new Map<string, ModelRecent>();
	for (const entry of entries) next.set(entry.selector, { ...entry });
	if (key !== "") {
		const existing = next.get(key);
		next.set(key, {
			selector: key,
			count: (existing?.count ?? 0) + 1,
			lastUsedAt: now,
		});
	}
	return [...next.values()]
		.sort(compareRecent(now))
		.slice(0, MODEL_RECENTS_STORED);
};

/** The top `limit` entries, ranked by frecency at `now`. */
export const rankRecentModels = (
	entries: readonly ModelRecent[],
	now: number,
	limit: number = MODEL_RECENTS_SHOWN,
): ModelRecent[] =>
	[...entries].sort(compareRecent(now)).slice(0, Math.max(0, limit));

/** Strict sanitizer for whatever was stored: keeps only entries with a
 *  non-empty string selector, a finite count >= 1 and a finite positive
 *  timestamp; dedupes by selector; caps at `MODEL_RECENTS_STORED`. Anything
 *  that is not an array yields `[]`. */
export const parseModelRecents = (raw: unknown): ModelRecent[] => {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const entries: ModelRecent[] = [];
	for (const item of raw) {
		if (typeof item !== "object" || item === null) continue;
		const record = item as Record<string, unknown>;
		const { selector, count, lastUsedAt } = record;
		if (typeof selector !== "string" || selector.trim() === "") continue;
		if (typeof count !== "number" || !Number.isFinite(count) || count < 1)
			continue;
		if (
			typeof lastUsedAt !== "number" ||
			!Number.isFinite(lastUsedAt) ||
			lastUsedAt <= 0
		)
			continue;
		if (seen.has(selector)) continue;
		seen.add(selector);
		entries.push({ selector, count, lastUsedAt });
		if (entries.length >= MODEL_RECENTS_STORED) break;
	}
	return entries;
};

/* ------------------------------------------------------------------ persistence */

export const MODEL_RECENTS_KEY = "model-recents";

const EMPTY: ModelRecent[] = [];

/** The ledger as last read/written this process, so a sheet opens with the
 *  recents already in place instead of flashing an empty Recents section. */
let cached: ModelRecent[] | null = null;
const listeners = new Set<() => void>();

const notify = (): void => {
	for (const listener of [...listeners]) listener();
};

export const subscribeModelRecents = (listener: () => void): (() => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Stable snapshot for `useSyncExternalStore`: the same array until the
 *  ledger actually changes. */
export const modelRecentsSnapshot = (): ModelRecent[] => cached ?? EMPTY;

/** The device store is reached lazily so importing this module stays pure. */
const openStore = async () => (await import("./device-storage")).deviceStore;

let loading: Promise<ModelRecent[]> | null = null;

/** Load the ledger once from device storage. Storage failures degrade to an
 *  empty ledger (recents are a convenience, never a blocker). */
export const readModelRecents = async (): Promise<ModelRecent[]> => {
	if (cached !== null) return cached;
	if (loading === null) {
		loading = (async () => {
			let entries: ModelRecent[] = [];
			try {
				const store = await openStore();
				const raw = await store.get(MODEL_RECENTS_KEY);
				if (raw !== null) {
					try {
						entries = parseModelRecents(JSON.parse(raw));
					} catch {
						entries = [];
					}
				}
			} catch {
				entries = [];
			}
			cached = entries;
			notify();
			return entries;
		})();
	}
	return loading;
};

let writeQueue: Promise<void> = Promise.resolve();

/** Record that `selector` was chosen just now: read-modify-write over the
 *  device store, serialized so two quick picks cannot drop one another's
 *  counts. Updates the in-memory ledger first so every open picker re-ranks
 *  immediately; a storage failure keeps the in-memory value for this visit. */
export const rememberModelSelection = (
	selector: string,
	now: number = Date.now(),
): Promise<void> => {
	const key = selector.trim();
	if (key === "") return Promise.resolve();
	const task = writeQueue.then(async () => {
		const current = await readModelRecents();
		const next = recordModelUse(current, key, now);
		cached = next;
		notify();
		try {
			const store = await openStore();
			await store.set(MODEL_RECENTS_KEY, JSON.stringify(next));
		} catch {
			/* Keep the in-memory ledger; the next successful write persists it. */
		}
	});
	writeQueue = task.catch(() => {});
	return task;
};

/** The live recents ledger for a picker: subscribes to in-memory updates and
 *  kicks off the one-time load from storage. */
export const useModelRecents = (): ModelRecent[] => {
	const entries = useSyncExternalStore(
		subscribeModelRecents,
		modelRecentsSnapshot,
		modelRecentsSnapshot,
	);
	useEffect(() => {
		void readModelRecents();
	}, []);
	return entries;
};
