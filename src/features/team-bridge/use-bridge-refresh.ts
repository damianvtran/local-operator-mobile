import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";
import { useTeamBridge } from "@/team-bridge/provider";
import { CONVERSATIONS_FRESH_MS } from "@/team-bridge/store";

// Same bounded fallback as the timeline and reply screen. A hub message
// does not ride a computer's relay stream, and OS delivery is best effort.
const POLL_MS = 20_000;

/** One focused reader. A null tenant disables reads (not focus tracking for
 * e.g. the camera). Refs guard read receipts and trailing requests immediately,
 * even if React batches background → active into a single render. */
export function useBridgeRefresh({
	tenantId,
	conversationId,
	rootId,
	visit,
}: {
	tenantId: string | null;
	/** Absent for the directory; null for a draft before creation. */
	conversationId?: string | null;
	rootId?: string;
	/** A tap on an already open route is a fresh visit, not a new screen. */
	visit?: string;
}) {
	const { actions } = useTeamBridge();
	const [focused, setFocused] = useState(false);
	const [active, setActive] = useState(AppState.currentState === "active");
	const focusNow = useRef(false);
	const activeNow = useRef(active);
	const [freshVisit, setFreshVisit] = useState<string>();
	const opened = useRef<string | null>(null);
	useFocusEffect(
		useCallback(() => {
			focusNow.current = true;
			// The directory only consumes store rows. Do not re-render the
			// entire drawer just to publish a focus bit no row reads.
			if (conversationId !== undefined) setFocused(true);
			let stop: (() => void) | undefined;
			const visibility = (state: string) => {
				activeNow.current = state === "active";
				if (conversationId !== undefined) setActive(activeNow.current);
				if (!activeNow.current) {
					stop?.();
					stop = undefined;
					return;
				}
				if (!tenantId || conversationId === null || stop) return;
				let visible = true;
				const current = () => visible && focusNow.current && activeNow.current;
				let revision = 0;
				const refresh = (cause: "open" | "delivery" | "poll") => {
					if (!current()) return;
					// An arrival during a request can retire that request's proof
					// of absence. Only its trailing read can release the anchor.
					const requested = ++revision;
					const onFresh = () => {
						if (current() && requested === revision && visit)
							setFreshVisit(visit);
					};
					const catchUp = cause !== "poll" && current;
					if (!conversationId) {
						// Drawer mounts share the list TTL. A resume or a delivery
						// bypasses that TTL but not the directory TTL or backoff.
						const first = cause === "open" && opened.current !== tenantId;
						opened.current = tenantId;
						void actions.loadOrganization(tenantId, {
							ifStale: first || cause === "poll",
							silent: !first,
							catchUp: !first && catchUp,
						});
					} else if (rootId) {
						void actions.loadReplyThread(
							{ tenantId, conversationId, rootId },
							{ catchUp, onFresh, followTail: true },
						);
					} else {
						void actions.loadThread(tenantId, conversationId, {
							catchUp,
							onFresh,
						});
					}
				};
				const unwatch = actions.watchMessages((push, tapped) => {
					// A tap already wakes its thread via the route visit; it must
					// still refresh a mounted list, even when no badge moved.
					if (tapped && conversationId) return;
					if (
						push.tenantId !== tenantId ||
						(conversationId && push.conversationId !== conversationId) ||
						(rootId && push.threadRootId !== rootId)
					)
						return;
					refresh("delivery");
				});
				const timer = setInterval(
					() => refresh("poll"),
					conversationId ? POLL_MS : CONVERSATIONS_FRESH_MS,
				);
				stop = () => {
					visible = false;
					clearInterval(timer);
					unwatch();
				};
				refresh("open");
			};
			const subscription = AppState.addEventListener("change", visibility);
			visibility(AppState.currentState);
			return () => {
				focusNow.current = false;
				if (conversationId !== undefined) setFocused(false);
				subscription.remove();
				stop?.();
			};
		}, [actions, tenantId, conversationId, rootId, visit]),
	);
	return {
		focused,
		active,
		focusNow,
		activeNow,
		freshTail: freshVisit === visit,
	};
}
