/**
 * Transaction links: an inflow that pays back (part of) an outflow. Unlike a transfer (two of the
 * user's own accounts, mirrored amounts, net zero) a link reduces a real cost: the expense counts
 * at its net amount and the linked inflow stops counting as income.
 *
 *  - `reimburses`: someone pays you back their part (a friend's Bizum for a shared dinner).
 *  - `refunds`:    the merchant gives money back (a returned purchase).
 */
export const LINK_TYPES = ['reimburses', 'refunds'] as const;
export type LinkType = (typeof LINK_TYPES)[number];

/** Days around a transaction searched for something to link it to. Paybacks can take weeks. */
export const LINK_SEARCH_WINDOW_DAYS = 90;

/** Most candidates listed in the link picker. */
export const LINK_CANDIDATES_LIMIT = 50;

/**
 * Default payback tolerance, in EUR, for a new workspace (editable in Settings → Links). When a
 * payback is larger than what's left of the expense by up to this much (a friend rounding 66.99
 * up to 67), the link covers the expense exactly and the difference stays on the payback, instead
 * of being refused. Beyond it, the user types the part that's for this expense.
 */
export const DEFAULT_LINK_TOLERANCE_EUR = 1;

/** Highest tolerance a workspace can set: past this, a mismatch is a different payment. */
export const MAX_LINK_TOLERANCE_EUR = 100;

/**
 * Evidence weights for ranking link candidates in the picker (`rankLinkCandidates` in
 * server/link-ranking.ts). Days apart only breaks ties: from a payback, dozens of card payments
 * sit closer in time than the expense it pays back.
 */
export const LINK_SCORE = {
	/** The candidate settles what's still open on the source, within the payback tolerance. */
	exactAmount: 5,
	/** The payback fits inside what's still open on the expense; scaled by the share it covers. */
	partAmount: 1,
	/** The payback is an even share of the expense (1/2 … 1/12): friends paying their part. */
	evenSplit: 2,
	/** Both descriptions share a significant word (a person's name, a merchant). */
	sharedWord: 3,
	/** The same pair of payers/merchants has been linked before (a monthly payback). */
	pastLink: 6,
	/** Per day between the two. */
	perDay: -0.03
} as const;

/** Below this (EUR) an amount still open counts as settled. */
export const LINK_TOLERANCE_ROUNDING = 0.005;
