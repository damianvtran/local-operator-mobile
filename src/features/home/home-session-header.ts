import type { SessionHealth } from "@/features/session/health";

/**
 * Primitive header facts read off the adopted transcript's ONE session runtime.
 *
 * Only primitives cross from `StartupTranscript` to Home: `runtime`, `projection`
 * and `entries` are fresh identities on stream ticks (many times a second while
 * tokens stream), so reporting them would re-render Home on every token.
 */
export type StartupHeaderFacts = {
	/** `conversation_name` trimmed; `""` until the relay names the session. */
	readonly title: string;
	readonly health: SessionHealth | null;
	/** A blocking ask/approval is waiting on the reader (resumed header rule). */
	readonly waiting: boolean;
	/** `projection.degraded`: the one `HealthInput` field `healthDetailKey` reads
	 *  to tell a dropped control socket from a quiet heartbeat in the sheet. */
	readonly degraded: boolean;
};

/** Reported facts tagged with the session and computer they came from. */
export type HomeHeaderFacts = StartupHeaderFacts & {
	readonly sessionId: string;
	readonly computerId: string | null;
};

/** The session/computer Home is actually adopting in THIS render. */
export type HomeHeaderFactsScope = {
	readonly sessionId: string | null;
	readonly computerId: string | null;
};

export type HomeHeaderFactsUpdate =
	| { readonly type: "report"; readonly facts: HomeHeaderFacts }
	| {
			readonly type: "clear";
			readonly sessionId: string;
			readonly computerId: string | null;
	  };

const inScope = (
	sessionId: string,
	computerId: string | null,
	scope: HomeHeaderFactsScope,
): boolean =>
	scope.sessionId !== null &&
	sessionId === scope.sessionId &&
	computerId === scope.computerId;

/**
 * Fold a transcript header update into Home's state.
 *
 * Both `report` and `clear` are fenced against `scope` (`sessionId` AND
 * `computerId`), never applied blindly: a previous session's unmount cleanup or
 * late report must not clear or overwrite the newer session's facts. Equal
 * facts return `prev` unchanged (`Object.is`) so React bails out of re-rendering.
 */
export function reduceHomeSessionHeaderFacts(
	prev: HomeHeaderFacts | null,
	update: HomeHeaderFactsUpdate,
	scope: HomeHeaderFactsScope,
): HomeHeaderFacts | null {
	if (update.type === "clear") {
		if (!inScope(update.sessionId, update.computerId, scope)) return prev;
		return prev === null ? prev : null;
	}
	const { facts } = update;
	if (!inScope(facts.sessionId, facts.computerId, scope)) return prev;
	const title = facts.title.trim();
	if (
		prev !== null &&
		prev.sessionId === facts.sessionId &&
		prev.computerId === facts.computerId &&
		prev.title === title &&
		prev.health === facts.health &&
		prev.waiting === facts.waiting &&
		prev.degraded === facts.degraded
	) {
		return prev;
	}
	return {
		sessionId: facts.sessionId,
		computerId: facts.computerId,
		title,
		health: facts.health,
		waiting: facts.waiting,
		degraded: facts.degraded,
	};
}

/**
 * Derive the facts Home may paint in THIS render, synchronously — never from
 * passive-effect cleanup timing. The moment adoption ends (`sessionId` null),
 * switches session, or switches computer (`computerId`), this returns `null`
 * even if the previous session's cleanup has not run yet.
 */
export function activeHomeSessionHeaderFacts(
	state: HomeHeaderFacts | null,
	scope: HomeHeaderFactsScope,
): HomeHeaderFacts | null {
	if (state === null) return null;
	return inScope(state.sessionId, state.computerId, scope) ? state : null;
}

/**
 * Whether Home swaps its computer chip for the session title header.
 * Split keeps its own header (D12: one switcher on screen, in the pane);
 * an unnamed/whitespace session keeps `HeaderComputerChip`.
 */
export function homeSessionHeaderTitled(
	facts: HomeHeaderFacts | null,
	split: boolean,
): boolean {
	return !split && facts !== null && facts.title.trim().length > 0;
}
