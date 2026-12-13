import { crc32, deflateSync } from "node:zlib";
import type { PromptImage } from "@/contracts";

/** A decodable 2048 × 1080 RGB PNG just over 6 MiB, without checking in
 *  photo data or depending on a native encoder. Uncompressed DEFLATE keeps
 *  the byte budget deterministic regardless of the synthetic pixel values. */
export function hdPhoto(height = 1080): PromptImage {
	const chunk = (tag: string, data: Buffer) => {
		const bytes = Buffer.alloc(12 + data.length);
		bytes.writeUInt32BE(data.length);
		bytes.write(tag, 4);
		data.copy(bytes, 8);
		bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
		return bytes;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(2048);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = 2;
	const png = Buffer.concat([
		Buffer.from("89504e470d0a1a0a", "hex"),
		chunk("IHDR", header),
		chunk(
			"IDAT",
			deflateSync(Buffer.alloc((1 + 2048 * 3) * height), { level: 0 }),
		),
		chunk("IEND", Buffer.alloc(0)),
	]);
	return { mime_type: "image/png", data_b64: png.toString("base64") };
}
