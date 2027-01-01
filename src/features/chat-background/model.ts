import type { ThemeId } from "@/ui/tokens.gen";

// Local Operator Desktop 74ac6a5f, src/shared/backdrops.ts. Keep recipes
// declarative: the same decoder guards both the editor and persisted values.
export type BackdropEffect = {
	type: "rain" | "stars";
	/** Optional #RRGGBB. Omit to follow the current theme accent. */
	color?: string;
	/** 1–100 percent of the renderer's bounded particle budget. */
	density?: number;
	/** 0 (still) to 3 times normal speed. */
	speed?: number;
	/** 8–32 CSS pixels per rain cell, or scale of the star field. */
	size?: number;
	/** Rain only. A short, single-line alphabet, never markup. */
	characters?: string;
};
const hexColor = /^#[0-9a-f]{6}$/i;
const invalidGlyphs = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

const record = (
	value: unknown,
	keys: string[],
): value is Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	!Array.isArray(value) &&
	Object.keys(value).every((key) => keys.includes(key));

const inRange = (value: unknown, min: number, max: number): value is number =>
	typeof value === "number" && value >= min && value <= max;

export function parseBackdropEffect(value: unknown): BackdropEffect | null {
	if (
		!record(value, ["type", "color", "density", "speed", "size", "characters"])
	)
		return null;
	const { type, color, density, speed, size, characters } = value;
	if (type !== "rain" && type !== "stars") return null;
	if (
		color !== undefined &&
		(typeof color !== "string" || !hexColor.test(color))
	)
		return null;
	if (density !== undefined && !inRange(density, 1, 100)) return null;
	if (speed !== undefined && !inRange(speed, 0, 3)) return null;
	if (size !== undefined && !inRange(size, 8, 32)) return null;
	if (
		characters !== undefined &&
		(type !== "rain" ||
			typeof characters !== "string" ||
			characters.length > 128 ||
			!characters.trim() ||
			Array.from(characters).length > 64 ||
			invalidGlyphs.test(characters))
	)
		return null;
	return { type, color, density, speed, size, characters };
}

export type ResolvedEffect = Omit<BackdropEffect, "type"> & {
	type:
		| BackdropEffect["type"]
		| "snow"
		| "leaves"
		| "ocean"
		| "forest"
		| "contours"
		| "hexagons"
		| "outrun"
		| "tron";
};

export type Target = "newChat" | "chat";
export type Scene = ResolvedEffect["type"];

// [scene, welcome visibility, transcript visibility] in desktop percentages.
// Unlisted palettes deliberately stay solid, including High Contrast.
export const THEMES: Partial<
	Record<ThemeId, readonly [Scene, number, number]>
> = {
	localOperatorDark: ["contours", 80, 36],
	localOperatorLight: ["contours", 80, 36],
	radient: ["hexagons", 23, 17],
	outrun: ["outrun", 58, 19],
	tron: ["tron", 76, 17],
	autumn: ["leaves", 74, 23],
	ocean: ["ocean", 81, 30],
	forest: ["forest", 73, 29],
	arctic: ["snow", 74, 54],
	matrix: ["rain", 60, 30],
	palenight: ["stars", 35, 8],
};

export type Media = { file: string; video: boolean; tile?: boolean };
// Native Image repeat uses a static bitmap. Files from an animated-capable
// codec must stay on the motion-aware player, even after a preference edit.
export function canTile(media: Media) {
	return (
		!media.video && (media.file.endsWith(".jpg") || media.file.endsWith(".png"))
	);
}
export type Choice = "theme" | "none" | Scene | "custom" | "media";
export type Background = {
	source: Choice;
	opacity?: number;
	effect?: BackdropEffect;
	media?: Media;
};
export type Backgrounds = Partial<Record<Target, Background>>;
export const DEFAULT: Background = { source: "theme" };
export const SCENES = [
	"contours",
	"hexagons",
	"outrun",
	"tron",
	"forest",
	"ocean",
	"leaves",
	"snow",
	"rain",
	"stars",
] as const satisfies readonly Scene[];

