# Multi-photo Photo Library attach: native iOS before/after frames

**Real native app on the iOS simulator, not a web render.** `com.localoperator.mobile` (Release, embedded
Hermes bundle) on an iPhone 18 Pro, iOS 27.2, light theme (one dark frame), driven by Maestro taps against
an unmodified `tools/mock-relay` (scenario `idle`, run-only random password, synthetic photos: 14 JPEGs
each with a big numeral 1..14, added with `simctl addmedia`; the picker shows the numerals twice because
the set was added twice). The photo picker is the real out-of-process iOS PHPicker. Run 2026-12-18
(EST, UTC-5).

- **BEFORE** = JS bundle of `origin/main` at `7a992754`.
- **AFTER** = JS bundle of PR head `7391dbbe` (session and Home frames after the notice fix; the Home
  pair `03` was captured on `0b29563f`, whose Home code is unchanged by `7391dbbe`).
- Same native binary for both: `7a992754..7391dbbe` touches only `src/**`, `app/(app)/session/[id].tsx` and
  i18n catalogues (no `package.json`, lockfile, `app.config.ts`, `modules/`, `plugins/`, `assets/`), so one
  native Release build and two embedded `main.jsbundle`s is a like-for-like comparison.
  `main.jsbundle` sha256 AFTER (session frames) `a4dffd62…f4db7b`.

| File | What it shows |
| --- | --- |
| `01-picker-before.png` | main: the picker is single-select, no confirm control, no count; one tap closes it. |
| `01-picker-after.png` | PR (session frame `01b`): "Select up to 10 photos.", photos 12, 9, 14 ticked in that order with badges 1, 2, 3, confirm check, "Show Selected (3)". |
| `02-session-composer-before.png` | main: ONE chip after one tap, picker already closed. |
| `02-session-composer-after.png` | PR: THREE chips (12, 9, 14, pick order) from ONE open of the picker. |
| `03-home-composer-before.png` / `03-home-composer-after.png` | the same pair on Home (new-chat composer). |
| `04-session-ten-photos-notice-after.png` | PR: the draft already holds 10 photos (3 picked, then 7 more; the picker header read "Select up to 7 photos."). Photo Library does not open; a neutral line says "This message already has 10 photos. Send it first, then add more." |
| `05-…-dark.png`, `06-…-keyboard-up-after.png` | the same notice in dark, and with the keyboard up. |
| `07-…-gone-after-remove-after.png` | tapping a chip's remove (x) clears the notice. |

04–07 are AFTER only (main has no limit line). All taps are real; the 10-photo state is real, not injected.
Only the first 5 of 10 chips are on screen (the strip scrolls).

**Notice as the screen reader gets it** (Maestro hierarchy): id `composer-attach-notice`, label "This
message already has 10 photos. Send it first, then add more." with a `composer-dismiss-attach-notice`
"Dismiss" button. Source: a `Text` with `accessibilityLiveRegion="polite"` and no alert role. VoiceOver
speech was not exercised.

## Not covered here
Android (picker behaviour read from the `expo-image-picker` 57.0.20 source: `ImageLibraryContract.kt`
takes `selectionLimit` through `PickMultipleVisualMedia`), a physical device, VoiceOver, Dynamic Type at
200%, and the size-trim notice (small synthetic photos cannot reach the 44.7 M-character budget).

## Host workarounds (this machine only; applied equally to both apps)
The iOS 27.2 SDK build traps at launch (`UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`,
documented in `docs/design/components.md`), so the app's recorded SDK was set to 26.0 with `vtool` and the
app re-signed ad hoc; the Keychain needs an ad hoc identity at build time. Neither touches product code.
