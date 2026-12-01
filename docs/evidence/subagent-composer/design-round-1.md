# Design & UX review — round 1 (PR #417, `e575a759..a2b6d82c`)

Reviewer: designer (anthropic/claude-fable-5-1). Worktree `.worktrees/subagent-composer @ a2b6d82c`, read-only.

## How the frames were made

`tools/visual/capture.ts` against the branch's existing `dist/` web export (built
19:14 from `b88387f0`; the two later commits touch no `src/` or `app/` file), one
mock relay per run (`tools/mock-relay/relay.ts --port 0 --scenario … --language …`,
process-group leader, reaped by exact pid: 24920, 39180, 39857, 40997, 42090, 43346,
44387, 45210, 46435 — all confirmed gone). Headless installed Chrome, viewport by
`Emulation.setDeviceMetricsOverride`, 0 theme problems in every manifest. Frames live
under the review session's scratchpad (`~/.local-operator/sessions/415428867fde/scratchpad/design417/`):

| run | scenario | cells | devices | themes | scales |
|---|---|---|---|---|---|
| run1 | subagent-running | S6/populated, S5/subagent-split | iphone-15, iphone-se, iphone-15-landscape, tablet-landscape, tablet-768-landscape, tablet-pro | light, dark | 100, 200 |
| run2 | every-entry-kind (parent reference) | S5/populated | iphone-15-landscape, iphone-se, iphone-15 | light | 100, 200 |
| run3 | subagent-completed (resume state) | S6/populated-long | iphone-15, iphone-se | light, dark | 100, 200 |
| loc-{fr,es,zh-CN,ru,vi,ur,hi} | subagent-running, `--language` | S6/populated, S5/subagent-split | iphone-se, tablet-768-landscape | light | 100, 200 |

Contact sheets: `sheet-D1-overlap.png`, `sheet-D2-landscape.png`, `sheet-D3-se200-locales.png`,
`sheet-split.png`, `sheet-locales-se100.png`.

## Ledger

| ID | Severity | State / step | Observed | Fix |
|---|---|---|---|---|
| D1 | MAJOR | Child page, settled child (`subagent-completed`, `S6/populated-long`), iPhone SE 320×568, 200 % text, light AND dark | The resume hint (4 lines ≈ 112 pt) paints OVER the pinned prompt block (y ≈ 243–372 pt): "This subagent has stopped…" and "prompt / Sweep the / Show more" are drawn on top of each other; the composer card's bottom sits at the viewport edge (568) instead of its resting 560, clipping the controls row (send disc cut). Same cell at 100 % is fine; iPhone 15 at 200 % keeps ~1 transcript line. | Bound the hint + composer stack the way the session screen does (`[id].tsx:1909` passes `limit`/`onMeasure`; the pane passes neither), or carry the hint inside the composer's own `notice` slot so its height is in the budget, and let `subagentPromptLayout` collapse the pinned prompt to one line when `regionHeight` falls under a floor. Regression cell: `S6/populated-long` @ iphone-se/200. |
| D2 | MAJOR | Child page, short landscape (iPhone 15 landscape 844×390) | The child's composer is the full card (settings icon on the row, 120 pt tall, no `COMPACT_COMPOSER_SHARE` cap) while the session composer in the same viewport takes its compact form (strip + 108 pt card, settings in More). `app/(app)/session/[id]/agent/[jobId].tsx` computes `compact = useCompactChrome()` but hands it only to `Screen`; `SubagentPane` never passes `compact`/`limit` to `Composer`. Resting transcript region ≈ 105 pt (one row); a grown draft has no cap. | Thread `compact` (and the keyboard `limit`) into `SubagentPane` → `Composer` exactly as `[id].tsx:1926-1934` does. |
| D3 | MINOR | Child page, running child, iPhone SE 200 %, every locale | Zero transcript rows visible: header + pinned prompt (3 lines + Show more) + composer (138 pt) consume the column; the parent on the same cell keeps ~1.5 rows. | Same lever as D1: collapse the pinned prompt when the measured region is below a floor. |
| D4 | MINOR | Child composer placeholder at 200 % on 320 pt | "Message this subag…" / "इस सबएजेंट को संदेश भे…" clip (a TextInput placeholder cannot ellipsize); the session's "Message…" never does. All 8 locales fit at 100 %. | Shorter live placeholder (e.g. "Message subagent") or accept. |
| D5 | MINOR | Tablet split, open/close | No selected state on the roster row of the child that is open beside the conversation; re-tapping it gives no feedback; a11y focus stays on the row (nothing announces the pane; the pane title is a plain `Text`, not a header). | Selected treatment on the row in `subagents-panel.tsx`; `accessibilityRole="header"` on the pane title and move focus/announce on open. |
| D6 | MINOR | Phone route after a `resumed` re-key | `[jobId].tsx` `onReKey` updates local state only; the route param (web URL, back stack) still names the retired job id, so Back → re-open or a reload lands on the settled child. | `router.setParams({ jobId: next })` (or `replace`) alongside `setChildId`. |
| N1 | NIT | Child composer Stop | Same red square as the session's Stop while its promise is "Pause this subagent"; sighted users learn it was a pause only from the placeholder flip afterwards. Identical chrome was requested, so defer. | — |
| N2 | NIT | Unsupported (older relay) state | Not renderable: no mock scenario declares an S6 cell with `subagentMessaging` off. Code is a dim one-paragraph sentence in the composer's slot. | Add a `subagent-legacy` scenario cell so the sentence gets a frame. |

Harness lead (not a design finding, for the code stream): `S5/subagent-split` is declared by
`subagent-running` and planned on every device, but the `session-subagent-split` marker never
renders on a phone profile → `NOT MEASURABLE` → `CaptureFailure` (run1: 12 of 48 cells;
each locale run: 2 of 8). `e2e.yml` captures with `--tier ci --devices iphone-se` as one
leg, so that leg will fail on this cell. A per-cell device predicate (split profiles only)
or a declared phone skip is needed.

## Verified OK

- Equal composers in the split: tablet-768 panes 512 pt each, cards 487 pt wide each; ✕
  close present, labelled "Close the subagent pane"; parent composer keeps its own queue,
  More and Stop while a child is open; both panes independently actionable.
- Light and dark both resolved (manifest `themeCheck`), canvas `rgb(242,237,227)` /
  dark token; status strip, prompt, result, composer all legible at 100/200 %.
- Safe areas: bottom inset paid on iPhone 15 (card bottom 802 of 844); landscape side
  insets respected on iPhone 15 landscape.
- RTL (ur): the split mirrors (child pane leading/left, ✕ leading), composer controls
  mirror, Nastaliq placeholder fits at 100 % on 320 pt.
- Eight locales at 100 % on iPhone SE: every placeholder fits; ru at 200 % fits the half
  pane on tablet-768.
- Resume state at 100 %: placeholder "Sending will resume this subagent" + hint + Send
  (no Stop) read correctly; running state shows Stop + Send with the live placeholder.
- a11y ids/labels present in the DOM: `subagent-composer`, `subagent-composer-send`,
  `subagent-composer-stop` (running), `composer-mic`, `composer-attach`,
  `composer-model-chip`; Stop label "Pause this subagent"; hint is a polite live region.

## Not verified here

Keyboard avoidance (no keyboard in headless web; the composer lifts itself through the
dock margin like `thread-screen.tsx`, but with no `limit` — see D2), STT, paste
attachments, the queued pill with a count > 0 (the mock's child has 0 queued steers),
and the model/effort sheets' contents (shared `SessionRunSettingsSheet`, code-read only).
