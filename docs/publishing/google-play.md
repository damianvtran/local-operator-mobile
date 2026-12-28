# Publishing on Google Play

Every requirement Google places on this app before it can ship on Google Play,
as of **2026-09-29**, with the rule that decides each one and the date it took
effect.

Google's policies are split across two surfaces that are easy to confuse: the
**Developer Program Policy** (what the app may do) and **Play Console** (the
forms and declarations you fill in). Both are cited below. Anything not sourced
from a Google page is marked as an inference or an open question.

---

## 1. Developer account

| Account type | What it needs | Notes |
| --- | --- | --- |
| **Personal** | Developer name, legal name, legal address, contact email and phone (both verified by one-time password and must stay operational), developer email | Created **after 2023-11-13** ⇒ the closed-testing gate in § 2 applies |
| **Organization** | The above, plus a **D-U-N-S number**, organization name/address/phone/website, contact name, and a developer phone shown publicly | The D-U-N-S number is free from Dun & Bradstreet but "this process can take up to 30 days", and you cannot create the account without one |

<https://support.google.com/googleplay/android-developer/answer/13628312>
(read 2026-09-29).

Google displays the legal name, legal address, developer email and (for
organizations) the developer phone number on Play. For a personal account that
monetizes, the full address is shown too.

**Decision for this app:** a **personal** account is the wrong choice twice
over — it triggers the 12-testers-for-14-days gate in § 2, and it publishes a
home address on a store listing for a public source-available product. Use an
**organization** account under Radient Inc. and start the D-U-N-S lookup now; it
is the longest lead time in this document and it is shared with the Apple
enrollment in `docs/publishing/apple-app-store.md` § 1.

---

## 2. The closed-testing gate (personal accounts created after 2023-11-13)

The single most schedule-bending rule on Play:

> "Developers with personal accounts created after November 13, 2023, must run a
> closed test for their app with a minimum of 12 testers who have been opted in
> continuously for at least 14 days. When you meet these criteria, you can apply
> for production access on the Dashboard in Play Console."

<https://support.google.com/googleplay/android-developer/answer/14151465>
(read 2026-09-29).

Consequences worth stating plainly:

- **Production access is gated, not automatic.** Uploading a build does not make
  it shippable; a closed test has to run first, and the clock only starts once
  **12 distinct testers** are opted in — not 12 installs, and not 12 accounts
  that opted in on different days.
- The 14 days must be **continuous**. A tester who leaves resets that tester.
- Internal testing has **no** such requirement (up to 100 testers, available
  before app setup is complete) — but internal testing does **not** count toward
  the gate.
- Open testing becomes available only after production access, so it cannot be
  used to satisfy the gate either.
- The pre-launch report (§ 8) and the Data safety form (§ 5) can be done during
  the closed test; do not serialise them after it.

**Organization accounts are not subject to this gate.** That is the second
reason for the decision in § 1. If the account ends up personal anyway, the
closed test is a **14-day critical path** that should start the day the first
installable build exists, and recruiting 12 testers is a task in the checklist,
not an afterthought.

---

## 3. Distribution format, signing, and package names

| Item | Rule | Source |
| --- | --- | --- |
| Format | **Android App Bundle (`.aab`)** for Play; Play generates and signs the optimized APKs | <https://support.google.com/googleplay/android-developer/answer/9842756> (read 2026-09-29) |
| Upload key | You sign the bundle with an upload key — "must be an RSA key of 2048 bits or more", stored in a Java keystore (`.jks`/`.keystore`) | same |
| App signing key | Held by Google (RSA 4096-bit if Google-generated; a custom key must be ≥ 2048-bit) and used to sign what users receive | same |
| Key reset | Google "can reset this key for you" if the **upload** key is lost or compromised; if you manage the **app signing** key yourself without Play App Signing, it cannot be reset | same |
| Quantum-ready signing | Available: hybrid classical RSA 4096-bit + post-quantum ML-DSA-65 | same |

