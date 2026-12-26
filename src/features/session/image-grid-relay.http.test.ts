import { afterEach, describe, expect, it } from "vitest";
import { isRelayMissing, RelayEndpoints, RelayHttpClient } from "@/relay";
import {
	createRelay,
	DEFAULT_PASSWORD,
} from "../../../tools/mock-relay/relay.ts";
import { LIVE_INLINE_UI, withInlineUi } from "./live-inline-ui";
import { rasterBytes, rasterMime } from "./markdown-images";

const SESSION_ID = "6714def86197";
const rigs: ReturnType<typeof createRelay>[] = [];

async function start() {
	const relay = createRelay({ scenario: "image-grid", quiet: true });
	rigs.push(relay);
	const { url } = await relay.listen({ port: 0 });
	const login = await fetch(`${url}/login`, {
		method: "POST",
		redirect: "manual",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: `password=${encodeURIComponent(DEFAULT_PASSWORD)}`,
	});
	const cookie = login.headers.getSetCookie()[0]?.split(";")[0] ?? "";
	const http = new RelayHttpClient({
		baseUrl: url,
		auth: () => ({ cookie, origin: null, credentials: "omit" }),
	});
	return new RelayEndpoints(http);
}

afterEach(async () => {
	await Promise.all(rigs.splice(0).map((relay) => relay.shutdown()));
});

describe("image_grid end-to-end wire -> withInlineUi -> tile loader validation", () => {
	it("turns negotiated HTTP history into interleaved markdown and grid parts with no leaked F", async () => {
		const endpoints = await start();
		const page = await endpoints.history(SESSION_ID, { inlineUi: true });
		const rich = withInlineUi(page.inline_ui, page.entries);
		const first = rich.find((r) => r.id === "grid-before-after");
		const parts = first?.[LIVE_INLINE_UI];
		expect(parts?.map((p) => p.kind)).toEqual(["markdown", "ui", "markdown"]);
		expect(parts?.[1]?.kind === "ui" ? parts[1].value.type : "").toBe(
			"image_grid",
		);
		const md = parts
			?.filter((p) => p.kind === "markdown")
			.map((p) => (p.kind === "markdown" ? p.text : ""))
			.join("");
		expect(md).toContain("side-by-side comparison");
		expect(md).toContain("Both themes keep");
		expect(md).not.toContain("![");
		expect(md).not.toContain("**Settings");

		const second = rich.find((r) => r.id === "grid-candidates");
		const secondGrid = second?.[LIVE_INLINE_UI]?.find((p) => p.kind === "ui");
		if (secondGrid?.kind !== "ui" || secondGrid.value.type !== "image_grid")
			throw new Error("expected second image_grid part");
		expect(secondGrid.value.columns).toBe(3);
		expect(secondGrid.value.images).toHaveLength(5);

		// The component's real byte loader validation over endpoints.inlineImage:
		// every real tile in the first grid yields raster-valid PNG bytes; the
		// deleted capture answers the relay's own 404 (isRelayMissing).
		for (const item of secondGrid.value.images) {
			try {
				const { bytes, mimeType } = await endpoints.inlineImage(
					SESSION_ID,
					item.src,
				);
				const mime = rasterMime(mimeType);
				expect(mime).not.toBeNull();
				expect(rasterBytes(bytes, mime ?? "")).toBe(true);
			} catch (error) {
				expect(item.label).toBe("Deleted capture (404)");
				expect(isRelayMissing(error)).toBe(true);
			}
		}
	});

	it("produces identical overlay parts over negotiated live SSE as over history", async () => {
		const endpoints = await start();
		const frames: Parameters<typeof withInlineUi>[1][] = [];
		const overlays: unknown[] = [];
		const { connection } = endpoints.sessionStream(SESSION_ID, {
			inlineUi: true,
			onFrame: (frame) => {
				if (frame.kind === "projection") {
					frames.push(frame.data.transcript);
					overlays.push(frame.data.inline_ui);
				}
			},
		});
		connection.start();
		try {
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(frames).toHaveLength(1);
			const rich = withInlineUi(overlays[0], frames[0] ?? []);
			const first = rich.find((r) => r.id === "grid-before-after");
			expect(first?.[LIVE_INLINE_UI]?.map((p) => p.kind)).toEqual([
				"markdown",
				"ui",
				"markdown",
			]);
		} finally {
			connection.stop();
		}
	});
});
