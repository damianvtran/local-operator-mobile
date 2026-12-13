import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { capabilitiesSchema } from "@/contracts/schemas";
import {
	StartupCoordinator,
	type StartupRecord,
} from "@/features/new-session/startup-coordinator";
import { hdPhoto } from "@/testing/hd-photo";
import { reopenDispatch, withdrawDispatch } from "../command-lifecycle";
import { IMAGE_CHUNK_BYTES } from "../image-limits";
import { supportsImageUploads } from "../image-upload";
import {
	memoryEnvelopeStore,
	RelayEndpoints,
	RelayHttpClient,
	RetryEnvelopeStore,
	sendPersistedCommand,
} from "../index";

const sid = "photo-session";
const id = "00000000-0000-4000-8000-000000000017";
const capability = {
	available: true,
	version: 1,
	chunk_bytes: IMAGE_CHUNK_BYTES,
};
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const answer = (value: unknown, status = 200) =>
	Response.json(value, { status });
const ack = () => answer({ ok: true, detail: "accepted" });
function fixture(
	send: (url: URL, body: BodyInit | null | undefined) => Response,
) {
	const envelopes = new RetryEnvelopeStore({
		store: memoryEnvelopeStore(),
		randomUuid: () => id,
	});
	const paths: string[] = [];
	const client = new RelayEndpoints(
		new RelayHttpClient({
			baseUrl: "https://relay.example.com",
			auth: () => ({ cookie: null, origin: null, credentials: "include" }),
			fetchImpl: async (input, init) => {
				const url = new URL(String(input));
				paths.push(url.pathname);
				expect(init?.method).toBe("POST");
				expect(init?.credentials).toBe("include");
				if (url.pathname.endsWith("/image-chunk"))
					expect(new Headers(init?.headers).get("content-type")).toBe(
						"application/octet-stream",
					);
				return send(url, init?.body);
			},
		}),
	);
	return { client, envelopes, sessionId: sid, paths };
}

