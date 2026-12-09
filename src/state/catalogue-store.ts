/**
 * Shared `(account, computer)`-scoped catalogue cache for `GET /api/commands`
 * and `GET /api/models`.
 *
 * WHY THIS EXISTS. Both commands and models belong to the connected computer,
 * not to one conversation runtime. Previously `useSessionRuntime` re-fetched
 * both on every session mount AND `useStoredModel` issued a second concurrent
 * `GET /api/models` on ended sessions (5–6 requests per revisit).
 *
 * Invariants:
 * - Strict route/account isolation: scopes are keyed by explicit route identity
 *   (`revision`, `tunnelId`, warm scope) and `reset()` runs on route switches
 *   and sign-out.
 * - Single-flight deduplication: concurrent callers for the same scope share
 *   one HTTP promise.
 * - Generation fence: `invalidate(scope)` / `reset()` bump a monotonic
 *   generation so a late response from before a config change or sign-out can
 *   never overwrite fresher state.
 * - TTL ceiling (`CATALOGUE_TTL_MS = 5 min`): live relays push config changes
 *   immediately via `/api/config/events` (`catalogueRereadOnConfig`), which
 *   invalidates this store directly; the 5-minute TTL bounds staleness on older
 *   relays without the config stream.
 */

import { createStore } from "zustand/vanilla";
import type { ModelDefault, ModelEntry, SlashCommand } from "../contracts";

/** Fallback staleness ceiling for relays that do not serve `/api/config/events`. */
export const CATALOGUE_TTL_MS = 5 * 60_000;

export interface CatalogueSlice<T> {
	items: T[];
	fetchedAt: number | null;
	loading: boolean;
	failed: boolean;
}

export interface ModelsCatalogueSlice extends CatalogueSlice<ModelEntry> {
	/** Default model descriptor returned by `GET /api/models` (`default`), kept
	 *  with `undefined` vs `null` fidelity so Home and Session share one
	 *  single-flight `/api/models` fetch. */
	defaultModel: ModelDefault | null | undefined;
	/** Last error thrown by `GET /api/models`, so callers like Home can distinguish
	 *  transient resume blips from terminal read failures. */
	lastError: unknown;
}

export interface ScopedCatalogue {
	commands: CatalogueSlice<SlashCommand>;
	models: ModelsCatalogueSlice;
}

const EMPTY_COMMANDS: CatalogueSlice<SlashCommand> = {
	items: [],
	fetchedAt: null,
	loading: false,
	failed: false,
};

const EMPTY_MODELS: ModelsCatalogueSlice = {
	items: [],
	defaultModel: undefined,
	lastError: null,
	fetchedAt: null,
	loading: false,
	failed: false,
};

export const EMPTY_CATALOGUE: ScopedCatalogue = {
	commands: EMPTY_COMMANDS,
	models: EMPTY_MODELS,
};

export interface CatalogueClient {
	commands?: () => Promise<{ commands: SlashCommand[] }>;
	models?: () => Promise<{
		models: ModelEntry[];
		default?: ModelDefault | null;
	}>;
}

export interface CatalogueSnapshot {
	scopes: Record<string, ScopedCatalogue>;
}

export interface CatalogueActions {
	/** Loads `/api/commands` for `scope`, returning cached items when fresh or
	 *  joining an in-flight request. Resolves to `null` on failure. */
	fetchCommands: (
		scope: string,
		client: Pick<CatalogueClient, "commands">,
		options?: { force?: boolean },
	) => Promise<SlashCommand[] | null>;
	/** Loads `/api/models` for `scope`, returning cached items when fresh or
	 *  joining an in-flight request. Resolves to `null` on failure. */
	fetchModels: (
		scope: string,
		client: Pick<CatalogueClient, "models">,
		options?: { force?: boolean },
	) => Promise<ModelEntry[] | null>;
	/** Drops cached freshness and fences any in-flight reads for one scope
	 *  (e.g. on a config stream change). Retained items stay readable while the
	 *  replacement request runs, and `loading` resets to `false` so a fenced
	 *  in-flight promise cannot leave the slice stuck spinning. */
	invalidate: (scope: string) => void;
	/** Invalidates every cached scope while retaining displayed items (used when
	 *  `/api/config/events` announces a change while no session screen is mounted). */
	invalidateAll: () => void;
	/** Associates a relay client instance with its current `(account, computer)`
	 *  scope so callers holding only `client` share the exact same single-flight
	 *  bucket without weakening cross-account isolation. */
	bindClientScope: (client: object, scope: string) => void;
	/** Resolves the cache scope for `client` when a caller did not pass an
	 *  explicit `scopeKey`. Different client objects never collide. */
	scopeForClient: (client: object) => string;
	/** Clears every scope and fences all in-flight reads (logout / route switch). */
	reset: () => void;
}

