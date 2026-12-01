import { Text, View } from "react-native";
import { t } from "@/i18n";
import { CONTROL } from "@/ui/a11y";
import { Button } from "@/ui/components";
import type { useStartup } from "./use-startup";

/** Same explicit recovery on Home and on the exact conversation. Neither
 * restoring nor discarding is an implicit request to start a session. */
export function StartupQueueActions({
	startup,
	close,
}: {
	startup: Pick<
		ReturnType<typeof useStartup>,
		"snapshot" | "retry" | "restoreQueueToDraft" | "discardQueue"
	>;
	close(): void;
}) {
	const { snapshot } = startup;
	return (
		<View className="gap-2">
			{snapshot.queue.map((message) => (
				<View key={message.command_id} className="gap-1 py-1">
					<Text selectable className="text-body text-ink">
						{message.text}
					</Text>
					{message.images?.length ? (
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.session.pending_echo.images", {
								count: message.images.length,
							})}
						</Text>
					) : null}
				</View>
			))}
			{snapshot.error ? (
				<Text
					accessibilityLiveRegion="polite"
					className="text-body-sm text-ink-muted"
				>
					{snapshot.error}
				</Text>
			) : null}
			{snapshot.queue.length > 0 &&
			(snapshot.phase === "blocked" ||
				snapshot.phase === "refused" ||
				(snapshot.startRequest && !snapshot.startConflict)) ? (
				<Button
					label={t(
						snapshot.recoverySessionId
							? "relay.chrome.session.resume"
							: "mobile.session.outbox.retry",
					)}
					variant="quiet"
					testID={
						snapshot.recoverySessionId
							? CONTROL.composerResume
							: CONTROL.composerRetry
					}
					onPress={startup.retry}
				/>
			) : null}
			<Button
				label={t("mobile.home.queue.restore")}
				variant="quiet"
				testID={CONTROL.startupQueueRestore}
				onPress={() => {
					void startup.restoreQueueToDraft().then((done) => {
						if (done) close();
					});
				}}
			/>
			<Button
				label={t("mobile.home.queue.discard")}
				variant="quiet"
				testID={CONTROL.startupQueueDiscard}
				onPress={() => {
					void startup.discardQueue().then((done) => {
						if (done) close();
					});
				}}
			/>
		</View>
	);
}