describe("original image transfer", () => {
	it("sends the two photos in order, including all chunks of the second, with one immutable id", async () => {
		const images = [hdPhoto(), hdPhoto(2000)];
		const originals = images.map((image) =>
			Buffer.from(image.data_b64, "base64"),
		);
		const digests = originals.map(sha);
		const received: Buffer[][] = [[], []];
		const chunks: number[][] = [];
		let command: unknown;
		const x = fixture((url, body) => {
			if (typeof body === "string") {
				command = JSON.parse(body);
				return ack();
			}
			const params = url.searchParams;
			const index = Number(params.get("index"));
			const bytes = Buffer.from(body as ArrayBuffer);
			expect(params.get("command_id")).toBe(id);
			expect(params.get("sha256")).toBe(digests[index]);
			expect(params.get("total")).toBe(String(originals[index]?.length));
			chunks.push([index, Number(params.get("offset")), bytes.length]);
			received[index]?.push(bytes);
			return answer({ ok: true });
		});
		x.client.bindImageUploads((session) => session === sid);
		const send = () =>
			sendPersistedCommand({
				...x,
				op: "prompt",
				text: "originals",
				images,
				input_mode: "typed",
				expand_skills: true,
			});
		await Promise.all([send(), send()]);
		expect(chunks).toEqual([
			[0, 0, originals[0]?.length],
			[1, 0, IMAGE_CHUNK_BYTES],
			[1, IMAGE_CHUNK_BYTES, (originals[1]?.length ?? 0) - IMAGE_CHUNK_BYTES],
		]);
		expect(received.map((parts) => sha(Buffer.concat(parts)))).toEqual(digests);
		expect(x.paths).toEqual([
			...Array(3).fill(`/api/sessions/${sid}/image-chunk`),
			`/api/sessions/${sid}/image-command`,
		]);
		expect(command).toEqual({
			command_id: id,
			op: "prompt",
			text: "originals",
			input_mode: "typed",
			expand_skills: true,
			inline_ui: true,
			image_uploads: digests,
		});
		expect(await x.envelopes.peek(sid)).toBeNull();
	});

	it("keeps the same id on a dropped chunk and never falls through to inline", async () => {
		const ids: string[] = [];
		const x = fixture((url, body) => {
			if (typeof body === "string") {
				ids.push(JSON.parse(body).command_id);
				return ack();
			}
			ids.push(String(url.searchParams.get("command_id")));
			if (ids.length === 1) throw new TypeError("synthetic dropped upload");
			return answer({ ok: true });
		});
		x.client.bindImageUploads(() => true);
		const send = () =>
			sendPersistedCommand({
				...x,
				op: "steer",
				text: "retry",
				images: [hdPhoto(1)],
			});
		await expect(send()).rejects.toMatchObject({ envelope: "keep" });
		expect((await x.envelopes.peek(sid))?.command_id).toBe(id);
		x.client.bindImageUploads(() => false);
		await expect(send()).rejects.toMatchObject({ envelope: "keep" });
		expect(x.paths).toHaveLength(1);
		x.client.bindImageUploads(() => true);
		await send();
		expect(ids).toEqual([id, id, id]);
		expect(x.paths).toEqual([
			`/api/sessions/${sid}/image-chunk`,
			`/api/sessions/${sid}/image-chunk`,
			`/api/sessions/${sid}/image-command`,
		]);
	});

	it("keeps a lost-ACK startup photo queued when upload eligibility vanishes before or during replay", async () => {
		let allowed = true;
		let chunks = 0;
		const commands: string[] = [];
		const admitted = new Set<string>();
		const x = fixture((url, body) => {
			if (url.pathname.endsWith("/image-chunk")) {
				if (++chunks === 2) allowed = false;
				return answer({ ok: true });
			}
			const sent = JSON.parse(String(body)).command_id;
			commands.push(sent);
			admitted.add(sent);
			if (commands.length === 1) throw new TypeError("lost acknowledgement");
			return ack();
		});
		x.client.bindImageUploads(() => allowed);
		let disk: StartupRecord | null = null;
		const store = {
			load: async () => disk,
			save: async (record: StartupRecord) => {
				disk = structuredClone(record);
			},
		};
		const coordinator = new StartupCoordinator("synthetic", {
			store,
			isCurrent: () => true,
			uuid: () => crypto.randomUUID(),
			start: async () => ({ session_id: sid }),
			send: async (sessionId, envelope) => {
				await sendPersistedCommand({ ...x, sessionId, ...envelope, envelope });
			},
		});
		await coordinator.ready;
		await coordinator.configure({ cwd: "/synthetic" });
		const images = [hdPhoto(1)];
		coordinator.edit("original", images);
		await coordinator.enqueue();
		await coordinator.settled();
		expect(commands).toHaveLength(1);
		const original = { command_id: commands[0], text: "original", images };
		for (const availableAtStart of [false, true]) {
			allowed = availableAtStart;
			await coordinator.retry();
			await coordinator.settled();
			expect(chunks).toBe(availableAtStart ? 2 : 1);
			expect(commands).toHaveLength(1);
			expect(await store.load()).toMatchObject({
				phase: "blocked",
				queue: [original],
				draft: { text: "", images: [] },
			});
			expect(await x.envelopes.peek(sid)).toMatchObject({
				...original,
				stagedPhotos: true,
			});
		}
		allowed = true;
		await coordinator.retry();
		await coordinator.settled();
		expect(commands).toEqual([original.command_id, original.command_id]);
		expect(admitted.size).toBe(1);
		expect(x.paths).not.toContain(`/api/sessions/${sid}/command`);
		expect(await store.load()).toMatchObject({ phase: "ready", queue: [] });
		expect(await x.envelopes.peek(sid)).toBeNull();
	});

	it("still treats actual sign-out during staging as dispatch withdrawal", async () => {
		const x = fixture(() => {
			withdrawDispatch();
			return answer({ ok: true });
		});
		x.client.bindImageUploads(() => true);
		try {
			await expect(
				sendPersistedCommand({
					...x,
					op: "prompt",
					text: "stop",
					images: [hdPhoto(1)],
				}),
			).rejects.toMatchObject({ code: "dispatch-closed", envelope: "clear" });
			expect(x.paths).toEqual([`/api/sessions/${sid}/image-chunk`]);
			expect(await x.envelopes.peek(sid)).toBeNull();
		} finally {
			reopenDispatch();
		}
	});

	it("stops on revoked capability or an invalid acknowledgement", async () => {
		for (const revoked of [true, false]) {
			let allowed = true;
			const x = fixture(() => {
				allowed = !revoked;
				return answer({ ok: revoked });
			});
			x.client.bindImageUploads(() => allowed);
			await expect(
				x.client.command(sid, {
					op: "prompt",
					command_id: id,
					text: "guard",
					images: [hdPhoto(1)],
				}),
			).rejects.toThrow();
			expect(x.paths).toHaveLength(1);
		}
	});

	it("replays inline only after an explicit pre-dispatch refusal by an older terminal", async () => {
		const code = "image_refs_unsupported";
		const body = {
			op: "steer" as const,
			command_id: id,
			text: "unchanged",
			images: [hdPhoto(1)],
		};
		let inline: unknown;
		const x = fixture((url, sent) => {
			if (url.pathname.endsWith("/image-chunk")) return answer({ ok: true });
			if (url.pathname.endsWith("/image-command"))
				return answer({ code, error: code }, 422);
			inline = JSON.parse(String(sent));
			return ack();
		});
		x.client.bindImageUploads(() => true);
		await x.client.command(sid, body);
		expect(x.paths).toEqual(
			["image-chunk", "image-command", "command"].map(
				(route) => `/api/sessions/${sid}/${route}`,
			),
		);
		expect(inline).toEqual({ ...body, inline_ui: true });
	});

	it.each(["other", "ambiguous", "chunk", "withdrawn", "oversized"])(
		"never replays inline for %s",
		async (failure) => {
			const code = "image_refs_unsupported";
			let current = true;
			const x = fixture((url) => {
				if (url.pathname.endsWith("/image-chunk") && failure !== "chunk")
					return answer({ ok: true });
				if (failure === "withdrawn") current = false;
				if (failure === "ambiguous") throw new TypeError("lost reply");
				return answer(
					{ code: failure === "other" ? "invalid" : code, error: code },
					422,
				);
			});
			x.client.bindImageUploads(() => current);
			await expect(
				x.client.command(sid, {
					op: "prompt",
					command_id: id,
					text: "test",
					images: [hdPhoto(failure === "oversized" ? 1500 : 1)],
				}),
			).rejects.toThrow();
			expect(x.paths).not.toContain(`/api/sessions/${sid}/command`);
		},
	);

	it("fails closed on unknown capabilities and oversized inline images but keeps legacy and child sends", async () => {
		for (const version of [0, 1, 2]) {
			const parsed = capabilitiesSchema.parse({
				image_uploads: { ...capability, version },
			});
			expect(supportsImageUploads(parsed.image_uploads)).toBe(version === 1);
		}
		const x = fixture(() => ack());
		const body = {
			op: "prompt" as const,
			command_id: id,
			text: "small",
			images: [hdPhoto(1)],
		};
		await x.client.command(sid, body);
		await expect(
			x.client.command(sid, { ...body, images: [hdPhoto(), hdPhoto()] }),
		).rejects.toMatchObject({ kind: "too-large", envelope: "clear" });
		x.client.bindImageUploads((session) => session === sid);
		await x.client.command("remote", body);
		await x.client.command(sid, { ...body, op: "child_input", job_id: "job" });
		expect(x.paths).toEqual([
			`/api/sessions/${sid}/command`,
			"/api/sessions/remote/command",
			`/api/sessions/${sid}/command`,
		]);
	});
});