export type CatalogueStore = CatalogueSnapshot & CatalogueActions;

interface InFlightEntry<T> {
	generation: number;
	promise: Promise<T[] | null>;
}

export function createCatalogueStore(now: () => number = () => Date.now()) {
	let globalGeneration = 0;
	let nextClientId = 0;
	const commandsGenerations = new Map<string, number>();
	const modelsGenerations = new Map<string, number>();
	const commandsInFlight = new Map<string, InFlightEntry<SlashCommand>>();
	const modelsInFlight = new Map<string, InFlightEntry<ModelEntry>>();
	const clientFallbackIds = new WeakMap<object, string>();
	const clientBoundScopes = new WeakMap<object, string>();

	const commandsGenerationOf = (scope: string) =>
		globalGeneration * 1_000_000 + (commandsGenerations.get(scope) ?? 0);
	const modelsGenerationOf = (scope: string) =>
		globalGeneration * 1_000_000 + (modelsGenerations.get(scope) ?? 0);

	const isFresh = <T>(slice: CatalogueSlice<T>): boolean =>
		slice.fetchedAt !== null &&
		!slice.failed &&
		now() - slice.fetchedAt < CATALOGUE_TTL_MS;

	return createStore<CatalogueStore>()((set, get) => ({
		scopes: {},

		bindClientScope(client, scope) {
			const previous = clientBoundScopes.get(client);
			if (previous !== undefined && previous !== scope) {
				// Same client object reused across a route/account switch in tests:
				// fence and discard the previous scope so nothing crosses over.
				commandsGenerations.set(
					previous,
					(commandsGenerations.get(previous) ?? 0) + 1,
				);
				modelsGenerations.set(
					previous,
					(modelsGenerations.get(previous) ?? 0) + 1,
				);
				commandsInFlight.delete(previous);
				modelsInFlight.delete(previous);
				set((state) => {
					if (!(previous in state.scopes)) return state;
					const scopes = { ...state.scopes };
					delete scopes[previous];
					return { scopes };
				});
			}
			clientBoundScopes.set(client, scope);
		},

		scopeForClient(client) {
			const bound = clientBoundScopes.get(client);
			if (bound !== undefined) return bound;
			let id = clientFallbackIds.get(client);
			if (id === undefined) {
				nextClientId += 1;
				id = `client:${nextClientId}`;
				clientFallbackIds.set(client, id);
			}
			return id;
		},

		async fetchCommands(scope, client, options = {}) {
			const force = options.force === true;
			const current = get().scopes[scope] ?? EMPTY_CATALOGUE;
			if (!force && isFresh(current.commands)) {
				return current.commands.items;
			}
			const gen = commandsGenerationOf(scope);
			if (!force) {
				const existing = commandsInFlight.get(scope);
				if (existing !== undefined && existing.generation === gen) {
					return existing.promise;
				}
			}
			if (force) {
				commandsGenerations.set(
					scope,
					(commandsGenerations.get(scope) ?? 0) + 1,
				);
			}
			const activeGen = commandsGenerationOf(scope);
			if (typeof client.commands !== "function") {
				set((state) => {
					const bucket = state.scopes[scope] ?? EMPTY_CATALOGUE;
					return {
						scopes: {
							...state.scopes,
							[scope]: {
								...bucket,
								commands: {
									...bucket.commands,
									loading: false,
									failed: true,
								},
							},
						},
					};
				});
				return null;
			}
			set((state) => {
				const bucket = state.scopes[scope] ?? EMPTY_CATALOGUE;
				if (bucket.commands.loading) return state;
				return {
					scopes: {
						...state.scopes,
						[scope]: {
							...bucket,
							commands: {
								...bucket.commands,
								loading: true,
							},
						},
					},
				};
			});
			const load = client.commands;
			let rawPromise: Promise<{ commands: SlashCommand[] }>;
			try {
				rawPromise = Promise.resolve(load.call(client));
			} catch (err) {
				rawPromise = Promise.reject(err);
			}
			const promise = rawPromise
				.then(
					(response) => {
						if (commandsGenerationOf(scope) !== activeGen) return null;
						const items = response.commands;
						set((state) => {
							const bucket = state.scopes[scope] ?? EMPTY_CATALOGUE;
							return {
								scopes: {
									...state.scopes,
									[scope]: {
										...bucket,
										commands: {
											items,
											fetchedAt: now(),
											loading: false,
											failed: false,
										},
									},
								},
							};
						});
						return items;
					},
					() => {
						if (commandsGenerationOf(scope) !== activeGen) return null;
						set((state) => {
							const bucket = state.scopes[scope] ?? EMPTY_CATALOGUE;
							return {
								scopes: {
									...state.scopes,
									[scope]: {
										...bucket,
										commands: {
											...bucket.commands,
											loading: false,
											failed: true,
										},
									},
								},
							};
						});
						return null;
					},
				)
				.finally(() => {
					const entry = commandsInFlight.get(scope);
					if (entry?.promise === promise) commandsInFlight.delete(scope);
				});
			commandsInFlight.set(scope, { generation: activeGen, promise });
			return promise;
		},

		async fetchModels(scope, client, options = {}) {
			const force = options.force === true;
			const current = get().scopes[scope] ?? EMPTY_CATALOGUE;
			if (!force && isFresh(current.models)) {
				return current.models.items;
			}
			const gen = modelsGenerationOf(scope);
			if (!force) {
				const existing = modelsInFlight.get(scope);
				if (existing !== undefined && existing.generation === gen) {
					return existing.promise;
				}
			}
			if (force) {
				modelsGenerations.set(scope, (modelsGenerations.get(scope) ?? 0) + 1);
			}
			const activeGen = modelsGenerationOf(scope);
			if (typeof client.models !== "function") {
				set((state) => {
					const bucket = state.scopes[scope] ?? EMPTY_CATALOGUE;
					return {
						scopes: {
							...state.scopes,
							[scope]: {
								...bucket,
								models: {
									...bucket.models,
									loading: false,
									failed: true,
								},
							},
						},
					};
				});
				return null;
			}
			set((state) => {
				const bucket = state.scopes[scope] ?? EMPTY_CATALOGUE;
				if (bucket.models.loading) return state;
				return {
					scopes: {
						...state.scopes,
						[scope]: {
							...bucket,
							models: {
								...bucket.models,
								loading: true,
							},
						},
					},
				};
			});
			const load = client.models;
			let rawPromise: Promise<{
				models: ModelEntry[];
				default?: ModelDefault | null;
			}>;
			try {
				rawPromise = Promise.resolve(load.call(client));
			} catch (err) {
				rawPromise = Promise.reject(err);
			}
			const promise = rawPromise
				.then(
					(response) => {
						if (modelsGenerationOf(scope) !== activeGen) return null;
						const items = response.models;
						const defaultModel = response.default;
						set((state) => {
							const bucket = state.scopes[scope] ?? EMPTY_CATALOGUE;
							return {
								scopes: {
									...state.scopes,
									[scope]: {
										...bucket,
										models: {
											items,
											defaultModel,
											lastError: null,
											fetchedAt: now(),
											loading: false,
											failed: false,
										},
									},
								},
							};
						});
						return items;
					},
					(cause: unknown) => {
						if (modelsGenerationOf(scope) !== activeGen) return null;
						set((state) => {
							const bucket = state.scopes[scope] ?? EMPTY_CATALOGUE;
							return {
								scopes: {
									...state.scopes,
									[scope]: {
										...bucket,
										models: {
											...bucket.models,
											lastError: cause,
											loading: false,
											failed: true,
										},
									},
								},
							};
						});
						return null;
					},
				)
				.finally(() => {
					const entry = modelsInFlight.get(scope);
					if (entry?.promise === promise) modelsInFlight.delete(scope);
				});
			modelsInFlight.set(scope, { generation: activeGen, promise });
			return promise;
		},

		invalidate(scope) {
			commandsGenerations.set(scope, (commandsGenerations.get(scope) ?? 0) + 1);
			modelsGenerations.set(scope, (modelsGenerations.get(scope) ?? 0) + 1);
			commandsInFlight.delete(scope);
			modelsInFlight.delete(scope);
			set((state) => {
				const bucket = state.scopes[scope];
				if (!bucket) return state;
				return {
					scopes: {
						...state.scopes,
						[scope]: {
							commands: {
								...bucket.commands,
								fetchedAt: null,
								loading: false,
							},
							models: {
								...bucket.models,
								fetchedAt: null,
								loading: false,
							},
						},
					},
				};
			});
		},

		invalidateAll() {
			globalGeneration += 1;
			commandsGenerations.clear();
			modelsGenerations.clear();
			commandsInFlight.clear();
			modelsInFlight.clear();
			set((state) => {
				const keys = Object.keys(state.scopes);
				if (keys.length === 0) return state;
				const scopes: Record<string, ScopedCatalogue> = {};
				for (const key of keys) {
					const bucket = state.scopes[key];
					if (!bucket) continue;
					scopes[key] = {
						commands: {
							...bucket.commands,
							fetchedAt: null,
							loading: false,
						},
						models: {
							...bucket.models,
							fetchedAt: null,
							loading: false,
						},
					};
				}
				return { scopes };
			});
		},

		reset() {
			globalGeneration += 1;
			commandsGenerations.clear();
			modelsGenerations.clear();
			commandsInFlight.clear();
			modelsInFlight.clear();
			set({ scopes: {} });
		},
	}));
}

