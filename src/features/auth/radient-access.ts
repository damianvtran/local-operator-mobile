import { accountIdFromToken } from "@/connection/radient-identity";
import type { RadientTokens } from "@/connection/radient-oauth";

/** A transport failure is not evidence that a rolling grant was revoked. */
export class RadientAccessError extends Error {
	readonly kind = "unavailable";
	override readonly name = "RadientAccessError";
}

/**
 * The provider remains the grant owner. This accessor owns only request epochs
 * and durable ordering: a late refresh cannot clear a replacement sign-in, and
 * a clear must run after any credential write already inside platform storage.
 */
export function createRadientAccess(deps: {
	current: () => RadientTokens | null;
	publish: (tokens: RadientTokens | null) => void;
	refresh: (tokens: RadientTokens) => Promise<RadientTokens>;
	write: (tokens: RadientTokens) => Promise<unknown>;
	clear: () => Promise<void>;
	invalidGrant: (error: unknown) => boolean;
	/** Optional observer invoked before retiring on a confirmed `invalid_grant`,
	 *  so callers can surface structured refusal metadata (e.g. org MFA subtype). */
	onInvalidGrant?: (error: unknown) => void;
	/** Shared with native credential retirement, including across provider mounts. */
	serialize: (operation: () => Promise<void>) => Promise<void>;
	now?: () => number;
}) {
	let generation = 0;
	let inFlight: Promise<string | null> | null = null;
	let rawRefresh: {
		held: RadientTokens;
		promise: Promise<RadientTokens>;
	} | null = null;
	const capture = () => {
		const epoch = generation;
		return () => epoch === generation;
	};
	function replace(tokens: RadientTokens | null) {
		generation += 1;
		inFlight = null;
		rawRefresh = null;
		deps.publish(tokens);
	}
	async function persist(
		tokens: RadientTokens,
		owned = capture(),
	): Promise<boolean> {
		let persistent = false;
		await deps.serialize(async () => {
			if (!owned()) return;
			const result = await deps.write(tokens);
			/* An attempted write is not durable replacement: the platform writer
			 * reports false on unavailable/nonpersistent storage. Only explicit
			 * success may lift a restart tombstone, and a superseded epoch cannot. */
			persistent =
				owned() &&
				typeof result === "object" &&
				result !== null &&
				"persistent" in result &&
				result.persistent === true;
		});
		return persistent;
	}
	function retire(clear = deps.clear): Promise<void> {
		replace(null);
		// Never skip an enqueued clear: a newer write queues behind this slot.
		return deps.serialize(clear);
	}
	function refresh(held: RadientTokens): Promise<RadientTokens> {
		// Rolling refresh tokens have one spender even when normal requests are
		// waiting on storage and device retirement cannot join that storage queue.
		if (rawRefresh?.held === held) return rawRefresh.promise;
		const flight = { held, promise: deps.refresh(held) };
		rawRefresh = flight;
		void flight.promise.catch(() => {
			if (rawRefresh === flight) rawRefresh = null;
		});
		return flight.promise;
	}
	/**
	 * Device removal must not wait on the native retirement barrier that is itself
	 * waiting for device removal. Borrow the raw refresh, never its write/clear
	 * lifecycle; final sign-out owns durable cleanup even for invalid_grant.
	 */
	async function retirementAccess(options?: {
		force?: boolean;
		accountId?: string;
	}): Promise<string | null> {
		const held = deps.current();
		if (!held) return null;
		// Check the actual grant owner BEFORE spending its rolling refresh token.
		// A post-refresh subject check would already have consumed a replacement
		// account's token without publishing/persisting its rotated replacement.
		if (
			options?.accountId &&
			accountIdFromToken(held.access) !== options.accountId
		)
			return null;
		if (!options?.force && held.expires_at > (deps.now ?? Date.now)())
			return held.access;
		if (held.refresh === null) return null;
		const owned = capture();
		try {
			const next = await refresh(held);
			return owned() &&
				next.expires_at > (deps.now ?? Date.now)() &&
				(!options?.accountId ||
					accountIdFromToken(next.access) === options.accountId)
				? next.access
				: null;
		} catch (error) {
			if (!owned() || deps.invalidGrant(error)) return null;
			throw new RadientAccessError(
				"Radient could not refresh the session. Please retry.",
				{ cause: error },
			);
		}
	}

	async function access(options?: { force?: boolean }): Promise<string | null> {
		const held = deps.current();
		if (!held) return null;
		if (!options?.force && held.expires_at > (deps.now ?? Date.now)())
			return held.access;
		if (held.refresh === null) return null;
		if (inFlight) return inFlight;
		const owned = capture();
		const request = (async () => {
			let next: RadientTokens;
			try {
				next = await refresh(held);
			} catch (error) {
				if (!owned()) return null;
				if (deps.invalidGrant(error)) {
					deps.onInvalidGrant?.(error);
					await retire();
					return null;
				}
				throw new RadientAccessError(
					"Radient could not refresh the session. Please retry.",
					{ cause: error },
				);
			}
			if (!owned()) return null;
			deps.publish(next);
			await persist(next, owned);
			return owned() ? next.access : null;
		})();
		inFlight = request;
		try {
			return await request;
		} finally {
			if (inFlight === request) inFlight = null;
		}
	}
	return { access, retirementAccess, replace, persist, retire, capture };
}
