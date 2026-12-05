import { Text, View } from "react-native";
import {
	type StartupSnapshot,
	startRecoveryAction,
} from "@/features/new-session/startup-coordinator";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { startupQueueState } from "./home-copy";

/** The saved text stays in the optimistic bubbles; this row owns the one
 * explanation and recovery control for a held create, right above the editor.
 * The queue sheet stays secondary. Command-delivery failures still belong to
 * Composer, which owns their separate retry semantics. */
export function StartupPending({
	snapshot,
	onRetry,
	onResume,
	onOpenConversations,
	onViewQueue,
}: {
	snapshot: StartupSnapshot;
	onRetry: () => void;
	onResume: () => void;
	onOpenConversations: () => void;
	onViewQueue: () => void;
}) {
	const action = startRecoveryAction(snapshot);
	const queued = snapshot.queue.length > 0;
	// Moving the last message out stops the work, not the old receipt's
	// binding. Explain the locked selectors without offering an inert action.
	const paused =
		!queued &&
		(snapshot.phase === "starting" ||
			action === "resume" ||
			(action === "retry" && snapshot.phase !== "refused"));
	if (!queued && !paused && action !== "conversations") return null;
	const line = paused
		? t("mobile.home.start.paused_settings")
		: action === null
			? startupQueueState(snapshot.phase, snapshot.sessionId, {
					retrying: snapshot.retrying,
				})
			: snapshot.recovering
				? t("relay.chrome.session.resuming")
				: action === "retry" && snapshot.retrying
					? t("mobile.home.startup_queue.starting_retry")
					: snapshot.error;
	return (
		<View className="px-4 py-2" testID={SURFACE.startupPending}>
			{line !== null ? (
				<Text
					accessibilityLiveRegion="polite"
					className="text-body-sm text-ink-muted"
				>
					{line}
				</Text>
			) : null}
			{action === "retry" && queued ? (
				<Button
					label={t("mobile.composer_input.notice_retry")}
					variant="outline"
					size="sm"
					testID={CONTROL.startupRetry}
					loading={snapshot.retrying}
					onPress={onRetry}
				/>
			) : action === "resume" && queued ? (
				<Button
					label={t("relay.chrome.session.resume")}
					variant="outline"
					size="sm"
					testID={CONTROL.startupResume}
					loading={snapshot.recovering}
					onPress={onResume}
				/>
			) : action === "conversations" ? (
				<Button
					label={t("mobile.chrome.drawer.open")}
					variant="outline"
					size="sm"
					testID={CONTROL.startupCheckConversations}
					onPress={onOpenConversations}
				/>
			) : null}
			{queued ? (
				<Button
					label={t("mobile.home.queue.view")}
					variant="quiet"
					size="sm"
					testID={CONTROL.startupViewQueue}
					onPress={onViewQueue}
				/>
			) : null}
		</View>
	);
}
