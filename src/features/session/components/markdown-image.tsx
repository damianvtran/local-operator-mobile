import { useMemo } from "react";

import type { SupplementClient } from "@/features/session/components/supplement-block";
import { TranscriptImage } from "@/features/session/components/transcript-image";
import type { ImageLoader } from "@/features/session/image-cache";
import type { Block } from "@/features/session/markdown";
import {
	rasterBytes,
	rasterMime,
	resolveMarkdownImage,
} from "@/features/session/markdown-images";
import type { SupplementBeat } from "@/features/session/supplements";
import { t } from "@/i18n";
import { transcriptImageId } from "@/ui/a11y";

export type MarkdownImageContext = {
	sessionId: string;
	messageId: string;
	cwd?: string;
	beat?: SupplementBeat;
	client?: SupplementClient;
};

/** Adapt one recorded Markdown destination to the existing authenticated image
 * frame. The loader identity includes the complete supplement version/address;
 * the image cache's WeakMap scope therefore cannot reuse another row's bytes. */
export function MarkdownImage({
	block,
	context,
	index,
}: {
	block: Extract<Block, { kind: "image" }>;
	context: MarkdownImageContext;
	index: number;
}) {
	const { beat, client, cwd, messageId, sessionId } = context;
	const file = resolveMarkdownImage(block.src, beat, cwd, messageId);
	const load = useMemo<ImageLoader>(
		() => async () => {
			if (file === null || beat === undefined || client === undefined)
				return null;
			const { bytes, mimeType } = await client.loadFile(
				beat.job,
				file.wireIndex,
			);
			const mime = rasterMime(mimeType);
			if (mime === null || !rasterBytes(bytes, mime)) return null;
			// Only ids and indexes name the local cache object. Neither the Markdown
			// destination nor a relay credential ever reaches expo-image. Length
			// prefixes make the canonical identity unambiguous; SHA-256 then keeps
			// playableSource's filename sanitization from aliasing distinct raw ids.
			const identity = [
				sessionId,
				messageId,
				beat.job,
				String(beat.version),
				String(file.wireIndex),
				String(index),
			]
				.map((part) => `${part.length}:${part}`)
				.join("|");
			const { digestStringAsync, CryptoDigestAlgorithm } = await import(
				"expo-crypto"
			);
			const key = await digestStringAsync(
				CryptoDigestAlgorithm.SHA256,
				identity,
			);
			const { imageExtension, playableSource } = await import(
				"@/features/session/runtime"
			);
			return playableSource(bytes, mime, key, imageExtension(mime));
		},
		[beat, client, file, index, messageId, sessionId],
	);
	// Parser admission and this guard together ensure unresolved destinations
	// retain their legacy inline Markdown instead of mounting a false placeholder.
	if (file === null || beat === undefined || client === undefined) return null;
	const cacheEntryId = JSON.stringify([
		sessionId,
		messageId,
		beat?.job ?? "",
		beat?.version ?? "",
		file?.wireIndex ?? "",
	]);
	const unavailable = `${block.alt ? `${block.alt} — ` : ""}${t(
		"mobile.session.image_gallery.missing",
	)}`;
	return (
		<TranscriptImage
			entryId={cacheEntryId}
			index={index}
			mimeType=""
			load={load}
			alt={block.alt || undefined}
			missingText={unavailable}
			testID={transcriptImageId(`markdown-${messageId}`, index)}
		/>
	);
}
