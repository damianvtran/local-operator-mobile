import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { FlatListProps, ScrollViewProps } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GalleryImage } from "@/features/session/components/transcript-image-gallery";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

const { host, viewportWidth, tilePitch } = vi.hoisted(() => ({
	viewportWidth: 366, // 390pt window less two 12pt rail gutters
	tilePitch: 64, // 48pt web touch floor + 8pt tile + 8pt gap
	host: {
		platform: { OS: "web" },
		fontScale: 1,
		zoom: vi.fn(({ children }: ScrollViewProps) => children),
		presses: new Map<string, () => void>(),
		skeletonPaints: 0,
		requestClose: undefined as (() => void) | undefined,
		stripOffset: 0,
		firstStripLabels: undefined as string[] | undefined,
	},
}));

vi.mock("expo-image", async () => {
	const React = await import("react");
	return {
		Image: (props: Record<string, unknown>) =>
			React.createElement("img", {
				"data-testid": "expo-image",
				"data-uri": (props.source as { uri: string }).uri,
				alt: String(props.accessibilityLabel ?? ""),
			}),
	};
});

vi.mock("lucide-react-native", async () => {
	const React = await import("react");
	const Glyph = () => React.createElement("span");
	return {
		Check: Glyph,
		ChevronLeft: Glyph,
		ChevronRight: Glyph,
		X: Glyph,
		ImageOff: (props: Record<string, unknown>) =>
			React.createElement("span", {
				"data-icon": "image-off",
				"data-size": String(props.size ?? ""),
				"data-color": String(props.color ?? ""),
			}),
	};
});

vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "#8e949e",
}));

vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock("@/ui/components", async () => {
	const React = await import("react");
	return {
		Skeleton: (props: Record<string, unknown>) => {
			host.skeletonPaints += 1;
			return React.createElement("div", {
				"data-skeleton": String(props.barClassName ?? ""),
			});
		},
	};
});

vi.mock("react-native", async (importOriginal) => {
	const React = await import("react");
	const { FlatList } = await importOriginal<typeof import("react-native")>();
	// Node has no layout engine. Supply only the scroll viewport/events; the
	// production RN Web FlatList still decides which cells to mount.
	const StripViewport = React.forwardRef<
		{ scrollTo: (params: { x?: number }) => void },
		ScrollViewProps & { count: number }
	>(({ children, count, onLayout, onContentSizeChange, onScroll }, ref) => {
		const width = viewportWidth;
		const contentWidth = Math.max(width, count * tilePitch);
		React.useImperativeHandle(ref, () => ({
			scrollTo: ({ x = 0 }) => {
				const offset = Math.max(0, Math.min(x, contentWidth - width));
				if (host.stripOffset === offset) return;
				host.stripOffset = offset;
				// A browser reports scroll after applying the position, not inside scrollTo.
				queueMicrotask(() => {
					const nativeEvent = {
						contentOffset: { x: host.stripOffset, y: 0 },
						contentSize: { width: contentWidth, height: 60 },
						layoutMeasurement: { width, height: 60 },
					};
					onScroll?.({
						nativeEvent,
						timeStamp: performance.now(),
					} as Parameters<NonNullable<ScrollViewProps["onScroll"]>>[0]);
				});
			},
		}));
		React.useEffect(() => {
			host.firstStripLabels ??= findAll(
				modal(),
				(node) => node.getAttribute?.("aria-selected") != null,
			).map((node) => node.getAttribute?.("aria-label") ?? "");
			onLayout?.({
				nativeEvent: { layout: { width, height: 60, x: 0, y: 0 } },
			} as Parameters<NonNullable<ScrollViewProps["onLayout"]>>[0]);
			onContentSizeChange?.(contentWidth, 60);
		}, [contentWidth, onContentSizeChange, onLayout]);
		return React.createElement("div", null, children);
	});
	const makeEl =
		(tag: string) =>
		({
			children,
			style,
			testID,
			accessible: _acc,
			accessibilityLabel,
			onAccessibilityEscape: _escape,
			accessibilityViewIsModal: _isModal,
			accessibilityLiveRegion: _live,
			numberOfLines,
			...rest
		}: Record<string, unknown>) =>
			React.createElement(
				tag,
				{
					"data-testid": testID,
					"aria-label": accessibilityLabel,
					"data-number-of-lines":
						numberOfLines === undefined ? undefined : String(numberOfLines),
					style: Array.isArray(style)
						? Object.assign({}, ...style.filter(Boolean))
						: style,
					...rest,
				},
				children as React.ReactNode,
			);
	return {
		Platform: host.platform,
		I18nManager: { isRTL: false },
		ScrollView: host.zoom,
		useWindowDimensions: () => ({
			width: 390,
			height: 844,
			scale: 1,
			fontScale: host.fontScale,
		}),
		View: makeEl("div"),
		Text: (props: Record<string, unknown>) =>
			makeEl("span")({ ...props, "data-font-scale": String(host.fontScale) }),
		ActivityIndicator: () =>
			React.createElement("span", { role: "progressbar" }),
		Modal: ({
			visible,
			testID,
			onRequestClose,
			children,
		}: {
			visible: boolean;
			testID: string;
			onRequestClose: () => void;
			children: React.ReactNode;
		}) => {
			host.requestClose = onRequestClose;
			return visible
				? React.createElement("div", { "data-testid": testID }, children)
				: null;
		},
		Pressable: ({
			accessibilityLabel,
			accessibilityState,
			disabled,
			onPress,
			style,
			testID,
			children,
		}: {
			accessibilityLabel: string;
			accessibilityState?: { selected?: boolean };
			disabled?: boolean;
			onPress: () => void;
			style?: object;
			testID?: string;
			children: React.ReactNode;
		}) => {
			host.presses.set(testID ?? accessibilityLabel, onPress);
			return React.createElement(
				"button",
				{
					"aria-label": accessibilityLabel,
					"aria-selected": accessibilityState?.selected,
					"data-testid": testID,
					disabled,
					style,
				},
				children,
			);
		},
		FlatList: React.forwardRef<
			InstanceType<typeof FlatList<GalleryImage>>,
			FlatListProps<GalleryImage>
		>((props, ref) => (
			<FlatList
				{...props}
				ref={ref}
				renderScrollComponent={(scrollProps) => (
					<StripViewport {...scrollProps} count={props.data?.length ?? 0} />
				)}
			/>
		)),
	};
});

