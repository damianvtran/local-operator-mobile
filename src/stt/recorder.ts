/**
 * The one module that touches `expo-audio`.
 *
 * Same rule as `src/notifications/native.ts` for push and
 * `src/connection/storage.ts` for the keystore: the platform contact lives in one
 * place, behind async functions whose failure modes are stated, and every other
 * module reads this one. Two properties are load-bearing:
 *
 * - **The import is lazy and its absence is a value.** A binary built without the
 *   audio module (the planned `foss` flavour; the web target and the Node test
 *   host today) must not crash at module load and must not pretend: `load()`
 *   answers `null` and every function below degrades to `unsupported` / `null` —
 *   the caller hides the mic rather than rendering a control that throws.
 * - **A platform guard before every call, not just before the import.** The web
 *   build resolves the package (its JS imports fine) but the native recorder
 *   calls reject; `Platform.OS` is checked first so the web target never reaches
 *   them.
 *
 * The permission is requested HERE, at the moment the reader presses the mic —
 * never at first launch (the same honest-opt-in rule the notifications work
 * followed, ADR 0006 §5). The declaration that makes the prompt legal lives in
 * `app.config.ts` (`NSMicrophoneUsageDescription` / `RECORD_AUDIO`).
 *
 * What this module deliberately does NOT do: it does not transcribe, it does not
 * join the draft and it does not hold the recording after it is stopped. It hands
 * back a file the caller uploads and then DISCARDS (see `stt/dictate.ts`) — the
 * phone must not become the retention point the daemon is not.
 */

import { Platform } from "react-native";

import type { TranscribeAudioBytesPart } from "@/relay/endpoints";
import { MAX_RECORDING_SECONDS } from "@/stt/dictation";
import { meterFraction } from "@/stt/levels";

type AudioModule = typeof import("expo-audio");

/** Hoisted per biome's `useTopLevelRegex`: each of these runs per call and a
 *  literal in the body is recompiled every time. */
