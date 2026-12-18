/**
 * Turn supplements ("Highlights") on the phone — this surface's ONE mapping
 * place (turn-supplements memo §2.4/§2.7/§2.8/§2.11/§4.1/§4.2, lane N).
 *
 * It sits beside `imagegen`-shaped feature modules (this repo has no imagegen
 * one, so the parallel is `delivery.ts`: a wire vocabulary with exactly one
 * definition) for the same reason: the feature's whole vocabulary has one
 * definition per surface, so a wire rename or a copy change is an edit here and
 * no renderer changes. What lives here:
 *
 *   - the WIRE SHAPES the relay's projection carries (`local-operator`
 *     `mobile/types.py`'s sibling `supplements` map: `{anchor: beat}`, read
 *     defensively — a malformed entry is dropped, never guessed);
 *   - the FROZEN READER RULE (`supplementDisposition`), the port of the core
 *     contract's `reader_disposition` (`local_operator/supplements/contract.py`)
 *     and of the relay web's own port, so all four surfaces agree about the
 *     state machine, the stale-row rule and the "files do not wait for the
 *     generator" arms;
 *   - the DISPLAY COPY, byte-identical to the TUI's constants
 *     (`local_operator/tui/supplements.py`) and the other surfaces': one
 *     spelling per line, because the surfaces are reviewed against a shared
 *     copy table;
 *   - the paint-boundary string discipline (`displayText`, `fileSizeText`,
 *     `filesSummaryLine`, `moreText`, `sourceLine`) — the same functions the
 *     TUI, UI and relay web port, so all surfaces agree on what a display
 *     string is;
 *   - the frame MESSAGE WIRE shape (`acceptFrameMessage`), the theme reader
 *     (`supplementThemeFor`) and the mount budget (`frameBudgetPx`,
 *     `planComponentMounts`);
 *   - the NATIVE-ONLY SHIM (`nativeSupplementDocument`) — see below; it is the
 *     one deliberate divergence from the relay web's module, and BUILD.md
 *     names it as this lane's obligation;
 *   - the GROUND RULE (`supplementGroundDocument`) — one style inserted at
 *     mount so a live theme flip keeps the frame's ground a palette token
 *     instead of the platform's opaque default (design round 1, D1); both
 *     hosts compose it with their own mount form.
 *
 * WHAT IT MUST NOT DO. No component document is assembled or interpreted here;
 * documents arrive as `{html}` from the relay's own route and are mounted in a
 * sandboxed host. Nothing in this module executes frame content, reads file
 * bytes, or talks to the backend.
 *
 * THE TWO PHONE-SPECIFIC RULES this module states, because the relay file
 * cannot answer them:
 *
 * 1. THE FRAME DOCUMENT IS A TOP-LEVEL DOCUMENT on this surface. The relay
 *    mounts the same bytes in an `iframe`, where `parent` is the host page and
 *    `parent.postMessage` reaches it. A WebView has no parent browsing context
 *    (`window.parent === window`), so the prelude's outbound `parent.postMessage`
 *    disperses into the frame's own window and the host never sees it, and the
 *    host's `window.ReactNativeWebView` channel has no listener inside the
 *    document. `local_operator/supplements/prelude/BUILD.md` assigns the fix to
 *    this lane ("Lane N either injects a native-only shim at assembly time
 *    without touching this shared pair, or revisits the cap in its own PR"):
 *    the shared prelude pair has 46 gzip bytes of headroom, so the answer is
 *    `nativeSupplementDocument`, which injects ONE listener into the fetched
 *    document before the frame mounts. The shim only FORWARDS frames' own
 *    contract-tagged posts through the WebView's standard message channel; it
 *    grants the frame nothing, and the host→frame push still travels the
 *    document's own `window.postMessage` (see `supplement-webview.tsx`).
 *
 * 2. `jobLive` COMES FROM THE PROJECTION'S OWN PROCESS IDENTITY, like the
 *    relay: a disk rebuild stamps `pid = 0` (`mobile/daemon.py`
 *    `_durable_projection`), so a beat is live iff its state is a live-only
 *    word (`running`/`cancelling` are never journaled) OR the carrying
 *    projection has a non-zero pid. A cold open's `decided`/`queued` rows then
 *    render `Highlights cancelled · Retry` instead of spinning forever — the
 *    stale-row rule, exactly as the shared fixture pins it.
 */

import { t } from "@/i18n";
import type { ThemeName } from "@/ui/tokens.gen";
import { PALETTE } from "@/ui/tokens.gen";

/* ---------------------------------------------------------------------------
 * The frozen vocabulary (contract.py)
 * ------------------------------------------------------------------------- */

/** `error` value of a row cut by a newer user turn. It renders NOTHING (§2.8). */
export const SUPERSEDED_ERROR = "superseded";

/** `height_hint` is clamped by the validator at WRITE time (§2.4, round-1 R8);
 *  the reserved box, every `resize` and the block's own budget all operate on
 *  this one range. */
export const HEIGHT_HINT_MIN = 120;
export const HEIGHT_HINT_MAX = 480;

/** `more[]` disclosure bound (`contract.MORE_MAX`): the stored ≤ 20 paths. */
export const MORE_MAX = 20;

/** Components per job (`contract.MAX_COMPONENTS`), the aggregate budget's bound. */
export const MAX_COMPONENTS = 3;

/** The one-shot text bound for `supplement_steer` (`contract.STEER_TEXT_MAX_CHARS`). */
export const STEER_TEXT_MAX_CHARS = 500;

/* ---------------------------------------------------------------------------
 * Rows (the projection's sibling map, read defensively)
 * ------------------------------------------------------------------------- */

export type SupplementFile = {
	/** Original files[] position; filtering malformed rows must not readdress bytes. */
	wireIndex: number;
	/** Session-relative or `~/`-relative, NEVER absolute (memo S-R14). */
	path: string;
	name: string;
	kind: string;
	sizeBytes: number;
	mtime: number;
	why: string;
};

export type SupplementComponent = {
	/** The attachment digest the document route is addressed by. */
	attachment: string;
	/** The component's name for tooling and accessibility — never chrome. */
	title: string;
	source: string;
	mime: string;
	heightHint: number;
};

/**
 * One anchor's newest beat, as the relay's projection carries it (the live
 * `SupplementProgressEvent` fields and, on a cold open, the durable row — the
 * same keys, plus fields this surface does not read).
 */
