/**
 * Session projection and stream utilities. The projection store outlives screen
 * mounts; route admission belongs exclusively to the connection provider/store.
 */

import { Platform } from "react-native";
import type { SessionProjection, TranscriptEntry } from "@/contracts";
import {
	type ErrorSurface,
	isRelayMissing,
	type RelayEndpoints,
	RelayError,
	type StreamState,
	type StreamStatus,
} from "@/relay";
import { createProjectionStore } from "@/state";

/** The app's projection store: one instance, because a second would hold a second
 *  answer to "what is the current frame". */
export const sessions = createProjectionStore();

/* --------------------------------------------------------------- stream state */

/** What the stream is doing, plus whether a reconnect has outlived its deadline.
 *  Snapshot age (`lastFrameAt`) lives on the projection entry and ticks inside
 *  the isolated `SessionAgeLabel` leaf rather than driving 1 Hz screen-wide
 *  state updates here. */
export interface StreamFacts {
	state: StreamState;
	lastEnd: StreamStatus["lastEnd"];
	/** A reconnect opened, no snapshot landed, and the deadline has passed. */
	overdue: boolean;
	/** A transport error ended an open since the last accepted frame. STICKY
	 *  until a frame lands — unlike `lastEnd`, which the reopen's `connecting`
	 *  status overwrites before anything has arrived. The header's dot reads it
	 *  (`healthLink`): the relay's own rule is "connected: false on any outage,
	 *  until a fresh frame", and a dot that turned green again on the reopen
	 *  ATTEMPT would promise a link nothing has proven (UX round 1, U4). */
	droppedSinceFrame: boolean;
}

export const INITIAL_STREAM_FACTS: StreamFacts = {
	state: "idle",
	lastEnd: undefined,
	overdue: false,
	droppedSinceFrame: false,
};

/* ------------------------------------------------------------- image loading */

/** The file extension for an attachment's mime type; `img` when the relay
 *  carried none or one this build does not know. The decoder sniffs the bytes
 *  (`expo-image` on native), so the extension only has to be stable — it is
 *  part of the cache file's NAME, which is what a later open looks up. */
export const imageExtension = (mimeType: string | null): string => {
	switch ((mimeType ?? "").split(";")[0]?.trim().toLowerCase()) {
		case "image/png":
			return "png";
		case "image/jpeg":
		case "image/jpg":
			return "jpg";
		case "image/gif":
			return "gif";
		case "image/webp":
			return "webp";
		case "image/heic":
		case "image/heif":
			return "heic";
		default:
			return "img";
	}
};

/** Every extension `loadAttachments` may have cached under, for the lookup
 *  before the fetch (the name is mime-derived and the mime is only known
 *  after one). A stat per name on a cold cache, never a network read. */
const IMAGE_CACHE_EXTENSIONS = [
	"jpg",
	"png",
	"webp",
	"gif",
	"heic",
	"img",
] as const;

/** A cache file's stem for one attachment. Ids are relay-minted and normally
 *  filename-safe already; anything else is dropped rather than escaped so a
 *  hostile or merely odd id can never name a path outside the directory. The
 *  stem is ids only — no host, URL or credential is in scope here to leak. */
const imageCacheStem = (
	sessionId: string,
	entryId: string,
	index: number,
): string =>
	[sessionId, entryId, String(index)]
		.map((part) => part.replace(/[^a-zA-Z0-9_-]/g, ""))
		.join("-");

/**
 * Where `loadAttachments` keeps bytes between opens. Injected so the native
 * arm — a real filesystem on a device — is assertable in Node; the default is
 * `expo-file-system`'s cache directory.
 */
export type ImageFileStore = {
	/** The URI of a cached file with bytes for this stem, or `null`. */
	find: (stem: string) => Promise<string | null>;
	/** Write the bytes and answer the file's URI. */
	write: (
		stem: string,
		extension: string,
		bytes: Uint8Array,
	) => Promise<string>;
};

