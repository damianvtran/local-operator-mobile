#!/usr/bin/env node
/**
 * Wait for an uploaded iOS build in App Store Connect and submit it for App Review.
 *
 *     node scripts/ci/app-store-submit.ts \
 *       --version 0.1.6 \
 *       --build-number 1824 \
 *       --notes-file release/app-store-notes.md \
 *       --check-only
 *
 *     node scripts/ci/app-store-submit.ts \
 *       --version 0.1.6 \
 *       --build-number 1824 \
 *       --notes-file release/app-store-notes.md \
 *       --release-type AFTER_APPROVAL
 *
 * Credentials arrive ONLY from environment variables (never CLI flags):
 *   APPLE_ASC_KEY_ID             App Store Connect API key id
 *   APPLE_ASC_ISSUER_ID          App Store Connect issuer id
 *   APPLE_ASC_PRIVATE_KEY_PATH   Path to the decoded ES256 `.p8` private key
 *
 * WHY DIRECT APP STORE CONNECT REST API v1 (Node 24 built-in `crypto` + `fetch`)
 * INSTEAD OF `fastlane deliver` ON macOS:
 *   1. Binary upload (`fastlane ios testflight`) needs macOS for iTMSTransporter,
 *      but waiting for Apple processing and submitting for review are pure HTTPS
 *      JSON:API calls — running them on `ubuntu-latest` saves `macos-26` runner
 *      minutes.
 *   2. In pinned `fastlane 2.242.0`, `deliver` skips waiting for build processing
 *      when `build_number:` is set (and selects the latest build across trains
 *      when omitted, which can race a `main` internal build), skips `release_notes`
 *      and `releaseType` when `skip_metadata: true`, and fails `precheck` on API
 *      keys unless IAP checks are disabled.
 *   3. Querying live `appStoreVersionLocalizations` handles the app's configured
 *      primary localization (`en-CA`) and any future locales without creating
 *      blank localizations or touching static listing copy, screenshots,
 *      `contentRightsDeclaration`, or `appStoreReviewDetails` (preserving stored
 *      App Review sign-in credentials).
 *
 * Payload shapes match Apple's App Store Connect API v1 and fastlane 2.242.0's
 * `Spaceship::ConnectAPI::Tunes` client (`appStoreVersions`,
 * `appStoreVersionLocalizations`, `reviewSubmissions`, `reviewSubmissionItems`).
 *
 * Run directly by Node 24+ (type-stripping, zero third-party dependencies).
 */

import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	DEFAULT_NOTES_PATH,
	findPreviousReleaseTag,
	loadAndValidateNotesSet,
	MAX_WHATS_NEW_CHARS,
	normalizeVersion,
	resolveNotesForLocale,
} from "./app-store-notes.ts";

export const DEFAULT_BUNDLE_ID = "com.localoperator.mobile";
export const DEFAULT_API_BASE = "https://api.appstoreconnect.apple.com";

/**
 * Measured on tag v0.1.6 (2026-12-07): TestFlight upload ended at 00:47:00Z
 * (run 47721522276) and build 1824 was validated (`Ready to Submit`) in App
 * Store Connect by 00:56Z (~9 min). A 40-minute default gives >4x headroom for
 * Apple processing variance while staying inside the 45-minute Linux job cap.
 */
export const DEFAULT_WAIT_TIMEOUT_SECONDS = 2_400;
export const DEFAULT_POLL_INTERVAL_SECONDS = 15;
/**
 * Matches fastlane 2.242.0 `deliver/submit_for_review.rb` (10 x 15 s = 150 s)
 * plus a 30 s margin while App Store Connect transitions an attached version
 * to `READY_FOR_REVIEW`.
 */
export const DEFAULT_READY_TIMEOUT_SECONDS = 180;
export const DEFAULT_READY_POLL_SECONDS = 15;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_CANCEL_WAIT_SECONDS = 120;
const MAX_PAGES = 20;
const MAX_TRANSIENT_ATTEMPTS = 3;
const MAX_RETRY_AFTER_SECONDS = 60;
/** Apple caps App Store Connect JWT lifetime at 20 minutes; rotate at 13 min. */
const JWT_LIFETIME_SECONDS = 900;
const JWT_REFRESH_MARGIN_SECONDS = 120;

const POSITIVE_INT = /^[1-9]\d*$/;
const BUNDLE_ID_PATTERN = /^[A-Za-z0-9.-]+$/;

export type ReleaseType = "AFTER_APPROVAL" | "MANUAL";

const SUBMITTED_OR_LIVE_STATES = new Set([
	"ACCEPTED",
	"IN_REVIEW",
	"PENDING_APPLE_RELEASE",
	"PENDING_DEVELOPER_RELEASE",
	"PREORDER_READY_FOR_SALE",
	"PROCESSING_FOR_APP_STORE",
	"PROCESSING_FOR_DISTRIBUTION",
	"READY_FOR_DISTRIBUTION",
	"READY_FOR_SALE",
	"WAITING_FOR_REVIEW",
]);

const EDITABLE_STATES = new Set([
	"DEVELOPER_REJECTED",
	"INVALID_BINARY",
	"METADATA_REJECTED",
	"PREPARE_FOR_SUBMISSION",
	"READY_FOR_REVIEW",
	"REJECTED",
	"WAITING_FOR_EXPORT_COMPLIANCE",
]);

const IN_FLIGHT_VERSION_STATES = new Set(["WAITING_FOR_REVIEW", "IN_REVIEW"]);

const ACTIVE_SUBMISSION_FILTER =
	"WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES,CANCELING,COMPLETING";

type JsonObject = Record<string, unknown>;

type Resource = {
	type: string;
	id: string;
	attributes: JsonObject;
	relationships: JsonObject;
};

type Document = {
	data: unknown;
	included: Resource[];
	next: string | null;
};

export type AscCredentials = {
	keyId: string;
	issuerId: string;
	privateKeyPem: string;
};

export type SubmitOptions = {
	credentials: AscCredentials;
	bundleId: string;
	version: string;
	buildNumber: string;
	notesPath: string;
	previousTag: string | null;
	releaseType: ReleaseType;
	phasedRelease: boolean;
	cancelActiveReview: boolean;
	checkOnly: boolean;
	waitTimeoutSeconds: number;
	pollIntervalSeconds: number;
	readyTimeoutSeconds: number;
	readyPollSeconds?: number;
	cancelWaitSeconds?: number;
	requestTimeoutMs?: number;
	apiBase?: string;
	repoRoot?: string;
	nowMs?: () => number;
	sleepMs?: (ms: number) => Promise<void>;
	log?: (message: string) => void;
};

export type SubmitResult = {
	status: "checked_ready" | "already_submitted" | "submitted";
	version: string;
	buildNumber: string;
	versionId: string | null;
	versionState: string;
	buildId: string;
	submissionId: string | null;
	submissionState: string | null;
	releaseType: ReleaseType;
	phasedRelease: boolean;
	locales: Array<{ locale: string; source: string; charCount: number }>;
	canceledSubmissionIds: string[];
	action: string;
};

function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function asResource(value: unknown, context: string): Resource {
	if (!isObject(value)) {
		throw new Error(`Malformed App Store Connect ${context}: expected object.`);
	}
	const type = asString(value.type);
	const id = asString(value.id);
	if (!type || !id) {
		throw new Error(
			`Malformed App Store Connect ${context}: missing string type/id.`,
		);
	}
	const attributes =
		value.attributes === undefined
			? {}
			: isObject(value.attributes)
				? value.attributes
				: null;
	const relationships =
		value.relationships === undefined
			? {}
			: isObject(value.relationships)
				? value.relationships
				: null;
	if (!attributes || !relationships) {
		throw new Error(
			`Malformed App Store Connect ${context}: invalid attributes/relationships.`,
		);
	}
	return { type, id, attributes, relationships };
}

