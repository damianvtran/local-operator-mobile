import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isRecord, type Json } from "../../tools/lib/json.ts";
import { readRelayRecord } from "../../tools/lib/relay.ts";
import { createRelay } from "../../tools/mock-relay/relay.ts";

const STATUS = "/api/guard";
const CARD = `${STATUS}/non-team-card`;
const TENANT = "tenant_example_1";
const APPROVAL = "req_EXAMPLE0001";
const CONSENT = `${STATUS}/consents/${APPROVAL}`;
const REVOKE = `${STATUS}/orgs/${TENANT}/revoke`;
const SCOPES = ["decisions", "posture", "task_time", "review_cycles"];
const TEAM_URL = "https://console.radienthq.com/dashboard/team";
// These are fixture sentinels, not signing inputs from a host. Do not derive
// the expected values from GUARD_SEEDS: a wrong card must fail before POST.
const DIGESTS = {
	request_digest: `sha256:${"a".repeat(64)}`,
	disclosure_digest: `sha256:${"b".repeat(64)}`,
};
const LIST = "/api/sessions";
const PEERS = `${LIST}?include_peers=true`;
const STREAM = `${LIST}/events?include_peers=true`;
// Match the existing native-relay-preflight transport/first-frame bounds.
const REQUEST_MS = 5000;
const MAX_SEED = 1024 * 1024;
const SESSIONS_SEED = /^event: sessions\ndata: ([^\n]+)\n\n/;

type Body = Record<string, unknown>;
type Project = (body: Body) => Body;
type Step = {
	method: "GET" | "POST";
	path: string;
	status: number;
	auth?: false;
	body?: Json;
	project: Project;
};

type JournalRow = {
	method: string;
	path: string;
	status: number;
	cookie: "present" | "absent";
};

function equal(actual: unknown, expected: unknown, message: string) {
	// A mismatch should name the check, never dump cookies, arbitrary bodies or
	// unreviewed wire fields into CI logs.
	assert(isDeepStrictEqual(actual, expected), message);
}

export function assertJournal(
	label: string,
	raw: unknown,
	expected: readonly JournalRow[],
) {
	assert(Array.isArray(raw), `${label}: full journal missing`);
	assert(
		raw.length === expected.length,
		`${label}: full journal row count ${raw.length}, expected ${expected.length}`,
	);
	return raw.map((row, i): JournalRow => {
		assert(isRecord(row), `${label}: invalid full journal row ${i + 1}`);
		const { method, path, status, cookie } = row;
		const want = expected[i];
		assert(
			want &&
				method === want.method &&
				path === want.path &&
				status === want.status &&
				cookie === want.cookie,
			`${label}: full journal row ${i + 1} mismatch`,
		);
		return {
			method: want.method,
			path: want.path,
			status: want.status,
			cookie: want.cookie,
		};
	});
}

function projectFields(body: Body, expected: Body, label: string): Body {
	const selected = Object.fromEntries(
		Object.keys(expected).map((key) => [key, body[key]]),
	);
	equal(selected, expected, `${label}: response shape/state mismatch`);
	return selected;
}

function object(value: unknown, label: string): Body {
	assert(isRecord(value), `${label}: expected an object`);
	return value;
}

const fields =
	(label: string, expected: Body): Project =>
	(body) =>
		projectFields(body, expected, label);
const get = (path: string, project: Project, status = 200): Step => ({
	method: "GET",
	path,
	status,
	project,
});
const post = (
	path: string,
	project: Project,
	body?: Json,
	status = 200,
): Step => ({ method: "POST", path, status, body, project });

function teamOrg(
	state: "waiting" | "sharing" | "paused" | "not_sharing",
): Project {
	return fields(`Team ${state}`, {
		tenant: TENANT,
		state,
		reason: state === "paused" ? "scope_revoked" : "",
		prompt:
			state === "waiting"
				? {
						approval_id: APPROVAL,
						collection_rev: 7,
						reason: "new_org",
						widening: false,
						asked_scopes: SCOPES,
						grant_scopes: SCOPES,
					}
				: null,
		scopes_shared: state === "sharing" ? SCOPES : [],
		can_revoke: state === "sharing",
	});
}

