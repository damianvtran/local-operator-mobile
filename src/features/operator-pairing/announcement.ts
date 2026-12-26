import { type NoParamKey, t } from "@/i18n";
import type {
	PairingEndedReason,
	PairingScreenState,
} from "./use-operator-pairing";

const SIMPLE_ANNOUNCEMENT: Partial<
	Record<PairingScreenState["kind"], NoParamKey>
> = {
	hydrating: "mobile.operator_pairing.hydrating",
	checking: "mobile.operator_pairing.checking",
	filing: "mobile.operator_pairing.filing",
	unpaired: "mobile.operator_pairing.unpaired_status",
};

const ENDED_ANNOUNCEMENT: Record<PairingEndedReason, NoParamKey> = {
	denied: "mobile.operator_pairing.denied",
	expired: "mobile.operator_pairing.expired",
	withdrawn: "mobile.operator_pairing.withdrawn",
	strikes: "mobile.operator_pairing.strikes_exhausted",
};

/** One sentence for the screen's single persistent polite live region (and the
 * iOS `announceForAccessibility` bridge). Pure and `now`-free except through the
 * caller's minute-bucketed `rateText`, so a per-second visual countdown tick can
 * never produce a new live-region string to speak. */
export function stepAnnouncementText(
	state: PairingScreenState,
	rateText: string,
): string {
	const simple = SIMPLE_ANNOUNCEMENT[state.kind];
	if (simple !== undefined) return t(simple);
	switch (state.kind) {
		case "unavailable":
			return t("mobile.operator_pairing.unavailable_body");
		case "computer-unsupported":
			return t("mobile.operator_pairing.computer_unsupported");
		case "unsupported":
			return t("mobile.operator_pairing.unsupported_status");
		case "waiting":
			if (state.reason === "signing" || state.reason === "admin_prompt_open")
				return t("mobile.operator_pairing.signing");
			if (state.reason === "failed_retryable")
				return t("mobile.operator_pairing.failed_retryable");
			return t("mobile.operator_pairing.sas_aria", {
				digits: state.sas.split("").join(" "),
			});
		case "ended":
			return t(ENDED_ANNOUNCEMENT[state.why]);
		case "busy-same":
			return t("mobile.operator_pairing.busy_same");
		case "busy-other":
			return t("mobile.operator_pairing.busy_other");
		case "rate-limited":
			return state.until === null
				? t("mobile.operator_pairing.rate_limited_later")
				: rateText;
		case "revoked":
			return t("mobile.operator_pairing.revoked");
		case "ready":
			return t("mobile.operator_pairing.ready_status");
		case "authority-not-ready":
			return t("mobile.operator_pairing.authority_not_ready_status");
		case "error":
			return "key" in state.error ? t(state.error.key) : state.error.detail;
		default:
			return t("mobile.operator_pairing.hydrating");
	}
}
