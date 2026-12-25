/**
 * Transaction links — pure netting rules, shared by server and client. The SQL twin used by every
 * report is `linkNettingSql` in server/db/queries.ts; keep them in step.
 *
 * A link gives part (or all) of an inflow `from` to an outflow `to`. Amounts are in `from`'s
 * currency; across currencies the allocation is valued with `from`'s own EUR rate.
 *  - the outflow counts at  eur + Σ allocations it received   (−60 + 20 + 20 = −20)
 *  - the inflow counts at   eur − Σ allocations it gave        (+20 − 20 = 0)
 */

export interface LinkLeg {
	/** Signed amount in the row's own currency. */
	amount: number;
	/** Signed EUR value of the row (amount itself when EUR). */
	eur: number;
}

/** EUR value of a link's allocation: `amount` of `from` (null = all of it) at `from`'s EUR rate. */
export function allocationEur(from: LinkLeg, amount: number | null): number {
	if (from.amount === 0) return 0;
	return (amount ?? from.amount) * (from.eur / from.amount);
}

/** EUR a row counts for in reports once its links are netted. */
export function netEur(
	row: LinkLeg,
	received: { from: LinkLeg; amount: number | null }[],
	given: { amount: number | null }[]
): number {
	const inEur = received.reduce((t, l) => t + allocationEur(l.from, l.amount), 0);
	const outEur = given.reduce((t, l) => t + allocationEur(row, l.amount), 0);
	return row.eur + inEur - outEur;
}

/** Rounding slack when comparing allocations (4-decimal storage, FX rates). */
export const LINK_TOLERANCE = 0.005;

/**
 * Checks a new link against what both rows already have. `from` must be an inflow and `to` an
 * outflow; `from` can't give more than it has; `to` can't get back more than it cost (its net never
 * flips sign). Returns an error message, or null when the link fits.
 */
export function validateNewLink(args: {
	from: LinkLeg;
	to: LinkLeg;
	amount: number | null;
	/** Existing allocations out of `from` (its currency; null = all of it). */
	fromGiven: (number | null)[];
	/** Existing allocations into `to`, already in EUR. */
	toReceivedEur: number;
}): string | null {
	const { from, to, amount, fromGiven, toReceivedEur } = args;
	if (!(from.amount > 0)) return 'The paying-back transaction must be money coming in';
	if (!(to.amount < 0)) return 'The linked transaction must be money going out';
	if (amount !== null && !(amount > 0)) return 'The amount must be above zero';
	if (amount !== null && amount > from.amount + LINK_TOLERANCE)
		return 'The amount is larger than the money that came in';
	if (fromGiven.some((g) => g === null)) return 'This inflow is already fully linked';
	const given = fromGiven.reduce<number>((t, g) => t + (g ?? 0), 0);
	const wanted = amount ?? from.amount - given;
	if (given + wanted > from.amount + LINK_TOLERANCE)
		return 'This inflow has no amount left to link';
	if (toReceivedEur + allocationEur(from, wanted) > -to.eur + LINK_TOLERANCE)
		return 'That would pay back more than the expense cost';
	return null;
}
