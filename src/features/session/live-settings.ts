import { useCallback, useEffect, useRef, useState } from "react";

import type { ModelEntry, SessionProjection } from "@/contracts";
import { isRelayError } from "@/relay";

/** `detail` returned by a runtime that accepts a `defer_ok` switch immediately
 *  before executing its body (mirrors
 *  `local_operator/mobile/web/src/lib/settings-defer.ts`). */
export const QUEUED_SETTINGS_DETAIL = "queued";

export type SettingsKind = "model" | "effort";
export type OptimisticPhase = "idle" | "in-flight" | "queued" | "settled";

/** The projection fields a live settings switch reads. Only these primitives
 *  cross from the adopted transcript to Home: the whole `SessionProjection` is a
 *  fresh identity on every streamed tick and would re-render Home per token.
 *  The existing version is read only for the bounded legacy fallback. */
export type LiveSettingsProjection = Pick<
	SessionProjection,
	"model_selector" | "model_label" | "effort" | "settings_results"
> &
	Partial<Pick<SessionProjection, "version">>;

/**
 * How long a SYNCHRONOUS (non-`queued`) ack gets to show up in the projection
 * before the lane calls the switch a failure.
 *
 * WHY A BOUND AT ALL. A `defer_ok` switch on a current runtime publishes its
 * outcome as `settings_results[kind]` (no timeout needed — a queued switch is
 * legitimately pending until the next provider call, however long that is). A
 * TUI-hosted owner (`TuiSessionHandle`) has no `request_id` on its switch
 * methods, so the runtime keeps the historic synchronous reply instead of
 * acking `queued`: its `detail` is a model read-back or an effort echo, not an
 * outcome, and it never publishes `settings_results`. Only the projection can
 * confirm the selected value. Without a bound a refused switch would sit
 * pending forever; with one, the lane can report an unconfirmed change.
 *
 * WHY 15 s. The relay's own command reply window is 15 s (contract §4.1: `504
 * {"error": "session did not answer"}`), and the runtime publishes the projection
 * state BEFORE writing its reply (`TuiSessionHandle.set_model_effort` refreshes
 * before returning). A non-deferred live switch was measured at 31–91 ms
 * mid-turn (PR #466 round 1, `use-stored-model.ts`), so this allows ample time
 * for the final frame, even if SSE coalesces intermediate frames.
 */
export const SETTINGS_CONFIRM_WINDOW_MS = 15_000;

/** What a switch's final verdict was, and how the lane learned it. */
export type SettingsOutcome = {
	kind: SettingsKind;
	ok: boolean;
	requestId: string;
	/** `result`: `settings_results[kind]` carried it (the deferred contract).
	 *  `projection`: the projection itself moved to the requested value (the
	 *  TUI-hosted / older-runtime fallback). `timeout`: a synchronous ack was
	 *  never confirmed inside `SETTINGS_CONFIRM_WINDOW_MS`. `refusal`: the HTTP
	 *  command itself was refused or failed. */
	via: "result" | "projection" | "timeout" | "refusal";
	/** The runtime's own sentence when it sent one; never a status code. */
	message: string | null;
	model: ModelEntry | null;
	effort: string | null;
	/** The thrown error for `via: "refusal"` (so callers can tell a definite
	 *  refusal from a lost request); `null` otherwise. */
	failure: unknown;
};

/** A same-value reversal normally needs a frame showing a different value
 *  before a return can confirm it. Own request-ID verdicts and the bounded
 *  legacy coalescence fallback are handled separately. `null` is an ordinary pick. */
type ReversalProjection = "await-departure" | "await-return" | null;

/** In-flight evidence shared with the transport callback, without repainting
 *  the sheet. A versionless projection can only witness a changed value
 *  through a new snapshot after dispatch. */
type DispatchBoundary = { before?: number | LiveSettingsProjection | null };

