/**
 * Interleaved A/B runner for the panel-latency render benchmark.
 *
 *   node scripts/bench/panel-latency-ab.ts [--runs 5] [--base 4abeb039]
 *
 * WHY. The three `*-bench.test.tsx` files and `sheet-keyboard-exit.test.tsx`
 * print one `[panel-bench]` JSON line per scenario: deterministic React work
 * counts (host reconciles per parent frame, per keystroke, per keyboard frame)
 * and a wall-clock time that is REPORTED but never gated (one shared host runs
 * these at load average 100+). A single run of anything here is noise, so the
 * claim is: BASELINE and VARIANT runs INTERLEAVED (so a load spike lands on
 * both), n >= 5, median across runs, load average stated.
 *
 * HOW THE BASELINE RUNS WITHOUT A SECOND CHECKOUT. `git archive <base> src` is
 * extracted into a temp directory, its `node_modules` is a symlink to this
 * checkout's (no install, no copy), and a throwaway vitest config points the
 * `@` alias at the extracted `src`. The bench files themselves stay this
 * checkout's, so both arms replay the identical workload through whichever tree
 * `@` names; they only call exports both trees have.
 *
 * It spawns `vitest` with the repo's own binary and cleans up only the directory
 * it created.
 */
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BENCHES = [
	"src/features/session/components/panel-sheet-bench.test.tsx",
	"src/features/session/components/asks-sheet-bench.test.tsx",
	"src/features/home/identity-picker-bench.test.tsx",
	"src/ui/components/sheet-keyboard-exit.test.tsx",
];
const repo = resolve(import.meta.dirname, "../..");

const arg = (name: string, fallback: string): string => {
	const at = process.argv.indexOf(`--${name}`);
	return at >= 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};
const runs = Number(arg("runs", "5"));
const base = arg("base", "origin/main");

const work = mkdtempSync(join(tmpdir(), "panel-latency-ab-"));
try {
	const archive = spawnSync("sh", ["-c", `git archive ${base} src`], {
		cwd: repo,
		encoding: "buffer",
		maxBuffer: 256 * 1024 * 1024,
	});
	if (archive.status !== 0)
		throw new Error(
			`git archive ${base} src failed: ${archive.stderr?.toString()}`,
		);
	// Extract with tar — same child_process/stdio discipline as streaming-ab.ts.
	const untar = spawnSync("tar", ["-x", "-C", work], {
		input: archive.stdout,
	});
	if (untar.status !== 0) throw new Error("tar -x of the baseline src failed");
	symlinkSync(join(repo, "node_modules"), join(work, "node_modules"));
	mkdirSync(work, { recursive: true });

	const configFor = (name: string, src: string) => {
		const file = join(work, name);
		writeFileSync(
			file,
			`import { defineConfig } from "vitest/config";
export default defineConfig({
	root: ${JSON.stringify(repo)},
	test: {
		environment: "node",
		include: ${JSON.stringify(BENCHES)},
		server: { deps: { inline: [/react-native-web/] } },
		reporters: ["default"],
	},
	server: { fs: { allow: [${JSON.stringify(repo)}, ${JSON.stringify(work)}] } },
	resolve: {
		alias: [
			{ find: /^react-native$/, replacement: "react-native-web" },
			{ find: "@", replacement: ${JSON.stringify(src)} },
		],
	},
});
`,
		);
		return file;
	};
	const baselineConfig = configFor(
		"vitest.baseline.config.ts",
		join(work, "src"),
	);
	const variantConfig = configFor(
		"vitest.variant.config.ts",
		join(repo, "src"),
	);

	const one = (
		arm: "baseline" | "variant",
	): Map<string, Record<string, number | string>> => {
		const out = spawnSync(
			join(repo, "node_modules/.bin/vitest"),
			["run", "--config", arm === "baseline" ? baselineConfig : variantConfig],
			{
				cwd: repo,
				encoding: "utf8",
				env: {
					...process.env,
					...(arm === "baseline" ? { PANEL_BENCH_BASELINE: "1" } : {}),
				},
			},
		);
		if (out.error || out.status !== 0)
			throw new Error(
				`${arm}: vitest exited ${out.status ?? out.error?.message}\n${out.stdout}\n${out.stderr}`,
			);
		// biome-ignore lint/suspicious/noControlCharactersInRegex: the ESC byte is the point
		const plain = `${out.stdout}${out.stderr}`.replace(/\u001b\[[0-9;]*m/g, "");
		const rows = new Map<string, Record<string, number | string>>();
		for (const line of plain.split("\n")) {
			const text = line.trim();
			if (!text.startsWith("[panel-bench] ")) continue;
			const parsed = JSON.parse(text.slice("[panel-bench] ".length)) as Record<
				string,
				number | string
			>;
			const tag = String(parsed.tag);
			rows.set(tag, parsed);
		}
		if (rows.size === 0)
			throw new Error(
				`${arm}: no [panel-bench] lines\n${out.stdout}\n${out.stderr}`,
			);
		return rows;
	};

	console.log(`load average before: ${loadavg().map((n) => n.toFixed(1))}`);
	const results: Record<
		"baseline" | "variant",
		Map<string, Record<string, number | string>>[]
	> = {
		baseline: [],
		variant: [],
	};
	for (let at = 0; at < runs; at += 1) {
		const order =
			at % 2 === 0
				? (["baseline", "variant"] as const)
				: (["variant", "baseline"] as const);
		for (const arm of order) results[arm].push(one(arm));
	}
	console.log(`load average after: ${loadavg().map((n) => n.toFixed(1))}`);

	const median = (values: number[]): number => {
		const sorted = [...values].sort((a, b) => a - b);
		return sorted[Math.floor(sorted.length / 2)] ?? 0;
	};

	const first = results.baseline[0];
	if (first === undefined) throw new Error("no baseline runs collected");
	const tags = [...first.keys()].filter((tag) => first.get(tag));
	const numericFields = (tag: string): string[] => {
		const fields = new Set<string>();
		for (const arm of ["baseline", "variant"] as const) {
			const row = results[arm][0]?.get(tag) ?? {};
			for (const [key, value] of Object.entries(row))
				if (typeof value === "number") fields.add(key);
		}
		return [...fields];
	};
	console.log("\nmedian across interleaved runs: metric | baseline | variant");
	for (const tag of tags) {
		for (const field of numericFields(tag)) {
			const values = (arm: "baseline" | "variant"): number[] =>
				results[arm].map((run) => Number(run.get(tag)?.[field] ?? 0));
			const before = median(values("baseline"));
			const after = median(values("variant"));
			console.log(
				`${tag}.${field} | ${before.toFixed(2)} | ${after.toFixed(2)}`,
			);
		}
	}
} finally {
	rmSync(work, { recursive: true, force: true });
}
