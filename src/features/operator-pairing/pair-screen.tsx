import { useFocusEffect, useRouter } from "expo-router";
import { useCallback } from "react";
import { BackHandler, Text, View } from "react-native";
import { leaveScreen } from "@/features/auth/leave-screen";
import { type NoParamKey, t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { BackButton } from "@/ui/components/back-button";
import { Button } from "@/ui/components/button";
import { CommandBlock } from "@/ui/components/command-block";
import { Input } from "@/ui/components/input";
import { Screen } from "@/ui/components/screen";
import {
	type PairingScreenState,
	useOperatorPairing,
} from "./use-operator-pairing";

const STATUS_COPY: Record<PairingScreenState["kind"], NoParamKey> = {
	hydrating: "mobile.operator_pairing.hydrating",
	unpaired: "mobile.operator_pairing.unpaired_status",
	unsupported: "mobile.operator_pairing.unsupported_status",
	claiming: "mobile.operator_pairing.claiming_status",
	pending: "mobile.operator_pairing.pending_status",
	ready: "mobile.operator_pairing.ready_status",
	"authority-not-ready": "mobile.operator_pairing.authority_not_ready_status",
};

export default function OperatorPairScreen() {
	const router = useRouter();
	const pairing = useOperatorPairing();
	const { state } = pairing;
	const leave = useCallback(() => leaveScreen(router), [router]);

	useFocusEffect(
		useCallback(() => {
			const subscription = BackHandler.addEventListener(
				"hardwareBackPress",
				() => {
					leave();
					return true;
				},
			);
			return () => subscription.remove();
		}, [leave]),
	);

	const showInputs =
		state.kind === "unpaired" ||
		state.kind === "claiming" ||
		state.kind === "pending";
	const inputsDisabled = state.kind !== "unpaired";
	const showStatusAction =
		state.kind === "pending" ||
		state.kind === "ready" ||
		state.kind === "authority-not-ready";

	return (
		<Screen
			title={t("mobile.operator_pairing.title")}
			headerLeading={<BackButton onPress={leave} testID={CONTROL.pairBack} />}
			testID={SURFACE.pairScreen}
		>
			<View className="gap-4 pb-6">
				<Text className="text-body-sm text-ink-muted">
					{t("mobile.operator_pairing.intro")}
				</Text>
				<CommandBlock
					id="operator-pair"
					label={t("mobile.operator_pairing.command_label")}
					command="lop pair"
					note={t("mobile.operator_pairing.command_note")}
				/>

				{state.kind === "unsupported" ? (
					<Alert severity="warning">
						{t("mobile.operator_pairing.unsupported")}
					</Alert>
				) : null}

				{showInputs ? (
					<>
						<Input
							label={t("mobile.operator_pairing.code_label")}
							value={pairing.code}
							onChangeText={pairing.setCode}
							placeholder={t("mobile.operator_pairing.code_placeholder")}
							autoCapitalize="none"
							noAutofill
							mono
							direction="ltr"
							disabled={inputsDisabled}
							testID={CONTROL.pairCode}
						/>
						<Input
							label={t("mobile.operator_pairing.name_label")}
							value={pairing.name}
							onChangeText={pairing.setName}
							placeholder={t("mobile.operator_pairing.name_placeholder")}
							disabled={inputsDisabled}
							maxLength={64}
							testID={CONTROL.pairName}
						/>
					</>
				) : null}

				<Text
					className="text-body-sm text-ink"
					accessibilityLiveRegion="polite"
					testID={SURFACE.pairStatus}
				>
					{t(STATUS_COPY[state.kind])}
				</Text>
				{state.kind === "ready" ? (
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.operator_pairing.ready_detail", {
							name: state.name ?? t("mobile.operator_pairing.default_name"),
						})}
					</Text>
				) : null}
				{state.kind === "authority-not-ready" ? (
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.operator_pairing.authority_detail")}
					</Text>
				) : null}

				{state.kind === "unpaired" || state.kind === "claiming" ? (
					<Button
						label={t("mobile.operator_pairing.claim")}
						onPress={() => void pairing.claim()}
						loading={state.kind === "claiming"}
						disabled={pairing.code.trim().length === 0}
						testID={CONTROL.pairClaim}
					/>
				) : null}
				{showStatusAction ? (
					<Button
						label={t("mobile.operator_pairing.check_status")}
						onPress={() => void pairing.checkStatus()}
						loading={pairing.checking}
						variant="outline"
						testID={CONTROL.pairCheckStatus}
					/>
				) : null}

				{pairing.error ? (
					<Alert severity="error" testID={SURFACE.pairError}>
						{pairing.error}
					</Alert>
				) : null}
			</View>
		</Screen>
	);
}
