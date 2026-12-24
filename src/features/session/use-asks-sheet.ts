import { useIsFocused } from "expo-router";
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useStore } from "zustand";

import type { PendingAsk } from "@/contracts";
import {
	peekAskOpenRequest,
	subscribeAskOpenRequest,
	takeAskOpenRequest,
} from "@/features/session/ask-open-request";
import { sessions } from "@/features/session/runtime";
import { readEntry } from "@/state";

/**
 * The asks sheet's visibility, for one session screen.
 *
 * THE SHEET OPENS ONLY ON A REQUEST FROM THE READER: the bar, a chip, the More
 * sheet's Questions row, or the arrival banner's Answer / a tapped ask push
 * (`ask-open-request.ts`). It never opens because a conversation was entered or a
 * question arrived (operator ruling 2026-12-17: "show a banner and a count"); the
 * open-on-entry policy that did is deleted.
 *
 * It reads the projection store ITSELF, as `useSessionRuntime` does, for the
 * conversation's own frame rows, which the sheet merges into its aggregate
 * (`drawnRows`) so a short or empty read cannot blank the conversation the reader
 * is in (issue #247).
 */
export interface AsksSheetInput {
	sessionId: string;
	/** The reader can answer through this conversation right now. A request waits
	 *  for it (and expires) rather than raising a sheet of controls that cannot
	 *  send. */
	answerable: boolean;
}

export interface AsksSheetControl {
	visible: boolean;
	/** The ask the sheet opens EXPANDED (a chip's, the banner's, the push's), or
	 *  `null` for the collapsed list a bar press starts from. */
	initialOpenAsk: string | null;
	/** The conversation's own frame rows while the sheet is up, or null when the
	 *  frame does not publish asks (that runtime renders exactly today's view). */
	frameRows: PendingAsk[] | null;
	/** The bar's press. */
	open: () => void;
	/** Every way out of the sheet: Close, the scrim, the platform's back gesture. */
	close: () => void;
	/** Hide the sheet because the reader picked another conversation from inside
	 *  it. */
	leave: () => void;
	/** Open the sheet ON one ask. Takes the BARE `ask_id` (the sheet's rows are
	 *  keyed by it; the inbox's composite `ask:<sid>:<id>` matched nothing, #385). */
	openAt: (askId: string) => void;
}

export const useAsksSheet = ({
	sessionId,
	answerable,
}: AsksSheetInput): AsksSheetControl => {
	const entry = useStore(sessions, () =>
		readEntry(sessions.getState(), sessionId),
	);
	/* The stack keeps this screen MOUNTED under the agent drill-down, so "the screen
	 * exists" is not "the reader is looking at it": a request must not raise a
	 * window-level `Modal` over another route. */
	const screenFocused = useIsFocused();

	/* KEYED BY CONVERSATION, not a bare boolean: were this mounted screen ever
	 * pointed at another conversation, A's sheet must not show over B. */
	const [openFor, setOpenFor] = useState<string | null>(null);
	const [pinned, setPinned] = useState<string | null>(null);
	const visible = openFor === sessionId;

	const openAt = useCallback(
		(askId: string) => {
			setPinned(askId);
			setOpenFor(sessionId);
		},
		[sessionId],
	);

	const open = useCallback(() => {
		/* A bar press names no ask: a pin left by an earlier chip would expand a row
		 * this press did not ask for. */
		setPinned(null);
		setOpenFor(sessionId);
	}, [sessionId]);

	const close = useCallback(() => {
		setPinned(null);
		setOpenFor((current) => (current === sessionId ? null : current));
	}, [sessionId]);

	/* A request made while this screen is up (the banner's Answer on this very
	 * conversation) or before it mounted (a push tap, a banner for another one). */
	const request = useSyncExternalStore(
		subscribeAskOpenRequest,
		peekAskOpenRequest,
		() => null,
	);
	useEffect(() => {
		if (request === null || request.sessionId !== sessionId) return;
		if (!screenFocused || !answerable) return;
		const taken = takeAskOpenRequest(sessionId);
		if (taken === null) return;
		if (taken.askId === null) open();
		else openAt(taken.askId);
	}, [request, sessionId, screenFocused, answerable, open, openAt]);

	/* A session frame re-parses the projection, so the SAME asks arrive as a
	 * fresh array every frame. This hook feeds a memoised sheet: equal content
	 * must keep its identity or every streamed frame re-renders the whole queue.
	 * The JSON key is the value comparison (the rows are a small wire shape);
	 * unlike a shallow compare it still sees a changed answer inside a row. */
	const rawFrameRows = visible ? (entry.projection?.asks ?? null) : null;
	const frameRowsKey =
		rawFrameRows === null ? null : JSON.stringify(rawFrameRows);
	const frameCache = useRef<{
		key: string | null;
		rows: PendingAsk[] | null;
	}>({ key: null, rows: null });
	if (frameCache.current.key !== frameRowsKey) {
		frameCache.current = { key: frameRowsKey, rows: rawFrameRows };
	}
	const frameRows = frameCache.current.rows;

	return {
		visible,
		initialOpenAsk: visible ? pinned : null,
		frameRows,
		open,
		openAt,
		close,
		leave: close,
	};
};
