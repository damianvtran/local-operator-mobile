#!/usr/bin/env node
/**
 * Validate and extract hand-written App Store "What's New" release notes.
 *
 *     node scripts/ci/app-store-notes.ts --check
 *     node scripts/ci/app-store-notes.ts --check --tag v0.1.6
 *     node scripts/ci/app-store-notes.ts --check --version 0.1.6 --previous-tag v0.1.5
 *     node scripts/ci/app-store-notes.ts --tag v0.1.6 --out "$RUNNER_TEMP/whats-new.txt"
 *     node scripts/ci/app-store-notes.ts --tag v0.1.6 --print-body
 *
 * The canonical authoring source is `release/app-store-notes.md`, paired with
 * `.github/APP_STORE_NOTES_TEMPLATE.md`. Optional per-locale overrides live
 * beside it as `release/app-store-notes.<locale>.md` (for example,
 * `release/app-store-notes.fr-CA.md`).
 *
 * Why a dedicated validated file rather than auto-generated commit logs:
 * App Store Connect renders "What's New" as plain text on the public product
 * page, and a previous release's text cannot be reused silently across tags.
 * Requiring `version: X.Y.Z` in frontmatter plus plain-text and freshness
 * checks catches stale notes, Markdown syntax, template placeholders, and
 * developer commit jargon before CI spends macOS build minutes.
 *
 * Run directly by Node 24+ (type-stripping, zero third-party dependencies).
 */

import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

/** Default path relative to the repository root. */
export const DEFAULT_NOTES_PATH = "release/app-store-notes.md";

/** App Store Connect's hard character cap for `appStoreVersionLocalizations.whatsNew`. */
export const MAX_WHATS_NEW_CHARS = 4_000;

/** Schema bounds documented in `.github/APP_STORE_NOTES_TEMPLATE.md`. */
export const MIN_SUMMARY_CHARS = 20;
/** Floor in Unicode code points so compact non-Latin scripts (e.g. zh-CN) pass on UTF-8 bytes without letting 2 emojis pass. */
export const MIN_SUMMARY_CODEPOINTS = 8;
export const MAX_SUMMARY_CHARS = 400;
export const MIN_BULLETS = 1;
export const MAX_BULLETS = 8;
export const MIN_BULLET_CHARS = 10;
export const MIN_BULLET_CODEPOINTS = 4;
export const MAX_BULLET_CHARS = 280;

const SEMVER = /^\d+\.\d+\.\d+$/;
const TAG_PATTERN = /^v(\d+\.\d+\.\d+)$/;
const FRONTMATTER_KEY = /^version:\s*(\S+)\s*$/;
const TRAILING_HORIZONTAL_WS = /[ \t]+$/;
const LOCALE_OVERRIDE =
	/^app-store-notes\.([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.md$/;

/** Return true if `text` carries any ASCII control character other than `\n`. */
function hasControlChar(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if ((code < 0x20 && code !== 0x0a) || code === 0x7f) return true;
	}
	return false;
}

/** Markdown constructs App Store Connect shows literally instead of formatting. */
const MARKDOWN_HEADING = /^#{1,6}\s/m;
const MARKDOWN_BOLD_OR_UNDERLINE = /\*\*|__/;
const MARKDOWN_BACKTICK = /`/;
const MARKDOWN_LINK = /\[[^\]\n]+\]\([^)\n]+\)/;
const MARKDOWN_FENCE = /^```/m;

/** Template placeholders, draft banners, and HTML comment markers. */
const HTML_COMMENT = /<!--|-->/;
const DRAFT_MARKER = /(?:^|\n)\s*DRAFT\b|\bDRAFT\s*[—:-]/;
const PLACEHOLDER_ANGLE =
	/<(?:REPLACE|TODO|ONE|SHORT|WHAT|NEXT|VERSION|TAG)[^>\n]*>/i;
// Keep TODO/TBD/XXX case-sensitive so natural Spanish/Portuguese ("todo") and
// English ("todo lists") prose pass; only `re-verify` is case-insensitive.
const PLACEHOLDER_TOKEN = /\b(?:TODO|TBD|XXX)\b|\[TODO\]/;
const PLACEHOLDER_REVERIFY = /\bre-verify\b/i;

/** Developer-facing commit and GitHub changelog artefacts. */
const AUTO_NOTES_HEADING = /\bWhat's Changed\b/;
const CONVENTIONAL_PREFIX =
	/(?:^|\n)(?:-\s+)?(?:feat|fix|perf|refactor|docs|build|ci|chore|test|style|revert)(?:\([^)\n]+\))?!?:\s/;
