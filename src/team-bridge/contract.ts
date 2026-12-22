/**
 * The Team Bridge wire shapes, as the Radient hub publishes them.
 *
 * SOURCE OF TRUTH. These schemas mirror the Go response structs in the
 * agent-server repository (`internal/responses/bridge_conversation.go` and
 * `internal/responses/bridge.go`, read at origin/main 321a7be on 2026-10-21) and
 * the desktop client's own parse (`local-operator-ui`
 * `src/shared/team-bridge-contract.ts`, branch `feat/tb-direct-dm`). The mobile
 * app is the third consumer of a shape it does not produce, so it parses rather
 * than casts, for two reasons the desktop states the same way:
 *
 * - An unfamiliar REQUIRED field fails closed. The screen shows its error state
 *   instead of rendering `undefined`.
 * - An ADDITIVE field survives (`looseObject`), which is the hub's own contract
 *   rule. Reply threads (`thread_root_id` and the root rollup, parsed on
 *   `messageSchema`), reactions, built-in channels (`builtin`) and the
 *   directory's chief-of-staff object (`agent`) are all optional here, so a
 *   server older OR newer than this build still parses.
 *
 * WHY NOT THE RELAY CONTRACT. Team Bridge lives on the hub, not on the
 * operator's machine, so these reads go straight to `api.radienthq.com` with the
 * Radient OAuth token. They work with the laptop closed. That is also why this
 * module sits beside `src/contracts/` rather than in it: that directory is the
 * relay's vocabulary, generated against the Local Operator daemon.
 */

import { z } from "zod";

const id = z.string().min(1).max(128);

/*
 * The hub's relative, hash-pinned account avatar path
 * (`/v1/accounts/<id>/avatar?v=<16 hex>`). Only the transport-safe id
 * alphabet is admitted: the path is rebuilt from the parts by the client, and
 * an escaped slash or dot segment must never widen what the phone requests.
 */
export const AVATAR_PATH =
	/^\/v1\/accounts\/([A-Za-z0-9_-]{1,128})\/avatar\?v=([0-9a-f]{16})$/;

/** Only the hub-owned, hash-pinned endpoint route is an avatar identity. */
export const ENDPOINT_AVATAR_PATH =
	/^\/v1\/messaging\/endpoints\/([A-Za-z0-9_-]{1,128})\/avatar\?v=([0-9a-f]{16})$/;

/**
 * Additive avatar path carried on cross-tenant participant and message sender
 * views (Team Bridge Crossing). Accepts only hub-owned, hash-pinned account or
 * endpoint paths so a malformed or third-party URL fails closed to absent.
 */
const wireAvatarUrlSchema = z
	.union([
		z.string().regex(AVATAR_PATH),
		z.string().regex(ENDPOINT_AVATAR_PATH),
	])
	.optional()
	.catch(undefined);

const nullableStringArray = z
	.array(z.string())
	.nullish()
	.transform((rows) => rows ?? []);

/** `{msg, result}`, the hub's success envelope (`internal/responses/responses.go`). */
export const hubEnvelopeSchema = z.looseObject({
	msg: z.string().optional(),
	result: z.unknown(),
});

/**
 * The hub's error body: `{error, code?, details?}` (`cmd/server/main.go`
 * `httpErrorResponse`). `code` is the stable machine key every client switches
 * on, and `error` is a content-free sentence written to be read.
 */
export const hubErrorSchema = z.looseObject({
	error: z.string().optional(),
	code: z.string().optional(),
	details: z.record(z.string(), z.unknown()).optional(),
});

/**
 * How loudly one conversation may notify its reader (the hub's
 * `BridgeConversationNotify`). `mention` interrupts only when this person is
 * mentioned by a structured mention. `mute` never interrupts. The legacy
 * `muted` boolean rides beside it so both eras of the server parse alike.
 */
export const notifySchema = z.enum(["all", "mention", "mute"]);
export type Notify = z.infer<typeof notifySchema>;

/**
 * One structured @-mention on a send (the hub's person send DTO `mentions[]`,
 * agent-server `internal/requests/bridge_conversation.go`). An agent row names
 * its endpoint; a person row must not. STRICT and bounded because this is an
 * OUTGOING shape: a stray key or an 51st row would make the hub refuse the
 * whole message, so it is refused here, before the network, with a message a
 * test can read. Mirrors desktop `src/shared/desktop-contract.ts`.
 */
export const mentionRowSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("human"), account_id: id }),
	z.strictObject({ kind: z.literal("agent"), account_id: id, endpoint_id: id }),
]);
export type MentionRow = z.infer<typeof mentionRowSchema>;

/** At most 50 rows, each member at most once (the hub's own bounds). */
export const mentionRowsSchema = z
	.array(mentionRowSchema)
	.max(50)
	.refine(
		(rows) =>
			new Set(rows.map((r) => `${r.kind}:${r.account_id}`)).size ===
			rows.length,
		{ message: "mentions must name each member once" },
	);

export const crossingOutboundPolicySchema = z.enum([
	"approval_required",
	"auto_send",
]);
export type CrossingOutboundPolicy = z.infer<
	typeof crossingOutboundPolicySchema
>;

export const crossingInboundPolicySchema = z.enum([
	"auto_engage",
	"approval_required",
]);
export type CrossingInboundPolicy = z.infer<typeof crossingInboundPolicySchema>;

/** One organization connected to an external Team Bridge Crossing channel. */
export const connectedTenantSchema = z.looseObject({
	tenant_id: id,
	tenant_name: z.string().max(256),
	role: z.string().max(32),
	status: z.string().max(32),
	is_self: z.boolean().optional(),
});
export type ConnectedTenant = z.infer<typeof connectedTenantSchema>;

export const participantSchema = z.looseObject({
	account_id: id,
	kind: z.enum(["human", "agent"]),
	/*
	 * The hub keeps a participant row with an EMPTY label once the account behind
	 * it was erased (account deletion re-keys and blanks it). `min(1)` would fail
	 * the whole conversation over one departed member, so the renderer supplies
	 * the fallback instead.
	 */
	display_label: z.string().max(256),
	role: z.string().min(1).max(32),
	state: z.enum(["invited", "active", "left", "removed"]),
	joined_seq: z.number().int().nonnegative().optional(),
	notify: notifySchema.optional(),
	/** Additive cross-tenant identity fields (Team Bridge Crossing). */
	tenant_id: id.optional().catch(undefined),
	tenant_name: z.string().max(256).optional().catch(undefined),
	avatar_url: wireAvatarUrlSchema,
	endpoint_id: id.optional().catch(undefined),
	agent_name: z.string().max(128).optional().catch(undefined),
});
export type Participant = z.infer<typeof participantSchema>;

