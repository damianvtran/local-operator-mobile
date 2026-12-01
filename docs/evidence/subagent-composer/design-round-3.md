# Design & UX review — round 3, delta (PR #417, `c26cf273..dd7d412d`)

Reviewer: designer (anthropic/claude-fable-5-1). Worktree `.worktrees/subagent-composer @ dd7d412d`,
read-only (clean before and after). Retest: D7 (landscape 844×390 at 100/135/150/200 %), the SE 320×568
@ 200 % settled/running cell (D1/D3 residual), D8; regression pass on phone portrait 100 %, the tablet
split, iPhone 15 @ 200 % and the parent session composer. Focused delta — not a new wave.

## How the frames were made

A fresh web export was built FROM `dd7d412d` into the review session's scratchpad
(`expo export --platform web --output-dir …/d417r3/dist`; the entry bundle differs from the round-2
export, the worktree stayed `git status` clean). `tools/visual/capture.ts --dir <that dist>` against one
mock relay per run (`--port 0`, process-group leader, reaped by exact pid — 46836, 47571, 49038, 49958,
50383, all confirmed gone), installed headless Chrome over CDP, viewport by
`Emulation.setDeviceMetricsOverride`. 60 frames: 0 theme problems, 0 frames changed after first paint.
Geometry, the typing test and the settle timeline came from a CDP probe on the same harness (same
`armPage`/insets/seed parameters), relays 51337–92103 reaped the same way.

Frames and sheets: `~/.local-operator/sessions/1aa1ead804b9/scratchpad/d417r3/`
(`r3-land/`, `r3-running/`, `r3-settled/`, `r3-parent/`, `r3-parent2/`, `sheet-r3-D7-landscape.png`,
`sheet-r3-se200.png`, `sheet-r3-se-showmore-post.png`, `crop-land-135-150.png`, `typed-land200.png`,
`probe-*.png`).

| run | scenario | cells | devices | themes | scales |
|---|---|---|---|---|---|
| r3-land | subagent-running | S6/populated | iphone-15-landscape | light, dark | 100, 135, 150, 200 |
| r3-running | subagent-running | S6/populated, S5/subagent-split | iphone-se, iphone-15, tablet-768-landscape, tablet-landscape | light, dark | 100, 200 |
| r3-settled | subagent-completed | S6/populated-long | iphone-se, iphone-15, iphone-15-landscape | light, dark | 100, 200 |
| r3-parent / r3-parent2 | every-entry-kind | S5/populated | iphone-15-landscape (100/135/150/200), iphone-se, iphone-15 (100/200) | light, dark | — |

## Measurements (pt, y from the window top; DOM rects)

Child page, iPhone 15 landscape 844×390 (inset bottom 21 → a controls row inside the window ends ≤ 369),
running, light (dark identical to 0.1 pt):

| scale | prompt (form) | transcript region | composer (strip+card) | controls row | input | carrier bottom | round 2 controls |
|---|---|---|---|---|---|---|---|
| 100 | 79–116 (one line, no Show more needed) | 116–193 (77) | 193–361 (48+120) | **297–345** | 245–293 | 390.0 | 313–361 |
| 135 | 90–135 (bare) | 135–203 (69) | 203–361 | **307–355** | 255–303 | 390.0 | 345–393 ✗ |
| 150 | 99–147 (bare) | 147–199 (53) | 199–361 | **303–351** | 251–299 | 390.0 | 363–411 ✗ |
| 200 | 129–187 (bare, ellipsised) | 187–187.4 (0.4) | 187–361 (48+126) | **291–339** | 239–287 | 390.4 | 423–471 ✗ |

The composer's dock ends at 361 at every scale, where the parent's does (parent same cell, 100 % and
200 %: card 253–361, controls 309–357, carrier 357 — unchanged from round 2). Typing at 200 %: a tap on
the field focuses the TEXTAREA and `Input.insertText` lands `"hello child"` in it; Send arms, the Stop
disc stays beside it, all inside the window (`typed-land200.png`).

