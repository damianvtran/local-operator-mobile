import { execFileSync } from "node:child_process";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { isBuiltin, registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HARNESS = "e2e/guard-preflight";
const WORKFLOW = ".github/workflows/guard-native-preflight.yml";
const SOURCE_TREE = "1079840987e0397ed2686c6d22399c333408ec1d";
const RELAY_CORPUS = "fixtures/relay";
const FIXTURE_TREES = {
	"tools/mock-relay": "17262f90245521c113e6de061b04fcc0da4fe5f8",
	[RELAY_CORPUS]: "aa3c5eb616726ce1b217cc14b02fd0e8709b55ba",
};
// Runtime imports outside the two fixture trees. The selected Guard/idle
// scenarios don't access other corpora, start helper processes or serve a dist.
const FIXTURE_PATHS = [
	...Object.keys(FIXTURE_TREES),
	"tools/lib/args.ts",
	"tools/lib/json.ts",
	"tools/lib/relay.ts",
	"src/i18n/locale.ts",
];
const HARNESS_PATHS = [
	HARNESS,
	WORKFLOW,
	"scripts/ci/native-artifact-provenance.ts",
];
const COMMIT = /^[0-9a-f]{40}$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const TREE_ENTRY =
	/^(040000 tree|100(?:644|755) blob) ([0-9a-f]{40}) +(-|[0-9]+)\t([\w./-]+)$/;

// Only these explicitly authored diagnostics can cross the public log boundary.
// Node, Git, the filesystem and the remote API may return arbitrary text.
class Refusal extends Error {}
function requireCheck(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Refusal(message);
}

const git = (root: string, args: string[]) =>
	execFileSync("git", ["--no-replace-objects", ...args], {
		cwd: root,
		stdio: "pipe",
	});
const gitText = (root: string, ...args: string[]) =>
	git(root, args).toString("utf8").trim();

// Compare raw bytes (not index/stat state, filters or normalized text). The
// directory entries from -t include ancestors; check their types but enumerate
// only the selected closed subtrees, not unrelated siblings elsewhere in the repo.
export function verifiedFiles(root: string, sha: string, paths: string[]) {
	const entries = new Map<
		string,
		{ size: number | null; oid: string; executable: boolean }
	>();
	for (const entry of git(root, [
		"ls-tree",
		"-lrtz",
		"--full-tree",
		sha,
		"--",
		...paths,
	])
		.toString("utf8")
		.split("\0")) {
		if (entry === "") continue;
		const [, mode, oid, rawSize, path = ""] = TREE_ENTRY.exec(entry) ?? [];
		const size = rawSize === "-" ? null : Number(rawSize);
		requireCheck(
			mode &&
				oid &&
				path
					.split("/")
					.every((part) => part && part !== "." && part !== "..") &&
				(size === null
					? mode === "040000 tree"
					: Number.isSafeInteger(size) && mode !== "040000 tree"),
			"unsupported committed file type or path",
		);
		entries.set(path, { size, oid, executable: mode === "100755 blob" });
	}
	requireCheck(
		paths.every((path) => entries.has(path)),
		"missing committed path",
	);

	const blobs: { file: string; oid: string; size: number; header: Buffer }[] =
		[];
	for (const [path, { size, oid, executable }] of entries) {
		const file = join(root, path);
		const stat = lstatSync(file);
		requireCheck(
			(size === null
				? stat.isDirectory()
				: stat.isFile() && Boolean(stat.mode & 0o100) === executable) &&
				realpathSync(file) === file,
			"checkout file type or path mismatch",
		);
		if (size === null) {
			if (
				paths.some(
					(selected) => path === selected || path.startsWith(`${selected}/`),
				)
			) {
				requireCheck(
					readdirSync(file).every((child) => entries.has(`${path}/${child}`)),
					"unexpected file in closed checkout tree",
				);
			}
		} else {
			requireCheck(
				stat.size === size,
				"checkout bytes do not match the committed blob",
			);
			blobs.push({
				file,
				oid,
				size,
				header: Buffer.from(`${oid} blob ${size}\n`),
			});
		}
	}

	// The reviewed tree sizes frame a binary Git batch; do not decode source
	// bytes as text or reuse a checkout buffer that Node could reopen later.
	const batch = execFileSync(
		"git",
		["--no-replace-objects", "cat-file", "--batch"],
		{
			cwd: root,
			input: blobs.map(({ oid }) => `${oid}\n`).join(""),
			maxBuffer: blobs.reduce(
				(total, { size, header }) => total + size + header.length + 1,
				1,
			),
			stdio: "pipe",
		},
	);
	const verified = new Map<string, Buffer>();
	let cursor = 0;
	for (const { file, size, header } of blobs) {
		const start = cursor + header.length;
		const end = start + size;
		const pinned = batch.subarray(start, end);
		requireCheck(
			header.equals(batch.subarray(cursor, start)) &&
				pinned.equals(readFileSync(file)) &&
				batch[end] === 10,
			"checkout bytes do not match the committed blob",
		);
		verified.set(pathToFileURL(file).href, pinned);
		cursor = end + 1;
	}
	requireCheck(cursor === batch.length, "unexpected Git blob batch output");
	return verified;
}

export async function withFixtureSnapshot<T>(
	root: string,
	verified: ReadonlyMap<string, Buffer>,
	use: (fixturesDir: string) => Promise<T>,
): Promise<T> {
	const parent = realpathSync(tmpdir());
	const checkoutPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
	requireCheck(
		parent !== root && !parent.startsWith(checkoutPrefix),
		"temporary corpus must be outside the checkout",
	);
	const snapshot = mkdtempSync(join(parent, "guard-preflight-fixtures-"));
	try {
		// mkdtemp creates an owner-only directory. Use the Git buffers directly,
		// not copies of mutable checkout files, so the existing on-disk parser
		// sees the attested bytes without changing fixture semantics elsewhere.
		const prefix = `${pathToFileURL(join(root, RELAY_CORPUS)).href}/`;
		for (const [url, bytes] of verified) {
			if (!url.startsWith(prefix)) continue;
			// verifiedFiles admits only regular blobs with plain path components.
			const file = join(snapshot, url.slice(prefix.length));
			mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
			writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
		}
		return await use(snapshot);
	} finally {
		rmSync(snapshot, { recursive: true, force: true });
	}
}

function pinnedModules(sources: Map<string, Buffer>) {
	// No ambient package resolution: every non-builtin import must be an explicit
	// relative TypeScript module in the manifest. Return the verified Git buffer
	// itself, so Node never reopens a checked source file or reads package scopes.
	return registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith("node:") && isBuiltin(specifier))
				return next(specifier, context);
			requireCheck(
				context.parentURL &&
					(specifier.startsWith("./") || specifier.startsWith("../")),
				"module outside verified preflight sources",
			);
			const url = new URL(specifier, context.parentURL).href;
			requireCheck(
				url.endsWith(".ts") && sources.has(url),
				"module outside verified preflight sources",
			);
			return { url, format: "module-typescript", shortCircuit: true };
		},
		load(url, context, next) {
			if (url.startsWith("node:") && isBuiltin(url)) return next(url, context);
			const source = sources.get(url);
			requireCheck(source, "module outside verified preflight sources");
			return { source, format: "module-typescript", shortCircuit: true };
		},
	});
}

