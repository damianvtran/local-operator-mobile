# Translation audit — fr — wave 2 (delta) — d4-fr-d4189ac5-r2

Scope: 011d5cf4..67874eb0 · auditor d4189ac5400e (anthropic/claude-opus-5-5) · LLM judgment only · repo untouched

**Verdict: PASS** — 0 unresolved BLOCKER/MAJOR.

## r1 findings
- **fr-F1** (MINOR) `mobile.remote_sessions.move_pick.cannot_reach`: `{device} est injoignable` → `Impossible de joindre {device}` — byte-equal to r1 proposal: True.
  - Renders: «Impossible de joindre Studio Mac» · «Impossible de joindre l’appareil …a1b2c3» · «Impossible de joindre un autre appareil»
  - RESOLVED: all three renders open with a capital, read as idiomatic French error copy, match shipped «Impossible de joindre Radient…» register; meaning of «Can't reach» preserved; named device reads naturally; «l’appareil …a1b2c3» / «un autre appareil» take the direct object without preposition.

## Delta integrity
- device_label drafts: sha256 287d35fe109bd059… matches manifest; committed values byte-equal.
- Catalogue diff: 18 changed values = 4 frames (fr/ru cannot_reach, ur row.on_device, ur row_label.on_device) + 14 new device_label values (es, fr, hi, ru, ur, vi, zh-CN); en unchanged; catalogue.gen.ts carries all 18.
- Redaction-marker hits: 0.

## New findings
None.

Unverified: device widths/wrapping, native bidi shaping, human native review (waived by operator).