export const conversationSchema = z.looseObject({
	id,
	tenant_id: id,
	kind: z.enum(["dm", "group", "channel"]),
	name: z.string().optional(),
	topic: z.string().optional(),
	visibility: z.enum(["private", "tenant"]),
	agent_capable: z.boolean(),
	status: z.enum(["open", "archived"]),
	created_by: z.string(),
	last_message_at: z.string(),
	latest_seq: z.number().int().nonnegative(),
	members: z.array(participantSchema),
	member_count: z.number().int().nonnegative().optional(),
	/*
	 * `member` absent means "this server cannot say", never "not a member". Only
	 * an explicit `discoverable: true` beside an explicit `member: false` is a
	 * preview row (the desktop's `isPreviewConversation` rule, kept identical).
	 */
	member: z.boolean().optional(),
	discoverable: z.boolean().optional(),
	last_read_seq: z.number().int().nonnegative(),
	unread_count: z.number().int().nonnegative(),
	muted: z.boolean(),
	notify: notifySchema.optional(),
	/** The built-in channels slice (`humans` / `agents`). Not on main yet. */
	builtin: z.string().optional(),
	/** Additive Team Bridge Crossing external shared channel metadata.
	 *  `tenant_access_state` carries `"active"`, `"inactive_plan_required"`
	 *  (Strict Lock when this org's Team plan lapses), `"inactive"`, or
	 *  `"disconnected"`. */
	external: z.boolean().optional().catch(undefined),
	tenant_access_state: z.string().max(48).optional().catch(undefined),
	tenant_can_post: z.boolean().optional().catch(undefined),
	agent_outbound_policy: crossingOutboundPolicySchema
		.optional()
		.catch(undefined),
	agent_inbound_policy: crossingInboundPolicySchema.optional().catch(undefined),
	connected_tenants: z.array(connectedTenantSchema).optional().catch(undefined),
});
export type Conversation = z.infer<typeof conversationSchema>;

export const conversationListSchema = z.looseObject({
	conversations: z.array(conversationSchema),
	next_cursor: z.string().optional(),
	has_more: z.boolean().optional(),
});
export type ConversationList = z.infer<typeof conversationListSchema>;

/** Human-read delivery projection from BridgeConversationDeliveryStateView.
 * Unlike other additive hub objects, this privacy boundary strips unknown fields:
 * screening internals must never reach annotation consumers through passthrough.
 * The hub already applied owner/sender disclosure policy, including agent-origin
 * messages read by a human recipient owner; do not reconstruct that ACL here. */
const deliveryStateEntrySchema = z
	.object({
		endpoint_id: id,
		// Erased or unavailable identities can legitimately have empty labels. The
		// renderer owns their localized fallback, never a raw endpoint-ID fallback.
		recipient_label: z.string(),
		recipient_owner_label: z.string(),
		state: z.enum(["delivered", "held", "refused"]),
		hold_class: z
			.enum(["screening_unavailable", "awaiting_review", "delivery_pending"])
			.optional()
			.catch(undefined),
		refusal_class: z
			.enum([
				"manipulation",
				"personal_info",
				"abusive",
				"unsafe_content",
				"out_of_scope",
			])
			.optional()
			.catch(undefined),
	})
	.transform((entry) => {
		// Future optional classes degrade to a generic annotation. Remove the keys
		// rather than retaining unknown enum values or inventing a screening cause.
		if (entry.state !== "held" || entry.hold_class === undefined)
			delete entry.hold_class;
		if (entry.state !== "refused" || entry.refusal_class === undefined)
			delete entry.refusal_class;
		return entry;
	});
export type DeliveryState = z.infer<typeof deliveryStateEntrySchema>;

const deliveryStatesSchema = z.preprocess((input) => {
	if (!Array.isArray(input)) return undefined;
	const entries: DeliveryState[] = [];
	for (const candidate of input) {
		const parsed = deliveryStateEntrySchema.safeParse(candidate);
		if (parsed.success) entries.push(parsed.data);
	}
	// Malformed REQUIRED entry fields omit only that entry. An optional
	// annotation cannot make otherwise valid history unavailable to its reader.
	return entries;
}, z.array(deliveryStateEntrySchema).optional());

/**
 * The image types the hub stores and serves (`attachments.mime_types`). PNG and
 * JPEG only: the hub sniffs the bytes and refuses everything else with 415, so
 * the phone converts before it uploads and never offers another type.
 */
export const ATTACHMENT_MIME_TYPES = ["image/png", "image/jpeg"] as const;

/**
 * One image descriptor on a message (`attachments[]`, the hub's message view).
 *
 * METADATA ONLY. A descriptor never carries a URL or bytes: the image is read
 * through the bearer-authenticated byte route for THIS message
 * (`client.attachmentBytes`), so possessing a descriptor grants nothing.
 *
 * `state` is optional because a bound, readable image is the default the hub
 * may omit. `expired` is the retention sweeper's tombstone (bytes purged after
 * the conversation-content horizon, the descriptor kept so the row can say so);
 * any other value is a state this build does not know and renders as
 * "unavailable" rather than trying to fetch.
 */
export const attachmentDescriptorSchema = z.looseObject({
	id,
	mime: z.string().optional(),
	size: z.number().int().nonnegative().optional(),
	width: z.number().int().nonnegative().optional(),
	height: z.number().int().nonnegative().optional(),
	state: z.string().optional(),
});
export type AttachmentDescriptor = z.infer<typeof attachmentDescriptorSchema>;

/*
 * REACTIONS (lop-dev spec "Mobile Team Bridge: reactions and start-a-thread",
 * §2.1, slice PR b). One row per emoji: the hub's summary FOR THIS READER —
 * how many reacted, whether I did, and up to three display names. No reactor
 * ids exist on the wire (spec gap G1), so none are parsed or kept.
 *
 * Mirrors the desktop's parse (`local-operator-ui`
 * `src/shared/team-bridge-contract.ts` `teamBridgeReactionSchema` and its
 * history variant), including its bounds: a history read TRIMS to ≤ 50 rows and
 * ≤ 3 labels rather than failing, because a future server cap must not make a
 * whole page unreadable; the toggle answer below is strict, so an incompatible
 * write answer stays a visible failure instead of silently replacing rows.
 */
