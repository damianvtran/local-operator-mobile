import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import type { ShippedLocale } from "@/i18n";
import {
	CATALOGUES,
	ENGLISH_CATALOGUE,
	ENGLISH_CONTEXT,
	ENGLISH_MESSAGES,
	parseMessage,
	renderFor,
	SHIPPED_LOCALES,
} from "@/i18n";
import accountRoutingContext from "@/i18n/catalogues/en/mobile.account_routing.context.json";
import accountRouting from "@/i18n/catalogues/en/mobile.account_routing.json";
import agentAvatarContext from "@/i18n/catalogues/en/mobile.agent_avatar.context.json";
import agentAvatar from "@/i18n/catalogues/en/mobile.agent_avatar.json";
import asksContext from "@/i18n/catalogues/en/mobile.asks.context.json";
import asks from "@/i18n/catalogues/en/mobile.asks.json";
import backdropsContext from "@/i18n/catalogues/en/mobile.backdrops.context.json";
import backdrops from "@/i18n/catalogues/en/mobile.backdrops.json";
import chromeContext from "@/i18n/catalogues/en/mobile.chrome.context.json";
import chrome from "@/i18n/catalogues/en/mobile.chrome.json";
import cloudRequestsContext from "@/i18n/catalogues/en/mobile.cloud_requests.context.json";
import cloudRequests from "@/i18n/catalogues/en/mobile.cloud_requests.json";
import cloudSessionContext from "@/i18n/catalogues/en/mobile.cloud_session.context.json";
import cloudSession from "@/i18n/catalogues/en/mobile.cloud_session.json";
import commonContext from "@/i18n/catalogues/en/mobile.common.context.json";
import common from "@/i18n/catalogues/en/mobile.common.json";
import communityContext from "@/i18n/catalogues/en/mobile.community.context.json";
import community from "@/i18n/catalogues/en/mobile.community.json";
import composerInputContext from "@/i18n/catalogues/en/mobile.composer_input.context.json";
import composerInput from "@/i18n/catalogues/en/mobile.composer_input.json";
import computersContext from "@/i18n/catalogues/en/mobile.computers.context.json";
import computers from "@/i18n/catalogues/en/mobile.computers.json";
import forkPointContext from "@/i18n/catalogues/en/mobile.fork_point.context.json";
import forkPoint from "@/i18n/catalogues/en/mobile.fork_point.json";
import guardContext from "@/i18n/catalogues/en/mobile.guard.context.json";
import guard from "@/i18n/catalogues/en/mobile.guard.json";
import homeContext from "@/i18n/catalogues/en/mobile.home.context.json";
import home from "@/i18n/catalogues/en/mobile.home.json";
import inlineReplyContext from "@/i18n/catalogues/en/mobile.inline_reply.context.json";
import inlineReply from "@/i18n/catalogues/en/mobile.inline_reply.json";
import libraryContext from "@/i18n/catalogues/en/mobile.library.context.json";
import library from "@/i18n/catalogues/en/mobile.library.json";
import notificationsContext from "@/i18n/catalogues/en/mobile.notifications.context.json";
import notifications from "@/i18n/catalogues/en/mobile.notifications.json";
import oauthContext from "@/i18n/catalogues/en/mobile.oauth.context.json";
import oauth from "@/i18n/catalogues/en/mobile.oauth.json";
import operatorPairingContext from "@/i18n/catalogues/en/mobile.operator_pairing.context.json";
import operatorPairing from "@/i18n/catalogues/en/mobile.operator_pairing.json";
import pastContext from "@/i18n/catalogues/en/mobile.past.context.json";
import past from "@/i18n/catalogues/en/mobile.past.json";
import placesContext from "@/i18n/catalogues/en/mobile.places.context.json";
import places from "@/i18n/catalogues/en/mobile.places.json";
import projectsContext from "@/i18n/catalogues/en/mobile.projects.context.json";
import projects from "@/i18n/catalogues/en/mobile.projects.json";
import refusalContext from "@/i18n/catalogues/en/mobile.refusal.context.json";
import refusal from "@/i18n/catalogues/en/mobile.refusal.json";
import remoteSessionsContext from "@/i18n/catalogues/en/mobile.remote_sessions.context.json";
import remoteSessions from "@/i18n/catalogues/en/mobile.remote_sessions.json";
import rolesContext from "@/i18n/catalogues/en/mobile.roles.context.json";
import roles from "@/i18n/catalogues/en/mobile.roles.json";
import safetyContext from "@/i18n/catalogues/en/mobile.safety.context.json";
import safety from "@/i18n/catalogues/en/mobile.safety.json";
import sampleContext from "@/i18n/catalogues/en/mobile.sample.context.json";
import sample from "@/i18n/catalogues/en/mobile.sample.json";
import schedulesContext from "@/i18n/catalogues/en/mobile.schedules.context.json";
import schedules from "@/i18n/catalogues/en/mobile.schedules.json";
import sessionContext from "@/i18n/catalogues/en/mobile.session.context.json";
import session from "@/i18n/catalogues/en/mobile.session.json";
import sessionHealthContext from "@/i18n/catalogues/en/mobile.session_health.context.json";
import sessionHealth from "@/i18n/catalogues/en/mobile.session_health.json";
import settingsContext from "@/i18n/catalogues/en/mobile.settings.context.json";
import settings from "@/i18n/catalogues/en/mobile.settings.json";
import sidebarContext from "@/i18n/catalogues/en/mobile.sidebar.context.json";
import sidebar from "@/i18n/catalogues/en/mobile.sidebar.json";
import signinContext from "@/i18n/catalogues/en/mobile.signin.context.json";
import signin from "@/i18n/catalogues/en/mobile.signin.json";
import teamBridgeContext from "@/i18n/catalogues/en/mobile.team_bridge.context.json";
import teamBridge from "@/i18n/catalogues/en/mobile.team_bridge.json";
import testWorkspaceContext from "@/i18n/catalogues/en/mobile.test_workspace.context.json";
import testWorkspace from "@/i18n/catalogues/en/mobile.test_workspace.json";
import timeContext from "@/i18n/catalogues/en/mobile.time.context.json";
import time from "@/i18n/catalogues/en/mobile.time.json";
import relayChromeContext from "@/i18n/catalogues/en/relay.chrome.context.json";
import relayChrome from "@/i18n/catalogues/en/relay.chrome.json";
import relayComposerContext from "@/i18n/catalogues/en/relay.composer.context.json";
import relayComposer from "@/i18n/catalogues/en/relay.composer.json";
import healthContext from "@/i18n/catalogues/en/relay.health.context.json";
import health from "@/i18n/catalogues/en/relay.health.json";
import relaySkillsContext from "@/i18n/catalogues/en/relay.skills.context.json";
import relaySkills from "@/i18n/catalogues/en/relay.skills.json";
import relayTranscriptContext from "@/i18n/catalogues/en/relay.transcript.context.json";
import relayTranscript from "@/i18n/catalogues/en/relay.transcript.json";

const ROLES = ["heading", "help", "status", "button", "confirm", "meta"];

/**
 * The catalogues' own invariants. `tsc` proves the key surface; these prove the
 * DATA behind it — that every message parses, that every key has translator
 * context, and that the four namespaces do not quietly collide.
 */
const JSON_SUFFIX = /\.json$/;

