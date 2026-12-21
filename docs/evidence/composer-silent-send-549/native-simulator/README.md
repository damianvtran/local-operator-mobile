# PR #550 (#549) — native iOS simulator before/after, Maestro on the real TextInput

Device: iPhone 18 Pro, iOS 27.2 (pool simulator). Xcode 27.2 (27B52). Maestro 2.11.0 (JDK 17). Debug build of the app, JS served by Metro from each tree via `lanes.py run ios-check --worktree`; ONE native binary for both (JS-only change); mock relay from the PR tree (`tools/mock-relay/relay.ts`, fake password `qa-549-pass`, port 4571).

BEFORE = origin/main `4005f808` (served bundle: 0 hits for `mobile.session.outbox.composer_arm`). AFTER = PR head `4bcd42a1` "fix(composer): release an armed message when the first send is acknowledged…" (served bundle: 20 hits).

Every flow types on the real `composer-input` and taps the real `composer-send` (`inputText`, `tapOn id:`); `clearState` between runs (the keychain is kept, so the own-tunnel sign-in done once persists). That sign-in was walked once through the real own-tunnel form (connect helper; `hideKeyboard` replaced by a tap; notification primer dismissed). It is not part of the frames.

## Frames (`NN-*.png`: left BEFORE | right AFTER; raw frames not committed)

| File | Shows |
|---|---|
| 01-inflight-empty-box | First send held at the relay (`command-ack` barrier). BEFORE: "Your earlier message is still sending…" under an empty box, arrow `…`. AFTER: no line. |
| 02-second-typed | `Second QA message` typed while the first is in flight. BEFORE: line + disabled grey arrow. AFTER: enabled green arrow, no line. |
| 03-after-one-press | One press. BEFORE: nothing happens (disabled). AFTER: armed arrow (ring) + "Will send when your earlier message is delivered." |
| 04-after-release | Barrier released. BEFORE: the second message is still in the box (never sent without another tap). AFTER: both rows in the transcript, box empty, no extra tap. |
| 05-no-route-cached-frame | Conversation loaded, then the relay goes away (`POST /__mock/shutdown`): cached frame, no route. BEFORE: grey arrow, **no reason line** under the draft (the silent grey arrow). AFTER: grey arrow + "Reconnecting" line in the box. |

## Relay evidence (`evidence/startup-*-A.json` admissions + `record-*-A.json` ledger)

In the ledger `at` is the completion time (stamped in `recordRequest`, called from `finish`) and `ms` the duration.

| Run | command id | text | POST completed (UTC) | duration |
|---|---|---|---|---|
| BEFORE #1 | 15465e63-b50d-4d78-8001-a41c4b0ca7d1 | First QA message | 20:35:32.229 | 13385 ms (held) |
| BEFORE | none | the second message was never POSTed (1 command POST in total) | | |
| AFTER #1 | 87fd9a07-62d9-490f-80e5-e923dc5be781 | First QA message | 20:46:38.595 (the ack) | 11648 ms (held) |
| AFTER #2 | 8900ad6f-c5e3-4023-80d7-bfbf36d6bcb4 | Second QA message | 20:46:39.142 | 1 ms (started about 20:46:39.141) |

AFTER: exactly two command POSTs, two distinct ids, the second started 0.55 s after the first's ack, with no tap after the barrier release (the flow's steps after `release.js` are an optional assertVisible and a screenshot).
Maestro's read of the arrow (`console.log` lines in `evidence/maestro-*-A.log`) after typing the second message: BEFORE `DISABLED`, AFTER `ENABLED`.

## Limits

- FLOW B candidates `--fault no-seed` with scenario `ended` (opened by the deep link `localoperator://s/6714def86197`) and with `idle`: on native BEFORE the arrow is ENABLED in both (frames 06/07; same AFTER). The PR's S1/S2 silent-grey states are NOT reproduced on the native app by these holds; no native claim for them. The silent grey arrow IS reproduced natively in the cached-frame/no-route state (frame 05).
- FLOW C (bare `409 session not connected` for a live session): not run. The mock only answers that 409 for an UNKNOWN session id, and the app cannot be driven to send to one without editing tracked files.
- One run per side, no repeat counts. Mock fixtures, fake text.
- A mock barrier is capped at 60 s (`timeoutMs` ≤ 60000), not 120 s; the flow arms it right before tapping Send.
- Host workaround (never committed): Debug build with ad-hoc signing (`CODE_SIGN_IDENTITY=- CODE_SIGNING_ALLOWED=YES`, which embeds the simulated `application-identifier` in `__TEXT,__entitlements`); `vtool -set-build-version iossim 16.4 26.0 -replace` on `LocalOperator` and `LocalOperator.debug.dylib`; `codesign -f -s -` of the .app with the plain (empty) `LocalOperator.app.xcent`. Signing with the Simulated xcent is refused by the simulator ("Security policy issue"). Result: launches, keychain works, own-tunnel connect succeeds. No AppDelegate/Info.plist patch.
- Maestro quirks handled in the scratch flows only: `hideKeyboard` fails on this build; iOS "Save Password?" and the notification primer are dismissed with `(?i)not now`; the RN LogBox toast with a point tap.

Flows are in `flows/` (YAML + the small relay-control scripts); the host-specific build/run wrappers are not committed. Run each flow under `lanes.py run ios-check --worktree <tree>` against `node tools/mock-relay/relay.ts --port 4571 --scenario idle --password <fake QA value>`.
