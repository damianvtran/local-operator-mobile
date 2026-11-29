import { OUTBOX_POLICY } from "@/features/session/outbox";
import type { RelayEndpoints, RelayStream } from "@/relay/endpoints";

/** An early `/resume` ACK lets the phone open the exact projection stream.
 * A disk seed can carry a registered pid before its dial has answered; only
 * the live projection's fresh heartbeat can release the queued prompt. Use
 * the stream's own retry/rotation and the outbox's overall window, not another
 * spawn or a new deadline shorter than the relay's resume boot. */
export async function waitForLiveSession(
	client: Pick<RelayEndpoints, "sessionStream">,
	sessionId: string,
	signal: AbortSignal,
): Promise<boolean> {
	if (signal.aborted) return false;
	let stream: RelayStream | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let cancel: (() => void) | undefined;
	try {
		return await new Promise<boolean>((resolve, reject) => {
			cancel = () => resolve(false);
			signal.addEventListener("abort", cancel, { once: true });
			timer = setTimeout(cancel, OUTBOX_POLICY.keepTryingMs);
			let seenSeed = false;
			stream = client.sessionStream(sessionId, {
				onState: ({ state }) => {
					if (state === "open") seenSeed = false;
				},
				onFrame: (frame) => {
					if (
						frame.kind !== "projection" ||
						frame.data.session_id !== sessionId
					)
						return;
					// An initial disk seed may show a death from BEFORE this reopen.
					// It proves nothing about this accepted boot. After the seed, an
					// ended repaint is the relay's failure signal (failed resume wake).
					if (frame.data.ended && seenSeed) resolve(false);
					else if (
						frame.data.pid > 0 &&
						frame.data.heartbeat_stale === false &&
						!frame.data.ended &&
						!frame.data.degraded
					)
						resolve(true);
					seenSeed = true;
				},
				onError: reject,
			});
			stream.connection.start();
		});
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		if (cancel !== undefined) signal.removeEventListener("abort", cancel);
		stream?.stop();
	}
}