export type SupplementBeat = {
	anchor: string;
	job: string;
	version: number;
	state: string;
	stage: string;
	elapsedS: number;
	files: SupplementFile[];
	filesMore: number;
	more: string[];
	components: SupplementComponent[];
	/** Generated AND written sounds — always painted outside every disclosure. */
	sounds: SupplementSound[];
	/** Sounds the row bound held back (`sounds_more`); 0 when the bound did not bite. */
	soundsMore: number;
	/** Deliverables the agent pinned or named that the producer refused. */
	withheld: SupplementWithheld[];
	/** Withheld entries beyond the row's ten-name cap (`withheld_more`). */
	withheldMore: number;
	error: string;
	dismissed: boolean;
};

/**
 * One sound the row carries (`contract.SupplementSound`). The digest addresses
 * the relay's `/sound?digest=` route, so a sound without a valid one could be
 * listed but never played — it is dropped, the rule `componentFrom` states.
 * `origin: "file"` marks a sound the turn WROTE to disk (highlights
 * deliverables); a generated sound carries no origin. Both render alike.
 */
export type SupplementSound = {
	attachment: string;
	mime: string;
	title: string;
	/** A hint only: the producer writes 0 when it could not measure. */
	durationS: number;
	/** Display path for a written sound (`~/`- or session-relative); "" otherwise. */
	path: string;
	origin: string;
	pinned: boolean;
};

/** Why a pinned or answer-named deliverable was not shown (the closed set the
 *  producer writes; an unknown word drops the entry rather than guessing copy). */
export type WithheldReason = "outside" | "sensitive" | "missing" | "too-large";

export type SupplementWithheld = { name: string; reason: WithheldReason };

/** A finite number from an untyped wire field, or `null`. */
function finiteNumber(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	return value;
}

/** One file callout, read field-by-field; a malformed entry is dropped, never guessed. */
function fileFrom(value: unknown, wireIndex: number): SupplementFile | null {
	if (!value || typeof value !== "object") return null;
	const file = value as Record<string, unknown>;
	const path = typeof file.path === "string" ? file.path : "";
	if (!path) return null;
	return {
		wireIndex,
		path,
		name: typeof file.name === "string" ? file.name : "",
		kind: typeof file.kind === "string" ? file.kind : "",
		sizeBytes: finiteNumber(file.size_bytes) ?? 0,
		mtime: finiteNumber(file.mtime) ?? 0,
		why: typeof file.why === "string" ? file.why : "",
	};
}

/** The `files[]` array, tolerated malformed as a whole (absent = empty). */
export function filesFrom(value: unknown): SupplementFile[] {
	if (!Array.isArray(value)) return [];
	return value
		.map((file, wireIndex) => fileFrom(file, wireIndex))
		.filter((file): file is SupplementFile => file !== null);
}

/** One component, read field-by-field; a malformed entry is dropped. */
function componentFrom(value: unknown): SupplementComponent | null {
	if (!value || typeof value !== "object") return null;
	const component = value as Record<string, unknown>;
	const attachment =
		typeof component.attachment === "string" ? component.attachment : "";
	if (!isDigest(attachment)) return null;
	return {
		attachment,
		title: typeof component.title === "string" ? component.title : "",
		source: typeof component.source === "string" ? component.source : "",
		mime: typeof component.mime === "string" ? component.mime : "",
		heightHint: finiteNumber(component.height_hint) ?? HEIGHT_HINT_MIN,
	};
}

/** The `components[]` array, tolerated malformed as a whole. */
export function componentsFrom(value: unknown): SupplementComponent[] {
	if (!Array.isArray(value)) return [];
	return value
		.map(componentFrom)
		.filter(
			(component): component is SupplementComponent => component !== null,
		);
}

/** One sound, read field-by-field; a malformed entry is dropped, never guessed. */
function soundFrom(value: unknown): SupplementSound | null {
	if (!value || typeof value !== "object") return null;
	const sound = value as Record<string, unknown>;
	const attachment =
		typeof sound.attachment === "string" ? sound.attachment : "";
	if (!isDigest(attachment)) return null;
	return {
		attachment,
		mime: typeof sound.mime === "string" ? sound.mime : "audio/mpeg",
		title: typeof sound.title === "string" ? sound.title : "",
		durationS: finiteNumber(sound.duration_s) ?? 0,
		path: typeof sound.path === "string" ? sound.path : "",
		origin: typeof sound.origin === "string" ? sound.origin : "",
		pinned: sound.pinned === true,
	};
}

/**
 * The `sounds[]` array, tolerated malformed as a whole (absent = empty).
 * NO CAP here, matching the relay web's reader: every sound the row carries
 * is an artifact in its own right, and the producer's `SOUNDS_MAX` bound is
 * disclosed through `sounds_more`, never by a reader-side head slice.
 */
export function soundsFrom(value: unknown): SupplementSound[] {
	if (!Array.isArray(value)) return [];
	return value
		.map(soundFrom)
		.filter((sound): sound is SupplementSound => sound !== null);
}

const WITHHELD_REASONS: ReadonlySet<string> = new Set([
	"outside",
	"sensitive",
	"missing",
	"too-large",
]);

/** The producer's cap on named withheld entries; the rest is `withheld_more`. */
export const WITHHELD_MAX = 10;

function withheldFrom(value: unknown): SupplementWithheld | null {
	if (!value || typeof value !== "object") return null;
	const entry = value as Record<string, unknown>;
	const name = typeof entry.name === "string" ? entry.name : "";
	const reason = typeof entry.reason === "string" ? entry.reason : "";
	if (!name || !WITHHELD_REASONS.has(reason)) return null;
	return { name, reason: reason as WithheldReason };
}

/** The `withheld[]` array: names only (the producer never sends paths), bounded
 *  at the producer's own cap so a malformed row cannot grow the line. */
export function withheldListFrom(value: unknown): SupplementWithheld[] {
	if (!Array.isArray(value)) return [];
	return value
		.map(withheldFrom)
		.filter((entry): entry is SupplementWithheld => entry !== null)
		.slice(0, WITHHELD_MAX);
}

/** A non-negative integer count field (`files_more`, `sounds_more`, …), or 0. */
function countField(value: unknown): number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0
		? value
		: 0;
}

