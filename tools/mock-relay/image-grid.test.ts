import { afterEach, describe, expect, it } from "vitest";
import type { InlineImageGrid } from "../../src/features/session/inline-ui-parts.ts";
import { decodeInlineUi } from "../../src/features/session/inline-ui-parts.ts";
import {
	isRelayMissing,
	RelayEndpoints,
	RelayHttpClient,
} from "../../src/relay/index.ts";
import { imageGridFallbackMarkdown } from "./image-grid.ts";
import { createRelay, DEFAULT_PASSWORD } from "./relay.ts";

const SESSION_ID = "6714def86197";
const ETAG_RE = /^"[0-9a-f]{16}"$/;
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const rigs: ReturnType<typeof createRelay>[] = [];

type SidecarWidget = {
	offset: number;
	span?: number;
	payload: Record<string, unknown>;
};
type SidecarMsg = {
	version: number;
	text: string;
	widgets: SidecarWidget[];
};

async function start(scenario = "image-grid") {
	const relay = createRelay({ scenario, quiet: true });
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
	return {
		url,
		endpoints: new RelayEndpoints(http),
		rawGet: (path: string, authed = true) =>
			fetch(`${url}${path}`, {
				headers: authed ? { cookie } : {},
				signal: AbortSignal.timeout(3000),
			}),
	};
}

afterEach(async () => {
	await Promise.all(rigs.splice(0).map((relay) => relay.shutdown()));
});

describe("mock relay image_grid wire negotiation and inline-image route", () => {
	it("serves span placements decoding cleanly only when inline_ui_image_grid=1 and keeps F otherwise", async () => {
		const { endpoints, rawGet } = await start();

		const negotiated = await endpoints.history(SESSION_ID, { inlineUi: true });
		const sidecar = negotiated.inline_ui as {
			version: number;
			messages: Record<string, SidecarMsg>;
		};
		expect(sidecar?.version).toBe(1);
		expect(Object.keys(sidecar.messages).sort()).toEqual([
			"grid-before-after",
			"grid-candidates",
		]);
		const msg = sidecar.messages["grid-before-after"];
		expect(msg?.version).toBe(1);
		expect(msg?.widgets).toHaveLength(1);
		const w = msg?.widgets[0];
		const grid = w ? decodeInlineUi(w.payload) : null;
		expect(grid?.type).toBe("image_grid");
		if (grid?.type === "image_grid" && w && msg) {
			expect(w.span).toBe(imageGridFallbackMarkdown(grid).length);
			expect(msg.text.slice(w.offset, w.offset + (w.span ?? 0))).toBe(
				imageGridFallbackMarkdown(grid),
			);
			expect(grid.images).toHaveLength(6);
		}

		// Negative control 1: inline_ui=1 WITHOUT inline_ui_image_grid=1 -> no sidecar, F in row text.
		const legacyNegotiation = await rawGet(
			`/api/sessions/${SESSION_ID}/history?inline_ui=1`,
		);
		expect(legacyNegotiation.status).toBe(200);
		const legacyBody = (await legacyNegotiation.json()) as {
			entries: { id: string; text: string }[];
			inline_ui?: unknown;
		};
		expect(legacyBody.inline_ui).toBeUndefined();
		const legacyRow = legacyBody.entries.find(
			(r) => r.id === "grid-before-after",
		);
		expect(legacyRow?.text).toContain(
			"![Before · General](</workspace/artifacts/shots/general-before.png>)",
		);

		// Negative control 2: inline_ui_image_grid=1 alone (without inline_ui=1) gets no sidecar.
		const gridOnly = await rawGet(
			`/api/sessions/${SESSION_ID}/history?inline_ui_image_grid=1`,
		);
		const gridOnlyBody = (await gridOnly.json()) as { inline_ui?: unknown };
		expect(gridOnlyBody.inline_ui).toBeUndefined();

		// Non-negotiated SSE stream omits sidecar and retains fallback text.
		const streamFrames: {
			inline_ui?: unknown;
			transcript?: { id: string; text: string }[];
		}[] = [];
		const { connection } = endpoints.sessionStream(SESSION_ID, {
			inlineUi: false,
			onFrame: (frame) => {
				if (frame.kind === "projection") streamFrames.push(frame.data);
			},
		});
		connection.start();
		try {
			await new Promise((resolve) => setTimeout(resolve, 250));
			expect(streamFrames).toHaveLength(1);
			expect(streamFrames[0]?.inline_ui).toBeUndefined();
			expect(
				streamFrames[0]?.transcript?.find((r) => r.id === "grid-candidates")
					?.text,
			).toContain("![Deleted capture (404)]");
		} finally {
			connection.stop();
		}

		// Negotiated SSE stream carries the grid sidecar.
		const richFrames: { inline_ui?: unknown }[] = [];
		const rich = endpoints.sessionStream(SESSION_ID, {
			inlineUi: true,
			onFrame: (frame) => {
				if (frame.kind === "projection") richFrames.push(frame.data);
			},
		});
		rich.connection.start();
		try {
			await new Promise((resolve) => setTimeout(resolve, 250));
			expect(richFrames).toHaveLength(1);
			const msgs = (
				richFrames[0]?.inline_ui as { messages: Record<string, SidecarMsg> }
			)?.messages;
			expect(msgs?.["grid-candidates"]?.widgets[0]?.payload).toMatchObject({
				type: "image_grid",
				columns: 3,
			});
			expect(
				decodeInlineUi(msgs?.["grid-candidates"]?.widgets[0]?.payload),
			).not.toBeNull();
		} finally {
			rich.connection.stop();
		}
	});

	it("serves real PNG bytes via authenticated inlineImage client and refuses bad/unauthenticated requests", async () => {
		const { endpoints, rawGet } = await start();
		const src = "/workspace/artifacts/shots/general-before.png";
		const loaded = await endpoints.inlineImage(SESSION_ID, src);
		expect(loaded.mimeType).toBe("image/png");
		expect(Array.from(loaded.bytes.slice(0, 8))).toEqual(PNG_SIG);

		const head = await rawGet(
			`/api/sessions/${SESSION_ID}/inline-image?path=${encodeURIComponent(src)}`,
		);
		expect(head.status).toBe(200);
		expect(head.headers.get("x-content-type-options")).toBe("nosniff");
		expect(head.headers.get("etag")).toMatch(ETAG_RE);

		const spaced = "/workspace/artifacts/shots/mobile header candidate.png";
		const spacedRes = await endpoints.inlineImage(SESSION_ID, spaced);
		expect(spacedRes.bytes.byteLength).toBeGreaterThan(100);

		await expect(
			endpoints.inlineImage(
				SESSION_ID,
				"/workspace/artifacts/shots/missing-capture-404.png",
			),
		).rejects.toSatisfy((err) => isRelayMissing(err));

		const noParam = await rawGet(`/api/sessions/${SESSION_ID}/inline-image`);
		expect(noParam.status).toBe(400);
		const traversal = await rawGet(
			`/api/sessions/${SESSION_ID}/inline-image?path=${encodeURIComponent("../etc/passwd")}`,
		);
		expect(traversal.status).toBe(400);

		const unauth = await rawGet(
			`/api/sessions/${SESSION_ID}/inline-image?path=${encodeURIComponent(src)}`,
			false,
		);
		expect([401, 403]).toContain(unauth.status);
		expect(unauth.headers.get("content-type") ?? "").not.toContain("image/");
	});
});
