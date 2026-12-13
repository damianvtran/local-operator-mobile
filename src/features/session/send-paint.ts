/** Microtasks can still run before React commits the tap. Give a photo row
 * a frame (and return from the frame callback) before serializing any bytes.
 * Background tabs may not receive a frame; they still need to save the draft. */
export function afterPhotoPaint(): Promise<void> {
	if (
		typeof requestAnimationFrame !== "function" ||
		(typeof document !== "undefined" && document.hidden)
	)
		return Promise.resolve();
	return new Promise((resolve) =>
		requestAnimationFrame(() => setTimeout(resolve, 0)),
	);
}