const expoImageFileStore: ImageFileStore = {
	find: async (stem) => {
		const { Directory, File, Paths } = await import("expo-file-system");
		const directory = new Directory(Paths.cache, "lo-image");
		if (!directory.exists) return null;
		for (const extension of IMAGE_CACHE_EXTENSIONS) {
			const file = new File(directory, `${stem}.${extension}`);
			// A zero-byte file is an interrupted write: refetch, never decode it.
			if (file.exists && file.size > 0) return file.uri;
		}
		return null;
	},
	write: async (stem, extension, bytes) => {
		const { Directory, File, Paths } = await import("expo-file-system");
		const directory = new Directory(Paths.cache, "lo-image");
		if (!directory.exists) directory.create({ intermediates: true });
		const file = new File(directory, `${stem}.${extension}`);
		// `write` refuses a missing path rather than creating it (the video
		// cache's own note below).
		if (!file.exists) file.create({ intermediates: true });
		file.write(bytes);
		return file.uri;
	},
};

/**
 * One attachment as a source an image view opens, or `null` when the relay no
 * longer has it.
 *
 * NOT A DATA URI ANY MORE (performance audit P1). This used to base64-encode
 * the whole attachment on the JS thread with a per-byte string append — 141 ms
 * blocked for a 3 MB photo measured in Node, slower on Hermes — and hand the
 * multi-megabyte string across the bridge to core `Image`, for every mount.
 * It follows `loadVideoSource`'s posture instead: on native the bytes are
 * written once to a file under the OS cache directory and the view opens the
 * `file://` URI, so decoding and downsampling happen off the JS thread and a
 * later open — a remount, a relaunch — finds the file and makes NO request; on
 * web they become a Blob object URL (`expo-file-system` is not a filesystem
 * there), which the transcript's image cache holds and revokes.
 *
 * THE REQUEST IS STILL THE RELAY CLIENT'S. The bytes come through
 * `endpoints.image`, i.e. the same authenticated, route-aware transport every
 * other call uses. Handing a URL plus an `Authorization` header to the image
 * view would have skipped the encode too, but it would put the credential in a
 * second HTTP stack with its own disk cache keyed by URL, outside the client's
 * route admission and redaction. Nothing here sees a token, and the cache
 * file's name is ids only.
 *
 * The route requires a LIVE generation: a previous conversation's attachment
 * answers `404 no such image`, which is a normal answer for an old transcript
 * and so resolves to `null` rather than throwing — the caller renders "no
 * longer available" for it.
 */
export const loadAttachments = async (
	endpoints: RelayEndpoints,
	sessionId: string,
	entryId: string,
	index: number,
	/** Test seam: the platform and the file store. Production passes neither. */
	env: { platform?: string; files?: ImageFileStore } = {},
): Promise<string | null> => {
	const native = (env.platform ?? Platform.OS) !== "web";
	const files = env.files ?? expoImageFileStore;
	const stem = imageCacheStem(sessionId, entryId, index);
	try {
		if (native) {
			const cached = await files.find(stem);
			if (cached !== null) return cached;
		}
		const { bytes, mimeType } = await endpoints.image(
			sessionId,
			entryId,
			index,
		);
		if (!native) {
			return URL.createObjectURL(
				new Blob([bytes as BlobPart], { type: mimeType ?? "image/png" }),
			);
		}
		return await files.write(stem, imageExtension(mimeType), bytes);
	} catch (error) {
		/* Only the relay's OWN `no such image` 404 is proof the bytes are gone.
		 *  The edge and the gateway answer `404` for "not a tunnel" too, and reading
		 *  that as absence would tell the reader a live attachment vanished when the
		 *  real problem is that the host was never reached — so anything else, the
		 *  unknown-tunnel 404 included, rethrows as a failure to reach the host. */
		if (isRelayMissing(error)) return null;
		throw error;
	}
};

/**
 * Base64 of a byte array, without `Buffer` (which does not exist on native).
 *
 * NOT on the transcript image path any more (`loadAttachments` hands the view a
 * file or a Blob URL): what is left is small, one-off payloads — an avatar, a
 * profile picture, a supplement's inline image.
 *
 * Written out rather than encoded with a spreading `String.fromCharCode(...bytes)`,
 * which overflows the call stack on exactly the payload this serves — a phone
 * photo is megabytes — in the one code path whose whole job is not to lose the
 * reader's attachment.
 */
export const toBase64 = (bytes: Uint8Array): string => {
	const alphabet =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	let out = "";
	for (let i = 0; i < bytes.length; i += 3) {
		const a = bytes[i] ?? 0;
		const b = bytes[i + 1];
		const c = bytes[i + 2];
		out += alphabet[a >> 2] ?? "";
		out += alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)] ?? "";
		out +=
			b === undefined
				? "="
				: (alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)] ?? "");
		out += c === undefined ? "=" : (alphabet[c & 63] ?? "");
	}
	return out;
};

