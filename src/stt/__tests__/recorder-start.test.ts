/**
 * `startRecording` on a native host, against a stand-in for `expo-audio` that
 * enforces the native audio-mode rules and records what the native
 * `AudioRecorder` constructor is handed.
 *
 * Why a separate file: `react-native` resolves to `react-native-web` in this Node
 * host (`recorder.test.ts`), so `Platform.OS` is `web` and `startRecording` never
 * leaves its first guard. Here `Platform.OS` is a mutable fake starting at `ios`,
 * in a fresh module registry so `loadRecorder()`'s cached import is this file's
 * own.
 *
 * The fake exists for TWO rules. expo-audio's iOS `AudioUtils.validateAudioMode`
 * (node_modules/expo-audio/ios/AudioUtils.swift, "playsInSilentMode == false and
 * allowsRecording == true cannot be set on iOS") throws for
 * `setAudioModeAsync({ allowsRecording: true })`, because `playsInSilentMode`
 * defaults to false. `startRecording` swallows every failure into `null`, so on a
 * device that throw read as the "Couldn’t start recording" line right after the reader
 * granted access. A fake that accepts any mode — which is what a plain mock does —
 * cannot see it. The second rule is the OPTION SHAPE: the native recorders read
 * their top-level keys, not a nested platform object (ios/AudioRecords.swift,
 * android/…/AudioRecords.kt), so the preset's platform block must arrive spread
 * flat or iOS records uncompressed PCM.
 *
 * Use Expo's shipped preset, not a copy that could drift from the codec and
 * container we actually upload. The native session still needs a device build.
 */

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Capabilities } from "@/contracts";
import type { DictationState } from "@/features/session/use-dictation";
import type { RelayEndpoints } from "@/relay";
import { installDomShim } from "@/testing/dom-shim";

interface AudioModeInput {
	allowsRecording?: boolean;
	playsInSilentMode?: boolean;
}

/** Mutable so the Android case can drive the platform switch; the module reads it
 *  at call time, the way the real `Platform.OS` behaves. */
const platform = vi.hoisted(() => ({ OS: "ios" as string }));

const calls = vi.hoisted(() => ({
	read: vi.fn(async () => ({ status: "granted" })),
	request: vi.fn(async () => ({ status: "granted" })),
	mode: vi.fn(async () => {}),
	prepare: vi.fn(async (..._args: unknown[]) => {}),
	record: vi.fn(),
	stop: vi.fn(async () => {}),
	release: vi.fn(),
	deleteFile: vi.fn(),
	modes: [] as unknown[],
	options: [] as unknown[],
	recorded: 0,
	/** When set, `prepareToRecordAsync` rejects with it (issue #323's log). */
	prepareFailure: null as Error | null,
}));

vi.mock("react-native", () => ({ Platform: platform }));

vi.mock("expo-file-system", () => ({
	File: class {
		exists = true;
		delete = calls.deleteFile;
	},
}));

vi.mock("expo-audio", async () => ({
	getRecordingPermissionsAsync: calls.read,
	requestRecordingPermissionsAsync: calls.request,
	setAudioModeAsync: async (mode: AudioModeInput) => {
		calls.modes.push(mode);
		await calls.mode();
		/* Mirrors AudioUtils.validateAudioMode on iOS; `Record` defaults are false. */
		if (mode.allowsRecording === true && mode.playsInSilentMode !== true) {
			throw new Error(
				"playsInSilentMode == false and allowsRecording == true cannot be set on iOS",
			);
		}
	},
	...(await import("expo-audio/build/RecordingConstants")),
	AudioModule: {
		AudioRecorder: class {
			constructor(options: unknown) {
				calls.options.push(options);
			}
			uri: string | null = "file:///tmp/take.m4a";
			prepareToRecordAsync = async (...args: unknown[]) => {
				if (calls.prepareFailure !== null) throw calls.prepareFailure;
				await calls.prepare(...args);
			};
			record = (options: unknown) => {
				calls.recorded += 1;
				calls.record(options);
			};
			stop = calls.stop;
			release = calls.release;
			getStatus = () => ({ durationMillis: 0, metering: undefined });
		},
	},
}));

