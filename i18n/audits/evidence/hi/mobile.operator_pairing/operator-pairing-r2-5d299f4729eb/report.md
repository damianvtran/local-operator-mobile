# Independent translation audit — hi / mobile.operator_pairing

- Audit ID: `operator-pairing-r2-5d299f4729eb` · Date: 2026-12-26
- Auditor: `role: i18n-auditor`, session `5d299f4729eb`, model `openrouter/moonshotai/kimi-k3.2-flash` (delegating manager session `9d4c3ad7110d`; independent of translator session `b04d8ee277ef`)
- Audited head: `37812b179279a84dfde073c3f8d96ec62ffe5210` (branch `feat/native-operator-pairing`, PR #561); source English commit `072284e080b254410d01bbbda780b17445dbce07`
- `en` source sha256: `c780c1aae3ebcf78eded1cad199ffe388e29045dd329227702020ce25581b5e1`
- `context` sidecar sha256: `3631444bea1a29ca8072179deb0dbec81b10a2d39a8c2493a9f5c50e7e150df8`
- Target JSON sha256 before auditor fixes (matches translator receipt): `70b2a8f1b4a1bafceb339f77ce269514c4b4c6b48f75fbd28b443011ab06fc83`
- Target JSON sha256 FINAL (committed bytes): `f147753711c9369f6c7227087e8712b2c2c707d194f95598253fbfe64c64a8e8`
- `record.json` sha256: `7877c52b6398e912f0733e763ae93065f05c087d0dd052ad833eff03f4ca8418` · Auditor receipt: `i18n/receipts/operator-pairing-r2-auditor-hi-5d299f4729eb.json`
- Translator receipt `i18n/receipts/operator-pairing-r2-translator-hi-b04d8ee277ef.json` preserved byte-identical (`translator` block and status untouched per mobile repo convention).

## Verdict

**passed** — 68/69 passed unchanged by auditor, 1/69 fixed by auditor and re-verified passed; **0 unresolved BLOCKER/MAJOR** (0 unresolved MINOR/NIT).

## Findings and auditor fixes

### hi-F1 — MAJOR — `mobile.operator_pairing.ready_detail` — disposition: fixed
- Old (translator `37812b17`): `{name} हर अनुरोध की समीक्षा करने के बाद इस कंप्यूटर पर अनुरोध स्वीकृत कर सकता है।`
- New (final): `{name} हर अनुरोध की आपकी समीक्षा के बाद इस कंप्यूटर पर अनुरोध स्वीकृत कर सकता है।`
- Reason: MAJOR reviewer-subject drift on the human-review safety condition: '{name} हर अनुरोध की समीक्षा करने के बाद ...' leaves 'समीक्षा करने' without an explicit agent, so its subject defaults to the main-clause subject {name} (the phone), reading 'after {name} reviews each request' instead of EN 'after you review each request'. Context note explicitly requires 'Approval still requires the operator to review each request; never imply automatic approval.' Replacing verbal 'समीक्षा करने' with possessive noun phrase 'हर अनुरोध की आपकी समीक्षा के बाद' ('after your review of each request') makes the human operator unambiguously the reviewer and preserves {name} and full meaning.

## Key derived terminology and safety ground truth

- **Settings label:** shipped mobile key is `mobile.settings.screen_title` (`mobile.settings.title` does not exist). Label = `सेटिंग`; used in all 3 desktop paths.
- **Phone access label:** no standalone `Phone access` key in mobile catalogues. Mobile's shipped `Phone access` label in `mobile.refusal.tunnel_gone.body` / `how_to.body` and `mobile.computers.setup.open_settings` = `फ़ोन एक्सेस`, byte-identical to desktop `ui.providers.phone.heading` (`PhoneAccessBlock` in Settings) and core's phone-approvals remedy `wire.operator_setup.tui.approvals_report_not_set_up` (`Turn on phone approvals in Settings → Phone access`). All 3 path keys use `Local Operator → सेटिंग → फ़ोन एक्सेस`.
- **Approve label cross-reference:** `स्वीकृत करें` (core `browser.site_approval.option_approve` / `relay.chrome.session.tray.approve` and mobile `mobile.team_bridge.crossing.approve_send` verb). Card buttons `Approve`/`Deny` in `pending-card.tsx` are pre-existing baselined English literals; `planApprovalFailure` runs only on `approved === true`, so Deny is never implicated by these strings.
- **Remedy vs buttons:** verified every `pairRemedy: false` key (`approval_authority_off`, `approval_not_yet_valid`, `approval_pending`, `device_unconfirmed`, and `/pair` `authority_detail` / `authority_clock_detail`) omits re-pair instructions; `device_unconfirmed` explicitly states pairing again won't help; every `pairRemedy: true` card key (`approval_expired`, `approval_scope`, `approval_key_unavailable`) names re-pairing AND Approve, with Pair button below. `Check status` cross-references match `check_status` byte-for-byte.
- **Core `relay.pairing` cross-check on identical EN sentences:** 42 byte-identical to core-audited values; 0 justified divergence(s): none.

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
