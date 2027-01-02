/**
 * Conversation-screen wiring for the native open receipt.
 *
 * One hook so the screen cannot forget a stamp: the route mounts and
 * `beginSessionOpenReceipt` starts the open (consuming the row gesture's click
 * stamp within its 5 s window); the stream and transcript stamp parsed/painted
 * through `features/session/open-receipt.ts`; delivery is the one
 * fire-and-forget POST the relay receipts route accepts.
 *
 * Delivery is gated TWICE and both gates are read at post time, not at mount:
 * the relay capability must list the `native` surface (`receiptSurfaceAccepted`),
 * and the route's own endpoints must exist. `openReceipt` itself sends nothing
 * without a verified device credential, so no credential-less open is ever
 * recorded as `relay-web`. Every failure is swallowed: diagnostics never affect
 * paint or navigation.
 */
import { useEffect, useRef } from "react";
import type { RelayEndpoints } from "@/relay";
import {
	beginSessionOpenReceipt,
	endSessionOpenReceipt,
	receiptSurfaceAccepted,
} from "./open-receipt";

export interface SessionOpenReceiptOptions {
	/** The conversation the screen shows, or null when this route must not post
	 *  a relay receipt (cloud routes are served by another backend). */
	sessionId: string | null;
	/** The relay capability block from the list frame (read structurally). */
	capabilities: unknown;
	/** The admitted relay endpoints for the route, resolved at post time. */
	getEndpoints: () => RelayEndpoints | null;
}

export function useSessionOpenReceipt(
	options: SessionOpenReceiptOptions,
): void {
	const capabilitiesRef = useRef(options.capabilities);
	capabilitiesRef.current = options.capabilities;
	const getEndpointsRef = useRef(options.getEndpoints);
	getEndpointsRef.current = options.getEndpoints;
	const sessionId = options.sessionId;
	useEffect(() => {
		if (sessionId === null || sessionId.length === 0) return;
		const attempt = beginSessionOpenReceipt(sessionId, (stamps) => {
			if (!receiptSurfaceAccepted(capabilitiesRef.current)) return;
			const endpoints = getEndpointsRef.current();
			if (endpoints === null) return;
			void endpoints
				.openReceipt({
					stream_id: stamps.streamId,
					session_id: stamps.sessionId,
					click_ms: stamps.clickMs,
					routed_ms: stamps.routedMs,
					parsed_ms: stamps.parsedMs,
					painted_ms: stamps.paintedMs,
				})
				.catch(() => {
					/* Fire-and-forget: never retried, never surfaced. */
				});
		});
		return () => endSessionOpenReceipt(attempt);
	}, [sessionId]);
}