**Consequences for CI.** The upload key and its passwords are CI secrets, never
committed (`AGENTS.md` forbids keystores and `.env` files in this repository).
Because Google holds the app signing key, a lost upload key is recoverable and a
lost self-managed signing key is not — so use Play App Signing rather than
bringing your own app signing key.

**Package name.** Register it in Play Console **before** the first upload,
because the Android developer-verification rules in § 4 allocate a contested
package name by signing key and install history.

---

## 4. Android developer verification — the 2026 rule that changes sideloading

This is new, it is live, and it affects the GitHub-Releases and F-Droid channels
in `docs/publishing/other-channels.md`, not just Play.

- Android "requires all apps to be registered by verified developers for users to
  install them on certified Android devices"
  (<https://developer.android.com/developer-verification/guides>, read 2026-09-29).
- **Next milestone: 2026-09-30** — protections begin for users installing apps
  from participating stores (**Google Play, HONOR App Market, OPPO App Market,
  Galaxy Store, Palm Store, V-Appstore, GetApps**) in **Brazil, Indonesia,
  Singapore and Thailand**, on certified devices running Android 7+
  (<https://developer.android.com/developer-verification>, read 2026-09-29).
- **2027:** expansion "globally to all apps on certified devices".
- If you do not verify and register by the deadline, "your apps will be blocked
  from being installed by users on certified Android devices in applicable
  regions" (<https://developer.android.com/developer-verification/guides/faq>).
- **Play Console is the single pane for this**: developers with a Play account
  "can use it as the single place to manage all their verification requirements,
  including for their apps distributed outside of Play". **Play App Signing
  registers apps automatically** — "If you use Play App Signing, we have the
  necessary information to securely identify your ownership"
  (<https://developer.android.com/developer-verification/guides/faq>).
- Registration is by **package name + SHA-256 certificate fingerprint**; a
  contested name is awarded by majority of known installs, then to any key with
  50+ installs, then first-come first-served
  (<https://developer.android.com/developer-verification/guides/android-developer-console>,
  read 2026-09-29).
- APIs exist to do registration in CI: the **Android Developer ID Status API**
  (check whether a package name is taken) and the **Android Developer Console
  API** (register and manage package names and keys), both supporting OAuth
  delegation.
- **ADB installs are exempt** — "you are free to install apps without
  verification with ADB" — and there is an **advanced flow** for power users:
  enable developer mode, confirm you are not being coached, restart and
  reauthenticate, wait one day, then confirm with biometrics/PIN, after which
  installs work for 7 days or indefinitely with an "unverified developer"
  warning (<https://android-developers.googleblog.com/2026/06/android-developer-verification.html>,
  read 2026-09-29).
- **Limited distribution accounts** exist for students, teachers and hobbyists:
  up to **20 devices**, no government ID, no fee, launching in 2026.

**What this means for this project**, concretely:

1. An **APK on GitHub Releases stops being installable by ordinary users** in
   the four named regions from 2026-09-30, and globally in 2027, unless the
   package is registered to a verified developer. The Obtainium/APK channel in
   `docs/publishing/other-channels.md` is therefore **not** a way to avoid
   verification — it is a way to distribute a *verified* package without Play's
   review.
2. Fixing it is cheap for us: ship through Play with Play App Signing and the
   package is registered for free, including for the Releases APK, because
   registration is per package name and key rather than per distribution
   channel.
3. Never generate a *second* signing key for the Releases APK. Two keys for one
   package name invites exactly the "sizeable cluster" arbitration in the console
   guide, and the key that loses has to rename the package.

---

## 5. Data safety and account deletion

### 5.1 The form

- **All developers** must complete the Data safety form, including apps that
  collect nothing: "Even developers with apps that do not collect any user data
  must complete this form and provide a link to their privacy policy"
  (<https://support.google.com/googleplay/android-developer/answer/10787469>,
  read 2026-09-29).
- Apps active **only** on internal testing are exempt from the form; an app is
  not exempt merely because it is in closed testing.
- Key definitions, quoted: **"Collect" means transmitting data from your app off
  a user's device**, and it explicitly includes data sent "by libraries and/or
  SDKs used in your app, irrespective of whether data is transmitted to you or a
  third-party server". **Ephemeral** processing "needs to be included in your
  form response, but … will not be disclosed in your app's Data safety section"
  when the data is only held in memory for as long as the request needs it.
  **"Sharing"** is transfer to a third party, including off-device server-to-server
  transfers, on-device transfer to another app, and transfers via an SDK — with
  stated carve-outs for **service providers**, legal obligations, user-initiated
  transfers with prominent disclosure and consent, and fully anonymized data.
- Required disclosures include whether data is **encrypted in transit** and
  whether users can **request deletion**.

**For this app, audio:** declare one data type, **Audio files › Voice or sound
recordings**: collected, **optional** ("Users can choose whether this data is
collected"), purpose **App functionality** (type and answer names from the help
page above, re-read 2026-12-16). The one entry covers both microphone uses,
dictation and the optional Voice Lock phone sample. The app itself uploads
either recording only to the user's own computer, and that computer sends it on.

- **Dictation.** A clip is recorded at the mic press and uploaded to the user's
  own computer, which sends it to the cloud speech-to-text service it is set up
  with: Radient when it is signed in to Radient (always when Voice Lock is set to
  "My voice only"), otherwise ElevenLabs or OpenAI with the user's own stored
  key. The text comes back and the app deletes its clip.
- **Voice Lock phone sample.** Only when the user chooses "Add this phone's mic"
  for a Voice Lock profile they already created on desktop. Each take is one
  recording of at most 10 seconds, and a profile holds up to 8 samples. Each
  recording goes through the user's own computer to Radient. Radient processes
  it in memory and keeps no recording; only an encrypted voiceprint is stored in
  the user's Voice Lock profile, and it is removed after 18 months of inactivity
  or when the user deletes the profile or the account.

The "shared" answer is left open here: the transfer of dictation audio from
Radient to its transcription processor (ElevenLabs) must be checked against
Play's service-provider exemption before the Play form is filled in. Nothing
beyond this audio entry is declared for Voice Lock (operator decision,
2026-12-16; `apple-app-store.md` § 4.1 records the matching label). These are the
intended answers; no Play Console submission was made with this change.

### 5.2 Account deletion (the requirement that needs another repository)

> "If your app allows users to create an account from within your app, our User
> data policy requires that it must also allow users to request for their account
> to be deleted."

Play is *more* specific than Apple here: as well as an **in-app path**, the
developer must provide a **web link** where deletion can be requested without
returning to the app — "your web resource should give users a way to request that
their data be deleted without sending the user back to the app and requiring them
to re-download it to submit their request"
(<https://support.google.com/googleplay/android-developer/answer/13327111>,
read 2026-09-29). The link must be functional and in scope, the deletion must also
cover user data, and data passed to service providers must be deleted by asking
them to delete it.

Apps that offer account creation "in any part of the app experience" must offer
deletion "even if some features can be accessed without an account".

**This is the same finding as `docs/publishing/apple-app-store.md` § 3.5, and it
is worse here:** Apple accepts a link to a web page for the in-app path, but Play
requires the web resource *in addition* to the in-app path, and this app's
sign-in flow can create a Radient account (the Radient console's `user-console/src/app/signup/page.tsx`).
There is no delete-account UI or API in the console or the agent-server today
(read 2026-09-29). **Both stores are blocked on one Radient-side change.**

Note the difference in blast radius: the app itself is usable with **no Radient
account at all** (a non-Radient tunnel or custom URL plus the relay password).
That reduces the *severity* — a user can use the product without an account — but
it does not remove the requirement, because account creation is still offered.

---

## 6. Permissions and sensitive access

| Area | Rule | Source |
| --- | --- | --- |
| **Photos & video** | Apps targeting Android 13+ "may only request the `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO` permissions if system pickers (like the Android Photo Picker) are not sufficient for your app to provide core functionality". Full compliance was mandatory from **2025-05-28**; non-compliant apps are subject to removal | <https://support.google.com/googleplay/android-developer/answer/14115180> (read 2026-09-29) |
| Photo picker | The Android Photo Picker is the sanctioned route; custom pickers "are not automatically qualified" and need a declaration | same |
| **Local network** | Android 16: opt-in via the `NEARBY_WIFI_DEVICES` permission. **Android 17 (targetSdk 37): mandatory** — local network is blocked by default for apps that update their target SDK, under the renamed `ACCESS_LOCAL_NETWORK` runtime permission; apps below targetSdk 37 ("legacy apps") keep an implicit grant, and Google's guidance is not to request the permission at runtime before targeting 37 | <https://developer.android.com/privacy-and-security/local-network-permission> (read 2026-10-06) |
| **Ads** | Must declare whether the app contains ads; the answer shows as a "Contains ads" label | <https://support.google.com/googleplay/android-developer/answer/9859455> (read 2026-09-29) |
| **Financial features** | **All** developers must complete the Financial features declaration, "including apps on closed testing, open testing, or production tracks", and apps with no financial features must still certify that | <https://support.google.com/googleplay/android-developer/answer/13849271> (read 2026-09-29) |

**For this app:** the image-attachment feature sends one photo into a session.
Attachments go through the **system photo picker** (`PickVisualMedia`, i.e.
`ACTION_PICK_IMAGES` on Android 13+, with the Play-services backport below it)
and the app requests **no media permission at all**: `READ_MEDIA_IMAGES`,
`READ_MEDIA_VIDEO` and both storage permissions are blocked in `app.config.ts`
(`expo-image-picker`'s own library manifest declares some of them) and asserted
ABSENT from the release merged manifest by `scripts/ci/native-config.ts`, so the
Play Photo and Video Permissions policy is not engaged. **Take Photo** delegates
one still to the [system camera](https://developer.android.com/privacy-and-security/minimize-permission-requests#take-a-photo)
with `ACTION_IMAGE_CAPTURE` and a temporary output URI. The mobile app blocks
`CAMERA` the same way: requesting its own one-time grant can cause Android to
stop it mid-capture. The pinned `expo-image-picker` patch requires Android's
`buildFromSource` override in `package.json` so Expo does not substitute its
unpatched precompiled module. The composer's
voice input (STT) uses the microphone: the manifest declares `RECORD_AUDIO`,
requested at the mic press and never at launch, and each dictation recording is
uploaded to the reader's own computer, which sends it to the speech-to-text
service that computer uses (Radient when it is signed in to Radient). The
optional Voice Lock phone sample uses the same permission, requested when the
reader starts the sample, and goes through that computer to Radient; § 5.1
carries the Data safety entry for both. The iOS usage string names both uses
(`app.config.ts`). On local network:
the Radient route reaches a tunnel over the internet, so it needs no LAN
permission; the same-Wi-Fi path (a literal private address, no tunnel — ADR 0002
§ 5) is where the project lands, and the app is configured for it — the manifest
declares `ACCESS_LOCAL_NETWORK` (inert while `targetSdk 36`; the runtime request
lands with the targetSdk-37 bump, per Google's guidance above), and the cleartext
half is `android:usesCleartextTraffic`, asserted in CI on the release merged
manifest. Localhost/loopback traffic is unaffected by the local-network project,
which is what an on-device OAuth loopback listener uses; from Android 17 the
platform also carries an implicit localhost configuration of its own.

---

## 7. Content and behaviour policies that apply

- **Payments.** Play Billing is required for in-app digital purchases unless a
  section 3/8/9 exception applies, and the steering prohibition is explicit:
  apps may not lead users to another payment method "via an app's listing … in-app
  promotions … in-app webviews, buttons, links, messaging, advertisements, or
  other calls to action; and in-app user interface flows, including account
  creation or sign-up flows".
  **US exception, in force:** "Google will not require the use of Google Play
  Billing in apps distributed on the Google Play Store, or prohibit the use of
  in-app payment methods other than Google Play Billing" for US users, since
  **2025-10-29**, with alternative-billing and external-content-link programs
  launched **2025-12-09**
  (<https://support.google.com/googleplay/android-developer/answer/15582165>,
  read 2026-09-29). Developers enrolled in those US programs must report
  transactions and pay service fees starting **2026-10-01**, with a reporting
  extension to **2026-12-01** for external content links.
  **Design consequence:** the app sells nothing. Radient credits are bought
  elsewhere; the app should not present a purchase call to action, which also
  keeps the app clear of the reporting obligations above.
- **AI-generated content.** Apps that generate content with AI must obey the
  Developer Policies, and must provide **in-app reporting or flagging** so users
  can report offensive content "without needing to exit the app"
  (<https://support.google.com/googleplay/android-developer/answer/13985936>,
  read 2026-09-29). This policy is written for apps whose *users* prompt a
  generative model inside the app. Local Operator Mobile renders text and code
  produced by a model running on **the user's own computer**, on the user's own
  machine — it is a client, not a generator. The honest reading is that the
  policy is not engaged; the defensible position if asked is that the model call
  happens outside the app, on hardware the user controls, and the output is
  visible only to that user. **Open question:** whether Google treats a client
  for a local model as an "app that generates content using AI". Ask before
  assuming; add the flagging affordance if the answer is yes.
- **User-generated content.** The UGC policy requires moderation, terms
  acceptance, in-app reporting/blocking and safeguards — but it defines UGC as
  "content that users contribute to an app, and which is visible to or accessible
  by **at least a subset of the app's users**"
  (<https://support.google.com/googleplay/android-developer/answer/9876937>,
  read 2026-09-29). This app has one user and no cross-user visibility, so it is
  not a UGC app. That stops being true the moment anything is shared, published,
  or made visible to a second person — including a "share this transcript" link.
- **Account deletion, financial declaration, content rating questionnaire, target
  audience, news declaration, government apps declaration, data safety**: all
  live on the **App content** page
  (<https://support.google.com/googleplay/android-developer/answer/9859455>).

---

## 8. Target API level, 16 KB pages, and large screens

### 8.1 Target API

| Requirement | Effective | Source |
| --- | --- | --- |
| New apps and updates for phones/tablets/foldables/Android Auto must target **Android 16 (API 36)** or higher | from **2026-08-31** | <https://developer.android.com/google/play/requirements/target-sdk> (read 2026-09-29) |
| Wear OS and Android Automotive OS: API 35+; Android TV and Android XR: API 34+ | same date | same |
| Existing apps must target **API 35+** to stay available to new users on newer devices | same date | same |
| Extension available to **2026-11-01** for non-compliant uploads | same date | same |
| Permanently private, organization-internal apps are exempt | — | same |

**Our target: `targetSdk 36` from the first upload.** Because the deadline has
already passed (2026-08-31) and the extension runs out on 2026-11-01, a new app
has no reason to start below it. It also brings the large-screen behaviour in
§ 8.3, which is a layout requirement rather than a form.

### 8.2 16 KB memory page sizes

"All apps targeting Android 15 (API level 35) and higher must support 16 KB
memory page sizes on 64-bit devices on Google Play. **Starting February 1, 2027**,
if your app updates don't support 16 KB memory page sizes, you won't be able to
release these updates"
(<https://developer.android.com/guide/practices/page-sizes>, read 2026-09-29).
The requirement applies where the app ships native libraries; NDK **r28+**
compiles 16 KB-aligned by default, and r27 and below need
`-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384`. Verify with
`zipalign -v -c -P 16 4`, whose last line reads "Verification successful".

**For this app:** if the toolchain is Flutter, React Native, or anything with a
native runtime, the libraries must be 16 KB-aligned. Add the `zipalign -P 16`
check to CI now, not in January 2027 — it is one line in the build job and it is
much cheaper to hold the invariant than to discover it two months before a hard
deadline.

### 8.3 Large screens and orientation

Android 16 (API 36) **ignores** `screenOrientation`, `resizeableActivity`,
`minAspectRatio`, `maxAspectRatio` and the `setRequestedOrientation` /
`getRequestedOrientation` values on displays with smallest width ≥ 600dp
(tablets, unfolded foldables, desktop windowing). Apps targeting API 36 "are
resizable and able to enter multi-window mode" there. There is an opt-out via
`android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY`, **but** "the
Android framework will eliminate the opt-out capability in API level 37"
(<https://developer.android.com/develop/adaptive-apps/guides/app-orientation-aspect-ratio-resizability>,
read 2026-09-29).

**Consequence:** a chat-style client that looks right on a phone must also work
as a two-pane layout on a tablet, and it cannot lock to portrait to avoid the
work. Plan the adaptive layout with the first screens, not as a follow-up. This
is also what makes the Chromebook/tablet screenshots in § 9 meaningful.

---

## 9. Store listing assets

| Asset | Requirement | Source |
| --- | --- | --- |
| App name | ≤ **30** characters | <https://support.google.com/googleplay/android-developer/answer/9859152> (read 2026-09-29) |
| Short description | ≤ **80** characters | same |
| Full description | ≤ **4,000** characters | same |
| App icon | **32-bit PNG with alpha, 512×512 px, ≤ 1024 KB**; must not imply ranking or price | <https://support.google.com/googleplay/android-developer/answer/9866151> (read 2026-09-29) |
| Feature graphic | **JPEG or 24-bit PNG (no alpha), 1024×500 px**; required to publish | same |
| Screenshots | Minimum **two**, across different device types; JPEG or 24-bit PNG, no alpha; **minimum dimension 320 px, maximum 3840 px**, and the maximum may be at most twice the minimum | same |
| Recommendation eligibility | For apps, at least **four** screenshots at ≥ 1080 px — 16:9 landscape (≥ 1920×1080) or 9:16 portrait (≥ 1080×1920) | same |
| Large screens | For tablets and Chromebooks, add **at least four** screenshots, **1,080–7,680 px**, 16:9 landscape or 9:16 portrait | same |
| Video | If used, **1280×720**, and monetization must be off so no third-party ad shows on Play | same |

Note the ceiling on screenshots: "The maximum dimension of your screenshot can't
be more than twice as long as the minimum dimension." A raw phone capture
(1179×2556 on a modern iPhone-size class of device) is within that; a very tall
stitched image is not.

---

## 10. Pre-launch report, tracks, and release mechanics

- **Pre-launch report** is generated automatically on bundle upload and when a
  release is saved to production, testing on real devices in Google's lab for
  **stability, Android compatibility, performance and accessibility**, with a
  crawler that taps, types and swipes for several minutes
  (<https://support.google.com/googleplay/android-developer/answer/9842757>,
  read 2026-09-29).
  **It cannot get past a sign-in screen unless you give it credentials**, and
  "you do not need to provide credentials if your app supports 'Sign-in with
  Google', (which enables the crawler to log in automatically)". On Android the public **Explore a sample workspace** action (§ 10.1)
  does not require a sign-in. Do not assume the crawler selects it, or that
  another store has accepted this access method. Expect accessibility findings;
  the report is the cheapest accessibility audit available before submission.
- **Tracks:** internal (up to 100 testers, no gate, available before app setup),
  closed (the gate in § 2 for new personal accounts), open (only after production
  access), production. Testers need a Google or Google Workspace account; test
  links can take hours to appear; feedback from test users does not affect the
  public rating; paid apps must be bought by testers except in internal testing
  (<https://support.google.com/googleplay/android-developer/answer/9845334>,
  read 2026-09-29).
- **Reviewer access details** must be provided in Play Console and must be
  "accessible at all times, reusable, and valid regardless of user location",
  with authentication bypassed for things like 2-step codes and OTPs. If the app
  has content behind a paywall, provide access that reaches it
  (<https://support.google.com/googleplay/android-developer/answer/15748846>,
  read 2026-09-29).
- **Age signals:** the Play Age Signals API began returning age signals for
  Brazil (2026-03-17, Digital ECA) and for Texas accounts created after
  2026-05-28 (SB 2420), with more US states to come
  (<https://developer.android.com/google/play/age-signals/overview>,
  read 2026-09-29). Not needed for a general-audience developer client today;
  revisit if the app ever carries content that needs per-age gating.

---

### 10.1 Android app access: offline sample

For a build that includes the sample, these are the steps to reproduce from
Welcome. Check them on the submitted version before using them in **App access**.
No special review account, computer, URL, OTP, subscription or network is needed.

1. Tap **Explore a sample workspace**. The header says **Offline sample**.
   In **Agents**, tap the pen beside Search for **New chat**. Type a note and
   tap Send. The reply is scripted; no prompt is transmitted. Try Stop while
   the reply appears, then go back.
2. Open **Inbox** from the bottom bar (under **More** if space is tight).
   Open the print request and approve or deny it. Pick an
   answer to the sky-map question and submit. Return to the inbox to check
   what remains. Open **Night sky field guide** for the transcript, tasks,
   context and sample costs, tool details, and two agents with results.
   **Past** opens an ended chat that can be resumed. Search and pin are local.
3. Switch from **Agents** to **Team Bridge**. Under **Organization**, open
   **Night sky field guide** in **Observing club**. Reply in a thread, react,
   try @mentions, or open a person or agent conversation. The bell offers
   **All messages**, **Mentions only** and **Mute**. Choose **Map studio** to
   see a different channel, then return to **Observing club**. Each organization
   keeps its own drafts, messages and bell choices. Only fictional participants reply.
4. Use the bottom bar for **Projects** (change a milestone), **Library**
   (edit the guide's metadata) and **Schedules** (toggle the sample wake).
   Tap the **Settings** gear. **Model and effort · Orion** opens the new-chat
   defaults, including **Low**, **Medium** and **High**. Close the sheet and
   scroll past **Show ended sessions** to **Sample account**.
5. Start with **Radient Team** → **Laptop** → **Observing club**. Under
   **Radient Guard**, tap **Review**. Read the disclosure. **Decide later**
   leaves the request open. To try both decisions, choose **Don't share**,
   then **Share again** → **Review** → **Share**. Check the sharing status and
   list of items. Tap **Stop sharing**, then **Keep sharing** to cancel, or
   **Stop sharing** again to confirm. Stopping applies to both sample computers
   for that organization. **Share again** only queues another request; it never
   grants consent. The disclosure describes live behavior. Every action here
   is simulated: Guard collects and sends nothing and starts no background work.
6. Switch to **Map studio** to inspect separate Guard status, then back to
   **Observing club**. Under **Account routing**, select **Most headroom** or
   **Fair spread** and tap **Save policy**. Switch to **Desktop** to see a
   different computer's policy and Guard state. Return to **Laptop** to check
   the saved policy. **Personal** uses **Home computer**, without Team Bridge
   rooms or Guard controls. Choose **Radient Team** to restore the team.
7. Under **Notifications**, change **Allow notifications**, **Agent finished**,
   **Agent hit an error**, **Show conversation name and preview** and **Team
   Bridge messages**. Check the examples below the switches. The preview switch
   affects agent updates only; the Bridge example also respects the bell for
   ordinary messages. This changes neither system notifications nor permissions.
8. **Reset sample** restores the starting data. **Exit sample** returns to
   Welcome and discards all sample changes. Re-enter as often as needed.

**On-screen labels by language** (the same public entry and simulated Guard
controls, not separate sign-ins):

| Locale | Welcome action | Settings | Review | Decline | Share | Stop | Request again | Reset | Exit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| en | Explore a sample workspace | Settings | Review | Don't share | Share | Stop sharing | Share again | Reset sample | Exit sample |
| fr | Explorer un espace de travail fictif | Paramètres | Examiner | Ne pas partager | Partager | Arrêter le partage | Partager à nouveau | Réinitialiser la démo | Quitter la démo |
| es | Probar un espacio de trabajo de ejemplo | Ajustes | Revisar | No compartir | Compartir | Dejar de compartir | Volver a compartir | Restablecer la demo | Salir de la demo |
| zh-CN | 探索示例工作区 | 设置 | 查看 | 不共享 | 共享 | 停止共享 | 重新共享 | 重置示例 | 退出示例 |
| ru | Открыть демо рабочего пространства | Настройки | Просмотреть | Не делиться | Делиться | Прекратить передачу | Делиться снова | Сбросить демо | Выйти из демо |
| vi | Khám phá không gian làm việc mẫu | Cài đặt | Xem | Không chia sẻ | Chia sẻ | Ngừng chia sẻ | Chia sẻ lại | Đặt lại bản mẫu | Thoát bản mẫu |
| ur | ڈیمو ورک اسپیس آزمائیں | ترتیبات | دیکھیں | شیئر نہ کریں | شیئر کریں | شیئرنگ بند کریں | دوبارہ شیئر کریں | ڈیمو ری سیٹ کریں | ڈیمو سے نکلیں |
| hi | डेमो कार्यक्षेत्र आज़माएँ | सेटिंग | देखें | शेयर न करें | शेयर करें | शेयर करना बंद करें | फिर से शेयर करें | डेमो रीसेट करें | डेमो से बाहर जाएँ |

The sample uses the app's controls and fictional, in-memory data. It is not a
trial or an account entitlement. It does not connect to a relay, run a model,
execute tools, export a PDF, fire a schedule, make a purchase or send messages
to people. Chat input is text only. The ordinary screens outside the sample
handle OAuth, pairing, real accounts and organizations, background sync, files,
camera, image paste, microphone, media, sharing, system notifications and
persistent settings. The sample never requests those permissions. The Android
keyboard, text selection, Back and other OS controls are still the device's own.
Use fictional text.

For local layout inspection the same button is available on a loopback web
origin, not on the iOS sign-in screen. The [manual Android journey](../ci.md#offline-sample-android-only)
checks this path independently of normal release and store workflows.

---

## 11. Where this leaves the submission

Blocking, in order:

1. **Account deletion and a web deletion resource** (§ 5.2) — the same
   Radient-side change that blocks Apple. Critical path.
2. **Organization account with a D-U-N-S number** (§ 1) — up to 30 days of lead
   time, and it removes the 14-day closed-testing gate.
3. **Package name registered to a verified developer** via Play App Signing
   (§ 4) — cheap through Play, and it keeps the GitHub-Releases APK installable.
4. **Demo mode** (§ 10) — needed for the pre-launch report crawler as well as
   App Review.
5. **`targetSdk 36`, 16 KB alignment, adaptive layout** (§ 8) — engineering
   requirements with deadlines, not preferences.

Needs an operator decision (stated as a decision, with what would change it):

- **Whether to use a personal or an organization account.** Recommendation:
  organization. Change it only if a D-U-N-S number cannot be obtained in time and
  a 14-day closed test with 12 recruited testers is acceptable instead.
- **Whether to enroll in the US alternative-billing or external-content-link
  programs.** Recommendation: no. The app sells nothing, so the programs would
  add reporting duties (fees due from 2026-10-01; external-link reporting from
  2026-12-01) for no benefit.
- **Whether to support tablets as a first-class target.** Recommendation: yes —
  Android 16 ignores portrait locks on ≥ 600dp displays, so the adaptive layout
  is not optional, and once it exists the four extra screenshots are free.
