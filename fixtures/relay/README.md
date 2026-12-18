# Relay fixtures

Real and synthetic wire samples for the native client's tests. Every file here
is either **captured from a running relay** (live) or **constructed from the type
definitions** (synthetic) — and **every file says which in its own top-level
`provenance` object**, so a sample that is vendored or renamed on its own still
carries its origin:

```json
"provenance": {
  "kind": "live",            // or "synthetic"
  "relay_ref": "local-operator 52c1df35",
  "captured_at": "2026-09-29", // live only
  "how": "..."                 // live: how it was captured; synthetic: how it was built
}
```

The `provenance` field is the authority. The directory a file sits in and the
index below are conveniences; **if the two ever disagree, the field wins** — a
hand-built sample mistaken for a captured one is how a test starts asserting the
wrong wire.

Read [`../../docs/relay/contract.md`](../../docs/relay/contract.md) for what each
sample means; this file is only about provenance and reproduction.

The tree is currently **167 fixtures — 149 live, 18 synthetic** — plus this
README. The split is counted from `provenance.kind` in the files themselves
rather than typed here, so it cannot drift from them. (The previous line said
154/141/13; the committed tree had drifted to 158/141/17 unremarked, and the
eight live child-op samples added by PR #417 make 166/149/17, and the ask-rules
vectors make 167/149/18 — counted with `find fixtures/relay -name '*.json'` and
`provenance.kind`, not assumed.)

The child-op samples (`command-child-*`, PR #417 agent review round 1 B1/M1/m4)
are a sixth recipe: the REAL relay route (`MobileDaemon` + `build_app` on an
isolated HOME/config) answering `POST …/command` for the subagent-messaging
family, with the runtime hop in-process — the real `SubagentComms` on core's
own `ComposerChild` test double, acks shaped by the runtime server's
`_child_ack`. Each file's `provenance.how` says so; the bodies are
byte-identical to the ones the round-1 reviewer observed against a full
`RuntimeServer`, which is the claim a reader needs. They exist because the mock
served two shapes the relay never sends — a flat `child_status` and a
`child_pause` ack without `outcome` — and the client shipped against them.

**Seven refs are represented, deliberately.** The bulk of the live captures were
taken at local-operator `52c1df35`; the session-state receipts (`ended`,
`degraded`) were added by #1784, so the captures that show them are taken at
`fc851a94e`; and the push/ack-sync samples (the frame-level `unread` block, the
handle-resolution route, and the superseded-token refusal) are taken at
`ca0569855`, where S1/S2/S4 shipped. Each file's `provenance.relay_ref` names its
own, and no capture was restamped to look newer than it is.

The config stream's synthetic sample (`synthetic/sse-config-frame.json`, wave-5
slice D) names `e5b317644` — the shared builder's ref at PR #2218's merge — for
a frame whose live capture awaits the route's release.

The projects WRITE samples (`projects-created`, `projects-create-refused`,
`projects-create-invalid`, `projects-delete-refused`, `projects-deleted`,
`projects-milestone`, `projects-milestone-dated`, `projects-milestone-cleared`,
`projects-milestone-removed`,
`projects-milestone-refused`) are a fourth: they were captured on the same
`scripts/mobile_projects_fixture.py` recipe as the projects READS, at a
local-operator worktree whose `mobile/projects.py` and `mobile/daemon.py` were
byte-identical to `origin/main` when the capture ran. Their `provenance.how`
records that rather than a bare ref, because the sha they name is the worktree's
and the claim a reader needs is about the ROUTE.

The schedules samples (`schedules-empty`, `schedules-populated`,
`schedules-truncated`, `schedules-read-error`) are a fifth: captured at
`5e59e0cd06` — the merge of #2061, the route's own — from an isolated
`build_app(MobileDaemon)` daemon on loopback with the stores seeded in their own
JSON shapes (the `wakes/store.py` and `monitors/store.py` indexes), plus one
capture with the wakes directory at mode `000` so `read_error` is the store's
own flag rather than a written-in one.

