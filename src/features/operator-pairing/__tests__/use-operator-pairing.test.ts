import { describe, expect, it, vi } from "vitest";
import { evaluateAuthority } from "../authority";
import { base64UrlDecode, base64UrlEncode } from "../crypto";
import { stateForRecord } from "../use-operator-pairing";
import { NOW_MS, readyRecord } from "./vectors";

vi.mock("expo-router", () => ({ useIsFocused: () => true }));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({ relay: () => null }),
}));

function certWithBodyPatch(
	cert: string,
	patch: Record<string, unknown>,
): string {
	const parts = cert.split(".");
	const payload = parts[0] ?? "";
	const sig = parts[1] ?? "c2ln";
	const bytes = base64UrlDecode(payload);
	const idx = bytes.indexOf(123);
	const domain = bytes.subarray(0, idx);
	const body = {
		...(JSON.parse(new TextDecoder().decode(bytes.subarray(idx))) as Record<
			string,
			unknown
		>),
		...patch,
	};
	const json = new TextEncoder().encode(JSON.stringify(body));
	const out = new Uint8Array(domain.length + json.length);
	out.set(domain, 0);
	out.set(json, domain.length);
	return `${base64UrlEncode(out)}.${sig}`;
}

describe("stateForRecord reason propagation", () => {
	it("keeps reason on authority-not-ready so /pair can offer the real remedy", () => {
		// NOW_MS (vectors clock) lies inside the vector cert's issued/not_after window.
		const record = readyRecord();
		expect(
			stateForRecord(
				record,
				evaluateAuthority(record, base64UrlDecode(record.spki), NOW_MS),
			).kind,
		).toBe("ready");

		const authorityOff = { ...record, authorityReady: false };
		expect(
			stateForRecord(
				authorityOff,
				evaluateAuthority(
					authorityOff,
					base64UrlDecode(authorityOff.spki),
					NOW_MS,
				),
			),
		).toMatchObject({ kind: "authority-not-ready", reason: "authority" });

		const scopeLimited = { ...record, scope: ["loosen"] };
		expect(
			stateForRecord(
				scopeLimited,
				evaluateAuthority(
					scopeLimited,
					base64UrlDecode(scopeLimited.spki),
					NOW_MS,
				),
			),
		).toMatchObject({ kind: "authority-not-ready", reason: "scope" });

		const pastS = Math.floor(NOW_MS / 1000) - 1;
		const expired = {
			...record,
			exp: pastS,
			certificate: certWithBodyPatch(record.certificate ?? "", {
				not_after: pastS,
			}),
		};
		expect(
			stateForRecord(
				expired,
				evaluateAuthority(expired, base64UrlDecode(expired.spki), NOW_MS),
			),
		).toMatchObject({ kind: "authority-not-ready", reason: "expired" });

		const future = {
			...record,
			certificate: certWithBodyPatch(record.certificate ?? "", {
				issued_at: Math.floor(NOW_MS / 1000) + 60,
			}),
		};
		expect(
			stateForRecord(
				future,
				evaluateAuthority(future, base64UrlDecode(future.spki), NOW_MS),
			),
		).toMatchObject({ kind: "authority-not-ready", reason: "not-yet-valid" });
	});
});