const NAMESPACES = [
	{
		name: "mobile.fork_point",
		messages: forkPoint,
		context: forkPointContext,
		expected: 1,
	},
	{
		name: "mobile.guard",
		messages: guard,
		context: guardContext,
		// Radient Guard on the phone (RFC v0.9, slice M1): 90 keys, counted over the
		// en JSON. 69 mirror the core TUI catalogue's audited tui.guard.* wording and
		// the other 21 are phone-authored (2 adapted from core, 19 phone-only) and
		// carry translator receipts under i18n/receipts/ pending independent audit.
		expected: 90,
	},
	{
		name: "mobile.community",
		messages: community,
		context: communityContext,
		// The public community client (RFC v2.4, dark behind EXPO_PUBLIC_COMMUNITY):
		// 140 keys, +10 in review round 1's remediation = 150, counted over the
		// en JSON.
		expected: 150,
	},
	{
		name: "mobile.test_workspace",
		messages: testWorkspace,
		context: testWorkspaceContext,
		expected: 9,
	},
	{
		name: "mobile.team_bridge",
		messages: teamBridge,
		context: teamBridgeContext,
		// Current union: endpoint-profile keys plus six delivery/help keys.
		// A hub sender of an unknown kind gets a localized neutral author label.
		// #458 adds 15 alert.* keys (222 + 15 = 237).
		// feat/bridge-crossing adds 55 crossing.* keys (237 + 55 = 292).
		// feat/crossing-admin-escalation adds 5 crossing.* keys (292 + 5 = 297).
		// feat/external-channels-naming adds 1 crossing.section_external key (297 + 1 = 298).
		// feat/team-bridge-alert-card-ux adds 7 alert.* keys (298 + 7 = 305).
		// feat/alert-visuals adds 17 alert.* visual & disclosure keys (305 + 17 = 322).
		// Vault references add 28 vault.* keys (322 + 28 = 350).
		expected: 350, // +1 profile.unknown_sender; +1 card_body.thread_reply (inline received-card context); +9 #348: eight reaction-inspection keys + reply_thread.last_reply (211 + 9), counted in merged JSON. 159 existing + list.catching_up (#297) + ten reply_thread keys (#303: nine, + reply_thread.more for the continuation, R2) + nine mentions.* (#305): 170 + 9 = 179, + five actions.* (#339: title, reply_in_thread, copy_text, select_text, copied) = 184, counted over the merged en JSON. Merged with #344: + sixteen card_body.* (inbound card body states, framing, show more/less, more count): 184 + 16 = 200, counted over the merged en JSON + eleven reaction keys (reactions slice PR b: actions.a11y_react + ten reactions.*) = 211.
	},
	{
		name: "mobile.signin",
		messages: signin,
		context: signinContext,
		expected: 56, // fix/tunnel-mint-mfa-stepup round-1 remediation +1: stepup.recovery_warning (55 + 1 = 56). fix/tunnel-mint-mfa-stepup +16: the tunnel mint's two-step confirmation sheet, stepup.{title,body,recovery_body,code_label,recovery_label,use_recovery,use_code,submit,wrong_code,wrong_code_left,code_used,locked_minutes,locked,network,unavailable,rejected} (39 + 16 = 55). Org MFA S4c +7: panel.browser_cancelled + mfa.{enrollment_title,enrollment_body,enrollment_body_generic,reauth_title,reauth_body,reauth_body_generic} (32 + 7 = 39). M3 S4 −1: the dead mobile.signin.diagnostics (no call site; the panel uses show_/hide_diagnostics) removed (33 − 1 = 32). M3 S2a +1: the loopback-unavailable detail (32 + 1 = 33); 18 + 14: S1 sign-in panel, sign-in/welcome screens (M3 slice S1)
	},
	{
		name: "mobile.backdrops",
		messages: backdrops,
		context: backdropsContext,
		expected: 29,
	},
	{
		name: "mobile.asks",
		messages: asks,
		context: asksContext,
		// Ask-panel parity: send/decline/dismiss labels and hints, the dismiss
		// reasons, the "Settled" heading, the footer progress lines, and every
		// string the panel used to hardcode (14 in the first slice, + 23 in the
		// review remediation = 37), counted over the en JSON.
		// +13 ask-id chips: the eight state words, the two chip labels, the
		// not-found sentence, the copy label and the copied toast (37 + 13 = 50).
		// +9 the arrival banner (`arrival.*`: three titles + unnamed, Urgent, Answer,
		// Close, the announcement) and the bar's `bar.may_be_out_of_date` (50 + 9 = 59).
		// +14 the queue (`queue.*`: stepper, Step | List, the green "Sent" lines,
		// All caught up, the new-arrivals strip, the Timed out heading) (59 + 14 = 73).
		// +35 the answer card (PR 2c: `state.*` the one state vocabulary, Send late /
		// Answer N more to send, Copy my answer, the kept-draft and late notes, the
		// `⋯` label, the folded-question chip, the secret eye and lock note, the
		// Recommended tag, the declined / dismissed move-on cue, the refused line)
		// (73 + 35 = 108; the `refused` wrapper line was dropped in review: the
		// state line already names the surface).
		// +4 the connection pill (PR 2d: Not live with an age, without one,
		// Reconnecting, and the age-free screen-reader name) (108 + 4 = 112).
		// +3 the approval notice above Send: approval_notice and its _short and
		// _brief forms for a small screen with large text (112 + 3 = 115).
		// +2 the after-send non-counted outcome notes: `proof.not_counted` and
		// `proof.pair_remedy` for an answer that reached the agent but did not
		// count as approval (115 + 2 = 117).
		// +1 the compact post-send outcome `proof.not_counted_short` for tight
		// footer buckets (117 + 1 = 118, D2-1).
		expected: 118,
	},
	{
		name: "mobile.oauth",
		messages: oauth,
		context: oauthContext,
		expected: 4,
	},
	{
		name: "mobile.operator_pairing",
		messages: operatorPairing,
		context: operatorPairingContext,
		// Operator device pairing and approval authority: the terminal-free
		// six-digit pairing flow, its status and error lines, the pending
		// approval card's Pair hint, localized approval-failure copy per
		// AuthorityNotReadyError reason, and the reason-specific re-pair vs
		// computer Phone access recovery lines on /pair.
		expected: 69,
	},
	{
		name: "mobile.common",
		messages: common,
		context: commonContext,
		// PR #470 +1: the privacy-policy label shared by Welcome and Settings.
		expected: 22, // fix/session-list-nav-polish +1: the shared search empty-state headline "Nothing matches that." (20 + 1 = 21, counted over the merged en JSON). O3-b +2: the shared sheet Close and skeleton Loading labels (13 + 2 = 15, counted over the en JSON). M3 S2b-1 +3: the command block's Copy / Copied / copy hint (10 + 3 = 13); +4: the not-found screen (app/ scan); +5 the resizable sheet's Resize panel / Medium / Large / Taller / Shorter (#378: 15 + 5 = 20)
	},
	{
		name: "mobile.composer_input",
		messages: composerInput,
		context: composerInputContext,
		expected: 43, // +1: interrupted-turn retry dismissal; +2: failure notice actions (D6); +10: attach sheet and camera copy; +4: in-place recording (send now, sending, recording, transcribing); +3: clear draft undo; +3: Voice Lock degraded passthrough notices (short clip, not ready, unverified); +7: long voice transcription (pause, resume, paused, silence_saved, long_transcript_summary/expand/collapse)
	},
	{
		name: "mobile.inline_reply",
		messages: inlineReply,
		context: inlineReplyContext,
		expected: 14,
	},
	{
		name: "mobile.library",
		messages: library,
		context: libraryContext,
		expected: 32,
	},
	{
		name: "mobile.home",
		messages: home,
		context: homeContext,
		/* 31 from the round-1 remediation's two options-sheet rows ("back to the
		 *  computer's default" for the folder and for the model): 29 before them.
		 *  65 with the three pickers (#182): 32 for the chips' spoken labels, the
		 *  effort names and the pickers' copy, and 2 from its round-1 remediation
		 *  ("Default effort" on the chip, "This computer's level" in the sheet).
		 *  66 with the startup transcript's compact "Needs your answer" row
		 *  (TestFlight 906, replacing two hard-coded sentences).
		 *  92 with the new-chat identity picker (PR #358): 25 `identity.*` keys
		 *  for the pill, the "Start this chat with" sheet and its refusals, and 1
		 *  from its round-1 remediation (`refused_connecting`, F2): 66 + 26.
		 *  98 with the folder sheet's full-path header label, its spoken form and
		 *  its read-only line (issue #325): 95 + 3.
		 *  106 with the eight startup recovery messages and actions.
		 *  107 with the model picker's "Recents" section heading
		 *  (`mobile.home.picker.recents`). */
		expected: 107,
	},
	{
		/* The Past sessions screen: its search field's label and its empty
		 *  states (fix/session-list-nav-polish). */
		name: "mobile.past",
		messages: past,
		context: pastContext,
		expected: 4, // review round 1: −1, the search placeholder dropped (operator ruling: the visible label stays, no duplicate hint) (5 − 1 = 4)
	},
	{
		name: "mobile.places",
		messages: places,
		context: placesContext,
		expected: 83, // Wave 2 remediation: +5 C3/C13 keys, +3 R2-2/R2-3 state keys (75 + 8 = 83)
	},
	{
		name: "mobile.projects",
		messages: projects,
		context: projectsContext,
		// O3-a +4: the list title and the detail screen's three section headings
		// (32 + 4 = 36, counted over the en JSON).
		// O3-b +23: the list's error/empty copy (3) and Project detail plus its
		// milestone editor (20) (36 + 23 = 59, counted over the en JSON).
		expected: 59,
	},
	{
		name: "mobile.sample",
		messages: sample,
		context: sampleContext,
		// 29 workspace strings plus 16 for simulated accounts, Guard and preferences.
		expected: 45,
	},
	{
		name: "mobile.schedules",
		messages: schedules,
		context: schedulesContext,
		// O3-a +4: the Wakes/Monitors section headings, bare and with their
		// summary (38 + 4 = 42, counted over the en JSON).
		expected: 42,
	},
	{
		name: "mobile.account_routing",
		messages: accountRouting,
		context: accountRoutingContext,
		expected: 14,
	},
	{
		/* The agent picture's two strings: the header picture's name and the
		 *  "change it on the desktop" hint the phone answers a press with. */
		name: "mobile.agent_avatar",
		messages: agentAvatar,
		context: agentAvatarContext,
		expected: 2,
	},
	{
		name: "mobile.computers",
		messages: computers,
		context: computersContext,
		/* main's 24 + the two transport keys + nine refused-connect keys (own-tunnel
		 * "Couldn't connect" with its generic and wrong-password bodies, the
		 * secure-storage refusal, "Connected, but not saved" with its body with and
		 * without a code, and Continue). */
		expected: 192, // M3 S2c audit gap -2: the unused setup.billing_title / setup.billing_fallback dropped (194 - 2 = 192), counted over the en JSON; Convergence of #260 onto main f340368a (#261): both comment chains kept; main's 167 + 27 (S2b-2b) = 194, counted over the en JSON; Convergence of #260 onto main caae98bc (#257): 138 + 24 (S2b-2a) + 27 (S2b-2b) = 189; Merge of origin/main (#257, caae98bc) into #261: main's 162 + the branch's 5 (143 - 138) = 167; M3 S2b-2b +27: the set-up-a-computer screen (17), refused-address reasons (9), "Your computer" refusal subject (1) (138 + 27 = 165); PR #261 round-1 remediation +2: set-up's "Check again" and its "Checking…" state (141 + 2 = 143); M1 scope additions +1: the switcher's "Can't reach Radient right now" hint (140 + 1 = 141); M1 no-terminal +2: set-up's Settings → Phone access line and its "list updates by itself" line (138 + 2 = 140); M3 S2b-2a +24: the connection-failure (refusal) surface: 9 headlines, 9 next lines, wait line, 5 buttons (138 + 24 = 162); M3 S2b-1 +27: own-tunnel command labels/notes and tunnel rule (11), verdict sentences (12), offline remedy (1), password-slot explanations (3) (111 + 27 = 138); M3 S2a +36: Computers titles (2), discovery banners (4), "Your own tunnel" screen (30) (75 + 36 = 111); M3 S1 +30 (17 + 13 sweep: status/reach badges, row a11y, billing, Try now, Remove; 45 + 30 = 75); +17: computers list/remove/paths/wait lines (45 + 17 = 62); earlier: +6: the add-a-computer wait panel's keyed lines (app/ scan); +4: the wait panel's remaining expression literals (host/answering lines, fallback name, connected-to line)
	},
	{
		name: "mobile.safety",
		messages: safety,
		context: safetyContext,
		// 4 connection / access messages, 13 device-block controls and 17 report strings.
		expected: 34,
	},
	{
		name: "mobile.refusal",
		messages: refusal,
		context: refusalContext,
		/* M1 no-terminal: the refusal surface's named causes (11 titles, 9 bodies),
		 *  their six actions, the "How to turn it on" sheet (2) and the "Using a
		 *  terminal?" disclosure with its block label (2). */
		expected: 45, // fix/tunnel-mint-mfa-stepup +3: the step-up refusal's title and body and its "Confirm it's you" action (42 + 3 = 45). PR #261 round-1 remediation +3: the suspended body, the relay-refused title and body (39 + 3 = 42); M1 scope additions +9: core C1 kinds (wait_network and wait_reconnect title/body, the computer's sign-in and attention title/body, open_console title) (30 + 9 = 39)
	},
	{
		name: "mobile.notifications",
		messages: notifications,
		context: notificationsContext,
		// +5: the Settings permission sentences (`permission.*`), moved out of
		// an English-only table in the Team Bridge push-readiness PR.
		// +6: the Settings registration sentences (`computer_registration.*`),
		// fix/session-push-register.
		// +5: the first-run notification primer (`primer.*`),
		// feat/notification-onboarding (38 + 5 = 43).
		// +5: the Settings preference switches (`preferences.*`), same branch
		// (43 + 5 = 48).
		// PR #264 R1: −1 `primer.settings_hint` (one-line primer), +3 the
		// previews switch and its iOS/Android notes, +3 the denied nudge
		// (`off_nudge.*`): 48 − 1 + 3 + 3 = 53.
		// PR #264 design/UX R1: one shared `turn_on` replaces `primer.enable`
		// and `off_nudge.turn_on` (U7), +1 `off_nudge.dismiss_label` (D6),
		// +1 `preferences.computer_keeps_sending` (D1/U1), +1
		// `preferences.disabled_hint` (U9): 53 + 1 − 2 + 3 = 55.
		// PR #272: +4 the agent/Bridge group headings and their guidance;
		// count the authored notification catalogue, not only rendered switches.
		// O3-a +6: inbox section headings (`section.waiting`, `waiting_count`)
		// and the detail screen's title and three section headings: 59 + 6 = 65,
		// counted over the en JSON.
		// feat/notification-category-summaries: +6 the iOS category summary
		// formats and hidden-preview placeholders (`category.*`), one pair per
		// `aps.category` id (59 + 6 = 65).
		// fix/push-device-dedupe: +3 the Settings device rows' "This iPhone" /
		// "This Android device" titles and "Last active {date}" (65 + 3 = 68).
		// PR #287 design D2: +5 the device state sentences
		// (`device_state.{live,expired,unpaired,revoked,absent}`) (68 + 5 = 73).
		// Merge of origin/main (08025e10) into O3-a: both comment chains kept;
		// O3-a's 6 + main's 6 + 3 + 5 over the shared 59 = 79, counted over the
		// merged en JSON (no shared new key names).
		// ADR 0010 S2/S4 (Android push parity): +5 the Team Bridge channel name
		// and description, the conversation "me" name, and the Settings line and
		// button for a channel switched off in Android settings (79 + 5 = 84).
		// feat/nav-rework: −1 `back` — the inbox's ‹ became the shared ☰ drawer
		// button, and no code reads the label any more (84 − 1 = 83).
		// feat/needs-you-section: +4 Needs-you iOS category summary/placeholder
		// and Android high-importance channel name/description (83 + 4 = 87).
		// feat/bridge-crossing: +2 tb.approval iOS category placeholder and summary (87 + 2 = 89).
		// +2 the arrival buzz switch and its note (`preferences.ask_haptic*`): 89 + 2 = 91.
		expected: 91,
	},
	{
		name: "mobile.session",
		messages: session,
		context: sessionContext,
		// Live team picker: +9 `live_team.*` messages for search, selection, and receipts.
		// Transcript gallery adds seven image_gallery.* keys (139 + 7).
		// fix/mid-turn-run-settings: −1 `live_team.busy` — a running turn no longer
		// gates a team switch, so no code reads the sentence (155 − 1 = 154).
		// +3 job receipt labels: held, failed, and group.
		// +1 photo size refusal: composer.images_too_large (157 + 1 = 158).
		// Inline conversation todos: +3 audited labels (todos.progress, todos.more,
		// todos.status) for counts, disclosure and spoken state (158 + 3 = 161).
		// −1: the optimistic bubble has no pre-receipt caption (161 − 1 = 160).
		// −3: the Commands sheet's filter/no-match/failed keys went with the sheet
		// (commands now list in the shared autocomplete tray) (160 − 3 = 157).
		// −1: its own title went with it too, rendered nowhere (157 − 1 = 156).
		// +4 multi-photo library attach: composer.photos_trimmed, _trimmed_size,
		// _full, _full_size (156 + 4 = 160).
		// +3 composer queue (#549): outbox.composer_armed (the quiet line under an
		// armed second message) and composer_arm / composer_disarm (the send button's
		// spoken names while it queues) (160 + 3 = 163).
		// −1: outbox `waiting` subtext removed — `Thinking` carries background retry (163 − 1 = 162).
		// +1 PR #586 review D3: chip.model_switched (163), −1 with the model-switch
		// success banner removed (162): a model switch confirms on the chip and ✓
		// with a tap haptic, never a green line.
		// +4 timeline inline UI: timeline_data disclosure plus timeline_date /
		// timeline_event / timeline_details table headers (162 + 4 = 166).
		expected: 166, // feat/subagent-composer round-1 remediation +8: the operator's own row labels on a child's transcript (hub_label.you/operator/operator_plain and the four surface words, contract §3.2 — review M2) and the settled child's effort lock reason (subagent_composer.effort_locked_resume, review M3) (131 + 8 = 139); feat/subagent-composer +8: the child composer's three placeholders (subagent_composer.placeholder_live/pending/resume), the resume hint, the unsupported sentence and the Pause label (subagent_composer.resume_hint/unsupported/stop_label), the session Stop's keyed name (composer.stop_turn_label, a literal the baseline shrank by) and the tablet split's close (subagent_split.close) (123 + 8 = 131); feat/native-inline-chart-polish (#397) +9: the inline chart's "Other (n)", share, Total, "+n more", position and right-axis keys (+6), the wide donut's "Also:" lead-in (also_label), the heatmap's "No data" cell and the adjustable chart's at-rest value (value_count) (114 + 9 = 123, counted over the merged en JSON); feat/composer-icon-controls (#335) +2: the session chips' keyed spoken names (chip.model_label, chip.effort_label), the run-settings icon's only name (QA round 4, Q2) (112 + 2 = 114); fix/subagent-transcript (#390) +3 for its design round-1 remediation: the queued child's not-started line (subagent.queued_next) and its own failed-read and not-kept lines (subagent.load_failed, subagent.not_kept) (109 + 3 = 112); fix/session-view-polish (#312) +4: the subagent badge words (subagent.status), the find sheet title (sheet_title.search) and the slash sheet filter / no-match lines, and +1 for its round-1 remediation's failed-read line (slash.load_failed) (104 + 5 = 109, counted over the merged en JSON); PR #376 +1: inline_chart_data (103 + 1 = 104); feat/jump-to-latest +2: the "Jump to latest" chip's full and narrow labels (100 + 2 = 102), and +1 for its round-1 remediation's arrow-free accessible name (jump_to_latest_name); PR #353 +1: composer.settings_not_applied (99 + 1 = 100); feat/pele-diagrams +8: the mermaid diagram block (label, titled label, open hint, copy, copied marker, could-not-draw notice, viewer name, viewer close) (91 + 8 = 99); O3-a +2: the commands and attach sheet titles; PR #275 +8: background sending (outbox) — waiting / exhausted / discarded captions, Retry, Discard, and three composer hints (wait, stopped, discarding) (81 + 2 + 8 = 91); +3: Title-case sheet titles (visual audit D14); +1: newest-edge gap notice; +1: reload hint; +1: newest-refresh failure copy; +1: explicit history reload; +7: lazy history states; +1: default-closed reasoning disclosure; +1: retry-attempt storage receipt; +1: definitely-not-sent storage receipt; +3: the ended-session chip hints (TestFlight 578); +9: the pending echo; +16: session route literals keyed by the app/ scan (subagent screen, empty states, find, chip errors, retained notice); +2: the user message's Show more / Show less (iOS build 836); +15: scanner-blind expression literals (context tray, scroll cues, video title, fallback names, region labels, back-to labels); +1: the new-conversation "not confirmed" caption (PR #256 Q3)
	},
	{
		/* The relay's own two namespaces, under its own keys. They are here rather
		 * than renamed into `mobile.*` because the strings are AUDITED SAFETY COPY
		 * from the web client (`local_operator/i18n/catalogues/en/relay.health.json`
		 * at 24d328a19a): sharing the key means one state cannot be named two ways,
		 * and a renamed key would hide that the two clients say the same thing. */
		name: "relay.health",
		messages: health,
		context: healthContext,
		expected: 8,
	},
	{
		/* The relay's Stop words, mirrored key for key from the core
		 * (`local_operator/i18n/catalogues/<locale>/relay.composer.json` at
		 * 6fc208f636d) for the pinned working line's Stop — the same verb the relay
		 * shows, so the two clients cannot name the action two ways. A subset: only
		 * the three keys this app renders. */
		name: "relay.composer",
		messages: relayComposer,
		context: relayComposerContext,
		expected: 3,
	},
	{
		/* The relay's `$skill` picker vocabulary (tray label, hidden tag, the
		 * skipped-skills notice, the too-large remedy), mirrored key for key from the
		 * core (`local_operator/i18n/catalogues/<locale>/relay.skills.json`) so the
		 * phone and relay web describe a `$skill` send in the same words. */
		name: "relay.skills",
		messages: relaySkills,
		context: relaySkillsContext,
		expected: 4,
	},
	{
		/* The relay's transcript condensing and tool-fold vocabulary, mirrored key
		 * for key from the core (`local_operator/i18n/catalogues/<locale>/relay.transcript.json`)
		 * so completed-turn bars, tool folds and receipt labels speak the same words
		 * on phone and relay web.
		 * +13 `relay.transcript.tool_group.*` keys for unified single-tier tool-group
		 * headers (active fallback, wait fallback, past-tense duration/steps/single-family
		 * prose, single-receipt label).
		 * +1 `relay.transcript.checklist_failed` for a rejected checklist update. */
		name: "relay.transcript",
		messages: relayTranscript,
		context: relayTranscriptContext,
		expected: 33,
	},
	{
		/* This app's own chrome for the health surface: the control's labels, the
		 *  Resume flow's sentences and the reopen line. APP-OWNED, in the
		 *  `mobile.*` convention #112 established, because a later adoption of the
		 *  core's locale files must not silently overwrite or orphan them (review
		 *  round 3 m1 / UX U15 / design D13). */
		name: "mobile.session_health",
		messages: sessionHealth,
		context: sessionHealthContext,
		expected: 10, // -1: `ended_placeholder` retired, the ended composer shows the standard placeholder
	},
	{
		/* Settings → Appearance and the Theme screen (decision record
		 *  `mobile-design-direction.md` § 5). Theme NAMES are not keys: they are
		 *  proper nouns, verbatim in every locale, as on the desktop. */
		name: "mobile.settings",
		messages: settings,
		context: settingsContext,
		expected: 122, // +1 voice_lock.sheet_disclosure: where the phone sample goes, shown before recording (121 + 1 = 122). +40 voice_lock.* keys for cross-device mobile phone-mic calibration (81 + 40 = 121). O3-a +1: the Notifications section heading (80 + 1 = 81). Merge of origin/main (#258, 8ca71d54) into #261: the branch's 75 + main's 5 (80, counted over the merged en JSON). Branch: PR #261 round-1 remediation +1: Copy diagnostics' "Couldn't copy" state (74 + 1 = 75); M1 scope additions +4: Diagnostics tunnel id, tunnel address, Copy diagnostics and its copied state (70 + 4 = 74). Main: +4 the account card's `account.signed_in_radient` and the `sign_in_confirm` dialog (PR #258 R1 B1/m1); +1 `diagnostics.reason` (the raw stream-health reason row, Sherman's report). M3 S2b-1 +11: the own-tunnel section of Settings (59 + 11 = 70); +27: Settings screen literals keyed by the app/ scan (title, sections, rows, diagnostics, sign-out); +14: Settings expression literals (account card, status words, stream words, relay words)
	},
	{
		/* The conversations drawer's View options (TestFlight 906): the desktop's
		 *  `ui.chat.sidebar_view.*` words mirrored, plus the phone's ended switch,
		 *  its hint, the "More sidebar settings" link and the Settings heading. */
		name: "mobile.sidebar",
		messages: sidebar,
		context: sidebarContext,
		expected: 85, // +1 mobile.sidebar.updating (live fetching spinner pill in the drawer). feat/needs-you-section +9: section.needs_you/count/announcement/hint (4), row_status.error/urgent (2), row_label.urgent/error/pinned (3) (69 + 9 = 78). +1 section.unread (Yesterday reuses mobile.time.bucket.yesterday). fix/session-list-nav-polish +10: the row long-press menu (5) and the drawer's empty states (5) (58 + 10 = 68, counted over the merged en JSON). Sidebar tag view options (2026-11-22): +5 (group.tag, show_tags, show_tags_hint, section.untagged, tag_group.announcement) (53 + 5 = 58, counted over the en JSON). On-device slice +2: the remote row's device line (row.on_device) and the screen-reader label separator (row_label.join) (51 + 2 = 53, counted over the en JSON). O3-c +9: the row's five status words (row_status.*) and four screen-reader label fragments (row_label.*) (42 + 9 = 51, counted over the en JSON). O3-b +15: the Tags sheet and row tag announcement (10) and the row's new marker and plural counts (5) (27 + 15 = 42, counted over the en JSON). PR #275 +2: the conversation row's outbox lines, sending and stopped (25 + 2 = 27)
	},
	{
		/* This app's own short chrome words the relay has no key for: the sidebar
		 *  destinations' one-word labels, the More sheet's title, and (from the
		 *  2026-11-05 build389 pass) the composer's context strip plus the home's
		 *  single presentation story, and (sidebar-density review round 1) the
		 *  sidebar's "Close conversations" accessible name. */
		name: "mobile.chrome",
		messages: chrome,
		context: chromeContext,
		// +5: the More sheet's row labels (visual audit D5); +1 its Questions row
		// (build 753); +1 the search pill's "Clear search" (TestFlight 906);
		// +1 its "Agent or team" row (new-chat identity picker, PR #358) = 28.
		// Issue #325: +7 the folder and run-settings icon controls (two spoken
		// names, two hints, the run-settings sheet title, More's Folder row and
		// the folder's read-only hint) = 35; -1 More's retired Effort row = 34.
		// +1 the bell's count name (ask revamp PR 2d) = 35.
		// +1 PR #586 review D1/D4: composer.run_settings_switching (the pending word
		// on the run-settings control's name and the sheet's pending line) = 36.
		expected: 36,
	},
	{
		name: "mobile.cloud_requests",
		messages: cloudRequests,
		context: cloudRequestsContext,
		expected: 21,
	},
	{
		/* Radient Cloud mobile target, speed sheet, fallback, onboarding, sidebar,
		 * settings and refusal copy (RFC §7.4 tables 3g/3h/3i/3j-mobile plus the
		 * 3e mobile mirrors sleeping.label and spot.*). */
		name: "mobile.cloud_session",
		messages: cloudSession,
		context: cloudSessionContext,
		expected: 84, // +3 Cloud decision states: approval, response, unsupported here.
	},
	{
		/* The shared date/time words (O3-a): inbox and Team Bridge day buckets,
		 *  relative ages and short duration units, one key per unit rather than
		 *  per call site so every surface says "5m" the same way. */
		name: "mobile.time",
		messages: time,
		context: timeContext,
		expected: 23,
	},
	{
		name: "relay.chrome",
		messages: relayChrome,
		context: relayChromeContext,
		expected: 20,
	},
	{
		name: "mobile.remote_sessions",
		messages: remoteSessions,
		context: remoteSessionsContext,
		/* PR #271 (remote conversations): the admission gate, per-operation
		 *  remote refusals, retained-file save and the retained-only notice (12),
		 *  plus round-1 remediation (10): the gate's own sentence, the header's
		 *  owner subtitle, the owner-only control line, five owner-aware health
		 *  sentences, the Save button's name and the row's long-press hint. */
		// +2 owner-routed Highlight refusal sentences; +7 move-picker client
		// messages keep its fallback and row copy keyed without changing server text.
		// +2 remoteDeviceLabel fallbacks (device_label.id_tail/unknown, PR #365 D4).
		expected: 33,
	},
	{
		// 13 built-in role display labels (`task` plus the 12 canonical built-in
		// agent IDs from core `agent_seeds/manifest.json`).
		name: "mobile.roles",
		messages: roles,
		context: rolesContext,
		expected: 13,
	},
] as const;

