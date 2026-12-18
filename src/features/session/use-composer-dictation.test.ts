/**
 * Issue #323 through the REAL composer hook (`use-composer.ts`) and the real
 * dictation hook under it: a resting mic line ("Couldn’t start recording…")
 * stayed on the dictation row after the reader typed and sent, because nothing
 * but a new press, a cancel or `available` ever left it.
 *
 * The machine's rule is pinned in `stt/__tests__/dictation-machine.test.ts`; this
 * file pins the WIRING the rule depends on: the field's change handler
 * (`ComposerState.setDraft`, what the session screen hands the TextInput) ends
 * the line, a send ends it, and the transcript append does NOT — it is what the
 * `added` line announces, so ending it there would hide the announcement.
 *
 * Only the platform edge is faked: `@/stt/recorder` (no native recorder in Node)
 * answers the permission and the start as each test needs, and the relay client
 * is a fake that accepts every command and answers a transcription at once. The draft is driven through the hook's `editor` seam,
 * as in `use-composer-echo.test.ts`, so no device storage read races the
 * assertions.
 */
import { act, createElement, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as authorization from "@/connection/startup-authorization";
import type { Capabilities, PromptImage, TranscriptEntry } from "@/contracts";
import { StartupCoordinator } from "@/features/new-session/startup-coordinator";
import * as storage from "@/features/session/device-storage";
import { envelopeStoreFor } from "@/features/session/envelope-store";
import {
	type InlineReplies,
	useInlineReplies,
} from "@/features/session/inline-replies";
import { withInlineUi } from "@/features/session/live-inline-ui";
import { outbox } from "@/features/session/outbox";
import {
	clearPendingEchoes,
	pendingEchoFor,
} from "@/features/session/pending-echo";
import {
	type ComposerState,
	useComposer,
} from "@/features/session/use-composer";
import {
	type DictationState,
	useDictation,
	useHomeDictation,
	useReleaseOrphanedTake,
} from "@/features/session/use-dictation";
import { malformedFrameError, type RelayEndpoints, RelayError } from "@/relay";
import { MAX_RECORDING_MS } from "@/stt/dictation";
import {
	DICTATION_OUTCOME_COPY,
	HELD_TAKE_TTL_MS,
} from "@/stt/dictation-machine";
import type {
	ActiveRecording,
	MicPermission,
	MicrophoneRecording,
} from "@/stt/recorder";
import { STT_COPY } from "@/stt/transcribe";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/** What the fake platform answers on the next press. */
const mic = vi.hoisted(() => ({
	permission: "granted" as MicPermission,
	start: (): ActiveRecording | null => null,
}));

vi.mock("@/stt/recorder", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/stt/recorder")>()),
	canRecord: () => true,
	warmRecorder: () => undefined,
	requestMicPermission: async () => mic.permission,
	startRecording: async () => mic.start(),
	/* The take's file is read through `expo-file-system`, which has no Node
	 * host; the stand-ins record the ORDER of read, discard and upload so "the
	 * file is gone before the upload" and "a retry reads no file" are assertions. */
	discardRecording: async () => {
		files.order.push("discard");
	},
	readRecordingBytes: async () => {
		files.order.push("read");
		files.reads += 1;
		if (files.readFails) throw new Error("EIO");
		return files.bytes;
	},
}));

/** What the fake file system and the fake relay saw, across read/discard/upload. */
const files = vi.hoisted(() => ({
	order: [] as string[],
	reads: 0,
	readFails: false,
	bytes: new Uint8Array([1]),
}));

const haptics = vi.hoisted(() => ({ haptic: vi.fn() }));
vi.mock("@/lib/haptics", () => haptics);

// Native UUID generation belongs to Expo; this Node hook host has no bridge.
vi.mock("expo-crypto", async () => ({
	randomUUID: (await import("node:crypto")).randomUUID,
}));

// Device storage does not exist in Node; the envelope store needs a backing.
vi.mock("@/features/session/envelope-store", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/features/session/envelope-store")>();
	const relay = await import("@/relay");
	const stores = new Map<
		string,
		InstanceType<typeof relay.RetryEnvelopeStore>
	>();
	return {
		...original,
		envelopeStoreFor: (sessionId: string) => {
			let store = stores.get(sessionId);
			if (store === undefined) {
				store = new relay.RetryEnvelopeStore({
					store: relay.memoryEnvelopeStore(),
				});
				stores.set(sessionId, store);
			}
			return store;
		},
	};
});

/** A relay that advertises speech-to-text, so the mic is live (not set-up). */
const VOICE = {
	stt: { available: true, path: "synthetic-stt" },
} as unknown as Capabilities;

let SID = "s-composer-dictation-0";
let sessions = 0;

function fakeClient(beforeAck?: (attempt: number) => void | Promise<void>) {
	const commands: Record<string, unknown>[] = [];
	const transcribe = {
		status: 200,
		body: JSON.stringify({ text: "", path: "" }),
		wait: null as Promise<void> | null,
		/** Throws instead of answering: a transport failure, or a 401's RelayError. */
		throws: null as unknown,
	};
	/** Every upload: the `audio` part it was handed. */
	const calls: { audio: { bytes: () => Promise<Uint8Array> } }[] = [];
	const client = {
		async command(_sessionId: string, body: Record<string, unknown>) {
			commands.push(body);
			await beforeAck?.(commands.length);
			return { ok: true, detail: "queued" };
		},
		transcribe: async (form: {
			audio: { bytes: () => Promise<Uint8Array> };
		}) => {
			files.order.push("transcribe");
			calls.push(form);
			await transcribe.wait;
			if (transcribe.throws !== null) throw transcribe.throws;
			return { status: transcribe.status, text: transcribe.body };
		},
	} as unknown as RelayEndpoints;
	return { client, commands, transcribe, calls };
}

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let composer: ComposerState | null = null;

function Host({
	client,
	initial,
	streaming = false,
}: {
	client: RelayEndpoints;
	initial: string;
	streaming?: boolean;
}) {
	const [draft, setDraft] = useState(initial);
	const [images, setImages] = useState<PromptImage[]>([]);
	composer = useComposer({
		sessionId: SID,
		source: {
			endpoints: client,
			baseUrl: null,
			fromOrigin: false,
			reason: "ok",
		},
		streaming,
		ended: false,
		capabilities: VOICE,
		editor: { draft, images, setDraft, setImages },
	});
	return null;
}

const c = () => composer as ComposerState;

const mount = async (
	client: RelayEndpoints,
	initial = "",
	streaming = false,
) => {
	await act(async () =>
		root?.render(createElement(Host, { client, initial, streaming })),
	);
};

/** Lets the hook's awaits (permission, start, upload) run, then flushes renders. */
const settle = async () => {
	for (let i = 0; i < 5; i++)
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
};

/** A press the fake platform refuses, resting the row on its line. */
const refusedPress = async (permission: MicPermission) => {
	mic.permission = permission;
	await act(async () => c().voice.press());
	await settle();
};

beforeEach(() => {
	haptics.haptic.mockClear();
	files.order = [];
	files.reads = 0;
	files.readFails = false;
	files.bytes = new Uint8Array([1]);
	sessions += 1;
	SID = `s-composer-dictation-${sessions}`;
	mic.permission = "granted";
	mic.start = () => null;
	clearPendingEchoes();
	composer = null;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	outbox.abandonAll();
	outbox.setClient(null);
	vi.restoreAllMocks();
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
	clearPendingEchoes();
});