export const reactionSchema = z.looseObject({
	emoji: z.string().min(1),
	count: z.number().int().positive(),
	reacted_by_me: z.boolean(),
	sample_labels: z.array(z.string().max(256)).max(3),
});
export type Reaction = z.infer<typeof reactionSchema>;

const historyReactionsSchema = z
	.array(
		reactionSchema.extend({
			sample_labels: z
				.array(z.string().max(256))
				.transform((labels) => labels.slice(0, 3)),
		}),
	)
	.transform((rows) => rows.slice(0, 50));

/** The PUT/DELETE answer: the message's FULL summary for the caller. */
export const reactionsAnswerSchema = z.looseObject({
	message_id: id,
	reactions: z.array(reactionSchema).max(50),
});
export type ReactionsAnswer = z.infer<typeof reactionsAnswerSchema>;

// Message provenance is additive (the hub already sends Datadog as an
// integration). A new nonempty value cannot make unrelated history unreadable;
// unknown sources get no person/agent identity. Keep core fields strict.
const unknownProvenance = z
	.string()
	.min(1)
	.transform(() => "unknown" as const);
const messageSenderKind = z
	.enum(["human", "agent", "integration"])
	.or(unknownProvenance);
const messageOrigin = z
	.enum(["human", "agent", "system", "integration"])
	.or(unknownProvenance);

// The hub owns the alert state. Optional leaves fail independently so an
// older or newer hub can never make an otherwise valid message unreadable.
// Client string caps are >= 2x the server's Go rune bounds to allow UTF-16
// surrogate pairs without truncating valid multi-byte vendor strings.
const alertText = z.string().max(512).optional().catch(undefined);
const alertShortText = z.string().max(64).optional().catch(undefined);
const alertSummaryText = z.string().max(1500).optional().catch(undefined);
const alertCount = z.number().int().nonnegative().optional().catch(undefined);
const alertFlag = z.boolean().optional().catch(undefined);
const alertTime = z.iso.datetime({ offset: true }).optional().catch(undefined);

// Phase 2 structured alert/integration visuals. Client UTF-16 string caps are
// >= 2x the server's Go rune bounds; numbers are finite within JS safe integer
// range; unknown future kinds fail-soft per-element so one newer visual never
// makes an alert or timeline page unreadable.
const visualFiniteNumber = z
	.number()
	.finite()
	.min(-Number.MAX_SAFE_INTEGER)
	.max(Number.MAX_SAFE_INTEGER);
export const visualToneSchema = z.enum([
	"default",
	"danger",
	"warning",
	"info",
	"success",
]);
export type TeamBridgeVisualTone = z.infer<typeof visualToneSchema>;
export const visualThresholdLevelSchema = z.enum([
	"info",
	"warning",
	"critical",
]);
export const visualThresholdOperatorSchema = z.enum([
	">",
	">=",
	"<",
	"<=",
	"==",
	"!=",
]);
export const visualBreachedLevelSchema = z.enum(["ok", "warning", "critical"]);

export const visualThresholdSchema = z.looseObject({
	level: visualThresholdLevelSchema,
	value: visualFiniteNumber,
	operator: visualThresholdOperatorSchema.optional(),
	label: z.string().max(64).optional().catch(undefined),
});
export type TeamBridgeVisualThresholdRule = z.infer<
	typeof visualThresholdSchema
>;

export const visualSeriesSchema = z.looseObject({
	label: z.string().min(1).max(96),
	values: z
		.array(visualFiniteNumber.nullable())
		.min(2)
		.max(120)
		.refine(
			(values) => values.filter((value) => value !== null).length >= 2,
			"timeseries series must contain at least 2 non-null finite points",
		),
	tone: visualToneSchema.optional().catch(undefined),
});
export type TeamBridgeVisualSeries = z.infer<typeof visualSeriesSchema>;

export const visualBarItemSchema = z.looseObject({
	label: z.string().min(1).max(96),
	value: visualFiniteNumber,
	tone: visualToneSchema.optional().catch(undefined),
});
export type TeamBridgeVisualBarItem = z.infer<typeof visualBarItemSchema>;

export const visualStatItemSchema = z.looseObject({
	label: z.string().min(1).max(96),
	value: visualFiniteNumber,
	unit: z.string().max(48).optional().catch(undefined),
	delta: visualFiniteNumber.optional(),
	delta_label: z.string().max(64).optional().catch(undefined),
	tone: visualToneSchema.optional().catch(undefined),
});
export type TeamBridgeVisualStatItem = z.infer<typeof visualStatItemSchema>;

const visualCommonFields = {
	title: z.string().min(1).max(240),
	subtitle: z.string().max(240).optional().catch(undefined),
	unit: z.string().max(48).optional().catch(undefined),
	window: z.string().max(64).optional().catch(undefined),
	metric: z.string().max(192).optional().catch(undefined),
};

const visualTimeseriesSchema = z.looseObject({
	kind: z.literal("timeseries"),
	...visualCommonFields,
	timestamps: z.array(z.string().min(1).max(40)).min(2).max(120).optional(),
	labels: z.array(z.string().min(1).max(48)).min(2).max(64).optional(),
	series: z.array(visualSeriesSchema).min(1).max(6),
	sparse: z.boolean().optional().catch(undefined),
	thresholds: z.array(visualThresholdSchema).max(6).optional(),
	current_value: visualFiniteNumber.optional(),
	breached_level: visualBreachedLevelSchema.optional().catch(undefined),
	min: visualFiniteNumber.optional(),
	max: visualFiniteNumber.optional(),
});

const visualThresholdKindSchema = z.looseObject({
	kind: z.literal("threshold"),
	...visualCommonFields,
	thresholds: z.array(visualThresholdSchema).min(1).max(6),
	current_value: visualFiniteNumber.optional(),
	breached_level: visualBreachedLevelSchema.optional().catch(undefined),
	min: visualFiniteNumber.optional(),
	max: visualFiniteNumber.optional(),
});

const visualBarSchema = z.looseObject({
	kind: z.literal("bar"),
	...visualCommonFields,
	items: z.array(visualBarItemSchema).min(1).max(24),
	orientation: z.enum(["horizontal", "vertical"]).optional().catch(undefined),
	palette: z.enum(["semantic", "categorical"]).optional().catch(undefined),
	thresholds: z.array(visualThresholdSchema).max(6).optional(),
	min: visualFiniteNumber.optional(),
	max: visualFiniteNumber.optional(),
});

