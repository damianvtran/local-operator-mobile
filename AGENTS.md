# Working on local-operator-mobile

Conventions for coding agents and humans changing this repository. Keep entries
concise, actionable, and portable — nothing here should depend on one person's
machine.

## What this repository is

A native iOS and Android client for the Local Operator mobile relay (`lop mobile`),
reached through a Radient personal tunnel or any tunnel/URL plus the relay
password. The relay's HTTP/SSE contract is defined in `damianvtran/local-operator`
(`docs/mobile.md`, `docs/tunnels.md`); treat that as the source of truth and
never change it from here. Toolchain decisions live in `docs/adr/`.

## Commits, review, and pull requests

- **Conventional Commits:** `feat(scope): …`, `fix(scope): …`, `docs(scope): …`,
  `chore: …`, `ci: …`, `test: …`, `refactor: …`.
- **PRs only:** No direct pushes to `main`. Never add a `CODEOWNERS` file, and
  do not request reviewers or `@`-mention people on a PR unless a maintainer
  asked for that review.
- **Risk-tiered, focused 2-wave review:**
  - **Skip multi-agent ceremonies on non-material edits** (doc/comment typos,
    mechanical rebases with identical patches, or `release/build-number.txt`
    bumps) where CI suffices.
  - **Material PRs target 2 waves:**
    - *Wave 1:* Run an independent `reviewer` (consolidated code diff review +
      real-path QA with exact commands, actual output, and failure cases such as
      wrong password, expired token, dropped stream) and, only when UI/UX
      changes, `designer` (visual craft + interactive UX from rendered light/dark
      phone-size before/after screenshots). Post `### Agent review — round <N>`
      (`Reviewer: <agent> (<actual model>)`, `Scope: <base>..<head>`) and
      `### Design & UX review — round <N>` (`D`-IDs) as applicable. Surface all
      real BLOCKER/MAJOR findings upfront.
    - *Single remediation:* Batch all Wave 1 findings into ONE commit with
      regression tests and post one concise remediation reply (`fixed` + SHA /
      `rejected` + reason / `deferred`). **Clean rounds are terminal — never
      post an empty "no findings" remediation reply.**
    - *Wave 2:* Re-verify only `<prev>..<head>` and touched surfaces; clean
      streams whose surface was untouched stay valid. Defer non-blocking polish
      rather than opening Waves 3+.
- **Harness-only deltas:** After a clean code round on head `R`, a delta `R..H`
  touching only `harness:` globs (base and `.github/harness-paths` unchanged,
  zero `ship:` paths) does not open a numbered round. Prove it with
  `python scripts/harness_delta_proof.py <R> <H> --base origin/main --repo .`
  (exit 0) and settle with one `### Harness delta check — <R>..<H>` at merge
  checking for gate weakening or release-trigger impact. If harness added lines
  exceed product added lines (`--split`), split the harness into its own PR.
- **Measure before capping:** Ground any new timeout, cap, or retry threshold in
  observed measurements, and pair every cache/reuse/skip optimization with a
  check proving its invariant.
- **Two-tier PR CI (`CI Gate` + `Merge gate (full suite)`):** Per-push PR runs
  execute fast Linux checks (`ci.yml`), skipping `e2e.yml` and path-gating
  `ios.yml`/`android.yml`. Once review is clean and `CI Gate` is green on the
  final head SHA, run `pnpm merge-gate <pr>` (`scripts/ci/merge-gate.ts`) to arm
  `ready-to-merge` and run `merge-gate.yml` before merging (re-run if you push
  again; see `docs/ci.md`).
- **Converge `main` once, at the merge gate:** Avoid mid-review merges/rebases
  of `main` unless the PR is DIRTY and blocked from running required checks.
- **Release by tag:** Cut a `vX.Y.Z` tag on `main` once a window's work lands —
  versions and asset names derive from the ref (`scripts/ci/version.ts`). Never
  edit `app.config.ts` version to release; only touch `release/build-number.txt`
  if the release floor check requires it.

## Dependencies

