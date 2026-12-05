import { Platform } from "react-native";
import { MAX_DISPLAY_NAME_CHARS } from "@/connection/saved-computers";

/** Removes ASCII control characters (`0x00–0x1F` and `0x7F`) from a query value. */
function stripAsciiControlChars(value: string): string {
	let out = "";
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		if (code >= 0x20 && code !== 0x7f) out += value[i];
	}
	return out;
}

/**
 * Web-only capture display name for a custom relay override (`?lo-relay-name=…`).
 * Kept outside `webRelayOverride()` so `tools/mock-relay/verify.ts` keeps asserting
 * only the required seed parameters (`lo-relay`, `lo-relay-password`, `lo-relay-insecure`).
 * Only honored when `lo-relay` is also non-empty in `location.search`, so a crafted
 * link without a relay override cannot overwrite a saved custom computer's label.
 * Control characters are stripped and the label is clamped to `MAX_DISPLAY_NAME_CHARS`
 * (matching `SavedComputers`) before returning `undefined` when empty.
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
	const params = new URLSearchParams(location.search);
	if (!params.get("lo-relay")?.trim()) {
		return undefined;
	}
	const raw = params.get("lo-relay-name");
	if (!raw) {
		return undefined;
	}
	const cleaned = stripAsciiControlChars(raw)
		.trim()
		.slice(0, MAX_DISPLAY_NAME_CHARS)
		.trim();
	return cleaned ? cleaned : undefined;
}