const visualMetricsSchema = z.looseObject({
	kind: z.literal("metrics"),
	...visualCommonFields,
	stats: z.array(visualStatItemSchema).min(1).max(8),
});

export const visualSchema = z
	.discriminatedUnion("kind", [
		visualTimeseriesSchema,
		visualThresholdKindSchema,
		visualBarSchema,
		visualMetricsSchema,
	])
	.refine((visual) => {
		if (
			visual.kind !== "metrics" &&
			visual.min !== undefined &&
			visual.max !== undefined &&
			!(visual.min < visual.max)
		) {
			return false;
		}
		if (visual.kind === "timeseries") {
			const hasTimestamps = visual.timestamps !== undefined;
			const hasLabels = visual.labels !== undefined;
			if (hasTimestamps === hasLabels) return false;
			const xAxis = visual.timestamps ?? visual.labels ?? [];
			if (visual.series.some((s) => s.values.length !== xAxis.length)) {
				return false;
			}
			if (visual.timestamps) {
				let prev = Number.NEGATIVE_INFINITY;
				for (const raw of visual.timestamps) {
					const parsed = Date.parse(raw);
					if (!Number.isFinite(parsed) || parsed < prev) return false;
					prev = parsed;
				}
			}
		}
		return true;
	}, "visual failed cross-field domain or axis invariants");

export type TeamBridgeVisual = z.infer<typeof visualSchema>;
export type TeamBridgeVisualTimeseries = Extract<
	TeamBridgeVisual,
	{ kind: "timeseries" }
>;
export type TeamBridgeVisualThreshold = Extract<
	TeamBridgeVisual,
	{ kind: "threshold" }
>;
export type TeamBridgeVisualBar = Extract<TeamBridgeVisual, { kind: "bar" }>;
export type TeamBridgeVisualMetrics = Extract<
	TeamBridgeVisual,
	{ kind: "metrics" }
>;

export const alertContextSchema = z.object({
	service: z.string().max(256).optional().catch(undefined),
	environment: z.string().max(128).optional().catch(undefined),
	cluster: z.string().max(256).optional().catch(undefined),
	region: z.string().max(128).optional().catch(undefined),
	namespace: z.string().max(256).optional().catch(undefined),
	resource: z.string().max(320).optional().catch(undefined),
	resource_kind: z.string().max(64).optional().catch(undefined),
	rule: z.string().max(320).optional().catch(undefined),
	team: z.string().max(128).optional().catch(undefined),
	feature: z.string().max(256).optional().catch(undefined),
});
export type AlertContext = z.infer<typeof alertContextSchema>;
const alertMetaSchema = z.object({
	source: alertText,
	severity: alertText,
	status: alertText,
	incident_key: alertText,
	vendor_priority: alertShortText,
	title: alertText,
	summary: alertSummaryText,
	context: alertContextSchema.optional().catch(undefined),
	fire_count: alertCount,
	first_fired_at: alertTime,
	last_fired_at: alertTime,
	resolved_at: alertTime,
	grouped_count: alertCount,
	group_resolved_count: alertCount,
	storm: alertFlag,
	is_test: alertFlag,
	labels: z
		.array(
			z
				.object({ key: z.string().max(128), value: z.string().max(256) })
				.nullable()
				.catch(null),
		)
		.max(64)
		.optional()
		.catch(undefined),
	links: z
		.array(
			z
				.object({
					label: z.string().max(128).optional().catch(undefined),
					host: z.string().max(253),
					url: z.string().max(2048),
				})
				.nullable()
				.catch(null),
		)
		.max(16)
		.optional()
		.catch(undefined),
	claim_summary: z
		.object({
			state: z.string().max(32).optional().catch(undefined),
			holder_name: z.string().max(64).optional().catch(undefined),
			owner_name: z.string().max(64).optional().catch(undefined),
			waiting_approval: alertFlag,
		})
		.optional()
		.catch(undefined),
	visuals: z
		.array(visualSchema.nullable().catch(null))
		.max(16)
		.transform((rows) =>
			rows.filter((row): row is TeamBridgeVisual => row !== null).slice(0, 4),
		)
		.optional()
		.catch(undefined),
});
export type AlertMeta = z.infer<typeof alertMetaSchema>;

export const messageSenderSchema = z.looseObject({
	account_id: z.string(),
	kind: messageSenderKind,
	display_label: z.string().max(256),
	/** Additive cross-tenant identity fields (Team Bridge Crossing). */
	tenant_id: id.optional().catch(undefined),
	tenant_name: z.string().max(256).optional().catch(undefined),
	avatar_url: wireAvatarUrlSchema,
	endpoint_id: id.optional().catch(undefined),
	agent_name: z.string().max(128).optional().catch(undefined),
});
export type MessageSender = z.infer<typeof messageSenderSchema>;

/* Radient Vault references. The schemas live here, not in `vault.ts`: the tools
 * project compiles this file without the `@/` alias, so it imports only zod. */
export const VAULT_ID_RE = /^vlt_[0-9a-f]{24}$/;
export const VAULT_ITEM_ID_RE = /^vit_[0-9a-f]{24}$/;
/** The hub's own per-message ceiling. */
export const VAULT_ITEMS_MAX_PER_MESSAGE = 10;

const vaultItemRefSchema = z.object({
	kind: z.literal("vault_item"),
	vault_id: z.string().regex(VAULT_ID_RE),
	item_id: z.string().regex(VAULT_ITEM_ID_RE),
});
export type VaultItemRef = z.infer<typeof vaultItemRefSchema>;

/**
 * Tolerant per ROW, strict per ID: a reference that does not match the closed
 * shapes is dropped and its siblings keep their chips. Repeats are collapsed,
 * because the pair is also the React key.
 */
export const vaultItemRefsSchema = z
	.array(vaultItemRefSchema.nullable().catch(null))
	.transform((rows) => {
		const seen = new Set<string>();
		return rows
			.filter((row): row is VaultItemRef => {
				if (!row) return false;
				const key = `${row.vault_id}:${row.item_id}`;
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			})
			.slice(0, VAULT_ITEMS_MAX_PER_MESSAGE);
	});

/** `GET /v1/vaults/:vaultid/items/:itemid/status` (agent-server docs/VAULT.md
 *  §6.3). Deliberately NOT a loose object; see METADATA ONLY in `vault.ts`. */