/* ------------------------------------------------------------- video loading */

/** The file extension for a video artifact's stored mime type; `mp4` when the
 *  relay carried none or one this build does not know — the design's clips are
 *  mp4, and the player sniffs the bytes regardless. */
export const videoExtension = (mimeType: string | null): string => {
	switch ((mimeType ?? "").split(";")[0]?.trim().toLowerCase()) {
		case "video/quicktime":
			return "mov";
		case "video/webm":
			return "webm";
		default:
			return "mp4";
	}
};

/**
 * A video artifact's bytes, cached into something the player can open.
 *
 * One function, two platforms, ONE contract (`string` = a playable source;
 * `null` = the bytes are gone): on native the bytes are written to a cache
 * file under `Paths.cache` (the OS reclaims it — the STT recording's own
 * posture) so `expo-video` opens a `file://` URI; on web they become a Blob
 * object URL, which is how a browser hands fetched bytes to a `<video>` and
 * the one place `expo-file-system`'s web build is not a filesystem at all.
 *
 * Classification mirrors `loadAttachments`: only the relay's OWN 404 is proof
 * of absence; anything else rethrows as "the host was not reached", so a
 * dropped tunnel is never painted as a vanished artifact. A cache file that
 * already exists with bytes is REUSED without a fetch — reopening the same
 * artifact (the FlatList remount caveat's second visit) costs no request —
 * and a zero-byte file (an interrupted write) is refetched rather than
 * played. The web object URL is the CALLER's to revoke when it is done with
 * it; the native cache file is deliberately not deleted (the cache directory
 * is the OS's to reclaim, and the next open is then free).
 */
export const loadVideoSource = async (
	endpoints: RelayEndpoints,
	sessionId: string,
	entryId: string,
	index: number,
): Promise<string | null> => {
	try {
		if (Platform.OS !== "web") {
			const cached = await cachedVideoFile(entryId, index);
			if (cached !== null) return cached;
		}
		const { bytes, mimeType } = await endpoints.video(
			sessionId,
			entryId,
			index,
		);
		if (Platform.OS === "web") {
			return URL.createObjectURL(
				new Blob([bytes as BlobPart], { type: mimeType ?? "video/mp4" }),
			);
		}
		const { Directory, File, Paths } = await import("expo-file-system");
		const directory = new Directory(Paths.cache, "lo-video");
		if (!directory.exists) directory.create({ intermediates: true });
		const file = new File(
			directory,
			`${entryId}-${index}.${videoExtension(mimeType)}`,
		);
		// `write` needs a file that exists; the new API refuses a write to a
		// missing path rather than creating it (device-storage's own note).
		if (!file.exists) file.create({ intermediates: true });
		file.write(bytes);
		return file.uri;
	} catch (error) {
		if (isRelayMissing(error)) return null;
		throw error;
	}
};

/** The file extension for a supplement sound's mime type; `mp3` when unknown —
 *  the players sniff the bytes, the extension only has to be plausible. */
export const audioExtension = (mimeType: string | null): string => {
	switch ((mimeType ?? "").split(";")[0]?.trim().toLowerCase()) {
		case "audio/wav":
		case "audio/x-wav":
		case "audio/wave":
			return "wav";
		case "audio/ogg":
			return "ogg";
		case "audio/mp4":
		case "audio/aac":
		case "audio/x-m4a":
			return "m4a";
		case "audio/flac":
			return "flac";
		default:
			return "mp3";
	}
};

/**
 * Fetched media bytes → a source a player opens, the posture `loadVideoSource`
 * established: a Blob object URL on web (the CALLER revokes it), a cache file
 * on native (the OS reclaims it). `key` must already be filename-safe (a
 * digest, or a job id plus an index). Used by the highlights block, whose
 * sounds and written videos arrive by digest or by row index rather than by a
 * transcript entry, so `loadVideoSource`'s entry-keyed cache cannot name them.
 */
