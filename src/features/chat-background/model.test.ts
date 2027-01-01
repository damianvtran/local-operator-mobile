import { describe, expect, it } from "vitest";
import { contrastRatio } from "@/ui/chart-palette";
import { THEMES as palettes } from "@/ui/tokens.gen";
import { readableOpacity, visibilityLimit } from "./contrast";
import {
	DEFAULT,
	imageSuffix,
	parseBackdropEffect,
	parseBackgrounds,
	resolveBackground,
	supportedHeader,
	THEMES,
} from "./model";
import { rasterScale } from "./raster";

describe("desktop chat defaults", () => {
	it("keeps the same scene at a fainter intensity; unassigned palettes stay solid", () => {
		const expected = {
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
		expect(THEMES).toEqual(expected);
		for (const palette of palettes) {
			const welcome = resolveBackground(DEFAULT, "newChat", palette.id);
			const active = resolveBackground(DEFAULT, "chat", palette.id);
			const preset = THEMES[palette.id];
			if (!preset) {
				expect(welcome.visual).toBeNull();
				expect(active.visual).toBeNull();
				continue;
			}
			expect(welcome.visual).toEqual({ effect: { type: preset[0] } });
			expect(active.visual).toEqual(welcome.visual);
			expect([welcome.opacity, active.opacity]).toEqual(preset.slice(1));
			const bright = readableOpacity(
				welcome.opacity,
				visibilityLimit(palette, "newChat"),
			);
			const dim = readableOpacity(
				active.opacity,
				visibilityLimit(palette, "chat"),
			);
			expect(dim).toBeGreaterThan(0);
			expect(bright).toBeGreaterThan(dim);
		}
	});
	it("protects reading contrast at every palette's maximum, including black and white media", () => {
		for (const palette of palettes) {
			for (const target of ["newChat", "chat"] as const) {
				const limit = visibilityLimit(palette, target);
				const { colors } = palette;
				const extreme = palette.mode === "dark" ? 255 : 0;
				const alpha = readableOpacity(100, limit);
				const sample =
					"#" +
					[1, 3, 5]
						.map((i) => {
							const v = Number.parseInt(colors.canvas.slice(i, i + 2), 16);
							return Math.round(v + (extreme - v) * alpha)
								.toString(16)
								.padStart(2, "0");
						})
						.join("");
				expect(
					contrastRatio(sample, colors["ink-muted"]),
					palette.id,
				).toBeGreaterThanOrEqual(4.5);
				expect(readableOpacity(0, limit)).toBe(0);
				expect(readableOpacity(95, limit)).toBeLessThan(alpha);
			}
		}
	});
	it("retains independent choices, zero opacity, and a still custom rain recipe", () => {
		const effect = {
			type: "rain",
			characters: "和01",
			speed: 0,
			density: 100,
			size: 8,
			color: "#FfcA60",
		};
		const saved = {
			newChat: { source: "none" },
			chat: { source: "custom", opacity: 0, effect },
		};
		const parsed = parseBackgrounds(JSON.stringify(saved));
		expect(parsed).toEqual(saved);
		expect(
			resolveBackground(parsed.newChat ?? DEFAULT, "newChat", "forest").visual,
		).toBeNull();
		expect(resolveBackground(parsed.chat ?? DEFAULT, "chat", "ocean")).toEqual({
			visual: { effect },
			opacity: 0,
		});
		expect(
			resolveBackground({ source: "stars" }, "chat", "matrix").visual,
		).toEqual({ effect: { type: "stars" } });
	});
	it("rejects malformed, executable, and unbounded recipes on edit and load", () => {
		for (const bad of [
			{ type: "stars", characters: "x" },
			{ type: "rain", color: "url(x)" },
			{ type: "rain", characters: "x\ny" },
			{ type: "rain", characters: "x".repeat(65) },
			{ type: "stars", speed: 4 },
			{ type: "rain", size: 40 },
			{ type: "snow" },
			{ type: "stars", density: Infinity },
			{ type: "rain", script: "ignored" },
		]) {
			expect(parseBackdropEffect(bad)).toBeNull();
			expect(
				parseBackgrounds(
					JSON.stringify({ chat: { source: "custom", effect: bad } }),
				),
			).toEqual({});
		}
		expect(parseBackgrounds("[1")).toEqual({});
	});
	it("never persists arbitrary paths, remote media, or incompatible extensions", () => {
		const file = "27bcb195-5765-4626-be4e-34be41aea430.mp4";
		const media = (file: string, video: boolean) => ({
			chat: { source: "media", media: { file, video } },
		});
		const parse = (name: string, video = true) =>
			parseBackgrounds(JSON.stringify(media(name, video)));
		expect(parse(file)).toEqual(media(file, true));
		for (const invalid of [
			`../${file}`,
			"https://example.org/video.mp4",
			"file:///photo.png",
			`${file}?x`,
		]) {
			expect(parse(invalid)).toEqual({});
		}
		expect(parse(file, false)).toEqual({});
		// Only static formats verified by the picker may bypass GIF autoplay controls.
		for (const extension of ["jpg", "png", "img", "mp4"]) {
			const data = media(file.replace("mp4", extension), extension === "mp4");
			const raw = JSON.stringify({
				chat: { ...data.chat, media: { ...data.chat.media, tile: true } },
			});
			expect(parseBackgrounds(raw).chat?.media?.tile ?? false).toBe(
				extension === "jpg" || extension === "png",
			);
		}
		const bytes = (v: string) => new TextEncoder().encode(v);
		expect(supportedHeader(bytes("GIF89a..."), false)).toBe(true);
		const png = [
			137,
			80,
			78,
			71,
			13,
			10,
			26,
			10,
			0,
			0,
			0,
			13,
			...bytes("IHDR"),
			...new Uint8Array(17),
			0,
			0,
			0,
			8,
		];
		expect(imageSuffix(new Uint8Array([...png, ...bytes("IDAT")]))).toBe(
			".png",
		);
		expect(
			imageSuffix(
				new Uint8Array([
					...png,
					...bytes("acTL"),
					...new Uint8Array(16),
					...bytes("IDAT"),
				]),
			),
		).toBe(".img");
		expect(imageSuffix(new Uint8Array(png))).toBe(".img");
		expect(imageSuffix(bytes("GIF89a..."))).toBe(".img");
		expect(supportedHeader(bytes("....ftypisom"), true)).toBe(true);
		expect(supportedHeader(bytes("#EXTM3U"), true)).toBe(false);
		expect(supportedHeader(bytes("<svg/>"), false)).toBe(false);
	});
});

it("bounds physical texture costs for high density and doubled rain planes", () => {
	for (const [width, height, dpr] of [
		[390, 1496, 3],
		[1200, 3800, 3],
		[2400, 442, 2],
		[320, 144, 2],
	] as const) {
		const ratio = dpr / rasterScale(width, height, dpr);
		expect(
			Math.ceil(width * ratio) * Math.ceil(height * ratio) * 4,
		).toBeLessThan(2 * 1024 * 1024);
		expect(Math.round(Math.max(width, height) * ratio)).toBeLessThanOrEqual(
			2048,
		);
	}
});
