import { afterEach, describe, expect, it } from "vitest";

import { agentRoleLabel } from "@/features/session/agent-role-label";
import {
	CATALOGUES,
	renderFor,
	resetLocaleSource,
	setLocaleSource,
} from "@/i18n";

/** The 13 canonical IDs ↔ literal `mobile.roles.*` keys ↔ English source text. */
const BUILT_IN = [
	["task", "mobile.roles.task", "Task"],
	["aida", "mobile.roles.aida", "Aida"],
	["architect", "mobile.roles.architect", "Architect"],
	["coder", "mobile.roles.coder", "Coder"],
	["copy-reviewer", "mobile.roles.copy_reviewer", "Copy Reviewer"],
	["designer", "mobile.roles.designer", "Designer"],
	["librarian", "mobile.roles.librarian", "Librarian"],
	["manager", "mobile.roles.manager", "Manager"],
	["qa-tester", "mobile.roles.qa_tester", "QA tester"],
	["reviewer", "mobile.roles.reviewer", "Reviewer"],
	["scout", "mobile.roles.scout", "Scout"],
	["tui-designer", "mobile.roles.tui_designer", "TUI Designer"],
	["ux-reviewer", "mobile.roles.ux_reviewer", "UX Reviewer"],
] as const;

let restoreCatalogue: (() => void) | null = null;

/** Non-en `mobile.roles.json` hold Phase A English scaffolds until the translator
 *  wave lands, so live-locale tests override `fr` values in memory (never on
 *  disk) and restore them in `afterEach`. */
function stubFrenchRoles(): ReadonlyMap<string, string> {
	const catalogue = CATALOGUES.fr as Record<string, string>;
	const saved = new Map<string, string>();
	const sentinels = new Map<string, string>();
	for (const [, key, en] of BUILT_IN) {
		saved.set(key, catalogue[key] as string);
		const sentinel = `FR-SENTINEL ${en}`;
		sentinels.set(key, sentinel);
		catalogue[key] = sentinel;
	}
	restoreCatalogue = () => {
		for (const [key, value] of saved) catalogue[key] = value;
	};
	return sentinels;
}

afterEach(() => {
	restoreCatalogue?.();
	restoreCatalogue = null;
	resetLocaleSource();
});

describe("agentRoleLabel", () => {
	it("maps all 13 canonical IDs to their literal mobile.roles.* keys under en", () => {
		setLocaleSource(() => "en");
		for (const [id, key, english] of BUILT_IN) {
			expect(agentRoleLabel(id)).toBe(english);
			expect(agentRoleLabel(id)).toBe(renderFor(key, {}, "en"));
		}
	});

	it("defaults to English source before any locale frame arrives", () => {
		resetLocaleSource();
		expect(agentRoleLabel("coder")).toBe("Coder");
		expect(agentRoleLabel("copy-reviewer")).toBe("Copy Reviewer");
	});

	it("returns non-built-in and empty strings byte-identical unchanged", () => {
		setLocaleSource(() => "fr");
		stubFrenchRoles();
		const passthrough = [
			"changelog-writer",
			"Jordan Alvarez",
			"release-crew",
			"coder-custom",
			"",
			// Exact case and exact canonical ID only: labels, underscore key
			// segments and surrounding whitespace are not wire role IDs.
			"Coder",
			"qa_tester",
			"coder ",
			// Prototype keys and team-prefixed slugs must also pass through untouched.
			"__proto__",
			"constructor",
			"toString",
			"team:foo",
		];
		for (const input of passthrough) {
			expect(agentRoleLabel(input)).toBe(input);
		}
	});

	it("resolves against preferredLocale() at call time, never at import time", () => {
		const sentinels = stubFrenchRoles();
		setLocaleSource(() => "en");
		expect(agentRoleLabel("coder")).toBe("Coder");
		expect(agentRoleLabel("ux-reviewer")).toBe("UX Reviewer");

		setLocaleSource(() => "fr");
		for (const [id, key] of BUILT_IN) {
			expect(agentRoleLabel(id)).toBe(sentinels.get(key));
		}
		expect(agentRoleLabel("changelog-writer")).toBe("changelog-writer");

		// Unshipped preference falls back to English source, not the key.
		setLocaleSource(() => "ja");
		expect(agentRoleLabel("coder")).toBe("Coder");
		expect(agentRoleLabel("ux-reviewer")).toBe("UX Reviewer");
	});
});