export function readCatalogue(
	snapshot: CatalogueSnapshot,
	scope: string | null,
): ScopedCatalogue {
	if (scope === null) return EMPTY_CATALOGUE;
	return snapshot.scopes[scope] ?? EMPTY_CATALOGUE;
}

/** Stable key identifying one `(account, computer, route revision)` catalogue bucket. */
export function catalogueScopeKey(input: {
	revision: number;
	tunnelId: string | null;
	warmScope?: { accountId: string | null; routeKey: string } | string | null;
}): string {
	const warm =
		input.warmScope == null
			? ""
			: typeof input.warmScope === "string"
				? input.warmScope
				: `${input.warmScope.accountId ?? ""}|${input.warmScope.routeKey}`;
	return `${input.revision}:${input.tunnelId ?? ""}:${warm}`;
}

/** Process-wide shared catalogue store, reset on route switches and sign-out. */
export const catalogueStore = createCatalogueStore();

interface ConfigStoreLike {
	getState: () => {
		frameCount?: number;
		changedKeys?: string[];
		resynced?: boolean;
	};
	subscribe: (
		listener: (next: {
			frameCount?: number;
			changedKeys?: string[];
			resynced?: boolean;
		}) => void,
	) => () => void;
}

const watchedConfigStores = new WeakSet<object>();

/**
 * Attaches at most one invalidation subscription per `configStore` instance so
 * `/api/config/events` changes or resyncs that land while no `<Session />`
 * screen is mounted still expire `catalogueStore`. Returns an unsubscribe handle
 * when newly attached (for provider teardown); repeated calls for an already
 * watched store return a no-op cleanup.
 */
export function attachCatalogueConfigInvalidation(
	store: ConfigStoreLike | null | undefined,
	shouldReread: (changedKeys: string[], resynced: boolean) => boolean,
): () => void {
	if (
		!store ||
		typeof store.getState !== "function" ||
		typeof store.subscribe !== "function"
	) {
		return () => {};
	}
	if (watchedConfigStores.has(store)) return () => {};
	watchedConfigStores.add(store);
	let seen = store.getState().frameCount ?? 0;
	const unsubscribe = store.subscribe((next) => {
		const count = next.frameCount ?? 0;
		if (count === seen) return;
		seen = count;
		if (shouldReread(next.changedKeys ?? [], next.resynced === true)) {
			catalogueStore.getState().invalidateAll();
		}
	});
	return () => {
		watchedConfigStores.delete(store);
		unsubscribe();
	};
}
