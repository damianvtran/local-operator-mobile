import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	presses: new Map<string, () => void>(),
	skeletonPaints: 0,
	requestClose: undefined as (() => void) | undefined,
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

vi.mock("react-native", async () => {
	const React = await import("react");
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
			numberOfLines: _lines,
			...rest
		}: Record<string, unknown>) =>
			React.createElement(
				tag,
				{
					"data-testid": testID,
					"aria-label": accessibilityLabel,
					style: Array.isArray(style)
						? Object.assign({}, ...style.filter(Boolean))
						: style,
					...rest,
				},
				children as React.ReactNode,
			);
	return {
		Platform: { OS: "android" },
		View: makeEl("div"),
		Text: makeEl("span"),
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
		FlatList: ({
			data,
			renderItem,
			keyExtractor,
		}: {
			data: readonly { entryId: string; index: number }[];
			renderItem: (props: {
				item: { entryId: string; index: number };
				index: number;
			}) => React.ReactNode;
			keyExtractor: (item: { entryId: string; index: number }) => string;
		}) =>
			React.createElement(
				"div",
				null,
				data.map((item, index) =>
					React.createElement(
						React.Fragment,
						{ key: keyExtractor(item) },
						renderItem({ item, index }),
					),
				),
			),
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
	host.presses.clear();
	host.skeletonPaints = 0;
	host.requestClose = undefined;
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
});
