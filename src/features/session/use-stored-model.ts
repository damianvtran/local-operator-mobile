import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { getStartupAuthorization } from "@/connection/startup-authorization";
import type { ModelEntry, SessionProjection } from "@/contracts";
import {
	effortAfterModelChange,
	effortOffer,
} from "@/features/home/picker-model";
import { OUTBOX_POLICY } from "@/features/session/outbox";
import { isRelayError, type RelayEndpoints } from "@/relay";
import { catalogueStore, readCatalogue } from "@/state/catalogue-store";

export type StoredModelChoice = { model: ModelEntry; effort: string | null };

/**
 * Failures where the runtime refused `set_model`/`set_effort` AFTER the session
 * was reachable (resumed by this attempt, or already live). Told apart from a
 * failed resume on purpose: the composer words an ended-session Send failure as
 * "couldn't be reopened … tap Ended", which is false once the resume landed —
 * the header already reads Live/Idle and has no Ended control (PR #350 D2/U1).
 *
 * A mark, not a wrapper class: the thrown value stays the relay's own error, so
 * its `status`/`kind` reach every existing reader (the sheet callers and the
 * HTTP contract tests assert the 409) unchanged. Only the relay commands are
 * marked; local pre-checks and ownership-drift errors are not a statement about
 * a reopened session and keep the old wording.
 */
const refusedSettings = new WeakSet<object>();

export const isStoredSettingsRefusal = (error: unknown): boolean =>
	typeof error === "object" && error !== null && refusedSettings.has(error);

const markedRefusal = async (run: () => Promise<unknown>) => {
	try {
		await run();
	} catch (error) {
		const marked =
			typeof error === "object" && error !== null
				? error
				: new Error(String(error));
		refusedSettings.add(marked);
		throw marked;
	}
};

export const storedEfforts = (model: ModelEntry) => {
	const offer = effortOffer({
		supported: true,
		chosenModel: model,
		models: [model],
		catalogueDefault: undefined,
	});
	return offer.kind === "ladder" ? [...offer.rungs] : [];
};

/** The relay cannot set a cold runtime's model. Keep intent on the phone until an
 * explicit Resume/Send, then use the existing same-session protocol. In particular,
 * neither opening the picker nor choosing a row may spawn a process. A refusal
 * keeps the intent and never admits a prompt under the wrong model. */
export async function applyStoredModel(
	client: Pick<RelayEndpoints, "resumeSession" | "command">,
	sessionId: string,
	choice: StoredModelChoice,
	resume: boolean,
	assertCurrent: () => void = () => {},
	/** Told once the resume landed: from then on the runtime is awake whatever
	 *  happens to the switch or the prompt after it (`reopening`'s `maybeWoke`). */
	onResumed: () => void = () => {},
) {
	if (choice.model.connected === false)
		throw new Error("model is not connected");
	if (
		choice.effort !== null &&
		!storedEfforts(choice.model).includes(choice.effort)
	)
		throw new Error("effort is not supported by the selected model");
	assertCurrent();
	if (resume) {
		await client.resumeSession(sessionId, {
			beforeDispatch: assertCurrent,
			timeoutMs: OUTBOX_POLICY.attemptTimeoutMs,
		});
		onResumed();
	}
	assertCurrent();
	// Combine `effort` into the single `set_model` call so ended-session
	// resume-then-send drops from 4 sequential HTTP RTTs to 3 (`server.py:9892`
	// accepts optional `effort` and delegates to `set_model_effort`; older
	// runtimes ignore unknown keys and use the model's default). Deliberately
	// omits `defer_ok`: per `server.py:1517`, a caller that must block a
	// subsequent `prompt` on a settings refusal waits for the synchronous ack.
	// That holds mid-turn too, where the reopen hand-off below now calls this
	// (a pick made while the reopened chat's first turn already runs): the
	// runtime takes a non-deferred switch without waiting for the turn to end
	// and applies it at the next model call — PR #466 review round 1 measured
	// 31–91 ms mid-turn, nothing blocked.
	await markedRefusal(() =>
		client.command(
			sessionId,
			{
				op: "set_model",
				provider: choice.model.provider,
				model_id: choice.model.model_id,
				...(choice.effort !== null ? { effort: choice.effort } : {}),
			},
			{
				beforeDispatch: assertCurrent,
				timeoutMs: OUTBOX_POLICY.attemptTimeoutMs,
			},
		),
	);
	assertCurrent();
}

