import { Image } from "expo-image";
import { ImageOff } from "lucide-react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import {
	type GalleryImage,
	TranscriptImageGallery,
} from "@/features/session/components/transcript-image-gallery";
import { useTranscriptImage } from "@/features/session/components/use-transcript-image";
import {
	aspectRatioOf,
	type ImageLoader,
	imageFrameSize,
} from "@/features/session/image-cache";
import { t } from "@/i18n";
import { ROLE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Skeleton } from "@/ui/components";

/**
 * An image the reader sent or the relay attached, rendered inline in its turn.
 *
 * `docs/design/components.md` § 14 is explicit that this is part of the turn and
 * not a `[image attached]` note, and § 14's second rule is why the component owns
 * its own loading and failure states: a flaky fetch must never show a broken glyph
 * or reflow the bubble. So the frame is reserved at the image's HEIGHT before the
 * bytes arrive, and a failure renders a labelled placeholder of the same height
 * — a placeholder that changed the height would move the text below it, which is
 * exactly the reflow the rule forbids.
 *
 * THE RELAY'S SIZE, NOT A THUMBNAIL (visual audit D10). The frame is 160 pt tall
 * with the image's own aspect ratio, painted with `contain` — the relay's
 * `h-40 max-w-full object-contain`. It was a 64 pt square cropped with `cover`,
 * which showed the middle of a screenshot and none of what was in it. Only the
 * WIDTH can change when the bytes arrive (square placeholder → the image's own
 * ratio), and it changes once per image for the life of the app: the ratio is
 * remembered with the source, so a remount reserves the final frame.
 *
 * NO REFETCH, NO SECOND SKELETON (performance audit P1). The transcript is a
 * virtualised list, so this component mounts again every time its row re-enters
 * the window. The source lives in `transcriptImages` (`session/image-cache.ts`),
 * which answers a settled image synchronously: the initial state below IS the
 * cached image, so a remount's first frame is the picture. The view is
 * `expo-image`, which decodes and downsamples off the JS thread and keeps the
 * decoded bitmap in its own memory cache.
 *
 * The bytes come from `GET /api/sessions/{id}/image?entry=&i=`, which requires a
 * LIVE generation: a previous conversation's attachment answers `404 no such
 * image`. That is a normal outcome for an old transcript, so it renders as a
 * named "no longer available" rather than as an error.
 */
export type TranscriptImageProps = {
	/** The entry this image belongs to. */
	entryId: string;
	/** The image-block index within that entry. */
	index: number;
	/** The MIME type the wire reported, when the host already knows it. */
	mimeType?: string;
	/** Resolves the image as a source the view opens (a cache file on native, a
	 *  Blob object URL on web), or `null` when the relay no longer has it.
	 *  Injected so this component never holds a client. Its IDENTITY is the
	 *  cache's scope (see `image-cache.ts`), so pass the runtime's stable
	 *  callback, never an inline arrow. */
	load: ImageLoader;
	/** The other images in this message or visible condensed strip, in draw
	 * order. A sibling without an entryId shares this frame's entry. */
	group?: readonly { entryId?: string; index: number; alt?: string }[];
	/** REQUIRED, like every other primitive's: the frame is one image of one entry,
	 *  and a generic default (`"transcript-image"`) was a second spelling of an id
	 *  the contract does not carry — the identifier check in `a11y.e2e.test.ts`
	 *  reads a literal default as exactly that. The only caller passes
	 *  `transcriptImageId(entryId, index)`, so nothing is lost by requiring it. */
	testID: string;
	/** The frame sits inside the reader's `user-bubble` fill. There `hairline`
	 *  all but vanishes in the light themes (1.006-1.02:1 against the bubble in
	 *  `localOperatorLight`, `tokyoNightDay`, `gruvboxLight`…; agent review
	 *  round 1, m1), so the frame steps up to `hairline-strong`. Everywhere
	 *  else (an assistant image, an image card) it stays on canvas/surface and
	 *  keeps the quieter `hairline`. */
	onBubble?: boolean;
	/** Compact 56 pt height for collapsed tool-group read-image preview strips;
	 *  defaults to the full 160 pt inline transcript frame. */
	compact?: boolean;
	/** Optional Markdown alt text, exposed on the open control and failure state. */
	alt?: string;
	/** Host-specific honest failure copy; defaults to the shared unavailable sentence. */
	missingText?: string;
	/** Optional full-column-width aspect box (width: 100%, aspectRatio: value) for
	 *  map frames: reserves exact aspect before bytes decode with zero frame jump
	 *  and ignores `imageFrameSize`'s fixed 160pt height (D5). */
	fullWidthAspect?: number;
};

/** The frame's edge class for where it sits (see `onBubble`). Exported so a
 *  Node source test can pin it without rendering. */
export const imageFrameBorderClass = (onBubble: boolean): string =>
	onBubble ? "border-hairline-strong" : "border-hairline";

/** The loading bar's height class. `h-40` is 40 × the 4 px spacing unit = 160,
 *  i.e. `IMAGE_FRAME_HEIGHT_PT`; `transcript-image.test.ts` holds the two
 *  together, since a class string cannot be computed from the constant. */