function relationshipRef(
	resource: Resource,
	name: string,
): { type: string; id: string } | null {
	const rel = resource.relationships[name];
	if (!isObject(rel)) return null;
	const data = rel.data;
	if (data === null || data === undefined) return null;
	if (!isObject(data)) return null;
	const type = asString(data.type);
	const id = asString(data.id);
	return type && id ? { type, id } : null;
}

function versionStateOf(resource: Resource): string {
	return (
		asString(resource.attributes.appVersionState) ??
		asString(resource.attributes.appStoreState) ??
		"UNKNOWN"
	);
}

function base64Url(input: Buffer | string): string {
	return Buffer.from(input).toString("base64url");
}

/** Validate an API base URL: HTTPS everywhere except local loopback test servers. */
export function validateApiBase(raw: string): string {
	const parsed = new URL(raw);
	const isLoopback =
		parsed.hostname === "127.0.0.1" ||
		parsed.hostname === "localhost" ||
		parsed.hostname === "[::1]" ||
		parsed.hostname === "::1";
	if (
		parsed.protocol !== "https:" &&
		!(parsed.protocol === "http:" && isLoopback)
	) {
		throw new Error(
			`Refusing non-HTTPS --api-base "${parsed.origin}" (only loopback HTTP is allowed for tests).`,
		);
	}
	return parsed.toString().replace(/\/+$/, "");
}

/**
 * Create a short-lived App Store Connect ES256 JWT (IEEE P1363 raw r||s).
 * Throws if the private key cannot be parsed as an ECDSA key.
 */
export function signAscJwt(params: {
	keyId: string;
	issuerId: string;
	privateKey: KeyObject;
	nowSec: number;
	lifetimeSeconds?: number;
}): { token: string; expiresAtSec: number } {
	const lifetime = params.lifetimeSeconds ?? JWT_LIFETIME_SECONDS;
	const expiresAtSec = params.nowSec + lifetime;
	const header = base64Url(
		JSON.stringify({ alg: "ES256", kid: params.keyId, typ: "JWT" }),
	);
	const payload = base64Url(
		JSON.stringify({
			iss: params.issuerId,
			iat: params.nowSec,
			exp: expiresAtSec,
			aud: "appstoreconnect-v1",
		}),
	);
	const signingInput = `${header}.${payload}`;
	const signature = sign("sha256", Buffer.from(signingInput, "utf8"), {
		key: params.privateKey,
		dsaEncoding: "ieee-p1363",
	});
	return {
		token: `${signingInput}.${base64Url(signature)}`,
		expiresAtSec,
	};
}

/** Extract safe, actionable JSON:API error diagnostics without echoing auth tokens. */
function formatApiError(
	method: string,
	pathLabel: string,
	status: number,
	bodyText: string,
): string {
	try {
		const parsed: unknown = JSON.parse(bodyText);
		if (
			isObject(parsed) &&
			Array.isArray(parsed.errors) &&
			parsed.errors.length > 0
		) {
			const items = parsed.errors.slice(0, 5).map((entry) => {
				if (!isObject(entry)) return "unknown error";
				const code = asString(entry.code) ?? "UNKNOWN";
				const title = asString(entry.title) ?? "";
				const detail = asString(entry.detail) ?? "";
				const pointer = isObject(entry.source)
					? asString(entry.source.pointer)
					: null;
				const parts = [code];
				if (title) parts.push(title);
				if (detail && detail !== title) parts.push(detail);
				if (pointer) parts.push(`(at ${pointer})`);
				return parts.join(": ").slice(0, 300);
			});
			return `App Store Connect API ${method} ${pathLabel} returned HTTP ${status}: ${items.join(" | ")}`;
		}
	} catch {
		// Non-JSON response body; omit raw body to avoid echoing unexpected content.
	}
	return `App Store Connect API ${method} ${pathLabel} returned HTTP ${status}.`;
}

function parseRetryAfterMs(header: string | null): number {
	if (!header) return 2_000;
	const seconds = Number(header.trim());
	if (Number.isFinite(seconds) && seconds > 0) {
		return Math.min(seconds, MAX_RETRY_AFTER_SECONDS) * 1_000;
	}
	return 2_000;
}

class AscHttpError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = "AscHttpError";
		this.status = status;
	}
}

class AscClient {
	private readonly baseUrl: string;
	private readonly origin: string;
	private readonly keyId: string;
	private readonly issuerId: string;
	private readonly privateKey: KeyObject;
	private readonly checkOnly: boolean;
	private readonly timeoutMs: number;
	private readonly nowMs: () => number;
	private readonly sleepMs: (ms: number) => Promise<void>;
	private cachedToken: { token: string; expiresAtSec: number } | null = null;

	constructor(params: {
		baseUrl: string;
		credentials: AscCredentials;
		checkOnly: boolean;
		timeoutMs: number;
		nowMs: () => number;
		sleepMs: (ms: number) => Promise<void>;
	}) {
		this.baseUrl = validateApiBase(params.baseUrl);
		this.origin = new URL(this.baseUrl).origin;
		this.keyId = params.credentials.keyId.trim();
		this.issuerId = params.credentials.issuerId.trim();
		if (!this.keyId || !this.issuerId) {
			throw new Error(
				"APPLE_ASC_KEY_ID and APPLE_ASC_ISSUER_ID must be non-empty.",
			);
		}
		try {
			this.privateKey = createPrivateKey(params.credentials.privateKeyPem);
		} catch {
			throw new Error(
				"Could not parse the App Store Connect .p8 private key. Verify APPLE_ASC_PRIVATE_KEY_BASE64 decodes to a valid PKCS#8 EC private key.",
			);
		}
		if (this.privateKey.asymmetricKeyType !== "ec") {
			throw new Error(
				`Expected an EC (.p8) App Store Connect private key, got "${this.privateKey.asymmetricKeyType ?? "unknown"}".`,
			);
		}
		this.checkOnly = params.checkOnly;
		this.timeoutMs = params.timeoutMs;
		this.nowMs = params.nowMs;
		this.sleepMs = params.sleepMs;
	}

	private bearerToken(): string {
		const nowSec = Math.floor(this.nowMs() / 1_000);
		if (
			this.cachedToken === null ||
			nowSec >= this.cachedToken.expiresAtSec - JWT_REFRESH_MARGIN_SECONDS
		) {
			this.cachedToken = signAscJwt({
				keyId: this.keyId,
				issuerId: this.issuerId,
				privateKey: this.privateKey,
				nowSec,
			});
		}
		return this.cachedToken.token;
	}