The checkpoint samples (`checkpoints-ready`, `checkpoints-deep`,
`checkpoints-building`, `checkpoints-empty`, `checkpoints-error`, the two
history pages and the four projection seeds) are a sixth: captured at
`ae6c9eb6` — the merge of local-operator #2068, the route's own — from an
isolated `lop mobile serve` daemon driving REAL conversations over
`POST /api/sessions/{id}/command` (`hosting=test/model_name=mock`): four
sessions (8 turns settled; 50 turns deep; started-never-prompted; two turns
with the journal at mode `000` before its first scan) so no field of the
manifest was written by hand. The `building` sample is a live in-flight scan
caught by a second overlapping poll — it carries the PREVIOUS scan's 100
entries, which is exactly what the wire documents for that state.

The conversation-tag samples (`tags-empty`, `tags-populated`,
`session-tags-assigned`, `session-tags-cleared`, `session-tags-unknown-tag`,
`session-tags-unknown-session`, `list-with-tags`, `past-with-tags`,
`search-with-tags`, `sessions-tags`) are a seventh: captured at the
**installed local-operator 0.82.3 release**, which carries PR #2625, from an
isolated `lop mobile serve` (`HOME` + `LOCAL_OPERATOR_CONFIG_DIR` redirected,
`LO_MOBILE_NO_DIAL=1`, own ephemeral port) with one durable conversation
seeded on disk and its two categories written through the store's own
`write_categories`. The `sessions-tags` frame is the `sessions` SSE seed from
the same run. All ten are live; none needed a synthetic stand-in, because the
route's refusals (the store's `422`, the unknown-session `404`) are reachable
without a provider.

## Provenance

The live samples were captured on 2026-09-29 from an **isolated** `lop mobile`
daemon running local-operator `origin/main` @ `52c1df35`:

- an isolated root (`HOME` and `LOCAL_OPERATOR_CONFIG_DIR` both redirected to a
  fresh directory, per the isolation rules in local-operator's `AGENTS.md`),
- its own ephemeral port — **never the operator's 4098** — with every `CMUX_*`
  and inherited `LOP_*` variable stripped,
- `LOP_MOBILE_PASSWORD` read from a `0600` file in that root and never echoed,
- `values: {hosting: test, model_name: mock}` so a real `Session` runs a real
  agent loop over a deterministic provider (`local_operator/providers/clients.py`
  `MockClient` — `[tool]`, `[bash:N]` and `[refuse]` in the last user message
  trigger a tool call, a real `bash` sleep, or a refusal). No provider
  credentials were used and no network was reached.
- the daemon was stopped by pid and the root deleted afterwards; the operator's
  live daemon, tunnel connector and sessions were never touched.

A second campaign — 2026-10-03, same recipe, from a clean worktree of
`origin/main` @ `ca0569855` where push/ack-sync S1/S2/S4 had shipped — produced
the notification-path samples: the `unread` block on a real list frame
(`sessions-with-unread.json`), a machine-minted handle resolved through
`/api/push/conversation/{handle}` (`push-conversation-ok.json`), an unknown
handle's clean 404 (`push-conversation-unknown.json`), and a REAL superseded
token's 409 (`seen-superseded.json` — two mock-provider completions were driven,
so the first completion's token was genuinely replaced; acknowledging the stale
token is what produced the refusal).

Redaction applied to every live file: the isolated home path is shown as `~`, the
portal password appears nowhere (the `Set-Cookie` value is replaced with a
placeholder), and no personal hostnames, account ids or tokens are present. The
cookie header in `login-success.json` was rewritten by hand to
`lop_mobile=<expiry>.<hmac-sha256-hex>`.

### Reproducing the live capture

