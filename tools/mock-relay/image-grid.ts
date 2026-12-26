/**
 * Deterministic `image_grid` fixture for both the mock relay (`image-grid`
 * scenario) and the isolated Expo web visual fixture (`image-grid-entry.tsx`).
 *
 * The PNGs are encoded in pure TypeScript (uncompressed zlib blocks + CRC32 +
 * Adler32) so the exact same real, decodable raster bytes exist in Node and in
 * the browser bundle with zero `node:` imports and zero base64 payload tables.
 */
import type { SessionProjection } from "../../docs/relay/types.ts";
import type { InlineImageGrid } from "../../src/features/session/inline-ui-parts.ts";
import type { Json } from "../lib/json.ts";
import type { InlineUiFixture } from "./inline-charts.ts";
import type { ScenarioWorld } from "./scenarios.ts";

export const IMAGE_GRID_WIDTH = 240;
export const IMAGE_GRID_HEIGHT = 180;

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++)
		c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
	let a = 1;
	let b = 0;
	for (let i = 0; i < bytes.length; i++) {
		a = (a + (bytes[i] ?? 0)) % 65521;
		b = (b + a) % 65521;
	}
	return ((b << 16) | a) >>> 0;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const p of parts) total += p.length;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const p of parts) {
		out.set(p, offset);
		offset += p.length;
	}
	return out;
}

function uint32be(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, value, false);
	return out;
}

function uint16le(value: number): Uint8Array {
	const out = new Uint8Array(2);
	new DataView(out.buffer).setUint16(0, value, true);
	return out;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
	const typeBytes = new TextEncoder().encode(type);
	return concat([
		uint32be(data.length),
		typeBytes,
		data,
		uint32be(crc32(concat([typeBytes, data]))),
	]);
}

function encodeRgbPng(
	width: number,
	height: number,
	rgb: Uint8Array,
): Uint8Array {
	const stride = width * 3 + 1;
	const raw = new Uint8Array(stride * height);
	for (let y = 0; y < height; y++) {
		const src = y * width * 3;
		raw.set(rgb.subarray(src, src + width * 3), y * stride + 1);
	}
	// zlib stream with uncompressed DEFLATE blocks (<= 65535 bytes each).
	const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
	for (let offset = 0; offset < raw.length; offset += 65535) {
		const end = Math.min(raw.length, offset + 65535);
		const slice = raw.subarray(offset, end);
		const last = end === raw.length ? 1 : 0;
		blocks.push(
			new Uint8Array([last]),
			uint16le(slice.length),
			uint16le(~slice.length & 0xffff),
			slice,
		);
	}
	blocks.push(uint32be(adler32(raw)));

	const ihdr = new Uint8Array(13);
	const view = new DataView(ihdr.buffer);
	view.setUint32(0, width, false);
	view.setUint32(4, height, false);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 2; // truecolour RGB
	return concat([
		new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		pngChunk("IHDR", ihdr),
		pngChunk("IDAT", concat(blocks)),
		pngChunk("IEND", new Uint8Array(0)),
	]);
}

type Rgb = readonly [number, number, number];

const PALETTES: {
	bg: Rgb;
	bar: Rgb;
	side: Rgb;
	accent: Rgb;
	card: Rgb;
	ink: Rgb;
}[] = [
	{
		bg: [244, 240, 233],
		bar: [226, 217, 204],
		side: [235, 228, 217],
		accent: [194, 65, 12],
		card: [255, 253, 249],
		ink: [124, 45, 18],
	},
	{
		bg: [248, 250, 252],
		bar: [226, 232, 240],
		side: [239, 246, 255],
		accent: [37, 99, 235],
		card: [255, 255, 255],
		ink: [30, 64, 175],
	},
	{
		bg: [250, 245, 240],
		bar: [232, 221, 211],
		side: [243, 233, 222],
		accent: [220, 38, 38],
		card: [255, 251, 245],
		ink: [153, 27, 27],
	},
	{
		bg: [240, 253, 244],
		bar: [209, 250, 229],
		side: [220, 252, 231],
		accent: [22, 163, 74],
		card: [255, 255, 255],
		ink: [22, 101, 52],
	},
	{
		bg: [238, 242, 255],
		bar: [199, 210, 254],
		side: [224, 231, 255],
		accent: [79, 70, 229],
		card: [255, 255, 255],
		ink: [55, 48, 163],
	},
	{
		bg: [255, 251, 235],
		bar: [253, 230, 138],
		side: [254, 243, 199],
		accent: [217, 119, 6],
		card: [255, 255, 255],
		ink: [146, 64, 14],
	},
	{
		bg: [240, 253, 250],
		bar: [153, 246, 228],
		side: [204, 251, 241],
		accent: [13, 148, 136],
		card: [255, 255, 255],
		ink: [17, 94, 89],
	},
];

