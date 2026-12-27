/**
 * Pure canonical Home cloud composer gate matrix (RFC §7.3 item 4, L448/L450).
 *
 * Single pure derivation shared by `home.tsx` and unit tests so `authBlocked`,
 * `offline`, `imagesAllowedForTarget`, `cloudTargetReadyLocal` and
 * `localFallbackAtSend` are asserted directly against the production rule.
 */
export interface HomeCloudGateInput {
	cloudTargetIsCloud: boolean;
	cloudAvailable: boolean;
	connected: boolean;
	offline: boolean;
	/** `refusal?.kind ?? null` from `connectionStore` (`sign-in` / `account-mismatch` / other). */
	refusalKind: string | null;
	imageCount: number;
}

export interface HomeCloudGateResult {
	cloudTargetReadyLocal: boolean;
	authBlocked: boolean;
	localFallbackAtSend: boolean;
	imagesAllowedForTarget: boolean;
	canCloudStart: boolean;
}

export function homeCloudSendGates(
	input: HomeCloudGateInput,
): HomeCloudGateResult {
	const {
		cloudTargetIsCloud,
		cloudAvailable,
		connected,
		offline,
		refusalKind,
		imageCount,
	} = input;
	const cloudTargetReadyLocal = cloudTargetIsCloud && cloudAvailable;
	const authBlocked =
		refusalKind === "sign-in" || refusalKind === "account-mismatch";
	const localFallbackAtSend =
		!cloudTargetIsCloud &&
		!connected &&
		!offline &&
		refusalKind === null &&
		cloudAvailable;
	const imagesAllowedForTarget = !(
		(cloudTargetIsCloud || localFallbackAtSend) &&
		imageCount > 0
	);
	const canCloudStart =
		(cloudTargetReadyLocal || localFallbackAtSend) &&
		!authBlocked &&
		!offline &&
		imagesAllowedForTarget;
	return {
		cloudTargetReadyLocal,
		authBlocked,
		localFallbackAtSend,
		imagesAllowedForTarget,
		canCloudStart,
	};
}
