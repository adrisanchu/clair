/**
 * Recurring inflow streams (#91): the same payer arriving on a regular cadence with a stable
 * amount. A stream is evidence of income (a payslip), or of money from an account Clair doesn't
 * hold (a member's contribution to a joint account), not of a transfer the matcher can link.
 */

/** What a confirmed stream is. `transfer` keeps its rows out of reports (a movement). */
export const STREAM_KINDS = ['income', 'transfer'] as const;
export type StreamKind = (typeof STREAM_KINDS)[number];

/** A detected stream waits for the user; a decision is never overwritten by detection. */
export const STREAM_STATUSES = ['suggested', 'confirmed', 'rejected'] as const;
export type StreamStatus = (typeof STREAM_STATUSES)[number];

/** Day gaps between consecutive payments that make a cadence, and how many payments it needs. */
export const STREAM_CADENCES = {
	weekly: { minGap: 6, maxGap: 8, minCount: 6 },
	biweekly: { minGap: 12, maxGap: 17, minCount: 4 },
	monthly: { minGap: 25, maxGap: 35, minCount: 3 }
} as const;
export type StreamCadence = keyof typeof STREAM_CADENCES;

/** Share of payments that must sit within STREAM_AMOUNT_TOLERANCE of the median amount. */
export const STREAM_STABLE_SHARE = 0.75;

/** ±20% of the median: absorbs pay rises and small variations, not a different payer. */
export const STREAM_AMOUNT_TOLERANCE = 0.2;

/** Payments below this (in the account's currency) are too small to be worth a stream. */
export const STREAM_MIN_AMOUNT = 20;

/** Words kept from a description to build a stream's key (after dropping numbers and noise). */
export const STREAM_KEY_WORDS = 6;