const URDU_START = /^\p{Script=Arabic}/u;

describe("the dedicated report form", () => {
	const steps = [
		"mobile.safety.report.instructions",
		"mobile.safety.report.blank_instructions",
	] as const;
	it.each(SHIPPED_LOCALES)(
		"%s names the actual English fields and submit button on both paths",
		(locale) => {
			const messages = locale === "en" ? ENGLISH_MESSAGES : CATALOGUES[locale];
			for (const key of steps) {
				for (const label of ["Name", "Email", "Message", "Send report"]) {
					expect(messages[key]).toContain(label);
				}
			}
		},
	);
	// Android infers paragraph direction from the first strong character;
	// starting on a Latin field or brand would reorder the Urdu instructions.
	it("starts the Urdu heading and instructions in Urdu", () => {
		for (const key of ["mobile.safety.report.form", ...steps] as const) {
			expect(CATALOGUES.ur[key]).toMatch(URDU_START);
		}
	});
});

describe("the English catalogues", () => {
	it.each(NAMESPACES)("$name owns its keys and nothing else", (namespace) => {
		const keys = Object.keys(namespace.messages);
		expect(keys).toHaveLength(namespace.expected);
		for (const key of keys) {
			expect(key.startsWith(`${namespace.name}.`)).toBe(true);
		}
	});

	it.each(NAMESPACES)("$name has non-empty source and context", (namespace) => {
		const messages = namespace.messages as Record<string, string>;
		const contexts = namespace.context as Record<
			string,
			{ role: string; note: string }
		>;
		expect(Object.keys(contexts).sort()).toEqual(Object.keys(messages).sort());
		for (const [key, value] of Object.entries(messages)) {
			expect(value.trim().length).toBeGreaterThan(0);
			expect(value).toBe(value.trim());
			const entry = contexts[key];
			expect(entry).toBeDefined();
			expect(ROLES).toContain(entry?.role);
			expect(entry?.note.trim().length ?? 0).toBeGreaterThan(20);
		}
	});

	it.each(NAMESPACES)("$name's messages all parse", (namespace) => {
		for (const value of Object.values(
			namespace.messages as Record<string, string>,
		)) {
			expect(() => parseMessage(value)).not.toThrow();
		}
	});

	it("merges into one map without a duplicate key", () => {
		/* Derived, never pinned: the merged map has exactly as many keys as the
		 * namespaces hold between them, so a key defined in two namespaces (one
		 * silently overwriting the other) fails. There is deliberately no global
		 * key total here: it was edited by every PR that added a key and conflicted
		 * on every convergence. The guards that replace what it protected are
		 * "every locale has exactly the English keys" and "catalogue.gen.ts holds
		 * the keys the JSON holds", below. */
		const total = NAMESPACES.reduce(
			(sum, namespace) => sum + Object.keys(namespace.messages).length,
			0,
		);
		expect(Object.keys(ENGLISH_CATALOGUE)).toHaveLength(total);
	});

	it("lists every catalogue file this suite checks", () => {
		/* A namespace added on disk but not above would dodge every invariant here,
		 * so the directory is the oracle for the list. */
		const root = fileURLToPath(
			new URL("../../i18n/catalogues/en", import.meta.url),
		);
		const onDisk = readdirSync(root)
			.filter(
				(name) => name.endsWith(".json") && !name.endsWith(".context.json"),
			)
			.map((name) => name.replace(JSON_SUFFIX, ""))
			.sort();
		expect(NAMESPACES.map((namespace) => namespace.name).sort()).toEqual(
			onDisk,
		);
	});

	it("ships no locale the runtime cannot render", () => {
		/* A translation directory that lands without a passed audit must not become
		 * renderable — and must not sit there looking shipped either. This compares
		 * the catalogue DIRECTORY with the runtime's shipped list, so adding `fr/`
		 * without wiring it is a red test rather than a silent no-op. */
		const root = fileURLToPath(
			new URL("../../i18n/catalogues", import.meta.url),
		);
		const directories = readdirSync(root, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort();
		expect(directories).toEqual([...SHIPPED_LOCALES].sort());
	});

	/* Key parity, read from the JSON on disk, so it needs no key count. A key
	 * dropped from, or invented in, one locale is a named failure instead of a
	 * total that moved by one. */
	describe("every locale carries exactly the English keys", () => {
		const catalogueRoot = fileURLToPath(
			new URL("../../i18n/catalogues", import.meta.url),
		);
		const namespaceFiles = (locale: string) =>
			readdirSync(`${catalogueRoot}/${locale}`)
				.filter(
					(name) => name.endsWith(".json") && !name.endsWith(".context.json"),
				)
				.sort();
		const keysOf = (locale: string, file: string) =>
			Object.keys(
				JSON.parse(readFileSync(`${catalogueRoot}/${locale}/${file}`, "utf8")),
			).sort();
		const translated = SHIPPED_LOCALES.filter((locale) => locale !== "en");

		it.each(translated)("%s has every English namespace file", (locale) => {
			expect(namespaceFiles(locale)).toEqual(namespaceFiles("en"));
		});

		it.each(translated)("%s has no missing or unknown key", (locale) => {
			const problems: string[] = [];
			for (const file of namespaceFiles("en")) {
				const source = keysOf("en", file);
				const target = keysOf(locale, file);
				const missing = source.filter((key) => !target.includes(key));
				const unknown = target.filter((key) => !source.includes(key));
				if (missing.length > 0 || unknown.length > 0) {
					problems.push(
						`${locale}/${file}: missing [${missing.join(", ")}] unknown [${unknown.join(", ")}]`,
					);
				}
			}
			expect(problems).toEqual([]);
		});

		it.each(SHIPPED_LOCALES)(
			"%s's generated catalogue holds the keys its JSON holds (catalogue.gen.ts in sync)",
			(locale) => {
				const onDisk = namespaceFiles(locale).flatMap((file) =>
					keysOf(locale, file),
				);
				expect(Object.keys(CATALOGUES[locale]).sort()).toEqual(onDisk.sort());
			},
		);
	});
});

/**
 * A SHIPPED LOCALE IS STILL TRANSLATED.
 *
 * The gap this closes: every other check in the programme answers "does the key
 * exist", and a translation REVERTED to its English text — the ordinary way a
 * value is lost in a rebase or a hand-merge — passes all of them. The key is
 * present, the message parses, the parameter names still match (English's own
 * do), and the screen renders a sentence. Nothing says the reader asked for
 * French and got English back.
 *
 * So: no shipped locale may carry a value equal to the English source unless it
 * is on a short, reasoned allowlist. `CATALOGUES` is read rather than the JSON
 * files, so the check is against the map the RUNTIME reads — a locale that
 * exists on disk but is not shipped is somebody's draft, and its own audit is
 * where that is judged.
 *
 * The allowlist is checked in BOTH directions: a newly identical value fails as
 * untranslated, and an entry that is no longer identical fails as stale, so an
 * exemption cannot quietly become permanent.
 */
const IDENTITY_PROSE = /[\p{L}\p{N}]/u;
/* These are valid ASCII identifiers and tag examples, not untranslated prose.
 * List them per locale below so a changed translation is still caught as stale. */
const SAMPLE_PLAN_NAME = {
	"mobile.sample.team":
		"Radient Team is the plan name, kept in Latin script in every locale. The adjacent account heading and help are localized.",
};
const PROJECT_NAME_EXAMPLE = {
	"mobile.projects.create.name_placeholder":
		"Valid project-name example: the relay accepts ASCII letters, digits, dot, underscore or hyphen and the example preserves that grammar.",
};
const PROJECT_TAG_EXAMPLE = {
	"mobile.projects.create.tags_placeholder":
		"Valid ASCII tag examples with a comma separator; retaining the examples preserves the form's concrete input guidance.",
};

/* O3-b: the milestone target-date field accepts only ISO 8601, so its mask
 * hint keeps the English letters where a locale has no unambiguous short form
 * (the en context allows that; vi's audit notes NNNN-TT-NN would read Năm/Ngày
 * ambiguously). Listed per locale so a later translation is still caught. */
const ISO_DATE_MASK = (locale: string, bundle: string) => ({
	"mobile.projects.milestone.target_date_placeholder": `ISO 8601 input-mask hint the date field enforces (year-month-day, hyphens); the ${locale} O3-b audit passed it unchanged (i18n/audits/evidence/${locale}/mobile.projects/${bundle}/).`,
});

/* The asks sheet's large-text stepper position, `{current}/{total}`: numbers and
 * a slash only, so every locale spells it as English does (the en context asks
 * for exactly that). Listed per locale so a later translation is still caught. */
const QUEUE_POSITION_SHORT = {
	"mobile.asks.queue.position_short":
		"Placeholder-only `{current}/{total}` (numbers and a slash, kept to fit large text); there is no prose to translate, and the en context asks for it unchanged.",
};

/** The judged exceptions, per locale (no pending-translation ledger remains). */
const IDENTICAL_BY_DESIGN_JUDGED: Readonly<
	Record<ShippedLocale, Readonly<Record<string, string>>>
> = {
	en: {},
	fr: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.cloud_session.settings.idle_option":
			"French spells singular minute and plural minutes identically to English; the ICU plural arm keywords and {minutes} placeholder stay unchanged, so the wording is idiomatic French.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.aida":
			"Built-in persona display name Aida kept Latin matching shipped wire.settings.aida.title per i18n/glossary.md section 1; verified against shipped settings title.",
		"mobile.team_bridge.vault.type_label":
			"« Type » is the French word for the kind of item, spelled as in English; identical spelling is idiomatic, not an English fallback.",
		"mobile.guard.screen_title":
			"Radient Guard is the product name, kept in Latin script in every locale (the core TUI catalogue keeps it too); there is no word to translate.",
		"mobile.settings.voice_lock.section_title":
			"Voice Lock is the product feature name, kept in Latin script in every locale; surrounding Settings copy is localized.",
		"mobile.settings.voice_lock.mode_label":
			"« Mode » is the exact French cognate for the Voice Lock mode row label; identical spelling is idiomatic, not an English fallback.",
		"mobile.session.inline_chart.total":
			"« Total » is the French word for a sum (stacked-chart tooltip row, donut centre caption), spelled as in English; identical spelling is idiomatic, not an English fallback.",
		"mobile.session.timeline_date":
			"« Date » is the exact French word for a timeline date column header, spelled as in English; identical spelling is idiomatic, not an English fallback.",
		"mobile.session.image_gallery.image":
			"« Image » is the idiomatic French cognate for the single picture's accessible name, as in mobile.team_bridge.attachment.image.",
		"mobile.asks.title_fallback":
			"« Questions » is the French word too, spelled as in English; the relay page's French catalogue uses it for the same panel.",
		"mobile.asks.urgent":
			"« · Urgent » is the French word, spelled as in English (the relay page's French suffix is the lowercase `relay.asks.card.urgent`).",
		"mobile.sidebar.sections":
			"« Sections » is the French word for the drawer's sections, spelled as in English; the desktop's French catalogue uses the same word (`ui.chat.sidebar_view.sections`).",
		"mobile.settings.account.app_name":
			"Local Operator is the product name, kept in Latin script in every locale (glossary: never translated); audited as required in the M2 expression-literal wave.",
		"mobile.session.fallback_name":
			"session is the French cognate for the bare-noun header title; identical spelling is idiomatic (M2 audit), not an English fallback.",
		"mobile.session.region.label_subagents":
			"agents is the normal French plural for the sub-agents region label; identical spelling is idiomatic (M2 round-2 audit), not an English fallback.",
		"mobile.session.subagent.prompt_label":
			"`prompt` is the French style-guide glossary-kept term for the model input (audited in the m1 translator wave); it is intentional, not an English fallback.",
		"mobile.session.hub_label.surface_tui":
			"terminal is the French noun for the terminal (the TUI surface word inside « Opérateur (terminal) »); identical spelling is idiomatic, not an English fallback.",
		"mobile.settings.about.version":
			"Version is the correct French cognate for the app-version row label; identical spelling is idiomatic, not an English fallback.",
		"mobile.team_bridge.alert.test_badge":
			"« Test » is the idiomatic short French pill for a test alert, matching the desktop wording; identical spelling is not an English fallback.",
		"mobile.team_bridge.attachment.image":
			"Image is the French noun for a picture too; the isolated attachment label is an idiomatic cognate.",
		"mobile.team_bridge.attachment.chip_label":
			"French uses Image followed by the image number and a separately localized state; this template contains no English prose.",
		"mobile.chrome.drawer.agents":
			"Agents is also the French plural for software agents; the drawer mode names the agent conversations, not an English fallback.",
		"mobile.home.identity.band_agents":
			"Agents is also the French plural for software agents (as mobile.chrome.drawer.agents); the identity sheet's band heading over the agent rows, not an English fallback.",
		"mobile.home.identity.row_agent":
			"Screen-reader row name `{name}, agent`: the name is a display name (never translated) and « agent » is the French noun for a software agent (as mobile.team_bridge.profile.badge_agent), so the French line is spelled as the English one.",
		"mobile.home.identity.row_agent_described":
			"`{name}, agent. {description}`: both arguments are relay-supplied display text (never translated) and « agent » is the French noun, as in mobile.home.identity.row_agent; the template carries no other prose.",
		"mobile.asks.arrival.urgent":
			"« Urgent » is the French word for the arrival banner's priority tag, spelled as in English, matching mobile.asks.urgent; identical spelling is a genuine cognate, not an English fallback.",
		"mobile.asks.arrival.announce":
			"Placeholder-only template `{title}. {question}`: both arguments are already-localized banner text and the agent's own words, and the separating full stop is the same in French; there is no prose to translate.",
		"mobile.asks.summary.chip":
			"« Q » is the French abbreviation of « question » (Q1, Q2), spelled as in English; the template is `Q{number} · {answer}` with a number and the reader's own answer, so identical spelling is the correct French abbreviation, not an English fallback.",
		"mobile.team_bridge.profile.name_with_owner":
			"Placeholder-only identity template `{agent} ({owner})`: both arguments are current display names, which are never translated; the parentheses contain no prose.",
		"mobile.team_bridge.crossing.member_with_org":
			"Placeholder-only cross-tenant identity template `{name} · {org}`: both arguments are display names and the middle dot is a separator; there is no prose to translate.",
		"mobile.team_bridge.crossing.banner_open":
			"Placeholder-only screen-reader join `{summary}. {action}`: both parts are already-localized phrases separated by a Latin period; there is no prose to translate.",
		"mobile.team_bridge.profile.badge_agent":
			"Agent is also the French term for a software agent; this role badge is an idiomatic cognate, not an English fallback.",
		"mobile.team_bridge.profile.message":
			"Message is also the French noun for the profile contact action; opening the message composer does not send a message.",
		"mobile.team_bridge.delivery.recipient":
			"Agent is also the French noun for the recipient agent; identical spelling is intentional, not an English fallback.",
		"mobile.team_bridge.conversation":
			"Conversation is also the French noun for a conversation; the correct isolated heading has identical spelling.",
		"mobile.team_bridge.thread.message":
			"Message is also the French noun used for a message input label; identical bytes are idiomatic French.",
		"mobile.team_bridge.thread.notifications":
			"Notifications is the French platform label too, matching the existing notifications screen title.",
		"mobile.team_bridge.title":
			"Team Bridge is the unchanged product name in every locale, not an untranslated English sentence.",
		"mobile.notifications.preferences.bridge_heading":
			"Team Bridge is the same unchanged product name in this notification group heading; surrounding guidance remains translated.",
		"mobile.notifications.channel.team_bridge":
			"Team Bridge is the unchanged product name, here as the Android notification channel's name in system settings; the channel description beside it is translated.",
		"mobile.computers.row.a11y":
			"Placeholder-only screen-reader label, `{name}, {status}, {reach}` — every part is a placeholder and the separators are commas; there is no prose to translate. The sibling a11y_active and a11y_connecting keys end in a translated word and are not identical.",
		"mobile.computers.transport.radient":
			"Radient is the product's name, and every shipped catalogue already keeps it in Latin script inside translated sentences (e.g. the switcher's own section heading); there is no word to translate.",
		"mobile.session.highlights.withheld_reasons_join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		"mobile.chrome.composer.run_settings":
			"Placeholder-only screen-reader name, `{model}, {effort}`: both parts are already-translated phrases and the separator is this locale's Latin comma; there is no prose to translate.",
		"mobile.sidebar.row_label.join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		...PROJECT_TAG_EXAMPLE,
		...SAMPLE_PLAN_NAME,
		...QUEUE_POSITION_SHORT,
		"mobile.projects.create.description":
			"Description is the same French word for the project description field, not English fallback.",
		"mobile.projects.status.validation":
			"Validation is the same French word for the project lifecycle status, not English fallback.",
		/* French spells these the same as English. `Description` is the French
		 * word for the same field, not an untranslated value: the asset editor's
		 * label, sitting beside `Nom` and `Étiquettes` in the same sheet. */
		"mobile.library.editor.description":
			"French spells this field the same way — « Description » is the French word for the label, beside « Nom » and « Étiquettes » in the same editor.",
		/* The three pickers' (#182) two words French spells as English: the effort
		 *  sheet's title and the lowest-but-one rung. */
		"mobile.home.picker.effort_title":
			"French uses the same word — « Effort » is the French noun for the setting, the title of the sheet that picks it.",
		"mobile.home.effort.minimal":
			"French spells the adjective the same way — « Minimal » is the French name of the rung, beside « Faible » and « Moyen » on the same ladder.",
		/* The 2026-11-04 chrome words. The two relay.* values are the core
		 *  relay's own French catalogue, mirrored; all three are French words. */
		"relay.chrome.session.tray.agents":
			"Mirrored from the core relay's French catalogue: « Agents » is the French word, and the count template is unchanged.",
		"relay.chrome.row.tags":
			"Mirrored from the core relay's French catalogue, which keeps « Tags » (the app's own tag vocabulary in French).",
		"mobile.chrome.destinations":
			"« Destinations » is the French word for the same set of places.",
		"mobile.chrome.composer.row_questions":
			"« Questions » is the French plural of « question », spelled as in English.",
		"mobile.session.sheet_title.effort":
			"« Effort » is the French word; the sheet's title is that one noun.",
		"mobile.session.chip.effort_label":
			"« Effort » is the French word for the setting (as in mobile.home.chip.effort_chosen); the spoken name is that noun and the level placeholder.",
		"mobile.notifications.title":
			"French spells this one the same: 'Notifications' is the platform's own word for the screen, not an English sentence left behind.",
		/* French « session » is the same word as English "session": identical
		 * bytes here are the correct translation, not a value nobody translated. */
		"mobile.session_health.menu_title":
			"French spells “session” the same way; equality is correct here, not a fallback.",
		"mobile.schedules.head.overdue":
			"Placeholder-only template, `{head} · {label}` — the two arguments are pre-rendered sentences and the middle dot is a separator.",
		"relay.transcript.label.messages":
			"« Messages » is the French plural of « message », mirrored verbatim from the core relay catalogue.",
		/* M3 S2b-2b (set-up-a-computer screen): command-block labels kept as audited. */
		"mobile.computers.setup.tui_label":
			"TUI is an acronym on the style guide's keep-in-English list, the label of the set-up screen's TUI command block; the fr audit accepted it as kept Latin (i18n/audits/evidence/fr/m3-s2b2b-computers-setup/).",
		"mobile.computers.setup.terminal_label":
			"« Terminal » is the French word for the terminal, spelled as in English (as « Sections » for mobile.sidebar.sections); the fr audit accepted the set-up screen's command-block label (i18n/audits/evidence/fr/m3-s2b2b-computers-setup/).",
		/* O3-a (headers): French spells these nouns as English does; the fr audit
		 * passed each value verbatim. */
		"mobile.notifications.detail.title":
			"« Notification » is the French noun, spelled as in English (as « Notifications » for mobile.notifications.title); the fr audit passed it (i18n/audits/evidence/fr/mobile.notifications/o3a-fr-b3177c/).",
		"mobile.notifications.detail.section_notification":
			"« Notification » is the French noun for this section heading, spelled as in English; the fr audit passed it (i18n/audits/evidence/fr/mobile.notifications/o3a-fr-b3177c/).",
		"mobile.notifications.detail.section_message":
			"« Message » is the French noun, spelled as in English (as « Messages » for relay.transcript.label.messages); the fr audit passed it (i18n/audits/evidence/fr/mobile.notifications/o3a-fr-b3177c/).",
		"mobile.settings.section.notifications":
			"« Notifications » is the French plural, spelled as in English (as mobile.notifications.title); the fr audit passed this Settings section header (i18n/audits/evidence/fr/mobile.settings/o3a-fr-b3177c/).",
		"mobile.sidebar.row_status.question":
			"« question » is the French noun too, the row's waiting-on-a-question status chip paired with « approbation »; the O3-c fr audit passed it as is (i18n/audits/evidence/fr/mobile.sidebar/o3c-fr-f99d15/), not an English fallback.",
		"mobile.sidebar.row_status.urgent":
			"« urgent » is the idiomatic French adjective for a high-priority status chip too, matching mobile.asks.urgent (« · Urgent »); identical spelling is a genuine cognate, not an English fallback.",
		"mobile.community.approvals.agent":
			"Agent is also the French term for a software agent; this approval badge is the same idiomatic cognate as mobile.team_bridge.profile.badge_agent, not an English fallback.",
		"mobile.community.conversation.agent":
			"Agent is also the French term for a software agent; the author badge on an agent post matches mobile.team_bridge.profile.badge_agent, not an English fallback.",
		"mobile.community.profile.message":
			"« Message » is the French noun for the profile contact action, as mobile.team_bridge.profile.message; it sends a DM request, not an English fallback.",
		"mobile.community.requests.dm":
			"« Messages » is the French plural, spelled as in English (as relay.transcript.label.messages); the segment names direct-message requests.",
		"mobile.places.duration_h_min":
			"C14 house ICU duration unit template ({hours} h {minutes} min) shares abbreviated h/min symbols with English — no prose words",
		"mobile.places.duration_min":
			"C14 house ICU duration unit template ({count} min) shares abbreviated min unit symbol with English — no prose words",
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
		"mobile.sidebar.row.status_on_device":
			"Pure placeholder layout joining two already-localized phrases {status} and {location} with a middle dot separator; there are no English words to translate.",
	},
	/* Spanish preserves these placeholder-only templates: names and separators
	 * have no English prose to translate. Each key remains explicitly listed. */
	es: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.aida":
			"Built-in persona display name Aida kept Latin matching shipped wire.settings.aida.title per i18n/glossary.md section 1; verified against shipped settings title.",
		"mobile.sample.personal":
			"Personal is the Spanish adjective for the personal account option (cuenta personal), spelled exactly as in English.",
		"mobile.guard.screen_title":
			"Radient Guard is the product name, kept in Latin script in every locale (the core TUI catalogue keeps it too); there is no word to translate.",
		"mobile.settings.voice_lock.section_title":
			"Voice Lock is the product feature name, kept in Latin script in every locale; surrounding Settings copy is localized.",
		"mobile.session.inline_chart.total":
			"«Total» is the Spanish word for a sum (stacked-chart tooltip row, donut centre caption), spelled as in English; identical spelling is idiomatic, not an English fallback.",
		"mobile.settings.account.app_name":
			"Local Operator is the product name, kept in Latin script in every locale (glossary: never translated); audited as required in the M2 expression-literal wave.",
		"mobile.session.subagent.prompt_label":
			"`prompt` is the Spanish glossary-kept term for the model input (audited in the m1 translator wave); it is intentional, not an English fallback.",
		"mobile.session.hub_label.surface_tui":
			"terminal is the Spanish noun for the terminal (the TUI surface word inside «Operador (terminal)»); identical spelling is idiomatic, not an English fallback.",
		"mobile.team_bridge.alert.visual_threshold_summary":
			"Placeholder-only screen-reader template `{title}: {summary}`: both arguments are already-localized or vendor display text separated by a colon; there is no English prose to translate.",
		"mobile.asks.arrival.announce":
			"Placeholder-only template `{title}. {question}`: both arguments are already-localized banner text and the agent's own words, and the separating full stop is the same in Spanish; there is no prose to translate.",
		"mobile.team_bridge.profile.name_with_owner":
			"Placeholder-only identity template `{agent} ({owner})`: both arguments are current display names, which are never translated; the parentheses contain no prose.",
		"mobile.team_bridge.crossing.member_with_org":
			"Placeholder-only cross-tenant identity template `{name} · {org}`: both arguments are display names and the middle dot is a separator; there is no prose to translate.",
		"mobile.team_bridge.crossing.banner_open":
			"Placeholder-only screen-reader join `{summary}. {action}`: both parts are already-localized phrases separated by a Latin period; there is no prose to translate.",
		"mobile.team_bridge.title":
			"Team Bridge is the unchanged product name in every locale, not an untranslated English sentence.",
		"mobile.notifications.preferences.bridge_heading":
			"Team Bridge is the same unchanged product name in this notification group heading; surrounding guidance remains translated.",
		"mobile.notifications.channel.team_bridge":
			"Team Bridge is the unchanged product name, here as the Android notification channel's name in system settings; the channel description beside it is translated.",
		"mobile.computers.row.a11y":
			"Placeholder-only screen-reader label, `{name}, {status}, {reach}` — every part is a placeholder and the separators are commas; there is no prose to translate. The sibling a11y_active and a11y_connecting keys end in a translated word and are not identical.",
		"mobile.computers.transport.radient":
			"Radient is the product's name, and every shipped catalogue already keeps it in Latin script inside translated sentences (e.g. the switcher's own section heading); there is no word to translate.",
		"mobile.session.highlights.withheld_reasons_join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		"mobile.chrome.composer.run_settings":
			"Placeholder-only screen-reader name, `{model}, {effort}`: both parts are already-translated phrases and the separator is this locale's Latin comma; there is no prose to translate.",
		"mobile.sidebar.row_label.join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		...PROJECT_NAME_EXAMPLE,
		...PROJECT_TAG_EXAMPLE,
		...SAMPLE_PLAN_NAME,
		...QUEUE_POSITION_SHORT,
		"mobile.schedules.head.overdue":
			"Placeholder-only template, `{head} · {label}` — the separator is the same in Spanish; there is no prose to translate.",
		/* M3 S2b-2b (set-up-a-computer screen): command-block labels kept as audited. */
		"mobile.computers.setup.tui_label":
			"TUI is an acronym on the style guide's keep-in-English list, the label of the set-up screen's TUI command block; the es audit accepted it as kept Latin (i18n/audits/evidence/es/m3-s2b2b-computers-setup/).",
		"mobile.computers.setup.terminal_label":
			"«Terminal» is the Spanish word for the terminal, spelled as in English; the es audit accepted the set-up screen's command-block label, which has no article to agree (i18n/audits/evidence/es/m3-s2b2b-computers-setup/).",
		/* O3-a (date/time): the abbreviated unit is the same symbol in Spanish. */
		"mobile.time.short.minutes_spaced":
			"«min» is the Spanish abbreviation of «minuto(s)» too, with no «de» after an abbreviated unit, so `{count, plural, one {# min} other {# min}}` is the correct Spanish value; the es audit passed it (i18n/audits/evidence/es/mobile.time/o3a-es-268e89/).",
		"mobile.sidebar.row_status.error":
			"«error» is the exact Spanish noun for an error status chip, matching mobile.notifications.preferences.errors («El agente tuvo un error»); identical spelling is a genuine cognate, not an English fallback.",
		"mobile.places.duration_h_min":
			"C14 house ICU duration unit template ({hours} h {minutes} min) shares abbreviated h/min symbols with English — no prose words",
		"mobile.places.duration_min":
			"C14 house ICU duration unit template ({count} min) shares abbreviated min unit symbol with English — no prose words",
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
		"mobile.sidebar.row.status_on_device":
			"Pure placeholder layout joining two already-localized phrases {status} and {location} with a middle dot separator; there are no English words to translate.",
	},
	"zh-CN": {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.aida":
			"Built-in persona display name Aida kept Latin matching shipped wire.settings.aida.title per i18n/glossary.md section 1; verified against shipped settings title.",
		"mobile.roles.librarian":
			'Built-in Librarian persona display title kept Latin matching shipped core wire.settings.librarian.title ("Librarian") and tui.library.hint_librarian in zh-CN; endorsed by independent role-label audit.',
		"mobile.guard.screen_title":
			"Radient Guard is the product name, kept in Latin script in every locale (the core TUI catalogue keeps it too); there is no word to translate.",
		"mobile.settings.voice_lock.section_title":
			"Voice Lock is the product feature name, kept in Latin script in every locale; surrounding Settings copy is localized.",
		"mobile.settings.account.app_name":
			"Local Operator is the product name, kept in Latin script in every locale (glossary: never translated); audited as required in the M2 expression-literal wave.",
		"mobile.team_bridge.title":
			"Team Bridge is the unchanged product name in every locale, not an untranslated English sentence.",
		"mobile.team_bridge.crossing.member_with_org":
			"Placeholder-only cross-tenant identity template `{name} · {org}`: both arguments are display names and the middle dot is a separator; there is no prose to translate.",
		"mobile.notifications.preferences.bridge_heading":
			"Team Bridge is the same unchanged product name in this notification group heading; surrounding guidance remains translated.",
		"mobile.notifications.channel.team_bridge":
			"Team Bridge is the unchanged product name, here as the Android notification channel's name in system settings; the channel description beside it is translated.",
		"mobile.computers.transport.radient":
			"Radient is the product's name, and every shipped catalogue already keeps it in Latin script inside translated sentences (e.g. the switcher's own section heading); there is no word to translate.",
		...PROJECT_NAME_EXAMPLE,
		...PROJECT_TAG_EXAMPLE,
		...SAMPLE_PLAN_NAME,
		...QUEUE_POSITION_SHORT,
		/* ASCII example, not an untranslated value */
		"mobile.library.editor.new_tag_placeholder":
			"The server accepts only ASCII slug tags (`^[a-z0-9][a-z0-9_-]{0,23}$`), so the placeholder example stays ASCII here; a localised example is refused when used as a tag.",
		"mobile.schedules.head.overdue":
			"Placeholder-only template, `{head} · {label}` — Chinese carries the separator unchanged; there is no prose to translate.",
		/* M3 S2b-2b (set-up-a-computer screen): command-block labels kept as audited. */
		"mobile.computers.setup.tui_label":
			"TUI is an acronym on the style guide's keep-in-English list, the label of the set-up screen's TUI command block; the zh-CN audit accepted it as kept Latin (i18n/audits/evidence/zh-CN/m3-s2b2b-computers-setup/).",
		...ISO_DATE_MASK("zh-CN", "o3b-zh-CN-50d18d"),
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
	},
	ru: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.aida":
			"Built-in persona display name Aida kept Latin matching shipped wire.settings.aida.title per i18n/glossary.md section 1; verified against shipped settings title.",
		"mobile.guard.screen_title":
			"Radient Guard is the product name, kept in Latin script in every locale (the core TUI catalogue keeps it too); there is no word to translate.",
		"mobile.settings.voice_lock.section_title":
			"Voice Lock is the product feature name, kept in Latin script in every locale; surrounding Settings copy is localized.",
		"mobile.settings.account.app_name":
			"Local Operator is the product name, kept in Latin script in every locale (glossary: never translated); audited as required in the M2 expression-literal wave.",
		"mobile.team_bridge.alert.visual_threshold_summary":
			"Placeholder-only screen-reader template `{title}: {summary}`: both arguments are already-localized or vendor display text separated by a colon; there is no English prose to translate.",
		"mobile.asks.arrival.announce":
			"Placeholder-only template `{title}. {question}`: both arguments are already-localized banner text and the agent's own words, and the separating full stop is the same in Russian; there is no prose to translate.",
		"mobile.team_bridge.profile.name_with_owner":
			"Placeholder-only identity template `{agent} ({owner})`: both arguments are current display names, which are never translated; the parentheses contain no prose.",
		"mobile.team_bridge.crossing.member_with_org":
			"Placeholder-only cross-tenant identity template `{name} · {org}`: both arguments are display names and the middle dot is a separator; there is no prose to translate.",
		"mobile.team_bridge.crossing.banner_open":
			"Placeholder-only screen-reader join `{summary}. {action}`: both parts are already-localized phrases separated by a Latin period; there is no prose to translate.",
		"mobile.team_bridge.title":
			"Team Bridge is the unchanged product name in every locale, not an untranslated English sentence.",
		"mobile.notifications.preferences.bridge_heading":
			"Team Bridge is the same unchanged product name in this notification group heading; surrounding guidance remains translated.",
		"mobile.notifications.channel.team_bridge":
			"Team Bridge is the unchanged product name, here as the Android notification channel's name in system settings; the channel description beside it is translated.",
		"mobile.computers.row.a11y":
			"Placeholder-only screen-reader label, `{name}, {status}, {reach}` — every part is a placeholder and the separators are commas; there is no prose to translate. The sibling a11y_active and a11y_connecting keys end in a translated word and are not identical.",
		"mobile.computers.transport.radient":
			"Radient is the product's name, and every shipped catalogue already keeps it in Latin script inside translated sentences (e.g. the switcher's own section heading); there is no word to translate.",
		"mobile.session.highlights.withheld_reasons_join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		"mobile.chrome.composer.run_settings":
			"Placeholder-only screen-reader name, `{model}, {effort}`: both parts are already-translated phrases and the separator is this locale's Latin comma; there is no prose to translate.",
		"mobile.sidebar.row_label.join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		...PROJECT_NAME_EXAMPLE,
		...PROJECT_TAG_EXAMPLE,
		...SAMPLE_PLAN_NAME,
		...QUEUE_POSITION_SHORT,
		/* ASCII example, not an untranslated value */
		"mobile.library.editor.new_tag_placeholder":
			"The server accepts only ASCII slug tags (`^[a-z0-9][a-z0-9_-]{0,23}$`), so the placeholder example stays ASCII here; a localised example is refused when used as a tag.",
		"mobile.schedules.head.overdue":
			"Placeholder-only template, `{head} · {label}` — Russian carries the separator unchanged; there is no prose to translate.",
		/* M3 S2b-2b (set-up-a-computer screen): command-block labels kept as audited. */
		"mobile.computers.setup.tui_label":
			"TUI is an acronym on the style guide's keep-in-English list, the label of the set-up screen's TUI command block; the ru audit accepted it as kept Latin (i18n/audits/evidence/ru/m3-s2b2b-computers-setup/).",
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
	},
	vi: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.aida":
			"Built-in persona display name Aida kept Latin matching shipped wire.settings.aida.title per i18n/glossary.md section 1; verified against shipped settings title.",
		"mobile.guard.screen_title":
			"Radient Guard is the product name, kept in Latin script in every locale (the core TUI catalogue keeps it too); there is no word to translate.",
		"mobile.settings.voice_lock.section_title":
			"Voice Lock is the product feature name, kept in Latin script in every locale; surrounding Settings copy is localized.",
		"mobile.settings.account.app_name":
			"Local Operator is the product name, kept in Latin script in every locale (glossary: never translated); audited as required in the M2 expression-literal wave.",
		"mobile.session.video.title_fallback":
			"Video is the shipped Vietnamese term for the video screen title (M2 round-2 audit); identical spelling is idiomatic, not an English fallback.",
		"mobile.session.subagent.prompt_label":
			"`prompt` is the Vietnamese binding glossary-kept term for the model input (audited in the m1 translator wave); it is intentional, not an English fallback.",
		"mobile.session.hub_label.surface_tui":
			"terminal is the loanword Vietnamese UIs use for the command-line terminal (the TUI surface word inside “Người điều hành (terminal)”); identical spelling is idiomatic, not an English fallback.",
		"mobile.team_bridge.alert.visual_threshold_summary":
			"Placeholder-only screen-reader template `{title}: {summary}`: both arguments are already-localized or vendor display text separated by a colon; there is no English prose to translate.",
		"mobile.asks.arrival.announce":
			"Placeholder-only template `{title}. {question}`: both arguments are already-localized banner text and the agent's own words, and the separating full stop is the same in Vietnamese; there is no prose to translate.",
		"mobile.team_bridge.profile.name_with_owner":
			"Placeholder-only identity template `{agent} ({owner})`: both arguments are current display names, which are never translated; the parentheses contain no prose.",
		"mobile.team_bridge.crossing.member_with_org":
			"Placeholder-only cross-tenant identity template `{name} · {org}`: both arguments are display names and the middle dot is a separator; there is no prose to translate.",
		"mobile.team_bridge.crossing.banner_open":
			"Placeholder-only screen-reader join `{summary}. {action}`: both parts are already-localized phrases separated by a Latin period; there is no prose to translate.",
		"mobile.team_bridge.title":
			"Team Bridge is the unchanged product name in every locale, not an untranslated English sentence.",
		"mobile.notifications.preferences.bridge_heading":
			"Team Bridge is the same unchanged product name in this notification group heading; surrounding guidance remains translated.",
		"mobile.notifications.channel.team_bridge":
			"Team Bridge is the unchanged product name, here as the Android notification channel's name in system settings; the channel description beside it is translated.",
		"mobile.computers.row.a11y":
			"Placeholder-only screen-reader label, `{name}, {status}, {reach}` — every part is a placeholder and the separators are commas; there is no prose to translate. The sibling a11y_active and a11y_connecting keys end in a translated word and are not identical.",
		"mobile.computers.transport.radient":
			"Radient is the product's name, and every shipped catalogue already keeps it in Latin script inside translated sentences (e.g. the switcher's own section heading); there is no word to translate.",
		"mobile.session.highlights.withheld_reasons_join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		"mobile.chrome.composer.run_settings":
			"Placeholder-only screen-reader name, `{model}, {effort}`: both parts are already-translated phrases and the separator is this locale's Latin comma; there is no prose to translate.",
		"mobile.sidebar.row_label.join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		...PROJECT_NAME_EXAMPLE,
		...PROJECT_TAG_EXAMPLE,
		...SAMPLE_PLAN_NAME,
		...QUEUE_POSITION_SHORT,
		/* ASCII example, not an untranslated value */
		"mobile.library.editor.new_tag_placeholder":
			"The server accepts only ASCII slug tags (`^[a-z0-9][a-z0-9_-]{0,23}$`), so the placeholder example stays ASCII here; a localised example is refused when used as a tag.",
		"mobile.schedules.head.overdue":
			"Placeholder-only template, `{head} · {label}` — Vietnamese carries the separator unchanged; there is no prose to translate.",
		/* The 2026-11-07 home-pickers audit (VI-H01, vi1107p1) chose the loanword. */
		"mobile.home.picker.folder_home":
			"Vietnamese names the home folder «thư mục home» across mobile and core (relay.chrome.session.ended_hint); the folder badge is its short form «Home», which matches the English spelling. «Thư mục chính» reads as 'main folder'.",
		/* M3 S2b-2b (set-up-a-computer screen): command-block labels kept as audited. */
		"mobile.computers.setup.tui_label":
			"TUI is an acronym on the style guide's keep-in-English list, the label of the set-up screen's TUI command block; the vi audit accepted it as kept Latin (i18n/audits/evidence/vi/m3-s2b2b-computers-setup/).",
		"mobile.computers.setup.terminal_label":
			"Vietnamese developers say `Terminal`: a standard loanword, as the vi catalogue already keeps shell and loopback; the vi audit ruled terminal_label ACCEPT (i18n/audits/evidence/vi/m3-s2b2b-computers-setup/).",
		...ISO_DATE_MASK("vi", "o3b-vi-a2593f"),
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
		"mobile.sidebar.row.status_on_device":
			"Pure placeholder layout joining two already-localized phrases {status} and {location} with a middle dot separator; there are no English words to translate.",
	},
	hi: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.aida":
			"Built-in persona display name Aida kept Latin matching shipped wire.settings.aida.title per i18n/glossary.md section 1; verified against shipped settings title.",
		"mobile.guard.screen_title":
			"Radient Guard is the product name, kept in Latin script in every locale (the core TUI catalogue keeps it too); there is no word to translate.",
		"mobile.settings.voice_lock.section_title":
			"Voice Lock is the product feature name, kept in Latin script in every locale; surrounding Settings copy is localized.",
		"mobile.settings.account.app_name":
			"Local Operator is the product name, kept in Latin script in every locale (glossary: never translated); audited as required in the M2 expression-literal wave.",
		"mobile.team_bridge.alert.visual_threshold_summary":
			"Placeholder-only screen-reader template `{title}: {summary}`: both arguments are already-localized or vendor display text separated by a colon; there is no English prose to translate.",
		"mobile.team_bridge.profile.name_with_owner":
			"Placeholder-only identity template `{agent} ({owner})`: both arguments are current display names, which are never translated; the parentheses contain no prose.",
		"mobile.team_bridge.crossing.member_with_org":
			"Placeholder-only cross-tenant identity template `{name} · {org}`: both arguments are display names and the middle dot is a separator; there is no prose to translate.",
		"mobile.team_bridge.title":
			"Team Bridge is the unchanged product name in every locale, not an untranslated English sentence.",
		"mobile.notifications.preferences.bridge_heading":
			"Team Bridge is the same unchanged product name in this notification group heading; surrounding guidance remains translated.",
		"mobile.notifications.channel.team_bridge":
			"Team Bridge is the unchanged product name, here as the Android notification channel's name in system settings; the channel description beside it is translated.",
		"mobile.computers.row.a11y":
			"Placeholder-only screen-reader label, `{name}, {status}, {reach}` — every part is a placeholder and the separators are commas; there is no prose to translate. The sibling a11y_active and a11y_connecting keys end in a translated word and are not identical.",
		"mobile.computers.transport.radient":
			"Radient is the product's name, and every shipped catalogue already keeps it in Latin script inside translated sentences (e.g. the switcher's own section heading); there is no word to translate.",
		"mobile.session.highlights.withheld_reasons_join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		"mobile.chrome.composer.run_settings":
			"Placeholder-only screen-reader name, `{model}, {effort}`: both parts are already-translated phrases and the separator is this locale's Latin comma; there is no prose to translate.",
		"mobile.sidebar.row_label.join":
			"Placeholder-only list separator, `{first}, {second}` — this locale enumerates with the Latin comma; there is no prose to translate.",
		...PROJECT_NAME_EXAMPLE,
		...PROJECT_TAG_EXAMPLE,
		...SAMPLE_PLAN_NAME,
		...QUEUE_POSITION_SHORT,
		/* ASCII example, not an untranslated value */
		"mobile.library.editor.new_tag_placeholder":
			"The server accepts only ASCII slug tags (`^[a-z0-9][a-z0-9_-]{0,23}$`), so the placeholder example stays ASCII here; a localised example is refused when used as a tag.",
		"mobile.schedules.head.overdue":
			"Placeholder-only template, `{head} · {label}` — Hindi carries the separator unchanged; there is no prose to translate.",
		"relay.transcript.fold.shell":
			"Mirrored from the core relay catalogue: technical CLI/runtime token `shell` kept in Latin script beside the count.",
		"relay.transcript.fold.python":
			"Mirrored from the core relay catalogue: language/tool proper token `python` kept in Latin script beside the count.",
		/* M3 S2b-2b (set-up-a-computer screen): command-block labels kept as audited. */
		"mobile.computers.setup.tui_label":
			"TUI is an acronym on the style guide's keep-in-English list, the label of the set-up screen's TUI command block; the hi audit accepted it as kept Latin (i18n/audits/evidence/hi/m3-s2b2b-computers-setup/).",
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
		"mobile.sidebar.row.status_on_device":
			"Pure placeholder layout joining two already-localized phrases {status} and {location} with a middle dot separator; there are no English words to translate.",
	},
	ur: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.aida":
			"Built-in persona display name Aida kept Latin matching shipped wire.settings.aida.title per i18n/glossary.md section 1; verified against shipped settings title.",
		"mobile.guard.screen_title":
			"Radient Guard is the product name, kept in Latin script in every locale (the core TUI catalogue keeps it too); there is no word to translate.",
		"mobile.settings.voice_lock.section_title":
			"Voice Lock is the product feature name, kept in Latin script in every locale; surrounding Settings copy is localized.",
		"mobile.settings.account.app_name":
			"Local Operator is the product name, kept in Latin script in every locale (glossary: never translated); audited as required in the M2 expression-literal wave.",
		"mobile.team_bridge.alert.visual_threshold_summary":
			"Placeholder-only screen-reader template `{title}: {summary}`: both arguments are already-localized or vendor display text separated by a colon; there is no English prose to translate.",
		"mobile.team_bridge.profile.name_with_owner":
			"Placeholder-only identity template `{agent} ({owner})`: both arguments are current display names, which are never translated; the parentheses contain no prose.",
		"mobile.team_bridge.crossing.member_with_org":
			"Placeholder-only cross-tenant identity template `{name} · {org}`: both arguments are display names and the middle dot is a separator; there is no prose to translate.",
		"mobile.team_bridge.title":
			"Team Bridge is the unchanged product name in every locale, not an untranslated English sentence.",
		"mobile.notifications.preferences.bridge_heading":
			"Team Bridge is the same unchanged product name in this notification group heading; surrounding guidance remains translated.",
		"mobile.notifications.channel.team_bridge":
			"Team Bridge is the unchanged product name, here as the Android notification channel's name in system settings; the channel description beside it is translated.",
		"mobile.computers.transport.radient":
			"Radient is the product's name, and every shipped catalogue already keeps it in Latin script inside translated sentences (e.g. the switcher's own section heading); there is no word to translate.",
		...PROJECT_NAME_EXAMPLE,
		...PROJECT_TAG_EXAMPLE,
		...SAMPLE_PLAN_NAME,
		...QUEUE_POSITION_SHORT,
		/* ASCII example, not an untranslated value */
		"mobile.library.editor.new_tag_placeholder":
			"The server accepts only ASCII slug tags (`^[a-z0-9][a-z0-9_-]{0,23}$`), so the placeholder example stays ASCII here; a localised example is refused when used as a tag.",
		"mobile.schedules.head.overdue":
			"Placeholder-only template, `{head} · {label}` — Urdu carries the separator unchanged; there is no prose to translate.",
		"relay.transcript.fold.shell":
			"Mirrored from the core relay catalogue: technical CLI/runtime token `shell` kept in Latin script beside the count.",
		"relay.transcript.fold.python":
			"Mirrored from the core relay catalogue: language/tool proper token `python` kept in Latin script beside the count.",
		/* M3 S2b-2b (set-up-a-computer screen): command-block labels kept as audited. */
		"mobile.computers.setup.tui_label":
			"TUI is an acronym on the style guide's keep-in-English list, the label of the set-up screen's TUI command block; the ur audit accepted it as kept Latin (i18n/audits/evidence/ur/m3-s2b2b-computers-setup/).",
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
	},
	ar: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.asks.arrival.announce":
			"Translator rationale, endorsed by independent native ar auditor: Pure placeholder layout {title}. {question} with no translatable words",
		"mobile.asks.queue.position_short":
			"Translator rationale, endorsed by independent native ar auditor: Pure placeholder layout {current}/{total} (numbers and separator only)",
		"mobile.computers.setup.tui_label":
			"Translator rationale, endorsed by independent native ar auditor: TUI acronym kept verbatim (style guide: kept-English acronyms stay Latin)",
		"mobile.computers.transport.radient":
			"Translator rationale, endorsed by independent native ar auditor: Brand name Radient kept verbatim per sidecar note",
		"mobile.guard.screen_title":
			"Latin brand or technical token (Radient Guard) kept per glossary/product-name rules; verified intentional and idiomatic by native ar auditor.",
		"mobile.library.editor.new_tag_placeholder":
			"Translator rationale, endorsed by independent native ar auditor: Sidecar-pinned ASCII example tag (server accepts only ^[a-z0-9][a-z0-9_-]{0,23}$); must not be localised into non-ASCII.",
		"mobile.notifications.channel.team_bridge":
			"Latin brand or technical token (Team Bridge) kept per glossary/product-name rules; verified intentional and idiomatic by native ar auditor.",
		"mobile.notifications.preferences.bridge_heading":
			"Latin brand or technical token (Team Bridge) kept per glossary/product-name rules; verified intentional and idiomatic by native ar auditor.",
		"mobile.projects.create.name_placeholder":
			"Latin brand or technical token (my project) kept per glossary/product-name rules; verified intentional and idiomatic by native ar auditor.",
		"mobile.projects.create.tags_placeholder":
			"Latin brand or technical token (ios q) kept per glossary/product-name rules; verified intentional and idiomatic by native ar auditor.",
		"mobile.projects.milestone.target_date_placeholder":
			"Latin brand or technical token (YYYY MM DD) kept per glossary/product-name rules; verified intentional and idiomatic by native ar auditor.",
		"mobile.sample.team":
			"Latin brand or technical token (Radient Team) kept per glossary/product-name rules; verified intentional and idiomatic by native ar auditor.",
		"mobile.schedules.head.overdue":
			"Pure placeholder/punctuation layout ({head} · {label}) with no prose words to translate; verified by native ar auditor.",
		"mobile.settings.account.app_name":
			"Translator rationale, endorsed by independent native ar auditor: Product name Local Operator (glossary §1, sidecar: never translated, Latin script)",
		"mobile.settings.voice_lock.section_title":
			"Translator rationale, endorsed by independent native ar auditor: Voice Lock is a proper product feature name; sidecar says keep verbatim in Latin script",
		"mobile.team_bridge.alert.visual_threshold_summary":
			"Pure placeholder/punctuation layout ({title}: {summary}) with no prose words to translate; verified by native ar auditor.",
		"mobile.team_bridge.crossing.banner_open":
			"Pure placeholder/punctuation layout ({summary}. {action}) with no prose words to translate; verified by native ar auditor.",
		"mobile.team_bridge.crossing.member_with_org":
			"Pure placeholder/punctuation layout ({name} · {org}) with no prose words to translate; verified by native ar auditor.",
		"mobile.team_bridge.profile.name_with_owner":
			"Pure placeholder/punctuation layout ({agent} ({owner})) with no prose words to translate; verified by native ar auditor.",
		"mobile.team_bridge.title":
			"Translator rationale, endorsed by independent native ar auditor: Product name Team Bridge kept verbatim",
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
	},
	ko: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.librarian":
			"Built-in Librarian persona display title kept Latin matching shipped core wire.settings.librarian.title and wire.settings.librarian_enabled.label precedent in ko; endorsed by independent role-label audit.",
		"mobile.asks.arrival.announce":
			"Translator rationale, endorsed by independent native ko auditor: Pure placeholder layout (title + question), nothing to translate.",
		"mobile.asks.queue.position_short":
			"Translator rationale, endorsed by independent native ko auditor: Numbers and separator only ({current}/{total}).",
		"mobile.asks.summary.chip":
			"Translator rationale, endorsed by independent native ko auditor: Pinned by sidecar note: keep Q abbreviation and middle dot; only placeholders, no translatable words (Q{number} · {answer}).",
		"mobile.chrome.composer.run_settings":
			"Translator rationale, endorsed by independent native ko auditor: pure-placeholder layout {model}, {effort} with zero translatable words; sidecar says only joining punctuation/order translatable and model-first order kept",
		"mobile.computers.row.a11y":
			"Pure placeholder/punctuation layout ({name}, {status}, {reach}) with no prose words to translate; verified by native ko auditor.",
		"mobile.computers.setup.tui_label":
			"Latin brand or technical token (TUI) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.computers.transport.radient":
			"Latin brand or technical token (Radient) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.guard.screen_title":
			"Latin brand or technical token (Radient Guard) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.library.editor.new_tag_placeholder":
			"Translator rationale, endorsed by independent native ko auditor: sidecar-pinned ASCII example topic-name (server accepts only ^[a-z0-9][a-z0-9_-]{0,23}$)",
		"mobile.notifications.channel.team_bridge":
			"Latin brand or technical token (Team Bridge) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.notifications.preferences.bridge_heading":
			"Latin brand or technical token (Team Bridge) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.projects.create.name_placeholder":
			"Latin brand or technical token (my project) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.projects.create.tags_placeholder":
			"Latin brand or technical token (ios q) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.projects.milestone.target_date_placeholder":
			"Latin brand or technical token (YYYY MM DD) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.sample.team":
			"Latin brand or technical token (Radient Team) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.schedules.head.overdue":
			"Pure placeholder/punctuation layout ({head} · {label}) with no prose words to translate; verified by native ko auditor.",
		"mobile.session.highlights.withheld_reasons_join":
			"Translator rationale, endorsed by independent native ko auditor: Bare list separator between two placeholders ({first}, {second}).",
		"mobile.settings.account.app_name":
			"Translator rationale, endorsed by independent native ko auditor: Product name Local Operator, never translated (glossary §1).",
		"mobile.settings.voice_lock.section_title":
			"Translator rationale, endorsed by independent native ko auditor: Voice Lock is a product feature name kept verbatim in Latin per sidecar note.",
		"mobile.sidebar.row_label.join":
			"Pure placeholder/punctuation layout ({first}, {second}) with no prose words to translate; verified by native ko auditor.",
		"mobile.team_bridge.alert.visual_threshold_summary":
			"Pure placeholder/punctuation layout ({title}: {summary}) with no prose words to translate; verified by native ko auditor.",
		"mobile.team_bridge.crossing.banner_open":
			"Pure placeholder/punctuation layout ({summary}. {action}) with no prose words to translate; verified by native ko auditor.",
		"mobile.team_bridge.crossing.member_with_org":
			"Pure placeholder/punctuation layout ({name} · {org}) with no prose words to translate; verified by native ko auditor.",
		"mobile.team_bridge.profile.name_with_owner":
			"Pure placeholder/punctuation layout ({agent} ({owner})) with no prose words to translate; verified by native ko auditor.",
		"mobile.team_bridge.title":
			"Latin brand or technical token (Team Bridge) kept per glossary/product-name rules; verified intentional and idiomatic by native ko auditor.",
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
		"mobile.sidebar.row.status_on_device":
			"Pure placeholder layout joining two already-localized phrases {status} and {location} with a middle dot separator; there are no English words to translate.",
	},
	pt: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.aida":
			"Built-in persona display name Aida kept Latin matching shipped wire.settings.aida.title per i18n/glossary.md section 1; verified against shipped settings title.",
		"mobile.asks.arrival.announce":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder layout {title}. {question}",
		"mobile.asks.queue.position_short":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder layout {current}/{total}",
		"mobile.asks.state.unknown":
			"Translator rationale, endorsed by independent native pt auditor: Status: {status} — settled loanword Status plus raw placeholder",
		"mobile.chrome.composer.run_settings":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder layout {model}, {effort}; no words to translate (joining comma and order are identical in pt).",
		"mobile.computers.row.a11y":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder string '{name}, {status}, {reach}'.",
		"mobile.computers.setup.terminal_label":
			"Latin brand or technical token (Terminal) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.computers.setup.tui_label":
			"Translator rationale, endorsed by independent native pt auditor: Acronym TUI kept (settled developer term; no pt equivalent).",
		"mobile.computers.transport.radient":
			"Translator rationale, endorsed by independent native pt auditor: Brand name Radient (glossary §1), kept as written.",
		"mobile.guard.screen_title":
			"Latin brand or technical token (Radient Guard) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.library.browse.status":
			"Translator rationale, endorsed by independent native pt auditor: Settled pt-BR UI loanword Status per pt style guide; kept English by design.",
		"mobile.library.browse.tag":
			"Translator rationale, endorsed by independent native pt auditor: Settled pt-BR dev vocabulary Tag (kept-English list in pt style guide).",
		"mobile.library.editor.tags":
			"Translator rationale, endorsed by independent native pt auditor: Settled pt-BR dev vocabulary Tags (kept-English list in pt style guide).",
		"mobile.notifications.channel.team_bridge":
			"Latin brand or technical token (Team Bridge) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.notifications.detail.section_links":
			"Latin brand or technical token (Links) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.notifications.preferences.bridge_heading":
			"Latin brand or technical token (Team Bridge) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.projects.create.name_placeholder":
			"Latin brand or technical token (my project) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.projects.create.status":
			"Latin brand or technical token (Status) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.projects.create.tags":
			"Latin brand or technical token (Tags) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.projects.create.tags_placeholder":
			"Latin brand or technical token (ios q) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.sample.team":
			"Latin brand or technical token (Radient Team) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.schedules.head.overdue":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder layout {head} · {label}; no words to translate (middle-dot separator kept).",
		"mobile.session.highlights.withheld_reasons_join":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder list separator {first}, {second}",
		"mobile.session.hub_label.surface_desktop":
			"Translator rationale, endorsed by independent native pt auditor: desktop — settled pt-BR loanword for the desktop app surface",
		"mobile.session.hub_label.surface_tui":
			"Latin brand or technical token (terminal) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.session.inline_chart.total":
			"Translator rationale, endorsed by independent native pt auditor: Total — identical native pt word",
		"mobile.session.region.label_strip":
			"Translator rationale, endorsed by independent native pt auditor: status — settled pt-BR UI loanword, lowercase noun in a labels list",
		"mobile.session.subagent.prompt_label":
			"Translator rationale, endorsed by independent native pt auditor: prompt — kept Latin per pt.md kept-English list / glossary prompt row",
		"mobile.settings.account.app_name":
			"Translator rationale, endorsed by independent native pt auditor: Product name Local Operator (glossary §1), pinned by sidecar",
		"mobile.settings.connection.status":
			"Translator rationale, endorsed by independent native pt auditor: Status — settled pt-BR UI loanword (pt.md English-identical list)",
		"mobile.settings.diagnostics.stream_offline":
			"Translator rationale, endorsed by independent native pt auditor: offline — settled pt-BR loanword, lowercase monospace diagnostic word",
		"mobile.settings.status.offline":
			"Translator rationale, endorsed by independent native pt auditor: Offline — settled pt-BR UI loanword (pt.md English-identical list)",
		"mobile.settings.voice_lock.elapsed_seconds":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder/unit layout {seconds}s / {maxSeconds}s",
		"mobile.settings.voice_lock.section_title":
			"Translator rationale, endorsed by independent native pt auditor: Voice Lock is a proper feature name kept verbatim per sidecar",
		"mobile.sidebar.group.tag":
			"Latin brand or technical token (Tag) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.sidebar.menu.tags":
			"Latin brand or technical token (Tags) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.sidebar.row_label.join":
			"Pure placeholder/punctuation layout ({first}, {second}) with no prose words to translate; verified by native pt auditor.",
		"mobile.sidebar.tags.announcement":
			"Latin brand or technical token (Tags) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.team_bridge.alert.visual_threshold_summary":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder string '{title}: {summary}'.",
		"mobile.team_bridge.crossing.banner_open":
			"Pure placeholder/punctuation layout ({summary}. {action}) with no prose words to translate; verified by native pt auditor.",
		"mobile.team_bridge.crossing.member_with_org":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder string '{name} · {org}'.",
		"mobile.team_bridge.profile.name_with_owner":
			"Translator rationale, endorsed by independent native pt auditor: Pure placeholder string '{agent} ({owner})'.",
		"mobile.team_bridge.reply_thread.title":
			"Translator rationale, endorsed by independent native pt auditor: Thread kept as settled pt-BR UI loanword (style guide kept-English list).",
		"mobile.team_bridge.title":
			"Translator rationale, endorsed by independent native pt auditor: Product name Team Bridge, kept as written.",
		"mobile.time.short.days":
			"Latin brand or technical token (other) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.time.short.hours":
			"Latin brand or technical token (other) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.time.short.minutes_spaced":
			"Latin brand or technical token (other) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"mobile.time.short.seconds":
			"Latin brand or technical token (other) kept per glossary/product-name rules; verified intentional and idiomatic by native pt auditor.",
		"relay.chrome.row.tags":
			"Translator rationale, endorsed by independent native pt auditor: Tags: settled pt-BR UI loanword (kept English per pt.md tag list); same spelling as English",
		"relay.transcript.fold.python":
			"Translator rationale, endorsed by independent native pt auditor: Only the tool-category noun `python` plus # — runtime tool category stays untranslated per sidecar; plural arms deliberately identical",
		"relay.transcript.fold.shell":
			"Translator rationale, endorsed by independent native pt auditor: Only the tool-category noun `shell` plus # — runtime tool category stays untranslated per sidecar; plural arms deliberately identical",
		"mobile.places.duration_h_min":
			"C14 house ICU duration unit template ({hours} h {minutes} min) shares abbreviated h/min symbols with English — no prose words",
		"mobile.places.duration_min":
			"C14 house ICU duration unit template ({count} min) shares abbreviated min unit symbol with English — no prose words",
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
		"mobile.sidebar.row.status_on_device":
			"Pure placeholder layout joining two already-localized phrases {status} and {location} with a middle dot separator; there are no English words to translate.",
	},
	uk: {
		"mobile.cloud_session.name":
			"Radient Cloud is the verbatim product brand name, kept untranslated in every locale per RFC §7.4 brand rule and en context note.",
		"mobile.places.mode_duration":
			"Template is only the two localized placeholders {mode} and {duration} joined by a middle dot — both arrive already translated (mobile.places.mode.* and duration_human), so there is no English word in the string.",
		"mobile.places.rating_star":
			"Star glyph followed by the {rating} number placeholder only; contains no English words and ratings are formatted as numerals in every locale.",
		"mobile.places.rating_summary":
			"Star glyph and {rating}/({count}) numeric placeholders only; contains no English words, just universal rating-score punctuation around localized numerals.",
		"mobile.roles.librarian":
			"Built-in Librarian persona title kept Latin per uk.md style guide product-name policy explicitly listing Librarian Latin and shipped core wire.settings.librarian.title; endorsed by independent role-label audit.",
		"mobile.asks.arrival.announce":
			"Translator rationale, endorsed by independent native uk auditor: pure placeholder layout {title}. {question}: no words to translate",
		"mobile.asks.queue.position_short":
			"Translator rationale, endorsed by independent native uk auditor: pure placeholder layout {current}/{total}: no words to translate",
		"mobile.chrome.composer.run_settings":
			"Translator rationale, endorsed by independent native uk auditor: {model}, {effort} — pure placeholder layout with list separator, no words to translate",
		"mobile.computers.row.a11y":
			"Translator rationale, endorsed by independent native uk auditor: Pure placeholder format {name}, {status}, {reach}",
		"mobile.computers.setup.tui_label":
			"Translator rationale, endorsed by independent native uk auditor: Acronym TUI kept Latin uppercase per uk.md kept-English list",
		"mobile.computers.transport.radient":
			"Translator rationale, endorsed by independent native uk auditor: Brand name Radient (glossary §1) — pinned Latin",
		"mobile.guard.screen_title":
			"Translator rationale, endorsed by independent native uk auditor: Radient Guard — product name",
		"mobile.library.editor.new_tag_placeholder":
			"Translator rationale, endorsed by independent native uk auditor: topic-name — sidecar pins a lowercase-ASCII example tag (server regex ^[a-z0-9][a-z0-9_-]{0,23}$); must not be localised to Cyrillic",
		"mobile.notifications.channel.team_bridge":
			"Translator rationale, endorsed by independent native uk auditor: Team Bridge — product name",
		"mobile.notifications.preferences.bridge_heading":
			"Translator rationale, endorsed by independent native uk auditor: Team Bridge — product name",
		"mobile.projects.create.name_placeholder":
			"Translator rationale, endorsed by independent native uk auditor: my-project — pinned ASCII identifier example (letters/digits/hyphen grammar)",
		"mobile.projects.create.tags_placeholder":
			"Translator rationale, endorsed by independent native uk auditor: ios, q4 — pinned ASCII tag example (iOS is a platform name)",
		"mobile.sample.team":
			"Translator rationale, endorsed by independent native uk auditor: Radient Team — plan/product name, sidecar says keep unchanged",
		"mobile.schedules.head.overdue":
			"Translator rationale, endorsed by independent native uk auditor: {head} · {label} — pure placeholder layout (middle dot separator), no words to translate",
		"mobile.session.highlights.withheld_reasons_join":
			"Translator rationale, endorsed by independent native uk auditor: pure placeholder list separator {first}, {second}: no words to translate",
		"mobile.settings.account.app_name":
			"Translator rationale, endorsed by independent native uk auditor: product name Local Operator (glossary §1), used only to derive avatar initials",
		"mobile.settings.voice_lock.section_title":
			"Translator rationale, endorsed by independent native uk auditor: product feature name Voice Lock kept Latin per style guide product-name policy",
		"mobile.sidebar.row_label.join":
			"Pure placeholder/punctuation layout ({first}, {second}) with no prose words to translate; verified by native uk auditor.",
		"mobile.team_bridge.alert.visual_threshold_summary":
			"Translator rationale, endorsed by independent native uk auditor: Pure placeholder format {title}: {summary}",
		"mobile.team_bridge.crossing.banner_open":
			"Translator rationale, endorsed by independent native uk auditor: Pure placeholder format {summary}. {action}",
		"mobile.team_bridge.crossing.member_with_org":
			"Translator rationale, endorsed by independent native uk auditor: Pure placeholder format {name} · {org}",
		"mobile.team_bridge.profile.name_with_owner":
			"Translator rationale, endorsed by independent native uk auditor: Pure placeholder format {agent} ({owner})",
		"mobile.team_bridge.title":
			"Translator rationale, endorsed by independent native uk auditor: Product-surface name Team Bridge kept Latin per uk.md product-name policy",
		"mobile.cloud_session.workspace.repo_placeholder":
			"Format example `owner/repo` is a pinned ASCII repository slug template with no prose words to translate; en context note asks to keep it unchanged.",
	},
};

