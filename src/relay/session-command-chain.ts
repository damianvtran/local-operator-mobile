/**
 * One ordered command lane per session (issue #590).
 *
 * WHY. A `prompt`/`steer` rides the runtime's op chain, while a `set_model` /
 * `set_effort` switch rides its own switch lane that does NOT wait on the op
 * chain (`local-operator` `session/runtime/server.py`). Two HTTP requests sent
 * from the phone have no ordering promise on the way to the runtime, so
 * "hit Send, then switch the model" let the switch land in either order against
 * the prompt: the send failed with the provider's own 400 (`Bad request`)
 * while the switch's ack still printed a green receipt.
 *
 * THE INVARIANT. Every command that mutates the same session is appended to
 * that session's tail and dispatched only after the previous one's HTTP reply
 * has settled (resolved OR rejected — a refused send must not block the switch
 * behind it). Sends enter the lane at their transport call
 * (`sendPersistedCommand`); switches enter it through `enqueueSessionCommand`
 * from the shared live-settings lane. A switch made BEFORE a send is
 * dispatched first; a switch made AFTER a send is dispatched only once the
 * send's reply is in. Either way the two never interleave.
 *
 * WHY NOT KEYED BY SESSION ID ALONE. Home's draft has no session id before
 * adoption; callers may pass any stable key (the coordinator object there), so
 * a hung request in one lane can never hold up another. Idle tails are removed
 * from the map immediately after they settle, so a long-lived process does not
 * accumulate keys.
 */

const tails = new Map<unknown, Promise<unknown>>();

/**
 * Run `work` after everything already queued on `key` has settled.
 *
 * The returned promise settles with `work`'s own outcome (a failure is not
 * swallowed); the stored tail is always a resolved promise so a failure in one
 * step never cancels the next.
 */
export const enqueueSessionCommand = <T>(
	key: unknown,
	work: () => Promise<T>,
): Promise<T> => {
	const previous = tails.get(key) ?? Promise.resolve();
	const next = previous.then(work, work);
	const tail = next.then(
		() => undefined,
		() => undefined,
	);
	tails.set(key, tail);
	void tail.then(() => {
		if (tails.get(key) === tail) tails.delete(key);
	});
	return next;
};
