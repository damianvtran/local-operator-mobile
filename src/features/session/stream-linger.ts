/**
 * Module-level LRU pool holding recently blurred session SSE streams open for
 * `SSE_LINGER_MS` (10 s) so quick chat-list bounces resume with zero TCP/TLS/SSE
 * handshake and zero seed re-download.
 *
 * Invariants:
 * - Only healthy, already-seeded streams are parked. Unseeded, errored, or
 *   reconnecting streams are aborted immediately on blur so rapid A -> B -> C
 *   navigation never leaves dangling cold dials behind.
 * - Strict owner match (`revision`, `tunnelId`, `sessionId`): a stream parked
 *   under one account/computer can never be adopted by another.
 * - LRU cap of `SSE_LINGER_MAX = 2` (bounds simultaneous sockets on mobile
 *   radios and tunnel connectors while covering A <-> B ping-pong).
 * - While parked, incoming live `projection` / `unchanged` frames continue to
 *   update the caller's projection store so adopting the stream preserves full
 *   live authority (`turnActionsReady`) with zero missed turns. Any error,
 *   close, stall, rotation-to-unseeded, malformed projection, or foreign session
 *   frame immediately evicts and stops the parked stream.
 * - Immediately drained (`clearAll`) on logout, account switch, computer switch,
 *   or app backgrounding.
 */

import type {
	DecodedFrame,
	RelayError,
	RelayStream,
	StreamStatus,
} from "@/relay";
import {
	type ProjectionOwner,
	sameProjectionOwner,
} from "@/state/projection-store";

/** How long a healthy seeded session stream lingers after blur/unmount. */
export const SSE_LINGER_MS = 10_000;

/** Maximum concurrent lingering streams across the app (LRU evicted). */
export const SSE_LINGER_MAX = 2;

export interface SessionStreamSink {
	onFrame: (frame: DecodedFrame) => void;
	onState: (status: StreamStatus) => void;
	onError: (error: RelayError) => void;
}

export interface LingerableStream {
	readonly stream: RelayStream;
	sink: SessionStreamSink;
	lastFrameAt: number | null;
}

interface ParkedStream {
	key: string;
	owner: ProjectionOwner;
	handle: LingerableStream;
	timer: ReturnType<typeof setTimeout>;
	onExpire: () => void;
	closed: boolean;
}

export interface ParkOptions {
	owner: ProjectionOwner;
	handle: LingerableStream;
	/** Applies live `projection` frames arriving while parked. Returning `false`
	 *  evicts the stream immediately. */
	onParkedFrame: (frame: DecodedFrame) => boolean;
	/** Called when the stream is stopped (timer expiry, LRU eviction, error, or
	 *  `clearAll`), never when adopted via `take`. */
	onEvict: () => void;
}

const ownerKey = (owner: ProjectionOwner): string =>
	`${owner.revision}:${owner.tunnelId ?? ""}:${owner.sessionId}`;