const { TranscriptImage } = await import(
	"@/features/session/components/transcript-image"
);

type NodeLike = {
	nodeType?: number;
	style?: Record<string, string>;
	nodeValue?: unknown;
	textContent?: unknown;
	childNodes?: NodeLike[];
	getAttribute?: (name: string) => string | null;
};

const textOf = (node: NodeLike | null | undefined): string => {
	if (!node) return "";
	if (node.nodeType === 3) return String(node.nodeValue ?? "");
	const kids = node.childNodes ?? [];
	if (kids.length === 0 && typeof node.textContent === "string") {
		return node.textContent;
	}
	return kids.map(textOf).join("");
};

const findAll = (
	node: NodeLike | null | undefined,
	pred: (n: NodeLike) => boolean,
): NodeLike[] => {
	if (!node) return [];
	const out: NodeLike[] = pred(node) ? [node] : [];
	for (const child of node.childNodes ?? []) out.push(...findAll(child, pred));
	return out;
};

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
	host.platform.OS = "web";
	host.fontScale = 1;
	host.zoom.mockClear();
	host.presses.clear();
	host.skeletonPaints = 0;
	host.requestClose = undefined;
	host.stripOffset = 0;
	host.firstStripLabels = undefined;
	dom = installDomShim();
	const doc = globalThis.document as unknown as {
		createElement: (tag: string) => Record<string, unknown>;
	};
	const origCreate = doc.createElement.bind(doc);
	doc.createElement = (tag: string) => {
		const el = origCreate(tag);
		const attrs = new Map<string, string>();
		el.setAttribute = (k: string, v: string) => {
			attrs.set(k, String(v));
		};
		el.removeAttribute = (k: string) => {
			attrs.delete(k);
		};
		el.getAttribute = (k: string) => attrs.get(k) ?? null;
		return el;
	};
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
});

const byTestId = (testID: string) =>
	findAll(
		dom?.container as NodeLike,
		(n) => n.getAttribute?.("data-testid") === testID,
	)[0];
const labelled = (label: string) =>
	findAll(
		dom?.container as NodeLike,
		(n) => n.getAttribute?.("aria-label") === label,
	);
const modal = () => byTestId(SURFACE.transcriptImageGallery);
const stageUri = () =>
	findAll(modal(), (n) => Boolean(n.getAttribute?.("alt")))[0]?.getAttribute?.(
		"data-uri",
	);
