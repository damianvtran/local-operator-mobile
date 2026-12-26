/**
 * The scenario registry: every state a test or an audit round needs to pin,
 * expressed as data over the captured fixture corpus.
 *
 * Why a registry rather than code paths: ADR 0003 requires "a state is a
 * fixture, not a code path someone has to reproduce". Each entry below either
 * replays a capture verbatim or composes one — and the composition is written
 * out, so a reviewer can read what a state *is* without running it.
 *
 * Every scenario also carries `shows`: the screen/state cell it exists to fill
 * in the UX audit matrix (`docs/ux/audit-rubric.md` §1-§2). That is what lets
 * `tools/visual` walk the matrix without a second hand-maintained list.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import type {
	Capabilities,
	PastSession,
	PendingRequest,
	SessionProjection,
	SessionSummary,
	SttCapability,
	TagCatalogueEntry,
	TagRef,
	TranscriptEntry,
	TranscriptEntryDetails,
} from "../../docs/relay/types.ts";
import type { Json } from "../lib/json.ts";
import { isRecord } from "../lib/json.ts";
import type { FixtureCorpus } from "./fixtures.ts";
import { repoRoot } from "./fixtures.ts";
import { GUARD_SEEDS, type GuardSeed } from "./guard.ts";
import { imageGridWorld } from "./image-grid.ts";
import {
	type InlineUiFixture,
	inlineChartExamples,
	inlineChartWorld,
} from "./inline-charts.ts";
import type { TranscribeAnswer } from "./transcribe.ts";
import { syntheticSessionId } from "./wire.ts";

/**
 * How the event stream behaves in a scenario.
 *
 * `settleAfterTurns` and the stop reason are what make a stream a *finite* thing
 * a capture run can wait for: a scenario that streams forever cannot be
 * photographed as "the turn finished".
 */
export interface StreamSpec {
	/**
	 * `silent` is a connected-but-quiet runtime: the seed arrives so the client
	 * renders, keep-alives continue, and no turn frames ever follow. It is the
	 * state a degraded row's socket is actually in, as distinct from the
	 * `silent-stall` fault, which stops the keep-alives too.
	 *
	 * `refused` is the session's OWN event channel failing while the rest of the
	 * relay answers — a connected session whose stream is refused, which is the
	 * only shape the session view's error state can be reached from. A blanket
	 * `failure` cannot serve that cell: it refuses `/api/sessions` too, so the
	 * client never holds a projection, `connected` stays false, and the error
	 * marker is not rendered however true the failure is (measured: `session-error`
	 * is unreachable from a blanket refusal).
	 */
	mode: "streaming" | "idle" | "keepalive-only" | "silent" | "refused";
	/** The gateway refusal the event route answers with when `mode: "refused"`:
	 *  a key from the same space `FailureSpec.key` uses. Only a NON-transient
	 *  refusal reaches the error state — a transport drop is reconnected through. */
	refusalKey?: string;
	/** Milliseconds between pumped frames; the default is 700. */
	intervalMs?: number;
	settleAfterTurns?: number;
	settleStopReason?: string;
	settleCutOff?: boolean;
	/** What the growing assistant row grows INTO. `"table"` makes the frames a
	 *  markdown table arriving piece by piece instead of prose passes — the one
	 *  shape §4.1 #10 of the S5 design pass needs consecutive frames of. See
	 *  `sessionFrames`'s `tableArrival` for the tick order and why the divider
	 *  never arrives alone. */
	growth?: "table";
}

/** A refusal the mock answers before (or instead of) reaching the relay. */
export interface FailureSpec {
	surface: "edge" | "gateway";
	key: string;
}

/** A recorded response a scenario substitutes for a route's default. */
export interface FixtureOverride {
	status: number;
	headers: Record<string, string>;
	json?: Json;
	text?: string;
}

/**
 * The world a scenario declares: exactly the surface the relay serves from.
 *
 * Every field is optional because most scenarios change one thing. `world()` is a
 * function so each start of a scenario gets fresh clones — a mutated projection
 * must not leak into the next run of the same scenario.
 */
export interface ScenarioWorld {
	/**
	 * Radient Guard (RFC v0.9, slice M1). Present means this relay serves the
	 * `/api/guard*` twin and advertises `capabilities.features.guard`; ABSENT is an
	 * older relay (every other scenario), so the phone must show its calm
	 * "unavailable" state and send no Guard request. SYNTHETIC: no host serves
	 * these routes yet (`docs/guard.md`).
	 */
	guard?: GuardSeed;
	/** Optional read-only `/api/settings/account-routing` response for store/doc
	 *  captures (`store-settings`). Absent on every other scenario so existing
	 *  mock relay behaviour (404 when `--account-routing-fixture` is off) stays
	 *  unchanged. */
	accountRouting?: Json;
	/**
	 * Subagent messaging (`docs/SUBAGENT_COMPOSER.md` §3.7). Present means this
	 * relay serves the `child_*` ops on the command route and advertises
	 * `capabilities.features.subagent_messaging`; ABSENT is an older relay, where
	 * the child page keeps its read-only body and the unsupported sentence, and
	 * every `child_*` op answers `command-unknown-op`.
	 */
	subagentMessaging?: true;
	/** Synthetic rich parts, exposed only on negotiated reads for this session. */
	inlineUi?: InlineUiFixture;
	/** `image_grid` sidecars, gated additionally on `?inline_ui_image_grid=1`. */
	inlineGridUi?: InlineUiFixture;
	/** Raw PNG bytes served at `/inline-image?path=` for keys present here. */
	inlineImages?: Record<string, Uint8Array>;
	/** Session id → projection. An empty object is "no conversations at all". */
	projections?: Record<string, SessionProjection>;
	/**
	 * The conversation the `/history` route pages, when the session's own frame
	 * must not carry it.
	 *
	 * Declared for the states where the JOURNAL runs deeper than what one
	 * projection can express: a slice of the projection can never extend past
	 * it, so the single-source route can only ever answer a complete page — the
	 * find scope line's "older messages aren't searched" caveat (`S5/find-
	 * caveat`) needs a device that holds one INCOMPLETE page of a conversation
	 * that exists elsewhere (the history-first/reopened shape). Absent, the
	 * route keeps slicing the projection's own transcript, exactly as before.
	 */
	history?: TranscriptEntry[];
	stream?: StreamSpec;
	/**
	 * Faults this state NEEDS, in the `faults.ts` spelling (`401-mid-session=2`).
	 *
	 * A fault that belongs to the state travels with the state: a cell pinned by the
	 * capture — which sends only the scenario NAME — gets it, and so does a rig that
	 * switches scenario. A scenario without faults leaves whatever the runner was
	 * started with alone, so `--fault` still works.
	 */
	faults?: string[];
	/** A fixture name whose recorded answer the command endpoint returns instead. */
	commandOverride?: string;
	failure?: FailureSpec;
	/** Seconds after which the set of list rows is replaced (the heartbeat case). */
	heartbeatTimeoutS?: number;
	/**
	 * Hold a surface open: `api: "forever"` never answers a read route, and
	 * `commands` is the relay's reply window in milliseconds, after which a command
	 * to an unreachable runtime is answered 504 (the state a `degraded` row is in).
	 */
	hold?: { api?: "forever"; commands?: number; mutations?: "forever" };
	listOverrides?: { degraded?: string[] };
	/** Field overrides applied to every derived row; `null` means "not reported". */
	rowOverrides?: Record<string, SessionSummary[keyof SessionSummary]>;
	/** Overrides applied to ONE row, keyed by session id, on top of the blanket
	 *  `rowOverrides`. Exists because `unseen` is per conversation: a state that
	 *  needs some rows unread and some read (the §1.4 equality cell) cannot say
	 *  that with a blanket override. */
	rowOverridesById?: Record<string, Partial<SessionSummary>>;
	rowOverridesAfterHeartbeat?: Record<
		string,
		SessionSummary[keyof SessionSummary]
	>;
	past?: PastSession[] | FixtureOverride;
	search?: FixtureOverride;
	models?: Json[];
	/** `GET /api/models` → `default` (local-operator v0.101.9): what a start
	 *  naming no model or effort runs. `undefined` omits the key, as an older
	 *  daemon does; `null` is a computer that resolved no default. */
	modelDefault?: Json | null;
	/** `GET /api/start-targets`'s body (local-operator #4367). PRESENT means a
	 *  relay that advertises `session_start.agent/team`, serves this roster and
	 *  validates the start fields against it; ABSENT is an older relay — no flag,
	 *  no route, and a start body's `agent`/`team` silently dropped, exactly the
	 *  hazard the phone's capability gate exists for. Opt-in, like tags, so no
	 *  existing scenario changes shape. */
	startTargets?: Json;
	/** Opt-in synthetic owner for rendered team-switch proof. */
	liveTeamSwitch?: true;
	/** `GET /api/directories`'s body. `undefined` serves the corpus capture
	 *  (home `~`, no recents, no default), which every existing scenario reads. */
	directories?: Json;
	/**
	 * The projects surface this state pins (S16, the read path).
	 *
	 * `list` replaces the `GET /api/projects` body and `detail` the key-scoped one;
	 * either may be a RECORDED RESPONSE (`FixtureOverride`) instead of a bare body,
	 * which is how a refusal cell drives a real status and body. Absent, the mock
	 * serves the captured six-project listing, and the key-scoped route answers the
	 * captured detail for the captured row's own id or name and the captured `404
	 * project_not_found` sentence for anything else — so a refusal cell is driven
	 * by the relay's real body rather than one this mock wrote.
	 */
	projects?: { list?: Json | FixtureOverride; detail?: Json | FixtureOverride };
	/**
	 * The conversation-tag routes (LOH-11 S3), as one block because they are one
	 * feature: a scenario that pins tags pins the capability, the catalogue and
	 * the routes together. ABSENT is an older relay — no `session_tags`
	 * capability, so the app renders no tag UI and offers no Tags action.
	 *
	 * `holdCatalogue` and `failCatalogue` are the catalogue read's two failure
	 * shapes the sheet renders: a read that never answers (the skeleton) and a
	 * refusal with the relay's own sentence.
	 */
	sessionTags?: {
		/** `GET /api/tags`'s body, in the registry's own order. */
		catalogue: TagCatalogueEntry[];
		holdCatalogue?: boolean;
		failCatalogue?: { status: number; error: string };
		/**
		 * Every PUT is refused with this answer, after the request's shape and
		 * catalogue are validated. It exists for the refusal CELL: the sheet must
		 * paint the relay's own sentence and revert, and a real 422 is what makes
		 * that a measurement rather than a staged overlay.
		 */
		failWrite?: { status: number; error: string };
	};
	/**
	 * The `$skill` surface (local-operator SKM-D3), as one block because it is one
	 * feature: PRESENT advertises the TOP-LEVEL `capabilities.skill_invocation`,
	 * serves `GET /api/skills` and honours `expand_skills` on a prompt/steer body
	 * with the additive `skills: {attached, skipped}` receipt. ABSENT is an older
	 * relay: no capability, a 404 route, and the flag silently dropped — exactly
	 * the hazard the phone's capability gate exists for. Opt-in, so no existing
	 * scenario changes shape.
	 */
	skills?: {
		/** `GET /api/skills`'s rows, in the order served (the relay sorts by name). */
		catalogue: Array<{ name: string; description: string; hidden: boolean }>;
		/** Names the expansion reports as skipped (an empty SKILL.md) rather than
		 *  attached, when a message mentions them. */
		skipped?: string[];
		/** Every expansion is refused `422 skills_too_large`. */
		tooLarge?: boolean;
		/** The catalogue read is refused with this status (the tray must stay
		 *  closed, silently). */
		failCatalogue?: { status: number; error: string };
	};
	/**
	 * The armed-index surface this state pins (S17): the whole
	 * `GET /api/schedules` body, or a RECORDED RESPONSE (`FixtureOverride`)
	 * when a cell needs a status the route does not produce. Absent, the mock
	 * serves the captured EMPTY listing — the answer a machine with nothing
	 * armed gives, which is what a scenario silent about schedules means.
	 */
	schedules?: Json | FixtureOverride;
	/**
	 * The inbox (`GET /api/notifications`, contract §5.4). A bare body seeds the
	 * mock's notification STORE, so the write routes move it; a recorded answer
	 * (`FixtureOverride`) pins the response instead — the refusal case, where the
	 * store must never be consulted.
	 *
	 * A scenario silent about notifications serves the synthetic
	 * `notifications-populated` corpus: a machine with an inbox, which is what a
	 * capture of the screen is for.
	 */
	notifications?: Json | FixtureOverride;
	/**
	 * The checkpoint rail's manifest (S5): the whole
	 * `GET /api/sessions/{id}/checkpoints` body, or a RECORDED RESPONSE
	 * (`FixtureOverride`) when a cell needs a status the route does not
	 * produce. Absent, the mock answers `ready` + `[]` — a conversation with
	 * nothing written yet, the quietest honest answer: a scenario silent about
	 * checkpoints draws NO rail and no failure mark, so every frame without a
	 * rail cell stays what it was before the rail existed.
	 */
	checkpoints?: Json | FixtureOverride;
	/**
	 * The voice-input surface this state pins — the only two answers a mic's
	 * visibility and one transcription upload need, and they must agree: a state
	 * that ADVERTISES a voice path is the state whose `POST /api/transcribe`
	 * answers `200`, and one that does not answers the `503` its hidden mic could
	 * never have reached.
	 */
	voice?: {
		/**
		 * The `capabilities.stt` block the list frame serves, replacing the block the
		 * captured `sessions-empty` fixture carries (`available: false`):
		 *
		 *  - an OBJECT advertises exactly that block, and the mic shows (§3.2);
		 *  - `null` OMITS the key entirely — the older-relay case the contract says
		 *    must read as unavailable, which is a DIFFERENT state from a block that
		 *    says `available: false` even though both hide the mic;
		 *  - absent (undefined) keeps the captured block.
		 */
		capability?: SttCapability | null;
		/** The success answer `POST /api/transcribe` returns when the capability is
		 *  available; `transcribe.ts`'s default stands in when this is absent. */
		answer?: TranscribeAnswer;
	};
	/**
	 * The mesh half this state pins (the sessions-and-delegation parity): the peer
	 * rows a client that asked `include_peers` receives, and the transfer route's
	 * script.
	 *
	 * The rows are appended to the list body BELOW the local rows — the relay's
	 * own order (`mobile/mesh.py` `remote_session_rows` returns already ranked,
	 * and the caller pages the local rows first) — and ONLY when the request
	 * carried `include_peers=true`. That conditional is the whole point of the
	 * mock's form: a client that asks on one transport and not the other sees
	 * the rows VANISH on the next repaint, which is the flap the relay's
	 * contract warns about, and the wire proof asserts the flag on both.
	 */
	peerRows?: Json[];
	/** Complete v1 viewer fixture only; listing/transfer scenarios stay old-relay
	 * controls so a phone cannot infer remote support from the row alone. */
	remoteSessions?: boolean;
	/** Additive read contract; keep remote-conversation as the old-core control. */
	remoteSupplements?: boolean;
	/**
	 * What `POST /api/sessions/{id}/transfer` answers for this state.
	 *
	 * The request is validated like the relay's own route (unknown keys and a
	 * bad `to`/`keep`/`wait_s`/`request_id` are `422` with the relay's sentence
	 * shapes), then the script answers: a RECEIPT (composed from the request's
	 * own `to`/`keep`, so a copy's receipt is a copy's), or a REFUSAL with the
	 * status the relay would use. `delayMs` holds the answer open — the
	 * move-in-progress state — and a `replayed` request (same id, same body)
	 * replays the recorded outcome exactly as the relay's journal does, which
	 * is what the wire proof drives. Absent, every request answers an immediate
	 * receipt.
	 */
	transfer?: TransferScript;
}

/** The transfer route's script for one scenario (see `ScenarioWorld.transfer`). */
export type TransferScript =
	| {
			kind: "receipt";
			/** Hold the answer this long before sending it (the in-progress state). */
			delayMs?: number;
			/** Overrides for the composed receipt (phases, progress, …) — JSON
			 *  values only: the transfer journal stores the composed answer. */
			receipt?: Partial<Record<string, Json>>;
	  }
	| {
			kind: "refused";
			status: number;
			code: string;
			message: string;
			delayMs?: number;
	  };

/** One registered scenario. */
export interface ScenarioEntry {
	name: string;
	description: string;
	/** The audit-matrix cells this scenario exists to fill (rubric §1-§2). */
	shows: string[];
	world: () => ScenarioWorld;
}

/** The registry, keyed by scenario name. */
export type ScenarioRegistry = Record<string, ScenarioEntry>;

/** The session id every live capture in the corpus uses. */
export const CAPTURED_SESSION = "6714def86197";

/**
 * The imagegen live-detail bag, widened into a row's `details`.
 *
 * The canonical field names froze on 2026-10-09 (harness lane, local-operator
 * #2089): `stage`, `queue_position`, `progress_fraction`, `log_lines`, `error`,
 * `error_type` — every key PRESENT on a live update, `None` where no provider
 * supplied one. The relay-side mirror (`docs/relay/types.ts`) does not carry
 * them yet and this harness does not own that contract, so the fixtures pass
 * them through one cast instead of widening the doc. The app reads them in ONE
 * place (`src/features/session/imagegen.ts`).
 */
const liveDetails = (bag: Record<string, unknown>): TranscriptEntryDetails =>
	bag as TranscriptEntryDetails;

/**
 * One LIVE update's canonical `details` — every key present, `null` where
 * unsupplied, mirroring the harness's own `progress_details` helper.
 *
 * The live feed also carries `provider`, `model`, `elapsed_s` and
 * `num_images`, which this app does not render yet — recorded here rather than
 * invented into the rows. The FINAL result rows carry their own narrower bags
 * (`stage` only where the producer writes it, or none at all), which is why
 * the terminal rows below use `liveDetails` directly.
 */
const progressDetails = (
	over: Partial<{
		stage: string | null;
		queue_position: number | null;
		progress_fraction: number | null;
		log_lines: { message: string; timestamp: string }[] | null;
		error: string | null;
		error_type: string | null;
	}>,
): TranscriptEntryDetails =>
	liveDetails({
		stage: null,
		queue_position: null,
		progress_fraction: null,
		log_lines: null,
		error: null,
		error_type: null,
		...over,
	});

/**
 * The list frame's `capabilities` block, with the scenario's own voice override
 * applied.
 *
 * Three outcomes, and the third is why this is a function rather than a spread:
 * an override of `null` must DELETE the key (the older-relay shape), not set it
 * to `null` — `{"stt": null}` is a key the contract does not describe, and a
 * client reading `capabilities.stt?.available` would see the same `undefined`
 * either way while a stricter reader of the wire would not. The `features` bag
 * is carried through untouched: this override is only ever about `stt`.
 */
export function capabilityBlock(
	base: Capabilities,
	override: ScenarioWorld["voice"],
): Capabilities {
	const next: Capabilities = structuredClone(base);
	/* The mock serves the Library routes, so its capability bag must say so —
	 *  otherwise the app's footer entry is hidden against the only relay this
	 *  harness can drive. This is the mock's own claim, not a corpus field: the
	 *  captured `/api/sessions` predates the Library. */
	next.features = {
		...(next.features ?? {}),
		library: 1,
		/* The mock serves the inbox routes, so it must advertise the capability
		 * the phone gates both entry points on. Without this the desktop and
		 * relay agree and the harness hides the feature it exists to capture. */
		notifications: 1,
		/* The relay's receipt door, advertised as the real build does
		 * (`3cacd0cad01`: `notifications_seen`). No screen keys on it yet — the
		 * app ships explicit-read only (D11) — but a mock that stayed silent
		 * about a door the production relay advertises is the divergence this
		 * block exists to prevent. */
		notifications_seen: 1,
	};
	/* The start route accepts `effort` (local-operator v0.101.9) and this mock
	 *  validates it as the relay does, so it advertises the licence the phone
	 *  gates the effort picker on. ONLY `effort`: the mock keeps no creation
	 *  receipts, so it must not claim `durable_idempotency` — a client reading
	 *  that would send `create_request_id` and get the legacy, non-idempotent
	 *  create it was promised it would not. */
	next.session_start = { effort: true };
	if (override === undefined) return next;
	const stt = override.capability;
	if (stt === null) {
		delete next.stt;
		return next;
	}
	if (stt !== undefined) next.stt = stt;
	return next;
}

/** A `SessionSummary` derived from a projection, so a row and its stream agree. */
export function rowFrom(
	projection: SessionProjection,
	overrides: Partial<SessionSummary> = {},
): SessionSummary {
	const subagents = projection.subagents ?? [];
	const running = subagents.filter((s) => s.status === "running").length;
	const queued = subagents.filter((s) => s.status === "queued").length;
	const todos = projection.todos ?? [];
	return {
		session_id: projection.session_id,
		// The shared catalogue's `active` rule is "has an unseen completion", not
		// "a live process exists" — a durable conversation with an unread
		// completion is active on every surface.
		section: "active",
		pinned: false,
		conversation_name: projection.conversation_name,
		cwd: projection.cwd,
		model_label: projection.model_label,
		/* THE DAEMON'S NULLS, not absence (`daemon.py` `_merge_summaries`,
		 *  local-operator v0.101.14+): `effort` is `p.effort or None`, and the
		 *  agent/avatar pair and `opened_by` are always sent, `null` on an ordinary
		 *  row. TestFlight 628 shipped because no mock row carried a `null` here,
		 *  so the one value that failed the list was never exercised. */
		effort: projection.effort ? projection.effort : null,
		opened_by: null,
		agent_id: null,
		avatar_sha256: null,
		ended: false,
		degraded: false,
		tags: [],
		primary: null,
		streaming: projection.streaming,
		leaving: "",
		updating: "",
		needs_attention: projection.pending != null,
		pending_kind: projection.pending?.kind ?? "",
		// `null` means "not reported" and must never be read as 0; a vouched-for
		// registration reports a real count.
		subagents_running: running,
		subagents_queued: queued,
		todos_open: todos.reduce(
			(n, phase) =>
				n +
				(phase.items ?? []).filter(
					(i) => i.status === "pending" || i.status === "blocked",
				).length,
			0,
		),
		mtime: 1790727370.33,
		created_at: 1790727300.11,
		completion_kind: projection.stop_reason === "completed" ? "complete" : "",
		unseen: false,
		...overrides,
	};
}

/**
 * A projection built from a captured one. Mutating a clone of a capture is the
 * only way to add a state the corpus does not have while staying byte-shaped.
 */
/**
 * A projection's pending request, required to be present.
 *
 * A scenario that builds on a pending approval or ask is meaningless without
 * one, so a corpus change that dropped it fails here, naming the projection,
 * rather than producing a screen with no prompt and a passing capture.
 */
function pendingOf(projection: SessionProjection): PendingRequest {
	if (projection.pending === null || projection.pending === undefined) {
		throw new Error(
			`projection '${projection.session_id}' has no pending request to build on`,
		);
	}
	return structuredClone(projection.pending);
}

function projectionFrom(
	fixture: SessionProjection,
	overrides: Partial<SessionProjection> = {},
): SessionProjection {
	return { ...structuredClone(fixture), ...overrides };
}

/**
 * A subagent's OWN transcript, for the detail route (`/session/<id>/agent/<jobId>`).
 *
 * The roster fixtures carry `transcript: []`, so the loaded detail screen rendered its
 * "no transcript rows of its own" notice and `S6/populated` and `S6/populated-long`
 * could not differ from each other (or evidence a transcript at all). Rows are cloned
 * from the corpus's own entry kinds, under ids prefixed `sa-<jobId>-` so they can never
 * collide with the parent conversation's `tc-…` ids, and text-only: the mock has no
 * bytes to serve for a fabricated image, and an unresolvable reference renders as the
 * app's unloadable-image treatment in every frame.
 */