const setPixel = (
	rgb: Uint8Array,
	width: number,
	height: number,
	x: number,
	y: number,
	color: Rgb,
): void => {
	if (x < 0 || y < 0 || x >= width || y >= height) return;
	const at = (y * width + x) * 3;
	rgb[at] = color[0];
	rgb[at + 1] = color[1];
	rgb[at + 2] = color[2];
};

const fillRect = (
	rgb: Uint8Array,
	width: number,
	height: number,
	x0: number,
	y0: number,
	w: number,
	h: number,
	color: Rgb,
): void => {
	for (let y = y0; y < y0 + h; y++)
		for (let x = x0; x < x0 + w; x++) setPixel(rgb, width, height, x, y, color);
};

/** Paint a stylized settings-window screenshot so tiles visibly differ. */
export function patternPng(variant: number): Uint8Array {
	const palette = PALETTES[variant % PALETTES.length] ?? PALETTES[0];
	if (!palette) throw new Error("palette missing");
	const { bg, bar, side, accent, card, ink } = palette;
	const width = IMAGE_GRID_WIDTH;
	const height = IMAGE_GRID_HEIGHT;
	const rgb = new Uint8Array(width * height * 3);
	fillRect(rgb, width, height, 0, 0, width, height, bg);
	// Window chrome bar with three window dots and a search pill.
	fillRect(rgb, width, height, 0, 0, width, 24, bar);
	for (let i = 0; i < 3; i++)
		fillRect(rgb, width, height, 10 + i * 12, 9, 6, 6, accent);
	fillRect(rgb, width, height, 70, 6, 110, 12, card);
	// Sidebar with nav rows (one active row in accent).
	fillRect(rgb, width, height, 0, 24, 56, height - 24, side);
	for (let i = 0; i < 6; i++) {
		const active = i === variant % 5;
		fillRect(
			rgb,
			width,
			height,
			6,
			36 + i * 20,
			44,
			12,
			active ? accent : card,
		);
	}
	// Heading and subheading bars.
	fillRect(rgb, width, height, 70, 36, 96, 10, ink);
	fillRect(rgb, width, height, 70, 52, 140, 5, side);
	// Two content cards with controls and a small bar sparkline.
	for (let cardIndex = 0; cardIndex < 2; cardIndex++) {
		const x0 = 68 + cardIndex * 86;
		fillRect(rgb, width, height, x0, 68, 78, 96, card);
		fillRect(rgb, width, height, x0 + 8, 78, 44, 6, ink);
		for (let row = 0; row < 4; row++) {
			const barH = 10 + ((variant * 7 + cardIndex * 11 + row * 13) % 26);
			fillRect(
				rgb,
				width,
				height,
				x0 + 10 + row * 15,
				150 - barH,
				9,
				barH,
				row % 2 === 0 ? accent : side,
			);
		}
	}
	return encodeRgbPng(width, height, rgb);
}

export const imageGridPayloads: readonly InlineImageGrid[] = [
	{
		type: "image_grid",
		title: "Settings refresh: before and after",
		columns: 2,
		images: [
			{
				src: "/workspace/artifacts/shots/general-before.png",
				label: "Before · General",
			},
			{
				src: "/workspace/artifacts/shots/general-after.png",
				label: "After · General",
			},
			{
				src: "/workspace/artifacts/shots/appearance-before.png",
				label: "Before · Appearance",
			},
			{
				src: "/workspace/artifacts/shots/appearance-after.png",
				label: "After · Appearance",
			},
			{
				src: "/workspace/artifacts/shots/typography-before.png",
				label: "Before · Typography",
			},
			{
				src: "/workspace/artifacts/shots/typography-after.png",
				label: "After · Typography",
			},
		],
	},
	{
		type: "image_grid",
		title: "Candidate themes (3 columns requested, 5 tiles, 1 missing)",
		columns: 3,
		images: [
			{
				src: "/workspace/artifacts/shots/indigo-sidebar-long.png",
				label:
					"Sidebar navigation before compact mode with a long descriptive caption",
			},
			{ src: "/workspace/artifacts/shots/mobile header candidate.png" },
			{
				src: "/workspace/artifacts/shots/palette-amber.png",
				label: "Warm amber accent palette",
			},
			{
				src: "/workspace/artifacts/shots/palette-emerald.png",
				label: "Emerald accent palette with dark text",
			},
			{
				src: "/workspace/artifacts/shots/missing-capture-404.png",
				label: "Deleted capture (404)",
			},
		],
	},
];

