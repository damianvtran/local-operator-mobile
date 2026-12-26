/**
 * Cross-device tray reconciliation for computer (relay) notifications.
 *
 * THE RULE. Slack-like convergence means a banner leaves the phone's tray when
 * the work it announced was read on ANY device — but never because a counter
 * looked small. An `attention` push's `count` is the host's attention-store
 * aggregate (`unread_count()`), NOT the set of unread inbox items and NOT a
 * per-conversation receipt: `count === 0` cannot prove which conversation or
 * item a banner belongs to, and `count === 14` says nothing about a session the
 * reader just opened on desktop. So this reconciler never reads `push.count`
 * for dismissal. It asks the relay's authoritative state, per banner kind:
 *
 *  - completion banner (token is neither `notif:` nor `ask:`): dismiss iff the
 *    `push_handle` resolves on THIS relay to a session row in a NON-DEGRADED
 *    list frame (`degraded` and `unread.degraded` both empty) whose `unseen`
 *    is `false` (degraded `attention` listings serve stale `unseen` marks);
 *  - `notif:<item_id>:r<rev>` banner: dismiss iff `<item_id>` is absent from
 *    that session's successfully-read unread `notifications.db` non-ask items
 *    (marked read OR dismissed both remove it from `state: "unread"`);
 *  - `ask:<ask_id>` banner: dismiss iff `<ask_id>` is absent from the
 *    successfully-read COMPLETE open asks (`status === "open"`, proven by the
 *    caller's `openAskIds` contract rejecting on omitted/true `asks_truncated`);
 *  - `digest` banner (no conversation): bound to `expectedComputer` (both
 *    non-null and equal) against the authoritative list `unread` block —
 *    `count === 0` with empty `degraded` and `unread.degraded`, never
 *    `attention.count`.
 *
 * FAIL CLOSED. Unknown/404 `push_handle`, failed or degraded sessions read,
 * failed or truncated unread-items read, failed/truncated/unproven-completeness
 * open-asks read, unresolvable computer identity on `digest`, abort, or a
 * cross-computer/Team Bridge wake: KEEP the banner. Only what fresh evidence
 * proves read is ever dismissed.
 *
 * SNAPSHOT FIRST (`team-bridge/delivered-reads.ts:44`): `presented()` is read
 * before any authoritative network read, and only identifiers from that initial
 * snapshot are ever passed to `dismiss()`. A banner that arrives while those
 * reads are in flight is never in the snapshot and cannot be cleared by a stale
 * verdict.
 *
 * PURE: every I/O seam is injected. Native `expo-notifications` access and the
 * background registry's callers live outside this module's pure functions.
 */

import { isAskNotificationItem } from "@/features/session/session-notifications-read";
import {
	type AttentionPush,
	askIdFromToken,
	pushDataObject,
} from "@/notifications/payload";

/** `notif:<item_id>:r<revision>` — `item_id` is greedy up to the LAST `:r<digits>`. */
const NOTIF_TOKEN_RE = /^notif:(.+):r\d+$/;
const DEFAULT_CONCURRENCY = 6;

export interface PresentedSessionBanner {
	identifier: string;
	/** `request.content.data` (or a raw `{body}` / string envelope — `pushDataObject` unwraps all). */
	data: unknown;
}

export type SessionBannerTarget =
	| { kind: "completion"; conversation: string }
	| { kind: "notif"; conversation: string; itemId: string }
	| { kind: "ask"; conversation: string; askId: string }
	| { kind: "digest" };

const isExcludedType = (type: string | null): boolean =>
	type === "attention" ||
	(type !== null &&
		(type === "team_bridge" ||
			type.startsWith("team_bridge_") ||
			type.startsWith("crossing_")));

/**
 * Reduce one presented banner's payload to a reconciliation target, or `null`
 * when this reconciler must never touch it (Team Bridge, silent `attention`
 * wake, Crossing wake, unknown shape without a conversation handle, or another
 * computer's push when `expectedComputer` is known and the banner names one).
 */
