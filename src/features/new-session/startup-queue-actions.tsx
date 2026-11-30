import { View } from "react-native";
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
			{snapshot.queue.length > 0 &&
			(snapshot.phase === "blocked" ||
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