const PNG_VARIANT_FOR_SRC: Record<string, number> = {
	"/workspace/artifacts/shots/general-before.png": 0,
	"/workspace/artifacts/shots/general-after.png": 1,
	"/workspace/artifacts/shots/appearance-before.png": 2,
	"/workspace/artifacts/shots/appearance-after.png": 3,
	"/workspace/artifacts/shots/typography-before.png": 5,
	"/workspace/artifacts/shots/typography-after.png": 6,
	"/workspace/artifacts/shots/indigo-sidebar-long.png": 4,
	"/workspace/artifacts/shots/mobile header candidate.png": 1,
	"/workspace/artifacts/shots/palette-amber.png": 5,
	"/workspace/artifacts/shots/palette-emerald.png": 6,
	// missing-capture-404.png intentionally has NO entry: the route answers 404.
};

export function imageGridByteMap(): Record<string, Uint8Array> {
	return Object.fromEntries(
		Object.entries(PNG_VARIANT_FOR_SRC).map(([src, variant]) => [
			src,
			patternPng(variant),
		]),
	);
}

export const imageGridBasenameOf = (src: string): string =>
	src.split("/").pop() || src;

/** Core's exact fallback Markdown block `F` for one image_grid payload. */
export function imageGridFallbackMarkdown(grid: InlineImageGrid): string {
	return (
		`**${grid.title}**\n\n` +
		grid.images
			.map(
				(item) =>
					`![${item.label ?? imageGridBasenameOf(item.src)}](<${item.src}>)`,
			)
			.join("\n\n")
	);
}

function sidecarForGrids(
	grids: readonly InlineImageGrid[],
	proseBefore: string,
	proseAfter: string,
): {
	text: string;
	widgets: { offset: number; span: number; payload: Json }[];
} {
	const fallbacks = grids.map(imageGridFallbackMarkdown);
	const text = `${proseBefore}\n\n${fallbacks.join("\n\n")}\n\n${proseAfter}`;
	const widgets: { offset: number; span: number; payload: Json }[] = [];
	let cursor = proseBefore.length + 2;
	for (let i = 0; i < grids.length; i++) {
		const fallback = fallbacks[i] ?? "";
		const payload = grids[i];
		if (!payload) continue;
		widgets.push({
			offset: cursor,
			span: fallback.length,
			payload: payload as unknown as Json,
		});
		cursor += fallback.length + 2;
	}
	return { text, widgets };
}

export function sidecarForVisualGrids(grids: readonly InlineImageGrid[]) {
	return {
		version: 1,
		...sidecarForGrids(grids, "Previewing candidates:", "End of comparison."),
	};
}

export function imageGridWorld(seed: SessionProjection): ScenarioWorld {
	const projection = structuredClone(seed);
	projection.conversation_name = "Inline image grid examples";
	const assistant = projection.transcript.find(
		(row) => row.kind === "assistant",
	);
	if (!assistant) throw new Error("Image grid fixture needs an assistant row");

	const first = sidecarForGrids(
		[imageGridPayloads[0] as InlineImageGrid],
		"Here is the side-by-side comparison of the three settings screens before and after the refresh:",
		"Both themes keep the same navigation order; only contrast and accent roles moved.",
	);
	const second = sidecarForGrids(
		[imageGridPayloads[1] as InlineImageGrid],
		"Four candidate palettes plus one capture that was deleted from disk:",
		"Let me know which direction to keep.",
	);

	const messages: Record<string, Json> = {
		"grid-before-after": {
			version: 1,
			text: first.text,
			widgets: first.widgets,
		},
		"grid-candidates": {
			version: 1,
			text: second.text,
			widgets: second.widgets,
		},
	};
	const rows = [
		{ ...assistant, id: "grid-before-after", text: first.text },
		{ ...assistant, id: "grid-candidates", text: second.text },
	];
	projection.transcript = rows as SessionProjection["transcript"];

	const inlineGridUi: InlineUiFixture = {
		sessionId: projection.session_id,
		messages,
	};
	return {
		projections: { [projection.session_id]: projection },
		inlineGridUi,
		inlineImages: imageGridByteMap(),
	};
}