const teamStatus = (state: Parameters<typeof teamOrg>[0]) =>
	get(STATUS, (body) => {
		const header = projectFields(
			body,
			{
				mode: "orgs",
				badge: state === "waiting" || state === "sharing" ? state : "",
				non_team: null,
			},
			`Team ${state}`,
		);
		assert(
			Array.isArray(body.orgs) && body.orgs.length === 1,
			`Team ${state}: expected one org`,
		);
		return { ...header, org: teamOrg(state)(object(body.orgs[0], "Team org")) };
	});

const pendingCard = get(CONSENT, (body) => {
	// Check both demo digests, but retain only the non-credential projection.
	projectFields(body, DIGESTS, "Team consent fixture digests");
	return projectFields(
		body,
		{
			approval_id: APPROVAL,
			tenant: TENANT,
			state: "requested",
			reason: "new_org",
			widening: false,
			signable: true,
			asked_scopes: SCOPES,
		},
		"Team pending consent",
	);
});

const shareStop: Step[] = [
	teamStatus("waiting"),
	pendingCard,
	post(
		`${CONSENT}/accept`,
		fields("Team accept", {
			approval_id: APPROVAL,
			tenant: TENANT,
			state: "granted",
		}),
		DIGESTS,
	),
	teamStatus("sharing"),
	post(REVOKE, (body) => ({
		...projectFields(
			body,
			{ tenant: TENANT, status: "revoked", code: "" },
			"Team revoke",
		),
		org: teamOrg("paused")(object(body.org, "Team revoke org")),
	})),
	teamStatus("paused"),
];
const decline: Step[] = [
	teamStatus("waiting"),
	pendingCard,
	post(
		`${CONSENT}/decline`,
		fields("Team decline", {
			approval_id: APPROVAL,
			tenant: TENANT,
			state: "denied",
		}),
	),
	teamStatus("not_sharing"),
];
const controls: Step[] = [
	{
		...get(
			STATUS,
			fields("unauthenticated Guard", { error: "authentication required" }),
			401,
		),
		auth: false,
	},
	teamStatus("waiting"),
	post(
		`${CONSENT}/accept`,
		fields("mismatched digest", { code: "guard_consent_expected_mismatch" }),
		{
			...DIGESTS,
			disclosure_digest: `sha256:${"c".repeat(64)}`,
		},
		409,
	),
	teamStatus("waiting"),
	post(
		`${CONSENT}/accept`,
		fields("extra accept field", { code: "invalid_body" }),
		{ ...DIGESTS, extra: true },
		422,
	),
	post(
		`${STATUS}/orgs/tenant_example_missing/revoke`,
		fields("unknown fixture tenant", { code: "guard_org_unknown" }),
		undefined,
		404,
	),
	teamStatus("waiting"),
];

function nonTeam(role: "owner" | "admin" | "member"): Step[] {
	return [
		get(
			STATUS,
			fields("non-Team status", {
				mode: "non_team",
				badge: "",
				orgs: [],
				non_team: { trial_days: null, org: null, url: TEAM_URL },
			}),
		),
		// Compare the displayed-link input, never follow it: all traffic is loopback.
		get(
			CARD,
			fields(`non-Team ${role} card`, {
				role,
				trial_days: role === "member" ? null : 14,
				org: null,
				url: TEAM_URL,
			}),
		),
	];
}

export function checkList(body: Body, mounted: boolean, label: string) {
	// The pinned Guard worlds deliberately seed a healthy empty list; idle
	// carries one session. Empty and absent are different transport states.
	assert(
		Array.isArray(body.sessions) &&
			body.sessions.length === (mounted ? 0 : 1) &&
			body.sessions.every(
				(row) =>
					isRecord(row) &&
					typeof row.session_id === "string" &&
					row.session_id.length > 0,
			),
		`${label}: session seed missing or malformed`,
	);
	equal(body.degraded, [], `${label}: expected healthy list`);
	const capabilities = object(body.capabilities, `${label} capabilities`);
	const features =
		capabilities.features === undefined
			? {}
			: object(capabilities.features, `${label} features`);
	assert(
		mounted ? features.guard === 1 : !Object.hasOwn(features, "guard"),
		`${label}: unexpected Guard capability`,
	);
	return body.sessions.length;
}

