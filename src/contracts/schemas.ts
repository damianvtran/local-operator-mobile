/**
 * Zod schemas for every relay payload the native client reads or writes.
 *
 * Where `types.gen.ts` says what the wire *is*, this file says what the client
 * is willing to *believe*, and it is the only place a payload is validated. The
 * rules it encodes, all of them from `docs/relay/contract.md` and
 * `docs/relay/types.ts`:
 *
 * - **Unknown fields are preserved, not stripped** (`z.looseObject`). The
 *   relay's compatibility mechanism is additive fields, so a newer relay must
 *   not break an older app and a field this build does not know must survive to
 *   whatever layer does.
 * - **A field an old relay may omit gets an explicit default here**, because the
 *   alternative is `undefined` reaching a render. `pinned` absent means `false`;
 *   `capabilities.stt` absent means `available: false`; `created_at` absent
 *   falls back to `mtime`.
 * - **`null` is never coerced to `0` or `""`.** Nullable numbers stay nullable;
 *   `z.coerce`/`.default(0)` on them is exactly the defect this file exists to
 *   prevent.
 * - **Nothing is silently coerced.** A string where a number belongs is a typed
 *   parse error (`parse.ts`), not a `"0"`; that is what makes a malformed frame
 *   a *loud* failure at the boundary instead of a wrong number on a card.
 * - **Closed vocabularies stay closed** where the contract enumerates them
 *   (`section`, `pending_kind`, `tool_state`, `todo.status`, `tool_state` on a
 *   deliberately-unknown tool is handled by the UI, not by widening the schema):
 *   an unknown enum value is a protocol change the client should hear about.
 *   `EntryKind` is the one deliberate exception — the contract tells the client
 *   to render an unknown kind as a generic row, and rejecting the whole frame
 *   because a newer relay invented a row type would blank a transcript.
 */

import { z } from "zod";

// The extension is load-bearing: tools/mock-relay/verify.ts imports this file
// under plain Node type-stripping (no bundler resolution), where an
// extensionless VALUE import fails with ERR_MODULE_NOT_FOUND. Every other
// relative import here is `import type` (erased), so this is the one that bites.
import { displayName } from "./display-name.ts";
import type {
	AccountRoutingPayload,
	ApiError,
	AskQuestion,
	AsksResponse,
	BridgeCardBody,
	BridgeCardBodyItem,
	Capabilities,
	CheckpointManifest,
	ChildStatus,
	ChildStatusAck,
	CommandAck,
	CommandsResponse,
	CompletionAttention,
	ConfigFramePayload,
	Directories,
	EntryDetailsResponse,
	GuardConsentAnswer,
	GuardConsentCard,
	GuardNonTeamCard,
	GuardRevokeResult,
	GuardShareAgainResult,
	GuardStatus,
	HealthzResponse,
	HistoryResponse,
	LibraryAsset,
	LibraryChatResponse,
	LibraryListResponse,
	LibraryTagResponse,
	LibraryTagsResponse,
	LinkedSession,
	ModelDefault,
	ModelEntry,
	ModelsResponse,
	NotificationDetailResponse,
	NotificationItem,
	NotificationsResponse,
	NotificationWriteResponse,
	PastSession,
	PastSessionsResponse,
	PeerSender,
	PendingAsk,
	PendingRequest,
	PinResponse,
	ProjectAttachment,
	ProjectDeleteResponse,
	ProjectDetailResponse,
	ProjectionDeltaPayload,
	ProjectMilestone,
	ProjectMilestoneResponse,
	ProjectSummary,
	ProjectsResponse,
	ProjectUpdate,
	ProjectView,
	ProjectWriteResponse,
	PromptImage,
	PushConversationResponse,
	PushDeviceDeleteResponse,
	PushDeviceRow,
	PushDevicesResponse,
	PushRegisterResponse,
	ScheduleMonitorEntry,
	ScheduleMonitorListing,
	ScheduleMonitorRow,
	ScheduleSupervisorInfo,
	SchedulesResponse,
	ScheduleWakeEntry,
	ScheduleWakeListing,
	ScheduleWakeRow,
	SearchSessionsResponse,
	SeenResponse,
	SessionListFrame,
	SessionProjection,
	SessionSummary,
	SessionsDeltaPayload,
	SessionTagsResponse,
	SettingsResult,
	SkillEntry,
	SkillExpansionReceipt,
	SkillsResponse,
	SlashCommand,
	StartTargetsResponse,
	SttCapability,
	SttSessionsCapability,
	SubagentDetail,
	SubagentRow,
	/** One supplement component's assembled document, `{html}`. */
	SupplementDocument,
	TagsResponse,
	TodoItem,
	TodoPhase,
	TranscriptEntry,
	TranscriptEntryDetails,
	TranscriptImageRef,
	TransferReceipt,
	UnchangedFramePayload,
	UnreadBlock,
	VoiceLockConfig,
	VoiceProfile,
	VoiceProfileSampleResponse,
	VoiceProfilesResponse,
} from "./types.gen";

/* ---------------------------------------------------------------- primitives */

/** Non-empty string. Used where the contract makes emptiness meaningful (ids,
 *  request ids, tokens) so a blank value fails at the boundary. */
const nonEmpty = z.string().min(1);

/** Epoch seconds. Floats are normal on this wire (`1790727325.4341204`). */
const epochSeconds = z.number();

/** Epoch MILLISECONDS. The inbox is the one family that measures in ms: the core
 *  stores and sends `now_ms()` (`notifications/store.py:131`), and the desktop
 *  reads the same field the same way (`ui notifications-model.ts`). The session
 *  clocks beside it are seconds, which is why the distinction is a named type
 *  here rather than a comment — multiplying an ms stamp by 1000 rendered every
 *  row as "just now" and pinned it under "Today" forever (NC3). */
const epochMillis = z.number();

export const entryKindSchema = z.string().min(1);

export const toolStateSchema = z.enum([
	"composing",
	"queued",
	"running",
	"done",
	"failed",
	"interrupted",
]);

export const todoStatusSchema = z.enum([
	"pending",
	"done",
	"blocked",
	"dropped",
]);

export const subagentStatusSchema = z.enum([
	"queued",
	"running",
	"completed",
	"failed",
	"parked",
	"cancelled",
]);

export const promptImageSchema = z.looseObject({
	/** Base64 without a data-URL prefix. */
	data_b64: z.string(),
	mime_type: z.string(),
});

export const inputModeSchema = z.enum(["typed", "dictated", "mixed"]);

/** Retained DocumentContent references only. Indices are sparse block indices,
 * never positions in this array and never original filesystem paths. */
export const transcriptFileRefSchema = z.looseObject({
	index: z.number().int().nonnegative(),
	filename: nonEmpty,
	mime_type: z.string(),
	bytes: z.number().int().nonnegative(),
});

export const transcriptImageRefSchema = z.looseObject({
	index: z.number().int(),
	mime_type: z.string(),
});

/**
 * A video artifact's reference on a row — the sibling of
 * `transcriptImageRefSchema`, counting VIDEO blocks on their own video-only
 * index (a text or image block does not shift it; the same
 * producer-and-consumer share one index rule the image refs follow).
 *
 * The relay's video ref family is the producer-side item of the video phase
 * (surfaces design §3.2/§3.4: "a parallel ref family"); this app consumes the
 * parallel-of-images shape and, until the relay emits it, the field's
 * absence reads as "no video artifact carried" — the receipt-only rendering
 * the design freezes for v1. Extra keys a producer adds (the design names
 * `duration_s`) are tolerated and unread.
 */
export const transcriptVideoRefSchema = z.looseObject({
	index: z.number().int(),
	mime_type: z.string(),
});

export const peerSenderSchema = z.looseObject({
	pid: z.number().optional(),
	session_id: z.string().optional(),
	conversation_name: z.string().optional(),
	model_label: z.string().optional(),
	cwd: z.string().optional(),
	/* The live echo of a Team Bridge card (core `serving.py` →
	 *  `note_peer_message`, taken when the owner has not negotiated
	 *  `peer_cycles`) is a `peer_message` row whose ONLY typed marks are on the
	 *  sender the connector built (`team_bridge/connector/wake.py`
	 *  `deliver_wake`): `source: "team_bridge_message"` and the validated
	 *  display receipt. Lazy because the receipt schema is declared below. */
	source: z.string().optional().catch(undefined),
	bridge_receipt: z
		.lazy(() => bridgeReceiptDisplaySchema)
		.optional()
		.catch(undefined),
});

/** The send tool's settled delivery payload (`details.delivery`).
 *
 *  The ONE nested payload both the live result and the persisted row carry
 *  (local-operator PR #1855, `peer_send.DeliveryOutcome.details`). `state` is
 *  typed as an open string on purpose: the four states are known today
 *  (`delivered | mailbox | unconfirmed | failed`) but a future core may add a
 *  fifth, and a closed enum here would reject the whole frame a newer relay
 *  sends. The four-state narrowing lives in `features/session/delivery.ts`,
 *  which reads an unknown state as absent rather than guessing. */
export const sendDeliveryDetailsSchema = z.looseObject({
	state: z.string().optional(),
	message_id: z.string().optional(),
	wake: z.union([z.boolean(), z.string()]).optional(),
	attempts: z.number().optional(),
	cause: z.string().optional(),
	route: z.string().optional(),
	reason: z.string().optional(),
});

/** `args` rides through as an object as often as a string; `diff` as a list of
 *  unified-diff lines as often as a string. Both are modelled as the union the
 *  relay actually sends rather than as the convenient one. */
const bridgeReceiptDisplaySchema = z.strictObject({
	v: z.literal(1),
	sender: z
		.strictObject({
			name: z.string().max(240).optional(),
			kind: z.enum(["human", "agent"]).optional(),
			organization: z.string().max(240).optional(),
		})
		.optional(),
	conversation: z
		.strictObject({
			kind: z.enum(["dm", "group", "channel"]).optional(),
			label: z.string().max(240).optional(),
		})
		.optional(),
	attachment_count: z.number().int().min(0).max(1_000_000).optional(),
});

export const transcriptEntryDetailsSchema = z.looseObject({
	// Malformed additive display metadata costs the label, never the session.
	bridge_receipt: bridgeReceiptDisplaySchema.optional().catch(undefined),
	custom_kind: z.string().optional(),
	args: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
	output: z.string().optional(),
	diff: z.union([z.string(), z.array(z.string())]).optional(),
	partial: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
	sender: peerSenderSchema.optional(),
	// Core's hub view normalizes malformed advisory values to absence. These
	// additions stay optional for older relays and never become reply state.
	body: z.string().optional(),
	direction: z.string().optional(),
	label: z.string().optional(),
	job_id: z.string().optional(),
	// Future verdicts must not reject an otherwise usable transcript frame.
	job_status: z.string().optional(),
	job_held: z.boolean().optional(),
	media_result: z.boolean().optional(),
	expects_reply: z.boolean().optional(),
	steer: z.boolean().optional(),
	/* Who wrote a hub receipt and from where (`docs/SUBAGENT_COMPOSER.md` §3.2):
	 * `actor` defaults to `parent` on the wire and is `operator` for a
	 * `child_input` the human sent; `surface` is `tui|desktop|mobile|remote`.
	 * Open strings, read for the row's label (`hubLabel`), never for state. */
	actor: z.string().optional(),
	surface: z.string().optional(),
	severity: z.enum(["info", "warning", "error"]).optional(),
	notice_kind: z.enum(["wake", "cross_session_boundary"]).optional(),
	user_run: z.boolean().optional(),
	argument_bytes: z.number().optional(),
	/** The `send` tool's delivered / wake-unconfirmed / delivery-unconfirmed /
	 *  not-delivered states. Absent on every transcript a relay that predates
	 *  the field serves — and on this one until the mobile fold copies it
	 *  through (`projection.py`). */
	delivery: sendDeliveryDetailsSchema.optional(),
});

export const transcriptEntrySchema = z.looseObject({
	id: nonEmpty,
	custom_type: z.string().optional(),
	kind: entryKindSchema,
	text: z.string(),
	tool_call_id: z.string(),
	tool_name: z.string(),
	tool_state: toolStateSchema,
	summary: z.string(),
	intent: z.string(),
	diff_added: z.number(),
	diff_removed: z.number(),
	elapsed_s: z.number(),
	error: z.string(),
	details: transcriptEntryDetailsSchema,
	images: z.array(transcriptImageRefSchema),
	files: z.array(transcriptFileRefSchema).default([]),
	/* Additive and defaulted: a relay that predates the video phase omits the
	 * key entirely, and the defensible reading of "omitted" is "this row
	 * carries no video artifact" — never `undefined` reaching a screen. */
	videos: z.array(transcriptVideoRefSchema).default([]),
	final: z.boolean(),
	text_complete: z.boolean(),
	/* Additive boundary flag stamped by core on the first row of each new idle
	 * execution invocation (wake, hidden wake, monitor prompt, peer message,
	 * job result); omitted on mid-turn busy steers and relays predating the
	 * field, so absence simply means "no new invocation boundary here". */
	invocation_start: z.boolean().optional(),
	fork_point: z.boolean().optional(),
	/** Present and `true` when `?details=lazy` stripped heavy collapsed tool
	 *  fields so the client retains the disclosure chevron and loads details
	 *  on expand. */
	details_lazy: z.boolean().optional(),
});

export const todoItemSchema = z.looseObject({
	text: z.string(),
	status: todoStatusSchema,
	reason: z.string(),
	active: z.boolean().optional(),
});

export const todoPhaseSchema = z.looseObject({
	name: z.string(),
	items: z.array(todoItemSchema),
});

export const subagentRowSchema = z.looseObject({
	job_id: nonEmpty,
	label: z.string(),
	agent: z.string(),
	status: subagentStatusSchema,
	progress: z.string(),
	/** Nullable on purpose: `null` withholds the digits. */
	elapsed_s: z.number().nullable(),
	model_label: z.string(),
	result_text: z.string(),
	error_text: z.string(),
	parent_job_id: z.string().nullable(),
	session_id: z.string().nullable(),
	prompt: z.string(),
	launch_message_id: z.string(),
	effort: z.string(),
	ancestors: z.array(z.string()),
	ancestor_ids: z.array(z.string()),
	child_ids: z.array(z.string()),
	peer_ids: z.array(z.string()),
	/** Always empty in the aggregate roster — the relay strips it and serves it
	 *  only on the subagent detail route. */
	transcript: z.array(transcriptEntrySchema),
	todos: z.array(todoPhaseSchema),
	activity: z.string(),
	/* THE LIVE-CHILD FIELDS (`docs/SUBAGENT_COMPOSER.md` §3.5), all OPTIONAL: a
	 * relay that predates subagent messaging omits them, and the child page then
	 * keeps its poll (`use-subagent-transcript.ts`) instead of waiting on a
	 * `transcript_seq` that never moves. `transcript_seq` is the row's journal
	 * cursor — bumped on every durable row the child writes — so the page can
	 * refetch its history off the parent's SSE frame rather than on a timer. */
	transcript_seq: z.number().int().optional(),
	streaming: z.boolean().optional(),
	queued_steers: z.number().int().optional(),
	/** Live and accepting input without a resume. */
	input_ready: z.boolean().optional(),
	paused: z.boolean().optional(),
});

/** `…/agents/{job_id}`: the cached detail plus the epoch it was captured at. */
export const subagentDetailSchema = subagentRowSchema.extend({
	version: z.number(),
});

export const askOptionSchema = z.looseObject({
	label: z.string(),
	/** OPTIONAL because the producer's mapping is (`asks/queue.py`
	 *  `_question_shape` stores the ask tool's own option dict verbatim, and an
	 *  option may carry only a label). Requiring it refused such an ask at the
	 *  aggregate route, and the picker then read `.length` off `undefined` — the
	 *  same primitive-vs-structure class as Q9, one layer down. Absent means the
	 *  option has no consequence line, never an empty one drawn. */
	description: z.string().optional(),
});

export const pendingRequestSchema = z.looseObject({
	request_id: nonEmpty,
	kind: z.enum(["approval", "ask"]),
	title: z.string(),
	detail: z.string(),
	/** Empty means a free-text/secret paste field rather than a picker. */
	options: z.array(askOptionSchema),
	secret: z.boolean(),
	question_index: z.number().int(),
	question_total: z.number().int(),
	/** Index into `options` AS CARRIED. Never re-sort `options` and keep this. */
	recommended: z.number().int().nullable(),
	persist: z.boolean(),
});

/**
 * One question of a queued ask (design §4). The whole question rides the wire,
 * so this is the form's data: `multi` and `secret` decide the control, and
 * `recommended` is an INDEX into `options` — the runtime hoists the recommended
 * option to 0 and states the position, so a client must never re-sort options
 * and keep it.
 */
export const askQuestionSchema = z.looseObject({
	id: nonEmpty,
	question: z.string(),
	options: z.array(askOptionSchema),
	multi: z.boolean(),
	/** Index into `options`; `null`/absent = no recommendation was stated. */
	recommended: z.number().int().nullable().optional(),
	secret: z.boolean(),
	/** For a secret question: persist to the operator's store, not just session
	 *  memory. The flag rides; the value never does. */
	persist: z.boolean(),
});

/**
 * One queued ask (design §4, frozen).
 *
 * NOTHING IS DEFAULTED HERE, and that is the contract's own instruction: every
 * field below is either always published by a runtime with the field live, or a
 * value whose absence HAS a specific reading the reader must apply (an absent
 * `answers` map means "not settled", never `{}` — the queue's own spelling for
 * a skipped question is an EMPTY LIST). `status` is a plain string on purpose: a
 * newer runtime's status must pass through as its own word, never be mapped
 * onto a known one.
 */
/**
 * One ask as the RELAY's detail carries it (`asks/store.session_asks` over the
 * index entry, passed through verbatim).
 *
 * CANONICAL SIDE: the core's row is the truth; this schema is the tolerant
 * reader. The stored rows the relay hands out are the projection's, whose
 * `questions` may carry only `{header, question}` — the aggregate `PendingAsk`
 * shape the app's asks sheet parses is what `GET /api/asks` sends, and requiring
 * its question fields here rejected every real detail (NC1). Everything past
 * `ask_id` is optional and the screen reads what it finds.
 */
