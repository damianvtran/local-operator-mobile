import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";

const NEWLINE = /\r?\n/;
const DEBUG_CERT = /CN=Android Debug/i;
const BEGIN = "-----BEGIN CERTIFICATE-----";
const END = "-----END CERTIFICATE-----";

// Build Tools 37 changed “Signer #1” to scheme-specific labels (“V2 Signer”,
// “V3.0 Signer”, …). Compare the verified leaf itself, not a human-readable
// digest line that could also describe a public key, issuer or source stamp.
export function matchesUploadCertificate(
	output: string,
	expected: string,
): boolean {
	const lines = output.split(NEWLINE);
	const counts = lines.filter((line) =>
		line.trimStart().startsWith("Number of signers"),
	);
	const boundaries = lines.filter((line) => line.includes("-----"));
	if (
		counts.length !== 1 ||
		counts[0] !== "Number of signers: 1" ||
		boundaries.length !== 2 ||
		boundaries[0] !== BEGIN ||
		boundaries[1] !== END ||
		DEBUG_CERT.test(output)
	)
		return false;

	const encoded = lines
		.slice(lines.indexOf(BEGIN) + 1, lines.indexOf(END))
		.join("");
	try {
		const leaf = new X509Certificate(Buffer.from(encoded, "base64"));
		// Buffer tolerates invalid base64 and OpenSSL can stop after the first
		// DER object. Round-trip to reject ignored bytes or a second certificate.
		return (
			leaf.raw.toString("base64") === encoded &&
			!DEBUG_CERT.test(leaf.subject) &&
			!DEBUG_CERT.test(leaf.issuer) &&
			createHash("sha256").update(leaf.raw).digest("hex") === expected
		);
	} catch {
		return false;
	}
}

export function verifyApkSigner(
	apksigner: string,
	apk: string,
	expected: string,
): void {
	// A failed verification must stop staging even if it also printed a certificate.
	const output = execFileSync(
		apksigner,
		["verify", "--verbose", "--print-certs-pem", apk],
		{
			encoding: "utf8",
			stdio: ["ignore", "pipe", "inherit"],
		},
	);
	if (!matchesUploadCertificate(output, expected)) {
		throw new Error(
			"APK must be signed only by the non-debug upload certificate used for the AAB.",
		);
	}
}
