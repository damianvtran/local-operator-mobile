# Independent translation audit — ur / mobile.operator_pairing

- Audit ID: `operator-pairing-r2-5d299f4729eb` · Date: 2026-12-26
- Auditor: `role: i18n-auditor`, session `5d299f4729eb`, model `openrouter/moonshotai/kimi-k3.2-flash` (delegating manager session `9d4c3ad7110d`; independent of translator session `b04d8ee277ef`)
- Audited head: `37812b179279a84dfde073c3f8d96ec62ffe5210` (branch `feat/native-operator-pairing`, PR #561); source English commit `072284e080b254410d01bbbda780b17445dbce07`
- `en` source sha256: `c780c1aae3ebcf78eded1cad199ffe388e29045dd329227702020ce25581b5e1`
- `context` sidecar sha256: `3631444bea1a29ca8072179deb0dbec81b10a2d39a8c2493a9f5c50e7e150df8`
- Target JSON sha256 before auditor fixes (matches translator receipt): `d48e7a469843943cb8430a2a445ae335bac86b0430dfa1d4dea5667366eea1fe`
- Target JSON sha256 FINAL (committed bytes): `4feb52442a1fdf83fdc7cac02f5a377dff1c0202c9c7ac4521a4a3479f4cfb8c`
- `record.json` sha256: `38a85a119cd7cf25e655dbfd6d992d9354c4c7cd8eaa4156a0df7da4dc68ad02` · Auditor receipt: `i18n/receipts/operator-pairing-r2-auditor-ur-5d299f4729eb.json`
- Translator receipt `i18n/receipts/operator-pairing-r2-translator-ur-b04d8ee277ef.json` preserved byte-identical (`translator` block and status untouched per mobile repo convention).

## Verdict

**passed** — 65/69 passed unchanged by auditor, 4/69 fixed by auditor and re-verified passed; **0 unresolved BLOCKER/MAJOR** (0 unresolved MINOR/NIT).

## Findings and auditor fixes

### ur-F1 — MAJOR — `mobile.operator_pairing.unavailable_body` — disposition: fixed
- Old (translator `37812b17`): `آپ کے کمپیوٹر پر فون سے منظوریاں ابھی آن نہیں ہیں۔ کمپیوٹر پر Local Operator ← ترتیبات ← فون رسائی کھولیں اور فون سے منظوریاں آن کریں۔`
- New (final): `آپ کے کمپیوٹر پر فون سے منظوریاں ابھی آن نہیں ہیں۔ کمپیوٹر پر Local Operator ← ترتیبات ← فون کی رسائی کھولیں اور فون سے منظوریاں آن کریں۔`
- Reason: Phone access path segment used wire.phone_access.title ('فون رسائی') instead of the shipped Phone access label in mobile src/i18n/catalogues/ur ('فون کی رسائی', in mobile.refusal.tunnel_gone.body, mobile.refusal.how_to.body and mobile.computers.setup.open_settings). That label also matches desktop UI ui.providers.phone.heading ('فون کی رسائی') and core's phone-approvals remedy wire.operator_setup.tui.approvals_report_not_set_up ('ترتیبات ← فون کی رسائی'). Path keeps shipped ur '←' arrows ('Local Operator ← ترتیبات ← فون کی رسائی') and zero bidi control characters per bidi-controls.test.ts. Settings segment 'ترتیبات' matches mobile.settings.screen_title.

### ur-F2 — MAJOR — `mobile.operator_pairing.ready_detail` — disposition: fixed
- Old (translator `37812b17`): `{name} ہر درخواست کا جائزہ لینے کے بعد اس کمپیوٹر پر درخواستوں کی منظوری دے سکتا ہے۔`
- New (final): `{name} اس کمپیوٹر پر درخواستوں کی منظوری تب دے سکتا ہے جب آپ ہر درخواست کا جائزہ لیں۔`
- Reason: MAJOR reviewer-subject drift on the human-review safety condition: '{name} ہر درخواست کا جائزہ لینے کے بعد ... منظوری دے سکتا ہے' has no genitive subject on 'جائزہ لینے' (reviewing), so the reviewer defaults to main-clause subject {name} (the phone), implying the phone reviews each request before approving — contrary to EN 'after you review each request' and the context note forbidding implied automatic/self-reviewed approval. Finite clause 'جب آپ ہر درخواست کا جائزہ لیں' ('when you review each request') names آپ explicitly as reviewer. {name} preserved once; no bidi controls; NFC.

### ur-F3 — MAJOR — `mobile.operator_pairing.authority_detail` — disposition: fixed
- Old (translator `37812b17`): `آپ کے کمپیوٹر پر فون سے منظوریاں بند ہیں۔ کمپیوٹر پر Local Operator ← ترتیبات ← فون رسائی کھولیں اور انہیں آن کریں، پھر “اسٹیٹس چیک کریں” منتخب کریں۔`
- New (final): `آپ کے کمپیوٹر پر فون سے منظوریاں بند ہیں۔ کمپیوٹر پر Local Operator ← ترتیبات ← فون کی رسائی کھولیں اور انہیں آن کریں، پھر “اسٹیٹس چیک کریں” منتخب کریں۔`
- Reason: Phone access path segment used wire.phone_access.title ('فون رسائی') instead of the shipped Phone access label in mobile src/i18n/catalogues/ur ('فون کی رسائی', in mobile.refusal.tunnel_gone.body, mobile.refusal.how_to.body and mobile.computers.setup.open_settings). That label also matches desktop UI ui.providers.phone.heading ('فون کی رسائی') and core's phone-approvals remedy wire.operator_setup.tui.approvals_report_not_set_up ('ترتیبات ← فون کی رسائی'). Path keeps shipped ur '←' arrows ('Local Operator ← ترتیبات ← فون کی رسائی') and zero bidi control characters per bidi-controls.test.ts. Settings segment 'ترتیبات' matches mobile.settings.screen_title.

### ur-F4 — MAJOR — `mobile.operator_pairing.approval_authority_off` — disposition: fixed
- Old (translator `37812b17`): `آپ کے کمپیوٹر پر فون سے منظوریاں بند ہیں۔ کمپیوٹر پر Local Operator ← ترتیبات ← فون رسائی کھولیں اور انہیں آن کریں، پھر “منظور کریں” پر دوبارہ ٹیپ کریں۔`
- New (final): `آپ کے کمپیوٹر پر فون سے منظوریاں بند ہیں۔ کمپیوٹر پر Local Operator ← ترتیبات ← فون کی رسائی کھولیں اور انہیں آن کریں، پھر “منظور کریں” پر دوبارہ ٹیپ کریں۔`
- Reason: Phone access path segment used wire.phone_access.title ('فون رسائی') instead of the shipped Phone access label in mobile src/i18n/catalogues/ur ('فون کی رسائی', in mobile.refusal.tunnel_gone.body, mobile.refusal.how_to.body and mobile.computers.setup.open_settings). That label also matches desktop UI ui.providers.phone.heading ('فون کی رسائی') and core's phone-approvals remedy wire.operator_setup.tui.approvals_report_not_set_up ('ترتیبات ← فون کی رسائی'). Path keeps shipped ur '←' arrows ('Local Operator ← ترتیبات ← فون کی رسائی') and zero bidi control characters per bidi-controls.test.ts. Settings segment 'ترتیبات' matches mobile.settings.screen_title.

## Key derived terminology and safety ground truth

- **Settings label:** shipped mobile key is `mobile.settings.screen_title` (`mobile.settings.title` does not exist). Label = `ترتیبات`; used in all 3 desktop paths.
- **Phone access label:** no standalone `Phone access` key in mobile catalogues. Mobile's shipped `Phone access` label in `mobile.refusal.tunnel_gone.body` / `how_to.body` and `mobile.computers.setup.open_settings` = `فون کی رسائی`, byte-identical to desktop `ui.providers.phone.heading` (`PhoneAccessBlock` in Settings) and core's phone-approvals remedy `wire.operator_setup.tui.approvals_report_not_set_up` (`Turn on phone approvals in Settings → Phone access`). All 3 path keys use `Local Operator ← ترتیبات ← فون کی رسائی`.
- **Approve label cross-reference:** `منظور کریں` (core `browser.site_approval.option_approve` / `relay.chrome.session.tray.approve` and mobile `mobile.team_bridge.crossing.approve_send` verb). Card buttons `Approve`/`Deny` in `pending-card.tsx` are pre-existing baselined English literals; `planApprovalFailure` runs only on `approved === true`, so Deny is never implicated by these strings.
- **Remedy vs buttons:** verified every `pairRemedy: false` key (`approval_authority_off`, `approval_not_yet_valid`, `approval_pending`, `device_unconfirmed`, and `/pair` `authority_detail` / `authority_clock_detail`) omits re-pair instructions; `device_unconfirmed` explicitly states pairing again won't help; every `pairRemedy: true` card key (`approval_expired`, `approval_scope`, `approval_key_unavailable`) names re-pairing AND Approve, with Pair button below. `Check status` cross-references match `check_status` byte-for-byte.
- **Core `relay.pairing` cross-check on identical EN sentences:** 41 byte-identical to core-audited values; 1 justified divergence(s): `unavailable_body` — reasons recorded in record.json.

## Mechanical verification on final bytes

69/69 keys in exact en key order; placeholders `{...}` exact per key; 0 empty strings; 0 leading/trailing/double spaces; all NFC; 0 English-identical values; 0 stray braces; 0 bidi control characters (shipped `ur` has 0 LRM/RLM and LRI/PDI only in 4 scheme keys).

## Repository verification commands (run sequentially on final values)

- `pnpm i18n:generate && pnpm i18n:check` → exit `0` (pnpm i18n:generate exit 0; pnpm i18n:check exit 0 (catalogue.gen.ts current, 2102 keys, 36 namespaces; check-strings: 53 finding(s), all baselined; 0 new))
- `./node_modules/.bin/vitest run src/i18n --maxWorkers=1` → exit `0` (exit 0 — Test Files 12 passed (12), Tests 359 passed (359))
- `pnpm typecheck` → exit `0` (exit 0 — tsc --noEmit && tsc --noEmit -p tsconfig.tools.json)
- `./node_modules/.bin/vitest run src/features/operator-pairing --maxWorkers=1` → exit `0` (exit 0 — Test Files 12 passed (12), Tests 76 passed (76))
- `./node_modules/.bin/vitest run src/features/session/use-composer-authority.test.ts --maxWorkers=1` → exit `0` (exit 0 — Test Files 1 passed (1), Tests 1 passed (1))

## Limitations

Independent LLM language audit by reasoning only (no MT service). Rendered visual fit at smallest supported phone width, Nastaliq shaping pixels and native-speaker certification are separate design/QA lanes and are not claimed here. pending-card.tsx Approve/Deny literals are pre-existing baselined strings outside this namespace.
