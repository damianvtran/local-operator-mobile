/**
 * Deterministic `CloudError` → mobile copy & remedy mapping (RFC §7.4 L570).
 *
 * NEVER renders raw server `code`, `msg`, `error` or `message`. Each machine
 * `kind`/`code` maps to exactly one verified `refusal.*` key and remedy CTA.
 */

import { CloudError } from "@/connection/cloud-client";
import { RADIENT_CONSOLE_BILLING_URL } from "@/features/auth/refusal";
import { t } from "@/i18n";

export type CloudRemedyKind =
	| "add_credits"
	| "open_billing"
	| "try_again"
	| "sign_in"
	| "none";

export interface CloudRefusalCopy {
	message: string;
	remedy: CloudRemedyKind;
	/** Button label for the remedy, or null when no CTA is offered. */
	remedyLabel: string | null;
	/** URL to open externally for credit/billing remedies. */
	remedyUrl: string | null;
	/** `Retry-After` delay from server headers (ms) when present. */
	retryAfterMs: number | null;
	/** True when the banner/hint is informational-only (e.g. `session_deleting`). */
	silent: boolean;
}

export function cloudRefusalCopy(cause: unknown): CloudRefusalCopy {
	const base = {
		remedyUrl: null as string | null,
		retryAfterMs: cause instanceof CloudError ? cause.retryAfterMs : null,
		silent: false,
	};
	const kind =
		cause instanceof CloudError
			? cause.kind
			: cause !== null &&
					typeof cause === "object" &&
					"code" in cause &&
					typeof (cause as { code?: unknown }).code === "string"
				? String((cause as { code: string }).code)
				: "generic";
	const status =
		cause !== null && typeof cause === "object" && "status" in cause
			? ((cause as { status?: number | null }).status ?? null)
			: cause instanceof CloudError
				? cause.status
				: null;
	const code =
		cause instanceof CloudError
			? cause.code
			: cause !== null &&
					typeof cause === "object" &&
					"code" in cause &&
					typeof (cause as { code?: unknown }).code === "string"
				? (cause as { code: string }).code
				: null;

	// Never let an unknown wire `code` (e.g. "unauthorized" or "payment_required")
	// shadow HTTP status / typed kind: only known machine codes pick a branch,
	// otherwise status/kind decide (401 sign-in, 402 insufficient credits).
	const knownCodes = new Set([
		"insufficient_credits",
		"billing_inactive",
		"billing_exhausted_running",
		"preview_not_enabled",
		"attestation_unavailable",
		"not_configured",
		"capacity_unavailable",
		"admission_unavailable",
		"run_limit",
		"cloud_images_unsupported",
		"session_running",
		"session_deleting",
		"invalid_compute_mode",
		"invalid_size",
		"budget_scope",
		"sign_in",
		"transport",
		"unreachable",
	]);
	const effective =
		code !== null && knownCodes.has(code)
			? code
			: status === 401
				? "sign_in"
				: status === 402
					? "insufficient_credits"
					: kind;

	switch (effective) {
		case "transport":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.unreachable"),
				remedy: "try_again",
				remedyLabel: t("mobile.cloud_session.remedy.try_again"),
			};
		case "unreachable":
			return status === 0 || status === null
				? {
						...base,
						message: t("mobile.cloud_session.refusal.unreachable"),
						remedy: "try_again",
						remedyLabel: t("mobile.cloud_session.remedy.try_again"),
					}
				: {
						...base,
						message: t("mobile.cloud_session.refusal.try_again_later"),
						remedy: "try_again",
						remedyLabel: t("mobile.cloud_session.remedy.try_again"),
					};
		case "insufficient_credits":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.insufficient_credits"),
				remedy: "add_credits",
				remedyLabel: t("mobile.cloud_session.remedy.add_credits"),
				remedyUrl: RADIENT_CONSOLE_BILLING_URL,
			};
		case "billing_inactive":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.billing_inactive"),
				remedy: "open_billing",
				remedyLabel: t("mobile.refusal.action.open_billing"),
				remedyUrl: RADIENT_CONSOLE_BILLING_URL,
			};
		case "billing_exhausted_running":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.billing_exhausted_running"),
				remedy: "add_credits",
				remedyLabel: t("mobile.cloud_session.remedy.add_credits"),
				remedyUrl: RADIENT_CONSOLE_BILLING_URL,
			};
		case "preview_not_enabled":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.preview_not_enabled"),
				remedy: "none",
				remedyLabel: null,
			};
		case "attestation_unavailable":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.attestation_unavailable"),
				remedy: "try_again",
				remedyLabel: t("mobile.cloud_session.remedy.try_again"),
			};
		case "not_configured":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.not_configured"),
				remedy: "try_again",
				remedyLabel: t("mobile.cloud_session.remedy.try_again"),
			};
		case "capacity_unavailable":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.capacity_unavailable"),
				remedy: "try_again",
				remedyLabel: t("mobile.cloud_session.remedy.try_again"),
			};
		case "admission_unavailable":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.try_again_later"),
				remedy: "try_again",
				remedyLabel: t("mobile.cloud_session.remedy.try_again"),
			};
		case "run_limit": {
			// `{limit}` comes from the server only; never guess a plan cap or print
			// "limit of 0 active cloud sessions" when the body omitted `limit`.
			const limit = cause instanceof CloudError ? cause.limit : null;
			if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) {
				return {
					...base,
					message: t("mobile.cloud_session.refusal.run_limit", { limit }),
					remedy: "none",
					remedyLabel: null,
				};
			}
			return {
				...base,
				message: t("mobile.cloud_session.refusal.try_again_later"),
				remedy: "try_again",
				remedyLabel: t("mobile.cloud_session.remedy.try_again"),
			};
		}
		case "cloud_images_unsupported":
			return {
				...base,
				message: t("mobile.cloud_session.images.unsupported"),
				remedy: "none",
				remedyLabel: null,
			};
		case "session_running":
			// `409 session_running` on PATCH compute_mode: silent summary refetch +
			// `compute.next_wake` hint (never raw code, never generic error banner).
			return {
				...base,
				message: t("mobile.cloud_session.compute.next_wake"),
				remedy: "none",
				remedyLabel: null,
			};
		case "session_deleting":
			return {
				...base,
				message: "",
				remedy: "none",
				remedyLabel: null,
				silent: true,
			};
		case "invalid_compute_mode":
		case "invalid_size":
		case "budget_scope":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.budget_scope"),
				remedy: "none",
				remedyLabel: null,
			};
		case "sign_in":
			return {
				...base,
				message: t("mobile.cloud_session.refusal.sign_in"),
				remedy: "sign_in",
				remedyLabel: t("mobile.signin.start"),
			};
		default:
			if (status === 429) {
				return {
					...base,
					message: t("mobile.cloud_session.refusal.try_again_later"),
					remedy: "try_again",
					remedyLabel: t("mobile.cloud_session.remedy.try_again"),
				};
			}
			return {
				...base,
				message: t("mobile.cloud_session.refusal.generic"),
				remedy: "try_again",
				remedyLabel: t("mobile.cloud_session.remedy.try_again"),
			};
	}
}