export function createSessionStreamPool(options?: {
	lingerMs?: number;
	maxEntries?: number;
	onNonEmptyChange?: (nonEmpty: boolean) => void;
}) {
	const lingerMs = options?.lingerMs ?? SSE_LINGER_MS;
	const maxEntries = options?.maxEntries ?? SSE_LINGER_MAX;
	const pool = new Map<string, ParkedStream>();
	let wasNonEmpty = false;
	let clearEpoch = 0;

	const notifyOccupancy = () => {
		const nonEmpty = pool.size > 0;
		if (nonEmpty === wasNonEmpty) return;
		wasNonEmpty = nonEmpty;
		options?.onNonEmptyChange?.(nonEmpty);
	};

	const evictEntry = (entry: ParkedStream) => {
		if (entry.closed) return;
		entry.closed = true;
		clearTimeout(entry.timer);
		if (pool.get(entry.key) === entry) {
			pool.delete(entry.key);
		}
		// Silence callbacks before stopping so synchronous `closed` never re-enters.
		entry.handle.sink = NOOP_SINK;
		entry.handle.stream.stop();
		entry.onExpire();
		notifyOccupancy();
	};

	return {
		/** Returns whether a healthy lingering stream is parked for `owner`.
		 *  Pure synchronous read safe during React render (avoids a 1-frame flash
		 *  of disabled turn actions before effect adoption runs). */
		has(owner: ProjectionOwner): boolean {
			const entry = pool.get(ownerKey(owner));
			return (
				entry !== undefined &&
				!entry.closed &&
				sameProjectionOwner(entry.owner, owner)
			);
		},

		/** Current count of lingering streams (diagnostics and tests). */
		get size(): number {
			return pool.size;
		},

		/** Monotonic counter bumped on every `clearAll()` (logout, route start,
		 *  auth refusal, app background). A stream opened under an earlier epoch
		 *  must never park during unmount even if its component did not re-render
		 *  before being removed from the tree. */
		get epoch(): number {
			return clearEpoch;
		},

		/** Parks a healthy, seeded stream under `owner`, enforcing the LRU cap. */
		park({ owner, handle, onParkedFrame, onEvict }: ParkOptions): void {
			const key = ownerKey(owner);
			const duplicate = pool.get(key);
			if (duplicate !== undefined) {
				evictEntry(duplicate);
			}
			const entry: ParkedStream = {
				key,
				owner,
				handle,
				onExpire: onEvict,
				closed: false,
				timer: setTimeout(() => {
					evictEntry(entry);
				}, lingerMs),
			};
			handle.sink = {
				onFrame: (frame) => {
					if (entry.closed) return;
					if (frame.kind === "ignorable" && frame.reason === "keepalive") {
						return;
					}
					if (!onParkedFrame(frame)) {
						evictEntry(entry);
					}
				},
				onState: (status) => {
					if (entry.closed) return;
					// Only stay parked while continuously open; any rotation, stall, error,
					// or close drops authority so the next visit opens and seeds cleanly.
					if (
						status.state === "closed" ||
						status.state === "stalled" ||
						status.state === "rotating" ||
						status.lastEnd === "error"
					) {
						evictEntry(entry);
					}
				},
				onError: () => {
					if (entry.closed) return;
					evictEntry(entry);
				},
			};
			pool.set(key, entry);
			while (pool.size > maxEntries) {
				const oldest = pool.values().next().value;
				if (oldest === undefined) break;
				evictEntry(oldest);
			}
			notifyOccupancy();
		},

		/** Adopts and removes the parked stream for `owner`, if any. The caller
		 *  must immediately assign `handle.sink` to its live handlers. */
		take(owner: ProjectionOwner): LingerableStream | null {
			const key = ownerKey(owner);
			const entry = pool.get(key);
			if (
				entry === undefined ||
				entry.closed ||
				!sameProjectionOwner(entry.owner, owner)
			) {
				return null;
			}
			entry.closed = true;
			clearTimeout(entry.timer);
			pool.delete(key);
			notifyOccupancy();
			return entry.handle;
		},

		/** Evicts one parked stream if present (e.g. explicit reload). */
		evict(owner: ProjectionOwner): void {
			const entry = pool.get(ownerKey(owner));
			if (entry !== undefined) evictEntry(entry);
		},

		/** Immediately closes all parked streams belonging to any other route
		 *  (`revision` or `tunnelId` mismatch). */
		clearExceptRoute(revision: number, tunnelId: string | null): void {
			let evicted = false;
			for (const entry of [...pool.values()]) {
				if (
					entry.owner.revision !== revision ||
					entry.owner.tunnelId !== tunnelId
				) {
					evictEntry(entry);
					evicted = true;
				}
			}
			if (evicted) clearEpoch += 1;
		},

		/** Immediately closes every lingering stream (logout, route switch, app background). */
		clearAll(): void {
			clearEpoch += 1;
			for (const entry of [...pool.values()]) {
				evictEntry(entry);
			}
		},
	};
}

const NOOP_SINK: SessionStreamSink = {
	onFrame: () => {},
	onState: () => {},
	onError: () => {},
};

let occupancyHook: ((nonEmpty: boolean) => void) | null = null;

/** Registers the app-lifecycle listener hook (called by `use-session.ts` so
 *  this module stays free of `react-native` imports for Node unit tests). */
export function setStreamPoolOccupancyHook(
	hook: ((nonEmpty: boolean) => void) | null,
): void {
	occupancyHook = hook;
}

/** Process-wide lingering SSE stream pool. */
export const sessionStreamPool = createSessionStreamPool({
	onNonEmptyChange: (nonEmpty) => occupancyHook?.(nonEmpty),
});