/** A stored component's digest (`contract.DIGEST_PATTERN`). */
export const DIGEST_RE = /^[a-f0-9]{32}$/;

export function isDigest(value: unknown): value is string {
	return typeof value === "string" && DIGEST_RE.test(value);
}

/**
 * One beat, read field-by-field from the projection's map. `null` for anything
 * whose anchor is missing or whose state is not one of the eight frozen words —
 * an unknown state is not this build's to render, and guessing a disposition
 * for it would be a second state machine.
 */
export function beatFromWire(value: unknown): SupplementBeat | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, unknown>;
	const anchor = typeof raw.anchor === "string" ? raw.anchor : "";
	if (!anchor) return null;
	const state = typeof raw.state === "string" ? raw.state : "";
	if (!isRowState(state)) return null;
	const filesMore = countField(raw.files_more);
	const more = Array.isArray(raw.more)
		? raw.more
				.filter((item): item is string => typeof item === "string")
				.slice(0, MORE_MAX)
		: [];
	return {
		anchor,
		job: typeof raw.job === "string" ? raw.job : "",
		version:
			typeof raw.version === "number" && Number.isInteger(raw.version)
				? raw.version
				: 0,
		state,
		stage: typeof raw.stage === "string" ? raw.stage : "",
		elapsedS: finiteNumber(raw.elapsed_s) ?? 0,
		files: filesFrom(raw.files),
		filesMore,
		more,
		components: componentsFrom(raw.components),
		sounds: soundsFrom(raw.sounds),
		soundsMore: countField(raw.sounds_more),
		withheld: withheldListFrom(raw.withheld),
		withheldMore: countField(raw.withheld_more),
		error:
			typeof raw.error === "string"
				? raw.error.slice(0, ERROR_MSG_MAX_CHARS)
				: "",
		dismissed: raw.dismissed === true,
	};
}

/** No beats: the frozen empty map most frames answer with (see the reader
 *  below). */
export const NO_SUPPLEMENTS: Record<string, SupplementBeat> = Object.freeze({});

/**
 * The projection's whole sibling map, read defensively — the ONE reader the
 * session screen calls. Absent or malformed keys drop to nothing rather than a
 * guess, and a beat whose version ties the one held keeps the later read,
 * exactly as every surface's newest-wins rule does.
 *
 * An empty answer is `NO_SUPPLEMENTS` — one frozen map, not a fresh `{}` per
 * frame. Most frames carry no beats, and a new identity for "nothing" re-renders
 * every consumer that memoises on the map (the session screen's supplement
 * projection, and through it the transcript list's `renderItem`).
 */
export function supplementsFromWire(
	value: unknown,
): Record<string, SupplementBeat> {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return NO_SUPPLEMENTS;
	}
	const out: Record<string, SupplementBeat> = {};
	for (const [anchor, raw] of Object.entries(
		value as Record<string, unknown>,
	)) {
		const beat = beatFromWire(raw);
		if (!beat || beat.anchor !== anchor) continue;
		const held = out[anchor];
		if (!held || beat.version >= held.version) out[anchor] = beat;
	}
	// An empty map is the COMMON case (most frames carry no beats), and a fresh
	// `{}` per frame is a new identity for every consumer that memoises on it —
	// the session screen's supplement map, the list's `renderItem`. One frozen
	// empty answers the same question with one identity.
	return Object.keys(out).length === 0 ? NO_SUPPLEMENTS : out;
}

/**
 * Whether the job behind a beat is held by a LIVE runtime — the memo's
 * `job_live`, as this wire can express it (module header, rule 2).
 */
export function beatLive(beat: SupplementBeat, projectionPid: number): boolean {
	if (beat.state === "running" || beat.state === "cancelling") return true;
	return projectionPid > 0;
}

/* ---------------------------------------------------------------------------
 * The frozen reader rule
 * ------------------------------------------------------------------------- */

export type SupplementRowState =
	| "decided"
	| "queued"
	| "running"
	| "cancelling"
	| "done"
	| "failed"
	| "cancelled"
	| "skipped";

/** What a surface paints for the newest row of an anchor (`ReaderDisposition`). */
export type SupplementDisposition =
	| "preparing"
	| "files_preparing"
	| "block"
	| "cancelled_retry"
	| "files_cancelled_retry"
	| "failed_retry"
	| "files_failed_retry"
	| "nothing";

const WITH_FILES: Partial<
	Record<SupplementDisposition, SupplementDisposition>
> = {
	preparing: "files_preparing",
	cancelled_retry: "files_cancelled_retry",
	failed_retry: "files_failed_retry",
};

/**
 * How far along a state is, for "is this row newer than what we hold"
 * (`contract`/`tui.supplements.state_rank`): terminal arms tie, and an unknown
 * word reads as 0. The order is a READER fact, not a wire one.
 */
export function stateRank(state: unknown): number {
	switch (state) {
		case "decided":
			return 0;
		case "queued":
			return 1;
		case "running":
			return 2;
		case "cancelling":
			return 3;
		case "done":
		case "failed":
		case "cancelled":
		case "skipped":
			return 4;
		default:
			return 0;
	}
}

function isRowState(state: string): state is SupplementRowState {
	return (
		state === "decided" ||
		state === "queued" ||
		state === "running" ||
		state === "cancelling" ||
		state === "done" ||
		state === "failed" ||
		state === "cancelled" ||
		state === "skipped"
	);
}

/**
 * The frozen reader rule: what every surface must paint for one row.
 *
 * `jobLive` is `beatLive` above. A cold reader (cold open, reaped job) has no
 * live job, and then a non-terminal row renders as `cancelled · Retry` instead
 * of spinning forever. Precedence is the memo's: a superseded or dismissed row
 * renders nothing whatever its state; then the committed state decides; then a
 * non-`done` row that carries files paints them above its line (the decision
 * wrote them first so they need not wait, §2.4). A `done` row with nothing to
 * show renders nothing at all — the block never draws a header (2026-10-10
 * amendment).
 */
