// biome-ignore-all lint/suspicious/noArrayIndexKey: a decoded payload replaces the whole grid; positions identify slots even when two tiles share a src.
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { Image } from "expo-image";
import { ImageOff } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ImageLoader } from "@/features/session/image-cache";
import type { InlineImageGrid as InlineImageGridPayload } from "@/features/session/inline-image-grid-schema";
import { imageGridBasename } from "@/features/session/inline-image-grid-schema";
import { rasterBytes, rasterMime } from "@/features/session/markdown-images";
import { imageExtension, playableSource } from "@/features/session/runtime";
import { t } from "@/i18n";
import { isRelayMissing } from "@/relay";
import { ROLE, transcriptImageId } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Skeleton } from "@/ui/components";
import {
	type GalleryImage,
	TranscriptImageGallery,
} from "./transcript-image-gallery";
import { useTranscriptImage } from "./use-transcript-image";

/** Raw authenticated bytes for one grid `src`; `null` means missing/unreadable. */
export type InlineImageGridLoader = (
	src: string,
) => Promise<{ bytes: Uint8Array; mimeType: string | null } | null>;

export type InlineImageGridProps = {
	value: InlineImageGridPayload;
	sessionId: string;
	messageId: string;
	partIndex?: number;
	/** Absent on non-session Markdown hosts (Library, Bridge, notifications):
	 *  tiles then render honest unavailable slots with their labels instead of
	 *  fetching through an unrelated authority. */
	loadInlineImage?: InlineImageGridLoader;
};

type ItemResolver = {
	src: string;
	sessionId: string;
	messageId: string;
	partIndex: number;
	loadInlineImage?: InlineImageGridLoader;
};

/* ONE module-level ImageLoader identity is what lets `transcriptImages` answer a
 * remounting virtualized row SYNCHRONOUSLY (no refetch, no second skeleton): a
 * per-render or per-mount loader closure would mint a fresh WeakMap scope on
 * every mount and miss its own cache, and unmounting a tile while its fetch is
 * still in flight must not invalidate that fetch's resolver.
 *
 * This table holds ONLY strings and callback references (never image bytes or
 * object URLs), bounded FIFO at 1024 entries (~200 KB of strings worst case). Image bytes/URIs
 * live exclusively in `transcriptImages`'s bounded LRU, which also revokes evicted
 * `blob:` URLs. Static imports below live inside the lazy Markdown leaf chunk, so
 * neither expo-crypto nor runtime enters chart/bridge Markdown graphs, and each
 * image load skips two per-call dynamic imports. */
const RESOLVER_CAPACITY = 1024;
const itemResolvers = new Map<string, ItemResolver>();

function rememberResolver(key: string, resolver: ItemResolver): void {
	itemResolvers.delete(key);
	itemResolvers.set(key, resolver);
	while (itemResolvers.size > RESOLVER_CAPACITY) {
		const oldest = itemResolvers.keys().next().value;
		if (oldest === undefined) break;
		itemResolvers.delete(oldest);
	}
}

const sharedGridImageLoader: ImageLoader = async (entryId, index) => {
	const resolver = itemResolvers.get(entryId);
	if (!resolver?.loadInlineImage) return null;
	let loaded: { bytes: Uint8Array; mimeType: string | null } | null;
	try {
		loaded = await resolver.loadInlineImage(resolver.src);
	} catch (error) {
		// The relay's own 404 is proof of absence and is remembered as such; other
		// failures (tunnel drop, timeout, auth) rethrow so `transcriptImages` does
		// not cache them and a later mount retries.
		if (isRelayMissing(error)) return null;
		throw error;
	}
	if (!loaded) return null;
	const mime = rasterMime(loaded.mimeType);
	if (mime === null || !rasterBytes(loaded.bytes, mime)) return null;
	// Only ids, positions and src enter the digest preimage; length prefixes make
	// it unambiguous and SHA-256 keeps filenames safe. No raw path or credential
	// ever becomes a filename or an expo-image URL.
	const identity = [
		"image-grid",
		resolver.sessionId,
		resolver.messageId,
		String(resolver.partIndex),
		resolver.src,
		String(index),
	]
		.map((part) => `${part.length}:${part}`)
		.join("|");
	const key = await digestStringAsync(CryptoDigestAlgorithm.SHA256, identity);
	return playableSource(loaded.bytes, mime, key, imageExtension(mime));
};

type GridTileProps = {
	caption: string;
	entryId: string;
	index: number;
	total: number;
	cols: number;
	onOpen: (index: number) => void;
	testId: string;
};