Settle timeline (rAF sampling of region height / carrier bottom from navigation): 844×390 @ 200 %
`136/399 → 127/459 → 58/390.4` in 17 ms (the middle step is the composer's own morph growing); @ 135 %
a monotone 164 → 115 in 200 ms with the carrier at 390 ± 0.3 throughout (the floor follows the card's
morph down, never up); SE 320×568 @ 200 % settled `184/581 → 171/586 → 153/568.2` in 18 ms. No
oscillation in any trace; the final overflow is 0 in all three.

Child page, iPhone SE 320×568 @ 200 %: settled and running, light and dark, identical columns — pinned
prompt 269–378 (unlabelled: one body line + a 48 pt **Show more** at 321–369), transcript well 378–422
(44.6, blank: the list rests on its footer padding, the hint's tail at 382), card **422–560**, controls
**504–552** (round 2: card 459–579, controls 523–571; round 1: card ≈444–557 with the hint painted over
the prompt). SE @ 100 % settled: full form (label, 1 line, Show more), hint readable at 347–400, card
440–560.

Settled child, landscape 844×390: 100 % full prompt form (79–137), transcript 137–257 with the hint at
180–217, one-row compact composer 257–361 (input 309–357); 200 % bare prompt 129–187, transcript
187–257 (hint's last line clipped at its top), composer 257–361.

## Ladder `full → unlabelled → bare`

Read from the cells above: `full` on SE @ 100 %, iPhone 15 portrait, landscape @ 100 % settled;
`unlabelled` on SE @ 200 % (Show more kept, 48 pt, reachable; opens to Show less); `bare` on landscape
@ 135/150/200 % (one ellipsised line, no control). The order reads sensibly: the label is the first
thing to go, the brief stays reachable wherever the form still has room for its row.

## Regression cells (pixel diff against the round-2 frames, same harness)

- Parent session composer (every-entry-kind): iphone-se / iphone-15 @ 100/200 light+dark AE 64–208 px,
  all in the elapsed timer digits and the working spinner (connected components: two 11×11 blobs at
  x = 78 plus 2×1 px specks); landscape 100/200 AE 0–72 (timer). **Unchanged.**
- Tablet split (768 and 1024 landscape, light+dark, 100/200): AE 0–501, all timer/spinner. **Unchanged.**
- Phone portrait child, iPhone 15 @ 100/200 and SE @ 100, light+dark: **AE 0** — identical to round 2.
- Child on the tablets (S6/populated): AE 0.

## Ledger

| ID | Round-2 sev | Round-3 verdict | Evidence |
|---|---|---|---|
| **D7** | MAJOR (regression) | **FIXED.** Controls-row bottom 345 / 355 / 351 / 339 at 100/135/150/200 % (window 390, inset 21 → bound 369), light and dark; the field is focusable and takes typed text at 200 %; the floor settles monotonically to a carrier bottom of 390 ± 0.4 with no bounce (timelines above, 0 post-paint reflows across 60 frames). | `sheet-r3-D7-landscape.png`, `typed-land200.png`, timeline |
| D1 (residual) | — | **FIXED.** SE @ 200 % card 422–560, controls 504–552, inside 568; prompt block intact (unlabelled, Show more reachable). | `sheet-r3-se200.png` |
| D3 (residual) | MINOR | **Not worse.** SE @ 200 % still zero rows (44.6 pt well shows the list's footer padding); round 1 had zero rows AND the overpaint; round 2 zero rows AND the overflow. Accepted MINOR as deferred. See D10 for the same root cause's new face at landscape. | `sheet-r3-se200.png` |
| D8 | MINOR | **Fixed in part, deferral accepted.** The dock now ends at 361 like the parent's; the card is 120 (100 %) / 126 (200 %) vs the parent's 108 — the shared Composer's morph-settling seed, as the remediation says. | r3-land frames vs r3-parent |
| D9 (new) | MINOR | Landscape 844×390 @ 200 %, running: the ladder's last rung keeps a bare, ellipsised prompt line (58 pt with its padding) while the transcript region is 0.4 pt — the child's live work is invisible and its brief is cut with no Show more; the parent shows 50 pt of transcript on the same cell. Suggest a fourth rung (`hidden`: drop the prompt block when `room < BLOCK_PADDING + line + line`) so the transcript keeps its line, which is D3's own principle; or accept at this extreme cell. | `r3-land/frames/S6__populated__iphone-15-landscape__light__200.png` |
| D10 (new, D3 family) | MINOR | Landscape @ 135/150 % running and @ 200 % settled: the reserved transcript well shows the list's end padding with a clipped half-glyph fragment of the last line just under the hairline (150 %: the descenders of "patched." in 147–159 of a 53 pt well, the rest blank). The floor reserves "one line" but the list's `contentContainer` end padding and edge fade consume it. Fix with D3: count the list's end padding in the floor, or trim it while the region sits at the floor. | `crop-land-135-150.png` |
| D4 · D5 · N1 | MINOR/NIT | Deferred in-thread, retained. | — |
| D2 · D6 | — | Fixed in round 1, retained (D2's neighbours are D7's cells above). | — |

Lead, not a finding (native only, not demonstrable on this harness): on Paper the `measureInWindow`
callback lands a tick after `setRegionHeight`, so one render may pair a fresh region height with the
previous overflow; the `flex-1` region refills when the composer shrinks and `room` never depends on
the floor it sets, so it still converges — at worst one frame of a lower prompt form. The web path reads
both from one `getBoundingClientRect` in the same callback (batched), which the timelines confirm.

Out of scope — pre-existing: "Show more" on SE opens a same-height scroller (the open body is floored at
the collapsed clip, PR #390 D5); verified byte-identical geometry on the round-2 build (`c26cf273`,
prompt 107.8 before and after the tap at SE @ 100 %).

## Verdict

D7 FIXED; no new BLOCKER/MAJOR. D9/D10 are MINOR and do not gate. **APPROVED — TERMINAL.**
