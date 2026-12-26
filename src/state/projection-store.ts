/**
 * Per-session projections, with the one rule that makes a reconnect safe.
 *
 * From `docs/architecture.md` §State management: a frame is accepted only if it is
 * **the first of a connection, or newer than what this store holds**. Everything
 * else about this file follows from two contract facts:
 *
 * - The relay pushes FULL snapshots (`event: projection`), never deltas, so there
 *   is no merge logic here — a frame replaces the entry's projection whole.
 * - The daemon's epoch counter can restart across a reconnection, which is a
 *   different thing from a stale frame. So the first frame after a connection opens
 *   is authoritative even if its `version` looks older, and `version` must never be
 *   compared across connections or persisted (`contract.md` §6.5).
 *
 * A dropped frame is dropped from the RENDER only: the fence's own reading of the
 * version still moves forward on anything newer, so one out-of-order frame cannot
 * wedge the store into rejecting everything after it.
 *
 * `stale beats blank` is the other half: a stream ending keeps the last projection
 * on screen and flips `connected`, so a flapping tunnel never empties a transcript
 * the user is reading.
 */

import { createStore } from "zustand/vanilla";

import type {
	ProjectionDeltaPayload,
	SessionProjection,
	TranscriptEntry,
} from "../contracts";
import { ProjectionFence } from "../relay";

/** A store entry alone is not proof of identity: the process cache can outlive
 *  a screen, route switch, or sign-out. Storing the owner atomically on the entry
 *  lets same-owner remounts paint cached rows on frame 0 while preserving strict
 *  cross-account and cross-computer isolation. */
export interface ProjectionOwner {
	revision: number;
	tunnelId: string | null;
	sessionId: string;
}

export const sameProjectionOwner = (
	left: ProjectionOwner | null | undefined,
	right: ProjectionOwner,
): boolean =>
	left != null &&
	left.revision === right.revision &&
	left.tunnelId === right.tunnelId &&
	left.sessionId === right.sessionId;

export interface ProjectionEntry {
	/** `null` until the seed frame of the first connection arrives. */
	projection: SessionProjection | null;
	/** The route revision, computer tunnel, and session that produced `projection`.
	 *  Written atomically by `applyFrame` and `hydrate` so remounting the same
	 *  owner reuses RAM state immediately and a different owner never reads it. */
	owner?: ProjectionOwner | null;
	/** Wall-clock ms when `projection` was last confirmed live (or `savedAt` for a
	 *  warm-cache hydration). Read by the isolated age label rather than ticked at
	 *  1 Hz inside screen-wide React state. */
	lastFrameAt?: number | null;
	/** False while the stream is closed or reconnecting. Never a reason to clear. */
	connected: boolean;
	/** True between a connection opening and its seed frame: the state the contract
	 *  calls `awaitingSnapshot`. */
	awaitingSnapshot: boolean;
	/** Identity of a reveal baseline. It changes on the first accepted frame of
	 *  each HTTP body, independently of the wire version and projection fence. */
	streamEpoch?: number;
	/** The version held for the CURRENT connection, or `null`. Diagnostics only; it
	 *  is never compared across connections. */
	version: number | null;
	/** How many frames were dropped as older. Surfaced so a bug is visible rather
	 *  than silent. */
	droppedFrames: number;
	/** True while the projection on hand came from the warm cache
	 *  (`warm-cache.ts`) rather than from any connection of this process. It is
	 *  cleared by the first accepted live frame, and only by that: a reader uses
	 *  it to keep the composer and the "live" readings gated exactly as they are
	 *  before a session's first frame. Optional so existing entry literals stay
	 *  valid; absent means `false`. */
	hydrated?: boolean;
}

export interface ProjectionSnapshot {
	entries: Record<string, ProjectionEntry>;
}

