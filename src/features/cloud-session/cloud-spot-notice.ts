import { formatHourlyRateFromPrice } from "@/features/cloud-target/cloud-capacity";
import { t } from "@/i18n";

/* Sessions on which the user explicitly tapped `Switch to Faster` — segment
 * switches they asked for must not be relabelled as a spot-capacity fallback. */
const explicitFastSwitchIds = new Set<string>();

export function markExplicitFasterSwitch(sessionId: string): void {
	explicitFastSwitchIds.add(sessionId);
	if (explicitFastSwitchIds.size > 256) {
		const oldest = explicitFastSwitchIds.values().next().value;
		if (oldest !== undefined) explicitFastSwitchIds.delete(oldest);
	}
}

/**
 * Resolve the post-switch Faster billing notice rate (C16 / D4).
 * Returns `null` when no switch happened, the user switched explicitly, or no
 * verified server rate exists — never fabricates a price into `{rate}`.
 */
export function resolveSpotSwitchedNoticeRate(input: {
	sessionId: string;
	requestedComputeMode?: string;
	spotSwitchedParam?: boolean;
	spotFallbackRateParam?: string;
	sessionComputeMode?: string;
	capacityFastRate?: string | null;
	summaryPriceUsdPerHour?: string | null;
}): string | null {
	const paramRate =
		typeof input.spotFallbackRateParam === "string" &&
		input.spotFallbackRateParam.trim() !== ""
			? input.spotFallbackRateParam.trim()
			: null;
	const segmentOnFast =
		input.requestedComputeMode === "cheap" &&
		input.sessionComputeMode === "fast";
	const switched =
		(input.spotSwitchedParam === true || segmentOnFast) &&
		!explicitFastSwitchIds.has(input.sessionId);
	if (!switched) return null;
	const summaryRate = formatHourlyRateFromPrice(
		input.summaryPriceUsdPerHour
			? input.summaryPriceUsdPerHour.replace(/^\$/, "")
			: null,
	);
	return paramRate ?? input.capacityFastRate ?? summaryRate;
}

/**
 * Shared `capacity_unavailable` prompt for Home and `CloudSessionBanner` (C15):
 * `spot.fallback_prompt` with the server Faster `{rate}` only when known;
 * otherwise the rate-free refusal body and NO `Switch to Faster` CTA.
 */
export function spotCapacityUnavailablePrompt(
	fastRate: { rate: string } | null,
	fallbackMessage: string,
): { body: string; showSwitchFast: boolean } {
	if (fastRate !== null) {
		return {
			body: t("mobile.cloud_session.spot.fallback_prompt", {
				rate: fastRate.rate,
			}),
			showSwitchFast: true,
		};
	}
	return { body: fallbackMessage, showSwitchFast: false };
}