describe("startRecording on iOS", () => {
	beforeEach(() => {
		platform.OS = "ios";
		calls.modes.length = 0;
		calls.options.length = 0;
		calls.recorded = 0;
	});

	it("sets an audio mode iOS accepts, and records", async () => {
		const { startRecording } = await import("@/stt/recorder");
		const active = await startRecording({ permission: "granted" });
		expect(calls.modes).toEqual([
			{ allowsRecording: true, playsInSilentMode: true },
		]);
		expect(active).not.toBeNull();
		expect(calls.recorded).toBe(1);
	});

	it("opens nothing when the permission was not granted", async () => {
		const { startRecording } = await import("@/stt/recorder");
		expect(await startRecording({ permission: "denied" })).toBeNull();
		expect(calls.modes).toEqual([]);
		expect(calls.recorded).toBe(0);
	});

	it("honors a caller-supplied maxDurationSeconds without altering the 120 s default", async () => {
		vi.clearAllMocks();
		const { MAX_RECORDING_SECONDS } = await import("@/stt/dictation");
		const { startRecording } = await import("@/stt/recorder");
		const shortTake = await startRecording({
			permission: "granted",
			maxDurationSeconds: 10,
		});
		expect(shortTake).not.toBeNull();
		expect(calls.record).toHaveBeenLastCalledWith({ forDuration: 10 });
		await shortTake?.cancel();

		const defaultTake = await startRecording({ permission: "granted" });
		expect(defaultTake).not.toBeNull();
		expect(MAX_RECORDING_SECONDS).toBe(120);
		expect(calls.record).toHaveBeenLastCalledWith({ forDuration: 120 });
		await defaultTake?.cancel();
	});
});

it.each([
	{
		os: "ios",
		codec: {
			outputFormat: "aac ",
			audioQuality: 127,
			linearPCMBitDepth: 16,
			linearPCMIsBigEndian: false,
			linearPCMIsFloat: false,
		},
	},
	{ os: "android", codec: { outputFormat: "mpeg4", audioEncoder: "aac" } },
])("records mono AAC for upload on $os", async ({ os, codec }) => {
	platform.OS = os;
	vi.clearAllMocks();
	calls.options.length = 0;
	const { startRecording } = await import("@/stt/recorder");
	const active = await startRecording({ permission: "granted" });
	expect(calls.options).toEqual([
		{
			extension: ".m4a",
			sampleRate: 24_000,
			numberOfChannels: 1,
			bitRate: 48_000,
			isMeteringEnabled: true,
			...codec,
		},
	]);
	// Passing options here replaces the constructor settings on both platforms.
	expect(calls.prepare).toHaveBeenCalledExactlyOnceWith();
	expect(calls.record).toHaveBeenCalledExactlyOnceWith({ forDuration: 120 });
	expect(await active?.stop()).toMatchObject({
		name: "take.m4a",
		mimeType: "audio/mp4",
	});
	expect(calls.release).toHaveBeenCalledOnce();
});