export const relayAskRowSchema = z.object({
	ask_id: nonEmpty,
	session_id: z.string().optional(),
	cwd: z.string().optional(),
	status: z.string().optional(),
	/** Epoch MILLISECONDS, like every other stamp in this family. */
	created_at: z.number().optional(),
	expires_at: z.number().optional(),
	timeout_s: z.number().optional(),
	urgent: z.boolean().optional(),
	delivered: z.boolean().optional(),
	questions: z
		.array(
			z.object({
				id: z.string().optional(),
				header: z.string().optional(),
				question: z.string().optional(),
				/* THE PRODUCER PUBLISHES OBJECTS, NOT STRINGS. Core's
				 * `asks/queue.py::_question_shape` stores each option as the ask
				 * tool's own mapping (`{label, description?}`), and the relay hands
				 * those durable rows out verbatim — so a schema that accepted only
				 * strings made every real detail with a picker ask unreadable
				 * (QA round 3, Q9: `asks.0.questions.0.options.0 expected string,
				 * received object`), with no Answer button and no detail at all.
				 * Both spellings are accepted because a projection that predates
				 * the mapping carried bare labels, and ONE shape comes out: the
				 * reader never sees the wire's two spellings. */
				options: z
					.array(
						z.union([
							z.string(),
							z.looseObject({
								label: z.string(),
								description: z.string().optional(),
							}),
						]),
					)
					.transform((list) =>
						list.map((option) =>
							typeof option === "string"
								? { label: option }
								: {
										label: option.label,
										...(option.description === undefined
											? {}
											: { description: option.description }),
									},
						),
					)
					.optional(),
				multi: z.boolean().optional(),
				secret: z.boolean().optional(),
				persist: z.boolean().optional(),
			}),
		)
		.optional(),
	answers: z.record(z.string(), z.array(z.string())).optional(),
});

export const askProofBlockSchema = z.looseObject({
	counts: z.boolean(),
	reason: z.string(),
});

export const pendingAskSchema = z.looseObject({
	ask_id: nonEmpty,
	/** Aggregate rows only; the per-session frame already addresses its session. */
	session_id: z.string().optional(),
	/** Aggregate rows only. */
	cwd: z.string().optional(),
	/** Epoch MILLISECONDS, unlike the seconds-based session clocks. */
	created_at: z.number(),
	expires_at: z.number(),
	timeout_s: z.number(),
	urgent: z.boolean(),
	/** Rendered verbatim; never inferred from elapsed time. */
	status: z.string(),
	/** Drives the "delivering" copy, never a control. */
	delivered: z.boolean(),
	questions: z.array(askQuestionSchema),
	/** Secret answers hold the KEY ONLY. */
	answers: z.record(z.string(), z.array(z.string())).optional(),
	answered_by: z.looseObject({ surface: z.string().optional() }).optional(),
	answered_at: z.number().optional(),
	draft_question_ids: z.array(z.string()).optional(),
	ask_proof: askProofBlockSchema.optional(),
});

/** `GET /api/asks`: every outstanding/recent ask across conversations, from the
 *  index — the one read the asks sheet uses (index-backed, no runtime needed).
 *  Rows carry `session_id` + `cwd`. `asks_truncated` is optional because older
 *  daemons omit it (core `asks/store.index_asks` has no cross-session cap and an
 *  unflagged scan can still return a partial list after an I/O skip). Daemons
 *  that publish scan completeness emit `asks_truncated: false` on a clean scan
 *  and `true` alongside a partial `asks` array when truncated/skipped. The sheet
 *  treats only `true` as `truncated`, while destructive consumers (`ask:` banner
 *  dismissal) must fail closed unless `asks_truncated === false` is present. */
export const asksResponseSchema = z.looseObject({
	asks: z.array(pendingAskSchema),
	asks_truncated: z.boolean().optional(),
});

/* ------------------------------------------------------- notifications -- */

/**
 * The inbox (local-operator notifications contract §2.2, relay §5.4).
 *
 * NOTHING IS DEFAULTED HERE, for the reason every row family above states: a
 * relay with this route live publishes every field, and the fields that can be
 * absent have a specific reading the reader must apply rather than a value this
 * file could invent. `read_via: null` is an UNREAD row, never `"explicit"`; a
 * missing `anchor_id` is "this item names no transcript entry", never an empty
 * anchor to scroll to.
 *
 * `source`, `priority` and `read_via` are plain strings on purpose. The relay
 * enumerates the values it sends today, but a row is still renderable when a
 * newer relay aggregates a source this build does not know — refusing the whole
 * list because one row grew a word would blank the operator's inbox over a row
 * they could simply read. The screens classify: their known style for what they
 * recognise, the neutral shape otherwise.
 */
const notificationItemSchema = z.looseObject({
	id: nonEmpty,
	/** How the row reads: `notify` (an update) or `ask` (an open ask that is
	 *  pinned in Waiting on you and offers Answer instead of Dismiss). */
	source: z.string(),
	priority: z.string(),
	title: z.string(),
	excerpt: z.string(),
	created_at: epochMillis,
	updated_at: epochMillis,
	seq: z.number().int(),
	/** The ACK TOKEN. Every write names the revision it rendered; the relay skips
	 *  a stale one rather than clearing an update the operator never saw. */
	revision: z.number().int(),
	read: z.boolean(),
	/** `"explicit" | "in_view" | "watching"` on a read row, `null` while unread. */
	read_via: z.string().nullable(),
	dismissed: z.boolean(),
	repeat_count: z.number().int(),
	key: z.string().optional(),
	anchor_id: z.string().optional(),
	session: z.looseObject({
		id: nonEmpty,
		title: z.string(),
		agent_id: z.string(),
		live: z.boolean(),
	}),
	projects: z.array(
		z.looseObject({
			key: z.string(),
			name: z.string(),
			status: z.string(),
		}),
	),
	/** The notify body as markdown and its links (`[{label, url}]`, http(s) only —
	 *  core `store.normalize_links`). DETAIL ONLY: the list's excerpt is its first
	 *  160 characters. Optional because a row without them is a row the agent
	 *  raised with a title alone. */
	body_md: z.string().optional(),
	links: z.array(z.object({ label: z.string(), url: z.string() })).optional(),
	/** `null` on an update: an ask row's block is what makes it pinned and what
	 *  decides its verb (Answer, not Dismiss — contract §2.3). */
	ask: z
		.looseObject({
			status: z.string(),
			deadline_at: epochMillis,
			question_count: z.number().int(),
			dismissible: z.boolean(),
		})
		.nullable(),
	actions: z.looseObject({
		dismiss: z.boolean(),
		answer: z.boolean(),
		read: z.boolean(),
	}),
	/** Waiting rows only, passed through exactly as `api_asks` sends them: is a
	 *  runtime attached to that conversation right now, and does the ask survive
	 *  a restart. Absent means the relay did not say. */
	runtime_live: z.boolean().optional(),
	durable: z.boolean().optional(),
});

/** `GET /api/notifications` (contract §5.2, mirrored by the relay at §5.4).
 *
 * `waiting` is the OPEN ASKS array, unpaged and first-page only; `high_water`
 * is the through-token a mark-all write names, so a gesture can never clear more
 * than the screen had actually loaded.
 */
export const notificationsResponseSchema = z.looseObject({
	items: z.array(notificationItemSchema),
	/* FIRST PAGE ONLY, AND ABSENT — NOT EMPTY — EVERYWHERE ELSE. The store omits
	 * the key on a cursor page (`items.py::list_page` adds `waiting` only when
	 * there is no cursor), and for `state=dismissed`/`source=notify` too. Requiring
	 * it made every real second page a `malformed-frame` and left "Load more"
	 * silently re-reading page one (QA round 3, Q7). Absent means "not on this
	 * page"; the screen keeps the first page's rows and never invents an empty
	 * group. */
	waiting: z.array(notificationItemSchema).optional(),
	next_cursor: z.string().nullable(),
	unread_count: z.number().int(),
	waiting_count: z.number().int(),
	/** The live relay also counts the UNREAD asks among `waiting` (measured at
	 *  local-operator `a7d149e705`); absent on a relay that does not publish it,
	 *  which the badge reads as unknown rather than as zero. */
	waiting_unread_count: z.number().int().optional(),
	high_water: z.number().int(),
	/** The tokens this answer OBSERVED — exactly what a bulk write has to echo
	 *  (the live `PATCH` refuses a bulk target without them). Absent on a relay
	 *  that predates the bound, where the client derives them from the rows it
	 *  was handed. */
	observed: z
		.array(z.looseObject({ id: nonEmpty, revision: z.number().int() }))
		.optional(),
});

/**
 * `GET /api/notifications/{id}`: the row plus what a detail view needs and the
 * list deliberately does not carry — the revision history, the source
 * conversation, the anchor's excerpt, and that conversation's asks INCLUDING
 * settled ones (the one place a settled ask appears; the reel shows open only).
 *
 * `anchor: null` is honest absence: the transcript entry could not be resolved,
 * and a phone that drew an empty quote instead would be inventing a message.
 */
export const notificationDetailSchema = z.looseObject({
	item: notificationItemSchema,
	history: z.array(
		z.looseObject({
			revision: z.number().int(),
			at: epochMillis,
			title: z.string(),
			excerpt: z.string(),
		}),
	),
	session: z.looseObject({
		id: nonEmpty,
		title: z.string(),
		agent_id: z.string(),
		/** Liveness as the relay publishes it (`SessionFacts.get`). */
		live: z.boolean().optional(),
		/** An older/other producer's word for the same fact. Neither is required:
		 *  the screen shows "Live" from `live ?? live_state === "live"`, and a
		 *  detail that refused every item because one of two names for liveness was
		 *  absent rejected the whole real relay (NC1). */
		live_state: z.string().optional(),
		cwd: z.string(),
	}),
	anchor: z.looseObject({ id: nonEmpty, excerpt: z.string() }).nullable(),
	projects: z.array(
		z.looseObject({
			key: z.string(),
			name: z.string(),
			status: z.string(),
		}),
	),
	/** THIS CONVERSATION'S asks, as the relay relays them (`session_asks`), open
	 *  first. Tolerant: see `relayAskRowSchema` for which side is canonical. */
	asks: z.array(relayAskRowSchema),
});

/**
 * The answer to `PATCH /api/notifications` and to the in-view receipt
 * (`POST /api/notifications/seen`), one shape for both.
 *
 * `changed` is what the store MOVED and `skipped` names what it refused, with
 * the relay's own reason — a screen that reported its whole selection as done
 * would be claiming a write the relay skipped. `stale_revision` and `live_ask`
 * are the two a reader can be told about: the row moved under the gesture, or
 * the thing is an open ask and cannot be dismissed at all.
 */
export const notificationWriteResponseSchema = z.looseObject({
	changed: z.array(z.string()),
	skipped: z.array(z.looseObject({ id: z.string(), reason: z.string() })),
	unread_count: z.number().int(),
	high_water: z.number().int(),
});

/* -------------------------------------------------------------- schedules -- */

/**
 * One wake schedule row (`GET /api/schedules`; local-operator `5e59e0cd`,
 * `mobile/schedules.py` mirroring `server/models/desktop_wakes.py`).
 *
 * NOTHING IS DEFAULTED for the same reason the asks rows state: a runtime with
 * this route live always publishes every field (the desktop models are dumped
 * whole), and the fields that can be `null` have a specific reading — `null`
 * is "the server did not make this measurement", never `0`.
 *
 * `overdue_s`/`stale` are WRITTEN BY THE SERVER from the supervisor's own
 * predicates and are read, not re-derived: a client that recomputed freshness
 * from `next_due_at` would be the second verdict this field pair exists to
 * stop.
 */
export const scheduleWakeRowSchema = z.looseObject({
	id: z.string(),
	message: z.string(),
	/** Epoch MILLISECONDS — unlike every session clock on this wire. */
	next_due_at: z.number(),
	every_ms: z.number().nullable(),
	until_at: z.number().nullable(),
	limit: z.number().nullable(),
	fired_count: z.number(),
	overdue_s: z.number(),
	stale: z.boolean(),
	last_fired_at: z.number().nullable(),
	last_attempt_at: z.number().nullable(),
});

/** One wake-carrying conversation (`desktop_wakes.WakeEntry`). */
export const scheduleWakeEntrySchema = z.looseObject({
	session_id: nonEmpty,
	name: z.string(),
	cwd: z.string(),
	/** `""` / `"subagent"` / `"fork"` / `"team"`; labels, never filters. */
	origin: z.string(),
	updated_at: z.number(),
	dormant: z.boolean(),
	ghost: z.boolean(),
	next_due_at: z.number().nullable(),
	schedules: z.array(scheduleWakeRowSchema),
});

/**
 * The supervisor's verdict (`desktop_wakes.SupervisorInfo`).
 *
 * `verifiable` is optional on purpose, the desktop's own reading
 * (`shared/desktop-contract.ts`): a runtime that stops sending it reads as
 * "the probe can speak", which is the pre-field behaviour.
 */
export const scheduleSupervisorSchema = z.looseObject({
	supported: z.boolean(),
	running: z.boolean(),
	detail: z.string(),
	verifiable: z.boolean().optional(),
});

/** `GET /api/schedules`'s `wakes` half: every wake-carrying conversation on
 *  this machine. `read_error` is the store's own verdict — an unreadable
 *  index must never be rendered as "nothing is armed". */
export const scheduleWakeListingSchema = z.looseObject({
	entries: z.array(scheduleWakeEntrySchema),
	generated_at: z.number(),
	/** Entries before the 200-row cap, so a client can say "showing 200 of
	 *  205" rather than implying the store holds only what it was sent. */
	total: z.number(),
	truncated: z.boolean(),
	supervisor: scheduleSupervisorSchema,
	read_error: z.boolean(),
});

/** One standing watch (`desktop_monitors.MonitorRow`). `state` stays an open
 *  string: the four words are known today, and a newer runtime's word must
 *  render as its own.
 *
 *  `health` is the store's own sentence (`monitors/store.py::health_hint`) —
 *  rendered, not re-derived, so one monitor cannot read as healthy here and
 *  stalled on another surface. `null` when there is nothing to say, which is
 *  the common case and must stay silent. */
export const scheduleMonitorRowSchema = z.looseObject({
	id: z.string(),
	name: z.string(),
	tool: z.string(),
	arguments: z.record(z.string(), z.unknown()),
	description: z.string(),
	every_ms: z.number().nullable(),
	until_at: z.number().nullable(),
	notify: z.boolean(),
	sort_lines: z.boolean(),
	ignore: z.array(z.string()),
	cwd: z.string(),
	created_at: z.number(),
	next_due_at: z.number().nullable(),
	last_check_at: z.number(),
	checks: z.number(),
	deliveries: z.number(),
	consecutive_failures: z.number(),
	disabled: z.boolean(),
	disabled_reason: z.string(),
	/** NEGATIVE when the check is late — ordinary between change events. */
	due_in_s: z.number().nullable(),
	last_check_age_s: z.number().nullable(),
	state: z.string(),
	unavailable_since: z.number(),
	health: z.string().nullable(),
});

/** One monitor-carrying conversation (`desktop_monitors.MonitorEntry`). */
export const scheduleMonitorEntrySchema = z.looseObject({
	session_id: nonEmpty,
	name: z.string(),
	cwd: z.string(),
	origin: z.string(),
	updated_at: z.number(),
	dormant: z.boolean(),
	ghost: z.boolean(),
	next_due_at: z.number().nullable(),
	monitors: z.array(scheduleMonitorRowSchema),
});

/** `GET /api/schedules`'s `monitors` half. Deliberately no `supervisor` block:
 *  monitors never engage a cold session, so a supervisor-shaped field would
 *  advertise a watcher that does not exist. */
export const scheduleMonitorListingSchema = z.looseObject({
	entries: z.array(scheduleMonitorEntrySchema),
	generated_at: z.number(),
	total: z.number(),
	truncated: z.boolean(),
	read_error: z.boolean(),
});

/**
 * `GET /api/schedules` — the machine-wide armed index: every wake- and
 * monitor-carrying conversation in one answer, from the derived indexes, with
 * no runtime needed. The two empty answers stay distinguishable per family:
 * `read_error` is how the wire tells "nothing is armed" apart from "this
 * process could not read the store".
 */
export const schedulesResponseSchema = z.looseObject({
	wakes: scheduleWakeListingSchema,
	monitors: scheduleMonitorListingSchema,
});

/* ------------------------------------------------------------ checkpoints -- */

/**
 * One rail tick (`GET /api/sessions/{id}/checkpoints`; local-operator #2068,
 * merge `ae6c9eb6`, `mobile/checkpoints.py` serving the desktop rail's own
 * models).
 *
 * NOTHING IS DEFAULTED, the schedules rows' rule one route over: the emitter
 * validates against the desktop's Pydantic models, so every declared field is
 * present in an answer this build produces — and the fields that CAN be null
 * have a specific reading (`outcome` null is "the marker carried no kind",
 * never "complete"; `naming` null is "a user tick, nothing to name").
 *
 * The four vocabularies stay CLOSED (`kind`, `outcome`, `index.state`,
 * `naming.state`): each word maps to a distinct thing the rail or its caller
 * does, so a new word is a protocol change this client must hear about at the
 * boundary — the failure mode a widened string would hide is a mark painted
 * with a meaning nothing ever assigned it. This is the monitor-state rule's
 * opposite for a reason: a monitor's `state` is a display word rendered as
 * itself, while these four drive branches.
 */
export const checkpointNamingSchema = z.looseObject({
	state: z.enum(["ready", "pending", "unavailable"]),
	name: z.string().nullable(),
	summary: z.string().nullable(),
});

export const checkpointEntrySchema = z.looseObject({
	/** A REAL journal entry id: the user row, or the turn's closing answer
	 *  row. Non-empty because an empty id could never resolve to a row. */
	id: nonEmpty,
	kind: z.enum(["user", "completion"]),
	/** 1-based turn ordinal. */
	turn: z.number(),
	ts: epochSeconds,
	/** The journal row ordinal (0-based) — the tick's place on the rail. */
	seq: z.number(),
	text: z.string(),
	outcome: z.enum(["complete", "error", "interrupted", "open"]).nullable(),
	naming: checkpointNamingSchema.nullable(),
});

/** The manifest's state block. `error` is the state that must never render as
 *  "no checkpoints": the journal is there and failed to read. `stale` is
 *  reserved (no caller emits it today); the rail reads it like `building`. */
export const checkpointIndexSchema = z.looseObject({
	state: z.enum(["ready", "building", "stale", "error", "unsupported"]),
	built_at: z.number().nullable(),
});

/** `GET /api/sessions/{id}/checkpoints` — one conversation's rail ticks,
 *  derived from the journal, whole-conversation by construction. */
