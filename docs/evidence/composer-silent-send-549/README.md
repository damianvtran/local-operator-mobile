# Evidence: composer never goes silent while sending, and a second message can be armed (PR #549)

All frames are **web renders of the real session `Composer`** (`src/features/session/components/composer.tsx`; react-native-web export, installed headless Chrome, 393 pt wide at 3×, 320 pt where stated), with `controls` from the real `composerControls()` of each tree. They are **not a native simulator** (the native simulator run is in `native-simulator/`, the real-app web run in `real-app-web/`) and not the design prototype. Keyboard-up states cannot be rendered on web. "Before" = `origin/main` `4005f808`; "After" = this PR head `82fec9a3`. Each 01–08 PNG shows the bottom 330 pt of the 852 pt frame, BEFORE left and AFTER right, light on the top row and dark below. The same inputs feed both trees; the BEFORE tree ignores the inputs it does not have (`queueable`, `armed`). The D1 frames are AFTER only.

The draft is `Can't connect to the VNC` (first message; S1–S3 draft) or `And check the second display too` (second message; S5–S7b, D1c). The attachment is one synthetic gradient JPEG (no real content) padded to 329 KB; the composer's own label reads `JPEG · 329 KB`.

## Before / after

| File | State (real inputs) | BEFORE | AFTER |
|---|---|---|---|
| `01-ended-awaiting-snapshot.png` | S1: `ended`, live frame, `awaitingVisit`, draft + JPEG | grey disabled arrow, no reason | green enabled arrow (waking prompt needs no snapshot) |
| `02-live-awaiting-snapshot.png` | S2: NOT ended, `awaitingVisit`, draft + JPEG | grey arrow, silent | grey arrow + `Reconnecting` line |
| `03-no-route.png` | S3: `connected === false`, draft + JPEG | grey arrow, silent | grey arrow + `Reconnecting` line |
| `04-first-send-in-flight-empty-box.png` | S4: outbox `sending`, EMPTY box, pending row above | `Your earlier message is still sending…` under an empty box | no line |
| `05-second-draft-while-sending.png` | S5: outbox `sending`, second draft typed, not armed | disabled `…` disc + the `still sending` line | enabled green `↑` (`arm: true`, a11y `Send when the earlier message is delivered`), no line |
| `06-armed.png` | S6: as S5 with `armed: true` (what the hook holds after one press) | no counterpart (arming does not exist on main; placeholder) | accent-wash `↑` with a 1.5 pt accent ring + `Will send when your earlier message is delivered.` |
| `07-stalled-waiting.png` | S7: outbox `waiting`, draft typed, **not armed**; pending row `waiting for your computer — still trying` | disabled + `still sending` line | identical: the waiting line still shows when really stalled |
| `07b-armed-in-waiting.png` | S7b: as S7 but the draft was **armed** before the stall | no counterpart (placeholder) | the armed line `Will send when your earlier message is delivered.` replaces the waiting line; arrow disabled (`arm: false`, `armed: true`) |
| `08-409-session-not-connected.png` | S8: relay answers `409 {"error":"session not connected"}` | red `session not connected` in the composer, message put back (`refused`) | no red; pending row in `waiting`, box empty (`retry`) |

## Designer frames (AFTER only)