it.each([false, true])(
	"new chat: retain edits and photos across a delayed transcript (cancel: %s)",
	async (cancel) => {
		const { client, transcribe } = fakeClient();
		const response = Promise.withResolvers<void>();
		transcribe.wait = response.promise;
		transcribe.body = JSON.stringify({ text: "at sunset", path: "synthetic" });
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///synthetic/take.m4a",
				name: "take.m4a",
				mimeType: "audio/mp4",
				durationMs: 1200,
			}),
			cancel: async () => undefined,
			level: () => null,
		});
		const send = vi.fn(async () => {});
		const owner = new StartupCoordinator("synthetic", {
			store: { load: async () => null, save: async () => {} },
			start: async () => ({ session_id: SID }),
			send,
			isCurrent: () => true,
			uuid: () => "00000000-0000-4000-8000-000000000001",
		});
		await owner.configure({ cwd: "/synthetic" });
		owner.edit("first", [{ mime_type: "image/jpeg", data_b64: "YQ==" }]);
		let voice: DictationState;
		function Home() {
			const { draft } = useSyncExternalStore(owner.subscribe, owner.snapshot);
			voice = useHomeDictation({
				endpoints: client,
				capabilities: VOICE,
				draft: draft.text,
				setDraft: (text) => owner.edit(text, owner.snapshot().draft.images),
				onError: (message) => {
					throw new Error(message);
				},
			});
			return null;
		}
		await act(async () => root?.render(createElement(Home)));
		await act(async () => voice.press());
		await settle();
		await act(async () => voice.press());
		await settle();
		const currentVoice = () => voice;
		expect(currentVoice().phase).toBe("transcribing");
		const images = [{ mime_type: "image/png", data_b64: "Yg==" }];
		await act(async () => owner.edit("second photo", images));
		const attached = owner.snapshot().draft.images;
		if (cancel) await act(async () => voice.cancel());
		await act(async () => response.resolve());
		await settle();
		const text = cancel ? "second photo" : "second photo at sunset";
		expect(currentVoice().phase).toBe("idle");
		expect(owner.snapshot().draft).toEqual({ text, images });
		expect(owner.snapshot().draft.images).toBe(attached);
		await act(async () => {
			await owner.enqueue();
			await owner.settled();
		});
		expect(send).toHaveBeenCalledExactlyOnceWith(
			SID,
			expect.objectContaining({ text, images }),
			expect.any(Function),
		);
	},
);

describe("a resting mic line in the session composer (issue #323)", () => {
	it("ends on the reader's own edit of the draft", async () => {
		const { client } = fakeClient();
		await mount(client);
		// `undetermined` is "the permission could not be asked": the mic-failed line.
		await refusedPress("undetermined");
		expect(c().voice.status).toBe(DICTATION_OUTCOME_COPY["mic-failed"]);
		await act(async () => c().setDraft("t"));
		expect(c().voice.status).toBe("");
		expect(c().draft).toBe("t");
	});

	it("ends when the reader clears the draft with × (round 1, D1/Q1)", async () => {
		// The clear-draft control is the reader's own deletion; without this the
		// line sat under an emptied field, the exact frame #323 was reported from.
		const { client } = fakeClient();
		await mount(client, "summarise the notes");
		await refusedPress("undetermined");
		expect(c().voice.status).toBe(DICTATION_OUTCOME_COPY["mic-failed"]);
		await act(async () => c().clearUnsentDraft());
		expect(c().draft).toBe("");
		expect(c().voice.status).toBe("");
	});

	it("ends when the message is sent", async () => {
		const { client, commands } = fakeClient();
		await mount(client, "summarise the notes");
		await refusedPress("denied");
		expect(c().voice.status).toBe(DICTATION_OUTCOME_COPY.blocked);
		await act(async () => c().send());
		await settle();
		expect(commands).toHaveLength(1);
		expect(c().voice.status).toBe("");
	});

	it("keeps the transcript's own line through the append, and ends it on the next edit", async () => {
		const { client, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({ text: "run the tests", path: "x" });
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///synthetic/take.m4a",
				name: "take.m4a",
				mimeType: "audio/mp4",
				durationMs: 1200,
			}),
			cancel: async () => undefined,
			level: () => null,
		});
		await mount(client);
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("recording");
		await act(async () => c().voice.press());
		await settle();
		// The append landed AND its announcement survived it: the transcript setter
		// is not the field's change handler.
		expect(c().draft).toBe("run the tests");
		expect(c().voice.status).toBe(DICTATION_OUTCOME_COPY.added);
		await act(async () => c().setDraft("run the tests twice"));
		expect(c().voice.status).toBe("");
	});
});

