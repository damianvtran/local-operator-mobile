/**
 * Native conversation-open receipts: the phone's half of the <300 ms
 * conversation-switch measurement.
 *
 * The desktop renderer and relay-web both post one bounded `op:"receipt"` row
 * per conversation open (click -> routed -> parsed -> painted) and an offline
 * reader groups them by `surface` (`scripts/bench_interactions --receipts`).
 * The native app had no receipt door, so its opens were invisible to that
 * measurement. This module stamps the same four client-clock moments for ONE
 * open and hands the stamps to a delivery callback the session screen supplies.
 *
 * Discipline (mirrors relay web's `open-receipt.ts`):
 * - the click stamp is the list row's own gesture, consumed once by the session
 *   route's mount within a 5 s window, so a stale stamp can never be attributed
 *   to an unrelated later open;
 * - an open is the FOREGROUND conversation route: a new open supersedes an
 *   unfinished older one, leaving the route cancels it, and a reused/lingering
 *   stream never posts (it never accepts a fresh parsed snapshot through the
 *   frame path this module hooks — the same opt-in rule relay web applies to
 *   retained streams);
 * - parsed is the first accepted snapshot on the stream; painted is the first
 *   animation frame after the transcript list commits a render carrying those
 *   rows. React Native has no cross-thread browser-style paint callback, so
 *   that commit-plus-frame is the earliest JS-observable point and is stated as
 *   such rather than overclaimed;
 * - the stamps are clamped monotonic so a client clock step can never make the
 *   derived paint total negative;
 * - one fire-and-forget delivery per open, never retried, every failure
 *   swallowed — diagnostics never affect paint or navigation.
 *
 * Pure module (no `react-native` / `expo-*` imports) so the stamping logic is
 * unit-testable in Node with fake timers.
 */

/** The closed surface the relay stamps for this client. It is NEVER sent in the
 *  body (`extra="forbid"`): the relay derives `native` from the verified
 *  device-custody credential the request carries, and this constant is the
 *  capability value the client gates on. */
export const NATIVE_RECEIPT_SURFACE = "native";

/** The relay capability block, read structurally: `interaction_receipt` carries
 *  `available` and the closed `surfaces` allowlist the route accepts. */
export interface ReceiptCapabilities {
	interaction_receipt?: {
		available?: unknown;
		version?: unknown;
		surfaces?: unknown;
	} | null;
}

/** True only when the relay advertises the receipt route AND accepts the native
 *  surface. An older relay omits the key entirely (or lists only `relay-web`);
 *  the client then sends nothing, so no 404/403 probe is ever made. */
export function receiptSurfaceAccepted(capabilities: unknown): boolean {
	const block = (capabilities as ReceiptCapabilities | null | undefined)
		?.interaction_receipt;
	if (
		block === null ||
		block === undefined ||
		typeof block !== "object" ||
		block.available !== true ||
		!Array.isArray(block.surfaces)
	) {
		return false;
	}
	return block.surfaces.includes(NATIVE_RECEIPT_SURFACE);
}

/** The four stamps and ids of ONE conversation open (client-clock epoch ms). */
export interface OpenReceiptStamps {
	streamId: string;
	sessionId: string;
	clickMs: number;
	routedMs: number;
	parsedMs: number;
	paintedMs: number;
}

/** Fire-and-forget delivery for one open. Must never throw or await paint. */
export type OpenReceiptDeliver = (stamps: OpenReceiptStamps) => void;

/* The gesture that navigated to a conversation stamps its time here; the
   session route's mount consumes it, so `click` is the press's own time and
   not the later effect's. An unconsumed stamp older than CLICK_WINDOW_MS is not
   a click that opened anything, so a stale stamp is dropped instead of being
   attributed to an unrelated later open. Same window as relay web. */
const CLICK_WINDOW_MS = 5000;
let pendingClickAt: number | null = null;

export function noteSessionOpenClick(at = Date.now()): void {
	pendingClickAt = at;
}

export function clearSessionOpenClick(): void {
	pendingClickAt = null;
}

/** Consume the pending gesture stamp once, if it is fresh enough to describe
 *  this open. Returns null when no real gesture preceded the route (deep link,
 *  notification tap, cold start): the caller then uses its own routed time. */
