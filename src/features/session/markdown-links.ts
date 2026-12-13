/** Model-authored links are untrusted. Keep the relay's HTTP(S)-only policy,
 * not desktop's local-file/app actions: those target the computer,
 * not this phone. Validate again at activation, not only while styling text.
 * No HTML/entity decoding occurs here; a disguised scheme never gains a handler.
 */
const PUBLIC_SCHEME = /^https?:\/\//i;
/** Any destination claiming the `session:` scheme (valid or malformed), so the
 *  renderer can intercept it before `safeMarkdownHref` / `Linking.openURL` ever
 *  see it. */
const SESSION_SCHEME = /^session:/i;
/** Shared cross-surface allowlist for inline session mentions (`session://<id>`).
 *  Rejects path separators, dot segments, queries, fragments, percent-encoding,
 *  whitespace, and control characters by construction. */
const SESSION_HREF = /^session:\/\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})$/i;

export function isSessionScheme(value: string): boolean {
	return SESSION_SCHEME.test(value);
}

export function parseSessionHref(value: string): string | null {
	const match = SESSION_HREF.exec(value);
	return match?.[1] ?? null;
}

export function safeMarkdownHref(value: string): string | null {
	if (
		[...value].some(
			(char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127,
		)
	)
		return null;
	if (!PUBLIC_SCHEME.test(value)) return null;
	try {
		const url = new URL(value);
		if (
			(url.protocol === "https:" || url.protocol === "http:") &&
			url.hostname &&
			!url.username &&
			!url.password
		)
			return value;
	} catch {
		/* Incomplete streamed destinations remain non-interactive text. */
	}
	return null;
}

/** Injection keeps the policy testable without importing a native host. Failed
 * platform handoffs do not become unhandled rejections in a streaming row. */
export async function openMarkdownLink(
	value: string,
	open: (url: string) => Promise<unknown>,
): Promise<boolean> {
	const href = safeMarkdownHref(value);
	if (!href) return false;
	try {
		await open(href);
		return true;
	} catch {
		return false;
	}
}
