/**
 * Hand-authored mirror of the `lop mobile` relay wire types.
 *
 * Source of truth: `local_operator/mobile/{types,daemon,projection}.py` in
 * `damianvtran/local-operator`, which serialises its dataclasses with `asdict`
 * (so every declared field is present in a frame this build emits), plus one
 * declaration that is not a dataclass: `ConfigFramePayload` comes from the
 * core's shared builder `local_operator/i18n/frames.py` (local-operator #2218),
 * declared here so the config stream keeps its mirror check. Seeded from
 * `docs/relay/types.ts`, which is the annotated reading of the same wire and
 * carries the `file:line` citations; this file is the field-for-field mirror the
 * runtime schemas are checked against.
 *
 * Committed on purpose: a contributor without a local-operator checkout can
 * still build. A generator (`scripts/gen-relay-types.mjs`) and a CI drift-check
 * are planned, not present yet (a later stream): the generator would regenerate
 * this file and CI would report drift, because the relay may legitimately move
 * ahead of the app. Until then the file is maintained by hand, and the
 * `WireConformance` assertion plus the boundary parsers in `schemas.ts` are what
 * keep it honest.
 *
 * Two rules hold for every declaration, and they are the reason for the
 * nullability below:
 *
 * - A field an OLD relay may omit is optional here, and the client must have a
 *   defensible reading of absence (see `schemas.ts`, which encodes "absent means
 *   X" as an explicit default rather than letting `undefined` reach a screen).
 * - `null` is never `0` and never `""`. `activity_started_s: null` withholds the
 *   digits while `0` is a known zero; `subagents_running: null` means the relay
 *   cannot vouch for the row, never "no subagents". Collapsing those to zero is
 *   how a client invents a fact.
 *
 * Compatibility signal: `/healthz`'s `version` (= `PROTOCOL_VERSION`, 5). There
 * is no per-route version; additive fields are the mechanism.
 */

/* ---------------------------------------------------------------- primitives */

/** A row's kind. Open on purpose: an unknown kind must render as a generic but
 *  honest row rather than vanish (see `classifyEntryKind`). */
export type EntryKind =
	| "user"
	| "assistant"
	| "tool"
	| "notice"
	| "steer"
	| "compaction"
	| "parent_message"
	| "subagent_message"
	| "peer_message"
	| "reasoning"
	/**
	 * A queued ask SETTLING (`docs/design/ask-nonblocking.md` §4): one row per
	 * answer, late answer or decline — `details.status` says which — plus a
	 * sibling kind for the deadline itself. Distinct kinds so a client can key an
	 * affordance on them (the timed-out ask stays answerable), and an unknown-kind
	 * client renders through its generic path — exactly what it did before the
	 * queue existed.
	 */
	| "ask_response"
	/** A queued ask's deadline passing with nobody answering; answerable late
	 *  until `expires_at + 7 d`. */
	| "ask_timeout"
	| (string & {});

/** Closed: `queued` is not a synonym for `composing` or `running`. */
export type ToolState =
	| "composing"
	| "queued"
	| "running"
	| "done"
	| "failed"
	| "interrupted";

export type TodoStatus = "pending" | "done" | "blocked" | "dropped";

export type SubagentStatus =
	| "queued"
	| "running"
	| "completed"
	| "failed"
	| "parked"
	| "cancelled";

export type PromptImage = { data_b64: string; mime_type: string };

export type InputMode = "typed" | "dictated" | "mixed";

/** Owner-retained document bytes; sparse index is not an array offset. */
export interface TranscriptFileRef {
	index: number;
	filename: string;
	mime_type: string;
	bytes: number;
}

export interface TranscriptImageRef {
	/** Image-block index only: a text caption does not shift it. */
	index: number;
	mime_type: string;
}

/** A video artifact's reference on a row — the sibling of `TranscriptImageRef`.
 *
 *  Optional on the envelope because the relay's video ref family is the
 *  producer-side item of the video phase (surfaces design §3.2/§3.4) and a
 *  relay that predates it omits the key; `schemas.ts` turns that absence into
 *  the explicit reading `[]` ("this row carries no video artifact"), which is
 *  exactly the receipt-only v1 rendering. The index counts VIDEO blocks on
 *  their own video-only index, shared with the byte route the way the image
 *  refs share `/image`. */
export interface TranscriptVideoRef {
	/** Video-block index only: a text or image block does not shift it. */
	index: number;
	mime_type: string;
}

export interface PeerSender {
	pid?: number;
	session_id?: string;
	conversation_name?: string;
	model_label?: string;
	cwd?: string;
	/** `"team_bridge_message"` on the live echo of a Team Bridge card
	 *  (`deliver_wake` stamps it); absent on a `lop send` peer. */
	source?: string;
	/** The validated display receipt that live echo carries on its sender. */
	bridge_receipt?: BridgeReceiptDisplay;
}

/** The `send` tool's settled delivery payload — `details.delivery`.
 *
 *  The ONE nested payload both the live tool result and the persisted row
 *  carry (local-operator PR #1855; `peer_send.DeliveryOutcome.details`,
 *  `tools/builtin.py` execute_send). `state` is the fact the app renders:
 *  `delivered | mailbox | unconfirmed | failed`, read through
 *  `features/session/delivery.ts`, which treats any other value as absent.
 *
 *  CARRIAGE: the mobile projection does not copy this object into a row's
 *  `details` yet (as of local-operator `1d88f3466`, `mobile/projection.py`
 *  `_tool_row_details` copies diff keys only), so this field is the shape the
 *  app is built to and the mock relay serves; the core change that lights it
 *  up end-to-end is tracked in the PR that added this interface. */
export interface SendDeliveryDetails {
	state?: string;
	message_id?: string;
	wake?: boolean | string;
	attempts?: number;
	cause?: string;
	route?: string;
	reason?: string;
}

/** Display-only incoming Bridge metadata. No body/admission/media fields exist. */
export interface BridgeReceiptDisplay {
	v: 1;
	sender?: { name?: string; kind?: "human" | "agent"; organization?: string };
	conversation?: { kind?: "dm" | "group" | "channel"; label?: string };
	attachment_count?: number;
}

export interface TranscriptEntryDetails {
	bridge_receipt?: BridgeReceiptDisplay;
	/** Older core non-peer notices carried the type here, not at top level. */
	custom_kind?: string;
	/** An object as often as a string — never assume `.split()` exists. */
	args?: string | Record<string, unknown>;
	output?: string;
	diff?: string | string[];
	partial?: string | Record<string, unknown>;
	sender?: PeerSender;
	/** View-only hub receipt facts. Absence is unknown; expects_reply records
	 * requested agent intent, not an outstanding reply or operator attention. */
	body?: string;
	direction?: string;
	label?: string;
	job_id?: string;
	/** Producer-owned result verdict. Distinct from the capped display text. */
	job_status?: string;
	/** The result was held without starting a turn when it arrived. */
	job_held?: boolean;
	/** The result belongs to a media generation job, even on failure. */
	media_result?: boolean;
	expects_reply?: boolean;
	steer?: boolean;
	/** `operator` on a `child_input`'s journal row, else `parent` (additive;
	 *  `comms.py _journal_communication`, contract §3.2). */
	actor?: string;
	/** Where the operator wrote from: `tui` | `desktop` | `mobile` | `remote`. */
	surface?: string;
	severity?: "info" | "warning" | "error";
	notice_kind?: "wake" | "cross_session_boundary";
	/** The `send` tool's settled delivery state (see `SendDeliveryDetails`). */
	delivery?: SendDeliveryDetails;
	user_run?: boolean;
	argument_bytes?: number;
	/* --- the queued-ask rows (design §4): the fold attaches these to
	 *  `ask_response` and `ask_timeout` entries so no surface re-derives Q&A from
	 *  a sentence (`local_operator/mobile/projection.py`, the ask branches). --- */
	ask_id?: string;
	/** `timed_out` on an `ask_timeout` row; `answered` | `late` | `declined` on
	 *  an `ask_response` row. Rendered VERBATIM through the shared copy table. */
	status?: string;
	/** The full question list, so `answeredPairs` needs no round trip. */
	questions?: AskQuestion[];
	/** Secret answers hold the KEY ONLY (`[<key>]`), never a value. */
	answers?: Record<string, string[]>;
	/** Epoch milliseconds the response landed. */
	at?: number;
	/** `ask_timeout` only: how long the ask waited, in seconds. */
	waited_s?: number;
	/** `ask_timeout` only: whether the deadline was short enough to be urgent. */
	urgent?: boolean;
	/** `ask_timeout` only: the notice the MODEL was given (the timeout text),
	 *  rendered under it as "what the agent was told". */
	text?: string;
}

export interface TranscriptEntry {
	id: string;
	/** Positive receipt classification; absent on an older relay. */
	custom_type?: string;
	kind: EntryKind;
	text: string;
	tool_call_id: string;
	tool_name: string;
	tool_state: ToolState;
	summary: string;
	intent: string;
	diff_added: number;
	diff_removed: number;
	elapsed_s: number;
	error: string;
	details: TranscriptEntryDetails;
	images: TranscriptImageRef[];
	files?: TranscriptFileRef[];
	/** The row's video-artifact references (see `TranscriptVideoRef`). Absent on
	 *  a relay that predates the video phase; the client reads absence as `[]`. */
	videos?: TranscriptVideoRef[];
	final: boolean;
	text_complete: boolean;
	/** Additive boundary flag stamped by core on the first entry of each new
	 *  idle execution invocation (wake, hidden wake, monitor prompt, peer
	 *  message, job result); absent on mid-turn busy steers and older relays. */
	invocation_start?: boolean;
	/** Core marks only the first user entry unique to this fork. A window's
	 *  first user row is not evidence of a fork, including on older relays. */
	fork_point?: boolean;
	/** Present and `true` when `?details=lazy` stripped heavy collapsed tool
	 *  fields (`output`, `diff`, `partial`, or bulky `args`) so the client keeps
	 *  the disclosure chevron and fetches full details on expand. */
	details_lazy?: boolean;
}

export interface TodoItem {
	text: string;
	status: TodoStatus;
	reason: string;
	/** Selected by todo(start); omitted when false or on older relays. */
	active?: boolean;
}

export interface TodoPhase {
	name: string;
	items: TodoItem[];
}

export interface SubagentRow {
	job_id: string;
	label: string;
	agent: string;
	status: SubagentStatus;
	progress: string;
	/** `null` withholds the digits; `0` is a known zero. */
	elapsed_s: number | null;
	model_label: string;
	result_text: string;
	error_text: string;
	parent_job_id: string | null;
	session_id: string | null;
	prompt: string;
	launch_message_id: string;
	effort: string;
	ancestors: string[];
	ancestor_ids: string[];
	child_ids: string[];
	peer_ids: string[];
	/** Always empty in the aggregate projection; the detail route carries it. */
	transcript: TranscriptEntry[];
	todos: TodoPhase[];
	activity: string;
	/* Live-child fields (`docs/SUBAGENT_COMPOSER.md` §3.5), additive on the
	 * dataclass; absent from a relay that predates subagent messaging. */
	transcript_seq?: number;
	streaming?: boolean;
	queued_steers?: number;
	input_ready?: boolean;
	paused?: boolean;
}

export interface SubagentDetail extends SubagentRow {
	version: number;
}

/* ------------------------------------------------------------------- pending */

export interface AskOption {
	label: string;
	/** Optional on the wire: the producer stores the ask tool's own option dict,
	 *  and an option may carry only a label. Absent = no consequence line. */
	description?: string;
}

export interface PendingRequest {
	request_id: string;
	kind: "approval" | "ask";
	title: string;
	detail: string;
	/** Empty means free-text (or a masked secret paste) rather than a picker. */
	options: AskOption[];
	secret: boolean;
	question_index: number;
	question_total: number;
	/** Index into `options` AS CARRIED — never re-sort `options` and keep this. */
	recommended: number | null;
	persist: boolean;
}

/* -------------------------------------------------------------- queued asks */

