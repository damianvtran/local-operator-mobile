// Local visual fixture only: Expo Router never imports this entry. It drives the
// real withInlineUi -> Markdown -> InlineImageGrid pipeline with production
// stylesheet, theme, direction and text-scale providers, without a router.
import "../../src/ui/theme.css";
import { registerRootComponent } from "expo";
import { useEffect, useMemo } from "react";
import { ScrollView, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { TranscriptEntry } from "../../src/contracts";
import { Markdown } from "../../src/features/session/components/markdown";
import {
	LIVE_INLINE_UI,
	withInlineUi,
} from "../../src/features/session/live-inline-ui";
import { useUiStore } from "../../src/state/ui-store";
import { ThemeProvider } from "../../src/ui/appearance";
import { DirectionProvider } from "../../src/ui/direction";
import { TextScaleProvider } from "../../src/ui/text-scale-provider";
import {
	imageGridByteMap,
	imageGridPayloads,
	sidecarForVisualGrids,
} from "../mock-relay/image-grid";

const byteMap = imageGridByteMap();

const loadInlineImage = async (src: string) => {
	const bytes = byteMap[src];
	// Simulate async byte arrival like a real network fetch so loading states
	// settle identically; missing-capture-404 returns null (relay 404 path).
	if (!bytes) return null;
	return { bytes: new Uint8Array(bytes), mimeType: "image/png" };
};

function ImageGridFixture() {
	const params = new URLSearchParams(globalThis.location?.search);
	const size = Number(params.get("width"));
	const width = size > 0 ? size : 390;
	const mode = params.get("theme") === "dark" ? "dark" : "light";
	const requested = params.get("case") ?? "all";
	useEffect(() => {
		useUiStore.getState().setThemeMode(mode);
	}, [mode]);

	const selectedGrids = useMemo(() => {
		if (requested === "before-after" || requested === "gallery")
			return [imageGridPayloads[0]];
		if (requested === "clamp-missing") return [imageGridPayloads[1]];
		if (requested === "single")
			return [
				{
					...imageGridPayloads[0],
					columns: 1,
					images: imageGridPayloads[0]?.images.slice(0, 1) ?? [],
				},
			];
		return imageGridPayloads;
	}, [requested]);

	const parts = useMemo(() => {
		const base = {
			id: "visual-grid-row",
			kind: "assistant",
			text: "",
		} as unknown as TranscriptEntry;
		const envelope = sidecarForVisualGrids(selectedGrids);
		return withInlineUi(
			{ version: 1, messages: { "visual-grid-row": envelope } },
			[base],
		)[0];
	}, [selectedGrids]);

	// Open the gallery through the real rendered tile button's DOM click so the
	// screenshot exercises Pressable -> TranscriptImageGallery on a real tap path.
	useEffect(() => {
		if (requested !== "gallery") return;
		const timer = setTimeout(() => {
			const target = document.querySelector(
				'[role="button"][aria-label*="Image 2 of"]',
			);
			if (target instanceof HTMLElement) target.click();
		}, 800);
		return () => clearTimeout(timer);
	}, [requested]);

	return (
		<DirectionProvider direction="ltr" locale="en">
			<SafeAreaProvider>
				<ThemeProvider>
					<TextScaleProvider>
						<ScrollView
							className="bg-canvas"
							style={{ maxWidth: width, flex: 1 }}
						>
							<View className="gap-3 px-4 py-3">
								{selectedGrids.length > 0 && parts ? (
									<Markdown
										text={parts.text}
										assistantParts={parts[LIVE_INLINE_UI]}
										imageGridContext={{
											sessionId: "6714def86197",
											messageId: "visual-grid-row",
											loadInlineImage,
										}}
									/>
								) : null}
							</View>
						</ScrollView>
					</TextScaleProvider>
				</ThemeProvider>
			</SafeAreaProvider>
		</DirectionProvider>
	);
}

registerRootComponent(ImageGridFixture);