describe("send now (↑): stop, transcribe and send as one message", () => {
	const stub = () => {
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///synthetic/send-now.m4a",
				name: "send-now.m4a",
				mimeType: "audio/mp4",
				durationMs: 1500,
			}),
			cancel: async () => undefined,
			level: () => null,
		});
	};
	const record = async () => {
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("recording");
	};

	it("sends the draft and the words as ONE prompt, and leaves no line", async () => {
		const { client, commands, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({ text: "and run it", path: "x" });
		stub();
		await mount(client, "build the app");
		await record();
		await act(async () => c().voice.finishAndSend());
		await settle();
		expect(commands).toHaveLength(1);
		expect(JSON.stringify(commands[0])).toContain("build the app and run it");
		expect(c().voice.phase).toBe("idle");
		expect(c().voice.status).toBe("");
		/* The take was a send, not a landing in the draft: no flash cue. */
		expect(c().voice.landedCount).toBe(0);
	});

	it("is a steer while a turn is running (the relay's own rule)", async () => {
		const { client, commands, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({ text: "also stop early", path: "x" });
		stub();
		await mount(client, "", true);
		await record();
		await act(async () => c().voice.finishAndSend());
		await settle();
		expect(commands).toHaveLength(1);
		expect(commands[0]?.op).toBe("steer");
	});

	it("upgrades a take that is already transcribing", async () => {
		const { client, commands, transcribe } = fakeClient();
		const response = Promise.withResolvers<void>();
		transcribe.wait = response.promise;
		transcribe.body = JSON.stringify({ text: "late words", path: "x" });
		stub();
		await mount(client);
		await record();
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("transcribing");
		await act(async () => c().voice.finishAndSend());
		expect(c().voice.intent).toBe("send");
		await act(async () => response.resolve());
		await settle();
		expect(commands).toHaveLength(1);
		expect(JSON.stringify(commands[0])).toContain("late words");
	});

	it("sends nothing, and lands nothing, for an empty transcript", async () => {
		const { client, commands, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({ text: "", path: "" });
		stub();
		await mount(client, "keep me");
		await record();
		await act(async () => c().voice.finishAndSend());
		await settle();
		expect(commands).toHaveLength(0);
		expect(c().draft).toBe("keep me");
		expect(c().voice.status).toBe(DICTATION_OUTCOME_COPY.empty);
	});

	it("sends nothing when the transcription fails", async () => {
		const { client, commands, transcribe } = fakeClient();
		transcribe.status = 503;
		transcribe.body = JSON.stringify({ code: "isolation_unavailable" });
		stub();
		await mount(client, "keep me");
		await record();
		await act(async () => c().voice.finishAndSend());
		await settle();
		expect(commands).toHaveLength(0);
		expect(c().draft).toBe("keep me");
		expect(c().error).toBe(STT_COPY.isolationUnavailable);
	});

	it("sends nothing when ✕ discards the take while it is transcribing", async () => {
		const { client, commands, transcribe } = fakeClient();
		const response = Promise.withResolvers<void>();
		transcribe.wait = response.promise;
		transcribe.body = JSON.stringify({ text: "never", path: "x" });
		stub();
		await mount(client, "keep me");
		await record();
		await act(async () => c().voice.finishAndSend());
		await act(async () => c().voice.cancel());
		await act(async () => response.resolve());
		await settle();
		expect(commands).toHaveLength(0);
		expect(c().draft).toBe("keep me");
	});

	it("never auto-sends Voice Lock's unfiltered passthrough: it lands as an edit", async () => {
		const { client, commands, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({
			text: "unfiltered note",
			path: "x",
			speaker_isolation: {
				applied: false,
				mode: "voiceprint",
				outcome: "degraded_passthrough",
				degraded: true,
				background_words_filtered: 0,
			},
		});
		stub();
		await mount(client);
		await record();
		await act(async () => c().voice.finishAndSend());
		await settle();
		expect(commands).toHaveLength(0);
		expect(c().draft).toBe("unfiltered note");
		expect(c().voice.warning).not.toBeNull();
		/* Words did land in the draft (for review), so they flash and tick. */
		expect(c().voice.landedCount).toBe(1);
		expect(haptics.haptic).toHaveBeenCalledExactlyOnceWith("light");
	});

	it("ticks once for words that land with ✓", async () => {
		const { client, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({ text: "just words", path: "x" });
		stub();
		await mount(client);
		await record();
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.landedCount).toBe(1);
		expect(haptics.haptic).toHaveBeenCalledExactlyOnceWith("light");
	});

	it("a plain ✓ still only lands the words, shows no visible line later, and counts one landing", async () => {
		const { client, commands, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({ text: "just words", path: "x" });
		stub();
		await mount(client);
		await record();
		await act(async () => c().voice.press());
		await settle();
		expect(commands).toHaveLength(0);
		expect(c().draft).toBe("just words");
		expect(c().voice.landedCount).toBe(1);
		expect(c().voice.intent).toBe("edit");
	});

	it("clears a resting line by itself after its time (8 s for a blocked mic)", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			const { client } = fakeClient();
			await mount(client);
			await refusedPress("denied");
			expect(c().voice.status).toBe(DICTATION_OUTCOME_COPY.blocked);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(8001);
			});
			expect(c().voice.status).toBe("");
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("a failed transcription's error line clears itself", () => {
	it("after 8 s, and only if it is still the same sentence", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			const { client, transcribe } = fakeClient();
			/* A refusal a re-send would repeat: not held, so its line still clears
			 * itself (a retryable failure keeps its line until the hold ends). */
			transcribe.status = 413;
			transcribe.body = JSON.stringify({ error: STT_COPY.tooLarge });
			mic.start = () => ({
				stop: async () => ({
					uri: "file:///synthetic/fail.m4a",
					name: "fail.m4a",
					mimeType: "audio/mp4",
					durationMs: 900,
				}),
				cancel: async () => undefined,
				level: () => null,
			});
			await mount(client);
			await act(async () => c().voice.press());
			await settle();
			await act(async () => c().voice.press());
			await settle();
			expect(c().error).toBe(STT_COPY.tooLarge);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(7000);
			});
			expect(c().error).toBe(STT_COPY.tooLarge);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(1500);
			});
			expect(c().error).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("a failed transcription's clearing timer", () => {
	it("is cancelled when the composer unmounts, not left to fire on a gone hook", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			const { client, transcribe } = fakeClient();
			/* A refusal a re-send would repeat: not held, so its line still clears
			 * itself (a retryable failure keeps its line until the hold ends). */
			transcribe.status = 413;
			transcribe.body = JSON.stringify({ error: STT_COPY.tooLarge });
			mic.start = () => ({
				stop: async () => ({
					uri: "file:///synthetic/fail.m4a",
					name: "fail.m4a",
					mimeType: "audio/mp4",
					durationMs: 900,
				}),
				cancel: async () => undefined,
				level: () => null,
			});
			await mount(client);
			await act(async () => c().voice.press());
			await settle();
			await act(async () => c().voice.press());
			await settle();
			expect(c().error).toBe(STT_COPY.tooLarge);
			/* Only the error line's own timer is armed at this point (the take is
			 * over and the outcome line's timers are for settled outcomes). */
			const before = vi.getTimerCount();
			await act(async () => root?.render(null));
			expect(vi.getTimerCount()).toBeLessThan(before);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("Undo after Clear puts back the text and the photos", () => {
	it("restoreDraft returns exactly what clearUnsentDraft took", async () => {
		const { client } = fakeClient();
		await mount(client, "keep this thought");
		const photo = { mime_type: "image/png", data_b64: "Yg==" };
		await act(async () => c().addImage(photo));
		const text = c().draft;
		const taken = c().images;
		expect(taken).toEqual([photo]);
		await act(async () => c().clearUnsentDraft());
		expect(c().draft).toBe("");
		expect(c().images).toEqual([]);
		await act(async () => c().restoreDraft(text, taken));
		expect(c().draft).toBe("keep this thought");
		expect(c().images).toEqual([photo]);
	});
});

describe("inline replies in the primary composer", () => {
	const photo = { mime_type: "image/png", data_b64: "Yg==" };
	const prompt = "/compact $report";
	const action = {
		offset: 0,
		payload: {
			type: "actions",
			title: "Next",
			items: [{ label: "Shorten", prompt }],
		},
	};
	const row = {
		id: "answer",
		kind: "assistant",
		final: true,
		text: "Legacy",
	} as TranscriptEntry;
	const twins = withInlineUi(
		{
			version: 1,
			messages: { answer: { version: 1, text: "", widgets: [action, action] } },
		},
		[row],
	);
	const cards = withInlineUi(
		{
			version: 1,
			messages: {
				answer: {
					version: 1,
					text: "",
					widgets: [
						action,
						{
							offset: 0,
							payload: {
								type: "preferences",
								title: "Plan",
								fields: [
									{
										kind: "single",
										id: "pace",
										label: "Pace",
										options: ["Busy", "Slow"],
										default: "Busy",
									},
									{ kind: "text", id: "notes", label: "Notes" },
								],
							},
						},
					],
				},
			},
		},
		[row],
	);
	let replies: InlineReplies;
	function ReplyHost({
		client,
		blocked,
		owner,
		entries = cards,
		stored,
	}: {
		client: RelayEndpoints;
		blocked: boolean;
		owner: string;
		entries?: typeof cards;
		stored?: boolean;
	}) {
		const [draft, setDraft] = useState("Book 2 tickets");
		const [images, setImages] = useState<PromptImage[]>([photo]);
		replies = useInlineReplies(owner, entries, blocked);
		composer = useComposer({
			sessionId: SID,
			source: {
				endpoints: client,
				baseUrl: null,
				fromOrigin: false,
				reason: "ok",
			},
			streaming: false,
			ended: false,
			capabilities: VOICE,
			commands: [
				{
					name: "compact",
					aliases: [],
					description: "Compact",
					arguments: "optional",
				},
			],
			expandSkills: true,
			editor: stored ? undefined : { draft, images, setDraft, setImages },
			reply: replies.editor,
			restoreReply: replies.restore,
		});
		return null;
	}
	const draw = (
		client: RelayEndpoints,
		blocked = false,
		owner = SID,
		entries = cards,
	) =>
		act(async () =>
			root?.render(
				createElement(ReplyHost, { client, blocked, owner, entries }),
			),
		);
	const stage = (key = [...replies.cards.keys()][0] as string) =>
		act(async () =>
			replies.open({
				kind: "prompt",
				key,
				index: 0,
				prompt,
			}),
		);

	it("parks text and photo, keeps edits across close, sends literal text only on Send", async () => {
		const { client, commands } = fakeClient();
		await draw(client);
		await stage();
		expect(c().draft).toBe(prompt);
		expect(c().images).toEqual([]);
		await act(async () => c().setDraft(`${prompt} please`));
		await act(async () => replies.open());
		expect(c().draft).toBe("Book 2 tickets");
		expect(c().images).toEqual([photo]);
		await stage();
		expect(c().draft).toBe(`${prompt} please`);
		expect(commands).toEqual([]);
		await act(async () => {
			c().send();
			c().send();
		});
		await settle();
		expect(commands).toHaveLength(1);
		expect(commands[0]).toMatchObject({
			op: "prompt",
			text: `${prompt} please`,
		});
		expect(commands[0]).not.toHaveProperty("images");
		expect(commands[0]).not.toHaveProperty("expand_skills");
		expect(replies.count).toBe(1);
		expect(c().draft).toBe("Book 2 tickets");
		expect(c().images).toEqual([photo]);
	});

	it.each(["refuse", "discard", "relaunch", "ack"])(
		"keeps a dropped reply literal through background %s and put-back",
		async (outcome) => {
			const { client, commands } = fakeClient((attempt) => {
				if (attempt === 1)
					throw new RelayError("transport", "response dropped");
				if (attempt === 2 && (outcome === "refuse" || outcome === "relaunch"))
					throw new RelayError("rejected", "not admitted", {
						status: 422,
						envelope: "clear",
					});
			});
			await draw(client);
			// With an empty ordinary editor the unsafe fallback executes /compact;
			// with a photo it silently prepends to a different message instead.
			const empty = outcome === "refuse";
			if (empty) await act(async () => c().clearUnsentDraft());
			await stage();
			await act(async () => c().send());
			const id = String(commands[0]?.command_id);
			expect(outbox.entryFor(SID)).toMatchObject({
				phase: "waiting",
				commandId: id,
			});
			expect(replies.count).toBe(2);
			expect(c().draft).toBe(prompt);
			if (outcome === "discard") {
				await act(async () => outbox.discard(SID));
			} else if (outcome === "relaunch") {
				await act(async () => {
					outbox.abandonAll();
					clearPendingEchoes();
					outbox.setClient(client);
					await outbox.resume([
						{ sessionId: SID, envelopes: envelopeStoreFor(SID) },
					]);
				});
			} else await act(async () => outbox.retryNow(SID));
			expect(outbox.owns(SID)).toBe(false);
			if (outcome !== "discard") expect(commands[1]).toEqual(commands[0]);
			if (outcome === "ack") {
				expect(replies.count).toBe(1);
				expect(c().draft).toBe("Book 2 tickets");
				expect(c().images).toEqual([photo]);
				return;
			}
			expect(replies.count).toBe(2);
			await draw(client, true);
			await act(async () => c().putBack(id));
			expect(pendingEchoFor(SID, id)?.literalReply).toBeDefined();
			expect(c().draft).toBe(empty ? "" : "Book 2 tickets");
			expect(c().images).toEqual(empty ? [] : [photo]);
			await draw(client);
			const attempts = commands.length;
			await act(async () => c().putBack(id));
			expect(pendingEchoFor(SID, id)).toBeUndefined();
			expect(replies.count).toBe(2);
			expect(c().draft).toBe(prompt);
			await act(async () => replies.open());
			await act(async () => replies.step(-1));
			expect(c().draft).toBe(prompt);
			expect(c().images).toEqual([]);
			expect(commands).toHaveLength(attempts);
			await act(async () => c().send());
			expect(commands).toHaveLength(attempts + 1);
			expect(replies.count).toBe(1);
			expect(
				replies.progress([...replies.cards.keys()][0] as string).answered,
			).toBe(true);
			for (const body of commands) {
				expect(body).toMatchObject({ op: "prompt", text: prompt });
				expect(body).not.toHaveProperty("literalReply");
				expect(body).not.toHaveProperty("expand_skills");
				expect(body).not.toHaveProperty("images");
			}
			expect(c().draft).toBe(empty ? "" : "Book 2 tickets");
			expect(c().images).toEqual(empty ? [] : [photo]);
		},
	);

	const refusal = () =>
		new RelayError("rejected", "not admitted", {
			status: 422,
			envelope: "clear",
		});

	it("reopens the exact twin after foreground refusal, even if the literal fails again", async () => {
		const pending = Promise.withResolvers<void>();
		const { client, commands } = fakeClient(async (attempt) => {
			if (attempt === 1) await pending.promise;
			if (attempt === 2) throw new RelayError("transport", "response dropped");
			if (attempt === 1 || attempt === 3) throw refusal();
		});
		await draw(client, false, SID, twins);
		const [peer, origin] = replies.cards.keys();
		if (!peer || !origin) throw new Error("Missing identical actions");
		await stage(origin);
		await act(async () => c().send());
		await draw(client, true, SID, twins);
		await act(async () => pending.resolve());
		await draw(client, false, SID, twins);
		await act(async () => c().putBack(String(commands[0]?.command_id)));
		expect(replies.count).toBe(2);
		await act(async () => c().setDraft(`${prompt} please`));
		await act(async () => replies.open());
		await act(async () => replies.step(-1));
		expect(c().draft).toBe(`${prompt} please`);
		await act(async () => c().send());
		await act(async () => outbox.retryNow(SID));
		expect(commands[2]).toEqual(commands[1]);
		await act(async () => c().putBack(String(commands[1]?.command_id)));
		expect(replies.count).toBe(2);
		expect(c().draft).toBe(`${prompt} please`);
		await act(async () => c().send());
		expect(commands).toHaveLength(4);
		expect(commands[3]).toMatchObject({
			op: "prompt",
			text: `${prompt} please`,
		});
		expect(replies.count).toBe(1);
		expect(replies.progress(origin).answered).toBe(true);
		expect(replies.progress(peer).answered).toBeFalsy();
		expect(c().draft).toBe("Book 2 tickets");
		expect(c().images).toEqual([photo]);
	});

	it.each([
		"retyped",
		"later edit",
		"replacement",
		"owner",
		"remount",
		"another command",
	])(
		"keeps a separate literal when the origin is no longer current: %s",
		async (event) => {
			const { client, commands } = fakeClient((attempt) => {
				if (attempt === 1)
					throw new RelayError("transport", "response dropped");
				if (attempt === 2 || (event === "another command" && attempt === 3))
					throw refusal();
			});
			await draw(client, false, SID, twins);
			const origin = [...replies.cards.keys()][1] as string;
			await stage(origin);
			await act(async () => c().send());
			await act(async () => outbox.retryNow(SID));
			if (event === "retyped") {
				await act(async () => c().setDraft("different"));
				await act(async () => c().setDraft(prompt));
			} else if (event === "another command") {
				// The last live attempt belongs to the identical peer, not this echo.
				await stage();
				await act(async () => c().send());
				expect(commands[2]?.command_id).not.toBe(commands[0]?.command_id);
			} else if (event === "replacement") await draw(client);
			else if (event === "owner" || event === "remount") {
				if (event === "owner") await draw(client, false, "other", twins);
				else await act(async () => root?.render(null));
				await draw(client, false, SID, twins);
			}
			await act(async () => c().putBack(String(commands[0]?.command_id)));
			if (event === "later edit") {
				expect(replies.count).toBe(2);
				await stage(origin);
				await act(async () => c().setDraft("newer answer"));
			}
			expect(replies.count).toBe(3);
			await act(async () => replies.open());
			await act(async () => replies.step(-1));
			expect(c().draft).toBe(prompt);
			await act(async () => c().send());
			expect(commands).toHaveLength(event === "another command" ? 4 : 3);
			expect(replies.count).toBe(2);
			expect(replies.progress(origin).answered).toBeFalsy();
			expect(c().draft).toBe("Book 2 tickets");
			expect(c().images).toEqual([photo]);
			if (event === "later edit") {
				await stage(origin);
				expect(c().draft).toBe("newer answer");
			}
		},
	);

	it("a retained Retry acknowledges the original id without touching the parked draft", async () => {
		const { client, commands } = fakeClient((attempt) => {
			if (attempt === 1) throw malformedFrameError("command ack", null, 200);
		});
		await draw(client);
		await stage();
		await act(async () => c().send());
		expect(replies.count).toBe(2);
		expect(c().retained?.literalReply).toBe(true);
		await act(async () => c().retry());
		expect(commands).toHaveLength(2);
		expect(commands[1]).toEqual(commands[0]);
		expect(replies.count).toBe(1);
		expect(c().draft).toBe("Book 2 tickets");
		expect(c().images).toEqual([photo]);
	});

	it.each([false, true])(
		"preserves a matching stored draft on remounted reply Retry (new photo: %s)",
		async (attach) => {
			const { client, commands } = fakeClient((attempt) => {
				if (attempt === 1) throw malformedFrameError("command ack", null, 200);
			});
			vi.spyOn(authorization, "getStartupAuthorization").mockReturnValue({
				scope: "synthetic",
				revision: 1,
			});
			vi.spyOn(storage, "readDraft").mockResolvedValue(prompt);
			const write = vi
				.spyOn(storage, "writeDraft")
				.mockResolvedValue(undefined);
			await draw(client);
			await stage();
			await act(async () => c().send());
			expect(c().retained?.literalReply).toBe(true);
			await act(async () => root?.render(null));
			await act(async () =>
				root?.render(
					createElement(ReplyHost, {
						client,
						owner: SID,
						blocked: false,
						stored: true,
					}),
				),
			);
			expect(c().draft).toBe(prompt);
			if (attach) await act(async () => c().addImage(photo));
			await act(async () => c().retry());
			expect(commands).toHaveLength(2);
			expect(commands[1]).toEqual(commands[0]);
			expect(c().retained).toBeNull();
			expect(c().draft).toBe(prompt);
			expect(c().images).toEqual(attach ? [photo] : []);
			expect(write).not.toHaveBeenCalled();
		},
	);

	const recordReply = () => {
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///synthetic/reply.m4a",
				name: "reply.m4a",
				mimeType: "audio/mp4",
				durationMs: 1200,
			}),
			cancel: async () => undefined,
			level: () => null,
		});
	};

	it("an earlier ack leaves the newer take recording and the transcript in its editor", async () => {
		const pending = Promise.withResolvers<void>();
		const { client, commands, transcribe } = fakeClient(() => pending.promise);
		transcribe.body = JSON.stringify({
			text: "tomorrow",
			path: "synthetic-stt",
		});
		recordReply();
		await draw(client);
		await stage();
		await act(async () => c().send());
		expect(commands).toHaveLength(1);
		await act(async () => c().voice.press());
		expect(c().voice.phase).toBe("recording");
		await act(async () => pending.resolve());
		expect(c().voice.phase).toBe("recording");
		expect(replies.count).toBe(2);
		await act(async () => c().voice.press());
		await settle();
		expect(c().draft).toBe(`${prompt} tomorrow`);
		await act(async () => c().voice.press());
		await draw(client, true);
		expect(c().voice.phase).toBe("idle");
		expect(c().draft).toBe("Book 2 tickets");
		expect(commands).toHaveLength(1);
	});

	it("rejects captured Send after same-stage edits, during a take, and after completion", async () => {
		const { client, commands } = fakeClient();
		recordReply();
		await draw(client);
		await stage();
		const old = c().send;
		await act(async () => {
			c().setDraft("revised");
			old();
		});
		await act(async () => old());
		const edited = c().send;
		await act(async () => {
			c().voice.press();
			edited();
		});
		await act(async () => edited());
		expect(c().voice.phase).toBe("recording");
		expect(commands).toEqual([]);
		await act(async () => c().voice.cancel());
		const submit = c().send;
		await act(async () => {
			submit();
			submit();
		});
		await act(async () => submit());
		expect(commands).toHaveLength(1);
		expect(commands[0]).toMatchObject({ op: "prompt", text: "revised" });
	});

	it("does not withdraw same-ID reconciliation after a reply has already dispatched", async () => {
		const pending = Promise.withResolvers<void>();
		const { client, commands } = fakeClient(async (attempt) => {
			if (attempt !== 1) return;
			await pending.promise;
			throw new RelayError("rejected", "already streaming", {
				status: 422,
				serverError: "already streaming",
			});
		});
		await draw(client);
		await stage();
		await act(async () => c().send());
		expect(commands).toHaveLength(1);
		await draw(client, true);
		await act(async () => pending.resolve());
		expect(commands[1]).toEqual({ ...commands[0], op: "steer" });
		expect(c().draft).toBe("Book 2 tickets");
		expect(c().images).toEqual([photo]);
	});

	it.each(["Ask", "correction", "owner", "edit", "unmount"])(
		"withdraws on %s during envelope hold without POST or durable replay",
		async (event) => {
			const { client, commands } = fakeClient();
			const store = envelopeStoreFor(SID);
			const written = Promise.withResolvers<void>();
			const hold = store.hold.bind(store);
			vi.spyOn(store, "hold").mockImplementationOnce(async (...args) => {
				await hold(...args);
				await written.promise;
			});
			await draw(client);
			await stage();
			await act(async () => c().send());
			const held = await store.peek(SID);
			expect(held?.literalReply).toBe(true);
			if (event === "correction") await draw(client, false, SID, []);
			else if (event === "unmount") await act(async () => root?.render(null));
			else if (event === "edit") await act(async () => c().setDraft("newer"));
			else
				await draw(client, event === "Ask", event === "owner" ? "other" : SID);
			await act(async () => written.resolve());
			expect(commands).toEqual([]);
			expect(outbox.owns(SID)).toBe(false);
			expect(await store.peek(SID)).toBeNull();
			expect(pendingEchoFor(SID, String(held?.command_id))).toBeUndefined();
			if (event !== "unmount")
				expect(c().draft).toBe(event === "edit" ? "newer" : "Book 2 tickets");
		},
	);

	it("dictates into one optional answer; review does not submit; Ask and owner changes revoke prior sends", async () => {
		const { client, commands, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({
			text: "Include cafés",
			path: "synthetic-stt",
		});
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///synthetic/card.m4a",
				name: "card.m4a",
				mimeType: "audio/mp4",
				durationMs: 1200,
			}),
			cancel: async () => undefined,
			level: () => null,
		});
		await draw(client);
		const key = [...replies.cards.keys()][1] as string;
		await act(async () =>
			replies.open({
				kind: "field",
				key,
				field: { kind: "text", label: "Notes", id: "notes" },
			}),
		);
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("recording");
		await act(async () => c().voice.press());
		await settle();
		expect(c().draft).toBe("Include cafés");
		await act(async () => c().send());
		const full = "Plan:\n- Pace: Busy\n- Notes: Include cafés";
		expect(c().draft).toBe(full);
		const stale = c().send;
		await draw(client, true);
		await act(async () => stale());
		expect(c().draft).toBe("Book 2 tickets");
		expect(commands).toEqual([]);
		await draw(client);
		await act(async () => replies.open({ kind: "review", key }));
		expect(c().draft).toBe(full);
		await draw(client, false, "different-owner");
		expect(replies.editor).toBeNull();
		await act(async () => replies.open({ kind: "review", key }));
		expect(c().draft).toBe("Plan:\n- Pace: Busy");
	});
});

