<!--
APP STORE "WHAT'S NEW" RELEASE NOTES TEMPLATE & SCHEMA

Used by the releasing AI agent or maintainer for every iOS release.
Copy the body below the closing comment into `release/app-store-notes.md`
(replacing all placeholders and deleting this HTML comment block) in the
release prep pull request alongside `release/build-number.txt`:

    chore(release): prepare vX.Y.Z (build N)

If App Store Connect ever configures additional localizations beyond the
current primary locale (`English (Canada)` / `en-CA`), add optional sibling
files named `release/app-store-notes.<locale>.md` (same `version:` in
frontmatter; same schema). Any locale without an override file receives the
default `release/app-store-notes.md` body.

ENFORCED AUTOMATICALLY BY `scripts/ci/app-store-notes.ts`
- On every PR (`ci.yml`): validates schema, length, and plain-text rules.
- On every `v*` tag (`release.yml`, before builds or GitHub Release) and every
  manual submission (`app-store-submit.yml`): also enforces that `version:`
  equals the release tag's `X.Y.Z` and that the rendered body differs from the
  previous release tag's `release/app-store-notes.md`.

Run locally before opening the release prep PR:
    pnpm release:notes:check
    node scripts/ci/app-store-notes.ts --check --tag vX.Y.Z

SCHEMA (strict)
1. YAML frontmatter fenced by `---` on lines 1 and 3 containing exactly:
       version: X.Y.Z
   (numeric semver matching the `vX.Y.Z` tag without the leading `v`).
2. One blank line, then ONE opening summary paragraph:
   - Plain prose, 1-2 short sentences (20-400 characters; for compact
     non-Latin scripts like `zh-CN`, minimum 20 UTF-8 bytes and 8 characters).
   - No leading bullet (`- `) or heading (`#`).
   - Apple collapses App Store "What's New" cards after roughly 3 lines behind
     "more", so lead with the single most useful change for everyday users.
3. One blank line, then 1 to 8 single-line bullets prefixed with `- `:
   - Each bullet 10-280 characters (minimum 10 UTF-8 bytes and 4 characters
     for compact non-Latin scripts; recommended shape: `Short label: plain
     description of what changed for the user.`).
   - No wrapped/indented continuation lines or nested lists.
4. Total rendered text (everything after the closing `---`, trimmed):
   - Hard cap: 4,000 characters (App Store Connect limit).
   - Target range: 250-900 characters for comfortable reading on iPhone.
   - Unix LF line endings, no control characters, no trailing spaces.

PLAIN-TEXT & USER-FACING COPY RULES (enforced)
- Hand-written for end users — NEVER copy `git log`, conventional-commit
  subjects, or GitHub's auto-generated `## What's Changed` verbatim.
- App Store Connect renders "What's New" as PLAIN TEXT, not Markdown. The
  validator rejects:
  - Markdown headings (`# ...`), bold/italic markers (`**`, `__`), inline
    backticks (`` ` ``), fenced code blocks (`` ``` ``), and Markdown links
    (`[text](url)`).
  - Raw PR numbers (`#123`), commit hashes in parentheses (`(abc1234)`),
    `github.com/.../(pull|commit|compare)/` URLs, and conventional-commit
    prefixes (`feat(scope):`, `fix:`, `perf:`, `chore:`, `ci:`, `refactor:`,
    `docs:`, `test:`, `build:`, `style:`, `revert:`).
  - Draft markers (`DRAFT`), HTML comments (`<!--`, `-->`), and placeholders
    (`<REPLACE...>`, `<TODO...>`, case-sensitive `TODO`, `TBD`, `XXX`, `[TODO]`,
    and case-insensitive `re-verify`).

AUTHORING GUIDELINE (editorial quality)
- Derive the window from the commits merged since the previous tag:
      git log --no-merges --oneline v<PREV>..origin/main
- Keep copy simple, direct, and honest (the Local Operator voice).
- Describe what users can see or do, not internal architecture (skip SSE query
  parameters, store/hook names, CI changes, tests, refactors, and release
  counter bumps).
- Group related fixes into one clear bullet rather than listing every PR.
- If a tag contains only internal reliability or maintenance changes, write an
  honest summary and bullet covering stability/reliability improvements without
  inventing new features.
- Never claim unshipped capabilities, and never include secrets, internal IDs,
  tunnel hostnames, emails, or personal filesystem paths.
- Guideline 2.3.1(a): if the release adds major new user-facing functionality
  or changes sign-in/review behavior, also update
  `store/ios/metadata/review_information/notes.txt` and sync it in App Store
  Connect before tagging (CI deliberately leaves App Review credentials and
  notes untouched on routine releases).
-->
---
version: X.Y.Z
---

<One or two plain-English sentences summarizing the main improvement in this release.>

- <Short feature or fix label>: <What users can now do or what was fixed, in plain language.>
- <Short feature or fix label>: <Next user-facing improvement or bug fix.>