export interface ProjectionActions {
	/** A connection opened. The next frame is authoritative. */
	beginStream: (sessionId: string, owner?: ProjectionOwner | null) => void;
	/** Applies one frame, subject to the fence. Returns what the fence decided, so a
	 *  caller can count or log drops without a second copy of the rule. */
	applyFrame: (
		sessionId: string,
		projection: SessionProjection,
		startsAttempt?: boolean,
		owner?: ProjectionOwner | null,
	) => "accepted-snapshot" | "accepted-newer" | "dropped-older";
	/** Applies an incremental `event: projection_delta` guarded by strict
	 *  `session_id` + `base_version` + owner fences, preserving exact object
	 *  references for untouched transcript rows. Returns `{ applied: false }`
	 *  on any mismatch so the caller immediately reconnects with `omitHave: true`. */
	applyDelta: (
		sessionId: string,
		delta: ProjectionDeltaPayload,
		owner?: ProjectionOwner | null,
	) => { applied: boolean; projection: SessionProjection | null };
	/** Confirms the currently held projection matched `?have=<digest>` (`event: unchanged`).
	 *  Patches excluded clock fields, clears `hydrated`, advances the fence, and
	 *  returns `false` when no matching owner-tagged projection is held (caller
	 *  must reopen without `have` to request a full seed). */
	confirmUnchanged: (
		sessionId: string,
		update: {
			digest: string;
			version?: number;
			activity_started_s?: number | null;
		},
		startsAttempt?: boolean,
		owner?: ProjectionOwner | null,
	) => boolean;
	/** Paints a cached frame (the warm cache) for a session this process holds
	 *  nothing for (or holds only a different owner's stale frame). A no-op when
	 *  the entry already has a projection for this owner: a live or leftover frame
	 *  of this process is always fresher than a saved one. The fence is not
	 *  consulted or touched — `beginStream` already makes the next connection's
	 *  first frame authoritative whatever its version, so a hydrated entry can
	 *  never block a live frame. Returns whether it painted. */
	hydrate: (
		sessionId: string,
		projection: SessionProjection,
		owner?: ProjectionOwner | null,
		savedAt?: number | null,
	) => boolean;
	/** The stream closed. Keeps the projection and marks it not connected. */
	endStream: (sessionId: string) => void;
	/** Forgets one session, e.g. when the relay reports a new epoch. */
	drop: (sessionId: string) => void;
	/** Forgets everything: a route end, where the projections belong to another
	 *  computer. */
	reset: () => void;
}

export type ProjectionStore = ProjectionSnapshot & ProjectionActions;

const EMPTY_ENTRY: ProjectionEntry = {
	projection: null,
	connected: false,
	awaitingSnapshot: true,
	version: null,
	droppedFrames: 0,
};

/** The fences, held OUTSIDE the store state.
 *
 * They are mutable objects with identity, and a store update that copied them
 * would hand a subscriber a fence whose position it cannot trust. Keeping them out
 * of the snapshot also keeps the snapshot serialisable, which matters for a
 * persisted cache. */
const fences = new Map<string, ProjectionFence>();

