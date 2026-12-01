# Subagent composer (mobile) — rendered evidence

Frames are real renderings of the Expo **web export** in headless Chrome, taken
by `tools/visual/capture.ts` against the mock relay pinned to `subagent-running`
(`pnpm audit:capture --relay … --scenario subagent-running --cells … --yes`),
at 100 % text scale. `before-*` frames are the base commit (`e575a759`), built
from `git archive` into an ignored directory; `after-*` are this branch. They
are NOT simulator frames, and the relay is the mock: the real relay from the
core worktree was exercised on the wire (see the PR) but with no live session
attached.

| frame | what it shows |
|---|---|
| `before-S6__populated__iphone-15__{light,dark}__100.png` | the child page as it was: read-only, no composer |
| `after-S6__populated__iphone-15__{light,dark}__100.png` | the same page with the parent's composer under the transcript ("Message this subagent", attach, settings, mic, stop, send) |
| `before-S5__subagents__tablet-landscape__light__100.png` | the tablet session before: one measure-capped column, a child opens as a push |
| `after-S5__subagent-split__tablet-landscape__{light,dark}__100.png` | the tablet session with a child open BESIDE it at half width, each pane with its own equal composer (`lo-subagent=job-run` hook, `S5/subagent-split`) |
| `after-S5__subagent-split__tablet-pro__light__100.png` | the same split on the 1024-pt portrait tablet |

Known and pre-existing, unchanged by this branch: the parent's queued-message
pill at the transcript's top edge clips under the status strip in the tablet
frames (identical in `before-S5__subagents…`).

## Agent review round 1 — remediation frames

Same harness and mock, built from the remediation head. The cells the
designer's D1 and D2 findings were made on, re-captured after the fix:

| frame | what it shows |
|---|---|
| `round1-D1-se-200-settled-{light,dark}.png` | a settled child (`subagent-completed`, `S6/populated-long`) on iPhone SE 320×568 at **200 %** text: the pinned prompt block intact ("prompt / Sweep the / Show more"), the composer pinned with its whole controls row inside the window. The resume hint is now the transcript's closing note (the list footer) and scrolls with the rows instead of painting over the prompt. |
| `round1-D2-landscape-844x390-{light,dark}.png` | a running child on iPhone 15 landscape 844×390: the composer in the session screen's **compact** form (`COMPACT_COMPOSER_SHARE`, settings folded into More) rather than the full card. |

The review receipts themselves are `review-round-1.md` (code + real-relay QA)
and `design-round-1.md` (design/UX), filed by the reviewers.

## Agent review round 2 — remediation frames (D7)

Same harness and mock (`tools/visual/capture.ts`, one relay per run, every
process reaped by pid), built from the round-2 remediation head. The round-2
designer's D7 regression cells, re-captured after the fix, with the geometry
read from a CDP probe on the same stack (window-coordinate pt; the home
indicator inset on the landscape cell is 21, so a controls row inside the
window ends at or above 369):

| frame | what it shows | controls row bottom (before → after) |
|---|---|---|
| `round2-D7-landscape-844x390-{100,135,150,200}-{light,dark}.png` | a running child on iPhone 15 landscape 844×390: the region's floor now yields to the composer's footprint (`subagentRegionLayout`), the prompt's chrome collapses into it (label first, then Show more), and the dock ends at 361 — where the parent's does — at every scale. | 100 %: 361 → 345 · 135 %: 393 → 355 · 150 %: 411 → 351 · 200 %: 471 → 339 (window 390) |
| `round2-D1-se-200-settled-{light,dark}.png` | a settled child on iPhone SE 320×568 at 200 %: the prompt block drops its label but keeps its line and Show more (269–378), one transcript line (378–422), the card at 422–560 fully inside the window (was 459–579). | 571 → 552 (window 568) |
| `round2-parent-landscape-844x390-{100,200}-light.png` | the parent session's composer on the same landscape cell, unchanged: dock 205–361 at both scales; 72 px differ from the round-2 designer's frames, all in the elapsed timer. | 357 → 357 |

The review receipts are `review-round-2.md` (code + real-relay QA) and
`design-round-2.md` (design/UX), filed by the reviewers.
