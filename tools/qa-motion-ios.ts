// Disposable CI sidecar. stdin carries the per-run password, not argv or logs.
// The shipped NSAllowsLocalNetworking admits unqualified names (ADR 0002).
// localhost is also explicitly admitted by profile.ts and the mock, unlike a
// literal 127/8 ATS exception. Avoid mDNS during the native eight-second test.
import { lookup } from "node:dns/promises";
import { createInterface } from "node:readline";
import { probeNativeRelay } from "../scripts/ci/native-relay-preflight.ts";
import { createRelay } from "./mock-relay/relay.ts";

const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const password = (await input.next()).value;
if (!password) throw Error("missing run-only password");
const relay = createRelay({
	scenario: "idle",
	language: "en",
	quiet: true,
	password,
});
const { port } = await relay.listen();
const origin = `http://localhost:${port}`;
try {
	const rows = await lookup("localhost", { all: true });
	if (
		!rows.some((r) => r.address === "127.0.0.1") ||
		rows.some((r) => r.address !== "127.0.0.1" && r.address !== "::1")
	)
		throw Error("localhost must resolve only to loopback");
	const negative = await fetch(`${origin}/api/sessions`, {
		signal: AbortSignal.timeout(5000),
	});
	await negative.arrayBuffer();
	if (negative.status !== 401) throw Error("relay accepted anonymous request");
	const probe = await probeNativeRelay(
		origin,
		password,
		Object.keys(relay.state.world.projections ?? {})[0],
	);
	// Only the simulator's admission counts as evidence. Start the in-memory
	// journal AFTER the host probes; never serialize the raw record into CI.
	relay.state.journalAll = true;
	console.log(JSON.stringify({ origin, anonymous: negative.status, ...probe }));
	await input.next();
} finally {
	await relay.shutdown();
}