function subagentTranscript(
	base: SessionProjection,
	jobId: string,
	steps: number,
): SessionProjection["transcript"] {
	const tool = base.transcript.find((entry) => entry.kind === "tool");
	const answer = base.transcript.find((entry) => entry.kind === "assistant");
	if (tool === undefined || answer === undefined) {
		throw new Error("the subagent transcript base is missing a row to clone");
	}
	const rows: SessionProjection["transcript"] = [];
	for (let step = 0; step < steps; step += 1) {
		rows.push({
			...structuredClone(tool),
			id: `sa-${jobId}-tool-${String(step).padStart(2, "0")}`,
			tool_call_id: `sa-${jobId}-${step}`,
			tool_name: ["read", "grep", "edit", "bash"][step % 4] ?? "read",
			tool_state: "done",
			summary: `step ${step + 1}: checking the retry envelope in worker.ts`,
			text: "",
			images: [],
			details: {},
		});
	}
	rows.push({
		...structuredClone(answer),
		id: `sa-${jobId}-answer`,
		text: "Three call sites retried without a backoff cap; all three are patched.",
		images: [],
	});
	return rows;
}

const longName =
	"Refactor the payment reconciliation worker and its retry envelope";
const longCwd =
	"~/workspace/clients/meridian/operations/reporting/pipelines/nightly-reconciliation";

/**
 * A 520-row multi-turn conversation: thirteen turns, each one `user · 38 tool
 * rows · answer` rows.
 *
 * WHY TURNS AND NOT ONE LONG RUN OF TOOLS. This scenario is the transcript's
 * long case (the projection's 80-row cap and the render window's 500+ rows
 * budget), and since conversation condensing landed it is also the case that
 * proves a phone can keep the SHAPE of a long conversation: every completed
 * turn collapses to one summary bar once a newer turn exists, so the frames
 * from this world exercise the collapse at real depth. A single 520-row turn
 * cannot condense anything (the active turn never does), so the shape would be
 * the one thing this scenario could not show.
 *
 * Uniform on purpose — 13 x (1 + 38 + 1) = 520 exactly — because the number is
 * quoted in prose (`windowPolicy`'s comment, the geometry test, the e2e
 * README) and a scenario that quietly changed it would turn those into lies.
 */
function longConversation(
	base: SessionProjection,
	turns = 13,
	toolsPerTurn = 38,
): SessionProjection["transcript"] {
	const tool = base.transcript.find((entry) => entry.kind === "tool");
	const user = base.transcript.find((entry) => entry.kind === "user");
	const answer = base.transcript.find((entry) => entry.kind === "assistant");
	if (tool === undefined || user === undefined || answer === undefined) {
		// Without a template of each kind the builder would silently produce a
		// shorter or answer-less list, and every capture of it would look like a
		// pass for the states this scenario exists to feed.
		throw new Error(
			"the long-conversation base projection is missing a row to clone",
		);
	}
	/* IDS ARE JOURNAL-ADDRESSABLE (`m-conv-…`), NOT `tc-…`. `tc-` is the prefix the
	 * relay's live fold mints for a tool row that has no journal id, and the app's
	 * history pager refuses such a row as a `before` cursor
	 * (`journalAddressableRow`). These rows were once all named `tc-conv-…`, so a
	 * conversation served from them had no row a cursor could name: `/history`
	 * answered `has_more: true` with nothing to page from, and the reader could
	 * not open it (PR #207 CI, S5/find-caveat). A conversation the relay serves
	 * from its journal carries journal ids, so this one does. */
	const out: SessionProjection["transcript"] = [];
	for (let turn = 0; turn < turns; turn += 1) {
		const at = String(turn).padStart(2, "0");
		out.push({
			...structuredClone(user),
			id: `m-conv-${at}-user`,
			text: PROMPTS[turn % PROMPTS.length] ?? "Continue the sweep.",
			// The template carries an image reference; the mock has no bytes to
			// serve for a fabricated row id, and a reference that can never resolve
			// renders as the app's unloadable-image treatment in every frame (a red
			// block the size of the bubble) — a defect the capture would rightly
			// flag. A fabricated conversation carries text only.
			images: [],
		});
		for (let step = 0; step < toolsPerTurn; step += 1) {
			const stepId = String(step).padStart(2, "0");
			out.push({
				...structuredClone(tool),
				id: `m-conv-${at}-tool-${stepId}`,
				tool_call_id: `conv-${turn}-${step}`,
				tool_name: ["bash", "read", "edit", "glob", "grep"][step % 5] ?? "bash",
				// Settled states only: a condensed turn summarises work that FINISHED,
				// and a running row inside a completed turn would be a state no relay
				// can actually persist (`docs/relay/contract.md` — `interrupted` is the
				// default precisely because a call nobody saw return must not look done).
				tool_state: step % 9 === 4 ? "failed" : "done",
				summary: `turn ${turn + 1}, step ${step + 1}: sweeping the reconciliation ledger`,
				text: "",
				elapsed_s: ((step * 7) % 40) / 10,
				error: "",
				diff_added: step % 7 === 0 ? 12 : 0,
				diff_removed: step % 7 === 0 ? 3 : 0,
			});
		}
		out.push({
			...structuredClone(answer),
			id: `m-conv-${at}-answer`,
			text: `Turn ${turn + 1} done: ${ANSWERS[turn % ANSWERS.length] ?? "ledger reconciled."}`,
		});
	}
	return out;
}

/** The opening messages, one per turn, in the register a real session has. */
const PROMPTS: readonly string[] = [
	"Reconcile last night's ledger and tell me what slipped.",
	"Now add retry backoff to the exporter.",
	"Write a test for the backoff, not just the happy path.",
	"Why did turn one miss the euro conversions?",
	"Fix the euro conversion rounding and note it in the changelog.",
	"Check the staging bucket for stale exports.",
	"Add the nightly sweep to the runbook.",
	"Which services still retry without jitter?",
	"Tighten the retry timeout and rerun the sweep.",
	"Summarise what changed this week for the standup.",
	"Draft the migration note for the ledger cutover.",
	"Re-run the reconciliation with the verbose flag.",
	"Close out the sweep and mark the task done.",
];

/** The closing answers, one per turn — short, the way a real answer reads. */
const ANSWERS: readonly string[] = [
	"three records were late, all from the same shard",
	"backoff added with full jitter",
	"seven cases covered, two of them failures",
	"the shard clock, not the maths",
	"rounding pinned to the ledger's own scale",
	"two stale files found and quarantined",
	"runbook updated with the 03:00 sweep",
	"four services, listed in the summary",
	"timeout halved, sweep clean in 6 minutes",
	"a short paragraph you can paste as-is",
	"the note is in docs/migration.md",
	"sweep verbose output attached below",
	"done — nothing left open",
];

/**
 * Issue #322's conversation: older user and assistant turns, then a run of
 * 200 peer receipts and tool rows — longer than the relay's 80-row live frame
 * AND the first 80-row older page together, so whichever of the two the
 * screen reads first (the frame, or the mount's history read), the reader
 * opens on a window with no conversation row in it. Returns the full journal
 * (`history`), the 80-row live tail, and the id of the last answer — the
 * completion anchor, which exists ONLY in history. Journal-style ids
 * throughout (`m-…`): none of the live-only prefixes the pager refuses as a
 * cursor (`journalAddressableRow`).
 */
function peerTailConversation(base: SessionProjection): {
	history: SessionProjection["transcript"];
	tail: SessionProjection["transcript"];
	anchorId: string;
} {
	const tool = base.transcript.find((entry) => entry.kind === "tool");
	const peer = base.transcript.find((entry) => entry.kind === "peer_message");
	if (tool === undefined || peer === undefined) {
		throw new Error("the peer-tail base projection is missing a row to clone");
	}
	const turns = longConversation(base, 3, 4);
	const anchorId = turns.at(-1)?.id ?? "";
	const run: SessionProjection["transcript"] = [];
	for (let step = 0; run.length < 200; step += 1) {
		const at = String(step).padStart(3, "0");
		run.push({
			...structuredClone(peer),
			id: `m-tail-${at}-peer`,
			text: `Handoff ${step + 1}: shard ${step % 7} is reconciled; nothing for you.`,
		});
		run.push({
			...structuredClone(tool),
			id: `m-tail-${at}-tool`,
			tool_call_id: `tail-${step}`,
			tool_name: "bash",
			tool_state: "done",
			summary: `checking shard ${step % 7}`,
			text: "",
			images: [],
			error: "",
		});
	}
	return { history: [...turns, ...run], tail: run.slice(-80), anchorId };
}

/**
 * Build the scenario registry against a loaded fixture corpus.
 * `fix` is the object `loadFixtures()` returns.
 */
/**
 * The mock's agent pictures (agent-profile-picture contract): two tiny,
 * visibly different PNGs — a teal and an amber disc's worth of pixels — keyed
 * by agent id, with the digest the contract would write (sha256 of the stored
 * bytes). Fabricated QA pixels, no real face. `REMOVED_AVATAR_SHA` is a digest
 * no picture has, so the route answers its own 404 for it.
 */
export const AGENT_AVATARS: Record<string, Buffer> = {
	researcher: solidPng(0x14, 0x8f, 0x86),
	reviewer: solidPng(0xd9, 0x8a, 0x1c),
};
export const AGENT_AVATAR_SHAS: Record<"researcher" | "reviewer", string> = {
	researcher: createHash("sha256")
		.update(AGENT_AVATARS.researcher as Buffer)
		.digest("hex"),
	reviewer: createHash("sha256")
		.update(AGENT_AVATARS.reviewer as Buffer)
		.digest("hex"),
};
export const REMOVED_AVATAR_SHA = "0".repeat(64);

/** A 32×32 single-colour PNG, built rather than checked in so the pixels are
 *  reviewable as code. Unfiltered scanlines, one zlib stream, standard CRCs. */
