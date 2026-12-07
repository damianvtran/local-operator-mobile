import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type {
	createRelay,
	RecordedRequest,
} from "../../tools/mock-relay/relay.ts";
import type { createStartupEvidence } from "../../tools/mock-relay/startup.ts";
import {
	type HierarchyNode,
	rectOf,
	sendAboveKeyboard,
} from "./chrome-ios-proof-contract.ts";
import type { Provenance } from "./native-artifact-provenance.ts";

export const TRACE_ARG = "--lop-composer-picker-trace";
export const TRACE_FILE = "Library/Caches/lop-composer-picker-trace.ndjson";
export const PENDING_TRIGGER =
	"Library/Caches/lop-composer-picker-pending.trigger";
export const PENDING_FILE = "Library/Caches/lop-composer-picker-pending.json";
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const ARCHIVE_SHA = /^[0-9a-f]{64}$/;
const RUN_ID = /^[1-9][0-9]*$/;
export const PICKER_BRANCH = "test/mobile-composer-native-proof";
export const PICKER_ADHOC_ARTIFACT = "ios-simulator-composer-picker-adhoc";
export const PICKER_BARRIER = "composer-start";
export const PICKER_DRAFT = "Synthetic picker proof";
const FIXTURE_AGENT_LABEL = "Fixture Agent";
export const PICKER_QUERY = `${FIXTURE_AGENT_LABEL} 1`;
// The mock's maximum lease, not a new native timeout. Don't change the app's
// request budget or replay Send just to obtain a slower hierarchy.
export const START_LEASE_MS = 60_000;
const APP_START_BUDGET_MS = 20_000; // RelayHttp default at src/relay/http.ts; not the 60 s mock lease.
const START_PATH = "/api/sessions/start";

/** Only the isolated app can make these requests after the host preflight and
 * control login finish. Confirm the new relay handled an actual native login,
 * cookie-bearing list, and picker roster; Connected by itself is not enough. */
export function pickerRestoredList(rows: RecordedRequest[], after: number) {
	const list = rows
		.slice(after)
		.find((r) => authenticatedRead(r, "/api/sessions"));
	assert(list, "fresh native process did not read the saved relay with auth");
	return { restoredListSeq: list.seq };
}

function authenticatedRead(r: RecordedRequest, path: string) {
	return (
		r.method === "GET" &&
		typeof r.path === "string" &&
		r.path.split("?")[0] === path &&
		r.status === 200 &&
		r.cookie === "present"
	);
}

export function pickerConnection(
	rows: RecordedRequest[],
	after: number,
	requireRoster = true,
) {
	const app = rows.slice(after);
	const login = app.find(
		(r) => r.method === "POST" && r.path === "/login" && r.status === 303,
	);
	assert(login, "fresh relay did not record the app login after host setup");
	const authenticated = (path: string) =>
		app.find((r) => r.seq > login.seq && authenticatedRead(r, path));
	const list = authenticated("/api/sessions");
	assert(
		list,
		"fresh relay did not record authenticated app list and roster reads",
	);
	if (!requireRoster) return { loginSeq: login.seq, listSeq: list.seq };
	const roster = authenticated("/api/start-targets");
	assert(
		roster,
		"fresh relay did not record authenticated app list and roster reads",
	);
	return { loginSeq: login.seq, listSeq: list.seq, rosterSeq: roster.seq };
}

/** Observe the real POST before its body or start barrier; maestro may spend
 * much of the app's request budget asserting the pending UI. Record no content.
 * The wire clock is an upper bound (transport starts earlier in the app); the
 * held checks separately prove the request still exists before release. */
export function monitorPickerStart(
	server: ReturnType<typeof createRelay>["handler"],
) {
	const arrivals: number[] = [];
	const onRequest = (req: IncomingMessage) => {
		if (req.method === "POST" && req.url === START_PATH)
			arrivals.push(performance.now());
	};
	server.prependListener("request", onRequest);
	return {
		start: () => {
			const [first] = arrivals;
			assert(
				arrivals.length === 1 && first !== undefined,
				"expected one start POST ingress",
			);
			return first;
		},
		stop: () => {
			server.off("request", onRequest);
		},
	};
}

export function remainingPickerStart(start: number, now = performance.now()) {
	const left = Math.floor(start + APP_START_BUDGET_MS - now);
	assert(
		left > 0 && now >= start,
		"pending capture inconclusive: app start budget exhausted",
	);
	return left;
}

