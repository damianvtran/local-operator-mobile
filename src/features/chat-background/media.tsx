import { randomUUID } from "expo-crypto";
import { Directory, File, FileMode, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import { useEffect, useRef } from "react";
import { Image as NativeImage, Platform, StyleSheet } from "react-native";
import {
	isOwnedPickerCacheFile,
	pickerPrivacy,
} from "@/features/session/picker-privacy";
import {
	type Backgrounds,
	imageSuffix,
	isMediaFile,
	type Media,
	supportedHeader,
} from "./model";

const directory = () => new Directory(Paths.cache, "lo-chat-backgrounds");

// Keep at most the two applied files and a single in-flight selection.
// A killed editor can leave a draft; sweep that before staging its successor.
export function sweep(saved: Backgrounds) {
	const dir = directory();
	if (!dir.exists) return;
	for (const file of dir.list()) {
		if (
			file instanceof File &&
			isMediaFile(file.name) &&
			!Object.values(saved).some((b) => b?.media?.file === file.name)
		)
			file.delete();
	}
}
export function discard(media: Media) {
	if (!isMediaFile(media.file)) return;
	const file = new File(directory(), media.file);
	if (file.exists) file.delete();
}

export const pickMedia = (saved: Backgrounds) =>
	pickerPrivacy.run(async (current) => {
		const { launchImageLibraryAsync } = await import("expo-image-picker");
		if (!current()) return null;
		const result = await launchImageLibraryAsync({
			mediaTypes: ["images", "videos"],
			quality: 1,
		});
		if (result.canceled) return null;
		const asset = result.assets[0];
		if (!asset || !isOwnedPickerCacheFile(asset.uri, Paths.cache.uri))
			throw Error("Not a picker cache file");
		const source = new File(asset.uri);
		try {
			// Same 50 MB ceiling as desktop; validate the actual cache copy. Never
			// decode a whole file into JS or pass playlists/remote URLs to a player.
			if (!current() || !(source.size > 0 && source.size <= 50 * 1024 * 1024))
				throw Error("Unavailable media");
			const video = asset.type === "video";
			const handle = source.open(FileMode.ReadOnly);
			let extension: string;
			try {
				const header = handle.readBytes(
					Math.min(source.size, video ? 12 : 4096),
				);
				if (!supportedHeader(header.subarray(0, 12), video))
					throw Error("Unsupported format");
				extension = video ? ".mp4" : imageSuffix(header);
			} finally {
				handle.close();
			}
			const dir = directory();
			dir.create({ idempotent: true });
			sweep(saved);
			const file = randomUUID() + extension;
			const target = new File(dir, file);
			await source.move(target);
			if (!current()) {
				target.delete();
				return null;
			}
			return { file, video };
		} finally {
			// move mutates source.uri. Delete *only* an original picker copy left
			// behind by rejection or a failed move, never the staged destination.
			const original = new File(asset.uri);
			if (original.exists) original.delete();
		}
	});

type Props = { media: Media; playing: boolean; onError?: () => void };
function Movie({
	uri,
	playing,
	onError,
}: { uri: string } & Omit<Props, "media">) {
	const player = useVideoPlayer(uri, (p) => {
		p.loop = true;
		p.muted = true;
		p.audioMixingMode = "mixWithOthers";
		p.keepScreenOnWhilePlaying = false;
		if (Platform.OS === "ios") p.allowsExternalPlayback = false;
	});
	useEffect(() => {
		if (player.status === "error") onError?.();
		const subscription = player.addListener("statusChange", ({ status }) => {
			if (status === "error") onError?.();
		});
		return () => subscription.remove();
	}, [onError, player]);
	useEffect(() => {
		if (playing) player.play();
		else player.pause();
	}, [player, playing]);
	return (
		<VideoView
			style={StyleSheet.absoluteFill}
			player={player}
			surfaceType="textureView"
			contentFit="cover"
			nativeControls={false}
		/>
	);
}
export default function MediaLayer({ media, playing, onError }: Props) {
	const image = useRef<Image>(null);
	const uri = new File(directory(), media.file).uri;
	useEffect(() => {
		if (playing) void image.current?.startAnimating();
		else void image.current?.stopAnimating();
	}, [playing]);
	// expo-image does not implement repeat. Use the native bitmap tiler
	// rather than allocating a view (or an animation) for every copy.
	if (media.tile)
		return (
			<NativeImage
				style={StyleSheet.absoluteFill}
				source={{ uri }}
				resizeMode="repeat"
				onError={onError}
			/>
		);
	return media.video ? (
		<Movie uri={uri} playing={playing} onError={onError} />
	) : (
		<Image
			style={StyleSheet.absoluteFill}
			ref={image}
			source={uri}
			cachePolicy="none"
			autoplay={playing}
			onError={onError}
			contentFit="cover"
		/>
	);
}