export const playableSource = async (
	bytes: Uint8Array,
	mimeType: string,
	key: string,
	extension: string,
): Promise<string> => {
	if (Platform.OS === "web") {
		return URL.createObjectURL(
			new Blob([bytes as BlobPart], { type: mimeType }),
		);
	}
	const { Directory, File, Paths } = await import("expo-file-system");
	const directory = new Directory(Paths.cache, "lo-supplement");
	if (!directory.exists) directory.create({ intermediates: true });
	const file = new File(
		directory,
		`${key.replace(/[^a-zA-Z0-9_-]/g, "")}.${extension}`,
	);
	if (!file.exists) file.create({ intermediates: true });
	file.write(bytes);
	return file.uri;
};

/** Every extension `loadVideoSource` may have cached under (the mime-derived
 *  name, so a lookup before the fetch must try each known one — the cost is a
 *  stat call on a fresh cache and one on a warm one, never a network read). */
const VIDEO_CACHE_EXTENSIONS = ["mp4", "mov", "webm"] as const;

/** The cached file for one artifact, if a previous open wrote one with bytes.
 *  A zero-byte file (an interrupted write) reads as no cache, so the artifact
 *  is refetched rather than played from a truncated file. */
const cachedVideoFile = async (
	entryId: string,
	index: number,
): Promise<string | null> => {
	const { Directory, File, Paths } = await import("expo-file-system");
	const directory = new Directory(Paths.cache, "lo-video");
	if (!directory.exists) return null;
	for (const extension of VIDEO_CACHE_EXTENSIONS) {
		const file = new File(directory, `${entryId}-${index}.${extension}`);
		if (file.exists && file.size > 0) return file.uri;
	}
	return null;
};

/* --------------------------------------------------------------- projections */

/**
 * A row's identity across the two folds: what says "this is the same row" when
 * the page and the live frame name it differently.
 *
 * TOOL ROWS ARE THE CASE. The relay folds the same journal twice — the durable
 * fold behind `/history` mints a tool row `<message.id>:<call.id>`, while the
 * live projection fold mints the same call `tc-<tool_call_id>`
 * (`local_operator/mobile/projection.py`, `_tool_row`). Both copies carry
 * `tool_call_id`, and the call it names is the row; the id is a label minted by
 * whichever fold produced it, and the two folds disagree exactly here. Measured
 * on the repository's own recorded pair (`fixtures/relay/sse/
 * sse-projection-live-idle.json` + `fixtures/relay/http/history-ok.json`, the
 * two files `src/testing/fixture-relay.ts` serves for one session):
 *
 *   PAGE  tool 66ae3bcaa2194753b7e24ef2b69e53ca:call_mock_bash  tc=call_mock_bash
 *   FRAME tool tc-call_mock_bash                                 tc=call_mock_bash
 *
 * Matching those by id alone rendered the call twice (review BLOCKER-1). A
 * tool row with no `tool_call_id` falls back to its id, which is what the
 * durable fold emits for a row that never started a call.
 *
 * NOTHING ELSE TAKES THIS PATH. Every other kind's id is minted from the
 * journal entry itself, so the two folds agree and the id is the identity.
 * The prefix keeps the two namespaces from ever colliding should an id
 * literally read `tool-call:<something>`.
 */
export const rowIdentity = (row: TranscriptEntry): string =>
	row.kind === "tool" && row.tool_call_id !== ""
		? `tool-call:${row.tool_call_id}`
		: row.id;

/** What the transcript should render, plus the one fact the merge is the only
 *  place that can know. */
export interface TranscriptMerge {
	rows: TranscriptEntry[];
	/** True when the held rows have a HOLE under the page: a row exists below
	 *  the page's oldest row that the page did not supply (the relay's pinned
	 *  opener — the only such row in practice), or `rows` is two windows that
	 *  share no row at all. Either way the rows between them are held by
	 *  nobody, which is what `olderThanLoaded` needs to know and cannot see
	 *  from the ids alone. */
	holeBelowPage: boolean;
}

/** A fork point belongs to the journal entry, independent of which copy
 * wins for text. Keep positive evidence on that same user occurrence when
 * a sparse frame or page omits it, never across a kind change or explicit false. */
export const retainForkPoint = (
	winner: TranscriptEntry,
	other: TranscriptEntry | undefined,
): TranscriptEntry =>
	winner.kind === "user" &&
	winner.fork_point === undefined &&
	other?.fork_point === true &&
	other.kind === "user" &&
	other.id === winner.id
		? { ...winner, fork_point: true }
		: winner;

