import { TunnelStepUpError } from "@/connection/tunnel-step-up";
import { t } from "@/i18n";

/** The sentence for a refused confirmation. Built only from the failure and
 *  the two numbers the server sends; never from its prose. */
export function stepUpErrorSentence(error: unknown): string {
	if (!(error instanceof TunnelStepUpError))
		return t("mobile.signin.stepup.rejected");
	switch (error.failure) {
		case "invalid-code":
			if (error.replayed) return t("mobile.signin.stepup.code_used");
			/* 0 says nothing usable: at zero the sign-in is already revoked and the
			 *  next answer is `reauth_required`, so show the plain warning. */
			return error.attemptsLeft !== undefined && error.attemptsLeft > 0
				? t("mobile.signin.stepup.wrong_code_left", {
						attempts: error.attemptsLeft,
					})
				: t("mobile.signin.stepup.wrong_code");
		case "locked":
			return error.retryAfterMs !== undefined
				? t("mobile.signin.stepup.locked_minutes", {
						minutes: Math.max(1, Math.ceil(error.retryAfterMs / 60_000)),
					})
				: t("mobile.signin.stepup.locked");
		case "network":
			return t("mobile.signin.stepup.network");
		case "unavailable":
			return t("mobile.signin.stepup.unavailable");
		default:
			return t("mobile.signin.stepup.rejected");
	}
}
