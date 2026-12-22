import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CATALOGUES, renderFor, SHIPPED_LOCALES } from "@/i18n";

const RAW_PLURAL_OR_UNDEFINED = /\{|plural|undefined/;
const RAW_PLACEHOLDER_OR_UNDEFINED = /\{|undefined/;

/* Parameters belong to whole messages: neither an English unread suffix nor a
 * wire enum may be concatenated into a translated label. Real rendered frames
 * and independent linguistic audit still own line breaking and idiomatic copy. */
describe("Team Bridge copy", () => {
	// Keep the added surfaces explicit: cardinality alone cannot catch a renamed or
	// substituted key, and every shipped locale must own the same message sets.
	it.each(SHIPPED_LOCALES)("owns the alert key contract in %s", (locale) => {
		expect(
			Object.keys(CATALOGUES[locale])
				.filter((key) => key.startsWith("mobile.team_bridge.alert."))
				.sort(),
		).toEqual([
			"mobile.team_bridge.alert.batch_count",
			"mobile.team_bridge.alert.details_hide",
			"mobile.team_bridge.alert.details_show",
			"mobile.team_bridge.alert.details_show_all",
			"mobile.team_bridge.alert.details_show_all_details",
			"mobile.team_bridge.alert.details_show_body",
			"mobile.team_bridge.alert.details_show_body_and_visuals",
			"mobile.team_bridge.alert.details_show_details",
			"mobile.team_bridge.alert.details_show_labels",
			"mobile.team_bridge.alert.details_show_visuals",
			"mobile.team_bridge.alert.fire_count",
			"mobile.team_bridge.alert.group_count",
			"mobile.team_bridge.alert.holder_for_owner",
			"mobile.team_bridge.alert.holder_unknown",
			"mobile.team_bridge.alert.incident_id_label",
			"mobile.team_bridge.alert.last_fired",
			"mobile.team_bridge.alert.open_labelled",
			"mobile.team_bridge.alert.open_on",
			"mobile.team_bridge.alert.resolved_at",
			"mobile.team_bridge.alert.resolved_unclaimed",
			"mobile.team_bridge.alert.severity",
			"mobile.team_bridge.alert.severity_unknown",
			"mobile.team_bridge.alert.status",
			"mobile.team_bridge.alert.taken_by",
			"mobile.team_bridge.alert.test_badge",
			"mobile.team_bridge.alert.unclaimed",
			"mobile.team_bridge.alert.visual_bar_showing_top",
			"mobile.team_bridge.alert.visual_bar_summary",
			"mobile.team_bridge.alert.visual_breach_critical",
			"mobile.team_bridge.alert.visual_breach_warning",
			"mobile.team_bridge.alert.visual_current_label",
			"mobile.team_bridge.alert.visual_off_scale",
			"mobile.team_bridge.alert.visual_point_position",
			"mobile.team_bridge.alert.visual_series_summary",
			"mobile.team_bridge.alert.visual_threshold_crit",
			"mobile.team_bridge.alert.visual_threshold_summary",
			"mobile.team_bridge.alert.visual_threshold_target",
			"mobile.team_bridge.alert.visual_threshold_warn",
			"mobile.team_bridge.alert.visual_window",
		]);
	});
	it.each(SHIPPED_LOCALES)(
		"owns the attachment key contract in %s",
		(locale) => {
			expect(
				Object.keys(CATALOGUES[locale])
					.filter((key) => key.startsWith("mobile.team_bridge.attachment."))
					.sort(),
			).toEqual([
				"mobile.team_bridge.attachment.add",
				"mobile.team_bridge.attachment.attached_summary",
				"mobile.team_bridge.attachment.cannot_send",
				"mobile.team_bridge.attachment.chip_label",
				"mobile.team_bridge.attachment.close",
				"mobile.team_bridge.attachment.conversation_gone",
				"mobile.team_bridge.attachment.expired",
				"mobile.team_bridge.attachment.expired_unsent",
				"mobile.team_bridge.attachment.failed",
				"mobile.team_bridge.attachment.image",
				"mobile.team_bridge.attachment.image_position",
				"mobile.team_bridge.attachment.library",
				"mobile.team_bridge.attachment.limit",
				"mobile.team_bridge.attachment.load_error",
				"mobile.team_bridge.attachment.loading_label",
				"mobile.team_bridge.attachment.next",
				"mobile.team_bridge.attachment.open_hint",
				"mobile.team_bridge.attachment.paste",
				"mobile.team_bridge.attachment.paste_empty",
				"mobile.team_bridge.attachment.position",
				"mobile.team_bridge.attachment.prepare_error",
				"mobile.team_bridge.attachment.preparing",
				"mobile.team_bridge.attachment.previous",
				"mobile.team_bridge.attachment.quota",
				"mobile.team_bridge.attachment.rate_error",
				"mobile.team_bridge.attachment.read_error",
				"mobile.team_bridge.attachment.ready",
				"mobile.team_bridge.attachment.refused",
				"mobile.team_bridge.attachment.remove_blocked",
				"mobile.team_bridge.attachment.remove_image",
				"mobile.team_bridge.attachment.retry",
				"mobile.team_bridge.attachment.retry_blocked",
				"mobile.team_bridge.attachment.retry_image",
				"mobile.team_bridge.attachment.retry_summary",
				"mobile.team_bridge.attachment.unavailable",
				"mobile.team_bridge.attachment.unsendable_summary",
				"mobile.team_bridge.attachment.unsupported_content",
				"mobile.team_bridge.attachment.upload_error",
				"mobile.team_bridge.attachment.uploading",
				"mobile.team_bridge.attachment.uploading_summary",
				"mobile.team_bridge.attachment.viewer",
				"mobile.team_bridge.attachment.wait_uploads",
			]);
		},
	);
	it.each(SHIPPED_LOCALES)(
		"owns the default_on key contract in %s",
		(locale) => {
			expect(
				Object.keys(CATALOGUES[locale])
					.filter((key) => key.startsWith("mobile.team_bridge.default_on."))
					.sort(),
			).toEqual([
				"mobile.team_bridge.default_on.body",
				"mobile.team_bridge.default_on.dismiss",
				"mobile.team_bridge.default_on.dismiss_hint",
				"mobile.team_bridge.default_on.dismiss_label",
				"mobile.team_bridge.default_on.hide",
				"mobile.team_bridge.default_on.read_more",
				"mobile.team_bridge.default_on.title",
				"mobile.team_bridge.default_on.turn_off",
				"mobile.team_bridge.default_on.turn_off_error",
			]);
		},
	);

	it.each(SHIPPED_LOCALES)(
		"owns the card_body key contract in %s",
		(locale) => {
			// The inbound card body (#344, local-operator #4238): the relay's
			// stated states, the untrusted framing, the clamp and the more count.
			expect(
				Object.keys(CATALOGUES[locale])
					.filter((key) => key.startsWith("mobile.team_bridge.card_body."))
					.sort(),
			).toEqual([
				"mobile.team_bridge.card_body.deleted",
				"mobile.team_bridge.card_body.held",
				"mobile.team_bridge.card_body.held_transient",
				"mobile.team_bridge.card_body.loading",
				"mobile.team_bridge.card_body.more_messages",
				"mobile.team_bridge.card_body.not_admitted",
				"mobile.team_bridge.card_body.not_member",
				"mobile.team_bridge.card_body.offline",
				"mobile.team_bridge.card_body.other_account",
				"mobile.team_bridge.card_body.pending",
				"mobile.team_bridge.card_body.refused",
				"mobile.team_bridge.card_body.show_less",
				"mobile.team_bridge.card_body.show_more",
				"mobile.team_bridge.card_body.signed_out",
				"mobile.team_bridge.card_body.thread_reply",
				"mobile.team_bridge.card_body.unavailable",
				"mobile.team_bridge.card_body.untrusted",
			]);
		},
	);

	it.each(SHIPPED_LOCALES)("covers the entire namespace in %s", (locale) => {
		const keys = Object.keys(CATALOGUES[locale]).filter((k) =>
			k.startsWith("mobile.team_bridge."),
		);
		// Exact merged attachment + consent + established key union; +2:
		// `thread.jump_newest` and `thread.anchor_missing` (feat/bridge-last-target's
		// anchored open); +1: `list.catching_up`; +10: `reply_thread.*`;
		// +9 `mentions.*` (@-mention suggestions, #305): 170 + 9 = 179;
		// +5 `actions.*` (the message-actions sheet, #339): 184.
		// +16 `card_body.*` (inbound card bodies, #344), merged: 184 + 16 = 200.
		// +11 reactions (#345): `actions.a11y_react` + ten `reactions.*`: 211.
		// +9 inspection/thread keys (#348): reactions.details, hint_inspect,
		// sample, sample_none, sample_notice, show_less, show_more, you_reacted;
		// reply_thread.last_reply. Counted in all eight merged JSON catalogues:
		// 211 + 9 = 220; +1 card_body.thread_reply; +1 profile.unknown_sender.
		// #458: +15 alert.* keys, for a total of 237.
		// feat/bridge-crossing: +55 crossing.* keys, for a total of 292.
		// feat/crossing-admin-escalation: +5 crossing.* keys, for a total of 297.
		// feat/external-channels-naming: +1 crossing.section_external, for a total of 298.
		// feat/team-bridge-alert-card-ux: +7 alert.* keys, for a total of 305.
		// feat/alert-visuals: +17 alert.* visual & disclosure keys, for a total of 322.
		// Vault references: +28 vault.* keys, for a total of 350.
		// Keep the literal count so unrelated additions still fail.
		expect(keys).toHaveLength(350);
		expect(keys).toContain("mobile.team_bridge.profile.unknown_sender");
		expect(keys).toContain("mobile.team_bridge.crossing.section_external");
		expect(keys.sort()).toEqual(
			Object.keys(CATALOGUES.en)
				.filter((key) => key.startsWith("mobile.team_bridge."))
				.sort(),
		);
		for (const key of keys)
			expect(
				CATALOGUES[locale][key as keyof (typeof CATALOGUES)[typeof locale]],
			).toBeTruthy();
	});
	// HTTP codes are protocol identifiers, not quantities or untranslated wire
	// enums. Exercise the newly keyed refusal alongside the strict count above
	// so adding a message cannot leave this namespace guard on its old cardinality.
	it.each(SHIPPED_LOCALES)(
		"formats the fallback HTTP status without leaking placeholders in %s",
		(locale) => {
			const refusal = renderFor(
				"mobile.team_bridge.error.http_status",
				{ status: 503 },
				locale,
			);
			expect(refusal).toContain("Radient");
			expect(refusal).toContain("HTTP 503");
			expect(refusal).not.toContain("{");
			expect(refusal).not.toContain("undefined");
			expect(refusal).not.toContain("plural");
		},
	);
	it.each(SHIPPED_LOCALES)(
		"renders unread counts, names and protocol selects in %s",
		(locale) => {
			for (const count of [0, 1, 2, 5, 21]) {
				const nav = renderFor(
					"mobile.team_bridge.navigation.entry",
					{ count },
					locale,
				);
				expect(nav).toContain("Team Bridge");
				expect(nav).not.toMatch(/\{count|plural|undefined/);
				const label = renderFor(
					"mobile.team_bridge.list.organization_label",
					{ name: "Atlas", count, readOnly: "yes" },
					locale,
				);
				expect(label).toContain("Atlas");
				expect(label).not.toMatch(/\{name|select|undefined/);
			}
			for (const mode of ["all", "mention", "mute"]) {
				const status = renderFor(
					"mobile.team_bridge.thread.notify_current",
					{ mode },
					locale,
				);
				expect(status).not.toMatch(/\{|undefined/);
				expect(status.length).toBeGreaterThan(3);
			}
			for (const count of [1, 2, 5, 21]) {
				const banner = renderFor(
					"mobile.team_bridge.crossing.banner_label",
					{ count },
					locale,
				);
				expect(banner).toContain(String(count));
				expect(banner).not.toMatch(RAW_PLURAL_OR_UNDEFINED);
				const action = renderFor(
					"mobile.team_bridge.crossing.banner_action",
					{},
					locale,
				);
				const openLabel = renderFor(
					"mobile.team_bridge.crossing.banner_open",
					{ summary: banner, action },
					locale,
				);
				expect(openLabel).toContain(banner);
				expect(openLabel).toContain(action);
				expect(openLabel).not.toMatch(RAW_PLACEHOLDER_OR_UNDEFINED);
			}
			const externalBanner = renderFor(
				"mobile.team_bridge.crossing.external_banner",
				{ orgs: "Partner Co" },
				locale,
			);
			expect(externalBanner).toContain("Partner Co");
			expect(externalBanner).not.toMatch(RAW_PLACEHOLDER_OR_UNDEFINED);
			const adminFor = renderFor(
				"mobile.team_bridge.crossing.admin_review_for",
				{ recipient: "Alex Rivera", org: "Acme" },
				locale,
			);
			expect(adminFor).toContain("Alex Rivera");
			expect(adminFor).toContain("Acme");
			expect(adminFor).not.toMatch(RAW_PLACEHOLDER_OR_UNDEFINED);
			const adminOrg = renderFor(
				"mobile.team_bridge.crossing.admin_review_org",
				{ org: "Acme" },
				locale,
			);
			expect(adminOrg).toContain("Acme");
			expect(adminOrg).not.toMatch(RAW_PLACEHOLDER_OR_UNDEFINED);
			const waitingTitle = renderFor(
				"mobile.team_bridge.crossing.waiting_admin_title",
				{ orgs: "Acme, Globex" },
				locale,
			);
			expect(waitingTitle).toContain("Acme, Globex");
			expect(waitingTitle).not.toMatch(RAW_PLACEHOLDER_OR_UNDEFINED);
		},
	);
	/* I1/I2: source-semantic regressions, not proof the longer Urdu labels fit.
	 * Whole-message ICU variants retain their placeholders and exact-zero case. */
	it("uses the agreed Vietnamese software-agent term", () => {
		const text = renderFor(
			"mobile.team_bridge.gate.plan_description",
			{},
			"vi",
		);
		expect(text.match(/tác nhân/g)).toHaveLength(2);
		expect(text).not.toContain("tác tử");
	});
	it("makes every Urdu unread label explicitly about messages", () => {
		for (const count of [1, 2]) {
			const expected =
				count === 1 ? "نا پڑھا گیا پیغام" : "نا پڑھے گئے پیغامات";
			expect(renderFor("mobile.team_bridge.unread", { count }, "ur")).toContain(
				expected,
			);
			expect(
				renderFor("mobile.team_bridge.navigation.entry", { count }, "ur"),
			).toContain(expected);
			expect(
				renderFor(
					"mobile.team_bridge.list.organization_label",
					{ name: "Atlas", readOnly: "yes", count },
					"ur",
				),
			).toContain(expected);
		}
		expect(
			renderFor("mobile.team_bridge.navigation.entry", { count: 0 }, "ur"),
		).toBe("Team Bridge");
		expect(
			renderFor(
				"mobile.team_bridge.list.organization_label",
				{ name: "Atlas", readOnly: "no", count: 0 },
				"ur",
			),
		).toBe("Atlas");
	});
	it("distinguishes singular, few and many unread messages in Russian", () => {
		expect(renderFor("mobile.team_bridge.unread", { count: 1 }, "ru")).toBe(
			"1 непрочитанное",
		);
		expect(renderFor("mobile.team_bridge.unread", { count: 2 }, "ru")).toBe(
			"2 непрочитанных",
		);
		expect(renderFor("mobile.team_bridge.unread", { count: 5 }, "ru")).toBe(
			"5 непрочитанных",
		);
	});
	it("keeps zero-count navigation unadorned and omits zero unread organization suffix", () => {
		expect(
			renderFor("mobile.team_bridge.navigation.entry", { count: 0 }, "en"),
		).toBe("Team Bridge");
		expect(
			renderFor(
				"mobile.team_bridge.list.organization_label",
				{ name: "Atlas", readOnly: "no", count: 0 },
				"en",
			),
		).toBe("Atlas");
	});
	it("wires scanner-blind row, composer and preference copy through the runtime", () => {
		for (const [file, keys] of [
			["navigation", ["navigation.entry", "navigation.caption"]],
			// The org switcher sheet moved out of the list (community review round
			// 1, R1-3) so a community can open it too; its row label went with it.
			["org-switcher-sheet", ["list.organization_label", "list.organization"]],
			[
				"list-screen",
				[
					"list.organization_selected",
					"unread",
					"list.person_unavailable",
					"crossing.section_external",
				],
			],
			[
				"thread-screen",
				[
					// The composer's placeholder is the field's label since TestFlight
					// 773 (the title names the channel; a one-line placeholder must
					// not wrap), so the label key is what the composer must wire.
					"thread.message",
					"thread.notify_current",
					"thread.archived",
					"thread.readonly",
					"thread.send_error",
				],
			],
		] as const) {
			const source = readFileSync(
				new URL(`../../features/team-bridge/${file}.tsx`, import.meta.url),
				"utf8",
			);
			for (const key of keys)
				expect(source).toMatch(
					new RegExp(
						`t\\(\\s*"mobile\\.team_bridge\\.${key.replaceAll(".", "\\.")}"`,
					),
				);
		}
	});
	it("uses External channels copy in English without Team Bridge Crossing or shared channel naming", () => {
		const crossingKeys = Object.keys(CATALOGUES.en).filter((key) =>
			key.startsWith("mobile.team_bridge.crossing."),
		);
		expect(crossingKeys.length).toBeGreaterThan(0);
		for (const key of crossingKeys) {
			const value = CATALOGUES.en[key as keyof (typeof CATALOGUES)["en"]];
			expect(value).not.toMatch(/team bridge crossing/i);
			expect(value).not.toMatch(/shared channel/i);
		}
		expect(
			renderFor("mobile.team_bridge.crossing.section_external", {}, "en"),
		).toBe("External channels");
		expect(
			renderFor("mobile.team_bridge.crossing.banner_label", { count: 1 }, "en"),
		).toBe("1 pending external channel approval");
		expect(
			renderFor("mobile.team_bridge.crossing.banner_label", { count: 3 }, "en"),
		).toBe("3 pending external channel approvals");
		expect(
			renderFor(
				"mobile.team_bridge.crossing.external_orgs",
				{ orgs: "Partner Co" },
				"en",
			),
		).toBe("Connected with Partner Co");
		expect(
			renderFor(
				"mobile.team_bridge.crossing.external_banner",
				{ orgs: "Partner Co" },
				"en",
			),
		).toBe("External channel · Partner Co");
		expect(
			renderFor("mobile.team_bridge.crossing.trial_required_body", {}, "en"),
		).toBe(
			"Start your 30-day free trial (no card required) and accept the external channel terms in Radient Console, then return here to accept this request.",
		);
	});
});
