import { requireOptionalNativeModule } from "expo";

type SendBackground = {
	begin(): string | null;
	end(token: string): void;
};

const noop = () => {};

/** Acquire before the first await: locking the phone can suspend JS mid-send. */
export function beginSendBackgroundTask(): () => void {
	try {
		const native =
			requireOptionalNativeModule<SendBackground>("LopSendBackground");
		if (!native) return noop; // Expo Go or an older binary.
		const token = native.begin();
		if (!token) return noop;

		let released = false;
		return () => {
			if (released) return;
			released = true;
			try {
				native.end(token);
			} catch {
				// Native teardown also ends outstanding tasks. Never mask the send result.
			}
		};
	} catch {
		// Execution time is best-effort, not a prerequisite for sending.
		return noop;
	}
}
