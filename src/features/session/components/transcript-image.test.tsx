import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

vi.mock("expo-image", async () => {
	const React = await import("react");
	return {
		Image: (props: Record<string, unknown>) =>
			React.createElement("img", {
				"data-testid": "expo-image",
				alt: String(props.accessibilityLabel ?? ""),
			}),
	};
});

vi.mock("lucide-react-native", async () => {
	const React = await import("react");
	return {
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

vi.mock("@/ui/components", async () => {
	const React = await import("react");
	return {
		Skeleton: (props: Record<string, unknown>) =>
			React.createElement("div", {
				"data-skeleton": String(props.barClassName ?? ""),
			}),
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
		View: makeEl("div"),
		Text: makeEl("span"),
	};
});

const { TranscriptImage } = await import(
	"@/features/session/components/transcript-image"
);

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

beforeEach(() => {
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
	});
});
