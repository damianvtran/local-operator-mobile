import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Portals web overlay content directly into `document.body`.
 *
 * Viewport-fixed overlays (`position: "fixed"`) rendered inline inside a screen
 * subtree are trapped whenever an ancestor carries a CSS `transform` (for
 * example React Navigation's nested route container on `/notifications/[id]`),
 * shifting coordinates off-anchor and painting sibling cards above the overlay.
 * Portalling to `document.body` escapes every ancestor stacking context while
 * falling back to inline rendering when `document.body` is unavailable (SSR).
 */
export function renderWebPortal(node: ReactNode): ReactNode {
	if (typeof document !== "undefined" && document.body) {
		return createPortal(node, document.body);
	}
	return node;
}
