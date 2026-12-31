import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	AUDIT_PROBES_FILENAME,
	AuditRefused,
	type CapturedAuditProbe,
	runAudit,
} from "./audit.ts";
import type { AuditNode, AuditState } from "./checks.ts";

const TOKENS_PATH = resolve(
	import.meta.dirname,
	"../../design/tokens/tokens.json",
);

function makeNode(over: Partial<AuditNode> = {}): AuditNode {
	return {
		index: 0,
		tag: "button",
		path: "div#root > button#continue",
		ancestors: [],
		rect: { x: 16, y: 40, w: 120, h: 48 },
		visibleRect: { x: 16, y: 40, w: 120, h: 48 },
		paintedRect: { x: 16, y: 40, w: 120, h: 48 },
		ownText: "Continue",
		text: "Continue",
		style: { fontSize: "16px", fontWeight: "400" },
		colour: "rgb(242, 237, 227)",
		background: "rgb(29, 27, 23)",
		ownBackground: "rgb(29, 27, 23)",
		position: "static",
		display: "block",
		overflowX: "visible",
		overflowY: "visible",
		textOverflow: "clip",
		whiteSpace: "normal",
		scrollWidth: 120,
		scrollHeight: 48,
		clientWidth: 120,
		clientHeight: 48,
		borderWidth: 0,
		padding: { top: 0, bottom: 0, left: 0, right: 0 },
		margin: { top: 0, bottom: 0, left: 0, right: 0 },
		rowGap: 0,
		columnGap: 0,
		scrollLeft: 0,
		testId: "continue-btn",
		clippedAway: false,
		escapedClip: false,
		ariaHidden: false,
		inModalDialog: false,
		modalRoot: null,
		ownInk: true,
		interactive: true,
		disabled: false,
		isControl: true,
		childImages: 0,
		containerText: "Continue",
		controlText: "Continue",
		hasGlyph: false,
		semanticColour: "",
		semanticBackground: "",
		semanticBorder: "",
		...over,
	} as AuditNode;
}

/** Minimal valid DOM+AX geometry that produces real measured U-01/U-06 rows and
 *  triggers U-06 horizontal overflow when `docScrollWidth > 320` without Chrome. */
function makeCapturedProbe(
	name: string,
	docScrollWidth: number,
): CapturedAuditProbe {
	const geometry = {
		nodes: [makeNode()],
		platform: "ios",
		scale: "100",
		url: "http://127.0.0.1:1/clean?lo-theme=dark&lo-text-scale=1",
		viewport: { width: 320, height: 568, dpr: 2 },
		document: {
			scrollWidth: docScrollWidth,
			clientWidth: 320,
			scrollHeight: 568,
			clientHeight: 568,
			bodyScrollWidth: docScrollWidth,
		},
		insets: { top: 20, bottom: 0, left: 0, right: 0 },
		textScale: "100",
		theme: "dark",
	} as unknown as AuditState;
	return {
		name,
		frame: `${name}.png`,
		requestedUrl: "http://127.0.0.1:1/clean?lo-theme=dark&lo-text-scale=1",
		insetsOverride: { applied: true, reason: null },
		reading: {
			path: "/clean",
			testIds: [],
			visibleTestIds: [],
		},
		openerOutcomes: [],
		ax: [],
		geometry,
	};
}