export const checkpointManifestSchema = z.looseObject({
	session_id: nonEmpty,
	index: checkpointIndexSchema,
	checkpoints: z.array(checkpointEntrySchema),
});

const humanUnreadSchema = z.looseObject({
	sequence: z.number().int().positive(),
	completion_token: z.string().min(1),
	anchor_id: z.string().min(1),
	kind: z.enum(["complete", "error"]),
	at_ms: z.number().int(),
});

/** The completion-attention record. This — not transcript activity, not
 *  heartbeat freshness — is how a client learns a turn ENDED. */
export const completionAttentionSchema = z.looseObject({
	human_unread: humanUnreadSchema.nullable().optional(),
	human_unread_supported: z.boolean().optional(),
	conversation_id: z.string(),
	/** Single-use per completion; a superseded one is refused with 409 + code. */
	completion_token: z.string().nullable(),
	anchor_id: z.string().nullable(),
	kind: z
		.enum(["complete", "error", "interrupted", "closed", "retired"])
		.nullable(),
	unseen: z.boolean(),
	/** The store's own revision counter, not a projection epoch. */
	revision: z.tuple([z.number(), z.number()]),
	reason: z.string().optional(),
	cause: z.string().optional(),
	notify: z.boolean().optional(),
});

/**
 * The attention block as it arrives on a PROJECTION: the populated record, or
 * the EXACTLY-EMPTY object a durable rebuild of a conversation with no folded
 * attention carries (`_projection_frame` writes `projection.attention`
 * verbatim; captured live at `ae6c9eb6`, `sse-projection-checkpoints-empty
 * .json`). The union is exact-empty OR full record, never a partial one, and
 * `{}` narrows to "no record" in one place (`attentionRecord()`) — nothing is
 * defaulted from it, because a fabricated `unseen: false` would be a claim the
 * relay never made (`types.gen.ts` `EmptyAttention`).
 */
export const projectionAttentionSchema = z.union([
	completionAttentionSchema,
	z.strictObject({}),
]);

/** Additive downlink location prompt (`FrontendSessionState.location_prompt`).
 *  Published ONLY after Layer-1 consent for the device is granted. Fields beyond
 *  `request_id` are optional/open so both the ms-based prompt shape
 *  (`created_at_ms`/`expires_at_ms`/`kind`/`status`) and the second-based
 *  `location_prompt` projection shape (`created_at`/`expires_at`/`target_surface`)
 *  parse without rejecting a frame across version skew. `status` other than
 *  open/pending (e.g. `closed`) means cleared. Never carries coordinates. */
export const locationPromptSchema = z.looseObject({
	request_id: nonEmpty,
	session_id: z.string().optional(),
	nonce: z.string(),
	version: z.literal(1).optional(),
	target_device_id: z.string().nullable().optional(),
	target_surface: z.string().optional(),
	precision: z.enum(["coarse", "balanced", "precise"]).optional(),
	max_age_s: z.number().optional(),
	created_at: z.number().optional(),
	expires_at: z.number().optional(),
	created_at_ms: z.number().optional(),
	expires_at_ms: z.number().optional(),
	kind: z.string().optional(),
	origin: z.string().nullable().optional(),
	status: z.string().optional(),
});

export const sessionProjectionSchema = z.looseObject({
	/** Absent means the owner has not stated its identity, not "no team". */
	effective_identity: z
		.looseObject({
			speaker: z.string(),
			team: z.string(),
			role_of_speaker: z.string(),
		})
		.optional(),
	session_id: nonEmpty,
	/** `0` on a durable re-materialisation with no live process. */
	pid: z.number(),
	kind: z.string(),
	conversation_name: z.string(),
	cwd: z.string(),
	model_label: z.string(),
	/** `provider/model_id` — what the model sheet submits. */
	model_selector: z.string(),
	effort: z.string(),
	effort_ladder: z.array(z.string()),
	streaming: z.boolean(),
	activity: z.string(),
	/** `null` withholds the digits; `0` is a known zero. */
	activity_started_s: z.number().nullable(),
	stop_reason: z.string(),
	/** Additive (`contract.md` §6.7): a relay older than the field omits it, and a
	 *  missing flag must not fail the whole projection and blank the session view.
	 *  Absent reads as `false`, the contract's own reading. */
	cut_off: z.boolean().default(false),
	queued_count: z.number().int(),
	/** Never observed `true` over the relay; do not build a banner on it. */
	ended: z.boolean(),
	/** Same warning as `ended`. */
	degraded: z.boolean(),
	/** The relay's "owner has gone quiet" verdict (#3008). OPTIONAL and absent
	 *  on an older daemon and on a durable rebuild — the daemon pops the key
	 *  when it has nothing to report, so absence is "not reported" and must not
	 *  default to `false` (which would claim a measurement nobody took) nor to
	 *  `true` (which would paint every older relay yellow). Read by
	 *  `features/session/health.ts`, which treats only `=== true` as a signal.
	 *  `null` is accepted and read the same as absent: the daemon at #3008 pops
	 *  `None` (`types.py::SessionProjection.to_json`), so null never arrives on
	 *  the wire today, but the reference type is `boolean | null` and a frame
	 *  must not be REJECTED whole — blanking the session — for a field whose
	 *  only safe reading of null is "no signal" (QA round 1, Q5). */
	heartbeat_stale: z.boolean().nullish(),
	transcript_head_pinned: z.boolean().optional(),
	/** Core #4521: older journal rows exist behind this transcript. Optional
	 *  and additive — Core pops it when false and older Core never sends it,
	 *  so absence must not be defaulted (types.gen.ts carries the full why). */
	transcript_has_older: z.boolean().optional(),
	transcript: z.array(transcriptEntrySchema),
	todos: z.array(todoPhaseSchema),
	subagents: z.array(subagentRowSchema),
	pending: pendingRequestSchema.nullable(),
	/** Optional and nullable, never defaulted: older relays omit it and a relay
	 *  publishing null means no live location capture request. */
	location_prompt: locationPromptSchema.optional().nullable(),
	/** The APPROVAL queue's length. An outstanding ask rides `asks_open`, and to
	 *  keep the mirror's double-render from reaching a new client, `pending`'s
	 *  `kind == "ask"` card is IGNORED wherever `asks` is present. */
	pending_count: z.number().int(),
	/**
	 * The queued-ask fields (design §4). DELIBERATELY NOT DEFAULTED — not even to
	 * `[]`/`0`/`false`: the field's PRESENCE is the client-side capability proxy,
	 * so a default would fabricate "this runtime has queued asks" out of an older
	 * relay's silence. An absent `asks`/`asks_open` renders exactly today's view.
	 */
	asks: z.array(pendingAskSchema).optional(),
	ask_proof: askProofBlockSchema.nullable().optional(),
	asks_open: z.number().int().optional(),
	/** Read: absent = the list is complete (never `false` on the wire when it is).
	 *  Not forwarded by today's phone projection; declared so a frame that carries
	 *  it needs no client change. */
	asks_truncated: z.boolean().optional(),
	usage: z.record(z.string(), z.number()),
	/** `null` = money the relay cannot state. Never `0`. */
	cumulative_parent_cost: z.number().nullable(),
	child_costs: z.record(z.string(), z.number()),
	subagent_cost: z.number().nullable(),
	subagent_cost_knowledge: z.string().nullable(),
	cost_knowledge: z.string(),
	context_tokens: z.number().nullable(),
	context_window: z.number().nullable(),
	context_is_estimate: z.boolean().nullable(),
	/** The projection epoch. Comparable only within one stream connection. */
	version: z.number(),
	/* The projection's OWN record-OR-EMPTY union (`projectionAttentionSchema`):
	 *  a durable rebuild of a never-completed conversation carries `{}`. The
	 *  `/seen` answer's attention stays the strict record — it is only ever
	 *  written from a populated store. */
	attention: projectionAttentionSchema,
	/**
	 * Turn supplements (memo §2.4/§3.1 row 18): the newest beat per anchor, as
	 * a SIBLING MAP keyed by the final assistant message id — `{anchor: beat}`,
	 * emitted only when non-empty (an empty map is absence). DELIBERATELY NOT
	 * VALIDATED HERE beyond a record: a malformed beat must drop to nothing at
	 * the reader (`supplementsFromWire` in `features/session/supplements.ts`)
	 * rather than fail the whole frame and blank a session.
	 */
	supplements: z
		.record(z.string(), z.record(z.string(), z.unknown()))
		.optional(),
	/** Optional viewer presentation; malformed bytes must not reject the frame. */
	inline_ui: z.unknown().optional(),
	/** Sparse per-kind outcomes for `defer_ok` settings switches, keyed by kind
	 *  (`"model"`, `"effort"`, `"fast"`). Matched client-side by `request_id`. */
	settings_results: z
		.record(
			z.string(),
			z.looseObject({
				request_id: z.string(),
				ok: z.boolean(),
				code: z.string().nullish(),
				message: z.string().nullish(),
			}),
		)
		.optional(),
	/** Seed-elision content digest stamped when the stream opted in via `?have=`. */
	digest: z.string().optional(),
});

/** Seed-elision confirmation (`event: unchanged`) emitted when `?have=<digest>`
 *  matches the relay's current projection snapshot. */
export const unchangedFrameSchema = z.looseObject({
	digest: nonEmpty,
	version: z.number().int().optional(),
	activity_started_s: epochSeconds.nullable().optional(),
});

export const projectionDeltaOpSchema = z.discriminatedUnion("op", [
	z.looseObject({
		op: z.literal("trim_head"),
		count: z.number().int().nonnegative(),
		keep_pinned_first: z.boolean().optional(),
	}),
	z.looseObject({
		op: z.literal("append_text"),
		id: nonEmpty,
		delta: z.string(),
		final: z.boolean().optional(),
		text_complete: z.boolean().optional(),
		elapsed_s: z.number().optional(),
	}),
	z.looseObject({
		op: z.literal("upsert"),
		row: transcriptEntrySchema,
	}),
]);

/** Incremental projection SSE update (`event: projection_delta`) gated on
 *  `capabilities.projection_delta` and `?delta=1`. */
export const projectionDeltaSchema = z.looseObject({
	session_id: nonEmpty,
	base_version: z.number().int(),
	version: z.number().int(),
	digest: z.string().optional(),
	meta: z.record(z.string(), z.unknown()).optional(),
	remove_meta: z.array(z.string()).optional(),
	location_prompt: locationPromptSchema.optional().nullable(),
	transcript_ops: z.array(projectionDeltaOpSchema).optional(),
});

/** On-demand full tool details (`GET /api/sessions/{id}/entries/{entry_id}/details`). */
export const entryDetailsResponseSchema = z.looseObject({
	entry_id: nonEmpty,
	details: transcriptEntryDetailsSchema,
});

/* ----------------------------------------------------- conversation tags */

/**
 * One assigned tag, as the relay projects the shared registry
 * (`local-operator` PR #2625, v0.82.3). `id` is the store's 10-hex identity and
 * `name` a registry name; both are non-empty because an empty one is not a tag
 * this client can render or a PUT can address.
 *
 * Deliberately no shape check on the id beyond non-emptiness: the store owns
 * identity, and rejecting a future id format at the boundary would blank a row
 * over a registry detail the phone must merely display.
 */
export const tagRefSchema = z.looseObject({
	id: nonEmpty,
	name: z.string().min(1),
});

/** One catalogue entry (`GET /api/tags`). `order` is the registry's own order —
 *  the client must not re-sort by name — and `conversations` the store's count of
 *  distinct EXISTING session directories, archived/hidden included. */
export const tagCatalogueEntrySchema = z.looseObject({
	id: nonEmpty,
	name: z.string().min(1),
	order: z.number().int(),
	conversations: z.number().int(),
});

export const tagsResponseSchema = z.looseObject({
	tags: z.array(tagCatalogueEntrySchema),
});

/** The canonical read-back of `PUT /api/sessions/{id}/tags`: names resolved
 *  after the write, orphans pruned, and the settled primary. `primary` may be
 *  null and is never coerced to `""`. */
export const sessionTagsResponseSchema = z.looseObject({
	session_id: nonEmpty,
	tags: z.array(tagRefSchema),
	primary: z.string().nullable(),
});

/** The tag routes' RELAY capability. `available` is required when the object is
 *  present: a key the relay published but cannot read is a protocol change, not
 *  something to guess around. The OBJECT itself stays optional on
 *  `capabilitiesSchema` — absence is the older relay, and it must never become
 *  a defaulted `{available: true}`. */
export const sessionTagsCapabilitySchema = z.looseObject({
	available: z.boolean(),
});

/** The `$skill` capability (SKM-D3), a TOP-LEVEL key of the capabilities block
 *  and NOT `remote_sessions.skill_invocation`, which is the separate "remote
 *  sessions can expand" flag. Three things travel under it: the catalogue route,
 *  the `expand_skills` body flag and the receipt's `skills` block. */
export const skillInvocationCapabilitySchema = z.looseObject({
	available: z.boolean(),
});

export const sessionSummarySchema = z.looseObject({
	running: z.boolean().optional(),
	pin_order: z.number().int().nonnegative().optional(),
	session_id: nonEmpty,
	section: z.enum(["active", "previous"]),
	/** An older relay may omit this; absence means `false`. */
	pinned: z.boolean().default(false),
	conversation_name: z.string(),
	/**
	 * The row's local half — the fields a REMOTE row does not carry.
	 *
	 * THE LIST CARRIES TWO KINDS OF ROW, and this schema is where they meet
	 * (`docs/mobile.md` §"The peers' rows"): a LOCAL row (this device's
	 * conversation) carries every field below; a REMOTE row (another device's
	 * conversation, appended only when the client asked `include_peers`) carries
	 * the same id/section/pinned/name/mtime/created_at plus the desktop's flat
	 * locality fields and the peer's liveness and question/gate fields — and
	 * NONE of the local-only fields: no cwd, no model, no streaming/unseen/
	 * pending_kind, no counts, and no nested `peer` block (deliberately not
	 * published).
	 *
	 * SO EACH LOCAL-ONLY FIELD DEFAULTS TO THE INERT value for a row that has
	 * none, and the defaults are load-bearing in one direction only: they must
	 * never state [redacted] the row has not said. A remote row's live facts are
	 * read from the peer fields (`session-projection.ts`),
	 * never from these fields, and its action set is locality-gated — a counter
	 * that reads `0` here paints nothing because the remote row renders no local
	 * counts at all. The alternative — letting `undefined` reach a render — is the
	 * defect this file exists to prevent (see the header).
	 */
	cwd: z.string().default(""),
	model_label: z.string().default(""),
	/** The rung the conversation last ran with, read from the journal when no
	 *  runtime is attached (local-operator 74b53728, v0.101.14). The daemon sends
	 *  `null` — not absence — for every row with no recorded rung
	 *  (`daemon.py` `_merge_summaries`: `p.effort or None` / `identity.effort`),
	 *  and declaring this `.optional()` alone failed the WHOLE list on the first
	 *  such row (TestFlight 628: drawer stuck on skeletons, bell gone).
	 *
	 *  `null` and absence are the same claim here — "no rung known" — so both
	 *  normalise to `undefined`, the one reading `session-chips.ts` `firstOf`
	 *  already handles. Never defaulted to `""`: that would claim a rungless
	 *  model, which is a different (projection-only) answer. */
	effort: z
		.string()
		.nullish()
		.transform((value) => value ?? undefined),
	streaming: z.boolean().default(false),
	needs_attention: z.boolean().default(false),
	unseen: z.boolean().default(false),
	pending_kind: z.enum(["approval", "ask", ""]).default(""),
	/** Additive; older relays omit both. */
	leaving: z.string().default(""),
	updating: z.string().default(""),
	/** `null` = the relay cannot vouch for this row. Never read as `0`; a remote
	 *  row omits the pair, and absence reads as the same `null`. */
	subagents_running: z.number().nullable().default(null),
	subagents_queued: z.number().nullable().default(null),
	background_work: z.boolean().optional(),
	todos_open: z.number().int().default(0),
	/** Outstanding asks on the row. ABSENT — never `0` — while the runtime does
	 *  not publish asks: presence is the capability proxy the row badge obeys, and
	 *  a `.default(0)` would erase exactly the distinction. */
	asks_open: z.number().int().optional(),
	human_unread: humanUnreadSchema.nullable().optional(),
	agent_unread_at_ms: z.number().optional(),
	/** Latest unread `notify(priority="high")` timestamp (ms) from `notifications.db`.
	 *  Additive: older relays omit it, which reads as no urgent agent notice. */
	agent_urgent_at_ms: z.number().optional(),
	ask_opened_at_ms: z.number().optional(),
	mtime: epochSeconds,
	/** Absent on an older relay; the client falls back to `mtime`. */
	created_at: epochSeconds.optional(),
	/** The person's own last message (local-operator #3923, v0.102.5): epoch
	 *  SECONDS, possibly fractional. `null` = unknown — no user message yet, an
	 *  unreadable transcript, or a row that is not running (only running rows pay
	 *  the transcript read). Absent on an older daemon. Either way the drawer's
	 *  `runningOrderMs` falls back to `created_at`; never read as `0`. */
	last_user_at: epochSeconds.nullable().optional(),
	/**
	 * The session-health receipts (local-operator PR #1784). On the wire `false`
	 * means "not observed to have ended" / "not observed to be degraded" — never
	 * "running": a durable-only row reports both by construction, because nothing
	 * has registered with that daemon since boot (`probes/durable-only-row.json`).
	 *
	 * `.default(false)` is the contract's own instruction — `contract.md` §6.5.1,
	 * rule 1: "**Absence means `false`.**" — and the same rolling-upgrade reading
	 * `unseen` and `pinned` already follow. It invents nothing: `false` makes no
	 * liveness claim, which is precisely what an older relay's silence means, and
	 * `subagents_running: null` stays the signal that a row is unvouched-for, so a
	 * durable rebuild with `pid: 0` is still read as stale rather than live.
	 */
	ended: z.boolean().default(false),
	degraded: z.boolean().default(false),
	/** The attention record's kind for this conversation, or `""` when there is
	 *  none. Defaulted rather than required: `""` is exactly what "no completion"
	 *  means, so an older relay that omits it is not an error. */
	completion_kind: z.string().default(""),
	/* The tags pair (`local-operator` PR #2625, v0.82.3). Untagged is `[]`/`null`
	 *  on a contract relay, so the DEFAULTS are only the older-relay reading: every
	 *  row this build renders then has both fields and no render branches on
	 *  absence. Names/order are the relay's; nothing here re-sorts or invents one. */
	tags: z.array(tagRefSchema).default([]),
	primary: z.string().nullable().default(null),
	/* ------------------------------------------------ the remote row's own
	 *
	 * ABSENT ON A LOCAL ROW, present with real values on every remote one — the
	 * desktop row's flat locality fields, field for field (Addendum 2 B), so a
	 * client that groups or labels by them cannot disagree with the desktop.
	 * `locality` is the discriminator and the ONLY one: a row without it is a
	 * local row. The nested transport `peer` block is deliberately NOT published
	 * and must not be read. */
	locality: z.enum(["local", "remote"]).optional(),
	/** The owning device's id; `""` when the transport did not name one. */
	owner_device: z.string().optional(),
	/** The owner's display name, or `""` — fall back to the id's tail, never to
	 *  the id whole (a 34-character hash names nothing a person recognises). */
	owner_device_name: z.string().optional(),
	/** Whether the mesh currently reaches the owner. Absent only on a local row. */
	reachable: z.boolean().optional(),
	/** One sentence when `reachable` is false, in the relay's words — glossed at
	 *  the relay's boundary (`resume.peer_reason_words`), so this client keeps no
	 *  glossary. `""` when reachable. */
	unreachable_reason: z.string().optional(),
	/** The transport's own state token, VERBATIM: `busy`, `idle`, `attached`,
	 *  `wedged`, or `""` for a stored row with no runtime behind it. Never a
	 *  third spelling — the row's mark and bin are read from exactly these words
	 *  (`remoteMark`), which are the desktop's own ranking vocabulary. */
	live_state: z.enum(["busy", "idle", "attached", "wedged", ""]).optional(),
	/** The gate kind, verbatim — an OPEN string, not an enum (round 1, R1-1).
	 *  The relay's vocabulary is `approval` / `ask` today (`set_record_pending`)
	 *  and additive by contract: an enum froze the WHOLE `sessions` frame on the
	 *  first `ask` a busy peer published, and both list transports then dropped
	 *  it silently. Only `approval` spells approval; any other non-empty word is
	 *  the answer family — the relay's own reading (`session/catalog.py`
	 *  `status_code`: `if self.row.pending:` → approval iff `== "approval"`, else
	 *  "answer`), which `remoteAttention` mirrors. `null` (or an empty word, which
	 *  the relay's boundary turns into `null`: `mesh.py` `or None`) is no gate. */
	pending: z.string().nullable().optional(),
	/** A peer's queued question is a presence bit, not a gate or a count. */
	pending_queued: z.boolean().optional(),
	/** Declared for the mirror only — never read by this client. The federated
	 *  row carries no owner's stamp, so the relay publishes nulls, and a null is
	 *  no claim: nothing may be derived from these three. */
	placement: z.record(z.string(), z.unknown()).nullable().optional(),
	origin: z.record(z.string(), z.unknown()).nullable().optional(),
	last_synced_at: z.number().nullable().optional(),
	/**
	 * The agent this conversation is bound to, and the digest of that agent's
	 * stored profile picture (the agent-profile-picture contract, local-operator
	 * `agent.yml` `avatar.sha256`). Additive: an older relay, an unbound
	 * conversation, a remote row and an agent with no picture all omit them or
	 * send `null`, and every one of those reads as "draw the existing glyph".
	 * The pair rides the LIST row on purpose so the list never fetches per row
	 * to learn whether a picture exists — the image route is hit only for a
	 * digest this frame named, keyed by that digest (`agent-avatar.ts`).
	 */
	agent_id: z.string().nullable().optional(),
	avatar_sha256: z.string().nullable().optional(),
});

