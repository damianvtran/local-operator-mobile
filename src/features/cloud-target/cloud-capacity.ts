import { t } from "@/i18n";

/**
 * Canonical Radient Cloud availability & funding gates (RFC §7.3 item 4).
 *
 * ONE formula shared by `home.tsx`, `welcome.tsx`, `sign-in.tsx`,
 * `account-card.tsx` and `cloud-target.ts` so landing, composer Send and
 * fallback destination choice never disagree:
 *
 * - `cloudAvailable`: `radientSignedIn && capacity.enabled === true`, with an
 *   optimistic `true` ONLY while the capacity read is still pending on a
 *   signed-in Radient session. Never gated on `cloudReady` or `funded`.
 * - `cloudReady` (API reachable + `enabled` + `eligible`) picks the auto-fallback
 *   destination ONLY — it never gates typing or Send.
 * - `canRunCloudCompute = capacity.funded === true`: server `EffectiveFunded()`
 *   is authoritative; free compute hours NEVER bypass `funded`.
 */

const DECIMAL_RATE_RE = /^(\d+)(?:\.(\d+))?$/;

export interface CloudCapacityFacts {
	enabled: boolean;
	eligible: boolean;
	funded: boolean;
	free_hours?: {
		enabled: boolean;
		remaining_seconds: number;
		included_seconds?: number;
		month_utc?: string;
	} | null;
	compute_modes?: ReadonlyArray<{
		id: string;
		price_usd_per_hour?: string | null;
		display_price?: string | null;
		idle_timeout_seconds?: number;
		expected_start_seconds?: number;
	}>;
}

export function canonicalCloudAvailable(input: {
	radientSignedIn: boolean;
	capacity: Pick<CloudCapacityFacts, "enabled"> | null;
	/** True while the first/settling capacity read has not produced an answer. */
	capacityPending: boolean;
}): boolean {
	if (!input.radientSignedIn) return false;
	if (input.capacity !== null) return input.capacity.enabled === true;
	return input.capacityPending;
}

export function canonicalCloudReady(input: {
	capacityApiReachable: boolean;
	capacity: Pick<CloudCapacityFacts, "enabled" | "eligible"> | null;
}): boolean {
	return (
		input.capacityApiReachable &&
		input.capacity !== null &&
		input.capacity.enabled === true &&
		input.capacity.eligible === true
	);
}

export const canonicalCanRunCloudCompute = (
	capacity: Pick<CloudCapacityFacts, "funded"> | null,
): boolean => capacity?.funded === true;

export const canonicalRemainingFreeSeconds = (
	capacity: CloudCapacityFacts | null,
): number => Math.max(0, capacity?.free_hours?.remaining_seconds ?? 0);

export const canonicalFreeHoursEnabled = (
	capacity: CloudCapacityFacts | null,
): boolean => capacity?.free_hours?.enabled === true;

/**
 * Exact 2-decimal hourly display (`$0.04` / `$0.13`) from the server's decimal
 * string without float drift. Returns `null` when the server omitted pricing
 * (caller omits the rate line entirely — never renders `$0.00/hr`).
 */
export function formatHourlyRateFromPrice(
	priceUsdPerHour: string | null | undefined,
	currencyPrefix = "$",
): string | null {
	if (typeof priceUsdPerHour !== "string") return null;
	const match = DECIMAL_RATE_RE.exec(priceUsdPerHour.trim());
	if (!match) return null;
	const whole = match[1];
	const frac = (match[2] ?? "").padEnd(3, "0");
	const tenths = Number(frac[0]);
	const hundredths = Number(frac[1]);
	const thousandths = Number(frac[2]);
	// Round half up on exact decimal digits; never binary float rounding.
	const carry = thousandths >= 5 ? 1 : 0;
	const baseHundredths = Number(whole) * 100 + tenths * 10 + hundredths;
	const rounded = baseHundredths + carry;
	const intPart = Math.floor(rounded / 100);
	const fracPart = String(rounded % 100).padStart(2, "0");
	return `${currencyPrefix}${intPart}.${fracPart}`;
}

/** Rate line for a compute mode from server pricing only (null → omit). */
export function rateLineParams(
	capacity: CloudCapacityFacts | null,
	mode: "cheap" | "fast",
): { rate: string } | null {
	const entry = capacity?.compute_modes?.find((item) => item.id === mode);
	if (!entry) return null;
	const rate = formatHourlyRateFromPrice(
		entry.price_usd_per_hour ?? entry.display_price ?? null,
	);
	return rate === null ? null : { rate };
}

const BARE_REPO_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/;
const TRAILING_SLASH_RE = /\/$/;

export function normalizeCloudRepoUrl(raw: string): string | null {
	const trimmed = raw.trim();
	if (trimmed === "") return null;
	const bare = BARE_REPO_RE.exec(trimmed);
	if (bare) return `https://github.com/${bare[1]}/${bare[2]}`;
	if (!trimmed.startsWith("https://")) return null;
	try {
		const url = new URL(trimmed);
		if (url.username !== "" || url.password !== "") return null;
		if (url.pathname.length < 2 || url.search !== "" || url.hash !== "")
			return null;
		return url.toString().replace(TRAILING_SLASH_RE, "");
	} catch {
		return null;
	}
}

/** Allowance display string for free hours (W2-m1): sub-hour never shows 0 and
 * never hides remaining free time when the spot rate is null. */
export function cloudFreeHoursAllowanceText(
	capacity: CloudCapacityFacts | null,
): string | null {
	const freeSeconds = Math.max(0, capacity?.free_hours?.remaining_seconds ?? 0);
	const cheapRate = rateLineParams(capacity, "cheap");
	if (freeSeconds === 0) {
		return cheapRate === null
			? null
			: t("mobile.cloud_session.allowance.exhausted", { rate: cheapRate.rate });
	}
	if (freeSeconds < 3600) {
		const hours = Math.max(1, Math.ceil(freeSeconds / 3600));
		return cheapRate !== null
			? t("mobile.cloud_session.allowance.mixed", {
					hours,
					rate: cheapRate.rate,
				})
			: t("mobile.cloud_session.allowance.remaining", { hours });
	}
	return t("mobile.cloud_session.allowance.remaining", {
		hours: Math.floor(freeSeconds / 3600),
	});
}