export function createProjectionStore() {
	let nextStreamEpoch = 0;
	return createStore<ProjectionStore>()((set, get) => ({
		entries: {},

		beginStream(sessionId, owner) {
			/* A new connection: the fence restarts, which is the ONLY place
			 * `awaitingSnapshot` is set true again. */
			const fence = fences.get(sessionId) ?? new ProjectionFence();
			fence.reset();
			fences.set(sessionId, fence);
			const existing = get().entries[sessionId];
			// Never carry a foreign account/computer's projection across a new owner's stream.
			const foreignOwner =
				owner != null &&
				existing?.owner != null &&
				!sameProjectionOwner(existing.owner, owner);
			const current = foreignOwner ? EMPTY_ENTRY : (existing ?? EMPTY_ENTRY);
			set((state) => ({
				entries: {
					...state.entries,
					/* A hydrated (warm-cache) entry stays NOT connected until its first
					 * live frame: an opened socket is not a reading, and painting the
					 * cached frame as live would be the lie the flag exists to stop. */
					[sessionId]: {
						...current,
						connected: current.hydrated !== true,
						awaitingSnapshot: true,
					},
				},
			}));
		},

		applyFrame(sessionId, projection, startsAttempt = false, owner) {
			const fence = fences.get(sessionId) ?? new ProjectionFence();
			fences.set(sessionId, fence);
			const decision = fence.accept(projection.version);
			const current = get().entries[sessionId] ?? EMPTY_ENTRY;

			if (decision === "dropped-older") {
				set((state) => ({
					entries: {
						...state.entries,
						[sessionId]: {
							...current,
							connected: true,
							awaitingSnapshot: false,
							droppedFrames: current.droppedFrames + 1,
						},
					},
				}));
				return decision;
			}

			set((state) => ({
				entries: {
					...state.entries,
					[sessionId]: {
						projection,
						owner: owner !== undefined ? owner : current.owner,
						lastFrameAt: Date.now(),
						connected: true,
						awaitingSnapshot: false,
						streamEpoch:
							decision === "accepted-snapshot" || startsAttempt
								? ++nextStreamEpoch
								: current.streamEpoch,
						version: projection.version,
						droppedFrames: current.droppedFrames,
					},
				},
			}));
			return decision;
		},

		applyDelta(sessionId, delta, owner) {
			const current = get().entries[sessionId];
			if (!current?.projection || current.hydrated === true) {
				return { applied: false, projection: null };
			}
			if (owner != null && !sameProjectionOwner(current.owner ?? null, owner)) {
				return { applied: false, projection: null };
			}
			if (
				current.projection.session_id !== delta.session_id ||
				current.projection.version !== delta.base_version
			) {
				return { applied: false, projection: null };
			}
			const nextObj: Record<string, unknown> = { ...current.projection };
			const protectedKeys = new Set([
				"transcript",
				"digest",
				"session_id",
				"version",
				"__proto__",
				"constructor",
				"prototype",
			]);
			if (delta.remove_meta) {
				for (const key of delta.remove_meta) {
					if (!protectedKeys.has(key)) delete nextObj[key];
				}
			}
			if (delta.meta) {
				for (const [key, value] of Object.entries(delta.meta)) {
					if (!protectedKeys.has(key)) nextObj[key] = value;
				}
			}
			if ("location_prompt" in delta) {
				nextObj.location_prompt = delta.location_prompt ?? null;
			}

			let nextTranscript: TranscriptEntry[] = current.projection.transcript;
			const ops = delta.transcript_ops;
			if (ops && ops.length > 0) {
				// Shallow array clone preserves exact object references for every
				// untouched `TranscriptEntry` so `memo(TranscriptRow)` bails in O(changed).
				const rows = current.projection.transcript.slice();
				for (const op of ops) {
					if (op.op === "trim_head") {
						if (op.keep_pinned_first) {
							if (rows.length < 1 + op.count) {
								return { applied: false, projection: null };
							}
							rows.splice(1, op.count);
						} else {
							if (rows.length < op.count) {
								return { applied: false, projection: null };
							}
							rows.splice(0, op.count);
						}
					} else if (op.op === "append_text") {
						let found = -1;
						for (let idx = rows.length - 1; idx >= 0; idx -= 1) {
							if (rows[idx]?.id === op.id) {
								found = idx;
								break;
							}
						}
						if (found === -1) {
							return { applied: false, projection: null };
						}
						const target = rows[found];
						if (!target) {
							return { applied: false, projection: null };
						}
						rows[found] = {
							...target,
							text: target.text + op.delta,
							...(op.final !== undefined ? { final: op.final } : {}),
							...(op.text_complete !== undefined
								? { text_complete: op.text_complete }
								: {}),
							...(op.elapsed_s !== undefined
								? { elapsed_s: op.elapsed_s }
								: {}),
						};
					} else if (op.op === "upsert") {
						let found = -1;
						for (let idx = rows.length - 1; idx >= 0; idx -= 1) {
							if (rows[idx]?.id === op.row.id) {
								found = idx;
								break;
							}
						}
						if (found !== -1) {
							rows[found] = op.row;
						} else {
							rows.push(op.row);
						}
					}
				}
				nextTranscript = rows;
			}

			// Advance the fence ONLY after every transcript op validated cleanly,
			// so a malformed or desynced delta never moves the fence forward.
			const fence = fences.get(sessionId) ?? new ProjectionFence();
			fences.set(sessionId, fence);
			const decision = fence.accept(delta.version);
			if (decision === "dropped-older") {
				set((state) => ({
					entries: {
						...state.entries,
						[sessionId]: {
							...current,
							connected: true,
							awaitingSnapshot: false,
							droppedFrames: current.droppedFrames + 1,
						},
					},
				}));
				return { applied: false, projection: null };
			}

			nextObj.transcript = nextTranscript;
			nextObj.version = delta.version;
			if (delta.digest !== undefined) {
				nextObj.digest = delta.digest;
			}
			const nextProjection = nextObj as unknown as SessionProjection;
			set((state) => ({
				entries: {
					...state.entries,
					[sessionId]: {
						projection: nextProjection,
						owner: owner !== undefined ? owner : current.owner,
						lastFrameAt: Date.now(),
						connected: true,
						awaitingSnapshot: false,
						streamEpoch:
							decision === "accepted-snapshot"
								? ++nextStreamEpoch
								: current.streamEpoch,
						version: delta.version,
						droppedFrames: current.droppedFrames,
						hydrated: false,
					},
				},
			}));
			return { applied: true, projection: nextProjection };
		},

		confirmUnchanged(sessionId, update, startsAttempt = false, owner) {
			const current = get().entries[sessionId];
			if (!current?.projection) return false;
			if (owner != null && !sameProjectionOwner(current.owner ?? null, owner)) {
				return false;
			}
			const heldDigest = current.projection.digest;
			// Require a non-empty exact match: never stamp an unverified digest onto
			// a digest-less projection. Warm-cached (`hydrated: true`) entries with a
			// verified matching owner & digest promote cleanly to live here.
			if (
				typeof heldDigest !== "string" ||
				heldDigest.length === 0 ||
				heldDigest !== update.digest
			) {
				return false;
			}
			const nextVersion =
				typeof update.version === "number"
					? update.version
					: current.projection.version;
			const fence = fences.get(sessionId) ?? new ProjectionFence();
			fences.set(sessionId, fence);
			const decision = fence.accept(nextVersion);
			if (decision === "dropped-older") {
				set((state) => ({
					entries: {
						...state.entries,
						[sessionId]: {
							...current,
							connected: true,
							awaitingSnapshot: false,
							droppedFrames: current.droppedFrames + 1,
						},
					},
				}));
				return false;
			}
			const nextActivityStarted =
				update.activity_started_s !== undefined
					? update.activity_started_s
					: current.projection.activity_started_s;
			const needsPatch =
				current.projection.version !== nextVersion ||
				current.projection.activity_started_s !== nextActivityStarted;
			const nextProjection = needsPatch
				? {
						...current.projection,
						version: nextVersion,
						activity_started_s: nextActivityStarted,
					}
				: current.projection;
			set((state) => ({
				entries: {
					...state.entries,
					[sessionId]: {
						projection: nextProjection,
						owner: owner !== undefined ? owner : current.owner,
						lastFrameAt: Date.now(),
						connected: true,
						awaitingSnapshot: false,
						hydrated: false,
						streamEpoch:
							decision === "accepted-snapshot" || startsAttempt
								? ++nextStreamEpoch
								: current.streamEpoch,
						version: nextVersion,
						droppedFrames: current.droppedFrames,
					},
				},
			}));
			return true;
		},

		hydrate(sessionId, projection, owner, savedAt) {
			const current = get().entries[sessionId];
			const sameOrUntaggedOwner =
				owner == null ||
				current?.owner == null ||
				sameProjectionOwner(current.owner, owner);
			if (current?.projection && sameOrUntaggedOwner) return false;
			set((state) => ({
				entries: {
					...state.entries,
					[sessionId]: {
						projection,
						owner: owner !== undefined ? owner : undefined,
						lastFrameAt: savedAt !== undefined ? savedAt : null,
						/* Not live, and waiting for a seed — the same flags a session
						 * shows before its first frame, so every existing gate holds. */
						connected: false,
						awaitingSnapshot: true,
						version: null,
						droppedFrames: sameOrUntaggedOwner
							? (current?.droppedFrames ?? 0)
							: 0,
						hydrated: true,
					},
				},
			}));
			return true;
		},

		endStream(sessionId) {
			const current = get().entries[sessionId];
			if (!current) return;
			/* `stale beats blank`: the projection stays, only the flag moves. */
			set((state) => ({
				entries: {
					...state.entries,
					[sessionId]: { ...current, connected: false },
				},
			}));
		},

		drop(sessionId) {
			fences.delete(sessionId);
			set((state) => {
				const entries = { ...state.entries };
				delete entries[sessionId];
				return { entries };
			});
		},

		reset() {
			fences.clear();
			set({ entries: {} });
		},
	}));
}

