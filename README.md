<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/brand/local-operator-icon-2-dark-clear.png">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/brand/local-operator-icon-2-light-clear.png">
    <img alt="The Local Operator logo: black in light color mode, white in dark color mode." width="360"
         src="./docs/assets/brand/local-operator-icon-2-light-clear.png">
  </picture>
</p>

<h1 align="center">Local Operator Mobile</h1>

<p align="center"><i>Drive the Local Operator agent sessions running on your computer from your phone.</i></p>

<p align="center">
  <a href="./LICENSE"><img alt="License: MITNC-1.1" src="https://img.shields.io/badge/License-MITNC--1.1-red.svg"></a>
  <a href="https://github.com/damianvtran/local-operator-mobile/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/damianvtran/local-operator-mobile/ci.yml?branch=main"></a>
  <img alt="Platforms: iOS and Android" src="https://img.shields.io/badge/platform-iOS%20%7C%20Android-lightgrey">
  <img alt="Release: v0.1.6" src="https://img.shields.io/badge/release-v0.1.6-blue">
</p>

<p align="center">
  <a href="https://github.com/damianvtran/local-operator">Agent backend</a> •
  <a href="https://github.com/damianvtran/local-operator-ui">Desktop app</a> •
  <a href="https://local-operator.com">Website</a>
</p>

