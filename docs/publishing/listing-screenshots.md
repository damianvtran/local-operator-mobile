# Store listing screenshots — the intended set

**Status: refreshed and submission-ready for iOS v0.1.5 (2026-12-05).** The App
Store 6.9-inch frames — all nine — are committed in
`design/store-screenshots/appstore-iphone-6.9/`, the App Store 13-inch iPad
frames — all nine — in `design/store-screenshots/appstore-ipad-13/`, and Google
Play's phone frames — all eight — in `design/store-screenshots/play-phone/`,
each composed from the raw app captures beside it in
`design/store-screenshots/app-captures/`. All 26 frames are generated from the
v0.1.5 web build using clean `store-*` scenarios and `--seed-name "Mac Studio"`.
This file remains
the plan: which screenshots each listing carries, how many, in what order, in
which theme, and how the final assets are made. `design/store-screenshots/README.md`
holds each set's own table and regeneration commands.

The nine shots below are the listing assets. The repository README's screens
(`docs/assets/screenshots/`) are **not** this set — they are documentation
images — and the last section records their freshness.

## The set — nine shots, claim-first order

One capture per shot; the same nine states serve every surface (Play takes the
first eight). The order is **claim-first** — `docs/design/brand-kit.md` § 7.1
puts the transcript, the diff and the approval card first because they are the
product's three claims — and frames 01–02 are what most viewers see, so they
must stand alone.

| # | File slug (same in all three sets) | Shows | Caption (kicker · headline) |
| --- | --- | --- | --- |
| 01 | `01-session-transcript` | a running session: turns, tool rows, tasks and subagents strips, composer | Sessions · "Every session on your machine, in your pocket." |
| 02 | `02-session-diff` | a real fenced diff, a summary table, and a fenced TypeScript code block | Code and diffs · "Diffs and code blocks, as your agent writes them." |
| 03 | `03-approval-card` | the approval card: Approve/Deny and always-allow | Approvals · "Approve each command before it runs." |
| 04 | `04-inline-charts` | interactive inline charts rendered directly inside the conversation transcript, above the composer | Charts · "Charts and metrics, right in the reply." |
| 05 | `05-session-search` | the in-conversation find sheet on a query | Search · "Find any message in the conversation." |
| 06 | `06-sessions-remote` | the session list including remote rows | Computers · "Every computer's sessions, in one list." |
| 07 | `07-move-receipt` | a move's receipt: phase transcript from prepared to done, with a Check the list button | Session handoff · "Move a session between your computers." |
| 08 | `08-new-chat` | the connected home screen with Mac Studio selected, the composer ready, and an active session card below | New chat · "Start new work on your computer." |
| 09 | `09-sign-in` | the Welcome screen: value proposition, Team Bridge card, Sign in with Radient, and Set up your own tunnel | Connect · "Connect to your own computer." |

- Every caption is driven from `design/store-screenshots/frames.json` and
  changes with one re-render; the iPad template carries its own headline on
  frame 01 ("Every session, on a bigger screen.").
- Every slot shows the real app driven against the mock relay; the conversations
  and labels in it are the relay's fixtures, and nothing in the frame is faked.

## Count and order per store surface

| Surface | Template | Rendered dir | Count | Order |
| --- | --- | --- | --- | --- |
| App Store, iPhone 6.9" | `design/store-screenshots/iphone-6.9.html` | `design/store-screenshots/appstore-iphone-6.9/` | **9** (cap 1–10) | 01 → 09 |
| App Store, iPad 13" | `design/store-screenshots/ipad-13.html` | `design/store-screenshots/appstore-ipad-13/` | **9** (cap 1–10) | 01 → 09 |
| Google Play, phone | `design/store-screenshots/play-phone.html` | `design/store-screenshots/play-phone/` | **8** (cap 8 per device type) | 01 → 08 |

- **09 is App Store only**: Play's per-device cap is 8 and the eight feature
  states carry the listing; the Welcome screen stays in the App Store sets.
- The iPad class is **required, not optional** — the app sets
  `supportsTablet: true` and ships tablet layouts (full-width session transcript
  and two-pane sidebar + home views) — and its captures are those tablet
  layouts, not scaled phone shots.
- Fix the set before upload: after an App Store review, changing screenshots
  needs a new version.

## One theme

The set uses **one theme throughout: dark**. Every app capture is the dark
theme, on the frame's light brand canvas; no frame pairs light and dark and no
frame mixes. A light set is a re-capture and re-render, not an upload-time
choice, and is not what these files were rendered from.

