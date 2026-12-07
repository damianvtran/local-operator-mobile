import { randomUUID } from "node:crypto";
import {
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	watch,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRelay } from "../../tools/mock-relay/relay.ts";
import {
	type HierarchyNode,
	LANES,
	selectLanes,
} from "./chrome-ios-proof-contract.ts";
import {
	admittedSend,
	composerFrame,
	heldStart,
	monitorPickerStart,
	PICKER_DRAFT,
	padPickerRoster,
	parsePickerTrace,
	pickerConnection,
	pickerControl,
	pickerRestoredList,
	pickerSurface,
	readPendingGeometry,
	remainingPickerStart,
	requestPendingGeometry,
	requirePickerArtifact,
	type TraceSample,
} from "./composer-picker-proof-contract.ts";
import type { Provenance } from "./native-artifact-provenance.ts";
import { probeNativeRelay } from "./native-relay-preflight.ts";

const sha = "b".repeat(40);
const ref = "refs/heads/test/mobile-composer-native-proof";
const artifact: Provenance = {
	role: "after",
	intended: {
		runId: "1",
		artifactName: "ios-simulator-composer-picker-adhoc",
		sha256: "a".repeat(64),
		sourceSha: sha,
	},
	actual: {
		runId: "1",
		workflowPath: ".github/workflows/ios.yml",
		event: "workflow_dispatch",
		headBranch: "test/mobile-composer-native-proof",
		headSha: sha,
		runAttempt: 1,
		conclusion: "success",
		artifactId: 2,
		artifactDigest: `sha256:${"a".repeat(64)}`,
		compiled: { kind: "head", sha },
	},
};

it("requires an isolated explicit lane and a literal same-SHA dispatch build", () => {
	expect(selectLanes("").lanes).toBe(LANES);
	expect(selectLanes(" composer-picker ")).toMatchObject({
		narrowed: true,
		lanes: [{ id: "composer-picker" }],
	});
	expect(() => selectLanes("composer-picker,d1-se-dark")).toThrow("on its own");
	expect(() => requirePickerArtifact([artifact], sha, ref)).not.toThrow();
	for (const changed of [
		{
			...artifact,
			intended: { ...artifact.intended, artifactName: "ios-simulator" },
		},
		{ ...artifact, actual: { ...artifact.actual, headBranch: "main" } },
		{ ...artifact, actual: { ...artifact.actual, runId: "3" } },
		{
			...artifact,
			actual: { ...artifact.actual, workflowPath: ".github/workflows/e2e.yml" },
		},
		{ ...artifact, actual: { ...artifact.actual, artifactId: 0 } },
		{
			...artifact,
			actual: { ...artifact.actual, artifactDigest: "a".repeat(64) },
		},
		{ ...artifact, actual: { ...artifact.actual, event: "pull_request" } },
	])
		expect(() => requirePickerArtifact([changed], sha, ref)).toThrow("ad-hoc");
	expect(() =>
		requirePickerArtifact([artifact], sha, "refs/heads/main"),
	).toThrow("ad-hoc");
	expect(() => requirePickerArtifact([artifact], "e".repeat(40), ref)).toThrow(
		"ad-hoc",
	);
	expect(() =>
		requirePickerArtifact(
			[artifact, { ...artifact, role: "before" }],
			sha,
			ref,
		),
	).toThrow("ad-hoc");
});

const node = (
	id: string,
	bounds: string,
	children: HierarchyNode[] = [],
	text?: string,
): HierarchyNode => ({
	attributes: { "resource-id": id, bounds, ...(text ? { text } : {}) },
	children,
});
const viewport = "[0,0][402,874]";
const keyboard = node("", "[0,562][402,874]", [
	node("", "[40,589][80,625]", [], "q"),
	node("", "[95,783][307,827]", [], "space"),
]);
const picker = [
	node("sheet-close", "[350,210][394,254]"),
	node("home-identity-search", "[24,256][380,300]"),
];
const image = { width: 1206, height: 2622 };

it("chooses a pointer tap from the measured sheet, never a flattened modal or keyboardless control", () => {
	const sheet = node("", "[0,195][402,562]", picker);
	const tree = (views: HierarchyNode[], hasKeyboard = true) =>
		node("", viewport, [...views, ...(hasKeyboard ? [keyboard] : [])]);
	expect(pickerSurface(tree([sheet]), image, 62)).toMatchObject({
		surface: { top: 195 },
		scrimY: 15,
	});
	expect(pickerSurface(tree(picker), image, 62).scrimY).toBeNull();
	expect(() => pickerSurface(tree([sheet], false), image, 62)).toThrow(
		"software keyboard",
	);
	expect(() =>
		pickerSurface(tree([sheet]), { width: 874, height: 402 }, 62),
	).toThrow("viewport");
});