/**
 * A shared row's two copies: which one the reader sees.
 *
 * THE FRAME IS THE LIVE AUTHORITY, with one exception the wire names itself. The
 * relay's frame-size fallback (`cap_projection_frame`, the last tier of
 * `local_operator/mobile/projection.py`) truncates a row's `text` to fit the
 * frame and marks it `text_complete: false` — measured against a real session,
 * a 3012-character answer reaches the phone as its first 199 characters plus
 * `…`. That row is not a preview the reader can open: no screen reads
 * `text_complete` for display, so a frame copy that replaced a complete page
 * copy left the reader looking at a shortened answer the device already held in
 * full, with nothing saying it had been cut (the page read is never text-capped).
 *
 * So the page's copy wins when the frame's is marked incomplete AND the page's
 * is complete AND longer — exactly the shape of "the frame truncated text the
 * page has whole". Every other case keeps the frame's copy, the streaming tail
 * included: a row still being written is incomplete too, and its growing text is
 * longer than the page's older copy, so the live version stays the one rendered.
 */
const heldRow = (
	page: TranscriptEntry,
	frame: TranscriptEntry | undefined,
): TranscriptEntry => {
	if (frame === undefined) return page;
	if (
		!frame.text_complete &&
		page.text_complete &&
		page.text.length > frame.text.length
	) {
		// The frame's other fields stay: it is the live row, and only its text was
		// cut. The text is the page's, so the row is complete again.
		return retainForkPoint(
			{ ...frame, text: page.text, text_complete: true },
			page,
		);
	}
	return retainForkPoint(frame, page);
};

/**
 * The rows to render: ONE list, from the first paint, out of the two sources
 * the screen holds.
 *
 * WHY THIS IS A MERGE AND NOT A SWAP. This used to return the projection whole
 * as soon as it had any rows, discarding the page — so the open painted the
 * page's rows and then replaced them with the projection's different window (a
 * different tail cut, the opener pinned at the head, live rows), which moved
 * every row, re-ran condensation over a different head, and remounted the lot.
 * The two windows are not alternatives: both are TAILS of one append-only
 * conversation, so their union is the honest answer, and the page's rows stay
 * held while the live frame slides its own window on top.
 *
 * HOW THE ORDER IS DECIDED, without a timestamp. The page is the spine (it is
 * the older, already-settled read). The projection's rows that the page also
 * carries are the same rows — the projection's copy wins, because the frame is
 * the live authority and is what the reader is currently watching. A projection
 * row the page does NOT carry follows the last row the page does carry, which
 * places the pinned opener (older than everything, so it precedes them all) at
 * the head and a row appended while the page was in flight at the tail. That is
 * exact for an append-only log — the only order the wire can produce — and it
 * needs no clock, which is what the wire does not carry.
 *
 * ROWS ARE MATCHED BY IDENTITY AND POSITION, not by a raw id. The wire's ids are
 * the transcript's identity and the list keys rows by them, but the two folds
 * disagree about a tool row's id (`rowIdentity` below) and a row id is not
 * guaranteed unique on the wire at all (the harness's own synthetic `rich-rows`
 * fixture stamps every row `m-1`, and it is the capture matrix's case for fenced
 * rows). So the page's rows are indexed by identity AND ORDER — the n-th page
 * row with an identity matches the n-th frame row with it — which pairs the two
 * folds' copies of one call and is total for any id sequence it is handed,
 * however many times an id appears.
 *
 * The result is bounded by the two windows (`history` + projection rows, so
 * about twice the page) and NEVER reorders or drops a row that is already on
 * screen, which is what keeps a row from remounting when the frame lands.
 */
