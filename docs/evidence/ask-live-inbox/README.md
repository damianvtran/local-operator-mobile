# Live inbox and the header bell: rendered evidence

**Web render of the real components, not the iOS simulator or a device.** Both builds are
`expo export --clear --platform web` exports driven with the harness `browser` tool; frames are
334 px wide crops of the 390 x 844 phone area (scaled 0.853), light theme only, the same method as
[`../ask-answer-states/README.md`](../ask-answer-states/README.md). The relay is a throwaway
same-origin fake relay kept out of the repo (the #535 one, plus: `listdown` (the list stream refused with a status), `asksdown`, `GET /api/notifications` deriving
"Waiting on you" from the fake's open asks, and the list frame's `notifications` block stays at
zero, as the real relay's does between scan ticks). Synthetic ids only (`a-3f07`, `a-9a2c`,
`a-5e11`; conversations `6714def86197`, `9309a6d5e788`).

- **BEFORE** = `origin/main` at `d7eb21c1` (PR #535). **AFTER** = this branch at the commit that carries the code (`6ea2f2c4`; frames 01 and 02 are from the first build `7f5f192d`, whose bell and inbox code is unchanged since).
- Every pair is BEFORE (left) | AFTER (right).

| Pair | What it shows |
| --- | --- |
| `01-inbox-third-ask-arrives` | The inbox is open with two asks under "Waiting on you". A third ask is raised through the fake relay's control endpoint, so it arrives through the real list stream. BEFORE still says "2" and shows two rows until the reader pulls or leaves and returns. AFTER says "3" and draws the new row by itself. |
| `02-home-bell-two-asks-waiting` | Two asks wait; the relay's inbox block still says nothing (it is re-sent only on its next scan tick). BEFORE: the bell is the plain bell, and its accessible name (read from the page's accessibility tree) is "Notifications, 0 unread". AFTER: the bell-with-dot, and its accessible name is "Notifications, 2 items waiting". |

| `03-pill-not-live` | The list stream refused (403) for about 3 min while the conversation, with one waiting ask, stays open. BEFORE: nothing says the app is not live (the bar is unmarked). AFTER: "Not live — updated 3 min ago · Tap to refresh" under the header, and the bar says "may be out of date". The existing connection banner ("Something went wrong. Try again.") shows too; the two are not de-duplicated (a product question in the PR). |
| `04-pill-reconnecting-bar-may-be-out-of-date` | The list stream answers 503 and retries. BEFORE: unmarked. AFTER: "Reconnecting…" and the bar marked "may be out of date" (the mark waited the 6 s grace). |
| `after-only/05-pill-not-live-dark-200` | The same not-live pill in Dark with Text size 200 %: the pill wraps to two lines (still one control, at least 44 pt), the bar's "may be out of date" wraps too. |
| `after-only/06-recovered-pill-gone-dark` | After the stream came back (503 lifted, the app's own retry): the pill is gone and the bar carries no mark. Dark, 100 %. |

## What the bell is

The home header HAS a bell, but by earlier design (`header-fit.test.ts`: "retains unread state in a
bell glyph, never a detached count pill") it signals with SHAPE, a bell-with-dot, and carries the
number only in its accessible name; the visible numeral lives on the rail's Inbox row. This PR keeps that
and makes the number live and correct; it does not add a numeral to the bell.

## DRIVEN vs READ

**DRIVEN** (real page, fake relay): 01 (the third ask raised after the inbox had loaded), 02 (the
accessible names read from the page's accessibility tree), 03, 04, 05, 06 (the list stream refused or
lifted through the control endpoint; the pill's text and its accessible name "Not live. Tap to refresh."
were also read from the accessibility tree; 05 was set in-app: Settings, Dark, Text size 200 %, then back
to the conversation through the drawer, because a reload resets the 200 % setting).

**Harness spoof, disclosed:** the harness tab is a background tab, where `react-native-web`'s `AppState`
(read live from `document.visibilityState`) says "background", and the app judges the pill only in
the foreground. The throwaway fake relay injects a script into the served `index.html` that reports
`visibilityState` as `visible`. The app and its code are unchanged; this is the only change to the page.

**READ** (unit and render tests, not framed): the 30 s stall refresh and its timing (mounted host test with
fake timers: one read at 30 s, not every tick, once per window under failure, none when backgrounded, the
clock stops on unmount), a stalled-but-connected stream clearing when a read lands (the harness's list
stream is refreshed by another path in the app, so a pure stall could not be produced), the busy and pressed
states of a tap, the polite live region and one announcement per kind, the same-count rule across bar, chip,
bell and inbox, the rail's Inbox row number.

**Not driven:** the pill after a *tap* (the read returns in milliseconds, so "Reading questions…" is not
catchable in a frame; it is a render test). A tap while the stream is refused leaves the pill up, by the rule:
only a recovered stream or a landed read on a stalled one clears it.

## Not verified

- No iOS or Android frame; no 200 % light or 100 % dark pill beyond 05 and 06; no tablet or short-landscape frame.
- A real relay was not used; the fake's wire fields are inferred (as in the earlier evidence READMEs).
- The i18n catalogues are translated (the translator's `9c4c443f`); the frames are English.