```sh
ISO=$(mktemp -d "$LOCAL_OPERATOR_SCRATCHPAD/iso.XXXX")
mkdir -p "$ISO/.local-operator"; chmod 700 "$ISO"
printf 'values:\n  hosting: test\n  model_name: mock\n  tool_approval_mode: ask\n' \
  > "$ISO/.local-operator/config.yml"
umask 077
python -c 'import secrets;print(secrets.token_urlsafe(24),end="")' > "$ISO/pw"
PORT=$(python -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')

env -i HOME="$ISO" LOCAL_OPERATOR_CONFIG_DIR="$ISO/.local-operator" \
    PATH="$PATH" TERM=xterm-256color \
    LOCAL_OPERATOR_NO_NOTIFICATIONS=1 LOCAL_OPERATOR_NO_DESKTOP_LAUNCH=1 \
    LOP_MOBILE_PASSWORD="$(cat "$ISO/pw")" \
    <local-operator>/.venv/bin/python -m local_operator.mobile.service --port "$PORT" &

curl -s "http://127.0.0.1:$PORT/healthz"
curl -s -c jar -d "password=$(cat "$ISO/pw")" "http://127.0.0.1:$PORT/login"   # 303 + Set-Cookie
curl -s -b jar "http://127.0.0.1:$PORT/api/sessions"
```

`tool_approval_mode: ask` is what makes an approval gate appear without
inventing anything; `hosting: test` is what makes turns deterministic.
`POST /api/sessions` (start) then `POST /api/sessions/{id}/command` with
`{"op":"prompt","command_id":"<uuid4>","text":"run it [bash:20]"}` reproduces the
pending-approval frame.

The notification-path samples are the same recipe plus two turns:

- `POST /api/sessions/start` `{"cwd": "<the isolated home>"}`, then two
  `POST /api/sessions/{id}/command` prompts (plain text — a mock completion
  needs no tool trigger), waiting for each turn to finish;
- `GET /api/attention/unread`: after the first completion it carries the row's
  `push_handle` (the first build that serves a row mints the key) and the
  completion's `completion_token`;
- the second completion supersedes the first token, so acknowledging the FIRST
  token answers `409` + `superseded_completion_token` (`seen-superseded.json`);
- `GET /api/push/conversation/{push_handle}` answers `200 {"session_id": …}`,
  and a handle this machine did not mint answers the clean
  `404 "unknown conversation handle"`.

## Index

### HTTP responses (`http/`)

