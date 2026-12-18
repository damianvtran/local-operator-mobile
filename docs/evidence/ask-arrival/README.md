# Ask arrival layer — rendered evidence

**Web render of the real components, not the iOS simulator.** Both builds are
`expo export --platform web` exports of the app, served by a throwaway same-origin
shim and driven with the harness `browser` tool at a true 390 × 844 viewport (CSS
px, DPR 1). The screens, the banner, the ask bar, the sheet and Settings are the
REAL components; what a web render cannot show is listed under "Not verified".
The simulator frames were deliberately skipped for now.

BEFORE is `origin/main` `61eb30c9` (what ships today; `git archive` export, no
worktree). AFTER is `feat/ask-app-arrival` at the commit that carries this evidence (round-1 remediation on top of `f4485a35`). Frames `01`, `02`, `03`, `04`, `05` and `06` come from `f4485a35`'s build; every frame named below as new or re-captured comes from this commit's build (`07`, `08*`, `09`, `10`, `11`, `12`). The earlier AFTER dark/urgent (`07`) and dark/stale (`08`) frames were replaced. The PR's own
base (#528, `feat/ask-shared-rules`) was not rendered separately: it changes the
sheet's More-Questions door and the counts, which no frame here depends on.

The relay is a **fake**, kept out of the repo: a ~320-line Node shim that serves the
export, forwards everything it does not model to the repo's own mock relay
(`node tools/mock-relay/relay.ts --scenario many`) and models the ask queue itself —
`GET /api/asks`, the list SSE with per-row `asks_open`, the per-conversation
projection SSE with `asks` / `asks_open`, and `ask_respond` / `ask_decline` /
`ask_dismiss` on `POST /api/sessions/{id}/command`. Asks are raised on demand through
a control endpoint, so each frame is a real arrival through the real stream, not a
seeded state. Synthetic ids: `a-3f07`, `a-9a2c`, `a-5e11`; conversations
`6714def86197` ("Refactor the relay client") and `9309a6d5e788` ("Index the vendor
catalogue").

Wire fields **read from** the fixtures (`fixtures/relay/synthetic/asks-populated.json`,
`sse-projection-asks.json`, `docs/relay/contract.md`, `src/contracts/schemas.ts`):
the ask row (`ask_id`, `created_at`, `expires_at`, `timeout_s`, `urgent`, `status`,
`delivered`, `questions[{id, question, options[{label, description}], multi,
recommended, secret, persist}]`), the projection's `asks` / `asks_open`, the list
row's `asks_open`, the command ops and their bodies. **Inferred, not captured:**
`needs_attention: true` + `pending_kind: "ask"` on a list row with an open ask; the
settled row's `answers` / `answered_at` / `answered_by`; the ack body
`{"ok": true, "detail": "…"}` for the three ask ops (the schema requires `ok` and
`detail`; the real detail text is not pinned); `status` words `answered` /
`timed_out`; a monotonically rising `version` on re-emitted projections; the 1 s
expiry sweep. No real relay was touched.

## DRIVEN vs READ

**DRIVEN** (clicked through the real page; the fake relay's log confirms each
`ask_respond`): the "does today's sheet advance" check on BEFORE and the same walk
on AFTER; the banner's **Answer** button; the Settings theme and text-size controls;
every arrival frame (raised live through the stream); the stale-stream frames.

**READ only** (not driven here): haptics, VoiceOver, the 30 s silent-stream refresh,
foreground/background rules, keyboard-up suppression, auto-hide timing beyond "still
on screen about 1 s after arrival".

## DRIVEN: does today's sheet advance after an answer? — **Yes**

BEFORE, two asks waiting in one conversation (`a-3f07` first, `a-9a2c` second):

1. Entering the conversation opens the sheet by itself: "2 questions waiting", `a-3f07`
   open as the card, `a-9a2c` a collapsed row (`before/drive-01-…`).
2. Pick `main`, **Send answer** → relay logs `ask_respond a-3f07 -> answered`. The
   sheet **advances**: the title becomes "1 question waiting", `a-9a2c` is now the open
   card, `a-3f07` moved under **Settled** with "Answered — the agent was told"
   (`before/drive-02-…`).
3. Answer `a-9a2c` too: the sheet **stays open** as "Questions" with both rows under
   **Settled** and no waiting card (`before/drive-03-…`). It does not close itself.

So today's sheet does not strand the second ask after the first is answered; the
reported "second ask stayed unseen" is not explained by the sheet's walk. The same
walk on AFTER (`after/05-…`) behaves identically. The reported bug is in what
**reaches** the reader (frames 01–03, 08 below), not in the sheet.

## pairs/ — BEFORE | AFTER

- `01-…`: a question arrives in the conversation that is open. BEFORE: only the quiet
  bar ("1 question · …"). AFTER: banner "New question" (the open conversation is not named) +
  **Answer**, bar unchanged.
- `02-…`: an **urgent** question arrives in a *different* conversation. BEFORE: the
  screen does not change at all (byte-identical to the frame before it, and to the third).
  AFTER: banner names the other conversation, with the Urgent tag.
- `03-…`: two arrive in a row. BEFORE (`03-…-elsewhere`, a second ask raised in the
  other conversation): still nothing. AFTER: one merged banner "2 new questions from
  Index the vendor catalogue" (a separate run: two non-urgent raised 0.5 s apart).
- `06-…`: Settings → Notifications. BEFORE has no switch; AFTER has "Haptic on new
  question" (on) with its note.
- `07-…`: an **urgent** question arrives in another conversation (light). BEFORE: nothing
  changes. AFTER: banner with the Urgent tag aligned to the first title line, **Answer**,
  and a visible 44 pt **✕** (label: the existing "Close").
- `08-…` (dark): the conversation's stream refused. BEFORE: the ask bar **vanishes
  completely**. AFTER: the bar stays, "may be out of date", still pressable.
- `09-…`: in-app Text size 200 %. BEFORE: bar only. AFTER: the banner stacks - title
  wraps in full, Urgent tag kept, question on two lines, **Answer** full-width below,
  **✕** at the top end (48 px tall on web, `TOUCH_FLOOR`).
- `10-…`: after answering the first of two asks: same advance in both.

## after/ and before/ only

- `after/04-banner-answer-opens-sheet.png`: tapping the merged banner's **Answer**
  navigates to the conversation it names and opens the sheet there.
- `after/08-entry-no-stale-mark.png`: re-entering a conversation that has a waiting ask
  (a cold mount): the bar shows **no** stale mark. `08-grace-3s-after-stream-loss-no-mark.png`:
  the stream refused 3 s earlier: still none (grace 6 s). `08-stale-light.png`: ~11 s
  after the refusal: "may be out of date". `08-stale-dark.png`: dark. `08-stale-light-200.png`
  and `08-stale-dark-200.png`: at 200 % the preview is dropped and the whole sentence
  "may be out of date" wraps instead of truncating to "may be out…".
- `after/10-stale-tap-held-then-opens.png` (**DRIVEN**): with the bar stale, a tap did
  nothing visible; after the stream was restored ("Check again") the held press opened
  the sheet by itself (about 25 s after the tap, inside the 30 s wait).
- `after/11-answer-from-agent-subscreen.png` (**DRIVEN**): Answer pressed on the banner
  while on `/session/<id>/agent/job-run` (the "Tasks and agents" sheet was still open
  over the agent page): the route went to `/session/<id>` and the sheet opened on the
  asked question. The route change is read from the page URL.
- `after/12-ask-bar-pulse-ring.png`: the arrival pulse mid-fade (a 2 px accent ring on
  the bar); a screenshot caught it about 0.2 s after the arrival.
- `before/drive-01…03`: the DRIVEN walk above.

## Not verified

Haptic (a web render cannot buzz; the Settings switch is shown, the buzz is not) and
VoiceOver announcement / roles (the banner's reading order and dismiss action are pinned by `ask-arrival-banner.test.ts`, not heard); the iOS simulator and Android;
landscape and tablets; text sizes other than 200 %; auto-hide timing; the 30 s silent
refresh; foreground/background transitions; a real relay. `03` BEFORE and AFTER are
not the same run (see above). The banner is dimmed behind a native sheet's scrim when a sheet is open (`11`'s source frame): a known follow-up, not drawn over the sheet. The in-app 200 % setting was set by clicking it in Settings and then
navigating inside the app; a full page reload returns to 100 % because the text-size
preference is a runtime value that is not persisted (`src/ui/text-scale-provider.tsx`
comments, ~l.174: "persisting it is a separate decision"). Not changed here.
