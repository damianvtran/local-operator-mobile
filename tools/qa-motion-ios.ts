// Disposable CI sidecar. stdin carries the per-run password, not argv or logs.
// As in theme-ios-proof.ts, iOS ATS needs a .local name, never a real tunnel.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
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
const name = `motion-${randomBytes(6).toString("hex")}`;
const host = `${name}.local`;
const origin = `http://${host}:${port}`;
relay.state.allowedOrigins = [...(relay.state.allowedOrigins ?? []), origin];
const publisher = spawn(
	"/usr/bin/dns-sd",
	["-P", name, "_http._tcp", "local.", String(port), host, "127.0.0.1"],
	{ stdio: "ignore" },
);
try {
	// Inherit theme-ios-proof's DNS budget. Reject any non-loopback address.
	for (let attempt = 0; attempt < 30; attempt++) {
		const rows = await Promise.race([
			lookup(host, { all: true }).catch(() => []),
			delay(2000, [], { ref: false }),
		]);
		if (rows.length) {
			if (rows.some((r) => r.address !== "127.0.0.1"))
				throw Error("nonlocal relay");
			break;
		}
		if (attempt === 29 || publisher.exitCode !== null)
			throw Error("mDNS unavailable");
		await delay(250);
	}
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
	publisher.kill();
	await relay.shutdown();
}