export function classifySessionBanner(
	data: unknown,
	expectedComputer?: string | null,
): SessionBannerTarget | null {
	const record = pushDataObject(data);
	if (record === null) return null;
	const type = typeof record.type === "string" ? record.type : null;
	if (isExcludedType(type)) return null;
	if (
		expectedComputer &&
		typeof record.computer === "string" &&
		record.computer.length > 0 &&
		record.computer !== expectedComputer
	) {
		return null;
	}

	const conversation =
		typeof record.conversation === "string" && record.conversation.length > 0
			? record.conversation
			: null;
	if (conversation !== null) {
		/* Baseline compatibility: any non-excluded type carrying a conversation
		 * handle is a computer session banner; its token decides the kind. */
		const token =
			typeof record.completion_token === "string"
				? record.completion_token
				: "";
		const notif = NOTIF_TOKEN_RE.exec(token);
		const itemId = notif?.[1];
		if (itemId !== undefined && itemId.length > 0) {
			return { kind: "notif", conversation, itemId };
		}
		const askId = askIdFromToken(token);
		if (askId !== null) return { kind: "ask", conversation, askId };
		return { kind: "completion", conversation };
	}
	return type === "digest" ? { kind: "digest" } : null;
}

export interface SessionListSnapshotLike {
	sessions: ReadonlyArray<{ session_id: string; unseen?: boolean | null }>;
	/** Top-level listing degradation markers (`["attention"]` means `unseen` is stale). */
	degraded?: readonly string[];
	unread?: { count?: number; degraded?: readonly string[] } | null;
}

export interface SessionBannerReconcileDeps<
	TFrame extends SessionListSnapshotLike = SessionListSnapshotLike,
> {
	presented(): Promise<readonly PresentedSessionBanner[]>;
	dismiss(identifier: string): Promise<void>;
	/** Opaque `push_handle` -> `session_id`, or `null` for unknown/404/failure. */
	resolve(handle: string, signal?: AbortSignal): Promise<string | null>;
	sessions(signal?: AbortSignal): Promise<TFrame>;
	/** Current unread items for one session; MUST reject on failure or an
	 *  incomplete/truncated walk (partial absence is not proof of read). */
	listUnreadItems(
		sessionId: string,
		signal?: AbortSignal,
	): Promise<ReadonlyArray<{ id: string; source: string }>>;
	/** Bare `ask_id` strings of OPEN asks; MUST reject on failure, truncation, or
	 *  an unproven-completeness answer (`asks_truncated !== false`). */
	openAskIds(signal?: AbortSignal): Promise<ReadonlyArray<string>>;
}

export interface SessionBannerReconcileOptions {
	signal?: AbortSignal;
	expectedComputer?: string | null;
	/** Concurrent resolves / per-session unread reads (default 6). */
	concurrency?: number;
}

export interface SessionBannerReconcileResult {
	/** Identifiers for which `dismiss()` completed without throwing. */
	dismissed: string[];
	/** In-scope banners proven still unread (or whose dismiss threw). */
	kept: number;
	/** In-scope banners whose read state could not be proven. */
	unknown: number;
}

type Verdict = "dismiss" | "kept" | "unknown";

async function mapBounded<T, R>(
	values: readonly T[],
	limit: number,
	signal: AbortSignal | undefined,
	fallback: R,
	work: (value: T) => Promise<R>,
): Promise<R[]> {
	const out: R[] = values.map(() => fallback);
	let cursor = 0;
	const count = Math.max(1, Math.min(limit, values.length));
	const workers = Array.from({ length: count }, async () => {
		for (;;) {
			if (signal?.aborted) return;
			const index = cursor;
			cursor += 1;
			if (index >= values.length) return;
			const value = values[index] as T;
			try {
				out[index] = await work(value);
			} catch {
				out[index] = fallback;
			}
		}
	});
	await Promise.all(workers);
	return out;
}

export async function reconcileSessionBanners<
	TFrame extends SessionListSnapshotLike = SessionListSnapshotLike,
