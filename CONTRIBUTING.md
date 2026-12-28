# Contributing to the Local Operator mobile app

Thank you for your interest in contributing! Bug reports, feature ideas, documentation fixes, design feedback, and code are all welcome. By participating in this project you agree to abide by its [Code of Conduct](CODE_OF_CONDUCT.md), and your contributions are licensed under its [MIT + No Capture License (MITNC-1.1)](LICENSE).

## Contributing with Local Operator (Recommended)

If you use Local Operator to build or review a change in this repository, pull the public **Local Operator Development** team from the Agent Hub:

```bash
lop teams pull local-operator-development
```

Then start a session with `/team local-operator-development <your task>` (or `lop exec --team local-operator-development "<your task>"`). The team includes the full contributor workflow — repo conventions, isolated worktrees, targeted checks, localization with independent i18n review, real-path QA evidence, light/dark visual checks, and focused 2-wave independent review.

## Project status

The iOS app is **approved and live on the App Store** (initial public release `v0.1.5`, with signed `v*` releases published to GitHub Releases, TestFlight, and submitted automatically for App Store review). Android / Google Play remains deferred while its testing track is parked. To run, test and look at the app, see [docs/development.md](docs/development.md) and the [README](README.md); the decisions behind the stack are in [`docs/adr/`](docs/adr/).

The most useful contributions right now are:

- **Feedback on the planned features and decisions** — open an issue or comment on the relevant pull request.
- **Corrections to the docs** — especially anything about the relay, tunnels, or store requirements that is wrong or out of date.

## How changes land

Every change reaches `main` through a pull request; nobody pushes to `main` directly.

1. **Fork** the repository (or create a branch if you have write access), and branch from the latest `main`.
2. **Make the change** and commit it using [Conventional Commits](https://www.conventionalcommits.org/) — for example `feat(sessions): show the active tool in the session list` or `docs(relay): describe the SSE reconnect rule`.
3. **Open a pull request** using the template. Describe what changed and why, and include real evidence that it works (see below).
4. **Review.** Every pull request gets a code review round, and a QA pass that exercises the change end to end. Changes someone can see — layout, colour, copy, motion — also get a design review round with screenshots. Findings are answered on the pull request, one remediation round at a time, until none blocking remain.
5. **Merge.** A maintainer merges once review and CI are clean.

### Evidence, not just green tests

A passing test suite shows the code does what the test expected; it does not show the feature works. In your pull request, include proof from running the real thing:

- **Behaviour changes** — the commands or steps you ran and what actually happened, including the error and edge cases (a wrong password, an expired session, a dropped connection).
- **Visual changes** — before and after screenshots, in light and dark themes, at a phone size. Where a screen has loading, empty, error, and populated states, show each one you touched.
- **If something cannot run locally** (for example a native build), say so, and point at the CI run that covers it.

### Versions and releases

Feature pull requests never change the app's version number — `app.config.ts` and `package.json` stay at `0.0.0`, and the git tag drives the version (`docs/ci.md`, "Versioning"). Once a release window's work is merged, a maintainer or releasing agent lands a `chore(release): prepare vX.Y.Z` pull request updating `release/build-number.txt` (when required by the floor check) and writing simplified, user-facing App Store "What's New" notes in `release/app-store-notes.md` following [`.github/APP_STORE_NOTES_TEMPLATE.md`](.github/APP_STORE_NOTES_TEMPLATE.md), then pushes the `vX.Y.Z` tag on `main`. Say in your pull request whether the change is user-visible so the release notes can summarize it clearly.

## Guidelines

- **Use pnpm** for JavaScript dependencies, and commit the lockfile it produces. Do not mix in npm or Yarn.
- **Never commit secrets or personal details.** No tokens, passwords, signing keys, keystores, provisioning profiles, `.env` files, or real tunnel hostnames. Use obviously fake values (for example `0123456789abcdef0123456789abcdef-lop.example.com`) in docs, tests, and fixtures.
- **Comment the why.** Explain the constraint, the context, or the decision behind non-obvious code — not what the line already says.
- **Keep changes focused.** One concern per pull request makes it faster to review and safer to revert.
- **Write for a public audience.** Docs use `~/` rather than absolute home-directory paths and leave out anything specific to one person's machine.

## Reporting bugs and requesting features

Use the [issue templates](https://github.com/damianvtran/local-operator-mobile/issues/new/choose):

- **Bug report** — what you did, what you expected, what happened, and your device, OS version, and app version. Redact tunnel hostnames, tokens, and passwords from anything you paste.
- **Feature request** — the problem you want solved and how you imagine it working.

Security problems are the exception: report them privately as described in [SECURITY.md](SECURITY.md), never in a public issue.

## Related projects

- [Local Operator](https://github.com/damianvtran/local-operator) — the agent runtime, including the `lop mobile` relay and `lop tunnel` connector this app talks to. Relay or tunnel bugs belong there.
- [Local Operator UI](https://github.com/damianvtran/local-operator-ui) — the desktop app.

## Questions

Open a [discussion or issue](https://github.com/damianvtran/local-operator-mobile/issues), or email [contact@local-operator.com](mailto:contact@local-operator.com).