const LEADING_DOT = /^\./;
const URI_QUERY = /[?#]/;
/** A file URI or an absolute path, and everything after it: the recording's
 *  location on the device, which a diagnostic has no use for. A path segment may
 *  hold spaces or any script (`Application Support`, a localized folder), so no
 *  character class can say where it ends; the message is cut at its start
 *  instead (round 1, n1). The look-behind keeps `and/or` and the `//` of a URL
 *  scheme other than `file:` from counting as a path. */
const FILE_PATH = /(?:file:\/\/|(?<![\w.:/])\/).*$/s;

/** Where `startRecording` was when it threw — the one fact the reader's line
 *  ("Couldn’t start recording") cannot carry and a developer needs (issue #323). */
type StartStage =
	| "permission"
	| "audio-mode"
	| "recorder"
	| "prepare"
	| "record";

/**
 * A development build's note of a start that threw. The reader still gets only
 * the line; this is for whoever is debugging the build. Release builds say
 * nothing (`__DEV__` is false there, undefined in Node). Carries the step, the
 * error's name and its message with any path redacted and the length capped —
 * no recording, no permission state beyond the step, nothing the reader said.
 */
const noteStartFailure = (stage: StartStage, cause: unknown): void => {
	if (typeof __DEV__ === "undefined" || !__DEV__) return;
	const error = cause instanceof Error ? cause : null;
	console.warn("[stt] recorder did not start", {
		stage,
		name: error?.name ?? typeof cause,
		message: (error?.message ?? "").replace(FILE_PATH, "<path>").slice(0, 200),
	});
};

/** Whether this PLATFORM can record at all. The web target cannot — capture
 *  needs a native recorder; the web composer's MediaRecorder path is a different
 *  build and deliberately not emulated here. */
export const recorderSupported = (): boolean =>
	Platform.OS === "ios" || Platform.OS === "android";

/**
 * The web-target test hook's vocabulary — the `lo-recorder` query value a capture
 * cell may set.
 *
 * Same convention as `lo-relay`/`lo-notifications` (`features/auth/
 * connection-provider.tsx`, `permission.ts`): a URL can steer the harness's page
 * and never the installed app. The web build is ALWAYS `unsupported` — the page
 * has no native recorder — so without this hook the mic has no capturable
 * rendering at all, and the design round would be reviewing a surface it cannot
 * see (`permission.ts`'s hook note makes the same argument for the same reason).
 *
 * `"supported"` stands in for a build that can record; any other value, and an
 * ABSENT parameter, falls through to the platform fact. The hook says nothing
 * about the RELAY — `capabilities.stt` is the other half of the gate
 * (`stt/capability.ts`), and the harness drives both.
 */
export function recorderFromHook(value?: string | null): boolean | null {
	if (value === null || value === undefined) return null;
	return value === "supported";
}

/** The `lo-recorder` value this page carries, or `null` when it is not a web page. */
const recorderHookValue = (): string | null => {
	if (Platform.OS !== "web" || typeof location === "undefined") return null;
	return new URLSearchParams(location.search).get("lo-recorder");
};

/**
 * Whether this build can record: the platform fact, or the web capture hook that
 * stands in for it on a harness page. The ONE reader of the hook — everything
 * else asks this, so a second platform check cannot drift from it.
 */
export const canRecord = (): boolean =>
	recorderFromHook(recorderHookValue()) ?? recorderSupported();

let loaded: Promise<AudioModule | null> | null = null;

/** The module, or `null` when this binary does not carry it. Cached: a dynamic
 *  import resolves once, and a failure is a fact about the build, not a
 *  per-call condition. */
export async function loadRecorder(): Promise<AudioModule | null> {
	if (!recorderSupported()) return null;
	if (loaded === null) {
		loaded = import("expo-audio").catch(() => null);
	}
	return loaded;
}

/**
 * Resolve the audio module AHEAD of the press, without awaiting it.
 *
 * Measured cause of the first-press start lag: `loaded` is null until the first
 * `loadRecorder()`, so the press that opens the microphone pays the dynamic
 * `import("expo-audio")` — native module init included — INSIDE the gesture, after
 * the permission prompt and before the audio session is switched. Warming it when
 * the mic becomes visible takes that cost off the press path entirely; the import
 * is deduplicated by the `loaded` promise, so a warm call is free and a build
 * without the module still answers `null` rather than throwing.
 *
 * Deliberately not awaited by the caller: a warm-up that blocks is the lag it
 * exists to remove.
 */
export function warmRecorder(): void {
	void loadRecorder();
}

/** The microphone permission in the app's vocabulary. `unsupported` is a build
 *  without the module; `undetermined` is "not asked yet", which is what makes the
 *  press the moment of asking rather than a launch effect. */
export type MicPermission =
	| "granted"
	| "denied"
	| "undetermined"
	| "unsupported";

const fromStatus = (status: string): MicPermission =>
	status === "granted"
		? "granted"
		: status === "denied"
			? "denied"
			: "undetermined";

/** The current permission WITHOUT raising a prompt, for a Settings row or a
 *  pre-flight check. Never throws: a read that fails is `undetermined`. */
export async function readMicPermission(): Promise<MicPermission> {
	const module = await loadRecorder();
	if (module === null) return "unsupported";
	try {
		const response = await module.getRecordingPermissionsAsync();
		return fromStatus(response.status);
	} catch {
		return "undetermined";
	}
}

/**
 * Ask the OS for microphone access — the act behind the mic button, never a mount
 * effect. On iOS this is the standard dialog; on Android 6+ it is the
 * `RECORD_AUDIO` runtime grant. A module whose call fails is `undetermined`
 * rather than `denied`: "we could not ask" and "you said no" are different
 * sentences.
 */
export async function requestMicPermission(
	isCurrent: () => boolean,
): Promise<MicPermission> {
	const module = await loadRecorder();
	if (module === null) return "unsupported";
	if (!isCurrent()) return "undetermined";
	/* Expo 57's iOS EXPermissionsService already short-circuits a grant. Android's
	 * PermissionsService instead writes the asked-permissions cache and delegates
	 * to Activity.requestPermissions even for a returning user. Read the LIVE
	 * Android grant first, never a cached JS flag (one-time grants can expire). */
	if (Platform.OS === "android") {
		try {
			const permission = await module.getRecordingPermissionsAsync();
			if (permission.status === "granted") return "granted";
		} catch {
			// A failed read is not a grant. Fall through to the ordinary OS request.
		}
		if (!isCurrent()) return "undetermined";
	}
	try {
		const response = await module.requestRecordingPermissionsAsync();
		return fromStatus(response.status);
	} catch {
		return "undetermined";
	}
}

/** A stopped recording, local and about to be uploaded once and then discarded. */
export interface MicrophoneRecording {
	/** The local file URI (`file://…`), the form `FormData` uploads from. */
	uri: string;
	/** The recorder's own container type, derived from the file extension. */
	mimeType: string;
	/** The multipart part's filename. */
	name: string;
	/** Elapsed milliseconds, for the caller's own bookkeeping. */
	durationMs: number;
}

/** The live recording, before it is stopped. */
export interface ActiveRecording {
	/** Stops the recorder and returns the file, or `null` when nothing was
	 *  captured (a stop with no URI is an empty take, not an error). Idempotent. */
	stop(): Promise<MicrophoneRecording | null>;
	/** Stops and deletes the file — the explicit-cancel path, which sends NO
	 *  request. */
	cancel(): Promise<void>;
	/** The live input level as a `[0, 1]` fraction, for the recording meter, or
	 *  `null` when the platform reports none (a build without metering, or a
	 *  reading before the first frame). See `stt/levels.ts` for the mapping. */
	level(): number | null;
}

/**
 * The MIME type for a recorded file, from its extension.
 *
 * The server's allowlist is the closed set; the recorder's preset decides which
 * member a platform produces (AAC/m4a on both native platforms). An extension
 * with no mapping falls back to the bare type the allowlist lists for it rather
 * than to `application/octet-stream`, which the server would refuse with a
 * sentence the reader cannot act on.
 */
export function mimeForExtension(extension: string): string {
	const normalized = extension.replace(LEADING_DOT, "").toLowerCase();
	switch (normalized) {
		case "m4a":
		case "mp4":
		case "aac":
			return "audio/mp4";
		case "webm":
			return "audio/webm";
		case "ogg":
		case "oga":
		case "opus":
			return "audio/ogg";
		case "mp3":
			return "audio/mpeg";
		case "wav":
			return "audio/wav";
		default:
			return "audio/mp4";
	}
}

/**
 * What `finishActiveRecording` reads off the recorder.
 *
 * The native `AudioRecorder` satisfies this structurally; the narrow shape exists
 * so a test can stand one in and drive the stop-failure arm, which the web/Node
 * host cannot otherwise reach (it never loads the module).
 */
export interface StoppableRecorder {
	stop(): Promise<void>;
	/** The file it wrote, or `null`/`""` when it captured nothing. */
	uri: string | null;
	getStatus(): { durationMillis: number };
}

/** The upload descriptor for a stopped file URI. */
export const recordingFor = (
	uri: string,
	durationMs: number,
): MicrophoneRecording => ({
	uri,
	mimeType: mimeForExtension(extensionOf(uri)),
	name: fileNameOf(uri),
	durationMs,
});

/**
 * Stop a recorder and describe what it captured.
 *
 * Returns the file to upload, or `null` when nothing was captured (a stop with no
 * URI is an empty take, not an error). The `stop()` FAILURE arm is not an empty
 * take, and it does not leave the file behind: the native call can reject after
 * the file exists — the backgrounded `forDuration` auto-stop followed by our own
 * re-stop lands exactly here — so whatever was written is DISCARDED before this
 * reports nothing captured. Every arm must leave the phone not a retention point
 * (design §2.5's discard rule; agent review round 1, m1), and a `discard` that
 * itself fails is swallowed by `discardRecording` — cleanup never fails the
 * caller.
 */
export async function finishActiveRecording(
	recorder: StoppableRecorder,
	discard: (recording: MicrophoneRecording) => Promise<void> = discardRecording,
): Promise<MicrophoneRecording | null> {
	try {
		await recorder.stop();
	} catch {
		const written = recorder.uri;
		if (written !== null && written !== "") {
			await discard(recordingFor(written, 0));
		}
		return null;
	}
	const uri = recorder.uri;
	if (uri === null || uri === "") return null;
	return recordingFor(uri, recorder.getStatus().durationMillis);
}

/* This is the only writer of Expo's mode in the app. On iOS the module keeps
 * its options (including speaker/Bluetooth routing) across takes and restores
 * them on media-services reset. prepare() still sets the category and activates
 * the session on EVERY take. Only skip re-sending identical options, never the
 * permission check, preparation or a previous failure. */
let iosModeConfigured = false;

/**
 * Begins a recording. Returns `null` when the platform, the module or the
 * permission is missing — the caller treats null as "no mic" and says so, rather
 * than starting a UI state it cannot finish.
 *
 * The 120 s cap is passed to the recorder itself (`forDuration`) as well as
 * enforced by the caller's own timer: the design requires that the cap STOPS and
 * TRANSCRIBES, and a JS timer does not run while the app is backgrounded — the
 * native bound is what holds the promise there.
 */
export async function startRecording(options?: {
	/** The permission the CALLER has already confirmed, so this does not ask the OS
	 *  a second time on the press path — the hook requests it first, and the
	 *  duplicate read is one of the awaited round-trips between the press and
	 *  `record()`. Absent means "read it here", which is what a standalone caller
	 *  wants. A value other than `granted` refuses without touching the recorder. */
	permission?: MicPermission;
	/** A cancel, send, retry or unmount can invalidate this press at any await. */
	isCurrent?: () => boolean;
	/** Optional native auto-stop bound in seconds (defaults to
	 *  `MAX_RECORDING_SECONDS`). Voice Lock phone-mic calibration passes `10` so
	 *  the native recorder enforces the same 10 s cap even if backgrounded. */
	maxDurationSeconds?: number;
}): Promise<ActiveRecording | null> {
	const module = await loadRecorder();
	const isCurrent = options?.isCurrent ?? (() => true);
	if (module === null || !isCurrent()) return null;
	let stage: StartStage = "permission";
	try {
		if (options?.permission !== undefined) {
			if (options.permission !== "granted") return null;
		} else {
			const permission = await module.getRecordingPermissionsAsync();
			if (permission.status !== "granted") return null;
		}
		if (!isCurrent()) return null;
		/* On Android Expo drops allowsRecording and playsInSilentMode already
		 * defaults to true (AudioRecords.kt); don't enqueue a no-op mode change.
		 * iOS requires BOTH flags together or validateAudioMode rejects. */
		if (Platform.OS === "ios" && !iosModeConfigured) {
			stage = "audio-mode";
			await module.setAudioModeAsync({
				allowsRecording: true,
				playsInSilentMode: true,
			});
			iosModeConfigured = true;
			if (!isCurrent()) return null;
		}
		stage = "recorder";
		const preset = module.RecordingPresets.HIGH_QUALITY;
		const recorder = new module.AudioModule.AudioRecorder({
			/* FLAT, the way expo-audio's own `createRecordingOptions`
			 * (build/utils/options.js — not exported from the package index) builds them
			 * for this constructor. The native side reads top-level fields only
			 * (ios/AudioRecords.swift `RecordingOptions`, android/…/AudioRecords.kt), so a
			 * spread of the preset hands iOS no `outputFormat` and the recorder writes
			 * uncompressed PCM inside the `.m4a`. In the original iPhone test (Expo 58),
			 * 3 s took 535,528 bytes nested vs 95,001 flat at the stereo preset. */
			extension: preset.extension,
			...(Platform.OS === "ios"
				? preset.ios
				: Platform.OS === "android"
					? preset.android
					: preset.web),
			/* Only native recorders reach here. Keep the preset's AAC encoder and
			 * container, but encode one voice at capture time: target 6 kB/s instead
			 * of stereo's 16 kB/s, with no transcode between stop and upload. */
			sampleRate: 24_000,
			numberOfChannels: 1,
			bitRate: 48_000,
			/* Drives the recording meter (design §2.5's fourth state carrier). Costs
			 * one status field per read; a platform that ignores it leaves `metering`
			 * undefined and `level()` answers null, so the meter degrades rather than
			 * invents a level. */
			isMeteringEnabled: true,
		});
		let started = false;
		try {
			stage = "prepare";
			/* No options: Expo 57 reuses the configured iOS recorder and passes the
			 * constructor settings to Android's MediaRecorder. */
			await recorder.prepareToRecordAsync();
			if (!isCurrent()) return null;
			stage = "record";
			const forDuration =
				options?.maxDurationSeconds !== undefined &&
				Number.isFinite(options.maxDurationSeconds) &&
				options.maxDurationSeconds > 0
					? options.maxDurationSeconds
					: MAX_RECORDING_SECONDS;
			recorder.record({ forDuration });
			started = true;
		} finally {
			if (!started) {
				/* On iOS stop() ignores a prepared recorder, and Expo can resume
				 * registered recorders after interruption. Release it explicitly. */
				const uri = recorder.uri;
				recorder.release();
				if (uri) await discardRecording(recordingFor(uri, 0));
			}
		}
		let stopped = false;
		const stop = async (): Promise<MicrophoneRecording | null> => {
			if (stopped) return null;
			stopped = true;
			try {
				return await finishActiveRecording(recorder);
			} finally {
				recorder.release();
			}
		};
		return {
			stop,
			cancel: async () => {
				const recording = await stop();
				if (recording !== null) await discardRecording(recording);
			},
			level: () => {
				try {
					const reading = recorder.getStatus().metering;
					return reading === undefined ? null : meterFraction(reading);
				} catch {
					/* A status read that throws (a recorder already torn down) is "no
					 * reading", not a failure the meter should surface. */
					return null;
				}
			},
		};
	} catch (cause) {
		/* Still `null` for the reader — the hook turns it into the mic-failed line —
		 * but no longer silent for a developer (issue #323). */
		if (Platform.OS === "ios") iosModeConfigured = false;
		noteStartFailure(stage, cause);
		return null;
	}
}

/**
 * Deletes a stopped recording's local file.
 *
 * This is a hard requirement, not a nicety: the web composer replaces the blob
 * with the transcript, and the phone must too, or the phone becomes the
 * retention point the daemon is not (RFC `docs/design/mobile-stt.md` §1). The
 * dictation flow calls it as soon as the file's bytes are read, BEFORE the upload
 * (`readTake` in `stt/dictate.ts`); the only copy that can outlive the request is
 * the in-memory one a retryable failure holds, never a file. A delete that fails
 * is swallowed (the file is in the OS cache directory and the system reclaims
 * it), because failing the transcription over a cleanup error would trade a real
 * result for a tidiness rule.
 */
export async function discardRecording(
	recording: MicrophoneRecording,
): Promise<void> {
	try {
		const { File } = await import("expo-file-system");
		const file = new File(recording.uri);
		if (file.exists) file.delete();
	} catch {
		/* See above: cleanup never fails the caller. */
	}
}

/**
 * The `audio` part `POST /api/transcribe` uploads, to be handed to
 * `endpoints.transcribe`.
 *
 * The recording cannot travel as React Native's `{ uri, name, type }`
 * descriptor: SDK 57's global `fetch` is `expo/fetch`, whose multipart encoder
 * reads a string, a `Blob` or anything with `bytes()`, and refuses the
 * descriptor with "Unsupported FormDataPart implementation" before a request
 * leaves. Every dictation then looked like a relay failure. So the file is read
 * here and handed over as bytes — the shape the encoder does read.
 *
 * Lazy, like `discardRecording`, and for the same two reasons: the SDK import
 * costs nothing until an upload runs, and a Node test never loads it. A read
 * failure PROPAGATES, unlike the discard's swallow: an unreadable recording is
 * an upload that failed, and the caller owes the reader the retry sentence
 * rather than a silent drop.
 */
export async function recordingUploadPart(
	recording: MicrophoneRecording,
): Promise<TranscribeAudioBytesPart> {
	const { File } = await import("expo-file-system");
	/* Constructed now, read on demand: `File` only holds the URI, and the encoder
	 * asks for `bytes()` once, on the upload's own turn. */
	const file = new File(recording.uri);
	return {
		name: recording.name,
		type: recording.mimeType,
		bytes: () => file.bytes(),
	};
}

/**
 * The recording file's bytes, for `readTake` (`stt/dictate.ts`).
 *
 * Lazy for the reasons `recordingUploadPart` is (the SDK import costs nothing
 * until a take is read, and a Node test never loads it). A read failure
 * PROPAGATES: the caller treats an unreadable file as a take that cannot be
 * sent, and deletes it regardless.
 */
export async function readRecordingBytes(
	recording: MicrophoneRecording,
): Promise<Uint8Array> {
	const { File } = await import("expo-file-system");
	return new File(recording.uri).bytes();
}

/** The extension, with its dot, of a file URI path. */
export function extensionOf(uri: string): string {
	const withoutQuery = uri.split(URI_QUERY)[0] ?? uri;
	const lastSegment = withoutQuery.split("/").pop() ?? "";
	const dot = lastSegment.lastIndexOf(".");
	return dot === -1 ? "" : lastSegment.slice(dot);
}

/** The multipart filename for a recording URI. */
export function fileNameOf(uri: string): string {
	const withoutQuery = uri.split(URI_QUERY)[0] ?? uri;
	const lastSegment = withoutQuery.split("/").pop() ?? "";
	return lastSegment === "" ? "recording.m4a" : lastSegment;
}