/** One question of a queued ask, as `PendingAsk.questions` carries it. The FULL
 *  question rides the wire — options with their consequence lines, `multi`,
 *  `secret`, `persist` — so the form needs no re-derivation of the ask. */
export interface AskQuestion {
	id: string;
	question: string;
	options: AskOption[];
	/** More than one option may be chosen; the answer map still holds a list. */
	multi: boolean;
	/** The model's recommendation, as an INDEX INTO `options` (the runtime hoists
	 *  the recommended option to 0 and states the position; `null`/absent = no
	 *  recommendation was stated). */
	recommended?: number | null;
	/** The credential case: the answer is a masked paste field, and the answer
	 *  map holds the KEY the runtime stored, never the value (§4). */
	secret: boolean;
	/** For a secret question, save it to the operator's long-term store rather
	 *  than only session memory. The flag rides; the value never does. */
	persist: boolean;
}

/** One queued ask on the phone wire (design §4, frozen).
 *
 *  PRESENCE IS THE CAPABILITY PROXY: `SessionProjection.asks` is absent while
 *  the runtime does not publish queued asks and absence must render exactly
 *  today's view — never a zero badge. A field an old relay may omit is optional
 *  here with an explicit reading in `schemas.ts` rather than `undefined`
 *  reaching a screen. */
export interface PendingAsk {
	ask_id: string;
	/** Absent on the per-session projection; PRESENT on every aggregate row
	 *  (`GET /api/asks`), which additionally carries `cwd`. */
	session_id?: string;
	/** The owning conversation's working directory — aggregate rows only. */
	cwd?: string;
	/** Epoch MILLISECONDS (`now_ms()`), unlike the seconds-based session clocks. */
	created_at: number;
	/** Epoch milliseconds; the countdown renders from it on the CLIENT clock. */
	expires_at: number;
	timeout_s: number;
	urgent: boolean;
	/** The status set, rendered VERBATIM — never inferred from elapsed time. */
	status: string;
	/** The runtime's statement that this status's response rows exist in the
	 *  transcript; drives the "delivering" copy, never a control. */
	delivered: boolean;
	questions: AskQuestion[];
	/** Secret answers hold the KEY ONLY (`[<key>]`), never a value. */
	answers?: Record<string, string[]>;
	/** Which surface settled it when another beat this phone to the answer. */
	answered_by?: { surface?: string } & Record<string, unknown>;
	answered_at?: number;
	/** Question ids the legacy incremental path already took in this runtime;
	 *  drafts, not settled answers. Absent on atomically answered asks. */
	draft_question_ids?: string[];
	/** Core's additive per-row `/api/asks` forecast of whether a phone signature
	 *  would count on this ask (`answer_proof.mode_for`). Optional because only
	 *  relays carrying that field emit it; absence reads as unknown, never true. */
	ask_proof?: AskProofBlock;
}

/** Whether a paired phone's device signature would count here, and why not
 *  (`asks/answer_proof.py` `mode_for` / `blocked`). */
export interface AskProofBlock {
	counts: boolean;
	reason: string;
}

/* ----------------------------------------------------------------- attention */

/** Direct outcome retained independently of later background completions. */
export interface HumanUnread {
	sequence: number;
	completion_token: string;
	anchor_id: string;
	kind: "complete" | "error";
	at_ms: number;
}

export interface CompletionAttention {
	human_unread?: HumanUnread | null;
	/** A projection can be opened directly without receiving the list first. */
	human_unread_supported?: boolean;
	conversation_id: string;
	completion_token: string | null;
	anchor_id: string | null;
	kind: "complete" | "error" | "interrupted" | "closed" | "retired" | null;
	unseen: boolean;
	revision: [number, number];
	/** Open vocabulary: an unrecognised `reason` renders generically. */
	reason?: string;
	cause?: string;
	notify?: boolean;
}

/**
 * The attention block when the conversation has NO folded attention yet: the
 * EXACTLY-EMPTY object, not a record with null fields.
 *
 * `_projection_frame` writes `projection.attention` verbatim, and a durable
 * rebuild of a conversation nothing has completed in carries `{}` — captured
 * live at `ae6c9eb6` (`fixtures/relay/sse/sse-projection-checkpoints-empty
 * .json`). It reads as "no record": every consumer reads the record's FIELDS
 * (`attentionRecord()` narrows it in one place), and nothing may be defaulted
 * from an absent record — a fabricated `unseen: false` would be a claim the
 * relay never made. */
export type EmptyAttention = Record<never, never>;

/* --------------------------------------------------------------- the session */

export interface SessionProjection {
	/** Absent on older or runtime-less owners; an empty team is explicit. */
	effective_identity?: {
		speaker: string;
		team: string;
		role_of_speaker: string;
	};
	session_id: string;
	/** `0` on a durable re-materialisation with no live process. */
	pid: number;
	kind: string;
	conversation_name: string;
	cwd: string;
	model_label: string;
	model_selector: string;
	effort: string;
	effort_ladder: string[];
	streaming: boolean;
	activity: string;
	activity_started_s: number | null;
	stop_reason: string;
	cut_off: boolean;
	queued_count: number;
	/** Never observed `true` over the relay; derive liveness from the list row. */
	ended: boolean;
	degraded: boolean;
	/**
	 * The relay's "owner has gone quiet" verdict (local-operator #3008,
	 * `SessionProjection.heartbeat_stale` in `mobile/types.py`): true once BOTH
	 * the runtime's heartbeat and its frames are older than the daemon's one
	 * health window (`SESSION_HEALTH_WINDOW_S`), false while either is fresh.
	 *
	 * ABSENT, not null, on the wire: the daemon POPS the key when the verdict is
	 * `None` ("not reported" — an older daemon, or a durable rebuild with no
	 * live owner to measure). Absence therefore reads as NO signal, never as
	 * stale, and never as live either — `pid: 0` still says a disk rebuild.
	 */
	heartbeat_stale?: boolean | null;
	/** Existing Core wire signal: the opening row is detached from this tail. */
	transcript_head_pinned?: boolean;
	/**
	 * Core's statement that the journal holds rows OLDER than this transcript's
	 * oldest (unpinned) row, so "load earlier" must be offered and may page
	 * from the tail's oldest row (local-operator #4521,
	 * `SessionProjection.transcript_has_older` in `mobile/types.py`). Set when
	 * the render opens at a compaction marker or a cap trimmed its head: a
	 * compacted session's kept window can seed e.g. 14 rows with no pin.
	 *
	 * A SEPARATE fact from `transcript_head_pinned` on purpose: the pin says
	 * row 0 is the detached opener, and reading "has older" as a pin would
	 * detach whatever row 0 is (a compaction marker) as a false opener.
	 *
	 * ABSENT when false (Core pops it) and on Core older than #4521; absence
	 * reads as "no statement", exactly the pre-field behaviour.
	 */
	transcript_has_older?: boolean;
	transcript: TranscriptEntry[];
	todos: TodoPhase[];
	subagents: SubagentRow[];
	pending: PendingRequest | null;
	location_prompt?: LocationPrompt | null;
	/** The APPROVAL queue's length (`>= 1` while `pending` is set). An outstanding
	 *  ASK is counted by `asks_open` instead — while the one-release legacy mirror
	 *  is live, `pending` may also carry a queued ask's synthetic card and this
	 *  count deliberately does not include it. */
	pending_count: number;
	/** The session's queued asks (design §4), newest first with the OPEN ones in
	 *  front. PRESENCE IS THE CAPABILITY PROXY: this and `asks_open` are ABSENT
	 *  (not `[]`/`0`) unless the runtime publishes queued asks, and absence must
	 *  render exactly today's view. Once present, IGNORE any `pending` card whose
	 *  `kind == "ask"` — the legacy mirror of one of these rows. */
	asks?: PendingAsk[];
	/** The runtime's forecast of whether a phone signature counts on this
	 *  computer (`docs/mobile.md` "Signed ask answers"). Present when the runtime
	 *  carries asks on a build with `ask_answer_proof`; `null` or absent on an
	 *  older runtime (`session_on_other_device` for a mesh-owned session). */
	ask_proof?: AskProofBlock | null;
	/** The session's OUTSTANDING tally — open plus timed-out-and-answerable asks,
	 *  passed through verbatim. Never `rows.length`: the frame's list can be a
	 *  prefix of the tally. */
	asks_open?: number;
	/** True only when the frame's byte bound dropped ask rows (core
	 *  `session/frontend_state.py` `bound_ask_rows`). Absent when complete — read
	 *  absence as complete. Not forwarded by today's phone projection; declared
	 *  so the client reacts the day it is. */
	asks_truncated?: boolean;
	usage: Record<string, number>;
	cumulative_parent_cost: number | null;
	child_costs: Record<string, number>;
	subagent_cost: number | null;
	subagent_cost_knowledge: string | null;
	cost_knowledge: string;
	context_tokens: number | null;
	context_window: number | null;
	context_is_estimate: boolean | null;
	/** Epoch, not a per-process counter: compare only within one connection. */
	version: number;
	attention?: CompletionAttention | EmptyAttention;
	/**
	 * Turn supplements (memo §2.4/§3.1 row 18): the newest beat per anchor, a
	 * SIBLING map keyed by the final assistant message id — `{anchor: beat}`.
	 * Emitted only when non-empty: an empty map is absence, and the frame pin
	 * holds a supplement-free frame to the parent bytes. Values are the live
	 * `SupplementProgressEvent` fields (or, on a cold open, the same keys from
	 * the durable journal row) and are read defensively at ONE place
	 * (`supplementsFromWire`); an older relay omits the key entirely.
	 */
	supplements?: Record<string, Record<string, unknown>>;
	/** Negotiated sibling keyed by assistant row id; validate in the viewer. */
	inline_ui?: unknown;
	/** Latest identified outcomes for `defer_ok` settings switches, keyed by kind
	 *  (`"model"`, `"effort"`, `"fast"`). Sparse: omitted when empty
	 *  (`local_operator/mobile/types.py::SessionProjection.settings_results`). */
	settings_results?: Record<string, SettingsResult>;
	/** Seed-elision content digest (32-hex sha256 prefix over canonical JSON minus
	 *  clock fields). Emitted by daemons honoring `?have=` on `/api/sessions/{id}/events`. */
	digest?: string;
}

/** One identified outcome of a `defer_ok` settings switch (`set_model` /
 *  `set_effort`), emitted under `SessionProjection.settings_results[kind]`. */
export interface SettingsResult {
	request_id: string;
	ok: boolean;
	code?: string | null;
	message?: string | null;
}

/** Seed-elision confirmation (`event: unchanged`) emitted when `?have=<digest>`
 *  matches the relay's current projection frame. Carries only the digest plus
 *  excluded clock fields so the client keeps its cached projection in place. */
export interface UnchangedFramePayload {
	digest: string;
	version?: number;
	activity_started_s?: number | null;
}

/** One transcript mutation inside `event: projection_delta` (`?delta=1`). */
export type ProjectionDeltaOp =
	| {
			op: "trim_head";
			count: number;
			keep_pinned_first?: boolean;
	  }
	| {
			op: "append_text";
			id: string;
			delta: string;
			final?: boolean;
			text_complete?: boolean;
			elapsed_s?: number;
	  }
	| {
			op: "upsert";
			row: TranscriptEntry;
	  };

/** Incremental projection update (`event: projection_delta`) gated on
 *  `capabilities.projection_delta` and `?delta=1`. Applied only when the client's
 *  held projection matches `session_id` and `base_version`. */
export interface ProjectionDeltaPayload {
	session_id: string;
	base_version: number;
	version: number;
	digest?: string;
	meta?: Record<string, unknown>;
	remove_meta?: string[];
	location_prompt?: LocationPrompt | null;
	transcript_ops?: ProjectionDeltaOp[];
}

/** Additive downlink capture request (`FrontendSessionState.location_prompt`).
 *  Never carries coordinates. */