// Never persist or resolve a picker URI. A private cache slot is the only
// resource that can be named, even by a damaged or hand-edited preference.
const MEDIA_FILE = /^[0-9a-f-]{36}\.(img|jpg|png|mp4)$/;
export const isMediaFile = (name: string) => MEDIA_FILE.test(name);
function parseBackground(value: unknown): Background | undefined {
	if (!record(value, ["source", "effect", "media", "opacity"])) return;
	const { source, effect, media, opacity } = value;
	if (opacity !== undefined && !inRange(opacity, 0, 100)) return;
	if (source === "custom") {
		const recipe = parseBackdropEffect(effect);
		return recipe ? { source, effect: recipe, opacity } : undefined;
	}
	if (source === "media") {
		if (
			!record(media, ["file", "video", "tile"]) ||
			(media.tile !== undefined && typeof media.tile !== "boolean") ||
			typeof media.file !== "string" ||
			!isMediaFile(media.file) ||
			media.video !== media.file.endsWith(".mp4")
		)
			return;
		const asset: Media = { file: media.file, video: media.video };
		if (media.tile && canTile(asset)) asset.tile = true;
		return { source, media: asset, opacity };
	}
	if (source === "theme" || source === "none") return { source, opacity };
	const scene = SCENES.find((s) => s === source);
	if (scene) return { source: scene, opacity };
}
export function parseBackgrounds(raw: string | null): Backgrounds {
	if (!raw) return {};
	try {
		const data: unknown = JSON.parse(raw);
		if (record(data, ["newChat", "chat"]))
			return {
				newChat: parseBackground(data.newChat),
				chat: parseBackground(data.chat),
			};
	} catch {
		/* Keep the default pair on a corrupt read. */
	}
	return {};
}

export type Visual = { effect: ResolvedEffect } | { media: Media };
export function resolveBackground(
	value: Background,
	target: Target,
	id: ThemeId,
): { visual: Visual | null; opacity: number } {
	const { source, opacity, media, effect } = value;
	const pair = THEMES[id];
	const scene = source === "theme" ? pair?.[0] : source;
	const index = target === "newChat" ? 1 : 2;
	const fallback =
		Object.values(THEMES).find((p) => p[0] === scene)?.[index] ??
		(target === "newChat" ? 35 : 12);
	const strength = opacity ?? fallback;
	if (!scene || scene === "none") return { visual: null, opacity: 0 };
	if (scene === "media")
		return { visual: media ? { media } : null, opacity: strength };
	if (scene === "custom")
		return { visual: effect ? { effect } : null, opacity: strength };
	return { visual: { effect: { type: scene } }, opacity: strength };
}

const MOVIE_BRAND = /^(isom|iso[2-6]|mp4[12]|avc1|qt {2}|M4V )$/;
const GIF = /^GIF8[79]a/;
const PHOTO_BRAND = /^(heic|heix|mif1|avif)$/;
// APNG requires acTL before the first image data chunk. Inspect only a
// bounded prefix; long metadata or an unknown layout stays motion-aware.
export function imageSuffix(prefix: Uint8Array) {
	if (prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff)
		return ".jpg";
	if (String.fromCharCode(...prefix.subarray(0, 8)) === "\x89PNG\r\n\x1a\n") {
		const view = new DataView(
			prefix.buffer,
			prefix.byteOffset,
			prefix.byteLength,
		);
		for (let i = 8; i + 8 <= prefix.length; i += 12 + view.getUint32(i)) {
			const chunk = String.fromCharCode(...prefix.subarray(i + 4, i + 8));
			if (chunk === "acTL") break;
			if (chunk === "IDAT") return ".png";
		}
	}
	return ".img";
}
export function supportedHeader(bytes: Uint8Array, video: boolean): boolean {
	const tag = String.fromCharCode(...bytes);
	const iso = tag.slice(4, 8) === "ftyp";
	if (video) return iso && MOVIE_BRAND.test(tag.slice(8, 12));
	return (
		tag.startsWith("\xff\xd8\xff") ||
		tag.startsWith("\x89PNG\r\n\x1a\n") ||
		GIF.test(tag) ||
		(tag.startsWith("RIFF") && tag.slice(8, 12) === "WEBP") ||
		(iso && PHOTO_BRAND.test(tag.slice(8, 12)))
	);
}