const FIELD_FLAGS = {
	platform: "platform",
	native_source_sha: "native-source-sha",
	native_run_id: "native-run-id",
	native_artifact_name: "native-artifact-name",
	native_artifact_sha256: "native-artifact-sha256",
} as const;
type Fields = Partial<Record<keyof typeof FIELD_FLAGS, unknown>>;
const object = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);

function dispatchFields(): Fields {
	const eventPath = process.env.GITHUB_EVENT_PATH;
	requireCheck(eventPath, "dispatch event file is required");
	let event: unknown;
	try {
		event = JSON.parse(readFileSync(eventPath, "utf8"));
	} catch {
		throw new Refusal("dispatch event file is unreadable or invalid JSON");
	}
	requireCheck(
		object(event) && object(event.inputs),
		"dispatch inputs must be an object",
	);
	requireCheck(
		Object.keys(event.inputs).every((key) => Object.hasOwn(FIELD_FLAGS, key)),
		"unknown dispatch input field",
	);
	return event.inputs;
}

function localFields() {
	let values: Record<string, string | undefined>;
	try {
		({ values } = parseArgs({
			options: Object.fromEntries(
				["harness-sha", ...Object.values(FIELD_FLAGS)].map((name) => [
					name,
					{ type: "string" } as const,
				]),
			),
		}));
	} catch {
		throw new Refusal("invalid command arguments");
	}
	const fields: Fields = Object.fromEntries(
		Object.entries(FIELD_FLAGS).map(([field, flag]) => [field, values[flag]]),
	);
	return { fields, sha: values["harness-sha"] };
}