const press = async (labelOrID: string) => {
	const onPress = host.presses.get(labelOrID);
	expect(onPress).toBeTypeOf("function");
	await act(async () => onPress?.());
};
const draw = async (props: React.ComponentProps<typeof TranscriptImage>) => {
	await act(async () => root?.render(createElement(TranscriptImage, props)));
};
const base = {
	entryId: "viewer-entry",
	index: 4,
	mimeType: "image/png",
	testID: "transcript-image-viewer-entry-4",
};

describe("TranscriptImage gallery", () => {
	it("fills the iOS zoom viewport before any layout event on open, slide change and reopen", async () => {
		host.platform.OS = "ios";
		const load = async (_entry: string, index: number) =>
			`file:///${index}.png`;

		// Don't dispatch onLayout: native centering can already have inset the
		// viewport by half its height if the first content frame is empty.
		const expectStage = (index: number) => {
			expect(stageUri()).toBe(`file:///${index}.png`);
			const zoom = host.zoom.mock.calls[0]?.[0];
			expect(zoom?.contentContainerStyle).toEqual({ flex: 1 });
			expect(zoom?.centerContent).not.toBe(true);
			expect(zoom?.onLayout).toBeUndefined();
			expect(zoom).toMatchObject({
				minimumZoomScale: 1,
				maximumZoomScale: 4,
				contentInsetAdjustmentBehavior: "never",
				children: {
					props: {
						contentFit: "contain",
						style: { width: "100%", height: "100%" },
					},
				},
			});
			host.zoom.mockClear();
		};
		await draw({ ...base, load });
		await press("Open image");
		expectStage(4);
		await press(CONTROL.transcriptImageGalleryClose);
		expect(modal()).toBeUndefined();
		await draw({ ...base, load, group: [{ index: 4 }, { index: 8 }] });
		await press("Open image");
		expectStage(4);
		await press(CONTROL.transcriptImageGalleryNext);
		expectStage(8);
	});

	it("opens a single resolved image without gallery chrome and reuses its authenticated source", async () => {
		const load = vi.fn(async () => "blob:authenticated-image");
		await draw({ ...base, load });
		expect(labelled("Open image")).toHaveLength(1);
		expect(modal()).toBeUndefined();
		await press("Open image");
		expect(stageUri()).toBe("blob:authenticated-image");
		expect(labelled("Image viewer")).toHaveLength(1);
		expect(labelled("Previous image")).toHaveLength(0);
		expect(labelled("Next image")).toHaveLength(0);
		expect(textOf(modal())).toBe("");
		expect(load.mock.calls).toEqual([["viewer-entry", 4]]);
		await press(CONTROL.transcriptImageGalleryClose);
		expect(modal()).toBeUndefined();
		expect(labelled("Open image")).toHaveLength(1);
	});

	it("uses Markdown alt for one image and retains positions for a group", async () => {
		const load = vi.fn(async () => "blob:alt-image");
		await draw({ ...base, load, alt: "Guide" });
		await press("Guide — Open image");
		expect(
			findAll(modal(), (node) => node.getAttribute?.("alt") === "Guide"),
		).toHaveLength(1);
		expect(
			findAll(modal(), (node) => node.getAttribute?.("alt") === "Image"),
		).toHaveLength(0);
		await press(CONTROL.transcriptImageGalleryClose);

		await draw({
			...base,
			load,
			alt: "Guide",
			group: [
				{ index: 4, alt: "Guide" },
				{ index: 8, alt: "Other" },
			],
		});
		await press("Guide — Open image");
		expect(
			findAll(modal(), (node) => node.getAttribute?.("alt") === "Image 1 of 2"),
		).toHaveLength(1);
		expect(textOf(modal())).toContain("Image 1 of 2");
	});

	it.each([1, 2])(
		"renders all fitting thumbnails when opened directly at index %i",
		async (index) => {
			const load = vi.fn(async () => "blob:picked");
			await draw({
				...base,
				index,
				load,
				group: [{ index: 0 }, { index: 1 }, { index: 2 }],
			});
			await press("Open image");
			expect(host.firstStripLabels).toEqual([
				"Image 1 of 3",
				"Image 2 of 3",
				"Image 3 of 3",
			]);
			for (let tile = 0; tile < 3; tile++) {
				expect(
					labelled(`Image ${tile + 1} of 3`)[0]?.getAttribute?.(
						"aria-selected",
					),
				).toBe(String(tile === index));
			}
			expect(host.stripOffset).toBe(0);
			expect(load.mock.calls).toEqual([[base.entryId, index]]);
		},
	);

	it("reveals the last selected tile in an overflowing strip and follows navigation without prefetching", async () => {
		const count = 300;
		const load = vi.fn(async () => "blob:picked");
		await draw({
			...base,
			index: count - 1,
			load,
			group: Array.from({ length: count }, (_, index) => ({ index })),
		});
		await press("Open image");
		expect(host.firstStripLabels).toContain(`Image ${count - 5} of ${count}`);
		expect(
			labelled(`Image ${count} of ${count}`)[0]?.getAttribute?.(
				"aria-selected",
			),
		).toBe("true");
		expect(labelled(`Image ${count - 5} of ${count}`)).toHaveLength(1);
		expect(labelled(`Image 1 of ${count}`)).toHaveLength(0);
		expect(host.stripOffset).toBe(count * tilePitch - viewportWidth);
		expect(load.mock.calls).toEqual([[base.entryId, count - 1]]);
		for (let previous = 1; previous <= 4; previous++) {
			await press(CONTROL.transcriptImageGalleryPrevious);
		}
		expect(
			labelled(`Image ${count - 4} of ${count}`)[0]?.getAttribute?.(
				"aria-selected",
			),
		).toBe("true");
		expect(host.stripOffset).toBe(
			(count - 4.5) * tilePitch - viewportWidth / 2,
		);
		expect(load.mock.calls).toEqual(
			Array.from({ length: 5 }, (_, index) => [
				base.entryId,
				count - 1 - index,
			]),
		);
	});

	it("opens the pressed later sibling, stops at both boundaries and reopens on that sibling", async () => {
		const load = vi.fn(
			async (entryId: string, index: number) =>
				`file:///${entryId}-${index}.png`,
		);
		await draw({
			...base,
			load,
			group: [
				{ index: 7 },
				{ entryId: "screenshot-tool", index: 0 },
				{ index: 4 },
			],
		});
		await press("Open image");
		expect(stageUri()).toBe("file:///viewer-entry-4.png");
		expect(textOf(modal())).toContain("Image 3 of 3");
		expect(labelled("Image 3 of 3")[0]?.getAttribute?.("aria-selected")).toBe(
			"true",
		);
		expect(
			byTestId(CONTROL.transcriptImageGalleryNext)?.getAttribute?.("disabled"),
		).toBe("");
		await press(CONTROL.transcriptImageGalleryNext);
		expect(stageUri()).toBe("file:///viewer-entry-4.png");
		// The two cold filmstrip tiles did not ask the resolver for full assets.
		expect(load.mock.calls).toEqual([["viewer-entry", 4]]);
		await press(CONTROL.transcriptImageGalleryPrevious);
		expect(stageUri()).toBe("file:///screenshot-tool-0.png");
		expect(textOf(modal())).toContain("Image 2 of 3");
		await press("Image 1 of 3");
		expect(
			byTestId(CONTROL.transcriptImageGalleryPrevious)?.getAttribute?.(
				"disabled",
			),
		).toBe("");
		await press(CONTROL.transcriptImageGalleryPrevious);
		expect(stageUri()).toBe("file:///viewer-entry-7.png");
		await act(async () => host.requestClose?.());
		expect(modal()).toBeUndefined();
		await press("Open image");
		expect(stageUri()).toBe("file:///viewer-entry-4.png");
		expect(load.mock.calls).toEqual([
			["viewer-entry", 4],
			["screenshot-tool", 0],
			["viewer-entry", 7],
		]);
	});

	it("shows an unavailable selected sibling and can navigate back without leaking a preceding source", async () => {
		const load = vi.fn(async (_entry: string, index: number) =>
			index === 4 ? "blob:old-scope" : null,
		);
		const props = { ...base, load, group: [{ index: 4 }, { index: 8 }] };
		await draw(props);
		await press("Open image");
		await press(CONTROL.transcriptImageGalleryNext);
		expect(stageUri()).toBeUndefined();
		expect(textOf(modal())).toContain("Image no longer available.");
		await press(CONTROL.transcriptImageGalleryPrevious);
		expect(stageUri()).toBe("blob:old-scope");
		const replacement = { ...props, load: async () => "blob:new-scope" };
		await draw(replacement);
		expect(modal()).toBeUndefined();
		await draw(props);
		expect(modal()).toBeUndefined();
		await draw(replacement);
		await press("Open image");
		expect(stageUri()).toBe("blob:new-scope");
		expect(load.mock.calls).toEqual([
			["viewer-entry", 4],
			["viewer-entry", 8],
		]);
	});
});

