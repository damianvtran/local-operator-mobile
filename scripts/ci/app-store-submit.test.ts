import { execFileSync } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	signAscJwt,
	submitToAppStore,
	validateApiBase,
} from "./app-store-submit.ts";

const SCRIPT = fileURLToPath(new URL("./app-store-submit.ts", import.meta.url));
const UPLOAD_TIMED_OUT_RE = /Timed out waiting for iOS build 0\.1\.6 \(1824\)/;
const PROCESSING_INVALID_RE = /processingState=INVALID/;

const { privateKey, publicKey } = generateKeyPairSync("ec", {
	namedCurve: "prime256v1",
});
const PRIVATE_PEM = privateKey
	.export({ format: "pem", type: "pkcs8" })
	.toString();

const NOTES_016 = `---
version: 0.1.6
---

View shared conversation images in a full-screen gallery and switch between active sessions faster.

- Image gallery: tap images in a conversation to open them full-screen.
- Faster switching: returning to a session feels more responsive.
`;

type RecordedCall = {
	method: string;
	path: string;
	query: string;
	auth: string;
	body: unknown;
};

type RouteHandler = (
	call: RecordedCall,
	res: ServerResponse,
) => void | Promise<void>;

const servers: Array<() => Promise<void>> = [];
const tempDirs: string[] = [];

function makeNotesFile(
	content = NOTES_016,
	extra?: Record<string, string>,
): string {
	const dir = mkdtempSync(join(tmpdir(), "lo-asc-submit-"));
	tempDirs.push(dir);
	const mainPath = join(dir, "app-store-notes.md");
	writeFileSync(mainPath, content, "utf8");
	if (extra) {
		for (const [name, text] of Object.entries(extra)) {
			writeFileSync(join(dir, name), text, "utf8");
		}
	}
	return mainPath;
}

async function startMockAsc(
	handler: RouteHandler,
): Promise<{ baseUrl: string; calls: RecordedCall[] }> {
	const calls: RecordedCall[] = [];
	const server = createServer(
		async (req: IncomingMessage, res: ServerResponse) => {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			const chunks: Buffer[] = [];
			for await (const chunk of req) {
				chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
			}
			const rawBody = Buffer.concat(chunks).toString("utf8");
			let parsedBody: unknown;
			if (rawBody.length > 0) {
				try {
					parsedBody = JSON.parse(rawBody);
				} catch {
					parsedBody = rawBody;
				}
			}
			const auth = req.headers.authorization ?? "";
			const call: RecordedCall = {
				method: req.method ?? "GET",
				path: url.pathname,
				query: url.search,
				auth,
				body: parsedBody,
			};
			calls.push(call);
			await handler(call, res);
		},
	);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") {
		throw new Error("Could not bind loopback mock ASC server.");
	}
	servers.push(
		() =>
			new Promise<void>((resolve, reject) =>
				server.close((e) => (e ? reject(e) : resolve())),
			),
	);
	return { baseUrl: `http://127.0.0.1:${address.port}`, calls };
}

function json(
	res: ServerResponse,
	status: number,
	payload: unknown,
	headers?: Record<string, string>,
): void {
	res.writeHead(status, { "Content-Type": "application/json", ...headers });
	res.end(JSON.stringify(payload));
}

function buildDoc(
	version: string,
	buildNumber: string,
	processingState: string,
	overrides?: { usesNonExemptEncryption?: boolean | null; expired?: boolean },
) {
	return {
		data: [
			{
				type: "builds",
				id: `build-${buildNumber}`,
				attributes: {
					version: buildNumber,
					processingState,
					usesNonExemptEncryption:
						overrides && "usesNonExemptEncryption" in overrides
							? overrides.usesNonExemptEncryption
							: false,
					expired: overrides?.expired ?? false,
				},
				relationships: {
					app: { data: { type: "apps", id: "app-1" } },
					preReleaseVersion: {
						data: { type: "preReleaseVersions", id: "train-1" },
					},
				},
			},
		],
		included: [
			{
				type: "preReleaseVersions",
				id: "train-1",
				attributes: { version, platform: "IOS" },
			},
		],
		links: { next: null },
	};
}

