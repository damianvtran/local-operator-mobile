import { useEffect, useState } from "react";
import { AccessibilityInfo, Text, View } from "react-native";
import {
	TunnelStepUpError,
	type TunnelStepUpSecret,
} from "@/connection/tunnel-step-up";
import { t } from "@/i18n";
import { CONTROL, REGION, SURFACE } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { Input } from "@/ui/components/input";
import { Sheet } from "@/ui/components/sheet";
import { useComposedDir } from "@/ui/direction";
import { type StepUpPrompt, useConnection } from "./connection-provider";
import { stepUpErrorSentence } from "./step-up-copy";

const SIX_DIGITS = /^\d{6}$/;
const NON_DIGITS = /\D/g;

type Method = "totp" | "recovery";

/**
 * The "Confirm it's you" sheet for a tunnel mint's `401 stepup_required`.
 *
 * Root-mounted (beside the ask banner), so it opens IN PLACE over whichever
 * screen raised the refusal: a conversation keeps its draft and the reader
 * returns to the same screen once the route reconnects. A dismissed sheet is
 * reopened by the refusal's "Confirm it's you" button.
 *
 * One submission per tap and no automatic resubmission: ten wrong codes in a
 * row end the reader's Radient sign-in, so the sheet never spends one for them.
 */
export function StepUpSheet() {
	const { stepUp, submitStepUp, dismissStepUp, refusal } = useConnection();
	return (
		<StepUpSheetView
			prompt={stepUp}
			subject={refusal?.subject ?? null}
			onSubmit={submitStepUp}
			onClose={dismissStepUp}
		/>
	);
}

/** The sheet itself, without the connection: what it shows is decided by the
 *  prompt and the outcome of `onSubmit` alone. */
export function StepUpSheetView({
	prompt: stepUp,
	subject: suppliedSubject,
	onSubmit: submitStepUp,
	onClose: dismissStepUp,
}: {
	prompt: StepUpPrompt | null;
	subject: string | null;
	onSubmit: (secret: TunnelStepUpSecret) => Promise<void>;
	onClose: () => void;
}) {
	const composedDir = useComposedDir();
	const [method, setMethod] = useState<Method>("totp");
	const [value, setValue] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	/* A lock is honoured locally: no submission until the server's wait ends. */
	const [lockedUntil, setLockedUntil] = useState<number | null>(null);
	const visible = stepUp?.open === true;

	/* When the server's wait ends, the lock sentence is no longer true: clear it
	 *  with the lock, so the field and Confirm come back together. */
	useEffect(() => {
		if (lockedUntil === null) return;
		const timer = setTimeout(
			() => {
				setLockedUntil(null);
				setError(null);
			},
			Math.max(0, lockedUntil - Date.now()),
		);
		return () => clearTimeout(timer);
	}, [lockedUntil]);

	/* iOS VoiceOver ignores `accessibilityLiveRegion`; announce the refusal so a
	 *  reader who cannot see the field turn red still hears why. */
	useEffect(() => {
		if (error) AccessibilityInfo.announceForAccessibility(error);
	}, [error]);

	/* A new prompt starts clean: neither the last code nor its error carries
	 *  into a different refusal. */
	useEffect(() => {
		if (stepUp === null) {
			setValue("");
			setError(null);
			setMethod("totp");
			setBusy(false);
		}
	}, [stepUp]);

	const recoveryAllowed =
		stepUp === null ||
		stepUp.challenge.methods.length === 0 ||
		stepUp.challenge.methods.includes("recovery_code");
	const ready =
		method === "totp" ? SIX_DIGITS.test(value) : value.trim().length > 0;
	const locked = lockedUntil !== null;
	const canSubmit = ready && !busy && !locked;

	const submit = async () => {
		if (!canSubmit) return;
		setBusy(true);
		setError(null);
		try {
			await submitStepUp(
				method === "totp" ? { code: value } : { recoveryCode: value },
			);
		} catch (failure) {
			const now = Date.now();
			setError(stepUpErrorSentence(failure));
			if (
				failure instanceof TunnelStepUpError &&
				failure.failure === "locked" &&
				failure.retryAfterMs !== undefined
			)
				setLockedUntil(now + failure.retryAfterMs);
			/* A refused code is spent or wrong either way: clear it so the next
			 *  attempt is a deliberate new entry, not a resubmission. */
			if (
				failure instanceof TunnelStepUpError &&
				failure.failure === "invalid-code"
			)
				setValue("");
		} finally {
			setBusy(false);
		}
	};

	const subject = suppliedSubject ?? t("mobile.computers.your_computer");
	return (
		<Sheet
			visible={visible}
			onClose={dismissStepUp}
			title={t("mobile.signin.stepup.title")}
			titleDir={composedDir}
			titleLines={2}
			returnFocusTestID={CONTROL.refusalConfirmIdentity}
			testID={SURFACE.stepUpSheet}
			footer={
				/* Pinned outside the scroll region (`Sheet`'s three-region rule): the
				 * refusal and Confirm stay above the keyboard on a short phone,
				 * where the body scrolls under them. */
				<View className="gap-2">
					{method === "recovery" ? (
						<Alert
							severity="warning"
							bodyDir={composedDir}
							testID={REGION.stepUpRecoveryWarning}
						>
							{t("mobile.signin.stepup.recovery_warning")}
						</Alert>
					) : null}
					{error ? (
						<Alert
							severity="error"
							bodyDir={composedDir}
							testID={REGION.stepUpError}
						>
							{error}
						</Alert>
					) : null}
					<Button
						testID={CONTROL.stepUpSubmit}
						label={t("mobile.signin.stepup.submit")}
						labelDir={composedDir}
						disabled={!canSubmit}
						loading={busy}
						onPress={() => void submit()}
					/>
				</View>
			}
		>
			<View className="gap-3">
				<Text {...composedDir} className="text-body text-ink">
					{method === "totp"
						? t("mobile.signin.stepup.body", { computer: subject })
						: t("mobile.signin.stepup.recovery_body")}
				</Text>
				<Input
					key={method}
					testID={CONTROL.stepUpCode}
					label={t(
						method === "totp"
							? "mobile.signin.stepup.code_label"
							: "mobile.signin.stepup.recovery_label",
					)}
					value={value}
					onChangeText={(next) =>
						setValue(method === "totp" ? next.replace(NON_DIGITS, "") : next)
					}
					oneTimeCode={method === "totp"}
					maxLength={method === "totp" ? 6 : 64}
					autoCapitalize="none"
					autoFocus
					mono
					direction="ltr"
					invalid={error !== null}
					disabled={busy || locked}
					returnKeyType="done"
					onSubmitEditing={() => void submit()}
				/>
				{recoveryAllowed ? (
					<Button
						testID={CONTROL.stepUpToggleMethod}
						variant="quiet"
						label={t(
							method === "totp"
								? "mobile.signin.stepup.use_recovery"
								: "mobile.signin.stepup.use_code",
						)}
						labelDir={composedDir}
						disabled={busy}
						onPress={() => {
							setMethod((current) =>
								current === "totp" ? "recovery" : "totp",
							);
							setValue("");
							/* A lock outlives the switch; only a code's own error clears. */
							if (!locked) setError(null);
						}}
					/>
				) : null}
			</View>
		</Sheet>
	);
}