/**
 * The transfer receipt (`POST /api/sessions/{id}/transfer`) — a finished move,
 * in the backend's own words.
 *
 * THE RECEIPT IS THE ONLY THING THAT MAY MOVE A ROW OR CLAIM AN OWNER: the move
 * may hold the request for minutes and may still be refused after it starts, so
 * the gesture is optimistic and the OUTCOME is this structure or nothing (the
 * desktop lane's rule, `local-operator-ui` `mesh-types.transferReceipt`).
 *
 * `new_session_id` is required rather than defaulted for the reason the desktop
 * normaliser refuses it: a `keep` copy mints a NEW id at the destination, and a
 * receipt without one cannot say which conversation the copy lives under — an
 * answer nobody can act on is re-read, not defaulted through.
 * `mode`/`source_retired` are the two halves one fact: a `keep` never retires
 * the source, and `source_retired` must agree with `mode == "move"`.
 * `replayed` defaults to `false`: the flag is informational (a same-id retry
 * that answered with `true` dialled nothing), and a receipt that does not state
 * it cannot be a replay the client must act on.
 */
export const transferPhaseSchema = z.looseObject({
	/** The phase word as the backend recorded it (`prepared`, `handing_off`,
	 *  `committed`, `done`). Open, not an enum: a phase word a newer backend adds
	 *  must reach the surface verbatim rather than fail the receipt. */
	phase: z.string(),
	/** The move's other end for this phase (a stamp carries no per-phase device). */
	peer: z.string(),
	/** The step on the monotone list; `0` for a phase this build does not know. */
	progress: z.number(),
});

export const transferReceiptSchema = z.looseObject({
	phases: z.array(transferPhaseSchema),
	/** Where the session ended up: `local` means it landed here. */
	locality: z.enum(["local", "remote"]),
	/** The device that holds it now; may be `""` when the transport named none
	 *  (the destination for an offload, this device for a recall). */
	owner_device: z.string(),
	/** True when the source's copy is gone (a `move`); a `keep` never retires it. */
	source_retired: z.boolean(),
	session_id: nonEmpty,
	/** The id to open: equal to `session_id` for a move, freshly minted for a
	 *  `keep` copy. */
	new_session_id: nonEmpty,
	mode: z.enum(["move", "keep"]),
	/** The at-most-once journal's mark: `true` means this answer replayed a
	 *  recorded outcome and dialled no second move. */
	replayed: z.boolean().default(false),
});

export const sttCapabilitySchema = z.looseObject({
	available: z.boolean(),
	path: z.string().nullable(),
	reason: z.string().optional(),
});

/** Long voice transcription session capability (`/api/transcribe/sessions*`).
 *  Optional and never defaulted: absence is an older relay, so callers fall
 *  back seamlessly to single-shot `POST /api/transcribe` (120 s cap). */
export const sttSessionsCapabilitySchema = z.looseObject({
	available: z.boolean().optional(),
	max_chunk_bytes: z.number().int().positive().optional(),
	chunk_rotation_s: z.number().positive().optional(),
});

/** A relay that omits any optional start feature must still load the list. */
export const sessionStartCapabilitySchema = z.looseObject({
	version: z.number().int().optional(),
	durable_idempotency: z.boolean().optional(),
	accept_starting: z.boolean().optional(),
	receipt_capacity: z.number().int().optional(),
	prewarm: z.boolean().optional(),
	effort: z.boolean().optional(),
	/** `agent`/`team` (local-operator #4367): each licenses BOTH that optional
	 *  start field AND `GET /api/start-targets`. Never defaulted to `true`: an
	 *  older relay's UNKEYED start silently drops an unknown field, so a phone
	 *  that assumed the licence would start an unbound chat while its pill named
	 *  a team. Absent reads as "this relay cannot". */
	agent: z.boolean().optional(),
	team: z.boolean().optional(),
});

const versionedCapabilitySchema = z.looseObject({
	available: z.boolean(),
	version: z.number().int().optional(),
});

export const capabilitiesSchema = z.looseObject({
	human_unread: z.number().int().optional(),
	location_sensor: versionedCapabilitySchema.optional(),
	image_uploads: versionedCapabilitySchema
		.extend({ chunk_bytes: z.number().int().positive().optional() })
		.optional()
		.catch(undefined),
	features: z.record(z.string(), z.unknown()).optional(),
	/** Versioned relay baseline, never inferred from mesh listing/transfer.
	 * Missing or partial flags must not turn a remote read into a local start. */
	remote_sessions: z
		.looseObject({
			available: z.boolean().optional(),
			version: z.number().int().optional(),
			view: z.boolean().optional(),
			history: z.boolean().optional(),
			media: z.boolean().optional(),
			supported_command_ops: z.array(z.string()).optional(),
			supported_media_kinds: z.array(z.string()).optional(),
			file_sources: z.array(z.string()).optional(),
			audio_upload: z.boolean().optional(),
			skill_invocation: z.boolean().optional(),
			supplements: z.boolean().optional(),
			supplement_kinds: z.array(z.string()).optional(),
			document_upload: z.boolean().optional(),
		})
		.optional(),
	/** Absent means the relay never knew about the key, which reads exactly like
	 *  `available: false` — the default is here so a screen can read
	 *  `capabilities.stt.available` without a second absence check. */
	stt: sttCapabilitySchema.default(() =>
		sttCapabilitySchema.parse({ available: false, path: null }),
	),
	/** Long voice transcription sessions (`/api/transcribe/sessions*`). Strictly
	 *  optional and never defaulted: older relays omit it and run single-shot. */
	stt_sessions: sttSessionsCapabilitySchema.optional(),
	/** The tag routes' relay capability, DELIBERATELY optional and never
	 *  defaulted: absence is an older relay whose routes do not exist, while a
	 *  default `{available: true}` would advertise controls that 404. */
	session_tags: sessionTagsCapabilitySchema.optional(),
	/** The `$skill` picker's licence (local-operator SKM-D3). Optional and never
	 *  defaulted, like `session_tags`: an older relay DROPS `expand_skills`
	 *  silently, which on the wire looks exactly like a skill that did not fire,
	 *  so absence must read as "no `$` affordance at all". */
	skill_invocation: skillInvocationCapabilitySchema.optional(),
	/** The start route's capability (`docs/design/mobile-start-receipts.md`
	 *  "Capability"). Optional and never defaulted: absence is a relay that
	 *  predates the contract. `effort: true` is the ONLY licence to put `effort`
	 *  in a start body — an older relay refuses it on a keyed start and silently
	 *  drops it on an unkeyed one, which would start at the configured default
	 *  while the phone said otherwise. */
	session_start: sessionStartCapabilitySchema.optional(),
	/** local-operator #4395 (docs/mobile.md "Steer journal order"): a stream
	 *  that sends `?steer_journal_order=1` gets each delivered phone steer at
	 *  its journal slot, repainted as `kind: "user"` with the same id — the
	 *  order `/history` and a fresh mount show. Optional and never defaulted:
	 *  absence is an older relay, and the client sends the parameter only when
	 *  this says `available: true`. Loose, so a later field never fails a frame. */
	steer_journal_order: z
		.looseObject({ available: z.boolean().optional() })
		.optional(),
	/** Incremental session projection SSE deltas (`?delta=1`). */
	projection_delta: versionedCapabilitySchema.optional(),
	/** Signed ask answers: optional and never defaulted, like every sibling
	 *  capability block — an older relay's silence is `available: false`. */
	ask_answer_proof: versionedCapabilitySchema.optional(),
	/** Lazy collapsed tool details (`?details=lazy`, `GET .../entries/{id}/details`). */
	lazy_tool_details: versionedCapabilitySchema.optional(),
	/** Incremental list SSE deltas (`?delta=1`). */
	list_delta: versionedCapabilitySchema.optional(),
	/** Mobile Voice Lock calibration routes (`GET /api/voice-profiles` and
	 *  `POST /api/voice-profiles/{profile_id}/samples`). Strictly additive and
	 *  never defaulted: absence is an older relay, so Settings renders nothing
	 *  and sends zero requests. */
	voice_profiles: z.number().int().positive().optional(),
});

/** The frame-level unread aggregate (push/ack-sync S1, ADR 0006 §1.1).
 *  Deliberately NOT defaulted: an older relay omits the whole block and
 *  *absence means "unknown", never 0* — the default would be a zero this
 *  client must never invent. `count` is optional for the same reason at the
 *  field level: `degraded` non-empty means the machine could not read its own
 *  store, and a store that could not be read is not an empty pile. */
export const unreadBlockSchema = z.looseObject({
	/** Conversations with unread notifications — one conversation with three
	 *  unread completions counts once. Absent when `degraded` is non-empty. */
	count: z.number().int().optional(),
	/** An equality token, never an order (the daemon's `revision()`, whose three
	 *  terms move on a publish, a read, and a heal). Validated because the
	 *  mirror declares it; nothing in the app may sort by it.
	 *
	 *  OPTIONAL because the degraded shape omits it: when the listing is degraded
	 *  or the attention store has no revision, `SessionTable._unread_aggregate`
	 *  answers `{"degraded": [...]}` alone — no `count`, no `revision`. Requiring
	 *  it dropped the entire sessions frame exactly when the machine was already
	 *  struggling (the same class as TestFlight 628's `effort: null`). */
	revision: z.tuple([z.number(), z.number(), z.number()]).optional(),
	/** The daemon's own marker for "could not be read" (`["attention"]`). */
	degraded: z.array(z.string()),
});

/** The inbox block riding the session list frame (`{unread_count, waiting_count,
 *  high_water}`, contract §5.4). A SIBLING of `unread`, not a replacement: the
 *  two count different things (completions vs inbox items) and neither may be
 *  derived from the other.
 *
 *  ABSENT on an older relay, and absence means UNKNOWN, never 0 — the same rule
 *  `unreadBlockSchema` states, and the reason the entry points draw no number
 *  rather than a zero.
 *
 *  A PRESENT BLOCK WITH NO COUNTS IS ALSO UNKNOWN. The core answers `{}` when the
 *  inbox store cannot be read ("unknown, never zero", `daemon.py`
 *  `_notifications_block`), and the four counts are optional here for exactly
 *  that case: requiring them dropped the whole sessions frame — freezing the
 *  phone's conversation list over an inbox fault (NC5). `inboxBadgeCount` reads a
 *  block with no counts as `null`. */
export const notificationsBlockSchema = z.looseObject({
	/** The updates' unread count. */
	unread_count: z.number().int().optional(),
	/** Every pending ask (read and unread). */
	waiting_count: z.number().int().optional(),
	/** The UNREAD asks among them: half of the badge (`items.counts`). Optional
	 *  because a relay that predates the split omits it, and the badge then adds
	 *  nothing rather than inventing zero (NC7 / D16). */
	waiting_unread_count: z.number().int().optional(),
	/** The through-token, for a bulk write's boundary. */
	high_water: z.number().int().optional(),
});

/**
 * The listing's rows, read ONE ROW AT A TIME.
 *
 * WHY: a single row the schema refuses used to reject the whole frame, and the
 * frame is also what carries `capabilities` (the bell's gate) and the inbox
 * counts — so TestFlight 628's one `effort: null` emptied the drawer AND hid the
 * bell. The rule this file already applies to additive display metadata
 * (`transcriptEntryDetailsSchema`: "costs the label, never the session") is
 * applied one level up: a malformed row costs that row, never the list.
 *
 * CONSTRAINTS: each row is still parsed by the full `sessionSummarySchema` —
 * nothing is coerced, defaulted or invented, and no row that fails is shown.
 * The envelope (`degraded`, `capabilities`, …) stays strict. The drop is LOGGED
 * with the failing paths only (never values: a row carries conversation names
 * and directories), so drift is visible in the device log rather than silent.
 * Drift is still caught at build time by the `sessionSummary` fixture parses and
 * by `session-list-wire.test.ts`, which asserts no real-shaped row is dropped.
 */
const sessionRowsSchema = z.array(z.unknown()).transform((rows) =>
	rows.flatMap((row, index) => {
		const parsed = sessionSummarySchema.safeParse(row);
		if (parsed.success) return [parsed.data];
		console.warn(
			`[contracts] dropped session row ${index}: ${parsed.error.issues
				.map((issue) => issue.path.map(String).join(".") || "<root>")
				.join(",")}`,
		);
		return [];
	}),
);

export const sessionListFrameSchema = z.looseObject({
	sessions: sessionRowsSchema,
	/** `[]` when healthy — present on every frame so "nothing to report" is
	 *  distinguishable from "too old to know". */
	degraded: z.array(z.string()),
	/** Optional on the schema and **never defaulted** — see `unreadBlockSchema`. */
	unread: unreadBlockSchema.optional(),
	/** The inbox's own counts, on the same frame the list already repaints from so
	 *  the phone needs no second stream (contract §5.4). Optional and never
	 *  defaulted: an older relay omits it, which means unknown. */
	notifications: notificationsBlockSchema.optional(),
	/* Defaulted through a factory for the same reason `stt` is: a loose object's
	 * input type carries an index signature, so a bare object literal is not
	 * assignable — and an older relay omitting the block must still yield a frame
	 * a screen can read without an absence check. */
	capabilities: capabilitiesSchema.default(() => capabilitiesSchema.parse({})),
	/** Content digest for `?have=<digest>` seed elision and `sessions_delta`. */
	digest: z.string().optional(),
});

/** Incremental list SSE update (`event: sessions_delta`) gated on
 *  `capabilities.list_delta` and `?delta=1`. */
export const sessionsDeltaSchema = z.looseObject({
	base_digest: nonEmpty,
	digest: nonEmpty,
	upsert: sessionRowsSchema.optional(),
	remove: z.array(nonEmpty).optional(),
	order: z.array(nonEmpty).optional(),
	fields: z.record(z.string(), z.unknown()).optional(),
	remove_fields: z.array(z.string()).optional(),
});

export const pastSessionSchema = z.looseObject({
	id: nonEmpty,
	name: z.string(),
	mtime: epochSeconds,
	forked: z.boolean(),
	body_match: z.boolean().optional(),
	/** Same tags pair and same older-relay reading as `sessionSummarySchema`. */
	tags: z.array(tagRefSchema).default([]),
	primary: z.string().nullable().default(null),
});

export const pastSessionsResponseSchema = z.looseObject({
	sessions: z.array(pastSessionSchema),
	degraded: z.array(z.string()),
});

export const searchSessionsResponseSchema = pastSessionsResponseSchema.extend({
	query: z.string(),
});

/* ---------------------------------------------------------------- projects */

/**
 * One milestone. `status` is the RELAY's derivation
 * (`local_operator/projects.py:milestone_status`) — closed because the
 * relay's own model declares it `Literal["completed", "overdue", "upcoming"]`,
 * and re-deriving it from `target_date`/`completed_at` here is how a chip in
 * this app starts disagreeing with a line in a tool result.
 *
 * `target_date`/`completed_at` keep `.nullable().default(null)`: absent means
 * the field is not set, and `null` stays `null` rather than becoming `""`.
 */