	private parseDocument(bodyText: string, pathLabel: string): Document {
		let parsed: unknown;
		try {
			parsed = JSON.parse(bodyText);
		} catch {
			throw new Error(
				`Malformed JSON from App Store Connect API on ${pathLabel}.`,
			);
		}
		if (!isObject(parsed)) {
			throw new Error(
				`Unexpected non-object JSON response from App Store Connect API on ${pathLabel}.`,
			);
		}
		let next: string | null = null;
		if (parsed.links !== undefined) {
			if (!isObject(parsed.links)) {
				throw new Error(
					`Malformed pagination links in App Store Connect response on ${pathLabel}.`,
				);
			}
			const rawNext = parsed.links.next;
			if (rawNext !== undefined && rawNext !== null) {
				if (typeof rawNext !== "string" || rawNext.length === 0) {
					throw new Error(
						`Malformed links.next value in App Store Connect response on ${pathLabel}.`,
					);
				}
				const resolved = new URL(rawNext, this.baseUrl);
				if (resolved.origin !== this.origin) {
					throw new Error(
						`Refusing cross-origin pagination link from App Store Connect response on ${pathLabel}.`,
					);
				}
				next = resolved.toString();
			}
		}
		const included: Resource[] = [];
		if (parsed.included !== undefined) {
			if (!Array.isArray(parsed.included)) {
				throw new Error(
					`Malformed included array in App Store Connect response on ${pathLabel}.`,
				);
			}
			for (const entry of parsed.included) {
				included.push(asResource(entry, `included item on ${pathLabel}`));
			}
		}
		return { data: parsed.data, included, next };
	}

	async request(
		method: "GET" | "POST" | "PATCH",
		pathOrUrl: string,
		body?: JsonObject,
	): Promise<Document | null> {
		if (this.checkOnly && method !== "GET") {
			throw new Error(
				`Internal guard refused ${method} ${pathOrUrl} while --check-only is active.`,
			);
		}
		const url = pathOrUrl.startsWith("http")
			? pathOrUrl
			: `${this.baseUrl}${pathOrUrl}`;
		const pathLabel = new URL(url).pathname;

		for (let attempt = 1; attempt <= MAX_TRANSIENT_ATTEMPTS; attempt++) {
			let response: Response;
			try {
				response = await fetch(url, {
					method,
					headers: {
						Authorization: `Bearer ${this.bearerToken()}`,
						Accept: "application/json",
						...(body !== undefined
							? { "Content-Type": "application/json" }
							: {}),
					},
					...(body !== undefined ? { body: JSON.stringify(body) } : {}),
					signal: AbortSignal.timeout(this.timeoutMs),
				});
			} catch (error) {
				if (method === "GET" && attempt < MAX_TRANSIENT_ATTEMPTS) {
					await this.sleepMs(attempt * 1_500);
					continue;
				}
				const reason = error instanceof Error ? error.message : String(error);
				throw new Error(
					`Network error calling App Store Connect ${method} ${pathLabel}: ${reason}`,
				);
			}

			if (response.status === 204) return null;
			const bodyText = await response.text();
			if (response.ok) {
				return bodyText.length === 0
					? null
					: this.parseDocument(bodyText, pathLabel);
			}

			const retryableStatus =
				response.status === 429 ||
				(method !== "POST" &&
					(response.status === 500 ||
						response.status === 502 ||
						response.status === 503 ||
						response.status === 504));
			if (retryableStatus && attempt < MAX_TRANSIENT_ATTEMPTS) {
				const waitMs =
					response.status === 429
						? parseRetryAfterMs(response.headers.get("retry-after"))
						: attempt * 2_000;
				await this.sleepMs(waitMs);
				continue;
			}
			throw new AscHttpError(
				response.status,
				formatApiError(method, pathLabel, response.status, bodyText),
			);
		}

		throw new Error(
			`Exhausted retries calling App Store Connect ${method} ${pathLabel}.`,
		);
	}

	async getCollection(
		path: string,
	): Promise<{ data: Resource[]; included: Resource[] }> {
		const data: Resource[] = [];
		const included: Resource[] = [];
		let cursor: string | null = path;
		let page = 0;
		while (cursor !== null) {
			page += 1;
			if (page > MAX_PAGES) {
				throw new Error(
					`App Store Connect pagination exceeded ${MAX_PAGES} pages on ${path}.`,
				);
			}
			const doc = await this.request("GET", cursor);
			if (!doc || !Array.isArray(doc.data)) {
				throw new Error(
					`Expected array data in App Store Connect response on ${path}.`,
				);
			}
			for (const entry of doc.data) {
				data.push(asResource(entry, `resource on ${path}`));
			}
			included.push(...doc.included);
			cursor = doc.next;
		}
		return { data, included };
	}

	async getSingle(
		path: string,
		allowNull = false,
	): Promise<{ data: Resource | null; included: Resource[] }> {
		const doc = await this.request("GET", path);
		if (!doc || doc.data === null || doc.data === undefined) {
			if (allowNull) return { data: null, included: doc?.included ?? [] };
			throw new Error(`Expected resource object on ${path}, got empty data.`);
		}
		return {
			data: asResource(doc.data, `resource on ${path}`),
			included: doc.included,
		};
	}
}

function query(
	path: string,
	params: Record<string, string | number | undefined>,
): string {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined) search.set(key, String(value));
	}
	const encoded = search.toString();
	return encoded.length > 0 ? `${path}?${encoded}` : path;
}

/** Verify compound JSON:API linkage for the exact iOS `(version, buildNumber)` build. */
function findMatchingIosBuild(
	collection: { data: Resource[]; included: Resource[] },
	appId: string,
	version: string,
	buildNumber: string,
): Resource | null {
	// Deduplicate included resources by (type, id) across paginated responses.
	const trainsById = new Map<string, Resource>();
	for (const item of collection.included) {
		if (item.type !== "preReleaseVersions") continue;
		const existing = trainsById.get(item.id);
		if (existing) {
			if (
				asString(existing.attributes.version) !==
					asString(item.attributes.version) ||
				asString(existing.attributes.platform) !==
					asString(item.attributes.platform)
			) {
				throw new Error(
					`Conflicting preReleaseVersions records for id "${item.id}" in App Store Connect response.`,
				);
			}
			continue;
		}
		trainsById.set(item.id, item);
	}
	const matches: Resource[] = [];
	for (const build of collection.data) {
		if (build.type !== "builds") continue;
		if (asString(build.attributes.version) !== buildNumber) continue;
		const appRef = relationshipRef(build, "app");
		if (!appRef || appRef.type !== "apps" || appRef.id !== appId) continue;
		const preRef = relationshipRef(build, "preReleaseVersion");
		if (!preRef || preRef.type !== "preReleaseVersions") continue;
		const train = trainsById.get(preRef.id);
		if (
			train &&
			asString(train.attributes.version) === version &&
			asString(train.attributes.platform) === "IOS"
		) {
			matches.push(build);
		}
	}
	if (matches.length > 1) {
		throw new Error(
			`Expected at most one App Store Connect build for iOS ${version} (${buildNumber}), found ${matches.length}.`,
		);
	}
	return matches[0] ?? null;
}

async function resolveAttachedBuildNumber(
	client: AscClient,
	versionResource: Resource,
	included: Resource[],
): Promise<{ id: string | null; buildNumber: string | null }> {
	const ref = relationshipRef(versionResource, "build");
	if (!ref) return { id: null, buildNumber: null };
	const fromIncluded = included.find(
		(item) => item.type === "builds" && item.id === ref.id,
	);
	if (fromIncluded) {
		return {
			id: ref.id,
			buildNumber: asString(fromIncluded.attributes.version),
		};
	}
	try {
		const fetched = await client.getSingle(
			`/v1/appStoreVersions/${encodeURIComponent(versionResource.id)}/build`,
			true,
		);
		return {
			id: ref.id,
			buildNumber: fetched.data
				? asString(fetched.data.attributes.version)
				: null,
		};
	} catch (error) {
		if (error instanceof AscHttpError && error.status === 404) {
			return { id: ref.id, buildNumber: null };
		}
		throw error;
	}
}