interface OptimisticSettings {
	model: ModelEntry | null;
	effort: string | null;
	/** Snapshot key and deferred `request_id` for each staged optimistic pick.
	 *  - `"in-flight"`: HTTP POST pending.
	 *  - `"queued"`: runtime acked `detail: "queued"`; stays visible across
	 *    unrelated repaints until `projection.settings_results[kind]` arrives
	 *    with a matching `request_id`, or the projection shows the requested
	 *    value.
	 *  - `"settled"`: legacy synchronous ack (without `detail: "queued"`); waits
	 *    at most `SETTINGS_CONFIRM_WINDOW_MS` for the projection to confirm it. */
	modelBaseKey: string;
	modelDispatch: DispatchBoundary | null;
	modelToken: number;
	modelRequestId: string | null;
	modelPhase: OptimisticPhase;
	modelReversal: ReversalProjection;
	effortBaseValue: string;
	effortDispatch: DispatchBoundary | null;
	effortToken: number;
	effortRequestId: string | null;
	effortPhase: OptimisticPhase;
	effortReversal: ReversalProjection;
}

const EMPTY_OPTIMISTIC: OptimisticSettings = {
	model: null,
	effort: null,
	modelBaseKey: "",
	modelDispatch: null,
	modelToken: 0,
	modelRequestId: null,
	modelPhase: "idle",
	modelReversal: null,
	effortBaseValue: "",
	effortDispatch: null,
	effortToken: 0,
	effortRequestId: null,
	effortPhase: "idle",
	effortReversal: null,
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

type ProjectionLike = Pick<
	LiveSettingsProjection,
	"model_selector" | "model_label" | "effort"
>;

/** Whether the projection's model is the one the reader picked. Compared on the
 *  selector first, then the label forms the runtime has used (`provider/model_id`,
 *  bare id, display name). */
export const modelMatchesProjection = (
	model: Pick<ModelEntry, "provider" | "model_id" | "selector"> &
		Partial<Pick<ModelEntry, "name">>,
	projection: ProjectionLike,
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
				(model.name !== undefined && label === model.name)))
	);
};

/** The runtime's identified verdict for `kind`, only when it answers THIS pick. */
const matchingResult = (
	projection: LiveSettingsProjection | null,
	kind: SettingsKind,
	requestId: string | null,
): { ok: boolean; message: string | null } | null => {
	if (projection === null || requestId === null) return null;
	const result = projection.settings_results?.[kind];
	if (!result || result.request_id !== requestId) return null;
	return {
		ok: result.ok,
		message:
			typeof result.message === "string" && result.message.trim() !== ""
				? result.message
				: typeof result.code === "string" && result.code.trim() !== ""
					? result.code
					: null,
	};
};

const modelKeyOf = (
	projection: Pick<LiveSettingsProjection, "model_selector" | "model_label">,
): string => `${projection.model_selector}|${projection.model_label}`;

const canConfirmByProjection = (
	reversal: ReversalProjection,
	movedFromBase: boolean,
	phase: OptimisticPhase,
	reversalEvidence: boolean,
): boolean =>
	reversal === null
		? movedFromBase || phase === "queued" || phase === "settled"
		: reversal === "await-return" && reversalEvidence;

const hasReversalEvidence = (
	projection: LiveSettingsProjection,
	dispatch: DispatchBoundary | null,
	kind: SettingsKind,
): boolean => {
	if (projection.settings_results?.[kind] !== undefined) return false;
	const before = dispatch?.before;
	if (typeof before === "number") {
		const version = projection.version;
		return version !== undefined && version > before;
	}
	return before !== undefined && projection !== before;
};

/** Core's SSE cap may coalesce B then A into just the final A. At the end of
 *  the existing legacy window, a matching snapshot newer than the actual
 *  POST's starting projection can prove the value in effect, not which request
 *  applied it. Legacy owners send no result ID (effort ACKs can even echo the
 *  request). Frames held before dispatch or carrying another result don't count. */
const hasFreshLegacyProjection = (
	projection: LiveSettingsProjection | null,
	dispatch: DispatchBoundary | null,
	kind: SettingsKind,
): projection is LiveSettingsProjection =>
	projection !== null &&
	typeof dispatch?.before === "number" &&
	hasReversalEvidence(projection, dispatch, kind);

const dropModel = (
	cur: OptimisticSettings,
	token: number,
): OptimisticSettings =>
	cur.model !== null && cur.modelToken === token
		? {
				...cur,
				model: null,
				modelPhase: "idle",
				modelRequestId: null,
				modelReversal: null,
				modelDispatch: null,
			}
		: cur;
const dropEffort = (
	cur: OptimisticSettings,
	token: number,
): OptimisticSettings =>
	cur.effort !== null && cur.effortToken === token
		? {
				...cur,
				effort: null,
				effortPhase: "idle",
				effortRequestId: null,
				effortReversal: null,
				effortDispatch: null,
			}
		: cur;