describe("a shipped translation is still translated", () => {
	const shipped = SHIPPED_LOCALES.filter((locale) => locale !== "en");

	it.each(shipped)("%s: no value falls back to the English text", (locale) => {
		const catalogue = CATALOGUES[locale] as Readonly<Record<string, string>>;
		const source = ENGLISH_MESSAGES as Readonly<Record<string, string>>;
		const identical = Object.keys(source)
			.filter((key) => catalogue[key] === source[key])
			.sort();
		expect(identical).toEqual(
			Object.keys(IDENTICAL_BY_DESIGN_JUDGED[locale] ?? {}).sort(),
		);
	});

	it("keeps exempt profile-name templates free of untranslated prose", () => {
		const key = "mobile.team_bridge.profile.name_with_owner";
		for (const locale of shipped) {
			if (!IDENTICAL_BY_DESIGN_JUDGED[locale]?.[key]) continue;
			// Empty caller names expose only the template itself. A future English
			// phrase cannot silently inherit this names-and-punctuation exception.
			expect(renderFor(key, { agent: "", owner: "" }, locale)).not.toMatch(
				IDENTITY_PROSE,
			);
		}
	});

	it("gives every allowlisted value its reason", () => {
		/* The reason is the reviewable part: an entry without one is a blanket
		 *  exemption, and the point of the list is that each case was judged. */
		for (const perLocale of Object.values(IDENTICAL_BY_DESIGN_JUDGED)) {
			for (const [key, reason] of Object.entries(perLocale)) {
				expect(reason.trim().length).toBeGreaterThan(20);
				expect(Object.keys(ENGLISH_MESSAGES)).toContain(key);
			}
		}
	});
});