/** `detail` returned by `POST /api/sessions/{id}/command` when a runtime
 *  accepts a `defer_ok` switch immediately before executing its body
 *  (mirrors `local_operator/mobile/web/src/lib/settings-defer.ts`). */
export const QUEUED_SETTINGS_DETAIL = "queued";

type OptimisticPhase = "idle" | "in-flight" | "queued" | "settled";

interface OptimisticSettings {
	model: ModelEntry | null;
	effort: string | null;
	/** Snapshot key and deferred `request_id` for each staged optimistic pick.
	 *  - `"in-flight"`: HTTP POST pending.
	 *  - `"queued"`: runtime acked `detail: "queued"`; stays visible across
	 *    unrelated repaints until `projection.settings_results[kind]` arrives
	 *    with a matching `request_id` (or the projection already displays it).
	 *  - `"settled"`: legacy synchronous ack (without `detail: "queued"`). */
	modelBaseVersion: number | null;
	modelBaseKey: string;
	modelToken: number;
	modelRequestId: string | null;
	modelPhase: OptimisticPhase;
	effortBaseVersion: number | null;
	effortBaseValue: string;
	effortToken: number;
	effortRequestId: string | null;
	effortPhase: OptimisticPhase;
}

const EMPTY_OPTIMISTIC: OptimisticSettings = {
	model: null,
	effort: null,
	modelBaseVersion: null,
	modelBaseKey: "",
	modelToken: 0,
	modelRequestId: null,
	modelPhase: "idle",
	effortBaseVersion: null,
	effortBaseValue: "",
	effortToken: 0,
	effortRequestId: null,
	effortPhase: "idle",
};

const syncRandomUuid = (): string | null => {
	const cryptoObj = globalThis.crypto;
	if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
		return cryptoObj.randomUUID();
	}
	return null;
};

const resolveRequestId = async (existing: string | null): Promise<string> => {
	if (existing !== null) return existing;
	const { randomUUID } = await import("expo-crypto");
	return randomUUID();
};

const resultDetail = (ack: unknown): string | undefined =>
	typeof ack === "object" &&
	ack !== null &&
	"detail" in ack &&
	typeof (ack as { detail?: unknown }).detail === "string"
		? (ack as { detail: string }).detail
		: undefined;

const modelMatchesProjection = (
	model: ModelEntry,
	projection: SessionProjection,
): boolean => {
	const sel = projection.model_selector;
	const label = projection.model_label;
	const full = `${model.provider}/${model.model_id}`;
	return (
		(sel.length > 0 && (sel === model.selector || sel === full)) ||
		(label.length > 0 &&
			(label === model.selector ||
				label === full ||
				label === model.model_id ||
				label === model.name))
	);
};