it("measures both dock and transcript row and refuses missing or duplicate pending boxes", () => {
	const draft = node("composer-input", "[0,721][402,762]");
	const row = node("transcript-row-c", "[0,690][402,720]", [
		node("", "[246,699][384,715]", [], PICKER_DRAFT),
	]);
	const tree = node("", viewport, [
		node("composer-shell-ring", "[0,730][402,840]"),
		draft,
		row,
	]);
	expect(composerFrame(tree, "transcript-row-c", PICKER_DRAFT)).toMatchObject({
		keyboardTop: null,
		tailGap: 10,
	});
	expect(() => composerFrame(tree, "transcript-row-c", "wrong draft")).toThrow(
		"synthetic draft",
	);
});

const pendingReceipt = (nonce: string) => ({
	nonce,
	requestedAt: 10,
	frameAt: 11,
	sampledAt: 12,
	boxes: {
		"composer-shell-ring": [[0, 730.5, 402, 840]],
		"pending-echo": [[0, 690, 402, 720]],
	},
});

it("rejects a different nonce, pre-request frame, future frame and missing geometry", () => {
	const nonce = randomUUID();
	const receipt = pendingReceipt(nonce);
	const read = (value: unknown, expected = nonce) =>
		readPendingGeometry(JSON.stringify(value), expected);
	expect(read(receipt).tailGap).toBe(10.5);
	expect(() => read(receipt, randomUUID())).toThrow("nonce mismatch");
	expect(() => read({ ...receipt, frameAt: 9 })).toThrow("post-request frame");
	expect(() => read({ ...receipt, sampledAt: 10 })).toThrow(
		"post-request frame",
	);
	expect(() =>
		read({ ...receipt, boxes: { ...receipt.boxes, "pending-echo": [] } }),
	).toThrow("one painted");
	expect(() =>
		read({
			...receipt,
			boxes: { ...receipt.boxes, "pending-echo": [[0, 0, 0, 0]] },
		}),
	).toThrow("empty pending");
});

