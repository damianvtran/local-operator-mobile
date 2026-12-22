# Team Bridge on mobile

Team Bridge is a hub-backed messaging surface, separate from the sessions on a
computer. A phone signed in to Radient reads `/v1/messaging/*` directly from
`https://api.radienthq.com`, using the existing `lop` OAuth access token. Picking
a computer, minting a tunnel session and keeping a laptop awake are **not**
prerequisites. The computer relay and its completion-notification contract do not
change.

## Admission and navigation

Team Bridge is available from the conversations drawer, the computer picker and
the welcome screen. The entry opens a gate until `/v1/messaging/status` answers.
The admission order mirrors the desktop's `teamBridgeEligibility`: signed out,
unsupported contract version, unavailable service, then missing organization
entitlement. Only an eligible Radient organization opens the messaging chrome.
Organizations with retained endpoints can appear read-only beside eligible ones.

A person row is that person's DM. Opening a row sends no create request; the
first nonempty message creates the DM and then sends. The composer retains the
created conversation id after a failed send and retains the same `client_ref`
when retrying the same text. Lost responses therefore do not produce duplicate
DMs or duplicate messages. Chiefs of staff use the directory's current agent
name and endpoint rather than a hardcoded agent identity.

The wire schemas are independent of the relay's generated contract. Optional
built-in, directory-agent, thread and reaction fields are additive; older hubs
remain readable. The fixtures follow the response structs in agent-server
`internal/responses/bridge.go` and `bridge_conversation.go` at `321a7be` (read
2026-10-21); built-in channels and directory agents are explicitly optional.

## Plan guidance and store policy

The plan gate names the Radient Team plan and explains channels, DMs, chiefs of
staff and notifications. It **does not create a checkout**.

Native iOS **and Android** show neutral text: “Manage your plan in the Radient
console.” They do not expose a purchase link. The publishing policies already
recorded in [Apple §3.6](publishing/apple-app-store.md) and
[Google Play §7](publishing/google-play.md) choose a free companion-app posture
without purchase steering. A web build can offer “Upgrade to Team”, opening the
console's existing `/dashboard/team` page (TeamPlanCard → UpgradeTeamDialog).
Changing the native posture requires an explicit store-policy decision, not a
new in-app billing flow. No store submission or listing work accompanies this
feature.

## Push contract (additive to ADR 0006 §3.2)

The legacy `completion`, `attention` and `digest` types remain computer-bound.
Team Bridge adds `type: "team_bridge_message"`, version `v: 1`, with:

```json
{
  "v": 1,
  "type": "team_bridge_message",
  "tenant_id": "ten_example",
  "conversation_id": "bcv_example",
  "message_id": "bcm_example",
  "seq": 7
}
```

It deliberately has **no `computer` or relay `conversation` handle**. A tap opens
`/team-bridge/<tenant_id>/<conversation_id>`, retaining the destination while
Radient authentication restores. It never waits for a relay. Unknown versions,
unsafe path segments and malformed destinations are ignored.

The hub supplies the OS alert: title = sender, subtitle = channel/group/DM plus
organization, body = short plain-text preview. This is a new privacy boundary:
**APNs/FCM receive that preview**, unlike ADR 0006's content-free computer
completion alerts. The hub's durable outbox holds identifiers only. Message
bodies, device tokens and provider response bodies must not appear in logs.
The icon badge remains app-managed; pushes never set `aps.badge`. Its one writer is `src/notifications/app-badge.ts`, which shows the hub's account unread total (`src/team-bridge/badge.ts`).

For expo-notifications 57 the APNs data object goes under top-level `body` (not
`data`); Android uses a data-only FCM v1 message whose `body` value is the JSON
string above. All FCM data values are strings. The native package's
`NotificationRecords.swift` and `NotificationSerializer.java` map both into
`notification.request.content.data`.

The device registers directly with the hub on launch/foreground when Radient is
signed in and OS permission is already granted. The permission prompt stays an
explicit Settings action, never a mount effect. Sign-out attempts deregistration
before the OAuth grant is retired. Device PUT and DELETE requests carry a
**persisted monotonic `generation`** (DELETE uses a query parameter). The hub
retains a revocation/incarnation fence: an older authenticated PUT cannot
recreate a row after a newer DELETE, even when the original HTTP outcome was
unknown. The phone also serializes admitted registration before removal, pins
cleanup to its original account, and refuses mutations when incarnation storage
fails. Cleanup has a 35-second ceiling (up to two 15-second hub requests); a
network failure is still best effort and must not be described as guaranteed
provider revocation. Token rotation re-registers through the same queue.

Pushes for the currently watched, focused,
active thread are quiet; other Team Bridge messages may show a foreground
banner. Non-Team-Bridge pushes retain expo's previous no-handler behaviour.