export function useStoredModel(input: {
	client: RelayEndpoints | null;
	sessionId: string;
	/** Remote ownership/capabilities are enforced before enabling this path. */
	enabled: boolean;
	ended: boolean;
	/** Stable admission identity, independent of ended → live projection changes. */
	ownership?: string;
	/** Optional explicit `(account, computer)` key for the shared catalogue store.
	 *  Defaults to the scope bound to `client` (deduplicating with `useSessionRuntime`). */
	scopeKey?: string;
	/** Current live projection, used to clear optimistic model/effort chip state
	 *  once the server publishes a reconciling projection frame. */
	projection?: SessionProjection | null;
}) {
	const {
		client,
		sessionId,
		enabled,
		ended,
		ownership = "local",
		scopeKey: explicitScopeKey,
		projection = null,
	} = input;
	const owner = useMemo(
		() => ({ client, sessionId, ownership }),
		[client, sessionId, ownership],
	);
	const live = useRef({ ended, enabled });
	live.current = { ended, enabled };
	const currentOwner = useRef(owner);
	currentOwner.current = owner;
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const [choice, setChoice] = useState<{
		owner: object;
		value: StoredModelChoice;
	} | null>(null);
	const pending = choice?.owner === owner ? choice.value : null;
	/* Which picker change last failed, owned HERE rather than in the screen
	 * (PR #350 U2): the screen's own state had no way to learn that the choice it
	 * described was later applied, so "Could not change the model." outlived a
	 * successful retry and delivery. It clears only when settings this lane owns
	 * land (a new pick's ACK, or `prepare` applying the stored choice) — never on
	 * a delivered message by itself, which says nothing about a live switch that
	 * was refused and is still not in effect. */
	const [settingsError, setSettingsError] = useState<"model" | "effort" | null>(
		null,
	);
	// Retain revoked intent as a refusal rather than silently sending with a
	// different model. The screen hides it, but Send must still explain failure.
	const choiceRef = useRef(choice);
	choiceRef.current = choice;
	const pendingRef = useRef(pending);
	pendingRef.current = pending;
	const remember = useCallback(
		(value: StoredModelChoice) => {
			const next = { owner, value };
			choiceRef.current = next;
			pendingRef.current = value;
			setChoice(next);
		},
		[owner],
	);
	const resolvedScope = useMemo(() => {
		if (!client) return null;
		if (explicitScopeKey !== undefined) {
			catalogueStore.getState().bindClientScope(client, explicitScopeKey);
			return explicitScopeKey;
		}
		return catalogueStore.getState().scopeForClient(client);
	}, [client, explicitScopeKey]);
	const catalogueSlice = useStore(
		catalogueStore,
		(state) => readCatalogue(state, resolvedScope).models,
	);
	const [epoch, retry] = useState(0);
	const retryEpochRef = useRef(0);
	useEffect(() => {
		const isExplicitRetry = epoch !== retryEpochRef.current;
		retryEpochRef.current = epoch;
		if (!enabled || !client || resolvedScope === null) return;
		// `/api/models` belongs to the computer, not an attached session runtime.
		// Route through the shared scoped store so `useSessionRuntime` and
		// `useStoredModel` share one single-flight request and cache TTL.
		void catalogueStore
			.getState()
			.fetchModels(resolvedScope, client, { force: isExplicitRetry });
	}, [client, resolvedScope, enabled, epoch]);

	// Owner-scoped optimistic chip values for live `set_model` / `set_effort`
	// switches (`defer_ok: true`). Cleared automatically on owner switch, on the
	// next reconciling server projection, or on RPC failure (token-fenced so an
	// older failure never reverts a newer pick).
	const [optimisticState, setOptimisticState] = useState<{
		owner: object;
		value: OptimisticSettings;
	}>({ owner, value: EMPTY_OPTIMISTIC });
	const optimistic =
		optimisticState.owner === owner ? optimisticState.value : EMPTY_OPTIMISTIC;
	const optimisticTokenRef = useRef(0);
	const projectionRef = useRef(projection);
	projectionRef.current = projection;

	useEffect(() => {
		if (projection === null) return;
		if (optimistic.model === null && optimistic.effort === null) return;
		const modelKey = `${projection.model_selector}|${projection.model_label}`;
		const results = projection.settings_results;
		const modelOutcome =
			optimistic.modelRequestId !== null &&
			results?.model?.request_id === optimistic.modelRequestId
				? results.model
				: null;
		const effortOutcome =
			optimistic.effortRequestId !== null &&
			results?.effort?.request_id === optimistic.effortRequestId
				? results.effort
				: null;

		const clearModel =
			optimistic.model !== null &&
			(modelOutcome !== null ||
				(modelKey !== optimistic.modelBaseKey &&
					modelMatchesProjection(optimistic.model, projection)) ||
				(optimistic.modelPhase === "settled" &&
					(modelKey !== optimistic.modelBaseKey ||
						(!projection.streaming &&
							optimistic.modelBaseVersion !== null &&
							projection.version !== optimistic.modelBaseVersion))));
		const clearEffort =
			optimistic.effort !== null &&
			(effortOutcome !== null ||
				(projection.effort !== optimistic.effortBaseValue &&
					projection.effort === optimistic.effort) ||
				(optimistic.effortPhase === "settled" &&
					(projection.effort !== optimistic.effortBaseValue ||
						(!projection.streaming &&
							optimistic.effortBaseVersion !== null &&
							projection.version !== optimistic.effortBaseVersion))));

		if (!clearModel && !clearEffort) return;

		setOptimisticState((prev) => {
			if (prev.owner !== owner) return prev;
			const cur = prev.value;
			const dropModel = clearModel && cur.modelToken === optimistic.modelToken;
			const dropEffort =
				clearEffort && cur.effortToken === optimistic.effortToken;
			if (!dropModel && !dropEffort) return prev;
			return {
				owner,
				value: {
					...cur,
					...(dropModel
						? { model: null, modelPhase: "idle", modelRequestId: null }
						: undefined),
					...(dropEffort
						? { effort: null, effortPhase: "idle", effortRequestId: null }
						: undefined),
				},
			};
		});
		if (modelOutcome !== null && !modelOutcome.ok) {
			setSettingsError("model");
		} else if (effortOutcome !== null && !effortOutcome.ok) {
			setSettingsError("effort");
		}
	}, [
		owner,
		optimistic.model,
		optimistic.modelToken,
		optimistic.modelRequestId,
		optimistic.modelPhase,
		optimistic.modelBaseKey,
		optimistic.modelBaseVersion,
		optimistic.effort,
		optimistic.effortToken,
		optimistic.effortRequestId,
		optimistic.effortPhase,
		optimistic.effortBaseValue,
		optimistic.effortBaseVersion,
		projection,
		projection?.version,
		projection?.streaming,
		projection?.model_selector,
		projection?.model_label,
		projection?.effort,
		projection?.settings_results,
	]);
	const pick = useCallback(
		(model: ModelEntry, effort?: string | null) => {
			if (!enabled || model.connected === false) return;
			const offer = effortOffer({
				supported: true,
				chosenModel: model,
				models: [model],
				catalogueDefault: undefined,
			});
			const valid = effortAfterModelChange(
				effort === undefined ? (pendingRef.current?.effort ?? null) : effort,
				offer,
			);
			remember({ model, effort: valid });
		},
		[enabled, remember],
	);
	// Header Resume and composer Send share preparation, including an ack that
	// arrives before React repaints. Otherwise two explicit actions can interleave
	// a late set_model with the first admitted prompt.
	const applying = useRef<{
		owner: object;
		choice: StoredModelChoice;
		promise: Promise<void>;
	} | null>(null);
	/* The owner whose chat THIS screen is reopening: recorded when Send's
	 * `beforeSend` (`prepare`) finishes, or the header's Resume starts, while the
	 * chat is still ended; cleared when the live frame arrives. Between the two, a cold boot holds the prompt (the
	 * relay answers a cold `/command` only once the runtime admits it, up to
	 * `PROMPT_WAKE_ACK_WINDOW_S` = 15 s) and the projection still reads `ended`,
	 * so a pick lands on this stored lane AFTER `prepare` already applied the
	 * earlier choice. Without the hand-off below that pick sat in `pending` — the
	 * chip showed it, the running turn never got it — until the NEXT send.
	 * `left` is what the reopen itself left pending (`null` once applied, or the
	 * refused choice it already reported), so only a LATER pick is handed off and
	 * a refusal the composer already showed is not silently retried.
	 * `maybeWoke` is whether any request of this reopen may have woken the
	 * runtime (a resume landed, or a resume/prompt lost its ack). Until it is
	 * set, a definite refusal of the waking request disarms the record
	 * (`sendFailed`): this screen woke nothing, so if another surface resumes the
	 * chat later the phone must not push a `set_model` into it (PR #466 MAJOR-1). */
	const reopening = useRef<{
		owner: object;
		left: StoredModelChoice | null;
		maybeWoke: boolean;
	} | null>(null);
	/* Re-arming keeps an earlier attempt's `maybeWoke`: a lost ack from a
	 * previous Send may still wake the chat even if this attempt is refused. */
	const armReopen = useCallback(
		(left: StoredModelChoice | null, woke: boolean) => {
			const prev = reopening.current;
			reopening.current = {
				owner,
				left,
				maybeWoke: woke || (prev?.owner === owner && prev.maybeWoke),
			};
		},
		[owner],
	);
	/** A Send (or the header's Resume) failed. A definite refusal (the relay's
	 *  own `envelope !== "keep"` verdict, the one the outbox settles the prompt
	 *  by) of a reopen that has not possibly woken anything disarms the hand-off;
	 *  anything else (lost ack, unknown error) may have woken the chat, so the
	 *  record stays and remembers that. */
	const sendFailed = useCallback(
		(failure: unknown) => {
			const armed = reopening.current;
			if (armed?.owner !== owner) return;
			const definite = isRelayError(failure) && failure.envelope !== "keep";
			if (definite && !armed.maybeWoke) reopening.current = null;
			else if (!definite) reopening.current = { ...armed, maybeWoke: true };
		},
		[owner],
	);
	const assertOwner = useCallback(() => {
		if (!mounted.current || !client || currentOwner.current !== owner)
			throw new Error("session route or ownership changed");
		if (choiceRef.current && choiceRef.current.owner !== owner)
			throw new Error("model selection unavailable after ownership changed");
		return client;
	}, [client, owner]);
	const prepare = useCallback(
		async (ready?: Promise<boolean>) => {
			const endpoints = assertOwner();
			// The gesture has acquired this exact settings transaction. A screen
			// unmount may not cancel it, nor can a new owner or login inherit it.
			const auth = getStartupAuthorization();
			const check = () => {
				if (
					getStartupAuthorization() !== auth ||
					currentOwner.current !== owner
				)
					throw new Error("session route or ownership changed");
			};
			// A retained Retry acquires this lease at the press, before its durable
			// identity check. No settings change is allowed until the check passes.
			if (ready) {
				if (!(await ready)) return;
				check();
			}
			const reopen = live.current.ended;
			let woke = false;
			try {
				// Serialize newer intent behind the old ACK, then read the synchronous
				// ref, not a render snapshot. Header Resume and Send share this barrier.
				for (;;) {
					const captured = pendingRef.current;
					const existing = applying.current;
					if (existing?.owner === owner) {
						try {
							await existing.promise;
						} catch (error) {
							check();
							if (pendingRef.current === existing.choice) throw error;
						}
						check();
						continue;
					}
					if (!captured) return;
					const assertCurrent = () => {
						check();
						if (owner.ownership !== "local")
							throw new Error(
								"stored model selection requires local ownership",
							);
						if (pendingRef.current !== captured)
							throw new Error("model selection changed during preparation");
					};
					const promise = applyStoredModel(
						endpoints,
						sessionId,
						captured,
						live.current.ended,
						assertCurrent,
						() => {
							woke = true;
						},
					);
					applying.current = { owner, choice: captured, promise };
					try {
						await promise;
						if (pendingRef.current === captured) {
							pendingRef.current = null;
							choiceRef.current = null;
							setChoice(null);
							// The newest stored choice is now the runtime's: any earlier
							// picker failure on this lane no longer applies (U2).
							setSettingsError(null);
						}
					} catch (error) {
						check();
						if (pendingRef.current === captured) throw error;
					} finally {
						if (applying.current?.promise === promise) applying.current = null;
					}
				}
			} finally {
				// Synchronous after the last await, so no pick can slip between the
				// loop's final read and this record of what the reopen left pending.
				// Already live by now: the loop applied every pick up to its last read
				// and later picks take the live lane, so there is nothing to hand off.
				if (reopen && live.current.ended) armReopen(pendingRef.current, woke);
			}
		},
		[assertOwner, sessionId, owner, armReopen],
	);
	/* A picker change starts by retiring the previous failure (the reader acted
	 * again) and records its own kind if it fails; the rejection still reaches
	 * the caller, whose sheet handler only needs to stop it going unhandled. */
	const recordingFailure = useCallback(
		async (kind: "model" | "effort", run: () => Promise<void>) => {
			setSettingsError(null);
			try {
				await run();
			} catch (error) {
				setSettingsError(kind);
				throw error;
			}
		},
		[],
	);
	/* The reopen landed: the chat this screen woke is live. A choice still
	 * pending was picked after `prepare` ran (see `reopening`), so it goes to the
	 * runtime now rather than at the next send — the same `prepare` lane Send
	 * uses (`set_model` with its effort, no resume once live), which the runtime
	 * applies at its next provider call. A choice made before the reopen is not
	 * handed off: `prepare` applied it ahead of the prompt, or reported its
	 * refusal (`left`) and keeps it for the next Send. Only THIS screen's
	 * reopen hands off; a chat another surface resumed keeps its stored intent
	 * until an explicit Resume/Send, as before. */
	useEffect(() => {
		const reopened = reopening.current;
		if (ended || reopened?.owner !== owner) return;
		reopening.current = null;
		if (!pendingRef.current || pendingRef.current === reopened.left) return;
		void recordingFailure("model", prepare).catch(() => {});
	}, [ended, owner, prepare, recordingFailure]);
	// Both sheet callbacks use this same intent lane after Resume. A failed
	// effort ACK must never resurrect model A over a later explicit model B.
	const selectModel = useCallback(
		async (model: ModelEntry) =>
			recordingFailure("model", async () => {
				const endpoints = assertOwner();
				if (live.current.enabled) {
					pick(model);
					return;
				}
				if (pendingRef.current) {
					remember({
						model,
						effort: effortAfterModelChange(
							pendingRef.current.effort,
							effortOffer({
								supported: true,
								chosenModel: model,
								models: [model],
								catalogueDefault: undefined,
							}),
						),
					});
					await prepare();
				} else {
					const token = ++optimisticTokenRef.current;
					const syncId = syncRandomUuid();
					const base = projectionRef.current;
					const baseKey = base
						? `${base.model_selector}|${base.model_label}`
						: "";
					const baseVersion = base?.version ?? null;
					const offer = effortOffer({
						supported: true,
						chosenModel: model,
						models: [model],
						catalogueDefault: undefined,
					});
					setOptimisticState((prev) => {
						const cur = prev.owner === owner ? prev.value : EMPTY_OPTIMISTIC;
						const nextEffort =
							cur.effort !== null
								? effortAfterModelChange(cur.effort, offer)
								: null;
						return {
							owner,
							value: {
								...cur,
								model,
								modelBaseVersion: baseVersion,
								modelBaseKey: baseKey,
								modelToken: token,
								modelRequestId: syncId,
								modelPhase: "in-flight",
								...(cur.effort !== null ? { effort: nextEffort } : undefined),
							},
						};
					});
					try {
						const requestId = await resolveRequestId(syncId);
						if (syncId === null) {
							setOptimisticState((prev) => {
								if (prev.owner !== owner || prev.value.modelToken !== token)
									return prev;
								return {
									owner,
									value: { ...prev.value, modelRequestId: requestId },
								};
							});
						}
						const ack = await endpoints.command(sessionId, {
							op: "set_model",
							provider: model.provider,
							model_id: model.model_id,
							defer_ok: true,
							request_id: requestId,
						});
						assertOwner();
						const queued = resultDetail(ack) === QUEUED_SETTINGS_DETAIL;
						const outcome = projectionRef.current?.settings_results?.model;
						if (outcome && outcome.request_id === requestId) {
							setOptimisticState((prev) => {
								if (prev.owner !== owner || prev.value.modelToken !== token)
									return prev;
								return {
									owner,
									value: {
										...prev.value,
										model: null,
										modelPhase: "idle",
										modelRequestId: null,
									},
								};
							});
							if (!outcome.ok) setSettingsError("model");
							return;
						}
						setOptimisticState((prev) => {
							if (prev.owner !== owner || prev.value.modelToken !== token)
								return prev;
							return {
								owner,
								value: {
									...prev.value,
									modelPhase: queued ? "queued" : "settled",
									modelRequestId: requestId,
								},
							};
						});
					} catch (error) {
						setOptimisticState((prev) => {
							if (prev.owner !== owner || prev.value.modelToken !== token)
								return prev;
							return {
								owner,
								value: {
									...prev.value,
									model: null,
									modelPhase: "idle",
									modelRequestId: null,
								},
							};
						});
						throw error;
					}
				}
			}),
		[assertOwner, owner, pick, remember, prepare, sessionId, recordingFailure],
	);
	const selectEffort = useCallback(
		async (effort: string, model?: ModelEntry | null) =>
			recordingFailure("effort", async () => {
				const endpoints = assertOwner();
				if (live.current.enabled) {
					if (model) pick(model, effort);
					return;
				}
				if (pendingRef.current) {
					remember({ ...pendingRef.current, effort });
					await prepare();
				} else {
					const token = ++optimisticTokenRef.current;
					const syncId = syncRandomUuid();
					const base = projectionRef.current;
					const baseVersion = base?.version ?? null;
					const baseEffort = base?.effort ?? "";
					setOptimisticState((prev) => {
						const cur = prev.owner === owner ? prev.value : EMPTY_OPTIMISTIC;
						return {
							owner,
							value: {
								...cur,
								effort,
								effortBaseVersion: baseVersion,
								effortBaseValue: baseEffort,
								effortToken: token,
								effortRequestId: syncId,
								effortPhase: "in-flight",
							},
						};
					});
					try {
						const requestId = await resolveRequestId(syncId);
						if (syncId === null) {
							setOptimisticState((prev) => {
								if (prev.owner !== owner || prev.value.effortToken !== token)
									return prev;
								return {
									owner,
									value: { ...prev.value, effortRequestId: requestId },
								};
							});
						}
						const ack = await endpoints.command(sessionId, {
							op: "set_effort",
							effort,
							defer_ok: true,
							request_id: requestId,
						});
						assertOwner();
						const queued = resultDetail(ack) === QUEUED_SETTINGS_DETAIL;
						const outcome = projectionRef.current?.settings_results?.effort;
						if (outcome && outcome.request_id === requestId) {
							setOptimisticState((prev) => {
								if (prev.owner !== owner || prev.value.effortToken !== token)
									return prev;
								return {
									owner,
									value: {
										...prev.value,
										effort: null,
										effortPhase: "idle",
										effortRequestId: null,
									},
								};
							});
							if (!outcome.ok) setSettingsError("effort");
							return;
						}
						setOptimisticState((prev) => {
							if (prev.owner !== owner || prev.value.effortToken !== token)
								return prev;
							return {
								owner,
								value: {
									...prev.value,
									effortPhase: queued ? "queued" : "settled",
									effortRequestId: requestId,
								},
							};
						});
					} catch (error) {
						setOptimisticState((prev) => {
							if (prev.owner !== owner || prev.value.effortToken !== token)
								return prev;
							return {
								owner,
								value: {
									...prev.value,
									effort: null,
									effortPhase: "idle",
									effortRequestId: null,
								},
							};
						});
						throw error;
					}
				}
			}),
		[assertOwner, owner, pick, remember, prepare, sessionId, recordingFailure],
	);
	const resume = useCallback(async () => {
		const endpoints = assertOwner();
		// Recorded BEFORE the await: a pick made while the bare resume is in
		// flight is a later pick, and must be handed off once the chat is live.
		const viaPrepare = Boolean(pendingRef.current || choiceRef.current);
		if (!viaPrepare && owner.ownership !== "local")
			throw new Error("resume requires local ownership");
		if (live.current.ended) armReopen(pendingRef.current, false);
		try {
			if (viaPrepare) return await prepare();
			await endpoints.resumeSession(sessionId);
		} catch (error) {
			// A Resume refused outright woke nothing: disarm, as for a refused
			// prompt. A lost ack keeps the record (it may have woken the chat).
			sendFailed(error);
			throw error;
		}
		// Landed: a later refused Send must not disarm a chat this screen woke.
		const armed = reopening.current;
		if (armed?.owner === owner) armReopen(armed.left, true);
		assertOwner();
	}, [prepare, assertOwner, owner, sessionId, armReopen, sendFailed]);
	const missingClient = enabled && client === null;
	const waitingInitialFetch =
		enabled &&
		client !== null &&
		catalogueSlice.fetchedAt === null &&
		!catalogueSlice.failed;
	return {
		resume,
		pending,
		optimisticModel: optimistic.model,
		optimisticEffort: optimistic.effort,
		pick,
		selectModel,
		selectEffort,
		prepare,
		sendFailed,
		settingsError,
		clearSettingsError: () => setSettingsError(null),
		models: client !== null ? catalogueSlice.items : [],
		loading: !missingClient && (catalogueSlice.loading || waitingInitialFetch),
		failed: missingClient || catalogueSlice.failed,
		retry: () => retry((value) => value + 1),
	};
}