/**
 * The FAILED upload record for one iOS `(version, buildNumber)`, as the
 * human-readable errors to report — or null when no upload with that
 * version+build has failed. A failed upload never produces a `/v1/builds`
 * record at all, which is why the old wait simply timed out for 40 minutes
 * while Apple had already rejected the binary (ITMS-90683, uploads
 * 0.3.11–0.3.16).
 *
 * The collection is app-scoped (`/v1/apps/{id}/buildUploads`): the top-level
 * `/v1/buildUploads` is 403. Each record carries `cfBundleShortVersionString`
 * and `cfBundleVersion`, and `state` is an object with its own `state` enum
 * plus `errors`/`warnings` arrays (`BuildUpload.Attributes.State`).
 *
 * Only reports failure when EVERY matching upload is FAILED: a later retry of
 * the same number that is still processing must keep the wait running.
 */
function findFailedBuildUploadErrors(
	collection: { data: Resource[] },
	version: string,
	buildNumber: string,
): string[] | null {
	const matches = collection.data.filter(
		(item) =>
			item.type === "buildUploads" &&
			asString(item.attributes.cfBundleShortVersionString) === version &&
			asString(item.attributes.cfBundleVersion) === buildNumber,
	);
	if (matches.length === 0) return null;
	const states = matches.map((item) => {
		const raw = item.attributes.state;
		if (!isObject(raw)) return { state: "UNKNOWN", errors: [] as string[] };
		const errors: string[] = [];
		if (Array.isArray(raw.errors)) {
			for (const entry of raw.errors) {
				if (!isObject(entry)) continue;
				const code = asString(entry.code);
				const description = asString(entry.description);
				const parts = [code, description].filter(
					(part): part is string => part !== null,
				);
				if (parts.length > 0) errors.push(parts.join(": "));
			}
		}
		return { state: asString(raw.state) ?? "UNKNOWN", errors };
	});
	if (!states.every((entry) => entry.state === "FAILED")) return null;
	return [...new Set(states.flatMap((entry) => entry.errors))];
}

async function waitForValidBuild(params: {
	client: AscClient;
	appId: string;
	version: string;
	buildNumber: string;
	timeoutSeconds: number;
	pollIntervalSeconds: number;
	nowMs: () => number;
	sleepMs: (ms: number) => Promise<void>;
	log: (message: string) => void;
}): Promise<Resource> {
	const deadlineMs = params.nowMs() + params.timeoutSeconds * 1_000;
	let lastState = "not yet visible";
	let attempt = 0;
	let uploadLookupWarned = false;

	/* Fail fast on a rejected UPLOAD: Apple answers the upload POST with 2xx and
	 * then fails it asynchronously (the TestFlight step prints "Successfully
	 * uploaded" either way), and no `/v1/builds` record ever appears, so without
	 * this lookup the wait can only time out. Advisory on transport/HTTP errors:
	 * the build status wait must not break because the uploads endpoint
	 * refused or was unavailable. */
	const checkFailedUpload = async (): Promise<string | null> => {
		try {
			const uploads = await params.client.getCollection(
				query(`/v1/apps/${encodeURIComponent(params.appId)}/buildUploads`, {
					limit: 50,
				}),
			);
			const errors = findFailedBuildUploadErrors(
				uploads,
				params.version,
				params.buildNumber,
			);
			if (errors === null) return null;
			const detail =
				errors.length > 0 ? errors.join(" | ") : "no error detail reported";
			return (
				`App Store Connect FAILED the upload of iOS build ${params.version} (${params.buildNumber}): ${detail}. ` +
				"No build record will appear for it, and the failed upload's build number cannot be reused — " +
				"fix the rejection above and re-upload with a NEW build number."
			);
		} catch (error) {
			if (!uploadLookupWarned) {
				uploadLookupWarned = true;
				params.log(
					`Could not read build uploads for app ${params.appId} (${error instanceof Error ? error.message : String(error)}); continuing to wait for /v1/builds.`,
				);
			}
			return null;
		}
	};

	for (;;) {
		attempt += 1;
		const response = await params.client.getCollection(
			query("/v1/builds", {
				"filter[app]": params.appId,
				"filter[preReleaseVersion.version]": params.version,
				"filter[preReleaseVersion.platform]": "IOS",
				"filter[version]": params.buildNumber,
				include: "app,preReleaseVersion",
				limit: 10,
			}),
		);
		const build = findMatchingIosBuild(
			response,
			params.appId,
			params.version,
			params.buildNumber,
		);

		if (build) {
			const state = asString(build.attributes.processingState) ?? "UNKNOWN";
			lastState = state;
			if (build.attributes.expired === true) {
				throw new Error(
					`Build ${params.version} (${params.buildNumber}) is expired in App Store Connect and cannot be submitted.`,
				);
			}
			if (state === "INVALID" || state === "FAILED") {
				throw new Error(
					`App Store Connect rejected build ${params.version} (${params.buildNumber}) with processingState=${state}.`,
				);
			}
			if (state === "VALID") {
				const usesNonExempt = build.attributes.usesNonExemptEncryption;
				if (usesNonExempt !== false) {
					throw new Error(
						`Build ${params.version} (${params.buildNumber}) has usesNonExemptEncryption=${String(usesNonExempt)} instead of false. Confirm ITSAppUsesNonExemptEncryption=false in app.config.ts before submitting.`,
					);
				}
				params.log(
					`Confirmed VALID iOS build ${params.version} (${params.buildNumber}) [id=${build.id}, usesNonExemptEncryption=false].`,
				);
				return build;
			}
		} else {
			lastState = "not yet visible";
			const uploadFailure = await checkFailedUpload();
			if (uploadFailure !== null) throw new Error(uploadFailure);
		}

		const remainingMs = deadlineMs - params.nowMs();
		if (remainingMs <= 0) {
			throw new Error(
				`Timed out waiting for iOS build ${params.version} (${params.buildNumber}) to reach processingState=VALID (last observed: ${lastState}, attempts: ${attempt}). The GitHub Release and TestFlight upload are unaffected — retry via app-store-submit.yml once Apple finishes processing.`,
			);
		}
		const waitMs = Math.min(params.pollIntervalSeconds * 1_000, remainingMs);
		params.log(
			`Waiting for iOS build ${params.version} (${params.buildNumber}) — currently ${lastState}; next check in ${Math.ceil(waitMs / 1_000)}s.`,
		);
		await params.sleepMs(waitMs);
	}
}

/**
 * Full fail-closed App Store submission flow (or read-only readiness check when
 * `options.checkOnly` is true).
 */
