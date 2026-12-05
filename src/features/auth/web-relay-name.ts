import { Platform } from "react-native";

/**
 * Web-only capture display name for a custom relay override (`?lo-relay-name=…`).
 * Kept outside `webRelayOverride()` so `tools/mock-relay/verify.ts` keeps asserting
 * only the required seed parameters (`lo-relay`, `lo-relay-password`, `lo-relay-insecure`).
 * Returns `undefined` on native platforms and whenever the query parameter is absent or
 * blank, so production builds and un-named test runs behave identically to before.
 */
export function webRelayNameOverride(): string | undefined {
	let os: string | undefined;
	try {
		os = Platform?.OS;
	} catch {
		return undefined;
	}
	if (os !== "web" || typeof location === "undefined") {
		return undefined;
	}
	const raw = new URLSearchParams(location.search).get("lo-relay-name");
	const trimmed = raw?.trim();
	return trimmed ? trimmed : undefined;
}