export const vaultItemStatusSchema = z.object({
	state: z.string().min(1).max(64),
	name: z.string().max(1024).nullable().optional().catch(undefined),
	kind: z.string().max(64).nullable().optional().catch(undefined),
	expires_at: z.string().max(64).nullable().optional().catch(undefined),
	/** Only whether the card can be used. Its digits and limits stay in Console. */
	payment_card: z
		.object({ card_status: z.string().max(64) })
		.nullable()
		.optional()
		.catch(undefined),
});
export type VaultItemStatus = z.infer<typeof vaultItemStatusSchema>;

const messageWireSchema = z
	.looseObject({
		id,
		conversation_id: id,
		seq: z.number().int().nonnegative(),
		sender: messageSenderSchema,
		/*
		 * Nullable on the wire. A human member's history carries the body, and an
		 * agent member's carries `null` until that agent admitted the message. This
		 * app always reads as the human, but "no body" is still a state the row
		 * renders, never a crash.
		 */
		body: z.string().nullable(),
		body_hash: z.string().optional(),
		origin: messageOrigin,
		agent_label: z.string().optional(),
		created_at: z.string(),
		/*
		 * Additive (image attachments). PER-ROW TOLERANCE: one descriptor this build
		 * cannot read becomes `null` (rendered as an unavailable image) instead of
		 * failing the whole history page, and a non-array value is dropped. A message
		 * from a server without attachments simply has none.
		 */
		attachments: z
			.array(attachmentDescriptorSchema.nullable().catch(null))
			.optional()
			.catch(undefined),
		/* Radient Vault references: two opaque ids per item, never a name or a
		 * value (`vault.ts`). Absent on older hubs and on ordinary messages. */
		vault_items: vaultItemRefsSchema.optional().catch(undefined),
		delivery_states: deliveryStatesSchema,
		/*
		 * REPLY THREADS (agent-server #164 threads, TR1 thread reads). Mirrors the
		 * desktop parse (`local-operator-ui` `src/shared/team-bridge-contract.ts`,
		 * read at origin/main on 2026-11-17) field for field.
		 *
		 * SERVER-COMPUTED, NEVER DERIVED HERE. The count, the repliers and the
		 * unread number are the hub's projection for THIS reader; the phone shows
		 * them as served and never recounts replies it happens to hold (the
		 * relay/projection rule: two clients deriving the same number differently
		 * is how badges disagree).
		 *
		 * Every field is optional and `.catch(undefined)`: a hub older than threads
		 * sends none, a root with no replies omits its rollup, and a malformed value
		 * costs the thread affordance, never the message. ABSENT is not 0 —
		 * an absent `thread_unread_count` means "this hub cannot tell", so the row
		 * draws no badge rather than claiming the thread is read.
		 *
		 * `thread_root_id` marks a REPLY (the timeline page never carries one; the
		 * hub excludes replies from it); the rollup sits on a ROOT.
		 */
		thread_root_id: id.optional().catch(undefined),
		reply_count: z.number().int().nonnegative().optional().catch(undefined),
		last_reply_at: z.string().optional().catch(undefined),
		/* Up to three distinct repliers' labels: a facepile, not a roster. */
		reply_participants: z
			.array(z.string().max(256))
			.max(16)
			.optional()
			.catch(undefined),
		/* Parallel to `reply_participants` (same order). Caught PER ENTRY: one
		 * replier of an unknown kind costs that entry only. */
		reply_participant_ids: z
			.array(
				z
					.looseObject({ account_id: id, kind: z.enum(["human", "agent"]) })
					.nullable()
					.catch(null),
			)
			.max(16)
			.optional()
			.catch(undefined),
		thread_unread_count: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.catch(undefined),
		thread_last_read_seq: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.catch(undefined),
		/*
		 * Additive, like every field above: a hub older than reactions sends none
		 * and a malformed list costs the pills, never the message. ABSENT and []
		 * render the same (no pill row, zero added height).
		 */
		reactions: historyReactionsSchema.optional().catch(undefined),
		alert_meta: alertMetaSchema.optional().catch(undefined),
	})
	.transform((message) => {
		if (message.alert_meta === undefined) delete message.alert_meta;
		// A malformed non-array projection is absence, not an authorized empty
		// attestation. Zod parses a fresh object; the caller's wire input is intact.
		if (message.delivery_states === undefined) delete message.delivery_states;
		return message;
	});

export const messageSchema = z.preprocess((wire) => {
	if (!wire || typeof wire !== "object" || !("alert_meta" in wire)) return wire;
	// Check raw provenance first: a malformed reply pointer may be dropped by
	// the thread projection, but must not promote that reply to an alert root.
	// The hub omits the pointer for roots (an empty string is its zero value).
	if (
		"origin" in wire &&
		wire.origin === "integration" &&
		(!("thread_root_id" in wire) ||
			wire.thread_root_id === undefined ||
			wire.thread_root_id === "")
	) {
		return wire;
	}
	const { alert_meta: _, ...message } = wire;
	return message;
}, messageWireSchema);
export type Message = z.infer<typeof messageSchema>;

/**
 * `POST /conversations/:cid/attachments` answer: `{attachment: {...}}`. The
 * fields the composer needs are the id (sent as `attachment_ids`) and the
 * dimensions (the chip's aspect); `sha256`/`expires_at` are tolerated, never
 * shown or logged.
 */
export const uploadedAttachmentSchema = z
	.looseObject({
		attachment: attachmentDescriptorSchema.extend({
			mime: z.enum(ATTACHMENT_MIME_TYPES),
			size: z.number().int().nonnegative(),
		}),
	})
	.transform((v) => v.attachment);
export type UploadedAttachment = z.infer<typeof uploadedAttachmentSchema>;

export const messagePageSchema = z.looseObject({
	messages: z.array(messageSchema),
	next_before_seq: z.number().int().nonnegative().optional(),
	has_more: z.boolean().optional(),
});
export type MessagePage = z.infer<typeof messagePageSchema>;

/**
 * `GET /conversations/:cid/messages/:rootId/replies`
 * (`responses.BridgeConversationRepliesResponse`): the root with its rollup and
 * its replies OLDEST-first — a thread reads top-down, unlike the newest-first
 * timeline page. `next_after_seq` is the inclusive cursor for the next page.
 */