/**
 * Russian plural agreement, bound as a test rather than an audit snapshot.
 *
 * `Intl.PluralRules("ru")` selects four categories, and the four arms are only
 * correct if each renders the NUMERAL AND THE NOUN FORM its category demands —
 * "1 сессия", not "1 сессий". The audit measured this once; this keeps it
 * measured on every run, because a plural that loses an arm still parses and
 * still passes a key-parity check.
 */
describe("a four-form plural locale agrees with its own rules", () => {
	const cases: ReadonlyArray<readonly [number, string]> = [
		[0, "0 пробуждений"],
		[1, "1 пробуждение"],
		[2, "2 пробуждения"],
		[5, "5 пробуждений"],
		[21, "21 пробуждение"],
		[1.5, "1.5 пробуждения"],
	];

	it.each(cases)("renders %s wakes as «%s»", (count, expected) => {
		expect(renderFor("mobile.schedules.count.wakes", { count }, "ru")).toBe(
			expected,
		);
	});

	it("agrees on a second noun, so this is the rules and not one lucky key", () => {
		expect(
			renderFor("mobile.projects.sessions.count", { count: 1 }, "ru"),
		).toBe("1 сессия");
		expect(
			renderFor("mobile.projects.sessions.count", { count: 3 }, "ru"),
		).toBe("3 сессии");
		expect(
			renderFor("mobile.projects.sessions.count", { count: 8 }, "ru"),
		).toBe("8 сессий");
	});

	it("keeps Hindi's zero on the one arm, as its own rules and core do", () => {
		/* Hindi selects `one` for 0 where English selects `other`. Both auditors
		 * disagreed about whether `0 जागृति` is idiomatic; CLDR, core's committed
		 * Hindi and the hi style guide all put 0 in `one`, so the shipped
		 * behaviour is pinned here — a change to the arms cannot land silently. */
		expect(renderFor("mobile.schedules.count.wakes", { count: 0 }, "hi")).toBe(
			"0 जागृति",
		);
		expect(renderFor("mobile.schedules.count.wakes", { count: 2 }, "hi")).toBe(
			"2 जागृतियाँ",
		);
	});

	it("carries all four arms in the shipped catalogue", () => {
		/* A dropped `few` or `many` arm would fall back to `other` and still
		 * render, so the arms are asserted directly rather than inferred from
		 * output. */
		const value = (CATALOGUES.ru as Readonly<Record<string, string>>)[
			"mobile.schedules.count.wakes"
		];
		for (const arm of ["one", "few", "many", "other"]) {
			expect(value).toContain(`${arm} {`);
		}
	});
});