## Mapping onto the templates

| Rendered dir | Template | Canvas | App slot | Caption band |
| --- | --- | --- | --- | --- |
| `appstore-iphone-6.9/` | `iphone-6.9.html` | 1320 × 2868 | 1000 × 2172, radius 88 | top, 380 px (13.2 %) |
| `appstore-ipad-13/` | `ipad-13.html` | 2064 × 2752 | 1400 × 1867, radius 56 | top, 470 px (17.1 %) |
| `play-phone/` | `play-phone.html` | 1080 × 1920 | 1080 × 1700, full-bleed | bottom, 220 px (11.5 %) |

- The App Store frames **inset** the app so the caption never stacks on a
  native-size capture (App Store Connect validates the raw image); the slot's
  aspect matches its canvas, so nothing letterboxes.
- The Play slot is taller than a phone screen; each capture is **cropped to the
  slot**, anchored top or bottom per shot (01 top, 02 top, 03 bottom, 04 bottom,
  05 bottom, 06 top, 07 bottom, 08 bottom), never letterboxed.
- Every canvas size is asserted at render time by
  `node design/preview/capture.mjs --target frames` — an off-size canvas fails
  rather than shipping. The slot rule and the store sources live in
  `design/store-screenshots/README.md`.

## How the final assets get made

The committed `frames.json` pipeline produces every listing asset deterministically:

1. **Capture** the app's web export against the mock relay (`tools/mock-relay/`)
   through `tools/visual/capture.ts` — `design/store-screenshots/capture-frames.mjs`
   drives it from `frames.json`, one PNG per frame, and names the world each capture
   needs. The three capture profiles are `iphone-max` (430 × 932 at 3x: 1290 × 2796),
   `tablet-pro` (1024 × 1366 at 2x: 2048 × 2732) and `android-small` (360 × 780 at
   3x: 1080 × 2340), and each is named in the same file.
2. **Fill the template's slot** — the frame is DATA, not a pasted image: the
   capture's path, the eyebrow and the headline arrive as query parameters from
   `frames.json`, and the slot's shell (radius, clip, shadow) is kept.
3. **Render** with `node design/preview/capture.mjs --target frames`, which asserts
   every canvas against the store's spec, every slot's image against the capture's
   own pixels, and that the composed frame carries no build metadata (a spec block
   shipped inside every listing until review round 1 removed it).
4. **Verify before upload**: no alpha (Play wants 24-bit PNG; App Store Connect
   rejects transparency), no secret or harness-world text on any frame, and view
   every frame once — a size check is not visual evidence.

The verified 26 rendered files (`appstore-iphone-6.9/` ×9, `appstore-ipad-13/` ×9,
`play-phone/` ×8, each at its store canvas: 1320 × 2868, 2064 × 2752, 1080 × 1920,
24-bit RGB, no alpha) and the 26 raw captures they are composed from
(`design/store-screenshots/app-captures/`, 1290 × 2796 / 2048 × 2732 / 1080 × 2340,
RGB) are committed in `design/store-screenshots/`, produced by the standard headless
pipeline (`capture-frames.mjs --force` + `capture.mjs --target frames`) and
verified in CI by `node design/preview/capture.mjs --target frames --check`.
The canonical sets carry the v0.1.5 UI, clean `store-*` scenarios, `Mac Studio`
display label, and polished sentence-case captions.

## Related captures: the README screenshots are not this set

`docs/assets/screenshots/` holds all seven documentation screens in both light
and dark themes (14 PNGs total: `welcome`, `sign-in`, `session-list`,
`session-view`, `approval`, `settings`, `refusal`), recaptured on 2026-12-05
from the v0.1.5 web build at 390 pt (`iphone-15` @ 3×, downsampled to
780 × 1688, 24-bit RGB PNG with no alpha) against the clean `store-*` scenarios
and `--seed-name "Mac Studio"`.

## Submission readiness

- **iOS v0.1.5 (App Store):** iPhone 6.9-inch (9 frames) and iPad 13-inch (9
  frames) are ready for App Store Connect upload.
- **Android (Google Play):** Play phone frames (8 frames) are regenerated to
  keep `capture.mjs --target frames --check` green across all surfaces; Google
  Play submission remains deferred until the Android testing track is set up.

Sources: `design/store-screenshots/README.md` (sizes and slot rule; store specs
read 2026-09-29), `docs/design/brand-kit.md` § 7.1, and the `store-shots` lane's
report (2026-10-09).