export function supplementDisposition(
	beat: SupplementBeat,
	jobLive: boolean,
): SupplementDisposition {
	const state = beat.state;
	if (
		beat.error === SUPERSEDED_ERROR ||
		beat.dismissed ||
		state === "skipped"
	) {
		return "nothing";
	}
	/* Sounds and the withheld notice are content (core `reader_disposition`
	   counts sounds; the highlights contract adds `withheld`): a row carrying
	   only a refused pin must still say so rather than render nothing. */
	const carried =
		beat.files.length > 0 || beat.sounds.length > 0 || beat.withheld.length > 0;
	if (state === "done") {
		return carried || beat.components.length ? "block" : "nothing";
	}
	let line: SupplementDisposition;
	if (state === "failed") line = "failed_retry";
	else if (state === "cancelled") line = "cancelled_retry";
	else if (
		state === "decided" ||
		state === "queued" ||
		state === "running" ||
		state === "cancelling"
	) {
		line = jobLive ? "preparing" : "cancelled_retry";
	} else return "nothing";
	return carried ? (WITH_FILES[line] ?? line) : line;
}

/* ---------------------------------------------------------------------------
 * Display copy and the paint boundary (ported from tui/supplements.py)
 * ------------------------------------------------------------------------- */

/** The loading line's fixed sentence (memo §2.8 copy table). */
export const COPY_PREPARING = "Preparing highlights…";
export const COPY_CANCELLED = "Highlights cancelled";
export const COPY_FAILED = "Couldn't prepare highlights";
/** The frame-level fallback (§2.8): shown in place of a frame that died or hung. */
export const COPY_FRAME_FALLBACK = "Couldn't render this graphic";
/** The two control labels of the action pair (D10). */
export const COPY_ADJUST = "Adjust…";
export const COPY_CANCEL = "Cancel";
/** The retry affordance the cancelled/failed/frame lines carry. */
export const COPY_RETRY = "Retry";
/** The disclosures' open-state words: `Show fewer` — the other half of the
 *  sibling surfaces' toggle grammar (`N more files` ⇄ `Show fewer`; the relay
 *  web and the desktop UI both ship it — UX review round 1, R6). The chevron
 *  still carries the state; this label carries the action. */
export const COPY_SHOW_FEWER = "Show fewer";

/** The three op leads, one spelling per act (the refusal hygiene every surface
 *  shares: the lead names what the reader attempted, then the relay's own
 *  sentence passes through unmodified). */
export const OP_LEAD = {
	cancel: "Could not cancel",
	steer: "Could not adjust",
	restart: "Could not retry",
} as const;

/**
 * The terminal control sequences, ported verbatim from the other surfaces'
 * `receipt-row-model.ts`/`receipt-row-model` ports (which port
 * `local_operator/ansi.py`'s `_CONTROL_RE`): every host-rendered string
 * (names, titles, paths, the "N more" line) is model-authored, and a file name
 * carrying an erase-display must not repaint the row it is painted on.
 */
/* The control characters ARE the input — this regex strips terminal control
   sequences (CSI/OSC/DCS) out of host-rendered strings, which is the same
   discipline the TUI and the other surfaces apply before painting a
   model-authored name. */
const CONTROL_SEQUENCES =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: see the comment above
	/(?:\u001b[\]PX^_]|[\u009d\u0090\u0098\u009e\u009f])(?:(?!\u0007|\u001b\\|\u009c)[\s\S])*(?:\u0007|\u001b\\|\u009c|$)|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|(?:\u001b\[|\u009b)[0-?]*[ -/]*$|\u001b[ -/]+[0-~]|\u001b[@-Z\\-_]|\u001b$|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Every Unicode `Cf` (format) character: `U+202E` (RTL override) reorders the
 *  glyphs around it and a zero-width joiner hides the seam in a spliced word,
 *  so the category is stripped beside the sequences above. */
const FORMAT_CHARACTERS = /\p{Cf}/gu;

/** Every run of whitespace, the display boundary's collapse. */
const WHITESPACE_RUN = /\s+/;

/** The trailing `.0` a one-decimal size drops (`4.0 KB` reads `4 KB`). */
const TRAILING_ZERO_DECIMAL = /\.0$/;

/**
 * One host-rendered string, safe to paint on one line (the TUI's
 * `display_text`): control sequences stripped, every whitespace run — newlines
 * included, which survive sequence stripping by design — collapsed to a single
 * space. Non-strings read as `""` so a malformed row paints nothing rather
 * than raising on a render path.
 */
export function displayText(value: unknown): string {
	if (typeof value !== "string") return "";
	return value
		.replace(CONTROL_SEQUENCES, "")
		.replace(FORMAT_CHARACTERS, "")
		.split(WHITESPACE_RUN)
		.filter(Boolean)
		.join(" ");
}

/** `2 files: report.md, bench.csv` — the files-only one-liner (memo §2.8). */
export function filesSummaryLine(names: readonly string[]): string {
	const count = names.length;
	const label = count === 1 ? "1 file" : `${count} files`;
	return `${label}: ${names.join(", ")}`;
}

/** The disclosure's words: `3 more files` (memo §2.8). */
export function moreText(count: number): string {
	const bounded = Math.max(0, Math.floor(count));
	return bounded === 1 ? "1 more file" : `${bounded} more files`;
}

/**
 * A byte count as the short column the file rows carry (`912 B` / `4.1 KB` /
 * `1.2 MB`): one decimal on the scaled units, a trailing `.0` dropped. A value
 * that is not a non-negative number reads as `""` — the column is simply
 * absent, never a wrong number.
 */
export function fileSizeText(sizeBytes: unknown): string {
	if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes)) return "";
	if (sizeBytes < 0) return "";
	if (sizeBytes < 1024) return `${Math.trunc(sizeBytes)} B`;
	const units: ReadonlyArray<readonly [string, number]> = [
		["KB", 1024],
		["MB", 1024 ** 2],
		["GB", 1024 ** 3],
	];
	for (const [unit, scale] of units) {
		if (sizeBytes < scale * 1024 || unit === "GB") {
			const value = sizeBytes / scale;
			const text = value.toFixed(1).replace(TRAILING_ZERO_DECIMAL, "");
			return `${text} ${unit}`;
		}
	}
	return "";
}

/** `(name, path, size)` for one callout row, each display-stripped. */
export function fileRowParts(file: SupplementFile): {
	name: string;
	path: string;
	size: string;
} {
	const name = displayText(file.name) || displayText(file.path);
	const rawPath = displayText(file.path);
	return {
		name,
		path: rawPath === name ? "" : rawPath,
		size: fileSizeText(file.sizeBytes),
	};
}