const LOADING_BAR_CLASS = "h-40";
const COMPACT_FRAME_HEIGHT_PT = 56;
const COMPACT_LOADING_BAR_CLASS = "h-14";

export const TranscriptImage = ({
	entryId,
	index,
	load,
	group,
	testID,
	onBubble = false,
	compact = false,
	alt,
	missingText,
	fullWidthAspect,
}: TranscriptImageProps) => {
	const missingIconColor = useTokenColor("ink-dim");
	const unavailable = missingText ?? t("mobile.session.image_gallery.missing");
	const { image, uri, missing, onError, onAspectRatio } = useTranscriptImage(
		load,
		entryId,
		index,
	);
	const [gallery, setGallery] = useState<{
		images: GalleryImage[];
		load: ImageLoader;
		initialIndex: number;
	} | null>(null);
	const openGallery = () => {
		const siblings = group?.map((item) => {
			const owner = item.entryId ?? entryId;
			return {
				entryId: owner,
				index: item.index,
				alt:
					item.alt ??
					(owner === entryId && item.index === index ? alt : undefined),
			};
		});
		const initialIndex =
			siblings?.findIndex(
				(item) => item.entryId === entryId && item.index === index,
			) ?? -1;
		setGallery(
			initialIndex >= 0 && siblings
				? { images: siblings, load, initialIndex }
				: { images: [{ entryId, index, alt }], load, initialIndex: 0 },
		);
	};
	// Never retain a viewer from a recycled row or a previous resolver scope.
	const opener = gallery?.images[gallery.initialIndex];
	const currentGallery =
		gallery?.load === load &&
		opener?.entryId === entryId &&
		opener.index === index
			? gallery
			: null;
	if (gallery && !currentGallery) setGallery(null);
	const fullFrame = imageFrameSize(image?.aspectRatio ?? null);
	const frame = compact
		? {
				width: Math.max(
					COMPACT_FRAME_HEIGHT_PT,
					Math.min(
						COMPACT_FRAME_HEIGHT_PT * 2,
						Math.round(
							(fullFrame.width * COMPACT_FRAME_HEIGHT_PT) / fullFrame.height,
						),
					),
				),
				height: COMPACT_FRAME_HEIGHT_PT,
			}
		: fullFrame;

	const fullWidth = fullWidthAspect !== undefined && fullWidthAspect > 0;
	return (
		<View
			className={
				fullWidth
					? "w-full overflow-hidden bg-sunken"
					: `overflow-hidden rounded-sm border ${imageFrameBorderClass(onBubble)}`
			}
			/* `maxWidth` is the column's cap: a wide image is letterboxed inside
			 * the frame (`contain`) instead of pushing the bubble past the edge. */
			style={
				fullWidth
					? { width: "100%", aspectRatio: fullWidthAspect }
					: { width: frame.width, height: frame.height, maxWidth: "100%" }
			}
			testID={testID}
		>
			{uri !== null ? (
				<Pressable
					accessibilityRole={ROLE.button}
					accessibilityLabel={
						alt
							? `${alt} — ${t("mobile.session.image_gallery.open")}`
							: t("mobile.session.image_gallery.open")
					}
					onPress={openGallery}
					className="flex-1 web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent"
				>
					<Image
						source={{ uri }}
						style={{ width: "100%", height: "100%" }}
						contentFit="contain"
						/* The resolver's source is already local; a disk cache would only copy it. */
						cachePolicy="memory"
						/* A recycled native view must not show the previous row's image. */
						recyclingKey={`${entryId}:${index}`}
						transition={null}
						aria-hidden
						onLoad={(event) => {
							const ratio = aspectRatioOf(
								event.source.width,
								event.source.height,
							);
							if (ratio !== null) onAspectRatio(ratio);
						}}
						onError={onError}
					/>
				</Pressable>
			) : missing ? (
				compact ? (
					<View
						className="flex-1 items-center justify-center bg-sunken"
						accessible
						accessibilityLabel={unavailable}
					>
						<ImageOff size={18} strokeWidth={1.75} color={missingIconColor} />
					</View>
				) : (
					<View className="flex-1 items-center justify-center px-2">
						{/* Alt prefixes and 200% text need four lines in the reserved frame;
						 * truncating to three hid the explanation rather than fitting it. */}
						<Text className="text-center text-meta text-ink-dim">
							{unavailable}
						</Text>
					</View>
				)
			) : (
				/* One bar the size of the frame — the relay's filled loading frame —
				 * rather than a text-line bar at the top of a 160 pt box. */
				<Skeleton
					lines={1}
					fullHeight={fullWidth}
					barClassName={compact ? COMPACT_LOADING_BAR_CLASS : LOADING_BAR_CLASS}
				/>
			)}
			{currentGallery ? (
				<TranscriptImageGallery
					images={currentGallery.images}
					initialIndex={currentGallery.initialIndex}
					load={load}
					onClose={() => setGallery(null)}
				/>
			) : null}
		</View>
	);
};