export type LiveSettingsSwitch = {
	optimisticModel: ModelEntry | null;
	optimisticEffort: string | null;
	modelPhase: OptimisticPhase;
	effortPhase: OptimisticPhase;
	/** Send `set_model` with `defer_ok` + `request_id`; resolves when the HTTP
	 *  ack lands (not when the runtime confirms it), rejects on an HTTP failure
	 *  after reverting the optimistic pick. */
	switchModel: (model: ModelEntry) => Promise<void>;
	/** Send `set_effort` with `defer_ok` + `request_id`. */
	switchEffort: (effort: string) => Promise<void>;
};

/**
 * The ONE live settings-switch lane (issue #590): `set_model` / `set_effort`
 * with the deferred-settings contract, shared by the session screen
 * (`useStoredModel`) and Home's adopted session (`useHomeModel`).
 *
 * WHY IT IS SHARED. Two dialects existed: Home sent a bare
 * `{op: "set_model", provider, model_id}`, treated the ack's `detail` (the
 * runtime's READ-BACK of the served model) as a success notice, and had no
 * optimistic state — so a pick racing an in-flight send could fail the send
 * while the green notice still claimed the switch succeeded. The session screen
 * already spoke the deferred contract. One lane makes both screens state the
 * same request (`defer_ok: true` + `request_id`), resolve the same outcome
 * (`settings_results[kind]` matched by `request_id`, else the projection
 * confirming the requested value), and paint the same optimistic pending state.
 *
 * STATE OWNERSHIP. `owner` identifies the chat/connection the picks belong to;
 * a different owner resets the optimistic state and fences late acks/timers so
 * an old chat's outcome can never move (or be painted on) a new one. The
 * `request` is caller-owned: the caller wraps it in the per-session command
 * chain (`enqueueSessionCommand`) so a pick is dispatched only after an
 * in-flight prompt/steer has settled.
 */