| File | Route | Status | Notes |
| --- | --- | --- | --- |
| `healthz.json` | `GET /healthz` | 200 | unauthenticated; carries `version: 5` |
| `unauth-api-sessions.json` | `GET /api/sessions` | 401 | the API auth failure |
| `unauth-index.json` | `GET /` | 303 | the HTML redirect to `/login` |
| `login-wrong-password.json` | `POST /login` | 401 | **HTML**, not JSON |
| `login-cross-origin.json` | `POST /login` | 403 | foreign `Origin` |
| `login-success.json` | `POST /login` | 303 | cookie value placeholder |
| `logout.json` | `GET /logout` | 303 | cookie cleared + `Clear-Site-Data: "storage"` |
| `mutation-cross-origin.json` | `POST /api/sessions/start` | 403 | the same-origin rule |
| `sessions-empty.json` | `GET /api/sessions` | 200 | empty list, `capabilities` |
| `sessions-with-unread.json` | `GET /api/sessions` | 200 | one unread conversation: the top-level `unread` block (S1) beside the row it counts |
| `commands.json` | `GET /api/commands` | 200 | the slash list |
| `models.json` | `GET /api/models` | 200 | `[]` on a relay with no credentials |
| `directories.json` | `GET /api/directories` | 200 | home / recent / tmp |
| `past-empty.json`, `past-with-rows.json` | `GET /api/sessions/past` | 200 | with and without rows |
| `search-empty.json`, `search-hit.json` | `GET /api/sessions/search?q=` | 200 | `body_match` |
| `start-session.json`, `start-session-2.json` | `POST /api/sessions/start` | 200 | `{ok, pid, session_id}` |
| `start-bad-cwd.json` | `POST /api/sessions/start` | 400 | cwd outside home/tmp |
| `resume-unknown.json`, `resume-no-id.json` | `POST /api/sessions/resume` | 404 / 400 | |
| `history-ok.json`, `history-unknown.json`, `history-bad-limit.json` | `GET /api/sessions/{id}/history` | 200 / 404 / 200 | the bad-limit case silently falls back to 80 |
| `image-ok.json`, `image-bad-index.json`, `image-missing-entry-param.json`, `image-unknown-entry.json` | `GET /api/sessions/{id}/image` | 200 / 404 / 400 / 404 | the 200 body records size + mime instead of the bytes |
| `seen-real-token.json`, `seen-missing-token.json`, `seen-unknown-session.json`, `seen-superseded.json` | `POST /api/sessions/{id}/seen` | 200 / 422 / 404 / 409 | the 409 is a REAL superseded token's refusal (`code: superseded_completion_token`) |
| `push-conversation-ok.json`, `push-conversation-unknown.json` | `GET /api/push/conversation/{handle}` | 200 / 404 | the machine-minted handle → session id (S2); the 404 is the clean 'unknown conversation handle' |
| `pin-true.json`, `pin-not-bool.json`, `pin-unknown.json` | `POST /api/sessions/{id}/pin` | 200 / 422 / 404 | read-back semantics |
| `tags-empty.json`, `tags-populated.json` | `GET /api/tags` | 200 | the shared catalogue (empty, and registry order with `conversations` counts) |
| `session-tags-assigned.json`, `session-tags-cleared.json`, `session-tags-unknown-tag.json`, `session-tags-unknown-session.json` | `PUT /api/sessions/{id}/tags` | 200 / 200 / 422 / 404 | the canonical read-back in assignment order; clearing is `{tags: [], primary: null}`; the 422 is the store's own sentence, the 404 is an id with no durable directory |
| `list-with-tags.json`, `past-with-tags.json`, `search-with-tags.json` | `GET /api/sessions`, `/past`, `/search` | 200 | the same row's `tags`/`primary` pair on all three list surfaces |
| `subagent-unknown.json`, `subagent-history-unknown.json` | `…/agents/{job}` | 404 | |
| `command-prompt-ok.json`, `command-prompt-duplicate.json`, `command-prompt-tool.json`, `command-prompt-image.json`, `command-steer-queued.json`, `command-abort.json`, `command-no-origin-post.json` | `POST /api/sessions/{id}/command` | 200 | the receipt ladder |
| `command-prompt-wake-durable.json` | `POST …/command` on a reaped conversation | 200 | the wake path |
| `command-unknown-op.json`, `command-bad-json.json`, `command-body-not-object.json`, `command-invalid-op-missing.json`, `command-invalid-uuid.json`, `command-missing-command-id.json`, `command-approval-bad-shape.json`, `command-unknown-session.json` | `POST …/command` | 422 / 400 / 409 | the validation surface |
| `op-ping.json`, `op-snapshot.json`, `op-set-effort-rung.json`, `op-slash-help.json`, `op-slash-result-goal.json`, `op-recall-steer-unknown.json`, `op-new-conversation.json`, `op-resume-session.json`, `op-cancel.json`, `op-prompt-empty-text-with-image.json`, `op-prompt-images-not-list.json`, `op-steer-bad-input-mode.json` | `POST …/command` | 200 / 422 | one file per op, including the two refused ops |
| `operator-challenge-bad-action.json`, `operator-challenge-unknown-session.json` | `POST …/operator/challenge` | 422 / 409 | |
| `pair-no-code.json`, `pair-bad-spki.json`, `pair-status-unknown-device.json`, `pair-status-bad-id.json` | `POST /api/pair`, `GET /api/pair/{id}` | 403 / 200 | |
| `transcribe-missing-audio.json`, `transcribe-bad-mime.json`, `transcribe-413-declared.json` | `POST /api/transcribe` | 422 / 413 | the 413 was produced by declaring a 30 MB `Content-Length` on a raw socket |
| `provenance` | object | **required in every fixture** — `kind` (`live`/`synthetic`), `relay_ref`, `captured_at`/`how` for live, `modelled_on`/`why` for synthetic. The in-file field, not the path, is the authority |
| `list_row_live.json` | `GET /api/sessions` | 200 | the "before" sample for the ended pair: a running session's row (`ended: false`, `subagents_running: 0`) |
| `list_row_ended.json` | `GET /api/sessions` | 200 | the same row ~8 s after its runtime was SIGKILLed: **`ended: true`**, `subagents_running: null`, and `section: "active"` because the completion is still unseen |
| `projects-empty.json` | `GET /api/projects` | 200 | the empty arm: no projects yet |
| `projects-list.json`, `projects-detail.json` | `GET /api/projects`, `GET /api/projects/{key}` | 200 | the six-project seeded store: every status (`active`/`paused`/`done`/`archived`), stale and fresh progress, a live and a stopped link, and the three derived milestone states |
| `projects-not-found.json` | `GET /api/projects/{key}` | 404 | `project_not_found` carrying the relay's own sentence and its prefix-matched near-miss |
| `schedules-empty.json` | `GET /api/schedules` | 200 | the empty arm: both families readable, nothing armed |
| `schedules-populated.json` | `GET /api/schedules` | 200 | wakes armed / overdue / stale / dormant (stopped) / ghost (no session on disk) with a hidden patience timer; monitors armed / dormant / disabled / expired, one never-checked watch and one unavailable episode |
| `schedules-truncated.json` | `GET /api/schedules` | 200 | 205 wake-carrying conversations against `WAKE_LIST_LIMIT = 200`: `truncated: true`, `total: 205`, 200 entries — kept whole, not trimmed |
| `schedules-read-error.json` | `GET /api/schedules` | 200 | the wakes index unreadable (directory mode `000`): `wakes.read_error: true` with empty entries while the monitors family stays readable — the two answers that must never collapse into one |
| `checkpoints-ready.json` | `GET /api/sessions/{id}/checkpoints` | 200 | a settled 8-turn conversation: 16 ticks (`user`/`completion`), every outcome `complete`, every naming `pending` — the rail's full vocabulary in its common state |
| `checkpoints-deep.json` | `GET /api/sessions/{id}/checkpoints` | 200 | 50 turns, 100 ticks, `seq` 3..250 — far beyond the phone's 80-row tail window, which is the whole point of the route (compare the `checkpoints-deep-history*` pages: 19 of these ticks are for rows NO loaded window holds) |
| `checkpoints-building.json` | `GET /api/sessions/{id}/checkpoints` | 200 | a scan IN FLIGHT: `index.state: "building"` with the previous scan's 100 entries attached — caught live by a second overlapping poll while the first awaited its first-paint budget |
| `checkpoints-empty.json` | `GET /api/sessions/{id}/checkpoints` | 200 | a session started and never prompted: `ready`, `built_at: null`, no ticks — genuinely empty, which must never render as a failure |
| `checkpoints-error.json` | `GET /api/sessions/{id}/checkpoints` | 200 | the journal `chmod 000` before its first scan: `index.state: "error"`, no ticks — the state that must never render as "no checkpoints" |
| `checkpoints-deep-history.json`, `checkpoints-deep-history-older.json` | `GET /api/sessions/{id}/history[?before=]` | 200 | the deep conversation's two pages: the before-less newest 80 (what the app's first read receives) and, with `before=`, the oldest 20 — together the full 100-row journal as the phone can reach it |
| `checkpoints-ready-history.json` | `GET /api/sessions/{id}/history` | 200 | the settled conversation's whole history (every entry fits the page; `has_more: false`) |
| `mark-png.json` | `HEAD /mark.png` | 200 | the brand asset, deliberately unauthenticated |
| `command-set-effort-bad.json`, `command-set-model-unknown.json`, `command-slash-unknown.json` | `POST …/command` | 422 / 200 / 422 | three refusals a model sheet and a slash sheet must render |
| `command-child-status.json`, `command-child-status-paused.json` | `POST …/command` `{op: child_status}` | 200 | the payload rides `status` (`{ok, status: {…}}`), never the ack's top level; a running child with its effort rungs, and a paused one with none |
| `command-child-input-injected.json`, `command-child-input-resumed.json` | `POST …/command` `{op: child_input}` | 200 | `outcome: injected` under the same id; `outcome: resumed` under a NEW `job_id` with `resumed_from` |
| `command-child-pause.json`, `command-child-set-model.json` | `POST …/command` `{op: child_pause}` / `{op: child_set_model}` | 200 | the pause receipt carries `job_id` and `outcome: paused`; the model receipt carries `model_label` and `effort` |
| `command-child-not-live.json`, `command-child-unknown-job.json` | `POST …/command` on a settled/paused child without `resume`, and on an unknown job | 409 / 404 | `code: child_not_live` + `resumable`; `code: unknown_job` |
| `prompt-image-2.json`, `prompt-image-3.json` | `POST …/command` (`prompt` with one image) | 200 | the second was sent with a payload that could not be decoded, and the relay **still answered `200 prompt admitted`** while dropping the attachment — the evidence behind the contract's “image ingest is best-effort and silent” note |
| `list-after-wake.json` | `GET /api/sessions` | 200 | a row that left `previous` and returned to `active` |

