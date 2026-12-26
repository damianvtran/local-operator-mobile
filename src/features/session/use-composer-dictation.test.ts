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
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as authorization from "@/connection/startup-authorization";
import type { Capabilities, PromptImage, TranscriptEntry } from "@/contracts";
import {
	noteStartTargetSupport,
	startTargetSupport,
} from "@/features/home/start-targets";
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
	coldComposer,
	useComposerPrewarm,
} from "@/features/session/use-composer-prewarm";
import {
	type DictationState,
	useDictation,
	useHomeDictation,
} from "@/features/session/use-dictation";
import { t } from "@/i18n";
import { malformedFrameError, type RelayEndpoints, RelayError } from "@/relay";
import { DICTATION_OUTCOME_COPY } from "@/stt/dictation-machine";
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
	discarded: [] as string[],
}));

vi.mock("@/stt/recorder", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/stt/recorder")>()),
	canRecord: () => true,
	warmRecorder: () => undefined,
	requestMicPermission: async () => mic.permission,
	startRecording: async () => mic.start(),
	discardRecording: async (rec: MicrophoneRecording) => {
		mic.discarded.push(rec.uri);
	},
	/* The upload reads the file through `expo-file-system` (#337), which has no
	 * Node host; the stand-in keeps the real part's shape. */
	recordingUploadPart: async (rec: MicrophoneRecording) => ({
		name: rec.name,
		type: rec.mimeType,
		bytes: async () => new Uint8Array([1]),
	}),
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
	};
	const client = {
		async command(_sessionId: string, body: Record<string, unknown>) {
			commands.push(body);
			await beforeAck?.(commands.length);
			return { ok: true, detail: "queued" };
		},
		transcribe: async () => {
			await transcribe.wait;
			return { status: transcribe.status, text: transcribe.body };
		},
	} as unknown as RelayEndpoints;
	return { client, commands, transcribe };
}

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let composer: ComposerState | null = null;

function Host({
	client,
	initial,
	streaming = false,
	ended = false,
	capabilities = VOICE,
}: {
	client: RelayEndpoints;
	initial: string;
	ended?: boolean;
	streaming?: boolean;
	capabilities?: Capabilities;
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
		ended,
		capabilities,
		editor: { draft, images, setDraft, setImages },
	});
	useComposerPrewarm({
		client,
		capabilities,
		eligible:
			coldComposer(ended, { live_state: "" }) &&
			!streaming &&
			!composer.sending,
		editor: client,
		draftEdited: composer.draftReady,
		draft: composer.draft,
		imageCount: composer.images.length,
		voicePhase: composer.voice.phase,
	});
	return null;
}

const c = () => composer as ComposerState;

