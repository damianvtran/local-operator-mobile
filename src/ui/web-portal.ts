import type { ReactNode } from "react";

/**
 * Native implementation of the web DOM portal helper.
 *
 * Kept separate from `web-portal.web.ts` so native iOS and Android Metro
 * bundles never import `react-dom`. On native platforms, callers render inline
 * (web-only hover popovers are gated on `Platform.OS === "web"` anyway).
 */
export function renderWebPortal(node: ReactNode): ReactNode {
	return node;
}