### SSE frames (`sse/`)

| File | Event | Notes |
| --- | --- | --- |
| `sse-list-frame.json` | `sessions` | a full list frame including `capabilities` and a row with `pending_kind: "approval"` |
| `sessions-tags.json` | `sessions` | the tag contract's list seed at local-operator 0.82.3: the tagged row's `tags`/`primary` pair and `capabilities.session_tags: {available: true}` |
| `sse-projection-seed.json` | `projection` | the frame a stream opens with (session start; empty transcript) |
| `sse-projection-live-idle.json` | `projection` | live runtime, idle, after a completed turn |
| `sse-projection-pending-approval.json` | `projection` | a real approval gate with a running `bash` tool row |
| `sse-projection-queued-steer.json` | `projection` | `queued_count: 1`, a `steer` row, and the tool skipped by steering |
| `sse-projection-durable-after-death.json` | `projection` | the final frame after the runtime was SIGKILLed: `pid: 0`, `ended: false` — see the contract's §6.5 warning |
| `sse-attention-complete.json` | — | the `attention` object of a completed turn |
| `sse_projection_ended.json` | — | the frame published after a runtime was SIGKILLed, at `fc851a94e`: **`pid: 0`, `ended: true`**, transcript folded from disk (compare `sse-projection-durable-after-death.json`, the same event at `52c1df35` where `ended` read `false`) |
| `sse-keepalive.json` | — | the literal keep-alive bytes in its `literal` field (`": keepalive\n\n"`), kept as a string so the sample stays byte-exact while still carrying a provenance marker |
| `sse-projection-checkpoints-deep.json` | `projection` | the deep conversation's seed at `ae6c9eb6`: a live, idle runtime whose tail window is the newest 80 rows — the window the rail must NOT be folded from |
| `sse-projection-checkpoints-ready.json` | `projection` | the settled conversation's seed (18 rows; everything fits the window) |
| `sse-projection-checkpoints-empty.json` | `projection` | the never-prompted session's seed (`transcript: []`) |
| `sse-projection-checkpoints-error.json` | `projection` | the two-turn session whose journal was made unreadable — the transcript still renders; only the rail's read failed |