afterEach(async () => {
	while (servers.length > 0) {
		const close = servers.pop();
		if (close) await close();
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("app-store-submit", () => {
	it("signs verifiable ES256 IEEE-P1363 JWTs with Apple claims", () => {
		const { token, expiresAtSec } = signAscJwt({
			keyId: "TESTKEY123",
			issuerId: "00000000-0000-4000-8000-000000000001",
			privateKey,
			nowSec: 1_700_000_000,
		});
		expect(expiresAtSec).toBe(1_700_000_900);
		const parts = token.split(".");
		expect(parts).toHaveLength(3);
		const [h, p, s] = parts as [string, string, string];
		expect(JSON.parse(Buffer.from(h, "base64url").toString("utf8"))).toEqual({
			alg: "ES256",
			kid: "TESTKEY123",
			typ: "JWT",
		});
		expect(JSON.parse(Buffer.from(p, "base64url").toString("utf8"))).toEqual({
			iss: "00000000-0000-4000-8000-000000000001",
			iat: 1_700_000_000,
			exp: 1_700_000_900,
			aud: "appstoreconnect-v1",
		});
		const sig = Buffer.from(s, "base64url");
		expect(sig.length).toBe(64);
		const ok = verify(
			"sha256",
			Buffer.from(`${h}.${p}`, "utf8"),
			{ key: publicKey, dsaEncoding: "ieee-p1363" },
			sig,
		);
		expect(ok).toBe(true);
	});

	it("rejects non-HTTPS non-loopback API base URLs", () => {
		expect(() => validateApiBase("http://api.example.com")).toThrow(
			/non-HTTPS/,
		);
		expect(validateApiBase("https://api.appstoreconnect.apple.com/")).toBe(
			"https://api.appstoreconnect.apple.com",
		);
		expect(validateApiBase("http://127.0.0.1:8080/")).toBe(
			"http://127.0.0.1:8080",
		);
		expect(validateApiBase("http://[::1]:8080/")).toBe("http://[::1]:8080");
	});

	it("creates version, polls until VALID, rotates JWT, updates live en-CA whatsNew, and submits", async () => {
		const notesPath = makeNotesFile();
		let now = 1_700_000_000_000;
		let buildPolls = 0;
		let versionPolls = 0;
		const seenTokens = new Set<string>();

		const { baseUrl, calls } = await startMockAsc((call, res) => {
			expect(call.auth.startsWith("Bearer ")).toBe(true);
			seenTokens.add(call.auth.slice(7));

			if (call.method === "GET" && call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
					links: { next: null },
				});
			}
			if (
				call.method === "GET" &&
				call.path === "/v1/apps/app-1/appStoreVersions"
			) {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersions",
							id: "ver-015",
							attributes: {
								versionString: "0.1.5",
								appVersionState: "READY_FOR_DISTRIBUTION",
							},
							relationships: {
								build: { data: { type: "builds", id: "build-1806" } },
							},
						},
					],
					included: [
						{
							type: "builds",
							id: "build-1806",
							attributes: { version: "1806" },
						},
					],
					links: { next: null },
				});
			}
			if (
				call.method === "GET" &&
				call.path === "/v1/apps/app-1/reviewSubmissions"
			) {
				return json(res, 200, {
					data: [],
					included: [],
					links: { next: null },
				});
			}
			if (call.method === "GET" && call.path === "/v1/builds") {
				buildPolls += 1;
				if (buildPolls === 1) {
					return json(res, 200, buildDoc("0.1.6", "1824", "PROCESSING"));
				}
				return json(res, 200, buildDoc("0.1.6", "1824", "VALID"));
			}
			if (call.method === "POST" && call.path === "/v1/appStoreVersions") {
				const body = call.body as {
					data: { attributes: Record<string, unknown> };
				};
				expect(body.data.attributes).toEqual({
					platform: "IOS",
					versionString: "0.1.6",
					releaseType: "AFTER_APPROVAL",
				});
				return json(res, 201, {
					data: {
						type: "appStoreVersions",
						id: "ver-016",
						attributes: {
							versionString: "0.1.6",
							appVersionState: "PREPARE_FOR_SUBMISSION",
							releaseType: "AFTER_APPROVAL",
						},
						relationships: {},
					},
				});
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/appStoreVersions/ver-016"
			) {
				return json(res, 200, {
					data: {
						type: "appStoreVersions",
						id: "ver-016",
						attributes: {
							versionString: "0.1.6",
							appVersionState: "PREPARE_FOR_SUBMISSION",
						},
						relationships: {
							build: { data: { type: "builds", id: "build-1824" } },
						},
					},
				});
			}
			if (
				call.method === "GET" &&
				call.path ===
					"/v1/appStoreVersions/ver-016/appStoreVersionLocalizations"
			) {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersionLocalizations",
							id: "loc-enca",
							attributes: { locale: "en-CA", whatsNew: "Old v0.1.5 notes" },
						},
					],
					links: { next: null },
				});
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/appStoreVersionLocalizations/loc-enca"
			) {
				const body = call.body as {
					data: { attributes: Record<string, unknown> };
				};
				expect(Object.keys(body.data.attributes)).toEqual(["whatsNew"]);
				expect(String(body.data.attributes.whatsNew)).toContain(
					"Image gallery:",
				);
				expect(String(body.data.attributes.whatsNew)).not.toContain("version:");
				return json(res, 200, {
					data: {
						type: "appStoreVersionLocalizations",
						id: "loc-enca",
						attributes: {
							locale: "en-CA",
							whatsNew: body.data.attributes.whatsNew,
						},
					},
				});
			}
			if (call.method === "POST" && call.path === "/v1/reviewSubmissions") {
				return json(res, 201, {
					data: {
						type: "reviewSubmissions",
						id: "sub-1",
						attributes: { state: "READY_FOR_REVIEW" },
					},
				});
			}
			if (call.method === "POST" && call.path === "/v1/reviewSubmissionItems") {
				return json(res, 201, {
					data: {
						type: "reviewSubmissionItems",
						id: "item-1",
						attributes: { state: "READY_FOR_REVIEW" },
					},
				});
			}
			if (
				call.method === "GET" &&
				call.path === "/v1/appStoreVersions/ver-016"
			) {
				versionPolls += 1;
				return json(res, 200, {
					data: {
						type: "appStoreVersions",
						id: "ver-016",
						attributes: {
							versionString: "0.1.6",
							appVersionState:
								versionPolls >= 2
									? "READY_FOR_REVIEW"
									: "PREPARE_FOR_SUBMISSION",
						},
					},
				});
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/reviewSubmissions/sub-1"
			) {
				const body = call.body as {
					data: { attributes: Record<string, unknown> };
				};
				expect(body.data.attributes).toEqual({ submitted: true });
				return json(res, 200, {
					data: {
						type: "reviewSubmissions",
						id: "sub-1",
						attributes: { state: "WAITING_FOR_REVIEW" },
					},
				});
			}
			return json(res, 404, {
				errors: [{ code: "NOT_FOUND", title: call.path }],
			});
		});

		const result = await submitToAppStore({
			credentials: {
				keyId: "TESTKEY123",
				issuerId: "00000000-0000-4000-8000-000000000001",
				privateKeyPem: PRIVATE_PEM,
			},
			bundleId: "com.localoperator.mobile",
			version: "0.1.6",
			buildNumber: "1824",
			notesPath,
			previousTag: null,
			releaseType: "AFTER_APPROVAL",
			phasedRelease: false,
			cancelActiveReview: false,
			checkOnly: false,
			waitTimeoutSeconds: 1_800,
			pollIntervalSeconds: 800, // Force JWT rotation across poll sleep
			readyTimeoutSeconds: 60,
			readyPollSeconds: 1,
			apiBase: baseUrl,
			nowMs: () => now,
			sleepMs: async (ms) => {
				now += ms;
			},
			log: () => {},
		});

		expect(result.status).toBe("submitted");
		expect(result.submissionId).toBe("sub-1");
		expect(result.locales.map((l) => l.locale)).toEqual(["en-CA"]);
		expect(seenTokens.size).toBeGreaterThanOrEqual(2);
		// Static review details and content rights are never mutated.
		expect(calls.some((c) => c.path.includes("appStoreReviewDetails"))).toBe(
			false,
		);
		expect(
			calls.some((c) => c.method === "PATCH" && c.path === "/v1/apps/app-1"),
		).toBe(false);
	});

	it("check-only mode performs strictly GET requests and verifies live en-CA locale", async () => {
		const notesPath = makeNotesFile();
		const { baseUrl, calls } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
					links: {},
				});
			}
			if (call.path === "/v1/apps/app-1/appStoreVersions") {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersions",
							id: "ver-015",
							attributes: {
								versionString: "0.1.5",
								appVersionState: "READY_FOR_DISTRIBUTION",
							},
						},
					],
					links: {},
				});
			}
			if (call.path === "/v1/apps/app-1/reviewSubmissions") {
				return json(res, 200, { data: [], links: {} });
			}
			if (call.path === "/v1/builds") {
				return json(res, 200, buildDoc("0.1.6", "1824", "VALID"));
			}
			if (
				call.path ===
				"/v1/appStoreVersions/ver-015/appStoreVersionLocalizations"
			) {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersionLocalizations",
							id: "loc-1",
							attributes: { locale: "en-CA" },
						},
					],
					links: {},
				});
			}
			return json(res, 404, {});
		});

		const result = await submitToAppStore({
			credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
			bundleId: "com.localoperator.mobile",
			version: "0.1.6",
			buildNumber: "1824",
			notesPath,
			previousTag: null,
			releaseType: "AFTER_APPROVAL",
			phasedRelease: false,
			cancelActiveReview: false,
			checkOnly: true,
			waitTimeoutSeconds: 0,
			pollIntervalSeconds: 1,
			readyTimeoutSeconds: 1,
			apiBase: baseUrl,
			log: () => {},
		});

		expect(result.status).toBe("checked_ready");
		expect(result.locales[0]?.locale).toBe("en-CA");
		expect(calls.every((c) => c.method === "GET")).toBe(true);
	});

	it("returns already_submitted idempotently when matching version+build is waiting, and rejects mismatched build", async () => {
		const notesPath = makeNotesFile();
		let attachedBuild = "1824";
		const { baseUrl } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
				});
			}
			if (call.path === "/v1/apps/app-1/appStoreVersions") {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersions",
							id: "ver-016",
							attributes: {
								versionString: "0.1.6",
								appVersionState: "WAITING_FOR_REVIEW",
							},
							relationships: { build: { data: { type: "builds", id: "b-1" } } },
						},
					],
					included: [
						{
							type: "builds",
							id: "b-1",
							attributes: { version: attachedBuild },
						},
					],
				});
			}
			return json(res, 500, {});
		});

		const ok = await submitToAppStore({
			credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
			bundleId: "com.localoperator.mobile",
			version: "0.1.6",
			buildNumber: "1824",
			notesPath,
			previousTag: null,
			releaseType: "AFTER_APPROVAL",
			phasedRelease: false,
			cancelActiveReview: false,
			checkOnly: false,
			waitTimeoutSeconds: 0,
			pollIntervalSeconds: 1,
			readyTimeoutSeconds: 1,
			apiBase: baseUrl,
			log: () => {},
		});
		expect(ok.status).toBe("already_submitted");

		attachedBuild = "1820";
		await expect(
			submitToAppStore({
				credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
				bundleId: "com.localoperator.mobile",
				version: "0.1.6",
				buildNumber: "1824",
				notesPath,
				previousTag: null,
				releaseType: "AFTER_APPROVAL",
				phasedRelease: false,
				cancelActiveReview: false,
				checkOnly: false,
				waitTimeoutSeconds: 0,
				pollIntervalSeconds: 1,
				readyTimeoutSeconds: 1,
				apiBase: baseUrl,
				log: () => {},
			}),
		).rejects.toThrow(/already WAITING_FOR_REVIEW with build 1820/);
	});

	it("fails loudly on active review submission by default, leaving it untouched", async () => {
		const notesPath = makeNotesFile();
		const { baseUrl, calls } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
				});
			}
			if (call.path === "/v1/apps/app-1/appStoreVersions") {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersions",
							id: "ver-015",
							attributes: {
								versionString: "0.1.5",
								appVersionState: "WAITING_FOR_REVIEW",
							},
						},
					],
				});
			}
			if (call.path === "/v1/apps/app-1/reviewSubmissions") {
				return json(res, 200, {
					data: [
						{
							type: "reviewSubmissions",
							id: "sub-old",
							attributes: { state: "WAITING_FOR_REVIEW" },
							relationships: {
								appStoreVersionForReview: {
									data: { type: "appStoreVersions", id: "ver-015" },
								},
							},
						},
					],
					included: [
						{
							type: "appStoreVersions",
							id: "ver-015",
							attributes: { versionString: "0.1.5" },
						},
					],
				});
			}
			return json(res, 500, {});
		});

		await expect(
			submitToAppStore({
				credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
				bundleId: "com.localoperator.mobile",
				version: "0.1.6",
				buildNumber: "1824",
				notesPath,
				previousTag: null,
				releaseType: "AFTER_APPROVAL",
				phasedRelease: false,
				cancelActiveReview: false,
				checkOnly: false,
				waitTimeoutSeconds: 0,
				pollIntervalSeconds: 1,
				readyTimeoutSeconds: 1,
				apiBase: baseUrl,
				log: () => {},
			}),
		).rejects.toThrow(/Leaving it untouched/);
		expect(calls.every((c) => c.method === "GET")).toBe(true);
	});

	it("cancels prior active submission and renames DEVELOPER_REJECTED version when --cancel-active-review is enabled", async () => {
		const notesPath = makeNotesFile();
		let canceled = false;
		const { baseUrl, calls } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
				});
			}
			if (
				call.method === "GET" &&
				call.path === "/v1/apps/app-1/appStoreVersions"
			) {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersions",
							id: "ver-prev",
							attributes: {
								versionString: "0.1.5",
								appVersionState: canceled
									? "DEVELOPER_REJECTED"
									: "WAITING_FOR_REVIEW",
							},
						},
					],
				});
			}
			if (
				call.method === "GET" &&
				call.path === "/v1/apps/app-1/reviewSubmissions"
			) {
				if (!canceled && call.query.includes("WAITING_FOR_REVIEW")) {
					return json(res, 200, {
						data: [
							{
								type: "reviewSubmissions",
								id: "sub-old",
								attributes: { state: "WAITING_FOR_REVIEW" },
							},
						],
					});
				}
				return json(res, 200, { data: [] });
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/reviewSubmissions/sub-old"
			) {
				canceled = true;
				return json(res, 200, {
					data: {
						type: "reviewSubmissions",
						id: "sub-old",
						attributes: { state: "CANCELING" },
					},
				});
			}
			if (call.path === "/v1/builds") {
				return json(res, 200, buildDoc("0.1.6", "1824", "VALID"));
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/appStoreVersions/ver-prev"
			) {
				return json(res, 200, {
					data: {
						type: "appStoreVersions",
						id: "ver-prev",
						attributes: {
							versionString: "0.1.6",
							appVersionState: "READY_FOR_REVIEW",
						},
					},
				});
			}
			if (
				call.method === "GET" &&
				call.path ===
					"/v1/appStoreVersions/ver-prev/appStoreVersionLocalizations"
			) {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersionLocalizations",
							id: "loc-ca",
							attributes: { locale: "en-CA" },
						},
					],
				});
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/appStoreVersionLocalizations/loc-ca"
			) {
				return json(res, 200, {
					data: {
						type: "appStoreVersionLocalizations",
						id: "loc-ca",
						attributes: { locale: "en-CA" },
					},
				});
			}
			if (call.method === "POST" && call.path === "/v1/reviewSubmissions") {
				return json(res, 201, {
					data: {
						type: "reviewSubmissions",
						id: "sub-new",
						attributes: { state: "READY_FOR_REVIEW" },
					},
				});
			}
			if (call.method === "POST" && call.path === "/v1/reviewSubmissionItems") {
				return json(res, 201, {
					data: {
						type: "reviewSubmissionItems",
						id: "item-new",
						attributes: { state: "READY_FOR_REVIEW" },
					},
				});
			}
			if (
				call.method === "GET" &&
				call.path === "/v1/appStoreVersions/ver-prev"
			) {
				return json(res, 200, {
					data: {
						type: "appStoreVersions",
						id: "ver-prev",
						attributes: { appVersionState: "READY_FOR_REVIEW" },
					},
				});
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/reviewSubmissions/sub-new"
			) {
				return json(res, 200, {
					data: {
						type: "reviewSubmissions",
						id: "sub-new",
						attributes: { state: "WAITING_FOR_REVIEW" },
					},
				});
			}
			return json(res, 404, {});
		});

		const result = await submitToAppStore({
			credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
			bundleId: "com.localoperator.mobile",
			version: "0.1.6",
			buildNumber: "1824",
			notesPath,
			previousTag: null,
			releaseType: "AFTER_APPROVAL",
			phasedRelease: false,
			cancelActiveReview: true,
			checkOnly: false,
			waitTimeoutSeconds: 10,
			pollIntervalSeconds: 1,
			readyTimeoutSeconds: 10,
			readyPollSeconds: 1,
			apiBase: baseUrl,
			sleepMs: async () => {},
			log: () => {},
		});

		expect(result.status).toBe("submitted");
		expect(result.canceledSubmissionIds).toEqual(["sub-old"]);
		expect(result.action).toBe("updated draft 0.1.5 -> 0.1.6");
		const buildCheckIdx = calls.findIndex(
			(c) => c.method === "GET" && c.path === "/v1/builds",
		);
		const cancelIdx = calls.findIndex(
			(c) => c.method === "PATCH" && c.path === "/v1/reviewSubmissions/sub-old",
		);
		expect(buildCheckIdx).toBeGreaterThanOrEqual(0);
		expect(cancelIdx).toBeGreaterThan(buildCheckIdx);
	});

	it("fails fast on INVALID build, missing export compliance, malformed links.next, and foreign review items", async () => {
		const notesPath = makeNotesFile();
		let mode: "invalid" | "compliance" | "bad_next" | "foreign_item" =
			"invalid";
		const { baseUrl } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
					links: mode === "bad_next" ? { next: false } : { next: null },
				});
			}
			if (call.path === "/v1/apps/app-1/appStoreVersions") {
				return json(res, 200, {
					data:
						mode === "foreign_item"
							? [
									{
										type: "appStoreVersions",
										id: "ver-016",
										attributes: {
											versionString: "0.1.6",
											appVersionState: "PREPARE_FOR_SUBMISSION",
											releaseType: "AFTER_APPROVAL",
										},
										relationships: {
											build: { data: { type: "builds", id: "build-1824" } },
										},
									},
								]
							: [],
				});
			}
			if (call.path === "/v1/apps/app-1/reviewSubmissions") {
				if (
					mode === "foreign_item" &&
					call.query.includes("READY_FOR_REVIEW")
				) {
					return json(res, 200, {
						data: [
							{
								type: "reviewSubmissions",
								id: "sub-x",
								attributes: { state: "READY_FOR_REVIEW" },
							},
						],
					});
				}
				return json(res, 200, { data: [] });
			}
			if (call.path === "/v1/reviewSubmissions/sub-x/items") {
				const includesVersion = new URLSearchParams(call.query)
					.get("include")
					?.split(",")
					.includes("appStoreVersion");
				return json(res, 200, {
					data: [
						{
							type: "reviewSubmissionItems",
							id: "item-other",
							attributes: { state: "READY_FOR_REVIEW" },
							...(includesVersion
								? {
										relationships: {
											appStoreVersion: {
												data: { type: "appStoreVersions", id: "ver-other" },
											},
										},
									}
								: {}),
						},
					],
				});
			}
			if (
				call.path ===
				"/v1/appStoreVersions/ver-016/appStoreVersionLocalizations"
			) {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersionLocalizations",
							id: "loc-1",
							attributes: { locale: "en-CA" },
						},
					],
				});
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/appStoreVersionLocalizations/loc-1"
			) {
				return json(res, 200, {
					data: { type: "appStoreVersionLocalizations", id: "loc-1" },
				});
			}
			if (call.path === "/v1/builds") {
				if (mode === "invalid")
					return json(res, 200, buildDoc("0.1.6", "1824", "INVALID"));
				if (mode === "compliance") {
					return json(
						res,
						200,
						buildDoc("0.1.6", "1824", "VALID", {
							usesNonExemptEncryption: null,
						}),
					);
				}
				return json(res, 200, buildDoc("0.1.6", "1824", "VALID"));
			}
			return json(res, 404, {});
		});

		const run = () =>
			submitToAppStore({
				credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
				bundleId: "com.localoperator.mobile",
				version: "0.1.6",
				buildNumber: "1824",
				notesPath,
				previousTag: null,
				releaseType: "AFTER_APPROVAL",
				phasedRelease: false,
				cancelActiveReview: false,
				checkOnly: false,
				waitTimeoutSeconds: 60,
				pollIntervalSeconds: 1,
				readyTimeoutSeconds: 1,
				apiBase: baseUrl,
				sleepMs: async () => {},
				log: () => {},
			});

		mode = "invalid";
		await expect(run()).rejects.toThrow(/processingState=INVALID/);
		mode = "compliance";
		await expect(run()).rejects.toThrow(/usesNonExemptEncryption=null/);
		mode = "bad_next";
		await expect(run()).rejects.toThrow(/Malformed links\.next/);
		mode = "foreign_item";
		await expect(run()).rejects.toThrow(/unrelated item/);
	});

	it("fails fast with the real reason when Apple rejected the build UPLOAD, and keeps waiting when the upload lookup is unavailable", async () => {
		const notesPath = makeNotesFile();
		let mode: "failed" | "lookup_down" | "build_present" = "failed";
		let clock = 0;
		const logs: string[] = [];
		const { baseUrl, calls } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
					links: { next: null },
				});
			}
			if (call.path === "/v1/apps/app-1/appStoreVersions") {
				return json(res, 200, { data: [] });
			}
			if (call.path === "/v1/apps/app-1/reviewSubmissions") {
				return json(res, 200, { data: [] });
			}
			if (call.path === "/v1/apps/app-1/buildUploads") {
				if (mode === "lookup_down") return json(res, 403, {});
				return json(res, 200, {
					data: [
						{
							type: "buildUploads",
							id: "upload-old",
							attributes: {
								cfBundleShortVersionString: "0.1.5",
								cfBundleVersion: "1823",
								state: {
									state: "FAILED",
									errors: [
										{ code: "ITMS-99999", description: "Other release" },
									],
								},
							},
						},
						{
							type: "buildUploads",
							id: "upload-1824",
							attributes: {
								cfBundleShortVersionString: "0.1.6",
								cfBundleVersion: "1824",
								state: {
									state: "FAILED",
									errors: [
										{
											code: "ITMS-90683",
											description:
												"Missing purpose string in Info.plist. NSMotionUsageDescription",
										},
									],
								},
							},
						},
					],
					links: { next: null },
				});
			}
			if (call.path === "/v1/builds") {
				if (mode === "build_present") {
					return json(res, 200, buildDoc("0.1.6", "1824", "INVALID"));
				}
				return json(res, 200, {
					data: [],
					included: [],
					links: { next: null },
				});
			}
			return json(res, 404, {});
		});

		const run = () =>
			submitToAppStore({
				credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
				bundleId: "com.localoperator.mobile",
				version: "0.1.6",
				buildNumber: "1824",
				notesPath,
				previousTag: null,
				releaseType: "AFTER_APPROVAL",
				phasedRelease: false,
				cancelActiveReview: false,
				checkOnly: false,
				waitTimeoutSeconds: 60,
				pollIntervalSeconds: 30,
				readyTimeoutSeconds: 1,
				apiBase: baseUrl,
				nowMs: () => clock,
				sleepMs: async (ms) => {
					clock += ms;
				},
				log: (message) => logs.push(message),
			});

		// A FAILED upload record for THIS version+build: reject on the first
		// poll, naming Apple's real errors, instead of timing out 40 minutes
		// later with "last observed: not yet visible".
		mode = "failed";
		const failure = await run().catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(Error);
		const message = (failure as Error).message;
		expect(message).toContain("FAILED the upload of iOS build 0.1.6 (1824)");
		expect(message).toContain("ITMS-90683");
		expect(message).toContain(
			"Missing purpose string in Info.plist. NSMotionUsageDescription",
		);
		expect(message).toContain("NEW build number");
		// A failed upload for a different version+build is not this build's reason.
		expect(message).not.toContain("ITMS-99999");
		expect(calls.filter((call) => call.path === "/v1/builds")).toHaveLength(1);

		// A refused uploads lookup must not break the build wait: the timeout
		// still fires, after exactly one advisory log line.
		mode = "lookup_down";
		clock = 0;
		logs.length = 0;
		await expect(run()).rejects.toThrow(UPLOAD_TIMED_OUT_RE);
		expect(
			logs.filter((line) => line.includes("Could not read build uploads")),
		).toHaveLength(1);

		// When a build record exists, the uploads collection is never queried.
		mode = "build_present";
		clock = 0;
		calls.length = 0;
		await expect(run()).rejects.toThrow(PROCESSING_INVALID_RE);
		expect(
			calls.filter((call) => call.path === "/v1/apps/app-1/buildUploads"),
		).toHaveLength(0);
	});

	it("retries HTTP 429 on GET and surfaces sanitized Apple 409 validation errors without leaking JWTs", async () => {
		const notesPath = makeNotesFile();
		let appsCalls = 0;
		const { baseUrl } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				appsCalls += 1;
				if (appsCalls === 1) {
					return json(
						res,
						429,
						{ errors: [{ code: "RATE_LIMIT" }] },
						{ "Retry-After": "1" },
					);
				}
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
				});
			}
			if (call.path === "/v1/apps/app-1/appStoreVersions") {
				return json(res, 409, {
					errors: [
						{
							code: "STATE_ERROR.ENTITY_STATE_INVALID",
							title: "Age rating incomplete",
							detail: "Answer new age rating questions before submitting.",
							source: { pointer: "/data/attributes/ageRatingDeclaration" },
						},
					],
				});
			}
			return json(res, 404, {});
		});

		await expect(
			submitToAppStore({
				credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
				bundleId: "com.localoperator.mobile",
				version: "0.1.6",
				buildNumber: "1824",
				notesPath,
				previousTag: null,
				releaseType: "AFTER_APPROVAL",
				phasedRelease: false,
				cancelActiveReview: false,
				checkOnly: true,
				waitTimeoutSeconds: 0,
				pollIntervalSeconds: 1,
				readyTimeoutSeconds: 1,
				apiBase: baseUrl,
				sleepMs: async () => {},
				log: () => {},
			}),
		).rejects.toThrow(/Age rating incomplete.*ageRatingDeclaration/);
		expect(appsCalls).toBe(2);
	});

	it("does not cancel active submission when replacement build is INVALID or missing compliance, and refuses UNRESOLVED_ISSUES", async () => {
		const notesPath = makeNotesFile();
		let submissionState: "WAITING_FOR_REVIEW" | "UNRESOLVED_ISSUES" =
			"WAITING_FOR_REVIEW";
		let buildMode: "invalid" | "compliance" = "invalid";
		const { baseUrl, calls } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
				});
			}
			if (call.path === "/v1/apps/app-1/appStoreVersions") {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersions",
							id: "ver-prev",
							attributes: {
								versionString: "0.1.5",
								appVersionState: "WAITING_FOR_REVIEW",
							},
						},
					],
				});
			}
			if (call.path === "/v1/apps/app-1/reviewSubmissions") {
				return json(res, 200, {
					data: [
						{
							type: "reviewSubmissions",
							id: "sub-old",
							attributes: { state: submissionState },
						},
					],
				});
			}
			if (call.path === "/v1/builds") {
				return json(
					res,
					200,
					buildMode === "invalid"
						? buildDoc("0.1.6", "1824", "INVALID")
						: buildDoc("0.1.6", "1824", "VALID", {
								usesNonExemptEncryption: null,
							}),
				);
			}
			return json(res, 500, {});
		});

		const run = () =>
			submitToAppStore({
				credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
				bundleId: "com.localoperator.mobile",
				version: "0.1.6",
				buildNumber: "1824",
				notesPath,
				previousTag: null,
				releaseType: "AFTER_APPROVAL",
				phasedRelease: false,
				cancelActiveReview: true,
				checkOnly: false,
				waitTimeoutSeconds: 10,
				pollIntervalSeconds: 1,
				readyTimeoutSeconds: 1,
				apiBase: baseUrl,
				sleepMs: async () => {},
				log: () => {},
			});

		await expect(run()).rejects.toThrow(/processingState=INVALID/);
		buildMode = "compliance";
		await expect(run()).rejects.toThrow(/usesNonExemptEncryption=null/);
		submissionState = "UNRESOLVED_ISSUES";
		await expect(run()).rejects.toThrow(/UNRESOLVED_ISSUES/);
		expect(calls.every((c) => c.method === "GET")).toBe(true);
	});

	it("reuses open READY_FOR_REVIEW submission when items endpoint requires include=appStoreVersion", async () => {
		const notesPath = makeNotesFile();
		const { baseUrl, calls } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
				});
			}
			if (
				call.method === "GET" &&
				call.path === "/v1/apps/app-1/appStoreVersions"
			) {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersions",
							id: "ver-016",
							attributes: {
								versionString: "0.1.6",
								appVersionState: "READY_FOR_REVIEW",
								releaseType: "AFTER_APPROVAL",
							},
							relationships: {
								build: { data: { type: "builds", id: "build-1824" } },
							},
						},
					],
				});
			}
			if (call.path === "/v1/apps/app-1/reviewSubmissions") {
				if (call.query.includes("READY_FOR_REVIEW")) {
					return json(res, 200, {
						data: [
							{
								type: "reviewSubmissions",
								id: "sub-open",
								attributes: { state: "READY_FOR_REVIEW" },
							},
						],
					});
				}
				return json(res, 200, { data: [] });
			}
			if (call.path === "/v1/builds") {
				return json(res, 200, buildDoc("0.1.6", "1824", "VALID"));
			}
			if (
				call.path ===
				"/v1/appStoreVersions/ver-016/appStoreVersionLocalizations"
			) {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersionLocalizations",
							id: "loc-ca",
							attributes: { locale: "en-CA" },
						},
					],
				});
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/appStoreVersionLocalizations/loc-ca"
			) {
				return json(res, 200, {
					data: { type: "appStoreVersionLocalizations", id: "loc-ca" },
				});
			}
			if (call.path === "/v1/reviewSubmissions/sub-open/items") {
				const includesVersion = new URLSearchParams(call.query)
					.get("include")
					?.split(",")
					.includes("appStoreVersion");
				return json(res, 200, {
					data: [
						{
							type: "reviewSubmissionItems",
							id: "item-existing",
							attributes: { state: "READY_FOR_REVIEW" },
							...(includesVersion
								? {
										relationships: {
											appStoreVersion: {
												data: { type: "appStoreVersions", id: "ver-016" },
											},
										},
									}
								: {}),
						},
					],
				});
			}
			if (
				call.method === "GET" &&
				call.path === "/v1/appStoreVersions/ver-016"
			) {
				return json(res, 200, {
					data: {
						type: "appStoreVersions",
						id: "ver-016",
						attributes: { appVersionState: "READY_FOR_REVIEW" },
					},
				});
			}
			if (
				call.method === "PATCH" &&
				call.path === "/v1/reviewSubmissions/sub-open"
			) {
				return json(res, 200, {
					data: {
						type: "reviewSubmissions",
						id: "sub-open",
						attributes: { state: "WAITING_FOR_REVIEW" },
					},
				});
			}
			return json(res, 404, {});
		});

		const result = await submitToAppStore({
			credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
			bundleId: "com.localoperator.mobile",
			version: "0.1.6",
			buildNumber: "1824",
			notesPath,
			previousTag: null,
			releaseType: "AFTER_APPROVAL",
			phasedRelease: false,
			cancelActiveReview: false,
			checkOnly: false,
			waitTimeoutSeconds: 0,
			pollIntervalSeconds: 1,
			readyTimeoutSeconds: 5,
			apiBase: baseUrl,
			sleepMs: async () => {},
			log: () => {},
		});

		expect(result.status).toBe("submitted");
		expect(result.submissionId).toBe("sub-open");
		expect(
			calls.some(
				(c) => c.method === "POST" && c.path === "/v1/reviewSubmissionItems",
			),
		).toBe(false);
		expect(
			calls.some(
				(c) =>
					c.method === "GET" &&
					c.path === "/v1/reviewSubmissions/sub-open/items" &&
					c.query.includes("include=appStoreVersion"),
			),
		).toBe(true);
	});

	it("deduplicates identical included preReleaseVersions and rejects conflicting duplicates", async () => {
		const notesPath = makeNotesFile();
		let conflicting = false;
		const { baseUrl } = await startMockAsc((call, res) => {
			if (call.path === "/v1/apps") {
				return json(res, 200, {
					data: [
						{
							type: "apps",
							id: "app-1",
							attributes: { bundleId: "com.localoperator.mobile" },
						},
					],
				});
			}
			if (call.path === "/v1/apps/app-1/appStoreVersions") {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersions",
							id: "ver-015",
							attributes: {
								versionString: "0.1.5",
								appVersionState: "READY_FOR_SALE",
							},
						},
					],
				});
			}
			if (call.path === "/v1/apps/app-1/reviewSubmissions") {
				return json(res, 200, { data: [] });
			}
			if (call.path === "/v1/builds") {
				const doc = buildDoc("0.1.6", "1824", "VALID");
				doc.included.push({
					type: "preReleaseVersions",
					id: "train-1",
					attributes: {
						version: conflicting ? "0.1.7" : "0.1.6",
						platform: "IOS",
					},
				});
				return json(res, 200, doc);
			}
			if (
				call.path ===
				"/v1/appStoreVersions/ver-015/appStoreVersionLocalizations"
			) {
				return json(res, 200, {
					data: [
						{
							type: "appStoreVersionLocalizations",
							id: "loc-ca",
							attributes: { locale: "en-CA" },
						},
					],
				});
			}
			return json(res, 404, {});
		});

		const run = () =>
			submitToAppStore({
				credentials: { keyId: "K", issuerId: "I", privateKeyPem: PRIVATE_PEM },
				bundleId: "com.localoperator.mobile",
				version: "0.1.6",
				buildNumber: "1824",
				notesPath,
				previousTag: null,
				releaseType: "AFTER_APPROVAL",
				phasedRelease: false,
				cancelActiveReview: false,
				checkOnly: true,
				waitTimeoutSeconds: 0,
				pollIntervalSeconds: 1,
				readyTimeoutSeconds: 1,
				apiBase: baseUrl,
				log: () => {},
			});

		expect((await run()).status).toBe("checked_ready");
		conflicting = true;
		await expect(run()).rejects.toThrow(/Conflicting preReleaseVersions/);
	});

	it("CLI fails closed on unknown flags like --checkonly without contacting the server", async () => {
		const notesPath = makeNotesFile();
		const { baseUrl, calls } = await startMockAsc((_call, res) =>
			json(res, 500, {}),
		);
		const env = {
			...process.env,
			APPLE_ASC_KEY_ID: "TESTKEY123",
			APPLE_ASC_ISSUER_ID: "00000000-0000-4000-8000-000000000001",
			APPLE_ASC_PRIVATE_KEY_BASE64: Buffer.from(PRIVATE_PEM, "utf8").toString(
				"base64",
			),
		};

		for (const badArgs of [
			[
				SCRIPT,
				"--checkonly",
				"--version",
				"0.1.6",
				"--build-number",
				"1824",
				"--notes-file",
				notesPath,
				"--no-freshness",
				"--api-base",
				baseUrl,
			],
			[
				SCRIPT,
				"--check-only",
				"--version",
				"0.1.6",
				"--tag",
				"v0.1.6",
				"--build-number",
				"1824",
				"--notes-file",
				notesPath,
				"--no-freshness",
				"--api-base",
				baseUrl,
			],
		]) {
			let status = 0;
			try {
				execFileSync(process.execPath, badArgs, {
					encoding: "utf8",
					env,
					stdio: ["ignore", "pipe", "pipe"],
				});
			} catch (error) {
				status = (error as { status: number }).status;
			}
			expect(status).toBe(1);
		}
		expect(calls).toHaveLength(0);
	});
});
