import { AUTO_TAG_DISMISS_KEY } from '$lib/constants/ai';

/**
 * "Not now" memory for the passive auto-tag offer. Stores the untagged ("fresh") count the
 * user dismissed at, per browser session: the offer stays quiet until a new session or until
 * the count grows past it (e.g. another upload whose AI call failed). Storage can be missing
 * or throw (private mode, blocked site data) — fall back to in-memory for this page load.
 */
let memoryFallback: number | null = null;

function readDismissedAt(): number | null {
	try {
		const raw = sessionStorage.getItem(AUTO_TAG_DISMISS_KEY);
		return raw === null ? null : Number(raw);
	} catch {
		return memoryFallback;
	}
}

export function isOfferDismissed(fresh: number): boolean {
	const dismissedAt = readDismissedAt();
	return dismissedAt !== null && fresh <= dismissedAt;
}

export function dismissOffer(fresh: number) {
	memoryFallback = fresh;
	try {
		sessionStorage.setItem(AUTO_TAG_DISMISS_KEY, String(fresh));
	} catch {
		/* in-memory fallback already set */
	}
}
