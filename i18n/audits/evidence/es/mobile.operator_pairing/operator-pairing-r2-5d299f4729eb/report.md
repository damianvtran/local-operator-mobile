# Independent translation audit — es / mobile.operator_pairing

- Audit ID: `operator-pairing-r2-5d299f4729eb` · Date: 2026-12-26
- Auditor: `role: i18n-auditor`, session `5d299f4729eb`, model `openrouter/moonshotai/kimi-k3.2-flash` (delegating manager session `9d4c3ad7110d`; independent of translator session `b04d8ee277ef`)
- Audited head: `37812b179279a84dfde073c3f8d96ec62ffe5210` (branch `feat/native-operator-pairing`, PR #561); source English commit `072284e080b254410d01bbbda780b17445dbce07`
- `en` source sha256: `c780c1aae3ebcf78eded1cad199ffe388e29045dd329227702020ce25581b5e1`
- `context` sidecar sha256: `3631444bea1a29ca8072179deb0dbec81b10a2d39a8c2493a9f5c50e7e150df8`
- Target JSON sha256 before auditor fixes (matches translator receipt): `3cf133be0ef7cbff31b8d4cbd2fc76919a0efa48116cc22696c6d87dec0b26fb`
- Target JSON sha256 FINAL (committed bytes): `8dfb64716ac848e719360148877a69189e8b278ffe2746dc4a66f60e3e29a7c6`
- `record.json` sha256: `f2146c2b0a7b7baa430eee98d45cbc046aef10580331e5cd6e60d86cfdfaf5a5` · Auditor receipt: `i18n/receipts/operator-pairing-r2-auditor-es-5d299f4729eb.json`
- Translator receipt `i18n/receipts/operator-pairing-r2-translator-es-b04d8ee277ef.json` preserved byte-identical (`translator` block and status untouched per mobile repo convention).

## Verdict

**passed** — 66/69 passed unchanged by auditor, 3/69 fixed by auditor and re-verified passed; **0 unresolved BLOCKER/MAJOR** (0 unresolved MINOR/NIT).

## Findings and auditor fixes

### es-F1 — MAJOR — `mobile.operator_pairing.unavailable_body` — disposition: fixed
- Old (translator `37812b17`): `Las aprobaciones desde el teléfono aún no están activadas en tu ordenador. En tu ordenador, abre Local Operator → Ajustes → Acceso telefónico y activa las aprobaciones desde el teléfono.`
- New (final): `Las aprobaciones desde el teléfono aún no están activadas en tu ordenador. En tu ordenador, abre Local Operator → Ajustes → Acceso desde el teléfono y activa las aprobaciones desde el teléfono.`
- Reason: Phone access path segment used wire.phone_access.title ('Acceso telefónico', the backend tunnel section title) instead of the shipped Phone access label in mobile src/i18n/catalogues/es ('Acceso desde el teléfono', in mobile.refusal.tunnel_gone.body, mobile.refusal.how_to.body and mobile.computers.setup.open_settings). That label also matches the desktop UI PhoneAccessBlock heading ui.providers.phone.heading ('Acceso desde el teléfono' in local-operator-ui ui.providers.json) and core's phone-approvals remedy wire.operator_setup.tui.approvals_report_not_set_up ('Activa las aprobaciones desde el teléfono en Ajustes → Acceso desde el teléfono'), and reads as access FROM the phone. Settings segment stays 'Ajustes' from shipped mobile.settings.screen_title. Intentionally diverges from core relay.pairing.unavailable.body's label segment to obey the brief's mobile shipped-label rule.

### es-F2 — MAJOR — `mobile.operator_pairing.authority_detail` — disposition: fixed
- Old (translator `37812b17`): `Las aprobaciones desde el teléfono están desactivadas en tu ordenador. En tu ordenador, abre Local Operator → Ajustes → Acceso telefónico y actívalas; luego selecciona Comprobar estado.`
- New (final): `Las aprobaciones desde el teléfono están desactivadas en tu ordenador. En tu ordenador, abre Local Operator → Ajustes → Acceso desde el teléfono y actívalas; luego selecciona Comprobar estado.`
- Reason: Phone access path segment used wire.phone_access.title ('Acceso telefónico', the backend tunnel section title) instead of the shipped Phone access label in mobile src/i18n/catalogues/es ('Acceso desde el teléfono', in mobile.refusal.tunnel_gone.body, mobile.refusal.how_to.body and mobile.computers.setup.open_settings). That label also matches the desktop UI PhoneAccessBlock heading ui.providers.phone.heading ('Acceso desde el teléfono' in local-operator-ui ui.providers.json) and core's phone-approvals remedy wire.operator_setup.tui.approvals_report_not_set_up ('Activa las aprobaciones desde el teléfono en Ajustes → Acceso desde el teléfono'), and reads as access FROM the phone. Settings segment stays 'Ajustes' from shipped mobile.settings.screen_title. Intentionally diverges from core relay.pairing.unavailable.body's label segment to obey the brief's mobile shipped-label rule.

### es-F3 — MAJOR — `mobile.operator_pairing.approval_authority_off` — disposition: fixed
- Old (translator `37812b17`): `Las aprobaciones desde el teléfono están desactivadas en tu ordenador. En tu ordenador, abre Local Operator → Ajustes → Acceso telefónico y actívalas; luego toca Aprobar otra vez.`
- New (final): `Las aprobaciones desde el teléfono están desactivadas en tu ordenador. En tu ordenador, abre Local Operator → Ajustes → Acceso desde el teléfono y actívalas; luego toca Aprobar otra vez.`
- Reason: Phone access path segment used wire.phone_access.title ('Acceso telefónico', the backend tunnel section title) instead of the shipped Phone access label in mobile src/i18n/catalogues/es ('Acceso desde el teléfono', in mobile.refusal.tunnel_gone.body, mobile.refusal.how_to.body and mobile.computers.setup.open_settings). That label also matches the desktop UI PhoneAccessBlock heading ui.providers.phone.heading ('Acceso desde el teléfono' in local-operator-ui ui.providers.json) and core's phone-approvals remedy wire.operator_setup.tui.approvals_report_not_set_up ('Activa las aprobaciones desde el teléfono en Ajustes → Acceso desde el teléfono'), and reads as access FROM the phone. Settings segment stays 'Ajustes' from shipped mobile.settings.screen_title. Intentionally diverges from core relay.pairing.unavailable.body's label segment to obey the brief's mobile shipped-label rule.

## Key derived terminology and safety ground truth

- **Settings label:** shipped mobile key is `mobile.settings.screen_title` (`mobile.settings.title` does not exist). Label = `Ajustes`; used in all 3 desktop paths.
- **Phone access label:** no standalone `Phone access` key in mobile catalogues. Mobile's shipped `Phone access` label in `mobile.refusal.tunnel_gone.body` / `how_to.body` and `mobile.computers.setup.open_settings` = `Acceso desde el teléfono`, byte-identical to desktop `ui.providers.phone.heading` (`PhoneAccessBlock` in Settings) and core's phone-approvals remedy `wire.operator_setup.tui.approvals_report_not_set_up` (`Turn on phone approvals in Settings → Phone access`). All 3 path keys use `Local Operator → Ajustes → Acceso desde el teléfono`.
- **Approve label cross-reference:** `Aprobar` (core `browser.site_approval.option_approve` / `relay.chrome.session.tray.approve` and mobile `mobile.team_bridge.crossing.approve_send` verb). Card buttons `Approve`/`Deny` in `pending-card.tsx` are pre-existing baselined English literals; `planApprovalFailure` runs only on `approved === true`, so Deny is never implicated by these strings.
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