export interface LocationPrompt {
	request_id: string;
	session_id?: string;
	nonce: string;
	version?: 1;
	target_device_id?: string | null;
	target_surface?: string;
	precision?: "coarse" | "balanced" | "precise";
	max_age_s?: number;
	created_at?: number;
	expires_at?: number;
	created_at_ms?: number;
	expires_at_ms?: number;
	kind?: string;
	origin?: string | null;
	status?: string;
}

/** On-demand full tool details (`GET /api/sessions/{id}/entries/{entry_id}/details`)
 *  for entries marked `details_lazy: true`. */
export interface EntryDetailsResponse {
	entry_id: string;
	details: TranscriptEntryDetails;
}

/** Incremental list update (`event: sessions_delta`) gated on
 *  `capabilities.list_delta` and `?delta=1`. Applied only when the client's held
 *  list digest matches `base_digest`. */
export interface SessionsDeltaPayload {
	base_digest: string;
	digest: string;
	upsert?: SessionSummary[];
	remove?: string[];
	order?: string[];
	fields?: Record<string, unknown>;
	remove_fields?: string[];
}

/* --------------------------------------------------------------- session list */

/**
 * One assigned tag, as the relay's shared registry projects it
 * (`local-operator` PR #2625, v0.82.3): the store's identity plus the name from
 * ONE registry snapshot per listing. Assignment ORDER is the store's record and
 * is the primary fallback, so a client renders the array as received.
 */
export interface TagRef {
	id: string;
	name: string;
}

/**
 * One session-list row: a LOCAL conversation (this device's) or a REMOTE one
 * (another device's, appended only when the client asked `include_peers`).
 *
 * THE TWO ROW KINDS, stated once because every field below is read against it
 * (`local-operator` docs/mobile.md §"The peers' rows"):
 *
 * - a LOCAL row carries the whole shape below (id, section, name, cwd, model,
 *   the live marks, the counts, the clocks);
 * - a REMOTE row carries `session_id`/`section`/`pinned`/`conversation_name`/
 *   `mtime`/`created_at` PLUS the flat locality fields and the transport's
 *   peer liveness, gate and queue fields at the bottom of this interface — and OMITS the
 *   local-only fields (no cwd, no model, no streaming/unseen/pending_kind, no
 *   counts). `locality` is the discriminator: a row without it is local. The
 *   nested transport `peer` block is deliberately NOT published and must never
 *   be read.
 *
 * The boundary (`schemas.sessionSummarySchema`) resolves each omitted
 * local-only field to an INERT default (false/""/null/0) so no `undefined`
 * reaches a render; a remote row's live facts are read from its
 * peer fields alone (`features/sessions/session-projection.ts`), never through
 * those defaults.
 */
export interface SessionSummary {
	/** Canonical running fact and zero-based local pin order on newer relays. */
	running?: boolean;
	pin_order?: number;
	session_id: string;
	section: "active" | "previous";
	pinned: boolean;
	conversation_name: string;
	cwd: string;
	model_label: string;
	/** The rung last run with, from the journal when no runtime is attached
	 *  (local-operator v0.101.14+). The wire sends `null` for "no rung known";
	 *  the schema normalises it to absence (see `schemas.ts`). */
	effort?: string | null;
	streaming: boolean;
	needs_attention: boolean;
	unseen: boolean;
	pending_kind: "approval" | "ask" | "";
	leaving: string;
	updating: string;
	/**
	 * The session-health receipts (local-operator PR #1784, mobile UX batch 2, U7).
	 * Additive and defaulted: an OLDER relay omits both, which is why they are
	 * optional, and absence reads exactly like `false`.
	 *
	 * They exist because the phone used to render an ended or degraded session
	 * exactly like a live one. `ended` is a receipt of a death THIS daemon
	 * observed — a purely durable row (nothing registered since boot) reports
	 * false, because claiming otherwise would be guessing. `degraded` means the
	 * record is fresh but the entry's control socket is unreachable. Neither is an
	 * error state: a row carrying both false — or carrying neither, on an older
	 * relay — is an ordinary session and must render as one.
	 */
	ended?: boolean;
	degraded?: boolean;
	/** `null` = not reported. Never read as `0`. */
	subagents_running: number | null;
	subagents_queued: number | null;
	/** Includes live jobs and parked waits. A false claim overrides stale counts. */
	background_work?: boolean;
	todos_open: number;
	/** Outstanding queued asks on this row (design §4/§5.0), from the runtime's
	 *  own count. ABSENT — never `0` — while the runtime does not publish asks:
	 *  presence is the capability proxy. Distinct from `pending_kind`, which
	 *  stays the APPROVAL signal. */
	asks_open?: number;
	/** `null` rules out a direct unread outcome; omission is an older relay. */
	human_unread?: HumanUnread | null;
	agent_unread_at_ms?: number;
	/** Latest unread `notify(priority="high")` timestamp (ms). Absent on older relays. */
	agent_urgent_at_ms?: number;
	ask_opened_at_ms?: number;
	mtime: number;
	/** Absent on an older relay; `createdAt()` falls back to `mtime`.
	 *  A non-number or `<= 0` stamp is the relay's NO CLAIM: a remote row's
	 *  old-build peer sends `0.0` here, and the row must paint NO label and sort
	 *  last rather than render it as an ancient date (the desktop sidebar's rule,
	 *  #903). */
	created_at?: number;
	/** The person's own last message, epoch seconds (possibly fractional),
	 *  local-operator #3923 / v0.102.5 (`daemon.py` `_merge_summaries`). `null`
	 *  when unknown, which includes every non-running row; absent on an older
	 *  daemon. Running rows order by it, falling back to `created_at`. */
	last_user_at?: number | null;
	completion_kind: string;
	/**
	 * The conversation's tags (`local-operator` PR #2625, v0.82.3). ALWAYS present
	 * on a relay that carries the contract: untagged is `[]` and `null`, never
	 * absence, so no render needs a presence check to tell "no tags" from "too
	 * old to send them". An OLDER relay omits both, and the schema's defaults
	 * (`[]`/`null`) are that older-relay reading — every row this build renders
	 * then carries the pair.
	 *
	 * `primary` is the store's settled primary id, or `null`. It is a FILTER over
	 * `tags`, not a category of its own. Remote/mesh rows carry `[]`/`null`
	 * explicitly: their assignment lives in the other device's store.
	 */
	tags?: TagRef[];
	primary?: string | null;
	/* ------------------------------------------------ the remote row's own
	 *
	 * ABSENT ON A LOCAL ROW; present with real values on every remote one — the
	 * desktop row's flat locality fields field for field (Addendum 2 B). */
	/** The discriminator: `"remote"` on another device's row; absent on a local
	 *  one. Present-with-`"local"` is tolerated for a future relay that stamps
	 *  every row, and reads exactly like absence. */
	locality?: "local" | "remote";
	/** The owning device's id; `""` when the transport did not name one. */
	owner_device?: string;
	/** The owner's display name, or `""` — the row falls back to the id's TAIL,
	 *  never the id whole. */
	owner_device_name?: string;
	/** Whether the mesh currently reaches the owner. Absent only on a local row. */
	reachable?: boolean;
	/** One sentence when `reachable` is false, already glossed at the relay's
	 *  boundary so this client keeps no glossary; `""` when reachable. */
	unreachable_reason?: string;
	/** The transport's own state token, VERBATIM — `busy`, `idle`, `attached`,
	 *  `wedged`, or `""` for a stored row with no runtime behind it. The row's
	 *  mark and bin are read from exactly these words; never a third spelling. */
	live_state?: "busy" | "idle" | "attached" | "wedged" | "";
	/** The gate kind, verbatim — an OPEN string, not a closed union (round 1,
	 *  R1-1): `approval` / `ask` today, any future word tomorrow; only `approval`
	 *  spells approval and every other non-empty word is the answer family
	 *  (`remoteAttention`). `null` is no gate. */
	pending?: string | null;
	/** Owner-attested nonblocking question on a remote row. No count or clock. */
	pending_queued?: boolean;
	/** Declared for the mirror only — never read by this client. A null is no
	 *  claim: the federated row carries no owner's stamp, so nothing may be
	 *  derived from these three. */
	placement?: Record<string, unknown> | null;
	origin?: Record<string, unknown> | null;
	last_synced_at?: number | null;
	/** The bound agent and its profile picture's digest (agent-profile-picture
	 *  contract). Additive; absence or `null` means "no picture to draw". */
	agent_id?: string | null;
	avatar_sha256?: string | null;
}

/* ---------------------------------------------------------------- transfer */

/**
 * A finished move, in the backend's own words — the answer to
 * `POST /api/sessions/{id}/transfer`.
 *
 * THE RECEIPT IS THE ONLY THING THAT MAY CLAIM WHERE A CONVERSATION LIVES: the
 * move may hold the request for minutes and may still be refused after it
 * started, so no client may paint an ownership it was not handed. The refusal
 * shapes (a refusal, an unconfirmed outcome, a same-id/different-body conflict)
 * arrive as the plane's `{error, code}` bodies, never as this type.
 */
export interface TransferReceipt {
	/** The phases the move reached, in order, as the backend recorded them. */
	phases: TransferReceiptPhase[];
	/** Where the session ended up: `local` means it landed on this device. */
	locality: "local" | "remote";
	/** The device that holds it now; `""` when the transport named none. */
	owner_device: string;
	/** True when the source's copy is gone (a `move`); a `keep` never retires it. */
	source_retired: boolean;
	session_id: string;
	/** The id to open: equal to `session_id` for a move, freshly minted for a
	 *  `keep` copy. */
	new_session_id: string;
	mode: "move" | "keep";
	/** The at-most-once journal's mark: `true` means this answer replayed a
	 *  recorded outcome and dialled no second move. */
	replayed: boolean;
}

/** One phase stamp of a transfer receipt (`TransferReceipt.phases`). `phase` is
 *  open (`prepared`/`handing_off`/`committed`/`done` today) because a newer
 *  backend's phase word must reach the surface verbatim rather than fail the
 *  receipt; `progress` is the step on the monotone list, `0` for an unknown
 *  phase. */
export interface TransferReceiptPhase {
	phase: string;
	peer: string;
	progress: number;
}

export interface SttCapability {
	available: boolean;
	path: string | null;
	reason?: string;
}

/** Long voice transcription session capability (`POST /api/transcribe/sessions*`).
 *  Optional and absent on older relays; absence reads as single-shot only. */
export interface SttSessionsCapability {
	available?: boolean;
	max_chunk_bytes?: number;
	chunk_rotation_s?: number;
}