/**
 * One count clause, singular/plural: `1 file` / `2 files`, `1 graphic` /
 * `2 graphics`.
 */
export function countClause(count: number, noun: "file" | "graphic"): string {
	const bounded = Math.max(0, Math.floor(count));
	return bounded === 1 ? `1 ${noun}` : `${bounded} ${noun}s`;
}

/**
 * The graphics disclosure's words: `Show all 2 graphics` — singularized for
 * one, matching `moreText`'s own singular arm.
 */
export function showAllText(count: number): string {
	const bounded = Math.max(0, Math.floor(count));
	return bounded === 1 ? "Show all 1 graphic" : `Show all ${bounded} graphics`;
}

/** One row of the ≤ 2 files one-liner: the display-stripped name, and — for a
 *  FEATURED file — the row it addresses and its own class input, so the
 *  affordance (a tap previews the bytes) can exist exactly where the file route
 *  can serve one. `file`/`index` are null for a stored tail name: the route
 *  addresses `files[i]`, and the tail has no index (UX round 1, U3). */
export type FilesSummaryEntry = {
	name: string;
	file: SupplementFile | null;
	index: number | null;
};

/**
 * The files-only one-liner's rows: featured files first, then the stored tail
 * up to the known count, each as the display-stripped basename, capped at the
 * two the line shows. THE ONE WALK, shared by the copy and the affordance, so
 * a counter and the expanded block can never summarize one set two ways.
 */
export function filesSummaryEntries(beat: SupplementBeat): FilesSummaryEntry[] {
	const entries: FilesSummaryEntry[] = [];
	beat.files.forEach((file) => {
		const { name, path } = fileRowParts(file);
		if (name || path)
			entries.push({ name: name || path, file, index: file.wireIndex });
	});
	if (beat.filesMore > 0) {
		for (const item of beat.more.slice(0, beat.filesMore)) {
			const base = displayText(item).split("/").pop() ?? "";
			if (base) entries.push({ name: base, file: null, index: null });
		}
	}
	return entries.slice(0, 2);
}

/** The one-liner's COPY, byte for byte: `2 files: latency.md, bench.csv`. */
export function filesSummaryOf(beat: SupplementBeat): string | null {
	const shown = filesSummaryEntries(beat).map((entry) => entry.name);
	return shown.length > 0 ? filesSummaryLine(shown) : null;
}

/* ---------------------------------------------------------------------------
 * Highlights deliverables: sounds, written videos and the withheld notice
 * ------------------------------------------------------------------------- */

const WITHHELD_REASON_KEY = {
	outside: "mobile.session.highlights.withheld_outside",
	sensitive: "mobile.session.highlights.withheld_sensitive",
	missing: "mobile.session.highlights.withheld_missing",
	"too-large": "mobile.session.highlights.withheld_too_large",
} as const;

/**
 * The one quiet line naming deliverables the producer refused — "1 file not
 * shown: outside allowed locations" — or `null` when nothing was withheld.
 * NEVER SILENT is the contract's rule: a pin the agent asked for and the user
 * cannot see must be said. The count is the named entries plus
 * `withheld_more`; the reasons are the DISTINCT ones in first-seen order, so a
 * line with three refused pins of two kinds stays one short sentence. Names
 * are deliberately not painted: the line is a notice, not a file list, and the
 * producer already bounds them to ten.
 */
export function withheldText(beat: SupplementBeat): string | null {
	const count = beat.withheld.length + beat.withheldMore;
	if (count === 0) return null;
	const reasons: string[] = [];
	for (const entry of beat.withheld) {
		const phrase = t(WITHHELD_REASON_KEY[entry.reason]);
		if (!reasons.includes(phrase)) reasons.push(phrase);
	}
	/* `withheld_more` with no named entry (a truncated, or hand-built, row)
	   still has a count; "outside" is the producer's default refusal and the
	   only honest reason left to state when none was named. */
	if (reasons.length === 0) reasons.push(t(WITHHELD_REASON_KEY.outside));
	return t("mobile.session.highlights.withheld", {
		count,
		reasons: joinReasons(reasons),
	});
}

/**
 * The reasons as a bare list in the reader's locale: folded pairwise through
 * one catalogue key, so zh-CN gets `、` and ur `، ` without the line growing
 * an "and". NOT `Intl.ListFormat`: measured on Node's ICU, `type: "unit"`
 * concatenates zh-CN (`ABC`), space-joins ru (`A B C`) and inserts "et"/"اور"
 * for fr/ur — so the translator owns the separator instead.
 */
function joinReasons(reasons: readonly string[]): string {
	return reasons.reduce((first, second) =>
		t("mobile.session.highlights.withheld_reasons_join", { first, second }),
	);
}

/** The name a sound is announced and captioned by: its own title, else the
 *  written file's basename, else the generic noun — never an empty label. */
export function soundName(sound: SupplementSound): string {
	const title = displayText(sound.title);
	if (title) return title;
	const base = displayText(sound.path).split("/").pop() ?? "";
	return base || t("mobile.session.highlights.sound_untitled");
}

/** The play/pause control's accessibility label: the action AND the sound, so
 *  a screen reader on a grid of fourteen cells hears which one it is on. */
export function soundControlLabel(
	sound: SupplementSound,
	playing: boolean,
): string {
	const title = soundName(sound);
	return playing
		? t("mobile.session.highlights.sound_pause", { title })
		: t("mobile.session.highlights.sound_play", { title });
}

/** Whether a file callout is a video the block renders as a tappable tile:
 *  the producer's own `kind`, or the suffix when an older row carries none. */
export function isVideoFile(file: SupplementFile): boolean {
	return file.kind === "video" || supplementFileClass(file.path) === "video";
}

/** A video tile's accessibility label: the action and the file's name. */
export function videoTileLabel(file: SupplementFile): string {
	const { name, path } = fileRowParts(file);
	return t("mobile.session.highlights.video_open", { name: name || path });
}

/** `Source: …` — the block's one caption line (§2.10). */
export function sourceLine(source: string): string {
	return `Source: ${displayText(source)}`;
}

/* ---------------------------------------------------------------------------
 * The frame message wire (§4.1/§4.2)
 * ------------------------------------------------------------------------- */

export const FRAME_MESSAGE_TAG = "supplement";
export const HOST_MESSAGE_TAG = "supplement-host";
export const FRAME_PROTOCOL_VERSION = 1;

