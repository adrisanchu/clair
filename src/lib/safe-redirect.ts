/** A same-origin path to return to after logging in, or null. Rejects `//host` and absolute URLs. */
export function safeNextPath(raw: string | null | undefined): string | null {
	if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null;
	return raw;
}
