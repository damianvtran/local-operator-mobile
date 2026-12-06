import { Image } from "expo-image";
import {
	Check,
	ChevronLeft,
	ChevronRight,
	ImageOff,
	X,
} from "lucide-react-native";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	ActivityIndicator,
	FlatList,
	Modal,
	Platform,
	Pressable,
	ScrollView,
	Text,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranscriptImage } from "@/features/session/components/use-transcript-image";
import {
	type ImageLoader,
	transcriptImages,
} from "@/features/session/image-cache";
import { t } from "@/i18n";
import { CONTROL, ROLE, SURFACE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import {
	ModalScopeContext,
	useModalStackEntry,
} from "@/ui/components/modal-stack-entry";
import { useIsRTL } from "@/ui/direction";
import { HORIZONTAL_SCROLL_PROPS } from "@/ui/horizontal-scroll";
import { TOUCH_FLOOR } from "@/ui/layout";

export type GalleryImage = { entryId: string; index: number };
const imageKey = ({ entryId, index }: GalleryImage) => `${entryId}:${index}`;
const TILE_SIZE = TOUCH_FLOOR + 8;
const TILE_PITCH = TILE_SIZE + 8;
const POSITION_KEY = "mobile.session.image_gallery.position";
const FOCUS_RING =
	"web:focus-visible:outline web:focus-visible:outline-2 web:focus-visible:outline-accent";

function GalleryButton({
	label,
	onPress,
	children,
	disabled = false,
	testID,
}: {
	label: string;
	onPress: () => void;
	children: ReactNode;
	disabled?: boolean;
	testID: string;
}) {
	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={label}
			accessibilityState={{ disabled }}
			disabled={disabled}
			onPress={onPress}
			testID={testID}
			className={`items-center justify-center rounded-full border ${disabled ? "border-hairline bg-sunken" : "border-border-control bg-elevated active:bg-sunken"} ${FOCUS_RING}`}
			style={{ width: TOUCH_FLOOR, height: TOUCH_FLOOR }}
		>
			{children}
		</Pressable>
	);
}

function GalleryStage({
	image,
	load,
	label,
}: {
	image: GalleryImage;
	load: ImageLoader;
	label: string;
}) {
	const { uri, missing, onError } = useTranscriptImage(
		load,
		image.entryId,
		image.index,
	);
	const [size, setSize] = useState({ width: 0, height: 0 });
	const muted = useTokenColor("ink-dim");
	const picture =
		uri === null ? null : (
			<Image
				source={{ uri }}
				style={{ width: "100%", height: "100%" }}
				contentFit="contain"
				cachePolicy="memory"
				transition={null}
				accessibilityLabel={label}
				onError={onError}
			/>
		);

	return (
		<View className="min-h-0 flex-1 justify-center px-2">
			{picture === null ? (
				<View className="flex-1 items-center justify-center gap-2 px-4">
					{missing ? (
						<>
							<ImageOff size={24} color={muted} />
							<Text
								className="text-center text-body text-ink-dim"
								accessibilityLiveRegion="polite"
							>
								{t("mobile.session.image_gallery.missing")}
							</Text>
						</>
					) : (
						<ActivityIndicator color={muted} />
					)}
				</View>
			) : Platform.OS === "ios" ? (
				<ScrollView
					className="flex-1"
					onLayout={({
						nativeEvent: {
							layout: { width, height },
						},
					}) => setSize({ width, height })}
					minimumZoomScale={1}
					maximumZoomScale={4}
					centerContent
					contentInsetAdjustmentBehavior="never"
					showsHorizontalScrollIndicator={false}
					showsVerticalScrollIndicator={false}
				>
					<View style={size}>{picture}</View>
				</ScrollView>
			) : (
				picture
			)}
		</View>
	);
}

/** The owner's group and order are snapshotted at press time. No transcript
 * pagination or other turns participate in the viewer. */
