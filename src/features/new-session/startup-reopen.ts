import { OUTBOX_POLICY } from "@/features/session/outbox";
import type { RelayEndpoints, RelayStream } from "@/relay/endpoints";

/** A Resume ACK only names the booting child. A disk seed can carry a PID
 * before the dial answers; only the exact live projection releases the FIFO. */
export async function waitForLiveSession(
	client: Pick<RelayEndpoints, "sessionStream">,
	sid: string,
	pid: number,
	signal: AbortSignal,
	active: () => boolean,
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
			let seeded = false;
			stream = client.sessionStream(sid, {
				onState: ({ state }) => {
					if (state === "open") seeded = false;
				},
				onFrame: (frame) => {
					if (
						signal.aborted ||
						!active() ||
						frame.kind !== "projection" ||
						frame.data.session_id !== sid
					)
						return;
					const view = frame.data;
					// An ended seed is history, not proof of this child's failure.
					if (view.ended && seeded) resolve(false);
					else if (
						view.pid === pid &&
						view.heartbeat_stale === false &&
						!view.ended &&
						!view.degraded
					)
						resolve(true);
					seeded = true;
				},
				onError: reject,
			});
			stream.connection.start();
		});
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		if (cancel) signal.removeEventListener("abort", cancel);
		stream?.stop();
	}
}
