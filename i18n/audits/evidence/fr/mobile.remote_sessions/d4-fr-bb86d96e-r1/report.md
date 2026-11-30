# Translation audit d4-fr-bb86d96e-r1

Locale **fr** · namespace mobile.remote_sessions · keys: device_label.id_tail, device_label.unknown · source 011d5cf42d6dead0c012055c239e4d483a3028e2 · auditor anthropic/claude-opus-5-5 (session bb86d96eb3f7) · translator 310d4237ea0a.

**Verdict: PASS_WITH_MINORS** (0 MAJOR+, 1 minor). Draft values: `l’appareil …{tail}` · `un autre appareil`.

## Per key
- `mobile.remote_sessions.device_label.id_tail` — PASS: «appareil» per shipped catalogue; article required after «sur»; {tail} once after …
- `mobile.remote_sessions.device_label.unknown` — PASS: «un autre appareil» natural in all 10 frames

## Findings
- **fr-F1 MINOR** `mobile.remote_sessions.move_pick.cannot_reach` — current `{device} est injoignable` → proposed `Impossible de joindre {device}` [b (existing frame value, fr only; optional)]. Rendered now: l’appareil …a1b2c3 est injoignable / un autre appareil est injoignable. Proposed renders: Impossible de joindre Studio Mac / Impossible de joindre l’appareil …a1b2c3 / Impossible de joindre un autre appareil. Visible picker line starts lowercase with both fallbacks; grammatical and meaning intact. Proposed form matches shipped fr «Impossible de joindre Radient…».

## Renders (all 10 frames × named/id_tail/unknown + standalone)
See audit.log `render` lines (exact substitution of shipped frame values; frames are plain text).

## Translator notes (read after freezing judgment, frozen sha256 36c0253783da4675baed7fefff4bfeedaa47ed6aeddd8d3074ae153153a10f99)
Agree with translator (same lowercase flag, same «Impossible de joindre {device}» follow-up). Disagreement: none; I grade it MINOR.

## Wave 2
Not run: the auditor does not edit; proposed values were pre-checked (audit.log `proposal precheck`). Wave 2 = re-check only the changed frame keys after the author lands them.

## Not verified
Device-rendered widths/wrapping; native bidi shaping on iOS/Android; human native-speaker review (waived by operator).
