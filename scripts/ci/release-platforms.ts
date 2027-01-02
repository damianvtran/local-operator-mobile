/** The tag runner owns Apple only. Reject stale Android selectors rather
 * than silently accepting instructions to sign or use Play on a tag. The
 * protected-main Play workflow is independent of RELEASE_PLATFORMS.
 */
import { appendFileSync } from "node:fs";

/** Canonical order: also the order the summary and the output list them in. */
export const PLATFORMS = ["ios"] as const;

export type Platform = (typeof PLATFORMS)[number];

/** What an unset or blank `RELEASE_PLATFORMS` means. Documented in docs/ci.md. */
export const DEFAULT_PLATFORMS: readonly Platform[] = ["ios"];

export type Parsed =
	| { ok: true; platforms: Platform[]; fromDefault: boolean }
	| { ok: false; error: string };

const isPlatform = (value: string): value is Platform =>
	PLATFORMS.some((platform) => platform === value);

/**
 * Parse the variable. Tolerant of case and surrounding spaces (`" iOS "`)
 * and of a trailing comma, because it is typed by hand into a settings page;
 * strict about everything else.
 */
export const parsePlatforms = (raw: string | undefined): Parsed => {
	if (raw === undefined || raw.trim() === "") {
		return { ok: true, platforms: [...DEFAULT_PLATFORMS], fromDefault: true };
	}
	const tokens = raw
		.split(",")
		.map((token) => token.trim().toLowerCase())
		.filter(Boolean);
	if (tokens.length === 0) {
		return {
			ok: false,
			error: `RELEASE_PLATFORMS is "${raw}", which names no platform. Use a comma-separated list of: ${PLATFORMS.join(", ")} (or leave it unset for the default, ${DEFAULT_PLATFORMS.join(",")}).`,
		};
	}
	const unknown = tokens.filter((token) => !isPlatform(token));
	if (unknown.length > 0) {
		return {
			ok: false,
			error: `RELEASE_PLATFORMS names an unknown platform: ${unknown.map((token) => `"${token}"`).join(", ")}. Known platforms: ${PLATFORMS.join(", ")}. A release will not guess which one was meant.`,
		};
	}
	const wanted = new Set(tokens);
	return {
		ok: true,
		platforms: PLATFORMS.filter((platform) => wanted.has(platform)),
		fromDefault: false,
	};
};

// Same entry-point guard as version.ts: importing this file from the unit suite
// must not run the CLI. `import.meta.main` needs Node >= 24.2, which the
// workflows pin (NODE_VERSION "24"); an older Node is a named failure rather than
// a script that silently does nothing and leaves `platforms` unset.
const isEntryPoint = (import.meta as ImportMeta & { main?: boolean }).main;
if (isEntryPoint === undefined) {
	console.error(
		"::error::this Node does not support `import.meta.main` (needs >= 24.2), " +
			"so this script would silently do nothing and `platforms` would be unset.",
	);
	process.exit(1);
}
if (isEntryPoint) {
	const raw = process.env.RELEASE_PLATFORMS;
	const parsed = parsePlatforms(raw);
	if (!parsed.ok) {
		console.error(`::error::${parsed.error}`);
		process.exit(1);
	}
	const platforms = parsed.platforms.join(",");
	const source = parsed.fromDefault
		? `unset, so the default \`${platforms}\` applies`
		: `\`${(raw ?? "").trim()}\``;
	console.log(
		`release platforms: ${platforms} (RELEASE_PLATFORMS is ${source})`,
	);
	if (process.env.GITHUB_OUTPUT) {
		appendFileSync(process.env.GITHUB_OUTPUT, `platforms=${platforms}\n`);
	}
	if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			`## Release platforms\n\nThis release builds and publishes: **${platforms}**. \`RELEASE_PLATFORMS\` is ${source}. ` +
				"Android production runs separately on protected main after a tag push.\n\n",
		);
	}
}
