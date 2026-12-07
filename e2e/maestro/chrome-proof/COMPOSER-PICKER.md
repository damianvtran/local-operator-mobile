# Composer picker → Send (diagnostic only)

This opt-in iOS 26 simulator lane investigates draft PR #449; it is not a
product fix, a release step, or part of the default chrome matrix. The build
and proof must be dispatched at the **same literal commit**. No device,
production relay, signing input, or user data is involved.

### Standalone Keychain checkpoint (before another app build)

Run `gh workflow run ios.yml --ref test/mobile-composer-native-proof -f composer_keychain_checkpoint=true`
with **no other mode selected**. This runs only the admission check and the
standalone fixture; it does not build the Expo app or publish an app artifact.
It uses two fresh arm64 iOS 26.5 simulators, with the same fixture built once
with Xcode signing disabled and once with Xcode's certificate-free ad-hoc identity.
Read `composer-keychain-checkpoint-<sha>` for the numeric Security results and
fixture binary hashes. `pass` requires a control Security refusal and a fully
successful ad-hoc round trip. `fail` means the two valid receipts did not show
that contrast. Missing receipts, setup or cleanup failures are `inconclusive`.
This checkpoint neither identifies the app's native error nor proves a fix.

### App artifact and picker proof

1. With the candidate SHA recorded, dispatch the existing unsigned route:
   `gh workflow run ios.yml --ref test/mobile-composer-native-proof`.
   In that run, confirm `head_sha`, successful dependency install, pod install
   and unsigned simulator build, and exactly one live `ios-simulator` artifact.
2. Dispatch `gh workflow run e2e.yml --ref test/mobile-composer-native-proof -f proof_mode=chrome-ios-proof -f proof_lanes=composer-picker -f native_run_id=<ios-run> -f native_artifact_sha256=<digest> -f native_source_sha=<exact-sha>`.
   The existing Ubuntu provenance job verifies GitHub metadata and rejects a
   PR merge-ref build, a different commit, a baseline artifact, or a mixed lane
   selection before the macOS job. Each trial takes its own neutral, same-draft
   keyboard-down baseline; no baseline build is used.
3. Read `receipt.json` with the frames, hierarchy dumps and
   `composer-picker-*-trace.json` from the proof artifact, including on failure.
   `close` and `backdrop` each boot a newly created simulator with an empty
   Keychain and a distinct loopback relay. Both are reaped before the next
   trial. The baseline conditionally dismisses the native notification primer
   with **Not now**, then checks it is gone. The trial requires the app's own
   login and authenticated session/roster reads on that relay after host
   setup; the host preflight cannot satisfy this assertion. Each trial sends
   once. The pointer-only backdrop uses the measured sheet/safe-area gap; if
   the hierarchy flattens the sheet ancestor, the lane reports it rather than
   guessing a tap.

**Immediate reopen is unexercised in this dispatch.** The pinned Maestro
2.11.0 [iOS driver](https://github.com/mobile-dev-inc/Maestro/blob/cli-2.11.0/maestro-client/src/main/java/maestro/drivers/IOSDriver.kt#L492-L508)
waits for a static screen even with a zero tap settle timeout. Two gestures
in one YAML flow do not prove an unsettled reopen. Reintroducing the trial
requires an independently verified native gesture path and measured gesture
and UIKit event ordering.

The pinned Swift pod patch compiles only into simulator targets. It does
nothing unless a simulator process is launched with the diagnostic argument.
The trace separates UIKit notification entry from changed display-link samples
of the **existing** attached keyboard guide/model/presentation anchor,
expressed in window points. It also records the upstream synthetic terminal
work item's captured will-generation. UIKit did notifications do not identify
which will they complete. A did-hide after will-show on the same window is
an observed ordering, not proof of pairing; if absent, it is unexercised.
A display tick does not force layout. There is no new keyboard authority.

The real app's start request times out in 20 seconds. The proof bounds its
pending work using that budget from observed POST ingress (an outer bound;
the client starts earlier), not the mock's longer barrier lease. After the
pending UI assertion and a held-start check, it writes a one-use nonce. Swift
atomically acknowledges it with presentation boxes from a display tick no
older than the request, in the Core Animation monotonic timebase. The later
PNG is separately bracketed on the driver's monotonic clock; it is not the
exact sampled frame. Only the same still-held start may be released. A
missing, stale, mismatched, or late receipt is inconclusive; there is no
screenshot-only pass or Send retry. The pending and adopted endpoint frames
and tail delta do not prove there was no intermediate transient.
