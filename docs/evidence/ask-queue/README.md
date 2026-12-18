# Ask sheet queue — rendered evidence

**Web render of the real components, not the iOS simulator or a device.** Both builds
are `expo export --platform web` exports driven with the harness `browser` tool at a
true 390 × 844 viewport (CSS px, DPR 1), the same method as
[`docs/evidence/ask-arrival/README.md`](../ask-arrival/README.md). The sheet, stepper,
strips, rows and footer are the REAL components; what a web render cannot show is
listed under "Not verified".

- **BEFORE** = `feat/ask-app-arrival` at `20e2f979` (PR #529, the stack base), built from
  a `git archive`. `src/features/session/components/asks-sheet.tsx` and `src/ui/components/sheet.tsx`
  are byte-identical between that commit and `origin/main` (`f28b19bb`), so the sheet in
  BEFORE is what ships today; the base carries the arrival banner, which the
  new-arrival frames need.
- **AFTER** = this branch (`feat/ask-sheet-queue`), build of the commit that carries
  this evidence's code (`bdf4c2e4`).
- Relay: a throwaway same-origin fake relay (the arrival evidence's, ~320 lines, kept in
  the session scratchpad and never committed) in front of the repo's own mock relay
  (`tools/mock-relay`, scenario `many`); it models `GET /api/asks`, the list SSE with
  `asks_open`, the projection SSE and `ask_respond` / `ask_decline` / `ask_dismiss`. Asks are
  raised on demand through a control endpoint, so each arrival is a real arrival through the
  real stream. Synthetic ids `a-3f07`, `a-9a2c`, `a-5e11`, `a-7b20`; conversations
  `6714def86197` (Refactor the relay client) and `9309a6d5e788` (Index the vendor
  catalogue). Wire fields the fake relay infers (not captured from a real relay): as listed in the
  arrival README (settled row's `answers`, the ack body, `timed_out` after the 1 s sweep).

## pairs/ — BEFORE | AFTER (all DRIVEN)

| File | What it shows |
|---|---|
| `01-two-asks-stepped-light` / `-dark-200` | Two asks. BEFORE: a collapsed list (a card only after a tap). AFTER: the head ask as a card with `‹ 1 of 2 ›` (`1/2` at 200 % text), Step \| List. Dark frames are in-app Dark + Text size 200 % together. |
| `02-advance-after-send-light` | Answer the first of two. BEFORE: the sheet jumps to the next ask with no sign. AFTER: green `✓ Sent · 1 of 2 done · Next: a-3f07`, title `1 question waiting`; with one ask left there is no counter or arrows (nothing to step). The frame is taken after the 1.2 s hold (the harness screenshot takes longer than that), so it shows the "Next" state; the line clears itself after about 4 s. |
| `03-last-ask-sent-light` | Answer the last ask. AFTER: strip `✓ Sent · 2 of 2 done` (it does not repeat the title), title `All caught up`, the settled rows, no Step \| List toggle (nothing waits). BEFORE: title `Questions` over the settled rows, sheet stays. After a Decline the strip says `Done` instead of `Sent`. |
| `03-all-caught-up-light` | A second later AFTER, the same frame still open; the sheet then closes by itself about 2 s after the hold (`after/03c-closed-light.png`). BEFORE never closes. |
| `06-list-with-settled-light` / `-dark-200` | Four asks (two waiting, one timed out, one answered). BEFORE: the same rows in one list (the dark-200 BEFORE is the same state as `01`). AFTER: the List view — waiting rows in queue order, a `Timed out` heading, a `Settled` heading, the id at the end of each row. |
| `07-new-question-while-sheet-open-light` | A question arrives (other conversation) while the sheet is open. BEFORE: the banner is drawn behind the sheet's scrim, unreachable. AFTER: a strip naming the source (`New question from Index the vendor catalogue`, or a count when several arrive: `after/07a-two-arrived-light.png`) with a **Show** button, title already `3 questions waiting`. The strip rides above the Send / Decline footer, so the open card does not move. |
| `07-banner-after-10s-light` | The same, 10 s later. BEFORE: the banner is gone (its 8 s timer ran out unseen). AFTER: still held behind the sheet and the strip is still in the sheet (re-captured after the review fixes). |
| `08-timed-out-only-light` / `-list-light` | Both asks timed out while the sheet was open. BEFORE: title `Questions`, rows. AFTER: title `All caught up`, no arrows, `Timed out` label and the existing lapsed card with **Dismiss** (Step). The Step \| List toggle stays in this frame on purpose: with only timed-out asks it is the way to leave an open card back to the list. The List frame has no toggle (nothing to leave, nothing waiting); with no asks at all the toggle is hidden too. |

## after/ only

- `04-step-2of2-light`: stepping with the arrow (`2 of 2`, **Next** disabled).
- `05-draft-kept-light`: picked `release` on 2 of 2, stepped to 1 of 2 and back: the pick and
  the enabled **Send answer** came back as typed (the draft is per ask, `ask-drafts`).
- `07c-after-show`: **Show** jumped to the first new ask (`2 of 4`); the other new ask is still counted by the strip (it names its conversation).
- `03b`/`03c`: caught-up line, then closed.

## Observations in the AFTER frames (reported, not changed here)

1. Decline and Dismiss move on at once with no cue (known follow-up).
2. A queue that holds only timed-out asks says `All caught up` in the title over a card whose
   state line says `Timed out` (that is `askSheetTitle`: nothing is waiting).
3. At 200 % text the title still truncates (`2 questions wa…`); BEFORE does the same.
   Not touched here.
4. Every click that opens the sheet logs `setPointerCapture ... No active pointer` on the web
   build (the sheet's resize gesture under a synthetic click). Present in BEFORE too.

## Not verified

Swipe left/right (the move is `PanResponder`, only its arithmetic is unit-tested; no
drag was driven); VoiceOver / TalkBack and the iOS announcements; Reduce Motion and screen-reader
no-auto-close (unit-tested with a stubbed hook, not run on a device); haptics; the iOS
simulator and Android; 320 / 360 / 430 widths, tablets and landscape; Dark alone and 200 %
alone (only the two combined); the "Sent" hold frame for a non-last ask (it is covered by a
fake-timer render test); a real relay. Frames in `before/` and `after/` are the raw
captures the pairs are built from.