describe("Voice Lock dictation outcomes in composer and hook (RFC §10.1)", () => {
	const stubRecorder = () => {
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///synthetic/voice-lock.m4a",
				name: "voice-lock.m4a",
				mimeType: "audio/mp4",
				durationMs: 2400,
			}),
			cancel: async () => undefined,
			level: () => null,
		});
	};

	const recordAndStop = async () => {
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("recording");
		await act(async () => c().voice.press());
		await settle();
	};

	it("handles no_target_speech as a clean resting status, never an error", async () => {
		const { client, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({
			text: "",
			path: "provider_stt_radient",
			speaker_isolation: {
				applied: true,
				mode: "voiceprint",
				outcome: "no_target_speech",
				degraded: false,
				background_words_filtered: 12,
			},
		});
		stubRecorder();
		await mount(client, "existing");
		await recordAndStop();
		expect(c().draft).toBe("existing");
		expect(c().error).toBeNull();
		expect(c().voice.warning).toBeNull();
		expect(c().voice.status).toBe("Only background speech detected");
	});

	it("handles insufficient_audio as a clean resting status, never an error", async () => {
		const { client, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({
			text: "",
			path: "provider_stt_radient",
			speaker_isolation: {
				applied: true,
				mode: "voiceprint",
				outcome: "insufficient_audio",
				degraded: false,
				background_words_filtered: 0,
			},
		});
		stubRecorder();
		await mount(client);
		await recordAndStop();
		expect(c().draft).toBe("");
		expect(c().error).toBeNull();
		expect(c().voice.warning).toBeNull();
		expect(c().voice.status).toBe("Speech too short to verify voice");
	});

	it("notes background_words_filtered on a matched transcript", async () => {
		const { client, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({
			text: "check the build",
			path: "provider_stt_radient",
			speaker_isolation: {
				applied: true,
				mode: "voiceprint",
				outcome: "matched",
				degraded: false,
				background_words_filtered: 8,
			},
		});
		stubRecorder();
		await mount(client);
		await recordAndStop();
		expect(c().draft).toBe("check the build");
		expect(c().error).toBeNull();
		expect(c().voice.warning).toBeNull();
		expect(c().voice.status).toBe(
			"Transcript added · Ignored background speech",
		);
	});

	it("surfaces the degraded_passthrough warning strictly BEFORE text insertion and clears it on edit", async () => {
		const { client, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({
			text: "unfiltered note",
			path: "provider_stt_radient",
			speaker_isolation: {
				applied: false,
				mode: "voiceprint",
				outcome: "degraded_passthrough",
				degraded: true,
				background_words_filtered: 0,
			},
		});
		stubRecorder();
		const events: string[] = [];
		let voice!: DictationState;
		let draftText = "";
		function DirectHookHost() {
			voice = useDictation({
				endpoints: client,
				capabilities: VOICE,
				sending: false,
				onDegradedWarning: (warning) => {
					events.push(`warning:${warning}`);
				},
				onTranscript: (text) => {
					events.push(`transcript:${text}`);
					draftText = text;
				},
				onError: (sentence) => {
					events.push(`error:${sentence}`);
				},
			});
			return null;
		}
		await act(async () => root?.render(createElement(DirectHookHost)));
		await act(async () => voice.press());
		await settle();
		await act(async () => voice.press());
		await settle();
		expect(events).toEqual([
			`warning:${STT_COPY.degradedWarning}`,
			"transcript:unfiltered note",
		]);
		expect(draftText).toBe("unfiltered note");
		expect(voice.warning).toBe(STT_COPY.degradedWarning);
		await act(async () => voice.clearOutcome());
		expect(voice.warning).toBeNull();
	});

	it("fails closed on 503 isolation_unavailable and 403 personal_auth_required without inserting text", async () => {
		for (const [status, code, expected] of [
			[503, "isolation_unavailable", STT_COPY.isolationUnavailable],
			[403, "personal_auth_required", STT_COPY.personalAuthRequired],
		] as const) {
			const { client, transcribe } = fakeClient();
			transcribe.status = status;
			transcribe.body = JSON.stringify({ code, error: "raw upstream" });
			stubRecorder();
			await mount(client, "keep me");
			await recordAndStop();
			expect(c().draft).toBe("keep me");
			expect(c().error).toBe(expected);
			expect(c().voice.warning).toBeNull();
			expect(c().voice.status).toBe("");
		}
	});
});

/* ---- Retry a failed transcription from the held take ---------------------------
 *
 * RFC `docs/design/mobile-stt.md` §1 says no audio is kept after the request. A
 * failed take a re-send can fix is the one exception, and it is kept in MEMORY
 * only: the file is deleted as soon as it is read, before the upload. These tests
 * drive the real composer hook and the real dictation hook; only the platform
 * edge (file read/delete, recorder) and the relay are fakes.
 */
describe("Retry a failed transcription from the held take", () => {
	const TAKE_ONE = new Uint8Array([1, 1, 1]);
	const TAKE_TWO = new Uint8Array([2, 2, 2]);
	const stubTakes = () => {
		let n = 0;
		mic.start = () => {
			n += 1;
			return {
				stop: async () => ({
					uri: `file:///synthetic/take-${n}.m4a`,
					name: `take-${n}.m4a`,
					mimeType: "audio/mp4",
					durationMs: 1000,
				}),
				cancel: async () => undefined,
				level: () => null,
			};
		};
	};
	const record = async () => {
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("recording");
	};
	const stopTake = async () => {
		await act(async () => c().voice.press());
		await settle();
	};
	/** A take that fails with a retryable 502. */
	const failOnce = async (transcribe: { status: number; body: string }) => {
		transcribe.status = 502;
		transcribe.body = "bad gateway";
		files.bytes = TAKE_ONE;
		await record();
		await stopTake();
	};
	const OK = JSON.stringify({ text: "second try", path: "synthetic" });

	describe("which failures hold the take", () => {
		it("holds after a retryable failure, and its line stays past the 8 s clearing time", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				const { client, transcribe } = fakeClient();
				stubTakes();
				await mount(client);
				await failOnce(transcribe);
				expect(c().voice.retryAvailable).toBe(true);
				expect(c().voice.retrySentence).toBe(STT_COPY.retry);
				expect(c().error).toBe(STT_COPY.retry);
				await act(async () => {
					await vi.advanceTimersByTimeAsync(60_000);
				});
				expect(c().error).toBe(STT_COPY.retry);
				expect(c().voice.retryAvailable).toBe(true);
			} finally {
				vi.useRealTimers();
			}
		});

		it("holds after a transport failure and after 500, 503 isolation_unavailable and a malformed 200", async () => {
			const cases: [number, string, unknown][] = [
				[200, "{}", null],
				[500, "", null],
				[503, JSON.stringify({ code: "isolation_unavailable" }), null],
				[200, "", new Error("network down")],
			];
			for (const [status, body, throws] of cases) {
				const { client, transcribe } = fakeClient();
				transcribe.status = status;
				transcribe.body = body;
				transcribe.throws = throws;
				stubTakes();
				await mount(client);
				await record();
				await stopTake();
				expect(c().voice.retryAvailable, `${status} ${body}`).toBe(true);
				await act(async () => c().voice.cancel());
			}
		});

		it("holds nothing after a refusal a re-send would repeat, and a failed read", async () => {
			const refusals: [number, string][] = [
				[413, ""],
				[422, ""],
				[402, ""],
				[403, ""],
				[403, JSON.stringify({ code: "personal_auth_required" })],
				[503, "{}"],
				[400, JSON.stringify({ code: "isolation_unacknowledged" })],
			];
			for (const [status, body] of refusals) {
				const { client, transcribe, calls } = fakeClient();
				transcribe.status = status;
				transcribe.body = body;
				stubTakes();
				await mount(client);
				await record();
				await stopTake();
				expect(c().error, `${status} ${body}`).not.toBeNull();
				expect(c().voice.retryAvailable, `${status} ${body}`).toBe(false);
				expect(c().voice.retrySentence).toBeNull();
				expect(calls).toHaveLength(1);
			}
			const { client, calls } = fakeClient();
			files.readFails = true;
			stubTakes();
			await mount(client);
			await record();
			await stopTake();
			expect(c().error).toBe(STT_COPY.retry);
			expect(c().voice.retryAvailable).toBe(false);
			expect(calls).toHaveLength(0);
		});
	});

	describe("the file is gone as soon as it is read", () => {
		it("deletes the file after the read and BEFORE the upload", async () => {
			const { client, transcribe } = fakeClient();
			transcribe.body = OK;
			stubTakes();
			await mount(client);
			await record();
			await stopTake();
			expect(files.order).toEqual(["read", "discard", "transcribe"]);
		});

		it("deletes the file when the read fails, and uploads nothing", async () => {
			const { client } = fakeClient();
			files.readFails = true;
			stubTakes();
			await mount(client);
			await record();
			await stopTake();
			expect(files.order).toEqual(["read", "discard"]);
		});

		it("on a retryable failure the file is already gone, and a retry never touches one", async () => {
			const { client, transcribe, calls } = fakeClient();
			stubTakes();
			await mount(client);
			await failOnce(transcribe);
			expect(files.order).toEqual(["read", "discard", "transcribe"]);
			transcribe.status = 200;
			transcribe.body = OK;
			await act(async () => c().voice.retry());
			await settle();
			expect(calls).toHaveLength(2);
			expect(files.reads).toBe(1);
			expect(files.order).toEqual([
				"read",
				"discard",
				"transcribe",
				"transcribe",
			]);
		});
	});

	describe("Retry", () => {
		it("re-sends the SAME bytes, shows Transcribing, lands the words as an edit", async () => {
			const { client, transcribe, calls } = fakeClient();
			stubTakes();
			await mount(client, "note: ");
			await failOnce(transcribe);
			const gate = Promise.withResolvers<void>();
			transcribe.status = 200;
			transcribe.body = OK;
			transcribe.wait = gate.promise;
			await act(async () => c().voice.retry());
			expect(c().voice.phase).toBe("transcribing");
			expect(c().voice.status).toBe("Transcribing");
			expect(c().voice.retryAvailable).toBe(false);
			// The failure line gives way to the transcribing state.
			expect(c().error).toBeNull();
			await act(async () => gate.resolve());
			await settle();
			expect(calls).toHaveLength(2);
			const [first, second] = await Promise.all(
				calls.map((x) => x.audio.bytes()),
			);
			expect(first).toBe(TAKE_ONE);
			expect(second).toBe(first);
			expect(c().draft).toBe("note: second try");
			expect(c().voice.phase).toBe("idle");
			expect(c().voice.retryAvailable).toBe(false);
			expect(files.reads).toBe(1);
		});

		it("retries as an edit even when the failed take was ↑ send-now: nothing is sent unseen", async () => {
			const { client, commands, transcribe } = fakeClient();
			stubTakes();
			await mount(client, "keep me");
			transcribe.status = 502;
			transcribe.body = "bad gateway";
			await record();
			await act(async () => c().voice.finishAndSend());
			await settle();
			expect(c().voice.retryAvailable).toBe(true);
			transcribe.status = 200;
			transcribe.body = OK;
			await act(async () => c().voice.retry());
			await settle();
			expect(commands).toHaveLength(0);
			expect(c().draft).toBe("keep me second try");
		});

		it("a retry that fails again keeps holding the same take; a refusal on it releases", async () => {
			const { client, transcribe, calls } = fakeClient();
			stubTakes();
			await mount(client);
			await failOnce(transcribe);
			await act(async () => c().voice.retry());
			await settle();
			expect(c().voice.retryAvailable).toBe(true);
			expect(c().error).toBe(STT_COPY.retry);
			transcribe.status = 413;
			transcribe.body = "";
			await act(async () => c().voice.retry());
			await settle();
			expect(c().voice.retryAvailable).toBe(false);
			expect(c().error).toBe(STT_COPY.tooLarge);
			expect(calls).toHaveLength(3);
			const sent = await Promise.all(calls.map((x) => x.audio.bytes()));
			expect(new Set(sent).size).toBe(1);
		});

		it("does nothing with no held take", async () => {
			const { client, calls } = fakeClient();
			await mount(client);
			await act(async () => c().voice.retry());
			expect(calls).toHaveLength(0);
			expect(c().voice.phase).toBe("idle");
		});
	});

	describe("401 clears the hold and is never retried", () => {
		const unauthorized = () =>
			new RelayError("relay-unauthorized", "auth required", { status: 401 });

		it("on the first send", async () => {
			const { client, transcribe, calls } = fakeClient();
			transcribe.throws = unauthorized();
			stubTakes();
			await mount(client);
			await record();
			await stopTake();
			expect(c().voice.retryAvailable).toBe(false);
			expect(c().voice.retrySentence).toBeNull();
			await act(async () => c().voice.retry());
			expect(calls).toHaveLength(1);
		});

		it("on a retry", async () => {
			const { client, transcribe, calls } = fakeClient();
			stubTakes();
			await mount(client);
			await failOnce(transcribe);
			expect(c().voice.retryAvailable).toBe(true);
			transcribe.throws = unauthorized();
			await act(async () => c().voice.retry());
			await settle();
			expect(c().voice.retryAvailable).toBe(false);
			expect(c().voice.phase).toBe("idle");
			expect(calls).toHaveLength(2);
			await act(async () => c().voice.retry());
			expect(calls).toHaveLength(2);
		});
	});

	describe("the hold is released", () => {
		const held = async () => {
			const fake = fakeClient();
			stubTakes();
			await mount(fake.client);
			await failOnce(fake.transcribe);
			expect(c().voice.retryAvailable).toBe(true);
			return fake;
		};
		const gone = async (calls: unknown[]) => {
			expect(c().voice.retryAvailable).toBe(false);
			expect(c().error).toBeNull();
			const before = calls.length;
			await act(async () => c().voice.retry());
			expect(calls).toHaveLength(before);
		};

		it("when the reader dismisses the error line", async () => {
			const { calls } = await held();
			await act(async () => c().dismissError());
			await gone(calls);
		});

		it("when the reader clears the draft with ×, which also clears the line", async () => {
			await held();
			await act(async () => c().clearUnsentDraft());
			expect(c().error).toBeNull();
			expect(c().voice.retryAvailable).toBe(false);
		});

		it("when a paste hides the line: no invisible hold waits out the clock", async () => {
			const { calls } = await held();
			await act(async () => c().pasteImages([]));
			await gone(calls);
		});

		it("on an explicit cancel", async () => {
			const { calls } = await held();
			await act(async () => c().voice.cancel());
			await gone(calls);
		});

		it("on a send, which also takes the line away", async () => {
			const { calls, commands } = await held();
			await act(async () => c().setDraft("typed"));
			// Typing is not dismissing: the hold survives it.
			expect(c().voice.retryAvailable).toBe(true);
			await act(async () => c().send());
			await settle();
			expect(commands).toHaveLength(1);
			await gone(calls);
		});

		it("after the longest take the app can record", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				const { client, transcribe, calls } = fakeClient();
				stubTakes();
				await mount(client);
				await failOnce(transcribe);
				await act(async () => {
					await vi.advanceTimersByTimeAsync(HELD_TAKE_TTL_MS - 1000);
				});
				expect(c().voice.retryAvailable).toBe(true);
				await act(async () => {
					await vi.advanceTimersByTimeAsync(1500);
				});
				await gone(calls);
				expect(HELD_TAKE_TTL_MS).toBe(MAX_RECORDING_MS);
			} finally {
				vi.useRealTimers();
			}
		});

		it("on success of the retry", async () => {
			const { transcribe, calls } = await held();
			transcribe.status = 200;
			transcribe.body = OK;
			await act(async () => c().voice.retry());
			await settle();
			await gone(calls);
		});

		it("on a new take, which replaces it: only ONE take is ever held", async () => {
			const { client, transcribe, calls } = fakeClient();
			stubTakes();
			await mount(client);
			await failOnce(transcribe);
			// A new press releases the first take and its line at once.
			await act(async () => c().voice.press());
			await settle();
			expect(c().voice.retryAvailable).toBe(false);
			expect(c().error).toBeNull();
			files.bytes = TAKE_TWO;
			await stopTake();
			expect(c().voice.retryAvailable).toBe(true);
			transcribe.status = 200;
			transcribe.body = OK;
			await act(async () => c().voice.retry());
			await settle();
			const sent = await Promise.all(calls.map((x) => x.audio.bytes()));
			expect(sent).toHaveLength(3);
			expect(sent[0]).toBe(TAKE_ONE);
			expect(sent[1]).toBe(TAKE_TWO);
			// The retry sent the SECOND take; the first is not reachable any more.
			expect(sent[2]).toBe(TAKE_TWO);
			expect(files.reads).toBe(2);
		});

		it("on unmount: the hold's clock does not outlive the hook", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			try {
				const { client, transcribe } = fakeClient();
				stubTakes();
				await mount(client);
				await failOnce(transcribe);
				expect(vi.getTimerCount()).toBeGreaterThan(0);
				await act(async () => root?.render(null));
				expect(vi.getTimerCount()).toBe(0);
			} finally {
				vi.useRealTimers();
			}
		});
	});
});