export interface Capabilities {
	human_unread?: number;
	location_sensor?: {
		available: boolean;
		version?: number;
	};
	/** Original image bytes can be staged before a local prompt/steer. */
	image_uploads?: {
		available: boolean;
		version?: number;
		chunk_bytes?: number;
	};
	features?: Record<string, unknown>;
	/** Relay-owned, versioned remote view/drive/media baseline. Absent on old
	 * relays; mesh listing or transfer alone never implies viewer support. */
	remote_sessions?: {
		available?: boolean;
		version?: number;
		view?: boolean;
		history?: boolean;
		media?: boolean;
		supported_command_ops?: string[];
		supported_media_kinds?: string[];
		file_sources?: string[];
		audio_upload?: boolean;
		skill_invocation?: boolean;
		supplements?: boolean;
		supplement_kinds?: string[];
		document_upload?: boolean;
	};
	/** An older relay omits this whole object; absence reads as `available:false`. */
	stt?: SttCapability;
	/** Long voice transcription session routes (`/api/transcribe/sessions*`).
	 *  Optional and never defaulted; absence means older relay (single-shot only). */
	stt_sessions?: SttSessionsCapability;
	/**
	 * The tag routes' RELAY capability (`local-operator` PR #2625, v0.82.3),
	 * deliberately not `features.session_tags`: that entry is core's build fact and
	 * is already `1` on released relays that serve none of these routes, so it
	 * cannot gate a client. An older relay omits the key, and ABSENCE means the
	 * routes cannot be served — never defaulted to available.
	 */
	session_tags?: { available: boolean };
	/**
	 * The `$skill` capability (local-operator SKM-D3): the catalogue route
	 * `GET /api/skills`, the `expand_skills` body flag on prompt/steer and the
	 * receipt's `skills` block, as one licence. A TOP-LEVEL key, not
	 * `remote_sessions.skill_invocation`. An older relay omits it, and ABSENCE
	 * means no `$` affordance — never defaulted to available.
	 */
	skill_invocation?: { available: boolean };
	/** `POST /api/sessions/start`'s capability (local-operator
	 *  `docs/design/mobile-start-receipts.md`); `effort: true` licenses `effort`
	 *  in a start body (v0.101.9). Absent = a relay that predates it. */
	session_start?: {
		version?: number;
		durable_idempotency?: boolean;
		accept_starting?: boolean;
		receipt_capacity?: number;
		/** Only true licenses the generic POST /api/sessions/warm hint. */
		prewarm?: boolean;
		effort?: boolean;
		/** local-operator #4367: license the `agent`/`team` start fields and
		 *  `GET /api/start-targets`. Absent = an older relay, which DROPS the
		 *  fields on an unkeyed start — never assume them. */
		agent?: boolean;
		team?: boolean;
	};
	/** local-operator #4395: the session stream moves a delivered phone steer to
	 *  its journal slot (as `kind: "user"`, same id) for a stream that sends
	 *  `?steer_journal_order=1`. Absent = an older relay, which must not be sent
	 *  the parameter. */
	steer_journal_order?: { available?: boolean; [key: string]: unknown };
	/** Incremental session projection SSE deltas (`?delta=1`, `event: projection_delta`). */
	projection_delta?: {
		available: boolean;
		version?: number;
		[key: string]: unknown;
	};
	/** Signed queued-ask answers (`docs/mobile.md` "Signed ask answers"). Only
	 *  `{available: true, version: 1}` licenses requesting an answer challenge. */
	ask_answer_proof?: {
		available: boolean;
		version?: number;
		[key: string]: unknown;
	};
	/** Lazy collapsed tool details (`?details=lazy`, `GET .../entries/{id}/details`). */
	lazy_tool_details?: {
		available: boolean;
		version?: number;
		[key: string]: unknown;
	};
	/** Incremental list SSE deltas (`?delta=1`, `event: sessions_delta`). */
	list_delta?: {
		available: boolean;
		version?: number;
		[key: string]: unknown;
	};
	/** Mobile Voice Lock calibration routes (`GET /api/voice-profiles` and
	 *  `POST /api/voice-profiles/{profile_id}/samples`). Positive integer version
	 *  (currently `1`). Optional and never defaulted: absence is an older relay
	 *  that serves neither route, so Settings renders nothing and makes zero
	 *  requests. */
	voice_profiles?: number;
}

/** One enrolled Voice Lock profile returned by `GET /api/voice-profiles` and
 *  `POST /api/voice-profiles/{profile_id}/samples`. */
export interface VoiceProfile {
	id: string;
	label: string;
	sensitivity: string;
	is_default: boolean;
	vector_count: number;
	created_at?: string | null;
	updated_at?: string | null;
}

/** Effective Voice Lock configuration reported alongside the enrolled profiles. */
export interface VoiceLockConfig {
	mode: string;
	profile_id: string;
	sensitivity: string;
}

/** `GET /api/voice-profiles` — enrolled profiles, active Voice Lock settings,
 *  and the per-profile sample ceiling. */
export interface VoiceProfilesResponse {
	profiles: VoiceProfile[];
	voice_lock: VoiceLockConfig;
	max_samples_per_profile: number;
}

/** `POST /api/voice-profiles/{profile_id}/samples` — updated profile metadata
 *  after appending a calibration sample from the phone's microphone. */
export interface VoiceProfileSampleResponse {
	profile: VoiceProfile;
}

export interface SessionListFrame {
	sessions: SessionSummary[];
	/** Degradation markers for the durable listing: `"sessions"` and/or `"attention"`. */
	degraded: string[];
	capabilities: Capabilities;
	/**
	 * Push/ack-sync S1 [ADR 0006 §1.1]: the machine's own unread aggregate, a
	 * TOP-LEVEL sibling of `degraded` — deliberately not inside `capabilities`,
	 * where a missing key means "this build does not have it". Additive: an
	 * OLDER relay omits the whole block, and **absence means "unknown", never
	 * 0** — a client must not touch a count it cannot read.
	 *
	 * `count` is absent (`degraded` non-empty) when the attention store could
	 * not be read: a store that could not be read is not an empty pile. The
	 * population is the listing's own snapshot — one conversation with three
	 * unread completions counts once.
	 */
	unread?: UnreadBlock;
	/** The inbox's counts (contract §5.4), on this frame so the phone needs no
	 *  second stream. Absent on an older relay: the badge then shows no number. */
	notifications?: NotificationsBlock;
	/** Content digest stamped by the relay for `?have=<digest>` elision and
	 *  `sessions_delta` base fences. Absent on older relays. */
	digest?: string;
}

/** The frame-level unread aggregate (`SessionListFrame.unread`). */
export interface UnreadBlock {
	/** The badge number: conversations with unread notifications. Absent when
	 *  `degraded` is non-empty. Never read absence as `0`. */
	count?: number;
	/** `AttentionStore.revision()` — an **equality token, never an order**: it
	 *  moves on a publish, on a read and `supersedes` moves on a heal. A client
	 *  compares it for change, it does not sort by it. ABSENT on the degraded
	 *  shape (`{"degraded": [...]}` alone, `_unread_aggregate`). */
	revision?: [number, number, number];
	/** The daemon's own marker for "could not be read" (`["attention"]`). */
	degraded: string[];
}

/* ------------------------------------------------ Radient Guard (host twin) */

/**
 * Radient Guard on the phone relay. The shapes are the desktop plane's own
 * (`local_operator/server/models/desktop_guard.py`, L2c) so the phone and the
 * desktop read ONE description; the relay twin (`/api/guard*`, "L2d") is a thin
 * cookie-gated adapter over the same engine calls. Two differences are
 * deliberate and listed in `docs/guard.md`: the consent read/answer routes, and
 * the optional `role` on the non-Team card.
 *
 * Scope names and org states are `string` here rather than the closed unions on
 * purpose: a value this build does not know must reach the model layer, which
 * renders the plain fallback line (states) or refuses to offer an answer
 * (scopes it cannot describe), instead of failing the whole read.
 */
export interface GuardPrompt {
	approval_id: string | null;
	collection_rev: number;
	reason: string;
	widening: boolean;
	asked_scopes: string[];
	grant_scopes: string[];
}

export interface GuardOrg {
	tenant: string;
	org: string;
	role: string;
	state: string;
	reason: string;
	since: number | null;
	answered_via: string;
	scopes_shared: string[];
	prompt: GuardPrompt | null;
	can_revoke: boolean;
	can_share_again: boolean;
}

export interface GuardNonTeamCard {
	trial_days: number | null;
	org: string | null;
	url: string;
	/** Twin-only, additive: the member's role in the org the card is about. */
	role?: string | null;
}

export interface GuardStatus {
	mode: string;
	badge: string;
	orgs: GuardOrg[];
	reports: {
		id: string;
		tenant: string;
		org: string;
		kind: string;
		created_at: number;
	}[];
	notices: {
		id: number;
		tenant: string;
		kind: string;
		org: string;
		scopes: string[];
		at: number;
	}[];
	insights: { tenant: string; org: string; url: string }[];
	non_team: GuardNonTeamCard | null;
	backup_days: number | null;
	this_computer: string;
	can_answer: boolean;
	team_url: string;
}

export interface GuardRevokeResult {
	tenant: string;
	status: string;
	code: string;
	org: GuardOrg | null;
}

export interface GuardShareAgainResult {
	tenant: string;
	org: GuardOrg | null;
}

/** Twin-only: the queued consent card as the host would sign it. The phone
 *  renders `asked_scopes` and `reason` FROM THIS READ and echoes its two
 *  digests; the host recomputes both and refuses a mismatch before signing. */
export interface GuardConsentCard {
	approval_id: string;
	state: string;
	tenant: string;
	org: string;
	reason: string;
	widening: boolean;
	asked_scopes: string[];
	request_digest: string;
	disclosure_digest: string;
	signable: boolean;
	refusal?: string;
}

export interface GuardConsentAnswer {
	approval_id: string;
	state: string;
	tenant: string;
}

/* --------------------------------------------- the config stream (slice D) */

/** Narrow selected-computer policy projection, core account_routing.py.
 * Labels/help/errors are backend TEXT, not message descriptors. Choice values
 * deliberately remain server data: this phone does not define a routing enum. */
export interface AccountRoutingPayload {
	capability: "account-routing-v1";
	setting: {
		key: "retry.accountSelectionPolicy";
		label: string;
		help: string;
		kind: "enum";
		value: string;
		default: string;
		is_default: boolean;
		choices: { value: string; label: string; description: string }[];
	};
}

/**
 * `GET /api/config/events` — one `config` frame's payload (wave-5 slice D,
 * merged at `e5b3176447fa`, PR #2218). The same frame the desktop feed
 * publishes; both surfaces build it through one shared builder
 * (`local_operator/i18n/frames.py::config_frame_payload`), so a field renamed
 * for one must be renamed for the other in the same edit — which is what this
 * declaration and its schema keep honest.
 *
 * `changed_keys` names the flat registry-key spellings that actually moved,
 * sorted by the builder (`[]` on the connect-time baseline — nothing
 * historical is ever announced); `language` is the RESOLVED locale tag, never
 * the raw setting (`auto` is resolved before it is sent; an unshipped
 * configured tag resolves to `en` today) — the same value
 * `GET /v1/capabilities` answers.
 */
export interface ConfigFramePayload {
	changed_keys: string[];
	language: string;
}

/* ------------------------------------------------------------- side payloads */

export interface PastSession {
	id: string;
	name: string;
	mtime: number;
	forked: boolean;
	/** Present only on search results that matched what was said. */
	body_match?: boolean;
	/** The same pair `SessionSummary` carries (`local-operator` PR #2625,
	 *  v0.82.3); older relays omit both and the schema defaults them. */
	tags?: TagRef[];
	primary?: string | null;
}

export interface PastSessionsResponse {
	sessions: PastSession[];
	degraded: string[];
}

export interface SearchSessionsResponse extends PastSessionsResponse {
	query: string;
}

/** One entry of the shared tag catalogue (`GET /api/tags`, `local-operator`
 *  PR #2625, v0.82.3). `order` is the registry's own order and `conversations`
 *  the store's count of distinct EXISTING session directories assigned — not
 *  rows on this phone's page. */
export interface TagCatalogueEntry {
	id: string;
	name: string;
	order: number;
	conversations: number;
}

export interface TagsResponse {
	tags: TagCatalogueEntry[];
}

/** The canonical read-back of `PUT /api/sessions/{id}/tags` (`local-operator`
 *  PR #2625, v0.82.3): names resolved from one registry snapshot AFTER the
 *  write, orphan ids pruned, and the settled primary — the client renders this
 *  answer rather than re-deriving it. */
export interface SessionTagsResponse {
	session_id: string;
	tags: TagRef[];
	primary: string | null;
}

/** GET/PUT /api/sessions/{id}/checklist. A cleared override retains its
 * revision so a delayed press cannot reapply an older choice. */
export interface SessionChecklist {
	revision: number;
	items: Record<
		string,
		Record<
			string,
			{ source: string; checked: boolean | null; revision: number }
		>
	>;
}
export interface ChecklistChange {
	message_id: string;
	index: number;
	source: string;
	checked: boolean;
	expected_revision: number;
}

export interface HistoryResponse {
	entries: TranscriptEntry[];
	has_more: boolean;
	/** Existing relay archive/decode failure; never an empty retained beginning. */
	unavailable?: string;
	/** Same optional presentation as a live projection, scoped to this page. */
	inline_ui?: unknown;
}