>(
	deps: SessionBannerReconcileDeps<TFrame>,
	options: SessionBannerReconcileOptions = {},
): Promise<SessionBannerReconcileResult> {
	const { signal, expectedComputer } = options;
	const concurrency = Math.max(
		1,
		Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY),
	);
	const dismissed: string[] = [];
	let kept = 0;
	let unknown = 0;

	/* 1. Snapshot BEFORE any network read. Never re-read the tray and never
	 *    apply this snapshot's verdicts to a later identifier. */
	let initial: readonly PresentedSessionBanner[];
	try {
		initial = await deps.presented();
	} catch {
		return { dismissed, kept, unknown };
	}

	const candidates: Array<{
		identifier: string;
		computer: string | null;
		target: SessionBannerTarget;
	}> = [];
	for (const item of initial) {
		const target = classifySessionBanner(item.data, expectedComputer);
		if (target !== null) {
			const record = pushDataObject(item.data);
			const computer =
				typeof record?.computer === "string" && record.computer.length > 0
					? record.computer
					: null;
			candidates.push({ identifier: item.identifier, computer, target });
		}
	}
	if (candidates.length === 0) return { dismissed, kept, unknown };
	if (signal?.aborted) {
		return { dismissed, kept, unknown: candidates.length };
	}

	/* 2. Resolve distinct conversation handles once per run (cached in this map). */
	const handles = [
		...new Set(
			candidates.flatMap((c) =>
				c.target.kind === "digest" ? [] : [c.target.conversation],
			),
		),
	];
	const resolved = await mapBounded<string, string | null>(
		handles,
		concurrency,
		signal,
		null,
		async (handle) => {
			const id = await deps.resolve(handle, signal);
			return typeof id === "string" && id.length > 0 ? id : null;
		},
	);
	const handleToSession = new Map<string, string | null>(
		handles.map((handle, index) => [handle, resolved[index] ?? null]),
	);
	const sessionFor = (conversation: string): string | null =>
		handleToSession.get(conversation) ?? null;

	/* 3. One fresh sessions snapshot for completion rows and digest `unread`. */
	let frame: TFrame | null = null;
	try {
		frame = await deps.sessions(signal);
	} catch {
		frame = null;
	}
	/* Local-only `frame`: verdicts below read this ONE snapshot and never push it
	 * to `listStore` or re-fetch `client.sessions`. */
	const frameHealthy =
		frame !== null &&
		(frame.degraded?.length ?? 0) === 0 &&
		(frame.unread?.degraded?.length ?? 0) === 0;
	if (signal?.aborted) {
		return { dismissed, kept, unknown: candidates.length };
	}
	const rowsById = new Map(
		(frame?.sessions ?? []).map((row) => [row.session_id, row]),
	);

	/* 4. Unread notification ids ONLY for sessions with a `notif:` banner. */
	const notifSessions = [
		...new Set(
			candidates.flatMap((c) => {
				if (c.target.kind !== "notif") return [];
				const sid = sessionFor(c.target.conversation);
				return sid === null ? [] : [sid];
			}),
		),
	];
	const unreadResults = await mapBounded<
		string,
		{ ok: true; ids: Set<string> } | { ok: false }
	>(notifSessions, concurrency, signal, { ok: false }, async (sessionId) => {
		const items = await deps.listUnreadItems(sessionId, signal);
		const ids = new Set<string>();
		for (const item of items) {
			if (!isAskNotificationItem(item)) ids.add(item.id);
		}
		return { ok: true as const, ids };
	});
	const unreadBySession = new Map(
		notifSessions.map((sid, index) => [sid, unreadResults[index]]),
	);

	/* 5. Open asks ONLY when at least one resolvable `ask:` banner needs them. */
	let openAskSet: Set<string> | null = null;
	const needsAsks = candidates.some(
		(c) =>
			c.target.kind === "ask" && sessionFor(c.target.conversation) !== null,
	);
	if (needsAsks && !signal?.aborted) {
		try {
			openAskSet = new Set(await deps.openAskIds(signal));
		} catch {
			openAskSet = null;
		}
	}

	/* 6. Verdicts, then dismiss ONLY identifiers from the initial snapshot. */
	const verdicts: Array<{ identifier: string; verdict: Verdict }> = [];
	for (const { identifier, computer, target } of candidates) {
		if (signal?.aborted) {
			verdicts.push({ identifier, verdict: "unknown" });
			continue;
		}
		if (target.kind === "digest") {
			/* Unlike conversation banners, a `digest` has no handle to verify via
			 * `resolveConversation`, so `unread.count === 0` on this relay must never
			 * clear a banner belonging to another computer (or when this route's
			 * computer identity could not be resolved). */
			const computerBound =
				expectedComputer != null &&
				expectedComputer.length > 0 &&
				computer !== null &&
				computer === expectedComputer;
			const unread = frame?.unread ?? null;
			const known =
				computerBound &&
				frameHealthy &&
				unread !== null &&
				typeof unread.count === "number";
			verdicts.push({
				identifier,
				verdict: !known ? "unknown" : unread?.count === 0 ? "dismiss" : "kept",
			});
			continue;
		}
		const sessionId = sessionFor(target.conversation);
		if (sessionId === null) {
			verdicts.push({ identifier, verdict: "unknown" });
			continue;
		}
		if (target.kind === "completion") {
			if (!frameHealthy) {
				/* Degraded `attention` listing serves stale `unseen: false`. */
				verdicts.push({ identifier, verdict: "unknown" });
				continue;
			}
			const row = rowsById.get(sessionId);
			verdicts.push({
				identifier,
				verdict: row && row.unseen === false ? "dismiss" : "kept",
			});
			continue;
		}
		if (target.kind === "notif") {
			const read = unreadBySession.get(sessionId);
			verdicts.push({
				identifier,
				verdict: !read?.ok
					? "unknown"
					: read.ids.has(target.itemId)
						? "kept"
						: "dismiss",
			});
			continue;
		}
		verdicts.push({
			identifier,
			verdict:
				openAskSet === null
					? "unknown"
					: openAskSet.has(target.askId)
						? "kept"
						: "dismiss",
		});
	}

	for (const { identifier, verdict } of verdicts) {
		if (verdict !== "dismiss") {
			if (verdict === "kept") kept += 1;
			else unknown += 1;
			continue;
		}
		if (signal?.aborted) {
			unknown += 1;
			continue;
		}
		try {
			await deps.dismiss(identifier);
			dismissed.push(identifier);
		} catch {
			/* Already swiped or refused: never fail the batch over one id. */
			kept += 1;
		}
	}

	return { dismissed, kept, unknown };
}

