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

### Connection-only diagnostic (reuse the reviewed artifact; no build)

After review and push, dispatch once on the diagnostic branch:

```sh
gh workflow run e2e.yml --ref test/mobile-composer-native-proof \
  -f proof_mode=chrome-ios-proof -f proof_lanes=composer-connection \
  -f native_run_id=47789823739 -f native_artifact_name=ios-simulator-composer-picker-adhoc \
  -f native_source_sha=3357f982046f83e93463fec1c6913693655500a4 \
  -f native_artifact_sha256=4bff958067d9d9ddce80077b5ed6bacb55613038f167ce29a95e1d432da1d4e4
```

The only admitted producer is artifact `16049282043`, attempt 1, from that
exact diagnostic build. The newer consumer SHA is reported separately; the
regular picker lane still requires matching producer/consumer SHAs. If the
artifact has expired or identity verification fails, stop; don't substitute
another build. No `base_*` inputs or extra lanes.

One simulator and one synthetic loopback relay. The real form submits one
Test tap with retries disabled. A visible **Connected** verdict and the app's
own authenticated login/list must both pass before Save. Save must reach
Home, and cold launch must reach Home and read the same relay without input.
The connection receipt separates ingress with no response, ineligible HTTP
responses, and wire/UI admission. `status: null` means no completed response,
not that the user tap was missed. The failed stage is photographed; no extra
hierarchy retry, second simulator, picker, Send, or app build. Read the
`composer-connection` lane in `receipt.json` and `frames/composer-connection`.
This cannot show the composer is fixed; that requires baseline/candidate
proof on the original picker → dismiss → Send path.

### App artifact and picker proof

The green fixture checkpoint (47775713392) justifies trying the same Xcode
ad-hoc mode on the Release simulator app. It did not identify the earlier
app's `OSStatus`. The default iOS build remains unsigned.

1. With the candidate SHA recorded, build only from the diagnostic branch:
   `gh workflow run ios.yml --ref test/mobile-composer-native-proof -f composer_picker_adhoc=true`.
   Do not combine it with any other mode. Confirm the completed build run's
   `head_sha`, the one live `ios-simulator-composer-picker-adhoc` artifact ID,
   and the build-time `launch/composer-picker-app-identity.json` (source SHA,
   run/attempt, bundle and executable digest). No re-signing after download.
2. Dispatch `gh workflow run e2e.yml --ref test/mobile-composer-native-proof -f proof_mode=chrome-ios-proof -f proof_lanes=composer-picker -f native_run_id=<ios-run> -f native_artifact_name=ios-simulator-composer-picker-adhoc -f native_artifact_sha256=<64-hex-digest> -f native_source_sha=<exact-sha>`.
   Pass the raw 64 lowercase hex digits; remove GitHub's `sha256:` prefix.
   Provenance checks the exact branch/SHA, run, workflow, artifact ID and
   archive digest before macOS. The runner verifies the extracted app's
   actual simulator Mach-O and ad-hoc signature against the archived identity
   before install. No unsigned fallback, baseline artifact or mixed lanes.
3. Read `receipt.json` with the frames, hierarchy dumps and
   `composer-picker-*-trace.json` from the proof artifact, including on failure.
   `close` and `backdrop` each boot a newly created simulator with an empty
   Keychain and a distinct loopback relay. Both are reaped before the next
   trial. The baseline conditionally dismisses the native notification primer
   with **Not now**, then checks it is gone. Before typing or opening the
   picker, the app must log in, reach Home via Save and connect, then reach
   Home again after a real process restart and make an authenticated list
   request without re-entering credentials. `nativeAdmission` and
   `persistence` are separate in the receipt; the host preflight cannot
   satisfy either. If this checkpoint fails, the run stops after cleanup.
   Otherwise it continues to the native roster and each trial sends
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
