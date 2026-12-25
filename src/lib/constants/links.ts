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
