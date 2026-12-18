# Evidence: steady composer slots, in-place recording, grow-on-tap (PR #539)

All frames are **web renders of the real `Composer` components** (react-native-web export of each commit, headless Chrome, 393×852 pt at 3×), not the design prototype and not a native simulator (Xcode is not installed on the review host). "Before" = `origin/main` `c2f516f7`; "After" = this PR (`aa9143d6`, Undo/flash frames at `4e66446b`). Keyboard-up states cannot be rendered on web.

| File | What it shows |
|---|---|
| `01-mic-position-pill-vs-card.png` | Idle pill vs idle card. Mic centre-x before: pill 341 pt, card 293 pt (48 pt jump); after: 293 pt in both. Red dashed line = 293 pt. |
| `02-recording-pill-and-card.png` | Recording. After: ✕ / ✓ / ↑ at x 48 / 293 / 345 pt in both sizes, waveform and clock in the middle, no "Recording" word. |
| `03-stop-and-steer.png` | Running reply. Stop far right when empty; with a draft Steer far right and Stop one slot left of the mic. |
| `04-clear-draft-undo.png` | "Draft cleared · Undo" in the field after Clear draft (⋯ menu): card (left) and pill (right), light and dark, 100% and 200% text. |
| `05-landed-words-flash.png` | Landed-words flash, light and dark: frames at ~0 / 0.7 / 1.5 s with motion, then reduced motion (no wash). |

Measured (CSS px): mic jump on pill→card 48 → 0; every control 48×48; contrast of the Undo accent text 5.5:1 light / 6.6:1 dark; text over the landed-words wash 14.4:1 light / 14.0:1 dark.
