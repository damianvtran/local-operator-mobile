# Agent review — round 3 (rebase delta)

Reviewer: reviewer (anthropic/claude-fable-5-1) · Scope: `dd7d412d..089b3f6b` (rebase `e575a759` → `a35038f0` #416, plus `089b3f6b docs(evidence)`) · Worktree: `.worktrees/subagent-composer @ 089b3f6b` (read-only) · Retest: none (prior rows retained)

## Rebase proof, re-derived

`git range-diff e575a759..dd7d412d a35038f0..089b3f6b`: 5× `=`, 1× `!` (`82473847`, context-only: `+ toolRowSummary,` import context in `turn-condensing.ts`). Overlap with #416 on four files confirmed from `gh pr view 416 --json files`.

## Overlap, file by file

| File | #416 side | #417 side | Verdict |
|---|---|---|---|
| `src/i18n/__tests__/catalogues.test.ts` | `relay.transcript` 19 → 32 (+13 `tool_group.*`) | `mobile.session` 123 → 139 (+16 `hub_label.*`, `subagent_composer.*`) + 3 `IDENTICAL_BY_DESIGN_JUDGED` rows | Different namespaces; both counts hold (`catalogues.test.ts` passes on head) |
| `src/i18n/catalogue.gen.ts` | +13 relay keys | +16 session keys | `pnpm run i18n:generate` on head → `cmp` byte-identical; `pnpm run i18n:check` rc=0 (55 baselined, 0 new, vs `a35038f0`) |
| `src/features/session/components/transcript-row.tsx` | ToolRow gains inline `TranscriptImage` strip | hub `intent` skips `Steered` for `isOperatorReceipt` rows | Disjoint branches of `TranscriptRowBody`; `transcript-row.test.tsx` passes |
| `src/features/session/turn-condensing.ts` | unified single-tier condensing from tool #1, active + settled | `steered` counters skip operator rows (`groupFactsOf`, `refreshedGroupFacts`) | Counters intact (probe: `GROUP[op1,h1,t2 hub=2 steered=1]`); **but see M5** |

## M5 (MAJOR, new since the base move) — the operator's own row folds into the child's tool-group bar

Probe (scratch vitest against the worktree's `condensePlan` + `groupPlan`, the real `TranscriptList` path; child turn opens with the `user` launch row as observed in round 1; `op1` = `parent_message {direction:"to_child", actor:"operator", surface:"mobile", steer:true}`):

| Entries | pre-rebase `dd7d412d` | head `089b3f6b` |
|---|---|---|
| `U tool OP tool ans`, live | `u0 t1 op1 t2 a1` (all visible) | `u0 BAR a1`, hidden `[t1,op1,t2]` |
| `U 2tool OP (tail)`, live | `u0 t1 t2 op1` | `u0 BAR`, hidden `[t1,t2,op1]` |
| `U ans OP tool ans`, live | `u0 a0 op1 t1 a1` | `u0 a0 BAR a1`, hidden `[op1,t1]` |
| `U tool OP tool ans`, settled | `u0 BAR a1`, hidden `[t1,op1,t2]` (pre-existing in the PR) | same |
| `U tool PARENTHUB tool ans` | hub row rolls up | hub row rolls up (#416's behaviour, intact) |

Cause: `isOperatorReceipt` rows satisfy `isHubReceipt` → `entryReceiptFamily` = `"incoming"` (`fold-model.ts:86`) → `isToolGroupMemberCandidate` (`turn-condensing.ts:329`), and `staysVisibleOutsideTurnBar` (`turn-condensing.ts:309`) only exempts `user`/`steer`. The pending "You" echo (`pending-echo.ts:128`, `COMMAND_ROW_KINDS` includes `parent_message`) is withdrawn when the relay row with `id == command_id` lands, so on a live child the reader watches their message appear, then vanish into the active bar.

Suggested fix, validated on a scratch copy of `089b3f6b` (never the worktree): `turn-condensing.ts` `staysVisibleOutsideTurnBar` + `if (isOperatorReceipt(entry)) return true;` and `fold-model.ts` `entryReceiptFamily` returns `null` for `parent_message` + `actor:"operator"`. Probe after: `op1` visible in all 16 cases (`u0 BAR op1 BAR a1`), parent hub rows still roll up (`hidden [t1,h1,t2]`); `turn-condensing`, `fold-model`, `condensing-polish`, `prose-turn-condensing`, `group-containment`, `tool-group-header-model`, `transcript-collapse-policy`, `projection` suites 247/247 on the patched copy. Regression test wanted: one `condensePlan` case per live/settled with an operator row between tools.

## Tests on head (isolated HOME)

`vitest run` catalogues, transcript-row, turn-condensing, condensing-polish, prose-turn-condensing, group-containment, tool-group-header-model, transcript-collapse-policy, projection, `subagent-*`, `use-subagent-*`, `use-composer-child`: **17 files, 471/471**, 17 s.

## CI (read once)

Run 46609024275 on `089b3f6b`: CI Gate pass; Checks, Design kit, Release artefact staging, Team Bridge QA artifact pass. Android debug APK / iOS simulator jobs pending (native workflow, outside CI Gate).

Verdict: CHANGES REQUESTED — M5.
