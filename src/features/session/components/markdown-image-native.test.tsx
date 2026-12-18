import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SupplementClient } from "@/features/session/components/supplement-block";
import { beatFromWire } from "@/features/session/supplements";

const host = vi.hoisted(() => ({
	loads: [] as ((entryId: string, index: number) => Promise<string | null>)[],
	files: new Map<string, Uint8Array>(),
	writes: [] as string[],
	loadFile: vi.fn(),
}));

vi.mock("react-native", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react-native")>();
	return { ...actual, Platform: { ...actual.Platform, OS: "ios" } };
});
vi.mock("@/state", () => ({ createProjectionStore: () => ({}) }));
vi.mock("@/relay", () => ({
	isRelayMissing: () => false,
	RelayError: class extends Error {},
}));
vi.mock("expo-file-system", () => {
	class Directory {
		uri: string;
		exists = false;
		constructor(base: unknown, child: string) {
			this.uri = `${String(base)}/${child}`;
		}
		create() {
			this.exists = true;
		}
	}
	class File {
		uri: string;
		constructor(directory: Directory, name: string) {
			this.uri = `${directory.uri}/${name}`;
		}
		get exists() {
			return host.files.has(this.uri);
		}
		create() {
			host.files.set(this.uri, new Uint8Array());
		}
		write(bytes: Uint8Array) {
			host.files.set(this.uri, new Uint8Array(bytes));
			host.writes.push(this.uri);
		}
	}
	return { Paths: { cache: "mock://cache" }, Directory, File };
});
vi.mock("expo-crypto", async () => {
	const { createHash } = await import("node:crypto");
	return {
		CryptoDigestAlgorithm: { SHA256: "SHA-256" },
		digestStringAsync: async (_algorithm: string, value: string) =>
			createHash("sha256").update(value).digest("hex"),
	};
});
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
vi.mock("@/i18n", () => ({ t: (key: string) => key }));
vi.mock("@/ui/a11y", () => ({
	transcriptImageId: (id: string, index: number) => `${id}-${index}`,
}));

import { MarkdownImage } from "@/features/session/components/markdown-image";

const NATIVE_CACHE_URI = /^mock:\/\/cache\/lo-supplement\/[0-9a-f]{64}\.png$/;

const png = (marker: number) =>
	new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, marker]);

type IdentityOverride = {
	sessionId?: string;
	messageId?: string;
	job?: string;
	version?: number;
	wireIndex?: number;
	index?: number;
};

const renderLoad = (override: IdentityOverride = {}) => {
	const messageId = override.messageId ?? "answer-1";
	const wireIndex = override.wireIndex ?? 0;
	const files: unknown[] = Array.from({ length: wireIndex }, () => null);
	files.push({ path: "artifacts/guide.png", kind: "image" });
	const beat = beatFromWire({
		anchor: messageId,
		job: override.job ?? "job-1",
		version: override.version ?? 4,
		state: "done",
		files,
	});
	if (beat === null) throw new Error("synthetic beat did not parse");
	const client = { loadFile: host.loadFile } as unknown as SupplementClient;
	renderToStaticMarkup(
		createElement(MarkdownImage, {
			block: {
				kind: "image",
				alt: "Guide",
				src: "/workspace/artifacts/guide.png",
			},
			context: {
				sessionId: override.sessionId ?? "session-1",
				messageId,
				cwd: "/workspace",
				beat,
				client,
			},
			index: override.index ?? 2,
		}),
	);
	const load = host.loads.at(-1);
	if (load === undefined) throw new Error("image loader was not rendered");
	return load;
};

const settled = async (load: ReturnType<typeof renderLoad>) => {
	const uri = await load("ignored", 0);
	if (uri === null) throw new Error("recorded PNG did not resolve");
	return uri;
};

describe("MarkdownImage native cache identity", () => {
	beforeEach(() => {
		host.loads.length = 0;
		host.files.clear();
		host.writes.length = 0;
		host.loadFile.mockReset();
		host.loadFile.mockResolvedValue({
			bytes: png(1),
			mimeType: "image/png",
		});
	});

	it("hashes every canonical identity field to a stable fixed-size digest", async () => {
		const original = renderLoad();
		const first = await settled(original);
		const variants = [
			renderLoad({ sessionId: "session-2" }),
			renderLoad({ messageId: "answer-2" }),
			renderLoad({ job: "job-2" }),
			renderLoad({ version: 5 }),
			renderLoad({ wireIndex: 1 }),
			renderLoad({ index: 3 }),
		];
		const uris = [first];
		for (const load of variants) uris.push(await settled(load));
		expect(new Set(uris).size).toBe(uris.length);
		for (const uri of uris) expect(uri).toMatch(NATIVE_CACHE_URI);
		expect(await settled(original)).toBe(first);
	});

	it("cannot alias or overwrite session ids that filename sanitization once collapsed", async () => {
		host.loadFile
			.mockResolvedValueOnce({ bytes: png(1), mimeType: "image/png" })
			.mockResolvedValueOnce({ bytes: png(2), mimeType: "image/png" });
		const uriA = await settled(renderLoad({ sessionId: "ab/cd" }));
		const uriB = await settled(renderLoad({ sessionId: "a/bcd" }));
		expect(uriA).not.toBe(uriB);
		expect([...(host.files.get(uriA) ?? [])]).toEqual([...png(1)]);
		expect([...(host.files.get(uriB) ?? [])]).toEqual([...png(2)]);
		expect(host.writes).toEqual([uriA, uriB]);
	});
});
