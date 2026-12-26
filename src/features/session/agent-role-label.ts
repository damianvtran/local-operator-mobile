import { t } from "@/i18n";

/**
 * Display label for a built-in role/agent ID in the reader's language, or the
 * input byte-for-byte for anything else (custom profile names like
 * `changelog-writer`, personal names, team names, `""`).
 *
 * Only the human-facing label is localized: the canonical wire `agent` ID sent
 * to the runtime stays unchanged English. Keys are literal `t()` arguments so
 * `CatalogueKey` typechecks each one and no dynamic template string can ask for
 * a key that does not exist.
 *
 * `t()` resolves `preferredLocale()` at call time without subscribing: callers
 * must render under `useLocaleFrame()` subscription (or include `language` in
 * their memo dependency arrays) so a live locale switch repaints the label.
 */
export function agentRoleLabel(agentOrRole: string): string {
	switch (agentOrRole) {
		case "task":
			return t("mobile.roles.task");
		case "aida":
			return t("mobile.roles.aida");
		case "architect":
			return t("mobile.roles.architect");
		case "coder":
			return t("mobile.roles.coder");
		case "copy-reviewer":
			return t("mobile.roles.copy_reviewer");
		case "designer":
			return t("mobile.roles.designer");
		case "librarian":
			return t("mobile.roles.librarian");
		case "manager":
			return t("mobile.roles.manager");
		case "qa-tester":
			return t("mobile.roles.qa_tester");
		case "reviewer":
			return t("mobile.roles.reviewer");
		case "scout":
			return t("mobile.roles.scout");
		case "tui-designer":
			return t("mobile.roles.tui_designer");
		case "ux-reviewer":
			return t("mobile.roles.ux_reviewer");
		default:
			return agentOrRole;
	}
}
