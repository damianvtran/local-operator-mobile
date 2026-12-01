# Design & UX review — round 2 (PR #417, `a2b6d82c..c26cf273`)

Reviewer: designer (anthropic/claude-fable-5-1). Worktree `.worktrees/subagent-composer @ c26cf273`,
read-only. Retest: D1, D2 (+ D3 partial, D6); regression pass on phone portrait 100 %, the tablet
split and the parent session composer.

## How the frames were made

A fresh web export was built FROM THIS HEAD into the review session's scratchpad
(`expo export --platform web --output-dir …/d417r2/dist`, worktree left clean) so the frames carry
source identity; the branch's own `dist/` predates `a7763706` by four minutes and was not used.
`tools/visual/capture.ts --dir <that dist>` against one mock relay per run (`--port 0`, process-group
leader, reaped by exact pid: 27139, 28672, 31217 — all confirmed gone), installed headless Chrome
over CDP, viewport by `Emulation.setDeviceMetricsOverride`, 0 theme problems, 0 post-paint reflows.
Geometry came from a CDP probe on the same harness (same `PRE_PAINT_PROBE` arming, same seed
parameters; its SE/200 screenshot is byte-identical to the capture frame and to the coder's
`round1-D1-se-200-settled-light.png`), relays 36189–60944 reaped the same way.

Frames and sheets: `~/.local-operator/sessions/19635a74af1c/scratchpad/d417r2/`
(`r2-settled/`, `r2-running/`, `r2-parent/`, `probe-land135.png`, `probe-land150.png`,
`sheet-r2-D1-D3-se200.png`, `sheet-r2-D2-landscape.png`).

| run | scenario | cells | devices | themes | scales |
|---|---|---|---|---|---|
| r2-settled | subagent-completed | S6/populated-long | iphone-se, iphone-15, iphone-15-landscape | light, dark | 100, 200 |
| r2-running | subagent-running | S6/populated, S5/subagent-split | iphone-se, iphone-15, iphone-15-landscape, tablet-768-landscape, tablet-landscape | light, dark | 100, 200 |
| r2-parent | every-entry-kind | S5/populated | iphone-se, iphone-15, iphone-15-landscape | light, dark | 100, 200 |
| probe | subagent-running / -completed / every-entry-kind | as above | iphone-15-landscape also at 135, 150 | light | — |

## Measurements (pt, y from the window top)

