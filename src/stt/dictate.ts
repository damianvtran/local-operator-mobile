/**
 * The dictation flow, minus the platform and the screen: read a stopped recording
 * into memory, delete the file, and upload the bytes.
 *
 * **Retention.** RFC `docs/design/mobile-stt.md` §1 says "no streaming, no audio
 * kept after the request", and the design's hard requirement behind it is that the
 * phone must not become the retention point the daemon is not. Retrying a failed
 * transcription needs the take to outlive the request once, so the rule is stated
 * here as exactly this:
 *
 * - the FILE is deleted as soon as its bytes are read — before the upload, on every
 *   path including a failed read — so a recording never survives on disk past
 *   `readTake`, and no audio is ever written anywhere new;
 * - the in-memory copy is held ONLY after a retryable FAILED request, only until
 *   the reader retries, cancels, sends, dismisses, starts a new take or the
 *   hold's TTL passes (`HELD_TAKE_TTL_MS` in `dictation-machine.ts`), and never
 *   longer than that. After a success or a non-retryable refusal nothing is kept,
 *   as the RFC says.
 *
 * The second rule is the shared auth rule: a `401` is not this module's to
 * swallow. The relay transport classifies it as `relay-unauthorized` with
 * `envelope: "clear-all"` (the identity that owned the scoped storage is gone), so
 * it is re-thrown for the app's one 401 handler rather than rendered as a
 * transcription failure — and, like every other end of a take, it releases the
 * held bytes (the hook does; this module holds nothing). Every OTHER transport
 * failure means "no answer" and gets the design's retry sentence, retryable.
 *
 * No React, no network.
 */

import { isRelayError } from "@/relay";
import type { TranscribeAudioBytesPart } from "@/relay/endpoints";
import type { MicrophoneRecording } from "@/stt/recorder";
import {
	failure,
	STT_COPY,
	type TranscribeOutcome,
	transcribeOutcome,
} from "@/stt/transcribe";

/** The raw answer the endpoint hands back, before it is read. */
export interface TranscribeWireResult {
	status: number;
	/** The response body text. */
	text: string;
}

/** One recorded take, in memory: what the upload sends and what a retry re-sends. */
export interface Take {
	name: string;
	mimeType: string;
	bytes: Uint8Array;
}

export interface ReadTakeDeps {
	/** Reads the recording file's bytes. May reject. */
	read: (recording: MicrophoneRecording) => Promise<Uint8Array>;
	/** Deletes the local file. Injecting it keeps this module free of the native
	 *  filesystem and lets a test assert the discard and its order. */
	discard: (recording: MicrophoneRecording) => Promise<void>;
}

/**
 * Reads a stopped recording into memory and deletes the file, whatever the read
 * did. `null` is an unreadable file: there is nothing to upload and nothing to
 * retry, and the file is gone all the same.
 */
export async function readTake(
	recording: MicrophoneRecording,
	deps: ReadTakeDeps,
): Promise<Take | null> {
	let bytes: Uint8Array | null = null;
	try {
		bytes = await deps.read(recording);
	} catch {
		bytes = null;
	} finally {
		/* The retention rule, in the one place no arm can skip: the file ends here,
		 * before any upload exists to fail. */
		await deps.discard(recording);
	}
	return bytes === null
		? null
		: { name: recording.name, mimeType: recording.mimeType, bytes };
}

/** The multipart part for a take: the bytes shape `expo/fetch`'s encoder reads
 *  (`TranscribeAudioBytesPart`). Hands back the SAME array every call, so a retry
 *  re-sends the identical bytes and never touches a file. */
export const takeUploadPart = (take: Take): TranscribeAudioBytesPart => ({
	name: take.name,
	type: take.mimeType,
	bytes: async () => take.bytes,
});

export interface DictateDeps {
	/** Performs `POST /api/transcribe` and returns the raw status and body. */
	transcribe: (
		take: Take,
		options?: { signal?: AbortSignal },
	) => Promise<TranscribeWireResult>;
}

/**
 * Uploads one in-memory take and returns the outcome. It owns no file and holds
 * nothing: whether a failed take is kept for a retry is the caller's rule, read
 * from the outcome's `retryable`.
 *
 * A `401` (`envelope: "clear-all"`) is re-thrown; every other thrown failure is
 * the retry sentence, retryable.
 */
export async function dictate(
	take: Take,
	deps: DictateDeps,
	options?: { signal?: AbortSignal },
): Promise<TranscribeOutcome> {
	let wire: TranscribeWireResult;
	try {
		wire = await deps.transcribe(take, options);
	} catch (cause) {
		if (isRelayError(cause) && cause.envelope === "clear-all") throw cause;
		return failure(STT_COPY.retry, true);
	}
	return transcribeOutcome(wire.status, wire.text);
}
