/**
 * Whether an asks sheet is open, and what arrived under it (ask revamp PR 2b).
 *
 * WHY THIS EXISTS. The arrival banner is drawn by a host above the navigator, and
 * a sheet is a native `Modal`: it covers the banner. A question raised while the
 * sheet was open used to land on a banner nobody could see, whose 8 s timer ran
 * out unseen. This store is the small meeting point between the two sides: the
 * host reports each cue's asks here while a sheet is open (the sheet draws its own
 * "N new questions arrived" strip from them) and holds its auto-hide while one is.
 *
 * It imports no provider and no component, so the sheet can read it without
 * joining the connection provider's import cycle (`ask-watch-live.ts`'s own rule).
 * Module scope, like the watcher: one sheet is in front at a time per process.
 */

import { createStore } from "zustand/vanilla";

export interface AskSheetPresence {
	/** Tokens of the sheets that are open now (a screen may mount more than one). */
	openTokens: readonly string[];
	/** Ask ids raised while a sheet was open, in arrival order. Kept after the
	 *  last sheet closes (the host reads it then) and cleared when the next opens. */
	arrived: readonly string[];
	/** Of those, the ones the reader has been taken to (the strip's Show, or the
	 *  sheet showing the ask) - so a banner for them is not owed after close. */
	acknowledged: readonly string[];
}

const initial = (): AskSheetPresence => ({
	openTokens: [],
	arrived: [],
	acknowledged: [],
});

export const askSheetPresence = createStore<AskSheetPresence>(initial);

const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

/** A sheet opened; returns the call that says it closed. */
export function registerOpenAskSheet(token: string): () => void {
	askSheetPresence.setState((state) => ({
		openTokens: state.openTokens.includes(token)
			? state.openTokens
			: [...state.openTokens, token],
		...(state.openTokens.length === 0 ? { arrived: [], acknowledged: [] } : {}),
	}));
	return () => {
		askSheetPresence.setState((state) => ({
			openTokens: state.openTokens.filter((held) => held !== token),
		}));
	};
}

export const isAskSheetOpen = (): boolean =>
	askSheetPresence.getState().openTokens.length > 0;

/** The host's report of a cue's asks. Ignored while no sheet is open (the banner
 *  is then the surface). */
export function noteAskArrivals(askIds: readonly string[]): void {
	if (!isAskSheetOpen()) return;
	askSheetPresence.setState((state) => ({
		arrived: unique([...state.arrived, ...askIds]),
	}));
}

/** The reader has been shown these asks. */
export function acknowledgeAskArrivals(askIds: readonly string[]): void {
	if (askIds.length === 0) return;
	askSheetPresence.setState((state) => ({
		acknowledged: unique([...state.acknowledged, ...askIds]),
	}));
}

/** Whether a banner held across a sheet's lifetime is still owed: every ask it
 *  names was already shown inside the sheet, so a banner after close would only
 *  repeat it. */
export function bannerStillOwed(
	cueAskIds: readonly string[],
	acknowledged: readonly string[],
): boolean {
	const seen = new Set(acknowledged);
	return cueAskIds.some((id) => !seen.has(id));
}

export const resetAskSheetPresence = (): void => {
	askSheetPresence.setState(initial());
};
