import { useMemo, useState } from "react";
import type { SessionProjection, TranscriptEntry } from "@/contracts";
import { attentionRecord } from "./completion-ack";

type RetryFrame = Pick<
	SessionProjection,
	"attention" | "stop_reason" | "streaming"
> & { transcript: readonly Pick<TranscriptEntry, "id" | "kind">[] };

type Interruption = { token: string | null; work: readonly string[] };

function occurrence(frame: RetryFrame): Interruption {
	const attention = attentionRecord(frame);
	const kind = attention?.kind;
	return {
		token:
			kind === "error" || kind === "interrupted" || kind === "retired"
				? (attention?.completion_token ?? null)
				: null,
		// An older relay may not identify the terminal outcome. Use the accepted
		// live tail, not paged history, and ignore unrelated notices/receipts.
		work: frame.transcript
			.filter(({ kind }) => kind === "user" || kind === "assistant")
			.map(({ id }) => id),
	};
}

function sameInterruption(previous: Interruption, current: Interruption) {
	// A missing signal isn't a new turn. When both frames identify the outcome,
	// its token outranks changes to the bounded transcript window.
	if (previous.token !== null && current.token !== null) {
		return previous.token === current.token;
	}
	// A partial tail can fall back to any previously visible work row, for
	// example just the pinned opening instruction. That isn't new work.
	const lastWork = current.work.at(-1);
	return (
		previous.work.length === 0 ||
		lastWork === undefined ||
		previous.work.includes(lastWork)
	);
}

/** Session-route UI state only; dismissal does not acknowledge or dispatch. */
export function useInterruptedRetry(
	projection: RetryFrame | null,
	ready: boolean,
	aborted: boolean,
) {
	const current = useMemo(
		() =>
			ready && aborted && projection !== null ? occurrence(projection) : null,
		[projection, ready, aborted],
	);
	const [dismissed, setDismissed] = useState<Interruption | null>(null);
	// Only this visit's accepted live projections may advance the occurrence.
	// A blur, dropped SSE or partial frame means “not actionable”, not “new”.
	if (dismissed !== null && ready && projection !== null) {
		if (
			current !== null
				? !sameInterruption(dismissed, current)
				: projection.streaming || projection.stop_reason === "completed"
		) {
			setDismissed(null);
		} else if (current !== null) {
			// An initially partial frame can acquire IDs without reopening the
			// prompt. Remember them across further gaps for the next comparison.
			const token = dismissed.token ?? current.token;
			const newWork = current.work.filter((id) => !dismissed.work.includes(id));
			if (token !== dismissed.token || newWork.length > 0) {
				setDismissed({ token, work: [...dismissed.work, ...newWork] });
			}
		}
	}
	return {
		visible: current !== null && dismissed === null,
		dismiss: () => {
			if (current !== null) setDismissed(current);
		},
	};
}
