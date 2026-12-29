// biome-ignore-all lint/performance/noReExportAll: this is a public API barrel for the layer; naming every export twice would be a maintenance cost with no reader benefit.
/**
 * Routes, identity and credentials.
 *
 * The one boundary this directory must not cross: **`storage.ts` is the only
 * module here that touches `expo-secure-store`.** Everything else takes
 * credentials as plain values, which is what makes the OAuth flow, the tunnel
 * session lifecycle and discovery testable in Node — and what keeps a token out of
 * a screen, a log and a screenshot.
 *
 * Nothing under `src/connection/` or `src/relay/` imports from `src/features/` or
 * `app/` (`docs/architecture.md` "Module layout").
 */

import {
	type RouteInvalidCode as BaseInvalidCode,
	validateCustomBaseUrl as validateBase,
} from "./profile";
import { isReservedHost } from "./reserved-origin";

export * from "./client-factory";
export * from "./discovery";
export * from "./loopback";
export * from "./pkce";
export * from "./profile";
export * from "./radient-mfa-copy";
export * from "./radient-oauth";
export * from "./storage";
export * from "./tunnel-session";
export * from "./tunnel-step-up";

// All app paths (test, connect, save and restore) enter through this public
// boundary. Keep the pinned, Node-runnable proof validator platform-independent:
// only *after* its exact decisions may Android refuse the dedicated workspace.
export type RouteInvalidCode = BaseInvalidCode | "reserved-host";
export function validateCustomBaseUrl(
	...args: Parameters<typeof validateBase>
) {
	const result = validateBase(...args);
	if (result.ok && isReservedHost(new URL(result.route.baseUrl).hostname))
		return { ok: false, code: "reserved-host" } as const;
	return result;
}
