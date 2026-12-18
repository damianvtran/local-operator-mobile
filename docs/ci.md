# Continuous integration and release

CI is the only place this repository builds native apps. The primary development
machine has no Xcode and no Android SDK, and installing them is deliberately out
of scope (see `AGENTS.md`, "Build host assumptions"), so the pipeline is part of
the product rather than plumbing: if it is wrong, the app cannot ship at all. The
decisions behind it are in `docs/adr/0004-ci-cd.md`; this page is the operator's
view — what runs, what it needs, and what to do when it goes red.

## What runs, and what it proves

| Workflow | Trigger | Jobs | What a green run actually proves |
|---|---|---|---|
| `ci.yml` | `pull_request`, push to `main`, weekly, `workflow_dispatch`, `workflow_call` | `changes`, `checks`, `team-bridge-qa` (PR only), `release-staging`, `design-kit`, `ci-gate` (`CI Gate`) | The JavaScript typechecks (both programs), lints, formats and its unit tests pass; the web target bundles; and `CI Gate` (`if: always()`, fail closed) aggregates every fast-tier job into one stable required status check name. `design-kit` costs a macOS runner plus a `brew install`, so it is path-gated by the same `changes` pattern the native jobs use — it runs on a pull request only when `design/**`, `docs/design/**`, `src/ui/**`, `scripts/**` or the configs changed (`CI Gate` allows `design-kit` to be `skipped` ONLY when `changes.outputs.design == 'false'`), and always on `main`, on the weekly sweep and inside a release gate. Green there means the generated styling layer matches `design/tokens/tokens.json`, the contrast contract holds, and every committed asset re-renders (bytes first, pixels second, with the comparison that passed printed). **The preview-sheet step reports `NOT VERIFIED` on a clean runner** — it renders with the shipped typefaces (Figtree, JetBrains Mono), which live in a sibling checkout a runner does not have — and that step is green only because it downgrades its claim to a warning rather than failing. Say "design-kit passed" with that caveat, or run the gate locally where the faces exist. |
| `android.yml` | `pull_request` (native-input filter), `workflow_call` (`full: true`), push to `main`, `workflow_dispatch` | `changes`, `android`, `sound-ios` (sound-path filter on PRs), `sound-android` (sound-path filter on PRs), `internal` (main only) | `expo prebuild` produces the Android project from the config, Gradle assembles a debug APK, **the APK's manifest carries the version the ref derives** (`versionName`/`versionCode` read out of the built APK and asserted), **the release variant's merged manifest carries the local-network declarations** (`android:usesCleartextTraffic="true"`, `ACCESS_LOCAL_NETWORK` — asserted on the release manifest because the debug overlays set the cleartext attribute themselves), and the generated project re-generates identically (byte for byte, except that Xcode project files are compared with their object identifiers normalized — see below). On per-push pull requests, `changes` runs `android` only when native-affecting inputs change; pure `src/**` / `app/**` / `tools/**` / `docs/**` iterations defer `android` to `merge-gate.yml` (`full: true`), while `sound-ios` and `sound-android` stay path-scoped on pull requests to `modules/lop-notification-sound/**`. On `main`, additionally an AAB/APK whose release certificate is verified **not** to be the debug key, and, when configured, a Play **internal** track upload. |
| `ios.yml` | `pull_request` (native-input filter), `workflow_call` (`full: true`), push to `main`, `workflow_dispatch` | `changes`, `ios`, `internal` (main only) | The app builds for the iOS 26 SDK with Xcode 26 on `macos-26`, **launches on a simulator and its process is still running** — `launchctl list` inside the simulator lists the app's `UIKitApplication:<bundle>` job with a pid at t+5s, t+7s and again at least 30 s after launch (the log and summary print the measured elapsed time; under load that probe can follow the t+7s one by a second) — a launchctl read that fails is shown as `unknown`, never `no`, and still fails the job — **no crash report** for its executable was written after launch (one that exists is printed — exception, termination reason, abort message, crashed thread's top frames — and fails the job; `~/Library/Logs/DiagnosticReports`, `/Library/Logs/DiagnosticReports` and the simulator's own log directory are searched, and on the hosted image the reverted-#168 negative control's report landed in the first about 199 s after the launch returned, so a dead app's run waits for it until 300 s after the launch while a live one waits not at all; a dead app with no report gets an inventory of what did land), **the app's own log, stderr and stdout carry no fatal** (`Unhandled JS Exception`, `RCTFatal`, `Terminating app due to uncaught exception`, `libc++abi: terminating`, `EXC_CRASH`, `SIGABRT`; read with a `process ==` predicate so another process cannot fail it). The t+5s frame's difference from the installed home screen is **reported, not asserted**: a dead app has measured 0.14% and 73.81% against it and a live one 73.33% and 73.52%, so it cannot judge a crash and liveness is the verdict. Red runs upload their frames and the app's stdout, stderr and log read too. Liveness is the primary signal because builds 419, 446 and 449 crashed natively at launch and passed the frame-and-JS-fatal version of this gate: their frame was the springboard, 23.05-23.06% different from the old pre-install baseline (it shows the page with the new icon), against 73.63% for a build that rendered; the abort itself reaches only the app's **stderr** (`libc++abi: terminating due to uncaught exception of type facebook::jsi::JSError: [Worklets] …`), which is why stderr is captured; `scripts/ci/ios-launch-gate.ts` does the judging. The settle delta between two captures two seconds apart is **reported, not asserted**, in pixel-channel bytes: a byte-identity gate was tried and removed because a working UI with a caret moves (measured, run 36727261140). The version in the built app's `Info.plist` is asserted against the one the ref derived, **the built `Info.plist` carries `NSLocalNetworkUsageDescription` and the ATS local-networking configuration** (`NSAllowsLocalNetworking` plus the private-range `NSExceptionDomains` — which mechanism the OS honours is Apple's ambiguity, ADR 0002 §5), and the native project re-generates identically. Content is not judged here — a wrong screen renders just as green. On per-push pull requests, `changes` runs the build only when native-affecting inputs change; pure JS/UI pushes defer to `merge-gate.yml` (`full: true`). On `main`, additionally a signed IPA and, when configured, a TestFlight upload. |
| `e2e.yml` | `workflow_call` (from `merge-gate.yml`), push to `main`, nightly, `workflow_dispatch` | `harness`, `mock-relay-contract` on `merge-gate.yml` and `main` push; `docs-commands`, `web-audit` (one leg per `ci`-tier device), `web-audit-verdict`, `web-audit-core`, `maestro-android` nightly and on demand only (see [Frames and the device sample: nightly and on demand](#frames-and-the-device-sample-nightly-and-on-demand)) | **The harness was present and its suites ran** — the `harness` job FAILS when it is absent rather than skipping, so a green `e2e` cannot mean "the thing did not run". Then: `pnpm e2e:relay` in its own job (which prints its own assertion count — quote that line, not a number written here) and `pnpm e2e:divergences`; `pnpm e2e:typecheck` in the audit job and in `ci.yml`'s `checks` on every PR (the only typecheck `tools/**` and `e2e/**` get — `pnpm typecheck` covers the app and `scripts/**` only); the web export driven in headless Chrome into a frame per audit cell with every frame checked against the design kit's rubric, and `pnpm e2e:canary`. That audit is **two jobs, not one**: `web-audit` is a device matrix with one leg per `ci`-tier profile (each leg captures and audits only its own profile, and the flows that are not per-cell — the inbox-return proof with its base export, and the canary — run once, on the `flows` leg), and `web-audit-verdict` folds the legs into a single pass/fail, because a failed matrix child would otherwise read as cancelled rather than red. **Every command goes through the harness's own package scripts**, never a file path, so a rename inside the harness cannot silently disable this workflow. **The bounds come from measurements, not from hope**: `pnpm e2e:relay` is the harness's slowest documented command — its own note says the contract plus the canary's mutation self-test is "LOAD-DEPENDENT: 28 minutes measured on this host at load averages 32-46, ~13 minutes on a quiet one" and sizes its default bound at 45 (`--timeout 2700`), and a reviewer's attempt on this host was killed at ~14 minutes inside the mutation group at load 120-226 — so that job gets **45 minutes** and the step 25 — the job's bound covers its parts (install + the contract + the divergence check), not its largest one, and the install prints its own duration so the next person sizing this has a measurement — rather than the 15 minutes it had, which could only ever report a timeout. `pnpm e2e:docs` (every command `docs/e2e/README.md` names, the relay one included) runs only in the nightly `docs-commands` job; on a pull request it would run the relay contract a second time for no extra coverage. The relay job installs explicitly with `--frozen-lockfile`, because the implicit install pnpm 12 performs before a script (`verify-deps-before-run`) was already happening: measured, a "no install" job pulled 631 packages into a tree that had none. Maestro runs the flow set on an Android 16 emulator — nightly and on demand only, because it is the slowest job here and the harness's own note asks for it that way; it, `docs-commands`, `web-audit`/`web-audit-verdict` and `web-audit-core` are the jobs absent from a green merge-gate run (skipped by their event guard). |
| `merge-gate.yml` | `pull_request: [labeled]` (`ready-to-merge` via `pnpm merge-gate <pr>`), `workflow_dispatch` | `ios` (`full: true`), `android` (`full: true`), `e2e`, `merge-gate` (`Merge gate (full suite)`) | The terminal pre-merge gate on `refs/pull/<n>/merge`. Calls `ios.yml` (`full: true`), `android.yml` (`full: true`), and `e2e.yml` unconditionally, and fails closed (`if: always()`) unless all three conclude `success` — never `skipped`, `failure`, or `cancelled`. |
| `release.yml` | tag `v*` (or `workflow_dispatch` with a tag and `dry_run`) | `version`, `credentials`, `fastlane`, `gate` (= `ci.yml`), `android`, `ios`, `publish`, `testflight`, `app-store`, `summary` | The same gate a pull request runs, the platforms named by `RELEASE_PLATFORMS` (default `ios`) built and signed, validated hand-written App Store "What's New" notes (`release/app-store-notes.md` matching the tag's `X.Y.Z` and differing from the previous tag), a GitHub Release carrying their artefacts (APK/AAB and/or IPA), and the matching store flows: Play internal track from `publish` (Linux), TestFlight upload from `testflight` (`macos-26`, after the Release exists), and automated App Store review submission (`AFTER_APPROVAL`, automatic release on approval) from `app-store` (`ubuntu-latest`, waiting for Apple to mark the exact build `VALID`). `summary` reports all of them. |
| `app-store-submit.yml` | `workflow_dispatch` on `main` only | `submit` | Standalone verify-only (`submit: false`, default) or submit/retry (`submit: true`) path for an already-tagged iOS build in App Store Connect without rebuilding the IPA or recreating the GitHub Release. Reads the build number from `refs/tags/<tag>:release/build-number.txt` and validates `release/app-store-notes.md` on `main`. Supports optional `release_type` (`AFTER_APPROVAL` / `MANUAL`), `phased_release`, and explicit `cancel_active_review` (default `false`). |

Native jobs are **skipped, not failed**, on a per-push pull request that touches
no native-affecting inputs (`ios/**`, `android/**`, `modules/**`, `plugins/**`,
`assets/**`, `design/tokens/tokens.json`, `design/app-icon/**`,
`design/fonts/**`, `app.config.*`, `app.json`, `eas.json`, `package.json`,
`pnpm-lock.yaml`, `babel.config.*`, `metro.config.*`, `tsconfig.json`,
`scripts/ci/**`, `.github/workflows/{ios,android,merge-gate}.yml`), while
`android.yml`'s `sound-ios` and `sound-android` jobs stay path-scoped on pull
requests (comparing `FETCH_HEAD...HEAD`) to `modules/lop-notification-sound/**`
(plus `scripts/ci/notification-sound-*` and `.github/workflows/android.yml`).
That decision is implemented inside `ios.yml` and `android.yml` by a `changes`
job that inspects the diff, never by `on.paths`: a workflow excluded by a path
filter does not skip, it never runs, and a required check that never runs can
never be satisfied.

### Two-tier pull-request CI (`CI Gate` + `Merge gate (full suite)`)

Pull requests use the same two-tier structure as `local-operator` and
`local-operator-ui` so pure TypeScript/UI review iterations do not burn the
shared `macos-26` pool on every push:

1. **Per-push fast tier (`CI Gate`)**: `ci.yml` runs on every PR push (~3.5 min
   on Linux; `design-kit` runs only when design inputs changed). `ios.yml` and
   `android.yml` build per push only when native-affecting inputs changed;
   `e2e.yml` does not trigger per push.
2. **Terminal merge gate (`Merge gate (full suite)`)**: once review rounds are
   clean and `CI Gate` is green on the final head SHA, run
   `pnpm merge-gate <pr>` (`scripts/ci/merge-gate.ts`). The helper verifies
   `CI Gate` succeeded on `headRefOid`, removes `ready-to-merge` if already
   present, re-adds `ready-to-merge`, and confirms a `merge-gate.yml` run
   queued. `merge-gate.yml` invokes `ios.yml` (`full: true`), `android.yml`
   (`full: true`), and `e2e.yml` unconditionally on `refs/pull/<n>/merge` and
   fails closed unless all three succeed. Pushing a new commit after arming
   strands the check on the old SHA (`Expected`); re-run `pnpm merge-gate <pr>`
   on the new final head.

One consequence is worth stating plainly, because it is the difference between a
green tick and a proof: a **skipped** job is never the thing a green run proves.
The only skip that can appear in a green fast-tier run by design is the
path-gated `design-kit` (when `changes.outputs.design == 'false'`, enforced by
`CI Gate`) and the non-native per-push skip in `ios.yml`/`android.yml`. At
`Merge gate (full suite)`, **zero skips are accepted**: `ios`, `android`, and
`e2e` must all conclude `success`, and the `e2e` detector refuses to skip at
all (a run whose `harness` job fails is red, with the missing pieces named in
the annotation).

### One pending run per group, and literal prefixes for reusable workflows

GitHub keeps a single *pending* run per concurrency group: a run that queues
behind an already-pending one replaces it, and the replaced run ends as
`cancelled` without a single job starting. In addition, inside a workflow called
via `workflow_call`, `github.workflow` evaluates to the **caller's** workflow
name and `github.event_name` to the caller's event (`pull_request` when called
from `merge-gate.yml`). Therefore `ci.yml`, `ios.yml`, `android.yml`, `e2e.yml`,
and `merge-gate.yml` all use **literal workflow prefixes** (`ci-...`, `ios-...`,
`android-...`, `e2e-...`, `merge-gate-...`) plus `github.event_name` and
`github.ref` — so `merge-gate.yml` never deadlocks with its callees, sibling
callees (`ios`, `android`, `e2e`) never cancel each other on `refs/pull/<n>/merge`,
and `e2e.yml` additionally keys manual dispatches on `proof_mode` so neither the nightly (e2e only) nor a merged
push can drop a queued manual run, and two proofs never queue against each other. Both directions
were measured on `main`: dispatch 40157909029, queued 03:21:30Z, was cancelled one
second after the 03:17 nightly (40158909122) was created; and the other way round,
push run 39543983044, created 04:25:45Z, was cancelled at 04:26:54Z with no jobs
at all, one second after dispatch 39544082930 was created in the same lane.
`scripts/workflow-concurrency.test.ts` fails if any of those keys stops
distinguishing its triggers or its refs, and requires `cancel-in-progress` to
render false on `refs/heads/main` for every `schedule` and `workflow_dispatch`
run in every workflow that declares a concurrency block — stated in the file, not
inherited from a default. It covers every workflow in which two events can race
for one ref.

**Superseded push and pull-request runs are cancelled, `main` included, where
nothing can upload** (2026-11-18). The operator's account shares ONE
concurrent-job pool across every repository; at 04:50Z on 2026-11-18 about 10 of
~17 running jobs were this repository's E2E/Maestro/iOS-simulator jobs while
local-operator's release gate sat queued 80+ minutes. So `e2e.yml` cancels an
in-progress `push` or `pull_request` run when a newer one lands in its lane, and
`ci.yml` cancels a superseded `push` on `main` (it already cancelled pull
requests). Neither uploads anything outside GitHub on a push. `android.yml` and
`ios.yml` keep `main` uncancelled — a main push there can sign and upload to the
Play internal track or TestFlight — and `release.yml` keeps
`cancel-in-progress: false`. The test pins both lists: a workflow in
`PUSH_SUPERSEDE_ON_MAIN` must cancel a main push, and `android.yml`, `ios.yml` and
`release.yml` may never join it. A nightly or a manual proof is never cancelled
while running on any ref; the one pending run a group may hold is still replaced
by a newer run in the same lane.
The two `account-routing-*` lanes deliberately keep their own pre-existing key so
their artefacts and baselines stay comparable, and `release.yml` keeps
`workflow`+`ref` because its two triggers meet only on a tag, where both are the
same release of the same artefacts.

## Corrected U-08 fragment verification (remote CI only)

Control readiness uses the unique TurnBar's rendered caret (`▸` condensed,
`▾` expanded), which comes from its actual open state. Missing `aria-expanded`
is recorded as absent, not interpreted as false; when present it must agree.
The web adapter does not forward the app's native `accessibilityState.expanded`:
[run39698089334](https://github.com/damianvtran/local-operator-mobile/actions/runs/39698089334)
failed on that unsupported attribute assumption before any geometry verdict.
Missing/ambiguous controls, missing/wrong carets and contradictory ARIA still
refuse verification. A nonempty client-rect list alone is not readable paint:
the target and glyph require positive-area boxes, and computed display,
visibility and opacity are inspected through every ancestor. Hidden/transparent,
unreadable or unknown styles, collapsed target/glyph boxes and zero accumulated
opacity refuse. The failed property, ancestor depth, measured value and bounded
style trace accompany the control diagnostics; missing ARIA still stays null.
This is a control-readability gate, not raster/occlusion or geometry clearance. The separate pre-existing web ARIA omission is not repaired
by this harness change; native app semantics are unchanged.

Each ready cell and completed geometry record is persisted separately, so later
failure preserves partial progress without claiming complete verification.
On error, before page teardown, `failure.json` records phase, cell/theme/state/path,
expected/observed control data, readiness, environment and completed cell keys;
`failure.png` captures the live page when available within a1.5-second bound.
Unavailable/invalid/over-budget screenshots are explicitly reported, not passed.
The existing5MiB aggregate cap reserves space for context and the outer
`NOT-REPRODUCED.json` receipt. Partial/failure artifacts are not geometry PASS
and never replace complete four-cell plus genuine-collision coverage.

```sh
gh workflow run e2e.yml --ref <branch-or-tag> -f proof_mode=u08-fragment-verification
```

This explicit mode reuses the existing bounded U-08 job: only bootstrap plus
that job, 30 minutes including locked web setup, at most five minutes afterward,
and at most 5 MiB total geometry/PNG output (with space reserved for failure
receipts). No full core/matrix/native sweep is added. It re-drives exactly four
original canonical cells: iPhone 15, 390×844/DPR 3, top 59/bottom 34, 150%,
light/dark × condensed/expanded, synthetic long-transcript. Records are explicitly
derived from the original matrix's two route hooks, not reconstructed old DOM
fragments. Actual theme, scale, insets and expanded-control state are checked.

Readiness requires the requested session pathname AND both synthetic first-turn
transcript rows (the ledger prompt and `Turn 1 done:` answer prefix generated by
`longConversation`), plus exactly one visible `turn-bar-m-conv-00-user` with the
expected readable caret and matching ARIA when supplied. A skeleton, another
session, absent/duplicate control or missing transcript cannot count as ready.
These affirmative facts are polled within the existing 45-second cell budget;
there is no extra sleep, increased timeout or new canonical-attempt allocation.

Historical admission is reported separately in every cell: the exact old node
path, 100% smaller-envelope overlap and 22×18 intersection still define an
`EXACT-FAMILY-MATCH`; absent/ambiguous matches remain `NOT-REPRODUCED`. Neither
status claims a replay of the historical instrument. DOM/font drift is never
silently relabelled as historical reproduction.

Current-scene admission instead requires the unique requested TurnBar, its
unique caret and at least one other own-text node. EVERY own-text node under
that control must have positive actual paint fragments; every pair must be
paint-disjoint and the unchanged global U-08 check must have no FAIL. Actual
policy decisions are retained; a pair that never entered layout admission is
explicitly `NO-LAYOUT-CANDIDATE`, not an invented U-08 exception. All target text
geometry must stay stable around its PNG. Missing, ambiguous or capped evidence
is not success. One existing canary pair (`modal-collide-a`/`modal-collide-b`)
must still FAIL under the same canonical metrics/env setup. Empty/partial
coverage, an unexpected U-08 failure or a missing positive collision fails the
verification. Fixture tests validate these admission/refusal contracts only;
they do NOT establish canonical geometry PASS.

The corrected probe uses direct-own-text Range fragments for pure text, including
applicable owner-overflow clipping before the existing ancestor clip walk. U-08
measures exact rectangle unions/intersections without filling envelope holes or
double-counting fragments; the 25% and greater-than-1pt contact tolerances remain.
Controls, backgrounds, borders, images/SVG and mixed paint retain conservative
boxes. Missing legacy fragment data also retains its box; observed empty fragment
sets mean no text paint. Other rules' `visibleRect` contract is unchanged. Range
rectangles are typographic boxes, not exact raster glyph ink.

Artifacts identify the corrected schema/current probe, policy-module and math
hashes separately from the immutable historical incident fingerprints and hosted
before proof. This verifies the four cases plus the positive control, not an
all-matrix/app/native/IME clearance. Historical capture reports have no fragment
sets and must not be retroactively relabelled green.

## One-cell U-08 geometry diagnostic (historical instrument only)

**The repaired instrument intentionally refuses this old mode before web export.**
Its original probe/policy hash constants are retained, not repinned to the repair.
The following documents the historical proof; the already retained hosted packet
is the before evidence. Use the explicit corrected mode above for new validation.

`proof_mode=u08-geometry-proof` with default/full stage dispatches only the
harness bootstrap plus one diagnostic job (30-minute total cap; under 5 minutes
after web setup). It exports the unchanged application remotely, then reuses
`auditCell`/`freshPage`, the canonical device/media/env() inset override, seed,
scenario pin and readiness on the original dark/150% condensed long-transcript
cell: 390×844, DPR 3, top 59/bottom 34. No local approximation or full core/native
sweep is part of this proof.

```sh
gh workflow run e2e.yml --ref <branch-or-tag> -f proof_mode=u08-geometry-proof
```

**Success means the original 22×18/100% U-08 FAIL reproduced, not audit PASS.**
The ordinary extraction string and U-08 decision arithmetic remain unchanged;
a diagnostic-only observer after FAIL identifies actual nodes. Per-pair data
includes original rectangles, ancestry, nearest pressable, element/text Range
fragments and their canonical clipped intersections. A screenshot is associated
with stable pair fingerprints before/after. Admission requires one unique match
to the persisted raw detail family in the original scene and actual fixture
TurnBar ancestry; matching dimensions alone are insufficient. Historical node,
text and control identities were not persisted and are discovered, not guessed.
Text fragments respect applicable owner overflow before the unchanged canonical
ancestor clip walk; self-clipping styles/region are recorded. Missing reproduction, unsupported
env() override, readiness/identity drift or data above 5 MiB fails explicitly.
Only geometry JSON and one PNG (or a not-reproduced receipt) are retained 7 days.
No overlap threshold, exemption, product layout or existing proof mode changes.
Record the source/run SHA and inspect evidence before choosing a fix; these
measurements do not decide in advance whether the failure is real or geometric.

## Frames and the device sample: nightly and on demand

Since 2026-11-18 a pull request or `main` push runs only the cheap E2E gates:
`harness` and `mock-relay-contract` (plus `ci.yml`'s `checks`, which now also
runs `pnpm e2e:typecheck` for `tools/` and `e2e/`). The frame audit (`web-audit`,
two ~45-50 minute device legs, and its `web-audit-verdict`), the core device
sample (`web-audit-core`), `docs-commands` and `maestro-android` run on the 03:17
UTC nightly and on a full manual dispatch only. They moved off every push and PR
because they dominated the account's one shared concurrent-job pool (see the
concurrency section above); on a PR both `web-audit` jobs are **skipped**, never
a red verdict for legs that did not run.

A PR author who needs frames — a UI change a design or UX round will look at —
dispatches the full set against the branch and links the run in the PR:

```sh
gh workflow run e2e.yml --ref <branch> -f proof_mode=full
```

A dispatch is never cancelled by a later push, so the run finishes even if the
branch moves; record the SHA it ran on. `proof_mode=core-audit-only` (below) runs
the five-device core sample alone. The inbox return-flow proof's PR-base export
step only fires on a `pull_request` event, so a dispatched run captures that flow
without its base baseline.

## Offline sample (Android only)

Dispatch `e2e.yml` with `proof_mode=android-play-sample` and the default
`proof_stage=full` to run the harness preflight and the existing ephemeral
Release APK job only. This is **not** a full E2E result or store submission.
The disposable emulator uses 640×1280 pixels at 320 dpi (320×640 dp); it
neither restores nor saves the shared AVD. No mock relay or password is
created. Maestro runs only `e2e/maestro/play-readiness/offline-sample.yaml`,
with `APP_ID` from that APK, once, without the full suite's retry or tag and
rail captures. The normal `flows/*.yaml` glob does not include it.

Check the run's SHA and `wm` output and inspect `maestro-screenshots` for
Welcome, simulated replies, decisions, the agent result, the Bridge thread,
project, document, settings, reset and clean re-entry. A successful host test
validates the selection, not touch behavior or clipping on a real display.
See the [app access instructions](publishing/google-play.md#101-android-app-access-offline-sample).

## Core device audit only (on demand)

Dispatch `e2e.yml` with `proof_mode=core-audit-only` to run only the harness
bootstrap and the **existing `web-audit-core` job**. This permits a post-merge
five-device audit without repeating the `ci`-tier web sample, mock/docs sweeps,
Maestro or account-routing proofs. The core commands, device plan, bounds and
artifacts are unchanged; this is not a replacement for normal PR/full E2E gates.

```sh
gh workflow run e2e.yml --ref <branch-or-tag> -f proof_mode=core-audit-only
```

Only explicit dispatch accepts this mode, with `proof_stage=full` (the default).
The default/full, push/PR/nightly and all existing targeted-proof behavior remain
unchanged. Record the exact run SHA and URL; a targeted run proves only its core
audit, not skipped native, account, documentation or `ci`-tier suites.

## Targeted S15 visual proof (not full E2E)

`e2e.yml` has an optional `workflow_dispatch` input, `proof_mode=s15-proof`,
for investigating the conversations pane. The default `full` mode, PRs, pushes
and nightly runs retain their normal gates. Explicit targeted mode runs the
harness detector plus one bounded web-proof job, not Maestro, the relay contract,
the documentation sweep or the full visual samples. It is **targeted proof, not
full E2E** and is not a substitute for the normal PR gate.

```sh
gh workflow run e2e.yml --ref <branch> -f proof_mode=s15-proof
```

The selection is fixed: `S15/{populated,ended,degraded-row,mesh-remote,populated-long,menu-open}`,
`iphone-15-landscape` plus portrait controls, both themes, and 100/150/200% text.
The capture plans 72 cells / 216 consecutive frames on the current head. It then
runs a 300-second-bounded interaction proof on the **same browser and export**:
both themes at 200% landscape, actual wheel scrolling to an overflowing list's
tail, hit-tested footer targets, each destination and real-control return,
conversation selection after every return, focused-search first-tap navigation,
short tap versus unchanged 1200 ms hold, menu Escape, composer focus/input,
current-head ended/degraded DOM receipts, and a portrait control. Initial
scenario selection is isolated setup; navigation within each journey is never a
location/history warp. `flow/flow.json` records routes, actions, focus, geometry
and PASS/FAIL with corresponding screenshots. Native coverage is an independently
executed installed responder-handler test, **not a native UI run**.

The earlier baseline and driver-only old-app causal proof remain recorded in
PR #87; remediation dispatches do not repeat that approved leg. One synthetic
relay serves the matrix and interaction delta; failures stay failures. The
seven-day `s15-proof-<SHA>` artifact records the current source SHA/tree hash and
contains only this targeted evidence, not the full matrix.
The manifest records resting pane/list/footer heights and list scroll extents,
so a screenshot of clipped rows has explanatory numbers, not an inferred cause.
Record each dispatch's exact SHA and run URL when comparing baseline and fix.

## Inbox return-flow evidence in the existing web audit

The normal `web-audit` job (nightly and on demand) also runs one bounded inbox scenario, using the
capture job's existing browser, relay, seeded `notifications-populated` fixture,
phone profile and theme bootstrap. It does not add matrix cells or change U-08
pins. `audit-frames-iphone-se/inbox-return/{before,after}/` (the web audit's `flows` leg) contains `flow.json` and paired
settled PNGs for light/dark iPhone 15 at 100% text:

- All → unread update → detail → Back: the actual row loses its unread dot;
  home bell and conversations rail agree on the reduced count.
- Detail → dismiss all from the conversation → Back: all four scoped updates
  disappear, while the other conversation remains.
- A fresh journey → dismiss → Undo → Back: those updates return. Undo occurs
  before popping the detail because that pop destroys its local receipt.

Every in-journey transition uses real control input. Only fixture resets and
initial navigation are setup. The unread-dot geometry is first verified on the
seeded unread row; the after assertions fail on stale UI, rather than trusting
only the relay's state. Baseline display differences are recorded as observations,
not mistaken for successful after assertions. Driver/setup failures still fail.

For PRs, the job exports the base SHA serially using shared dependencies only
when its lockfile matches. Otherwise `baseline.txt` records the exact missing
baseline condition. `source.txt` records base and checked-out build SHAs (the
latter is GitHub's test merge on PR events). The driver and fixture remain the
head versions for both legs, isolating app changes. Non-PR runs have only the
after leg. Both flow legs are bounded at 180 seconds each, within the existing
65-minute capture / 90-minute job budgets; the additional serial base export
has a five-minute ceiling. Exports are removed at teardown; frames use the
existing artifact upload.

These are hosted **web** input/render captures, not native iOS/Android proof.
An independent QA reviewer must inspect the artifact and its assertion journal;
a green source test cannot certify these journeys. No new workflow or token is
needed, and no whole-matrix expansion is implied.

## Third-party actions, and how they are pinned

Two conventions, on purpose (ADR 0004, "Supply-chain hygiene"):

- `actions/*`, `pnpm/action-setup` and `actions/setup-java` track a **major tag**
  (`actions/checkout@v7`). GitHub maintains these, and a major tag is the
  conventional way to consume them.
- **Everything else is pinned to a full commit SHA**, with the release it came
  from in a trailing comment (`reactivecircus/android-emulator-runner@c9c93e6b… #
  v2.38.0`). A third-party action runs inside a job that holds signing material;
  a tag can be moved, a SHA cannot.

`pnpm` has no version input anywhere: `pnpm/action-setup` reads `packageManager`
from `package.json`, so there is exactly one place that decides it. `Node` is
`24`, the version the app is developed on (Expo's floor is 22.13+/24.3+).

The workflows never run `npm install`, never copy a `node_modules` and never
`cp -R` a dependency tree: the pnpm store cache keyed on `pnpm-lock.yaml` is the
only dependency mechanism.

## Secrets

**Names only. No value is ever committed, printed or logged.** Set them as
**environment secrets** on the `release` environment (Settings → Environments →
release → Environment secrets) — see "Where they live, and why" below.

| Secret | Used by | What it is |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | `android.yml` `internal`, `release.yml` | The **upload key** keystore, base64-encoded — Play App Signing holds the app signing key, so this is not the key a **Play-installed** device verifies. It is the key **sideloaded** installs verify: the same keystore signs the GitHub Releases APK (`docs/publishing/other-channels.md` § 8). Decoded to a temp path at build time and removed afterwards. |
| `ANDROID_KEYSTORE_PASSWORD` | same | Keystore password. Passed to Gradle **in the environment**, never as `-P`: a Gradle property lands in `ps` and in the log. |
| `ANDROID_KEY_ALIAS` | same | Key alias. |
| `ANDROID_KEY_PASSWORD` | same | Key password. |
| `PLAY_SERVICE_ACCOUNT_JSON_BASE64` | `android.yml` `internal`, `release.yml` | Google Play service-account JSON, base64. Decoded to `SUPPLY_JSON_KEY`. |
| `GOOGLE_SERVICES_JSON_BASE64` | `android.yml` `internal`, `release.yml` — **optional** | The Firebase `google-services.json` for the Android app, base64 (`base64 < google-services.json \| tr -d '\n'`). FCM only — no other Firebase product (2026-10-29 decision). `scripts/ci/google-services.ts` writes it under `$RUNNER_TEMP` and exports `GOOGLE_SERVICES_JSON_PATH` for `app.config.ts`. **Absent → a `::notice::` and a build with Android push off; present but for another package or not JSON → the job fails.** `check-secrets.ts --optional` reports it and never fails on it. Not a secret in Google's model; kept out of git to match `.gitignore`. |
| `APPLE_TEAM_ID` | `ios.yml` `internal`, `release.yml` | Apple team id. Feeds `ios.appleTeamId` through the app config and the export options. |
| `APPLE_ASC_KEY_ID` | same | App Store Connect API key id. |
| `APPLE_ASC_ISSUER_ID` | same | App Store Connect issuer id. |
| `APPLE_ASC_PRIVATE_KEY_BASE64` | same | The `.p8`, base64. Authenticates readonly profile download and explicit store uploads, not signing identity. |
| `APPLE_DIST_CERT_P12_BASE64` | shared `ios-signed-ipa` action | Existing Apple Distribution certificate **and private key**, base64 .p12; imported into an ephemeral keychain. |
| `APPLE_DIST_CERT_PASSWORD` | same | Password for the .p12. No value is printed. |

The Android rows and the Apple rows are independent: a release needs only the rows
of the platforms it releases (see "Which platforms a tag releases" below).

### Which platforms a tag releases: `RELEASE_PLATFORMS`

A tag releases the platforms named by the repository **variable**
`RELEASE_PLATFORMS` (Settings → Secrets and variables → Actions → **Variables**, not
Secrets — it is a switch, not a credential): a comma-separated list of `ios` and/or
`android`. Case and spaces do not matter (`iOS, Android` is fine).

- **Unset or blank means `ios`.** This is a deliberate default, not an accident of
  which secrets exist: Apple goes first and Google Play is parked, so a tag must
  not fail on Play credentials nobody has yet. The run summary says when the value
  came from the default.
- **An unknown name fails the run** (`windows`, or the typo `andriod`) rather than
  being ignored — a release does not guess which platform was meant.
- **Enabled means required.** `release.yml`'s `credentials` job checks each enabled
  platform's secrets in its own step, so a missing Apple variable and a missing Play
  variable never appear in the same list. An enabled platform with a missing
  credential still **fails** the release; a platform that is not enabled is not
  checked, built, uploaded or attached.
- **Re-enabling Android** takes two things together: set
  `RELEASE_PLATFORMS=ios,android` **and** add the five Android secrets
  (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
  `ANDROID_KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON_BASE64`). Setting only the
  variable is not a way to ship half a release: the gate fails on the missing
  secrets. Adding only the secrets changes nothing — the variable decides.

Optional, referenced by the ADR and not needed by anything here today:
`EXPO_TOKEN` (EAS escape hatch) and `MAESTRO_CLOUD_API_KEY` (parallel device
runs).

### Where they live, and why

**Put them in the `release` environment, and configure that environment with two
deployment rules: a BRANCH rule `main` and a TAG rule `v*`.** Both halves matter:

- The tag rule is what lets the `environment: release` jobs in `release.yml`
  (`credentials`, `android`, `ios`, `publish`, `testflight`, `app-store`) run on
  `refs/tags/v*`.
- Every job that reads a credential declares `environment: release`: the two
  signing jobs in `android.yml`/`ios.yml` (which run only on a push to `main`, so
  the branch rule covers them), the `credentials` gate beside each of them,
  `app-store-submit.yml`'s `submit` job (`main` dispatch only), and
  `release.yml`'s `credentials`, `android`, `ios`, `publish`, `testflight` and
  `app-store` jobs (tag refs, so the tag rule covers them).
- **Environment** secrets are the point of the exercise: only a job that declares
  the environment can read them, so the deployment rules are what keep signing
  material out of a pull request that edits a workflow to drop an `if:`. Keeping
  the same credentials as **repository** secrets also works — every job that reads them
  declares the environment, and a job in an environment sees both scopes — but
  repository secrets are readable by any workflow a collaborator can push, which
  is exactly the gap the environment exists to close (QA round 3, Q1).

A pull request cannot reach any of those jobs, so a branch pushed here cannot
print a key. **The environment exists (created 2026-10-04), and its deployment
rules are the mechanism** — branch `main` and tag `v*`, alongside the
workflows' own `if:` conditions. The environment is what makes it an enforced
rule rather than a workflow convention.

**A cost of that arrangement, stated because it is a choice.** If the environment
is given required reviewers, the `credentials` gate waits for approval *before* it
can report, and the signing job waits again — two prompts per `main` push rather
than one (the gate cannot avoid reading the secrets: that is the question it
answers). A review-free environment with the same two deployment rules keeps the
protection against a feature branch reaching the secrets without the second
prompt, and is the configuration this pipeline expects.

**STATE (2026-12-06): Apple App Store is live (`v0.1.5` approved, `Ready for Distribution`) and tagged releases submit automatically for App Review.** Six Apple signing/API environment secrets are configured in `release` (whose deployment rules allow **branch** `main` and **tag** `v*`, never PR branches; the CI Team API key carries `Admin` access, sufficient for both TestFlight upload and `reviewSubmissions`). Keep that policy. `RELEASE_PLATFORMS=ios` leaves Google Play parked. The shared signing action consumes the six Apple names above; Android adds its five names only when enabled. `IOS_PROFILE_NAME` optionally selects the existing App Store profile (default `Local Operator iOS App Store`). `IOS_INTERNAL_UPLOAD` is **unset by default**: a merge alone does not sign/upload, and `ios.yml` internal builds never submit to the App Store. Main-only dispatch can request `signed_export_only=true` or explicitly `testflight_upload=true`; export-only always wins if both are set. See the [submission runbook](publishing/submission-runbook.md) for details.

### What a missing credential means, per platform

One policy, both platforms, decided by a `credentials` job in each workflow:

- **`android.yml`** — without `ANDROID_KEYSTORE_*` and
  `PLAY_SERVICE_ACCOUNT_JSON_BASE64`, the `internal` job is **skipped**, and the
  `credentials` job's warning annotation names the missing variables. Nothing is
  decoded and nothing is built, so the unsigned-path failure this replaces (a
  zero-byte keystore decoded from an empty secret, which failed the job on every
  push to `main`) cannot happen.
- **`ios.yml`** — default dispatches, PRs and main pushes without upload opt-in
  skip both credential/signing jobs. Explicit main-only signing checks all six
  Apple names and **fails** on missing material; it cannot report a successful
  signed validation when no identity was available.
- **A tagged release FAILS rather than skipping** a platform it was asked to
  release: `release.yml`'s credential check runs first and names every missing
  variable of each platform in `RELEASE_PLATFORMS`, so the release path is a hard
  failure and the pull-request/main paths are a visible skip. A platform that
  `RELEASE_PLATFORMS` does not name (the default is `ios`) is not checked at all —
  that is a decision recorded in a variable, not a skip caused by an absent secret.

Why a skip rather than a hard failure on `main`: an internal build without signing
material is impossible, and reding `main` on every push until someone configures a
keystore is a permanently red gate — the kind people learn to ignore, and the exact
failure mode the iOS frame check was repaired for. A skipped job is visible in the
job list, the annotation says why, and a release is still refused outright.

### What a green run proves, in one place

The pipeline is the only place the native apps are built (ADR 0004), which makes
it easy to read a green tick as more than it is. The table at the top of this
document is the per-job answer; these are the limits of it.

- `checks` green says nothing about a native build.
- The Android debug APK is **debug-signed by design** — the release certificate is
  checked only in the `internal` job, on a push to `main`.
- The iOS frame proves the app painted something and did not throw — not that the
  screen is right, and not that it is still. The settle delta is a reported
  number; pixel-level judgement is the audit harness's job.
- `e2e` green is the one that used to be able to mean nothing at all. It cannot
  now: the detector fails when `tools/` is absent.
- A `success` on `android.yml`'s or `ios.yml`'s `internal` job means the signed
  artefact was built **and its certificate checked**. It cannot mean anything else,
  because **the job does not run at all without its credentials** (the policy
  below), so there is no branch in which it signs nothing and still reports
  success.

### Fork pull requests

GitHub does not give repository secrets to a `pull_request` run from a fork. So:

- **still runs**: every `checks` and `design-kit` step, the debug APK, the iOS
  simulator build, its launch and its frame, the mock-relay contract test, and the
  frame capture plus the audit once the harness lands. A fork contributes a fully
  tested change.
- **does not run**: anything that signs or uploads. The steps are skipped, the
  job summary says so in words, and nothing is implied to have been verified.
  The Maestro flow set is nightly-only for every contributor, fork or not — it
  runs on `schedule` and `workflow_dispatch`, never on a pull request, because an
  emulator boot is minutes and the flows are the flakiest part of the pipeline.

A catch worth knowing: `secrets.X != ''` in an `if:` is not a guard against a
fork — it is a guard against a *missing* secret, and on a `pull_request` from a
branch in this repository the secrets are present. That is why the gates are
composed in one place per job (`steps.play.outputs.all_present` in `android.yml`,
`steps.apple.outputs.all_present` in `ios.yml`) rather than repeated inline, and
why the condition includes the event.

## Running the same gates locally

Everything except the native builds runs on this machine, with Node and pnpm.

```sh
pnpm install --frozen-lockfile

pnpm lint            # biome check: linter, formatter and import order
pnpm format:check    # biome format
pnpm typecheck       # tsc --noEmit, then tsc --noEmit -p tsconfig.tools.json
pnpm test            # vitest, Node environment
pnpm release:notes:check   # validate release/app-store-notes.md schema and plain-text rules
pnpm theme:check     # the generated styling layer matches the tokens
pnpm export:web      # the web target bundles

# The design kit's own gates, in the order design/README.md lists them. They are
# plain `node` scripts with no dependencies, which is why this list needs no
# install and no pnpm — but the upstream check does need the network: it fetches
# the kit at the ref `design-kit.lock.json` names.
node design/tokens/contrast-contract.mjs
node design/tokens/build-preset.mjs --check
node design/tokens/check-upstream.mjs             # needs raw.githubusercontent.com
node design/app-icon/build-icons.mjs --check      # needs rsvg-convert or ImageMagick
node design/preview/capture.mjs --check           # needs Google Chrome
```

`build-icons --check` and `capture --check` re-render every committed asset and
compare it with the file in the tree, so they need the same tools their
generators need, and they say so — in install lines — when one is missing.
`design-kit` additionally runs `capture.mjs --target frames --check` as its OWN
hard step: the preview-sheet step has to tolerate failure while the sheet's faces
live in a sibling checkout, and a stale listing must not merge green behind that
warning. The listing frames load their faces from this repository, so that step
either matches or is a real regression.

The CI helper scripts are ordinary Node programs and can be exercised directly.
They take their inputs as flags precisely so this works without a runner:

```sh
# What version would CI derive from a ref?
node scripts/ci/version.ts --ref-type tag --ref-name v1.0.0 --run-number 42
node scripts/ci/version.ts --ref-type branch --ref-name main --run-number 42

# Are the release credentials present? (names only; values never printed)
node scripts/ci/check-secrets.ts --mode internal --need ANDROID_KEYSTORE_BASE64

# The simulator a runner would pick, from a captured device list
node scripts/ci/ios-simulator.ts --prefer "iPhone 17" --json-file devices.json

# Release notes for a range (plus optional App Store What's New check)
node scripts/ci/app-store-notes.ts --check --tag v1.0.0
node scripts/ci/release-notes.ts --from v0.9.0 --to v1.0.0
```

The native builds cannot be reproduced locally, by design. To iterate on them,
push a branch: the debug APK and the simulator build are attached to the run.

### The tooling is TypeScript, and it is typechecked

The scripts under `scripts/**` are `.ts` and are run **directly by Node** — Node
strips the type annotations, so there is no build step and no dependency, which
matters because these scripts run before `pnpm install`. The constraints that
follow are real ones: nothing that needs emit (no `enum`, no `namespace`, no
parameter properties, no decorators), `import type` for anything that is a type,
and the module type has to be declared — `scripts/package.json` says
`"type": "module"` because the root manifest cannot (`metro.config.js` is
CommonJS), and that one file covers everything under `scripts/`.

`tsconfig.tools.json` is the second program `pnpm typecheck` runs: the app's
config, pointed at Node ESM with `types: ["node"]` and no DOM. It belongs to the
app scaffold and currently includes `scripts/**/*.ts` — this directory. The
harness's `tools/**` and the kit's `design/**` convert to TypeScript under the
same operator directive, and each one extends that `include` when it does; until
then `allowJs: false` keeps them out of the program rather than leaving them
silently untyped, so the gate is green today and covers more as each tree
converts. `erasableSyntaxOnly` is what enforces the stripping rules at the type
level: a `enum`, a `namespace` or a parameter property would compile here and
then fail at runtime under `node`.

A boundary value (a `simctl` payload, an `xcodebuild -list` result) is parsed and
narrowed field by field, never asserted: a shape change in a future Xcode then
fails with a sentence about the shape instead of an `undefined` inside a build
command.

## Versioning

**The git tag is the only source of truth for the app version; `app.config.ts` and `package.json` stay at `0.0.0`.** `scripts/ci/version.ts` derives everything from the ref and exports it to the job. Before tagging an iOS release, a single `chore(release): prepare vX.Y.Z` pull request updates the two files under `release/`: `release/build-number.txt` (raised above the floor with margin when required) and `release/app-store-notes.md` (hand-written, simplified, user-facing App Store "What's New" notes matching the target version, following `.github/APP_STORE_NOTES_TEMPLATE.md`).

| Value | Rule |
|---|---|
| version (JS / `app.json` / Android `versionName` / iOS `CFBundleShortVersionString`) | `X.Y.Z` from the release tag on a tag build; `X.Y.Z` from the highest reachable release tag in the protected signed iOS `main` job; `0.0.0` otherwise |
| Android `versionCode`, iOS `CFBundleVersion`, internal builds | **the last release's counter plus the commits since it** — `base + git rev-list --count <last release tag>..HEAD`, and before the first release simply the commit count of the ref. Monotonic as the branch grows, identical for every workflow building the same commit, and stored nowhere |
| Android `versionCode`, iOS `CFBundleVersion`, releases | **`release/build-number.txt`**, read as-is, and the release FAILS unless it is at least the floor: **one more than** the highest internal number `main` could claim — the greater of this commit's internal number (`base + commits since the last release`) and the one at the tip of `origin/main` (`floorFor` in `scripts/ci/version.ts`) |

**What `release/build-number.txt = 1000` is for, and why the internal arm counts
from the last release.** Both publishers write into one store sequence — Play
compares every upload's `versionCode` against everything already on the track —
so the two arms have to agree on one ordering, and the file is the only value a
release sets deliberately. `1000` is the first release's number: high enough to
clear every internal build ever published before it (there were ~85 commits, so
each of those claimed its own count) and a round number to bump from.

The internal arm counts from the last release rather than from the counter's
current value, which is what makes the sequence single. An internal build claims
`base + commits since the last release`; a release claims the counter, which the
release pull request sets above that same expression. So internal builds climb
from each release's number up to the next one, and each release stops the climb
and restarts it higher. Deriving the internal number from the counter's current
value instead would collide at the bump commit: its internal upload claims exactly
the number the release then publishes, and Play rejects the second one. Measured
on a clone with a `v0.0.1` tag and the counter at 1000: the release claims 1000, a
`main` push at that commit claims 1000, three commits later 1003, and a tag there
is rejected until the counter reaches 1004 — the number the failure message
prints. Three consequences worth knowing before the first release:

- **The floor moves with the bump.** The bump is itself a commit, so it raises the
  floor by one, and any commit after it raises it again. A second refusal is
  quoting the floor at the new tip, not repeating itself — which is why the tag
  goes on the bump commit with nothing in between, and why the message and this
  doc both say to leave a **margin** (ten is plenty for a release pull request) so
  one bump is enough (QA rounds 2 and 3; the message used to print a number that
  could never be right on the first try).
- **`base` is the last ANCESTOR tag, and the commits are counted from the same
  one.** A tag cut on a sibling branch with a higher version is not a base: the
  script skips any tag that is not an ancestor of the ref being built, and counts
  from the tag it accepted. Verified with a `v9.9.9` on a sibling branch beside a
  `v0.1.0` on the trunk: the trunk build derives from `v0.1.0`. The counter should
  still only be set on a tag anyone can reach, because the *sort* that picks the
  first candidate is the version number.
- **The floor includes `main`'s tip, not just this commit.** Internal builds are
  published from `main`, so a tag that is not the tip has to clear a later
  commit's number too — otherwise the tag's number equals one already on the Play
  track and the upload is refused as a duplicate, after the GitHub Release exists.
  The release job fetches `origin/main` for exactly this comparison (QA Q4), and
  prints the number as `main_tip_internal_build_number` — `not-checked` when the
  ref is absent, never a guessed floor.
| Release notes | generated from the conventional commits since the previous tag (`scripts/ci/release-notes.ts`) |

**Why the build number is not `github.run_number`** (this was a real defect, fixed
before the first release): that counter is per **workflow**, not per repository.
Measured on 2026-09-30, `android.yml`, `ios.yml`, `ci.yml` and `e2e.yml` were all
at run number 30 while `release.yml` sat at 17 — so a tag cut that day would have
claimed `versionCode=18` against a 30 already uploaded to the Play internal track
from `main`, and Play rejects a lower one. The commit count cannot do that: it is
one number for the whole repository, and every workflow building the same commit
derives the same value from it. The release's explicit counter is what clears the
internal builds *and* the previous release, and the failure names the minimum it
needs (`release/build-number.txt` to `<minimum>` or higher, in the release pull
request). A re-run of an internal build of the same commit repeats its number —
Play rejects a duplicate upload — and the remedy is a new commit, or the counter
bump the release message asks for. That is deliberate: a number that moves while
the code does not is a number nobody can trace back to a build.

The protected signed iOS `main` job opts into `--testflight`. This uses the
same reachable release tag for the numeric marketing version and the build-number
base, so a fresh build is on the installed release's TestFlight train instead of
the lower `0.0.0` train. Before the first reachable release, signed `main` builds
fail rather than create a placeholder train. The release tag must have a valid
counter, and the build must be on a later commit so it cannot reuse the release's
number. Local, unsigned and Android branch builds still use `0.0.0`; tagged
releases still use the tag and the release counter. Apple requires a numeric short
version, so the `-dev.<build>` suffix is log-only (`display_version`), never
exported into the job.

If TestFlight upload is enabled, the signed `main` lane first checks App Store
Connect for the exact tagged iOS version and build in `VALID` processing state.
A Git tag alone does not prove that its build uploaded; accepting a higher
number first could strand the tagged build. Wait for the tagged build to finish
processing before retrying a refused upload. Export-only jobs do not make this
check, and the tagged upload path is unchanged.

`app.config.ts` reads the derived values from the environment
(`LOCAL_OPERATOR_MOBILE_VERSION`, `LOCAL_OPERATOR_MOBILE_VERSION_CODE`) and writes
them into `version`, `ios.buildNumber` and `android.versionCode`. An unset
variable is the local case: the version stays `0.0.0` and no build number is
written, so a contributor's prebuild behaves exactly as before.

```sh
node scripts/ci/version.ts --write   # in CI: sets the two variables for the job
```

**THE WIRING IS ASSERTED IN THE ARTEFACT, not in the environment.** An exported
variable that no generated file consumes is invisible to every other gate here,
so `android.yml` reads `versionName`/`versionCode` out of the built APK's manifest
and `ios.yml` reads `CFBundleShortVersionString`/`CFBundleVersion` out of the
built app's `Info.plist`, and each **fails** when the value is not the one the ref
derived. Both signed iOS lanes also check these two fields in the exported IPA's
`Info.plist` before the artifact can be uploaded.

**The same discipline covers the local-network configuration, which nothing in the
JS bundle can prove.** `scripts/ci/native-config.ts` asserts, from built products
only, that the declarations ADR 0002 §5 requires are present: the release
variant's merged `AndroidManifest.xml` carries `android:usesCleartextTraffic="true"`
and `ACCESS_LOCAL_NETWORK` — the RELEASE manifest, because the template's debug
overlays set the cleartext attribute themselves and a check on them could not
fail — and the built app's `Info.plist` carries `NSLocalNetworkUsageDescription`
and the ATS local-networking configuration. Both native workflows run it; a config
change that never reaches the product is red instead of silent.

Android's release signing comes from `plugins/with-android-release-signing.js`, a
config plugin rather than an edited `android/app/build.gradle`, because `android/`
is generated and the next `expo prebuild --clean` would discard a hand edit. It is
**registered in `app.config.ts`'s `plugins` array**, which is what makes it run on
every prebuild; a plugin that nothing lists is inert, and the generated project
then keeps Expo's template release `signingConfig` — the DEBUG keystore — so
`bundleRelease` produces a debug-signed AAB that Play rejects. The plugin is what
a reviewer reads; the generated Gradle is a build product. `android.yml`'s
`internal` job verifies the built APK's certificate with `apksigner` before it
claims anything was signed, and without `LO_RELEASE_STORE_FILE` in the
environment `bundleRelease` fails loudly instead of signing with the debug key.

## Release runbook

Releases are **combined releases** cut from `main` after a window's PRs have merged.
`app.config.ts` and `package.json` stay at `0.0.0` (never bumped in feature PRs).

1. **Confirm `main` is green and collect the release window.**

   ```sh
   git fetch origin --tags
   git log --no-merges --oneline v<PREV>..origin/main
   ```

   Choose the next `vX.Y.Z` (patch by default; minor for a major user-facing capability).
2. **Prepare the release PR (`chore(release): prepare vX.Y.Z (build N)`).** Update the
   two files under `release/` (no application code changes):
   - **`release/build-number.txt`**: check the required floor with
     `node scripts/ci/version.ts --ref-type tag --ref-name vX.Y.Z`. Raise the
     integer when below the floor, leaving a margin of ~10 so the prep commit
     itself stays above the floor.
   - **`release/app-store-notes.md`** (required for iOS releases): copy
     [`.github/APP_STORE_NOTES_TEMPLATE.md`](../.github/APP_STORE_NOTES_TEMPLATE.md),
     delete the HTML guidance comment, set `version: X.Y.Z`, and write
     **hand-written, simplified, user-facing plain text** summarizing the key
     changes in the window (one 1–2 sentence summary paragraph, blank line, 1–8
     single-line `- ` bullets). Do not paste `git log`, conventional-commit
     prefixes, PR numbers, commit SHAs, or Markdown syntax (App Store Connect
     displays "What's New" as plain text). Skip internal-only changes (`ci`,
     `test`, `chore`). If a release introduces major new user-facing flows or
     changes sign-in/review behavior (Apple Guideline 2.3.1(a)), also update
     `store/ios/metadata/review_information/notes.txt` and update App Review
     notes in App Store Connect.
   - Validate locally before opening the PR:

     ```sh
     node scripts/ci/app-store-notes.ts --check --tag vX.Y.Z
     ```

   - Optional per-locale overrides: if App Store Connect later enables extra
     localizations beyond `English (Canada)` (`en-CA`), add sibling files named
     `release/app-store-notes.<locale>.md` with the same `version:` and schema.
     Any configured localization without an override uses `release/app-store-notes.md`.
   - Merge the prep PR once CI checks pass (`ci.yml` validates the notes schema
     on every PR).
3. **Tag the merged commit and push the tag.**

   ```sh
   git switch main && git pull --ff-only
   git tag -a vX.Y.Z -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

   Pushing `vX.Y.Z` runs the entire release automatically.
4. **Watch `release.yml`.** In order:
   1. `version` derives `X.Y.Z` and the build number from `release/build-number.txt`
      and enforces the floor against `origin/main`.
   2. `credentials` resolves `RELEASE_PLATFORMS` (default `ios`), checks the
      required secrets for each enabled platform, and runs
      `scripts/ci/app-store-notes.ts --check --tag "$TAG"` (failing fast before
      any macOS build if notes are missing, stale, mismatched, or contain
      Markdown/commit jargon).
   3. `fastlane` verifies the pinned `fastlane` bundle loads on both Linux and
      macOS.
   4. `gate` runs `ci.yml`, then `ios` (`macos-26`) and/or `android` (`ubuntu-latest`)
      build and sign the artefacts.
   5. `publish` (`ubuntu-latest`) creates the GitHub Release (prepending the
      curated `## What's New` summary above the conventional-commit breakdown,
      with the signed IPA/APK/AAB attached) and uploads the Android AAB to Play
      when enabled.
   6. `testflight` (`macos-26`) uploads the signed IPA to TestFlight (`bundle exec
      fastlane ios testflight`).
   7. `app-store` (`ubuntu-latest`, **zero extra macOS minutes**) runs
      `scripts/ci/app-store-submit.ts`: polls App Store Connect until the exact
      iOS `(X.Y.Z, buildNumber)` reaches `processingState == VALID` (verifying
      `usesNonExemptEncryption == false`, rotating ES256 JWTs every 13 min, up
      to 40 min — measured `v0.1.6` processed in ~9 min), creates or updates the
      editable App Store version with `releaseType: AFTER_APPROVAL` (automatic
      release once Apple approves; no phased release), attaches the exact build,
      updates `whatsNew` on every live localization (`en-CA` today — never
      creating blank localizations or overwriting static listing copy,
      screenshots, `contentRightsDeclaration`, or stored App Review sign-in
      credentials), and submits via the `reviewSubmissions` API.
   8. `summary` records the outcome of the GitHub Release, Play, TestFlight, and
      App Store submission jobs.

   A failure in `app-store` (for example, an earlier version still `WAITING_FOR_REVIEW`,
   a processing wait over 40 min, or a new App Store Connect compliance prompt)
   leaves **both** the GitHub Release and the TestFlight upload intact.
5. **Verify**, in this order: the GitHub Release page lists the curated `What's New`
   summary and attached artefacts; the run summary (`summary` job) shows green
   for Release, TestFlight, and App Store review; the build shows as
   `Waiting for Review` in App Store Connect with automatic release selected and
   the expected `What's New` copy under `English (Canada)`.
6. **Smoke-test the build** from TestFlight on an iPhone/iPad (or APK on Android
   when enabled). Submission passing means Apple received a valid signed binary,
   not that every flow works on device.

**Retrying or manually submitting an already-tagged iOS release (`app-store-submit.yml`).**
If `app-store` failed after `testflight` already uploaded the IPA — or when
submitting a tag pushed before this automation — run the dispatch-only workflow
on `main` (`submit: false` is strictly read-only by default):

```sh
# Read-only readiness check (auth, build VALID state, live locales, active reviews, notes check)
gh workflow run app-store-submit.yml --ref main -f tag=vX.Y.Z

# Submit for App Review (automatic release on approval)
gh workflow run app-store-submit.yml --ref main -f tag=vX.Y.Z -f submit=true

# Explicitly supersede an existing Waiting for Review submission (default is false / fail loudly)
gh workflow run app-store-submit.yml --ref main -f tag=vX.Y.Z -f submit=true -f cancel_active_review=true

# Optional: manual release after approval, or 7-day phased rollout
gh workflow run app-store-submit.yml --ref main -f tag=vX.Y.Z -f submit=true -f release_type=MANUAL
gh workflow run app-store-submit.yml --ref main -f tag=vX.Y.Z -f submit=true -f phased_release=true
```

**Why `app-store` uses the App Store Connect REST API v1 on Linux instead of `fastlane deliver`.**
Pinned `fastlane 2.242.0` still uploads the IPA on `macos-26` (`testflight`),
because Apple's `iTMSTransporter` only ships on macOS. Polling for build
processing and submitting via `reviewSubmissions` are pure HTTPS calls; running
`scripts/ci/app-store-submit.ts` on `ubuntu-latest` keeps `macos-26` free while
avoiding three `deliver` hazards verified in `fastlane 2.242.0`: `build_number:`
skips waiting for `VALID` processing (while omitting it can pick a newer `main`
internal build), `skip_metadata: true` silently drops `release_notes` and
`releaseType`, and `precheck` fails with App Store Connect API keys unless IAP
checks are disabled.

**Active-review collision policy.** If an earlier tag is still `WAITING_FOR_REVIEW`
or `IN_REVIEW` when a new tag is pushed, `app-store` **fails loudly and leaves the
existing submission untouched**. Either wait for Apple to finish reviewing the
earlier release and retry via `app-store-submit.yml`, or explicitly opt into
`cancel_active_review=true` on a manual dispatch.

**Why TestFlight uploads from macOS.** The upload used to be the last step of
`publish` on `ubuntu-latest`, and tag v0.1.1 failed there with `Dir.chdir: No such
file or directory @ dir_chdir0 - (ENOENT)` after its Release existed (run
46097429989). fastlane 2.242.0's `Helper.itms_path` returns `""` off macOS
([helper.rb#L278-L280](https://github.com/fastlane/fastlane/blob/2.242.0/fastlane_core/lib/fastlane_core/helper.rb#L278-L280))
and the transporter wrapper then does `FileUtils.cd(Helper.itms_path)`
([itunes_transporter.rb#L733](https://github.com/fastlane/fastlane/blob/2.242.0/fastlane_core/lib/fastlane_core/itunes_transporter.rb#L733)).
fastlane ships no Linux uploader by design
([fastlane#14256](https://github.com/fastlane/fastlane/issues/14256)), so no
dependency or image change fixes it; the upload runs where the IPA was built.
The Play upload stays on Linux, which `supply` supports. `testflight`'s `if:`
guard also uses `always()` with explicit `!cancelled()`, `!failure()`, direct
`needs.*.result == 'success'` checks, `inputs.dry_run != true`, and `'ios'` in
`platforms`: omitting `always()` made GitHub Actions' implicit transitive
`success()` skip `testflight` on tag v0.1.2 (run 46929004767) because ancestor
`android` was legitimately skipped under `RELEASE_PLATFORMS=ios`, even after
`publish` succeeded.

**Recovering a published IPA that never reached TestFlight.** Only for a release
whose Release exists and whose upload failed or was skipped; a normal tag does
not need it. `recover-v012-testflight.yml` (v0.1.2; alongside the earlier
`recover-v011-testflight.yml` and `recover-v010-testflight.yml`) is
`workflow_dispatch`-only and runs on `main`. It pins the tag, the tagged commit,
the Release asset id, size and SHA-256 of the IPA, downloads that asset and
refuses anything that differs, then (with `upload: true`) has the lane
(`recovery_version:0.1.2 recovery_build:1750`) check that App Store Connect
holds no build or upload for that version/build before it calls Pilot. The
default, `upload: false`, verifies the pinned bytes and makes no Apple request:

```sh
gh workflow run recover-v012-testflight.yml --ref main              # verify only
gh workflow run recover-v012-testflight.yml --ref main -f upload=true  # uploads
```

The `upload=true` run reads the `release` environment's Apple secrets and sends a
build to App Store Connect, so it is an operator decision, not a routine step.
A later release needs its own copy with its own pins (never edit a pin in place:
the pin is what proves which bytes were uploaded).

**A dry run.** `workflow_dispatch` with a tag and `dry_run: true` runs the version
derivation, the credential check, the `release/app-store-notes.md` validation,
and the `fastlane` bundle check, then stops before the full gate, native builds,
or any upload. It is the cheap way to find out what a release would complain
about. (To also run a read-only check against live App Store Connect for an
already-uploaded build, dispatch `app-store-submit.yml` with `submit=false`.)

**Rolling back.** The releases before this one are on the GitHub Releases page —
attach or point users at the previous APK. The Play internal track can be halted
and a previous AAB re-promoted in the Play Console; TestFlight builds cannot be
deleted but can be expired. Over-the-air JavaScript rollback does not exist yet:
OTA is designed in and switched off for v1 (ADR 0004).

### First Google Play candidate (build only)

Play requires the first AAB to be uploaded manually before its publishing API
can be used. The **Android Play candidate (build only)** workflow does not use
`PLAY_SERVICE_ACCOUNT_JSON_BASE64` or `RELEASE_PLATFORMS`, create a GitHub
Release, or contact a store. It does not change tag or internal releases.

- Dispatch only from protected `main`, using the **next approved stable release
  tag** (`vX.Y.Z`) while its commit is still the tip of `main`. The first signed
  candidate is the repaired launch candidate tagged after this workflow lands;
  `v0.1.12` cannot be used after merging it. Supply the full lowercase **commit**
  SHA, not an annotated tag's object SHA. The peeled tag, `expected_sha`, the
  dispatch SHA and the workflow SHA must all match the canonical `main` tip.
  The build checks out that SHA and repeats the check before running checkout
  code or exposing secrets. If the tip or tag moves before either check, do not
  move an existing tag or work around the gate: use a later approved release.
  The normal tag versionCode floor still applies.
- Before any signed run, configure the dedicated `android-play-release`
  environment. Its **only** deployment branch/tag policy must be **Selected
  branches and tags** with one **Branch** rule exactly `main` (`main` must be
  protected). Do not add any **Tag** rule. Put the four `ANDROID_KEY*` signing
  secrets listed above (the Play **upload** key, not Play's app signing key)
  and `GOOGLE_SERVICES_JSON_BASE64` for `com.localoperator.mobile` only there;
  verify that none of these candidate credentials are available in the legacy
  `release` environment or as repository secrets. This lane requires FCM for
  push QA; other lanes still treat the config as optional. The candidate does
  not use or change the legacy release environment or its tag policy.

```sh
# Only after the dedicated environment is verified and the approved tag exists.
git fetch origin main --tags
tag=vX.Y.Z
sha=$(git rev-parse --verify "refs/tags/$tag^{commit}")
test "$sha" = "$(git rev-parse --verify origin/main)" && \
  gh workflow run android-play-candidate.yml --ref main -f tag="$tag" -f expected_sha="$sha"
# Once the run succeeds, use the attempt number on the successful run.
attempt=1
gh run download RUN_ID -n "android-play-candidate-$tag-$sha-attempt-$attempt" --dir candidate
```

Check `verification.md` against the run summary and the downloaded files'
SHA-256 hashes. The artifact contains the upload-signed AAB for Play and the
separately assembled APK for sideload/emulator QA. It records the bundle's
actual package, version, versionCode and target SDK (at least 36), the upload
certificate fingerprint, and the packaged FCM resource checks without their
values. The AAB must be signed by the expected upload certificate, whose
not-before and not-after bounds are checked against the runner clock. The
workflow also checks all JAR payload entries with strict signature validation.
Compare the certificate fingerprint with Play's **upload key** record once
registered. Only the AAB is for manual upload, after QA passes.

The workflow checks the bundle's 16 KB alignment request, its 64-bit libraries'
ELF `LOAD` alignment, and the candidate APK's ZIP alignment. These are not
checks of Play's generated APKs or runtime behavior. When Play generates the
APKs, download the applicable splits from App bundle explorer and run SDK
build-tools `zipalign -c -P 16 -v 4 SPLIT.apk` on each. Install the delivered
split set and exercise launch and FCM on a 16 KB device/emulator (confirm
`adb shell getconf PAGE_SIZE` returns `16384`).

## Runner images, and what a run costs

Both platforms build on GitHub-hosted runners, which are **free for standard
runners in public repositories**. The scarce resource is therefore wall-clock and
concurrency, not money, and the pipeline is shaped around that: cheap jobs first,
and macOS spent only where it is unavoidable.

What that costs, concretely, and how each spend is gated:

| Spend | Runner | Gated by |
|---|---|---|
| `checks` (types, tests, lint, web export) | `ubuntu-latest` | every pull request, every `main` push — it is the cheap early signal |
| `design-kit` (asset re-render, contrast, styling layer, kit pin) | `macos-26` + `brew install librsvg imagemagick` | the `changes` job: `design/**`, `docs/design/**`, `src/ui/**`, `scripts/**`, the kit pin (`design-kit.lock.json`) or the configs; **always** on `main`, on the weekly sweep, and in a release gate |
| `android` (prebuild, debug APK, determinism) | `ubuntu-latest` | the `changes` job: anything that is not `docs/**` or `*.md` |
| `ios` (prebuild, pods, simulator build, launch, frame) | `macos-26` | the same `changes` job |
| `internal` (signed AAB/IPA, store uploads) | both | push to `main` only |
| `web-audit` (frames, rubric, canary) — two legs, one per `ci`-tier device profile — plus `web-audit-verdict` folding them into one check | `ubuntu-latest` | nightly and on demand only (`gh workflow run e2e.yml --ref <branch> -f proof_mode=full`) since 2026-11-18 — the two legs on every push and PR crowded the account's shared job pool. It costs no macOS minutes: the harness's Chrome discovery has Linux candidates, which is why it moved off `macos-26`. Split in two because the unsharded job outgrew its bound: measured 2026-11-06, its green run took 79.9 of the 90 minutes and every run after was cancelled at the bound, while each leg now finishes in 40-44 |
| `mock-relay-contract` (the relay's contract, ~28 min at load 32-46 on the dev host; 45-minute job bound) | `ubuntu-latest` | every PR and `main` push. Minutes, not macOS minutes; **not** the longest job here — on run 37167390506 it took 7m13s against `web-audit`'s 14m50s and the iOS simulator job's 21m41s. It runs once per push, and `pnpm e2e:docs` — which would run it a second time — is nightly and on demand |
| Maestro flows | `ubuntu-latest` with KVM | nightly and on demand only |

The two macOS spends that used to happen on every pull request — the design kit's
`brew install` and the iOS build — are now gated by the design and native
`changes` jobs respectively. A weekly `schedule` on `ci.yml` runs the design kit
anyway, because those gates compare **re-rendered** artefacts and a rasterizer or
font on a runner image can drift without this repository changing; without the
sweep, the first evidence would be a PR that touches nothing design-related and
still fails.

| Runner | Used for | Notes |
|---|---|---|
| `ubuntu-latest` (24.04 when this table was written; 26.04 by 2026-11) | `checks`, the Android build, `publish` (GitHub Release and Play upload) | Ships the Android SDK, Java 17/21/25 and Google Chrome. Timeouts are set on every job. |
| `macos-26` | the iOS build, the TestFlight upload (`release.yml` `testflight`), the design-kit asset gates | Ships Xcode 26.x (which is what Apple requires for uploads) and CocoaPods 1.17.0. The simulator is named in `env` in `ios.yml` and resolved by `scripts/ci/ios-simulator.ts`, which prints what it chose. |

`fastlane` is NOT taken from the runner image. It used to be, until
`ubuntu-latest` moved to ubuntu-26.04, which ships none: tag v0.1.0 failed at its
TestFlight step with `fastlane: command not found` after its GitHub Release existed
(run 45128303563). `Gemfile` pins fastlane and `Gemfile.lock` pins its whole
dependency tree; `.github/actions/setup-fastlane` installs exactly that (Ruby 3.4
via a commit-pinned `ruby/setup-ruby`, `bundle install` frozen and cached) in every
job that runs a lane, which then runs as `bundle exec fastlane ...`. Upgrading is a
Gemfile + lock change (`bundle lock --update fastlane --add-platform x86_64-linux
arm64-darwin`). `release.yml`'s `fastlane` job installs it and loads the Fastfile on
both images on every run, dry runs included, and `publish` waits for it, so a
missing uploader stops a release before its GitHub Release is created. The macOS
leg is also the one `testflight` runs on.

Every job sets `timeout-minutes`. A wedged step failing in 30 minutes rather than
GitHub's 360-minute default is the difference between a retry and a lost
afternoon.

## Things this pipeline deliberately does not do

- **It does not run the relay smoke script against a real relay.**
  `scripts/relay-smoke.ts` needs a running `lop mobile serve` with a password,
  which is a developer's own machine, not a runner. CI's end-to-end layer runs
  against the **mock relay** (ADR 0003, layer 3).
- **It does not run Maestro on an iOS simulator yet.** The harness documents the invocation and the flows are platform-parameterised, so the wiring is small — but the emulator job should be green for a while before a second copy of it exists on macOS minutes. Follow-up, named here so it is not a silent gap.
- **It does not run the fixture re-capture diff.** ADR 0003 requires a script that re-captures against an isolated `lop mobile` and diffs the fixtures, to catch the mock relay drifting from the relay. That script does not exist yet, so there is nothing to wire; when it does, it belongs here, nightly, because it needs the Python toolchain.
- **It does not upload build logs as artefacts.** Uploading them would require a
  secret-scrubbing step first (ADR 0004), and GitHub's own run log is already
  attached to the run. The credential-bearing steps print names, never values.
- **It does not publish over-the-air updates.** OTA is off for v1 by decision.
- **It does not gate on visual regression.** No pixel diffs at v1 (ADR 0003); the
  design and UX rounds look at the frames uploaded by `design-kit`.
- **It does not add reviewers, and no workflow tags a person.** Review requests
  are the operator's call.

## When a run goes red

| Symptom | Usual cause |
|---|---|
| `design-kit` fails on `build-icons.mjs --check` or on `capture.mjs --check` when the reference faces are present | The asset was regenerated on a machine with a different rasterizer, Chrome version or font stack. Both gates re-render and compare bytes first, pixels second, and print which comparison passed. The icons gate is reproducible on `macos-26` with `brew install librsvg imagemagick` (which is what this job installs); the capture gate additionally needs the SHIPPED typefaces, so on a clean runner it reports `NOT VERIFIED` instead of failing — read the warning, and see the next row. |
| `design-kit` warns that the preview capture gate could not make its claim | The sheet renders with the shipped typefaces (Figtree, JetBrains Mono) from a sibling checkout's `public/fonts`, and those woff2 files are not in this repository. Without them the page falls back to the platform face and the five committed sheet/feature captures all differ (measured 2026-09-30: `0 of 5 committed captures verified`). The gate's other half — the 26 listing frames under `design/store-screenshots/` (App Store iPhone, App Store iPad, Play) — is not affected: their templates load the shipped faces from `design/fonts/*.woff2`, which are committed, so those 26 verify on a clean runner — pixels within the per-surface tolerance in `design/store-screenshots/frames.json` (`compareFuzz`: every surface carries one, because the same encoder and resampler difference that moves the iPad's 2048 px captures into a smaller slot also nudges a few hundred pixels on the phone and Play frames) — and the step's log names each of them, printing the zero-tolerance differing-pixel count and the largest channel difference so the tolerance can be re-checked against what it absorbs. Byte identity is a this-host-only result: it holds only when the runner's Chrome encodes like the one that wrote the committed files, which no surface does. The step turns into a hard failure on its own the moment the reference faces are reachable — a job that checks the sibling repo out before it, or the faces committed under `design/fonts/` (whose `OFL.txt` is already there) and `capture.mjs` pointed at them. That change belongs to the design kit, not to CI. |
| `checks` fails in `pnpm lint` on files under `tools/**` or `e2e/**` | Those trees are the audit harness, which was written on a branch with no package manifest and so has never met biome. The errors are formatting and lint diagnostics in the harness's own files; the fix belongs to that stream, and `pnpm lint` is right to refuse a tree that does not pass it. |
| `design-kit` fails on `build-preset.mjs --check` | `design/tokens/tokens.json` changed and `tailwind-preset.js` (and the preview's CSS) were not regenerated — run the generator without `--check`. |
| `design-kit` fails on `check-upstream.mjs` | The failure line names which of the two checks fired. `(a)` the pin is lying: the slice or the lock disagrees with the kit at the locked ref — re-vendor the slice from `damianvtran/local-operator-design` at that ref, updating `design-kit.lock.json`'s `ref`, `commit` and hashes together. `(b)` a brand role moved: restore the value the slice carries, or — if the difference is deliberate — record it as a pin in the script with its reason (and in the kit's divergence register at its next release, if it should outlive this file). |
| `android` fails at "Assert the native project regenerates identically" | Something edited the generated `android/` tree, or a config plugin is non-deterministic. Fix the plugin: the edit is what `prebuild --clean` discards. The step prints a bounded diff of every differing file, so which of the two it is is a reading rather than a guess. |
| `android` fails at "Assert the release merged manifest keeps the local-network configuration", or `ios` at "Assert the built Info.plist carries the local-network configuration" | A declaration `app.config.ts` or a config plugin asks for did not reach the product. The step names the field it could not find (`scripts/ci/native-config.ts` prints one line per finding); fix the config or the plugin and re-run — never the generated native file, which the next `prebuild --clean` discards. |
| `ios` fails on the same gate, and the diff is only identifiers | That is a **pass** unless the diff shows real content: Xcode addresses objects with 24-hex identifiers and Expo's generator mints fresh ones on every run, so `project.pbxproj` is compared with those normalized to `<object-id>` (measured, run 36737644701 — five font references and their Resources group differed in nothing else). A real difference inside the file still fails, and the printed diff shows it with the identifiers already normalized. |
| `ios` fails "is not running at t+5s" (or t+7s, or ≥30s after launch) | The app's process died after `simctl launch` returned: it crashed. The "Scan the app's own log and output for a fatal" step prints the abort line the app wrote to stderr (for #168's crash, the `libc++abi: terminating …` line naming the exception); the "Surface a crash report the launch wrote" step prints the report's exception, termination reason and crashed thread when one exists, and otherwise lists where reports did land and what the host crash reporter logged. If the liveness message instead lists `UIKitApplication:` jobs and none is the app's, compare their label shape with `isAppJobLabel` in `scripts/ci/ios-launch-gate.ts` before suspecting the app. |
| `ios` fails to find a simulator | The runner image moved to a newer iPhone than `IOS_SIMULATOR_DEVICE` in `ios.yml`. The job warns and picks the newest available iPhone; change the name in `ios.yml` to silence it. |
| iOS signed archive/export fails | Both signed paths share `ios-signed-ipa`. Check the Distribution .p12/private key and password, readonly profile permissions, exact App Store profile, bundle/team and production push entitlement. Never substitute the API .p8 for a signing identity. |
| `release.yml` stops at "Check the signing and store credentials, by name" | Exactly what it is for: the message lists every missing variable name. Set them, then re-run. |
| `e2e` jobs are `skipped` | The detector job failed because the audit harness is not on this ref, and the suites behind it were skipped for that reason (`needs`). The detector's annotation names every missing piece, and the workflow conclusion is **failure**, not success — a green `e2e` means the suites ran. |


## Targeted native Urdu project-create proof

`e2e.yml` offers `proof_mode = projects-create-ios-proof` (dispatch only, not
full E2E). It exists because the project-create sheet's Urdu copy
(right-to-left, native text shaping) had web-export evidence but no native
frame, and the development host has no simulator.

- **What it does:** downloads an already-built `ios-simulator` artifact (inputs
  `native_run_id`, `native_artifact_name`, `native_artifact_sha256`), verifies
  the digest twice, extracts it with `scripts/ci/account-routing-artifact.py`'s
  safe extractor, boots ONE fresh owned simulator and runs
  `e2e/maestro/projects-create-proof/` (outside the default `flows/*.yaml`
  suite): connect, sidebar, Projects list frame, open the sheet, assert the
  literal Urdu title/status labels/submit, capture light and dark frames
  (first/settled/lower fields) and a hierarchy dump. It never submits.
- **Language:** the app takes its language from the relay's config stream, not
  the device locale, and the stream does not push later changes, so the mock
  relay starts with `--language ur` before the app connects. A second relay with
  `en` runs the same walk as a negative control (Urdu title must be absent).
- **Reachability:** the first dispatch (run 41554295782) failed to connect to
  `http://127.0.0.1:<port>`: the built app's ATS allows local networking and
  private CIDRs but not 127/8. Each relay is therefore published under a unique
  `.local` name with `dns-sd -P` (the mechanism the account-routing iOS proof
  uses) and admits exactly that origin. No ATS widening or app change. On any
  Maestro failure the runner captures a simulator screenshot and the native
  hierarchy before teardown.
- **Never builds.** A missing, expired or mismatching artifact fails the job.
  The GitHub token reaches the download step only; the proof process runs with an
  allowlisted token-free environment and a run-only password (0600 file, masked).
- **Provenance caveat:** the default artifact (run 41506698136) was built from
  merge ref `e84f31dc`, whose tree `32e3d23d` equals PR #150 head `91a3cbca`'s
  tree. Report both facts; never call it literal-head provenance.
- **Dispatch:** `gh workflow run e2e.yml --ref <branch> -f proof_mode=projects-create-ios-proof`.
- **Output:** artifact `projects-create-ios-<run id>`: `receipt.json` (incl.
  cleanup receipt), `commands.json`, command logs, PNG frames, hierarchy dumps.
  A pass is simulator evidence for those frames only; reviewers must view the PNGs.

## Targeted native chrome proof: artifact provenance

`proof_mode = chrome-ios-proof` installs an already-built `ios-simulator`
artifact, so it must be told WHICH REVISION that artifact was built for:
`native_source_sha` (and `base_source_sha` with `base_run_id` for a before
build) is required and has no default. A cheap Ubuntu job,
`chrome-ios-provenance`, runs `scripts/ci/native-artifact-provenance.ts`
before any macOS runner starts: the build run must be this repository's
`.github/workflows/ios.yml`, completed/success, with `head_sha` equal to the
named source, and exactly one live artifact whose own `workflow_run` and digest
match. The macOS job then downloads only the artifact ids it validated and the
receipt records `provenance` (intended inputs vs actual run/artifact metadata).

- **Why:** run 42789156345 (workflow head `b67f4f54`, meant for PR #216)
  installed run 41506698136's build 348 of `feat/i18n-project-create@91a3cbca`:
  the shared `native_run_id`/`native_artifact_sha256` defaults belong to
  projects-create, and a digest authenticates bytes, not the revision.
- **Compiled source:** a `push`/`workflow_dispatch` iOS run compiles its
  `head_sha`; a `pull_request` run compiles `refs/pull/<n>/merge` (head merged
  into the base at run time), whose SHA the runs API does not expose — the
  receipt says `pull_request-merge`, never literal-head provenance.
- **Dispatch:** `gh workflow run e2e.yml --ref <branch> -f proof_mode=chrome-ios-proof -f native_run_id=<ios run> -f native_artifact_sha256=<sha256> -f native_source_sha=<40-char sha> [-f base_run_id=<main ios run> -f base_artifact_sha256=<sha256> -f base_source_sha=<sha>]`.

## Guard native preflight (host only)

`guard-native-preflight.yml` is a standalone, manual-only Ubuntu job. It has
read-only checkout, anonymous GitHub metadata reads and a synthetic relay on
an ephemeral `127.0.0.1` port. It uses Node 24 without package installation.
There is no dependency on (or change to) the default, scheduled, merge-gate or
shipping workflows. Do not dispatch an unreviewed ref.

Before merge, run locally from the root of the committed proof-harness checkout
with the pinned source commit available. Pipe the bootstrap directly from Git,
so Node never executes a worktree copy before the byte check:

```sh
set -o pipefail
harness_sha=$(git rev-parse HEAD)
source_sha=09f56c892b605bfb872b172f991a6f0fd3115ac4
guard_preflight() {
  git --no-replace-objects cat-file blob "$harness_sha:e2e/guard-preflight/run.ts" |
    node --input-type=module-typescript - --harness-sha "$harness_sha" "$@"
}
guard_preflight --platform android --native-source-sha "$source_sha"
guard_preflight --platform ios --native-source-sha "$source_sha" \
  --native-run-id 46107433964 --native-artifact-name ios-simulator \
  --native-artifact-sha256 7272ba6058f6750c9f9f5f89406e847a8f97af96fecec08bf06b8eefb9d31f21
node --test e2e/guard-preflight/preflight.test.ts
```

GitHub [must have the workflow on the default branch](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow#configuring-a-workflow-to-run-manually)
before a hosted dispatch is possible. Once it is registered there and dispatch
is authorized, select the reviewed harness branch explicitly (`reviewed_branch`
below). For Android, switch `platform` and omit all three iOS artifact fields.
Check the run's SHA against the reviewed harness SHA before accepting its receipt.

```sh
gh workflow run guard-native-preflight.yml --ref "$reviewed_branch" \
  -f platform=ios -f native_source_sha="$source_sha" \
  -f native_run_id=46107433964 -f native_artifact_name=ios-simulator \
  -f native_artifact_sha256=7272ba6058f6750c9f9f5f89406e847a8f97af96fecec08bf06b8eefb9d31f21
```

One static concurrency group covers every dispatch; a pending run may be
replaced, not an active run. The **3-minute whole-job timeout** uses approved
Ubuntu `main` push job metadata (2026-11-28) and direct local preflight timings:

- E2E mock-relay job start through checkout and Node setup: n=5, median 15 s,
  max 27 s (runs [46107433866](https://github.com/damianvtran/local-operator-mobile/actions/runs/46107433866),
  46103932919, 46097414769, 46090629434, 46087039322).
- CI's complete artifact-staging job, including the GitHub artifact listing and
  upload/download round trip, as a network/provenance proxy: n=5, median 12 s,
  max 14 s (runs [46107433879](https://github.com/damianvtran/local-operator-mobile/actions/runs/46107433879),
  46103932838, 46097414778, 46090629485, 46087039205).
- Direct host commands: n=4, median 3.09 s, max 4.371 s (PR #406's [author
  evidence](https://github.com/damianvtran/local-operator-mobile/pull/406) and
  [round-1 QA](https://github.com/damianvtran/local-operator-mobile/pull/406#issuecomment-7252464482)).

Summed maxima are 45.371 s. The 134.629 s margin allows for the additional
pinned fetch, slower cold setup/network and byte verification. These are
comparisons, not measurements of a hosted Guard dispatch.

The receipt separates workflow/harness identity from candidate commit and
fixture trees. The harness compares actual regular checkout files and closed
subtrees to raw Git blobs, and its loader accepts only builtins and the verified
TypeScript buffers. Every relay row reads the verified corpus buffers from an
owner-only temporary snapshot, not the checkout default. The snapshot is removed
on success or failure. The iOS row rechecks the public [push run and artifact
metadata](https://github.com/damianvtran/local-operator-mobile/actions/runs/46107433964)
against the explicit inputs, including the expiry, without downloading the ZIP.
An expired artifact fails; do not fall back to another run or a release build.
Android records the exact required build ref and a self-contained release APK
constraint, not an APK or build result.

Each socket row gets a fresh relay and a run-only pairing cookie. The receipt
records allowlisted HTTP bodies, the first authenticated `sessions` SSE seed,
full request journal, Guard log body keys and listener teardown. Team exercises
Share, decline and revoke, plus the synthetic refusals; all three mounted
non-Team roles read status/card with no consent requests or writes. `idle`
proves absent capability with no Guard traffic. A separate `idle` listener
makes a deliberate Guard `404`: only the full journal sees it. The same
journal evaluator must reject that receipt as a clean no-capability window.

**A pass is host-fixture and provenance evidence only.** It proves neither app
networking nor installed UI behavior. ZIP/APK-byte checks, pairing in the
native runtime, frames, action-window journals and teardown on an owned device
belong to a later, separately reviewed native stage. It must not reuse this
host receipt as evidence that Guard ran on either platform.

## Targeted native chrome proof: the finger-driven keyboard

The composer riding the keyboard DURING a drag cannot be seen in the four fixed
frames: once the finger lifts, the keyboard is gone and the composer sits at the
bottom in both main and the branch. `chrome-ios-proof` therefore also runs two
gesture flows, **only on lanes that have a baseline** (`before: true` with a
`base_run_id` build), each on main's build first and then on the branch's, after
`session-keyboard.yaml` and before `home.yaml`. The short pull runs FIRST: its
verdict compares the run's first and last samples, so it must start from
`session-keyboard.yaml`'s keyboard-up state, and it leaves the keyboard up for
the drag.

Each gesture is TWO Maestro invocations, because the driver samples screenshots
over the whole of an invocation and any motion inside it would be compared:

1. **Prepare, unsampled** (`session-keyboard-ready.yaml`, run with plain `flow`,
   no screenshots): tap the composer; ten swipes DOWN to reach the transcript's
   top (the interactive dismissal only engages at the top of the content, and a
   finger moving down drags the content toward OLDER messages); tap the composer
   again (a known keyboard-up state after any partial dismissal). Focusing the
   composer does not scroll the list (only `sendMark` does), so the top reached
   survives the second tap. The prepare swipes end 40 pt above the key row,
   so a dismissal cannot stand in for the gesture. The predictive bar, if shown,
   sits above it and only makes the prepare end safer.
2. **Measured, sampled** (`flowSampled`): the single gesture, nothing else.

**Where the finger starts is read from the hierarchy, not a constant.** With the
long draft `session-keyboard.yaml` types (10 lines; the field caps at 8) the
composer card is ~260 pt tall on an 874 pt screen, so its top is at ~27-32 %,
NOT 48 %: a swipe starting at 45 % starts inside the card, is a pan on the
Textarea, and cannot move the keyboard. The driver reads the card's top from the
`session-keyboard` hierarchy (`composer-shell-ring`, else `composer-input`; the
topmost wins) and starts every swipe 40 pt above it (`gestureGeometry`, rounded
DOWN to an integer percentage of the screen height, so rounding only adds
clearance).

- **Why rendered files:** Maestro 2.11.0 parses a relative swipe's coordinates
  with `.toInt()` when it READS the flow, before any `${...}` is evaluated, so
  `start: "50%, ${DRAG_START_PCT}%"` throws a NumberFormatException (and
  percentages must be integers 0-100). The three flows are templates with
  `__DRAG_START_PCT__`, `__PREPARE_END_PCT__` and `__SHORTPULL_END_PCT__`
  placeholders; the driver renders them (`renderFlow`) into
  `flows/<lane>/<n>-<file>` in the run root and runs THAT, so the artifact shows
  the exact numbers. A placeholder left over, or one the driver does not supply,
  fails the render; `scripts/maestro-flow-contract.ts` pins the allowed set.
- **Geometry guard, fail-closed:** an unreadable hierarchy, no composer bounds,
  no readable keyboard, a hierarchy screen whose aspect ratio disagrees with the
  screenshot's (> 1 %), a start under 100 pt (no transcript room above the
  composer) or under 40 pt above the card after rounding, means NO gesture is sent
  and that build's verdict is **INCONCLUSIVE** with the reason (`no gesture was
  sent: ...`). The receipt records `lanes[].gestureGeometry.<build>` (the numbers
  or the reason).

- `e2e/maestro/chrome-proof/session-keyboard-ready.yaml` — the unsampled prepare
  above.
- `e2e/maestro/chrome-proof/session-keyboard-shortpull.yaml` — recovery: one
  850 ms swipe from the start to start + 10 percentage points (~87 pt at 874 pt,
  ~100 pt/s), then `waitForAnimationToEnd` so the last sample is the resting one.
  It is a pull of the scroll view, which with `keyboardDismissMode="interactive"`
  moves the keyboard in proportion to the overscroll and springs back under the
  dismissal threshold; if it moves nothing the engagement rule reports
  INCONCLUSIVE for this flow, and the length is deliberately not stretched until
  it engages. The full drag carries the headline claim.
- `e2e/maestro/chrome-proof/session-keyboard-drag.yaml` — full dismissal: one
  3.5 s downward swipe from the start to 96 % of the screen height (~620 pt at
  ~178 pt/s, the pace of the earlier 45 % -> 96 % / 2.5 s drag, so about as many
  samples land while the finger is over the keyboard).

- **Sampled frames:** while Maestro runs, the driver takes
  `xcrun simctl io <udid> screenshot` every ~150 ms into
  `frames/<lane>/<build>/drag/<flow>-<nnn>.png`; the receipt lists
  `{n, elapsedMs, path}` per sample under `lanes[].drag`. A failed screenshot is
  skipped, never retried. The interval is a target: each screenshot has its own
  latency, so read `elapsedMs`, not `n x 150`. A lane with no baseline build has
  `drag: "not run (no baseline build)"` in its receipt, `CAPTURED (keyboard drag:
  not run, no baseline build)` as its lane verdict and `<lane>/drag=not run (no
  baseline build)` in the final verdict, so a CAPTURED lane is never read as a
  drag result.
- **Measurement** (`dragVerdict`, `scripts/ci/chrome-ios-proof-contract.ts`): per
  frame, a row-mean luminance profile; the two strongest horizontal edges in the
  lower 45 % that are >= 20 pt apart are the composer's top (`composerEdge`, the
  upper) and the keyboard's top (`keyboardEdge`, the lower). The motion window is
  the span of frames whose consecutive-frame mean |change| in the bottom 40 %
  exceeds a fixed floor, and it needs >= 3 samples. The compared samples are the
  run inside it whose keyboard edge only descends (the finger is down), taking
  the run the keyboard travelled furthest in, so the frames after release, where
  both builds look alike, are never the "last" sample. That run must hold >= 90 %
  of the frames inside the motion window (`SEGMENT_COVERAGE_MIN`), else too many
  bad frames were dropped to call it "the drag" -> **INCONCLUSIVE** with the share.
  In the read-out, compare `segmentSamples` against `windowSamples`: treat a
  large gap as **INCONCLUSIVE** regardless of the reported status.
- **What the tracked upper edge is.** The edge search floor is 55 % of the frame
  height, and with the long draft the composer card's top is at ~27-32 %, ABOVE
  it. The tracked `composerEdge` is therefore NOT the card's top: it is an
  INTERNAL composer line (the strongest luminance step in the lower 45 %), which
  still moves with the card, so it is what makes follow/lag measurable, but its
  absolute value is not the card's. The first real run must be read against the
  hierarchy bounds (`composer-shell-ring` top, `keyboardTop` in the receipt's
  `gestureGeometry`) and the PNGs, not taken on trust.
- **Verdict, full drag** (`dragVerdict`; `Δ` positive = descending):
  - `Δkeyboard < 60 pt` -> **INCONCLUSIVE**: the drag did not engage.
  - `after`: the composer followed only if `|Δcomposer − Δkeyboard| <= 8 pt`,
    `Δcomposer > 0` AND the **separation** `keyboardEdge − composerEdge` stayed
    within an 8 pt spread (`max − min`) across EVERY compared frame — endpoints
    alone would pass a composer that lags mid-drag and catches up. Otherwise
    **FAIL**, with all three numbers.
  - `before`: `Δcomposer <= 12 pt` -> the composer did not follow (main's
    behaviour: the baseline that gives the after measurement its meaning). If
    `before` also follows, the run is **INCONCLUSIVE**, never a pass.
  - A flow is `ok` only when its baseline did not follow and its after did; an
    after FAIL fails the lane; everything else is inconclusive.
- **Verdict, short pull** (`shortpullVerdict`): recovery, not following. `ok` only
  when the LAST usable sample's `composerEdge` and `keyboardEdge` are each within
  ±4 pt of the FIRST usable sample's, with >= 3 usable samples AND the keyboard
  displaced by more than 4 pt in at least two samples (a keyboard the pull never
  moved would "recover" vacuously -> **INCONCLUSIVE**). The FINAL sampled frame
  must itself have readable edges (the last usable frame is not necessarily the
  last sampled one), else **INCONCLUSIVE**. No 60 pt floor applies.
  Recovery is a property of the AFTER build; the lane verdict (`shortpullPair`) is
  the after's, with the baseline's reported beside it. After the flow the driver
  also dumps the hierarchy and requires the software keyboard (the `space` key)
  and `composer-input`: a keyboard that is not back is a **lane FAIL** with that
  reason (the pull dismissed it, so it was not a short pull), never a skip.
- The final verdict string lists every `lane/flow=status`.
- **Fail-closed:** an unreadable or mixed-size PNG, too few samples, no motion,
  a missing or ambiguous edge pair or a baseline that also follows is
  INCONCLUSIVE with a reason, never ok.
- **Thresholds, derived:** the composer's lift equals the keyboard's height
  (~336 pt on the 402 pt class), so a full drag moves the composer by the same
  amount as the keyboard. 8 pt is ~2.4 % of that travel (>= 24 px at 3x) and well
  above the 3-6 px (1-2 pt) noise of a 3x screenshot; it bounds both the endpoint
  agreement and the whole-segment separation spread. 60 pt is ~18 % of the
  travel, the smallest motion that cannot be a bounce; 12 pt keeps a non-follower
  apart from a follower (>= 52 pt once the keyboard has moved 60); 4 pt (~12 px)
  is the smallest return to the start that is not noise. The edge-strength,
  ambiguity and motion floors are estimates written before any real frame
  existed; they only ever make the verdict more inconclusive. Re-read them
  against the first real run's frames.
- **`PROOF_LANES`** (comma-separated lane ids, e.g. `d3-17pro-dark`): run only
  those lanes. The receipt records `lanesRequested` and `narrowed`, and a narrowed
  run's verdict leads with `NARROWED to <ids>`. The knob can only REDUCE
  coverage: it never turns a narrowed run into a full-proof claim, and
  `collectChromeFrames` still asserts each lane that ran produced its required
  frames. An unknown id fails the run instead of selecting nothing.
  **A narrowed dispatch is a gesture proof only, never a full chrome-proof
  claim.** Set it from a dispatch with `-f proof_lanes=<ids>`: `e2e.yml`'s
  `proof_lanes` input reaches the `chrome-ios-proof` job's environment as
  `PROOF_LANES`, and no other job gets it. Empty (the default) runs every lane;
  the invariant stands — it can only reduce coverage, a narrowed run is never a
  full-proof claim, and an unknown id throws before anything runs.

## Targeted native theme proof

`e2e.yml` offers `proof_mode = theme-ios-proof` (dispatch only, not full E2E),
built the same way as the project-create proof above: it downloads an
already-built `ios-simulator` artifact (the same three inputs, which have no
useful default here — pass the run that built the branch), verifies its digest,
boots one fresh owned simulator with the OS on light, and runs
`e2e/maestro/theme-proof/theme-matrix.yaml` against a mock relay on the `idle`
scenario.

- **The walk:** the Theme picker in System / Light / Dark, a search for "rose",
  the selected Dracula card, then for each of twelve themes — `localOperatorDark`,
  `localOperatorLight`, `dracula`, `obsidian`, `rosePine`, `rosePineDawn`,
  `highContrastLight` plus the restored `catppuccinMocha`, `tokyoNightStorm`,
  `duskfox`, `outrun` and `everforestLight`: open the picker, tap that theme's
  card, assert it is selected, and capture home and the session. Every theme is applied by a card
  tap, so the frames exercise the real path (picker, store,
  `Uniwind.updateCSSVariables`, mounted screens).
- **Inventory:** `scripts/ci/theme-proof-contract.ts` names all 31 frames and the
  runner refuses an incomplete set; `scripts/ci/theme-proof.test.ts` keeps the
  flow and that list identical.
- **Dispatch:** `gh workflow run e2e.yml --ref <branch> -f proof_mode=theme-ios-proof -f native_run_id=<run> -f native_artifact_name=ios-simulator -f native_artifact_sha256=<sha256>`.
- **Output:** artifact `theme-ios-<run id>`. Simulator evidence for those frames
  only; reviewers must view the PNGs.

## The checkpoint rail on a native surface

The transcript's checkpoint rail (`src/features/session/components/checkpoint-rail.tsx`)
has a component-level suite and no visual evidence, and it is the one surface in
this repository where the web audit cannot help: the rail is summoned by scroll
**speed** (`transcript-presence.ts`, `RAIL_FAST_PT_PER_MS`), and react-native-web
0.21 emits only `onScroll` — never a drag or a momentum event — so every web
offset reads as a scroll the app made and the rail is never raised. On web the
component is structurally unable to appear. `e2e.yml`'s `maestro-android` job
therefore captures it on the emulator, on the APK the job has just built:
`scripts/ci/rail-android-capture.sh` runs last, after the tag flows.

- **The two worlds:** the mock relay's `checkpoints-deep` and
  `checkpoints-building` scenarios, one relay restart each. `deep` is the control
  — 100 ticks over a 50-turn conversation, every mark loaded by the device.
  `building` is the same rail under a pulsing liveness mark.
- **The gesture:** `e2e/maestro/rail-paint/fling.yaml`, ten swipes of 130 ms over
  40 % of the screen (~2 pt/ms, twice the gate), alternating direction so the
  finite transcript never clamps and every swipe is a real scroll. It runs as a
  **second** `maestro test` invocation with no `launchApp`, which is what leaves
  the capture loop a "pre" window on a settled list to use as the rail-down
  control.
- **The capture:** `adb exec-out screencap -p` in a loop beside the flow, one
  frame at a time, wall time recorded per frame. Maestro's own `takeScreenshot`
  would not do: it is synchronous with the flow that is timing the gesture, so its
  latency would be the thing under test. The loop is capped at 400 frames per
  scenario, derived from the first run's own measurement (39 KB per frame, ~185 ms
  per capture, a ~22 s fling flow) rather than guessed — the first version capped
  at 120 and the run showed it binding: the loop ran out mid-fling and captured no
  `post` frame. The clock is `/proc/uptime`, not `date`: that same run stepped
  backwards 26 times in 240 frames (min -740 ms) and produced 27 negative capture
  durations under the wall clock. Resolution is 10 ms. A negative duration is
  excluded from the latency block alone — the frames themselves still count, since
  the pixel claims are what is gated — and the report records how many were
  excluded and why. A run with no usable duration reports latency as
  **unavailable**, never as a number and never as a pass.
- **The measurement:** `scripts/ci/rail-paint-proof.ts` counts non-background
  pixels in the rail's own column — 7–15 pt in from the right edge, derived from
  the device's `wm size`/`wm density` — for the inkiest frame during the fling and
  the inkiest frame before it. The band is content-free by construction: the
  transcript's text starts 16 pt in (`px-4`), and the outer and inner 10 % of rows
  are dropped to keep the 24 pt edge fades out of it. Nothing else in the app
  paints there, so a non-background pixel in the band is a mark.
- **What is gated, and what is only reported:** the step fails on the two
  structural claims — the rail paints during a fast fling, and `building` paints
  the head liveness mark that `deep` does not. The second is checked as a claim
  about one mark rather than "the band contents differ": the difference must be at
  least one whole row of that dash (`HEAD_MARK_WIDTH_PT` scaled by the device
  density — promoted from `MIN_INK_PX` once two independent runs measured 18 px in
  the same rows), must be extra ink in `building` only, and must lie in the
  head-mark rows, anchored on the first tick row the capture itself paints. A
  difference anywhere else in the column is not the mark the component adds. It
  does **not** gate the screencap latency, which is printed and uploaded: one of
  the two runs so far was timed by the stepped wall clock, so there is one valid
  distribution and not the two a threshold would need. `report.json` and the frames
  are artifact `rail-paint-proof`.
- **If a capture cannot land inside the window:** the rail is up for
  `RAIL_LINGER_MS` 1000 + `RAIL_FADE_MS` 200 ms after the last gesture, and a
  burst of ten swipes extends that. If the recorded latency ever exceeds it, the
  fallback is `adb shell screenrecord` over the burst plus frame extraction — the
  script logs whether `ffmpeg` is on the runner, because a decoder that is not
  installed cannot be a fallback.
- **What stays unproven:** whether an 8 pt glyph and a 5 pt dash are *legible*,
  and whether the column clears iOS's scroll indicator. Those are a designer's
  reading of the same frames, not a pixel count; the iOS lane has no equivalent
  capture yet.
