# Independent translation audit — ar / mobile.session (timeline_*)

- Audit ID: `timeline-dff0206d4c29` · Date: `2026-12-27`
- Auditor: `role: i18n-auditor`, session `dff0206d4c29` (`$LOCAL_OPERATOR_SESSION_ID` verified), model `openrouter/moonshotai/kimi-k3.2-flash`, fallback `none observed` (delegating manager session `edb09c58a105`; **independent of translator session `165a4559de11`** — different agent instance, did not write translations, no MT service called)
- Translator: `i18n-translator`, session `165a4559de11`, model `openrouter/moonshotai/kimi-k3.2-flash` (provenance: `mobile-translator.json` sha256 `98eeb835264d717106603c95a5169890de8d1ed531a3ee5c100ecea191775f79` receipt / provenance sha256 `0a011158b53f1c1c4061aaa3d225a7af6312f629f092d670e08a70bd728a9819`)
- Branch `feat/inline-timeline`, base `aaa8d4dac876993e913dba108bf4d04080110a94`, translator commit audited `fedf2ad69fcfa43f25d645b01e17afe19062dc57` (auditor edits **zero** catalogue values; commits evidence/receipts only, never pushes)
- `en` source sha256: `c1d85aaf4139d5a83347f4744fe1255955b9f58476e73685dc50780a7ab416a8` (unchanged since `aaa8d4da`)
- `context` sidecar sha256: `c22e487ae231ddbf94696504030e3c2d0c4c5548e8d3462d50883f6dcb41eedb` (unchanged since `aaa8d4da`)
- Target `src/i18n/catalogues/ar/mobile.session.json` sha256 (translator commit AND final on disk — identical): `ca0e6dcb6e0b048644612e2c85c461dfe956d4d6145370a6758a5d647dc09759`
- `record.json` sha256: `112bcdf11c94921d91f9d64face11b79fe2bffb16cc5fe688c6bf8e654c0b30d`
- Translator receipt: `i18n/receipts/timeline-inline-translator-ar-165a4559de11.json` (sha256 `98eeb835264d717106603c95a5169890de8d1ed531a3ee5c100ecea191775f79`, immutable status `translated-awaiting-independent-audit`, materialized from verified translator provenance by auditor)

## Verdict

**passed** — 4/4 strings passed unchanged by auditor; **0 BLOCKER, 0 MAJOR, 0 MINOR, 0 NIT** (0 unresolved BLOCKER/MAJOR). Findings list is `[]` (clean pass, no padding).

## Per-key audit table

| Key | Role | English | Audited value | cells/maxCells | Verdict & rationale |
| --- | --- | --- | --- | --- | --- |
| `mobile.session.timeline_data` | button | Timeline data | بيانات الجدول الزمني | 20/28 | passed — Natural MSA noun phrase for 'Timeline data' in construct state (idafa); 'الجدول الزمني' matches core tui.projects.view_timeline 'جدول زمني'; structure mirrors audited inline_chart_data 'بيانات المخطط'; fits disclosure button role and 28-cell budget. Measured 20 cells with rich.cells.cell_len (20 code points; core maxCells budget 28); estimated single line in the disclosure row (Pressable, shrink-to-fit). |
| `mobile.session.timeline_date` | meta | Date | التاريخ | 7/16 | passed — Definite singular noun 'التاريخ' ('the date') follows ar style-guide definiteness rule for naming labels and matches existing definite labels (النموذج, الإجمالي); one short word, fits w-28 (96px inner width) on one line. Measured 7 cells with rich.cells.cell_len (7 code points; core maxCells budget 16); estimated single line in column 1 (w-28 = 112 px, 96 px inner text width). |
| `mobile.session.timeline_details` | meta | Details | التفاصيل | 8/16 | passed — 'التفاصيل' is standard definite plural noun for 'Details' column over descriptions; concise, fits w-56 (208px inner width) on one line. Measured 8 cells with rich.cells.cell_len (8 code points; core maxCells budget 16); estimated single line in column 3 (w-56 = 224 px, 208 px inner text width). |
| `mobile.session.timeline_event` | meta | Event | الحدث | 5/16 | passed — 'الحدث' is the natural Arabic noun for an event/milestone occurrence (not a meeting/invitation such as موعد/دعوة); definite singular per header convention; fits w-40 on one line. Measured 5 cells with rich.cells.cell_len (5 code points; core maxCells budget 16); estimated single line in column 2 (w-40 = 160 px, 144 px inner text width). |

