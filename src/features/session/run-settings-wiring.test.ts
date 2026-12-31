import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * SOURCE CHECK on the session screen's run-settings picks (operator report:
 * "can't change the model/effort after I send the message").
 *
 * The screen has no Node renderer (`vitest.config.ts`), so the hand-off is
 * pinned in source, as `slash-wiring.test.ts` does. Its `onPickModel` /
 * `onPickEffort` returned early while `composer.sending || resume.busy`, which
 * dropped the press without a word for as long as a send was in flight — on a
 * reopened chat the whole cold boot. The hook now owns ordering
 * (`use-composer-echo.test.ts` drives it through the real composer), so the
 * screen must hand every pick straight to it.
 */
/** The source with comments removed (the screen's own comment names the
 *  removed gate) and whitespace collapsed. */
const read = (path: string) =>
	readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/^\s*\/\/.*$/gm, "")
		.replace(/\s+/g, " ");

describe("the session screen's run-settings picks", () => {
	it("hands every pick to the model lane, with no in-flight gate", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		const sheet = screen.slice(screen.indexOf("<SessionRunSettingsSheet"));
		const props = sheet.slice(0, sheet.indexOf("<FolderPicker"));
		const pickModel = props.slice(props.indexOf("onPickModel="));
		const pickEffort = props.slice(props.indexOf("onPickEffort="));
		// Each path must hand off immediately. The Cloud branch must return
		// before the local command: checking mere presence misses a double send.
		expect(
			pickModel.startsWith(
				"onPickModel={(model) => { if (isCloudRoute) { cloudSettings.selectModel(model); return; } void storedModel.selectModel(model)",
			),
		).toBe(true);
		expect(
			pickEffort.startsWith(
				"onPickEffort={(effort) => { if (isCloudRoute) { cloudSettings.selectEffort(effort); return; } void storedModel.selectEffort(effort, selectedModel)",
			),
		).toBe(true);
		expect(props).not.toContain("composer.sending");
		expect(props).not.toContain("resume.busy");
	});

	/* PR #466 MAJOR-1: the hook's reopen hand-off is disarmed by a refused
	 * prompt only if the composer reports the failure to it; the hook test's
	 * host wires it, so pin the screen to the same wiring. */
	it("reports every failed send to the model lane", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		const composer = screen.slice(screen.indexOf("useComposer({"));
		expect(composer.slice(0, composer.indexOf("});"))).toContain(
			"onSendFailed: storedModel.sendFailed,",
		);
	});
});
