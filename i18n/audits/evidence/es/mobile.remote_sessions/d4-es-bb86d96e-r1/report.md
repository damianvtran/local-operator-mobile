# Translation audit d4-es-bb86d96e-r1

Locale **es** · namespace mobile.remote_sessions · keys: device_label.id_tail, device_label.unknown · source 011d5cf42d6dead0c012055c239e4d483a3028e2 · auditor anthropic/claude-opus-5-5 (session bb86d96eb3f7) · translator 310d4237ea0a.

**Verdict: PASS** (0 MAJOR+, 0 minor). Draft values: `el dispositivo …{tail}` · `otro dispositivo`.

## Per key
- `mobile.remote_sessions.device_label.id_tail` — PASS: «dispositivo» glossary; «en/con el dispositivo …» natural; article in standalone row acceptable
- `mobile.remote_sessions.device_label.unknown` — PASS: matches «Respondido desde otro dispositivo»

## Findings
- None.

## Renders (all 10 frames × named/id_tail/unknown + standalone)
See audit.log `render` lines (exact substitution of shipped frame values; frames are plain text).

## Translator notes (read after freezing judgment, frozen sha256 36c0253783da4675baed7fefff4bfeedaa47ed6aeddd8d3074ae153153a10f99)
Agree fully.

## Wave 2
No remediation needed; round terminal.

## Not verified
Device-rendered widths/wrapping; native bidi shaping on iOS/Android; human native-speaker review (waived by operator).
