# Translation audit d4-ur-bb86d96e-r1

Locale **ur** · namespace mobile.remote_sessions · keys: device_label.id_tail, device_label.unknown · source 011d5cf42d6dead0c012055c239e4d483a3028e2 · auditor anthropic/claude-opus-5-5 (session bb86d96eb3f7) · translator 310d4237ea0a.

**Verdict: CHANGES_REQUESTED** (2 MAJOR+, 0 minor). Draft values: `ڈیوائس …{tail}` · `کسی اور ڈیوائس`.

## Per key
- `mobile.remote_sessions.device_label.id_tail` — PASS: value correct; doubled noun is a frame defect (ur-F1/F2); bidi: AL… ON L/EN resolves ellipsis to RTL side = reading-start of tail
- `mobile.remote_sessions.device_label.unknown` — PASS: oblique کسی اور matches «کسی اور ڈیوائس پر جواب دیا گیا»; no standalone exposure

## Findings
- **ur-F1 MAJOR** `mobile.sidebar.row.on_device` — current `ڈیوائس {device} پر` → proposed `{device} پر` [b (existing frame value, ur only)]. Rendered now: ڈیوائس ڈیوائس …a1b2c3 پر / ڈیوائس کسی اور ڈیوائس پر. Proposed renders: Studio Mac پر / ڈیوائس …a1b2c3 پر / کسی اور ڈیوائس پر. Visible sidebar row/picker line stutters the noun («device device …») or reads «device some-other-device on». The prefix existed only for first-strong RTL detection (audit ondev-ur-5a0f53 A-ur-1); list-row.tsx and move-sheet now spread useComposedDir(), and the proposed value matches shipped ur subtitle_owner «{state} · {owner} پر».
- **ur-F2 MAJOR** `mobile.sidebar.row_label.on_device` — current `ڈیوائس {device} پر` → proposed `{device} پر` [b (existing frame value, ur only)]. Rendered now: ڈیوائس ڈیوائس …a1b2c3 پر / ڈیوائس کسی اور ڈیوائس پر. Proposed renders: Studio Mac پر / ڈیوائس …a1b2c3 پر / کسی اور ڈیوائس پر. Screen-reader row name speaks the same doubled noun. The prefix existed only for first-strong RTL detection (audit ondev-ur-5a0f53 A-ur-1); list-row.tsx and move-sheet now spread useComposedDir(), and the proposed value matches shipped ur subtitle_owner «{state} · {owner} پر».

## Renders (all 10 frames × named/id_tail/unknown + standalone)
See audit.log `render` lines (exact substitution of shipped frame values; frames are plain text).

## Translator notes (read after freezing judgment, frozen sha256 36c0253783da4675baed7fefff4bfeedaa47ed6aeddd8d3074ae153153a10f99)
Agree on values, bidi analysis and the suggested «{device} پر» follow-up. Disagree on grading: translator called it «awkward, out of scope»; I grade it MAJOR (visible stutter on every unnamed remote row) and require the frame fix with this PR.

## Wave 2
Not run: the auditor does not edit; proposed values were pre-checked (audit.log `proposal precheck`). Wave 2 = re-check only the changed frame keys after the author lands them.

## Not verified
Device-rendered widths/wrapping; native bidi shaping on iOS/Android; human native-speaker review (waived by operator).
