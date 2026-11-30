# Translation audit — ru — wave 2 (delta) — d4-ru-d4189ac5-r2

Scope: 011d5cf4..67874eb0 · auditor d4189ac5400e (anthropic/claude-opus-5-5) · LLM judgment only · repo untouched

**Verdict: PASS_WITH_MINORS** — 0 unresolved BLOCKER/MAJOR.

## r1 findings
- **ru-F1** (MAJOR) `mobile.remote_sessions.move_pick.cannot_reach`: `{device}: нет связи` → `На {device} — нет связи` — byte-equal to r1 proposal: True.
  - Renders: «На Studio Mac — нет связи» · «На устройстве …a1b2c3 — нет связи» · «На другом устройстве — нет связи»
  - RESOLVED: «На» governs the prepositional fallbacks («На устройстве …a1b2c3», «На другом устройстве»), sentence-initial capital restored, spaced em dash is the standard Russian elliptical-predicate dash; Latin «Studio Mac» is indeclinable so «На Studio Mac — нет связи» is grammatical and parallels sibling on_device «На {device}». Meaning («no connection on/to that device») matches «Can't reach» in a status line.
- **ru-F2** (MINOR) `mobile.remote_sessions.device_label.id_tail`: AGREE deferred MINOR: only id_tail reaches the standalone picker radio row (visiblePeers, session-projection.ts:508) and only when owner_device_name is absent; «устройстве …a1b2c3» is wrong case but unambiguous; a ru-only value change would break the 9 prepositional frames, so a nominative standalone key is a structural (c) follow-up, not a Wave 2 reopen.

## Delta integrity
- device_label drafts: sha256 73e99e4ebdb739d1… matches manifest; committed values byte-equal.
- Catalogue diff: 18 changed values = 4 frames (fr/ru cannot_reach, ur row.on_device, ur row_label.on_device) + 14 new device_label values (es, fr, hi, ru, ur, vi, zh-CN); en unchanged; catalogue.gen.ts carries all 18.
- Redaction-marker hits: 0.

## New findings
None.

Unverified: device widths/wrapping, native bidi shaping, human native review (waived by operator).
