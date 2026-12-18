/**
 * "Open this conversation's sheet on this ask": the one request the arrival
 * banner's Answer and a tapped ask push both make.
 *
 * WHY A REQUEST AND NOT A ROUTE PARAM. A param is state in the URL: it survives a
 * back-swipe and re-fires on a remount, and clearing it needs a router write the
 * screen would have to race. This is consumed ONCE, by the screen of that
 * conversation, after the screen is in front and able to answer - and it expires,
 * so a request whose navigation never landed cannot open a sheet minutes later
 * over something else.
 *
 * Module scope, like `deep-links/pending.ts` and for the same reason: a push tap
 * is recorded outside React and the screen it targets may not exist yet.
 */

/** Source of the bound: the deep-link resolver's own wait for a route to take a
 *  destination (`DEEP_LINK_WAIT_MS`, 15 s) - a request is a destination of the
 *  same kind, so it is held exactly as long as one. Restated here, not imported,
 *  because the resolver imports THIS module (`ask-open-request.test.ts` pins the
 *  two equal). */
export const ASK_OPEN_REQUEST_TTL_MS = 15_000;

/** How long a reader's own press may wait for the conversation to go live before
 *  it is dropped. A press on the ask bar while the conversation is not live (the
 *  bar stays tappable, so it is never a dead control) is held this long, so a
 *  reconnect that takes a moment still opens the sheet; past it the reader has
 *  moved on and a sheet rising on its own would be the surprise. */
export const ASK_OPEN_PRESS_WAIT_MS = 30_000;

export interface AskOpenRequest {
	sessionId: string;
	/** The ask to open the sheet ON, or `null` for the collapsed list a bar press
	 *  starts from. */
	askId: string | null;
	at: number;
	/** How long the request stays valid; the default is the deep link's wait. */
	ttlMs: number;
}

let held: AskOpenRequest | null = null;
const listeners = new Set<() => void>();

const emit = (): void => {
	for (const listener of listeners) listener();
};

export const requestAskOpen = (
	sessionId: string,
	askId: string | null,
	now: number = Date.now(),
	ttlMs: number = ASK_OPEN_REQUEST_TTL_MS,
): void => {
	held = { sessionId, askId, at: now, ttlMs };
	emit();
};

export const subscribeAskOpenRequest = (listener: () => void): (() => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** The held request, without consuming it, for a render to key an effect on. */
export const peekAskOpenRequest = (): AskOpenRequest | null => held;

/** Consume the request if it is for `sessionId` and still fresh; either way a
 *  stale one is dropped. Returns `{ askId }` (`null` askId: open the list), or
 *  `null` when there is nothing to open. */
export const takeAskOpenRequest = (
	sessionId: string,
	now: number = Date.now(),
): { askId: string | null } | null => {
	const request = held;
	if (request === null) return null;
	if (now - request.at > request.ttlMs) {
		held = null;
		emit();
		return null;
	}
	if (request.sessionId !== sessionId) return null;
	held = null;
	emit();
	return { askId: request.askId };
};

export const resetAskOpenRequest = (): void => {
	held = null;
	emit();
};