describe("a start that throws leaves a development diagnostic (issue #323)", () => {
	/* The catch turns every failure into `null` — the reader's "Couldn’t start
	 * recording" line — which is right for the reader and left a developer with
	 * nothing: #323's report could not say WHICH step failed. A development build
	 * now names the step and the error, with any file path redacted. */
	const dev = globalThis as { __DEV__?: boolean };
	beforeEach(() => {
		platform.OS = "ios";
		calls.modes.length = 0;
		calls.options.length = 0;
		calls.recorded = 0;
		calls.prepareFailure = new Error(
			"Failed to prepare recorder at file:///var/mobile/Containers/Data/Application/0000/Library/Caches/take.m4a",
		);
	});
	afterEach(() => {
		calls.prepareFailure = null;
		delete dev.__DEV__;
		vi.restoreAllMocks();
	});

	it("names the failing step in a development build, without the path", async () => {
		dev.__DEV__ = true;
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const { startRecording } = await import("@/stt/recorder");
		expect(await startRecording({ permission: "granted" })).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith("[stt] recorder did not start", {
			stage: "prepare",
			name: "Error",
			message: "Failed to prepare recorder at <path>",
		});
	});

	it("redacts a whole path, spaces and non-ASCII segments included (round 1, n1)", async () => {
		dev.__DEV__ = true;
		calls.prepareFailure = new Error(
			"Cannot open /var/mobile/Library/Application Support/rec/prise de son é.m4a (code 2)",
		);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const { startRecording } = await import("@/stt/recorder");
		expect(await startRecording({ permission: "granted" })).toBeNull();
		expect(warn).toHaveBeenCalledWith("[stt] recorder did not start", {
			stage: "prepare",
			name: "Error",
			message: "Cannot open <path>",
		});
	});

	it("stays silent in a release build", async () => {
		dev.__DEV__ = false;
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const { startRecording } = await import("@/stt/recorder");
		expect(await startRecording({ permission: "granted" })).toBeNull();
		expect(warn).not.toHaveBeenCalled();
	});
});