export interface SlashCommand {
	name: string;
	description: string;
	aliases: string[];
	arguments: "none" | "optional" | "required";
}

export interface CommandsResponse {
	commands: SlashCommand[];
}

/** One row of the `$name` catalogue (`GET /api/skills?session_id=`). */
export interface SkillEntry {
	name: string;
	/** One line, at most 160 characters (the relay cuts it). */
	description: string;
	hidden: boolean;
}

export interface SkillsResponse {
	skills: SkillEntry[];
}

/** The additive `skills` block of a prompt/steer receipt (names without `$`). */
export interface SkillExpansionReceipt {
	attached: string[];
	skipped: string[];
}

export interface ModelEntry {
	selector: string;
	provider: string;
	model_id: string;
	name: string;
	label?: string;
	connected?: boolean;
	aggregated?: boolean;
	/** local-operator v0.101.9: the ladder; `[]` = no effort setting; absent = unknown. */
	efforts?: string[];
}

/** local-operator v0.101.9: what a start naming no model or effort runs. */
export interface ModelDefault {
	selector: string;
	provider: string;
	model_id: string;
	effort: string | null;
}

export interface ModelsResponse {
	models: ModelEntry[];
	/** `null` = the computer resolved no default; absent = an older daemon. */
	default?: ModelDefault | null;
}

/** `GET /api/start-targets` rows (local-operator #4367, `mobile/daemon.py`
 *  `_start_targets_payload`). */
export interface StartTargetAgent {
	name: string;
	label?: string;
	kind?: string | null;
	source?: string | null;
	description?: string;
	agent_id?: string | null;
	avatar_sha256?: string | null;
}

export interface StartTargetTeam {
	name: string;
	label?: string;
	description?: string;
	manager?: string;
	member_count?: number;
}

/** `degraded: true` = the registries were unreadable (lists empty). */
export interface StartTargetsResponse {
	agents: StartTargetAgent[];
	teams: StartTargetTeam[];
	degraded: boolean;
}

export interface Directories {
	home: string;
	recent: string[];
	tmp?: string;
}

/* --------------------------------------------------------------- command ops */

export type CommandOp =
	| {
			op: "prompt";
			command_id: string;
			text: string;
			images?: PromptImage[];
			input_mode?: InputMode;
			input_path?: string;
			/** Ask the relay to expand `$name` mentions (local conversations only;
			 *  a remote one answers `409 remote_unsupported`). */
			expand_skills?: boolean;
	  }
	| {
			op: "steer";
			command_id: string;
			text: string;
			images?: PromptImage[];
			input_mode?: InputMode;
			input_path?: string;
			/** Ask the relay to expand `$name` mentions (local conversations only;
			 *  a remote one answers `409 remote_unsupported`). */
			expand_skills?: boolean;
	  }
	| { op: "abort" }
	| { op: "cancel"; mode?: "graceful" | "immediate" }
	| {
			op: "set_model";
			provider: string;
			model_id: string;
			/** Optional reasoning rung applied alongside the model switch in one RTT. */
			effort?: string;
			/** Opt in to immediate queued acknowledgement on busy runtimes. */
			defer_ok?: boolean;
			request_id?: string;
	  }
	| {
			op: "set_effort";
			effort: string;
			/** Opt in to immediate queued acknowledgement on busy runtimes. */
			defer_ok?: boolean;
			request_id?: string;
	  }
	| { op: "slash"; command: string; args: string }
	| {
			op: "slash_result";
			command: string;
			args: string;
			images?: PromptImage[];
	  }
	| { op: "new_conversation" }
	| { op: "resume_session"; session_id: string }
	| {
			op: "approval_answer";
			request_id: string;
			approved: boolean;
			remember: boolean;
	  }
	| {
			op: "location_provide";
			request_id: string;
			nonce: string;
			lat: number;
			lng: number;
			accuracy_m: number;
			recorded_at_ms: number;
			source:
				| "ios_corelocation"
				| "android_fused"
				| "mac_corelocation"
				| "browser_geolocation";
			os_reduced_accuracy?: boolean;
			operator_sig?: string;
			operator_key_id?: string;
			operator_cert?: string;
			location_digest?: string;
	  }
	| {
			op: "location_cancel";
			request_id: string;
			reason?:
				| "declined"
				| "cancelled"
				| "os_denied"
				| "unsupported_capability"
				| "fix_failed";
			detail?: string;
	  }
	| {
			op: "ask_answer";
			request_id: string;
			value: string;
			question_index: number;
	  }
	| { op: "recall_steer"; command_id: string }
	/* The subagent-messaging family (`docs/SUBAGENT_COMPOSER.md` §3.3). */
	| {
			op: "child_input";
			job_id: string;
			command_id: string;
			text: string;
			images?: PromptImage[];
			input_mode?: InputMode;
			input_path?: string;
			delivery?: "steer" | "queue" | "both";
			resume?: boolean;
			model?: string;
	  }
	| {
			op: "child_set_model";
			job_id: string;
			provider?: string;
			model_id?: string;
			effort?: string;
			request_id?: string;
	  }
	| { op: "child_recall"; job_id: string; command_id: string }
	| { op: "child_pause"; job_id: string; reason?: string }
	| { op: "child_status"; job_id: string }
	| { op: "ping" }
	| { op: "snapshot" }
	/* The turn-supplement control family (design `turn-supplements.md` §2.7):
	 * additive typed frames on the one command route, scoped by the anchor+job
	 * pair. `steer` carries a one-shot instruction (≤ 500 chars). */
	| { op: "supplement_cancel"; anchor: string; job: string }
	| {
			op: "supplement_steer";
			anchor: string;
			job: string;
			text: string;
	  }
	| { op: "supplement_restart"; anchor: string; job: string };

export interface CommandAck {
	ok: true;
	/** Prose from the owning runtime; display verbatim, never parse. */
	detail: string;
	/** Routed slash verdict; a 200 is not necessarily a mutation. */
	tone?: string;
	refused?: boolean;
	/** Present whenever the relay honoured `expand_skills`, even with both
	 *  lists empty; absent from a relay that does not expand. */
	skills?: SkillExpansionReceipt;
	/* `child_input`'s receipt (`docs/SUBAGENT_COMPOSER.md` §3.3): the CANONICAL
	 * job id after the call (a `resumed` outcome mints a new one) and the outcome.
	 * `outcome` is the runtime's `DeliveryOutcome` word forwarded verbatim
	 * (`harness/comms.py:346`: `injected | queued | cancelled | paused | switched |
	 * failed`, plus `resumed` from `_operator_resume`) — `child_pause` answers
	 * `paused`, so the field is an open string, never the three-word list the
	 * first reading declared (agent review round 1, B1). */
	job_id?: string;
	outcome?: string;
	resumed_from?: string;
	/* `child_set_model`'s receipt. */
	model_label?: string;
	effort?: string;
	/** On `ask_respond`/`ask_decline`: the label and reason recorded on the ask
	 *  (`counted` true only when the answer's surface is guard-trusted). */
	answer_proof?: {
		counted: boolean;
		surface: string;
		reason: string;
	};
}

/** `child_status`'s payload (`docs/SUBAGENT_COMPOSER.md` §3.5): the child's
 *  live state and its model's effort rungs, read on demand by the child page. */
export interface ChildStatus {
	job_id: string;
	status?: string;
	live?: boolean;
	paused?: boolean;
	resumable?: boolean;
	streaming?: boolean;
	queued_steers?: number;
	model?: {
		provider?: string;
		model_id?: string;
		label?: string;
		requested_label?: string;
	};
	effort?: string;
	effort_choices?: string[];
	audio_capable?: boolean;
	/** `null` when the child keeps no session dir (`comms.py child_status`). */
	session_id?: string | null;
	input_ready?: boolean;
	label?: string;
}

/** The `child_status` answer on the wire: `mobile/daemon.py` wraps the
 *  runtime's payload under `status` (`{"ok": True, "status": reply.get("data")}`)
 *  instead of spreading it into the ack (agent review round 1, M1). */
export interface ChildStatusAck {
	ok: true;
	status: ChildStatus;
}

/** `GET /api/sessions/{id}/supplements/{digest}/document` — one stored turn
 *  supplement component assembled to its document, as `{html}` (memo §2.7).
 *  Never served as `text/html`: the host mounts the bytes in a sandboxed frame
 *  and no browsing context is navigated to a URL. */
export interface SupplementDocument {
	html: string;
}

/** One message behind an inbound Team Bridge card, as the relay resolves it
 *  (`team_bridge/card_body.py::resolve_card_body`, local-operator #4238).
 *  `state` and `reason` stay open strings: a newer relay may add a value, and
 *  the reader maps an unknown one to "unavailable" rather than guessing a
 *  moderation outcome (`features/session/bridge-card-body.ts`). */
export interface BridgeCardBodyItem {
	message_id?: string;
	conversation_id?: string;
	/** admitted | pending | held | refused | not_admitted | unavailable. */
	state: string;
	/** Markdown, written by someone else: untrusted, never cached. */
	body?: string;
	source?: string;
	hold?: { class?: string; held_for_s?: number };
	/** signed_out | other_account | not_member | deleted | hub_unsupported | offline. */
	reason?: string;
}

/** `GET /api/sessions/{id}/bridge-cards/{entry_id}/body` — the admitted bodies
 *  behind one `team_bridge_message` row: at most 20 items, the rest counted in
 *  `more`. Served `Cache-Control: private, no-store` so revocation stays live. */
export interface BridgeCardBody {
	v: 1;
	/** Display facts from the card journal row (core ebe4a4103ae2).
	 * Optional for older relays; malformed decorative fields are ignored. */
	card?: { received_at?: string; thread_reply?: boolean };
	items: BridgeCardBodyItem[];
	more: number;
}

export interface ApiError {
	error: string;
	code?: string;
}

/* --------------------------------------------------------------- read shapes */

export interface HealthzResponse {
	ok: boolean;
	version: number;
	/** Live registrations, not conversations. */
	sessions: number;
	/** Whether the web bundle is present; irrelevant to a native client. */
	dist: boolean;
}

export interface SeenResponse {
	ok: true;
	attention: CompletionAttention;
}

/** `GET /api/asks` — every outstanding/recent queued ask across conversations,
 *  straight off the derived index (no runtime and no session open needed). Rows
 *  are the frozen `PendingAsk` shape PLUS `session_id` + `cwd`, which is why a
 *  row drawn under another conversation's name can be answered against that
 *  conversation's own route. */
export interface AsksResponse {
	asks: PendingAsk[];
	/** True only when a wire bound dropped rows — a prefix is never drawn beside
	 *  a full count and read as complete. Absent while the route is uncapped. */
	asks_truncated?: boolean;
}

/* --------------------------------------------------------------- notifications -- */

/** Which store an inbox row came from (`local-operator` notifications contract
 *  §2.2). OPEN, not an enum, for the reason `PendingAsk.status` is: a newer
 *  relay may aggregate another source, and the row it sends must still render
 *  as a card rather than blank the list. The phone styles `ask` differently
 *  (it offers Answer, never Dismiss) and treats anything else as an update. */
export type NotificationSource = string;

/** The owning conversation, as the session catalogue names it. `live` is the
 *  relay's own liveness verdict — a row is never greyed by the client guessing. */
export interface NotificationSessionRef {
	id: string;
	title: string;
	agent_id: string;
	live: boolean;
}

/** A related project, resolved by the relay at read time from the project
 *  registry's page-scoped `projects_for_session`. Never re-derived here: the
 *  registry is the authority on what a session belongs to. */
export interface NotificationProjectRef {
	key: string;
	name: string;
	status: string;
}

/** An open ask's own block. PRESENT ONLY ON AN ASK ROW: an update carries
 *  `null`, because the two have different verbs (an ask cannot be dismissed
 *  from the reel — contract §2.3). `dismissible` is the relay's verdict from
 *  the ask's own `dismiss_refusal`, so a relayed or Bridge-mirrored ask hides
 *  the reasoned dismiss flow without this client re-deciding it. */