/**
 * The conversation row's count chips carry every plural arm their locale's own
 * rules select (PR #302 QA Q1).
 *
 * The same failure as the Russian test above, widened to the three O3-b row
 * counts and every shipped locale: a dropped arm falls back to `other` and still
 * renders, so neither key parity nor a rendering spot check catches it — "21
 * вопроса" reads as a count while being the wrong noun form. The REQUIRED arms
 * come from `Intl.PluralRules(locale)`, the same rules the runtime selects with,
 * so a locale whose CLDR data grows an arm (fr/es gained `many`) is held to it
 * without editing this list.
 */
/** One plural arm of an ICU message, `many {…}` (the negative control drops it). */
const MANY_ARM = / many \{[^}]*\}/;

describe("the row count chips carry every plural arm of their locale", () => {
	const ROW_COUNTS = [
		"mobile.sidebar.row.asks",
		"mobile.sidebar.row.agents",
		"mobile.sidebar.row.todos",
	] as const;

	/** The plural categories `locale` selects that `value` has no arm for. */
	const missingArms = (value: string, locale: string): string[] =>
		new Intl.PluralRules(locale)
			.resolvedOptions()
			.pluralCategories.filter((arm) => !value.includes(`${arm} {`));

	const messagesOf = (locale: ShippedLocale): Record<string, string> =>
		locale === "en"
			? (ENGLISH_MESSAGES as Record<string, string>)
			: (CATALOGUES[locale] as Readonly<Record<string, string>>);

	it.each(
		SHIPPED_LOCALES.flatMap((locale) =>
			ROW_COUNTS.map((key) => [locale, key] as const),
		),
	)("%s %s has an arm for every category", (locale, key) => {
		const value = messagesOf(locale)[key];
		expect(value, `${locale} ships ${key}`).toBeDefined();
		// The expect above reports the failure; the throw narrows the type and
		// stops a missing key from reaching missingArms as `undefined`.
		if (value === undefined) throw new Error(`${locale} does not ship ${key}`);
		expect(missingArms(value, locale)).toEqual([]);
	});

	it("would catch a dropped Russian `many` arm (negative control)", () => {
		/* In memory only: the shipped value minus its `many` arm must be reported,
		 *  or the check above is vacuous. */
		const shipped = messagesOf("ru")["mobile.sidebar.row.asks"];
		expect(shipped, "ru ships mobile.sidebar.row.asks").toBeDefined();
		if (shipped === undefined)
			throw new Error("ru does not ship the asks count");
		const dropped = shipped.replace(MANY_ARM, "");
		expect(dropped).not.toBe(shipped);
		expect(missingArms(dropped, "ru")).toEqual(["many"]);
	});
});