export const projectMilestoneSchema = z.looseObject({
	name: z.string(),
	target_date: z.string().nullable().default(null),
	completed_at: z.string().nullable().default(null),
	status: z.enum(["completed", "overdue", "upcoming"]),
});

/** One stored attachment on a history entry. `path` resolves on the machine
 *  that serves the payload; the client shows the name and the byte count. */
export const projectAttachmentSchema = z.looseObject({
	name: z.string().default(""),
	kind: z.string().default("data"),
	path: z.string().default(""),
	bytes: z.number().default(0),
	added_at: z.string().default(""),
});

/** One append-only history entry, newest last. */
export const projectUpdateSchema = z.looseObject({
	at: z.string().default(""),
	text: z.string().default(""),
	by: z.string().default(""),
	attachments: z.array(projectAttachmentSchema).default([]),
});

/**
 * One row of the listing (local-operator `ProjectSummary`).
 *
 * `progress_stale` defaults to `true`, which is the relay model's own default
 * (`ProjectSummary.progress_stale: bool = True`) — a row whose staleness the
 * relay did not state is treated as the row's own verdict, never re-derived
 * from `progress_updated_at` against the phone's clock. Every count here is the
 * relay's arithmetic; none is recomputed client-side.
 */
export const projectSummarySchema = z.looseObject({
	id: nonEmpty,
	name: z.string(),
	description: z.string().default(""),
	owner: z.string().nullable().default(null),
	team: z.string().nullable().default(null),
	title: z.string().nullable().default(null),
	/* Open on purpose: the relay's status is a `str`, and a status a newer relay
	 * invented must reach the screen's own unknown-status section rather than
	 * failing the whole listing parse. */
	status: z.string(),
	tags: z.array(z.string()).default([]),
	start_date: z.string().nullable().default(null),
	target_date: z.string().nullable().default(null),
	completed_at: z.string().nullable().default(null),
	estimate: z.number().nullable().default(null),
	estimate_unit: z.string().default("points"),
	milestones_completed: z.number().default(0),
	milestones_total: z.number().default(0),
	sessions: z.number().default(0),
	live_sessions: z.number().default(0),
	coordination_sessions: z.number().default(0),
	progress_stale: z.boolean().default(true),
	progress_updated_at: z.number().nullable().default(null),
	progress_refreshed_at: z.number().nullable().default(null),
	progress_refreshed_by: z.string().default(""),
	updated_at: z.number().default(0),
});

/** The full record behind `GET /api/projects/{key}`. */
export const projectViewSchema = z.looseObject({
	id: nonEmpty,
	name: z.string(),
	description: z.string().default(""),
	owner: z.string().nullable().default(null),
	team: z.string().nullable().default(null),
	title: z.string().nullable().default(null),
	status: z.string(),
	progress: z.string().default(""),
	progress_updated_at: z.number().nullable().default(null),
	progress_reported_by: z.string().default(""),
	progress_refreshed_at: z.number().nullable().default(null),
	progress_refreshed_by: z.string().default(""),
	progress_stale: z.boolean().default(true),
	tags: z.array(z.string()).default([]),
	sessions: z.array(z.string()).default([]),
	coordination_sessions: z.array(z.string()).default([]),
	created_at: z.number().default(0),
	updated_at: z.number().default(0),
	start_date: z.string().nullable().default(null),
	target_date: z.string().nullable().default(null),
	completed_at: z.string().nullable().default(null),
	estimate: z.number().nullable().default(null),
	estimate_unit: z.string().default("points"),
	milestones: z.array(projectMilestoneSchema).default([]),
	updates: z.array(projectUpdateSchema).default([]),
});

/**
 * One linked session row. `runtime`/`subagents`/`todos` are free-form
 * passthroughs: the shapes are the runtime record's own and this client reads
 * only `runtime.state`, so validating further would reject frames the relay
 * considers valid. They stay NULLABLE, because `null` is a wired value for a
 * coordination row and collapsing it to `{}` would invent a live-looking row.
 */
export const linkedSessionSchema = z.looseObject({
	session_id: nonEmpty,
	role: z.enum(["work", "coordination"]).default("work"),
	exists: z.boolean(),
	title: z.string().nullable().default(null),
	created_at: z.number().nullable().default(null),
	archived: z.boolean().default(false),
	runtime: z.record(z.string(), z.unknown()).nullable().default(null),
	subagents: z.record(z.string(), z.unknown()).nullable().default(null),
	todos: z.record(z.string(), z.unknown()).nullable().default(null),
});

/** `GET /api/projects` — the listing. */
export const projectsResponseSchema = z.looseObject({
	projects: z.array(projectSummarySchema),
});

/** `GET /api/projects/{key}` — the row plus its composed link rows. */
export const projectDetailResponseSchema = z.looseObject({
	project: projectViewSchema,
	links: z.array(linkedSessionSchema).default([]),
});

/**
 * A project write that answers with the row's SUMMARY (`POST /api/projects`).
 *
 * `ok` is the literal `true` the relay writes, checked rather than assumed: a
 * caller that gates on it cannot read a refusal body — the relay's refusals are
 * `{"error", "code"}` and never carry `ok` — as a success. The summary is
 * validated by the SAME schema the listing's rows use, so a created row and a
 * listed row cannot be described differently by this client.
 */
export const projectWriteResponseSchema = z.looseObject({
	ok: z.literal(true),
	project: projectSummarySchema,
});

/** `DELETE /api/projects/{key}` — the relay's own read-back of the outcome. */
export const projectDeleteResponseSchema = z.looseObject({
	ok: z.literal(true),
	deleted: z.boolean(),
});

/**
 * A milestone write's answer (`POST`/`DELETE` on `…/milestones`): the whole
 * project view, derived statuses included. The view schema is the detail
 * route's own, so the milestone list cannot be described two ways.
 */
export const projectMilestoneResponseSchema = z.looseObject({
	ok: z.literal(true),
	project: projectViewSchema,
});

export const historyResponseSchema = z.looseObject({
	entries: z.array(transcriptEntrySchema),
	has_more: z.boolean(),
	unavailable: z.string().optional(),
	inline_ui: z.unknown().optional(),
});

export const slashCommandSchema = z.looseObject({
	name: nonEmpty,
	description: z.string(),
	aliases: z.array(z.string()),
	arguments: z.enum(["none", "optional", "required"]),
});

export const commandsResponseSchema = z.looseObject({
	commands: z.array(slashCommandSchema),
});

/** One row of `GET /api/skills?session_id=`. The relay sorts by name and caps
 *  the list; `hidden` marks a skill whose `hide` frontmatter suppresses
 *  automatic selection (the picker still offers it: being typed is exactly the
 *  case `hide` leaves open). `hidden` is optional so a relay that omits it is
 *  read as "not hidden" rather than refusing the whole catalogue. */
export const skillEntrySchema = z.looseObject({
	name: nonEmpty,
	description: z.string(),
	hidden: z.boolean().default(false),
});

export const skillsResponseSchema = z.looseObject({
	skills: z.array(skillEntrySchema),
});

/** The additive `skills` block a prompt/steer receipt carries when the relay
 *  honoured `expand_skills`: names WITHOUT the `$`. Absent on a relay that does
 *  not expand. */
export const skillExpansionReceiptSchema = z.looseObject({
	attached: z.array(z.string()),
	skipped: z.array(z.string()),
});

export const modelEntrySchema = z.looseObject({
	selector: nonEmpty,
	provider: z.string(),
	model_id: z.string(),
	name: z.string(),
	label: z.string().optional(),
	connected: z.boolean().optional(),
	aggregated: z.boolean().optional(),
	/** The row's effort ladder, lowest first (local-operator v0.101.9,
	 *  `docs/design/mobile-start-receipts.md` "Picking a model and effort"). THREE
	 *  readings, and they must stay three: a list is the ladder the effort picker
	 *  offers; `[]` means the model has NO effort setting (offer nothing, send
	 *  nothing); an ABSENT key means the computer does not know the ladder — an
	 *  older daemon, or an aggregator id it has not read — so the picker offers the
	 *  whole vocabulary and the session clamps. Never defaulted: a default `[]`
	 *  would hide a real control, a default list would invent rungs. */
	efforts: z.array(z.string()).optional(),
});

/** What a start that names no `provider`/`model_id`/`effort` runs on this
 *  computer — the configured model, and its effort clamped to that model's
 *  ladder (`null` when the model has no ladder). */
export const modelDefaultSchema = z.looseObject({
	selector: nonEmpty,
	provider: z.string(),
	model_id: z.string(),
	effort: z.string().nullable(),
});

export const modelsResponseSchema = z.looseObject({
	models: z.array(modelEntrySchema),
	/** The computer's resolved default. `null` means it resolved none (say
	 *  "unavailable"); an ABSENT key means an older daemon that never published
	 *  one. Kept as two readings rather than defaulted, because the home chip says
	 *  different things for them. */
	default: modelDefaultSchema.nullable().optional(),
});

/** One agent `GET /api/start-targets` offers (local-operator #4367,
 *  `mobile/daemon.py` `_start_targets_payload`). Projected from the desktop's
 *  own `profile_catalogue`, so `name` is exactly what the start route accepts
 *  and `label` is already painted by the shared display rules — the phone shows
 *  it rather than re-deriving one. Only `name` is load-bearing: every other
 *  field is decoration a later relay may drop, so each is optional and loose. */
export const startTargetAgentSchema = z.looseObject({
	name: nonEmpty,
	label: z.string().optional(),
	/** `role` | `specialist`. */
	kind: z.string().nullable().optional(),
	/** `builtin` | `installed` | `custom`; the picker hides `builtin` rows, the
	 *  desktop menu's `draftTargetRoster` rule. */
	source: z.string().nullable().optional(),
	description: z.string().optional(),
	/** With `avatar_sha256`, the key to the existing
	 *  `/v1/agents/{agent_id}/avatar` route; either `null` draws the glyph. */
	agent_id: z.string().nullable().optional(),
	avatar_sha256: z.string().nullable().optional(),
});

/** One team the start route can bind. Teams carry no picture of their own
 *  (`Team` has no avatar field), so the row draws a team glyph. */
export const startTargetTeamSchema = z.looseObject({
	name: nonEmpty,
	label: z.string().optional(),
	description: z.string().optional(),
	/** The manager's profile name; `""` when the relay could not say. */
	manager: z.string().optional(),
	member_count: z.number().int().nonnegative().optional(),
});

/** `GET /api/start-targets`. `degraded: true` arrives with EMPTY lists when the
 *  registries could not be read, so "could not read" and "you have none" stay
 *  two readings the sheet words differently. Absent `degraded` is `false`. */
export const startTargetsResponseSchema = z.looseObject({
	agents: z.array(startTargetAgentSchema),
	teams: z.array(startTargetTeamSchema),
	degraded: z.boolean().default(false),
});

export const directoriesSchema = z.looseObject({
	home: z.string(),
	recent: z.array(z.string()),
	tmp: z.string().optional(),
	/** Where a session starts when the client names no directory, resolved by the
	 *  computer with the SAME function its start route uses. Optional because a
	 *  computer older than that field does not publish it — the client then starts
	 *  in `home`, the one path the spawn gate always admits, rather than guessing. */
	default: z.string().optional(),
});

export const healthzResponseSchema = z.looseObject({
	ok: z.boolean(),
	version: z.number(),
	sessions: z.number().int(),
	dist: z.boolean(),
});

export const apiErrorSchema = z.looseObject({
	error: z.string(),
	code: z.string().optional(),
});

/* Operator challenge and phone pairing responses, checked against the daemon's
 * own dict literals (`local_operator/mobile/daemon.py` and `pair_requests.py`)
 * rather than the hand-written client types alone. `device_id` on an unpaired
 * `pairingStatus` echoes any path segment (fixtures `pair-status-bad-id.json`
 * and `pair-status-unknown-device.json` pin non-32-hex echoes). */
export const locationConsentDeviceSchema = z.looseObject({
	device_id: z.string().optional(),
	scopes: z.array(z.string()).optional(),
	granted_at: z.number().nullable().optional(),
	granted_surface: z.string().nullable().optional(),
	device_label: z.string().nullable().optional(),
	revoked_at: z.number().nullable().optional(),
	revoked: z.boolean().optional(),
});

/** Redacted `GET /api/location-consent` summary — never carries coordinates. */
export const locationConsentSummarySchema = z.looseObject({
	version: z.number().optional(),
	this_device_id: z.string().nullable().optional(),
	devices: z
		.union([
			z.record(z.string(), locationConsentDeviceSchema),
			z.array(locationConsentDeviceSchema),
		])
		.optional(),
	privacy_location_access: z.string().optional(),
	privacy_location_precision: z
		.enum(["coarse", "balanced", "precise"])
		.optional(),
	location_precision: z.enum(["coarse", "balanced", "precise"]).optional(),
	network_approx: z.boolean().optional(),
	network_approx_enabled: z.boolean().optional(),
	privacy_location_ip_fallback: z.boolean().optional(),
	consent_epoch: z.number().optional(),
});

export const operatorChallengeSchema = z.looseObject({
	challenge: z.string().regex(/^[0-9a-f]{64}$/i),
	expires_s: z.number().int().nonnegative(),
	session_id: z.string().min(1),
	action: z.enum(["approve", "loosen", "answer", "location"]),
	request_id: z.string(),
});

export const pairingStatusSchema = z.looseObject({
	paired: z.boolean(),
	device_id: z.string().min(1),
	certificate: z.string().optional(),
	operator_key_id: z.string().optional(),
	operator_spki: z.string().optional(),
	scope: z.array(z.string()).optional(),
	exp: z.number().int().optional(),
	name: z.string().optional(),
	authority_ready: z.boolean().optional(),
});

export const pairAvailabilitySchema = z.looseObject({
	available: z.boolean(),
	reason: z.string(),
});

export const pairPlatformSchema = z.enum(["ios", "android", "web"]);

export const pairClaimResponseSchema = z.looseObject({
	nd: z.string().min(1),
	computer_id_pub: z.string().min(1),
	anchor: z
		.looseObject({
			key_id: z.string(),
			spki_fp: z.string(),
			statement_digest: z.string(),
		})
		.optional(),
	expires_at: z.number().optional(),
});

export const pairRecordSchema = z.looseObject({
	approval_id: z.string().min(1),
	request_id: z.string().min(1),
	state: z.string(),
	expires_at: z.number().optional(),
	device: z.looseObject({ device_id: z.string().optional() }).optional(),
	what: z
		.looseObject({
			pair_phone: z
				.looseObject({
					via: z
						.looseObject({
							route: z.string().optional(),
							account: z.string().optional(),
							attested: z.string().optional(),
						})
						.optional(),
					computer_id_pub: z.string().optional(),
				})
				.optional(),
		})
		.optional(),
});

/** Error extras on `POST /api/pair/request` and withdraw (`daemon.py`
 *  `api_pair_request` / `api_pair_request_withdraw` refusal payloads). Used at
 *  the endpoint's `accept` boundary; the fixture corpus classifies `{error}` as
 *  `apiError`. */
export const pairRefusalSchema = z.looseObject({
	error: z.string().optional(),
	code: z.string().optional(),
	same_key: z.boolean().optional(),
	request_id: z.string().optional(),
	retry_after_s: z.number().optional(),
});

export const pairRequestStatusSchema = z.looseObject({
	state: z.string(),
	reason: z.string(),
	mode: z.enum(["confirm", "code"]).optional(),
	device_id: z.string().optional(),
	expires_at: z.number().optional(),
});

export const pairWithdrawResponseSchema = z.looseObject({ state: z.string() });

export const pairCodeClaimSchema = z.looseObject({
	ok: z.literal(true),
	device_id: z.string(),
});

export const commandAckSchema = z.looseObject({
	ok: z.literal(true),
	detail: z.string(),
	/** A routed slash can refuse or do nothing even with HTTP 200. */
	tone: z.string().optional(),
	refused: z.boolean().optional(),
	skills: skillExpansionReceiptSchema.optional(),
	/* THE `child_input` RECEIPT (`docs/SUBAGENT_COMPOSER.md` §3.3), additive on
	 * the one ack shape every op answers with. `job_id` is the CANONICAL id
	 * AFTER the call: a `resumed` outcome relaunches a settled child under a new
	 * id, and every client re-keys its page, draft and watch to it, keeping the
	 * old id (`resumed_from`) only as a back-reference (§3.5). Absent from every
	 * other op's ack. */
	job_id: z.string().optional(),
	/* OPEN, not an enum (agent review round 1, B1). The word is the runtime's
	 * `DeliveryOutcome` forwarded verbatim (`harness/comms.py`: `injected`,
	 * `queued`, `resumed`, `paused`, `cancelled`, `switched`, `failed`), and the
	 * closed list `injected|queued|resumed` rejected the REAL `child_pause` ack
	 * (`outcome: "paused"`), so every Stop on a child painted an error although
	 * the child had paused. The client branches on the two words it needs
	 * (`resumed` re-keys, `failed` is a refusal) and lets the rest through: a
	 * receipt with a word this build does not know is still a 200 receipt. */
	outcome: z.string().optional(),
	resumed_from: z.string().optional(),
	/** `child_set_model`'s receipt: the label and rung now in force. */
	model_label: z.string().optional(),
	effort: z.string().optional(),
	/** Additive on `ask_respond` / `ask_decline` (`asks/answer_proof.py`
	 *  `reply_block`); absent on older runtimes and every other op. */
	answer_proof: z
		.looseObject({
			counted: z.boolean(),
			surface: z.string(),
			reason: z.string(),
		})
		.optional(),
});

/** `child_status`'s payload (`docs/SUBAGENT_COMPOSER.md` §3.5): the child's
 *  live state plus the per-model effort rungs, which are NOT folded into every
 *  projection frame (they are per model, and the frame carries 50 rows). Read on
 *  demand — when the child page opens and after a `child_set_model` ack — so the
 *  model and effort sheets offer the rungs the CHILD's model has, not the
 *  parent's. Every field but `job_id` is optional: the relay forwards whatever
 *  its runtime answered, and a partial answer must degrade a sheet, never fail
 *  the page. */
