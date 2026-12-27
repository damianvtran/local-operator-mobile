import type { StreamHealth } from "@/features/auth/connection-provider";

/**
 * The list's connection pill state, from the stream's own status. A stale list
 * reads as degraded even while the socket looks open: what the reader has is old.
 *
 * Its own module (it was private to `conversations-pane.tsx`) so the provider
 * tests can assert what the pill RENDERS through a resume, not just the raw
 * health (PR #246 Q1-2: a "not degraded" assertion passed while the pill was a
 * red Offline). No React Native import, so a Node test can load it.
 *
 * `stopped` is whether the list loop has ENDED on a refusal the reader must act
 * on (the provider's `lastError`). A stopped loop's `offline` outranks `stale`:
 * a refusal softened for up to two minutes (`relay/refusal-grace.ts`) keeps the
 * loop retrying long enough for the stale mark to rise, and with `stale` first
 * the drawer then read a calm "Last updated 3 min ago." beside the conversation's
 * red refusal (local-operator-mobile PR #301 design D1). A RETRYING loop's
 * transient `offline` (a transport `closed` before `onError` repaints it
 * degraded) still reads as stale, so a reconnect never flashes the red pill.
 */
export function pillState(
	health: StreamHealth,
	stale: boolean,
	stopped = false,
): "connected" | "reconnecting" | "offline" | "degraded" {
	if (health === "offline" && stopped) return "offline";
	if (stale) return "degraded";
	if (health === "connecting") return "reconnecting";
	if (health === "offline") return "offline";
	if (health === "degraded") return "degraded";
	return "connected";
}

/**
 * Whether the pill is the one saying "Last updated …": only a stale `degraded`
 * pill carries the stale sentence; an `offline` pill says its own sentence.
 */
export function pillCarriesStaleNote(
	state: ReturnType<typeof pillState>,
	stale: boolean,
): boolean {
	return stale && state === "degraded";
}

/**
 * Whether the in-list "Last updated …" line renders. Not while the pill directly
 * above carries the same sentence at normal text size: the two repeated each
 * other, and the line's arrival was a second +28 px shift of the first row
 * (PR #301 design D2). At large text the pill tail-truncates its one line, so
 * the short age-only line (`staleShortNote`) is still where the age is
 * guaranteed visible, and it stays.
 */
export function showInListStale(input: {
	hasStaleMessage: boolean;
	pillCarriesStale: boolean;
	largeText: boolean;
}): boolean {
	if (!input.hasStaleMessage) return false;
	return input.largeText || !input.pillCarriesStale;
}

export type DrawerListPill = {
	/** `null` renders no pill (healthy live, or no route). */
	state: "reconnecting" | "offline" | "degraded" | null;
	/** Which copy the caller puts in the pill: the localised updating phrase,
	 *  the existing stale sentence, or `ConnectionPill`'s own default. */
	message: "updating" | "stale" | "default";
	spinner: boolean;
	inListStale: boolean;
};

/**
 * The Agents drawer's single pill decision, combining transport state with
 * whether the list on screen is actively being fetched.
 *
 * WHY UPDATING IS SEPARATE FROM `stale`. A warm-cache paint clears `stale` and
 * keeps `lastFrameAt` at the cache's age, then the stale grace timer marks it
 * stale again while the stream is still `connecting`, or `live` and awaiting the
 * list seed. During that whole window the app IS fetching the latest chats, so
 * a static "Last updated 6h ago." misleads the reader into thinking nothing is
 * happening. Conversely, a stalled/backing-off stream (`degraded`, or a retrying
 * `offline`) is NOT fetching promptly: it keeps the honest static stale note
 * rather than a spinner that would turn forever.
 *
 * `drawerListPill` is pure and free of `react-native` (and of `t()` — callers
 * render `message` with `t`), so Node tests pin every branch directly.
 */
export function drawerListPill(input: {
	routed: boolean;
	health: StreamHealth;
	stale: boolean;
	/** `liveFrameAt !== null` (a live list frame, not a disk cache, has arrived). */
	hasLiveFrame: boolean;
	/** The list loop ended on a refusal (`lastError !== null`). */
	stopped: boolean;
	/** A manual `refreshList()` is in flight (`Connection.refreshingList`). */
	refreshing: boolean;
	largeText: boolean;
	hasStaleMessage: boolean;
}): DrawerListPill {
	const { largeText, hasStaleMessage } = input;
	if (!input.routed) {
		return {
			state: null,
			message: "default",
			spinner: false,
			inListStale: showInListStale({
				hasStaleMessage,
				pillCarriesStale: false,
				largeText,
			}),
		};
	}

	const awaitingListSeed =
		(input.health === "idle" ||
			input.health === "connecting" ||
			input.health === "live") &&
		(input.stale || !input.hasLiveFrame);
	// Manual pull-to-refresh updates even a confirmed-live list, so it wins over
	// both `base === "connected"` and a non-stream `lastError`; the fetching case
	// must not mask a stopped refusal loop.
	if (input.refreshing || (!input.stopped && awaitingListSeed)) {
		return {
			// `degraded` keeps the calm info-blue wash rather than warning amber on
			// an ordinary cold open or pull-to-refresh; the spinner says "working".
			state: "degraded",
			message: "updating",
			spinner: true,
			// The pill owns the status line at normal text (no duplicate `Last
			// updated …` beneath it); at large text `showInListStale` keeps the
			// short age line (`staleShortNote`) because the pill tail-truncates.
			inListStale: showInListStale({
				hasStaleMessage,
				pillCarriesStale: true,
				largeText,
			}),
		};
	}

	const base = pillState(input.health, input.stale, input.stopped);
	const carriesStale = pillCarriesStaleNote(base, input.stale);
	return {
		state: base === "connected" ? null : base,
		message: carriesStale ? "stale" : "default",
		// A `Reconnecting…` pill with confirmed-live rows is also active work.
		spinner: base === "reconnecting",
		inListStale: showInListStale({
			hasStaleMessage,
			pillCarriesStale: carriesStale,
			largeText,
		}),
	};
}
