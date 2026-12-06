import { useEffect, useState } from "react";
import {
	type CachedImage,
	type ImageLoader,
	transcriptImages,
} from "@/features/session/image-cache";

/** The inline frame and viewer must use the same authenticated source. Only the
 * selected image invokes this hook in the viewer; strip tiles read the cache. */
export function useTranscriptImage(
	load: ImageLoader,
	entryId: string,
	index: number,
) {
	const [view, setView] = useState(() => ({
		load,
		entryId,
		index,
		image: transcriptImages.peek(load, entryId, index),
		failed: false,
	}));
	const current =
		view.load === load && view.entryId === entryId && view.index === index
			? view
			: {
					load,
					entryId,
					index,
					image: transcriptImages.peek(load, entryId, index),
					failed: false,
				};

	useEffect(() => {
		let cancelled = false;
		const known = transcriptImages.peek(load, entryId, index);
		const settle = (image: CachedImage | undefined, failed: boolean) => {
			if (cancelled) return;
			setView((prev) =>
				prev.load === load &&
				prev.entryId === entryId &&
				prev.index === index &&
				prev.image === image &&
				prev.failed === failed
					? prev
					: { load, entryId, index, image, failed },
			);
		};
		settle(known, false);
		if (known === undefined) {
			transcriptImages.load(load, entryId, index).then(
				(image) => settle(image, false),
				// A transport failure looks like a missing image but isn't cached.
				() => settle(undefined, true),
			);
		}
		return () => {
			cancelled = true;
		};
	}, [entryId, index, load]);

	return {
		image: current.image,
		uri: current.failed ? null : (current.image?.uri ?? null),
		missing: current.failed || current.image?.uri === null,
		onError: () =>
			setView({ load, entryId, index, image: undefined, failed: true }),
		onAspectRatio: (ratio: number) => {
			transcriptImages.noteAspectRatio(load, entryId, index, ratio);
			setView((prev) =>
				prev !== current ||
				prev.image === undefined ||
				prev.image.aspectRatio === ratio
					? prev
					: { ...prev, image: { ...prev.image, aspectRatio: ratio } },
			);
		},
	};
}