describe("TranscriptImage inline state", () => {
	it("reserves 160pt while loading and remounts from cache without a skeleton or another request", async () => {
		let finish!: (uri: string) => void;
		const pending = new Promise<string>((resolve) => {
			finish = resolve;
		});
		const load = vi.fn(() => pending);
		const props = { ...base, load };
		await draw(props);
		expect(byTestId(base.testID)?.style?.height).toBe("160px");
		expect(
			findAll(
				dom?.container as NodeLike,
				(n) => n.getAttribute?.("data-skeleton") === "h-40",
			),
		).toHaveLength(1);
		expect(labelled("Open image")).toHaveLength(0);
		await act(async () => finish("blob:resolved"));
		expect(byTestId(base.testID)?.style?.height).toBe("160px");
		expect(labelled("Open image")).toHaveLength(1);
		await act(async () => root?.render(null));
		const skeletonPaints = host.skeletonPaints;
		await draw(props);
		expect(labelled("Open image")).toHaveLength(1);
		expect(host.skeletonPaints).toBe(skeletonPaints);
		expect(load.mock.calls).toEqual([["viewer-entry", 4]]);
	});
});

describe("TranscriptImage missing-image fallback (D2)", () => {
	it("renders a centered ImageOff icon on bg-sunken without clipped text when compact && missing", async () => {
		const loadMissing = async () => null;
		await act(async () => {
			root?.render(
				createElement(TranscriptImage, {
					entryId: "m1:c1",
					index: 0,
					mimeType: "image/png",
					load: loadMissing,
					testID: "transcript-image-m1:c1-0",
					compact: true,
				}),
			);
			await Promise.resolve();
			await Promise.resolve();
		});

		const icons = findAll(
			dom?.container as NodeLike,
			(n) => n.getAttribute?.("data-icon") === "image-off",
		);
		expect(icons).toHaveLength(1);
		expect(icons[0]?.getAttribute?.("data-size")).toBe("18");
		expect(byTestId("transcript-image-m1:c1-0")?.style?.height).toBe("56px");
		expect(labelled("Open image")).toHaveLength(0);

		const labelledBox = findAll(
			dom?.container as NodeLike,
			(n) => n.getAttribute?.("aria-label") === "Image no longer available.",
		);
		expect(labelledBox).toHaveLength(1);
		expect(labelledBox[0]?.getAttribute?.("class") ?? "").toContain(
			"bg-sunken",
		);
		// No visible text inside the 56x56 compact box that would overflow/clip.
		expect(textOf(dom?.container as NodeLike)).toBe("");
	});

	it("keeps the full readable missing-image sentence for expanded 160pt frames", async () => {
		const loadMissing = async () => null;
		await act(async () => {
			root?.render(
				createElement(TranscriptImage, {
					entryId: "m1:c2",
					index: 0,
					mimeType: "image/png",
					load: loadMissing,
					testID: "transcript-image-m1:c2-0",
					compact: false,
				}),
			);
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(
			findAll(
				dom?.container as NodeLike,
				(n) => n.getAttribute?.("data-icon") === "image-off",
			),
		).toHaveLength(0);
		expect(textOf(dom?.container as NodeLike)).toBe(
			"Image no longer available.",
		);
		expect(byTestId("transcript-image-m1:c2-0")?.style?.height).toBe("160px");
		expect(labelled("Open image")).toHaveLength(0);
	});

	it("keeps alt-prefixed copy uncapped at 200% without moving the 160pt frame", async () => {
		host.fontScale = 2;
		let finish!: (uri: string | null) => void;
		const pending = new Promise<string | null>((resolve) => {
			finish = resolve;
		});
		const copy = "Guide — Image no longer available.";
		await draw({
			...base,
			load: () => pending,
			alt: "Guide",
			missingText: copy,
		});
		expect(byTestId(base.testID)?.style?.height).toBe("160px");
		expect(
			findAll(
				dom?.container as NodeLike,
				(node) => node.getAttribute?.("data-skeleton") === "h-40",
			),
		).toHaveLength(1);

		await act(async () => {
			finish(null);
			await pending;
		});
		expect(byTestId(base.testID)?.style?.height).toBe("160px");
		const text = findAll(
			dom?.container as NodeLike,
			(node) =>
				node.getAttribute?.("data-font-scale") === "2" && textOf(node) === copy,
		);
		expect(text).toHaveLength(1);
		expect(text[0]?.getAttribute?.("data-number-of-lines")).toBeNull();
		expect(labelled("Open image")).toHaveLength(0);
	});
});