describe("Retry on the home composer", () => {
	it("holds, offers Retry, re-sends the same bytes into the draft and ends its line", async () => {
		const { client, transcribe, calls } = fakeClient();
		const lines: (string | null)[] = [];
		let ended: string[] = [];
		let drafted = "";
		let voice: DictationState | null = null;
		function Home() {
			voice = useHomeDictation({
				endpoints: client,
				capabilities: VOICE,
				draft: drafted,
				setDraft: (text) => {
					drafted = text;
				},
				onError: (sentence, options) => {
					lines.push(`${sentence}|${options?.retryable}`);
				},
				onRetryEnded: (sentence) => {
					ended = [...ended, sentence];
				},
			});
			return null;
		}
		const home = () => voice as unknown as DictationState;
		let n = 0;
		mic.start = () => {
			n += 1;
			return {
				stop: async () => ({
					uri: `file:///synthetic/home-${n}.m4a`,
					name: `home-${n}.m4a`,
					mimeType: "audio/mp4",
					durationMs: 1000,
				}),
				cancel: async () => undefined,
				level: () => null,
			};
		};
		await act(async () => root?.render(createElement(Home)));
		transcribe.status = 502;
		transcribe.body = "bad gateway";
		files.bytes = new Uint8Array([5, 5]);
		await act(async () => home().press());
		await settle();
		await act(async () => home().press());
		await settle();
		expect(lines).toEqual([`${STT_COPY.retry}|true`]);
		expect(home().retryAvailable).toBe(true);
		expect(home().retrySentence).toBe(STT_COPY.retry);

		transcribe.status = 200;
		transcribe.body = JSON.stringify({ text: "from home", path: "p" });
		await act(async () => home().retry());
		await settle();
		// The line was told to go the moment Retry was pressed.
		expect(ended).toContain(STT_COPY.retry);
		expect(drafted).toBe("from home");
		expect(home().retryAvailable).toBe(false);
		expect(files.reads).toBe(1);
		const sent = await Promise.all(calls.map((x) => x.audio.bytes()));
		expect(sent[1]).toBe(sent[0]);
	});

	it("releases on dismissal", async () => {
		const { client, transcribe } = fakeClient();
		let voice: DictationState | null = null;
		function Home() {
			voice = useHomeDictation({
				endpoints: client,
				capabilities: VOICE,
				draft: "",
				setDraft: () => undefined,
				onError: () => undefined,
			});
			return null;
		}
		const home = () => voice as unknown as DictationState;
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///synthetic/home.m4a",
				name: "home.m4a",
				mimeType: "audio/mp4",
				durationMs: 1000,
			}),
			cancel: async () => undefined,
			level: () => null,
		});
		await act(async () => root?.render(createElement(Home)));
		transcribe.status = 500;
		await act(async () => home().press());
		await settle();
		await act(async () => home().press());
		await settle();
		expect(home().retryAvailable).toBe(true);
		await act(async () => home().releaseTake());
		expect(home().retryAvailable).toBe(false);
	});

	it("releases when the host hides the line (attach, paste, a send), and keeps it while it shows", async () => {
		const { client, transcribe } = fakeClient();
		let voice: DictationState | null = null;
		let hide: () => void = () => undefined;
		function Home() {
			const [composerError, setComposerError] = useState<string | null>(null);
			hide = () => setComposerError(null);
			voice = useHomeDictation({
				endpoints: client,
				capabilities: VOICE,
				draft: "",
				setDraft: () => undefined,
				onError: setComposerError,
			});
			useReleaseOrphanedTake(voice, composerError);
			return null;
		}
		const home = () => voice as unknown as DictationState;
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///synthetic/home.m4a",
				name: "home.m4a",
				mimeType: "audio/mp4",
				durationMs: 1000,
			}),
			cancel: async () => undefined,
			level: () => null,
		});
		await act(async () => root?.render(createElement(Home)));
		transcribe.status = 500;
		await act(async () => home().press());
		await settle();
		await act(async () => home().press());
		await settle();
		// The failure line is on screen: its take is held.
		expect(home().retryAvailable).toBe(true);
		await act(async () => hide());
		expect(home().retryAvailable).toBe(false);
	});
});
