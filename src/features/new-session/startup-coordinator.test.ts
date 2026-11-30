import { describe, expect, it, vi } from "vitest";
import { DispatchClosedError } from "@/relay/command-lifecycle";
import { RelayError } from "@/relay/errors";
import {
	hasStartingWork,
	StartupCoordinator,
	type StartupDeps,
	type StartupRecord,
} from "./startup-coordinator";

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
	options: {
		keyed?: boolean;
		clock?: () => number;
		licence?: () => Promise<boolean | null>;
		sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
	} = {},
) => {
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
	const checkpoint = vi.fn();
	const resumeSession = vi.fn(
		async (
			sessionId: string,
		): Promise<{ session_id: string; pid: number; starting?: boolean }> => ({
			session_id: sessionId,
			pid: 1,
		}),
	);
	const waitForLiveSession = vi.fn(
		async (_sessionId: string, _pid: number, _signal: AbortSignal) => false,
	);
	/* Backoff waits are recorded, never slept: the policy is asserted by value and
	 * the suite stays free of wall-clock time. */
	const delays: number[] = [];
	const deps: StartupDeps = {
		resumeSession,
		waitForLiveSession,
		store,
		checkpointDraft: checkpoint,
		start: (selection) => start(selection),
		keyedStart: async () => {
			const keyed = options.licence
				? await options.licence()
				: options.keyed === true;
			return keyed === null ? null : { keyed, isCurrent: () => true };
		},
		sleep: async (ms: number, signal: AbortSignal) => {
			delays.push(ms);
			await options.sleep?.(ms, signal);
		},
		random: () => 0.5,
		now: options.clock ?? (() => 0),
		send,
		isCurrent: () => valid,
		uuid: () =>
			`00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
	};
	const coordinator = new StartupCoordinator("authorization-a/server-a", deps);
	return {
		coordinator,
		checkpoint,
		store,
		start,
		send,
		create,
		entered,
		admissions,
		resumeSession,
		waitForLiveSession,
		selections,
		delays,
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

// Deferred barriers prove ordering without wall-clock sleeps or a fake successful network.
describe("durable provisional conversation", () => {
	it.each(["matching pause", "superseded pause"] as const)(
		"New rollback does not revive a pending automatic kick (%s)",
		async (kind) => {
			const x = setup(null, { keyed: true });
			await x.coordinator.ready;
			await x.coordinator.configure({ cwd: "/synthetic" });
			x.coordinator.edit("first", []);
			await x.coordinator.enqueue();
			await x.entered.promise;
			x.coordinator.edit("second", []);
			await x.coordinator.enqueue(); // Queues an automatic kick behind Start.
			const pause = x.coordinator.pause();
			const currentPause =
				kind === "superseded pause" ? x.coordinator.pause() : pause;
			x.coordinator.restoreExplicitAfterPause(pause);
			x.create.resolve({ session_id: "confirmed" });
			await x.coordinator.settled();
			expect(x.start).toHaveBeenCalledOnce();
			expect(x.send).not.toHaveBeenCalled();
			expect(x.coordinator.snapshot()).toMatchObject({
				sessionId: "confirmed",
				queue: [{ text: "first" }, { text: "second" }],
			});
			if (kind === "superseded pause") {
				expect(await x.coordinator.discardQueue()).toBe(false);
				x.coordinator.restoreExplicitAfterPause(currentPause);
			}
			expect(await x.coordinator.restoreQueueToDraft()).toBe(true);
			expect(x.coordinator.snapshot().draft.text).toContain("first");
			expect(x.coordinator.snapshot().draft.text).toContain("second");
			expect(x.send).not.toHaveBeenCalled();
		},
	);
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
		expect(x.start).toHaveBeenCalledExactlyOnceWith({
			cwd: "/home/fixture",
			provider: "test",
			model_id: "chosen",
		});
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
		expect(x.disk()?.sessionId).toBeNull();
		expect(x.coordinator.snapshot().sessionId).toBeNull();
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
		const x = setup();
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
			"never confirmed as started",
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
		x.send.mockImplementation(async (id: string, message) => {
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

/* A KEYED START IS SAFE TO REPEAT (docs/design/mobile-start-receipts.md). The
 * 2026-11-28 report: the computer created the conversation in 19 s, the phone
 * had given up at 20 s and wrote it off as "Start not confirmed" — leaving an
 * unnamed orphan and a duplicate on the reader's retry. With a creation key the
 * ambiguous outcome is retried under the SAME key until the receipt answers. */
const KEY = /^[0-9a-f-]{36}$/;
describe("keyed start (durable idempotency)", () => {
	const lost = () => new TypeError("network request failed");
	const refusal = (status: number, code: string, sessionId?: string) =>
		new RelayError("rejected", code, {
			status,
			code,
			envelope: "clear",
			...(sessionId ? { sessionId } : {}),
		});
	const send = async (x: ReturnType<typeof setup>, text = "hello") => {
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/home/fixture", model_id: "m" });
		x.coordinator.edit(text, []);
		await x.coordinator.enqueue();
	};

	it("(a) retries a lost first response under the SAME key and drains once the replay answers", async () => {
		const x = setup(null, { keyed: true });
		const onDisk: Array<string | undefined> = [];
		x.setStart(async (call) => {
			// Persisted BEFORE the network effect: the disk already holds the key.
			onDisk.push(x.disk()?.createRequestId);
			if (call === 1) throw lost();
			return { session_id: "s-one" };
		});
		await send(x);
		await x.coordinator.settled();
		const bodies = x.selections as Array<{ create_request_id?: string }>;
		expect(bodies).toHaveLength(2);
		expect(bodies[0]?.create_request_id).toMatch(KEY);
		expect(bodies[1]?.create_request_id).toBe(bodies[0]?.create_request_id);
		expect(onDisk).toEqual([
			bodies[0]?.create_request_id,
			bodies[0]?.create_request_id,
		]);
		// The retried body is the first body, byte for byte (the server freezes the
		// first intent and refuses a changed body under one key).
		expect(JSON.stringify(bodies[1])).toBe(JSON.stringify(bodies[0]));
		expect(x.coordinator.snapshot()).toMatchObject({
			sessionId: "s-one",
			phase: "ready",
			queue: [],
		});
		expect(x.send).toHaveBeenCalledTimes(1);
		// Outbox backoff: equal jitter at random() = 0.5 of the first 2 s step.
		expect(x.delays).toEqual([1_500]);
	});

	it("backs off like the send outbox: doubling to a 30 s cap, never immediate", async () => {
		const x = setup(null, { keyed: true });
		x.setStart(async (call) => {
			if (call <= 7) throw lost();
			return { session_id: "s-late" };
		});
		await send(x);
		await x.coordinator.settled();
		// d = min(30 s, 2 s * 2^(n-1)); jittered into [d/2, d] -> 0.75 d here.
		expect(x.delays).toEqual([
			1_500, 3_000, 6_000, 12_000, 22_500, 22_500, 22_500,
		]);
		expect(x.coordinator.snapshot().sessionId).toBe("s-late");
	});

	it("(b) a relaunch after the key was persisted and before any answer retries the SAME key", async () => {
		const first = setup(null, { keyed: true });
		await send(first);
		await first.entered.promise; // POST is in flight and never answers: the app is killed here
		const saved = structuredClone(first.disk());
		expect(saved?.phase).toBe("starting");
		expect(saved?.sessionId).toBeNull();
		const key = saved?.createRequestId;
		expect(key).toMatch(KEY);

		const second = setup(saved, { keyed: true });
		await second.coordinator.ready;
		// A keyed record is NOT written off as unconfirmed on restore.
		expect(second.coordinator.snapshot().phase).toBe("starting");
		second.setStart(async () => ({ session_id: "s-after-relaunch" }));
		second.coordinator.resume();
		await second.coordinator.settled();
		expect(
			(second.selections[0] as { create_request_id?: string })
				.create_request_id,
		).toBe(key);
		expect(second.coordinator.snapshot()).toMatchObject({
			sessionId: "s-after-relaunch",
			phase: "ready",
			queue: [],
		});
	});

	it("(c) keeps an indeterminate start on hold until explicit exact-session Resume", async () => {
		const x = setup(null, { keyed: true });
		x.setStart(async () => {
			throw refusal(409, "create_indeterminate", "named-by-relay");
		});
		await send(x);
		await x.coordinator.settled();
		expect(x.start).toHaveBeenCalledTimes(1);
		const held = {
			phase: "recover",
			sessionId: null,
			recoverySessionId: "named-by-relay",
		};
		expect(x.coordinator.snapshot()).toMatchObject(held);
		expect(x.disk()).toMatchObject(held);
		expect(x.send).not.toHaveBeenCalled();
		expect(x.resumeSession).not.toHaveBeenCalled();
		await x.coordinator.resumeHeld();
		await x.coordinator.settled();
		expect(x.start).toHaveBeenCalledTimes(1);
		expect(x.resumeSession).toHaveBeenCalledExactlyOnceWith(
			"named-by-relay",
			expect.any(Function),
		);
		expect(x.send).toHaveBeenCalledTimes(1);
		expect(x.send).toHaveBeenCalledWith(
			"named-by-relay",
			expect.objectContaining({ text: "hello" }),
			expect.any(Function),
		);
	});

	it("does not retry, edit or re-mint an intent whose key belongs to another request", async () => {
		const x = setup(null, { keyed: true });
		x.setStart(async () => {
			throw refusal(409, "create_conflict");
		});
		await send(x);
		await x.coordinator.settled();
		const saved = x.disk();
		expect(saved).toMatchObject({
			phase: "unconfirmed",
			startHold: "conflict",
		});
		await x.coordinator.retry();
		await x.coordinator.configure({ cwd: "/elsewhere" }, true);
		await x.coordinator.settled();
		expect(x.start).toHaveBeenCalledTimes(1);
		expect(x.disk()).toEqual(saved);
	});

	it.each([
		[503, "create_capacity"],
		[503, "create_receipts_unavailable"],
	])(
		"(d) %i %s surfaces, falls back to nothing, and keeps the key",
		async (status, code) => {
			const x = setup(null, { keyed: true });
			x.setStart(async () => {
				throw refusal(status, code);
			});
			await send(x);
			await x.coordinator.settled();
			const key = x.disk()?.createRequestId;
			expect(key).toMatch(KEY);
			expect(x.start).toHaveBeenCalledTimes(1);
			expect(x.coordinator.snapshot().phase).toBe(
				code === "create_capacity" ? "refused" : "unconfirmed",
			);
			expect(x.coordinator.snapshot().error).toBeTruthy();
			expect(x.coordinator.snapshot().queue).toHaveLength(1);
			if (code === "create_receipts_unavailable") {
				await x.coordinator.configure({ cwd: "/elsewhere" }, true);
				expect(x.disk()?.createRequestId).toBe(key);
			}
			// Retry replays the very same key, never an unkeyed start.
			x.setStart(async () => ({ session_id: "s-ok" }));
			await x.coordinator.retry();
			await x.coordinator.settled();
			expect(
				(x.selections[1] as { create_request_id?: string }).create_request_id,
			).toBe(key);
			expect(x.coordinator.snapshot().sessionId).toBe("s-ok");
		},
	);

	it("freezes the picker selection persisted while capability IO blocked admission", async () => {
		const gate = deferred<boolean>();
		const probe = deferred<void>();
		const x = setup(null, {
			licence: () => {
				probe.resolve();
				return gate.promise;
			},
		});
		let atWire: StartupRecord | null = null;
		x.setStart(async () => {
			atWire = x.disk();
			return { session_id: "frozen" };
		});
		await send(x);
		await probe.promise;
		await x.coordinator.configure(
			{ cwd: "/new-picker-choice", model_id: "picked" },
			true,
		);
		expect(x.start).not.toHaveBeenCalled();
		gate.resolve(true);
		await x.coordinator.settled();
		expect(atWire).toMatchObject({
			phase: "starting",
			selection: { cwd: "/new-picker-choice", model_id: "picked" },
			createRequestId: expect.stringMatching(KEY),
		});
		expect(x.selections).toEqual([
			{
				cwd: "/new-picker-choice",
				model_id: "picked",
				create_request_id: x.disk()?.createRequestId,
			},
		]);
	});

	it("keeps the original selection and key after loss, receipt outage, edits and relaunch", async () => {
		const first = setup(null, { keyed: true });
		first.setStart(async (attempt) => {
			if (attempt === 1)
				throw new Error("lost response after possible admission");
			throw refusal(503, "create_receipts_unavailable");
		});
		await send(first);
		await first.coordinator.settled();
		const saved = first.disk();
		expect(saved).toMatchObject({
			phase: "unconfirmed",
			startHold: "receipts",
			createRequestId: expect.stringMatching(KEY),
		});
		await first.coordinator.configure({ cwd: "/changed" }, true);
		expect(first.disk()).toEqual(saved);
		const restored = setup(saved, { keyed: true });
		restored.setStart(async () => ({ session_id: "original" }));
		await restored.coordinator.ready;
		restored.coordinator.resume();
		await restored.coordinator.configure(
			{ cwd: "/changed-after-relaunch" },
			true,
		);
		await restored.coordinator.settled();
		expect(restored.start).not.toHaveBeenCalled();
		await restored.coordinator.retry();
		await restored.coordinator.settled();
		expect(restored.selections).toEqual([first.selections[0]]);
		expect(restored.send).toHaveBeenCalledTimes(1);
	});

	it("won't forward a held key to a known-legacy relay or fall back to unkeyed", async () => {
		const first = setup(null, { keyed: true });
		await send(first);
		await first.entered.promise;
		const restored = setup(first.disk(), { keyed: false });
		await restored.coordinator.ready;
		restored.coordinator.resume();
		await restored.coordinator.settled();
		expect(restored.start).not.toHaveBeenCalled();
		expect(restored.disk()).toMatchObject({
			phase: "unconfirmed",
			startHold: "capability",
			createRequestId: first.disk()?.createRequestId,
		});
		await restored.coordinator.retry();
		await restored.coordinator.settled();
		expect(restored.start).not.toHaveBeenCalled();
		first.coordinator.pause();
		first.create.reject(new Error("first process closed"));
		await first.coordinator.settled();
	});

	it.each([42, "not-a-uuid", null])(
		"fails closed on a corrupt persisted key (%s)",
		async (badKey) => {
			const first = setup(null, { keyed: true });
			await send(first);
			await first.entered.promise;
			const corrupt = {
				...first.disk(),
				createRequestId: badKey,
			} as StartupRecord;
			const restored = setup(corrupt, { keyed: false });
			await restored.coordinator.ready;
			restored.coordinator.resume();
			await restored.coordinator.retry();
			await restored.coordinator.settled();
			expect(restored.coordinator.snapshot().error).toContain("restore");
			expect(restored.store.save).not.toHaveBeenCalled();
			expect(restored.start).not.toHaveBeenCalled();
			first.coordinator.pause();
			first.create.reject(new Error("first process closed"));
			await first.coordinator.settled();
		},
	);

	it.each(["wrong SID", "no PID", "scope withdrawn"] as const)(
		"does not release a held prompt on Resume: %s",
		async (caseName) => {
			const first = setup(null, { keyed: true });
			first.setStart(async () => {
				throw refusal(409, "create_indeterminate", "original");
			});
			await send(first);
			await first.coordinator.settled();
			const restored = setup(first.disk(), { keyed: true });
			await restored.coordinator.ready;
			restored.coordinator.resume();
			await restored.coordinator.settled();
			expect(restored.resumeSession).not.toHaveBeenCalled();
			const requested = deferred<void>();
			const response = deferred<{ session_id: string; pid: number }>();
			restored.resumeSession.mockImplementation(() => {
				requested.resolve();
				return response.promise;
			});
			const recovering = restored.coordinator.resumeHeld();
			await requested.promise;
			if (caseName === "scope withdrawn") {
				restored.revoke();
				restored.coordinator.revoke();
			}
			response.resolve({
				session_id: caseName === "wrong SID" ? "other" : "original",
				pid: caseName === "no PID" ? 0 : 1,
			});
			await recovering;
			await restored.coordinator.settled();
			expect(restored.resumeSession).toHaveBeenCalledExactlyOnceWith(
				"original",
				expect.any(Function),
			);
			expect(restored.disk()).toEqual(first.disk());
			expect(restored.coordinator.snapshot().sessionId).toBeNull();
			expect(restored.start).not.toHaveBeenCalled();
			expect(restored.send).not.toHaveBeenCalled();
		},
	);

	it.each(["restore", "discard"] as const)(
		"guards the Resume POST but lets %s cancel a passive early-ACK witness",
		async (action) => {
			const x = setup(null, { keyed: true });
			x.setStart(async () => {
				throw refusal(409, "create_indeterminate", "original");
			});
			await send(x);
			await x.coordinator.settled();
			const mutate = () =>
				action === "restore"
					? x.coordinator.restoreQueueToDraft()
					: x.coordinator.discardQueue();
			const post = deferred<void>();
			const ack = deferred<{
				session_id: string;
				pid: number;
				starting: boolean;
			}>();
			const watching = deferred<AbortSignal>();
			x.resumeSession.mockImplementation(() => {
				post.resolve();
				return ack.promise;
			});
			x.waitForLiveSession.mockImplementation(
				(_sid, _pid, signal) =>
					new Promise((resolve) => {
						// Model a sufficient witness racing cancellation. A success
						// callback after abort cannot adopt, save or drain anything.
						signal.addEventListener("abort", () => resolve(true), {
							once: true,
						});
						watching.resolve(signal);
					}),
			);
			const recovering = x.coordinator.resumeHeld();
			try {
				await post.promise;
				expect(await mutate()).toBe(false);
				expect(x.disk()?.queue).toHaveLength(1);
				ack.resolve({ session_id: "original", pid: 17, starting: true });
				const signal = await watching.promise;
				expect(await mutate()).toBe(true);
				expect(signal.aborted).toBe(true);
				expect(x.disk()).toMatchObject({
					phase: "recover",
					sessionId: null,
					recoverySessionId: "original",
					queue: [],
					draft: { text: action === "restore" ? "hello" : "", images: [] },
				});
				expect(x.coordinator.snapshot().recovering).toBe(false);
				expect(x.send).not.toHaveBeenCalled();
				expect(x.start).toHaveBeenCalledTimes(1);
			} finally {
				x.coordinator.pause();
				await recovering;
			}
		},
	);

	it("R3-1: a witnessed SID write cannot publish or send after authorization retires", async () => {
		const x = setup(null, { keyed: true });
		x.setStart(async () => {
			throw refusal(409, "create_indeterminate", "original");
		});
		await send(x);
		await x.coordinator.settled();
		x.resumeSession.mockResolvedValue({
			session_id: "original",
			pid: 17,
			starting: true,
		});
		x.waitForLiveSession.mockResolvedValue(true);
		const writing = deferred<void>();
		const release = deferred<void>();
		const save = x.store.save.getMockImplementation();
		if (!save) throw new Error("missing storage fixture");
		x.store.save.mockImplementation(async (record) => {
			if (record.sessionId === "original") {
				writing.resolve();
				await release.promise;
			}
			await save(record);
		});
		const resuming = x.coordinator.resumeHeld();
		try {
			await Promise.race([
				writing.promise,
				resuming.then(() => {
					throw new Error("Resume settled before the witnessed SID write");
				}),
			]);
			x.revoke(); // Future operations no longer own this authorization.
		} finally {
			release.resolve();
			await resuming;
		}
		expect(x.coordinator.snapshot()).toMatchObject({
			phase: "recover",
			sessionId: null,
		});
		expect(x.send).not.toHaveBeenCalled();
		expect(x.start).toHaveBeenCalledOnce();
	});

	it("a corrected selection is a NEW intent and gets a new key (the old key's body is frozen)", async () => {
		const x = setup(null, { keyed: true });
		x.setStart(async () => {
			throw refusal(400, "invalid_start_directory");
		});
		await send(x);
		await x.coordinator.settled();
		const first = x.disk()?.createRequestId;
		x.setStart(async () => ({ session_id: "s-fixed" }));
		await x.coordinator.configure({ cwd: "/home/other" }, true);
		await x.coordinator.settled();
		const second = (x.selections[1] as { create_request_id?: string })
			.create_request_id;
		expect(second).toMatch(KEY);
		expect(second).not.toBe(first);
	});

	it("(e) without the capability no key is sent or stored, and an unanswered create stays unconfirmed", async () => {
		const x = setup(null, { keyed: false });
		x.setStart(async () => {
			throw lost();
		});
		await send(x);
		await x.coordinator.settled();
		expect(x.start).toHaveBeenCalledTimes(1);
		expect(x.selections[0]).not.toHaveProperty("create_request_id");
		expect(x.disk()).not.toHaveProperty("createRequestId");
		expect(x.coordinator.snapshot().phase).toBe("unconfirmed");
		await x.coordinator.retry();
		expect(x.start).toHaveBeenCalledTimes(1);
		expect(x.delays).toEqual([]);
	});

	it("(f) a record saved before keys existed still loads and behaves as it did", async () => {
		const legacy: StartupRecord = {
			version: 1,
			scope: "authorization-a/server-a",
			phase: "unconfirmed",
			sessionId: null,
			selection: { cwd: "/home/fixture" },
			draft: { text: "", images: [] },
			queue: [
				{
					op: "prompt",
					command_id: "00000000-0000-4000-8000-0000000000aa",
					text: "old",
				},
			],
		};
		const x = setup(legacy, { keyed: true });
		await x.coordinator.ready;
		expect(x.coordinator.snapshot().phase).toBe("unconfirmed");
		await x.coordinator.retry();
		await x.coordinator.settled();
		// Its create may already exist and had no key: still terminal, never re-POSTed.
		expect(x.start).not.toHaveBeenCalled();
		// A legacy in-flight record (starting, no sid, no key) is written off as before.
		const starting = setup({ ...legacy, phase: "starting" }, { keyed: true });
		await starting.coordinator.ready;
		expect(starting.coordinator.snapshot().phase).toBe("unconfirmed");
	});

	it("stops after the keep-trying window, keeps the key, and Retry opens a new window with it", async () => {
		let t = 0;
		const x = setup(null, { keyed: true, clock: () => t });
		const key = () => x.disk()?.createRequestId;
		x.setStart(async () => {
			t += 5 * 60_000; // each failed attempt "takes" 5 min
			throw lost();
		});
		await send(x);
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().phase).toBe("unconfirmed");
		expect(x.coordinator.snapshot().queue).toHaveLength(1);
		const sent = x.start.mock.calls.length;
		expect(sent).toBeGreaterThan(1);
		const kept = key();
		expect(kept).toMatch(KEY);
		x.setStart(async () => ({ session_id: "s-recovered" }));
		await x.coordinator.retry();
		await x.coordinator.settled();
		expect(
			(x.selections.at(-1) as { create_request_id?: string }).create_request_id,
		).toBe(kept);
		expect(x.coordinator.snapshot()).toMatchObject({
			sessionId: "s-recovered",
			phase: "ready",
		});
	});

	it("a send while a keyed start is unconfirmed is queued, not refused: Retry can still drain it", async () => {
		let t = 0;
		const x = setup(null, { keyed: true, clock: () => t });
		x.setStart(async () => {
			t += 20 * 60_000;
			throw lost();
		});
		await send(x, "first");
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().phase).toBe("unconfirmed");
		x.setStart(async () => ({ session_id: "s-q" }));
		x.coordinator.edit("second", []);
		await x.coordinator.enqueue();
		await x.coordinator.settled();
		expect(x.start).toHaveBeenCalledTimes(1);
		expect(x.coordinator.snapshot().queue.map((m) => m.text)).toEqual([
			"first",
			"second",
		]);
		await x.coordinator.retry();
		await x.coordinator.settled();
		expect(x.admissions.map((m) => m.text)).toEqual(["first", "second"]);
	});

	it("does not strand a manual Retry button when the app pauses during its capability read", async () => {
		const probe = deferred<boolean>();
		const waiting = deferred<void>();
		let holdProbe = false;
		let now = 0;
		const x = setup(null, {
			clock: () => now,
			licence: async () => {
				if (!holdProbe) return true;
				waiting.resolve();
				return probe.promise;
			},
		});
		x.setStart(async () => {
			now += 20 * 60_000;
			throw lost();
		});
		await send(x);
		await x.coordinator.settled();
		holdProbe = true;
		await x.coordinator.retry();
		await waiting.promise;
		expect(x.coordinator.snapshot().retrying).toBe(true);
		x.coordinator.pause();
		x.coordinator.resume();
		probe.resolve(true);
		await x.coordinator.settled();
		expect(x.coordinator.snapshot()).toMatchObject({
			phase: "unconfirmed",
			retrying: false,
			error: expect.any(String),
		});
		expect(x.start).toHaveBeenCalledTimes(1);
	});

	it.each(["foreground", "restore", "discard"] as const)(
		"can interrupt only the passive backoff: %s",
		async (action) => {
			const asleep = deferred<void>();
			const x = setup(null, {
				keyed: true,
				sleep: (_delay, signal) =>
					new Promise<void>((resolve) => {
						signal.addEventListener("abort", () => resolve(), { once: true });
						asleep.resolve();
					}),
			});
			x.setStart(async (attempt) => {
				if (attempt === 1) throw new Error("lost response");
				return { session_id: "s-restored" };
			});
			await send(x);
			await asleep.promise;
			const key = x.disk()?.createRequestId;
			if (action === "foreground") {
				x.coordinator.pause();
				x.coordinator.resume();
			} else if (action === "restore") {
				expect(await x.coordinator.restoreQueueToDraft()).toBe(true);
			} else {
				expect(await x.coordinator.discardQueue()).toBe(true);
			}
			await x.coordinator.settled();
			expect(x.disk()?.createRequestId).toBe(key);
			expect(x.coordinator.snapshot().queue).toEqual([]);
			expect(x.start).toHaveBeenCalledTimes(action === "foreground" ? 2 : 1);
			expect(x.coordinator.snapshot().draft.text).toBe(
				action === "restore" ? "hello" : "",
			);
			if (action !== "foreground") {
				const reopened = setup(x.disk(), { keyed: true });
				reopened.setStart(async () => ({ session_id: "s-restored" }));
				await reopened.coordinator.ready;
				reopened.coordinator.resume();
				await reopened.coordinator.settled();
				expect(hasStartingWork(reopened.coordinator.snapshot())).toBe(false);
				expect(reopened.start).not.toHaveBeenCalled();
				await reopened.coordinator.configure({ cwd: "/other" }, true);
				const text = action === "restore" ? "hello" : "again";
				if (action === "discard") reopened.coordinator.edit(text, []);
				await reopened.coordinator.enqueue();
				await reopened.coordinator.settled();
				expect(reopened.selections).toEqual(x.selections);
				expect(reopened.admissions.map((item) => item.text)).toEqual([text]);
				expect(reopened.disk()?.queue).toEqual([]);
			}
		},
	);

	it.each(["retry", "resume"] as const)(
		"an empty %s hold uses the original binding on explicit Send",
		async (action) => {
			const x = setup(null, { keyed: true });
			x.setStart(async (call) => {
				if (call === 1)
					throw action === "retry"
						? refusal(503, "create_receipts_unavailable")
						: refusal(409, "create_indeterminate", "original");
				return { session_id: "original" };
			});
			await send(x);
			await x.coordinator.settled();
			const held = x.disk();
			expect(await x.coordinator.restoreQueueToDraft()).toBe(true);
			expect(x.start).toHaveBeenCalledTimes(1);
			expect(x.resumeSession).not.toHaveBeenCalled();
			await x.coordinator.enqueue(); // user explicitly re-sends the restored draft
			await x.coordinator.settled();
			if (action === "resume") {
				expect(x.start).toHaveBeenCalledTimes(1);
				expect(x.resumeSession).toHaveBeenCalledExactlyOnceWith(
					"original",
					expect.any(Function),
				);
			} else {
				expect(x.selections).toEqual([x.selections[0], x.selections[0]]);
				expect(x.resumeSession).not.toHaveBeenCalled();
			}
			expect(x.admissions.map((item) => item.text)).toEqual(["hello"]);
			expect(x.disk()).toMatchObject({
				phase: "ready",
				sessionId: "original",
				queue: [],
			});
			expect(held?.createRequestId).toBeDefined();
		},
	);

	it("commits Restore with the original text and image even when the editor changes during save", async () => {
		const asleep = deferred<void>();
		const x = setup(null, {
			keyed: true,
			sleep: (_delay, signal) =>
				new Promise<void>((resolve) => {
					signal.addEventListener("abort", () => resolve(), { once: true });
					asleep.resolve();
				}),
		});
		x.setStart(async () => {
			throw lost();
		});
		const queued = { mime_type: "image/png" as const, data_b64: "YWJj" };
		const newer = { mime_type: "image/png" as const, data_b64: "ZGVm" };
		await x.coordinator.ready;
		await x.coordinator.configure({ cwd: "/home/fixture" });
		x.coordinator.edit("original", [queued]);
		await x.coordinator.enqueue();
		await asleep.promise;
		const before = x.disk();
		const entered = deferred<void>();
		const release = deferred<void>();
		const writingLatest = deferred<void>();
		const releaseLatest = deferred<void>();
		const write = x.store.save.getMockImplementation();
		if (!write) throw new Error("missing fixture save");
		x.store.save
			.mockImplementationOnce(async (record) => {
				entered.resolve();
				await release.promise;
				await write(record);
			})
			.mockImplementationOnce(async (record) => {
				writingLatest.resolve();
				await releaseLatest.promise;
				await write(record);
			});
		const restoring = x.coordinator.restoreQueueToDraft();
		await entered.promise;
		try {
			x.coordinator.edit("new typing", [newer]);
			expect(x.disk()).toEqual(before);
			expect(x.coordinator.snapshot().queue).toHaveLength(1);
			release.resolve();
			// An early true would leave the next edit free to erase the transfer.
			expect(
				await Promise.race([
					writingLatest.promise.then(() => "saving"),
					restoring.then(() => "returned"),
				]),
			).toBe("saving");
			x.coordinator.edit("latest typing", [newer]);
		} finally {
			release.resolve();
			releaseLatest.resolve();
		}
		expect(await restoring).toBe(true);
		const draft = {
			text: "latest typing\n\noriginal",
			images: [newer, queued],
		};
		expect(x.disk()).toMatchObject({
			queue: [],
			draft,
			createRequestId: before?.createRequestId,
		});
		await x.coordinator.flush();
		expect(x.coordinator.snapshot()).toMatchObject({ queue: [], draft });
		const reopened = setup(x.disk());
		await reopened.coordinator.ready;
		expect(reopened.coordinator.snapshot()).toMatchObject({ queue: [], draft });
		expect(x.start).toHaveBeenCalledTimes(1);
		expect(x.send).not.toHaveBeenCalled();
	});

	it("does not start a second flight or retry after a pause (app backgrounded)", async () => {
		const x = setup(null, { keyed: true });
		x.setStart(async (call) => {
			if (call === 1) {
				x.coordinator.pause();
				throw lost();
			}
			return { session_id: "s-resumed" };
		});
		await send(x);
		await x.coordinator.settled();
		expect(x.start).toHaveBeenCalledTimes(1);
		expect(x.coordinator.snapshot().phase).toBe("starting");
		x.coordinator.resume();
		await x.coordinator.settled();
		expect(x.coordinator.snapshot().sessionId).toBe("s-resumed");
		expect(
			(x.selections[1] as { create_request_id?: string }).create_request_id,
		).toBe(
			(x.selections[0] as { create_request_id?: string }).create_request_id,
		);
	});
});