/** The ONLY frame -> host shapes a host accepts. */
export const FRAME_MESSAGE_TYPES = [
	"ready",
	"resize",
	"error",
	"pong",
] as const;
export type FrameMessageType = (typeof FRAME_MESSAGE_TYPES)[number];

/** Those that can move host state and so MUST echo the per-frame nonce. */
export const NONCE_REQUIRED_TYPES: readonly FrameMessageType[] = [
	"resize",
	"error",
	"pong",
];

/** The longest nonce a host may mint (`contract.NONCE_MAX_CHARS`). */
export const NONCE_MAX_CHARS = 64;
/** The longest `msg` an `error` may carry (`contract.ERROR_MSG_MAX_CHARS`). */
export const ERROR_MSG_MAX_CHARS = 300;
/** The watchdog bound (`contract.WATCHDOG_S`), in ms. */
export const WATCHDOG_MS = 5000;
/** How often the host pings a ready frame, in ms. */
export const PING_INTERVAL_MS = 4000;

export type FrameMessage = {
	lo: "supplement";
	v: 1;
	t: FrameMessageType;
	n?: string;
	h?: number;
	msg?: string;
};

/**
 * The SHAPE half of the host's acceptance rule (the port of the core's
 * `accept_frame_message`, which every host mirrors). Returns the message when
 * it is one of the four accepted shapes and, for a state-moving type, carries
 * the live `nonce`; everything else — wrong tag or version, an unknown `t`,
 * a missing or stale nonce, a non-finite or negative `h`, an `error` whose
 * `msg` is not a string of at most `ERROR_MSG_MAX_CHARS` — is `null`.
 *
 * NOT the whole check: on the web host, `event.source === iframe.contentWindow`
 * and `event.origin === "null"` and the load counter sit beside this call;
 * BOTH hosts apply at most one resize/error per animation frame (one rAF
 * flush, latest resize wins, an error latches — R1); and on the native host
 * the message arrives through the WebView's own channel (which only the
 * mounted document can use) and the nonce is the binding.
 */
export function acceptFrameMessage(
	message: unknown,
	nonce: string | null,
): FrameMessage | null {
	if (!message || typeof message !== "object") return null;
	const frame = message as Record<string, unknown>;
	if (frame.lo !== FRAME_MESSAGE_TAG) return null;
	if (frame.v !== FRAME_PROTOCOL_VERSION) return null;
	const kind = frame.t;
	if (
		typeof kind !== "string" ||
		!(FRAME_MESSAGE_TYPES as readonly string[]).includes(kind)
	) {
		return null;
	}
	const type = kind as FrameMessageType;
	if (
		NONCE_REQUIRED_TYPES.includes(type) &&
		(!nonce || nonce.length > NONCE_MAX_CHARS || frame.n !== nonce)
	) {
		return null;
	}
	if (type === "error") {
		const text = frame.msg;
		if (typeof text !== "string" || text.length > ERROR_MSG_MAX_CHARS)
			return null;
	}
	if (type === "resize") {
		const height = frame.h;
		if (typeof height !== "number" || !Number.isFinite(height) || height < 0)
			return null;
	}
	return {
		lo: "supplement",
		v: 1,
		t: type,
		...(typeof frame.n === "string" ? { n: frame.n } : {}),
		...(typeof frame.h === "number" ? { h: frame.h } : {}),
		...(typeof frame.msg === "string" ? { msg: frame.msg } : {}),
	};
}

/* The per-frame nonce (`mintNonce`) lives in `components/supplement-nonce.ts`:
 * it needs `expo-crypto`, and this module must stay loadable under Node for the
 * unit suites. */

/* ---------------------------------------------------------------------------
 * The theme channel (§2.6, §4.1; live switches)
 * ------------------------------------------------------------------------- */

/**
 * The variables the prelude consumes, as the ONE list this host reads — the
 * same fixed list the relay web reads (`prelude.css` styles every helper through
 * these names). The frame's own whitelist (`^--(lo|font)-[a-z0-9-]+$`) admits
 * these and drops anything else, so this list and that pattern are the whole
 * vocabulary.
 */
export const THEME_VARIABLE_NAMES: readonly string[] = [
	"--lo-accent",
	"--lo-accent-wash",
	"--lo-border-control",
	"--lo-canvas",
	"--lo-danger",
	"--lo-hairline",
	"--lo-info",
	"--lo-ink",
	"--lo-ink-dim",
	"--lo-ink-muted",
	"--lo-success",
	"--lo-sunken",
	"--lo-surface",
	"--lo-warning",
];

/**
 * The app colour role each `--lo-*` name resolves from. The roles are this
 * app's own (`tokens.gen.ts`); the names are the frame's, and the mapping is
 * the one place they meet. A role the app renames breaks this table at
 * type-check, not silently at paint time.
 */
const THEME_ROLE_BY_VARIABLE: Record<string, string> = {
	"--lo-accent": "accent",
	"--lo-accent-wash": "accent-wash",
	"--lo-border-control": "border-control",
	"--lo-canvas": "canvas",
	"--lo-danger": "danger",
	"--lo-hairline": "hairline",
	"--lo-info": "info",
	"--lo-ink": "ink",
	"--lo-ink-dim": "ink-dim",
	"--lo-ink-muted": "ink-muted",
	"--lo-success": "success",
	"--lo-sunken": "sunken",
	"--lo-surface": "surface",
	"--lo-warning": "warning",
};

export type SupplementTheme = {
	mode: "light" | "dark";
	vars: Record<string, string>;
};

/**
 * The theme as the frame is owed it: RESOLVED values, never a palette id
 * (`ThemeMessage`'s contract). Read from the app's generated palette for the
 * theme that RENDERS (the same values the live CSS variables resolve to,
 * `appearance.tsx`'s two systems agreeing by construction), so this is correct
 * for every theme without the frame knowing any of them — and because the block
 * re-renders on a theme change and pushes a fresh message, a live switch is one
 * more push, not a reload.
 */