export const childStatusSchema = z.looseObject({
	job_id: nonEmpty,
	status: z.string().optional(),
	live: z.boolean().optional(),
	paused: z.boolean().optional(),
	resumable: z.boolean().optional(),
	streaming: z.boolean().optional(),
	queued_steers: z.number().int().optional(),
	model: z
		.looseObject({
			provider: z.string().optional(),
			model_id: z.string().optional(),
			label: z.string().optional(),
			requested_label: z.string().optional(),
		})
		.optional(),
	effort: z.string().optional(),
	effort_choices: z.array(z.string()).optional(),
	audio_capable: z.boolean().optional(),
	/** `null` on the real relay for a child whose session dir is not kept
	 *  (`comms.py child_status`: `record.session_dir.name if … else None`). */
	session_id: z.string().nullable().optional(),
	/* The two fields the real answer carries beyond the contract's list: the
	 * composer's `input_ready` fact (also on the roster row) and the child's
	 * label. Optional, like everything but `job_id`. */
	input_ready: z.boolean().optional(),
	label: z.string().optional(),
});

/** The `child_status` ANSWER as the relay sends it (agent review round 1, M1):
 *  `mobile/daemon.py` wraps the runtime's payload — `{ok: true, status: {…}}` —
 *  rather than spreading it into the one-line ack shape, and the client read
 *  the flat payload, so `effort_choices` never arrived from a real relay.
 *  `endpoints.childStatus` parses THIS and hands its callers `.status`. */
export const childStatusAckSchema = z.looseObject({
	ok: z.literal(true),
	status: childStatusSchema,
});

/** `GET /api/sessions/{id}/supplements/{digest}/document` — one stored turn
 *  supplement component, assembled to its document, as `{html}` (memo §2.7;
 *  the relay's read route). Never `text/html`: no host may navigate a browsing
 *  context to a URL, so the bytes travel as JSON and the host mounts them in a
 *  sandboxed frame (`features/session/supplements.ts`). */
export const supplementDocumentSchema = z.looseObject({
	html: z.string(),
});

/** One message behind an inbound Team Bridge card (local-operator #4238,
 *  `card_body.py`). Every field degrades instead of failing the read: a field of
 *  the wrong type becomes absent, and an item that is not an object at all
 *  becomes `state: "unavailable"` — so one odd item can neither blank its
 *  siblings nor be painted as a moderation outcome nobody stated. */
export const bridgeCardBodyItemSchema = z
	.looseObject({
		message_id: z.string().optional().catch(undefined),
		conversation_id: z.string().optional().catch(undefined),
		state: z.string().catch("unavailable"),
		body: z.string().optional().catch(undefined),
		source: z.string().optional().catch(undefined),
		hold: z
			.looseObject({
				class: z.string().optional().catch(undefined),
				held_for_s: z.number().optional().catch(undefined),
			})
			.optional()
			.catch(undefined),
		reason: z.string().optional().catch(undefined),
	})
	.catch({ state: "unavailable" });

/** `GET /api/sessions/{id}/bridge-cards/{entry_id}/body` — the relay's answer
 *  for one `team_bridge_message` row (design §4): `{v, items, more}`, at most
 *  20 items with the remainder counted in `more`. */
export const bridgeCardBodySchema = z.looseObject({
	/* Pinned to the version this reader understands: a future `v:2` shape fails
	 *  the parse, which the loader reads as "unavailable", rather than being
	 *  read with v1 meaning (review round 1, M1). */
	v: z.literal(1),
	// Additive display-only facts (core ebe4a4103ae2). Bad metadata must not
	// discard a screened body, and older relays omit this object entirely.
	card: z
		.looseObject({
			received_at: z.iso.datetime().optional().catch(undefined),
			thread_reply: z.boolean().optional().catch(undefined),
		})
		.optional()
		.catch(undefined),
	items: z.array(bridgeCardBodyItemSchema),
	more: z.number().catch(0),
});

export const seenResponseSchema = z.looseObject({
	ok: z.literal(true),
	attention: completionAttentionSchema,
});

/** `GET /api/push/conversation/{handle}` — a push tap's opaque handle resolved
 *  to its conversation (`daemon.py` `api_push_conversation`, ADR 0006 §3.1).
 *  An unknown handle is a clean `404` this schema never sees. */
export const pushConversationResponseSchema = z.looseObject({
	session_id: nonEmpty,
});

/** `POST /api/push/register` (local-operator `push_devices.register`).
 *  `device_key` appears in this response only; refusals (revoked / unpaired /
 *  machine-only) arrive as the relay's own error bodies, never here. */
export const pushRegisterResponseSchema = z.looseObject({
	ok: z.literal(true),
	device_id: nonEmpty,
	device_key: nonEmpty,
	registered_at: z.number(),
	/* Optional and NOT `nonEmpty`: an older daemon omits it, and an empty value
	 * must not fail the whole registration (the device key above is the part
	 * that cannot be lost). The reader treats "" exactly like absence. */
	computer_handle: z.string().optional(),
});

/** One `GET /api/push/devices` row. `state` stays an open string: the four
 *  names are known today and a renderer maps them through the core's own
 *  descriptions; an unknown state must render through the fallback, not reject
 *  the frame. */
export const pushDeviceRowSchema = z.looseObject({
	device_id: nonEmpty,
	platform: z.string(),
	app_version: z.string(),
	registered_at: z.number(),
	last_seen_at: z.number(),
	state: z.string(),
	name: z.string().optional(),
	credential_live: z.boolean().optional(),
	last_authenticated_at: z.number().optional(),
});

export const pushDevicesResponseSchema = z.looseObject({
	devices: z.array(pushDeviceRowSchema),
	precedence: z.string(),
});

export const pushDeviceDeleteResponseSchema = z.looseObject({
	ok: z.literal(true),
});

export const pinResponseSchema = z.looseObject({
	ok: z.literal(true),
	/** The state the store read back — a caller cannot be told a pin the reader
	 *  pruned. */
	pinned: z.boolean(),
});

/** The durable receipt can precede the runtime, never the SID. Only an
 * explicit starting receipt can omit the pid of a ready process. */
export const startSessionResponseSchema = z.union([
	z.looseObject({
		ok: z.literal(true),
		pid: z.number().int(),
		session_id: nonEmpty,
		starting: z.literal(false).optional(),
	}),
	z.looseObject({
		ok: z.literal(true),
		starting: z.literal(true),
		session_id: nonEmpty,
	}),
]);

export const resumeSessionResponseSchema = z.looseObject({
	ok: z.literal(true),
	pid: z.number().int(),
	session_id: nonEmpty,
});

/* ---------------------------------------------------------------- command ops */

/** The ops the relay's `validate_control_frame` accepts *from HTTP*. Ops typed
 *  in the client but refused by the relay (`new_conversation`,
 *  `resume_session`) are deliberately NOT in this union: the dedicated routes
 *  (`POST /api/sessions/start`, `/api/sessions/resume`) are the way, and a
 *  schema that admits them invites UI built on a 422. */
export const commandOpSchema = z.discriminatedUnion("op", [
	z.looseObject({
		op: z.literal("prompt"),
		/** Mandatory over HTTP even though protocol-v2 loopback clients omit it. */
		command_id: z.uuid(),
		text: z.string(),
		images: z.array(promptImageSchema).optional(),
		input_mode: inputModeSchema.optional(),
		input_path: z.string().max(96).optional(),
		expand_skills: z.boolean().optional(),
	}),
	z.looseObject({
		op: z.literal("steer"),
		command_id: z.uuid(),
		text: z.string(),
		images: z.array(promptImageSchema).optional(),
		input_mode: inputModeSchema.optional(),
		input_path: z.string().max(96).optional(),
		expand_skills: z.boolean().optional(),
	}),
	z.looseObject({ op: z.literal("abort") }),
	z.looseObject({
		op: z.literal("cancel"),
		mode: z.enum(["graceful", "immediate"]).optional(),
	}),
	z.looseObject({
		op: z.literal("set_model"),
		provider: nonEmpty,
		model_id: nonEmpty,
		effort: nonEmpty.optional(),
		defer_ok: z.boolean().optional(),
		request_id: nonEmpty.optional(),
	}),
	z.looseObject({
		op: z.literal("set_effort"),
		effort: nonEmpty,
		defer_ok: z.boolean().optional(),
		request_id: nonEmpty.optional(),
	}),
	z.looseObject({
		op: z.literal("slash"),
		command: nonEmpty,
		args: z.string(),
	}),
	z.looseObject({
		op: z.literal("slash_result"),
		command: nonEmpty,
		args: z.string(),
		images: z.array(promptImageSchema).optional(),
	}),
	z.looseObject({
		op: z.literal("approval_answer"),
		request_id: nonEmpty,
		approved: z.boolean(),
		remember: z.boolean(),
	}),
	z.looseObject({
		op: z.literal("location_provide"),
		request_id: nonEmpty,
		nonce: nonEmpty,
		lat: z.number().min(-90).max(90),
		lng: z.number().min(-180).max(180),
		accuracy_m: z.number().min(0).max(100000),
		recorded_at_ms: z.number().int().positive(),
		source: z.enum([
			"ios_corelocation",
			"android_fused",
			"mac_corelocation",
			"browser_geolocation",
		]),
		os_reduced_accuracy: z.boolean().optional(),
		operator_sig: z.string().optional(),
		operator_key_id: z.string().optional(),
		operator_cert: z.string().optional(),
	}),
	z.looseObject({
		op: z.literal("location_cancel"),
		request_id: nonEmpty,
		reason: z
			.enum([
				"declined",
				"cancelled",
				"os_denied",
				"unsupported_capability",
				"fix_failed",
			])
			.optional(),
		detail: z.string().max(200).optional(),
	}),
	z.looseObject({
		op: z.literal("ask_answer"),
		request_id: nonEmpty,
		value: z.string(),
		/** The question the card was showing; the relay rejects an answer for a
		 *  question the picker has advanced past. */
		question_index: z.number().int(),
	}),
	/* THE QUEUED-ASK FAMILY (design §4). `ask_respond` is ATOMIC per ask: one map
	 * of question id → chosen labels for the WHOLE ask, so a partial map is
	 * refused rather than half-applied. The relay validates the same fields
	 * server-side (`types.py:337-355`); validating here catches it on the device. */
	z.looseObject({
		op: z.literal("ask_respond"),
		ask_id: nonEmpty,
		answers: z.record(z.string(), z.array(z.string())),
	}),
	z.looseObject({ op: z.literal("ask_decline"), ask_id: nonEmpty }),
	z.looseObject({ op: z.literal("ask_dismiss"), ask_id: nonEmpty }),
	z.looseObject({ op: z.literal("recall_steer"), command_id: z.uuid() }),
	/* THE SUBAGENT-MESSAGING FAMILY (`docs/SUBAGENT_COMPOSER.md` §3.3, §3.7):
	 * job-addressed ops on the parent's command route — `op` + `job_id` in the
	 * body, NEVER an optional `job_id` on `prompt`/`steer`. The relay has
	 * prompt-specific cold-wake, skill-expansion and busy-refusal branches that
	 * must not fire for a child, and a new op fails CLOSED on an old runtime
	 * (`unknown op`) instead of silently steering the root. `child_input` carries
	 * the same body `steer` does plus the child-only fields: `delivery` is the
	 * composer's send/steer/queue chord, `resume` is the EXPLICIT wake of a settled
	 * or paused child (without it a settled target answers `409 child_not_live`),
	 * and `model` picks the model a resume relaunches under. */
	z.looseObject({
		op: z.literal("child_input"),
		job_id: nonEmpty,
		command_id: z.uuid(),
		text: z.string(),
		images: z.array(promptImageSchema).max(8).optional(),
		input_mode: inputModeSchema.optional(),
		input_path: z.string().max(96).optional(),
		delivery: z.enum(["steer", "queue", "both"]).optional(),
		resume: z.boolean().optional(),
		model: z.string().optional(),
	}),
	/* `child_set_model` needs the provider+model pair together, or `effort`
	 * alone; the refinement is the runtime's own rule (`validate_control_frame`),
	 * caught on the device so a malformed change never costs a round trip. */
	z
		.looseObject({
			op: z.literal("child_set_model"),
			job_id: nonEmpty,
			provider: nonEmpty.optional(),
			model_id: nonEmpty.optional(),
			effort: nonEmpty.optional(),
			request_id: z.string().optional(),
		})
		.refine(
			(body) =>
				(body.provider !== undefined && body.model_id !== undefined) ||
				(body.provider === undefined &&
					body.model_id === undefined &&
					body.effort !== undefined),
			{
				message:
					"child_set_model needs provider and model_id together, or effort alone",
			},
		),
	z.looseObject({
		op: z.literal("child_recall"),
		job_id: nonEmpty,
		command_id: z.uuid(),
	}),
	z.looseObject({
		op: z.literal("child_pause"),
		job_id: nonEmpty,
		reason: z.string().optional(),
	}),
	z.looseObject({ op: z.literal("child_status"), job_id: nonEmpty }),
	z.looseObject({ op: z.literal("ping") }),
	z.looseObject({ op: z.literal("snapshot") }),
	/* THE TURN-SUPPLEMENT FAMILY (`docs/design/turn-supplements.md` §2.7).
	 * Additive typed frames on the one command route every mutation uses; the
	 * runtime re-checks the anchor+job pair against its own live registry, so a
	 * stale pair is the runtime's refusal to make, not this schema's. `steer`
	 * carries the one-shot instruction text, bounded by the contract's 500
	 * characters (`STEER_TEXT_MAX_CHARS`) so an over-long instruction is
	 * refused on the device rather than as a runtime 422. */
	z.looseObject({
		op: z.literal("supplement_cancel"),
		anchor: nonEmpty,
		job: nonEmpty,
	}),
	z.looseObject({
		op: z.literal("supplement_steer"),
		anchor: nonEmpty,
		job: nonEmpty,
		text: z.string().min(1).max(500),
	}),
	z.looseObject({
		op: z.literal("supplement_restart"),
		anchor: nonEmpty,
		job: nonEmpty,
	}),
]);

/* --------------------------------------------------------------------- SSE */

/** The `event:` names the relay's streams carry: `sessions` and `projection`
 *  ride `/api/sessions/events` and `/api/sessions/{id}/events`, and `config`
 *  rides `/api/config/events` (wave-5 slice D, local-operator #2218). The event
 *  name is part of the framing contract, so it is validated rather than
 *  ignored. */
export const sseEventNameSchema = z.enum([
	"sessions",
	"projection",
	"config",
	"unchanged",
]);

export const sessionsStreamFrameSchema = z.looseObject({
	event: z.literal("sessions"),
	data: sessionListFrameSchema,
});

export const projectionStreamFrameSchema = z.looseObject({
	event: z.literal("projection"),
	data: sessionProjectionSchema,
});

/* ------------------------------------------------------- Radient Guard (twin) */

/* Loose on purpose (see `GuardPrompt` in types.gen.ts): the host's enums grow,
 * and a value this build does not know is handled by the model layer, not
 * rejected at the boundary. The two things that ARE required are the ones a
 * wrong answer would turn into a wrong sentence about sharing: `mode`, and each
 * org's `state`. */
/* An org name is sanitised ON PARSE (`displayName`): it is interpolated into the
 * question the member answers, and a hostile relay must not be able to forge the
 * sentence above Share. The tenant id (an identifier, never displayed) is not. */
const guardOrgName = z.string().transform(displayName);
const guardPromptSchema = z.looseObject({
	approval_id: z.string().nullable(),
	collection_rev: z.number(),
	reason: z.string(),
	widening: z.boolean(),
	asked_scopes: z.array(z.string()),
	grant_scopes: z.array(z.string()),
});
const guardOrgSchema = z.looseObject({
	tenant: z.string().min(1),
	org: guardOrgName,
	role: z.string(),
	state: z.string().min(1),
	reason: z.string().default(""),
	since: z.number().nullable().default(null),
	answered_via: z.string().default(""),
	scopes_shared: z.array(z.string()).default([]),
	prompt: guardPromptSchema.nullable().default(null),
	can_revoke: z.boolean(),
	can_share_again: z.boolean(),
});
export const guardNonTeamCardSchema = z.looseObject({
	trial_days: z.number().int().nullable().default(null),
	org: guardOrgName.nullable().default(null),
	url: z.string(),
	role: z.string().nullable().optional(),
});
export const guardStatusSchema = z.looseObject({
	mode: z.string().min(1),
	badge: z.string().default(""),
	orgs: z.array(guardOrgSchema).default([]),
	reports: z
		.array(
			z.looseObject({
				id: z.string(),
				tenant: z.string(),
				org: guardOrgName,
				kind: z.string(),
				created_at: z.number(),
			}),
		)
		.default([]),
	notices: z
		.array(
			z.looseObject({
				id: z.number(),
				tenant: z.string(),
				kind: z.string(),
				org: guardOrgName,
				scopes: z.array(z.string()),
				at: z.number(),
			}),
		)
		.default([]),
	insights: z
		.array(
			z.looseObject({
				tenant: z.string(),
				org: guardOrgName,
				url: z.string(),
			}),
		)
		.default([]),
	non_team: guardNonTeamCardSchema.nullable().default(null),
	backup_days: z.number().int().nullable().default(null),
	this_computer: z.string().default(""),
	can_answer: z.boolean().default(false),
	team_url: z.string(),
});
export const guardRevokeResultSchema = z.looseObject({
	tenant: z.string(),
	status: z.string(),
	code: z.string().default(""),
	org: guardOrgSchema.nullable().default(null),
});
export const guardShareAgainResultSchema = z.looseObject({
	tenant: z.string(),
	org: guardOrgSchema.nullable().default(null),
});
export const guardConsentCardSchema = z.looseObject({
	approval_id: z.string().min(1),
	state: z.string(),
	tenant: z.string(),
	org: guardOrgName,
	reason: z.string(),
	widening: z.boolean(),
	asked_scopes: z.array(z.string()),
	request_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
	disclosure_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
	signable: z.boolean(),
	refusal: z.string().optional(),
});
export const guardConsentAnswerSchema = z.looseObject({
	approval_id: z.string(),
	state: z.string(),
	tenant: z.string(),
});

/** Voice Lock enrolled profile metadata (`GET /api/voice-profiles` and
 *  `POST /api/voice-profiles/{profile_id}/samples`). Loose at the object
 *  boundary so future additive fields survive while required identifiers and
 *  counts stay strictly typed. */
export const VoiceProfileSchema = z.looseObject({
	id: nonEmpty,
	label: z.string(),
	sensitivity: z.string(),
	is_default: z.boolean(),
	vector_count: z.number().int().nonnegative(),
	created_at: z.string().nullable().optional(),
	updated_at: z.string().nullable().optional(),
});

export const VoiceLockConfigSchema = z.looseObject({
	mode: nonEmpty,
	profile_id: z.string(),
	sensitivity: nonEmpty,
});