async function firstSessions(origin: string, cookie: string, mounted: boolean) {
	// The shared native probe checks for a seed but intentionally doesn't expose
	// its cookie or payload. Here we need the actual first frame's capability.
	// Parse the mock's exact wire format, not a substring in a later event.
	const abort = new AbortController();
	try {
		const response = await fetch(`${origin}${STREAM}`, {
			headers: { origin, cookie },
			redirect: "error",
			signal: AbortSignal.any([abort.signal, AbortSignal.timeout(REQUEST_MS)]),
		});
		assert(
			response.status === 200 &&
				response.body &&
				response.headers.get("content-type")?.startsWith("text/event-stream"),
			"sessions SSE: stream unavailable",
		);
		const reader = response.body.getReader();
		try {
			const decoder = new TextDecoder();
			let seed = "";
			while (!seed.includes("\n\n") && seed.length < MAX_SEED) {
				const { done, value } = await reader.read();
				if (done) break;
				seed += decoder.decode(value, { stream: true });
			}
			const match = SESSIONS_SEED.exec(seed);
			assert(
				match?.[1] && match[0].length <= MAX_SEED,
				"sessions SSE: missing complete first sessions frame",
			);
			const sessions = checkList(
				object(JSON.parse(match[1]), "sessions SSE body"),
				mounted,
				"sessions SSE",
			);
			return {
				status: response.status,
				event: "sessions",
				sessions,
				guard: mounted ? 1 : "absent",
			};
		} finally {
			await reader.cancel();
		}
	} finally {
		abort.abort();
	}
}

const journal = (
	method: string,
	path: string,
	status: number,
	authenticated = true,
): JournalRow => ({
	method,
	path,
	status,
	cookie: authenticated ? "present" : "absent",
});
const PAIRING = [
	journal("GET", "/healthz", 200, false),
	journal("GET", PEERS, 401, false),
	journal("POST", "/login", 303, false),
	journal("GET", LIST, 200),
	journal("GET", PEERS, 200),
];

