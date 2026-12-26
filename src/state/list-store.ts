/**
 * The sessions list, as the list stream paints it.
 *
 * One rule, from `docs/architecture.md` §State management: **replaced wholesale on
 * each push.** Every frame is a full repaint of the list (the same payload as
 * `GET /api/sessions`), so there is no merge, no diff and no per-row reconcile —
 * and no opportunity to drift out of order, because the relay sorts rows on the
 * shared catalogue key so the phone, the TUI and the desktop agree
 * (`daemon.py:351-464`). The client must NOT re-sort.
 *
 * Two things this file deliberately keeps:
 *
 * - `stale`, which is "we are showing the last good frame" — the cold-start rule
 *   from `architecture.md` §Lifecycle: the last known list renders from cache
 *   immediately, marked stale, and the first push corrects it. A blank list while
 *   a stream reconnects is the failure this flag exists to prevent.
 * - `degraded` as the relay sends it (`"sessions"` / `"attention"`), because a
 *   listing the relay could not walk is not "you have no conversations".
 */

import { createStore } from "zustand/vanilla";

import {
	type Capabilities,
	capabilitiesSchema,
	type NotificationsBlock,
	notificationsBlockSchema,
	type SessionListFrame,
	type SessionSummary,
	type SessionsDeltaPayload,
	type UnreadBlock,
	unreadBlockSchema,
} from "../contracts";
import { sameValue } from "../features/session/row-identity";
import {
	type DrawerRead,
	type DrawerReads,
	type DrawerVisit,
	matchingRead,
	pendingVisit,
} from "./drawer-reads";

export interface ListSnapshot {
	/** Reset is an identity boundary, even when the same computer reconnects. */
	connectionGeneration: number;
	/** In memory for this connection only; never part of the cached wire frame. */
	drawerVisit: DrawerVisit | null;
	drawerReads: DrawerReads;
	sessions: SessionSummary[];
	/** O(1) lookup index over `sessions`, kept in lockstep by `reconcileSessions`
	 *  and `reset`. Unchanged rows preserve their `SessionSummary` object identity
	 *  via `reuseSessions`, so per-id subscribers (`s => s.sessionsById.get(id)`)
	 *  do not re-render when unrelated sessions change or reorder. */
	sessionsById: ReadonlyMap<string, SessionSummary>;
	/** The relay's own markers for the durable half of the listing. Empty means
	 *  healthy; present means say so, because a partial list is not an empty one. */
	degraded: string[];
	capabilities: Capabilities;
	/** The machine's own unread aggregate, off the frame the list already
	 *  repaints from (ADR 0006 §1.1). `null` until a frame carries it: an older
	 *  relay omits the block and that absence means **unknown, never 0** — the
	 *  badge reads `count` when it is a number and shows no number otherwise. */
	unread: UnreadBlock | null;
	/** The inbox's counts off the same frame (`notifications`, contract §5.4).
	 *  `null` until a frame carries it — an older relay omits the block, and that
	 *  absence is UNKNOWN, never 0: the entry points draw no number. */
	notifications: NotificationsBlock | null;
	/** How many frames have been applied. Surfaced for diagnostics and for a test to
	 *  assert a repaint happened. */
	frameCount: number;
	/** Epoch ms of the last applied frame, or `null` before the first. */
	lastFrameAt: number | null;
	/** Epoch ms of the last frame the COMPUTER sent in this generation, or
	 *  `null` before the first. A warm-cache paint (`origin: "cache"`, PR #246)
	 *  sets `lastFrameAt` and `capabilities` from disk but NOT this: those
	 *  capabilities are the last session's, not this daemon's answer. Session
	 *  push registration waits on this (PR #264 R1 M1) — a register built from a
	 *  stale cache that lacks `push_preferences` would reset the reader's mute on
	 *  a daemon that has since gained it. */
	liveFrameAt: number | null;
	/** Content digest of the last applied list frame (live or warm-cached), used
	 *  for `?have=<digest>` seed elision and `sessions_delta` base fences. */
	lastDigest: string | null;
	/** True while what is shown is the last good frame rather than a live one. */
	stale: boolean;
}