export const replyThreadPageSchema = z.looseObject({
	root: messageSchema,
	replies: z.array(messageSchema),
	next_after_seq: z.number().int().nonnegative().optional(),
	next_before_seq: z.number().int().positive().optional(),
	order: z.enum(["asc", "desc"]).optional().catch(undefined),
	has_more: z.boolean().optional(),
});
export type ReplyThreadPage = z.infer<typeof replyThreadPageSchema>;

/**
 * `POST /conversations/:cid/messages/:rootId/read`
 * (`responses.BridgeConversationThreadReadView`): this reader's thread cursor
 * after the write. Lenient like the desktop's: the 2xx alone confirms the read,
 * and a malformed body costs only the immediate badge update (the next page
 * read restates the count).
 */
export const replyThreadReadStateSchema = z.looseObject({
	conversation_id: z.string().optional().catch(undefined),
	root_id: z.string().optional().catch(undefined),
	thread_last_read_seq: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.catch(undefined),
	thread_unread_count: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.catch(undefined),
});
export type ReplyThreadReadState = z.infer<typeof replyThreadReadStateSchema>;

export const readStateSchema = z.looseObject({
	conversation_id: id,
	last_read_seq: z.number().int().nonnegative(),
	unread_count: z.number().int().nonnegative(),
	muted: z.boolean(),
	notify: notifySchema.optional(),
});
export type ReadState = z.infer<typeof readStateSchema>;

/** A tenant read includes muted rows. Missing rows and totals are never receipts. */
export const tenantUnreadSchema = z.looseObject({
	conversations: z.array(
		z.looseObject({
			conversation_id: id,
			last_read_seq: z.number().int().nonnegative(),
			latest_seq: z.number().int().nonnegative(),
			unread_count: z.number().int().nonnegative(),
			muted: z.boolean(),
		}),
	),
	pending_crossing_requests: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.catch(undefined),
	pending_crossing_outbound_approvals: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.catch(undefined),
	pending_crossing_inbound_approvals: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.catch(undefined),
});
export type TenantUnread = z.infer<typeof tenantUnreadSchema>;

/** `GET /unread?scope=account`: the one aggregate the badge spends. */
export const accountUnreadSchema = z.looseObject({
	total: z.number().int().nonnegative(),
	organizations: z
		.array(
			z.looseObject({
				tenant_id: id,
				tenant_name: z.string(),
				unread: z.number().int().nonnegative(),
				eligible: z.boolean(),
			}),
		)
		.optional(),
	pending_crossing_requests: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.catch(undefined),
	pending_crossing_outbound_approvals: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.catch(undefined),
	pending_crossing_inbound_approvals: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.catch(undefined),
});
export type AccountUnread = z.infer<typeof accountUnreadSchema>;

/**
 * A person's chief of staff, when the directory publishes one. Malformed photo
 * enrichment costs only the photo, not the agent row or its owner's People row.
 */
export const directoryAgentSchema = z.looseObject({
	endpoint_id: id,
	name: z.string().max(128),
	state: z.string().min(1).max(32),
	// Endpoint-owned enrichment is optional. A corrupt photo must not remove a
	// valid chief-of-staff row or let it borrow the owner's account identity.
	avatar: z
		.object({
			hash: z.string().regex(/^[0-9a-f]{16}$/),
			updated_at: z.string().datetime({ offset: true }),
		})
		.optional()
		.catch(undefined),
	// Preserve invalid-present as null: erasing it to undefined would confuse a
	// rejected URL with an absent optional URL and admit a metadata-only fetch.
	avatar_url: z
		.string()
		.regex(ENDPOINT_AVATAR_PATH)
		.nullable()
		.optional()
		.catch(null),
});
export type DirectoryAgent = z.infer<typeof directoryAgentSchema>;

export const personBridgeStateSchema = z.enum([
	"active",
	"paused",
	"disabled",
	"none",
]);

/**
 * A person's public presentation, carried on each directory row so a profile
 * card needs no second read (agent-server `docs/ACCOUNT-PROFILE.md` §7,
 * `responses.AccountProfileResponse`, read at origin/main d057d57e on
 * 2026-10-26). The server already cleaned and bounded every value; the bounds
 * here only keep a misbehaving hub from painting a paragraph into a title.
 *
 * DELIBERATELY `z.object`, NOT `looseObject`. The card renders an allow-list,
 * and stripping unknown keys at the parse makes that structural. The hub sends
 * `pronouns`, and this app does not show pronouns anywhere (an explicit
 * product decision): leaving the key out of this schema means no screen can
 * reach it by accident.
 *
 * Every field `.catch`es on its own, so one out-of-bounds value costs that
 * field, never the person's row. Missing fields stay missing, never `""`, so
 * absent data renders as absent rather than as an empty line.
 */
export const accountProfileSchema = z.object({
	display_name: z.string().max(256).optional().catch(undefined),
	title: z.string().max(320).optional().catch(undefined),
	description: z.string().max(2000).optional().catch(undefined),
	timezone: z.string().max(64).optional().catch(undefined),
	avatar: z
		.looseObject({ hash: z.string().regex(/^[0-9a-f]{16}$/) })
		.optional()
		.catch(undefined),
});
export type AccountProfile = z.infer<typeof accountProfileSchema>;

export const directoryMemberSchema = z.looseObject({
	account_id: id,
	display_label: z.string(),
	role: z.string().min(1).max(32),
	bridge_enabled: z.boolean(),
	bridge_state: personBridgeStateSchema,
	agent: directoryAgentSchema.optional().catch(undefined),
	/*
	 * Both OPTIONAL and both `.catch`: a hub older than the profile slice sends
	 * neither, and a malformed value costs the photo or the card details, never
	 * the person's row. Participants do not carry these: the conversation
	 * views whitelist them out server-side, so the directory is the one source.
	 */
	profile: accountProfileSchema.optional().catch(undefined),
	avatar_url: z.string().regex(AVATAR_PATH).optional().catch(undefined),
});
export type DirectoryMember = z.infer<typeof directoryMemberSchema>;

/**
 * Salvage one directory row that failed the strict parse.
 *
 * PER-ROW TOLERANCE, the desktop's rule: one future role or state value must
 * not blank every colleague. A row with a stable account id is kept in the
 * inert state (`none`). Only a row with no usable id is dropped, and the count
 * of dropped rows is surfaced so the section can say it is incomplete.
 */
