# Composer picker → Send (diagnostic only)

This opt-in iOS 26 simulator lane investigates draft PR #449; it is not a
product fix, a release step, or part of the default chrome matrix. The build
and proof must be dispatched at the **same literal commit**. No device,
production relay, signing input, or user data is involved.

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
   Each fresh install gets a separate loopback mock world. `close` and
   `backdrop` send once, capturing the held start before explicit release;
   `reopen` sends nothing. The backdrop is pointer-only and uses the measured
   sheet/safe-area gap; if the native hierarchy flattens the bounded sheet
   ancestor, the lane names that missing prerequisite rather than guessing a tap.

The pinned Swift pod patch compiles only into simulator targets. It does
nothing unless a simulator process is launched with the diagnostic argument.
The trace separates UIKit notification entry from changed display-link samples
of the **existing** attached keyboard guide/model/presentation anchor,
expressed in window points. It also records the upstream synthetic terminal
work item's captured will-generation. UIKit did notifications do not identify
which will they complete. A did-hide after will-show on the same window is
an observed ordering, not proof of pairing; if absent, it is unexercised.
A display tick does not force layout. There is no new keyboard authority.

The real app's start request times out in 20 seconds. Instead of a separate
AX dump during that lease, the driver requests one sandboxed presentation
capture of the pending echo and dock, then checks the relay still holds the
acknowledgement before releasing it. The pending and adopted endpoint frames
and tail delta do not prove that there was no intermediate transient. A
missing/non-unique geometry box, closed barrier, extra wire command or lost
trace record is not a pass.
