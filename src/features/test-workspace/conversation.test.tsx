import { randomUUID } from "node:crypto";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRelayClient } from "@/connection/client-factory";
import { sessionProjectionSchema } from "@/contracts/schemas";
import type { ComposerProps } from "@/features/session/components/composer";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { fixtureBody } from "@/testing/fixture-relay";
import type { Workspace } from "./access";
import { Conversation } from "./conversation";

// Mount the actual composer handlers and feed the real SSE reader. Observe the
// validated command bytes at the transport, not a reconstruction of its payload.
vi.mock("expo-crypto", () => ({ randomUUID: () => randomUUID() }));
vi.mock("react-native", () => ({
	View: ({ children }: { children: ReactNode }) => children,
	Text: () => null,
	ScrollView: () => null,
}));
vi.mock("@/ui/components/screen", () => ({
	Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/ui/components/sheet", () => ({ Sheet: () => null }));
vi.mock("@/ui/components/button", () => ({ Button: () => null }));
vi.mock("@/ui/components/back-button", () => ({ BackButton: () => null }));
vi.mock("@/ui/components/alert", () => ({ Alert: () => null }));
vi.mock("@/features/safety/report-response", () => ({
	ReportResponse: () => null,
}));
vi.mock("@/features/session/attach", () => ({
	readPastedImages: async () => [
		{ mime_type: "image/png", data_b64: "iVBORw0KGgo=" },
	],
}));
vi.mock("@/features/session/components/pending-card", () => ({
	PendingCard: () => null,
}));
vi.mock("@/features/session/components/transcript-list", () => ({
	TranscriptList: () => null,
}));
vi.mock("@/features/session/components/composer", () => ({
	Composer: (props: ComposerProps) => {
		composer = props;
		return null;
	},
}));

let composer: ComposerProps;
let root: ReturnType<typeof createRoot>;
let dom: DomShim;
let events: ReadableStreamDefaultController<Uint8Array>;
const bodies: string[] = [];
let reply: () => Promise<Response>;
const seed = sessionProjectionSchema.parse(
	fixtureBody("sse/sse-projection-live-idle.json"),
);
const project = (streaming: boolean, id?: string, kind = "steer") =>
	act(async () => {
		const frame = {
			...seed,
			session_id: "sample",
			streaming,
			pending: null,
			subagents: [],
			transcript: id
				? [{ ...seed.transcript[0], id, kind, text: "test instruction" }]
				: [],
		};
		events.enqueue(
			new TextEncoder().encode(
				`event: projection\ndata: ${JSON.stringify(frame)}\n\n`,
			),
		);
	});
const type = (value: string) => act(async () => composer.onDraftChange(value));
const send = () => act(async () => composer.onSend());
const lost = async () => {
	throw new Error("ack lost");
};
/* A definitive refusal: a bare `409 session not connected` is the relay's
 * writerless window and is retried quietly (#549), so the fixture carries the
 * `code` a real refusal does (`errors.ts` keeps a coded 409 on the default
 * clear path). */
const conflict = () =>
	Response.json(
		{ error: "session not connected", code: "child_not_live" },
		{ status: 409 },
	);
const accepted = async () => Response.json({ ok: true, detail: "accepted" });

beforeEach(async () => {
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	bodies.length = 0;
	reply = lost;
	const relay = createRelayClient({
		route: {
			mode: "custom",
			baseUrl: "https://sample.invalid",
			allowInsecure: false,
		},
		fetchImpl: async (url, init) => {
			if (String(url).endsWith("/events"))
				return new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							events = controller;
						},
					}),
					{ headers: { "content-type": "text/event-stream" } },
				);
			if (!String(url).endsWith("/command"))
				throw new Error("unexpected endpoint");
			bodies.push(String(init?.body));
			return reply();
		},
	});
	const workspace = {
		relay,
		models: { models: [] },
		canMutate: () => true,
	} as unknown as Workspace;
	await act(async () =>
		root.render(
			<Conversation initialId="sample" workspace={workspace} back={vi.fn()} />,
		),
	);
	await project(true);
	await type("test instruction");
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("hosted instruction receipts", () => {
	it.each([
		{ reason: "409", refuse: conflict, dropped: false },
		{ reason: "409 after a dropped request", refuse: conflict, dropped: true },
		{
			reason: "refused ack",
			refuse: () =>
				Response.json({ ok: true, detail: "refused", refused: true }),
			dropped: false,
		},
	])(
		"$reason: keeps the draft for an explicit Send with a new prompt ID",
		async ({ refuse, dropped }) => {
			await act(async () => composer.onPasteImages?.(["synthetic"]));
			const stale = composer.onSend;
			if (dropped) {
				await send();
				await project(false);
			}
			reply = async () => refuse();
			await send();
			const first = JSON.parse(bodies[0] ?? "{}");
			expect(first.op).toBe("steer");
			if (!dropped) await project(false);
			expect(bodies).toEqual(dropped ? [bodies[0], bodies[0]] : [bodies[0]]);
			expect(composer.error).toBeTruthy();
			expect(composer.draft).toBe("test instruction");
			expect(composer.images).toEqual(first.images);
			expect(composer.controls.primary).toMatchObject({
				op: "prompt",
				disabled: false,
			});
			if (dropped) await act(async () => composer.onDismissError?.());
			await act(async () => stale());
			expect(bodies).toHaveLength(dropped ? 2 : 1);
			reply = accepted;
			await send();
			expect(bodies).toHaveLength(dropped ? 3 : 2);
			const next = JSON.parse(bodies.at(-1) ?? "{}");
			expect(next).toEqual({
				...first,
				op: "prompt",
				command_id: expect.any(String),
			});
			expect(next.command_id).not.toBe(first.command_id);
			expect(composer.draft).toBe("");
			expect(composer.images).toEqual([]);
			expect(composer.error).toBeNull();
		},
	);
	it("ignores a late refusal after an edit", async () => {
		const response = Promise.withResolvers<Response>();
		reply = () => response.promise;
		await send();
		await type("new draft");
		await project(false);
		await act(async () => response.resolve(conflict()));
		expect(composer.error).toBeNull();
		expect(composer.draft).toBe("new draft");
		expect(bodies).toHaveLength(1);
		reply = accepted;
		await send();
		expect(JSON.parse(bodies[1] ?? "{}")).toMatchObject({
			op: "prompt",
			text: "new draft",
		});
		expect(composer.draft).toBe("");
	});
	it("keeps an ambiguous steer through an unrelated Stop refusal", async () => {
		const code = "remote_command_ambiguous";
		reply = async () =>
			Response.json({ code, error: code, remote: true }, { status: 409 });
		await send();
		reply = async () => conflict();
		await act(async () => composer.onStop());
		expect(JSON.parse(bodies[1] ?? "{}").op).toBe("abort");
		await project(false);
		reply = accepted;
		await send();
		expect(bodies).toEqual([bodies[0], bodies[1], bodies[0]]);
		expect(composer.draft).toBe("");
	});
	it("retries identical steer bytes after streaming ends until a matching user row settles it", async () => {
		await act(async () => composer.onPasteImages?.(["synthetic"]));
		await send();
		const sent = JSON.parse(bodies[0] ?? "{}");
		expect(sent).toMatchObject({
			op: "steer",
			text: "test instruction",
			images: [{ mime_type: "image/png", data_b64: "iVBORw0KGgo=" }],
			command_id: expect.any(String),
		});
		expect(composer.error).toBeTruthy();
		await project(false, sent.command_id, "assistant");
		await send();
		expect(bodies).toEqual([bodies[0], bodies[0]]);
		const stale = composer.onSend;
		await project(false, sent.command_id);
		expect(composer.draft).toBe("");
		expect(composer.error).toBeNull();
		expect(composer.images).toEqual([]);
		await act(async () => stale());
		expect(bodies).toHaveLength(2);
	});
	it("does not put an error back when the projection arrives before transport failure", async () => {
		const response = Promise.withResolvers<Response>();
		reply = () => response.promise;
		await send();
		await project(false, JSON.parse(bodies[0] ?? "{}").command_id);
		await act(async () => response.reject(new Error("ack lost")));
		expect(composer.draft).toBe("");
		expect(composer.error).toBeNull();
		expect(bodies).toHaveLength(1);
	});
	it("does not replay or clear a later revision, even after an equal-text edit", async () => {
		const response = Promise.withResolvers<Response>();
		reply = () => response.promise;
		await send();
		const sent = JSON.parse(bodies[0] ?? "{}");
		await type("new draft");
		await type("test instruction");
		await project(false, sent.command_id);
		await act(async () =>
			response.resolve(Response.json({ ok: true, detail: "accepted" })),
		);
		expect(composer.draft).toBe("test instruction");
		expect(bodies).toHaveLength(1);
		reply = accepted;
		await send();
		const next = JSON.parse(bodies[1] ?? "{}");
		expect(next.op).toBe("prompt");
		expect(next.command_id).not.toBe(sent.command_id);
		expect(composer.draft).toBe("");
	});
});
