import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { getStartupAuthorization } from "@/connection/startup-authorization";
import type { Capabilities, SessionSummary } from "@/contracts";
import { canPrewarmSession } from "@/features/home/start-targets";
import { isRelayError, type RelayEndpoints } from "@/relay";
import type { DictationPhase } from "@/stt/dictation-machine";

/** The daemon's empty live_state means no owner. Even `idle` (including
 * provisional wakeups), `attached` and `wedged` still have an owner. */
export const coldComposer = (
	ended: boolean,
	row?: Pick<SessionSummary, "running" | "live_state">,
) => ended && !row?.live_state && !row?.running;

// Home and ended conversations share a generic standby per connection.
// No renewal timer: only a new composition can earn the next hint.
const nextHint = new WeakMap<RelayEndpoints, number>();
const COOLDOWN_MS = 30_000;

/** The deferred task cannot see the editor. Even auth lookup and JSON encoding
 * wait until the first edit has had a frame and the frame callback has returned. */
function schedule(client: RelayEndpoints, signal: AbortSignal) {
	const authorization = getStartupAuthorization();
	const current = () =>
		!signal.aborted &&
		AppState.currentState === "active" &&
		authorization !== null &&
		getStartupAuthorization() === authorization &&
		canPrewarmSession(client);
	let task: ReturnType<typeof setTimeout> | undefined;
	const frame = requestAnimationFrame(() => {
		if (signal.aborted) return;
		task = setTimeout(() => {
			if (!current() || Date.now() < (nextHint.get(client) ?? 0)) return;
			nextHint.set(client, Date.now() + COOLDOWN_MS);
			void client
				.warmSession(signal, () => {
					if (!current()) throw new Error("Stale standby hint");
				})
				.catch((error: unknown) => {
					// A relay behind an advertised flag may still lack the endpoint.
					if (
						isRelayError(error) &&
						(error.status === 404 || error.status === 405)
					)
						nextHint.set(client, Number.POSITIVE_INFINITY);
				});
		}, 0);
	});
	signal.addEventListener(
		"abort",
		() => {
			cancelAnimationFrame(frame);
			clearTimeout(task);
		},
		{ once: true },
	);
}

/** Observe committed editor changes only. A restored editor is a baseline, not
 * a gesture. Later edits still count if the first words preceded the live list. */
export function useComposerPrewarm({
	client,
	capabilities,
	eligible,
	editor,
	draftEdited,
	draft,
	imageCount,
	voicePhase,
}: {
	client: RelayEndpoints | null;
	capabilities: Capabilities | null | undefined;
	eligible: boolean;
	/** A stable local identity; null while the draft is being restored. */
	editor: object | null;
	/** Recovery can publish text or images on an already mounted coordinator.
	 * Only a reader edit licenses those changes; recording is independent. */
	draftEdited: boolean;
	draft: string;
	imageCount: number;
	voicePhase: DictationPhase;
}) {
	const recording = voicePhase === "recording";
	const enabled =
		!!client && eligible && capabilities?.session_start?.prewarm === true;
	const authorization = getStartupAuthorization();
	const pending = useRef<AbortController | null>(null);
	useEffect(() => {
		if (!enabled || !authorization) return;
		const visibility = AppState.addEventListener("change", (state) => {
			if (state !== "active") {
				pending.current?.abort();
				pending.current = null;
			}
		});
		return () => {
			visibility.remove();
			pending.current?.abort();
			pending.current = null;
		};
	}, [enabled, authorization]);

	const previous = useRef({ editor, client, draft, imageCount, recording });
	useEffect(() => {
		const before = previous.current;
		previous.current = { editor, client, draft, imageCount, recording };
		if (
			before.editor !== editor ||
			before.client !== client ||
			(!draft && !imageCount && !recording)
		) {
			pending.current?.abort();
			pending.current = null;
			return;
		}
		if (pending.current || !enabled || !client || !authorization || !editor)
			return;
		const contentEdit =
			draftEdited &&
			(imageCount > before.imageCount ||
				(draft !== before.draft && draft.trim() !== ""));
		if (!contentEdit && !(recording && !before.recording)) return;
		if (AppState.currentState !== "active") return;
		pending.current = new AbortController();
		schedule(client, pending.current.signal);
	}, [
		editor,
		client,
		enabled,
		authorization,
		draftEdited,
		draft,
		imageCount,
		recording,
	]);
}
