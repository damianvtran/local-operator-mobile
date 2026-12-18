import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { SupplementClient } from "@/features/session/components/supplement-block";
import { beatFromWire } from "@/features/session/supplements";

const host = vi.hoisted(() => ({
	loads: [] as ((entryId: string, index: number) => Promise<string | null>)[],
	loadFile: vi.fn(),
	playableSource: vi.fn(async () => "blob:synthetic"),
}));

vi.mock("@/features/session/components/transcript-image", async () => {
	const React = await import("react");
	return {
		TranscriptImage: (props: {
			load: (entryId: string, index: number) => Promise<string | null>;
		}) => {
			host.loads.push(props.load);
			return React.createElement("span", { "data-image": "markdown" });
		},
	};
});
vi.mock("@/features/session/runtime", () => ({
	imageExtension: () => "png",
	playableSource: host.playableSource,
}));
vi.mock("@/i18n", () => ({ t: (key: string) => key }));
vi.mock("@/ui/a11y", () => ({
	transcriptImageId: (id: string, index: number) => `${id}-${index}`,
}));

import { MarkdownImage } from "@/features/session/components/markdown-image";

const beat = () => {
	const parsed = beatFromWire({
		anchor: "answer-1",
		job: "job-1",
		version: 4,
		state: "done",
		files: [
			null,
			{ path: "artifacts/guide.png", name: "guide.png", kind: "image" },
		],
	});
	if (parsed === null) throw new Error("synthetic beat did not parse");
	return parsed;
};

const render = (src: string, client: SupplementClient) => {
	host.loads.length = 0;
	renderToStaticMarkup(
		createElement(MarkdownImage, {
			block: { kind: "image", alt: "Guide", src },
			context: {
				sessionId: "session-1",
				messageId: "answer-1",
				cwd: "/workspace",
				beat: beat(),
				client,
			},
			index: 2,
		}),
	);
	const load = host.loads[0];
	if (load === undefined) throw new Error("image loader was not rendered");
	return load;
};

describe("MarkdownImage authenticated loading", () => {
	it("does not fetch an unmatched destination", async () => {
		host.loadFile.mockReset();
		const client = { loadFile: host.loadFile } as unknown as SupplementClient;
		const load = render("/workspace/artifacts/missing.png", client);
		await expect(load("ignored", 0)).resolves.toBeNull();
		expect(host.loadFile).not.toHaveBeenCalled();
	});

	it("uses the original wire index and rejects non-raster bytes", async () => {
		host.loadFile.mockReset();
		host.loadFile.mockResolvedValue({
			bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			mimeType: "image/png",
		});
		const client = { loadFile: host.loadFile } as unknown as SupplementClient;
		const load = render("/workspace/artifacts/guide.png", client);
		await expect(load("ignored", 0)).resolves.toBe("blob:synthetic");
		expect(host.loadFile).toHaveBeenCalledWith("job-1", 1);

		host.loadFile.mockResolvedValue({
			bytes: new Uint8Array([1, 2, 3]),
			mimeType: "image/svg+xml",
		});
		await expect(load("ignored", 0)).resolves.toBeNull();
		expect(host.playableSource).toHaveBeenCalledTimes(1);
	});
});