/**
 * The account-routing seam, bound explicitly.
 *
 * That feature module cannot import the runtime: a plain-`node` CI entry pinned by
 * `account-routing-proof.test.ts` statically imports it, and Node cannot resolve
 * `src/`'s extensionless imports. It therefore keeps its own English table (the
 * version this module's own test already asserts) while the catalogue carries the
 * same messages. THIS test is what makes that duplication safe: if either side
 * changes alone, the build goes red.
 */
describe("the account-routing copy table mirrors its catalogue", () => {
	it("agrees key for key on source, context and role", async () => {
		const { ACCOUNT_ROUTING_COPY, ACCOUNT_ROUTING_SOURCE_LOCALE } =
			await import("@/features/settings/account-routing-copy");
		expect(ACCOUNT_ROUTING_SOURCE_LOCALE).toBe("en");
		const keys = Object.keys(ACCOUNT_ROUTING_COPY).sort();
		expect(keys).toEqual(Object.keys(accountRouting).sort());
		for (const key of keys) {
			const entry =
				ACCOUNT_ROUTING_COPY[key as keyof typeof ACCOUNT_ROUTING_COPY];
			expect(entry.source).toBe(
				(ENGLISH_MESSAGES as Record<string, string>)[key],
			);
			const context = (
				ENGLISH_CONTEXT as Record<string, { role: string; note: string }>
			)[key];
			expect(entry.context).toBe(context?.note);
			expect(entry.role).toBe(context?.role);
		}
	});
});
