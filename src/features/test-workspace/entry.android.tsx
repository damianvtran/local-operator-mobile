import { fetch as nativeFetch } from "expo/fetch";
import { useFocusEffect, useIsFocused } from "expo-router";
import { LogOut } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, BackHandler, Text, View } from "react-native";
import {
	SafeAreaInsetsContext,
	useSafeAreaInsets,
} from "react-native-safe-area-context";
import {
	useConnection,
	useConnectionState,
} from "@/features/auth/connection-provider";
import { t } from "@/i18n";
import { CONTROL } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { Input } from "@/ui/components/input";
import { ModalCoveredContext } from "@/ui/components/modal-stack-entry";
import { Screen } from "@/ui/components/screen";
import {
	canEnterWorkspace,
	createTestAccess,
	type TestAccess,
	type Workspace,
} from "./access";
import { LiveWorkspace } from "./workspace";

/** Offered only from a blank, idle setup form. No route parameter, intent or
 * saved entry can trigger either credential exchange. An ordinary sign-in or
 * route replacing us always wins, without passing through its sign-out path. */
export function useTestWorkspace(available: boolean) {
	const connection = useConnection();
	const focused = useIsFocused();
	const idle = useConnectionState((state) =>
		canEnterWorkspace(connection, state),
	);
	const eligible = focused && available && idle;
	const [access, setAccess] = useState<TestAccess | null>(null);
	const [failed, setFailed] = useState(false);
	const current = useRef<TestAccess | null>(null);
	const close = useCallback(() => {
		void current.current?.exit();
	}, []);
	useFocusEffect(useCallback(() => close, [close]));
	useEffect(() => {
		if (!eligible) close();
	}, [eligible, close]);
	const start = () => {
		if (!eligible || current.current) return;
		const next = createTestAccess(nativeFetch, (failed) => {
			if (current.current !== next) return;
			current.current = null;
			setAccess(null);
			setFailed(failed);
		});
		current.current = next;
		setAccess(next);
	};
	return {
		entry: eligible ? (
			<View className="gap-2">
				{failed && (
					<Alert severity="error">{t("mobile.test_workspace.ended")}</Alert>
				)}
				<Button
					testID={CONTROL.testWorkspace}
					variant="outline"
					label={t("mobile.test_workspace.title")}
					onPress={start}
				/>
			</View>
		) : null,
		screen:
			eligible && access ? (
				<WorkspaceScreen access={access} close={close} />
			) : null,
	};
}

function WorkspaceScreen({
	access,
	close,
}: {
	access: TestAccess;
	close: () => void;
}) {
	const insets = useSafeAreaInsets();
	const [companion, setCompanion] = useState(true);
	const [workspace, setWorkspace] = useState<Workspace | null>(null);
	const [checking, setChecking] = useState(false);
	useEffect(() => {
		let revision = 0;
		const subscription = AppState.addEventListener("change", (state) => {
			const request = ++revision;
			setChecking(true);
			if (state !== "active") access.suspend();
			else
				void access.foreground().then(() => {
					if (request === revision && access.active()) setChecking(false);
				});
		});
		return () => {
			revision++;
			subscription.remove();
		};
	}, [access]);
	useEffect(() => {
		if (workspace) return;
		const sub = BackHandler.addEventListener("hardwareBackPress", () => {
			close();
			return true;
		});
		return () => sub.remove();
	}, [workspace, close]);
	if (!workspace)
		return (
			<Screen title={t("mobile.test_workspace.title")} rowTitleLines={2}>
				<View className="gap-4 py-4">
					<Text className="text-body text-ink-muted">
						{t("mobile.test_workspace.intro")}
					</Text>
					<SignIn
						key={String(companion)}
						companion={companion}
						checking={checking}
						submit={async (password) => {
							if (companion) {
								await access.companion(password);
								if (access.active()) setCompanion(false);
							} else {
								const data = await access.team(password);
								if (access.active()) setWorkspace(data);
							}
						}}
					/>
					<Button
						testID={CONTROL.testWorkspaceExit}
						label={t("mobile.test_workspace.exit")}
						variant="quiet"
						onPress={close}
					/>
				</View>
			</Screen>
		);
	// The label wraps independently of the exit control (notably ru and vi).
	// This outer strip has already paid the top inset for all stock screens.
	return (
		<View style={{ paddingTop: insets.top }} className="flex-1 bg-canvas">
			<View className="flex-row items-center gap-2 bg-sunken px-4">
				<Text className="min-w-0 flex-1 text-label font-semibold text-ink">
					{t("mobile.test_workspace.title")}
				</Text>
				<IconButton
					icon={(props) => <LogOut {...props} />}
					accessibilityLabel={t("mobile.test_workspace.exit")}
					testID={CONTROL.testWorkspaceExit}
					onPress={close}
				/>
			</View>
			<SafeAreaInsetsContext.Provider value={{ ...insets, top: 0 }}>
				<View
					className="flex-1"
					pointerEvents={checking ? "none" : "auto"}
					importantForAccessibility={checking ? "no-hide-descendants" : "auto"}
				>
					<ModalCoveredContext.Provider value={checking}>
						<LiveWorkspace workspace={workspace} close={close} />
					</ModalCoveredContext.Provider>
					{checking && (
						<View className="absolute inset-0 items-center justify-center bg-canvas">
							<Text className="text-body text-ink">
								{t("mobile.common.loading")}
							</Text>
						</View>
					)}
				</View>
			</SafeAreaInsetsContext.Provider>
		</View>
	);
}

function SignIn({
	companion,
	submit,
	checking,
}: {
	companion: boolean;
	submit: (password: string) => Promise<void>;
	checking: boolean;
}) {
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState(false);
	const send = () => {
		if (!password || busy || checking) return;
		setBusy(true);
		setPassword("");
		// A failure closes this generation and renders the safe error at entry.
		void submit(password).catch(() => undefined);
	};
	return (
		<>
			<Input
				label={t(
					companion
						? "mobile.test_workspace.companion_password"
						: "mobile.test_workspace.bridge_password",
				)}
				value={password}
				onChangeText={setPassword}
				disabled={busy || checking}
				secureTextEntry
				noAutofill
				autoCapitalize="none"
				onSubmitEditing={send}
				returnKeyType="done"
				testID={
					companion ? CONTROL.testCompanionPassword : CONTROL.testBridgePassword
				}
			/>
			<Button
				testID={CONTROL.testWorkspaceConnect}
				label={t(
					companion
						? "mobile.test_workspace.connect"
						: "mobile.test_workspace.enter",
				)}
				disabled={!password || checking}
				loading={busy}
				onPress={send}
			/>
		</>
	);
}