export interface NotificationAskBlock {
	status: string;
	deadline_at: number;
	question_count: number;
	dismissible: boolean;
}

/** Which acts the relay says this row admits. Read as a permission, never as a
 *  hint: a row whose `dismiss` is false is drawn without the gesture rather
 *  than drawn and refused. */
export interface NotificationActions {
	dismiss: boolean;
	answer: boolean;
	read: boolean;
}

/** One inbox row (`GET /api/notifications`, contract §2.2).
 *
 * `revision` is the ACK TOKEN, not a version to display: every read or dismiss
 * this client sends names the revision it rendered, and the relay refuses one
 * that has moved (R10 applied to items — an update published after the render
 * must not be cleared by a gesture aimed at the row before it). An open ask is
 * always revision 1 and cannot be dismissed at all.
 *
 * `read_via` names HOW it was read — `explicit` (the reader acted), `in_view`
 * (an evidenced receipt), `watching` (created read because the operator was
 * present) — and is the only field that tells the phone whether an unread row
 * is one the operator has never seen or one a surface saw for them. `null` on
 * an unread row.
 */
export interface NotificationItem {
	id: string;
	source: NotificationSource;
	priority: string;
	title: string;
	/** The first 160 characters of the body (or the ask's first question). */
	excerpt: string;
	created_at: number;
	updated_at: number;
	seq: number;
	revision: number;
	read: boolean;
	read_via: string | null;
	dismissed: boolean;
	repeat_count: number;
	/** The `notify` call's own collapse key. Absent on an ask row. */
	key?: string;
	/** The transcript entry the item was raised against. Absent on an ask row and
	 *  on a `notify` raised without a resolvable anchor. */
	anchor_id?: string;
	/** Detail only: the notify body's markdown and its links. */
	body_md?: string;
	links?: Array<{ label: string; url: string }>;
	session: NotificationSessionRef;
	projects: NotificationProjectRef[];
	ask: NotificationAskBlock | null;
	actions: NotificationActions;
	/** Waiting rows only, and passed through exactly as `api_asks` sends them:
	 *  whether a runtime is attached to that conversation right now, and whether
	 *  the ask survives a restart. Absent means the relay did not say. */
	runtime_live?: boolean;
	durable?: boolean;
}

/** The inbox counts riding the session list frame (`_list_frame`'s
 *  `notifications` block, contract §5.4). One store read publishes all three;
 *  the frame omits the block entirely when the relay is older than the route,
 *  which the app reads as UNKNOWN rather than zero. */
export interface NotificationsBlock {
	/** Every field optional: the core answers `{}` when its store cannot be read,
	 *  and a block with no counts is UNKNOWN — the badge then draws nothing. */
	unread_count?: number;
	waiting_count?: number;
	/** The unread asks among `waiting` — the other half of the badge. */
	waiting_unread_count?: number;
	high_water?: number;
}

/** `GET /api/notifications` (contract §5.2/§5.4).
 *
 * `waiting` is the OPEN ASKS array, unpaged and present only on the first page:
 * those are the items an agent is blocked on, so they are pinned above the
 * time-grouped updates rather than paged among them. `high_water` is the max
 * `seq` this answer could see — the through-token a mark-all write names, so a
 * gesture can only ever clear what the screen had actually loaded.
 */
export interface NotificationsResponse {
	items: NotificationItem[];
	/** Present on the FIRST page only; absent (never `[]`) on a cursor page and
	 *  under `state=dismissed`/`source=notify`, where the relay omits the key. */
	waiting?: NotificationItem[];
	/** Opaque, `null` on the last page. */
	next_cursor: string | null;
	unread_count: number;
	waiting_count: number;
	/** Present on the live relay (`a7d149e705`); absent means the relay does not
	 *  publish it, never zero. */
	waiting_unread_count?: number;
	high_water: number;
	/** The id/revision tokens this answer observed. A BULK write must echo them
	 *  (the live route refuses one without), which is what bounds a mark-all to
	 *  the events the screen actually held. */
	observed?: NotificationObservedToken[];
}

/** One id at one revision, as the list answer reports what it observed. */
export interface NotificationObservedToken {
	id: string;
	revision: number;
}

/** One title/excerpt a row carried at a revision (`history` in the detail).
 *  Durable read history is kept by the store (decisions, presence correction),
 *  so the phone can show what an updated item said before it collapsed. */
export interface NotificationHistoryEntry {
	revision: number;
	at: number;
	title: string;
	excerpt: string;
}

/** The source conversation, at detail depth: `live_state` and `cwd` come from
 *  the same catalogue read the session routes use. `live_state` is a string
 *  because a newer relay may publish a state this build does not know. */
export interface NotificationDetailSession {
	id: string;
	title: string;
	agent_id: string;
	/** Liveness as the relay publishes it (`SessionFacts.get`). */
	live?: boolean;
	/** The other producer's name for the same fact; either may arrive, so neither
	 *  is required (the core sends `live` and no `live_state`). */
	live_state?: string;
	cwd: string;
}

/** The transcript anchor's excerpt, bounded and redacted by the relay. `null`
 *  when the entry could not be resolved — honest absence, never a blank string
 *  the phone would draw as an empty quote. */
export interface NotificationAnchorRef {
	id: string;
	excerpt: string;
}

/** `GET /api/notifications/{id}` (contract §5.2). `asks` is that conversation's
 *  asks INCLUDING settled ones (`session_asks`), which is the one place a
 *  settled ask appears — the reel shows open ones only. */
export interface NotificationDetailResponse {
	item: NotificationItem;
	history: NotificationHistoryEntry[];
	session: NotificationDetailSession;
	anchor: NotificationAnchorRef | null;
	projects: NotificationProjectRef[];
	asks: RelayAskRow[];
}

/** One ask as the relay's detail relays it (the core's stored row, verbatim).
 *  Only `ask_id` is guaranteed; a question may carry its text and nothing else. */
export interface RelayAskRow {
	ask_id: string;
	session_id?: string;
	cwd?: string;
	status?: string;
	created_at?: number;
	expires_at?: number;
	timeout_s?: number;
	urgent?: boolean;
	delivered?: boolean;
	questions?: Array<{
		id?: string;
		header?: string;
		question?: string;
		/** NORMALISED by the reader: the wire carries either a bare label string
		 *  (older projections) or the producer's `{label, description?}` mapping,
		 *  and `relayAskRowSchema` folds both into this one shape. */
		options?: AskOption[];
		multi?: boolean;
		secret?: boolean;
		persist?: boolean;
	}>;
	answers?: Record<string, string[]>;
}

/** One id a write refused, with the relay's own reason. `stale_revision` and
 *  `live_ask` are the two the client must be able to explain to the reader: the
 *  row moved, or the thing cannot be dismissed at all. */
export interface NotificationWriteSkip {
	id: string;
	reason: string;
}

/** The answer to `PATCH /api/notifications` and `POST /api/notifications/seen`,
 *  one shape for both (contract §5.2). `changed` is what the store actually
 *  moved — a client that assumes its whole selection landed is claiming a write
 *  the relay may have skipped. */
export interface NotificationWriteResponse {
	changed: string[];
	skipped: NotificationWriteSkip[];
	unread_count: number;
	high_water: number;
}

/** `GET /api/push/conversation/{handle}` — a push tap's opaque handle resolved to
 *  its conversation. A handle this machine cannot mint for a conversation it
 *  still offers is a clean 404, never a 500 (local-operator `daemon.py`
 *  `api_push_conversation`, ADR 0006 §3.1/§6.7). */
export interface PushConversationResponse {
	session_id: string;
}

/** `POST /api/push/register` — one device recorded, idempotent on identity
 *  (local-operator `push_devices.register`, ADR 0006 §3.1). `device_key` is
 *  returned ONCE, in this response only: the Settings surface stores it in the
 *  keystore and no route ever echoes it again. `registered_at` is the RECORD's
 *  own stamp, not the request's clock — a re-register keeps it. */
export interface PushRegisterResponse {
	ok: true;
	device_id: string;
	device_key: string;
	registered_at: number;
	/** The SAME opaque value as the `computer` field on this computer's
	 *  attention and completion pushes (local-operator #4050, v0.106.0). Omitted
	 *  when the daemon has no live, current cloud binding; absence means "no
	 *  mapping", never "unchanged". */
	computer_handle?: string;
}

/** One row of `GET /api/push/devices` (local-operator `push_devices.list_devices`).
 *  Exactly the ADR's shape: `environment` and `install_id` are excluded by the
 *  core on purpose, and `name` / `credential_live` / `last_authenticated_at`
 *  are absent on rows an earlier build wrote — absence is the truth, never a
 *  null to special-case. `state` is the core's vocabulary: `live | expired |
 *  unpaired | revoked` (the descriptions are the product's own words,
 *  `push_devices.STATE_DESCRIPTIONS`). */
export interface PushDeviceRow {
	device_id: string;
	platform: string;
	app_version: string;
	registered_at: number;
	last_seen_at: number;
	state: string;
	name?: string;
	credential_live?: boolean;
	last_authenticated_at?: number;
}

/** `GET /api/push/devices` — the Settings list. `precedence` is the resolver's
 *  own string (`"revoked > unpaired > expired"`), rendered from the table the
 *  state resolver walks, so a legend cannot drift from the rows. */
export interface PushDevicesResponse {
	devices: PushDeviceRow[];
	precedence: string;
}

/** `DELETE /api/push/devices/{device_id}` — revokes the device and answers
 *  `{"ok": true}`. A TOMBSTONE, not a row removal: the row stays with
 *  `revoked_at` set (`push_devices.revoke` — that is what makes a revoke stick
 *  for the same `install_id` instead of being undone by the app's next launch),
 *  and the route is idempotent: an unknown or already-revoked id answers this
 *  same shape rather than refusing. ("Pinned" is not a device concept.) */
export interface PushDeviceDeleteResponse {
	ok: true;
}

export interface PinResponse {
	ok: true;
	/** The state the store read back, not the state asked for. */
	pinned: boolean;
}

export interface StartSessionResponse {
	ok: true;
	pid: number;
	session_id: string;
}

export interface ResumeSessionResponse {
	ok: true;
	pid: number;
	session_id: string;
}

/* ------------------------------------------------------------------- projects */

/**
 * One milestone, with a status the RELAY derived.
 *
 * `status` is never computed on the phone: `local_operator/projects.py`
 * `milestone_status` decides it (`completed` when `completed_at` is set, else
 * `overdue` when `target_date` has passed, else `upcoming`) and every relay
 * reader — the tool, the desktop, the phone daemon — calls that one function.
 * Re-deriving it from the dates here would let a chip in this app disagree with
 * a line in a tool result about which milestone is late, which is the exact
 * disagreement the single derivation exists to prevent.
 */
export interface ProjectMilestone {
	name: string;
	target_date: string | null;
	completed_at: string | null;
	/** Closed on purpose: the relay's own model declares this `Literal`, so an
	 *  unknown value is a protocol change the client should hear about rather
	 *  than silently render. */
	status: "completed" | "overdue" | "upcoming";
}

/** One stored attachment on a history entry. `path` is the stored copy's
 *  location and resolves on the MACHINE that serves the payload, not on the
 *  phone — this client renders its name and size and never its path. */
export interface ProjectAttachment {
	name: string;
	kind: string;
	path: string;
	bytes: number;
	added_at: string;
}

/** One append-only history entry, newest last (the store's own order). */
export interface ProjectUpdate {
	at: string;
	text: string;
	by: string;
	attachments: ProjectAttachment[];
}

/**
 * One row of `GET /api/projects` (local-operator
 * `server/models/desktop_projects.py` `ProjectSummary`, field for field).
 *
 * Two fields are the relay's arithmetic, never the client's:
 * `milestones_completed`/`milestones_total` are counted server-side, and
 * `live_sessions` comes from ONE machine-wide runtime scan per listing call —
 * so the board's count and the detail view's per-session dots read the same
 * number. `coordination_sessions` is a "filed by" count only; it is never added
 * to `sessions` (which IS the work set) and a renderer must not paint it as a
 * worker count.
 *
 * `description` is clamped by the relay to the listing row's own cell budget —
 * the full text is `ProjectView.description`, which the detail route serves and
 * which is NOT clamped.
 */