export const mergeTranscript = (
	projection: SessionProjection | null,
	history: readonly TranscriptEntry[],
): TranscriptMerge => {
	const frame = projection?.transcript ?? [];
	// A seed frame with no rows is the reopened-session shape: the page IS the
	// conversation on this device. And with no page yet the frame is all there is.
	if (frame.length === 0) return { rows: [...history], holeBelowPage: false };
	if (history.length === 0) return { rows: [...frame], holeBelowPage: false };

	/** The page's indices for each identity, in order, consumed as the frame is
	 *  walked: the n-th frame row with an identity claims the n-th page row with
	 *  it. */
	const pageSlots = new Map<string, number[]>();
	history.forEach((row, at) => {
		const key = rowIdentity(row);
		const slots = pageSlots.get(key);
		if (slots === undefined) pageSlots.set(key, [at]);
		else slots.push(at);
	});
	/** The projection's copy of a shared row, by PAGE INDEX: the live authority. */
	const live = new Map<number, TranscriptEntry>();
	/** Rows the page does not carry, keyed by the page index they follow — `-1` for
	 *  the head, where the pinned opener lands. */
	const insertedAfter = new Map<number, TranscriptEntry[]>();
	let anchor = -1;
	for (const row of frame) {
		const claimed = pageSlots.get(rowIdentity(row))?.shift();
		if (claimed !== undefined) {
			live.set(claimed, row);
			// The HIGHEST page index claimed so far, not the latest: a held row the
			// frame has moved must not pull the rows after it upward. Held rows keep
			// their screen slot, so when the frame orders two held rows differently
			// from the screen, anchoring on the last one claimed dropped the frame's
			// next new rows BETWEEN the moved row and the rows shown after it — the
			// reply landing above a steer `adoptPageOrder` had just seated in
			// journal order, while the next live frame still painted it at send
			// time. The same rule unblocks the core follow-up that moves a
			// delivered steer from its send-time slot to its journal position in the
			// live frame (probe: job b653d62f56e1): without it every reply after the
			// move landed above the work already shown below the steer. Every new
			// row follows every held row the frame showed before it, which is the
			// append-only reading of a frame that disagrees with the screen.
			anchor = Math.max(anchor, claimed);
			continue;
		}
		const bucket = insertedAfter.get(anchor);
		if (bucket === undefined) insertedAfter.set(anchor, [row]);
		else bucket.push(row);
	}

	/* NO ROW IN COMMON: the two windows have moved past each other, and the frame
	 * is the NEWER one. Which is provable from the wire rather than assumed: both
	 * are tails of one append-only fold, and the frame is built when the stream
	 * opens (after the page read started). If the page were the newer of the two it
	 * would carry every row the frame has that is newer than its own oldest row —
	 * it is the newest pageful — so the absence of ANY shared row means the frame's
	 * rows were appended after the page's last row. Appending them keeps the tail
	 * the newest row, which is the only end the reader is looking at. (A frame that
	 * is instead a stale projection held through a reconnect is the one shape this
	 * does not order — and it is also the shape today paints whole, so this is no
	 * regression on it.)
	 *
	 * The hole is CLAIMED here, one window down: whatever sits between the page's
	 * last row and the frame's first is held by nobody, which is the same fact the
	 * pinned opener states below the page and the same reason the find caveat
	 * fires — silence is a claim, and this shape cannot back it. */
	if (live.size === 0) {
		return { rows: [...history, ...frame], holeBelowPage: true };
	}

	const rows: TranscriptEntry[] = [];
	// A frame row before every shared row is older than the page's oldest — and
	// the page proves the rows between them are not held at all.
	const head = insertedAfter.get(-1);
	if (head !== undefined) rows.push(...head);
	history.forEach((row, at) => {
		rows.push(heldRow(row, live.get(at)));
		const after = insertedAfter.get(at);
		if (after !== undefined) rows.push(...after);
	});
	return { rows, holeBelowPage: head !== undefined };
};

