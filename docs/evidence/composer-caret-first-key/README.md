# Evidence: first typed character after tapping the pill (issue #544)

**Native iOS simulator, real `TextInput`.** iPhone 18 Pro, iOS 27.2, Debug build of the app against the repo's mock relay (`pnpm mock:relay --scenario long-transcript`), JS served by Metro from each commit. Driven by Maestro 2.14.0: scroll the transcript until the composer is the pill, `tapOn id: composer-pill-field`, then `inputText: "Open"` straight away. Eight runs per commit, each run reads the field back with `copyTextFrom id: composer-input`.

"Before" = `origin/main` `865449ef`. "After" = this PR head.

| File | What it shows |
|---|---|
| `01-before-pill.png` | The scroll-made pill (blank draft, "Message…") that the run taps. |
| `02-before-typed-penO.png` | Before: the field reads `penO`, caret after `pen` (the first letter went to the end). Keyboard suggests "pen". |
| `03-after-typed-Open.png` | After: the field reads `Open`, caret at the end. |
| `04-before-8-runs.png` | Before, runs 1-8: `penO` in 8 of 8. |
| `05-after-8-runs.png` | After, runs 1-8: `Open` in 8 of 8. |

Local-only host notes (not part of the change): Xcode 27.2's only SDK is iOS 27.2 and a binary linked against it asserts at launch without UIScene adoption (see `docs/design/components.md`, "Native evidence status"). The simulator copy of the build had its recorded SDK patched to 26.0 with `vtool` and was ad-hoc re-signed; the ad-hoc build embeds its keychain entitlement, so the relay sign-in worked. Nothing of that is committed.

Unit/model proof: `src/features/session/composer-caret-race.test.tsx` and the `fieldSelectionOverride` cases in `composer-presentation.test.ts` fail on `origin/main` (5 failing assertions) and pass on this head.
