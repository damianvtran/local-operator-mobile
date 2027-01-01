// Keep each cached native SVG under ~2 MiB of ARGB and inside older
// texture size limits, including two-height loops on high-DPI tablets.
export function rasterScale(w: number, h: number, dpr: number) {
	return Math.max(
		1,
		dpr * Math.sqrt((w * h) / 520000),
		(dpr * Math.max(w, h)) / 2048,
	);
}
