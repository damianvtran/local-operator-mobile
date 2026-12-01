# Agent review — round 2 (code delta + real-path QA)

Reviewer: reviewer (anthropic/claude-fable-5-1) · Scope: `a2b6d82c..c26cf273` · Worktree: `.worktrees/subagent-composer @ c26cf273` (read-only) · Retest: B1 M1 M2 M3 M4 + harness S5 device scope.

Backend: core worktree `@261fcc23d80e` — `lop mobile serve --port 48733` (dialing, isolated `HOME`/`LOCAL_OPERATOR_CONFIG_DIR` under the session scratchpad, `LOP_MOBILE_PASSWORD` via env) in front of a REAL `RuntimeServer` + `ServingSessionHandle` + `Session` (session `rev2sess0001`) hosting REAL children: `worker` live on a `bash sleep 60` per turn, `qa` settling at once. Driver: the app's REAL client stack (`createRelayClient` → `RelayEndpoints.childStatus/command/agentHistory`, `sendPersistedCommand`, `Outbox.deliver`, `hubLabel`/`isOperatorReceipt`) run under vitest from a scratch root aliased to this worktree's `src/`, with a `node:net` TCP proxy that drops exactly ONE `child_input` response after the relay admitted it. Every process a group leader, reaped by exact PID.

## Round-1 ledger

| ID | Verdict | Evidence |
|---|---|---|
| B1 | FIXED | Real `child_pause` ack `{"ok":true,"detail":"paused","job_id":"52457540e301","outcome":"paused"}` parsed by `endpoints.command` (commandAck) with no throw; `outcome !== "failed"`; `child_status` after → `paused:true, live:false, resumable:true, input_ready:false`; second Stop → real 409 `child_not_live`. |
| M1 | FIXED | Raw body keys `["ok","status"]`; `client.childStatus()` returns `.status`: `effort_choices ["low","medium","high"]`, `model {provider:"test", model_id:"claude-sonnet-5", label}`, `input_ready:true`, `queued_steers`. |
| M2 | FIXED | Real child row for an admitted `child_input`: `kind:"parent_message", details.actor:"operator", surface:"mobile", steer:true`. `isOperatorReceipt` true; `hubLabel` → `You`; surface `tui`/`desktop`/`remote`/unknown → `Operator (terminal)` / `Operator (desktop)` / `Operator (remote)` / `Operator`; same row with `actor:"parent"` → `Parent`. |
| M3 | FIXED | Settled `qa` (`completed, live:false, resumable:true`); `child_set_model` there → 409 "not running; send with resume" (the path the pane no longer takes). `sendPersistedCommand` with `child {resume:true, model:"test/picked-on-resume"}` → `outcome:"resumed"`, new id `058ccc6c21eb`, `resumed_from` old; `child_status(new).model.label == "test/picked-on-resume"`; provider call carried the text once. |
| M4 | FIXED | Production `OUTBOX_POLICY` (firstRetry 2 s), steer delivery, response dropped after admission: proxy saw `POST command` (+67 ms), `GET …/agents/{job}/history?limit=50` (+1780 ms), NO second POST; row `id == command_id` found; echo accepted; envelope cleared; child's provider call carries the message once. Scaled policy (100 ms retry) races the ~177 ms journal write → same-id replay → core's `(job_id, command_id)` dedupe answers the original ack; `queued_steers` stays 1 and each marker appears exactly once in the child's provider calls (4 replayed ids checked). Queue delivery: the row is journaled at delivery, not admission, so the reconcile read is a guaranteed miss there and core's dedupe is the guard (held). |

## Harness / CI-fix

- `c26cf273` is test/pin-only (`home-composer-invariant.test.ts`, `u08-content-pins.ts`, `account-routing-proof.test.ts`). `node tools/audit/u08-content-pins.ts --print` re-derives the five changed pins byte for byte; `git diff -U0 origin/main...HEAD -- .github/workflows/e2e.yml` minus `#` lines is empty. The invariant anchor matches both buttons (blocks 362 / 1039 chars, `COMPOSER_DISC` present, no `ChromeSurface`); negative control (id removed) → `search === -1` → `toBeGreaterThan(-1)` fails loudly.
- `CELL_DEVICE_SCOPE` holds only `S5/subagent-split`; real `--plan` against a mock relay: ci 1266 / core 3786 / full 13890 cells (out of scope: 1 / 4 / 14 pairs, all `S5/subagent-split`); `--tier ci --devices iphone-se` plans 630 cells, exit 0, the split cell named out of scope. `split-cell-device-scope.test.ts` pins agreement with `layoutFor` on every profile; `plan-figures.test.ts` green.
- CI on `c26cf273`: run 46593651716 success (CI Gate, Checks, Design kit); iOS 46593651708 and Android 46593651721 success.

## Tests

`vitest run` on 58 diff-targeted files: **1284/1284** (contracts, relay, outbox.http, projection, subagent-screen, use-composer-child, split hook, i18n, a11y, pins, invariant, routing proof).

Verdict: APPROVED — TERMINAL.