export function requirePickerArtifact(
	provenance: Provenance[],
	sha: string,
	ref: string,
) {
	const [entry] = provenance;
	assert(
		provenance.length === 1 &&
			ref === `refs/heads/${PICKER_BRANCH}` &&
			COMMIT_SHA.test(sha) &&
			entry?.role === "after" &&
			entry.intended.artifactName === PICKER_ADHOC_ARTIFACT &&
			entry.intended.sourceSha === sha &&
			RUN_ID.test(entry.intended.runId) &&
			ARCHIVE_SHA.test(entry.intended.sha256) &&
			entry.actual.workflowPath === ".github/workflows/ios.yml" &&
			entry.actual.event === "workflow_dispatch" &&
			entry.actual.conclusion === "success" &&
			entry.actual.headBranch === PICKER_BRANCH &&
			entry.actual.headSha === sha &&
			entry.actual.runId === entry.intended.runId &&
			Number.isSafeInteger(entry.actual.artifactId) &&
			entry.actual.artifactId > 0 &&
			Number.isSafeInteger(entry.actual.runAttempt) &&
			(entry.actual.runAttempt ?? 0) > 0 &&
			entry.actual.artifactDigest === `sha256:${entry.intended.sha256}` &&
			entry.actual.compiled.kind === "head" &&
			entry.actual.compiled.sha === sha,
		"composer-picker requires the same-branch, same-workflow-SHA ad-hoc ios.yml dispatch artifact (no unsigned or before artifact)",
	);
	return entry;
}

// One exception for connection diagnosis only: the reviewed producer whose
// exact bytes launched Welcome. Never use the consumer SHA to relabel it.
const CONNECTION_PRODUCER = {
	source: "3357f982046f83e93463fec1c6913693655500a4",
	run: "47789823739",
	attempt: 1,
	artifact: 16049282043,
	digest: "4bff958067d9d9ddce80077b5ed6bacb55613038f167ce29a95e1d432da1d4e4",
} as const;

export function requireConnectionArtifact(
	provenance: Provenance[],
	consumer: string,
	ref: string,
) {
	assert(
		COMMIT_SHA.test(consumer),
		"connection proof requires a literal consumer SHA",
	);
	const entry = requirePickerArtifact(
		provenance,
		CONNECTION_PRODUCER.source,
		ref,
	);
	assert(
		entry.intended.runId === CONNECTION_PRODUCER.run &&
			entry.intended.sha256 === CONNECTION_PRODUCER.digest &&
			entry.actual.runAttempt === CONNECTION_PRODUCER.attempt &&
			entry.actual.artifactId === CONNECTION_PRODUCER.artifact,
		"connection proof refuses any artifact except the reviewed producer run, attempt, id and digest",
	);
	return entry;
}

type ConnectionRequest = {
	method: "POST" | "GET";
	path: "/login" | "/api/sessions";
	status: number | null;
};

export function connectionMilestone(
	uiConnected: boolean,
	requests: readonly ConnectionRequest[],
) {
	const login = requests.findIndex(
		(r) => r.method === "POST" && r.path === "/login" && r.status === 303,
	);
	const wire =
		login !== -1 &&
		requests
			.slice(login + 1)
			.some(
				(r) =>
					r.method === "GET" && r.path === "/api/sessions" && r.status === 200,
			);
	if (wire)
		return uiConnected ? "test-connected" : "wire-admitted-without-ui-verdict";
	if (uiConnected) return "ui-verdict-without-wire-admission";
	if (requests.some((r) => r.status !== null))
		return "wire-response-without-admission";
	return requests.length ? "ingress-without-response" : "no-test-evidence";
}

/** Subscribe only after host probes finish. Don't record headers, query
 * values, body, or raw network errors, even if an unexpected route arrives. */
export function observeConnection(
	server: ReturnType<typeof createRelay>["handler"],
) {
	const requests: ConnectionRequest[] = [];
	let unexpected = 0;
	const watch = (
		req: IncomingMessage,
		res: import("node:http").ServerResponse,
	) => {
		const path = req.url?.split("?")[0];
		const method = req.method;
		if (
			path === START_PATH ||
			path === "/api/start-targets" ||
			path?.endsWith("/command")
		)
			unexpected++;
		if (
			!(
				(method === "POST" && path === "/login") ||
				(method === "GET" && path === "/api/sessions")
			)
		)
			return;
		const row: ConnectionRequest = { method, path, status: null };
		requests.push(row);
		res.once("finish", () => {
			row.status = res.statusCode;
		});
	};
	server.prependListener("request", watch);
	return {
		requests,
		unexpected: () => unexpected,
		stop: () => {
			server.off("request", watch);
		},
	};
}

