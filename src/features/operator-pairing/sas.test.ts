// biome-ignore-all lint/performance/useTopLevelRegex: assertion-only expressions are not hot paths.
import { describe, expect, it } from "vitest";
import vectors from "./__tests__/pair-sas-vectors.json";
import { base64UrlDecode, hexToBytes } from "./crypto";
import {
	groupSas,
	requestIdFromBytes,
	SAS_INFO,
	sasCode,
	sasCommit,
} from "./sas";

describe("pairing SAS", () => {
	it("pins the shared label and the vector set", () => {
		expect(vectors.label).toBe(SAS_INFO);
		expect(vectors.vectors.length).toBeGreaterThan(0);
	});

	for (const [index, vector] of vectors.vectors.entries()) {
		it(`matches runtime vector ${index} (${vector.approval_id})`, () => {
			const np = base64UrlDecode(vector.np);
			expect(sasCommit(np)).toBe(vector.commit);
			const code = sasCode({
				np,
				nd: base64UrlDecode(vector.nd),
				devicePoint: base64UrlDecode(vector.device_spki),
				computerPoint: base64UrlDecode(vector.operator_spki),
				approvalId: vector.approval_id,
			});
			expect(code).toBe(vector.sas);
			expect(code).toMatch(/^\d{6}$/);
		});
	}

	it("groups the six digits as the desktop draws them", () => {
		expect(groupSas("004213")).toBe("004 213");
	});
});

describe("pairing request ids", () => {
	const samples: [string, string][] = [
		["0000000000000000", "req_0000000000000"],
		["0123456789abcdef", "req_04hmasw9nf6yy"],
		["8a1c5e0f93d27b46", "req_h8e5w3wkt9xmc"],
		["ffffffffffffffff", "req_zzzzzzzzzzzzy"],
	];

	for (const [hex, id] of samples) {
		it(`turns ${hex} into the computer's ${id}`, () => {
			expect(requestIdFromBytes(hexToBytes(hex))).toBe(id);
			expect(id).toMatch(/^req_[0-9a-hjkmnp-tv-z]{13}$/);
		});
	}
});