function salvageDirectoryMember(row: unknown): DirectoryMember | null {
	if (row === null || typeof row !== "object") return null;
	const candidate = row as Record<string, unknown>;
	const accountId = candidate.account_id;
	if (typeof accountId !== "string" || accountId.length === 0) return null;
	const agent = directoryAgentSchema.safeParse(candidate.agent);
	const state = personBridgeStateSchema.safeParse(candidate.bridge_state);
	const profile = accountProfileSchema.safeParse(candidate.profile);
	const avatarUrl = z
		.string()
		.regex(AVATAR_PATH)
		.safeParse(candidate.avatar_url);
	return {
		account_id: accountId,
		display_label:
			typeof candidate.display_label === "string"
				? candidate.display_label
				: "",
		role:
			typeof candidate.role === "string" && candidate.role.length > 0
				? candidate.role
				: "member",
		bridge_enabled: candidate.bridge_enabled === true,
		bridge_state: state.success ? state.data : "none",
		...(agent.success ? { agent: agent.data } : {}),
		...(profile.success ? { profile: profile.data } : {}),
		...(avatarUrl.success ? { avatar_url: avatarUrl.data } : {}),
	};
}

export const directorySchema = z
	.looseObject({ members: z.array(z.unknown()) })
	.transform((payload) => {
		const members: DirectoryMember[] = [];
		let unavailableCount = 0;
		for (const row of payload.members) {
			const parsed = directoryMemberSchema.safeParse(row);
			if (parsed.success) {
				members.push(parsed.data);
				continue;
			}
			const salvaged = salvageDirectoryMember(row);
			if (salvaged) members.push(salvaged);
			else unavailableCount += 1;
		}
		return { members, unavailable_count: unavailableCount };
	});
export type Directory = z.infer<typeof directorySchema>;

/**
 * `GET /v1/messaging/status` (`responses.BridgeStatusResponse`).
 *
 * The phone reads what its gate needs: the contract version, whether any
 * organization is eligible, and the per-org rows (name, eligibility, the
 * caller's endpoint). It also reads the served `consent` {version, text}, for ONE
 * reason: the default-on notice (`./model` `defaultOnNotice`) must show the text
 * the member was enrolled under, verbatim, and the hub serves it only here. The
 * phone never renders that text as an Enable dialog and never echoes it back:
 * enrolment is the desktop runtime's (`POST /v1/messaging/enrollment`). The
 * screening and guidance texts stay a desktop concern and are not read.
 */
export const statusTenantSchema = z.looseObject({
	tenant_id: id,
	tenant_name: z.string(),
	eligible: z.boolean(),
	endpoint: z
		.looseObject({ id: z.string(), label: z.string(), state: z.string() })
		.nullable()
		.optional(),
});
export type StatusTenant = z.infer<typeof statusTenantSchema>;

/**
 * The hub's attachments capability (`status.attachments`), present only when
 * the server has an attachment store wired. ABSENT means "this server cannot
 * take images": an older hub would answer `attachment_ids` with 400 (strict
 * DTO), so the composer offers no attach affordance at all rather than a
 * control that fails on send. A malformed block degrades to absent.
 */
export const attachmentsCapabilitySchema = z.looseObject({
	enabled: z.boolean(),
	max_count: z.number().int().positive().optional(),
	max_bytes: z.number().int().positive().optional(),
	max_pixels: z.number().int().positive().optional(),
	mime_types: z.array(z.string()).optional(),
});
export type AttachmentsCapability = z.infer<typeof attachmentsCapabilitySchema>;
/**
 * The served consent pair (`responses.BridgeConsent`). `.catch(undefined)` on the
 * field below makes a malformed consent block mean "no notice", never a failed
 * gate: the notice is additive and must not take Team Bridge down with it.
 */
export const statusConsentSchema = z.looseObject({
	version: z.string().min(1),
	text: z.string().min(1),
	accepted_versions: z.array(z.string()).optional(),
});
export type StatusConsent = z.infer<typeof statusConsentSchema>;

export const statusSchema = z.looseObject({
	/*
	 * A decimal STRING on the wire (`bridge.APIVersion = "1"`). Accepting a number
	 * too costs nothing, and the eligibility ladder compares the value exactly.
	 */
	api_version: z.union([z.string(), z.number()]),
	available: z.boolean(),
	tenants: z.array(statusTenantSchema),
	attachments: attachmentsCapabilitySchema.optional().catch(undefined),
	/** Eligible callers only; absent otherwise ("absent means absent"). */
	consent: statusConsentSchema.optional().catch(undefined),
	/** Additive: whether Team Bridge Crossing endpoints are enabled on this hub. */
	crossing_enabled: z.boolean().optional().catch(undefined),
});
export type Status = z.infer<typeof statusSchema>;

/* -------------------------------------------------------------------------- */
/* Team Bridge Crossing wire contracts (`responses/bridge_crossing.go`)       */
/* -------------------------------------------------------------------------- */

/** `GET /v1/messaging/crossing/summary` — works for free/Personal accounts too. */
export const crossingSummarySchema = z.looseObject({
	pending_incoming_count: z.number().int().nonnegative(),
	pending_outbound_approvals: z.number().int().nonnegative(),
	pending_inbound_approvals: z.number().int().nonnegative(),
});
export type CrossingSummary = z.infer<typeof crossingSummarySchema>;

/** One org where the signed-in recipient is owner/admin and may accept a request. */
export const crossingCandidateTenantSchema = z.looseObject({
	tenant_id: id,
	tenant_name: z.string().max(256),
	role: z.string().max(32),
	entitled: z.boolean(),
	entitlement_source: z.string().max(64).optional(),
	trial_eligible: z.boolean(),
	trial_reason: z.string().max(64).optional(),
	trial_days: z.number().int().nonnegative().optional(),
});
export type CrossingCandidateTenant = z.infer<
	typeof crossingCandidateTenantSchema
>;

/** One organization escalated for admin approval on a non-admin recipient's request. */
export const crossingEscalatedOrgSchema = z.looseObject({
	tenant_id: id,
	tenant_name: z.string().max(256),
	status: z.string().max(32),
});
export type CrossingEscalatedOrg = z.infer<typeof crossingEscalatedOrgSchema>;

export const crossingReviewRoleSchema = z.enum(["recipient", "org_admin"]);
export type CrossingReviewRole = z.infer<typeof crossingReviewRoleSchema>;

