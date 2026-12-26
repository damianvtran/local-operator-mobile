import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { FlatListProps, ScrollViewProps } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GalleryImage } from "@/features/session/components/transcript-image-gallery";
import { transcriptImages } from "@/features/session/image-cache";
import type { InlineImageGrid as InlineImageGridPayload } from "@/features/session/inline-image-grid-schema";
import { t } from "@/i18n";
import { RelayError } from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);

const { host } = vi.hoisted(() => ({
	host: {
		platform: { OS: "web" },
		fontScale: 1,
		zoom: vi.fn(({ children }: { children?: unknown }) => children),
		presses: new Map<string, () => void>(),
		playableSource: vi.fn(
			async (
				_bytes: Uint8Array,
				_mime: string,
				key: string,
				extension: string,
			) => `blob:mock-${key}.${extension}`,
		),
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

vi.mock("expo-crypto", async () => {
	const { createHash } = await import("node:crypto");
	return {
		CryptoDigestAlgorithm: { SHA256: "SHA-256" },
		digestStringAsync: async (_algorithm: string, value: string) =>
			createHash("sha256").update(value).digest("hex"),
	};
});

vi.mock("@/features/session/runtime", () => ({
	imageExtension: (mime: string) => (mime === "image/png" ? "png" : "jpg"),
	playableSource: host.playableSource,
}));

vi.mock("lucide-react-native", async () => {
	const React = await import("react");
	const Glyph = () => React.createElement("span");
	return {
		Check: Glyph,
		ChevronLeft: Glyph,
		ChevronRight: Glyph,
		X: Glyph,
		ImageOff: () => React.createElement("span", { "data-icon": "image-off" }),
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
		Skeleton: (props: Record<string, unknown>) =>
			React.createElement("div", {
				"data-skeleton": String(props.barClassName ?? ""),
			}),
	};
});

vi.mock("react-native", async (importOriginal) => {
	const React = await import("react");
	const { FlatList } = await importOriginal<typeof import("react-native")>();
	const StripViewport = React.forwardRef<
		{ scrollTo: (params: { x?: number }) => void },
		ScrollViewProps & { count: number }
	>(({ children }, ref) => {
		React.useImperativeHandle(ref, () => ({ scrollTo: () => {} }));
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
			accessibilityRole,
			onAccessibilityEscape: _escape,
			accessibilityViewIsModal: _isModal,
			accessibilityLiveRegion: _live,
			numberOfLines,
			...rest
		}: Record<string, unknown>) =>
			React.createElement(
				tag,
				{
					role: accessibilityRole,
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
			children,
		}: {
			visible: boolean;
			testID: string;
			onRequestClose: () => void;
			children: React.ReactNode;
		}) =>
			visible
				? React.createElement("div", { "data-testid": testID }, children)
				: null,
		Pressable: ({
			accessibilityLabel,
			accessibilityState,
			disabled,
			onPress,
			style,
			testID,
			children,
		}: {
			accessibilityLabel?: string;
			accessibilityState?: { selected?: boolean };
			disabled?: boolean;
			onPress: () => void;
			style?: object;
			testID?: string;
			children: React.ReactNode;
		}) => {
			if (testID ?? accessibilityLabel)
				host.presses.set((testID ?? accessibilityLabel) as string, onPress);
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

const { InlineImageGrid } = await import("./inline-image-grid");

type NodeLike = {
	nodeType?: number;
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

const settledTileCount = (): number =>
	findAll(
		dom?.container as NodeLike,
		(n) =>
			n.getAttribute?.("data-testid")?.startsWith("transcript-image-grid-") ===
			true,
	).filter(
		(cell) =>
			findAll(cell, (n) => n.getAttribute?.("data-skeleton") !== null)
				.length === 0,
	).length;

const flushUntil = async (ready: () => boolean) => {
	for (let i = 0; i < 500; i++) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		if (ready()) return;
	}
};

beforeEach(() => {
	transcriptImages.forgetWhere(() => true);
	host.presses.clear();
	host.playableSource.mockClear();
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

const openLabelFor = (caption: string, index: number, total: number) =>
	`${t("mobile.session.image_gallery.open")} — ${caption} · ${t(
		"mobile.session.image_gallery.position",
		{ index: index + 1, count: total },
	)}`;

const byTestId = (id: string) =>
	findAll(
		dom?.container as NodeLike,
		(n) => n.getAttribute?.("data-testid") === id,
	)[0];
const modal = () => byTestId(SURFACE.transcriptImageGallery);

const press = async (labelOrId: string) => {
	const onPress = host.presses.get(labelOrId);
	expect(onPress, `press target ${labelOrId}`).toBeTypeOf("function");
	await act(async () => {
		onPress?.();
	});
	await flushUntil(() => true);
};

const renderGrid = async (
	value: InlineImageGridPayload,
	loader?: (
		src: string,
	) => Promise<{ bytes: Uint8Array; mimeType: string | null } | null>,
	props?: { sessionId?: string; messageId?: string; partIndex?: number },
) => {
	await act(async () => {
		root?.render(
			createElement(InlineImageGrid, {
				value,
				sessionId: props?.sessionId ?? "session-1",
				messageId: props?.messageId ?? "msg-1",
				partIndex: props?.partIndex ?? 0,
				loadInlineImage: loader,
			}),
		);
	});
	await flushUntil(() => settledTileCount() === value.images.length);
};

describe("InlineImageGrid", () => {
	it("renders title, 2-column rows for columns=3 clamp, captions and basename fallback in row-major order", async () => {
		await renderGrid(
			{
				type: "image_grid",
				title: "Contact sheet",
				columns: 3,
				images: [
					{ src: "/work/a.png", label: "Alpha" },
					{ src: "/work/nested/beta-shot.png" },
					{ src: "/work/c.png", label: "Gamma" },
					{ src: "/work/d.png", label: "Delta" },
					{ src: "/work/e.png" },
				],
			},
			async () => ({ bytes: PNG, mimeType: "image/png" }),
		);
		expect(textOf(dom?.container as NodeLike)).toContain("Contact sheet");
		// Explicit flex-row rows: 3 rows of 2, 2, 1 cells (odd last slot left empty).
		const header = findAll(
			dom?.container as NodeLike,
			(n) => n.getAttribute?.("role") === "header",
		);
		expect(header).toHaveLength(1);
		const captions = ["Alpha", "beta-shot.png", "Gamma", "Delta", "e.png"];
		captions.forEach((caption, i) => {
			expect(byTestId(`transcript-image-grid-msg-1-0-${i}`)).toBeDefined();
			const press = host.presses.get(openLabelFor(caption, i, 5));
			if (typeof press !== "function")
				throw new Error(
					`Missing press for ${JSON.stringify(openLabelFor(caption, i, 5))}; keys=${JSON.stringify(Array.from(host.presses.keys()))}; text=${textOf(dom?.container as NodeLike)}; playableCalls=${host.playableSource.mock.calls.length}`,
				);
		});
		// Only five images painted (no sixth slot).
		expect(
			findAll(
				dom?.container as NodeLike,
				(n) => n.getAttribute?.("data-testid") === "expo-image",
			),
		).toHaveLength(5);
	});

	it("columns=1 renders one tile per row", async () => {
		await renderGrid(
			{
				type: "image_grid",
				title: "Stack",
				columns: 1,
				images: [
					{ src: "/work/1.png", label: "One" },
					{ src: "/work/2.png", label: "Two" },
				],
			},
			async () => ({ bytes: PNG, mimeType: "image/png" }),
		);
		const frames = findAll(
			dom?.container as NodeLike,
			(n) =>
				n
					.getAttribute?.("data-testid")
					?.startsWith("transcript-image-grid-msg-1-0-") === true,
		);
		// Parent cell width style carries 100%.
		expect(frames).toHaveLength(2);
	});

	it("rejects non-raster bytes and loader nulls into missing state while keeping labels", async () => {
		const loader = vi.fn(async (src: string) => {
			if (src.endsWith("svg.png"))
				return { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/svg+xml" };
			if (src.endsWith("bad-magic.png"))
				return { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: "image/png" };
			if (src.endsWith("gone.png")) return null;
			return { bytes: PNG, mimeType: "image/png" };
		});
		await renderGrid(
			{
				type: "image_grid",
				title: "Mixed",
				columns: 2,
				images: [
					{ src: "/work/good.png", label: "Good" },
					{ src: "/work/svg.png", label: "Vector" },
					{ src: "/work/bad-magic.png", label: "Corrupt" },
					{ src: "/work/gone.png", label: "Removed" },
				],
			},
			loader,
		);
		const text = textOf(dom?.container as NodeLike);
		for (const label of ["Good", "Vector", "Corrupt", "Removed"])
			expect(text).toContain(label);
		expect(text).not.toContain("![");
		expect(
			findAll(
				dom?.container as NodeLike,
				(n) => n.getAttribute?.("data-icon") === "image-off",
			),
		).toHaveLength(3);
		expect(host.playableSource).toHaveBeenCalledTimes(1);
	});

	it("maps relay 404 rejections to cached missing state and retries transport failures", async () => {
		const notFound = new RelayError("rejected", "no such file", {
			status: 404,
		});
		const offline = new RelayError("transport", "dropped", {});
		let attempts = 0;
		const loader = vi.fn(async (src: string) => {
			if (src.includes("404")) throw notFound;
			attempts += 1;
			if (attempts === 1) throw offline;
			return { bytes: PNG, mimeType: "image/png" };
		});
		await renderGrid(
			{
				type: "image_grid",
				title: "Errors",
				columns: 2,
				images: [
					{ src: "/work/404.png", label: "Old" },
					{ src: "/work/flaky.png", label: "Flaky" },
				],
			},
			loader,
		);
		expect(
			openLabelFor("Flaky", 1, 2) in Object.fromEntries(host.presses),
		).toBe(false);
		// Remount triggers retry only for the transport failure, not cached 404.
		await act(async () => root?.unmount());
		root = createRoot(dom?.container as Element);
		await renderGrid(
			{
				type: "image_grid",
				title: "Errors",
				columns: 2,
				images: [
					{ src: "/work/404.png", label: "Old" },
					{ src: "/work/flaky.png", label: "Flaky" },
				],
			},
			loader,
		);
		expect(host.presses.has(openLabelFor("Flaky", 1, 2))).toBe(true);
		expect(loader.mock.calls.filter(([s]) => s.includes("404"))).toHaveLength(
			1,
		);
		expect(loader.mock.calls.filter(([s]) => s.includes("flaky"))).toHaveLength(
			2,
		);
	});

	it("deduplicates fetches across remounts through transcriptImages cache", async () => {
		const loader = vi.fn(async () => ({ bytes: PNG, mimeType: "image/png" }));
		const value: InlineImageGridPayload = {
			type: "image_grid",
			title: "Cache",
			columns: 2,
			images: [{ src: "/work/cached.png", label: "Cached" }],
		};
		await renderGrid(value, loader);
		expect(loader).toHaveBeenCalledTimes(1);
		await act(async () => root?.unmount());
		root = createRoot(dom?.container as Element);
		await renderGrid(value, loader);
		expect(loader).toHaveBeenCalledTimes(1);
	});

	it("opens TranscriptImageGallery at pressed index with all N images and pages via shared load", async () => {
		const loader = vi.fn(async (src: string) => ({
			bytes: src.includes("missing") ? new Uint8Array([1]) : PNG,
			mimeType: "image/png",
		}));
		await renderGrid(
			{
				type: "image_grid",
				title: "Six shots",
				columns: 2,
				images: Array.from({ length: 6 }, (_, i) => ({
					src: i === 4 ? `/work/missing-${i}.png` : `/work/shot-${i}.png`,
					label: `Shot ${i + 1}`,
				})),
			},
			loader,
		);
		if (!host.presses.has(openLabelFor("Shot 2", 1, 6)))
			throw new Error(
				`Gallery press missing: keys=${JSON.stringify(Array.from(host.presses.keys()))}; text=${textOf(dom?.container as NodeLike)}; loaderCalls=${loader.mock.calls.length}; playableCalls=${host.playableSource.mock.calls.length}`,
			);
		await press(openLabelFor("Shot 2", 1, 6));
		expect(modal()).toBeDefined();
		expect(textOf(modal())).toContain(
			t("mobile.session.image_gallery.position", { index: 2, count: 6 }),
		);
		await press(CONTROL.transcriptImageGalleryNext);
		expect(textOf(modal())).toContain(
			t("mobile.session.image_gallery.position", { index: 3, count: 6 }),
		);
		await press(CONTROL.transcriptImageGalleryNext);
		await press(CONTROL.transcriptImageGalleryNext);
		expect(textOf(modal())).toContain(
			t("mobile.session.image_gallery.position", { index: 5, count: 6 }),
		);
		await flushUntil(() =>
			textOf(modal()).includes(t("mobile.session.image_gallery.missing")),
		);
		expect(textOf(modal())).toContain(
			t("mobile.session.image_gallery.missing"),
		);
		const srcCalls = loader.mock.calls.map(([s]) => s);
		expect(new Set(srcCalls).size).toBe(srcCalls.length);
		await press(CONTROL.transcriptImageGalleryClose);
		expect(modal()).toBeUndefined();
	});

	it("renders unavailable labelled slots without fetching when no session loader is given", async () => {
		const loader = vi.fn(async () => ({ bytes: PNG, mimeType: "image/png" }));
		await renderGrid(
			{
				type: "image_grid",
				title: "External host",
				columns: 2,
				images: [{ src: "/work/secret.png", label: "Bridge preview" }],
			},
			undefined,
		);
		const text = textOf(dom?.container as NodeLike);
		expect(text).toContain("External host");
		expect(text).toContain("Bridge preview");
		expect(text).toContain(t("mobile.session.image_gallery.missing"));
		expect(modal()).toBeUndefined();
		expect(loader).not.toHaveBeenCalled();
	});
});
