# Translation audit d4-ru-bb86d96e-r1

Locale **ru** · namespace mobile.remote_sessions · keys: device_label.id_tail, device_label.unknown · source 011d5cf42d6dead0c012055c239e4d483a3028e2 · auditor anthropic/claude-opus-5-5 (session bb86d96eb3f7) · translator 310d4237ea0a.

**Verdict: CHANGES_REQUESTED** (1 MAJOR+, 1 minor). Draft values: `устройстве …{tail}` · `другом устройстве`.

## Per key
- `mobile.remote_sessions.device_label.id_tail` — PASS_WITH_MINORS: prepositional fits 9/10 frames; cannot_reach fixed by ru-F1; standalone row ru-F2
- `mobile.remote_sessions.device_label.unknown` — PASS: prepositional fits 9/10 frames and matches shipped «на другом устройстве»; cannot_reach via ru-F1; no standalone exposure

## Findings
- **ru-F1 MAJOR** `mobile.remote_sessions.move_pick.cannot_reach` — current `{device}: нет связи` → proposed `На {device} — нет связи` [b (existing frame value, ru only)]. Rendered now: устройстве …a1b2c3: нет связи / другом устройстве: нет связи. Proposed renders: На Studio Mac — нет связи / На устройстве …a1b2c3 — нет связи / На другом устройстве — нет связи. Prepositional label in a nominative slot is ungrammatical and starts lowercase on a visible picker line; the proposed frame governs the prepositional case, parallels the sibling on_device line «На {device}», keeps Latin names indeclinable-safe.
- **ru-F2 MINOR** `mobile.remote_sessions.device_label.id_tail` — current `устройстве …{tail}` → proposed `(keep value) — add a nominative standalone key, e.g. mobile.remote_sessions.device_label.id_tail_standalone = "устройство …{tail}", used by visiblePeers/destPhrase` [c (structural; deferred)]. Rendered now: устройстве …a1b2c3 (move/copy picker destination radio row). Only id_tail can reach the standalone row (visiblePeers requires a device id); wrong case on a rare unnamed-peer row. (a)/(b) cannot fix it without breaking the 9 prepositional frames.

## Renders (all 10 frames × named/id_tail/unknown + standalone)
See audit.log `render` lines (exact substitution of shipped frame values; frames are plain text).

## Translator notes (read after freezing judgment, frozen sha256 36c0253783da4675baed7fefff4bfeedaa47ed6aeddd8d3074ae153153a10f99)
Agree with prepositional choice and with the stated defects. Disagree that a fix needs a new key for cannot_reach: a ru-only frame value «На {device} — нет связи» fixes it under (b). Agree the standalone row needs (c).

## Wave 2
Not run: the auditor does not edit; proposed values were pre-checked (audit.log `proposal precheck`). Wave 2 = re-check only the changed frame keys after the author lands them.

## Not verified
Device-rendered widths/wrapping; native bidi shaping on iOS/Android; human native-speaker review (waived by operator).
