import type { Capabilities, PromptImage } from "../contracts";
import { DispatchClosedError, isDispatchWithdrawn } from "./command-lifecycle";
import { isRelayError, malformedFrameError, RelayError } from "./errors";
import type { RelayHttpClient } from "./http";
import { IMAGE_CHUNK_BYTES, MAX_PHOTO_BYTES } from "./image-limits";

export function supportsImageUploads(
	capability: Capabilities["image_uploads"],
): boolean {
	return (
		capability?.version === 1 &&
		capability.available === true &&
		capability.chunk_bytes === IMAGE_CHUNK_BYTES
	);
}

function oversizedPhoto(): RelayError {
	return new RelayError("too-large", "image upload exceeds route budget", {
		code: "image_too_large",
		envelope: "clear",
		retry: "never",
	});
}

/** Legacy command JSON base64 is ASCII. Count only the small JSON shell in
 * UTF-8 instead of materializing a second multi-megabyte request body. */
export function checkInlineImages(payload: { images?: PromptImage[] }) {
	if (!payload.images?.length) return;
	const images = payload.images.map((image) => ({ ...image, data_b64: "" }));
	const shell = new TextEncoder().encode(
		JSON.stringify({ ...payload, images }),
	).length;
	if (
		payload.images.reduce((n, image) => n + image.data_b64.length, shell) >
		IMAGE_CHUNK_BYTES
	)
		throw oversizedPhoto();
}

async function originalBytes(data: string): Promise<Uint8Array<ArrayBuffer>> {
	const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
	const size = Math.floor((data.length * 3) / 4) - padding;
	if (size > MAX_PHOTO_BYTES) throw oversizedPhoto();
	if (typeof Uint8Array.fromBase64 === "function")
		return Uint8Array.fromBase64(data);
	// Older Hermes: keep the fallback's temporary Latin-1 strings small and
	// yield between blocks rather than walking an entire camera roll in one job.
	const bytes = new Uint8Array(size);
	const block = 64 * 1024; // a whole number of four-character base64 groups
	let at = 0;
	// Timers on native devices can consume an entire frame. Yield only
	// after doing a frame's worth of work, not once per base64 group.
	let lastYield = performance.now();
	for (let start = 0; start < data.length; start += block) {
		const part = atob(data.slice(start, start + block));
		for (let i = 0; i < part.length; i++) bytes[at++] = part.charCodeAt(i);
		if (
			start + block < data.length &&
			performance.now() - lastYield >= 1000 / 60
		) {
			await new Promise<void>((resolve) => setTimeout(resolve, 0));
			lastYield = performance.now();
		}
	}
	if (at !== bytes.length) throw malformedFrameError("image bytes", null);
	return bytes;
}

export type PhotoDigest = (
	bytes: Uint8Array<ArrayBuffer>,
) => Promise<ArrayBuffer>;

/** Staging is idempotent under (session, command, index, offset). Only
 * the final command can admit this turn. */
export async function uploadPhotoCommand(
	http: RelayHttpClient,
	path: string,
	payload: { command_id: string; images?: PromptImage[] },
	allowed: () => boolean,
	digest: PhotoDigest,
	timeoutMs?: number,
	beforeDispatch?: () => void,
) {
	const { images, ...command } = payload;
	const digests: string[] = [];
	const guard = () => {
		if (isDispatchWithdrawn()) throw new DispatchClosedError();
		beforeDispatch?.();
		// A missing live flag says nothing about an earlier admission. Keep
		// the staged UUID and original bytes until the route recovers.
		if (!allowed()) throw malformedFrameError("image upload capability", null);
	};
	// Only one decoded photo is retained at a time. Uploads and their hash
	// references follow the original attachment order, including duplicates.
	for (const [index, image] of (images ?? []).entries()) {
		guard();
		const bytes = await originalBytes(image.data_b64);
		const sha = Array.from(new Uint8Array(await digest(bytes)), (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join("");
		const total = bytes.byteLength;
		for (let offset = 0; offset < total; offset += IMAGE_CHUNK_BYTES) {
			guard();
			const query = new URLSearchParams({
				command_id: command.command_id,
				index: String(index),
				offset: String(offset),
				total: String(total),
				sha256: sha,
			});
			const binary =
				total <= IMAGE_CHUNK_BYTES
					? bytes.buffer
					: bytes.buffer.slice(offset, offset + IMAGE_CHUNK_BYTES);
			const { text, status } = await http.raw({
				method: "POST",
				path: `${path}/image-chunk?${query}`,
				binary,
				timeoutMs,
				beforeDispatch: guard,
			});
			try {
				if (status !== 200 || JSON.parse(text)?.ok !== true)
					throw new Error("invalid chunk receipt");
			} catch (cause) {
				throw malformedFrameError("image chunk", cause, status);
			}
		}
		digests.push(sha);
	}
	guard();
	try {
		return await http.json("commandAck", {
			method: "POST",
			path: `${path}/image-command`,
			body: { ...command, image_uploads: digests },
			timeoutMs,
			beforeDispatch: guard,
		});
	} catch (error) {
		// A live terminal can predate its upgraded relay. This exact refusal
		// guarantees no dispatch. No other status, lost response or failed
		// chunk is permission to submit the instruction a second way.
		if (
			!isRelayError(error) ||
			error.status !== 422 ||
			error.code !== "image_refs_unsupported" ||
			error.serverError !== error.code
		)
			throw error;
		guard();
		checkInlineImages(payload);
		return http.json("commandAck", {
			method: "POST",
			path: `${path}/command`,
			body: payload,
			timeoutMs,
			beforeDispatch: guard,
		});
	}
}
