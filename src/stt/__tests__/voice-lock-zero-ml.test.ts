import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * RFC §2 & §10.2 hard invariant: Radient Voice Lock ships ZERO bytes of
 * client-side ML weights, models, or neural runtimes in local-operator-mobile.
 * All voiceprint extraction and cluster scoring runs server-side on Radient EKS.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const FORBIDDEN_PACKAGES = [
	"onnxruntime",
	"onnxruntime-react-native",
	"onnxruntime-node",
	"onnxruntime-web",
	"sherpa-onnx",
	"tflite",
];

const FORBIDDEN_EXTENSIONS = [".onnx", ".ort", ".tflite"];

function walkFiles(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const results: string[] = [];
	for (const entry of readdirSync(dir)) {
		if (entry === "node_modules" || entry === ".git") continue;
		const full = join(dir, entry);
		const stat = statSync(full);
		if (stat.isDirectory()) {
			results.push(...walkFiles(full));
		} else {
			results.push(full);
		}
	}
	return results;
}

describe("Voice Lock zero-ML client bundle invariant (RFC §2, §10.2)", () => {
	it("declares zero ONNX / TFLite / sherpa-onnx dependencies in package.json", () => {
		const pkg = JSON.parse(
			readFileSync(join(ROOT, "package.json"), "utf8"),
		) as {
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
		};
		const allDeps = [
			...Object.keys(pkg.dependencies ?? {}),
			...Object.keys(pkg.devDependencies ?? {}),
		].map((name) => name.toLowerCase());
		for (const forbidden of FORBIDDEN_PACKAGES) {
			expect(allDeps.some((dep) => dep.includes(forbidden))).toBe(false);
		}
	});

	it("ships zero .onnx / .ort / .tflite model assets across src, assets, modules, plugins, ios, and android", () => {
		const dirs = ["src", "assets", "modules", "plugins", "ios", "android"];
		const modelFiles: string[] = [];
		for (const dir of dirs) {
			for (const file of walkFiles(join(ROOT, dir))) {
				const lower = file.toLowerCase();
				if (FORBIDDEN_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
					modelFiles.push(file);
				}
			}
		}
		expect(modelFiles).toEqual([]);
	});
});
