export const PAIRING_POLL_INTERVAL_MS = 1500;
export const PAIRING_POLL_TIMEOUT_MS = 10 * 60 * 1000;

/** One foreground-only polling loop with one request in flight. The callback
 * owns error presentation and must fence its own late result with the same
 * active/generation predicate; stopping this timer cannot cancel fetch. */
export function createPairingPoller(input: {
	deadline: number;
	isActive: () => boolean;
	onPoll: () => Promise<void>;
	onDeadline: () => void;
	now?: () => number;
	intervalMs?: number;
}) {
	const now = input.now ?? Date.now;
	const intervalMs = input.intervalMs ?? PAIRING_POLL_INTERVAL_MS;
	let timer: ReturnType<typeof setInterval> | null = null;
	let running = false;
	let inFlight = false;
	let generation = 0;

	async function check(manual = false): Promise<void> {
		if (inFlight || (!manual && (!running || !input.isActive()))) return;
		if (!manual && now() >= input.deadline) {
			stop();
			input.onDeadline();
			return;
		}
		inFlight = true;
		try {
			await input.onPoll();
		} finally {
			inFlight = false;
		}
	}

	function stop(): void {
		running = false;
		generation += 1;
		if (timer !== null) clearInterval(timer);
		timer = null;
	}

	function start(): void {
		if (running) return;
		running = true;
		const own = ++generation;
		timer = setInterval(() => {
			if (running && own === generation) void check();
		}, intervalMs);
		void check();
	}

	return {
		start,
		stop,
		/** Check Status is an explicit recovery read, so it may follow the
		 * automatic deadline but still shares the same in-flight fence. */
		checkStatus: () => check(true),
		get inFlight() {
			return inFlight;
		},
	};
}