function canonicalInputs(
	fields: Fields,
	pins: Pick<
		typeof import("./provenance.ts"),
		"SOURCE_SHA" | "IOS_RUN" | "IOS_NAME"
	>,
) {
	const {
		platform,
		native_source_sha,
		native_run_id: runId,
		native_artifact_name: artifactName,
		native_artifact_sha256: sha256,
	} = fields;
	requireCheck(
		platform === "ios" || platform === "android",
		"platform: name ios or android explicitly",
	);
	requireCheck(
		native_source_sha === pins.SOURCE_SHA,
		"native_source_sha: expected the pinned Guard candidate",
	);
	const sourceSha = pins.SOURCE_SHA;
	if (platform === "android") {
		// GitHub may omit an unused string input or supply an empty string.
		requireCheck(
			[runId, artifactName, sha256].every(
				(value) => value === undefined || value === "",
			),
			"Android preflight accepts only a build ref, not APK metadata",
		);
		return { platform, sourceSha, artifact: null };
	}
	requireCheck(
		runId === pins.IOS_RUN,
		"native_run_id: expected the pinned iOS push run",
	);
	requireCheck(
		artifactName === pins.IOS_NAME,
		"native_artifact_name: expected the pinned iOS artifact name",
	);
	requireCheck(
		typeof sha256 === "string" && HEX_SHA256.test(sha256),
		"native_artifact_sha256: expected 64 lowercase hex digits",
	);
	return {
		platform,
		sourceSha,
		artifact: { runId, artifactName, sha256, sourceSha },
	};
}