const mount = async (
	client: RelayEndpoints,
	initial = "",
	streaming = false,
	capabilities: Capabilities = VOICE,
) => {
	await act(async () =>
		root?.render(
			createElement(Host, { client, initial, streaming, capabilities }),
		),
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
	sessions += 1;
	SID = `s-composer-dictation-${sessions}`;
	mic.permission = "granted";
	mic.start = () => null;
	mic.discarded = [];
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

it.each(["Home", "ended", "live"])(
	"%s: only a cold composer warms during recording, before transcription",
	async (surface) => {
		vi.spyOn(authorization, "getStartupAuthorization").mockReturnValue({
			scope: "synthetic",
			revision: 1,
		});
		vi.spyOn(AppState, "addEventListener").mockReturnValue({ remove: vi.fn() });
		const { client, commands } = fakeClient();
		client.warmSession = vi.fn(async () => {});
		noteStartTargetSupport(
			client,
			startTargetSupport({ session_start: { prewarm: true } }),
		);
		const transcribe = vi.spyOn(client, "transcribe");
		mic.start = () => ({
			stop: async () => null,
			cancel: async () => {},
			level: () => null,
		});
		let frame: FrameRequestCallback | undefined;
		vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
			frame = callback;
			return 1;
		});
		vi.stubGlobal("cancelAnimationFrame", vi.fn());
		let voice!: DictationState;
		function Home() {
			const capabilities = { ...VOICE, session_start: { prewarm: true } };
			voice = useHomeDictation({
				endpoints: client,
				capabilities,
				draft: "",
				setDraft: vi.fn(),
				onError: vi.fn(),
			});
			useComposerPrewarm({
				client,
				capabilities,
				eligible: true,
				editor: client,
				draftEdited: false,
				draft: "",
				imageCount: 0,
				voicePhase: voice.phase,
			});
			return null;
		}
		try {
			await act(async () =>
				root?.render(
					surface === "Home"
						? createElement(Home)
						: createElement(Host, {
								client,
								initial: "saved",
								ended: surface === "ended",
								capabilities: { ...VOICE, session_start: { prewarm: true } },
							}),
				),
			);
			const micState = () => (surface === "Home" ? voice : c().voice);
			expect(frame).toBeUndefined();
			await act(async () => micState().press());
			expect(micState().phase).toBe("recording");
			expect(client.warmSession).not.toHaveBeenCalled();
			frame?.(0);
			await settle();
			expect(client.warmSession).toHaveBeenCalledTimes(
				surface === "live" ? 0 : 1,
			);
			expect(transcribe).not.toHaveBeenCalled();
			expect(commands).toEqual([]);
		} finally {
			await act(async () => root?.render(null));
			vi.unstubAllGlobals();
		}
	},
);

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
		transcribe.body = JSON.stringify({
			text: "late words",
			path: "x",
			speaker_isolation: {
				applied: true,
				mode: "voiceprint",
				outcome: "matched",
				degraded: false,
			},
		});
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

	it.each([false, true])(
		"quiet short passthrough stays draft-only (late Send: %s)",
		async (late) => {
			const { client, commands, transcribe } = fakeClient();
			const response = Promise.withResolvers<void>();
			transcribe.wait = response.promise;
			transcribe.body = JSON.stringify({
				text: "unfiltered note",
				path: "x",
				speaker_isolation: {
					applied: false,
					mode: "voiceprint",
					outcome: "degraded_passthrough",
					degraded: true,
					degraded_reason: "low_confidence_short_audio",
					background_words_filtered: 2,
				},
			});
			stub();
			await mount(client);
			await record();
			if (late) {
				await act(async () => c().voice.press());
				expect(c().voice.phase).toBe("transcribing");
			}
			await act(async () => c().voice.finishAndSend());
			expect(c().voice.intent).toBe("send");
			await act(async () => response.resolve());
			await settle();
			expect(commands).toHaveLength(0);
			expect(c().draft).toBe("unfiltered note");
			expect(c().hasDictatedText).toBe(true);
			expect(c().voice.warning).toBeNull();
			expect(c().voice.outcomeVisible).toBe(false);
			expect(c().voice.status).toBe(DICTATION_OUTCOME_COPY.added);
			/* Words did land in the draft (for review), so they flash and tick. */
			expect(c().voice.landedCount).toBe(1);
			expect(haptics.haptic).toHaveBeenCalledExactlyOnceWith("light");
		},
	);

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
			transcribe.status = 503;
			transcribe.body = JSON.stringify({ code: "isolation_unavailable" });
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
			expect(c().error).toBe(STT_COPY.isolationUnavailable);
			await act(async () => {
				await vi.advanceTimersByTimeAsync(7000);
			});
			expect(c().error).toBe(STT_COPY.isolationUnavailable);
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
			transcribe.status = 503;
			transcribe.body = JSON.stringify({ code: "isolation_unavailable" });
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
			expect(c().error).toBe(STT_COPY.isolationUnavailable);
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
		const { client, commands, transcribe } = fakeClient();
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
		await mount(client, "keep me");
		await act(async () => c().voice.press());
		await act(async () => c().voice.finishAndSend());
		await settle();
		expect(commands).toHaveLength(0);
		expect(c().draft).toBe("keep me");
		expect(c().error).toBeNull();
		expect(c().voice.warning).toBeNull();
		expect(c().voice.outcomeVisible).toBe(true);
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
			`warning:${t("mobile.composer_input.voice.degraded_unverified")}`,
			"transcript:unfiltered note",
		]);
		expect(draftText).toBe("unfiltered note");
		expect(voice.warning).toBe(
			t("mobile.composer_input.voice.degraded_unverified"),
		);
		await act(async () => voice.clearOutcome());
		expect(voice.warning).toBeNull();
	});

	it("lands short-clip degraded_passthrough without a warning callback, banner or warning announcement", async () => {
		for (const degradedReason of [
			"insufficient_audio",
			"low_confidence_short_audio",
		] as const) {
			const { client, transcribe } = fakeClient();
			transcribe.body = JSON.stringify({
				text: "yes ship it",
				path: "provider_stt_radient",
				speaker_isolation: {
					applied: false,
					mode: "voiceprint",
					outcome: "degraded_passthrough",
					degraded: true,
					degraded_reason: degradedReason,
					background_words_filtered: 0,
				},
			});
			stubRecorder();
			const events: string[] = [];
			let voice!: DictationState;
			let draftText = "";
			function ShortClipHookHost() {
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
				// Catch a transient banner or resting line, not just the settled render.
				if (voice.warning !== null || voice.outcomeVisible)
					events.push("visible");
				return null;
			}
			await act(async () => root?.render(createElement(ShortClipHookHost)));
			await act(async () => voice.press());
			await settle();
			await act(async () => voice.press());
			await settle();
			expect(events, degradedReason).toEqual(["transcript:yes ship it"]);
			expect(draftText, degradedReason).toBe("yes ship it");
			expect(voice.warning, degradedReason).toBeNull();
			expect(voice.status, degradedReason).toBe(DICTATION_OUTCOME_COPY.added);
			await act(async () => voice.clearOutcome());
			expect(voice.warning, degradedReason).toBeNull();
		}
	});

	it("surfaces the reason-specific not-ready notice in useComposer voice.warning on profile_not_found degraded_passthrough", async () => {
		const { client, transcribe } = fakeClient();
		transcribe.body = JSON.stringify({
			text: "ok",
			path: "provider_stt_radient",
			speaker_isolation: {
				applied: false,
				mode: "voiceprint",
				outcome: "degraded_passthrough",
				degraded: true,
				degraded_reason: "profile_not_found",
				background_words_filtered: 0,
			},
		});
		stubRecorder();
		await mount(client);
		await recordAndStop();
		expect(c().draft).toBe("ok");
		expect(c().error).toBeNull();
		expect(c().voice.warning).toBe(
			t("mobile.composer_input.voice.degraded_not_ready"),
		);
		expect(c().voice.status).toBe(
			t("mobile.composer_input.voice.degraded_not_ready"),
		);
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

describe("session-backed long voice dictation through useComposer + useDictation", () => {
	const LONG_VOICE = {
		stt: { available: true, path: "provider_stt_radient" },
		stt_sessions: {
			available: true,
			max_chunk_bytes: 10_485_760,
			chunk_rotation_s: 30,
		},
	} as unknown as Capabilities;

	const REMOTE_SESSION_ID = "tsess_0192abcd-ef34-5678-90ab-cdef12345678";

	function makeSessionClient() {
		const commands: Record<string, unknown>[] = [];
		const createdBodies: unknown[] = [];
		const chunks: Array<{
			sessionId: string;
			chunkIndex: number;
			idempotencyKey: string;
		}> = [];
		const cancelled: string[] = [];
		let completed = 0;
		let singleShotCalls = 0;

		const config = {
			createStatus: 201,
			createBody: JSON.stringify({
				session_id: REMOTE_SESSION_ID,
				path: "provider_stt_radient",
			}),
			chunkResponses: [] as Array<{ status: number; text: string }>,
			completeBody: JSON.stringify({
				tail_text: "",
				path: "provider_stt_radient",
			}),
			singleShotBody: JSON.stringify({
				text: "fallback transcript",
				path: "provider_stt_radient",
			}),
		};

		const client = {
			async command(_sessionId: string, body: Record<string, unknown>) {
				commands.push(body);
				return { ok: true, detail: "queued" };
			},
			async transcribe() {
				singleShotCalls += 1;
				return { status: 200, text: config.singleShotBody };
			},
			async createTranscriptionSession(body?: unknown) {
				createdBodies.push(body);
				return { status: config.createStatus, text: config.createBody };
			},
			async appendTranscriptionSessionChunk(
				sessionId: string,
				upload: { chunkIndex: number; idempotencyKey: string },
			) {
				chunks.push({
					sessionId,
					chunkIndex: upload.chunkIndex,
					idempotencyKey: upload.idempotencyKey,
				});
				const next = config.chunkResponses.shift();
				return (
					next ?? {
						status: 200,
						text: JSON.stringify({
							text: `chunk ${upload.chunkIndex}`,
							path: "provider_stt_radient",
						}),
					}
				);
			},
			async completeTranscriptionSession() {
				completed += 1;
				return { status: 200, text: config.completeBody };
			},
			async cancelTranscriptionSession(sessionId: string) {
				cancelled.push(sessionId);
				return { status: 200, text: "{}" };
			},
		} as unknown as RelayEndpoints;

		return {
			client,
			commands,
			createdBodies,
			chunks,
			cancelled,
			config,
			get completed() {
				return completed;
			},
			get singleShotCalls() {
				return singleShotCalls;
			},
		};
	}

	it("rotates segments on pause/resume, appends progressively without auto-sending, surfaces silence skipped, and completes cleanly", async () => {
		const h = makeSessionClient();
		h.config.chunkResponses.push(
			{
				status: 200,
				text: JSON.stringify({
					text: "first half of meeting",
					path: "provider_stt_radient",
					silence_skipped_s: 8,
				}),
			},
			{
				status: 200,
				text: JSON.stringify({
					text: "second half of meeting",
					path: "provider_stt_radient",
					silence_skipped_s: 4,
				}),
			},
		);
		h.config.completeBody = JSON.stringify({
			tail_text: "action items.",
			path: "provider_stt_radient",
		});

		let seg = 0;
		mic.start = () => {
			const idx = seg++;
			return {
				stop: async () => ({
					uri: `file:///cache/seg-${idx}.m4a`,
					mimeType: "audio/mp4",
					name: `seg-${idx}.m4a`,
					durationMs: 30_000,
				}),
				cancel: async () => undefined,
				level: () => 0.4,
			};
		};

		await mount(h.client, "", false, LONG_VOICE);
		expect(c().voice.chunkedMode).toBe(true);

		// Start recording
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("recording");

		// Pause flushes segment 0 progressively without auto-sending!
		await act(async () => c().voice.pause());
		await settle();
		expect(c().voice.phase).toBe("paused");
		expect(c().draft).toBe("first half of meeting");
		expect(c().voice.silenceSkippedSecs).toBe(8);
		expect(c().voice.status).toBe("Paused");
		expect(h.commands).toHaveLength(0);

		// Resume starts segment 1
		await act(async () => c().voice.resume());
		await settle();
		expect(c().voice.phase).toBe("recording");

		// Finish flushes segment 1 + calls /complete for tail flush
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("idle");
		expect(c().draft).toBe(
			"first half of meeting second half of meeting action items.",
		);
		expect(c().voice.silenceSkippedSecs).toBe(12);
		expect(h.chunks.map((ch) => ch.chunkIndex)).toEqual([0, 1]);
		expect(h.completed).toBe(1);
		expect(h.commands).toHaveLength(0);
	});

	it("cancels a paused dictation on send and announces the discard", async () => {
		const h = makeSessionClient();
		h.config.chunkResponses.push({
			status: 200,
			text: JSON.stringify({
				text: "kept draft",
				path: "provider_stt_radient",
			}),
		});
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///cache/pause-send.m4a",
				mimeType: "audio/mp4",
				name: "pause-send.m4a",
				durationMs: 5_000,
			}),
			cancel: async () => undefined,
			level: () => 0.2,
		});

		await mount(h.client, "existing message", false, LONG_VOICE);
		await act(async () => c().voice.press());
		await settle();
		await act(async () => c().voice.pause());
		await settle();
		expect(c().voice.phase).toBe("paused");

		await act(async () => c().send());
		await settle();
		expect(c().voice.phase).toBe("idle");
		expect(c().voice.status).toBe(DICTATION_OUTCOME_COPY.discarded);
		expect(h.cancelled).toEqual([REMOTE_SESSION_ID]);
	});

	it("falls back seamlessly to single-shot POST /api/transcribe on 501 transcription_sessions_disabled with zero lost audio", async () => {
		const h = makeSessionClient();
		h.config.createStatus = 501;
		h.config.createBody = JSON.stringify({
			code: "transcription_sessions_disabled",
			error: "Sessions disabled",
		});
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///cache/fallback.m4a",
				mimeType: "audio/mp4",
				name: "fallback.m4a",
				durationMs: 8_000,
			}),
			cancel: async () => undefined,
			level: () => 0.3,
		});

		await mount(h.client, "", false, LONG_VOICE);
		await act(async () => c().voice.press());
		await settle();
		// After 501, the hook downgraded smoothly to single-shot while still recording!
		expect(c().voice.phase).toBe("recording");
		expect(c().voice.chunkedMode).toBe(false);

		// Stopping uploads the uninterrupted recording via single-shot POST /api/transcribe!
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("idle");
		expect(c().draft).toBe("fallback transcript");
		expect(h.singleShotCalls).toBe(1);
		expect(h.chunks).toHaveLength(0);
	});

	it("recovers cleanly via single-shot fallback without wedging or leaking .m4a when pause races 501 createSession (B1/M1/m4)", async () => {
		let resolveCreate: ((v: { status: number; text: string }) => void) | null =
			null;
		const h = makeSessionClient();
		h.client.createTranscriptionSession = () =>
			new Promise((resolve) => {
				resolveCreate = resolve;
			});
		h.config.singleShotBody = JSON.stringify({
			text: "rescued paused audio",
			path: "provider_stt_radient",
		});
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///cache/pause-race-501.m4a",
				mimeType: "audio/mp4",
				name: "pause-race-501.m4a",
				durationMs: 9_000,
			}),
			cancel: async () => undefined,
			level: () => 0.3,
		});

		await mount(h.client, "", false, LONG_VOICE);
		await act(async () => c().voice.press());
		await settle();
		expect(c().voice.phase).toBe("recording");

		// User pauses BEFORE createSession resolves 501.
		await act(async () => c().voice.pause());
		await settle();
		expect(c().voice.phase).toBe("paused");

		// Now createSession answers 501: hook must settle immediately via single-shot
		// fallback (never wedge in paused, zero dropped audio, zero leaked .m4a).
		await act(async () => {
			resolveCreate?.({
				status: 501,
				text: JSON.stringify({ code: "transcription_sessions_disabled" }),
			});
		});
		await settle();
		expect(c().voice.phase).toBe("idle");
		expect(c().draft).toBe("rescued paused audio");
		expect(h.singleShotCalls).toBe(1);
		expect(mic.discarded).toContain("file:///cache/pause-race-501.m4a");
	});

	it("recovers cleanly via single-shot fallback without wedging or leaking .m4a when segment rotation races 501 createSession (B1)", async () => {
		vi.useFakeTimers();
		try {
			let resolveCreate:
				| ((v: { status: number; text: string }) => void)
				| null = null;
			let resolveStop: ((rec: MicrophoneRecording) => void) | null = null;
			const h = makeSessionClient();
			h.client.createTranscriptionSession = () =>
				new Promise((resolve) => {
					resolveCreate = resolve;
				});
			h.config.singleShotBody = JSON.stringify({
				text: "rescued rotated segment",
				path: "provider_stt_radient",
			});
			mic.start = () => ({
				stop: () =>
					new Promise((resolve) => {
						resolveStop = resolve;
					}),
				cancel: async () => undefined,
				level: () => 0.5,
			});

			await mount(h.client, "", false, LONG_VOICE);
			await act(async () => c().voice.press());
			await act(async () => {
				await Promise.resolve();
				await Promise.resolve();
			});
			expect(c().voice.phase).toBe("recording");

			// Trigger 30s segment rotation so activeRef.current becomes null while stop() is pending.
			await act(async () => {
				await vi.advanceTimersByTimeAsync(30_000);
			});

			// 501 arrives WHILE current.stop() is still awaiting!
			await act(async () => {
				resolveCreate?.({
					status: 501,
					text: JSON.stringify({ code: "transcription_sessions_disabled" }),
				});
				await Promise.resolve();
			});

			// Now segment 0's stop() settles: must hand off to captured coordinator -> single-shot fallback!
			await act(async () => {
				resolveStop?.({
					uri: "file:///cache/rotate-race-501.m4a",
					mimeType: "audio/mp4",
					name: "rotate-race-501.m4a",
					durationMs: 30_000,
				});
				await vi.runAllTimersAsync();
			});

			expect(c().voice.phase).toBe("idle");
			expect(c().draft).toBe("rescued rotated segment");
			expect(h.singleShotCalls).toBe(1);
			expect(mic.discarded).toContain("file:///cache/rotate-race-501.m4a");
		} finally {
			vi.useRealTimers();
		}
	});

	it("immediately stops recording and alerts user on background chunk terminal failure without losing prior draft text (B2)", async () => {
		const h = makeSessionClient();
		h.config.chunkResponses.push(
			{
				status: 200,
				text: JSON.stringify({
					text: "saved earlier chunk",
					path: "provider_stt_radient",
				}),
			},
			{
				status: 410,
				text: JSON.stringify({
					code: "session_expired",
					error: "Transcription session expired.",
				}),
			},
		);
		let seg = 0;
		let cancelledActive = 0;
		mic.start = () => {
			const idx = seg++;
			return {
				stop: async () => ({
					uri: `file:///cache/b2-seg-${idx}.m4a`,
					mimeType: "audio/mp4",
					name: `b2-seg-${idx}.m4a`,
					durationMs: 30_000,
				}),
				cancel: async () => {
					cancelledActive += 1;
				},
				level: () => 0.4,
			};
		};

		await mount(h.client, "", false, LONG_VOICE);
		await act(async () => c().voice.press());
		await settle();

		// Pause flushes chunk 0 -> lands in draft.
		await act(async () => c().voice.pause());
		await settle();
		expect(c().draft).toBe("saved earlier chunk");
		expect(c().voice.phase).toBe("paused");

		// Resume starts seg 1, pause flushes seg 1 -> 410 session_expired fires onError immediately!
		await act(async () => c().voice.resume());
		await settle();
		await act(async () => c().voice.pause());
		await settle();

		expect(c().voice.phase).toBe("idle");
		expect(c().error).toBe("Transcription session expired.");
		expect(c().draft).toBe("saved earlier chunk");
		expect(cancelledActive).toBe(0); // already paused, no leaked active recorder
		expect(mic.discarded).toEqual([
			"file:///cache/b2-seg-0.m4a",
			"file:///cache/b2-seg-1.m4a",
		]);
	});

	const short = {
		applied: false,
		mode: "voiceprint",
		outcome: "degraded_passthrough",
		degraded: true,
		degraded_reason: "low_confidence_short_audio",
	};
	const verified = {
		applied: true,
		mode: "voiceprint",
		outcome: "matched",
		degraded: false,
	};
	const outage = { ...short, degraded_reason: "verifier_unavailable" };

	function stubChunkRecorder() {
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///cache/degraded-live.m4a",
				mimeType: "audio/mp4",
				name: "degraded-live.m4a",
				durationMs: 12_000,
			}),
			cancel: async () => undefined,
			level: () => 0.4,
		});
	}

	it.each([
		{ live: short, final: verified, late: false, sends: false },
		{ live: verified, final: short, late: true, sends: false },
		{ live: verified, final: verified, late: false, sends: true },
	])(
		"Send with live $live.outcome and final $final.outcome (late: $late)",
		async ({ live, final, late, sends }) => {
			const h = makeSessionClient();
			h.config.chunkResponses.push({
				status: 200,
				text: JSON.stringify({ text: "Do it.", speaker_isolation: live }),
			});
			const complete = Promise.withResolvers<void>();
			h.client.completeTranscriptionSession = async () => {
				await complete.promise;
				return {
					status: 200,
					text: JSON.stringify({ text: "Do it.", speaker_isolation: final }),
				};
			};
			stubChunkRecorder();
			await mount(h.client, "", false, LONG_VOICE);
			await act(async () => c().voice.press());
			await act(async () => c().voice.pause());
			await settle();
			expect(c().voice.phase).toBe("paused");
			expect(c().draft).toBe("Do it.");
			expect(c().voice.warning).toBeNull();
			if (late) {
				await act(async () => c().voice.press());
				expect(c().voice.phase).toBe("transcribing");
			}
			await act(async () => c().voice.finishAndSend());
			expect(c().voice.intent).toBe("send");
			expect(h.commands).toHaveLength(0);
			await act(async () => complete.resolve());
			await settle();
			expect(c().voice.phase).toBe("idle");
			expect(c().voice.warning).toBeNull();
			expect(c().voice.outcomeVisible).toBe(false);
			expect(c().voice.status).toBe(sends ? "" : DICTATION_OUTCOME_COPY.added);
			expect(c().draft).toBe(sends ? "" : "Do it.");
			expect(h.commands).toHaveLength(sends ? 1 : 0);
			if (sends) expect(JSON.stringify(h.commands[0])).toContain("Do it.");
		},
	);

	it.each([false, true])(
		"warns once for an outage mixed with a quiet chunk (outage first: %s)",
		async (first) => {
			const h = makeSessionClient();
			h.config.chunkResponses.push(
				...(first ? [outage, short] : [short, outage]).map(
					(speaker_isolation, index) => ({
						status: 200,
						text: JSON.stringify({ text: `part ${index}`, speaker_isolation }),
					}),
				),
			);
			const events: string[] = [];
			let voice!: DictationState;
			function MixedHost() {
				voice = useDictation({
					endpoints: h.client,
					capabilities: LONG_VOICE,
					sending: false,
					sendsOnTranscript: true,
					onDegradedWarning: (notice) => events.push(notice),
					onTranscript: (text, _path, intent) =>
						events.push(`${intent}:${text}`),
					onError: (message) => events.push(message),
				});
				return null;
			}
			stubChunkRecorder();
			await act(async () => root?.render(createElement(MixedHost)));
			await act(async () => voice.press());
			await act(async () => voice.pause());
			await settle();
			const warning = t("mobile.composer_input.voice.degraded_unverified");
			expect(voice.warning).toBe(first ? warning : null);
			await act(async () => voice.resume());
			await act(async () => voice.finishAndSend());
			await settle();
			expect(events).toEqual(
				first
					? [warning, "edit:part 0", "edit:part 1"]
					: ["edit:part 0", warning, "edit:part 1"],
			);
			expect(voice.warning).toBe(warning);
			expect(voice.status).toBe(warning);
		},
	);

	it.each([undefined, "low_confidence_short_audio"])(
		"keeps live and cancelled warning policy for a landed chunk (%s)",
		async (reason) => {
			const h = makeSessionClient();
			h.config.chunkResponses.push({
				status: 200,
				text: JSON.stringify({
					text: "unfiltered chunk zero",
					speaker_isolation: { ...short, degraded_reason: reason },
				}),
			});
			const warning =
				reason === undefined
					? t("mobile.composer_input.voice.degraded_unverified")
					: null;
			stubChunkRecorder();

			await mount(h.client, "", false, LONG_VOICE);
			await act(async () => c().voice.press());
			await settle();

			// Pause flushes degraded chunk 0 while the take is still live!
			await act(async () => c().voice.pause());
			await settle();
			expect(c().voice.phase).toBe("paused");
			expect(c().draft).toBe("unfiltered chunk zero");
			expect(c().voice.warning).toBe(warning);

			// Cancel retains an existing warning but must never manufacture one.
			await act(async () => c().voice.cancel());
			await settle();
			expect(c().voice.phase).toBe("idle");
			expect(c().draft).toBe("unfiltered chunk zero");
			expect(c().voice.warning).toBe(warning);
			expect(c().voice.status).toBe(warning ?? "");
			expect(h.commands).toHaveLength(0);

			// Editing the draft clears the resting warning banner.
			await act(async () => c().voice.clearOutcome());
			expect(c().voice.warning).toBeNull();
		},
	);

	it("exposes provenance-backed hasDictatedText and preserves it across Clear -> Undo (D4)", async () => {
		const h = makeSessionClient();
		h.config.chunkResponses.push({
			status: 200,
			text: JSON.stringify({
				text: "dictated long transcript content",
				path: "provider_stt_radient",
			}),
		});
		mic.start = () => ({
			stop: async () => ({
				uri: "file:///cache/provenance-undo.m4a",
				mimeType: "audio/mp4",
				name: "provenance-undo.m4a",
				durationMs: 5_000,
			}),
			cancel: async () => undefined,
			level: () => 0.3,
		});

		await mount(h.client, "", false, LONG_VOICE);
		expect(c().hasDictatedText).toBe(false);

		await act(async () => c().voice.press());
		await settle();
		await act(async () => c().voice.press());
		await settle();
		expect(c().draft).toBe("dictated long transcript content");
		expect(c().hasDictatedText).toBe(true);

		const savedText = c().draft;
		await act(async () => c().clearUnsentDraft());
		expect(c().draft).toBe("");
		expect(c().hasDictatedText).toBe(false);

		// Undo restores BOTH the draft text AND dictation provenance!
		await act(async () => c().restoreDraft(savedText, []));
		expect(c().draft).toBe(savedText);
		expect(c().hasDictatedText).toBe(true);
	});

	it("cancels live active recorder immediately when a background chunk fails mid-recording (B2)", async () => {
		vi.useFakeTimers();
		try {
			const h = makeSessionClient();
			h.config.chunkResponses.push({
				status: 410,
				text: JSON.stringify({
					code: "session_expired",
					error: "Session expired while recording.",
				}),
			});
			let seg = 0;
			let activeCancelled = 0;
			mic.start = () => {
				const idx = seg++;
				return {
					stop: async () => ({
						uri: `file:///cache/live-fail-${idx}.m4a`,
						mimeType: "audio/mp4",
						name: `live-fail-${idx}.m4a`,
						durationMs: 30_000,
					}),
					cancel: async () => {
						activeCancelled += 1;
					},
					level: () => 0.4,
				};
			};

			await mount(h.client, "existing notes", false, LONG_VOICE);
			await act(async () => c().voice.press());
			await act(async () => {
				await Promise.resolve();
				await Promise.resolve();
			});
			expect(c().voice.phase).toBe("recording");

			// 30s rotation stops seg 0, starts seg 1, and uploads seg 0 -> 410 fires onError!
			await act(async () => {
				await vi.advanceTimersByTimeAsync(30_000);
			});

			expect(c().voice.phase).toBe("idle");
			expect(c().error).toBe("Session expired while recording.");
			expect(c().draft).toBe("existing notes");
			expect(activeCancelled).toBe(1);
			expect(mic.discarded).toContain("file:///cache/live-fail-0.m4a");
		} finally {
			vi.useRealTimers();
		}
	});
});