- **pnpm only.** Commit `pnpm-lock.yaml`; never run npm/Yarn or copy
  `node_modules`. Add dependencies only with justification recorded in the PR
  and an MIT-compatible licence.

## Secrets and personal data (public repository)

- Never commit tokens, passwords, API keys, keystores (`*.jks`, `*.keystore`),
  certificates (`*.p12`, `*.p8`), provisioning profiles, `.env` files, or real
  tunnel hostnames, account IDs, emails, or device names (use obvious
  placeholders like `0123456789abcdef0123456789abcdef-lop.example.com`).
- Never read `.env` files directly or print secrets into logs, snapshots,
  screenshots, or PR comments.

## Build host assumptions & native evidence budget

- **Do not assume local Xcode or Android SDK.** Native iOS/Android builds and
  native E2E run in CI; local iteration should work with Node.js + pnpm only.
  Never install simulators, emulators, SDKs, or JDKs as a script side effect.
- **Native evidence budget:** Cap retries at **3 failed/cancelled attempts or
  6 h** from first dispatch, whichever comes first (harness failures count). If
  spent, stop dispatching and escalate to the maintainer with concrete options
  (merge on unit/contract tests + manual TestFlight/device QA, split harness,
  drop row, or extend budget).

## Scratch files & captures

- Keep scratch scripts, logs, captures, and temp profiles **outside** the repo.
- For web captures, use the native `browser` tool or an installed Chrome
  (`--headless=new --use-mock-keychain --password-store=basic` + throwaway
  profile, viewport via CDP `Emulation.setDeviceMetricsOverride`). Never
  download a browser engine (`playwright install`, Chromium). Reap spawned
  processes by exact PID and delete temp profiles on exit.

## Native interaction design

For conversation, navigation, composer, or sheet changes, read
[`docs/design/native-interaction-guidelines.md`](docs/design/native-interaction-guidelines.md)
alongside the design kit.

## Internationalization: mandatory policy

**No new hardcoded user-facing copy ships, and no feature ships English-only in
shipped locales.** Read `SUPPORTED_LOCALES` and `NOT_YET_SHIPPED_LOCALES` in
[`src/i18n/locale.ts`](src/i18n/locale.ts); never hardcode JSX text, labels,
placeholders, titles, toasts, or dialogs — route through `t()` from `src/i18n`.

- **Single-pass translation for routine PRs:** For routine PR deltas (≤ ~30
  new/changed keys), translate all shipped target locales in **ONE**
  `i18n-translator` pass and verify all changed locales in **ONE** independent
  `i18n-auditor` pass rather than fanning out separate subagents per locale.
  Split per locale only for bulk migrations (> ~50 keys or onboarding a new
  language).
- **Gate (`npm run -s i18n:check`):** Runs `scripts/i18n/generate.ts --check`
  (catalogue projection, ICU parse, exact key parity across every locale with a
  directory) and `scripts/i18n/check-strings.ts` (shrink-only baseline in
  `scripts/i18n/strings-baseline.json` — cannot grow relative to PR base; every
  entry requires `owner` + `payoff`). Review bare string literals in plain `.ts`
  files / `Alert.alert` / object props by eye since `scan-strings.ts` only scans
  JSX text, listed attributes, and `*-copy.ts`.
- **Key layout:** `src/i18n/catalogues/<locale>/mobile.<area>.json` (+ sibling
  `.context.json`), keys `<namespace>.<name>` or `<namespace>.<group>.<name>`
  in `lower_snake_case` (enforced by `scripts/i18n/key-shape.ts`; `relay.*`
  mirrors core depth). Preserve placeholders and ICU plural/select arms exactly.
- **Fallback & scope:** Unshipped locales fall back to English source with
  English plural/format rules. Technical/model-facing prompts, commands, flags,
  and identifiers stay English; assistant replies follow user language by
  instruction, not catalogue. Full HOWTO: [`docs/i18n.md`](docs/i18n.md).

## Writing

- Comment the **why** (constraints, context, trade-offs), not the what.
- Keep docs public-safe (`~/` paths, dated links, no personal setup details) and
  use plain, direct, honest Local Operator voice.