async function fixture(
	fixturesDir: string,
	label: string,
	scenario: string,
	mounted: boolean,
	steps: readonly Step[],
) {
	const password = randomBytes(24).toString("hex");
	const relay = createRelay({ fixturesDir, scenario, password, quiet: true });
	relay.state.journalAll = true;
	const observation = async () => {
		const { port, url: origin } = await relay.listen({
			host: "127.0.0.1",
			port: 0,
		});
		assert(
			port > 0 && origin === `http://127.0.0.1:${port}`,
			"relay preflight: expected an owned loopback listener",
		);
		const request = (path: string, options: RequestInit = {}) =>
			fetch(`${origin}${path}`, {
				...options,
				redirect: "manual",
				signal: AbortSignal.timeout(REQUEST_MS),
			});
		const json = async (
			path: string,
			status: number,
			options?: RequestInit,
		) => {
			const res = await request(path, options);
			assert(
				res.status === status,
				`${path}: HTTP ${res.status}, expected ${status}`,
			);
			return object(await res.json(), path);
		};
		projectFields(
			await json("/__mock/state", 200),
			{ scenario, faults: [] },
			"mock world",
		);
		const health = projectFields(
			await json("/healthz", 200),
			{ ok: true, version: 5 },
			"relay health",
		);
		projectFields(
			await json(PEERS, 401),
			{ error: "authentication required" },
			"unauthenticated sessions",
		);
		const paired = await request("/login", {
			method: "POST",
			headers: { origin, "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ password }),
		});
		await paired.arrayBuffer();
		const cookie = paired.headers.get("set-cookie")?.split(";", 1)[0];
		assert(cookie, "relay preflight: login set no pairing cookie");
		assert(
			paired.status === 303 &&
				paired.headers.get("location") === "/" &&
				cookie.includes("="),
			"relay preflight: login did not admit a session",
		);
		const headers = { origin, cookie };
		checkList(await json(LIST, 200, { headers }), mounted, "sessions REST");
		checkList(
			await json(PEERS, 200, { headers }),
			mounted,
			"peer sessions REST",
		);
		const sse = await firstSessions(origin, cookie, mounted);

		const responses = [];
		for (const step of steps) {
			const { method, path, status, project, body } = step;
			const seen = await json(path, status, {
				method,
				headers: {
					...(step.auth === false ? { origin } : headers),
					...(body === undefined ? {} : { "content-type": "application/json" }),
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			responses.push({ method, path, status, body: project(seen) });
		}
		// The complete journal logs finished public requests, not cancelled SSE
		// bodies or control routes. SSE status/seed is observed above separately.
		const full = assertJournal(label, await readRelayRecord(origin), [
			...PAIRING,
			...steps.map(({ method, path, status, auth }) =>
				journal(method, path, status, auth !== false),
			),
		]);
		const guard = (await json("/__mock/guard-log", 200)).requests;
		assert(Array.isArray(guard), `${label}: Guard journal missing`);
		const expected = mounted
			? steps
					.filter(({ auth }) => auth !== false)
					.map(({ method, path, body }) => ({
						method,
						path,
						...(body === undefined ? {} : { body }),
					}))
			: [];
		equal(
			guard,
			expected,
			`${label}: Guard journal differs in routes, count, or exact body`,
		);
		return {
			label,
			scenario,
			port,
			health,
			sse,
			responses,
			full,
			guard: guard.map(({ method, path, body }) => ({
				method,
				path,
				bodyKeys: body === undefined ? [] : Object.keys(body).sort(),
			})),
		};
	};
	let result: Awaited<ReturnType<typeof observation>>;
	let connections: number;
	try {
		result = await observation();
	} catch (error) {
		throw new Error(
			`${label}: ${error instanceof Error ? error.message : "fixture failed"}`,
		);
	} finally {
		await relay.shutdown();
		connections = await new Promise<number>((resolve, reject) => {
			relay.handler.getConnections((error, count) =>
				error ? reject(error) : resolve(count),
			);
		});
		assert(
			!relay.handler.listening &&
				relay.handler.address() === null &&
				connections === 0,
			`${label}: owned relay did not shut down`,
		);
	}
	return { ...result, cleanup: { listening: false, connections } };
}

export async function runSocketPreflight(fixturesDir: string) {
	// The mock's checkout default is for other callers, never an attested row.
	assert(fixturesDir, "relay preflight: a fixture snapshot is required");
	const world = fixture.bind(null, fixturesDir);
	const rows = [
		await world("team-share-revoke", "guard-waiting", true, shareStop),
		await world("team-decline", "guard-waiting", true, decline),
		await world("team-refusals", "guard-waiting", true, controls),
	];
	for (const role of ["owner", "admin", "member"] as const) {
		const scenario = `guard-non-team-${role}`;
		rows.push(await world(scenario, scenario, true, nonTeam(role)));
	}
	const noGuard = await world("no-capability", "idle", false, []);
	// Fresh socket/world, not part of the no-Guard window. The positive-control
	// 404 proves the full journal sees traffic the absent Guard store cannot log.
	const driver = await world("driver-404-control", "idle", false, [
		get(STATUS, fields("older fixture Guard 404", { error: "not found" }), 404),
	]);
	const wrongLabel = "driver-404-control as no-capability";
	const negative = `${wrongLabel}: full journal row count ${driver.full.length}, expected ${noGuard.full.length}`;
	assert.throws(() => assertJournal(wrongLabel, driver.full, noGuard.full), {
		message: negative,
	});
	return {
		rows: [...rows, noGuard, driver],
		negativeControl: { rejected: true, assertion: negative },
	};
}
