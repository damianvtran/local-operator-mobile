import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createRelay } from "../../tools/mock-relay/relay.ts";
import { LANES, selectLanes } from "./chrome-ios-proof-contract.ts";
import * as proof from "./composer-picker-proof-contract.ts";
import type { Provenance } from "./native-artifact-provenance.ts";

const source = "3357f982046f83e93463fec1c6913693655500a4";
const digest =
	"4bff958067d9d9ddce80077b5ed6bacb55613038f167ce29a95e1d432da1d4e4";
const ref = "refs/heads/test/mobile-composer-native-proof";
const evidence: Provenance = {
	role: "after",
	intended: {
		runId: "47789823739",
		artifactName: "ios-simulator-composer-picker-adhoc",
		sourceSha: source,
		sha256: digest,
	},
	actual: {
		runId: "47789823739",
		workflowPath: ".github/workflows/ios.yml",
		event: "workflow_dispatch",
		headBranch: "test/mobile-composer-native-proof",
		headSha: source,
		runAttempt: 1,
		conclusion: "success",
		artifactId: 16049282043,
		artifactDigest: `sha256:${digest}`,
		compiled: { kind: "head", sha: source },
	},
};

it("selects connection-only explicitly and never mixes it with picker or default lanes", () => {
	expect(selectLanes("").lanes).toBe(LANES);
	expect(selectLanes("composer-connection").lanes.map((l) => l.id)).toEqual([
		"composer-connection",
	]);
	expect(() => selectLanes("composer-connection,composer-picker")).toThrow(
		"on its own",
	);
});

it("admits one pinned producer, but never relaxes the existing picker equal-SHA gate", () => {
	const consumer = "d".repeat(40);
	expect(proof.requireConnectionArtifact([evidence], consumer, ref)).toEqual(
		evidence,
	);
	expect(() => proof.requirePickerArtifact([evidence], consumer, ref)).toThrow(
		"same-workflow-SHA",
	);
	expect(() =>
		proof.requireConnectionArtifact([evidence], consumer, "refs/heads/main"),
	).toThrow();
	expect(() =>
		proof.requireConnectionArtifact(
			[evidence, { ...evidence, role: "before" }],
			consumer,
			ref,
		),
	).toThrow();
	for (const actual of [
		{ artifactId: 7 },
		{ runAttempt: 2 },
		{ headBranch: "main" },
		{ workflowPath: ".github/workflows/e2e.yml" },
	]) {
		expect(() =>
			proof.requireConnectionArtifact(
				[{ ...evidence, actual: { ...evidence.actual, ...actual } }],
				consumer,
				ref,
			),
		).toThrow();
	}
	for (const intended of [
		{ runId: "1" },
		{ sha256: "f".repeat(64) },
		{ sourceSha: consumer },
		{ artifactName: "ios-simulator" },
	]) {
		expect(() =>
			proof.requireConnectionArtifact(
				[{ ...evidence, intended: { ...evidence.intended, ...intended } }],
				consumer,
				ref,
			),
		).toThrow();
	}
});

it("separates no observed handler response, UI-only verdict, ingress without reply and proven Test", () => {
	const login = { method: "POST", path: "/login", status: 303 } as const;
	const list = { method: "GET", path: "/api/sessions", status: 200 } as const;
	expect(proof.connectionMilestone(false, [])).toBe("no-test-evidence");
	expect(proof.connectionMilestone(true, [])).toBe(
		"ui-verdict-without-wire-admission",
	);
	expect(proof.connectionMilestone(false, [{ ...login, status: null }])).toBe(
		"ingress-without-response",
	);
	expect(proof.connectionMilestone(false, [login, list])).toBe(
		"wire-admitted-without-ui-verdict",
	);
	expect(proof.connectionMilestone(true, [login, list])).toBe("test-connected");
});

it("generates a single non-retrying native Test and no Save, picker or Send", () => {
	const path = new URL(
		"../../e2e/maestro/chrome-proof/connect-relay-ios.yaml",
		import.meta.url,
	);
	const form = readFileSync(path, "utf8");
	const flow = proof.connectionTestFlow(form);
	expect(flow).toContain('id: "welcome-screen"');
	expect(flow).toContain(
		'id: "own-tunnel-test"\n    retryTapIfNoChange: false',
	);
	expect(flow).toContain('text: "Connected"');
	expect(flow).not.toContain("custom-connect");
	expect(flow).not.toContain("home-identity-pill");
	expect(flow).not.toContain("composer-send");
	expect(() => proof.connectionTestFlow(form + form)).toThrow(
		"unique native Test",
	);
});

it("captures only method, fixed path and response status on a real isolated relay", async () => {
	const password = randomUUID();
	const relay = createRelay({
		scenario: "start-targets",
		password,
		quiet: true,
	});
	const { url } = await relay.listen({ host: "127.0.0.1", port: 0 });
	const wire = proof.observeConnection(relay.handler);
	try {
		const login = await fetch(`${url}/login`, {
			method: "POST",
			redirect: "manual",
			body: new URLSearchParams({ password }),
		});
		expect(login.status).toBe(303);
		const cookie = login.headers.getSetCookie()[0]?.split(";")[0];
		if (!cookie) throw new Error("synthetic login did not set its cookie");
		await login.arrayBuffer();
		const list = await fetch(`${url}/api/sessions?include_peers=true`, {
			headers: { cookie },
		});
		expect(list.status).toBe(200);
		await list.arrayBuffer();
		expect(wire.requests).toEqual([
			{ method: "POST", path: "/login", status: 303 },
			{ method: "GET", path: "/api/sessions", status: 200 },
		]);
		expect(proof.connectionMilestone(true, wire.requests)).toBe(
			"test-connected",
		);
		expect(wire.unexpected()).toBe(0);
		const unexpected = await fetch(`${url}/api/start-targets`, {
			headers: { cookie },
		});
		await unexpected.arrayBuffer();
		expect(wire.unexpected()).toBe(1);
		expect(wire.requests).toHaveLength(2);
	} finally {
		wire.stop();
		await relay.shutdown();
	}
});