it("waits for an atomic nonce acknowledgement and rejects stale, wrong or missing receipts", async () => {
	const location =
		process.env.LOCAL_OPERATOR_SCRATCHPAD ??
		process.env.RUNNER_TEMP ??
		process.env.HOME;
	if (!location)
		throw new Error("no owned temporary parent for the pending receipt test");
	const root = mkdtempSync(join(location, "picker-receipt-"));
	const trigger = join(root, "trigger");
	const target = join(root, "receipt");
	const nonce = randomUUID();
	const publish = (body: unknown) => {
		writeFileSync(join(root, "outgoing"), JSON.stringify(body));
		renameSync(join(root, "outgoing"), target);
	};
	try {
		writeFileSync(trigger, "");
		publish(pendingReceipt(nonce));
		await expect(
			requestPendingGeometry(trigger, target, nonce, AbortSignal.timeout(1000)),
		).rejects.toThrow("predates");
		expect(readFileSync(trigger, "utf8")).toBe("");
		rmSync(target);
		for (const matching of [true, false]) {
			writeFileSync(trigger, "");
			let published = false;
			const observer = watch(root, () => {
				const received = readFileSync(trigger, "utf8");
				if (received && !published) {
					published = true;
					publish(pendingReceipt(matching ? received : randomUUID()));
				}
			});
			try {
				const capture = requestPendingGeometry(
					trigger,
					target,
					nonce,
					AbortSignal.timeout(1000),
				);
				if (matching) {
					const ack = await capture;
					expect(ack.geometry).toMatchObject({ nonce, tailGap: 10.5 });
					expect(ack.acknowledgedAt).toBeGreaterThanOrEqual(ack.requestedAt);
				} else await expect(capture).rejects.toThrow("nonce mismatch");
			} finally {
				observer.close();
			}
			rmSync(target);
		}
		const expiration = new AbortController();
		const capture = requestPendingGeometry(
			trigger,
			target,
			nonce,
			expiration.signal,
		);
		expiration.abort();
		await expect(capture).rejects.toThrow("receipt timed out");
		expect(remainingPickerStart(100, 20_099)).toBe(1);
		expect(() => remainingPickerStart(100, 20_100)).toThrow("budget exhausted");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("keeps notification-entry overlap distinct from later display samples", () => {
	const trace = ["willHide", "didHide", "display"].map(
		(event, index): TraceSample => ({
			sequence: index + 1,
			uptime: index,
			event,
			generation: 1,
			geometry: { window: 1, guide: index === 2 ? 316 : 0 },
		}),
	);
	const parsed = parsePickerTrace(
		`${trace.map((row) => JSON.stringify(row)).join("\n")}\n{"tail"`,
	);
	expect(parsed).toEqual(trace);
	expect(() => parsePickerTrace(`${JSON.stringify(trace[2])}\n`)).toThrow(
		"lost or reordered",
	);
});

describe("actual loopback relay controls", () => {
	const password = randomUUID();
	const relay = createRelay({
		scenario: "start-targets",
		password,
		quiet: true,
	});
	afterEach(() => relay.shutdown());

	it("serves a padded isolated roster and holds one start before one immutable admission/projection", async () => {
		relay.state.journalAll = true;
		expect(padPickerRoster(relay)).toEqual({ original: 5, padded: 13 });
		const { url } = await relay.listen({ host: "127.0.0.1", port: 0 });
		expect(await probeNativeRelay(url, password)).toEqual({
			authenticatedLists: 2,
			streamSeed: true,
		});
		const control = await pickerControl(url, password);
		const afterHostSetup = relay.state.recorded.length;
		expect(afterHostSetup).toBeGreaterThan(0);
		expect(() =>
			pickerConnection(relay.state.recorded, afterHostSetup),
		).toThrow("app login after host setup");
		const login = await fetch(`${url}/login`, {
			method: "POST",
			redirect: "manual",
			body: new URLSearchParams({ password }),
		});
		const cookie = login.headers.getSetCookie()[0]?.split(";")[0];
		expect(login.status).toBe(303);
		if (!cookie) throw new Error("fixture auth cookie missing");
		await login.arrayBuffer();
		const headers = { cookie, "content-type": "application/json" };
		const post = (path: string, body: object, withAuth = true) =>
			fetch(`${url}${path}`, {
				method: "POST",
				headers: withAuth ? headers : { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		const list = await fetch(`${url}/api/sessions?include_peers=true`, {
			headers,
		});
		expect(list.status).toBe(200);
		await list.arrayBuffer();
		// Home loads the list first. The picker alone requests its roster.
		expect(() =>
			pickerConnection(relay.state.recorded, afterHostSetup),
		).toThrow("authenticated app list and roster");
		const roster = (await (
			await fetch(`${url}/api/start-targets`, { headers })
		).json()) as { teams: unknown[]; agents: { source: string }[] };
		expect(
			roster.teams.length +
				roster.agents.filter((agent) => agent.source !== "builtin").length,
		).toBe(13);
		const admission = pickerConnection(
			relay.state.recorded,
			afterHostSetup,
			false,
		);
		expect(admission.listSeq).toBeGreaterThan(admission.loginSeq);
		const beforeCold = relay.state.recorded.length;
		expect(() => pickerRestoredList(relay.state.recorded, beforeCold)).toThrow(
			"fresh native process",
		);
		const refusedCold = await fetch(`${url}/api/sessions`);
		expect(refusedCold.status).toBe(401);
		await refusedCold.arrayBuffer();
		expect(() => pickerRestoredList(relay.state.recorded, beforeCold)).toThrow(
			"fresh native process",
		);
		const restoredList = await fetch(`${url}/api/sessions`, { headers });
		expect(restoredList.status).toBe(200);
		await restoredList.arrayBuffer();
		expect(
			pickerRestoredList(relay.state.recorded, beforeCold).restoredListSeq,
		).toBeGreaterThan(admission.listSeq);
		const native = pickerConnection(relay.state.recorded, afterHostSetup);
		expect(native.listSeq).toBeGreaterThan(native.loginSeq);
		expect(native.rosterSeq).toBeGreaterThan(native.listSeq);
		const startPath = "/api/sessions/start";
		const selection = { cwd: "/synthetic/workspace" };
		const refused = await post(startPath, selection, false);
		expect(refused.status).toBe(401);
		await refused.arrayBuffer();
		const monitor = monitorPickerStart(relay.handler);
		expect(() => monitor.start()).toThrow("one start POST ingress");
		await control.arm();
		const response = post(startPath, selection);
		try {
			await expect
				.poll(async () => (await control.snapshot()).barriers[0]?.state)
				.toBe("entered");
			const ingress = monitor.start();
			expect(remainingPickerStart(ingress)).toBeGreaterThan(0);
			const held = heldStart(await control.snapshot());
			expect(held).toMatchObject({ creates: 1, admissions: 0 });
			await control.release();
			const created = await response;
			expect(created.status).toBe(200);
			expect(await created.json()).toMatchObject({
				session_id: held.sessionId,
			});
			const commandId = randomUUID();
			const sent = await post(`/api/sessions/${held.sessionId}/command`, {
				op: "prompt",
				command_id: commandId,
				text: PICKER_DRAFT,
			});
			expect(sent.status).toBe(200);
			await sent.arrayBuffer();
			const ledger = await control.snapshot();
			expect(admittedSend(ledger, held.sessionId, PICKER_DRAFT)).toMatchObject({
				commandId,
				creates: 1,
				admissions: 1,
			});
			expect(() => heldStart(ledger)).toThrow("before start release");
			expect(() => admittedSend(ledger, held.sessionId, "wrong draft")).toThrow(
				"single synthetic draft",
			);
			expect(
				relay.state.world.projections?.[held.sessionId]?.transcript.filter(
					(row) => row.id === commandId,
				),
			).toHaveLength(1);
			// A second wire start must be caught even if the relay refused it and
			// the creation ledger still shows exactly one accepted session.
			const duplicate = await post(startPath, selection, false);
			expect(duplicate.status).toBe(401);
			await duplicate.arrayBuffer();
			expect(() => monitor.start()).toThrow("one start POST ingress");
		} finally {
			monitor.stop();
			await relay.shutdown();
			await response.catch(() => undefined);
		}
	});
});