// ---------------------------------------------------------------------------
// Background computer-session reconcile registry.
// ---------------------------------------------------------------------------

export type BackgroundSessionReconcileFn = (
	push: AttentionPush,
	signal: AbortSignal,
) => Promise<boolean>;

let currentSessionReconcile: BackgroundSessionReconcileFn | null = null;

/**
 * Register the live provider's computer-session reconciler; returns an
 * unregister that clears the slot ONLY if it still holds this entry (so an old
 * route's teardown can never unregister a newer route's reconciler).
 */
export function registerBackgroundSessionReconcile(
	fn: BackgroundSessionReconcileFn | null,
): () => void {
	currentSessionReconcile = fn;
	return () => {
		if (currentSessionReconcile === fn) currentSessionReconcile = null;
	};
}

export function getBackgroundSessionReconcile(): BackgroundSessionReconcileFn | null {
	return currentSessionReconcile;
}

export function resetBackgroundSessionReconcileForTests(): void {
	currentSessionReconcile = null;
}

/**
 * Run the registered reconciler inside its own `AbortController` bounded by
 * `budgetMs` (the remaining slice of the task's 25 s budget). Never throws; a
 * missing registration, spent budget, abort or throw resolves `false`.
 * Only invokes an already-registered live route — never opens credentials.
 */
export async function runRegisteredBackgroundSessionReconcile(
	push: AttentionPush,
	budgetMs: number,
): Promise<boolean> {
	const fn = currentSessionReconcile;
	if (fn === null || budgetMs <= 0) return false;
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<boolean>((resolve) => {
		controller.signal.addEventListener("abort", () => resolve(false), {
			once: true,
		});
		timer = setTimeout(() => controller.abort(), budgetMs);
	});
	try {
		return await Promise.race([
			Promise.resolve()
				.then(() =>
					controller.signal.aborted ? false : fn(push, controller.signal),
				)
				.catch(() => false),
			expired,
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		controller.abort();
	}
}
