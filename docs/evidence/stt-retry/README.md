# Evidence: Retry on the failed-transcription line (mobile)

PR for the Retry button on a failed transcription. BEFORE = `origin/main` `80443671`; AFTER = `2cca5178` (code).

All frames are **web renders of the real `Composer`** (`src/features/session/components/composer.tsx`; react-native-web export, headless Chrome via the harness `browser` tool), not a native simulator. The Composer is mounted in a throwaway fixture (`harness-stt-retry-entry.tsx`, not product code) with a forced `DictationState`. "Before" = `origin/main` `80443671`; "After" = this PR at `2cca5178` (D1 fix). Each frame is the bottom 240 pt of a 393×852 pt screen at 3× (the composer is bottom-anchored; above it is empty canvas); the 200%-text frames are 1.7× / 1.25× zoom as labelled. Keyboard-up states, real audio, the host height cap (`limit`, fixture passes null) and motion cannot be rendered on web.

| File | What it shows |
|---|---|
| `01-failed-line-before-after-light-dark.png` | The failed line, before (Dismiss only) vs after (Retry + Dismiss), light and dark, 393 pt. |
| `02-after-200pct-and-narrow-wrap.png` | 393 pt @200% text; 320×568 pt @200% text (before beside after — the D1 case: Retry and Dismiss now lead together, sentence full width below); 320 pt @100%; 375 pt @100%. |
| `03-after-transcribing-during-retry.png` | State right after Retry is pressed: the line is gone, the composer shows the Transcribing row (light, dark). The green send button is a fixture artefact (`canFinishAndSend` forced on). |
| `04-after-non-retryable-too-large.png` | "Recording is too large" line: Dismiss only, no Retry (light, dark). |
| `05-after-home-style-composer.png` | Same Composer with the home props (folder chip); the failed line is the same component (light, dark). |

Measured (CSS px = pt, from the live DOM of the fixture, `2cca5178`):

| Config | Before | After |
|---|---|---|
| 393 @100% | Dismiss 48×48 right of sentence (263 wide) | Retry 48×48 @x261, Dismiss 48×48 @x321, 12 pt gap, same row; sentence 203 wide |
| 393 @200% | Dismiss 95.9×48; sentence 215 wide | Retry 68.7×48, Dismiss 95.9×48, same row (y 702), trailing; sentence 134 wide (≥ min 128 = 64×2, so no lead) |
| 375 @100% | Dismiss 48×48; sentence 245 wide | Retry + Dismiss 48×48 each, same row; sentence 185 wide |
| 320×568 @100% | Dismiss 48×48; sentence 190 wide | Retry + Dismiss 48×48 each, same row, trailing; sentence 130 wide |
| 320×568 @200% | Dismiss 95.9×48 trailing; sentence 142 wide | **Retry 68.7×48 @x119.4 and Dismiss 95.9×48 @x200.1, both y 239 (leading row, 12 pt gap); sentence 250 wide on the row below (y 287)** |

Contrast (computed from sampled computed styles): Retry and Dismiss share one style (`text-ink`, underline, 14 px, weight 500): light rgb(33,30,24) on card rgb(254,253,249) = 16.3:1; dark rgb(241,238,230) on card rgb(41,38,29) = 13.0:1. Sentence (danger): light 5.8:1, dark 5.8:1. Hit target: every action ≥ 48 pt tall, ≥ 48 pt wide.

Interaction check (real click through the browser tool on the fixture): clicking Retry removes the line and shows `Transcribing`.

Not rendered / harness caveat: in a background headless tab the web `onLayout` measurement of the actions does not run until the page is painted, so a DOM read taken before any screenshot shows the pre-measure (trailing) form. All numbers above were read after a screenshot had painted the page and were stable across two reads; frames are screenshots.