// Run the real hook and recorder together. A pending promise stands for a
// platform round trip; no JS timing assertion can measure hardware latency.
describe("press to native capture", () => {
	let voice: DictationState;
	let root: ReturnType<typeof createRoot>;
	let dom: ReturnType<typeof installDomShim>;
	beforeEach(async () => {
		vi.resetModules();
		vi.clearAllMocks();
		platform.OS = "android";
		const { useDictation } = await import("@/features/session/use-dictation");
		function Host() {
			voice = useDictation({
				capabilities: { stt: { available: true } } as Capabilities,
				endpoints: {} as RelayEndpoints,
				sending: false,
				onTranscript: vi.fn(),
				onError: vi.fn(),
			});
			return null;
		}
		dom = installDomShim();
		root = createRoot(dom.container as Element);
		await act(async () => root.render(createElement(Host)));
		expect(calls.read).not.toHaveBeenCalled();
		expect(calls.request).not.toHaveBeenCalled();
		expect(calls.mode).not.toHaveBeenCalled();
		expect(calls.prepare).not.toHaveBeenCalled();
	});
	afterEach(async () => {
		await act(async () => root.unmount());
		dom.dispose();
	});

	it("uses only a fresh grant read and prepare on returning Android; rechecks a revocation", async () => {
		await act(async () => voice.press());
		expect(voice.phase).toBe("recording");
		expect(calls.read).toHaveBeenCalledOnce();
		expect(calls.request).not.toHaveBeenCalled();
		expect(calls.mode).not.toHaveBeenCalled();
		expect(calls.record).toHaveBeenCalledWith({ forDuration: 120 });
		await act(async () => voice.cancel());
		expect(calls.stop).toHaveBeenCalledOnce();
		expect(calls.release).toHaveBeenCalledOnce();
		expect(calls.deleteFile).toHaveBeenCalledOnce();
		calls.read.mockResolvedValueOnce({ status: "denied" });
		calls.request.mockResolvedValueOnce({ status: "denied" });
		await act(async () => voice.press());
		expect(voice.phase).toBe("idle");
		expect(calls.request).toHaveBeenCalledOnce();
		expect(calls.record).toHaveBeenCalledOnce();
	});

	it("asks on an undetermined Android grant and starts only after approval", async () => {
		const pending = Promise.withResolvers<{ status: string }>();
		calls.read.mockResolvedValueOnce({ status: "undetermined" });
		calls.request.mockReturnValueOnce(pending.promise);
		await act(async () => voice.press());
		expect(calls.prepare).not.toHaveBeenCalled();
		expect(calls.request).toHaveBeenCalledOnce();
		await act(async () => pending.resolve({ status: "granted" }));
		expect(calls.record).toHaveBeenCalledOnce();
	});

	it("releases a failed start and retries iOS session setup", async () => {
		platform.OS = "ios";
		calls.record.mockImplementationOnce(() => {
			throw new Error("start failed");
		});
		await act(async () => voice.press());
		expect(voice.phase).toBe("idle");
		expect(calls.release).toHaveBeenCalledOnce();
		expect(calls.deleteFile).toHaveBeenCalledOnce();
		await act(async () => voice.press());
		expect(calls.mode).toHaveBeenCalledTimes(2);
		expect(voice.phase).toBe("recording");
	});

	it("discards a file returned after cancellation during stop", async () => {
		const pending = Promise.withResolvers<void>();
		calls.stop.mockReturnValueOnce(pending.promise);
		await act(async () => voice.press());
		await act(async () => voice.press());
		expect(voice.phase).toBe("transcribing");
		await act(async () => voice.cancel());
		await act(async () => pending.resolve());
		expect(calls.release).toHaveBeenCalledOnce();
		expect(calls.deleteFile).toHaveBeenCalledOnce();
		expect(voice.phase).toBe("idle");
	});

	it("uses the iOS permission service on every press but sets the identical mode once", async () => {
		platform.OS = "ios";
		await act(async () => voice.press());
		await act(async () => voice.cancel());
		await act(async () => voice.press());
		expect(calls.request).toHaveBeenCalledTimes(2);
		expect(calls.mode).toHaveBeenCalledOnce();
		expect(calls.prepare).toHaveBeenCalledTimes(2);
		expect(calls.record).toHaveBeenCalledTimes(2);
	});

	it("does not raise an Android prompt if a send cancels the permission read", async () => {
		const pending = Promise.withResolvers<{ status: string }>();
		calls.read.mockReturnValueOnce(pending.promise);
		await act(async () => voice.press());
		await act(async () => voice.cancelForSend());
		await act(async () => pending.resolve({ status: "undetermined" }));
		expect(calls.request).not.toHaveBeenCalled();
		expect(calls.prepare).not.toHaveBeenCalled();
	});

	it.each(["request", "mode", "prepare"] as const)(
		"unmount during %s never records",
		async (stage) => {
			platform.OS = "ios";
			const pending = Promise.withResolvers<void>();
			if (stage === "request") {
				calls.request.mockReturnValueOnce(
					pending.promise.then(() => ({ status: "granted" })),
				);
			} else calls[stage].mockReturnValueOnce(pending.promise);
			await act(async () => voice.press());
			expect(voice.phase).toBe("starting");
			expect(calls[stage]).toHaveBeenCalledOnce();
			await act(async () => root.unmount());
			await act(async () => pending.resolve());
			expect(calls.record).not.toHaveBeenCalled();
			expect(calls.prepare).toHaveBeenCalledTimes(stage === "prepare" ? 1 : 0);
			if (stage === "prepare") {
				expect(calls.release).toHaveBeenCalledOnce();
				expect(calls.deleteFile).toHaveBeenCalledOnce();
			}
		},
	);

	it("drains a cancelled prepare before a rapid retry can own the microphone", async () => {
		const pending = Promise.withResolvers<void>();
		calls.prepare.mockReturnValueOnce(pending.promise);
		await act(async () => voice.press());
		await act(async () => {
			voice.cancel();
			voice.press();
		});
		expect(calls.prepare).toHaveBeenCalledOnce();
		await act(async () => pending.resolve());
		expect(calls.release).toHaveBeenCalledOnce();
		expect(calls.prepare).toHaveBeenCalledTimes(2);
		expect(calls.record).toHaveBeenCalledOnce();
		expect(voice.phase).toBe("recording");
	});
});
