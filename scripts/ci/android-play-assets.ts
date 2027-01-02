// The release and CI probe use the same flat staging and verification code.
// No signing, GitHub or Play credentials belong at this boundary.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, mkdirSync, openAsBlob } from "node:fs";
import { join, resolve } from "node:path";

export const AAB = resolve(
	"android/app/build/outputs/bundle/release/app-release.aab",
);
export const APK = resolve(
	"android/app/build/outputs/apk/release/app-release.apk",
);

async function hashFile(path: string) {
	const file = await openAsBlob(path);
	assert(file.size, "Empty candidate file.");
	const hash = createHash("sha256");
	for await (const chunk of file.stream()) hash.update(chunk);
	return { file, digest: hash.digest("hex") };
}

export async function stageCandidate(temp: string, output: string) {
	const stage = join(temp, "android-play-candidate");
	mkdirSync(stage);
	const lines = [];
	for (const [ext, source] of [
		["aab", AAB],
		["apk", APK],
	] as const) {
		const name = `app-release.${ext}`;
		const path = join(stage, name);
		copyFileSync(source, path);
		// Pass digests through job outputs, not the archive they authenticate.
		const { digest } = await hashFile(path);
		appendFileSync(output, `${ext}=${digest}\n`);
		lines.push(`${digest}  ${name}`);
	}
	return { stage, hashes: lines.join("\n") };
}

export async function candidate(version: string, ext: "apk" | "aab") {
	const temp = process.env.RUNNER_TEMP;
	assert(temp, "Missing RUNNER_TEMP.");
	const { file, digest } = await hashFile(
		join(temp, "candidate", `app-release.${ext}`),
	);
	assert(
		digest === process.env[`${ext.toUpperCase()}_DIGEST`],
		`Candidate ${ext} SHA-256 mismatch.`,
	);
	return { file, digest, name: `local-operator-${version}.${ext}` };
}