> **Status: approved & live on the iOS App Store (`v0.1.5`); automated tagged App Store releases enabled.**
> Tagged releases publish signed iOS builds to GitHub Releases and TestFlight,
> then submit automatically for App Store review (`v0.1.6`, build `1824`, is on
> GitHub Releases and TestFlight). Android / Google Play publication is planned
> once its equivalent testing track is ready. See [Features](#features) and
> [Download](#download).

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/session-view-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/session-view-light.png">
    <img alt="The session view in light theme: a live transcript with user turns, completed and running tool work, the compact tasks and subagents status strip, and the borderless composer."
         width="360" src="./docs/assets/screenshots/session-view-light.png">
  </picture>
  <br />
  <sub><code>a session at work</code> — the live transcript, the compact tasks and subagents strip, and the borderless composer.</sub>
</p>

## What it is

**Local Operator Mobile** is a native iOS and Android client for [Local Operator](https://github.com/damianvtran/local-operator) sessions that run on your own computer. Your agents keep running where they are — on your machine, with your files and your tools — and the app lets you follow along, answer questions, approve risky steps, and start new work while you are away from your desk.

It talks to the mobile relay that ships with Local Operator (`lop mobile`), the same relay behind the mobile web client, built as a native iOS and Android client with platform sign-in, push notifications, voice dictation, and phone and iPad layouts.

## Features

**Shipped on `main` (`v0.1.5`)** — each of these is implemented, tested, and verified against the mock relay by the [frame audit](./docs/e2e/README.md):

- **Home screen and session list** — start a task from the home composer or open the drawer (two-pane on iPad) to view live and recent sessions across your connected computers, with running indicators, subagent counts, and approval alerts.
- **Streaming transcript** — follow messages, markdown, code blocks, diffs, tables, inline charts, tool calls with durations, images, and turn highlights as they stream in.
- **Borderless composer** — send a message, steer a running turn, or stop it from one control, with model and reasoning-effort pickers, `/` slash command autocomplete, voice dictation, and photo, screenshot, or camera attachments.
- **Approvals and queued questions** — approve or decline destructive commands and answer queued agent questions directly in the transcript.
- **Checkpoints and search** — jump along per-turn checkpoints on the transcript edge, find messages inside a conversation, and search or resume past sessions.
- **Subagents and to-dos** — inspect running and completed subagents (including their transcripts and steer controls) and track the session's phased to-do list.
- **Multi-computer mesh and session handoff** — see sessions across every computer you connected in one list, switch computers, and move a session between computers with a live handoff receipt.
- **Team Bridge** — read and reply in Team Bridge channels and direct messages from the same workspace switcher.
- **Push notifications and inbox** — receive attention push notifications when a session waits on you, and review unread items in the notification inbox (see [ADR 0006](./docs/adr/0006-push-and-ack-sync.md)).
- **Themes, text scaling, and localization** — light and dark color palettes, dynamic text size scaling, and full localization in 8 languages.
- **Radient Guard and connection controls** — manage Radient Guard settings, sign in with Radient to discover your personal tunnels automatically, or connect to any self-hosted tunnel URL with a relay password. Clear refusal surfaces explain offline machines, expired sign-ins, or tunnel issues with exact next steps.

**Planned:**

- **Built-in offline demo mode** — an optional offline fixture preview mode without connecting a computer.
- **QR / code pairing** — pairing a phone by scanning a code shown on the computer instead of typing a custom relay address.

## How it connects

Local Operator's mobile relay runs on your computer and only listens locally. The app reaches it through a tunnel, and there are two ways to set one up:

- **Sign in with Radient** — sign in with your Radient account and the app finds your personal tunnels for you. The tunnel handles authentication, so you do not need a separate relay password.
- **Any tunnel or URL** — point the app at a tunnel or URL you run yourself, and sign in with your relay password.

To set up the computer side, see the Local Operator docs for [tunnels](https://github.com/damianvtran/local-operator/blob/main/docs/tunnels.md) and the [mobile relay](https://github.com/damianvtran/local-operator/blob/main/docs/mobile.md).

## Download

| Where | State |
| --- | --- |
| **GitHub Releases** | `v0.1.6` is published via the [release pipeline](https://github.com/damianvtran/local-operator-mobile/blob/main/.github/workflows/release.yml) with signed release artefacts. |
| **TestFlight (iOS beta)** | `v0.1.6` (build `1824`) is uploaded and available for beta testing. |
| **App Store (iOS & iPadOS)** | Live on the App Store (`v0.1.5`, build `1806`); tagged `v*` releases submit automatically for App Review with automatic release upon approval. |
| **Google Play (Android)** | Deferred until an equivalent Android testing track is set up. See `docs/publishing/google-play.md`. |
| **Build it yourself** | `pnpm install` then `pnpm dev:web` — see [Development](#development). No Xcode or Android SDK is needed for the web target. |

Signing material (Apple App Store Connect API credentials, certificates, provisioning profiles, and Android keystores) lives in CI secrets only and is never committed to this repository (`scripts/ci/check-secrets.ts --mode release`).

## Screenshots

Captured from the app's own web export (`pnpm export:web`) via `tools/visual/capture.ts` against the deterministic mock relay in [`tools/mock-relay/`](./tools/mock-relay/), using dedicated `store-*` scenarios and `--seed-name "Mac Studio"`. Every frame is the real app rendering realistic fixture data in both light and dark themes at the same phone viewport (390 pt `iphone-15` at 3×, downsampled to 780 × 1688 px, 24-bit RGB PNG with no alpha).

| Screen | Light | Dark |
| --- | --- | --- |
| **Welcome** — first run, Team Bridge entry, and the two ways to connect. | <img alt="Welcome screen in light theme showing the app's promise that your agent runs on your computer, the Team Bridge card, Sign in with Radient, and Set up your own tunnel." src="./docs/assets/screenshots/welcome-light.png" width="260"> | <img alt="Welcome screen in dark theme showing the Team Bridge card, Sign in with Radient, and Set up your own tunnel." src="./docs/assets/screenshots/welcome-dark.png" width="260"> |
| **Sign in** — Radient sign-in, or an own-tunnel address and relay password. | <img alt="Sign-in screen in light theme with Sign in with Radient and own-tunnel address options." src="./docs/assets/screenshots/sign-in-light.png" width="260"> | <img alt="Sign-in screen in dark theme with the same two sign-in paths." src="./docs/assets/screenshots/sign-in-dark.png" width="260"> |
| **Session list** — running sessions, approval alerts, and recent sessions across your computer. | <img alt="Session list in light theme showing a running session with subagents, a session waiting on approval, recent sessions, and the Mac Studio computer switcher row." src="./docs/assets/screenshots/session-list-light.png" width="260"> | <img alt="Session list in dark theme with the same running and recent sessions." src="./docs/assets/screenshots/session-list-dark.png" width="260"> |
| **Session view** — streaming transcript, tool work, compact tasks/subagents strip, and borderless composer. | <img alt="Session view in light theme showing user turns, completed and running work indicators, the compact tasks and subagents status strip, and the borderless composer." src="./docs/assets/screenshots/session-view-light.png" width="260"> | <img alt="Session view in dark theme showing the same live transcript and borderless composer." src="./docs/assets/screenshots/session-view-dark.png" width="260"> |
| **Approvals** — review a destructive command and approve, deny, or always allow before it runs. | <img alt="Pending approval card in light theme showing a force-with-lease git push command with Approve, Deny, and always-allow controls." src="./docs/assets/screenshots/approval-light.png" width="260"> | <img alt="Pending approval card in dark theme with Approve, Deny, and always-allow controls." src="./docs/assets/screenshots/approval-dark.png" width="260"> |
| **Settings** — connected computer, own-tunnel setup, account routing, appearance, and diagnostics. | <img alt="Settings screen in light theme showing the Mac Studio connection status, computer controls, own-tunnel setup, and account routing policy options." src="./docs/assets/screenshots/settings-light.png" width="260"> | <img alt="Settings screen in dark theme showing the same Mac Studio connection and account routing controls." src="./docs/assets/screenshots/settings-dark.png" width="260"> |
| **A refusal** — clear explanation and remedy when a computer tunnel needs attention. | <img alt="Refusal screen in light theme explaining that Mac Studio needs attention in Radient, with Open the Radient Console and Use another address actions." src="./docs/assets/screenshots/refusal-light.png" width="260"> | <img alt="Refusal screen in dark theme with the same explanation and remedies." src="./docs/assets/screenshots/refusal-dark.png" width="260"> |

## Development

The app is **Expo / React Native** (SDK 57, React 19), typed with TypeScript,
styled through a generated design system, and tested with Vitest. The reasoning
behind the stack, the connection layer, the test harness and the pipeline is in
[`docs/adr/`](./docs/adr/) — starting with [ADR 0001](./docs/adr/0001-framework.md).

```sh
pnpm install        # pnpm only — the lockfile is pnpm's

pnpm dev            # the Expo dev server; press i / a for a device
pnpm dev:web        # the web target in a browser
pnpm ios            # or: pnpm android

pnpm test           # vitest, Node environment
pnpm typecheck      # tsc --noEmit, app and tools
pnpm lint           # biome check
pnpm theme:check    # the generated styling layer is current with the tokens
pnpm contrast:check # the design kit's contrast contract still holds
pnpm export:web     # writes dist/, which is also what the frame audit drives
```

The end-to-end and design-audit layers have their own entry points — the mock
relay, the frame harness and the audit checker, all plain Node with no
dependencies:

```sh
pnpm mock:relay             # the deterministic mock relay, any state on demand
pnpm audit:capture          # serve dist/, drive headless Chrome, write a frame matrix
pnpm audit:run              # score those frames against the audit rubric
pnpm e2e:verify             # the tools' own types, this page's commands, the relay
                            # contract, and the divergence checks
```

See [docs/development.md](./docs/development.md) for the loops, and
[docs/e2e/README.md](./docs/e2e/README.md) for what the harness can and cannot
prove. Native builds and native end-to-end tests run in CI: nothing here needs a
local Xcode or Android SDK.

See [CONTRIBUTING.md](./CONTRIBUTING.md) for how changes are proposed and reviewed, and [AGENTS.md](./AGENTS.md) for the conventions humans and coding agents follow in this repository.

## Documentation

The documentation index is [docs/README.md](./docs/README.md):

- [`docs/adr/`](./docs/adr/) — architecture decision records: the framework and
  styling stack, connection and authentication, the e2e and audit harness, the
  CI/CD pipeline, queued asks, and push notifications with cross-surface acknowledgement.
- [`docs/relay/`](./docs/relay/) — the relay contract the app is written
  against, its types, its feature map and the tunnel edge.
- [`docs/e2e/`](./docs/e2e/) — the mock relay, the frame harness and the audit
  checker, and what each one can prove.
- [`docs/ux/`](./docs/ux/) — user experience research, the target flows,
  principles, and the audit rubric the frames are scored against.
- [`docs/design/`](./docs/design/) — the design system the app's styling layer is
  generated from: brand kit, components, tokens and previews.
- [`docs/publishing/`](./docs/publishing/) — what the App Store, Google Play and
  the other channels each require, and the checklist that tracks them.
- [`design/`](./design/) — the design and brand kit the styling layer is generated from.
- [`store/`](./store/) — App Store metadata (`ios/`, submission-ready for v0.1.5) and draft Google Play metadata (`android/`), in the layouts fastlane expects.

## Security

The app is a remote control for agents that can run code on your computer, so security reports are taken seriously. Please report vulnerabilities privately as described in [SECURITY.md](./SECURITY.md) — not in a public issue.

## License

This project is source-available under the MIT + No Capture License (MITNC-1.1) — see the [LICENSE](./LICENSE) file for details.