export function supplementThemeFor(
	theme: ThemeName,
	/* The ACTIVE palette's colours. Optional so the brand palette stays the
	 *  default for a caller that has none; the two webviews pass `useTheme().active`
	 *  so a frame under Dracula is painted in Dracula, not in the brand theme of
	 *  the same side. */
	palette: Readonly<Record<string, string>> = PALETTE[theme],
): SupplementTheme {
	const vars: Record<string, string> = {};
	for (const name of THEME_VARIABLE_NAMES) {
		const role = THEME_ROLE_BY_VARIABLE[name];
		const value = role ? palette[role as keyof typeof palette] : undefined;
		if (typeof value === "string" && value.length > 0) vars[name] = value;
	}
	return { mode: theme, vars };
}

/* ---------------------------------------------------------------------------
 * The mount budget (§2.11)
 * ------------------------------------------------------------------------- */

/**
 * The block's automatic-mount budget: `min(480 px, 40 vh)`. Frames mount
 * automatically only while their cumulative RENDERED heights stay inside this;
 * anything beyond sits behind one disclosure.
 */
export function frameBudgetPx(viewportHeight: number): number {
	return Math.min(480, Math.round(0.4 * Math.max(0, viewportHeight)));
}

/** One component's clamped mount height (the reserved box measures the same). */
export function clampedHeightHint(component: SupplementComponent): number {
	return Math.min(
		HEIGHT_HINT_MAX,
		Math.max(HEIGHT_HINT_MIN, component.heightHint),
	);
}

/**
 * A resize's height, clamped into the contract's [120, 480] range. The accept
 * step validates SHAPE only (the contract's own reader); the CLAMP is the
 * host's — the nonce binds the browsing context, not the code in it, so a
 * hostile successor document would otherwise pick its own size.
 */
export function clampFrameHeight(height: number): number {
	return Math.min(HEIGHT_HINT_MAX, Math.max(HEIGHT_HINT_MIN, height));
}

/**
 * Which components mount automatically, and whether a disclosure is owed.
 *
 * The walk takes components in order while the cumulative RENDERED height stays
 * within the budget; whatever remains is behind `Show all N graphics`. The FIRST
 * frame is admitted regardless of the budget, deliberately: a block whose single
 * graphic sat behind `Show all 1 graphic` would open on an empty-looking row.
 *
 * THE ACCRUAL IS MADE OF RENDERED HEIGHTS: the walk HOLDS at the first
 * unmeasured predecessor — `measured` carries each mounted frame's ACTUAL box
 * height, by digest, once its resize has landed, and a frame whose height is
 * still unknown is the reserved box, NOT a rendered height. `measured` absent
 * means nothing has rendered yet, so only the first frame is admitted.
 */
export function planComponentMounts(
	components: readonly SupplementComponent[],
	budgetPx: number,
	measured?: ReadonlyMap<string, number>,
): { visible: SupplementComponent[]; hidden: SupplementComponent[] } {
	let used = 0;
	const visible: SupplementComponent[] = [];
	for (let index = 0; index < components.length; index += 1) {
		const component = components[index];
		if (component === undefined) break;
		const rendered = measured?.get(component.attachment);
		const height =
			rendered !== undefined
				? clampFrameHeight(rendered)
				: clampedHeightHint(component);
		if (index > 0) {
			const settled = visible.every(
				(earlier) => measured?.get(earlier.attachment) !== undefined,
			);
			if (!settled) break;
			if (used + height > budgetPx) break;
		}
		used += height;
		visible.push(component);
	}
	return { visible, hidden: components.slice(visible.length) };
}

/* ---------------------------------------------------------------------------
 * File callouts: the preview affordance (§2.7/§3.4 N5)
 * ------------------------------------------------------------------------- */

/**
 * What this surface can do with a recorded file, decided from the SUFFIX — the
 * same key the relay's file route resolves its `Content-Type` from
 * (`_SUPPLEMENT_FILE_TYPES` in `mobile/daemon.py`; kept in step deliberately,
 * because an affordance offered for a suffix the route refuses would be a dead
 * end). The route is still the authority: this decides only whether an
 * affordance is OFFERED, and every fetch renders the route's own refusal when it
 * refuses.
 *
 * `other` renders the row without an affordance: the phone cannot render it and
 * v1 has no download path (native's N5 note: "Preview" for text/image; Share is
 * phase 2).
 */
export type SupplementFileClass = "text" | "image" | "pdf" | "video" | "other";

const TEXT_SUFFIXES = new Set([
	".txt",
	".log",
	".md",
	".markdown",
	".csv",
	".tsv",
	".json",
]);
const IMAGE_SUFFIXES = new Set([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".bmp",
	".heic",
	".heif",
	".avif",
]);

/** The containers `expo-video` opens on both platforms (mp4/mov/webm/m4v). */
const VIDEO_SUFFIXES = new Set([".mp4", ".mov", ".webm", ".m4v"]);

export function supplementFileClass(path: string): SupplementFileClass {
	const dot = path.lastIndexOf(".");
	const suffix = dot >= 0 ? path.slice(dot).toLowerCase() : "";
	if (TEXT_SUFFIXES.has(suffix)) return "text";
	if (IMAGE_SUFFIXES.has(suffix)) return "image";
	if (suffix === ".pdf") return "pdf";
	if (VIDEO_SUFFIXES.has(suffix)) return "video";
	return "other";
}

/* ---------------------------------------------------------------------------
 * The frame's ground (design round 1, D1)
 * ------------------------------------------------------------------------- */

/** The marker attribute the ground rule's `<style>` carries, so the injection
 *  is idempotent and a fixture can assert which document it is looking at. */
export const FRAME_GROUND_MARKER = "data-lo-frame-ground";

/**
 * THE ONE STYLE THIS APP ADDS TO THE RELAY'S BYTES, and it exists because of
 * what this surface promises: a live theme switch is one more push, never a
 * reload. The assembled document paints no root background (`body` is
 * transparent), so on a live `prefers-color-scheme` flip the platform repaints
 * the frame's transparent canvas with its own default — an opaque `#ffffff`
 * (flip to light) / `#121212` (flip to dark) that is not any palette token;
 * reproduced on the app's own build, persisting (design round 1, D1).
 *
 * The rule makes the ground deterministic instead: `--lo-canvas` is the very
 * variable the host's theme push sets on every change (and the prelude
 * defaults it), so the ground follows the theme in both directions. On the
 * load paths it is pixel-identical to the transparent ground it replaces (the
 * pushed `--lo-canvas` IS the page ground there), and the `visibility:hidden` /
 * `data-ready` gate keeps a defaulted first paint unshown. Both hosts mount
 * the result — native composes it with `nativeSupplementDocument`, the web
 * mirror with `supplementFrameUrl`.
 *
 * REMOVAL CONDITION: the relay web mounts these same bytes and carries the
 * same exposure, so the durable fix belongs in the assembled document (the
 * prelude); this rule can be deleted once the prelude carries its own root
 * background.
 *
 * Injection is refused (the original bytes returned) when the document has no
 * `<head>` to open or already carries the marker: this must never corrupt a
 * document it does not recognise, and a second mount must not stack styles.
 */
