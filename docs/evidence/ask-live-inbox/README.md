# Live inbox and the header bell: rendered evidence

**Web render of the real components, not the iOS simulator or a device.** Both builds are
`expo export --clear --platform web` exports driven with the harness `browser` tool; frames are
334 px wide crops of the 390 x 844 phone area (scaled 0.853), light theme only, the same method as
[`../ask-answer-states/README.md`](../ask-answer-states/README.md). The relay is a throwaway
same-origin fake relay kept out of the repo (the #535 one, plus: `GET /api/notifications` derives
"Waiting on you" from the fake's open asks, and the list frame's `notifications` block stays at
zero, as the real relay's does between scan ticks). Synthetic ids only (`a-3f07`, `a-9a2c`,
`a-5e11`; conversations `6714def86197`, `9309a6d5e788`).

- **BEFORE** = `origin/main` at `d7eb21c1` (PR #535). **AFTER** = this branch.
- Every pair is BEFORE (left) | AFTER (right).

| Pair | What it shows |
| --- | --- |
| `01-inbox-third-ask-arrives` | The inbox is open with two asks under "Waiting on you". A third ask is raised through the fake relay's control endpoint, so it arrives through the real list stream. BEFORE still says "2" and shows two rows until the reader pulls or leaves and returns. AFTER says "3" and draws the new row by itself. |
| `02-home-bell-two-asks-waiting` | Two asks wait; the relay's inbox block still says nothing (it is re-sent only on its next scan tick). BEFORE: the bell is the plain bell, and its accessible name (read from the page's accessibility tree) is "Notifications, 0 unread". AFTER: the bell-with-dot, and its accessible name is "Notifications, 2 items waiting". |

## What the bell is

The home header HAS a bell, but by earlier design (`header-fit.test.ts`: "retains unread state in a
bell glyph, never a detached count pill") it signals with SHAPE, a bell-with-dot, and carries the
number only in its accessible name; the visible numeral lives on the rail's Inbox row. This PR keeps that
and makes the number live and correct; it does not add a numeral to the bell.

## DRIVEN vs READ

**DRIVEN** (real page, fake relay): 01 (the third ask raised after the inbox had loaded; fake relay
control log), 02 (the accessible names read from the live page's accessibility tree).

**READ** (unit and render tests, not framed): the connection pill ("Not live - updated {ago} - Tap to
refresh", "Reconnecting…"), the 6 s grace, the polite live region and the single announcement per kind,
the 30 s stall refresh and "no refresh loop", the AskBar staying visible and marked "may be out of date"
through a reconnect, the same-count rule across bar, chip, bell and inbox, the rail's Inbox row number.

## Not verified

- **The pill and the bar's "may be out of date" mark are not framed.** The harness tab is a background
  tab, where the web `AppState` is not `active` (the arrival banner does not fire there either), and
  the app judges the pill only while foregrounded (that is the spec). I was not allowed to foreground
  the tab, so a stalled or dropped list stream shows no pill in this harness. Unit and render tests
  cover it; it needs a foreground run (a device or a foregrounded tab).
- No iOS or Android frame, no dark theme, no 200 % text (the harness has no text-size control).
- The i18n catalogues for the four new `mobile.asks.pill.*` keys and `mobile.chrome.destination.bell_count`
  exist in English only on this branch; the translator pass follows.