/**
 * Whether the conversation demonstrably runs deeper than the rows this device
 * holds — the honest gate for the find sheet's "older messages aren't
 * searched" caveat.
 *
 * SILENCE IS THE CLAIM — "this is everything" — so the gate fires unless a
 * successful page read backs the quiet. Four facts, any one fires:
 *
 *   1. THE READ DID NOT SUCCEED (`read`). A history read that failed, or that
 *      has not settled at all, leaves the device unable to tell a whole
 *      conversation from the relay's capped window (`_cap_tail`: ≤80 rows of
 *      a journal that may run to hundreds) — the shape a cold open past the
 *      cap lands in when its first read fails and no slide is ever watched
 *      (reviewer MAJOR-2 residual / QA Q63-7). Only `"ok"` may back the
 *      silence; every other outcome fires. The founding rule — a claim is
 *      made only when it can be backed — now also binds the claim that
 *      SILENCE makes.
 *   2. A PAGE ROW IS NO LONGER HELD. The conversation only appends and the
 *      window only drops its oldest rows, so a row the last successful page
 *      read carried that is absent from `entries` is a row that exists
 *      conversation-side and cannot be searched. This is what makes the
 *      grow-in-place sequence visible: the page fetched at mount said
 *      `has_more: false` (the conversation WAS complete), the window slid
 *      anyway, and the held page's own rows are the witness — no refetch
 *      needed.
 *   3. `hasMore` WITH NOTHING HELD PAST THE PAGE. The page proves rows older
 *      than its oldest exist, and the held rows do not reach them: the page's
 *      oldest row sits at the head of `entries` (or, subsumed by 2, is not
 *      held at all). This is the reopened-conversation shape (the device holds
 *      one incomplete history page and nothing older).
 *   4. THE WINDOW WAS OBSERVED TO SLIDE (`slid`). The screen watched a held
 *      row leave between two frames, which needs no page at all — the frames
 *      themselves are the proof. Sticky by nature: a dropped row never
 *      re-enters the window, so once true it stays true for the session.
 *
 * THE COMPARISON STAYS EXACT UNDER THE RELAY'S OWN SHAPES, both the page and
 * the projection being contiguous TAILS of one append-only conversation: the
 * projection is `_cap_tail`'s pinned opener + newest ≤79 rows, the page is the
 * newest `limit`, so "held extends past the page" is exactly "the page's
 * oldest row heads `entries`": it is not held at all (`-1`: nothing older can
 * be — case 2), the oldest thing held (`0`: nothing older is), or sits below
 * older rows (don't claim).
 */
export const olderThanLoaded = (input: {
	hasMore: boolean;
	/** The last settled read of the page: `"ok"` (the page facts below are
	 *  current), `"failed"` (the attempt came back with nothing), or
	 *  `"unknown"` (no attempt has settled — in flight, or no endpoints to
	 *  read from). Only `"ok"` can back the silence; the others cannot know
	 *  whether older rows exist, so they fire (the capped-window shape above). */
	read: "ok" | "failed" | "unknown";
	/** The rows the last successful page read returned, oldest first — `[]`
	 *  when no page arrived; whether that reads as completeness is the `read`
	 *  fact's call, never the empty array's. */
	page: readonly TranscriptEntry[];
	entries: readonly TranscriptEntry[];
	/** Whether the screen has watched a held row leave the window. The frames
	 *  only append or slide, so a row that left exists conversation-side. */
	slid: boolean;
	/** Whether the held rows carry a row older than the page's oldest that the
	 *  page did not supply — `mergeTranscript`'s `disjointBelow`, which is the
	 *  pinned opener on a capped frame. The rows BETWEEN that row and the page's
	 *  oldest are held by nobody, so the conversation demonstrably runs deeper
	 *  than this device can search and the caveat must fire. It is a separate
	 *  fact rather than something the id walk below could see: that walk asks
	 *  whether anything is held BELOW the page, and it cannot tell a contiguous
	 *  older run (a second page's rows — searchable) from one pinned row with a
	 *  hole under it (not searchable). */
	holeBelowPage: boolean;
}): boolean => {
	if (input.slid) return true;
	if (input.read !== "ok") return true;
	if (input.page.length === 0) return false;
	const held = new Set(input.entries.map((entry) => entry.id));
	if (input.page.some((row) => !held.has(row.id))) return true;
	if (!input.hasMore) return false;
	if (input.holeBelowPage) return true;
	return (
		input.entries.findIndex((entry) => entry.id === input.page[0]?.id) === 0
	);
};

/** The failure's own surface, or `null`. Used to hand a refusal to the state
 *  derivation without re-deriving anything from a status code. */
export const surfaceOf = (error: unknown): ErrorSurface | null =>
	error instanceof RelayError ? error.surface : null;

/* ------------------------------------------------------------- connectivity */

/**
 * Whether the device has a network route, or `null` when it cannot be known.
 *
 * `null` is a real answer and not a placeholder: `C4` says "Offline. Messages will
 * send when you're back." and painting that over a request that merely failed
 * would be a claim about the reader's network this app cannot back up. Native
 * needs a connectivity package for a route signal (`@react-native-community/
 * netinfo` or `expo-network`), and neither is installed; until one is, native
 * reports unknown and a failure surfaces as its own state (`C2`/`C3`/`C6`), which
 * is the honest reading. The web build has the signal for free.
 */
export const deviceOnline = (): boolean | null => {
	const navigatorLike = globalThis.navigator;
	if (!navigatorLike || typeof navigatorLike.onLine !== "boolean") return null;
	return navigatorLike.onLine;
};