export async function submitToAppStore(
	options: SubmitOptions,
): Promise<SubmitResult> {
	if (!BUNDLE_ID_PATTERN.test(options.bundleId)) {
		throw new Error(`Invalid bundle ID "${options.bundleId}".`);
	}
	const version = normalizeVersion(options.version, "--version");
	if (!POSITIVE_INT.test(options.buildNumber)) {
		throw new Error(
			`--build-number "${options.buildNumber}" must be a positive integer.`,
		);
	}
	if (
		options.releaseType !== "AFTER_APPROVAL" &&
		options.releaseType !== "MANUAL"
	) {
		throw new Error(
			`--release-type "${String(options.releaseType)}" must be AFTER_APPROVAL or MANUAL.`,
		);
	}

	const log = options.log ?? ((msg: string) => console.log(msg));
	const nowMs = options.nowMs ?? (() => Date.now());
	const sleepMs =
		options.sleepMs ??
		((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

	// Step 1: Validate authored App Store "What's New" notes BEFORE touching Apple.
	const notesSet = loadAndValidateNotesSet({
		notesPath: options.notesPath,
		expectedVersion: version,
		previousTag: options.previousTag,
		repoRoot: options.repoRoot,
	});
	log(
		`Validated App Store release notes for ${version} (${notesSet.defaultNotes.charCount}/${MAX_WHATS_NEW_CHARS} chars, ${notesSet.defaultNotes.bullets.length} bullets, ${notesSet.overrides.size} locale override(s)).`,
	);

	const client = new AscClient({
		baseUrl: options.apiBase ?? DEFAULT_API_BASE,
		credentials: options.credentials,
		checkOnly: options.checkOnly,
		timeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
		nowMs,
		sleepMs,
	});

	// Step 2: Locate the exact app record by bundle identifier.
	const apps = await client.getCollection(
		query("/v1/apps", { "filter[bundleId]": options.bundleId, limit: 10 }),
	);
	const matchingApps = apps.data.filter(
		(item) =>
			item.type === "apps" &&
			asString(item.attributes.bundleId) === options.bundleId,
	);
	if (matchingApps.length !== 1 || !matchingApps[0]) {
		throw new Error(
			`Expected exactly one App Store Connect app for bundleId "${options.bundleId}", found ${matchingApps.length}.`,
		);
	}
	const app = matchingApps[0];
	log(`Resolved App Store Connect app ${options.bundleId} [id=${app.id}].`);

	// Step 3: Inspect existing iOS App Store versions.
	let versionsResponse = await client.getCollection(
		query(`/v1/apps/${encodeURIComponent(app.id)}/appStoreVersions`, {
			"filter[platform]": "IOS",
			include: "build",
			limit: 50,
		}),
	);
	const targetVersions = versionsResponse.data.filter(
		(item) => asString(item.attributes.versionString) === version,
	);
	const existingSubmittedTarget = targetVersions.find((item) =>
		SUBMITTED_OR_LIVE_STATES.has(versionStateOf(item)),
	);
	if (existingSubmittedTarget) {
		const state = versionStateOf(existingSubmittedTarget);
		const attached = await resolveAttachedBuildNumber(
			client,
			existingSubmittedTarget,
			versionsResponse.included,
		);
		if (attached.buildNumber !== options.buildNumber) {
			throw new Error(
				`App Store version ${version} is already ${state} with build ${attached.buildNumber ?? "unknown"}, which differs from requested build ${options.buildNumber}.`,
			);
		}
		log(
			`App Store version ${version} (build ${options.buildNumber}) is already ${state}; no submission needed.`,
		);
		return {
			status: "already_submitted",
			version,
			buildNumber: options.buildNumber,
			versionId: existingSubmittedTarget.id,
			versionState: state,
			buildId: attached.id ?? "",
			submissionId: null,
			submissionState: state,
			releaseType: options.releaseType,
			phasedRelease: options.phasedRelease,
			locales: [],
			canceledSubmissionIds: [],
			action: `already ${state} with matching build ${options.buildNumber}`,
		};
	}

	// Step 4: Check for conflicting active review submissions or in-flight versions.
	const activeSubmissions = await client.getCollection(
		query(`/v1/apps/${encodeURIComponent(app.id)}/reviewSubmissions`, {
			"filter[platform]": "IOS",
			"filter[state]": ACTIVE_SUBMISSION_FILTER,
			include: "appStoreVersionForReview",
			limit: 20,
		}),
	);
	const conflictingVersions = versionsResponse.data.filter(
		(item) =>
			asString(item.attributes.versionString) !== version &&
			IN_FLIGHT_VERSION_STATES.has(versionStateOf(item)),
	);

	const describeSubmission = (sub: Resource): string => {
		const state = asString(sub.attributes.state) ?? "UNKNOWN";
		const vRef = relationshipRef(sub, "appStoreVersionForReview");
		const vObj = vRef
			? activeSubmissions.included.find(
					(item) => item.type === "appStoreVersions" && item.id === vRef.id,
				)
			: undefined;
		const vStr = vObj ? asString(vObj.attributes.versionString) : null;
		return `${sub.id} (${state}${vStr ? `, version ${vStr}` : ""})`;
	};
	const hasConflict =
		activeSubmissions.data.length > 0 || conflictingVersions.length > 0;
	const conflictSummary = hasConflict
		? [
				...activeSubmissions.data.map(describeSubmission),
				...conflictingVersions.map(
					(item) =>
						`version ${asString(item.attributes.versionString) ?? item.id} (${versionStateOf(item)})`,
				),
			].join(", ")
		: "";

	if (hasConflict) {
		if (!options.cancelActiveReview) {
			throw new Error(
				`An active iOS App Store review submission already exists (${conflictSummary}). Leaving it untouched. Wait for review to finish, or dispatch app-store-submit.yml with cancel_active_review=true to supersede it.`,
			);
		}
		if (activeSubmissions.data.length === 0) {
			throw new Error(
				`Conflicting in-flight iOS version found (${conflictSummary}) without an active reviewSubmissions record to cancel automatically. Resolve it in App Store Connect first.`,
			);
		}
		for (const sub of activeSubmissions.data) {
			const state = asString(sub.attributes.state) ?? "UNKNOWN";
			if (state === "UNRESOLVED_ISSUES") {
				throw new Error(
					`Review submission ${describeSubmission(sub)} has UNRESOLVED_ISSUES from App Review. Refusing automatic cancellation; resolve the review feedback in App Store Connect first.`,
				);
			}
			if (state === "CANCELING" || state === "COMPLETING") {
				throw new Error(
					`Review submission ${sub.id} is already in transitional state ${state}; wait briefly and retry.`,
				);
			}
		}
	}

	const checkEditableVersions = (
		response: { data: Resource[]; included: Resource[] },
		allowDeveloperRejected: boolean,
	): {
		existingEditableTarget: Resource | undefined;
		otherEditableVersions: Resource[];
	} => {
		const targetEditable = response.data.find(
			(item) =>
				asString(item.attributes.versionString) === version &&
				EDITABLE_STATES.has(versionStateOf(item)),
		);
		const otherEditable = response.data.filter(
			(item) =>
				asString(item.attributes.versionString) !== version &&
				EDITABLE_STATES.has(versionStateOf(item)),
		);
		const foreignBlocked = otherEditable.find((item) => {
			const state = versionStateOf(item);
			if (state === "PREPARE_FOR_SUBMISSION") return false;
			if (state === "DEVELOPER_REJECTED" && allowDeveloperRejected) {
				return false;
			}
			return true;
		});
		if (!targetEditable && foreignBlocked) {
			const foreignVer =
				asString(foreignBlocked.attributes.versionString) ?? foreignBlocked.id;
			const foreignState = versionStateOf(foreignBlocked);
			throw new Error(
				`An editable iOS version ${foreignVer} is in state ${foreignState}. Refusing to overwrite it automatically; resolve or update it in App Store Connect first.`,
			);
		}
		if (!targetEditable && otherEditable.length > 1) {
			throw new Error(
				`Found ${otherEditable.length} editable iOS versions; refusing to guess which one to update.`,
			);
		}
		return {
			existingEditableTarget: targetEditable,
			otherEditableVersions: otherEditable,
		};
	};

	// Pre-check editable versions BEFORE waiting or canceling anything.
	let { existingEditableTarget, otherEditableVersions } = checkEditableVersions(
		versionsResponse,
		false,
	);

	// Step 5: Verify the replacement `(version, buildNumber)` build is VALID and
	// export-compliant BEFORE canceling any prior active review submission.
	const build = await waitForValidBuild({
		client,
		appId: app.id,
		version,
		buildNumber: options.buildNumber,
		timeoutSeconds: options.waitTimeoutSeconds,
		pollIntervalSeconds: options.pollIntervalSeconds,
		nowMs,
		sleepMs,
		log,
	});

	const canceledSubmissionIds: string[] = [];
	if (hasConflict && options.checkOnly) {
		log(
			`Active review submission detected (${conflictSummary}); would cancel because cancel_active_review=true (skipped in --check-only).`,
		);
	}

	// Step 6: Read-only readiness report (`--check-only` stops before any write).
	if (options.checkOnly) {
		const referenceVersion =
			existingEditableTarget ??
			otherEditableVersions[0] ??
			versionsResponse.data.find((item) => {
				const st = versionStateOf(item);
				return st === "READY_FOR_DISTRIBUTION" || st === "READY_FOR_SALE";
			}) ??
			versionsResponse.data[0] ??
			null;
		const resolvedLocales: Array<{
			locale: string;
			source: string;
			charCount: number;
		}> = [];
		if (referenceVersion) {
			const locResp = await client.getCollection(
				query(
					`/v1/appStoreVersions/${encodeURIComponent(referenceVersion.id)}/appStoreVersionLocalizations`,
					{ limit: 50 },
				),
			);
			for (const loc of locResp.data) {
				const locale = asString(loc.attributes.locale) ?? "unknown";
				const note = resolveNotesForLocale(notesSet, locale);
				resolvedLocales.push({
					locale,
					source: note.source,
					charCount: note.charCount,
				});
			}
		}
		if (resolvedLocales.length === 0) {
			throw new Error(
				"Could not confirm any live App Store version localization in App Store Connect.",
			);
		}
		const action = existingEditableTarget
			? `reuse editable ${version} (${versionStateOf(existingEditableTarget)})`
			: otherEditableVersions[0]
				? `rename draft ${asString(otherEditableVersions[0].attributes.versionString) ?? "unknown"} -> ${version}`
				: `create new iOS version ${version}`;
		log(
			`CHECK-ONLY READY: would ${action}, attach build ${options.buildNumber}, update whatsNew for [${resolvedLocales.map((l) => `${l.locale} (${l.charCount} chars)`).join(", ")}], releaseType=${options.releaseType}, phasedRelease=${String(options.phasedRelease)}.`,
		);
		return {
			status: "checked_ready",
			version,
			buildNumber: options.buildNumber,
			versionId: existingEditableTarget?.id ?? null,
			versionState: existingEditableTarget
				? versionStateOf(existingEditableTarget)
				: "NEW",
			buildId: build.id,
			submissionId: null,
			submissionState: null,
			releaseType: options.releaseType,
			phasedRelease: options.phasedRelease,
			locales: resolvedLocales,
			canceledSubmissionIds,
			action,
		};
	}

	// Step 6b: Only after replacement build validation passes, cancel explicit prior active reviews.
	if (hasConflict) {
		for (const sub of activeSubmissions.data) {
			log(
				`Canceling prior active review submission ${describeSubmission(sub)}...`,
			);
			await client.request(
				"PATCH",
				`/v1/reviewSubmissions/${encodeURIComponent(sub.id)}`,
				{
					data: {
						type: "reviewSubmissions",
						id: sub.id,
						attributes: { canceled: true },
					},
				},
			);
			canceledSubmissionIds.push(sub.id);
		}

		// Wait until Apple clears the canceled submission before editing versions.
		const cancelDeadline =
			nowMs() +
			(options.cancelWaitSeconds ?? DEFAULT_CANCEL_WAIT_SECONDS) * 1_000;
		const cancelPollMs = Math.min(options.pollIntervalSeconds, 10) * 1_000;
		for (;;) {
			const check = await client.getCollection(
				query(`/v1/apps/${encodeURIComponent(app.id)}/reviewSubmissions`, {
					"filter[platform]": "IOS",
					"filter[state]": ACTIVE_SUBMISSION_FILTER,
					limit: 20,
				}),
			);
			if (check.data.length === 0) break;
			const remaining = cancelDeadline - nowMs();
			if (remaining <= 0) {
				throw new Error(
					`Timed out waiting for canceled review submission(s) ${canceledSubmissionIds.join(", ")} to finish canceling.`,
				);
			}
			await sleepMs(Math.min(cancelPollMs, remaining));
		}

		// Refresh versions so the newly DEVELOPER_REJECTED version is visible.
		versionsResponse = await client.getCollection(
			query(`/v1/apps/${encodeURIComponent(app.id)}/appStoreVersions`, {
				"filter[platform]": "IOS",
				include: "build",
				limit: 50,
			}),
		);
		({ existingEditableTarget, otherEditableVersions } = checkEditableVersions(
			versionsResponse,
			true,
		));
	}

	// Step 7: Create or reuse the editable App Store version (without touching
	// copyright, deprecated usesIdfa, contentRightsDeclaration, or review creds).
	let editableVersion: Resource;
	let actionLabel: string;
	if (existingEditableTarget) {
		editableVersion = existingEditableTarget;
		actionLabel = `reused editable ${version}`;
		if (
			asString(editableVersion.attributes.releaseType) !== options.releaseType
		) {
			const patched = await client.request(
				"PATCH",
				`/v1/appStoreVersions/${encodeURIComponent(editableVersion.id)}`,
				{
					data: {
						type: "appStoreVersions",
						id: editableVersion.id,
						attributes: { releaseType: options.releaseType },
					},
				},
			);
			if (patched?.data) {
				editableVersion = asResource(patched.data, "patched appStoreVersion");
			}
		}
		log(
			`Reusing editable iOS version ${version} [id=${editableVersion.id}, state=${versionStateOf(editableVersion)}].`,
		);
	} else if (otherEditableVersions[0]) {
		const draft = otherEditableVersions[0];
		const priorVersion = asString(draft.attributes.versionString) ?? draft.id;
		const patched = await client.request(
			"PATCH",
			`/v1/appStoreVersions/${encodeURIComponent(draft.id)}`,
			{
				data: {
					type: "appStoreVersions",
					id: draft.id,
					attributes: {
						versionString: version,
						releaseType: options.releaseType,
					},
				},
			},
		);
		if (!patched?.data) {
			throw new Error(
				`PATCH /v1/appStoreVersions/${draft.id} returned empty data.`,
			);
		}
		editableVersion = asResource(patched.data, "renamed appStoreVersion");
		actionLabel = `updated draft ${priorVersion} -> ${version}`;
		log(
			`Updated unsubmitted draft iOS version ${priorVersion} -> ${version} [id=${editableVersion.id}].`,
		);
	} else {
		const created = await client.request("POST", "/v1/appStoreVersions", {
			data: {
				type: "appStoreVersions",
				attributes: {
					platform: "IOS",
					versionString: version,
					releaseType: options.releaseType,
				},
				relationships: {
					app: { data: { type: "apps", id: app.id } },
				},
			},
		});
		if (!created?.data) {
			throw new Error("POST /v1/appStoreVersions returned empty data.");
		}
		editableVersion = asResource(created.data, "created appStoreVersion");
		actionLabel = `created ${version}`;
		log(
			`Created iOS App Store version ${version} [id=${editableVersion.id}, releaseType=${options.releaseType}].`,
		);
	}

	// Step 8: Enable optional phased release only when explicitly requested.
	if (options.phasedRelease) {
		let hasPhased = false;
		try {
			const existing = await client.getSingle(
				`/v1/appStoreVersions/${encodeURIComponent(editableVersion.id)}/appStoreVersionPhasedRelease`,
				true,
			);
			hasPhased = existing.data !== null;
		} catch (error) {
			if (!(error instanceof AscHttpError && error.status === 404)) throw error;
		}
		if (!hasPhased) {
			await client.request("POST", "/v1/appStoreVersionPhasedReleases", {
				data: {
					type: "appStoreVersionPhasedReleases",
					attributes: { phasedReleaseState: "INACTIVE" },
					relationships: {
						appStoreVersion: {
							data: { type: "appStoreVersions", id: editableVersion.id },
						},
					},
				},
			});
			log(`Configured 7-day phased release on version ${version}.`);
		}
	}

	// Step 9: Attach the exact validated build (same PATCH shape as fastlane 2.242.0).
	const currentBuildRef = relationshipRef(editableVersion, "build");
	if (currentBuildRef?.id !== build.id) {
		await client.request(
			"PATCH",
			`/v1/appStoreVersions/${encodeURIComponent(editableVersion.id)}`,
			{
				data: {
					type: "appStoreVersions",
					id: editableVersion.id,
					relationships: {
						build: { data: { type: "builds", id: build.id } },
					},
				},
			},
		);
		log(
			`Attached build ${version} (${options.buildNumber}) [id=${build.id}] to version [id=${editableVersion.id}].`,
		);
	} else {
		log(`Build ${version} (${options.buildNumber}) is already attached.`);
	}

	// Step 10: Update `whatsNew` on EVERY live localization (e.g. `en-CA`),
	// never creating extra localizations or overwriting other listing fields.
	const locResp = await client.getCollection(
		query(
			`/v1/appStoreVersions/${encodeURIComponent(editableVersion.id)}/appStoreVersionLocalizations`,
			{ limit: 50 },
		),
	);
	if (locResp.data.length === 0) {
		throw new Error(
			`App Store version ${version} [id=${editableVersion.id}] has no localizations to update.`,
		);
	}
	const updatedLocales: Array<{
		locale: string;
		source: string;
		charCount: number;
	}> = [];
	for (const loc of locResp.data) {
		const locale = asString(loc.attributes.locale);
		if (!locale) {
			throw new Error(
				`Localization ${loc.id} on version ${version} is missing attributes.locale.`,
			);
		}
		const resolved = resolveNotesForLocale(notesSet, locale);
		if (loc.attributes.whatsNew !== resolved.text) {
			await client.request(
				"PATCH",
				`/v1/appStoreVersionLocalizations/${encodeURIComponent(loc.id)}`,
				{
					data: {
						type: "appStoreVersionLocalizations",
						id: loc.id,
						attributes: { whatsNew: resolved.text },
					},
				},
			);
			log(
				`Updated whatsNew for localization ${locale} from ${resolved.source} (${resolved.charCount} chars).`,
			);
		} else {
			log(`Localization ${locale} already carries the exact whatsNew text.`);
		}
		updatedLocales.push({
			locale,
			source: resolved.source,
			charCount: resolved.charCount,
		});
	}

	// Step 11: Create or safely reuse a READY_FOR_REVIEW reviewSubmission.
	const readySubmissions = await client.getCollection(
		query(`/v1/apps/${encodeURIComponent(app.id)}/reviewSubmissions`, {
			"filter[platform]": "IOS",
			"filter[state]": "READY_FOR_REVIEW",
			limit: 20,
		}),
	);
	if (readySubmissions.data.length > 1) {
		throw new Error(
			`Found ${readySubmissions.data.length} open READY_FOR_REVIEW submissions; resolve them in App Store Connect before submitting.`,
		);
	}
	let submission: Resource;
	let itemAlreadyAttached = false;
	if (readySubmissions.data[0]) {
		submission = readySubmissions.data[0];
		const itemsResp = await client.getCollection(
			query(
				`/v1/reviewSubmissions/${encodeURIComponent(submission.id)}/items`,
				{ include: "appStoreVersion", limit: 50 },
			),
		);
		const activeItems = itemsResp.data.filter(
			(item) => asString(item.attributes.state) !== "REMOVED",
		);
		if (activeItems.length === 1 && activeItems[0]) {
			const linked = relationshipRef(activeItems[0], "appStoreVersion");
			if (
				linked?.type === "appStoreVersions" &&
				linked.id === editableVersion.id
			) {
				itemAlreadyAttached = true;
			} else {
				throw new Error(
					`Open review submission ${submission.id} already contains an unrelated item (${activeItems[0].id}). Cancel or remove it in App Store Connect before submitting.`,
				);
			}
		} else if (activeItems.length > 1) {
			throw new Error(
				`Open review submission ${submission.id} already contains ${activeItems.length} items not managed by CI. Cancel or remove them in App Store Connect before submitting.`,
			);
		}
		log(
			`Reusing open READY_FOR_REVIEW submission [id=${submission.id}, itemAlreadyAttached=${String(itemAlreadyAttached)}].`,
		);
	} else {
		const createdSub = await client.request("POST", "/v1/reviewSubmissions", {
			data: {
				type: "reviewSubmissions",
				attributes: { platform: "IOS" },
				relationships: {
					app: { data: { type: "apps", id: app.id } },
				},
			},
		});
		if (!createdSub?.data) {
			throw new Error("POST /v1/reviewSubmissions returned empty data.");
		}
		submission = asResource(createdSub.data, "created reviewSubmission");
		log(`Created review submission [id=${submission.id}].`);
	}

	if (!itemAlreadyAttached) {
		await client.request("POST", "/v1/reviewSubmissionItems", {
			data: {
				type: "reviewSubmissionItems",
				relationships: {
					reviewSubmission: {
						data: { type: "reviewSubmissions", id: submission.id },
					},
					appStoreVersion: {
						data: { type: "appStoreVersions", id: editableVersion.id },
					},
				},
			},
		});
		log(`Added version ${version} to review submission [id=${submission.id}].`);
	}

	// Step 12: Wait briefly for READY_FOR_REVIEW, then submit so Apple returns
	// exact field-level errors if any mandatory metadata/age-rating item blocks.
	const readyDeadline = nowMs() + options.readyTimeoutSeconds * 1_000;
	const readyPollMs =
		(options.readyPollSeconds ?? DEFAULT_READY_POLL_SECONDS) * 1_000;
	let latestVersionState = versionStateOf(editableVersion);
	for (;;) {
		const latest = await client.getSingle(
			`/v1/appStoreVersions/${encodeURIComponent(editableVersion.id)}`,
		);
		if (latest.data) latestVersionState = versionStateOf(latest.data);
		if (latestVersionState === "READY_FOR_REVIEW") break;
		const remaining = readyDeadline - nowMs();
		if (remaining <= 0) {
			log(
				`Version ${version} is still ${latestVersionState} after ${options.readyTimeoutSeconds}s; attempting final submit call to surface any App Store Connect validation details.`,
			);
			break;
		}
		await sleepMs(Math.min(readyPollMs, remaining));
	}

	const submittedDoc = await client.request(
		"PATCH",
		`/v1/reviewSubmissions/${encodeURIComponent(submission.id)}`,
		{
			data: {
				type: "reviewSubmissions",
				id: submission.id,
				attributes: { submitted: true },
			},
		},
	);
	const submittedResource = submittedDoc?.data
		? asResource(submittedDoc.data, "submitted reviewSubmission")
		: submission;
	const finalSubState =
		asString(submittedResource.attributes.state) ?? "SUBMITTED";
	if (finalSubState !== "WAITING_FOR_REVIEW" && finalSubState !== "IN_REVIEW") {
		throw new Error(
			`Submitted review submission ${submission.id} returned unexpected state "${finalSubState}". Check App Store Connect for details.`,
		);
	}
	log(
		`Submitted iOS version ${version} (build ${options.buildNumber}) for App Review [submission=${submission.id}, state=${finalSubState}, releaseType=${options.releaseType}].`,
	);

	return {
		status: "submitted",
		version,
		buildNumber: options.buildNumber,
		versionId: editableVersion.id,
		versionState: finalSubState,
		buildId: build.id,
		submissionId: submission.id,
		submissionState: finalSubState,
		releaseType: options.releaseType,
		phasedRelease: options.phasedRelease,
		locales: updatedLocales,
		canceledSubmissionIds,
		action: actionLabel,
	};
}

const NON_NEGATIVE_INT = /^\d+$/;

const parseNonNegativeInt = (
	name: string,
	raw: string | undefined,
	fallback: number,
): number => {
	if (raw === undefined) return fallback;
	if (!NON_NEGATIVE_INT.test(raw)) {
		throw new Error(`--${name} "${raw}" must be a non-negative integer.`);
	}
	return Number(raw);
};

const requireEnv = (name: string): string => {
	const value = process.env[name]?.trim();
	if (!value) {
		throw new Error(
			`${name} is not set. Supply it from the release environment secret (docs/ci.md, "Secrets").`,
		);
	}
	return value;
};

const isEntryPoint = (import.meta as ImportMeta & { main?: boolean }).main;
if (isEntryPoint === undefined) {
	console.error(
		"::error::this Node does not support `import.meta.main` (needs >= 24.2). Use Node 24+.",
	);
	process.exit(1);
}

if (isEntryPoint) {
	const run = async (): Promise<void> => {
		// Strict parsing fails closed on flag typos (e.g. `--checkonly`) so a
		// mis-typed read-only check can never perform a live submission.
		const { values } = parseArgs({
			args: process.argv.slice(2),
			strict: true,
			allowPositionals: false,
			options: {
				"bundle-id": { type: "string" },
				version: { type: "string" },
				tag: { type: "string" },
				"build-number": { type: "string" },
				"notes-file": { type: "string" },
				ref: { type: "string" },
				"previous-tag": { type: "string" },
				"release-type": { type: "string" },
				"wait-timeout-seconds": { type: "string" },
				"poll-interval-seconds": { type: "string" },
				"ready-timeout-seconds": { type: "string" },
				"api-base": { type: "string" },
				"check-only": { type: "boolean", default: false },
				"phased-release": { type: "boolean", default: false },
				"cancel-active-review": { type: "boolean", default: false },
				"github-summary": { type: "boolean", default: false },
				"no-freshness": { type: "boolean", default: false },
			},
		});

		const checkOnly = values["check-only"] === true;
		const phasedRelease = values["phased-release"] === true;
		const cancelActiveReview = values["cancel-active-review"] === true;
		const writeSummary = values["github-summary"] === true;
		const skipFreshness = values["no-freshness"] === true;

		if (values.version !== undefined && values.tag !== undefined) {
			throw new Error("pass either --version or --tag, not both.");
		}
		const bundleId = values["bundle-id"] ?? DEFAULT_BUNDLE_ID;
		const versionInput = values.version ?? values.tag;
		if (!versionInput) {
			throw new Error("pass --version X.Y.Z (or --tag vX.Y.Z).");
		}
		const version = normalizeVersion(versionInput, "--version");
		const buildNumber = values["build-number"];
		if (!buildNumber) {
			throw new Error("pass --build-number N.");
		}
		const notesPath = values["notes-file"] ?? DEFAULT_NOTES_PATH;
		const ref = values.ref ?? "HEAD";
		const explicitPrevious = values["previous-tag"];
		const rawNotesDir = dirname(resolve(notesPath));
		let gitCwd: string | undefined;
		if (existsSync(rawNotesDir)) {
			try {
				gitCwd = realpathSync(rawNotesDir);
			} catch {
				gitCwd = rawNotesDir;
			}
		}
		const previousTag = skipFreshness
			? null
			: (explicitPrevious ??
				findPreviousReleaseTag(ref, `v${version}`, gitCwd));

		const rawReleaseType = values["release-type"] ?? "AFTER_APPROVAL";
		if (rawReleaseType !== "AFTER_APPROVAL" && rawReleaseType !== "MANUAL") {
			throw new Error(
				`--release-type "${rawReleaseType}" must be AFTER_APPROVAL or MANUAL.`,
			);
		}
		const waitTimeoutSeconds = parseNonNegativeInt(
			"wait-timeout-seconds",
			values["wait-timeout-seconds"],
			checkOnly ? 0 : DEFAULT_WAIT_TIMEOUT_SECONDS,
		);
		const pollIntervalSeconds = Math.max(
			1,
			parseNonNegativeInt(
				"poll-interval-seconds",
				values["poll-interval-seconds"],
				DEFAULT_POLL_INTERVAL_SECONDS,
			),
		);
		const readyTimeoutSeconds = parseNonNegativeInt(
			"ready-timeout-seconds",
			values["ready-timeout-seconds"],
			DEFAULT_READY_TIMEOUT_SECONDS,
		);
		const apiBase = values["api-base"] ?? DEFAULT_API_BASE;

		const keyId = requireEnv("APPLE_ASC_KEY_ID");
		const issuerId = requireEnv("APPLE_ASC_ISSUER_ID");
		const keyPath = requireEnv("APPLE_ASC_PRIVATE_KEY_PATH");
		const privateKeyPem = readFileSync(keyPath, "utf8");

		const result = await submitToAppStore({
			credentials: { keyId, issuerId, privateKeyPem },
			bundleId,
			version,
			buildNumber,
			notesPath,
			previousTag,
			releaseType: rawReleaseType,
			phasedRelease,
			cancelActiveReview,
			checkOnly,
			waitTimeoutSeconds,
			pollIntervalSeconds,
			readyTimeoutSeconds,
			apiBase,
		});

		const outputFile = process.env.GITHUB_OUTPUT;
		if (outputFile) {
			appendFileSync(
				outputFile,
				[
					`status=${result.status}`,
					`version_state=${result.versionState}`,
					`submission_id=${result.submissionId ?? ""}`,
					`locales=${result.locales.map((l) => l.locale).join(",")}`,
				].join("\n") + "\n",
			);
		}

		if (writeSummary) {
			const summaryFile = process.env.GITHUB_STEP_SUMMARY;
			if (!summaryFile) {
				throw new Error("--github-summary requires GITHUB_STEP_SUMMARY.");
			}
			const localeSummary =
				result.locales.length > 0
					? result.locales
							.map(
								(l) =>
									`\`${l.locale}\` (${l.charCount} chars from \`${l.source}\`)`,
							)
							.join(", ")
					: "unchanged";
			appendFileSync(
				summaryFile,
				[
					`## App Store ${result.status === "checked_ready" ? "readiness check" : "submission"} — ${result.version} (${result.buildNumber})`,
					"",
					"| Field | Value |",
					"|---|---|",
					`| status | \`${result.status}\` |`,
					`| action | ${result.action} |`,
					`| version state | \`${result.versionState}\` |`,
					`| release type | \`${result.releaseType}\` (phased: \`${String(result.phasedRelease)}\`) |`,
					`| localizations | ${localeSummary} |`,
					...(result.submissionId
						? [`| review submission id | \`${result.submissionId}\` |`]
						: []),
					...(result.canceledSubmissionIds.length > 0
						? [
								`| canceled prior submissions | \`${result.canceledSubmissionIds.join(", ")}\` |`,
							]
						: []),
					"",
				].join("\n"),
			);
		}
	};

	run().catch((error: unknown) => {
		const text = error instanceof Error ? error.message : String(error);
		console.error(`::error::${text}`);
		process.exit(1);
	});
}