/** Keep the known real form walk byte-for-byte; only this gate replaces the
 * Test-and-Save tail, so the existing picker lane does not change behavior. */
export function connectionTestFlow(template: string) {
	const boundary = '- tapOn:\n    id: "own-tunnel-test"\n';
	const [prefix, suffix, extra] = template.split(boundary);
	assert(
		prefix && suffix && !extra,
		"expected a unique native Test tap in the shared form flow",
	);
	return `${prefix}${boundary}    retryTapIfNoChange: false
- extendedWaitUntil:
    visible:
      text: "Connected"
    timeout: 15000
`;
}

export function padPickerRoster(relay: ReturnType<typeof createRelay>) {
	const roster = relay.state.world.startTargets;
	assert(
		roster &&
			typeof roster === "object" &&
			!Array.isArray(roster) &&
			Array.isArray(roster.agents) &&
			Array.isArray(roster.teams),
		"start-targets fixture lost its roster",
	);
	const agents = roster.agents.map((agent) => {
		assert(
			agent && typeof agent === "object" && !Array.isArray(agent),
			"invalid start-targets fixture agent",
		);
		return agent;
	});
	const template = agents.find((agent) => agent.source === "installed");
	assert(template, "start-targets fixture lost its installed agent");
	const count =
		roster.teams.length +
		agents.filter((agent) => agent.source !== "builtin").length;
	assert(count < 13, "start-targets fixture no longer needs padding");
	// The picker shows search only above twelve pickable rows. Replace the
	// run's world value rather than mutating the scenario's shared fixture.
	relay.state.world.startTargets = {
		...roster,
		agents: [
			...roster.agents,
			...Array.from({ length: 13 - count }, (_, i) => ({
				...template,
				name: `fixture-agent-${i + 1}`,
				label: `${FIXTURE_AGENT_LABEL} ${i + 1}`,
			})),
		],
	};
	return { original: count, padded: 13 };
}

export type StartupSnapshot = ReturnType<
	ReturnType<typeof createStartupEvidence>["snapshot"]
>;

export function heldStart(snapshot: StartupSnapshot) {
	const [created] = snapshot.createdSessions;
	assert(
		snapshot.createdSessions.length === 1 && created,
		"expected one held session creation",
	);
	assert(
		snapshot.admissions.length === 0,
		"a command was admitted before start release",
	);
	const [barrier] = snapshot.barriers;
	assert(
		snapshot.barriers.length === 1 &&
			barrier?.id === PICKER_BARRIER &&
			barrier.point === "start-ack" &&
			barrier.state === "entered" &&
			barrier.entered?.sessionId === created.sessionId,
		"start acknowledgement was not held for the created session",
	);
	return { sessionId: created.sessionId, creates: 1, admissions: 0 };
}

export function admittedSend(
	snapshot: StartupSnapshot,
	sessionId: string,
	draft: string,
) {
	assert(
		snapshot.barriers.length === 1 &&
			snapshot.barriers[0]?.state === "released",
		"start was not explicitly released",
	);
	assert(
		snapshot.createdSessions.length === 1 &&
			snapshot.createdSessions[0]?.sessionId === sessionId,
		"session creation changed after release",
	);
	const [admitted] = snapshot.admissions;
	assert(
		snapshot.admissions.length === 1 && admitted,
		"expected exactly one admission",
	);
	assert(
		admitted.sessionId === sessionId &&
			admitted.op === "prompt" &&
			admitted.commandId === admitted.body.command_id &&
			admitted.body.text === draft &&
			admitted.images.length === 0,
		"admitted command did not match the single synthetic draft",
	);
	return {
		sessionId,
		commandId: admitted.commandId,
		bodySha256: admitted.bodySha256,
		creates: 1,
		admissions: 1,
	};
}

