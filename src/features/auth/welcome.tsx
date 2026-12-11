import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
	useConnection,
	useConnectionState,
} from "@/features/auth/connection-provider";
import { SignInPanel } from "@/features/auth/sign-in-panel";
import { t } from "@/i18n";
import { TeamBridgeEntry } from "@/team-bridge/navigation";
import { CONTROL, REGION, ROLE, SCREEN } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { PrivacyPolicyLink } from "@/ui/components/privacy-policy-link";
import { Screen } from "@/ui/components/screen";
import { useComposedDir } from "@/ui/direction";
import { signInPresentation } from "./sign-in-presentation";

/**
 * First run (docs/ux/flows.md § 1, F-1).
 *
 * One sentence about what runs where, and two ways in. Deliberately no feature
 * tour: the product reveals itself in the list, and three onboarding panels
 * delay the only thing the reader came for.
 *
 * **The Radient hand-off starts HERE rather than on a screen of its own.** The
 * system browser sheet is presented over this screen and dismissing it returns
 * here with the reader's place kept — which is what `e2e/maestro/flows/01-first-run-sign-in.yaml`
 * asserts by pressing `back` after the hand-off and expecting this screen's
 * second route (`welcome-custom-url`) to still be there. A redirect to a separate
 * sign-in route would make `back` land on a screen the reader never chose.
 * `(auth)/sign-in` still exists as a route: it is where a re-auth lands (C5) and
 * where a reader arriving from a notification is put.
 *
 * The two routes are not equal and are not presented as equal: signing in finds
 * the reader's computers on its own; an address and password is the escape hatch
 * for a machine Radient does not know about (F-3), so it is quieter and below.
 */
export default function Welcome() {
	const router = useRouter();
	/* `Radient …` leads the Urdu label, so `dir="auto"` would resolve it left-to-right
	 * on an RTL page (M3 S1 design D2); the button states the page's base. */
	const composedDir = useComposedDir();
	const {
		signInWithRadient,
		signInState,
		signInDiagnostics,
		restoredAccount,
		busy,
	} = useConnection();
	const routed = useConnectionState((state) => state.route !== null);
	const [initiated, setInitiated] = useState(false);
	const start = () => {
		setInitiated(true);
		void signInWithRadient();
	};
	const presentation = signInPresentation({
		initiated,
		restoredAccount,
		busy,
		routed,
		state: signInState,
	});
	/* Home when the sign-in opened the reader's computer, else Computers. */
	useEffect(() => {
		if (presentation.navigate) router.replace(presentation.destination);
	}, [presentation.navigate, presentation.destination, router]);

	return (
		<Screen brand title="Local Operator" testID={SCREEN.welcome}>
			<View className="flex-1 justify-center gap-6 pb-12">
				<View className="items-center gap-4">
					<Text
						className="text-center text-title text-ink"
						accessibilityRole={ROLE.header}
						testID={REGION.welcomeHeadline}
					>
						{t("mobile.signin.welcome.headline")}
					</Text>
					<Text className="text-center text-body text-ink-muted">
						{t("mobile.signin.welcome.body")}
					</Text>
				</View>

				<TeamBridgeEntry />

				<SignInPanel
					state={presentation.state}
					diagnostics={signInDiagnostics}
					onStart={start}
					onUseAddress={() => undefined}
				/>

				{/* The two routes are hidden once the hand-off is running: offering a
				 * second route mid-flow is how a reader ends up in two of them. */}
				{presentation.state.kind === "idle" ? (
					<View className="gap-3">
						<Button
							label={t("mobile.signin.start")}
							labelDir={composedDir}
							onPress={start}
							loading={busy}
							testID={CONTROL.welcomeConnect}
						/>
						{/* The first-run entry to the self-hosted path. It says what the
						 *  reader gets rather than what they must type: this is the door a
						 *  reader with no Radient account — and no intention of making one —
						 *  has to be able to find from the first screen. */}
						<Button
							label={t("mobile.computers.paths.own_title")}
							onPress={() => router.push("/own-tunnel")}
							variant="quiet"
							testID={CONTROL.welcomeCustomUrl}
						/>
						<View className="items-center">
							<PrivacyPolicyLink testID={CONTROL.welcomePrivacyPolicy} />
						</View>
					</View>
				) : null}
			</View>
		</Screen>
	);
}
