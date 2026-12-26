# Independent translation audit — pt / mobile.operator_pairing

- Audit ID: `operator-pairing-r3-6036d175cca8` · Date: 2026-12-26
- Auditor: `role: i18n-auditor`, session `6036d175cca8`, model `openrouter/moonshotai/kimi-k3.2-flash` (delegating manager session `9d4c3ad7110d`; independent of translator session `edaaeb6aa889`)
- Audited head: `8460f8ed51abfa6de832eaa906379740de787bdb` (branch `feat/native-operator-pairing`, PR #561, local branch head at audit start — never pushed by auditor); base/parent merge commit `4db301a0b5800dbf5d06cbc0ebe2b043fb0b0f6a`
- `en` source sha256: `c780c1aae3ebcf78eded1cad199ffe388e29045dd329227702020ce25581b5e1`
- `context` sidecar sha256: `3631444bea1a29ca8072179deb0dbec81b10a2d39a8c2493a9f5c50e7e150df8`
- Target JSON sha256 before auditor fixes (matches translator receipt): `a5a15d9c44949bf252566e82e90f60ba2707412f50388211136f36559e521f00`
- Target JSON sha256 FINAL (committed bytes): `78ae4e4eb83f87073726765167981a1b1e0f33009ce06533a22855c331588cbc`
- `record.json` sha256: `b98cf4e4073dd6bca50c57fa5a53668d764dd29a01b1cb23b9b3dc37dda9af5d` · Auditor receipt: `i18n/receipts/operator-pairing-r3-auditor-pt-6036d175cca8.json`
- Translator receipt `i18n/receipts/operator-pairing-r3-translator-pt-edaaeb6aa889.json` preserved byte-identical (`translator` block and status untouched per mobile repo convention).

## Verdict

**passed** — 67/69 passed unchanged by auditor, 2/69 fixed by auditor and re-verified passed; **0 unresolved BLOCKER/MAJOR** (0 unresolved MINOR/NIT).

## Findings and auditor fixes

### pt-F1 — MAJOR — `mobile.operator_pairing.authority_expired_detail` — disposition: fixed
- Old (translator `8460f8ed`): `O pareamento deste celular expirou. Pareie novamente para que seu computador emita um novo certificado para a mesma chave e depois confirme lá.`
- New (final): `O pareamento deste celular expirou. Pareie novamente para que seu computador emita um novo certificado para a mesma chave. Depois, confirme lá.`
- Reason: Subject/purpose-clause attachment drift on the human confirmation step: EN 'Pair again so your computer can issue a new certificate for the same key, then confirm it there' makes confirmation on the computer the user's sequential step after re-pairing. Translator's '... para que seu computador emita ... e depois confirme lá' leaves 'confirme' coordinated inside the 'para que' purpose clause whose overt subject is 'seu computador', binding confirmation under the computer subject / re-pair purpose instead of stating the user's next action (same defect class as r2 ur-F2 reviewer-subject drift). Splitting after 'chave.' into 'Depois, confirme lá.' makes 'confirme' an unambiguous você imperative addressed to the user, keeps 'lá' = on the computer (core pt 'aprove lá' / 'senha lá'), and mirrors approval_authority_off ('Depois, toque ...'). {placeholders} n/a; no re-pair button change.

### pt-F2 — MAJOR — `mobile.operator_pairing.approval_scope` — disposition: fixed
- Old (translator `8460f8ed`): `O certificado deste celular não permite aprovações. Pareie novamente para atualizar as permissões do certificado e depois toque em Aprovar outra vez.`
- New (final): `O certificado deste celular não permite aprovações. Pareie novamente para atualizar as permissões do certificado. Depois, toque em Aprovar outra vez.`
- Reason: Ungrammatical non-parallel coordination: 'para atualizar as permissões do certificado e depois toque em Aprovar outra vez' joins a 'para' + infinitive purpose phrase with finite imperative 'toque' under one 'e' with no clause boundary, reading as 'para [atualizar ... e depois toque]'. Splitting into two sentences ('... permissões do certificado. Depois, toque em Aprovar outra vez.') gives clean parallel clauses, matches sibling approval_expired ('Aprovar outra vez') and approval_authority_off ('Depois, toque ...'), preserves 'permissões' for permissions (distinct from 'aprovações' per pt.md), 'Aprovar' cross-referencing core option_approve, and pairRemedy:true (Pair again + Approve both named).

## Key derived terminology and safety ground truth

- **Settings label:** shipped mobile key `mobile.settings.screen_title` = `Configurações`; used in all 3 desktop paths.
- **Phone access label:** Mobile pt's own shipped 'Phone access' label is 'Acesso pelo celular' in ALL THREE mobile sources: mobile.refusal.tunnel_gone.body, mobile.refusal.how_to.body, and mobile.computers.setup.open_settings ('... Configurações → Conta Radient → Acesso pelo celular'). Unanimous in mobile. Intentional divergence from core relay.pairing.unavailable.body ('Acesso do celular') and core wire.operator_setup ('Acesso por celular'), applying the exact r2 auditor mobile-shipped-label rule.
- **Path separators (LTR):** `→` U+2192 in logical order (`Local Operator → Configurações → Acesso pelo celular`).
- **Approve label cross-reference:** `Aprovar` (core `browser.site_approval.option_approve` / `relay.chrome.session.tray.approve`). Card buttons `Approve`/`Deny` in `pending-card.tsx` lines 457/466 are pre-existing baselined English literals; `use-composer.ts:1758-1760` runs `planApprovalFailure` only when `approved` is true, so Deny is never implicated.
- **Remedy vs buttons:** verified every `pairRemedy: false` key (`approval_authority_off`, `approval_not_yet_valid`, `approval_pending`, `device_unconfirmed`, and `/pair` `authority_detail` / `authority_clock_detail`) omits re-pair instructions; `device_unconfirmed` explicitly states pairing again won't help; every `pairRemedy: true` card key (`approval_expired`, `approval_scope`, `approval_key_unavailable`) names re-pairing AND Approve, with Pair button below. `Check status` cross-references match `check_status` (`Verificar status`) verbatim inside `authority_detail` and `authority_clock_detail` (verified by substring assertion).
- **Core `relay.pairing` cross-check on identical EN sentences:** 41 byte-identical to core-audited values out of 42 EN-identical keys; 1 justified divergence(s): `unavailable_body` — reasons recorded in record.json.

## Mechanical verification on final bytes

69/69 keys in exact en key order; placeholders `{...}` exact per key (`{digits}`, `{countdown}`, `{code}`, `{name}`); 0 empty strings; 0 leading/trailing/double spaces; all NFC; 0 English-identical values; 0 stray braces; 0 bidi control characters. `ko` and `uk` locale JSONs are byte-identical to translator's commit (0 changes).

## Repository verification commands (run sequentially on final values)

- `node scripts/i18n/generate.ts && pnpm i18n:check` → exit `0` (generate.ts exit 0 (Wrote src/i18n/catalogue.gen.ts: 2102 keys, 36 namespaces, argument types from en, ar, es, fr, hi, ko, pt, ru, uk, ur, vi, zh-CN); pnpm i18n:check exit 0 (catalogue.gen.ts is current, 2102 keys, 36 namespaces; check-strings: 53 finding(s), all baselined; 0 new; verified historical debt vs 75e29fd80be7))
- `timeout 120 env NODE_OPTIONS=--max-old-space-size=640 ./node_modules/.bin/vitest run src/i18n src/features/operator-pairing --maxWorkers=1` → exit `0` (exit 0 — Test Files 25 passed (25), Tests 509 passed (509) (Duration 19.12s; includes bidi-controls.test.ts and catalogues.test.ts). Earlier run under peak host disk contention hit one 5000ms default-timeout on physical-edges.test.ts scan(); physical-edges.test.ts alone then passed 28/28 (exit 0) and this full combined rerun passed 509/509 with 0 failures.)
- `timeout 180 env NODE_OPTIONS=--max-old-space-size=1024 pnpm typecheck` → exit `0` (exit 0 — tsc --noEmit && tsc --noEmit -p tsconfig.tools.json)
- `timeout 120 env NODE_OPTIONS=--max-old-space-size=640 ./node_modules/.bin/vitest run src/features/session/use-composer-authority.test.ts --maxWorkers=1` → exit `0` (exit 0 — Test Files 1 passed (1), Tests 6 passed (6))
- `./node_modules/.bin/biome check .` → exit `0` (run after receipts formatted on final bytes: Checked 2214 files, 0 errors, 740 pre-existing warnings, 16 infos; full summary in audit.log)
- Python sha256 self-verification over final on-disk bytes → 0 mismatches across all `record.json` and all 4 auditor receipts

## Limitations

Independent LLM language audit by reasoning only (no MT service). Native iOS/Android hardware-backed pairing cannot run on this host; ar RTL verification rendered the real OperatorPairScreen and PendingCard React components via react-native-web and uniwind CSS in installed Chrome via repo tools/lib/chrome.ts (only the useOperatorPairing state hook and native-module edges substituted at bundle boundary, as in prior designer rigs), not native iOS/Android pixel frames. Native-speaker certification is not claimed. On the bonus card render at 360px, approval_authority_off wrapped between 'Local' and 'Operator' across two lines (layout line-break behavior on long path, no overlap/clipping; Pair screen bodies keep 'Local Operator' unbroken); card Approve/Deny English button labels are pre-existing baselined literals outside this namespace.