export interface ProjectSummary {
	id: string;
	name: string;
	description: string;
	owner: string | null;
	team: string | null;
	title: string | null;
	/** Open on purpose: a status a newer relay invented must still render (its
	 *  own trailing section) rather than vanish or crash a section sort. */
	status: string;
	tags: string[];
	start_date: string | null;
	target_date: string | null;
	completed_at: string | null;
	estimate: number | null;
	estimate_unit: string;
	milestones_completed: number;
	milestones_total: number;
	sessions: number;
	live_sessions: number;
	coordination_sessions: number;
	/** The relay's staleness verdict, computed from the configured window — the
	 *  client never compares `progress_updated_at` against its own clock. */
	progress_stale: boolean;
	progress_updated_at: number | null;
	progress_refreshed_at: number | null;
	progress_refreshed_by: string;
	updated_at: number;
}

/**
 * The full record — `GET /api/projects/{key}` and every write's own answer.
 *
 * `sessions` here is the work set (session ids); `coordination_sessions` is the
 * filing provenance list and is never a working link. Unlike the summary,
 * `description` carries the store's full text.
 */
export interface ProjectView {
	id: string;
	name: string;
	description: string;
	owner: string | null;
	team: string | null;
	title: string | null;
	status: string;
	progress: string;
	progress_updated_at: number | null;
	progress_reported_by: string;
	progress_refreshed_at: number | null;
	progress_refreshed_by: string;
	progress_stale: boolean;
	tags: string[];
	sessions: string[];
	coordination_sessions: string[];
	created_at: number;
	updated_at: number;
	start_date: string | null;
	target_date: string | null;
	completed_at: string | null;
	estimate: number | null;
	estimate_unit: string;
	milestones: ProjectMilestone[];
	updates: ProjectUpdate[];
}

/**
 * One linked session row of the composed detail view.
 *
 * `role` separates the two sets: a `work` row carries every liveness fact, while
 * a `coordination` row ("filed by") carries NONE — no `runtime`, no `subagents`,
 * no `todos` — so a renderer that gates its liveness chrome on those fields
 * cannot paint a filing as a worker. `runtime: null` is therefore the WIRED
 * shape of a coordination row, not an error.
 *
 * For `subagents` and `todos`, `null` means UNKNOWN and must never be rendered
 * as `0` (no roster sidecar, no persisted snapshot). `runtime.state` is one of
 * `live` / `wedged` / `stale` / `stopped`, and `stopped` means no runtime record
 * at all — the ordinary state of a session the operator finished with.
 */
export interface LinkedSession {
	session_id: string;
	role: "work" | "coordination";
	exists: boolean;
	title: string | null;
	created_at: number | null;
	archived: boolean;
	runtime: Record<string, unknown> | null;
	subagents: Record<string, unknown> | null;
	todos: Record<string, unknown> | null;
}

/** `GET /api/projects` — the listing, in the relay's board order. */
export interface ProjectsResponse {
	projects: ProjectSummary[];
}

/** `GET /api/projects/{key}` — one row plus its linked sessions. */
export interface ProjectDetailResponse {
	project: ProjectView;
	links: LinkedSession[];
}

/**
 * A project write that answers with the row's SUMMARY — `POST /api/projects`
 * today (and `PATCH`/`links` when a later slice adds them).
 *
 * The answer is a summary rather than the view for the same reason the listing
 * is: the write changed the row, not the row's milestones or links, and a
 * caller that needs those re-reads the detail. `ok: true` is the relay's own
 * literal (`create_payload` returns `{"ok": True, …}`) and is checked rather
 * than assumed, so a refusal body can never be read as a success.
 */
export interface ProjectWriteResponse {
	ok: true;
	project: ProjectSummary;
}

/**
 * `DELETE /api/projects/{key}` — the delete's answer.
 *
 * `deleted` is the relay's own field rather than something inferred from the
 * status: the route answers `{"ok": True, "deleted": True}` and this client
 * renders its outcome from what the relay said, not from a 2xx it hopes means
 * the row is gone.
 */
export interface ProjectDeleteResponse {
	ok: true;
	deleted: boolean;
}

/**
 * A milestone write's answer — `POST /api/projects/{key}/milestones` (add or
 * update, keyed by name) and `DELETE …/milestones/{name}`.
 *
 * The whole `ProjectView`, not the milestone: the route's answer is what the
 * milestone list re-renders from, and it carries the relay's derived statuses
 * (`milestone_status`) for every milestone, so a client that patched its own
 * copy from the request would be the second derivation this app has none of.
 */
export interface ProjectMilestoneResponse {
	ok: true;
	project: ProjectView;
}

/* ------------------------------------------------------------- schedules --- */

/**
 * One wake schedule row — one conversation's schedule, as the machine-wide
 * armed index sends it (`GET /api/schedules`; local-operator merge `5e59e0cd`,
 * `local_operator/mobile/schedules.py` mirroring `server/models/desktop_wakes.py`
 * field for field).
 *
 * `next_due_at` is epoch MILLISECONDS (the wire's clocks are mixed by design:
 * session clocks are seconds, every wake/monitor instant is milliseconds), and
 * the label is the client's to render — the desktop spent a measured defect on
 * a stray `× 1000`, so the unit is named here rather than inferred.
 *
 * `overdue_s` and `stale` come from the supervisor's own predicates (`wakes/
 * supervisor.py`), not from client arithmetic: a row can be overdue without
 * being stale (stale = past `STALE_AFTER_S`, the point the supervisor stops
 * engaging), and a surface that re-derived freshness said "1 armed, 10m
 * overdue" about a wake the supervisor had already given up on — the defect
 * class this field pair exists to close.
 */
export interface ScheduleWakeRow {
	id: string;
	/** The schedule's own prompt: what a delivery would carry. Empty is a real
	 *  state (a wake armed with no message), never an error. */
	message: string;
	next_due_at: number;
	every_ms: number | null;
	until_at: number | null;
	limit: number | null;
	fired_count: number;
	overdue_s: number;
	stale: boolean;
	/** Written by the session as it passes each instant; absent rather than
	 *  zeroed on an entry that predates them — a defaulted stamp is a
	 *  measurement the server never made. */
	last_fired_at: number | null;
	last_attempt_at: number | null;
}

/**
 * One wake-carrying conversation, with its schedules beneath it.
 *
 * One entry per SESSION rather than per schedule: the object a user opens is
 * the conversation, and a session may legally hold up to `MAX_WAKE_SCHEDULES`
 * (16) rows.
 */
export interface ScheduleWakeEntry {
	session_id: string;
	/** `resume.session_name`: the stored title, else the opening message, else a
	 *  floor composed of the shortened id and the cwd's basename. Never empty. */
	name: string;
	cwd: string;
	/** `""` for the user's own conversations, `"subagent"`/`"fork"`/`"team"` for
	 *  what the harness made — for grouping and labelling only, never hiding. */
	origin: string;
	updated_at: number;
	/** A conversation the operator STOPPED: its wakes stay armed but do not fire
	 *  until it is reopened. */
	dormant: boolean;
	/** The index has an entry and the session has no transcript on disk, so the
	 *  supervisor will refuse to engage it. Distinct from `dormant`: nothing is
	 *  parked here, the session is gone. */
	ghost: boolean;
	next_due_at: number | null;
	schedules: ScheduleWakeRow[];
}

/**
 * Whether anything on this machine would actually fire a cold wake.
 *
 * The index alone cannot answer that: the supervisor is a separate process
 * whose states — unsupported platform, plist written but launchd not
 * addressable, loaded-but-exited — are invisible from the files. A surface
 * that omitted this would invite a reader to trust a schedule nothing is
 * watching.
 */
export interface ScheduleSupervisorInfo {
	supported: boolean;
	running: boolean;
	/** The backend's own word for the state, shown verbatim. */
	detail: string;
	/**
	 * Whether the probe could speak about THIS store at all. A fourth field the
	 * contract names three of and the route sends anyway: on a store outside the
	 * real home (every sandboxed run) launchd cannot speak about it, and
	 * reporting `running: false` there would be a claim about someone else's
	 * domain. Optional, so a runtime that stops sending it reads as "the probe
	 * can speak" — the pre-field behaviour.
	 */
	verifiable?: boolean;
}

/** `GET /api/schedules`'s `wakes` half: every wake-carrying conversation. */
export interface ScheduleWakeListing {
	entries: ScheduleWakeEntry[];
	generated_at: number;
	/** Entries before the route's cap was applied, so a client can say "showing
	 *  200 of 205" rather than implying the store holds only what it was sent. */
	total: number;
	truncated: boolean;
	supervisor: ScheduleSupervisorInfo;
	/** The index DIRECTORY could not be listed. Distinguishable from an empty
	 *  store on purpose: "no wakes" over a store this process could not read is
	 *  a claim it has not earned, and the honest answer is that the read failed.
	 *  A surface that renders this as an empty list is the defect the field
	 *  exists to prevent. */
	read_error: boolean;
}

/**
 * One standing watch — one condition a conversation re-checks on an interval,
 * as the machine-wide armed index sends it (mirroring
 * `server/models/desktop_monitors.py`).
 *
 * The clock fields are best-effort and the contract says so: the index is only
 * rewritten on change events, not on every quiet tick, so `next_due_at`/
 * `due_in_s` are the last values a writer recorded and can be behind the live
 * schedule by up to a tick. The `state` word is what a surface leads with when
 * the two seem to disagree.
 */
export interface ScheduleMonitorRow {
	id: string;
	name: string;
	/** The session tool re-run each tick, and the exact arguments it is given. */
	tool: string;
	arguments: Record<string, unknown>;
	description: string;
	every_ms: number | null;
	until_at: number | null;
	notify: boolean;
	sort_lines: boolean;
	ignore: string[];
	cwd: string;
	created_at: number;
	next_due_at: number | null;
	last_check_at: number;
	checks: number;
	deliveries: number;
	consecutive_failures: number;
	disabled: boolean;
	disabled_reason: string;
	/** Seconds until `next_due_at` — NEGATIVE when the check is late, which is
	 *  ordinary between change events; `null` when no due time is recorded. */
	due_in_s: number | null;
	last_check_age_s: number | null;
	/** `"dormant"` | `"disabled"` | `"expired"` | `"armed"` — the CLI's
	 *  precedence (`cli._monitor_state_word`), passed through as an open string
	 *  so a newer runtime's word renders as its own, never mapped onto a known
	 *  one. */
	state: string;
	/** When an unavailable episode began (epoch ms; 0 = none). An episode is a
	 *  tool temporarily out of reach — an MCP server reconnecting — and it is
	 *  deliberately NOT a failure: the watch keeps retrying without counting
	 *  strikes. */
	unavailable_since: number;
	/** The §D6 health line every monitor surface shares (`monitors/store.py::
	 *  health_hint`), or `null` when there is nothing to say. Rendered, not
	 *  re-derived: the CLI, the agent tool and the TUI band read the same
	 *  sentence. */
	health: string | null;
}

/** One monitor-carrying conversation, with its monitors beneath it. */
export interface ScheduleMonitorEntry {
	session_id: string;
	name: string;
	cwd: string;
	origin: string;
	updated_at: number;
	dormant: boolean;
	ghost: boolean;
	next_due_at: number | null;
	monitors: ScheduleMonitorRow[];
}

/**
 * `GET /api/schedules`'s `monitors` half. Deliberately NO `supervisor` block:
 * monitors never engage a cold session (§10.4 — dormancy is the honest state),
 * so a supervisor-shaped field would advertise a watcher that does not exist.
 */