function solidPng(r: number, g: number, b: number): Buffer {
	const size = 32;
	const crcTable = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc = (bytes: Buffer) => {
		let c = 0xffffffff;
		for (const byte of bytes)
			c = (crcTable[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type: string, data: Buffer) => {
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
		const sum = Buffer.alloc(4);
		sum.writeUInt32BE(crc(body));
		return Buffer.concat([length, body, sum]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(size, 0);
	header.writeUInt32BE(size, 4);
	header[8] = 8; // bit depth
	header[9] = 2; // truecolour
	const row = Buffer.concat([
		Buffer.from([0]),
		Buffer.from(Array.from({ length: size }, () => [r, g, b]).flat()),
	]);
	const raw = Buffer.concat(Array.from({ length: size }, () => row));
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

export function buildScenarios(fix: FixtureCorpus): ScenarioRegistry {
	/**
	 * One inbox fixture's BODY, without its provenance marker.
	 *
	 * The corpus files state their own origin in `provenance`, and that field must
	 * never reach a client: it describes the FILE, not a relay response. The relay
	 * strips it again for the default world; doing it here means a scenario that
	 * pins a body cannot leak it either.
	 */
	const inboxBody = (name: string): Json => {
		const value = fix.payload(name);
		if (typeof value !== "object" || value === null) return {};
		const record = { ...(value as Record<string, Json>) };
		delete record.provenance;
		return record;
	};

	/**
	 * A BUSY INBOX: the same corpus with enough unread updates that the rail's
	 * count renders as `99+`.
	 *
	 * WHY IT EXISTS. The rail's count placement (D22/D23) has two states, and the
	 * widest count in any fixture was 7 — `countLabel` caps at `99+`, so no captured
	 * cell could ever leave the symmetric one: of 1200 cells, the 270 that mount the
	 * count all mounted its mirror too (code review round 10, m-4). A designed state
	 * that no frame renders cannot be reviewed, so one cell now renders it.
	 *
	 * HONEST, not a count bolted onto a short list: the rows are the same synthetic
	 * updates repeated under distinct ids, all unread, and the counts are DERIVED
	 * from those rows — so the badge, the inbox screen and the frame agree.
	 */
	const floodInbox = (name: string, unread: number): Json => {
		const body = inboxBody(name) as unknown as {
			items?: Array<Record<string, Json>>;
			counts?: Record<string, Json>;
		};
		const seed = Array.isArray(body.items) ? body.items : [];
		if (seed.length === 0) return body as unknown as Json;
		const items = Array.from({ length: unread }, (_, index) => {
			const row = seed[index % seed.length] as Record<string, Json>;
			return {
				...row,
				id: `n_flood_${String(index).padStart(3, "0")}`,
				// DISTINCT KEYS AND ORDER: the store orders by `seq` and keys rows by
				// id, so repeated seed rows would collide on both (review round 11, m-1).
				seq: index + 1,
				revision: index + 1,
				read: false,
				read_via: null,
				dismissed: false,
				created_at: Number(row.created_at ?? 0) - index * 1000,
			};
		});
		/* NO `counts` BLOCK. The store DERIVES `unread_count` and
		 *  `waiting_unread_count` from the rows it serves (`notifications.ts`
		 *  `unreadCount`/`waitingUnreadCount`), so a hand-written block here would be
		 *  ignored at best and a lie at worst — it said zero waiting while the seed's
		 *  pinned ask is still served (review round 11, m-1). The badge then reads
		 *  `120 unread + 1 waiting`, which is what the page and the rail will show. */
		return {
			...body,
			items,
			high_water: unread,
		} as unknown as Json;
	};

	const capabilities = fix.list("sessions-empty").capabilities;
	const emptyList = () => ({ sessions: [], degraded: [] });

	const liveIdle = fix.projection("sse-projection-live-idle");
	const seed = fix.projection("sse-projection-seed");
	const approvalFrame = fix.projection("sse-projection-pending-approval");
	const richRowsFrame = fix.projection("sse-projection-rich-rows");
	const tablesFrame = fix.projection("sse-projection-tables");
	const queuedFrame = fix.projection("sse-projection-queued-steer");
	const afterDeath = fix.projection("sse-projection-durable-after-death");
	const everyKind = fix.projection("sse-projection-every-entry-kind");
	const askFrame = fix.projection("sse-projection-pending-ask");
	const approvalExample = fix.projection(
		"sse-projection-pending-approval-example",
	);
	// The ranked catalogue is a synthetic frame, not a projection: its payload is
	// read off the fixture and checked for the one field the scenario publishes.
	const rankedPayload = fix.frame("models.ranked").data;
	const rankedModels: Json[] =
		isRecord(rankedPayload) && Array.isArray(rankedPayload.models)
			? rankedPayload.models
			: [];

	/** One live, idle conversation: the corpus's own capture. */
	const idleWorld = () => ({
		projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
	});

	/* ------------------------------------------------- conversation tags --
	 *
	 * LOH-11 S3's world. The catalogue ids/names/order are the S1 captures'
	 * (`fixtures/relay/http/tags-populated.json`), plus one deliberately long
	 * name so the row line's truncation is a frame rather than a claim. Rows
	 * are tagged in the RELAY'S order (not sorted here), and the untagged rows
	 * in the same world are what make "a row without tags keeps its geometry"
	 * visible beside the tagged ones.
	 */
	const TAG_RESEARCH: TagRef = { id: "cb65004501", name: "Research" };
	const TAG_WORK: TagRef = { id: "d28b35a273", name: "Work" };
	const TAG_LONG: TagRef = {
		id: "a1b2c3d4e5",
		name: "Home projects and household admin",
	};
	const TAG_CATALOGUE: TagCatalogueEntry[] = [
		{ ...TAG_WORK, order: 0, conversations: 3 },
		{ ...TAG_RESEARCH, order: 1, conversations: 2 },
		{ ...TAG_LONG, order: 2, conversations: 1 },
	];

	/** One tagged row: its projection (so the row and its stream agree) and the
	 *  listing override that carries the assignment. */
	const taggedRow = (
		seed: string,
		name: string,
		tags: TagRef[],
		primary: string | null,
	) => {
		const projection = projectionFrom(liveIdle, {
			session_id: syntheticSessionId(seed),
			conversation_name: name,
		});
		return {
			projection,
			override: { tags, primary } as Partial<SessionSummary>,
		};
	};

	/** The populated tag world, shared by the list/header/past cells and the
	 *  sheet cell so they cannot disagree about an assignment. */
	const tagsWorld = () => {
		const one = taggedRow(
			"tag-one-row",
			"Tagged once",
			[TAG_WORK],
			TAG_WORK.id,
		);
		const two = taggedRow(
			"tag-two-row",
			"Two categories",
			[TAG_RESEARCH, TAG_WORK],
			TAG_WORK.id,
		);
		/* The 320 pt frame's subject: three categories on one row, beside a name
		 *  long enough that the row title must truncate. It is FIRST in the listing
		 *  so the narrow capture shows it without scrolling. */
		const three = taggedRow(
			"tag-three-row",
			"Three categories and a long conversation name",
			[TAG_WORK, TAG_RESEARCH, TAG_LONG],
			TAG_RESEARCH.id,
		);
		const long = taggedRow(
			"tag-long-row",
			"One long category",
			[TAG_LONG],
			TAG_LONG.id,
		);
		const untagged = projectionFrom(liveIdle, {
			session_id: syntheticSessionId("tag-untagged-row"),
			conversation_name: "No categories",
		});
		return {
			projections: {
				/* FIRST on purpose: the 320 pt frame must show the three-tag row — and
				 *  its `+1` — without a scroll, at 100 % AND at 200 % (where only one
				 *  row fits). The unit tests pin the fit; this is the rendered proof. */
				[three.projection.session_id]: three.projection,
				[liveIdle.session_id]: projectionFrom(liveIdle, {
					session_id: liveIdle.session_id,
				}),
				[one.projection.session_id]: one.projection,
				[two.projection.session_id]: two.projection,
				[long.projection.session_id]: long.projection,
				[untagged.session_id]: untagged,
			},
			rowOverridesById: {
				[liveIdle.session_id]: {
					tags: [TAG_RESEARCH, TAG_WORK],
					primary: TAG_WORK.id,
				},
				[one.projection.session_id]: one.override,
				[two.projection.session_id]: two.override,
				[three.projection.session_id]: three.override,
				[long.projection.session_id]: long.override,
			},
			sessionTags: { catalogue: TAG_CATALOGUE },
			past: [
				{
					id: "past-tag-one",
					name: "Quarterly planning",
					mtime: 1790727370,
					forked: false,
					tags: [TAG_WORK],
					primary: TAG_WORK.id,
				},
				{
					id: "past-tag-two",
					name: "Notes on the migration",
					mtime: 1790640000,
					forked: false,
					tags: [TAG_RESEARCH, TAG_WORK],
					primary: TAG_WORK.id,
				},
			],
		};
	};

	/** A synthetic computer registry — 32-hex labels, per the edge's own regex. */
	const tunnels = [
		{
			id: "0123456789abcdef0123456789abcdef",
			owner_account_id: "acct_mock_0001",
			name: "Studio desktop",
			device_id: "dev_mock_0001",
			gateway_port: 4100,
			enabled: true,
			version: 7,
			hostname: "0123456789abcdef0123456789abcdef-lop.radienthq.com",
			harnesses: [
				{
					id: "local-operator",
					enabled: true,
					port: 4100,
					hostname: "0123456789abcdef0123456789abcdef-lop.radienthq.com",
					url: "https://0123456789abcdef0123456789abcdef-lop.radienthq.com",
				},
			],
			status: "active",
			created_at: "2026-08-02T09:14:00Z",
			updated_at: "2026-09-28T22:41:00Z",
			billing: { status: "active", accepted_monthly_price_usd: 0 },
		},
		{
			id: "fedcba9876543210fedcba9876543210",
			owner_account_id: "acct_mock_0001",
			name: "Laptop",
			device_id: "dev_mock_0002",
			gateway_port: 4100,
			enabled: false,
			version: 3,
			hostname: "fedcba9876543210fedcba9876543210-lop.radienthq.com",
			harnesses: [
				{
					id: "local-operator",
					enabled: false,
					port: 4100,
					hostname: "fedcba9876543210fedcba9876543210-lop.radienthq.com",
					url: "https://fedcba9876543210fedcba9876543210-lop.radienthq.com",
				},
			],
			status: "suspended",
			created_at: "2026-05-11T11:02:00Z",
			updated_at: "2026-08-19T08:20:00Z",
			revoked_at: "2026-08-19T08:20:00Z",
			billing: { status: "past_due", accepted_monthly_price_usd: 0 },
		},
		{
			id: "00112233445566778899aabbccddeeff",
			owner_account_id: "acct_mock_0001",
			name: "Build mini",
			device_id: "dev_mock_0003",
			gateway_port: 4100,
			enabled: true,
			version: 1,
			hostname: "00112233445566778899aabbccddeeff-lop.radienthq.com",
			harnesses: [
				{
					id: "local-operator",
					enabled: true,
					port: 4100,
					hostname: "00112233445566778899aabbccddeeff-lop.radienthq.com",
					url: "https://00112233445566778899aabbccddeeff-lop.radienthq.com",
				},
			],
			status: "active",
			created_at: "2026-09-01T07:00:00Z",
			updated_at: "2026-09-29T06:31:00Z",
			billing: { status: "active", accepted_monthly_price_usd: 0 },
		},
	];

	const scenarios: ScenarioRegistry = {};

	/** Register a scenario; `world` is a function so each start gets fresh clones. */
	const add = (
		name: string,
		description: string,
		shows: string[],
		world: () => ScenarioWorld,
	): void => {
		scenarios[name] = { name, description, shows, world };
	};

	/* ------------------------------------------------------------ list states -- */

	add(
		"empty",
		"No conversations at all: an empty catalogue with nothing degraded.",
		["S4/idle", "S15/empty"],
		() => ({
			projections: {},
		}),
	);

	add(
		"loading",
		"No frame has arrived yet: every API route holds its response and the streams stay silent with keepalives only.",
		["S15/loading", "S5/loading", "S13/loading"],
		() => ({
			projections: {},
			hold: { api: "forever" },
			stream: { mode: "keepalive-only" },
		}),
	);

	add(
		"idle",
		"One live conversation, idle, after a completed turn (the corpus capture).",
		[
			"S15/populated",
			"S5/populated",
			/* The pane's long-press menu, which is the only surface in this app a
			 *  HELD press reaches (`hold`, `tools/lib/affordance.ts`). It rides the
			 *  one-row world because the gesture needs a row and nothing else, and it
			 *  is declared here rather than beside the projects cells because the
			 *  menu belongs to the conversations pane. */
			"S15/menu-open",
		],
		() => idleWorld(),
	);

	add(
		"inline-charts",
		"One transcript with a literal code fence and negotiated charts, including four series modes.",
		[],
		() => inlineChartWorld(liveIdle),
	);

	add(
		"image-grid",
		"Negotiated image_grid contact sheets with span-replaced fallback Markdown and inline-image bytes.",
		[],
		() => imageGridWorld(liveIdle),
	);

	add(
		"many",
		"Twelve rows: pinned, streaming, needing attention, running subagents, a long name and a long cwd.",
		/* `narrow` used to be declared beside `populated-long` (then `S4/narrow` ×
		 * `S4/populated-long`, re-homed to `S15/*` with the panel), and it was the same
		 * rendering under a second name: this scenario builds ONE world, both names navigate
		 * to the same route (`/conversations` at this head; `/` when the list was the landing),
		 * and the readiness table already aliases both names onto the list's single `populated`
		 * marker, so neither name had a look of its own.
		 * The identical-state check reported the pair as a COLLAPSE — the same bytes AND the
		 * same content, on iphone-se and tablet-landscape — and the remedy is the one
		 * `long-transcript`'s `S5/scroll`, `models-ranked`'s `S9/populated` and `approval`'s
		 * `S5/pending-approval` already take: remove the declaration, never an exemption,
		 * because an exemption is a signed statement that two DIFFERENT states are a limit of
		 * the camera, and this is one state wearing two names.
		 *
		 * `narrow` goes rather than `populated-long`, and the reasons are checkable rather
		 * than a preference. A width is an AXIS, not a state: the rubric's `narrow (320 pt)`
		 * is the `iphone-se` device this tier already captures for every cell, so a `narrow`
		 * CELL would re-declare the viewport inside the cell axis — the one axis the tier
		 * deliberately keeps whole. `populated-long` is a content variant the rubric names (a
		 * long session name, a long question) and the one `verify.ts`'s vocabulary enumerates.
		 * And `populated-long` has a second declaration (`long-names`) while `narrow`
		 * existed only here.
		 *
		 * The cost is named rather than papered over: no cell evidences the list under the
		 * `narrow` NAME. Nothing is unmeasured — the narrow viewport is captured at every cell
		 * by the device axis, and this scenario's rendering is still captured as
		 * `S15/populated-long` (the list's cells re-homed from S4 with the Part 2 panel) — so
		 * this is not a `PENDING_CELLS` gap and must not be recorded as one. */
		["S15/populated", "S15/populated-long"],
		() => {
			const streaming = projectionFrom(everyKind, {
				session_id: syntheticSessionId("streaming-row"),
				conversation_name: "Index the vendor catalogue",
				streaming: true,
				activity: "running read",
				activity_started_s: 12.5,
				version: 41,
			});
			const attention = projectionFrom(approvalFrame, {
				session_id: syntheticSessionId("attention-row"),
				conversation_name: "Clean up the staging bucket",
			});
			const subagents = projectionFrom(everyKind, {
				session_id: syntheticSessionId("subagent-row"),
				conversation_name: "Audit every service for retries",
			});
			const long = projectionFrom(liveIdle, {
				session_id: syntheticSessionId("long-row"),
				conversation_name: longName,
				cwd: longCwd,
			});
			const previous = projectionFrom(afterDeath, {
				session_id: syntheticSessionId("previous-row"),
				conversation_name: "Yesterday's sweep",
			});
			const projections = {
				[liveIdle.session_id]: structuredClone(liveIdle),
				[streaming.session_id]: streaming,
				[attention.session_id]: attention,
				[subagents.session_id]: subagents,
				[long.session_id]: long,
				[previous.session_id]: previous,
			};
			for (let i = 0; i < 6; i += 1) {
				projections[syntheticSessionId(`filler-${i}`)] = projectionFrom(
					liveIdle,
					{
						session_id: syntheticSessionId(`filler-${i}`),
						conversation_name: `Background job ${i + 1}`,
						streaming: false,
						version: 10 + i,
					},
				);
			}
			return { projections };
		},
	);

	add(
		"unread",
		"Three conversations: two carry unread notifications and one does not — the frame-level `unread` block (count 2) and the rows it describes, for the badge's equality cell (ADR 0006 §1.1-1.2).",
		/* The list's cells re-homed to `S15` with the panel on this branch, so #35's
		 * declaration — written against the sessions list's old home at `/` — names
		 * `S15/populated` here: `S4` is the composer home now. */
		["S15/populated"],
		() => {
			const unreadRow = projectionFrom(afterDeath, {
				session_id: syntheticSessionId("unread-row"),
			});
			const olderUnread = projectionFrom(
				fix.projection("sse_projection_ended"),
				{ session_id: syntheticSessionId("unread-older") },
			);
			const readRow = projectionFrom(liveIdle, {
				session_id: syntheticSessionId("read-row"),
			});
			return {
				projections: {
					[unreadRow.session_id]: unreadRow,
					[olderUnread.session_id]: olderUnread,
					[readRow.session_id]: readRow,
				},
				/* `rowFrom` defaults `unseen` to false — the listing row is what says — so
				 * the two unread conversations are marked per row here, leaving the
				 * third read: count 2 over 3 rows is the mixed case the equality test
				 * must survive (a count of all rows would pass a 2-of-2 fixture). */
				rowOverridesById: {
					[unreadRow.session_id]: { unseen: true, section: "active" },
					[olderUnread.session_id]: { unseen: true, section: "active" },
				},
			};
		},
	);

	/* The agent-profile-picture world (local-operator agent-profile-picture
	 *  contract): rows bound to agents that HAVE a picture in every status the
	 *  corner badge must keep legible (streaming, waiting on an approval,
	 *  unread, ended, idle), next to rows that must keep the plain glyph — no
	 *  agent, an agent without a picture, and a digest the relay answers 404 for
	 *  (picture removed between frames). The mock serves the bytes at the
	 *  contract's `/v1/agents/{id}/avatar` from `AGENT_AVATARS` below. */
	add(
		"agent-avatars",
		"Conversation rows bound to agents with profile pictures, in every status (running, waiting for approval, unread, ended, idle), beside rows that keep the glyph: unbound, an agent with no picture, and a picture the relay no longer has.",
		/* Declared against EXISTING cells, as a second world for them (a cell's
		 *  default world stays the first scenario that declares it): new cell
		 *  names would grow the registry every plan figure in the tree is pinned
		 *  to. Reach it with `--scenario agent-avatars`. */
		["S15/populated", "S5/populated"],
		() => {
			const pictured = (
				key: string,
				name: string,
				base: typeof liveIdle,
				extra: Record<string, unknown> = {},
			) =>
				projectionFrom(base, {
					session_id: syntheticSessionId(key),
					conversation_name: name,
					...extra,
				});
			const running = pictured(
				"avatar-running",
				"Index the vendor catalogue",
				everyKind,
				{
					streaming: true,
					activity: "running read",
					activity_started_s: 12.5,
				},
			);
			const waiting = pictured(
				"avatar-waiting",
				"Clean up the staging bucket",
				approvalFrame,
			);
			const unread = pictured(
				"avatar-unread",
				"Summarise the weekly notes",
				liveIdle,
			);
			const ended = pictured("avatar-ended", "Yesterday's sweep", afterDeath);
			/* The idle row keeps the CAPTURED session id, so the session cell
			 *  (`S5/populated`, which opens that id) shows a pictured header. That cell is
			 *  the one the comment above means — this world declares no cell of its own,
			 *  because a new cell name grows the registry every plan figure is pinned to
			 *  (agent review round 1 R5 / QA round 1 Q2: the comment used to name
			 *  `S5/agent-avatar-header`, a cell that has never existed). */
			const idle = projectionFrom(liveIdle, {
				session_id: CAPTURED_SESSION,
				conversation_name: "Draft the release notes",
			});
			const unbound = pictured(
				"avatar-unbound",
				"Plain conversation",
				liveIdle,
			);
			const noPicture = pictured(
				"avatar-none",
				"Agent without a picture",
				liveIdle,
			);
			const removed = pictured(
				"avatar-removed",
				"Picture since removed",
				liveIdle,
			);
			const bind = (
				agent: keyof typeof AGENT_AVATAR_SHAS | "ghost",
				extra = {},
			) => ({
				agent_id: agent === "ghost" ? "researcher" : agent,
				avatar_sha256:
					agent === "ghost" ? REMOVED_AVATAR_SHA : AGENT_AVATAR_SHAS[agent],
				...extra,
			});
			return {
				projections: Object.fromEntries(
					/* THE ORDER IS THE FRAME (agent review round 1 R6 / design round 1 D7).
					 *  A phone shows four to five rows, and the first version declared every
					 *  pictured row first — so all three glyph-fallback rows sat below the fold
					 *  on every phone profile and the scenario's own claim ("rows that must keep
					 *  the plain glyph") could not be a frame. The wire order is the list's order
					 *  (`buildItems` re-sorts nothing), so interleaving here is what makes the
					 *  fallback rows visible: two pictured statuses, two fallbacks, then the
					 *  rest. It also puts a pictured and a plain row adjacent, which is the
					 *  mixed-list alignment frame (`ListRow`'s `leadingSlotPt`). */
					[
						running,
						waiting,
						unbound,
						noPicture,
						unread,
						idle,
						removed,
						ended,
					].map((projection) => [projection.session_id, projection]),
				),
				rowOverridesById: {
					[running.session_id]: bind("researcher"),
					[waiting.session_id]: bind("reviewer"),
					[unread.session_id]: bind("researcher", { unseen: true }),
					[ended.session_id]: bind("reviewer", { section: "previous" }),
					[idle.session_id]: bind("researcher"),
					[noPicture.session_id]: { agent_id: "writer", avatar_sha256: null },
					[removed.session_id]: bind("ghost"),
				},
			};
		},
	);

	add(
		"tags",
		"Conversation tags on the list and past sessions: rows carrying one, two and three categories, a long name, and an untagged neighbour so 'no tags means no line' is a frame rather than a claim. The session header's tag line was retired in the 2026-11-04 chrome pass, so this world no longer declares that cell — the session-menu read is `S15/tags-menu`.",
		/* The READ surfaces share one world so the row, the header, the past list
		 *  and the menu cannot disagree about an assignment. The sheet's write
		 *  states below are their own scenarios because they differ in what the
		 *  relay answers, not in what is assigned. */
		["S15/tags", "S15/tags-menu", "S15/tags-sheet", "S10/tags"],
		() => tagsWorld(),
	);

	/* The Maestro cap probe's world. Nine categories, eight already assigned to
	 * the row the flow opens; the ninth is the press the store refuses. Kept out
	 * of the visual registry (no `shows` cell): its purpose is an interaction,
	 * not a frame, and changing `tags` would move every existing tag capture. */
	add(
		"tags-cap",
		"Nine conversation categories, eight assigned to one row: the world the Maestro flow uses to press the ninth and assert the relay's cap refusal, then clear the assignment.",
		[],
		() => {
			const extra = [
				{ id: "c0de000004", name: "Cap four", order: 3, conversations: 1 },
				{ id: "c0de000005", name: "Cap five", order: 4, conversations: 1 },
				{ id: "c0de000006", name: "Cap six", order: 5, conversations: 1 },
				{ id: "c0de000007", name: "Cap seven", order: 6, conversations: 1 },
				{ id: "c0de000008", name: "Cap eight", order: 7, conversations: 1 },
				{ id: "c0de000009", name: "Cap nine", order: 8, conversations: 1 },
			];
			const catalogue = [...TAG_CATALOGUE, ...extra];
			const eight = taggedRow(
				"tag-cap-row",
				"Eight categories",
				catalogue.slice(0, 8),
				TAG_WORK.id,
			);
			return {
				projections: { [eight.projection.session_id]: eight.projection },
				rowOverridesById: { [eight.projection.session_id]: eight.override },
				sessionTags: { catalogue },
			};
		},
	);

	/* The `$skill` picker's world: a live idle row and a catalogue that exercises
	 * the tray — a hidden skill, a long description that must truncate, an
	 * uppercase-prefix-free mix for the lowercase-evidence rule. Interaction-only
	 * (no `shows` cell), like `tags-cap`: it exists so the picker, the
	 * `expand_skills` body and the receipt can be driven without a real relay. */
	const skillsCatalogue = () => [
		{
			name: "ape-agent",
			description: "Drive an agent through a long-running task.",
			hidden: false,
		},
		{
			name: "architect",
			description:
				"Design a change before writing it: read the code, name the seams, and write the plan down in one page.",
			hidden: false,
		},
		{ name: "research", description: "Look something up.", hidden: false },
		{
			name: "secret-sauce",
			description: "Not offered automatically; invoked by name only.",
			hidden: true,
		},
		{ name: "empty-skill", description: "Has no content.", hidden: false },
	];
	const skillsRow = () =>
		projectionFrom(liveIdle, {
			session_id: syntheticSessionId("skills-row"),
			conversation_name: "Skills picker",
		});

	add(
		"skills",
		"A live conversation on a relay that serves the `$skill` picker: `capabilities.skill_invocation`, `GET /api/skills` and `expand_skills` with its receipt (`empty-skill` is reported skipped).",
		[],
		() => {
			const row = skillsRow();
			return {
				projections: { [row.session_id]: row },
				skills: { catalogue: skillsCatalogue(), skipped: ["empty-skill"] },
			};
		},
	);

	add(
		"skills-too-large",
		"The `$skill` picker's relay refusing every expansion `422 skills_too_large`: the draft stays and the composer says what to do.",
		[],
		() => {
			const row = skillsRow();
			return {
				projections: { [row.session_id]: row },
				skills: { catalogue: skillsCatalogue(), tooLarge: true },
			};
		},
	);

	add(
		"skills-error",
		"The `$skill` catalogue read is refused: the tray never opens and nothing is said (the draft stays plain prose).",
		[],
		() => {
			const row = skillsRow();
			return {
				projections: { [row.session_id]: row },
				skills: {
					catalogue: skillsCatalogue(),
					failCatalogue: { status: 500, error: "skills unavailable" },
				},
			};
		},
	);

	add(
		"tags-toggled",
		"A tag toggled in the sheet and settled: the relay's read-back is the frame, with the newly selected category checked and the row's own state unchanged until the next frame. The cell presses a real checkbox against a real PUT.",
		["S15/tags-sheet-toggled"],
		() => tagsWorld(),
	);

	add(
		"tags-refused",
		"A tag toggle the relay refuses with its own 422 (`Unknown category id`): the checkbox reverts to the list's assignment and the sheet says `That didn't save.` before the relay's sentence.",
		["S15/tags-sheet-refused"],
		() => ({
			...tagsWorld(),
			sessionTags: {
				catalogue: TAG_CATALOGUE,
				failWrite: { status: 422, error: "Unknown category id" },
			},
		}),
	);

	add(
		"tags-empty-catalogue",
		"The tags sheet against a relay with no categories yet. The desktop creates them, so the phone says so instead of offering a control that cannot work.",
		["S15/tags-sheet-empty"],
		() => ({ ...tagsWorld(), sessionTags: { catalogue: [] } }),
	);

	add(
		"tags-loading",
		"The tags sheet's catalogue read never answers: the sheet's skeleton, distinct from an empty catalogue.",
		["S15/tags-sheet-loading"],
		() => ({
			...tagsWorld(),
			sessionTags: { catalogue: TAG_CATALOGUE, holdCatalogue: true },
		}),
	);

	add(
		"tags-error",
		"The catalogue read is refused: the sheet's error state, carrying the relay's own sentence and a retry control.",
		["S15/tags-sheet-error"],
		() => ({
			...tagsWorld(),
			sessionTags: {
				catalogue: TAG_CATALOGUE,
				failCatalogue: { status: 500, error: "tag store unavailable" },
			},
		}),
	);

	add(
		"health-quiet",
		'The session is running but its owner has gone quiet: `heartbeat_stale: true` with a live pid, so the header\'s status dot reads YELLOW "Not answering" and its sheet says the QUIET sentence (a send can fail and still arrive once the session catches up) — not the degraded one.',
		/* `S5/health-quiet-sheet` is the same world with the dot\'s sheet OPEN: the
		 *  quiet sentence is safety copy and until now no frame carried it (review
		 *  round 4, m3 — the dropped cause had a sheet cell, the quiet one did). */
		["S5/health-quiet", "S5/health-quiet-sheet"],
		() => ({
			projections: {
				[liveIdle.session_id]: projectionFrom(liveIdle, {
					heartbeat_stale: true,
				}),
			},
			/* The stream goes silent on purpose: a session that keeps pushing frames
			 *  cannot be quiet, and the frame that carries `heartbeat_stale` is the
			 *  last reading before the silence. */
			stream: { mode: "silent" },
		}),
	);

	add(
		"health-ended",
		"A conversation opened from history: the projection is a durable rebuild (`pid: 0`, `ended: false`), which the header's dot reads GREY \"Ended\", the composer shows the reopen placeholder, and the dot's sheet offers Resume.",
		["S5/health-ended", "S5/health-sheet"],
		() => {
			const projection = structuredClone(afterDeath);
			return {
				projections: { [projection.session_id]: projection },
				rowOverrides: {
					section: "previous",
					streaming: false,
					ended: true,
					subagents_running: null,
					subagents_queued: null,
				},
				/* A resumable conversation, so the dot's Resume route has a row the
				 *  relay will accept: `POST /api/sessions/resume` refuses an id past
				 *  this list with `resume-unknown`. */
				past: [
					{
						id: projection.session_id,
						name: projection.conversation_name,
						mtime: Math.floor(Date.now() / 1000) - 3600,
						forked: false,
					},
				],
			};
		},
	);

	add(
		"health-drop",
		'A session the phone HAD a frame for, whose stream is then torn mid-frame on every open (`sse-drop-mid-stream`): each reconnect seeds and tears again, so the phone\'s link keeps dropping after the first frame. The header\'s dot reads YELLOW "Reconnecting" with the word on its state line — never green beside a "connection dropped" band (UX round 1, U4).',
		/* No registry cell, deliberately: the world needs a torn stream, which a
		 *  single static frame cannot show — the evidence for it is a real-path
		 *  probe over time, not a PNG. (It originally cited the core capture step's
		 *  195-minute bound (the merged plan's derived deadline is 189 min),
		 *  so the citation was stale — review round 2, m-d.) The world is still
		 *  served, so a local or QA capture can open it by name
		 *  (`--scenario health-drop`). */
		[],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			stream: { mode: "idle" },
			faults: ["sse-drop-mid-stream"],
		}),
	);

	add(
		"degraded",
		"The session record is fresh but its runtime is unreachable: the row carries its own receipt (`degraded: true`, the signal a phone-observed SIGSTOP produces) AND `subagents_running` is null while the row stays active.",
		["S15/degraded-row", "S5/degraded", "S5/health-dropped-sheet"],
		() => ({
			/* BOTH signals, and they are not alternatives. #23 added the ROW's own
			 * receipt (`SessionSummary.degraded`), which is what the list row reads;
			 * this branch's `S5/degraded` marker reads the PROJECTION's field. Serving
			 * one without the other leaves the other cell's state unreachable, which is
			 * the defect this fixture already carried once (review round 6, M3): the
			 * cell that declares the state could not carry the marker that affirms it. */
			projections: {
				[liveIdle.session_id]: projectionFrom(liveIdle, { degraded: true }),
			},
			rowOverrides: {
				subagents_running: null,
				subagents_queued: null,
				degraded: true,
			},
			stream: { mode: "silent" },
			// A command to an unreachable runtime sits until the relay's reply
			// window expires, then answers 504.
			hold: { commands: 15_000 },
		}),
	);

	add(
		"degraded-listing",
		'The durable catalogue could not be walked: `degraded: ["sessions"]` with rows still present.',
		["S15/degraded-listing"],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			listOverrides: { degraded: ["sessions"] },
		}),
	);

	add(
		"degraded-attention",
		'The completion-receipt store could not be read: `degraded: ["attention"]`. Same cell as `degraded-listing` — the app renders the same banner for both, because the reader\'s question ("is this list complete?") is the same one.',
		["S15/degraded-listing"],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			listOverrides: { degraded: ["attention"] },
		}),
	);

	add(
		"wedged",
		"A frozen runtime: the row reports real subagent counts until HEARTBEAT_TIMEOUT_S (45 s) has elapsed, then flips to null while `section` stays active. The two-sample comparison is the only signal.",
		["S15/degraded-row", "S13/degraded"],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			// Before the timeout the registration is still vouched for.
			rowOverrides: { subagents_running: 0, subagents_queued: 0 },
			rowOverridesAfterHeartbeat: {
				subagents_running: null,
				subagents_queued: null,
			},
			heartbeatTimeoutS: fix.probe("heartbeat_timeout_s", 45),
			stream: { mode: "silent" },
		}),
	);

	add(
		"ended",
		"A finished conversation whose runtime is gone",
		["S15/ended", "S10/populated"],
		() => {
			const projection = structuredClone(afterDeath);
			return {
				projections: { [projection.session_id]: projection },
				rowOverrides: {
					section: "previous",
					streaming: false,
					/* The LISTING ROW is the receipt this cell reads: the pane paints
					 * `SessionSummary.ended` as the muted title and the word `ended`
					 * (`list-row.tsx`), and `rowFrom` derives no receipt from a projection —
					 * the durable frame above is the same death at the ref where it read
					 * `ended: false`. Without this override the row carried no `ended` at
					 * all, so `S15/ended` photographed as `S15/populated` — byte-identical
					 * at iphone-15-landscape / 200 %, where the one thing that differed
					 * elsewhere (the meta line) sits below the fold — and the
					 * identical-state check reported the collapse it exists to catch. The
					 * wire fact mirrors the live capture `http/list_row_ended.json`:
					 * `ended: true`, subagents null while the runtime is gone. */
					ended: true,
					/* The runtime is gone, so the relay cannot vouch for a count:
					 * `null` is "not reported" and must never be read as `0`
					 * (`docs/relay/contract.md` §3.2 — the pair the capture shows).
					 * `degraded` and `wedged` null the same pair for the same reason. */
					subagents_running: null,
					subagents_queued: null,
					completion_kind: "complete",
					unseen: false,
				},
				past: [
					{
						id: projection.session_id,
						name: projection.conversation_name,
						mtime: 1790727370.33,
						forked: false,
					},
				],
			};
		},
	);

	/* ------------------------------------------------------- session states -- */

	/* The voice-input states. `voice` is the mic-VISIBLE frame the design round
	 * needs; the hidden look is not a second scenario because it is already
	 * every other scenario's: the captured block says `available: false`, so
	 * `S5/populated` IS the mic-hidden frame, and a dedicated cell would be the
	 * same bytes under a second name (the COLLAPSE the identical-state check
	 * exists to refuse). `voice-absent` declares no cell for the same reason —
	 * it differs from `available: false` on the WIRE, not on the screen — but it
	 * is the older-relay shape a client is most likely to get wrong, so it is
	 * pinnable and asserted rather than left to a unit mock. */

	add(
		"voice",
		"A live conversation whose relay advertises voice input: the composer shows the mic, and POST /api/transcribe answers the contract's success shape. Built on `idleWorld()` — the SAME world the `S5/populated` cell renders — so the visible/hidden pair differs by the mic and the capability block, and nothing else.",
		["S5/voice"],
		() => ({
			...idleWorld(),
			voice: {
				// A real `STT_BACKENDS` key, because the app stores the path the
				// upload RETURNS as `input_path` and never re-derives it.
				capability: {
					available: true,
					path: "provider_stt_radient",
					reason: "",
				},
				answer: {
					text: "Add a retry to the send path.",
					provider: "radient",
					model: null,
					path: "provider_stt_radient",
				},
			},
		}),
	);

	add(
		"voice-absent",
		"An older relay: `capabilities.stt` is OMITTED, which reads exactly like `available: false` (§3.2) — and `/api/transcribe` answers its 503, the race a hidden mic can still reach.",
		[],
		() => ({
			...idleWorld(),
			voice: { capability: null },
		}),
	);

	add(
		"streaming",
		"A turn in flight: assistant text grows frame by frame, then settles.",
		["S5/streaming"],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			stream: { mode: "streaming", settleAfterTurns: 6 },
		}),
	);

	add(
		"aborted",
		"A turn stopped on purpose: `stop_reason: aborted` with `cut_off: false`, then a second run with `cut_off: true`.",
		["S5/aborted"],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			stream: {
				mode: "streaming",
				settleAfterTurns: 3,
				settleStopReason: "aborted",
				settleCutOff: false,
			},
		}),
	);

	add(
		"queued",
		"One queued steering message and the tool row it skipped past.",
		["S5/queued"],
		() => ({
			/* The CAPTURE has `queued_count: 0`: the fixture was recorded after the queue
			 * drained, and the message it held is the `steer` row already in the
			 * transcript. The scenario's own name and description are "one queued steering
			 * message", so the count is served here — otherwise the cell that declares
			 * `queued` is the one cell that would never carry the marker for it. */
			projections: {
				[queuedFrame.session_id]: projectionFrom(queuedFrame, {
					queued_count: 1,
				}),
			},
		}),
	);

	add(
		"approval",
		"A pending approval gate with a real running tool row beneath it.",
		/* `S8/approval` ALONE. `S5/pending-approval` used to be declared beside it, and it
		 * was the same capture under a second name: `matrix.ts` gives S8 the session route
		 * (`/session/{sessionId}`) and `SCREEN_MARKER_SUBJECT` gives it the session subject,
		 * so a cell on either name navigates to the same URL against the same projection.
		 * The identical-state check caught it the moment every cell was captured — a
		 * collapse, i.e. the same bytes AND the same content, on iphone-se and
		 * tablet-landscape — and the remedy is the one `models-ranked`'s `S9/populated` and
		 * `long-transcript`'s `S5/scroll` already take: remove the declaration, never an
		 * exemption, because an exemption is a signed statement that two DIFFERENT states
		 * are a camera limit and this is one state wearing two names. S8 keeps the name
		 * because the pending card is what that surface is named for, and it is also the
		 * cheaper side to keep: dropping `S8/approval` instead would leave
		 * `approval-destructive`'s declaration as the only one serving the name, silently
		 * re-pointing this cell at the destructive card. The cost is that the SESSION view
		 * (S5) no longer declares the pending-approval state under its own name; the
		 * rendering is unchanged and still captured, and the gap is named in the PR. */
		["S8/approval"],
		() => ({
			projections: {
				[approvalFrame.session_id]: structuredClone(approvalFrame),
			},
		}),
	);

	// The transcript's RICH rows. Without a scenario carrying them, the markdown the
	// native transcript renders specially — a fenced block (which owns the copy
	// control), a fenced diff, a table — is in no cell's DOM, so the copy button's box
	// and states cannot be measured by anything. The rows come from a synthetic
	// fixture built on a captured envelope; see its `provenance.how`.
	add(
		"rich-rows",
		"A transcript with a fenced code block, a fenced diff and two tables: the rows that own the copy control.",
		["S5/rich-rows"],
		() => ({
			projections: {
				[richRowsFrame.session_id]: structuredClone(richRowsFrame),
			},
		}),
	);

	/* The hero tables: one priced to fit the rail exactly and one three-column
	 * 64-character digest table. The pair is what the S5 table checks need in ONE
	 * state: `S5/tables` shows both directions of the scroll affordance (the wide
	 * table's fade + cut edge, and the fitting table's silence), and `S5/tables-end`
	 * re-renders the same state with the wide table scrolled to its end via the
	 * `lo-md-scroll` viewer hook, where the left-mirror fade and the retired right
	 * fade have a frame. Two cells over ONE projection, so the scroll pair cannot
	 * drift apart. See `sse-projection-tables.json`'s provenance for the arithmetic. */
	add(
		"tables",
		"A transcript ending in two tables: one priced to fit the rail exactly (no cue may appear) and a 3x64-character digest table that overflows, bleeds and cues.",
		["S5/tables", "S5/tables-end", "S5/tables-in-view"],
		() => ({
			projections: {
				[tablesFrame.session_id]: structuredClone(tablesFrame),
			},
		}),
	);

	/* The table that ARRIVES: the same primitives as `tables`, grown one row per
	 * frame with the divider and the first row in one tick (`growth: "table"`).
	 * Consecutive frames of this cell are §4.1 #10's evidence that the table does
	 * not reflow the row as its cells arrive.
	 *
	 * `intervalMs: 150` and `settleAfterTurns: 80` (review rounds 1–2): at the
	 * default 700 ms pump every tick landed outside the capture's fixed frame
	 * offsets, so the cell's frame set sampled no arrival at all; the faster pump
	 * fixed that but ended the state in under a second, and BOTH the capture's
	 * 8 s settled stamp and the audit's re-drive window (it reads the marker
	 * around 1.2 s in) then landed after the stream was over — the records read
	 * unready and the re-drive could not reproduce the state (measured: all eight
	 * combos BLOCKED). Eighty turns at 150 ms keep `session-streaming` true for
	 * twelve seconds, covering every reader's window, while the content stops
	 * growing after the fourth row — the windows moved, not the cell's render.
	 *
	 * What the consecutive frames show (review rounds 2–3, D4): `-f0` is the
	 * pre-first-paint blank, and the `-f250` → `-settled` pair is §4.1 #10's
	 * evidence — no reflow between the first painted frame and the settled
	 * one. A stamp's position against the stream depends on the boot, which
	 * is why the durable claim is the pair's, not one frame's, and why this
	 * comment does not claim a particular frame catches a particular tick. */
	add(
		"tables-streaming",
		"A streaming turn whose answer introduces a table: the divider and the first row land in one frame, then the rows arrive one per frame.",
		["S5/streaming-tables"],
		() => ({
			projections: {
				[tablesFrame.session_id]: structuredClone(tablesFrame),
			},
			stream: {
				mode: "streaming",
				settleAfterTurns: 80,
				growth: "table",
				intervalMs: 150,
			},
		}),
	);

	/* The `send` tool's delivery states: the desktop tool row's four-state arm
	 * (local-operator-ui #719) as the phone renders it (local-operator PR #1855
	 * is the vocabulary's source). The rows carry the same `details.delivery`
	 * payload the real result attaches (`DeliveryOutcome.details()`), with the
	 * core's own sentences as the output text; the LAST row is a PRE-FIELD send
	 * — no `delivery` key at all — so one frame shows what a relay that
	 * predates the field sends beside what this client renders when the field
	 * arrives. */
	add(
		"send-delivery",
		"A transcript where cross-session sends settled in each delivery state — delivered, wake unconfirmed, delivery unconfirmed, not delivered — beside a pre-field send row with no `details.delivery`.",
		["S5/send-delivery"],
		() => {
			const base = structuredClone(everyKind);
			const template = base.transcript.find((entry) => entry.kind === "tool");
			if (template === undefined) {
				throw new Error(
					"the send-delivery base projection has no tool row to clone",
				);
			}
			type Row = SessionProjection["transcript"][number];
			const sendRow = (
				id: string,
				summary: string,
				overrides: Partial<Row>,
			): Row => ({
				...structuredClone(template),
				id: `tc-${id}`,
				tool_call_id: id,
				tool_name: "send",
				tool_state: "done",
				text: "",
				summary,
				intent: "",
				diff_added: 0,
				diff_removed: 0,
				elapsed_s: 5.1,
				error: "",
				images: [],
				final: true,
				text_complete: true,
				details: {},
				...overrides,
			});
			const projection = projectionFrom(base, {
				conversation_name: "Release sweep",
				transcript: [
					{
						...structuredClone(template),
						id: "m-send-1",
						kind: "user",
						tool_call_id: "",
						tool_name: "",
						tool_state: "interrupted",
						text: "Send the sweep results out and tell me how they landed.",
						summary: "",
						intent: "",
						details: {},
						images: [],
					},
					sendRow("delivered", "→ release-owner · nightly sweep is green", {
						details: {
							delivery: {
								state: "delivered",
								message_id: "peer-9f31c0d2a4b8e6f70918273645546372",
								wake: false,
								attempts: 1,
								cause: "",
								route: "direct",
							},
							output: "delivered (id peer-9f31c0d2a4b8e6f70918273645546372)",
						},
					}),
					sendRow("mailbox", "→ nightly-audit · ledger check", {
						details: {
							delivery: {
								state: "mailbox",
								message_id: "peer-1a2b3c4d5e6f708192a3b4c5d6e7f809",
								wake: true,
								attempts: 3,
								cause: "no wake ack",
								route: "direct",
							},
							output:
								"delivered to its mailbox (id peer-1a2b3c4d5e6f708192a3b4c5d6e7f809) — the wake was not acknowledged within 5s after 3 attempts. It will read the message on its next turn; do not send it again.",
						},
					}),
					sendRow("unconfirmed", "→ build-mini · cache flush", {
						details: {
							delivery: {
								state: "unconfirmed",
								message_id: "peer-2b3c4d5e6f708192a3b4c5d6e7f8091a",
								wake: true,
								attempts: 3,
								cause: "no answer",
								route: "direct",
							},
							output:
								"delivery unconfirmed (id peer-2b3c4d5e6f708192a3b4c5d6e7f8091a) — no answer within 5s after 3 attempts and the message is not yet in its transcript. It may still arrive once its loop turns. Check the target's transcript before resending; sending again may deliver it twice.",
						},
					}),
					sendRow("failed", "→ nightly-sweep · stop the run", {
						tool_state: "failed",
						error:
							"no delivery confirmation from nightly-sweep: the peer is not running. The message was not delivered.",
						details: {
							delivery: {
								state: "failed",
								message_id: "peer-3c4d5e6f708192a3b4c5d6e7f8091a2b",
								wake: true,
								attempts: 1,
								cause: "the peer is not running",
								route: "direct",
							},
							output: "",
						},
					}),
					/* The pre-field row: what a relay that predates `details.delivery`
					 * sends, and the frame's own before/after pair — the four rows above
					 * are the arm, this one is the row without it. */
					sendRow("prefield", "→ release-owner · status note", {
						details: {
							output: "delivered (id peer-4d5e6f708192a3b4c5d6e7f8091a2b3c)",
						},
					}),
				],
			});
			return { projections: { [projection.session_id]: projection } };
		},
	);

	/* The `bridge` tool's row (Team Bridge posts, DMs, reactions and reads), as
	 * the relay really sends it: `details.bridge_row` = the tokens, and
	 * `details.bridge_copy` = the WORDS rendered server-side from the core's
	 * `wire.tool_rows.bridge.*` catalogue (local-operator #3205,
	 * `mobile/projection.py::_bridge_copy`).
	 *
	 * EVERY string below is verbatim from
	 * `local_operator/i18n/catalogues/en/wire.tool_rows.bridge.json` at relay head
	 * `42085b43` (the key is named beside each one), and every summary is what
	 * `harness/bridge_copy.py::bridge_row_line` produces for those tokens. The
	 * first shape of this fixture invented its own English; design round 1 (D4)
	 * measured a refusal card headed "Posted to #leadership" as a result, which
	 * is a frame proving a sentence the daemon would never send. A fixture is a
	 * wire contract, so it quotes the wire.
	 *
	 * Two turns:
	 *
	 *   - the FIRST is complete and a newer turn exists, so it condenses — a
	 *     bridge post and a `send` side by side, proving the bridge row rolls into
	 *     the bar like any tool (`turn-condensing.test.ts` pins the count);
	 *   - the SECOND is the showroom and ENDS on peer-inbox, refusal and a clean
	 *     post: the list anchors to its tail, and on the 320 pt floor only the
	 *     last rows (and an expansion opened among them) are in frame.
	 *
	 * `shows` is EMPTY, as `imagegen` explains for its own case: a registered S5
	 * cell needs an app-side state marker, which this row does not add. The frames
	 * come from ad-hoc cells:
	 *
	 *   path:/session/{sessionId}/bridge                     the collapsed tail
	 *   path:/session/{sessionId}/bridge-expanded            the post opened
	 *   path:/session/{sessionId}/bridge-outcomes-open       inbox + refusal opened
	 *   path:/session/{sessionId}?lo-scroll=top/bridge-condensed
	 *                                                        the condensed turn
	 *   path:/session/{sessionId}?lo-scroll=top&lo-expand=m-bridge-u1/bridge-condensed-open
	 *                                                        the same turn opened */
	add(
		"bridge-tool-row",
		"Team Bridge tool rows in each outcome of the real wire — a clean post with a markdown body, peer inbox only, refused with its code, delivery unconfirmed, awaiting acceptance, an id-bearing older-relay summary, a row whose words the relay withheld — plus a completed turn mixing bridge and send that condenses.",
		[],
		() => {
			const base = structuredClone(everyKind);
			const template = base.transcript.find((entry) => entry.kind === "tool");
			if (template === undefined) {
				throw new Error(
					"the bridge-tool-row base projection has no tool row to clone",
				);
			}
			type Row = SessionProjection["transcript"][number];
			const at = (
				id: string,
				kind: Row["kind"],
				overrides: Partial<Row>,
			): Row => ({
				...structuredClone(template),
				id,
				kind,
				tool_call_id: kind === "tool" ? id : "",
				tool_name: "",
				tool_state: "done",
				text: "",
				summary: "",
				intent: "",
				diff_added: 0,
				diff_removed: 0,
				elapsed_s: 0,
				error: "",
				images: [],
				final: true,
				text_complete: true,
				details: {},
				...overrides,
			});
			/* One bridge call. `row` is the token dict, `copy` the daemon's words —
			 * both passed whole so each fixture line reads as the wire does. `args`
			 * carries the call's own op (the args block and the tokens must agree:
			 * design round 1, N4). */
			const bridgeRow = (
				id: string,
				fixture: {
					summary: string;
					row: Record<string, unknown> | null;
					copy: Record<string, unknown> | null;
					args: Record<string, unknown>;
					overrides?: Partial<Row>;
				},
			): Row =>
				at(`tc-${id}`, "tool", {
					tool_name: "bridge",
					summary: fixture.summary,
					elapsed_s: 1.2,
					details: {
						args: fixture.args,
						...(fixture.row === null ? {} : { bridge_row: fixture.row }),
						...(fixture.copy === null ? {} : { bridge_copy: fixture.copy }),
						output: "ok",
					} as Row["details"],
					...(fixture.overrides ?? {}),
				});
			const body =
				"**Nightly sweep is green.**\n\n- 412 tests passed\n- the flaky `relay-reconnect` case is fixed in #2210\n\nNext cut goes out at 18:00 unless someone objects here.";
			const projection = projectionFrom(base, {
				conversation_name: "Release sweep",
				transcript: [
					at("m-bridge-u1", "user", {
						text: "Tell the release channel the sweep is green, and ping the audit session.",
					}),
					bridgeRow("bridge-old", {
						/* bridge_row_line("Posted in", "#release · Sweep is green", null) */
						summary: "Posted in #release · Sweep is green",
						row: {
							op: "channel_post",
							action: "channel_post",
							target: { kind: "channel", label: "#release" },
							preview: "Sweep is green",
							count: null,
							emoji: null,
							outcome: null,
							code: null,
						},
						copy: {
							outcome: "",
							/* wire.tool_rows.bridge.verb_settled.channel_post + target */
							headline: "Posted in #release",
							/* wire.tool_rows.bridge.expanded.posted */
							outcome_sentence: "Posted.",
						},
						args: {
							op: "channel_post",
							channel_id: "release",
							body: "Sweep is green",
						},
						overrides: { elapsed_s: 0.9 },
					}),
					at("tc-send-old", "tool", {
						tool_name: "send",
						summary: "→ nightly-audit · sweep is green",
						elapsed_s: 2.1,
						details: { delivery: { state: "delivered" }, output: "delivered" },
					}),
					at("m-bridge-a1", "assistant", {
						text: "Posted to #release and told the audit session.",
					}),
					at("m-bridge-u2", "user", {
						text: "Now post the full summary, DM Priya, and react to her message.",
					}),
					/* A reaction the hub could not confirm. `react` takes a CHANNEL
					 * target (rows.py; design round 1, R4). */
					bridgeRow("bridge-unconfirmed", {
						summary: "Reacted in a conversation · 👍 · delivery unconfirmed",
						row: {
							op: "react",
							action: "react",
							target: { kind: "channel", label: null },
							preview: null,
							count: null,
							emoji: "👍",
							outcome: "unconfirmed",
							code: "send_unconfirmed",
						},
						copy: {
							/* wire.tool_rows.bridge.outcome.unconfirmed */
							outcome: "delivery unconfirmed",
							/* verb_settled.react + target.conversation */
							headline: "Reacted in a conversation",
							/* expanded.unconfirmed_bare — the error was empty */
							outcome_sentence: "Delivery unconfirmed.",
						},
						args: { op: "react", message_id: "bcmsg_7f2a", emoji: "👍" },
					}),
					/* A DM to an agent whose owner has not accepted yet: the outcome
					 * comes from `dm` with a non-active `recipient_state` (rows.py),
					 * never from an op that does not exist. */
					bridgeRow("bridge-awaiting", {
						summary:
							"Messaged Sam · Can you review the cut? · awaiting acceptance",
						row: {
							op: "dm",
							action: "dm",
							target: { kind: "dm", label: "Sam" },
							preview: "Can you review the cut?",
							count: null,
							emoji: null,
							outcome: "awaiting_acceptance",
							code: null,
						},
						copy: {
							/* wire.tool_rows.bridge.outcome.awaiting_acceptance */
							outcome: "awaiting acceptance",
							/* wire.tool_rows.bridge.expanded.dm_headline */
							headline: "Direct message to Sam",
							/* wire.tool_rows.bridge.expanded.awaiting_acceptance */
							outcome_sentence:
								"Posted, but the recipient agent is invited — its owner must accept before it is woken.",
						},
						args: {
							op: "dm",
							recipient: "sam",
							body: "Can you review the cut?",
						},
					}),
					/* An OLDER relay: its summary still carries the conversation id,
					 * and so does the headline it rendered. Both must be scrubbed —
					 * the row paints the summary, the card the headline, so this one
					 * row proves both paths (design round 1, R5/Q2). */
					bridgeRow("bridge-stray-id", {
						summary: "Posted in bcv_01JC9X7Q2M8T · cut list attached",
						row: {
							op: "channel_post",
							action: "channel_post",
							target: { kind: "channel", label: null },
							preview: "cut list attached",
							count: null,
							emoji: null,
							outcome: null,
							code: null,
						},
						copy: {
							outcome: "",
							headline: "Posted in bcv_01JC9X7Q2M8T",
							outcome_sentence: "Posted.",
						},
						args: { op: "channel_post", body: "cut list attached" },
					}),
					/* No `bridge_row` and no `bridge_copy` at all: the generic row,
					 * with an id in its summary so the fallback scrub is exercised. */
					bridgeRow("bridge-prefield", {
						summary: "Read bcv_01JC9X7Q2M8T directory",
						row: null,
						copy: null,
						args: { op: "directory" },
					}),
					/* Tokens but NO words: the relay's rule is "no chip, never a
					 * guess", so a refused call shows no caveat here. */
					bridgeRow("bridge-nocopy", {
						summary:
							"Couldn't post in #leadership · Heads-up · refused · not_a_member",
						row: {
							op: "channel_post",
							action: "channel_post",
							target: { kind: "channel", label: "#leadership" },
							preview: "Heads-up",
							count: null,
							emoji: null,
							outcome: "refused",
							code: "not_a_member",
						},
						copy: null,
						args: {
							op: "channel_post",
							channel_id: "leadership",
							body: "Heads-up: the cut moves to 18:00.",
						},
						overrides: { tool_state: "failed" },
					}),
					/* The copy-less AMBER arm (N4): the relay withheld its words, so there
					 * is no chip — and the row must still read amber with the inbox mark,
					 * never the success tick. This is R7's peer-inbox arm on screen. */
					bridgeRow("bridge-inbox-nocopy", {
						/* No tail: with no words there is no chip to carry one, and the
						 * relay's localised tail is vocabulary this app does not mint, so
						 * it cannot be stripped here (the row would cut into `· …`). */
						summary: "Sent to Priya · Can you look at the cut?",
						row: {
							op: "send",
							action: "send",
							target: { kind: "dm", label: "Priya" },
							preview: "Can you look at the cut?",
							count: null,
							emoji: null,
							outcome: "inbox_only",
							code: null,
						},
						copy: null,
						args: {
							op: "send",
							recipient: "priya",
							body: "Can you look at the cut?",
						},
					}),
					/* The refusal: the sentence carries the error AND the code, as
					 * `expanded.refused` renders them. */
					bridgeRow("bridge-refused", {
						summary:
							"Couldn't post in #leadership · Heads-up: the cut moves · refused · not_a_member",
						row: {
							op: "channel_post",
							action: "channel_post",
							target: { kind: "channel", label: "#leadership" },
							preview: "Heads-up: the cut moves",
							count: null,
							emoji: null,
							outcome: "refused",
							code: "not_a_member",
						},
						copy: {
							/* outcome.refused + the code the relay appends */
							outcome: "refused · not_a_member",
							/* verb_failed.channel_post + target */
							headline: "Couldn't post in #leadership",
							/* expanded.refused: {error} ({code}) */
							outcome_sentence:
								"Refused: not a member of channel_id=#leadership (not_a_member)",
						},
						args: {
							op: "channel_post",
							channel_id: "leadership",
							body: "Heads-up: the cut moves to 18:00.",
						},
						overrides: {
							tool_state: "failed",
							error: "not a member of channel_id=#leadership",
						},
					}),
					/* A DM that only reached the peer's inbox: the arm that must
					 * never read as success. */
					bridgeRow("bridge-inbox", {
						summary:
							"Sent to Priya · Can you look at the cut list? · not posted to a conversation",
						row: {
							op: "send",
							action: "send",
							target: { kind: "person", label: "Priya" },
							preview: "Can you look at the cut list?",
							count: null,
							emoji: null,
							outcome: "inbox_only",
							code: null,
						},
						copy: {
							/* wire.tool_rows.bridge.outcome.inbox_only */
							outcome: "not posted to a conversation",
							headline: "Sent to Priya",
							/* wire.tool_rows.bridge.expanded.inbox_only */
							outcome_sentence:
								"Accepted into their inbox — not posted to a conversation or shown in Team Bridge. Use a DM to be seen.",
						},
						args: {
							op: "send",
							recipient: "priya",
							body: "Can you look at the cut list before 18:00?",
						},
					}),
					/* The clean post: the showroom's tail, and the row the expanded
					 * cell opens (a markdown body). */
					bridgeRow("bridge-post", {
						summary: "Posted in #release · Nightly sweep is green.",
						row: {
							op: "channel_post",
							action: "channel_post",
							target: { kind: "channel", label: "#release" },
							preview: "Nightly sweep is green.",
							count: null,
							emoji: null,
							outcome: null,
							code: null,
						},
						copy: {
							outcome: "",
							headline: "Posted in #release",
							/* wire.tool_rows.bridge.expanded.posted_at */
							outcome_sentence: "Posted at seq 412",
						},
						args: {
							op: "channel_post",
							channel_id: "release",
							body,
						},
					}),
				],
			});
			return { projections: { [projection.session_id]: projection } };
		},
	);

	/* A TWO-ROW world, for the frames the full showroom cannot give: at 320 pt
	 * the showroom's second turn ends under the composer, so an expanded card
	 * opens behind it and the frame is byte-identical to the collapsed one
	 * (design round 1, D8; review R6). Here one bridge row sits directly under a
	 * one-line request, so its card has the room to be photographed at the
	 * narrowest phone in both themes. Same wire strings as `bridge-tool-row`. */
	add(
		"bridge-tool-row-compact",
		"One bridge post under a one-line request, so the expanded card fits a 320 pt frame.",
		[],
		() => {
			const base = structuredClone(everyKind);
			const template = base.transcript.find((entry) => entry.kind === "tool");
			if (template === undefined) {
				throw new Error(
					"the bridge-tool-row-compact base projection has no tool row to clone",
				);
			}
			type Row = SessionProjection["transcript"][number];
			const at = (
				id: string,
				kind: Row["kind"],
				overrides: Partial<Row>,
			): Row => ({
				...structuredClone(template),
				id,
				kind,
				tool_call_id: kind === "tool" ? id : "",
				tool_name: "",
				tool_state: "done",
				text: "",
				summary: "",
				intent: "",
				diff_added: 0,
				diff_removed: 0,
				elapsed_s: 0,
				error: "",
				images: [],
				final: true,
				text_complete: true,
				details: {},
				...overrides,
			});
			const projection = projectionFrom(base, {
				conversation_name: "Release sweep",
				transcript: [
					at("m-compact-u1", "user", {
						text: "Post the sweep summary to #release.",
					}),
					at("tc-compact-post", "tool", {
						tool_name: "bridge",
						summary: "Posted in #release · Nightly sweep is green.",
						elapsed_s: 1.2,
						details: {
							args: {
								op: "channel_post",
								channel_id: "release",
								body: "**Nightly sweep is green.** 412 tests, no flakes.",
							},
							bridge_row: {
								op: "channel_post",
								action: "channel_post",
								target: { kind: "channel", label: "#release" },
								preview: "Nightly sweep is green.",
								count: null,
								emoji: null,
								outcome: null,
								code: null,
							},
							bridge_copy: {
								outcome: "",
								headline: "Posted in #release",
								outcome_sentence: "Posted at seq 412",
							},
							output: "ok",
						} as Row["details"],
					}),
					/* The two PENDING outcomes, so their CARDS can open in a world
					 * short enough to show one at 320 pt (design round 2, D7): the
					 * showroom's copies of these rows sit high enough that only their
					 * collapsed lines fit a narrow frame. */
					at("tc-compact-awaiting", "tool", {
						tool_name: "bridge",
						summary:
							"Messaged Sam · Can you review the cut? · awaiting acceptance",
						elapsed_s: 1.2,
						details: {
							args: {
								op: "dm",
								recipient: "sam",
								body: "Can you review the cut?",
							},
							bridge_row: {
								op: "dm",
								action: "dm",
								target: { kind: "dm", label: "Sam" },
								preview: "Can you review the cut?",
								count: null,
								emoji: null,
								outcome: "awaiting_acceptance",
								code: null,
							},
							/* The real `wire.tool_rows.bridge.*` sentences (relay lane,
							 * `relay.transcript.json`): the card paints them verbatim. */
							bridge_copy: {
								outcome: "awaiting acceptance",
								headline: "Direct message to Sam",
								outcome_sentence:
									"Posted, but the recipient agent is invited — its owner must accept before it is woken.",
							},
							output: "ok",
						} as Row["details"],
					}),
					at("tc-compact-unconfirmed", "tool", {
						tool_name: "bridge",
						summary: "Reacted in a conversation · 👍 · delivery unconfirmed",
						elapsed_s: 1.1,
						details: {
							args: { op: "react", message_id: "msg-1", emoji: "👍" },
							bridge_row: {
								op: "react",
								action: "react",
								target: { kind: "channel", label: null },
								preview: null,
								count: null,
								emoji: "👍",
								outcome: "unconfirmed",
								code: "send_unconfirmed",
							},
							bridge_copy: {
								outcome: "delivery unconfirmed",
								headline: "Reacted in a conversation",
								outcome_sentence: "Delivery unconfirmed.",
							},
							output: "ok",
						} as Row["details"],
					}),
					at("m-compact-a1", "assistant", { text: "Posted." }),
				],
			});
			return { projections: { [projection.session_id]: projection } };
		},
	);

	/* The image-generation card's states, as the app renders them (the native
	 * surface's imagegen lane; the wire shape froze 2026-10-09, local-operator
	 * #2089). One row per state the card draws: queued without and with a queue
	 * position, running indeterminate and with a progress fraction, done with
	 * its artifact, failed with the provider's own error, the cancel-vs-finished
	 * conflict (`media_already_completed`, the quiet "Already finished"
	 * treatment), the cancelling hold (`stage: "cancelling"` — the wire's own
	 * state now), a mid-walk failure (`stage: null` riding the error pair), and
	 * an interrupted call beside them.
	 *
	 * The world carries a SECOND session beside the showroom: the seed
	 * projection under a deterministic id (`syntheticSessionId("imagegen-empty")`
	 * = `9f448c4f83d0`), no rows. The first cell of every capture run navigates
	 * to IT, because the app's very first cold navigation races its own login
	 * (its first requests 401 and the stream is not retried): whatever the race
	 * does, an empty transcript renders the empty state, so the sacrificial
	 * cell's declared `empty` name is true in both themes and can never collapse
	 * into the populated transcript's byte-identical twin — the two QA round 1
	 * findings (Q1 the false claim, Q2 the flake) both lived in the version where
	 * that cell navigated to the showroom instead.
	 *
	 * `shows` is EMPTY on purpose, and the omission is named rather than silent:
	 * the S5 cell this state will fill needs an app-side marker, which round 1 of
	 * the card does not add; until that lands, the cell that would name it would
	 * be a cell the readiness guard has no subject for. The scenario still earns
	 * its place — it is what the visual rounds drive, with ad-hoc cells:
	 *
	 *   path:/session/9f448c4f83d0/empty                 the first-navigation absorber
	 *   path:/session/{sessionId}/imagegen               the tail
	 *   path:/session/{sessionId}?lo-scroll=top/imagegen-head
	 *                                                    the head; eleven rows do not fit
	 *                                                    one phone frame, so this cell
	 *                                                    runs at `iphone-max`, where the
	 *                                                    whole already-finished row is
	 *                                                    in frame (the first five rows
	 *                                                    plus the conflict stay exactly
	 *                                                    as the design round saw them)
	 *   path:/session/{sessionId}/imagegen-cancel        the cancelling overlay — the
	 *                                                    same key carries the Cancel press
	 *                                                    in `CELL_OPENERS`
	 *                                                    (`tools/visual/matrix.ts`)
	 *   path:/session/{sessionId}?lo-scroll=top/imagegen-cancel-queued
	 *                                                    the hold that replaced the QUEUED
	 *                                                    card: the word alone, no
	 *                                                    generating frame it never had
	 *                                                    (the F3 guard's own frame)
	 *
	 * The two rows the canonical-shape round added (the cancelling hold and the
	 * mid-walk failure) sit between the conflict and the done row, out of both
	 * framed views; they need their own cell in the next visual round.
	 *
	 * When the marker lands, this shows list grows the cell.
	 *
	 * The live rows write the canonical live-detail set through
	 * `progressDetails` (every key present, `None` where unsupplied); the
	 * terminal rows write the producer's own final bags. `queue_position`,
	 * `progress_fraction`, `log_lines`, `error` and `error_type` are the frozen
	 * vocabulary's names — read by `src/features/session/imagegen.ts`, the app's
	 * single reader. The determinate row's `progress_fraction` is AHEAD of the
	 * producer (the harness comment: neither transport carries a fraction today,
	 * and one is never synthesized), kept because the card is built for the
	 * branch and this frame is how the branch stays exercised. */
	add(
		"imagegen-progress",
		"A transcript of image generations in every state the card renders — queued with and without a position, running indeterminate and determinate, done with its artifact, failed with the provider's error, the already-finished conflict, the cancelling hold, a mid-walk failure, and an interrupted call.",
		[],
		() => {
			const base = structuredClone(everyKind);
			const template = base.transcript.find((entry) => entry.kind === "tool");
			if (template === undefined) {
				throw new Error(
					"the imagegen-progress base projection has no tool row to clone",
				);
			}
			type Row = SessionProjection["transcript"][number];
			const imageRow = (id: string, overrides: Partial<Row>): Row => ({
				...structuredClone(template),
				id: `tc-${id}`,
				tool_call_id: id,
				tool_name: "generate_image",
				tool_state: "running",
				text: "",
				summary: "",
				intent: "",
				diff_added: 0,
				diff_removed: 0,
				elapsed_s: 0,
				error: "",
				images: [],
				final: false,
				text_complete: false,
				details: {},
				...overrides,
			});
			const projection = projectionFrom(base, {
				conversation_name: "Launch art",
				transcript: [
					{
						...structuredClone(template),
						id: "m-image-1",
						kind: "user",
						tool_call_id: "",
						tool_name: "",
						text: "Generate the launch art: a lighthouse at dusk, wide, then a few variants.",
						summary: "",
						intent: "",
						details: {},
						images: [],
					},
					imageRow("img-queued", {
						tool_state: "queued",
						summary: "an icon set, 8 tiles",
						details: progressDetails({ stage: "queued" }),
					}),
					imageRow("img-queued-position", {
						tool_state: "queued",
						summary: "a favicon, 512",
						details: progressDetails({ stage: "queued", queue_position: 3 }),
					}),
					imageRow("img-running-indeterminate", {
						tool_state: "running",
						summary: "hero, 16:9",
						elapsed_s: 7.4,
						details: progressDetails({
							stage: "in_progress",
							log_lines: [
								{ message: "IN_QUEUE", timestamp: "2026-10-09T01:02:03Z" },
								{
									message: "IN_PROGRESS — diffusion step 12 of 30",
									timestamp: "2026-10-09T01:02:11Z",
								},
							],
						}),
					}),
					/* Fifth row on purpose: the head cell at `iphone-max` fits exactly the
					 * five rows above it plus this one, which is the frame the design round
					 * reads the quiet "Already finished" treatment from (review round 1, F1). */
					imageRow("img-already-finished", {
						tool_state: "failed",
						summary: "hero, square",
						elapsed_s: 3.2,
						error:
							"The generation had already completed when the cancel arrived; its result was discarded.",
						details: liveDetails({
							stage: "cancelled",
							error:
								"The generation had already completed when the cancel arrived; its result was discarded.",
							error_type: "media_already_completed",
						}),
					}),
					/* The canonical-shape round's two middle rows — out of both framed views
					 * (their own cell arrives in the next visual round; the docblock above
					 * names it) but in the fixture so the states render at all. */
					imageRow("img-cancelling", {
						tool_state: "running",
						summary: "hero, square",
						elapsed_s: 5.6,
						/* No `log_lines` on the hold: the producer's cancelling update
						 * (`_emit_cancel_stage`, harness #2089) passes only stage/provider/
						 * model, so every other key — the tail included — is None. The fixture
						 * never shows a state the wire cannot produce (review round 1, F1). */
						details: progressDetails({ stage: "cancelling" }),
					}),
					imageRow("img-midwalk-failure", {
						tool_state: "running",
						summary: "hero alt, 16:9 (failover)",
						elapsed_s: 121.4,
						details: progressDetails({
							stage: null,
							error: "FAL (flux-schnell) exceeded its 120s generation budget.",
							error_type: "timeout",
						}),
					}),
					imageRow("img-done", {
						tool_state: "done",
						summary: "hero, 16:9",
						elapsed_s: 12.3,
						images: [{ index: 0, mime_type: "image/png" }],
					}),
					imageRow("img-failed", {
						tool_state: "failed",
						summary: "hero alt, 16:9 (retry)",
						elapsed_s: 214.8,
						error: "This generation failed before producing output.",
						details: liveDetails({
							error: "This generation failed before producing output.",
							error_type: "media_failed",
						}),
					}),
					imageRow("img-interrupted", {
						tool_state: "interrupted",
						summary: "sticker pass",
						details: liveDetails({ stage: "cancelled" }),
					}),
					/* LAST, so the tail view frames it whole: it is the row the
					 * cancel cell presses — a control must be on screen for the still
					 * to show the state its press produced — and a later call still
					 * running reads plausibly after the settled ones beside it. */
					imageRow("img-running-determinate", {
						tool_state: "running",
						summary: "hero alt, 16:9",
						elapsed_s: 4.9,
						details: progressDetails({
							stage: "in_progress",
							progress_fraction: 0.42,
							log_lines: [
								{
									message: "IN_PROGRESS — upscaling",
									timestamp: "2026-10-09T01:02:31Z",
								},
							],
						}),
					}),
				],
			});
			/* The rig's first-navigation absorber: a second session whose transcript
			 * is empty, so the app's cold-boot race (the first navigation's requests
			 * 401 before login, and the stream is not retried) renders the empty state
			 * either way — the scenario docblock names why the sacrificial cell must
			 * be THIS session and not the showroom. */
			const empty = projectionFrom(seed, {
				session_id: syntheticSessionId("imagegen-empty"),
				conversation_name: "New conversation",
			});
			return {
				projections: {
					[projection.session_id]: projection,
					[empty.session_id]: empty,
				},
			};
		},
	);

	/* The video generation card's states, as the app renders them — the native
	 * half of the surfaces programme (design §1.4/§3.4). One `generate_video`
	 * row per state the card draws: queued with a queue position, running with
	 * the provider's log tail, the cancelling hold, a done row carrying the
	 * video reference the player mounts from, a done row whose artifact the
	 * store does not hold (receipt only — and the PLAYER's 404 source), a
	 * failure, and an interrupted call.
	 *
	 * The reference family is the design's "parallel ref family" (§3.2): the
	 * mock emits `videos: [{index, mime_type}]` the way the relay lane will, so
	 * the frames exercise the real consumer path (ref → frame → route →
	 * fetch), never a stand-in. Its bytes come from the mock's `/attachment`
	 * route, which serves ONLY rows carrying a reference — which is why
	 * `tc-vid-missing` carries none and its player cell reads "Video no longer
	 * available." (design §4, V7). `tc-vid-broken` carries a reference whose
	 * bytes are 2 KB of non-media (see `UNDECODABLE_MEDIA`): the fetch succeeds
	 * and the player cannot decode it — the third reading (UX round 1, U3).
	 *
	 * Ad-hoc cells (no `shows`), same as the imagegen scenario this mirrors:
	 *
	 *   path:/session/{sessionId}/video               the tail
	 *   path:/session/{sessionId}?lo-scroll=top/video-head
	 *                                                 the head
	 *   path:/session/{sessionId}/video?entry=tc-vid-done&i=0/player-ready
	 *                                                 the player, a mounted <video>
	 *   path:/session/{sessionId}/video?entry=tc-vid-missing&i=0/player-missing
	 *                                                 the missing-bytes reading
	 *   path:/session/{sessionId}/video?entry=tc-vid-broken&i=0/player-broken
	 *                                                 the undecodable reading
	 */
	add(
		"video-progress",
		"A transcript of video generations in every state the card renders — queued with a position, running with the provider's log tail, the cancelling hold, done with the video reference the player opens, a done row without its artifact, a failure and an interrupted call.",
		[],
		() => {
			const base = structuredClone(everyKind);
			const template = base.transcript.find((entry) => entry.kind === "tool");
			if (template === undefined) {
				throw new Error(
					"the video-progress base projection has no tool row to clone",
				);
			}
			type Row = SessionProjection["transcript"][number];
			const videoRow = (id: string, overrides: Partial<Row>): Row => ({
				...structuredClone(template),
				id: `tc-${id}`,
				tool_call_id: id,
				tool_name: "generate_video",
				tool_state: "running",
				text: "",
				summary: "",
				intent: "",
				diff_added: 0,
				diff_removed: 0,
				elapsed_s: 0,
				error: "",
				images: [],
				videos: [],
				final: false,
				text_complete: false,
				details: {},
				...overrides,
			});
			const projection = projectionFrom(base, {
				conversation_name: "Launch film",
				transcript: [
					{
						...structuredClone(template),
						id: "m-video-1",
						kind: "user",
						tool_call_id: "",
						tool_name: "",
						text: "Generate the launch film: a lighthouse at dusk, 8 seconds, then a shorter cut.",
						summary: "",
						intent: "",
						details: {},
						images: [],
						videos: [],
					},
					videoRow("vid-queued", {
						tool_state: "queued",
						summary: "an 8s loop, 16:9",
						details: progressDetails({
							stage: "queued",
							queue_position: 2,
						}),
					}),
					videoRow("vid-running", {
						tool_state: "running",
						summary: "a 6s cut, 16:9",
						elapsed_s: 42.7,
						details: progressDetails({
							stage: "in_progress",
							log_lines: [
								{
									message: "IN_QUEUE",
									timestamp: "2026-10-10T20:00:00Z",
								},
								{
									message: "IN_PROGRESS — generating frames 12 of 30",
									timestamp: "2026-10-10T20:00:42Z",
								},
							],
						}),
					}),
					videoRow("vid-cancelling", {
						tool_state: "running",
						summary: "a vertical cut, 9:16",
						elapsed_s: 88.1,
						/* The hold passes stage/provider/model only — every other key is
						 * None (the producer's `_emit_cancel_stage`, #2089). */
						details: progressDetails({ stage: "cancelling" }),
					}),
					videoRow("vid-done", {
						tool_state: "done",
						summary: "the 8s loop, 16:9",
						elapsed_s: 187.3,
						videos: [{ index: 0, mime_type: "video/mp4" }],
					}),
					videoRow("vid-missing", {
						/* The bytes are gone: the row settles done with no reference
						 * left, which the mock's byte route answers 404 for — the
						 * player's own "Video no longer available." (V7). */
						tool_state: "done",
						summary: "a 6s cut, 16:9",
						elapsed_s: 121.0,
					}),
					videoRow("vid-broken", {
						/* The artifact's bytes are corrupt: the fetch SUCCEEDS and the
						 * player cannot decode it (the route serves 2 KB of non-media
						 * for this row — `UNDECODABLE_MEDIA`). The reading UX round 1
						 * U3's fix renders a message for. */
						tool_state: "done",
						summary: "a corrupt cut, 16:9",
						elapsed_s: 36.4,
						videos: [{ index: 0, mime_type: "video/mp4" }],
					}),
					videoRow("vid-failed", {
						tool_state: "failed",
						summary: "a vertical cut, 9:16 (retry)",
						elapsed_s: 214.8,
						error: "This generation failed before producing output.",
						details: liveDetails({
							error: "This generation failed before producing output.",
							error_type: "media_failed",
						}),
					}),
					videoRow("vid-interrupted", {
						tool_state: "interrupted",
						summary: "sticker pass",
						details: liveDetails({ stage: "cancelled" }),
					}),
				],
			});
			/* The rig's first-navigation absorber: an empty transcript, for the
			 * same cold-boot race the imagegen scenario's own absorber exists for. */
			const empty = projectionFrom(seed, {
				session_id: syntheticSessionId("video-empty"),
				conversation_name: "New conversation",
			});
			return {
				projections: {
					[projection.session_id]: projection,
					[empty.session_id]: empty,
				},
			};
		},
	);

	add(
		"approval-destructive",
		"A pending approval whose detail is a destructive command, tool still composing.",
		["S8/approval"],
		() => ({
			projections: {
				[approvalExample.session_id]: structuredClone(approvalExample),
			},
		}),
	);

	add(
		"ask",
		"A pending secret ask: free-text, with options offered and one recommended.",
		/* `S8/ask` alone, for the reason `approval` records above: `S5/pending-ask`
		 * navigated to the same route with the same projection, so the pair was one state
		 * under two names and the identical-state check reported it as a byte-identical
		 * pair as soon as every cell was captured. The SESSION view loses the name, not
		 * the rendering. */
		["S8/ask"],
		() => ({
			projections: { [askFrame.session_id]: structuredClone(askFrame) },
		}),
	);

	add(
		"ask-multi",
		"The second of two questions in one pending ask, with a parallel count above one.",
		["S8/ask-multi"],
		() => {
			const projection = projectionFrom(askFrame, {
				pending: {
					...pendingOf(askFrame),
					question_index: 1,
					question_total: 2,
				},
				pending_count: 2,
			});
			return { projections: { [projection.session_id]: projection } };
		},
	);

	add(
		"subagent-running",
		"A running subagent with a queued sibling and a parked one, plus a detail route.",
		["S5/subagents", "S5/subagent-split", "S6/populated"],
		() => {
			const projection = structuredClone(everyKind);
			/* The detail screen's loaded state needs rows of its own: a short transcript
			 *  here, a long one in `subagent-completed`, so the two S6 cells are different
			 *  states (a short child and a long one) rather than one frame twice. */
			for (const row of projection.subagents)
				row.transcript = subagentTranscript(everyKind, row.job_id, 4);
			return {
				projections: { [projection.session_id]: projection },
				subagentDetail: "from-roster",
				/* The child's composer is part of this state: a running child
				 *  takes a steer, so `S6/populated` shows the live composer. */
				subagentMessaging: true,
			};
		},
	);

	add(
		"subagent-completed",
		"A completed subagent carrying a result, with a blocked second child.",
		["S6/populated-long"],
		() => {
			const base = structuredClone(everyKind);
			const projection = projectionFrom(base, {
				subagents: base.subagents.map((row, index) =>
					index === 0
						? {
								...row,
								transcript: subagentTranscript(everyKind, row.job_id, 36),
								status: "completed",
								progress: "",
								result_text: "Swept 214 files; 3 needed edits.",
								activity: "",
							}
						: row,
				),
			});
			return {
				projections: { [projection.session_id]: projection },
				subagentDetail: "from-roster",
				/* A COMPLETED child under the composer: the resume placeholder and
				 *  hint ("Sending will resume this subagent", §3.1). */
				subagentMessaging: true,
			};
		},
	);

	add(
		"long-transcript",
		"A 520-row multi-turn conversation: thirteen completed turns of tool work, so the transcript has both its long case (the projection's 80-row cap and degradation tiers) and turns to condense.",
		/* `S5/populated-long` ALONE, and the second cell it declared is not a declaration the
		 * relay can honour. This scenario builds ONE projection and both of its cells were
		 * pinned from it, so `S5/scroll` was `S5/populated-long` rendered from the same
		 * projection at the same viewport: the identical-state check reported the pair on the
		 * ci tier (light, iphone-se and tablet-landscape) and the readiness table already
		 * aliases `scroll` onto `populated`. A scroll POSITION is a viewport interaction, not
		 * a state the wire can declare — driving the two apart needs a scroll action or an id
		 * the app itself exposes — so the duplicate name goes the way
		 * `S2/error` went from `billing-inactive`. The coverage it claimed (a cell evidencing
		 * a scrolled transcript) is named as a gap in the PR rather than papered over with an
		 * exemption: an exemption is for two states a camera cannot tell apart, and this is
		 * one state wearing two names.
		 *
		 * The two path cells beside it are that id, now that the app exposes one: a settled
		 * frame of any session cell lands at the TAIL (the list follows new content), and the
		 * tail of a long conversation is the ACTIVE turn — the one turn condensing never
		 * touches — so without pinning the viewport the collapse itself has no still.
		 * `lo-scroll=top` renders the list at its first row; `lo-expand` opens one named
		 * turn, because the reader's open is a tap the capture cannot drive. The cells are
		 * declared here, in the scenario that owns the conversation, so the tier counts keep
		 * reading off the registry rather than a second hand-maintained list. */
		[
			"S5/populated-long",
			"path:/session/{sessionId}?lo-scroll=top/condensed",
			"path:/session/{sessionId}?lo-scroll=top&lo-expand=m-conv-00-user/expanded",
			/* The in-conversation find, on the same 520-row conversation — four
			 *  states, each reached by pressing the app's own controls (declared in
			 *  `CELL_OPENERS`: the header lever, typing into the field, one result
			 *  press). `find-results` is the settled answer, `find-related` the soft
			 *  tier (a typo query: "ledgr"), `find-empty` a settled miss, and
			 *  `find-hit` a landing — the sheet closed, the transcript scrolled to
			 *  the hit inside a CONDENSED turn (the expand-first walk), the bar up. */
			"S5/find-results",
			"S5/find-related",
			"S5/find-empty",
			"S5/find-hit",
		],
		() => {
			const projection = projectionFrom(everyKind, {
				transcript: longConversation(everyKind),
				/* This capture world deliberately holds the whole conversation:
				 * 520 rows is oversized, not a Core-capped opener + tail. Omit the
				 * flag just as Core does when it is not pinned (PR #207 R5-4).
				 * The reader only infers a cap from an exactly-80-row frame;
				 * every one of these rows stays displayed while paging proves
				 * the journal's beginning. */
			});
			return { projections: { [projection.session_id]: projection } };
		},
	);

	add(
		"long-transcript-history",
		"The same 520-row conversation reached history-first: the session's own frame carries no rows and /history serves one incomplete page of the journal — the device holds a window, not the conversation. This is the state the find sheet's scope line exists for (design D63-3), and the one shape a single-source /history cannot express.",
		["S5/find-caveat"],
		() => {
			/* The seed frame carries NO rows, exactly as a reopened session's first
			 *  frame can: the transcript on the device IS the one history page
			 *  (`transcriptRows` falls back to it), which is what makes the find
			 *  sheet's scope line honest — older rows exist conversation-side and
			 *  cannot be searched here. */
			const projection = projectionFrom(everyKind, { transcript: [] });
			return {
				projections: { [projection.session_id]: projection },
				history: longConversation(everyKind),
			};
		},
	);

	add(
		"peer-tail-history",
		"Issue #322: an ended conversation whose last 200 rows are peer receipts and tool rows, so its 80-row live frame and first older page hold no conversation; the earlier user and assistant turns are only in deeper /history pages, and an unseen completion is anchored on the last answer, which no live row carries.",
		[],
		() => {
			const { history, tail, anchorId } = peerTailConversation(everyKind);
			/* The token is the one the corpus's `/seen` success capture answers
			 *  for this session, so a receipt the app sends here settles. */
			const projection = projectionFrom(everyKind, {
				transcript: tail,
				transcript_head_pinned: false,
				// Settled and ended, like `sse_projection_ended`: the base frame is
				// mid-turn, and its activity, queue and panels would read as work.
				ended: true,
				pid: 0,
				streaming: false,
				activity: "",
				activity_started_s: null,
				queued_count: 0,
				todos: [],
				subagents: [],
				attention: {
					conversation_id: `session/${everyKind.session_id}`,
					completion_token: "cf6b89c0-1fde-4b8f-9032-700119607c60",
					anchor_id: anchorId,
					kind: "complete",
					reason: "",
					cause: "",
					notify: true,
					unseen: true,
					revision: [2, 1],
				},
			});
			return {
				projections: { [projection.session_id]: projection },
				history,
				rowOverridesById: {
					[projection.session_id]: { unseen: true, section: "active" },
				},
			};
		},
	);

	add(
		"long-names",
		"A 64-character conversation name, a deep cwd, and a 400-character pending question.",
		["S5/populated-long", "S15/populated-long", "S8/populated-long"],
		() => {
			const projection = projectionFrom(approvalFrame, {
				conversation_name: longName,
				cwd: longCwd,
				pending: {
					...pendingOf(approvalFrame),
					title: "Approve this command?",
					detail: "rm -rf "
						.concat("build/cache/".repeat(24))
						.concat(
							" — this removes every cached artefact for the reconciliation pipeline, and the rebuild takes about eleven minutes; approve only if the ledger mismatch is reproducible.",
						),
				},
			});
			return { projections: { [projection.session_id]: projection } };
		},
	);

	add(
		"empty-transcript",
		"A session that has just started: the seed projection, no rows.",
		["S5/empty"],
		() => {
			const projection = structuredClone(seed);
			return { projections: { [projection.session_id]: projection } };
		},
	);

	/* ------------------------------------------------------------- checkpoints -- */

	/**
	 * A captured checkpoint manifest admitted as the world's, re-addressed to
	 * the session the harness opens.
	 *
	 * `resolvePath` navigates every `{sessionId}` cell at `CAPTURED_SESSION`, so
	 * a capture whose own conversation id differs is served under the id the run
	 * actually opens — the ROUTING id changes and nothing else does. The stray
	 * manifest field is the one edit, and every other byte is the capture.
	 */
	const checkpointsFor = (
		name: string,
		mutate?: (body: Record<string, unknown>) => void,
	) => {
		const body = fix.body(name) as Record<string, unknown>;
		body.session_id = CAPTURED_SESSION;
		mutate?.(body);
		return body as Json;
	};

	/** The deep conversation's full journal as the mock can page it: the oldest
	 *  twenty entries (captured with `before=`) followed by the newest eighty
	 *  (the before-less page) — together the 100 message rows behind the deep
	 *  MANIFEST's 100 ticks, so the rail-beyond-the-window claim is a fact about
	 *  one coherent conversation rather than two fixtures spliced at random. */
	const deepJournal = [
		...(fix.record("checkpoints-deep-history-older").entries as unknown[]),
		...(fix.record("checkpoints-deep-history").entries as unknown[]),
	] as TranscriptEntry[];

	add(
		"checkpoints-ready",
		"The rail's common state: a settled conversation whose manifest marks every turn — user dashes and completed ticks (uniform compact dashes where the track is too dense for glyphs), all loaded by the device.",
		["S5/rail"],
		() => ({
			projections: {
				[CAPTURED_SESSION]: projectionFrom(
					fix.projection("sse-projection-checkpoints-ready"),
					{ session_id: CAPTURED_SESSION },
				),
			},
			history: fix.record("checkpoints-ready-history")
				.entries as unknown as TranscriptEntry[],
			checkpoints: checkpointsFor("checkpoints-ready", (body) => {
				/* The wire's `open` is the live unsettled tail
				 *  (`transcript_index.py:1085`); the mock's turns settle in ~1 s and
				 *  this host has no interactive approver, so the capture's tail is
				 *  settled and the last completion is re-worded to the state the
				 *  rail draws as the in-progress mark: the dot where the track
				 *  allows it, the compact dash on the narrowest phone (the same
				 *  density rule its neighbours obey — D68-2). One field, named
				 *  here — never an edited fixture. */
				const ticks = body.checkpoints as Array<Record<string, unknown>>;
				const last = ticks[ticks.length - 1];
				if (last !== undefined) last.outcome = "open";
			}),
		}),
	);

	add(
		"checkpoints-deep",
		"The whole-conversation claim made visible: 100 ticks over 50 turns while the device holds the newest 80-row window — 19 of the marks are for turns the window cannot show.",
		["S5/rail-deep"],
		() => ({
			projections: {
				[CAPTURED_SESSION]: projectionFrom(
					fix.projection("sse-projection-checkpoints-deep"),
					{ session_id: CAPTURED_SESSION },
				),
			},
			history: deepJournal,
			checkpoints: checkpointsFor("checkpoints-deep"),
		}),
	);

	add(
		"checkpoints-building",
		"A scan in flight: the manifest answers `building` with the previous scan's full rail attached, so the previous marks keep painting under the liveness mark.",
		["S5/rail-building"],
		() => ({
			projections: {
				[CAPTURED_SESSION]: projectionFrom(
					fix.projection("sse-projection-checkpoints-deep"),
					{ session_id: CAPTURED_SESSION },
				),
			},
			history: deepJournal,
			checkpoints: checkpointsFor("checkpoints-building"),
		}),
	);

	add(
		"checkpoints-error",
		"The relay's own failure state: the journal could not be read, so the rail must say so — never the empty rail a `ready` manifest with no ticks means.",
		["S5/rail-error"],
		() => ({
			projections: {
				[CAPTURED_SESSION]: projectionFrom(
					fix.projection("sse-projection-checkpoints-error"),
					{ session_id: CAPTURED_SESSION },
				),
			},
			checkpoints: checkpointsFor("checkpoints-error"),
		}),
	);

	add(
		"every-entry-kind",
		"One row of every TranscriptEntry kind, for the renderer's fallback path.",
		["S5/populated"],
		() => ({
			projections: { [everyKind.session_id]: structuredClone(everyKind) },
		}),
	);

	/* ----------------------------------------------------------- past / search -- */

	add("past-empty", "No past conversations.", ["S10/empty"], () => ({
		projections: {},
		past: [],
	}));

	add(
		"past-populated",
		"Past conversations to resume, including a fork wearing its parent's title.",
		["S10/populated"],
		() => ({
			projections: {},
			past: fix.past("past-with-rows").sessions,
		}),
	);

	/* --------------------------------------------------------------- projects -- */

	add(
		"projects-empty",
		"No projects yet: the listing answers an empty array, so the screen must show its own empty state rather than nothing.",
		["S16/empty"],
		() => ({ projects: { list: { projects: [] } } }),
	);

	add(
		"projects-loading",
		"No project read has been answered yet: every API route holds its response open and the streams stay silent with keepalives only.",
		["S16/loading", "S16-detail/loading"],
		/* `keepalive-only` as well as the held reads: the harness asserts a scenario
		 *  filling a `loading` cell streams NO frame, and a stream that pushes one
		 *  would make `S16/loading` a state that had in fact heard from the relay. */
		() => ({ hold: { api: "forever" }, stream: { mode: "keepalive-only" } }),
	);

	add(
		"projects-populated",
		"The six-project seeded store, and one project's composed detail with a live and a stopped link — plus every lifecycle WRITE surface, which is this same world with a control pressed.",
		[
			"S16/populated",
			"S16-detail/populated",
			/* The write surfaces are reached by PRESSING a control, declared per cell
			 *  in `CELL_OPENERS` (`tools/visual/matrix.ts`) and replayed by the audit's
			 *  re-drive. One world, several cells: a cell here is a STATE, and "the
			 *  create sheet is open over the listing" is a state of this listing. */
			"S16/create",
			"S16/create-filled",
			"S16/create-refused",
			"S16-detail/milestone-editor",
			"S16-detail/milestone-remove",
			"S16-detail/slash",
			"S16-detail/delete-confirm",
		],
		() => ({}),
	);

	add(
		"projects-write-busy",
		"A project write IN FLIGHT: the relay reads the body and never answers it, which is the only honest source of the in-flight state — the app is mid-write, not asked to pretend.",
		["S16/create-busy", "S16-detail/busy"],
		/* `hold.mutations`, not `hold.api`: a cell whose listing read were held too
		 *  would render the loading skeleton instead of the surface under test. */
		() => ({ hold: { mutations: "forever" } }),
	);

	add(
		"projects-unknown-status",
		"A listing carrying a status this build has never heard of: it takes its own trailing section rather than vanishing.",
		["S16/unknown-status"],
		() => {
			/* Built from the CAPTURED listing rather than hand-written: a row that did
			 *  not carry the relay's own field set would make this cell measure a shape
			 *  the wire never sends. One row's status is replaced with a word none of
			 *  the relay's seven statuses is, and its name makes it obvious which one. */
			const listing = fix.record("projects-list");
			const rows = Array.isArray(listing.projects) ? listing.projects : [];
			const unknown = rows.find(
				(row) => isRecord(row) && row.status === "done",
			);
			const patched = rows.map((row) =>
				row === unknown && isRecord(row)
					? {
							...row,
							name: "vendor-blocker",
							status: "escalated",
						}
					: row,
			);
			return { projects: { list: { projects: patched } } };
		},
	);

	add(
		"projects-refused",
		"The key-scoped read for a project the store does not hold: the relay's own 404 sentence, with its near-miss name.",
		["S16-detail/refused"],
		() => {
			/* The REFUSAL IS THE CAPTURED ONE: the 404 body is read out of the corpus and
			 *  re-sent with its recorded status, so the sentence the screen renders is a
			 *  sentence the relay actually wrote. Writing a plausible one here would make
			 *  the cell assert this mock's copy rather than the daemon's. */
			const notFound = fix.response("projects-not-found");
			return {
				projects: {
					detail: {
						status: notFound.status,
						headers: notFound.headers,
						json: notFound.json,
					},
				},
			};
		},
	);

	/* ------------------------------------------------------------------ guard -- */

	/* Radient Guard (slice M1). `shows` is EMPTY on purpose: these states are
	 * photographed by the slice's own capture script, and declaring cells here would
	 * change the audit matrix's counts (and the documents that quote them) for a
	 * surface the matrix does not model yet. */
	for (const [name, { description, seed }] of Object.entries(GUARD_SEEDS)) {
		add(name, description, [], () => ({ guard: seed }));
	}

	/* ----------------------------------------------------------- notifications -- */

	add(
		"notifications-empty",
		"An inbox with nothing in it: no unread updates, no pinned asks. The screen must say it is all caught up rather than showing an empty frame.",
		["S18/empty"],
		() => ({ notifications: inboxBody("notifications-empty") }),
	);

	add(
		"notifications-loading",
		"No inbox read has been answered yet: the routes hold their responses open and the streams stay silent with keepalives only.",
		["S18/loading"],
		() => ({ hold: { api: "forever" }, stream: { mode: "keepalive-only" } }),
	);

	add(
		"notifications-populated",
		"The synthetic populated inbox: five updates across today, yesterday and earlier, one of them already read, and one pinned open ask from a live runtime.",
		["S18/populated", "S18/multi-select", "S18-detail/populated"],
		() => ({ notifications: inboxBody("notifications-populated") }),
	);

	add(
		"notifications-busy",
		"A machine with a busy inbox and NOTHING OVER IT: the conversations pane's own rail footer is in view, so the count's two placements are photographed — symmetric at 100/135 %, grouped at 200 % where a mirror on each side would push the label under the count.",
		["S15/notifications-busy"],
		() => ({
			...meshWorld(),
			notifications: floodInbox("notifications-populated", 120),
		}),
	);

	add(
		"notifications-refused",
		"The inbox store could not be read: the route answers 503 with its own sentence, so the screen must render the refusal rather than an empty inbox.",
		["S18/error"],
		() => ({
			notifications: {
				status: 503,
				headers: { "content-type": "application/json; charset=utf-8" },
				json: {
					error: "The notification store is busy; try again in a moment.",
					code: "notification_store_busy",
				},
			},
		}),
	);

	/* -------------------------------------------------------------- schedules -- */

	/**
	 * A captured body with its CAPTURE CLOCK rebased onto now, and its live entry
	 * reduced to the wakes that are genuinely ahead of the reader.
	 *
	 * WHY THIS EXISTS. `schedules-populated` was captured on 2026-10-08 and every
	 * absolute instant in it is an `*_at` epoch, so today every wake in it is overdue
	 * — and the entry head line's forward arm (`mobile.schedules.head.next`,
	 * `… · next in 4m`) is unreachable from any frame a rig can pin. The arm is real
	 * code with real copy, so the answer is a state that reaches it, not a screenshot
	 * of a state that does not.
	 *
	 * TWO MOVES, both stated rather than implied:
	 *
	 * 1. **The clock is rebased.** Every non-zero `*_at` epoch moves by the same
	 *    delta (`now - wakes.generated_at`), so the capture reads as a store
	 *    observed just now. A uniform shift leaves every RELATIVE field exactly true
	 *    (`overdue_s`, `due_in_s`, `last_check_age_s` are differences of two shifted
	 *    epochs), and a zero epoch stays zero — the contract's "no event".
	 * 2. **The live conversation keeps only its forward-due, non-stale rows.** A
	 *    store cannot have a stale wake (the supervisor has given up on it) whose
	 *    instant is in the FUTURE, so carrying the capture's stale and overdue rows
	 *    into a future-dated frame would put a flag and a clock in contradiction.
	 *    What remains is a coherent world a real store can be in: the capture's own
	 *    armed wake, an hour ahead, and no row whose clock contradicts its flag.
	 *
	 * Ids, counts, flags, the dormant and ghost conversations and the whole monitors
	 * half are the capture's own; nothing is invented. The scenario declares the cell
	 * `schedules-populated` already fills because it is the same screen in a different
	 * clock, not a new screen.
	 */
	const EPOCH_FIELD = /_at$/;

	function shiftEpochs(value: Json, delta: number): Json {
		if (Array.isArray(value))
			return value.map((item) => shiftEpochs(item, delta));
		if (!isRecord(value)) return value;
		const shifted: Record<string, Json> = {};
		for (const [key, entry] of Object.entries(value)) {
			shifted[key] =
				EPOCH_FIELD.test(key) && typeof entry === "number" && entry > 0
					? entry + delta
					: shiftEpochs(entry as Json, delta);
		}
		return shifted;
	}

	function schedulesRebasedOnNow(nowMs: number): Json {
		const body = fix.body("schedules-populated");
		const wakes = isRecord(body) ? body.wakes : undefined;
		const generated = isRecord(wakes) ? wakes.generated_at : undefined;
		if (typeof generated !== "number") {
			throw new Error(
				"schedules-populated has no wakes.generated_at; the capture clock cannot be rebased",
			);
		}
		const rebased = shiftEpochs(body, nowMs - generated);
		if (!isRecord(rebased) || !isRecord(rebased.wakes)) return rebased;
		const entries = rebased.wakes.entries;
		if (!Array.isArray(entries)) return rebased;
		for (const entry of entries) {
			if (!isRecord(entry) || entry.dormant === true || entry.ghost === true)
				continue;
			const rows = Array.isArray(entry.schedules) ? entry.schedules : [];
			const ahead = rows.filter((row) => {
				if (!isRecord(row) || row.stale === true) return false;
				return typeof row.next_due_at === "number" && row.next_due_at > nowMs;
			});
			if (ahead.length === 0) continue;
			entry.schedules = ahead;
			entry.next_due_at = Math.min(
				...ahead.map((row) => (isRecord(row) ? Number(row.next_due_at) : 0)),
			);
		}
		return rebased;
	}

	add(
		"schedules-empty",
		"Nothing is armed: both stores read OK and hold nothing, so the screen shows its own empty state — never a strip standing in for one.",
		["S17/empty"],
		() => ({ schedules: fix.body("schedules-empty") }),
	);

	add(
		"schedules-loading",
		"No schedules read has been answered yet: the API routes hold their responses open and the streams stay silent with keepalives only.",
		["S17/loading"],
		/* `keepalive-only` as well as the held reads, the `projects-loading` rule:
		 *  a `loading` cell must pick up NO payload — a stream that pushed one
		 *  would make the cell a state that had in fact heard from the relay. */
		() => ({ hold: { api: "forever" }, stream: { mode: "keepalive-only" } }),
	);

	add(
		"schedules-populated",
		"The captured populated store: wakes armed / overdue / past the staleness bound / dormant / ghost with a hidden patience timer, monitors armed / dormant / disabled / expired, one never-checked watch and one unavailable episode.",
		["S17/populated"],
		() => ({ schedules: fix.body("schedules-populated") }),
	);

	add(
		"schedules-future",
		"The populated capture with its clock rebased onto now: its live conversation keeps only the wake that is genuinely ahead (the capture clock is moved, and a store cannot hold a stale wake whose instant is in the future), so the head line renders `· next …` — the `head.next` arm no frame dated in the past can reach. The dormant and ghost conversations and the monitors half are the capture's own. Registered AFTER `schedules-populated` on purpose: the capture harness takes the FIRST scenario that declares a cell, so the default `S17/populated` frame is unchanged; a rig reaches this one with `--scenario schedules-future`.",
		["S17/populated"],
		() => ({ schedules: schedulesRebasedOnNow(Date.now()) }),
	);

	add(
		"schedules-truncated",
		'A BOUNDED answer: 205 wake-carrying conversations against the route\'s 200 cap, so the screen must say "Showing 200 of 205" rather than imply the store holds only what it sent.',
		["S17/truncated"],
		() => ({ schedules: fix.body("schedules-truncated") }),
	);

	add(
		"schedules-read-error",
		'The wakes index could NOT be read (the captured EACCES case) while the monitors store stayed readable: the screen must render the unreadable strip, never "Nothing is armed".',
		["S17/read-error"],
		() => ({ schedules: fix.body("schedules-read-error") }),
	);

	/* The two search scenarios carry RESPONSE fixtures (a search request's answer);
	 *  what a capture of the panel renders without a typed query is the one live
	 *  row both worlds declare, so the cell they fill is the populated one. The
	 *  empty-search STATE is reachable only by typing — it has its own marker
	 *  (`sidebar/empty-search`) and is asserted by the flow that types, not by a
	 *  capture. */
	add(
		"search-empty",
		"A search query with no results.",
		["S15/populated"],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			search: fix.response("search-empty"),
		}),
	);

	add(
		"search-hit",
		"A search with body-only matches, which must be marked as such.",
		["S15/populated"],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			search: fix.response("search-hit"),
		}),
	);

	/* The ranked catalogue with the v0.101.9 picker fields: a per-row `efforts`
	 *  ladder in all three readings — a list (the Anthropic rows), `[]` (a model
	 *  with no effort setting) and an ABSENT key (every other row: the computer
	 *  does not know the ladder) — and a `default` naming Opus 5 at medium. The
	 *  ladders are this mock's own claim, not a capture: they exist so the home's
	 *  three pickers have every state the contract defines to render. */
	const pickerModels: Json[] = rankedModels.map((row) => {
		if (!isRecord(row)) return row;
		if (row.provider === "anthropic")
			return { ...row, efforts: ["low", "medium", "high", "xhigh", "max"] };
		if (row.selector === "deepseek/deepseek-v4-flash-0731")
			return { ...row, efforts: [] };
		/* Two rows the computer has no credential for: the picker keeps them
		 *  visible and inert, and without one in the world that state had to be
		 *  proxied in to be seen at all (UX U6). */
		if (
			row.selector === "kimi/k3-256k" ||
			row.selector === "openai/gpt-6-astra"
		)
			return { ...row, connected: false };
		return row;
	});
	add(
		"home-pickers",
		"The home's folder, model and effort pickers: a ranked catalogue whose rows carry all three `efforts` readings and two not-connected rows, a computer default of Opus 5 at medium, and a folder answer with a default, recents, home and tmp.",
		/* NO CELL, for `models-ranked`'s reason below: the pickers are sheets the
		 *  app opens from the composer strip, and nothing on the wire opens one. The
		 *  scenario is the world a rendered or manual pass of the pickers runs in. */
		[],
		() => ({
			models: pickerModels,
			modelDefault: {
				selector: "anthropic/claude-opus-5",
				provider: "anthropic",
				model_id: "claude-opus-5",
				effort: "medium",
			},
			/* A computer default that is also its first recent folder (the dedupe),
			 *  a recent with a long tail (the name-first row), and home/tmp — the
			 *  folder sheet's every row kind, which the corpus capture (no default,
			 *  no recents) cannot show (UX U6). Synthetic paths, not a capture. */
			directories: {
				home: "/Users/demo",
				default: "/Users/demo/code/app",
				recent: [
					"/Users/demo/code/app",
					"/Users/demo/code/a-very-long-project-name-that-keeps-going/service",
					"/Users/demo/notes",
				],
				tmp: "/private/tmp",
			},
		}),
	);

	/* The new-chat agent/team picker (local-operator #4367). Synthetic names,
	 *  not a capture: two teams, three installed agents, and one builtin the
	 *  phone must hide (the desktop menu's rule). */
	const startTargetRoster = {
		agents: [
			{
				name: "default",
				label: "Default",
				kind: "role",
				source: "builtin",
				description: "The packaged default agent.",
				agent_id: null,
				avatar_sha256: null,
			},
			{
				name: "coder",
				label: "Coder",
				kind: "role",
				source: "installed",
				description: "Implements one bounded slice and reports what changed.",
				agent_id: null,
				avatar_sha256: null,
			},
			{
				name: "reviewer",
				label: "Reviewer",
				kind: "role",
				source: "installed",
				description: "Reviews a diff for defects.",
				agent_id: null,
				avatar_sha256: null,
			},
			{
				name: "research-analyst",
				label: "Research Analyst",
				kind: "specialist",
				source: "custom",
				description: "",
				agent_id: null,
				avatar_sha256: null,
			},
		],
		teams: [
			{
				name: "lopdev",
				label: "Lopdev",
				description: "Builds and ships Local Operator.",
				manager: "manager",
				member_count: 7,
			},
			{
				name: "support",
				label: "Support",
				description: "",
				manager: "triage",
				member_count: 1,
			},
		],
		degraded: false,
	};
	add(
		"start-targets",
		"The new-chat agent/team picker: a relay that advertises `session_start.agent/team`, serves two teams and three installed agents (plus one builtin the phone hides), and binds a start to one of them.",
		/* NO CELL, for the pickers' reason: the sheet opens from the hero pill, and
		 *  nothing on the wire opens it. This is the world a rendered pass runs in. */
		[],
		() => ({
			startTargets: startTargetRoster,
			models: pickerModels,
		}),
	);
	add(
		"live-team-switch",
		"An idle-capable owner with two switchable teams and one deliberate refusal.",
		[],
		() => ({
			liveTeamSwitch: true,
			startTargets: {
				...startTargetRoster,
				teams: [
					...startTargetRoster.teams,
					{ name: "declined", label: "Declined team" },
				],
			},
			models: pickerModels,
		}),
	);
	add(
		"start-targets-degraded",
		"The agent/team picker when the computer could not read its registries: the capability is advertised, and the roster answers `degraded: true` with empty lists.",
		[],
		() => ({
			startTargets: { agents: [], teams: [], degraded: true },
			models: pickerModels,
		}),
	);

	add(
		"models-ranked",
		"The full ranked model catalogue — order is the ranking, never re-sorted.",
		/* NO CELL, and that is the honest count. This scenario served `S9/populated`, and
		 * `S9/populated` was never a state of its own: the sheets are modals the app opens
		 * from the composer, nothing on the wire opens one, and the harness reaches a screen
		 * only by URL — so the cell navigated to the session route, declared the SESSION's
		 * own populated marker (`S9` → `session` in `SCREEN_MARKER_SUBJECT`), and rendered
		 * byte-identically to `S5/populated`. Measured 2026-10-03 on the full tier: the
		 * capture reported `S5/populated = S9/populated` as a cross-cell collapse, which is
		 * the check working — two declared states, one state. Removing the declaration is the
		 * same remedy `billing-inactive` takes below, and it costs the SHEETS surface its only
		 * cell: giving it a real one needs a way to drive a sheet into view (an app-side
		 * affordance or an id the app declares for the open sheet), which is a change this
		 * harness cannot make for itself. The scenario stays because the ranked catalogue is
		 * still part of the relay's contract and `verify.ts` exercises it. */
		[],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			models: rankedModels,
		}),
	);

	/* The composer's run-settings sheet and its More rows (issue #325): a live
	 *  session that reports a model the catalogue lists, an effort ladder and a
	 *  context reading, idle and mid-turn. NO CELL, for `models-ranked`'s reason
	 *  above: the sheet is opened from the composer, not by the wire. The
	 *  scenarios are the world a rendered or manual pass runs in. */
	const runSettingsFrame = (streaming: boolean) =>
		projectionFrom(liveIdle, {
			model_label: "anthropic/claude-opus-5",
			model_selector: "anthropic/claude-opus-5",
			effort: "high",
			effort_ladder: ["low", "medium", "high", "xhigh", "max"],
			context_tokens: 42_000,
			context_window: 200_000,
			context_is_estimate: false,
			streaming,
			activity: streaming ? "responding" : "",
		});
	add(
		"run-settings",
		"A live idle session with a catalogue model, a five-rung effort ladder and a context reading: the composer's folder and run-settings controls, both sheets, and More's usage row.",
		[],
		() => ({
			projections: { [liveIdle.session_id]: runSettingsFrame(false) },
			models: rankedModels,
		}),
	);
	add(
		"run-settings-streaming",
		"`run-settings` mid-turn: Stop joins the controls row beside the folder, run-settings and More controls.",
		[],
		() => ({
			projections: { [liveIdle.session_id]: runSettingsFrame(true) },
			models: rankedModels,
		}),
	);

	/* -------------------------------------------------------------- computers -- */

	add(
		"multi-computer",
		"Three computers: active, suspended and a second active one.",
		["S3/populated"],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			tunnels,
		}),
	);

	add(
		"no-computers",
		"No computer is registered yet: the set-up path.",
		["S3/empty", "S2/empty"],
		() => ({
			projections: {},
			tunnels: [],
		}),
	);

	add(
		"billing-inactive",
		"The tunnel's billing is past due: the gateway refuses with `authorization_refused`.",
		/* `S13/error` ALONE, and the second cell it used to declare is not a
		 * declaration the app can honour. `/tunnels` renders ONE refusal surface for
		 * every gateway cause — `S2`, `S3` and `S13` are the same screen
		 * (`computers-screen`, `SCREEN_MARKER_SUBJECT` in `tools/lib/readiness.ts`) and
		 * `STATE_MARKER.computers` declares exactly one state, `error`. So `S2/error`
		 * and `S13/error` were one state under two names, and the capture run reported
		 * them as a cross-cell collapse on all 26 frames of the core tier — the exact
		 * finding the identical-state check exists to make, raised against a
		 * declaration that never named a second state. The rubric is what settles it:
		 * `docs/ux/audit-rubric.md` §1 gives S2 the states "no tunnel yet; waiting;
		 * connected" and gives the refusal to S13 ("connection loss, re-auth, relay
		 * refusal"), so the error state belongs to the screen the rubric names for it. */
		["S13/error"],
		() => ({
			projections: {},
			failure: { surface: "gateway", key: "503-authorization_refused" },
			tunnels: tunnels.map((t) => ({
				...t,
				billing: { status: "past_due", accepted_monthly_price_usd: 0 },
			})),
		}),
	);

	add(
		"tunnel-revoked",
		"The tunnel was revoked: the gateway refuses with `tunnel_not_authorized`.",
		["S13/error"],
		() => ({
			projections: {},
			failure: { surface: "gateway", key: "503-tunnel_not_authorized" },
		}),
	);

	add(
		"login-required",
		"The computer's Radient login expired: gateway `login_required`, and the edge answers 401 with the re-auth hint.",
		["S13/error"],
		() => ({
			projections: {},
			failure: { surface: "gateway", key: "503-login_required" },
		}),
	);

	add(
		"relay-refuses-command",
		"A reachable relay that refuses the command: 422 with a typed code, which must never be retried as-is.",
		["S13/error"],
		() => ({
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			commandOverride: "op-slash-unknown",
		}),
	);

	add(
		"mid-session-401",
		"The stream comes up, carries the session, and then the edge refuses it: the reconnect is answered 401, so a CONNECTED session sits in its error state.",
		["S5/error"],
		() => ({
			/* `S5/error` declares the session's ERROR state, and the app paints `session-error`
			 * from `runtime.error` — which the stream's own `onError` sets AFTER the
			 * subscription is up (`use-session.ts`). A refused SUBSCRIBE never gets there:
			 * that is a connection state, and the app answers it with `connection-banner`.
			 * So the cell needs a stream that arrives and then fails, which is what this
			 * fault does (review round 8; QA measured the same shape on `idle`). */
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			stream: { mode: "idle" },
			faults: ["401-mid-session=2"],
		}),
	);

	add(
		"stream-refused",
		"The session's own event channel is refused at the gateway (`control_plane_unreachable`) while the catalogue and the health route answer: a refused subscription, which the app surfaces as a CONNECTION state.",
		[],
		() => ({
			/* No matrix cell declares "the connection was refused" — the honest marker for
			 * it is `connection-banner`, which the session cells that own the banner assert
			 * — so this state is reachable by name and carries no cell (review round 8).
			 * It stays because it is what a refused session really looks like, and because
			 * `S5/error` moved off it: a refused subscribe never sets `runtime.error`, so
			 * the error marker could not paint. */
			projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
			stream: {
				mode: "refused",
				refusalKey: "503-control_plane_unreachable",
			},
		}),
	);

	/* ------------------------------------------------------- typed failure family -- */

	// Generated from the constants the gateway itself dumps, so a reason added
	// upstream shows up here without anyone remembering to add it.
	for (const reason of fix.gatewayReasons()) {
		add(
			`gateway-503-${reason}`,
			`Every request refused at the gateway with \`${reason}\`.`,
			["S13/error"],
			() => ({
				projections: {},
				failure: { surface: "gateway", key: `503-${reason}` },
			}),
		);
	}
	for (const key of [
		"502-relay-down",
		"502-unsafe-redirect",
		"503-relay-not-installed",
		"404-unknown-host",
		"413-too-large",
		"400-get-body",
	]) {
		add(
			`gateway-${key}`,
			`The gateway answers its own \`${key}\` body.`,
			["S13/error"],
			() => ({
				projections: {},
				failure: { surface: "gateway", key },
			}),
		);
	}
	for (const key of [
		"401-login-required",
		"401-invalid-session",
		"403-cross-origin",
		"404-unknown-tunnel",
		"413-too-large",
		"503-radient-unavailable",
		"503-tunnel-unavailable",
		"530-cloudflare-1033",
		"502-cloudflare-origin",
	]) {
		add(
			`edge-${key}`,
			`The edge worker answers \`${key}\` before the request reaches the relay.`,
			["S13/error"],
			() => ({
				projections: {},
				failure: { surface: "edge", key },
			}),
		);
	}

	add(
		"relay-down-at-gateway",
		"The relay is up but the gateway cannot reach it: a local, fixable fault, not 'offline'.",
		["S13/error"],
		() => ({
			projections: {},
			failure: { surface: "gateway", key: "502-relay-down" },
		}),
	);

	/* ------------------------------------------------ the mesh half (S15) --
	 *
	 * The sessions-and-delegation parity's states (#2083 at `f5071030df`): the
	 * peers' rows, and the transfer route's answers. The peer rows are WIRE rows
	 * — the shape `mobile/mesh.py:remote_session_rows` publishes, with the
	 * local-only fields ABSENT (no cwd, no model, no local live marks) — and they
	 * are served only to a request that asked for them
	 * (`ScenarioWorld.peerRows`), which is what makes the both-transports rule
	 * measurable: a client that asks on the GET alone watches them vanish on the
	 * first stream repaint. */

	/** One remote row, as the relay shapes it: the phone's own fields plus the
	 *  flat locality block. The two clocks are ONE number — both `mtime` and
	 *  `created_at` are stamped from the peer's single `started` claim
	 *  (`session/peer_rows._started_epoch`) — frozen as the rest of the corpus
	 *  is; the old-build row carries the no-claim zeros. */
	const remoteRow = (overrides: Record<string, unknown>): Json => ({
		session_id: "9f2c1a7b0d3e",
		section: "active",
		pinned: false,
		conversation_name: "Deploy the staging stack",
		mtime: 1790724600.0,
		created_at: 1790724600.0,
		live_state: "",
		pending: null,
		locality: "remote",
		owner_device: "d_1f2e3d4c5b6a",
		owner_device_name: "Studio mini",
		reachable: true,
		unreachable_reason: "",
		placement: null,
		origin: null,
		last_synced_at: null,
		...overrides,
	});

	const meshRows = (): Json[] => [
		remoteRow({
			session_id: "9f2c1a7b0d3e",
			conversation_name: "Deploy the staging stack",
			live_state: "busy",
		}),
		remoteRow({
			session_id: "4c5d6e7f8091",
			conversation_name: "Nightly reconciliation",
			reachable: false,
			unreachable_reason: "it did not answer",
			live_state: "",
		}),
		remoteRow({
			session_id: "0a1b2c3d4e5f",
			conversation_name: "An old-build peer's session",
			section: "previous",
			// The no-claim pair: a non-number birth stamp reads as `0.0` at the
			// relay's boundary, and the row must paint NO time.
			mtime: 0.0,
			created_at: 0.0,
		}),
	];

	const meshWorld = (): ScenarioWorld => ({
		projections: { [liveIdle.session_id]: structuredClone(liveIdle) },
		peerRows: meshRows(),
	});

	add(
		"remote-conversation",
		"A remote-owned conversation through the connected relay's complete v1 viewer baseline, including historical image bytes and the ordinary composer. Synthetic owner metadata is never transport authority.",
		[],
		() => {
			const projection = structuredClone(liveIdle);
			projection.conversation_name = "Remote project notes";
			projection.transcript = [
				...projection.transcript,
				{
					...structuredClone(
						everyKind.transcript.find(
							(row) => row.kind === "user",
						) as TranscriptEntry,
					),
					id: "remote-user-image",
					text: "Can you check this image on the owner computer?",
					images: [{ index: 0, mime_type: "image/png" }],
				},
				{
					...structuredClone(
						everyKind.transcript.find(
							(row) => row.kind === "assistant",
						) as TranscriptEntry,
					),
					id: "remote-owner-answer",
					files: [
						{
							index: 3,
							filename: "retained-notes.txt",
							mime_type: "text/plain",
							bytes: new TextEncoder().encode(
								"Retained synthetic file bytes.\n",
							).length,
						},
					],
					text: "The conversation stays on the owner computer. You can read it and send instructions here.",
					images: [],
				},
			];
			// Negative control: an older owner's cached projection may still carry
			// Highlights metadata. The remote phone must not expose its previews.
			projection.supplements = {
				"remote-owner-answer": {
					...supplementBeat("done_populated"),
					anchor: "remote-owner-answer",
				},
			};
			return {
				projections: { [projection.session_id]: projection },
				rowOverridesById: {
					[projection.session_id]: {
						locality: "remote",
						owner_device: "synthetic-owner",
						owner_device_name: "Studio computer",
						reachable: true,
					},
				},
				remoteSessions: true,
			};
		},
	);

	add(
		"remote-highlights",
		"Owner-routed Highlight reads on the ordinary admitted relay URLs; the older remote-conversation scenario remains the negative control.",
		[],
		() => {
			const base = scenarios["remote-conversation"];
			if (!base) throw new Error("remote-conversation fixture is missing");
			const world = base.world();
			world.remoteSupplements = true;
			for (const projection of Object.values(world.projections ?? {})) {
				const beat = projection.supplements?.["remote-owner-answer"];
				if (beat)
					beat.sounds = [
						{
							attachment: "0123456789abcdef0123456789abcdef",
							mime: "audio/wav",
							title: "Generated chime",
							duration_s: 8,
						},
					];
			}
			return world;
		},
	);

	add(
		"remote-conversation-approval",
		"A remote-owned conversation stopped on a pending approval with its turn running. The v1 relay forwards only prompt/steer, so the phone must show the wait with no Approve/Deny and no Stop, and name the owner (PR #271 R1-1/U2).",
		[],
		() => {
			const projection = structuredClone(approvalFrame);
			projection.conversation_name = "Remote deploy check";
			return {
				projections: { [projection.session_id]: projection },
				rowOverridesById: {
					[projection.session_id]: {
						locality: "remote",
						owner_device: "synthetic-owner",
						owner_device_name: "Studio computer",
						reachable: true,
					},
				},
				remoteSessions: true,
			};
		},
	);

	add(
		"mesh-rows",
		"Another device's sessions: a busy reachable one, an unreachable one, and an old-build row whose clocks are the no-claim zeros — appended below the local row, and only for a client that asked `include_peers`.",
		["S15/mesh-remote", "S15/mesh-unreachable", "S15/move-pick"],
		() => meshWorld(),
	);

	add(
		"mesh-move-hold",
		"A move under way: the transfer route holds its answer, so the sheet's in-flight state is the one a person sees rather than a fabricated one.",
		["S15/move-progress"],
		() => ({
			...meshWorld(),
			transfer: { kind: "receipt", delayMs: 30_000 },
			/* THE CELL THAT FORCES THE GROUPED PLACEMENT (review round 10, m-4): its
			 *  iphone-se frames are the 247 pt rail pane at 200 % text, where a `99+`
			 *  count cannot sit beside the label with a mirror on both sides. */
			notifications: floodInbox("notifications-populated", 120),
		}),
	);

	add(
		"mesh-move-receipt",
		"The receipt: the route answers the phase transcript, which is the only claim about where the conversation now lives.",
		["S15/move-receipt"],
		() => ({ ...meshWorld(), transfer: { kind: "receipt" } }),
	);

	add(
		"mesh-move-busy",
		"A refused move: the source has a turn in flight (409 `busy`), so nothing changed and the id is RELEASED — the sheet's wait remedy, and the wire proof's release check, both need a refusal the journal did not keep.",
		["S15/move-busy"],
		() => ({
			...meshWorld(),
			transfer: {
				kind: "refused",
				status: 409,
				code: "busy",
				// The refusal's message is the source's idle reason verbatim
				// (mobility.py: "the source has a turn in flight; message is its
				// idle reason verbatim"), so the fixture states a plausible reason
				// rather than inventing a sentence shape of its own.
				message: "a turn is in flight",
			},
		}),
	);

	add(
		"mesh-move-unconfirmed",
		"No answer: the relay cannot be asked (503 `relay_unavailable`), so the outcome is UNKNOWN — re-read the row, never blind-retry.",
		["S15/move-unconfirmed"],
		() => ({
			...meshWorld(),
			transfer: {
				kind: "refused",
				status: 503,
				code: "relay_unavailable",
				message: "the relay is not running; start it with `lop network start`",
			},
		}),
	);

	/* ------------------------------------------------------------ store frames --
	 *
	 * The listing screenshots (`design/store-screenshots/`) are read by a person, not
	 * asserted against a marker, so their content has to read like somebody's own
	 * work. The corpus's default worlds cannot: the live captures say "Hello from the
	 * mock provider" and "Short turn 3: say something brief", which is harness text
	 * on a store frame. These scenarios are the SAME app rendering the SAME wire —
	 * they only swap which projection the relay serves, to the synthetic
	 * `every-entry-kind` conversation (a real project's transcript, provenance
	 * `synthetic`), and they exist so a capture can NAME its world (`--scenario`)
	 * rather than take whatever the registry's first match for a cell happens to be.
	 *
	 * They re-point no existing cell: `cellScenarios` takes the FIRST scenario that
	 * declares a cell, and each of these is declared after the world the audit matrix
	 * already pins. A run that pins one says so in its own record.
	 *
	 * What they deliberately do NOT fix is the route label a seeded web build shows
	 * (`127.0.0.1:<port>`): the app prints the connected route, and a served build's
	 * route IS the harness's origin. That is a property of capturing the web target,
	 * not of a fixture, and it is named in the store-screenshots README instead.
	 */
	const storeAccountRouting = JSON.parse(
		readFileSync(
			join(
				repoRoot,
				"src",
				"features",
				"settings",
				"__fixtures__",
				"account-routing.core.json",
			),
			"utf8",
		),
	) as Json;

	const storeEntry = (
		overrides: Partial<TranscriptEntry> & Pick<TranscriptEntry, "id" | "kind">,
	): TranscriptEntry => ({
		tool_call_id: "",
		tool_name: "",
		tool_state: "interrupted",
		summary: "",
		intent: "",
		diff_added: 0,
		diff_removed: 0,
		elapsed_s: 0.0,
		error: "",
		details: {},
		images: [],
		text: "",
		final: true,
		text_complete: true,
		...overrides,
	});

	const storeSubagentBase = everyKind.subagents[0];
	if (storeSubagentBase === undefined) {
		throw new Error("every-entry-kind fixture has no subagent row to clone");
	}

	/** Clean, production-plausible running session used across store & README frames:
	 *  short title (no middle truncation), realistic webhook retry work, no error
	 *  notices, no red image placeholders, and no mock-provider text. */
	const storeTranscript = (): SessionProjection =>
		projectionFrom(everyKind, {
			session_id: CAPTURED_SESSION,
			conversation_name: "API retry backoff",
			cwd: "~/work/payments-api",
			model_label: "anthropic/claude-opus-5",
			model_selector: "anthropic/claude-opus-5",
			effort: "high",
			effort_ladder: ["lo", "med", "hi"],
			streaming: true,
			activity: "running webhook retry tests",
			activity_started_s: 14.2,
			queued_count: 0,
			usage: { input_tokens: 16420, output_tokens: 2480 },
			cumulative_parent_cost: 0.42,
			subagent_cost: 0.11,
			context_tokens: 34200,
			context_window: 200000,
			transcript: [
				storeEntry({
					id: "m-store-1-user",
					kind: "user",
					text: "Audit the webhook client retries and cap exponential backoff at 30 seconds.",
				}),
				storeEntry({
					id: "m-store-1-read",
					kind: "tool",
					tool_call_id: "store-call-1",
					tool_name: "read",
					tool_state: "done",
					summary: "src/webhooks/client.ts",
					elapsed_s: 0.2,
				}),
				storeEntry({
					id: "m-store-1-edit",
					kind: "tool",
					tool_call_id: "store-call-2",
					tool_name: "edit",
					tool_state: "done",
					summary: "src/webhooks/client.ts",
					diff_added: 14,
					diff_removed: 4,
					elapsed_s: 0.4,
				}),
				storeEntry({
					id: "m-store-1-bash",
					kind: "tool",
					tool_call_id: "store-call-3",
					tool_name: "bash",
					tool_state: "done",
					summary: "pnpm test src/webhooks/client.test.ts",
					elapsed_s: 1.6,
				}),
				storeEntry({
					id: "m-store-1-assistant",
					kind: "assistant",
					text: "Capped exponential backoff at 30 s with full jitter across all three webhook dispatchers. All 18 retry unit tests pass.",
				}),
				storeEntry({
					id: "m-store-2-user",
					kind: "user",
					text: "Add metrics for exhausted retries and verify the timeout path.",
				}),
				storeEntry({
					id: "m-store-2-edit",
					kind: "tool",
					tool_call_id: "store-call-4",
					tool_name: "edit",
					tool_state: "done",
					summary: "src/webhooks/metrics.ts",
					diff_added: 9,
					diff_removed: 1,
					elapsed_s: 0.3,
				}),
				storeEntry({
					id: "m-store-2-bash",
					kind: "tool",
					tool_call_id: "store-call-5",
					tool_name: "bash",
					tool_state: "running",
					summary: "pnpm test src/webhooks",
					elapsed_s: 1.2,
				}),
				storeEntry({
					id: "m-store-2-assistant",
					kind: "assistant",
					text: "Added the retry_exhausted counter with provider labels and updated the timeout cases. Running the full webhook suite now.",
				}),
			],
			todos: [
				{
					name: "Backoff cap",
					items: [
						{ text: "Cap retry delay at 30 s", status: "done", reason: "" },
						{
							text: "Add full jitter to dispatchers",
							status: "done",
							reason: "",
						},
					],
				},
				{
					name: "Metrics",
					items: [
						{
							text: "Emit retry_exhausted counter",
							status: "done",
							reason: "",
						},
						{
							text: "Verify timeout test suite",
							status: "pending",
							reason: "",
						},
					],
				},
			],
			subagents: [
				{
					...structuredClone(storeSubagentBase),
					job_id: "job-timeout",
					label: "check timeout edge cases",
					status: "running",
					progress: "reading src/webhooks/timeout.ts",
					elapsed_s: 18.4,
					activity: "reading src/webhooks/timeout.ts",
				},
				{
					...structuredClone(storeSubagentBase),
					job_id: "job-headers",
					label: "audit retry headers",
					status: "completed",
					progress: "",
					result_text:
						"Retry-After header parsing verified across 4 providers.",
					elapsed_s: 11.2,
					activity: "",
				},
			],
		});

	add(
		"store-transcript",
		"Clean live coding session for storefront and README captures: short title, completed and running tool rows, tasks/subagents, and no fixture error notices.",
		["S5/populated"],
		() => ({
			projections: { [CAPTURED_SESSION]: storeTranscript() },
			models: rankedModels,
		}),
	);

	/** Multi-turn realistic conversation shared by `store-rail` and `store-search`:
	 *  clean turns with matching checkpoint IDs and realistic "retry" hits. */
	const storeMultiTurnTranscript = (): TranscriptEntry[] => [
		storeEntry({
			id: "m-rail-1-user",
			kind: "user",
			text: "Audit the webhook client and cap exponential retry backoff at 30 seconds.",
		}),
		storeEntry({
			id: "m-rail-1-tool",
			kind: "tool",
			tool_call_id: "rail-call-1",
			tool_name: "read",
			tool_state: "done",
			summary: "src/webhooks/client.ts",
			elapsed_s: 0.2,
		}),
		storeEntry({
			id: "m-rail-1-assistant",
			kind: "assistant",
			text: "Capped retry backoff at 30 s with full jitter across all three dispatchers and updated the backoff table.",
		}),
		storeEntry({
			id: "m-rail-2-user",
			kind: "user",
			text: "Check whether Retry-After headers override the local backoff delay.",
		}),
		storeEntry({
			id: "m-rail-2-tool",
			kind: "tool",
			tool_call_id: "rail-call-2",
			tool_name: "edit",
			tool_state: "done",
			summary: "src/webhooks/headers.ts",
			diff_added: 11,
			diff_removed: 3,
			elapsed_s: 0.4,
		}),
		storeEntry({
			id: "m-rail-2-assistant",
			kind: "assistant",
			text: "Parsed both numeric and HTTP-date Retry-After headers, clamped to the 30 s ceiling so upstream spikes cannot stall the worker.",
		}),
		storeEntry({
			id: "m-rail-3-user",
			kind: "user",
			text: "Add metrics for exhausted retry attempts and verify the timeout path.",
		}),
		storeEntry({
			id: "m-rail-3-tool",
			kind: "tool",
			tool_call_id: "rail-call-3",
			tool_name: "bash",
			tool_state: "done",
			summary: "pnpm test src/webhooks",
			elapsed_s: 1.9,
		}),
		storeEntry({
			id: "m-rail-3-assistant",
			kind: "assistant",
			text: "Added the retry_exhausted counter with provider labels. All 24 webhook unit and timeout tests pass.",
		}),
		storeEntry({
			id: "m-rail-4-user",
			kind: "user",
			text: "Summarize the rollout notes for the payments team.",
		}),
		storeEntry({
			id: "m-rail-4-assistant",
			kind: "assistant",
			text: "Rollout is backwards-compatible with existing queues: no migration required, and the new backoff cap activates per worker restart.",
		}),
	];

	add(
		"store-rail",
		"The checkpoint rail over a clean multi-turn store transcript: user dashes and completed ticks matching real conversation turns.",
		["S5/rail"],
		() => {
			const transcript = storeMultiTurnTranscript();
			return {
				projections: {
					[CAPTURED_SESSION]: projectionFrom(storeTranscript(), {
						streaming: false,
						activity: "",
						stop_reason: "completed",
						todos: [],
						subagents: [],
						transcript,
					}),
				},
				history: transcript,
				checkpoints: {
					session_id: CAPTURED_SESSION,
					index: { state: "ready", built_at: 1791528341.9458601 },
					checkpoints: [
						{
							id: "m-rail-1-user",
							kind: "user",
							turn: 1,
							ts: 1791527948.1,
							seq: 1,
							text: "Audit the webhook client and cap exponential retry backoff at 30 seconds.",
							outcome: null,
							naming: null,
						},
						{
							id: "m-rail-1-assistant",
							kind: "completion",
							turn: 1,
							ts: 1791527962.4,
							seq: 3,
							text: "Capped retry backoff at 30 s with full jitter across all three dispatchers.",
							outcome: "complete",
							naming: {
								state: "ready",
								name: "Cap retry backoff",
								summary:
									"Bounded webhook retry delay at 30 s with full jitter.",
							},
						},
						{
							id: "m-rail-2-user",
							kind: "user",
							turn: 2,
							ts: 1791528010.2,
							seq: 4,
							text: "Check whether Retry-After headers override the local backoff delay.",
							outcome: null,
							naming: null,
						},
						{
							id: "m-rail-2-assistant",
							kind: "completion",
							turn: 2,
							ts: 1791528044.8,
							seq: 6,
							text: "Parsed numeric and HTTP-date Retry-After headers, clamped to 30 s.",
							outcome: "complete",
							naming: {
								state: "ready",
								name: "Honor Retry-After",
								summary: "Clamped upstream Retry-After headers to the ceiling.",
							},
						},
						{
							id: "m-rail-3-user",
							kind: "user",
							turn: 3,
							ts: 1791528120.5,
							seq: 7,
							text: "Add metrics for exhausted retry attempts and verify the timeout path.",
							outcome: null,
							naming: null,
						},
						{
							id: "m-rail-3-assistant",
							kind: "completion",
							turn: 3,
							ts: 1791528198.0,
							seq: 9,
							text: "Added retry_exhausted counter; all 24 webhook tests pass.",
							outcome: "complete",
							naming: {
								state: "ready",
								name: "Retry metrics",
								summary: "Added retry_exhausted metrics and verified timeouts.",
							},
						},
						{
							id: "m-rail-4-user",
							kind: "user",
							turn: 4,
							ts: 1791528260.3,
							seq: 10,
							text: "Summarize the rollout notes for the payments team.",
							outcome: null,
							naming: null,
						},
						{
							id: "m-rail-4-assistant",
							kind: "completion",
							turn: 4,
							ts: 1791528310.7,
							seq: 11,
							text: "Rollout is backwards-compatible with existing queues.",
							outcome: "complete",
							naming: {
								state: "ready",
								name: "Rollout summary",
								summary: "No migration required; activates on worker restart.",
							},
						},
					],
				} as Json,
			};
		},
	);

	add(
		"store-search",
		"Clean multi-turn store transcript behind the in-conversation find sheet: realistic 'retry' matches with no synthetic step-spam rows.",
		["S5/find-results"],
		() => {
			const transcript = storeMultiTurnTranscript();
			return {
				projections: {
					[CAPTURED_SESSION]: projectionFrom(storeTranscript(), {
						streaming: false,
						activity: "",
						stop_reason: "completed",
						todos: [],
						subagents: [],
						transcript,
					}),
				},
				history: transcript,
			};
		},
	);

	/** Another computer's sessions, as a store frame shows them: reachable, one busy,
	 *  no refusal and no old-build row (`meshRows()`'s own two defects are deliberate
	 *  there and are not what "every computer's sessions, in one list" claims). The
	 *  first row keeps `meshRows()`'s id because `CELL_OPENERS` presses THAT row to
	 *  open the move sheet. */
	const storePeerRows = (): Json[] => [
		remoteRow({
			session_id: "9f2c1a7b0d3e",
			conversation_name: "Deploy the staging stack",
			live_state: "busy",
		}),
		remoteRow({
			session_id: "0a1b2c3d4e5f",
			conversation_name: "Index the vendor catalogue",
			owner_device: "d_7a8b9c0d1e2f",
			owner_device_name: "Laptop",
		}),
		remoteRow({
			session_id: "8b9c0d1e2f3a",
			conversation_name: "Render the launch film",
			owner_device: "d_3c4d5e6f7a8b",
			owner_device_name: "Build mini",
		}),
	];

	const storeMeshWorld = (): ScenarioWorld => ({
		projections: { [CAPTURED_SESSION]: storeTranscript() },
		peerRows: storePeerRows(),
	});

	add(
		"store-mesh",
		"The clean store session list with three other computers' sessions appended: reachable, one busy, none refused.",
		["S15/mesh-remote"],
		() => storeMeshWorld(),
	);

	/* The code frame's world: short title (no middle truncation), unique row IDs,
	 * zero placeholder images (no red squares), and fenced diff + markdown summary
	 * table + fenced TypeScript block all visible where the capture settles. */
	const storeDiffProjection = (): SessionProjection =>
		projectionFrom(richRowsFrame, {
			session_id: CAPTURED_SESSION,
			conversation_name: "Comment ID helper",
			cwd: "~/work/relay-client",
			model_label: "anthropic/claude-opus-5",
			model_selector: "anthropic/claude-opus-5",
			effort: "high",
			streaming: false,
			activity: "",
			stop_reason: "completed",
			queued_count: 0,
			todos: [],
			subagents: [],
			transcript: [
				storeEntry({
					id: "m-diff-1",
					kind: "user",
					text: "Show the comment ID helper patch and benchmark timings.",
				}),
				storeEntry({
					id: "m-diff-2",
					kind: "tool",
					tool_call_id: "diff-call-1",
					tool_name: "edit",
					tool_state: "done",
					summary: "src/relay/comments.ts",
					diff_added: 6,
					diff_removed: 2,
					elapsed_s: 0.3,
				}),
				storeEntry({
					id: "m-diff-3",
					kind: "assistant",
					text: "Updated the parser to guard nullable rows:\n\n```diff\n- const id = row.comment_id;\n+ const id = commentId(row);\n+ if (id !== null) emit(id);\n```\n",
				}),
				storeEntry({
					id: "m-diff-4",
					kind: "assistant",
					text: "Suite timings after the refactor:\n\n| Suite | Cases | Duration |\n| --- | --- | --- |\n| parser | 42 | 38 ms |\n| dispatch | 19 | 41 ms |\n",
				}),
				storeEntry({
					id: "m-diff-5",
					kind: "assistant",
					text: "Helper signature:\n\n```ts\nexport function commentId(row: Row) {\n\treturn row.comment_id ?? null;\n}\n```\n",
				}),
			],
		});

	add(
		"store-diff",
		"Clean code-and-diff store transcript: short title, fenced diff, summary table, and fenced TypeScript block visible in viewport.",
		["S5/rich-rows"],
		() => ({
			projections: {
				[CAPTURED_SESSION]: storeDiffProjection(),
			},
		}),
	);

	const storeApprovalProjection = (): SessionProjection =>
		projectionFrom(approvalExample, {
			session_id: CAPTURED_SESSION,
			conversation_name: "Release docs branch",
			cwd: "~/work/local-operator",
			model_label: "anthropic/claude-opus-5",
			model_selector: "anthropic/claude-opus-5",
			effort: "high",
			queued_count: 0,
			transcript: [
				storeEntry({
					id: "m-appr-1",
					kind: "user",
					text: "Rebase the docs branch on main and push the updated relay map.",
				}),
				storeEntry({
					id: "m-appr-2",
					kind: "tool",
					tool_call_id: "appr-call-1",
					tool_name: "bash",
					tool_state: "done",
					summary: "git rebase origin/main",
					elapsed_s: 0.6,
				}),
				storeEntry({
					id: "m-appr-3",
					kind: "assistant",
					text: "Rebased cleanly onto origin/main with no conflicts. Ready to update docs/relay-map on origin.",
				}),
				storeEntry({
					id: "m-appr-4",
					kind: "tool",
					tool_call_id: "appr-call-2",
					tool_name: "bash",
					tool_state: "composing",
					summary: "git push --force-with-lease origin docs/relay-map",
				}),
			],
		});

	add(
		"store-approval",
		"Clean destructive approval card for the storefront and README: short title, rebase context, and force-with-lease push approval.",
		["S8/approval"],
		() => ({
			projections: {
				[CAPTURED_SESSION]: storeApprovalProjection(),
			},
		}),
	);

	/* Clean Home composer world: realistic running session behind the drawer,
	 * ranked model catalogue, and computer default so the model/effort chips show
	 * real labels instead of `n/a`. */
	add(
		"store-home",
		"The home composer, idle, with the relay's ranked model catalogue and computer default behind its model and effort chips.",
		["S4/idle"],
		() => ({
			projections: { [CAPTURED_SESSION]: storeTranscript() },
			models: rankedModels,
			modelDefault: {
				selector: "anthropic/claude-opus-5",
				provider: "anthropic",
				model_id: "claude-opus-5",
				effort: "high",
			},
			directories: {
				home: "/Users/demo",
				default: "/Users/demo/work/payments-api",
				recent: [
					"/Users/demo/work/payments-api",
					"/Users/demo/work/relay-client",
					"/Users/demo/work/local-operator",
				],
				tmp: "/private/tmp",
			},
		}),
	);

	add(
		"store-move-receipt",
		"The store transcript's move receipt: the route's phase transcript over the same three peers.",
		["S15/move-receipt"],
		() => ({ ...storeMeshWorld(), transfer: { kind: "receipt" } }),
	);

	add(
		"store-session-list",
		"Clean multi-session drawer for README reference captures: running, waiting on approval, and recent sessions with realistic models.",
		["S15/populated"],
		() => {
			const running = storeTranscript();
			const waiting = projectionFrom(storeApprovalProjection(), {
				session_id: syntheticSessionId("store-waiting"),
				conversation_name: "Release docs branch",
				cwd: "~/work/local-operator",
				model_label: "anthropic/claude-sonnet-4-6",
				model_selector: "anthropic/claude-sonnet-4-6",
			});
			const older1 = projectionFrom(storeDiffProjection(), {
				session_id: syntheticSessionId("store-older-1"),
				conversation_name: "Comment ID helper",
				cwd: "~/work/relay-client",
				streaming: false,
				activity: "",
			});
			const older2 = projectionFrom(storeDiffProjection(), {
				session_id: syntheticSessionId("store-older-2"),
				conversation_name: "Migrate billing webhooks",
				cwd: "~/work/payments-api",
				model_label: "anthropic/claude-sonnet-4-6",
				model_selector: "anthropic/claude-sonnet-4-6",
				streaming: false,
				activity: "",
			});
			const older3 = projectionFrom(storeDiffProjection(), {
				session_id: syntheticSessionId("store-older-3"),
				conversation_name: "Audit webhook timeouts",
				cwd: "~/work/payments-api",
				model_label: "anthropic/claude-opus-5",
				model_selector: "anthropic/claude-opus-5",
				streaming: false,
				activity: "",
			});
			return {
				projections: {
					[running.session_id]: running,
					[waiting.session_id]: waiting,
					[older1.session_id]: older1,
					[older2.session_id]: older2,
					[older3.session_id]: older3,
				},
				rowOverridesById: {
					[older1.session_id]: {
						live_state: "idle",
						last_activity_at: "2026-12-04T18:20:00Z",
					},
					[older2.session_id]: {
						live_state: "idle",
						last_activity_at: "2026-12-03T15:10:00Z",
					},
					[older3.session_id]: {
						live_state: "idle",
						last_activity_at: "2026-12-01T11:45:00Z",
					},
				},
			};
		},
	);

	add(
		"store-settings",
		"Clean connected Settings world for README reference captures: serves the canonical account-routing setting so no unavailable banner renders.",
		[],
		() => ({
			projections: { [CAPTURED_SESSION]: storeTranscript() },
			models: rankedModels,
			accountRouting: storeAccountRouting,
		}),
	);

	/* Inline charts store frame: renders one user question, a concise assistant
	 * summary, and one full dual-axis inline chart ("Throughput and latency")
	 * so the entire turn fits between header and composer on iPhone 6.9, iPad
	 * 13, and Play phone with zero clipping and no scrollbar.
	 * Declares S5/populated after all audit scenarios so first-match audit worlds
	 * and plan-figures cell counts stay unchanged. */
	add(
		"store-charts",
		"Clean inline-charts session for storefront captures: user question, concise takeaway, and one full interactive dual-axis inline chart.",
		["S5/populated"],
		() => {
			const projection = projectionFrom(liveIdle, {
				conversation_name: "Throughput and latency",
				cwd: "~/work/payments-api",
				model_label: "anthropic/claude-opus-5",
				model_selector: "anthropic/claude-opus-5",
				effort: "high",
			});
			const assistant = projection.transcript.find(
				(row) => row.kind === "assistant",
			);
			if (!assistant) {
				throw new Error("store-charts needs an assistant row");
			}
			const chartPayload = inlineChartExamples[inlineChartExamples.length - 1];
			if (!chartPayload) {
				throw new Error("store-charts needs an inline chart example");
			}
			const id = "store-charts-reply";
			projection.transcript = [
				storeEntry({
					id: "store-charts-user",
					kind: "user",
					text: "Compare webhook throughput and p95 latency across this week's rollout.",
				}),
				storeEntry({
					id: "store-charts-summary",
					kind: "assistant",
					text: "Throughput peaked Tuesday at 800 req/min while p95 latency fell to 6 ms after batching enabled.",
				}),
				{
					...assistant,
					id,
					text: chartPayload.title,
				},
			];
			return {
				projections: { [projection.session_id]: projection },
				inlineUi: {
					sessionId: projection.session_id,
					messages: {
						[id]: {
							version: 1,
							text: "",
							widgets: [
								{
									offset: 0,
									payload: chartPayload,
								},
							],
						},
					},
				},
				models: rankedModels,
			};
		},
	);

	/* ------------------------------------------------------- turn supplements -- */

	/* The C0 contract fixtures, read where they live (see fixtures/supplements/
	 * README.md): the row's `payload.details` IS the projection's wire beat, so a
	 * cell renders the same bytes the other three surfaces render. Only the
	 * anchor is rewritten — the map is keyed by the anchor the beat carries, and
	 * these must name THIS transcript's final answer. */
	const SUPPLEMENT_ANCHOR = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

	const supplementBeat = (name: string): Record<string, unknown> => {
		const row = JSON.parse(
			readFileSync(
				join(repoRoot, "fixtures", "supplements", "rows", `${name}.json`),
				"utf8",
			),
		) as { payload: { details: Record<string, unknown> } };
		return { ...row.payload.details, anchor: SUPPLEMENT_ANCHOR };
	};

	/** The world every supplement cell starts from: the live capture's own
	 *  session (so the `/session/{id}` route and every other S5 fact hold) plus
	 *  one final answer that the beats anchor to. */
	const supplementWorld = (beats: Record<string, unknown>[]): ScenarioWorld => {
		const base = structuredClone(liveIdle);
		const template = base.transcript.find((row) => row.kind === "assistant");
		if (template === undefined) {
			throw new Error("the live-idle fixture has no assistant row to clone");
		}
		const answer = {
			...template,
			id: SUPPLEMENT_ANCHOR,
			text: "Sweep's green across every region. The per-region numbers and the raw bench data are below.",
			final: true,
			text_complete: true,
		};
		const projection = projectionFrom(base, {
			transcript: [
				...base.transcript.filter((row) => row.id !== SUPPLEMENT_ANCHOR),
				answer,
			],
			supplements: Object.fromEntries(
				beats.map((beat) => [String(beat.anchor), beat]),
			),
		});
		return { projections: { [projection.session_id]: projection } };
	};

	add(
		"supplement-preparing",
		"A running highlight: the callouts are up and the quiet preparing line carries Adjust… and Cancel beside it (S5/supplement-preparing).",
		["S5/supplement-preparing"],
		() => supplementWorld([supplementBeat("queued_stale")]),
	);

	add(
		"supplement-populated",
		"A settled highlight: two callout rows, three more behind the disclosure, and one generated graphic in its frame (S5/supplement-populated).",
		["S5/supplement-populated"],
		() => supplementWorld([supplementBeat("done_populated")]),
	);

	add(
		"supplement-files",
		"Files only: callout rows plus the `N more files` disclosure, no graphic (S5/supplement-files).",
		["S5/supplement-files"],
		() =>
			supplementWorld([
				{ ...supplementBeat("done_populated"), components: [] },
			]),
	);

	add(
		"supplement-inline-image",
		"A recorded Markdown image between headings, served by the authenticated supplement file route (no capture cell yet).",
		[],
		() => {
			const world = supplementWorld([
				{
					...supplementBeat("done_empty"),
					job: "inline-image-job",
					version: 1,
					files: [
						{
							path: "artifacts/guide.png",
							name: "guide.png",
							kind: "image",
							size_bytes: 68,
							mtime: 0,
							why: "linked_in_answer",
							linked_in_answer: true,
							pinned: true,
						},
					],
					files_more: 0,
					more: [],
					components: [],
					sounds: [],
					withheld: [],
				},
			]);
			const projection = Object.values(world.projections ?? {})[0];
			if (projection === undefined)
				throw new Error("supplement-inline-image needs a projection");
			projection.cwd = "/workspace";
			const answer = projection.transcript.find(
				(row) => row.id === SUPPLEMENT_ANCHOR,
			);
			if (answer === undefined)
				throw new Error("supplement-inline-image needs its anchored answer");
			answer.text =
				"## Before\n\n![Guide](/workspace/artifacts/guide.png)\n\n### After";
			return world;
		},
	);

	/* Highlights deliverables (the highlights contract's row shape, ADDITIVE to
	   the vendored C0 rows, which predate it and stay byte-exact): two written
	   sounds in the two-column grid, a written video tile beside the callouts,
	   and the never-silent withheld line. No capture cell claims it yet
	   (`shows` is empty) — it exists so a reviewer can reach the state. */
	add(
		"supplement-deliverables",
		"A settled highlight carrying the turn's written deliverables: two sounds in a grid, a video tile, and `2 files not shown: …` (no capture cell yet).",
		[],
		() => {
			const base = supplementBeat("done_populated");
			return supplementWorld([
				{
					...base,
					components: [],
					files: [
						...(Array.isArray(base.files) ? base.files.slice(0, 1) : []),
						{
							path: "~/picks/demo.mp4",
							name: "demo.mp4",
							kind: "video",
							size_bytes: 48213,
							mtime: 0,
							why: "written",
							pinned: true,
						},
					],
					files_more: 0,
					more: [],
					sounds: [
						{
							attachment: "0123456789abcdef0123456789abcdef",
							mime: "audio/wav",
							title: "rain-loop.wav",
							duration_s: 8,
							path: "~/picks/rain-loop.wav",
							origin: "file",
						},
						{
							attachment: "fedcba9876543210fedcba9876543210",
							mime: "audio/wav",
							title: "Door chime",
							duration_s: 8,
						},
					],
					withheld: [
						{ name: "id_rsa", reason: "sensitive" },
						{ name: "report.pdf", reason: "outside" },
					],
				},
			]);
		},
	);

	add(
		"supplement-failed",
		"The one quiet line a failed run leaves: `Couldn't prepare highlights` with Retry (S5/supplement-failed).",
		["S5/supplement-failed"],
		() => supplementWorld([supplementBeat("failed")]),
	);

	add(
		"supplement-empty",
		"A settled `done` highlight with nothing to show: the block paints nothing at all (S5/supplement-empty).",
		["S5/supplement-empty"],
		() => supplementWorld([supplementBeat("done_empty")]),
	);

	return scenarios;
}