| File | What it shows |
|---|---|
| `d1a-armed-320pt-200pct.png` | D1a: S6 armed at 320 pt wide, text 100% (left) and 200% (right). At 200% the armed sentence wraps to 3 lines, the field to 2; the arrow keeps its disc, wash and ring; nothing clipped. |
| `d1b-stalled-waiting-200pct.png` | D1b: S7 stalled `waiting`, not armed, at 200% text, 393 pt (left) and 320 pt (right). The pending row's `waiting for your computer — still trying` and the composer's `still sending` sentence both wrap; nothing clipped. |
| `d1c-armed-with-retained-and-attach-notice.png` | D1c (393 pt, shown at 2/3): armed + attach notice (the real `Added 1 of 3 photos…` line, with Dismiss) STACKS with the armed line. Armed + retained-instruction card: the card shows and the armed line is hidden. All three inputs: same as the retained case, attach notice also hidden. |
| `d1d-refused-press-notice.png` | D1d (re-rendered at PR head `52f51996`; AFTER only): a refused Send press. Case 1 (left): controls carry a reason (S2's state, awaiting snapshot, arrow disabled): the press shows NO notice; only the `Reconnecting` reason line under the field. Case 2 (right): the race, controls enabled with no reason but `canActOnVisit` refused: `Reconnecting` goes to `attachNotice`, so the composer paints the neutral Info line (info icon + Dismiss), not the green success box. Both strings are the real `healthCopy()["relay.health.reconnecting"]`; the `notice` prop is `null` in both. |

Measured (read back from the rendered tree's `composerControls()` / classifier output, from `getBoundingClientRect()` on the page, and pixel samples of the PNGs):

- S1 `primary.disabled` true → false; S2/S3 `disabledReason` null → `Reconnecting`; S4 `disabledReason` `still sending` sentence → null; S5 `disabled` true → false, `label` `…` → `↑`, `arm` false → true.
- S6: `armed: true`, a11y `Cancel the queued send`, reason `Will send when your earlier message is delivered.`. Disc fill `rgb(231,241,232)` light / `rgb(19,36,26)` dark (wash), ring `rgb(19,119,66)` light / `rgb(56,201,106)` dark (the accent), ring width about 4–5 px at 3× (≈1.5 pt); the S5 disc is solid accent with no ring. The `selected` accessibility state cannot be read from a web render, so its absence is not shown here.
- S7: `disabledReason` identical in both trees. S7b: `armed: true`, `arm: false`, `disabled: true`, reason is the armed sentence, not the waiting one.
- S8: `outboxVerdict` BEFORE `refused`, AFTER `retry`; composer `error` `session not connected` → null.
- D1a/D1b: `scrollWidth` equals the viewport width in every frame (no horizontal overflow); no `[data-testid]` element scrolls horizontally; the send control is 48×48 pt and fully inside the 852 pt viewport at 320 pt / 200% (bottom edge 802 pt). Root font size 32 px for 200% (the harness's own `lo-text-scale` signal).
- D1c: in the retained frames the composer rendered the retained card; with all three inputs it rendered neither the attach notice nor the armed line (by design: `infoText` is null while a retained or error line is up, and the disabled reason is hidden while the retained card is up).

## How these were produced, and what is not real

- Built with `expo export:embed --platform web` from a scratch entry (kept outside the repo; copied into the worktree for the build only, then deleted; `git status` clean afterwards) at the PR worktree head `82fec9a3` (AFTER). BEFORE frames are the earlier captures from a detached worktree at `4005f808` (unchanged, reused; BEFORE has no S7b/D1). Captured with the repo's `tools/lib` Chrome/CDP helpers, throwaway profile, reaped by pid (0 survivors).
- The pending-echo row is the real `PendingEchoRow` fed a literal `PendingEcho`; the outbox itself is **not** running. `armed`, the outbox phase, `envelopePending` / `retainedMessage`, `attachNotice` and `notice` are passed in as inputs, the way `use-composer.ts` passes them. Pressing the arrow was not exercised here (arm/disarm and send-after-ack are covered by `use-composer-queue.test.ts`).
- Strings in D1c/D1d are the real catalogue/hook strings (`mobile.session.composer.retained_instruction`, `photos_trimmed_size` with kept 1 / picked 3 to match the one JPEG shown, `healthCopy()["relay.health.reconnecting"]`), not typed copies.
- S8 feeds the same 409 body to each tree's real `relayErrorFromResponse` and `outboxVerdict`; the mapping onto the pending row / composer error mirrors `outbox.ts` rather than executing it.
- Frames are the composer region of an 852 pt-tall viewport; the transcript above is blank and there is no screen header, so the composer's host-measured height budget is not the device's.
- Not produced: **armed + retained + attach notice at 320 pt / 200%**. The composer overflows the 852 pt test viewport (send control at y 827–875 pt, partly off-screen) because this fixture lacks the host's measured height budget; a frame of it would not show what a device shows, so it is omitted. Whether the hook can hold an armed draft and a retained envelope at once was not traced; D1c forces the inputs.
- (Superseded at `52f51996`: a refused press no longer uses `notice`; see the D1d row. Earlier observation about the green success box no longer applies.)
