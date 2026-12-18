import { useEffect, useRef } from "react";

import { useListState } from "@/features/auth/connection-provider";

/**
 * Re-read the inbox when the asks waiting on the reader change (spec §1(c), §2).
 *
 * WHY THE INBOX DID NOT MOVE. "Waiting on you" is the answer of one
 * `GET /api/notifications`, made on mount, on focus and after a write - never
 * when a question was raised or settled while the screen sat open, so the reader
 * pulled to refresh or saw yesterday's list. The list stream already says, per
 * row, how many asks are open (`asks_open`); a change in that is the trigger.
 *
 * The signature is per-row, not the total: one ask answered while another
 * arrives leaves the total unchanged and the list different. The first value is
 * the baseline (the mount read owns it), so this never reads on mount, and the
 * read is silent (no skeleton) and takes a newer ticket than any read in flight
 * (`useNotifications`, rule 1), so a late answer cannot paint over it.
 */
export function useReloadOnWaitingChange(
	reload: (options?: { silent?: boolean }) => void,
): void {
	const signature = useListState((state) =>
		state.sessions
			.filter((row) => (row.asks_open ?? 0) > 0)
			.map((row) => `${row.session_id}:${row.asks_open}`)
			.join(","),
	);
	const seen = useRef(signature);
	useEffect(() => {
		if (seen.current === signature) return;
		seen.current = signature;
		reload({ silent: true });
	}, [signature, reload]);
}
