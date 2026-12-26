import { describe, expect, it, vi } from "vitest";
import { DispatchClosedError } from "@/relay/command-lifecycle";
import { RelayError, relayErrorFromResponse } from "@/relay/errors";
import { IMAGE_CHUNK_BYTES } from "@/relay/image-limits";
import { checkInlineImages } from "@/relay/image-upload";
import { hdPhoto } from "@/testing/hd-photo";
import {
	StartupCoordinator,
	type StartupDeps,
	type StartupRecord,
} from "./startup-coordinator";
import { startupEchoes } from "./startup-echoes";

const deferred = <T>() => {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	// A RED implementation may not have subscribed yet; the original promise
	// still rejects for its eventual consumer, without an unrelated runner error.
	void promise.catch(() => undefined);
	return { promise, resolve, reject };
};
const setup = (
	saved: StartupRecord | null = null,
	keyed = false,
	context?: StartupDeps["context"],
) => {
	const release = vi.fn();
	const begin = vi.fn(() => release);
	let disk = saved;
	let valid = true;
	let counter = 0;
	const create = deferred<{ session_id: string }>();
	const admissions: Array<{ id: string; text: string; images?: unknown }> = [];
	const store = {
		load: vi.fn(async () => disk),
		save: vi.fn(async (value: StartupRecord) => {
			disk = structuredClone(value);
		}),
	};
	const entered = deferred<void>();
	/* Scripted starts, for the cases whose point is WHICH attempt fails. The default
	 * still hands back the one deferred the older tests drive by hand, so nothing
	 * else in this file changes shape. */
	const selections: unknown[] = [];
	let script:
		| ((call: number, selection: unknown) => Promise<{ session_id: string }>)
		| null = null;
	let calls = 0;
	const start = vi.fn((selection?: unknown) => {
		selections.push(selection);
		entered.resolve();
		if (script !== null) return script(++calls, selection);
		return create.promise;
	});
	const send = vi.fn(
		async (
			_id: string,
			message: { command_id: string; text: string; images?: unknown },
		) => {
			admissions.push({
				id: message.command_id,
				text: message.text,
				images: message.images,
			});
		},
	);
	const resumeSession = vi.fn(async (session_id: string) => ({ session_id }));
	const checkpoint = vi.fn();
	const coordinator = new StartupCoordinator("authorization-a/server-a", {
		store,
		checkpointDraft: checkpoint,
		context,
		resumeSession,
		canKeyStart: () => keyed,
		beginBackgroundTask: begin,
		start,
		send,
		isCurrent: () => valid,
		uuid: () =>
			`00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
	});
	return {
		coordinator,
		begin,
		resumeSession,
		release,
		checkpoint,
		store,
		start,
		send,
		create,
		entered,
		admissions,
		selections,
		setStart: (
			fn: (call: number, selection: unknown) => Promise<{ session_id: string }>,
		) => {
			script = fn;
		},
		disk: () => disk,
		revoke: () => {
			valid = false;
		},
	};
};

describe("contextual handoff", () => {
	const context = () => ({
		sessionId: null,
		prepare: async (text: string) => ({
			text: `asset metadata\n\n${text}`,
			images: [{ mime_type: "image/png" as const, data_b64: "YQ==" }],
		}),
		link: vi.fn(async (_sid: string) => {}),
	});
	it.each(["media", "storage"])(
		"keeps the earlier caption separate on %s failure",
		async (mode) => {
			const gate = deferred<void>();
			const source = context();
			const x = setup(null, true, {
				...source,
				prepare: async (text) => {
					await gate.promise;
					return source.prepare(text);
				},
			});
			await x.coordinator.ready;
			x.coordinator.edit("caption", []);
			const sending = x.coordinator.enqueue();
			x.coordinator.edit("newer", []);
			await x.coordinator.flush();
			if (mode === "storage") {
				x.store.save.mockRejectedValueOnce(new Error("disk full"));
				gate.resolve();
			} else gate.reject(new Error("404"));
			await sending;
			await x.coordinator.settled();
			expect(x.coordinator.snapshot()).toMatchObject({
				draft: { text: "newer" },
				contextCaption: "caption",
				queue: [],
			});
			expect(x.start).not.toHaveBeenCalled();
			const cold = setup(x.disk(), true, source);
			await cold.coordinator.ready;
			cold.coordinator.resume();
			expect(cold.coordinator.snapshot().contextCaption).toBe("caption");
			await cold.coordinator.restoreCaption();
			expect(cold.coordinator.snapshot().draft.text).toBe("caption\n\nnewer");
			expect(cold.start).not.toHaveBeenCalled();
		},
	);
	it.each(["422", "oversize"])(
		"permits explicit discard only after definitive refusal (%s)",
		async (reason) => {
			const x = setup(null, true, context());
			await x.coordinator.ready;
			x.coordinator.edit("caption", []);
			x.create.resolve({ session_id: "fixed" });
			if (reason === "422")
				x.send.mockRejectedValueOnce(
					relayErrorFromResponse({
						status: 422,
						header: () => null,
						body: { error: "refused" },
					}),
				);
			else
				x.send.mockImplementationOnce(async () =>
					checkInlineImages({
						images: [
							{
								mime_type: "image/png",
								data_b64: "A".repeat(IMAGE_CHUNK_BYTES),
							},
						],
					}),
				);
			await x.coordinator.enqueue();
			await x.coordinator.settled();
			expect(x.coordinator.snapshot()).toMatchObject({
				contextRefused: true,
				contextCaption: "caption",
				phase: "blocked",
			});
			x.coordinator.edit("newer", []);
			await x.coordinator.flush();
			const cold = setup(x.disk(), true, context());
			await cold.coordinator.ready;
			const writing = deferred<void>();
			const unlock = deferred<void>();
			const save = cold.store.save.getMockImplementation();
			cold.store.save.mockImplementationOnce(async (record) => {
				writing.resolve();
				await unlock.promise;
				await save?.(record);
			});
			const discard = cold.coordinator.discardQueue();
			await writing.promise;
			await cold.coordinator.retry();
			unlock.resolve();
			expect(await discard).toBe(true);
			await cold.coordinator.settled();
			expect(cold.coordinator.snapshot()).toMatchObject({
				draft: { text: "newer" },
				queue: [],
				sessionId: null,
			});
			expect(cold.disk()).toMatchObject({
				draft: { text: "newer" },
				queue: [],
				sessionId: null,
			});
			expect(cold.send).not.toHaveBeenCalled();
		},
	);
	it("cancels media preparation across authorization revocation", async () => {
		const gate = deferred<void>();
		const source = context();
		const x = setup(null, true, {
			...source,
			prepare: async (text) => {
				await gate.promise;
				return source.prepare(text);
			},
		});
		await x.coordinator.ready;
		x.coordinator.edit("caption", []);
		const pending = x.coordinator.enqueue();
		x.coordinator.edit("later", []);
		x.coordinator.revoke();
		gate.resolve();
		await pending;
		expect(x.coordinator.snapshot()).toMatchObject({
			queue: [],
			draft: { text: "" },
			contextCaption: undefined,
			preparing: false,
		});
		expect(x.start).not.toHaveBeenCalled();
		expect(x.send).not.toHaveBeenCalled();
	});
	it("withdraws discard when Retry has an unknown outcome", async () => {
		const x = setup(null, true, context());
		await x.coordinator.ready;
		x.coordinator.edit("caption", []);
		x.create.resolve({ session_id: "same" });
		x.send
			.mockRejectedValueOnce(new RelayError("rejected", "no", { status: 422 }))
			.mockRejectedValueOnce(
				new RelayError("transport", "lost", { retry: "never" }),
			);
		await x.coordinator.enqueue();
		await x.coordinator.settled();
		await x.coordinator.retry();
		await x.coordinator.settled();
		expect(await x.coordinator.discardQueue()).toBe(false);
		expect(x.send.mock.calls[1]?.[1]).toEqual(x.send.mock.calls[0]?.[1]);
	});
});

// Deferred barriers prove ordering without wall-clock sleeps or a fake successful network.
describe("durable provisional conversation", () => {
	it("yields first-send focus only after durable admission, without waiting for start", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/synthetic" });
		x.coordinator.edit("keep my submitted bytes", []);
		const admitted = vi.fn(() => {
			expect(x.disk()?.queue[0]?.text).toBe("keep my submitted bytes");
		});
		await x.coordinator.enqueue(admitted);
		expect(admitted).toHaveBeenCalledOnce();
		await x.entered.promise;
		// Start is STILL unresolved: the UI has yielded without delaying dispatch.
		expect(x.coordinator.snapshot().sessionId).toBeNull();
		x.create.reject(
			new RelayError("rejected", "Bad folder", {
				status: 400,
				detail: "Bad folder",
			}),
		);
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().queue[0]?.text).toBe(
			"keep my submitted bytes",
		);
		expect(await x.coordinator.restoreQueueToDraft()).toBe(true);
		expect(x.coordinator.snapshot().draft.text).toBe("keep my submitted bytes");
	});

	it("does not yield focus for an empty or storage-rejected send and retains draft bytes", async () => {
		const x = setup();
		await x.coordinator.ready;
		const admitted = vi.fn();
		await x.coordinator.enqueue(admitted);
		expect(admitted).not.toHaveBeenCalled();
		x.coordinator.edit("still editable", []);
		x.store.save.mockRejectedValue(new Error("synthetic full disk"));
		await x.coordinator.enqueue(admitted);
		expect(admitted).not.toHaveBeenCalled();
		expect(x.coordinator.snapshot().draft.text).toBe("still editable");
		expect(x.start).not.toHaveBeenCalled();
	});
	it("publishes restored text and attachments as one atomic observer state (D1)", async () => {
		const x = setup();
		await x.coordinator.ready;
		const seen: Array<{ text: string; images: unknown[] }> = [];
		x.coordinator.subscribe(() => {
			const draft = x.coordinator.snapshot().draft;
			seen.push(structuredClone(draft));
		});
		const draft = {
			text: "restored text",
			images: [{ data_b64: "aW1hZ2U=", mime_type: "image/png" }],
		};
		expect(await x.coordinator.restoreDraft(draft, () => {})).toBe(true);
		// Persistence may notify again with the SAME complete draft. There must
		// never be a text-only or attachment-only intermediate observer state.
		expect(seen.length).toBeGreaterThan(0);
		for (const snapshot of seen) expect(snapshot).toEqual(draft);
		expect(new Set(seen.map((snapshot) => JSON.stringify(snapshot))).size).toBe(
			1,
		);
	});
	it("late optional recovery cannot bypass unreadable ordinary history or an explicit empty edit", async () => {
		const broken = new StartupCoordinator("synthetic-scope", {
			store: {
				load: async () => {
					throw new Error("corrupt latest");
				},
				save: async () => {},
			},
			start: async () => ({ session_id: "synthetic-session" }),
			send: async () => {},
			isCurrent: () => true,
			uuid: () => "synthetic-id",
		});
		await broken.ready;
		const mark = vi.fn();
		expect(
			await broken.restoreDraft({ text: "old vault bytes", images: [] }, mark),
		).toBe(false);
		expect(broken.snapshot().draft.text).toBe("");
		expect(mark).not.toHaveBeenCalled();
		const x = setup();
		await x.coordinator.ready;
		x.coordinator.edit("", []);
		expect(
			await x.coordinator.restoreDraft(
				{ text: "old vault bytes", images: [] },
				mark,
			),
		).toBe(false);
		expect(x.coordinator.snapshot().draft.text).toBe("");
	});
	it("does not renew recovery retention merely by restoring or configuring a draft", async () => {
		const x = setup({
			version: 1,
			scope: "authorization-a/server-a",
			phase: "draft",
			sessionId: null,
			selection: null,
			queue: [],
			draft: { text: "retained", images: [] },
		});
		await x.coordinator.ready;
		expect(x.checkpoint).not.toHaveBeenCalled();
		await x.coordinator.configure({
			cwd: "/home/fixture",
			provider: "p",
			model_id: "m",
		});
		expect(x.checkpoint).not.toHaveBeenCalled();
		x.coordinator.edit("actual edit", []);
		expect(x.checkpoint).toHaveBeenCalledWith(
			{ text: "actual edit", images: [] },
			null,
			true,
		);
	});
	it("is editable before configuration and creates only on explicit Send", async () => {
		const x = setup();
		await x.coordinator.ready;
		x.coordinator.edit("hello", []);
		await x.coordinator.flush();
		expect(x.coordinator.snapshot().draft.text).toBe("hello");
		expect(x.start).not.toHaveBeenCalled();
		await x.coordinator.enqueue();
		expect(x.coordinator.snapshot().queue).toHaveLength(1);
		expect(x.start).not.toHaveBeenCalled();
		await x.coordinator.configure({
			cwd: "/home/fixture",
			provider: "test",
			model_id: "chosen",
		});
		await x.coordinator.flush();
		expect(x.start).toHaveBeenCalledExactlyOnceWith(
			{
				cwd: "/home/fixture",
				provider: "test",
				model_id: "chosen",
			},
			expect.any(Function),
		);
		expect(x.send).not.toHaveBeenCalled();
	});

	it("queues equal text with distinct immutable IDs and stores SID before FIFO dispatch", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/home/fixture" });
		const images = [{ mime_type: "image/png" as const, data_b64: "YWJj" }];
		x.coordinator.edit("same", images);
		await x.coordinator.enqueue();
		const held = images[0];
		if (held === undefined) throw new Error("fixture image missing");
		held.data_b64 = "changed";
		x.coordinator.edit("same", []);
		await x.coordinator.enqueue();
		x.coordinator.edit("newer unsent", []);
		expect(x.coordinator.snapshot().queue).toHaveLength(2);
		x.send.mockImplementation(async (id, message) => {
			expect(x.disk()?.sessionId).toBe(id);
			expect(x.disk()?.queue[0]?.command_id).toBe(message.command_id);
			x.admissions.push({
				id: message.command_id,
				text: message.text,
				images: message.images,
			});
		});
		x.create.resolve({ session_id: "session-a" });
		await x.coordinator.settled();
		expect(x.admissions.map((item) => item.text)).toEqual(["same", "same"]);
		expect(new Set(x.admissions.map((item) => item.id)).size).toBe(2);
		expect(x.admissions[0]?.images).toEqual([
			{ mime_type: "image/png", data_b64: "YWJj" },
		]);
		expect(x.coordinator.snapshot().draft.text).toBe("newer unsent");
		expect(x.coordinator.snapshot().queue).toEqual([]);
	});

	it("paints one HD photo before a gated save and promotes the same id", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/synthetic" });
		const photo = hdPhoto();
		x.coordinator.edit("photo", [photo]);
		await x.coordinator.flush();
		const gate = deferred<void>();
		x.store.save.mockImplementationOnce(() => gate.promise);
		const first = x.coordinator.enqueue();
		const second = x.coordinator.enqueue();
		const preview = startupEchoes(x.coordinator.snapshot());
		expect(preview.length).toBe(1);
		expect(preview[0]?.images?.[0]?.data_b64 === photo.data_b64).toBe(true);
		expect(preview[0]?.accepted).toBe(false);
		expect(x.coordinator.snapshot().draft.images.length).toBe(0);
		expect(x.start).not.toHaveBeenCalled();
		gate.resolve();
		await Promise.all([first, second]);
		x.create.resolve({ session_id: "synthetic" });
		await x.coordinator.settled();
		expect(x.admissions.map((m) => m.id)).toEqual([preview[0]?.commandId]);
		expect(
			startupEchoes(x.coordinator.snapshot()).map((m) => m.commandId),
		).toEqual([preview[0]?.commandId]);
	});

	it("withdraws photo previews on revocation even when a pending save completes later", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/synthetic" });
		x.coordinator.edit("private", [hdPhoto(1)]);
		await x.coordinator.flush();
		const gate = deferred<void>();
		const entered = deferred<void>();
		x.store.save.mockImplementationOnce(async () => {
			entered.resolve();
			await gate.promise;
		});
		const pending = x.coordinator.enqueue();
		await entered.promise;
		expect(startupEchoes(x.coordinator.snapshot())).toHaveLength(1);
		x.coordinator.revoke();
		gate.resolve();
		await pending;
		expect(startupEchoes(x.coordinator.snapshot())).toEqual([]);
		expect(x.coordinator.snapshot().draft).toEqual({ text: "", images: [] });
		expect(x.start).not.toHaveBeenCalled();
	});

	it("keeps all photo bytes and newer typing when a staged send is refused", async () => {
		const x = setup();
		const photo = hdPhoto(1);
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/synthetic" });
		x.coordinator.edit("earlier", [photo]);
		await x.coordinator.enqueue();
		x.coordinator.edit("newer", []);
		x.send.mockRejectedValue(
			new RelayError("too-large", "oversize", { code: "image_too_large" }),
		);
		x.create.resolve({ session_id: "synthetic" });
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().draft).toEqual({
			text: "earlier\n\nnewer",
			images: [photo],
		});
		expect(x.coordinator.snapshot().error).toContain("too large");
		expect(x.coordinator.snapshot().queue).toEqual([]);
		expect(x.disk()?.draft).toEqual(x.coordinator.snapshot().draft);
	});

	it("coalesces same-tick Send without clearing typing after its persistence barrier", async () => {
		const x = setup();
		await x.coordinator.ready;
		x.coordinator.edit("A", []);
		await x.coordinator.flush();
		const barrier = deferred<void>();
		x.store.save.mockImplementationOnce(async () => barrier.promise);
		const first = x.coordinator.enqueue();
		const duplicate = x.coordinator.enqueue();
		x.coordinator.edit("B", []);
		barrier.resolve();
		await Promise.all([first, duplicate]);
		expect(x.coordinator.snapshot().queue).toHaveLength(1);
		expect(x.coordinator.snapshot().draft.text).toBe("B");
	});

	it("refuses network on quota failure and retains complete live draft", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/home/fixture" });
		x.coordinator.edit("retain", [
			{ mime_type: "image/png", data_b64: "aW1hZ2U=" },
		]);
		await x.coordinator.flush();
		x.store.save.mockRejectedValueOnce(new Error("quota"));
		await x.coordinator.enqueue();
		expect(x.start).not.toHaveBeenCalled();
		expect(x.coordinator.snapshot().draft.text).toBe("retain");
		expect(x.coordinator.snapshot().draft.images).toHaveLength(1);
		expect(x.coordinator.snapshot().error).toContain("save");
	});

	it.each(["lock", "leave"])("delayed folder after %s", async (action) => {
		const x = setup(null, true);
		await x.coordinator.ready;
		x.coordinator.edit("before configuration", []);
		await x.coordinator.enqueue();
		if (action === "lock") x.coordinator.setForeground(false);
		else x.coordinator.detach();
		await x.coordinator.settled();
		expect(x.release).not.toHaveBeenCalled();
		x.create.resolve({ session_id: "exact" });
		await x.coordinator.configure({ cwd: "/fixture" });
		await x.coordinator.settled();
		expect(x.admissions.map((m) => m.text)).toEqual(["before configuration"]);
		expect(x.release).toHaveBeenCalledOnce();
	});
	it("releases the photo admission if locking freezes animation frames", async () => {
		vi.stubGlobal("requestAnimationFrame", vi.fn());
		try {
			const x = setup(null, true);
			await x.coordinator.ready;
			await x.coordinator.configure({ cwd: "/fixture" });
			x.coordinator.edit("photo", [
				{ mime_type: "image/png", data_b64: "YWJj" },
			]);
			const saved = x.coordinator.enqueue();
			x.coordinator.setForeground(false);
			x.create.resolve({ session_id: "exact" });
			await saved;
			await x.coordinator.settled();
			expect(x.admissions[0]?.images).toEqual([
				{ mime_type: "image/png", data_b64: "YWJj" },
			]);
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it.each(["retry", "detach", "pause", "restore", "discard"])(
		"a keyed timeout respects %s during backoff",
		async (action) => {
			vi.useFakeTimers();
			try {
				const x = setup(null, true);
				x.setStart(async (call) => {
					if (call === 1) throw new RelayError("transport", "dropped");
					return { session_id: "same" };
				});
				await x.coordinator.ready;
				await x.coordinator.configure({ cwd: "/fixture" });
				x.coordinator.edit("first", []);
				await x.coordinator.enqueue();
				await x.coordinator.settled();
				expect(x.selections).toHaveLength(1);
				if (action === "detach") x.coordinator.detach();
				if (action === "pause") x.coordinator.pause();
				if (action === "restore")
					expect(await x.coordinator.restoreQueueToDraft()).toBe(true);
				if (action === "discard")
					expect(await x.coordinator.discardQueue()).toBe(true);
				const continues = action === "retry" || action === "detach";
				if (!continues) expect(x.release).toHaveBeenCalledOnce();
				await vi.advanceTimersByTimeAsync(2500);
				await x.coordinator.settled();
				expect(x.selections).toEqual(
					continues ? [x.selections[0], x.selections[0]] : [x.selections[0]],
				);
				expect(x.admissions).toHaveLength(continues ? 1 : 0);
				expect(x.release).toHaveBeenCalledOnce();
			} finally {
				vi.useRealTimers();
			}
		},
	);
	it("finishes the admitted message after immediate lock, and releases grace after the ACK", async () => {
		const x = setup(null, true);
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/fixture" });
		x.coordinator.edit("finish this", []);
		const admission = x.coordinator.enqueue();
		expect(x.begin).toHaveBeenCalledOnce();
		x.coordinator.setForeground(false);
		await admission;
		await x.entered.promise;
		expect(x.release).not.toHaveBeenCalled();
		x.create.resolve({ session_id: "s" });
		await x.coordinator.settled();
		expect(x.admissions.map((m) => m.text)).toEqual(["finish this"]);
		expect(x.disk()?.queue).toEqual([]);
		expect(x.release).toHaveBeenCalledOnce();
	});
	it("persists a held receipt, resumes only that SID and never drains on an identity mismatch", async () => {
		const x = setup(null, true);
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/fixture" });
		x.coordinator.edit("only here", []);
		await x.coordinator.enqueue();
		const session_id = "abcdef123456";
		x.create.reject(
			relayErrorFromResponse({
				status: 409,
				header: () => null,
				body: { code: "create_indeterminate", session_id },
			}),
		);
		await x.coordinator.settled();
		expect(x.disk()).toMatchObject({
			phase: "unconfirmed",
			sessionId: null,
			recoverySessionId: session_id,
		});
		const y = setup(x.disk(), true);
		await y.coordinator.ready;
		y.coordinator.resume();
		expect(y.resumeSession).not.toHaveBeenCalled();
		y.resumeSession.mockResolvedValueOnce({ session_id: "123456abcdef" });
		await y.coordinator.retry();
		await y.coordinator.settled();
		expect(y.send).not.toHaveBeenCalled();
		expect(y.disk()?.recoverySessionId).toBe(session_id);
		expect(y.coordinator.snapshot().error).toContain("Reconnect");
		await y.coordinator.retry();
		await y.coordinator.settled();
		expect(y.start).not.toHaveBeenCalled();
		expect(y.resumeSession.mock.calls.map(([id]) => id)).toEqual([
			session_id,
			session_id,
		]);
		expect(y.admissions).toHaveLength(1);
		expect(y.disk()?.sessionId).toBe(session_id);
		expect(y.disk()?.recoverySessionId).toBeUndefined();
	});
	it("keeps a known refusal on a failed checkpoint, but never replays the cold reservation on mount", async () => {
		const x = setup(null, true);
		await x.coordinator.configure({ cwd: "/fixture", model_id: "invalid" });
		x.coordinator.edit("original", []);
		await x.coordinator.enqueue();
		await x.entered.promise;
		x.store.save.mockRejectedValueOnce(new Error("write failed"));
		x.create.reject(
			new RelayError("rejected", "invalid_start_selection", {
				status: 400,
				code: "invalid_start_selection",
			}),
		);
		await x.coordinator.settled();
		expect(x.disk()?.phase).toBe("starting");
		const cold = setup(x.disk(), true);
		await cold.coordinator.ready;
		cold.coordinator.resume();
		await cold.coordinator.settled();
		expect(cold.start).not.toHaveBeenCalled();
		expect(cold.coordinator.snapshot().createRequestId).toBe(
			x.disk()?.createRequestId,
		);
		expect(x.coordinator.snapshot()).toMatchObject({
			phase: "refused",
			createRequestId: undefined,
			error: expect.stringContaining("save"),
		});
		x.coordinator.resume();
		await x.coordinator.configure({ cwd: "/other" }, "sync");
		expect(x.start).toHaveBeenCalledOnce();
		x.setStart(async () => ({ session_id: "corrected" }));
		await x.coordinator.configure(
			{ cwd: "/fixture", model_id: "correct" },
			true,
		);
		await x.coordinator.settled();
		expect(x.selections[1]).toMatchObject({ model_id: "correct" });
		expect(x.admissions).toHaveLength(1);
	});
	it("preserves a keyed body and FIFO through response loss, relaunch and a double Retry", async () => {
		const x = setup(null, true);
		await x.coordinator.ready;
		const selection = {
			cwd: "/fixture",
			provider: "p",
			model_id: "m",
			effort: "high",
			team: "team",
		};
		await x.coordinator.configure(selection);
		x.coordinator.edit("first", [{ mime_type: "image/png", data_b64: "YWJj" }]);
		await x.coordinator.enqueue();
		await x.entered.promise;
		const reservation = x.disk();
		expect(reservation?.createRequestId).toBeTruthy();
		expect(x.selections[0]).toEqual({
			...selection,
			create_request_id: reservation?.createRequestId,
		});
		x.create.reject(new Error("lost reply"));
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().phase).toBe("unconfirmed");
		for (const disk of [reservation, x.disk()]) {
			const y = setup(disk, true);
			await y.coordinator.ready;
			y.coordinator.edit("later unsent", []);
			y.create.resolve({ session_id: "exact" });
			await Promise.all([y.coordinator.retry(), y.coordinator.retry()]);
			await y.coordinator.settled();
			expect(y.selections).toEqual(x.selections);
			expect(y.admissions).toEqual([
				{
					text: "first",
					images: reservation?.queue[0]?.images,
					id: reservation?.queue[0]?.command_id,
				},
			]);
			expect(y.disk()?.draft.text).toBe("later unsent");
		}
	});
	it("never downgrades a saved key on an older computer, even on explicit retry", async () => {
		const x = setup(null, true);
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/fixture" });
		x.coordinator.edit("kept", []);
		await x.coordinator.enqueue();
		x.create.reject(new Error("response lost"));
		await x.coordinator.settled();
		const y = setup(x.disk(), false);
		await y.coordinator.ready;
		await y.coordinator.retry(true);
		await y.coordinator.settled();
		expect(y.start).not.toHaveBeenCalled();
		expect(y.coordinator.snapshot().createRequestId).toBeTruthy();
	});
	it("holds a lost legacy create response across restore, never guesses a SID or retries", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/home/fixture" });
		x.coordinator.edit("A", []);
		await x.coordinator.enqueue();
		x.create.reject(new Error("response lost"));
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().phase).toBe("unconfirmed");
		await x.coordinator.retry();
		await x.coordinator.settled();
		expect(x.start).toHaveBeenCalledTimes(1);
		const restored = setup(x.disk());
		await restored.coordinator.ready;
		await restored.coordinator.retry();
		expect(restored.start).not.toHaveBeenCalled();
		expect(restored.coordinator.snapshot().queue).toHaveLength(1);
	});

	it("retries command ACK loss with the original ID/body and holds the following item", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/home/fixture" });
		x.coordinator.edit("A", []);
		await x.coordinator.enqueue();
		x.coordinator.edit("B", []);
		await x.coordinator.enqueue();
		x.send.mockRejectedValueOnce(new Error("ack lost"));
		x.create.resolve({ session_id: "session-a" });
		await x.coordinator.settled();
		const id = x.coordinator.snapshot().queue[0]?.command_id;
		expect(x.send).toHaveBeenCalledTimes(1);
		const restored = setup(x.disk());
		await restored.coordinator.ready;
		await restored.coordinator.retry();
		await restored.coordinator.settled();
		expect(restored.start).not.toHaveBeenCalled();
		expect(restored.admissions[0]?.id).toBe(id);
		expect(restored.admissions.map((message) => message.text)).toEqual([
			"A",
			"B",
		]);
	});

	it("fences late create completion after back or authorization replacement", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/home/fixture" });
		x.coordinator.edit("private", []);
		await x.coordinator.enqueue();
		await x.entered.promise;
		x.revoke();
		x.coordinator.pause();
		x.create.resolve({ session_id: "old-session" });
		await x.coordinator.settled();
		expect(x.send).not.toHaveBeenCalled();
		expect(x.disk()?.sessionId).toBe("old-session");
	});

	it("rejects another authorization scope and corrupt records instead of overwriting them", async () => {
		const x = setup();
		await x.coordinator.ready;
		x.coordinator.edit("old account", []);
		await x.coordinator.flush();
		const foreign = { ...x.disk(), scope: "other-account" } as StartupRecord;
		const y = setup(foreign);
		await y.coordinator.ready;
		expect(y.coordinator.snapshot().draft.text).toBe("");
		expect(y.coordinator.snapshot().error).toContain("restore");
		y.coordinator.edit("new", []);
		await y.coordinator.enqueue();
		expect(y.store.save).not.toHaveBeenCalled();
		expect(y.start).not.toHaveBeenCalled();
	});
});

/** A relay's ANSWER and a lost answer are different facts, and the queue must
 *  treat them differently: one is recoverable work, the other is a HOLD. These
 *  are the review's R1-2/R1-3 expressed against the real error type, so the
 *  classification under test is the one `errors.ts` publishes. */
describe("definite refusals are not ambiguity", () => {
	const refused = (status: number, message: string) =>
		new RelayError("rejected", message, { status, detail: message });

	it("surfaces a refused create and lets the reader correct and retry", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/outside/home" });
		x.coordinator.edit("A", []);
		await x.coordinator.enqueue();
		x.create.reject(
			refused(400, "That folder doesn't exist on this computer."),
		);
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().phase).toBe("refused");
		expect(x.coordinator.snapshot().queue).toHaveLength(1);
		expect(x.coordinator.snapshot().error).toContain("folder");

		// The correction path: retry is a NEW attempt, not a replay of the refusal.
		await x.coordinator.retry();
		await x.coordinator.settled();
		expect(x.start).toHaveBeenCalledTimes(2);
	});

	it("keeps an unanswered create in the permanent HOLD", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/home/fixture" });
		x.coordinator.edit("A", []);
		await x.coordinator.enqueue();
		x.create.reject(new TypeError("network request failed"));
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().phase).toBe("unconfirmed");
		await x.coordinator.retry();
		expect(x.start).toHaveBeenCalledTimes(1);
	});

	it("returns a refused command to the editor and keeps draining", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/home/fixture" });
		x.coordinator.edit("invalid", []);
		await x.coordinator.enqueue();
		x.coordinator.edit("later", []);
		await x.coordinator.enqueue();
		let call = 0;
		x.send.mockImplementation(
			async (
				_id: string,
				message: { command_id: string; text: string; images?: unknown },
			) => {
				x.admissions.push({
					id: message.command_id,
					text: message.text,
					images: message.images,
				});
				if (++call === 1) throw refused(422, "that command is not valid here");
			},
		);
		x.create.resolve({ session_id: "session-a" });
		await x.coordinator.settled();
		// The rejected item is gone from the queue, its bytes are editable again, and
		// the message behind it was not stalled behind a dead replay.
		expect(x.coordinator.snapshot().queue).toHaveLength(0);
		expect(x.coordinator.snapshot().draft.text).toBe("invalid");
		expect(x.admissions.map((item) => item.text)).toEqual(["invalid", "later"]);
	});
});

/**
 * QA round 1: a refused create must not be a dead end. The copy asks the reader to
 * check the folder, so the controls and the restart path have to honour that.
 */
describe("a refused create is recoverable", () => {
	const refusal = () =>
		new RelayError("rejected", "That folder is outside your home.", {
			status: 400,
		});

	it("accepts a corrected selection and retries with the new target", async () => {
		const x = setup();
		x.setStart(async (call) => {
			if (call === 1) throw refusal();
			return { session_id: "session-a" };
		});
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/etc" });
		x.coordinator.edit("A", []);
		await x.coordinator.enqueue();
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().phase).toBe("refused");

		// The correction the copy promises: change the folder, then send again.
		await x.coordinator.configure({ cwd: "/tmp/valid" }, true);
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().phase).toBe("ready");
		expect(x.selections.at(-1)).toMatchObject({ cwd: "/tmp/valid" });
	});

	it("sends the selection exactly as the home built it, adding no model", async () => {
		/* The home went through a period of naming a model nobody chose, and the
		 * computer only applies its own configured default when the fields are
		 * ABSENT — so the absence has to survive the coordinator, not just the
		 * expression that built the selection. */
		const x = setup();
		x.setStart(async () => ({ session_id: "session-a" }));
		await x.coordinator.ready;
		await x.coordinator.configure({
			cwd: "/Users/reader/src/local-operator",
		});
		x.coordinator.edit("A", []);
		await x.coordinator.enqueue();
		await x.coordinator.settled();
		expect(x.selections.at(-1)).toStrictEqual({
			cwd: "/Users/reader/src/local-operator",
		});
	});

	it("replays a restored pending send WITHOUT the model the reader never chose (review round 2, R2-3)", async () => {
		/* The upgrade path: a build that invented `catalogue.models[0]` left a draft
		 * with a send still queued. `resume()` replays it before any screen effect can
		 * correct the record, so the strip has to happen where the record is restored. */
		const before = setup();
		await before.coordinator.ready;
		before.coordinator.edit("pending", []);
		await before.coordinator.enqueue();
		await before.coordinator.flush();
		const saved = before.disk();
		expect(saved?.queue).toHaveLength(1);
		const reloaded = setup({
			...(saved as StartupRecord),
			selection: {
				cwd: "/Users/reader/src/local-operator",
				provider: "anthropic",
				model_id: "claude-haiku-5-5",
			},
		});
		reloaded.setStart(async () => ({ session_id: "session-a" }));
		await reloaded.coordinator.ready;
		reloaded.coordinator.resume();
		await reloaded.coordinator.settled();
		expect(reloaded.selections).toStrictEqual([
			{ cwd: "/Users/reader/src/local-operator" },
		]);
	});

	it("replays a restored pending send WITHOUT its effort, like its model", async () => {
		/* An effort was chosen against a ladder and a relay capability this restore
		 * cannot re-check before `resume()` replays the queue; an effort the relay no
		 * longer licenses is a refused keyed start. The folder survives. */
		const before = setup();
		await before.coordinator.ready;
		before.coordinator.edit("pending", []);
		await before.coordinator.enqueue();
		await before.coordinator.flush();
		const reloaded = setup({
			...(before.disk() as StartupRecord),
			selection: {
				cwd: "/Users/reader/src/local-operator",
				provider: "anthropic",
				model_id: "claude-opus-5-5",
				effort: "high",
			},
		});
		reloaded.setStart(async () => ({ session_id: "session-a" }));
		await reloaded.coordinator.ready;
		reloaded.coordinator.resume();
		await reloaded.coordinator.settled();
		expect(reloaded.selections).toStrictEqual([
			{ cwd: "/Users/reader/src/local-operator" },
		]);
	});

	it("restores a persisted refused record instead of discarding its queue", async () => {
		const x = setup();
		x.setStart(async () => {
			throw refusal();
		});
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/etc" });
		x.coordinator.edit("keep me", []);
		await x.coordinator.enqueue();
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().phase).toBe("refused");

		// A fresh process over the same disk: the record is legal, the bytes survive.
		const reloaded = setup(x.disk());
		await reloaded.coordinator.ready;
		expect(reloaded.coordinator.snapshot().phase).toBe("refused");
		expect(
			reloaded.coordinator.snapshot().queue.map((item) => item.text),
		).toEqual(["keep me"]);
		expect(reloaded.coordinator.snapshot().error).toBeNull();
	});
});

/**
 * R3-1: a closed dispatch is a refusal to start, not an unknown outcome. It must
 * not leave the item in the blocked/HOLD state, because nothing was ever sent.
 */
describe("a sign-out refusal is not an ambiguous delivery", () => {
	it("returns the message to the editor when dispatch is closed", async () => {
		const session = setup();
		await session.coordinator.ready;
		await session.coordinator.configure({ cwd: "/home/fixture" });
		session.coordinator.edit("unsent", []);
		await session.coordinator.enqueue();
		session.send.mockImplementation(async () => {
			throw new DispatchClosedError();
		});
		session.create.resolve({ session_id: "session-a" });
		await session.coordinator.settled();
		expect(session.coordinator.snapshot().phase).not.toBe("blocked");
		expect(session.coordinator.snapshot().queue).toHaveLength(0);
		expect(session.coordinator.snapshot().error).toContain("not sent");
	});
});

/* UX U1, the trapped state: an ambiguous create leaves no session id, `retry()`
 * refuses it by design, and the old Home let Send keep appending to a queue that
 * nothing could drain. These three cases are the whole escape route. */
describe("a queue that cannot drain is not a dead end", () => {
	const unconfirmed = async () => {
		const x = setup();
		await x.coordinator.ready;
		x.coordinator.edit("first", []);
		await x.coordinator.enqueue();
		x.setStart(async () => {
			throw new Error("network unreachable");
		});
		await x.coordinator.configure({ cwd: "/home/fixture" });
		await x.coordinator.quiesce();
		expect(x.coordinator.snapshot().phase).toBe("unconfirmed");
		expect(x.coordinator.snapshot().queue).toHaveLength(1);
		return x;
	};

	it("refuses a send that would join the stranded queue and keeps the text editable", async () => {
		const x = await unconfirmed();
		x.coordinator.edit("second", []);
		await x.coordinator.enqueue();
		await x.coordinator.quiesce();

		expect(x.coordinator.snapshot().queue).toHaveLength(1);
		expect(x.coordinator.snapshot().draft.text).toBe("second");
		expect(x.coordinator.snapshot().error).toContain(
			"The first chat may be empty",
		);
	});

	it("returns the stranded messages to the editor, in order, with no invented id", async () => {
		const x = await unconfirmed();
		x.coordinator.edit("second", []);

		expect(await x.coordinator.restoreQueueToDraft()).toBe(true);
		const snapshot = x.coordinator.snapshot();
		expect(snapshot.queue).toHaveLength(0);
		expect(snapshot.draft.text).toBe("second\n\nfirst");
		expect(snapshot.sessionId).toBeNull();

		await x.coordinator.flush();
		expect(x.disk()?.queue).toHaveLength(0);
		expect(x.disk()?.draft.text).toBe("second\n\nfirst");
	});

	it("sends a stuck legacy queue in a new chat only on the named action", async () => {
		const x = await unconfirmed();
		const id = x.disk()?.queue[0]?.command_id;
		x.coordinator.edit("later", []);
		x.setStart(async () => ({ session_id: "fresh" }));
		await x.coordinator.retry(true);
		await x.coordinator.settled();
		expect(x.admissions).toEqual([{ id, text: "first" }]);
		expect(x.disk()?.draft.text).toBe("later");
	});
	it("lets Send recover a legacy draft already moved out of the queue, without the pencil", async () => {
		const x = await unconfirmed();
		await x.coordinator.restoreQueueToDraft();
		const y = setup(x.disk(), true);
		await y.coordinator.ready;
		y.create.resolve({ session_id: "new" });
		await y.coordinator.enqueue();
		await y.coordinator.settled();
		expect(y.admissions.map((row) => row.text)).toEqual(["first"]);
		expect(y.disk()?.draft.text).toBe("");
	});
	it("discards only on an explicit word", async () => {
		const x = setup();
		await x.coordinator.ready;
		x.coordinator.edit("held", []);
		await x.coordinator.enqueue();
		await x.coordinator.flush();
		expect(x.coordinator.snapshot().queue).toHaveLength(1);

		expect(await x.coordinator.discardQueue()).toBe(true);
		expect(x.coordinator.snapshot().queue).toHaveLength(0);
		expect(x.coordinator.snapshot().draft.text).toBe("");
		await x.coordinator.flush();
		expect(x.disk()?.queue).toHaveLength(0);
	});
});

/* R11-1: the queue head belongs to an in-flight drain. Moving or dropping it
 * under a held `send` re-sent an admitted message under a new id (duplicate
 * delivery) or lost it with no id left to reconcile. The fix refuses while a
 * flight is open, so both tests hold the send, try, and only then release. */
describe("queue surgery is refused while a send is in flight", () => {
	const held = async () => {
		const x = setup();
		await x.coordinator.ready;
		let release!: () => void;
		const gate = new Promise<void>((done) => {
			release = done;
		});
		x.send.mockImplementation(async (_id: string, message) => {
			await gate;
			x.admissions.push({ id: message.command_id, text: message.text });
		});
		x.setStart(async () => ({ session_id: "session-1" }));
		await x.coordinator.configure({ cwd: "/home/fixture" });
		x.coordinator.edit("held text", []);
		await x.coordinator.enqueue();
		// Let the drain reach the held send before the surgery is attempted.
		await Promise.resolve();
		await Promise.resolve();
		return { x, release };
	};

	it("refuses a restore, then the admitted message is delivered exactly once", async () => {
		const { x, release } = await held();

		expect(await x.coordinator.restoreQueueToDraft()).toBe(false);
		expect(x.coordinator.snapshot().queue).toHaveLength(1);
		expect(x.coordinator.snapshot().draft.text).toBe("");
		expect(x.coordinator.snapshot().error).toContain("being sent right now");

		release();
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().queue).toHaveLength(0);
		expect(x.admissions).toHaveLength(1);
	});

	it("refuses a discard, then the message is still delivered exactly once", async () => {
		const { x, release } = await held();

		expect(await x.coordinator.discardQueue()).toBe(false);
		expect(x.coordinator.snapshot().queue).toHaveLength(1);
		expect(x.coordinator.snapshot().error).toContain("being sent right now");

		release();
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().queue).toHaveLength(0);
		expect(x.coordinator.snapshot().phase).toBe("ready");
		expect(x.admissions).toHaveLength(1);
	});
});

/* TestFlight 906: "make sure that the user message appears smoothly in the view
 * optimistically". The home paints the reader's message from the outbox
 * (`startup-echoes.ts`); these pin the coordinator facts it paints from, so a
 * delivered message is never in NEITHER list (the row would blink out between
 * "left the queue" and "the transcript wrote it"). */
describe("delivered stand-ins for the optimistic rows", () => {
	it("publishes a delivered envelope before the queue drops it, in every frame", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/synthetic" });
		x.coordinator.edit("hello", [{ data_b64: "AAAA", mime_type: "image/png" }]);
		const frames: Array<{ queued: string[]; delivered: string[] }> = [];
		x.coordinator.subscribe(() => {
			const snap = x.coordinator.snapshot();
			frames.push({
				queued: snap.queue.map((m) => m.command_id),
				delivered: snap.delivered.map((m) => m.command_id),
			});
		});
		await x.coordinator.enqueue();
		const id = x.coordinator.snapshot().queue[0]?.command_id;
		expect(id).toBeDefined();
		x.create.resolve({ session_id: "session-1" });
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().queue).toEqual([]);
		const delivered = x.coordinator.snapshot().delivered;
		expect(delivered.map((m) => m.command_id)).toEqual([id]);
		// The bytes the row paints are the envelope's own, images included.
		expect(delivered[0]?.images?.[0]?.data_b64).toBe("AAAA");
		// From admission on, the id is in at least one list in every frame.
		const from = frames.findIndex((f) => f.queued.includes(id as string));
		expect(from).toBeGreaterThanOrEqual(0);
		for (const frame of frames.slice(from))
			expect(
				frame.queued.includes(id as string) ||
					frame.delivered.includes(id as string),
			).toBe(true);
	});

	it("drops a delivered stand-in once the transcript witnesses its id, and only then", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/synthetic" });
		x.coordinator.edit("hello", []);
		await x.coordinator.enqueue();
		x.create.resolve({ session_id: "session-1" });
		await x.coordinator.settled();
		const id = x.coordinator.snapshot().delivered[0]?.command_id as string;
		const before = x.coordinator.snapshot();
		x.coordinator.witness(new Set(["some-other-row"]));
		// No change, no publish: the same snapshot object.
		expect(x.coordinator.snapshot()).toBe(before);
		x.coordinator.witness(new Set([id]));
		expect(x.coordinator.snapshot().delivered).toEqual([]);
	});

	it("never marks a refused continuation delivered; the draft comes back", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/synthetic" });
		x.send.mockRejectedValueOnce(
			new RelayError("rejected", "No", { status: 400, detail: "No" }),
		);
		x.coordinator.edit("refuse me", []);
		await x.coordinator.enqueue();
		x.create.resolve({ session_id: "session-1" });
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().delivered).toEqual([]);
		expect(x.coordinator.snapshot().queue).toEqual([]);
		expect(x.coordinator.snapshot().draft.text).toBe("refuse me");
	});

	it("revocation clears delivered bytes with the queue", async () => {
		const x = setup();
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/synthetic" });
		x.coordinator.edit("private", []);
		await x.coordinator.enqueue();
		x.create.resolve({ session_id: "session-1" });
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().delivered).toHaveLength(1);
		x.coordinator.revoke();
		expect(x.coordinator.snapshot().delivered).toEqual([]);
	});
});
