# Vault references on mobile: browser evidence

Captured 2026-12-22 in the Local Operator browser at 390x844 (320x844 for the
200% frame), from CI's `team-bridge-qa-web-export` artifact of `a982a96c`,
served by `tools/mock-team-bridge.ts`. Every id, name and person is synthetic.
No request reached a real hub, Vault or Console. These are web frames, not
native screenshots.

The browser tab was in the background, where the app holds its reads, so the
served copy of `index.html` reported the page as visible. Nothing else changed.

| Frame | Fixture | Shows |
|---|---|---|
| [chips](chips-light-dark-external.png) | `vault` light and dark, `vault_external` | Named, unnamed, long, expired, no access, failed read, gone; no metadata in an external channel |
| [sheet](sheet-light-available-dark-expired.png) | `vault` | Details for an available and an expired item |
| [Urdu](urdu-chips-and-sheets.png) | `vault&locale=ur`, light and dark | Right-to-left chips; the sheet of an unnamed and of a named item |
| [Large text](chips-320-at-200.png) | `vault&width=320&scale=200` | Wrapping at 200% |

The Urdu frames were retaken after review round 1, from the same artifact of CI
run 51148203868. The product files have not changed since that run. The other
frames are from `a982a96c`; later changes leave left-to-right pages as they were.

Metadata requests counted by the fixture (`/__stats`): external thread 0; a
thread with seven items 7; 20 s idle 0; opening one sheet 1.

Reproduce: export the web target with `EXPO_PUBLIC_TEAM_BRIDGE_FIXTURES=1`, run
`node tools/mock-team-bridge.ts <export-dir> <port>` and open
`/__phone?thread=1&case=vault&theme=light`.
