# Translation audit — ur — wave 2 (delta) — d4-ur-d4189ac5-r2

Scope: 011d5cf4..67874eb0 · auditor d4189ac5400e (anthropic/claude-opus-5-5) · LLM judgment only · repo untouched

**Verdict: PASS** — 0 unresolved BLOCKER/MAJOR.

## r1 findings
- **ur-F1** (MAJOR) `mobile.sidebar.row.on_device`: `ڈیوائس {device} پر` → `{device} پر` — byte-equal to r1 proposal: True.
  - Renders: «Studio Mac پر» · «ڈیوائس …a1b2c3 پر» · «کسی اور ڈیوائس پر»
  - RESOLVED: no doubled ڈیوائس; «کسی اور ڈیوائس پر» uses the oblique the fallback was drafted for; «Studio Mac پر» is natural Urdu postposition order; matches shipped subtitle_owner «… {owner} پر». Line now leads with the slot, so RTL depends on the composedDir spread — verified present (list-row.tsx:368, move-sheet.tsx:477).
- **ur-F2** (MAJOR) `mobile.sidebar.row_label.on_device`: `ڈیوائس {device} پر` → `{device} پر` — byte-equal to r1 proposal: True.
  - Renders: «Studio Mac پر» · «ڈیوائس …a1b2c3 پر» · «کسی اور ڈیوائس پر»
  - RESOLVED: screen-reader fragment no longer speaks «ڈیوائس ڈیوائس»; pushed into the accessibility label parts (list-row-meta.ts:497), not laid out, so no direction dependency.

## Delta integrity
- device_label drafts: sha256 534a3bc6550fe29b… matches manifest; committed values byte-equal.
- Catalogue diff: 18 changed values = 4 frames (fr/ru cannot_reach, ur row.on_device, ur row_label.on_device) + 14 new device_label values (es, fr, hi, ru, ur, vi, zh-CN); en unchanged; catalogue.gen.ts carries all 18.
- Redaction-marker hits: 0.

## New findings
None.

## Direction
`{device} پر` leads with the slot; both visible sites spread `useComposedDir()` on the Text that renders it (list-row.tsx:368, move-sheet.tsx:477) and composed-dir-sites.test.ts asserts the spread plus the Latin-first premise. `row_label.on_device` is an accessibility-label fragment (list-row-meta.ts:497). Test not executed (no node_modules; read-only).

Unverified: device widths/wrapping, native bidi shaping, human native review (waived by operator).