export interface ListActions {
	beginDrawerVisit: (
		row: SessionSummary,
		routeKey: string | undefined,
		generation: number,
	) => void;
	endDrawerVisit: (
		sessionId: string,
		routeKey: string,
		generation: number,
	) => void;
	recordDrawerRead: (
		sessionId: string,
		read: DrawerRead,
		generation: number,
		routeKey: string,
	) => void;
	/** Applies one full frame. Wholesale replacement, by design. */
	applyFrame: (
		frame: Pick<SessionListFrame, "sessions" | "degraded"> &
			Partial<
				Pick<
					SessionListFrame,
					"capabilities" | "unread" | "notifications" | "digest"
				>
			>,
		at?: number,
		connectionGeneration?: number,
		/** `"cache"` for the warm-cache paint: everything applies except
		 *  `liveFrameAt`. Defaults to `"live"`. */
		origin?: "live" | "cache",
	) => void;
	/** Confirms the currently held list matched `?have=<digest>` (`event: unchanged`).
	 *  Marks the list live without reallocating `sessions`. Returns `false` if the
	 *  held digest does not match (caller must reconnect with `omitHave: true`). */
	confirmUnchanged: (
		digest: string,
		at?: number,
		connectionGeneration?: number,
	) => boolean;
	/** Applies an incremental `event: sessions_delta` guarded by `base_digest`.
	 *  Returns `false` on digest/generation mismatch or invalid field update
	 *  (caller must reconnect with `omitHave: true`). */
	applyDelta: (
		delta: SessionsDeltaPayload,
		at?: number,
		connectionGeneration?: number,
	) => boolean;
	/** Applies the inbox counts a fresher `GET /api/notifications` answer carried,
	 *  so the badge and the inbox's own count line agree at the same moment. */
	applyInboxCounts: (
		block: NotificationsBlock,
		connectionGeneration: number,
	) => void;
	/** Marks the rendered list as no longer live. Never clears it. */
	markStale: () => void;
	/** Discards everything. Used when a route ends: the rows belong to a different
	 *  computer. */
	reset: () => void;
}

export type ListStore = ListSnapshot & ListActions;

const EMPTY_SESSIONS_BY_ID: ReadonlyMap<string, SessionSummary> = new Map();

const INITIAL: ListSnapshot = {
	connectionGeneration: 0,
	drawerVisit: null,
	drawerReads: new Map(),
	sessions: [],
	sessionsById: EMPTY_SESSIONS_BY_ID,
	degraded: [],
	capabilities: {},
	unread: null,
	notifications: null,
	frameCount: 0,
	lastFrameAt: null,
	liveFrameAt: null,
	lastDigest: null,
	stale: true,
};

/**
 * The frame's sessions, with every row that is structurally equal to the one
 * already held replaced by the held OBJECT — and the held ARRAY when nothing
 * changed at all.
 *
 * WHY (perf audit P11). "Replaced wholesale on each push" is still the rule for
 * CONTENT and ORDER: the result always has the frame's rows in the frame's
 * order, and a row is only ever swapped for one `sameValue` proved equal, so
 * this cannot resurrect a stale field. What it changes is identity: without it
 * every list frame handed the sidebar a fresh object per conversation, so every
 * mounted row re-rendered on every frame whether or not anything about it
 * moved. With it, `memo(SessionRow)` bails on unchanged rows, and a frame that
 * changed nothing does not even wake the list's selector.
 *
 * Keyed by `session_id` through a Map rather than by index, because the common
 * change is a row MOVING (a conversation becoming the most recent) and an index
 * pairing would then miss every row between its old and new place. A duplicate
 * id is safe: the later row wins the Map slot and the equality check decides,
 * so the worst case is a missed reuse, never a wrong one. The transcript's
 * `reuseRows` is not used directly only because it is typed for rows keyed
 * `id`.
 */
