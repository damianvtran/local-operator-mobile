# Ask answer card and states: rendered evidence

**Web render of the real components, not the iOS simulator or a device.** Both builds
are `expo export --platform web` exports driven with the harness `browser` tool at a
390 x 844 viewport scaled by 0.853 (frames are 334 px wide crops of the phone area,
DPR 1), the same method as [`../ask-queue/README.md`](../ask-queue/README.md). The sheet,
cards, Send bar and states are the REAL components. The relay is a throwaway fake kept
out of the repo (it models `GET /api/asks`, the per-conversation ask stream, and
`ask_respond` / `ask_decline` / `ask_dismiss`; a timed-out ask answered with `ask_respond`
becomes `late`, as the daemon's `AskQueue.respond` allows). All ids are synthetic
(`a-3f07`, `a-9a2c`).

- **BEFORE** = `origin/main` at `ce0f48d2` (PR #532). **AFTER** = this branch.
- Every pair is BEFORE (left) | AFTER (right). Light theme only.
- The "keyboard" is a grey 336 pt block the harness draws while a text field has focus
  (the web has no software keyboard). The app's keyboard store is fed from the same
  focus signal in BOTH builds by a build-time patch that is not part of this PR. The
  sheet's `keyboardDismissMode` is `none` on web in this PR's code (and so in the AFTER
  build only): react-native-web otherwise blurs the field when the sheet scrolls to
  reveal it, which dropped the caret in the web build; on iOS and Android the value is
  unchanged (`interactive` / `on-drag` fire on a finger drag only).
- Round 2 (review remediation, head after `ec531259`): frames 02, 04-08 were re-captured
  from a fresh AFTER build; 01, 03 and 09 are from the first build and those surfaces did
  not change in the remediation.

| Pair | What it shows |
| --- | --- |
| `01-keyboard-other` | Keyboard up on `Other`: BEFORE has only Send and Decline, Dismiss... is gone. AFTER: a Send bar with `...` (More), a "Recommended" tag, the field grown. `after-only/01b` is the `...` menu open: Decline, Dismiss..., and the progress line. |
| `02-multi-questions` | Three questions, keyboard up on the third: BEFORE hides Send and Decline entirely. AFTER: finished questions fold to chips (`Q2 · unit, then integration ✓`) and "Send answers" stays on screen. The pinned question title appears only once the body's own title has scrolled off (so it is absent here, where the title is in view); that appearance is READ (pure rule `titleScrolledOff`, unit-tested), not framed. |
| `03-secret-masked` | Secret: the eye (Show answer / Hide answer), the lock note. `after-only/03b` is revealed. |
| `04-timed-out-kept-draft` | Timed out with a typed draft: a tinted amber state strip, "Your answer was not sent. It is kept below." with "You can still send your answer. It will be marked late." on the same card, Send late, Copy my answer, Dismiss. The sheet title is the neutral "Questions" (a late answer is still possible), not "All caught up". |
| `05-withdrawn-kept-draft` | Withdrawn: the draft stays read-only with Copy my answer, no Send. |
| `06-answered-on-desktop` | Answered on your desktop: the same, with the state line saying where. |
| `07-late-answer-sent` | Send late pressed: "Answered late". BEFORE has no late path (it equals frame 04). |
| `08-refused-answer` | The relay refused a send (frozen view, the ask was already answered on the desktop): BEFORE shows the server's raw sentence in red; AFTER says it once, in the tinted state strip ("Answered on your desktop"), keeps the draft under "Your answer was not sent. It is kept below." and drops the red line. |
| `after-only/10`, `10b` | A secret ask timed out / withdrawn: the secret is never "kept" and never copied, so there is no kept note and no Copy my answer; a timed-out one can still be sent late with the value still in memory, and a withdrawn one shows only its state. |
| `09-declined-cue` | After Decline: "Declined · Next: a-9a2c" (BEFORE: moves on silently). |

## DRIVEN vs READ

**DRIVEN** (clicked or typed in the real page, fake relay log confirmed): 01, 01b, 02, 03,
03b (the eye), 04-06 (the fake relay moved the ask to the state; the draft was typed first),
07 (Send late, relay log `ask_respond a-3f07 -> late`), 08, 09 (Decline from the `...` menu).
**READ** (unit/render tests, not framed): the screen-reader announcements, the haptics,
the sticky-title behaviour with Dynamic Type, every state's icon/tone, the
non-iOS keyboard toolbar.

## Not verified

- No iOS simulator or device frame; the iOS keyboard Done toolbar (`InputAccessoryView`) and
  a real software keyboard's behaviour are not shown. Native build was not run.
- Not framed: dark theme and 200 % text; the Other field growing to 5 lines; the "N more to
  send" tally; the collapsed one-line arrival pill with the keyboard up (now `minHeight`
  44); the pinned question title appearing after the body's title scrolls off.
- Dark theme and 200 % text were not captured for this PR (the render harness has no text-size
  control); the layout classes are the ones PR #532 already verified at 200 %.
- Screen-reader announcements are asserted in render tests only, not heard.
- A refused answer's wording for refusals other than "already answered elsewhere" is covered
  by unit tests only.