export const VoiceProfilesResponseSchema = z.looseObject({
	profiles: z.array(VoiceProfileSchema),
	voice_lock: VoiceLockConfigSchema,
	max_samples_per_profile: z.number().int().positive(),
});

export const VoiceProfileSampleResponseSchema = z.looseObject({
	profile: VoiceProfileSchema,
});

/** Specific safe setting only, never a generic config mutation capability.
 * The backend owns policy choices, labels and defaults, including additions.
 * Refuse inconsistent/missing metadata rather than invent a saved phone value. */
export const accountRoutingSchema = z.looseObject({
	capability: z.literal("account-routing-v1"),
	setting: z
		.looseObject({
			key: z.literal("retry.accountSelectionPolicy"),
			label: z.string().min(1),
			help: z.string(),
			kind: z.literal("enum"),
			value: z.string().min(1),
			default: z.string().min(1),
			is_default: z.boolean(),
			choices: z
				.array(
					z.looseObject({
						value: z.string().min(1),
						label: z.string().min(1),
						description: z.string(),
					}),
				)
				.min(1),
		})
		.refine((row) => {
			const values = row.choices.map((choice) => choice.value);
			return (
				new Set(values).size === values.length &&
				values.includes(row.value) &&
				values.includes(row.default) &&
				row.is_default === (row.value === row.default)
			);
		}, "inconsistent account-routing metadata"),
});

/** `GET /api/config/events` (wave-5 slice D): one `config` frame's payload —
 *  the relay's RESOLVED language, live.
 *
 *  The shape is not relay-web-only: the desktop feed publishes the same frame,
 *  built by ONE shared builder on the core side
 *  (`local_operator/i18n/frames.py::config_frame_payload`, local-operator
 *  #2218 — pinned mechanically there by
 *  `tests/unit/test_i18n_config_frame_contract.py`), so this schema is the
 *  client's single reading of both surfaces. */
export const configFrameSchema = z.looseObject({
	/** The sorted flat registry-key spellings that actually moved (`["language"]`,
	 *  `["display.dock", "language"]`, …). Advisory; `[]` on the connect-time
	 *  baseline. */
	changed_keys: z.array(z.string()),
	/** The RESOLVED locale tag — never the raw setting (`auto` is resolved before
	 *  it is sent; a configured tag whose locale is not shipped resolves to `en`
	 *  today). The same value `GET /v1/capabilities` answers. Non-empty by
	 *  schema: a blank tag is not a language, and `language: ""` must not reach
	 *  the store as one. */
	language: nonEmpty,
});

/** The `config` stream's envelope, mirroring the two session streams'. */
export const configStreamFrameSchema = z.looseObject({
	event: z.literal("config"),
	data: configFrameSchema,
});

/* ----------------------------------------------------- gateway / edge errors */

/** The gateway's own refusal vocabulary (`gateway.py:73-95`). `local_prerequisite`
 *  and `reenrolment_required` are park-only and never reach a phone, but they
 *  are in the enum because a frame carrying one should still be parseable. */
export const gatewayRefusalReasonSchema = z.enum([
	"control_plane_unreachable",
	"authorization_refused",
	"authorization_deferred",
	"tunnel_not_authorized",
	"authorization_lease_pending",
	"login_required",
	"local_prerequisite",
	"reenrolment_required",
]);

/** `503` from the gateway: `{detail, reason, error}`. `detail` is written for a
 *  phone and is displayed verbatim; `reason` is what the client switches on, so
 *  a reason a future gateway adds falls back to `detail` rather than vanishing. */
export const gatewayRefusalSchema = z.looseObject({
	detail: z.string(),
	reason: z.string(),
	error: z.string(),
});

export const gatewayRefusalKnownSchema = gatewayRefusalSchema.extend({
	reason: gatewayRefusalReasonSchema,
});

/** `502` from the gateway when the relay daemon is not answering on loopback. */
export const gatewayRelayDownSchema = z.looseObject({
	error: z.literal("local harness unavailable"),
});

/* ------------------------------------------------------------ schema registry */

/**
 * Every schema, by the name the client uses to ask for one. `parse.ts` keys off
 * this map, so a payload cannot be parsed without a schema existing here — and
 * the type of `Registry` is derived from the map, so a name that is not a key is
 * a compile error rather than a runtime `undefined`.
 */

/* ------------------------------------------------------------------- library */

/**
 * The Library wire (`docs/design/library.md` §4, relay projection).
 *
 * Every row is read through the same additive-evolution rule as the rest of this
 * file: a field an older relay omits gets the defensible reading encoded as a
 * default (an absent name is the empty string, an absent favorite is false), and
 * `null` is kept where the contract says null is a fact — a chat that was never
 * linked, a primary tag that was never set. The one absence that is NOT defaulted
 * is the route itself: a relay without the Library capability omits
 * `features.library`, and the footer entry is hidden rather than guessed at.
 */
/** The preview classifier. An unknown kind from a newer relay becomes `other`
 *  rather than failing the whole page: a catalogue must not blank because one
 *  row learned a new extension. */
export const libraryKindSchema = z
	.enum([
		"image",
		"audio",
		"video",
		"pdf",
		"pptx",
		"docx",
		"markdown",
		"html",
		"spreadsheet",
		"text",
		"code",
		"other",
	])
	.catch("other");

export const libraryCategorySchema = z
	.enum([
		"image",
		"sound",
		"document",
		"presentation",
		"video",
		"spreadsheet",
		"code",
		"other",
	])
	.catch("other");

export const libraryOriginGroupSchema = z
	.enum(["generated", "created", "mentioned"])
	.catch("mentioned");

export const libraryTagRefSchema = z.looseObject({
	id: nonEmpty,
	name: nonEmpty,
	category: z.string().default("custom"),
});

/** A catalogue tag. `count` is the number of assets it names and is only
 *  meaningful on the listing route; an asset's own tag list has no count, so
 *  the default is `0` rather than an invented number. */
export const libraryTagSchema = z.looseObject({
	id: nonEmpty,
	name: nonEmpty,
	category: z.string().default("custom"),
	created_by: z.string().default("user"),
	/** The number of assets the tag names. Only the listing route fills it. */
	count: z.number().int().default(0),
	created_at: epochSeconds.default(0),
	updated_at: epochSeconds.default(0),
});

export const libraryAssetRefSchema = z.looseObject({
	type: z.enum(["path", "artifact"]),
	/** The display form. The absolute path is deliberately absent from the phone
	 *  projection (`display=True`), and a client never reconstructs one. */
	display_path: z.string().default(""),
	digest: z.string().nullable().default(null),
	content_type: z.string().nullable().default(null),
});

export const libraryOccurrenceSchema = z.looseObject({
	session_id: z.string().default(""),
	session_title: z.string().default(""),
	origin: z.string().default(""),
	tool: z.string().default(""),
	at: epochSeconds.default(0),
	intent: z.string().nullable().default(null),
	/** The journal sequence window; 0 when the scanner could not attribute one. */
	first_seq: z.number().int().default(0),
	last_seq: z.number().int().default(0),
	child_id: z.string().nullable().default(null),
	label: z.string().nullable().default(null),
});

export const libraryChatSchema = z.looseObject({
	session_id: nonEmpty,
	title: z.string().default(""),
	updated_at: epochSeconds.default(0),
});

export const libraryPreviewSchema = z.looseObject({
	state: z.enum(["ready", "unsupported"]).default("unsupported"),
	mime_type: z.string().default(""),
	pages: z.number().int().nullable().default(null),
});

export const libraryOrganizedSchema = z.looseObject({
	at: epochSeconds.default(0),
	by: z.string().default(""),
	confidence: z.number().nullable().default(null),
});

export const libraryAssetSchema = z.looseObject({
	id: nonEmpty,
	ref: libraryAssetRefSchema,
	name: z.string().default(""),
	derived_name: z.string().default(""),
	description: z.string().default(""),
	kind: libraryKindSchema,
	category: libraryCategorySchema,
	origin: z.string().default(""),
	origin_group: libraryOriginGroupSchema,
	origins: z.array(z.string()).default([]),
	tags: z.array(libraryTagRefSchema).default([]),
	primary_tag: z.string().nullable().default(null),
	/* Null is "not measured", never zero: the backend declares these nullable
	 *  for exactly that reason, and a zero would paint a 0 B tile. */
	size_bytes: z.number().nullable().default(null),
	width: z.number().nullable().default(null),
	height: z.number().nullable().default(null),
	duration_s: z.number().nullable().default(null),
	created_at: epochSeconds.default(0),
	modified_at: epochSeconds.default(0),
	last_seen_at: epochSeconds.default(0),
	exists: z.boolean().default(false),
	highlighted: z.boolean().default(false),
	highlight_why: z.string().nullable().default(null),
	occurrences: z.array(libraryOccurrenceSchema).default([]),
	session_count: z.number().int().default(0),
	chat: libraryChatSchema.nullable().default(null),
	preview: libraryPreviewSchema.default(() => libraryPreviewSchema.parse({})),
	organized: libraryOrganizedSchema.nullable().default(null),
	locked: z.boolean().default(false),
	favorite: z.boolean().default(false),
	archived: z.boolean().default(false),
});

export const libraryCountsSchema = z.looseObject({
	category: z.record(z.string(), z.number()).default(() => ({})),
	origin_group: z.record(z.string(), z.number()).default(() => ({})),
	kind: z.record(z.string(), z.number()).default(() => ({})),
});

export const libraryScanSchema = z.looseObject({
	sessions_total: z.number().int().default(0),
	sessions_scanned: z.number().int().default(0),
});

export const librarianStatusSchema = z.looseObject({
	enabled: z.boolean().default(false),
	session_id: z.string().default(""),
	paused: z.boolean().default(false),
	last_run_at: epochSeconds.default(0),
	last_summary: z.string().default(""),
});

export const libraryListResponseSchema = z.looseObject({
	state: z.enum(["ready", "building"]).default("ready"),
	revision: z.number().int().default(0),
	total: z.number().int().default(0),
	counts: libraryCountsSchema.default(() => libraryCountsSchema.parse({})),
	tags: z.array(libraryTagSchema).default([]),
	rows: z.array(libraryAssetSchema),
	next_cursor: z.string().nullable().default(null),
	cursor_reset: z.boolean().default(false),
	scan: libraryScanSchema.default(() => libraryScanSchema.parse({})),
	librarian: librarianStatusSchema.nullable().default(null),
});

export const libraryTagsResponseSchema = z.looseObject({
	tags: z.array(libraryTagSchema),
});

export const libraryTagResponseSchema = z.looseObject({
	tag: libraryTagSchema,
});

/** The chat-link routes answer the asset's active link, or `null` after a clear.
 *  `null` is the honest "this asset has no chat" — never an empty object. */
export const libraryChatResponseSchema = z.looseObject({
	asset_id: z.string().default(""),
	/** The relay's two shapes both read here: the desktop route answers
	 *  `{asset_id, chat, cleared}`, while the phone plane answers `{chat}` on a
	 *  link and `{ok, cleared}` on a clear. An absent `chat` is the cleared
	 *  state, never a parse failure. */
	chat: libraryChatSchema.nullable().default(null),
	/** True when a DELETE removed an existing link; false when there was none. */
	cleared: z.boolean().default(false),
});

export const SCHEMAS = {
	healthz: healthzResponseSchema,
	sessionListFrame: sessionListFrameSchema,
	sessionSummary: sessionSummarySchema,
	/** `POST /api/sessions/{id}/transfer`: the move's receipt. A refusal is NOT
	 *  parsed as a receipt — it arrives as the plane's `{error, code}` body and
	 *  travels through the error taxonomy, where its status (503 unconfirmed vs
	 *  409 refused) survives for the move surface to read. */
	transferReceipt: transferReceiptSchema,
	sessionProjection: sessionProjectionSchema,
	projectionDelta: projectionDeltaSchema,
	sessionsDelta: sessionsDeltaSchema,
	entryDetails: entryDetailsResponseSchema,
	unchangedFrame: unchangedFrameSchema,
	pastSessions: pastSessionsResponseSchema,
	searchSessions: searchSessionsResponseSchema,
	/** The tag reads/write answers (`local-operator` PR #2625, v0.82.3): the
	 *  catalogue and the canonical assignment read-back. Both are registered so
	 *  their routes parse at the same boundary as every other payload. */
	tags: tagsResponseSchema,
	sessionChecklist: z.object({
		revision: z.number().int().nonnegative(),
		items: z.record(
			z.string(),
			z.record(
				z.string(),
				z.object({
					source: z.string().regex(/^[0-9a-f]{8}$/),
					checked: z.boolean().nullable(),
					revision: z.number().int().nonnegative(),
				}),
			),
		),
	}),
	sessionTags: sessionTagsResponseSchema,
	history: historyResponseSchema,
	subagentRow: subagentRowSchema,
	subagentDetail: subagentDetailSchema,
	commands: commandsResponseSchema,
	skills: skillsResponseSchema,
	models: modelsResponseSchema,
	/** One entry, for the ranked-array fixture: `models.ranked.json` is a bare array
	 *  captured from `/api/models`, so it is validated element by element. */
	modelEntry: modelEntrySchema,
	directories: directoriesSchema,
	/** The new-chat target picker's roster (local-operator #4367). */
	startTargets: startTargetsResponseSchema,
	apiError: apiErrorSchema,
	commandAck: commandAckSchema,
	operatorChallenge: operatorChallengeSchema,
	pairingStatus: pairingStatusSchema,
	pairAvailability: pairAvailabilitySchema,
	pairClaimResponse: pairClaimResponseSchema,
	pairRecord: pairRecordSchema,
	pairRequestStatus: pairRequestStatusSchema,
	pairWithdrawResult: pairWithdrawResponseSchema,
	pairCodeClaim: pairCodeClaimSchema,
	/** `child_status`'s on-demand payload (`docs/SUBAGENT_COMPOSER.md` §3.5),
	 *  and the `{ok, status}` envelope the relay actually answers it in. */
	childStatus: childStatusSchema,
	childStatusAck: childStatusAckSchema,
	/** `GET /api/sessions/{id}/supplements/{digest}/document` — a component's
	 *  assembled document, `{html}`, fetched in-app by the frame host. */
	supplementDocument: supplementDocumentSchema,
	/** `GET /api/sessions/{id}/bridge-cards/{entry_id}/body` — the admitted
	 *  bodies behind one inbound Team Bridge card (local-operator #4238). */
	bridgeCardBody: bridgeCardBodySchema,
	/** `GET /api/asks`: the aggregate route the asks sheet reads. */
	asks: asksResponseSchema,
	/** The inbox (`GET /api/notifications`, its detail, and the one answer shape
	 *  both write routes return). Registered because every route this client
	 *  parses must have a schema at the boundary — an endpoint whose payload has
	 *  no `SCHEMAS` entry is a typed lie, not a compile error. */
	notifications: notificationsResponseSchema,
	notificationDetail: notificationDetailSchema,
	notificationWrite: notificationWriteResponseSchema,
	/** `GET /api/schedules`: the machine-wide armed index — the Schedules
	 *  surface's one read, and like `asks` a route this client consumes at the
	 *  parse boundary. */
	schedules: schedulesResponseSchema,
	/** `GET /api/sessions/{id}/checkpoints`: one conversation's rail ticks —
	 *  the transcript rail's one read, whole-conversation by construction. */
	checkpoints: checkpointManifestSchema,
	/** Registered as well as exported so the request body a caller sends is
	 *  validated by the same boundary as every response: an op with a missing or
	 *  mistyped field fails on the device, not as a `422` the UI has to explain. */
	commandOp: commandOpSchema,
	seen: seenResponseSchema,
	pushConversation: pushConversationResponseSchema,
	pushRegister: pushRegisterResponseSchema,
	pushDevices: pushDevicesResponseSchema,
	pushDeviceDelete: pushDeviceDeleteResponseSchema,
	pin: pinResponseSchema,
	/* The two read families this build ships. The mutation answers (create,
	 *  patch, delete, links, milestones) are not registered yet because nothing
	 *  here calls them — a schema nobody validates against is a claim without a
	 *  reader — and the wire types above already carry their shapes for the
	 *  slices that add them. */
	projects: projectsResponseSchema,
	projectDetail: projectDetailResponseSchema,
	/* The write answers this slice calls. Each is registered because a route
	 *  this client reads must have a schema at the parse boundary; leaving one
	 *  out would make its endpoint a typed lie rather than a compile error. */
	projectWrite: projectWriteResponseSchema,
	projectDelete: projectDeleteResponseSchema,
	projectMilestone: projectMilestoneResponseSchema,
	startSession: startSessionResponseSchema,
	resumeSession: resumeSessionResponseSchema,
	sessionsStreamFrame: sessionsStreamFrameSchema,
	projectionStreamFrame: projectionStreamFrameSchema,
	/** `GET /api/config/events`: one `config` frame's payload, and its envelope. */
	accountRouting: accountRoutingSchema,
	guardStatus: guardStatusSchema,
	guardNonTeamCard: guardNonTeamCardSchema,
	guardRevoke: guardRevokeResultSchema,
	guardShareAgain: guardShareAgainResultSchema,
	guardConsentCard: guardConsentCardSchema,
	guardConsentAnswer: guardConsentAnswerSchema,
	configFrame: configFrameSchema,
	configStreamFrame: configStreamFrameSchema,
	gatewayRefusal: gatewayRefusalSchema,
	/* The Library surfaces' reads and write answers. Registered because every
	 *  route this build parses must have a schema at the boundary: an endpoint
	 *  that returns a payload with no `SCHEMAS` entry is a typed lie, not a
	 *  compile error. */
	libraryList: libraryListResponseSchema,
	libraryAsset: libraryAssetSchema,
	libraryTags: libraryTagsResponseSchema,
	libraryTag: libraryTagResponseSchema,
	libraryChat: libraryChatResponseSchema,
	voiceProfiles: VoiceProfilesResponseSchema,
	voiceProfileSample: VoiceProfileSampleResponseSchema,
} as const;

export type SchemaRegistry = typeof SCHEMAS;

/** Names accepted by the parse boundary. */
export type SchemaName = keyof SchemaRegistry;

/**
 * The inferred payload types, by the same names.
 *
 * These are the client's payload types: `schemas.ts` infers them (so the schema
 * and the type cannot disagree), and `types.gen.ts` is what they are checked
 * against. `Wire` exists so a caller that needs the mirror's declared shape can
 * ask for it explicitly without importing the module.
 */