function writeManifestFixture(
	dir: string,
	records: Array<{ name: string; screen: string; state: string }>,
	probes?: CapturedAuditProbe[],
): string {
	mkdirSync(dir, { recursive: true });
	const manifestPath = join(dir, "manifest.json");
	if (probes !== undefined) {
		writeFileSync(
			join(dir, AUDIT_PROBES_FILENAME),
			`${probes.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
		);
	}
	const manifest = {
		meta: {
			buildDir: dir,
			repoRoot: resolve(import.meta.dirname, "../.."),
			relay: null,
			scenario: null,
			...(probes !== undefined
				? { auditProbesFile: AUDIT_PROBES_FILENAME }
				: {}),
		},
		records: records.map((rec) => ({
			name: rec.name,
			screen: rec.screen,
			state: rec.state,
			device: "iphone-se",
			theme: "dark",
			scale: "100",
			path: `/${rec.state}`,
			viewport: { width: 320, height: 568, dpr: 2 },
			insets: { top: 20, bottom: 0, left: 0, right: 0 },
			ready: false,
			frames: [{ file: `${rec.name}.png` }],
		})),
	};
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
	return manifestPath;
}

describe("audit captured-probe scoring and row replay (--save-rows / --from-rows)", () => {
	it("scores captured audit-probes.ndjson directly without Chrome and supports --save-rows / --from-rows + --blind", async () => {
		const dir = mkdtempSync(join(tmpdir(), "lo-audit-probes-test-"));
		try {
			const defectName = "path--defects__defects__iphone-se__dark__100";
			const cleanName = "path--clean__clean__iphone-se__dark__100";
			const manifestPath = writeManifestFixture(
				dir,
				[
					{ name: defectName, screen: "path:/defects", state: "defects" },
					{ name: cleanName, screen: "path:/clean", state: "clean" },
				],
				[makeCapturedProbe(defectName, 480), makeCapturedProbe(cleanName, 320)],
			);

			const savedRowsPath = join(dir, "saved-rows.json");
			const baseline = await runAudit({
				manifest: manifestPath,
				out: join(dir, "out-baseline"),
				checks: ["U-01", "U-06"],
				tokens: TOKENS_PATH,
				settleMs: 0,
				cellTimeoutMs: 5000,
				blind: [],
				quiet: true,
				saveRows: savedRowsPath,
			});

			expect(existsSync(savedRowsPath)).toBe(true);
			expect(baseline.cells).toBe(2);
			expect(baseline.measured).toBeGreaterThan(0);
			// Defect cell triggers U-06 overflow (480px > 320px); clean cell passes.
			const u06Fails = baseline.rows.filter(
				(row) => row.check === "U-06" && row.verdict === "FAIL",
			);
			expect(u06Fails.length).toBeGreaterThan(0);
			expect(u06Fails.every((row) => row.screen === "path:/defects")).toBe(
				true,
			);

			// Replay full manifest with --from-rows (unblinded) — exact row/verdict parity.
			const replayed = await runAudit({
				manifest: manifestPath,
				out: join(dir, "out-replayed"),
				checks: ["U-01", "U-06"],
				tokens: TOKENS_PATH,
				settleMs: 0,
				cellTimeoutMs: 5000,
				blind: [],
				quiet: true,
				fromRows: savedRowsPath,
			});
			expect(replayed.failures).toBe(baseline.failures);
			expect(replayed.measured).toBe(baseline.measured);
			expect(replayed.rows).toEqual(baseline.rows);

			// Replay subset (clean-only manifest) using the same saved rows.
			const cleanDir = join(dir, "clean-only");
			const cleanManifest = writeManifestFixture(cleanDir, [
				{ name: cleanName, screen: "path:/clean", state: "clean" },
			]);
			const cleanReport = await runAudit({
				manifest: cleanManifest,
				out: join(dir, "out-clean"),
				checks: ["U-01", "U-06"],
				tokens: TOKENS_PATH,
				settleMs: 0,
				cellTimeoutMs: 5000,
				blind: [],
				quiet: true,
				fromRows: savedRowsPath,
			});
			expect(cleanReport.cells).toBe(1);
			expect(cleanReport.failures).toBe(0);

			// Replay with --blind U-06 silences U-06 FAIL rows to PASS with `blind: "U-06"`.
			const blinded = await runAudit({
				manifest: manifestPath,
				out: join(dir, "out-blinded"),
				checks: ["U-01", "U-06"],
				tokens: TOKENS_PATH,
				settleMs: 0,
				cellTimeoutMs: 5000,
				blind: ["U-06"],
				quiet: true,
				fromRows: savedRowsPath,
			});
			expect(blinded.failures).toBe(0);
			expect(
				blinded.rows.some(
					(row) =>
						row.check === "U-06" &&
						row.verdict === "PASS" &&
						row.blind === "U-06",
				),
			).toBe(true);

			// Saved file stays unblinded even when read back.
			const savedJson = JSON.parse(readFileSync(savedRowsPath, "utf8")) as {
				rows: Array<{ check: string; verdict: string; recordName?: string }>;
			};
			expect(
				savedJson.rows.some(
					(row) =>
						row.check === "U-06" &&
						row.verdict === "FAIL" &&
						row.recordName === defectName,
				),
			).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses --from-rows when the file does not exist or omits a manifest record", async () => {
		const dir = mkdtempSync(join(tmpdir(), "lo-audit-replay-refuse-"));
		try {
			const manifestPath = writeManifestFixture(dir, [
				{
					name: "path--missing__missing__iphone-se__dark__100",
					screen: "path:/missing",
					state: "missing",
				},
			]);

			await expect(
				runAudit({
					manifest: manifestPath,
					out: join(dir, "out-missing-file"),
					checks: ["U-06"],
					tokens: TOKENS_PATH,
					settleMs: 0,
					cellTimeoutMs: 5000,
					blind: [],
					quiet: true,
					fromRows: join(dir, "does-not-exist.json"),
				}),
			).rejects.toThrow(AuditRefused);

			const partialRows = join(dir, "partial-rows.json");
			writeFileSync(
				partialRows,
				JSON.stringify({
					rows: [
						{
							recordName: "some-other-record",
							check: "U-06",
							verdict: "PASS",
							screen: "path:/other",
							state: "other",
							device: "iphone-se",
							theme: "dark",
							scale: "100",
						},
					],
				}),
			);

			await expect(
				runAudit({
					manifest: manifestPath,
					out: join(dir, "out-missing-record"),
					checks: ["U-06"],
					tokens: TOKENS_PATH,
					settleMs: 0,
					cellTimeoutMs: 5000,
					blind: [],
					quiet: true,
					fromRows: partialRows,
				}),
			).rejects.toThrow(/has no saved rows for manifest record/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
