import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SupplementClient } from "@/features/session/components/supplement-block";
import { beatFromWire } from "@/features/session/supplements";

const host = vi.hoisted(() => ({
	loads: [] as ((entryId: string, index: number) => Promise<string | null>)[],
	loadFile: vi.fn(),
	playableSource: vi.fn(
		async (
			_bytes: Uint8Array,
			_mime: string,
			_key: string,
			_extension: string,
		) => "blob:synthetic",
	),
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
vi.mock("expo-crypto", async () => {
	const { createHash } = await import("node:crypto");
	return {
		CryptoDigestAlgorithm: { SHA256: "SHA-256" },
		digestStringAsync: async (_algorithm: string, value: string) =>
			createHash("sha256").update(value).digest("hex"),
	};
});
vi.mock("@/i18n", () => ({ t: (key: string) => key }));
vi.mock("@/ui/a11y", () => ({
	transcriptImageId: (id: string, index: number) => `${id}-${index}`,
}));

import { MarkdownImage } from "@/features/session/components/markdown-image";

const SHA256_HEX = /^[0-9a-f]{64}$/;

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

const render = (src: string, client: SupplementClient | undefined) => {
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
	return host.loads[0] ?? null;
};

describe("MarkdownImage authenticated loading", () => {
	beforeEach(() => {
		host.loadFile.mockReset();
		host.playableSource.mockClear();
	});

	it("does not mount a loader or fetch an unmatched destination", () => {
		const client = { loadFile: host.loadFile } as unknown as SupplementClient;
		expect(render("/workspace/artifacts/missing.png", client)).toBeNull();
		expect(host.loads).toHaveLength(0);
		expect(host.loadFile).not.toHaveBeenCalled();
		expect(host.playableSource).not.toHaveBeenCalled();
	});

	it("does not mount a loader without supplement capability", () => {
		expect(render("/workspace/artifacts/guide.png", undefined)).toBeNull();
		expect(host.loads).toHaveLength(0);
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
		if (load === null)
			throw new Error("recorded image loader was not rendered");
		await expect(load("ignored", 0)).resolves.toBe("blob:synthetic");
		expect(host.loadFile).toHaveBeenCalledWith("job-1", 1);
		expect(host.playableSource.mock.calls[0]?.[2]).toMatch(SHA256_HEX);

		host.loadFile.mockResolvedValue({
			bytes: new Uint8Array([1, 2, 3]),
			mimeType: "image/svg+xml",
		});
		await expect(load("ignored", 0)).resolves.toBeNull();
		expect(host.playableSource).toHaveBeenCalledTimes(1);
	});
});
