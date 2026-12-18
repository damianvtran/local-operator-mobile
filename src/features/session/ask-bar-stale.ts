import { useEffect, useState } from "react";

/**
 * When the ask bar may say "may be out of date".
 *
 * The mark is a claim that the bar's data is old, so it needs a real not-live
 * state, not the moment before the first live frame: `turnActionsReady` is also
 * false on every cold mount, a hydrated disk frame and while the snapshot is
 * awaited, and all three end within a second or two on a healthy relay. Only a
 * conversation that is still not live after this grace is "stale"; it clears the
 * instant it is live again. An unfocused screen is not judged (`notLive` is the
 * caller's, already focus-gated).
 */
export const ASK_BAR_STALE_GRACE_MS = 6_000;

export const useAskBarStale = (
	notLive: boolean,
	graceMs: number = ASK_BAR_STALE_GRACE_MS,
): boolean => {
	const [stale, setStale] = useState(false);
	useEffect(() => {
		if (!notLive) {
			setStale(false);
			return;
		}
		const timer = setTimeout(() => setStale(true), graceMs);
		return () => clearTimeout(timer);
	}, [notLive, graceMs]);
	return stale;
};