function GridTile({
	caption,
	entryId,
	index,
	total,
	cols,
	onOpen,
	testId,
}: GridTileProps) {
	const missingIconColor = useTokenColor("ink-dim");
	const { uri, missing, onError } = useTranscriptImage(
		sharedGridImageLoader,
		entryId,
		index,
	);
	const missingLabel = t("mobile.session.image_gallery.missing");
	const openLabel = `${t("mobile.session.image_gallery.open")} — ${caption} · ${t(
		"mobile.session.image_gallery.position",
		{ index: index + 1, count: total },
	)}`;

	return (
		<View style={{ width: `${100 / cols}%` }} testID={testId}>
			<View className="p-1">
				<View className="aspect-[4/3] w-full overflow-hidden rounded-sm border border-hairline bg-sunken">
					{uri !== null ? (
						<Pressable
							accessibilityRole={ROLE.button}
							accessibilityLabel={openLabel}
							onPress={() => onOpen(index)}
							className="flex-1 web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent"
						>
							<Image
								source={{ uri }}
								style={{ width: "100%", height: "100%" }}
								contentFit="contain"
								/* Local cache file or Blob URL already; only decoded bitmaps cache. */
								cachePolicy="memory"
								recyclingKey={`${entryId}:${index}`}
								transition={null}
								aria-hidden
								onError={onError}
							/>
						</Pressable>
					) : missing ? (
						<View
							className="flex-1 items-center justify-center gap-1 px-2"
							accessible
							accessibilityLabel={`${caption} — ${missingLabel}`}
						>
							<ImageOff size={20} strokeWidth={1.75} color={missingIconColor} />
							<Text
								className="text-center text-meta text-ink-dim"
								numberOfLines={2}
							>
								{missingLabel}
							</Text>
						</View>
					) : (
						<View className="flex-1 bg-sunken">
							<Skeleton
								lines={1}
								barClassName="aspect-[4/3]"
								widthClassName="w-full"
							/>
						</View>
					)}
				</View>
				<Text numberOfLines={2} className="mt-1 text-meta text-ink-muted">
					{caption}
				</Text>
			</View>
		</View>
	);
}

/**
 * A `lop-ui` `image_grid` contact sheet: row-major tiles with captions beneath
 * and a shared `TranscriptImageGallery` over every image in the grid. Phone
 * containers clamp `columns` 2–4 to 2 (and 1 stays 1) so captions and screenshots
 * stay legible and before/after pairs align; explicit `flex-row` rows with a
 * fixed percentage cell width leave the trailing slot of an odd row blank.
 */
export function InlineImageGrid({
	value,
	sessionId,
	messageId,
	partIndex = 0,
	loadInlineImage,
}: InlineImageGridProps) {
	const { images } = value;
	const cols = value.columns <= 1 ? 1 : 2;
	const itemEntryIds = useMemo(() => {
		const ids = images.map((item, index) =>
			JSON.stringify([
				"image-grid",
				sessionId,
				messageId,
				partIndex,
				item.src,
				index,
			]),
		);
		// Populate before children's effects run (useMemo runs during this render)
		// so both first-mount useTranscriptImage and gallery stage resolve them.
		images.forEach((item, index) => {
			const key = ids[index];
			if (key !== undefined)
				rememberResolver(key, {
					src: item.src,
					sessionId,
					messageId,
					partIndex,
					loadInlineImage,
				});
		});
		return ids;
	}, [images, loadInlineImage, messageId, partIndex, sessionId]);
	const galleryImages = useMemo<GalleryImage[]>(
		() =>
			images.map((item, index) => ({
				entryId: itemEntryIds[index] ?? "",
				index,
				alt: item.label ?? imageGridBasename(item.src),
			})),
		[images, itemEntryIds],
	);
	const [initialIndex, setInitialIndex] = useState<number | null>(null);
	const rows = Array.from(
		{ length: Math.ceil(images.length / cols) },
		(_, row) => images.slice(row * cols, row * cols + cols),
	);
	const testBase = `grid-${messageId}-${partIndex}`;

	return (
		<View className="w-full py-2">
			<Text
				accessibilityRole="header"
				className="mb-1 text-body-lg font-medium text-ink"
			>
				{value.title}
			</Text>
			<View className="w-full" style={{ marginHorizontal: -4 }}>
				{rows.map((rowItems, rowIndex) => (
					<View key={rowIndex} className="flex-row">
						{rowItems.map((item, offset) => {
							const index = rowIndex * cols + offset;
							return (
								<GridTile
									key={itemEntryIds[index]}
									caption={item.label ?? imageGridBasename(item.src)}
									entryId={itemEntryIds[index] ?? ""}
									index={index}
									total={images.length}
									cols={cols}
									onOpen={setInitialIndex}
									testId={transcriptImageId(testBase, index)}
								/>
							);
						})}
					</View>
				))}
			</View>
			{initialIndex !== null ? (
				<TranscriptImageGallery
					images={galleryImages}
					initialIndex={initialIndex}
					load={sharedGridImageLoader}
					onClose={() => setInitialIndex(null)}
				/>
			) : null}
		</View>
	);
}
