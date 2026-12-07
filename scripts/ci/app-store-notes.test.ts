import { execFileSync, spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	loadAndValidateNotesSet,
	MAX_WHATS_NEW_CHARS,
	normalizeVersion,
	resolveNotesForLocale,
	validateAppStoreNotes,
} from "./app-store-notes.ts";

const SCRIPT = fileURLToPath(new URL("./app-store-notes.ts", import.meta.url));
const REPO_NOTES = fileURLToPath(
	new URL("../../release/app-store-notes.md", import.meta.url),
);

const VALID_SAMPLE = `---
version: 0.2.0
---

View shared conversation images in a full-screen gallery and enjoy faster switching between active sessions.

- Image gallery: tap any image in a conversation to open it full-screen.
- Faster switching: returning to a previous session resumes smoothly with less waiting.
`;

const tempDirs: string[] = [];
function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "lo-app-store-notes-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("app-store-notes schema and plain-text validator", () => {
	it("accepts the committed release/app-store-notes.md file and rejects the unmodified template", () => {
		const raw = readFileSync(REPO_NOTES, "utf8");
		const validated = validateAppStoreNotes(raw);
		expect(validated.version).toMatch(/^\d+\.\d+\.\d+$/);
		expect(validated.bullets.length).toBeGreaterThanOrEqual(1);
		expect(validated.charCount).toBeLessThanOrEqual(MAX_WHATS_NEW_CHARS);

		const templatePath = fileURLToPath(
			new URL("../../.github/APP_STORE_NOTES_TEMPLATE.md", import.meta.url),
		);
		expect(() =>
			validateAppStoreNotes(readFileSync(templatePath, "utf8")),
		).toThrow(/HTML comments/);
	});

	it("enforces freshness against the previous git tag in a real repository", () => {
		const repo = makeTempDir();
		const git = (...args: string[]) =>
			execFileSync("git", args, {
				cwd: repo,
				encoding: "utf8",
				env: {
					...process.env,
					GIT_CONFIG_SYSTEM: "/dev/null",
					GIT_TERMINAL_PROMPT: "0",
					GIT_AUTHOR_NAME: "Test",
					GIT_AUTHOR_EMAIL: "test@example.com",
					GIT_COMMITTER_NAME: "Test",
					GIT_COMMITTER_EMAIL: "test@example.com",
				},
			});
		git("init", "-q");
		const notesPath = join(repo, "app-store-notes.md");
		writeFileSync(notesPath, VALID_SAMPLE, "utf8");
		git("add", "app-store-notes.md");
		git("commit", "-q", "-m", "chore(release): v0.2.0");
		git("tag", "-a", "v0.2.0", "-m", "v0.2.0");

		// Bump only version in frontmatter while keeping identical body -> rejected.
		writeFileSync(
			notesPath,
			VALID_SAMPLE.replace("version: 0.2.0", "version: 0.2.1"),
			"utf8",
		);
		expect(() =>
			loadAndValidateNotesSet({
				notesPath,
				expectedVersion: "0.2.1",
				previousTag: "v0.2.0",
				repoRoot: repo,
			}),
		).toThrow(/identical to the previous release tag/);

		// Update copy for 0.2.1 -> accepted.
		writeFileSync(
			notesPath,
			VALID_SAMPLE.replace("version: 0.2.0", "version: 0.2.1").replace(
				"faster switching between active sessions",
				"smoother reconnection after network drops",
			),
			"utf8",
		);
		const fresh = loadAndValidateNotesSet({
			notesPath,
			expectedVersion: "0.2.1",
			previousTag: "v0.2.0",
			repoRoot: repo,
		});
		expect(fresh.defaultNotes.version).toBe("0.2.1");
	});

	it("accepts a well-formed file and enforces exact version matching", () => {
		const result = validateAppStoreNotes(VALID_SAMPLE, {
			expectedVersion: "v0.2.0",
			previousBody: "Older release summary.\n\n- Bug fixes and polish.",
		});
		expect(result.version).toBe("0.2.0");
		expect(result.bullets).toHaveLength(2);
		expect(result.body).not.toContain("---");
		expect(() =>
			validateAppStoreNotes(VALID_SAMPLE, { expectedVersion: "0.2.1" }),
		).toThrow(/declares version 0\.2\.0, expected 0\.2\.1/);
	});

	it("rejects stale notes identical to the previous tag after whitespace/case normalization", () => {
		const parsed = validateAppStoreNotes(VALID_SAMPLE);
		expect(() =>
			validateAppStoreNotes(VALID_SAMPLE, {
				expectedVersion: "0.2.0",
				previousBody: parsed.body.toUpperCase().replaceAll(" ", "  "),
			}),
		).toThrow(/identical to the previous release tag/);
	});

	it.each([
		[
			"missing frontmatter",
			"Plain summary text here.\n\n- One valid bullet point.\n",
			/start with YAML frontmatter/,
		],
		[
			"v-prefixed frontmatter version",
			VALID_SAMPLE.replace("version: 0.2.0", "version: v0.2.0"),
			/numeric semver/,
		],
		[
			"HTML template comment",
			`<!-- remove me -->\n${VALID_SAMPLE}`,
			/HTML comments/,
		],
		["CRLF line endings", VALID_SAMPLE.replaceAll("\n", "\r\n"), /Unix LF/],
		["missing trailing newline", VALID_SAMPLE.trimEnd(), /trailing newline/],
		[
			"DRAFT marker",
			VALID_SAMPLE.replace("Image gallery:", "DRAFT - Image gallery:"),
			/DRAFT/,
		],
		[
			"angle placeholder",
			VALID_SAMPLE.replace("Image gallery", "<REPLACE label>"),
			/placeholders/,
		],
		[
			"TODO token",
			VALID_SAMPLE.replace("less waiting", "TODO check wording"),
			/placeholders/,
		],
		[
			"TBD token",
			VALID_SAMPLE.replace("less waiting", "TBD check wording"),
			/placeholders/,
		],
		[
			"XXX token",
			VALID_SAMPLE.replace("less waiting", "XXX check wording"),
			/placeholders/,
		],
		[
			"bracketed [TODO] token",
			VALID_SAMPLE.replace("less waiting", "[TODO] check wording"),
			/placeholders/,
		],
		[
			"case-insensitive re-verify placeholder",
			VALID_SAMPLE.replace("less waiting", "Re-Verify before tagging"),
			/placeholders/,
		],
		[
			"extra blank line after closing frontmatter",
			VALID_SAMPLE.replace("---\n\nView shared", "---\n\n\nView shared"),
			/exactly one blank line/,
		],
		[
			"extra blank line at end of file",
			`${VALID_SAMPLE}\n`,
			/extra blank lines at the end/,
		],
		[
			"trailing spaces on final bullet line",
			VALID_SAMPLE.replace("less waiting.\n", "less waiting.   \n"),
			/trailing whitespace/,
		],
		[
			"emoji-only short summary below codepoint floor",
			"---\nversion: 0.2.0\n---\n\n🎉🎉🎉🎉🎉🎉\n\n- A sufficiently descriptive user-facing bullet.\n",
			/summary paragraph is too short/,
		],
		[
			"Markdown bold",
			VALID_SAMPLE.replace("Image gallery", "**Image gallery**"),
			/Markdown emphasis/,
		],
		[
			"Markdown backtick",
			VALID_SAMPLE.replace("full-screen", "`full-screen`"),
			/backticks/,
		],
		[
			"Markdown heading",
			VALID_SAMPLE.replace("View shared", "## View shared"),
			/Markdown headings/,
		],
		[
			"Markdown link",
			VALID_SAMPLE.replace(
				"a full-screen gallery",
				"[gallery](https://example.com)",
			),
			/Markdown links/,
		],
		[
			"conventional commit prefix",
			VALID_SAMPLE.replace("Image gallery:", "feat(session):"),
			/conventional-commit/,
		],
		[
			"PR number",
			VALID_SAMPLE.replace("full-screen.", "full-screen (#452)."),
			/pull request numbers/,
		],
		[
			"commit hash",
			VALID_SAMPLE.replace("full-screen.", "full-screen (3c034dd)."),
			/commit hashes/,
		],
		[
			"GitHub auto-notes heading",
			VALID_SAMPLE.replace("View shared", "What's Changed in"),
			/What's Changed/,
		],
		[
			"GitHub PR URL",
			VALID_SAMPLE.replace(
				"less waiting.",
				"see https://github.com/org/repo/pull/12.",
			),
			/internal GitHub/,
		],
		[
			"too many bullets",
			`${VALID_SAMPLE.trimEnd()}\n${Array.from({ length: 7 }, (_, i) => `- Extra bullet number ${i + 3} with detail.`).join("\n")}\n`,
			/between 1 and 8 bullets/,
		],
		[
			"bullet before summary",
			"---\nversion: 0.2.0\n---\n\n- Not a summary paragraph at all.\n\n- Another bullet here.\n",
			/plain summary paragraph/,
		],
		[
			"summary too short",
			"---\nversion: 0.2.0\n---\n\nShort summary.\n\n- A sufficiently descriptive user-facing bullet.\n",
			/summary paragraph is too short/,
		],
	])("rejects %s", (_label, content, expected) => {
		expect(() => validateAppStoreNotes(content)).toThrow(expected);
	});

	it("rejects body exceeding App Store Connect's 4,000 character cap", () => {
		const longBullet = `- Feature update: ${"a".repeat(260)}`;
		const oversized = `---\nversion: 0.2.0\n---\n\n${"S".repeat(400)}\n\n${Array.from({ length: 16 }, () => longBullet).join("\n")}\n`;
		expect(() => validateAppStoreNotes(oversized)).toThrow(
			/4000-character limit/,
		);
	});

	it("loads locale override files and requires matching version", () => {
		const dir = makeTempDir();
		const defaultPath = join(dir, "app-store-notes.md");
		const frPath = join(dir, "app-store-notes.fr-CA.md");
		writeFileSync(defaultPath, VALID_SAMPLE, "utf8");
		writeFileSync(
			frPath,
			`---\nversion: 0.2.0\n---\n\nOuvrez les images partagées dans une galerie plein écran et changez de session plus rapidement.\n\n- Galerie d'images : touchez une image pour l'afficher en plein écran.\n`,
			"utf8",
		);
		const set = loadAndValidateNotesSet({
			notesPath: defaultPath,
			expectedVersion: "0.2.0",
		});
		expect(resolveNotesForLocale(set, "fr-CA").source).toBe(frPath);
		expect(resolveNotesForLocale(set, "fr-ca").source).toBe(frPath);
		expect(resolveNotesForLocale(set, "en-CA").source).toBe(defaultPath);

		// On case-sensitive filesystems, reject duplicate locale overrides differing only in case.
		const lowerFrPath = join(dir, "app-store-notes.fr-ca.md");
		writeFileSync(
			lowerFrPath,
			`---\nversion: 0.2.0\n---\n\nOuvrez les images partagées dans une galerie plein écran et changez de session plus rapidement.\n\n- Galerie d'images : touchez une image pour l'afficher en plein écran.\n`,
			"utf8",
		);
		const frFiles = readdirSync(dir).filter(
			(f) => f.toLowerCase() === "app-store-notes.fr-ca.md",
		);
		if (frFiles.length > 1) {
			expect(() => loadAndValidateNotesSet({ notesPath: defaultPath })).toThrow(
				/Duplicate locale override files/,
			);
			rmSync(lowerFrPath);
		}

		// Mismatched override version must fail loudly.
		writeFileSync(
			frPath,
			`---\nversion: 0.1.9\n---\n\nOuvrez les images partagées dans une galerie plein écran et changez de session plus rapidement.\n\n- Galerie d'images : touchez une image pour l'afficher en plein écran.\n`,
			"utf8",
		);
		expect(() => loadAndValidateNotesSet({ notesPath: defaultPath })).toThrow(
			/declares version 0\.1\.9, expected 0\.2\.0/,
		);
	});

	it("normalizes tag and bare semver inputs and rejects invalid shapes", () => {
		expect(normalizeVersion("v1.2.3", "--tag")).toBe("1.2.3");
		expect(normalizeVersion("1.2.3", "--version")).toBe("1.2.3");
		expect(() => normalizeVersion("v1.2.3-rc.1", "--tag")).toThrow();
	});

	it("runs directly under Node CLI for --check, --print-body, and --out", () => {
		const dir = makeTempDir();
		const notesPath = join(dir, "app-store-notes.md");
		const outPath = join(dir, "whats-new.txt");
		// Release copy changes with every version; keep the CLI contract independent of it.
		const body = `Find saved conversations more quickly with the updated search filters.

- Search filters: narrow results to conversations you have saved.
`;
		writeFileSync(notesPath, `---\nversion: 0.2.0\n---\n\n${body}`, "utf8");
		const args = [SCRIPT, "--file", notesPath];
		const validArgs = [...args, "--tag", "v0.2.0"];
		const stdout = execFileSync(
			process.execPath,
			[...validArgs, "--check", "--out", outPath],
			{ encoding: "utf8" },
		);
		expect(stdout).toBe(
			`OK ${notesPath}: version=0.2.0 chars=${body.trimEnd().length}/${MAX_WHATS_NEW_CHARS} bullets=1 overrides=0 previousTag=none\n`,
		);
		expect(readFileSync(outPath, "utf8")).toBe(body);
		expect(
			execFileSync(process.execPath, [...validArgs, "--print-body"], {
				encoding: "utf8",
			}),
		).toBe(body);

		const mismatch = spawnSync(
			process.execPath,
			[...args, "--check", "--tag", "v9.9.9"],
			{ encoding: "utf8" },
		);
		expect(mismatch.status).toBe(1);
		expect(mismatch.stderr).toContain(
			"frontmatter declares version 0.2.0, expected 9.9.9",
		);
	});

	it("allows natural lowercase 'todo' prose and concise zh-CN copy", () => {
		const spanish = `---
version: 0.2.0
---

Consulta todo el historial de conversaciones y organiza tus todo lists desde el móvil.

- Búsqueda rápida: encuentra todo lo que necesitas en segundos.
`;
		expect(validateAppStoreNotes(spanish).version).toBe("0.2.0");

		// 17-char summary and 9-char bullet pass via UTF-8 byte floor + codepoint floor.
		const zhCn = `---
version: 0.2.0
---

新增图片全屏浏览，切换会话更流畅。

- 图片画廊：点击全屏
`;
		const parsedZh = validateAppStoreNotes(zhCn);
		expect(parsedZh.version).toBe("0.2.0");
		expect(Array.from(parsedZh.summary).length).toBe(17);
		expect(parsedZh.bullets).toHaveLength(1);
		expect(Array.from(parsedZh.bullets[0] ?? "").length).toBe(9);
	});

	it("handles bare --tag without self-comparing and enforces freshness through symlinked paths", () => {
		const repo = makeTempDir();
		const linkParent = makeTempDir();
		const linkedRepo = join(linkParent, "repo-link");
		symlinkSync(repo, linkedRepo, "dir");

		const git = (...args: string[]) =>
			execFileSync("git", args, {
				cwd: repo,
				encoding: "utf8",
				env: {
					...process.env,
					GIT_CONFIG_SYSTEM: "/dev/null",
					GIT_TERMINAL_PROMPT: "0",
					GIT_AUTHOR_NAME: "Test",
					GIT_AUTHOR_EMAIL: "test@example.com",
					GIT_COMMITTER_NAME: "Test",
					GIT_COMMITTER_EMAIL: "test@example.com",
				},
			});
		git("init", "-q");
		const notesPath = join(repo, "app-store-notes.md");
		writeFileSync(notesPath, VALID_SAMPLE, "utf8");
		git("add", "app-store-notes.md");
		git("commit", "-q", "-m", "chore(release): v0.2.0");
		git("tag", "-a", "v0.2.0", "-m", "v0.2.0");

		// Bare `--tag 0.2.0` must exclude `v0.2.0` instead of self-comparing.
		const bareOut = execFileSync(
			process.execPath,
			[
				SCRIPT,
				"--check",
				"--file",
				join(linkedRepo, "app-store-notes.md"),
				"--tag",
				"0.2.0",
			],
			{ encoding: "utf8" },
		);
		expect(bareOut).toContain("OK ");

		// Stale 0.2.1 read through a symlinked repo path must still fail freshness.
		writeFileSync(
			notesPath,
			VALID_SAMPLE.replace("version: 0.2.0", "version: 0.2.1"),
			"utf8",
		);
		let staleErr = "";
		try {
			execFileSync(
				process.execPath,
				[
					SCRIPT,
					"--check",
					"--file",
					join(linkedRepo, "app-store-notes.md"),
					"--tag",
					"v0.2.1",
				],
				{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
			);
		} catch (error) {
			const e = error as { status: number; stderr: string };
			expect(e.status).toBe(1);
			staleErr = e.stderr;
		}
		expect(staleErr).toContain("identical to the previous release tag");
	});

	it("rejects unknown CLI flags, positional args, and conflicting --tag/--version", () => {
		for (const args of [
			[SCRIPT, "--check", "--file", REPO_NOTES, "--tags", "v9.9.9"],
			[SCRIPT, "--check", REPO_NOTES],
			[
				SCRIPT,
				"--check",
				"--file",
				REPO_NOTES,
				"--tag",
				"v0.1.6",
				"--version",
				"0.1.6",
			],
		]) {
			let status = 0;
			try {
				execFileSync(process.execPath, args, {
					encoding: "utf8",
					stdio: ["ignore", "pipe", "pipe"],
				});
			} catch (error) {
				status = (error as { status: number }).status;
			}
			expect(status).toBe(1);
		}
	});
});