async function main() {
	let phase = "checking the committed checkout";
	try {
		// The launch command pipes run.ts from the selected Git object. Loading
		// this bootstrap from the worktree would execute it before attestation.
		requireCheck(
			process.argv[1] === "-",
			"start this preflight from the committed Git blob (see docs/ci.md)",
		);
		const hosted = process.env.GITHUB_ACTIONS === "true";
		let workflow = null;
		let fields: Fields;
		let harnessSha: string | undefined;
		if (hosted) {
			const {
				GITHUB_SHA,
				GITHUB_WORKFLOW_SHA,
				GITHUB_WORKFLOW_REF,
				GITHUB_EVENT_NAME,
			} = process.env;
			const prefix = `damianvtran/local-operator-mobile/${WORKFLOW}@refs/heads/`;
			requireCheck(
				GITHUB_EVENT_NAME === "workflow_dispatch" &&
					GITHUB_WORKFLOW_REF?.startsWith(prefix) &&
					GITHUB_WORKFLOW_REF.length > prefix.length,
				"workflow provenance: expected an explicit Guard dispatch on a branch",
			);
			requireCheck(
				GITHUB_WORKFLOW_SHA && GITHUB_SHA === GITHUB_WORKFLOW_SHA,
				"workflow provenance: event and workflow SHA must match",
			);
			requireCheck(
				process.argv.length === 2,
				"dispatch does not accept command arguments",
			);
			harnessSha = GITHUB_WORKFLOW_SHA;
			workflow = { ref: GITHUB_WORKFLOW_REF, sha: harnessSha };
			fields = dispatchFields();
		} else {
			({ fields, sha: harnessSha } = localFields());
		}
		const root = realpathSync(process.cwd());
		requireCheck(
			root === realpathSync(gitText(root, "rev-parse", "--show-toplevel")),
			"run from the checkout root",
		);
		requireCheck(
			harnessSha &&
				COMMIT.test(harnessSha) &&
				harnessSha === gitText(root, "rev-parse", "HEAD"),
			"harness SHA: expected the checked-out HEAD",
		);
		const sources = verifiedFiles(root, harnessSha, HARNESS_PATHS);
		const loader = pinnedModules(sources);
		try {
			const provenance: typeof import("./provenance.ts") = await import(
				`./${HARNESS}/provenance.ts`
			);
			const { platform, sourceSha, artifact } = canonicalInputs(
				fields,
				provenance,
			);
			phase = "checking pinned candidate paths";
			requireCheck(
				gitText(root, "rev-parse", "--verify", `${sourceSha}^{tree}`) ===
					SOURCE_TREE,
				"source tree: pinned candidate unavailable or mismatched",
			);
			for (const [path, tree] of Object.entries(FIXTURE_TREES)) {
				requireCheck(
					gitText(root, "rev-parse", `${sourceSha}:${path}`) === tree,
					"candidate fixture tree mismatch",
				);
			}
			for (const path of FIXTURE_PATHS) {
				requireCheck(
					gitText(root, "rev-parse", `${harnessSha}:${path}`) ===
						gitText(root, "rev-parse", `${sourceSha}:${path}`),
					"harness and candidate fixture objects differ",
				);
			}
			const identity = {
				harness: { sha: harnessSha, workflow },
				candidate: {
					sha: sourceSha,
					tree: SOURCE_TREE,
					fixtureTrees: FIXTURE_TREES,
				},
			};
			phase = "verifying public iOS artifact metadata";
			const native = artifact
				? await provenance.readIosMetadata(artifact)
				: {
						status: "build_ref_only",
						checkout: {
							sha: identity.candidate.sha,
							tree: identity.candidate.tree,
						},
						artifact: null,
						requiredBuild:
							"self-contained release APK with assets/index.android.bundle",
					};
			phase = "checking committed fixture bytes and paths";
			const fixtures = verifiedFiles(root, sourceSha, FIXTURE_PATHS);
			for (const [url, bytes] of fixtures) sources.set(url, bytes);
			phase = "materializing verified fixture corpus";
			const socket = await withFixtureSnapshot(root, fixtures, async (dir) => {
				phase = "running the synthetic Guard socket checks";
				const { runSocketPreflight }: typeof import("./socket.ts") =
					await import(`./${HARNESS}/socket.ts`);
				return runSocketPreflight(dir);
			});
			console.log(
				JSON.stringify(
					{
						proof: "synthetic_host_preflight_only",
						platform,
						...identity,
						native,
						socket,
					},
					null,
					2,
				),
			);
		} finally {
			loader.deregister();
		}
	} catch (error: unknown) {
		console.error(
			`Guard native preflight failed: ${error instanceof Refusal ? error.message : phase}`,
		);
		process.exitCode = 1;
	}
}

const isEntry = (import.meta as ImportMeta & { main?: boolean }).main;
if (isEntry === undefined) {
	// On older Node versions a missing entrypoint marker must not skip the proof.
	console.error("Guard native preflight failed: Node lacks import.meta.main");
	process.exitCode = 1;
} else if (isEntry) {
	await main();
}