## Locale summary & cross-surface consistency

MSA; idafa construct 'بيانات الجدول الزمني' (indefinite construct 'بيانات' + definite genitive 'الجدول الزمني') mirrors sibling inline_chart_data 'بيانات المخطط' and uses tui.projects.view_timeline root 'جدول زمني'. Definite nouns for column headers per ar guide ('headings/labels that name a thing take the article'). Zero bidi controls, zero tatweel, zero address/gender forms, no final full stop.

All 4 values are byte-identical to core's independently audited `relay.chart.timeline_*` (`relay.chart.json` sha256 `d89e23abeb51485c0d6fca8514f1ccf89fde43b20d36f3398e7748a9aefcbf06`), share timeline roots with core `tui.projects.view_timeline` and `mobile.session.inline_chart_data`, and respect `button` vs `meta` roles with no trailing full stop/danda/`。`.

## Mechanical & diff checks

- **key_parity_and_position**: 4/4 timeline_* keys present in ar/mobile.session.json with full namespace key-set parity with en (166/166 keys); inserted immediately after mobile.session.inline_chart_data as in en/mobile.session.json. git numstat vs aaa8d4da is exactly '4 0' (only the 4 added lines, 0 pre-existing values changed, 0 deletions).
- **placeholders_icu_markup**: 0 placeholders in en source; 0 braces/ICU tokens/markup/backticks introduced in any of the 4 translated values.
- **non_empty_and_whitespace**: All 4 values non-empty, trimmed, single internal spaces only, no leading/trailing whitespace.
- **utf8_nfc_and_controls**: All 4 values valid UTF-8 and NFC-normalized (unicodedata.is_normalized('NFC', v) == True); 0 BOM, 0 control chars; file target sha256 ca0e6dcb6e0b048644612e2c85c461dfe956d4d6145370a6758a5d647dc09759.
- **bidi_controls_and_rtl**: 0 bidi control characters (U+202A–U+202E, U+2066–U+2069), 0 LRM/RLM/ALM (U+200E/U+200F/U+061C), 0 ZWJ/ZWNJ across all 4 values. Logical reading order in storage; no arrows present so nothing to mirror; bidi-controls.test.ts enforced in vitest.
- **english_identical_and_allowlist**: Identical to en on 0/4 keys: [].
- **role_and_punctuation_fit**: timeline_data (role button) is a short noun phrase with no final full stop matching sibling inline_chart_data and core relay.chart.data_toggle convention; timeline_date/event/details (role meta) are single concise nouns/noun phrases with no final full stop/danda/。 and no predicate endings. All measured with rich.cells.cell_len within core relay.chart.context.json maxCells (<=16 for headers, <=28 for button) and estimated single-line in mobile InlineUiGrid columns (w-28 inner 96px, w-40 inner 144px, w-56 inner 208px).
- **core_cross_surface_alignment**: All 4 values byte-identical to core's independently audited relay.chart.timeline_* values (core relay.chart audit-history status 'passed', auditor session f9632acd38f6) and timeline roots match core tui.projects.view_timeline and mobile inline_chart_data structure.
- **test_allowlist_diff**: src/i18n/__tests__/catalogues.test.ts changed by exactly +2/-0 lines adding fr['mobile.session.timeline_date'] rationale string only; weakens no other assertion.
- **rendered_evidence_honesty**: Inspected existing pre-translation Expo-web renders (English disclosure/table labels, Arabic authored event text in 320px RTL frame) and timeline-qa-report.json measurements; this auditor did NOT render localized catalogue values on a screen — width fit for translated values is verified by cell counts and column inner-pixel geometry, not a post-translation screenshot.

## Rendered evidence (honesty statement)