export const reuseSessions = (
	previous: SessionSummary[],
	next: SessionSummary[],
): SessionSummary[] => {
	if (previous.length === 0 || previous === next) return next;
	const held = new Map<string, SessionSummary>();
	for (const row of previous) held.set(row.session_id, row);
	let inPlace = 0;
	const out = next.map((row, at) => {
		const old = held.get(row.session_id);
		if (old === undefined || !sameValue(old, row)) return row;
		if (previous[at] === old) inPlace += 1;
		return old;
	});
	return inPlace === next.length && previous.length === next.length
		? previous
		: out;
};

function indexSessions(
	sessions: readonly SessionSummary[],
): ReadonlyMap<string, SessionSummary> {
	if (sessions.length === 0) return EMPTY_SESSIONS_BY_ID;
	const byId = new Map<string, SessionSummary>();
	for (const row of sessions) byId.set(row.session_id, row);
	return byId;
}

/** Bound receipts to one per listed conversation, and revoke an unconsumed
 * tap on replacement. A stale event cannot retarget it to a different row. */
function reconcileSessions(state: ListSnapshot, incoming: SessionSummary[]) {
	const rows = reuseSessions(state.sessions, incoming);
	if (rows === state.sessions) return { sessions: rows };
	const sessionsById = indexSessions(rows);
	// If the startup and runtime rows overlap in one frame, the drawer must
	// use the same authority as its lookup index, not show two tap targets.
	// The common, already-unique frame keeps its array without a second pass.
	const sessions =
		rows.length === sessionsById.size ? rows : [...sessionsById.values()];
	const { drawerVisit, drawerReads } = state;
	if (!drawerVisit && !drawerReads.size) return { sessions, sessionsById };
	const reads = new Map<string, DrawerRead>();
	let visit: DrawerVisit | null = null;
	for (const row of sessions) {
		const read = drawerReads.get(row.session_id);
		const match = read && matchingRead(row, read);
		if (match) reads.set(row.session_id, match);
		if (drawerVisit?.sessionId === row.session_id) {
			const held = matchingRead(row, drawerVisit);
			if (held)
				visit =
					sameValue(held.reply, drawerVisit.reply) &&
					held.notice === drawerVisit.notice &&
					held.urgentNotice === drawerVisit.urgentNotice
						? drawerVisit
						: { ...drawerVisit, ...held };
		}
	}
	return { sessions, sessionsById, drawerVisit: visit, drawerReads: reads };
}