export async function pickerControl(origin: string, password: string) {
	const login = await fetch(`${origin}/login`, {
		method: "POST",
		redirect: "manual",
		signal: AbortSignal.timeout(5000),
		headers: { origin, "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ password }),
	});
	await login.arrayBuffer();
	const cookie = login.headers.get("set-cookie")?.split(";")[0];
	assert(
		login.status === 303 && cookie,
		"composer fixture control login refused",
	);
	const call = async (
		path: string,
		expected: number,
		body?: object,
		budget?: AbortSignal,
	) => {
		const local = AbortSignal.timeout(5000);
		const response = await fetch(`${origin}/__mock/${path}`, {
			method: body ? "POST" : "GET",
			signal: budget ? AbortSignal.any([local, budget]) : local,
			headers: { origin, cookie, "content-type": "application/json" },
			...(body ? { body: JSON.stringify(body) } : {}),
		});
		assert.equal(response.status, expected, `fixture control ${path}`);
		return response.json() as Promise<unknown>;
	};
	return {
		arm: () =>
			call("barriers", 201, {
				id: PICKER_BARRIER,
				point: "start-ack",
				path: START_PATH,
				timeoutMs: START_LEASE_MS,
			}),
		release: (budget?: AbortSignal) =>
			call(
				`barriers/${PICKER_BARRIER}/release`,
				200,
				{ outcome: "release" },
				budget,
			),
		snapshot: async (budget?: AbortSignal) =>
			(await call("startup", 200, undefined, budget)) as StartupSnapshot,
	};
}

function nodes(tree: HierarchyNode): HierarchyNode[] {
	return [tree, ...(tree.children ?? []).flatMap(nodes)];
}
const idOf = (node: HierarchyNode) => node.attributes?.["resource-id"];
const bounds = (node: HierarchyNode) => {
	const box = rectOf(node.attributes?.bounds);
	return box && box.bottom > box.top && box.right > box.left ? box : null;
};

function boxOf(tree: HierarchyNode, id: string) {
	const boxes = nodes(tree)
		.filter((node) => idOf(node) === id)
		.map(bounds)
		.filter((box) => box !== null);
	assert(
		boxes.length === 1 && boxes[0],
		`expected one measured ${id} box, got ${boxes.length}`,
	);
	return boxes[0];
}

export function pickerSurface(
	tree: HierarchyNode,
	screenshot: { width: number; height: number },
	safeTop: number | undefined,
) {
	const close = boxOf(tree, "sheet-close");
	const search = boxOf(tree, "home-identity-search");
	assert(
		sendAboveKeyboard(tree, "home-identity-search").ok,
		"picker search did not have a visible software keyboard below it",
	);
	const screen = [tree, ...(tree.children ?? [])]
		.map(bounds)
		.filter(
			(r) =>
				r?.left === 0 &&
				r.top === 0 &&
				r.bottom > search.bottom &&
				Math.abs(
					r.right / r.bottom / (screenshot.width / screenshot.height) - 1,
				) <= 0.01,
		)
		.filter((r) => r !== null)
		.sort((a, b) => b.bottom - a.bottom)[0];
	assert(screen, "no hierarchy viewport agrees with the screenshot");
	// `home-identity-picker` identifies a full-screen Modal, not its sheet;
	// the scrim is pointer-only. Require the actual bounded ancestor of both
	// controls. A flattened AX tree is insufficient; never tap a guessed point.
	const surface = nodes(tree)
		.map((node) => ({ node, box: bounds(node) }))
		.filter(
			({ node, box }) =>
				box &&
				box.top > 0 &&
				box.top <= close.top &&
				box.bottom > search.bottom &&
				box.left === screen.left &&
				box.right === screen.right &&
				box.bottom <= screen.bottom &&
				nodes(node).some((child) => idOf(child) === "sheet-close") &&
				nodes(node).some((child) => idOf(child) === "home-identity-search"),
		)
		.map(({ box }) => box)
		.filter((box) => box !== null)
		.at(-1); // closest qualifying common ancestor, not its outer wrapper
	const scrimY =
		surface && safeTop !== undefined
			? Math.round(((surface.top + safeTop) / screen.bottom) * 50)
			: null;
	return {
		screen,
		close,
		search,
		surface,
		scrimY:
			scrimY !== null &&
			safeTop !== undefined &&
			(scrimY * screen.bottom) / 100 > safeTop &&
			(scrimY * screen.bottom) / 100 < (surface?.top ?? 0)
				? scrimY
				: null,
	};
}

export function composerFrame(
	tree: HierarchyNode,
	tailId?: string,
	expectedText?: string,
) {
	const dock = boxOf(tree, "composer-shell-ring");
	const input = boxOf(tree, "composer-input");
	const keyboard = sendAboveKeyboard(tree, "composer-input");
	let tail: ReturnType<typeof boxOf> | null = null;
	if (tailId) {
		tail = boxOf(tree, tailId);
		const [row] = nodes(tree).filter((node) => idOf(node) === tailId);
		assert(
			row &&
				(!expectedText ||
					nodes(row).some(
						({ attributes }) =>
							attributes?.text === expectedText ||
							attributes?.accessibilityText === expectedText,
					)),
			"the measured row did not render the synthetic draft",
		);
	}
	return {
		dock,
		input,
		keyboardTop: keyboard.keyboardTop ?? null,
		tail,
		tailGap: tail ? dock.top - tail.bottom : null,
	};
}

/** One run-triggered native presentation capture, not model layout. */
export function readPendingGeometry(raw: string, nonce: string) {
	const receipt = JSON.parse(raw) as {
		nonce?: string;
		requestedAt?: number;
		frameAt?: number;
		sampledAt?: number;
		boxes?: Record<string, unknown>;
	};
	assert(receipt.nonce === nonce, "pending receipt nonce mismatch");
	const { requestedAt, frameAt, sampledAt, boxes } = receipt;
	assert(
		typeof requestedAt === "number" &&
			Number.isFinite(requestedAt) &&
			requestedAt > 0 &&
			typeof frameAt === "number" &&
			Number.isFinite(frameAt) &&
			frameAt >= requestedAt &&
			typeof sampledAt === "number" &&
			Number.isFinite(sampledAt) &&
			sampledAt >= frameAt,
		"pending presentation was not sampled on a post-request frame",
	);
	assert(boxes, "pending receipt has no presentation boxes");
	const read = (id: string) => {
		const rows = boxes[id];
		assert(
			Array.isArray(rows) && rows.length === 1,
			`expected one painted pending ${id} box`,
		);
		const rect = rows[0];
		assert(
			Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite),
			`invalid pending ${id} frame`,
		);
		const [left, top, right, bottom] = rect as [number, number, number, number];
		assert(right > left && bottom > top, `empty pending ${id} frame`);
		return { left, top, right, bottom };
	};
	const dock = read("composer-shell-ring");
	const tail = read("pending-echo");
	return {
		nonce,
		requestedAt,
		frameAt,
		sampledAt,
		dock,
		tail,
		tailGap: dock.top - tail.bottom,
	};
}