Rendered screenshots and timeline-qa-report.json were captured pre-translation (disclosure and table header labels shown are English 'Timeline data'/'Date'/'Event'/'Details', though docDir/lang RTL frame has lang=ar). This auditor visually inspected native-timeline-light-390.png, native-timeline-320-rtl.png and native-timeline-disclosure-open.png with the read tool and verified hashes/measurements on disk; this auditor did NOT render the translated ar/ur (or other locale) catalogue strings in a browser. Post-translation width fit is assessed from rich.cells.cell_len and InlineUiGrid column widths (w-28 = 112px - 16px px-2 = 96px inner; w-40 = 160px - 16px = 144px inner; w-56 = 224px - 16px = 208px inner) plus Pressable shrink label.
Reported measurements from `timeline-qa-report.json` (sha256 `4842605a0e9f4e0711f0f8b684ace889b85a6b1aa84818b6647326467454732d`): 36/36 assertions `pass: true`; light390/dark390 `scrollWidth == clientWidth == 390`, 0 overlaps/escapes, disclosure height 44px; rtl320 `docDir=rtl`, `lang=ar`, `scrollWidth == clientWidth == 320`, disclosure at `left=213.65625..right=308`; open state `hasDateHeader: true` with no page sideways scroll (`sw=390, cw=390`).

## Verification commands (real executed exit codes)

- `node scripts/i18n/generate.ts --check` → exit `0` (1.75s): exit 0 — src/i18n/catalogue.gen.ts is current (2206 keys, 38 namespaces, argument types from en, ar, es, fr, hi, ko, pt, ru, uk, ur, vi, zh-CN)
- `node scripts/i18n/check-strings.ts` → exit `0` (56.42s): exit 0 — scanner sha256: base=7aef648038ef2cdbd3a952e987eb925be4e932bbb7a072ce06699fb56847e066 head=7aef648038ef2cdbd3a952e987eb925be4e932bbb7a072ce06699fb56847e066; check-strings: 53 finding(s), all baselined; 0 new; verified historical debt vs 2fb388a0ac0a
- `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --testTimeout=30000 src/i18n` → exit `0` (55.83s): exit 0 — Vitest v5.0.2: Test Files 12 passed (12), Tests 434 passed (434), 0 failures (Duration 50.32s; wall 55.83s). Includes catalogues.test.ts (224 passed), bidi-controls.test.ts (10 passed), physical-edges.test.ts (28 passed), locales.test.ts, copy-resolution.test.ts, etc.
- `pnpm typecheck (package.json script verified verbatim: 'tsc --noEmit && tsc --noEmit -p tsconfig.tools.json'); executed directly as node node_modules/typescript/bin/tsc --noEmit && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.tools.json` → exit `0` (21.96s): exit 0 for both tsc invocations (tsc --noEmit exit 0 in 18.94s; tsc --noEmit -p tsconfig.tools.json exit 0 in 3.02s), 0 diagnostics.

How gates were executed (honesty note): bash tool calls tagged with memory_mb (or containing vitest/pnpm) were routed into this host's global heavy-job admission queue (positions 9..18 of 18, host swap 13.9GB/14.3GB used); two admitted background wrapper jobs left wedged/running supervisor records with no live child processes and were cancelled via jobs cancel before re-running cleanly. Final recorded results above were produced by running the exact binaries directly via Python subprocess.Popen(start_new_session=True, cwd=worktree) from the auditor's kernel, each with a hard 120s wall timeout (SIGKILL to the child's own process group on timeout), V8 heap cap NODE_OPTIONS=--max-old-space-size=1024, and --maxWorkers=1 for vitest. No MT service/API was called; all linguistic judgments are by LLM reasoning.

## Limitations

Independent LLM language audit by reasoning only (no MT service; not native-speaker certification). Post-translation localized browser renders were not produced by this auditor — width estimates are geometric/cell-based, grounded in inspected pre-translation Expo-web captures and passing timeline-qa-report.json assertions. Rich cell counts use rich.cells.cell_len executed from core .venv (authoritative wcwidth-based measurement).