export type Payload<K extends SchemaName> = z.output<SchemaRegistry[K]>;

/**
 * ## What this guard catches, and what it cannot
 *
 * It is a compile-time check with a reviewed scope, not a proof.
 *
 * **Tested** — each by injection against this file at tsc 7.0.2, the version
 * `package.json` pins: a schema added with no confirmation (a `SCHEMAS` entry
 * with no `WireMirror` key and no excuse); a confirmation for a schema that does
 * not exist (a `WireMirror` key that is not a `SchemaName`); a renamed schema; a
 * deleted mirror key; an emptied mirror map; a real type divergence in the
 * direction the assertion tests — a covered schema's output that stops being
 * assignable to the mirror's declaration (a field the mirror declares that
 * the payload does not satisfy); a payload *wider* than the mirror is not
 * caught, as the note below says; a
 * mirror value widened to `unknown`/`any`, which would make that key's check
 * vacuous; and an excuse list that gains a name outside the enumerated eight or
 * loses one of them.
 *
 * **Not tested, and not testable from inside these definitions: an edit to the
 * definitions themselves.** Successive rounds each closed a hole only for it to
 * reopen one alias deeper — the tuple length, then the excuse alias, then the
 * alias the coverage test read. No type-level construction in this language
 * protects the definitions it is built from, so an edit that widens a
 * computation *and* its restatement together compiles cleanly. These definitions
 * are therefore **reviewed as code, not trusted as a mechanism**: the review is
 * the ordinary review of the PR that edits them, which is why they are kept
 * small, restated in pairs, and meant to be read together.
 */

/** Compile-time proof that each asserted schema's OUTPUT is assignable to the
 *  mirror's declaration. Written in this direction on purpose — a schema that
 *  answers `undefined` where the wire promises a string, or that widens
 *  `tool_state`, fails the assertion below and therefore `pnpm typecheck`, which
 *  is the point of keeping both files.
 *
 *  Assignability is one-directional, so this is not a field-by-field equality:
 *  an extra field the mirror does not declare passes, and an `any` field passes
 *  with it, because both are safe under the boundary's additive-only rule
 *  (`docs/architecture.md` item 2). An `unknown` field is the case that
 *  correctly fails.
 *
 *  The assertion covers the schemas keyed in `WireMirror` — 30 of the 39 in
 *  `SCHEMAS`; the nine named in `UnassertedSchema` (`commandOp`,
 *  `configStreamFrame`, `gatewayRefusal`, `modelEntry`, `projectionStreamFrame`,
 *  `resumeSession`, `sessionsStreamFrame`, `startSession`, `subagentRow`) are
 *  request bodies, stream frames and element shapes outside the assertion; five
 *  already have a mirror type, so the gap is coverage rather than a missing
 *  declaration.
 *  `CoverageComplete` requires every `SCHEMAS` name to be covered or excused;
 *  what that does and does not promise is stated at the head of this section.
 *
 *  It is deliberately not the other direction: the schemas are the client's
 *  reading, and where they are *narrower* than the dataclasses (no
 *  `new_conversation`/`resume_session` in `commandOpSchema`, because the relay
 *  refuses both over HTTP) that narrowing is intended and must not be an error.
 *
 *  A `false` result here means the payload is `never`, which only happens for a
 *  schema that can never parse; that is a failure, not an absence, so it must
 *  resolve to `false` rather than `never` and trip the binding below. */
type SchemaSatisfiesWire<K extends SchemaName> = [Payload<K>] extends [never]
	? false
	: Payload<K>;

/** The mirror type each asserted schema is checked against, keyed by the
 *  schema's `SCHEMAS` name. The keys are the assertion's coverage: every key
 *  must be a real `SchemaName` (a key that is not one makes its element `false`,
 *  which trips the binding), and `CoverageComplete` requires every `SCHEMAS` name
 *  to be either here or one of the enumerated eight. A schema added without a
 *  key, or a key for a schema that does not exist, is therefore a compile error
 *  rather than a schema that drops out of the check unremarked. */
type WireMirror = {
	healthz: HealthzResponse;
	sessionListFrame: SessionListFrame;
	sessionSummary: SessionSummary;
	/* The config stream's payload (`GET /api/config/events`, wave-5 slice D,
	 *  local-operator #2218): asserted like every read family around it — a field
	 *  that stops being assignable reds `WireConformance` before a phone reads a
	 *  language the daemon no longer sends. */
	accountRouting: AccountRoutingPayload;
	guardStatus: GuardStatus;
	guardNonTeamCard: GuardNonTeamCard;
	guardRevoke: GuardRevokeResult;
	guardShareAgain: GuardShareAgainResult;
	guardConsentCard: GuardConsentCard;
	guardConsentAnswer: GuardConsentAnswer;
	configFrame: ConfigFramePayload;
	transferReceipt: TransferReceipt;
	sessionProjection: SessionProjection;
	pastSessions: PastSessionsResponse;
	searchSessions: SearchSessionsResponse;
	/* The conversation-tag routes (`local-operator` PR #2625, v0.82.3): the
	 *  catalogue and the canonical assignment read-back. Asserted like every read
	 *  family around them — a schema whose output stops being assignable to these
	 *  declarations trips `AssertAll` before a phone renders a tag the relay no
	 *  longer sends. */
	tags: TagsResponse;
	sessionChecklist: import("./types.gen").SessionChecklist;
	operatorChallenge: import("./types.gen").OperatorChallengePayload;
	pairingStatus: import("./types.gen").PairingStatusPayload;
	pairAvailability: import("./types.gen").PairAvailabilityPayload;
	pairClaimResponse: import("./types.gen").PairClaimPayload;
	pairRecord: import("./types.gen").PairRecordPayload;
	pairRequestStatus: import("./types.gen").PairRequestStatusPayload;
	pairWithdrawResult: import("./types.gen").PairWithdrawPayload;
	pairCodeClaim: import("./types.gen").PairCodeClaimPayload;
	sessionTags: SessionTagsResponse;
	history: HistoryResponse;
	subagentDetail: SubagentDetail;
	commands: CommandsResponse;
	skills: SkillsResponse;
	models: ModelsResponse;
	directories: Directories;
	startTargets: StartTargetsResponse;
	apiError: ApiError;
	commandAck: CommandAck;
	/* The child page's on-demand status read, asserted so the model/effort sheets
	 *  never offer a rung off a field the relay stopped sending. */
	childStatus: ChildStatus;
	childStatusAck: ChildStatusAck;
	seen: SeenResponse;
	asks: AsksResponse;
	/* The inbox family (local-operator notifications contract §2.2/§5.2, relay
	 *  §5.4). Asserted like every read family around it: a schema whose output
	 *  stops being assignable to these declarations reds `WireConformance`
	 *  before a phone renders an inbox row the relay no longer sends. */
	notifications: NotificationsResponse;
	notificationDetail: NotificationDetailResponse;
	notificationWrite: NotificationWriteResponse;
	/* The armed index (`GET /api/schedules`): asserted, not excused, like every
	 *  read family around it — a schema whose output stops being assignable to
	 *  these mirror declarations trips `AssertAll`. */
	schedules: SchedulesResponse;
	/* The checkpoint manifest (`GET /api/sessions/{id}/checkpoints`) — the
	 *  transcript rail's read. Asserted for the same reason: a declared field
	 *  that moves on the mirror reds `tsc` here before a phone can read a
	 *  default the desktop never serves. */
	checkpoints: CheckpointManifest;
	pushConversation: PushConversationResponse;
	pushRegister: PushRegisterResponse;
	pushDevices: PushDevicesResponse;
	pushDeviceDelete: PushDeviceDeleteResponse;
	pin: PinResponse;
	/* The projects read path (`PROJECT_STATUS_ORDER`'s route pair). Asserted, not
	 *  excused: a schema whose output stops being assignable to these mirror
	 *  declarations trips `AssertAll` above. */
	projects: ProjectsResponse;
	projectDetail: ProjectDetailResponse;
	/* The projects WRITE answers, same route family, same rule: asserted, not
	 *  merely registered. A schema whose output stops being assignable to these
	 *  declarations trips `AssertAll` above — which is the whole point of adding
	 *  a key here in the mutation's own commit rather than a later one. */
	projectWrite: ProjectWriteResponse;
	projectDelete: ProjectDeleteResponse;
	projectMilestone: ProjectMilestoneResponse;
	/* The supplement read route (`GET /api/sessions/{id}/supplements/{digest}/document`,
	 *  memo §2.7): asserted like every read family around it — the frame host
	 *  reads `{html}` off this parse, so a field that stops being assignable
	 *  reds `WireConformance` before a phone renders a blank frame. */
	supplementDocument: SupplementDocument;
	/* The inbound Team Bridge card body read (local-operator #4238): asserted so
	 *  a schema drifting from the mirror reds `WireConformance` before a phone
	 *  paints a state the relay did not send. */
	bridgeCardBody: BridgeCardBody;
	/* The Library reads: the listing, one asset, the tag catalogue, one tag write
	 *  answer and the chat link. Asserted like every read family around it — a
	 *  schema whose output stops being assignable to these declarations trips
	 *  `AssertAll` before a phone can render a field the relay no longer sends. */
	libraryList: LibraryListResponse;
	libraryAsset: LibraryAsset;
	libraryTags: LibraryTagsResponse;
	libraryTag: LibraryTagResponse;
	libraryChat: LibraryChatResponse;
	projectionDelta: ProjectionDeltaPayload;
	sessionsDelta: SessionsDeltaPayload;
	entryDetails: EntryDetailsResponse;
	unchangedFrame: UnchangedFramePayload;
	voiceProfiles: VoiceProfilesResponse;
	voiceProfileSample: VoiceProfileSampleResponse;
};

/** `SCHEMAS` names deliberately outside the assertion, each the shape of a
 *  request body, a stream frame or an element the mirror does not yet declare as
 *  a payload — five (`commandOp`, `modelEntry`, `startSession`, `resumeSession`,
 *  `subagentRow`) already have a mirror type. Listed so `CoverageComplete` can
 *  tell an excused gap from a forgotten one. This list and the literal below are
 *  two statements of the same set, held equal by `ExcusesEnumerated`, so a
 *  one-sided edit to either fails the build; an edit to both compiles, which is
 *  the limit stated at the head of this section. */
type UnassertedSchema =
	| "commandOp"
	| "configStreamFrame"
	| "gatewayRefusal"
	| "modelEntry"
	| "projectionStreamFrame"
	| "resumeSession"
	| "sessionsStreamFrame"
	| "startSession"
	| "subagentRow";

/** The same nine names, restated as a literal. `UnassertedSchema` is consulted
 *  only as a union, so redefining it absorbs every schema added to `SCHEMAS`:
 *  `type UnassertedSchema = string` and `= SchemaName` both excuse anything, and
 *  `= Exclude<SchemaName, keyof WireMirror>` is the shape a loosening would
 *  plausibly take — it reads like "the remaining gap". No structural test
 *  separates that last form from the literal at a clean head; they are the same
 *  set until a schema is added, which is why the test has to be a restatement.
 *  `ExcusesEnumerated` holds the two sets equal in both directions, and
 *  `CoverageGap` reads this literal rather than the alias, so a one-sided edit to
 *  either statement fails the binding while an edit to both compiles. */
type UnassertedSchemaPinned =
	| "commandOp"
	| "configStreamFrame"
	| "gatewayRefusal"
	| "modelEntry"
	| "projectionStreamFrame"
	| "resumeSession"
	| "sessionsStreamFrame"
	| "startSession"
	| "subagentRow";

/** `true` only while the effective excuse list and the literal are the same set.
 *  Both directions, because `Exclude<A, B> extends never` is A ⊆ B — a subset,
 *  not an equality: the one-way form accepts a name added only to
 *  `UnassertedSchemaPinned`, leaving the two lists disagreeing about what the
 *  nine are with the build still green. A list widened to `string`, to
 *  `SchemaName`, or to the mirror's complement fails here instead. */
type ExcusesEnumerated = [
	Exclude<UnassertedSchema, UnassertedSchemaPinned>,
	Exclude<UnassertedSchemaPinned, UnassertedSchema>,
] extends [never, never]
	? true
	: false;

/** `false` when a mirror value is `unknown` or `any`: each accepts every payload,
 *  so that key's assignability test is vacuously true and a divergence in the
 *  schema it names compiles silently. `[unknown] extends [T]` is the test — a
 *  declared shape refuses `unknown`, while `unknown` and `any` both accept it.
 *  (`object`/`{}` also accept broadly but still reject `null`/`undefined`, so
 *  those are left to the ordinary assignability check.) */
type MirrorIsConcrete<T> = [unknown] extends [T] ? false : true;

/** Each key resolves to `true` when the schema's output satisfies the mirror and
 *  `false` when it does not; a key that is not a `SchemaName` also resolves to
 *  `false`, and so does one whose mirror value has been widened to `unknown`.
 *  This alias alone proves nothing: a type alias is never checked unless it is
 *  instantiated, and a `never` element is both legal and satisfies a `true`
 *  constraint, so the earlier tuple shape compiled silently even with a real
 *  divergence. Every branch therefore resolves to `false`, and the alias is bound
 *  to `AssertAll` below, where a single `false` violates the `true[]` constraint
 *  and `tsc` reports TS2344. Keying by schema name rather than writing a
 *  positional tuple is deliberate: the keys *are* the asserted set, so a
 *  shortened tuple can no longer drop a schema out of the check. */
export type WireConformance = {
	[K in keyof WireMirror]: K extends SchemaName
		? MirrorIsConcrete<WireMirror[K]> extends true
			? SchemaSatisfiesWire<K> extends WireMirror[K]
				? true
				: false
			: false
		: false;
};

/** `true` only when every element of `WireConformance` is `true`; a single
 *  `false` widens the indexed union to `true | false`, which does not extend
 *  `true`. */
type AllConform = WireConformance[keyof WireConformance] extends true
	? true
	: false;

/** Every `SCHEMAS` name that is neither asserted in `WireMirror` nor named in
 *  the enumerated eight — the coverage gap. Computed from `UnassertedSchemaPinned`,
 *  the literal, so that widening the editable `UnassertedSchema` alias cannot
 *  excuse a schema here. */
type CoverageGap = Exclude<
	SchemaName,
	keyof WireMirror | UnassertedSchemaPinned
>;

/** The same gap, computed from the editable alias. A separate statement, and
 *  required to agree with `CoverageGap`, because a single expression is invisible
 *  to every guard: an edit that widens *one* of the two computations — appending
 *  `| "zzInjected"` to the subtraction, or replacing it with the derived
 *  `Exclude<SchemaName, keyof WireMirror>` — leaves the other non-empty. This
 *  closes that door, not the class: editing both restatements together still
 *  compiles (see the bound at the head of this section). */
type CoverageGapRestated = Exclude<
	SchemaName,
	keyof WireMirror | UnassertedSchema
>;

/** `true` only while both computations of the gap are empty: every `SCHEMAS` key
 *  is asserted in `WireMirror` or named in the enumerated nine. */
type CoverageComplete = [CoverageGap, CoverageGapRestated] extends [
	never,
	never,
]
	? true
	: false;

/** Binding the trio to a `true[]`-constrained parameter is what runs the check at
 *  compile time: a type alias is never evaluated until it is instantiated, so the
 *  aliases above are inert without this `AssertAll<…>` — verified by neutralising
 *  the binding with a divergence present, which returns rc 0. The export is for
 *  discoverability and is NOT the mechanism: an exported alias still runs
 *  nothing. One `false` element — a divergent schema, a `SCHEMAS` name that is
 *  neither mirrored nor excused, an excuse list no longer equal to the
 *  enumerated eight, or a coverage subtraction that disagrees with its
 *  restatement — makes this instantiation TS2344. */
type AssertAll<T extends true[]> = T;
export type _WireConformanceChecked = AssertAll<
	[AllConform, CoverageComplete, ExcusesEnumerated]
>;

/* Re-exported for callers that want the mirror's declared shape alongside the
 * inferred one, and to keep the unused-import lints honest in files that only
 * need types. */
export type {
	AccountRoutingPayload,
	ApiError,
	AskQuestion,
	AsksResponse,
	BridgeCardBody,
	BridgeCardBodyItem,
	Capabilities,
	ChildStatus,
	ChildStatusAck,
	CommandAck,
	CommandsResponse,
	CompletionAttention,
	ConfigFramePayload,
	Directories,
	HealthzResponse,
	HistoryResponse,
	LibraryAsset,
	LibraryChatResponse,
	LibraryListResponse,
	LibraryTagResponse,
	LibraryTagsResponse,
	LinkedSession,
	ModelDefault,
	ModelEntry,
	ModelsResponse,
	NotificationDetailResponse,
	NotificationItem,
	NotificationsResponse,
	NotificationWriteResponse,
	PastSession,
	PastSessionsResponse,
	PeerSender,
	PendingAsk,
	PendingRequest,
	PinResponse,
	ProjectAttachment,
	ProjectDeleteResponse,
	ProjectDetailResponse,
	ProjectionDeltaPayload,
	ProjectMilestone,
	ProjectMilestoneResponse,
	ProjectSummary,
	ProjectsResponse,
	ProjectUpdate,
	ProjectView,
	ProjectWriteResponse,
	PromptImage,
	PushConversationResponse,
	PushDeviceDeleteResponse,
	PushDeviceRow,
	PushDevicesResponse,
	PushRegisterResponse,
	ScheduleMonitorEntry,
	ScheduleMonitorListing,
	ScheduleMonitorRow,
	ScheduleSupervisorInfo,
	SchedulesResponse,
	ScheduleWakeEntry,
	ScheduleWakeListing,
	ScheduleWakeRow,
	SearchSessionsResponse,
	SeenResponse,
	SessionListFrame,
	SessionProjection,
	SessionSummary,
	SessionsDeltaPayload,
	SessionTagsResponse,
	SettingsResult,
	SkillEntry,
	SkillExpansionReceipt,
	SkillsResponse,
	SlashCommand,
	StartTargetsResponse,
	SttCapability,
	SttSessionsCapability,
	SubagentDetail,
	SubagentRow,
	SupplementDocument,
	TagsResponse,
	TodoItem,
	TodoPhase,
	TranscriptEntry,
	TranscriptEntryDetails,
	TranscriptImageRef,
	TransferReceipt,
	UnchangedFramePayload,
	UnreadBlock,
	VoiceLockConfig,
	VoiceProfile,
	VoiceProfileSampleResponse,
	VoiceProfilesResponse,
};
