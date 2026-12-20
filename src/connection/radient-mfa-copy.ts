import { t } from "../i18n";
import type { RadientMfaRequirement } from "./radient-oauth";

/**
 * Localized title and body for an org-enforced two-step verification refusal
 * (RFC §8.4 Mobile copy).
 *
 * Resolved at call time (never cached at module load) so a live language frame
 * change immediately renders in the active locale. Falls back to the `_generic`
 * catalogue keys whenever `orgName` is absent or emptied by sanitization.
 */
export function radientMfaCopy(mfa: RadientMfaRequirement): {
	title: string;
	body: string;
} {
	const orgName = mfa.orgName;
	if (mfa.subtype === "mfa_enrollment_required") {
		return {
			title: t("mobile.signin.mfa.enrollment_title"),
			body: orgName
				? t("mobile.signin.mfa.enrollment_body", { org_name: orgName })
				: t("mobile.signin.mfa.enrollment_body_generic"),
		};
	}
	return {
		title: t("mobile.signin.mfa.reauth_title"),
		body: orgName
			? t("mobile.signin.mfa.reauth_body", { org_name: orgName })
			: t("mobile.signin.mfa.reauth_body_generic"),
	};
}
