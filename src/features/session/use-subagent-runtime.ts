import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ChildStatus, ModelEntry, SubagentRow } from "@/contracts";
import type { SessionRuntime } from "@/features/session/use-session";
import { isRelayError } from "@/relay/errors";
import {
	type ChildComposerState,
	childComposerState,
	childEffortRungs,
	childModelSelector,
	childRefreshKey,
} from "./subagent-composer";

/**
 * The LIVE half of a child's page (`docs/SUBAGENT_COMPOSER.md` §6).
 *
 * **No second SSE route.** The page already holds the parent's projection
 * stream (`useSessionRuntime`), and every child row on it carries the §3.5
 * fields: `transcript_seq` moves when the child writes a durable row, `status`
 * when it settles, pauses or resumes. This hook watches THAT row and hands the
 * transcript reader a key (`refreshKey`) that changes exactly then, so the page
 * refetches `loadAgent`/`loadAgentHistory` on the parent's frame instead of on
 * a 1.5 s timer. A relay without `transcript_seq` yields `null`, and the reader
 * keeps its poll — the older relay's only signal.
 *
 * **`child_status` is read on demand, not streamed.** Effort rungs are
 * per-model, so they are not on every frame (§3.5); the hook reads them when the
 * child opens and again after a `child_set_model` ack, which is the one moment
 * the answer can have changed. A failed read degrades the sheets (no rungs), it
 * never fails the page: the row still says what the child is.
 */
export interface SubagentRuntime {
	/** The child's row off the PARENT's SSE frame, or `null` until named. */
	row: SubagentRow | null;
	/** The child's state as the composer needs it (§3.1). */
	state: ChildComposerState;
	/** The on-demand status answer, or `null` before/without one. */
	status: ChildStatus | null;
	/** `null` on a relay without `transcript_seq`: keep polling. */
	refreshKey: string | null;
	/** `provider/model_id` the child runs, for the sheet's ✓. */
	modelSelector: string;
	/** The effort rungs the child's model offers. */
	effortRungs: string[];
	/** `child_set_model` with the pair; the status is re-read after the ack. */
	setModel: (model: ModelEntry) => Promise<void>;
	/** `child_set_model` with the rung alone. */
	setEffort: (effort: string) => Promise<void>;
	/** A refused change's sentence, cleared by the next attempt or `clearError`. */
	settingsError: string | null;
	clearError: () => void;
	/** Whether a `child_set_model` is in flight (the sheet's rows disable). */
	busy: boolean;
	/** Re-read `child_status` now (the page calls it after a resume re-key). */
	refreshStatus: () => void;
}

export function useSubagentRuntime(
	sessionId: string,
	jobId: string,
	runtime: Pick<SessionRuntime, "projection" | "source" | "models">,
	/** Whether the relay offers the ops at all; off, nothing is read. */
	enabled: boolean,
	/** The fetched detail (`useSubagentTranscript`), standing in for the roster
	 *  row until the parent's frame names this child — or when it never will: a
	 *  settled child can drop off a trimmed roster while its detail route still
	 *  answers, and the composer must still read "resume" there, not "live". */
	fallback: SubagentRow | null = null,
): SubagentRuntime {
	const endpoints = runtime.source.endpoints;
	const subagents = runtime.projection?.subagents;
	const row = useMemo(
		() =>
			subagents?.find((candidate) => candidate.job_id === jobId) ?? fallback,
		[subagents, jobId, fallback],
	);
	const [status, setStatus] = useState<ChildStatus | null>(null);
	const [settingsError, setSettingsError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	/* Single-flight and latest-wins, as `use-subagent-transcript.ts`'s detail
	 * read is: a slow answer for a child the page has since left must not land
	 * under the new one. */
	const statusSeq = useRef(0);

	const readStatus = useCallback(() => {
		if (!enabled || endpoints === null) return;
		statusSeq.current += 1;
		const seq = statusSeq.current;
		endpoints
			.childStatus(sessionId, jobId)
			.then((answer) => {
				if (seq !== statusSeq.current) return;
				setStatus(answer);
			})
			.catch(() => {
				/* Degrade, never fail: an old relay answers `unknown op` here and the
				 * row's own words carry the state; the sheets simply offer no rungs. */
				if (seq !== statusSeq.current) return;
				setStatus(null);
			});
	}, [enabled, endpoints, sessionId, jobId]);

	/* A status FLIP on the row (settled → resumed, paused) changes what
	 * `child_status` would answer for `live`/`resumable`; re-read on it so the
	 * composer's note follows the relay, not a stale on-demand answer. Keyed on
	 * the words only, not `transcript_seq`: a new row is not a new state. The
	 * word the LAST read saw is kept in a ref so the opening read and the first
	 * flip effect do not both fire at mount — one page open is one request. */
	const rowWord =
		row === null ? null : `${row.status}:${row.paused === true ? "p" : ""}`;
	const rowWordRef = useRef(rowWord);
	rowWordRef.current = rowWord;
	const readWord = useRef<string | null>(null);

	// Opening read, and a reset when the page re-keys to another child.
	useEffect(() => {
		setStatus(null);
		setSettingsError(null);
		readWord.current = rowWordRef.current;
		readStatus();
		return () => {
			statusSeq.current += 1;
		};
	}, [readStatus]);

	useEffect(() => {
		if (rowWord === null || rowWord === readWord.current) return;
		readWord.current = rowWord;
		readStatus();
	}, [rowWord, readStatus]);

	const change = useCallback(
		async (body: {
			provider?: string;
			model_id?: string;
			effort?: string;
		}): Promise<void> => {
			if (endpoints === null) return;
			setBusy(true);
			setSettingsError(null);
			try {
				await endpoints.command(sessionId, {
					op: "child_set_model",
					job_id: jobId,
					...body,
				});
				readStatus();
			} catch (failure) {
				setSettingsError(
					isRelayError(failure) && failure.displayableMessage
						? failure.displayableMessage
						: (failure as Error).message,
				);
			} finally {
				setBusy(false);
			}
		},
		[endpoints, sessionId, jobId, readStatus],
	);

	const setModel = useCallback(
		(model: ModelEntry) =>
			change({ provider: model.provider, model_id: model.model_id }),
		[change],
	);
	const setEffort = useCallback(
		(effort: string) => change({ effort }),
		[change],
	);

	const state = useMemo(() => childComposerState(row, status), [row, status]);
	const refreshKey = childRefreshKey(row);
	const modelSelector = childModelSelector(status, row);
	const effortRungs = useMemo(
		() => childEffortRungs(status, runtime.models, modelSelector),
		[status, runtime.models, modelSelector],
	);

	return {
		row,
		state,
		status,
		refreshKey,
		modelSelector,
		effortRungs,
		setModel,
		setEffort,
		settingsError,
		clearError: () => setSettingsError(null),
		busy,
		refreshStatus: readStatus,
	};
}
