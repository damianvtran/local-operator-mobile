import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { BackHandler, Text, View } from "react-native";
import { leaveScreen } from "@/features/auth/leave-screen";
import { type NoParamKey, t } from "@/i18n";
import { CONTROL, ROLE, SURFACE } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { BackButton } from "@/ui/components/back-button";
import { Button } from "@/ui/components/button";
import { Screen } from "@/ui/components/screen";
import { LTR_WRITING } from "@/ui/direction";
import { formatCountdown, NOT_SEEN_HINT_MS } from "./pair-flow";
import { groupSas } from "./sas";
import {
	type PairingEndedReason,
	type PairingScreenState,
	useOperatorPairing,
} from "./use-operator-pairing";

const SIMPLE_STATUS_COPY: Partial<
	Record<PairingScreenState["kind"], NoParamKey>
> = {
	hydrating: "mobile.operator_pairing.hydrating",
	checking: "mobile.operator_pairing.checking",
	filing: "mobile.operator_pairing.filing",
	unpaired: "mobile.operator_pairing.unpaired_status",
};

const ENDED_COPY: Record<PairingEndedReason, NoParamKey> = {
	denied: "mobile.operator_pairing.denied",
	expired: "mobile.operator_pairing.expired",
	withdrawn: "mobile.operator_pairing.withdrawn",
	strikes: "mobile.operator_pairing.strikes_exhausted",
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

	const ticking =
		state.kind === "waiting" ||
		(state.kind === "rate-limited" && state.until !== null);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!ticking) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [ticking]);

	const simpleCopy = SIMPLE_STATUS_COPY[state.kind];

	return (
		<Screen
			title={t("mobile.operator_pairing.title")}
			headerLeading={<BackButton onPress={leave} testID={CONTROL.pairBack} />}
			testID={SURFACE.pairScreen}
		>
			<View className="gap-4 pb-6">
				{state.kind === "hydrating" || simpleCopy ? (
					<Text
						className="text-body-sm text-ink"
						accessibilityLiveRegion="polite"
						testID={SURFACE.pairStatus}
					>
						{t(simpleCopy ?? "mobile.operator_pairing.hydrating")}
					</Text>
				) : null}

				{state.kind === "unpaired" ? (
					<>
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.operator_pairing.intro")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.pair_phone")}
							onPress={() => void pairing.start()}
							testID={CONTROL.pairStart}
						/>
					</>
				) : null}

				{state.kind === "unavailable" ? (
					<>
						<Text
							className="text-body-sm text-ink"
							accessibilityLiveRegion="polite"
							testID={SURFACE.pairStatus}
						>
							{t("mobile.operator_pairing.unavailable_body")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.start()}
							variant="outline"
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}

				{state.kind === "computer-unsupported" ? (
					<>
						<Text
							className="text-body-sm text-ink"
							accessibilityLiveRegion="polite"
							testID={SURFACE.pairStatus}
						>
							{t("mobile.operator_pairing.computer_unsupported")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.start()}
							variant="outline"
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}

				{state.kind === "unsupported" ? (
					<>
						<Text
							className="text-body-sm text-ink"
							accessibilityLiveRegion="polite"
							testID={SURFACE.pairStatus}
						>
							{t("mobile.operator_pairing.unsupported_status")}
						</Text>
						<Alert severity="warning">
							{t("mobile.operator_pairing.unsupported")}
						</Alert>
					</>
				) : null}

				{state.kind === "waiting" ? (
					<WaitingStep
						pending={state.pending}
						sas={state.sas}
						reason={state.reason}
						since={state.since}
						now={now}
						cancelNote={pairing.cancelNote}
						onCancel={() => void pairing.cancel(state.pending.requestId, false)}
					/>
				) : null}

				{state.kind === "ended" ? (
					<>
						<Text
							className="text-body-sm text-ink"
							accessibilityLiveRegion="polite"
							testID={SURFACE.pairStatus}
						>
							{t(ENDED_COPY[state.why])}
						</Text>
						<Button
							label={t("mobile.operator_pairing.pair_again")}
							onPress={() => void pairing.start()}
							testID={CONTROL.pairStart}
						/>
					</>
				) : null}

				{state.kind === "busy-same" ? (
					<>
						<Text
							className="text-body-sm text-ink"
							accessibilityLiveRegion="polite"
							testID={SURFACE.pairStatus}
						>
							{t("mobile.operator_pairing.busy_same")}
						</Text>
						{state.resumable ? (
							<Button
								label={t("mobile.operator_pairing.busy_resume")}
								onPress={() => void pairing.continueSaved()}
								testID={CONTROL.pairContinue}
							/>
						) : null}
						<Button
							label={t("mobile.operator_pairing.busy_cancel_earlier")}
							onPress={() => void pairing.cancelEarlier(state.requestId)}
							variant={state.resumable ? "outline" : "primary"}
							testID={CONTROL.pairCancelEarlier}
						/>
						{pairing.cancelNote ? (
							<Text className="text-body-sm text-danger">
								{pairing.cancelNote}
							</Text>
						) : null}
					</>
				) : null}

				{state.kind === "busy-other" ? (
					<>
						<Text
							className="text-body-sm text-ink"
							accessibilityLiveRegion="polite"
							testID={SURFACE.pairStatus}
						>
							{t("mobile.operator_pairing.busy_other")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.start()}
							variant="outline"
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}

				{state.kind === "rate-limited" ? (
					<>
						<RateLimitedLine until={state.until} now={now} />
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.start()}
							variant="outline"
							disabled={state.until !== null && (state.until - now) / 1000 > 0}
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}

				{state.kind === "revoked" ? (
					<>
						<Text
							className="text-body-sm text-ink"
							accessibilityLiveRegion="polite"
							testID={SURFACE.pairStatus}
						>
							{t("mobile.operator_pairing.revoked")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.pair_again")}
							onPress={() => void pairing.start()}
							testID={CONTROL.pairStart}
						/>
					</>
				) : null}

				{state.kind === "ready" || state.kind === "authority-not-ready" ? (
					<>
						<Text
							className="text-body-sm text-ink"
							accessibilityLiveRegion="polite"
							testID={SURFACE.pairStatus}
						>
							{t(
								state.kind === "ready"
									? "mobile.operator_pairing.ready_status"
									: "mobile.operator_pairing.authority_not_ready_status",
							)}
						</Text>
						<Text className="text-body-sm text-ink-muted">
							{state.kind === "ready"
								? t("mobile.operator_pairing.ready_detail", {
										name:
											state.name ?? t("mobile.operator_pairing.default_name"),
									})
								: t("mobile.operator_pairing.authority_detail")}
						</Text>
						<Button
							label={t("mobile.operator_pairing.check_status")}
							onPress={() => void pairing.checkStatus()}
							loading={pairing.checking}
							variant="outline"
							testID={CONTROL.pairCheckStatus}
						/>
					</>
				) : null}

				{state.kind === "error" ? (
					<>
						<Alert severity="error" testID={SURFACE.pairError}>
							{"key" in state.error ? t(state.error.key) : state.error.detail}
						</Alert>
						{state.code ? (
							<Text className="font-mono text-meta text-ink-muted">
								{t("mobile.operator_pairing.error_code", { code: state.code })}
							</Text>
						) : null}
						<Button
							label={t("mobile.operator_pairing.retry")}
							onPress={() => void pairing.retry()}
							variant="outline"
							testID={CONTROL.pairRetry}
						/>
					</>
				) : null}
			</View>
		</Screen>
	);
}

function WaitingStep(input: {
	pending: { requestId: string; mode: "confirm" | "code"; expiresAt: number };
	sas: string;
	reason: string;
	since: number;
	now: number;
	cancelNote: string | null;
	onCancel: () => void;
}) {
	const confirming =
		input.reason === "signing" || input.reason === "admin_prompt_open";
	const remaining = input.pending.expiresAt
		? input.pending.expiresAt - input.now / 1000
		: 0;
	return (
		<>
			<Text className="text-heading text-ink" accessibilityRole={ROLE.header}>
				{t("mobile.operator_pairing.waiting_title")}
			</Text>
			<Text
				className="rounded-sm bg-sunken px-3 py-2 text-center font-mono text-display tracking-widest tabular-nums text-ink"
				style={LTR_WRITING}
				accessibilityLabel={t("mobile.operator_pairing.sas_aria", {
					digits: input.sas.split("").join(" "),
				})}
				accessibilityLiveRegion="polite"
				testID={SURFACE.pairSas}
			>
				{groupSas(input.sas)}
			</Text>
			{confirming ? (
				<Text
					className="text-body-sm text-ink"
					accessibilityLiveRegion="polite"
					testID={SURFACE.pairStatus}
				>
					{t("mobile.operator_pairing.signing")}
				</Text>
			) : (
				<>
					{input.reason === "failed_retryable" ? (
						<Text className="text-body-sm text-danger">
							{t("mobile.operator_pairing.failed_retryable")}
						</Text>
					) : null}
					<Text
						className="text-body-sm text-ink"
						accessibilityLiveRegion="polite"
						testID={SURFACE.pairStatus}
					>
						{input.pending.mode === "confirm"
							? t("mobile.operator_pairing.waiting_confirm_body")
							: t("mobile.operator_pairing.waiting_code_body")}
					</Text>
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.operator_pairing.waiting_password")}
					</Text>
					{remaining > 0 ? (
						<Text className="text-meta tabular-nums text-ink-muted">
							{t("mobile.operator_pairing.waiting_expires", {
								countdown: formatCountdown(remaining),
							})}
						</Text>
					) : null}
					{input.now - input.since >= NOT_SEEN_HINT_MS ? (
						<Text className="text-meta text-ink-muted">
							{t("mobile.operator_pairing.waiting_not_seen")}
						</Text>
					) : null}
				</>
			)}
			{input.cancelNote ? (
				<Text className="text-body-sm text-danger">{input.cancelNote}</Text>
			) : null}
			<Button
				label={t("mobile.operator_pairing.cancel")}
				onPress={input.onCancel}
				variant="outline"
				testID={CONTROL.pairCancel}
			/>
		</>
	);
}

function RateLimitedLine(input: { until: number | null; now: number }) {
	const remaining =
		input.until === null ? null : (input.until - input.now) / 1000;
	const text =
		input.until === null
			? t("mobile.operator_pairing.rate_limited_later")
			: remaining !== null && remaining <= 0
				? t("mobile.operator_pairing.rate_limited_over")
				: t("mobile.operator_pairing.rate_limited", {
						countdown: formatCountdown(remaining ?? 0),
					});
	return (
		<Text
			className="text-body-sm tabular-nums text-ink"
			accessibilityLiveRegion="polite"
			testID={SURFACE.pairStatus}
		>
			{text}
		</Text>
	);
}