/**
 * Names a caller may pass to `--scenario` that are NOT relay states.
 *
 * These are the *app's* connection states, and a test author will reasonably try
 * them: the app distinguishes "no tunnel", "computer offline" and "relay down"
 * in its copy, while the relay sees only the HTTP answer underneath. Resolving
 * them here is what makes the mock answer the state a person would name.
 */
export const AUTH_ALIASES: Record<string, string | null> = {
	// The app's own connection states, which are not relay states at all.
	"no-tunnel": "edge-530-cloudflare-1033",
	"computer-offline": "edge-530-cloudflare-1033",
	"relay-down": "gateway-502-relay-down",
	"wrong-password": null, // handled by --password, not a scenario
	"expired-session": "edge-401-login-required",
};

/**
 * Resolve a `--scenario` value through the aliases above.
 *
 * Returns the canonical scenario name, or the input unchanged when it is neither
 * an alias nor a scenario — the caller reports the unknown name. A `null` entry
 * throws here, naming why: an alias that silently did nothing would be worse
 * than no alias at all.
 */
export function resolveScenarioName(
	requested: string,
	scenarios: ScenarioRegistry,
): string {
	if (scenarios[requested] !== undefined) return requested;
	if (!(requested in AUTH_ALIASES)) return requested;
	const mapped = AUTH_ALIASES[requested];
	if (mapped === null || mapped === undefined) {
		throw new Error(
			`'${requested}' is not a relay state: it is an app-side state with no answer of its own. ` +
				"For the wrong-password case, pass a different --password.",
		);
	}
	if (scenarios[mapped] === undefined) {
		throw new Error(
			`alias '${requested}' points at '${mapped}', which is not a registered scenario`,
		);
	}
	return mapped;
}

export const scenarioNames = (scenarios: ScenarioRegistry): string[] =>
	Object.keys(scenarios).sort();