/** Swift atomically renames the acknowledgement into place. Recheck the one
 * expected path within the existing start budget: Darwin can coalesce the
 * rename, and Vitest workers can miss it entirely. The native frame timestamp
 * and nonce, not the polling interval, decide whether the capture is valid. */
export async function requestPendingGeometry(
	trigger: string,
	file: string,
	nonce: string,
	budget: AbortSignal,
) {
	budget.throwIfAborted();
	const requestedAt = performance.now();
	const geometry = await new Promise<ReturnType<typeof readPendingGeometry>>(
		(resolve, reject) => {
			let timer: ReturnType<typeof setInterval> | undefined;
			const cleanup = () => {
				clearInterval(timer);
				budget.removeEventListener("abort", onAbort);
			};
			const fail = (error: unknown) => {
				cleanup();
				reject(error);
			};
			const onAbort = () =>
				fail(
					new Error("pending receipt timed out inside the app start budget"),
				);
			const check = () => {
				try {
					if (budget.aborted) {
						onAbort();
						return;
					}
					const parsed = readPendingGeometry(readFileSync(file, "utf8"), nonce);
					cleanup();
					resolve(parsed);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") fail(error);
				}
			};
			try {
				assert(
					!existsSync(file),
					"pending receipt predates the capture request",
				);
				budget.addEventListener("abort", onAbort, { once: true });
				writeFileSync(trigger, nonce, { flag: "r+" }); // writes Swift's watched inode, not a replacement
				timer = setInterval(check, 20);
				check();
			} catch (error) {
				fail(error);
			}
		},
	);
	return { geometry, requestedAt, acknowledgedAt: performance.now() };
}

export type TraceSample = {
	sequence: number;
	uptime: number;
	event: string;
	generation: number;
	scheduledGeneration?: number;
	notificationOverlap?: number;
	geometry: {
		window?: number;
		guide?: number;
		model?: number;
		safeTop?: number;
		safeBottom?: number;
		presentation?: number;
	};
};

export function parsePickerTrace(raw: string): TraceSample[] {
	// The async writer can be appending while we read; only complete lines are evidence.
	const rows = raw
		.split("\n")
		.slice(0, -1)
		.map((line) => JSON.parse(line) as TraceSample);
	assert(rows.length > 0, "no complete native trace records");
	for (const [i, row] of rows.entries()) {
		assert(
			row.sequence === i + 1 &&
				Number.isFinite(row.uptime) &&
				row.uptime >= (rows[i - 1]?.uptime ?? 0),
			"native trace records were lost or reordered",
		);
	}
	return rows;
}