export interface ScheduleMonitorListing {
	entries: ScheduleMonitorEntry[];
	generated_at: number;
	total: number;
	truncated: boolean;
	read_error: boolean;
}

/**
 * `GET /api/schedules` — the machine-wide read of what is ARMED: every
 * conversation carrying wakes and monitors, in ONE answer.
 *
 * Index-backed like the asks aggregate and for the same reason — a schedule
 * outlives the runtime it was armed from, so this answers with nothing
 * running: one directory scan per store, no session opened and no owner
 * dialled. The two families share one route because they share every surface
 * they are drawn on (the TUI paints both into its single wake band), and two
 * routes would make the phone do two round trips for one screen.
 *
 * Read-only by design: arm, edit and cancel stay on the terminal/desktop plane
 * until the phone's write half ships.
 */
export interface SchedulesResponse {
	wakes: ScheduleWakeListing;
	monitors: ScheduleMonitorListing;
}

/* ------------------------------------------------------- checkpoint rail -- */

/**
 * `GET /api/sessions/{id}/checkpoints` — one conversation's rail ticks
 * (local-operator #2068, merge `ae6c9eb6`).
 *
 * The transcript rail's manifest, derived from the JOURNAL by
 * `session/transcript_index.py` — the same function the desktop rail calls —
 * and served in the desktop's own wire models (`server/models/desktop_sessions
 * .py`), so the two surfaces cannot drift. WHY A ROUTE AND NOT THE FRAMES: the
 * phone's projection is a bounded tail window, so a rail built from the
 * frames a phone happens to hold would silently mark only the tail of the
 * conversation — the manifest covers every turn, loaded or not. A conversation
 * nothing is serving still has its journal, so no runtime is needed.
 *
 * Read-only by design: the naming warm stays a desktop-plane spend, so a
 * completion's `naming` stays `pending` on this route until the desktop (or a
 * future write half) names it.
 */

/** What one rail tick is: a user message or a completed agent turn. Closed:
 *  the two shapes are the rail's whole vocabulary, and a clock on the phone
 *  cannot draw a third meaningfully. */
export type CheckpointKind = "user" | "completion";

/** A completion tick's outcome. `open` is the live tail that has no evidence
 *  of settling yet — the rail paints it as an in-progress dot rather than a
 *  tick. The other three are the attention marker's own kinds; `null` (no
 *  word on the wire) must not be read as `complete`. */
export type CheckpointOutcome = "complete" | "error" | "interrupted" | "open";

/** The manifest's own lifecycle state. `building` means a scan is in flight
 *  and `checkpoints` carries the previous scan where one exists (the client
 *  polls); `error` means the last refresh failed inside its cooldown — a
 *  journal that fails to read must never render as "no checkpoints". `stale`
 *  is reserved for a manifest deliberately served out of date (no caller emits
 *  it today; it reads like `building`); `unsupported` is the peer/remote
 *  degradation the phone route cannot produce (an unknown session is a `404`
 *  before the derivation runs). */
export type CheckpointIndexState =
	| "ready"
	| "building"
	| "stale"
	| "error"
	| "unsupported";

/** The naming overlay's state. `pending` is the pre-generation state the rail
 *  would poll on; on this route nothing warms names, so `pending` is where a
 *  completion stays until the desktop names it. */
export type CheckpointNamingState = "ready" | "pending" | "unavailable";

/** The naming overlay for one completion checkpoint. Non-ready states carry
 *  null `name`/`summary` keys — present-as-null, never absent — so a client
 *  cannot tell "not named yet" from "field this build does not know". */
export interface CheckpointNaming {
	state: CheckpointNamingState;
	name: string | null;
	summary: string | null;
}

/** One rail tick. `id` is a REAL journal entry id — the user row, or the
 *  turn's closing ANSWER row (falling back to the last message row only when
 *  the turn has no answer) — so a future click-to-jump needs no translation
 *  and forks keep their checkpoints. `seq` is the journal row ordinal (0-based),
 *  which is what places a tick proportionally in the rail WITHOUT loading the
 *  row; `turn` is 1-based. `outcome` is null unless the turn's own completion
 *  marker carried a kind, and `open` on the live unsettled tail. `naming` is
 *  present on completions only — user ticks have nothing to name (`null`, not
 *  an absent key). */
export interface CheckpointEntry {
	id: string;
	kind: CheckpointKind;
	turn: number;
	ts: number;
	seq: number;
	text: string;
	outcome: CheckpointOutcome | null;
	naming: CheckpointNaming | null;
}

/** The manifest's state block. `built_at` is the index cache file's mtime —
 *  the moment the served scan was written, not the moment this request read
 *  it. */
export interface CheckpointIndex {
	state: CheckpointIndexState;
	built_at: number | null;
}

export interface CheckpointManifest {
	session_id: string;
	index: CheckpointIndex;
	checkpoints: CheckpointEntry[];
}

/* ------------------------------------------------------------------- library */

/**
 * The Library wire (`docs/design/library.md` §4 in `local-operator`).
 *
 * The relay serves the desktop route's semantics under `/api/library` with
 * `display=True`: every path here is the DISPLAY form (`~/…`), and `ref.path`
 * — the absolute path the desktop reads — is deliberately absent from this
 * projection. A client that needs bytes asks the id-scoped content route rather
 * than inventing a path, which is also what keeps the absolute path off a phone.
 *
 * These declarations are hand-authored from the frozen contract because the
 * relay half had not landed when this client slice was written; the schemas in
 * `schemas.ts` are the runtime reading, and the mock relay in
 * `tools/mock-relay/library.ts` is the executable stand-in.
 */
export type LibraryKind =
	| "image"
	| "audio"
	| "video"
	| "pdf"
	| "pptx"
	| "docx"
	| "markdown"
	| "html"
	| "spreadsheet"
	| "text"
	| "code"
	| "other";

/** The sidebar bucket, a projection of `kind` (many kinds share `document`). */
export type LibraryCategory =
	| "image"
	| "sound"
	| "document"
	| "presentation"
	| "video"
	| "spreadsheet"
	| "code"
	| "other";

export type LibraryOriginGroup = "generated" | "created" | "mentioned";

export type LibrarySort =
	| "recent"
	| "name"
	| "kind"
	| "size"
	| "created"
	| "modified"
	| "organized";

export interface LibraryTagRef {
	id: string;
	name: string;
	category: string;
}

/** A tag in the catalogue listing, carrying the number of assets it names. */
export interface LibraryTag extends LibraryTagRef {
	created_by: string;
	count: number;
	created_at: number;
	updated_at: number;
}

export interface LibraryAssetRef {
	type: "path" | "artifact";
	/** The display form: `~/x.png`, or a digest label for artifact refs. */
	display_path: string;
	digest: string | null;
	content_type: string | null;
}

export interface LibraryOccurrence {
	session_id: string;
	session_title: string;
	origin: string;
	tool: string;
	at: number;
	intent: string | null;
	/** The journal sequence window the occurrence came from; 0 when the scanner
	 *  could not attribute one. */
	first_seq: number;
	last_seq: number;
	child_id: string | null;
	label: string | null;
}

export interface LibraryChat {
	session_id: string;
	title: string;
	updated_at: number;
}

export interface LibraryPreview {
	state: "ready" | "unsupported";
	mime_type: string;
	pages: number | null;
}

export interface LibraryOrganized {
	at: number;
	by: string;
	confidence: number | null;
}

export interface LibraryAsset {
	id: string;
	ref: LibraryAssetRef;
	name: string;
	derived_name: string;
	description: string;
	kind: LibraryKind;
	category: LibraryCategory;
	origin: string;
	origin_group: LibraryOriginGroup;
	origins: string[];
	tags: LibraryTagRef[];
	primary_tag: string | null;
	/** Null is "the scanner has not measured it", never 0. */
	size_bytes: number | null;
	width: number | null;
	height: number | null;
	duration_s: number | null;
	created_at: number;
	modified_at: number;
	last_seen_at: number;
	/** False when the file the row names has disappeared since the scan. The row
	 *  is retained on purpose (metadata survives), so the screen must say the
	 *  bytes are gone rather than render a broken preview. */
	exists: boolean;
	highlighted: boolean;
	highlight_why: string | null;
	occurrences: LibraryOccurrence[];
	session_count: number;
	chat: LibraryChat | null;
	preview: LibraryPreview;
	organized: LibraryOrganized | null;
	locked: boolean;
	favorite: boolean;
	archived: boolean;
}

export interface LibraryCounts {
	category: Record<string, number>;
	origin_group: Record<string, number>;
	kind: Record<string, number>;
}

export interface LibraryScan {
	sessions_total: number;
	sessions_scanned: number;
}

export interface LibrarianStatus {
	enabled: boolean;
	session_id: string;
	paused: boolean;
	last_run_at: number;
	last_summary: string;
}

export interface LibraryListResponse {
	state: "ready" | "building";
	revision: number;
	total: number;
	counts: LibraryCounts;
	tags: LibraryTag[];
	rows: LibraryAsset[];
	next_cursor: string | null;
	cursor_reset: boolean;
	scan: LibraryScan;
	/** Absent until the Librarian ships; `null` is the honest answer, not an
	 *  invented "disabled" object. */
	librarian: LibrarianStatus | null;
}

export interface LibraryTagsResponse {
	tags: LibraryTag[];
}

export interface LibraryTagResponse {
	tag: LibraryTag;
}

export interface LibraryChatResponse {
	asset_id: string;
	chat: LibraryChat | null;
	/** True when a DELETE removed an existing link (a DELETE with nothing to
	 *  remove answers `false`, not an error). */
	cleared: boolean;
}

/** `POST /api/sessions/{session_id}/operator/challenge` 200 body
 *  (`local_operator/mobile/daemon.py`, `api_operator_challenge` return). */
export interface OperatorChallengePayload {
	challenge: string;
	expires_s: number;
	session_id: string;
	/** The daemon also accepts `"answer"` and `"location"` challenges; card
	 *  approvals use `"approve"`. */
	action: "approve" | "loosen" | "answer" | "location";
	request_id: string;
}

/** `GET /api/pair/{device_id}` body (`api_pair_status`). When `paired` is false
 *  the daemon echoes the path segment verbatim as `device_id`, so `device_id`
 *  is not restricted to 32 hex characters for an unpaired answer. */
export interface PairingStatusPayload {
	paired: boolean;
	device_id: string;
	certificate?: string;
	operator_key_id?: string;
	operator_spki?: string;
	scope?: string[];
	exp?: number;
	name?: string;
	authority_ready?: boolean;
}

/** `GET /api/pair/availability` body (`pair_requests.availability`). */
export interface PairAvailabilityPayload {
	available: boolean;
	reason: string;
}

/** `POST /api/pair/request` claim (200) body (`pair_requests._claim`). */
export interface PairClaimPayload {
	nd: string;
	computer_id_pub: string;
	anchor?: {
		key_id: string;
		spki_fp: string;
		statement_digest: string;
	};
	expires_at?: number;
}

/** `POST /api/pair/request` filing (201) record as the phone reads it
 *  (`pair_requests.file_request` → `approvals.create_request`). */
export interface PairRecordPayload {
	approval_id: string;
	request_id: string;
	state: string;
	expires_at?: number;
	device?: { device_id?: string };
	what?: {
		pair_phone?: {
			via?: { route?: string; account?: string; attested?: string };
			computer_id_pub?: string;
		};
	};
}

/** `GET /api/pair/request/{request_id}` body (`pair_requests.request_status`). */
export interface PairRequestStatusPayload {
	state: string;
	reason: string;
	mode?: "confirm" | "code";
	device_id?: string;
	expires_at?: number;
}

/** `POST /api/pair/request/{request_id}/withdraw` 200 body
 *  (`pair_requests.withdraw_request`). */
export interface PairWithdrawPayload {
	state: string;
}

/** Legacy `POST /api/pair` 200 body (`api_pair` code claim; not used by the
 *  native terminal-free flow, declared so fixtures classify by schema). */
export interface PairCodeClaimPayload {
	ok: true;
	device_id: string;
}