### Release dependencies

The companion agent-server push PR supplies device registration, the
transactional outbox and provider fan-out. That worker remains dark unless the
existing Team Bridge gate **and** provider credentials permit delivery. Native
push additionally needs an appropriately signed iOS build / Android Firebase
build configuration and registered device. No feature flag, organization
membership, consent receipt, deployment or credential was changed by this PR.

## Image attachments

Images require an enabled `status.attachments` capability; older hubs stay
text-only and text-only sends omit `attachment_ids`. The advertised image count
is clamped to four. General-file support is separate and not implemented here.
System photo selection and clipboard paste feed `expo-image-manipulator`: every
source is re-encoded to PNG/JPEG without metadata, within a 1024 px long edge and
1 MiB. This dependency establishes the privacy/size boundary, not just previews.
Picker and converted cache files are released after preparation. Chips retain
text, retry only retryable failures, and release abandoned staged uploads.
Image-only sends have an empty body; retry identity includes text and image IDs.

Uploads, deletes and message-bound reads use the same tenant-scoped bearer client
as messaging. Reads share main's hardened avatar reader: a full headers+body
deadline, cancellation, and a 5 MiB protocol cap for other clients' larger images.
Message-image MIME and magic bytes must agree. Non-streaming native fetch can
only reject Content-Length early or check a completed buffer; a settled timeout
is not proof the native networking stack stopped allocating. Rendered images
use memory `data:` URIs with `cachePolicy="none"`; retirement clears the cache
and invalidates pending reads. Unknown/expired descriptors never fetch.

**Contract, not deployment evidence:** agent-server #169/#170 closed unmerged;
image support moved to merged #213 (`7f6f56e7`, 2026-10-25). Server main read on
2026-11-09 at `290286228d` exposes JWT-protected conversation upload/delete and
message-bound byte routes. Multi-org requests require `tenant_id`; the default
mode is image. Capability appears only when the deployment wires the service
for an eligible scope. Merged code does not prove deployed/enabled status; local
evidence here uses the supported fixture, never a production enrollment.

## Radient Vault references

A message can carry `vault_items`: up to ten `{kind: "vault_item", vault_id,
item_id}` rows, projected by the hub on every human read (agent-server
`internal/responses/bridge_conversation.go`, read 2026-12-22). The phone draws a
chip per row and never looks for ids in a message's text. An id that does not
match the closed `vlt_`/`vit_` shapes is dropped; its message is kept.

- **Metadata** comes from `GET /v1/vaults/{vault}/items/{item}/status` with the
  same Radient bearer. The server decides what this person may know. The Vault
  routes answer the bare object, without messaging's `{msg, result}` envelope.
  Name, type, expiry and card status survive the parse; anything else is dropped.
  There is no reveal route in this app: "Open in Radient Console" is the way to a
  value.
- **One read, no polling.** A chip reads once and keeps the answer, or the
  failure, in memory for that signed-in account; scrolling never repeats it.
  Opening the details sheet reads once more.