export function createListStore(deps: { now?: () => number } = {}) {
	const now = deps.now ?? (() => Date.now());
	// Keep freshness even while a degraded frame hides the badge. Otherwise an
	// old healthy answer could revive a stale number after a newer unknown one.
	let inboxWatermark: number | undefined;
	const admitCounts = (
		held: NotificationsBlock | null,
		block: NotificationsBlock,
	): NotificationsBlock | null => {
		const known = notificationsOrNull(block);
		if (known === null) return null;
		if (
			inboxWatermark !== undefined &&
			(known.high_water === undefined || known.high_water < inboxWatermark)
		)
			return held;
		inboxWatermark = known.high_water;
		return known;
	};
	const withoutLiveOptIns = (capabilities: Capabilities): Capabilities => {
		if (
			capabilities.session_start?.prewarm === undefined &&
			capabilities.image_uploads === undefined &&
			capabilities.remote_sessions === undefined &&
			capabilities.steer_journal_order === undefined &&
			capabilities.projection_delta === undefined &&
			capabilities.lazy_tool_details === undefined &&
			capabilities.list_delta === undefined
		)
			return capabilities;
		const {
			image_uploads: _uploads,
			remote_sessions: _remote,
			steer_journal_order: _steer,
			projection_delta: _projectionDelta,
			lazy_tool_details: _lazyToolDetails,
			list_delta: _listDelta,
			...rest
		} = capabilities;
		// A cached standby opt-in cannot license traffic to a flagless relay.
		// Preserve the existing selection and receipt policy independently.
		if (rest.session_start?.prewarm !== undefined) {
			const { prewarm: _prewarm, ...start } = rest.session_start;
			rest.session_start = start;
		}
		return rest;
	};
	return createStore<ListStore>()((set, get) => ({
		...INITIAL,

		beginDrawerVisit(row, routeKey, generation) {
			const state = get();
			if (generation !== state.connectionGeneration) return;
			const sessionId = row.session_id;
			const target =
				routeKey &&
				!state.stale &&
				state.liveFrameAt !== null &&
				row.locality !== "remote" &&
				matchingRead(state.sessionsById.get(sessionId), {
					reply: row.unseen ? (row.human_unread ?? undefined) : undefined,
					notice: row.agent_unread_at_ms,
					urgentNotice: row.agent_urgent_at_ms,
				});
			const drawerVisit =
				routeKey && target
					? pendingVisit(
							{ sessionId, routeKey, ...target },
							state.drawerReads.get(sessionId),
						)
					: null;
			if (!sameValue(drawerVisit, state.drawerVisit)) set({ drawerVisit });
		},
		endDrawerVisit(sessionId, routeKey, generation) {
			const state = get();
			if (
				generation === state.connectionGeneration &&
				state.drawerVisit?.sessionId === sessionId &&
				state.drawerVisit.routeKey === routeKey
			)
				set({ drawerVisit: null });
		},
		recordDrawerRead(sessionId, read, generation, routeKey) {
			const state = get();
			if (generation !== state.connectionGeneration) return;
			const row = state.sessionsById.get(sessionId);
			const match = matchingRead(row, read);
			if (!match) return;
			const held = state.drawerReads.get(sessionId);
			const next = {
				reply: match.reply ?? held?.reply,
				notice: match.notice ?? held?.notice,
				urgentNotice: match.urgentNotice ?? held?.urgentNotice,
			};
			const visit = state.drawerVisit;
			const drawerVisit =
				visit?.routeKey === routeKey && visit.sessionId === sessionId
					? pendingVisit(visit, next)
					: visit;
			if (!sameValue(held, next) || drawerVisit !== visit)
				set({
					drawerVisit,
					drawerReads: new Map(state.drawerReads).set(sessionId, next),
				});
		},

		applyFrame(
			frame,
			at,
			connectionGeneration = get().connectionGeneration,
			origin = "live",
		) {
			if (connectionGeneration !== get().connectionGeneration) return;
			set({
				/* Nothing is merged: the frame IS the list. Unchanged rows keep
				 * their previous OBJECT so the sidebar re-renders only what moved
				 * (`reuseSessions`). */
				...reconcileSessions(get(), frame.sessions),
				degraded: frame.degraded,
				/* A frame that carries no capabilities must not erase the ones a previous
				 * frame established: `capabilities.stt` decides whether a mic exists, and
				 * blinking it off would remove and restore a control. */
				/* Live protocol opt-ins cannot inherit cache provenance: a flagless
				 * relay has advertised neither remote forwarding nor journal-ordered
				 * steers. `liveFrameAt` proves receipt, NOT the origin of retained
				 * capabilities. Clear just these opt-ins, preserving mic availability. */
				capabilities:
					frame.capabilities ??
					(origin === "live"
						? withoutLiveOptIns(get().capabilities)
						: get().capabilities),
				/* The same rule, one level of subtlety more: a relay that carries the
				 * block carries it on EVERY frame, so an absent block means an older
				 * relay — erasing a block a previous frame established would forget a
				 * count the machine did give us. A frame that carries the block always
				 * WINS, including when it says `degraded` (count absent, badge darkens
				 * again). */
				unread: frame.unread ?? get().unread,
				/* Same retention rule as `unread`, for the same reason: a relay that
				 * publishes the inbox block publishes it on every frame, so absence
				 * means an older relay rather than "the counts vanished". */
				/* A PRESENT BLOCK WITH NO COUNTS IS UNKNOWN, NOT A ZERO — the core
				 * answers `{}` when its inbox store cannot be read ("unknown, never
				 * zero", `daemon.py` `_notifications_block`). Mapping it to `null`
				 * keeps the badge dark while the block is unreadable, and — because
				 * the schema now accepts the empty block — the sessions frame this
				 * list depends on is no longer dropped over it (NC5). */
				// HTTP and SSE are unordered transports. Both must use the same
				// watermark; absence retains, but a present empty block is unknown.
				notifications:
					frame.notifications === undefined
						? get().notifications
						: admitCounts(get().notifications, frame.notifications),
				frameCount: get().frameCount + 1,
				lastFrameAt: at ?? now(),
				liveFrameAt: origin === "cache" ? get().liveFrameAt : (at ?? now()),
				lastDigest:
					typeof frame.digest === "string" && frame.digest.length > 0
						? frame.digest
						: null,
				stale: false,
			});
		},

		confirmUnchanged(
			digest,
			at,
			connectionGeneration = get().connectionGeneration,
		) {
			const state = get();
			if (connectionGeneration !== state.connectionGeneration) return false;
			if (
				typeof digest !== "string" ||
				digest.length === 0 ||
				state.lastDigest !== digest
			) {
				return false;
			}
			const stamp = at ?? now();
			set({
				frameCount: state.frameCount + 1,
				lastFrameAt: stamp,
				liveFrameAt: stamp,
				stale: false,
			});
			return true;
		},

		applyDelta(delta, at, connectionGeneration = get().connectionGeneration) {
			const state = get();
			if (connectionGeneration !== state.connectionGeneration) return false;
			if (state.lastDigest === null || state.lastDigest !== delta.base_digest) {
				return false;
			}
			const byId = new Map<string, SessionSummary>();
			for (const row of state.sessions) {
				byId.set(row.session_id, row);
			}
			for (const id of delta.remove ?? []) {
				byId.delete(id);
			}
			for (const incoming of delta.upsert ?? []) {
				const prev = byId.get(incoming.session_id);
				byId.set(
					incoming.session_id,
					prev !== undefined && sameValue(prev, incoming) ? prev : incoming,
				);
			}
			let ordered: SessionSummary[];
			if (delta.order !== undefined) {
				const seen = new Set<string>();
				ordered = [];
				for (const id of delta.order) {
					const row = byId.get(id);
					if (row !== undefined && !seen.has(id)) {
						seen.add(id);
						ordered.push(row);
					}
				}
				// Preserve any upserted row not named in `order` defensively,
				// though a conforming relay lists every surviving id.
				for (const [id, row] of byId) {
					if (!seen.has(id)) ordered.push(row);
				}
			} else {
				const seen = new Set<string>();
				ordered = [];
				for (const prev of state.sessions) {
					const row = byId.get(prev.session_id);
					if (row !== undefined && !seen.has(prev.session_id)) {
						seen.add(prev.session_id);
						ordered.push(row);
					}
				}
				for (const [id, row] of byId) {
					if (!seen.has(id)) ordered.push(row);
				}
			}

			let nextDegraded = state.degraded;
			let nextCapabilities = state.capabilities;
			let nextUnread = state.unread;
			let nextNotifications = state.notifications;

			for (const removed of delta.remove_fields ?? []) {
				if (removed === "degraded") nextDegraded = [];
				else if (removed === "unread") nextUnread = null;
				else if (removed === "notifications") nextNotifications = null;
				else if (removed === "capabilities") {
					nextCapabilities = withoutLiveOptIns(nextCapabilities);
				}
			}

			const fields = delta.fields;
			if (fields) {
				if ("degraded" in fields) {
					if (
						!Array.isArray(fields.degraded) ||
						!fields.degraded.every((item) => typeof item === "string")
					) {
						return false;
					}
					nextDegraded = fields.degraded;
				}
				if ("capabilities" in fields) {
					const parsed = capabilitiesSchema.safeParse(fields.capabilities);
					if (!parsed.success) return false;
					nextCapabilities = parsed.data;
				}
				if ("unread" in fields) {
					const parsed = unreadBlockSchema.safeParse(fields.unread);
					if (!parsed.success) return false;
					nextUnread = parsed.data;
				}
				if ("notifications" in fields) {
					const parsed = notificationsBlockSchema.safeParse(
						fields.notifications,
					);
					if (!parsed.success) return false;
					nextNotifications = admitCounts(nextNotifications, parsed.data);
				}
			}

			const stamp = at ?? now();
			set({
				...reconcileSessions(state, ordered),
				degraded: nextDegraded,
				capabilities: nextCapabilities,
				unread: nextUnread,
				notifications: nextNotifications,
				frameCount: state.frameCount + 1,
				lastFrameAt: stamp,
				liveFrameAt: stamp,
				lastDigest: delta.digest,
				stale: false,
			});
			return true;
		},

		applyInboxCounts(block, connectionGeneration) {
			// A mounted inbox may finish IO after beginRoute resets this store.
			// Requiring its captured generation prevents counts from crossing
			// computers/accounts, including a return to the same client identity.
			if (connectionGeneration !== get().connectionGeneration) return;
			if (notificationsOrNull(block) === null) return;
			set({ notifications: admitCounts(get().notifications, block) });
		},

		markStale() {
			if (get().sessions.length === 0 && get().frameCount === 0) {
				/* Nothing has ever been painted, so "stale" would be describing data that
				 * does not exist. The empty state is honest here. */
				return;
			}
			set({ stale: true, drawerVisit: null });
		},

		reset() {
			inboxWatermark = undefined;
			set({ ...INITIAL, connectionGeneration: get().connectionGeneration + 1 });
		},
	}));
}