export function supplementGroundDocument(html: string): string {
	if (html.includes(FRAME_GROUND_MARKER)) return html;
	const headEnd = html.indexOf("<head>");
	if (headEnd < 0) return html;
	const insertAt = headEnd + "<head>".length;
	const style = `<style ${FRAME_GROUND_MARKER}>html{background:var(--lo-canvas)}</style>`;
	return html.slice(0, insertAt) + style + html.slice(insertAt);
}

/* ---------------------------------------------------------------------------
 * The native-only shim (BUILD.md, lane N)
 * ------------------------------------------------------------------------- */

/** The marker attribute the shim's `<script>` carries, so the injection is
 *  idempotent and a fixture can assert which document it is looking at. */
export const NATIVE_SHIM_MARKER = "data-lo-native-shim";

/**
 * The one script this lane adds to a fetched document before a WebView mounts
 * it. See the module header, rule 1, for why it exists.
 *
 * It is deliberately ADDITIVE and outbound-only:
 *
 *   - it installs ONE listener that forwards messages the document itself posts
 *     with the contract tag (`lo: "supplement"`) through
 *     `window.ReactNativeWebView.postMessage` — the WebView library's own
 *     channel, which the host reads via `onMessage`. Nothing is granted to the
 *     document: the shim reads nothing, exposes no object, and never answers.
 *   - it listens on BOTH `window` and `document`: the prelude posts via
 *     `parent.postMessage`, and on a top-level WebView document that disperses
 *     into the document's own window; listening on both is the cheap belt for
 *     the platform quirk BUILD.md names ("listen on `document` as well as
 *     `window`").
 *
 * The host -> frame direction needs no shim: the host injects
 * `window.postMessage(...)`, which is an ordinary same-document message the
 * prelude's own listener receives (its `event.source === parent` check holds
 * because `parent === window` at top level). `supplement-webview.tsx` states
 * that delivery beside its use.
 *
 * Injection is refused (the original bytes returned) when the document has no
 * `<head>` to open or already carries the marker: this function must never be
 * able to corrupt a document it does not recognise, and a second mount of the
 * same bytes must not stack a second listener.
 */
export function nativeSupplementDocument(html: string): string {
	if (html.includes(NATIVE_SHIM_MARKER)) return html;
	const shim =
		`<script ${NATIVE_SHIM_MARKER}>(function(){` +
		`var forward=function(e){var d=e&&e.data;if(!d||d.lo!=="supplement")return;` +
		`try{var b=window.ReactNativeWebView;if(b&&typeof b.postMessage==="function")b.postMessage(JSON.stringify(d))}catch(x){}};` +
		`window.addEventListener("message",forward);` +
		`document.addEventListener("message",forward);` +
		`})();</script>`;
	const headEnd = html.indexOf("<head>");
	if (headEnd < 0) return html;
	const insertAt = headEnd + "<head>".length;
	return html.slice(0, insertAt) + shim + html.slice(insertAt);
}

/**
 * One host -> frame message as the script an injected JavaScript evaluation can
 * carry. `JSON.stringify` output is a valid JavaScript expression; the extra
 * escapes close the two ways an evaluated source can be broken by its payload
 * (`</script>` is irrelevant on this channel, but U+2028/U+2029 were illegal in
 * string literals before ES2019 and old WebViews exist).
 */
export function hostMessageScript(message: Record<string, unknown>): string {
	const json = JSON.stringify(message)
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029")
		.replace(/</g, "\\u003c");
	return `window.postMessage(${json}, "*"); true;`;
}

/* ---------------------------------------------------------------------------
 * The web mount URL (§4.1: the `data:` form, and only it)
 * --------------------------------------------------------------------------- */

/**
 * The `data:` URL the app's WEB build mounts a component's document at. The
 * web build is the repo's capture/dev target (the native surface uses a
 * WebView), so this exists so a rendered frame of the block shows a real
 * component — the semantic mirror of the relay web's `supplementFrameUrl`.
 *
 * Base64, not percent-encoding: one code path, and 64 KB documents are fine in
 * it (§4.1). The encoding is UTF-8-safe (`btoa` alone throws on non-Latin-1),
 * which matters because component prose is arbitrary text.
 */
export function supplementFrameUrl(html: string): string {
	return `data:text/html;base64,${base64Utf8(html)}`;
}

/** UTF-8 bytes -> base64, without a TextEncoder dependency. */
function base64Utf8(text: string): string {
	const bytes = utf8Bytes(text);
	const alphabet =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	let out = "";
	for (let i = 0; i < bytes.length; i += 3) {
		const b0 = bytes[i] ?? 0;
		const b1 = i + 1 < bytes.length ? bytes[i + 1] : undefined;
		const b2 = i + 2 < bytes.length ? bytes[i + 2] : undefined;
		out += alphabet[b0 >> 2];
		out += alphabet[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
		out +=
			b1 === undefined ? "=" : alphabet[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)];
		out += b2 === undefined ? "=" : alphabet[b2 & 63];
	}
	return out;
}

/** The UTF-8 encoding of `text`, computed without a TextEncoder in scope. */
function utf8Bytes(text: string): number[] {
	const bytes: number[] = [];
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (code <= 0x7f) bytes.push(code);
		else if (code <= 0x7ff) {
			bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
		} else if (code <= 0xffff) {
			bytes.push(
				0xe0 | (code >> 12),
				0x80 | ((code >> 6) & 0x3f),
				0x80 | (code & 0x3f),
			);
		} else {
			bytes.push(
				0xf0 | (code >> 18),
				0x80 | ((code >> 12) & 0x3f),
				0x80 | ((code >> 6) & 0x3f),
				0x80 | (code & 0x3f),
			);
		}
	}
	return bytes;
}
