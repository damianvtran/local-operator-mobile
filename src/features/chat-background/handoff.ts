// Cloud pushes a second route instead of adopting in place. Pass timing only,
// never a source, URI or route parameter. The grant-scoped slot is consumed
// on the destination's first commit; a reopened conversation starts settled.
export const FADE_MS = 1000;
export type SceneClock = { started: number; sent?: number };
let pending: { slot: string; clock: SceneClock; offered: number } | undefined;
export function offerScene(slot: string, clock: SceneClock | null) {
	pending = clock
		? {
				slot,
				clock: { ...clock, sent: clock.sent ?? performance.now() },
				offered: performance.now(),
			}
		: undefined;
}
export function sceneFor(slot: string | undefined) {
	if (
		pending &&
		pending.slot === slot &&
		performance.now() - pending.offered < FADE_MS
	)
		return pending.clock;
}
export function consumeScene(clock: SceneClock | undefined) {
	if (pending?.clock === clock) pending = undefined;
}