export type ProjectionStoreApi = ReturnType<typeof createProjectionStore>;

/** Reads one session's entry, defaulting to the never-connected shape so a screen
 *  never has to null-check its way through a render. */
export function readEntry(
	snapshot: ProjectionSnapshot,
	sessionId: string,
): ProjectionEntry {
	return snapshot.entries[sessionId] ?? EMPTY_ENTRY;
}

/**
 * Whether a session's view should be labelled as not live.
 *
 * The signals, in the order they are trusted:
 *
 * - the stream is not connected;
 * - the projection's own `degraded` receipt, which local-operator PR #1784 made
 *   real on the wire (`entry.projection.degraded = bool(entry.degraded)`) — before
 *   that it was never true on any published frame, which is why the contract's
 *   §6.5 warning said not to read it;
 * - the listing row's `subagents_running` flipping to `null` against a row that
 *   previously reported `0` — the relay's own "I cannot vouch for this" signal;
 * - the row's `leaving` / `updating` phrases, which are the runtime's own words.
 *
 * `ended` is deliberately NOT folded in here: it is terminal, it has its own
 * predicate and its own affordance (resume), and painting an ended session as
 * "reconnecting" would be a different lie.
 */
export function isSessionViewStale(input: {
	entry: ProjectionEntry;
	listingRow?:
		| { subagents_running: number | null; leaving: string; updating: string }
		| undefined;
}): boolean {
	if (!input.entry.connected) return true;
	if (input.entry.projection?.degraded === true) return true;
	if (input.listingRow?.subagents_running === null) return true;
	if ((input.listingRow?.leaving ?? "").length > 0) return true;
	if ((input.listingRow?.updating ?? "").length > 0) return true;
	return false;
}

/**
 * Whether the session has ended, so the view offers resume rather than a composer
 * or a reconnect.
 *
 * The receipt is the daemon's own observation of a death (PR #1784): a plain
 * durable row reports `false`, and an older relay omits the field entirely — both
 * read as "still a real session", never as ended. The projection's frame is the
 * fresher source because it is pushed, while the listing row is repainted on
 * change; either being true is enough, because both are the same fact.
 */
export function isSessionEnded(input: {
	entry: ProjectionEntry;
	listingRow?: { ended?: boolean } | undefined;
}): boolean {
	return (
		input.entry.projection?.ended === true || input.listingRow?.ended === true
	);
}
