/** "Chrome on macOS" from a User-Agent string; good enough to tell your own devices apart. */
export function describeUserAgent(ua: string | null | undefined): string {
	if (!ua) return 'Unknown device';
	const browser = /Edg\//.test(ua)
		? 'Edge'
		: /OPR\/|Opera/.test(ua)
			? 'Opera'
			: /Firefox\//.test(ua)
				? 'Firefox'
				: /Chrome\//.test(ua)
					? 'Chrome'
					: /Safari\//.test(ua)
						? 'Safari'
						: /curl|node|undici/i.test(ua)
							? 'Script'
							: 'Browser';
	const os = /iPhone|iPad|iPod/.test(ua)
		? 'iOS'
		: /Android/.test(ua)
			? 'Android'
			: /Mac OS X|Macintosh/.test(ua)
				? 'macOS'
				: /Windows/.test(ua)
					? 'Windows'
					: /Linux/.test(ua)
						? 'Linux'
						: null;
	return os ? `${browser} on ${os}` : browser;
}

/** Phones and tablets get a different icon in the sessions list. */
export function isMobileUserAgent(ua: string | null | undefined): boolean {
	return !!ua && /iPhone|iPad|iPod|Android|Mobile/.test(ua);
}