const PR_REFERENCE = /(?:^|[\s(])#\d+\b/;
const COMMIT_SHA_PAREN = /\([0-9a-f]{7,40}\)/;
const GITHUB_INTERNAL_URL =
	/https?:\/\/github\.com\/[^\s]+\/(?:pull|commit|compare)\//i;

export type ValidatedAppStoreNotes = {
	version: string;
	body: string;
	summary: string;
	bullets: string[];
	charCount: number;
};

export type ValidateOptions = {
	/** Required exact `X.Y.Z` version (from the tag being released). */
	expectedVersion?: string;
	/** Rendered plain-text body from the previous release tag, when present. */
	previousBody?: string | null;
	/** Label included in error messages so the caller knows which file failed. */
	fileLabel?: string;
};

/** Normalize a tag (`v1.2.3`) or bare semver (`1.2.3`) to `X.Y.Z`. */
export function normalizeVersion(input: string, flagName: string): string {
	const trimmed = input.trim();
	const fromTag = TAG_PATTERN.exec(trimmed);
	if (fromTag?.[1]) return fromTag[1];
	if (SEMVER.test(trimmed)) return trimmed;
	throw new Error(
		`${flagName} "${input}" must be vMAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH.`,
	);
}

/** Collapse whitespace and case for duplicate-body comparison across tags. */
function normalizeForComparison(text: string): string {
	return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Parse YAML frontmatter and body without validating copy rules.
 * Keeps failure collection centralized in `validateAppStoreNotes`.
 */
export function splitFrontmatter(raw: string): {
	version: string | null;
	body: string;
	errors: string[];
} {
	const errors: string[] = [];
	if (raw.includes("\r")) {
		errors.push("use Unix LF line endings (found CR / CRLF characters)");
	}
	const text = raw.replace(/\r\n?/g, "\n");
	if (HTML_COMMENT.test(text)) {
		errors.push(
			"remove HTML comments (`<!-- ... -->`), including the template guidance block",
		);
	}

	const lines = text.split("\n");
	if (lines[0] !== "---") {
		errors.push(
			"file must start with YAML frontmatter fenced by `---` (line 1: `---`, line 2: `version: X.Y.Z`, line 3: `---`)",
		);
		return { version: null, body: text.trim(), errors };
	}

	const closeIndex = lines.indexOf("---", 1);
	if (closeIndex === -1) {
		errors.push("frontmatter is missing its closing `---` line");
		return { version: null, body: "", errors };
	}

	const headerLines = lines
		.slice(1, closeIndex)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	let version: string | null = null;
	if (headerLines.length === 0) {
		errors.push("frontmatter must declare `version: X.Y.Z`");
	}
	for (const line of headerLines) {
		const match = FRONTMATTER_KEY.exec(line);
		if (!match) {
			errors.push(
				`unsupported frontmatter entry "${line}" (only \`version: X.Y.Z\` is allowed)`,
			);
			continue;
		}
		if (version !== null) {
			errors.push("duplicate `version:` entry in frontmatter");
			continue;
		}
		const candidate = match[1] ?? "";
		if (!SEMVER.test(candidate)) {
			errors.push(
				`frontmatter \`version: ${candidate}\` must be numeric semver X.Y.Z (no leading "v" or suffix)`,
			);
			continue;
		}
		version = candidate;
	}

	const rest = lines.slice(closeIndex + 1);
	if (rest.length === 0 || rest[0] !== "") {
		errors.push(
			"leave one blank line after the closing `---` frontmatter line",
		);
	}
	const bodyLines = rest[0] === "" ? rest.slice(1) : rest.slice();
	// Strip the single empty element produced by the required trailing LF.
	if (text.endsWith("\n") && bodyLines.length > 0 && bodyLines.at(-1) === "") {
		bodyLines.pop();
	}
	if (bodyLines.length > 0 && bodyLines[0] === "") {
		errors.push(
			"leave exactly one blank line after the closing `---` frontmatter line",
		);
	}
	if (bodyLines.length > 1 && bodyLines.at(-1) === "") {
		errors.push("remove extra blank lines at the end of the file");
	}
	while (bodyLines.length > 0 && bodyLines[0] === "") bodyLines.shift();
	while (bodyLines.length > 0 && bodyLines.at(-1) === "") bodyLines.pop();

	const body = bodyLines.join("\n");
	return { version, body, errors };
}

/**
 * Validate `release/app-store-notes.md` (or a locale override) against the
 * template schema, App Store Connect plain-text rules, version binding, and
 * cross-release freshness. Reports every violation in one error so a releasing
 * agent can fix the file in a single pass.
 */
export function validateAppStoreNotes(
	raw: string,
	options: ValidateOptions = {},
): ValidatedAppStoreNotes {
	const label = options.fileLabel ?? DEFAULT_NOTES_PATH;
	const { version, body, errors } = splitFrontmatter(raw);

	if (raw.includes("\n") && !raw.endsWith("\n")) {
		errors.push("file must end with a single trailing newline");
	}

	if (options.expectedVersion !== undefined) {
		const expected = normalizeVersion(
			options.expectedVersion,
			"--version / --tag",
		);
		if (version !== null && version !== expected) {
			errors.push(
				`frontmatter declares version ${version}, expected ${expected} — write fresh user-facing notes for ${expected} in ${label} before releasing (see .github/APP_STORE_NOTES_TEMPLATE.md)`,
			);
		}
	}

	if (body.length === 0) {
		errors.push(
			"body is empty; include a 1-2 sentence summary paragraph and 1-8 user-facing `- ` bullets",
		);
	}

	if (hasControlChar(body)) {
		errors.push("body contains disallowed control characters");
	}

	if (body.includes("\n\n\n")) {
		errors.push(
			"collapse multiple consecutive blank lines to a single blank line",
		);
	}

	const rawBodyLines = body.length > 0 ? body.split("\n") : [];
	for (let i = 0; i < rawBodyLines.length; i++) {
		const line = rawBodyLines[i] ?? "";
		if (TRAILING_HORIZONTAL_WS.test(line)) {
			errors.push(`body line ${i + 1} has trailing whitespace`);
		}
	}

	// Plain-text / placeholder / developer-leak checks.
	if (DRAFT_MARKER.test(body)) {
		errors.push("remove `DRAFT` marker before publishing to the App Store");
	}
	if (
		PLACEHOLDER_ANGLE.test(body) ||
		PLACEHOLDER_TOKEN.test(body) ||
		PLACEHOLDER_REVERIFY.test(body)
	) {
		errors.push(
			"replace template placeholders (`<...>`, `TODO`, `TBD`, `XXX`, `re-verify`) with real user-facing notes",
		);
	}
	if (MARKDOWN_FENCE.test(body)) {
		errors.push(
			"remove fenced code blocks (`` ``` ``); App Store What's New is plain text",
		);
	}
	if (MARKDOWN_HEADING.test(body)) {
		errors.push(
			"remove Markdown headings (`# ...`); App Store What's New is plain text",
		);
	}
	if (MARKDOWN_BOLD_OR_UNDERLINE.test(body)) {
		errors.push(
			"remove Markdown emphasis (`**` / `__`); App Store What's New is plain text",
		);
	}
	if (MARKDOWN_BACKTICK.test(body)) {
		errors.push(
			"remove inline code backticks (`` ` ``); App Store What's New is plain text",
		);
	}
	if (MARKDOWN_LINK.test(body)) {
		errors.push(
			"remove Markdown links (`[label](url)`); App Store What's New is plain text",
		);
	}
	if (AUTO_NOTES_HEADING.test(body)) {
		errors.push(
			"do not paste GitHub auto-generated `What's Changed` notes; write simplified user-facing prose",
		);
	}
	if (CONVENTIONAL_PREFIX.test(body)) {
		errors.push(
			"do not paste conventional-commit prefixes (`feat:`, `fix:`, `chore:`, etc.); rewrite in plain user-facing language",
		);
	}
	if (PR_REFERENCE.test(body)) {
		errors.push(
			"remove pull request numbers (`#123`); App Store notes are for end users",
		);
	}
	if (COMMIT_SHA_PAREN.test(body)) {
		errors.push(
			"remove git commit hashes (`(abc1234)`); App Store notes are for end users",
		);
	}
	if (GITHUB_INTERNAL_URL.test(body)) {
		errors.push(
			"remove internal GitHub pull/commit/compare URLs from App Store notes",
		);
	}

	// Character count checked using Unicode code points (Array.from) to match
	// user-visible characters; UTF-16 length is also checked against Apple's cap.
	const charCount = Math.max(Array.from(body).length, body.length);
	if (charCount > MAX_WHATS_NEW_CHARS) {
		errors.push(
			`rendered What's New is ${charCount} characters, exceeding App Store Connect's ${MAX_WHATS_NEW_CHARS}-character limit`,
		);
	}

	// Structural schema: 1 summary paragraph, blank line, 1-8 single-line `- ` bullets.
	let summary = "";
	const bullets: string[] = [];
	if (body.length > 0) {
		const paragraphs = body.split("\n\n");
		if (paragraphs.length !== 2) {
			errors.push(
				`expected exactly 2 blocks (one summary paragraph, blank line, then bullet list), found ${paragraphs.length}`,
			);
		}
		const first = paragraphs[0] ?? "";
		if (first.includes("\n")) {
			errors.push(
				"summary paragraph must be a single unfolded line (no hard wraps)",
			);
		}
		if (first.startsWith("- ") || first.startsWith("* ")) {
			errors.push("lead with a plain summary paragraph before the bullet list");
		}
		summary = first.trim();
		const summaryCodepoints = Array.from(summary).length;
		const summaryBytes = Buffer.byteLength(summary, "utf8");
		if (
			summaryBytes < MIN_SUMMARY_CHARS ||
			summaryCodepoints < MIN_SUMMARY_CODEPOINTS
		) {
			errors.push(
				`summary paragraph is too short (${summaryCodepoints} chars / ${summaryBytes} UTF-8 bytes; minimum ${MIN_SUMMARY_CHARS} bytes and ${MIN_SUMMARY_CODEPOINTS} chars)`,
			);
		} else if (summary.length > MAX_SUMMARY_CHARS) {
			errors.push(
				`summary paragraph is too long (${summary.length} chars; maximum ${MAX_SUMMARY_CHARS})`,
			);
		}

		const second = paragraphs[1];
		if (second !== undefined) {
			const bulletLines = second.split("\n");
			for (let i = 0; i < bulletLines.length; i++) {
				const line = bulletLines[i] ?? "";
				if (!line.startsWith("- ")) {
					errors.push(
						`bullet line ${i + 1} must start with \`- \` (no nested lists or wrapped lines): "${line.slice(0, 60)}"`,
					);
					continue;
				}
				const content = line.slice(2).trim();
				const contentCodepoints = Array.from(content).length;
				const contentBytes = Buffer.byteLength(content, "utf8");
				if (
					contentBytes < MIN_BULLET_CHARS ||
					contentCodepoints < MIN_BULLET_CODEPOINTS
				) {
					errors.push(
						`bullet ${i + 1} is too short (${contentCodepoints} chars / ${contentBytes} UTF-8 bytes; minimum ${MIN_BULLET_CHARS} bytes and ${MIN_BULLET_CODEPOINTS} chars)`,
					);
				} else if (content.length > MAX_BULLET_CHARS) {
					errors.push(
						`bullet ${i + 1} is too long (${content.length} chars; maximum ${MAX_BULLET_CHARS})`,
					);
				}
				bullets.push(content);
			}
			if (bullets.length < MIN_BULLETS || bullets.length > MAX_BULLETS) {
				errors.push(
					`include between ${MIN_BULLETS} and ${MAX_BULLETS} bullets (found ${bullets.length})`,
				);
			}
		}
	}

	if (
		options.previousBody !== null &&
		options.previousBody !== undefined &&
		body.length > 0 &&
		normalizeForComparison(body) ===
			normalizeForComparison(options.previousBody)
	) {
		errors.push(
			"notes body is identical to the previous release tag — write updated user-facing notes describing what changed in this version",
		);
	}

	if (errors.length > 0 || version === null) {
		const details = errors.map((item) => `  - ${item}`).join("\n");
		throw new Error(
			`Invalid App Store release notes in ${label}:\n${details}\nSee .github/APP_STORE_NOTES_TEMPLATE.md for the required format.`,
		);
	}

	return { version, body, summary, bullets, charCount };
}

/** Discover optional `app-store-notes.<locale>.md` sibling files next to `defaultPath`. */
export function findLocaleOverrideFiles(
	defaultPath: string,
): Array<{ locale: string; path: string }> {
	const dir = dirname(resolve(defaultPath));
	if (!existsSync(dir)) return [];
	const defaultName = basename(defaultPath);
	const found: Array<{ locale: string; path: string }> = [];
	for (const entry of readdirSync(dir).sort()) {
		if (entry === defaultName) continue;
		const match = LOCALE_OVERRIDE.exec(entry);
		if (!match?.[1]) continue;
		found.push({ locale: match[1], path: join(dir, entry) });
	}
	return found;
}

const gitOptional = (args: string[], cwd?: string): string | null => {
	try {
		return execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
	} catch {
		return null;
	}
};

/** Resolve the highest reachable `vX.Y.Z` tag preceding `ref`, excluding `excludeTag`. */
export function findPreviousReleaseTag(
	ref: string,
	excludeTag: string | null,
	cwd?: string,
): string | null {
	const raw = gitOptional(["tag", "--sort=-v:refname", "-l", "v*"], cwd);
	if (!raw) return null;
	const tags = raw
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && line !== excludeTag);
	for (const candidate of tags) {
		if (!TAG_PATTERN.test(candidate)) continue;
		const isAncestor = gitOptional(
			["merge-base", "--is-ancestor", candidate, ref],
			cwd,
		);
		if (isAncestor !== null) return candidate;
	}
	return null;
}

function canonicalPath(target: string): string {
	try {
		return realpathSync(target);
	} catch {
		return resolve(target);
	}
}

/** Read the rendered body of a notes file at `gitRef`, or `null` if absent there. */
export function readPreviousNotesBody(
	filePath: string,
	gitRef: string,
	repoRoot?: string,
): string | null {
	const realFile = canonicalPath(filePath);
	const rawRoot = repoRoot
		? repoRoot
		: (gitOptional(
				["rev-parse", "--show-toplevel"],
				dirname(realFile),
			)?.trim() ?? process.cwd());
	const root = canonicalPath(rawRoot);
	const rel = relative(root, realFile).replaceAll("\\", "/");
	if (rel.startsWith("..") || rel.length === 0) return null;
	const prior = gitOptional(["show", `${gitRef}:${rel}`], root);
	if (prior === null) return null;
	const parsed = splitFrontmatter(prior);
	const trimmed = parsed.body.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export type LoadedNotesSet = {
	defaultNotes: ValidatedAppStoreNotes;
	defaultPath: string;
	overrides: Map<string, { path: string; notes: ValidatedAppStoreNotes }>;
	previousTag: string | null;
};

/**
 * Load and validate `release/app-store-notes.md` and every sibling
 * `release/app-store-notes.<locale>.md` file.
 */
export function loadAndValidateNotesSet(options: {
	notesPath?: string;
	expectedVersion?: string;
	previousTag?: string | null;
	repoRoot?: string;
}): LoadedNotesSet {
	const defaultPath = options.notesPath ?? DEFAULT_NOTES_PATH;
	if (!existsSync(defaultPath)) {
		throw new Error(
			`Missing App Store release notes at ${defaultPath}. Copy .github/APP_STORE_NOTES_TEMPLATE.md to ${defaultPath} and write user-facing notes for this release.`,
		);
	}
	const previousTag = options.previousTag ?? null;
	const previousDefaultBody = previousTag
		? readPreviousNotesBody(defaultPath, previousTag, options.repoRoot)
		: null;
	const defaultRaw = readFileSync(defaultPath, "utf8");
	const defaultNotes = validateAppStoreNotes(defaultRaw, {
		...(options.expectedVersion !== undefined
			? { expectedVersion: options.expectedVersion }
			: {}),
		previousBody: previousDefaultBody,
		fileLabel: defaultPath,
	});

	const overrides = new Map<
		string,
		{ path: string; notes: ValidatedAppStoreNotes }
	>();
	const seenLower = new Map<string, string>();
	for (const entry of findLocaleOverrideFiles(defaultPath)) {
		const lower = entry.locale.toLowerCase();
		const dup = seenLower.get(lower);
		if (dup !== undefined) {
			throw new Error(
				`Duplicate locale override files differing only in case: ${dup} and ${entry.path}.`,
			);
		}
		seenLower.set(lower, entry.path);
		const previousOverrideBody = previousTag
			? readPreviousNotesBody(entry.path, previousTag, options.repoRoot)
			: null;
		const overrideNotes = validateAppStoreNotes(
			readFileSync(entry.path, "utf8"),
			{
				// Every sibling locale override must match the exact same version.
				expectedVersion: options.expectedVersion ?? defaultNotes.version,
				previousBody: previousOverrideBody,
				fileLabel: entry.path,
			},
		);
		overrides.set(entry.locale, { path: entry.path, notes: overrideNotes });
	}

	return { defaultNotes, defaultPath, overrides, previousTag };
}

/** Resolve the exact `whatsNew` text and source label for an App Store Connect locale. */
export function resolveNotesForLocale(
	set: LoadedNotesSet,
	locale: string,
): { text: string; source: string; charCount: number } {
	const target = locale.toLowerCase();
	for (const [key, entry] of set.overrides.entries()) {
		if (key.toLowerCase() === target) {
			return {
				text: entry.notes.body,
				source: entry.path,
				charCount: entry.notes.charCount,
			};
		}
	}
	return {
		text: set.defaultNotes.body,
		source: set.defaultPath,
		charCount: set.defaultNotes.charCount,
	};
}

const isEntryPoint = (import.meta as ImportMeta & { main?: boolean }).main;
if (isEntryPoint === undefined) {
	console.error(
		"::error::this Node does not support `import.meta.main` (needs >= 24.2). Use Node 24+.",
	);
	process.exit(1);
}

if (isEntryPoint) {
	try {
		// Strict parsing rejects typos like `--tags` or stray positionals loudly.
		const { values } = parseArgs({
			args: process.argv.slice(2),
			strict: true,
			allowPositionals: false,
			options: {
				check: { type: "boolean", default: false },
				file: { type: "string" },
				tag: { type: "string" },
				version: { type: "string" },
				out: { type: "string" },
				ref: { type: "string" },
				"previous-tag": { type: "string" },
				"print-body": { type: "boolean", default: false },
				"github-summary": { type: "boolean", default: false },
				"no-freshness": { type: "boolean", default: false },
			},
		});
		const notesPath = values.file ?? DEFAULT_NOTES_PATH;
		const tagArg = values.tag;
		const versionArg = values.version;
		const outPath = values.out;
		const ref = values.ref ?? "HEAD";
		const printBody = values["print-body"] === true;
		const writeSummary = values["github-summary"] === true;
		const explicitPrevious = values["previous-tag"];
		const skipFreshness = values["no-freshness"] === true;

		if (tagArg !== undefined && versionArg !== undefined) {
			throw new Error("pass either --tag or --version, not both.");
		}
		const expectedVersion =
			tagArg !== undefined
				? normalizeVersion(tagArg, "--tag")
				: versionArg !== undefined
					? normalizeVersion(versionArg, "--version")
					: undefined;
		// Always normalize to `vX.Y.Z` so bare `--tag 0.2.0` excludes `v0.2.0`.
		const excludeTag =
			expectedVersion !== undefined ? `v${expectedVersion}` : null;
		const notesDir = dirname(canonicalPath(notesPath));
		const gitCwd = existsSync(notesDir) ? notesDir : undefined;
		const previousTag =
			skipFreshness || expectedVersion === undefined
				? null
				: (explicitPrevious ?? findPreviousReleaseTag(ref, excludeTag, gitCwd));

		const loaded = loadAndValidateNotesSet({
			notesPath,
			...(expectedVersion !== undefined ? { expectedVersion } : {}),
			previousTag,
		});

		if (outPath !== undefined) {
			writeFileSync(outPath, `${loaded.defaultNotes.body}\n`, "utf8");
		}

		if (writeSummary) {
			const summaryFile = process.env.GITHUB_STEP_SUMMARY;
			if (!summaryFile) {
				throw new Error("--github-summary requires GITHUB_STEP_SUMMARY.");
			}
			const overrideList =
				loaded.overrides.size > 0
					? [...loaded.overrides.keys()].join(", ")
					: "none (default applies to all live localizations)";
			appendFileSync(
				summaryFile,
				[
					`### App Store "What's New" (${loaded.defaultNotes.version})`,
					"",
					"| Field | Value |",
					"|---|---|",
					`| source | \`${loaded.defaultPath}\` |`,
					`| version | \`${loaded.defaultNotes.version}\` |`,
					`| length | ${loaded.defaultNotes.charCount} / ${MAX_WHATS_NEW_CHARS} chars |`,
					`| bullets | ${loaded.defaultNotes.bullets.length} |`,
					`| locale overrides | ${overrideList} |`,
					`| freshness checked against | ${loaded.previousTag ? `\`${loaded.previousTag}\`` : "not checked"} |`,
					"",
					"```text",
					loaded.defaultNotes.body,
					"```",
					"",
				].join("\n"),
			);
		}

		if (printBody) {
			process.stdout.write(`${loaded.defaultNotes.body}\n`);
		} else {
			console.log(
				`OK ${loaded.defaultPath}: version=${loaded.defaultNotes.version} chars=${loaded.defaultNotes.charCount}/${MAX_WHATS_NEW_CHARS} bullets=${loaded.defaultNotes.bullets.length} overrides=${loaded.overrides.size} previousTag=${loaded.previousTag ?? "none"}`,
			);
		}
	} catch (error) {
		const text = error instanceof Error ? error.message : String(error);
		console.error(`::error::${text}`);
		process.exit(1);
	}
}