Child page, iPhone SE 320×568, 200 %, settled (`subagent-completed`) — light and dark identical:
status pill bottom 247 · pinned prompt 269–415 (146: label + 1 line + Show more) · transcript
region 415–459 (44, the floor's "one line") · composer card 459–579 (120) · controls row 523–571 ·
window 568. Round 1 on the same cell: hint painted over the prompt, card top ≈444, send disc cut
≈10 pt. Now: no overpaint; send disc cut 3 pt (571 > 568); card's bottom padding and corners
11 pt below the window; the resume hint (now the list footer) lies at 231–419 inside the 415–459
clip → 4 pt of its padding visible, its text needs a scroll of the 44 pt well.

Child page, iPhone SE, 200 %, running (`subagent-running`, D3 cell): identical column — card
459–579, controls 523–571, region 44 pt and blank (the list rests at its end: footer padding +
fade). Round 1 on this cell: card rested fully inside (bottom ≈557), zero rows.

Child page, iPhone 15 landscape 844×390 (inset bottom 21), running:

| scale | prompt | region | composer (strip+card) | controls row | window | parent composer (same cell) |
|---|---|---|---|---|---|---|
| 100 | 79–137 | 137–209 (72) | 209–377 (48 + 120) | 313–361 | 390 | 205–361 (48 + 108), controls 309–357 |
| 135 | 90–161 | 161–241 (80) | 241–399 | 345–393 | 390 | — |
| 150 | 99–176 | 176–259 (83) | 259–421 | 363–411 | 390 | 205–361 at 200 % too |
| 200 | 129–275 | 275–319 (44) | 319–493 | 423–471 | 390 | 205–361 |

Round 1 on the 200 % cell: the (tall) card rested at ≈260–360, fully visible.

Parent session screen (`every-entry-kind`, S5/populated) vs round 1 frames: pixel diff ≤ 552 px
per frame, all inside the elapsed timer ("2m 08s" → "2m 09s"); composers identical. Tablet split
(tablet-768-landscape, tablet-landscape; light/dark; 100/200): AE 34–107 px, all the timer digit.
Phone portrait iPhone 15 (S6/populated, light+dark, 100/200): AE 0 — identical to round 1.

## Ledger

| ID | Round-1 sev | Round-2 verdict | Evidence |
|---|---|---|---|
| D1 | MAJOR | **FIXED** (overpaint gone, prompt block intact light+dark). Residual: controls row 3 pt past the window, card 11 pt past, hint not visible without scrolling the 44 pt well — same root cause as D7, folded there. | `r2-settled/frames/S6__populated-long__iphone-se__{light,dark}__200.png`, `sheet-r2-D1-D3-se200.png` |
| D2 | MAJOR | **FIXED at the named cell (100 %)**: compact form (strip, More, settings folded) matches the session's. Residual MINOR D8: card 120 vs 108, bottom 13 pt from the edge vs 29. At 135/150/200 % the cell **REGRESSED** → D7. | `r2-running/frames/S6__populated__iphone-15-landscape__light__{100,200}.png`, `probe-land{135,150}.png`, `sheet-r2-D2-landscape.png` |
| D3 | MINOR | **NOT FIXED, worse at the cell**: zero rows unchanged (the reserved 44 pt is blank), and the card that rested at ≈557 now overflows the window by 11 pt. Deferral of "zero rows" is acceptable as a MINOR; the overflow is D7's. | `sheet-r2-D1-D3-se200.png` |
| D6 | MINOR | **FIXED** (code path: `[jobId].tsx:58` `router.setParams({ jobId })`; `subagent-screen.test.tsx:1094`). Not driven live (needs a `resumed` ack). | code |
| D4, D5, N1 | MINOR/NIT | deferred in-thread, retained | — |
| **D7** | **MAJOR (regression)** | Short landscape 844×390 at 135/150/200 % text: `minHeight: regionFloor` (`subagent-pane.tsx`, `subagentRegionFloor`) makes the prompt+transcript region non-shrinkable, so the composer is pushed below the window — controls-row bottom 393 / 411 / 471 vs 390; at 200 % the field AND the controls are off-screen with no scroll route (the column is not scrollable). The child cannot be messaged in landscape at large text; the round-1 head kept the composer on-screen on these cells. Fix: cap the floor by what the window leaves (`min(regionFloor, windowHeight − regionTop − composerMinHeight − dockInset − margin)`) — or keep the floor only in `transcriptSlack`, not as a hard `minHeight` — and collapse the prompt chrome (label/Show more) when the capped floor is under one line. Regression cells: `S6/populated` @ iphone-15-landscape × 135/150/200, `S6/populated(-long)` @ iphone-se × 200 (card must rest ≤ 568). | table above, `sheet-r2-D2-landscape.png` |
| D8 | MINOR | Landscape 100 %: the child's compact card is 120 pt (parent 108: bottom padding 16 vs 4) and its bottom sits 13 pt from the window edge, 8 pt inside the 21 pt home-indicator inset (parent 29 pt). Match the session's compact card. | `S6__populated__iphone-15-landscape__light__100.png` vs `r2-parent/...S5__populated__iphone-15-landscape__light__100.png` |

## Verified OK (retained or re-checked)

- Parent session composer unchanged on SE/15/landscape × light/dark × 100/200 (timer-only diffs).
- Tablet split unchanged (768 and 1024 landscape, both themes, both scales); phone portrait child at 100 % identical to round 1 light and dark; iPhone 15 portrait at 200 % keeps 264 pt of transcript, card rests at 810 (inset paid).
- Settled child at 100 % (SE) and at 200 % (iPhone 15): result row + "This subagent has stopped…" hint visible above the composer; placeholder "Sending will resume this subagent"; Send only.
- Light and dark both resolved; 0 theme problems; 0 post-paint reflows across the 52 frames.

Not approved this round: D7 is an open MAJOR regression in the remediation delta.