export function TranscriptImageGallery({
	images,
	initialIndex,
	load,
	onClose,
}: {
	images: readonly GalleryImage[];
	initialIndex: number;
	load: ImageLoader;
	onClose: () => void;
}) {
	const [selected, setSelected] = useState(initialIndex);
	const image = images[selected];
	const many = images.length > 1;
	const strip = useRef<FlatList<GalleryImage>>(null);
	const revealed = useRef(initialIndex);
	const insets = useSafeAreaInsets();
	const ink = useTokenColor("ink");
	const disabledInk = useTokenColor("ink-disabled");
	const rtl = useIsRTL();
	const PreviousIcon = rtl ? ChevronRight : ChevronLeft;
	const NextIcon = rtl ? ChevronLeft : ChevronRight;
	const { covered, scope } = useModalStackEntry(true);
	const position = (index: number) =>
		t(POSITION_KEY, { index: index + 1, count: images.length });

	useEffect(() => {
		if (!many || covered || Platform.OS !== "web") return;
		// React Native Web's Modal already traps/restores focus and handles Escape.
		function onArrow(event: KeyboardEvent) {
			if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
				return;
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
			event.preventDefault();
			const forward = event.key === (rtl ? "ArrowLeft" : "ArrowRight");
			setSelected((current) =>
				Math.max(0, Math.min(images.length - 1, current + (forward ? 1 : -1))),
			);
		}
		document.addEventListener("keydown", onArrow);
		return () => document.removeEventListener("keydown", onArrow);
	}, [covered, images.length, many, rtl]);

	useEffect(() => {
		if (revealed.current === selected) return;
		revealed.current = selected;
		strip.current?.scrollToIndex({
			index: selected,
			viewPosition: 0.5,
			animated: false,
		});
	}, [selected]);

	if (!image) return null;

	return (
		<ModalScopeContext.Provider value={scope}>
			<Modal
				visible={!covered}
				transparent={false}
				animationType="none"
				onRequestClose={onClose}
				testID={SURFACE.transcriptImageGallery}
			>
				<View
					role={ROLE.dialog}
					aria-label={t("mobile.session.image_gallery.viewer")}
					accessibilityViewIsModal
					onAccessibilityEscape={onClose}
					className="flex-1 bg-canvas"
					style={{
						paddingTop: insets.top + 8,
						paddingBottom: insets.bottom + 8,
						paddingLeft: insets.left,
						paddingRight: insets.right,
					}}
				>
					<View className="items-end px-4 pb-2">
						<GalleryButton
							label={t("mobile.common.close")}
							onPress={onClose}
							testID={CONTROL.transcriptImageGalleryClose}
						>
							<X size={20} color={ink} />
						</GalleryButton>
					</View>
					<GalleryStage
						// Pinch state and the loaded/error frame belong only to this slide.
						key={imageKey(image)}
						image={image}
						load={load}
						label={
							many
								? position(selected)
								: t("mobile.session.image_gallery.image")
						}
					/>
					{many ? (
						<View className="gap-1 pt-2">
							<View className="flex-row items-center justify-center gap-4 px-4">
								<GalleryButton
									label={t("mobile.session.image_gallery.previous")}
									disabled={selected === 0}
									onPress={() =>
										setSelected((current) => Math.max(0, current - 1))
									}
									testID={CONTROL.transcriptImageGalleryPrevious}
								>
									<PreviousIcon
										size={20}
										color={selected === 0 ? disabledInk : ink}
									/>
								</GalleryButton>
								<Text
									className="shrink text-center text-body text-ink"
									accessibilityLiveRegion="polite"
								>
									{position(selected)}
								</Text>
								<GalleryButton
									label={t("mobile.session.image_gallery.next")}
									disabled={selected === images.length - 1}
									onPress={() =>
										setSelected((current) =>
											Math.min(images.length - 1, current + 1),
										)
									}
									testID={CONTROL.transcriptImageGalleryNext}
								>
									<NextIcon
										size={20}
										color={selected === images.length - 1 ? disabledInk : ink}
									/>
								</GalleryButton>
							</View>
							<FlatList
								ref={strip}
								horizontal
								data={images}
								extraData={selected}
								initialScrollIndex={selected}
								getItemLayout={(_, index) => ({
									length: TILE_PITCH,
									offset: TILE_PITCH * index,
									index,
								})}
								keyExtractor={imageKey}
								showsHorizontalScrollIndicator={false}
								style={{ flexGrow: 0 }}
								contentContainerStyle={{
									paddingHorizontal: 12,
									paddingVertical: 4,
								}}
								{...HORIZONTAL_SCROLL_PROPS}
								renderItem={({ item, index }) => {
									// A strip is not a prefetch queue. A cold tile is still selectable;
									// only the stage may ask the authenticated resolver for bytes.
									const cached = transcriptImages.peek(
										load,
										item.entryId,
										item.index,
									);
									const active = index === selected;
									return (
										<View style={{ width: TILE_PITCH, alignItems: "center" }}>
											<Pressable
												accessibilityRole={ROLE.button}
												accessibilityLabel={position(index)}
												accessibilityState={{ selected: active }}
												onPress={() => setSelected(index)}
												className={`items-center justify-center overflow-hidden rounded-md bg-sunken ${active ? "border-2 border-accent" : "border border-hairline"} ${FOCUS_RING}`}
												style={{ width: TILE_SIZE, height: TILE_SIZE }}
											>
												{cached?.uri ? (
													<Image
														source={{ uri: cached.uri }}
														contentFit="contain"
														cachePolicy="memory"
														style={{ width: "100%", height: "100%" }}
														aria-hidden
													/>
												) : cached?.uri === null ? (
													<ImageOff size={18} color={ink} />
												) : (
													<Text className="text-meta text-ink-dim">
														{index + 1}
													</Text>
												)}
												{active ? (
													<View className="absolute bottom-0 end-0 rounded-tl-sm bg-elevated p-0.5">
														<Check size={12} color={ink} />
													</View>
												) : null}
											</Pressable>
										</View>
									);
								}}
							/>
						</View>
					) : null}
				</View>
			</Modal>
		</ModalScopeContext.Provider>
	);
}