export function useLiveSettingsSwitch(input: {
	owner: object;
	projection: LiveSettingsProjection | null;
	/** Forward `beforeDispatch` to the transport, not the command FIFO, so the
	 *  legacy evidence boundary is recorded immediately before sending. */
	dispatch:
		| ((
				body: Record<string, unknown>,
				options: { beforeDispatch: () => void },
		  ) => Promise<unknown>)
		| null;
	/** The final verdict of a switch, once per pick. Read through a ref so an
	 *  inline closure never re-runs the reconciliation effect. */
	onOutcome?: (outcome: SettingsOutcome) => void;
	/** Test seam for the synchronous-ack confirmation window. */
	confirmWindowMs?: number;
}): LiveSettingsSwitch {
	const {
		owner,
		projection,
		confirmWindowMs = SETTINGS_CONFIRM_WINDOW_MS,
	} = input;
	const live = useRef(input);
	live.current = input;
	const ownerRef = useRef(owner);
	ownerRef.current = owner;
	const projectionRef = useRef(projection);
	projectionRef.current = projection;
	const captureDispatch = useCallback((boundary: DispatchBoundary) => {
		const current = projectionRef.current;
		boundary.before = current?.version ?? current;
	}, []);

	const [stored, setStored] = useState<{
		owner: object;
		value: OptimisticSettings;
	}>({ owner, value: EMPTY_OPTIMISTIC });
	const stateRef = useRef(stored);
	const tokenRef = useRef(0);
	const timers = useRef<{
		model: ReturnType<typeof setTimeout> | null;
		effort: ReturnType<typeof setTimeout> | null;
	}>({ model: null, effort: null });

	const clearTimer = useCallback((kind: SettingsKind) => {
		const timer = timers.current[kind];
		if (timer !== null) {
			clearTimeout(timer);
			timers.current[kind] = null;
		}
	}, []);
	useEffect(
		() => () => {
			clearTimer("model");
			clearTimer("effort");
		},
		[clearTimer],
	);
	// A new chat/connection invalidates every staged pick and its timer.
	// biome-ignore lint/correctness/useExhaustiveDependencies: `owner` is the trigger
	useEffect(() => {
		clearTimer("model");
		clearTimer("effort");
	}, [owner, clearTimer]);

	const optimistic = stored.owner === owner ? stored.value : EMPTY_OPTIMISTIC;

	/** Apply a change only while `forOwner` is still the active owner. */
	const apply = useCallback(
		(
			forOwner: object,
			change: (current: OptimisticSettings) => OptimisticSettings,
		) => {
			if (ownerRef.current !== forOwner) return;
			const current = stateRef.current;
			const cur = current.owner === forOwner ? current.value : EMPTY_OPTIMISTIC;
			const next = change(cur);
			if (next === cur) return;
			const wrapped = { owner: forOwner, value: next };
			stateRef.current = wrapped;
			setStored(wrapped);
		},
		[],
	);

	const emit = useCallback((forOwner: object, outcome: SettingsOutcome) => {
		if (ownerRef.current !== forOwner) return;
		live.current.onOutcome?.(outcome);
	}, []);

	/* Whether `token` is STILL the staged pick of this owner. The reconciliation
	 * effect drops the token the moment a projection frame settles it, and a
	 * newer pick overwrites it; an ack that lands afterwards must neither
	 * re-emit a verdict the lane already reported (one `onOutcome` per pick —
	 * the TUI-hosted owner publishes the projection before its reply, so the
	 * frame can win the race) nor paint a superseded pick's result or failure
	 * over the pick that now owns the state. */
	const ownsModelToken = useCallback((forOwner: object, token: number) => {
		if (ownerRef.current !== forOwner) return false;
		const cur = stateRef.current;
		const value = cur.owner === forOwner ? cur.value : EMPTY_OPTIMISTIC;
		return value.model !== null && value.modelToken === token;
	}, []);
	const ownsEffortToken = useCallback((forOwner: object, token: number) => {
		if (ownerRef.current !== forOwner) return false;
		const cur = stateRef.current;
		const value = cur.owner === forOwner ? cur.value : EMPTY_OPTIMISTIC;
		return value.effort !== null && value.effortToken === token;
	}, []);

	const armModelTimer = useCallback(
		(forOwner: object, token: number, requestId: string) => {
			clearTimer("model");
			timers.current.model = setTimeout(() => {
				timers.current.model = null;
				if (ownerRef.current !== forOwner) return;
				const cur = stateRef.current;
				const value = cur.owner === forOwner ? cur.value : EMPTY_OPTIMISTIC;
				if (
					value.model === null ||
					value.modelToken !== token ||
					value.modelPhase !== "settled"
				)
					return;
				const model = value.model;
				const projection = projectionRef.current;
				const confirmed =
					value.modelReversal !== null &&
					hasFreshLegacyProjection(projection, value.modelDispatch, "model") &&
					modelMatchesProjection(model, projection);
				apply(forOwner, (current) => dropModel(current, token));
				emit(forOwner, {
					kind: "model",
					ok: confirmed,
					requestId,
					via: confirmed ? "projection" : "timeout",
					message: null,
					model,
					effort: null,
					failure: null,
				});
			}, confirmWindowMs);
		},
		[apply, clearTimer, confirmWindowMs, emit],
	);
	const armEffortTimer = useCallback(
		(forOwner: object, token: number, requestId: string) => {
			clearTimer("effort");
			timers.current.effort = setTimeout(() => {
				timers.current.effort = null;
				if (ownerRef.current !== forOwner) return;
				const cur = stateRef.current;
				const value = cur.owner === forOwner ? cur.value : EMPTY_OPTIMISTIC;
				if (
					value.effort === null ||
					value.effortToken !== token ||
					value.effortPhase !== "settled"
				)
					return;
				const effort = value.effort;
				const projection = projectionRef.current;
				const confirmed =
					value.effortReversal !== null &&
					hasFreshLegacyProjection(
						projection,
						value.effortDispatch,
						"effort",
					) &&
					projection.effort === effort;
				apply(forOwner, (current) => dropEffort(current, token));
				emit(forOwner, {
					kind: "effort",
					ok: confirmed,
					requestId,
					via: confirmed ? "projection" : "timeout",
					message: null,
					model: null,
					effort,
					failure: null,
				});
			}, confirmWindowMs);
		},
		[apply, clearTimer, confirmWindowMs, emit],
	);

	/* Reconcile staged picks against each projection frame:
	 *  1. an identified `settings_results[kind]` for THIS `request_id` is the
	 *     runtime's verdict (deferred contract) — success clears silently, a
	 *     refusal reverts and reports the runtime's sentence;
	 *  2. otherwise the projection showing the requested value confirms it
	 *     (the only proof a TUI-hosted / older runtime gives — its sync ack is a
	 *     read-back, not an outcome);
	 *  3. a `settled` (legacy sync ack) pick that the projection moved past
	 *     without matching, or whose confirmation window ran out, is a failure:
	 *     revert and say so — never a false success. */
	useEffect(() => {
		if (projection === null) return;
		const value = stateRef.current;
		const optimisticValue =
			value.owner === owner ? value.value : EMPTY_OPTIMISTIC;
		if (optimisticValue.model === null && optimisticValue.effort === null)
			return;
		const modelKey = modelKeyOf(projection);
		const modelOutcome = matchingResult(
			projection,
			"model",
			optimisticValue.modelRequestId,
		);
		const effortOutcome = matchingResult(
			projection,
			"effort",
			optimisticValue.effortRequestId,
		);
		const modelMatches =
			optimisticValue.model !== null &&
			modelMatchesProjection(optimisticValue.model, projection);
		const effortMatches = projection.effort === optimisticValue.effort;
		const modelMoved = modelKey !== optimisticValue.modelBaseKey;
		const effortMoved = projection.effort !== optimisticValue.effortBaseValue;
		// A carried result for the same kind can describe an older write to A
		// while the latest tap is still waiting behind it in the POST chain.
		// The identified branches below handle our own result first.
		const modelProjectionMatch =
			modelMatches &&
			canConfirmByProjection(
				optimisticValue.modelReversal,
				modelMoved,
				optimisticValue.modelPhase,
				hasReversalEvidence(projection, optimisticValue.modelDispatch, "model"),
			);
		const effortProjectionMatch =
			effortMatches &&
			canConfirmByProjection(
				optimisticValue.effortReversal,
				effortMoved,
				optimisticValue.effortPhase,
				hasReversalEvidence(
					projection,
					optimisticValue.effortDispatch,
					"effort",
				),
			);
		/* A synchronously-acked pick is refuted only when the projection's VALUE
		 * moved somewhere else: a version bump that leaves the selector/effort
		 * where it was proves nothing (a heartbeat, another field's change), so
		 * the pending mark stays until the value moves or the confirmation window
		 * runs out. A reversal's departure may be a late frame from the prior
		 * write, so let the existing window evaluate the final legacy projection. */
		const modelSettledMoved =
			optimisticValue.modelReversal === null &&
			optimisticValue.modelPhase === "settled" &&
			modelMoved;
		const effortSettledMoved =
			optimisticValue.effortReversal === null &&
			optimisticValue.effortPhase === "settled" &&
			effortMoved;

		if (optimisticValue.model !== null) {
			const token = optimisticValue.modelToken;
			const requestId = optimisticValue.modelRequestId ?? "";
			const model = optimisticValue.model;
			if (modelOutcome !== null) {
				clearTimer("model");
				apply(owner, (cur) => dropModel(cur, token));
				emit(owner, {
					kind: "model",
					ok: modelOutcome.ok,
					requestId,
					via: "result",
					message: modelOutcome.message,
					model,
					effort: null,
					failure: null,
				});
			} else if (modelProjectionMatch) {
				clearTimer("model");
				apply(owner, (cur) => dropModel(cur, token));
				emit(owner, {
					kind: "model",
					ok: true,
					requestId,
					via: "projection",
					message: null,
					model,
					effort: null,
					failure: null,
				});
			} else if (modelSettledMoved) {
				clearTimer("model");
				apply(owner, (cur) => dropModel(cur, token));
				emit(owner, {
					kind: "model",
					ok: false,
					requestId,
					via: "projection",
					message: null,
					model,
					effort: null,
					failure: null,
				});
			} else if (
				optimisticValue.modelReversal === "await-departure" &&
				!modelMatches &&
				(projection.model_selector !== "" || projection.model_label !== "")
			) {
				apply(owner, (cur) =>
					cur.modelToken === token && cur.modelReversal === "await-departure"
						? { ...cur, modelReversal: "await-return" }
						: cur,
				);
			}
		}

		if (optimisticValue.effort !== null) {
			const token = optimisticValue.effortToken;
			const requestId = optimisticValue.effortRequestId ?? "";
			const effort = optimisticValue.effort;
			if (effortOutcome !== null) {
				clearTimer("effort");
				apply(owner, (cur) => dropEffort(cur, token));
				emit(owner, {
					kind: "effort",
					ok: effortOutcome.ok,
					requestId,
					via: "result",
					message: effortOutcome.message,
					model: null,
					effort,
					failure: null,
				});
			} else if (effortProjectionMatch) {
				clearTimer("effort");
				apply(owner, (cur) => dropEffort(cur, token));
				emit(owner, {
					kind: "effort",
					ok: true,
					requestId,
					via: "projection",
					message: null,
					model: null,
					effort,
					failure: null,
				});
			} else if (effortSettledMoved) {
				clearTimer("effort");
				apply(owner, (cur) => dropEffort(cur, token));
				emit(owner, {
					kind: "effort",
					ok: false,
					requestId,
					via: "projection",
					message: null,
					model: null,
					effort,
					failure: null,
				});
			} else if (
				optimisticValue.effortReversal === "await-departure" &&
				!effortMatches &&
				projection.effort !== ""
			) {
				apply(owner, (cur) =>
					cur.effortToken === token && cur.effortReversal === "await-departure"
						? { ...cur, effortReversal: "await-return" }
						: cur,
				);
			}
		}
	}, [
		owner,
		projection,
		projection?.model_selector,
		projection?.model_label,
		projection?.effort,
		projection?.settings_results,
		apply,
		clearTimer,
		emit,
	]);

	const sendModel = useCallback(
		async (model: ModelEntry): Promise<void> => {
			const dispatch = live.current.dispatch;
			const forOwner = owner;
			const token = ++tokenRef.current;
			const syncId = syncRandomUuid();
			const base = projectionRef.current;
			const baseKey = base ? modelKeyOf(base) : "";
			const boundary: DispatchBoundary = {};
			apply(forOwner, (cur) => ({
				...cur,
				model,
				modelBaseKey: baseKey,
				modelDispatch: boundary,
				modelToken: token,
				modelRequestId: syncId,
				modelPhase: "in-flight",
				// A different pending write may still land. Re-tapping a reversal
				// also keeps that fence until the projection actually leaves A.
				modelReversal:
					base !== null &&
					modelMatchesProjection(model, base) &&
					cur.model !== null &&
					(cur.modelReversal !== null ||
						cur.model.provider !== model.provider ||
						cur.model.model_id !== model.model_id)
						? "await-departure"
						: null,
			}));
			clearTimer("model");
			try {
				const requestId = await resolveRequestId(syncId);
				if (syncId === null) {
					apply(forOwner, (cur) =>
						cur.modelToken === token && cur.model !== null
							? { ...cur, modelRequestId: requestId }
							: cur,
					);
				}
				if (dispatch === null)
					throw new Error("model switch transport unavailable");
				const ack = await dispatch(
					{
						op: "set_model",
						provider: model.provider,
						model_id: model.model_id,
						defer_ok: true,
						request_id: requestId,
					},
					{ beforeDispatch: () => captureDispatch(boundary) },
				);
				/* The verdict belongs to the pick that is still staged: a projection
				 * frame may have settled this token while the POST was in flight
				 * (its outcome was emitted then), or a newer pick replaced it. */
				if (!ownsModelToken(forOwner, token)) return;
				const queued = resultDetail(ack) === QUEUED_SETTINGS_DETAIL;
				const outcome = matchingResult(
					projectionRef.current,
					"model",
					requestId,
				);
				if (outcome !== null) {
					clearTimer("model");
					apply(forOwner, (cur) => dropModel(cur, token));
					emit(forOwner, {
						kind: "model",
						ok: outcome.ok,
						requestId,
						via: "result",
						message: outcome.message,
						model,
						effort: null,
						failure: null,
					});
					return;
				}
				// An ACK is not fresh projection evidence: during a reversal the
				// pre-tap value can still be showing while both writes are queued.
				const current = projectionRef.current;
				if (
					current !== null &&
					modelMatchesProjection(model, current) &&
					canConfirmByProjection(
						stateRef.current.value.modelReversal,
						false,
						queued ? "queued" : "settled",
						hasReversalEvidence(current, boundary, "model"),
					)
				) {
					apply(forOwner, (cur) => dropModel(cur, token));
					emit(forOwner, {
						kind: "model",
						ok: true,
						requestId,
						via: "projection",
						message: null,
						model,
						effort: null,
						failure: null,
					});
					return;
				}
				apply(forOwner, (cur) =>
					cur.modelToken === token && cur.model !== null
						? {
								...cur,
								modelPhase: queued ? "queued" : "settled",
								modelRequestId: requestId,
							}
						: cur,
				);
				// A queued switch legitimately waits for the next provider call; a
				// synchronous ack has already applied (or refused) and only needs the
				// projection frame to show it — bound that wait.
				if (!queued) armModelTimer(forOwner, token, requestId);
			} catch (error) {
				/* A superseded pick's failure (or one whose switch already landed via
				 * the projection) owns nothing here: clearing the shared timer would
				 * disarm the pick that does, and a refusal would speak for a pick the
				 * reader has moved past. */
				if (!ownsModelToken(forOwner, token)) return;
				clearTimer("model");
				apply(forOwner, (cur) => dropModel(cur, token));
				emit(forOwner, {
					kind: "model",
					ok: false,
					requestId: syncId ?? "",
					via: "refusal",
					message: isRelayError(error)
						? error.displayableMessage.trim() || null
						: null,
					model,
					effort: null,
					failure: error,
				});
				throw error;
			}
		},
		[
			apply,
			armModelTimer,
			captureDispatch,
			clearTimer,
			emit,
			ownsModelToken,
			owner,
		],
	);

	const sendEffort = useCallback(
		async (effort: string): Promise<void> => {
			const dispatch = live.current.dispatch;
			const forOwner = owner;
			const token = ++tokenRef.current;
			const syncId = syncRandomUuid();
			const base = projectionRef.current;
			const baseEffort = base?.effort ?? "";
			const boundary: DispatchBoundary = {};
			apply(forOwner, (cur) => ({
				...cur,
				effort,
				effortBaseValue: baseEffort,
				effortDispatch: boundary,
				effortToken: token,
				effortRequestId: syncId,
				effortPhase: "in-flight",
				effortReversal:
					baseEffort === effort &&
					cur.effort !== null &&
					(cur.effortReversal !== null || cur.effort !== effort)
						? "await-departure"
						: null,
			}));
			clearTimer("effort");
			try {
				const requestId = await resolveRequestId(syncId);
				if (syncId === null) {
					apply(forOwner, (cur) =>
						cur.effortToken === token && cur.effort !== null
							? { ...cur, effortRequestId: requestId }
							: cur,
					);
				}
				if (dispatch === null)
					throw new Error("effort switch transport unavailable");
				const ack = await dispatch(
					{ op: "set_effort", effort, defer_ok: true, request_id: requestId },
					{ beforeDispatch: () => captureDispatch(boundary) },
				);
				if (!ownsEffortToken(forOwner, token)) return;
				const queued = resultDetail(ack) === QUEUED_SETTINGS_DETAIL;
				const outcome = matchingResult(
					projectionRef.current,
					"effort",
					requestId,
				);
				if (outcome !== null) {
					clearTimer("effort");
					apply(forOwner, (cur) => dropEffort(cur, token));
					emit(forOwner, {
						kind: "effort",
						ok: outcome.ok,
						requestId,
						via: "result",
						message: outcome.message,
						model: null,
						effort,
						failure: null,
					});
					return;
				}
				apply(forOwner, (cur) =>
					cur.effortToken === token && cur.effort !== null
						? {
								...cur,
								effortPhase: queued ? "queued" : "settled",
								effortRequestId: requestId,
							}
						: cur,
				);
				if (!queued) armEffortTimer(forOwner, token, requestId);
			} catch (error) {
				if (!ownsEffortToken(forOwner, token)) return;
				clearTimer("effort");
				apply(forOwner, (cur) => dropEffort(cur, token));
				emit(forOwner, {
					kind: "effort",
					ok: false,
					requestId: syncId ?? "",
					via: "refusal",
					message: isRelayError(error)
						? error.displayableMessage.trim() || null
						: null,
					model: null,
					effort,
					failure: error,
				});
				throw error;
			}
		},
		[
			apply,
			armEffortTimer,
			captureDispatch,
			clearTimer,
			emit,
			ownsEffortToken,
			owner,
		],
	);

	return {
		optimisticModel: optimistic.model,
		optimisticEffort: optimistic.effort,
		modelPhase: optimistic.modelPhase,
		effortPhase: optimistic.effortPhase,
		switchModel: sendModel,
		switchEffort: sendEffort,
	};
}
