import { contrastRatio } from "@/ui/chart-palette";
import type { ThemeEntry } from "@/ui/tokens.gen";
import type { Target } from "./model";

// A phone has no safe margins for desktop art: even the brightest neon
// edge (or an all-white video) can pass directly under a glyph. Bound the
// *composited* layer, not individual strokes; crossings can be opaque. The
// welcome lists and the transcript both contain smaller, muted labels.
export function visibilityLimit(theme: ThemeEntry, target: Target) {
	const { canvas, "ink-muted": muted } = theme.colors;
	const rgb = [1, 3, 5].map((i) => Number.parseInt(canvas.slice(i, i + 2), 16));
	const extreme = theme.mode === "dark" ? 255 : 0;
	let lo = 0,
		hi = 255;
	while (lo < hi) {
		const alpha = Math.ceil((lo + hi) / 2);
		const sample =
			"#" +
			rgb
				.map((v) =>
					Math.round(v + ((extreme - v) * alpha) / 255)
						.toString(16)
						.padStart(2, "0"),
				)
				.join("");
		if (contrastRatio(sample, muted) >= 4.5) lo = alpha;
		else hi = alpha - 1;
	}
	// Preserve a distinct welcome / reading contrast even for identical
	// user percentages. Floor the budget before native alpha quantization.
	return (target === "newChat" ? lo : Math.floor(lo * 0.75)) / 255;
}

// Keep low visibility values literal and smoothly compress the upper
// range, so every step still changes the picture even on a light palette.
export function readableOpacity(percent: number, limit: number) {
	const alpha = percent / 100;
	const knee = limit / 2;
	return alpha <= knee ? alpha : knee + ((alpha - knee) * knee) / (1 - knee);
}