export type ListStoreApi = ReturnType<typeof createListStore>;

/** True when the relay said part of the listing could not be produced. The UI is
 *  expected to say so rather than rendering a short list as if it were complete. */
export function hasDegradedListing(snapshot: ListSnapshot): boolean {
	return snapshot.degraded.length > 0;
}

/**
 * The local substring search the contract asks for: case-insensitive over name,
 * id and cwd, applied to the LOADED list only. The server-side search route is for
 * *past* sessions; the live list is searched in memory because it is complete.
 */
export function searchLoadedSessions(
	sessions: readonly SessionSummary[],
	query: string,
): SessionSummary[] {
	const needle = query.trim().toLowerCase();
	if (needle.length === 0) return [...sessions];
	return sessions.filter((session) => {
		return (
			session.conversation_name.toLowerCase().includes(needle) ||
			session.session_id.toLowerCase().includes(needle) ||
			session.cwd.toLowerCase().includes(needle)
		);
	});
}

/** The display name for a row. An empty name is "untitled", never blank. */
export function sessionTitle(
	session: Pick<SessionSummary, "conversation_name">,
): string {
	const name = session.conversation_name.trim();
	return name.length > 0 ? name : "untitled";
}

/** The block as the store keeps it: a known count is a block, anything else is
 *  `null` (unknown). One helper so the SSE path, the cold GET and a reconnect
 *  cannot read the same `{}` three ways. */
export function notificationsOrNull(
	block: NotificationsBlock | null | undefined,
): NotificationsBlock | null {
	if (block === null || block === undefined) return null;
	if (block.unread_count === undefined) return null;
	return block;
}