### Gateway constants (`gateway/`)

| File | Notes |
| --- | --- |
| `gateway-refusal-constants.json` | `RELAY_DETAIL`, `TERMINAL_DETAIL`, `TERMINAL_REMEDY`, `MAX_BODY_BYTES`, `MAX_STREAM_SECONDS`, `DEFERRAL_WINDOW_S` and `PROOF_HEADER`, **dumped from the module** rather than transcribed, so the app's copy and the gateway's cannot drift silently |

### Probes (`probes/`)

| File | Notes |
| --- | --- |
| `wedged-row-signal.json` | A 75-second poll of `GET /api/sessions` while the session runtime's process was frozen with `SIGSTOP` (**captured at `52c1df35`**): the row's `subagents_running` goes `0` → `null` at the 45-second heartbeat timeout while `section` stays `active`, and no flag exists to read. The measurement behind the rule that a stalled conversation on an *older* relay is detected by a field change |
| `degraded-row-signal.json` | The same freeze **at `fc851a94e`**, where the receipt exists: counts `null` at ~45 s, `degraded: true` at ~48 s, staying true through 10 s after `SIGCONT` — so the flag is cleared by observing it go `false`, never by a timer |
| `degraded-never-fires-unstamped.json` | The negative result that makes the receipt safe to rely on: a runtime frozen before it had ever reported a beat never reaches the wedged state, so `degraded` stays `false` **while the counts are already `null`**. "false + null" must not be read as healthy |
| `durable-only-row.json` | One conversation read from the daemon that ran it, then from a second daemon on the same isolated home after the runtime was killed: the row is durable-only, and reports `ended: false`, `degraded: false` because nothing registered with that daemon — the relay refuses to infer an end it did not observe |