- **One organization only.** In an external channel, or beside a sender from
  another organization, nothing is looked up and the row says the item is no
  longer available (the desktop's rule). Until the conversation has loaded the
  chip is generic and inert.
- **Store policy.** An ended trial (`paused`) and a lapsed plan (`frozen`) are
  stated without a link on iOS and Android, because the Console page for either
  offers to buy or restore a plan (see above).

## People: photos and profile cards

Display only. The directory (`GET /v1/messaging/directory`) carries each
member's `profile` and a relative, hash-pinned `avatar_url`
(agent-server `docs/ACCOUNT-PROFILE.md`). Both are optional, so an older hub
parses unchanged and the rows keep their initials. Conversation participants
do not carry them; the directory is the one source.

- **Photos** are read with the Radient bearer from
  `GET /v1/accounts/{id}/avatar?v=<hash>&size=64|256` (`client.avatarBytes`)
  and shown from an in-memory `data:` URI. A provider URL is never requested.
  Rows read 64 px; the card reads 256 px. A 404, a network failure or bytes
  that do not decode leave the initials in place, and a failure is remembered
  so a list never re-requests it per render (`src/team-bridge/avatars.ts`).
- **The cache** is in memory, keyed by account + hash + size, bounded in
  entries and bytes, and owned by the provider's account-scoped value: an account
  change or sign-out drops it and retires reads still in flight.
- **The profile card** opens from a person's photo, or from a message author's
  photo or name. It shows the photo, the hub-resolved name, a Person or Agent
  badge (an agent reads "Aida (Ben)" and names its owner), title, description
  and the person's local time when their timezone is known and valid. Its
  Message action uses the existing DM navigation: an existing DM opens,
  otherwise a draft opens and the DM is created on first send.
- **Pronouns are not shown.** The hub sends them; the app deliberately strips
  the field at parse time so no screen can render it.

## Verification and evidence limits

The implementation has Node unit tests for schemas/client refusal paths,
eligibility, sections/DM identity, day dividers/runs, paging, account-epoch
isolation, refresh retirement, optimistic read reconciliation, first-send
idempotency, payload parsing and foreground policy. Run the affected set:

```sh
node_modules/.bin/vitest run src/team-bridge \
  src/features/team-bridge src/features/auth/radient-access.test.ts
node_modules/.bin/tsc --noEmit
node_modules/.bin/tsc --noEmit -p tsconfig.tools.json
```

A deliberately opted-in **web-only** fixture export can exercise the real UI and
HTTP client without any real credentials:

```sh
EXPO_PUBLIC_TEAM_BRIDGE_FIXTURES=1 CI=1 node_modules/.bin/expo export \
  --platform web --output-dir <session-scratch>/web-export
node tools/mock-team-bridge.ts <session-scratch>/web-export 18743
```

Use the harness browser tool at
`http://127.0.0.1:18743/__phone?case=populated&theme=light`; `theme=dark` selects
dark. Cases: `signed_out`, `update_required`, `unavailable`, `plan_required`,
`empty`, `loading`, `error`, `populated`; add `thread=1` for history. Image
attachments have their own opt-in cases, so the cases above keep a hub with no
`status.attachments` block (and no attach affordance):

| Case (`case=` / `tb-fixture=`) | What the mock hub does | State it reaches |
|---|---|---|
| `attachments` | capability on; uploads stage, sends bind, bytes serve | Add image sheet, ready chips; with `thread=1` a 1-image, a 4-image, an image-only, an expired and an unavailable (unknown state) message |
| `attachments_uploading` | lifecycle-owned, cancellable loading delay | chips stay "uploading" |
| `attachments_upload_failed` | uploads answer 503 | failed chip with Retry |
| `attachments_upload_refused` | uploads answer 415 | final failed chip, no Retry |
| `attachments_send_expired` | a send with images answers 404 `attachment_not_found` | chips turn expired, send error names it |
| `attachments_fetch_error` | byte reads answer 500 | "This image did not load." + Retry in each bubble |
| `attachments_quota` | uploads answer 409 `attachment_quota_exceeded` | final failed chip naming the 8-image limit |
| `threads` | message 3 of every conversation roots a reply thread (an agent and a teammate replied; two replies unread); replies, thread reads and thread replies answer like the hub's routes | the root row's reply count, repliers and unread badge; with the row tapped, the thread screen; back on the timeline, the badge cleared |
| `integration_history` | a Datadog-authored scraper alert shares a history page with people and agents, and roots a reply thread | `#alerts-scrapers` with an inert app author; tap the reply count to open the alert thread |
| `reactions_details` | message 3 has a reply rollup and 14 emoji summaries; 👍 has count 8, `reacted_by_me=true`, and sample labels Ada/Ben/Cy (not the viewer); 🎉 has count 4 and no labels | hold a pill to inspect the sampled summary, expand/collapse three measured lines, inspect the served last-reply time; combine with `tb-locale=ur` / `tb-scale=200` for direction and type-size coverage |

With `case=attachments&thread=1`, message `bcm_8` is the 2×2 grid. Add
`viewer=bcm_8:1` to `/__phone` (it becomes `tb-viewer=` on the app URL) to
open the full-screen viewer on page 2 of 4; `viewer=bcm_7:0` opens a single
image. That seam exists only in a fixture web build on loopback.

Chips need a real image: on the web build "Add image" → "Photo Library" opens
the browser's file chooser (any PNG/JPEG), and "Paste image" reads the
clipboard. The bundled fixture images are generated in memory by the mock. The
iframe is a real CSS-pixel viewport (default 390×844, widths 320–768 available),
scaled only for display in the capture host. The
fixture path is compiled out unless explicitly enabled, refuses non-loopback
origins and never reads the real OAuth accessor. Stop the owned server and close
the owned browser tab after captures.

**Not native evidence:** this host has Xcode Command Line Tools only;
`xcrun simctl list devices available` fails because `simctl` is unavailable, and
there is no Android SDK/emulator. Installing SDKs is forbidden as a side effect
by AGENTS.md. Therefore no local simulator screenshot, keyboard-on-device proof
or received APNs/FCM push is claimed. The normal PR workflows build native
artifacts; their actual result must be read before any native claim. Browser
fixtures cannot prove receipt from a push provider. A real-device push check
remains a release dependency until signing/Firebase/provider credentials are
provisioned and delivery is observed.