export function takeSessionOpenClick(now = Date.now()): number | null {
	const at = pendingClickAt;
	pendingClickAt = null;
	return at !== null && now >= at && now - at <= CLICK_WINDOW_MS ? at : null;
}

/** 16 random bytes as 32 lowercase hex: the relay's `stream_id` join key. */
export function newStreamId(): string {
	const bytes = new Uint8Array(16);
	const source = (globalThis as { crypto?: { getRandomValues?: unknown } })
		.crypto;
	if (source !== undefined && typeof source.getRandomValues === "function") {
		source.getRandomValues(bytes as unknown as Uint8Array<ArrayBuffer>);
	} else {
		for (let i = 0; i < bytes.length; i += 1)
			bytes[i] = Math.floor(Math.random() * 256);
	}
	let out = "";
	for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
	return out;
}

/** One in-flight conversation open. Replaced by the next open; cancelled when
 *  its route unmounts before it could post. */
export interface OpenReceiptAttempt {
	readonly sessionId: string;
	readonly streamId: string;
	readonly clickMs: number;
	readonly routedMs: number;
	parsedMs: number | null;
	posted: boolean;
	paintScheduled: boolean;
	readonly deliver: OpenReceiptDeliver;
}

let active: OpenReceiptAttempt | null = null;

/** Route mounted for `sessionId`: consume a fresh click gesture (or use this
 *  mount as the start), mint the open's stream id, and return the attempt to
 *  pass back to :func:`endSessionOpenReceipt` on unmount. */
export function beginSessionOpenReceipt(
	sessionId: string,
	deliver: OpenReceiptDeliver,
	now = Date.now(),
): OpenReceiptAttempt {
	const clickMs = takeSessionOpenClick(now) ?? now;
	const attempt: OpenReceiptAttempt = {
		sessionId,
		streamId: newStreamId(),
		clickMs,
		routedMs: Math.max(clickMs, now),
		parsedMs: null,
		posted: false,
		paintScheduled: false,
		deliver,
	};
	active = attempt;
	return attempt;
}

/** The route unmounted (or switched conversations): an unposted attempt is
 *  dropped, never delivered late for a screen the reader already left. */
export function endSessionOpenReceipt(attempt: OpenReceiptAttempt): void {
	if (active === attempt) active = null;
}

/** The stream accepted its first snapshot for this open (applied to the store,
 *  about to render). Stamps `parsed` once; later frames in the same visit are
 *  not a second parse. */
export function markSessionOpenReceiptParsed(
	sessionId: string,
	now = Date.now(),
): void {
	const attempt = active;
	if (
		attempt === null ||
		attempt.sessionId !== sessionId ||
		attempt.parsedMs !== null ||
		attempt.posted
	) {
		return;
	}
	attempt.parsedMs = Math.max(attempt.routedMs, now);
}

function nextFrame(callback: () => void): void {
	if (typeof requestAnimationFrame === "function") {
		requestAnimationFrame(() => callback());
		return;
	}
	/* Node tests (and any runtime without rAF): a macrotask still runs after the
	   current commit settles, so the ordering contract holds. */
	setTimeout(callback, 0);
}

/** The transcript list just committed a render carrying the conversation's
 *  rows. For the open's current attempt (parsed, not yet painted) schedule the
 *  painted stamp on the next animation frame — after this commit — and deliver
 *  exactly once. Calls before `parsed` (cache/history commits) are ignored. */
export function noteTranscriptRowsCommitted(sessionId: string): void {
	const attempt = active;
	if (
		attempt === null ||
		attempt.sessionId !== sessionId ||
		attempt.parsedMs === null ||
		attempt.posted ||
		attempt.paintScheduled
	) {
		return;
	}
	attempt.paintScheduled = true;
	const parsedMs = attempt.parsedMs;
	nextFrame(() => {
		if (active !== attempt || attempt.posted) return;
		attempt.posted = true;
		const paintedMs = Math.max(parsedMs, Date.now());
		try {
			attempt.deliver({
				streamId: attempt.streamId,
				sessionId: attempt.sessionId,
				clickMs: attempt.clickMs,
				routedMs: attempt.routedMs,
				parsedMs,
				paintedMs,
			});
		} catch {
			/* Diagnostics never affect paint or navigation. */
		}
	});
}

/** Test seam: forget every in-flight attempt and pending click stamp. */
export function resetOpenReceiptForTests(): void {
	active = null;
	pendingClickAt = null;
}
