import assert from "node:assert/strict";
import type { createRelay } from "../../tools/mock-relay/relay.ts";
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
export const PICKER_BARRIER = "composer-start";
export const PICKER_DRAFT = "Synthetic picker proof";
const FIXTURE_AGENT_LABEL = "Fixture Agent";
export const PICKER_QUERY = `${FIXTURE_AGENT_LABEL} 1`;
// The mock's maximum lease, not a new native timeout. Don't change the app's
// request budget or replay Send just to obtain a slower hierarchy.
export const START_LEASE_MS = 60_000;

export function requirePickerArtifact(provenance: Provenance[], sha: string) {
	const [entry] = provenance;
	assert(
		provenance.length === 1 &&
			entry?.role === "after" &&
			entry.intended.artifactName === "ios-simulator" &&
			entry.actual.event === "workflow_dispatch" &&
			entry.actual.compiled.kind === "head" &&
			COMMIT_SHA.test(sha) &&
			entry.actual.compiled.sha === sha,
		"composer-picker requires one unsigned ios.yml dispatch artifact compiled at the proof workflow SHA (no before artifact)",
	);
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
	const call = async (path: string, expected: number, body?: object) => {
		const response = await fetch(`${origin}/__mock/${path}`, {
			method: body ? "POST" : "GET",
			signal: AbortSignal.timeout(5000),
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
				path: "/api/sessions/start",
				timeoutMs: START_LEASE_MS,
			}),
		release: () =>
			call(`barriers/${PICKER_BARRIER}/release`, 200, { outcome: "release" }),
		snapshot: async () => (await call("startup", 200)) as StartupSnapshot,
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
export function readPendingGeometry(raw: string) {
	const boxes = JSON.parse(raw) as Record<string, unknown>;
	function read(id: string) {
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
	}
	const dock = read("composer-shell-ring");
	const tail = read("pending-echo");
	return { dock, tail, tailGap: dock.top - tail.bottom };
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

export function describeReopen(rows: TraceSample[]) {
	const hide = rows.find((row) => row.event === "willHide");
	const show = rows.find(
		(row) => row.event === "willShow" && hide && row.sequence > hide.sequence,
	);
	const lateHide = rows.find(
		(row) =>
			row.event === "didHide" &&
			show?.geometry.window !== undefined &&
			row.geometry.window === show.geometry.window &&
			row.sequence > show.sequence,
	);
	const nextDisplay = rows.find(
		(row) =>
			row.event === "display" &&
			lateHide?.geometry.window !== undefined &&
			row.geometry.window === lateHide.geometry.window &&
			row.sequence > lateHide.sequence,
	);
	const firstChangedLayout = rows.find(
		(row) =>
			row.event === "display" &&
			lateHide?.geometry.window !== undefined &&
			row.geometry.window === lateHide.geometry.window &&
			row.sequence > lateHide.sequence &&
			(row.geometry.guide !== lateHide.geometry.guide ||
				row.geometry.model !== lateHide.geometry.model),
	);
	return {
		hide,
		show,
		lateHide,
		nextDisplay,
		firstChangedLayout,
		ordering: lateHide
			? "didHide observed after a newer willShow (UIKit carries no pairing token)"
			: "old-terminal-after-will schedule unexercised",
	};
}