/** One pending or decided Team Bridge Crossing shared channel request. */
export const crossingRequestSchema = z.looseObject({
	id,
	direction: z.string().max(32).optional(),
	mode: z.string().max(32),
	source_tenant_id: id,
	source_tenant_name: z.string().max(256).optional(),
	source_account_id: z.string(),
	initiator_label: z.string().max(256).optional(),
	conversation_id: z.string().optional(),
	proposed_channel_name: z.string().max(256),
	note: z.string().max(2000).optional(),
	target_email: z.string().max(320).optional(),
	target_tenant_id: z.string().optional(),
	result_conversation_id: z.string().optional(),
	status: z.string().max(32),
	existing_external_orgs: nullableStringArray.optional(),
	/** Additive admin-escalation metadata on incoming Crossing requests. */
	review_role: crossingReviewRoleSchema.optional().catch(undefined),
	escalated_tenant_id: id.optional().catch(undefined),
	escalated_tenant_name: z.string().max(256).optional().catch(undefined),
	escalated_for_recipient_label: z
		.string()
		.max(256)
		.optional()
		.catch(undefined),
	escalated_for_recipient_email: z
		.string()
		.max(320)
		.optional()
		.catch(undefined),
	escalated_orgs: z
		.array(crossingEscalatedOrgSchema)
		.nullable()
		.transform((rows) => rows ?? [])
		.optional()
		.catch(undefined),
	last_sent_at: z.string(),
	resend_count: z.number().int().nonnegative().optional(),
	created_at: z.string(),
	updated_at: z.string(),
	expires_at: z.string(),
	decided_at: z.string().nullable().optional(),
});
export type CrossingRequest = z.infer<typeof crossingRequestSchema>;

/** `GET /v1/messaging/crossing/requests`. */
export const crossingRequestsResponseSchema = z.looseObject({
	requests: z
		.array(crossingRequestSchema)
		.nullish()
		.transform((rows) => rows ?? []),
	candidate_tenants: z
		.array(crossingCandidateTenantSchema)
		.nullish()
		.transform((rows) => rows ?? []),
});
export type CrossingRequestsResponse = z.infer<
	typeof crossingRequestsResponseSchema
>;

/** `POST /v1/messaging/crossing/requests/:requestid/accept`. */
export const crossingAcceptResponseSchema = z.looseObject({
	request: crossingRequestSchema,
	conversation: conversationSchema,
});
export type CrossingAcceptResponse = z.infer<
	typeof crossingAcceptResponseSchema
>;

/** One staged outbound agent/MCP message waiting for owner approval. */
export const crossingOutboundApprovalSchema = z.looseObject({
	id,
	tenant_id: id,
	conversation_id: id,
	channel_name: z.string().max(256).optional(),
	owner_account_id: z.string(),
	sender_kind: z.string().max(32),
	actor_endpoint_id: z.string().optional(),
	agent_name: z.string().max(128).optional(),
	via_mcp_client: z.string().max(128).optional(),
	via_mcp_client_kind: z.string().max(64).optional(),
	body: z.string(),
	body_hash: z.string(),
	thread_root_id: z.string().optional(),
	attachment_ids: nullableStringArray.optional(),
	file_ids: nullableStringArray.optional(),
	status: z.string().max(32),
	committed_message_id: z.string().optional(),
	created_at: z.string(),
	expires_at: z.string(),
	decided_at: z.string().nullable().optional(),
});
export type CrossingOutboundApproval = z.infer<
	typeof crossingOutboundApprovalSchema
>;

/** `GET /v1/messaging/crossing/outbound-approvals`. */
export const crossingOutboundApprovalsResponseSchema = z.looseObject({
	approvals: z
		.array(crossingOutboundApprovalSchema)
		.nullish()
		.transform((rows) => rows ?? []),
});
export type CrossingOutboundApprovalsResponse = z.infer<
	typeof crossingOutboundApprovalsResponseSchema
>;

/** `POST /v1/messaging/crossing/outbound-approvals/:approvalid/approve`. */
export const crossingOutboundApproveResponseSchema = z.looseObject({
	approval: crossingOutboundApprovalSchema,
	message: messageSchema,
});
export type CrossingOutboundApproveResponse = z.infer<
	typeof crossingOutboundApproveResponseSchema
>;

/** One held external message waiting for manual release to local agents. */
export const crossingInboundApprovalSchema = z.looseObject({
	id,
	tenant_id: id,
	conversation_id: id,
	channel_name: z.string().max(256).optional(),
	message_id: id,
	seq: z.number().int().nonnegative(),
	owner_account_id: z.string(),
	endpoint_ids: nullableStringArray.optional(),
	sender: messageSenderSchema.nullable().optional().catch(undefined),
	body_preview: z.string().optional(),
	body: z.string().optional(),
	status: z.string().max(32),
	created_at: z.string(),
	expires_at: z.string(),
	decided_at: z.string().nullable().optional(),
});
export type CrossingInboundApproval = z.infer<
	typeof crossingInboundApprovalSchema
>;

/** `GET /v1/messaging/crossing/inbound-approvals`. */
export const crossingInboundApprovalsResponseSchema = z.looseObject({
	approvals: z
		.array(crossingInboundApprovalSchema)
		.nullish()
		.transform((rows) => rows ?? []),
});
export type CrossingInboundApprovalsResponse = z.infer<
	typeof crossingInboundApprovalsResponseSchema
>;

/**
 * `GET`/`PUT /v1/messaging/settings` (`responses.BridgeSettingsResponse`).
 *
 * Every field is optional and `consented_via` is a plain string. The hub's enum
 * is `dialog | settings | default_on` today and has grown before, so an unknown
 * provenance must parse (and simply never match `default_on`) rather than fail
 * the read. The opt-out PUT does not parse this schema: its 2xx alone confirms
 * the mutation, independently of the optional response body.
 */
export const settingsSchema = z.looseObject({
	endpoint: z
		.looseObject({
			id: z.string().optional(),
			state: z.string().optional(),
			consent: z
				.looseObject({
					version: z.string().optional(),
					consented_via: z.string().optional(),
					current: z.boolean().optional(),
				})
				.nullable()
				.optional(),
		})
		.nullable()
		.optional(),
});
export type Settings = z.infer<typeof settingsSchema>;

/** `PUT /v1/messaging/push/devices` (agent-server, this release's push slice). */
export const pushDeviceSchema = z.looseObject({
	device_id: z.string().min(1),
	platform: z.enum(["ios", "android"]),
});
export type PushDevice = z.infer<typeof pushDeviceSchema>;

/** One member as a create request states it (the wire is snake_case). */
export type MemberInput = {
	account_id: string;
	kind: "human" | "agent";
	endpoint_id?: string;
	display_label: string;
};