### Synthetic (`synthetic/`)

Marked synthetic because producing them live needs a real model (subagents, asks,
reasoning) or a Radient tunnel. Each was built from the field definitions in
`local_operator/mobile/types.py` and cross-checked against the web client's own
test fixtures (`local_operator/mobile/web/src/*.test.tsx`) for shape.

| File | What it covers |
| --- | --- |
| `sse-projection-every-entry-kind.json` | one row of **every** `EntryKind` (user, reasoning, assistant, tool in all six `ToolState`s, steer, peer_message, notice in all three severities plus a wake, compaction, parent_message, subagent_message), a two-phase todo list with a blocked item, and a six-status subagent roster (running, queued, parked, completed, failed, cancelled) |
| `sse-projection-pending-ask.json` | a secret ask with options, a recommended index, and `question_index: 0` of `question_total: 2` |
| `sse-projection-pending-approval-example.json` | an approval whose detail is a destructive command, with the tool row still `composing` |
| `sse-projection-rich-rows.json` | the transcript's RICH rows: a fenced code block (the row that owns the copy control), a fenced diff, and two tables. Built on a captured envelope with the markdown content invented, which is why it is synthetic — no live capture of these rows exists |
| `ask-rules.vectors.json` | not a wire sample: the **behaviour vectors** for the ask experience (arrival cue and merge window, waiting count and sheet title, queue order, advance after send, state vocabulary, stall check). Cases are `{name, inputs, expect}` and cover the real two-asks-in-a-row scenario (`a-3f07` then `a-9a2c`), an ask from another conversation, one while typing, one timing out while open, one withdrawn while open and one answered on the desktop. Run by `src/features/session/ask-rules.vectors.test.ts`; see "How the relay page vendors this" below |
| `models.ranked.json` | a realistic ranked `/api/models` payload, wrapped as `{"provenance": …, "models": [...]}` (the array order **is** the ranking — a client must not re-sort it) |

### How the relay page vendors this

`synthetic/ask-rules.vectors.json` is shared with the Local Operator relay web page
(`local_operator/mobile/web`), which draws the same ask experience. **This copy is
canonical.** The relay page copies the file byte-for-byte into its own test
fixtures, notes the commit it was copied from beside it, and runs every case
against its own port of the functions named in the file's `conventions.functions`
(a framework-free runner: read JSON, call the function, compare). Rules:

- A behaviour change is made **here first**: edit the vectors and the functions in
  one PR, then re-vendor. Never edit the vendored copy.
- The functions take plain JSON in and return plain JSON out, with times as epoch
  milliseconds on the caller's clock, so the port needs no adapter.
- Results are catalogue **keys** (`titleKey`, `state`, `icon`, `tone`), never
  English; each surface translates them with its own catalogue.
- Arrival cases are sequences: thread the returned state from one step to the
  next, starting from `{cue: null, since: 0}`. A cue `expect` lists only the keys
  it pins (partial match); `noKeys` lists keys that must be absent.

## Using these in tests

- The HTTP files are whole-response records:
  `{provenance, request: {method, path}, status, headers: {...}, body: <parsed>}`.
  Only a subset of headers is kept (the ones a client must act on).
- The SSE files are `{provenance, event, data}`; `sse-keepalive.json` carries its
  payload as the `literal` string, and `synthetic/models.ranked.json` as the
  `models` array. Feed that payload through the parser under test — never through
  a second hand-written encoder, or the test stops testing the wire.
- **Check `provenance.kind` in the test, not the path.** A suite that reads a
  fixture by name after a rename is the case this field exists for.
- `version` values in the frames are the real epoch counter from the captured
  runs, so they are **not** a monotonic sequence across files; a test that needs
  ordering should renumber them.
