/**
 * `@types/react-dom` is not a dependency of this repository. Declare only the
 * React DOM APIs the mounted Node fixtures use rather than adding that dependency.
 * `createPortal` lets the Commands fixture count actual portal children without
 * importing the browser-only parts of the RN Web Modal.
 *
 * `flushSync` is the transcript fold test's (`transcript-fold-state.test.ts`): it
 * reads the FIRST committed frame of a render — layout effects applied, passive
 * effects still queued — which is the frame a find landing must already be open on.
 */
declare module "react-dom/client" {
	export function createRoot(container: Element | DocumentFragment): {
		render(node: unknown): void;
		unmount(): void;
	};
}
declare module "react-dom" {
	export function createPortal(
		children: import("react").ReactNode,
		container: Element | DocumentFragment,
	): import("react").ReactPortal;
	export function flushSync<R>(callback: () => R): R;
}
